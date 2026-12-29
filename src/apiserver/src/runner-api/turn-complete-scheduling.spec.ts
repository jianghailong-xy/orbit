import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { RunStatus as SharedRunStatus } from '@orbit/shared';
import { buildCoordinatorDeliveryContextKey } from '../projects/coordinator-opening';
import { currentWorkTerminalizationDouble, noSessionRequests, renderRawQuery } from '../test-support/prisma-transaction-double';
import { RunnerApiController } from './runner-api.controller';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { wordOfWrite } from '../test-support/session-word';
import { TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } from '../tasks/executable-acceptance-round';

const PROJECT_ID = '33333333-3333-4333-8333-333333333333';
const LEASE_GENERATION = '44444444-4444-4444-8444-444444444444';

function makeController(
  pendingExecutable: number,
  taskId: string | null = null,
  coordinatorContextKey: string | null = null,
  turnLeaseGeneration = LEASE_GENERATION,
  coordinatorContextEpoch = 0,
  hasAssistantReply = true,
  acceptanceKey?: string,
) {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const runnerId = '22222222-2222-4222-8222-222222222222';
  const session: {
    id: string;
    assignedRunnerId: string;
    status: RunStatus;
    taskId: string | null;
    cancelRequestedAt: null;
  } = {
    id: sessionId,
    assignedRunnerId: runnerId,
    status: RunStatus.RUNNING,
    taskId,
    cancelRequestedAt: null,
  };
  const statusWrites: RunStatus[] = [];
  const sessionWrites: Record<string, unknown>[] = [];
  const rounds: Array<{ finishedAt: Date; retryAt: Date | null; needsAction: boolean }> = [];
  const items: Array<{ kind: string }> = [];
  let inboxWakes = 0;
  let queueWakes = 0;
  let retireCalls = 0;
  const taskChanges: string[] = [];
  const sessionUpdates: string[] = [];
  const currentWork = currentWorkTerminalizationDouble({
    onConversationTurnUpdateMany: async () => ({ count: 1 }),
  });
  const tx = {
    // No Agent check is waiting on these runs (projects/criterion-check-ended.ts).
    projectCriterionConfirmation: { findMany: async () => [] },
    $queryRaw: async (...args: unknown[]) => acceptanceKey && renderRawQuery(args).text.includes('FROM "task"')
      ? [{ id: taskId, status: 'OPEN', projectId: PROJECT_ID, title: 'Test', ownerId: 'owner',
          completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0 }]
      : [{ id: sessionId, leaseOwnerMatches: true }],
    $executeRaw: async () => {
      retireCalls++;
      return 1;
    },
    // The reaper that runs at every boundary where a turn ends: a tool call whose asking turn is
    // over can never be answered, so it stops being a question there
    // (`sessions/abandoned-approvals.ts`). These fixtures raise no approvals, so it collects none.
    approval: { updateMany: async () => ({ count: 0 }), findMany: async () => [] },
    sessionRequest: noSessionRequests(),
    // Not an Orbit Cloud runner: an INTERRUPTED turn is not the owner's Update Now's (managed-runner-update-cut.ts).
    managedRunner: { findUnique: async () => null },
    // No confirmation request was put to this session for review (owner-confirmation-review.ts T5).
    taskOwnerConfirmationReview: { findMany: async () => [] },
    conversationTurn: {
      ...currentWork.conversationTurn,
      findUnique: async () => ({ kind: 'message' }),
      count: async () => pendingExecutable,
      findFirst: async (args: { where: { kind?: string } }) =>
        args.where.kind
          ? null
          : {
              id: 'turn-1',
              kind: acceptanceKey ? 'shell' : 'message',
              clientTurnId: acceptanceKey ?? 'client-turn-1',
              content: acceptanceKey ? 'true' : 'hello',
              leaseGeneration: turnLeaseGeneration,
              coordinatorContextKey,
          },
    },
    session: {
      findUniqueOrThrow: async () => ({
        ownerId: 'owner',
        status: session.status,
        turnState: turnStateOfWord(session.status),
        finishedAt: null,
        taskId: session.taskId,
        inboxLeaseGeneration: LEASE_GENERATION,
        coordinatorContextEpoch,
        coordinatorForProject: coordinatorContextKey
          ? { id: PROJECT_ID, owner: { user: { preferences: { modelRouting: false } } } }
          : null,
      }),
      findUnique: async () => ({ status: session.status, turnState: turnStateOfWord(session.status), finishedAt: null }),
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        // The writer writes the facts; the word they leave is the projector's (deploy D3).
        const word = wordOfWrite(data) as RunStatus;
        statusWrites.push(word);
        sessionWrites.push(data);
        session.status = word;
        return { count: 1 };
      },
      count: async () => 0,
    },
    task: {
      updateMany: async () => {
        assert.equal(acceptanceKey, undefined, 'an unavailable check wrote a task verdict');
        return { count: 1 };
      },
      findUnique: async () => acceptanceKey ? { projectId: PROJECT_ID } : null,
    },
    taskAcceptanceRound: {
      updateMany: async () => ({ count: 0 }),
      create: async ({ data }: { data: typeof rounds[number] }) => rounds.push(data),
    },
    taskComment: { create: async () => ({}) },
    projectOpenItem: { createMany: async ({ data }: { data: typeof items }) => items.push(...data) },
    runEvent: {
      // The reply the completion boundary looks for before it settles a message turn as
      // ANSWERED. This file is about where the session parks and who is woken, over ordinary
      // turns the engine answered, so there is one.
      findFirst: async () => (hasAssistantReply ? { id: 'assistant-event' } : null),
      // The turn's replies, which a failed turn sent with no error is checked against (failedTurnReason): none with
      // text here, so the result each failed case reports is its reason.
      findMany: async () => [],
      count: async () => 1,
    },
  };
  const prisma = {
    session: { findUnique: async () => ({ ...session }) },
    $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
  } as never;
  // The runners told something a heartbeat delivers changed (RealtimeService.markRunnerChanged).
  const marked: string[] = [];
  const realtime = {
    notifyInbox: () => inboxWakes++,
    markRunnerChanged: (changedRunnerId: string) => void marked.push(changedRunnerId),
    publish: () => undefined,
    publishSessionUpdated: (changedSessionId: string) =>
      void sessionUpdates.push(changedSessionId),
    publishTaskChanged: (_sessionId: string, changedTaskId: string) =>
      void taskChanges.push(changedTaskId),
  } as never;
  const queue = { notifySessionQueued: () => queueWakes++ } as never;
  return {
    controller: new RunnerApiController(prisma, queue, realtime, {} as never, {} as never, {} as never, { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never),
    runnerId,
    sessionId,
    statusWrites,
    sessionWrites,
    rounds,
    items,
    inboxWakes: () => inboxWakes,
    queueWakes: () => queueWakes,
    retireCalls: () => retireCalls,
    taskChanges,
    sessionUpdates,
    marked,
  };
}

