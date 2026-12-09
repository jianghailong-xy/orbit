import assert from 'node:assert/strict';
import { test } from 'node:test';

import { evidenceReminderDue, evidenceReminderKey } from './project-orphan-sweep.service';

/**
 * When the orphan sweep reminds a coordinator of evidence it holds
 * (docs/evidence-undecided-to-coordinator-design.md §3 D2): reminder n is due once the wait since
 * the pickup reaches window × 2^n, and one pass names only the latest one due.
 */
test('reminder n is due from window × 2^n after the pickup, and only the latest due one is named', () => {
  const takenAt = new Date('2026-12-03T00:00:00.000Z');
  const window = 7200;
  const at = (seconds: number) => evidenceReminderDue(takenAt, window, new Date(takenAt.getTime() + seconds * 1_000));
  assert.equal(at(0), null);
  assert.equal(at(window - 1), null);
  assert.equal(at(window), 0);
  assert.equal(at(2 * window - 1), 0);
  assert.equal(at(2 * window), 1);
  assert.equal(at(4 * window - 1), 1);
  assert.equal(at(4 * window), 2);
  assert.equal(at(5 * window), 2);
  assert.equal(at(64 * window), 6);
  // The design's count: with the 2 h default, seven reminders in the first week.
  assert.equal(at(7 * 24 * 3600), 6);
  // A clock read before the pickup is inside the first window.
  assert.equal(at(-60), null);
});

test('the ledger key names the revision and the reminder', () => {
  assert.equal(evidenceReminderKey('0190a1b2-0000-7000-8000-000000000001', 3), 'EVIDENCE_REMIND:0190a1b2-0000-7000-8000-000000000001:3');
});
