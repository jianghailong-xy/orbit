import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskStatus } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { SessionEndReason, SessionLifecycleState } from '@orbit/shared';
import { ReaperService } from './reaper.service';

for (const [taskStatus, expectedReason, movesToCompleted, runnerStatus] of [
  // A parked, completed task must move even if its runner went offline after the final turn.
  [TaskStatus.DONE, SessionEndReason.TASK_DONE, true, 'OFFLINE'],
  [TaskStatus.CANCELLED, SessionEndReason.TASK_CANCELLED, false, 'ONLINE'],
] as const) {
  test(`reaper records ${expectedReason} for a ${taskStatus} linked task`, async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const runnerId = '22222222-2222-4222-8222-222222222222';
    let claimWhere: Record<string, unknown> | undefined;
    let claimData: Record<string, unknown> | undefined;
    const tx = {
      session: {
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          claimWhere = where;
          claimData = data;
          return { count: 1 };
        },
      },
      conversationTurn: {
        findFirst: async () => ({ seq: 4 }),
        create: async ({ data }: { data: Record<string, unknown> }) => data,
        count: async () => 0,
      },
    };
    const prisma = {
      session: {
        findMany: async () => [
          {
            id: sessionId,
            taskId: '33333333-3333-4333-8333-333333333333',
            assignedRunnerId: runnerId,
            status: RunStatus.AWAITING_INPUT,
            provider: 'claude',
            // §13.6 SU6: only a run DOING the task's work follows the task's lifecycle. A session
            // opened to look at a task (`false`) is deliberately left alone, so the sweep under
            // test here has to be about the other kind.
            startsTaskWork: true,
            runtimeSessionId: 'runtime-1',
            lastTurnAt: new Date(),
            cancelRequestedAt: null,
            endReason: null,
            task: { status: taskStatus },
            workspace: { provider: 'claude' },
            assignedRunner: {
              status: runnerStatus,
              lastHeartbeatAt: new Date(),
            },
          },
        ],
      },
      runEvent: { findFirst: async () => null },
      $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
    } as never;
    let cancelRequests = 0;
    let inboxWakes = 0;
    const lifecycleChanges: Array<{
      sessionId: string;
      status: RunStatus;
      endReason: SessionEndReason;
      lifecycleState: SessionLifecycleState;
    }> = [];
    const realtime = {
      requestCancel: () => cancelRequests++,
      notifyInbox: () => inboxWakes++,
      publishSessionLifecycleChanged: (
        publishedSessionId: string,
        status: RunStatus,
        endReason: SessionEndReason,
        lifecycleState: SessionLifecycleState,
      ) => lifecycleChanges.push({ sessionId: publishedSessionId, status, endReason, lifecycleState }),
    } as never;
    const service = new ReaperService(prisma, realtime);

    await (service as unknown as { sweep(): Promise<void> }).sweep();

    assert.equal(claimData?.endReason, expectedReason);
    assert.deepEqual((claimWhere?.task as { status: TaskStatus }).status, taskStatus);
    assert.equal(cancelRequests, 1);
    assert.equal(inboxWakes, 1);
    if (movesToCompleted) {
      assert.equal(claimWhere?.deletedAt, null);
      assert.ok(claimData?.completedAt instanceof Date);
      assert.equal(claimData.archivedAt, claimData.completedAt);
      assert.deepEqual(lifecycleChanges, [
        {
          sessionId,
          status: RunStatus.AWAITING_INPUT,
          endReason: SessionEndReason.TASK_DONE,
          lifecycleState: SessionLifecycleState.COMPLETED,
        },
      ]);
    } else {
      assert.equal('completedAt' in (claimData ?? {}), false);
      assert.equal('archivedAt' in (claimData ?? {}), false);
      assert.deepEqual(lifecycleChanges, []);
    }
  });
}

