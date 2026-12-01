import 'reflect-metadata';
import assert from 'node:assert/strict';
import { renderRawQuery, noSessionRequests } from '../test-support/prisma-transaction-double';
import { test } from 'node:test';
import { ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { isReleasedStatus } from '../common/session-release';
import { API_ERROR_RETRY_BACKOFF_MS, MAX_API_ERROR_RETRIES, RunEventType } from '@orbit/shared';
import { RunnerApiController } from './runner-api.controller';
import { coordinatorDeliveryTurnId } from '../projects/coordinator-delivery.service';
import { WATCH_TURN_KEY_PREFIX } from '../sessions/watch-turn-key';
import {
  renderRunEventSeqConflictMetrics,
  resetRunEventSeqConflictMetrics,
  runEventSeqConflictsSnapshot,
} from './run-event-seq-conflicts';

/** A row as it lands in `run_event`: the columns the events write path sets. */
type RunEventRow = {
  sessionId: string;
  seq: number;
  type: string;
  payload: unknown;
  turnId: string | null;
  createdAt: Date;
};

const CODEX_RATE_LIMITED =
  'exceeded retry limit, last status: 429 Too Many Requests, request id: 95e00d6c-68cc-4d64-b4da-01a6252260c2';

/**
 * The claim service as a session on no pool sees it: the credential lookups a rate limit makes answer
 * nothing, so the fixed backoff stands. These cases are about what ingestion writes, not about pools.
 */
const noPoolQueue = {
  sharedPoolRetryAt: async () => null,
  loginPoolRetryAt: async () => null,
} as never;

function makeController(
  status: RunStatus = RunStatus.AWAITING_INPUT,
  runtimeSessionId: string | null = 'runtime-1',
  // What the Session row already carries. The batch's single write is computed against these
  // (see the one-write invariant in common/lock-order.ts), so a test that wants to observe a set
  // being cleared has to start it non-empty — a write that would change nothing is not issued.
  stored: {
    runningBgShells?: string[];
    runningBgJobs?: string[];
    runningSubagents?: string[];
    turnContents?: Record<string, string | null>;
    /** Which session sent each turn (`conversation_turn.sender_session_id`), by turn id. */
    turnSenders?: Record<string, string>;
    /** The sessions a sender is read from (session-message.ts, owner-scoped): each one's owner and title. */
    senders?: Record<string, { ownerId: string; title: string }>;
    /** Each turn's key (`conversation_turn.client_turn_id`), by turn id: whose namespace it is in. */
    turnKeys?: Record<string, string>;
    /** The DELIVERED coordinator wakes a notification's card is read from (coordinator-delivery-card.ts). */
    coordinatorWakes?: Array<{ event: string; subjectId: string; detail: unknown; delivery: unknown; updatedAt: Date }>;
    coordinatorContextEpoch?: number;
    retryAttempts?: number;
  } = {},
  // An in-memory `run_event` for specs that read back what a batch actually stored. It keeps the
  // table's own key: a second row at the same (sessionId, seq) is silently skipped, which is what
  // `skipDuplicates: true` does and why a collision here loses a real event instead of failing.
  runEventTable?: RunEventRow[],
) {
  const calls = {
    createMany: [] as any[],
    updateMany: [] as any[],
    update: [] as any[],
    executeRaw: [] as string[],
    toolCreate: [] as any[],
    toolUpdate: [] as any[],
  };
  const publishedEvents: any[] = [];
  /** The `tool_call` table, as much of it as the fold reads: what a call was, and its result. */
  const toolCallRows: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: async (...args: unknown[]) => {
      // The launch read-back pairs tool_use with tool_result in run_event (common/run-event-tool-calls.ts);
      // the double answers it from the calls this batch wrote, which is what that read finds in the table.
      if (renderRawQuery(args).text.includes(`u."type" = 'tool_use'`)) {
        return toolCallRows.map((row) => ({
          sessionId: 'session-1', toolUseId: row.toolUseId, name: row.name, input: row.input, output: row.output ?? null,
        }));
      }
      return [{ id: 'session-1', leaseOwnerMatches: true }];
    },
    $executeRaw: async (...args: unknown[]) => {
      calls.executeRaw.push(renderRawQuery(args).text);
      return 1;
    },
    runEvent: {
      createMany: async (args: any) => {
        calls.createMany.push(args);
        if (!runEventTable) return { count: args.data.length };
        let count = 0;
        for (const row of args.data as RunEventRow[]) {
          if (runEventTable.some((r) => r.seq === row.seq)) continue;
          runEventTable.push(row);
          count += 1;
        }
        return { count };
      },
      // What the ingest reads back of the rows a batch's seqs already hold (run-event-seq-conflicts.ts).
      findMany: async (args: { where: { sessionId: string; seq: { in: number[] } } }) =>
        (runEventTable ?? []).filter((r) => r.sessionId === args.where.sessionId && args.where.seq.in.includes(r.seq)),
    },
    // Every tool_use is denormalized into tool_call on create, and its tool_result pairs back
    // via updateMany. Record both so a test can assert the id is stored and the outcome lands —
    // and keep the rows, because that is the table the running-set fold reads a background
    // launch's verdict out of (bg-launch-receipt.ts).
    toolCall: {
      createMany: async (args: any) => {
        calls.toolCreate.push(args);
        for (const row of args.data as Array<Record<string, unknown>>) {
          toolCallRows.push({ ...row, output: null });
        }
        return { count: args.data.length };
      },
      updateMany: async (args: any) => {
        calls.toolUpdate.push(args);
        for (const row of toolCallRows) {
          if (row.toolUseId === args.where.toolUseId) row.output = args.data.output ?? null;
        }
        return { count: 1 };
      },
      findMany: async (args: { where: { toolUseId: { in: string[] } } }) =>
        toolCallRows.filter(
          (row) => row.toolUseId != null && args.where.toolUseId.in.includes(String(row.toolUseId)),
        ),
    },
    // A returned call collects its still-PENDING card (reapApprovalsOfReturnedCalls); these
    // sessions have none.
    approval: {
      updateManyAndReturn: async () => [],
    },
    sessionRequest: noSessionRequests(),
    conversationTurn: {
      findMany: async (args: { where: { sessionId: string; id: { in: string[] } } }) =>
        Object.entries(stored.turnContents ?? {})
          .filter(([id]) => args.where.sessionId === 'session-1' && args.where.id.in.includes(id))
          .map(([id, content]) => ({
            id,
            content,
            senderSessionId: stored.turnSenders?.[id] ?? null,
            ...(stored.turnKeys?.[id] ? { clientTurnId: stored.turnKeys[id] } : {}),
          })),
    },
    // The coordinator's notifications delivered to this conversation, by the key their turn was written under.
    projectCoordinatorWake: {
      findMany: async (args: { where: { sessionId: string; OR: Array<{ delivery: { equals: string } }> } }) =>
        (stored.coordinatorWakes ?? []).filter((wake) => args.where.sessionId === 'session-1'
          && args.where.OR.some((key) => (wake.delivery as { clientTurnId?: string }).clientTurnId === key.delivery.equals)),
    },
    session: {
      findUniqueOrThrow: async () => ({
        ownerId: 'owner-1',
        status,
        // A terminal row carries its release column (session_release_fact_chk).
        ...(isReleasedStatus(status) ? { finishedAt: new Date() } : {}),
        runtimeSessionId,
        cancelRequestedAt: null,
        runningBgShells: stored.runningBgShells ?? [],
        runningBgJobs: stored.runningBgJobs ?? [],
        runningSubagents: stored.runningSubagents ?? [],
        coordinatorContextEpoch: stored.coordinatorContextEpoch ?? 0,
      }),
      findUnique: async () => ({
        ownerId: 'owner-1',
        provider: 'claude',
        taskId: null,
        retryAttempts: stored.retryAttempts ?? 0,
        codexAccount: null,
        claudeAccount: null,
        claudeAccountPinned: false,
        poolSwitchNotice: null,
        workspace: { env: null, codexAccount: null, claudeAccount: null },
      }),
      // A turn's sender, as the card reads it: only a session of the same owner is one.
      findFirst: async (args: { where: { id: string; ownerId: string } }) => {
        const sender = stored.senders?.[args.where.id];
        if (!sender || sender.ownerId !== args.where.ownerId) return null;
        return {
          id: args.where.id, title: sender.title, taskId: null, workspace: { name: 'orbit-worker' },
          permissionMode: null, engine: null, owner: { preferences: null },
        };
      },
      updateMany: async (args: any) => {
        calls.updateMany.push(args);
        return { count: 1 };
      },
      update: async (args: any) => {
        calls.update.push(args);
        return {};
      },
    },
  };
  const prisma = {
    $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
  };
  const realtime = {
    publish: (_sessionId: string, event: any) => publishedEvents.push(event),
    publishBatch: (_sessionId: string, events: any[]) => publishedEvents.push(...events),
  };
  return {
    calls,
    published: () => publishedEvents.length,
    publishedEvents: () => publishedEvents,
    controller: new RunnerApiController(prisma as never, noPoolQueue, realtime as never, {} as never, {} as never, {} as never, { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never),
  };
}

test('a reclaimed session init is persisted without advancing lastTurnAt', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 42,
        type: RunEventType.SYSTEM,
        ts: '2026-07-31T12:00:00.000Z',
        payload: { subtype: 'init', sessionId: 'runtime-1' },
      },
    ],
  });

  assert.equal(calls.createMany.length, 1, 'the runtime handshake remains durable');
  assert.equal(calls.updateMany.length, 0, 'the Session row is never written more than once');
  assert.ok(
    !calls.update.some((c: any) => 'lastTurnAt' in (c.data ?? {})),
    'the old activity time remains unchanged',
  );
});

