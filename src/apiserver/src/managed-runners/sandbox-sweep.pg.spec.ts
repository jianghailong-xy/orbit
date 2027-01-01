/**
 * The sandbox sweep, readiness and runner sleep (sandbox-sweep.ts, sandbox-readiness.ts, managed-runner-work.ts;
 * docs/sandbox-design.md §3, §6 and acceptance §12.5, §12.9's canary bullet, §12.12, §12.14) over a real PostgreSQL
 * that `scripts/run-pg-spec.sh` migrates from empty, a fake sandbox namespace whose API server sends every Pod (the
 * canary's included) through the real sandbox admission, the supervisor's `ctl status` played per run Pod, and a clock
 * the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-sweep.pg.spec.ts
 *
 *   (1) readiness: a create and a wake are refused SANDBOX_RUNTIME_MISSING, SANDBOX_STORAGE_MISSING and
 *       SANDBOX_NETWORK_UNPROVEN while the RuntimeClass or StorageClass is missing, before the first canary and while
 *       the canary fails, with the canary's own words; accepted once it passes; the canary runs again 10 minutes on;
 *   (2) every stop reason of §6, each recorded on its row with the volume kept (PVC bound, Ceph bytes held, purge date
 *       30 days on), and a stopped sandbox woken again: AGENT, OWNER, ADMIN, SESSION_ENDED, TTL, IDLE,
 *       ACCOUNT_DISABLED, TURNED_OFF_IN_SETTINGS, SWITCHED_OFF, LOST, OUT_OF_MEMORY and NETWORK_UNCONFINED;
 *   (3) a re-probe breach: the sandbox stops NETWORK_UNCONFINED with its volume kept, the operator's log says so,
 *       and creates and wakes are refused SANDBOX_NETWORK_UNPROVEN, on this apiserver and on another of the same
 *       deployment whose canary passed before, until each one's canary passes again;
 *   (4) TTL and idle: notices five minutes before; sandbox_extend up to 8 hours and refused past it; idle counts
 *       commands, attached clients and the session's turn and jobs (S12), and only commands for the owner's (S17);
 *   (4b2) a command that starts and ends between two sweeps counts, from its end;
 *   (4b3) a notice of a stop sent again by a restarted apiserver has the same key and the same words;
 *   (4b4) an event whose notice could not be sent is told by a later sweep, once, unless it no longer holds or an hour passed,
 *       and the log says so when a later try reaches the session;
 *   (4c) a sandbox with a preview outlives its session's failed turn until it is idle or reaches its TTL, and stops for
 *       each deliberate end; one with no preview, or only a revoked one, stops for any end;
 *   (4d) the owner's wake of a sandbox with a preview keeps its session, app and URL and tells the session nothing; it is
 *       refused when that session was deliberately ended; one with no live preview runs for no session;
 *   (5) the lifecycle's events told to the session: RUNNING, FAILED, OUT_OF_MEMORY with T1b's words;
 *   (6) orphans: a Pod no row knows is deleted after 10 minutes, and only one of this deployment; a PVC no row holds
 *       is reported once, with its labels and age, and never deleted, 31 days on included;
 *   (7) the switch off: creates and wakes refused, everything running or on its way stopped SWITCHED_OFF (one that
 *       never ran FAILED without a volume), stopped ones still purged on their date, and no readiness call made;
 *   (8) runner sleep: a managed runner stays awake under a sandbox running for one of its sessions, and sleeps under
 *       a stopped one, one running for a registered machine's session, and the owner's; SANDBOX never wakes one.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { ManagedSandboxStopReason, Prisma, PrismaClient } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { managedRunnerWorld } from '../test-support/managed-runner-world';
import { parkedSandboxSession, PREVIEW_ENDS_WITH, PREVIEW_OUTLIVES, previewRoute, sandboxWorld, type SandboxWorld } from '../test-support/sandbox-world';
import type { PersistentVolumeClaim, Pod } from './kube-client';
import { SANDBOX_DEPLOYMENT_LABEL, sandboxRunPodName } from './managed-sandbox-pods';
import { managedRunnerWaitingWork, managedRunnerWork, sleepingRunnersWithDemand } from './managed-runner-work';
import { SandboxControl } from './sandbox-control';
import { attachExec, endExec } from './sandbox-exec-records';
import { SANDBOX_KEEP_DAYS, SANDBOX_TTL_OVER_MAX, SANDBOXES_OFF } from './sandbox-lifecycle';
import { SANDBOX_NETWORK_UNPROVEN, SANDBOX_RUNTIME_MISSING, SANDBOX_STORAGE_MISSING } from './sandbox-readiness';
import { SandboxSweep, type SandboxNotifier } from './sandbox-sweep';
import type { SandboxRuntime } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;
const DAY = 86_400_000;
/** A sandbox's internal id, which no notice may show (the public id is base62). */
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The refusal `work` ends with: its HTTP status and its code. */
async function refused(work: Promise<unknown>, status: number, code: string, says?: RegExp): Promise<void> {
  await assert.rejects(work, (error: { getStatus?: () => number; getResponse?: () => unknown }) => {
    assert.equal(error.getStatus?.(), status);
    const body = error.getResponse?.() as { code?: string; message?: string };
    assert.equal(body.code, code);
    if (says) assert.match(body.message ?? '', says);
    return true;
  });
}

