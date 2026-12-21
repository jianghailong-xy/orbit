import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunnerStatus } from '@orbit/shared';
import { RunnerApiController } from './runner-api.controller';

const RUNNER_ID = '11111111-1111-4111-8111-111111111111';

/**
 * An engine can lose its sign-in with no session running and nothing failing: a Claude Code OAuth
 * refresh that doesn't go through clears the stored credential outright, and the runner keeps
 * heartbeating exactly as before. Nothing in Orbit used to say so, so the first sign was the next
 * session refusing to start — which in practice was hours later, on a machine the user believed
 * was working.
 *
 * The heartbeat is the only place that sees both sides of that change, and it sees them once. What
 * this file pins down is that "once": the alert has to fire on the edge and then stop, and it must
 * not fire on the two states that merely look like a sign-out.
 */

function harness(priorEngines: unknown, row: Record<string, unknown> = {}) {
  const notified: { runnerId: string; engine: string }[] = [];
  let current: Record<string, unknown> = { maxConcurrent: 4, engines: priorEngines, ...row };
  const prisma = {
    runnerPresence: { upsert: async () => ({}) },
    runner: {
      findUnique: async () => current,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        current = { ...current, ...data };
        return current;
      },
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        current = { ...current, ...data };
        return { count: 1 };
      },
    },
    session: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
  } as never;
  const realtime = {
    drainCancellations: async () => [],
    drainArtifactRequests: async () => [],
    failAbandonedWorktreeOperations: async () => {},
    drainMergeRequests: async () => [],
    drainCommitRequests: async () => [],
  } as never;
  const push = {
    notifyEngineSignedOut: async (runnerId: string, engine: string) => {
      notified.push({ runnerId, engine });
    },
  } as never;
  return {
    controller: new RunnerApiController(prisma, {} as never, realtime, push, {} as never, {} as never, { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never),
    notified,
  };
}

const beat = (controller: RunnerApiController, engines: unknown[]) =>
  controller.heartbeat(
    { id: RUNNER_ID, version: null },
    { status: RunnerStatus.ONLINE, idleCapacity: 1, engines } as never,
  );

test('an engine that was signed in and now is not alerts its owner', async () => {
  const h = harness([{ engine: 'claude', installed: true, auth: 'yes' }]);

  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);

  assert.deepEqual(h.notified, [{ runnerId: RUNNER_ID, engine: 'claude' }]);
});

test('staying signed out alerts only on the beat that changed', async () => {
  // Heartbeats arrive every 30s and the signed-out state lasts until a human fixes it. Alerting on
  // the state rather than the edge would be a push every 30 seconds, indefinitely.
  const h = harness([{ engine: 'claude', installed: true, auth: 'yes' }]);

  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);
  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);
  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);

  assert.equal(h.notified.length, 1, 'the sign-out is news once, not once per beat');
});

test('an engine the probe could not read is not reported as a sign-out', async () => {
  // 'unknown' is the answer for a CLI that wouldn't respond — a probe timeout, a version whose
  // status command changed shape. Treating it as a sign-out would wake people over a slow machine.
  const h = harness([{ engine: 'claude', installed: true, auth: 'unknown' }]);

  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);

  assert.deepEqual(h.notified, []);
});

test('a machine that was never signed in has nothing to announce', async () => {
  // The first heartbeat after `orbit register` reports every engine as signed out. That is the
  // starting state, not an event, and it is the moment the user is already looking at the screen.
  const h = harness(null);

  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);

  assert.deepEqual(h.notified, []);
});

test('signing back in re-arms the alert', async () => {
  // The recovery path in practice: the user signs in from the browser card, and days later the
  // same refresh failure happens again. The second sign-out has to be told as plainly as the first.
  const h = harness([{ engine: 'claude', installed: true, auth: 'yes' }]);

  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);
  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'yes' }]);
  await beat(h.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);

  assert.equal(h.notified.length, 2);
});

test('each engine on the machine is judged on its own', async () => {
  const h = harness([
    { engine: 'claude', installed: true, auth: 'yes' },
    { engine: 'codex', installed: true, auth: 'yes' },
    { engine: 'kimi', installed: true, auth: 'no' },
  ]);

  await beat(h.controller, [
    { engine: 'claude', installed: true, auth: 'yes' },
    { engine: 'codex', installed: true, auth: 'no' },
    { engine: 'kimi', installed: true, auth: 'no' },
  ]);

  assert.deepEqual(h.notified, [{ runnerId: RUNNER_ID, engine: 'codex' }]);
});

test('an Antigravity Google sign-in that stops answering alerts its owner like any other engine', async () => {
  const h = harness([{ engine: 'antigravity', installed: true, auth: 'yes', authSource: 'google' }]);

  await beat(h.controller, [{ engine: 'antigravity', installed: true, auth: 'no', authSource: 'google' }]);

  assert.deepEqual(h.notified, [{ runnerId: RUNNER_ID, engine: 'antigravity' }]);
});

