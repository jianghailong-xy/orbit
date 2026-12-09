/**
 * This month's core-hours by UTC day (sandbox-usage.ts), for the day chart of Settings → Sandboxes: a run is split at
 * each midnight as it is at a month's end, only this month's days are listed, a day counts each sandbox that ran in it
 * once, and the days add up to the month.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sandboxUsage } from './sandbox-usage';

const run = (sandboxId: string, cpu: number, startedAt: string, endedAt: string | null) => ({
  sandboxId,
  cpu,
  startedAt: new Date(startedAt),
  endedAt: endedAt === null ? null : new Date(endedAt),
});

test('this month by UTC day: split at midnight, last month left out, each sandbox counted once a day', () => {
  const usage = sandboxUsage(
    [
      // Two cores from 22:00 on November 30 to 02:00 on December 1: only December's two hours are a December day.
      run('a', 2000, '2026-11-30T22:00:00.000Z', '2026-12-01T02:00:00.000Z'),
      // One core across midnight, December 2 to 3.
      run('a', 1000, '2026-12-02T23:00:00.000Z', '2026-12-03T01:30:00.000Z'),
      // Another sandbox the same December 3, and one still going on the 4th.
      run('b', 500, '2026-12-03T10:00:00.000Z', '2026-12-03T12:00:00.000Z'),
      run('b', 4000, '2026-12-04T03:00:00.000Z', null),
    ],
    new Date('2026-12-04T04:30:00.000Z'),
  );
  assert.deepEqual(usage.days, [
    { day: '2026-12-01', coreHours: 4, sandboxes: 1 },
    { day: '2026-12-02', coreHours: 1, sandboxes: 1 },
    { day: '2026-12-03', coreHours: 2.5, sandboxes: 2 },
    { day: '2026-12-04', coreHours: 6, sandboxes: 1 },
  ]);
  assert.equal(
    usage.days.reduce((sum, day) => sum + day.coreHours, 0),
    usage.months[0].coreHours,
    'the days add up to the month',
  );
  assert.deepEqual(usage.months.map((month) => [month.month, month.coreHours]), [['2026-12', 13.5], ['2026-11', 4]]);
  assert.deepEqual(usage.months[0].days, usage.days, 'current month days mirror top-level days');
  assert.deepEqual(usage.months[1].days, [
    { day: '2026-11-30', coreHours: 4, sandboxes: 1 },
  ], 'earlier month carries its own UTC day breakdown');
});

test('a month with no run yet has no day, while earlier months keep theirs', () => {
  const usage = sandboxUsage([run('a', 1000, '2026-11-10T10:00:00.000Z', '2026-11-10T11:00:00.000Z')], new Date('2026-12-01T00:10:00.000Z'));
  assert.deepEqual(usage.days, []);
  assert.deepEqual(usage.months[0].days, []);
  assert.equal(usage.months[0].coreHours, 0);
  assert.deepEqual(usage.months[1].days, [{ day: '2026-11-10', coreHours: 1, sandboxes: 1 }]);
});
