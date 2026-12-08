import assert from 'node:assert/strict';
import test from 'node:test';

import { Prisma } from '@prisma/client';
import { runnerSubagentSlots } from '../common/session-tree-sql';
import { queuedGateLateral } from '../sessions/queued-gate';
import { queuedReasonSql } from '../sessions/queued-reason-sql';
import {
  BACKGROUND_JOB_SESSIONS_MAX,
  runningSessionCounts,
  sanitizeSubagentSlots,
} from './runner-background-holders';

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

test('queued reason and lateral gate include runner_presence.subagent_slots', () => {
  const frag = runnerSubagentSlots(Prisma.sql`r.id`);
  assert.match(frag.sql, /"subagent_slots"/);
  assert.match(queuedReasonSql().sql, /"subagent_slots"/);
  assert.match(queuedGateLateral().sql, /"subagent_slots"/);
});
