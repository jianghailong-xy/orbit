/**
 * The one automatic retry of a fault of Orbit's own (harness-retry.ts): once, 30 seconds later, and only when nothing
 * had run in the turn the failure ended.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HARNESS_FAILURE_CODES } from '@orbit/shared';
import { HARNESS_RETRY_DELAY_MS, harnessRetryAt, harnessRetryDecides } from './harness-retry';

const NOW = new Date('2026-12-18T09:00:00.000Z');
const nothingRan = { code: 'ENGINE_START_TIMEOUT', nothingRan: true, attempts: 0 } as const;

test('a start timeout with nothing run is re-sent once, 30 seconds later', () => {
  assert.equal(HARNESS_RETRY_DELAY_MS, 30_000);
  assert.equal(harnessRetryAt(nothingRan, NOW)?.toISOString(), '2026-12-18T09:00:30.000Z');
  // The re-send spent the one attempt: the same failure of the retry arms nothing.
  assert.equal(harnessRetryAt({ ...nothingRan, attempts: 1 }, NOW), null);
});

test('a failure after anything ran is never re-sent, and neither is one nobody measured', () => {
  assert.equal(harnessRetryAt({ ...nothingRan, nothingRan: false }, NOW), null, 'a tool call or a reply ran');
  assert.equal(harnessRetryAt({ ...nothingRan, nothingRan: undefined }, NOW), null, 'the flag is missing');
  assert.equal(harnessRetryAt({ ...nothingRan, nothingRan: null }, NOW), null, 'the flag is missing');
});

test('every HARNESS code is this rule\'s but the two with a schedule of their own; no other failure is', () => {
  const own = ['RUNNER_LOST', 'NO_ANSWER'];
  for (const code of HARNESS_FAILURE_CODES) {
    assert.equal(harnessRetryDecides(code), !own.includes(code), code);
    assert.equal(harnessRetryAt({ ...nothingRan, code }, NOW) !== null, !own.includes(code), code);
  }
  for (const code of ['CHECK_MISMATCH', 'ENGINE_NOT_INSTALLED', 'UNCLASSIFIED', 'A_NEWER_CODE', '', null, undefined]) {
    assert.equal(harnessRetryDecides(code), false, String(code));
    assert.equal(harnessRetryAt({ ...nothingRan, code }, NOW), null, String(code));
  }
});
