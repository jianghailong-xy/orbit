import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORKTREE_OPERATION_STALE_MS } from '../common/session-inbox-fence';
import { derivedUuid } from '../projects/project-dispatch-identity';
import { turnStateFilter } from '../sessions/session-turn-state';
import { RealtimeService } from './realtime.service';

const RUNNER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OLD_OWNER = '33333333-3333-4333-8333-333333333333';
const NEW_OWNER = '44444444-4444-4444-8444-444444444444';
const OPERATION_ID = '55555555-5555-4555-8555-555555555555';
/** A merge the process has claimed and not looked at the hold for yet: its own, like one under its own id. */
const unlooked = (owner: string) => derivedUuid(`merge-claim-unlooked:${owner}`);

function service(prisma: { $queryRaw?: () => Promise<unknown[]> } & Record<string, unknown>) {
  // The runner takes the session's work (runners/added-runner.ts sessionsWorkedFor, a tagged template); the checkpoint is the case's.
  const $queryRaw = async (query: unknown) => (Array.isArray(query) ? [{ id: SESSION_ID }] : prisma.$queryRaw!());
  return new RealtimeService({ ...prisma, $queryRaw } as never, {} as never);
}

test('a terminal merge is claimed by the heartbeat owner with an operation CAS', async () => {
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  const prisma = {
    session: {
      findMany: async (args: unknown) => {
        reads.push(args);
        return [
          {
            id: SESSION_ID,
            branch: 'orbit/session',
            baseSha: 'f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0',
            mergeTarget: 'main',
            mergeOperationId: OPERATION_ID,
            mergeOperationOwner: null,
            finishedAt: new Date(),
            workspace: { workDir: '/repo' },
          },
        ];
      },
      updateMany: async (args: unknown) => {
        writes.push(args);
        return { count: 1 };
      },
    },
  };

  const commands = await service(prisma).drainMergeRequests(RUNNER_ID, NEW_OWNER);

  assert.deepEqual(commands, [
    {
      sessionId: SESSION_ID,
      operationId: OPERATION_ID,
      leaseOwner: NEW_OWNER,
      branch: 'orbit/session',
      workDir: '/repo',
      targetBranch: 'main',
      // The fork point travels with the command: the runner's own base ref is gone once the
      // checkout is torn down, and it anchors the replay to this session's commits.
      baseSha: 'f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0',
    },
  ]);
  assert.deepEqual(reads, [
    {
      where: {
        assignedRunnerId: RUNNER_ID,
        sessionKind: 'CONVERSATION',
        mergeStatus: 'pending',
        mergeOperationId: { not: null },
        branch: { not: null },
        AND: [
          {
            OR: [{ mergeOperationOwner: null }, { mergeOperationOwner: { in: [NEW_OWNER, unlooked(NEW_OWNER)] } }],
          },
          {
            OR: [
              { finishedAt: { not: null } },
              {
                finishedAt: null,
                inboxLeaseOwner: NEW_OWNER,
              },
            ],
          },
        ],
      },
      select: {
        id: true,
        branch: true,
        baseSha: true,
        mergeTarget: true,
        mergeTargets: true,
        mergeRequestedBy: true,
        mergeRequestedAt: true,
        mergeRecovery: true,
        mergeRecoveryAction: true,
        mergeOperationId: true,
        mergeOperationOwner: true,
        mergePinnedSha: true,
        finishedAt: true,
        // `[K6]` §7: enough to ask whether this task has an accepted checkpoint, so the command
        // can carry the commit the runner is allowed to merge.
        taskId: true,
        ownerId: true,
        workspace: { select: { workDir: true } },
      },
    },
  ]);
  const restampedAt = (writes[0] as { data: { mergeRequestedAt: Date } }).data.mergeRequestedAt;
  assert.ok(restampedAt instanceof Date, 'claim must restamp the staleness clock');
  assert.deepEqual(writes, [
    {
      where: {
        id: SESSION_ID,
        assignedRunnerId: RUNNER_ID,
        mergeStatus: 'pending',
        mergeOperationId: OPERATION_ID,
        OR: [{ mergeOperationOwner: null }, { mergeOperationOwner: NEW_OWNER }, { mergeOperationOwner: unlooked(NEW_OWNER) }],
        finishedAt: { not: null },
      },
      data: { mergeOperationOwner: NEW_OWNER, mergeRequestedAt: restampedAt },
    },
  ]);
});

