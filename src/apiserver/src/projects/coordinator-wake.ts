import { createHash } from 'node:crypto';

import type { TaskDispatchRefusal } from '@orbit/shared';

import { AttemptBudgetDimension } from './attempt-budget';
import { canonicalJson, compare } from './canonical-json';
import type { CriterionLanding } from './project-criterion-landing';

/**
 * What wakes a project coordinator, and what makes one waking of it the same as another.
 *
 * §0 — A WAKE IS A COMMITTED FACT; A CLOCK MAY ONLY RE-DELIVER IT
 * =================================================================
 * The control loop this replaces woke on a timer, and a timer asks "is there anything to think
 * about?" — a question with no answer that ends the asking. `COORDINATOR_NO_PROGRESS` is what that
 * costs: the loop raised a blocker because it had made no progress, the blocker was a fact, the
 * fact justified the next wake, and the next wake made no progress either. A clock therefore may
 * not CREATE, DECIDE or RESOLVE a wake. It may re-observe, lease and re-deliver an already
 * committed immutable fact; stale completion ACK is exactly the case where delivery liveness
 * requires that independent clock. A wake is still DERIVED only from committed rows: a session
 * that ended, a budget that was spent, a task set that settled, or an ACK failure observation.
 *
 * Every reducer here is pure: no clock, no database, no session, for the reason
 * `attempt-budget.ts` and `convergence-progress.ts` are pure — a decision that can be replayed
 * byte for byte is a decision that can be argued about after the fact.
 *
 * §1 — THE KEY IS (EVENT, SUBJECT, SUBJECT VERSION)
 * ================================================
 * `wakeIdempotencyKey` is a total function of the fact and of nothing else. In particular it is
 * not a function of who is allowed to act on the fact: `CoordinatorWakeService.claim` computes it
 * and claims it BEFORE it asks whether the wake is authorized, because a key computed after an
 * authorization branch makes the winner of a race depend on the answer to a question that has
 * nothing to do with identity. (2026-08-23, `TasksService.create`: the gate ran first, a rotation
 * moved the scope, and the retry of an already-committed write could never read its own row back.)
 *
 * §2 — CHOOSING THE SUBJECT VERSION
 * =================================
 * The version has to move when the fact genuinely happens AGAIN, and stand still when anything
 * else is written. `task.updated_at` fails the second half — every unrelated PATCH pushes it, so
 * a wake keyed on it fires on a renamed title. The three candidates that were considered, and
 * what each one is actually for:
 *
 *   * `task.dispatch_attempt` — "Every first observation of a Coordinator dispatch OUTCOME
 *     advances it". Nothing advances it today (the observer was removed with the control loop), so
 *     every attempt on a task would derive version `0` and only the first attempt of that task
 *     could ever wake anybody. Rejected: a version that does not move is a fact that happens once.
 *   * `task.attempt_generation` — moves only for a task under convergence management (one with a
 *     `TaskScopeRevision` row) and is written by `[K3]`'s ledger, not by the dispatch path. Same
 *     failure, over a narrower set of tasks. Rejected.
 *   * `project.config_revision` — "Bumped by exactly one on every write to the four fields above —
 *     the authorization set." It moves when a person changes `maxConcurrentTasks`; it does not
 *     move when a task settles. As a version for a task-set fact it is a constant. Rejected.
 *
 * What IS available, per fact:
 *
 *   * The two attempt facts take **the session id of the attempt**. An attempt is one Session
 *     (`[K3]` §1), the id is a v7 uuid — monotone, allocated once, and immutable for the life of
 *     the row — and it is not moved by anything, because a primary key cannot be moved at all. Two
 *     attempts on one task are two ids and therefore two facts; one attempt's end redelivered ten
 *     times is one id and therefore one fact. That is exactly the identity wanted.
 *   * The project-scoped facts have no such column: nothing in the schema versions "this project's
 *     task set is now settled". So they take a DIGEST of the rows the fact is defined over —
 *     `(taskId, status)` and nothing else for the two cut on the task set alone
 *     (`settlementVersion`), and those pairs TOGETHER with each criterion's `(key, satisfied,
 *     landing)` for the one that is also a claim about the criteria (`acceptanceLandingVersion`).
 *     That is the shape `project_blocker` already uses for `condition_version` ("a digest of the
 *     snapshot FACTS that produced this row"), and it is NOT the anti-pattern `attempt-budget.ts`
 *     warns about: that one hashes the whole world a decision was made from, so an unrelated
 *     column moves it. Hashing exactly the closed projection the event is defined over cannot be
 *     moved by an unrelated write, because no unrelated column is in it — which is a rule about
 *     matching the digest to the FACT, not a licence to hash one projection for every event.
 *
 *     The price is stated rather than hidden: a digest is not monotone, so a project that settles,
 *     reopens a task and settles again to a BYTE-IDENTICAL task set derives the key it already
 *     used and does not wake a second time. That is the intended reading. Waking a coordinator to
 *     judge a world it has already judged, with nothing whatsoever changed, is the self-referential
 *     loop §0 exists to remove.
 *
 *     `CRITERION_UNLANDED` no longer pays that price (`deliveryVersion`, since 2026-10-16): a task
 *     sent back and delivered again comes back DONE with work its first delivery never had, so
 *     something HAS changed — only nothing the pairs carry.
 */

