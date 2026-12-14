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
 *       VOLUME_POOL_FAILURE_BUDGET failures in an hour no new fill starts.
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
import { ManagedVolumePool, VOLUME_POOL_FAILURE_BUDGET } from './managed-volume-pool';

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
});