test('an unavailable acceptance check parks even on a failed shell report and never queues a model turn', async () => {
  for (const reason of ['killed_memory', 'killed_signal', 'start_failed', 'budget', 'tool_missing'] as const) {
    const delays = reason === 'budget' || reason === 'tool_missing' ? [] : [30_000, 120_000, 300_000];
    for (let i = 0; i <= delays.length; i++) {
      const key = TASK_ACCEPTANCE_CLIENT_TURN_PREFIX + (i ? `retry:${i}:previous:0` : 'message:0');
      const h = makeController(0, 'task', null, LEASE_GENERATION, 0, true, key);
      await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
        turnId: 'turn-1', status: RunStatus.FAILED, shellExitCode: -1, acceptanceEndReason: reason,
      });
      assert.deepEqual(h.statusWrites, [RunStatus.AWAITING_INPUT]);
      assert.equal(h.sessionWrites[0].checkUnavailable, true);
      assert.equal(h.sessionWrites[0].lastTurnOutcome, 'ANSWERED');
      assert.equal(h.rounds.length, 1);
      const [round] = h.rounds;
      assert.equal(round.retryAt && round.retryAt.getTime() - round.finishedAt.getTime(), delays[i] ?? null);
      assert.equal(round.needsAction, i === delays.length);
      assert.deepEqual(h.items.map((item) => item.kind), round.needsAction ? ['CHECK_UNAVAILABLE'] : []);
    }
  }
});

