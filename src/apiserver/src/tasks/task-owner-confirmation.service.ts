import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { CreatorType, Prisma, TaskStatus } from '@prisma/client';
import { RunEventType, type OwnerWordsTranslation, type TranslationLanguage } from '@orbit/shared';
import { assertInCharge } from '../auth/work-decisions';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import {
  latestOwnerConfirmationRequest,
  ownerConfirmationClaimForTurn,
  readOwnerConfirmation,
  recordOwnerConfirmationClaim,
  returnedByReviewer,
  type OwnerConfirmationView,
} from './owner-confirmation-read';
import { confirmationReviewStates, decisionReview, type DecisionReview } from './owner-confirmation-review';
import { writeOwnerAnswersComment } from './owner-confirmation-review-turn';
import { OwnerConfirmationReviewService, queueConfirmationRecordTranslation } from './owner-confirmation-review.service';
import { translatedInto, translationInto } from '../sessions/card-translation';
import { ownerWordsForAgent } from '../sessions/reply-translation';
import { translationLanguages, type TranslationLanguages } from '../sessions/turn-translation';
import {
  deriveTaskCompletionStatus,
  type TaskCompletionCriterionValue,
} from './task-completion-criterion';
import {
  OWNER_DECISIONS,
  assertOwnerConfirmationPrincipal,
  ownerClaimRefusal,
  ownerDecisionNote,
  ownerDecisionRefusal,
  ownerSendBackClientTurnId,
  throwOwnerConfirmationRefusal,
  type OwnerClaimStanding,
  type OwnerConfirmationPrincipal,
  type OwnerConfirmationStanding,
  type OwnerDecisionValue,
} from './task-owner-confirmation';
import { TasksService } from './tasks.service';
import { deliveredIdentityAtDone, enqueueForDoneTask } from '../projects/project-integration-job';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface DecideOwnerConfirmation {
  decision: OwnerDecisionValue;
  /** The request the card was drawn for; omitted or null for a press that answers no run. */
  requestId?: string | null;
  note?: string | null;
  /**
   * The REVIEW record the card drew as the request's current review, or null when it drew none.
   * ABSENT (undefined) is a client older than reviews (docs/owner-confirmation-review-contract.md
   * §7 Q3), which is never refused on account of one.
   */
  reviewRecordId?: string | null;
  /** The owner's answers to that review's questions (Q3). */
  answers?: unknown;
  /** Deliver the owner's words (a send-back's reason, typed answers) untranslated: the "Send as written" of a
   *  decision refused 422 TRANSLATION_FAILED. */
  sendAsWritten?: boolean;
}

/** What the door returns once it has recorded a decision. */
export interface OwnerDecisionReceipt {
  id: string;
  taskId: string;
  decision: OwnerDecisionValue;
  note: string | null;
  decidedAt: Date;
  decidedByType: CreatorType;
  requestId: string | null;
  /** The session whose run the decision answered; null for a confirmation that answered none. */
  sessionId: string | null;
  /** Whether this decision settled the task DONE. */
  completed: boolean;
  /** The message a send-back was delivered as. */
  turnId: string | null;
}

/** What the door returns once a run has declared its task's work finished. */
export interface OwnerClaimReceipt {
  id: string;
  taskId: string;
  sessionId: string;
  turnId: string;
  claimedAt: Date;
  /** True when the declaration was already on record: a retried call, which writes nothing. */
  alreadyDeclared: boolean;
}

interface WrittenDecision {
  id: string;
  taskId: string;
  decision: OwnerDecisionValue;
  note: string | null;
  decidedAt: Date;
  decidedByType: CreatorType;
  requestId: string | null;
}

/** The standing a decision is taken against, with the moment its newest request was made. */
type LockedStanding = OwnerConfirmationStanding & {
  latestRequest: (NonNullable<OwnerConfirmationStanding['latestRequest']> & { requestedAt: Date }) | null;
};

/**
 * The fourth criterion's door: the account owner confirms an OWNER_CONFIRMED task done, or sends it
 * back with a reason (`task-owner-confirmation.ts` states the rules).
 *
 * A CONFIRM writes its row and the status that row derives, under the task's row lock and past
 * 0267's lane in the database's DONE fence, which goes and finds the same decision for itself. A
 * SEND_BACK writes its row inside the transaction that files the owner's reason as the next message
 * of the run's session (`SessionsService.createTurn`), so a reason is never recorded without being
 * delivered, nor delivered without being recorded; the task is not written and stays open.
 */
