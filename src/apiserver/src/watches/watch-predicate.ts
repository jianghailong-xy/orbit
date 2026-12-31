/**
 * The Watch predicate grammar (docs/watch-contract.md §2, §12) and what each leaf means against the rows
 * it names.
 *
 * Pure: nothing here reads a database or a clock. `WatchEvaluatorService` reads the leaves'
 * `sourceColumns` inside its evaluating transaction and hands the rows in, together with that
 * transaction's `now()`; this only decides. The leaves call the derivations the rest of the server
 * already answers the same questions with — `turnStateOf`, `deriveSessionRunState`,
 * `deriveSessionLifecycleState` — so a watch cannot disagree with `session_create(wait)` or the session
 * list about whether a turn settled or a session ended.
 *
 * The progress leaves read `task_progress`: the numbers and the phase a reporter stated, and when the
 * position last changed. A report's message is not among the rows a leaf is handed, so no wording in it
 * can make a threshold hold or a stall end.
 *
 * The job leaf reads the two session columns the runner's job reports keep: which runner-hosted jobs
 * are in flight (`running_bg_jobs`) and when each one's output last moved, in this server's timebase
 * (`running_bg_job_activity`, see sessions/background-job-activity.ts). Nothing a job printed is among
 * them, so no output can make a job read as quiet or as busy; only whether it moved.
 */
import {
  deriveSessionLifecycleState,
  deriveSessionRunState,
  SessionLifecycleState,
  TASK_PROGRESS_LIMITS,
  TaskStatus,
  WATCH_LIMITS,
  type WatchTargetObservation,
} from '@orbit/shared';

import { runIsOver } from '../common/session-release';
import {
  ARMED_RETRY,
  isSessionExecuting,
  PENDING_WAKEUP,
  RESUME_WATCH,
  SANDBOX_ON_ITS_WAY,
  type SessionWorkingRow,
} from '../common/session-working';
import { sessionHasEnded } from '../runner-api/background-job-wake';
import { readBgJobActivity } from '../sessions/background-job-activity';
import { turnStateOf } from '../sessions/session-turn-state';

/** The newest grammar this build evaluates. */
export const WATCH_PREDICATE_VERSION = 5;
/** Every grammar this build evaluates. A watch stored under another version is left to a build that serves it. */
export const WATCH_PREDICATE_VERSIONS: readonly number[] = [1, 2, 3, 4, 5];

export type WatchTargetKind = 'SESSION' | 'TASK' | 'LANDING_HOLD';

/** Every leaf, and the one kind of target it can be asked about (contract `leaves[].targetKind`). */
export const WATCH_LEAF_TARGET_KIND = {
  SESSION_TURN_SETTLED: 'SESSION',
  SESSION_RUN_TERMINAL: 'SESSION',
  SESSION_LIFECYCLE_TERMINAL: 'SESSION',
  SESSION_NEEDS_ATTENTION: 'SESSION',
  TASK_TERMINAL: 'TASK',
  TASK_FAILED: 'TASK',
  TASK_DONE: 'TASK',
  TASK_PROGRESS_AT_LEAST: 'TASK',
  TASK_NO_PROGRESS_FOR: 'TASK',
  SESSION_JOB_NO_OUTPUT_FOR: 'SESSION',
  SESSION_QUIESCENT: 'SESSION',
  LANDING_HOLD_FREE: 'LANDING_HOLD',
} as const satisfies Record<string, WatchTargetKind>;

export type WatchLeaf = keyof typeof WATCH_LEAF_TARGET_KIND;

/** The grammar version each leaf first appears in (contract `leaves[].sinceVersion`). */
export const WATCH_LEAF_SINCE_VERSION: Readonly<Record<WatchLeaf, number>> = {
  SESSION_TURN_SETTLED: 1,
  SESSION_RUN_TERMINAL: 1,
  SESSION_LIFECYCLE_TERMINAL: 1,
  SESSION_NEEDS_ATTENTION: 1,
  TASK_TERMINAL: 1,
  TASK_FAILED: 1,
  TASK_DONE: 1,
  TASK_PROGRESS_AT_LEAST: 2,
  TASK_NO_PROGRESS_FOR: 2,
  SESSION_JOB_NO_OUTPUT_FOR: 3,
  SESSION_QUIESCENT: 4,
  LANDING_HOLD_FREE: 5,
};

