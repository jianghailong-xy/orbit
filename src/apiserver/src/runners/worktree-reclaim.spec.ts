import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Runner } from '@prisma/client';
import { WORKTREE_RECLAIM_CAPABILITY, type WorktreeReclaimResult } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { RunnersService } from './runners.service';
import { readWorktreeReclaimResult } from './worktree-reclaim';
import { RunnerWorktreeReclaimController } from '../runner-api/runner-worktree-reclaim.controller';
import { RunnerApiController } from '../runner-api/runner-api.controller';

const OWNER = '11111111-1111-4111-8111-111111111111';
const RUNNER_ID = '22222222-2222-4222-8222-222222222222';
const OPERATION_ID = '33333333-3333-4333-8333-333333333333';

function pendingRow() {
  return {
    id: RUNNER_ID,
    ownerId: OWNER,
    status: 'ONLINE',
    lastHeartbeatAt: new Date() as Date | null,
    presence: { lastBeatAt: new Date(), lastHeardAt: new Date() } as { lastBeatAt: Date; lastHeardAt: Date } | null,
    capabilities: [WORKTREE_RECLAIM_CAPABILITY],
    worktreeReclaimId: null as string | null,
    worktreeReclaimStatus: null as string | null,
    worktreeReclaimIncludeIdle: null as boolean | null,
    worktreeReclaimAt: null as Date | null,
    worktreeReclaimResult: null as unknown,
  };
}

function serviceHarness() {
  const runner = pendingRow();
  const updates: Array<Record<string, unknown>> = [];
  const prisma = {
    runner: {
      findFirst: async ({ where }: { where: { ownerId: string } }) => where.ownerId === OWNER ? runner : null,
      updateMany: async ({ where, data }: { where: { ownerId: string; OR?: unknown }; data: Record<string, unknown> }) => {
        if (where.ownerId !== OWNER) return { count: 0 };
        if (where.OR && runner.worktreeReclaimStatus === 'pending') return { count: 0 };
        updates.push(data);
        Object.assign(runner, data);
        return { count: 1 };
      },
    },
  } as unknown as PrismaService;
  return { runner, updates, service: new RunnersService(prisma) };
}

test('owner-scoped reclaim request is capability gated and idempotent while pending', async () => {
  const h = serviceHarness();
  const first = await h.service.requestWorktreeReclaim(OWNER, RUNNER_ID, true);
  assert.equal(first.status, 'pending');
  assert.equal(first.includeIdle, true);
  assert.equal(h.runner.worktreeReclaimId, first.operationId);
  assert.equal(h.updates.length, 1);

  const again = await h.service.requestWorktreeReclaim(OWNER, RUNNER_ID, true);
  assert.deepEqual(again, first);
  assert.equal(h.updates.length, 1, 'an identical retry creates no second operation');
  await assert.rejects(() => h.service.requestWorktreeReclaim(OWNER, RUNNER_ID, false), /already running/);
  assert.equal(h.updates.length, 1);

  assert.deepEqual(await h.service.getWorktreeReclaim(OWNER, RUNNER_ID, first.operationId), first);
  await assert.rejects(() => h.service.getWorktreeReclaim(OWNER, RUNNER_ID, OPERATION_ID), /operation not found/);
  await assert.rejects(() => h.service.requestWorktreeReclaim('different-owner', RUNNER_ID, false), /runner not found/);
  assert.equal(h.updates.length, 1, 'a foreign owner writes nothing');
});

test('offline and older runners are refused before a request is stored', async () => {
  for (const mutate of [
    (runner: ReturnType<typeof pendingRow>) => { runner.lastHeartbeatAt = null; runner.presence = null; },
    (runner: ReturnType<typeof pendingRow>) => { runner.capabilities = []; },
  ]) {
    const h = serviceHarness();
    mutate(h.runner);
    await assert.rejects(() => h.service.requestWorktreeReclaim(OWNER, RUNNER_ID, false));
    assert.equal(h.updates.length, 0);
  }
});

test('orchestration authorization runs before any reclaim write', async () => {
  let writes = 0;
  const service = {
    requestWorktreeReclaim: async (ownerId: string, id: string, includeIdle: boolean) => {
      writes++;
      assert.equal(ownerId, OWNER);
      assert.equal(id, RUNNER_ID);
      assert.equal(includeIdle, true);
      return { operationId: OPERATION_ID, status: 'pending', includeIdle, requestedAt: new Date().toISOString() };
    },
  };
  const denied = new RunnerWorktreeReclaimController(service as never, {
    assert: async () => { throw new Error('orchestration denied'); },
  } as never);
  await assert.rejects(
    () => denied.request({ ownerId: OWNER } as Runner, 'session', 'token', RUNNER_ID, { includeIdle: true }),
    /orchestration denied/,
  );
  assert.equal(writes, 0);

  const allowed = new RunnerWorktreeReclaimController(service as never, { assert: async () => 'session' } as never);
  const answer = await allowed.request({ ownerId: OWNER } as Runner, 'session', 'token', RUNNER_ID, { includeIdle: true });
  assert.equal(answer.operationId, OPERATION_ID);
  assert.equal(writes, 1);
});

test('heartbeat dispatch is capability gated and runner results cannot overwrite another operation', async () => {
  const row = {
    ...pendingRow(),
    worktreeReclaimId: OPERATION_ID,
    worktreeReclaimStatus: 'pending',
    worktreeReclaimIncludeIdle: true,
    worktreeReclaimAt: new Date(),
  };
  const updates: Array<Record<string, unknown>> = [];
  const api = Object.create(RunnerApiController.prototype) as {
    prisma: unknown;
    drainWorktreeReclaimRequest: (id: string, capabilities: string[]) => Promise<unknown>;
    worktreeReclaimResult: (runner: { id: string }, result: WorktreeReclaimResult) => Promise<{ accepted: boolean }>;
  };
  api.prisma = {
    runner: {
      findUnique: async () => row,
      findFirst: async () => null,
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return { count: 0 };
      },
    },
  } as unknown as PrismaService;
  assert.equal(await api.drainWorktreeReclaimRequest(RUNNER_ID, []), undefined);
  assert.deepEqual(await api.drainWorktreeReclaimRequest(RUNNER_ID, [WORKTREE_RECLAIM_CAPABILITY]), {
    operationId: OPERATION_ID,
    includeIdle: true,
    requestedAt: row.worktreeReclaimAt.toISOString(),
  });

  const result: WorktreeReclaimResult = {
    operationId: OPERATION_ID,
    status: 'done',
    reclaimed: ['sess-ended'],
    reclaimedCount: 1,
    skipped: [{ id: 'sess-dirty', reason: 'dirty' }],
    skippedCount: 1,
    freeBytesBefore: 100,
    freeBytesAfter: 100,
    queuedBytes: 40,
  };
  assert.deepEqual(readWorktreeReclaimResult(result), result);
  assert.equal(readWorktreeReclaimResult({ ...result, reclaimedCount: 2 }), null);
  await assert.rejects(() => api.worktreeReclaimResult({ id: RUNNER_ID }, result), /operation not found/);
  assert.equal(updates.length, 1, 'the stale result attempted only its operation-scoped update');
});