for (const active of [
  { label: 'a RUNNING SubAgent', subagentRun: { id: 'sa-1' }, subagentWorkflowRun: null, runningSubagents: [] as string[], runningBgJobs: [] as string[] },
  { label: 'a RUNNING workflow', subagentRun: null, subagentWorkflowRun: { id: 'wf-1' }, runningSubagents: [] as string[], runningBgJobs: [] as string[] },
  { label: 'an engine-native runningSubagent', subagentRun: null, subagentWorkflowRun: null, runningSubagents: ['toolu_1'], runningBgJobs: [] as string[] },
]) {
  test(`reaper leaves a parked DONE-task session open on an online runner while it has ${active.label}`, async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const runnerId = '22222222-2222-4222-8222-222222222222';
    let claimed = false;
    const tx = {
      session: {
        findUnique: async () => ({
          id: sessionId,
          engineTurnActive: false,
          runningBgJobs: active.runningBgJobs,
          runningSubagents: active.runningSubagents,
          retryAt: null,
          task: { projectId: null },
        }),
        updateMany: async () => {
          claimed = true;
          return { count: 1 };
        },
      },
      subagentRun: { findFirst: async () => active.subagentRun },
      subagentWorkflowRun: { findFirst: async () => active.subagentWorkflowRun },
      conversationTurn: {
        findFirst: async () => ({ seq: 4 }),
        create: async ({ data }: { data: Record<string, unknown> }) => data,
      },
    };
    const prisma = {
      session: {
        findMany: async () => [
          {
            id: sessionId,
            taskId: '33333333-3333-4333-8333-333333333333',
            assignedRunnerId: runnerId,
            status: RunStatus.AWAITING_INPUT,
            provider: 'claude',
            startsTaskWork: true,
            runtimeSessionId: 'runtime-1',
            lastTurnAt: new Date(),
            cancelRequestedAt: null,
            endReason: null,
            task: { status: TaskStatus.DONE },
            workspace: { provider: 'claude' },
            assignedRunner: {
              status: 'ONLINE',
              lastHeartbeatAt: new Date(),
            },
            engineTurnActive: false,
            runningSubagents: active.runningSubagents,
            runningBgJobs: active.runningBgJobs,
          },
        ],
      },
      runEvent: { findFirst: async () => null },
      $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
    } as never;
    let cancelRequests = 0;
    const realtime = {
      requestCancel: () => cancelRequests++,
      notifyInbox: () => undefined,
      publishSessionLifecycleChanged: () => undefined,
    } as never;
    const service = new ReaperService(prisma, realtime);

    await (service as unknown as { sweep(): Promise<void> }).sweep();

    assert.equal(claimed, false, `session with ${active.label} must not be claimed for task_done end`);
    assert.equal(cancelRequests, 0);
  });
}

test('reaper ends an ordinary DONE-task session on an online runner when it only has a running background job', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const runnerId = '22222222-2222-4222-8222-222222222222';
  let claimed = false;
  const tx = {
    session: {
      findUnique: async () => ({
        id: sessionId,
        engineTurnActive: false,
        runningBgJobs: ['bgj_1'],
        runningSubagents: [],
        retryAt: null,
        task: { projectId: null },
      }),
      updateMany: async () => {
        claimed = true;
        return { count: 1 };
      },
    },
    subagentRun: { findFirst: async () => null },
    subagentWorkflowRun: { findFirst: async () => null },
    conversationTurn: {
      findFirst: async () => ({ seq: 4 }),
      create: async ({ data }: { data: Record<string, unknown> }) => data,
    },
  };
  const prisma = {
    session: {
      findMany: async () => [
        {
          id: sessionId,
          taskId: '33333333-3333-4333-8333-333333333333',
          assignedRunnerId: runnerId,
          status: RunStatus.AWAITING_INPUT,
          provider: 'claude',
          startsTaskWork: true,
          runtimeSessionId: 'runtime-1',
          lastTurnAt: new Date(),
          cancelRequestedAt: null,
          endReason: null,
          task: { status: TaskStatus.DONE },
          workspace: { provider: 'claude' },
          assignedRunner: {
            status: 'ONLINE',
            lastHeartbeatAt: new Date(),
          },
          engineTurnActive: false,
          runningSubagents: [],
          runningBgJobs: ['bgj_1'],
        },
      ],
    },
    runEvent: { findFirst: async () => null },
    $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
  } as never;
  let cancelRequests = 0;
  const realtime = {
    requestCancel: () => cancelRequests++,
    notifyInbox: () => undefined,
    publishSessionLifecycleChanged: () => undefined,
  } as never;
  const service = new ReaperService(prisma, realtime);

  await (service as unknown as { sweep(): Promise<void> }).sweep();

  assert.equal(claimed, true, 'ordinary DONE-task session with only a running background job must be claimed for task_done end');
  assert.equal(cancelRequests, 1);
});
