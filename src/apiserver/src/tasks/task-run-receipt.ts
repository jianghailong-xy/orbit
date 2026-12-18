import { ConflictException } from '@nestjs/common';
import type { ModelRoutingLevel, ModelRoutingTrialArm } from './model-routing';
import type { SkippedMachineRecord } from '../sessions/session-machine-start';

/**
 * The doors a legacy run request can arrive at. One token used at two doors is two requests, so the
 * kind is part of the receipt's key rather than an attribute of it.
 */
export const TASK_RUN_ACTION = {
  execute: 'TASK_EXECUTE',
  batchExecute: 'TASK_BATCH_EXECUTE',
} as const;

/**
 * WHAT THE CALLER ASKED FOR, canonically.
 *
 * A token is a NAME for a request, and a name that could be attached to two different payloads is
 * not one — a client that reuses a `triggerId` for a different task would otherwise be handed the
 * first task's Session and told its second request succeeded. So the receipt stores what was asked
 * and refuses a repeat that disagrees, rather than answering it.
 *
 * The batch form is order-insensitive and duplicate-insensitive on purpose: `[a,b]` and `[b,a,b]`
 * are the same set of tasks to run, `batchExecute` already collapses duplicates, and a client that
 * rebuilt its selection in a different order between two deliveries of one press has not changed
 * its mind. `maxConcurrent` IS part of it — the cap is a property of the press, and it decides the
 * batch every Session in it is admitted under.
 */
export const taskRunFingerprint = {
  execute: (taskId: string): string => `task:${taskId}`,
  batchExecute: (taskIds: readonly string[], maxConcurrent?: number): string =>
    `tasks:${[...new Set(taskIds)].sort().join(',')}|max:${maxConcurrent ?? ''}`,
} as const;

/**
 * WHAT A REQUEST DECIDED TO DO, written down before it does it.
 *
 * Three shapes, and each names the row its effect lands on:
 *
 *  - `ADOPT` — the run this request is asking for already exists and is this request's own. There
 *    is nothing to do, which is also the only thing that can safely be done twice.
 *  - `RESUME` — a paused run gets the task's prompt as a turn. The effect lands on somebody else's
 *    Session, so the TARGET has to be recorded: the token derives the key, but not the session it
 *    goes on, and by the time a crashed attempt is taken over that run may have finished with a
 *    second one opened beside it.
 *  - `CREATE` — a fresh Session under the id the request names. `releasesLostRunId` names the run it replaces: its
 *    task's run held for its lost runner, its retry spent (sessions/lost-runner-run.ts), released in the transaction
 *    that inserts the new Session. Recorded so a takeover releases the run the holder planned against and no other; a
 *    binary that does not read it inserts beside a run still held, and the claim index refuses that.
 */
export type TaskRunPlan =
  | { kind: 'ADOPT'; sessionId: string }
  // `narrowerSessionId` is the narrower session whose press this is (sessions/session-reach.ts): the paused
  // run reads what §2.2 of the session contract says of it, in the block delivered after the brief.
  | { kind: 'RESUME'; sessionId: string; turnId: string; narrowerSessionId?: string }
  | { kind: 'CREATE'; sessionId: string; releasesLostRunId?: string };

/**
 * The model-routing decision a fresh run was planned with (docs/model-routing-design.md §7.4) —
 * the same values its `task_route_decision` row records, frozen here so a takeover records the
 * decision the holder made instead of routing again against a world that has since moved.
 *
 * As v2 bound it: `provider` was an engine's name when the route moved the run to another engine, and
 * the baseline's slug otherwise. Read into a v3 route (readExecuteTarget) with no engine, for that
 * slug to be resolved the way a caller naming only a provider is.
 */
export interface TaskRunRouteV2 {
  policyVersion: number;
  /** Whether the run is dispatched with this result; false is the shadow, where the baseline runs. */
  applied: boolean;
  level: ModelRoutingLevel | null;
  provider: string;
  model: string | null;
  effort: string | null;
  baseline: Record<string, unknown>;
  features: Record<string, unknown>;
  reasons: string[];
}

