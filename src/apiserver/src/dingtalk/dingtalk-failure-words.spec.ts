import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainReason } from '../common/session-failure-words';
import { dingtalkFailureWords } from './dingtalk-failure-words';

const OVERDUE = 'Failed to authenticate. API Error: 401 {"code":401,"msg":"account overdue bills","request_id":"r-1"}';
const NOW = new Date('2026-12-30T09:00:00Z');
const key = { label: 'Company gateway', slug: 'company-gateway' };
const db = {
  modelProvider: { findUnique: async () => key, findFirst: async () => key },
  user: { findUnique: async () => ({ role: 'MEMBER' }) },
} as never;
const words = (over: Record<string, unknown>, showOrbit = true) => dingtalkFailureWords(
  db, '01a2c50d-87b6-74f9-82a9-4333dcb2c89a',
  { ownerId: 'owner', retryAt: null, provider: 'company-gateway', engine: 'claude', failureCode: 'UNCLASSIFIED', ...over }, showOrbit, NOW,
);

test('plainReason: the message of a JSON error, also one cut short; any other text as it is', () => {
  assert.equal(plainReason(OVERDUE), 'account overdue bills');
  assert.equal(plainReason('API Error: 400 {"error":{"type":"x","message":"say \\"please\\""},"id'), 'say "please"');
  assert.equal(plainReason('engine exited'), 'engine exited');
  assert.equal(plainReason(null), null);
});

test('an account that must be paid is named, in plain words, whichever kind the runner gave it', async () => {
  for (const failureKind of ['ACCOUNT_ACTION_REQUIRED', 'CREDENTIAL_REFUSED']) {
    const { direct, group } = await words({ failureKind, failureSaid: OVERDUE, error: OVERDUE });
    assert.equal(direct, 'Failed · Company gateway account needs attention\n\nCompany gateway said: "account overdue bills". '
      + 'Fix it in your Company gateway account, then retry. Or choose another model for new sessions in Settings → Integrations → DingTalk.');
    assert.match(group, /^This run failed\.\n\n\[Open the session\]\(.*\/sessions\/\w+\)$/);
    assert.doesNotMatch(group, /gateway|overdue|account/i);
  }
});

test('a retry on its way says when, and a failure nothing explains still says so', async () => {
  const limited = await words({ failureKind: 'USAGE_LIMIT', error: "You've hit your 5-hour limit", retryAt: new Date('2026-12-30T12:10:00Z') });
  assert.equal(limited.direct, 'Failed · 5-hour limit reached\n\nThe limit on Company gateway is used up. Trying again in about 3 hr.');
  assert.match(limited.group, /^This run hit a problem\. It will be tried again in about 3 hr\.\n/);
  assert.equal((await words({ error: null }, false)).group, 'This run failed.', 'no link while Orbit is hidden');
  assert.equal((await words({ error: null })).direct, 'This run failed\n\nNo reason was recorded.');
});