test('turn completion releases the slot when no executable follow-up is pending', async () => {
  const h = makeController(0);

  const result = await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.SUCCEEDED,
  });

  assert.deepEqual(result, { ok: true, status: RunStatus.AWAITING_INPUT });
  assert.deepEqual(h.statusWrites, [RunStatus.AWAITING_INPUT]);
  assert.equal(h.inboxWakes(), 1);
  assert.equal(h.queueWakes(), 1);
  assert.deepEqual(h.sessionUpdates, [h.sessionId]);
});

test('turn completion retains RUNNING while a follow-up can reuse the held slot', async () => {
  const h = makeController(1);

  const result = await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.SUCCEEDED,
  });

  assert.deepEqual(result, { ok: true, status: RunStatus.RUNNING });
  assert.deepEqual(h.statusWrites, [RunStatus.RUNNING]);
  assert.equal(h.inboxWakes(), 1);
  assert.equal(h.queueWakes(), 0);
  assert.deepEqual(h.sessionUpdates, [h.sessionId]);
});

test('turn completion persists a healed base with the clean snapshot omitted by legacy encoding', async () => {
  const h = makeController(0);
  const baseSha = 'a'.repeat(40);

  await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.SUCCEEDED,
    baseSha,
  });

  assert.equal(h.sessionWrites.length, 1);
  assert.equal(h.sessionWrites[0].baseSha, baseSha);
  assert.deepEqual(h.sessionWrites[0].changedFiles, []);
});

test('a successful stamped turn acknowledges coordinator context in the existing park write', async () => {
  const contextKey = buildCoordinatorDeliveryContextKey(PROJECT_ID, LEASE_GENERATION, 0);
  const h = makeController(0, null, contextKey);

  await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.SUCCEEDED,
  });

  assert.equal(h.sessionWrites.length, 1);
  assert.equal(h.sessionWrites[0].coordinatorContextAckKey, contextKey);
});

test('a stale generation cannot acknowledge coordinator context', async () => {
  const currentKey = buildCoordinatorDeliveryContextKey(PROJECT_ID, LEASE_GENERATION, 0);
  const staleGeneration = '55555555-5555-4555-8555-555555555555';
  const h = makeController(0, null, currentKey, staleGeneration);

  await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.SUCCEEDED,
  });

  assert.equal('coordinatorContextAckKey' in h.sessionWrites[0], false);
});

test('a pre-compaction turn cannot acknowledge the current coordinator context epoch', async () => {
  const staleEpoch = 17;
  const currentEpoch = 29;
  const staleKey = buildCoordinatorDeliveryContextKey(
    PROJECT_ID,
    LEASE_GENERATION,
    staleEpoch,
  );
  const h = makeController(0, null, staleKey, LEASE_GENERATION, currentEpoch);

  await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.SUCCEEDED,
  });

  assert.equal('coordinatorContextAckKey' in h.sessionWrites[0], false);
});

for (const status of [SharedRunStatus.FAILED, SharedRunStatus.INTERRUPTED] as const) {
  test(`${status} does not acknowledge coordinator context`, async () => {
    const contextKey = buildCoordinatorDeliveryContextKey(PROJECT_ID, LEASE_GENERATION, 0);
    const h = makeController(0, null, contextKey);

    await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
      turnId: 'turn-1',
      status,
      result: status === SharedRunStatus.FAILED ? 'provider failed' : 'interrupted by user',
    });

    assert.ok(h.sessionWrites.length > 0);
    assert.equal(
      h.sessionWrites.some((write) => 'coordinatorContextAckKey' in write),
      false,
    );
  });
}

