import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Logger, type LoggerService, ValidationPipe } from '@nestjs/common';
import { RunnerStatus, type LoginCommand, type RunnerLoginState } from '@orbit/shared';
import type { AuthUser } from '../common/current-user.decorator';
import {
  ANTIGRAVITY_GOOGLE_LOGIN_MACOS_V1,
  ANTIGRAVITY_GOOGLE_LOGIN_V1,
  ANTIGRAVITY_GOOGLE_LOGIN_WINDOWS_V1,
} from '../common/antigravity-readiness';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { MemoryNats } from '../test-support/memory-nats';
import { StartLoginDto } from './dto';
import { LoginCodeRelay, loginCodeRelay } from './login-code-relay';
import { RelayPeers, relayPeers } from './relay-peers';
import { RunnersController } from './runners.controller';
import { RunnersService } from './runners.service';

/**
 * Antigravity's Google sign-in through the browser relay (docs/antigravity-runtime-contract.md §16.1).
 *
 * The runner drives agy's own OAuth prompt in a private terminal and reports the Google link; the
 * user approves it in their browser and pastes the code back, which has to reach that terminal and
 * nowhere else. What this file pins down is the control plane's half: the start reaches only a Linux
 * runner that relays it; the code is never stored — not even in the `login_code` column claude's relay
 * uses — but held in memory for its sign-in, handed over by exactly one heartbeat and gone the moment
 * anything settles that sign-in, never read back or logged; and a sign-in the user dismisses is
 * stopped on the machine, where a replacement sign-in had set the old Google login aside.
 */

const OWNER = 'owner-1';
const RUNNER_ID = '22222222-2222-4222-8222-222222222222';
const USER = { userId: OWNER, ownerId: OWNER, actorId: OWNER } as AuthUser;
const CAPABLE = `session-worktree-ops-v1,${ANTIGRAVITY_GOOGLE_LOGIN_V1}`;
const GOOGLE_URL = 'https://accounts.google.com/o/oauth2/auth?client_id=placeholder&response_type=code';
/** Shaped like a Google authorization code (`4/0…`) so a leak would be recognisable; not a real one. */
const CODE = '4/0-placeholder-authorization-code';

type Row = Record<string, unknown>;

/** A where clause as the relay's statements write one: equality, a Date, or `{ not: value }`. */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, want]) => {
    const have = row[key];
    if (want instanceof Date) return have instanceof Date && have.getTime() === want.getTime();
    // SQL's `<>`: a NULL is never "not" anything.
    if (want && typeof want === 'object' && 'not' in want) return have != null && have !== (want as { not: unknown }).not;
    return have === want;
  });
}

