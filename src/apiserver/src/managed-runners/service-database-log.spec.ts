/** When the owner is told that a database's log stays on the App's own disk (docs/cloud-services-design.md §9.10). */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedServiceDatabaseLog } from '@prisma/client';

import { lateSentence, type LogVisit } from './service-database-log';

const now = new Date('2026-12-28T09:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const REFUSED = 'They could not be copied: PUT wal answered 403.';

const told = (free: number, waiting: number, failure: string | null, behindMs = 2 * 60_000): boolean => {
  const log = { completeUntil: ago(behindMs), createdAt: ago(3_600_000) } as ManagedServiceDatabaseLog;
  const visit: LogVisit = { shipped: [], waiting, oldestAgeMs: 0, freeBytes: free * 1000, totalBytes: 1000 };
  return lateSentence(log, { runStartedAt: ago(3_600_000) }, visit, failure, now) !== null;
};

test('a storage that fails while many writes come in is told of from a half full disk on', () => {
  assert.equal(told(0.49, 9, REFUSED), true);
  assert.equal(told(0.51, 9, REFUSED), false);
  assert.equal(told(0.49, 1, REFUSED), false, 'one failed visit of a quiet database');
  assert.equal(told(0.49, 9, null), false, 'many writes that the storage takes');
});

test('with little of the disk left, one segment that cannot be sent is enough', () => {
  assert.equal(told(0.24, 1, REFUSED), true);
  assert.equal(told(0.24, 9, null), true);
  assert.equal(told(0.24, 1, null), false);
  assert.equal(told(0.24, 0, REFUSED), false);
});

test('more than 5 minutes behind is told whatever the disk', () => {
  assert.equal(told(0.9, 1, REFUSED, 5 * 60_000), false);
  assert.equal(told(0.9, 1, REFUSED, 5 * 60_000 + 1), true);
});
