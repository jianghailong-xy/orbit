import { Logger } from '@nestjs/common';
import { TaskStatus } from '@prisma/client';
import type { CreatorType, Prisma as PrismaTypes } from '@prisma/client';
import {
  RunEventType,
  type ConfirmationUnderReview,
  type OwnerConfirmationAnswer,
  type OwnerConfirmationIfConfirmed,
  type OwnerConfirmationReviewView,
  type ReplyTranslation,
  type TranslationLanguage,
} from '@orbit/shared';
import { ownerDecisionSessionIncluded, ownerDecisionSessionScope } from '../projects/owner-decision-scope';
import { readIfConfirmed, type DependentReleaseReader } from './owner-confirmation-if-confirmed';
import { confirmationReviewStates, type ReviewedRequest } from './owner-confirmation-review';
import type { TaskCompletionCriterionValue } from './task-completion-criterion';
import {
  OWNER_CONFIRMATION_UNSETTLED_STATUSES,
  type OwnerDecisionValue,
  waitingOwnerConfirmation,
} from './task-owner-confirmation';

/**
 * The OWNER_CONFIRMED rows, read and written with a transaction client and nothing else.
 *
 * Kept apart from `TaskOwnerConfirmationService` because three places outside it need the same
 * facts: `runnerApi.turnComplete` records the question, the session list counts it
 * (`owner-decision-signal.ts`), and the door decides it. None of them may import a service that
 * imports the sessions module back, and none of them may hold a second opinion about what is
 * waiting — so the one definition lives here.
 *
 * WHAT "WAITING" IS
 * -----------------
 * A task that declares OWNER_CONFIRMED and has not settled, whose newest confirmation request no
 * decision answers yet. A request is recorded when a run of the task both DECLARED the work
 * finished (`recordOwnerConfirmationClaim` below — the agent's own statement, and the only thing
 * that asks at all) AND has stopped working (`runStoppedWorking` below), so a send-back — which
 * answers the request it was sent about — takes the task out of waiting until the agent declares
 * again after the next turn that carries the work forward. Nothing here is a queue: every read
 * recomputes it.
 */

const UNSETTLED: TaskStatus[] = OWNER_CONFIRMATION_UNSETTLED_STATUSES.map((status) => TaskStatus[status]);

const logger = new Logger('OwnerConfirmationRead');

/** A request a reviewer returned to its run (§8 B3): answered, like one with a decision. */
const RETURNED: PrismaTypes.TaskOwnerConfirmationRequestWhereInput = {
  reviews: { some: { records: { some: { kind: 'RETURN' } } } },
};

/** What a run said in the turn it declared the work finished: its last assistant message there. */
export interface OwnerConfirmationReport {
  text: string;
  reportedAt: Date;
  /** The run event's own translation of that message (Settings › Translation), served when it is in the
   *  owner's current language: the reply was already translated where it was said, so it is never translated
   *  again here. Absent otherwise. */
  translation?: ReplyTranslation;
}

/** The question in front of the owner now. */
export interface OwnerConfirmationWaiting {
  requestId: string;
  /** The session whose run reported, where the card is drawn and a send-back is delivered. */
  sessionId: string;
  requestedAt: Date;
  report: OwnerConfirmationReport | null;
  /** Its review (docs/owner-confirmation-review-contract.md §3.4); null when it has no reviewer. */
  review: OwnerConfirmationReviewView<Date> | null;
}

/** One decision the owner recorded, as its receipt draws it. */
export interface RecordedOwnerDecision {
  id: string;
  decision: OwnerDecisionValue;
  note: string | null;
  decidedAt: Date;
  decidedByType: CreatorType;
  decidedById: string;
  /** The request it answered; null for a confirmation pressed while no run was waiting. */
  requestId: string | null;
  /** The session the answered run reported in, where the receipt is drawn; null with `requestId`. */
  sessionId: string | null;
  /** What that run had reported, so a receipt can say what settled it. */
  report: OwnerConfirmationReport | null;
  /** The answered request's review as it stands now (§9 L3), drawn under the receipt. */
  review: OwnerConfirmationReviewView<Date> | null;
  /** The review's state when the owner decided (§7 Q4); null for a panel confirmation. */
  reviewStateAtDecision: string | null;
  /** The REVIEW record the decision was made against (§7 Q4). */
  reviewRecordId: string | null;
  /** The owner's answers to that review's questions (§7 Q4). */
  answers: OwnerConfirmationAnswer[];
}