/** The closed set of facts that may wake a coordinator. */
export const COORDINATOR_WAKE_EVENTS = [
  /** A task's bounded work attempt/turn ended and the task did not reach a settled status. */
  'ATTEMPT_ENDED_UNSETTLED',
  /** One attempt spent one of its six budget dimensions (`[K3]` §5). Produced by unit T5. */
  'ATTEMPT_BUDGET_SPENT',
  /** Every task filed under a project reached a terminal status. */
  'PROJECT_TASKS_SETTLED',
  /** That, AND every criterion the project states is satisfied with its work on the branch. */
  'PROJECT_ACCEPTANCE_LANDED',
  /** The last task serving one acceptance criterion reached DONE. */
  'CRITERION_READY',
  /** A criterion's work is finished and no merge receipt puts it on the default branch. */
  'CRITERION_UNLANDED',
  /** N10 appended a new immutable completion-evidence revision. */
  'COMPLETION_EVIDENCE_REVISED',
  /** A terminal result is durable but the control plane has not committed its completion ACK. */
  'COMPLETION_ACK_STALE',
  /**
   * A loosening edit to this project's acceptance criteria is held, waiting on the owner. Nothing
   * builds this fact since 2026-09-10 — the owner's card is drawn from the pending read rather than
   * delivered — and the spelling stays because the rows already written say it.
   */
  'CRITERIA_DECISION_PENDING',
  /**
   * A start of the task was refused before its run could begin: the runner would not stand a
   * checkout on the commit it was pinned to (`tasks/task-dispatch-refusal.ts`).
   */
  'TASK_DISPATCH_REFUSED',
  /**
   * A task that waits on prerequisites can now be started — every one of them is finished and on
   * the project's integration line — and it will not start by itself (`autoRunWhenReady = false`).
   *
   * Its producer is `dependent-ready.producer.ts`, which landed on main with migration 0299 while
   * this branch was cut, and it is named here and in `0303_project_settled_unmerged` for the reason
   * that migration states: every restatement of the database's CHECK is a revocation for the
   * spellings it leaves out, and one that names only this branch's own set would take
   * DEPENDENT_READY away from a producer that is already writing it.
   */
  'DEPENDENT_READY',
  /**
   * The project is settled and its integration line still carries work of its own that no receipt
   * puts on the upstream — commits nothing is going to move, because promotion candidates are
   * queued off landings and a settled project has no more of them.
   */
  'PROJECT_SETTLED_UNMERGED',
  /** A delivery raised a human-owned blocker that the coordinator must explain and hand off. */
  'PROJECT_BLOCKER_RAISED',
  /**
   * A task's run stopped working, nothing will wake it, and its task is unsettled with no evidence
   * waiting for a decision. Nothing else moves that task (`task-run-stopped.producer.ts`).
   */
  'TASK_RUN_STOPPED',
  /**
   * A promotion of this project's work reached MERGED: its branch is on the upstream. Every merge is
   * told, whether or not it finished the project (`project-merged.producer.ts`).
   */
  'PROJECT_MERGED_INTO_UPSTREAM',
  /**
   * Staged code tasks have settled with unlanded commits and no live `ProjectLandingCandidate` covers
   * them (agent-first-landing.md §5.1). Deduped by `(projectId, stagedDigest)` so the coordinator
   * wakes to decide whether to wait for parallel siblings or call `landing_submit_candidate`.
   */
  'LANDING_WORK_READY',
  /**
   * The account owner declined a landing candidate that was waiting for them. `DECLINED` is terminal,
   * and nothing else re-derives the staged work it carried (`landing-candidate-coordinator.producer.ts`).
   */
  'LANDING_CANDIDATE_DECLINED',
  /**
   * A landing had to start over a second time because its target branch moved, and holds are switched on for its
   * repository: its coordinator may ask the owner to hold the branch (docs/landing-hold-design.md R2).
   */
  'LANDING_HOLD_SUGGESTED',
] as const;

export type CoordinatorWakeEvent = (typeof COORDINATOR_WAKE_EVENTS)[number];

/**
 * Spellings the database still accepts and this unit no longer writes.
 *
 * `project_coordinator_wake` is an event log. When migration 0224 deleted the human step, the
 * three judgment events lost the word "human" — but rows already written say `HUMAN_SIGNOFF_*`
 * because that is what happened when they were written, and rewriting them would edit the log
 * rather than continue it. Migration 0226 retired a fourth the same way: it deleted the failure
 * continuation machinery outright, so nothing raises `FAILURE_CONTINUATION_ACTIONABLE` any more,
 * but the wakes that were raised are still what happened. So the CHECK accepts all four, this list
 * names the retired half, and `coordinator-wake.spec.ts` requires the union to equal the
 * constraint exactly: an event added to the database without appearing in one of these two lists
 * is still a failure.
 */
export const RETIRED_COORDINATOR_WAKE_EVENTS = [
  'HUMAN_SIGNOFF_REQUESTED',
  'HUMAN_SIGNOFF_DECIDED',
  'HUMAN_SIGNOFF_REQUEST_SUPERSEDED',
  'FAILURE_CONTINUATION_ACTIONABLE',
  // Retired the same way on 2026-09-02, when the judgment machinery was removed: each of these
  // five was a fact ABOUT a `task_judgment_request`, or about the exit-code result that decided
  // one, and neither the request nor the result exists any more. The wakes already raised are
  // still what happened.
  'EXECUTABLE_RESULT_RECORDED',
  'VERIFICATION_VERDICT_RECORDED',
  'EVIDENCE_JUDGMENT_REQUESTED',
  'EVIDENCE_JUDGMENT_DECIDED',
  'EVIDENCE_JUDGMENT_REQUEST_SUPERSEDED',
] as const;

/**
 * The closed set of ends one delivery of a fact can reach, and the one state that is not an end.
 *
 * Held here beside the events, and by a CHECK in the migration, for the reason the events are: the
 * values are frozen in a TypeScript module, and a second spelling of them is a second place to
 * drift. `coordinator-wake.spec.ts` requires this list to equal the constraint exactly, so a
 * status that reaches the database without appearing here is a failure rather than a surprise.
 *
 * Only `CLAIMED` is not terminal. Of the four that are, three are successes that go on holding the
 * fact's idempotency key (0174's index excludes `REFUSED` and nothing else), and they differ in
 * WHAT the fact was spent on — which is the question a reader of this ledger is asking:
 *
 *   * `SESSION_OPENED` — a new judgment session was created for it (`coordinator-judgment.service`).
 *   * `DELIVERED`      — it was handed to the project's standing coordinator conversation, which
 *     already existed (`coordinator-delivery.service`). No session row is created.
 *   * `CONSUMED`       — recorded against a named non-session consumer, and nothing more.
 *
 * `REFUSED` is the one that is not a success: it releases the key so the same fact may be
 * delivered again, and keeps the code it was refused with so that "it silently did nothing" is not
 * a state this table can be in.
 */
export const COORDINATOR_WAKE_STATUSES = [
  'CLAIMED',
  'SESSION_OPENED',
  'DELIVERED',
  'CONSUMED',
  'REFUSED',
] as const;

export type CoordinatorWakeStatus = (typeof COORDINATOR_WAKE_STATUSES)[number];

/**
 * What the fact is about. `CRITERION` has no row of its own — an acceptance criterion is a line of
 * the project's `acceptance_criteria` text, identified by `parseCriteria`'s content key — which is
 * why `subjectId` below is text rather than a uuid, exactly as `project_blocker.subject_id` is.
 */
export type WakeSubjectType = 'TASK' | 'PROJECT' | 'CRITERION' | 'JUDGMENT_REQUEST';

export interface WakeFact {
  event: CoordinatorWakeEvent;
  /** Which project's coordinator this wakes. Not part of the key — see `wakeIdempotencyKey`. */
  projectId: string;
  subjectType: WakeSubjectType;
  subjectId: string;
  subjectVersion: string;
  /**
   * Display and diagnosis, never an input to anything. It is deliberately outside the key, for the
   * reason `project_blocker` BL7 keeps `occurrences` out of one: a key that carries a field
   * nothing decides on is a key that changes when nothing has happened.
   */
  detail?: Record<string, unknown>;
}

