/**
 * OWNER_CONFIRMED end to end against real PostgreSQL: the account owner's own decision is what
 * settles the task, no agent session can make it, a send-back is delivered as the next message of
 * the same session, and a run waiting on its owner is counted on the session its card is drawn in.
 *
 * In the order a task lives through them:
 *
 *   (1) migration 0267 — the label, the two tables, and the DONE fence's new lane;
 *   (2) the label is declarable inside a project and outside one, through the real create door;
 *   (3) the fence refuses DONE until the owner's NEWEST decision is a CONFIRM, the table refuses a
 *       decision the owner did not make, and deleting the task still takes its rows with it;
 *   (4) an agent session is refused at both doors, and nothing is written;
 *   (5) a direct DONE is still refused, and names who settles this task;
 *   (6) the owner confirms a task that never ran — a record — and DONE is derived, in a project or
 *       in none; this is (4)'s call without the session, which is what makes (4) mean anything;
 *   (7) a run that DECLARES its work finished — `task_request_confirmation`, the only thing that
 *       asks — and ends its turn asks the owner, and the session is counted as waiting for
 *       confirmation; a turn that failed asks nobody;
 *  (7b) the question follows the declaration and the run: an undeclared pause asks nobody, a
 *       declared run with a follow-up queued or a job of its own in flight is asked about nobody
 *       until it stops, one declaration buys one question, and a fresh one buys the next;
 *  (7c) a declaration is taken only from the task's own run, only inside a turn, and only for a task
 *       that declares this criterion and has not settled;
 *   (8) a send-back needs a reason, files it as the next message of that session, and leaves the
 *       task open and no longer waiting;
 *   (9) the next turn that declares asks again, and an answer to the report it replaced is refused;
 *  (10) the owner confirms the new report: DONE, the session goes dark, and both decisions stay;
 *  (11) in an Automatic project a run's request goes to the coordinator first, and while it is
 *       under review the run's row stays as dark as the coordinator's does
 *       (docs/owner-confirmation-review-contract.md §5 N1, N3).
 *
 * Every task above is filed from no session, so it has no reviewer (contract §1 S2) and the rows
 * light exactly as they did before reviews existed — which is what (1)–(10) still pin. Reviews have
 * their own spec, `owner-confirmation-review.pg.spec.ts`.
 *
 * Destructive: it truncates. COORDINATOR_PG_URL must name the disposable guarded database with
 * current migrations applied.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  type HttpException,
} from '@nestjs/common';
import {
  CreatorType,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';
import { RunEventType, RunStatus as SharedRunStatus } from '@orbit/shared';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import {
  countOwnerDecisionsBySession,
  readOwnerDecisionsBySession,
  sessionWaitingKind,
} from '../projects/owner-decision-signal';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { RunnerTaskOwnerConfirmationController } from '../runner-api/runner-task-owner-confirmation.controller';
import { SessionsService } from '../sessions/sessions.service';
import type { CreateTaskDto, DecideOwnerConfirmationDto, UpdateTaskDto } from './dto';
import { OwnerConfirmationReviewService } from './owner-confirmation-review.service';
import { TaskOwnerConfirmationController } from './task-owner-confirmation.controller';
import { TaskOwnerConfirmationService } from './task-owner-confirmation.service';
import { TasksService } from './tasks.service';
import '../test-support/dequeue-under-lease';
import { wordOf } from '../test-support/session-word';

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

const FIRST_REPORT = 'Done. 38 invoices are renamed and filed under finance/2026-09/.';
const SECOND_REPORT = 'Filled in the Aliyun amount from the bank statement and re-totalled summary.csv.';
const THIRD_REPORT = 'The suite is still running; I will pick it up when it reports back.';
const LAST_REPORT = 'The suite passed and both missing days are backfilled — ready for your sign-off.';
const REASON = 'The Aliyun invoice from 09-17 still needs its amount — take it from the bank statement.';

interface RefusalBody {
  code?: string;
  criterion?: string;
  requiredAction?: string;
  message?: string;
}

/** The body an HTTP exception carries, asserting which exception it was. */
async function refusedWith(
  call: Promise<unknown>,
  kind: typeof ForbiddenException | typeof ConflictException | typeof BadRequestException,
): Promise<RefusalBody> {
  try {
    await call;
  } catch (error) {
    assert.ok(error instanceof kind, `expected ${kind.name}, got ${error}`);
    return (error as HttpException).getResponse() as RefusalBody;
  }
  assert.fail(`expected ${kind.name}, but the call was accepted`);
}

