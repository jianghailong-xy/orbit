import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PreviewRateLimiter } from './preview-rate-limiter';

const NOW = 1_000;
const tooMany = (take: () => void) => assert.throws(take, (error: { getStatus?: () => number }) => {
  assert.equal(error.getStatus?.(), 429);
  return true;
});

test('a permanent App serves 3,000 requests across visitors in one minute, then refuses the App', () => {
  const limits = new PreviewRateLimiter();
  for (let i = 0; i < 3_000; i += 1) limits.take('app.preview.invalid', `visitor-${i % 6}`, true, NOW);
  tooMany(() => limits.take('app.preview.invalid', 'visitor-6', true, NOW));
});

test('thousands of requests refused to one visitor spend none of another visitor’s App budget', () => {
  const limits = new PreviewRateLimiter();
  for (let i = 0; i < 4_000; i += 1) {
    if (i < 600) limits.take('app.preview.invalid', 'visitor-one', true, NOW);
    else tooMany(() => limits.take('app.preview.invalid', 'visitor-one', true, NOW));
  }
  limits.take('app.preview.invalid', 'visitor-two', true, NOW);
});

test('timed public routes keep the 120-per-App and 240-per-visitor budgets', () => {
  const byApp = new PreviewRateLimiter();
  for (let i = 0; i < 120; i += 1) byApp.take('timed.preview.invalid', `visitor-${i % 2}`, false, NOW);
  tooMany(() => byApp.take('timed.preview.invalid', 'visitor-new', false, NOW));

  const byVisitor = new PreviewRateLimiter();
  for (let i = 0; i < 240; i += 1) byVisitor.take(`timed-${i % 2}.preview.invalid`, 'visitor-one', false, NOW);
  tooMany(() => byVisitor.take('timed-new.preview.invalid', 'visitor-one', false, NOW));
  byVisitor.take('timed-new.preview.invalid', 'visitor-two', false, NOW);
});
