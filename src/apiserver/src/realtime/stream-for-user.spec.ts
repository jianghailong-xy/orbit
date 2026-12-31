import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  ControlEvent,
  RunEventType,
  RunStatus,
  SessionEndReason,
  SessionLifecycleState,
} from '@orbit/shared';
import { viewerOf } from '../auth/work-visibility';
import { EventsController } from '../events/events.controller';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from './realtime.service';
import { noSessionRequests, renderRawQuery } from '../test-support/prisma-transaction-double';
import { isSessionPhaseFactsQuery, sessionPhaseFactsAnswer } from '../test-support/session-phase-facts';

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Row = {
  id: string;
  taskId: string | null;
  ownerId: string;
  workspaceId: string | null;
  title: string | null;
  status: string;
  turnState: string | null;
  endReason?: string | null;
  completedAt?: Date | null;
  archivedAt?: Date | null;
  deletedAt?: Date | null;
  cancelRequestedAt: Date | null;
  startedAt: Date | null;
  finishedAt?: Date | null;
  lastTurnOutcome?: string | null;
  numTurns: number;
  error?: string | null;
  queuedReason?: string | null;
  runtimeSessionId: string | null;
  assignedRunnerId: string | null;
  assignedRunner: {
    id: string;
    status: string;
    lastHeartbeatAt: Date | null;
  } | null;
  lastTurnAt: Date | null;
  /** The list's order key (session.listed_at, migration 1490), and the creation it is read as where it is NULL. */
  listedAt: Date | null;
  createdAt: Date;
  workspace: { id: string; name: string | null; model: string | null; effort: string | null } | null;
  coordinatorForProject?: { id: string; title: string } | null;
  folderId?: string | null;
  /** Read by the approval count: whose cards are still being asked depends on whether the
   *  conversation is generating, and — when it is not — on which of these processes are up. */
  engineTurnActive?: boolean | null;
  runningBgShells?: string[];
  /** The SOURCE snapshot (migration 0231): which baseline this run was to start from, and, on a
   *  session a runner refused, the §10.1 code and the diagnosis the "never started" card reads. */
  sourceState?: string | null;
  sourceRefusalCode?: string | null;
  sourceRefusalDetail?: unknown;
  /** The row's two reply previews and its rolling recap (0418), which the summary carries so a
   *  list folding it in keeps previewing the turn that just finished. */
  lastAssistantText?: string | null;
  lastUserText?: string | null;
  recapText?: string | null;
  recapAt?: Date | null;
};

// Fake just the Prisma surface streamForUser touches: session.findUnique (owner + summary,
// answering each with the columns its `select` names), approval.count, project.findMany (no
// project is coordinated from these conversations) and
// taskOwnerConfirmationRequest.findMany (no OWNER_CONFIRMED run is waiting on its owner in them),
// so the owner-decision half of the count is zero, and the $executeRawUnsafe that publish() fires
// for the cross-replica NOTIFY.
//
// HONOURING `select` IS THE POINT OF THE SECOND HALF. A summary built from a row a mock hands over
// whole proves only that the mapper copies keys; whether the QUERY asks for the column is exactly
// the half that goes wrong silently (a mapped `undefined` is not a missing field a client can tell
// from a null). So the double answers with the selected keys and nothing else — the summary's own
// select has to name a column for the value to reach the assertion at all.
function fakePrisma(
  rows: Record<string, Row>,
  pendingApprovals: number | ((where: Record<string, never>) => number) = 0,
): PrismaService {
  return {
    $executeRawUnsafe: async () => 0,
    $queryRaw: async (query: { values: unknown[] }) => {
      // phase, released, lastTurnOutcome, waitingOn (sessions/session-phase.ts), from these rows.
      if (isSessionPhaseFactsQuery(query)) return sessionPhaseFactsAnswer(query, rows);
      const { values } = query;
      const row = rows[values[0] as string];
      const text = renderRawQuery([query]).text;
      if (text.includes('s.id::text AS id,') && text.includes('AS reason')) {
        const queued = Object.values(rows).find((candidate) => values.includes(candidate.id));
        return [{ id: queued?.id, reason: queued?.queuedReason ?? null }];
      }
      return [{ projectMembership: row?.coordinatorForProject ? {
        projectId: row.coordinatorForProject.id,
        projectTitle: row.coordinatorForProject.title,
        projectStatus: 'OPEN',
        role: 'COORDINATOR',
      } : null }];
    },
    session: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, unknown> }) => {
        const row = rows[where.id];
        if (!row) return null;
        // `runningBgShells` is NOT NULL DEFAULT '{}' (schema.prisma), so a fixture that does not
        // spell it answers with the empty set — as the row would if it had been inserted without it.
        const full: Record<string, unknown> = { ...row, runningBgShells: row.runningBgShells ?? [] };
        if (!select) return full;
        return Object.fromEntries(Object.keys(select).map((column) => [column, full[column]]));
      },
      // Which of these conversations are runs of a task, for the evidence cards of dispatched tasks
      // a run can hold (`tasks/pending-evidence-judgments.ts#countDispatchedEvidenceJudgments`):
      // asked of the table, and answered with none, as the task reads beside it are.
      findMany: async () => [],
    },
    // A number stands in for "the table answers this much"; a function is the table itself, for the
    // one case where the count is a predicate over WHICH rows answer (`backgroundJobId ∈ …`).
    approval: {
      findMany: async () => [],
      count: async ({ where }: { where: Record<string, never> }) =>
        typeof pendingApprovals === 'function' ? pendingApprovals(where) : pendingApprovals,
    },
    // `pendingApprovals` on the wire is blocked tool calls PLUS the owner decisions the
    // conversation is the surface for (`projects/owner-decision-signal.ts`). These fixtures
    // coordinate no project, so the second half contributes nothing and the numbers below are
    // still statements about the first.
    project: { findMany: async () => [] },
    taskOwnerConfirmationRequest: { findMany: async () => [] },
    // …the evidence of tasks these conversations dispatched outside any project
    // (`tasks/evidence-review.ts`), which none of them has…
    task: { findMany: async () => [] },
    // …and the four owner items a project can be waiting on its owner for (§7.6 V13),
    // which these fixtures have none of either.
    sessionRequest: noSessionRequests(),
    // The open owner requests and waiting task moves the same row counts (none here).
    // …and no coordinator handoff (projects/coordinator-handoff.ts).
    coordinatorHandoff: { findFirst: async () => null },
    ownerRequest: { findMany: async () => [], groupBy: async () => [] },
    // A move out of a project waiting on the owner (57a2943fa4's crossing signal): none here.
    projectHandoffApproval: { findMany: async () => [] },
    scheduleChangeRequest: { findMany: async () => [] },
    projectOpenItem: { findMany: async () => [] },
    // No sandbox waiting for room (managed-runners/sandbox-queue.ts#sandboxQueuedSessions).
    managedSandbox: { findMany: async () => [] },
  } as unknown as PrismaService;
}