/** The identity of the fact, without the parts of it that are only for a reader. */
export type WakeIdentity = Pick<WakeFact, 'event' | 'subjectType' | 'subjectId' | 'subjectVersion'>;

/**
 * Bumped only when the SHAPE of the key changes. In the key rather than beside it, so an old key
 * cannot silently match a new reading of the same fact — the reason `ACCEPTANCE_DIGEST_VERSION`
 * lives inside `acceptanceDigest`'s hash.
 */
export const WAKE_KEY_VERSION = 'cw:v1';

/**
 * §1's key: `cw:v1:<event>:<subjectType>:<subjectId>:<subjectVersion>`.
 *
 * Readable rather than hashed, the way `project_blocker.dedupe_key` is: a key nobody can read is a
 * key nobody can debug, and there is nothing secret in it. The project id is deliberately absent —
 * every subject id is either a uuid or already carries its project (`criterionSubjectId`), so
 * adding it would put a column in the key that cannot change the fact's identity.
 *
 * The signature is the first half of the winner-before-gate rule: this function cannot consult an
 * authorization decision because it is not given one.
 */
export function wakeIdempotencyKey(fact: WakeIdentity): string {
  return [
    WAKE_KEY_VERSION,
    fact.event,
    fact.subjectType,
    fact.subjectId,
    fact.subjectVersion,
  ].join(':');
}

/**
 * Finished, for the purposes of "there is nothing left to run here": the same two statuses
 * `project-graph-fold.ts` folds away, and the same pair `completionPolicy: ALL_CHILDREN_DONE`
 * settles a parent on.
 *
 * FAILED is deliberately NOT among them. A failed task is the single most important thing a
 * coordinator is woken FOR — that is `ATTEMPT_ENDED_UNSETTLED` — so counting it as settled would
 * let a project reach `PROJECT_TASKS_SETTLED` with a broken task in it and send the coordinator to
 * judge acceptance instead of the failure.
 */
export const SETTLED_TASK_STATUSES = ['DONE', 'CANCELLED'] as const;

export function isSettledTaskStatus(status: string): boolean {
  return (SETTLED_TASK_STATUSES as readonly string[]).includes(status);
}

/** One committed task row, reduced to the two columns the project-scoped facts are defined over. */
export interface TaskSettlement {
  taskId: string;
  status: string;
}

/**
 * §2's digest: sha256 over the sorted `(taskId, status)` pairs, and over nothing else.
 *
 * Sorted here rather than by the caller, because the caller is a SQL query whose row order is the
 * planner's business — and two callers reading the same rows in two orders must not derive two
 * versions of one fact. (`acceptanceDigest` sorts for the same reason and says so.)
 */
export function settlementVersion(tasks: readonly TaskSettlement[]): string {
  const pairs = tasks
    .map((task): [string, string] => [task.taskId, task.status])
    .sort((left, right) => compare(left[0], right[0]));
  return createHash('sha256').update(canonicalJson(pairs)).digest('hex');
}

/**
 * One task serving a criterion as `CRITERION_UNLANDED` is defined over it: its settlement, and
 * which of its deliveries that settlement is.
 */
export interface ServingDelivery extends TaskSettlement {
  /**
   * 0271's `task_progress.lifecycle_epoch`: how many times the task has left DONE, CANCELLED or
   * FAILED for OPEN or IN_PROGRESS. 0, or absent, for a task that never has.
   */
  lifecycleEpoch?: number;
}

/**
 * §2's digest for `CRITERION_UNLANDED`: `settlementVersion`'s pairs, with the lifecycle epoch added
 * to the pair of every task that has been sent back.
 *
 * WHY THE PAIRS ALONE WERE NOT ENOUGH
 * ===================================
 * A task sent back with `task_reopen` and delivered again is DONE again, so when nothing else under
 * its criterion moved — always, for a criterion one task serves — its pairs were the ones its first
 * delivery had already spent. The claim answered ALREADY_AWAKE and `CompletionInputRouter.spend`
 * stops there: nothing read what the new delivery changed, and the coordinator was told nothing. Up
 * to 2026-10-16, 4 of the 8 tasks in production that were reviewed, sent back and delivered again
 * had no `CRITERION_UNLANDED` wake after the send-back, every one of them the only task serving its
 * criterion. That is not §2's "nothing whatsoever changed": the delivery is new, and nobody has
 * judged it.
 *
 * The epoch is what tells the two deliveries apart. 0271's trigger advances it on every write that
 * reopens a task, whoever made it, and nothing else moves it — a renamed title or a progress report
 * leaves the version where it was. It is also the boundary `WakeDispositionService` already reads a
 * delivery by: what the task delivered since it was last sent back.
 *
 * WHY ONLY FOR A TASK THAT HAS ONE
 * ================================
 * A task never sent back keeps its bare pair, so a criterion none of whose work was ever sent back
 * derives byte for byte the version `settlementVersion` gave it: the key every such fact spent before
 * this change is held under. Folding in a 0 instead would have derived every unlanded criterion again
 * on deploy, and told its coordinator about the same work a second time.
 */
export function deliveryVersion(serving: readonly ServingDelivery[]): string {
  const entries = serving
    .map((task): [string, string] | [string, string, number] => (task.lifecycleEpoch
      ? [task.taskId, task.status, task.lifecycleEpoch]
      : [task.taskId, task.status]))
    // Sorted here for `settlementVersion`'s reason.
    .sort((left, right) => compare(left[0], right[0]));
  return createHash('sha256').update(canonicalJson(entries)).digest('hex');
}

/**
 * A criterion's subject id. The key used to be a hash of the criterion's WORDS, so two projects
 * stating the same condition in the same words shared one, and the project id in front was what
 * made this a name for one of them. Since the key became the criterion's own id
 * (`criterionKeyOf`) it names a single row by itself; the prefix stays because this string is a
 * persisted wake SUBJECT, and re-spelling one of those is a migration rather than a comment.
 */
export function criterionSubjectId(projectId: string, criterionKey: string): string {
  return `${projectId}:${criterionKey}`;
}

/**
 * `ATTEMPT_ENDED_UNSETTLED` — a task's bounded work attempt/turn is over and the task is not.
 *
 * `null` when the task DID settle, which is the ordinary end of a run and is not a fact anybody
 * has to judge. The decision is made here, from the two committed values, rather than by the
 * caller, so every producer of this fact agrees about what "unsettled" means.
 */
