import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { AgentProvider } from '@orbit/shared';
import { ReaperService } from './reaper.service';
import { runtimeStartupClock, runtimeStartupStage } from './runtime-startup-clock';

// The reaper's "runtime not initialized" watchdog (2 min for most dynamic engines, 6 for OpenCode) must not count the
// time a runner restart or the owner's Update Now kept a turn waiting (task 34wNtnf94bNWNz0bmcieV), nor the time the
// runner spent preparing the checkout before it fetched the turn (task 35GJqcdkNgEtleSc9gTUn).

const SESSION = '11111111-1111-4111-8111-111111111111';
const RUNNER = '22222222-2222-4222-8222-222222222222';
const TURN = '33333333-3333-4333-8333-333333333333';
const ago = (ms: number) => new Date(Date.now() - ms);

function sweepWith(opts: {
  lastTurnAt: Date;
  cut?: { reason: string; at: Date };
  turn?: { deliveredAt: Date | null; answeredAt: Date | null };
  /** The session's current turn of work; none by default. */
  current?: { status: string; deliveredAt: Date | null };
  engine?: AgentProvider;
  /** The session's newest hooks trust card; none by default. */
  trustCard?: { status: string; decidedAt: Date | null };
}): Promise<string[]> {
  const prisma = {
    session: {
      findMany: async () => [
        {
          id: SESSION,
          taskId: null,
          assignedRunnerId: RUNNER,
          turnState: 'IN_FLIGHT', status: RunStatus.RUNNING,
          provider: opts.engine ?? AgentProvider.OPENCODE,
          engine: opts.engine ?? AgentProvider.OPENCODE,
          runtimeSessionId: null,
          lastTurnAt: opts.lastTurnAt,
          cancelRequestedAt: null,
          endReason: null,
          task: null,
          assignedRunner: { status: 'ONLINE', lastHeartbeatAt: new Date() },
        },
      ],
    },
    runEvent: {
      findMany: async ({ where }: { where: { OR: Array<{ payload: { equals: string } }> } }) => {
        const asked = where.OR.map((o) => o.payload.equals);
        return opts.cut && asked.includes(opts.cut.reason)
          ? [{ turnId: TURN, createdAt: opts.cut.at, ingestedAt: opts.cut.at }]
          : [];
      },
    },
    conversationTurn: { findUnique: async () => opts.turn ?? null, findFirst: async () => opts.current ?? null },
    approval: { findFirst: async () => opts.trustCard ?? null },
    runner: { findUnique: async () => ({ displayName: 'Orbit Cloud', name: 'orbit-cloud', hostname: null }) },
  } as never;
  const service = new ReaperService(prisma, {} as never);
  const finalized: string[] = [];
  (service as unknown as { forceFinalize(id: string, r: string | null, t: string | null, why: string): Promise<void> })
    .forceFinalize = async (_id, _r, _t, why) => { finalized.push(why); };
  return (service as unknown as { sweep(): Promise<Array<string>> }).sweep().then(() => finalized);
}

test('an ordinary turn past the runtime grace is still failed', async () => {
  assert.deepEqual(await sweepWith({ lastTurnAt: ago(7 * 60_000) }), ['opencode runtime not initialized']);
});

// The runner prepares the checkout before it fetches the turn, and no engine is started before that fetch:
// the engine's clock starts at the delivery, and the checkout has its own 30 minutes (runtime-startup-clock.ts).
const CHECKOUT_FAILURE = (engine: string) =>
  `Orbit Cloud did not finish preparing the checkout within 30 minutes, so ${engine} was never started. Nothing ran.`;

test('a turn still undelivered 3 minutes after the claim is kept: the runner is preparing the checkout', async () => {
  const undelivered = { status: 'PENDING', deliveredAt: null };
  assert.deepEqual(
    await sweepWith({ lastTurnAt: ago(3 * 60_000), current: undelivered, engine: AgentProvider.ANTIGRAVITY }),
    [],
  );
  assert.deepEqual(await sweepWith({ lastTurnAt: ago(7 * 60_000), current: undelivered }), []);
});