@Injectable()
export class TaskOwnerConfirmationService {
  private readonly logger = new Logger(TaskOwnerConfirmationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    @Optional() private readonly tasks?: TasksService,
    @Optional() private readonly realtime?: RealtimeService,
    /** Tells a request's reviewer what the owner answered (§7 Q5); optional for the specs. */
    @Optional() private readonly reviews?: OwnerConfirmationReviewService,
    @Optional() private readonly push?: PushService,
  ) {}

  async read(ownerId: string, taskId: string, readerId = ownerId): Promise<OwnerConfirmationView> {
    const langs = await translationLanguages(this.prisma, readerId);
    const view = await readOwnerConfirmation(this.prisma, ownerId, taskId, this.tasks, langs?.owner ?? null);
    if (!view) throw new NotFoundException('task not found');
    // Decision 1A: the review records of the request waiting on the owner, read without a translation in their
    // current language, get one queued; one already tried in this language, failed or not, is left.
    const waiting = view.waiting;
    if (readerId !== ownerId) {
      for (const entry of [waiting, ...view.decisions, ...view.reviewerReturns]) {
        for (const record of [entry?.review?.review, entry?.review?.problems]) {
          if (record) record.translation = translationInto(record.translation, langs?.owner) as typeof record.translation;
        }
      }
    }
    const records = [waiting?.review?.review, waiting?.review?.problems].filter((record) => record != null);
    for (const record of langs && waiting ? records : []) {
      if (translatedInto(record.translation, langs!)) continue;
      queueConfirmationRecordTranslation(
        this.prisma,
        { ownerId, taskId, recordId: record.recordId, runSessionId: waiting!.sessionId, inTeam: readerId !== ownerId },
        langs!,
        () => {
          this.realtime?.publishForUser(ownerId, RunEventType.TASK_CHANGED, { taskIds: [taskId], resync: false });
          this.realtime?.publishSessionUpdated(waiting!.sessionId);
        },
      );
    }
    return view;
  }

  /**
   * A run declares that its task's work is finished — the statement the owner is asked on.
   *
   * The run's own session is the only one whose declaration means anything, and it has to be in a
   * turn; `ownerClaimRefusal` states both rules. Nothing is ASKED here: the question is put at the
   * end of the turn that leaves the run with nothing to do (`runnerApi.turnComplete`), which is
   * where the report the owner reads has been said in full. Written under the task's row lock, so a
   * declaration and the owner's decision about the same task cannot pass each other.
   *
   * A retried call finds the row it already wrote, under `(sessionId, turnId)`, and reports it: a
   * tool call whose reply was lost is the same declaration, not a second one.
   */
  async claim(ownerId: string, taskId: string, actingSessionId: string | null): Promise<OwnerClaimReceipt> {
    const sessionId = actingSessionId?.trim() ? actingSessionId.trim() : null;
    try {
      return await withTransactionRetry(this.prisma, async (tx) => {
        const standing = await lockedClaimStanding(tx, ownerId, taskId, sessionId);
        const refusal = ownerClaimRefusal(taskId, standing);
        if (refusal) throwOwnerConfirmationRefusal(refusal);
        const turnId = standing.actingSessionTurnId as string;
        const already = await ownerConfirmationClaimForTurn(tx, sessionId as string, turnId);
        if (already) {
          return { ...already, taskId, sessionId: sessionId as string, turnId, alreadyDeclared: true };
        }
        const written = await recordOwnerConfirmationClaim(tx, {
          taskId,
          ownerId,
          sessionId: sessionId as string,
          turnId,
        });
        return { ...written, taskId, sessionId: sessionId as string, turnId, alreadyDeclared: false };
      }, loggedRetry(this.logger, 'taskOwnerConfirmation.claim'));
    } catch (error) {
      const raced = await this.declarationLostTo(error, taskId, sessionId);
      if (!raced) throw error;
      return raced;
    }
  }