const rowA: Row = {
  id: 'sessA',
  taskId: 'taskA',
  ownerId: 'userA',
  workspaceId: 'workspaceA',
  title: 'Fix bug',
  status: RunStatus.RUNNING,
  turnState: 'IN_FLIGHT',
  cancelRequestedAt: null,
  startedAt: new Date('2026-06-26T00:00:00.000Z'),
  numTurns: 1,
  runtimeSessionId: 'runtime-1',
  assignedRunnerId: 'runnerA',
  assignedRunner: {
    id: 'runnerA',
    status: 'ONLINE',
    lastHeartbeatAt: new Date(),
  },
  lastTurnAt: new Date('2026-06-26T00:00:00.000Z'),
  // Behind lastTurnAt, as on a session whose latest activity was not its owner's: the summary carries this one.
  listedAt: new Date('2026-06-25T23:00:00.000Z'),
  createdAt: new Date('2026-06-25T22:00:00.000Z'),
  workspace: { id: 'workspaceA', name: 'builder', model: 'opus', effort: 'high' },
  coordinatorForProject: { id: 'projectA', title: 'Fix the project' },
  // The SOURCE columns, as migration 0231 leaves them on every session that resolves no baseline:
  // NOT NULL DEFAULT 'UNBOUND', both refusal keys null.
  sourceState: 'UNBOUND',
  sourceRefusalCode: null,
  sourceRefusalDetail: null,
};

// Do NOT call onModuleInit — that would open a real pg LISTEN connection. The constructor only
// sets up the in-memory hub, which is all these tests exercise.
function svcWith(
  rows: Record<string, Row>,
  pending: number | ((where: Record<string, never>) => number) = 0,
): RealtimeService {
  // These tests exercise streamForUser only; a no-op push stub satisfies the new constructor dep.
  const push = { scheduleBadgeSync: () => undefined } as unknown as PushService;
  return new RealtimeService(fakePrisma(rows, pending), push);
}

test('a STATUS event reaches the owner as session.updated with a full summary', async () => {
  const svc = svcWith({ sessA: rowA }, 3);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publish('sessA', {
    seq: 1,
    type: RunEventType.STATUS,
    ts: '2026-06-26T00:00:00.000Z',
    payload: { status: RunStatus.RUNNING },
  });
  await delay(30);
  sub.unsubscribe();

  assert.equal(got.length, 1);
  const ev = got[0];
  assert.equal(ev.type, 'session.updated');
  assert.equal(ev.sessionId, 'sessA');
  assert.equal(ev.agentId, 'workspaceA');
  const data = ev.data as Record<string, unknown>;
  assert.equal(data.id, 'sessA');
  assert.equal(data.taskId, 'taskA');
  assert.equal(data.title, 'Fix bug');
  assert.equal(data.status, 'RUNNING');
  assert.equal(data.runStatus, 'RUNNING');
  assert.equal(data.sessionState, 'RUNNING');
  assert.equal(data.runState, 'RUNNING');
  assert.equal(data.lifecycleState, 'OPEN');
  assert.equal(data.filingState, 'OPEN');
  assert.deepEqual(data.capabilities, {
    canSend: true,
    canResume: false,
    resumeBlockedReason: 'NOT_TERMINAL',
    canComplete: true,
    canArchive: true,
    canRestore: false,
  });
  assert.equal(data.pendingApprovals, 3);
  assert.equal(data.lastTurnAt, '2026-06-26T00:00:00.000Z');
  assert.equal(data.listedAt, '2026-06-25T23:00:00.000Z');
  assert.deepEqual(data.agent, {
    id: 'workspaceA',
    name: 'builder',
    model: 'opus',
    effort: 'high',
  });
  assert.equal(data.projectId, 'projectA');
  assert.equal(data.projectTitle, 'Fix the project');
  assert.deepEqual(data.projectMembership, {
    projectId: 'projectA',
    projectTitle: 'Fix the project',
    projectStatus: 'OPEN',
    role: 'COORDINATOR',
  });
});