/** A request its reviewer returned to the run (§8 B6): the card draws itself as this record. */
export interface ReviewerReturnedRequest {
  requestId: string;
  sessionId: string;
  requestedAt: Date;
  review: OwnerConfirmationReviewView<Date>;
}

/** `GET /tasks/:taskId/owner-confirmation`. */
export interface OwnerConfirmationView {
  taskId: string;
  title: string;
  status: TaskStatus;
  projectId: string | null;
  completionCriterion: TaskCompletionCriterionValue;
  /** What settles the task, in its own words. */
  acceptanceCriteria: string | null;
  /** Null unless the task declares OWNER_CONFIRMED, has not settled, and a run is waiting on it. */
  waiting: OwnerConfirmationWaiting | null;
  /** What confirming sets off (`owner-confirmation-if-confirmed.ts`); null whenever `waiting` is. */
  ifConfirmed: OwnerConfirmationIfConfirmed | null;
  /** Every decision recorded about this task, oldest first. */
  decisions: RecordedOwnerDecision[];
  /** The requests a reviewer sent back to the run, oldest first: no decision answers them. */
  reviewerReturns: ReviewerReturnedRequest[];
}

/**
 * Record that a run of this task declared its work finished — the statement `task_request_confirmation`
 * is, and the only thing that ever asks the owner.
 *
 * Called by `TaskOwnerConfirmationService.claim` under the task's row lock, for a declaration made
 * from the task's own execution session while one of its turns is in flight. One row per turn
 * (`task_owner_confirmation_claim_turn_key`), so a retried tool call declares once. Nothing is
 * concluded and nothing is asked yet: the question waits for the completion that leaves the run with
 * nothing to do.
 */
export async function recordOwnerConfirmationClaim(
  tx: PrismaTypes.TransactionClient,
  claim: { taskId: string; ownerId: string; sessionId: string; turnId: string },
): Promise<{ id: string; claimedAt: Date }> {
  return tx.taskOwnerConfirmationClaim.create({
    data: claim,
    select: { id: true, claimedAt: true },
  });
}

/** The claim this declaration already is, when a retried call arrives under the same turn. */
export function ownerConfirmationClaimForTurn(
  tx: PrismaTypes.TransactionClient,
  sessionId: string,
  turnId: string,
) {
  return tx.taskOwnerConfirmationClaim.findUnique({
    where: { sessionId_turnId: { sessionId, turnId } },
    select: { id: true, claimedAt: true },
  });
}

/**
 * The newest declaration by this session that no question has been asked from yet — "this run says
 * it is done, and the owner has not been told" — or null.
 *
 * Spent is a fact rather than a state: a claim a `task_owner_confirmation_request` names has been
 * asked, and one claim buys one question (`task_owner_confirmation_request_claim_key`). So an agent
 * that declared, was asked, and was sent back with more work must declare again before the next
 * question — which is the whole point of asking on a declaration instead of on a pause.
 *
 * Scoped to the declaring session, deliberately: the declaration is that run's statement, and the
 * question is put where that run's report is. A run whose session ended before its claim was spent
 * takes the claim with it; a later run of the same task declares for itself.
 */