test('the sandbox sweep, readiness and runner sleep', { skip: !URL, concurrency: 1, timeout: 900_000 }, async (t) => {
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

  /** A world whose readiness has passed: classes there, the canary passed. */
  const readyWorld = async (options: Parameters<typeof sandboxWorld>[1] = {}) => {
    const w = await sandboxWorld(db, options);
    await w.sweepNow();
    assert.equal(await w.readiness?.refusal(), null, 'ready');
    return w;
  };
  /** The sandbox is STOPPED for `reason`, and nothing of its storage went (§6, §12.5). */
  const stoppedKeepingStorage = async (w: SandboxWorld, id: string, reason: ManagedSandboxStopReason) => {
    const stopped = await w.drive(id, 'STOPPED');
    assert.equal(stopped.stopReason, reason);
    assert.equal(w.runPodOf(id), undefined, 'its run Pod is gone');
    const claim = w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', stopped.pvcName);
    assert.ok(claim && !claim.metadata.deletionTimestamp, `${reason}: its volume is kept`);
    assert.equal(stopped.reservedPods, 0, `${reason}: its compute is given back`);
    assert.ok(stopped.reservedDiskGiB > 0, `${reason}: its Ceph bytes are still held`);
    assert.equal(stopped.purgeAt?.getTime(), stopped.stoppedAt!.getTime() + SANDBOX_KEEP_DAYS * DAY, `${reason}: purged 30 days on`);
    return stopped;
  };

  await t.test('(1) readiness: the RuntimeClass, the StorageClass and the canary refuse creates and wakes until they pass', async () => {
    const w = await sandboxWorld(db);
    const accountId = await w.account();
    const create = () => w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null });

    await refused(create(), 503, SANDBOX_RUNTIME_MISSING, /not been checked/);

    w.cluster.runtimeClasses.delete('gvisor');
    w.canary.outcome = 'CANARY_FAILED: probe targets still connect after 1m0s: 10.0.0.1:6443';
    await w.sweepNow();
    await refused(create(), 503, SANDBOX_RUNTIME_MISSING, /RuntimeClass gvisor is not in the cluster/);

    w.cluster.runtimeClasses.add('gvisor');
    w.cluster.storageClasses.delete('sandbox-data-xfs');
    w.later(MINUTE);
    await w.sweepNow();
    await refused(create(), 503, SANDBOX_STORAGE_MISSING, /StorageClass sandbox-data-xfs is not in the cluster/);

    // Both classes there; the canary, admitted by the real webhook in its own shape, failed: the network is unproven.
    w.cluster.storageClasses.add('sandbox-data-xfs');
    w.later(MINUTE);
    await w.sweepNow();
    assert.ok(w.canary.pods.length >= 1, 'the canary ran');
    await refused(create(), 503, SANDBOX_NETWORK_UNPROVEN, /probe targets still connect after 1m0s: 10\.0\.0\.1:6443/);
    assert.ok(w.logs.some((l) => l.level === 'warn' && l.message.includes('SANDBOX_NETWORK_UNPROVEN: CANARY_FAILED')), 'the operator reads why');
    for (const name of w.canary.pods) assert.equal(w.cluster.object('pods', name), undefined, 'a canary Pod is deleted once it has ended');

    // A failed canary runs again at the next sweep; once it passes, sandboxes start.
    w.canary.outcome = 'pass';
    w.later(MINUTE);
    await w.sweepNow();
    assert.equal(await w.readiness!.refusal(), null);
    const made = await create();
    assert.equal(made.state, 'RESOLVING');

    // It runs every 10 minutes, not every sweep.
    const runs = w.canary.pods.length;
    w.later(5 * MINUTE);
    await w.sweepNow();
    assert.equal(w.canary.pods.length, runs, 'not due 5 minutes on');
    w.later(5 * MINUTE);
    await w.sweepNow();
    assert.equal(w.canary.pods.length, runs + 1, 'due 10 minutes after the last began');

    // A wake is refused the same way: a canary that fails again.
    const sessionId = await w.session(accountId);
    const sandbox = await w.running(accountId, sessionId);
    await w.lifecycle.stop(accountId, sandbox.id, 'AGENT');
    await w.drive(sandbox.id, 'STOPPED');
    w.canary.outcome = 'CANARY_FAILED: resolver 1.1.1.1:53 did not answer for one.one.one.one: i/o timeout';
    w.later(10 * MINUTE);
    await w.sweepNow();
    await refused(w.lifecycle.wake({ accountId, sandboxId: sandbox.id, runsForSessionId: sessionId }), 503, SANDBOX_NETWORK_UNPROVEN, /resolver 1\.1\.1\.1:53 did not answer/);
    w.canary.outcome = 'pass';
    w.later(MINUTE);
    await w.sweepNow();
    assert.equal((await w.lifecycle.wake({ accountId, sandboxId: sandbox.id, runsForSessionId: sessionId })).state, 'WAKING');
  });

  await t.test("disk used: the sweep writes the supervisor's used bytes and the time while it runs, and a stop keeps them", async () => {
    const w = await readyWorld();
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const sandbox = await w.running(accountId, sessionId);
    const pod = sandboxRunPodName(sandbox.id);
    assert.equal((await db.managedSandbox.findUniqueOrThrow({ where: { id: sandbox.id } })).diskUsedBytes, null);

    w.supervisors.set(pod, { commandsRunning: 1, disk: { usedBytes: 1_234_567_890, totalBytes: 3_000_000_000 } });
    await w.sweepNow();
    let row = await db.managedSandbox.findUniqueOrThrow({ where: { id: sandbox.id } });
    assert.equal(row.diskUsedBytes, 1_234_567_890n);
    assert.deepEqual(row.diskMeasuredAt, w.clock.now);

    // A supervisor that does not report disk leaves the last value; a stop keeps it too.
    w.supervisors.set(pod, { commandsRunning: 1 });
    w.later(MINUTE);
    await w.sweepNow();
    await w.lifecycle.stop(accountId, sandbox.id, 'AGENT');
    row = await db.managedSandbox.findUniqueOrThrow({ where: { id: sandbox.id } });
    assert.equal(row.diskUsedBytes, 1_234_567_890n);
    assert.ok(row.diskMeasuredAt && row.diskMeasuredAt < w.clock.now);
  });

  await t.test('(2) every stop reason is recorded with the volume kept, and a stopped sandbox wakes again', async () => {
    const w = await readyWorld();
    const off = await sandboxWorld(db, { sameDeploymentAs: w, enabled: false });
    const made: Record<string, { accountId: string; sessionId: string; id: string }> = {};
    const fresh = async (reason: string) => {
      const accountId = await w.account();
      const sessionId = await w.session(accountId);
      const sandbox = await w.running(accountId, sessionId);
      made[reason] = { accountId, sessionId, id: sandbox.id };
      return made[reason];
    };
    const reasons: ManagedSandboxStopReason[] = [];
    const check = async (reason: ManagedSandboxStopReason) => {
      await stoppedKeepingStorage(w, made[reason].id, reason);
      reasons.push(reason);
    };

    for (const reason of ['AGENT', 'OWNER', 'ADMIN'] as const) {
      const s = await fresh(reason);
      await w.lifecycle.stop(s.accountId, s.id, reason);
      await check(reason);
    }

    let s = await fresh('SESSION_ENDED');
    await db.session.update({ where: { id: s.sessionId }, data: { completedAt: new Date() } });
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: s.id, reason: 'SESSION_ENDED' }]);
    await check('SESSION_ENDED');

    s = await fresh('TTL');
    w.supervisors.set(sandboxRunPodName(s.id), { commandsRunning: 1 });
    w.later(120 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: s.id, reason: 'TTL' }]);
    await check('TTL');

    s = await fresh('IDLE');
    w.later(15 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: s.id, reason: 'IDLE' }]);
    await check('IDLE');

    s = await fresh('ACCOUNT_DISABLED');
    await db.user.update({ where: { id: s.accountId }, data: { disabledAt: new Date() } });
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: s.id, reason: 'ACCOUNT_DISABLED' }]);
    await check('ACCOUNT_DISABLED');

    // The account's own switch off (§3, S19): the sweep stops what the owner's write did not
    // (sandbox-account-switch.pg.spec.ts has the write itself).
    s = await fresh('TURNED_OFF_IN_SETTINGS');
    await db.user.update({ where: { id: s.accountId }, data: { preferences: { sandboxesEnabled: false } } });
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: s.id, reason: 'TURNED_OFF_IN_SETTINGS' }]);
    await check('TURNED_OFF_IN_SETTINGS');

    // The switch turned off: another apiserver of the deployment, built with it off, sweeps.
    s = await fresh('SWITCHED_OFF');
    assert.deepEqual((await off.sweepNow()).stopped, [{ id: s.id, reason: 'SWITCHED_OFF' }]);
    await check('SWITCHED_OFF');

    // §12.12: a run Pod deleted by hand.
    s = await fresh('LOST');
    await w.cluster.deletePod(sandboxRunPodName(s.id));
    await w.lifecycle.advance(s.id);
    await check('LOST');

    // T1b: killed at its memory limit.
    s = await fresh('OUT_OF_MEMORY');
    w.cluster.stopPod(sandboxRunPodName(s.id), 137, 'OOMKilled');
    await w.lifecycle.advance(s.id);
    await check('OUT_OF_MEMORY');

    s = await fresh('NETWORK_UNCONFINED');
    w.supervisors.set(sandboxRunPodName(s.id), { breaches: [{ target: '10.0.0.1:6443', at: w.clock.now.toISOString() }] });
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: s.id, reason: 'NETWORK_UNCONFINED' }]);
    await check('NETWORK_UNCONFINED');

    assert.deepEqual([...reasons].sort(), [
      'ACCOUNT_DISABLED', 'ADMIN', 'AGENT', 'IDLE', 'LOST', 'NETWORK_UNCONFINED', 'OUT_OF_MEMORY', 'OWNER', 'SESSION_ENDED', 'SWITCHED_OFF', 'TTL',
      'TURNED_OFF_IN_SETTINGS',
    ], "every stop reason of §6's table");
    const stopReasons = (await sql.query<{ r: string }>(`SELECT unnest(enum_range(NULL::managed_sandbox_stop_reason))::text AS r`)).rows.map((r) => r.r).sort();
    // NO_CAPACITY is not a sweep's stop: the namespace's quota refusing a wake leaves the sandbox STOPPED with it
    // (sandbox-lifecycle.pg.spec.ts (9)). PLAN_LIMIT and PLAN_NOT_STARTED are written only while billing is on
    // (accounts/billing-running.pg.spec.ts).
    assert.deepEqual(stopReasons, [...reasons, 'NO_CAPACITY', 'PLAN_LIMIT', 'PLAN_NOT_STARTED'].sort(), 'and every reason the database knows');

    // A stopped sandbox is woken with its volume: one stopped for being idle, from another session of its account.
    w.canary.outcome = 'pass';
    w.later(10 * MINUTE);
    await w.sweepNow();
    const idle = made.IDLE;
    const other = await w.session(idle.accountId);
    await w.lifecycle.wake({ accountId: idle.accountId, sandboxId: idle.id, runsForSessionId: other });
    const woken = await w.drive(idle.id, 'RUNNING');
    assert.equal(woken.runsForSessionId, other);
    assert.equal(woken.pvcName, `sandbox-${idle.id}`);
  });

  await t.test('(3) a re-probe breach stops the sandbox and blocks creates and wakes on every apiserver until the canary passes again', async () => {
    const w = await readyWorld();
    const second = await readyWorld({ sameDeploymentAs: w });
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const breached = await w.running(accountId, sessionId);
    const kept = await w.running(accountId, sessionId);
    await w.lifecycle.stop(accountId, kept.id, 'AGENT');
    await w.drive(kept.id, 'STOPPED');

    w.supervisors.set(sandboxRunPodName(breached.id), { breaches: [{ target: '10.0.0.1:6443', at: w.clock.now.toISOString() }, { target: '192.168.1.5:22', at: w.clock.now.toISOString() }] });
    w.canary.outcome = 'CANARY_FAILED: probe targets still connect after 1m0s: 10.0.0.1:6443';
    w.later(MINUTE);
    const report = await w.sweepNow();
    assert.deepEqual(report.stopped, [{ id: breached.id, reason: 'NETWORK_UNCONFINED' }]);
    const row = await w.row(breached.id);
    assert.equal(row.networkBreachAt?.toISOString(), w.clock.now.toISOString());
    assert.ok(w.logs.some((l) => l.level === 'error' && l.message.startsWith(`NETWORK_UNCONFINED: sandbox ${breached.id}`) && l.message.includes('10.0.0.1:6443, 192.168.1.5:22')), 'the operator\'s log names the sandbox and the targets');
    await stoppedKeepingStorage(w, breached.id, 'NETWORK_UNCONFINED');

    const create = (lifecycle: SandboxWorld['lifecycle']) => lifecycle.create({ accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null });
    const wake = (lifecycle: SandboxWorld['lifecycle']) => lifecycle.wake({ accountId, sandboxId: kept.id, runsForSessionId: sessionId });
    // This apiserver: its own breach, and its canary (which fails while the policy is gone).
    await refused(create(w.lifecycle), 503, SANDBOX_NETWORK_UNPROVEN);
    await refused(wake(w.lifecycle), 503, SANDBOX_NETWORK_UNPROVEN);
    // The other apiserver passed its canary before the breach: the row's breach refuses there too.
    await refused(create(second.lifecycle), 503, SANDBOX_NETWORK_UNPROVEN, new RegExp(`sandbox ${breached.id} reached a blocked address`));
    await refused(wake(second.lifecycle), 503, SANDBOX_NETWORK_UNPROVEN);

    // The policy back: each apiserver's next canary passes, and sandboxes start again.
    w.canary.outcome = 'pass';
    w.later(MINUTE);
    await w.sweepNow();
    assert.equal(await w.readiness!.refusal(), null);
    await refused(create(second.lifecycle), 503, SANDBOX_NETWORK_UNPROVEN, /reached a blocked address/);
    w.later(10 * MINUTE);
    await second.sweepNow();
    assert.equal(await second.readiness!.refusal(), null);
    assert.equal((await wake(second.lifecycle)).state, 'WAKING');
    assert.equal((await create(w.lifecycle)).state, 'RESOLVING');
  });

  await t.test('(4) TTL and idle: notices five minutes before, the 8-hour cap, and what counts as active', async () => {
    const w = await readyWorld();
    const accountId = await w.account();
    const sessionId = await w.session(accountId);

    // TTL: told 5 minutes before; extended within 8 hours, refused past it.
    const ttl = await w.running(accountId, sessionId, { ttlMinutes: 60 });
    w.supervisors.set(sandboxRunPodName(ttl.id), { commandsRunning: 1 });
    w.later(54 * MINUTE);
    await w.sweepNow();
    assert.equal(w.told.length, 1, 'only the RUNNING notice so far');
    w.later(MINUTE);
    await w.sweepNow();
    const ttlNotice = w.told.find((n) => n.key === `sandbox:${ttl.id}:ttl:${ttl.stopsAt!.getTime()}`);
    assert.ok(ttlNotice, 'told five minutes before its TTL');
    assert.equal(ttlNotice.sessionId, sessionId);
    assert.match(ttlNotice.text, new RegExp(`^Sandbox ${uuidToBase62(ttl.id)} stops at `));
    assert.match(ttlNotice.text, /stops at .*, in at most 5 minutes, when its TTL runs out\. Its files are kept\. Call sandbox_extend/);
    await w.sweepNow();
    assert.equal(w.told.filter((n) => n.key === ttlNotice.key).length, 1, 'once');
    const extended = await w.lifecycle.extend(accountId, ttl.id, 360);
    assert.equal(extended.stopsAt!.getTime(), ttl.runStartedAt!.getTime() + 420 * MINUTE);
    await refused(w.lifecycle.extend(accountId, ttl.id, 61), 409, SANDBOX_TTL_OVER_MAX, /at most 8 hours from its start/);
    const capped = await w.lifecycle.extend(accountId, ttl.id, 60);
    assert.equal(capped.stopsAt!.getTime(), ttl.runStartedAt!.getTime() + 480 * MINUTE, 'up to 8 hours exactly');
    w.later(420 * MINUTE);
    await w.sweepNow();
    assert.ok(w.told.some((n) => n.key === `sandbox:${ttl.id}:ttl:${capped.stopsAt!.getTime()}` && n.text.includes('It has had the 8 hours')), 'told again for the new stop time');
    assert.equal((await w.row(ttl.id)).state, 'RUNNING');
    w.later(5 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: ttl.id, reason: 'TTL' }]);
    await stoppedKeepingStorage(w, ttl.id, 'TTL');

    // Idle (S12): every kind of activity holds it; idle 15 minutes, it stops, told at 10.
    const idle = await w.running(accountId, sessionId);
    const pod = sandboxRunPodName(idle.id);
    const holds = async (what: string, set: () => Promise<void>, unset: () => Promise<void>) => {
      await set();
      w.later(20 * MINUTE);
      assert.deepEqual((await w.sweepNow()).stopped, [], `${what} keeps it running`);
      assert.equal((await w.row(idle.id)).lastActiveAt?.toISOString(), w.clock.now.toISOString(), `${what}: active now`);
      await unset();
    };
    await holds('a command running', async () => void w.supervisors.set(pod, { commandsRunning: 1 }), async () => void w.supervisors.delete(pod));
    await holds('a client attached', async () => void w.supervisors.set(pod, { commands: [{ id: 'c1', state: 'ended', attached: 1 }] }), async () => void w.supervisors.delete(pod));
    await holds('a turn of its session', async () => void (await db.session.update({ where: { id: sessionId }, data: { turnState: turnStateOfWord('RUNNING') } })),
      async () => void (await db.session.update({ where: { id: sessionId }, data: { turnState: turnStateOfWord('AWAITING_INPUT') } })));
    await holds('a job of its session', async () => void (await db.session.update({ where: { id: sessionId }, data: { runningBgJobs: ['bgj_tests'] } })),
      async () => void (await db.session.update({ where: { id: sessionId }, data: { runningBgJobs: [] } })));
    await holds('a supervisor that does not answer', async () => void w.supervisors.set(pod, { exitCode: 1 }),
      async () => void w.supervisors.delete(pod));
    const activeAt = (await w.row(idle.id)).lastActiveAt!;
    w.later(9 * MINUTE);
    await w.sweepNow();
    assert.ok(!w.told.some((n) => n.key === `sandbox:${idle.id}:idle:${activeAt.getTime()}`), 'not told at 9 minutes');
    w.later(MINUTE);
    await w.sweepNow();
    const idleNotice = w.told.find((n) => n.key === `sandbox:${idle.id}:idle:${activeAt.getTime()}`);
    assert.ok(idleNotice, 'told at 10 idle minutes');
    assert.match(idleNotice.text, new RegExp(`^Sandbox ${uuidToBase62(idle.id)} has been idle since `));
    assert.match(idleNotice.text, /has been idle since .*It stops at .*, in at most 5 minutes, unless something runs in it\. Its files are kept/);
    w.later(5 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: idle.id, reason: 'IDLE' }]);
    await stoppedKeepingStorage(w, idle.id, 'IDLE');

    // The owner's sandbox (S17): only its commands count, and nobody is told.
    const owners = await w.running(accountId, null);
    await db.session.update({ where: { id: sessionId }, data: { runningBgJobs: ['bgj_unrelated'] } });
    const toldBefore = w.told.length;
    w.later(15 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: owners.id, reason: 'IDLE' }]);
    assert.equal(w.told.length, toldBefore, 'no session to tell');
  });

  await t.test('(4b) a woken sandbox counts its idle time from the start of its new run', async () => {
    const w = await readyWorld();
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const first = await w.running(accountId, sessionId);
    // The first run is active once, so its last activity is written; then it goes idle and stops.
    w.supervisors.set(sandboxRunPodName(first.id), { commandsRunning: 1 });
    w.later(MINUTE);
    await w.sweepNow();
    assert.ok((await w.row(first.id)).lastActiveAt, 'active in its first run');
    w.supervisors.delete(sandboxRunPodName(first.id));
    w.later(15 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: first.id, reason: 'IDLE' }]);
    await stoppedKeepingStorage(w, first.id, 'IDLE');

    // Woken long after its last activity, with no turn, command or client.
    w.later(30 * MINUTE);
    await w.lifecycle.wake({ accountId, sandboxId: first.id, runsForSessionId: sessionId });
    const woken = await w.drive(first.id, 'RUNNING');
    const startedAt = woken.runStartedAt!;
    assert.deepEqual((await w.sweepNow()).stopped, [], 'not stopped at the first sweep of the new run');
    w.later(10 * MINUTE);
    await w.sweepNow();
    const notice = w.told.find((n) => n.key === `sandbox:${first.id}:idle:${startedAt.getTime()}`);
    assert.ok(notice, 'told at 10 idle minutes of this run');
    assert.ok(notice.text.includes(`has been idle since ${startedAt.toISOString()}`), 'counted from this run');
    w.later(5 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: first.id, reason: 'IDLE' }], 'stopped 15 minutes after this run started');
  });

  await t.test('(4b2) a command that ran between two sweeps counts: idle time starts at its end', async () => {
    const w = await readyWorld();
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const sandbox = await w.running(accountId, sessionId);
    // Four seconds long, and over before the next sweep: the supervisor never shows it running.
    const shortCommand = async () => {
      const { execId } = await attachExec(db, { accountId, sandboxId: sandbox.id, sessionId, tty: false }, w.clock.now);
      w.later(4_000);
      await endExec(db, execId, 'EXITED', 0, w.clock.now);
      return new Date(w.clock.now);
    };
    const idleNotice = (since: Date) => w.told.some((n) => n.key === `sandbox:${sandbox.id}:idle:${since.getTime()}`);

    w.later(9 * MINUTE);
    const first = await shortCommand();
    w.later(7 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [], '16 minutes into the run, 7 after its command');
    assert.equal((await w.row(sandbox.id)).lastActiveAt?.getTime(), first.getTime(), "active at the command's end");
    w.later(3 * MINUTE);
    await w.sweepNow();
    assert.ok(idleNotice(first), "told 10 minutes after the command's end");

    // The notice says "unless something runs in it": a short command after it holds the sandbox too.
    const second = await shortCommand();
    w.later(14 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [], 'the command after the notice held it');
    assert.ok(idleNotice(second), 'told again for the new stop time');
    w.later(MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: sandbox.id, reason: 'IDLE' }], "stopped 15 minutes after the last command's end");
  });

  await t.test('(4b3) a restarted apiserver sends a stop notice again word for word, so it is one turn', async () => {
    const w = await readyWorld();
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const idle = await w.running(accountId, sessionId);
    const ttl = await w.running(accountId, sessionId, { ttlMinutes: 15 });
    w.supervisors.set(sandboxRunPodName(ttl.id), { commandsRunning: 1 });
    w.later(10 * MINUTE);
    await w.sweepNow();
    // Two minutes later a new process, which does not remember what it told, sweeps.
    w.later(2 * MINUTE);
    const again: typeof w.told = [];
    const notifier: SandboxNotifier = { tell: async (account, session, key, text) => void again.push({ accountId: account, sessionId: session, key, text }) };
    await new SandboxSweep(db, w.kube, w.lifecycle, w.readiness, { now: () => w.clock.now, log: { log: () => {}, warn: () => {}, error: () => {} }, notifier }).sweep();
    for (const what of [`${idle.id}:idle`, `${ttl.id}:ttl`]) {
      const first = w.told.find((n) => n.key.startsWith(`sandbox:${what}:`));
      assert.ok(first, `${what}: told`);
      assert.deepEqual(again.filter((n) => n.key === first.key), [first], `${what}: the same key, the same words`);
    }
  });

  await t.test('(4b4) an event whose notice failed is told by a later sweep, once, while it still holds', async () => {
    const w = await readyWorld();
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    let down = true;
    const tries: string[] = [];
    const told: Array<{ key: string; text: string }> = [];
    const notifier: SandboxNotifier = {
      tell: async (_account, _session, key, text) => {
        tries.push(text);
        if (down) throw new Error('the database is away');
        told.push({ key, text });
      },
    };
    const errors: string[] = [];
    const logged: string[] = [];
    const log = { log: (message: string) => void logged.push(message), warn: () => {}, error: (message: string) => void errors.push(message) };
    const toldLate = (id: string) => logged.filter((message) => message.startsWith(`sandbox ${id}: its session was told (`));
    const sweep = new SandboxSweep(db, w.kube, w.lifecycle, w.readiness, { now: () => w.clock.now, log, notifier });
    // The lifecycle does not wait for a notice, so a failure is recorded a moment after the step.
    const untold = async (id: string) => {
      for (let i = 0; i < 200 && !w.lifecycle.untold.has(id); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(w.lifecycle.untold.has(id), 'kept to be tried again');
    };

    const first = await w.running(accountId, sessionId);
    await untold(first.id);
    w.later(MINUTE);
    await sweep.sweep();
    assert.equal(tries.length, 2, 'tried again by the sweep');
    // Extended meanwhile: the words stay those of the first try, which may have been kept.
    await w.lifecycle.extend(accountId, first.id, 30);
    down = false;
    w.later(MINUTE);
    await sweep.sweep();
    await sweep.sweep();
    assert.deepEqual(told, [{ key: `sandbox:${first.id}:running:${first.runStartedAt!.getTime()}`, text: tries[0] }], 'told once, in the same words');
    assert.deepEqual(toldLate(first.id), [`sandbox ${first.id}: its session was told (RUNNING) after an earlier try failed`], 'logged once');

    // The row could not even be read for its notice.
    const { onEvent } = w.lifecycle;
    w.lifecycle.onEvent = () => { throw new Error('the database is away'); };
    const second = await w.running(accountId, sessionId);
    w.lifecycle.onEvent = onEvent;
    await sweep.sweep();
    assert.equal(told.filter((n) => n.key.startsWith(`sandbox:${second.id}:running:`)).length, 1, 'told by the next sweep');
    assert.equal(toldLate(second.id).length, 1, 'logged, though its first try failed before the send');

    // A notice of a stop, whose first try failed. One told at its first try is not logged.
    down = true;
    w.later(10 * MINUTE);
    await sweep.sweep();
    down = false;
    w.later(MINUTE);
    await sweep.sweep();
    await sweep.sweep();
    assert.equal(toldLate(second.id).filter((message) => message.includes('(idle:')).length, 1, 'logged once');
    const prompt = await w.running(accountId, sessionId);
    for (let i = 0; i < 200 && !told.some((n) => n.key.startsWith(`sandbox:${prompt.id}:`)); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(told.some((n) => n.key.startsWith(`sandbox:${prompt.id}:running:`)));
    assert.deepEqual(toldLate(prompt.id), []);

    // Stopped before its notice could be sent: that it runs is no longer so.
    down = true;
    const stopped = await w.running(accountId, sessionId);
    await untold(stopped.id);
    await w.lifecycle.stop(accountId, stopped.id, 'AGENT');
    down = false;
    await sweep.sweep();
    assert.ok(!told.some((n) => n.key.startsWith(`sandbox:${stopped.id}:`)), 'nothing stale is told');
    assert.ok(!w.lifecycle.untold.has(stopped.id));
    assert.deepEqual(toldLate(stopped.id), []);

    // An hour of failures ends the tries.
    down = true;
    const never = await w.running(accountId, sessionId);
    await untold(never.id);
    w.supervisors.set(sandboxRunPodName(never.id), { commandsRunning: 1 });
    w.later(59 * MINUTE);
    await sweep.sweep();
    assert.ok(w.lifecycle.untold.has(never.id), 'still tried at 59 minutes');
    w.later(MINUTE);
    await sweep.sweep();
    assert.ok(!w.lifecycle.untold.has(never.id), 'given up after an hour');
    assert.ok(errors.some((message) => message.includes(never.id) && message.includes('is not told any more')));
  });

  await t.test('(4c) a preview outlives a failed turn until IDLE or TTL, and stops for each deliberate end', async () => {
    const w = await readyWorld();
    const fresh = async (preview: 'live' | 'revoked' | 'none') => {
      const accountId = await w.account();
      const sessionId = await w.session(accountId);
      const { id } = await w.running(accountId, sessionId, { ttlMinutes: 60 });
      if (preview !== 'none') await previewRoute(db, id, preview === 'revoked');
      return { id, sessionId };
    };

    for (const [how, data] of Object.entries(PREVIEW_OUTLIVES)) {
      const [live, revoked, none] = [await fresh('live'), await fresh('revoked'), await fresh('none')];
      for (const s of [live, revoked, none]) await db.session.update({ where: { id: s.sessionId }, data });
      const ended = (await w.sweepNow()).stopped;
      assert.deepEqual(new Set(ended.map((s) => `${s.id} ${s.reason}`)), new Set([`${revoked.id} SESSION_ENDED`, `${none.id} SESSION_ENDED`]), `${how}: only the two with no live preview stop`);
      w.later(14 * MINUTE);
      assert.deepEqual((await w.sweepNow()).stopped, [], `${how}: running 14 minutes on`);
      assert.equal((await w.row(live.id)).state, 'RUNNING', how);
      w.later(MINUTE);
      assert.deepEqual((await w.sweepNow()).stopped, [{ id: live.id, reason: 'IDLE' }], `${how}: stopped idle at 15 minutes`);
      await stoppedKeepingStorage(w, live.id, 'IDLE');
    }

    // Kept busy past its session's failure, it still stops at its TTL.
    const busy = await fresh('live');
    await db.session.update({ where: { id: busy.sessionId }, data: PREVIEW_OUTLIVES['a failed turn'] });
    w.supervisors.set(sandboxRunPodName(busy.id), { commandsRunning: 1 });
    w.later(59 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, []);
    w.later(MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: busy.id, reason: 'TTL' }]);
    await stoppedKeepingStorage(w, busy.id, 'TTL');

    for (const [how, data] of Object.entries(PREVIEW_ENDS_WITH)) {
      const live = await fresh('live');
      await db.session.update({ where: { id: live.sessionId }, data });
      assert.deepEqual((await w.sweepNow()).stopped, [{ id: live.id, reason: 'SESSION_ENDED' }], how);
      await stoppedKeepingStorage(w, live.id, 'SESSION_ENDED');
    }
  });

  await t.test("(4d) the owner's wake: a preview keeps its session and its URL, a sandbox with no live preview runs for none", async () => {
    const w = await sandboxWorld(db, { previews: true });
    await w.sweepNow();
    assert.equal(await w.readiness?.refusal(), null, 'ready');
    const control = new SandboxControl(db as unknown as PrismaService, { enabled: true, lifecycle: w.lifecycle } as unknown as SandboxRuntime);
    const owner = (accountId: string) => ({ accountId, runnerId: null });
    /** A stopped sandbox that ran for a session, which then ended with `ending`. */
    const asleep = async (preview: 'live' | 'revoked' | 'none', ending: Prisma.SessionUpdateInput | null) => {
      const accountId = await w.account();
      const sessionId = await w.session(accountId);
      const { id } = await w.running(accountId, sessionId, { ttlMinutes: 60 });
      if (preview !== 'none') await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId, port: 3000, command: 'npm start' });
      if (preview === 'revoked') await db.managedSandboxRoute.updateMany({ where: { sandboxId: id }, data: { revokedAt: w.clock.now } });
      await w.lifecycle.stop(accountId, id, 'OWNER');
      await w.drive(id, 'STOPPED');
      if (ending) await db.session.update({ where: { id: sessionId }, data: ending });
      w.later(MINUTE);
      await new Promise((resolve) => setImmediate(resolve));
      w.told.length = 0;
      return { accountId, sessionId, id };
    };
    const listed = async (s: { accountId: string; sessionId: string; id: string }) =>
      (await control.list(owner(s.accountId), s.accountId, s.sessionId)).find((row) => row.id === s.id);

    for (const [how, ending] of [...Object.entries(PREVIEW_OUTLIVES), ['a session still open', null] as const]) {
      const s = await asleep('live', ending);
      const before = await listed(s);
      assert.deepEqual([before?.previews?.[0].state, before?.previews?.[0].command, before?.sessionEnded], ['STOPPED', 'npm start', undefined], how);
      assert.equal((await control.wake(owner(s.accountId), s.id, {})).runsForSessionId, s.sessionId, how);
      await w.drive(s.id, 'RUNNING');
      w.later(MINUTE);
      assert.deepEqual((await w.sweepNow()).stopped, [], `${how}: the next sweep leaves it running`);
      const after = await listed(s);
      assert.deepEqual([after?.state, after?.previews?.[0].state, after?.previews?.[0].url], ['RUNNING', 'LIVE', before?.previews?.[0].url], how);
      assert.equal(w.forwarderOf(sandboxRunPodName(s.id)).service?.command.at(-1), 'npm start', `${how}: its app was started again`);
      // Ten more minutes bring the idle notice of a run an agent asked for; the owner's tells the session nothing at all.
      w.later(10 * MINUTE);
      await w.sweepNow();
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(w.told, [], `${how}: no turn is started`);
      await w.lifecycle.stop(s.accountId, s.id, 'OWNER');
      await w.drive(s.id, 'STOPPED');
    }

    // The agent's own wake afterwards runs for the agent's session, and tells it, as before.
    const again = await asleep('live', null);
    await control.wake(owner(again.accountId), again.id, {});
    await w.drive(again.id, 'RUNNING');
    await w.lifecycle.stop(again.accountId, again.id, 'OWNER');
    await w.drive(again.id, 'STOPPED');
    w.later(MINUTE);
    const agent = await w.session(again.accountId);
    assert.equal((await w.lifecycle.wake({ accountId: again.accountId, sandboxId: again.id, runsForSessionId: agent })).runsForSessionId, agent);
    await w.drive(again.id, 'RUNNING');
    for (let i = 0; i < 50 && w.told.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(w.told.map((n) => [n.sessionId, /is running/.test(n.text)]), [[agent, true]]);
    await w.lifecycle.stop(again.accountId, again.id, 'OWNER');
    await w.drive(again.id, 'STOPPED');

    // A session deliberately ended would stop it again: the list says so, and the wake is refused with nothing changed.
    for (const [how, ending] of Object.entries(PREVIEW_ENDS_WITH)) {
      const s = await asleep('live', ending);
      assert.equal((await listed(s))?.sessionEnded, true, how);
      await refused(control.wake(owner(s.accountId), s.id, {}), 409, 'SANDBOX_SESSION_ENDED', /Reopen that session by sending it a message/);
      const row = await w.row(s.id);
      assert.deepEqual([row.state, row.stopReason, row.runsForSessionId, row.reservedPods], ['STOPPED', 'OWNER', s.sessionId, 0], how);
    }

    // Before the next sweep stops it, the list already says so: its preview is stopped, with no reason to try again.
    for (const [how, ending] of Object.entries(PREVIEW_ENDS_WITH)) {
      const accountId = await w.account();
      const sessionId = await w.session(accountId);
      const { id } = await w.running(accountId, sessionId);
      await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId, port: 3000, command: 'npm start', cwd: '/mnt/worktree' });
      await db.session.update({ where: { id: sessionId }, data: ending });
      const row = await listed({ accountId, sessionId, id });
      const preview = row?.previews?.[0];
      assert.deepEqual([row?.state, row?.sessionEnded, preview?.state, preview?.filesReason, preview?.failure], ['RUNNING', true, 'STOPPED', undefined, null], how);
      await w.sweepNow();
      await w.drive(id, 'STOPPED');
    }

    // No preview, or only one an administrator revoked: the owner's wake runs for no session, whatever its session did.
    for (const preview of ['none', 'revoked'] as const) {
      for (const [how, ending] of [['open', null], ['failed', PREVIEW_OUTLIVES['a failed turn']], ['completed', PREVIEW_ENDS_WITH['filed in Completed']]] as const) {
        const s = await asleep(preview, ending);
        assert.equal((await listed(s))?.sessionEnded, undefined);
        assert.equal((await control.wake(owner(s.accountId), s.id, {})).runsForSessionId, null, `${preview}, ${how}`);
        await w.drive(s.id, 'RUNNING');
        w.later(MINUTE);
        assert.deepEqual((await w.sweepNow()).stopped, [], `${preview}, ${how}`);
        assert.equal(await listed(s), undefined, `${preview}, ${how}`);
        if (preview === 'revoked') assert.equal((await w.lifecycle.previews.viewsOf([await w.row(s.id)])).get(s.id)![0].state, 'REVOKED', 'the revoke holds');
        assert.deepEqual([...w.forwarderOf(sandboxRunPodName(s.id)).ports], [], 'nothing is open');
        await w.lifecycle.stop(s.accountId, s.id, 'OWNER');
        await w.drive(s.id, 'STOPPED');
      }
    }

    // In a team the kept session is one member's, and the run is counted to the member who asked for the wake.
    const [teamId, theirs, waker] = [randomUUID(), await w.account(), await w.account()];
    await db.account.create({
      data: { id: teamId, kind: 'TEAM', plan: 'TEAM', name: 'Team', slug: teamId, members: { create: [theirs, waker].map((userId) => ({ userId, role: 'MEMBER' as const })) } },
    });
    const sessionId = await parkedSandboxSession(db, teamId, undefined, theirs);
    await db.session.update({ where: { id: sessionId }, data: { requestedById: theirs, responsibleId: theirs } });
    const { id } = await w.running(teamId, sessionId);
    await previewRoute(db, id);
    const wakes: Array<[string, () => Promise<unknown>, string]> = [
      ['by another member', () => control.wake({ ...owner(teamId), actorId: waker }, id, {}), waker],
      ['naming nobody, it stays with whom the last run was counted to', () => w.lifecycle.wake({ accountId: teamId, sandboxId: id, runsForSessionId: null }), waker],
    ];
    for (const [how, wake, person] of wakes) {
      await w.lifecycle.stop(teamId, id, 'OWNER');
      await w.drive(id, 'STOPPED');
      w.later(MINUTE);
      await wake();
      await w.drive(id, 'RUNNING');
      const run = await db.managedSandboxRun.findFirstOrThrow({ where: { sandboxId: id }, orderBy: { startedAt: 'desc' } });
      assert.deepEqual([(await w.row(id)).runsForSessionId, run.actorId], [sessionId, person], how);
    }
  });

  await t.test('(5) the session is told when its sandbox runs, fails or runs out of memory', async () => {
    const w = await readyWorld();
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const sandbox = await w.running(accountId, sessionId, { cpuMillis: 500 });
    await new Promise((resolve) => setImmediate(resolve));
    const runningNotice = w.told.find((n) => n.key === `sandbox:${sandbox.id}:running:${sandbox.runStartedAt!.getTime()}`);
    assert.ok(runningNotice);
    assert.equal(runningNotice.sessionId, sessionId);
    assert.match(runningNotice.text, new RegExp(`Sandbox ${uuidToBase62(sandbox.id)} is running, postgres:17 \\(sha256:d{64}\\), until `));

    w.cluster.stopPod(sandboxRunPodName(sandbox.id), 137, 'OOMKilled');
    await w.lifecycle.advance(sandbox.id);
    await new Promise((resolve) => setImmediate(resolve));
    const oom = w.told.find((n) => n.key.startsWith(`sandbox:${sandbox.id}:oom:`));
    assert.equal(oom?.text, `Sandbox ${uuidToBase62(sandbox.id)} ran out of memory at 2 GiB and stopped; its files are kept. Wake it with more cpu (sandbox_wake cpu): memory follows CPU at 4 GiB per core.`);

    // A create that fails at its deadline: the session is told why.
    const stalled = await w.lifecycle.create({ accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null, imageRef: 'postgres:17' });
    await w.drive(stalled.id, 'UNPACKING');
    w.later(30 * MINUTE);
    await w.lifecycle.advance(stalled.id);
    await new Promise((resolve) => setImmediate(resolve));
    const failed = w.told.find((n) => n.key.startsWith(`sandbox:${stalled.id}:failed:`));
    assert.match(failed?.text ?? '', new RegExp(`^Sandbox ${uuidToBase62(stalled.id)} failed: UNPACKING did not finish within its deadline`));

    // A notice names the sandbox as the tools, sandbox_list and the CLI do: by its public id, never its UUID.
    assert.ok(w.told.length >= 3);
    for (const notice of w.told) assert.doesNotMatch(notice.text, UUID_RE, notice.text);
  });

  await t.test('(6) orphans: a Pod no row knows is deleted after 10 minutes; a PVC no row holds is reported and kept', async () => {
    const w = await readyWorld();
    const accountId = await w.account();
    const stopped = await w.running(accountId, null);
    await w.lifecycle.stop(accountId, stopped.id, 'AGENT');
    await w.drive(stopped.id, 'STOPPED');
    const live = await w.running(accountId, null);
    w.supervisors.set(sandboxRunPodName(live.id), { commandsRunning: 1 });

    // Objects made by hand, past the webhook (as on a cluster where it was off): labelled as this deployment's sandboxes.
    const admission = w.cluster.admission;
    w.cluster.admission = undefined;
    const labels = (deployment: string, id: string) => ({ 'app.kubernetes.io/name': 'orbit-sandbox', [SANDBOX_DEPLOYMENT_LABEL]: deployment, 'orbit.dev/sandbox': id, 'orbit.dev/sandbox-pod': 'run' });
    const handPod = (name: string, deployment: string, id: string): Pod => ({
      apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace: w.sandbox.context.namespace, labels: labels(deployment, id) }, spec: { containers: [{ name: 'x', image: 'busybox' }] },
    });
    const nobody = randomUUID();
    await w.cluster.submitPod(handPod(sandboxRunPodName(nobody), w.profile.environmentId, nobody), { username: 'operator' });
    await w.cluster.submitPod(handPod(sandboxRunPodName(stopped.id), w.profile.environmentId, stopped.id), { username: 'operator' });
    await w.cluster.submitPod(handPod('sandbox-hand-made', w.profile.environmentId, nobody), { username: 'operator' });
    const elsewhere = randomUUID();
    await w.cluster.submitPod(handPod(sandboxRunPodName(elsewhere), 'another-deployment', elsewhere), { username: 'operator' });
    const handClaim = (name: string, deployment: string): PersistentVolumeClaim => ({
      apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { name, namespace: w.sandbox.context.namespace, labels: { 'app.kubernetes.io/name': 'orbit-sandbox', [SANDBOX_DEPLOYMENT_LABEL]: deployment, 'orbit.dev/sandbox': nobody } },
      spec: { accessModes: ['ReadWriteOnce'], storageClassName: 'sandbox-data-xfs', resources: { requests: { storage: '1Gi' } } },
    });
    await w.kube.persistentVolumeClaims.create(handClaim(`sandbox-${nobody}`, w.profile.environmentId));
    await w.kube.persistentVolumeClaims.create(handClaim(`sandbox-${elsewhere}`, 'another-deployment'));
    w.cluster.admission = admission;
    const orphans = [sandboxRunPodName(nobody), sandboxRunPodName(stopped.id), 'sandbox-hand-made'];

    const first = await w.sweepNow();
    assert.deepEqual(first.orphanPodsDeleted, [], 'not at first sight');
    assert.deepEqual(first.orphanPvcsReported, [`sandbox-${nobody}`]);
    w.later(9 * MINUTE + 59_000);
    assert.deepEqual((await w.sweepNow()).orphanPodsDeleted, [], 'not within the grace');
    w.later(1_000);
    assert.deepEqual((await w.sweepNow()).orphanPodsDeleted.sort(), [...orphans].sort(), 'after 10 minutes');
    for (const name of orphans) assert.equal(w.cluster.object('pods', name), undefined, `${name} is gone`);
    assert.ok(w.cluster.object('pods', sandboxRunPodName(elsewhere)), "another deployment's Pod is not this sweep's");
    assert.ok(w.runPodOf(live.id), "a running sandbox's own Pod is known");
    assert.ok(w.cluster.object('persistentvolumeclaims', `sandbox-${stopped.id}`), "the stopped sandbox's volume is untouched");

    // The PVC: reported once, with its labels and age, and never deleted; 31 days on, purges and all, still there.
    w.later(31 * DAY);
    await w.lifecycle.purgeExpired();
    await w.sweepNow();
    await w.sweepNow();
    assert.ok(w.cluster.object('persistentvolumeclaims', `sandbox-${nobody}`), 'the orphan PVC is never deleted');
    assert.ok(w.cluster.object('persistentvolumeclaims', `sandbox-${elsewhere}`), "another deployment's PVC is not this sweep's");
    assert.equal(w.cluster.calls.filter((c) => c.op === 'delete' && c.kind === 'persistentvolumeclaims' && c.name === `sandbox-${nobody}`).length, 0);
    const reports = w.logs.filter((l) => l.message.includes(`PVC sandbox-${nobody} carries this deployment's label but no sandbox holds it`));
    assert.equal(reports.length, 1, 'reported once');
    assert.match(reports[0].message, new RegExp(`labels app\\.kubernetes\\.io/name=orbit-sandbox, orbit\\.dev/deployment=${w.profile.environmentId}, orbit\\.dev/sandbox=${nobody}; \\d+ minutes old\\)\\. It is left in place`));
    assert.equal((await w.row(stopped.id)).state, 'PURGED', 'the stopped sandbox was purged on its date, its own volume with it');
  });

  await t.test('(7) the switch off: nothing starts, everything running stops, and the purge goes on', async () => {
    const on = await readyWorld();
    const accountId = await on.account();
    const sessionId = await on.session(accountId);
    const running = await on.running(accountId, sessionId);
    const stopped = await on.running(accountId, sessionId);
    await on.lifecycle.stop(accountId, stopped.id, 'AGENT');
    await on.drive(stopped.id, 'STOPPED');
    const starting = await on.lifecycle.create({ accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null, imageRef: 'postgres:17' });
    await on.drive(starting.id, 'UNPACKING');

    const off = await sandboxWorld(db, { sameDeploymentAs: on, enabled: false });
    const callsBefore = on.cluster.calls.length;
    const canariesBefore = on.canary.pods.length;
    await refused(off.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null }), 404, SANDBOXES_OFF, /This Orbit server has no sandboxes\./);
    await refused(off.lifecycle.wake({ accountId, sandboxId: stopped.id, runsForSessionId: sessionId }), 404, SANDBOXES_OFF);
    const report = await off.sweepNow();
    assert.deepEqual(report.stopped.map((s) => s.id).sort(), [running.id, starting.id].sort());
    assert.ok(report.stopped.every((s) => s.reason === 'SWITCHED_OFF'));
    assert.equal(on.cluster.calls.slice(callsBefore).filter((c) => c.op === 'getClusterClass').length, 0, 'no readiness read while off');
    assert.equal(on.canary.pods.length, canariesBefore, 'no canary while off');
    await stoppedKeepingStorage(off, running.id, 'SWITCHED_OFF');
    const cancelled = await off.drive(starting.id, 'CANCELLED');
    assert.deepEqual([cancelled.stopReason, cancelled.failure], ['SWITCHED_OFF', null]);
    for (let i = 0; i < 3; i += 1) await off.lifecycle.advance(starting.id);
    assert.equal(off.cluster.object('persistentvolumeclaims', `sandbox-${starting.id}`), undefined, 'one that never ran keeps no volume');
    off.later(SANDBOX_KEEP_DAYS * DAY + MINUTE);
    assert.ok((await off.lifecycle.purgeExpired()).includes(stopped.id), 'purged on its date with the switch off');
  });

  await t.test('(8) runner sleep: SANDBOX holds a managed runner awake only while it runs for one of its sessions', async () => {
    const insertSandbox = async (accountId: string, runsForSessionId: string | null, state: 'RUNNING' | 'STOPPED') => {
      const id = randomUUID();
      const holds = state === 'RUNNING' ? 1 : 0;
      await db.managedSandbox.create({
        data: {
          id, accountId, runsForSessionId, deploymentId: 'sleep-spec', imageRef: 'postgres:17', pvcName: `sandbox-${id}`, cpu: 1000, memoryMiB: 4096, diskGiB: 10,
          state, reservedCpu: 1000 * holds, reservedMemoryMiB: 4096 * holds, reservedEphemeralMiB: 1024 * holds, reservedPods: holds, reservedAttachments: holds, reservedDiskGiB: 10,
        },
      });
      return id;
    };
    const parkedSession = (ownerId: string, runnerId: string) => parkedSandboxSession(db, ownerId, runnerId);
    const w = managedRunnerWorld(db);

    // Running for one of its sessions: awake.
    const busy = await w.readyRunner('sbx-running');
    const busySession = await parkedSession(busy.ownerId, busy.mapping.runnerId);
    const runningId = await insertSandbox(busy.ownerId, busySession, 'RUNNING');
    assert.deepEqual(await managedRunnerWork(w.prisma, busy.mapping.runnerId), ['SANDBOX']);
    w.advance(w.profile.lifecycle.idleSeconds * 1000 + 1_000);
    await w.heartbeat(busy.mapping.runnerId, { idleSeconds: w.profile.lifecycle.idleSeconds + 1 });
    assert.equal(await w.primary.reconcile(busy.mapping.id), 'READY', 'a sandbox running for its session keeps it awake');
    // Stopped: it sleeps.
    await db.managedSandbox.update({ where: { id: runningId }, data: { state: 'STOPPED', reservedCpu: 0, reservedMemoryMiB: 0, reservedEphemeralMiB: 0, reservedPods: 0, reservedAttachments: 0 } });
    assert.deepEqual(await managedRunnerWork(w.prisma, busy.mapping.runnerId), []);
    assert.equal((await w.putToSleep(busy.ownerId)).managementState, 'SLEEPING', 'a stopped sandbox holds nothing awake');

    // Running for a registered machine's session of the same account: the managed runner sleeps.
    const machine = await w.readyRunner('sbx-machine');
    await insertSandbox(machine.ownerId, await parkedSandboxSession(db, machine.ownerId), 'RUNNING');
    assert.deepEqual(await managedRunnerWork(w.prisma, machine.mapping.runnerId), []);
    assert.equal((await w.putToSleep(machine.ownerId)).managementState, 'SLEEPING', "a registered machine's sandbox holds no managed runner");

    // Running for the owner, with no session (S17): it sleeps.
    const owner = await w.readyRunner('sbx-owner');
    await parkedSession(owner.ownerId, owner.mapping.runnerId);
    await insertSandbox(owner.ownerId, null, 'RUNNING');
    assert.deepEqual(await managedRunnerWork(w.prisma, owner.mapping.runnerId), []);
    assert.equal((await w.putToSleep(owner.ownerId)).managementState, 'SLEEPING', "the owner's sandbox holds no managed runner");

    // Never waking work: a sleeping runner with a sandbox running for its session is not woken for it.
    await insertSandbox(busy.ownerId, busySession, 'RUNNING');
    assert.deepEqual(await managedRunnerWork(w.prisma, busy.mapping.runnerId), ['SANDBOX']);
    assert.deepEqual(await managedRunnerWaitingWork(w.prisma, busy.mapping.runnerId), [], 'not WAKING_WORK');
    assert.ok(!(await sleepingRunnersWithDemand(w.prisma, 1000)).includes(busy.mapping.runnerId), 'the sweep does not wake it');
  });
});