test('a compaction boundary advances the coordinator epoch in the batch one-write', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 42,
        type: RunEventType.SYSTEM,
        ts: '2026-07-31T12:00:00.000Z',
        payload: { subtype: 'context_compacted' },
      },
    ],
  });

  assert.equal(calls.update.length, 1);
  assert.equal(calls.update[0].data.coordinatorContextEpoch, 42);
  assert.equal(calls.update[0].data.coordinatorContextAckKey, null);
});

test('replaying an already-observed compaction boundary does not advance the epoch', async () => {
  const { calls, controller } = makeController(
    RunStatus.AWAITING_INPUT,
    'runtime-1',
    { coordinatorContextEpoch: 42 },
  );

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 42,
        type: RunEventType.SYSTEM,
        ts: '2026-07-31T12:00:00.000Z',
        payload: { subtype: 'context_compacted' },
      },
    ],
  });

  assert.equal(calls.update.length, 1, 'the ordinary frontier update may still share this write');
  assert.equal('coordinatorContextEpoch' in calls.update[0].data, false);
  assert.equal('coordinatorContextAckKey' in calls.update[0].data, false);
});

test('an OpenCode init event persists the runtime id without counting as turn activity', async () => {
  const { calls, controller } = makeController(RunStatus.AWAITING_INPUT, null);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 42,
        type: RunEventType.SYSTEM,
        ts: '2026-07-31T12:00:00.000Z',
        payload: {
          runtime: 'opencode-server',
          subtype: 'init',
          provider: 'opencode',
          sessionId: 'opencode-runtime-1',
        },
      },
    ],
  });

  assert.equal(calls.createMany.length, 1, 'the runtime handshake remains durable');
  // One write, carrying the runtime id and nothing that would count as turn activity. The
  // `runtimeSessionId IS NULL` guard this used to carry in its WHERE is the value read under the
  // row lock, which nothing can move while this transaction holds it.
  assert.equal(calls.updateMany.length, 0);
  assert.equal(calls.update.length, 1);
  assert.deepEqual(calls.update[0].where, { id: 'session-1' });
  assert.equal(calls.update[0].data.runtimeSessionId, 'opencode-runtime-1');
  assert.equal('lastTurnAt' in calls.update[0].data, false);
});

test('an Antigravity init event persists the conversation id without counting as turn activity', async () => {
  const { calls, controller } = makeController(RunStatus.AWAITING_INPUT, null);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 7,
        type: RunEventType.SYSTEM,
        ts: '2026-10-03T12:00:00.000Z',
        // The shape docs/antigravity-runtime-contract.md §2.2 gives agy's `init`.
        payload: {
          subtype: 'init',
          provider: 'antigravity',
          sessionId: 'agy-conversation-1',
        },
      },
    ],
  });

  assert.equal(calls.createMany.length, 1, 'the runtime handshake remains durable');
  // The reaper's startup watchdog stands down on exactly this write: the runtime came up.
  assert.equal(calls.update.length, 1);
  assert.deepEqual(calls.update[0].where, { id: 'session-1' });
  assert.equal(calls.update[0].data.runtimeSessionId, 'agy-conversation-1');
  assert.equal('lastTurnAt' in calls.update[0].data, false);
});

test('a respawn handshake clears background work left by the previous process', async () => {
  const { calls, controller } = makeController(RunStatus.AWAITING_INPUT, 'runtime-1', {
    runningBgShells: ['toolu_prev'],
    runningSubagents: ['toolu_sub'],
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 42,
        type: RunEventType.SYSTEM,
        ts: '2026-07-31T12:00:00.000Z',
        payload: { subtype: 'resumed', sessionId: 'runtime-1' },
      },
    ],
  });

  // The runner emits `resumed` itself when it restarts an engine in place, and the shells that
  // engine was running died with it — no terminal notification for any of them.
  assert.ok(
    calls.update.some(
      (c: any) =>
        c.data?.runningBgShells?.length === 0 && c.data?.runningSubagents?.length === 0,
    ),
    'the handshake resets both outliving-work sets',
  );
});

/**
 * Claude Code emits an `init` at the head of every query, including the self-driven turns it
 * starts for a background-task notification. Resetting on those erased the very background work
 * whose notification woke the workspace — a session watching a live Monitor reported none. The
 * crash-recovery case that `init` used to stand in for is covered by /takeover-leases, which
 * every claim and reclaim performs.
 */
test('an init does not clear background work, since every query emits one', async () => {
  const { calls, controller } = makeController(RunStatus.AWAITING_INPUT, 'runtime-1', {
    runningBgShells: ['toolu_prev'],
    runningSubagents: ['toolu_sub'],
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 42,
        type: RunEventType.SYSTEM,
        ts: '2026-07-31T12:00:00.000Z',
        payload: { subtype: 'init', sessionId: 'runtime-1' },
      },
    ],
  });

  assert.ok(
    !calls.update.some(
      (c: any) =>
        c.data?.runningBgShells?.length === 0 && c.data?.runningSubagents?.length === 0,
    ),
    'a per-query init leaves the outliving-work sets alone',
  );
});

/** A Monitor is a background watcher with no run_in_background flag — backgrounding is all it
 *  does — and it reports in through the same terminal notification, so it is tracked alike. What
 *  says a watcher started is its own receipt, exactly as it is for a Bash shell; a Monitor call
 *  that never started has no process to retire (refused-bg-launch-not-counted.pg.spec.ts). */
const MONITOR_RECEIPT =
  'Monitor started (task bbairyimf, expires in 5m unless the source ends first; you get one' +
  ' notice at expiry — re-arm if you still need the watch). You will be notified on each event.' +
  ' Keep working — do not poll or sleep.';

test('a Monitor launch joins the running background set once its receipt says it started', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 42,
        type: RunEventType.TOOL_USE,
        ts: '2026-07-31T12:00:00.000Z',
        payload: { id: 'toolu_mon', name: 'Monitor', input: { command: 'until done; do :; done' } },
      },
      {
        seq: 43,
        type: RunEventType.TOOL_RESULT,
        ts: '2026-07-31T12:00:01.000Z',
        payload: { toolUseId: 'toolu_mon', content: MONITOR_RECEIPT },
      },
    ],
  });

  assert.equal(calls.executeRaw.length, 0, 'the running sets ride the batch\'s one Session write');
  assert.deepEqual(
    calls.update[0].data.runningBgShells,
    ['toolu_mon'],
    'the Monitor launch is recorded as background work',
  );
  assert.equal(
    'runningSubagents' in calls.update[0].data,
    false,
    'the set it did not touch is left out of the write entirely',
  );
});

/** The paired negative, on the same shape of call: the tool_use alone is a call, and no receipt
 *  means no process — a Monitor whose call failed validation leaves the session reading none. */
test('a Monitor call with no receipt puts nothing in the running background set', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 42,
        type: RunEventType.TOOL_USE,
        ts: '2026-07-31T12:00:00.000Z',
        payload: { id: 'toolu_mon', name: 'Monitor', input: { command: 'until done; do :; done' } },
      },
    ],
  });

  assert.equal(calls.update.length, 1, 'the batch is still written: it carries the call');
  assert.equal(
    'runningBgShells' in calls.update[0].data,
    false,
    'a watcher that never started is not background work, and the set is left out of the write',
  );
});

