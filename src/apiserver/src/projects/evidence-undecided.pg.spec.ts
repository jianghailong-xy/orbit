/**
 * The owner's item about evidence its coordinator has not decided is retired (`EVIDENCE_UNDECIDED`,
 * migration 1110, `evidence-undecided.ts`; docs/evidence-undecided-to-coordinator-design.md §4 items
 * 1 and 3).
 *
 * Pinned here, against real PostgreSQL, through the services the API wires — the evidence doors
 * (`TaskCompletionEvidenceService.submit` / `decide`), the escalation clock's whole tick
 * (`ProjectOpenItemEscalationService.tick`, with a push that records what it is asked to send) and
 * the owner's reads (`ProjectOpenItemService.list`, `readOwnerDecisionSignals`):
 *
 *  - NOTHING OPENS ONE. Each state in which the tick opened an owner item until 2026-12-03 (W1: the
 *    coordinator down, down after taking the delivery up, down without taking it up, ended, being
 *    cancelled, switched off after it was asked — the revision undecided past the project's window in
 *    every one) now leaves no item and no push, tick after tick;
 *  - AN OPEN ONE IS CLOSED. A row written as the old tick wrote it, as the old orphan sweep wrote it
 *    (W2), or about a task since cancelled — which is also what a replica not yet upgraded writes
 *    during a rolling deploy — is left out of the owner's reads at once, and the next tick's backstop
 *    closes it RESOLVED / RETIRED by the PLATFORM and recounts that owner's badge, once;
 *  - THE EDGES STILL END ONE. Until the backstop reaches an OPEN row, a CONFIRM or a SEND_BACK ends it
 *    DECIDED and a newer revision REVISED, and the backstop leaves those endings alone.
 *  - THE COORDINATOR KEEPS WHAT IT READ, AND IS REMINDED (§3 D2, §4 item 4). A revision a live
 *    coordinator took up is never the owner's by a timer, and the orphan sweep
 *    (`ProjectOrphanSweepService.sweepProject`) writes that conversation one plain-text turn at the
 *    project's window after the pickup, at twice it and at four times it, each once; none while the
 *    turn is unread, none to a paused conversation, the same turn again after a sweep cut off before
 *    its ledger row, and none once the revision is decided or a newer one replaced it.
 *
 * Destructive: it truncates. COORDINATOR_PG_URL must name the disposable guarded database with
 * current migrations applied (`scripts/run-pg-spec.sh` provides one).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  CreatorType,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { Client } from 'pg';

import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { TaskCompletionEvidenceService } from '../tasks/task-completion-evidence.service';
import { ProjectOpenItemEscalationService } from './open-item-escalation.service';
import { ProjectOpenItemService } from './project-open-item.service';
import { completionEvidenceWakeKey } from './completion-input';
import { evidenceUndecidedDedupeKey, evidenceUndecidedDetailLine } from './evidence-undecided';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { derivedUuid } from './project-dispatch-identity';
import { ProjectOrphanSweepService, evidenceReminderKey } from './project-orphan-sweep.service';
import { readPendingEvidenceJudgments } from '../tasks/pending-evidence-judgments';
import { seedToolCalls } from '../test-support/tool-call-events';

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

const KIND = 'EVIDENCE_UNDECIDED';
/** The project's window: the shortest the column accepts, so ageing a revision past it is small. */
const WINDOW_SECONDS = 300;
const MINUTE = 60_000;

/** Where the project's coordinator conversation stands. */
type CoordinatorState = 'live' | 'down' | 'retry' | 'ended' | 'cancelled';

function coordinatorColumns(state: CoordinatorState) {
  const failed = state === 'down' || state === 'retry';
  return {
    finishedAt: failed ? new Date() : null,
    // A failure release carries FAILED on its turn (removal step R2), which is what reads it as down since R7.
    lastTurnOutcome: failed ? 'FAILED' : null,
    retryAt: state === 'retry' ? new Date(Date.now() + 60 * MINUTE) : null,
    completedAt: state === 'ended' ? new Date() : null,
    cancelRequestedAt: state === 'cancelled' ? new Date() : null,
  };
}

