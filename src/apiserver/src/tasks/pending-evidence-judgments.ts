import { TaskStatus } from '@prisma/client';
import type { CreatorType, Prisma as PrismaTypes, TaskEvidenceDecisionValue } from '@prisma/client';
import type { EvidenceGapClause, EvidenceTranslation } from '@orbit/shared';
import { seenWhere, viewerFrom, type WorkReader } from '../auth/work-visibility';
import { type CoordinatorEvidencePlace, coordinatorHolds } from '../projects/coordinator-evidence-queue';
import { ownerDecisionSessionScope } from '../projects/owner-decision-scope';
import { ownerEvidenceCard, reviewerHolds, type OwnerEvidenceCard } from './evidence-review';
import {
  CRITERION_MOVED_ACTION,
  REQUIRES_INDEPENDENT_SESSION_ACTION,
  RUN_MAY_NOT_DECIDE_ACTION,
  TASK_IN_ANOTHER_PROJECT_ACTION,
  criterionStandingRefusal,
  decidingSessionDisqualification,
  decidingSessionProject,
  runDecisionDisqualification,
  taskProjectDisqualification,
} from './task-evidence-decision';
import {
  describeEvidenceCitations,
  storedEvidenceEnvelope,
  type EvidenceCitation,
} from './task-evidence-envelope';
import {
  RESTART_TASK_ACTION,
  undecidableAddressees,
  type OwnerEvidenceAction,
  type UndecidableAddressee,
} from './undecidable-evidence';
import { taskOfRunBehind } from './verifier-write-authority';

/**
 * What a coordinator session is being asked to decide, derived from the ledger every time it is
 * asked.
 *
 * A DERIVED READ, NOT A QUEUE
 * ---------------------------
 * There is no row anywhere that says "this is pending". Pending is a shape the facts already have:
 * a task that declared EVIDENCE_JUDGMENT, has not settled, has a submitted evidence revision, and
 * has no decision bound to the LATEST one. Every one of those is a column somebody else wrote for
 * their own reasons, so this read cannot fall out of date with them, cannot be delivered twice,
 * and cannot be lost. Closing the session that was reading it changes none of them.
 *
 * That is also, exactly, why it is not hung on the `approval_request` / `approval_resolved` frames.
 * Those are published at seq 0 and are live-only — `?sinceSeq=` never replays them — so a client
 * that was holding a socket when one was answered elsewhere goes on showing a card that no longer
 * has a question behind it, forever. A read that recomputes from rows has no local state to lose
 * and therefore cannot be in that state: the row is gone from the next read because the decision
 * exists, not because a frame arrived.
 *
 * THIS READ IS WHAT THE DECISION CARD IS DRAWN FROM
 * -------------------------------------------------
 * Until 2026-09-10 the question was also delivered: a turn in the project's coordinator
 * conversation told the model to ask through `AskUserQuestion`, and this read was the fallback
 * under a card that could be asked and never answered. That delivery is gone. The account owner's
 * card renders these rows and its buttons post to `POST /tasks/:taskId/evidence/decision`, so this
 * is no longer the floor under the question but the only way it is put to anybody — which a
 * derived read can afford to be: pending is a shape the rows already have, so a question nobody
 * has looked at yet is still here on the next read, and nothing has to be re-sent for it to be.
 * Its cost is the one `docs/completion-input-routing.md` §A2 D1 names, and narrowing WHO it is
 * read for is still how that comes down.
 *
 * EXCEPT WHILE AN AUTOMATIC PROJECT'S COORDINATOR IS DECIDING IT (2026-09-29)
 * ------------------------------------------------------------------------
 * In a project whose coordinator switch is on, a revision that conversation can decide is
 * delivered to it to decide (`CompletionEvidenceProducer`), and the owner's card is the fallback:
 * such a revision is not placed in `pending`, and not counted, while the coordinator holds it
 * (`coordinatorHolds`, projects/coordinator-evidence-queue.ts, says exactly when that is). Nothing
 * is written to take it back — the hold is read off the delivery's own ledger row and the project's
 * clock, so it ends by itself.
 * It decides only where the question is ASKED: the decision door takes the owner's answer at any
 * moment, held or not.
 *
 * AND WHILE THAT COORDINATOR IS PAUSED, IT WAITS FOR IT (2026-10-09)
 * ------------------------------------------------------------------
 * A coordinator whose run failed on a usage limit, a 429 or a sign-in, or that is parked on a retry,
 * has not ended. A revision owed to it is hidden from owner queues and counts, and delivered once it
 * is back (`projects/coordinator-evidence-queue.ts` says which revisions are owed;
 * `CoordinatorEvidenceQueueService` delivers them). One that was delivered after waiting is listed in
 * `sentToCoordinator` while the coordinator holds it, so the owner sees it went.
 *
 * AND OUTSIDE A PROJECT, WHILE THE SESSION THAT DISPATCHED THE TASK IS DECIDING IT (2026-10-03)
 * -------------------------------------------------------------------------------------------
 * A task a session filed in no project is that session's to settle: each revision is delivered to it
 * (`evidence-review.ts`), and while it holds the revision (`reviewerHolds`: delivered, the session
 * still open, 30 minutes not yet passed) the revision is in nobody's `pending`. Once it stops holding
 * it, the revision is the owner's card in exactly ONE conversation — the dispatching session, or the
 * task's run once that one is in Trash (`ownerEvidenceCard`) — and in that conversation's `pending`
 * alone, carrying the session the decision is recorded as (`ownerCard`). A task in no project with no
 * dispatching session — filed with none, or whose dispatching session was deleted for good — has
 * nobody to hold it: its card is in its run from the start, and the owner's press there decides it
 * (`ownerDecidesInTheRun`). Only a row whose card has nowhere left to be drawn is read as before.
 *
 * WHY EACH ROW CARRIES A REASON RATHER THAN A FLAG
 * ------------------------------------------------
 * Same shape `criterionSatisfaction` settled on for the criterion side: a reader who is told only
 * "no" cannot act, so every row carries the criterion it is measured against, what each citation
 * resolved to when asked, what the submitter declared it did NOT establish, and — when this
 * particular reader may not answer, or when nobody may — the refusal and the action that would
 * clear it. The decider is meant to be able to decide from the row.
 *
 * NOTHING HERE GATES ANYTHING. It writes nothing, and no status is derived from it: the decision
 * door is the only thing that records an answer, and this is the read that finds the question.
 */