test('the reply previews and the rolling recap ride in the summary, clipped as the list clips them', async () => {
  // The two halves a list folding this summary in cannot do without: `lastAssistantText` /
  // `lastUserText` are what its rows preview, and the recap is what it prefers to them. The
  // double honours `select` (see fakePrisma), so a value reaching these assertions proves the
  // summary's own query asked for the column — one it never asked for would arrive as null.
  const long = 'a'.repeat(199) + '😀' + 'b'.repeat(50);
  const recapped: Row = {
    ...rowA,
    lastAssistantText: long,
    lastUserText: 'fix the drawer shadow',
    recapText: 'Refactored the drawer shadow; specs pass; next: merge.',
    recapAt: new Date('2026-06-26T00:01:00.000Z'),
  };
  const svc = svcWith({ sessA: recapped }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionUpdated('sessA');
  await delay(30);
  sub.unsubscribe();

  const data = got[0]!.data as Record<string, unknown>;
  assert.equal(data.recapText, 'Refactored the drawer shadow; specs pass; next: merge.');
  assert.equal(data.recapAt, '2026-06-26T00:01:00.000Z');
  assert.equal(data.lastUserText, 'fix the drawer shadow');
  // Clipped to the list's own 200 (`SessionsService.PREVIEW_LEN`, `left(col, 200)`), counted in
  // code points as `left()` counts them: the emoji sits exactly on the cap and survives whole.
  assert.equal(data.lastAssistantText, 'a'.repeat(199) + '😀');
});

test('a session with no recap and no previews still answers them as nulls, not as absent keys', async () => {
  // Null as a value is the convention every other clearing key in this summary follows: a client
  // folding it into a row has to be able to clear what it holds, and an absent key means "unchanged"
  // (an older control plane). A mapper that passed `undefined` through would be neither.
  const svc = svcWith({ sessA: rowA }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionUpdated('sessA');
  await delay(30);
  sub.unsubscribe();

  const data = got[0]!.data as Record<string, unknown>;
  for (const key of ['recapText', 'recapAt', 'lastAssistantText', 'lastUserText'] as const) {
    assert.equal(Object.hasOwn(data, key), true, `${key} is on the summary`);
    assert.equal(data[key], null, `${key} is null`);
  }
});

test('session.updated carries error and numTurns, and an explicit null clears a failure on restart', async () => {
  const rows = {
    sessA: {
      ...rowA,
      status: RunStatus.FAILED,
      turnState: null,
      finishedAt: new Date('2026-06-26T00:01:00.000Z'),
      lastTurnOutcome: 'FAILED',
      error: 'runner offline',
      numTurns: 0,
    } as Row,
  };
  const svc = svcWith(rows);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((event) => got.push(event));

  svc.publishSessionUpdated('sessA');
  await delay(30);
  assert.equal(got[0].data.error, 'runner offline');
  assert.equal(got[0].data.numTurns, 0);
  assert.equal(got[0].data.queuedReason, null);

  rows.sessA = {
    ...rows.sessA,
    status: RunStatus.RUNNING,
    turnState: 'IN_FLIGHT',
    finishedAt: null,
    lastTurnOutcome: null,
    error: null,
    numTurns: 1,
  };
  svc.publishSessionUpdated('sessA');
  await delay(30);
  sub.unsubscribe();

  assert.equal(got.length, 2);
  assert.equal(Object.hasOwn(got[1].data, 'error'), true);
  assert.equal(got[1].data.error, null);
  assert.equal(got[1].data.numTurns, 1);
});

test('session.updated reads the current queued gate and clears it with null', async () => {
  const rows = {
    sessA: {
      ...rowA,
      status: RunStatus.PENDING,
      turnState: 'QUEUED',
      startedAt: null,
      numTurns: 0,
      queuedReason: 'disk_below_floor',
    } as Row,
  };
  const svc = svcWith(rows);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((event) => got.push(event));

  svc.publishSessionUpdated('sessA');
  await delay(30);
  assert.equal(got[0].data.queuedReason, 'disk_below_floor');

  rows.sessA = { ...rows.sessA, queuedReason: null };
  svc.publishSessionUpdated('sessA');
  await delay(30);
  assert.equal(got[1].data.queuedReason, null);

  rows.sessA = { ...rows.sessA, status: RunStatus.RUNNING, turnState: 'IN_FLIGHT', queuedReason: 'disk_below_floor' };
  svc.publishSessionUpdated('sessA');
  await delay(30);
  sub.unsubscribe();
  assert.equal(got.length, 3);
  assert.equal(got[2].data.queuedReason, null, 'a gate cannot outlive PENDING on the client');
});

test('a parked conversation counts the cards a live runner-hosted job is still reading', async () => {
  // The row this count was blind to: AWAITING_INPUT with the engine gone, a runner-hosted job still
  // up, and one card that job is polling for. The table holds two PENDING cards — the live job's and
  // one whose job has already gone — so an answer of 0 (the old "not generating, so nothing") and an
  // answer of 2 (every pending row) both fail here, and only the rule passes.
  const parked: Row = {
    ...rowA,
    id: 'sessParked',
    ownerId: 'userB',
    status: RunStatus.AWAITING_INPUT,
    turnState: null,
    engineTurnActive: false,
    runningBgShells: ['bgj_up'],
  };
  const cards = [{ backgroundJobId: 'bgj_up' }, { backgroundJobId: 'bgj_gone' }];
  const whereSeen: Array<{ in: string[] }> = [];
  const svc = svcWith({ sessParked: parked }, (where) => {
    const live = where.backgroundJobId as unknown as { in: string[] };
    whereSeen.push(live);
    return cards.filter((c) => live.in.includes(c.backgroundJobId)).length;
  });
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userB').subscribe((e) => got.push(e));
  svc.publish('sessParked', {
    seq: 1,
    type: RunEventType.STATUS,
    ts: '2026-06-26T00:05:00.000Z',
    payload: { status: RunStatus.AWAITING_INPUT },
  });
  await delay(30);
  sub.unsubscribe();

  assert.equal(got.length, 1);
  const data = got[0]!.data as Record<string, unknown>;
  assert.equal(data.status, 'AWAITING_INPUT');
  assert.equal(data.pendingApprovals, 1,
    'a card a live runner-hosted job is reading is not counted on the parked conversation');
  // And the question really was asked of the table as the job-membership rule: the live shell set,
  // on a PENDING card. A count over the whole table would have answered 2 without this.
  assert.deepEqual(whereSeen, [{ in: ['bgj_up'] }]);

  // The paired control: the same conversation with the job gone is not read at all. Nothing can be
  // waiting on a process that is not there, which is the same skip the generating check made.
  let reads = 0;
  const quiet = svcWith({ sessParked: { ...parked, runningBgShells: [] } }, () => {
    reads += 1;
    return 2;
  });
  const quietGot: ControlEvent[] = [];
  const quietSub = quiet.streamForUser('userB').subscribe((e) => quietGot.push(e));
  quiet.publish('sessParked', {
    seq: 1,
    type: RunEventType.STATUS,
    ts: '2026-06-26T00:05:00.000Z',
    payload: { status: RunStatus.AWAITING_INPUT },
  });
  await delay(30);
  quietSub.unsubscribe();
  assert.equal((quietGot[0]!.data as Record<string, unknown>).pendingApprovals, 0);
  assert.equal(reads, 0, 'the approval table was read for a conversation with no live job');
});

test("another user's stream never sees the event", async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publish('sessA', {
    seq: 1,
    type: RunEventType.STATUS,
    ts: 't',
    payload: { status: RunStatus.RUNNING },
  });
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.equal(mine.length, 1);
  assert.equal(theirs.length, 0);
});

test('an APPROVAL_REQUEST maps to approval.requested with the live pending count', async () => {
  const svc = svcWith({ sessA: rowA }, 2);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publish('sessA', {
    seq: 0,
    type: RunEventType.APPROVAL_REQUEST,
    ts: 't',
    payload: { id: 'ap1', toolName: 'Bash' },
  });
  await delay(30);
  sub.unsubscribe();

  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'approval.requested');
  // The kind rides with the count because clients overwrite the row with both: a blocked tool call
  // is counted here, so this row says "approval", not "Waiting for your confirmation".
  assert.deepEqual(got[0].data, { approvalId: 'ap1', pendingApprovals: 2, waitingKind: null, questionWithCoordinator: null });
});

