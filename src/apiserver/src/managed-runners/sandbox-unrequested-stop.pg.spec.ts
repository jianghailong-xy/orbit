/**
 * A stop no one asked for, told to the owning session and readable after it (sandbox-lifecycle.ts `watch`,
 * sandbox-sweep.ts `stoppedNotice`, sandbox-runner-page.ts `recentlyEndedWhere`), for each kind, over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty and a fake sandbox namespace whose API server sends
 * every Pod through the real sandbox admission:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-unrequested-stop.pg.spec.ts
 *
 *   (1) Linux: a run Pod that ended under it is LOST with what the Pod said stored as its failure, and a re-probe
 *       breach is NETWORK_UNCONFINED with the targets reached; each is told to the session (the sandbox, the reason,
 *       the failure, what next), and sandbox_list shows it STOPPED with both;
 *   (2) Android: LOST and NETWORK_UNCONFINED told the same way; the device is PURGED, and sandbox_list still shows it
 *       with its reason and failure for a day after the stop, never after, and never a deleted one;
 *   (3) Windows: the watchdog's DISK_FULL is LOST, told with the 15 GiB scratch size and that a fresh sandbox starts
 *       empty; a breach is NETWORK_UNCONFINED; both readable on sandbox_list after the PURGE;
 *   and an OUT_OF_MEMORY stop still has its own notice, not this one.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { ManagedSandbox, ManagedSandboxKind, ManagedSandboxState, PrismaClient } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { testAndroidProfile } from '../test-support/android-sandbox-profile.fixture';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { asTheApiServerSendsIt, parkedSandboxSession, sandboxWorld } from '../test-support/sandbox-world';
import { testWindowsProfile } from '../test-support/windows-sandbox-profile.fixture';
import type { Pod } from './kube-client';
import { reviewSandboxPodAdmission } from './managed-runner-admission.controller';
import { sandboxRunPodName } from './managed-sandbox-pods';
import { SandboxControl } from './sandbox-control';
import { SandboxLifecycle } from './sandbox-lifecycle';
import { SandboxSweep, type SandboxNotifier } from './sandbox-sweep';
import type { SandboxRuntime } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type Told = Array<{ sessionId: string; key: string; text: string }>;

/** The notice the session was told of the sandbox's stop, once the lifecycle's event has been handed on. */
async function stopNotice(told: Told, id: string): Promise<Told[number]> {
  for (let i = 0; i < 50; i += 1) {
    const found = told.find((n) => n.key.startsWith(`sandbox:${id}:stopped:`));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`no stop notice for ${id}: ${JSON.stringify(told)}`);
}

/** sandbox_list's row for `id` as the agent reads it (GET /runner/sandboxes/page), or undefined when it is not listed. */
async function listed(control: SandboxControl, accountId: string, id: string) {
  const page = await control.listPage({ accountId, runnerId: null }, accountId, {});
  return page.items.find((item) => item.id === id);
}

function controlOver(db: PrismaClient, lifecycle: SandboxLifecycle, sweep: SandboxSweep): SandboxControl {
  return new SandboxControl(db as unknown as PrismaService, { enabled: true, lifecycle, readiness: null, sweep, worker: null } as unknown as SandboxRuntime);
}