test('a failed chat turn finalizes the session FAILED instead of parking it as idle', async () => {
  const h = makeController(0);

  const result = await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.FAILED,
    result: 'API Error: Connection closed mid-response.',
  });

  // AWAITING_INPUT would show as "Waiting for your reply" in the session list, hiding the
  // failure behind a row that reads exactly like an idle session waiting on the user.
  assert.deepEqual(result, { ok: true, status: RunStatus.FAILED });
  assert.deepEqual(h.statusWrites, [RunStatus.FAILED]);
  assert.equal(h.sessionWrites[0].error, 'API Error: Connection closed mid-response.');
  // The engine is still alive after a failed turn; the cancel-drain reclaims its slot.
  assert.ok(h.sessionWrites[0].cancelRequestedAt instanceof Date);
  // Which the runner's heartbeat hands over: over the runner link, its next one is told so.
  assert.deepEqual(h.marked, [h.runnerId]);
  assert.equal(h.retireCalls(), 1);
  assert.equal(h.inboxWakes(), 0);
  assert.deepEqual(h.sessionUpdates, [h.sessionId]);
});

test('a failed task turn retires its inbox generation in the terminal transaction', async () => {
  const h = makeController(0, '33333333-3333-4333-8333-333333333333');

  const result = await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.FAILED,
    result: 'provider failed',
  });

  assert.deepEqual(result, { ok: true, status: RunStatus.FAILED });
  assert.deepEqual(h.statusWrites, [RunStatus.FAILED]);
  assert.equal(h.retireCalls(), 1);
  assert.equal(h.inboxWakes(), 0);
  assert.deepEqual(h.sessionUpdates, [h.sessionId]);
  assert.deepEqual(h.taskChanges, ['33333333-3333-4333-8333-333333333333']);
});

/**
 * The failure's kind on the session, written with the error by the same terminal write (routing-account-health-design
 * §5.1, §10 Mixed versions): a runner that classifies sends `failure` and `admission`; an older one sends neither.
 */
test('a failed turn from a new runner stores its failure kind beside the error', async () => {
  const h = makeController(0);

  await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.FAILED,
    error: 'Cursor said: "Add a payment method to continue." The Cursor account needs this before the session can go on.',
    failure: { kind: 'ACCOUNT_ACTION_REQUIRED' as never, said: 'Add a payment method to continue' },
    admission: true,
  });

  assert.deepEqual(h.statusWrites, [RunStatus.FAILED]);
  assert.equal(h.sessionWrites[0].failureKind, 'ACCOUNT_ACTION_REQUIRED');
  assert.equal(h.sessionWrites[0].failureSaid, 'Add a payment method to continue');
  assert.equal(h.sessionWrites[0].failureScope, null);
  assert.equal(h.sessionWrites[0].admissionFailure, true);
});

test('a failed turn from an old runner stores no kind and fails as it did', async () => {
  const h = makeController(0);

  const result = await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.FAILED,
    result: 'provider failed',
  });

  assert.deepEqual(result, { ok: true, status: RunStatus.FAILED });
  assert.equal(h.sessionWrites[0].error, 'provider failed');
  assert.equal(h.sessionWrites[0].failureKind, null);
  assert.equal(h.sessionWrites[0].admissionFailure, null);
});

test('a failed unanswered turn with no runtimeSessionId clamps numTurns increment to 0', async () => {
  const h = makeController(0, null, null, LEASE_GENERATION, 0, false);

  await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.FAILED,
    numTurns: 1,
    error: 'failed to start Antigravity: session/new: context deadline exceeded',
    admission: true,
  });

  assert.deepEqual(h.statusWrites, [RunStatus.FAILED]);
  assert.deepEqual(h.sessionWrites[0].numTurns, { increment: 0 });
});

test('a failed unanswered turn with explicit admission:false still increments numTurns', async () => {
  const h = makeController(0, null, null, LEASE_GENERATION, 0, false);

  await h.controller.turnComplete({ id: h.runnerId }, h.sessionId, {
    turnId: 'turn-1',
    status: SharedRunStatus.FAILED,
    numTurns: 1,
    error: 'engine failed mid-turn',
    admission: false,
  });

  assert.deepEqual(h.statusWrites, [RunStatus.FAILED]);
  assert.deepEqual(h.sessionWrites[0].numTurns, { increment: 1 });
});