export function attemptEndedUnsettledFact(ended: {
  projectId: string;
  taskId: string;
  taskStatus: string;
  sessionId: string;
  /** Diagnosis only: terminal runs and legacy AWAITING_INPUT parked turns keep one fact shape. */
  sessionStatus?: string;
}): WakeFact | null {
  if (isSettledTaskStatus(ended.taskStatus)) return null;
  return {
    event: 'ATTEMPT_ENDED_UNSETTLED',
    projectId: ended.projectId,
    subjectType: 'TASK',
    subjectId: ended.taskId,
    subjectVersion: ended.sessionId,
    detail: {
      sessionId: ended.sessionId,
      taskStatus: ended.taskStatus,
      ...(ended.sessionStatus ? { sessionStatus: ended.sessionStatus } : {}),
    },
  };
}

/**
 * `ATTEMPT_BUDGET_SPENT` — one attempt reached one of `ATTEMPT_BUDGET_DIMENSIONS`.
 *
 * Keyed on the attempt and NOT on the dimension: an attempt that crosses two lines in one moment
 * has spent its budget once, and `evaluateAttemptBudget` already decides which dimension is
 * reported. Putting the dimension in the key would make the same exhausted attempt wake the
 * coordinator once per line it crossed. It rides in `detail`, where the reader wants it.
 *
 * Unit T5 is what produces this; the type, the key and this derivation are here so that when it
 * does, it does not invent a second spelling of the same fact.
 */
export function attemptBudgetSpentFact(spent: {
  projectId: string;
  taskId: string;
  sessionId: string;
  /** `[K3]` §1's closed set, taken from the module that owns it so T5 cannot invent a seventh. */
  dimension: AttemptBudgetDimension;
}): WakeFact {
  return {
    event: 'ATTEMPT_BUDGET_SPENT',
    projectId: spent.projectId,
    subjectType: 'TASK',
    subjectId: spent.taskId,
    subjectVersion: spent.sessionId,
    detail: { sessionId: spent.sessionId, dimension: spent.dimension },
  };
}

/**
 * `TASK_RUN_STOPPED` — a run has stopped working and its task is still owed something.
 *
 * Keyed on what ended rather than on the run, which is the difference from
 * `ATTEMPT_ENDED_UNSETTLED`: a run ends once, and a parked one can be spoken to and stop again. Each
 * stop is its own fact, so a coordinator that told the run something hears about it if the run stops
 * again with nothing to show. The run's last words ride in `detail`, which is what the message is
 * rendered from: they are the reason it stopped, and the one thing the fact cannot state itself.
 */
export function taskRunStoppedFact(stopped: {
  projectId: string;
  taskId: string;
  taskTitle: string;
  sessionId: string;
  /** Names what ended, within the session: see `RunStop`. */
  stopKey: string;
  lastWords: string | null;
}): WakeFact {
  return {
    event: 'TASK_RUN_STOPPED',
    projectId: stopped.projectId,
    subjectType: 'TASK',
    subjectId: stopped.taskId,
    subjectVersion: `${stopped.sessionId}:${stopped.stopKey}`,
    detail: {
      title: stopped.taskTitle,
      sessionId: stopped.sessionId,
      ...(stopped.lastWords ? { lastWords: stopped.lastWords } : {}),
    },
  };
}

/**
 * `TASK_RUN_STOPPED`, the timed form (`task-run-idle.ts`): a run has sat parked, with no evidence and
 * no progress, for longer than the idle threshold. Keyed on when its idle period began, so one period
 * is one fact and any activity that moves `idleSince` starts a new one. The event is the stop's, so
 * no migration is needed; `detail.idle` is what the message is rendered from.
 */
export function taskRunIdleFact(idle: {
  projectId: string;
  taskId: string;
  taskTitle: string;
  sessionId: string;
  idleSince: Date;
  lastProgress: string | null;
  lastWords: string | null;
}): WakeFact {
  return {
    event: 'TASK_RUN_STOPPED',
    projectId: idle.projectId,
    subjectType: 'TASK',
    subjectId: idle.taskId,
    subjectVersion: `${idle.sessionId}:idle:${idle.idleSince.getTime()}`,
    detail: {
      title: idle.taskTitle,
      sessionId: idle.sessionId,
      idleSince: idle.idleSince.toISOString(),
      lastProgress: idle.lastProgress,
      ...(idle.lastWords ? { lastWords: idle.lastWords } : {}),
    },
  };
}

/**
 * `TASK_RUN_STOPPED`, the blocked-line form (`project-line-blocked.ts`): an open integration item has
 * held other tasks' queued landings, and the run that must act on it has sat idle, for longer than the
 * blocked-line threshold. Keyed on the item and the run's idle period, so one period is one notice per
 * item, and a run that moved and went idle again is a new one. `detail.blockedLine` is what the message
 * is rendered from.
 */
export function lineBlockedFact(
  idle: {
    projectId: string;
    taskId: string;
    taskTitle: string;
    sessionId: string;
    idleSince: Date;
    lastProgress: string | null;
    lastWords: string | null;
    /** The line-sync item with no sync task filed: the task and session are the conflict's, and no run is idle. */
    awaitingSyncTask?: boolean;
  },
  line: {
    itemId: string;
    itemTitle: string;
    heldSince: Date;
    held: ReadonlyArray<{ taskId: string; title: string }>;
    escalationSeconds: number;
  },
): WakeFact {
  return {
    event: 'TASK_RUN_STOPPED',
    projectId: idle.projectId,
    subjectType: 'TASK',
    subjectId: idle.taskId,
    subjectVersion: `${idle.sessionId}:line:${line.itemId}:${idle.idleSince.getTime()}`,
    detail: {
      title: idle.taskTitle,
      sessionId: idle.sessionId,
      idleSince: idle.idleSince.toISOString(),
      lastProgress: idle.lastProgress,
      ...(idle.lastWords ? { lastWords: idle.lastWords } : {}),
      ...(idle.awaitingSyncTask ? { awaitingSyncTask: true } : {}),
      blockedLine: {
        itemId: line.itemId,
        itemTitle: line.itemTitle,
        heldSince: line.heldSince.toISOString(),
        held: line.held.map((task) => ({ taskId: task.taskId, title: task.title })),
        escalationSeconds: line.escalationSeconds,
      },
    },
  };
}

/**
 * `PROJECT_MERGED_INTO_UPSTREAM` — one promotion of this project reached MERGED.
 *
 * Keyed on the promotion: a promotion merges once, and the next merge is the next promotion. What the
 * message says rides in `detail`; the project's state after the merge is the coordinator's to read.
 */