/** Claude Code's own receipts, verbatim from a production session (claude 2.1.282). */
const ASYNC_AGENT_ACK =
  'Async agent launched successfully. (This tool result is internal metadata — never quote or paste' +
  ' any part of it, including the agentId below, into a user-facing reply.) agentId: a05fc3596d22b3d3e';
const WORKFLOW_RECEIPT =
  'Workflow launched in background. Task ID: w2f3yv1s8\nSummary: 3 competing designs; 2 judges\n' +
  'Transcript dir: /root/.claude/projects/x/subagents/workflows/wf_37d4e19e-c97';

// The runtime's sub-agents are called Agent (Task before Claude Code 2.x) and a workflow is a team of
// them. The 08-14 Agent→Workspace rename rewrote the name this set is keyed on to one no call has,
// and from then on a session running background agents read "Waiting for your reply".
test('an async Agent and a Workflow count as running sub-agents until their notification', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 60, type: RunEventType.TOOL_USE, ts: '2026-09-25T06:03:38.000Z',
        payload: { id: 'toolu_agent', name: 'Agent', input: { description: 'Deep-read wikova', run_in_background: true } } },
      { seq: 61, type: RunEventType.TOOL_RESULT, ts: '2026-09-25T06:03:38.500Z',
        payload: { toolUseId: 'toolu_agent', content: [{ type: 'text', text: ASYNC_AGENT_ACK }] } },
      { seq: 62, type: RunEventType.TOOL_USE, ts: '2026-09-25T07:59:59.000Z',
        payload: { id: 'toolu_wf', name: 'Workflow', input: { resumeFromRunId: 'wf_37d4e19e-c97' } } },
      { seq: 63, type: RunEventType.TOOL_RESULT, ts: '2026-09-25T08:00:02.000Z',
        payload: { toolUseId: 'toolu_wf', content: WORKFLOW_RECEIPT } },
    ],
  });

  assert.deepEqual(
    calls.update[0].data.runningSubagents,
    ['toolu_agent', 'toolu_wf'],
    'both launch receipts leave their call running',
  );
});

test('an Orbit workflow remains running after its JSON receipt and clears on background completion', async () => {
  const toolUseId = 'toolu_orbit_workflow';
  const { calls, controller } = makeController();
  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 64, type: RunEventType.TOOL_USE, ts: '2026-11-19T06:00:00.000Z',
        payload: { id: toolUseId, name: 'mcp__orbit__workflow', input: {} } },
      { seq: 65, type: RunEventType.TOOL_RESULT, ts: '2026-11-19T06:00:01.000Z',
        payload: { toolUseId, content: [{ type: 'text', text: JSON.stringify({
          workflowRunId: 'workflow-1', status: 'running',
        }, null, 2) }] } },
    ],
  });
  assert.deepEqual(calls.update[0].data.runningSubagents, [toolUseId]);

  const ended = makeController(RunStatus.AWAITING_INPUT, 'runtime-1', { runningSubagents: [toolUseId] });
  await ended.controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 66, type: RunEventType.BACKGROUND_TASK, ts: '2026-11-19T06:01:00.000Z',
        payload: { toolUseId, kind: 'workflow', status: 'completed' } },
    ],
  });
  assert.deepEqual(ended.calls.update[0].data.runningSubagents, []);
});

test('an Orbit workflow re-announced after a resume counts as a running sub-agent, not a background job', async () => {
  const toolUseId = 'toolu_orbit_workflow';
  const { calls, controller } = makeController();
  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 70, type: RunEventType.BACKGROUND_TASK, ts: '2026-11-19T06:02:00.000Z',
        payload: { toolUseId, status: 'running', kind: 'subagent', workflowRunId: 'workflow-1' } },
    ],
  });
  assert.deepEqual(calls.update[0].data.runningSubagents, [toolUseId]);
  assert.equal(calls.update[0].data.runningBgJobs, undefined);
});

test('a Workflow leaves the running sub-agents when its notification arrives', async () => {
  const { calls, controller } = makeController(RunStatus.AWAITING_INPUT, 'runtime-1', {
    runningSubagents: ['toolu_agent', 'toolu_wf'],
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 70, type: RunEventType.BACKGROUND_TASK, ts: '2026-09-25T08:27:20.000Z',
        payload: { status: 'completed', shellId: 'w2f3yv1s8', toolUseId: 'toolu_wf', summary: 'Dynamic workflow completed' } },
    ],
  });

  assert.deepEqual(calls.update[0].data.runningSubagents, ['toolu_agent']);
});

// Session ac5fYOgID3kywMbjnz8xX (Claude Code 2.1.325): the background Agent's launch went into
// runningSubagents, a Claude restart reported it "stopped" with no <tool-use-id>, SendMessage revived
// it, and its "completed" notification named the SendMessage call. The runner reports both terminal
// notifications under the launch it recorded from the ack (runner-go noteAgentLaunch), and that is
// what empties the set; the ids the notifications carried themselves never could.
const RELAUNCH_ID = 'toolu_01E3219KcZphXTzWY9hPoVmr';
const RELAUNCH_SEND_ID = 'toolu_018uxDocXvBrR8Veipg6A15o';
function relaunchTail(stoppedId: string, completedId: string) {
  return [
    { seq: 101, type: RunEventType.BACKGROUND_TASK, ts: '2026-11-15T23:43:12.208Z',
      payload: { status: 'stopped', shellId: 'ac99e9cc2f9865c6f', toolUseId: stoppedId } },
    { seq: 102, type: RunEventType.TOOL_USE, ts: '2026-11-15T23:43:29.000Z',
      payload: { id: RELAUNCH_SEND_ID, name: 'SendMessage', input: { to: 'ac99e9cc2f9865c6f', message: 'Resume' } } },
    { seq: 103, type: RunEventType.TOOL_RESULT, ts: '2026-11-15T23:43:30.335Z',
      payload: { toolUseId: RELAUNCH_SEND_ID, content: [{ type: 'text', text: '{"success":true,"message":"Resuming agent ac99e9c","resumedAgentId":"ac99e9cc2f9865c6f"}' }] } },
    { seq: 104, type: RunEventType.BACKGROUND_TASK, ts: '2026-11-16T00:27:42.000Z',
      payload: { status: 'completed', shellId: 'ac99e9cc2f9865c6f', toolUseId: completedId } },
  ];
}

test('a restarted and revived background Agent leaves runningSubagents when its ends name the launch', async () => {
  const launch = makeController();
  await launch.controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 99, type: RunEventType.TOOL_USE, ts: '2026-11-15T23:06:45.000Z',
        payload: { id: RELAUNCH_ID, name: 'Agent', input: { description: 'Probe', run_in_background: true } } },
      { seq: 100, type: RunEventType.TOOL_RESULT, ts: '2026-11-15T23:07:12.814Z',
        payload: { toolUseId: RELAUNCH_ID, content: [{ type: 'text', text: ASYNC_AGENT_ACK }] } },
    ],
  });
  assert.deepEqual(launch.calls.update[0].data.runningSubagents, [RELAUNCH_ID], 'the launch is running');

  const { calls, controller } = makeController(RunStatus.AWAITING_INPUT, 'runtime-1', { runningSubagents: [RELAUNCH_ID] });
  await controller.events({ id: 'runner-1' }, 'session-1', { events: relaunchTail(RELAUNCH_ID, RELAUNCH_ID) });
  assert.deepEqual(calls.update[0].data.runningSubagents, [], 'nothing is left running, and the revival does not re-enter the set');
});

test('the same ends under the ids the notifications carried leave the launch stuck (why the runner maps them)', async () => {
  const { calls, controller } = makeController(RunStatus.AWAITING_INPUT, 'runtime-1', { runningSubagents: [RELAUNCH_ID] });
  await controller.events({ id: 'runner-1' }, 'session-1', { events: relaunchTail('', RELAUNCH_SEND_ID) });
  assert.equal('runningSubagents' in (calls.update[0]?.data ?? {}), false, 'the launch stays in runningSubagents');
});

// Orbit's own SubAgent (docs/subagent-design.md §6.2): a background delegate's receipt leaves it running,
// a foreground delegate's result is its completion.
test('a background delegate counts as a running sub-agent until its notification; a foreground one ends with its result', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 90, type: RunEventType.TOOL_USE, ts: '2026-11-11T07:00:00.000Z',
        payload: { id: 'toolu_bg', name: 'mcp__orbit__delegate', input: { description: 'Sweep', prompt: 'Read', background: true } } },
      { seq: 91, type: RunEventType.TOOL_RESULT, ts: '2026-11-11T07:00:00.200Z',
        payload: { toolUseId: 'toolu_bg', content: [{ type: 'text', text: '{\n  "runId": "r1",\n  "status": "running"\n}' }] } },
      { seq: 92, type: RunEventType.TOOL_USE, ts: '2026-11-11T07:00:01.000Z',
        payload: { id: 'toolu_fg', name: 'mcp__orbit__delegate', input: { description: 'Fix', prompt: 'Fix it' } } },
      { seq: 93, type: RunEventType.TOOL_RESULT, ts: '2026-11-11T07:02:00.000Z',
        payload: { toolUseId: 'toolu_fg', content: [{ type: 'text', text: '{"runId":"r2","status":"DONE","result":"fixed"}' }] } },
    ],
  });
  assert.deepEqual(calls.update[0].data.runningSubagents, ['toolu_bg']);
});

