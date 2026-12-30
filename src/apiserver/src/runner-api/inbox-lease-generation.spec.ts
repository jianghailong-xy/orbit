import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { RunStatus } from '@orbit/shared';
import { isReleasedStatus } from '../common/session-release';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import { RUNNER_NOT_ADDED_ERROR, RUNNER_NOT_OPENED_ERROR } from '../runners/added-runner';
import { RunnerApiController } from './runner-api.controller';
import { turnStateOfWord } from '../sessions/session-turn-state';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const RUNNER_ID = '22222222-2222-4222-8222-222222222222';
const GENERATION = '33333333-3333-4333-8333-333333333333';

type Dequeue = (sessionId: string, runnerId: string, leaseGeneration: string) => Promise<unknown>;

function harness(
  owned: boolean,
  activeGeneration: string | null = GENERATION,
  registered = true,
  status: RunStatus = RunStatus.RUNNING,
  generationOwnerMatches = true,
) {
  const rawCalls: unknown[][] = [];
  const tx = {
    $queryRaw: async (...args: unknown[]) => {
      rawCalls.push(args);
      const sql = renderRawQuery(args).text;
      if (/SELECT id, "inbox_lease_generation"[\s\S]*FROM "session"/.test(sql)) {
        return owned
          ? [{
              id: SESSION_ID,
              inboxLeaseGeneration: activeGeneration,
              inboxLeaseOwner: GENERATION,
              status,
              turnState: turnStateOfWord(status),
              // A terminal row carries its release column (session_release_fact_chk).
              ...(isReleasedStatus(status) ? { finishedAt: new Date() } : {}),
            }]
          : [];
      }
      if (/FROM "inbox_lease_generation"/.test(sql)) {
        return registered && generationOwnerMatches ? [{ generation: GENERATION }] : [];
      }
      return [];
    },
  };
  const prisma = {
    $transaction: async (fn: (transaction: typeof tx) => Promise<unknown>) => fn(tx),
  } as never;
  const controller = new RunnerApiController(prisma, {} as never, {} as never, {} as never, {} as never, {} as never, { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never);
  return {
    dequeue: (controller as unknown as { dequeueTurn: Dequeue }).dequeueTurn.bind(controller),
    rawCalls,
  };
}

test('dequeue row-locks runner ownership and stamps the engine generation with the lease', async () => {
  const h = harness(true);

  assert.equal(await h.dequeue(SESSION_ID, RUNNER_ID, GENERATION), null);
  assert.equal(h.rawCalls.length, 4);

  const lockSQL = renderRawQuery(h.rawCalls[0]).text;
  assert.match(lockSQL, /"assigned_runner_id" = \?::uuid[\s\S]*FOR UPDATE/);
  // The word and the turn state read with the lock: the projector's SQL twin and the turn state (task T8).
  assert.match(lockSQL, /"inbox_lease_owner" AS "inboxLeaseOwner", session_legacy_status\("session"\."finished_at", "session"\."turn_state"/);
  assert.match(lockSQL, /AS "status", \(CASE WHEN "session"\."finished_at" IS NULL THEN "session"\."turn_state" END\) AS "turnState"/);
  // Every value it binds: this runner and the two reasons it may not take the work (runnerHoldSql), then the row it locks.
  assert.deepEqual(renderRawQuery(h.rawCalls[0]).values, [
    RUNNER_ID, RUNNER_ID, RUNNER_ID, RUNNER_NOT_OPENED_ERROR, RUNNER_NOT_ADDED_ERROR, SESSION_ID, RUNNER_ID,
  ]);

  const activeSQL = renderRawQuery(h.rawCalls[1]).text;
  assert.match(activeSQL, /FROM "inbox_lease_generation"/);
  assert.match(activeSQL, /"lease_owner" IS NOT DISTINCT FROM \?::uuid/);
  assert.match(activeSQL, /"retired_at" IS NULL/);

  const leaseCall = h.rawCalls.at(-1)!;
  const leaseSQL = renderRawQuery(leaseCall).text;
  assert.match(leaseSQL, /"lease_deadline_at" = now\(\) \+ \(\? \* interval '1 millisecond'\)/);
  assert.match(leaseSQL, /"lease_generation" = \?::uuid/);
  assert.ok(leaseCall.slice(1).includes(GENERATION));
});

test('an old long-poll generation cannot dequeue after release or replacement', async () => {
  const h = harness(true, '44444444-4444-4444-8444-444444444444');

  await assert.rejects(h.dequeue(SESSION_ID, RUNNER_ID, GENERATION), ConflictException);
  assert.equal(h.rawCalls.length, 1);
});

test('a non-current generation cannot self-activate through dequeue', async () => {
  const h = harness(true, null);

  await assert.rejects(h.dequeue(SESSION_ID, RUNNER_ID, GENERATION), ConflictException);
  assert.equal(h.rawCalls.length, 1);
});

test('a retired current generation cannot dequeue even while its tombstone remains current', async () => {
  const h = harness(true, GENERATION, false);

  await assert.rejects(h.dequeue(SESSION_ID, RUNNER_ID, GENERATION), ConflictException);
  assert.equal(h.rawCalls.length, 2);
});

test('a generation registered to another process owner cannot dequeue', async () => {
  const h = harness(true, GENERATION, true, RunStatus.RUNNING, false);

  await assert.rejects(h.dequeue(SESSION_ID, RUNNER_ID, GENERATION), ConflictException);
  assert.equal(h.rawCalls.length, 2);
});

test('terminal sessions fence inbox pollers before generation checks', async () => {
  for (const status of [RunStatus.SUCCEEDED, RunStatus.FAILED, RunStatus.CANCELLED]) {
    const h = harness(true, GENERATION, true, status);
    await assert.rejects(h.dequeue(SESSION_ID, RUNNER_ID, GENERATION), ConflictException);
    assert.equal(h.rawCalls.length, 1);
  }
});

test('dequeue cannot lease a turn after runner ownership changes', async () => {
  const h = harness(false);

  await assert.rejects(h.dequeue(SESSION_ID, RUNNER_ID, GENERATION), ForbiddenException);
  assert.equal(h.rawCalls.length, 1);
});

test('the route refuses a fetch that names no generation, before it reads anything', async () => {
  const h = harness(true);
  const controller = new RunnerApiController({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  await assert.rejects(controller.inbox({ id: RUNNER_ID }, SESSION_ID, undefined, '1'), BadRequestException);
  assert.equal(h.rawCalls.length, 0);
});
