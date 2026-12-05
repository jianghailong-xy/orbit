/**
 * The scheduled run card is read off the block the run was handed (@orbit/shared parseScheduledRunBlock), and that
 * block is written here (schedule-run-block.ts scheduledRunTurn). Each case writes a block with the real writer and
 * reads it back, so a change to the block's wording that the reader does not follow goes red here instead of turning a
 * run's card back into the owner's bubble.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseScheduledRunBlock } from '@orbit/shared';

import { RUN_BLOCK_MAX_FINDINGS, scheduledRunTurn, type RunBlockInput } from './schedule-run-block';

const base: RunBlockInput = {
  runNumber: 17,
  title: '[EU-TTP] app_id=55 "ready" check',
  intent: 'Create scheduled tasks separately for US_TTP, EU_TTP, and SG with app_id = 55 — EU_TTP one',
  prompt: '【定时专检】\n只查 EU-TTP。\n\n- event 是主判据',
  timezone: 'Asia/Singapore',
  plannedAt: new Date('2026-12-04T10:00:00Z'),
  startedAt: new Date('2026-12-04T10:00:02Z'),
  lastRun: { state: 'NO_CHANGE', endedAt: new Date('2026-12-03T10:04:00Z') },
  findings: [
    { key: 'olap-ready:euttp:app55:2026-11-17', firstSeenAt: null },
    { key: 'olap-ready:euttp:app55:20261125', firstSeenAt: new Date('2026-11-25T17:00:00Z') },
  ],
  note: '读数来源与时刻：\n1) EU 的 olap_info 直读 @10:03Z。\n小结：本轮正常。',
  accessLevel: 'OPEN_PR',
};

test('a timed run reads back as what it was handed', () => {
  assert.deepEqual(parseScheduledRunBlock(scheduledRunTurn(base)), {
    runNumber: 17,
    title: '[EU-TTP] app_id=55 "ready" check',
    trigger: 'SCHEDULED',
    plannedLocal: '18:00 Asia/Singapore',
    intent: base.intent,
    lastRun: { state: 'NO_CHANGE', date: '2026-12-03' },
    reported: [
      { key: 'olap-ready:euttp:app55:2026-11-17', firstReported: null },
      // Its first report is read in the schedule's zone: 17:00Z is the 26th in Singapore.
      { key: 'olap-ready:euttp:app55:20261125', firstReported: '2026-11-26' },
    ],
    reportedMore: 0,
    note: base.note,
    accessLevel: 'OPEN_PR',
    firing: null,
    prompt: base.prompt,
  });
});

test('a first run, with nothing reported and no note, on LAND', () => {
  const card = parseScheduledRunBlock(scheduledRunTurn({ ...base, lastRun: null, findings: [], note: null, accessLevel: 'LAND' }));
  assert.equal(card?.lastRun, null);
  assert.deepEqual(card?.reported, []);
  assert.equal(card?.note, null);
  assert.equal(card?.accessLevel, 'LAND');
  assert.equal(card?.prompt, base.prompt);
});

test('keys past the block\'s limit are counted', () => {
  const findings = Array.from({ length: RUN_BLOCK_MAX_FINDINGS + 3 }, (_, i) => ({ key: `k${i}`, firstSeenAt: null }));
  const card = parseScheduledRunBlock(scheduledRunTurn({ ...base, findings }));
  assert.equal(card?.reported.length, RUN_BLOCK_MAX_FINDINGS);
  assert.equal(card?.reportedMore, 3);
});

test('a condition run reads its firing, past a repeat, its samples and its diagnostic commands', () => {
  const card = parseScheduledRunBlock(scheduledRunTurn({
    ...base,
    firing: {
      text: 'Raw used above 90%', unit: '%', at: new Date('2026-12-04T10:00:00Z'), value: 90.4,
      since: new Date('2026-12-04T09:50:00Z'),
      samples: [{ at: new Date('2026-12-04T10:00:00Z'), value: 90.4, outcome: 'VALUE' }],
      repeat: { firstFiredAt: new Date('2026-12-04T08:00:00Z'), runsSince: 2 },
    },
    diagnosticCommands: ['ceph df'],
  }));
  assert.equal(card?.trigger, 'CONDITION');
  assert.deepEqual(card?.firing, { condition: 'Raw used above 90%', reading: '90.4%', held: '10 min' });
  assert.equal(card?.intent, base.intent);
  assert.equal(card?.accessLevel, 'OPEN_PR');
});

test('a run with no prompt after its block, and text that is not a block', () => {
  assert.equal(parseScheduledRunBlock(scheduledRunTurn({ ...base, prompt: '' }))?.prompt, '');
  assert.equal(parseScheduledRunBlock('please check app 55'), null);
  assert.equal(parseScheduledRunBlock('<scheduled-run>\n  Run seventeen\n</scheduled-run>\nx'), null);
});