test('a background delegate leaves the running sub-agents when its terminal background_task arrives', async () => {
  const { calls, controller } = makeController(RunStatus.AWAITING_INPUT, 'runtime-1', {
    runningSubagents: ['toolu_agent', 'toolu_bg'],
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 95, type: RunEventType.BACKGROUND_TASK, ts: '2026-11-11T07:10:00.000Z',
        payload: { status: 'completed', toolUseId: 'toolu_bg', summary: 'SubAgent finished' } },
    ],
  });
  assert.deepEqual(calls.update[0].data.runningSubagents, ['toolu_agent']);
});

/** The paired negative: a sub-agent run inline answers in its own tool_result, so the same batch
 *  that started it ends it — and a Workflow the tool refused never started at all. */
test('an inline Agent and a refused Workflow leave no running sub-agent behind', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 80, type: RunEventType.TOOL_USE, ts: '2026-09-25T06:00:00.000Z',
        payload: { id: 'toolu_inline', name: 'Agent', input: { description: 'Quick lookup' } } },
      { seq: 81, type: RunEventType.TOOL_RESULT, ts: '2026-09-25T06:01:00.000Z',
        payload: { toolUseId: 'toolu_inline', content: [{ type: 'text', text: 'Here is my research report.' }] } },
      { seq: 82, type: RunEventType.TOOL_USE, ts: '2026-09-25T06:02:00.000Z',
        payload: { id: 'toolu_bad', name: 'Workflow', input: { script: 'no meta' } } },
      { seq: 83, type: RunEventType.TOOL_RESULT, ts: '2026-09-25T06:02:00.100Z',
        payload: { toolUseId: 'toolu_bad', content: 'Error: script must begin with export const meta', isError: true } },
    ],
  });

  assert.equal('runningSubagents' in calls.update[0].data, false, 'nothing is left running');
});

// A background sub-agent keeps reporting after the turn that started it has answered. Its text is a
// report to its caller, not the workspace's reply: it must neither become the list's preview nor
// feed the retry decision (whose "API Error" armed a re-send of the person's message).
test('a sub-agent reply is neither the preview nor a retry signal', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 90, type: RunEventType.ASSISTANT, ts: '2026-09-25T06:05:12.000Z',
        payload: { text: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}', parentToolUseId: 'toolu_agent' } },
      { seq: 91, type: RunEventType.ASSISTANT, ts: '2026-09-25T06:05:13.000Z',
        payload: { text: 'Now the enqueue side and URL canonicalization.', parentToolUseId: 'toolu_agent' } },
    ],
  });

  const data = calls.update[0]?.data ?? {};
  assert.equal('lastAssistantText' in data, false, 'the preview keeps the workspace\'s own last reply');
  assert.equal('retryAt' in data, false, 'no retry is armed or cleared by a sub-agent');
});

// The turn Claude Code starts for a background notification carries no turn id. Its failure is not
// the person's message failing — that one was answered before it — so nothing is armed to re-send it.
test('a failure in a turn nobody delivered arms no retry', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 95, type: RunEventType.ASSISTANT, ts: '2026-09-25T07:32:56.000Z',
        payload: { text: "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later." } },
    ],
  });

  const data = calls.update[0]?.data ?? {};
  assert.equal(data.lastAssistantText?.startsWith('API Error'), true, 'it is still the preview');
  assert.equal('retryAt' in data, false, 'and nothing is armed to re-send the answered message');
});

test('a delivered Codex 429 retry exhaustion error arms the existing bounded backoff', async () => {
  const { calls, controller } = makeController();
  const before = Date.now();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 96,
        type: RunEventType.ERROR,
        ts: '2026-09-25T07:33:56.000Z',
        turnId: 'turn-1',
        payload: { message: CODEX_RATE_LIMITED },
      },
    ],
  });

  const retryAt = calls.update[0]?.data?.retryAt as Date | undefined;
  assert.ok(retryAt instanceof Date, 'the delivered error arms a retry');
  const delay = retryAt.getTime() - before;
  assert.ok(
    delay >= API_ERROR_RETRY_BACKOFF_MS[0] && delay <= API_ERROR_RETRY_BACKOFF_MS[0] * 1.3,
    `expected the first step (+jitter), got ${delay}ms`,
  );
});

test('a delivered Codex 429 retry exhaustion error leaves an exhausted budget unarmed', async () => {
  const { calls, controller } = makeController(
    RunStatus.AWAITING_INPUT,
    'runtime-1',
    { retryAttempts: MAX_API_ERROR_RETRIES },
  );

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 97,
        type: RunEventType.ERROR,
        ts: '2026-09-25T07:34:56.000Z',
        turnId: 'turn-1',
        payload: { message: CODEX_RATE_LIMITED },
      },
    ],
  });

  assert.equal(calls.update[0]?.data?.retryAt, null, 'the bounded budget stays exhausted');
  assert.equal('retryAttempts' in (calls.update[0]?.data ?? {}), false, 'ingestion does not spend an attempt');
});

test('an undelivered Codex 429 retry exhaustion error arms no automatic retry', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 98,
        type: RunEventType.ERROR,
        ts: '2026-09-25T07:35:56.000Z',
        payload: { message: CODEX_RATE_LIMITED },
      },
    ],
  });

  assert.equal(
    'retryAt' in (calls.update[0]?.data ?? {}),
    false,
    'a background turn does not re-send a delivered message',
  );
});

// A tool_use stores its id, and the tool_result pairs back to the row to fill the outcome —
// output/is_error/finished_at were dead columns until the id gave the result something to join to.
test('a tool_result fills the outcome of the tool_call its tool_use created', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 50,
        type: RunEventType.TOOL_USE,
        ts: '2026-07-31T12:00:00.000Z',
        payload: { id: 'toolu_1', name: 'task_create', input: { title: 'x' } },
      },
      {
        seq: 51,
        type: RunEventType.TOOL_RESULT,
        ts: '2026-07-31T12:00:01.000Z',
        payload: { toolUseId: 'toolu_1', content: 'created task t_9', isError: false },
      },
    ],
  });

  assert.equal(calls.toolCreate[0].data[0].toolUseId, 'toolu_1', 'the tool_use id is stored');
  assert.equal(calls.toolUpdate.length, 1, 'the result pairs back to exactly one row');
  assert.deepEqual(calls.toolUpdate[0].where, { sessionId: 'session-1', toolUseId: 'toolu_1' });
  assert.equal(calls.toolUpdate[0].data.output, 'created task t_9');
  assert.equal(calls.toolUpdate[0].data.isError, false);
});

// A result whose runtime emitted no tool_use id must not run an update — { toolUseId: '' } would
// smear one outcome across every id-less row an old runtime produced.
test('a tool_result with no tool_use id updates nothing', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 52,
        type: RunEventType.TOOL_RESULT,
        ts: '2026-07-31T12:00:02.000Z',
        payload: { content: 'orphan output' },
      },
    ],
  });

  assert.equal(calls.toolUpdate.length, 0, 'an id-less result never issues an update');
});

test('a durable turn event still advances lastTurnAt', async () => {
  const { calls, controller } = makeController();

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 43,
        type: RunEventType.SYSTEM,
        ts: '2026-07-31T12:01:00.000Z',
        turnId: 'turn-1',
        payload: { subtype: 'status' },
      },
    ],
  });

  assert.equal(calls.updateMany.length, 0, 'the Session row is written once, not once per field');
  assert.equal(calls.update.length, 1);
  assert.ok(calls.update[0].data.lastTurnAt instanceof Date);
});

/**
 * The batch's Session write — which now carries the list-preview columns along with everything
 * else the batch changed, because a batch writes the row exactly once (common/lock-order.ts, I3).
 * The filter is kept so the assertion still names what it is reading.
 */
function previewUpdate(calls: { update: any[] }) {
  const hit = calls.update.filter((c: any) => 'lastToolUse' in (c.data ?? {}));
  assert.equal(hit.length, 1, 'exactly one Session write per batch');
  return hit[0].data;
}

