import assert from 'node:assert/strict';
import { beforeEach, test, type TestContext } from 'node:test';

import { loopTicks, resetBackgroundLoopMetrics } from '../common/background-loop-metrics';
import { LandingCandidateService, POLICY_GATE_ORPHAN_REAPER_TICK_MS } from './landing-candidate.service';

/**
 * The landing-candidate reaper's timer, as its loop metrics report it (common/background-loop-metrics.ts): one firing
 * is one tick, whose items are the candidates its four scans read. What each scan does with a candidate is
 * `landing-candidate-lifecycle.pg.spec.ts`.
 */

beforeEach(() => resetBackgroundLoopMetrics());

function reaper(t: TestContext, over: { readFails?: boolean } = {}) {
  const timers = new Map<number, () => void>();
  t.mock.method(globalThis, 'setInterval', (run: () => void, ms: number) => {
    timers.set(ms, run);
    return { unref: () => undefined };
  });
  const now = new Date();
  const prisma = {
    $queryRaw: async () => [],
    projectLandingCandidate: {
      findMany: async ({ where }: { where: { state?: unknown } }) => {
        if (typeof where.state === 'string') return [];
        if (over.readFails) throw new Error('the database went away');
        // Two candidates that have only just entered planning: read, and inside their grace.
        return ['c-1', 'c-2'].map((id) => ({
          id, projectId: 'p', ownerId: 'o', landingId: `l-${id}`, state: 'PLANNING', policySessionId: null, createdAt: now,
        }));
      },
    },
    projectIntegrationJob: { findMany: async () => [] },
    projectLandingPlan: { findMany: async () => [] },
    projectLandingPlanStep: { findMany: async () => [] },
    landingHold: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
  };
  const service = new LandingCandidateService(
    prisma as never, { endSettledGateSessions: async () => 0 } as never, { idleVerifierSessionIds: async () => [] } as never,
  );
  const warned: string[] = [];
  (service as unknown as { logger: unknown }).logger = {
    log: () => undefined, error: () => undefined, warn: (message: string) => warned.push(message),
  };
  service.onModuleInit();
  const fire = async () => {
    timers.get(POLICY_GATE_ORPHAN_REAPER_TICK_MS)!();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { fire, warned };
}

function ticks() {
  const { count, items, failed } = loopTicks('landing_candidate_reaper');
  return { count, items, failed };
}

test('one firing of the timer is one tick, its items the candidates read', async (t) => {
  const { fire, warned } = reaper(t);
  await fire();
  assert.deepEqual(warned, []);
  assert.deepEqual(ticks(), { count: 1, items: 2, failed: 0 });
});

test('a tick whose scan throws is a failed tick, logged as it was, and the next one runs', async (t) => {
  const { fire, warned } = reaper(t, { readFails: true });
  await fire();
  assert.deepEqual(warned, ['landing candidate reaper failed: the database went away']);
  await fire();
  assert.deepEqual(ticks(), { count: 2, items: 0, failed: 2 });
});
