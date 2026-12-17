/**
 * A runner with drive handles holding bytes no commit has taken is not idle, so it is neither drained nor
 * confirmed into a sleep (docs/drive-technical-design.md §8.1).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { noUserWork, sanitizeManagedWorkload, workloadIdle } from './managed-runner-sleep';

const IDLE = { activeTurns: 0, backgroundJobs: 0, operations: 0, unflushedEvents: 0, idleSeconds: 900 };

test('an unflushed drive write keeps a runner from sleeping', () => {
  const busy = sanitizeManagedWorkload({ ...IDLE, driveWrites: 2 });
  assert.equal(busy?.driveWrites, 2);
  assert.equal(workloadIdle(busy!), false);
  const flushed = sanitizeManagedWorkload({ ...IDLE, driveWrites: 0 });
  assert.equal(workloadIdle(flushed!), true);
});

test('a runner that reports no drive writes is idle as before, and a malformed count is no report', () => {
  assert.equal(workloadIdle(sanitizeManagedWorkload(IDLE)!), true);
  assert.equal(sanitizeManagedWorkload({ ...IDLE, driveWrites: -1 }), null);
  assert.equal(sanitizeManagedWorkload({ ...IDLE, driveWrites: 'x' }), null);
});

test('the runner\'s own upkeep (a dedupe pass) is carried apart from its users\' work', () => {
  const upkeep = sanitizeManagedWorkload({ ...IDLE, maintenance: 1 });
  assert.equal(upkeep?.maintenance, 1);
  assert.equal(workloadIdle(upkeep!), false, 'an idle sleep waits for it');
  assert.equal(noUserWork(upkeep!), true, 'a sleep already asked for does not');
  assert.equal(sanitizeManagedWorkload(IDLE)?.maintenance, undefined, 'a runner that does not say it reports none');
  for (const busy of [{ activeTurns: 1 }, { backgroundJobs: 1 }, { operations: 1 }, { unflushedEvents: 1 }, { driveWrites: 1 }]) {
    assert.equal(noUserWork(sanitizeManagedWorkload({ ...IDLE, maintenance: 1, ...busy })!), false, JSON.stringify(busy));
  }
  assert.equal(sanitizeManagedWorkload({ ...IDLE, maintenance: -1 }), null);
  assert.equal(sanitizeManagedWorkload({ ...IDLE, maintenance: 'x' }), null);
});
