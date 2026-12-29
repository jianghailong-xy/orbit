/**
 * The Windows sandbox lifecycle (docs/windows-sandbox-design.md §3, §6) over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, a fake Kubernetes namespace whose API server sends every Pod through the
 * real sandbox admission (rows read from this database, with the defaults and the AppArmor annotation the API server
 * writes), and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/windows-sandbox-lifecycle.pg.spec.ts
 *
 *   (1) start: STARTING with the frozen profile and D3 reservation, the run Pod admitted, RUNNING (or SEEDING) only
 *       when the supervisor is ready, the TTL and the one core-hours run opened then;
 *   (2) queue and cancel: QUOTA, SCHEDULER and BEHIND, a pass that waits for the profile's proof, and a cancelled
 *       queued create purged with nothing kept;
 *   (3) reset: success in place with the same TTL, run and reservation, idempotent by ID, 409 for a second ID, and a
 *       failed reset ending LOST;
 *   (4) reset against stop: a stop during the reset's exec wins, and the late reset never returns the row to RUNNING;
 *   (5) TTL 120/480 and the idle stop at 15 minutes, both PURGED with no purge date, billed from readiness;
 *   (6) no account limit: beside three Linux sandboxes a Windows and an Android create are admitted, and with no room
 *       the next ones are queued;
 *   (7) the watchdog: before readiness FAILED with its reason; after it LOST, OUT_OF_MEMORY or NETWORK_UNCONFINED.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';
import type { ManagedSandbox, ManagedSandboxState, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { testAndroidProfile } from '../test-support/android-sandbox-profile.fixture';
import { FakeKubeCluster, type FakeExec } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { asTheApiServerSendsIt } from '../test-support/sandbox-world';
import { testWindowsProfile } from '../test-support/windows-sandbox-profile.fixture';
import type { Pod } from './kube-client';
import { reviewSandboxPodAdmission } from './managed-runner-admission.controller';
import { sandboxRunPodName } from './managed-sandbox-pods';
import { SandboxLifecycle, type SandboxCreateRequest } from './sandbox-lifecycle';
import { SandboxSweep } from './sandbox-sweep';
import { sandboxUsage } from './sandbox-usage';

const URL = process.env.COORDINATOR_PG_URL;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };
const MINUTE = 60_000;
const WIN = '/.orbit/orbit-win-init';

async function refused(promise: Promise<unknown>, status: number, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HttpException, String(error));
    assert.equal(error.getStatus(), status);
    assert.equal((error.getResponse() as { code?: string }).code, code, JSON.stringify(error.getResponse()));
    return true;
  });
}

test('the Windows sandbox lifecycle: start, queue, reset, stop races, TTL, idle, no account limit and the watchdog', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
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

  const environment = async () => {
    const profile = testManagedRunnerProfile({ clusterKey: `windows-lifecycle-${randomUUID()}`, sandbox: true });
    profile.environmentId = `win-${randomUUID().slice(0, 8)}`;
    const sandbox = profile.sandbox!;
    sandbox.windows = testWindowsProfile();
    sandbox.android = testAndroidProfile();
    const cluster = new FakeKubeCluster(sandbox.context.namespace);
    const admitted: string[] = [];
    cluster.admission = async (request) => {
      const decision = await reviewSandboxPodAdmission(db as unknown as PrismaService, profile, { enabled: true }, asTheApiServerSendsIt(request));
      if (decision.allowed) admitted.push(request.object?.metadata?.name ?? '');
      return decision.allowed ? { allowed: true } : { allowed: false, message: `${decision.code}: ${decision.message}` };
    };
    const supervisor = { ready: true, reset: (exec: FakeExec) => exec.exit(0) };
    const execs: string[][] = [];
    cluster.onExec = (exec) => {
      execs.push(exec.command);
      if (exec.command[0] === WIN && exec.command[2] === 'reset') return supervisor.reset(exec);
      if (exec.command[0] === WIN || exec.command[0] === '/.orbit/orbit-emu-init') {
        assert.deepEqual(exec.command.slice(1), ['ctl', 'status']);
        exec.stdout(JSON.stringify({ phase: supervisor.ready ? 'ready' : 'booting', ready: supervisor.ready, profile: 'win11-dev' }));
        exec.exit(0);
        return;
      }
      assert.deepEqual(exec.command, ['/.orbit/init', 'ctl', 'status']);
      exec.stdout(JSON.stringify({ state: 'confined', breaches: [], commandsRunning: 0 }));
      exec.exit(0);
    };
    const clock = { now: new Date(Date.now() - 6 * 60 * MINUTE) };
    const gate = { pending: false, waiting: false, refusal: null as null | { code: 'WINDOWS_READINESS_UNPROVEN'; message: string } };
    const kube = cluster.sandboxClient({ username: sandbox.context.username });
    const lifecycle = new SandboxLifecycle(db, kube, profile, { resolve: async () => assert.fail('no registry call') }, {
      now: () => clock.now, log: quiet,
      readiness: {
        refusal: async () => null, androidRefusal: async () => null, windowsRefusal: async () => gate.refusal,
        windowsCanaryPending: () => gate.pending, windowsWaitingForRoom: () => gate.waiting,
      },
    });
    const sweep = new SandboxSweep(db, kube, lifecycle, null, { now: () => clock.now, log: quiet });
    const account = async () => (await db.user.create({ data: { email: `windows-life-${randomUUID()}@example.invalid`, name: 'windows-life' } })).id;
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
    const drive = async (id: string, state: ManagedSandboxState, steps = 8): Promise<ManagedSandbox> => {
      for (let i = 0; i < steps; i += 1) {
        if ((await row(id)).state === state) break;
        await lifecycle.advance(id);
      }
      const last = await row(id);
      assert.equal(last.state, state, `sandbox ${id} did not reach ${state}: ${last.state} ${last.failure ?? ''}`);
      return last;
    };
    const create = (accountId: string, over: Partial<SandboxCreateRequest> = {}) => lifecycle.create({
      kind: 'WINDOWS', accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, purpose: 'Run the Windows tests', ...over,
    });
    const later = (ms: number) => { clock.now = new Date(clock.now.getTime() + ms); };
    /** The supervisor's termination record, as PID 1 writes it to /dev/termination-log, and the kubelet's report. */
    const end = (id: string, exitCode: number, kubelet: string, record?: { reason: string; message: string }) => {
      const name = sandboxRunPodName(id);
      cluster.stopPod(name, exitCode, kubelet);
      if (record) cluster.mutate<Pod>('pods', name, (pod) => { pod.status!.containerStatuses![0].state!.terminated!.message = JSON.stringify(record); });
    };
    const runs = (id: string) => db.managedSandboxRun.findMany({ where: { sandboxId: id } });
    return { profile, sandbox, cluster, lifecycle, sweep, clock, gate, supervisor, execs, admitted, account, row, drive, create, later, end, runs };
  };

  await t.test('(1) start: the frozen profile and reservation, the admitted Pod, readiness, TTL and the run', async () => {
    const w = await environment();
    const accountId = await w.account();
    const made = await w.create(accountId);
    const image = w.sandbox.windows!.enabled ? w.sandbox.windows!.profiles['win11-dev'].image : '';
    assert.deepEqual(
      [made.kind, made.windowsProfile, made.androidProfile, made.state, made.imageRef, made.imageDigest, made.pvcName, made.podName, made.seedRequested, made.ttlMinutes],
      ['WINDOWS', 'win11-dev', null, 'STARTING', image, image.split('@')[1], null, sandboxRunPodName(made.id), false, 120]);
    assert.deepEqual([made.cpu, made.reservedCpu, made.reservedMemoryMiB, made.reservedEphemeralMiB, made.reservedPods, made.reservedAttachments, made.reservedDiskGiB, made.diskGiB],
      [4000, 4000, 16384, 16384, 1, 0, 0, 0], '4 cores by default');
    await refused(w.create(accountId, { profile: 'win2025-dev' }), 400, 'WINDOWS_PROFILE_UNKNOWN');
    await refused(w.create(accountId, { memoryMiB: 16384 }), 400, 'WINDOWS_PROFILE_FIXED');
    for (const cpuMillis of [500, 1000, 3000, 6000, 8000]) await refused(w.create(accountId, { cpuMillis }), 400, 'WINDOWS_SIZE_UNKNOWN');
    const two = await w.create(accountId, { cpuMillis: 2000 });
    assert.deepEqual([two.cpu, two.reservedCpu, two.reservedMemoryMiB], [2000, 2000, 8192], 'the smaller size, asked for');
    const four = await w.create(accountId, { cpuMillis: 4000 });
    assert.deepEqual([four.cpu, four.reservedCpu, four.reservedMemoryMiB], [4000, 4000, 16384]);
    // An image published before 4 cores has 2 alone, which is then the default.
    const config = w.sandbox.windows!;
    assert.ok(config.enabled);
    config.profiles['win11-dev'].cores = [2];
    assert.equal((await w.create(accountId)).cpu, 2000);
    await refused(w.create(accountId, { cpuMillis: 4000 }), 400, 'WINDOWS_SIZE_UNKNOWN');
    config.profiles['win11-dev'].cores = [2, 4];

    w.supervisor.ready = false;
    await w.lifecycle.advance(made.id);
    assert.deepEqual(w.admitted, [sandboxRunPodName(made.id)], 'the run Pod passed the real admission');
    for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(made.id);
    const booting = await w.row(made.id);
    assert.deepEqual([booting.state, booting.hasRun, booting.stopsAt, (await w.runs(made.id)).length], ['STARTING', false, null, 0], 'nothing is metered before readiness');
    assert.ok(w.execs.every(command => command[0] === WIN && command[1] === 'ctl'), 'the manager runs only orbit-win-init ctl');
    w.later(3 * MINUTE);
    w.supervisor.ready = true;
    const ready = await w.drive(made.id, 'RUNNING');
    assert.equal(ready.hasRun, true);
    assert.equal(ready.runStartedAt?.getTime(), w.clock.now.getTime());
    assert.equal(ready.stopsAt?.getTime(), w.clock.now.getTime() + 120 * MINUTE, 'TTL from readiness, 120 minutes by default');
    const [run] = await w.runs(made.id);
    assert.deepEqual([run.cpu, run.startedAt.getTime(), run.endedAt], [4000, w.clock.now.getTime(), null]);

    // A seeded create ends STARTING in SEEDING, and the seed's end in RUNNING.
    const seeded = await w.create(accountId, { seed: true, ttlMinutes: 60 });
    assert.equal(seeded.seedRequested, true);
    await w.drive(seeded.id, 'SEEDING');
    const seedDone = await w.lifecycle.seedEnded(accountId, seeded.id, null);
    assert.deepEqual([seedDone.state, seedDone.seedFailure], ['RUNNING', null]);
    await refused(w.lifecycle.wake({ accountId, sandboxId: made.id, runsForSessionId: null }), 400, 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED');
  });

  await t.test('(2) queue and cancel: QUOTA, SCHEDULER and BEHIND, a pass gated on the profile\'s proof, a cancel', async () => {
    const w = await environment();
    const accountId = await w.account();
    const other = await w.account();
    w.cluster.resourceQuota = { name: 'sandbox', hard: { pods: 0 } };
    const first = await w.create(accountId);
    const queued = await w.drive(first.id, 'QUEUED');
    assert.deepEqual([queued.queueCause, queued.queuedFrom, queued.reservedPods, queued.stopsAt], ['QUOTA', 'STARTING', 1, null]);
    // Behind an earlier queued request, a create is QUEUED at the call and asks Kubernetes for nothing.
    w.later(1000);
    const behind = await w.create(other);
    assert.deepEqual([behind.state, behind.queueCause, behind.queuedFrom], ['QUEUED', 'BEHIND', 'STARTING']);
    // So is one while the profile's canary waits for room.
    w.cluster.resourceQuota = undefined;
    w.gate.waiting = true;
    const third = await w.create(other);
    assert.deepEqual([third.state, third.queueCause], ['QUEUED', 'BEHIND']);
    w.gate.waiting = false;
    // Cancelled while queued: nothing kept, compute released, its wait recorded as CANCELLED.
    await w.lifecycle.stop(other, third.id, 'OWNER');
    const cancelled = await w.drive(third.id, 'PURGED');
    assert.deepEqual([cancelled.stopReason, cancelled.reservedPods, cancelled.reservedCpu, cancelled.hasRun, cancelled.purgeAt], ['OWNER', 0, 0, false, null]);
    assert.ok(await db.managedSandboxEvent.findFirst({ where: { sandboxId: third.id, kind: 'QUEUE_ENDED', queueOutcome: 'CANCELLED' } }));
    assert.equal((await w.runs(third.id)).length, 0);

    // A queued Windows request starts only after its profile is proven, and never while its canary is pending.
    w.gate.pending = true;
    w.later(30_000);
    let pass = await w.lifecycle.queuePass();
    assert.deepEqual(pass.moved, []);
    w.gate.pending = false;
    w.gate.refusal = { code: 'WINDOWS_READINESS_UNPROVEN', message: 'Windows sandboxes are not proven safe right now: win11-dev: the canary failed.' };
    w.later(30_000);
    pass = await w.lifecycle.queuePass();
    assert.deepEqual(pass.moved, []);
    w.gate.refusal = null;
    w.later(30_000);
    pass = await w.lifecycle.queuePass();
    assert.deepEqual(pass.moved, [first.id, behind.id], 'in order of asking');
    await w.drive(first.id, 'RUNNING');
    const firstRun = await w.row(first.id);
    assert.ok(firstRun.queuedMs > 0, 'the wait is recorded');
    assert.equal((await w.runs(first.id))[0].startedAt.getTime(), firstRun.runStartedAt!.getTime(), 'billing starts at readiness, not at the request');

    await w.drive(behind.id, 'RUNNING');

    // SCHEDULER: Unschedulable for 30 s on a healthy node (a KVM slot in use), the Pod deleted and the row queued.
    const since = w.clock.now;
    w.cluster.scheduler = { reason: 'Unschedulable', message: '0/1 nodes are available: 1 Insufficient devices.kubevirt.io/kvm.', since: () => since };
    const slotless = await w.create(other);
    assert.equal(slotless.state, 'STARTING');
    await w.lifecycle.advance(slotless.id);
    w.later(30_000);
    const unscheduled = await w.drive(slotless.id, 'QUEUED');
    assert.deepEqual([unscheduled.queueCause, unscheduled.queuedFrom], ['SCHEDULER', 'STARTING']);
    assert.equal(w.cluster.object('pods', sandboxRunPodName(slotless.id)), undefined);
    // A Linux create is not held behind a KVM-only refusal.
    const linux = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null });
    assert.equal(linux.state, 'RESOLVING');
    w.cluster.scheduler = null;
    w.later(30_000);
    await w.lifecycle.queuePass();
    await w.drive(slotless.id, 'RUNNING');
  });

  await t.test('(3) reset: in place, idempotent by ID, 409 for another, and LOST when it fails', async () => {
    const w = await environment();
    const accountId = await w.account();
    const made = await w.create(accountId);
    const live = await w.drive(made.id, 'RUNNING');
    const podUid = w.cluster.object<Pod>('pods', sandboxRunPodName(made.id))!.metadata.uid;
    const R = 'a'.repeat(32);
    w.later(MINUTE);
    const reset = await w.lifecycle.beginReset(accountId, made.id, null, R);
    const resetting = await w.row(made.id);
    assert.deepEqual([resetting.state, resetting.stopReason], ['STOPPING', null], 'a reset is STOPPING with a null stop reason');
    assert.equal(reset.commandId, `reset-${R}`);
    assert.equal((await w.lifecycle.beginReset(accountId, made.id, null, R)).id, reset.id, 'the same ID is the same reset');
    await refused(w.lifecycle.beginReset(accountId, made.id, null, 'b'.repeat(32)), 409, 'WINDOWS_RESET_IN_PROGRESS');
    const restored = await w.drive(made.id, 'RUNNING');
    assert.deepEqual(w.execs.find(command => command[2] === 'reset'), [WIN, 'ctl', 'reset', R]);
    assert.equal(restored.stopsAt?.getTime(), live.stopsAt?.getTime(), 'the original TTL');
    assert.equal(restored.runStartedAt?.getTime(), live.runStartedAt?.getTime());
    assert.deepEqual([restored.reservedCpu, restored.reservedMemoryMiB, restored.reservedEphemeralMiB, restored.reservedPods], [4000, 16384, 16384, 1]);
    assert.equal(w.cluster.object<Pod>('pods', sandboxRunPodName(made.id))!.metadata.uid, podUid, 'the same Pod');
    assert.equal((await w.runs(made.id)).length, 1, 'the same run');
    const done = await db.managedSandboxExec.findUniqueOrThrow({ where: { id: reset.id } });
    assert.deepEqual([done.state, done.exitCode], ['EXITED', 0]);
    // A finished reset's ID returns it again; a new ID starts another.
    assert.equal((await w.lifecycle.beginReset(accountId, made.id, null, R)).id, reset.id);

    // A reset that fails ends the machine LOST, discarded.
    w.supervisor.reset = (exec) => exec.exit(1);
    await w.lifecycle.beginReset(accountId, made.id, null, 'c'.repeat(32));
    const lost = await w.drive(made.id, 'PURGED');
    assert.deepEqual([lost.stopReason, lost.reservedPods, lost.purgeAt], ['LOST', 0, null]);
    assert.equal((await w.runs(made.id))[0].endedAt !== null, true);
    // Reset only a running machine, and only a KVM one.
    await refused(w.lifecycle.beginReset(accountId, made.id, null, 'd'.repeat(32)), 409, 'SANDBOX_NOT_RUNNING');
    const linux = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null });
    await refused(w.lifecycle.beginReset(accountId, linux.id, null, 'e'.repeat(32)), 400, 'SANDBOX_ANDROID_REQUIRED');
  });

  await t.test('(4) a stop during the reset\'s exec wins: the late reset never returns the row to RUNNING', async () => {
    const w = await environment();
    const accountId = await w.account();
    const made = await w.create(accountId);
    await w.drive(made.id, 'RUNNING');
    let stopped = false;
    w.supervisor.reset = (exec) => {
      void w.lifecycle.stop(accountId, made.id, 'OWNER').then(() => { stopped = true; exec.exit(0); });
    };
    const reset = await w.lifecycle.beginReset(accountId, made.id, null, 'f'.repeat(32));
    await w.lifecycle.advance(made.id);
    assert.equal(stopped, true);
    const after = await w.row(made.id);
    assert.deepEqual([after.state, after.stopReason], ['STOPPING', 'OWNER'], 'the reset finished, and the stop kept the row');
    assert.equal((await db.managedSandboxExec.findUniqueOrThrow({ where: { id: reset.id } })).state, 'KILLED');
    const gone = await w.drive(made.id, 'PURGED');
    assert.deepEqual([gone.stopReason, gone.reservedPods, gone.purgeAt], ['OWNER', 0, null]);
    assert.notEqual(gone.purgedAt, null);
    await refused(w.lifecycle.beginReset(accountId, made.id, null, 'f'.repeat(31) + '0'), 409, 'SANDBOX_NOT_RUNNING');

    // A stop before the reset's step runs: the step never execs the reset at all.
    const second = await w.create(accountId);
    await w.drive(second.id, 'RUNNING');
    w.supervisor.reset = () => assert.fail('the reset must not run after a stop');
    await w.lifecycle.beginReset(accountId, second.id, null, '1'.repeat(32));
    await w.lifecycle.stop(accountId, second.id, 'AGENT');
    const ended = await w.drive(second.id, 'PURGED');
    assert.equal(ended.stopReason, 'AGENT');
  });

  await t.test('(5) TTL 120/480 and 15 minutes idle: PURGED, no purge date, core-hours from readiness', async () => {
    const w = await environment();
    const accountId = await w.account();
    await refused(w.create(accountId, { ttlMinutes: 481 }), 400, 'SANDBOX_TTL_INVALID');
    const ttl = await w.create(accountId, { ttlMinutes: 30 });
    w.later(2 * MINUTE);
    const started = await w.drive(ttl.id, 'RUNNING');
    const extended = await w.lifecycle.extend(accountId, ttl.id, 450);
    assert.equal(extended.stopsAt?.getTime(), started.runStartedAt!.getTime() + 480 * MINUTE, 'up to 8 hours from the run\'s start');
    await refused(w.lifecycle.extend(accountId, ttl.id, 1), 409, 'SANDBOX_TTL_OVER_MAX');
    // The TTL machine has a client attached throughout, which is activity: it never idles.
    await db.managedSandboxExec.create({ data: { sandboxId: ttl.id, startedAt: w.clock.now, attachedCount: 1, heartbeatAt: w.clock.now } });
    const beat = () => db.managedSandboxExec.updateMany({ where: { sandboxId: ttl.id }, data: { heartbeatAt: w.clock.now } });
    const idle = await w.create(accountId);
    await w.drive(idle.id, 'RUNNING');

    // Idle: 15 minutes with no client, command or session activity.
    w.later(14 * MINUTE);
    await beat();
    let report = await w.sweep.sweep();
    assert.deepEqual(report.stopped, []);
    w.later(MINUTE);
    await beat();
    report = await w.sweep.sweep();
    assert.deepEqual(report.stopped.map(s => [s.id, s.reason]), [[idle.id, 'IDLE']]);
    const idled = await w.drive(idle.id, 'PURGED');
    assert.deepEqual([idled.stopReason, idled.purgeAt, idled.reservedPods], ['IDLE', null, 0]);
    const [idleRun] = await w.runs(idle.id);
    assert.equal(sandboxUsage([idleRun], w.clock.now).sandboxes[0].coreHours, 1, '4 cores for the 15 idle minutes');

    // TTL: the attached client keeps it from idling, but never past its stop time.
    w.later(16 * MINUTE);
    await beat();
    report = await w.sweep.sweep();
    assert.deepEqual(report.stopped, [], 'an attached client is activity');
    w.clock.now = new Date(extended.stopsAt!.getTime());
    await beat();
    report = await w.sweep.sweep();
    assert.deepEqual(report.stopped.map(s => s.reason), ['TTL']);
    const expired = await w.drive(ttl.id, 'PURGED');
    assert.deepEqual([expired.stopReason, expired.purgeAt, expired.reservedCpu], ['TTL', null, 0]);
    const [ttlRun] = await w.runs(ttl.id);
    assert.equal(ttlRun.startedAt.getTime(), started.runStartedAt!.getTime(), 'not from the request, 2 minutes earlier');
    assert.equal(sandboxUsage([ttlRun], w.clock.now).sandboxes[0].coreHours, 32, '4 cores for 8 hours');
    assert.equal((await db.managedSandboxExec.findFirstOrThrow({ where: { sandboxId: ttl.id } })).state, 'KILLED');
  });

  await t.test('(6) no account limit: a Windows and an Android create are admitted whatever the account holds', async () => {
    const w = await environment();
    const accountId = await w.account();
    const own = { accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null };
    for (let i = 0; i < 3; i += 1) await w.lifecycle.create(own);
    assert.equal(await db.managedSandbox.count({ where: { accountId, reservedPods: { gt: 0 } } }), 3, 'three Linux sandboxes hold compute');
    const windows = await w.create(accountId);
    const android = await w.lifecycle.create({ ...own, kind: 'ANDROID' });
    assert.deepEqual([windows.state, android.state], ['STARTING', 'STARTING']);
    for (const made of [windows, android]) await w.drive(made.id, 'RUNNING');
    // With no room, the next ones are queued, not refused; a stopping machine still holds its compute, and that is no limit.
    await w.lifecycle.stop(accountId, windows.id, 'AGENT');
    assert.equal((await w.row(windows.id)).state, 'STOPPING');
    w.cluster.resourceQuota = { name: 'sandbox', hard: { pods: 0 } };
    const next = await w.create(accountId);
    assert.equal((await w.drive(next.id, 'QUEUED')).queueCause, 'QUOTA');
    const device = await w.lifecycle.create({ ...own, kind: 'ANDROID' });
    assert.deepEqual([device.state, device.queueCause], ['QUEUED', 'BEHIND']);
  });

  await t.test('(7) the watchdog: FAILED before readiness, then LOST, OUT_OF_MEMORY or NETWORK_UNCONFINED', async () => {
    const w = await environment();
    const accountId = await w.account();
    const account2 = await w.account();
    const account3 = await w.account();

    // Before the first readiness: FAILED with the supervisor's reason, nothing kept.
    w.supervisor.ready = false;
    const booting = await w.create(accountId);
    await w.lifecycle.advance(booting.id);
    w.end(booting.id, 1, 'Error', { reason: 'BOOT_TIMEOUT', message: 'No agent hello within 60 s.' });
    const failed = await w.drive(booting.id, 'FAILED');
    assert.match(failed.failure ?? '', /^STARTING: The Windows supervisor ended: BOOT_TIMEOUT: No agent hello within 60 s\.$/);
    assert.deepEqual([failed.hasRun, failed.reservedPods, failed.networkBreachAt], [false, 0, null]);

    const breachBefore = await w.create(accountId);
    await w.lifecycle.advance(breachBefore.id);
    w.end(breachBefore.id, 1, 'Error', { reason: 'NETWORK_UNCONFINED', message: "The outer Pod's egress proof did not pass before launch." });
    const unproven = await w.drive(breachBefore.id, 'FAILED');
    assert.notEqual(unproven.networkBreachAt, null, 'a breach before readiness is recorded for the profile\'s readiness');
    w.supervisor.ready = true;

    const ready = async (owner: string) => { const made = await w.create(owner); return w.drive(made.id, 'RUNNING'); };
    const cases: Array<[string, string, (id: string) => void, string, RegExp | null]> = [
      ['agent offline', accountId, id => w.end(id, 1, 'Error', { reason: 'AGENT_OFFLINE', message: 'Three heartbeats were missed.' }), 'LOST', /AGENT_OFFLINE: Three heartbeats were missed\./],
      ['a guest naming the breach code', account2, id => w.end(id, 1, 'Error', { reason: 'AGENT_PROTOCOL', message: 'Frame NETWORK_UNCONFINED out of sequence.' }), 'LOST', /AGENT_PROTOCOL/],
      ['a breach', account2, id => w.end(id, 1, 'Error', { reason: 'NETWORK_UNCONFINED', message: 'The guest reached a private target: 10.0.2.2:445.' }), 'NETWORK_UNCONFINED', /NETWORK_UNCONFINED/],
      ['the kubelet OOM kill', account3, id => w.end(id, 137, 'OOMKilled'), 'OUT_OF_MEMORY', null],
      ['the Pod gone', account3, id => w.cluster.remove('pods', sandboxRunPodName(id)), 'LOST', null],
    ];
    for (const [what, owner, kill, reason, failure] of cases) {
      const machine = await ready(owner);
      kill(machine.id);
      await w.lifecycle.advance(machine.id);
      const stopped = await w.row(machine.id);
      assert.equal(stopped.stopReason, reason, what);
      if (failure) assert.match(stopped.failure ?? '', failure, what);
      assert.equal(stopped.networkBreachAt !== null, reason === 'NETWORK_UNCONFINED', `${what}: breach recorded only for a proven breach`);
      const ended = await w.drive(machine.id, 'PURGED');
      assert.deepEqual([ended.reservedPods, ended.purgeAt], [0, null], what);
      const [run] = await w.runs(machine.id);
      assert.notEqual(run.endedAt, null, `${what}: the run ends once`);
    }
  });
});