const PROGRESS_LEAVES: ReadonlySet<WatchLeaf> = new Set(['TASK_PROGRESS_AT_LEAST', 'TASK_NO_PROGRESS_FOR']);
const JOB_LEAVES: ReadonlySet<WatchLeaf> = new Set(['SESSION_JOB_NO_OUTPUT_FOR']);
const QUIESCENT_LEAVES: ReadonlySet<WatchLeaf> = new Set(['SESSION_QUIESCENT']);

/**
 * A job id as bg_run hands it out (runner-go newBgJobID: `bgj_` and twelve hex digits), with room for a
 * longer one. It is the only free-form value a predicate may carry, so it is held to this shape: no space,
 * no punctuation, nothing a reader could take for an expression.
 */
export const WATCH_JOB_ID = /^bgj_[0-9a-z]{1,64}$/;

export type WatchLeafParams = { current: number } | { percent: number } | { seconds: number; jobId?: string };

/** One leaf as a term asks it: the leaf, and its parameters when it takes any. */
export interface WatchLeafTest {
  leaf: WatchLeaf;
  params?: WatchLeafParams;
}

export type WatchPredicate =
  | { kind: 'ALL' | 'ANY'; over: 'ALL_TARGETS'; leaf: WatchLeaf; params?: WatchLeafParams }
  | { kind: 'AT_LEAST'; count: number; over: 'ALL_TARGETS'; leaf: WatchLeaf; params?: WatchLeafParams }
  | { kind: 'ALL_OF' | 'ANY_OF'; operands: WatchPredicate[] };

/**
 * One runner-hosted job a session has in flight: its bg_run id, and when its output last moved in this
 * server's timebase (ms), or null when no runner has said (one that predates `idleMs`).
 */
export interface WatchSessionJob {
  id: string;
  lastOutputAt: number | null;
}

/** A Task's reported position in its current lifecycle epoch. Nothing reported yet: every field null. */
export interface WatchTaskProgress {
  phase: string | null;
  current: number | null;
  total: number | null;
  lastProgressAt: Date | null;
}

/** One target's source columns, as the evaluating transaction read them. */
export type WatchTargetFact =
  | {
      kind: 'TASK';
      status: string;
      /** `task_progress.lifecycle_epoch`, 0 for a Task never reopened. */
      epoch: number;
      /** When that epoch began: the Task's creation for epoch 0. */
      epochStartedAt: Date;
      progress: WatchTaskProgress;
    }
  | {
      kind: 'SESSION';
      /** CONVERSATION, or LANDING for the platform-driven container a landing subject opens. */
      sessionKind: string;
      /** The word the session reads on the wire (session-legacy-words.ts): what an observation records. */
      status: string;
      /** Where a held session's turn stands (session-turn-state.ts); null when parked or released. */
      turnState: string | null;
      /** `session.finished_at`: the release column. */
      finishedAt: Date | null;
      endReason: string | null;
      completedAt: Date | null;
      archivedAt: Date | null;
      deletedAt: Date | null;
      /** An `approval` row for the session is PENDING. */
      pendingApproval: boolean;
      /** `running_bg_jobs`, each with its instant from `running_bg_job_activity` (`sessionJobsOf`). */
      jobs: readonly WatchSessionJob[];
      /**
       * What SESSION_QUIESCENT reads beside the columns above (common/session-working.ts): the work running
       * outside a dispatched turn, and what is armed to give the session a turn without a message.
       */
      engineTurnActive: boolean;
      runningSubagents: readonly string[];
      retryAt: Date | null;
      /** An ACTIVE RESUME_SESSION watch has this session as its observer. */
      hasResumeWatch: boolean;
      /** A PENDING scheduled wake-up is queued for this session. */
      hasPendingWakeup: boolean;
      /** A sandbox that runs for this session has not started yet (`SANDBOX_ON_ITS_WAY`). */
      hasSandboxOnItsWay: boolean;
    }
  | {
      kind: 'LANDING_HOLD';
      /** `landing_hold.state`. */
      status: string;
      /** A hold on the same branch, this one or a later one, is TAKING, HELD or DRAINING. */
      branchHeld: boolean;
    };

