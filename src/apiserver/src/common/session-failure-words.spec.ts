import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sessionFailureWords } from './session-failure-words';

const NOW = new Date('2026-12-30T09:00:00Z');
const key = { label: 'Company gateway', slug: 'company-gateway' };
const db = {
  modelProvider: { findUnique: async () => key, findFirst: async () => key },
  user: { findUnique: async () => ({ role: 'MEMBER' }) },
} as never;

test('the words and the wait follow the language', async () => {
  const row = { ownerId: 'owner', provider: 'company-gateway', engine: 'claude', failureCode: 'UNCLASSIFIED', failureKind: 'USAGE_LIMIT', error: "You've hit your 5-hour limit" };
  const limited = (minutes: number) => sessionFailureWords(db, { ...row, retryAt: new Date(NOW.getTime() + minutes * 60_000) }, 'zh-Hans', NOW);
  assert.equal((await limited(190)).retrying, '约 3 小时后');
  assert.equal((await limited(0)).retrying, '约 1 分钟后');
  const { title, body } = await limited(20);
  assert.match(title, /^失败 · /);
  assert.match(body, /Company gateway.*重试时间：约 20 分钟后。$/);
  assert.equal((await sessionFailureWords(db, { ...row, retryAt: null }, 'zh-Hans', NOW)).retrying, null);
});