async function fixture(
  db: PrismaClient,
  options: { coordinatorEnabled?: boolean; coordinator?: CoordinatorState } = {},
) {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const taskId = randomUUID();
  const workerSessionId = randomUUID();
  const coordinatorSessionId = randomUUID();
  const toolUseId = `toolu_undecided_${taskId.slice(0, 8)}`;
  await db.user.create({
    data: { id: ownerId, email: `undecided-${ownerId}@invalid.test`, name: 'Undecided', passwordHash: 'x' },
  });
  await db.runner.create({
    data: { id: runnerId, ownerId, name: 'undecided-runner', tokenHash: `x-${runnerId}`, status: RunnerStatus.ONLINE },
  });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'undecided-workspace', enabled: true } });
  const session = (id: string, forTask: string | null, title: string) => db.session.create({
    data: {
      id,
      ownerId,
      creatorId: ownerId,
      taskId: forTask,
      workspaceId,
      assignedRunnerId: runnerId,
      title,
      prompt: title,
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: forTask !== null,
    },
  });
  await session(coordinatorSessionId, null, 'the coordinator');
  await db.session.update({
    where: { id: coordinatorSessionId },
    data: coordinatorColumns(options.coordinator ?? 'down'),
  });
  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: 'the project the evidence waits in',
      coordinatorEnabled: options.coordinatorEnabled ?? true,
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
      exceptionEscalationSeconds: WINDOW_SECONDS,
    },
  });
  await db.task.create({
    data: {
      id: taskId,
      ownerId,
      projectId,
      title: 'Ship the queue drain',
      creatorType: CreatorType.USER,
      creatorId: ownerId,
      assigneeId: workspaceId,
      status: TaskStatus.OPEN,
      completionCriterion: 'EVIDENCE_JUDGMENT',
      acceptanceCriteria: 'the queue drains',
    },
  });
  await session(workerSessionId, taskId, 'the run that did the work');
  await seedToolCalls(db, { sessionId: workerSessionId, name: 'Bash', toolUseId, input: { command: 'npm test' }, isError: false });
  return { ownerId, workspaceId, projectId, taskId, workerSessionId, coordinatorSessionId, toolUseId };
}