test('transcript events (text deltas) are dropped, not forwarded', async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publish('sessA', {
    seq: 2,
    type: RunEventType.TEXT_DELTA,
    ts: 't',
    payload: { delta: 'hello' },
  });
  await delay(20);
  sub.unsubscribe();

  assert.equal(got.length, 0);
});

test('publishSessionCreated surfaces as session.created with the full summary', async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionCreated('sessA');
  await delay(30);
  sub.unsubscribe();

  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'session.created');
  assert.equal((got[0].data as Record<string, unknown>).id, 'sessA');
  assert.equal((got[0].data as Record<string, unknown>).taskId, 'taskA');
  assert.equal((got[0].data as Record<string, unknown>).title, 'Fix bug');
});

test('publishSessionLifecycleChanged preserves run outcome and exposes Completed canonically', async () => {
  // The row as the end left it, released: the event's four new fields are read from it (sessions/session-phase.ts).
  const ended = { ...rowA, status: RunStatus.CANCELLED, turnState: null, finishedAt: new Date('2026-06-27T00:00:00.000Z') };
  const svc = svcWith({ sessA: ended }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionLifecycleChanged(
    'sessA',
    RunStatus.CANCELLED,
    SessionEndReason.COMPLETED,
    SessionLifecycleState.COMPLETED,
  );
  await delay(30);
  sub.unsubscribe();

  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'session.ended');
  assert.deepEqual(got[0].data, {
    status: 'CANCELLED',
    runStatus: 'CANCELLED',
    sessionState: 'COMPLETED',
    runState: 'ENDED',
    lifecycleState: 'COMPLETED',
    filingState: 'ARCHIVED',
    endReason: 'completed',
    phase: 'IDLE',
    released: true,
    lastTurnOutcome: null,
    waitingOn: null,
    holdReason: null,
    workFinished: false,
    // No failure on the row (sessionFailureReason).
    failureReason: null,
  });
});

