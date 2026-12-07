import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipResult, SUBAGENT_RESULT_SUMMARY_MAX, truncateResultSummary } from './subagent-run';
import { SUBAGENT_WAKE_RESULT_CAP } from './subagent-wake';

test('a SubAgent result up to 40,960 characters is kept and quoted whole', () => {
  assert.equal(SUBAGENT_RESULT_SUMMARY_MAX, 40_960);
  assert.equal(SUBAGENT_WAKE_RESULT_CAP, 40_960);
  const whole = 'x'.repeat(40_960);
  assert.equal(truncateResultSummary(whole), whole);
  assert.equal(clipResult(whole, SUBAGENT_WAKE_RESULT_CAP), whole);
});

test('a cut result fits the cap and says how long the whole result was', () => {
  const long = 'x'.repeat(52_311);
  const stored = truncateResultSummary(long)!;
  assert.equal(stored.length, SUBAGENT_RESULT_SUMMARY_MAX);
  const kept = stored.indexOf('…');
  assert.ok(stored.slice(0, kept) === 'x'.repeat(kept));
  assert.ok(
    stored.endsWith(`…\n\n[Result cut: the first ${kept.toLocaleString('en-US')} of 52,311 characters are shown.]`),
    stored.slice(kept),
  );
});