function harness(storedCapabilities: string[] = [ANTIGRAVITY_GOOGLE_LOGIN_V1, 'os:linux']) {
  // The relay is this process's; every case starts with nothing held for its runner.
  loginCodeRelay.drop(RUNNER_ID);
  const row: Row = {
    id: RUNNER_ID,
    ownerId: OWNER,
    status: 'ONLINE',
    maxConcurrent: 4,
    minFreeDiskMb: null,
    capabilities: storedCapabilities,
  };
  const writes: Row[] = [];
  const runnerModel = {
    findFirst: async ({ where }: { where: Row }) => (matches(row, where) ? { ...row } : null),
    findUnique: async ({ where }: { where: Row }) => (matches(row, where) ? { ...row } : null),
    update: async ({ where, data }: { where: Row; data: Row }) => {
      assert.ok(matches(row, where), 'update of a row that is not there');
      writes.push(data);
      Object.assign(row, data);
      return { ...row };
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      if (!matches(row, where)) return { count: 0 };
      writes.push(data);
      Object.assign(row, data);
      return { count: 1 };
    },
  };
  const prisma = {
    runnerPresence: { upsert: async () => ({}) },
    runner: runnerModel,
    workspace: { findMany: async () => [] },
    codexRateLimitResetOperation: { findMany: async () => [] },
  } as never;
  const realtime = { drainCancellations: async () => [], drainArtifactRequests: async () => [] } as never;
  const runnerApi = new RunnerApiController(
    prisma,
    {} as never,
    realtime,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const runners = new RunnersController(new RunnersService(prisma));
  const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false });
  return {
    row,
    writes,
    async post(body: Row): Promise<RunnerLoginState> {
      const dto = (await pipe.transform(body, { type: 'body', metatype: StartLoginDto })) as StartLoginDto;
      return runners.startLogin(USER, RUNNER_ID, dto);
    },
    state: () => runners.loginState(USER, RUNNER_ID),
    cancel: () => runners.cancelLogin(USER, RUNNER_ID),
    code: (code: string) => runners.submitLoginCode(USER, RUNNER_ID, { code }),
    /** The `loginRequest` of the runner's next heartbeat, sent with these capabilities and OS
     *  headers (`null` sends none). */
    async beat(capabilities: string | null = CAPABLE, os: string | null = 'linux', overLink = false): Promise<LoginCommand | undefined> {
      const response = await runnerApi.heartbeat(
        { id: RUNNER_ID, version: null },
        { status: RunnerStatus.ONLINE, idleCapacity: 1 },
        capabilities ?? undefined,
        undefined,
        os ?? undefined,
        undefined,
        // As the link gateway forwards a beat to any apiserver process.
        overLink ? { leaseOwner: 'link-process', requestId: null, afterSeq: null } : undefined,
      );
      return response.loginRequest;
    },
    /** POST /runner/login-result, as the runner sends it. */
    report: (body: Row) =>
      (
        runnerApi as unknown as {
          loginResult: (runner: { id: string }, body: Row) => Promise<{ ok: boolean; applied: boolean }>;
        }
      ).loginResult({ id: RUNNER_ID }, body),
  };
}

const attemptOf = (row: Row) => (row.loginAt as Date).toISOString();

/** A started sign-in the runner has published its Google link for — where a code can be pasted. */
async function awaitingCode(h: ReturnType<typeof harness>): Promise<string> {
  await h.post({ engine: 'antigravity' });
  const attempt = attemptOf(h.row);
  await h.beat();
  await h.report({ status: 'awaiting_code', url: GOOGLE_URL, attempt });
  return attempt;
}

/** Everything written to Nest's loggers or the console while `run` runs. */
async function logsDuring(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const capture = (...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  };
  const previous = (Logger as unknown as { staticInstanceRef?: LoggerService }).staticInstanceRef;
  Logger.overrideLogger({ log: capture, warn: capture, error: capture, debug: capture, verbose: capture, fatal: capture });
  const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const saved = consoleMethods.map((name) => console[name]);
  for (const name of consoleMethods) console[name] = capture;
  try {
    await run();
  } finally {
    consoleMethods.forEach((name, i) => (console[name] = saved[i]));
    Logger.overrideLogger(previous ?? false);
  }
  return lines.join('\n');
}

