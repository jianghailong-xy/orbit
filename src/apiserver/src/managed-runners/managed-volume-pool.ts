import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { Prisma, type ManagedVolumePool as VolumePoolRow } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import { KubeApiError, type ManagedKubeClient, type PersistentVolumeClaim, type Pod } from './kube-client';
import { MANAGED_ADMISSION_DENIAL_MARKER } from './managed-runner-admission';
import { storageQuantity, storageShare } from './managed-runner-capacity';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import {
  buildVolumePoolInitPod,
  buildVolumePoolPvc,
  reservedClaimRef,
  volumePoolClaimName,
  volumePoolInitPodName,
  volumePoolPvProblem,
} from './managed-runner-resources';

export type { VolumePoolRow };

/** How long one fill may take, from its row's start to READY, before it is given up. */
export const VOLUME_POOL_FILL_DEADLINE_MS = 15 * 60_000;
/** Fills given up within an hour after which no new one starts until the hour has passed: nothing piles up unseen. */
export const VOLUME_POOL_FAILURE_BUDGET = 3;
const VOLUME_POOL_FAILURE_WINDOW_MS = 60 * 60_000;
/**
 * How long a refill waits at most for the runner that took a volume to reach READY. While that runner starts, its own
 * volume's map and mount share the node with a fill's format, which slowed one signup's mount from 1.8 s to 5.9 s.
 */
export const VOLUME_POOL_REFILL_HOLD_MS = 60_000;
/** The states of a runner still on its way to READY (and whose volume is not yet mounted). */
const STARTING_STATES = ['REQUESTED', 'WAITING_CAPACITY', 'PROVISIONING', 'STARTING'] as const;
/** A fill's lease: one a replica that died mid-fill holds goes to another after this. */
const VOLUME_POOL_LEASE_MS = 60_000;
/** Steps one fill takes per pass at most; the next pass goes on. */
const FILL_STEPS_PER_PASS = 8;
/** How much of a cluster's answer a row's `last_error` keeps. */
const ERROR_MAX = 1000;

export interface ManagedVolumePoolOptions {
  /** This replica's lease identity. */
  holder?: string;
  now?: () => Date;
  log?: Pick<Logger, 'warn' | 'error'>;
}

/**
 * Tier 5A of the cold-start work (docs/managed-runner-volume-pool.md): the pool of blank data volumes, kept `size`
 * strong, from which a new runner's fixed-name claim takes a volume that is already provisioned, formatted and
 * initialized, instead of waiting for all three (measured before it: 8.5 s from signup to the volume's attach, and
 * 3.5 s of format, map and mount after it).
 *
 * Making one (`replenish`, from the worker's pass): a `managed_volume_pool` row, PREPARING, under a lease; its own
 * claim `mr-pool-<id>` of the runners' storage class, at the volume of the profile's default size (its cores ×
 * `storage.diskGiBPerCore`, at least `storage.capacity`), which only a runner of that size takes (`fits`); the PV it is provisioned, which must be Retained;
 * the init Pod `mr-pool-init-<id>` (`buildVolumePoolInitPod`), whose first mount formats the volume and whose
 * `init-volume` makes the runner's empty home; the Pod deleted once Succeeded and the volume detached; the claim
 * deleted, which leaves the PV Released and bound to nothing; READY. One fill runs at a time per environment (a partial
 * unique index), and after VOLUME_POOL_FAILURE_BUDGET failures within an hour none starts until the hour is over.
 * Neither a new fill nor a fill's init Pod (its format) starts while a runner that took a volume within the last
 * VOLUME_POOL_REFILL_HOLD_MS is still starting (`claimantStarting`): the refill follows that runner's READY, its
 * failure or deletion, or the hold's end, whichever comes first, and reads only the database, so a restart keeps it.
 *
 * Taking one (the manager's provisioning, `take`/`reserve`/`settle`): in one transaction with the mapping's CREATE_PVC,
 * a READY row of the profile's current shape becomes CLAIMED by that mapping — a conditional UPDATE, so two mappings
 * never take one volume. Its PV's claimRef is then moved from the pool's deleted claim to the mapping's
 * `mr-data-<runner uuid>` with no UID (`reserve`): reserved for that one claim, which the manager creates naming the
 * PV in `spec.volumeName`. When the mapping records the PV it was bound to, the row is BOUND in the same transaction,
 * or FAILED if the PV is another. A volume that cannot be reserved is FAILED and the claim provisioned on demand.
 *
 * What keeps tenants apart: a pool volume holds nobody's data until it is bound, and is bound once. The database keeps
 * a row's volume and mapping once recorded and its state going forward only (migration 2303's trigger), so a volume a
 * mapping was given never returns to the pool; the volume handle is unique there and on `managed_runner`. The guard's
 * second configuration admits the manager's PV patch only for a CLAIMED row's PV, only to that row's runner's claim,
 * and its claim deletes only for the pool's own claims (`decideVolumePoolPvUpdate`, `decideVolumePoolClaimDelete`).
 */