test("only the owner's merge into a branch the runner has not reported may create it", async () => {
  const createTarget = async (mergeTarget: string, mergeRequestedBy: string | null) => {
    const [command] = await service({
      session: {
        findMany: async () => [{
          id: SESSION_ID, branch: 'orbit/session', mergeTarget, mergeTargets: ['main'], mergeRequestedBy,
          mergeOperationId: OPERATION_ID, finishedAt: new Date(), workspace: { workDir: '/repo' },
        }],
        updateMany: async () => ({ count: 1 }),
      },
    }).drainMergeRequests(RUNNER_ID, NEW_OWNER);
    return command.createTarget;
  };
  assert.equal(await createTarget('develop', 'USER'), true);
  assert.equal(await createTarget('main', 'USER'), undefined);
  assert.equal(await createTarget('develop', 'AGENT'), undefined);
  assert.equal(await createTarget('develop', null), undefined);
  assert.equal(await createTarget('project/alpha', 'USER'), undefined);
});

test('recovery redelivery carries the saved candidate, checks, and the same operation identity', async () => {
  const recovery = { code: 'PUSH_FAILED', targetBranch: 'develop', previewId: 'reviewed', candidateSha: 'd'.repeat(40) };
  const [command] = await service({
    session: {
      findMany: async () => [{
        id: SESSION_ID, branch: 'orbit/session', baseSha: 'a'.repeat(40), mergeTarget: 'develop',
        mergeRecoveryAction: 'apply', mergeRecovery: recovery,
        mergeOperationId: OPERATION_ID, finishedAt: new Date(), taskId: 'task',
        workspace: { workDir: '/repo' },
      }],
      updateMany: async () => ({ count: 1 }),
    },
    task: { findUnique: async () => ({ project: { codebases: [{ mergeCheckCommand: 'npm test', mergeCheckTimeoutSeconds: 45 }] } }) },
    $queryRaw: async () => [],
  }).drainMergeRequests(RUNNER_ID, NEW_OWNER);
  assert.equal(command.operationId, OPERATION_ID);
  assert.equal(command.leaseOwner, NEW_OWNER);
  assert.equal(command.recoveryAction, 'apply');
  assert.deepEqual(command.recovery, { ...recovery, code: 'READY' });
  assert.equal(command.check, undefined);
});

test('`[K6]` §7: the command carries the commit the checkpoint verified, and only then', async (t) => {
  const TASK = '66666666-6666-4666-8666-666666666666';
  const OWNER = '77777777-7777-4777-8777-777777777777';
  const VERIFIED = 'ab'.repeat(20);

  function prismaWith(checkpoints: Array<Record<string, unknown>>) {
    return {
      session: {
        findMany: async () => [
          {
            id: SESSION_ID,
            branch: 'orbit/session',
            baseSha: null,
            mergeTarget: 'main',
            mergeOperationId: OPERATION_ID,
            mergeOperationOwner: null,
            finishedAt: new Date(),
            taskId: TASK,
            ownerId: OWNER,
            workspace: { workDir: '/repo' },
          },
        ],
        updateMany: async () => ({ count: 1 }),
      },
      $queryRaw: async () => checkpoints,
    };
  }

  await t.test('an accepted checkpoint names the only mergeable commit', async () => {
    const [command] = await service(
      prismaWith([{ id: 'cp1', kind: 'ACCEPTED', commitSha: VERIFIED, seq: 1n }]),
    ).drainMergeRequests(RUNNER_ID, NEW_OWNER);
    assert.equal(command?.requiredSourceSha, VERIFIED);
  });

  await t.test('a task with none leaves the merge exactly as it always was', async () => {
    // Project AC11: every session filed before this contract keeps behaving identically, and an
    // absent field is what "this merge is not gated" has to look like on the wire — a runner that
    // received an empty string would refuse every tip, including the right one.
    const [command] = await service(prismaWith([])).drainMergeRequests(RUNNER_ID, NEW_OWNER);
    assert.equal('requiredSourceSha' in (command ?? {}), false);
  });
});