/**
 * The routing decision as v3 binds it (docs/provider-engine-contract.md §6.4): the engine the route
 * chose and, apart from it, the credential it runs on — the baseline's own when that engine can run
 * it, else null, the engine's own sign-in on the runner (§4.4). Read back from a v2 receipt, `engine`
 * is null: its `provider` is then resolved as a provider named alone, which gives exactly the engine
 * that receipt meant.
 */
export interface TaskRunRoute extends Omit<TaskRunRouteV2, 'provider'> {
  engine: string | null;
  provider: string | null;
  /** The tier of the pick's own row, which is not `level` when nothing in the asked tier could run: recorded with the
   *  decision, and what the next run is escalated from (docs/model-routing-design.md §3.3). Null for an untiered
   *  pick or no tier; absent on a route bound before it was kept. */
  pickLevel?: ModelRoutingLevel | null;
  /** How the draw recorded the run and the model tier table row it tried or explored
   *  (docs/model-tier-adaptive-design.md §6.6, §6.12): absent on a run no draw recorded, and on a route bound before. */
  trialArm?: ModelRoutingTrialArm;
  trialRowId?: string;
}

/**
 * THE FROZEN COMMAND for a single run — every input its effects need, and nothing that has to be
 * looked up again.
 *
 * A takeover must not re-run the door's gates: prerequisites, the hold, the assignee and its
 * runner, the aggregate and retirement rules, the schedule. Every one of them is mutable, and
 * re-reading them is how a repeat of one press answers something the press never asked. So the
 * holder that DID pass them writes down what it decided WITH, and a takeover applies exactly that.
 *
 * Commit-time database guards still apply and are still obeyed — a supersession that lands between
 * the plan and its application refuses the write, and that refusal is the answer. What a takeover
 * may never do is choose a different plan because the world moved.
 */
export interface TaskRunExecuteTarget {
  v: 3;
  kind: 'RUN';
  plan: TaskRunPlan;
  taskId: string;
  /** The Session title and the prompt, frozen: a retitled task must not change a started run. */
  title: string;
  prompt: string;
  workspaceId: string;
  runnerId: string;
  workspaceMachineId?: string;
  /** Why a fresh run did not start on the machines it passed over, as its placement recorded it (session.skipped_machines). */
  skippedMachines?: SkippedMachineRecord[];
  /** The engine the Session is created on: the task's engine pin, or the routed engine. Null leaves it
   *  to the session's own resolution — the provider's default engine, else the workspace's seed. */
  engine: string | null;
  provider: string | null;
  model: string | null;
  /** The model a run that names none is created on, because its runner's default has no Auto
   *  (task-run-auto.ts). Optional: absent or null leaves the runtime default, as a target bound before
   *  the rule does. Never a pin, so a stale plan is not judged by it (staleCreatePlan). */
  autoModel?: string | null;
  /** The effort the Session is created with; null names none, leaving the workspace's or account's. */
  effort: string | null;
  /** The routing decision, on a CREATE plan only. */
  route: TaskRunRoute | null;
  /** The Project this run's durable USER signal belongs to, decided when the press was read. */
  projectId: string | null;
  /** The list-as-batch admission this run was planned under. */
  batch: { id: string; maxConcurrent: number } | null;
  dispatchOrigin: string;
  runSource: string;
  /** The appointment this run keeps, so a takeover consumes the one the press kept. */
  runAt: string | null;
  /** The startWhen condition this run ends (docs/condition-triggers-design.md §5.2), as a start clears runAt.
   *  Optional: a target bound before C4 names none. */
  startWhenConditionId?: string | null;
  /** Whether the press was a retry of a FAILED task, so the status flip is the one it planned. */
  clearFailed: boolean;
  /** Automatic doors record no USER trigger, exactly as they did before the receipt existed. */
  auto: boolean;
  /** Set only on a target read back from a receipt bound before targets carried an engine
   *  (readExecuteTarget), whose engine is then read beside the task's pins (taskRunEngine). Never
   *  written: every target this binary binds is v3. */
  fromVersion?: 1 | 2;
}

/**
 * One task's place in a bulk Run's plan: where it goes, and everything applying it needs.
 *
 * The same freezing the single door does, per item — a task retitled, re-pinned or reassigned
 * between two deliveries of one press must not change what that press started.
 */