test('a turn still undelivered 31 minutes after the claim fails as a checkout that never finished', async () => {
  const undelivered = { status: 'PENDING', deliveredAt: null };
  assert.deepEqual(
    await sweepWith({ lastTurnAt: ago(31 * 60_000), current: undelivered }),
    [CHECKOUT_FAILURE('OpenCode')],
  );
  assert.deepEqual(
    await sweepWith({ lastTurnAt: ago(31 * 60_000), current: undelivered, engine: AgentProvider.ANTIGRAVITY }),
    [CHECKOUT_FAILURE('Antigravity CLI')],
  );
});

test('a delivered turn whose engine reported no id is failed past its grace, counted from the delivery', async () => {
  // Claimed 20 minutes ago, delivered 7 minutes ago: past OpenCode's 6 minutes from the delivery.
  assert.deepEqual(
    await sweepWith({ lastTurnAt: ago(20 * 60_000), current: { status: 'IN_FLIGHT', deliveredAt: ago(7 * 60_000) } }),
    ['opencode runtime not initialized'],
  );
  // Delivered 5 minutes ago: inside OpenCode's 6 minutes, though the claim was long ago.
  assert.deepEqual(
    await sweepWith({ lastTurnAt: ago(20 * 60_000), current: { status: 'IN_FLIGHT', deliveredAt: ago(5 * 60_000) } }),
    [],
  );
  // Antigravity keeps 2 minutes from the delivery.
  assert.deepEqual(
    await sweepWith({
      lastTurnAt: ago(20 * 60_000),
      current: { status: 'IN_FLIGHT', deliveredAt: ago(3 * 60_000) },
      engine: AgentProvider.ANTIGRAVITY,
    }),
    ['antigravity runtime not initialized'],
  );
});

test('a turn held on the hooks trust card has no clock while the card waits, and a fresh 2 minutes from its answer', async () => {
  const held = (trustCard: { status: string; decidedAt: Date | null }) => sweepWith({
    lastTurnAt: ago(60 * 60_000), current: { status: 'IN_FLIGHT', deliveredAt: ago(60 * 60_000) },
    engine: AgentProvider.ANTIGRAVITY, trustCard,
  });
  const failed = ['antigravity runtime not initialized'];
  assert.deepEqual(await held({ status: 'PENDING', decidedAt: null }), []);
  assert.deepEqual(await held({ status: 'ALLOWED', decidedAt: ago(60_000) }), []);
  assert.deepEqual(await held({ status: 'ALLOWED', decidedAt: ago(3 * 60_000) }), failed);
  // Collected because its reader is gone (sessions/abandoned-approvals.ts): nobody is waiting on it.
  assert.deepEqual(await held({ status: 'ABANDONED', decidedAt: null }), failed);
});

test('OpenCode keeps 6 minutes from its delivery: the runner\'s own 5-minute deadline speaks first', async () => {
  const delivered = (ms: number) => ({ status: 'IN_FLIGHT', deliveredAt: ago(ms) });
  assert.deepEqual(await sweepWith({ lastTurnAt: ago(5 * 60_000), current: delivered(5 * 60_000) }), []);
  assert.deepEqual(
    await sweepWith({ lastTurnAt: ago(7 * 60_000), current: delivered(7 * 60_000) }),
    ['opencode runtime not initialized'],
  );
});

test('a turn Update Now cut 10 minutes ago and not yet re-delivered is not failed', async () => {
  const cutAt = ago(10 * 60_000);
  assert.deepEqual(
    await sweepWith({
      lastTurnAt: cutAt,
      cut: { reason: 'runner_update', at: cutAt },
      turn: { deliveredAt: ago(11 * 60_000), answeredAt: null },
    }),
    [],
  );
});

