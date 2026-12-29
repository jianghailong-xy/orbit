/**
 * Outside a project, the session that dispatched a task settles it on its run's evidence, and the
 * owner is asked only when that session does not (the B line, `evidence-review.ts`), against real
 * PostgreSQL:
 *
 *   (1) EVIDENCE_JUDGMENT is declarable in no project by a session that files the work, at every
 *       write door, and still refused to a write no session makes;
 *   (2) each revision is delivered to the dispatching session once, as a platform turn: the block
 *       queued is the block handed out, a replayed submission adds nothing, and the run is told
 *       nothing; a failed one is re-sent as itself, and nobody else may take the key;
 *   (3) while that session holds it nobody is asked — not the owner, not any other conversation;
 *   (4) the dispatching session decides it with `task_evidence_decide`, the run still cannot, and a
 *       CONFIRM settles the task;
 *   (5) 30 minutes after the delivery the owner's card is drawn in the dispatching session and
 *       counted there, and the owner's press settles it;
 *   (6) a dispatching session that has ended stops holding at once, and one that has ended before the
 *       revision arrives is not handed it;
 *   (7) a dispatching session in Trash: the card moves to the task's run, decided in the dispatching
 *       session's name;
 *   (8) a send-back leaves the task open, its note is handed to the run that submitted the
 *       revision, and the next revision is delivered and held again;
 *   (9) a task in no project that no session dispatched: its card is in its run from the start,
 *       counted there, and only the owner's own press in the app decides it from there;
 *  (10) a dispatching session deleted for good: the same, at once — no 30 minutes;
 *  (11) a dispatching session running a turn is handed the revision inside that turn, as a steer
 *       carrying the same block, rather than behind it where the hold ran out unread.
 *
 * Destructive: it truncates. COORDINATOR_PG_URL must name the disposable guarded database with
 * current migrations applied:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/tasks/evidence-review-outside-projects.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { BadRequestException, ForbiddenException, type HttpException } from '@nestjs/common';
import {
  CreatorType,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
  type Prisma,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';
import { SESSION_CURRENT_WORK_ROUTING_V1, uuidToBase62 } from '@orbit/shared';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { countOwnerDecisionsBySession, readOwnerDecisionSignals } from '../projects/owner-decision-signal';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { assertClientTurnIdNotReserved } from '../sessions/watch-turn-key';
import { EvidenceReviewService } from './evidence-review.service';
import {
  confirmationReviewRetryTurnId,
  isConfirmationReviewContentTurn,
  queuedConfirmationReviewContent,
} from './owner-confirmation-review-turn';
import { evidenceCardsOutsideProjects, readPendingEvidenceJudgments, type PendingEvidenceJudgment } from './pending-evidence-judgments';
import { TaskCompletionEvidenceService } from './task-completion-evidence.service';
import { TasksService } from './tasks.service';
import '../test-support/dequeue-under-lease';
import { turnStateOfWord } from '../sessions/session-turn-state';
import type { SessionFixture } from '../test-support/session-word';
import { seedToolCalls } from '../test-support/tool-call-events';
import { OWNER_DECISION_SQL_SESSION_ID_LIMIT } from '../projects/owner-decision-scope';
import { assertOwnerDecisionLongListMatchesShort } from '../test-support/owner-decision-scope';

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

const PREFIX = 'evidence-review:v1:';
const WINDOW_MS = 30 * 60_000;
const STANDARD = 'npm test passes and the report names the file it wrote';

suite('outside a project the dispatching session settles the evidence, and the owner covers it',
  { timeout: 300_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL });
    await sql.connect();
    const db = prismaClientFor(URL!);
    t.after(async () => {
      await db.$disconnect();
      await sql.end();
    });
    await verifyCoordinatorPgIdentity(sql);
    await sql.query(`
      TRUNCATE "task", "session", "project", "workspace", "runner", "user"
      RESTART IDENTITY CASCADE
    `);

    const prisma = db as unknown as PrismaService;
    const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
    const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
    const sessions = new SessionsService(prisma, queue, realtime);
    const tasks = new TasksService(prisma, sessions, realtime);
    const reviews = new EvidenceReviewService(prisma, sessions);
    const evidence = new TaskCompletionEvidenceService(prisma, tasks, undefined, realtime, reviews);
    const runnerApi = new RunnerApiController(
      prisma,
      queue,
      realtime,
      {} as never,
      {} as never,
      { expand: async (_owner: string, content?: string) => content } as never,
      { appendFor: async (_tx: unknown, _id: string, content?: string) => content } as never,
      undefined,
      undefined,
      tasks,
      undefined,
      sessions,
    );

    // ── the account ───────────────────────────────────────────────────────────────────────────
    const ownerId = randomUUID();
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    await db.user.create({
      data: { id: ownerId, email: `owner-${ownerId}@invalid.test`, name: 'Owner', passwordHash: 'x' },
    });
    await db.runner.create({
      data: {
        id: runnerId,
        ownerId,
        name: 'evidence-review-runner',
        tokenHash: `hash-${runnerId}`,
        status: RunnerStatus.ONLINE,
        capabilities: [],
        capabilitiesReportedAt: new Date(),
        lastHeartbeatAt: new Date(),
      },
    });
    await db.workspace.create({
      data: { id: workspaceId, ownerId, runnerId, name: 'evidence-review', enabled: true, canCreateTasks: true },
    });
    const agent = { type: CreatorType.AGENT, id: workspaceId };
    const theOwner = { type: CreatorType.USER, id: ownerId };

    /** A conversation of this account; with `taskId`, a run of that task. */
    async function conversation(title: string, fixture: SessionFixture = {}) {
      const id = randomUUID();
      const { status: word = RunStatus.AWAITING_INPUT, ...over } = fixture;
      await db.session.create({
        data: {
          id,
          ownerId,
          creatorId: ownerId,
          workspaceId,
          assignedRunnerId: runnerId,
          title,
          prompt: title,
          provider: 'claude',
          turnState: turnStateOfWord(word),
          dispatchOrigin: SessionDispatchOrigin.USER,
          numTurns: 1,
          startedAt: new Date(),
          runtimeSessionId: randomUUID(),
          ...over,
          ...(word === RunStatus.SUCCEEDED || word === RunStatus.FAILED
            ? { finishedAt: over.finishedAt ?? new Date()}
            : word === RunStatus.CANCELLED ? { finishedAt: over.finishedAt ?? new Date()} : {}),
          // A failure release carries FAILED on its turn (removal step R2), which is what reads it as one since R7.
          ...(word === RunStatus.FAILED && over.lastTurnOutcome === undefined ? { lastTurnOutcome: 'FAILED' } : {}),
        },
      });
      return id;
    }

    interface Work { taskId: string; run: string }

    /** A task the session files in no project, through the runner's own create door, and its run. */
    async function dispatched(title: string, dispatcher: string): Promise<Work> {
      const created = await tasks.create(ownerId, {
        title,
        completionCriterion: 'EVIDENCE_JUDGMENT',
        acceptanceCriteria: STANDARD,
        assigneeId: workspaceId,
        autoRunWhenReady: false,
      } as never, agent, dispatcher);
      const run = await conversation(`${title} — run`, { taskId: created.id, startsTaskWork: true });
      await seedToolCalls(db, {
          sessionId: run, name: 'Bash', toolUseId: `toolu_${run.slice(0, 8)}`,
          input: { command: 'npm test', description: 'the suite' }, isError: false,
        });
      return { taskId: created.id, run };
    }

    /** The run submits a revision quoting the task's own standard. */
    async function submit(work: Work, claim: string, key: string = randomUUID()) {
      return evidence.submit(ownerId, work.taskId, agent, {
        sourceSessionId: work.run,
        evidence: {
          claim,
          criterion: { key: uuidToBase62(work.taskId), text: STANDARD },
          checks: [{ kind: 'TOOL_CALL', ref: `toolu_${work.run.slice(0, 8)}`, command: 'npm test', succeeded: true }],
          gaps: ['the report was not opened'],
        },
        idempotencyKey: key,
      });
    }

    async function latestEvidence(taskId: string) {
      return db.taskCompletionEvidence.findFirstOrThrow({ where: { taskId }, orderBy: { revision: 'desc' } });
    }

    async function deliveredTo(sessionId: string) {
      return db.conversationTurn.findMany({
        where: { sessionId, clientTurnId: { startsWith: PREFIX } },
        orderBy: { seq: 'asc' },
      });
    }

    /** The owner's evidence card in this conversation, if any, as a client's filter finds it. */
    async function cardIn(sessionId: string, taskId: string, readAt?: Date) {
      const reader = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { id: true, taskId: true } });
      const queue = await readPendingEvidenceJudgments(db, ownerId, reader, readAt);
      return queue.pending.find((row) => row.taskId === taskId && row.ownerCard?.sessionId === sessionId)
        ?? null;
    }

    async function anywhere(taskId: string, readers: readonly string[], readAt?: Date): Promise<string[]> {
      const found: string[] = [];
      for (const reader of readers) {
        const session = await db.session.findUniqueOrThrow({ where: { id: reader }, select: { id: true, taskId: true } });
        const queue = await readPendingEvidenceJudgments(db, ownerId, session, readAt);
        if (queue.pending.some((row: PendingEvidenceJudgment) => row.taskId === taskId)) found.push(reader);
      }
      return found;
    }

    async function waitingOn(sessionId: string): Promise<number> {
      return (await countOwnerDecisionsBySession(db, ownerId, { sessionIds: [sessionId] })).get(sessionId) ?? 0;
    }

    async function status(taskId: string) {
      return (await db.task.findUniqueOrThrow({ where: { id: taskId }, select: { status: true } })).status;
    }

    /** Move a delivery back in time: the read's clock is the only clock this rule has. */
    async function age(sessionId: string, evidenceId: string, ms: number) {
      await sql.query(
        `UPDATE "conversation_turn" SET "delivered_at" = "delivered_at" - ($3 || ' milliseconds')::interval
          WHERE "session_id" = $1::uuid AND "client_turn_id" = $2`,
        [sessionId, `${PREFIX}${evidenceId}`, String(ms)],
      );
    }

    const bystander = await conversation('another conversation of the account');

    // (1) -----------------------------------------------------------------------------------------
    await t.test('(1) a session may declare EVIDENCE_JUDGMENT in no project; a write no session makes may not',
      async () => {
        const dispatcher = await conversation('files work, (1)');
        const single = await dispatched('declared from a session', dispatcher);
        const row = await db.task.findUniqueOrThrow({ where: { id: single.taskId } });
        assert.equal(row.projectId, null);
        assert.equal(row.completionCriterion, 'EVIDENCE_JUDGMENT');
        assert.equal(row.creatorSessionId, dispatcher);

        const batch = await tasks.createMany(ownerId, { tasks: [
          { title: 'batch, from a session', completionCriterion: 'EVIDENCE_JUDGMENT', acceptanceCriteria: STANDARD },
        ] } as never, agent, dispatcher);
        assert.equal(batch.length, 1);

        // The update door, on a row the session filed: EXECUTABLE to EVIDENCE_JUDGMENT, in no project.
        const executable = await tasks.create(ownerId, {
          title: 'executable first', completionCriterion: 'EXECUTABLE',
          acceptanceCommand: 'npm test', acceptanceExpectedExitCode: 0,
        } as never, agent, dispatcher);
        await tasks.update(ownerId, executable.id, {
          completionCriterion: 'EVIDENCE_JUDGMENT',
          acceptanceCommand: null,
          acceptanceExpectedExitCode: null,
          acceptanceCriteria: STANDARD,
          completionCriterionOverrideReason: 'a reviewer reads the report; no exit code says it',
        } as never, dispatcher);
        assert.equal((await db.task.findUniqueOrThrow({ where: { id: executable.id } })).completionCriterion,
          'EVIDENCE_JUDGMENT');

        // No session: nobody would be handed its evidence, so the refusal stands.
        let refusal: { code?: string; message?: string } | null = null;
        try {
          await tasks.create(ownerId, { title: 'the owner’s own', completionCriterion: 'EVIDENCE_JUDGMENT' } as never);
        } catch (error) {
          assert.ok(error instanceof BadRequestException, `expected a 400, got ${error}`);
          refusal = (error as HttpException).getResponse() as { code?: string; message?: string };
        }
        assert.equal(refusal?.code, 'EVIDENCE_JUDGMENT_REQUIRES_PROJECT');
        assert.match(refusal?.message ?? '', /filed from a session/);
      });

    // (2)–(4) ---------------------------------------------------------------------------------------
    const dispatcher = await conversation('files work and reviews it');
    const work = await dispatched('rename the September invoices', dispatcher);

    await t.test('(2) the revision is delivered to the dispatching session once, and its block says what to do',
      async () => {
        const receipt = await submit(work, 'renamed all 38 and the suite passes', 'first');
        assert.equal(receipt.revision, '1');
        const revision = await latestEvidence(work.taskId);
        const turns = await deliveredTo(dispatcher);
        assert.equal(turns.length, 1, 'one platform turn, in the dispatching session');
        const [turn] = turns;
        assert.equal(turn.clientTurnId, `${PREFIX}${revision.id}`);
        assert.equal(turn.content, '', 'nobody’s words: the block is rendered when it is handed out');
        assert.equal(turn.status, 'PENDING');
        assert.equal(turn.senderSessionId, null, 'not a message from another session');
        assert.deepEqual(await deliveredTo(work.run), [], 'the run that did the work is told nothing');

        // A retried submission replays the revision, and the delivery with it.
        await submit(work, 'renamed all 38 and the suite passes', 'first');
        assert.equal((await deliveredTo(dispatcher)).length, 1, 'a replayed submission delivers nothing new');

        // The block queued is the block handed out, read by the same function.
        const queued = (await sessions.listQueuedTurns(ownerId, dispatcher)) as unknown as Array<{
          turnId: string; content: string; authoredByOrbit?: true;
        }>;
        const listed = queued.find((each) => each.turnId === turn.id);
        assert.ok(listed, 'the queued delivery is listed');
        assert.equal(listed.authoredByOrbit, true, 'Orbit wrote it, so nothing goes back to a composer');
        const block = listed.content;
        assert.match(block, new RegExp(
          `<orbit-evidence-review task="${uuidToBase62(work.taskId)}" revision="1" run-session="${uuidToBase62(work.run)}" due-at="`,
        ));
        assert.ok(block.includes('due-at=""'), 'queued evidence has no deadline before pickup');
        assert.ok(block.includes(`What settles it (the task's acceptance criteria, first 2000 characters): ${STANDARD}`));
        assert.ok(block.includes('What the run claims: renamed all 38 and the suite passes'));
        assert.ok(block.includes('What it says it did not establish: the report was not opened'));
        assert.match(block, new RegExp(`- TOOL_CALL toolu_${work.run.slice(0, 8)}: `));
        assert.ok(block.includes(`task_evidence_decide (taskId "${uuidToBase62(work.taskId)}", evidenceRevision "1")`));
        assert.match(block, /SEND_BACK/);
        assert.match(block, /the owner decides it on their card after due-at/);
        assert.equal(await queuedConfirmationReviewContent(db, turn.clientTurnId), block);

        // What the runner's claim does: the next queued turn of the session, handed out.
        await db.session.update({ where: { id: dispatcher }, data: { turnState: 'IN_FLIGHT' } });
        const handed = await (runnerApi as unknown as {
          dequeueTurn(sessionId: string, runnerId: string, leaseGeneration: null): Promise<{ turnId: string; content?: string } | null>;
        }).dequeueTurn(dispatcher, runnerId, null);
        assert.equal(handed?.turnId, turn.id);
        assert.equal(handed?.content?.replace(/due-at="[^"]*"/, 'due-at=""'), block,
          'pickup adds the deadline to the same evidence block');

        // A failed delivery turn is re-sent as itself, and no caller may take the key.
        assert.equal(isConfirmationReviewContentTurn(turn.clientTurnId), true);
        const retry = confirmationReviewRetryTurnId(turn.clientTurnId, 'n1');
        assert.equal(retry, `${PREFIX}${revision.id}:retry:n1`);
        assert.equal(await queuedConfirmationReviewContent(db, retry!), handed?.content, 'the re-send keeps the pickup deadline');
        assert.throws(() => assertClientTurnIdNotReserved(`${PREFIX}${revision.id}`), BadRequestException);
      });

    await t.test('(3) while the dispatching session holds it, nobody is asked', async () => {
      assert.equal(await cardIn(dispatcher, work.taskId), null, 'no owner card in the dispatching session');
      assert.deepEqual(await anywhere(work.taskId, [dispatcher, bystander, work.run]), [],
        'and none in any other conversation: the revision is not broadcast');
      assert.equal(await waitingOn(dispatcher), 0);
      assert.equal(await waitingOn(bystander), 0);
      // 29 minutes on, still held.
      const almost = new Date(Date.now() + WINDOW_MS - 60_000);
      assert.equal(await cardIn(dispatcher, work.taskId, almost), null);
    });

    await t.test('(4) the dispatching session decides it; the run still cannot; CONFIRM settles the task', async () => {
      let refused: { code?: string } | null = null;
      try {
        await evidence.decide(ownerId, work.taskId, agent, {
          decidingSessionId: work.run, evidenceRevision: '1', decision: 'CONFIRM',
        });
      } catch (error) {
        assert.ok(error instanceof ForbiddenException, `expected a 403, got ${error}`);
        refused = (error as HttpException).getResponse() as { code?: string };
      }
      assert.equal(refused?.code, 'EVIDENCE_JUDGMENT_REQUIRES_INDEPENDENT_SESSION');
      assert.equal(await status(work.taskId), TaskStatus.OPEN);

      const decision = await evidence.decide(ownerId, work.taskId, agent, {
        decidingSessionId: dispatcher, evidenceRevision: '1', decision: 'CONFIRM',
      });
      assert.equal(decision.decision, 'CONFIRM');
      assert.equal(await status(work.taskId), TaskStatus.DONE, 'the reviewer’s CONFIRM settled it');
      // Even past the window, a decided revision is nobody's question.
      assert.equal(await cardIn(dispatcher, work.taskId, new Date(Date.now() + 2 * WINDOW_MS)), null);
      // And a block handed out now says so rather than asking again.
      const turn = (await deliveredTo(dispatcher))[0];
      assert.match(await queuedConfirmationReviewContent(db, turn.clientTurnId),
        /was decided CONFIRM by a session at .*\nNothing to decide; end your turn\./);
    });

    // (5) -------------------------------------------------------------------------------------------
    await t.test('(5) 30 minutes after delivery the owner’s card is drawn and counted where it was dispatched',
      async () => {
        const reviewer = await conversation('files work, then is busy elsewhere');
        const late = await dispatched('archive the August receipts', reviewer);
        await submit(late, 'archived all 51');
        const revision = await latestEvidence(late.taskId);
        assert.equal(await cardIn(reviewer, late.taskId), null, 'held at first');

        // Queue age does not start the window; pickup does.
        assert.equal(await cardIn(reviewer, late.taskId, new Date(Date.now() + 10 * WINDOW_MS)), null);
        await db.conversationTurn.updateMany({
          where: { sessionId: reviewer, clientTurnId: `${PREFIX}${revision.id}` },
          data: { deliveredAt: new Date() },
        });
        // The read's clock alone ends it: half a minute past the pickup window.
        const past = new Date(Date.now() + WINDOW_MS + 30_000);
        const card = await cardIn(reviewer, late.taskId, past);
        assert.ok(card, 'past the window the owner is asked, in the dispatching session');
        assert.deepEqual(card.ownerCard, { sessionId: reviewer, decidingSessionId: reviewer });
        assert.equal(card.independence.independent, true);
        assert.equal(card.decidability.decidable, true);
        assert.deepEqual(await anywhere(late.taskId, [bystander, late.run], past), [],
          'in that conversation and no other');

        // The badge counts it once the delivery is that old — on the same conversation, and only there.
        assert.equal(await waitingOn(reviewer), 0);
        await age(reviewer, revision.id, WINDOW_MS + 30_000);
        assert.equal(await waitingOn(reviewer), 1);
        const signals = await readOwnerDecisionSignals(db, ownerId, { sessionIds: [reviewer] });
        assert.deepEqual(signals, [{ sessionId: reviewer, projectId: null, count: 1, kind: 'EVIDENCE_DECISION' }]);
        await assertOwnerDecisionLongListMatchesShort(db, ownerId, [reviewer], ['EVIDENCE_DECISION']);
        const listed = (await sessions.list(ownerId, { view: 'open' }) as unknown as Array<{
          id: string; pendingApprovals: number; waitingKind?: string | null;
        }>).find((each) => each.id === reviewer);
        assert.equal(listed?.pendingApprovals, 1, 'the conversation’s row is lit');
        assert.equal(await waitingOn(late.run), 0);

        // The owner presses the card: the decision is the dispatching session's, and settles the task.
        await evidence.decide(ownerId, late.taskId, theOwner, {
          decidingSessionId: card.ownerCard!.decidingSessionId, evidenceRevision: '1', decision: 'CONFIRM',
        });
        assert.equal(await status(late.taskId), TaskStatus.DONE);
        assert.equal(await waitingOn(reviewer), 0, 'and the row goes dark');
      });

    await t.test('unavailable dispatchers wait, recover once, and start the window only at pickup', async () => {
      const reviewer = await conversation('temporarily unavailable', { status: RunStatus.FAILED });
      const work = await dispatched('wait for the reviewer', reviewer);
      await submit(work, 'ready');
      const revision = await latestEvidence(work.taskId);
      assert.deepEqual(await deliveredTo(reviewer), []);
      assert.deepEqual(await anywhere(work.taskId, [reviewer, work.run, bystander]), []);
      assert.equal(await waitingOn(reviewer), 0);
      assert.equal(await waitingOn(work.run), 0);
      await db.session.update({ where: { id: reviewer }, data: {
        turnState: null, finishedAt: null, retryAt: new Date(Date.now() + WINDOW_MS),
      } });
      await reviews.deliverOwedTo(reviewer);
      assert.deepEqual(await deliveredTo(reviewer), [], 'scheduled retries remain untouched');
      await db.session.update({ where: { id: reviewer }, data: { retryAt: null } });
      await Promise.all([reviews.deliverOwedTo(reviewer), reviews.deliverOwedTo(reviewer)]);
      let turns = await deliveredTo(reviewer);
      assert.equal(turns.length, 1);
      await db.conversationTurn.update({ where: { id: turns[0].id }, data: { status: 'ANSWERED' } });
      await db.session.update({ where: { id: reviewer }, data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date()} });
      assert.equal(await cardIn(reviewer, work.taskId, new Date(Date.now() + 10 * WINDOW_MS)), null);
      await db.session.update({ where: { id: reviewer }, data: { turnState: null, finishedAt: null} });
      await Promise.all([reviews.deliverOwedTo(reviewer), reviews.deliverOwedTo(reviewer)]);
      turns = await deliveredTo(reviewer);
      assert.equal(turns.length, 2, 'exactly one replacement for the drained unread turn');
      const replacement = turns.find((turn) => turn.status !== 'ANSWERED')!;
      assert.notEqual(replacement.clientTurnId, `${PREFIX}${revision.id}`);
      await db.session.update({ where: { id: reviewer }, data: { turnState: 'QUEUED' } });
      assert.equal(await cardIn(reviewer, work.taskId, new Date(Date.now() + 10 * WINDOW_MS)), null);
      assert.equal(await waitingOn(reviewer), 0);
      const takenAt = new Date();
      await db.conversationTurn.update({ where: { id: replacement.id }, data: { deliveredAt: takenAt } });
      assert.equal(await cardIn(reviewer, work.taskId, new Date(takenAt.getTime() + WINDOW_MS - 1)), null);
      assert.ok(await cardIn(reviewer, work.taskId, new Date(takenAt.getTime() + WINDOW_MS)));
      await reviews.deliverOwedTo(reviewer);
      assert.equal((await deliveredTo(reviewer)).length, 2, 'read evidence never receives a fresh window');
    });

    await t.test('repeated global recovery skips non-independent and ended reviewers before createTurn', async () => {
      const nonIndependent = await conversation('reviewer also ran its task', { status: RunStatus.FAILED });
      const ownWork = await dispatched('cannot judge its own work', nonIndependent);
      await db.session.update({ where: { id: nonIndependent }, data: { taskId: ownWork.taskId } });
      await submit(ownWork, 'ready for an independent reviewer');
      assert.equal(await reviews.deliver(ownerId, ownWork.taskId, (await latestEvidence(ownWork.taskId)).id),
        'REVIEWER_NOT_INDEPENDENT', 'the fixture is refused for independence');
      // Release the run's execution claim before making the other session live on the same task.
      await db.session.update({ where: { id: ownWork.run }, data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date()} });
      await db.session.update({ where: { id: nonIndependent }, data: { turnState: null, finishedAt: null} });

      const ended = await conversation('interrupted with a recorded end', { status: RunStatus.FAILED });
      const endedWork = await dispatched('cannot deliver after end', ended);
      await submit(endedWork, 'ready before the reviewer ended');
      await db.session.update({ where: { id: ended }, data: {
        turnState: 'ABANDONED', finishedAt: null, completedAt: new Date(),
      } });
      assert.equal(await reviews.deliver(ownerId, endedWork.taskId, (await latestEvidence(endedWork.taskId)).id),
        'REVIEWER_ENDED', 'the interrupted fixture has an actual end');

      const before = await db.conversationTurn.count();
      let sends = 0;
      const recovering = new EvidenceReviewService(prisma, {
        createTurn: async () => { sends++; throw new Error('no revision in this sweep is owed a delivery'); },
      } as unknown as SessionsService);
      await recovering.deliverOwedTo();
      await recovering.deliverOwedTo();
      assert.equal(sends, 0, 'permanent refusals do not reach the write transaction');
      assert.equal(await db.conversationTurn.count(), before, 'neither sweep writes any turn');
      assert.equal((await deliveredTo(nonIndependent)).length, 0);
      assert.equal((await deliveredTo(ended)).length, 0);
    });

    // (6) -------------------------------------------------------------------------------------------
    await t.test('(6) a dispatching session that has ended holds nothing, and one already ended is not handed it',
      async () => {
        const reviewer = await conversation('files work, then fails');
        const ended = await dispatched('reconcile the ledger', reviewer);
        await submit(ended, 'reconciled');
        assert.equal(await cardIn(reviewer, ended.taskId), null, 'held while it is open');
        await db.session.update({ where: { id: reviewer }, data: { turnState: null, finishedAt: new Date(), completedAt: new Date() } });
        const card = await cardIn(reviewer, ended.taskId);
        assert.ok(card, 'its end hands the card to the owner at once, without the window');
        assert.equal(await waitingOn(reviewer), 0, 'completed conversations have no open-session badge');

        // Ended before the revision arrives: nothing is delivered, and the owner is asked at once.
        const gone = await conversation('files work and is completed', {});
        const unheld = await dispatched('close the books', gone);
        await db.session.update({ where: { id: gone }, data: { turnState: null, finishedAt: new Date(), completedAt: new Date() } });
        const turnsBefore = await db.conversationTurn.count({ where: { sessionId: gone } });
        await submit(unheld, 'closed');
        assert.equal(await db.conversationTurn.count({ where: { sessionId: gone } }), turnsBefore,
          'nothing is filed on a conversation that has ended');
        assert.ok(await cardIn(gone, unheld.taskId), 'the card is drawn in it');
        assert.equal(await waitingOn(gone), 0, 'but a conversation filed away lights no badge');
      });

    // (7) -------------------------------------------------------------------------------------------
    await t.test('(7) with the dispatching session in Trash the card moves to the run, decided in its name',
      async () => {
        const trashed = await conversation('files work, then is deleted');
        const moved = await dispatched('rotate the staging keys', trashed);
        await submit(moved, 'rotated');
        await db.session.update({ where: { id: trashed }, data: { deletedAt: new Date() } });

        assert.equal(await cardIn(trashed, moved.taskId), null, 'no card in a conversation in Trash');
        const card = await cardIn(moved.run, moved.taskId);
        assert.ok(card, 'the card is drawn in the task’s run');
        assert.deepEqual(card.ownerCard, { sessionId: moved.run, decidingSessionId: trashed });
        assert.equal(card.independence.independent, true, 'decided as the dispatching session, which did no work');
        assert.equal(await waitingOn(moved.run), 1);
        assert.equal(await waitingOn(trashed), 0);
        await assertOwnerDecisionLongListMatchesShort(db, ownerId, [moved.run], ['EVIDENCE_DECISION']);

        // The door is unchanged: in the run's own name it is refused …
        let refused: { code?: string } | null = null;
        try {
          await evidence.decide(ownerId, moved.taskId, theOwner, {
            decidingSessionId: moved.run, evidenceRevision: '1', decision: 'CONFIRM',
          });
        } catch (error) {
          assert.ok(error instanceof ForbiddenException);
          refused = (error as HttpException).getResponse() as { code?: string };
        }
        assert.equal(refused?.code, 'EVIDENCE_JUDGMENT_REQUIRES_INDEPENDENT_SESSION');
        // … and in the name the card carries it is taken.
        await evidence.decide(ownerId, moved.taskId, theOwner, {
          decidingSessionId: card.ownerCard!.decidingSessionId, evidenceRevision: '1', decision: 'CONFIRM',
        });
        assert.equal(await status(moved.taskId), TaskStatus.DONE);
        assert.equal(await waitingOn(moved.run), 0);
      });

    await t.test('SEND_BACK survives recipient outages, recovery races and unread drains', async () => {
      for (const outage of ['FAILED', 'RETRY', 'PENDING', 'ENDED'] as const) {
        const reviewer = await conversation(`send-back reviewer ${outage}`);
        const work = await dispatched(`send-back run ${outage}`, reviewer);
        await submit(work, 'Ready.');
        await db.session.update({ where: { id: work.run }, data: {
          turnState: turnStateOfWord(outage === 'FAILED' ? RunStatus.FAILED : outage === 'PENDING' ? RunStatus.PENDING : RunStatus.AWAITING_INPUT),
          ...(outage === 'FAILED' ? { finishedAt: new Date(), lastTurnOutcome: 'FAILED' } : {}),
          retryAt: outage === 'RETRY' ? new Date(Date.now() + 3_600_000) : null,
          completedAt: outage === 'ENDED' ? new Date() : null,
        } });
        const decision = await evidence.decide(ownerId, work.taskId, agent, {
          decidingSessionId: reviewer, evidenceRevision: '1', decision: 'SEND_BACK', note: 'Show the missing counts.',
        });
        assert.equal(await status(work.taskId), 'OPEN');
        assert.equal(await cardIn(reviewer, work.taskId, new Date(Date.now() + 2 * WINDOW_MS)), null);
        const key = `evidence-send-back:v1:${decision.id}`;
        const notices = () => db.conversationTurn.findMany({
          where: { sessionId: work.run, clientTurnId: { startsWith: key } }, orderBy: { seq: 'asc' },
        });
        await reviews.deliverSendBacksOwedTo(work.run);
        if (outage === 'ENDED') {
          assert.equal((await notices()).length, 0);
          continue;
        }
        const retry = (await db.session.findUniqueOrThrow({ where: { id: work.run } })).retryAt;
        if (outage === 'RETRY') assert.ok(retry, 'delivery preserves the retry');
        if (outage === 'FAILED' || outage === 'RETRY') assert.equal((await notices()).length, 0);
        await db.session.update({ where: { id: work.run }, data: { turnState: null, finishedAt: null, retryAt: null } });
        await Promise.all([reviews.deliverSendBacksOwedTo(work.run), reviews.deliverSendBacksOwedTo()]);
        const [first] = await notices();
        assert.equal((await notices()).length, 1);
        assert.match(first.content ?? '', /Show the missing counts/);
        await db.conversationTurn.update({ where: { id: first.id }, data: { status: 'ANSWERED', answeredAt: new Date(), deliveredAt: null } });
        await Promise.all([reviews.deliverSendBacksOwedTo(), reviews.deliverSendBacksOwedTo(work.run)]);
        const turns = await notices();
        assert.equal(turns.length, 2);
        assert.equal(turns[1].clientTurnId, `${key}:retry:${first.id}`);
        assert.equal(turns[1].content, first.content);
        await db.conversationTurn.update({ where: { id: turns[1].id }, data: { status: 'ANSWERED', answeredAt: new Date(), deliveredAt: new Date() } });
        await reviews.deliverSendBacksOwedTo(work.run);
        assert.equal((await notices()).length, 2);
      }
    });

    // (8) -------------------------------------------------------------------------------------------
    await t.test('(8) a send-back leaves the task open, its note is handed to the run, and the next revision is held again',
      async () => {
        const reviewer = await conversation('files work and sends it back');
        const again = await dispatched('migrate the wiki images', reviewer);
        await submit(again, 'migrated');
        const sentBack = await evidence.decide(ownerId, again.taskId, agent, {
          decidingSessionId: reviewer, evidenceRevision: '1', decision: 'SEND_BACK',
          note: 'show the count of images before and after',
        });
        assert.equal(await status(again.taskId), TaskStatus.OPEN);
        assert.equal(await cardIn(reviewer, again.taskId, new Date(Date.now() + 2 * WINDOW_MS)), null,
          'an answered revision is nobody’s question');

        // The note is handed to the run that submitted the revision, as a platform turn of its own:
        // until 2026-10-09 it went nowhere, and a send-back read as a stall.
        const notices = await db.conversationTurn.findMany({
          where: { sessionId: again.run, clientTurnId: `evidence-send-back:v1:${sentBack.id}` },
        });
        assert.equal(notices.length, 1, 'the run was handed the reason its evidence came back');
        const [notice] = notices;
        assert.equal(notice.status, 'PENDING');
        assert.equal(notice.senderSessionId, null, 'the platform’s words, not another session’s');
        assert.match(notice.content ?? '', new RegExp(
          `<orbit-evidence-send-back task="${uuidToBase62(again.taskId)}" revision="1" from-session="${uuidToBase62(reviewer)}" from-mode="auto">`,
        ));
        assert.match(notice.content ?? '', /sent back by the session that reviewed it/);
        assert.ok((notice.content ?? '').includes('show the count of images before and after'));
        assert.ok((notice.content ?? '').includes('the task “migrate the wiki images”'));
        assert.throws(() => assertClientTurnIdNotReserved(notice.clientTurnId), BadRequestException,
          'no caller takes the delivery’s key');

        // And the decision is on the revision for any session to read, note included.
        const [listed] = await evidence.list(ownerId, again.taskId);
        assert.equal(listed.decision?.decision, 'SEND_BACK');
        assert.equal(listed.decision?.note, 'show the count of images before and after');
        assert.equal(listed.decision?.decidedByType, CreatorType.AGENT);

        await submit(again, 'migrated: 412 before, 412 after');
        const second = await latestEvidence(again.taskId);
        assert.equal(second.revision, 2n);
        const turns = await deliveredTo(reviewer);
        assert.deepEqual(turns.map((turn) => turn.clientTurnId).sort(),
          [`${PREFIX}${(await db.taskCompletionEvidence.findFirstOrThrow({
            where: { taskId: again.taskId, revision: 1n },
          })).id}`, `${PREFIX}${second.id}`].sort(), 'each revision is delivered on its own turn');
        assert.equal(await cardIn(reviewer, again.taskId), null, 'and the new one is held again');
        // The first revision's block, handed out now, points at the newer one.
        assert.match(await queuedConfirmationReviewContent(db, turns[0].clientTurnId),
          /has submitted revision 2 since this one/);
      });

    /** The press the owner makes on a card from the app: the user door, with no session header. */
    const inTheApp = { door: 'USER' as const, userId: ownerId };

    /** Refused by the door's independence rule, and nothing written. */
    async function refusedAsTheRun(
      taskId: string,
      run: string,
      principal?: { door: 'USER'; userId: string; actingSessionId?: string },
    ) {
      let refused: { code?: string } | null = null;
      try {
        await evidence.decide(ownerId, taskId, principal ? theOwner : agent, {
          decidingSessionId: run, evidenceRevision: '1', decision: 'CONFIRM',
        }, principal);
      } catch (error) {
        assert.ok(error instanceof ForbiddenException, `expected a 403, got ${error}`);
        refused = (error as HttpException).getResponse() as { code?: string };
      }
      assert.equal(refused?.code, 'EVIDENCE_JUDGMENT_REQUIRES_INDEPENDENT_SESSION');
      assert.equal(await db.taskEvidenceDecision.count({ where: { taskId } }), 0, 'nothing was written');
    }

    // (9) -------------------------------------------------------------------------------------------
    await t.test('(9) a task in no project that no session dispatched: its card is in its run, and the owner settles it there',
      async () => {
        // As the population that already exists: written to the table, filed from no session.
        const taskId = randomUUID();
        await db.task.create({
          data: {
            id: taskId, ownerId, title: 'the owner’s standalone task', creatorType: CreatorType.USER,
            creatorId: ownerId, assigneeId: workspaceId, status: TaskStatus.IN_PROGRESS,
            completionCriterion: 'EVIDENCE_JUDGMENT', acceptanceCriteria: STANDARD,
          },
        });
        const run = await conversation('standalone run', { taskId, startsTaskWork: true });
        await seedToolCalls(db, {
            sessionId: run, name: 'Bash', toolUseId: `toolu_${run.slice(0, 8)}`,
            input: { command: 'npm test', description: 'the suite' }, isError: false,
          });
        const turnsBefore = await db.conversationTurn.count({ where: { clientTurnId: { startsWith: PREFIX } } });
        await submit({ taskId, run }, 'done');
        assert.equal(await db.conversationTurn.count({ where: { clientTurnId: { startsWith: PREFIX } } }), turnsBefore,
          'nobody is handed it: there is no dispatching session to hand it to');

        // Nobody holds it, so the owner is asked at once — in the run, the one conversation it has.
        const card = await cardIn(run, taskId);
        assert.ok(card, 'the owner card is drawn in the task’s run');
        assert.deepEqual(card.ownerCard, { sessionId: run, decidingSessionId: run });
        assert.equal(card.independence.independent, true);
        assert.deepEqual(await anywhere(taskId, [bystander]), [], 'and in no other conversation');
        assert.equal(await waitingOn(run), 1, 'counted where it is drawn');
        await assertOwnerDecisionLongListMatchesShort(db, ownerId, [run], ['EVIDENCE_DECISION']);

        // Only the owner's own press is taken from the run: not an agent's, and not one carrying a
        // session header.
        await refusedAsTheRun(taskId, run);
        await refusedAsTheRun(taskId, run, { ...inTheApp, actingSessionId: bystander });
        await evidence.decide(ownerId, taskId, theOwner, {
          decidingSessionId: run, evidenceRevision: '1', decision: 'CONFIRM',
        }, inTheApp);
        assert.equal(await status(taskId), TaskStatus.DONE, 'the owner’s press in the run settled it');
        assert.equal(await waitingOn(run), 0);
      });

    // (10) ------------------------------------------------------------------------------------------
    await t.test('(10) a dispatching session deleted for good: the card is in the run, counted, and the owner settles it',
      async () => {
        const gone = await conversation('files work, then is deleted for good');
        const orphan = await dispatched('back up the photo library', gone);
        await submit(orphan, 'backed up 3,102 photos');
        const revision = await latestEvidence(orphan.taskId);
        assert.equal((await deliveredTo(gone)).length, 1, 'delivered while the session existed');
        assert.equal(await cardIn(orphan.run, orphan.taskId), null, 'and held by it');

        // Trash, then Delete permanently: the session row goes, and `creator_session_id` with it.
        await db.session.update({ where: { id: gone }, data: { deletedAt: new Date() } });
        await sessions.purge(ownerId, gone);
        assert.equal(await db.session.count({ where: { id: gone } }), 0);
        assert.equal((await db.task.findUniqueOrThrow({ where: { id: orphan.taskId } })).creatorSessionId, null);

        // At once — no 30 minutes: there is nobody left to hold it.
        const card = await cardIn(orphan.run, orphan.taskId);
        assert.ok(card, 'the owner card is drawn in the task’s run');
        assert.deepEqual(card.ownerCard, { sessionId: orphan.run, decidingSessionId: orphan.run });
        assert.equal(card.evidenceRevision, revision.revision.toString());
        assert.deepEqual(await anywhere(orphan.taskId, [bystander]), [], 'and in no other conversation');
        assert.equal(await waitingOn(orphan.run), 1, 'counted in needs-you where it is drawn');
        const signals = await readOwnerDecisionSignals(db, ownerId, { sessionIds: [orphan.run] });
        assert.deepEqual(signals, [{ sessionId: orphan.run, projectId: null, count: 1, kind: 'EVIDENCE_DECISION' }]);
        await assertOwnerDecisionLongListMatchesShort(db, ownerId, [orphan.run], ['EVIDENCE_DECISION']);

        // The press: the owner's, from the app, in the run — taken; the run's own, refused.
        await refusedAsTheRun(orphan.taskId, orphan.run);
        await evidence.decide(ownerId, orphan.taskId, theOwner, {
          decidingSessionId: card.ownerCard!.decidingSessionId, evidenceRevision: '1', decision: 'CONFIRM',
        }, inTheApp);
        assert.equal(await status(orphan.taskId), TaskStatus.DONE, 'the owner’s press settled it');
        assert.equal(await waitingOn(orphan.run), 0, 'and the row goes dark');
      });

    /** A read by more sessions than the statements bind (`ownerDecisionSessionScope`): `asked`, and strangers. */
    const longList = (asked: readonly string[]) =>
      [...Array.from({ length: OWNER_DECISION_SQL_SESSION_ID_LIMIT }, () => randomUUID()), ...asked];

    await t.test('a long list of sessions draws each card where the account-wide read draws it, and nowhere else', async () => {
      const mine = new Set<string>();
      const sessionsOf: string[] = [];
      const waiting = async (title: string, dispatcher: string) => {
        const work = await dispatched(title, dispatcher);
        await submit(work, 'done');
        // Read by its reviewer longer ago than the window, so the owner is asked.
        await db.conversationTurn.updateMany({
          where: { sessionId: dispatcher, clientTurnId: { startsWith: PREFIX } }, data: { deliveredAt: new Date(Date.now() - 2 * WINDOW_MS) },
        });
        mine.add(work.taskId);
        sessionsOf.push(dispatcher, work.run);
        return work;
      };
      const live = await conversation('placement: live');
      const filed = await waiting('placement, open', live);
      const started = await waiting('placement, in progress', live);
      await db.task.update({ where: { id: started.taskId }, data: { status: TaskStatus.IN_PROGRESS } });
      const trashed = await conversation('placement: to Trash');
      const moved = await waiting('placement, dispatcher in Trash', trashed);
      await db.session.update({ where: { id: trashed }, data: { deletedAt: new Date() } });
      const gone = await conversation('placement: deleted for good');
      const orphan = await waiting('placement, no dispatcher', gone);
      await db.session.update({ where: { id: gone }, data: { deletedAt: new Date() } });
      await sessions.purge(ownerId, gone);

      const now = new Date();
      const of = (cards: Awaited<ReturnType<typeof evidenceCardsOutsideProjects>>) =>
        cards.filter((card) => mine.has(card.taskId)).sort((a, b) => a.taskId.localeCompare(b.taskId));
      // No ids: every card of the account, placed by `ownerEvidenceCard` alone.
      const account = of(await evidenceCardsOutsideProjects(db, ownerId, now));
      assert.deepEqual(new Map(account.map((card) => [card.taskId, card.sessionId])), new Map([
        [filed.taskId, live], [started.taskId, live], [moved.taskId, moved.run], [orphan.taskId, orphan.run],
      ].sort(([a], [b]) => a.localeCompare(b)) as Array<[string, string]>));
      assert.deepEqual(of(await evidenceCardsOutsideProjects(db, ownerId, now, longList(sessionsOf))), account);
      for (const each of sessionsOf) {
        assert.deepEqual(await evidenceCardsOutsideProjects(db, ownerId, now, longList([each])),
          account.filter((card) => card.sessionId === each), 'one of them: its own cards, and no other');
      }

      // A card that moves while a long list is read: the dispatcher goes to Trash between the two statements.
      const during = (write: () => Promise<unknown>) => new Proxy(db, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (key !== '$queryRaw') return typeof value === 'function' ? value.bind(target) : value;
          return async (...args: unknown[]) => {
            const rows = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
            await write();
            return rows;
          };
        },
      });
      const trash = (deletedAt: Date | null) => () => db.session.update({ where: { id: live }, data: { deletedAt } });
      const moving = (asked: string[]) => evidenceCardsOutsideProjects(during(trash(now)), ownerId, now, longList(asked));
      assert.deepEqual(await moving([live]), [], 'it is not reported for the run, which was not asked about');
      await trash(null)();
      assert.deepEqual((await moving([live, filed.run])).map((card) => [card.taskId, card.sessionId]), [[filed.taskId, filed.run]],
        'asked about both, it is in the run');
      await trash(null)();
    });

    // (11) ----------------------------------------------------------------------------------------
    await t.test('(11) a dispatching session running a turn is handed the revision inside it, as a steer',
      async () => {
        const routing = [SESSION_CURRENT_WORK_ROUTING_V1];
        await db.runner.update({ where: { id: runnerId }, data: { capabilities: routing, capabilitiesReportedAt: new Date() } });
        const busy = await conversation('watching the work it filed, (11)', { status: RunStatus.RUNNING });
        const running = await db.conversationTurn.create({
          data: {
            sessionId: busy, seq: 2, clientTurnId: 'watching-the-tasks', kind: 'message', content: 'watch them',
            status: 'IN_FLIGHT', deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 120_000),
          },
        });
        const watched = await dispatched('compact the thumbnails', busy);
        await submit(watched, 'compacted 9,400 thumbnails');
        const revision = await latestEvidence(watched.taskId);

        const [steer] = await deliveredTo(busy);
        assert.equal(steer.clientTurnId, `${PREFIX}${revision.id}`);
        assert.equal(steer.kind, 'steer', 'written into the running turn, not queued behind it');
        assert.equal(steer.sendIntent, 'CURRENT_WORK');
        assert.equal(steer.targetTurnId, running.id);
        assert.equal(await cardIn(busy, watched.taskId), null, 'held: the owner is not asked');

        const handed = await (runnerApi as unknown as {
          dequeueTurn(sessionId: string, runnerId: string, leaseGeneration: null, acceptsSteer: boolean,
            declaredCapabilities: readonly string[]): Promise<{ turnId: string; kind: string; content?: string } | null>;
        }).dequeueTurn(busy, runnerId, null, true, routing);
        assert.equal(handed?.turnId, steer.id);
        assert.equal(handed?.kind, 'steer');
        assert.equal(handed?.content, await queuedConfirmationReviewContent(db, steer.clientTurnId),
          'the steer carries the review block');
        assert.match(handed?.content ?? '', /<orbit-evidence-review task=/);
      });
  });
