/**
 * A listed live-edit preview in the first three minutes of a wait wakes a sleeping Orbit Cloud runner
 * (managed-runner-work.ts `PREVIEW_MOUNT`, sandbox-lifecycle.ts `previewMountChanged`; the owner's ruling
 * 35NNj32BKxqPOO2ZU6FhB), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty and the fake
 * Kubernetes clusters of `managed-runner-world.ts` and `sandbox-world.ts`:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-preview-mount.pg.spec.ts
 *
 *   1. Wakes a sleeping managed runner: both directly when Start again or Try again begins a wait, and through the
 *      demand sweep (`sleepingRunnersWithDemand`) when the direct hook was missed; also calls off an unaccepted drain;
 *      and survives a failed session turn.
 *   2. Counts the three minutes from the later of the wait's start and when the sandbox runs: a wake that took longer
 *      than three minutes before running still wakes the runner once it runs, and stops waking it three minutes after
 *      that run started.
 *   3. Does not wake a sleeping managed runner for: a sandbox waiting for room (QUEUED), an overdue wait, a refused
 *      wait, a connected mount, a public preview, a revoked preview, a deliberately ended session (ended, completed,
 *      trashed, task done, task cancelled), a runner without `preview-mount/v1`, an app that names no `/mnt/worktree`,
 *      or an account with sandboxes or previews turned off.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  MANAGED_RUNNER_INSTANCE_CAPABILITY,
  MANAGED_RUNNER_SLEEP_CAPABILITY,
  PREVIEW_MOUNT_V1,
  PREVIEW_MOUNT_WAIT_MS,
} from '@orbit/shared';
import type { ManagedRunner, Prisma, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { IDLE, managedRunnerWorld, type ManagedRunnerWorld } from '../test-support/managed-runner-world';
import { PREVIEW_ENDS_WITH, PREVIEW_OUTLIVES, sandboxWorld } from '../test-support/sandbox-world';
import { ManagedRunnerDemandService } from './managed-runner-demand';
import { managedRunnerHeartbeat } from './managed-runner-sleep';
import { managedRunnerWaitingWork, managedRunnerWork, sleepingRunnersWithDemand } from './managed-runner-work';

const URL_ = process.env.COORDINATOR_PG_URL;
const ON = { enabled: true, problem: null } as const;

test('a waiting live-edit preview wakes a sleeping managed runner, and non-qualifying or expired waits do not', {
  skip: !URL_,
  concurrency: 1,
  timeout: 600_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  process.env.DATABASE_URL ??= url;
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  /** One owner with a Cloud runner declaring `preview-mount/v1` and a sandbox world sharing the same clock. */
  async function fixture(opts: { hook?: boolean } = {}) {
    const rw = managedRunnerWorld(db);
    const sw = await sandboxWorld(db, { previews: true });
    // Keep both worlds on the same clock so 3-minute advances apply identically to sandbox rows and runner demand sweeps.
    sw.clock.now = rw.now();
    const advance = (ms: number) => {
      rw.advance(ms);
      sw.clock.now = rw.now();
    };
    await sw.sweepNow();
    const demand = new ManagedRunnerDemandService(prisma, ON, rw.runtime);
    if (opts.hook !== false) {
      sw.lifecycle.onPreviewMountDemand = (runnerId) => {
        void demand.requested(runnerId, 'preview');
      };
    }
    const { ownerId, mapping } = await rw.readyRunner(`preview-wake-${randomUUID().slice(0, 6)}`);
    const capableBeat = async () => {
      await rw.heartbeat(mapping.runnerId);
      const r = await db.runner.findUniqueOrThrow({ where: { id: mapping.runnerId }, select: { capabilities: true } });
      await db.runner.update({
        where: { id: mapping.runnerId },
        data: { capabilities: [...new Set([...r.capabilities, PREVIEW_MOUNT_V1])] },
      });
    };
    await capableBeat();

    const sessionId = await sw.session(ownerId, mapping.runnerId);
    const sandbox = await sw.running(ownerId, sessionId);
    const route = await db.managedSandboxRoute.create({
      data: {
        sandboxId: sandbox.id,
        port: 5173,
        host: `${randomUUID()}.preview.invalid`,
        startCommand: 'npx vite --host 127.0.0.1 --port 5173',
        startCwd: '/mnt/worktree/app',
        peerPublicKey: 'a'.repeat(64),
        peerRunStartedAt: sandbox.runStartedAt,
      },
    });
    await db.managedSandbox.update({
      where: { id: sandbox.id },
      data: { keptMountSessionId: sessionId, keptMountId: 'm-initial', keptMountState: 'CONNECTED' },
    });

    const sleepRunner = async (): Promise<ManagedRunner> => {
      // Stop the sandbox first so `SANDBOX` does not hold the runner awake while putting it to sleep.
      const current = await sw.row(sandbox.id);
      if (current.state !== 'STOPPED') {
        await sw.lifecycle.stop(ownerId, sandbox.id, 'OWNER');
        await sw.drive(sandbox.id, 'STOPPED');
      }
      await capableBeat();
      rw.clock.ms = Math.max(rw.clock.ms, Date.now());
      sw.clock.now = rw.now();
      const asleep = await rw.putToSleep(ownerId);
      sw.clock.now = rw.now();
      await db.runner.update({
        where: { id: mapping.runnerId },
        data: { capabilities: [MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_SLEEP_CAPABILITY, PREVIEW_MOUNT_V1] },
      });
      return asleep;
    };

    return { rw, sw, advance, ownerId, mapping, sessionId, sandboxId: sandbox.id, routeId: route.id, sleepRunner, capableBeat };
  }

  async function staysAsleep(rw: ManagedRunnerWorld, ownerId: string, runnerId: string, why: string) {
    assert.deepEqual(await managedRunnerWaitingWork(prisma, runnerId, false, rw.now()), [], `${why}: no waking work`);
    assert.equal((await sleepingRunnersWithDemand(prisma, 1_000, rw.now())).includes(runnerId), false, `${why}: omitted from demand sweep`);
    await rw.primary.sweepDemand();
    const after = await rw.mappingOf(ownerId);
    assert.equal(after.managementState, 'SLEEPING', `${why}: stays SLEEPING`);
    assert.equal(after.desiredState, 'SLEEPING', `${why}: desiredState stays SLEEPING`);
  }

  async function assertWoken(rw: ManagedRunnerWorld, asleep: ManagedRunner, why: string) {
    const deadline = Date.now() + 5_000;
    while ((await rw.mappingOf(asleep.ownerId)).desiredState !== 'RUNNING' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const m = await rw.mappingOf(asleep.ownerId);
    assert.equal(m.desiredState, 'RUNNING', `${why}: RUNNING is desired`);
    assert.ok(m.demandRevision > asleep.demandRevision, `${why}: demandRevision incremented`);
    assert.equal((await rw.drive(asleep.ownerId)).at(-1), 'READY', `${why}: runner comes back READY`);
  }

  await t.test('1. Start again, Try again and the demand sweep wake a sleeping Cloud runner, and call off an unaccepted drain', async () => {
    // (a) Direct Start again (`wake`) wakes the sleeping runner immediately.
    {
      const f = await fixture({ hook: true });
      const asleep = await f.sleepRunner();
      await staysAsleep(f.rw, f.ownerId, f.mapping.runnerId, 'stopped preview');
      await f.sw.lifecycle.wake({ accountId: f.ownerId, sandboxId: f.sandboxId, runsForSessionId: null });
      await assertWoken(f.rw, asleep, 'Start again wake hook');
    }

    // (b) Direct Try again (`expose` at the owner door) wakes a sleeping runner when files are REFUSED or overdue.
    {
      const f = await fixture({ hook: false });
      const asleep = await f.sleepRunner();
      // Move sandbox to RUNNING with a REFUSED wish (e.g. runner went to sleep after refusing earlier).
      await f.sw.lifecycle.wake({ accountId: f.ownerId, sandboxId: f.sandboxId, runsForSessionId: null });
      await f.sw.drive(f.sandboxId, 'RUNNING');
      await db.managedSandbox.update({
        where: { id: f.sandboxId },
        data: { keptMountState: 'REFUSED', keptMountReason: 'LOST_TOO_OFTEN' },
      });
      await staysAsleep(f.rw, f.ownerId, f.mapping.runnerId, 'refused preview before Try again');

      const demand = new ManagedRunnerDemandService(prisma, ON, f.rw.runtime);
      f.sw.lifecycle.onPreviewMountDemand = (runnerId) => {
        void demand.requested(runnerId, 'preview');
      };
      const again = await f.sw.lifecycle.previews.expose({
        accountId: f.ownerId,
        sandboxId: f.sandboxId,
        sessionId: null,
        port: 5173,
      });
      assert.equal(again.state, 'STARTING');
      await assertWoken(f.rw, asleep, 'Try again expose hook');
    }

    // (c) Hook missed (`hook: false`), including after a failed session turn: the demand sweep finds `PREVIEW_MOUNT` and wakes it.
    {
      const f = await fixture({ hook: false });
      const asleep = await f.sleepRunner();
      await db.session.update({ where: { id: f.sessionId }, data: PREVIEW_OUTLIVES['a failed turn'] });
      await f.sw.lifecycle.wake({ accountId: f.ownerId, sandboxId: f.sandboxId, runsForSessionId: null });
      assert.equal((await f.rw.mappingOf(f.ownerId)).desiredState, 'SLEEPING', 'without hook, still SLEEPING before sweep');
      assert.deepEqual(await managedRunnerWaitingWork(prisma, f.mapping.runnerId, false, f.rw.now()), ['PREVIEW_MOUNT']);
      await f.rw.primary.sweepDemand();
      await assertWoken(f.rw, asleep, 'demand sweep after failed turn');
    }

    // (d) An unaccepted drain is called off when `PREVIEW_MOUNT` work appears in the records.
    {
      const f = await fixture({ hook: false });
      await f.sw.lifecycle.stop(f.ownerId, f.sandboxId, 'OWNER');
      await f.sw.drive(f.sandboxId, 'STOPPED');
      f.rw.clock.ms = Math.max(f.rw.clock.ms, Date.now());
      f.advance(f.rw.profile.lifecycle.idleSeconds * 1000 + 5_000);
      await f.rw.heartbeat(f.mapping.runnerId, { idleSeconds: f.rw.profile.lifecycle.idleSeconds + 5 });
      await db.runner.update({
        where: { id: f.mapping.runnerId },
        data: { capabilities: [MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_SLEEP_CAPABILITY, PREVIEW_MOUNT_V1] },
      });
      assert.equal(await f.rw.primary.reconcile(f.mapping.id), 'DRAINING');
      await f.sw.lifecycle.wake({ accountId: f.ownerId, sandboxId: f.sandboxId, runsForSessionId: null });
      const draining = await f.rw.mappingOf(f.ownerId);
      const beat = await managedRunnerHeartbeat(
        prisma,
        { mappingId: draining.id, generation: draining.generation, podUid: draining.podUid! },
        { ...IDLE, sleepReady: draining.stopRequestedAt!.toISOString() },
        f.rw.now(),
      );
      assert.notEqual(beat.sleep?.confirmed, true, 'sleep acceptance is refused while preview waits');
      assert.equal(await f.rw.primary.reconcile(f.mapping.id), 'READY', 'drain is aborted back to READY');
    }
  });

  await t.test('2. three-minute limit counts from when the sandbox runs when that is later than the wait start', async () => {
    const f = await fixture({ hook: false });
    const asleep = await f.sleepRunner();
    // Wake begins at t0, sandbox only reaches RUNNING 4 minutes later (t0 + 4m).
    await f.sw.lifecycle.wake({ accountId: f.ownerId, sandboxId: f.sandboxId, runsForSessionId: null });
    f.advance(4 * 60_000);
    await f.sw.drive(f.sandboxId, 'RUNNING');

    // At runStartedAt + 2 minutes (6 minutes after keptMountSince, 2 minutes after runStartedAt): still within 3 minutes of running!
    f.advance(2 * 60_000);
    assert.deepEqual(await managedRunnerWaitingWork(prisma, f.mapping.runnerId, false, f.rw.now()), ['PREVIEW_MOUNT']);
    assert.equal((await sleepingRunnersWithDemand(prisma, 1_000, f.rw.now())).includes(f.mapping.runnerId), true);

    // At runStartedAt + 3 minutes: now overdue, no longer wakes a sleeping runner.
    f.advance(60_000);
    await staysAsleep(f.rw, f.ownerId, f.mapping.runnerId, '3 minutes after runStartedAt');
    assert.deepEqual(await managedRunnerWork(prisma, f.mapping.runnerId, f.rw.now()), ['SANDBOX'], 'running sandbox itself is only SANDBOX, not WAKING_WORK');
    assert.equal(asleep.managementState, 'SLEEPING');
  });

  await t.test('3. queued sandbox, overdue or refused wait, and public, revoked, ended or incapable previews wake no runner', async () => {
    const f = await fixture({ hook: true });
    const asleep = await f.sleepRunner();

    // Queue the wake for room: QUEUED wakes neither via hook nor via sweep.
    f.sw.readiness!.waitingForRoom = () => true;
    const queued = await f.sw.lifecycle.wake({ accountId: f.ownerId, sandboxId: f.sandboxId, runsForSessionId: null });
    assert.equal(queued.state, 'QUEUED');
    await new Promise((r) => setTimeout(r, 30));
    await staysAsleep(f.rw, f.ownerId, f.mapping.runnerId, 'queued sandbox waiting for room');

    // Move to RUNNING with an active wait (without hook) to test each disqualifying rule one by one.
    delete (f.sw.readiness as { waitingForRoom?: () => boolean }).waitingForRoom;
    f.sw.lifecycle.onPreviewMountDemand = () => undefined;
    f.advance(5_000);
    await f.sw.lifecycle.queuePass();
    await f.sw.drive(f.sandboxId, 'RUNNING');
    const base = await f.sw.row(f.sandboxId);
    assert.equal((await sleepingRunnersWithDemand(prisma, 1_000, f.rw.now())).includes(f.mapping.runnerId), true, 'baseline active wait is eligible');

    const sandbox = (data: Prisma.ManagedSandboxUncheckedUpdateInput) => () => db.managedSandbox.update({ where: { id: f.sandboxId }, data });
    const route = (data: Prisma.ManagedSandboxRouteUpdateInput) => () => db.managedSandboxRoute.update({ where: { id: f.routeId }, data });
    const session = (data: Prisma.SessionUpdateInput) => () => db.session.update({ where: { id: f.sessionId }, data });
    const runner = (data: Prisma.RunnerUpdateInput) => () => db.runner.update({ where: { id: f.mapping.runnerId }, data });
    const prefs = (data: object) => () => db.user.update({ where: { id: f.ownerId }, data: { preferences: data } });
    const parked = await db.session.findUniqueOrThrow({ where: { id: f.sessionId }, select: { turnState: true } });
    const resetSession = session({ finishedAt: null, lastTurnOutcome: null, endReason: null, completedAt: null, archivedAt: null, deletedAt: null, turnState: parked.turnState });
    const past = new Date(f.rw.now().getTime() - PREVIEW_MOUNT_WAIT_MS - 1_000);

    const cases: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
      ['overdue wait', sandbox({ keptMountSince: past, runStartedAt: past }), sandbox({ keptMountSince: base.keptMountSince, runStartedAt: base.runStartedAt })],
      ['refused wait', sandbox({ keptMountState: 'REFUSED', keptMountReason: 'NO_SETTINGS' }), sandbox({ keptMountState: 'WAITING', keptMountReason: null })],
      ['connected mount', sandbox({ keptMountState: 'CONNECTED' }), sandbox({ keptMountState: 'WAITING' })],
      ['public preview', route({ visibility: 'PUBLIC', publicUntil: new Date(f.rw.now().getTime() + 3_600_000) }), route({ visibility: 'OWNER', publicUntil: null })],
      ['revoked preview', route({ revokedAt: f.rw.now() }), route({ revokedAt: null })],
      ['command without /mnt/worktree', route({ startCwd: '/work/app' }), route({ startCwd: '/mnt/worktree/app' })],
      ['runner without preview-mount/v1', runner({ capabilities: [MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_SLEEP_CAPABILITY] }), runner({ capabilities: [MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_SLEEP_CAPABILITY, PREVIEW_MOUNT_V1] })],
      ['sandboxes turned off in Settings', prefs({ sandboxesEnabled: false }), prefs({})],
      ['previews turned off in Settings', prefs({ previewsEnabled: false }), prefs({})],
      ...Object.entries(PREVIEW_ENDS_WITH).map(([how, data]): [string, () => Promise<unknown>, () => Promise<unknown>] => [
        `session ${how}`,
        session(data),
        resetSession,
      ]),
    ];

    for (const [why, breakRule, restoreRule] of cases) {
      await breakRule();
      await f.sw.lifecycle.previewMountChanged(f.sandboxId);
      await staysAsleep(f.rw, f.ownerId, f.mapping.runnerId, why);
      await restoreRule();
      assert.equal((await sleepingRunnersWithDemand(prisma, 1_000, f.rw.now())).includes(f.mapping.runnerId), true, `${why}: restored`);
    }

    // Finally, with all rules satisfied, the sweep wakes the runner.
    await f.rw.primary.sweepDemand();
    await assertWoken(f.rw, asleep, 'restored active wait');
  });
});