export function projectMergedIntoUpstreamFact(merged: {
  projectId: string;
  promotionId: string;
  upstreamRef: string;
  mergedSha: string;
  taskCount: number;
  automatic: boolean;
}): WakeFact {
  return {
    event: 'PROJECT_MERGED_INTO_UPSTREAM',
    projectId: merged.projectId,
    subjectType: 'PROJECT',
    subjectId: merged.projectId,
    subjectVersion: merged.promotionId,
    detail: {
      promotionId: merged.promotionId,
      upstreamRef: merged.upstreamRef,
      mergedSha: merged.mergedSha,
      taskCount: merged.taskCount,
      automatic: merged.automatic,
    },
  };
}

/**
 * `TASK_DISPATCH_REFUSED` — a start of this task never became a run: the runner refused the
 * checkout its pinned commit would have been.
 *
 * Keyed on the refused run, like the two attempt facts: one refusal is one fact however many times
 * it is delivered, and a second start refused the same way is a second run and a second fact. The
 * refusal itself — code, commits, the prerequisites that landed them — rides in `detail`, which is
 * what the message is rendered from.
 */
export function taskDispatchRefusedFact(refused: {
  projectId: string;
  taskId: string;
  taskTitle: string;
  refusal: TaskDispatchRefusal;
}): WakeFact {
  const { refusal } = refused;
  return {
    event: 'TASK_DISPATCH_REFUSED',
    projectId: refused.projectId,
    subjectType: 'TASK',
    subjectId: refused.taskId,
    subjectVersion: refusal.sessionId ?? refusal.refusedAt,
    detail: {
      taskTitle: refused.taskTitle,
      sessionId: refusal.sessionId,
      code: refusal.code,
      fixAction: refusal.fixAction,
      baseSha: refusal.baseSha,
      ref: refusal.ref,
      missing: refusal.missing,
      reason: refusal.reason,
    },
  };
}

/**
 * One stated criterion as the two project-scoped facts REPORT it.
 *
 * In `PROJECT_TASKS_SETTLED`'s `detail` it is display and diagnosis like every other `detail`, and
 * it must not become part of THAT fact's identity: the version that event is keyed on is the task
 * settlement, so a criterion whose landing arrives later is the SAME settled project rather than a
 * second one. What the roster is for there is the message — a question about "these N conditions"
 * that does not carry them is a question nobody can answer — and the wake row a reader later opens
 * to find out which of them was missing.
 *
 * `PROJECT_ACCEPTANCE_LANDED` is the fact this roster is a CLAIM in rather than a note beside one,
 * so `acceptanceLandingVersion` hashes it. The two readings do not conflict: one event is about a
 * task set and mentions the criteria, the other is about the criteria and cannot be stated without
 * them.
 *
 * `satisfied` is a boolean rather than a coverage word because it is the only value the reader is
 * shown; which of the three coverages produced it belongs to the unit that decided it.
 */
export interface SettledCriterionReport {
  /** The criterion's stable key, as `project_get` spells it. */
  key: string;
  /** The condition itself. */
  text: string;
  /** Every task serving it is DONE, and at least one does. */
  satisfied: boolean;
  landing: CriterionLanding;
  /** The work that serves it, named so the reader can see what the claim rests on. */
  serving: ReadonlyArray<{ taskId: string; title: string; status: string }>;
}

/**
 * `PROJECT_TASKS_SETTLED` — every task filed under the project reached a terminal status.
 *
 * `null` when one has not, and `null` for a project with no tasks at all: an empty project has not
 * finished its work, it has not been given any, and waking a coordinator to judge the acceptance
 * of nothing is the emptiest possible version of §0's loop.
 *
 * `criteria` defaults to empty because it is display only: a caller with nothing to say about the
 * project's stated conditions still derives exactly the same fact, with exactly the same key.
 */
export function projectTasksSettledFact(
  projectId: string,
  tasks: readonly TaskSettlement[],
  criteria: readonly SettledCriterionReport[] = [],
): WakeFact | null {
  if (tasks.length === 0) return null;
  if (!tasks.every((task) => isSettledTaskStatus(task.status))) return null;
  return {
    event: 'PROJECT_TASKS_SETTLED',
    projectId,
    subjectType: 'PROJECT',
    subjectId: projectId,
    subjectVersion: settlementVersion(tasks),
    detail: { taskCount: tasks.length, criteria },
  };
}

/**
 * §2's digest for the fact below: the settled task set AND what every stated criterion reports.
 *
 * Two independently moving projections in one version, which §2 permits for exactly the reason it
 * permits `settlementVersion`: both are inside the closed projection the event is defined over,
 * and no column outside it is hashed. `PROJECT_ACCEPTANCE_LANDED` is a claim about a task set AND
 * about a criteria roster, so a version naming only one of them would stand still while the other
 * moved — which is the whole of the defect this fact exists to repair.
 *
 * `satisfied` and `landing` are constant TODAY, because the predicate below admits the fact only
 * when every criterion reports `true` and `LANDED`. They are hashed anyway, and that is not
 * decoration: a predicate later loosened to admit some other combination must not be able to
 * derive a key an earlier, stricter reading already spent. The criterion KEY is what does the work
 * in the meantime — a ruler that gains or loses a condition is a different question to ask.
 *
 * A criterion whose WORDS were rewritten under the same key is deliberately not in here. That
 * changes which ruler a confirmation is about rather than whether this fact holds, and
 * `standardSetVersion` / `criteriaSemanticRevision` already answer it where it is asked: the
 * project's confirmation read reports "confirmed, about criteria that have since been rewritten"
 * as its own state. Folding it in here would raise this fact again for an edit that changed
 * nothing about where the work is.
 */
export function acceptanceLandingVersion(
  tasks: readonly TaskSettlement[],
  criteria: readonly SettledCriterionReport[],
): string {
  const landings = criteria
    .map((criterion): [string, boolean, CriterionLanding] =>
      [criterion.key, criterion.satisfied, criterion.landing])
    // Sorted here for `settlementVersion`'s reason: the roster arrives in a query's row order, and
    // two readers of the same rows must not derive two versions of one fact.
    .sort((left, right) => compare(left[0], right[0]));
  return createHash('sha256')
    .update(canonicalJson([settlementVersion(tasks), landings]))
    .digest('hex');
}