  /**
   * The declaration this call lost a race to, or null when the failure was about anything else.
   *
   * Two `orbit task request-confirmation` calls can run at once — two shell calls in one turn — and
   * the second is the SAME statement, not a second one: the winner's row is read back here, in a
   * transaction of its own, because the loser's was aborted by the violation and nothing more can be
   * asked inside it. `(sessionId, turnId)` is what makes the row the right answer: there is one
   * declaration per turn, so there is no second candidate.
   */
  private async declarationLostTo(
    error: unknown,
    taskId: string,
    sessionId: string | null,
  ): Promise<OwnerClaimReceipt | null> {
    if (sessionId === null) return null;
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return null;
    const turn = await this.prisma.conversationTurn.findFirst({
      where: { sessionId, status: 'IN_FLIGHT' },
      orderBy: { seq: 'desc' },
      select: { id: true },
    });
    if (!turn) return null;
    const claim = await this.prisma.taskOwnerConfirmationClaim.findUnique({
      where: { sessionId_turnId: { sessionId, turnId: turn.id } },
      select: { id: true, claimedAt: true },
    });
    if (!claim) return null;
    return { ...claim, taskId, sessionId, turnId: turn.id, alreadyDeclared: true };
  }

  async decide(
    ownerId: string,
    taskId: string,
    principal: OwnerConfirmationPrincipal,
    input: DecideOwnerConfirmation,
  ): Promise<OwnerDecisionReceipt> {
    // Who is asking is settled before anything is read: an agent learns nothing from this door.
    assertOwnerConfirmationPrincipal(ownerId, principal);
    const decidedById = principal.actorId ?? ownerId;
    await assertInCharge(this.prisma, ownerId, decidedById, { taskId });
    if (!OWNER_DECISIONS.includes(input.decision)) {
      throw new BadRequestException(`decision must be one of ${OWNER_DECISIONS.join(', ')}`);
    }
    const answering = input.requestId ?? null;
    if (answering !== null && !UUID_RE.test(answering)) {
      throw new BadRequestException('requestId is invalid');
    }
    const note = ownerDecisionNote(input.decision, input.note);
    // A send-back carries no answers, and is refused for nothing a review says (Q3): checked here,
    // before the turn that delivers its reason is begun.
    if (input.decision === 'SEND_BACK') {
      decisionReview({ decision: 'SEND_BACK', answering, review: undefined, reviewRecordId: null, answers: input.answers });
    }

    // Settings › Translation, before anything is written: the owner's words reach the run and the reviewer in the
    // agent language, or the decision is refused whole (422 TRANSLATION_FAILED). A CONFIRM's note is delivered to no
    // agent and stays as written; options go by index either way.
    const langs = await translationLanguages(this.prisma, decidedById);
    const reasonForAgent = input.decision === 'SEND_BACK'
      ? await ownerWordsForAgent(note, langs, input.sendAsWritten)
      : null;
    const answerWords = input.decision === 'CONFIRM'
      ? await answerWordsForAgent(input.answers, langs, input.sendAsWritten)
      : new Map<string, OwnerWordsTranslation>();

    const { receipt, answered } = input.decision === 'CONFIRM'
      ? await this.confirm(ownerId, taskId, decidedById, answering, note, input, answerWords)
      : {
        receipt: await this.sendBack(ownerId, taskId, decidedById, answering as string | null, note as string,
          reasonForAgent && langs ? { content: reasonForAgent.text, from: langs.owner } : undefined),
        answered: false,
      };

    // After the commit: the task's views re-read, and the list row the run's session had lit goes
    // dark — a session row is refreshed by nothing that happens to a task.
    this.realtime?.publishForUser(ownerId, RunEventType.TASK_CHANGED, {
      taskIds: [taskId],
      resync: false,
    });
    if (receipt.sessionId) this.realtime?.publishSessionUpdated(receipt.sessionId);
    this.push?.scheduleBadgeSync(ownerId);
    if (receipt.completed) {
      await this.tasks?.dispatchDependentsAfterCompletion(ownerId, taskId).catch((error) => {
        this.logger.warn(`successor dispatch after owner confirmation ${taskId} failed: `
          + `${error instanceof Error ? error.message : error}`);
      });
    }
    // Q5 2: the reviewer is told what the owner answered, after the commit and best-effort.
    if (answered) await this.reviews?.deliverAnswers(receipt.id);
    return receipt;
  }