export type TaskRunBatchItemPlan = TaskRunPlan & {
  taskId: string;
  title: string;
  prompt: string;
  workspaceId: string;
  runnerId: string;
  workspaceMachineId?: string;
  /** Why a fresh run did not start on the machines it passed over, as its placement recorded it (session.skipped_machines). */
  skippedMachines?: SkippedMachineRecord[];
  /** As on the single run: the engine pin, or the routed engine; null is resolved at session create. */
  engine: string | null;
  provider: string | null;
  model: string | null;
  /** As on the single run: the model a run that names none is created on when its default has no Auto. */
  autoModel?: string | null;
  /** As on the single run: the effort the Session is created with, and the route on a CREATE. */
  effort: string | null;
  route: TaskRunRoute | null;
  runAt: string | null;
  /** As on the single run: the startWhen condition this start ends. */
  startWhenConditionId?: string | null;
  clearFailed: boolean;
  /** The Project this item's durable USER signal belongs to, as the press saw it. */
  projectId: string | null;
};

/** A bulk Run's plan: the batch it admits its Sessions under, and where each task goes. */
export interface TaskRunBatchPlan {
  v: 3;
  kind: 'BATCH';
  batchId: string | null;
  maxConcurrent: number | null;
  items: TaskRunBatchItemPlan[];
  skipped: Array<{ id: string; title: string; reason: string }>;
  runnerIds: string[];
  /** As on the single run: set only on a plan read back from an older receipt, never written. */
  fromVersion?: 1 | 2;
}

/** The single run's target as receipts bound it before targets carried an engine (§6.4). */
type TaskRunExecuteTargetV2 = Omit<TaskRunExecuteTarget, 'v' | 'engine' | 'route'> & {
  v: 2;
  route: TaskRunRouteV2 | null;
};

/** The single run's target as receipts bound before targets carried an effort and a route. */
type TaskRunExecuteTargetV1 = Omit<TaskRunExecuteTargetV2, 'v' | 'effort' | 'route'> & { v: 1 };

/** The bulk plan as receipts bound it before its items carried an engine. */
interface TaskRunBatchPlanV2 extends Omit<TaskRunBatchPlan, 'v' | 'items'> {
  v: 2;
  items: Array<TaskRunPlan & Omit<TaskRunBatchItemPlan, 'engine' | 'route' | keyof TaskRunPlan> & {
    route: TaskRunRouteV2 | null;
  }>;
}

/** The bulk plan as receipts bound before its items carried an effort and a route. */
interface TaskRunBatchPlanV1 extends Omit<TaskRunBatchPlan, 'v' | 'items'> {
  v: 1;
  items: Array<TaskRunPlan & Omit<TaskRunBatchItemPlan, 'engine' | 'effort' | 'route' | keyof TaskRunPlan>>;
}

/**
 * THE FROZEN COMMAND for a request that is going to write NOTHING, and means it.
 *
 * An automatic door that stands down because the moment it names has passed is not refusing — it is
 * ANSWERING, terminally, and §7.7 D5-b4(6) is why: `task_dispatch_epoch` only goes up, so the moment
 * this token names can never come back and there is nothing a later delivery could usefully
 * re-decide. So the answer is frozen like any other.
 *
 * Which makes it a plan, and it has to be written down as one. 0137's `task_run_request_target_check`
 * says a receipt that is not OPEN has a target — the state and the plan are one fact and cannot
 * disagree — and the reason that constraint exists applies here exactly: a delivery that crashes
 * between deciding "this moment is gone" and freezing that answer leaves a row a takeover has to be
 * able to read. Reading THIS says "carry out the plan: write nothing, answer `reason`", which is
 * the same answer the holder would have given.
 *
 * `observedEpoch` and `currentEpoch` are the evidence rather than the mechanism — nothing re-reads
 * them, and a takeover must not, because they are what the holder saw. They are here so that "why
 * did this appointment never run" has an answer on the row somebody can look at.
 */
export interface TaskRunStandDownTarget {
  v: 1;
  kind: 'STAND_DOWN';
  taskId: string;
  /** The typed answer this request is frozen with. */
  reason: 'stale-epoch';
  /** The moment the delivery was answering, as text — `epoch` is a BIGINT and JSON has no bigint. */
  observedEpoch: string;
  /** The moment the row was actually at when the door read it. */
  currentEpoch: string;
}

