/**
 * This month's core-hours by day (sandbox-usage.ts), for the day chart of Settings → Sandboxes: a run is split at
 * each midnight as it is at a month's end, only this month's days are listed, a day counts each sandbox that ran in it
 * once, and the days add up to the month.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isTimeZone, sandboxMonthUsageByAccount, sandboxUsage, sandboxUsageByKind } from './sandbox-usage';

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

test('Admin → Users: each account\'s core-hours this month, clipped at the month\'s start, a run still going up to now', () => {
  const at = (accountId: string, r: ReturnType<typeof run>) => ({ ...r, accountId });
  const usage = sandboxMonthUsageByAccount(
    [
      // Two cores from 22:00 on November 30 to 02:00 on December 1: only December's two hours, 4 core-hours.
      at('u1', run('a', 2000, '2026-11-30T22:00:00.000Z', '2026-12-01T02:00:00.000Z')),
      // One core still going since 01:30 on the 4th: three hours up to now.
      at('u2', run('b', 1000, '2026-12-04T01:30:00.000Z', null)),
      // November only: u3 used nothing this month and is not listed.
      at('u3', run('c', 4000, '2026-11-10T00:00:00.000Z', '2026-11-10T01:00:00.000Z')),
    ],
    new Date('2026-12-04T04:30:00.000Z'),
  );
  assert.equal(usage.month, '2026-12');
  assert.deepEqual(usage.accounts, [
    { userId: 'u1', coreHours: 4 },
    { userId: 'u2', coreHours: 3 },
  ]);
});

test("the reader's time zone: days and months split at its own midnights", () => {
  const runs = [
    // Shanghai is UTC+8: 15:00Z on November 30 is 23:00 there, and 17:00Z is 01:00 on December 1.
    run('a', 1000, '2026-11-30T15:00:00.000Z', '2026-11-30T17:00:00.000Z'),
    // 20:00Z on December 16 is 04:00 on December 17 in Shanghai: a UTC December 16 run is a local December 17 one.
    run('b', 2000, '2026-12-16T20:00:00.000Z', '2026-12-16T21:00:00.000Z'),
  ];
  const now = new Date('2026-12-16T22:30:00.000Z');
  const local = sandboxUsage(runs, now, 'Asia/Shanghai');
  assert.deepEqual(local.days, [
    { day: '2026-12-01', coreHours: 1, sandboxes: 1 },
    { day: '2026-12-17', coreHours: 2, sandboxes: 1 },
  ]);
  assert.deepEqual(local.months.map((month) => [month.month, month.coreHours]), [['2026-12', 3], ['2026-11', 1]]);
  assert.deepEqual(local.months[1].days, [{ day: '2026-11-30', coreHours: 1, sandboxes: 1 }]);

  const utc = sandboxUsage(runs, now);
  assert.deepEqual(utc.days, [{ day: '2026-12-16', coreHours: 2, sandboxes: 1 }], 'without a zone, UTC days as before');
  assert.deepEqual(utc.months.map((month) => [month.month, month.coreHours]), [['2026-12', 2], ['2026-11', 2]]);
});

test('a day the clocks change in is as long as it was: 23 hours in spring, 25 in autumn', () => {
  // New York sprang forward on 2026-03-08 and falls back on 2026-11-01.
  const usage = sandboxUsage(
    [
      run('a', 1000, '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z'),
      run('b', 1000, '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'),
    ],
    new Date('2026-11-05T00:00:00.000Z'),
    'America/New_York',
  );
  assert.deepEqual(usage.days, [{ day: '2026-11-01', coreHours: 25, sandboxes: 1 }]);
  assert.deepEqual(usage.months.find((month) => month.month === '2026-03')?.days, [{ day: '2026-03-08', coreHours: 23, sandboxes: 1 }]);
});

test('by type: every type has its own months and days, and they add up to the account', () => {
  const of = (kind: 'LINUX' | 'ANDROID' | 'WINDOWS' | 'MACOS', r: ReturnType<typeof run>) => ({ ...r, kind });
  const runs = [
    // Across the month's end in Shanghai (16:00Z), and across a midnight there.
    of('LINUX', run('a', 2000, '2026-11-30T15:00:00.000Z', '2026-11-30T17:00:00.000Z')),
    of('MACOS', run('b', 4000, '2026-12-02T15:30:00.000Z', '2026-12-02T16:30:00.000Z')),
    of('LINUX', run('c', 500, '2026-12-02T10:00:00.000Z', '2026-12-02T12:00:00.000Z')),
    of('WINDOWS', run('d', 4000, '2026-11-10T00:00:00.000Z', '2026-11-10T01:00:00.000Z')),
    of('MACOS', run('e', 4000, '2026-12-04T03:00:00.000Z', null)),
  ];
  const now = new Date('2026-12-04T04:30:00.000Z');
  const byKind = sandboxUsageByKind(runs, now, 'Asia/Shanghai');
  assert.deepEqual(byKind, {
    LINUX: [
      { month: '2026-12', coreHours: 3, days: [{ day: '2026-12-01', coreHours: 2, sandboxes: 1 }, { day: '2026-12-02', coreHours: 1, sandboxes: 1 }] },
      { month: '2026-11', coreHours: 2, days: [{ day: '2026-11-30', coreHours: 2, sandboxes: 1 }] },
    ],
    // A type with no usage still has the current month, at zero.
    ANDROID: [{ month: '2026-12', coreHours: 0, days: [] }],
    WINDOWS: [
      { month: '2026-12', coreHours: 0, days: [] },
      { month: '2026-11', coreHours: 4, days: [{ day: '2026-11-10', coreHours: 4, sandboxes: 1 }] },
    ],
    MACOS: [{
      month: '2026-12',
      coreHours: 10,
      days: [{ day: '2026-12-02', coreHours: 2, sandboxes: 1 }, { day: '2026-12-03', coreHours: 2, sandboxes: 1 }, { day: '2026-12-04', coreHours: 6, sandboxes: 1 }],
    }],
  });

  const account = sandboxUsage(runs, now, 'Asia/Shanghai');
  const months = Object.values(byKind).flat();
  for (const { month, coreHours, days } of account.months) {
    assert.equal(months.filter((m) => m.month === month).reduce((sum, m) => sum + m.coreHours, 0), coreHours, month);
    for (const { day, coreHours: used } of days) {
      assert.equal(months.flatMap((m) => m.days).filter((d) => d.day === day).reduce((sum, d) => sum + d.coreHours, 0), used, day);
    }
  }

  // A hosted service is in the account's figure and in no type.
  const service = { serviceId: 's', cpu: 1000, startedAt: new Date('2026-12-04T01:30:00.000Z'), endedAt: null };
  assert.equal(sandboxUsage(runs, now, 'Asia/Shanghai', [service]).months[0].coreHours, account.months[0].coreHours + 3);
});

test('isTimeZone knows IANA zones and nothing else', () => {
  assert.equal(isTimeZone('Asia/Shanghai'), true);
  assert.equal(isTimeZone('UTC'), true);
  assert.equal(isTimeZone('Not/AZone'), false);
});