  /**
   * CONFIRM: one row and the DONE it derives, in one transaction under the task's row lock — with
   * what it says about the request's review (§7 Q3–Q4) and, when it answers that review's questions,
   * the comment that records the answers on the task (Q5 1).
   */
  private confirm(
    ownerId: string,
    taskId: string,
    decidedById: string,
    requested: string | null,
    note: string | null,
    input: Pick<DecideOwnerConfirmation, 'reviewRecordId' | 'answers'>,
    answerWords: ReadonlyMap<string, OwnerWordsTranslation>,
  ): Promise<{ receipt: OwnerDecisionReceipt; answered: boolean }> {
    return withTransactionRetry(this.prisma, async (tx) => {
      let answering = requested;
      const standing = await lockedStanding(tx, ownerId, taskId);
      // §13 A4: the panel can answer the request hidden by a coordinator hold.
      const latest = standing.latestRequest;
      if (answering === null && latest && !latest.decided && !latest.returned) {
        const review = (await confirmationReviewStates(tx,
          [{ id: latest.id, taskId, sessionId: latest.sessionId, requestedAt: latest.requestedAt }], new Date())).get(latest.id);
        if (review?.reviewer.kind === 'PROJECT_COORDINATOR' && review.state === 'UNDER_REVIEW') answering = latest.id;
      }
      const refusal = ownerDecisionRefusal(standing, 'CONFIRM', answering);
      if (refusal) throwOwnerConfirmationRefusal(refusal);
      const reviewed = withAnswerTranslations(await reviewOfDecision(tx, taskId, standing, answering, {
        decision: 'CONFIRM',
        reviewRecordId: input.reviewRecordId,
        answers: input.answers,
      }), answerWords);
      const written = await writeDecision(tx, {
        id: randomUUID(),
        taskId,
        ownerId,
        requestId: answering,
        decision: 'CONFIRM',
        note,
        decidedById,
        reviewed,
      });
      if (reviewed.answers?.length) {
        await writeOwnerAnswersComment(tx, {
          decisionId: written.id,
          taskId,
          answers: reviewed.answers,
          needsYou: reviewed.needsYou,
        });
      }
      const completed = deriveTaskCompletionStatus({
        completionCriterion: standing.completionCriterion,
        ownerDecision: written.decision,
      });
      let settled = false;
      if (completed != null) {
        // The criterion and the unsettled statuses are repeated although the row is locked: they
        // make the compare-and-set visible in SQL, and they keep a task somebody cancelled from
        // being completed by a press that was already on its way.
        const changed = await tx.task.updateMany({
          where: {
            id: taskId,
            ownerId,
            completionCriterion: 'OWNER_CONFIRMED',
            status: { in: [TaskStatus.OPEN, TaskStatus.IN_PROGRESS] },
          },
          // The DONE states the delivered identity it freezes in its own statement (§10.5 O-L4).
          data: {
            status: completed,
            ...(completed === TaskStatus.DONE ? await deliveredIdentityAtDone(tx, ownerId, taskId) : {}),
          },
        });
        settled = changed.count > 0;
      }
      // Same fact, a different door: the owner pressing Confirm done is a DONE write, and a code
      // task's DONE is what queues its landing (§2.3 J-T1a).
      if (settled && completed === TaskStatus.DONE) {
        await enqueueForDoneTask(tx, ownerId, taskId, { userId: decidedById });
      }
      return {
        receipt: receiptOf(written, {
          completed: settled,
          sessionId: answering === null ? null : standing.latestRequest?.sessionId ?? null,
          turnId: null,
        }),
        answered: (reviewed.answers?.length ?? 0) > 0,
      };
    }, loggedRetry(this.logger, 'taskOwnerConfirmation.confirm'));
  }

  /**
   * SEND_BACK: the owner's reason, delivered as the next message of the session whose run reported,
   * and the row that records it, in that message's own transaction.
   *
   * The session is found first, without a lock, because it is where the transaction has to start:
   * `createTurn` takes that session's row before anything else (rank 30), and the task's row is
   * taken inside it (rank 50). Everything that first read assumed is asked again under both locks
   * before the row is written, so a report that moved on in between is refused rather than answered.
   */
  private async sendBack(
    ownerId: string,
    taskId: string,
    decidedById: string,
    answering: string | null,
    note: string,
    /** The reason in the agent language, when Settings › Translation translated it: what the run receives. */
    translated?: { content: string; from: TranslationLanguage },
  ): Promise<OwnerDecisionReceipt> {
    const addressed = await unlockedStanding(this.prisma, ownerId, taskId);
    const refusal = ownerDecisionRefusal(addressed, 'SEND_BACK', answering);
    if (refusal) throwOwnerConfirmationRefusal(refusal);
    const sessionId = addressed.latestRequest!.sessionId;
    const decisionId = randomUUID();
    const recorded: { row?: WrittenDecision } = {};
    const turn = await this.sessions.createTurn(
      ownerId,
      sessionId,
      { clientTurnId: ownerSendBackClientTurnId(decisionId), content: note, intent: 'NEXT_TURN' },
      {
        translated,
        // Their own words, so the run answers them.
        sentById: decidedById,
        participateSendTransaction: async (tx) => {
          // A request belongs to one session, so the request still waiting being the one answered
          // is also the session this message was addressed to still being the right one.
          const standing = await lockedStanding(tx, ownerId, taskId);
          const late = ownerDecisionRefusal(standing, 'SEND_BACK', answering);
          if (late) throwOwnerConfirmationRefusal(late);
          recorded.row = await writeDecision(tx, {
            id: decisionId,
            taskId,
            ownerId,
            requestId: answering,
            decision: 'SEND_BACK',
            note,
            decidedById,
            // Never refused on a review's account: only recorded (Q4).
            reviewed: await reviewOfDecision(tx, taskId, standing, answering, {
              decision: 'SEND_BACK',
              reviewRecordId: null,
              answers: undefined,
            }),
          });
        },
      },
    );
    // The hook runs for every new turn, and this client turn id was drawn above, so a turn without a
    // row would be a message the owner never decided to send. Say so rather than report success.
    if (!recorded.row) {
      throw new Error(`send-back ${decisionId} filed a message without recording its decision`);
    }
    return receiptOf(recorded.row, { completed: false, sessionId, turnId: turn.turnId });
  }
}

