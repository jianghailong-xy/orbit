import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  CreatorType,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';
import { uuidToBase62 } from '@orbit/shared';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { CompletionEvidenceProducer } from '../projects/completion-evidence.producer';
import { CompletionInputRouter } from '../projects/completion-input-router.service';
import { CoordinatorConvergenceService } from '../projects/coordinator-convergence.service';
import {
  CoordinatorDeliveryService,
  DELIVERY_NO_COORDINATOR_SESSION,
} from '../projects/coordinator-delivery.service';
import { CoordinatorJudgmentService } from '../projects/coordinator-judgment.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { CoordinatorWakeService } from '../projects/coordinator-wake.service';
import { CriterionReadyProducer } from '../projects/criterion-ready.producer';
import { CriterionUnlandedProducer } from '../projects/criterion-unlanded.producer';
import { DependentReadyProducer } from '../projects/dependent-ready.producer';
import { ProjectSettledUnmergedProducer } from '../projects/project-settled-unmerged.producer';
import { ProjectTasksSettledProducer } from '../projects/project-tasks-settled.producer';
import { TaskDispatchRefusalProducer } from '../projects/task-dispatch-refusal.producer';
import { TaskExceptionInputProducer } from '../projects/task-exception-input.producer';
import { WakeDispositionService } from '../projects/wake-disposition.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import type { PendingEvidenceJudgment } from './pending-evidence-judgments';
import { TaskCompletionEvidenceService } from './task-completion-evidence.service';
import { seedToolCalls } from '../test-support/tool-call-events';

/**
 * The three states in which a submitted completion evidence revision used to have NO ADDRESSEE, and
 * what happens to it in each.
 *
 *   COORDINATOR_PG_URL=postgresql://... \\
 *   COORDINATOR_PG_EXPECTED_DATABASE=pcc... \\
 *   COORDINATOR_PG_EXPECTED_USER=pcc... \\
 *   COORDINATOR_PG_EXPECTED_SYSTEM_IDENTIFIER=... \\
 *   node --test build/tasks/coordinator-evidence-no-addressee.pg.spec.js
 *
 * WHICH THREE, AND WHY THEY ARE ONE FILE
 * ======================================
 * Until 2026-09-10 a revision was also said out loud to the conversation its project is coordinated
 * from, and three states had nobody to say it to — each failing in a different place:
 *
 *   1. `Project.coordinatorSessionId` is null — the column is nullable and only carries a value
 *      once somebody has actually opened that conversation.
 *   2. The task is filed under no project. The route is inside `if (committed.projectId ...)`, so
 *      the fact is never even derived: there is no wake row at all.
 *   3. The standing conversation IS the run of the task being judged — what promoting a task's own
 *      session to the project's coordinator produces. There is a conversation; what is missing is a
 *      DECIDER, because the decision door refuses a session that took part in the work.
 *
 * WHAT THE DEFINED BEHAVIOUR IS, IN ALL THREE
 * ===========================================
 * Every project is Automatic (docs/all-projects-automatic-design.md): a revision is handed to the
 * project's coordinator to decide, and in these three states there is none that may — so nobody is
 * told, and the fact is never dropped: the question belongs to the derived read,
 * `TaskCompletionEvidenceService.pending`, which is what `GET /api/tasks/evidence-decisions/pending`
 * returns and what the decision card is drawn from. A question with no reader is still a question,
 * and the read that recomputes it from the ledger cannot lose one. What the ledger holds differs:
 *
 *   1. no conversation: the delivery is refused, `DELIVERY_NO_COORDINATOR_SESSION`;
 *   2. no project: no fact at all;
 *   3. the run as coordinator: recorded, consumed, because the producer finds no session that may
 *      decide it.
 *
 * So every case below asserts both halves: what the ledger recorded, with nothing said to any
 * conversation about it, and then that the evidence is still in front of a session that CAN settle
 * it, and that settling it there really does take it off the list.
 *
 * HOW EACH "NOTHING HAPPENED" IS KEPT FROM BEING VACUOUS
 * ======================================================
 * Every row a read must still return is paired, in the same fixture, with the answer that takes it
 * off, and case 2 counts its sibling's wake row in the same breath as the unfiled task's none. The
 * silence of the conversations is paired too: in case 1 the next revision, once a coordinator is
 * opened, is said to it, and in case 2 the sibling's revision is said to its project's coordinator —
 * the same stack writing a turn on a parked conversation like the ones that stay silent.
 *
 * Not destructive: every case owns freshly generated ids and asserts over its own rows.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

let safety: Promise<void> | undefined;
function verifyDisposableDatabase(): Promise<void> {
  if (safety) return safety;
  safety = (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const client = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
    await client.connect();
    try {
      await verifyCoordinatorPgIdentity(client);
    } finally {
      await client.end();
    }
  })();
  return safety;
}

interface Stack {
  db: PrismaClient;
  /** The unit under test: the real evidence ledger, holding the real router. */
  evidence: TaskCompletionEvidenceService;
}