/**
 * Which statuses can still be waiting on an answer. A task that has settled is not a question.
 *
 * This is NOT the same clause as "no decision bound to the latest revision" below, and neither one
 * subsumes the other — they overlap on exactly one case. Since 0239 a CONFIRM of the current
 * revision derives DONE, so a confirmed task leaves by both at once; but a SEND_BACK writes
 * nothing to the task, so a sent-back one is DECIDED and still OPEN, and only the other clause
 * takes it out. Drop this one and a settled task's later evidence revision becomes a question
 * nobody can answer; drop that one and every sent-back task comes straight back to the top of the
 * queue holding the version its reader has already answered.
 */
const UNSETTLED: readonly TaskStatus[] = [TaskStatus.OPEN, TaskStatus.IN_PROGRESS];

/**
 * Whether ANY decision could be recorded about this row today, and — when none could — why not.
 *
 * Independence below is about the reader; this is about the row. The two are separate because
 * their answers are: a row this reader may not answer is somebody else's to settle, and a row
 * check 2 would refuse is nobody's — it is the submitter's to resubmit. Collapsing them into one
 * "can you press this" boolean is how the rail came to show a card whose only lit action was
 * refused every time it was pressed.
 */
export interface JudgmentDecidability {
  /** True when the decision door would not refuse this row for want of a live stated standard. */
  decidable: boolean;
  /** Null when decidable; otherwise the door's own reason, quoted rather than restated. */
  refusal: string | null;
  /** The action that would clear it, in the same vocabulary the refusal carries. */
  requiredAction: string | null;
  /**
   * Who can clear it now (`undecidableAddressees`): the task's live run (`RUN`, which has been
   * steered), an Automatic project's coordinator (`COORDINATOR`, which has been told), or the owner
   * (`OWNER`, offered `ownerAction`). Null when decidable. Added for evidence-always-has-an-addressee
   * §3; a client that does not know it reads the row as before.
   */
  addressee: UndecidableAddressee | null;
}

/** Whether this reader may answer this row, and — when it may not — the door's own words for why. */
export interface JudgmentIndependence {
  /** True when the door's independence check would let this session answer this row. */
  independent: boolean;
  /** Null when independent; otherwise the reason the door would refuse, quoted not restated. */
  disqualification: string | null;
  /** The action that would clear it, in the same vocabulary the refusal carries. */
  requiredAction: string | null;
}

/** One task waiting for a decision, with everything the decision needs in it. */
export interface PendingEvidenceJudgment {
  taskId: string;
  title: string;
  status: TaskStatus;
  projectId: string | null;
  /** The stated criterion the evidence quotes, as it was quoted. Null for evidence that quotes
   *  none — a legacy import, or anything submitted before the envelope existed. */
  criterion: { key: string; text: string } | null;
  /** The revision awaiting an answer, in the decimal spelling the decision door takes back. */
  evidenceRevision: string;
  submittedAt: Date;
  /** Age at `readAt`, in whole seconds, so the rail's "oldest" is the server's clock and not the
   *  browser's. */
  ageSeconds: number;
  /** What the submitter says the work established. */
  claim: string;
  /** What the submitter says it did NOT establish. Carried on every row because it is the field
   *  most likely to change the answer; no client may drop it to save space. */
  gaps: string[];
  /** Which of `gaps` name a clause of the task's standard, and the follow-up task for each; empty
   *  when none do (`EvidenceGapClause` in @orbit/shared). A field of its own beside `gaps`, so a
   *  client that does not know it still renders every gap as text. */
  gapClauses: EvidenceGapClause[];
  /** `claim` and `gaps` in the owner's language (Settings › Translation); absent until translated and on every
   *  revision translation is off for. */
  translation?: EvidenceTranslation;
  /** One per cited check, in the submitted order, resolved against the rows as they are NOW. */
  citations: EvidenceCitation[];
  /** Whether the door would refuse every decision about this evidence, whoever is reading. */
  decidability: JudgmentDecidability;
  /** Whether the door would take a decision on this row from this reader — or, on a row with an
   *  `ownerCard`, from the session that card decides as. */
  independence: JudgmentIndependence;
  /**
   * For a task in no project: the conversation the account owner's card for it is drawn in, and the
   * session its decision is recorded as (`ownerEvidenceCard`) — the `decidingSessionId` a press
   * posts, which is not always the conversation it is pressed in. Null on every other row: a
   * project's are drawn in its coordinator conversation, by `projectId`.
   */
  ownerCard: OwnerEvidenceCard | null;
  /**
   * The action the owner can take on this row when nobody else can move it: `RESTART_TASK` on an
   * undecidable revision whose task has no live run and no Automatic coordinator — pressed as
   * `POST /tasks/:taskId/evidence/:revision/restart`, which starts the task so a new run files a
   * revision against the standard it is held to now. Null on every other row.
   */
  ownerAction: OwnerEvidenceAction | null;
}