/**
 * Everything a receipt's `target` can be, discriminated.
 *
 * A takeover reads this off a row and acts on it, so "what kind of thing is this" cannot be
 * inferred from the shape or assumed from the door: a stand-down frozen by the schedule sweep and a
 * run frozen by Run Now are both `BOUND` receipts, and casting one to the other sends a takeover
 * looking for a task that this request deliberately never touched. An unknown `kind` or `v` is
 * refused rather than guessed — a receipt written by a newer binary is not this one's to finish.
 */
export type TaskRunTargetRecord =
  | TaskRunExecuteTarget
  | TaskRunExecuteTargetV2
  | TaskRunExecuteTargetV1
  | TaskRunBatchPlan
  | TaskRunBatchPlanV2
  | TaskRunBatchPlanV1
  | TaskRunStandDownTarget;

/** A v2 route read as v3: no engine — its provider, an engine's name or the baseline's slug, is
 *  resolved as a provider named alone, which gives the engine it was written for. */
function routeFromV2(route: TaskRunRouteV2 | null): TaskRunRoute | null {
  return route ? { ...route, engine: null } : null;
}

/**
 * A bound single-run plan as this binary carries it out, or null when it is not one this binary
 * can read (docs/provider-engine-contract.md §6.4). v3 is read as it is. v2 and v1 — bound before
 * targets carried an engine, and still finished by a takeover after an upgrade — are read with no
 * engine, so their provider resolves as a provider named alone: the engine that receipt was bound
 * for (taskRunEngine reads an engine pin back beside it). v1 also routed nothing and named no effort,
 * which is what it was.
 */
export function readExecuteTarget(bound: unknown): TaskRunExecuteTarget | null {
  const target = bound as TaskRunTargetRecord | null;
  if (target?.kind !== 'RUN') return null;
  if (target.v === 3) return target;
  if (target.v === 2) return { ...target, v: 3, engine: null, route: routeFromV2(target.route), fromVersion: 2 };
  if (target.v === 1) return { ...target, v: 3, engine: null, effort: null, route: null, fromVersion: 1 };
  return null;
}

/** The bulk counterpart of {@link readExecuteTarget}, item by item. */
export function readBatchPlan(bound: unknown): TaskRunBatchPlan | null {
  const plan = bound as TaskRunTargetRecord | null;
  if (plan?.kind !== 'BATCH') return null;
  if (plan.v === 3) return plan;
  if (plan.v === 2) {
    return {
      ...plan,
      v: 3,
      items: plan.items.map((item) => ({ ...item, engine: null, route: routeFromV2(item.route) })),
      fromVersion: 2,
    };
  }
  if (plan.v === 1) {
    return {
      ...plan,
      v: 3,
      items: plan.items.map((item) => ({ ...item, engine: null, effort: null, route: null })),
      fromVersion: 1,
    };
  }
  return null;
}

/**
 * The engine a run read off a receipt is created on (§6.4): the one it names, else — for a receipt
 * bound before targets carried one — the task's engine pin, when the receipt's credential is the
 * task's own provider pin: an older replica bound that receipt in the mixed window for a task already
 * pinned in the new form. Otherwise null, and the provider resolves as one named alone.
 */
export function taskRunEngine(
  target: { engine: string | null; provider: string | null },
  task: { engine: string | null; provider: string | null } | null,
): string | null {
  if (target.engine) return target.engine;
  if (task?.engine && target.provider && target.provider === task.provider) return task.engine;
  return null;
}

/** A receipt as it comes back off the row. */
export interface TaskRunReceipt {
  fingerprint: string;
  status: 'OPEN' | 'BOUND' | 'COMPLETED';
  target: unknown;
  result: unknown;
}

/**
 * The right to answer one request, as an immutable value.
 *
 * Everything a later write needs to prove it is still the holder travels IN HERE, and nothing is
 * kept in a process: a lease is a fact about a row, and a map keyed by anything less than
 * `(owner, door, token)` collides the moment two owners press Run on their own tasks under the same
 * durable token — `first-run:…`, `dep:…` — while a map at all is invisible to the second replica
 * and to this one after a restart.
 */