/**
 * The production wiring, over one client — the same graph the module provides.
 *
 * A stand-in for any of these would let this file answer its own question: whether the fact
 * reaches a recipient is decided by the collaborators, not by the door that hands it to them.
 */
async function connect(): Promise<Stack> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const wakes = () => new CoordinatorWakeService(prisma);
  const judgments = new CoordinatorJudgmentService(prisma, wakes(), sessions);
  const deliveries = () => new CoordinatorDeliveryService(prisma, wakes(), sessions);
  const convergence = () => new CoordinatorConvergenceService(prisma);
  const disposition = new WakeDispositionService(prisma, judgments, deliveries());
  const router = new CompletionInputRouter(
    wakes(),
    new ProjectTasksSettledProducer(prisma, judgments, convergence(), deliveries()),
    new TaskExceptionInputProducer(prisma, convergence()),
    new CriterionReadyProducer(prisma, convergence()),
    disposition,
    new CriterionUnlandedProducer(prisma, convergence()),
    new TaskDispatchRefusalProducer(prisma, convergence(), deliveries()),
    new DependentReadyProducer(prisma, convergence(), deliveries()),
    new ProjectSettledUnmergedProducer(prisma, convergence(), deliveries()),
    // The evidence door's own: what hands a project's revisions to its coordinator. It is here so
    // that "nobody was told" is a fact about the three states rather than about a router built
    // without it — and the paired deliveries below are its.
    new CompletionEvidenceProducer(prisma, convergence(), deliveries()),
  );
  return { db, evidence: new TaskCompletionEvidenceService(prisma, undefined, router) };
}

/** One account with somewhere to run: everything below is created under it. */
interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
}

async function world(db: PrismaClient, label: string): Promise<World> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.user.create({
    data: {
      id: ownerId,
      email: `${label}-${ownerId}@no-addressee.invalid`,
      name: label,
      passwordHash: 'x',
    },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
    },
  });
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true },
  });
  return { ownerId, runnerId, workspaceId };
}

/**
 * One conversation, parked, carrying the opening prompt a conversation somebody has talked to has.
 *
 * The opening turn is written here so no assertion below counts it: it is the conversation's own
 * prompt rather than something anybody told it, and counting it would make "was this conversation
 * told about the evidence" answer yes for one nobody has said a word to.
 */
async function conversation(
  db: PrismaClient,
  w: World,
  title: string,
  run?: { taskId: string },
): Promise<string> {
  const id = randomUUID();
  await db.session.create({
    data: {
      id,
      ownerId: w.ownerId,
      creatorId: w.ownerId,
      workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId,
      taskId: run?.taskId,
      startsTaskWork: run !== undefined,
      title,
      prompt: title,
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
    },
  });
  await db.conversationTurn.create({
    data: {
      sessionId: id,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(id),
      kind: 'message',
      content: title,
      status: 'ANSWERED',
    },
  });
  return id;
}

/** The task's stated standard, quoted verbatim by every envelope below. */
const STANDARD = 'the declared command exits zero and its output names the artifact';