export async function unspentOwnerConfirmationClaim(
  tx: PrismaTypes.TransactionClient,
  sessionId: string,
): Promise<{ id: string; turnId: string } | null> {
  const claim = await tx.taskOwnerConfirmationClaim.findFirst({
    where: { sessionId, requests: { none: {} } },
    orderBy: [{ claimedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, turnId: true },
  });
  return claim ?? null;
}

/**
 * Whether a run that completed a turn has stopped working — the completion a declaration is answered
 * on.
 *
 * ASKED AT THE END OF THE RUN, NOT AT THE END OF EVERY TURN. A task's run ends many turns, and only
 * the last one leaves the run with nothing to do: the queue hands it the next message, a `bg_run`
 * job it started wakes it when the job ends or writes, a sub-workspace it launched reports back, and
 * a wake-up it scheduled for itself comes due. A completion with any of those behind it is not the
 * place to put the question — declaring says "the work is finished", and the owner should read that
 * about the last word the run has, not about a turn it went on past.
 *
 * WHY `runningBgShells` IS NOT READ. It answers "is a process still up", which a dev server the
 * workspace deliberately left running answers forever — the schema keeps the two sets apart for
 * exactly this question, and `runningBgJobs` is the one that means work in flight. An engine's own
 * `Bash run_in_background`/`Monitor` shell carries no kind, so nothing distinguishes it from a
 * watcher, and guessing one way would silence the question for the life of a dev server.
 *
 * `pendingExecutableTurns` is the count the caller's own park decision uses — computed after the
 * requeues a completion performs, so a follow-up that arrived while the turn was running counts.
 * `wakeupWaiting` is `waitingScheduledWakeup` below; it is passed in because it is the one fact of
 * the three that is not already on the session row, and the caller reads it only where the rest of
 * the gate says the question could be asked at all.
 */
export function runStoppedWorking(
  session: {
    runningBgJobs: readonly string[];
    runningSubagents: readonly string[];
  },
  pendingExecutableTurns: number,
  wakeupWaiting: boolean,
): boolean {
  return (
    pendingExecutableTurns === 0
    && session.runningBgJobs.length === 0
    && session.runningSubagents.length === 0
    && !wakeupWaiting
  );
}

/**
 * Whether this session has a wake-up it asked for still waiting — the run coming back by itself,
 * which is why it counts as work in flight. A one-shot wake-up and a loop's next tick can each be
 * waiting (migration 0458), and PENDING is the only state a live one of either is in.
 */
export async function waitingScheduledWakeup(
  tx: PrismaTypes.TransactionClient,
  sessionId: string,
): Promise<boolean> {
  const waiting = await tx.sessionScheduledWakeup.findFirst({
    where: { sessionId, state: 'PENDING' },
    select: { id: true },
  });
  return waiting != null;
}

/**
 * Record that a run of this task declared the work finished and has now stopped working, so its
 * owner is asked.
 *
 * Called by `runnerApi.turnComplete` in the transaction that acknowledges the turn, under that
 * session's row lock, only for a SUCCEEDED message turn of an unsettled OWNER_CONFIRMED task whose
 * run has stopped working (`runStoppedWorking`) and that has a declaration nobody has been asked
 * about yet (`unspentOwnerConfirmationClaim`) — the claim is what makes the question a statement by
 * the run rather than an inference from its silence. One row per turn
 * (`task_owner_confirmation_request_turn_key`) and one row per claim
 * (`task_owner_confirmation_request_claim_key`); the acknowledgement it rides on is already
 * idempotent, so a retried completion never reaches this twice.
 */
export async function recordOwnerConfirmationRequest(
  tx: PrismaTypes.TransactionClient,
  request: {
    taskId: string;
    ownerId: string;
    sessionId: string;
    turnId: string;
    claimId: string;
    /** The run's branch tip as this completion reported it (0370); null when it reported none. */
    branchSha: string | null;
  },
): Promise<{ id: string; requestedAt: Date }> {
  return tx.taskOwnerConfirmationRequest.create({ data: request, select: { id: true, requestedAt: true } });
}

/**
 * The task's newest request, with whether a decision answers it — or a return of its reviewer's
 * (§8 B3), which answers it as well: a returned request is waiting on nobody.
 */
export function latestOwnerConfirmationRequest(tx: PrismaTypes.TransactionClient, taskId: string) {
  return tx.taskOwnerConfirmationRequest.findFirst({
    where: { taskId },
    orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      sessionId: true,
      turnId: true,
      requestedAt: true,
      claim: { select: { turnId: true } },
      decisions: { select: { id: true }, take: 1 },
      reviews: { select: { records: { where: { kind: 'RETURN' }, select: { id: true }, take: 1 } } },
    },
  });
}

/** Whether a request read by `latestOwnerConfirmationRequest` was returned by its reviewer. */
export function returnedByReviewer(request: { reviews: Array<{ records: unknown[] }> }): boolean {
  return request.reviews.some((review) => review.records.length > 0);
}