test('Antigravity read as signed out while it is being signed in again is not news', async () => {
  // Signing in another Google account sets the old one aside until that attempt ends, so the probe
  // reads `no` in the middle of a sign-in the user is looking at.
  for (const loginStatus of ['pending', 'awaiting_code', 'cancelling']) {
    const h = harness(
      [{ engine: 'antigravity', installed: true, auth: 'yes', authSource: 'google' }],
      { loginEngine: 'antigravity', loginStatus, loginAt: new Date() },
    );
    await beat(h.controller, [{ engine: 'antigravity', installed: true, auth: 'no' }]);
    assert.deepEqual(h.notified, [], loginStatus);
  }
  // Another engine's sign-in says nothing about Antigravity's, and the other way round.
  const h = harness(
    [
      { engine: 'claude', installed: true, auth: 'yes' },
      { engine: 'antigravity', installed: true, auth: 'yes', authSource: 'env_key' },
    ],
    { loginEngine: 'claude', loginStatus: 'awaiting_code', loginAt: new Date() },
  );
  await beat(h.controller, [
    { engine: 'claude', installed: true, auth: 'yes' },
    { engine: 'antigravity', installed: true, auth: 'no' },
  ]);
  assert.deepEqual(h.notified, [{ runnerId: RUNNER_ID, engine: 'antigravity' }]);
  const g = harness(
    [{ engine: 'claude', installed: true, auth: 'yes' }],
    { loginEngine: 'antigravity', loginStatus: 'awaiting_code', loginAt: new Date() },
  );
  await beat(g.controller, [{ engine: 'claude', installed: true, auth: 'no' }]);
  assert.deepEqual(g.notified, [{ runnerId: RUNNER_ID, engine: 'claude' }]);
});

test('a Default removed from Orbit signing out is no news, and the account Orbit uses there signing out is', async () => {
  const codex = (own: string, added?: string) => ({
    engine: 'codex', installed: true, auth: own,
    accounts: [
      { id: 'default', home: '/root/.codex', auth: own },
      ...(added ? [{ id: '3fa91c2e', home: '/root/.orbit/codex-accounts/3fa91c2e', auth: added }] : []),
    ],
  });
  // The runner as its credential reads it (RunnerAuthGuard): the whole row, the record included.
  const runner = { id: RUNNER_ID, version: null, defaultRemoved: ['codex'] };
  const beatAs = (controller: RunnerApiController, engines: unknown[]) =>
    controller.heartbeat(runner, { status: RunnerStatus.ONLINE, idleCapacity: 1, engines } as never);

  const h = harness([codex('yes', 'yes')]);
  await beatAs(h.controller, [codex('no', 'yes')]);
  assert.deepEqual(h.notified, [], 'Default signs out on the machine, and Orbit runs on the other account');
  await beatAs(h.controller, [codex('no', 'no')]);
  assert.deepEqual(h.notified, [{ runnerId: RUNNER_ID, engine: 'codex' }], 'the account Orbit uses signs out');

  // The other account gone from the machine: Default is in use again, as signed out as it is.
  const gone = harness([codex('no', 'yes')]);
  await beatAs(gone.controller, [codex('no')]);
  assert.deepEqual(gone.notified, [{ runnerId: RUNNER_ID, engine: 'codex' }]);

  // A Default in use signing out while another account is still signed in is no news either (engineSignIn).
  const used = harness([codex('yes', 'yes')]);
  await beat(used.controller, [codex('no', 'yes')]);
  assert.deepEqual(used.notified, []);
});

test('only Default signing out is no news; the last signed-in account signing out is, exactly once', async () => {
  // Derien's Mac, 2026-12-17: Claude's Default signed out while "Account 4" kept running every session.
  const claude = (own: string, added: string) => ({
    engine: 'claude', installed: true, auth: own,
    accounts: [
      { id: 'default', home: '/Users/d/.claude', auth: own },
      { id: 'aaa6d87a', home: '/Users/d/.orbit/claude/aaa6d87a', auth: added },
    ],
  });
  const h = harness([claude('yes', 'yes')]);
  await beat(h.controller, [claude('no', 'yes')]);
  await beat(h.controller, [claude('no', 'yes')]);
  assert.deepEqual(h.notified, [], 'Account 4 is still signed in: the engine is');
  await beat(h.controller, [claude('no', 'no')]);
  await beat(h.controller, [claude('no', 'no')]);
  await beat(h.controller, [claude('no', 'no')]);
  assert.deepEqual(h.notified, [{ runnerId: RUNNER_ID, engine: 'claude' }], 'the last account signing out is news once');
  // An account that may be signed in (`unknown`) is not a sign-out of the engine either.
  const maybe = harness([claude('no', 'yes')]);
  await beat(maybe.controller, [claude('no', 'unknown')]);
  assert.deepEqual(maybe.notified, []);
});