/**
 * `PROJECT_ACCEPTANCE_LANDED` — every task is terminal AND every stated criterion is satisfied
 * with its work on the default branch.
 *
 * WHY THIS IS AN EVENT AND NOT A BRANCH OF `PROJECT_TASKS_SETTLED`
 * ===============================================================
 * It was a branch, for one commit, and the branch could not deliver. `PROJECT_TASKS_SETTLED` is
 * keyed on `settlementVersion` — the task set and nothing else — which is right for what that
 * event says. But merge receipts are written by paths the task write path does not touch, and the
 * order they actually arrive in is: the last task settles while the work is still on a branch, the
 * fact is derived and SPENT on a judgment session, and the receipt lands afterwards with no task
 * write anywhere near it. The roster has flipped; the task set has not moved a byte; the key is
 * the one already spent. The card could then never be sent — not "later", never — until some
 * unrelated task write happened to move the digest.
 *
 * `criterionUnlandedFact` below has the sentence this is the other half of: "When the receipts
 * complete, the answer stops being this fact at all." What it stops being is that one. What it
 * starts being is this one, and that is a second FACT rather than a second version of the first,
 * which is the distinction that paragraph draws when it refuses to fold receipts into
 * `settlementVersion`: doing so would make PARTIAL landing a second fact about one unfinished
 * situation. This event admits no partial state. Every criterion satisfied and landed, or nothing
 * — so a project on its way to landing derives it zero times, and the moment it arrives it derives
 * a key nothing has ever claimed. No key is spent early, because there is nothing to spend until
 * the answer is complete.
 *
 * `null` for a project that states NO criteria, and the emptiness is the reason rather than an
 * oversight: `[].every` is vacuously true, and "these zero conditions express your goal" is not a
 * question anybody can answer. Such a project is `PROJECT_TASKS_SETTLED` and nothing more.
 *
 * The roster reaches `detail` and the version from the same argument, and they take different
 * things out of it. `detail` gets all of it, because the card has to carry the question it is
 * asking. The version takes `key`, `satisfied` and `landing` and leaves `text` and `serving`
 * behind — so re-titling a task that served a criterion changes what the card SAYS and cannot
 * change which fact it is.
 */
export function projectAcceptanceLandedFact(
  projectId: string,
  tasks: readonly TaskSettlement[],
  criteria: readonly SettledCriterionReport[],
): WakeFact | null {
  if (tasks.length === 0) return null;
  if (!tasks.every((task) => isSettledTaskStatus(task.status))) return null;
  if (criteria.length === 0) return null;
  if (!criteria.every((criterion) => criterion.satisfied && criterion.landing === 'LANDED')) {
    return null;
  }
  return {
    event: 'PROJECT_ACCEPTANCE_LANDED',
    projectId,
    subjectType: 'PROJECT',
    subjectId: projectId,
    subjectVersion: acceptanceLandingVersion(tasks, criteria),
    detail: { taskCount: tasks.length, criteria },
  };
}

/**
 * `CRITERION_READY` — the last task serving one acceptance criterion reached DONE.
 *
 * DONE, not settled: a cancelled task serves no criterion, and a criterion whose work was
 * abandoned is not ready to be judged. That is a deliberately different predicate from
 * `projectTasksSettledFact`'s, because the two events ask different questions — "is there anything
 * left running" against "is this claim now backed".
 *
 * `serving` is a parameter rather than a query because this function predates the edge. Migration
 * 0232 landed it since, on the work side: `task.criterion_definition_id` records which criterion a
 * piece of work says it serves, and `readCriterionSatisfaction` already answers from it, so the
 * producer of this event is one query away. See `coordinator-wake.spec.ts` for the derivation's
 * own tests.
 */
export function criterionReadyFact(
  projectId: string,
  criterionKey: string,
  serving: readonly TaskSettlement[],
): WakeFact | null {
  if (serving.length === 0) return null;
  if (!serving.every((task) => task.status === 'DONE')) return null;
  return {
    event: 'CRITERION_READY',
    projectId,
    subjectType: 'CRITERION',
    subjectId: criterionSubjectId(projectId, criterionKey),
    subjectVersion: settlementVersion(serving),
    detail: { criterionKey, taskCount: serving.length },
  };
}

/**
 * `CRITERION_UNLANDED` — a criterion's work is finished and none of it is on the default branch.
 *
 * WHY THIS IS `CRITERION_READY` PLUS ONE CLAUSE, AND NOT A SECOND SHAPE
 * ====================================================================
 * The two questions are asked about the same subject in the same unit, and the honest reading of
 * the second is "the first, and the result is nowhere anybody can get at it". So the readiness
 * predicate is restated here in full rather than approximated: a non-empty serving set, every
 * member of it DONE. Cutting this one per TASK instead would say "this branch is not on main"
 * about a piece of work whose SIBLINGS are still running, which is not a fact anybody can act on —
 * merging one of three unfinished contributions to a criterion is not what a coordinator would do
 * with it.
 *
 * `landing` is the answer this event exists to carry and it arrives as a parameter, computed by
 * the module that owns what a merge receipt means. It is deliberately not recomputed here: the
 * three-valued vocabulary, the two results that count and the branch names that count are one
 * reading in one place, and a second one in a fact reducer would be a second definition of
 * "landed" that could drift from the one a person is shown.
 *
 * `null` for `LANDED`, which is the ordinary end of a piece of work and the whole point of the
 * pairing: the only difference between a criterion that produces this fact and one that does not
 * is whether a receipt exists.
 *
 * THE VERSION IS THE SETTLEMENT, AND NOT THE RECEIPTS
 * ==================================================
 * The settlement again, so one finished task set wakes a coordinator about its landing at most
 * once — counting a task sent back and delivered again as a new delivery (`deliveryVersion`).
 * Folding the receipts into the version instead would make PARTIAL progress towards landing — one
 * of three serving tasks merged, the criterion still not on main — a second fact about the same
 * unfinished situation, which is §0's loop with a merge in the middle of it. When the receipts
 * complete, the answer stops being this fact at all.
 */
export function criterionUnlandedFact(
  projectId: string,
  criterionKey: string,
  serving: readonly ServingDelivery[],
  landing: CriterionLanding,
): WakeFact | null {
  if (landing === 'LANDED') return null;
  if (serving.length === 0) return null;
  if (!serving.every((task) => task.status === 'DONE')) return null;
  return {
    event: 'CRITERION_UNLANDED',
    projectId,
    subjectType: 'CRITERION',
    subjectId: criterionSubjectId(projectId, criterionKey),
    subjectVersion: deliveryVersion(serving),
    detail: { criterionKey, taskCount: serving.length, landing },
  };
}

/**
 * A blocker is a separate wake from the landing fact that exposed it.
 *
 * The landing fact is consumed after it has been observed; using it again to notify the standing
 * conversation would either duplicate its delivery or require the coordinator to infer a blocker
 * from a consumed row. This fact names the blocker episode itself, so one episode gets one durable
 * coordinator message and a later episode gets a new key.
 */