test('merge claim redelivers only to the same owner and loses cleanly to another owner', async (t) => {
  await t.test('same owner redelivery', async () => {
    const writes: unknown[] = [];
    const prisma = {
      session: {
        findMany: async () => [
          {
            id: SESSION_ID,
            branch: 'orbit/session',
            mergeTarget: null,
            mergeOperationId: OPERATION_ID,
            mergeOperationOwner: OLD_OWNER,
            finishedAt: null,
            workspace: { workDir: '/repo' },
          },
        ],
        updateMany: async (args: unknown) => {
          writes.push(args);
          return { count: 1 };
        },
      },
    };

    const commands = await service(prisma).drainMergeRequests(RUNNER_ID, OLD_OWNER);

    assert.equal(commands.length, 1);
    assert.equal(commands[0]?.leaseOwner, OLD_OWNER);
    const restampedAt = (writes[0] as { data: { mergeRequestedAt: Date } }).data.mergeRequestedAt;
    assert.ok(restampedAt instanceof Date, 'redelivery must keep restamping the staleness clock');
    assert.deepEqual(writes, [
      {
        where: {
          id: SESSION_ID,
          assignedRunnerId: RUNNER_ID,
          mergeStatus: 'pending',
          mergeOperationId: OPERATION_ID,
          OR: [{ mergeOperationOwner: null }, { mergeOperationOwner: OLD_OWNER }, { mergeOperationOwner: unlooked(OLD_OWNER) }],
          finishedAt: null,
          inboxLeaseOwner: OLD_OWNER,
        },
        data: { mergeOperationOwner: OLD_OWNER, mergeRequestedAt: restampedAt },
      },
    ]);
  });

  await t.test('new owner cannot dispatch a row won by the old owner after selection', async () => {
    const prisma = {
      session: {
        findMany: async () => [
          {
            id: SESSION_ID,
            branch: 'orbit/session',
            mergeTarget: null,
            mergeOperationId: OPERATION_ID,
            mergeOperationOwner: null,
            finishedAt: new Date(),
            workspace: { workDir: '/repo' },
          },
        ],
        // Simulates OLD_OWNER winning between findMany and updateMany.
        updateMany: async () => ({ count: 0 }),
      },
    };

    assert.deepEqual(await service(prisma).drainMergeRequests(RUNNER_ID, NEW_OWNER), []);
  });
});

test('commit claim repeats every idle and process-owner guard in its CAS', async () => {
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  const prisma = {
    session: {
      findMany: async (args: unknown) => {
        reads.push(args);
        return [
          {
            id: SESSION_ID,
            branch: 'orbit/session',
            commitOperationId: OPERATION_ID,
            finishedAt: null,
          },
        ];
      },
      updateMany: async (args: unknown) => {
        writes.push(args);
        return { count: 1 };
      },
    },
  };

  const commands = await service(prisma).drainCommitRequests(RUNNER_ID, NEW_OWNER);

  assert.deepEqual(commands, [
    {
      sessionId: SESSION_ID,
      operationId: OPERATION_ID,
      leaseOwner: NEW_OWNER,
      branch: 'orbit/session',
    },
  ]);
  // No runningBgShells guard: it mirrors the queueing gate, where a left-up dev server would
  // otherwise keep the checkout "busy" for the rest of the session's life.
  const idleBranch = {
    inboxLeaseOwner: NEW_OWNER,
    AND: [turnStateFilter([null])],
    cancelRequestedAt: null,
    runningSubagents: { isEmpty: true },
    OR: [{ commitOperationOwner: null }, { commitOperationOwner: NEW_OWNER }],
  };
  const commonWhere = {
    assignedRunnerId: RUNNER_ID,
    sessionKind: 'CONVERSATION',
    commitStatus: 'pending',
    commitOperationId: { not: null },
    branch: { not: null },
  };
  assert.deepEqual(reads, [
    {
      where: {
        ...commonWhere,
        OR: [
          idleBranch,
          {
            finishedAt: { not: null },
            OR: [
              { commitOperationOwner: NEW_OWNER },
              { commitOperationOwner: null, worktreeDirty: true },
            ],
          },
        ],
      },
      select: { id: true, branch: true, commitOperationId: true, commitOperationOwner: true, finishedAt: true },
    },
  ]);
  const restampedAt = (writes[0] as { data: { commitRequestedAt: Date } }).data.commitRequestedAt;
  assert.ok(restampedAt instanceof Date, 'claim must restamp the staleness clock');
  assert.deepEqual(writes, [
    {
      where: {
        id: SESSION_ID,
        assignedRunnerId: RUNNER_ID,
        commitStatus: 'pending',
        commitOperationId: OPERATION_ID,
        ...idleBranch,
      },
      data: { commitOperationOwner: NEW_OWNER, commitRequestedAt: restampedAt },
    },
  ]);
});

test('commit is not dispatched when the idle-state CAS loses', async () => {
  const prisma = {
    session: {
      findMany: async () => [
        {
          id: SESSION_ID,
          branch: 'orbit/session',
          commitOperationId: OPERATION_ID,
          finishedAt: null,
        },
      ],
      updateMany: async () => ({ count: 0 }),
    },
  };

  assert.deepEqual(await service(prisma).drainCommitRequests(RUNNER_ID, NEW_OWNER), []);
});

/**
 * A terminal commit reaches its own operation owner, and reaches a fresh owner only on the one
 * piece of evidence that there is something to commit: the session reports its checkout still
 * dirty. That is what a finished session looks like when finalization's own commit was refused —
 * and it is also the proof the checkout is still on disk, because the sweep declines to reclaim a
 * checkout holding work no branch has. Without it the old reasoning stands: the checkout may
 * already be gone, so an unowned terminal commit is nobody's to claim.
 */
