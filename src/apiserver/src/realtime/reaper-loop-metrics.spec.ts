import assert from 'node:assert/strict';
import { beforeEach, test, type TestContext } from 'node:test';

import { loopTicks, resetBackgroundLoopMetrics } from '../common/background-loop-metrics';
import type { ControlPlaneLeader } from './control-plane-leader';
import { ReaperService } from './reaper.service';

/**
 * The reaper's two timers, as its loop metrics report them (common/background-loop-metrics.ts): the sweep counts the
 * held sessions it examined, the hourly purge the rows it deleted, and a process that does not hold the sweeps' lock
 * records no tick at all.
 */

const HELD = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

beforeEach(() => resetBackgroundLoopMetrics());

/** The reaper with its two timers in hand: `fire(ms)` runs the callback of the timer set at `ms`, and lets it finish. */
function reaper(t: TestContext, over: { leads?: boolean; readFails?: boolean; purgeFails?: boolean } = {}) {
  const timers = new Map<number, () => void>();
  t.mock.method(globalThis, 'setInterval', (run: () => void, ms: number) => {
    timers.set(ms, run);
    return { unref: () => undefined };
  });
  const prisma = {
    $transaction: async (run: (tx: unknown) => unknown) => run({ $queryRaw: async () => [] }),
    session: {
      findMany: async ({ where }: { where: { deletedAt?: unknown; finishedAt?: null } }) => {
        if (where.deletedAt) return [];
        if (over.readFails) throw new Error('the database went away');
        // Working sessions on a runner just heard from: examined, and left alone.
        return HELD.map((id) => ({
          id, taskId: null, assignedRunnerId: 'r', turnState: 'IN_FLIGHT', provider: 'claude', providerBuiltin: true,
          engine: 'claude', ownerId: 'o', runtimeSessionId: 'rt', lastTurnAt: new Date(), runClaimedAt: new Date(),
          cancelRequestedAt: null, endReason: null, task: null,
          assignedRunner: { status: 'ONLINE', lastHeartbeatAt: new Date(), presence: { lastBeatAt: new Date() } },
        }));
      },
      deleteMany: async () => ({ count: 3 }),
    },
    runnerLinkRevocation: {
      deleteMany: async () => {
        if (over.purgeFails) throw new Error('the database went away');
        return { count: 1 };
      },
    },
    apiserverProcess: { deleteMany: async () => ({ count: 2 }) },
    runnerMassDisconnect: { deleteMany: async () => ({ count: 0 }) },
  };
  const leader = over.leads === undefined
    ? undefined
    : ({ leads: () => over.leads, leadingSince: () => (over.leads ? Date.now() : null) } as unknown as ControlPlaneLeader);
  const service = new ReaperService(prisma as never, {} as never);
  if (leader) (service as unknown as { leader: ControlPlaneLeader }).leader = leader;
  const errors: string[] = [];
  (service as unknown as { log: unknown }).log = {
    log: () => undefined, warn: () => undefined, error: (message: string) => errors.push(message),
  };
  service.onModuleInit();
  const fire = async (ms: number) => {
    timers.get(ms)!();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { fire, errors, timers };
}

const SWEEP_MS = 30_000;
const PURGE_MS = 60 * 60_000;

function ticks() {
  const { count, items, failed } = loopTicks('reaper_sweep');
  return { count, items, failed };
}

test('a sweep is one tick, its items the held sessions it examined', async (t) => {
  const { fire, errors, timers } = reaper(t);
  assert.deepEqual([...timers.keys()], [SWEEP_MS, PURGE_MS], 'the two timers, at their intervals');
  await fire(SWEEP_MS);
  assert.deepEqual(errors, []);
  assert.deepEqual(ticks(), { count: 1, items: HELD.length, failed: 0 });
});

test('a purge is one tick, its items the rows it deleted', async (t) => {
  const { fire, errors } = reaper(t);
  await fire(PURGE_MS);
  assert.deepEqual(errors, []);
  assert.deepEqual(ticks(), { count: 1, items: 3 + 1 + 2, failed: 0 });
});

test('a sweep that throws, and a purge that fails, are failed ticks, logged as they were', async (t) => {
  const swept = reaper(t, { readFails: true });
  await swept.fire(SWEEP_MS);
  assert.deepEqual(swept.errors, ['sweep failed: the database went away']);
  assert.deepEqual(ticks(), { count: 1, items: 0, failed: 1 });

  t.mock.restoreAll();
  const purged = reaper(t, { purgeFails: true });
  await purged.fire(PURGE_MS);
  assert.deepEqual(purged.errors, ['runner link revocation purge failed: the database went away']);
  assert.deepEqual(ticks(), { count: 2, items: 3 + 2, failed: 2 }, 'the other purges went on');
});

test('a process that does not hold the lock records no tick', async (t) => {
  const { fire } = reaper(t, { leads: false });
  await fire(SWEEP_MS);
  await fire(PURGE_MS);
  assert.deepEqual(ticks(), { count: 0, items: 0, failed: 0 });
});