test('a stop no one asked for is told to the owning session and readable after it', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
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

  /** Android and Windows: their supervisors ready, a re-probe's breaches played per run Pod, the clock an hour back. */
  const ephemeral = async () => {
    const profile = testManagedRunnerProfile({ clusterKey: `unrequested-stop-${randomUUID()}`, sandbox: true });
    profile.environmentId = `stop-${randomUUID().slice(0, 8)}`;
    const sandbox = profile.sandbox!;
    sandbox.windows = testWindowsProfile();
    sandbox.android = testAndroidProfile();
    const cluster = new FakeKubeCluster(sandbox.context.namespace);
    cluster.admission = async (request) => {
      const decision = await reviewSandboxPodAdmission(db as unknown as PrismaService, profile, { enabled: true }, asTheApiServerSendsIt(request));
      return decision.allowed ? { allowed: true } : { allowed: false, message: `${decision.code}: ${decision.message}` };
    };
    const breaches = new Map<string, string[]>();
    cluster.onExec = (exec) => {
      assert.deepEqual(exec.command.slice(1), ['ctl', 'status']);
      const reached = breaches.get(exec.pod) ?? [];
      exec.stdout(JSON.stringify({ ready: true, breaches: reached.map((target) => ({ target })), commandsRunning: 1, attached: 1 }));
      exec.exit(0);
    };
    const clock = { now: new Date(Date.now() - HOUR) };
    const kube = cluster.sandboxClient({ username: sandbox.context.username });
    const lifecycle = new SandboxLifecycle(db, kube, profile, { resolve: async () => assert.fail('no registry call') }, {
      now: () => clock.now, log: quiet,
      readiness: { refusal: async () => null, androidRefusal: async () => null, windowsRefusal: async () => null, windowsCanaryPending: () => false, windowsWaitingForRoom: () => false },
    });
    const told: Told = [];
    const notifier: SandboxNotifier = { tell: async (_accountId, sessionId, key, text) => void told.push({ sessionId, key, text }) };
    const sweep = new SandboxSweep(db, kube, lifecycle, null, { now: () => clock.now, log: quiet, notifier });
    const control = controlOver(db, lifecycle, sweep);
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
    const drive = async (id: string, state: ManagedSandboxState): Promise<ManagedSandbox> => {
      for (let i = 0; i < 8 && (await row(id)).state !== state; i += 1) await lifecycle.advance(id);
      const last = await row(id);
      assert.equal(last.state, state, `sandbox ${id} did not reach ${state}: ${last.state} ${last.failure ?? ''}`);
      return last;
    };
    /** A RUNNING sandbox of `kind`, for a session of a fresh account (an account holds two of these at most). */
    const ready = async (kind: ManagedSandboxKind) => {
      const accountId = (await db.user.create({ data: { email: `unrequested-stop-${randomUUID()}@example.invalid`, name: 'unrequested-stop' } })).id;
      const sessionId = await parkedSandboxSession(db, accountId);
      const made = await lifecycle.create({ kind, accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null, purpose: `Run the ${kind} tests` });
      return { accountId, sessionId, sandbox: await drive(made.id, 'RUNNING') };
    };
    /** The run Pod ends: the kubelet's report and the supervisor's termination message. */
    const end = (id: string, exitCode: number, kubelet: string, message?: string) => {
      const name = sandboxRunPodName(id);
      cluster.stopPod(name, exitCode, kubelet);
      if (message) cluster.mutate<Pod>('pods', name, (pod) => { pod.status!.containerStatuses![0].state!.terminated!.message = message; });
    };
    return { lifecycle, sweep, control, told, breaches, clock, row, drive, ready, end };
  };

  await t.test('(1) Linux: LOST with what its Pod said, and NETWORK_UNCONFINED, told and listed STOPPED with the reason', async () => {
    const w = await sandboxWorld(db);
    await w.sweepNow();
    const control = controlOver(db, w.lifecycle, w.sweep);
    const accountId = await w.account();
    const sessionId = await w.session(accountId);

    const lost = await w.running(accountId, sessionId);
    w.cluster.stopPod(sandboxRunPodName(lost.id), 1, 'Error');
    w.cluster.mutate<Pod>('pods', sandboxRunPodName(lost.id), (pod) => { pod.status!.containerStatuses![0].state!.terminated!.message = 'The supervisor lost its sentry.'; });
    await w.lifecycle.advance(lost.id);
    const stopped = await w.drive(lost.id, 'STOPPED');
    assert.equal(stopped.stopReason, 'LOST');
    assert.match(stopped.failure ?? '', /^The sandbox supervisor ended \(exit 1, Error\): The supervisor lost its sentry\.$/, 'the failure sentence is stored for Linux LOST');
    const notice = await stopNotice(w.told, lost.id);
    assert.equal(notice.sessionId, sessionId);
    assert.equal(notice.text, `Sandbox ${uuidToBase62(lost.id)} stopped unexpectedly (LOST). The sandbox supervisor ended (exit 1, Error): The supervisor lost its sentry. Its files are kept. sandbox_wake starts it again.`);
    const row = await listed(control, accountId, lost.id);
    assert.deepEqual([row?.state, row?.stopReason, row?.failure], ['STOPPED', 'LOST', stopped.failure]);

    // Its run Pod gone with nothing said: LOST, and the failure says so.
    const gone = await w.running(accountId, sessionId);
    w.cluster.remove('pods', sandboxRunPodName(gone.id));
    await w.lifecycle.advance(gone.id);
    assert.equal((await w.row(gone.id)).failure, 'Its run Pod is gone: it was deleted, or its node was lost.');
    assert.match((await stopNotice(w.told, gone.id)).text, /stopped unexpectedly \(LOST\)\. Its run Pod is gone: it was deleted, or its node was lost\. Its files are kept\./);

    // OUT_OF_MEMORY keeps its own words, and is not told twice. (Before the breach: a breach refuses new creates.)
    const oom = await w.running(accountId, sessionId);
    w.cluster.stopPod(sandboxRunPodName(oom.id), 137, 'OOMKilled');
    await w.lifecycle.advance(oom.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(w.told.some((n) => n.key.startsWith(`sandbox:${oom.id}:oom:`)));
    assert.ok(!w.told.some((n) => n.key.startsWith(`sandbox:${oom.id}:stopped:`)));

    const breached = await w.running(accountId, sessionId);
    w.supervisors.set(sandboxRunPodName(breached.id), { breaches: [{ target: '10.0.0.1:6443', at: w.clock.now.toISOString() }] });
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: breached.id, reason: 'NETWORK_UNCONFINED' }]);
    const unconfined = await w.drive(breached.id, 'STOPPED');
    assert.equal(unconfined.failure, 'Its supervisor reached 10.0.0.1:6443 at a re-probe; the sandbox network must block these addresses.');
    assert.equal((await stopNotice(w.told, breached.id)).text, `Sandbox ${uuidToBase62(breached.id)} stopped unexpectedly (NETWORK_UNCONFINED). Its supervisor reached 10.0.0.1:6443 at a re-probe; the sandbox network must block these addresses. Its files are kept. Orbit stopped it because its network was not confined, and refuses new sandboxes and wakes until its network check passes again; try again later.`);
    const listedBreach = await listed(control, accountId, breached.id);
    assert.deepEqual([listedBreach?.stopReason, listedBreach?.failure], ['NETWORK_UNCONFINED', unconfined.failure]);
  });

  await t.test('(2) Android: LOST and NETWORK_UNCONFINED told, and the PURGED device listed with its reason for a day', async () => {
    const w = await ephemeral();
    const { accountId, sessionId, sandbox } = await w.ready('ANDROID');
    w.end(sandbox.id, 1, 'Error', 'The emulator exited.');
    await w.lifecycle.advance(sandbox.id);
    const purged = await w.drive(sandbox.id, 'PURGED');
    assert.deepEqual([purged.stopReason, purged.failure], ['LOST', 'Android supervisor ended (exit 1, Error): The emulator exited.']);
    const notice = await stopNotice(w.told, sandbox.id);
    assert.equal(notice.sessionId, sessionId);
    assert.equal(notice.text, `Android sandbox ${uuidToBase62(sandbox.id)} stopped unexpectedly (LOST). Android supervisor ended (exit 1, Error): The emulator exited. It was discarded with everything on it. Create a new one to continue; it starts from a clean image.`);
    const row = await listed(w.control, accountId, sandbox.id);
    assert.deepEqual([row?.state, row?.stopReason, row?.failure], ['PURGED', 'LOST', purged.failure], 'a just-ended device is listed with its reason');
    assert.equal(row?.purgedAt, purged.purgedAt?.toISOString());
    // A day after its stop it is no longer listed.
    await db.managedSandbox.update({ where: { id: sandbox.id }, data: { stoppedAt: new Date(Date.now() - 25 * HOUR) } });
    assert.equal(await listed(w.control, accountId, sandbox.id), undefined, 'not listed a day on');

    // A re-probe breach: NETWORK_UNCONFINED, the targets in the notice and on the list.
    const second = await w.ready('ANDROID');
    w.breaches.set(sandboxRunPodName(second.sandbox.id), ['10.0.2.2:445']);
    await w.sweep.sweep();
    const breached = await w.drive(second.sandbox.id, 'PURGED');
    assert.equal(breached.stopReason, 'NETWORK_UNCONFINED');
    assert.match((await stopNotice(w.told, second.sandbox.id)).text, new RegExp(`^Android sandbox ${uuidToBase62(second.sandbox.id)} stopped unexpectedly \\(NETWORK_UNCONFINED\\)\\. Its supervisor reached 10\\.0\\.2\\.2:445 at a re-probe;`));
    const listedBreach = await listed(w.control, second.accountId, second.sandbox.id);
    assert.deepEqual([listedBreach?.state, listedBreach?.stopReason, listedBreach?.failure], ['PURGED', 'NETWORK_UNCONFINED', breached.failure]);

    // A deleted device is not one that ended unasked: it is never listed.
    const third = await w.ready('ANDROID');
    await w.lifecycle.delete(third.accountId, third.sandbox.id, 'AGENT');
    await w.drive(third.sandbox.id, 'PURGED');
    assert.equal(await listed(w.control, third.accountId, third.sandbox.id), undefined);
    assert.ok(!w.told.some((n) => n.key.startsWith(`sandbox:${third.sandbox.id}:stopped:`)), 'a stop the agent asked for is not told');
  });

  await t.test('(3) Windows: DISK_FULL told with the scratch size, a breach told, both listed after the purge', async () => {
    const w = await ephemeral();
    const { accountId, sessionId, sandbox } = await w.ready('WINDOWS');
    w.end(sandbox.id, 1, 'Error', JSON.stringify({ reason: 'DISK_FULL', message: "The machine's disk reached 14.0 GiB of its 15 GiB scratch volume." }));
    await w.lifecycle.advance(sandbox.id);
    const purged = await w.drive(sandbox.id, 'PURGED');
    const failure = "The Windows supervisor ended: DISK_FULL: The machine's disk reached 14.0 GiB of its 15 GiB scratch volume.";
    assert.deepEqual([purged.stopReason, purged.failure], ['LOST', failure]);
    const notice = await stopNotice(w.told, sandbox.id);
    assert.equal(notice.sessionId, sessionId);
    assert.equal(notice.text, `Windows sandbox ${uuidToBase62(sandbox.id)} stopped unexpectedly (LOST). ${failure} It was discarded with everything on it. It stopped because it filled its 15 GiB scratch volume. A fresh sandbox starts with that volume empty: create one, and keep what a run writes well under that size.`);
    const row = await listed(w.control, accountId, sandbox.id);
    assert.deepEqual([row?.state, row?.stopReason, row?.failure], ['PURGED', 'LOST', failure]);

    const second = await w.ready('WINDOWS');
    w.end(second.sandbox.id, 1, 'Error', JSON.stringify({ reason: 'NETWORK_UNCONFINED', message: 'The guest reached a private target: 10.0.2.2:445.' }));
    await w.lifecycle.advance(second.sandbox.id);
    const breached = await w.drive(second.sandbox.id, 'PURGED');
    assert.equal(breached.stopReason, 'NETWORK_UNCONFINED');
    assert.equal((await stopNotice(w.told, second.sandbox.id)).text, `Windows sandbox ${uuidToBase62(second.sandbox.id)} stopped unexpectedly (NETWORK_UNCONFINED). The Windows supervisor ended: NETWORK_UNCONFINED: The guest reached a private target: 10.0.2.2:445. It was discarded with everything on it. Orbit stopped it because its network was not confined, and refuses new sandboxes and wakes until its network check passes again; try again later.`);
    const listedBreach = await listed(w.control, second.accountId, second.sandbox.id);
    assert.deepEqual([listedBreach?.stopReason, listedBreach?.failure], ['NETWORK_UNCONFINED', breached.failure]);
  });
});