test('completing an already-ended session preserves its actual runState', async () => {
  // The row as the end left it, released: the event's four new fields are read from it (sessions/session-phase.ts).
  const ended = { ...rowA, status: RunStatus.CANCELLED, turnState: null, finishedAt: new Date('2026-06-27T00:00:00.000Z') };
  const svc = svcWith({ sessA: ended }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionLifecycleChanged(
    'sessA',
    RunStatus.CANCELLED,
    SessionEndReason.ENDED,
    SessionLifecycleState.COMPLETED,
  );
  await delay(30);
  sub.unsubscribe();

  assert.deepEqual(got[0].data, {
    status: 'CANCELLED',
    runStatus: 'CANCELLED',
    sessionState: 'COMPLETED',
    runState: 'ENDED',
    lifecycleState: 'COMPLETED',
    filingState: 'ARCHIVED',
    endReason: 'ended',
    phase: 'IDLE',
    released: true,
    lastTurnOutcome: null,
    waitingOn: null,
    holdReason: null,
    workFinished: false,
    // No failure on the row (sessionFailureReason).
    failureReason: null,
  });
});

test('a Completed successful summary keeps SUCCEEDED execution state', async () => {
  const completed = {
    ...rowA,
    status: RunStatus.SUCCEEDED,
    endReason: SessionEndReason.TASK_DONE,
    finishedAt: new Date('2026-06-27T00:00:00.000Z'),
    completedAt: new Date('2026-06-27T00:00:00.000Z'),
    archivedAt: null,
    deletedAt: null,
  };
  const svc = svcWith({ sessA: completed }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionUpdated('sessA');
  await delay(30);
  sub.unsubscribe();

  const data = got[0].data as Record<string, unknown>;
  assert.equal(data.sessionState, 'COMPLETED');
  assert.equal(data.runState, 'SUCCEEDED');
  assert.equal(data.lifecycleState, 'COMPLETED');
  assert.equal(data.filingState, 'ARCHIVED');
  assert.deepEqual(data.capabilities, {
    canSend: true,
    canResume: true,
    resumeBlockedReason: null,
    canComplete: false,
    canArchive: false,
    canRestore: true,
  });
});

test('publishTaskChanged surfaces as task.changed with the taskId, scoped to the session owner', async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publishTaskChanged('sessA', 'task123');
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.equal(mine.length, 1);
  assert.equal(mine[0].type, 'task.changed');
  assert.equal(mine[0].sessionId, 'sessA');
  assert.deepEqual(mine[0].data, {
    taskId: 'task123',
    taskIds: [],
    resync: true,
  });
  // Routed by the creating session's owner — another user never sees it.
  assert.equal(theirs.length, 0);
});

test('publishWorkspaceChanged surfaces task-affecting workspace updates explicitly', async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publishWorkspaceChanged('sessA', 'workspaceNew', true);
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.equal(mine.length, 1);
  assert.equal(mine[0].type, 'agent.changed');
  assert.equal(mine[0].sessionId, 'sessA');
  // `data.agentId` is the CREATED workspace; the envelope's stays the calling session's workspace.
  assert.deepEqual(mine[0].data, {
    agentId: 'workspaceNew',
    affectsTaskRows: true,
  });
  assert.equal(mine[0].agentId, 'workspaceA');
  assert.equal(theirs.length, 0);
});

test('publishWorkspaceChanged preserves a false task-row effect flag', async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const mine: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((event) => mine.push(event));

  svc.publishWorkspaceChanged('sessA', 'workspaceNew', false);
  await delay(30);
  sub.unsubscribe();

  assert.deepEqual(mine[0].data, {
    agentId: 'workspaceNew',
    affectsTaskRows: false,
  });
});

