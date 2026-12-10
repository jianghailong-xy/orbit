import assert from 'node:assert/strict';
import test from 'node:test';

import { Prisma } from '@prisma/client';
import { runnerQueuedSubagents, runnerSubagentSlots } from '../common/session-tree-sql';
import { queuedGateLateral } from '../sessions/queued-gate';
import { queuedReasonSql } from '../sessions/queued-reason-sql';
import {
  BACKGROUND_JOB_SESSIONS_MAX,
  QUEUED_SUBAGENT_RUNS_MAX,
  runningSessionCounts,
  sanitizeQueuedSubagentRunIds,
  sanitizeSubagentSlots,
} from './runner-background-holders';
import { uuidToBase62 } from '@orbit/shared';

test('sanitizeSubagentSlots accepts non-negative integers and clamps to the upper bound', () => {
  assert.equal(sanitizeSubagentSlots(undefined), 0);
  assert.equal(sanitizeSubagentSlots(null), 0);
  assert.equal(sanitizeSubagentSlots(-2), 0);
  assert.equal(sanitizeSubagentSlots(0), 0);
  assert.equal(sanitizeSubagentSlots(1.5), 0);
  assert.equal(sanitizeSubagentSlots('3'), 0);
  assert.equal(sanitizeSubagentSlots(3), 3);
  assert.equal(sanitizeSubagentSlots(BACKGROUND_JOB_SESSIONS_MAX + 100), BACKGROUND_JOB_SESSIONS_MAX);
});

test('runningSessionCounts adds subagentSlots only for online runners', async () => {
  const now = Date.now();
  const fakePrisma = {
    session: {
      groupBy: async () => [{ assignedRunnerId: 'r-online', _count: { _all: 1 } }],
    },
  };
  const counts = await runningSessionCounts(
    fakePrisma as never,
    [
      {
        id: 'r-online',
        status: 'ONLINE',
        presence: { lastBeatAt: new Date(now - 1_000), lastHeardAt: null, backgroundJobSessionIds: [], subagentSlots: 2 },
      },
      {
        id: 'r-subagents-only',
        status: 'ONLINE',
        presence: { lastBeatAt: new Date(now - 1_000), lastHeardAt: null, backgroundJobSessionIds: [], subagentSlots: 3 },
      },
      {
        id: 'r-offline',
        status: 'OFFLINE',
        presence: { lastBeatAt: new Date(now - 600_000), lastHeardAt: null, backgroundJobSessionIds: [], subagentSlots: 4 },
      },
    ],
    now,
  );
  assert.equal(counts.get('r-online'), 3, '1 active session + 2 subagent slots');
  assert.equal(counts.get('r-subagents-only'), 3, '0 active sessions + 3 subagent slots');
  assert.equal(counts.get('r-offline'), undefined, 'offline runner ignores stale subagentSlots');
});

test('queued reason and lateral gate include runner_presence.subagent_slots and queued_subagent_run_ids', () => {
  const frag = runnerSubagentSlots(Prisma.sql`r.id`);
  const qFrag = runnerQueuedSubagents(Prisma.sql`r.id`);
  assert.match(frag.sql, /"subagent_slots"/);
  assert.match(qFrag.sql, /"queued_subagent_run_ids"/);
  assert.match(queuedReasonSql().sql, /"subagent_slots"/);
  assert.match(queuedGateLateral().sql, /"subagent_slots"/);
  assert.match(queuedGateLateral().sql, /"queued_subagent_run_ids"/);
});

test('sanitizeQueuedSubagentRunIds preserves FIFO order, accepts UUID and base62, deduplicates, and caps length', () => {
  const u1 = '0195c0de-0000-7000-8000-000000000001';
  const u2 = '0195c0de-0000-7000-8000-000000000002';
  const u3 = '0195c0de-0000-7000-8000-000000000003';
  assert.deepEqual(sanitizeQueuedSubagentRunIds(undefined), []);
  assert.deepEqual(sanitizeQueuedSubagentRunIds('not-array'), []);
  assert.deepEqual(
    sanitizeQueuedSubagentRunIds([uuidToBase62(u2), 'bad-id', u1.toUpperCase(), u2, uuidToBase62(u3), 42]),
    [u2, u1, u3],
  );
  const many = Array.from({ length: QUEUED_SUBAGENT_RUNS_MAX + 10 }, (_, i) =>
    `0195c0de-0000-7000-8000-${String(i).padStart(12, '0')}`,
  );
  assert.equal(sanitizeQueuedSubagentRunIds(many).length, QUEUED_SUBAGENT_RUNS_MAX);
});
