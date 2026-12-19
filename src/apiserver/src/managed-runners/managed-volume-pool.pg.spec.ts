/**
 * The pool of blank data volumes (Tier 5A, managed-volume-pool.ts, docs/managed-runner-volume-pool.md): the pool and
 * the manager against the in-memory Kubernetes namespace of `test-support/fake-kube-client.ts` — its PV controller
 * (Retained PVs Released when their claim goes, a claim naming a PV bound to it when the PV is free or reserved for it)
 * and both admission configurations installed — over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from
 * empty. No cluster, kubeconfig or credential is involved, and the clock is the test's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-volume-pool.pg.spec.ts
 *
 *   (1) a fill goes through both guards to READY: its own claim, the PV it is provisioned, the init Pod admitted as
 *       built, the claim let go of once the Pod is done, the PV Released and retained; one fill at a time per
 *       location, and the pool kept at its size;
 *   (2) a new runner's claim is bound to a READY volume: its fixed-name claim names the PV and binds at once, the
 *       mapping counts the volume initialized from the claim, its first Pod (admitted by the unchanged guard) has no
 *       init-volume, and the row is BOUND to that mapping and PV;
 *   (3) claims are atomic: six owners, three replicas, two READY volumes — exactly two runners get one each, the
 *       others are provisioned on demand, and no PV is recorded twice;
 *   (4) no volume is used twice: the database keeps a BOUND or FAILED row where it is and its volume and mapping as
 *       recorded; the manager's identity can neither move a runner's PV to another claim nor delete a runner's claim;
 *       a Pod on a pool claim is refused once its volume is made; a fill provisioned a runner's PV gives up;
 *   (5) falls back cleanly: a pool that is off or empty gives nothing and the claim is provisioned on demand, with
 *       init-volume; a claimed volume whose PV cannot be reserved is FAILED and never offered again; a pass that
 *       stopped between the claim and the PVC goes on with the volume it claimed;
 *   (6) a fill that cannot finish is given up and cleaned away: an init Pod that fails, a guard that is missing; after
 *       VOLUME_POOL_FAILURE_BUDGET failures in an hour no new fill starts;
 *   (7) the refill follows the claiming runner's start: no fill starts, and no fill under way formats, while a runner
 *       that took a volume less than VOLUME_POOL_REFILL_HOLD_MS ago is still starting; READY, a failure, a deletion or
 *       the hold's end lets it go, and a new apiserver process reads the same hold from the database.
 *
 * Not destructive: every row belongs to a user, a location or a pool row this run creates.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedRunner, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { managedRunnerWorld, quiet } from '../test-support/managed-runner-world';
import { KubeApiError, type PersistentVolumeClaim, type Pod } from './kube-client';
import { MANAGED_ADMISSION_DENIAL_MARKER } from './managed-runner-admission';
import { ManagedRunnerManager } from './managed-runner-manager';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import {
  buildManagedPod,
  buildVolumePoolInitPod,
  managedPodName,
  managedPvcName,
  reservedClaimRef,
  volumePoolClaimName,
  volumePoolIdOfInitPod,
  volumePoolInitPodName,
} from './managed-runner-resources';
import { ManagedVolumePool, VOLUME_POOL_FAILURE_BUDGET, VOLUME_POOL_REFILL_HOLD_MS } from './managed-volume-pool';

const URL = process.env.COORDINATOR_PG_URL;

test('managed volume pool: blank volumes made through the guards, claimed once, never shared', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  /** A managed runner world whose managers keep a pool of `size` (the profile's `volumePool`). */
  function poolWorld(size: number) {
    const w = managedRunnerWorld(db);
    const profile: ManagedRunnerProfile = { ...w.profile, volumePool: { size } };
    const location = { clusterKey: profile.clusterKey, namespace: profile.kubernetes.namespace };
    const pool = (holder = 'replica-a', sized = profile) => new ManagedVolumePool(w.prisma, w.cluster.client(), sized, { holder, now: w.now, log: quiet });
    const manager = (holder: string, volumePool: ManagedVolumePool | null = pool(holder), delayMs = 0) =>
      new ManagedRunnerManager(w.prisma, w.cluster.client({ delayMs }), profile, {
        holder, now: w.now, random: () => 0.5, log: quiet, ownLocationOnly: true, ...(volumePool ? { volumePool } : {}),
      });
    const rows = () => db.managedVolumePool.findMany({ where: location, orderBy: { createdAt: 'asc' } });

    /** Passes of `filler`, the kubelet ending each running init Pod done (or with `exitCode`), until `size` are READY. */
    async function fill(filler = pool(), options: { exitCode?: number; until?: () => Promise<boolean>; rounds?: number } = {}) {
      const until = options.until ?? (async () => (await rows()).filter((row) => row.state === 'READY').length >= size
        && (await rows()).every((row) => row.state !== 'PREPARING'));
      for (let round = 0; round < (options.rounds ?? 40); round += 1) {
        await filler.replenish();
        for (const pod of w.cluster.all<Pod>('pods')) {
          if (volumePoolIdOfInitPod(pod.metadata.name) && pod.status?.phase === 'Running') w.cluster.stopPod(pod.metadata.name, options.exitCode ?? 0);
        }
        if (await until()) return;
      }
      assert.fail(`the pool did not settle: ${JSON.stringify((await rows()).map((row) => [row.state, row.lastError]))}`);
    }

    return { ...w, profile, location, pool, manager, rows, fill };
  }

  const initOf = (pod: Pod | undefined) => (pod?.spec.initContainers as Array<{ name: string }> | undefined)?.map((c) => c.name) ?? [];

  await t.test('(1) a fill goes through both guards to READY, one at a time, and the pool is kept at its size', async () => {
    const w = poolWorld(2);
    const filler = w.pool();
    await filler.replenish();
    let [first] = await w.rows();
    assert.equal(first.state, 'PREPARING');
    // The steps of one pass: its claim, its PV, the guard's probe, its init Pod — admitted as built.
    const initPod = w.cluster.object<Pod>('pods', volumePoolInitPodName(first.id));
    assert.ok(initPod, 'the init Pod was admitted');
    assert.deepEqual(initPod.spec.volumes, [{ name: 'user-state', persistentVolumeClaim: { claimName: volumePoolClaimName(first.id) } }]);
    first = (await db.managedVolumePool.findUniqueOrThrow({ where: { id: first.id } }));
    assert.ok(first.claimUid && first.pvName && first.pvUid && first.volumeHandle && first.initPodUid);
    assert.equal(first.initializedAt, null);
    // A second replica's pass starts no second fill while one is under way: one PREPARING row per location.
    await w.pool('replica-b').replenish();
    assert.equal((await w.rows()).length, 1);

    await w.fill(filler);
    const ready = await w.rows();
    assert.deepEqual(ready.map((row) => row.state), ['READY', 'READY']);
    for (const row of ready) {
      assert.ok(row.initializedAt && row.readyAt && row.pvUid && row.volumeHandle, JSON.stringify(row));
      assert.equal(row.mappingId, null);
      assert.equal(row.runnerId, null);
      const pv = w.cluster.persistentVolumes.get(row.pvName!)!;
      assert.equal(pv.status?.phase, 'Released', 'its claim let go of, the PV retained');
      assert.equal(pv.spec.persistentVolumeReclaimPolicy, 'Retain');
      assert.equal(pv.spec.claimRef?.uid, row.claimUid, 'and bound to nothing that exists');
    }
    assert.deepEqual(w.cluster.all<PersistentVolumeClaim>('persistentvolumeclaims').map((c) => c.metadata.name), [], 'no pool claim is left');
    assert.deepEqual(w.cluster.all<Pod>('pods').map((p) => p.metadata.name), [], 'no init Pod is left');
    assert.equal(w.cluster.volumeAttachments.size, 0);
    // Full: more passes make nothing.
    await filler.replenish();
    assert.equal((await w.rows()).length, 2);
  });

  await t.test('(2) a new runner is provisioned on a READY volume: its own claim, bound at once, no init-volume, the row BOUND', async () => {
    const w = poolWorld(1);
    await w.fill();
    const [row] = await w.rows();
    const m = w.manager('replica-a');
    const ownerId = await w.makeUser('pooled');
    await w.service.ensure(ownerId, 'ensure-pooled');
    const outcomes = await w.drive(ownerId, ['READY'], m);
    assert.equal(outcomes.at(-1), 'READY', outcomes.join(' → '));
    const mapping = await w.mappingOf(ownerId);

    const claim = w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', managedPvcName(mapping.runnerId))!;
    assert.equal(claim.spec.volumeName, row.pvName, 'the fixed-name claim names the pool volume');
    assert.equal(claim.status?.phase, 'Bound');
    assert.equal(mapping.pvcUid, claim.metadata.uid);
    assert.equal(mapping.pvUid, row.pvUid);
    assert.equal(mapping.volumeHandle, row.volumeHandle);
    const pod = w.cluster.object<Pod>('pods', managedPodName(mapping.runnerId));
    assert.deepEqual(initOf(pod), [], 'the volume was made: its first Pod omits init-volume');
    const settled = await db.managedVolumePool.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(settled.state, 'BOUND');
    assert.equal(settled.mappingId, mapping.id);
    assert.equal(settled.runnerId, mapping.runnerId);
    assert.ok(settled.claimedAt && settled.boundAt && mapping.volumeInitializedAt);
    assert.ok(mapping.volumeInitializedAt <= settled.boundAt, 'counted initialized from the claim, before the Pod');
    const pv = w.cluster.persistentVolumes.get(row.pvName!)!;
    assert.deepEqual(
      { name: pv.spec.claimRef?.name, namespace: pv.spec.claimRef?.namespace, uid: pv.spec.claimRef?.uid },
      { name: managedPvcName(mapping.runnerId), namespace: w.location.namespace, uid: claim.metadata.uid },
    );

    // The same profile with no volume READY: on demand, as before the pool, and the first Pod initializes it.
    const other = await w.makeUser('on-demand');
    await w.service.ensure(other, 'ensure-on-demand');
    assert.equal((await w.drive(other, ['READY'], m)).at(-1), 'READY');
    const onDemand = await w.mappingOf(other);
    assert.equal(w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', managedPvcName(onDemand.runnerId))!.spec.volumeName, `pvc-${onDemand.pvcUid}`);
    assert.deepEqual(initOf(w.cluster.object<Pod>('pods', managedPodName(onDemand.runnerId))), ['private-volume-directories']);
  });

  await t.test('(3) six owners, three replicas, two READY volumes: exactly two runners get one each, the rest on demand', async () => {
    const w = poolWorld(2);
    await w.fill();
    const owners = await Promise.all(Array.from({ length: 6 }, (_, i) => w.makeUser(`race-${i}`)));
    await Promise.all(owners.map((owner, i) => w.service.ensure(owner, `ensure-race-${i}`)));
    const mappings = await Promise.all(owners.map((owner) => w.mappingOf(owner)));
    const replicas = ['replica-a', 'replica-b', 'replica-c'].map((holder) => w.manager(holder, w.pool(holder), 1));
    for (let round = 0; round < 4; round += 1) {
      await Promise.all(replicas.flatMap((replica) => mappings.map((mapping) => replica.reconcile(mapping.id).catch(() => 'ERROR'))));
    }
    for (const owner of owners) assert.equal((await w.drive(owner, ['READY'], replicas[0])).at(-1), 'READY');

    const after: ManagedRunner[] = await Promise.all(owners.map((owner) => w.mappingOf(owner)));
    const rows = await w.rows();
    assert.deepEqual(rows.map((row) => row.state).sort(), ['BOUND', 'BOUND']);
    const byMapping = new Map(rows.map((row) => [row.mappingId!, row]));
    assert.equal(byMapping.size, 2, 'two distinct mappings');
    const pooled = after.filter((mapping) => byMapping.has(mapping.id));
    assert.equal(pooled.length, 2);
    for (const mapping of pooled) {
      const row = byMapping.get(mapping.id)!;
      assert.equal(mapping.pvUid, row.pvUid);
      assert.equal(mapping.runnerId, row.runnerId);
      assert.deepEqual(initOf(w.cluster.object<Pod>('pods', managedPodName(mapping.runnerId))), []);
    }
    for (const mapping of after.filter((m) => !byMapping.has(m.id))) {
      assert.ok(!rows.some((row) => row.pvUid === mapping.pvUid), 'an on-demand runner never holds a pool volume');
      assert.deepEqual(initOf(w.cluster.object<Pod>('pods', managedPodName(mapping.runnerId))), ['private-volume-directories']);
    }
    assert.equal(new Set(after.map((m) => m.volumeHandle)).size, after.length, 'no volume recorded twice');
  });

  await t.test('(4) no volume is used twice: the database, the guard and the fill each refuse it', async () => {
    const w = poolWorld(2);
    await w.fill();
    const owner = await w.makeUser('tenant-a');
    await w.service.ensure(owner, 'ensure-tenant-a');
    const m = w.manager('replica-a');
    assert.equal((await w.drive(owner, ['READY'], m)).at(-1), 'READY');
    const tenant = await w.mappingOf(owner);
    const bound = (await w.rows()).find((row) => row.state === 'BOUND')!;
    const ready = (await w.rows()).find((row) => row.state === 'READY')!;

    // The database: a BOUND row is never offered again, nor its volume or mapping changed; a READY one never skips CLAIMED.
    const refused = async (statement: string, values: unknown[], label: string) => {
      await assert.rejects(sql.query(statement, values), (error: { code?: string }) => error.code === '23514', label);
    };
    await refused(`UPDATE managed_volume_pool SET state = 'READY', mapping_id = NULL, runner_id = NULL WHERE id = $1`, [bound.id], 'BOUND back to READY');
    await refused(`UPDATE managed_volume_pool SET mapping_id = gen_random_uuid() WHERE id = $1`, [bound.id], 'another mapping');
    await refused(`UPDATE managed_volume_pool SET pv_uid = 'another' WHERE id = $1`, [bound.id], 'another PV');
    await refused(`UPDATE managed_volume_pool SET volume_handle = 'another' WHERE id = $1`, [ready.id], 'another volume handle');
    await refused(`UPDATE managed_volume_pool SET state = 'BOUND', mapping_id = $2, runner_id = $3, claimed_at = now(), bound_at = now() WHERE id = $1`,
      [ready.id, tenant.id, tenant.runnerId], 'READY straight to BOUND');
    await refused(`UPDATE managed_volume_pool SET state = 'FAILED', last_error = 'x' WHERE id = $1`, [bound.id], 'BOUND to FAILED');
    await assert.rejects(
      sql.query(`INSERT INTO managed_volume_pool (id, cluster_key, namespace, storage_class, capacity, state, claim_uid, pv_name, pv_uid, volume_handle, initialized_at, ready_at, updated_at)
                 VALUES (gen_random_uuid(), $1, $2, 'x', '1Gi', 'READY', gen_random_uuid()::text, 'copy', 'copy', $3, now(), now(), now())`,
      [w.location.clusterKey, 'elsewhere', bound.volumeHandle]),
      (error: { code?: string }) => error.code === '23505', 'a second row of the same volume');
    assert.equal((await db.managedVolumePool.findUniqueOrThrow({ where: { id: bound.id } })).state, 'BOUND');

    // The guard: even the manager's identity cannot hand a runner's PV to another claim, or delete a runner's claim.
    const client = w.cluster.client();
    await assert.rejects(
      client.patchPersistentVolume!(bound.pvName!, [{ op: 'replace', path: '/spec/claimRef', value: reservedClaimRef('99999999-9999-4999-8999-999999999999', w.location.namespace) }]),
      (error: Error) => error instanceof KubeApiError && error.message.includes(`${MANAGED_ADMISSION_DENIAL_MARKER}: NOT_CLAIMED`),
    );
    await assert.rejects(
      client.patchPersistentVolume!(ready.pvName!, [{ op: 'replace', path: '/spec/claimRef', value: reservedClaimRef(tenant.runnerId, w.location.namespace) }]),
      (error: Error) => error instanceof KubeApiError && error.message.includes(`${MANAGED_ADMISSION_DENIAL_MARKER}: NOT_CLAIMED`),
      'an unclaimed READY volume is reserved for nobody',
    );
    await assert.rejects(
      client.persistentVolumeClaims.delete(managedPvcName(tenant.runnerId)),
      (error: Error) => error instanceof KubeApiError && error.message.includes(`${MANAGED_ADMISSION_DENIAL_MARKER}: DATA_VOLUME`),
    );
    assert.ok(w.cluster.object('persistentvolumeclaims', managedPvcName(tenant.runnerId)), 'the runner\'s claim is where it was');
    assert.equal(w.cluster.persistentVolumes.get(bound.pvName!)!.spec.claimRef?.name, managedPvcName(tenant.runnerId));

    // The Pod guard: a Pod on a pool claim once its volume is made, or by anyone but the manager, is refused.
    const lateInit = buildVolumePoolInitPod(ready.id, w.profile);
    await assert.rejects(client.pods.create(lateInit),
      (error: Error) => error.message.includes(`${MANAGED_ADMISSION_DENIAL_MARKER}: NOT_RESERVED`), 'a READY volume gets no init Pod');
    // And the runner's own Pod rule is unchanged on a pooled volume: another name on its claim is refused.
    const impostor = buildManagedPod({ ownerId: owner, runnerId: tenant.runnerId, generation: tenant.generation, namespace: w.location.namespace }, tenant.pvcUid!, w.profile);
    impostor.metadata.name = `${managedPodName(tenant.runnerId)}-copy`;
    await assert.rejects(client.pods.create(impostor), (error: Error) => error.message.includes(`${MANAGED_ADMISSION_DENIAL_MARKER}: NOT_THE_FIXED_NAME`));

    // The fill: a PV some runner records is nobody's blank volume, whatever the provisioner says.
    const x = poolWorld(1);
    const victim = await x.makeUser('victim');
    await x.service.ensure(victim, 'ensure-victim');
    assert.equal((await x.drive(victim, ['READY'], x.manager('replica-a', null))).at(-1), 'READY');
    const victimMapping = await x.mappingOf(victim);
    x.cluster.autoBind = false;
    const filler = x.pool();
    await filler.replenish();
    const [row] = (await x.rows()).filter((r) => r.state === 'PREPARING');
    assert.ok(row?.claimUid, 'the fill made its claim');
    // A provisioner gone wrong binds the pool's claim to the victim's PV.
    const victimPv = [...x.cluster.persistentVolumes.values()].find((pv) => pv.metadata.uid === victimMapping.pvUid)!;
    victimPv.spec.claimRef = { namespace: x.location.namespace, name: volumePoolClaimName(row.id), uid: row.claimUid! };
    x.cluster.mutate<PersistentVolumeClaim>('persistentvolumeclaims', volumePoolClaimName(row.id), (claim) => {
      claim.spec.volumeName = victimPv.metadata.name;
      claim.status = { phase: 'Bound' };
    });
    await filler.replenish();
    const given = await db.managedVolumePool.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(given.state, 'FAILED');
    assert.match(String(given.lastError), /is a runner's recorded volume/);
    assert.equal(given.pvUid, null, 'the victim\'s volume was never recorded as a pool volume');
  });

  await t.test('(5) a pool that is off or empty gives nothing; a volume that cannot be reserved is dropped; a stopped claim goes on', async () => {
    // Off: size 0, the section kept. A READY volume from before stays READY and unused.
    const w = poolWorld(1);
    await w.fill();
    const [kept] = await w.rows();
    const off = w.pool('replica-a', { ...w.profile, volumePool: { size: 0 } });
    assert.equal(off.enabled, false);
    const offOwner = await w.makeUser('pool-off');
    await w.service.ensure(offOwner, 'ensure-pool-off');
    assert.equal((await w.drive(offOwner, ['READY'], w.manager('replica-a', off))).at(-1), 'READY');
    const offMapping = await w.mappingOf(offOwner);
    assert.notEqual(offMapping.pvUid, kept.pvUid);
    assert.deepEqual(initOf(w.cluster.object<Pod>('pods', managedPodName(offMapping.runnerId))), ['private-volume-directories']);
    await off.replenish();
    assert.deepEqual((await w.rows()).map((row) => row.state), ['READY'], 'off: no fill started, nothing claimed');

    // Empty: nothing READY (one fill under way) — on demand at once, nothing waited for.
    const e = poolWorld(1);
    await e.pool().replenish();
    assert.deepEqual((await e.rows()).map((row) => row.state), ['PREPARING']);
    const emptyOwner = await e.makeUser('pool-empty');
    await e.service.ensure(emptyOwner, 'ensure-pool-empty');
    assert.equal((await e.drive(emptyOwner, ['READY'], e.manager('replica-a'))).at(-1), 'READY');
    const emptyMapping = await e.mappingOf(emptyOwner);
    assert.equal(e.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', managedPvcName(emptyMapping.runnerId))!.spec.volumeName, `pvc-${emptyMapping.pvcUid}`);
    assert.deepEqual(initOf(e.cluster.object<Pod>('pods', managedPodName(emptyMapping.runnerId))), ['private-volume-directories']);

    // Cannot be reserved: its PV is gone. FAILED, never offered again, and the runner provisioned on demand with init.
    const r = poolWorld(1);
    await r.fill();
    const [lost] = await r.rows();
    r.cluster.persistentVolumes.delete(lost.pvName!);
    const lostOwner = await r.makeUser('pv-lost');
    await r.service.ensure(lostOwner, 'ensure-pv-lost');
    assert.equal((await r.drive(lostOwner, ['READY'], r.manager('replica-a'))).at(-1), 'READY');
    const lostMapping = await r.mappingOf(lostOwner);
    const dropped = await db.managedVolumePool.findUniqueOrThrow({ where: { id: lost.id } });
    assert.equal(dropped.state, 'FAILED');
    assert.equal(dropped.mappingId, lostMapping.id, 'the claim it was is kept on the row');
    assert.match(String(dropped.lastError), /is gone/);
    assert.deepEqual(initOf(r.cluster.object<Pod>('pods', managedPodName(lostMapping.runnerId))), ['private-volume-directories']);
    assert.equal(r.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', managedPvcName(lostMapping.runnerId))!.spec.volumeName, `pvc-${lostMapping.pvcUid}`);

    // A pass that fails between the claim and the PVC (the reservation's answer lost): the next one goes on with it.
    const s = poolWorld(1);
    await s.fill();
    const [claimed] = await s.rows();
    const stoppedOwner = await s.makeUser('stopped-claim');
    await s.service.ensure(stoppedOwner, 'ensure-stopped-claim');
    s.cluster.inject({ op: 'patchPersistentVolume', mode: 'status', status: 500 });
    assert.equal((await s.drive(stoppedOwner, ['READY'], s.manager('replica-a'))).at(-1), 'READY');
    const stoppedMapping = await s.mappingOf(stoppedOwner);
    const resumed = await db.managedVolumePool.findUniqueOrThrow({ where: { id: claimed.id } });
    assert.equal(resumed.state, 'BOUND');
    assert.equal(resumed.mappingId, stoppedMapping.id);
    assert.equal(stoppedMapping.pvUid, claimed.pvUid);
    assert.equal(s.cluster.count('patchPersistentVolume'), 2, 'the one patch, sent again');
  });

  await t.test('(6) a fill that cannot finish is given up and cleaned away, and the failure budget stops new fills', async () => {
    const w = poolWorld(1);
    // An init Pod that fails: FAILED, its Pod and claim deleted (the claim's delete admitted for a FAILED row).
    await w.fill(w.pool(), { exitCode: 1, until: async () => (await w.rows()).some((row) => row.state === 'FAILED') });
    const [failed] = await w.rows();
    assert.equal(failed.state, 'FAILED');
    assert.match(String(failed.lastError), /init Pod failed: exit 1/);
    assert.equal(w.cluster.object('pods', volumePoolInitPodName(failed.id)), undefined);
    assert.equal(w.cluster.object('persistentvolumeclaims', volumePoolClaimName(failed.id)), undefined);

    // A guard that is missing: the probe's dry-run delete is admitted, so no init Pod is made and the fill fails.
    w.cluster.volumeAdmission = undefined;
    await w.fill(w.pool(), { until: async () => (await w.rows()).filter((row) => row.state === 'FAILED').length >= 2 });
    const unguarded = (await w.rows())[1];
    assert.match(String(unguarded.lastError), /admission guard is missing/);
    assert.equal(unguarded.initPodUid, null, 'no Pod was made on an unguarded fill');

    // The budget: a third failure, and then no new fill starts within the hour.
    w.cluster.volumeAdmission = undefined;
    await w.fill(w.pool(), { until: async () => (await w.rows()).filter((row) => row.state === 'FAILED').length >= VOLUME_POOL_FAILURE_BUDGET });
    await w.pool().replenish();
    assert.equal((await w.rows()).length, VOLUME_POOL_FAILURE_BUDGET, 'no new fill within the hour');
    w.advance(61 * 60_000);
    await w.pool().replenish();
    assert.equal((await w.rows()).length, VOLUME_POOL_FAILURE_BUDGET + 1, 'an hour on, one starts again');
  });

  // ── (7) the refill follows the claiming runner's start ──────────────────────────────────────────────────────────────

  /** A new owner's runner reconciled by `m` until its Pod is made and it waits for its first heartbeat (STARTING). */
  async function startingOn(w: ReturnType<typeof poolWorld>, label: string, m: ManagedRunnerManager): Promise<{ ownerId: string; mapping: ManagedRunner }> {
    const ownerId = await w.makeUser(label);
    await w.service.ensure(ownerId, `ensure-${label}`);
    for (let round = 0; round < 40; round += 1) {
      const mapping = await w.mappingOf(ownerId);
      if (mapping.managementState === 'STARTING' && mapping.podUid) return { ownerId, mapping };
      await m.reconcile(mapping.id);
    }
    return assert.fail(`${label} did not reach STARTING: ${(await w.mappingOf(ownerId)).managementState}`);
  }
  /** The row `mapping` took, and how long ago, by the test's clock. */
  async function takenBy(w: ReturnType<typeof poolWorld>, mapping: ManagedRunner) {
    const row = await db.managedVolumePool.findFirstOrThrow({ where: { mappingId: mapping.id } });
    assert.ok(row.claimedAt, 'the volume was claimed');
    return { row, sinceClaim: () => w.now().getTime() - row.claimedAt!.getTime() };
  }
  const preparing = async (w: ReturnType<typeof poolWorld>) => (await w.rows()).filter((row) => row.state === 'PREPARING');
  const initPods = (w: ReturnType<typeof poolWorld>) => w.cluster.all<Pod>('pods').filter((pod) => volumePoolIdOfInitPod(pod.metadata.name));

  await t.test('(7a) the refill waits while the claiming runner starts, and starts once it is READY', async () => {
    const w = poolWorld(1);
    await w.fill();
    const m = w.manager('replica-a');
    const filler = w.pool('replica-a');
    const { ownerId, mapping } = await startingOn(w, 'hold-ready', m);
    const { row, sinceClaim } = await takenBy(w, mapping);
    assert.equal(row.state, 'BOUND', 'its claim is bound and its Pod made: the volume is being mapped and mounted');

    await filler.replenish();
    assert.deepEqual(await preparing(w), [], 'no refill while the claiming runner starts');
    w.advance(VOLUME_POOL_REFILL_HOLD_MS - 5_000 - sinceClaim());
    await filler.replenish();
    assert.deepEqual(await preparing(w), [], `still none ${sinceClaim()} ms after the claim`);
    assert.deepEqual(initPods(w), [], 'and no format on the node');

    assert.equal((await w.drive(ownerId, ['READY'], m)).at(-1), 'READY');
    assert.ok(sinceClaim() < VOLUME_POOL_REFILL_HOLD_MS, 'READY before the hold is over');
    await filler.replenish();
    const [refill] = await preparing(w);
    assert.ok(refill, 'the refill starts on the first pass after READY');
    assert.ok(w.cluster.object<Pod>('pods', volumePoolInitPodName(refill.id)), 'its init Pod made in the same pass');
    await w.fill(filler);
    assert.deepEqual((await w.rows()).map((r) => r.state), ['BOUND', 'READY'], 'the pool is back at its size');
  });

  await t.test('(7b) the hold is bounded: a runner still starting VOLUME_POOL_REFILL_HOLD_MS after its claim no longer holds the refill', async () => {
    const w = poolWorld(1);
    await w.fill();
    const filler = w.pool('replica-a');
    const { mapping } = await startingOn(w, 'hold-timeout', w.manager('replica-a'));
    const { sinceClaim } = await takenBy(w, mapping);
    w.advance(VOLUME_POOL_REFILL_HOLD_MS - 1 - sinceClaim());
    await filler.replenish();
    assert.deepEqual(await preparing(w), [], 'held up to the last millisecond');
    w.advance(1);
    await filler.replenish();
    assert.equal((await w.mappingOf(mapping.ownerId)).managementState, 'STARTING', 'the runner is still starting');
    assert.equal((await preparing(w)).length, 1, 'the refill starts once the hold is over');
    await w.fill(filler);
  });

  await t.test('(7c) a claiming runner that fails to start no longer holds the refill', async () => {
    const w = poolWorld(1);
    const profile: ManagedRunnerProfile = { ...w.profile, lifecycle: { ...w.profile.lifecycle, startupDeadlineSeconds: 30 } };
    await w.fill();
    const filler = w.pool('replica-a');
    const m = new ManagedRunnerManager(w.prisma, w.cluster.client(), profile, {
      holder: 'replica-a', now: w.now, random: () => 0.5, log: quiet, ownLocationOnly: true, volumePool: w.pool('replica-a', profile),
    });
    const { mapping } = await startingOn(w, 'hold-failed', m);
    const { sinceClaim } = await takenBy(w, mapping);
    await filler.replenish();
    assert.deepEqual(await preparing(w), []);
    // It never reports in: the manager fails it at its startup deadline, well inside the hold.
    w.advance(31_000);
    assert.equal(await m.reconcile(mapping.id), 'FAILED');
    assert.equal((await w.mappingOf(mapping.ownerId)).managementState, 'FAILED');
    assert.ok(sinceClaim() < VOLUME_POOL_REFILL_HOLD_MS, `failed ${sinceClaim()} ms after the claim, inside the hold`);
    await filler.replenish();
    assert.equal((await preparing(w)).length, 1, 'the refill starts as soon as it has failed');
    await w.fill(filler);
  });

  await t.test('(7d) a claiming runner deleted while it starts no longer holds the refill', async () => {
    // What a deletion leaves on the mapping (this version has no delete path of its own: refuseUnsupported).
    const d = poolWorld(1);
    await d.fill();
    const deleted = await startingOn(d, 'hold-deleted', d.manager('replica-a'));
    await d.pool().replenish();
    assert.deepEqual(await preparing(d), []);
    await db.managedRunner.update({
      where: { id: deleted.mapping.id },
      data: { desiredState: 'DELETED', managementState: 'DELETING', stateEnteredAt: d.now(), revision: { increment: 1 } },
    });
    await d.pool().replenish();
    assert.equal((await preparing(d)).length, 1, 'a deleted runner holds nothing');
    assert.ok((await takenBy(d, deleted.mapping)).sinceClaim() < VOLUME_POOL_REFILL_HOLD_MS);

    // Its mapping gone, as the account purge's own statement removes it (account-purge.ts): nothing left to wait for.
    const p = poolWorld(1);
    await p.fill();
    const purged = await startingOn(p, 'hold-purged', p.manager('replica-a'));
    await p.pool().replenish();
    assert.deepEqual(await preparing(p), []);
    const took = await takenBy(p, purged.mapping);
    await sql.query('DELETE FROM managed_runner WHERE owner_id = $1::uuid', [purged.ownerId]);
    await p.pool().replenish();
    assert.equal((await preparing(p)).length, 1, 'a purged runner holds nothing');
    assert.ok(took.sinceClaim() < VOLUME_POOL_REFILL_HOLD_MS);
  });

  await t.test('(7e) an apiserver restart in between: the new process holds while the runner starts, then refills', async () => {
    const w = poolWorld(1);
    await w.fill();
    const before = w.manager('process-1');
    const { ownerId, mapping } = await startingOn(w, 'hold-restart', before);
    await w.pool('process-1').replenish();
    assert.deepEqual(await preparing(w), []);

    // The process is gone; a new one, with a new lease identity and nothing in memory, takes over.
    const filler = w.pool('process-2');
    const after = w.manager('process-2', filler);
    await filler.replenish();
    assert.deepEqual(await preparing(w), [], 'the new process holds the refill too: the hold is read from the database');
    const { sinceClaim } = await takenBy(w, mapping);
    // The runner reports in and the new process drives it to READY (once the old process's lease on it has run out).
    const outcomes = await w.drive(ownerId, ['READY'], after);
    assert.equal(outcomes.at(-1), 'READY', outcomes.join(' → '));
    await filler.replenish();
    assert.equal((await preparing(w)).length, 1, `the new process refills after READY (${sinceClaim()} ms after the claim)`);
    await w.fill(filler);
    assert.deepEqual((await w.rows()).map((r) => r.state), ['BOUND', 'READY']);

    // And a restart that comes while the runner never gets anywhere: the next process's refill follows the hold's end.
    const x = poolWorld(1);
    await x.fill();
    const stuck = await startingOn(x, 'hold-restart-stuck', x.manager('process-1'));
    await x.pool('process-1').replenish();
    const took = await takenBy(x, stuck.mapping);
    x.advance(VOLUME_POOL_REFILL_HOLD_MS - took.sinceClaim());
    await x.pool('process-2').replenish();
    assert.equal((await preparing(x)).length, 1, 'the new process refills once the hold is over');
  });

  await t.test('(7f) timeline: the worker\'s pass order, the runner READY first, then the refill and its format', async () => {
    // Each tick is one worker pass in production's order (reconcile the due mappings, then replenish the pool), 250 ms
    // apart like the Bound re-kick. The runner reports in MOUNT_AND_START_MS after its Pod is made — the production
    // sample's attach, map+mount (1.80 s uncontended) and runner start; a model, not a measurement.
    const MOUNT_AND_START_MS = 5_000;
    const w = poolWorld(1);
    await w.fill();
    const m = w.manager('replica-a');
    const filler = w.pool('replica-a');
    const ownerId = await w.makeUser('timeline');
    const t0 = w.now().getTime();
    await w.service.ensure(ownerId, 'ensure-timeline');
    const marks: Record<string, number> = {};
    const mark = (name: string) => { marks[name] ??= w.now().getTime() - t0; };
    for (let tick = 0; tick < 1_000 && marks.refillInitPod === undefined; tick += 1) {
      const mapping = await w.mappingOf(ownerId);
      await m.reconcile(mapping.id);
      const after = await w.mappingOf(ownerId);
      if ((await db.managedVolumePool.count({ where: { mappingId: after.id } })) > 0) mark('claimed');
      if (after.podUid) mark('podCreated');
      if (after.managementState === 'STARTING' && marks.podCreated !== undefined && w.now().getTime() - t0 - marks.podCreated >= MOUNT_AND_START_MS) {
        await w.heartbeat(after.runnerId);
      }
      if (after.managementState === 'READY') mark('ready');
      await filler.replenish();
      const [refill] = await preparing(w);
      if (refill) mark('refillStarted');
      if (refill && w.cluster.object<Pod>('pods', volumePoolInitPodName(refill.id))) mark('refillInitPod');
      w.advance(250);
    }
    t.diagnostic(`timeline ms from signup: ${JSON.stringify(marks)}`);
    assert.ok(marks.claimed !== undefined && marks.podCreated !== undefined && marks.ready !== undefined && marks.refillInitPod !== undefined, JSON.stringify(marks));
    assert.ok(marks.podCreated + MOUNT_AND_START_MS <= marks.ready, 'the runner mounted and started before READY');
    assert.ok(marks.refillStarted >= marks.ready, 'the refill started after READY');
    assert.ok(marks.refillInitPod >= marks.ready, 'its format (the init Pod\'s first mount) after READY: no overlap with the runner\'s mount');
    assert.ok(marks.refillStarted - marks.ready <= 250, 'on the first pass after READY');
  });

  await t.test('(7g) a fill already under way formats nothing while a claiming runner starts', async () => {
    const w = poolWorld(2);
    await w.fill();
    const m = w.manager('replica-a');
    const filler = w.pool('replica-a');
    // A first runner takes one volume and is READY; the refill starts, but its init Pod's create is refused once.
    const first = await w.makeUser('first');
    await w.service.ensure(first, 'ensure-first');
    assert.equal((await w.drive(first, ['READY'], m)).at(-1), 'READY');
    w.cluster.inject({ op: 'create', kind: 'pods', mode: 'status', status: 500 });
    await filler.replenish();
    const [under] = await preparing(w);
    assert.ok(under?.pvUid, 'a fill under way, its volume provisioned');
    assert.equal(under.initPodUid, null, 'its init Pod not made yet');

    // A second runner takes the other READY volume and starts: the fill under way waits to format.
    const second = await startingOn(w, 'second', m);
    await filler.replenish();
    await filler.replenish();
    assert.deepEqual(initPods(w), [], 'no init Pod while the second runner starts');
    assert.equal((await db.managedVolumePool.findUniqueOrThrow({ where: { id: under.id } })).state, 'PREPARING');

    assert.equal((await w.drive(second.ownerId, ['READY'], m)).at(-1), 'READY');
    await filler.replenish();
    assert.ok(w.cluster.object<Pod>('pods', volumePoolInitPodName(under.id)), 'its init Pod is made once the runner is READY');
    await w.fill(filler);
  });
});