export function projectBlockerRaisedFact(input: {
  projectId: string;
  blockerId: string;
  taskId: string;
  detail: Record<string, unknown>;
}): WakeFact {
  return {
    event: 'PROJECT_BLOCKER_RAISED',
    projectId: input.projectId,
    subjectType: 'TASK',
    subjectId: input.taskId,
    subjectVersion: input.blockerId,
    detail: input.detail,
  };
}

/**
 * `DEPENDENT_READY` — a task that waits on prerequisites can now be started, and nothing will
 * start it unless somebody decides to.
 *
 * WHY THIS IS A FACT AT ALL
 * =========================
 * A prerequisite's landing receipt releases the tasks downstream of it (contract §2.5 J10), and
 * for a dependent with `autoRunWhenReady = true` "releases" means the platform starts it. For one
 * with `autoRunWhenReady = false` it meant nothing: the dispatch skips it by design, and no other
 * fact in this set is about it. On 2026-09-23 a project stood still for hours that way — its last
 * prerequisite had landed, its coordinator was awake and had just been told about that landing,
 * and the one task left was never started, because being startable reached nobody. Starting it is
 * the coordinator's decision (the flag says so), and this is the fact that puts the decision in
 * front of it. It does not start anything.
 *
 * THE PREDICATE IS THE PRODUCER'S, AND IT IS BORROWED
 * ===================================================
 * "Startable" is `manualRunnableTaskSql` — the execute gate's own predicate, which reaches the
 * dependency rule through `dependenciesSatisfiedSql` and therefore requires every prerequisite to
 * be DONE, verified and LANDED on its project's integration line (§2.5 J9), exactly as the
 * dispatch that starts an auto-run dependent does. It is SQL, so it is applied where the rows are
 * read (`dependent-ready.producer.ts`) and not restated here over a row: a second spelling of
 * "startable" in TypeScript would be a second answer to the question the Run button asks.
 *
 * THE VERSION IS THE DEPENDENT'S DISPATCH EPOCH
 * =============================================
 * `task_dispatch_epoch.epoch` (0137, 0154) advances when the task's own `status` or `run_at`
 * moves, when a prerequisite's `status` moves and when its own set of prerequisites changes —
 * which is to say, every time this task may have become ready AGAIN — and it does not move for a
 * merge receipt, a comment, a title, or anything else. It is the generation the automatic door
 * already names its dispatch by (`dep:<taskId>:<epoch>`), so the fact that tells a coordinator
 * "you may start this" and the dispatch that would have started it by itself are keyed on the same
 * moment. So:
 *
 *   * the same readiness re-derived — a receipt reported twice, a promotion that lands the same
 *     work on the upstream too, the prerequisite's completion edge running again — is one fact;
 *   * a prerequisite that is reopened, redone and landed again moved the epoch twice, and is a
 *     second fact, because the work the task would start on is not the work it was told about.
 */
export function dependentReadyFact(ready: {
  projectId: string;
  /** The dependent: the task that can now be started. */
  taskId: string;
  /** Display only — the message names the task by it. */
  title: string;
  /** `task_dispatch_epoch.epoch` at the read that found it startable. */
  dispatchEpoch: bigint | number | string;
}): WakeFact {
  return {
    event: 'DEPENDENT_READY',
    projectId: ready.projectId,
    subjectType: 'TASK',
    subjectId: ready.taskId,
    subjectVersion: String(ready.dispatchEpoch),
    detail: { title: ready.title },
  };
}
/**
 * One task's work that is on the integration line and is not on the upstream, as this fact names it.
 *
 * `sha` is the commit the platform can point at for it — what the receipt that put it on the line
 * recorded as the tip that landing produced, and the commit it merged when the line took the work
 * without moving (an `ALREADY_MERGED` into a branch that already carried it names no tip). A reader
 * going to look will find it on the line and not on the upstream; that is the whole of the claim.
 */
export interface UnmergedLineWork {
  taskId: string;
  title: string;
  sha: string;
}

/**
 * §2's digest for the fact below: sha256 over the sorted `(taskId, sha)` pairs, and nothing else.
 *
 * The same shape `settlementVersion` has and for the same reason: the fact is defined over exactly
 * these pairs, so a task that is retitled does not move it and a second commit of the same task's
 * arriving on the line does. Sorted here rather than by the caller, which reads its rows in a
 * query's order.
 *
 * Why the pairs and not the sha list alone: two tasks whose work sits at the same commit (a rebase
 * that made one branch carry both) are two pieces of work, and collapsing them would derive one
 * fact where the reader is being told about two.
 */
export function unmergedLineVersion(work: readonly UnmergedLineWork[]): string {
  const pairs = work
    .map((entry): [string, string] => [entry.taskId, entry.sha])
    .sort((left, right) => compare(left[0], right[0]));
  return createHash('sha256').update(canonicalJson(pairs)).digest('hex');
}

/**
 * `PROJECT_SETTLED_UNMERGED` — the project is settled, and work of its own is still sitting on its
 * integration line, in no receipt's answer on the upstream.
 *
 * WHY A SETTLED PROJECT NEEDS ONE MORE FACT
 * =========================================
 * Every promotion candidate is made off a landing: `considerCandidate` runs when the queue gets
 * shorter, and the landing that would have made one for the tip this fact is about happened BEFORE
 * the work existed — the job answered `ALREADY_LANDED` and went terminal while the session's last
 * commit was still being written. So the tip moves onto the line with no landing behind it, nothing
 * considers a candidate for it, and a project that has settled stops taking the writes that would
 * have re-derived anything. On 2026-09-23 project `34ODoUKJGEsfbgcJDGS4q` was DONE with commit
 * `d6b55d2d8` on `project/34ODoUKJGEsfbgcJDGS4q` and nothing anywhere saying so: it sat there until a
 * person looked, and a person looking is not a mechanism.
 *
 * WHY IT IS NOT ANOTHER `CRITERION_UNLANDED`
 * ==========================================
 * That fact is about a stated criterion whose work has not reached the default branch, and a project
 * cannot be settled while one of its criteria reads that way — every criterion is `LANDED` before
 * the projection says DONE. What is left over after that is work the criteria do not name: a task's
 * later commit, an acceptance task's own branch, a task that serves no criterion at all. This is
 * the fact about THAT, and it is why it is cut on the project and not on a criterion.
 *
 * The version moves when the leftover MOVES — a second commit, another task joining it, one of them
 * landing — and stands still while anything else is written. A leftover that only got shorter is a
 * new version but no news, and the producer does not deliver it. It is `null` for no leftover at all, which is the ordinary end of a project
 * that merged everything it made, and the whole of the negative half of this rule.
 */