/**
 * How full the context window is (Session.contextTokens) — the measurement a caller rotating a
 * long-lived session needs, denormalized off the turn_end event that already carries it for the
 * clients' gauge. The lifetime token sums cannot answer this: they only grow.
 */
test('the latest turn_end sets the session context size', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 1,
        type: RunEventType.TURN_END,
        ts: '2026-08-09T01:22:21.000Z',
        turnId: 'turn-1',
        payload: { subtype: 'success', numTurns: 1, contextTokens: 94_500, contextWindow: 1_000_000 },
      },
      {
        seq: 2,
        type: RunEventType.TURN_END,
        ts: '2026-08-09T01:31:02.000Z',
        turnId: 'turn-2',
        payload: { subtype: 'success', numTurns: 2, contextTokens: 109_879, contextWindow: 1_000_000 },
      },
    ],
  });

  assert.equal(previewUpdate(calls).contextTokens, 109_879, 'the last one wins');
  assert.equal(previewUpdate(calls).contextWindow, 1_000_000);
});

/**
 * The two halves are one reading. A session that switches model mid-life reports a new pair; the
 * denominator must move with the numerator it arrived beside, not be reduced separately — a 1M
 * numerator under a 200k window (or the reverse) is a gauge reading over 100% or a session that
 * looks idle when it is nearly full.
 */
test('the window is taken from the same event as the tokens it divides', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 1,
        type: RunEventType.TURN_END,
        ts: '2026-08-09T02:00:00.000Z',
        turnId: 'turn-1',
        payload: { subtype: 'success', numTurns: 1, contextTokens: 620_000, contextWindow: 1_000_000 },
      },
      {
        // Switched to a smaller-window model: the pair moves together.
        seq: 2,
        type: RunEventType.TURN_END,
        ts: '2026-08-09T02:10:00.000Z',
        turnId: 'turn-2',
        payload: { subtype: 'success', numTurns: 2, contextTokens: 12_000, contextWindow: 200_000 },
      },
    ],
  });

  const data = previewUpdate(calls);
  assert.equal(data.contextTokens, 12_000);
  assert.equal(data.contextWindow, 200_000);
});

/**
 * A runner too old to report a window still reports tokens. Writing the numerator while leaving a
 * previously stored denominator in place is the lesser evil: it is stale by one release, whereas
 * blanking it would drop the reading entirely and re-open the guessing the column exists to end.
 */
test('a runner that reports no window still updates the token count', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 1,
        type: RunEventType.TURN_END,
        ts: '2026-08-09T03:00:00.000Z',
        turnId: 'turn-1',
        payload: { subtype: 'success', numTurns: 1, contextTokens: 94_500 },
      },
    ],
  });

  const data = previewUpdate(calls);
  assert.equal(data.contextTokens, 94_500);
  assert.equal('contextWindow' in data, false);
});

test('a runtime that reports no context size leaves the stored one standing', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 3,
        type: RunEventType.TURN_END,
        ts: '2026-08-09T01:40:00.000Z',
        turnId: 'turn-3',
        // Kimi (and any runner too old to report it) sends the turn end without the field; the
        // Codex/OpenCode payloads send 0 when their usage was missing. Neither means "empty".
        payload: { subtype: 'success', numTurns: 3, contextTokens: 0 },
      },
    ],
  });

  assert.equal('contextTokens' in previewUpdate(calls), false);
});

/**
 * A turn interrupted before the workspace said anything must keep the message you sent as the list's
 * preview. The interrupt and the turn end are frontier events but not *answers*, so they must not
 * write null over `lastUserText` — doing so left the row with no preview at all.
 */
test('an interrupt before any reply keeps the pending user message', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 1,
        type: RunEventType.USER,
        ts: '2026-08-04T01:21:58.000Z',
        turnId: 'turn-1',
        payload: { text: '设置按钮的底色很奇怪，请帮我 review' },
      },
      {
        seq: 2,
        type: RunEventType.SYSTEM,
        ts: '2026-08-04T01:22:05.000Z',
        turnId: 'turn-1',
        payload: { subtype: 'init', sessionId: 'runtime-1' },
      },
      {
        seq: 3,
        type: RunEventType.INTERRUPT,
        ts: '2026-08-04T01:22:09.000Z',
        turnId: 'turn-1',
        payload: {},
      },
      {
        seq: 4,
        type: RunEventType.TURN_END,
        ts: '2026-08-04T01:22:09.000Z',
        turnId: 'turn-1',
        payload: { subtype: 'error_during_execution' },
      },
    ],
  });

  // The init handshake in this batch also resets the outliving-work sets, so pick the preview
  // write rather than assuming it's the only one.
  const preview = previewUpdate(calls);
  assert.equal(preview.lastUserText, '设置按钮的底色很奇怪，请帮我 review');
  assert.equal(preview.lastToolUse, null, 'the turn ended, so no tool is in flight');
});

test('the pending preview uses authored turn text instead of delivery context', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': 'review the button colour' },
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{
      seq: 1,
      type: RunEventType.USER,
      ts: '2026-08-04T01:21:58.000Z',
      turnId: 'turn-1',
      payload: {
        text: 'review the button colour\n\n<orbit_project_coordinator_context>\nrole\n</orbit_project_coordinator_context>',
      },
    }],
  });

  assert.equal(previewUpdate(calls).lastUserText, 'review the button colour');
});

test('an attachment-only coordinator turn never previews generated context as user text', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': null },
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{
      seq: 1,
      type: RunEventType.USER,
      ts: '2026-08-04T01:21:58.000Z',
      turnId: 'turn-1',
      payload: {
        text: '\n\n<orbit_project_coordinator_context>\nrole\n</orbit_project_coordinator_context>',
      },
    }],
  });

  assert.equal(previewUpdate(calls).lastUserText, null);
});

/**
 * A tool is not an answer. While one is in flight the row shows it (`lastToolUse` outranks the
 * message), but between tools the workspace is still working on that message — and clearing there
 * dropped the row back to the PREVIOUS turn's reply for the rest of a tool-heavy turn, which is
 * exactly the "it already answered me" misreading the preview exists to prevent.
 */
test('a tool does not answer the pending message', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 1,
        type: RunEventType.USER,
        ts: '2026-08-04T01:21:58.000Z',
        turnId: 'turn-1',
        payload: { text: 'read png behaves differently on iOS and web' },
      },
      {
        seq: 2,
        type: RunEventType.TOOL_USE,
        ts: '2026-08-04T01:22:01.000Z',
        turnId: 'turn-1',
        payload: { id: 'tool-1', name: 'Bash', input: {} },
      },
      {
        seq: 3,
        type: RunEventType.TOOL_RESULT,
        ts: '2026-08-04T01:22:03.000Z',
        turnId: 'turn-1',
        payload: { toolUseId: 'tool-1', output: 'ok' },
      },
    ],
  });

  const preview = previewUpdate(calls);
  assert.equal(preview.lastUserText, 'read png behaves differently on iOS and web');
  assert.equal(preview.lastToolUse, null, 'the tool finished, so none is in flight');
});

test('a reply answers the pending message and clears it', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 1,
        type: RunEventType.USER,
        ts: '2026-08-04T01:21:58.000Z',
        turnId: 'turn-1',
        payload: { text: 'review the button colour' },
      },
      {
        seq: 2,
        type: RunEventType.ASSISTANT,
        ts: '2026-08-04T01:22:20.000Z',
        turnId: 'turn-1',
        payload: { text: 'Looks like a token mismatch.' },
      },
      {
        seq: 3,
        type: RunEventType.TURN_END,
        ts: '2026-08-04T01:22:21.000Z',
        turnId: 'turn-1',
        payload: {},
      },
    ],
  });

  const preview = previewUpdate(calls);
  assert.equal(preview.lastAssistantText, 'Looks like a token mismatch.');
  assert.equal(preview.lastUserText, null, 'the reply replaced the pending message');
});

/** A batch that neither asks nor answers must leave the stored message untouched. */
test('a batch with no user turn and no answer never writes lastUserText', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 9,
        type: RunEventType.SYSTEM,
        ts: '2026-08-04T01:23:00.000Z',
        turnId: 'turn-2',
        payload: { subtype: 'status' },
      },
    ],
  });

  assert.ok(
    !('lastUserText' in previewUpdate(calls)),
    'no event decided either way, so the column is left alone',
  );
});

/**
 * Another session's message names that session on the row (`lastUserFrom`,
 * docs/session-list-projects-design.md §3.5): the sender the card stored with this very echo names,
 * in the same write as the text — never a sender read out of the words.
 */