suite('the owner is no longer handed undecided evidence, and an open item about it is retired', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await verifyCoordinatorPgIdentity(sql);
  await sql.query('TRUNCATE "task", "session", "project", "workspace", "runner", "user" RESTART IDENTITY CASCADE');
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const openItems = new ProjectOpenItemService(prisma, sessions);
  const evidence = new TaskCompletionEvidenceService(prisma);
  /** Every call the tick makes on its push, which reaches no device. */
  const told: Array<{ method: string; args: unknown[] }> = [];
  const push = new Proxy({}, {
    get: (_target, method) => (...args: unknown[]) => {
      told.push({ method: String(method), args });
      return Promise.resolve();
    },
  }) as unknown as PushService;
  const clock = new ProjectOpenItemEscalationService(prisma, push);
  const sweep = new ProjectOrphanSweepService(prisma, sessions, push);
  // The tick never rejects: a write that failed is one error line. Read here, so that a tick that
  // opened nothing because it threw is not taken for one that had nothing to open.
  const log = { warned: [] as string[], errors: [] as string[] };
  (clock as unknown as { logger: object }).logger = {
    warn: (message: string) => log.warned.push(message),
    error: (message: string) => log.errors.push(message),
    log: () => undefined,
  };
  /** One whole tick, as the timer runs it, and what it asked the push for. */
  const tick = async () => {
    told.length = 0;
    await clock.tick();
    assert.deepEqual(log.errors, [], 'a write of the tick failed');
    return [...told];
  };

  function harness(f: Awaited<ReturnType<typeof fixture>>) {
    const actor = { type: CreatorType.AGENT, id: f.workspaceId } as const;
    return {
      submit: (claim = 'the queue drains') => evidence.submit(f.ownerId, f.taskId, actor, {
        sourceSessionId: f.workerSessionId,
        evidence: { claim, checks: [{ kind: 'TOOL_CALL', ref: f.toolUseId }], gaps: [] },
      }),
      decide: (evidenceRevision: string, decision: 'CONFIRM' | 'SEND_BACK') => evidence.decide(
        f.ownerId, f.taskId, actor,
        {
          decidingSessionId: f.coordinatorSessionId,
          evidenceRevision,
          decision,
          ...(decision === 'SEND_BACK' ? { note: 'Show the drain under load.' } : {}),
        },
      ),
      /** Move a revision's submission back by `ms`, as if it had waited that long. */
      age: (revision: string, ms: number) => sql.query(
        `UPDATE "task_completion_evidence" SET "submitted_at" = "submitted_at" - ($1::int * interval '1 millisecond')
          WHERE "task_id" = $2 AND "revision" = $3`,
        [ms, f.taskId, revision],
      ),
      /** Where the coordinator conversation stands now: it goes down, comes back, ends. */
      coordinator: (state: CoordinatorState) => db.session.update({
        where: { id: f.coordinatorSessionId },
        data: coordinatorColumns(state),
      }),
      /**
       * The producer's delivery of a revision to the coordinator, as its ledger leaves it: a DELIVERED
       * wake under the revision's own key, naming the turn it wrote, and that turn — taken up `takenAgo`
       * ms ago, or still queued when null.
       * Returns when the turn was taken up.
       */
      deliver: async (revision: string, takenAgo: number | null): Promise<Date | null> => {
        const row = await db.taskCompletionEvidence.findFirstOrThrow({
          where: { taskId: f.taskId, revision: BigInt(revision) },
        });
        const clientTurnId = `evidence-delivery-${randomUUID()}`;
        const seq = (await db.conversationTurn.count({ where: { sessionId: f.coordinatorSessionId } })) + 1;
        await db.conversationTurn.create({
          data: {
            sessionId: f.coordinatorSessionId,
            seq,
            clientTurnId,
            kind: 'message',
            content: 'Decide this evidence.',
            status: takenAgo === null ? 'PENDING' : 'ANSWERED',
            deliveredAt: takenAgo === null ? null : new Date(Date.now() - takenAgo),
          },
        });
        const version = { revision, criterionRevision: row.criterionRevision, evidenceDigest: row.evidenceDigest };
        await db.projectCoordinatorWake.create({
          data: {
            id: randomUUID(),
            projectId: f.projectId,
            event: 'COMPLETION_EVIDENCE_REVISED',
            subjectType: 'TASK',
            subjectId: f.taskId,
            subjectVersion: [revision, row.criterionRevision, row.evidenceDigest].join(':'),
            idempotencyKey: completionEvidenceWakeKey(f.taskId, version),
            status: 'DELIVERED',
            sessionId: f.coordinatorSessionId,
            delivery: { clientTurnId },
          },
        });
        return (await db.conversationTurn.findFirstOrThrow({
          where: { sessionId: f.coordinatorSessionId, clientTurnId },
        })).deliveredAt;
      },
      evidenceId: async (revision: string) => (await db.taskCompletionEvidence.findFirstOrThrow({
        where: { taskId: f.taskId, revision: BigInt(revision) },
      })).id,
      /** One pass of the orphan sweep over the project at `readAt`: the reminder keys it wrote. */
      remind: async (readAt: Date, sweeper: ProjectOrphanSweepService = sweep) => (
        await sweeper.sweepProject(f.ownerId, f.projectId, readAt)
      ).map((report) => report.orphanKey).filter((key) => key.startsWith('EVIDENCE_REMIND:')),
      /** The reminder turns on the coordinator's conversation, oldest first. */
      reminders: () => db.conversationTurn.findMany({
        where: { sessionId: f.coordinatorSessionId, content: { startsWith: '[Reminder ' } },
        select: { clientTurnId: true, content: true, kind: true },
        orderBy: { seq: 'asc' },
      }),
      /** The sweep's ledger rows about reminders, oldest first. */
      ledger: async () => (await db.projectOrphanNotice.findMany({
        where: { projectId: f.projectId, orphanKey: { startsWith: 'EVIDENCE_REMIND:' } },
        orderBy: { createdAt: 'asc' },
      })).map((row) => ({
        orphanKey: row.orphanKey, kind: row.kind, recipient: row.recipient,
        taskId: row.taskId, sessionId: row.sessionId, clientTurnId: row.clientTurnId,
      })),
      /** The tasks the owner's evidence card is drawn for at `readAt`, in the coordinator's conversation. */
      ownerAsked: async (readAt: Date) => (await readPendingEvidenceJudgments(
        prisma, f.ownerId, { id: f.coordinatorSessionId, taskId: null }, readAt,
      )).pending.map((row) => row.taskId),
      items: () => db.projectOpenItem.findMany({
        where: { projectId: f.projectId, kind: KIND },
        orderBy: { createdAt: 'asc' },
      }),
      /**
       * The owner's item about a revision, written as the removed writers wrote it: OWNER / ESCALATED
       * from birth, keyed `EV:<evidenceId>`. `route` absent is the tick's own (W1); the orphan sweep's
       * (W2) named why and when it was first reported.
       */
      seedItem: async (revision: string, route: 'UNDECIDABLE' | 'UNDELIVERED' | null = null) => {
        const row = await db.taskCompletionEvidence.findFirstOrThrow({
          where: { taskId: f.taskId, revision: BigInt(revision) },
        });
        const now = new Date();
        const item = await db.projectOpenItem.create({
          data: {
            projectId: f.projectId,
            ownerId: f.ownerId,
            kind: KIND,
            assignee: 'OWNER',
            assigneeReason: 'ESCALATED',
            taskId: f.taskId,
            sessionId: f.workerSessionId,
            dedupeKey: evidenceUndecidedDedupeKey(row.id),
            title: 'Evidence waiting for a decision: Ship the queue drain',
            payload: {
              evidenceId: row.id,
              revision,
              submittedAt: row.submittedAt.toISOString(),
              windowSeconds: WINDOW_SECONDS,
              coordinatorSessionId: f.coordinatorSessionId,
              ...(route ? { route, reason: route === 'UNDECIDABLE' ? 'its standard moved' : null, noticeAt: now.toISOString() } : {}),
            },
            waitingSince: row.submittedAt,
            assignedAt: now,
            escalatedAt: now,
          },
        });
        return { itemId: item.id, evidenceId: row.id };
      },
      /** Where the owner would see the item: Needs you on the project, and the Needs-you signals. */
      ownerReads: async () => ({
        needsYou: (await openItems.list(f.ownerId, f.projectId)).needsYou
          .filter((row) => row.kind === KIND).map((row) => row.itemId),
        signals: (await readOwnerDecisionSignals(db as never, f.ownerId))
          .filter((signal) => signal.projectId === f.projectId && signal.kind === 'OWNER_ITEM')
          .flatMap((signal) => (signal.items ?? []).map((item) => item.itemId)),
      }),
    };
  }
  const pastTheWindow = WINDOW_SECONDS * 1_000 + MINUTE;
  type Harness = ReturnType<typeof harness>;
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  // W1. Every state below opened one owner item, with its push, until 2026-12-03: the revision is its
  // task's latest, undecided, and its window has run out with a coordinator that cannot take a turn.
  const w1: Array<{ name: string; start?: CoordinatorState; arrange: (h: Harness, f: Fixture) => Promise<unknown> }> = [
    {
      name: 'the coordinator is down and never was handed it',
      arrange: (h) => h.age('1', pastTheWindow),
    },
    {
      name: 'the coordinator took the delivery up and then went down, a window ago',
      start: 'live',
      arrange: async (h) => {
        await h.age('1', 3 * pastTheWindow);
        await h.deliver('1', pastTheWindow);
        await h.coordinator('down');
      },
    },
    {
      name: 'the coordinator went down without taking the delivery up',
      start: 'live',
      arrange: async (h) => {
        await h.deliver('1', null);
        await h.coordinator('down');
        await h.age('1', pastTheWindow);
      },
    },
    ...(['ended', 'cancelled'] as const).map((state) => ({
      name: `the coordinator conversation is ${state === 'ended' ? 'over' : 'being cancelled'}`,
      start: 'live' as const,
      arrange: async (h: Harness) => {
        await h.deliver('1', 2 * pastTheWindow);
        await h.coordinator(state);
        await h.age('1', 3 * pastTheWindow);
      },
    })),
    {
      name: 'the coordinator was switched off after it was asked',
      start: 'live',
      arrange: async (h, f) => {
        await h.age('1', 3 * pastTheWindow);
        await h.deliver('1', 2 * pastTheWindow);
        await db.project.update({ where: { id: f.projectId }, data: { coordinatorEnabled: false } });
      },
    },
  ];
  for (const state of w1) {
    await t.test(`undecided past the window while ${state.name}: no owner item and no push, tick after tick`, async () => {
      const f = await fixture(db, { coordinator: state.start ?? 'down' });
      const h = harness(f);
      assert.equal((await h.submit()).revision, '1');
      await state.arrange(h, f);

      for (const pass of ['the first tick', 'the next tick']) {
        const asked = await tick();
        assert.deepEqual(await h.items(), [], `${pass} opened an owner item`);
        assert.deepEqual(asked.filter((call) => call.method === 'notifyOwnerItem'), [], `${pass} pushed the owner`);
      }
      assert.deepEqual(await h.ownerReads(), { needsYou: [], signals: [] });
      assert.equal(
        (await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.OPEN,
        'the revision is still the task\'s undecided latest: nothing else ended the wait',
      );
    });
  }

  // The rows that are OPEN when this ships, and the ones a replica not yet upgraded opens while the
  // deploy rolls: written under the old rule, after this server's ticks have already run.
  const stragglers: Array<{ name: string; route: 'UNDECIDABLE' | null; cancelled?: boolean; line: RegExp }> = [
    {
      name: 'the escalation tick\'s own (W1)',
      route: null,
      line: /^Revision 1 was submitted 6 minutes ago, and the coordinator has not decided it\.$/,
    },
    {
      name: 'the orphan sweep\'s (W2)',
      route: 'UNDECIDABLE',
      line: /^Revision 1 was submitted 6 minutes ago and cannot be decided: its standard moved\. /,
    },
    {
      name: 'one whose task was since cancelled',
      route: null,
      cancelled: true,
      line: /^Revision 1 was submitted 6 minutes ago, and the coordinator has not decided it\.$/,
    },
  ];
  for (const straggler of stragglers) {
    await t.test(`an OPEN item, ${straggler.name}: out of the owner's reads at once, closed RETIRED by the next tick, the badge recounted once`, async () => {
      const f = await fixture(db);
      const h = harness(f);
      await h.submit();
      await h.age('1', pastTheWindow);
      await tick();
      assert.deepEqual(await h.items(), [], 'this server opened nothing of its own');

      const { itemId, evidenceId } = await h.seedItem('1', straggler.route);
      if (straggler.cancelled) await db.task.update({ where: { id: f.taskId }, data: { status: TaskStatus.CANCELLED } });
      const [open] = await h.items();
      assert.deepEqual([open.state, open.assignee, open.assigneeReason], ['OPEN', 'OWNER', 'ESCALATED']);
      assert.deepEqual(await h.ownerReads(), { needsYou: [], signals: [] }, 'a reader still shows the retired item');

      const before = log.warned.length;
      const asked = await tick();
      const [closed, ...more] = await h.items();
      assert.deepEqual(more, []);
      assert.equal(closed.id, itemId);
      assert.equal(closed.state, 'RESOLVED');
      assert.equal(closed.resolution, 'RETIRED');
      assert.equal(closed.resolvedBy, 'PLATFORM');
      assert.ok(closed.resolvedAt, 'a closed item says when');
      assert.equal(
        closed.resolutionNote,
        `backstop: evidence ${evidenceId} of task ${f.taskId}@${straggler.cancelled ? 'CANCELLED' : 'OPEN'} `
        + 'is no longer put to the owner (undecided evidence stays with the coordinator); '
        + 'no edge closed this item when that happened',
      );
      assert.deepEqual(
        asked.filter((call) => call.args[0] === f.ownerId || call.args[0] === itemId),
        [{ method: 'scheduleBadgeSync', args: [f.ownerId] }],
        'the owner whose item closed has their badge recounted, once, and is pushed nothing',
      );
      const warned = log.warned.slice(before).filter((line) => line.includes(itemId));
      assert.equal(warned.length, 1, warned.join('\n'));
      assert.match(warned[0]!, new RegExp(`^backstop closed ${KIND} ${itemId} of project ${f.projectId}: `));
      assert.deepEqual(await h.ownerReads(), { needsYou: [], signals: [] });
      // The row is history now, and still reads as what it was.
      assert.match(evidenceUndecidedDetailLine(closed.payload, new Date()), straggler.line);

      // Again, and from another replica: nothing left to close, nothing recounted, nothing reopened.
      const again = await tick();
      assert.deepEqual(again.filter((call) => call.args[0] === f.ownerId || call.args[0] === itemId), []);
      const otherReplica = new ProjectOpenItemEscalationService(prisma, push);
      assert.deepEqual((await otherReplica.reconcile()).filter((row) => row.projectId === f.projectId), []);
      const [same, ...opened] = await h.items();
      assert.deepEqual(opened, [], 'the revision still waits, and no new item was opened for it');
      assert.equal(same.resolvedAt?.getTime(), closed.resolvedAt?.getTime());
    });
  }

  // The edges, for an OPEN row the backstop has not reached yet (a tick is a minute).
  for (const decision of ['CONFIRM', 'SEND_BACK'] as const) {
    await t.test(`a ${decision} still ends an OPEN item as DECIDED, and the backstop leaves that ending`, async () => {
      const f = await fixture(db);
      const h = harness(f);
      await h.submit();
      await h.age('1', pastTheWindow);
      const { itemId } = await h.seedItem('1');
      await h.decide('1', decision);
      const edge = await db.projectOpenItem.findUniqueOrThrow({ where: { id: itemId } });
      assert.equal(edge.state, 'RESOLVED');
      assert.equal(edge.resolution, 'DECIDED');
      assert.equal(edge.resolvedBy, 'COORDINATOR');
      assert.equal(edge.resolvedBySessionId, f.coordinatorSessionId);

      const asked = await tick();
      assert.deepEqual(asked.filter((call) => call.args[0] === f.ownerId), [], 'nothing of this owner\'s closed');
      const after = await db.projectOpenItem.findUniqueOrThrow({ where: { id: itemId } });
      assert.deepEqual([after.state, after.resolution], ['RESOLVED', 'DECIDED']);
      assert.equal((await h.items()).length, 1);
    });
  }

  await t.test('a newer revision still ends an OPEN item as REVISED, and gets no item of its own', async () => {
    const f = await fixture(db);
    const h = harness(f);
    await h.submit('first try');
    await h.age('1', pastTheWindow);
    const { itemId } = await h.seedItem('1');
    assert.equal((await h.submit('second try')).revision, '2');
    const edge = await db.projectOpenItem.findUniqueOrThrow({ where: { id: itemId } });
    assert.equal(edge.state, 'SUPERSEDED');
    assert.equal(edge.resolution, 'REVISED');

    await h.age('2', pastTheWindow);
    const asked = await tick();
    assert.deepEqual(asked.filter((call) => call.method === 'notifyOwnerItem'), []);
    const all = await h.items();
    assert.deepEqual(all.map((item) => [item.id, item.state, item.resolution]), [[itemId, 'SUPERSEDED', 'REVISED']]);
  });

  // D2. A live coordinator that read the delivery keeps it, and the sweep reminds it.
  const WINDOW = WINDOW_SECONDS * 1_000;
  const after = (takenAt: Date, windows: number, ms = 0) => new Date(takenAt.getTime() + windows * WINDOW + ms);
  /** A revision 1 the live coordinator took up just now. */
  const taken = async () => {
    const f = await fixture(db, { coordinator: 'live' });
    const h = harness(f);
    await h.submit();
    const takenAt = await h.deliver('1', 0);
    assert.ok(takenAt, 'the delivery was not taken up');
    return { f, h, takenAt, key: async (n: number) => evidenceReminderKey(await h.evidenceId('1'), n) };
  };
  const ledgerRow = (f: Fixture, orphanKey: string) => ({
    orphanKey,
    kind: 'EVIDENCE',
    recipient: 'COORDINATOR',
    taskId: f.taskId,
    sessionId: f.coordinatorSessionId,
    clientTurnId: derivedUuid(`project-orphan:v1:${f.projectId}:${orphanKey}`),
  });

  await t.test('read by a live coordinator: never the owner\'s by a timer, and reminded at 1×, 2× and 4× the window, each once', async () => {
    const { f, h, takenAt, key } = await taken();
    told.length = 0;

    // Inside the first window: held, and nothing is said.
    assert.deepEqual(await h.remind(after(takenAt, 1, -1_000)), []);
    assert.deepEqual(await h.reminders(), []);

    const steps: Array<{ windows: number; n: number }> = [{ windows: 1, n: 0 }, { windows: 2, n: 1 }, { windows: 4, n: 2 }];
    for (const [index, step] of steps.entries()) {
      const orphanKey = await key(step.n);
      assert.deepEqual(await h.remind(after(takenAt, step.windows, -1_000)), [], `reminder ${step.n + 1} came early`);
      assert.deepEqual(await h.remind(after(takenAt, step.windows)), [orphanKey], `no reminder at ${step.windows}× the window`);
      // Until the wait doubles, later passes and another replica write nothing more.
      assert.deepEqual(await h.remind(after(takenAt, step.windows, MINUTE)), []);
      assert.deepEqual(
        await h.remind(after(takenAt, step.windows * 2, -1_000), new ProjectOrphanSweepService(prisma, sessions, push)), [],
      );
      const turns = await h.reminders();
      assert.equal(turns.length, index + 1);
      const turn = turns[index]!;
      assert.deepEqual((await h.ledger())[index], ledgerRow(f, orphanKey));
      assert.equal(turn.clientTurnId, ledgerRow(f, orphanKey).clientTurnId, 'the turn is not keyed from the ledger key');
      assert.equal(turn.kind, 'message', 'a reminder is a plain text turn');
      const content = turn.content ?? '';
      assert.ok(content.startsWith(`[Reminder ${step.n + 1}: completion evidence you hold has no decision yet]`), content);
      assert.ok(content.includes('Revision 1 of the completion evidence of task “Ship the queue drain”'), content);
      assert.ok(content.includes(`you took it up at ${takenAt.toISOString()}`), content);
      assert.ok(content.includes('evidenceRevision: "1"'), content);
      assert.ok(content.includes('no timer hands it to the account owner'), content);
    }
    assert.equal((await h.ledger()).length, 3);

    // The hold has no deadline: the owner's card is never drawn for it, and the owner is pushed nothing.
    for (const windows of [1, 2, 4, 100]) {
      assert.deepEqual(await h.ownerAsked(after(takenAt, windows)), [], `the owner is asked ${windows} windows after the pickup`);
    }
    assert.deepEqual(told, [], 'the sweep pushed the owner');
    assert.deepEqual(await h.items(), []);

    // The same read asks the owner once nobody holds it (the project is no longer Automatic), and
    // the sweep then has nobody to remind.
    await db.project.update({ where: { id: f.projectId }, data: { coordinatorEnabled: false } });
    assert.deepEqual(await h.ownerAsked(after(takenAt, 4)), [f.taskId]);
    assert.deepEqual(await h.remind(after(takenAt, 8)), []);
    assert.equal((await h.reminders()).length, 3);
  });

  await t.test('a delivery still unread on the queue: no reminder however long it sits there', async () => {
    const f = await fixture(db, { coordinator: 'live' });
    const h = harness(f);
    await h.submit();
    assert.equal(await h.deliver('1', null), null);
    assert.deepEqual(await h.remind(new Date(Date.now() + 100 * WINDOW)), []);
    assert.deepEqual(await h.reminders(), []);
    assert.deepEqual(await h.ledger(), []);
    assert.deepEqual(await h.ownerAsked(new Date(Date.now() + 100 * WINDOW)), []);
  });

  for (const state of ['down', 'retry'] as const) {
    await t.test(`a paused conversation (${state === 'down' ? 'its run failed' : 'parked on a retry'}) is not written to; back, it gets the one latest reminder`, async () => {
      const { f, h, takenAt, key } = await taken();
      await h.coordinator(state);
      for (const windows of [1, 2, 5]) {
        assert.deepEqual(await h.remind(after(takenAt, windows)), [], `reminded while paused, ${windows} windows on`);
      }
      assert.deepEqual(await h.reminders(), []);
      assert.deepEqual(await h.ledger(), [], 'a reminder that was not written is on the ledger');
      assert.equal(
        await db.conversationTurn.count({ where: { sessionId: f.coordinatorSessionId } }), 1,
        'something was written to the paused conversation',
      );
      assert.deepEqual(await h.ownerAsked(after(takenAt, 5)), [], 'a paused coordinator lost what it holds');

      // Back five windows after the pickup: the 4× reminder, and not the two it slept through.
      await h.coordinator('live');
      assert.deepEqual(await h.remind(after(takenAt, 5)), [await key(2)]);
      assert.deepEqual(await h.ledger(), [ledgerRow(f, await key(2))]);
      assert.equal((await h.reminders()).length, 1);
    });
  }

  await t.test('a sweep cut off between the turn and its ledger row: the next pass replays that turn, and writes the row', async () => {
    const { f, h, takenAt, key } = await taken();
    // A replica whose ledger insert never lands: the turn is written, then the pass dies.
    const cutOff = new Proxy(db, {
      get: (target, property) => (property !== 'projectOrphanNotice'
        ? Reflect.get(target, property)
        : new Proxy(target.projectOrphanNotice, {
          get: (model, method) => (method === 'createMany'
            ? () => Promise.reject(new Error('the replica died here'))
            : Reflect.get(model, method)),
        })),
    }) as unknown as PrismaService;
    await assert.rejects(
      h.remind(after(takenAt, 1), new ProjectOrphanSweepService(cutOff, sessions, push)),
      /the replica died here/,
    );
    const [written, ...more] = await h.reminders();
    assert.deepEqual(more, []);
    assert.equal(written.clientTurnId, ledgerRow(f, await key(0)).clientTurnId);
    assert.deepEqual(await h.ledger(), [], 'the cut-off pass wrote its ledger row after all');

    // The next pass finds no row, so it writes again under the same key: one turn, as before, and the row.
    assert.deepEqual(await h.remind(after(takenAt, 1, MINUTE)), [await key(0)]);
    assert.deepEqual(await h.reminders(), [written], 'the replay wrote a second message, or changed the first');
    assert.deepEqual(await h.ledger(), [ledgerRow(f, await key(0))]);
    assert.deepEqual(await h.remind(after(takenAt, 1, 2 * MINUTE)), []);
    assert.equal((await h.reminders()).length, 1);
  });

  for (const decision of ['CONFIRM', 'SEND_BACK'] as const) {
    await t.test(`after a ${decision}: no reminder, neither the first nor the next`, async () => {
      // Decided inside the first window: nothing is ever said.
      const early = await taken();
      await early.h.decide('1', decision);
      for (const windows of [1, 2, 4]) assert.deepEqual(await early.h.remind(after(early.takenAt, windows)), []);
      assert.deepEqual(await early.h.reminders(), []);
      assert.deepEqual(await early.h.ledger(), []);

      // Decided after the first reminder: that one stays the only one.
      const late = await taken();
      assert.deepEqual(await late.h.remind(after(late.takenAt, 1)), [await late.key(0)]);
      await late.h.decide('1', decision);
      for (const windows of [2, 4, 8]) assert.deepEqual(await late.h.remind(after(late.takenAt, windows)), []);
      assert.equal((await late.h.reminders()).length, 1);
      assert.deepEqual(await late.h.ledger(), [ledgerRow(late.f, await late.key(0))]);
    });
  }

  await t.test('after a newer revision: no reminder about the one it replaced; the new one is reminded from its own pickup', async () => {
    const { f, h, takenAt, key } = await taken();
    assert.deepEqual(await h.remind(after(takenAt, 1)), [await key(0)]);
    assert.equal((await h.submit('second try')).revision, '2');

    // Revision 1 is history: its wait doubling again says nothing.
    for (const windows of [2, 4]) assert.deepEqual(await h.remind(after(takenAt, windows)), []);
    assert.deepEqual(await h.ledger(), [ledgerRow(f, await key(0))]);
    assert.equal((await h.reminders()).length, 1);

    // Revision 2, once the coordinator has taken it up, starts its own count.
    const takenAgain = await h.deliver('2', 0);
    assert.ok(takenAgain);
    const second = evidenceReminderKey(await h.evidenceId('2'), 0);
    assert.deepEqual(await h.remind(after(takenAgain, 1, -1_000)), []);
    assert.deepEqual(await h.remind(after(takenAgain, 1)), [second]);
    assert.deepEqual(await h.ledger(), [ledgerRow(f, await key(0)), ledgerRow(f, second)]);
    const turns = await h.reminders();
    assert.equal(turns.length, 2);
    assert.ok((turns[1]!.content ?? '').includes('evidenceRevision: "2"'), turns[1]!.content ?? '');
  });
});