type WatchSessionFact = Extract<WatchTargetFact, { kind: 'SESSION' }>;

function workingRow(fact: WatchSessionFact): SessionWorkingRow {
  return {
    turnState: fact.turnState,
    finishedAt: fact.finishedAt,
    engineTurnActive: fact.engineTurnActive,
    runningSubagents: fact.runningSubagents,
    runningBgJobs: fact.jobs.map((job) => job.id),
    hasResumeWatch: fact.hasResumeWatch,
    hasPendingWakeup: fact.hasPendingWakeup,
    hasSandboxOnItsWay: fact.hasSandboxOnItsWay,
    retryAt: fact.retryAt,
  };
}

/** SESSION_TURN_SETTLED: no turn of the session is queued or in flight. */
function turnSettled(fact: WatchSessionFact): boolean {
  const turn = turnStateOf(fact);
  return turn !== 'QUEUED' && turn !== 'IN_FLIGHT';
}

/** SESSION_QUIESCENT's first half: something is running for the session (`isSessionExecuting`). */
export function sessionFactExecuting(fact: WatchSessionFact): boolean {
  return isSessionExecuting(workingRow(fact));
}

/**
 * SESSION_QUIESCENT's second half: nothing is executing, and something will still give the session a turn
 * without anybody sending it a message. The shared module's `sessionWillWake` reads its three facts on any
 * status; this reads them as what acts on them does:
 *
 * - a RESUME_SESSION watch and a scheduled wake-up reach a session only while it has not ended
 *   (`sessionHasEnded`, which every machine wake asks first), so on an ended or filed session either one is
 *   stale and wakes nobody; so does a sandbox not started yet, which the sandbox sweep cancels once its
 *   session has ended;
 * - an armed retry is re-sent by the auto-retry sweep to a session that is not filed away, a FAILED one
 *   included (the sweep's own `completedAt`/`deletedAt` filter), so it counts while the session is Open.
 */
export function sessionFactWakeArmed(fact: WatchSessionFact): boolean {
  if (sessionFactExecuting(fact)) return false;
  const row = workingRow(fact);
  if (ARMED_RETRY.holds(row) && deriveSessionLifecycleState(fact) === SessionLifecycleState.OPEN) return true;
  return !sessionHasEnded(fact) && (RESUME_WATCH.holds(row) || PENDING_WAKEUP.holds(row) || SANDBOX_ON_ITS_WAY.holds(row));
}

/** The latest instant a `Date` can hold, either side of the epoch: a stored number past it names no time. */
const MAX_INSTANT_MS = 8.64e15;

/**
 * A session's jobs in flight as the job leaf reads them, from the two columns as stored: the running set
 * in its own order, each id with the instant the activity map holds for it. The map is jsonb and trusted
 * for nothing (`readBgJobActivity`); an id it has no instant for is unknown, never silent.
 */
export function sessionJobsOf(runningBgJobs: readonly string[], activity: unknown): WatchSessionJob[] {
  const known = readBgJobActivity(activity);
  return [...new Set(runningBgJobs)].map((id) => {
    const at = Object.hasOwn(known, id) ? known[id] : undefined;
    return { id, lastOutputAt: at !== undefined && Math.abs(at) <= MAX_INSTANT_MS ? at : null };
  });
}

const TERMINAL_TASK_STATUSES: readonly string[] = [TaskStatus.DONE, TaskStatus.CANCELLED, TaskStatus.FAILED];
const TERMINAL_LIFECYCLE_STATES: readonly SessionLifecycleState[] = [
  SessionLifecycleState.COMPLETED,
  SessionLifecycleState.TRASH,
];

/**
 * The stored predicate as a term of the grammar `version` names, or null when it is not one. Creation
 * refuses such a predicate; this is the evaluator declining to guess at one that got past it anyway.
 */