test('another session’s message is previewed with the session its card names', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': 'criterion 3 is ready' },
    turnSenders: { 'turn-1': 'sender-1' },
    senders: { 'sender-1': { ownerId: 'owner-1', title: 'Worker: criterion 3' } },
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{
      seq: 1,
      type: RunEventType.USER,
      ts: '2026-11-07T01:21:58.000Z',
      turnId: 'turn-1',
      payload: { text: 'criterion 3 is ready\n\n<orbit-session-message from-session="x">\n</orbit-session-message>' },
    }],
  });

  const preview = previewUpdate(calls);
  assert.equal(preview.lastUserText, 'criterion 3 is ready');
  assert.equal(preview.lastUserFromSessionId, 'sender-1');
  assert.equal(preview.lastUserFromTitle, 'Worker: criterion 3');
  const [echo] = calls.createMany[0].data as Array<{ payload: { sessionMessage?: Record<string, unknown> } }>;
  assert.equal(echo.payload.sessionMessage?.fromSessionId, preview.lastUserFromSessionId, 'the row and the card name different sessions');
  assert.equal(echo.payload.sessionMessage?.fromTitle, preview.lastUserFromTitle);
});

test('the owner’s message, and a sender of another account, are previewed with no sender', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': 'mine', 'turn-2': 'from a session of another account' },
    turnSenders: { 'turn-2': 'stranger-1' },
    senders: { 'stranger-1': { ownerId: 'owner-2', title: 'Not yours' } },
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{ seq: 1, type: RunEventType.USER, ts: '2026-11-07T01:21:58.000Z', turnId: 'turn-1', payload: { text: 'mine' } }],
  });
  const mine = previewUpdate(calls);
  assert.deepEqual([mine.lastUserText, mine.lastUserFromSessionId, mine.lastUserFromTitle], ['mine', null, null]);

  calls.update.length = 0;
  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{ seq: 2, type: RunEventType.USER, ts: '2026-11-07T01:22:58.000Z', turnId: 'turn-2', payload: { text: 'from a session of another account' } }],
  });
  const preview = previewUpdate(calls);
  assert.equal(preview.lastUserFromSessionId, null, 'another account’s session was named');
  assert.equal(preview.lastUserFromTitle, null);
});

test('a reply clears the sender together with the message', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': 'criterion 3 is ready' },
    turnSenders: { 'turn-1': 'sender-1' },
    senders: { 'sender-1': { ownerId: 'owner-1', title: 'Worker: criterion 3' } },
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 1, type: RunEventType.USER, ts: '2026-11-07T01:21:58.000Z', turnId: 'turn-1', payload: { text: 'criterion 3 is ready' } },
      { seq: 2, type: RunEventType.ASSISTANT, ts: '2026-11-07T01:22:20.000Z', turnId: 'turn-1', payload: { text: 'Thanks, reviewing it.' } },
    ],
  });

  const preview = previewUpdate(calls);
  assert.equal(preview.lastUserText, null);
  assert.equal(preview.lastUserFromSessionId, null, 'the sender outlived the message it named');
  assert.equal(preview.lastUserFromTitle, null);
});

test('a batch that neither asks nor answers leaves the sender alone', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{ seq: 9, type: RunEventType.SYSTEM, ts: '2026-11-07T01:23:00.000Z', turnId: 'turn-2', payload: { subtype: 'status' } }],
  });

  const preview = previewUpdate(calls);
  assert.ok(!('lastUserFromSessionId' in preview) && !('lastUserFromTitle' in preview));
});

/**
 * A message Orbit wrote itself says so on the row (`lastUserFromOrbit`, docs/session-list-projects-design.md
 * §3.5, owner 2026-11-07): read off the turn's own key and the cards stored with this very echo, in the same
 * write as the text, and with the card of a coordinator's notification, which the row's sentence is written
 * from — the card the transcript is drawn with, not a second reading of it.
 */
test('a watch’s wake is previewed as Orbit’s, with no card', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': 'Orbit Watch w-1 matched at generation 2: CI finished\n\nThis turn was queued by the watch.' },
    turnKeys: { 'turn-1': `${WATCH_TURN_KEY_PREFIX}44444444-4444-4444-8444-444444444444:2` },
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{ seq: 1, type: RunEventType.USER, ts: '2026-11-07T07:21:58.000Z', turnId: 'turn-1', payload: { text: 'Orbit Watch w-1 matched' } }],
  });

  const preview = previewUpdate(calls);
  assert.match(preview.lastUserText, /^Orbit Watch w-1 matched at generation 2/);
  assert.deepEqual(preview.lastUserFromOrbit, { coordinatorDelivery: null });
  assert.equal(preview.lastUserFromSessionId, null, 'a session was named for Orbit’s words');
});

test('a coordinator’s notification is previewed as Orbit’s, with the card its echo is stored with', async () => {
  const key = coordinatorDeliveryTurnId('wake-key-1');
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': 'From Orbit · project “Rows” has a revision of completion evidence for you to decide' },
    turnKeys: { 'turn-1': key },
    coordinatorWakes: [{
      event: 'COMPLETION_EVIDENCE_REVISED',
      subjectId: 'task-1',
      detail: { title: 'Orbit lines', evidenceRevision: 2 },
      delivery: { clientTurnId: key },
      updatedAt: new Date('2026-11-07T07:20:00.000Z'),
    }],
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{ seq: 1, type: RunEventType.USER, ts: '2026-11-07T07:21:58.000Z', turnId: 'turn-1', payload: { text: 'From Orbit · project' } }],
  });

  const preview = previewUpdate(calls);
  const card = {
    kind: 'EVIDENCE_SUBMITTED',
    task: { id: 'task-1', title: 'Orbit lines' },
    revision: 2,
    count: null,
    deliveredAt: '2026-11-07T07:20:00.000Z',
    toCoordinator: true,
  };
  assert.deepEqual(preview.lastUserFromOrbit, { coordinatorDelivery: card });
  const [echo] = calls.createMany[0].data as Array<{ payload: { coordinatorDelivery?: unknown } }>;
  assert.deepEqual(echo.payload.coordinatorDelivery, card, 'the row and the transcript read different cards');
});

test('the owner’s message, and a session’s under a key of Orbit’s namespace, are not Orbit’s', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': 'mine', 'turn-2': 'a report' },
    turnKeys: { 'turn-1': '7a0c3f53-0c5e-4f0e-9d1c-6f3f9f1b2c4d', 'turn-2': `${WATCH_TURN_KEY_PREFIX}chosen-by-an-agent` },
    turnSenders: { 'turn-2': 'sender-1' },
    senders: { 'sender-1': { ownerId: 'owner-1', title: 'Worker: criterion 3' } },
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{ seq: 1, type: RunEventType.USER, ts: '2026-11-07T07:21:58.000Z', turnId: 'turn-1', payload: { text: 'mine' } }],
  });
  assert.equal(previewUpdate(calls).lastUserFromOrbit, Prisma.DbNull, 'the owner’s words read as Orbit’s');

  calls.update.length = 0;
  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{ seq: 2, type: RunEventType.USER, ts: '2026-11-07T07:22:58.000Z', turnId: 'turn-2', payload: { text: 'a report' } }],
  });
  const preview = previewUpdate(calls);
  assert.equal(preview.lastUserFromSessionId, 'sender-1');
  assert.equal(preview.lastUserFromOrbit, Prisma.DbNull, 'a session’s message read as Orbit’s for the key it chose');
});

test('a reply clears Orbit’s mark together with the message', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {
    turnContents: { 'turn-1': 'Orbit Watch w-1 matched at generation 2: CI finished' },
    turnKeys: { 'turn-1': `${WATCH_TURN_KEY_PREFIX}44444444-4444-4444-8444-444444444444:2` },
  });

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 1, type: RunEventType.USER, ts: '2026-11-07T07:21:58.000Z', turnId: 'turn-1', payload: { text: 'Orbit Watch' } },
      { seq: 2, type: RunEventType.ASSISTANT, ts: '2026-11-07T07:22:20.000Z', turnId: 'turn-1', payload: { text: 'CI is green.' } },
    ],
  });

  const preview = previewUpdate(calls);
  assert.equal(preview.lastUserText, null);
  assert.equal(preview.lastUserFromOrbit, Prisma.DbNull, 'Orbit’s mark outlived the message it was on');
});