export interface TaskRunClaim {
  ownerId: string;
  actionKind: string;
  requestToken: string;
  /** The lease string this delivery wrote, which its own writes are fenced by. */
  leaseHolder: string;
  /** The attempt this lease is, which fences it against a takeover that has since happened. */
  attempt: number;
}

/**
 * The proof a caller hands to the thing that writes the EFFECT.
 *
 * The same five values as the claim, and deliberately a separate name: a claim is what a delivery
 * HOLDS, and this is what it PRESENTS at the write. `SessionsService` takes one and does the write
 * inside a transaction that first locks the receipt row and proves it — so the effect and the right
 * to produce it commit together, rather than the right being checked and then lost.
 */
export type TaskRunEffectFence = TaskRunClaim;

/**
 * The refusal for a delivery that reached the write after losing its lease.
 *
 * Thrown from inside the effect transaction, so nothing it was about to write exists. Not an HTTP
 * shape: the door that catches it answers for it, because "this delivery is no longer the one" is a
 * fact about the request rather than about the task.
 */
export class TaskRunFenceLost extends Error {
  constructor(readonly requestToken: string) {
    super(`the lease on run request ${requestToken} was taken over before this effect committed`);
    this.name = 'TaskRunFenceLost';
  }
}

/** What `leaseRunRequest` hands back: the answer, or the right to produce it. */
export type TaskRunLease =
  /** Already answered. Return this and touch nothing. */
  | { held: false; result: unknown }
  /** This delivery evaluates. The claim fences everything it writes. */
  | { held: true; claim: TaskRunClaim; status: 'OPEN' | 'BOUND'; target: unknown };

/** How long one delivery may hold the right to evaluate a request before it is taken over. */
export const TASK_RUN_LEASE_MS = 60_000;

/**
 * The refusal for "somebody else is answering this exact request right now".
 *
 * Retryable and structured, and NOT the same thing as `TASK_ALREADY_RUNNING`: that one is about the
 * task, this one is about the request. A client that sent the same `triggerId` twice in parallel is
 * told to wait for the answer it is already going to get, rather than being allowed to evaluate a
 * second time and apply a second effect.
 */
export function taskRunInProgress(kind: string, token: string): ConflictException {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'TASK_RUN_REQUEST_IN_PROGRESS',
    message:
      `this ${kind === TASK_RUN_ACTION.batchExecute ? 'bulk run' : 'run'} request is being ` +
      'answered right now — nothing was changed by this delivery. Ask again with the same ' +
      'triggerId to read the answer',
    owner: 'USER',
    requiredAction: 'retry the same request in a moment',
    triggerId: token,
    // How long "a moment" is, in the field the recovery contract reads (docs/recovery-contract.md
    // §3): the runner waits at least this long before it asks again under the same triggerId.
    retryAfterSeconds: TASK_RUN_RETRY_AFTER_SECONDS,
  });
}

/**
 * The refusal for one token naming two different requests.
 *
 * A 409 rather than a 400: the request is well-formed, and what is wrong is a fact about the
 * server's history that the caller can see once it is told. Named `TASK_RUN_REQUEST_MISMATCH` so a
 * client can tell it from the other 409s this door gives (something else is running) — those mean
 * "wait", this one means "you reused an id".
 */
export function taskRunTokenMismatch(kind: string, token: string): ConflictException {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'TASK_RUN_REQUEST_MISMATCH',
    message:
      `this ${kind === TASK_RUN_ACTION.batchExecute ? 'bulk run' : 'run'} request id has already ` +
      'been used for a different request, and one id cannot name two — send a new triggerId for a ' +
      'new request, or repeat the original request unchanged to get its answer back',
    owner: 'USER',
    requiredAction: 'use a fresh triggerId for this request',
    triggerId: token,
  });
}

/**
 * The refusal for a receipt this binary cannot finish.
 *
 * A `BOUND` row whose `target` names a kind or a version this code does not know was written by
 * something else — a newer replica mid-deploy, or a shape this one predates. Guessing at it is how
 * a takeover applies the wrong effect; saying so is how a rolling deploy stays safe, because the
 * replica that DOES understand it still holds or will take the lease.
 */