export function projectSettledUnmergedFact(
  projectId: string,
  work: readonly UnmergedLineWork[],
): WakeFact | null {
  if (work.length === 0) return null;
  const commits = [...new Set(work.map((entry) => entry.sha))].sort();
  return {
    event: 'PROJECT_SETTLED_UNMERGED',
    projectId,
    subjectType: 'PROJECT',
    subjectId: projectId,
    subjectVersion: unmergedLineVersion(work),
    detail: {
      taskCount: work.length,
      commits,
      tasks: work.map((entry) => ({ taskId: entry.taskId, title: entry.title, sha: entry.sha })),
    },
  };
}

/** One staged code task whose commits are ready to be submitted in a `ProjectLandingCandidate`. */
export interface StagedLandingTask {
  taskId: string;
  title: string;
  sha: string;
  targetRef?: string;
}

/**
 * What separates one episode of the same uncovered staged task set from an earlier one:
 *   - `reopenedAt`: when the owner reopened the project (present while the reopen stands);
 *   - `latestUncoveringCandidateId`: newest terminal non-landed candidate (excluding `DECLINED`,
 *     which has its own `LANDING_CANDIDATE_DECLINED` wake) that covered any of these staged tasks.
 *
 * When both are absent/null, `landingWorkReadyVersion` hashes the bare `(taskId, sha)` pairs so
 * existing keys stay byte-identical.
 */
export interface LandingWorkReadyEpisode {
  reopenedAt?: Date | string | null;
  latestUncoveringCandidateId?: string | null;
}

function normalizeEpisodeReopenedAt(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * §2's digest for `LANDING_WORK_READY`: sha256 over the sorted `(taskId, sha)` pairs, plus an
 * optional episode component (`reopenedAt` and/or newest uncovering terminal candidate id) when
 * present — so retitling a task does not re-wake the coordinator, a newly staged task or commit
 * moves the digest, and reopening a project or cancelling/superseding a candidate with no
 * replacement wakes the coordinator once for the new episode instead of permanently deduping as
 * `ALREADY_AWAKE` (agent-first-landing.md §5.1).
 */
export function landingWorkReadyVersion(
  tasks: readonly StagedLandingTask[],
  episode?: LandingWorkReadyEpisode,
): string {
  const pairs = tasks
    .map((entry): [string, string] => [entry.taskId, entry.sha])
    .sort((left, right) => compare(left[0], right[0]) || compare(left[1], right[1]));
  const reopenedAt = normalizeEpisodeReopenedAt(episode?.reopenedAt);
  const candidateId = episode?.latestUncoveringCandidateId?.trim() || null;
  const material = reopenedAt !== null || candidateId !== null
    ? [pairs, { reopenedAt, candidateId }]
    : pairs;
  return createHash('sha256').update(canonicalJson(material)).digest('hex');
}

/**
 * `LANDING_WORK_READY` — staged code tasks have settled with commits not yet covered by any live
 * `ProjectLandingCandidate` (agent-first-landing.md §5.1).
 *
 * `null` when there are no unlanded staged tasks to consider.
 */
export function landingWorkReadyFact(
  projectId: string,
  staged: readonly StagedLandingTask[],
  episode?: LandingWorkReadyEpisode,
): WakeFact | null {
  if (staged.length === 0) return null;
  const commits = [...new Set(staged.map((entry) => entry.sha))].sort();
  const reopenedAt = normalizeEpisodeReopenedAt(episode?.reopenedAt);
  const latestUncoveringCandidateId = episode?.latestUncoveringCandidateId?.trim() || null;
  return {
    event: 'LANDING_WORK_READY',
    projectId,
    subjectType: 'PROJECT',
    subjectId: projectId,
    subjectVersion: landingWorkReadyVersion(staged, episode),
    detail: {
      taskCount: staged.length,
      commits,
      tasks: staged.map((entry) => ({
        taskId: entry.taskId,
        title: entry.title,
        sha: entry.sha,
        ...(entry.targetRef ? { targetRef: entry.targetRef } : {}),
      })),
      ...(reopenedAt ? { reopenedAt } : {}),
      ...(latestUncoveringCandidateId ? { latestUncoveringCandidateId } : {}),
    },
  };
}

/** The candidate a `LANDING_CANDIDATE_DECLINED` fact is about, as committed. */
export interface LandingCandidateWakeSubject {
  projectId: string;
  candidateId: string;
  upstreamRef: string;
  gateVerdict: string | null;
  gateSummary: string | null;
  taskCount: number;
}

/**
 * `LANDING_CANDIDATE_DECLINED` — the account owner declined a candidate that was `AWAITING_OWNER`.
 *
 * Keyed on the candidate, as `PROJECT_MERGED_INTO_UPSTREAM` is: `DECLINED` is terminal, so a
 * candidate is declined once, and a redelivery or a second press of Decline is the same fact. The
 * owner's reason rides in `detail` verbatim (null when none was typed), beside the explicit reason kind
 * the owner chose (`DO_NOT_LAND` | `NEEDS_CHANGES`); both are display, not identity.
 */
export function landingCandidateDeclinedFact(
  declined: LandingCandidateWakeSubject & {
    declineReason: string | null;
    declineReasonKind: 'DO_NOT_LAND' | 'NEEDS_CHANGES';
  },
): WakeFact {
  return {
    event: 'LANDING_CANDIDATE_DECLINED',
    projectId: declined.projectId,
    subjectType: 'PROJECT',
    subjectId: declined.projectId,
    subjectVersion: declined.candidateId,
    detail: {
      candidateId: declined.candidateId,
      upstreamRef: declined.upstreamRef,
      gateVerdict: declined.gateVerdict,
      gateSummary: declined.gateSummary,
      declineReason: declined.declineReason,
      declineReasonKind: declined.declineReasonKind,
      taskCount: declined.taskCount,
    },
  };
}

/**
 * `LANDING_HOLD_SUGGESTED` — a landing started over again because its target branch moved. Keyed on the first candidate
 * of the chain, so a chain is told once however often it goes on to start over.
 */
export function landingHoldSuggestedFact(suggested: {
  projectId: string;
  rootCandidateId: string;
  candidateId: string;
  upstreamRef: string;
  startedOver: number;
}): WakeFact {
  return {
    event: 'LANDING_HOLD_SUGGESTED',
    projectId: suggested.projectId,
    subjectType: 'PROJECT',
    subjectId: suggested.projectId,
    subjectVersion: suggested.rootCandidateId,
    detail: {
      candidateId: suggested.candidateId,
      upstreamRef: suggested.upstreamRef,
      startedOver: suggested.startedOver,
    },
  };
}
