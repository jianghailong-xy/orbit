/**
 * A Cloud Runner whose size is changed while it runs (managed-runner-size.ts `pendingResize`, ManagedRunnerManager
 * `resizeWhenIdle`): it is recreated at the new size only once its work is done, by the drain an image roll takes, and
 * no running turn is cut. The manager against the in-memory Kubernetes namespace of `test-support/fake-kube-client.ts`
 * with the admission guard installed, over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty; the
 * runner's side played by what its heartbeat route records and answers; the clock is the test's. The size is written
 * as the administrator's endpoint writes it (its columns, the revision moved).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-resize.pg.spec.ts
 *
 *   (1) resized with a session running on it: it stays READY at the old size, its Pod untouched and never asked to
 *       stop, however many passes and however long, and its status says it restarts after that session; once the
 *       session is done it drains, and comes back as the next generation with the new limits, its compute taken again
 *       at the new size (the pool counts the new size alone);
 *   (2) a turn that starts before the drained instance accepts calls the drain off — the instance is never told to
 *       stop with a turn running — and once idle again it resizes;
 *   (3) asleep when resized: it is not woken for it, and wakes at the new size on demand;
 *   (4) an instance that stops by itself after a resize (a retry that keeps its compute) is made at the new size, and
 *       the compute it held for the old one is given back: the pool counts the new size, not the old one or both;
 *   (5) a size cleared back to the profile's: recreated at the profile's limits once idle;
 *   (6) held by background jobs alone (the runner reports backgroundJobs=2, activeTurns=0, as production's did): it
 *       stays READY, and its owner's status and the administrator's size answer both name the 2 background jobs, then
 *       1 running session and 1 background job; idle, both say it restarts now, and it drains.
 *   (7) its data volume follows its cores, at 128 GiB per core (managed-runner-size.ts `runnerVolumeBytes`), sized
 *       through the administrator's endpoint: sized 1 core before it first starts, its claim asks for 128 GiB and the
 *       pool reserves 128 GiB for it; resized to 2 cores, the same transaction reserves the extra 128 GiB while it still
 *       runs on 128 GiB, and on the recreate the claim is raised to 256 GiB before the new Pod is made — no Pod while the
 *       PV has not grown — on the same claim; resized back to 1 core, the claim, the PV and the 256 GiB reserved stay;
 *   (8) a growth the storage pool has no room for refuses the size (409), and nothing is written or reserved.
 *
 * Not destructive: every row belongs to a user this run creates, and each world has a pool of its own.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { ManagedRunner, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { IDLE, managedRunnerWorld, type ManagedRunnerWorld } from '../test-support/managed-runner-world';
import type { AuthUser } from '../common/current-user.decorator';
import type { PersistentVolumeClaim, Pod } from './kube-client';
import { readReservation } from './managed-runner-capacity';
import { managedRunnerInstanceClaimable } from './managed-runner-instance';
import type { ReconcileOutcome } from './managed-runner-manager';
import { managedPodName, managedPvcName } from './managed-runner-resources';
import { managedRunnerHeartbeat } from './managed-runner-sleep';
import { ManagedRunnerSizeAdminController } from './managed-runner-size-admin.controller';
import { ManagedRunnerService } from './managed-runner.service';
import { recordManagedDemand } from './managed-runner-work';

const URL = process.env.COORDINATOR_PG_URL;
const GiB = 2 ** 30;
/** The fixture profile's runner: 2 cores / 4 GiB limits, requests half of them. */
const PROFILE_LIMITS = { cpu: '2000m', memory: '4Gi' };
/** The size an administrator sets: 4 cores / 8 GiB. */
const BIGGER = { cpuMillis: 4000, memoryMiB: 8192 };