export function taskRunUnreadableTarget(kind: string, token: string): ConflictException {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'TASK_RUN_REQUEST_UNREADABLE',
    message:
      'this run request was planned by a different version of the server and cannot be finished ' +
      'here — nothing was changed by this delivery. Ask again with the same triggerId',
    owner: 'SYSTEM',
    requiredAction: 'retry the same request; a replica that understands it will answer',
    triggerId: token,
    actionKind: kind,
  });
}

/**
 * The refusal for "something else is already doing this task's work".
 *
 * STRUCTURED, and that is the point. This answer is read by clients — the web Run button, the
 * runner's `task_start`, a script — and until now it was a sentence: a caller that wanted to tell
 * "wait for the run that is going" from "you reused a triggerId" had to parse English. So it
 * carries a stable `code`, the row in the way as a PUBLIC id, and what to do about it.
 *
 * The conflicting Session is Base62 like every other id this API hands out. A raw UUID here would
 * be the one part of a refusal nobody could hand back to `session_get` — and `PublicIdInterceptor`
 * rewrites response FIELDS, not the inside of an exception body somebody assembled by hand.
 */
export function taskAlreadyRunning(context: {
  taskPublicId: string;
  sessionPublicId: string;
  sessionStatus: string;
  /** True when the run in the way belongs to a different agent than the one this request targets. */
  onAnotherAgent?: boolean;
  /** True when that run is on its way to a terminal status rather than doing the work. */
  ending?: boolean;
  /** True when the row holding the claim was opened to look at the task, not to run it. */
  notWork?: boolean;
}): ConflictException {
  const why = context.ending
    ? 'and is ending'
    : context.notWork
      ? 'and is a session opened to look at the task, not run it'
      : context.onAnotherAgent
        ? 'on a different agent'
        : `(${context.sessionStatus})`;
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'TASK_ALREADY_RUNNING',
    message:
      `task ${context.taskPublicId} could not be started: session ${context.sessionPublicId} ` +
      `${why} holds its execution claim. Let that run reach a terminal status of its own, then ` +
      'start the task again',
    owner: 'USER',
    requiredAction:
      'wait for the run that holds this task to reach a terminal status, then start it again',
    taskId: context.taskPublicId,
    conflictingSessionId: context.sessionPublicId,
    conflictingSessionStatus: context.sessionStatus,
    // `ending` shaped only the English before this, and the two states it separates need different
    // things said to a person: a run that is on its way out frees the task in a moment, while one
    // that is working holds it until it is finished. A client reading the status alone cannot tell
    // them apart — `cancel_requested_at` is set while the status is still RUNNING.
    conflictingSessionEnding: context.ending === true,
    retryable: true,
  });
}

/**
 * The answer for "going where you asked means stopping the run that is going".
 *
 * A run's provider is fixed for its lifetime, so continuing a message on another one is not a
 * setting: it is one run ended and another one started. That is destructive — the run being
 * stopped is doing work — so the platform does not do it because a provider was named. It asks,
 * and this is the asking.
 *
 * STRUCTURED, and here that is the whole point rather than a nicety. "This needs confirming" is a
 * FIELD, and what to send back to confirm it is a field too (`confirm`), so a client offers the
 * choice by reading the answer instead of by recognising a sentence. The value is the SESSION the
 * confirmation is about, not a bare `true`: the person is authorising the end of the run they were
 * shown, and a holder that changed hands between the question and the answer is a different run
 * that has to ask again rather than be stopped on somebody else's confirmation.
 *
 * `retryable: false` because repeating this request unchanged asks the same question again. What
 * moves it on is the person answering it.
 */
export function taskRunProviderSwitchConfirmation(context: {
  taskPublicId: string;
  /** The run that would be stopped. */
  sessionPublicId: string;
  sessionStatus: string;
  /** The provider that run is on, and keeps. */
  runningProvider: string;
  /** The provider the message asked to continue on. */
  requestedProvider: string;
}): ConflictException {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'TASK_RUN_PROVIDER_SWITCH_CONFIRMATION_REQUIRED',
    message:
      `task ${context.taskPublicId} is being worked by session ${context.sessionPublicId} on ` +
      `${context.runningProvider}. A running session's provider is not switched under it, so ` +
      `continuing on ${context.requestedProvider} means stopping that run first — its branch and ` +
      'worktree are kept. Send this message again with `stopSessionId` to confirm',
    owner: 'USER',
    requiredAction:
      `confirm stopping session ${context.sessionPublicId} and continuing on ` +
      `${context.requestedProvider}`,
    confirmationRequired: true,
    confirm: { field: 'stopSessionId', value: context.sessionPublicId },
    taskId: context.taskPublicId,
    conflictingSessionId: context.sessionPublicId,
    conflictingSessionStatus: context.sessionStatus,
    runningProvider: context.runningProvider,
    requestedProvider: context.requestedProvider,
    retryable: false,
  });
}