/**
 * One project, with one stated criterion for its work to quote.
 *
 * The criterion is a real definition row because the decision door resolves the quote against one:
 * a queue whose rows were all undecidable for want of a live standard would answer "still visible"
 * with a row nobody could act on, which is a different claim from the one these cases make.
 */
async function project(
  db: PrismaClient,
  w: World,
  label: string,
  coordinatorSessionId: string | null,
): Promise<{ projectId: string; criterionKey: string }> {
  const projectId = randomUUID();
  const criterionKey = randomUUID();
  await db.project.create({
    data: {
      id: projectId,
      ownerId: w.ownerId,
      title: `${label} 项目`,
      goal: '提交完成证据后，这条证据要有人收得到',
      coordinatorWorkspaceId: w.workspaceId,
      coordinatorSessionId,
    },
  });
  await db.projectAcceptanceCriterionDefinition.create({
    data: {
      id: criterionKey,
      projectId,
      ordinal: 1,
      text: STANDARD,
      verificationMethod: '读那条命令的退出码和输出',
      contentHash: '0'.repeat(64),
    },
  });
  return { projectId, criterionKey };
}

/** One piece of work settled by judgment, filed under a project or under none. */
async function task(
  db: PrismaClient,
  w: World,
  label: string,
  projectId: string | null,
  declares?: string,
): Promise<string> {
  const taskId = randomUUID();
  await db.task.create({
    data: {
      id: taskId,
      ownerId: w.ownerId,
      projectId,
      title: `${label} 要交证据的活`,
      creatorType: CreatorType.USER,
      creatorId: w.ownerId,
      assigneeId: w.workspaceId,
      status: TaskStatus.IN_PROGRESS,
      completionCriterion: 'EVIDENCE_JUDGMENT',
      // Its own stated standard, which is what a task in NO project is held to. Written on every
      // task here so the two lanes quote the same words and the cases differ in one thing only.
      acceptanceCriteria: STANDARD,
      // A task filed under a project declares the criterion its evidence quotes: being filed there
      // is not what holds it to the project's wording, declaring the criterion is.
      ...(declares ? { criterionDefinitionId: declares, criterionRevision: 1 } : {}),
    },
  });
  return taskId;
}

/** The row an envelope cites, recorded under the run that submits it. */
async function citedToolCall(db: PrismaClient, sessionId: string, ref: string): Promise<void> {
  await seedToolCalls(db, {
      sessionId,
      name: 'Bash',
      toolUseId: ref,
      input: { command: 'npm test', description: 'the command this evidence is about' },
      isError: false,
    });
}

/** The four-field envelope, quoting one live standard and citing one row of this task's own. */
function envelope(criterionKey: string, ref: string, claim: string) {
  return {
    claim,
    criterion: { key: criterionKey, text: STANDARD },
    checks: [{ kind: 'TOOL_CALL', ref, command: 'npm test', succeeded: true }],
    gaps: [],
  };
}

/** Everything anybody was TOLD, across this whole account. Opening prompts are not that. */
async function everythingSaid(db: PrismaClient, ownerId: string) {
  const turns = await db.conversationTurn.findMany({
    where: { session: { ownerId } },
    select: { sessionId: true, clientTurnId: true, content: true, status: true },
    orderBy: [{ sessionId: 'asc' }, { seq: 'asc' }],
  });
  return turns.filter((turn) => (
    turn.clientTurnId !== SessionsService.initialTurnClientId(turn.sessionId)
  ));
}

/** The wake ledger's record of one task's evidence revisions, oldest first. */
function evidenceWakes(db: PrismaClient, taskId: string) {
  return db.projectCoordinatorWake.findMany({
    where: { event: 'COMPLETION_EVIDENCE_REVISED', subjectType: 'TASK', subjectId: taskId },
    select: {
      projectId: true,
      subjectType: true,
      subjectId: true,
      subjectVersion: true,
      status: true,
      consumerType: true,
      refusalCode: true,
    },
    orderBy: { createdAt: 'asc' },
  });
}

/** Every session row this owner has — the count "nothing was opened" is really about. */
function allSessions(db: PrismaClient, ownerId: string) {
  return db.session.count({ where: { ownerId } });
}