test('a resized Cloud Runner is recreated at its new size only after its running sessions drain', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const instanceOf = (m: ManagedRunner) => ({ mappingId: m.id, generation: m.generation, podUid: m.podUid! });
  const podOf = (w: ManagedRunnerWorld, m: ManagedRunner) => w.cluster.object<Pod>('pods', managedPodName(m.runnerId));
  const runnerResources = (w: ManagedRunnerWorld, m: ManagedRunner) =>
    (podOf(w, m)!.spec.containers as Array<{ name: string; resources: unknown }>).find((c) => c.name === 'runner')!.resources;
  const computeOf = (m: ManagedRunner) => (m.reservation as { compute: Record<string, unknown> | null }).compute;

  /** The administrator's write (managed-runner-size-admin.controller.ts): the size columns, the revision moved. */
  async function setSize(m: ManagedRunner, size: { cpuMillis: number; memoryMiB: number } | null): Promise<void> {
    await db.managedRunner.update({
      where: { id: m.id },
      data: size
        ? { sizeCpuMillis: size.cpuMillis, sizeMemoryMiB: size.memoryMiB, sizeSetBy: m.ownerId, sizeSetAt: new Date(), revision: { increment: 1 } }
        : { sizeCpuMillis: null, sizeMemoryMiB: null, sizeSetBy: null, sizeSetAt: null, revision: { increment: 1 } },
    });
  }

  /** A session of the runner with a turn in flight, as a turn running there leaves one. */
  async function runningSession(m: ManagedRunner): Promise<string> {
    const workspace = await db.workspace.create({ data: { ownerId: m.ownerId, runnerId: m.runnerId, targetRunnerId: m.runnerId, name: 'Project', workDir: '/tmp/project' } });
    const id = randomUUID();
    await sql.query(
      `INSERT INTO "session" ("id", "owner_id", "creator_id", "workspace_id", "assigned_runner_id", "title", "prompt", "provider",
                              "turn_state", "num_turns", "runtime_session_id", "started_at", "updated_at")
       VALUES ($1, $2, $2, $3, $4, 'managed work', 'work', 'claude', 'IN_FLIGHT', 1, $5, now(), now())`,
      [id, m.ownerId, workspace.id, m.runnerId, randomUUID()],
    );
    return id;
  }

  /** The instance accepts the stop it was asked for, and the kubelet reports it exited. */
  async function acceptAndExit(w: ManagedRunnerWorld, m: ManagedRunner): Promise<void> {
    const answer = await managedRunnerHeartbeat(prisma, instanceOf(m), { ...IDLE, sleepReady: m.stopRequestedAt!.toISOString() }, w.now());
    assert.deepEqual(answer.sleep, { requestedAt: m.stopRequestedAt!.toISOString(), confirmed: true }, 'the idle instance\'s acceptance is confirmed');
    w.cluster.stopPod(managedPodName(m.runnerId));
  }

  /** Reconcile until READY, heartbeating a Pod that starts; the outcomes, in order. */
  async function untilReady(w: ManagedRunnerWorld, ownerId: string): Promise<ReconcileOutcome[]> {
    const outcomes = await w.drive(ownerId, ['READY']);
    assert.equal(outcomes.at(-1), 'READY', outcomes.join(' → '));
    return outcomes;
  }

  /** The pool's reserved compute is the mapping's one share, and that share is `cpu` millicores / `memory` bytes. */
  async function poolHolds(w: ManagedRunnerWorld, cpu: number, memory: number, why: string): Promise<void> {
    const { pool, shares } = await w.ledger();
    assert.deepEqual(pool, shares, `${why}: the pool's reserved figures are the recorded shares`);
    assert.deepEqual([pool.cpu, pool.memory, pool.pods], [cpu, memory, 1], `${why}: one runner's compute, at its size`);
  }

  await t.test('(1) resized with a session running: no recreate while it runs, recreated at the new size after it ends', async () => {
    const w = managedRunnerWorld(db);
    const { ownerId, mapping } = await w.readyRunner('resize-busy');
    assert.deepEqual((runnerResources(w, mapping) as { limits: unknown }).limits, PROFILE_LIMITS, 'built at the profile\'s size');
    await poolHolds(w, 1000, 2 * GiB, 'before the resize');
    const podUid = mapping.podUid;
    const session = await runningSession(mapping);

    await setSize(mapping, BIGGER);
    // A day of passes with the turn running: by its own report and by the records.
    for (let i = 0; i < 6; i += 1) {
      w.advance(w.profile.lifecycle.idleSeconds * 1000);
      await w.heartbeat(mapping.runnerId, { activeTurns: 1 });
      assert.equal(await w.primary.reconcile(mapping.id), 'READY', `pass ${i}: a running turn keeps it READY at its old size`);
    }
    const busy = await w.mappingOf(ownerId);
    assert.equal(busy.managementState, 'READY');
    assert.equal(busy.generation, mapping.generation, 'no new generation');
    assert.equal(busy.podUid, podUid, 'the same Pod');
    assert.equal(busy.stopRequestedAt, null, 'it was never asked to stop');
    assert.equal(busy.imageRollTo, null);
    assert.equal(podOf(w, busy)!.status?.phase, 'Running', 'its Pod still runs');
    assert.deepEqual((runnerResources(w, busy) as { limits: unknown }).limits, PROFILE_LIMITS, 'still at its old size');
    assert.equal(managedRunnerInstanceClaimable(busy, instanceOf(busy)), true, 'it still takes turns');
    const waiting = await w.service.status(ownerId);
    assert.deepEqual(waiting.resize, {
      size: BIGGER, phase: 'waiting', runningSessions: 1, queuedSessions: 0, backgroundJobs: 0, message: 'Restarting at 4 cores / 8 GiB after 1 running session finishes.',
    });
    // The records alone hold it too: a report of idle with the turn still in the records.
    w.advance(1_000);
    await w.heartbeat(mapping.runnerId);
    assert.equal(await w.primary.reconcile(mapping.id), 'READY', 'a turn in the records keeps it READY');
    assert.equal((await w.mappingOf(ownerId)).stopRequestedAt, null);

    // The session is done: idle by its report and the records, it drains without waiting out the idle interval.
    await sql.query(`DELETE FROM "session" WHERE id = $1`, [session]);
    const idleStatus = await w.service.status(ownerId);
    assert.equal(idleStatus.resize?.message, 'Restarting at 4 cores / 8 GiB now.', 'idle by its report and the records: the restart is starting');
    w.advance(1_000);
    await w.heartbeat(mapping.runnerId);
    assert.equal(await w.primary.reconcile(mapping.id), 'DRAINING', 'idle, it drains to be recreated');
    const draining = await w.mappingOf(ownerId);
    assert.equal(draining.desiredState, 'SLEEPING', 'the drain a sleep takes');
    assert.ok(draining.imageRollTo, 'marked as a roll: it wakes at once');
    assert.equal(managedRunnerInstanceClaimable(draining, instanceOf(draining)), false, 'a draining instance is handed no turn');
    assert.deepEqual((await w.service.status(ownerId)).resize, {
      size: BIGGER, phase: 'restarting', runningSessions: 0, queuedSessions: 0, backgroundJobs: 0, message: 'Restarting at 4 cores / 8 GiB.',
    });
    await poolHolds(w, 1000, 2 * GiB, 'while it drains, the old share stands');

    await acceptAndExit(w, draining);
    await untilReady(w, ownerId);
    const resized = await w.mappingOf(ownerId);
    assert.equal(resized.generation, mapping.generation + 1, 'the next generation');
    assert.notEqual(resized.podUid, podUid, 'a new Pod');
    assert.equal(resized.desiredState, 'RUNNING');
    assert.equal(resized.imageRollTo, null, 'the roll is over');
    assert.equal(resized.pvcUid, mapping.pvcUid, 'on the same PVC');
    assert.equal(resized.runnerId, mapping.runnerId, 'and the same runner');
    assert.ok(w.cluster.object('persistentvolumeclaims', managedPvcName(mapping.runnerId)), 'the PVC is never deleted');
    assert.deepEqual(runnerResources(w, resized), { requests: { cpu: '2000m', memory: '4096Mi' }, limits: { cpu: '4000m', memory: '8192Mi' } }, 'the new size applied');
    assert.deepEqual(computeOf(resized)!.size, BIGGER, 'its share records the size it was taken for');
    await poolHolds(w, 2000, 4 * GiB, 'after the resize');
    assert.equal((await w.service.status(ownerId)).resize, undefined, 'at its size, nothing more is said');

    // At its size, idle: nothing more happens until the idle interval.
    w.advance(1_000);
    await w.heartbeat(resized.runnerId);
    assert.equal(await w.primary.reconcile(resized.id), 'READY');
    assert.equal((await w.mappingOf(ownerId)).stopRequestedAt, null);
  });

  await t.test('(2) a turn that starts before the instance accepts calls the drain off; idle again, it resizes', async () => {
    const w = managedRunnerWorld(db);
    const { ownerId, mapping } = await w.readyRunner('resize-demand');
    await setSize(mapping, BIGGER);
    w.advance(1_000);
    await w.heartbeat(mapping.runnerId);
    assert.equal(await w.primary.reconcile(mapping.id), 'DRAINING');
    const draining = await w.mappingOf(ownerId);

    // A turn is sent and runs before the instance accepted: it is never told to stop with it running.
    await recordManagedDemand(prisma, mapping.runnerId, w.now());
    const session = await runningSession(mapping);
    const told = await managedRunnerHeartbeat(prisma, instanceOf(draining), { ...IDLE, activeTurns: 1, sleepReady: draining.stopRequestedAt!.toISOString() }, w.now());
    assert.notEqual(told.sleep?.confirmed, true, 'a busy instance\'s stop is not confirmed');
    await w.heartbeat(mapping.runnerId, { activeTurns: 1 });
    assert.equal(await w.primary.reconcile(mapping.id), 'READY', 'demand calls the drain off');
    const called = await w.mappingOf(ownerId);
    assert.equal(called.podUid, mapping.podUid, 'the same Pod, never stopped');
    assert.equal(called.stopRequestedAt, null);
    assert.equal(called.imageRollTo, null);
    assert.equal(managedRunnerInstanceClaimable(called, instanceOf(called)), true, 'claims open again');
    assert.equal((await w.service.status(ownerId)).resize?.phase, 'waiting');

    await sql.query(`DELETE FROM "session" WHERE id = $1`, [session]);
    w.advance(1_000);
    await w.heartbeat(mapping.runnerId);
    assert.equal(await w.primary.reconcile(mapping.id), 'DRAINING', 'idle again, it drains');
    await acceptAndExit(w, await w.mappingOf(ownerId));
    await untilReady(w, ownerId);
    const resized = await w.mappingOf(ownerId);
    assert.equal(resized.generation, mapping.generation + 1);
    assert.deepEqual((runnerResources(w, resized) as { limits: unknown }).limits, { cpu: '4000m', memory: '8192Mi' });
    await poolHolds(w, 2000, 4 * GiB, 'after the resize');
  });

  await t.test('(3) asleep when resized: not woken for it, and wakes at the new size', async () => {
    const w = managedRunnerWorld(db);
    const { ownerId } = await w.readyRunner('resize-asleep');
    const asleep = await w.putToSleep(ownerId);
    assert.equal(computeOf(asleep), null, 'asleep, it holds no compute');
    await setSize(asleep, BIGGER);
    assert.equal(await w.primary.reconcile(asleep.id), 'SLEEPING', 'a resize does not wake it');
    assert.equal((await w.mappingOf(ownerId)).managementState, 'SLEEPING');
    assert.equal((await w.service.status(ownerId)).resize, undefined, 'nothing to restart: it wakes at its size');

    await recordManagedDemand(prisma, asleep.runnerId, w.now());
    await untilReady(w, ownerId);
    const woken = await w.mappingOf(ownerId);
    assert.equal(woken.generation, asleep.generation, 'the generation the sleep reserved');
    assert.deepEqual(runnerResources(w, woken), { requests: { cpu: '2000m', memory: '4096Mi' }, limits: { cpu: '4000m', memory: '8192Mi' } }, 'it wakes at the new size');
    assert.deepEqual(computeOf(woken)!.size, BIGGER);
    await poolHolds(w, 2000, 4 * GiB, 'woken');
    w.advance(1_000);
    await w.heartbeat(woken.runnerId);
    assert.equal(await w.primary.reconcile(woken.id), 'READY', 'at its size, it is not recreated again');
    assert.equal((await w.mappingOf(ownerId)).stopRequestedAt, null);
  });

  await t.test('(4) an instance that stops by itself after a resize is made at the new size, its old compute given back', async () => {
    const w = managedRunnerWorld(db);
    const { ownerId, mapping } = await w.readyRunner('resize-retry');
    await runningSession(mapping);
    await setSize(mapping, BIGGER);
    // Busy, so no drain: then its container exits unasked (a crash), and the retry keeps its compute.
    w.advance(1_000);
    await w.heartbeat(mapping.runnerId, { activeTurns: 1 });
    assert.equal(await w.primary.reconcile(mapping.id), 'READY');
    w.cluster.stopPod(managedPodName(mapping.runnerId), 1);
    const outcomes = await w.drive(ownerId, ['READY']);
    assert.equal(outcomes.at(-1), 'READY', outcomes.join(' → '));
    const restarted = await w.mappingOf(ownerId);
    assert.equal(restarted.generation, mapping.generation + 1, 'the next generation');
    assert.deepEqual((runnerResources(w, restarted) as { limits: unknown }).limits, { cpu: '4000m', memory: '8192Mi' }, 'made at the new size');
    assert.deepEqual(computeOf(restarted)!.size, BIGGER, 'its compute taken again for it');
    await poolHolds(w, 2000, 4 * GiB, 'the new size alone, not the old one or both');
    assert.equal((await w.service.status(ownerId)).resize, undefined);
  });

  await t.test('(5) a size cleared back to the profile\'s: recreated at the profile\'s limits once idle', async () => {
    const w = managedRunnerWorld(db);
    const { ownerId, mapping: plain } = await w.readyRunner('resize-clear');
    await setSize(plain, BIGGER);
    w.advance(1_000);
    await w.heartbeat(plain.runnerId);
    assert.equal(await w.primary.reconcile(plain.id), 'DRAINING');
    await acceptAndExit(w, await w.mappingOf(ownerId));
    await untilReady(w, ownerId);
    const sized = await w.mappingOf(ownerId);
    await poolHolds(w, 2000, 4 * GiB, 'sized');

    await setSize(sized, null);
    assert.deepEqual((await w.service.status(ownerId)).resize, {
      size: { cpuMillis: 2000, memoryMiB: 4096 }, phase: 'waiting', runningSessions: 0, queuedSessions: 0, backgroundJobs: 0, message: 'Restarting at 2 cores / 4 GiB once its work is done.',
    }, 'no report from the new generation yet: nothing proves it idle');
    w.advance(1_000);
    await w.heartbeat(sized.runnerId);
    assert.equal((await w.service.status(ownerId)).resize?.message, 'Restarting at 2 cores / 4 GiB now.', 'its fresh report of idle: starting now');
    assert.equal(await w.primary.reconcile(sized.id), 'DRAINING');
    await acceptAndExit(w, await w.mappingOf(ownerId));
    await untilReady(w, ownerId);
    const cleared = await w.mappingOf(ownerId);
    assert.deepEqual(runnerResources(w, cleared), w.profile.runner.resources.runner, 'the profile\'s resources again');
    assert.equal(computeOf(cleared)!.size, undefined, 'a share of the profile\'s size records none');
    await poolHolds(w, 1000, 2 * GiB, 'back at the profile\'s size');
  });

  await t.test('(6) held by background jobs: the owner and the administrator are told what it waits for', async () => {
    const w = managedRunnerWorld(db);
    const { ownerId, mapping } = await w.readyRunner('resize-jobs');
    const admin = new ManagedRunnerSizeAdminController(prisma, w.runtime, new ManagedRunnerService(prisma, { enabled: true, problem: null }, w.runtime));
    const told = async () => {
      const owner = (await w.service.status(ownerId)).resize;
      const answer = await admin.read(ownerId);
      assert.deepEqual(answer.resize, owner, 'the administrator\'s answer carries the owner\'s resize');
      return owner;
    };
    await setSize(mapping, BIGGER);

    // Production's runner: no turn, two background jobs. A day of passes: it stays READY at its old size.
    for (let i = 0; i < 6; i += 1) {
      w.advance(w.profile.lifecycle.idleSeconds * 1000);
      await w.heartbeat(mapping.runnerId, { activeTurns: 0, backgroundJobs: 2 });
      assert.equal(await w.primary.reconcile(mapping.id), 'READY', `pass ${i}: its background jobs keep it READY`);
    }
    const held = await w.mappingOf(ownerId);
    assert.equal(held.podUid, mapping.podUid, 'the same Pod');
    assert.equal(held.stopRequestedAt, null, 'never asked to stop');
    assert.deepEqual(await told(), {
      size: BIGGER, phase: 'waiting', runningSessions: 0, queuedSessions: 0, backgroundJobs: 2,
      message: 'Restarting at 4 cores / 8 GiB after 2 background jobs finish.',
    });

    // A turn starts and one job ends.
    const session = await runningSession(mapping);
    w.advance(1_000);
    await w.heartbeat(mapping.runnerId, { activeTurns: 1, backgroundJobs: 1 });
    assert.equal(await w.primary.reconcile(mapping.id), 'READY');
    assert.deepEqual(await told(), {
      size: BIGGER, phase: 'waiting', runningSessions: 1, queuedSessions: 0, backgroundJobs: 1,
      message: 'Restarting at 4 cores / 8 GiB after 1 running session and 1 background job finish.',
    });

    // Both done: idle by its report and the records, it says the restart is starting, and drains.
    await sql.query(`DELETE FROM "session" WHERE id = $1`, [session]);
    w.advance(1_000);
    await w.heartbeat(mapping.runnerId);
    assert.deepEqual(await told(), {
      size: BIGGER, phase: 'waiting', runningSessions: 0, queuedSessions: 0, backgroundJobs: 0,
      message: 'Restarting at 4 cores / 8 GiB now.',
    });
    assert.equal(await w.primary.reconcile(mapping.id), 'DRAINING', 'idle, it drains to be recreated');
    assert.equal((await told())?.message, 'Restarting at 4 cores / 8 GiB.');
  });
  await t.test('(7) its data volume follows its cores: 128 GiB at 1 core, grown to 256 GiB on the recreate at 2, never shrunk', async () => {
    const w = managedRunnerWorld(db, { diskGiBPerCore: 128 });
    const admin = new ManagedRunnerSizeAdminController(prisma, w.runtime, new ManagedRunnerService(prisma, { enabled: true, problem: null }, w.runtime));
    const ownerId = await w.makeUser('volume-follows');
    const actor: AuthUser = { ownerId: ownerId, actorId: ownerId, email: 'admin@example.invalid' };
    await w.service.ensure(ownerId, 'ensure-volume-follows');
    // Sized before it first starts: it holds nothing yet, and is admitted at its size.
    await admin.set(actor, ownerId, { cpu: '1', memory: '4Gi' });
    await untilReady(w, ownerId);
    const one = await w.mappingOf(ownerId);
    const claim = () => w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', managedPvcName(one.runnerId))!;
    const pvSize = () => w.cluster.persistentVolumes.get(claim().spec.volumeName!)!.spec.capacity?.storage;
    const share = async () => readReservation((await w.mappingOf(ownerId)).reservation)!.storage!.durableBytes;
    const claimGrowths = (from: number) => w.cluster.calls.slice(from).filter((c) => c.op === 'patch' && c.kind === 'persistentvolumeclaims');
    const durable = async (bytes: number, why: string) => {
      const { pool, shares } = await w.ledger();
      assert.deepEqual(pool, shares, `${why}: the pool's reserved figures are the recorded shares`);
      assert.equal(pool.durable, bytes, `${why}: the storage reserved is this runner's volume`);
    };
    assert.equal(claim().spec.resources?.requests?.storage, '128Gi', '1 core: a 128 GiB claim');
    assert.equal(pvSize(), '128Gi');
    assert.equal(await share(), 128 * GiB, 'its storage share is 1 core × 128 GiB, not the profile\'s storage.capacity');
    await durable(128 * GiB, 'at 1 core');

    // Resized to 2 cores while it runs: the extra 128 GiB is reserved with the size; the volume is not touched yet.
    let mark = w.cluster.calls.length;
    const answer = await admin.set(actor, ownerId, { cpu: '2', memory: '4Gi' });
    assert.deepEqual(answer.resize?.size, { cpuMillis: 2000, memoryMiB: 4096 });
    assert.equal(await share(), 256 * GiB, 'the share is raised in the transaction that stored the size');
    await durable(256 * GiB, 'resized to 2 cores, still running at 1');
    assert.equal(claim().spec.resources?.requests?.storage, '128Gi', 'the running Pod\'s claim is not touched');
    assert.equal(claimGrowths(mark).length, 0);

    // Idle: it drains and is recreated. The resizer is held, so the claim is raised and no Pod is made on it yet.
    w.advance(1_000);
    await w.heartbeat(one.runnerId);
    assert.equal(await w.primary.reconcile(one.id), 'DRAINING');
    await acceptAndExit(w, await w.mappingOf(ownerId));
    w.cluster.resizerHeld = true;
    mark = w.cluster.calls.length;
    const held = await w.drive(ownerId, ['READY'], w.primary, 10);
    assert.ok(!held.includes('READY'), `no instance while the volume grows: ${held.join(' → ')}`);
    assert.equal(claim().spec.resources?.requests?.storage, '256Gi', 'the claim asks for 2 cores × 128 GiB');
    assert.equal(pvSize(), '128Gi', 'the PV has not grown yet');
    assert.equal(claimGrowths(mark).length, 1, 'asked once');
    assert.equal(w.cluster.calls.slice(mark).filter((c) => c.op === 'create' && c.kind === 'pods').length, 0, 'no Pod mounts the volume before it has grown');
    // The resizer grows the RBD image and the PV: the new Pod is made at once, on the same claim.
    w.cluster.resizerHeld = false;
    w.cluster.resize(claim().metadata.name);
    await untilReady(w, ownerId);
    const two = await w.mappingOf(ownerId);
    assert.equal(two.generation, one.generation + 1, 'the next generation');
    assert.equal(two.pvcUid, one.pvcUid, 'the same claim');
    assert.equal(two.pvUid, one.pvUid, 'the same PV: the same files');
    assert.equal(pvSize(), '256Gi', 'the PV grew');
    assert.deepEqual((runnerResources(w, two) as { limits: unknown }).limits, PROFILE_LIMITS, '2 cores');
    assert.equal(claimGrowths(mark).length, 1, 'asked once');
    await durable(256 * GiB, 'at 2 cores');

    // Back to 1 core: a volume never shrinks. The share, the claim and the PV keep 256 GiB, and nothing is asked of them.
    mark = w.cluster.calls.length;
    await admin.set(actor, ownerId, { cpu: '1', memory: '4Gi' });
    assert.equal(await share(), 256 * GiB, 'a smaller size keeps its share');
    w.advance(1_000);
    await w.heartbeat(one.runnerId);
    assert.equal(await w.primary.reconcile(one.id), 'DRAINING');
    await acceptAndExit(w, await w.mappingOf(ownerId));
    await untilReady(w, ownerId);
    const smaller = await w.mappingOf(ownerId);
    assert.equal(smaller.generation, two.generation + 1);
    assert.equal(smaller.pvcUid, one.pvcUid, 'the same claim');
    assert.deepEqual((runnerResources(w, smaller) as { limits: { cpu: string } }).limits.cpu, '1000m', 'recreated at 1 core');
    assert.equal(claim().spec.resources?.requests?.storage, '256Gi', 'the claim is not shrunk');
    assert.equal(pvSize(), '256Gi', 'nor the PV');
    assert.equal(claimGrowths(mark).length, 0, 'nothing asked of the claim');
    await durable(256 * GiB, 'back at 1 core');
  });

  await t.test('(8) a growth the storage pool has no room for refuses the size, and nothing is written', async () => {
    // Room for one 2-core runner's 256 GiB and 34 GiB more: not for 4 cores' 512 GiB.
    const w = managedRunnerWorld(db, { diskGiBPerCore: 128, capacity: { storage: { usable: '300Gi', headroom: '10Gi' } } });
    const admin = new ManagedRunnerSizeAdminController(prisma, w.runtime, new ManagedRunnerService(prisma, { enabled: true, problem: null }, w.runtime));
    const { ownerId, mapping } = await w.readyRunner('volume-no-room');
    assert.equal(readReservation(mapping.reservation)!.storage!.durableBytes, 256 * GiB, 'the profile\'s 2 cores × 128 GiB');
    const before = await w.ledger();
    await assert.rejects(
      admin.set({ ownerId: ownerId, actorId: ownerId, email: 'admin@example.invalid' }, ownerId, { cpu: '4', memory: '8Gi' }),
      (error: Error & { status?: number }) => {
        assert.equal(error.status ?? (error as { getStatus?: () => number }).getStatus?.(), 409);
        assert.equal(
          error.message,
          'There is no room in the storage pool to grow this Cloud Runner\'s data volume from 256 GiB to 512 GiB, which a size of 4 cores needs, '
            + 'so its size was not changed. Choose a size with fewer cores, or have an operator add room to the pool.',
        );
        return true;
      },
    );
    const after = await w.mappingOf(ownerId);
    assert.equal(after.sizeCpuMillis, null, 'no size stored');
    assert.equal(after.revision, mapping.revision, 'the row is not written');
    assert.deepEqual(after.reservation, mapping.reservation, 'nor its share');
    assert.deepEqual(await w.ledger(), before, 'nothing reserved');
  });
});