export function parseWatchPredicate(value: unknown, version: number): WatchPredicate | null {
  return WATCH_PREDICATE_VERSIONS.includes(version) ? parseTerm(value, version) : null;
}

function parseTerm(value: unknown, version: number): WatchPredicate | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const term = value as Record<string, unknown>;
  const quorum = term.kind === 'AT_LEAST' && version >= 2;
  if (term.kind === 'ALL' || term.kind === 'ANY' || quorum) {
    if (term.over !== 'ALL_TARGETS' || typeof term.leaf !== 'string') return null;
    if (!Object.hasOwn(WATCH_LEAF_TARGET_KIND, term.leaf)) return null;
    const leaf = term.leaf as WatchLeaf;
    if (WATCH_LEAF_SINCE_VERSION[leaf] > version || leafParamsProblem(leaf, term.params) !== null) return null;
    const params = term.params === undefined ? {} : { params: term.params as WatchLeafParams };
    if (!quorum) return { kind: term.kind as 'ALL' | 'ANY', over: 'ALL_TARGETS', leaf, ...params };
    return Number.isInteger(term.count) && (term.count as number) >= 1
      ? { kind: 'AT_LEAST', count: term.count as number, over: 'ALL_TARGETS', leaf, ...params }
      : null;
  }
  if (term.kind === 'ALL_OF' || term.kind === 'ANY_OF') {
    if (!Array.isArray(term.operands) || term.operands.length === 0) return null;
    const operands = term.operands.map((operand) => parseTerm(operand, version));
    return operands.every((operand): operand is WatchPredicate => operand !== null)
      ? { kind: term.kind, operands }
      : null;
  }
  return null;
}

/**
 * Why `raw` is not the `params` this leaf takes, or null when it is. The one reading of a leaf's
 * parameters: the API refuses a request with this sentence, and the evaluator declines a stored term
 * that fails it.
 */
export function leafParamsProblem(leaf: WatchLeaf, raw: unknown): string | null {
  const entry = soleEntry(raw);
  switch (leaf) {
    case 'TASK_PROGRESS_AT_LEAST':
      if (entry?.[0] === 'current' && isCount(entry[1], 1, TASK_PROGRESS_LIMITS.maxCount)) return null;
      if (entry?.[0] === 'percent' && isCount(entry[1], 1, 100)) return null;
      return 'TASK_PROGRESS_AT_LEAST takes `params` with exactly one of `current`, an integer from 1, '
        + 'or `percent`, an integer from 1 to 100';
    case 'TASK_NO_PROGRESS_FOR':
      if (entry?.[0] === 'seconds' && isCount(entry[1], WATCH_LIMITS.minNoProgressSeconds, WATCH_LIMITS.maxTtlSeconds)) {
        return null;
      }
      return `TASK_NO_PROGRESS_FOR takes \`params\` with exactly \`seconds\`, an integer from ${
        WATCH_LIMITS.minNoProgressSeconds} to ${WATCH_LIMITS.maxTtlSeconds}`;
    case 'SESSION_JOB_NO_OUTPUT_FOR': {
      const params = isPlainRecord(raw) ? raw : null;
      if (
        params !== null
        && Object.keys(params).every((key) => key === 'seconds' || key === 'jobId')
        && isCount(params.seconds, WATCH_LIMITS.minNoOutputSeconds, WATCH_LIMITS.maxTtlSeconds)
        && (!Object.hasOwn(params, 'jobId') || (typeof params.jobId === 'string' && WATCH_JOB_ID.test(params.jobId)))
      ) {
        return null;
      }
      return `SESSION_JOB_NO_OUTPUT_FOR takes \`params\` with \`seconds\`, an integer from ${
        WATCH_LIMITS.minNoOutputSeconds} to ${WATCH_LIMITS.maxTtlSeconds}, and optionally \`jobId\`, the id bg_run `
        + 'returned (bgj_ followed by lowercase letters and digits)';
    }
    default:
      return raw === undefined ? null : `${leaf} takes no \`params\``;
  }
}

