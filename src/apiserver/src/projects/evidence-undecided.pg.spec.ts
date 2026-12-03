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
       */
      deliver: async (revision: string, takenAgo: number | null) => {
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
      },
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
});