// A heartbeat has no session: a workspace's checkout health moving rides the owner key, and says so, so a client reads
// its workspace list again (the Main checkout bar) and nothing else.
test('publishWorkspaceRepoHealthChanged reaches only that owner as agent.changed, marked as repo health', async () => {
  const svc = svcWith({}, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publishWorkspaceRepoHealthChanged('userA', 'workspace-1');
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.equal(mine.length, 1);
  assert.equal(mine[0].type, 'agent.changed');
  assert.deepEqual(mine[0].data, { agentId: 'workspace-1', affectsTaskRows: false, repoHealth: true });
  assert.equal(mine[0].sessionId, '');
  assert.equal(theirs.length, 0);
});

test('publishForUser reaches only that owner, with no session scope', async () => {
  // No session rows at all: a user-scoped event must route without touching the session table.
  const svc = svcWith({}, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publishForUser('userA', RunEventType.TAG_CHANGED, 'tag1');
  svc.publishForUser('userA', RunEventType.TASK_LIST_CHANGED, 'list1');
  svc.publishForUser('userA', RunEventType.TASK_CHANGED, 'task1');
  svc.publishForUser('userA', RunEventType.PROJECT_CRITERIA_DECISIONS_CHANGED, 'project1');
  // Session events need session-derived payloads and may not ride the owner-key shortcut.
  svc.publishForUser('userA', RunEventType.STATUS, 'not-a-session');
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.deepEqual(
    mine.map((e) => e.type),
    ['tag.changed', 'task.list.changed', 'task.changed', 'project.criteria_decisions.changed'],
  );
  assert.deepEqual(mine[3].data, { id: 'project1' });
  // The library belongs to the owner, not a session — the envelope says so.
  assert.equal(mine[0].sessionId, '');
  assert.equal(mine[0].agentId, null);
  assert.deepEqual(mine[0].data, { id: 'tag1' });
  assert.deepEqual(mine[2].data, {
    taskId: 'task1',
    taskIds: [],
    resync: true,
  });
  assert.equal(theirs.length, 0);
});

/**
 * A watch belongs to its owner, not to any one session — a NOTIFY_USER watch observes from no
 * session at all — so `watch.changed` rides the owner key like the libraries do, and reaches that
 * owner's stream and nobody else's. This is the event that carries a delivery, a deadline, a dead
 * letter or an agent's create/release to the clients: none of those writes a task or session row,
 * so before it the web watch list only found them on its 60s poll (docs/watch-contract.md §8.1).
 */
test('watch.changed reaches its owner\'s stream, carrying the watch id and nothing else', async () => {
  const svc = svcWith({}, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publishWatchChanged('userA', 'watch-1');
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.equal(mine.length, 1);
  assert.equal(mine[0].type, 'watch.changed');
  // The whole payload, asserted as a whole: no state, no targets, no snapshot, no Match reason
  // (contract `deliveryGuards.redaction`). A client re-reads GET /watches, which redacts.
  assert.deepEqual(mine[0].data, { id: 'watch-1' });
  // The owner's, not a session's: the envelope names none, and nothing looked one up.
  assert.equal(mine[0].sessionId, '');
  assert.equal(mine[0].agentId, null);
  assert.equal(theirs.length, 0);
});

/**
 * A wiki space belongs to the account, not to any one session: the agent that proposed into it is
 * one writer among many, and the owner's own writes in Review come from no session at all. So
 * `wiki.changed` rides the owner key like the libraries do, and reaches that owner's stream and
 * nobody else's — the nudge that carries a recorded changeset or a decided one to the owner's other
 * devices (contract `realtime`).
 */
test('wiki.changed reaches its owner\'s stream, carrying the space id and nothing else', async () => {
  const svc = svcWith({}, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publishWikiChanged('userA', 'space-1');
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.equal(mine.length, 1);
  assert.equal(mine[0].type, 'wiki.changed');
  // The whole payload, asserted as a whole: no entry, title, status, op or count (contract
  // `realtime.redaction`). A client re-reads the wiki reads, and those decide what it may see.
  assert.deepEqual(mine[0].data, { id: 'space-1' });
  // The owner's, not a session's: the envelope names none, and nothing looked one up.
  assert.equal(mine[0].sessionId, '');
  assert.equal(mine[0].agentId, null);
  assert.equal(theirs.length, 0);
});

/**
 * A session folder belongs to one of the owner's workspaces, not to any session filed in it, so
 * creating, renaming or deleting one rides the owner key like the tag library does.
 */
test('folder.changed reaches its owner\'s stream, carrying the folder id and nothing else', async () => {
  const svc = svcWith({}, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publishForUser('userA', RunEventType.FOLDER_CHANGED, 'folder-1');
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.equal(mine.length, 1);
  assert.equal(mine[0].type, 'folder.changed');
  assert.deepEqual(mine[0].data, { id: 'folder-1' });
  assert.equal(mine[0].sessionId, '');
  assert.equal(mine[0].agentId, null);
  assert.equal(theirs.length, 0);
});

/**
 * Moving a session between folders publishes `session.updated`, and the summary is how the owner's
 * other clients learn where it went — so it carries `folderId` every time, null included: a session
 * moved out of its folder has to be able to clear the folder a client's row still names.
 */
test('session.updated carries the session\'s folderId, and null as a value', async () => {
  const svc = svcWith({
    sessA: { ...rowA, folderId: 'folderA' },
    sessB: { ...rowA, id: 'sessB', folderId: null },
  });
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionUpdated('sessA');
  svc.publishSessionUpdated('sessB');
  await delay(30);
  sub.unsubscribe();

  const byId = new Map(got.map((e) => [e.sessionId, e.data as Record<string, unknown>]));
  assert.equal(byId.get('sessA')?.folderId, 'folderA');
  assert.ok(byId.has('sessB'));
  assert.ok('folderId' in byId.get('sessB')!, 'null is sent, not omitted');
  assert.equal(byId.get('sessB')!.folderId, null);
});

/**
 * A RUN THE RUNNER REFUSED IS NOT A RUN THAT IS STILL COMING.
 *
 * A session whose SOURCE was refused sits REFUSED with no engine ever spawned — on 2026-09-23 one
 * kept a session idle for 5.5 hours with every row saying nothing was wrong. The clients draw that
 * as a card instead of a spinner, and the realtime summary is how a row already on screen learns
 * it: a run that never started produces no transcript event, so without these three keys the only
 * thing that ever reaches the owner's other devices is a status the row cannot interpret.
 *
 * Both halves are asserted, because only the first is about this mapper: the summary must CARRY the
 * three keys (the fake answers with the columns the query selects, so a missing `select` fails
 * here rather than shipping an `undefined`), and the values must be the session's own. The second
 * session is the control the cardinality of this whole feature turns on — every Legacy session
 * resolves no SOURCE, and `UNBOUND` with nulls is what a row holding a refusal is cleared by.
 */
test('a refused SOURCE reaches the owner\'s stream in the summary, UNBOUND and nulls included', async () => {
  const refused: Row = {
    ...rowA,
    id: 'sessRefused',
    status: RunStatus.FAILED,
    sourceState: 'REFUSED',
    sourceRefusalCode: 'BASE_REF_NOT_FOUND',
    sourceRefusalDetail: {
      ref: 'refs/heads/project/atlas',
      refAuthority: 'REMOTE',
      remoteName: 'origin',
      stderr: "fatal: couldn't find remote ref refs/heads/project/atlas",
      fixAction: 'FIX_REF',
    },
  };
  const ordinary: Row = { ...rowA, id: 'sessOrdinary' };
  const svc = svcWith({ sessRefused: refused, sessOrdinary: ordinary }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionUpdated('sessRefused');
  svc.publishSessionUpdated('sessOrdinary');
  await delay(30);
  sub.unsubscribe();

  const byId = new Map(got.map((e) => [e.sessionId, e.data as Record<string, unknown>]));
  assert.equal(byId.get('sessRefused')?.sourceState, 'REFUSED');
  assert.equal(byId.get('sessRefused')?.sourceRefusalCode, 'BASE_REF_NOT_FOUND');
  // The diagnosis travels whole, and `fixAction` with it: §10.1 pairs the code with the one
  // executable next step, and a client that derived the pairing itself would be a second copy of
  // that table. `ref` and `stderr` are what the card names and quotes.
  assert.deepEqual(byId.get('sessRefused')?.sourceRefusalDetail, refused.sourceRefusalDetail);

  // The control: a session that resolves no baseline says so, with both refusal keys present and
  // null — "nothing was ever refused here" is a value, not an absent key a client has to guess at.
  const plain = byId.get('sessOrdinary')!;
  assert.equal(plain.sourceState, 'UNBOUND');
  assert.ok(Object.hasOwn(plain, 'sourceRefusalCode'));
  assert.equal(plain.sourceRefusalCode, null);
  assert.ok(Object.hasOwn(plain, 'sourceRefusalDetail'));
  assert.equal(plain.sourceRefusalDetail, null);
});

test('task.changed carries a bounded row set or an explicit full-resync signal', async () => {
  const svc = svcWith({}, 0);
  const events: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((event) => events.push(event));

  svc.publishForUser('userA', RunEventType.TASK_CHANGED, {
    taskIds: ['taskA', 'taskB', 'taskA'],
    resync: false,
  });
  svc.publishForUser('userA', RunEventType.TASK_CHANGED, {
    taskIds: [],
    resync: true,
  });
  await delay(30);
  sub.unsubscribe();

  // A bounded change reads who created its rows first (scoped-list-events.spec.ts), so the resync published after it
  // can arrive first: the order of two nudges is no part of either.
  const data = events.map((event) => event.data);
  assert.equal(data.length, 2);
  assert.deepEqual(data.find((d) => d.resync === false), { taskId: 'taskA', taskIds: ['taskA', 'taskB'], resync: false });
  assert.deepEqual(data.find((d) => d.resync === true), { taskIds: [], resync: true });
});

test('publishForAllUsers reaches every stream (shared provider catalog)', async () => {
  const svc = svcWith({}, 0);
  const mine: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subA = svc.streamForUser('userA').subscribe((e) => mine.push(e));
  const subB = svc.streamForUser('userB').subscribe((e) => theirs.push(e));

  svc.publishForAllUsers(RunEventType.PROVIDER_CHANGED, 'prov1');
  await delay(30);
  subA.unsubscribe();
  subB.unsubscribe();

  assert.equal(mine.length, 1);
  assert.equal(theirs.length, 1);
  assert.equal(mine[0].type, 'provider.changed');
  assert.deepEqual(theirs[0].data, { id: 'prov1' });
});

test('publishSessionUpdated surfaces as session.updated with the current summary (rename)', async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionUpdated('sessA');
  await delay(30);
  sub.unsubscribe();

  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'session.updated');
  assert.equal((got[0].data as Record<string, unknown>).title, 'Fix bug');
});

test('session.updated explicitly clears project relation metadata for an ordinary session', async () => {
  const ordinary: Row = {
    ...rowA,
    id: 'sessB',
    coordinatorForProject: null,
  };
  const svc = svcWith({ sessB: ordinary }, 0);
  const got: ControlEvent[] = [];
  const sub = svc.streamForUser('userA').subscribe((e) => got.push(e));

  svc.publishSessionUpdated('sessB');
  await delay(30);
  sub.unsubscribe();

  const data = got[0].data as Record<string, unknown>;
  assert.equal(Object.hasOwn(data, 'projectId'), true);
  assert.equal(Object.hasOwn(data, 'projectTitle'), true);
  assert.equal(data.projectId, null);
  assert.equal(data.projectTitle, null);
  assert.equal(Object.hasOwn(data, 'projectMembership'), true);
  assert.equal(data.projectMembership, null);
});

/**
 * A queued turn has no transcript event until the runner leases it, so this nudge is the only
 * thing that says a message was sent at all. The focused client re-fetches the queue from it; the
 * owner's OTHER clients need it as a plain session update, or a message sent on web reaches the
 * phone's list only once the runner gets round to its first event — the far side of a whole turn,
 * for a message queued behind one.
 */
test('a queued-turn change reaches the focused transcript stream and the control stream', async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const transcript: Array<{ type: string }> = [];
  const control: ControlEvent[] = [];
  const runSub = svc.streamForRun('sessA').subscribe((e) => transcript.push(e));
  const controlSub = svc.streamForUser('userA').subscribe((e) => control.push(e));

  svc.publishQueuedTurnsChanged('sessA');
  await delay(20);
  runSub.unsubscribe();
  controlSub.unsubscribe();

  assert.deepEqual(transcript.map((e) => e.type), ['queued_turns_changed']);
  assert.equal(control.length, 1);
  assert.equal(control[0].type, 'session.updated');
  assert.equal((control[0].data as Record<string, unknown>).id, 'sessA');
});

test('lifecycle signals never enter a per-session transcript stream', async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const transcript: unknown[] = [];
  const sub = svc.streamForRun('sessA').subscribe((e) => transcript.push(e));

  svc.publishSessionCreated('sessA');
  svc.publishSessionLifecycleChanged(
    'sessA',
    RunStatus.SUCCEEDED,
    SessionEndReason.COMPLETED,
    SessionLifecycleState.COMPLETED,
  );
  svc.publishTaskChanged('sessA', 'task123');
  svc.publishWorkspaceChanged('sessA', 'workspaceNew', false);
  svc.publishSessionUpdated('sessA');
  svc.publishForUser('userA', RunEventType.TAG_CHANGED, 'tag1');
  svc.publishWatchChanged('userA', 'watch-1');
  svc.publishWikiChanged('userA', 'space-1');
  svc.publish('sessA', { seq: 3, type: RunEventType.STATUS, ts: 't', payload: {} });
  await delay(20);
  sub.unsubscribe();

  // Only the real run event arrives; every lifecycle signal is filtered out.
  assert.equal(transcript.length, 1);
  assert.equal((transcript[0] as { type: string }).type, 'status');
});

/**
 * An agent's directory sync reports every two seconds, and a shipped client re-reads everything on a type it does not
 * know, so `drive.sync` reaches only a stream that declared `hints=drive_syncs`, and only its owner's
 * (docs/drive-directory-sync-design.md S4).
 */
test('drive.sync reaches only its owner\'s streams that declared drive_syncs, carrying the sync id and nothing else', async () => {
  const svc = svcWith({}, 0);
  const declared: ControlEvent[] = [];
  const undeclared: ControlEvent[] = [];
  const theirs: ControlEvent[] = [];
  const subs = [
    svc.streamForUser('userA', { driveSyncs: true }).subscribe((e) => declared.push(e)),
    svc.streamForUser('userA', { driveChanged: true }).subscribe((e) => undeclared.push(e)),
    svc.streamForUser('userB', { driveSyncs: true }).subscribe((e) => theirs.push(e)),
  ];

  svc.publishDriveSync('userA', 'sync-1');
  await delay(30);
  for (const sub of subs) sub.unsubscribe();

  assert.equal(declared.length, 1);
  assert.equal(declared[0].type, 'drive.sync');
  assert.deepEqual(declared[0].data, { syncId: 'sync-1' });
  assert.equal(declared[0].sessionId, '');
  assert.equal(undeclared.length, 0);
  assert.equal(theirs.length, 0);
});

/**
 * A device acting in a team streams the team's account, and is told of its person's settings and feedback updates too
 * (docs/team-design.md §8.2). Every type is published under the person's own id and on a session of theirs, so one added
 * later is held to it.
 */
test("acting in a team, GET /events carries the person's own two events and nothing else of their own account", async () => {
  const svc = svcWith({ sessA: rowA }, 0);
  const open = (user: { ownerId: string; actorId: string }) => {
    const got: ControlEvent[] = [];
    const sub = new EventsController(svc).events(user as never, 'drive_changed,drive_syncs,schedule_cards')
      .subscribe((m) => got.push(m.data as ControlEvent));
    return { got, sub };
  };
  const own = open({ ownerId: 'userA', actorId: 'userA' });
  const inTeam = open({ ownerId: 'team1', actorId: 'userA' });
  const other = open({ ownerId: 'team1', actorId: 'userB' });

  for (const type of Object.values(RunEventType)) {
    svc.publishForUser('userA', type, 'id-1');
    svc.publish('sessA', { seq: 1, type, ts: 't', payload: {} });
  }
  // One of the team's, to show both of its streams are open, and one of everybody's, which each stream is sent once.
  svc.publishForUser('team1', RunEventType.TAG_CHANGED, 'team-tag');
  svc.publishForAllUsers(RunEventType.PREFERENCES_CHANGED, 'everybody');
  await delay(50);
  for (const { sub } of [own, inTeam, other]) sub.unsubscribe();

  const said = ({ got }: typeof own) => got.map((e) => `${e.type} ${(e.data as { id?: string }).id}`).sort();
  assert.ok(new Set(own.got.map((e) => e.type)).size > 10, 'their own account carries every kind');
  assert.equal(said(own).filter((e) => e === 'preferences.changed id-1').length, 1, 'in their own account it is sent once');
  assert.deepEqual(said(inTeam), ['feedback.updates_changed id-1', 'preferences.changed everybody', 'preferences.changed id-1', 'tag.changed team-tag']);
  assert.deepEqual(said(other), ['preferences.changed everybody', 'tag.changed team-tag']);
});

/**
 * An update on a feedback report is the person's too, whichever account they act in (docs/team-design.md §8.2). The ids
 * are uuids, so the viewer filter asks whose work they are, as it does in production.
 */
test("acting in a team, GET /events carries the person's feedback.updates_changed, also through the viewer filter", async () => {
  const [team, me, them, hidden] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const db = fakePrisma({ sessA: { ...rowA, ownerId: me } });
  const { $queryRaw } = db;
  Object.assign(db, {
    // Of the team's work, `hidden` is a project the member does not see. A person's id is no work of the team's.
    $queryRaw: async (query: never) => {
      const { text, values } = renderRawQuery([query]);
      if (!text.includes('wv.id = ANY(')) return $queryRaw(query);
      return values.flat().includes(hidden) ? [{ id: hidden, kind: 'project', visible: false }] : [];
    },
  });
  const svc = new RealtimeService(db, { scheduleBadgeSync: () => undefined } as unknown as PushService);
  let asked = 0;
  const visibility = { viewerNow: async (user: never) => { asked += 1; return viewerOf(user); } };
  const open = (ownerId: string, actorId: string, filtered = false) => {
    const got: ControlEvent[] = [];
    const sub = new EventsController(svc, undefined, filtered ? visibility as never : undefined)
      .events({ ownerId, actorId, role: 'MEMBER' } as never, 'drive_changed,drive_syncs,schedule_cards')
      .subscribe((m) => got.push(m.data as ControlEvent));
    return { got, sub };
  };
  const own = open(me, me);
  const inTeam = open(team, me);
  const limited = open(team, me, true);
  const other = open(team, them, true);

  svc.publishForUser(me, RunEventType.FEEDBACK_UPDATES_CHANGED, me);
  svc.publishForUser(them, RunEventType.FEEDBACK_UPDATES_CHANGED, them);
  for (const type of Object.values(RunEventType)) {
    if (type !== RunEventType.FEEDBACK_UPDATES_CHANGED && type !== RunEventType.PREFERENCES_CHANGED) {
      svc.publishForUser(me, type, 'id-1');
    }
    svc.publish('sessA', { seq: 1, type, ts: 't', payload: {} });
  }
  svc.publishForUser(team, RunEventType.PROJECT_CHANGED, hidden);
  svc.publishForUser(team, RunEventType.TAG_CHANGED, 'team-tag');
  await delay(50);
  for (const { sub } of [own, inTeam, limited, other]) sub.unsubscribe();

  const said = ({ got }: typeof own) => got.map((e) => `${e.type} ${(e.data as { id?: string }).id}`).sort();
  const [mine, theirs] = [`feedback.updates_changed ${me}`, `feedback.updates_changed ${them}`];
  assert.equal(said(own).filter((e) => e.startsWith('feedback.')).join(), mine, 'in their own account it is sent once');
  assert.deepEqual(said(inTeam), [mine, `project.changed ${hidden}`, 'tag.changed team-tag']);
  assert.ok(asked > 0, 'the viewer filter was asked');
  assert.deepEqual(said(limited), [mine, 'tag.changed team-tag']);
  assert.deepEqual(said(other), [theirs, 'tag.changed team-tag']);
});