test('a batch that neither asks nor answers leaves Orbit’s mark alone', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [{ seq: 9, type: RunEventType.SYSTEM, ts: '2026-11-07T07:23:00.000Z', turnId: 'turn-2', payload: { subtype: 'status' } }],
  });

  assert.ok(!('lastUserFromOrbit' in previewUpdate(calls)));
});

test('terminal sessions reject durable events before any write or publish', async () => {
  for (const status of [RunStatus.SUCCEEDED, RunStatus.FAILED, RunStatus.CANCELLED]) {
    const { calls, controller, published } = makeController(status);

    await assert.rejects(
      controller.events({ id: 'runner-1' }, 'session-1', {
        events: [
          {
            seq: 44,
            type: RunEventType.ASSISTANT,
            ts: '2026-07-31T12:02:00.000Z',
            turnId: 'turn-1',
            payload: { text: 'late zombie output' },
          },
        ],
      }),
      ConflictException,
    );

    assert.equal(calls.createMany.length, 0);
    assert.equal(calls.updateMany.length, 0);
    assert.equal(published(), 0);
  }
});

test('terminal sessions reject empty and streaming-only batches too', async () => {
  for (const events of [
    [],
    [
      {
        seq: 45,
        type: RunEventType.TEXT_DELTA,
        ts: '2026-07-31T12:03:00.000Z',
        payload: { text: 'late' },
      },
    ],
  ]) {
    const { calls, controller, published } = makeController(RunStatus.FAILED);
    await assert.rejects(
      controller.events({ id: 'runner-1' }, 'session-1', { events }),
      ConflictException,
    );
    assert.equal(calls.createMany.length, 0);
    assert.equal(calls.updateMany.length, 0);
    assert.equal(published(), 0);
  }
});

test('tool_output is broadcast at live-only seq 0 but never persisted or treated as a tool result', async () => {
  const { calls, controller, published, publishedEvents } = makeController(RunStatus.RUNNING);
  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      {
        seq: 46,
        type: RunEventType.TOOL_OUTPUT,
        ts: '2026-08-30T12:03:00.000Z',
        turnId: 'turn-1',
        payload: { toolUseId: 'shell-turn-1', content: 'still running' },
      },
    ],
  });
  assert.equal(calls.createMany.length, 0);
  assert.equal(calls.toolUpdate.length, 0, 'live output must not complete the tool_call row');
  assert.equal(calls.updateMany.length, 0, 'live output must not move session durable state');
  assert.equal(published(), 1);
  assert.equal(publishedEvents()[0].seq, 0, 'old clients must not advance their durable cursor');
  assert.equal(publishedEvents()[0].payload.content, 'still running');
  assert.equal(publishedEvents()[0].payload.snapshotSeq, 46, 'clients can order live snapshots separately');
});

/** A controller wired only for the read path: session ownership plus one raw query. */
function makeReaderController(rows: unknown[], assignedRunnerId = 'runner-1') {
  const prisma = {
    session: { findUnique: async () => ({ id: 'session-1', assignedRunnerId }) },
    $queryRaw: async () => rows,
  };
  return new RunnerApiController(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never);
}

test('the transcript read hands back whole payloads oldest-first', async () => {
  const controller = makeReaderController([
    { seq: 1, type: RunEventType.USER, payload: { text: 'hi' }, ts: new Date(0) },
    { seq: 2, type: RunEventType.ASSISTANT, payload: { text: 'x'.repeat(5000) }, ts: new Date(0) },
  ]);

  const out = await controller.sessionEvents({ id: 'runner-1' }, 'session-1', '0', '10');

  assert.equal(out.hasMore, false);
  assert.deepEqual(
    out.events.map((e) => e.seq),
    [1, 2],
  );
  // A rebuilt transcript assembled from preview-sized tool bodies would rewrite the workspace's
  // own history, so this path must never truncate the way the clients' /events/page does.
  assert.equal((out.events[1].payload as { text: string }).text.length, 5000);
});

test('the transcript read reports more without leaking the probe row', async () => {
  const rows = Array.from({ length: 3 }, (_, i) => ({
    seq: i + 1,
    type: RunEventType.USER,
    payload: {},
    ts: new Date(0),
  }));
  const controller = makeReaderController(rows);

  const out = await controller.sessionEvents({ id: 'runner-1' }, 'session-1', '0', '2');

  assert.equal(out.hasMore, true, 'the extra row means older history remains');
  assert.equal(out.events.length, 2, 'the probe row itself is not returned');
});

test('another runner cannot read a session transcript', async () => {
  const controller = makeReaderController([], 'runner-2');

  await assert.rejects(
    controller.sessionEvents({ id: 'runner-1' }, 'session-1', undefined, undefined),
    ForbiddenException,
  );
});

test('a recent turn-attributed batch cannot bypass the terminal fence', async () => {
  const { calls, controller, published } = makeController(RunStatus.FAILED);

  await assert.rejects(
    controller.events({ id: 'runner-1' }, 'session-1', {
      events: [
        {
          seq: 46,
          type: RunEventType.ASSISTANT,
          ts: new Date().toISOString(),
          turnId: 'turn-1',
          payload: { text: 'late zombie output' },
        },
      ],
    }),
    ConflictException,
  );

  assert.equal(calls.createMany.length, 0);
  assert.equal(calls.updateMany.length, 0);
  assert.equal(published(), 0);
});

test('a backlogged batch inserts in bounded chunks so no single createMany can stall the loop', async () => {
  const { calls, controller } = makeController(RunStatus.RUNNING);

  const rows = 300;
  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: Array.from({ length: rows }, (_, i) => ({
      seq: i + 1,
      type: RunEventType.SYSTEM,
      ts: '2026-07-31T12:00:00.000Z',
      payload: { subtype: 'notice', text: `event ${i}` },
    })),
  });

  assert.equal(calls.createMany.length, 2, '300 rows split across two chunks');
  assert.equal(calls.createMany[0].data.length, 256);
  assert.equal(calls.createMany[1].data.length, 44);
  assert.equal(calls.createMany.every((c: any) => c.skipDuplicates === true), true);
});

const RUNNER_ID = '11111111-1111-4111-8111-111111111111';
const RUNNER_OWNER = '22222222-2222-4222-8222-222222222222';

/**
 * The reclaim door, taking its high-water mark out of the same table the write path filled — the
 * production line the resume rests on (`maxSeq` in RunnerApiController, and the same raw
 * `max("seq")` read in queue.service.ts for a fresh claim — never `aggregate`, which Prisma
 * compiles into an OFFSET subquery the planner cannot flatten).
 */