/**
 * The last thing the run said in the turn it declared the work finished in — the report the owner
 * is asked about.
 *
 * The DECLARING turn, not the turn the run stopped in: a run that declared and then went on — a
 * `bg_run` job's wake, a follow-up that was queued — stops in a turn that only says so, and that
 * sentence used to stand in front of the report (2026-10-02: a wake's opening line took the card's
 * first 240 characters). A request recorded under 0267's rule has no declaration (`claim` null,
 * before 0295) and keeps the turn it was asked in; so does a declaring turn that said nothing.
 *
 * Read from the run's own `assistant` events rather than the session's `lastAssistantText`, which a
 * later turn overwrites: a receipt drawn a week later still says what the owner was shown.
 */
export async function ownerConfirmationReport(
  tx: PrismaTypes.TransactionClient,
  request: { sessionId: string; turnId: string; claim?: { turnId: string } | null },
  ownerLang?: TranslationLanguage | null,
): Promise<OwnerConfirmationReport | null> {
  const declared = request.claim?.turnId;
  if (declared && declared !== request.turnId) {
    const said = await lastAssistantText(tx, request.sessionId, declared, ownerLang);
    if (said) return said;
  }
  return lastAssistantText(tx, request.sessionId, request.turnId, ownerLang);
}

async function lastAssistantText(
  tx: PrismaTypes.TransactionClient,
  sessionId: string,
  turnId: string,
  ownerLang?: TranslationLanguage | null,
): Promise<OwnerConfirmationReport | null> {
  const events = await tx.runEvent.findMany({
    where: { sessionId, turnId, type: RunEventType.ASSISTANT },
    orderBy: { seq: 'desc' },
    take: 20,
    select: { payload: true, createdAt: true },
  });
  for (const event of events) {
    const payload = event.payload as { text?: unknown; translation?: ReplyTranslation } | null;
    const text = payload?.text;
    if (typeof text === 'string' && text.trim() !== '') {
      const translation = ownerLang && payload?.translation?.lang === ownerLang ? payload.translation : undefined;
      return { text: text.trim(), reportedAt: event.createdAt, ...(translation ? { translation } : {}) };
    }
  }
  return null;
}

/**
 * The whole confirmation state of one task, or null when this owner has no such task. `releases` is
 * the completion edge the card's released tasks are read from; without it they are left out.
 */
export async function readOwnerConfirmation(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  taskId: string,
  releases?: DependentReleaseReader,
  /** The owner's language when their translation is on: a report is served with its run event's translation in it. */
  ownerLang?: TranslationLanguage | null,
): Promise<OwnerConfirmationView | null> {
  const task = await tx.task.findFirst({
    where: { id: taskId, ownerId },
    select: {
      id: true,
      title: true,
      status: true,
      projectId: true,
      completionCriterion: true,
      acceptanceCriteria: true,
    },
  });
  if (!task) return null;
  const latest = await latestOwnerConfirmationRequest(tx, taskId);
  const asked = task.completionCriterion === 'OWNER_CONFIRMED' && UNSETTLED.includes(task.status)
    ? waitingOwnerConfirmation({
      latestRequest: latest && {
        id: latest.id,
        sessionId: latest.sessionId,
        decided: latest.decisions.length > 0,
        returned: returnedByReviewer(latest),
      },
    })
    : null;
  const recorded = await tx.taskOwnerDecision.findMany({
    where: { taskId, ownerId },
    orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      decision: true,
      note: true,
      decidedAt: true,
      decidedByType: true,
      decidedById: true,
      requestId: true,
      reviewState: true,
      reviewRecordId: true,
      answers: true,
      request: {
        select: { sessionId: true, turnId: true, requestedAt: true, claim: { select: { turnId: true } } },
      },
    },
  });
  // The requests a reviewer sent back (§8 B6): no decision answers them, so the card draws each as a
  // record of its own rather than as a question.
  const returned = await tx.taskOwnerConfirmationRequest.findMany({
    where: { taskId, ownerId, ...RETURNED },
    orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
    select: { id: true, sessionId: true, requestedAt: true },
  });
  const reviews = await reviewsOf(tx, [
    ...(latest ? [{ id: latest.id, taskId, sessionId: latest.sessionId, requestedAt: latest.requestedAt }] : []),
    ...recorded.flatMap((row) => (row.requestId && row.request
      ? [{ id: row.requestId, taskId, sessionId: row.request.sessionId, requestedAt: row.request.requestedAt }]
      : [])),
    ...returned.map((row) => ({ ...row, taskId })),
  ]);
  const decisions: RecordedOwnerDecision[] = [];
  for (const row of recorded) {
    decisions.push({
      id: row.id,
      decision: row.decision,
      note: row.note,
      decidedAt: row.decidedAt,
      decidedByType: row.decidedByType,
      decidedById: row.decidedById,
      requestId: row.requestId,
      sessionId: row.request?.sessionId ?? null,
      report: row.request ? await ownerConfirmationReport(tx, row.request, ownerLang) : null,
      review: row.requestId ? reviews.get(row.requestId) ?? null : null,
      reviewStateAtDecision: row.reviewState,
      reviewRecordId: row.reviewRecordId,
      answers: (row.answers as OwnerConfirmationAnswer[] | null) ?? [],
    });
  }
  const held = latest && reviews.get(latest.id)?.reviewer.kind === 'PROJECT_COORDINATOR'
    && reviews.get(latest.id)?.state === 'UNDER_REVIEW';
  const waiting = asked && latest && !held
    ? {
      requestId: asked.requestId,
      sessionId: asked.sessionId,
      requestedAt: latest.requestedAt,
      report: await ownerConfirmationReport(tx, latest, ownerLang),
      review: reviews.get(latest.id) ?? null,
    }
    : null;
  return {
    taskId: task.id,
    title: task.title,
    status: task.status,
    projectId: task.projectId,
    completionCriterion: task.completionCriterion as TaskCompletionCriterionValue,
    acceptanceCriteria: task.acceptanceCriteria,
    waiting,
    ifConfirmed: waiting
      ? await readIfConfirmed(tx, { ownerId, taskId, sessionId: waiting.sessionId }, releases)
      : null,
    decisions,
    reviewerReturns: returned.flatMap((row) => {
      const review = reviews.get(row.id);
      return review ? [{ requestId: row.id, sessionId: row.sessionId, requestedAt: row.requestedAt, review }] : [];
    }),
  };
}