export class ManagedVolumePool {
  /** Volumes kept READY; 0 makes none and gives none, but finishes the fills under way. */
  readonly size: number;
  readonly holder: string;
  private readonly location: { clusterKey: string; namespace: string };
  /** The volume shape a runner's claim asks for, which a pool volume must match for the PV controller to bind it. */
  private readonly shape: { storageClass: string; capacity: string };
  private readonly now: () => Date;
  private readonly log: Pick<Logger, 'warn' | 'error'>;
  /** When the failure budget was last said to be spent, so a halted pool says so once an hour, not every pass. */
  private haltedSaidAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly kube: ManagedKubeClient,
    private readonly profile: ManagedRunnerProfile,
    options: ManagedVolumePoolOptions = {},
  ) {
    this.size = profile.volumePool?.size ?? 0;
    this.holder = options.holder ?? randomUUID();
    this.location = { clusterKey: profile.clusterKey, namespace: profile.kubernetes.namespace };
    // A runner of the profile's default size: a runner of another size never takes one (`fits`).
    this.shape = { storageClass: profile.storage.className, capacity: storageQuantity(storageShare(profile).durableBytes) };
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? new Logger('ManagedVolumePool');
  }

  /** Whether a new runner's volume may come from the pool. */
  get enabled(): boolean {
    return this.size > 0;
  }

  /**
   * Whether a volume of `bytes` (a new runner's storage share) is the pool's size: the profile's default size's volume.
   * A runner of another size has its volume provisioned on demand at its own size.
   */
  fits(bytes: number): boolean {
    return storageQuantity(bytes) === this.shape.capacity;
  }

  // ── making volumes ────────────────────────────────────────────────────────────────────────────────────────────────

  /** One pass: start a fill when the pool is short, then take each fill under way a few steps further. */
  async replenish(): Promise<void> {
    if (this.enabled) await this.startFill();
    const preparing = await this.prisma.managedVolumePool.findMany({ where: { ...this.location, state: 'PREPARING' }, select: { id: true } });
    for (const { id } of preparing) {
      try {
        await this.fill(id);
      } catch (error) {
        // A call that failed says nothing about the volume: the next pass looks again, within the fill's deadline.
        this.log.warn(`volume pool ${id}: ${(error as Error).message}`);
      }
    }
  }

  /** A new PREPARING row, when fewer than `size` are READY or on their way and the failure budget is not spent. */
  private async startFill(): Promise<void> {
    const open = await this.prisma.managedVolumePool.count({ where: { ...this.location, ...this.shape, state: { in: ['PREPARING', 'READY'] } } });
    if (open >= this.size) return;
    const now = this.now();
    if (await this.claimantStarting(now)) return;
    const failed = await this.prisma.managedVolumePool.count({
      where: { ...this.location, state: 'FAILED', stateEnteredAt: { gte: new Date(now.getTime() - VOLUME_POOL_FAILURE_WINDOW_MS) } },
    });
    if (failed >= VOLUME_POOL_FAILURE_BUDGET) {
      if (now.getTime() - this.haltedSaidAt >= VOLUME_POOL_FAILURE_WINDOW_MS) {
        this.haltedSaidAt = now.getTime();
        this.log.error(`volume pool: ${failed} fills failed within the hour; no new one starts until fewer have (docs/managed-runner-volume-pool.md)`);
      }
      return;
    }
    try {
      await this.prisma.managedVolumePool.create({ data: { ...this.location, ...this.shape, stateEnteredAt: now } });
    } catch (error) {
      // Another replica's fill is under way: one PREPARING row per environment (managed_volume_pool_one_preparing_key).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return;
      throw error;
    }
  }

  /** A few steps of one fill, under its lease. */
  private async fill(id: string): Promise<void> {
    let row = await this.lease(id);
    if (!row) return;
    try {
      for (let step = 0; row && step < FILL_STEPS_PER_PASS; step += 1) row = await this.fillStep(row);
    } finally {
      await this.prisma.managedVolumePool.updateMany({ where: { id, leaseHolder: this.holder }, data: { leaseHolder: null, leaseExpiresAt: null } })
        .catch((error: Error) => this.log.warn(`volume pool ${id}: lease not released (it expires on its own): ${error.message}`));
    }
  }

  private async lease(id: string): Promise<VolumePoolRow | null> {
    const now = this.now();
    const { count } = await this.prisma.managedVolumePool.updateMany({
      where: { id, state: 'PREPARING', OR: [{ leaseHolder: null }, { leaseHolder: this.holder }, { leaseExpiresAt: { lte: now } }] },
      data: { leaseHolder: this.holder, leaseExpiresAt: new Date(now.getTime() + VOLUME_POOL_LEASE_MS) },
    });
    return count === 0 ? null : this.prisma.managedVolumePool.findUnique({ where: { id } });
  }

  /** What a fill observed, recorded while this replica still holds its lease; the row as stored after, or null. */
  private async record(row: VolumePoolRow, data: Prisma.ManagedVolumePoolUpdateManyMutationInput): Promise<VolumePoolRow | null> {
    const now = this.now();
    const { count } = await this.prisma.managedVolumePool.updateMany({
      where: { id: row.id, state: 'PREPARING', leaseHolder: this.holder },
      data: { ...data, leaseExpiresAt: new Date(now.getTime() + VOLUME_POOL_LEASE_MS) },
    });
    return count === 0 ? null : this.prisma.managedVolumePool.findUnique({ where: { id: row.id } });
  }

  /**
   * One step of a fill: the next row to go on from, or null to wait for the cluster (or once the row is READY or FAILED).
   * Each object is created once under its fixed name and read back by it, so a step a restart repeats finds its own.
   */
  private async fillStep(row: VolumePoolRow): Promise<VolumePoolRow | null> {
    const now = this.now();
    if (now.getTime() - row.stateEnteredAt.getTime() > VOLUME_POOL_FILL_DEADLINE_MS) {
      return this.giveUp(row, `not ready ${VOLUME_POOL_FILL_DEADLINE_MS / 60_000} minutes after it was started`);
    }
    const claims = this.kube.persistentVolumeClaims;
    const claimName = volumePoolClaimName(row.id);
    if (!row.claimUid) {
      const claim = await createOrReadBack(claims, buildVolumePoolPvc(row.id, row, row.namespace));
      return this.record(row, { claimUid: claim.metadata.uid! });
    }
    if (!row.initializedAt) {
      const claim = await claims.get(claimName);
      if (!claim || claim.metadata.uid !== row.claimUid) return this.giveUp(row, `its claim ${claimName} is gone or was replaced`);
      if (claim.status?.phase !== 'Bound' || !claim.spec.volumeName) return null;
      if (!row.pvUid) {
        const pv = await this.kube.getPersistentVolume(claim.spec.volumeName);
        if (!pv) return null;
        const problem = volumePoolPvProblem(pv, row.claimUid, row.storageClass);
        if (problem) return this.giveUp(row, problem);
        const handle = pv.spec.csi!.volumeHandle!;
        // A PV some mapping records is nobody's blank volume, whatever its claim says.
        const recorded = await this.prisma.managedRunner.count({ where: { OR: [{ pvUid: pv.metadata.uid }, { volumeHandle: handle }] } });
        if (recorded > 0) return this.giveUp(row, `PV ${pv.metadata.name} is a runner's recorded volume`);
        return this.record(row, { pvName: pv.metadata.name, pvUid: pv.metadata.uid!, volumeHandle: handle });
      }
      const pod = await this.kube.pods.get(volumePoolInitPodName(row.id));
      if (!pod) {
        // The format is what competes with a starting runner's mount on the node: it waits as a new fill does.
        if (await this.claimantStarting(now)) return null;
        if (!row.initPodUid) {
          const unguarded = await this.guardProblem(row);
          if (unguarded) return this.giveUp(row, unguarded);
        }
        // Also when the one made before is gone unfinished: init-volume only makes what it finds missing.
        const made = await createOrReadBack(this.kube.pods, buildVolumePoolInitPod(row.id, this.profile));
        return this.record(row, { initPodUid: made.metadata.uid! });
      }
      if (row.initPodUid !== pod.metadata.uid) return this.record(row, { initPodUid: pod.metadata.uid! });
      if (pod.status?.phase === 'Succeeded') return this.record(row, { initializedAt: now });
      if (pod.status?.phase === 'Failed') return this.giveUp(row, `its init Pod failed: ${initFailure(pod)}`);
      // Attached, formatted, initialized: each takes its time.
      return null;
    }
    // Initialized: the init Pod gone, the volume detached from its node, the claim let go of — then the PV is Released.
    const pod = await this.kube.pods.get(volumePoolInitPodName(row.id));
    if (pod) {
      if (!pod.metadata.deletionTimestamp) await this.kube.pods.delete(pod.metadata.name, { uid: pod.metadata.uid });
      return null;
    }
    const attached = (await this.kube.listVolumeAttachments()).some((va) => va.spec.source.persistentVolumeName === row.pvName);
    if (attached) return null;
    const claim = await claims.get(claimName);
    if (claim) {
      if (claim.metadata.uid !== row.claimUid) return this.giveUp(row, `its claim ${claimName} was replaced`);
      if (!claim.metadata.deletionTimestamp) await claims.delete(claimName, { uid: row.claimUid });
      return null;
    }
    const pv = await this.kube.getPersistentVolume(row.pvName!);
    if (!pv || pv.metadata.uid !== row.pvUid) return this.giveUp(row, `its PV ${row.pvName} is gone`);
    if (pv.spec.persistentVolumeReclaimPolicy !== 'Retain') return this.giveUp(row, `its PV ${row.pvName} is no longer Retained`);
    if (pv.status?.phase !== 'Released' || pv.spec.claimRef?.uid !== row.claimUid) return null;
    await this.record(row, { state: 'READY', readyAt: now, stateEnteredAt: now, leaseHolder: null, leaseExpiresAt: null });
    return null;
  }

  /**
   * Whether a runner that took a volume from this location's pool less than VOLUME_POOL_REFILL_HOLD_MS ago is still on
   * its way to READY, to stay: a refill then waits. A runner READY, FAILED, asked to sleep or deleted, or its mapping
   * gone, holds nothing; nor does any claim once the hold is over.
   */
  private async claimantStarting(now: Date): Promise<boolean> {
    const recent = await this.prisma.managedVolumePool.findMany({
      where: { ...this.location, mappingId: { not: null }, claimedAt: { gt: new Date(now.getTime() - VOLUME_POOL_REFILL_HOLD_MS) } },
      select: { mappingId: true },
    });
    if (recent.length === 0) return false;
    const starting = await this.prisma.managedRunner.count({
      where: { id: { in: recent.map((row) => row.mappingId!) }, desiredState: 'RUNNING', managementState: { in: [...STARTING_STATES] } },
    });
    return starting > 0;
  }

  /**
   * Why the pool's admission guard (deploy/managed-runner/admission/volume-pool-admission-webhook.template.json) is not
   * known to be in force, or null when it is: a dry run of a delete it must refuse — this fill's own claim, before its
   * volume is initialized — comes back refused by it. The rights the pool needs (claim delete, PV patch) are never used
   * unguarded: without the guard no fill gets as far as an initialized volume, and none is ever claimed.
   */
  private async guardProblem(row: VolumePoolRow): Promise<string | null> {
    try {
      await this.kube.persistentVolumeClaims.delete(volumePoolClaimName(row.id), { uid: row.claimUid!, dryRun: true });
    } catch (error) {
      if (error instanceof KubeApiError && error.message.includes(MANAGED_ADMISSION_DENIAL_MARKER)) return null;
      if (error instanceof KubeApiError && (error.status === 401 || error.status === 403)) {
        return `the guard probe was refused, but not by the guard: ${error.message.slice(0, ERROR_MAX)}`;
      }
      throw error;
    }
    return 'its admission guard is missing: a dry-run delete of a claim it must keep was admitted';
  }

  /** The fill is FAILED; its init Pod and its claim go, so nothing of it counts against the namespace's quota. */
  private async giveUp(row: VolumePoolRow, reason: string): Promise<null> {
    const { count } = await this.prisma.managedVolumePool.updateMany({
      where: { id: row.id, state: 'PREPARING', leaseHolder: this.holder },
      data: { state: 'FAILED', lastError: reason.slice(0, ERROR_MAX), stateEnteredAt: this.now(), leaseHolder: null, leaseExpiresAt: null },
    });
    if (count === 0) return null;
    this.log.warn(`volume pool ${row.id}: given up: ${reason}`);
    // A PV it was provisioned stays, Released and Retained, for an operator to delete (docs/managed-runner-volume-pool.md).
    await this.kube.pods.delete(volumePoolInitPodName(row.id), row.initPodUid ? { uid: row.initPodUid } : undefined)
      .catch((error: Error) => this.log.warn(`volume pool ${row.id}: init Pod not deleted: ${error.message}`));
    await this.kube.persistentVolumeClaims.delete(volumePoolClaimName(row.id), row.claimUid ? { uid: row.claimUid } : undefined)
      .catch((error: Error) => this.log.warn(`volume pool ${row.id}: claim not deleted: ${error.message}`));
    return null;
  }

  // ── giving volumes ────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * In the caller's transaction (the manager's, with the mapping's CREATE_PVC): one READY volume of the profile's
   * current shape, CLAIMED by `mapping`; null when there is none. The UPDATE is conditional on READY: of two mappings
   * after one volume, the second's waits for the first's transaction to end and then matches nothing, and moves on.
   */
  async take(tx: Prisma.TransactionClient, mapping: { id: string; runnerId: string }): Promise<VolumePoolRow | null> {
    if (!this.enabled) return null;
    const now = this.now();
    const ready = await tx.managedVolumePool.findMany({
      where: { ...this.location, ...this.shape, state: 'READY' },
      orderBy: [{ readyAt: 'asc' }, { id: 'asc' }],
      take: 4,
      select: { id: true },
    });
    for (const { id } of ready) {
      const { count } = await tx.managedVolumePool.updateMany({
        where: { id, state: 'READY' },
        data: { state: 'CLAIMED', mappingId: mapping.id, runnerId: mapping.runnerId, claimedAt: now, stateEnteredAt: now },
      });
      if (count === 1) return tx.managedVolumePool.findUniqueOrThrow({ where: { id } });
    }
    return null;
  }

  /** The volume `mappingId` claimed and has not bound yet, if any: a pass that claimed it may have stopped short. */
  claimOf(mappingId: string): Promise<VolumePoolRow | null> {
    return this.prisma.managedVolumePool.findFirst({ where: { mappingId, state: 'CLAIMED' } });
  }

  /**
   * Reserve a claimed volume's PV for its mapping's fixed-name claim: its claimRef moved from the pool's own deleted
   * claim (tested by UID) to `mr-data-<runner uuid>` with no UID. True once it is reserved (or already was); why not,
   * when the PV is gone, held by another claim, or the patch is refused. A failure that says nothing is thrown, for the
   * next pass to try again: the patch is the same patch.
   */
  async reserve(row: VolumePoolRow): Promise<true | string> {
    if (!row.pvName || !row.pvUid || !row.runnerId || !row.claimUid) return 'it is not a claimed pool volume';
    const pv = await this.kube.getPersistentVolume(row.pvName);
    if (!pv || pv.metadata.uid !== row.pvUid) return `its PV ${row.pvName} is gone`;
    const reserved = reservedClaimRef(row.runnerId, row.namespace);
    const held = pv.spec.claimRef;
    if (held?.name === reserved.name && held.namespace === reserved.namespace) return true;
    if (held?.name !== volumePoolClaimName(row.id) || held.uid !== row.claimUid) {
      return `its PV ${row.pvName} is held by ${held ? `${held.namespace ?? ''}/${held.name ?? ''}` : 'no claim'}`;
    }
    if (!this.kube.patchPersistentVolume) return 'this cluster client cannot reserve a PV';
    try {
      await this.kube.patchPersistentVolume(row.pvName, [
        { op: 'test', path: '/metadata/uid', value: row.pvUid },
        { op: 'test', path: '/spec/claimRef/uid', value: row.claimUid },
        { op: 'replace', path: '/spec/claimRef', value: reserved },
      ]);
      return true;
    } catch (error) {
      if (error instanceof KubeApiError && [403, 404, 409, 422].includes(error.status)) {
        return `reserving its PV was refused: ${error.message.slice(0, ERROR_MAX)}`;
      }
      throw error;
    }
  }

  /** A claimed volume its mapping will not use: FAILED, never offered again (its PV is left for an operator). */
  async drop(row: VolumePoolRow, reason: string): Promise<void> {
    await this.prisma.managedVolumePool.updateMany({
      where: { id: row.id, state: 'CLAIMED' },
      data: { state: 'FAILED', lastError: reason.slice(0, ERROR_MAX), stateEnteredAt: this.now() },
    });
  }

  /**
   * In the caller's transaction (the manager's, recording the PV its mapping's claim was bound to): the claimed volume
   * is that mapping's for good (BOUND), or — `used` false, the claim bound to another PV — was not used (FAILED).
   */
  async settle(tx: Prisma.TransactionClient, row: VolumePoolRow, used: boolean): Promise<void> {
    const now = this.now();
    await tx.managedVolumePool.updateMany({
      where: { id: row.id, state: 'CLAIMED' },
      data: used
        ? { state: 'BOUND', boundAt: now, stateEnteredAt: now }
        : { state: 'FAILED', lastError: 'its mapping\'s claim was bound to another PV', stateEnteredAt: now },
    });
  }
}

/** The one object under `object`'s name: created, or — a create whose answer was lost, or a pass repeated — read back. */
async function createOrReadBack<T extends PersistentVolumeClaim | Pod>(
  resource: { create(object: T): Promise<T>; get(name: string): Promise<T | null> },
  object: T,
): Promise<T> {
  try {
    return await resource.create(object);
  } catch (error) {
    const found = await resource.get(object.metadata.name);
    if (found) return found;
    throw error;
  }
}

/** What the kubelet said of a failed init Pod: its container's exit, or the Pod's reason. */
function initFailure(pod: Pod): string {
  const ended = pod.status?.containerStatuses?.find((c) => c.state?.terminated)?.state?.terminated;
  if (ended) return `exit ${ended.exitCode ?? 'unknown'}${ended.reason ? ` (${ended.reason})` : ''}`;
  return pod.status?.reason ?? pod.status?.message ?? 'no reason given';
}