/**
 * The refusal for "this task is pinned to something the run in the way is not on".
 *
 * A separate code from `TASK_ALREADY_RUNNING` because the remedy is different: waiting fixes it,
 * but so does un-pinning, and a client that cannot tell them apart can only offer the first.
 */
export function taskRunPinConflict(context: {
  taskPublicId: string;
  sessionPublicId: string;
  field: 'provider' | 'model';
  pinned: string;
  running: string;
}): ConflictException {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'TASK_RUN_PIN_CONFLICT',
    message:
      `task ${context.taskPublicId} is pinned to ${context.field === 'model' ? 'model ' : ''}` +
      `${context.pinned}, but session ${context.sessionPublicId} holds its execution claim on ` +
      `${context.running}. A running session's ${context.field} is not switched under it; let it ` +
      'reach a terminal status of its own, and the next attempt starts on the pinned one',
    owner: 'USER',
    requiredAction:
      `wait for the run that holds this task to end, or clear the task's ${context.field} pin`,
    taskId: context.taskPublicId,
    conflictingSessionId: context.sessionPublicId,
    pinnedTo: context.pinned,
    runningOn: context.running,
    retryable: true,
  });
}

/** After this many deliveries, an unsettled request says so rather than asking to be repeated. */
export const TASK_RUN_UNSETTLED_ATTEMPTS = 5;

/** How long a caller should wait before repeating a request that did not settle. */
export const TASK_RUN_RETRY_AFTER_SECONDS = 2;

/**
 * The answer for "this request is not finished and nothing about it is decided yet".
 *
 * A bulk Run's answer is a TALLY, and a tally is frozen as this press's answer for ever — so an
 * item that ended in a contended lock, an exhausted retry or a lease taken over is not allowed into
 * one. The Session may be about to commit under a holder that is still writing, and a caller handed
 * `{ ok: false }` about it has no reason to ask again and would be told, on the next delivery, that
 * the same item is running. That is the answer contradicting the artifact.
 *
 * So the whole request answers RETRYABLE instead: a structured 409 the caller can act on, with the
 * receipt left unfrozen and its plan still bound, so repeating the request re-applies exactly what
 * it planned and every item that landed resolves to its own row.
 */
export function taskRunUnsettled(context: {
  actionKind: string;
  requestToken: string;
  /** The tasks whose outcome could not be established, as PUBLIC ids. */
  pendingTaskIds: string[];
  /** How many deliveries of this request have now failed to settle it. */
  attempt: number;
}): ConflictException {
  // BOUNDED, and visible. A request that keeps failing to settle is not one to keep asking about
  // silently: past this many deliveries the caller is told somebody has to look, rather than being
  // left in a retry loop nothing reports.
  const escalate = context.attempt >= TASK_RUN_UNSETTLED_ATTEMPTS;
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'TASK_RUN_REQUEST_UNSETTLED',
    message:
      `this bulk run did not settle: ${context.pendingTaskIds.length} of its tasks are still being ` +
      'written, so no answer for it is final yet. Nothing was decided by this delivery — ' +
      (escalate
        ? `it has now failed to settle ${context.attempt} times, which is no longer an ordinary ` +
          'contention; the runs it names need looking at'
        : 'ask again with the same triggerId and the request continues from where it is'),
    owner: escalate ? 'SYSTEM' : 'USER',
    requiredAction: escalate
      ? 'inspect the runs named below; this request has not settled after repeated deliveries'
      : 'repeat the request with the same triggerId',
    triggerId: context.requestToken,
    pendingTaskIds: context.pendingTaskIds,
    retryable: true,
    retryAfterSeconds: TASK_RUN_RETRY_AFTER_SECONDS,
    attempt: context.attempt,
    escalate,
  });
}