function makeReclaimController(runEventTable: RunEventRow[], sessionId: string) {
  const prisma = {
    // A runner that names no runtime makes the claim/reclaim ask which providers borrow one
    // (providerSlugsOn); none do here.
    modelProvider: { findMany: async () => [] },
    session: {
      findMany: async () => [
        {
          id: sessionId,
          ownerId: RUNNER_OWNER,
          status: RunStatus.AWAITING_INPUT,
          // Codex reclaims with the Orbit session id and starts a fresh thread, so this path does
          // not need a runtime id; anything but null is enough for a Job to be built at all.
          provider: 'codex',
          providerBuiltin: true,
          model: null,
          permissionMode: null,
          effort: null,
          title: 'idle session',
          runtimeSessionId: null,
          inboxLeaseOwner: '44444444-4444-4444-8444-444444444444',
          branch: null,
          mergeTarget: null,
          workspaceId: null,
          taskId: null,
          workspace: null,
          assignedRunner: {
            runtimeDefaultModels: { codex: 'gpt-runtime-default' },
            modelCatalog: { codex: [{ value: 'gpt-catalog', label: 'Catalog' }] },
          },
        },
      ],
    },
    user: { findUnique: async () => null },
    // The reclaim page's one grouped read: a row per session, keyed by its id.
    $queryRaw: async () => [{
      session_id: sessionId,
      max: runEventTable.reduce<number | null>((max, r) => (max === null || r.seq > max ? r.seq : max), null) ?? 0,
    }],
    $executeRaw: async () => 1,
  };
  return new RunnerApiController(
    prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
}

const at = (minute: number) => `2026-09-18T10:${String(minute).padStart(2, '0')}:00.000Z`;

/**
 * What ingress stores, and what it refuses to. The noise rows are the per-token `thinking_tokens`
 * pings — 97.8% of this table's rows on 2026-09-18, 98.3% of them from one provider — so this is
 * the write-side half of the retention change; the read paths still filter the same predicate
 * (notNoiseSql) for the rows already archived.
 */
test('ingress stores no system progress ping, and stores everything else whole', async () => {
  const table: RunEventRow[] = [];
  const { calls, controller } = makeController(RunStatus.RUNNING, 'runtime-1', {}, table);

  await controller.events({ id: 'runner-1' }, 'session-1', {
    events: [
      { seq: 1, type: RunEventType.USER, ts: at(0), turnId: 'turn-1', payload: { text: '把 run_event 的入口收一下' } },
      // `init` is one of the two system subtypes with a real consumer (runtimeInitSessionId).
      { seq: 2, type: RunEventType.SYSTEM, ts: at(1), payload: { subtype: 'init', sessionId: 'runtime-1' } },
      // The row this exists to stop storing: `{model, subtype, sessionId}` and nothing else.
      { seq: 3, type: RunEventType.SYSTEM, ts: at(2), payload: { model: null, subtype: 'thinking_tokens', sessionId: 'runtime-1' } },
      { seq: 4, type: RunEventType.ASSISTANT, ts: at(3), turnId: 'turn-1', payload: { text: '改好了' } },
      { seq: 5, type: RunEventType.SYSTEM, ts: at(4), payload: { subtype: 'status' } },
      { seq: 6, type: RunEventType.SYSTEM, ts: at(5), payload: {} },
      // Codex streams stderr as a subtype-less system event, and it is the only record of why a
      // runtime failed to come up. The shape rule is what keeps it — a subtype blocklist would not.
      { seq: 7, type: RunEventType.SYSTEM, ts: at(6), payload: { content: 'No conversation found with session ID abc' } },
    ],
  });

  assert.deepEqual(table.map((r) => r.seq), [1, 2, 4, 7], 'the pings never reach run_event');
  assert.deepEqual(
    calls.createMany[0].data.map((r: { seq: number }) => r.seq),
    [1, 2, 4, 7],
    'nor are they handed to the insert to be dropped there',
  );
  assert.deepEqual(table[3].payload, { content: 'No conversation found with session ID abc' });
  assert.deepEqual(table[0].payload, { text: '把 run_event 的入口收一下' }, 'a user echo is stored as the engine read it');
  assert.deepEqual(
    {
      sessionId: table[2].sessionId,
      seq: table[2].seq,
      type: table[2].type,
      turnId: table[2].turnId,
      createdAt: table[2].createdAt,
    },
    { sessionId: 'session-1', seq: 4, type: RunEventType.ASSISTANT, turnId: 'turn-1', createdAt: new Date(at(3)) },
    'a surviving row keeps every column it had',
  );
});

/**
 * The invariant the drop rests on, end to end through the code that hands a runner its counter.
 *
 * Dropping pings at ingress puts the stored high-water mark BELOW what the dead process had counted
 * to. That is safe because the slots it fell behind by were never stored: a runner resuming at
 * max+1 re-uses free ones. What would NOT be safe is a stored row at or above the resume point —
 * `createMany({ skipDuplicates: true })` swallows a colliding event in silence, so a real one would
 * simply go missing. Both sites that rebuild the counter read `max(run_event.seq)`
 * (queue.service.ts for a claim, RunnerApiController.reclaim below), so the store here is the only
 * thing between them.
 */
test('a ping dropped at the tail of a batch is a free slot when a runner resumes', async () => {
  const table: RunEventRow[] = [];
  const { controller } = makeController(RunStatus.RUNNING, 'runtime-1', {}, table);

  // One incarnation of a runner, counting 1..10. The last two are the per-token pings it ends on.
  await controller.events({ id: RUNNER_ID }, 'session-1', {
    events: [
      ...Array.from({ length: 8 }, (_, i) => ({
        seq: i + 1,
        type: RunEventType.ASSISTANT,
        ts: at(i),
        turnId: 'turn-1',
        payload: { text: `chunk ${i + 1}` },
      })),
      { seq: 9, type: RunEventType.SYSTEM, ts: at(9), payload: { model: null, subtype: 'thinking_tokens', sessionId: 'runtime-1' } },
      { seq: 10, type: RunEventType.SYSTEM, ts: at(10), payload: { model: null, subtype: 'thinking_tokens', sessionId: 'runtime-1' } },
    ],
  });
  // It dies, the runner comes back and reclaims. The resume point is the STORED max — 8, two
  // behind the 10 that process had counted to, and that gap is the whole point: assert it before
  // anything else, so this spec fails on the invariant itself rather than on a symptom of it.
  const reclaimed = await makeReclaimController(table, 'session-1').reclaim({
    id: RUNNER_ID,
    ownerId: RUNNER_OWNER,
  });
  const resumePoint = reclaimed.sessions[0]!.maxSeq + 1;

  assert.equal(resumePoint, 9);
  assert.equal(
    table.some((r) => r.seq >= resumePoint),
    false,
    'nothing stored at or above the resume point, so skipDuplicates has nothing to swallow',
  );
  assert.deepEqual(table.map((r) => r.seq), [1, 2, 3, 4, 5, 6, 7, 8], 'the two pings are what it fell behind by');

  // The new process starts its counter there (runner-go: `seq := job.MaxSeq + 1`) and so re-uses
  // 9 — the slot its predecessor burned on a ping. It is free, so the real event lands intact.
  await controller.events({ id: RUNNER_ID }, 'session-1', {
    events: [
      {
        seq: resumePoint,
        type: RunEventType.ASSISTANT,
        ts: at(20),
        turnId: 'turn-2',
        payload: { text: 'the reply after the restart' },
      },
    ],
  });

  assert.deepEqual(table.map((r) => r.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(table[8].payload, { text: 'the reply after the restart' }, 'stored, not skipped as a duplicate');
});

/**
 * An event at a seq the session already holds another event at (run-event-seq-conflicts.ts, task 34mumXbJjOvZUwNmDNzmY).
 * HTTPS still takes the batch whole and answers it as before, and skipDuplicates still keeps the row that was there: the
 * difference is that the event it skipped is no longer lost in silence. It is logged as an error and counted, while the
 * same event sent again (an answer that was lost) is neither.
 */
test('an event at a seq that holds another is logged and counted; the same event sent again is not', async (t) => {
  resetRunEventSeqConflictMetrics();
  const errors: string[] = [];
  t.mock.method(Logger.prototype, 'error', (message: unknown) => {
    errors.push(String(message));
  });
  const table: RunEventRow[] = [];
  const { controller } = makeController(RunStatus.RUNNING, 'runtime-1', {}, table);
  const tick = (seq: number, k: number, minute: number) => ({
    seq,
    type: RunEventType.ASSISTANT,
    ts: at(minute),
    turnId: '22222222-2222-4222-8222-222222222222',
    payload: { text: `tick ${k}` },
  });

  await controller.events({ id: RUNNER_ID }, 'session-1', { events: [tick(1, 1, 0), tick(2, 2, 1)] });
  // Sent again with one more after it: its answer was lost. Nothing is a conflict.
  assert.deepEqual(await controller.events({ id: RUNNER_ID }, 'session-1', { events: [tick(2, 2, 1), tick(3, 3, 2)] }), { ok: true });
  assert.deepEqual(runEventSeqConflictsSnapshot(), { https: 0, link: 0 });
  assert.deepEqual(errors, []);

  // A process that numbered from the server's last seq over events another one still held (the 2026-10-27 rollback
  // drill): its system event and the tick that wanted seq 3 are different events.
  const answer = await controller.events({ id: RUNNER_ID }, 'session-1', {
    events: [
      { seq: 3, type: RunEventType.SYSTEM, ts: at(30), payload: { content: 'the engine started again' } },
      tick(4, 4, 31),
    ],
  });
  assert.deepEqual(answer, { ok: true }, 'answered as HTTPS always has');
  assert.deepEqual(table.map((r) => [r.seq, r.type]), [[1, 'assistant'], [2, 'assistant'], [3, 'assistant'], [4, 'assistant']],
    'the row at seq 3 is the one that was there');
  assert.deepEqual(runEventSeqConflictsSnapshot(), { https: 1, link: 0 });
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /^session session-1: 1 event\(s\) sent over HTTPS are not stored, because the session already holds another event at their seq; /);
  assert.match(errors[0], /seq 3: system \(no turn, 2026-09-18T10:30:00\.000Z\) where it holds assistant \(turn 22222222-2222-4222-8222-222222222222, 2026-09-18T10:02:00\.000Z\)/);
  assert.match(errors[0], /\(1 such event\(s\) over HTTPS since this server started\)$/);
  assert.match(renderRunEventSeqConflictMetrics(), /^orbit_run_event_seq_conflicts_total\{door="https"\} 1$/m);
  assert.match(renderRunEventSeqConflictMetrics(), /^orbit_run_event_seq_conflicts_total\{door="link"\} 0$/m);
});