suite('OWNER_CONFIRMED: the owner settles it, no session can, and a send-back goes back to the run',
  async (t) => {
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
    const reviews = new OwnerConfirmationReviewService(prisma, sessions, realtime);
    const confirmations = new TaskOwnerConfirmationService(prisma, sessions, tasks, realtime, reviews);
    const userDoor = new TaskOwnerConfirmationController(confirmations);
    const runnerDoor = new RunnerTaskOwnerConfirmationController(confirmations, reviews);
    const runnerApi = new RunnerApiController(
      prisma,
      queue,
      realtime,
      {} as never,
      {} as never,
      {} as never,
      { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
      undefined,
      undefined,
      tasks,
    );

    // ── the account and its two kinds of caller ────────────────────────────────────────────────
    const ownerId = randomUUID();
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    const projectId = randomUUID();
    const coordinatorSessionId = randomUUID();
    await db.user.create({
      data: { id: ownerId, email: `owner-${ownerId}@invalid.test`, name: 'Owner', passwordHash: 'x' },
    });
    await db.runner.create({
      data: {
        id: runnerId,
        ownerId,
        name: 'owner-confirmation-runner',
        tokenHash: `hash-${runnerId}`,
        status: RunnerStatus.ONLINE,
        capabilities: [],
        capabilitiesReportedAt: new Date(),
      },
    });
    await db.workspace.create({
      data: { id: workspaceId, ownerId, runnerId, name: 'owner-confirmation', enabled: true },
    });
    await db.project.create({ data: { id: projectId, ownerId, title: 'finance-ops' } });
    // An agent session of this same owner that executes no task — the shape a coordinator has.
    await db.session.create({
      data: {
        id: coordinatorSessionId,
        ownerId,
        creatorId: ownerId,
        taskId: null,
        workspaceId,
        assignedRunnerId: runnerId,
        title: 'the project coordinator',
        prompt: 'read the ledger and decide',
        provider: 'claude',
        turnState: null,
        dispatchOrigin: SessionDispatchOrigin.USER,
        startsTaskWork: false,
      },
    });
    const runner = await db.runner.findUniqueOrThrow({ where: { id: runnerId } });
    const owner = { userId: ownerId, ownerId: ownerId, actorId: ownerId, email: `owner-${ownerId}@invalid.test` };

    const statusOf = async (taskId: string): Promise<string> => (await sql.query<{ status: string }>(
      'SELECT "status" FROM "task" WHERE "id" = $1', [taskId],
    )).rows[0].status;
    const decisionsOf = async (taskId: string): Promise<number> => Number((await sql.query<{ n: string }>(
      'SELECT count(*) AS n FROM "task_owner_decision" WHERE "task_id" = $1', [taskId],
    )).rows[0].n);
    const turnsOf = async (sessionId: string): Promise<number> => Number((await sql.query<{ n: string }>(
      'SELECT count(*) AS n FROM "conversation_turn" WHERE "session_id" = $1', [sessionId],
    )).rows[0].n);
    const decide = (dto: Partial<DecideOwnerConfirmationDto>) => dto as DecideOwnerConfirmationDto;

    // (1) -----------------------------------------------------------------------------------------
    await t.test('migration 0267 adds the label, the two tables and the fence lane', async () => {
      const labels = (await sql.query<{ label: string }>(
        `SELECT unnest(enum_range(NULL::"task_completion_criterion"))::text AS label`,
      )).rows.map((row) => row.label);
      assert.deepEqual(labels, ['EXECUTABLE', 'VERIFICATION', 'EVIDENCE_JUDGMENT', 'OWNER_CONFIRMED']);
      const tables = (await sql.query<{ request: string | null; decision: string | null }>(
        `SELECT to_regclass('task_owner_confirmation_request')::text AS request,
                to_regclass('task_owner_decision')::text AS decision`,
      )).rows[0];
      assert.equal(tables.request, 'task_owner_confirmation_request');
      assert.equal(tables.decision, 'task_owner_decision');
      const fence = (await sql.query<{ src: string }>(
        `SELECT prosrc AS src FROM pg_proc WHERE proname = 'task_done_canonical_writer_fence'`,
      )).rows[0].src;
      assert.match(fence, /'OWNER_CONFIRMED'::"task_completion_criterion"/u);
      assert.match(fence, /FROM "task_owner_decision" decided/u);
      // The lanes before it are still there: CREATE OR REPLACE restated them.
      assert.match(fence, /'EVIDENCE_JUDGMENT'::"task_completion_criterion"/u);
      assert.match(fence, /'EXECUTABLE'::"task_completion_criterion"/u);
    });

    // (2) -----------------------------------------------------------------------------------------
    let recordTaskId = '';
    let projectTaskId = '';
    await t.test('OWNER_CONFIRMED is declarable in a project and in none, through the create door',
      async () => {
        const record = await tasks.create(ownerId, {
          title: 'Archive the September invoices',
          completionCriterion: 'OWNER_CONFIRMED',
          autoRunWhenReady: false,
        } as CreateTaskDto);
        const inProject = await tasks.create(ownerId, {
          title: 'Sign off the Q3 vendor review',
          projectId,
          completionCriterion: 'OWNER_CONFIRMED',
          autoRunWhenReady: false,
        } as CreateTaskDto);
        recordTaskId = record.id;
        projectTaskId = inProject.id;
        for (const [taskId, project] of [[recordTaskId, null], [projectTaskId, projectId]] as const) {
          const row = (await sql.query<{ criterion: string; policy: string; project: string | null }>(
            `SELECT "completion_criterion"::text AS criterion, "completion_policy"::text AS policy,
                    "project_id" AS project
               FROM "task" WHERE "id" = $1`,
            [taskId],
          )).rows[0];
          assert.deepEqual(row, { criterion: 'OWNER_CONFIRMED', policy: 'MANUAL', project });
          assert.equal(await statusOf(taskId), 'OPEN');
        }
        // A declaration with a command attached is still refused: the criterion takes none.
        await assert.rejects(tasks.create(ownerId, {
          title: 'not a valid declaration',
          completionCriterion: 'OWNER_CONFIRMED',
          acceptanceCommand: 'true',
          acceptanceExpectedExitCode: 0,
        } as CreateTaskDto), /OWNER_CONFIRMED cannot also declare executable acceptance/u);
      });

    // (3) -----------------------------------------------------------------------------------------
    await t.test('the fence refuses DONE until the owner\'s newest decision is a CONFIRM', async () => {
      const scratchId = randomUUID();
      await db.task.create({
        data: {
          id: scratchId,
          ownerId,
          title: 'a task the fence is asked about directly',
          creatorType: CreatorType.USER,
          creatorId: ownerId,
          status: TaskStatus.OPEN,
          completionCriterion: 'OWNER_CONFIRMED',
          autoRunWhenReady: false,
        },
      });
      const done = () => sql.query(`UPDATE "task" SET "status" = 'DONE' WHERE "id" = $1`, [scratchId]);
      const request = async (): Promise<string> => {
        const id = randomUUID();
        await sql.query(
          `INSERT INTO "task_owner_confirmation_request" ("id", "task_id", "owner_id", "session_id", "turn_id")
           VALUES ($1, $2, $3, $4, $5)`,
          [id, scratchId, ownerId, randomUUID(), randomUUID()],
        );
        return id;
      };
      const decision = (
        requestId: string | null,
        value: 'CONFIRM' | 'SEND_BACK',
        secondsAgo: number,
        over: { note?: string | null; byType?: string; byId?: string } = {},
      ) => sql.query(
        `INSERT INTO "task_owner_decision"
           ("id", "task_id", "owner_id", "request_id", "decision", "note", "decided_at",
            "decided_by_type", "decided_by_id")
         VALUES ($1, $2, $3, $4, $5::"task_owner_decision_value", $6,
                 now() - make_interval(secs => $7), $8::"creator_type", $9)`,
        [randomUUID(), scratchId, ownerId, requestId, value, over.note ?? null, secondsAgo,
          over.byType ?? 'USER', over.byId ?? ownerId],
      );

      await assert.rejects(done(), /TASK_DONE_CANONICAL_FACT_REQUIRED/u, 'no decision at all');
      // Only the owner, and a send-back only with a reason and a report it answers.
      const first = await request();
      await assert.rejects(decision(first, 'CONFIRM', 3, { byType: 'AGENT' }), /task_owner_decision_by_owner/u);
      await assert.rejects(decision(first, 'CONFIRM', 3, { byId: randomUUID() }), /task_owner_decision_by_owner/u);
      await assert.rejects(decision(first, 'SEND_BACK', 3), /task_owner_decision_send_back_shape/u);
      await assert.rejects(decision(null, 'SEND_BACK', 3, { note: REASON }), /task_owner_decision_send_back_shape/u);
      await assert.rejects(decision(first, 'CONFIRM', 3, { note: '   ' }), /task_owner_decision_note_nonblank/u);
      assert.equal(await decisionsOf(scratchId), 0, 'every refused decision wrote nothing');

      // A CONFIRM that a later SEND_BACK overruled is not the owner's word any more.
      await decision(first, 'CONFIRM', 3);
      const second = await request();
      await decision(second, 'SEND_BACK', 2, { note: REASON });
      await assert.rejects(done(), /TASK_DONE_CANONICAL_FACT_REQUIRED/u, 'the newest decision is a SEND_BACK');
      assert.equal(await statusOf(scratchId), 'OPEN');

      await decision(null, 'CONFIRM', 1);
      await done();
      assert.equal(await statusOf(scratchId), 'DONE', 'the newest decision is a CONFIRM');

      // A request is RESTRICTed under its decision, and deleting the task still takes both.
      await sql.query('DELETE FROM "task" WHERE "id" = $1', [scratchId]);
      const left = (await sql.query<{ requests: string; decisions: string }>(
        `SELECT (SELECT count(*) FROM "task_owner_confirmation_request" WHERE "task_id" = $1) AS requests,
                (SELECT count(*) FROM "task_owner_decision" WHERE "task_id" = $1) AS decisions`,
        [scratchId],
      )).rows[0];
      assert.deepEqual(left, { requests: '0', decisions: '0' });
    });

    // (4) -----------------------------------------------------------------------------------------
    await t.test('an agent session cannot confirm, at either door, and nothing is written', async () => {
      const overRunner = await refusedWith(
        runnerDoor.decide(runner, recordTaskId, coordinatorSessionId, decide({ decision: 'CONFIRM' })),
        ForbiddenException,
      );
      assert.equal(overRunner.code, 'OWNER_CONFIRMATION_REQUIRES_ACCOUNT_OWNER');
      assert.equal(overRunner.requiredAction, 'HAVE_THE_ACCOUNT_OWNER_CONFIRM_IN_THE_APP');
      // The owner's own credential in an agent's hands is still an agent deciding.
      const withHeader = await refusedWith(
        userDoor.decide(owner, recordTaskId, coordinatorSessionId, decide({ decision: 'CONFIRM' })),
        ForbiddenException,
      );
      assert.equal(withHeader.code, 'OWNER_CONFIRMATION_REQUIRES_ACCOUNT_OWNER');
      const sendBack = await refusedWith(
        runnerDoor.decide(runner, recordTaskId, coordinatorSessionId, decide({ decision: 'SEND_BACK', note: REASON })),
        ForbiddenException,
      );
      assert.equal(sendBack.code, 'OWNER_CONFIRMATION_REQUIRES_ACCOUNT_OWNER');
      assert.equal(await decisionsOf(recordTaskId), 0, 'a refused decision writes no row');
      assert.equal(await statusOf(recordTaskId), 'OPEN', 'and settles nothing');
    });

    // (5) -----------------------------------------------------------------------------------------
    await t.test('a direct DONE is still refused, and says the owner confirms it in the app', async () => {
      for (const actingSessionId of [undefined, coordinatorSessionId]) {
        const body = await refusedWith(
          tasks.update(ownerId, recordTaskId, { status: TaskStatus.DONE } as unknown as UpdateTaskDto, actingSessionId),
          ForbiddenException,
        );
        assert.equal(body.code, 'DIRECT_TASK_DONE_REFUSED');
        assert.equal(body.criterion, 'OWNER_CONFIRMED');
        assert.equal(body.requiredAction, 'HAVE_THE_ACCOUNT_OWNER_CONFIRM_IN_THE_APP');
        assert.match(body.message ?? '', /only the account owner can settle this task/u);
      }
      assert.equal(await statusOf(recordTaskId), 'OPEN');
    });

    // (6) -----------------------------------------------------------------------------------------
    await t.test('the owner confirms a task that never ran, and DONE is derived — in no project and in one',
      async () => {
        for (const taskId of [recordTaskId, projectTaskId]) {
          assert.equal((await confirmations.read(ownerId, taskId)).waiting, null, 'no run is waiting');
          const receipt = await userDoor.decide(owner, taskId, undefined, decide({ decision: 'CONFIRM' }));
          assert.equal(receipt.decision, 'CONFIRM');
          assert.equal(receipt.requestId, null, 'it answered no run');
          assert.equal(receipt.completed, true);
          assert.equal(await statusOf(taskId), 'DONE', 'read from the row, not from the receipt');
          const row = (await sql.query<{ decision: string; by_type: string; by_id: string; request: string | null }>(
            `SELECT "decision"::text AS decision, "decided_by_type"::text AS by_type,
                    "decided_by_id" AS by_id, "request_id" AS request
               FROM "task_owner_decision" WHERE "task_id" = $1`,
            [taskId],
          )).rows;
          assert.deepEqual(row, [{ decision: 'CONFIRM', by_type: 'USER', by_id: ownerId, request: null }]);
          const again = await refusedWith(
            userDoor.decide(owner, taskId, undefined, decide({ decision: 'CONFIRM' })),
            ConflictException,
          );
          assert.equal(again.code, 'OWNER_CONFIRMATION_TASK_SETTLED');
        }
      });

    // ── a task that runs ───────────────────────────────────────────────────────────────────────
    const runTaskId = randomUUID();
    const runSessionId = randomUUID();
    const firstTurnId = randomUUID();
    await db.task.create({
      data: {
        id: runTaskId,
        ownerId,
        title: '整理 9 月发票并归档',
        creatorType: CreatorType.USER,
        creatorId: ownerId,
        assigneeId: workspaceId,
        status: TaskStatus.OPEN,
        completionCriterion: 'OWNER_CONFIRMED',
        acceptanceCriteria: 'Every September invoice is filed under finance/2026-09/.',
        autoRunWhenReady: false,
      },
    });
    await db.session.create({
      data: {
        id: runSessionId,
        ownerId,
        creatorId: ownerId,
        taskId: runTaskId,
        workspaceId,
        assignedRunnerId: runnerId,
        title: '整理 9 月发票并归档',
        prompt: 'file the September invoices',
        provider: 'claude',
        turnState: 'IN_FLIGHT',
        dispatchOrigin: SessionDispatchOrigin.USER,
        startsTaskWork: true,
        startedAt: new Date(),
      },
    });
    /** One turn of the run: the message is being worked on, and the engine says what it did. */
    const runTurn = async (turnId: string, seq: number, report: string) => {
      await db.conversationTurn.upsert({
        where: { id: turnId },
        create: {
          id: turnId,
          sessionId: runSessionId,
          seq,
          clientTurnId: `message:${turnId}`,
          kind: 'message',
          content: 'file the September invoices',
          status: 'IN_FLIGHT',
          // `dequeueTurn` marks the turn delivered in the same UPDATE that claims it, and
          // `turnComplete`'s idempotency ack matches on `delivered_at IS NOT NULL`: a claimed
          // turn that was never delivered is not a state the runner door produces, and its
          // completion is discarded whole — the run would never be asked about.
          deliveredAt: new Date(),
        },
        update: { status: 'IN_FLIGHT', deliveredAt: new Date() },
      });
      await db.session.update({ where: { id: runSessionId }, data: { turnState: 'IN_FLIGHT' } });
      await db.runEvent.create({
        data: { sessionId: runSessionId, seq, type: 'assistant', payload: { text: report }, turnId },
      });
    };
    const waitingOn = async (sessionId: string) =>
      (await countOwnerDecisionsBySession(db, ownerId, { sessionIds: [sessionId, coordinatorSessionId] }))
        .get(sessionId) ?? 0;
    let firstRequestId = '';
    /** The session (7b) runs its own declared task in, which (7c) reaches from the outside. */
    let busySessionId = '';

    // (7) -----------------------------------------------------------------------------------------
    await t.test('a run that declares its work finished and ends its turn asks the owner, on its own session', async () => {
      await runTurn(firstTurnId, 1, FIRST_REPORT);
      assert.equal((await confirmations.read(ownerId, runTaskId)).waiting, null, 'nothing asked yet');
      assert.equal(await waitingOn(runSessionId), 0);

      // The declaration, from the task's own run, in the turn that did the work — the only thing
      // that makes the owner's card a statement by the run rather than an inference from silence.
      const declared = await runnerDoor.claim(runner, runTaskId, runSessionId);
      assert.equal(declared.alreadyDeclared, false, 'this call wrote the declaration');
      assert.equal(declared.sessionId, runSessionId);
      assert.equal(declared.turnId, firstTurnId, 'declared in the turn that is in flight');
      assert.equal((await confirmations.read(ownerId, runTaskId)).waiting, null,
        'declaring asks nothing by itself');

      await runnerApi.turnComplete({ id: runnerId }, runSessionId, {
        turnId: firstTurnId,
        status: SharedRunStatus.SUCCEEDED,
      } as never);

      const view = await confirmations.read(ownerId, runTaskId);
      assert.ok(view.waiting, 'the successful turn is now waiting on the owner');
      assert.equal(view.waiting.sessionId, runSessionId);
      assert.equal(view.waiting.report?.text, FIRST_REPORT, 'with what the run said');
      firstRequestId = view.waiting.requestId;
      assert.equal(await statusOf(runTaskId), 'OPEN', 'asking is not concluding');

      // Counted on the task's own session — not on a coordinator, and in no project.
      assert.equal(await waitingOn(runSessionId), 1);
      const bySession = await readOwnerDecisionsBySession(db, ownerId, { sessionIds: [runSessionId, coordinatorSessionId] });
      assert.equal(bySession.has(coordinatorSessionId), false);
      assert.equal(sessionWaitingKind(0, bySession.get(runSessionId)), 'OWNER_CONFIRMATION');
      assert.equal(sessionWaitingKind(1, bySession.get(runSessionId)), null,
        'a blocked tool call on the same row keeps the approval wording');
      const rows = await sessions.list(ownerId, { view: 'open' }) as Array<{
        id: string; pendingApprovals: number; waitingKind?: string | null;
      }>;
      const row = rows.find((each) => each.id === runSessionId);
      assert.equal(row?.pendingApprovals, 1, 'the list lights the row');
      assert.equal(row?.waitingKind, 'OWNER_CONFIRMATION', 'and says what it is waiting for');
      const coordinatorRow = rows.find((each) => each.id === coordinatorSessionId);
      assert.equal(coordinatorRow?.pendingApprovals, 0);
      assert.equal(coordinatorRow?.waitingKind ?? null, null);

      // A turn that FAILED asks nobody: the same call, one field different, on a task of its own.
      const failedTaskId = randomUUID();
      const failedSessionId = randomUUID();
      const failedTurnId = randomUUID();
      await db.task.create({
        data: {
          id: failedTaskId, ownerId, title: 'a run that fails', creatorType: CreatorType.USER,
          creatorId: ownerId, assigneeId: workspaceId, status: TaskStatus.OPEN,
          completionCriterion: 'OWNER_CONFIRMED', autoRunWhenReady: false,
        },
      });
      await db.session.create({
        data: {
          id: failedSessionId, ownerId, creatorId: ownerId, taskId: failedTaskId, workspaceId,
          assignedRunnerId: runnerId, title: 'a run that fails', prompt: 'fail', provider: 'claude',
          turnState: 'IN_FLIGHT', dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: true,
          startedAt: new Date(),
        },
      });
      await db.conversationTurn.create({
        data: {
          id: failedTurnId, sessionId: failedSessionId, seq: 1, clientTurnId: `message:${failedTurnId}`,
          kind: 'message', content: 'fail', status: 'IN_FLIGHT',
          // Delivered, as `dequeueTurn` leaves it: the ack matches on `delivered_at IS NOT
          // NULL`, so without this the failing completion below is discarded instead of
          // being settled.
          deliveredAt: new Date(),
        },
      });
      // The engine's reply, which is what makes this turn ANSWERED rather than requeued: the
      // completion boundary asks the transcript for an assistant/result event under the turn, and a
      // message turn with none is put back in the queue instead (see
      // `turn-complete-unanswered.pg.spec.ts`). A replied-to turn that then completed is the
      // ordinary shape these fixtures simulate.
      await db.runEvent.create({
        data: {
          sessionId: failedSessionId, seq: 1000, type: RunEventType.ASSISTANT,
          payload: { text: FIRST_REPORT }, turnId: failedTurnId,
        },
      });
      await runnerApi.turnComplete({ id: runnerId }, failedSessionId, {
        turnId: failedTurnId,
        status: SharedRunStatus.FAILED,
      } as never);
      assert.equal((await confirmations.read(ownerId, failedTaskId)).waiting, null);
      assert.equal(await waitingOn(failedSessionId), 0);
    });

    // (7b) ----------------------------------------------------------------------------------------
    await t.test('only the completion that ends a DECLARED run asks: an undeclared pause, a queued follow-up and a job in flight all ask nobody',
      async () => {
        const busyTaskId = randomUUID();
        busySessionId = randomUUID();
        const jobId = `bgj_${randomUUID().replace(/-/gu, '').slice(0, 12)}`;
        await db.task.create({
          data: {
            id: busyTaskId, ownerId, title: 'a run with more to do', creatorType: CreatorType.USER,
            creatorId: ownerId, assigneeId: workspaceId, status: TaskStatus.OPEN,
            completionCriterion: 'OWNER_CONFIRMED', autoRunWhenReady: false,
          },
        });
        await db.session.create({
          data: {
            id: busySessionId, ownerId, creatorId: ownerId, taskId: busyTaskId, workspaceId,
            assignedRunnerId: runnerId, title: 'a run with more to do', prompt: 'do the work',
            provider: 'claude', turnState: 'IN_FLIGHT', dispatchOrigin: SessionDispatchOrigin.USER,
            startsTaskWork: true, startedAt: new Date(),
          },
        });
        const busySession = async () => db.session.findUniqueOrThrow({ where: { id: busySessionId } });
        const asking = async () => (await confirmations.read(ownerId, busyTaskId)).waiting;
        const questions = async () => (await db.taskOwnerConfirmationRequest.count({
          where: { sessionId: busySessionId },
        }));
        let seq = 1;
        /** A message the run has yet to be handed: how every follow-up arrives, wake turns included. */
        const queueMessage = async (content: string) => {
          const turnId = randomUUID();
          await db.conversationTurn.create({
            data: {
              id: turnId, sessionId: busySessionId, seq: seq++, clientTurnId: `message:${turnId}`,
              kind: 'message', content, status: 'PENDING',
            },
          });
          return turnId;
        };
        /** The runner reports what one turn said, then completes it: the real boundary. */
        const endTurn = async (turnId: string, report: string) => {
          await db.conversationTurn.update({
            where: { id: turnId }, data: { status: 'IN_FLIGHT', deliveredAt: new Date() },
          });
          await db.session.update({ where: { id: busySessionId }, data: { turnState: 'IN_FLIGHT' } });
          await db.runEvent.create({
            data: {
              sessionId: busySessionId, seq: 1000 + (seq++), type: RunEventType.ASSISTANT,
              payload: { text: report }, turnId,
            },
          });
          await runnerApi.turnComplete({ id: runnerId }, busySessionId, {
            turnId, status: SharedRunStatus.SUCCEEDED,
          } as never);
        };
        /** What the runner reports about a job of its own, up the door it reports everything. */
        const reportJob = (status: string) => runnerApi.events({ id: runnerId }, busySessionId, {
          events: [{
            seq: seq++, type: RunEventType.BACKGROUND_TASK, ts: new Date().toISOString(),
            turnId: undefined, payload: { toolUseId: jobId, kind: 'job', status },
          }],
        } as never);

        // (a) The run says what it did, stops, and never declared: nobody is asked. This is the
        // pause the card used to be drawn in — "it stopped, so it must be finished".
        const firstTurnId = await queueMessage('start');
        await endTurn(firstTurnId, FIRST_REPORT);
        assert.equal(wordOf((await busySession())), RunStatus.AWAITING_INPUT, 'the run parked');
        assert.equal(await asking(), null, 'a run that never declared asks nobody');

        // (b) The run declares while it still has work queued: the question waits for the run to
        // stop, so the owner is not asked about a turn the run went straight past. The turn the
        // declaration names is the one being worked in — a queued turn is not one yet.
        const secondTurnId = await queueMessage('and then this');
        const followUpTurnId = await queueMessage('and this too');
        await db.conversationTurn.update({
          where: { id: secondTurnId }, data: { status: 'IN_FLIGHT', deliveredAt: new Date() },
        });
        const declared = await runnerDoor.claim(runner, busyTaskId, busySessionId);
        assert.equal(declared.turnId, secondTurnId, 'declared in the turn that is in flight');
        await endTurn(secondTurnId, SECOND_REPORT);
        assert.equal(wordOf((await busySession())), RunStatus.RUNNING, 'the slot passes to the follow-up');
        assert.equal(await asking(), null, 'a declared run that is still working has not finished');

        // (c) The follow-up ends with a job of its own in flight: still nobody — that job's wake
        // brings the run back.
        await reportJob('running');
        await endTurn(followUpTurnId, THIRD_REPORT);
        assert.equal(await asking(), null, 'a job in flight is the run working on');

        // (d) The job ends, and the next turn ends with nothing left anywhere: this is the
        // question — asked at the turn that ended the run, about what the run said in the turn it
        // declared in — and the declaration is spent by it.
        await reportJob('completed');
        const lastTurnId = await queueMessage('the last of it');
        await endTurn(lastTurnId, LAST_REPORT);
        const view = await confirmations.read(ownerId, busyTaskId);
        assert.ok(view.waiting, 'the declared run has stopped working, so its owner is asked');
        assert.equal(view.waiting.sessionId, busySessionId);
        assert.equal(view.waiting.report?.text, SECOND_REPORT,
          'the report is the declaring turn\'s, not what the turn that ended the run said');
        assert.equal(await questions(), 1, 'one declaration, one question');
        assert.equal(await waitingOn(busySessionId), 1);
        assert.equal(await statusOf(busyTaskId), 'OPEN', 'asking is still not concluding');
        const spent = await db.taskOwnerConfirmationClaim.findMany({
          where: { sessionId: busySessionId },
          select: { id: true, requests: { select: { id: true } } },
        });
        assert.equal(spent.length, 1, 'one declaration on record');
        assert.equal(spent[0].requests.length, 1, 'and the question it was asked from names it');
        assert.equal(spent[0].requests[0].id, view.waiting.requestId);

        // (e) One declaration buys one question: another turn ends with nothing in flight and asks
        // nobody, because the run has not said anything since.
        const quietTurnId = await queueMessage('nothing new');
        await endTurn(quietTurnId, 'still nothing new.');
        assert.equal(await questions(), 1, 'the spent declaration buys no second question');
        assert.equal((await asking())?.requestId, view.waiting.requestId, 'the same question still waits');

        // (f) Declaring twice in one turn is one declaration (the tool call the CLI may retry), and a
        // declaration made after the last one was spent buys the next question.
        const againTurnId = await queueMessage('one more pass');
        await db.conversationTurn.update({
          where: { id: againTurnId }, data: { status: 'IN_FLIGHT', deliveredAt: new Date() },
        });
        const first = await runnerDoor.claim(runner, busyTaskId, busySessionId);
        const retried = await runnerDoor.claim(runner, busyTaskId, busySessionId);
        assert.equal(first.alreadyDeclared, false);
        assert.equal(retried.alreadyDeclared, true, 'a retried declaration is the same one');
        assert.equal(retried.id, first.id);
        assert.equal(await db.taskOwnerConfirmationClaim.count({
          where: { sessionId: busySessionId },
        }), 2, 'two turns declared in, two rows');
        await endTurn(againTurnId, 'the second pass is done.');
        assert.equal(await questions(), 2, 'a fresh declaration buys the next question');
        assert.notEqual((await asking())?.requestId, view.waiting.requestId, 'and it is a new one');
      });

    // (7c) ----------------------------------------------------------------------------------------
    await t.test('a declaration is taken only from the task\'s own run, and only inside a turn', async () => {
      // What (7) legitimately declared, so the refusals below can be held to writing nothing.
      const claimsBefore = await db.taskOwnerConfirmationClaim.count({ where: { taskId: runTaskId } });
      // A session that runs no task — the shape a coordinator has — declares nothing about a task.
      const noTask = await refusedWith(
        runnerDoor.claim(runner, runTaskId, coordinatorSessionId),
        ConflictException,
      );
      assert.equal(noTask.code, 'OWNER_CONFIRMATION_CLAIM_NOT_THE_RUN');
      // A session running another task declares nothing about this one.
      const otherTask = await refusedWith(
        runnerDoor.claim(runner, runTaskId, busySessionId),
        ConflictException,
      );
      assert.equal(otherTask.code, 'OWNER_CONFIRMATION_CLAIM_NOT_THE_RUN');
      // A run between turns has no turn to declare in.
      const betweenTurns = await refusedWith(
        runnerDoor.claim(runner, runTaskId, runSessionId),
        ConflictException,
      );
      assert.equal(betweenTurns.code, 'OWNER_CONFIRMATION_CLAIM_OUTSIDE_TURN');

      // A task that declares another criterion has nothing for a run to declare finished — its
      // run is in a turn, and its own session, and it is still refused.
      const executableTaskId = randomUUID();
      const executableSessionId = randomUUID();
      await db.task.create({
        data: {
          id: executableTaskId, ownerId, title: 'a task that compares an exit code',
          creatorType: CreatorType.USER, creatorId: ownerId, assigneeId: workspaceId,
          status: TaskStatus.OPEN, completionCriterion: 'EXECUTABLE',
          acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
        },
      });
      await db.session.create({
        data: {
          id: executableSessionId, ownerId, creatorId: ownerId, taskId: executableTaskId, workspaceId,
          assignedRunnerId: runnerId, title: 'a task that compares an exit code', prompt: 'run it',
          provider: 'claude', turnState: 'IN_FLIGHT', dispatchOrigin: SessionDispatchOrigin.USER,
          startsTaskWork: true, startedAt: new Date(),
        },
      });
      await db.conversationTurn.create({
        data: {
          id: randomUUID(), sessionId: executableSessionId, seq: 1, clientTurnId: 'message:run-it',
          kind: 'message', content: 'run it', status: 'IN_FLIGHT', deliveredAt: new Date(),
        },
      });
      const wrongCriterion = await refusedWith(
        runnerDoor.claim(runner, executableTaskId, executableSessionId),
        ConflictException,
      );
      assert.equal(wrongCriterion.code, 'OWNER_CONFIRMATION_NOT_DECLARED');

      // A settled task has nothing left for a run to declare: `recordTaskId` was confirmed in (6),
      // and the criterion's own state is asked before whose run is declaring, so the session named
      // here never even reaches the comparison.
      const onSettled = await refusedWith(
        runnerDoor.claim(runner, recordTaskId, coordinatorSessionId),
        ConflictException,
      );
      assert.equal(onSettled.code, 'OWNER_CONFIRMATION_TASK_SETTLED');

      // Nothing any of those refusals touched was written.
      assert.equal(await db.taskOwnerConfirmationClaim.count({ where: { taskId: runTaskId } }), claimsBefore,
        'the refusals wrote no declaration for the task whose run declared in (7)');
      assert.equal(await db.taskOwnerConfirmationClaim.count({ where: { taskId: executableTaskId } }), 0);
      assert.equal(await db.taskOwnerConfirmationClaim.count({ where: { taskId: recordTaskId } }), 0);
    });

    // (8) -----------------------------------------------------------------------------------------
    let sendBackTurnId = '';
    await t.test('a send-back needs a reason, goes to the same session as the next message, and keeps the task open',
      async () => {
        const turnsBefore = await turnsOf(runSessionId);
        for (const note of [undefined, '   ']) {
          const body = await refusedWith(
            userDoor.decide(owner, runTaskId, undefined, decide({ decision: 'SEND_BACK', requestId: firstRequestId, note })),
            BadRequestException,
          );
          assert.equal(body.code, 'OWNER_CONFIRMATION_SEND_BACK_REQUIRES_REASON');
        }
        assert.equal(await decisionsOf(runTaskId), 0, 'no reason, no row');
        assert.equal(await turnsOf(runSessionId), turnsBefore, 'and no message');

        const receipt = await userDoor.decide(owner, runTaskId, undefined, decide({
          decision: 'SEND_BACK',
          requestId: firstRequestId,
          note: `  ${REASON}  `,
        }));
        assert.equal(receipt.decision, 'SEND_BACK');
        assert.equal(receipt.note, REASON);
        assert.equal(receipt.completed, false);
        assert.equal(receipt.sessionId, runSessionId);
        assert.ok(receipt.turnId);
        sendBackTurnId = receipt.turnId;

        const delivered = (await sql.query<{ id: string; kind: string; content: string; status: string; client: string }>(
          `SELECT "id", "kind", "content", "status", "client_turn_id" AS client
             FROM "conversation_turn" WHERE "session_id" = $1 AND "client_turn_id" = $2`,
          [runSessionId, `owner-send-back:${receipt.id}`],
        )).rows;
        assert.equal(delivered.length, 1, 'the reason is one message in the SAME session');
        assert.deepEqual(
          { ...delivered[0], id: undefined, client: undefined },
          { id: undefined, kind: 'message', content: REASON, status: 'PENDING', client: undefined },
        );
        assert.equal(delivered[0].id, sendBackTurnId);
        assert.equal(await statusOf(runTaskId), 'OPEN', 'the task stays open');
        const decided = (await sql.query<{ decision: string; request: string; note: string }>(
          `SELECT "decision"::text AS decision, "request_id" AS request, "note"
             FROM "task_owner_decision" WHERE "task_id" = $1`,
          [runTaskId],
        )).rows;
        assert.deepEqual(decided, [{ decision: 'SEND_BACK', request: firstRequestId, note: REASON }]);
        assert.equal((await confirmations.read(ownerId, runTaskId)).waiting, null, 'answered, so not waiting');
        assert.equal(await waitingOn(runSessionId), 0, 'and the row goes dark');
      });

    // (9) -----------------------------------------------------------------------------------------
    let secondRequestId = '';
    await t.test('the next turn that declares asks again, and the old report cannot be answered',
      async () => {
        // The send-back resumed the same run. Its first turn ends without a declaration — the one
        // that bought the card the owner just answered is spent — so nobody is asked.
        await runTurn(sendBackTurnId, 2, SECOND_REPORT);
        await runnerApi.turnComplete({ id: runnerId }, runSessionId, {
          turnId: sendBackTurnId,
          status: SharedRunStatus.SUCCEEDED,
        } as never);
        assert.equal((await confirmations.read(ownerId, runTaskId)).waiting, null,
          'the spent declaration buys no second question');

        // The work moved on, so the run says so again: that declaration is the next question.
        const againTurnId = randomUUID();
        await runTurn(againTurnId, 3, SECOND_REPORT);
        await runnerDoor.claim(runner, runTaskId, runSessionId);
        await runnerApi.turnComplete({ id: runnerId }, runSessionId, {
          turnId: againTurnId,
          status: SharedRunStatus.SUCCEEDED,
        } as never);
        const view = await confirmations.read(ownerId, runTaskId);
        assert.ok(view.waiting, 'waiting on the owner again');
        assert.notEqual(view.waiting.requestId, firstRequestId, 'about the new report');
        assert.equal(view.waiting.report?.text, SECOND_REPORT);
        assert.equal(view.waiting.sessionId, runSessionId);
        secondRequestId = view.waiting.requestId;
        assert.equal(await waitingOn(runSessionId), 1);

        const old = await refusedWith(
          userDoor.decide(owner, runTaskId, undefined, decide({ decision: 'CONFIRM', requestId: firstRequestId })),
          ConflictException,
        );
        assert.equal(old.code, 'OWNER_CONFIRMATION_STALE');
        const aroundTheCard = await refusedWith(
          userDoor.decide(owner, runTaskId, undefined, decide({ decision: 'CONFIRM' })),
          ConflictException,
        );
        assert.equal(aroundTheCard.code, 'OWNER_CONFIRMATION_STALE', 'the panel does not answer a waiting run');
        assert.equal(await decisionsOf(runTaskId), 1, 'neither wrote a row');
        assert.equal(await statusOf(runTaskId), 'OPEN');
      });

    // (10) ----------------------------------------------------------------------------------------
    await t.test('the owner confirms the new report, and the task is DONE with both decisions kept', async () => {
      const receipt = await userDoor.decide(owner, runTaskId, undefined, decide({
        decision: 'CONFIRM',
        requestId: secondRequestId,
      }));
      assert.equal(receipt.completed, true);
      assert.equal(receipt.sessionId, runSessionId);
      assert.equal(await statusOf(runTaskId), 'DONE');
      assert.equal(await waitingOn(runSessionId), 0, 'the row goes dark');

      const view = await confirmations.read(ownerId, runTaskId);
      assert.equal(view.waiting, null);
      assert.deepEqual(
        view.decisions.map((each) => ({
          decision: each.decision,
          sessionId: each.sessionId,
          report: each.report?.text ?? null,
          byType: each.decidedByType,
        })),
        [
          { decision: 'SEND_BACK', sessionId: runSessionId, report: FIRST_REPORT, byType: 'USER' },
          { decision: 'CONFIRM', sessionId: runSessionId, report: SECOND_REPORT, byType: 'USER' },
        ],
      );
      const later = await refusedWith(
        userDoor.decide(owner, runTaskId, undefined, decide({ decision: 'SEND_BACK', requestId: secondRequestId, note: REASON })),
        ConflictException,
      );
      assert.equal(later.code, 'OWNER_CONFIRMATION_TASK_SETTLED');
    });

    // (11) ----------------------------------------------------------------------------------------
    await t.test('an Automatic project\'s run under review stays as dark as its coordinator\'s row', async () => {
      const automaticId = randomUUID();
      await db.project.create({
        data: { id: automaticId, ownerId, title: 'automatic', coordinatorSessionId },
      });
      const filedTaskId = randomUUID();
      const filedSessionId = randomUUID();
      const filedTurnId = randomUUID();
      await db.task.create({
        data: {
          id: filedTaskId, ownerId, title: 'filed by the coordinator', creatorType: CreatorType.AGENT,
          creatorId: workspaceId, creatorSessionId: coordinatorSessionId, projectId: automaticId,
          assigneeId: workspaceId, status: TaskStatus.OPEN, completionCriterion: 'OWNER_CONFIRMED',
          autoRunWhenReady: false,
        },
      });
      await db.session.create({
        data: {
          id: filedSessionId, ownerId, creatorId: ownerId, taskId: filedTaskId, workspaceId,
          assignedRunnerId: runnerId, title: 'filed by the coordinator', prompt: 'do it', provider: 'claude',
          turnState: 'IN_FLIGHT', dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: true,
          startedAt: new Date(),
        },
      });
      await db.conversationTurn.create({
        data: {
          id: filedTurnId, sessionId: filedSessionId, seq: 1, clientTurnId: `message:${filedTurnId}`,
          kind: 'message', content: 'do it', status: 'IN_FLIGHT', deliveredAt: new Date(),
        },
      });
      await db.runEvent.create({
        data: { sessionId: filedSessionId, seq: 1, type: 'assistant', payload: { text: LAST_REPORT }, turnId: filedTurnId },
      });
      await runnerDoor.claim(runner, filedTaskId, filedSessionId);
      await runnerApi.turnComplete({ id: runnerId }, filedSessionId, {
        turnId: filedTurnId,
        status: SharedRunStatus.SUCCEEDED,
      } as never);

      const view = await confirmations.read(ownerId, filedTaskId);
      assert.equal(view.waiting, null, 'the coordinator holds the card (§13 A2)');
      const request = await db.taskOwnerConfirmationRequest.findFirstOrThrow({ where: { taskId: filedTaskId } });
      const rows = await sessions.list(ownerId, { view: 'open' }) as Array<{
        id: string; pendingApprovals: number; waitingKind?: string | null;
        confirmationUnderReview?: { requestId: string } | null;
      }>;
      const run = rows.find((each) => each.id === filedSessionId);
      assert.equal(run?.pendingApprovals, 0, 'the run\'s row is dark while it is under review');
      assert.equal(run?.waitingKind ?? null, null);
      assert.equal(run?.confirmationUnderReview?.requestId, request.id, 'and says Under review');
      // The coordinator's row stays dark too: reviewing a run's report asks the owner nothing.
      const coordinatorRow = rows.find((each) => each.id === coordinatorSessionId);
      assert.equal(coordinatorRow?.pendingApprovals, 0);
      assert.equal(coordinatorRow?.waitingKind ?? null, null);
      assert.equal(await waitingOn(filedSessionId), 0);
    });
  });
