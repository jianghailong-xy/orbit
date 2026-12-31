import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { TEST_VM_CONFIG } from '../test-support/managed-runner-profile.fixture';
import { IDLE, managedRunnerWorld } from '../test-support/managed-runner-world';
import { readReservation } from './managed-runner-capacity';
import { bootstrapCredentialOf, managedPodName, managedSecretName, managedVmSecretName, isManagedVmPod } from './managed-runner-resources';
import type { Pod, Secret } from './kube-client';
import { managedRunnerHeartbeat } from './managed-runner-sleep';
import { ManagedRunnerSizeAdminController } from './managed-runner-size-admin.controller';
import { ManagedRunnerService } from './managed-runner.service';

const URL = process.env.COORDINATOR_PG_URL;

test('one runner selects VM, reserves its KVM slot and returns to runc on the same PVC at wake', {
  skip: !URL, timeout: 120_000,
}, async t => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  t.after(async () => { await db.$disconnect(); await sql.end(); });

  const w = managedRunnerWorld(db, { files: true });
  w.profile.runner.vm = TEST_VM_CONFIG;
  w.profile.capacity.compute.kvmSlots = 1;
  await w.runtime.worker.stop();
  const controller = new ManagedRunnerSizeAdminController(w.prisma, w.runtime, new ManagedRunnerService(w.prisma, { enabled: true, problem: null }, w.runtime));
  const adminId = await w.makeUser('vm-admin');
  const admin = { ownerId: adminId, actorId: adminId, email: 'admin@example.invalid' };
  const pilot = await w.makeUser('vm-pilot');
  await w.service.ensure(pilot, 'ensure-pilot');
  await controller.setVmShape(admin, pilot, { enabled: true });
  assert.equal((await w.drive(pilot)).at(-1), 'READY');
  const first = await w.mappingOf(pilot);
  const client = w.cluster.client();
  let pod = (await client.pods.get(managedPodName(first.runnerId)))!;
  assert.equal(isManagedVmPod(pod), true);
  assert.equal((pod.spec.containers as any[])[0].env.find((e: { name: string; value: string }) => e.name === 'ORBIT_FORMAT').value, '1');
  assert.ok((await client.secrets.get(managedVmSecretName(first.runnerId, first.generation)))!.data!['drive-token']);
  const secretsOf = (runnerId: string) => w.cluster.all<Secret>('secrets').map(s => s.metadata.name).filter(name => name.startsWith(managedSecretName(runnerId)));
  assert.deepEqual(secretsOf(first.runnerId), [managedVmSecretName(first.runnerId, first.generation)]);
  assert.equal(await client.driveSecrets!.get('mrf-' + first.runnerId), null);
  assert.equal(readReservation(first.reservation)?.compute?.kvmSlots, 1);

  const other = await w.readyRunner('runc-other');
  assert.equal(isManagedVmPod((await client.pods.get(managedPodName(other.mapping.runnerId)))!), false);
  await assert.rejects(controller.setVmShape(admin, other.ownerId, { enabled: true }), /no capacity/i);
  assert.equal((await w.mappingOf(other.ownerId)).vmShape, false);

  const asleep = await w.putToSleep(pilot);
  assert.equal(asleep.pvcUid, first.pvcUid);
  assert.equal(readReservation(asleep.reservation)?.compute, null);
  assert.equal((await db.managedRunnerCapacity.findFirstOrThrow({ where: { clusterKey: w.profile.clusterKey } })).kvmSlotsReserved, 0);

  await w.service.wake(pilot, 'wake-vm');
  assert.equal((await w.drive(pilot)).at(-1), 'READY');
  const second = await w.mappingOf(pilot);
  pod = (await client.pods.get(managedPodName(first.runnerId)))!;
  assert.equal((pod.spec.containers as any[])[0].env.find((e: { name: string; value: string }) => e.name === 'ORBIT_FORMAT').value, '0');
  assert.equal(second.pvcUid, first.pvcUid);
  assert.deepEqual(secretsOf(first.runnerId), [managedVmSecretName(first.runnerId, second.generation)], 'the retired one is gone');

  await w.putToSleep(pilot);
  await controller.setVmShape(admin, pilot, { enabled: false });
  await w.service.wake(pilot, 'wake-runc');
  assert.equal((await w.drive(pilot)).at(-1), 'READY');
  const third = await w.mappingOf(pilot);
  assert.equal(third.generation, first.generation + 2);
  assert.equal(third.pvcName, first.pvcName);
  assert.equal(third.pvcUid, first.pvcUid);
  assert.equal(third.pvUid, first.pvUid);
  assert.equal(third.volumeHandle, first.volumeHandle);
  pod = (await client.pods.get(managedPodName(first.runnerId)))!;
  assert.equal(isManagedVmPod(pod), false);
  assert.equal(pod.spec.volumes?.[0].persistentVolumeClaim?.claimName, first.pvcName);
  assert.equal((await client.secrets.get(managedSecretName(first.runnerId)))!.data!['drive-token'], undefined);
  assert.ok(await client.driveSecrets!.get('mrf-' + first.runnerId));
  assert.deepEqual(secretsOf(first.runnerId), [managedSecretName(first.runnerId)], "back on runc, the VM generation's is gone");
  assert.equal((await db.managedRunnerCapacity.findFirstOrThrow({ where: { clusterKey: w.profile.clusterKey } })).kvmSlotsReserved, 0);

  // A live runc runner can now reserve the freed slot. Its current Pod stays runc until it drains.
  await controller.setVmShape(admin, other.ownerId, { enabled: true });
  const pending = await w.mappingOf(other.ownerId);
  assert.equal(readReservation(pending.reservation)?.compute?.vmShape, false);
  assert.equal(readReservation(pending.reservation)?.compute?.kvmSlots, 1);
  assert.equal(isManagedVmPod((await client.pods.get(managedPodName(other.mapping.runnerId)))!), false);
  await controller.setVmShape(admin, other.ownerId, { enabled: false });
  assert.equal((await db.managedRunnerCapacity.findFirstOrThrow({ where: { clusterKey: w.profile.clusterKey } })).kvmSlotsReserved, 0);
  await controller.setVmShape(admin, other.ownerId, { enabled: true });
  const selectedAgain = await w.mappingOf(other.ownerId);
  await w.heartbeat(other.mapping.runnerId, { idleSeconds: 1 });
  assert.equal(await w.primary.reconcile(selectedAgain.id), 'DRAINING');
  const draining = await w.mappingOf(other.ownerId);
  await managedRunnerHeartbeat(w.prisma, {
    mappingId: draining.id, generation: draining.generation, podUid: draining.podUid!,
  }, { ...IDLE, sleepReady: draining.stopRequestedAt!.toISOString() }, w.now());
  w.cluster.stopPod(managedPodName(draining.runnerId));
  assert.equal((await w.drive(other.ownerId)).at(-1), 'READY');
  const changed = await w.mappingOf(other.ownerId);
  assert.equal(changed.pvcUid, other.mapping.pvcUid);
  assert.equal(isManagedVmPod((await client.pods.get(managedPodName(changed.runnerId)))!), true);
  assert.equal(await client.driveSecrets!.get('mrf-' + changed.runnerId), null);
  assert.deepEqual(secretsOf(changed.runnerId), [managedVmSecretName(changed.runnerId, changed.generation)], "on the VM shape, the runc generation's is gone");
  w.cluster.stopPod(managedPodName(changed.runnerId), 71, 'Error', undefined, 'volume-empty: no file system');
  assert.equal(await w.primary.reconcile(changed.id), 'FAILED');
  const refused = await w.mappingOf(other.ownerId);
  assert.equal((refused.lastError as { code: string }).code, 'VM_VOLUME_SIGNATURE');
  assert.match((refused.lastError as { detail: string }).detail, /is Failed: volume-empty: no file system, launcher exit 71$/);
  assert.equal((refused.lastError as { retryable: boolean }).retryable, false);
  assert.equal(refused.nextAttemptAt, null);
  assert.equal(refused.volumeInitializedAt?.getTime(), changed.volumeInitializedAt?.getTime());
});