/** An answer's words as the decision row stores them (owner-confirmation-review.ts readOwnerAnswers). */
function answerWordsKey(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim().normalize('NFC');
}

/**
 * Settings › Translation: each typed answer of a CONFIRM, translated into the agent language before the decision is
 * written, keyed by its words as they will be stored. Empty when nothing is translated. Throws decisionNotTranslated
 * when one fails: the decision is refused whole. A malformed list is left to the door's own refusal.
 */
async function answerWordsForAgent(
  answers: unknown,
  langs: TranslationLanguages | null,
  sendAsWritten: boolean | undefined,
): Promise<Map<string, OwnerWordsTranslation>> {
  const words = new Map<string, OwnerWordsTranslation>();
  if (!langs || sendAsWritten === true || !Array.isArray(answers)) return words;
  for (const answer of answers) {
    const text = (answer as { text?: unknown } | null)?.text;
    if (typeof text !== 'string') continue;
    const key = answerWordsKey(text);
    if (!key || words.has(key)) continue;
    const translation = await ownerWordsForAgent(key, langs);
    if (translation) words.set(key, translation);
  }
  return words;
}

/** The recorded answers with their translations beside the owner's words: what the reviewer is told. */
function withAnswerTranslations(
  reviewed: DecisionReview,
  words: ReadonlyMap<string, OwnerWordsTranslation>,
): DecisionReview {
  if (!reviewed.answers || words.size === 0) return reviewed;
  return {
    ...reviewed,
    answers: reviewed.answers.map((answer) => {
      const translation = answer.text !== null ? words.get(answer.text) : undefined;
      return translation ? { ...answer, translation } : answer;
    }),
  };
}

/**
 * Q3–Q4: what the decision says about the review of the request it answers, read under the task's
 * row lock after the door's own refusals passed — or the refusal that sends the card to be read again.
 */
async function reviewOfDecision(
  tx: Prisma.TransactionClient,
  taskId: string,
  standing: LockedStanding,
  answering: string | null,
  input: { decision: OwnerDecisionValue; reviewRecordId: string | null | undefined; answers: unknown },
): Promise<DecisionReview> {
  const latest = standing.latestRequest;
  const review = answering && latest?.id === answering
    ? (await confirmationReviewStates(
      tx,
      [{ id: latest.id, taskId, sessionId: latest.sessionId, requestedAt: latest.requestedAt }],
      new Date(),
    )).get(latest.id)
    : undefined;
  return decisionReview({ ...input, answering, review });
}

/** The task row, locked, and the request it is waiting on. */
async function lockedStanding(
  tx: Prisma.TransactionClient,
  ownerId: string,
  taskId: string,
): Promise<LockedStanding> {
  const [task] = await tx.$queryRaw<Array<{
    status: string;
    completionCriterion: TaskCompletionCriterionValue;
    verifiesTaskId: string | null;
  }>>(Prisma.sql`
    SELECT "status"::text AS "status",
           "completion_criterion"::text AS "completionCriterion",
           "verifies_task_id" AS "verifiesTaskId"
      FROM "task"
     WHERE "id" = ${taskId}::uuid AND "owner_id" = ${ownerId}::uuid
     FOR UPDATE
  `);
  if (!task) throw new NotFoundException('task not found');
  return { ...task, latestRequest: await latestRequestStanding(tx, taskId) };
}