test('terminal commit reaches its owner, and a fresh owner only for a dirty checkout', async (t) => {
  await t.test('same owner receives a cached receipt retry', async () => {
    const writes: unknown[] = [];
    const prisma = {
      session: {
        findMany: async () => [
          {
            id: SESSION_ID,
            branch: 'orbit/session',
            commitOperationId: OPERATION_ID,
            finishedAt: new Date(),
          },
        ],
        updateMany: async (args: unknown) => {
          writes.push(args);
          return { count: 1 };
        },
      },
    };

    assert.deepEqual(await service(prisma).drainCommitRequests(RUNNER_ID, NEW_OWNER), [
      {
        sessionId: SESSION_ID,
        operationId: OPERATION_ID,
        leaseOwner: NEW_OWNER,
        branch: 'orbit/session',
      },
    ]);
    const restampedAt = (writes[0] as { data: { commitRequestedAt: Date } }).data.commitRequestedAt;
    assert.ok(restampedAt instanceof Date, 'receipt retry must keep restamping the staleness clock');
    assert.deepEqual(writes, [
      {
        where: {
          id: SESSION_ID,
          assignedRunnerId: RUNNER_ID,
          commitStatus: 'pending',
          commitOperationId: OPERATION_ID,
          finishedAt: { not: null },
          OR: [
            { commitOperationOwner: NEW_OWNER },
            { commitOperationOwner: null, worktreeDirty: true },
          ],
        },
        data: { commitOperationOwner: NEW_OWNER, commitRequestedAt: restampedAt },
      },
    ]);
  });

  await t.test('an unowned terminal commit is claimed only for a dirty checkout', async () => {
    const writes: unknown[] = [];
    const prisma = {
      session: {
        findMany: async () => [
          {
            id: SESSION_ID,
            branch: 'orbit/session',
            commitOperationId: OPERATION_ID,
            finishedAt: new Date(),
          },
        ],
        // The row is unowned and clean by the time the CAS runs, so it wins nothing — and the
        // claim must have ASKED for one of the two, rather than taking any terminal row it saw.
        updateMany: async (args: unknown) => {
          writes.push(args);
          return { count: 0 };
        },
      },
    };

    assert.deepEqual(await service(prisma).drainCommitRequests(RUNNER_ID, NEW_OWNER), []);
    assert.deepEqual((writes[0] as { where: Record<string, unknown> }).where.OR, [
      { commitOperationOwner: NEW_OWNER },
      { commitOperationOwner: null, worktreeDirty: true },
    ]);
    assert.equal(
      (writes[0] as { where: Record<string, unknown> }).where.commitOperationOwner,
      undefined,
      'a bare owner equality outside the OR would make the dirty-checkout arm unreachable',
    );
  });
});

test('abandoned foreign-owner operations are failed over; live and unclaimed ones are spared', async () => {
  const writes: unknown[] = [];
  const prisma = {
    session: {
      updateMany: async (args: unknown) => {
        writes.push(args);
        return { count: 1 };
      },
    },
  };

  const before = Date.now() - WORKTREE_OPERATION_STALE_MS;
  await service(prisma).failAbandonedWorktreeOperations(RUNNER_ID, NEW_OWNER);
  const after = Date.now() - WORKTREE_OPERATION_STALE_MS;

  assert.equal(writes.length, 2);
  const [merge, commit] = writes as Array<{
    where: Record<string, unknown> & { mergeRequestedAt?: { lt: Date }; commitRequestedAt?: { lt: Date } };
    data: Record<string, unknown>;
  }>;
  // Only a *claimed* (owner-bearing) request can be abandoned — an unclaimed one is
  // still deliverable — and only a *foreign* owner is provably a dead process: this
  // heartbeat's leaseOwner is the runner's one live process and redelivery keeps
  // restamping its own claims fresh.
  for (const [write, kind, own] of [
    [merge, 'merge', { in: [NEW_OWNER, unlooked(NEW_OWNER)] }],
    [commit, 'commit', NEW_OWNER],
  ] as const) {
    assert.equal(write.where.assignedRunnerId, RUNNER_ID);
    assert.equal(write.where[`${kind}Status`], 'pending');
    assert.deepEqual(write.where[`${kind}OperationOwner`], { not: null });
    assert.deepEqual(write.where.NOT, { [`${kind}OperationOwner`]: own });
    const cutoff = (write.where[`${kind}RequestedAt`] as { lt: Date }).lt.getTime();
    assert.ok(cutoff >= before && cutoff <= after, 'staleness cutoff must be the stale window');
    assert.equal(write.data[`${kind}Status`], 'error');
    assert.ok(String(write.data[`${kind}Error`]).includes('stopped before reporting a result'));
  }
});