/** Which of these tasks this reader is being asked to decide, in the queue's own order. */
function asked(
  queue: { pending: PendingEvidenceJudgment[] },
  taskIds: readonly string[],
): string[] {
  return queue.pending.filter((row) => taskIds.includes(row.taskId)).map((row) => row.taskId);
}

test('a project nobody has opened a coordinator for tells no one and asks the owner, until one is opened',
  { skip, timeout: 300_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack.db, 'unopened');
      // The conversation this account DOES have open. The project does not name it yet, which is
      // the whole of this case: `coordinator_session_id` carries a value only once somebody has
      // opened that conversation, and until then there is nobody to tell.
      const standing = await conversation(stack.db, w, '协调：还没被指派');
      const reader = await conversation(stack.db, w, '另一条会话');
      const { projectId, criterionKey } = await project(stack.db, w, 'unopened', null);
      const taskId = await task(stack.db, w, 'unopened', projectId, criterionKey);
      const run = await conversation(stack.db, w, 'unopened 执行会话', { taskId });
      await citedToolCall(stack.db, run, 'toolu_unopened');

      const sessionsBefore = await allSessions(stack.db, w.ownerId);
      assert.deepEqual(await everythingSaid(stack.db, w.ownerId), []);

      const first = await stack.evidence.submit(
        w.ownerId,
        taskId,
        { type: CreatorType.AGENT, id: w.workspaceId },
        {
          sourceSessionId: run,
          evidence: envelope(criterionKey, 'toolu_unopened', 'the declared command ran and passed'),
          idempotencyKey: 'unopened-1',
        },
      );
      assert.equal(first.revision, '1');

      // (1) The fact reaches the ledger, and its delivery is refused for the one reason there is:
      // no conversation to hand it to.
      const recorded = await evidenceWakes(stack.db, taskId);
      assert.equal(recorded.length, 1, 'the evidence revision never reached the wake ledger');
      assert.equal(recorded[0]!.status, 'REFUSED');
      assert.equal(recorded[0]!.refusalCode, DELIVERY_NO_COORDINATOR_SESSION);

      // (2) And nobody was told anything — not the conversation this account has open, not any
      // other, and nothing was opened to carry it either.
      assert.deepEqual(
        await everythingSaid(stack.db, w.ownerId), [],
        'a project with no coordinator conversation delivered the fact to somebody anyway',
      );
      assert.equal(
        await allSessions(stack.db, w.ownerId), sessionsBefore,
        'the delivery opened a conversation for a project that has none',
      );

      // (3) The defined behaviour: the owner is asked. The evidence is on the derived read, in
      // front of a session that may answer it. This is the surface the decision rail renders, so
      // "nobody was told" is not "nobody can find out".
      const queue = await stack.evidence.pending(w.ownerId, reader);
      const row = queue.pending.find((pending) => pending.taskId === taskId);
      assert.ok(row, 'the evidence of a project with no coordinator fell off the pending read');
      assert.equal(row.evidenceRevision, '1');
      assert.equal(row.projectId, projectId);
      assert.equal(row.decidability.decidable, true);
      assert.equal(row.independence.independent, true);
      // The standard the server bound at submit: the declared criterion, keyed as project_get prints it.
      assert.deepEqual(row.criterion, { key: uuidToBase62(criterionKey), text: STANDARD });

      // (4) The person opens the coordinator, and the NEXT revision is handed to that
      // conversation, once — so the silence in (2) was the missing conversation, not a stack that
      // tells nobody.
      await stack.db.project.update({
        where: { id: projectId },
        data: { coordinatorSessionId: standing },
      });
      const second = await stack.evidence.submit(
        w.ownerId,
        taskId,
        { type: CreatorType.AGENT, id: w.workspaceId },
        {
          sourceSessionId: run,
          evidence: envelope(criterionKey, 'toolu_unopened', 're-read the artifact and it holds'),
          idempotencyKey: 'unopened-2',
        },
      );
      assert.equal(second.revision, '2');
      const wakes = await evidenceWakes(stack.db, taskId);
      assert.deepEqual(
        wakes.map((wake) => [wake.status, wake.refusalCode]),
        [['REFUSED', DELIVERY_NO_COORDINATOR_SESSION], ['DELIVERED', null]],
      );
      assert.deepEqual(
        (await everythingSaid(stack.db, w.ownerId)).map((turn) => turn.sessionId), [standing],
        'the coordinator opened for the project was told about the next revision other than once',
      );
      // While it holds that revision, the owner is not asked: the read in (3), one revision on.
      assert.deepEqual(
        asked(await stack.evidence.pending(w.ownerId, reader), [taskId]), [],
        'the owner is asked about a revision the coordinator holds',
      );

      // (5) And the negative control for (3): the coordinator answers it, which settles the task,
      // and nobody is asked any more. Without this, "the row is on the read" in (3) would also be
      // true of a read that filters nothing.
      await stack.evidence.decide(
        w.ownerId,
        taskId,
        { type: CreatorType.AGENT, id: w.workspaceId },
        { decidingSessionId: standing, evidenceRevision: '2', decision: 'CONFIRM' },
      );
      assert.equal(
        (await stack.db.task.findUniqueOrThrow({ where: { id: taskId } })).status,
        TaskStatus.DONE,
        'the coordinator\'s answer did not settle the task',
      );
      assert.deepEqual(
        asked(await stack.evidence.pending(w.ownerId, reader), [taskId]), [],
        'the answered evidence is still being asked about',
      );
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a task in no project derives no fact at all, and is still asked about',
  { skip, timeout: 300_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack.db, 'unfiled');
      const reader = await conversation(stack.db, w, '另一条会话');

      // The task this case is about: filed under nothing. Such a row can no longer be CREATED
      // through the write doors, so what is covered here is the population that already exists —
      // which is why it is built on the table rather than through them.
      const unfiled = await task(stack.db, w, 'unfiled', null);
      const unfiledRun = await conversation(stack.db, w, 'unfiled 执行会话', { taskId: unfiled });
      await citedToolCall(stack.db, unfiledRun, 'toolu_unfiled');

      // Its sibling, filed under a project that HAS a standing conversation: the same account, the
      // same stack, the same submission — so the wake count below that must be zero for the unfiled
      // task is one that this task moves, and the silence about it is one the sibling breaks.
      const standing = await conversation(stack.db, w, '协调：兄弟项目');
      const { projectId, criterionKey } = await project(stack.db, w, 'unfiled', standing);
      const filed = await task(stack.db, w, 'filed', projectId, criterionKey);
      const filedRun = await conversation(stack.db, w, 'filed 执行会话', { taskId: filed });
      await citedToolCall(stack.db, filedRun, 'toolu_filed');

      const actor = { type: CreatorType.AGENT, id: w.workspaceId };
      await stack.evidence.submit(w.ownerId, unfiled, actor, {
        sourceSessionId: unfiledRun,
        // The key is the task's own id rather than a project criterion's: a task in no project has
        // one stated standard, its `acceptanceCriteria`, and the quote binds to that TEXT.
        evidence: envelope(unfiled, 'toolu_unfiled', 'the declared command ran and passed'),
        idempotencyKey: 'unfiled-1',
      });
      await stack.evidence.submit(w.ownerId, filed, actor, {
        sourceSessionId: filedRun,
        evidence: envelope(criterionKey, 'toolu_filed', 'the declared command ran and passed'),
        idempotencyKey: 'filed-1',
      });

      // (1) No fact was derived for the unfiled task — not a refused one, not a consumed one, none.
      // The route is inside `if (committed.projectId ...)`, and a wake row names a project. The
      // sibling's row is read in the same breath, so "no rows" is a difference between two tasks
      // rather than an empty table.
      assert.deepEqual(
        await evidenceWakes(stack.db, unfiled), [],
        'a task in no project reached the wake ledger',
      );
      const sibling = await evidenceWakes(stack.db, filed);
      assert.equal(sibling.length, 1, 'the sibling in a project never reached the wake ledger');
      assert.equal(sibling[0]!.status, 'DELIVERED', `refused with ${sibling[0]!.refusalCode}`);
      assert.equal(sibling[0]!.projectId, projectId);

      // (2) And it was said out loud to nobody, while the sibling was handed to its project's
      // coordinator, once: the silence is the unfiled task's, not the stack's.
      const said = await everythingSaid(stack.db, w.ownerId);
      assert.deepEqual(said.map((turn) => turn.sessionId), [standing],
        'the sibling was handed to its coordinator other than once, or something else was said');
      assert.ok((said[0]!.content ?? '').includes(uuidToBase62(filed)), 'what was said is not the sibling');
      assert.ok(!(said[0]!.content ?? '').includes(uuidToBase62(unfiled)),
        'an evidence revision of a task in no project was said to a conversation');

      // (3) The defined behaviour: it is still asked about, and it is decidable — the derived read
      // holds a task in no project to its OWN stated standard. Since 2026-10-03 (the B line,
      // `evidence-review.ts`) it is asked where its owner card is drawn: a task in no project with
      // no dispatching session has it in its run, the one conversation left to draw it in, and
      // nobody else's read carries it. Nor does anybody's carry the sibling, which its coordinator
      // holds.
      const queue = await stack.evidence.pending(w.ownerId, reader);
      assert.deepEqual(
        asked(queue, [unfiled, filed]), [],
        'a reader that draws no card for either was asked about one of them',
      );
      // (The sibling, a project's task, is not on the run's read either: a run is not asked what
      // the door would refuse it, and a project's row is drawn only in its coordinator conversation.)
      const inRun = await stack.evidence.pending(w.ownerId, unfiledRun);
      assert.deepEqual(asked(inRun, [unfiled, filed]), [unfiled],
        'the evidence of a task in no project fell off the read of the run its card is drawn in');
      const row = inRun.pending.find((pending) => pending.taskId === unfiled)!;
      assert.equal(row.projectId, null);
      assert.deepEqual(row.ownerCard, { sessionId: unfiledRun, decidingSessionId: unfiledRun });
      assert.equal(row.decidability.decidable, true);
      assert.equal(row.decidability.refusal, null);
      assert.equal(row.independence.independent, true,
        'the owner presses it there, and the door takes that from the owner in the app');
      // The standard the server bound at submit: its own criteria, keyed by its public id.
      assert.deepEqual(row.criterion, { key: uuidToBase62(unfiled), text: STANDARD });

      // (4) Answering it — the owner, pressing that card in the app — takes it off, and leaves the
      // sibling where it was: undecided, with its coordinator. The read filters by the answer, not
      // by having run out of rows.
      await stack.evidence.decide(
        w.ownerId,
        unfiled,
        { type: CreatorType.USER, id: w.ownerId },
        { decidingSessionId: unfiledRun, evidenceRevision: '1', decision: 'CONFIRM' },
        { door: 'USER', userId: w.ownerId },
      );
      assert.deepEqual(
        asked(await stack.evidence.pending(w.ownerId, unfiledRun), [unfiled]), [],
        'the answered evidence is still being asked about in the run',
      );
      assert.equal(
        (await stack.db.task.findUniqueOrThrow({ where: { id: unfiled } })).status,
        TaskStatus.DONE,
        'a confirmed task in no project was not settled by its own criterion',
      );
      assert.equal(
        await stack.db.taskEvidenceDecision.count({ where: { taskId: filed } }), 0,
        'answering one question answered the other one too',
      );
      assert.equal(
        (await stack.db.task.findUniqueOrThrow({ where: { id: filed } })).status,
        TaskStatus.IN_PROGRESS,
      );
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a coordinator that is the run being judged may not answer, and is not the only reader',
  { skip, timeout: 300_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack.db, 'selfcoord');
      const reader = await conversation(stack.db, w, '另一条会话');
      const { projectId, criterionKey } = await project(stack.db, w, 'selfcoord', null);
      const taskId = await task(stack.db, w, 'selfcoord', projectId, criterionKey);
      // The collision: the project is coordinated FROM the conversation that is running the task,
      // which is what promoting an existing session to coordinator produces.
      const run = await conversation(stack.db, w, 'selfcoord 执行会话', { taskId });
      await stack.db.project.update({
        where: { id: projectId },
        data: { coordinatorSessionId: run },
      });
      await citedToolCall(stack.db, run, 'toolu_selfcoord');

      await stack.evidence.submit(
        w.ownerId,
        taskId,
        { type: CreatorType.AGENT, id: w.workspaceId },
        {
          sourceSessionId: run,
          evidence: envelope(criterionKey, 'toolu_selfcoord', 'the declared command ran and passed'),
          idempotencyKey: 'selfcoord-1',
        },
      );

      // (1) The fact is recorded, and the standing conversation — which is also the run — is told
      // nothing, as no conversation is.
      const wakes = await evidenceWakes(stack.db, taskId);
      assert.equal(wakes.length, 1);
      assert.deepEqual(await everythingSaid(stack.db, w.ownerId), []);

      // (2) What it may not do is answer. The door refuses it by name, and writes nothing.
      await assert.rejects(
        () => stack.evidence.decide(
          w.ownerId,
          taskId,
          { type: CreatorType.AGENT, id: w.workspaceId },
          { decidingSessionId: run, evidenceRevision: '1', decision: 'CONFIRM' },
        ),
        (error: { response?: { code?: string; message?: string; requiredAction?: string } }) => {
          // Spelled out rather than imported: these two are what a client reads off the wire, so a
          // rename is a change to the contract and has to be seen here.
          assert.equal(error.response?.code, 'EVIDENCE_JUDGMENT_REQUIRES_INDEPENDENT_SESSION');
          assert.equal(
            error.response?.requiredAction, 'DECIDE_FROM_A_SESSION_THAT_DID_NOT_DO_THIS_WORK',
            'the refusal does not say what would clear it',
          );
          assert.match(
            error.response?.message ?? '', /a run of the task it is deciding/,
            'the refusal does not name the disqualification this case is about',
          );
          return true;
        },
      );
      assert.equal(
        await stack.db.taskEvidenceDecision.count({ where: { taskId } }), 0,
        'the refused decision was written anyway',
      );

      // (3) So the queue does not put the question in front of it — in neither group, because a
      // row this reader may not answer is not one it can act on and not one it can fix either.
      const itsOwn = await stack.evidence.pending(w.ownerId, run);
      assert.deepEqual(asked(itsOwn, [taskId]), []);
      assert.deepEqual(
        itsOwn.waitingOnYou.filter((row) => row.taskId === taskId), [],
        'a decidable row was filed under the group for rows waiting on a new revision',
      );

      // (4) And the answer to "then nobody can judge it": a session that took no part in the work
      // is asked, and its answer settles the task. The same read, in the same fixture, one reader
      // apart — so (3) is about who is reading and not about the row having disappeared.
      const independent = await stack.evidence.pending(w.ownerId, reader);
      const row = independent.pending.find((pending) => pending.taskId === taskId);
      assert.ok(row, 'the evidence reached neither the coordinator nor anybody else');
      assert.equal(row.independence.independent, true);
      assert.equal(row.decidability.decidable, true);

      const decision = await stack.evidence.decide(
        w.ownerId,
        taskId,
        { type: CreatorType.USER, id: w.ownerId },
        { decidingSessionId: reader, evidenceRevision: '1', decision: 'CONFIRM' },
      );
      assert.equal(decision.decision, 'CONFIRM');
      assert.equal(
        (await stack.db.task.findUniqueOrThrow({ where: { id: taskId } })).status,
        TaskStatus.DONE,
      );
      assert.deepEqual(
        asked(await stack.evidence.pending(w.ownerId, reader), [taskId]), [],
        'the answered evidence is still being asked about',
      );
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the no-addressee PostgreSQL target is explicitly disposable', { skip }, () => {
  assertCoordinatorPgUrlIsIsolated(URL);
});