function soleEntry(raw: unknown): [string, unknown] | null {
  if (!isPlainRecord(raw)) return null;
  const entries = Object.entries(raw);
  return entries.length === 1 ? entries[0] : null;
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function isCount(value: unknown, min: number, max: number): boolean {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

/** Whether one leaf, as a term asks it, holds for one target at `now`. A leaf asked about the wrong kind of target does not hold. */
export function leafHolds(test: WatchLeafTest, fact: WatchTargetFact, now: number): boolean {
  switch (test.leaf) {
    case 'TASK_TERMINAL':
      return fact.kind === 'TASK' && TERMINAL_TASK_STATUSES.includes(fact.status);
    case 'TASK_FAILED':
      return fact.kind === 'TASK' && fact.status === TaskStatus.FAILED;
    case 'TASK_DONE':
      return fact.kind === 'TASK' && fact.status === TaskStatus.DONE;
    case 'TASK_PROGRESS_AT_LEAST':
      return fact.kind === 'TASK' && progressReached(fact.progress, test.params);
    case 'TASK_NO_PROGRESS_FOR':
    case 'SESSION_JOB_NO_OUTPUT_FOR': {
      const deadline = stallDeadline(test, fact);
      return deadline !== null && deadline <= now;
    }
    case 'SESSION_TURN_SETTLED':
      if (fact.kind !== 'SESSION') return false;
      // A LANDING container sits at AWAITING_INPUT for as long as its subject is open (LS1), which
      // is not a turn that settled: awaiting the landing means awaiting the landing's END, and the
      // row is terminal only once the settlement wrote `completed_at` (SUCCEEDED / CANCELLED).
      if (fact.sessionKind === 'LANDING') return fact.completedAt !== null;
      return turnSettled(fact);
    case 'SESSION_QUIESCENT':
      if (fact.kind !== 'SESSION') return false;
      // The same LANDING reading as SESSION_TURN_SETTLED: a landing is quiet only once it has ended.
      if (fact.sessionKind === 'LANDING') return fact.completedAt !== null;
      // A settled turn, and nothing else running or armed: no queued or dispatched turn, no engine turn,
      // subagent or background job, and no watch, wake-up or retry that will give it a turn by itself.
      return turnSettled(fact)
        && !sessionFactExecuting(fact)
        && !sessionFactWakeArmed(fact);
    case 'SESSION_RUN_TERMINAL':
      // The run is over: released (`finished_at`), or interrupted with an end recorded. Never which terminal value
      // the session holds: the meaning (the derived run state is SUCCEEDED, FAILED or ENDED) is the same rows
      // (plan step 4.8; common/session-release.ts runIsOver).
      return fact.kind === 'SESSION' && runIsOver(fact);
    case 'SESSION_LIFECYCLE_TERMINAL':
      return fact.kind === 'SESSION' && TERMINAL_LIFECYCLE_STATES.includes(deriveSessionLifecycleState(fact));
    case 'SESSION_NEEDS_ATTENTION':
      return fact.kind === 'SESSION' && fact.pendingApproval;
    case 'LANDING_HOLD_FREE':
      // DRAINING lasts until nothing that waited can still go in (projects/landing-hold-line.service.ts).
      return fact.kind === 'LANDING_HOLD' && !fact.branchHeld;
  }
}

/** A threshold is reached by the reported count, never by a count nobody reported and never by a total alone. */
function progressReached(progress: WatchTaskProgress, params: WatchLeafParams | undefined): boolean {
  if (params === undefined || progress.current === null) return false;
  if ('current' in params) return progress.current >= params.current;
  if ('percent' in params) return progress.total !== null && progress.current * 100 >= params.percent * progress.total;
  return false;
}

/**
 * When a silence leaf starts to hold for this target if nothing changes before then. Null when waiting can
 * never make it hold: the test is another leaf, or the target is of the other kind.
 *
 * `TASK_NO_PROGRESS_FOR`: its window after the Task's reported position last changed in the current epoch,
 * or after the epoch began when nothing has been reported in it. A terminal Task has none: it is finished
 * rather than stalled.
 *
 * `SESSION_JOB_NO_OUTPUT_FOR`: its window after the job's output last moved — the job `jobId` names, or the
 * earliest of the session's jobs in flight, since any one of them going quiet is enough. None for a job
 * that is not in flight (it ended, or never ran here) or whose last output nobody reported: an ended job
 * has stopped rather than stalled, and an unknown instant is not silence. The instant only moves when a
 * runner reports, so a runner that stopped reporting leaves it where it was and the deadline arrives.
 */
export function stallDeadline(test: WatchLeafTest, fact: WatchTargetFact): number | null {
  const { params } = test;
  if (params === undefined || !('seconds' in params)) return null;
  const windowMs = params.seconds * 1000;
  switch (test.leaf) {
    case 'TASK_NO_PROGRESS_FOR':
      if (fact.kind !== 'TASK' || TERMINAL_TASK_STATUSES.includes(fact.status)) return null;
      return (fact.progress.lastProgressAt ?? fact.epochStartedAt).getTime() + windowMs;
    case 'SESSION_JOB_NO_OUTPUT_FOR': {
      if (fact.kind !== 'SESSION') return null;
      let earliest: number | null = null;
      for (const job of fact.jobs) {
        if ((params.jobId !== undefined && job.id !== params.jobId) || job.lastOutputAt === null) continue;
        const deadline = job.lastOutputAt + windowMs;
        if (earliest === null || deadline < earliest) earliest = deadline;
      }
      return earliest;
    }
    default:
      return null;
  }
}

/** Whether the predicate holds at `now` over the facts of the targets still in the set (none of them GONE). */
export function predicateHolds(predicate: WatchPredicate, facts: readonly WatchTargetFact[], now: number): boolean {
  switch (predicate.kind) {
    case 'ALL':
      return facts.every((fact) => leafHolds(predicate, fact, now));
    case 'ANY':
      return facts.some((fact) => leafHolds(predicate, fact, now));
    case 'AT_LEAST':
      return facts.filter((fact) => leafHolds(predicate, fact, now)).length >= predicate.count;
    case 'ALL_OF':
      return predicate.operands.every((operand) => predicateHolds(operand, facts, now));
    case 'ANY_OF':
      return predicate.operands.some((operand) => predicateHolds(operand, facts, now));
  }
}

/**
 * Whether the predicate could still hold over a set this many targets have been left in. Only a quorum
 * can ask for more than is left: GONE targets leave the sealed set and are never counted, so `AT_LEAST 3`
 * over two remaining targets cannot hold again however long the watch waits.
 */
export function predicateReachable(predicate: WatchPredicate, liveTargets: number): boolean {
  switch (predicate.kind) {
    case 'AT_LEAST':
      return liveTargets >= predicate.count;
    case 'ALL':
    case 'ANY':
      return liveTargets > 0;
    case 'ALL_OF':
      return predicate.operands.every((operand) => predicateReachable(operand, liveTargets));
    case 'ANY_OF':
      return predicate.operands.some((operand) => predicateReachable(operand, liveTargets));
  }
}

/** Every leaf the predicate names, once each. */
export function predicateLeaves(predicate: WatchPredicate): WatchLeaf[] {
  if ('leaf' in predicate) return [predicate.leaf];
  return [...new Set(predicate.operands.flatMap(predicateLeaves))];
}

/** Every leaf the predicate asks, once per label: the same leaf under two thresholds is two tests. */
export function predicateLeafTests(predicate: WatchPredicate): WatchLeafTest[] {
  if ('leaf' in predicate) {
    return [predicate.params === undefined ? { leaf: predicate.leaf } : { leaf: predicate.leaf, params: predicate.params }];
  }
  const tests = new Map<string, WatchLeafTest>();
  for (const test of predicate.operands.flatMap(predicateLeafTests)) {
    if (!tests.has(leafLabel(test))) tests.set(leafLabel(test), test);
  }
  return [...tests.values()];
}

/**
 * A leaf's name, followed by its parameters when it takes any: `TASK_NO_PROGRESS_FOR(600s)`,
 * `TASK_PROGRESS_AT_LEAST(50%)`, `SESSION_JOB_NO_OUTPUT_FOR(1800s, bgj_0a1b2c3d4e5f)`.
 */
export function leafLabel(test: WatchLeafTest): string {
  const { params } = test;
  if (params === undefined) return test.leaf;
  if ('seconds' in params) return `${test.leaf}(${params.seconds}s${params.jobId === undefined ? '' : `, ${params.jobId}`})`;
  if ('percent' in params) return `${test.leaf}(${params.percent}%)`;
  return `${test.leaf}(${params.current})`;
}

/**
 * The earliest moment after `now` at which a no-progress leaf the predicate names starts to hold for one
 * of these targets, or null. It is when to look again without being told: a stall is decided by the one
 * evaluation schedule every watch already has, never by a timer waiting on a watch of its own.
 */
export function nextStallDeadline(predicate: WatchPredicate, facts: readonly WatchTargetFact[], now: number): number | null {
  let next: number | null = null;
  for (const test of predicateLeafTests(predicate)) {
    for (const fact of facts) {
      const deadline = stallDeadline(test, fact);
      if (deadline !== null && deadline > now && (next === null || deadline < next)) next = deadline;
    }
  }
  return next;
}

/** Each leaf a predicate asks, under its label, as it answered for one target. */
export function leafVerdicts(tests: readonly WatchLeafTest[], fact: WatchTargetFact, now: number): Record<string, boolean> {
  return Object.fromEntries(tests.map((test) => [leafLabel(test), leafHolds(test, fact, now)]));
}

/**
 * The source columns the asked leaves read, as a snapshot records them. A Task's progress is recorded only
 * when a progress leaf read it, and a session's jobs only when the job leaf read them, so a predicate over
 * statuses records statuses and nothing else.
 */
export function observationOf(fact: WatchTargetFact, tests: readonly WatchLeafTest[]): NonNullable<WatchTargetObservation['observed']> {
  if (fact.kind === 'SESSION') {
    return {
      status: fact.status,
      endReason: fact.endReason,
      runState: deriveSessionRunState(fact),
      lifecycleState: deriveSessionLifecycleState(fact),
      pendingApproval: fact.pendingApproval,
      ...(tests.some((test) => JOB_LEAVES.has(test.leaf)) && {
        jobs: fact.jobs.map((job) => ({
          id: job.id,
          lastOutputAt: job.lastOutputAt === null ? null : new Date(job.lastOutputAt).toISOString(),
        })),
      }),
      ...(tests.some((test) => QUIESCENT_LEAVES.has(test.leaf)) && {
        executing: sessionFactExecuting(fact),
        wakeArmed: sessionFactWakeArmed(fact),
      }),
    };
  }
  if (fact.kind === 'LANDING_HOLD' || !tests.some((test) => PROGRESS_LEAVES.has(test.leaf))) return { status: fact.status };
  return {
    status: fact.status,
    progress: {
      phase: fact.progress.phase,
      current: fact.progress.current,
      total: fact.progress.total,
      lastProgressAt: fact.progress.lastProgressAt?.toISOString() ?? null,
      epochStartedAt: fact.epochStartedAt.toISOString(),
    },
  };
}

/**
 * The predicate in the contract's own vocabulary, each aggregation carrying how many of the targets its
 * leaf held for — `ANY_OF(ALL TASK_TERMINAL 5/7, ANY TASK_FAILED 1/7)`, `AT_LEAST 2 TASK_DONE 1/3`.
 * Derived from the rows alone, so it is a Match's `reason` and never a log line.
 */
export function describePredicate(predicate: WatchPredicate, facts: readonly WatchTargetFact[], now: number): string {
  if ('leaf' in predicate) {
    const held = facts.filter((fact) => leafHolds(predicate, fact, now)).length;
    const kind = predicate.kind === 'AT_LEAST' ? `AT_LEAST ${predicate.count}` : predicate.kind;
    return `${kind} ${leafLabel(predicate)} ${held}/${facts.length}`;
  }
  return `${predicate.kind}(${predicate.operands.map((operand) => describePredicate(operand, facts, now)).join(', ')})`;
}
