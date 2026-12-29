/**
 * The Cloud Machines of a closed account when it is purged (managed-runner-account-deletion.ts, called by
 * users/account-purge.ts): their disks go, storage behind them included, before the rows that say whose they were. The
 * manager against the in-memory Kubernetes namespace of `test-support/fake-kube-client.ts` with both admission
 * configurations installed, and against the Docker channel double, over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty. No cluster, Docker host or credential is involved.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-account-deletion.pg.spec.ts
 *
 *   1. a sleeping machine: the PV's reclaim policy is changed to Delete before its claim is deleted, claim, PV and
 *      Secret are gone, the storage goes back to the pool, and the row can go;
 *   2. a running machine keeps its disk until it is proven stopped: refused, nothing deleted; and a failed one is put on
 *      its way to that stop;
 *   3. a delete that stops half way — the claim gone, the image not yet — is refused and finished by the next call;
 *   4. without the cluster's permission, and without a runtime, the row stays with its disk and says why, and the account
 *      with it, until a purge the cluster lets through;
 *   5. a machine never admitted has no disk, and its row goes with no runtime at all;
 *   6. another account's machine is untouched throughout;
 *   7. Docker: the channel removes the volume by its UID, and an account whose host refuses removal keeps its row.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { testDockerRunnerProfile } from '../test-support/docker-runner-profile.fixture';
import { FakeDockerChannel } from '../test-support/fake-docker-channel';
import { managedRunnerWorld, quiet } from '../test-support/managed-runner-world';
import type { PrismaService } from '../prisma/prisma.service';
import { AccountPurge } from '../users/account-purge';
import { DockerBackend } from './docker-backend';
import type { Secret } from './kube-client';
import { deleteAccountMachineRows, purgeAccountMachines } from './managed-runner-account-deletion';
import { ManagedRunnerManager } from './managed-runner-manager';
import { managedSecretName } from './managed-runner-resources';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';

const URL = process.env.COORDINATOR_PG_URL;

test("a purged account's Cloud Machines lose their disks before their rows", { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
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

  const w = managedRunnerWorld(db);
  const close = (ownerId: string) => sql.query('UPDATE "user" SET disabled_at = now(), closed_at = now() WHERE id = $1', [ownerId]);
  const left = (reason: RegExp) => (error: { response?: { code?: string; message?: string } }) =>
    error.response?.code === 'ACCOUNT_MACHINES_LEFT' && reason.test(String(error.response.message));
  const pvOf = (runnerId: string) => [...w.cluster.persistentVolumes.values()].find((pv) => pv.spec.claimRef?.name === `mr-data-${runnerId}`);
  const deleteRows = (ownerId: string) => db.$transaction((tx) => deleteAccountMachineRows(tx, ownerId));

  const bystander = await w.readyRunner('bystander');

  await t.test('1. a sleeping machine: PV to Delete, claim deleted, image, Secret and storage share gone', async () => {
    const { ownerId } = await w.readyRunner('asleep');
    const mapping = await w.putToSleep(ownerId);
    await close(ownerId);
    const before = await w.ledger();
    assert.equal(pvOf(mapping.runnerId)?.spec.persistentVolumeReclaimPolicy, 'Retain');
    w.cluster.calls.length = 0;
    await purgeAccountMachines(db, w.runtime, ownerId);
    const writes = w.cluster.calls.filter((c) => c.op === 'patchPersistentVolume' || c.op === 'delete').map((c) => `${c.op} ${c.name}`);
    assert.match(writes[0], /^patchPersistentVolume /, 'the image would outlive a claim deleted under Retain');
    assert.equal(writes[1], `delete mr-data-${mapping.runnerId}`);
    assert.equal(w.cluster.object('persistentvolumeclaims', mapping.pvcName), undefined);
    assert.equal(pvOf(mapping.runnerId), undefined, 'the image is gone, not Released');
    assert.equal(w.cluster.object<Secret>('secrets', managedSecretName(mapping.runnerId)), undefined);
    const after = await w.mappingOf(ownerId);
    assert.deepEqual([after.managementState, after.desiredState, after.reservation], ['DELETED', 'DELETED', null]);
    const ledger = await w.ledger();
    assert.deepEqual(ledger.pool, ledger.shares, 'the pool holds what the rows record');
    assert.ok(ledger.pool.durable < before.pool.durable, 'and the storage was given back');
    // Again: nothing to do, and the pool is not credited twice.
    await purgeAccountMachines(db, w.runtime, ownerId);
    assert.deepEqual((await w.ledger()).pool, ledger.pool);
    assert.equal(await deleteRows(ownerId), 1);
  });

  await t.test('2. a machine not proven stopped keeps its disk', async () => {
    const { ownerId, mapping } = await w.readyRunner('running');
    await close(ownerId);
    await assert.rejects(purgeAccountMachines(db, w.runtime, ownerId), left(/not proven stopped/));
    assert.ok(pvOf(mapping.runnerId), 'its disk is there');
    assert.equal(await deleteRows(ownerId), 0, 'and so is its row');
    await db.managedRunner.update({ where: { id: mapping.id }, data: { managementState: 'FAILED' } });
    await assert.rejects(purgeAccountMachines(db, w.runtime, ownerId), left(/not proven stopped/));
    assert.equal((await w.mappingOf(ownerId)).managementState, 'DRAINING', 'a failed one is put on its way to a proven stop');
    w.cluster.stopPod(mapping.podName!);
    await w.drive(ownerId, ['SLEEPING']);
    await purgeAccountMachines(db, w.runtime, ownerId);
    assert.equal(pvOf(mapping.runnerId), undefined);
    assert.equal(await deleteRows(ownerId), 1);
  });

  await t.test('3. a delete that stops half way is finished by the next call', async () => {
    const { ownerId } = await w.readyRunner('half');
    const mapping = await w.putToSleep(ownerId);
    await close(ownerId);
    w.cluster.provisionerHeld = true;
    await assert.rejects(purgeAccountMachines(db, w.runtime, ownerId), left(/PV .* is still being deleted/));
    assert.equal(w.cluster.object('persistentvolumeclaims', mapping.pvcName), undefined, 'the claim is gone already');
    assert.equal((await w.mappingOf(ownerId)).managementState, 'DELETING');
    assert.equal(await deleteRows(ownerId), 0);
    await assert.rejects(purgeAccountMachines(db, w.runtime, ownerId), left(/PV .* is still being deleted/), 'the image is still found once its claim has gone');
    // Nothing takes the mapping up again meanwhile.
    assert.equal(await w.primary.reconcile(mapping.id), 'IDLE');
    w.cluster.provisionerHeld = false;
    w.cluster.reclaim();
    await purgeAccountMachines(db, w.runtime, ownerId);
    assert.equal(await deleteRows(ownerId), 1);
  });

  await t.test('4. refused by the cluster, or with no runtime, the row stays with its disk', async () => {
    const { ownerId } = await w.readyRunner('refused');
    const mapping = await w.putToSleep(ownerId);
    await close(ownerId);
    await assert.rejects(purgeAccountMachines(db, null, ownerId), left(/does not run the cluster or host/));
    assert.equal((await w.mappingOf(ownerId)).managementState, 'SLEEPING');
    w.cluster.inject({ op: 'patchPersistentVolume', mode: 'status', status: 403 });
    await assert.rejects(purgeAccountMachines(db, w.runtime, ownerId), left(/./));
    assert.ok(w.cluster.object('persistentvolumeclaims', mapping.pvcName), 'the claim is not deleted while the image would be kept');
    assert.equal(await deleteRows(ownerId), 0);
    // The whole purge: the account itself stays, and goes by the first one the cluster lets through.
    const purge = () => new AccountPurge(w.prisma, new FilesService(w.prisma, { dir: '/nonexistent', storage: 'local' }), undefined, null, null, w.runtime).purge(ownerId);
    await sql.query(`UPDATE "user" SET closed_at = now() - interval '8 days' WHERE id = $1`, [ownerId]);
    w.cluster.inject({ op: 'patchPersistentVolume', mode: 'status', status: 403 });
    await assert.rejects(purge(), left(/./));
    assert.equal(await db.user.count({ where: { id: ownerId } }), 1);
    assert.ok(await purge());
    assert.equal(await db.user.count({ where: { id: ownerId } }), 0);
    assert.equal(w.cluster.object('persistentvolumeclaims', mapping.pvcName), undefined);
    assert.equal(pvOf(mapping.runnerId), undefined);
  });

  await t.test('5. a machine never admitted has no disk, and needs no runtime', async () => {
    const ownerId = await w.makeUser('never');
    await w.service.ensure(ownerId, 'ensure-never');
    await purgeAccountMachines(db, null, ownerId);
    assert.equal(await deleteRows(ownerId), 1);
  });

  await t.test("6. another account's machine is untouched", async () => {
    assert.equal((await w.mappingOf(bystander.ownerId)).managementState, 'READY');
    assert.equal(pvOf(bystander.mapping.runnerId)?.spec.persistentVolumeReclaimPolicy, 'Retain');
  });

  await t.test('7. Docker: removed through the channel by its UID, or kept while the channel refuses', async () => {
    const profile = testDockerRunnerProfile();
    const channel = new FakeDockerChannel(profile.docker.instanceId, profile.runner.image);
    const backend = new DockerBackend(channel, profile);
    const manager = new ManagedRunnerManager(db as unknown as PrismaService, backend, profile, { log: quiet, ownLocationOnly: true });
    const runtime = { available: true, profile, manager } as unknown as ManagedRunnerRuntime;
    const ownerId = await w.makeUser('docker');
    await close(ownerId);
    const runnerId = randomUUID();
    await db.runner.create({ data: { id: runnerId, ownerId, name: 'docker', tokenHash: randomUUID() } });
    const volume = await channel.ensureVolume(`mr-data-${runnerId}`, { ownerId, runnerId, limitBytes: 1024 });
    await db.managedRunner.create({ data: { ownerId, runnerId, backend: 'docker', ...backend.location, pvcName: volume.name, pvcUid: volume.uid, managementState: 'SLEEPING', desiredState: 'SLEEPING' } });
    channel.volumeRemoval = false;
    await assert.rejects(purgeAccountMachines(db, runtime, ownerId), left(/removal is off/));
    assert.equal(channel.volumes.size, 1);
    channel.volumeRemoval = true;
    await purgeAccountMachines(db, runtime, ownerId);
    assert.equal(channel.volumes.size, 0);
    assert.equal(await deleteRows(ownerId), 1);
  });
});