/**
 * The card's reviews, best-effort as everything else the card adds to the rows it is drawn from: a
 * read that fails leaves the review bars off this read rather than failing the card the owner
 * confirms on.
 */
async function reviewsOf(
  tx: PrismaTypes.TransactionClient,
  requests: ReviewedRequest[],
): Promise<Map<string, OwnerConfirmationReviewView<Date>>> {
  const unique = [...new Map(requests.map((request) => [request.id, request])).values()];
  try {
    return await confirmationReviewStates(tx, unique, new Date());
  } catch (error) {
    logger.warn(`confirmation reviews could not be read: ${error instanceof Error ? error.message : error}`);
    return new Map();
  }
}

/** One task session an owner confirmation is waiting on: the "where" of the list's signal. */
export interface WaitingOwnerConfirmation {
  sessionId: string;
  taskId: string;
  projectId: string | null;
  requestId: string;
  requestedAt: Date;
}

/**
 * Every OPEN conversation an owner confirmation is waiting on — the task's own session, whatever
 * project the task is filed under, including none.
 *
 * `sessionIds` narrows it to a page of the session list. Only a task's NEWEST request is a question:
 * an older one a later report replaced is not waiting on anybody, even when the page holds only the
 * older one's session. And only an Open-scope conversation is returned, for the reason the
 * coordinator badge has — a signal says "go here now", and here cannot be a conversation the owner
 * filed away or put in Trash. The question itself is still on the task's own read.
 *
 * Nor is one still with its reviewer (docs/owner-confirmation-review-contract.md §5 N1): the card is
 * drawn and can be pressed, but it is somebody else's to look at first, so it does not call the owner
 * — the rule `coordinatorHolds` applies to an evidence revision. It comes back here, and lights the
 * row, the moment its review leaves UNDER_REVIEW; `readConfirmationsUnderReview` says the rest.
 */
export async function readWaitingOwnerConfirmations(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  scope?: { sessionIds?: readonly string[] },
): Promise<WaitingOwnerConfirmation[]> {
  const open = await readOpenOwnerConfirmations(tx, ownerId, scope);
  return open
    .filter((entry) => entry.review?.state !== 'UNDER_REVIEW')
    .map((entry) => ({
      sessionId: entry.sessionId,
      taskId: entry.taskId,
      projectId: entry.projectId,
      requestId: entry.requestId,
      requestedAt: entry.requestedAt,
    }));
}