test("each VM generation's Pod reads its own credentials though the first one's Pod never leaves the node", {
  skip: !URL, timeout: 120_000,
}, async t => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  t.after(async () => { await db.$disconnect(); await sql.end(); });

  const w = managedRunnerWorld(db, { files: true });
  w.profile.runner.vm = TEST_VM_CONFIG;
  w.profile.capacity.compute.kvmSlots = 1;
  await w.runtime.worker.stop();
  const owner = await w.makeUser('vm-lingering');
  await w.service.ensure(owner, 'ensure');
  await db.managedRunner.update({ where: { ownerId_seat: { ownerId: owner, seat: 1 } }, data: { vmShape: true } });

  // The node's kubelet: an immutable Secret is read once, and served from that copy while any Pod on the node still
  // refers to its name. Here no Pod ever stops doing so.
  const cache = new Map<string, Secret>();
  const mounted = (pod: Pod): Secret => {
    const { secretName } = pod.spec.volumes!.find(v => v.name === 'bootstrap')!.secret as { secretName: string };
    if (!cache.has(secretName)) cache.set(secretName, w.cluster.object<Secret>('secrets', secretName)!);
    return cache.get(secretName)!;
  };
  const text = (secret: Secret, key: string) => Buffer.from(secret.data![key], 'base64').toString();
  for (const generation of [1, 2, 3]) {
    if (generation > 1) {
      await w.putToSleep(owner);
      await w.service.wake(owner, `wake-${generation}`);
    }
    assert.equal((await w.drive(owner)).at(-1), 'READY');
    const now = await w.mappingOf(owner);
    assert.equal(now.generation, generation);
    const pod = w.cluster.object<Pod>('pods', managedPodName(now.runnerId))!;
    assert.equal(isManagedVmPod(pod), true);
    const read = mounted(pod);
    assert.equal(read.metadata.name, managedVmSecretName(now.runnerId, generation));
    assert.equal(text(read, 'generation'), String(generation), 'what the guest init holds to its Pod (src/vm-runner-init/config.go)');
    assert.equal((await db.runner.findUniqueOrThrow({ where: { id: now.runnerId } })).tokenHash, sha256(bootstrapCredentialOf(read)!));
    const live = await db.driveMountCredential.findMany({ where: { runnerId: now.runnerId, revokedAt: null } });
    assert.deepEqual(live.map(c => [c.generation, c.tokenHash]), [[generation, sha256(text(read, 'drive-token'))]], 'its own drive credential, the one live');
    assert.deepEqual(w.cluster.all<Secret>('secrets').map(s => s.metadata.name), [managedVmSecretName(now.runnerId, generation)], 'the earlier ones are gone');
  }
});
