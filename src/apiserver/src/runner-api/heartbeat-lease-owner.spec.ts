import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { BadRequestException } from '@nestjs/common';
import { RunnerStatus } from '@orbit/shared';
import { RunnerApiController } from './runner-api.controller';

const RUNNER_ID = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';
const SESSION_A = '019fc086-c7c7-7c92-8215-778ad8a6280a';
const SESSION_B = '44444444-4444-4444-8444-444444444444';

function harness(
  matchingIds: string[] = [],
  worktreeResponses: { merge?: unknown[]; commit?: unknown[] } = {},
) {
  const findManyWhere: unknown[] = [];
  const updateManyWhere: unknown[] = [];
  const updateManyData: unknown[] = [];
  const mergeDrainCalls: unknown[][] = [];
  const commitDrainCalls: unknown[][] = [];
  const abandonedSweeps: unknown[][] = [];
  const prisma = {
    runnerPresence: { upsert: async () => ({}) },
    runner: {
      update: async () => ({ maxConcurrent: 4 }),
      findUnique: async () => null,
    },
    session: {
      findMany: async ({ where }: { where: unknown }) => {
        findManyWhere.push(where);
        return matchingIds.map((id) => ({ id }));
      },
      updateMany: async ({ where, data }: { where: unknown; data: unknown }) => {
        updateManyWhere.push(where);
        updateManyData.push(data);
        return { count: 1 };
      },
    },
  } as never;
  const realtime = {
    drainCancellations: async () => [SESSION_A],
    failAbandonedWorktreeOperations: async (...args: unknown[]) => {
      abandonedSweeps.push(args);
    },
    drainMergeRequests: async (...args: unknown[]) => {
      mergeDrainCalls.push(args);
      return worktreeResponses.merge ?? [];
    },
    drainCommitRequests: async (...args: unknown[]) => {
      commitDrainCalls.push(args);
      return worktreeResponses.commit ?? [];
    },
    drainArtifactRequests: async () => [],
  } as never;
  return {
    controller: new RunnerApiController(prisma, {} as never, realtime, {} as never, {} as never, {} as never, { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never),
    findManyWhere,
    updateManyWhere,
    updateManyData,
    mergeDrainCalls,
    commitDrainCalls,
    abandonedSweeps,
  };
}

test('heartbeat cancels supervised sessions not owned by this process', async () => {
  const h = harness([SESSION_A]);
  const response = await h.controller.heartbeat(
    { id: RUNNER_ID, version: null },
    {
      status: RunnerStatus.ONLINE,
      idleCapacity: 1,
      leaseOwner: OWNER,
      supervisedSessionIds: [SESSION_B, SESSION_A.toUpperCase(), SESSION_A, SESSION_B],
    },
  );

  assert.deepEqual(response.cancelSessionIds, [SESSION_A]);
  assert.deepEqual(response.leaseLostSessionIds, [SESSION_B]);
  assert.equal(h.findManyWhere.length, 1);
  assert.deepEqual(h.findManyWhere[0], {
    id: { in: [SESSION_B, SESSION_A] },
    assignedRunnerId: RUNNER_ID,
    finishedAt: null,
    sessionKind: 'CONVERSATION',
    inboxLeaseOwner: OWNER,
  });
});

test('modern heartbeat live-diff writes are fenced by the process owner', async () => {
  const h = harness([SESSION_A]);
  const baseSha = 'a'.repeat(40);
  const changedFiles = [{ path: 'src/a.ts', additions: 2, deletions: 1, status: 'M' }];
  await h.controller.heartbeat(
    { id: RUNNER_ID, version: null },
    {
      status: RunnerStatus.ONLINE,
      idleCapacity: 0,
      leaseOwner: OWNER,
      supervisedSessionIds: [SESSION_A],
      sessions: [
        {
          sessionId: SESSION_A,
          isolationStatus: 'worktree',
          baseSha,
          changedFiles,
          branchMerged: true,
        },
      ],
    },
  );

  // The live diff, then — the branch being merged — the clearing of a merge failure it left behind, both fenced.
  assert.equal(h.updateManyWhere.length, 2);
  assert.equal((h.updateManyWhere[0] as { inboxLeaseOwner?: string }).inboxLeaseOwner, OWNER);
  assert.equal((h.updateManyData[0] as { baseSha?: string }).baseSha, baseSha);
  assert.deepEqual((h.updateManyData[0] as { changedFiles?: unknown }).changedFiles, changedFiles);
  assert.deepEqual(h.updateManyWhere[1], {
    id: SESSION_A,
    assignedRunnerId: RUNNER_ID,
    finishedAt: null,
    mergeStatus: { in: ['conflict', 'error'] },
    mergeRecovery: { equals: Prisma.AnyNull },
    inboxLeaseOwner: OWNER,
  });
  assert.deepEqual(h.updateManyData[1], { mergeStatus: null, mergeError: null });
});

test('a heartbeat that finds the branch not merged leaves a merge failure alone', async () => {
  const h = harness([SESSION_A]);
  await h.controller.heartbeat(
    { id: RUNNER_ID, version: null },
    {
      status: RunnerStatus.ONLINE,
      idleCapacity: 0,
      leaseOwner: OWNER,
      supervisedSessionIds: [SESSION_A],
      sessions: [{ sessionId: SESSION_A, isolationStatus: 'worktree', changedFiles: [] }],
    },
  );
  assert.equal(h.updateManyWhere.length, 1);
  assert.equal((h.updateManyData[0] as { mergeStatus?: unknown }).mergeStatus, undefined);
});

test('legacy heartbeat omits the owner fence', async () => {
  const legacy = harness();
  await legacy.controller.heartbeat(
    { id: RUNNER_ID, version: null },
    {
      status: RunnerStatus.ONLINE,
      idleCapacity: 1,
      supervisedSessionIds: [SESSION_A],
    },
  );
  assert.equal(legacy.findManyWhere.length, 0);
});

test('heartbeat rejects malformed or unsupported lease owner identities', async () => {
  const malformed = harness();
  await assert.rejects(
    malformed.controller.heartbeat(
      { id: RUNNER_ID, version: null },
      {
        status: RunnerStatus.ONLINE,
        idleCapacity: 1,
        leaseOwner: 'bad',
        supervisedSessionIds: [SESSION_A],
      },
    ),
    BadRequestException,
  );

  await assert.rejects(
    malformed.controller.heartbeat(
      { id: RUNNER_ID, version: null },
      {
        status: RunnerStatus.ONLINE,
        idleCapacity: 1,
        leaseOwner: SESSION_A,
        supervisedSessionIds: [SESSION_A],
      },
    ),
    BadRequestException,
  );
});

test('heartbeat rejects malformed supervised session IDs', async () => {
  const malformed = harness();
  await assert.rejects(
    malformed.controller.heartbeat(
      { id: RUNNER_ID, version: null },
      {
        status: RunnerStatus.ONLINE,
        idleCapacity: 1,
        leaseOwner: OWNER,
        supervisedSessionIds: ['not-a-session-uuid'],
      },
    ),
    /supervised session IDs must be UUIDs/,
  );
});

test('heartbeat drains manual worktree operations only with capability and process owner', async (t) => {
  await t.test('capable owner receives both fenced command streams', async () => {
    const merge = { sessionId: SESSION_A, operationId: 'merge-op' };
    const commit = { sessionId: SESSION_B, operationId: 'commit-op' };
    const h = harness([], { merge: [merge], commit: [commit] });

    const response = await h.controller.heartbeat(
      { id: RUNNER_ID, version: null },
      {
        status: RunnerStatus.ONLINE,
        idleCapacity: 1,
        leaseOwner: OWNER,
      },
    );

    // The abandoned-operation sweep shares the drains' fencing: it may only run for
    // a runner that advertised its process owner.
    assert.deepEqual(h.abandonedSweeps, [[RUNNER_ID, OWNER]]);
    assert.deepEqual(h.mergeDrainCalls, [[RUNNER_ID, OWNER, false]]);
    assert.deepEqual(h.commitDrainCalls, [[RUNNER_ID, OWNER]]);
    assert.deepEqual(response.mergeRequests, [merge]);
    assert.deepEqual(response.commitRequests, [commit]);

    await h.controller.heartbeat(
      { id: RUNNER_ID, version: null },
      { status: RunnerStatus.ONLINE, idleCapacity: 1, leaseOwner: OWNER },
      'merge-pinned-commit/v1',
    );
    assert.deepEqual(h.mergeDrainCalls[1], [RUNNER_ID, OWNER, true], 'the process that beats says whether it merges a pinned commit');
  });

  for (const tc of [
    {
      name: 'a runner without a process owner',
      leaseOwner: undefined,
    },
  ]) {
    await t.test(tc.name, async () => {
      const h = harness([], {
        merge: [{ sessionId: SESSION_A }],
        commit: [{ sessionId: SESSION_B }],
      });

      const response = await h.controller.heartbeat(
        { id: RUNNER_ID, version: null },
        {
          status: RunnerStatus.ONLINE,
          idleCapacity: 1,
          ...(tc.leaseOwner ? { leaseOwner: tc.leaseOwner } : {}),
        },
      );

      assert.deepEqual(h.abandonedSweeps, []);
      assert.deepEqual(h.mergeDrainCalls, []);
      assert.deepEqual(h.commitDrainCalls, []);
      assert.deepEqual(response.mergeRequests, []);
      assert.deepEqual(response.commitRequests, []);
    });
  }
});

test('a draining runner is claimed no git work but still gets the abandoned sweep', async () => {
  const h = harness([], {
    merge: [{ sessionId: SESSION_A }],
    commit: [{ sessionId: SESSION_B }],
  });

  const response = await h.controller.heartbeat(
    { id: RUNNER_ID, version: null },
    {
      status: RunnerStatus.ONLINE,
      idleCapacity: 0,
      leaseOwner: OWNER,
      draining: true,
    },
  );

  // Claiming for a process that is about to be replaced pins the session to a dead
  // epoch — the exact state the staleness backstop then has to clean up minutes later.
  assert.deepEqual(h.mergeDrainCalls, []);
  assert.deepEqual(h.commitDrainCalls, []);
  assert.deepEqual(response.mergeRequests, []);
  assert.deepEqual(response.commitRequests, []);
  // The sweep is about *other* epochs' abandoned claims, so draining must not skip it:
  // this heartbeat is often the first one after the successor took over.
  assert.deepEqual(h.abandonedSweeps, [[RUNNER_ID, OWNER]]);
});