/**
 * The run sessions whose owner confirmation is still with its reviewer (N3), by session: what the
 * row says instead of "Waiting for your confirmation". The same population `readWaitingOwnerConfirmations`
 * leaves out, read by the same function, so a row is exactly one of the two.
 */
export async function readConfirmationsUnderReview(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  scope?: { sessionIds?: readonly string[] },
): Promise<Map<string, ConfirmationUnderReview<Date>>> {
  const underReview = new Map<string, ConfirmationUnderReview<Date>>();
  for (const entry of await readOpenOwnerConfirmations(tx, ownerId, scope)) {
    if (entry.review?.state !== 'UNDER_REVIEW') continue;
    underReview.set(entry.sessionId, {
      requestId: entry.requestId,
      taskId: entry.taskId,
      reviewerSessionId: entry.review.reviewer.sessionId,
      reviewerTitle: entry.review.reviewer.title,
      since: entry.requestedAt,
      dueAt: entry.review.dueAt,
    });
  }
  return underReview;
}

/**
 * Both answers for one set of rows, from one read: the task list asks for a page's worth of each, and
 * the two halves of one population are one question about it.
 */
export async function readOwnerConfirmationRows(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  scope?: { sessionIds?: readonly string[] },
): Promise<{ waiting: WaitingOwnerConfirmation[]; underReview: WaitingOwnerConfirmation[] }> {
  const open = await readOpenOwnerConfirmations(tx, ownerId, scope);
  const strip = (entry: WaitingOwnerConfirmation): WaitingOwnerConfirmation => ({
    sessionId: entry.sessionId,
    taskId: entry.taskId,
    projectId: entry.projectId,
    requestId: entry.requestId,
    requestedAt: entry.requestedAt,
  });
  return {
    waiting: open.filter((entry) => entry.review?.state !== 'UNDER_REVIEW').map(strip),
    underReview: open.filter((entry) => entry.review?.state === 'UNDER_REVIEW').map(strip),
  };
}

/** The two reads above, before either decides what the review means for the row. */
async function readOpenOwnerConfirmations(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  scope?: { sessionIds?: readonly string[] },
): Promise<Array<WaitingOwnerConfirmation & { review: OwnerConfirmationReviewView<Date> | null }>> {
  const sessionIds = scope?.sessionIds;
  if (sessionIds && sessionIds.length === 0) return [];
  const sessionScope = ownerDecisionSessionScope(sessionIds);
  const candidates = (await tx.taskOwnerConfirmationRequest.findMany({
    where: {
      ownerId,
      ...(sessionScope.sqlIds ? { sessionId: { in: [...sessionScope.sqlIds] } } : {}),
      decisions: { none: {} },
      NOT: RETURNED,
      task: { completionCriterion: 'OWNER_CONFIRMED', status: { in: UNSETTLED } },
    },
    select: {
      id: true,
      taskId: true,
      sessionId: true,
      requestedAt: true,
      task: { select: { projectId: true } },
    },
  })).filter((candidate) => ownerDecisionSessionIncluded(sessionScope, candidate.sessionId));
  if (candidates.length === 0) return [];
  const newest = new Set<string>();
  for (const taskId of new Set(candidates.map((candidate) => candidate.taskId))) {
    const latest = await latestOwnerConfirmationRequest(tx, taskId);
    if (latest) newest.add(latest.id);
  }
  const current = candidates.filter((candidate) => newest.has(candidate.id));
  if (current.length === 0) return [];
  const open = await tx.session.findMany({
    where: {
      ownerId,
      id: { in: current.map((candidate) => candidate.sessionId) },
      completedAt: null,
      archivedAt: null,
      deletedAt: null,
    },
    select: { id: true },
  });
  const openIds = new Set(open.map((session) => session.id));
  const shown = current.filter((candidate) => openIds.has(candidate.sessionId));
  if (shown.length === 0) return [];
  const reviews = await confirmationReviewStates(tx, shown, new Date());
  return shown.map((candidate) => ({
    sessionId: candidate.sessionId,
    taskId: candidate.taskId,
    projectId: candidate.task.projectId,
    requestId: candidate.id,
    requestedAt: candidate.requestedAt,
    review: reviews.get(candidate.id) ?? null,
  }));
}
