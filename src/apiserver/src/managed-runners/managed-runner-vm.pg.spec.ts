import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { TEST_VM_CONFIG } from '../test-support/managed-runner-profile.fixture';
import { IDLE, managedRunnerWorld } from '../test-support/managed-runner-world';
import { readReservation } from './managed-runner-capacity';
import { managedPodName, managedSecretName, isManagedVmPod } from './managed-runner-resources';
import { managedRunnerHeartbeat } from './managed-runner-sleep';
import { ManagedRunnerSizeAdminController } from './managed-runner-size-admin.controller';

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
  const controller = new ManagedRunnerSizeAdminController(w.prisma, w.runtime);
  const adminId = await w.makeUser('vm-admin');
  const admin = { userId: adminId, email: 'admin@example.invalid' };
  const pilot = await w.makeUser('vm-pilot');
  await w.service.ensure(pilot, 'ensure-pilot');
  await controller.setVmShape(admin, pilot, { enabled: true });
  assert.equal((await w.drive(pilot)).at(-1), 'READY');
  const first = await w.mappingOf(pilot);
  const client = w.cluster.client();
  let pod = (await client.pods.get(managedPodName(first.runnerId)))!;
  assert.equal(isManagedVmPod(pod), true);
  assert.equal((pod.spec.containers as any[])[0].env.find((e: { name: string; value: string }) => e.name === 'ORBIT_FORMAT').value, '1');
  assert.ok((await client.secrets.get(managedSecretName(first.runnerId)))!.data!['drive-token']);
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
  w.cluster.stopPod(managedPodName(changed.runnerId), 71, 'Error', undefined, 'volume-empty: no file system');
  assert.equal(await w.primary.reconcile(changed.id), 'FAILED');
  const refused = await w.mappingOf(other.ownerId);
  assert.equal((refused.lastError as { code: string }).code, 'VM_VOLUME_SIGNATURE');
  assert.match((refused.lastError as { detail: string }).detail, /is Failed: volume-empty: no file system, launcher exit 71$/);
  assert.equal((refused.lastError as { retryable: boolean }).retryable, false);
  assert.equal(refused.nextAttemptAt, null);
  assert.equal(refused.volumeInitializedAt?.getTime(), changed.volumeInitializedAt?.getTime());
});