test('the Google sign-in is started only on a runner process that relays it, on Linux or macOS', async () => {
  const h = harness();
  assert.deepEqual(await h.post({ engine: 'antigravity' }), {
    status: 'pending',
    engine: 'antigravity',
    userCode: null,
    url: null,
    message: null,
    account: null,
  });
  // Redelivered until the runner reports, like every start.
  const start = { action: 'start', engine: 'antigravity', attempt: attemptOf(h.row) };
  assert.deepEqual(await h.beat(), start);
  assert.deepEqual(await h.beat(), start);

  // The stored declaration let the start through, but the process polling now is what has to carry
  // it out: one that does not declare the relay is never handed it.
  const downgraded = harness();
  await downgraded.post({ engine: 'antigravity' });
  assert.equal(await downgraded.beat('session-worktree-ops-v1'), undefined);
  const state = await downgraded.state();
  assert.equal(state.status, 'failed');
  assert.match(state.message ?? '', /too old to sign Antigravity in with Google — update it/);
  assert.equal(await downgraded.beat(null), undefined, 'a failed start is not handed over later');

  // A Windows process is handed it only when it relays the Windows sign-in too; one from before that is
  // too old, whatever other platform's relay it declares.
  const oldWindows = harness();
  await oldWindows.post({ engine: 'antigravity' });
  assert.equal(await oldWindows.beat(`${CAPABLE},${ANTIGRAVITY_GOOGLE_LOGIN_MACOS_V1}`, 'windows'), undefined);
  assert.equal((await oldWindows.state()).status, 'failed');
  assert.match((await oldWindows.state()).message ?? '', /too old to sign Antigravity in with Google — update it/);
  const windows = harness([ANTIGRAVITY_GOOGLE_LOGIN_V1, ANTIGRAVITY_GOOGLE_LOGIN_WINDOWS_V1, 'os:windows']);
  await windows.post({ engine: 'antigravity' });
  assert.deepEqual(await windows.beat(`${CAPABLE},${ANTIGRAVITY_GOOGLE_LOGIN_WINDOWS_V1}`, 'windows'), {
    action: 'start', engine: 'antigravity', attempt: attemptOf(windows.row),
  });

  // A Mac process is handed it only when it relays the macOS sign-in too; one from before that is too old.
  const oldMac = harness();
  await oldMac.post({ engine: 'antigravity' });
  assert.equal(await oldMac.beat(CAPABLE, 'darwin'), undefined);
  assert.equal((await oldMac.state()).status, 'failed');
  assert.match((await oldMac.state()).message ?? '', /too old to sign Antigravity in with Google — update it/);
  const mac = harness([ANTIGRAVITY_GOOGLE_LOGIN_V1, ANTIGRAVITY_GOOGLE_LOGIN_MACOS_V1, 'os:darwin']);
  await mac.post({ engine: 'antigravity' });
  assert.deepEqual(await mac.beat(`${CAPABLE},${ANTIGRAVITY_GOOGLE_LOGIN_MACOS_V1}`, 'darwin'), {
    action: 'start', engine: 'antigravity', attempt: attemptOf(mac.row),
  });

  // A process that relays it but names no OS is let through, as a Linux one is.
  const unnamed = harness([ANTIGRAVITY_GOOGLE_LOGIN_V1]);
  await unnamed.post({ engine: 'antigravity' });
  assert.deepEqual(await unnamed.beat(CAPABLE, null), { action: 'start', engine: 'antigravity', attempt: attemptOf(unnamed.row) });
});