test('a turn a runner restart cut is not failed while it waits for the runner either', async () => {
  const cutAt = ago(10 * 60_000);
  assert.deepEqual(
    await sweepWith({
      lastTurnAt: cutAt,
      cut: { reason: 'runner_restart', at: cutAt },
      turn: { deliveredAt: ago(11 * 60_000), answeredAt: null },
    }),
    [],
  );
});

test('a cut turn re-delivered 30s ago counts from the re-delivery, not from the cut', async () => {
  const cutAt = ago(10 * 60_000);
  assert.deepEqual(
    await sweepWith({
      lastTurnAt: cutAt,
      cut: { reason: 'runner_update', at: cutAt },
      turn: { deliveredAt: ago(30_000), answeredAt: null },
    }),
    [],
  );
});

test('a cut turn re-delivered longer ago than the grace, whose runtime still never came up, is failed', async () => {
  const cutAt = ago(10 * 60_000);
  assert.deepEqual(
    await sweepWith({
      lastTurnAt: cutAt,
      cut: { reason: 'runner_update', at: cutAt },
      turn: { deliveredAt: ago(7 * 60_000), answeredAt: null },
    }),
    ['opencode runtime not initialized'],
  );
});

test('a cut of an earlier turn that has since been answered does not hold the watchdog', async () => {
  assert.deepEqual(
    await sweepWith({
      lastTurnAt: ago(7 * 60_000),
      cut: { reason: 'runner_update', at: ago(60 * 60_000) },
      turn: { deliveredAt: ago(61 * 60_000), answeredAt: ago(50 * 60_000) },
    }),
    ['opencode runtime not initialized'],
  );
});

test('runtimeStartupClock: no cut reads lastTurnAt; a pending cut reads nothing; a re-delivery reads the later', () => {
  const last = new Date(1_000);
  assert.equal(runtimeStartupClock({ lastTurnAt: last, cut: null }), 1_000);
  assert.equal(runtimeStartupClock({ lastTurnAt: last, cut: { at: new Date(2_000), turnDeliveredAt: new Date(500) } }), null);
  assert.equal(runtimeStartupClock({ lastTurnAt: last, cut: { at: new Date(2_000), turnDeliveredAt: null } }), null);
  assert.equal(runtimeStartupClock({ lastTurnAt: last, cut: { at: new Date(2_000), turnDeliveredAt: new Date(3_000) } }), 3_000);
});

test('a runner restart still holds the clock while its cut turn waits, the turn delivered before the cut or not', async () => {
  const cutAt = ago(40 * 60_000);
  for (const current of [{ status: 'IN_FLIGHT', deliveredAt: ago(41 * 60_000) }, { status: 'PENDING', deliveredAt: null }]) {
    assert.deepEqual(
      await sweepWith({
        lastTurnAt: cutAt,
        cut: { reason: 'runner_restart', at: cutAt },
        turn: { deliveredAt: ago(41 * 60_000), answeredAt: null },
        current,
      }),
      [],
    );
  }
});

test('runtimeStartupStage: undelivered counts the checkout from the claim; delivered counts the engine from the later', () => {
  const last = new Date(1_000);
  assert.deepEqual(runtimeStartupStage({ lastTurnAt: last, cut: null, turn: null }), { stage: 'engine', from: 1_000 });
  assert.deepEqual(
    runtimeStartupStage({ lastTurnAt: last, cut: null, turn: { status: 'PENDING', deliveredAt: null } }),
    { stage: 'checkout', from: 1_000 },
  );
  assert.deepEqual(
    runtimeStartupStage({ lastTurnAt: last, cut: null, turn: { status: 'IN_FLIGHT', deliveredAt: new Date(4_000) } }),
    { stage: 'engine', from: 4_000 },
  );
  assert.deepEqual(
    runtimeStartupStage({ lastTurnAt: last, cut: null, turn: { status: 'IN_FLIGHT', deliveredAt: new Date(500) } }),
    { stage: 'engine', from: 1_000 },
  );
  assert.equal(
    runtimeStartupStage({ lastTurnAt: last, cut: { at: new Date(2_000), turnDeliveredAt: null }, turn: null }),
    null,
  );
});