/**
 * What THIS session is being asked about: the count, the oldest age, and the two groups.
 *
 * READ FOR ONE SESSION, NOT FOR THE ACCOUNT
 * -----------------------------------------
 * The rows are found by owner, because that is the only way to find them — a question is a shape
 * some task's columns have, and tasks belong to an account. What comes BACK is scoped to the
 * session that asked, because a question is addressed to whoever can act on it and to nobody else.
 * Handing every session the same account-level list is how one fact came to be painted onto N
 * faces at once: every open session showed the same two undecidable rows, none of whose readers
 * could do anything about them, while the party who could — the submitter — was told nothing in
 * particular. Broadcasting is not delivery.
 *
 * So each row has three destinations and only two of them are groups, decided by the two
 * questions the door already asks and this read already has the answers to:
 *
 *  - `pending` — a decision can be recorded, and THIS reader is one the door would take it from.
 *    These are the only rows a decider is asked about, and `count` counts these and nothing else.
 *  - `waitingOnYou` — no decision can be recorded until another revision is filed, and this
 *    reader is the run that filed the last one. It is actionable exactly here, which is why it is
 *    its own group rather than a greyed line: the reader can fix it.
 *  - and everything else is not returned at all. Both remaining combinations are addressed to
 *    somebody who is already being shown them — a decidable row to every session that may answer
 *    it, an undecidable one to the run that has to file the next revision — so a copy here would
 *    be a row whose only possible reading is "not your problem". Handing the stalled ones to
 *    every OTHER session was the same broadcast this read was scoped to stop, one grey heading
 *    further down: a reader chasing the stalled population wants the report of stalled tasks, not
 *    a notice pinned to every screen in the account.
 *
 * `waitingOnCoordinator` remains empty for compatibility with released clients. Revisions that
 * waited and have since been handed to this coordinator are listed in `sentToCoordinator` while
 * held, without contributing to pending or counts. A held revision has no deadline
 * (`coordinatorHolds`): no timer moves it into `pending` for the owner.
 */
export interface PendingEvidenceJudgmentQueue {
  readAt: Date;
  /** The session these rows were read FOR — every group below is scoped to it. */
  decidingSessionId: string;
  /** How many rows are waiting for a DECISION FROM THIS SESSION: the length of `pending`. */
  count: number;
  /** The age of the oldest question this session is asked to decide, or null when there is none. */
  oldestAgeSeconds: number | null;
  /** Rows the door would accept a decision on, from this reader. */
  pending: PendingEvidenceJudgment[];
  /** Rows waiting on a revision THIS session is the one to file. */
  waitingOnYou: PendingEvidenceJudgment[];
  /** Compatibility field for released clients; always empty. */
  waitingOnCoordinator: PendingEvidenceJudgment[];
  /** Revisions that waited and have since been delivered to THIS session, which still holds them:
   *  neither decided nor replaced by a later revision. Earliest delivery first. */
  sentToCoordinator: SentToCoordinator[];
  /** What THIS session has already decided, oldest first: the receipts its conversation keeps
   *  after a card's question is gone. Read off the decision rows, so a reload or another device
   *  shows the same ones. */
  decided: RecordedEvidenceDecision[];
}

/** One revision that waited for its coordinator and was then delivered to it. */
export interface SentToCoordinator {
  taskId: string;
  title: string;
  projectId: string | null;
  /** The revision delivered, in the decimal spelling a pending row uses. */
  evidenceRevision: string;
  /** When it was delivered: the moment the coordinator's hold runs from. */
  deliveredAt: Date;
}

/** One decision recorded FROM the reading session. Small on purpose — this rides every poll of
 *  the pending read — so the evidence it answered is fetched when a reader opens it, not here. */
export interface RecordedEvidenceDecision {
  taskId: string;
  title: string;
  projectId: string | null;
  /** The revision that was answered, in the decimal spelling a pending row uses. */
  evidenceRevision: string;
  decision: TaskEvidenceDecisionValue;
  /** The reason a SEND_BACK carries; null for a CONFIRM. */
  note: string | null;
  decidedAt: Date;
  /** USER when the owner pressed the card; AGENT when a run of this session called the door. */
  decidedByType: CreatorType;
  decidedById: string;
  /** Whether the version it answered cites a file, which is all a receipt needs to offer that version's files. */
  citesFiles: boolean;
}

/**
 * Which of these versions cite a file. This rides every poll of the pending read, and a coordinator's receipts can be hundreds,
 * so it is answered from migration 0468's partial index and opens no envelope. That index is proved by this exact predicate:
 * change one and the other goes with it, or the read falls back to reading every envelope in the table.
 */