test('the pasted code is handed over by one heartbeat and is never stored, read back or logged', async () => {
  const h = harness();
  const logs = await logsDuring(async () => {
    const attempt = await awaitingCode(h);
    assert.deepEqual(
      [(await h.state()).status, (await h.state()).url],
      ['awaiting_code', GOOGLE_URL],
    );

    const submitted = await h.code(`  ${CODE}  `);
    assert.equal(submitted.status, 'awaiting_code');
    assert.equal(JSON.stringify(submitted).includes(CODE), false, 'the code is not handed back to the browser');
    assert.equal(JSON.stringify(await h.state()).includes(CODE), false, 'nor to anyone polling the relay');
    assert.equal(h.row.loginCode, null, 'not even for a moment in the row claude\'s relay uses');
    assert.equal(loginCodeRelay.holds(RUNNER_ID), true);

    // Handed over on the next heartbeat with the attempt it belongs to, and gone from memory with it.
    assert.deepEqual(await h.beat(), { action: 'code', engine: 'antigravity', code: CODE, attempt });
    assert.equal(loginCodeRelay.holds(RUNNER_ID), false);
    assert.equal(await h.beat(), undefined, 'single-use: never handed over twice');

    // A rejected code: agy keeps the same link waiting, and the user pastes again.
    await h.report({
      status: 'awaiting_code',
      url: GOOGLE_URL,
      message: "That code wasn't accepted — make sure you copied all of it, then try again.",
      attempt,
    });
    assert.match((await h.state()).message ?? '', /wasn't accepted/);
    await h.code(`${CODE}-again`);
    assert.deepEqual(await h.beat(), { action: 'code', engine: 'antigravity', code: `${CODE}-again`, attempt });

    await h.report({ status: 'done', attempt });
    assert.deepEqual(await h.state(), { status: 'done', engine: 'antigravity', userCode: null, url: null, message: null, account: null, at: attemptOf(h.row) });
  });
  assert.equal(logs.includes(CODE), false, 'no log line carries the code');
  assert.equal(
    h.writes.some((data) => JSON.stringify(data).includes(CODE)),
    false,
    'no write to the database ever carried the code',
  );
  assert.equal(loginCodeRelay.holds(RUNNER_ID), false);
});

test('a held code goes the moment anything settles its sign-in', async () => {
  // Dismissed: the cancel goes out instead, and the code with nothing.
  let h = harness();
  let attempt = await awaitingCode(h);
  await h.code(CODE);
  await h.cancel();
  assert.equal(loginCodeRelay.holds(RUNNER_ID), false, 'cancelled');
  assert.deepEqual(await h.beat(), { action: 'cancel', engine: 'antigravity', attempt });

  // Started again: the code was for the sign-in this replaces.
  h = harness();
  await awaitingCode(h);
  await h.code(CODE);
  await h.post({ engine: 'antigravity' });
  assert.equal(loginCodeRelay.holds(RUNNER_ID), false, 'replaced');
  assert.deepEqual(await h.beat(), { action: 'start', engine: 'antigravity', attempt: attemptOf(h.row) });

  // The runner reported on the sign-in first — it failed, or timed out on the machine.
  h = harness();
  attempt = await awaitingCode(h);
  await h.code(CODE);
  await h.report({ status: 'failed', message: 'Google sign-in timed out — start it again', attempt });
  assert.equal(loginCodeRelay.holds(RUNNER_ID), false, 'reported on');
  assert.equal(await h.beat(), undefined);

  // The relay's own timeout, swept by the heartbeat.
  h = harness();
  await awaitingCode(h);
  await h.code(CODE);
  h.row.loginAt = new Date(Date.now() - 12 * 60_000);
  assert.equal(await h.beat(), undefined);
  assert.equal(loginCodeRelay.holds(RUNNER_ID), false, 'timed out');
  assert.equal((await h.state()).status, 'failed');

  // A report about a sign-in already replaced leaves the current one's code alone.
  h = harness();
  await h.post({ engine: 'antigravity' });
  const first = attemptOf(h.row);
  await new Promise((resolve) => setTimeout(resolve, 5));
  attempt = await awaitingCode(h);
  assert.notEqual(first, attempt);
  await h.code(CODE);
  assert.deepEqual(await h.report({ status: 'failed', message: 'Google sign-in cancelled', attempt: first }), { ok: true, applied: false });
  assert.deepEqual(await h.beat(), { action: 'code', engine: 'antigravity', code: CODE, attempt });
});

test('a dismissed sign-in is stopped on the runner, once, and nothing it still reports lands', async () => {
  const h = harness();
  const attempt = await awaitingCode(h);

  const cancelled = await h.cancel();
  const nothing = { status: null, engine: null, userCode: null, url: null, message: null, account: null };
  assert.deepEqual(cancelled, nothing);
  assert.deepEqual(await h.state(), nothing, 'the card is dismissed at once');
  // The paste box is gone with it.
  await assert.rejects(h.code(CODE), /not waiting for a sign-in code/);

  // Until the runner hears of it, what it still says about that sign-in is dropped.
  assert.deepEqual(await h.report({ status: 'awaiting_code', url: GOOGLE_URL, attempt }), { ok: true, applied: false });
  assert.deepEqual(await h.report({ status: 'done', attempt }), { ok: true, applied: false });
  assert.deepEqual(await h.state(), nothing);

  // The next heartbeat carries the cancel for that attempt, once.
  assert.deepEqual(await h.beat(), { action: 'cancel', engine: 'antigravity', attempt });
  assert.equal(await h.beat(), undefined);
  assert.deepEqual([h.row.loginStatus, h.row.loginEngine, h.row.loginAt], [null, null, null]);
  // And the runner's own word on the cancelled attempt changes nothing either.
  assert.deepEqual(
    await h.report({ status: 'failed', message: 'Google sign-in cancelled', attempt }),
    { ok: true, applied: false },
  );
  assert.deepEqual(await h.state(), nothing);
});

test('a sign-in started again replaces the cancel still owed for the one before it', async () => {
  const h = harness();
  await h.post({ engine: 'antigravity' });
  const first = attemptOf(h.row);
  await h.beat();
  await h.cancel();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await h.post({ engine: 'antigravity' });
  const second = attemptOf(h.row);
  assert.notEqual(first, second);
  // The new start preempts the old attempt on the runner; a cancel now could only take the new one.
  assert.deepEqual(await h.beat(), { action: 'start', engine: 'antigravity', attempt: second });
});

test('dismissing any other engine sign-in clears the relay as it always has', async () => {
  const h = harness();
  await h.post({ engine: 'claude' });
  await h.beat();
  await h.cancel();
  assert.deepEqual([h.row.loginStatus, h.row.loginEngine, h.row.loginAt], [null, null, null]);
  assert.equal(await h.beat(), undefined, 'no cancel is handed to a claude relay');
});

test('a start the runner cannot carry out is refused on the machine, and the card shows why', async () => {
  // What src/runner-go/login.go reports for a start on a machine without agy, before any process
  // starts. The relay carries it as the outcome.
  const refusal = 'this runner has no agy executable — install Antigravity first';
  const h = harness([ANTIGRAVITY_GOOGLE_LOGIN_V1]);
  await h.post({ engine: 'antigravity' });
  const attempt = attemptOf(h.row);
  assert.deepEqual(await h.beat(CAPABLE, null), { action: 'start', engine: 'antigravity', attempt });
  assert.deepEqual(await h.report({ status: 'failed', message: refusal, attempt }), { ok: true, applied: true });
  assert.deepEqual(await h.state(), {
    status: 'failed', engine: 'antigravity', userCode: null, url: null, message: refusal, account: null,
  });
  assert.equal(await h.beat(CAPABLE, null), undefined, 'a refused start is not handed over again');
});

test('over the runner link, a code pasted on another apiserver process reaches the runner through this one, for its attempt alone', async () => {
  const h = harness();
  // This process and the main one, where the person's requests go behind nginx, on one NATS (relay-peers.ts).
  const nats = new MemoryNats();
  relayPeers.connect(nats.connect('this'), 'this-process');
  const main = new RelayPeers();
  main.connect(nats.connect('main'), 'main-process');
  const mainRelay = new LoginCodeRelay(main);
  const heardOfIt = async () => {
    for (let i = 0; i < 400 && relayPeers.holders('login-code', RUNNER_ID).length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(relayPeers.holders('login-code', RUNNER_ID).length, 1, 'this process never heard the main one holds a code');
  };
  try {
    const logs = await logsDuring(async () => {
      const attempt = await awaitingCode(h);
      mainRelay.hold(RUNNER_ID, attempt, CODE, Date.now() + 60_000);
      await heardOfIt();
      // An HTTPS runner beats on the main process alone: its path asks no other process.
      assert.equal(await h.beat(), undefined);
      assert.equal(mainRelay.holds(RUNNER_ID), true);

      assert.deepEqual(await h.beat(CAPABLE, 'linux', true), { action: 'code', engine: 'antigravity', code: CODE, attempt });
      assert.equal(mainRelay.holds(RUNNER_ID), false, 'handed over from the main process once');
      assert.equal(await h.beat(CAPABLE, 'linux', true), undefined, 'never twice');

      // A paste for a sign-in since replaced is never handed to its successor.
      mainRelay.hold(RUNNER_ID, '2026-10-01T00:00:00.000Z', `${CODE}-stale`, Date.now() + 60_000);
      await heardOfIt();
      assert.equal(await h.beat(CAPABLE, 'linux', true), undefined);

      // The runner's report on the sign-in, forwarded to this process, drops the code the main process holds.
      mainRelay.hold(RUNNER_ID, attempt, `${CODE}-again`, Date.now() + 60_000);
      await heardOfIt();
      await h.report({ status: 'failed', message: 'agy exited', attempt });
      for (let i = 0; i < 400 && mainRelay.holds(RUNNER_ID); i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(mainRelay.holds(RUNNER_ID), false, 'the report did not settle the code held elsewhere');
    });
    assert.equal(logs.includes(CODE), false, 'no log line carries the code');
    assert.equal(h.writes.some((data) => JSON.stringify(data).includes(CODE)), false, 'no write carried the code');
    for (const { subject, message } of nats.sent) assert.equal(message.includes(CODE), false, `${subject} carried the code`);
  } finally {
    relayPeers.disconnect();
    main.disconnect();
  }
});
