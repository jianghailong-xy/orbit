import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import {
  BACKGROUND_LOOPS,
  LOOP_DURATION_BUCKETS_SECONDS,
  loopTicks,
  renderBackgroundLoopMetrics,
  resetBackgroundLoopMetrics,
  timeLoopTick,
} from './background-loop-metrics';

/**
 * What the registry counts and how it is written out. That each loop reports its own ticks is held beside each loop's
 * own spec.
 */

beforeEach(() => resetBackgroundLoopMetrics());

const line = (name: string): string | undefined =>
  renderBackgroundLoopMetrics().split('\n').find((l) => l.startsWith(`${name} `));

test('the set of loops is closed, and every one of them is rendered from zero', () => {
  assert.deepEqual([...BACKGROUND_LOOPS], [
    'reaper_sweep', 'task_reconcile', 'auto_retry', 'landing_candidate_reaper', 'project_rollup_rebuild', 'open_list_hints',
    'owner_request_hints', 'sandbox_exec_settle', 'managed_runner_worker', 'sandbox_worker', 'watch_evaluator',
  ]);
  for (const loop of BACKGROUND_LOOPS) {
    assert.equal(line(`orbit_background_loop_tick_duration_seconds_count{loop="${loop}"}`)?.split(' ')[1], '0');
    assert.equal(line(`orbit_background_loop_items_total{loop="${loop}"}`)?.split(' ')[1], '0');
    assert.equal(line(`orbit_background_loop_failed_ticks_total{loop="${loop}"}`)?.split(' ')[1], '0');
  }
});

test('a tick records its duration in cumulative buckets and its items, and hands its result back', async () => {
  const answer = await timeLoopTick('auto_retry', async (tick) => {
    tick.handled(2);
    tick.handled(3);
    await new Promise((resolve) => setTimeout(resolve, 30));
    return 'done';
  });
  assert.equal(answer, 'done');
  const { count, sum, items, failed } = loopTicks('auto_retry');
  assert.deepEqual({ count, items, failed }, { count: 1, items: 5, failed: 0 });
  assert.ok(sum > 0.02 && sum < 60, `seconds, not milliseconds: ${sum}`);

  const buckets = [...LOOP_DURATION_BUCKETS_SECONDS.map(String), '+Inf'].map((le) =>
    Number(line(`orbit_background_loop_tick_duration_seconds_bucket{loop="auto_retry",le="${le}"}`)?.split(' ')[1]));
  assert.equal(buckets[0], 0, 'a 30 ms tick is past the 5 ms bound');
  assert.equal(buckets.at(-1), 1);
  assert.deepEqual(buckets, [...buckets].sort((a, b) => a - b), 'the buckets are cumulative');
  assert.equal(loopTicks('watch_evaluator').count, 0, "no other loop's series moved");
});

test('a tick that throws is recorded, keeps the items it had counted, and still throws the same error', async () => {
  const error = new Error('the database went away');
  await assert.rejects(
    timeLoopTick('watch_evaluator', async (tick) => {
      tick.handled(4);
      throw error;
    }),
    (thrown) => thrown === error,
  );
  const { count, items, failed } = loopTicks('watch_evaluator');
  assert.deepEqual({ count, items, failed }, { count: 1, items: 4, failed: 1 });
});

test('a tick whose passes failed and were caught is one failed tick, however many did', async () => {
  await timeLoopTick('task_reconcile', async (tick) => {
    tick.failed();
    tick.failed();
  });
  const { count, failed } = loopTicks('task_reconcile');
  assert.deepEqual({ count, failed }, { count: 1, failed: 1 });
});