/**
 * The same task row under the same lock, with the run that is declaring: the task its session runs,
 * and the turn that session is in.
 *
 * The turn is derived rather than sent — the runner's MCP server knows only its session, and the
 * server already knows which turn it handed that session, which is the same resolution
 * `createApproval` makes for the question it records. A session of another account is no session
 * here, and is refused as a declaration from outside the run.
 */
async function lockedClaimStanding(
  tx: Prisma.TransactionClient,
  ownerId: string,
  taskId: string,
  actingSessionId: string | null,
): Promise<OwnerClaimStanding> {
  const [task] = await tx.$queryRaw<Array<{
    status: string;
    completionCriterion: TaskCompletionCriterionValue;
  }>>(Prisma.sql`
    SELECT "status"::text AS "status",
           "completion_criterion"::text AS "completionCriterion"
      FROM "task"
     WHERE "id" = ${taskId}::uuid AND "owner_id" = ${ownerId}::uuid
     FOR UPDATE
  `);
  if (!task) throw new NotFoundException('task not found');
  const session = actingSessionId
    ? await tx.session.findFirst({
        where: { id: actingSessionId, ownerId },
        select: { taskId: true },
      })
    : null;
  const turn = session
    ? await tx.conversationTurn.findFirst({
        where: { sessionId: actingSessionId as string, status: 'IN_FLIGHT' },
        orderBy: { seq: 'desc' },
        select: { id: true },
      })
    : null;
  return {
    status: task.status,
    completionCriterion: task.completionCriterion,
    actingSessionTaskId: session?.taskId ?? null,
    actingSessionTurnId: turn?.id ?? null,
  };
}

/** The same facts without a lock: only good for deciding where a locked transaction has to start. */
async function unlockedStanding(
  tx: Prisma.TransactionClient,
  ownerId: string,
  taskId: string,
): Promise<OwnerConfirmationStanding> {
  const task = await tx.task.findFirst({
    where: { id: taskId, ownerId },
    select: { status: true, completionCriterion: true, verifiesTaskId: true },
  });
  if (!task) throw new NotFoundException('task not found');
  return {
    status: task.status,
    completionCriterion: task.completionCriterion as TaskCompletionCriterionValue,
    verifiesTaskId: task.verifiesTaskId,
    latestRequest: await latestRequestStanding(tx, taskId),
  };
}

async function latestRequestStanding(
  tx: Prisma.TransactionClient,
  taskId: string,
): Promise<LockedStanding['latestRequest']> {
  const latest = await latestOwnerConfirmationRequest(tx, taskId);
  return latest && {
    id: latest.id,
    sessionId: latest.sessionId,
    requestedAt: latest.requestedAt,
    decided: latest.decisions.length > 0,
    returned: returnedByReviewer(latest),
  };
}

/**
 * The row. `decidedAt` is read from the database clock after the task's row lock is held, not from
 * the transaction's start time: decisions about one task are serialised by that lock, and the DONE
 * fence asks which of them is the newest, so their order has to be the order they were made in.
 */
async function writeDecision(
  tx: Prisma.TransactionClient,
  row: {
    id: string;
    taskId: string;
    ownerId: string;
    requestId: string | null;
    decision: OwnerDecisionValue;
    note: string | null;
    decidedById: string;
    reviewed: DecisionReview;
  },
): Promise<WrittenDecision> {
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  const { reviewed, ...decision } = row;
  return tx.taskOwnerDecision.create({
    data: {
      ...decision,
      decidedAt: clock.now,
      decidedByType: CreatorType.USER,
      reviewState: reviewed.reviewState,
      reviewRecordId: reviewed.reviewRecordId,
      ...(reviewed.answers ? { answers: reviewed.answers as unknown as Prisma.InputJsonValue } : {}),
    },
    select: {
      id: true,
      taskId: true,
      decision: true,
      note: true,
      decidedAt: true,
      decidedByType: true,
      requestId: true,
    },
  });
}

function receiptOf(
  row: WrittenDecision,
  outcome: { completed: boolean; sessionId: string | null; turnId: string | null },
): OwnerDecisionReceipt {
  return {
    id: row.id,
    taskId: row.taskId,
    decision: row.decision,
    note: row.note,
    decidedAt: row.decidedAt,
    decidedByType: row.decidedByType,
    requestId: row.requestId,
    ...outcome,
  };
}