async function versionsCitingFiles(tx: PrismaTypes.TransactionClient, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
      FROM task_completion_evidence
     WHERE id = ANY(${ids}::uuid[])
       AND evidence @> '{"checks":[{"kind":"FILE"}]}'::jsonb`;
  return new Set(rows.map((row) => row.id));
}

function ageSeconds(readAt: Date, submittedAt: Date): number {
  return Math.max(0, Math.floor((readAt.getTime() - submittedAt.getTime()) / 1000));
}

/**
 * The tasks whose LATEST evidence revision carries no decision yet, each with that revision and
 * whether the project's coordinator holds it or it waits for that coordinator (`coordinatorHolds`)
 * — the population both the queue and the badge's count (`countPendingEvidenceJudgments`) place,
 * read by one query so the two cannot come to disagree about it. `projectIds` narrows it to those
 * projects, and `outsideProjects` to the tasks in none — further, when it names `creatorSessionIds`,
 * to tasks the given conversations could draw a card for (`countEvidenceCardsOutsideProjects`).
 *
 * A row in no project also carries its dispatching session, if it still has one, whether that
 * session holds it (`reviewerHolds`), and where the owner's card for it is drawn and in whose name it
 * decides (`ownerEvidenceCard`) — null when that conversation is gone as well.
 */
async function unansweredLatestEvidence(
  tx: PrismaTypes.TransactionClient,
  reader: WorkReader,
  readAt: Date,
  scope: {
    projectIds?: readonly string[];
    outsideProjects?: {
      creatorSessionIds?: readonly string[];
      taskIds?: readonly string[];
    };
  } = {},
) {
  const { ownerId } = viewerFrom(reader);
  const narrowed = scope.outsideProjects?.creatorSessionIds !== undefined;
  const tasks = await tx.task.findMany({
    where: {
      ...seenWhere(reader, 'task'),
      ...(scope.projectIds ? { projectId: { in: [...scope.projectIds] } } : {}),
      ...(scope.outsideProjects ? { projectId: null } : {}),
      ...(narrowed
        ? {
          OR: [
            { creatorSessionId: { in: [...scope.outsideProjects!.creatorSessionIds!] } },
            { id: { in: [...(scope.outsideProjects!.taskIds ?? [])] } },
          ],
        }
        : {}),
      completionCriterion: 'EVIDENCE_JUDGMENT',
      status: { in: [...UNSETTLED] },
      completionEvidence: { some: {} },
    },
    select: {
      id: true,
      title: true,
      status: true,
      projectId: true,
      // Read for the standing check below and for nothing else: a task that declares no project
      // criterion is held to its own acceptance criteria, so a queue that did not select all three
      // would ask the door a narrower question than the door asks itself.
      criterionDefinitionId: true,
      criterionRevision: true,
      acceptanceCriteria: true,
      // The session that filed it: outside a project, the one that decides it (`evidence-review.ts`).
      creatorSession: { select: { id: true, taskId: true, deletedAt: true } },
      completionEvidence: {
        orderBy: { revision: 'desc' },
        take: 1,
        select: {
          id: true,
          revision: true,
          criterionRevision: true,
          evidenceDigest: true,
          submittedAt: true,
          sourceSessionId: true,
          evidence: true,
          // Settings › Translation (migration 1080): the claim and gaps in the owner's language, or null.
          translation: true,
          decisions: { select: { id: true }, take: 1 },
        },
      },
    },
  });
  const unanswered = tasks.flatMap((task) => {
    const [latest] = task.completionEvidence;
    return latest && latest.decisions.length === 0 ? [{ task, latest }] : [];
  });
  const placed = await coordinatorHolds(tx, ownerId, unanswered);
  const dispatched = unanswered.flatMap(({ task, latest }) => (
    task.projectId === null && task.creatorSession
      ? [{ taskId: task.id, evidenceId: latest.id, dispatchingSessionId: task.creatorSession.id }]
      : []
  ));
  const heldByReviewer = await reviewerHolds(tx, dispatched, readAt);
  // The runs a card falls back to: asked about only where there is no dispatching session to draw it
  // in — none at all, or one that is in Trash.
  const runIds = [...new Set(unanswered.flatMap(({ task, latest }) => (
    task.projectId === null && (!task.creatorSession || task.creatorSession.deletedAt)
      ? [latest.sourceSessionId]
      : []
  )))];
  const runs = runIds.length === 0 ? [] : await tx.session.findMany({
    where: { id: { in: runIds }, ownerId },
    select: { id: true, deletedAt: true },
  });
  return unanswered.map((row) => {
    const outsideProjects = row.task.projectId === null;
    const dispatching = outsideProjects ? row.task.creatorSession : null;
    const coordinatorPlace = placed.get(row.task.id) ?? null;
    return {
      ...row,
      // Held, or waiting for the coordinator: either way nobody else is asked about it.
      heldByCoordinator: coordinatorPlace !== null,
      coordinatorPlace,
      dispatching,
      heldByReviewer: heldByReviewer.has(row.task.id),
      ownerCard: outsideProjects
        ? ownerEvidenceCard(dispatching, runs.find((run) => run.id === row.latest.sourceSessionId) ?? null)
        : null,
    };
  });
}

/**
 * Every question of this owner's that is open right now, oldest first, as one read: in a team, those
 * about a task the reader sees.
 *
 * `take: 1` on the evidence is the whole of "the latest revision": a decision is bound to one
 * immutable version, so an older revision that was answered — or never was — is not what anybody
 * is being asked about. A task whose latest revision already carries a decision is not returned at
 * all, which is what makes an answered row disappear from every reader's next read rather than
 * from the one that happened to be listening.
 *
 * WHY THE ROWS ARE IN GROUPS, AND WHY THE GROUPS ARE ABOUT THE READER
 * ------------------------------------------------------------------
 * Because the door has different answers for them and one list can only promise one. Check 2
 * refuses evidence that quotes no live stated standard — for a CONFIRM and for a SEND_BACK alike,
 * since it runs before either is written — so a legacy submission from before the envelope, or one
 * whose criterion has since been rewritten, is a row on which every decision fails. Listing it
 * beside the answerable ones is what put a card on screen headed DECISION REQUIRED whose only
 * enabled control was refused every time it was pressed. It is not dropped from everywhere
 * either: it goes to the one run that can file the revision that clears it, which is the whole
 * difference between delivering a stall and posting it. No other reader is sent it, because there
 * is nothing any of them could do with it.
 *
 * Check 3 is then asked of the SAME row for a different purpose. It has always been asked here —
 * every row already said whether this reader may answer it — but the answer only decorated the
 * row instead of placing it, so a session that could not answer a single one of these questions
 * was still handed all of them. Now it decides whether the row reaches this reader at all, which
 * is what makes this a read for one session rather than a copy of the account posted through
 * every open window.
 * The predicates are the door's own (`criterionStandingRefusal`, `decidingSessionDisqualification`,
 * `runDecisionDisqualification`) for the reason they always were: a second opinion here is drift,
 * and drift is how a queue comes to promise a decision the door refuses.
 */
export async function readPendingEvidenceJudgments(
  tx: PrismaTypes.TransactionClient,
  reader: WorkReader,
  decidingSession: { id: string; taskId: string | null },
  readAt: Date = new Date(),
): Promise<PendingEvidenceJudgmentQueue> {
  const { ownerId } = viewerFrom(reader);
  const pending: PendingEvidenceJudgment[] = [];
  const waitingOnYou: PendingEvidenceJudgment[] = [];
  const waitingOnCoordinator: PendingEvidenceJudgment[] = [];
  const sentToCoordinator: SentToCoordinator[] = [];
  const unanswered = await unansweredLatestEvidence(tx, reader, readAt);
  // The project this reader acts for, read once: the door refuses it a task filed under another
  // (`assertDecidingSessionInTaskProject`) — a task moved away included — so this read does too.
  const actsFor = await decidingSessionProject(tx, ownerId, decidingSession.id);
  // Read once, so that a reader who is no run, which nearly all of them are, pays for it once.
  const readsAsARun = await taskOfRunBehind(tx, ownerId, decidingSession.id);
  // Who can move each undecidable row now, read once: the same answer the shared undecidable path
  // delivered by, so a row is only shown where its required action is the reader's own.
  const addressees = await undecidableAddressees(tx, ownerId, unanswered.map(({ task }) => task));
  for (const {
    task, latest, heldByCoordinator, coordinatorPlace, dispatching, heldByReviewer, ownerCard,
  } of unanswered) {
    const envelope = storedEvidenceEnvelope(latest.evidence);
    const disqualification = await decidingSessionDisqualification(
      tx,
      { ownerId, taskId: task.id },
      decidingSession,
    );
    const elsewhere = taskProjectDisqualification(task.projectId, actsFor);
    // A run decides only what is addressed to it (`runDecisionDisqualification`), so a row of a
    // sibling is not a question put to one. An owner card is the owner's own press, which the door
    // does not ask this of, so a row that has one is not asked it here.
    const asARun = ownerCard || readsAsARun === null
      ? null
      : await runDecisionDisqualification(tx, { ownerId, taskId: task.id }, decidingSession);
    // A row in no project is asked of the one conversation its owner card is drawn in. That card
    // decides as its dispatching session wherever it is drawn, so there that session is the one the
    // door's independence question is about; with no dispatching session it is the owner's own
    // press in the task's run, which the door takes from the owner in the app
    // (`ownerDecidesInTheRun`), so there is nobody else's independence to ask about.
    const isCardHere = ownerCard?.sessionId === decidingSession.id;
    const independenceOf = !isCardHere
      ? disqualification
      : !dispatching
        ? null
        : ownerCard!.decidingSessionId === decidingSession.id
          ? disqualification
          : await decidingSessionDisqualification(
            tx, { ownerId, taskId: task.id }, { id: dispatching.id, taskId: dispatching.taskId },
          );
    // What the door would refuse this reader, in the door's order: the work, the project, a run.
    const refusedHere = independenceOf ?? elsewhere ?? asARun;
    // Asked of the door's own predicate rather than re-derived from `envelope` above: whether a
    // decision can be recorded is the door's question, and a second opinion here is exactly the
    // drift that would put an undecidable row back among the answerable ones.
    const standing = await criterionStandingRefusal(tx, task, latest.evidence);
    const placed = addressees.get(task.id)!;
    const addressee = standing === null ? null : placed.addressee;
    const row: PendingEvidenceJudgment = {
      taskId: task.id,
      title: task.title,
      status: task.status,
      projectId: task.projectId,
      criterion: envelope?.criterion ?? null,
      evidenceRevision: latest.revision.toString(),
      submittedAt: latest.submittedAt,
      ageSeconds: ageSeconds(readAt, latest.submittedAt),
      claim: envelope?.claim ?? '',
      gaps: envelope?.gaps ?? [],
      gapClauses: envelope?.gapClauses ?? [],
      ...(latest.translation ? { translation: latest.translation as unknown as EvidenceTranslation } : {}),
      citations: envelope
        ? await describeEvidenceCitations(tx, { ownerId, taskId: task.id }, envelope.checks)
        : [],
      decidability: {
        decidable: standing === null,
        refusal: standing?.reason ?? null,
        requiredAction: standing === null ? null : CRITERION_MOVED_ACTION,
        addressee,
      },
      independence: {
        independent: refusedHere === null,
        disqualification: refusedHere,
        requiredAction: independenceOf !== null
          ? REQUIRES_INDEPENDENT_SESSION_ACTION
          : elsewhere !== null
            ? TASK_IN_ANOTHER_PROJECT_ACTION
            : asARun !== null ? RUN_MAY_NOT_DECIDE_ACTION : null,
      },
      ownerCard,
      ownerAction: addressee === 'OWNER' ? RESTART_TASK_ACTION : null,
    };
    // An undecidable row is shown only where its required action is the reader's: to the live run
    // that has to file the next revision (it was steered), or — when there is no live run and no
    // Automatic coordinator — where the owner reads the task's work (its runs' conversations, the
    // project's coordinator conversation, the owner card's), carrying Restart the task. One an
    // Automatic coordinator has been told to act on is nobody else's, and no row is shown anywhere
    // whose only action belongs to somebody who is not reading it.
    if (standing !== null) {
      const runsRow = addressee === 'RUN' && placed.liveRunIds.has(decidingSession.id);
      const ownersRow = addressee === 'OWNER' && (
        disqualification !== null
        || (task.projectId !== null && placed.coordinatorSessionId === decidingSession.id)
        || ownerCard?.sessionId === decidingSession.id
      );
      if (runsRow || ownersRow) waitingOnYou.push(row);
      continue;
    }
    // The placement, in the order the door asks: is there a standard to decide this against at
    // all, and then is this reader one the door would take the decision from. Two of the four
    // answers come back and two go nowhere. A decidable row this reader may not answer is already
    // in front of every session that CAN answer it; an undecidable row this reader did not file is
    // already in front of the run that has to file the next revision. Either copy would be a row
    // whose only possible reading is "not your problem", which is a broadcast however quietly it
    // is worded. And a decidable row an Automatic project's coordinator holds is not asked of
    // anybody else until the hold ends — that is the whole of what the hold changes.
    //
    // A row in no project with an owner card is asked of one conversation only — its card's, once
    // nobody else holds it — and from there in the name the card carries. The run that has to refile
    // an undecidable one is told so as before. One whose card has nowhere left to be drawn is read
    // as every row in no project was before.
    if (ownerCard) {
      if (isCardHere && !heldByReviewer && independenceOf === null) pending.push(row);
      continue;
    }
    // A row of another project's task is that project's to decide, and is not asked of this reader.
    // One its project's coordinator holds, or that waits for it, is asked of nobody. A delivery
    // receipt is shown only to the coordinator it reached.
    if (disqualification === null && elsewhere === null && asARun === null && !heldByCoordinator) pending.push(row);
    else if (
      coordinatorPlace?.place === 'HELD'
      && coordinatorPlace.waited
      && coordinatorPlace.sessionId === decidingSession.id
      && coordinatorPlace.coordinatorSessionId === decidingSession.id
    ) {
      sentToCoordinator.push({
        taskId: task.id,
        title: task.title,
        projectId: task.projectId,
        evidenceRevision: row.evidenceRevision,
        deliveredAt: coordinatorPlace.deliveredAt,
      });
    }
  }

  // Oldest first, and by task id where two were submitted in the same millisecond: the rail leads
  // with the age of the oldest question, so the order it leads with has to be the order it shows.
  const oldestFirst = (left: PendingEvidenceJudgment, right: PendingEvidenceJudgment): number => (
    left.submittedAt.getTime() - right.submittedAt.getTime()
      || left.taskId.localeCompare(right.taskId)
  );
  pending.sort(oldestFirst);
  waitingOnYou.sort(oldestFirst);
  sentToCoordinator.sort((left, right) => (
    left.deliveredAt.getTime() - right.deliveredAt.getTime() || left.taskId.localeCompare(right.taskId)
  ));

  // Found by the session that recorded them and nothing else: a decision's receipt belongs to the
  // conversation it was given in, however many other sessions could have given it.
  const recorded = await tx.taskEvidenceDecision.findMany({
    where: { ownerId, decidingSessionId: decidingSession.id },
    orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }],
    select: {
      decision: true,
      note: true,
      decidedAt: true,
      decidedByType: true,
      decidedById: true,
      task: { select: { id: true, title: true, projectId: true } },
      evidence: { select: { id: true, revision: true } },
    },
  });
  const citing = await versionsCitingFiles(tx, recorded.map((row) => row.evidence.id));

  return {
    readAt,
    decidingSessionId: decidingSession.id,
    count: pending.length,
    oldestAgeSeconds: pending.length === 0 ? null : pending[0].ageSeconds,
    pending,
    waitingOnYou,
    waitingOnCoordinator,
    sentToCoordinator,
    decided: recorded.map((row) => ({
      taskId: row.task.id,
      title: row.task.title,
      projectId: row.task.projectId,
      evidenceRevision: row.evidence.revision.toString(),
      decision: row.decision,
      note: row.note,
      decidedAt: row.decidedAt,
      decidedByType: row.decidedByType,
      decidedById: row.decidedById,
      citesFiles: citing.has(row.evidence.id),
    })),
  };
}

/**
 * How many rows `readPendingEvidenceJudgments` would put in `pending` for each project's
 * coordinator, counting that project's tasks only — exactly the rows the coordinator conversation
 * draws an evidence card for (`evidenceDecisionCardRows` on the web). This is the "Needs you"
 * badge's evidence source (`owner-decision-signal.ts`), keyed by project; the envelope and the
 * citations a card renders are not paid for. `readAt` is the read's clock, as it is there: it is
 * what a coordinator's hold is measured against.
 */
export async function countPendingEvidenceJudgments(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  coordinators: ReadonlyArray<{ projectId: string; session: { id: string; taskId: string | null } }>,
  readAt: Date = new Date(),
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const card of await evidenceCardsOfCoordinators(tx, ownerId, coordinators, readAt)) {
    counts.set(card.projectId!, (counts.get(card.projectId!) ?? 0) + 1);
  }
  return counts;
}

/**
 * One evidence card the owner has now: the revision, and the conversation it is drawn in. The rows
 * the two counts here fold (`countPendingEvidenceJudgments`, `countEvidenceCardsOutsideProjects`),
 * so the "Needs you" badge and the push that says a card became the owner's
 * (`PushService.notifyDecisionCards`) are one reading of the same rows.
 */
export interface OwnerEvidenceCardRow {
  evidenceId: string;
  taskId: string;
  title: string;
  revision: string;
  /** The task's project; null for a task in none. */
  projectId: string | null;
  /** The conversation the card is drawn in: the project's coordinator, the dispatching session, or the run. */
  sessionId: string;
}

/** `countPendingEvidenceJudgments`'s rows: the evidence cards drawn in each project's coordinator conversation. */
export async function evidenceCardsOfCoordinators(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  coordinators: ReadonlyArray<{ projectId: string; session: { id: string; taskId: string | null } }>,
  readAt: Date = new Date(),
): Promise<OwnerEvidenceCardRow[]> {
  const cards: OwnerEvidenceCardRow[] = [];
  if (coordinators.length === 0) return cards;
  const coordinatorOf = new Map(coordinators.map((c) => [c.projectId, c.session]));
  const unanswered = await unansweredLatestEvidence(tx, ownerId, readAt, {
    projectIds: [...coordinatorOf.keys()],
  });
  for (const { task, latest, heldByCoordinator } of unanswered) {
    const projectId = task.projectId;
    const session = projectId == null ? undefined : coordinatorOf.get(projectId);
    if (projectId == null || session === undefined) continue;
    // The placement above, asked in the same order: a live standard to decide against, a reader
    // the door would take the decision from, and nobody else deciding it first.
    if ((await criterionStandingRefusal(tx, task, latest.evidence)) !== null) continue;
    const scope = { ownerId, taskId: task.id };
    if ((await decidingSessionDisqualification(tx, scope, session)) !== null) continue;
    if (heldByCoordinator) continue;
    cards.push({
      evidenceId: latest.id,
      taskId: task.id,
      title: task.title,
      revision: latest.revision.toString(),
      projectId,
      sessionId: session.id,
    });
  }
  return cards;
}

/** One revision waiting for its project's coordinator, as the delivery that hands it over needs it. */
export interface EvidenceWaitingForCoordinator {
  taskId: string;
  /** The revision's three immutable columns, which are the fact's identity. */
  revision: string;
  criterionRevision: string;
  evidenceDigest: string;
  submittedAt: Date;
  place: Extract<CoordinatorEvidencePlace, { place: 'WAITING' }>;
}

/**
 * The revisions of one project that wait for its coordinator, oldest submission first — the order
 * they are handed to it in (`CoordinatorEvidenceQueueService`). Read directly from `coordinatorPlace`;
 * the public `waitingOnCoordinator` compatibility field is always empty and does not drive redelivery.
 */
export async function readEvidenceWaitingForCoordinator(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  projectId: string,
  readAt: Date = new Date(),
): Promise<EvidenceWaitingForCoordinator[]> {
  const unanswered = await unansweredLatestEvidence(tx, ownerId, readAt, { projectIds: [projectId] });
  return unanswered
    .flatMap(({ task, latest, coordinatorPlace }) => (coordinatorPlace?.place === 'WAITING'
      ? [{
          taskId: task.id,
          revision: latest.revision.toString(),
          criterionRevision: latest.criterionRevision,
          evidenceDigest: latest.evidenceDigest,
          submittedAt: latest.submittedAt,
          place: coordinatorPlace,
        }]
      : []))
    .sort((left, right) => (
      left.submittedAt.getTime() - right.submittedAt.getTime() || left.taskId.localeCompare(right.taskId)
    ));
}

/**
 * How many rows `readPendingEvidenceJudgments` would put in `pending` for the conversation the owner
 * card of each task in no project is drawn in, by that conversation (`ownerEvidenceCard`): the
 * dispatching session once it stops holding the revision, or the task's run when that session is in
 * Trash or there is none. The "Needs you" badge's source for them (`owner-decision-signal.ts`), asked
 * in the queue's own order: a live standard, not held, and a decision the door would take in the
 * name the card carries.
 *
 * `sessionIds` narrows the read to the cards those conversations could hold — tasks they filed, and
 * the tasks they are runs of (a card is drawn in the run when there is no dispatching session to
 * draw it in) — so a session row's summary, built on every publish, reads that and not the whole
 * account.
 */
export async function countEvidenceCardsOutsideProjects(
  tx: PrismaTypes.TransactionClient,
  reader: WorkReader,
  readAt: Date = new Date(),
  sessionIds?: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const card of await evidenceCardsOutsideProjects(tx, reader, readAt, sessionIds)) {
    counts.set(card.sessionId, (counts.get(card.sessionId) ?? 0) + 1);
  }
  return counts;
}

/**
 * For a list too long to bind (`ownerDecisionSessionScope`): the tasks in no project whose undecided latest revision
 * is drawn in one of `wanted`. Ids alone, so the evidence of a task the list cannot show is never loaded. Where a card
 * is drawn is `ownerEvidenceCard`'s rule said in SQL; `evidence-review-outside-projects.pg.spec.ts` holds the two together.
 */
async function tasksWithCardIn(
  tx: PrismaTypes.TransactionClient,
  ownerId: string,
  wanted: ReadonlySet<string>,
): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ id: string; sessionId: string }>>`
    SELECT t.id, COALESCE(dispatching.id, latest.source_session_id) AS "sessionId"
      FROM task t
      JOIN LATERAL (SELECT e.id, e.source_session_id FROM task_completion_evidence e
                     WHERE e.task_id = t.id ORDER BY e.revision DESC LIMIT 1) latest ON true
      LEFT JOIN session dispatching ON dispatching.id = t.creator_session_id AND dispatching.deleted_at IS NULL
     WHERE t.owner_id = ${ownerId}::uuid AND t.project_id IS NULL
       AND t.completion_criterion = 'EVIDENCE_JUDGMENT' AND t.status = ANY(${[...UNSETTLED]}::task_status[])
       AND NOT EXISTS (SELECT 1 FROM task_evidence_decision d WHERE d.task_id = t.id AND d.evidence_id = latest.id)`;
  return rows.flatMap((row) => (wanted.has(row.sessionId) ? [row.id] : []));
}

/** `countEvidenceCardsOutsideProjects`'s rows: the owner cards of tasks in no project, each where it is drawn. */
export async function evidenceCardsOutsideProjects(
  tx: PrismaTypes.TransactionClient,
  reader: WorkReader,
  readAt: Date = new Date(),
  sessionIds?: readonly string[],
): Promise<OwnerEvidenceCardRow[]> {
  const { ownerId } = viewerFrom(reader);
  const cards: OwnerEvidenceCardRow[] = [];
  if (sessionIds && sessionIds.length === 0) return cards;
  const scope = ownerDecisionSessionScope(sessionIds);
  const runs = scope.sqlIds
    ? await tx.session.findMany({
      where: { ownerId, id: { in: [...scope.sqlIds] }, taskId: { not: null } },
      select: { taskId: true },
    })
    : [];
  const longList = scope.sqlIds ? undefined : scope.wanted;
  const inScope = longList ? await tasksWithCardIn(tx, ownerId, longList) : [];
  if (longList && inScope.length === 0) return cards;
  const unanswered = await unansweredLatestEvidence(tx, reader, readAt, {
    outsideProjects: sessionIds
      ? scope.sqlIds
        ? { creatorSessionIds: scope.sqlIds, taskIds: runs.flatMap((run) => (run.taskId ? [run.taskId] : [])) }
        : { creatorSessionIds: [], taskIds: inScope }
      : {},
  });
  for (const { task, latest, dispatching, heldByReviewer, ownerCard } of unanswered) {
    if (!ownerCard || heldByReviewer) continue;
    // A card can move between the two reads of a long list, to a conversation nobody asked about.
    if (longList && !longList.has(ownerCard.sessionId)) continue;
    if ((await criterionStandingRefusal(tx, task, latest.evidence)) !== null) continue;
    // In the dispatching session's name, the door asks that session's independence; with none, the
    // card is the owner's own press in the run (`ownerDecidesInTheRun`), and nothing more is asked.
    if (dispatching) {
      const decider = { id: dispatching.id, taskId: dispatching.taskId };
      if ((await decidingSessionDisqualification(tx, { ownerId, taskId: task.id }, decider)) !== null) continue;
    }
    cards.push({
      evidenceId: latest.id,
      taskId: task.id,
      title: task.title,
      revision: latest.revision.toString(),
      projectId: null,
      sessionId: ownerCard.sessionId,
    });
  }
  return cards;
}
