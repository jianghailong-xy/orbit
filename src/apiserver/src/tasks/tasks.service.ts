import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { timeLoopTick, type LoopTick } from '../common/background-loop-metrics';
import { diskBelowFloor } from '../common/runner-disk-gate';
import { projectTaskRunAnchor, taskRunAnchor, taskRunAnchors, taskRunSeed, type TaskRunsWith } from '../workspaces/start-anchor';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { PushService } from '../push/push.service';
import { orbitUrl } from '../push/feishu-transport';
import { ProjectOrphanSweepService } from '../projects/project-orphan-sweep.service';
import {
  CreatorType,
  Prisma,
  ProjectStatus,
  SessionDispatchOrigin,
  SessionRunSource,
  Task,
  TaskComment,
} from '@prisma/client';
import {
  AgentProvider,
  ENGINE_CLI_NAMES,
  isAccountEngine,
  isEngine,
  keyDialect,
  PermissionMode,
  planUsageBlockedUntil,
  PROJECT_REOPEN_TOOL,
  planUsageReported,
  RunEventType,
  RunStatus,
  SessionEndReason,
  TaskStatus,
  RunFailureKind,
  uuidToBase62,
  type ControlTaskChanged,
  type PlanUsage,
  type TaskSignInHold as SignInHold,
  withEnginePlanUsage,
} from '@orbit/shared';
import { createHash, randomUUID } from 'crypto';
import {
  creatorSessionsOf,
  lockCreatorSessions,
  lockOwnerTaskGraph,
  lockTaskLists,
  orderedIds,
} from '../common/lock-order';
import {
  loggedRetry,
  withTransactionRetry,
  type TransactionRetryOptions,
} from '../common/transaction-retry';
import { codedRefusal } from '../common/refusal-recovery';
import { SingleFlight } from '../common/single-flight';
import { lostRunnerStillSilent } from '../sessions/machine-selection';
import { resolveWorkspaceMachineStart, type SkippedMachineRecord } from '../sessions/session-machine-start';
import { multiMachineReads } from '../workspaces/workspace-machine';
import type { SeedMachine } from '../workspaces/workspace-provider';
import { modelRoutingEnabled, modelRoutingEnabledSql, optimizeForOf } from '../common/model-routing-switch';
import { sanitizeRuntimeDefaultModels } from '../common/runtime-model';
import type { AuthCredential } from '../common/current-user.decorator';
import {
  DEFAULT_AGENT_PROVIDER,
  agentProviderSeed,
  lastProviderByWorkspace,
  type AgentProviderSeed,
} from '../workspaces/workspace-provider';
import {
  type AggregationTaskFact,
  type AggregationTaskStatus,
  foremanPolicyConflict,
  planTaskAggregation,
  taskStartOwnedByCompletion,
} from '../projects/task-aggregation';
import {
  AGGREGATION_SCOPE_MAX_TASKS,
  applyTaskAggregations,
  collectAggregationScope,
  tasksSettledBy,
} from '../projects/task-aggregation-writer';
import {
  INTEGRATION_ITEM_KINDS,
  LANDING_UNOBSERVED_KIND,
  SESSION_ENDING_SELECT,
  handBackLandingFixesOfTask,
  openItemOwed,
  recordTaskFailure,
  sessionHasEnded,
} from '../projects/project-open-item';
import { LANDING_SERVING_WORK_SELECT, branchName } from '../projects/project-criterion-landing';
import { forkSourceLine } from '../projects/session-source';
import { projectAwaitingStart, projectNotStartedRefusal } from '../projects/project-started';
import {
  cancelledProjectOf,
  projectCancelledRefusal,
  projectNotCancelledSql,
} from './project-cancelled-dispatch';
import {
  pausedProjectOf,
  projectMoves,
  projectMovesForTaskSql,
  projectMovesSql,
  projectPausedRefusal,
  projectStandsStill,
} from './project-pause-dispatch';
import { ProjectFuseService } from '../projects/project-fuse.service';
import { CoordinatorFactQueueService } from '../projects/coordinator-fact-queue.service';
import { TaskRunIdleService } from '../projects/task-run-idle.service';
import { ProjectLineBlockedService } from '../projects/project-line-blocked.service';
import { CoordinatorEvidenceQueueService } from '../projects/coordinator-evidence-queue.service';
import { EvidenceReviewService } from './evidence-review.service';
import { OwnerConfirmationReviewService } from './owner-confirmation-review.service';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { PrismaService } from '../prisma/prisma.service';
import { flagDriveUsage } from '../drive/drive-usage-sql';
import { FilesService } from '../files/files.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { endIdleWorkOfDoneTask } from '../realtime/parked-session-end';
import { reclaimFailedTaskSessions } from './reclaim-failed-task-sessions';
import { ConditionsService, type ConditionFiring } from '../conditions/conditions.service';
import {
  START_WHEN_VIEW_SELECT,
  TASK_START_WHEN_AND_RUN_AT,
  assertStartWhenShape,
  conditionStartedBlock,
  endStartWhen,
  startWhenCardLines,
  startWhenFiredSql,
  startWhenPermits,
  startWhenPermitsSql,
  startWhenView,
  writeStartWhen,
} from './task-start-when';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { assertMayEndWorkingRuns } from '../sessions/session-reach';
import { SessionNotSendable, SessionsService } from '../sessions/sessions.service';
import {
  ENGINE_LABELS,
  isClaudeRegionRefused,
  isEngineSignedOut,
  signedOutEngineRefusal,
} from '../sessions/engine-signin-preflight';
import { RUNNER_BEATS, runnerIsOnline, runnerOfflineSql } from '../runners/runner-presence';
import { readSessionPhaseFields } from '../sessions/session-phase';
import {
  LEGACY_STATUS_SELECT,
  legacySessionStatus,
  legacySessionStatusSql,
  readLandingSettlements,
  withoutWordFacts,
} from '../sessions/session-legacy-words';
import { sessionTurnStateSql, turnStateFilter } from '../sessions/session-turn-state';
import { heldForLostRunnerSql } from '../sessions/lost-runner-run';
import { withSessionState } from '../sessions/session-state';
import {
  readSessionBackgroundFields,
  readTaskWorkCarriers,
  sessionCarriesTaskSql,
  taskCarriedSql,
  taskRunOverlay,
  type TaskRunOverlay,
} from '../sessions/task-work-carrier';
import { TaskListPauseProjectorService } from '../task-lists/task-list-pause-projector.service';
import type { HandoffApproval } from '../projects/project-scope-decision';
import {
  decideHandoffAcceptance,
  dependencyCrossingRefusal,
  handoffPayloadDigest,
  type HandoffProjectFacts,
  type HandoffRequestIdentity,
} from '../projects/project-handoff';
import {
  ProjectHandoffService,
  type HandoffAnswer,
  type HandoffAuthority,
  type HandoffDeclaration,
  type HandoffRow,
  type TaskMoveAnswer,
} from '../projects/project-handoff.service';
import { CompletionInputRouter } from '../projects/completion-input-router.service';
import type { RunStop } from '../projects/task-run-stopped.producer';
import { refreshProjectDone } from '../projects/project-done-request';
import { completionEvidenceRevisedFact } from '../projects/completion-input';
import { criterionStandingRefusal, quotedCriterion } from './task-evidence-decision';
import { tellEvidenceUndecidable } from './undecidable-evidence';
import {
  planPreflightRefusalBody,
  planPreflightRefusals,
  planPreviewBody,
  type PlanPreviewBody,
  preflightPlan,
  type PlanFacts,
  type PlanPreflightFinding,
  type PlanTaskFacts,
} from './task-plan-preflight';
import {
  BatchPinTasksDto,
  CreateTaskBatchItemDto,
  CreateTaskCommentDto,
  CreateTaskDto,
  CreateTasksBatchDto,
  DAG_PREVIEW_TITLES,
  MAX_DAG_OPS,
  TASK_BATCH_CREATE_MAX,
  TASK_BATCH_PIN_CHUNK,
  TASK_PRIORITY_MAX,
  TASK_PRIORITY_MIN,
  type TaskVerificationDto,
  UpdateTaskDto,
} from './dto';
import {
  TASK_SUPERSEDABLE_STATUSES,
  TASK_SUPERSESSION_MAX_HOPS,
  conflictingUniqueKey,
  namesExecutionClaimIndex,
  successorChain,
  supersededByAbsentReason,
  supersessionRefusal,
  taskOutcome,
  isLockNotAvailable,
  isRetryableTaskFence,
  taskFenceConflictMessage,
  taskNotObsoleteSql,
  taskNotRetiredSql,
  taskRetirement,
  taskWorkRefusal,
} from './task-supersession';
import {
  TASK_FACT_SCOPE_MOVED,
  assertAcceptanceScopeUnmoved,
  cascadedTaskClosure,
  touchesAcceptanceFact,
} from './task-lock-order';
import { readCurrentVerifier, readTaskWorkState } from '../projects/project-task-work-state';
import { readTaskIntegrationViews } from '../projects/project-task-integration';
import { stopInFlightJob } from '../projects/project-integration-line';
import { LandingCandidateService } from '../projects/landing-candidate.service';
import { DELIVERED_IDENTITY_CLEARED } from '../projects/project-integration-job';
import { LANDING_PROVIDER_SLUG } from '../providers/provider-slug';
import {
  settleTaskSegmentAfterCancel,
  settleTaskSegmentAfterMove,
  settleTaskSegmentsAfterDelete,
} from '../projects/landing-session';
import {
  admitProjectScopeWrite,
  type ScopeAdmission,
  derivedScopeToken,
  projectScopeMode,
  scopeObservationLine,
  scopeRefusalBody,
  scopeWriteRefused,
  type DerivedScope,
  type ScopeAdmissionRequest,
  type ScopeOperation,
  type ScopePrincipal,
} from '../projects/project-scope-admission';
import type { ScopeProjectStatus } from '../projects/project-scope-contract';
import {
  TASK_BUDGET_WINDOW_MS,
  authorityPrincipal,
  refuseTaskOpening,
  type AuthorityRefusalCode,
  type AuthorityRequiredAction,
} from '../projects/coordinator-authority';
import { criteriaFromDefinitions, criterionKeyOf } from '../projects/project-acceptance';
import { landingInFlight } from '../projects/project-looks-finished';
import {
  AUTO_RUN_RETRY_BACKOFF_MS,
  MAX_AUTO_RUN_FAILURES,
  QUOTA_BLIND_RETRY_BACKOFF_MS,
  autoRunEnd,
} from './task-retry-policy';
import { failureKindIs } from '../common/run-failure-kind-filter';
import { countedFilter } from '../common/run-not-counted';
import { HARNESS_FAULTS_IN_A_ROW, harnessFaultHolds, recordHarnessFaultHold, type HarnessFaultHold } from './harness-fault-hold';
import {
  heldFilter,
  isHeld,
  isReleased,
  releasedFilter,
  releaseFinishedTheWorkFilter,
  releaseWasFailureFilter,
  sessionHeldSql,
} from '../common/session-release';

export {
  AUTO_RUN_RETRY_BACKOFF_MS,
  MAX_AUTO_RUN_FAILURES,
  QUOTA_BLIND_RETRY_BACKOFF_MS,
} from './task-retry-policy';
import {
  postReplacementComment,
  REPLACEMENT_WINDOW_MS,
  replacementComment,
  replacementOf,
  replacementRoom,
} from './refused-run-replacement';
import {
  clearDispatchRefusal,
  FORK_REFUSAL_STANDS_SQL,
  recordForkDispatchRefusal,
} from './task-dispatch-refusal';
import {
  deliverDispatchRefusalToCreator,
  deliverTaskMarkedFailedToCreator,
} from './task-failure-to-creator';
import {
  TASK_RUN_ACTION,
  TASK_RUN_LEASE_MS,
  readBatchPlan,
  readExecuteTarget,
  taskAlreadyRunning,
  taskRunFingerprint,
  taskRunInProgress,
  taskRunEngine,
  taskRunPinConflict,
  taskRunUnsettled,
  TaskRunFenceLost,
  type TaskRunEffectFence,
  taskRunTokenMismatch,
  taskRunUnreadableTarget,
  type TaskRunBatchItemPlan,
  type TaskRunExecuteTarget,
  type TaskRunClaim,
  type TaskRunLease,
  type TaskRunTargetRecord,
  type TaskRunBatchPlan,
  type TaskRunPlan,
  type TaskRunReceipt,
  type TaskRunRoute,
  type TaskRunStandDownTarget,
} from './task-run-receipt';
import {
  planTaskRunRoute,
  readModelHintOptions,
  readTaskRouteSummaries,
  recordTaskRouteDecision,
  routeOfPlan,
  taskRouteReads,
  withTrialHeld,
  type PlannedTaskRunRoute,
  type TaskRouteReads,
  type TaskRouteSubject,
} from './task-route-decision';
import { claimTrialByKey } from '../providers/account-health.service';
import { MODEL_ROUTING_LEVELS, startingTier, type ModelRoutingHold } from './model-routing';
import {
  TASK_MODEL_HAS_NO_AUTO,
  autoModelForUnpinnedRun,
  claudeRunAutoRefusal,
  type TaskRunAutoDoor,
  type TaskRunAutoRunner,
} from './task-run-auto';
import {
  REPLACEMENT_TOKEN,
  TASK_RUN_TRIGGER,
  taskRunBatchId,
  taskRunDesiredSessionId,
  taskRunRequestKey,
  taskRunResumeTurnId,
} from './task-run-identity';
import {
  canRun,
  computeDependencyState,
  dependenciesSatisfiedSql,
  everyPrerequisiteDoneOrRetiredSql,
  prerequisiteLanded,
  prerequisiteNotOnLineMessage,
  PREREQUISITE_NOT_LANDED_MESSAGE,
  dependencyEpochGate,
  dependencyEpochStalled,
  statusPrerequisites,
  verificationGateMessage,
  type DependencyPrerequisiteFact,
  wouldCreateCycle,
  wouldReplacementCreateCycle,
  type DependencyState,
} from './task-dependencies';
import { loadVerificationEpochGates } from './verification-epoch-read';
import { readTaskProgress } from './task-progress.service';
import { readTaskAcceptanceRounds } from './task-acceptance-round';
import { DagOp, effectiveOps, findCycle, resultingEdges, stateChanges } from './task-dag';
import { taskBindingRunner, taskBindingSelect, taskMachineExistsSql, taskMachineJoinSql, taskListAssigneeSelect, taskWorkspaceHasMachineSql, withTaskListRunner } from './task-workspace-machine';
import { manualRunnableTaskSql } from './manual-runnable-task-sql';
import { automaticAccount, runAccount } from '../providers/plan-usage-accounts';
import { withAccountHealth } from '../providers/account-health-blocked';
import { ACCOUNT_CHOICE, accountEnvVar } from '../providers/account';
import { sanitizeRunnerEngines } from '../common/runner-engines';
import { readOwnerConfirmationRows } from './owner-confirmation-read';
import {
  accountPoolRuntime,
  adminOnlyProviderRefusal,
  engineIncompatibleMessage,
  isBuiltinProvider,
  keyCredential,
  usableProviderScope,
  usableProviderSql,
} from '../providers/custom-provider';
import {
  credentialPairLabels,
  resolvedCredentialEngines,
  resolveEngineProvider,
  resolveTaskPin,
  taskPinCredential,
  type TaskPinWrite,
} from '../providers/engine-provider';
import { sessionEngine } from '../providers/session-engine';
import {
  criterionNeedsProjectRefusal,
  deriveTaskCompletionStatus,
  projectVerifierCarrierStatus,
  resolveTaskCompletionCriterion,
  TASK_COMPLETION_FENCE_REVISION,
  taskCompletionRequiredAction,
  taskCompletionDeclarationError,
  verificationSubjectNeedsProjectRefusal,
  verificationSubjectNeedsVerifierRefusal,
  type TaskCompletionCriterionValue,
} from './task-completion-criterion';
import { TASK_DELIVERY_SELECT, TASK_STANDARD_SELECT, buildTaskExecutionPrompt } from './task-execution-prompt';
import {
  MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS,
  normaliseTaskCriterionOverrideReason,
  taskCriterionShapeAdvice,
  taskCriterionShapeAdviceBody,
} from './task-criterion-shape-advice';
import {
  formatTaskCriterionChange,
  readTaskCriterionChange,
  taskCompletionStandardRewrite,
  taskCriterionChangeRefusalBody,
  taskSelfRewrittenStandardRefusalBody,
} from './task-completion-criterion-change-guard';
import { IN_FLIGHT_JOB_STATES, IN_FLIGHT_JOB_STATES_SQL } from '../projects/in-flight-job-states';
import {
  DAG_CHANGE_CARD_TOOL,
  TASK_BATCH_CARD_TOOL,
  TASK_CREATE_CARD_TOOL,
  cardCoversDagOps,
  cardCoversVerifiers,
  completionStandardFromRunRefusalBody,
  criterionKeyFromRunRefusalBody,
  taskDeleteFromRunRefusalBody,
  taskOfRunBehind,
  verifierCreateNeedsOwnerCardBody,
  verifierDagNeedsOwnerCardBody,
  verifierWriteFromRunRefusalBody,
  verifiersNamedBy,
} from './verifier-write-authority';
import { assertSessionTaskWriteHasCard, type SessionTaskWrite } from './task-write-approval';
import {
  normaliseCodelessReason,
  readTaskCommitEvidence,
  taskCodelessHasCommitsBody,
  taskCodelessReasonRequiredBody,
} from './task-codeless';
import {
  assertForkCallerOnRunner,
  assertForkPlacement,
  resolveTaskFork,
  type TaskForkColumns,
} from './task-fork';
import {
  criterionAsksForOwnerConfirmation,
  ownerConfirmationNotDelegatedBody,
} from './owner-confirmed-automatic-delegation';
import {
  normaliseOwnerConfirmationReasonNote,
  ownerConfirmationReasonRequiredBody,
  ownerConfirmationReasonShapeError,
  type OwnerConfirmationReasonValue,
} from './owner-confirmation-reason';

/** A polymorphic actor (user or workspace) that authored a task or comment. */
export type Creator = { type: CreatorType; id: string };

/**
 * What the session a task is being filed FROM says about where the work was noticed — the four
 * provenance columns of migration 0150, resolved server-side and never from a request body.
 *
 * `sessionId` is the session itself (also written to `creatorSessionId`, which is a different
 * claim: who authored the row, not where the work came from). The other three are the scope the
 * write happened under. All of them are evidence: no gate, dispatcher or acceptance read consults
 * them, and the scope contract states that as an invariant (§3 SC7).
 */
export type CreationOrigin = {
  sessionId: string;
  discoveredFromProjectId: string | null;
  triggerEvent: string;
  sourceTaskId: string | null;
};

/**
 * Unit L3: one task write, under the coordination scope the session was opened with.
 *
 * `requestedProjectId` is three-state and every state means something different: `undefined` is a
 * write that did not mention the project at all — the silence the server fills — while `null` is a
 * caller explicitly asking for no project, which IS an ownership claim and is decided like one.
 */
type ScopeWriteInput = {
  operation: ScopeOperation;
  taskId: string | null;
  requestedProjectId: string | null | undefined;
  currentProjectId: string | null;
  scopeToken?: string | null;
  /**
   * Unit L4: the user's answer about this crossing, when the write declared one. Read by R9–R14,
   * and by nothing else — a write that declares no crossing never reaches them.
   */
  approval?: HandoffApproval | null;
  /**
   * A move request: whether the task serves one of the criteria of the project it would leave, as
   * read from its row (`ProjectHandoffService.servesCriterionOf`). Read by R8 for a move out of a
   * settled project, and by nothing else.
   */
  servesSourceCriterion?: boolean;
};

/** Unit L4: what a write that was allowed under an approval must spend inside its transaction. */
type HandoffSpend = {
  authority: HandoffAuthority;
  handoffId: string;
};

/**
 * Unit L4: what a request to MOVE a task may carry — the destination, the declaration, and the
 * target project's criterion the task will serve there (account owner, 2026-10-06). `scopeToken`
 * is the scope claim every write may present (§2 SC3), not a field of the task.
 */
const MOVE_REQUEST_FIELDS: ReadonlySet<string> = new Set([
  'projectId', 'handoff', 'criterionKey', 'scopeToken',
]);

/**
 * Unit L4: the cross-project prerequisite edges a plan asks for.
 *
 * `answers` is what the preflight judges; `edges` is what the transaction re-judges under a lock,
 * because a prerequisite can move between the two and `project_id` is not a key column.
 */
/**
 * Unit L4: the authority facts a plan was admitted against, as captured before the transaction and
 * compared inside it. Only fields that decide REFUSE or ALLOW are here — a warning that drifts is
 * still only a warning, and locking rows to keep one stable would be paying for nothing.
 */
type PlanAuthoritySnapshot = {
  projects: Record<string, {
    status: string;
    maxConcurrentTasks: number;
    sessionBudgetPerDay: number | null;
    /**
     * WHO the plan was judged against: the coordinating session and the team, as one digest.
     *
     * A team change is not cosmetic on this path — membership is what decides whether an assignee
     * can ever be dispatched, and the coordinator pointer is who may write here at all. Both are
     * read by the preflight without a lock, so both are compared under one. Fail-closed on purpose:
     * a plan judged against one team and written against another is a plan nobody judged.
     */
    identityDigest: string;
  }>;
  workspaceIds: string[];
  providerSlugs: string[];
  taskProjects: Record<string, string | null>;
};

/** Unit L4: what a preflight concluded, and what the transaction has to re-check before writing. */
type PlanAdmission = {
  findings: PlanPreflightFinding[];
  workspaceIds: string[];
  providerSlugs: string[];
  snapshot: PlanAuthoritySnapshot;
  /** Unit L7: the world the findings were judged against, so a preview and a refusal describe the
   *  same plan rather than two reads of it. */
  facts: PlanFacts;
};

type DependencyCrossings = {
  answers: Record<string, HandoffApproval | null>;
  edges: Array<{
    index: number;
    from: string | null;
    prerequisiteId: string;
    authority: HandoffAuthority;
    /** The recorded answer, when one exists — what the transaction spends. */
    handoffId: string | null;
  }>;
};

/**
 * One idempotent task write, as its key and its winner validator both read it.
 *
 * `operation` is a discriminator and not a comment: `idempotency_key` is one unique column shared
 * by every subsystem that writes a task (§13.2's defect filer and §7.3's verification filing both
 * key rows in it under their own templates), so what makes a row THIS request's earlier attempt is
 * that the whole tuple below reproduces the key it is filed under — not that something was found.
 */
type IdempotentTaskWrite = {
  operation: IdempotentTaskOperation;
  /** Null only for a caller-keyed create made with no session: a person's own, keyed to the account. */
  sessionId: string | null;
  turnId: string;
  title: string;
  description?: string | null;
  // Not part of the frozen key preimage (old rows must remain replayable), but checked on a
  // winner so two same-title creates in one turn cannot silently disagree about what runs.
  acceptanceCommand?: string | null;
  acceptanceExpectedExitCode?: number | null;
  completionCriterion?: TaskCompletionCriterionValue | null;
  completionCriterionOverrideReason?: string | null;
  /** Optional concrete fix link; omitted keeps pre-link idempotency rows replayable. */
  fixesOpenItemId?: string | null;
  /**
   * The key is the caller's (`callerKeyTurnSlot`), not the turn's. Its preimage is then the session
   * and the key alone, and the title and description are COMPARED on a replay rather than hashed: the
   * same key with a changed title must be refused as a different write, not filed as a new task under
   * a key that happens to hash differently.
   */
  callerKeyed?: boolean;
};

export type IdempotentTaskOperation = 'CREATE_TASK';

/**
 * The turn slot of a caller-keyed create (docs/orbit-agent-contract.md §5.2, gap G5).
 *
 * A caller's `idempotencyKey` takes the place of the turn in the key preimage, which is what makes a
 * retry in a LATER turn — after a timeout, a dropped answer, a restart — answer from the first send
 * instead of writing again. The account is in the slot so two tenants' keys can never meet on the
 * table-wide unique index; the session is already in the preimage beside it, so a key is the calling
 * session's (the account's, for a person's create with no session). A batch item is keyed by the
 * batch's key and its position. The prefix cannot collide with a turn id, which is a uuid.
 */
export function callerKeyTurnSlot(ownerId: string, key: string, index?: number): string {
  return index === undefined ? `caller:${ownerId}:${key}` : `caller:${ownerId}:${key}#${index}`;
}

/** A caller's idempotency key as it is matched: trimmed and NFC-normalised; blank is refused. */
export function normaliseCallerIdempotencyKey(raw: string | undefined | null): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const key = String(raw).trim().normalize('NFC');
  if (!key || key.length > 200) {
    throw new BadRequestException('idempotencyKey must contain 1 to 200 characters');
  }
  return key;
}

/**
 * The operation's byte in the key preimage — FROZEN, and not the same string as the descriptor.
 *
 * `idempotency_key` is persisted, and every key already in the table was hashed over `task-create`.
 * Renaming the literal to match the TypeScript spelling would recompute every key: a turn that
 * committed its tasks before an upgrade and is redelivered after it would compute a key that
 * matches nothing, find no winner and create the duplicates the whole mechanism exists to prevent
 * — silently, once per in-flight turn, at every deploy. So the descriptor is free to be named for
 * readers and the byte is not free to change at all.
 *
 * `task-idempotency-winner.spec.ts` pins the digest of a known input, so this table cannot be
 * edited without a test saying so.
 */
const IDEMPOTENCY_OPERATION_TAG: Readonly<Record<IdempotentTaskOperation, string>> = {
  CREATE_TASK: 'task-create',
};

/** Just the reads the scope derivation makes, so a transaction client is equally acceptable. */
type ScopeReadClient = Pick<Prisma.TransactionClient, 'session' | 'project'>;

/** Everything §4 needs that is not the write itself, read once per call. */
type ScopeWorld = {
  principal: ScopePrincipal;
  scope: DerivedScope | null;
  projectStatus: Readonly<Record<string, ScopeProjectStatus>>;
  mode: ReturnType<typeof projectScopeMode>;
};

/**
 * Whether a run on `running` is not what the task is pinned to (docs/provider-engine-contract.md §3.5):
 * another credential than the provider pin, or another engine than the engine pin. Named for the
 * refusal by slug, and as `<slug> on <CLI>` where both sides spend the same credential on different
 * engines; an engine pinned alone is named by its CLI. Null when the run is the pinned one.
 */
function pinConflict(
  task: { engine?: string | null; provider?: string | null },
  running: { engine: AgentProvider | null; provider: string },
): { pinned: string; running: string } | null {
  const pinnedEngine = isEngine(task.engine) ? task.engine : null;
  const providerMoved = !!task.provider && task.provider !== running.provider;
  const engineMoved = !!pinnedEngine && !!running.engine && pinnedEngine !== running.engine;
  if (!providerMoved && !engineMoved) return null;
  if (!task.provider) {
    return {
      pinned: ENGINE_CLI_NAMES[pinnedEngine!],
      running: running.engine ? `${running.provider} on ${ENGINE_CLI_NAMES[running.engine]}` : running.provider,
    };
  }
  const [pinned, runningLabel] = credentialPairLabels({ engine: pinnedEngine, provider: task.provider }, running);
  return { pinned, running: runningLabel };
}

/** The credential a task's next fresh run would spend (dispatchEngines), and whether it is a runner's
 *  own sign-in to an engine — the one kind of credential a runner reports the quota of. */
type DispatchCredential = { provider: string; login: boolean };

/**
 * The credential a task's run spends when nothing routes it (docs/provider-engine-contract.md §1.2): its
 * provider pin; else, for an engine pinned alone, that engine's own credential — its sign-in, OpenCode's
 * own configuration, DeepSeek Harness's default key; else the Agent's seed. A runner sign-in is a slug
 * that names an engine keeping accounts, and — for a seed — the one the session said was built in.
 */
function dispatchCredentialOf(
  pins: { engine: string | null; provider: string | null },
  seed: { provider: string; providerBuiltin: boolean },
): DispatchCredential {
  if (pins.provider) return { provider: pins.provider, login: isAccountEngine(pins.provider) };
  if (isEngine(pins.engine)) return { provider: pins.engine, login: isAccountEngine(pins.engine) };
  return { provider: seed.provider, login: seed.providerBuiltin && isAccountEngine(seed.provider) };
}

type TaskMachineStart = Awaited<ReturnType<typeof resolveWorkspaceMachineStart>>;

/** What task-run-auto.ts reads of the runner a task run would be claimed by. */
const AUTO_RUNNER_SELECT = { name: true, displayName: true, modelCatalog: true, runtimeDefaultModels: true } as const;

/** That runner as task-run-auto.ts takes it; null when the workspace is bound to none (or it was not read). */
function autoRunnerFrom(
  row: { name: string; displayName: string | null; modelCatalog: unknown; runtimeDefaultModels: unknown } | null | undefined,
): TaskRunAutoRunner | null {
  return row
    ? { name: row.displayName || row.name, modelCatalog: row.modelCatalog, runtimeDefaultModels: row.runtimeDefaultModels }
    : null;
}

/** A task as task-run-auto.ts judges it: as a write leaves it, or as a start finds it. `projectId`, when
 *  given, names the project whose coordinator anchors an unpinned run (SessionsService.taskRunsWith). */
type TaskRunAutoSubject = {
  machine?: SeedMachine;
  id?: string | null;
  projectId?: string | null;
  assigneeId: string | null;
  engine: string | null;
  provider: string | null;
  model: string | null;
};

/** Whether the task's own pins put its runs on Claude Code's own sign-in: the `claude` provider, or the
 *  `claude` engine with no provider pin (its own sign-in, engine-provider.ts). Decided without a read. */
function pinsClaudeSignIn(subject: Pick<TaskRunAutoSubject, 'engine' | 'provider'>): boolean {
  const engine = subject.engine ?? null;
  const provider = subject.provider ?? null;
  if (provider === AgentProvider.CLAUDE) return engine === null || engine === AgentProvider.CLAUDE;
  return provider === null && engine === AgentProvider.CLAUDE;
}

/** What a planned run needs off a task to dispatch it: its identity, and the engine/provider/model
 *  pins that override the assignee workspace's own (null on all = inherit from the workspace). */
type TaskRunTarget = {
  id: string;
  title: string;
  /** The engine pin (Task.engine): the CLI the run is created on, beside the credential pin. */
  engine?: string | null;
  provider?: string | null;
  model?: string | null;
  /** What a fresh Session is created with instead of the pins, when smart selection routed it
   *  (docs/model-routing-design.md §8.3). The pins stay what a refusal names: nobody pinned these.
   *  A null provider is the routed engine's own sign-in on the runner. */
  routed?: { engine: string | null; provider: string | null; model: string | null; effort: string | null } | null;
  /** The model a fresh Session that names none is created on, because its runner's default has no Auto
   *  (task-run-auto.ts), as the plan froze it. */
  autoModel?: string | null;
};

/**
 * What a run is created with (docs/model-routing-design.md §7.4): the route's engine, credential,
 * model and effort when it is applied — written out rather than left to `sessions.create`, whose
 * Agent seed may have moved by the time a takeover carries the plan out — and otherwise the task's
 * pins, naming no effort, exactly as before routing.
 */
function taskRunDispatch(
  task: { engine?: string | null; provider?: string | null; model?: string | null },
  route: TaskRunRoute | null,
): Pick<TaskRunExecuteTarget, 'engine' | 'provider' | 'model' | 'effort'> {
  return route?.applied
    ? { engine: route.engine, provider: route.provider, model: route.model, effort: route.effort }
    : { engine: task.engine ?? null, provider: task.provider ?? null, model: task.model ?? null, effort: null };
}

/**
 * A route that left the run to the runner's default, with the line that says why the run is on another
 * model after all (task-run-auto.ts): the decision clients show beside the run must not read "keeps the
 * agent's model" for a run created on `autoModel`.
 */
function withAutoModelReason(route: TaskRunRoute | null, autoModel: string | null): TaskRunRoute | null {
  if (!route || !autoModel) return route;
  return {
    ...route,
    reasons: [...route.reasons, `Runs on ${autoModel}: task runs start in Auto, and the runner's default model has none`],
  };
}

/**
 * The task a bound run target carries out. A routed target names what routing chose, not the task's
 * pins, so the pins are read back from the decision: its model is never one — a pinned model is not
 * routed — and its engine and provider are ones only when the task pinned them.
 */
function boundRunTask(
  target: Pick<TaskRunExecuteTarget, 'taskId' | 'title' | 'engine' | 'provider' | 'model' | 'effort' | 'route' | 'autoModel'>,
): TaskRunTarget {
  const { route } = target;
  const autoModel = target.autoModel ?? null;
  if (!route?.applied) {
    return {
      id: target.taskId, title: target.title, engine: target.engine, provider: target.provider, model: target.model,
      autoModel,
    };
  }
  return {
    id: target.taskId,
    title: target.title,
    engine: route.baseline.engineSource === 'task-pin' ? target.engine : null,
    provider: route.baseline.providerSource === 'task-pin' ? target.provider : null,
    model: null,
    routed: {
      engine: target.engine ?? route.engine,
      provider: target.provider ?? route.provider,
      model: target.model,
      effort: target.effort,
    },
    autoModel,
  };
}

const dispatchConditionSelect = {
  text: true, unit: true, probeCommand: true, compareOp: true, firedAt: true, lastValue: true, state: true,
  events: { where: { kind: 'FIRED' }, orderBy: { at: 'desc' }, take: 1, select: { value: true } },
} satisfies Prisma.ConditionSelect;

/** The same routing inputs and brief for a sweep preview and a fresh task press. */
const taskPlacementSelect = {
  id: true, ownerId: true, assigneeId: true, projectId: true, forkRunnerId: true,
  engine: true, provider: true, model: true, modelHint: true, modelHintReason: true,
  title: true, description: true, acceptanceCriteria: true, acceptanceCommand: true, acceptanceExpectedExitCode: true,
  completionCriterion: true, isForeman: true, verifiesTaskId: true, codeless: true,
  ...TASK_STANDARD_SELECT, list: { select: { instructions: true } }, project: { select: TASK_DELIVERY_SELECT },
} satisfies Prisma.TaskSelect;

/**
 * Why a bound single-run plan no longer describes the task it was bound for, or null while it still
 * does: one of the dispatch-relevant pins — the engine, the provider, the model, the assignee
 * workspace or its runner — has changed since the plan was bound.
 *
 * Only a CREATE plan is ever judged: a RESUME or ADOPT names a run that already exists. And this is
 * only half of the rule `abandonStaleCreatePlan` applies — the other half is that the plan's Session
 * provably does not exist — because a plan whose effect may have landed is taken over, never replaced.
 *
 * The plan's pins are read the way `boundRunTask` reads them back (a routed plan pins only what the
 * task pinned), and a plan bound before targets carried an engine reads its engine beside the task's
 * current pins (`taskRunEngine`), exactly as carrying it out would.
 */
function staleCreatePlan(
  // A single run's target, or a bulk Run's item with its plan read off it (the same frozen fields).
  target: Pick<
    TaskRunExecuteTarget,
    'plan' | 'taskId' | 'title' | 'engine' | 'provider' | 'model' | 'effort' | 'route' | 'workspaceId' | 'runnerId' | 'workspaceMachineId' | 'fromVersion'
  >,
  current: {
    engine: string | null;
    provider: string | null;
    model: string | null;
    assignee: { id: string; runnerId?: string | null; machines?: { id: string; runnerId: string }[] } | null;
  },
  selected?: TaskMachineStart,
): string | null {
  if (target.plan.kind !== 'CREATE') return null;
  const bound = boundRunTask(target);
  const engine = target.fromVersion ? taskRunEngine(target, current) : bound.engine ?? null;
  const changed: string[] = [];
  const compare = (field: string, was: string | null | undefined, now: string | null) => {
    if ((was ?? null) !== now) changed.push(`${field} ${was ?? 'none'} -> ${now ?? 'none'}`);
  };
  compare('engine', engine, current.engine);
  compare('provider', bound.provider, current.provider);
  compare('model', bound.model, current.model);
  compare('workspace', target.workspaceId, current.assignee?.id ?? null);
  // If every candidate is refused there is no new winner. Keep a still-attached frozen runner
  // so its original refusal and recovery action survive the retry.
  const attached = current.assignee?.machines?.find(m => m.runnerId === target.runnerId);
  const runnerId = multiMachineReads() || target.workspaceMachineId
    ? selected?.runnerId ?? attached?.runnerId ?? null : taskBindingRunner(current.assignee);
  compare('runner', target.runnerId, runnerId);
  if (target.workspaceMachineId) compare('machine', target.workspaceMachineId, selected?.machineId ?? attached?.id ?? null);
  return changed.length > 0 ? changed.join(', ') : null;
}

/**
 * What a bulk Run reads off each task it plans: what it classifies the task by, and everything one
 * item of its plan is built from (planBatchItem), scoped to the owner as its subtask read is. Shared with the re-plan of a stale item
 * (replanStaleBatchItems), so a re-planned item is built from exactly what a fresh press would read.
 */
const batchRunTaskSelect = (ownerId: string, frozen = false) => ({
  ...taskPlacementSelect,
  status: true,
  runAt: true,
  startWhenConditionId: true,
  // §13.6 SU6, read here so a retired task — or a check of replaced work — is CLASSIFIED
  // before anything with an effect. See the skip below.
  supersededByTaskId: true,
  terminalReason: true,
  // §13.1 AG6, the same two facts the single Run reads, so the two buttons cannot disagree
  // about whether a row is work. Owner-scoped like every other reader of this predicate.
  completionPolicy: true,
  children: { where: { ownerId }, select: { id: true }, take: 1 },
  verifies: { select: { supersededByTaskId: true, terminalReason: true } },
  // Whether its project was cancelled — the gate `execute` applies third, classified here —
  // and how the run's work reaches its line, which the prompt says (§10.5 O-L3).
  project: { select: { status: true, ...TASK_DELIVERY_SELECT } },
  // Its runner's catalogue too: whether the run would have Auto (task-run-auto.ts).
  assignee: { select: { id: true, ...taskBindingSelect(frozen), runner: !multiMachineReads() && { select: AUTO_RUNNER_SELECT } } },
}) satisfies Prisma.TaskSelect;

type BatchRunTask = Prisma.TaskGetPayload<{ select: ReturnType<typeof batchRunTaskSelect> }>;

export { buildTaskExecutionPrompt };

// Version-agnostic (UUIDv7-safe) shape check. A non-UUID id would otherwise reach
// Postgres and surface as a 500; we treat it like any unknown task instead.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The run in the way of a start, with everything `foreignClaimRefusal` names about it.
 *
 * Single-run dedup (开始执行 / bulk Run): a task is already mid-flight while a work session
 * CARRIES it (`sessionCarriesTaskSql`, sessions/task-work-carrier.ts) — a turn queued or running,
 * or the session parked at AWAITING_INPUT with something that will wake it (a background job, a
 * watch it observes, a scheduled wake-up, an armed retry). Re-triggering such a task is refused
 * with the run in the way named, never delivered into it. A session parked with nothing to wake
 * it, or INTERRUPTED by a person, is idle: it falls through to the resume path, where the trigger
 * delivers its prompt as a new turn instead of silently returning the parked session and doing
 * nothing.
 */
type TaskRunHolder = {
  id: string;
  status: RunStatus;
  workspaceId: string | null;
  /** The engine it runs on (Session.engine), and what the old rules derive it from without one. */
  engine: string | null;
  provider: string;
  providerBuiltin: boolean;
  ownerId: string;
  model: string | null;
  startsTaskWork: boolean;
  cancelRequestedAt: Date | null;
};

/**
 * What one run request answers with, and what its receipt stores verbatim.
 *
 * Spelled out rather than inferred because it is a WIRE shape now: a repeat of a request reads it
 * back off the receipt, so the two branches have to be discriminable by a reader that did not
 * watch the call — and every caller can ask for `sessionId` without first proving which branch it
 * got, which is what the callers have always done.
 */
export type TaskRunAnswer =
  | { ok: true; sessionId: string | undefined; skipped?: undefined }
  | {
      ok: false;
      skipped:
        | 'superseded'
        | 'aggregate-parent'
        /**
         * The task is filed under a cancelled project (projectNotCancelledSql). Released, not
         * frozen: reopening the project lifts it, and the same fact arriving then must be able to
         * start the task.
         */
        | 'project-cancelled'
        /**
         * The task is filed under a project that does not move by itself: its owner has not started
         * it, or has paused it (`project-pause-dispatch.ts`). Automatic callers only. Released, not
         * frozen: starting or resuming the project lifts it, and the same moment arriving then must
         * be able to start the task.
         */
        | 'project-not-started'
        | 'project-paused'
        /**
         * The run would not have Auto (task-run-auto.ts): the task is pinned to a model without it, or
         * its runner has no model with it. Automatic callers only; a person is refused
         * TASK_MODEL_HAS_NO_AUTO. Released, not frozen: re-pinning the task lifts it, and the same moment
         * arriving then must be able to start the task.
         */
        | 'model-has-no-auto'
        /**
         * Nothing can run it now: every account that could has been set aside by account health
         * (docs/routing-account-health-design.md §7.5). Automatic callers only; a person's start is refused
         * ACCOUNT_NEEDS_ACTION. Released, not frozen: the hold lifts when the first of those accounts' trials
         * is due, and the same moment then starts the task.
         */
        | 'account-needs-action'
        /**
         * The only models that can run are more than one tier below the tier it asks
         * (docs/model-routing-design.md §3.6). Automatic callers only; a person's start is refused
         * MODEL_TIER_UNAVAILABLE. Released, not frozen: the same moment starts the task once a model in reach
         * can run.
         */
        | 'model-tier-unavailable'
        | 'placement-changed'
        /**
         * The moment this request names has passed: `task_dispatch_epoch` has moved since the scan
         * that produced this delivery. Terminal, and the one automatic stand-down that is — the
         * epoch only goes up, so the moment this token names can never come back, and every later
         * delivery of it is answering the same gone moment.
         */
        | 'stale-epoch'
        /**
         * The task this request was planned against was deleted before its Session could be
         * written. Terminal by construction — the plan names a row that no longer exists and every
         * later delivery would fail on the same foreign key — so it is frozen rather than released.
         */
        | 'target-tombstoned';
      sessionId?: undefined;
    };

/**
 * What one press of the bulk Run answers with, and what its receipt stores verbatim.
 *
 * `results` is the per-item half: the tally says how many started, and a repeat of the press has to
 * be able to say WHICH — both because that is what a client refreshing the rows it just started
 * needs, and because "the same answer" is only checkable if the answer names its parts.
 */
export interface TaskBatchRunResult {
  dispatched: number;
  failed: Array<{ id: string; ok: false; error: string; sessionId?: undefined }>;
  skipped: Array<{ id: string; title: string; reason: string }>;
  runnerIds: string[];
  batchId: string | null;
  maxConcurrent: number | null;
  results: Array<
    | { id: string; ok: true; sessionId: string | undefined }
    | { id: string; ok: false; error: string; sessionId?: undefined }
  >;
}

/** How many times a task run re-attempts its insert behind a NOWAIT fence that said "retry". */
const TASK_RUN_FENCE_RETRIES = 3;
/** First backoff, doubled per attempt: 20ms, 40ms, 80ms — a lock somebody is holding, not a queue. */
const TASK_RUN_FENCE_BACKOFF_MS = 20;

/**
 * §13.8: the delivery contract a comment written by THIS binary is under.
 *
 * Written explicitly on every comment create. The column defaults to 0 — the inline best-effort
 * loop a binary predating the ledger used — so a rolling deploy cannot have one comment delivered
 * by both mechanisms, or by neither.
 */
export const TASK_COMMENT_MENTION_DELIVERY_VERSION = 1;

/**
 * §13.8: a delivery that cannot land, with the shape a reader can act on.
 *
 * `availability` is the distinction that decides whether the attempt budget is spent. A runner that
 * is not bound, a provider that is down, a lease that was stolen — none of those is a property of
 * the message, and all of them clear without anybody touching the mention. Spending the budget on
 * them means a message is abandoned because a machine was rebooting.
 */
class MentionUndeliverable extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly availability = false,
    /** What would clear this, addressed to whoever can do it. Stored, not just logged. */
    readonly requiredAction: string | null = null,
  ) {
    super(message);
    this.name = 'MentionUndeliverable';
  }
}

/** How many delivery attempts a mention gets before it is DEAD and somebody has to look. Spent only
 *  by failures belonging to the delivery — availability refunds; see `MentionUndeliverable`. */
const MENTION_DELIVERY_MAX_ATTEMPTS = 8;

/**
 * How many times a delivery may be LEASED before it is DEAD regardless of why.
 *
 * The other loop: a row whose worker dies before it decides anything spends no attempt, so the
 * attempt budget alone can never end it. Generous relative to the attempt budget, because a lease
 * is also taken to poll a SESSION_CREATED row for its turn — this bounds a pathology, it is not a
 * second retry policy.
 */
const MENTION_DELIVERY_MAX_CLAIMS = 64;

/** How long to wait before looking again for the turn a created conversation has not seeded yet. */
const MENTION_DELIVERY_TURN_POLL_MS = 15_000;

/** How long a worker's claim on a delivery row is good for. A worker that dies frees it by expiry
 *  rather than by leaving it stranded. */
const MENTION_DELIVERY_LEASE_MS = 60_000;

/** Conditions that will not change by waiting: the row ends here rather than spending its budget
 *  on retries nobody expects to succeed. */
const MENTION_DELIVERY_TERMINAL_CODES = ['WORKSPACE_GONE', 'COMMENT_GONE'];

/** Codes that mean "this landing is spent, take the next one": the ledger drops its binding so the
 *  retry chooses again rather than coming back to a session that can no longer carry the message. */
const MENTION_DELIVERY_REBIND_CODES = ['TURN_STRANDED'];

/** A lock fence from migration 0130, which must keep its own meaning rather than being swallowed as
 *  "this landing is spent" — nothing is spent, the rows were simply busy. */
function isTaskWorkFence(error: unknown): boolean {
  return taskFenceConflictMessage(error) != null;
}

/** Backoff ceiling. Deliberately half an hour rather than longer: a runner that comes back after a
 *  day should deliver its messages within the half hour, not on the next deploy. */
const MENTION_DELIVERY_MAX_BACKOFF_MS = 30 * 60_000;

/** How many deliveries one sweep takes. Bounded so a burst of mentions cannot monopolise the tick
 *  the other three sweeps share. */
const MENTION_DELIVERY_PER_SWEEP = 20;

/**
 * How far `assertNoParentCycle` walks up a subtask chain before it refuses to judge.
 *
 * A bound, not a product rule: the walk is one query per level, and a decomposition fifty levels
 * deep is a mistake rather than a plan. It also guarantees the loop ends even if the stored tree
 * is somehow malformed.
 */
const MAX_TASK_PARENT_DEPTH = 50;

/**
 * The two `ref`s a paired single create wires itself with (`verification` on the single door).
 *
 * Internal and never stored — `ref` exists only to let one item of a batch name another, and the
 * pair is written through the batch. They are constants rather than locals so the subject's and the
 * verifier's halves cannot be spelled differently in one call; the verifier's `verifiesRef` is the
 * link, and a typo there would file an unpaired subject through the very door that refuses one.
 */
const VERIFICATION_PAIR_SUBJECT_REF = 'verification-subject';
const VERIFICATION_PAIR_VERIFIER_REF = 'verification-check';

/** The only exception kinds a task may be filed as a concrete fix for. */
const FIXABLE_OPEN_ITEM_KINDS: readonly string[] = [
  ...INTEGRATION_ITEM_KINDS,
  'TASK_FAILED',
];

/**
 * What a task LIST row needs: every scalar column except `description`, plus the assignee
 * (with its runner, for the batch-run modal) and the comment tally. No client renders a
 * description in a list row — the detail panel fetches `GET /tasks/:id` for that — and it
 * averages ~500 bytes per task, so including it here inflated a 200-row page by ~46% and a
 * 701-task list view by ~440KB for bytes that were parsed and thrown away.
 *
 * `projectId`, `parentTaskId` and `acceptanceCriteria` are in for the same reason the rest of the
 * scalars are, and the same reason `description` stays out. They are what a row is filed under,
 * what it is part of, and what would settle it — a coordinator listing its project's tasks reads
 * all three off the page it already has, where without them the only way to learn that a row is a
 * subtask is one `GET /tasks/:id` per row, description included. They are three small columns, not
 * a relation: no join, no fan-out, and `children`/`comments` stay out for exactly that reason.
 */
export const TASK_LIST_SELECT = {
  id: true,
  title: true,
  status: true,
  ownerId: true,
  creatorType: true,
  creatorId: true,
  assigneeId: true,
  dueDate: true,
  runAt: true,
  createdAt: true,
  updatedAt: true,
  listId: true,
  projectId: true,
  fixesOpenItemId: true,
  parentTaskId: true,
  acceptanceCriteria: true,
  acceptanceCommand: true,
  acceptanceExpectedExitCode: true,
  acceptanceTimeoutSeconds: true,
  completionCriterion: true,
  completionCriterionOverrideReason: true,
  labels: true,
  creatorSessionId: true,
  autoRunWhenReady: true,
  // Where the row stands in its list's queue, which a coordinator setting it needs to read back
  // from the same page it chose the rows on.
  priority: true,
  engine: true,
  provider: true,
  model: true,
  modelHint: true,
  modelHintReason: true,
  // Two enum columns and the relation they are about, in for the same reason parentTaskId is: a
  // reader looking at a project's tree needs to know which rows complete themselves, which rows
  // are checks and of what, and what those checks concluded — and the only alternative is one GET
  // per row. `verifiesTaskId` is spelled base62 on the way out, like every other id here.
  completionPolicy: true,
  verdict: true,
  verifiesTaskId: true,
  // §13.6's three supersession columns, in for the same reason: a reader looking at a project's
  // history needs "this one was replaced, and by that one" without one GET per cancelled row —
  // otherwise the only way to tell a replaced attempt from a dropped one is to read the comments.
  supersededByTaskId: true,
  supersededAt: true,
  terminalReason: true,
  // The refusal the task's latest start met before its run began (task-dispatch-refusal.ts), in for
  // the reason the rest are: a task that could not start looks like any other OPEN row, and the list
  // is where a reader looking for why a project has stopped is looking.
  dispatchRefusal: true,
  get assignee() { return { select: taskListAssigneeSelect() }; },
  _count: { select: { comments: true } },
} satisfies Prisma.TaskSelect;

/**
 * Database-side mirror of the task row's Run/Retry visibility predicate, correlated to an
 * outer `task t`: not finished, assigned to a workspace that has a runner, no run already in
 * flight, and no prerequisite still outstanding.
 *
 * Spelled as `NOT EXISTS` rather than Prisma relation filters (`sessions: { none }`,
 * `dependsOn: { none }`) on purpose. Prisma compiles those into `id NOT IN (SELECT …)`,
 * which makes PostgreSQL hash *every* dependency edge in the account before it can return
 * a single row — on a 56k-task/55k-edge account that is ~200ms, paid on every list request
 * and every poll. `NOT EXISTS` is index-driven and short-circuits per row, so an ordered
 * page stops as soon as it has enough rows: measured 200ms -> 13ms for one 200-row page.
 *
 * Kept literally in step with the Run button's own gate (see `canRun` and the execute
 * path) — the Ready tab must never offer a run the API would reject.
 */
/**
 * Was this duplicate-key error one of the TWO unique keys a task run's Session insert can reach?
 *
 * Two are in range and no others: the execution claim (`task_id`; `session_task_execution_claim_idx`
 * and, beside it since 1426, `session_task_execution_claim_idx_finished_at`), and — since the
 * id is now derived from the request (`taskRunDesiredSessionId`) rather than drawn at random — the
 * PRIMARY KEY. `share_token` is the table's only other unique key, and a legacy task run leaves it
 * NULL, which PostgreSQL treats as distinct.
 *
 * Still narrowed, for the reason it always was: a collision outside this pair is a different fact
 * entirely, and the recovery below would answer it with a sentence about running a task.
 *
 * WHICH of the two it was is deliberately NOT decided here. The error says enough to know it
 * belongs to this unit and not enough to name the row, and the row is the whole answer — so the
 * classification is a READ, exactly as §7.7 D5-b1 has the Coordinator door do it.
 */
function isTaskRunClaimConflict(error: unknown): boolean {
  const named = conflictingUniqueKey(error);
  // The index NAMES come first because they are the only spelling every release has given us:
  // prisma 7.9 reported the conflicting COLUMNS (`constraint.fields: ['task_id']`) and 7.10
  // replaced that with the index's own name (`constraint.index`), leaving no column list at all.
  // A predicate that knew only the columns therefore stopped recognising the claim index the
  // moment the client moved — `session_task_execution_claim_idx` contains neither `task_id` nor
  // a standalone `id` — and every lost claim went back to reaching the API as a 500. Both
  // releases put the index name in `originalMessage`, so matching on it holds either way.
  return namesExecutionClaimIndex(named) || /session_pkey/.test(named)
    || /task_id/.test(named) || /\bid\b/.test(named);
}

// The guard goes first and changes no row: it is a necessary condition for the execute predicate's
// dependency walk (see `everyPrerequisiteDoneOrRetiredSql`). What it changes is where the walk
// runs. The owner-wide Ready badge walked every OPEN row, 7.4s on the 109,875-task project; with the
// guard it walks the ~400 rows that pass, in 0.8s, and counts the same 354.
const RUNNABLE_TASK_SQL = () => Prisma.sql`${Prisma.raw(everyPrerequisiteDoneOrRetiredSql('t'))}
  AND ${Prisma.raw(manualRunnableTaskSql('t'))}`;

/**
 * This task's CURRENT dispatch moment has already had its automatic run: a condition on a
 * `task_run_request receipt`, correlated to an outer `task t`.
 *
 * Both candidate predicates below dispatch through `dispatchReadyTask`, which names its request
 * `TASK_RUN_TRIGGER.dependency(task, epoch)`, and `execute` answers a COMPLETED receipt from the
 * receipt before it reads anything else. So once a moment has had its run, every later pass over
 * that moment is handed the same run back — `ok: true`, about a Session that may have ended long
 * ago. The sweep counted that as a dispatch, logging `-> auto-run` and spending a materialisation
 * slot on it every minute, while nothing started the task again (2026-09-12: six tasks, the oldest
 * for three weeks).
 *
 * A run ending does not move the moment by itself: 0137's triggers advance an epoch on a task-row
 * fact — this task's `status` or `run_at`, a prerequisite's `status`, the edges — and a Session
 * ending is none of those. Where an ended run is meant to go back into the pool, whatever decides so
 * moves the moment on: a status write (`reclaimStalledTask` returning an IN_PROGRESS task to OPEN
 * advances the epoch), or, for a run that ended while its task stayed OPEN, the retry policy
 * (`rearmEndedAutoRuns`, 2026-09-14), which re-arms the moment once the failure backoff, the failure
 * limit and the quota gate allow it, and never for a run somebody asked to stop. Until then the task
 * has had this moment's automatic run; another one is a new moment's to start, or a person's (Run
 * Now names its own request and is fenced by no moment).
 *
 * In the SQL rather than after the scan, because both scans spend a budget inside the statement:
 * the independent scan's `rank <= free` window and `dispatchIndependentSiblingsOf`'s LIMIT. The
 * token is `TASK_RUN_TRIGGER.dependency` spelled in SQL — a UUID's text form is the lowercase one
 * Prisma returns, a BIGINT's is its digits — and `receipt`/`moment` rather than `r`/`e`, because the
 * sweep's own scan joins `runner r` and `task_dispatch_epoch e` around it.
 *
 * The epoch is an argument rather than a correlated subquery, so a caller whose own statement
 * already joins the moment can name that join instead of reading the row a second time. That is
 * not a micro-optimisation: a correlated subquery here is evaluated once per candidate row, and
 * `endedAutoRunMoments` scans the DEPLOYMENT, so on 2026-09-20 it evaluated 109,792 index scans
 * (440k buffer touches) to re-read a row the plan had already joined into the same statement —
 * 930ms of a 1.8s statement, and half the deployment's plan cost. `task_dispatch_epoch.task_id` is
 * UNIQUE and that join is an inner one, so the two readings cannot differ.
 *
 * The two candidate predicates pass the correlated form because they do not reach this subquery
 * with the deployment's rows: their anchors narrow the set first, and the sweep measures it 4
 * times rather than 109,792 — nothing worth a second change to a live measurement, which is not
 * the same as it being free.
 */
const AUTO_RUN_MOMENT_DISPATCHED_SQL = (epoch: Prisma.Sql) => Prisma.sql`
  receipt.owner_id = t.owner_id
  AND receipt.action_kind = ${TASK_RUN_ACTION.execute}
  AND receipt.request_token = 'dep:' || t.id::text || ':'
    || ${epoch}::text
  AND receipt.status = 'COMPLETED'`;

/**
 * The moment read through a correlated subquery — the form the two candidate predicates below
 * pass, kept spelled exactly as it was: their statements are mid measurement, and a change here
 * is a new queryid for both of them.
 */
const CORRELATED_DISPATCH_MOMENT_SQL = Prisma.sql`(SELECT moment.epoch FROM task_dispatch_epoch moment WHERE moment.task_id = t.id)`;

/**
 * The task a `dep:` receipt names, read back OUT of its token — the entry point that lets the
 * planner drive the retry read's receipt join from the receipt side instead of from the task table.
 *
 * `AUTO_RUN_MOMENT_DISPATCHED_SQL` compares a token to one COMPUTED FROM `t`, so as a join clause
 * it is useless to the planner: it cannot hash a value it does not have until it has already read
 * every task. `endedAutoRunMoments` scans the whole deployment, so that is a `Seq Scan on task` of
 * 254 MB — `shared_buffers` is 128 MB, so over half of it is physical reads on every sweep — to
 * find the ~5 rows the retry policy is about, while the receipt side that selects them holds ~1.2k
 * rows. Measured 2026-09-20 on the deployment, alternating the two statements on one host:
 * 825 ms and 29,576 block reads, against 253 ms and zero reads once the join can start there.
 *
 * This clause is the one thing a join needs and the token cannot give it: an EQUALITY between
 * `t.id` and an expression over `receipt`, which is what a nested loop probes `task_pkey` with.
 *
 * It is a NECESSARY condition, not a narrowing — provable from the equality beside it, so it
 * selects the same rows. `'dep:' || t.id::text || ':' || <epoch>` is a canonical UUID's text form
 * (always 8-4-4-4-12, always lowercase, never a colon), so that token always matches this anchored
 * pattern and the capture is exactly `t.id`. Where it does not match it yields NULL and drops the
 * row; the equality beside it drops it too, for the same reason.
 *
 * Anchored and matched rather than `split_part(request_token, ':', 2)::uuid`, which is the same
 * value for these rows and a 22P02 for any other: this table also carries the manual doors' tokens
 * (a caller's bare `triggerId`), and a sweep that raises is a retry policy that stops running every
 * minute. The pattern can only ever capture a UUID's text form, so the cast cannot fail.
 *
 * The one thing this clause can drift from is `TASK_RUN_TRIGGER.dependency` — the token is spelled
 * twice here now, once as the writer builds it and once as the reader takes it apart, and a prefix
 * or a format change on either side silently empties the retry policy's candidate set rather than
 * raising. `task-auto-run-retry-after-run-ended.pg.spec.ts` is what holds the two together: it
 * drives the real sweep over a real PostgreSQL with tokens from that builder, so a drift stops the
 * re-arm it asserts. Nothing else in this file reads a token's parts — the other two candidate
 * predicates and the dispatched-moment check all compare whole tokens.
 */
const DEPENDENCY_TOKEN_TASK_SQL = Prisma.sql`
  substring(receipt.request_token from '^dep:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):')::uuid`;

/**
 * The auto-run sweep's candidate predicate (see reconcileReadyTasks), correlated to an outer
 * `task t`. Deliberately NOT the same predicate as RUNNABLE_TASK_SQL, and the two must not be
 * merged: this one is deployment-wide (no owner scope), requires status exactly OPEN rather
 * than "not DONE", only considers tasks opted into auto-run, requires the task to HAVE
 * prerequisites (a dependency-free task is not this predicate's business — it is
 * PROJECT_INDEPENDENT_READY_SQL's, on the same sweep), and counts the wider TASK_OCCUPYING set —
 * which includes idle-but-live AWAITING_INPUT/INTERRUPTED sessions — as "already being worked".
 *
 * The "has at least one DONE prerequisite" clause is logically implied by the two around it
 * (having prerequisites + none outstanding means they are all DONE), and is stated anyway
 * because it is the only *selective* entry point the planner has. Without it this predicate
 * is `status = OPEN AND auto_run_when_ready`, which on a real backlog is nearly every task in
 * the deployment, so PostgreSQL hash-joins all 55k dependency edges once a minute (measured
 * 264ms per sweep, and rewriting the anti-joins as NOT EXISTS alone only got it to 199ms —
 * with no LIMIT to stop at, the planner picks a hash anti-join either way). Anchored on DONE
 * prerequisites instead it seeks the few hundred finished tasks through
 * `task_dependency_depends_on_task_id_idx`: 264ms -> 32ms.
 *
 * `dispatch_authority` was deliberately NOT read here, nor in SCHEDULED_DUE_SQL, nor at execute()'s
 * automatic door. It named the Coordinator's dispatch pass as the starter for a coordinated
 * Project's tasks, and that pass was removed with the control loop — so the column stopped naming a
 * second starter and started naming none at all: every task in a coordinated Project
 * (0122's `task_dispatch_authority_derive` gave them COORDINATOR at birth) fell out of this
 * candidate set and never ran, with nothing else scanning for it. Whether a task runs by itself is
 * now answered by the task's own auto-run opt-in and its prerequisites — and, for a task filed under
 * a project, by whether that project moves (started and not paused: project-pause-dispatch.ts),
 * which is not the Automatic switch either. The column, the enum and the trigger that derived it
 * were then dropped — 0290 took the fanout, 0329 the rest — so there is no column here to read even
 * by mistake.
 */
/**
 * Facts every sweep candidate has (AUTO_RUN_READY_SQL and PROJECT_INDEPENDENT_READY_SQL both require
 * them), read off a row already in hand: a task without them is never held by the sweep, so the hold
 * read (signInHolds) is not asked about it at all.
 */
export function mayBeSweepCandidate(task: {
  status: string;
  autoRunWhenReady?: boolean | null;
  assigneeId?: string | null;
  assignee?: { id: string } | null;
}): boolean {
  return task.status === TaskStatus.OPEN && task.autoRunWhenReady === true
    && (task.assigneeId ?? task.assignee?.id) != null;
}

/** How many accounts a dispatch may find already being tried before it takes the route it has (§6.5). */
const TRIAL_CLAIM_ROUNDS = 3;

const AUTO_RUN_READY_SQL = () => Prisma.sql`
  t.status = 'OPEN'::task_status
  AND t.auto_run_when_ready = true
  AND ${Prisma.raw(taskMachineExistsSql('t.assignee_id'))}
  -- A held task is out of the sweep entirely: pausing a list is the stop for a campaign
  -- dispatching wrongly, so it has to work here, not only on the manual button. Filtered in SQL
  -- rather than by letting execute() throw per task, which would log one rejection per task per
  -- minute for as long as the pause lasts.
  --
  -- A column on the task, not NOT EXISTS (... task_list.paused). That spelling made the stop
  -- conditional on a row that could be deleted, and a veto that cannot be expressed reads as
  -- permission: deleting 112 paused-able lists released 55,513 tasks that then ran for a
  -- fortnight. Every clause here that permits must be positive and read off the task itself.
  AND t.dispatch_hold = false
  -- ...and so is a forked task whose start was refused on facts that still hold: a code binding on
  -- its project, or its workspace on another machine (recordForkDispatchRefusal). Offering it again
  -- before one of them changes is the same 409 every sweep, which is how it went unseen.
  AND NOT ${FORK_REFUSAL_STANDS_SQL}
  -- ...and so is a task filed under a cancelled project: its owner stopped pursuing the goal the
  -- task is for. Read off the project row, which outlives every task filed under it (see
  -- projectNotCancelledSql), and applied by every automatic door and by execute() alike.
  AND ${Prisma.raw(projectNotCancelledSql('t'))}
  -- ...and so is a task filed under a project that does not move by itself: one its owner has not
  -- started, or has paused (projectMovesForTaskSql). A prerequisite finishing is a reason to start
  -- the next task only in a project that is running; this pass used not to ask, so switching
  -- Automatic off — the old stop — never held a dependency chain back. One primary-key probe per
  -- candidate, after the anchor below has already narrowed them to a few hundred.
  AND ${Prisma.raw(projectMovesForTaskSql('t'))}
  -- Policy is deliberately NOT a candidate filter. The Session insert remains the fail-closed
  -- authority boundary. Filtering blocked work out here was the production silent READY bug: no
  -- Session and no dispatchAttempt existed for a reader to follow.
  --
  -- 0205 added a second clause beside this one, damping re-evaluation of a task whose last refusal
  -- had committed a wake instant that had not come round yet. 0224 removed the obligation that
  -- carried the instant, so a refused candidate is simply re-offered on the next sweep and refused
  -- again by the same boundary. That costs one rejected attempt per task per RECONCILE_INTERVAL_MS
  -- and buys back the property the damping traded away: nothing between a ready task and its start
  -- can be older than one sweep.
  --
  -- A schedule that has not come due yet is a veto, and it has to be one HERE as well as on the
  -- instant path (see triggerDependents): a task scheduled for Sunday whose last prerequisite
  -- lands on Friday is ready in every other sense, and without this clause the sweep would start
  -- it on Friday. "Earliest automatic start" has to hold against every automatic starter, not
  -- just the one that motivated it. NULL — no schedule at all — permits, which is what every
  -- task that predates the column is.
  AND (t.run_at IS NULL OR t.run_at <= now())
  -- ...and so is a startWhen that has not fired (docs/condition-triggers-design.md §5.2): a peer of run_at, the
  -- same veto. No startWhen permits, which is every task without one.
  AND ${Prisma.raw(startWhenPermitsSql('t'))}
  -- The auto-run sweep is for tasks that have prerequisites AT ALL: it is the "a dependency just
  -- completed, start what it released" pass, not a general starter. So it anchors on the task
  -- HAVING an edge, and the satisfaction of those edges is the clause below.
  --
  -- It used to anchor on having a DONE prerequisite, which was the same thing only while an edge
  -- could be satisfied by nothing else. §13.6 SU9 makes a chain-tail satisfy one, so a task whose
  -- single prerequisite was replaced — chain tail DONE, the named row CANCELLED — passed the
  -- satisfaction clause and failed the anchor, and the sweep never selected it.
  --
  -- So it anchors on what the satisfaction clause can actually be satisfied BY: an edge to a
  -- prerequisite that is DONE itself, or one that was replaced and has a successor to answer for
  -- it. A prerequisite is satisfied only by its chain tail, and the tail is the named row exactly
  -- when that row still holds its own work (DONE, not retired) and the successor's when it does
  -- not. That makes this a NECESSARY condition for the clause below — provable from it, not a
  -- narrowing of the candidate set — so it selects the same rows while sparing the planner the
  -- chain walk for every edge in the deployment.
  --
  -- That is the whole cost argument, and the reason it is stated HERE rather than left to the
  -- satisfaction clause. The chain walk is a correlated PL/pgSQL call per edge
  -- (task_dependency_tail_id), the sweep is deployment-wide, and "HAVING an edge" is 110,872
  -- edges over 110,502 tasks on the deployment this was measured against — so the planner
  -- evaluated the walk 109,732 times a sweep. That was 8.2s of a 10.4s sweep, and the hash of the
  -- whole task table it built to drive it spilled 1374 blocks (11 MB) per sweep into work_mem.
  -- Entering through the tasks that are DONE or retired instead walks the walk a few hundred
  -- times: 117ms, no spill, same rows. task_dependency_depends_on_task_id_idx is the index that
  -- carries this join; the eight indexes led by owner_id carry none of it, because there is no
  -- owner_id in this predicate at all and 109,786 of 111,798 tasks pass the status/opt-in filter,
  -- so a partial index on those columns would be an index over 98% of the table.
  AND EXISTS (
    SELECT 1 FROM task_dependency d
      JOIN task x ON x.id = d.depends_on_task_id
     WHERE d.task_id = t.id
       AND (x.status = 'DONE'::task_status OR NOT ${Prisma.raw(taskNotRetiredSql('x'))})
  )
  -- §13.6 SU9, and the same answer the Coordinator's pass gives: an edge names an ATTEMPT, and a
  -- replaced attempt's work is held by its successor. Read as a plain DONE check this is a
  -- prerequisite nothing can ever complete, and everything downstream of it waits for good.
  AND ${Prisma.raw(dependenciesSatisfiedSql('t'))}
  -- ...and a retired task is not a candidate at all: enumerating one every minute only to have
  -- execute() refuse it is a sweep arguing with itself.
  AND ${Prisma.raw(taskNotObsoleteSql('t'))}
  AND NOT EXISTS (
    SELECT 1 FROM session s
    WHERE s.task_id = t.id
      AND ${sessionHeldSql('s')}
  )
  -- ...nor is a task whose current dispatch moment has already had its automatic run. Offering it
  -- again is answered from that moment's receipt with the run it already started, and starts
  -- nothing (AUTO_RUN_MOMENT_DISPATCHED_SQL). A run that ended and may be retried comes back at a
  -- new moment instead (rearmEndedAutoRuns).
  AND NOT EXISTS (
    SELECT 1 FROM task_run_request receipt
    WHERE ${AUTO_RUN_MOMENT_DISPATCHED_SQL(CORRELATED_DISPATCH_MOMENT_SQL)})`;

/**
 * The candidate predicate for a Project's tasks that depend on NOTHING (see
 * dispatchIndependentSiblingsOf), correlated to an outer `task t`.
 *
 * AUTO_RUN_READY_SQL with its one anchor inverted, and that inversion is the whole of it: that
 * predicate is the "a prerequisite just completed, start what it released" pass and therefore
 * insists a candidate HAVE an edge, which leaves the tasks that have none with no automatic
 * starter at all. Here the reason to start is that a sibling under the same goal just finished,
 * and having no prerequisites is the entry condition rather than a disqualification.
 *
 * Every other clause is the same clause spelled the same way, because these are the standing rules
 * about dispatching a task rather than anything to do with which pass found it: OPEN, opted into
 * auto-run, not held by a paused list, not filed under a cancelled project, an assignee bound to a
 * runner, no schedule still in the future, not retired, nothing already occupying it (TASK_OCCUPYING, so an idle-but-live
 * session counts), and no automatic run already had at its current dispatch moment
 * (AUTO_RUN_MOMENT_DISPATCHED_SQL).
 *
 * `dependenciesSatisfiedSql` is the one clause deliberately NOT restated: a task with no edges
 * satisfies it vacuously, so it could only ever permit, and a gate that cannot refuse is one more
 * place for these two predicates to drift apart without either of them changing what it selects.
 *
 * Scoped to one Project by its caller rather than here, like AUTO_RUN_READY_SQL's owner scope: a
 * predicate that selected across Projects would be a second fleet-wide starter, and the budget
 * that bounds this one is a single Project's. Whether that Project moves by itself — started and
 * not paused (projectMovesSql) — is its callers' to ask too, on the join that scopes it: in the
 * sweep that join is the scan's only selective entry point.
 */
const PROJECT_INDEPENDENT_READY_SQL = () => Prisma.sql`
  t.status = 'OPEN'::task_status
  AND t.auto_run_when_ready = true
  AND t.dispatch_hold = false
  -- ...and so is a forked task whose start was refused on facts that still hold: a code binding on
  -- its project, or its workspace on another machine (recordForkDispatchRefusal). Offering it again
  -- before one of them changes is the same 409 every sweep, which is how it went unseen.
  AND NOT ${FORK_REFUSAL_STANDS_SQL}
  AND ${Prisma.raw(projectNotCancelledSql('t'))}
  AND ${Prisma.raw(taskMachineExistsSql('t.assignee_id'))}
  AND (t.run_at IS NULL OR t.run_at <= now())
  -- A startWhen that has not fired is the same veto as a run_at still to come (task-start-when.ts).
  AND ${Prisma.raw(startWhenPermitsSql('t'))}
  AND NOT EXISTS (SELECT 1 FROM task_dependency d WHERE d.task_id = t.id)
  AND ${Prisma.raw(taskNotObsoleteSql('t'))}
  AND NOT EXISTS (
    SELECT 1 FROM session s
    WHERE s.task_id = t.id
      AND ${sessionHeldSql('s')}
  )
  AND NOT EXISTS (
    SELECT 1 FROM task_run_request receipt
    WHERE ${AUTO_RUN_MOMENT_DISPATCHED_SQL(CORRELATED_DISPATCH_MOMENT_SQL)})`;

/**
 * An auto-run task the retry policy may re-arm (see rearmEndedAutoRuns), correlated to an outer
 * `task t`. The scan that uses it joins the current moment's COMPLETED receipt itself.
 *
 * The standing rules that decide whether re-arming a moment could lead anywhere, and only those:
 * OPEN, opted into auto-run, not held, not filed under a cancelled project, not filed under a project
 * that does not move by itself (not started, or paused — projectMovesForTaskSql), an assignee bound
 * to a runner, not retired, and nothing occupying it. An occupied task is not waiting on its moment
 * at all: the run occupying it (the moment's own, or one a person started by hand) is what holds it.
 * A paused project retries nothing, and it is asked here rather than left to the scans that would
 * dispatch the new moment, so a pause leaves the task on the moment it was on — and its read says
 * nothing about a retry, the pause being what holds it — instead of spending a re-arm on a moment
 * nothing may start. The rest of the two candidate predicates is left to them, because each of those
 * clauses is either fixed for the life of one moment or applied again by the pass that dispatches
 * the new one: a schedule, a prerequisite's status and the edges cannot change without advancing the
 * epoch themselves.
 */
const AUTO_RUN_RETRY_CANDIDATE_SQL = () => Prisma.sql`
  t.status = 'OPEN'::task_status
  AND t.auto_run_when_ready = true
  AND t.dispatch_hold = false
  AND ${Prisma.raw(projectNotCancelledSql('t'))}
  AND ${Prisma.raw(projectMovesForTaskSql('t'))}
  AND ${Prisma.raw(taskMachineExistsSql('t.assignee_id'))}
  AND ${Prisma.raw(taskNotObsoleteSql('t'))}
  AND NOT EXISTS (
    SELECT 1 FROM session s
    WHERE s.task_id = t.id
      AND ${sessionHeldSql('s')}
  )`;

/** An auto-run task whose current dispatch moment has had its automatic run, as the retry policy reads it. */
interface EndedAutoRunMoment {
  id: string;
  ownerId: string;
  workspaceId: string;
  runnerId: string | null;
  /** The moment the task is at: `task_dispatch_epoch.epoch`. */
  dispatchEpoch: bigint;
  /** The receipt's, so it still names the run after that Session has been purged. */
  sessionId: string | null;
  /** The run's own row, read for autoRunEnd; all null once that row is gone. */
  sessionStatus: RunStatus | null;
  /** The release column and the kind: whether, with no end reason, the release finished the work (autoRunEnd). */
  finishedAt: Date | null;
  sessionKind: string | null;
  endReason: string | null;
  completedAt: Date | null;
  archivedAt: Date | null;
  deletedAt: Date | null;
  /** The run's own automatic retry (AutoRetryService), when one is armed. */
  retryAt: Date | null;
  /** When the auto-retry sweep claimed that retry and began resuming the run (migration 0354): `retry_at` is NULL then,
   *  and the retry is still the run's. A claim older than RETRY_CLAIM_WINDOW_MS is given up by the sweep itself. */
  retryClaimedAt: Date | null;
  /** The task's engine and provider pins and whether smart selection is on for it (its account's
   *  switch; there is no per-Agent one): what a re-run would start on, and so which quota holds it (dispatchEngines). */
  taskEngine: string | null;
  taskProvider: string | null;
  modelRouting: boolean;
}

/**
 * Why the sweep leaves an auto-run task on a moment that has had its run, and what that asks of
 * whoever reads the reason. The task read (`autoRunSkipped`) returns the code and this text; the
 * retry policy (autoRunRetryDecisions) is what picks the code.
 */
const AUTO_RUN_SKIPPED_REQUIRED_ACTION = {
  STOPPED_ON_REQUEST:
    'start the task by hand (Run Now / task_start) when it should run again. Somebody asked this ' +
    'run to end or filed it away (Stop, End, Complete or Trash, by a person or an agent acting on ' +
    'their grant), and the sweep does not restart a run that was stopped',
  RETRY_BACKOFF:
    'nothing, unless it should run sooner: the sweep starts a new run at a new dispatch moment ' +
    'once retryAt has passed. Run Now / task_start retries it now',
  RETRY_LIMIT_REACHED:
    `find out why its runs fail, then start it by hand (Run Now / task_start): they have failed ` +
    `${MAX_AUTO_RUN_FAILURES} times, and the sweep does not retry it again`,
  ORBIT_FAULTS_HELD:
    `start the task by hand (Run Now / task_start) once the cause is fixed: its last ${HARNESS_FAULTS_IN_A_ROW} runs ` +
    "each stopped on a fault of Orbit's own, its runner's or the engine process's, on a machine or workspace that " +
    'cannot run it, or on a project rule that refused the start. Those runs do not count toward the retry limit or ' +
    'against its model, so the sweep holds the task instead of starting it again',
  QUOTA_EXHAUSTED:
    'nothing: the provider quota resets at retryAt, and the sweep retries the task then. Runs the ' +
    'quota killed do not count toward the retry limit',
  RUN_RETRY_ARMED:
    "nothing: the run's own automatic retry resumes it at retryAt. The sweep starts a new run only " +
    'once that retry has been spent or turned off',
  MOMENT_ALREADY_DISPATCHED:
    'start the task by hand (Run Now / task_start). Its run finished without failing and without ' +
    'settling the task, and the sweep does not repeat a finished run; a new moment (the task ' +
    "rescheduled, or its own or a prerequisite's status changing) makes it a candidate again",
} as const;

type AutoRunSkippedCode = keyof typeof AUTO_RUN_SKIPPED_REQUIRED_ACTION;

/** The retry policy's answer for one such task: re-arm its moment now, or what holds it and until when. */
type AutoRunRetryDecision =
  | { code: 'RETRY'; retryAt: null }
  | { code: AutoRunSkippedCode; retryAt: Date | null };

/**
 * The scheduled sweep's candidate predicate (see dispatchDueScheduledTasks), correlated to an
 * outer `task t`. Anchored on `run_at`, which is the one selective thing about it: a schedule is
 * rare, the partial index (migration 0110) holds only the tasks that have one, and every other
 * clause here is a re-check over the handful that are actually due.
 *
 * Deliberately NOT AUTO_RUN_READY_SQL with a date bolted on, and the differences are the whole
 * point of the feature:
 *
 *   * `auto_run_when_ready` is not required. That flag answers "should finishing a prerequisite
 *     start this", which is a question about dependencies; a clock is a different trigger, and a
 *     task with no dependencies at all is the ordinary case for one.
 *   * Prerequisites are not required to EXIST, only to be finished. The auto-run sweep insists a
 *     candidate have them because "all zero prerequisites are done" is not a reason to start
 *     anything. Here the reason to start is the time, and the dependencies are only a veto.
 *
 * What it shares with the auto-run sweep it shares exactly, because these are the standing rules
 * about dispatching a task rather than anything to do with scheduling: OPEN, not held by a paused
 * list, not filed under a cancelled project, not filed under a project that does not move by itself
 * (not started, or paused), an assignee bound to a runner, no prerequisite outstanding, and nothing already occupying
 * it (TASK_OCCUPYING, so an idle-but-live session counts — a scheduled run must not barge in on a
 * session that is merely waiting for a human).
 *
 * Every one of those is filtered here rather than left for execute() to reject, and not only for
 * speed: a schedule whose task is unassigned or paused is retained, not consumed, so letting it
 * reach execute() would log one rejection per task per minute for as long as the condition lasts.
 */
const SCHEDULED_DUE_SQL = () => Prisma.sql`
  -- Due: its time has come, or its startWhen condition has fired (docs/condition-triggers-design.md §5.2). A task
  -- has at most one of the two (task_run_at_or_start_when_chk). Both are retained, not consumed, by everything
  -- below: the start that keeps one clears it.
  (
    (t.run_at IS NOT NULL AND t.run_at <= now())
    OR (t.start_when_condition_id IS NOT NULL AND ${Prisma.raw(startWhenFiredSql('t'))})
  )
  AND t.status = 'OPEN'::task_status
  AND t.dispatch_hold = false
  -- ...and so is a forked task whose start was refused on facts that still hold: a code binding on
  -- its project, or its workspace on another machine (recordForkDispatchRefusal). Offering it again
  -- before one of them changes is the same 409 every sweep, which is how it went unseen.
  AND NOT ${FORK_REFUSAL_STANDS_SQL}
  AND ${Prisma.raw(projectNotCancelledSql('t'))}
  -- A schedule is an automatic start like the others: a project its owner has not started, or has
  -- paused, keeps its appointment (not consumed, so it fires once the project moves) and starts
  -- nothing meanwhile (projectMovesForTaskSql).
  AND ${Prisma.raw(projectMovesForTaskSql('t'))}
  AND ${Prisma.raw(taskMachineExistsSql('t.assignee_id'))}
  -- §13.6 SU9, and the same answer the Coordinator's pass gives: an edge names an ATTEMPT, and a
  -- replaced attempt's work is held by its successor. Read as a plain DONE check this is a
  -- prerequisite nothing can ever complete, and everything downstream of it waits for good.
  AND ${Prisma.raw(dependenciesSatisfiedSql('t'))}
  -- ...and a retired task is not a candidate at all: enumerating one every minute only to have
  -- execute() refuse it is a sweep arguing with itself.
  AND ${Prisma.raw(taskNotObsoleteSql('t'))}
  AND NOT EXISTS (
    SELECT 1 FROM session s
    WHERE s.task_id = t.id
      AND ${sessionHeldSql('s')}
  )`;

/**
 * Narrow a task scope by project: a project id is that project's tasks, `'none'` is the tasks
 * filed under no project. One spelling for every read that takes the parameter, so the page, its
 * tallies, the pinned strip and the label table cannot disagree about which tasks they describe.
 */
function applyProjectScope(scope: Prisma.TaskWhereInput, projectId: string | undefined): void {
  if (projectId === undefined || projectId === '') return;
  if (projectId === 'none') {
    scope.projectId = null;
    return;
  }
  if (!UUID_RE.test(projectId)) throw new BadRequestException('invalid project id');
  scope.projectId = projectId;
}

/**
 * SQL mirror of the `{ ownerId, listId?, projectId?, assigneeId? }` scope the Prisma queries are
 * built from. Derived from that same object rather than re-read from the query string, so the two
 * spellings of the scope cannot drift.
 */
function taskScopeSql(scope: Prisma.TaskWhereInput): Prisma.Sql {
  const clauses: Prisma.Sql[] = [Prisma.sql`t.owner_id = ${scope.ownerId as string}::uuid`];
  if (scope.listId === null) clauses.push(Prisma.sql`t.list_id IS NULL`);
  else if (typeof scope.listId === 'string') {
    clauses.push(Prisma.sql`t.list_id = ${scope.listId}::uuid`);
  }
  if (scope.projectId === null) clauses.push(Prisma.sql`t.project_id IS NULL`);
  else if (typeof scope.projectId === 'string') {
    clauses.push(Prisma.sql`t.project_id = ${scope.projectId}::uuid`);
  }
  if (typeof scope.assigneeId === 'string') {
    clauses.push(Prisma.sql`t.assignee_id = ${scope.assigneeId}::uuid`);
  }
  if (typeof scope.creatorSessionId === 'string') {
    clauses.push(Prisma.sql`t.creator_session_id = ${scope.creatorSessionId}::uuid`);
  }
  // Mirror of the `labels.hasEvery` filter listPage puts on every other tab. The Ready tab is the
  // one scope that reaches the database as SQL rather than as a Prisma where, so a filter added
  // to the object form and not here is not a type error anywhere — it just silently stops
  // applying on one tab.
  const labels = scope.labels;
  if (labels && typeof labels === 'object' && 'hasEvery' in labels) {
    const wanted = labels.hasEvery as string[];
    if (wanted.length) clauses.push(Prisma.sql`t.labels @> ARRAY[${Prisma.join(wanted)}]::text[]`);
  }
  // Mirror of listPage's `priority.gte` scope, for the same reason as the labels above.
  const priority = scope.priority;
  if (priority && typeof priority === 'object' && 'gte' in priority && typeof priority.gte === 'number') {
    clauses.push(Prisma.sql`t.priority >= ${priority.gte}::int`);
  }
  return Prisma.join(clauses, ' AND ');
}

/**
 * The stored form of a caller's label list: trimmed, blanks dropped, duplicates removed, first
 * occurrence's position kept.
 *
 * Case is deliberately preserved rather than folded. These record facts that arrive already
 * spelled — a snapshot id, a shard, an upstream commit — and folding `CC-MAIN-2017-34` to
 * lowercase would make the stored label differ from the thing it names for no gain, since a
 * writer consistent enough to be worth grouping by is consistent about case too.
 */
export function normalizeTaskLabels(labels: readonly string[]): string[] {
  return [...new Set(labels.map((label) => label.trim()).filter(Boolean))];
}

/**
 * The labels a request asked to filter on. Accepts both `?labels=a,b` and a repeated
 * `?labels=a&labels=b`, the latter being how a label containing a comma has to be sent.
 */
export function parseLabelsQuery(raw: string | string[] | undefined): string[] {
  if (raw === undefined) return [];
  return normalizeTaskLabels(Array.isArray(raw) ? raw : raw.split(','));
}

// How often the auto-run reconciler re-checks for ready-but-unstarted tasks (see
// reconcileReadyTasks). This is only a backstop — the instant path is triggerDependents,
// fired the moment a prerequisite reaches DONE — so a coarse cadence is enough.
const RECONCILE_INTERVAL_MS = 60_000;
/** How many runs held for their lost runner one reconcile pass replaces at most (replaceLostRuns); the rest wait a pass. */
const LOST_RUN_REPLACEMENTS_PER_PASS = 50;

// Brake on the reconciler's re-dispatch. A task it auto-runs can land straight back in
// the candidate set: when a run dies before its workspace ever moved the task to IN_PROGRESS,
// reclaimStalledTask leaves the task OPEN (it only rewrites IN_PROGRESS), and the sweep re-arms
// its dispatch moment and dispatches it again (rearmEndedAutoRuns). Nothing else stops that, so
// a failure the retry cannot clear — a provider usage limit, a missing input file — becomes a
// once-a-minute respawn loop that burns a session per attempt for as long as the failure lasts
// (days, for a usage limit). Hold the task off for progressively longer after each failed run, then
// stop auto-running it: past MAX_AUTO_RUN_FAILURES only an explicit trigger ("开始执行",
// an @-mention, a prerequisite reaching DONE) starts it again. Indexed by failure count,
// so entry [0] is the wait after the first failed run.
// Flat brake for runs killed by a provider usage limit that the quota gate could not put a
// resume time on. Those failures are excluded from the budget above on purpose (see
// autoRunHoldOff) — one quota outage must not permanently retire a fleet — and
// planUsageBlockedUntil deliberately declines to block without a reported `resetsAt`, leaving
// "the caller's normal failure backoff" to handle it. Between those two decisions nothing
// actually did: a blind gate plus an exempt failure is the once-a-minute respawn loop the
// backoff exists to stop. This is that missing brake, and it is flat rather than escalating
// because a quota is not evidence the task is broken — it recovers on its own schedule, and
// the only job here is to stop burning a session a minute while waiting for it.
// How many due tasks one scheduled sweep will look at (see dispatchDueScheduledTasks). A bound on
// the pass, not a quota on the schedule: what it does not take this minute it takes the next, in
// the same order, because the tasks it left keep their `run_at` and stay due. It exists so that
// somebody scheduling ten thousand tasks for one instant produces a series of ordinary sweeps
// rather than one that holds the timer for minutes and starves the two sweeps behind it.
export const SCHEDULED_DISPATCH_MAX_PER_SWEEP = 200;

// How many independent project tasks one ready sweep will release (see the second scan in
// reconcileReadyTasks). The dependency scan beside it states no bound and converges on
// `takeBudget`, which counts per runner and per list; this scan is bounded per PROJECT instead, so
// enough coordinated projects would still hand one sweep an unbounded list. Same bargain as the
// scheduled sweep above: what it does not take this minute it takes the next, in the same order,
// because the tasks it left keep their OPEN row and stay candidates.
const INDEPENDENT_DISPATCH_MAX_PER_SWEEP = 200;

/**
 * WHICH MOMENT an automatic trigger is acting on, carried into the dispatch so the dispatch can
 * tell whether that moment is still the current one.
 *
 * Every automatic path is a scan followed by a re-read: the sweep (or triggerDependents) selects
 * candidates, then `execute` loads each one again to dispatch it. A user editing the schedule in
 * that window is not an exotic race — it is somebody looking at the task and changing their mind,
 * which is most likely precisely when the task is about to run. Without this the automatic call is
 * indistinguishable from a person pressing Run, and `execute` treats a future `runAt` as something
 * a person may override: it would start the task early AND consume the schedule they had just set.
 *
 * This USED to carry the `runAt` the scan saw and compare instants. That answered "did the schedule
 * move", which is not the same question and is one a revertible value cannot answer: `run_at` going
 * 09:00 -> 10:00 -> 09:00 compares EQUAL to a pass that scanned the first 09:00, so a redelivered
 * old pass was allowed to start work for an appointment that had already been replaced twice — and
 * the current pass, whose own request derives a different name, was then refused because the task
 * was running. §7.7 D5-b4. It also said nothing at all about the dependency door, whose moment is
 * not a value on the row.
 *
 * So what is carried is the MOMENT's name: `task_dispatch_epoch.epoch`, monotone, advanced once per
 * statement that creates a moment at which an automatic door may legitimately start this task's
 * work (a new or consumed appointment, this task reopening, a prerequisite's status moving, the
 * waiting set changing, the retry policy re-arming a task whose run ended while it stayed OPEN).
 * Equal epochs mean the world this pass selected under is the world the dispatch is writing into;
 * different ones mean this delivery is answering a moment that is gone.
 */
export interface AutoDispatch {
  /** `task_dispatch_epoch.epoch` as the candidate scan read it, and the epoch its token names. */
  observedEpoch: bigint;
  /** The runner whose slot this pass reserved. A placement change leaves the task for the next pass. */
  budgetRunnerId?: string;
  /**
   * This start continues one a person made: the replacement of a run they started that its account refused
   * (docs/routing-account-health-design.md §7.3). A project not started yet does not hold it back, as it did not
   * hold back the person's start; a paused one still does.
   */
  continuesManualStart?: boolean;
}

/**
 * Whether an automatic trigger may still act, given what the dispatch's own read found.
 *
 * One comparison, because there is one question. What the previous spelling checked as a second
 * clause — "an automatic trigger never starts a task before its time" — is decided by the candidate
 * scans, and decided better there: all three evaluate `run_at <= now()` on the DATABASE's clock,
 * inside the statement that selects the row, and the epoch then proves the row has not moved since.
 * Re-deciding it here would have meant comparing a database instant against `Date.now()` in this
 * process, which is the clock dependency the receipt's lease was deliberately built without.
 */
export function autoDispatchStillValid(current: bigint, observed: bigint): boolean {
  return current === observed;
}

// Brake on repeat foremen for the same stall.
//
// Suppressing while one is unfinished only stops *concurrent* coordinators. The moment a foreman
// reaches DONE the suppression lifts, and a stall it could not fix is by definition still there —
// so the sweep files another one stall-window later, forever. At the 5-minute floor that is 12
// sessions an hour, indefinitely: nine times the rate of the runaway that motivated this whole
// area, arrived at by way of a comment promising not to repeat it.
//
// Indexed by how many foremen have already run without any real work happening in between, so a
// list that stalls, gets fixed, works, and stalls again months later starts from the first step.
// Past MAX_CONSECUTIVE_FOREMEN the list is left alone until something actually runs in it: a
// coordinator that has failed this many times is reporting a problem it cannot solve, and the
// next identical run is not what surfaces it.

/**
 * How many of each project's tasks are being worked right now: its tasks that are still OUTSTANDING
 * (not DONE, not CANCELLED) and that one of their work sessions CARRIES (`sessionCarriesTaskSql`,
 * sessions/task-work-carrier.ts) — a turn queued or running, or a session parked at AWAITING_INPUT
 * with something that will wake it: a running background job, a watch it waits on, a scheduled
 * wake-up, an armed retry, running sub-agents or an engine turn of its own. A project's
 * `max_concurrent_tasks` less this is the room it has — "At most N tasks at a time" — and every
 * automatic door spends it (`projectBudgetSpent`, `spendProjectBudget`).
 *
 * Carried, not TASK_OCCUPYING. A session parked with nothing to wake it — waiting for a person, or
 * stopped by one (INTERRUPTED) — is not work in flight, and counting it let it hold a slot for as
 * long as it stayed open: on 2026-10-26 a session waiting for its fix held the last of three slots,
 * and the fix sat ready and unstarted for 13 hours. Such a session gives its slot back. A message
 * from its owner still reaches it, outside this budget as the owner's own Run is, and once that
 * message has it working it counts again, so the doors start nothing more while the project is at
 * or past its cap. A wait on another task through `task_await` leaves an ACTIVE RESUME_SESSION
 * watch, which carries: that wait still holds its slot. TASK_OCCUPYING goes on answering its own
 * questions — is THIS task already being run (the candidate scans, the claim index), has its run
 * stalled (reclaimStalledTask) — and a parked session still occupies its own task for each of them.
 *
 * Outstanding, because a task's run does not end when the task does: `statusAfterTurnCompleted`
 * parks the session that just derived DONE at AWAITING_INPUT, which is live and resumable, and a
 * count that included it would have a project's finished work fill the budget it was released into.
 *
 * A CTE body, named `occupied` by its caller and MATERIALIZED there, so "once per statement" is the
 * statement's shape rather than the planner's choice: entered through the few sessions that occupy
 * anything and grouped by project it is one pass of ~6ms, where the same count as a correlated
 * subquery per candidate was 294ms a count on the 109,878-task project (2026-09-29). The carried
 * predicate keeps that entry. Measured 2026-11-01 on a corpus of that shape (112k tasks, 28k heap
 * pages, jit off as production runs it): the live sessions come through
 * `session_task_execution_claim_idx`, the watch and wake-up checks run once as hashed subplans, and
 * the outstanding tasks are probed through `task_pkey` — 0.7ms with 700 live task sessions, where
 * the status list took 2ms. What grows is the planner's ESTIMATE, not the run: it prices those two
 * checks per live task session (about 14 units each), so a server left at jit = on with ~10k parked
 * runs would JIT-compile the ready sweep's scan.
 */
const PROJECT_OCCUPIED_SQL = projectOccupiedSql();

/**
 * PROJECT_OCCUPIED_SQL, with `settling` counted as the DONE it is about to be: a completion asked
 * about ahead of time gives back the slot its own run holds now (`dependentRelease`).
 */
function projectOccupiedSql(settling?: string): Prisma.Sql {
  return Prisma.sql`
  SELECT o.project_id, count(*)::int AS "tasks"
    FROM task o
   WHERE o.status NOT IN ('DONE'::task_status, 'CANCELLED'::task_status)${settling ? Prisma.sql`
     AND o.id <> ${settling}::uuid` : Prisma.empty}
     AND EXISTS (
       SELECT 1 FROM session s
        WHERE s.task_id = o.id
          AND ${Prisma.raw(sessionCarriesTaskSql('s'))}
     )
   GROUP BY o.project_id`;
}

/** What one completion releases among its dependents (`TasksService.dependentRelease`). */
export interface DependentRelease {
  /** Given a slot, in the order the pass offered them, with the moment (0137) each was read at. */
  start: Array<{ id: string; epoch: bigint; budgetRunnerId?: string }>;
  /** Opted into running by themselves, but with no slot free for them yet: the sweep's to start. */
  waitingForSlot: string[];
  /** They do not start by themselves (`autoRunWhenReady = false`): somebody's decision. */
  undecided: string[];
}

/** What the sweep is allowed to materialise, per runner and per capped list. */
export interface MaterialisationBudget {
  runner: Map<string, number>;
  list: Map<string, number>;
}

/**
 * Take one unit of budget for a task, or refuse.
 *
 * Both caps must allow it and both are then spent, so a task in a capped list also consumes its
 * runner's allowance — it is one session either way. An id absent from a map has no cap and is
 * unbounded, which is what a runner with no `max_concurrent` and a list with no cap both mean.
 *
 * Extracted rather than inlined because this is the whole of the decision: everything else in the
 * dispatch loop is a filter, and this is the only part that has to stay consistent with what the
 * claim will actually accept.
 */
export function takeBudget(
  budget: MaterialisationBudget,
  runnerId: string,
  listId: string | null,
): boolean {
  const runnerLeft = budget.runner.get(runnerId);
  const listLeft = listId ? budget.list.get(listId) : undefined;
  if (runnerLeft !== undefined && runnerLeft <= 0) return false;
  if (listLeft !== undefined && listLeft <= 0) return false;
  if (runnerLeft !== undefined) budget.runner.set(runnerId, runnerLeft - 1);
  if (listLeft !== undefined && listId) budget.list.set(listId, listLeft - 1);
  return true;
}

/**
 * The LIST dimension alone, read without spending anything.
 *
 * `takeBudget` refuses for either dimension and answers as one refusal, which is what the dispatch
 * loop needs and not what a per-list report needs: "the machine is busy" and "this campaign is at
 * its own ceiling" are different sentences, and only the second one is about the list. Read through
 * the same map the same way rather than re-derived at the call site — a call site spelling
 * `left <= 0` itself would be a second copy of this rule, and the two would drift.
 */
export function listBudgetSpent(budget: MaterialisationBudget, listId: string | null): boolean {
  if (!listId) return false;
  const left = budget.list.get(listId);
  return left !== undefined && left <= 0;
}

/**
 * Spend the LIST's ceiling alone, and refuse only on it.
 *
 * This is the one door that cannot spend the runner's dimension, and the reason is what happens to
 * a task it refuses: `dispatchIndependentSiblingsOf` releases tasks that depend on NOTHING, and the
 * periodic sweep cannot see those at all (`AUTO_RUN_READY_SQL` resolves READY database-side — "the
 * task HAS prerequisites and none of them is unfinished"), which is precisely why this pass exists.
 * So a refusal here is not the sweep's 60-second delay; it is "the next completion in this Project",
 * which for a campaign that has gone quiet may never come.
 *
 * The two dimensions are not symmetric in what they cost, either. A run held back by the runner's
 * cap queues nowhere — the claim would have held it anyway, and that queue is where a busy machine
 * says no. A run materialised past the LIST's ceiling is copied into `materialisationBudget`, takes
 * that list's `free` negative, and stops that list's own auto-run entirely (2026-09-21: six copies,
 * ten hours, nothing automatic able to start in that list). That is the failure this guard is for,
 * and it is the only one of the two that has no benign reading.
 *
 * The sweep and the dependency edge spend both dimensions because both have a backstop that re-offers
 * their work within a minute; this pass has none, so it spends only the dimension whose exhaustion
 * would break the list.
 */
export function takeListBudget(budget: MaterialisationBudget, listId: string | null): boolean {
  const listLeft = listId ? budget.list.get(listId) : undefined;
  if (listLeft !== undefined && listLeft <= 0) return false;
  if (listLeft !== undefined && listId) budget.list.set(listId, listLeft - 1);
  return true;
}

/**
 * Whether a PROJECT has no slot left for another task: its `max_concurrent_tasks` less what it has
 * occupied (PROJECT_OCCUPIED_SQL), as `projectBudget` read it for the pass, less what the pass has
 * spent since (`spendProjectBudget`). A task in no project, or in one the read did not return, has
 * no project cap.
 *
 * Asked before the runner and the list are spent, so a refusal here spends nothing; and the slot is
 * spent only once they have agreed, so a task the runner or the list holds back does not use the
 * project's room either. What it refuses stays OPEN and READY in the table that is already the
 * durable queue, and the sweep offers it again once a slot frees. The owner's own Run does not come
 * through here.
 */
export function projectBudgetSpent(budget: Map<string, number>, projectId: string | null): boolean {
  const left = projectId ? budget.get(projectId) : undefined;
  return left !== undefined && left <= 0;
}

/** One of the project's slots, taken by a task this pass is starting. */
export function spendProjectBudget(budget: Map<string, number>, projectId: string | null): void {
  const left = projectId ? budget.get(projectId) : undefined;
  if (left !== undefined && projectId) budget.set(projectId, left - 1);
}

/**
 * Give back the slots `takeBudget` and `spendProjectBudget` spent on a candidate that started nothing and will
 * start nothing on the next pass either: a task whose model has no Auto (task-run-auto.ts) stands down on every
 * pass until it is re-pinned, and a slot it kept would go unused beside the candidates after it, pass after pass.
 */
export function returnBudget(
  budget: MaterialisationBudget,
  projectRoom: Map<string, number>,
  candidate: { runnerId: string; listId: string | null; projectId: string | null },
): void {
  const runnerLeft = budget.runner.get(candidate.runnerId);
  if (runnerLeft !== undefined) budget.runner.set(candidate.runnerId, runnerLeft + 1);
  const listLeft = candidate.listId ? budget.list.get(candidate.listId) : undefined;
  if (listLeft !== undefined && candidate.listId) budget.list.set(candidate.listId, listLeft + 1);
  const projectLeft = candidate.projectId ? projectRoom.get(candidate.projectId) : undefined;
  if (projectLeft !== undefined && candidate.projectId) projectRoom.set(candidate.projectId, projectLeft + 1);
}

/**
 * A pass's candidates in the order it offers them slots: within each list, higher `priority`
 * first, and everything else exactly where the pass read it.
 *
 * Each list keeps the positions its candidates already held, and its tasks are dealt out over those
 * positions — nothing moves between lists. That is what keeps a priority inside the list it is set
 * in: `takeBudget` spends a RUNNER's slots in pass order, so a list that jumped the queue would take
 * runner slots from lists nobody reprioritised. Here the lists reach the runner in the order they
 * always did, and only WHICH of a list's tasks takes the list's turn changes. A task in no list has
 * no queue to be ahead in, and stays where it is.
 *
 * The sort is stable, as `Array.prototype.sort` is required to be, so equal priorities keep the
 * pass's own order. While every task carries the default this is therefore the identity: each pass
 * hands out its slots exactly as it did before the column existed.
 */
export function orderWithinLists<T extends { listId: string | null; priority: number }>(
  candidates: readonly T[],
): T[] {
  const queues = new Map<string, T[]>();
  for (const candidate of candidates) {
    if (candidate.listId === null) continue;
    const queue = queues.get(candidate.listId);
    if (queue) queue.push(candidate);
    else queues.set(candidate.listId, [candidate]);
  }
  for (const queue of queues.values()) queue.sort((a, b) => b.priority - a.priority);
  const dealt = new Map<string, number>();
  return candidates.map((candidate) => {
    if (candidate.listId === null) return candidate;
    const turn = dealt.get(candidate.listId) ?? 0;
    dealt.set(candidate.listId, turn + 1);
    return queues.get(candidate.listId)![turn];
  });
}

export const FOREMAN_RETRY_BACKOFF_MS = [30 * 60_000, 2 * 60 * 60_000, 8 * 60 * 60_000];
export const MAX_CONSECUTIVE_FOREMEN = FOREMAN_RETRY_BACKOFF_MS.length + 1;

/** The transaction lock a foreman is filed under, one per list (`dispatchStalledListForemen`). */
function foremanLock(listId: string): string {
  return `task-list-foreman:${listId}`;
}

// PostgreSQL accepts at most 32,767 bind parameters. Dependency lookups are also used
// by the legacy unpaged endpoint, so keep every generated IN (...) comfortably below
// that ceiling even when an owner has tens of thousands of tasks.
const TASK_ID_QUERY_CHUNK = 5_000;
export const DEFAULT_TASK_PAGE_SIZE = 100;
export const MAX_TASK_PAGE_SIZE = 200;
/** Keep a task.changed payload comfortably below PostgreSQL NOTIFY's 7k envelope after metadata.
 * Wider changes fail closed to a full resync instead of truncating the affected row set. */
export const TASK_CHANGED_MAX_ROWS = 100;
const DEFAULT_DEPENDENCY_GRAPH_MAX_DEPTH = 8;
const MAX_DEPENDENCY_GRAPH_MAX_DEPTH = 32;
const DEFAULT_DEPENDENCY_GRAPH_MAX_NODES = 100;
const MAX_DEPENDENCY_GRAPH_MAX_NODES = 500;
// Dense DAGs can have O(nodes²) edges. Keep both the database read and serialized/MCP
// response bounded as well as the node count; four edges per requested node is enough for
// normal workflow graphs, while `truncated` makes unusually dense snapshots explicit.
const DEPENDENCY_GRAPH_EDGES_PER_NODE = 4;
const MAX_DEPENDENCY_GRAPH_EDGES = 2_000;
const DEFAULT_DEPENDENCY_GRAPH_EXPANSION_BATCH_SIZE = 25;
const MAX_DEPENDENCY_GRAPH_EXPANSION_BATCH_SIZE = 100;
// A paged client can safely grow beyond one GET snapshot while remaining bounded. The
// real P250 -> W250 -> CHECK component has 501 nodes, so reusing the 500-node snapshot
// cap here would leave its final node permanently unreachable.
const MAX_DEPENDENCY_GRAPH_EXPANDED_NODES = 1_000;

// Creating/resuming every session at once can exhaust the API request deadline on large batches.
// This bounds control-plane initialization only; `batchMaxConcurrent` remains the authoritative,
// independent limit for how many of those sessions the runners may execute at the same time.
export const BATCH_EXECUTE_DISPATCH_CONCURRENCY = 12;

export interface ListTasksPageQuery {
  cursor?: string;
  limit?: string | number;
  status?: string;
  listId?: string;
  /**
   * Tasks filed under exactly this project. A scope like `listId`, not a lookup: it is applied
   * alongside the owner filter and never checked against the project table, so an id that does not
   * exist — or exists under another owner — narrows to nothing and answers as an empty list. That
   * is deliberate. Answering 404 here would make this endpoint report whether a project id exists
   * to a caller who is not allowed to read it, which is a question about somebody else's account.
   *
   * `'none'` is the other scope: tasks filed under no project at all — what the Tasks page lists.
   * A project's tasks belong to its own page, where the project decides whether they run; listing
   * them again beside the tasks nobody filed away is how 111k FineWeb shards buried the 700 tasks
   * the page was for.
   */
  projectId?: string;
  assigneeId?: string;
  /** Tasks carrying ALL of these labels. Comma-separated, or repeated. */
  labels?: string | string[];
  q?: string;
  /** `'none'` drops the aggregate block (and `total`) from the response. Omitted = include it. */
  counts?: string;
  /**
   * Tasks created from exactly this session (`creator_session_id`) — where a session's "Tasks
   * created here" row sends "View all". A scope like `projectId`, and like it never checked
   * against the session table: an id that names nothing, or another owner's session, narrows to
   * nothing. The tasks as created, not followed along their supersession chains — that is the
   * row's reading, and this page lists tasks.
   */
  creatorSessionId?: string;
  /**
   * Tasks whose `priority` is at least this — "the tasks somebody raised" is `1`. A scope like
   * `labels`, so the tab badges count the same tasks the page lists: "how far along are the ones I
   * put first" reads off one response. An integer in the column's range; it arrives as text on a
   * query string, and a blank one is refused rather than read as 0.
   */
  minPriority?: string | number;
}

/** The scope-wide tallies: identical for every tab, because none of them reads a filter. */
export interface TaskCounts {
  total: number;
  open: number;
  inProgress: number;
  done: number;
  failed: number;
  cancelled: number;
  running: number;
  queued: number;
  runnable: number;
  /**
   * Only on the `projectId=none` scope: how many of the owner's tasks that scope leaves out, and
   * across how many projects — the one sentence the Tasks page says about the work it no longer
   * lists, and where to find it.
   */
  inProjects?: { tasks: number; projects: number };
}

export interface LabelSummaryQuery {
  listId?: string;
  /** A project id, or `'none'` for tasks filed under no project. See ListTasksPageQuery. */
  projectId?: string;
  assigneeId?: string;
}

/** The scope `GET /tasks/counts` takes: the same one the paged list's tallies are read over. */
export type TaskCountsQuery = LabelSummaryQuery &
  Pick<ListTasksPageQuery, 'labels' | 'creatorSessionId'>;

/** How many labels one summary reports. See labelSummary for why it is capped at all. */
export const TASK_LABEL_SUMMARY_MAX = 500;

/**
 * How many rows the active strip shows before it starts counting instead. Sized for reading, not
 * for completeness: past a screenful the strip has stopped being a glance and the Failed tab is
 * the better answer.
 */
export const ACTIVE_TASK_STRIP_MAX = 50;

export interface DependencyGraphQuery {
  direction?: string;
  maxDepth?: string | number;
  maxNodes?: string | number;
  /** Opt-in display sampling that keeps one-edge continuations with admitted nodes. */
  pairUnary?: string | boolean;
}

export type DependencyGraphDirection = 'upstream' | 'both';
export type DependencyGraphBranchDirection = 'prerequisites' | 'dependents';

export interface ExpandDependencyGraphQuery {
  anchorTaskId: string;
  direction: DependencyGraphBranchDirection | string;
  knownTaskIds: string[];
  loadedNeighborTaskIds: string[];
  limit?: string | number;
  cursor: string;
}

export interface DependencyGraphNode {
  id: string;
  title: string;
  status: TaskStatus;
  autoRunWhenReady: boolean;
  depth: number;
  prerequisiteCount?: number;
  dependentCount?: number;
}

export interface DependencyGraphCollapsedGroup {
  anchorTaskId: string;
  direction: DependencyGraphBranchDirection;
  /** Direct anchor-side relationships whose edge is not present in this snapshot. */
  hiddenCount: number;
  /** Null only when the bounded client snapshot has reached its absolute node cap. */
  cursor: string | null;
}

interface DependencyGraphBranchCursor {
  version: 1;
  ownerScope: string;
  focusTaskId: string;
  anchorTaskId: string;
  direction: DependencyGraphBranchDirection;
}

interface DependencyGraphTraversalRow {
  taskId: string;
  dependsOnTaskId: string;
  task: { id: string; title: string; status: unknown; autoRunWhenReady: boolean };
  dependsOnTask: { id: string; title: string; status: unknown; autoRunWhenReady: boolean };
}

interface DependencyGraphConnectionCounts {
  prerequisiteCount: number;
  dependentCount: number;
}

interface TaskPageCursor {
  createdAt: string;
  id: string;
}

/** Exported so a second paged task read cannot invent a second cursor format: a cursor is part of
 *  the wire contract, and two encodings of "where the last page stopped" would be one client
 *  upgrade away from being handed to the wrong decoder. */
export function encodeTaskPageCursor(task: { createdAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ createdAt: task.createdAt.toISOString(), id: task.id } satisfies TaskPageCursor),
  ).toString('base64url');
}

export function decodeTaskPageCursor(cursor: string): { createdAt: Date; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as TaskPageCursor;
    const createdAt = new Date(parsed.createdAt);
    if (!UUID_RE.test(parsed.id) || Number.isNaN(createdAt.getTime())) throw new Error('invalid');
    return { createdAt, id: parsed.id };
  } catch {
    throw new BadRequestException('invalid task cursor');
  }
}

function dependencyGraphOwnerScope(ownerId: string): string {
  return createHash('sha256').update(`dependency-graph-owner:${ownerId}`).digest('base64url');
}

function encodeDependencyGraphBranchCursor(
  ownerId: string,
  focusTaskId: string,
  anchorTaskId: string,
  direction: DependencyGraphBranchDirection,
): string {
  const cursor: DependencyGraphBranchCursor = {
    version: 1,
    ownerScope: dependencyGraphOwnerScope(ownerId),
    focusTaskId,
    anchorTaskId,
    direction,
  };
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeDependencyGraphBranchCursor(cursor: string): DependencyGraphBranchCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Partial<DependencyGraphBranchCursor>;
    if (
      parsed.version !== 1 ||
      typeof parsed.ownerScope !== 'string' ||
      !UUID_RE.test(parsed.focusTaskId ?? '') ||
      !UUID_RE.test(parsed.anchorTaskId ?? '') ||
      (parsed.direction !== 'prerequisites' && parsed.direction !== 'dependents')
    ) {
      throw new Error('invalid');
    }
    return parsed as DependencyGraphBranchCursor;
  } catch {
    throw new BadRequestException('invalid dependency graph expansion cursor');
  }
}

function dependencyGraphLimit(
  value: string | number | undefined,
  fallback: number,
  name: 'maxDepth' | 'maxNodes',
  maximum: number,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new BadRequestException(`${name} must be an integer from 1 to ${maximum}`);
  }
  return parsed;
}

function dependencyGraphExpansionLimit(value: string | number | undefined): number {
  if (value === undefined) return DEFAULT_DEPENDENCY_GRAPH_EXPANSION_BATCH_SIZE;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DEPENDENCY_GRAPH_EXPANSION_BATCH_SIZE) {
    throw new BadRequestException(
      `limit must be an integer from 1 to ${MAX_DEPENDENCY_GRAPH_EXPANSION_BATCH_SIZE}`,
    );
  }
  return parsed;
}

function dependencyGraphBoolean(value: string | boolean | undefined, name: string): boolean {
  if (value === undefined || value === false || value === 'false') return false;
  if (value === true || value === 'true') return true;
  throw new BadRequestException(`${name} must be true or false`);
}

@Injectable()
export class TasksService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TasksService.name);
  private reconcileTimer?: ReturnType<typeof setInterval>;
  private readonly listPageSingleFlight = new SingleFlight();
  private readonly listPageOwnerTails = new Map<string, Promise<void>>();
  private readonly taskCountsSingleFlight = new SingleFlight();
  private readonly detailSingleFlight = new SingleFlight();

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    // @Global RealtimeModule, so no import needed here (nor in RunnerApiModule, which also
    // instantiates this service). Used to push task changes to the owner's control-plane stream.
    private readonly realtime: RealtimeService,
    /**
     * Unit L4: the only code that reads or writes a recorded cross-project answer. Injected rather
     * than reimplemented here, so the write path and the user's decide/list endpoints cannot end up
     * with two ideas of what an approval is.
     *
     * Optional in the signature and not in the wiring: Nest resolves it from `ProjectHandoffModule`,
     * which both modules that construct this service import. The fallback is for the ~40 places that
     * build this service directly — unit specs and the e2e harness — and it is a service over THIS
     * prisma, so a directly-built TasksService behaves exactly as the injected one does rather than
     * carrying a null that only explodes when a crossing is declared.
     */
    handoffs?: ProjectHandoffService,
    completionInputs?: CompletionInputRouter,
    /**
     * The pause projector, for the catch-up sweep that rides this service's reconcile timer (see
     * `onModuleInit`). Resolved from `TaskListsModule`, which provides it once and exports it.
     *
     * Optional and, unlike `handoffs`, deliberately WITHOUT a fallback construction: this service
     * is built directly by dozens of specs and by the e2e harness, and `new`-ing a projector here
     * would hand each of them a private one — a second in-flight claim map sweeping lists the real
     * projector is already sweeping. A directly-built TasksService therefore runs no catch-up at
     * all, which is what those callers mean: their ticks are about dispatch, and a fixture that
     * wants a projection builds one and drives it.
     */
    pauseProjector?: TaskListPauseProjectorService,
    /**
     * A project's exception items (contract §4): this door opens one when a run files its own FAILED,
     * and closes the ones whose task has moved on. Optional in the signature for the same reason as
     * the two above — the specs and harnesses that build this service by hand pass what they test.
     */
    openItems?: ProjectOpenItemService,
    /**
     * The coordinator's spend fuse, read on the third of the facts §6.1 F5 names: a task write that
     * committed a replacement, which is a retry. Optional for the same reason as the three above.
     */
    fuse?: ProjectFuseService,
    /**
     * An account pool's quota for the quota gate (QueueService.accountPoolResumesAt): a pool's slug is
     * in no runner's snapshot. `@Optional()` and last for the places that build this service directly;
     * QueueModule is global, so Nest always has one.
     */
    @Optional() queue?: QueueService,
    /**
     * Hands an idle coordinator the evidence revisions that waited for it while it was paused, on the
     * reconcile timer (`onModuleInit`). `@Optional()` and last for the same reason as `queue`.
     */
    @Optional() evidenceQueue?: CoordinatorEvidenceQueueService,
    /**
     * Which apiserver process runs the reconcile timer's sweeps (`reconcileTick`). `@Optional()` and last
     * for the same reason as `queue`: a service built by hand ticks whenever it is asked to.
     */
    @Optional() leader?: ControlPlaneLeader,
    /**
     * Where attachment bytes are kept (files/files.service.ts), for the task inputs a dispatch copies.
     * `@Optional()` and last for the places that build this service directly; like `handoffs`, they get
     * one over THIS prisma and the same environment, so a copy is made exactly as the injected one makes it.
     */
    @Optional() files?: FilesService,
    @Optional() private readonly evidenceReviews?: EvidenceReviewService,
    @Optional() private readonly confirmationReviews?: OwnerConfirmationReviewService,
    @Optional() private readonly push?: PushService,
    /**
     * The orphan sweep (docs/evidence-always-has-an-addressee-design.md §4), on the reconcile timer.
     * `@Optional()` and last for the places that build this service directly: they run no sweep.
     */
    @Optional() private readonly orphanSweep?: ProjectOrphanSweepService,
    /**
     * Conditions (docs/condition-triggers-design.md): a task's startWhen is written through it, and its fire hook makes
     * the task due (`onModuleInit`). `@Optional()` and last for the places that build this service directly: they get
     * one over THIS prisma, so a startWhen is written exactly as the injected one writes it.
     */
    @Optional() conditions?: ConditionsService,
    @Optional() private readonly coordinatorFacts?: CoordinatorFactQueueService,
    @Optional() private readonly runIdle?: TaskRunIdleService,
    @Optional() private readonly lineBlocked?: ProjectLineBlockedService,
    /** Cancels the landing candidates carrying a task that was reopened, cancelled, deleted or moved. */
    @Optional() private readonly landingCandidates?: LandingCandidateService,
  ) {
    this.conditions = conditions ?? new ConditionsService(prisma);
    // A task's startWhen fired (docs/condition-triggers-design.md §5.2): in the firing's own transaction, the task
    // gets a new dispatch moment, so the scheduled sweep that starts it names a request no earlier pass could have
    // (TASK_RUN_TRIGGER.scheduled). Being due is SCHEDULED_DUE_SQL's to read off the condition; nothing else is written.
    this.conditions.registerFireHook({ onFired: (tx, firing) => this.onStartWhenFired(tx, firing) });
    this.handoffs = handoffs ?? new ProjectHandoffService(prisma);
    this.files = files ?? new FilesService(prisma);
    // The account owner's yes to a MOVE_TASK is applied here (`applyMoveApproval`), so the one
    // instance that answers it has to be able to reach this one.
    this.handoffs.bindMoveApplier(this);
    // And the rows a waiting move lights (`MOVE_REQUEST`) are told when it is filed or answered.
    this.handoffs.bindSignalAnnouncer({
      ownerSignalChanged: (ownerId, sessionIds) => this.realtime?.publishOwnerSignalChanged?.(ownerId, sessionIds),
      sessionsReturnedToOpen: (sessionIds) => {
        for (const sessionId of sessionIds) this.realtime?.publishSessionCreated?.(sessionId);
      },
    });
    // A question filed for the account owner: one push, and the conversation that draws its card
    // redraws its row; an answer redraws it again. After the commit, and never in the way of the
    // write.
    this.handoffs.bindChangeListener(({ id, ownerId, filed }) => {
      if (filed) void this.push?.notifyCrossingRequest(id);
      void this.handoffs.cardSessionOf(ownerId, id)
        .then((sessionId) => { if (sessionId) this.realtime.publishSessionUpdated(sessionId); })
        .catch(() => undefined);
    });
    this.completionInputs = completionInputs;
    this.pauseProjector = pauseProjector;
    this.openItems = openItems;
    this.fuse = fuse;
    this.queue = queue;
    this.evidenceQueue = evidenceQueue;
    this.leader = leader;
  }

  private readonly handoffs: ProjectHandoffService;
  private readonly conditions: ConditionsService;
  private readonly completionInputs?: CompletionInputRouter;
  private readonly pauseProjector?: TaskListPauseProjectorService;
  private readonly openItems?: ProjectOpenItemService;
  private readonly fuse?: ProjectFuseService;
  private readonly queue?: QueueService;
  private readonly evidenceQueue?: CoordinatorEvidenceQueueService;
  private readonly leader?: ControlPlaneLeader;
  private readonly files: FilesService;

  /** Build a complete, fetchable row invalidation. A caller that cannot prove completeness uses
   * {@link publishTaskResync}; RealtimeService deliberately treats scalar legacy ids as coarse. */
  private knownTaskRows(
    taskIds: ReadonlyArray<string | null | undefined>,
  ): ControlTaskChanged | null {
    const ids = [...new Set(taskIds.filter((id): id is string => !!id))];
    if (ids.length === 0) return null;
    if (ids.length > TASK_CHANGED_MAX_ROWS) return { taskIds: [], resync: true };
    return { taskIds: ids, resync: false };
  }

  private publishKnownTaskRows(
    ownerId: string,
    taskIds: ReadonlyArray<string | null | undefined>,
  ): void {
    const change = this.knownTaskRows(taskIds);
    if (change) this.realtime.publishForUser(ownerId, RunEventType.TASK_CHANGED, change);
  }

  /**
   * Deliver the committed task-set fact of every project this write may have closed.
   *
   * AFTER the commit, and after the aggregate recomputation that can settle a parent this write
   * only settled indirectly: the fact's version is a digest of the rows that ACTUALLY committed,
   * so deriving it from inside the transaction would key it on a task set no reader can see. The
   * delivery may also open a judgment session, which is heavy enough to queue a runner — not
   * something a task edit may hold a row lock across.
   *
   * Ids are passed generously; the router's producer de-duplicates them, re-reads each project's
   * complete task set and decides whether anything settled. Nothing here excludes a project it
   * thinks is unfinished, because this write is not the only one that committed.
   *
   * A failed delivery is logged rather than raised. The task write is already committed and is
   * not undone by a wake that could not be recorded, and the same fact is re-derived from the same
   * rows by the next write — redelivery is what the ledger's partial unique index is for.
   */
  private async deliverSettledProjects(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<void> {
    if (!this.completionInputs) return;
    if (!projectIds.some((id) => !!id)) return;
    await this.completionInputs.routeSettledProjects(projectIds).catch((e) =>
      this.logger.warn(`settled-project delivery failed: ${e?.message ?? e}`),
    );
    await this.reprojectProjectStatus(projectIds);
    // After the projection, for the reason the receipt edge gives about its own copy of this line:
    // the fact is about a project that has SETTLED, so it is asked of the row the projection has
    // just written. On this path it is the settlement itself that can leave work behind — the task
    // write that made the last criterion satisfied is not a landing, and the line stays where it is.
    await this.completionInputs.routeSettledUnmerged(projectIds).catch((e) =>
      this.logger.warn(`settled-unmerged delivery failed: ${e?.message ?? e}`),
    );
  }

  /**
   * Re-project `project.status` from the criteria and the owner's confirmation, on the same
   * post-commit edge.
   *
   * This is a READ of rows that have already committed, followed by storing what they project —
   * `project-done-derived.ts` says at length why that is not the acceptance gate 0229 removed. It
   * is here rather than beside the owner's confirmation alone because the projection has to be
   * able to take DONE AWAY: reopening a task or filing a new one against a criterion moves the
   * work side of the answer, and a projection only recomputed when somebody confirms would leave
   * the column asserting a goal its own inputs no longer support.
   *
   * Behind the same `completionInputs` check as its siblings, for the reason
   * `deliverProjectFactsOfTask` gives: the ~40 fixtures that build this service directly wire no
   * router, and a read they never asked for would be a query their doubles have to answer.
   *
   * Every project is passed, not only the ones that look finished. Which projects this write
   * settled or unsettled is not something the write knows, and the derivation re-reads each one
   * from committed rows anyway — the same generosity, and for the same reason, as the deliveries
   * above. Logged rather than raised: the task write is committed, and the next one re-derives
   * the same answer from the same rows.
   */
  private async reprojectProjectStatus(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<void> {
    for (const projectId of new Set(projectIds.filter((id): id is string => !!id))) {
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { ownerId: true },
      }).catch(() => null);
      if (!project) continue;
      await refreshProjectDone(this.prisma, project.ownerId, projectId, {
        sessions: this.sessions,
        push: this.push,
      }).catch((e) =>
        this.logger.warn(`derived project status not reconciled: ${e?.message ?? e}`),
      );
    }
  }

  /**
   * Both project-scoped facts, for a door that knows which TASK settled rather than which project.
   *
   * The lookup is behind the router check rather than in front of it: the ~40 fixtures that build
   * this service directly wire no router, and a read they never asked for would be a query their
   * doubles have to answer for a delivery that is not going to happen. One lookup serves both
   * deliveries, because both are derived from the same committed project.
   */
  private async deliverProjectFactsOfTask(taskId: string): Promise<boolean> {
    if (!this.completionInputs) return false;
    const settled = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { projectId: true },
    });
    await this.deliverSettledProjects([settled?.projectId]);
    await this.deliverReadyCriteria([settled?.projectId]);
    return this.deliverUnlandedCriteria([settled?.projectId]);
  }

  /**
   * Deliver the dependents a completion released and did not start, because they do not start by
   * themselves (`autoRunWhenReady = false`).
   *
   * The completion edge's half of `DEPENDENT_READY`; a landing receipt is the other, and reaches
   * the same router door from `MergeReceiptService`. Both are handed the ids `dispatchDependentsOf`
   * found READY and left alone, and the producer re-reads them: which of the two edges releases a
   * dependent is the dependency rule's business (§2.5 J9), not this door's.
   *
   * Logged rather than raised, for the same reason as its siblings.
   */
  private async deliverReadyDependents(taskIds: readonly string[]): Promise<void> {
    if (!this.completionInputs) return;
    if (taskIds.length === 0) return;
    await this.completionInputs.routeReadyDependents(taskIds).catch((e) =>
      this.logger.warn(`ready-dependent delivery failed: ${e?.message ?? e}`),
    );
  }

  /**
   * Deliver the exception facts a committed task write leaves behind.
   *
   * The other half of the completion edge. `deliverSettledProjects` above answers "is there
   * anything left running under this goal"; this one answers the question a coordinator is woken
   * for far more often — a task that FAILED, or an attempt that ended with its task still open.
   *
   * Ids are passed generously and nothing is decided here: the router's producer re-reads the
   * committed task and the attempt that ended on it, and a task that settled, that is filed under
   * no project, or whose run has not ended justifies no fact at all. Restating that predicate at
   * this door would be a second opinion about what "unsettled" means.
   *
   * Logged rather than raised, for the same reason as the settled delivery: the write is already
   * committed, and the same fact is re-derived from the same rows by the next delivery.
   */
  private async deliverTaskExceptions(
    taskIds: ReadonlyArray<string | null | undefined>,
  ): Promise<void> {
    if (!this.completionInputs) return;
    if (!taskIds.some((id) => !!id)) return;
    await this.completionInputs.routeTaskExceptions(taskIds).catch((e) =>
      this.logger.warn(`task-exception delivery failed: ${e?.message ?? e}`),
    );
  }

  /**
   * Deliver the acceptance criteria a committed task write may have finished the work for.
   *
   * The third fact of the completion edge, and the only one cut per CRITERION rather than per task
   * or per project. Project ids, and the same generosity as the settled delivery above: which
   * criteria this write finished off is not something the write knows, and the producer answering
   * it from the criterion's whole serving set is the point — a criterion nobody has filed any work
   * against is not ready, and no door here gets to guess that from the shape of its own write.
   *
   * Logged rather than raised, for the same reason as its two siblings: the write is already
   * committed, and the same fact is re-derived from the same rows by the next delivery.
   */
  private async deliverReadyCriteria(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<void> {
    if (!this.completionInputs) return;
    if (!projectIds.some((id) => !!id)) return;
    await this.completionInputs.routeReadyCriteria(projectIds).catch((e) =>
      this.logger.warn(`ready-criterion delivery failed: ${e?.message ?? e}`),
    );
  }

  /**
   * Deliver the acceptance criteria whose finished work is on nobody's default branch.
   *
   * The fourth fact of the completion edge, cut per CRITERION like the readiness one above and
   * asking the question that one cannot: a criterion can read finished while the code implementing
   * it exists only in a task session's own worktree. Project ids and the same generosity, for the
   * same reason — whether anything landed is decided by merge receipts this write did not make and
   * cannot see, so what this write finished off is not something it gets to guess.
   *
   * Logged rather than raised, for the same reason as its three siblings: the write is already
   * committed, and the same fact is re-derived from the same rows by the next delivery.
   */
  private async deliverUnlandedCriteria(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<boolean> {
    if (!this.completionInputs) return false;
    if (!projectIds.some((id) => !!id)) return false;
    const delivered = await this.completionInputs.routeUnlandedCriteria(projectIds).catch((e) => {
      this.logger.warn(`unlanded-criterion delivery failed: ${e?.message ?? e}`);
      return [];
    });
    // A delivery that could not be made says nothing about whether this completion is one somebody
    // has to look at, and reading a logged failure as "stopped" would let a transient conflict
    // hold a project's next task. So only a delivery that ANSWERED with a question stops anything:
    // an owner blocker or a coordinator-first delivery review.
    return delivered.some((delivery) => !!delivery.blockerKind || !!delivery.review);
  }

  /**
   * The same delivery for the runner door, whose committed task write is a FAILURE.
   *
   * `dispatchDependentsAfterCompletion` is the DONE half of that callback's post-commit edge and
   * reports `taskCompleted` only for a derived DONE, so an acceptance code that derived FAILED —
   * or a result that could not be compared at all — reaches none of it. This is the edge those
   * take, and it is deliberately the same router and the same producer rather than a second
   * delivery built beside them.
   */
  async deliverTaskExceptionsAfterCommit(taskId: string): Promise<void> {
    await this.deliverTaskExceptions([taskId]);
  }

  /**
   * The runner door's other failure edge: a start the runner refused at its checkout, which the
   * finalize that ended the run recorded on the task (`task-dispatch-refusal.ts`).
   *
   * Its own door rather than the exception one above, because what it is worth does not depend on
   * the criteria the task serves: nothing else runs this task until the line it starts from
   * changes, so the refusal always goes to the conversation coordinating the project. Logged rather
   * than raised, like its siblings: the finalize is already committed, and the refusal is already
   * on the task whatever this delivery comes to.
   */
  async deliverDispatchRefusalAfterCommit(taskId: string): Promise<void> {
    if (this.completionInputs) {
      await this.completionInputs.routeDispatchRefusals([taskId]).catch((e) =>
        this.logger.warn(`dispatch-refusal delivery failed: ${e?.message ?? e}`),
      );
    }
    await deliverDispatchRefusalToCreator(this.prisma, this.sessions, taskId).catch((e) =>
      this.logger.warn(`dispatch-refusal creator delivery failed: ${e?.message ?? e}`),
    );
  }

  /**
   * A turn of a task's run has ended, committed: if that was the last thing the run had to do and
   * its task is still owed something, the project's coordinator is told
   * (`projects/task-run-stopped.producer.ts`). Logged rather than raised, like its siblings: the
   * turn's completion is already committed, and nothing about it depends on this delivery.
   */
  async deliverRunStoppedAfterCommit(sessionId: string, stop: RunStop): Promise<void> {
    if (!this.completionInputs) return;
    await this.completionInputs.routeStoppedRun(sessionId, stop).catch((e) =>
      this.logger.warn(`stopped-run delivery failed: ${e?.message ?? e}`),
    );
  }

  /** An invalidation whose complete fetchable row set is unknown, deleted, or too wide. */
  private publishTaskResync(ownerId: string): void {
    this.realtime.publishForUser(ownerId, RunEventType.TASK_CHANGED, {
      taskIds: [],
      resync: true,
    });
  }

  /**
   * Publish every list row whose derived dependency fields can change with `dependencyFactIds`.
   *
   * A prerequisite is not just the named task: §13.6 follows its supersession chain, and §13.3
   * judges a verification from the whole sibling epoch around its subject. The query expands
   * changed facts to that verification family and finds direct dependent rows. If any predecessor
   * reaches the family through supersession, its reverse closure can branch without a useful wire
   * bound, so the sentinel asks for a resync instead of walking/materializing the owner's graph.
   * The affected result itself stops one past the wire budget (with no ORDER BY that would force a
   * full sort); overflow or a failed audit read likewise requests a full resync.
   */
  private async publishAffectedTaskRows(
    ownerId: string,
    directlyChangedIds: ReadonlyArray<string | null | undefined>,
    dependencyFactIds: ReadonlyArray<string | null | undefined> = [],
  ): Promise<void> {
    const direct = [...new Set(directlyChangedIds.filter((id): id is string => !!id))];
    if (direct.length > TASK_CHANGED_MAX_ROWS) {
      this.publishTaskResync(ownerId);
      return;
    }
    const facts = [...new Set(dependencyFactIds.filter((id): id is string => !!id))];
    if (facts.length > TASK_CHANGED_MAX_ROWS) {
      this.publishTaskResync(ownerId);
      return;
    }
    if (facts.length === 0) {
      this.publishKnownTaskRows(ownerId, direct);
      return;
    }
    try {
      const affected = await this.prisma.$queryRaw<
        Array<{ id: string | null; requiresResync: boolean }>
      >`
        WITH
        changed(id) AS (
          SELECT unnest(${facts}::uuid[])
        ),
        subjects(id) AS (
          -- Every changed row may itself be a subject; a changed check also names its subject.
          SELECT id FROM changed
          UNION
          SELECT t.verifies_task_id
            FROM task t JOIN changed c ON c.id = t.id
           WHERE t.owner_id = ${ownerId}::uuid AND t.verifies_task_id IS NOT NULL
        ),
        family_probe(id) AS (
          -- Referenced twice below, so cap this CTE itself: PostgreSQL may materialize it. UNION
          -- ALL avoids a dedup sort; the second arm excludes changed, making the ids unique.
          SELECT candidate.id
            FROM (
              SELECT id FROM changed
              UNION ALL
              SELECT t.id
                FROM task t
               WHERE t.owner_id = ${ownerId}::uuid
                 AND t.id NOT IN (SELECT id FROM changed)
                 AND (t.id IN (SELECT id FROM subjects)
                   OR t.verifies_task_id IN (SELECT id FROM subjects))
            ) candidate
           LIMIT ${TASK_CHANGED_MAX_ROWS + 1}
        )
        SELECT NULL::uuid AS id,
               ((SELECT count(*) FROM family_probe) > ${TASK_CHANGED_MAX_ROWS}) OR EXISTS (
                 SELECT 1 FROM task predecessor
                  WHERE predecessor.owner_id = ${ownerId}::uuid
                    AND predecessor.superseded_by_task_id IN (SELECT id FROM family_probe)
               ) AS "requiresResync"
        UNION ALL
        SELECT dep.task_id AS id, false AS "requiresResync"
          FROM task_dependency dep
          JOIN family_probe source ON source.id = dep.depends_on_task_id
          JOIN task dependent ON dependent.id = dep.task_id
         WHERE dependent.owner_id = ${ownerId}::uuid
        LIMIT ${TASK_CHANGED_MAX_ROWS + 2}`;
      const dependentIds = affected
        .map((row) => row.id)
        .filter((id): id is string => !!id);
      const all = [...new Set([...direct, ...dependentIds])];
      if (
        affected.some((row) => row.requiresResync)
        || dependentIds.length > TASK_CHANGED_MAX_ROWS
        || all.length > TASK_CHANGED_MAX_ROWS
      ) {
        this.publishTaskResync(ownerId);
      } else {
        this.publishKnownTaskRows(ownerId, all);
      }
    } catch (error) {
      this.logger.warn(
        `task.changed affected-row expansion failed; requesting resync: `
          + `${error instanceof Error ? error.message : error}`,
      );
      this.publishTaskResync(ownerId);
    }
  }

  onModuleInit(): void {
    // Periodic backstop for auto-run edges triggerDependents can't catch (see
    // reconcileReadyTasks). One apiserver process runs it at a time (`reconcileTick`).
    this.reconcileTimer = setInterval(() => void this.reconcileTick(), RECONCILE_INTERVAL_MS);
    this.reconcileTimer.unref(); // don't keep the process alive just for this timer
  }

  async deliverLooksFinishedOwedTo(sessionId?: string): Promise<void> {
    await this.completionInputs?.deliverLooksFinishedOwedTo?.(sessionId);
  }

  /**
   * One tick of the reconcile timer, on the apiserver process that runs the singleton sweeps
   * (realtime/control-plane-leader.ts) and on no other. Two ticks at once are two dispatch decisions
   * made from one reading — a project's free slots counted by each, a stalled list given a foreman by
   * each — so with several apiservers the others skip it. A service built without a leader is the
   * only one there is, and always ticks. Never rejects.
   */
  reconcileTick(): Promise<void> {
    if (this.leader && !this.leader.leads()) return Promise.resolve();
    return timeLoopTick('task_reconcile', (tick) => this.reconcileSweeps(tick));
  }

  private reconcileSweeps(tick: LoopTick): Promise<void> {
    const failed = (what: string) => (e: unknown) => {
      tick.failed();
      this.logger.error(`${what} sweep failed: ${e instanceof Error ? e.message : e}`);
    };
    // All three sweeps ride this one timer. A second setInterval is how the reconciler once
    // ended up running twice a minute (TasksService was provided by two modules), and the
    // symptom — duplicate dispatch — took a production incident to spot. Sequential, not
    // concurrent, so the foreman sees the dispatch decisions this same tick already made.
    //
    // The runs held for their lost runner whose own retry is spent are replaced first (replaceLostRuns): each
    // replacement takes the held run's place, so the scans after it find its task occupied, as they should. Failing
    // there costs this tick those replacements and nothing else; the next tick finds them again.
    return this.replaceLostRuns(tick)
      .catch(failed('lost-run replacement'))
      .then(() => this.reconcileReadyTasks(tick))
      .catch(failed('reconcile'))
      // The clock trigger rides the same timer, for the reason above and one of its own: a task
      // can be both due and dependency-ready, and running the two sweeps sequentially means the
      // second sees what the first already dispatched. A schedule is therefore honoured within
      // one RECONCILE_INTERVAL_MS of coming due, which is the resolution the field promises —
      // `run_at` is the earliest start, not an alarm.
      .then(() => this.dispatchDueScheduledTasks(tick))
      .catch(failed('scheduled'))
      .then(() => this.dispatchStalledListForemen(tick))
      .catch(failed('foreman'))
      // §13.8: the @-mention delivery ledger. On this timer and not one of its own, for the
      // reason written above — a second `setInterval` is how this service once ran its sweeps
      // twice a minute. The comment write kicks this directly too; the kick is the latency and
      // the timer is the guarantee.
      .then(() => this.deliverMentions(undefined, tick))
      .catch(failed('mention delivery'))
      // The pause projector's catch-up, on this timer and not one of its own — the reason is the
      // one written at the top of this block, and it applies twice over here. A second
      // `setInterval` is how this service once ran its sweeps twice a minute; and a pause
      // projection is dispatch work, so a task that a pause released must not become a candidate
      // in a tick that projects it afterwards. Sequential means this tick's projection is
      // finished before this tick's dispatch starts.
      //
      // 60s is the interval, and that is the whole worst-case bound the design quotes for a
      // pause taking effect: sub-second when the PATCH's own kick fires, and at most one tick
      // when the kick was missed or this process restarted between the commit and the kick. The
      // watermark (`pause_applied_epoch < pause_epoch`) is what makes a tick sufficient — a
      // missed kick leaves work the scan can still see, which is why nothing here has to be
      // durable.
      .then(() => this.pauseProjector?.catchUp())
      .catch(failed('pause projection'))
      // The evidence an idle coordinator was not handed while it was paused, on this timer and not
      // one of its own, for the reason at the top of this block. A coordinator's own turn ending
      // hands it over too; that is the latency, and this is the guarantee that one which is back and
      // has no turn ending is not left with revisions waiting (coordinator-evidence-queue.service.ts).
      .then(() => this.deliverLooksFinishedOwedTo())
      .then(() => this.coordinatorFacts?.deliverOwedTo())
      .then(() => this.runIdle?.tick())
      .then(() => this.lineBlocked?.tick())
      .then(() => this.evidenceQueue?.deliverToIdleCoordinators())
      .then(() => this.openItems?.deliverToIdleCoordinators())
      .then(() => this.evidenceReviews?.deliverOwedTo())
      .then(() => this.evidenceReviews?.deliverSendBacksOwedTo())
      .then(() => this.confirmationReviews?.deliverOwedTo())
      .then(() => this.confirmationReviews?.deliverPendingFor())
      .catch(failed('waiting evidence'))
      // The orphan sweep, last and on this timer for the reason at the top of this block: it reads
      // what the sweeps before it have just delivered, so it does not report as untold what this
      // same tick handed over. It runs every few ticks (`ORPHAN_SWEEP_INTERVAL_MS`) and never rejects.
      .then(() => this.orphanSweep?.tick())
      // The decision cards that became the owner's since the last tick, pushed once each (push/owner-cards.ts): after
      // the deliveries above, so a revision this tick just handed to its reviewer is held, not pushed. Never rejects.
      .then(async () => { await this.push?.notifyDecisionCards(); });
  }

  onModuleDestroy(): void {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
  }

  /**
   * A task may only be assigned to a workspace the same user owns — otherwise a user
   * could point a task at another tenant's workspace (cross-tenant routing). Mirrors
   * WorkspacesService.assertOwnedRunner / SessionsService.assertOwnedRefs.
   */
  private async assertOwnedWorkspace(ownerId: string, workspaceId?: string | null): Promise<void> {
    if (!workspaceId) return;
    // Never the owner's Drive-chat workspace, which takes no session but a Drive chat (visible-workspace.ts).
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, ownerId, ...VISIBLE_WORKSPACE },
      select: { id: true },
    });
    if (!workspace) throw new ForbiddenException('workspace not found');
  }

  /**
   * A task's engine, provider and model pins as a write stores them (providers/engine-provider.ts
   * resolveTaskPin, docs/provider-engine-contract.md §3.5). A provider has to be one this caller can
   * dispatch with — an engine's own sign-in, OpenCode's own config, one of the keys visible to them,
   * or one of their own account pools with an account that can run (SessionsService.accountPoolRefusal)
   * — and the engine one that provider runs on. Refused here rather than at run time, so a typo
   * surfaces on the edit instead of failing every future run of the task. Mirrors the resolution
   * SessionsService.create runs on what a session names, in a pin's own words (`provider not
   * available`). `current` is what the task holds now — null for a new task, and for a batch pin, which
   * checks the pins its selection holds itself (pinnedProvidersRunOn). On a new task (`creating`) an
   * absent and a null engine both mean none was named; elsewhere null clears the pin.
   */
  private resolvePins(
    ownerId: string,
    request: { engine?: string | null; provider?: string | null; model?: string | null },
    current: { engine: string | null; provider: string | null } | null,
    creating = false,
  ): Promise<TaskPinWrite> {
    return resolveTaskPin(
      // The pool refusal is asked only of a pool, when one is named.
      { db: this.prisma, poolRefusal: (owner, slug, db) => this.sessions.accountPoolRefusal(owner, slug, db) },
      ownerId,
      {
        engine: creating ? (request.engine ?? undefined) : request.engine,
        provider: request.provider,
        model: request.model,
      },
      current,
    );
  }

  /** The runner a task assigned to this workspace runs on, as task-run-auto.ts reads it: null when it is bound to none. */
  private async autoRunnerOf(ownerId: string, workspaceId: string, model: string | null): Promise<TaskRunAutoRunner | null> {
    if (multiMachineReads()) {
      const workspace = await this.prisma.workspace.findFirst({
        where: { id: workspaceId, ownerId }, select: { machines: {
          where: { deletedAt: null, schedulingMode: 'AUTO' }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
          select: { runner: { select: AUTO_RUNNER_SELECT } },
        } },
      });
      const runners = workspace?.machines.map(m => autoRunnerFrom(m.runner)) ?? [];
      return runners.find(runner => !claudeRunAutoRefusal({ model, runner }, 'pin')) ?? runners[0] ?? null;
    }
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, ownerId },
      select: { runner: { select: AUTO_RUNNER_SELECT } },
    });
    return autoRunnerFrom(workspace?.runner);
  }

  /**
   * When a run of this task starts on Claude Code on its own sign-in (where the model decides Auto,
   * task-run-auto.ts), returns its start resolution (`SessionsService.taskRunsWith`, including any model
   * derived from its project's coordinator); null otherwise.
   */
  private async claudeSignInRunsWith(ownerId: string, subject: TaskRunAutoSubject): Promise<TaskRunsWith | null> {
    // A pin naming another engine, or a credential other than Claude Code's own sign-in (a key, a pool,
    // another engine's), settles it with nothing to read: only the `claude` slug is that sign-in.
    if ((subject.engine != null && subject.engine !== AgentProvider.CLAUDE)
      || (subject.provider != null && subject.provider !== AgentProvider.CLAUDE)) {
      return null;
    }
    // With no assignee and no pin, only the project's coordinator can give the run an engine (start-anchor.ts):
    // with none, there is nothing to resolve.
    if (!subject.assigneeId) {
      const anchor = subject.projectId !== undefined
        ? (subject.projectId ? await projectTaskRunAnchor(this.prisma, subject.projectId) : null)
        : (subject.id ? await taskRunAnchor(this.prisma, subject.id) : null);
      if (!anchor) return null;
    }
    const runsWith = await this.sessions.taskRunsWith(ownerId, {
      id: subject.id,
      projectId: subject.projectId,
      engine: subject.engine,
      provider: subject.provider,
      workspaceId: subject.assigneeId, machine: subject.machine,
    });
    if (!subject.assigneeId && runsWith.source === 'DEFAULT') return null;
    return runsWith.refusal == null && runsWith.engine === AgentProvider.CLAUDE && runsWith.providerBuiltin
      ? runsWith
      : null;
  }

  /**
   * Whether the model decides Auto for a run of this task (task-run-auto.ts): it starts on Claude Code on
   * its own sign-in, by the start resolution's own rule (SessionsService.taskRunsWith). False for a start
   * that would be refused for a reason of its own (a credential gone), which it then gives itself; and for
   * a task with no assignee that nothing gives an engine to (no pin, no project coordinator to follow),
   * whose run has no engine until it is assigned.
   */
  private async modelDecidesAuto(ownerId: string, subject: TaskRunAutoSubject): Promise<boolean> {
    return (await this.claudeSignInRunsWith(ownerId, subject)) !== null;
  }

  /**
   * The refusal a task gets at `door` because its run would not have Auto (owner rulings R1, R2), or
   * null. A pin door judges only a pinned model; a start judges the run it would create.
   *
   * The answer is the assignee's runner's. A task with no assignee is judged on the static list
   * `autoAvailable` falls back to when no runner is in view, on the engine its pins or its project's
   * coordinator give it; with neither it has no engine yet, and is judged when it is assigned (update) or
   * started. The runner's answer is read first, so the engine is resolved only for a model that would not
   * have Auto there.
   */
  private async taskModelAutoRefusal(
    ownerId: string,
    subject: TaskRunAutoSubject,
    door: TaskRunAutoDoor,
    ids: Record<string, string | number | null | undefined> = {},
    /** The assignee's runner when the caller has already read it (a start reads it with the task). */
    known?: TaskRunAutoRunner | null,
  ): Promise<Record<string, unknown> | null> {
    if (door === 'pin' && subject.model == null) return null;
    const runner = !subject.assigneeId ? null
      : known !== undefined ? known : await this.autoRunnerOf(ownerId, subject.assigneeId, subject.model);
    const refusal = claudeRunAutoRefusal({ model: subject.model, runner }, door, ids);
    if (!refusal) return null;
    if (pinsClaudeSignIn(subject) || (await this.modelDecidesAuto(ownerId, subject))) return refusal;
    return null;
  }

  /** A pin door's half (create, batch create, update, batch pin): a model without Auto is refused when it is pinned. */
  private async assertPinnedModelHasAuto(
    ownerId: string,
    subject: TaskRunAutoSubject,
    ids: Record<string, string | number | null | undefined> = {},
    prefix = '',
  ): Promise<void> {
    const refusal = await this.taskModelAutoRefusal(ownerId, subject, 'pin', ids);
    if (refusal) throw new BadRequestException({ ...refusal, message: `${prefix}${String(refusal.message)}` });
  }

  /**
   * Leave the reason an automatic start of this task was refused on its timeline: once, until the
   * reason changes, because every sweep offers the task again and is refused again. Never in the
   * start's way: a failure is logged.
   */
  private async recordNoAutoStart(taskId: string, refusal: Record<string, unknown>): Promise<void> {
    const marker = `<!-- orbit:${TASK_MODEL_HAS_NO_AUTO} -->`;
    const body = `${marker}\n**Automatic start refused (recorded by Orbit)**\n\n${String(refusal.message)}\n\n` +
      `Refusal code: ${TASK_MODEL_HAS_NO_AUTO}`;
    try {
      const last = await this.prisma.taskComment.findFirst({
        where: { taskId, body: { startsWith: marker } },
        orderBy: { createdAt: 'desc' },
        select: { body: true },
      });
      if (last?.body === body) return;
      const task = await this.prisma.task.findUnique({
        where: { id: taskId },
        select: { ownerId: true, assigneeId: true, creatorType: true, creatorId: true },
      });
      if (!task) return;
      await this.prisma.taskComment.create({
        data: {
          taskId,
          authorType: task.assigneeId ? CreatorType.AGENT : task.creatorType,
          authorId: task.assigneeId ?? task.creatorId,
          body,
        },
      });
      this.publishKnownTaskRows(task.ownerId, [taskId]);
    } catch (e) {
      this.logger.warn(`no-Auto refusal of task ${taskId} not recorded: ${(e as Error)?.message ?? e}`);
    }
  }

  /** A task may only be filed under a list the same user owns (cf. assertOwnedWorkspace). */
  private async assertOwnedList(ownerId: string, listId?: string | null): Promise<void> {
    if (!listId) return;
    const list = await this.prisma.taskList.findFirst({
      where: { id: listId, ownerId },
      select: { id: true },
    });
    if (!list) throw new ForbiddenException('task list not found');
  }

  /** A task may only be filed under a project the same user owns (cf. assertOwnedList). */
  private async assertOwnedProject(ownerId: string, projectId?: string | null): Promise<void> {
    if (!projectId) return;
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ownerId },
      select: { id: true },
    });
    if (!project) throw new ForbiddenException('project not found');
  }

  /**
   * The error to raise when a write that named a project failed on a foreign key.
   *
   * `assertOwnedProject` answers "is this project yours" before the write; a project deleted in the
   * moment between that answer and the write itself makes the database answer instead, in its own
   * language. The outcome is correct either way — `ON DELETE RESTRICT` and the delete's row lock
   * mean a task is never left holding a project that is gone — but "Foreign key constraint
   * violated: task_project_id_fkey" surfaces as a 500, and a 500 says the server is broken when in
   * fact the rule worked. The caller asked to file work into a project that no longer exists, and
   * that is a 403 whether they lost the race by a millisecond or by a day.
   *
   * Two codes, because the same race is caught by two different guards depending on when the
   * delete commits: PostgreSQL's constraint refuses the write with P2003, while a `connect:` that
   * Prisma resolves first fails earlier with P2025 ("No 'Project' record(s) ... for a nested
   * connect"). `create` writes the column directly and raises P2003; `update` connects the
   * relation and raised whichever won the millisecond, which is exactly how this surfaced as an
   * intermittent 500 in the concurrency test rather than a consistent one.
   *
   * Narrow on purpose, in three ways. It runs only when THIS request named a project, so a failure
   * on a task that merely happens to have one is untouched. It re-reads the named projects rather
   * than parsing the constraint out of the message, so a concurrent list, assignee or parent-task
   * deletion — which raises the identical codes — is not silently relabelled: if the projects are
   * all still there, the original error is returned unchanged for whatever it was really about.
   * That re-read is what makes P2025 safe to include, since P2025 on an update can equally mean
   * the task itself is gone. And it returns the error rather than throwing it, so every call site
   * stays an explicit `throw`.
   */
  private async translateProjectFk(
    e: unknown,
    ownerId: string,
    projectIds: Array<string | null | undefined>,
  ): Promise<unknown> {
    const raced =
      e instanceof Prisma.PrismaClientKnownRequestError &&
      (e.code === 'P2003' || e.code === 'P2025');
    if (!raced) return e;
    const named = [...new Set(projectIds.filter((id): id is string => !!id))];
    if (named.length === 0) return e;
    const live = await this.prisma.project.count({ where: { id: { in: named }, ownerId } });
    if (live === named.length) return e;
    // Deliberately the same status and wording as the pre-write check, so losing the race is
    // indistinguishable to a caller from having asked a moment later.
    return new ForbiddenException('project not found');
  }

  /**
   * The parent this task may be made part of: owned by the same user, and in the same project the
   * child will be in.
   *
   * The project rule is what keeps "part of" meaningful. A subtask belongs to the whole its parent
   * belongs to; if the two could sit in different projects, then "everything in project A" and
   * "everything under task P" would describe overlapping but disagreeing sets, and neither could
   * be used to decide whether A is finished.
   *
   * Both sides are compared as `?? null`, so "no project" is one value rather than two — a task
   * with no project may parent another task with no project, which is the shape every task in this
   * deployment has today.
   *
   * `db` is the transaction the caller is writing in, so the parent read here and the write that
   * follows see the same snapshot under the same lock. The preview path passes the plain client:
   * it writes nothing, so there is nothing to serialize.
   */
  private async assertParentEligible(
    db: Prisma.TransactionClient,
    ownerId: string,
    parentTaskId: string,
    projectId: string | null,
  ): Promise<void> {
    const parent = await db.task.findFirst({
      where: { id: parentTaskId, ownerId },
      select: { id: true, projectId: true },
    });
    if (!parent) throw new NotFoundException('parent task not found');
    if ((parent.projectId ?? null) !== projectId) {
      throw new BadRequestException(
        'A subtask must be in the same project as its parent task — file both under the same ' +
          'project (or neither) before linking them',
      );
    }
  }

  /**
   * Everything that must be true of the task a verification is being pointed AT (§13.2).
   *
   * Four refusals, and each of them is a silence somewhere else if it is skipped. A subject the
   * caller does not own is a cross-tenant read. A subject that is the verifier itself is a task
   * grading its own claim. A subject that is ITSELF a verification has nothing left to check —
   * the automatic path has declined that shape since it existed, and a deliberate door should not
   * be the one that allows it. And a subject in a different project is the quiet one: aggregation
   * plans over one project's tasks, so a check filed across that line is counted by nobody,
   * `VERIFICATION_PASSED` reads it as "zero checks" and the parent it was supposed to gate
   * completes without it.
   *
   * `db` is the caller's transaction under the owner lock, so what is read here is still true
   * when the row that relies on it is written.
   */
  private async assertVerificationEligible(
    db: Prisma.TransactionClient,
    ownerId: string,
    verifierTaskId: string | null,
    verifiesTaskId: string,
    projectId: string | null,
  ): Promise<void> {
    if (verifierTaskId && verifiesTaskId === verifierTaskId) {
      throw new BadRequestException('A task cannot verify itself');
    }
    const subject = await db.task.findFirst({
      where: { id: verifiesTaskId, ownerId },
      select: { id: true, projectId: true, verifiesTaskId: true },
    });
    if (!subject) throw new NotFoundException('verified task not found');
    if (subject.verifiesTaskId) {
      throw new BadRequestException(
        'That task is itself a verification — a check of a check has nothing left to verify',
      );
    }
    if ((subject.projectId ?? null) !== projectId) {
      throw new BadRequestException(
        'A verification must be in the same project as the task it verifies — file both under ' +
          'the same project (or neither) before linking them',
      );
    }
  }

  /**
   * Recompute §13.1's parent aggregation over everything the write just touched.
   *
   * Called after the writes that can change an input to it — a status, a parent link, a policy, a
   * verdict, a task appearing or disappearing — and never before: the plan is a recomputation
   * over CURRENT children, so reading them before the write would answer the previous question.
   *
   * Best-effort, like `triggerDependents` beside it and for the same reason. A parent that could
   * not be recomputed is a parent whose status is stale, which the next write over that tree
   * fixes; failing the caller's status update to protect a derived column would lose the fact to
   * protect the summary of it.
   */
  private async recomputeAggregates(ownerId: string, seedTaskIds: string[]): Promise<string[]> {
    const seeds = [...new Set(seedTaskIds.filter((id): id is string => !!id))];
    if (!seeds.length) return [];
    const scope = await collectAggregationScope(this.prisma, ownerId, seeds);
    if (scope.truncated) {
      this.logger.warn(
        `aggregation skipped for ${seeds.length} task(s): scope exceeded ` +
          `${AGGREGATION_SCOPE_MAX_TASKS} tasks`,
      );
      return [];
    }
    const plan = planTaskAggregation(scope.facts);
    if (plan.cycleTaskIds.length) {
      // AG2. A cycle has no bottom to recompute from, so the planner returns nothing rather than
      // guessing — this only says so out loud, since a silently skipped tree looks like one that
      // had nothing to do.
      this.logger.warn(
        `aggregation skipped: ${plan.cycleTaskIds.length} task(s) lie on a parentTaskId cycle`,
      );
      return [];
    }
    if (!plan.aggregations.length) return [];
    const moved = await applyTaskAggregations(this.prisma, ownerId, plan.aggregations, new Date());
    // Aggregation writes each moved parent status. That status is also a prerequisite fact for
    // downstream rows, including rows that name an earlier attempt in its supersession chain.
    await this.publishAffectedTaskRows(ownerId, moved, moved);
    return moved;
  }

  /**
   * Walk up from `parentTaskId` and refuse the link if it comes back to `taskId`.
   *
   * One indexed lookup per level rather than loading the owner's edges wholesale, which is what
   * the dependency cycle check does: dependencies are a graph that has to be examined as a whole,
   * while parents form a forest where the only path that can close a loop is the one directly
   * above the proposed parent. On an account with six figures of tasks the difference is a handful
   * of primary-key reads against a full scan.
   *
   * The walk is bounded twice over — by `seen` and by the depth cap — so a cycle already stored by
   * some other means cannot make this loop forever. A cycle it meets on the way up is not one this
   * write is creating, so it stops rather than blaming the caller for it.
   *
   * Every step reads through `db`, the caller's transaction, which is holding the owner lock
   * (`lockDependencyGraph`). That is what makes the answer still true when the write lands:
   * unlocked, two simultaneous requests — one making A a child of B, the other B a child of A —
   * each pass against a graph that does not yet contain the other, and commit a cycle between
   * them. It is the same write skew the dependency edges take the same lock to prevent.
   */
  private async assertNoParentCycle(
    db: Prisma.TransactionClient,
    taskId: string,
    parentTaskId: string,
  ): Promise<void> {
    const seen = new Set<string>();
    let cursor: string | null = parentTaskId;
    for (let depth = 0; depth < MAX_TASK_PARENT_DEPTH && cursor; depth += 1) {
      if (cursor === taskId) {
        throw new BadRequestException('That parent task is already one of this task’s subtasks');
      }
      if (seen.has(cursor)) return;
      seen.add(cursor);
      const above: { parentTaskId: string | null } | null = await db.task.findUnique({
        where: { id: cursor },
        select: { parentTaskId: true },
      });
      cursor = above?.parentTaskId ?? null;
    }
    if (cursor) {
      throw new BadRequestException(
        `Subtask chains are limited to ${MAX_TASK_PARENT_DEPTH} levels`,
      );
    }
  }

  /**
   * Everything that must still hold about where this task sits, once `dto` is applied.
   *
   * Both columns are checked together because either one can break the same rule: re-filing a task
   * under a different project can orphan it from its parent just as surely as pointing it at a
   * parent in another project can.
   *
   * Moving a task that has subtasks is refused rather than cascaded. Cascading would mean a single
   * PATCH silently rewriting an unbounded number of rows the caller never named, and there is no
   * reader of this column yet to make that convenience worth the surprise; the error says how to
   * do it explicitly instead.
   *
   * Runs inside the caller's transaction, under the owner lock, against `current` as re-read there
   * — never against a copy loaded before the lock was taken. Both halves need it and for the same
   * reason: moving a parent into another project and linking a child to that parent are the two
   * writes that break the shared-project rule together, and each is invisible to the other until
   * one of them commits. Serialized, whichever arrives second sees the first and is refused.
   */
  private async assertHierarchyConsistent(
    db: Prisma.TransactionClient,
    ownerId: string,
    taskId: string,
    current: {
      projectId: string | null;
      parentTaskId: string | null;
      verifiesTaskId: string | null;
      criterionDefinitionId: string | null;
    },
    dto: UpdateTaskDto,
  ): Promise<void> {
    if (
      dto.projectId === undefined &&
      dto.parentTaskId === undefined &&
      dto.verifiesTaskId === undefined
    ) {
      return;
    }
    const projectId = dto.projectId === undefined ? current.projectId : (dto.projectId ?? null);
    const parentTaskId =
      dto.parentTaskId === undefined ? current.parentTaskId : (dto.parentTaskId ?? null);
    const verifiesTaskId =
      dto.verifiesTaskId === undefined ? current.verifiesTaskId : (dto.verifiesTaskId ?? null);

    if (parentTaskId) {
      if (parentTaskId === taskId) {
        throw new BadRequestException('A task cannot be its own parent');
      }
      await this.assertParentEligible(db, ownerId, parentTaskId, projectId);
      await this.assertNoParentCycle(db, taskId, parentTaskId);
    }

    // Re-asked on a project move as well as on a re-point, and that is the half that matters: a
    // check and its subject sharing a project is a fact this write can break from EITHER side, and
    // a verification that has drifted out of its subject's project is counted by nobody.
    if (verifiesTaskId) {
      await this.assertVerificationEligible(db, ownerId, taskId, verifiesTaskId, projectId);
    }

    if (projectId !== current.projectId) {
      const subtasks = await db.task.count({ where: { ownerId, parentTaskId: taskId } });
      if (subtasks > 0) {
        throw new BadRequestException(
          `This task has ${subtasks} subtask(s) that would be left in a different project — ` +
            'detach them (parentTaskId: null), move them, and link them again',
        );
      }
      // The same statement from the other side of the relation. Left unchecked, moving a subject
      // out from under its checks is the quietest way to make `VERIFICATION_PASSED` complete a
      // parent over verifications that no longer count towards it.
      const checks = await db.task.count({ where: { ownerId, verifiesTaskId: taskId } });
      if (checks > 0) {
        throw new BadRequestException(
          `This task has ${checks} verification(s) that would be left in a different project — ` +
            'move or detach them before moving it',
        );
      }
      // The same statement a third time, about the relation 0232 added. A criterion is ONE
      // project's sentence about what it wants, so a move that leaves the declaration behind
      // leaves this task claiming to serve a criterion of a project it is not in — which
      // `readCriterionSatisfaction` counts under the old project while the work has left it, and
      // which no reader of either project can see is wrong.
      //
      // Refused rather than silently cleared, and refused for the same reason as the two checks
      // above: a move is not a place to destroy a declaration nobody mentioned. The remedy is in
      // the caller's hands and can travel in THIS request — `criterionKey: null` alongside the
      // move takes the declaration back, and `dto.criterionKey === undefined` is precisely the
      // case where the write says nothing about it. Naming a key instead is already handled
      // before this: it is resolved against the project this write lands in, so a key that does
      // not belong there is refused as `TASK_CRITERION_UNKNOWN` and one that does is re-stamped.
      if (current.criterionDefinitionId && dto.criterionKey === undefined) {
        throw new BadRequestException(
          'This task declares one of its project’s acceptance criteria, and moving it would ' +
            'leave that declaration pointing at a criterion of a project the task is no longer ' +
            'in — take the declaration back in this same write (criterionKey: null), or name a ' +
            'criterion the destination project states',
        );
      }
    }
  }

  /** Assert every id is a task this user owns (dependency endpoints both sides). */
  private async assertOwnedTasks(ownerId: string, ids: string[]): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    if (unique.some((id) => !UUID_RE.test(id))) throw new NotFoundException('task not found');
    const count = await this.prisma.task.count({ where: { id: { in: unique }, ownerId } });
    if (count !== unique.length) throw new NotFoundException('task not found');
  }

  /**
   * Serialize dependency-graph mutations for one owner. Locking the owner's stable row
   * avoids the write-skew where concurrent A->B and B->A requests both inspect the old
   * graph, pass cycle detection, and then commit a cycle. Every endpoint that mutates
   * edges on existing tasks (replacement/add/remove) holds this lock through its write.
   *
   * It is also rank 10 of the canonical lock order (`common/lock-order.ts`, I1): every
   * transaction here that writes more than one `task` row takes it first, which is what makes
   * two Task-writing transactions unable to deadlock with each other whatever rows they go on
   * to touch. Delegated so the order has one definition rather than one per caller.
   */
  private async lockDependencyGraph(tx: Prisma.TransactionClient, ownerId: string): Promise<void> {
    await lockOwnerTaskGraph(tx, ownerId);
  }

  /**
   * I2 of the canonical lock order: the Session rows this Task write will foreign-key check,
   * locked ahead of the first Task/edge write in one ordered `FOR KEY SHARE` statement.
   *
   * `sessionIds` are the ones the caller already knows (a create's own creator Session);
   * `taskIds` are Tasks whose rows this transaction will write more than once, whose creator
   * Sessions are read here because the caller cannot know them. Both sets go into one sorted
   * statement, so a transaction touching several Sessions can never take them in a different
   * order from another that touches the same ones.
   */
  private async preLockCreatorSessions(
    tx: Prisma.TransactionClient,
    ownerId: string,
    sessionIds: ReadonlyArray<string | null | undefined>,
    taskIds: ReadonlyArray<string | null | undefined> = [],
  ): Promise<void> {
    const fromTasks = await creatorSessionsOf(tx, ownerId, taskIds);
    await lockCreatorSessions(tx, ownerId, [...sessionIds, ...fromTasks]);
  }

  /**
   * Derive each task's DependencyState in one batched pass: load every dependency edge
   * whose dependent is in `taskIds`, joined to its prerequisite's status, group by
   * dependent and reduce. Tasks with no prerequisites are absent (caller reads absent as
   * 'NONE'). Mirrors withRunning's single-grouped-query approach to avoid N+1.
   *
   * `assumeDone` asks the question one completion early: every edge whose chain ends at that task
   * reads as satisfied, as it will once the task is DONE (`dependentRelease`).
   */
  private async dependencyStatesFor(
    ownerId: string,
    taskIds: string[],
    assumeDone?: string,
  ): Promise<Map<string, DependencyState>> {
    return new Map([...await this.dependencyFactsFor(ownerId, taskIds, assumeDone)]
      .map(([taskId, facts]) => [taskId, computeDependencyState(facts)]));
  }

  /**
   * Each task's prerequisites as §13.3 DEP reads them: the status, plus why a CHECK among them has
   * no current pass behind it.
   *
   * Split out of `dependencyStatesFor` so Run Now and the batch path can say WHICH clause refused
   * them. "Prerequisites are not all complete yet" on a check that concluded FAIL is the sentence
   * that let the incident run: it describes a wait, and what happened was a refusal.
   */
  private async dependencyFactsFor(
    ownerId: string,
    taskIds: string[],
    assumeDone?: string,
  ): Promise<Map<string, DependencyPrerequisiteFact[]>> {
    type ChainFact = {
      id: string;
      status: TaskStatus;
      supersededByTaskId: string | null;
      terminalReason: string | null;
      waitForUpstream: boolean;
    };
    const byTask = new Map<string, ChainFact[]>();
    const statusOf = new Map<string, TaskStatus>();
    const successorOf = new Map<string, string | null>();
    const terminalReasonOf = new Map<string, string | null>();
    if (taskIds.length === 0) return new Map();
    const uniqueIds = [...new Set(taskIds)];
    for (let offset = 0; offset < uniqueIds.length; offset += TASK_ID_QUERY_CHUNK) {
      const ids = uniqueIds.slice(offset, offset + TASK_ID_QUERY_CHUNK);
      const edges = await this.prisma.taskDependency.findMany({
        where: { taskId: { in: ids } },
        select: {
          taskId: true,
          dependsOnTaskId: true,
          waitForUpstream: true,
          dependsOnTask: {
            select: { status: true, supersededByTaskId: true, terminalReason: true },
          },
        },
      });
      for (const e of edges) {
        const entry = {
          id: e.dependsOnTaskId,
          status: e.dependsOnTask.status as unknown as TaskStatus,
          supersededByTaskId: e.dependsOnTask.supersededByTaskId ?? null,
          terminalReason: e.dependsOnTask.terminalReason ?? null,
          waitForUpstream: e.waitForUpstream === true,
        };
        statusOf.set(entry.id, entry.status);
        successorOf.set(entry.id, entry.supersededByTaskId);
        terminalReasonOf.set(entry.id, entry.terminalReason);
        const arr = byTask.get(e.taskId);
        if (arr) arr.push(entry);
        else byTask.set(e.taskId, [entry]);
      }
    }

    // An edge names an attempt, not necessarily the attempt that still owns the work. Hydrate all
    // successor chains in breadth-first batches and reduce each edge from its trustworthy tail.
    // Missing/cross-owner rows, deleted successor pointers, cycles and overlong chains become an
    // OPEN-shaped fact below: fail closed (never READY) without inventing a terminal outcome.
    let frontier = [...new Set([...successorOf.values()].filter((id): id is string => !!id))];
    const queried = new Set<string>(statusOf.keys());
    for (let depth = 0; frontier.length > 0 && depth <= TASK_SUPERSESSION_MAX_HOPS; depth += 1) {
      const requested = frontier.filter((id) => !queried.has(id));
      if (requested.length === 0) break;
      requested.forEach((id) => queried.add(id));
      const rows = await this.prisma.task.findMany({
        where: { ownerId, id: { in: requested } },
        select: { id: true, status: true, supersededByTaskId: true, terminalReason: true },
      });
      frontier = [];
      for (const row of rows) {
        statusOf.set(row.id, row.status as unknown as TaskStatus);
        successorOf.set(row.id, row.supersededByTaskId);
        terminalReasonOf.set(row.id, row.terminalReason);
        if (row.supersededByTaskId) frontier.push(row.supersededByTaskId);
      }
    }

    const resolvedByTask = new Map<string, Array<{ id: string; status: TaskStatus; waitForUpstream: boolean }>>();
    for (const [taskId, entries] of byTask) {
      resolvedByTask.set(taskId, entries.map((entry) => {
        const walked = successorChain(entry.id, successorOf);
        const tailId = walked.chain.at(-1) ?? entry.id;
        const tailStatus = statusOf.get(tailId);
        const deletedSuccessor = terminalReasonOf.get(tailId) === 'SUPERSEDED'
          && (successorOf.get(tailId) ?? null) === null;
        if (walked.truncated || tailStatus == null || deletedSuccessor) {
          return { id: tailId, status: TaskStatus.OPEN, waitForUpstream: entry.waitForUpstream };
        }
        return { id: tailId, status: tailStatus, waitForUpstream: entry.waitForUpstream };
      }));
    }
    const epochs = await loadVerificationEpochGates(
      this.prisma,
      ownerId,
      [...resolvedByTask.values()].flat().map((entry) => entry.id),
    );
    // §13.3 DEP's self-exemption: a check that depends on the subject it checks must not be made to
    // wait for its own conclusion. Read only when some prerequisite actually HAS an epoch, which on
    // an ordinary backlog is never — this is on the path of every task page and every Run.
    const dependents = epochs.size === 0 ? new Map<string, string | null>()
      : new Map((await this.prisma.task.findMany({
        where: { id: { in: [...byTask.keys()] }, verifiesTaskId: { not: null } },
        select: { id: true, verifiesTaskId: true },
      })).map((row) => [row.id, row.verifiesTaskId]));
    // §2.5 J9: whether each FINISHED prerequisite's work is on its project's integration line. Only
    // the DONE tails are asked, because that is the only status the answer can change — everything
    // else is already unsatisfied on its status alone, and asking would be a read per edge on every
    // task page for an answer nobody reads.
    const landing = await this.prerequisiteLandingOf(
      ownerId,
      [...resolvedByTask.values()].flat()
        .filter((entry) => entry.status === TaskStatus.DONE)
        .map((entry) => entry.id),
    );
    return new Map([...resolvedByTask].map(([taskId, entries]) => [taskId, entries.map((entry) => (
      // The completion asked about ahead of time reads as finished with nothing left of its own —
      // whether its landing will hold its dependents is the caller's to say (`dependentRelease`).
      entry.id === assumeDone ? { status: TaskStatus.DONE } : {
        taskId: entry.id,
        status: entry.status,
        verificationGate: dependencyEpochGate(entry.id, epochs, dependents.get(taskId)),
        verificationGateStalled: dependencyEpochStalled(entry.id, epochs, dependents.get(taskId)),
        // Absent — not `false` — for anything this read said nothing about, which is what the field
        // means: a prerequisite with no landing to do (`task-dependencies.ts`).
        landed: (() => {
          const result = landing.get(entry.id);
          if (result === undefined) return undefined;
          return entry.waitForUpstream ? result.onUpstream : result.onLine;
        })(),
      }))]));
  }

  /**
   * J9's refusal in words (§10.9): what the wait is waiting for.
   *
   * An OPEN `LANDING_UNOBSERVED` on a prerequisite that has not landed is named, by the line its
   * title names. Otherwise a job in flight that will answer — the prerequisite's landing, the check or
   * landing of a candidate carrying it, or its project's observation — keeps the sentence J9 always
   * said. With neither, nobody is behind the wait (§10.3 O5 says that should not happen): the same
   * sentence, and a warn line naming the prerequisite.
   */
  private async prerequisiteNotLandedRefusal(
    ownerId: string,
    dependentId: string,
    facts: readonly DependencyPrerequisiteFact[],
  ): Promise<string> {
    const waitingOn = [...new Set(facts.filter((fact) => fact.landed === false && fact.taskId)
      .map((fact) => fact.taskId!))];
    if (waitingOn.length === 0) return PREREQUISITE_NOT_LANDED_MESSAGE;
    const ids = Prisma.join(waitingOn.map((taskId) => Prisma.sql`${taskId}::uuid`));
    const [unobserved] = await this.prisma.$queryRaw<Array<{ integrationRef: string }>>(Prisma.sql`
      SELECT line."integration_ref" AS "integrationRef"
        FROM "project_open_item" item
        JOIN "project_codebase" line ON line."project_id" = item."project_id" AND line."slot" = 'primary'
       WHERE item."owner_id" = ${ownerId}::uuid
         AND item."kind" = ${LANDING_UNOBSERVED_KIND}
         AND item."state" = 'OPEN'
         AND item."task_id" IN (${ids})
         AND ${openItemOwed('item')}
       ORDER BY item."waiting_since", item."id"
       LIMIT 1`);
    if (unobserved) return prerequisiteNotOnLineMessage(branchName(unobserved.integrationRef));
    const [inFlight] = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT job."id"
        FROM "task" waited_on
        JOIN "project_integration_job" job
          ON job."state" IN ${IN_FLIGHT_JOB_STATES_SQL}
         AND (job."task_id" = waited_on."id"
              OR (job."kind" = 'OBSERVE_LANDING' AND job."project_id" = waited_on."project_id")
              OR job."promotion_id" IN (
                   SELECT candidate."id" FROM "project_promotion" candidate
                    WHERE candidate."task_id" = waited_on."id"
                       OR waited_on."id" = ANY(candidate."included_task_ids")))
       WHERE waited_on."id" IN (${ids}) AND waited_on."owner_id" = ${ownerId}::uuid
       LIMIT 1`);
    if (!inFlight) {
      this.logger.warn(`J9 refused task ${dependentId}: prerequisite ${waitingOn.join(', ')} is finished and not `
        + 'landed, and no OPEN LANDING_UNOBSERVED or integration job in flight is behind the wait (§10.9, O5)');
    }
    return PREREQUISITE_NOT_LANDED_MESSAGE;
  }

  /**
   * Which of these finished prerequisites still owe a landing (§2.5 J9), by their own rows.
   *
   * A Prisma read rather than raw SQL, and one statement per chunk: every fixture that already
   * reaches `dependencyFactsFor` answers `task.findMany`, and a row that carries none of the nested
   * facts reads as a prerequisite with nothing to land — which is exactly what a task outside a
   * project, or in one that never started integrating, IS (§8.4 C2).
   */
  private async prerequisiteLandingOf(
    ownerId: string,
    taskIds: string[],
  ): Promise<Map<string, { onLine: boolean; onUpstream: boolean }>> {
    const landed = new Map<string, { onLine: boolean; onUpstream: boolean }>();
    const uniqueIds = [...new Set(taskIds)];
    for (let offset = 0; offset < uniqueIds.length; offset += TASK_ID_QUERY_CHUNK) {
      const rows = await this.prisma.task.findMany({
        where: { id: { in: uniqueIds.slice(offset, offset + TASK_ID_QUERY_CHUNK) }, ownerId },
        select: {
          id: true,
          status: true,
          projectId: true,
          project: {
            select: {
              codebases: {
                where: { slot: 'primary' },
                select: {
                  upstreamRef: true, integrationRef: true, integrationStartedAt: true, canonicalRepoUrl: true,
                },
              },
            },
          },
          // §1.1 reads the NEWEST work session, so a task whose first attempt ran in a worktree and
          // whose latest one did not is judged by the latest — and by the repository its workspace
          // names (O-L7).
          // Every one of them, newest first: whether any is still moving, and what each reported
          // (§12.15 P-M1, `deliveredNothingOfItsOwn`).
          sessions: {
            where: { startsTaskWork: true, deletedAt: null },
            orderBy: { createdAt: 'desc' },
            select: {
              id: true, isolationStatus: true, branch: true, worktreeBranch: true, finishedAt: true,
              changedFiles: true, branchSha: true, baseSha: true, worktreeDirty: true,
              workspace: { select: { repoUrl: true } },
            },
          },
          mergeReceipts: LANDING_SERVING_WORK_SELECT.mergeReceipts,
          deliveredSha: true,
          deliveredBaseSha: true,
        },
      });
      for (const row of rows) {
        // Every nested list is read defensively, and that is the sentence above made true rather
        // than merely stated: a double that answers `task.findMany` with rows it wrote before this
        // read existed carries none of these, and indexing into an absent list would turn "this
        // fixture says nothing about landing" into a crash on the task page.
        const work = row.sessions?.[0];
        const baseFacts = {
          projectId: row.projectId,
          codebase: row.project?.codebases?.[0] ?? null,
          work: work
            ? { isolationStatus: work.isolationStatus, branch: work.branch, repoUrl: work.workspace?.repoUrl }
            : null,
          receipts: row.mergeReceipts ?? [],
          status: row.status,
          mergeReceipts: row.mergeReceipts,
          deliveredSha: row.deliveredSha,
          deliveredBaseSha: row.deliveredBaseSha,
          sessions: row.sessions,
          workStillMoving: (row.sessions ?? []).some((session) => session.finishedAt === null),
        };
        landed.set(row.id, {
          onLine: prerequisiteLanded({ ...baseFacts, waitForUpstream: false }),
          onUpstream: prerequisiteLanded({ ...baseFacts, waitForUpstream: true }),
        });
      }
    }
    return landed;
  }


  /**
   * Derive graph-node state without hydrating every prerequisite row. A dense task can have
   * far more stored edges than the display budget; these grouped counts each return at most
   * one row per bounded graph node, keeping application memory O(nodes).
   */
  private async dependencyStatesForGraph(
    ownerId: string,
    taskIds: string[],
  ): Promise<Map<string, DependencyState>> {
    // Graph cards are a read model, not a different dependency contract. Resolving the same typed
    // facts as task_get/list/Run Now is the only way a stored W edge can show READY after its
    // successor tail S reaches DONE. The response itself is bounded, so hydrating its edges remains
    // bounded too; successor walks are batched by dependencyFactsFor.
    return this.dependencyStatesFor(ownerId, taskIds);
  }

  /**
   * Per task, how many of its DONE prerequisites are CHECKS whose subject has no open PASS epoch.
   *
   * Raw because the predicate is a correlated EXISTS over three tables and Prisma's `where` cannot
   * express it — and raw against the SHARED fragment, so this count and the sweeps' own gate cannot
   * come to different conclusions about the same edge.
   */
  private async verificationBlockedCounts(
    ownerId: string,
    taskIds: string[],
  ): Promise<Map<string, number>> {
    if (taskIds.length === 0) return new Map();
    // Only the DONE prerequisites that are CHECKS are hydrated — the rest cannot have an epoch and
    // are already counted by the grouped queries above. That keeps the O(nodes) budget this method
    // exists for while still asking the shared predicate rather than a fourth spelling of it.
    const edges = await this.prisma.taskDependency.findMany({
      where: {
        taskId: { in: taskIds },
        task: { ownerId },
        dependsOnTask: {
          ownerId,
          status: TaskStatus.DONE,
          OR: [{ verifiesTaskId: { not: null } }, { verifiedBy: { some: {} } }],
        },
      },
      select: { taskId: true, dependsOnTaskId: true, task: { select: { verifiesTaskId: true } } },
    });
    if (edges.length === 0) return new Map();
    const epochs = await loadVerificationEpochGates(
      this.prisma,
      ownerId,
      edges.map((edge) => edge.dependsOnTaskId),
    );
    const counts = new Map<string, number>();
    for (const edge of edges) {
      const gate = dependencyEpochGate(
        edge.dependsOnTaskId, epochs, edge.task?.verifiesTaskId ?? null,
      );
      if (gate == null) continue;
      counts.set(edge.taskId, (counts.get(edge.taskId) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * Count both sides of every requested node without hydrating its incident edges. These
   * exact counts let the client render a compact "+N" boundary even when the loaded
   * induced-edge snapshot is capped.
   */
  private async dependencyConnectionCounts(
    ownerId: string,
    taskIds: string[],
  ): Promise<Map<string, DependencyGraphConnectionCounts>> {
    if (taskIds.length === 0) return new Map();
    const ownerScope = {
      task: { ownerId },
      dependsOnTask: { ownerId },
    } satisfies Prisma.TaskDependencyWhereInput;
    const [prerequisites, dependents] = await Promise.all([
      this.prisma.taskDependency.groupBy({
        by: ['taskId'],
        where: { ...ownerScope, taskId: { in: taskIds } },
        _count: { _all: true },
      }),
      this.prisma.taskDependency.groupBy({
        by: ['dependsOnTaskId'],
        where: { ...ownerScope, dependsOnTaskId: { in: taskIds } },
        _count: { _all: true },
      }),
    ]);
    const counts = new Map<string, DependencyGraphConnectionCounts>(
      taskIds.map((id) => [id, { prerequisiteCount: 0, dependentCount: 0 }]),
    );
    for (const row of prerequisites) counts.get(row.taskId)!.prerequisiteCount = row._count._all;
    for (const row of dependents) {
      counts.get(row.dependsOnTaskId)!.dependentCount = row._count._all;
    }
    return counts;
  }

  /** Build exact per-anchor boundary groups from full degree counts minus loaded edges. */
  private dependencyGraphCollapsedGroups(
    ownerId: string,
    focusTaskId: string,
    graphDirection: DependencyGraphDirection,
    nodeIds: string[],
    edges: Iterable<{ sourceTaskId: string; targetTaskId: string }>,
    connectionCounts: ReadonlyMap<string, DependencyGraphConnectionCounts>,
  ): DependencyGraphCollapsedGroup[] {
    const known = new Set(nodeIds);
    const loadedPrerequisites = new Map<string, Set<string>>();
    const loadedDependents = new Map<string, Set<string>>();
    for (const edge of edges) {
      if (!known.has(edge.sourceTaskId) || !known.has(edge.targetTaskId)) continue;
      const prerequisites = loadedPrerequisites.get(edge.targetTaskId) ?? new Set<string>();
      prerequisites.add(edge.sourceTaskId);
      loadedPrerequisites.set(edge.targetTaskId, prerequisites);
      const dependents = loadedDependents.get(edge.sourceTaskId) ?? new Set<string>();
      dependents.add(edge.targetTaskId);
      loadedDependents.set(edge.sourceTaskId, dependents);
    }

    const directions: DependencyGraphBranchDirection[] =
      graphDirection === 'both' ? ['prerequisites', 'dependents'] : ['prerequisites'];
    const hasCapacity = nodeIds.length < MAX_DEPENDENCY_GRAPH_EXPANDED_NODES;
    const groups: DependencyGraphCollapsedGroup[] = [];
    for (const anchorTaskId of nodeIds) {
      const counts = connectionCounts.get(anchorTaskId) ?? {
        prerequisiteCount: 0,
        dependentCount: 0,
      };
      for (const direction of directions) {
        const total =
          direction === 'prerequisites' ? counts.prerequisiteCount : counts.dependentCount;
        const loaded =
          direction === 'prerequisites'
            ? (loadedPrerequisites.get(anchorTaskId)?.size ?? 0)
            : (loadedDependents.get(anchorTaskId)?.size ?? 0);
        const hiddenCount = Math.max(0, total - loaded);
        if (hiddenCount === 0) continue;
        groups.push({
          anchorTaskId,
          direction,
          hiddenCount,
          cursor: hasCapacity
            ? encodeDependencyGraphBranchCursor(ownerId, focusTaskId, anchorTaskId, direction)
            : null,
        });
      }
    }
    return groups;
  }

  /**
   * Validate a workspace belongs to the owner and return it as a task/comment creator.
   * Used by the runner MCP path to attribute work to the acting workspace. Returns
   * undefined when no workspace id is supplied so callers fall back to USER-channel attribution;
   * that label does not prove a human held the runner credential.
   */
  async resolveAgentCreator(ownerId: string, workspaceId?: string): Promise<Creator | undefined> {
    if (!workspaceId) return undefined;
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, ownerId },
      select: { id: true },
    });
    if (!workspace) throw new ForbiddenException('workspace not found');
    return { type: CreatorType.AGENT, id: workspace.id };
  }

  /**
   * The card gate the runner doors call before a task write (`task-write-approval.ts`): the runner's
   * machine credential is an agent's credential, so the write must name a usable acting session and
   * one of that session's answered cards must cover exactly it. There is no card-free machine-
   * credential write; a headless process acts as the account owner with a personal access token
   * instead. Public because the caller identity arrives at the runner controller, while this
   * service owns the Prisma read.
   */
  async assertSessionTaskWriteApproved(
    ownerId: string,
    runnerId: string,
    sessionId: string | undefined,
    write: SessionTaskWrite,
  ): Promise<void> {
    await assertSessionTaskWriteHasCard(this.prisma, { ownerId, runnerId, sessionId, write });
  }

  /**
   * §13.6 SU7: make THIS new task the successor of an attempt that already stopped, in the same
   * transaction that created it.
   *
   * Why this exists as a write and not as advice
   * -------------------------------------------
   * The relation SU1 froze has, until now, only had a two-step entrance: create the replacement,
   * then remember to go back and PATCH the attempt it replaced. This deployment's own incident is
   * what that costs. The fresh review 6R was created with "replacement for the earlier attempt"
   * written in its DESCRIPTION and nothing else; the old task kept a terminal status and an empty
   * `superseded_by_task_id`, because the second step is a thing a person or an agent has to
   * remember at a moment when the interesting work is already done. Nothing anywhere read the
   * description, so every gate downstream — the boot recovery scan, §7.8's pass, §9.2 — saw an
   * ordinary unfinished failure and eventually acted on it.
   *
   * A prompt cannot fix that, and neither can a docs line: they are both the same reminder, and
   * the failure mode is forgetting. One call that cannot create the successor WITHOUT recording
   * what it replaces is a different shape of thing.
   *
   * Concurrency (SU7-b)
   * -------------------
   * Two agents both deciding to redo the same attempt is the ordinary case, not the exotic one.
   * The link is written as a compare-and-set against "nothing has claimed this attempt yet", so
   * exactly one of them wins and the loser is told which task took over instead of quietly
   * overwriting a pointer — the fact being recorded is WHO replaced it, and last-write-wins would
   * make that answer depend on scheduling. The row is locked FOR UPDATE first so the two
   * transactions serialize on the predecessor rather than both reading it unlinked.
   *
   * Nothing here writes `status` (SU4): the predecessor keeps the CANCELLED or FAILED it already
   * had, which is the fact being preserved.
   */
  /**
   * §13.6 SU7-c: the replay contract. What "this create already happened" is allowed to mean when
   * the create also claimed to replace something.
   *
   * A task create is idempotent on `(session, turn, title, description)` — a redelivered turn
   * re-runs and must not write the task twice. That key deliberately does NOT carry
   * `supersedesTaskId`, and it must not start to: two creates with the same title in the same turn
   * ARE the same create, and letting a different predecessor mint a second key would turn one
   * redelivery into two tasks.
   *
   * But "the task already exists" is not the same claim as "the supersession already happened", and
   * the early return that answers the first was silently answering the second. Three ways in:
   *
   *  - a re-run whose first attempt did not pass `supersedesTaskId` and whose second does;
   *  - two creates with the same title and description in one turn naming DIFFERENT predecessors;
   *  - the duplicate-key race, where the loser reads back the winner's row.
   *
   * In each, the caller was told the create succeeded and no link exists. That is the exact failure
   * this whole unit is about — a replacement that nothing structured connects to what it replaced —
   * arriving through the door built to prevent it.
   *
   * So the existing row is CHECKED rather than assumed: the predecessor must already name this very
   * task and already be terminal-consistent. Anything else is a typed 409, never a quiet success.
   */
  private async assertSupersessionAlreadyRecorded(
    db: Prisma.TransactionClient,
    ownerId: string,
    predecessorId: string,
    successorId: string,
  ): Promise<void> {
    const predecessor = await db.task.findFirst({
      where: { id: predecessorId, ownerId },
      select: { id: true, supersededByTaskId: true, terminalReason: true },
    });
    if (!predecessor) throw new NotFoundException('the task being superseded was not found');
    if (predecessor.supersededByTaskId === successorId
        && predecessor.terminalReason === 'SUPERSEDED') {
      return;
    }
    throw new ConflictException(
      `task ${uuidToBase62(successorId)} already exists but does not supersede ` +
        `${uuidToBase62(predecessorId)}` +
        (predecessor.supersededByTaskId
          ? ` — that attempt was superseded by ${uuidToBase62(predecessor.supersededByTaskId)}`
          : ' — that attempt has no successor recorded') +
        '. Record the supersession explicitly with task_update rather than through a create that ' +
        'has already happened',
    );
  }

  /**
   * §13.6 SU8: an attempt somebody is RUNNING right now may not be retired.
   *
   * The other direction of the race 0130's Session guard closes, and it is reachable without any
   * mixed-version binary. A legacy execute commits its Session first and flips the task's status
   * second (`clearFailedForRetry`); a supersession that lands in that window takes the task row
   * while it still reads `FAILED`, sees no reason to refuse, and commits. What is left is a PENDING
   * Session executing a task the control plane has marked as replaced — the Session guard cannot
   * help, because the Session was inserted before the link existed.
   *
   * Read AFTER the predecessor's row is locked `FOR UPDATE` by the caller, which is what makes this
   * a fence rather than a check: 0130's `session_admission_lock_order` — whose name sorts before
   * every other BEFORE trigger on `session`, so it runs first on every insert — and its
   * `session_superseded_task_guard` both take `FOR SHARE` on that same task row before inserting,
   * so the two orders are the only two, and each has a typed answer —
   *
   *   Session commits first → its `FOR SHARE` is released, this UPDATE proceeds, and the read below
   *     sees the live Session and refuses the link;
   *   link commits first → the insert is refused by name rather than left queueing behind this
   *     UPDATE, because every acquisition in the admission trigger is NOWAIT — `SESSION_TASK_BUSY`
   *     on that row, or `SESSION_PROJECT_BUSY` on the project it takes ahead of it. Behind that
   *     trigger, `session_superseded_task_guard` is what answers `TASK_SUPERSEDED` for the
   *     retirement itself.
   *
   * Neither can observe the other as absent, and neither outcome is a half-written world.
   *
   * All four live statuses (§4.2 guard 5), not the two the claim index used to carry: a run paused
   * at `AWAITING_INPUT` is a conversation somebody is in the middle of, and retiring its task out
   * from under it is the same accident with a person watching.
   */
  /**
   * §13.6 SU8's lock, taken NOWAIT — and why it is not an ordinary `FOR UPDATE`.
   *
   * 0130's header states the system's one order for these three rows — PROJECT, then TASK, then
   * SESSION — and this path takes it: the prelock above holds the project (rank 40), and this
   * takes the task (rank 50) after it. PostgreSQL locks the TARGET row of an UPDATE before any
   * BEFORE ROW trigger runs, so without that prelock the project would arrive from the AFTER
   * trigger the supersession columns reach, under a task lock this transaction already holds — the
   * inversion, not merely a different order.
   *
   * A Session write is the other party to this pair, and after 0130 it takes the same direction.
   * Its `BEFORE INSERT` triggers fire in NAME order, and `session_admission_lock_order` is named to
   * run ahead of every other one: it takes the project `FOR NO KEY UPDATE NOWAIT` and then the task
   * `FOR SHARE NOWAIT`. The direction it replaced — task, then project — was
   * `session_dispatch_authority_guard`'s: that guard's name sorted before
   * `session_project_capacity_serialize`, which is what made a Session INSERT run task-first. 0164
   * dropped it, with the dispatch authority that retired with the coordinator loop (`6418a1e5`,
   * 2026-08-23).
   *
   * So both sides refuse instead of waiting, and this one is no exception: every acquisition in the
   * admission trigger is NOWAIT, and so is this. An ordinary `FOR UPDATE` here would queue behind
   * any Session transaction holding that row, and a queue is the shape a detector resolves by
   * killing whichever transaction it likes — a 40P01 that reaches a caller as a 500 and reaches an
   * operator as noise. "Deterministic" is the whole property this unit is about, and NOWAIT makes
   * the outcome a function of who committed first rather than of who was scheduled:
   *
   *   the Session got there first → this fails IMMEDIATELY with 55P03, and the caller is told a run
   *     is starting on that attempt (the same sentence `assertNotRunningBeforeRetiring` gives when
   *     the run is already visible — one refusal, two ways of arriving at it);
   *   this got there first → the Session write that arrives second is refused by name and writes
   *     nothing (`SESSION_PROJECT_BUSY`, or `SESSION_TASK_BUSY` on the task itself) instead of
   *     queueing behind this transaction's commit.
   *
   * Neither side ever waits on a lock the other side is waiting on, so no cycle can form and the
   * caller always receives a refusal it can act on. Reversing THIS path to Task → Project instead
   * would put a task-first taker back on the pair, holding a task row while it reaches for the
   * project the prelock exists to take first.
   */
  private async lockTaskForSupersessionWrite(
    tx: Prisma.TransactionClient,
    ownerId: string,
    taskId: string,
  ): Promise<void> {
    try {
      // The caller's own task only: a predecessor named from another account is not taken — not even
      // for the moment before the read that refuses it — and is refused as not found below.
      await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${taskId}::uuid AND "owner_id" = ${ownerId}::uuid FOR UPDATE NOWAIT`;
    } catch (error) {
      // 55P03 from either side of the fence: this statement's own NOWAIT, or 0130's
      // `task_supersession_project_lock_order` refusing because the project is being reconciled.
      // Both mean the same thing to a caller — nothing was written, and retrying is the answer.
      if (!isLockNotAvailable(error)) throw error;
      throw new ConflictException(
        `task ${uuidToBase62(taskId)} is being written by a run starting on it right now, so its ` +
          'supersession cannot be recorded in this request — nothing was written; retry once that ' +
          'run has been created, and record the supersession after it reaches a terminal status',
      );
    }
  }

  private async assertNotRunningBeforeRetiring(
    tx: Prisma.TransactionClient,
    ownerId: string,
    taskId: string,
  ): Promise<void> {
    const live = await tx.$queryRaw<Array<{ id: string; status: string }>>(Prisma.sql`
      SELECT s."id", ${legacySessionStatusSql('s')} AS "status" FROM "session" s
       WHERE s."task_id" = ${taskId}::uuid AND s."owner_id" = ${ownerId}::uuid
         AND s."deleted_at" IS NULL
         -- Every task-linked session this release creates starts the task's work, so "any live
         -- run" and "any live work run" are the same set today; the two diverge in the follow-up
         -- migration that also narrows the execution claim.
         AND ${sessionHeldSql('s')}
       ORDER BY s."id"
       LIMIT 1
    `);
    if (live[0]) {
      // The guidance has to be reachable from the predicate that produced it. INTERRUPTED is one
      // of the four statuses counted as live above, so "interrupt it" would name an action that
      // leaves this check refusing for the same reason — and cancelling or force-ending a run to
      // clear a bookkeeping refusal is the thing this project does not do: a session that is
      // stopped to make a write succeed loses whatever it was in the middle of. What actually
      // frees the task is the run REACHING a terminal status of its own.
      throw new ConflictException(
        `task ${uuidToBase62(taskId)} still has a live session (${uuidToBase62(live[0].id)}, ` +
          `${live[0].status}) — wait for it to reach a terminal status of its own (SUCCEEDED, ` +
          'FAILED or CANCELLED), or drive it there through the work itself, and then record the ' +
          'supersession. Interrupting it does not release the task: INTERRUPTED is still a live, ' +
          'resumable run',
      );
    }
  }

  private async linkSupersededBy(
    tx: Prisma.TransactionClient,
    ownerId: string,
    predecessorId: string,
    successor: { id: string; projectId: string | null },
    now: Date,
  ): Promise<void> {
    // NOWAIT, then read. See `lockTaskForSupersessionWrite` for the cycle this refuses to join.
    await this.lockTaskForSupersessionWrite(tx, ownerId, predecessorId);
    const [predecessor] = await tx.$queryRaw<Array<{
      id: string; status: string; projectId: string | null;
      supersededByTaskId: string | null; terminalReason: string | null;
    }>>(Prisma.sql`
      SELECT t."id", t."status"::text AS "status", t."project_id" AS "projectId",
             t."superseded_by_task_id" AS "supersededByTaskId",
             t."terminal_reason" AS "terminalReason"
        FROM "task" t
       WHERE t."id" = ${predecessorId}::uuid AND t."owner_id" = ${ownerId}::uuid
    `);
    if (!predecessor) throw new NotFoundException('the task being superseded was not found');
    // The same sentences `update` answers with, from the same function, so one rule cannot be
    // phrased two ways depending on which door the caller came through.
    const refusal = supersessionRefusal({
      taskId: predecessorId,
      status: predecessor.status,
      successor: { id: successor.id, ownerId, projectId: successor.projectId ?? null },
      ownerId,
      projectId: predecessor.projectId ?? null,
    });
    if (refusal) throw new BadRequestException(refusal);
    const already = taskRetirement(predecessor);
    if (already) {
      throw new ConflictException(
        already === 'SUPERSEDED' && predecessor.supersededByTaskId
          ? `task ${uuidToBase62(predecessorId)} has already been superseded by ` +
            `${uuidToBase62(predecessor.supersededByTaskId)}`
          : `task ${uuidToBase62(predecessorId)} is already ${already} — unlink it first if this ` +
            'is genuinely the attempt that took over',
      );
    }
    await this.assertNotRunningBeforeRetiring(tx, ownerId, predecessorId);
    // One statement for all three columns: 0128's `task_superseded_link_check` is about the three
    // of them at once and PostgreSQL evaluates a CHECK per statement. The predicate repeats the
    // read above as a CAS, so the loser of a race writes nothing rather than overwriting.
    const linked = await tx.$executeRaw`
      UPDATE "task"
         SET "superseded_by_task_id" = ${successor.id}::uuid,
             "superseded_at"         = ${now},
             "terminal_reason"       = 'SUPERSEDED'
       WHERE "id" = ${predecessorId}::uuid AND "owner_id" = ${ownerId}::uuid
         AND "superseded_by_task_id" IS NULL AND "terminal_reason" IS NULL`;
    if (linked !== 1) {
      throw new ConflictException(
        `task ${uuidToBase62(predecessorId)} was superseded by another attempt while this one was ` +
          'being created',
      );
    }
  }

  /**
   * How a Task write asks for the shared whole-transaction retry.
   *
   * The loop, the classifier, the backoff and the log line are all `common/transaction-retry`'s —
   * a second local answer to "did the database abort this?" or "what does that look like in the
   * log" could only ever drift from the first. All this adds is which logger the line goes to and
   * what the operation is called.
   */
  private transientWriteRetry(
    operation: string,
    policy: Parameters<typeof loggedRetry>[2] = {},
  ): TransactionRetryOptions {
    return loggedRetry(this.logger, operation, policy);
  }

  /** One declaration, one peer criterion. This validates facts only and never writes status. */
  private assertCompletionDeclaration(
    declaration: Parameters<typeof taskCompletionDeclarationError>[0],
  ): TaskCompletionCriterionValue {
    const error = taskCompletionDeclarationError(declaration);
    if (error) {
      throw new BadRequestException({
        code: 'TASK_COMPLETION_DECLARATION_INVALID',
        kind: 'REFUSAL',
        message: error,
        requiredAction: 'FIX_COMPLETION_DECLARATION',
      });
    }
    const criterion = resolveTaskCompletionCriterion(declaration);
    // N18 makes an omitted declaration return null. Its error above is the public refusal; this
    // guard keeps the boundary total while this branch remains mergeable with that change.
    if (criterion == null) {
      throw new BadRequestException({
        code: 'TASK_COMPLETION_DECLARATION_INVALID',
        kind: 'REFUSAL',
        message: 'completionCriterion is required',
        requiredAction: 'FIX_COMPLETION_DECLARATION',
      });
    }
    return criterion;
  }

  /**
   * The one place all three write doors ask whether this declaration has a project to stand on.
   *
   * `criterionNeedsProjectRefusal` and `verificationSubjectNeedsProjectRefusal` own the rules and
   * the words; this only says WHICH project each door is asking about, and the answer differs by
   * door in a way that matters:
   *
   *  - `create` and the batch ask about the project the write was ADMITTED into, not the one the
   *    caller spelled. A session holding a project scope may leave `projectId` out entirely and
   *    have the server file the task under the project it coordinates, so a gate reading the DTO
   *    would refuse a request that lands in a project after all;
   *  - `update` asks about the filing the write LEAVES BEHIND, and only when the write touches the
   *    completion declaration at all — or takes a verification subject out of its project. That is
   *    what keeps the two ways out open on a row already in this state: re-declaring EXECUTABLE
   *    lands on another criterion, and filing the work under a project touches no declaration and
   *    is not asked.
   *
   * Deliberately about the criterion this write DECLARES rather than the one
   * `resolveTaskCompletionCriterion` falls back to. Nothing can reach the service without naming
   * one — `requireExplicitCompletionCriterion` refuses an omission at both HTTP doors — so the
   * fallback is reachable only by code constructing this service directly, and judging it here
   * would make this gate an opinion about the omission rather than about the declaration.
   *
   * `dispatchingSessionId` is the session the task is filed from as the write leaves it — the one a
   * create is made in, or the one an existing row names — because outside a project that session is
   * what gives EVIDENCE_JUDGMENT a decider (`criterionNeedsProjectRefusal`).
   */
  private assertCriterionHasAProject(
    completionCriterion: TaskCompletionCriterionValue | null | undefined,
    verifiesTaskId: string | null | undefined,
    projectId: string | null | undefined,
    dispatchingSessionId: string | null | undefined,
    itemIndex?: number,
  ): void {
    const declaration = { completionCriterion, verifiesTaskId, projectId, dispatchingSessionId };
    const refusal = criterionNeedsProjectRefusal(declaration)
      ?? verificationSubjectNeedsProjectRefusal(declaration);
    if (refusal) throw new BadRequestException({ ...refusal, itemIndex: itemIndex ?? null });
  }

  /**
   * Ask about a plausible-but-not-certain criterion choice.
   *
   * This runs only after the deterministic declaration boundary above. A mismatch is a 409
   * ADVISORY that names both choices and can be answered either by changing the criterion or by
   * recording why this task is an exception. The reason is not interpreted; it is audit material.
   *
   * `inProject` is whether the task lands in a project: outside one the advice withholds
   * VERIFICATION, which `assertCriterionHasAProject` would refuse there. The write doors answer it
   * from the project they ADMITTED the task into, for the same reason that gate does.
   */
  private assertCriterionShape(
    declaration: Pick<CreateTaskDto,
      'acceptanceCriteria' | 'completionCriterion' | 'completionCriterionOverrideReason'>,
    completionCriterion: TaskCompletionCriterionValue,
    inProject: boolean,
  ): void {
    const overrideReason = normaliseTaskCriterionOverrideReason(
      declaration.completionCriterionOverrideReason,
    );
    if ((overrideReason?.length ?? 0) > MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS) {
      throw new BadRequestException(
        `completionCriterionOverrideReason must contain at most ` +
        `${MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS} characters`,
      );
    }
    const advice = taskCriterionShapeAdvice({
      acceptanceCriteria: declaration.acceptanceCriteria,
      completionCriterion,
      inProject,
    });
    if (advice && overrideReason == null) {
      throw new ConflictException(taskCriterionShapeAdviceBody(advice));
    }
  }

  /**
   * `credential` is the user credential the request came in through, given by the user door only:
   * the task is still the user's (`creator` stays unset), and the credential is recorded beside it
   * in `activity` — see `recordTasksCreated`.
   */
  /**
   * The runner door's half of SR55's "the calling session": a request carrying a fork must come from a
   * session this runner credential is running (`task-fork.ts`). The create below checks the rest.
   */
  async assertForkCallerOnRunner(ownerId: string, runnerId: string, sessionId: string | undefined): Promise<void> {
    await assertForkCallerOnRunner(this.prisma, ownerId, runnerId, sessionId);
  }

  async create(
    ownerId: string,
    dto: CreateTaskDto,
    creator?: Creator,
    creatorSessionId?: string,
    credential?: AuthCredential,
  ) {
    if (!dto.title) throw new BadRequestException('title is required');
    // One of runAt and startWhen, a line, a baseline and an assignee to probe on (task-start-when.ts): before anything.
    assertStartWhenShape(dto);
    await this.assertVerifierCreateHasCard(ownerId, TASK_CREATE_CARD_TOOL, [dto], creatorSessionId);
    // The paired shape: this task and the check that settles it, in one call. Delegated rather than
    // reimplemented, because a second writer is a second thing to keep in step with every column a
    // Task has — see `createWithVerifier`.
    const verification = dto.verification;
    if (verification && dto.fork) {
      // The paired writer below is a second row builder; a fork it silently dropped would be a task that
      // starts somewhere nobody chose. Two calls do the same job: the subject forked, its check after.
      throw new BadRequestException(
        'fork and verification cannot be used together yet: create the forked task, then its verification task',
      );
    }
    if (verification) {
      // One task, one role in the relation: it either IS the check (verifiesTaskId) or is the
      // subject something else checks (verification). Naming both would make it its own subject.
      if (dto.verifiesTaskId) {
        throw new BadRequestException(
          'verification and verifiesTaskId cannot be used together: this task either IS the check '
          + '(verifiesTaskId) or is the subject to be checked (verification), never both',
        );
      }
      return await this.createWithVerifier(
        ownerId, { ...dto, verification }, creator, creatorSessionId, credential,
      );
    }
    const completionCriterion = this.assertCompletionDeclaration(dto);
    this.assertOwnerConfirmationReasonShape({
      completionCriterion,
      reason: dto.ownerConfirmationReason,
      note: dto.ownerConfirmationReasonNote,
    });
    await this.assertOwnedWorkspace(ownerId, dto.assigneeId);
    await this.assertOwnedList(ownerId, dto.listId);
    await this.assertOwnedProject(ownerId, dto.projectId);
    // The engine, provider and model pins, resolved together and stored as resolved: a provider alone
    // carries the engine it runs on by default, a retired name its key, an old OpenCode model its key.
    dto = { ...dto, ...(await this.resolvePins(ownerId, dto, null, true)) };
    // Link to the originating session only when it's one this owner has (the runner
    // injects its own session id, so this is a guard, not a trust boundary). A stale id
    // would otherwise fail the FK insert.
    const origin = await this.resolveOwnedSession(ownerId, creatorSessionId);
    const sessionId = origin?.sessionId;
    // Best-effort idempotency: a redelivered turn re-runs and re-creates the same tasks. A key is
    // only formed inside a live turn; without one this stays exactly the old create path. Checking
    // first lets the common (sequential) re-run return the original task without a write attempt.
    // A caller's key stands in for the turn (`callerKeyTurnSlot`): it is deduplicated in any turn,
    // and without a session as the account's own.
    const callerKey = normaliseCallerIdempotencyKey(dto.idempotencyKey);
    const turnId = callerKey
      ? callerKeyTurnSlot(ownerId, callerKey)
      : sessionId ? await this.currentTurnId(sessionId) : undefined;
    const idempotentWrite: IdempotentTaskWrite | undefined =
      turnId && (sessionId || callerKey)
        ? {
            operation: 'CREATE_TASK',
            sessionId: sessionId ?? null,
            turnId,
            callerKeyed: callerKey !== undefined,
            title: dto.title,
            description: dto.description,
            acceptanceCommand: dto.acceptanceCommand,
            acceptanceExpectedExitCode: dto.acceptanceExpectedExitCode,
            completionCriterion: dto.completionCriterion,
            completionCriterionOverrideReason: dto.completionCriterionOverrideReason,
            fixesOpenItemId: dto.fixesOpenItemId,
          }
        : undefined;
    const idempotencyKey = idempotentWrite ? this.taskIdempotencyKey(idempotentWrite) : undefined;
    // WINNER FIRST, and unit L3's gate strictly after it (§3 SC4, §6's `FILED --SCOPE_LOST--> FILED`).
    //
    // The order is the whole of the contract's promise that a replay is the same write. Gate first
    // and a retry stops being idempotent in both directions: after a lost response and a rotation,
    // the retry is refused (R5/R2/R3) and can never reach the row it already committed, so the
    // caller has no way to learn it succeeded; and a retry whose session has since drifted to
    // another project is ADMITTED for that project and then handed the original row from the first
    // one — an admission whose answer contradicts its own result. Reading the winner first makes
    // both impossible: an already-committed unit of work is looked up, never re-decided, exactly as
    // §6 says a takeover must not undo what is already persisted.
    //
    // This grants nothing. The key is a hash over (session, turn, title, description) and the
    // session and turn are server-derived, so a caller cannot aim one at a row it did not write;
    // the winner is owner-checked below; and no row is written on this path at all.
    const winner = idempotentWrite
      ? await this.idempotencyWinner(this.prisma, ownerId, idempotentWrite)
      : null;
    if (winner) {
      // SU7-c: "already created" may not stand in for "already linked". See
      // `assertSupersessionAlreadyRecorded`.
      if (dto.supersedesTaskId) {
        await this.assertSupersessionAlreadyRecorded(
          this.prisma, ownerId, dto.supersedesTaskId, winner.id,
        );
      }
      this.auditReplayedProject(winner, dto.projectId);
      return winner;
    }
    await this.assertOwnedAttachments(ownerId, dto.attachmentIds);
    // Unit L3 §4: which project this create actually lands in. Decided by the server from the
    // session's coordination scope, not from whatever the caller named — and decided before the
    // transaction, so a refusal is deterministic and leaves nothing behind (AC1).
    //
    // Keyed on `creatorSessionId`, not on the `sessionId` that survived the ownership check: a
    // session id that does not resolve must become an agent with NO scope (refused by R5), never
    // an absent one — which is the owner, whom §4 R1 exempts from all of this.
    const scopeWrite: ScopeWriteInput = {
      operation: 'CREATE_TASK',
      taskId: null,
      requestedProjectId: dto.projectId === undefined ? undefined : (dto.projectId ?? null),
      currentProjectId: null,
      scopeToken: dto.scopeToken,
    };
    const scopeWorld = await this.projectScopeWorld(
      this.prisma, ownerId, creatorSessionId, [scopeWrite],
    );
    // Unit L4: one moment for the whole write. Outside the retry closure on purpose — a second
    // attempt must spend the same approval under the same expiry, not a fresher one.
    const now = new Date();
    // Unit L4: does this write DECLARE that it crosses into another project (§4 SC5)? If it does,
    // the answer the user gave about that crossing is what R9–R14 read, and a crossing with no
    // answer yet files the question rather than failing silently.
    const crossing = this.declaredCrossing(
      ownerId,
      dto,
      this.handoffIdentityOf(dto as CreateTaskBatchItemDto, origin, new Map()),
      scopeWorld.scope,
      creatorSessionId,
    );
    const admitted = await this.admitDeclaredWrite(ownerId, scopeWorld, scopeWrite, crossing, now);
    const scopedProjectId = admitted.projectId;
    // The derived project needs no `assertOwnedProject`: it is the project the scope derivation
    // already read under this owner. A project the CALLER named was checked above.
    if ((dto.projectId ?? null) !== scopedProjectId) {
      dto = { ...dto, projectId: scopedProjectId ?? undefined };
    }
    // The link is judged against the project the scope admitted, not merely the project named by
    // the caller. This is before any transaction so every refusal is write-free.
    await this.assertFixesOpenItem(
      this.prisma, ownerId, scopedProjectId, dto.fixesOpenItemId, creatorSessionId,
    );
    // SR55: a fork is from the calling session, runs on its machine, and is not filed into a project
    // with a code binding — judged against the project the scope admitted, before any transaction.
    const forkColumns = await resolveTaskFork(
      this.prisma, ownerId, creatorSessionId, { ...dto, projectId: scopedProjectId }, null,
    );
    // Against the project this write was ADMITTED into, for the reason stated above: a coordinator
    // that names no project still files its work under the one it coordinates, and refusing that
    // request on the DTO's empty `projectId` would be a refusal of a task that lands in a project.
    // The shape advice reads the same project, so it is asked here too, still ahead of the gate.
    this.assertCriterionShape(dto, completionCriterion, scopedProjectId != null);
    this.assertCriterionHasAProject(
      dto.completionCriterion, dto.verifiesTaskId, scopedProjectId, sessionId,
    );
    // Owner rulings R1, R2: task runs start in Auto, so a model pin without Auto is refused now, judged
    // against the project and assignee this create leaves the task with, not found out at its first run.
    await this.assertPinnedModelHasAuto(ownerId, {
      projectId: scopedProjectId,
      assigneeId: dto.assigneeId ?? null,
      engine: dto.engine ?? null,
      provider: dto.provider ?? null,
      model: dto.model ?? null,
    });
    // The pairing rule, asked of this call's own items — a single create is a plan of one, and
    // nothing in it points at this row. Answered before the transaction, like every other refusal
    // on this path, so a subject filed without its check leaves no row and takes no lock (AC1).
    const unpaired = verificationSubjectNeedsVerifierRefusal(dto, []);
    if (unpaired) throw new BadRequestException({ ...unpaired, itemIndex: null });
    // Unit T6: a single create is one item of a plan, judged by the same bound a fifty-item one is.
    await this.assertTaskOpeningAuthorized(
      ownerId,
      creatorSessionId,
      [{
        projectId: scopedProjectId,
        criterionKey: dto.criterionKey,
        completionCriterion,
      }],
    );
    // Migration 0232, and against the SERVER's project rather than the one the caller named: a
    // declaration is resolved in the project the write actually lands in, or the criterion it
    // names would be read out of a project the task is not in. Before the transaction, like every
    // other refusal on this path, so a refused declaration leaves nothing behind (AC1).
    const criterionDeclaration = (await this.resolveCriterionDeclarations(
      ownerId, [{ projectId: scopedProjectId, criterionKey: dto.criterionKey }],
    )).get(0) ?? null;
    // Against the same project and the criterion that declaration resolved to, still before the
    // transaction: an agent cannot hand this task to the owner in a project unless that criterion
    // asks for them, nor in no project without saying why only the owner can settle it.
    await this.assertOwnerConfirmationDelegated(ownerId, creatorSessionId, [{
      itemIndex: null,
      completionCriterion: dto.completionCriterion,
      projectId: scopedProjectId,
      criterionDefinitionId: criterionDeclaration?.criterionDefinitionId,
      ownerConfirmationReason: dto.ownerConfirmationReason ?? null,
    }]);
    // Validate prerequisites up front so we never create a task and then reject its deps.
    // No cycle check needed: a brand-new task has no dependents, so it can't close a loop.
    const dependsOnTaskIds = [...new Set(dto.dependsOnTaskIds ?? [])];
    if (dependsOnTaskIds.length) await this.assertOwnedTasks(ownerId, dependsOnTaskIds);
    // Unit L4: a single create is a plan of one, and every dimension a fifty-item plan is judged on
    // applies to it — the same function, the same facts, so the two can never answer differently.
    const singleItem = [dto as CreateTaskBatchItemDto];
    const noneFrozen = new Set<number>();
    const preflighting = this.planNeedsPreflight(scopeWorld);
    const referencedTasks = preflighting
      ? await this.referencedTaskFacts(ownerId, singleItem)
      : {};
    const dependencyCrossings: DependencyCrossings = preflighting
      ? await this.resolveDependencyCrossings(
          ownerId, singleItem,
          [this.handoffIdentityOf(dto as CreateTaskBatchItemDto, origin, new Map())],
          referencedTasks, scopeWorld, creatorSessionId, now, noneFrozen,
        )
      : { answers: {}, edges: [] };
    const planAdmission = preflighting
      ? await this.assertPlanPreflight(
          ownerId, singleItem, scopeWorld, referencedTasks, dependencyCrossings.answers, noneFrozen,
        )
      : null;
    const data = this.taskCreateData(
      ownerId,
      dto,
      creator,
      origin,
      idempotencyKey,
      await this.pausedListIds(ownerId, [dto.listId]),
      criterionDeclaration,
      forkColumns,
    );
    // Initial edges and their task must become visible atomically. Taking the same owner lock
    // used by add/replace prevents a concurrent reverse-edge write from observing the new task
    // before its prerequisites and closing a cycle. Any FK/write failure rolls the task back too.
    //
    // A parent link takes the same lock, and for the same shape of reason: the parent's project is
    // read here and relied on by the row written next, so a concurrent move of that parent into
    // another project has to be either wholly before or wholly after this. No cycle check is
    // needed, though — a task that does not exist yet has no subtasks, so nothing can close a loop
    // through it.
    //
    // A create that names no link goes through the same transaction, rather than the bare
    // `task.create` this used to fall back to. Two reasons, and the first is the canonical order:
    // the INSERT's own `task_creator_session_id_fkey` and `task_list_id_fkey` checks take FOR KEY
    // SHARE on the creator Session and the list anyway, so the pre-locks above take no lock the
    // statement was not going to take — they only take them in rank order, up front, which is what
    // stops a Session lock landing in the middle of a Task write (lock-order.ts, I2; the shape of
    // the 2026-08-21 05:53:11 cycle). The second is retrying: a deadlock victim has to re-run a
    // whole unit of work from a new snapshot, and a unit of work has to be a transaction to be
    // re-runnable at all.
    //
    // Which is what `withTransactionRetry` does here: every attempt calls `$transaction` afresh
    // with this same closure, so a 40P01/40001 victim retakes its locks in order and re-derives
    // everything it read. Nothing outside the closure moves between attempts — `data` and its
    // idempotency key are computed once above, so a retry re-inserts the same row rather than a
    // second one — and the realtime publish below is outside the loop, so it happens once, after
    // the attempt that actually committed. A conflict that outlives the attempts is rethrown
    // unchanged for the global boundary to answer 503 (common/transient-db-conflict.filter).
    let task: Task;
    try {
      const committed = await withTransactionRetry(
        this.prisma,
        async (tx) => {
          // Rank 10 only when this write actually restructures the graph. A plain create
          // must not queue behind another request's DAG rewrite just to be ordered.
          if (
            dependsOnTaskIds.length ||
            dto.parentTaskId ||
            dto.verifiesTaskId ||
            dto.supersedesTaskId
          ) {
            await this.lockDependencyGraph(tx, ownerId);
          }
          // Unit L4, rank 15: the workspaces and providers this plan was admitted against, before
          // the lists and sessions below and before anything is written.
          if (planAdmission) {
            await this.lockPlanExecutionIdentity(
              tx, ownerId, planAdmission.workspaceIds, planAdmission.providerSlugs,
            );
          }
          // Rank 20 and 30, before the first Task/FK write below. A supersession writes a SECOND
          // task row — the predecessor's retirement — so that row's creator Session goes into the
          // same ordered rank-30 statement (lock-order.ts, I2): a task row written twice in one
          // transaction re-runs `task_creator_session_id_fkey` and takes FOR KEY SHARE on it.
          await lockTaskLists(tx, [dto.listId]);
          await this.preLockCreatorSessions(tx, ownerId, [sessionId], [dto.supersedesTaskId]);
          // §13.6 SU7 + AE6-a's lock order, stated rather than left to the triggers.
          //
          // Two things in this transaction reach `project_acceptance_reopen`, and both take the
          // PROJECT row: the task INSERT (0127's `task.created` fact) and the predecessor's
          // retirement (0130 adds the two supersession columns to the same trigger). The
          // Coordinator's dispatch takes project-then-task, so this has to as well or the two
          // wait on each other. Rank 40 — after the Session pre-lock, before any task row — so
          // the order through this path is always user → task_list → session → project → task,
          // and SU3 guarantees there is exactly ONE project involved: the successor must be in
          // the predecessor's.
          // Unit L3, rank 40: the scope this write was admitted under, re-locked and re-read here
          // so a rotation that commits between the admission and this INSERT refuses it instead of
          // being written straight past. It takes the supersession pre-lock's project too, so this
          // transaction's rank-40 locks are one sorted pass — the statement below then re-locks a
          // row it already holds, which costs nothing and cannot invert.
          await this.refenceProjectScope(
            tx, ownerId, creatorSessionId, scopeWorld,
            [{ ...scopeWrite, boundProjectId: scopedProjectId }],
            // Unit L4: every project this write's admission depended on, in ONE sorted rank-40
            // pass. The project it lands in is not enough — a declared crossing lands in B and
            // derives its authority from A, a dependency edge is decided by the project at the far
            // end of it, and a plan admitted against an acceptance epoch or a budget has to hold
            // that project's row before it re-reads them. This is also the whole of the lock an
            // owner's plan takes: §4 R1 exempts them from the SCOPE, not from the world moving.
            [
              scopedProjectId,
              scopeWorld.scope?.projectId,
              ...dependencyCrossings.edges.map((edge) => edge.authority.toProjectId),
              ...(dto.supersedesTaskId ? [dto.projectId] : []),
            ],
          );
          if (dto.supersedesTaskId && dto.projectId) {
            await tx.$queryRaw`
              SELECT 1 FROM "project" WHERE "id" = ${dto.projectId}::uuid FOR NO KEY UPDATE`;
          }
          if (dto.parentTaskId) {
            await this.assertParentEligible(tx, ownerId, dto.parentTaskId, dto.projectId ?? null);
          }
          // Same lock and the same reason as the parent above: the subject's project is read
          // here and relied on by the row written next, so a concurrent move of that subject
          // into another project has to be wholly before or wholly after this. No self-check
          // is possible — the verifier does not exist yet.
          if (dto.verifiesTaskId) {
            await this.assertVerificationEligible(
              tx,
              ownerId,
              null,
              dto.verifiesTaskId,
              dto.projectId ?? null,
            );
          }
          // Unit L4: everything the preflight decided on, re-read under the locks now held. A
          // reopen, a soft-deleted workspace, a disabled provider or a lowered budget between the
          // admission and here refuses the whole write rather than being written past.
          if (planAdmission) {
            if (planAdmission) await this.assertPlanAuthorityUnchanged(tx, ownerId, planAdmission.snapshot);
          }
          // And the crossings again, under a lock on the prerequisites this time (rank 50, sorted).
          // The preflight read their projects without one, and a move takes a mode that read does
          // not conflict with.
          await this.assertDependencyCrossingsAtEffect(
            tx, ownerId, dependencyCrossings.edges, now,
          );
          const created = await tx.task.create({ data });
          // Its startWhen, in this transaction: the condition, the approved command's hash and the baseline
          // (docs/condition-triggers-design.md §6.2). A refusal (the account's 20) takes the task with it.
          if (dto.startWhen) {
            await writeStartWhen(tx, this.conditions, {
              ownerId, taskId: created.id, workspaceId: created.assigneeId!, startWhen: dto.startWhen,
              createdFromSessionId: sessionId ?? null, approvedAt: new Date(),
            });
          }
          await this.assertFixesOpenItem(
            tx, ownerId, created.projectId, dto.fixesOpenItemId, creatorSessionId, true,
          );
          await this.copyAttachmentsToTask(tx, ownerId, created.id, dto.attachmentIds);
          // Unit L4's `APPLY`: the yes is spent on this task, in the transaction that wrote it. A
          // second application updates no row, throws, and takes this task with it — which is what
          // makes "one approval, one task" a property of the row rather than of the call order.
          // Unit L4's `APPLY`, for every yes this write spends: the crossing that filed the task,
          // and one per cross-project edge it draws. Sorted by approval id inside `spendAll`, so
          // two batches naming the same approvals in opposite item orders cannot deadlock on them.
          await this.handoffs.spendAll(tx, [
            ...(admitted.spend
              ? [{ ...admitted.spend, taskId: created.id }]
              : []),
            ...dependencyCrossings.edges
              .filter((edge) => edge.handoffId)
              .map((edge) => ({
                authority: edge.authority,
                handoffId: edge.handoffId!,
                taskId: created.id,
              })),
          ], now);
          if (dependsOnTaskIds.length) {
            await tx.taskDependency.createMany({
              data: dependsOnTaskIds.map((dependsOnTaskId) => ({
                taskId: created.id,
                dependsOnTaskId,
                ...(dto.waitForUpstream !== undefined ? { waitForUpstream: dto.waitForUpstream } : {}),
              })),
            });
          }
          if (dto.supersedesTaskId) {
            await this.linkSupersededBy(
              tx, ownerId, dto.supersedesTaskId,
              { id: created.id, projectId: created.projectId }, new Date(),
            );
          }
          await this.recordTasksCreated(tx, ownerId, credential, [created.id]);
          return created;
        },
        this.transientWriteRetry('tasks.create'),
      );
      task = committed;
      // The input files copied onto it are rows of the account's stored usage (drive/drive-usage-sql.ts).
      if (dto.attachmentIds?.length) await flagDriveUsage(this.prisma, [ownerId]);
    } catch (e) {
      {
        // §13.1 AG6's activation guard, FIRST, because it is the one refusal here that is not about
        // this write racing itself. 0132 refuses a child whose arrival would hand a RUNNING parent's
        // completion to its subtasks, and left untranslated that reaches the caller as a raw
        // `check_violation` — an unreadable 500 for a request the product deliberately refused.
        // Ahead of the idempotency branch on purpose: a refused write created no row, so there is no
        // winner to read back, and `isDuplicateKey` would not match this error anyway.
        const fenced = taskFenceConflictMessage(e);
        if (fenced) throw new ConflictException(fenced);
        // The unique index backstops a concurrent (not merely sequential) re-run that raced past the
        // pre-check above. Return the winner rather than surfacing a write conflict to the workspace.
        if (idempotentWrite && this.isDuplicateKey(e)) {
          // Through the SAME validator the pre-read uses. A read-back that trusted the index is a
          // validator the concurrent path skips — and the concurrent path is the one a fault or a
          // forged row is reached through on purpose.
          const existing = await this.idempotencyWinner(this.prisma, ownerId, idempotentWrite);
          if (existing) {
            // The concurrent half of the same rule: this transaction rolled back, so whatever link it
            // was going to write does not exist. The winner's row is the only authority on whether
            // the supersession happened, and it is read rather than assumed.
            if (dto.supersedesTaskId) {
              await this.assertSupersessionAlreadyRecorded(
                this.prisma, ownerId, dto.supersedesTaskId, existing.id,
              );
            }
            return existing;
          }
        }
        // And the project's own pre-check has the same shape of gap — see translateProjectFk.
        throw await this.translateProjectFk(e, ownerId, [dto.projectId]);
      }
    }
    // AG3 in the direction that is easy to forget: a task ARRIVING is as much a change to its
    // parent's children as one completing. Without this, filing a subtask under a parent that
    // ALL_CHILDREN_DONE had already completed leaves the parent DONE over work that has not
    // started, and a verification filed at a VERIFICATION_PASSED parent leaves it DONE over a
    // check that has not run.
    // The predecessor is seeded alongside the new task's own links because the link this create
    // just wrote RETIRED it, and §13.6 SU6 makes a retired child settle and a retired verifier stop
    // counting — so its parent and its subject both have a new answer as of this write. The closure
    // walks up from it; naming the predecessor itself is enough.
    if (task.parentTaskId || task.verifiesTaskId || dto.supersedesTaskId) {
      await this.recomputeAggregates(
        ownerId,
        [task.parentTaskId, task.verifiesTaskId, dto.supersedesTaskId].filter(
          (id): id is string => !!id,
        ),
      ).catch((e) =>
        this.logger.warn(`aggregation after create of ${task.id} failed: ${e?.message ?? e}`),
      );
    }
    // Publish after the aggregate recomputation so an incremental fetch sees the final rows. The
    // new row is fetchable; filing it under a parent changes that parent's aggregate-only runnable
    // gate, and a supersession also rewrites the predecessor plus every dependency whose chain now
    // reaches the successor. Verification-family dependents are expanded by the same bounded read.
    await this.publishAffectedTaskRows(
      ownerId,
      [task.id, task.parentTaskId, dto.supersedesTaskId],
      [dto.supersedesTaskId, task.verifiesTaskId],
    );
    // A successor is what answers the failure of the attempt it replaces (contract §4.2) — and,
    // when an agent filed it, one more retry against what the coordinator may spend (§6.1 F5).
    if (dto.supersedesTaskId) {
      await this.openItems?.resolveByFact([dto.supersedesTaskId]);
      await this.fuse?.afterSupersession(task.projectId, dto.supersedesTaskId);
    }
    // A startWhen is demand for its workspace's Orbit Cloud runner (docs/condition-triggers-design.md §4.2): one asleep
    // is woken now, so its probe runs. Nothing for a self-managed runner or with the switch off.
    if (dto.startWhen) await this.conditions.wakeWorkspaceRunner(task.assigneeId);
    return task;
  }

  /**
   * The single door's paired create: this task and the verifier that settles it, written together.
   *
   * Not a second write path. The pair is expressed as what it is — two items of one plan, the
   * second naming the first by `ref` — and handed to the batch for exactly the reasons a batch
   * exists: one admission, one transaction, all-or-nothing, and one idempotency key per row, so a
   * redelivered turn replays both rows or neither. The sub-object is the caller's spelling; below it
   * there is one writer, which is what keeps this from drifting the next time a Task column is added.
   */
  private async createWithVerifier(
    ownerId: string,
    dto: CreateTaskDto & { verification: TaskVerificationDto },
    creator?: Creator,
    creatorSessionId?: string,
    credential?: AuthCredential,
  ) {
    const { verification, idempotencyKey, ...subject } = dto;
    // The batch's writer rather than `createMany`: this door has already asked for its own card. A
    // caller's key keys the pair, subject and check, as it would a batch of the two.
    const [created, verifier] = await this.writeBatch(ownerId, {
      idempotencyKey,
      tasks: [
        { ...subject, ref: VERIFICATION_PAIR_SUBJECT_REF },
        {
          title: verification.title,
          description: verification.description,
          assigneeId: verification.assigneeId,
          // The subject's project, so both rows land in one project even when it is the scope —
          // rather than the request — that names it. Aggregation reads one project, so a check
          // filed outside its subject's project is one nothing can count.
          projectId: dto.projectId,
          ref: VERIFICATION_PAIR_VERIFIER_REF,
          verifiesRef: VERIFICATION_PAIR_SUBJECT_REF,
        },
      ],
    }, creator, creatorSessionId, credential);
    // `ref` is the batch's internal wiring, never stored and never part of this door's receipt.
    const { ref: _wiring, ...row } = created;
    return { ...row, verification: { id: verifier.id, status: verifier.status } };
  }

  /**
   * The `activity` rows for tasks a user just created (docs/personal-access-token-design.md §6.4):
   * one per task, naming the user and the door the request came in through — LOGIN, or a personal
   * access token by its id. The task is the user's either way (creator USER); this is where the two
   * doors are told apart.
   *
   * Inside the creating transaction, so the record commits with the rows it describes and rolls
   * back with them. `activity` has no foreign key and no trigger, so the INSERT locks nothing but
   * its own rows. A create that came in through no user credential — the runner door — is not
   * recorded.
   */
  private async recordTasksCreated(
    tx: Prisma.TransactionClient,
    ownerId: string,
    credential: AuthCredential | undefined,
    taskIds: string[],
  ): Promise<void> {
    if (!credential || taskIds.length === 0) return;
    await tx.activity.createMany({
      data: taskIds.map((taskId) => ({
        actorId: ownerId,
        type: 'task.created',
        payload: { taskId },
        credentialKind: credential.kind,
        credentialId: credential.kind === 'PAT' ? credential.tokenId : null,
      })),
    });
  }

  /**
   * Which of these lists are paused. A task filed into a paused list has to be born held —
   * otherwise "pause the list" means "pause the tasks that happened to exist when I clicked",
   * and a campaign that is still being written keeps dispatching around its own stop.
   */
  private async pausedListIds(
    ownerId: string,
    listIds: Array<string | null | undefined>,
  ): Promise<Set<string>> {
    const ids = [...new Set(listIds.filter((v): v is string => !!v))];
    if (ids.length === 0) return new Set();
    const paused = await this.prisma.taskList.findMany({
      where: { id: { in: ids }, ownerId, paused: true },
      select: { id: true },
    });
    return new Set(paused.map((l) => l.id));
  }

  /**
   * Validate the task → exception link at both the preflight and transaction boundaries.
   * The owner id is the authenticated writer's account; a coordinator must additionally write
   * from the project's coordinator session. `lock` is used after the row write so a concurrent
   * hand-over or resolution cannot make a checked link stale before commit.
   */
  private async assertFixesOpenItem(
    db: PrismaService | Prisma.TransactionClient,
    ownerId: string,
    projectId: string | null | undefined,
    fixesOpenItemId: string | null | undefined,
    actingSessionId?: string,
    lock = false,
  ): Promise<void> {
    if (!fixesOpenItemId) return;
    // Only the writer's own items, locked or read: another account's is the 404 an id that names
    // nothing gets, never a refusal that says what kind of item it is or what state it is in.
    if (lock) {
      await db.$queryRaw`
        SELECT "id" FROM "project_open_item"
         WHERE "id" = ${fixesOpenItemId}::uuid AND "owner_id" = ${ownerId}::uuid
         FOR UPDATE`;
    }
    const item = await db.projectOpenItem.findFirst({
      where: { id: fixesOpenItemId, ownerId },
      select: { id: true, projectId: true, state: true, kind: true, assignee: true },
    });
    if (!item) {
      throw new NotFoundException({
        code: 'FIXES_OPEN_ITEM_NOT_FOUND',
        message: 'The fixesOpenItemId does not name an existing open item',
      });
    }
    if (item.state !== 'OPEN') {
      throw new ConflictException({
        code: 'FIXES_OPEN_ITEM_NOT_OPEN',
        message: 'A task can only be attached to an OPEN exception item',
      });
    }
    if (!FIXABLE_OPEN_ITEM_KINDS.includes(item.kind)) {
      throw new BadRequestException({
        code: 'FIXES_OPEN_ITEM_KIND_REFUSED',
        message: 'Only integration and TASK_FAILED items may have concrete fixing tasks',
      });
    }
    if (!projectId || projectId !== item.projectId) {
      throw new BadRequestException({
        code: 'FIXES_OPEN_ITEM_PROJECT_MISMATCH',
        message: 'The fixing task and exception item must belong to the same project',
      });
    }
    if (item.assignee === 'OWNER') {
      if (actingSessionId) {
        throw new ForbiddenException({
          code: 'FIXES_OPEN_ITEM_WRITER_REFUSED',
          message: 'An OWNER-assigned item must be fixed by the owner, not a coordinating session',
        });
      }
      return;
    }
    if (item.assignee !== 'COORDINATOR') {
      throw new ForbiddenException({
        code: 'FIXES_OPEN_ITEM_ASSIGNEE_INVALID',
        message: 'The exception item has no eligible fixing writer',
      });
    }
    const project = await db.project.findUnique({
      where: { id: item.projectId },
      select: { coordinatorSessionId: true },
    });
    if (!actingSessionId || project?.coordinatorSessionId !== actingSessionId) {
      throw new ForbiddenException({
        code: 'FIXES_OPEN_ITEM_WRITER_REFUSED',
        message: 'A COORDINATOR-assigned item must be fixed from its coordinating session',
      });
    }
  }

  /** The Task row one create DTO turns into. Shared by create and createMany so the two
   *  write paths can never drift on a newly added field. */
  private taskCreateData(
    ownerId: string,
    dto: CreateTaskDto,
    creator: Creator | undefined,
    origin: CreationOrigin | undefined,
    idempotencyKey: string | undefined,
    heldListIds: ReadonlySet<string>,
    /** Migration 0232: what `dto.criterionKey` resolved to, or null when nothing was declared. */
    criterionDeclaration: { criterionDefinitionId: string; criterionRevision: number } | null,
    /** Migration 0615: the fork `resolveTaskFork` checked, or null/absent for a task not forked. */
    fork?: TaskForkColumns | null,
  ): Prisma.TaskUncheckedCreateInput {
    const sessionId = origin?.sessionId;
    return {
      dispatchHold: !!dto.listId && heldListIds.has(dto.listId),
      title: dto.title,
      description: dto.description,
      ownerId,
      // Defaults to the human (user-facing API); the runner path passes the workspace.
      creatorType: creator?.type ?? CreatorType.USER,
      creatorId: creator?.id ?? ownerId,
      creatorSessionId: sessionId,
      idempotencyKey,
      assigneeId: dto.assigneeId,
      listId: dto.listId,
      projectId: dto.projectId,
      fixesOpenItemId: dto.fixesOpenItemId,
      parentTaskId: dto.parentTaskId,
      // §13.2's relation, and the only column here that decides what another task's completion
      // means. Omitted leaves it NULL, which is every task that is not a check of something.
      verifiesTaskId: dto.verifiesTaskId,
      acceptanceCriteria: dto.acceptanceCriteria,
      acceptanceCommand: dto.acceptanceCommand,
      acceptanceExpectedExitCode: dto.acceptanceExpectedExitCode,
      // Omitted stays NULL, which is the runner's own default budget.
      acceptanceTimeoutSeconds: dto.acceptanceTimeoutSeconds,
      // Re-resolve at the shared write builder so the single and batch paths stay total when N18
      // removes the legacy default. Both paths already ran this deterministic check before any
      // ownership or transaction work; this cheap repeat protects future internal call sites too.
      completionCriterion: this.assertCompletionDeclaration(dto),
      completionFenceRevision: TASK_COMPLETION_FENCE_REVISION,
      completionCriterionOverrideReason:
        normaliseTaskCriterionOverrideReason(dto.completionCriterionOverrideReason),
      // Migration 0373: why only the owner can settle it, when the declaration said
      // (`owner-confirmation-reason.ts`). Both already checked to belong to an OWNER_CONFIRMED
      // declaration; undefined leaves them out of the INSERT, as every task before them.
      ownerConfirmationReason: dto.ownerConfirmationReason ?? undefined,
      ownerConfirmationReasonNote:
        normaliseOwnerConfirmationReasonNote(dto.ownerConfirmationReasonNote) ?? undefined,
      // Migration 0232: WHICH stated criterion this work says it serves, as the criterion's stable
      // id plus the revision it carried at this moment. Both or neither — a revision without an id
      // is what a DELETED criterion leaves behind, and writing that pair here would forge it.
      // Undefined rather than null when nothing was declared, so the columns stay out of the
      // INSERT entirely, exactly as every task written before they existed.
      criterionDefinitionId: criterionDeclaration?.criterionDefinitionId,
      criterionRevision: criterionDeclaration?.criterionRevision,
      // SR5's declaration, made with the task: no reason is asked for a task's first statement of
      // what it is (`task-codeless.ts`). Omitted leaves the column default, false.
      codeless: dto.codeless,
      // SR55's five facts, in this INSERT and never again (0615's `task_fork_guard`). Absent on a task
      // that was not forked, so the columns stay out of the statement, as on every task before them.
      ...(fork ?? {}),
      dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
      // Omitted means unscheduled. The `undefined` is what makes that true without a default:
      // Prisma leaves the column out of the INSERT, so the row is born NULL exactly as every task
      // created before this column was born NULL.
      runAt: dto.runAt ? new Date(dto.runAt) : undefined,
      labels: dto.labels ? normalizeTaskLabels(dto.labels) : undefined,
      // The engine pin beside the provider pin (docs/provider-engine-contract.md §1.2), resolved by the
      // door that called this (resolvePins).
      engine: dto.engine,
      provider: dto.provider,
      model: dto.model,
      modelHint: dto.modelHint,
      modelHintReason: dto.modelHintReason,
      autoRunWhenReady: dto.autoRunWhenReady,
      // Omitted leaves the column default, MANUAL — the behaviour every task created before
      // migration 0123 has, and the one that never completes anything on its own.
      completionPolicy: dto.completionPolicy,
      // Where this work was NOTICED (unit L2, migration 0150) — evidence beside `projectId`, never
      // instead of it. Written here and nowhere else: the columns are frozen against UPDATE by
      // `task_provenance_immutable_guard`, so this insert is the only moment they can be set, and
      // the values come from the session rather than from the request (see `resolveOwnedSession`).
      //
      // A create outside any session leaves all four out of the INSERT entirely. That is the user
      // API, and the user is the one principal the scope contract exempts (§4 R1): there is no
      // scope to compare theirs against, so recording one would be recording a fiction. A session
      // that HAS no scope writes an explicit null instead — both are NULL at rest, and the
      // difference is only in what the statement claims to know.
      discoveredFromProjectId: origin?.discoveredFromProjectId,
      triggerEvent: origin?.triggerEvent,
      sourceTaskId: origin?.sourceTaskId,
      sourceSessionId: sessionId,
    };
  }

  /**
   * Every check `createMany` makes before it writes anything, and nothing else.
   *
   * Shared with `previewCreateMany` on purpose. The preview exists to put a batch in front of a
   * human, and a batch that would have been rejected anyway is not a decision worth interrupting
   * someone for — it is a mistake to hand straight back. Two copies of these rules would drift,
   * and the direction they would drift is a card that promises something the write then refuses.
   */
  private async assertBatchValid(ownerId: string, dto: CreateTasksBatchDto) {
    const items = dto.tasks ?? [];
    if (!items.length) throw new BadRequestException('tasks is required');
    if (items.length > TASK_BATCH_CREATE_MAX)
      throw new BadRequestException(`at most ${TASK_BATCH_CREATE_MAX} tasks per batch`);

    items.forEach((item, index) => assertStartWhenShape(item, `tasks[${index}]: `));
    items.forEach((item, index) => {
      const completionCriterion = this.assertCompletionDeclaration({
        ...item,
        verifiesTaskId: item.verifiesTaskId ?? item.verifiesRef ?? null,
      });
      this.assertOwnerConfirmationReasonShape({
        completionCriterion,
        reason: item.ownerConfirmationReason,
        note: item.ownerConfirmationReasonNote,
      }, index);
    });

    const positionByRef = new Map<string, number>();
    items.forEach((item, index) => {
      if (!item.title) throw new BadRequestException(`tasks[${index}]: title is required`);
      // `verification` is the single door's spelling of a pair. This door wires its own items
      // together with refs, and accepting the sub-object here would mean either a second writer or
      // — worse — ignoring it and filing exactly the unpaired subject the pairing rule refuses.
      if (item.verification) {
        throw new BadRequestException(
          `tasks[${index}]: verification is the single-door spelling of a paired subject — on this `
            + 'door an item is paired by a LATER item naming its ref in verifiesRef',
        );
      }
      if (item.ref === undefined) return;
      if (positionByRef.has(item.ref))
        throw new BadRequestException(`tasks[${index}]: duplicate ref "${item.ref}"`);
      positionByRef.set(item.ref, index);
    });
    // Backward-only refs keep the batch acyclic by construction, so — as in create — no cycle
    // check is needed: these tasks are brand new, nothing outside the batch can depend on them.
    items.forEach((item, index) => {
      for (const ref of item.dependsOnRefs ?? []) {
        const position = positionByRef.get(ref);
        if (position === undefined || position >= index)
          throw new BadRequestException(
            `tasks[${index}]: dependsOnRefs "${ref}" must name an earlier task in this batch`,
          );
      }
    });
    // A parent named inside the batch, judged here rather than in assertBatchHierarchy: both
    // sides of the pair are in this request, so the same rules the DB check asks of an existing
    // parent are answerable without a query — and answerable before any row is written, which is
    // what keeps a batch all-or-nothing.
    //
    // Backward-only again, for one more reason than dependsOnRefs has: items are created in
    // order, so an earlier ref is also the only one whose id exists by the time this row is
    // written. That ordering is what makes a cycle unconstructible here, so — unlike `update`,
    // where a parent can be any task in the account — no ancestor walk is needed.
    items.forEach((item, index) => {
      if (item.parentRef === undefined) return;
      if (item.parentTaskId)
        throw new BadRequestException(
          `tasks[${index}]: parentRef and parentTaskId name two different parents — pass one`,
        );
      const position = positionByRef.get(item.parentRef);
      if (position === undefined || position >= index)
        throw new BadRequestException(
          `tasks[${index}]: parentRef "${item.parentRef}" must name an earlier task in this batch`,
        );
      // The shared-project rule, same as assertParentEligible states it for a parent that already
      // exists: a subtask belongs to the whole its parent belongs to. Both sides `?? null`, so
      // "no project" is one value rather than two.
      if ((items[position].projectId ?? null) !== (item.projectId ?? null))
        throw new BadRequestException(
          `tasks[${index}]: a subtask must be in the same project as its parent task — file both ` +
            'under the same project (or neither) before linking them',
        );
    });
    // A subject named inside the batch, judged here for the same reasons parentRef is: both sides
    // are in the request, so every rule `assertVerificationEligible` asks of an existing subject
    // is answerable without a query and before any row is written. Backward-only makes "verifies
    // itself" unconstructible rather than something to check for, and an earlier item is also the
    // only one whose id exists by the time this row is written.
    items.forEach((item, index) => {
      if (item.verifiesRef === undefined) return;
      if (item.verifiesTaskId)
        throw new BadRequestException(
          `tasks[${index}]: verifiesRef and verifiesTaskId name two different subjects — pass one`,
        );
      const position = positionByRef.get(item.verifiesRef);
      if (position === undefined || position >= index)
        throw new BadRequestException(
          `tasks[${index}]: verifiesRef "${item.verifiesRef}" must name an earlier task in this batch`,
        );
      const subject = items[position];
      if (subject.verifiesTaskId || subject.verifiesRef)
        throw new BadRequestException(
          `tasks[${index}]: that task is itself a verification — a check of a check has nothing ` +
            'left to verify',
        );
      if ((subject.projectId ?? null) !== (item.projectId ?? null))
        throw new BadRequestException(
          `tasks[${index}]: a verification must be in the same project as the task it verifies — ` +
            'file both under the same project (or neither) before linking them',
        );
    });

    // Validate every referenced entity before writing anything, once per distinct value.
    const distinct = (values: Array<string | null | undefined>) => [
      ...new Set(values.filter((value): value is string => !!value)),
    ];
    for (const assigneeId of distinct(items.map((item) => item.assigneeId)))
      await this.assertOwnedWorkspace(ownerId, assigneeId);
    for (const listId of distinct(items.map((item) => item.listId)))
      await this.assertOwnedList(ownerId, listId);
    for (const projectId of distinct(items.map((item) => item.projectId)))
      await this.assertOwnedProject(ownerId, projectId);
    const existingPrerequisites = distinct(items.flatMap((item) => item.dependsOnTaskIds ?? []));
    if (existingPrerequisites.length) await this.assertOwnedTasks(ownerId, existingPrerequisites);
    // Each item's engine, provider and model pins, resolved as a single create resolves them — once per
    // distinct spelling, and returned as resolved, which is what every later step reads.
    const pins = new Map<string, Promise<TaskPinWrite>>();
    const resolved: typeof items = [];
    for (const item of items) {
      if (item.engine == null && item.provider == null) {
        resolved.push(item);
        continue;
      }
      const key = JSON.stringify([item.engine ?? null, item.provider ?? null, item.model ?? null]);
      if (!pins.has(key)) pins.set(key, this.resolvePins(ownerId, item, null, true));
      resolved.push({ ...item, ...(await pins.get(key)!) });
    }
    return resolved;
  }

  /**
   * The shape advice for each batch item, against the project that item lands in.
   *
   * Kept out of `assertBatchValid` for the reason `assertBatchHierarchy` is: the two callers know
   * that project at different moments. The write asks after admission; the preview admits nothing
   * and can only pass the items as the caller spelled them. A replayed item is not asked again.
   */
  private assertBatchCriterionShapes(
    items: readonly CreateTaskBatchItemDto[],
    frozen: ReadonlySet<number> = new Set(),
  ): void {
    items.forEach((item, index) => {
      if (frozen.has(index)) return;
      const completionCriterion = resolveTaskCompletionCriterion({
        ...item,
        verifiesTaskId: item.verifiesTaskId ?? item.verifiesRef ?? null,
      });
      this.assertCriterionShape(item, completionCriterion, item.projectId != null);
    });
  }

  /**
   * Every item's parent, judged against the project that item will be in.
   *
   * Per item rather than per distinct value: eligibility is a fact about the pair (parent,
   * project), so two items naming the same parent from different projects are two questions. A
   * batch cannot name one of its own items as a parent — `ref` wires up dependencies only — so
   * every parent here already exists and no cycle can be formed.
   *
   * Kept out of `assertBatchValid` because the two callers need it at different moments: the write
   * runs it inside its transaction under the owner lock, where the answer stays true long enough
   * to be written, while the preview runs it on the plain client because it writes nothing. Both
   * still run it, so a card cannot promise a batch the write would refuse.
   */
  private async assertBatchHierarchy(
    db: Prisma.TransactionClient,
    ownerId: string,
    items: CreateTaskBatchItemDto[],
  ): Promise<void> {
    for (const item of items) {
      if (item.parentTaskId) {
        await this.assertParentEligible(db, ownerId, item.parentTaskId, item.projectId ?? null);
      }
      if (item.verifiesTaskId) {
        await this.assertVerificationEligible(
          db,
          ownerId,
          null,
          item.verifiesTaskId,
          item.projectId ?? null,
        );
      }
    }
  }

  /**
   * What a batch would create, without creating any of it.
   *
   * Building a DAG is the most consequential thing an agent does here and the least visible: the
   * ops are fifty titles, and what actually happens is some number of runs starting within the
   * minute. This deployment has the cautionary case — one session created 43 lists and ~21,500
   * tasks before anybody looked at it — so the number the card leads with is how many of these
   * begin immediately, not how many are written.
   *
   * "Immediately" is the auto-run sweep's own gate, applied here rather than approximated: the
   * task must be unblocked, opted into auto-run, and assigned to a workspace bound to a runner.
   * A task waiting on another item in the same batch is blocked by construction — its prerequisite
   * is brand new and therefore OPEN — so a chain of fifty starts exactly one.
   */
  async previewCreateMany(ownerId: string, dto: CreateTasksBatchDto) {
    const items = await this.assertBatchValid(ownerId, dto);
    await this.assertOwnedAttachments(ownerId, items.flatMap((item) => item.attachmentIds ?? []));
    // By the project each item NAMES: this preview cannot see the project a coordinator's unnamed
    // item would be filed under. That can only make it quieter than the write, never louder — a
    // card is not refused over VERIFICATION advice the write would withhold.
    this.assertBatchCriterionShapes(items);
    // Unlocked: a preview writes nothing, so there is nothing for a lock to protect. It is asked
    // at all so the card cannot promise a batch the write would then refuse.
    await this.assertBatchHierarchy(this.prisma, ownerId, items);
    const assigneeIds = [...new Set(items.map((i) => i.assigneeId).filter((v): v is string => !!v))];
    const externalIds = [...new Set(items.flatMap((i) => i.dependsOnTaskIds ?? []))];
    const listIds = [...new Set(items.map((i) => i.listId).filter((v): v is string => !!v))];
    const projectIds = [...new Set(items.map((i) => i.projectId).filter((v): v is string => !!v))];
    const [assignees, prerequisites, lists, unstartedProjects] = await Promise.all([
      this.prisma.workspace.findMany({
        where: { id: { in: assigneeIds }, ownerId },
        select: { id: true, name: true, ...taskBindingSelect() },
      }),
      this.prisma.task.findMany({
        where: { id: { in: externalIds }, ownerId },
        select: { id: true, status: true },
      }),
      this.prisma.taskList.findMany({
        where: { id: { in: listIds }, ownerId },
        select: { id: true, title: true, paused: true },
      }),
      // The ones NOT started, so a project this read does not find counts as started: the error
      // left is over-reporting, the direction this card is kept on (see below).
      projectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: projectIds }, ownerId, startedAt: null },
            select: { id: true },
          })
        : [],
    ]);
    // Nothing in a project its owner has not started runs by itself: the start card is where
    // its tasks are decided, and pressing it is what releases them — so an item that would start on
    // its own, now or at its runAt, waits for that instead.
    const unstarted = new Set(unstartedProjects.map((p) => p.id));
    // A paused list is out of the sweep entirely (AUTO_RUN_READY_SQL), so nothing landing in one
    // starts however runnable it looks. Without this the card announced runs for a campaign that
    // was explicitly stopped — and `paused` is precisely how someone builds a large campaign
    // before releasing it, so it is the case that matters most.
    const pausedLists = new Set(lists.filter((l) => l.paused).map((l) => l.id));
    const runnerOf = new Map(assignees.map((a) => [a.id, taskBindingRunner(a)]));
    const nameOf = new Map(assignees.map((a) => [a.id, a.name]));
    // The workspaces on Orbit Cloud a startWhen keeps awake while it waits (docs/condition-triggers-design.md §6.2).
    const awake = items.some((i) => i.startWhen)
      ? await this.conditions.keepsAwake(items.filter((i) => i.startWhen && i.assigneeId).map((i) => i.assigneeId!))
      : new Set<string>();
    const statusOf = new Map(prerequisites.map((t) => [t.id, t.status]));

    let startingNow = 0;
    let blocked = 0;
    let needsManualStart = 0;
    let notDispatchable = 0;
    let scheduled = 0;
    let waitingForCondition = 0;
    let awaitingProjectStart = 0;
    let internalEdges = 0;
    let externalEdges = 0;
    const now = Date.now();
    for (const item of items) {
      internalEdges += item.dependsOnRefs?.length ?? 0;
      externalEdges += item.dependsOnTaskIds?.length ?? 0;
      // `CreateTaskBatchItemDto` extends `CreateTaskDto`, so a batch item can carry a schedule,
      // and a schedule is a SECOND trigger with rules of its own (SCHEDULED_DUE_SQL).
      const runAt = item.runAt ? new Date(item.runAt) : null;
      // A prerequisite created by this same batch is OPEN the moment it exists, so anything
      // naming one waits — no need to consult the graph for it.
      const waitsOnBatch = (item.dependsOnRefs?.length ?? 0) > 0;
      const waitsOnExisting = (item.dependsOnTaskIds ?? []).some(
        (id) => statusOf.get(id) !== TaskStatus.DONE,
      );
      // What both sweeps require of a task before they will dispatch it at all.
      const runnable =
        !!item.assigneeId &&
        !!runnerOf.get(item.assigneeId) &&
        !(item.listId && pausedLists.has(item.listId));
      const awaitsStart = !!item.projectId && unstarted.has(item.projectId);
      // A scheduled item is classified by what is ACTUALLY standing between it and a run, in the
      // order the sweep would hit them — not by its schedule alone. The clock is the last of the
      // conditions to be checked, never the first, because `scheduled` is the strongest claim on
      // this card: it says nobody has to do anything and nothing has to finish. An item that is
      // also unassigned, or in a paused list, or waiting on a prerequisite does not meet that
      // description, and filing it under `scheduled` would promise a run that never comes.
      //
      // `autoRunWhenReady` is deliberately not consulted here, and a prerequisite is not required
      // to exist: both are answers to the dependency question, and this trigger is the clock.
      // A startWhen is the same kind of trigger as a runAt (task-start-when.ts), counted by what stands between it
      // and a run in the same order, its condition last.
      if (item.startWhen) {
        if (waitsOnBatch || waitsOnExisting) blocked += 1;
        else if (!runnable) notDispatchable += 1;
        else if (awaitsStart) awaitingProjectStart += 1;
        else waitingForCondition += 1;
        continue;
      }
      if (runAt) {
        if (waitsOnBatch || waitsOnExisting) blocked += 1;
        else if (!runnable) notDispatchable += 1;
        // In place, but the clock is not the last thing left: the owner has to start the project.
        else if (awaitsStart) awaitingProjectStart += 1;
        // Everything is in place and the only thing left is the time.
        else if (runAt.getTime() > now) scheduled += 1;
        // Already due on arrival. Without this branch a batch scheduled for "now" reported fifty
        // tasks that "wait for a person" and then started all fifty within the minute — the same
        // class of wrong as the case below, in the direction the card exists to prevent.
        else startingNow += 1;
        continue;
      }
      // A task with no prerequisites is auto-run only UNDER A PROJECT. The dependency sweep's own
      // predicate skips it — AUTO_RUN_READY_SQL anchors on the task HAVING an edge, satisfied or
      // not — and what starts it instead is the independent-release pass
      // (PROJECT_INDEPENDENT_READY_SQL), which runs on a completion in its project and once a
      // minute on the ready sweep, and is scoped to one project throughout. Filed under no project
      // there is still nothing that would start it, which is most of a batch.
      //
      // Getting this wrong is not a rounding error on the card, in either direction. The roots of
      // a fresh DAG have no prerequisites: outside a project, calling fifty of them "starting now"
      // would promise fifty runs that never come, and inside one, calling them "needs manual
      // start" would have said nothing happens while fifty ran within the minute.
      //
      // Read off the item, so whether the project moves — started and not paused, the switch that
      // decides whether that pass acts at all — is not consulted: a preview writes nothing and this
      // is the one fact about the landing it would need a second read to learn. The residual error
      // is therefore over-reporting under a project that is not started or is paused, which is the
      // safe direction and the one this whole branch exists to keep it on.
      const hasPrerequisites =
        (item.dependsOnRefs?.length ?? 0) + (item.dependsOnTaskIds?.length ?? 0) > 0;
      if (!hasPrerequisites) {
        if (!(item.projectId && item.autoRunWhenReady !== false && runnable)) needsManualStart += 1;
        else if (awaitsStart) awaitingProjectStart += 1;
        else startingNow += 1;
        continue;
      }
      if (waitsOnBatch || waitsOnExisting) {
        blocked += 1;
        continue;
      }
      if (!(item.autoRunWhenReady !== false && runnable)) notDispatchable += 1;
      else if (awaitsStart) awaitingProjectStart += 1;
      else startingNow += 1;
    }
    return {
      taskCount: items.length,
      startingNow,
      blocked,
      // Written and idle: nothing is waiting on them and nothing will start them. Every root of a
      // new DAG lands here, which is why it is named rather than folded into a runnable count.
      needsManualStart,
      // Written but inert: no assignee, no runner behind the assignee, or auto-run switched off.
      // Worth separating from `blocked`, because these do not start when something finishes —
      // they wait for a person, and a batch that is silently all of these did nothing.
      notDispatchable,
      // Ready in every respect except the time: assigned, on a live runner, not held by a paused
      // list, nothing outstanding to wait for. Nobody has to do anything and nothing has to
      // finish — these start on their own, later. An item that is scheduled AND missing one of
      // those is counted by what is actually stopping it, above, because this bucket is a promise
      // that the run will arrive unattended. Named rather than folded into any of the four, all
      // of which would misdescribe it; a client that predates the field ignores it and simply
      // does not count these as starting now, which is the true statement.
      scheduled,
      // Ready in every respect except their startWhen condition: they start once it holds (each item's lines below).
      waitingForCondition,
      // Would start by themselves, now or at their runAt, but in a project its owner has not
      // started: they start with the project. Named for the reason `scheduled` is — "needs a manual
      // start" would say the start releases nothing — and ignored the same way by older clients.
      awaitingProjectStart,
      internalEdges,
      externalEdges,
      lists: lists.map((l) => ({ id: l.id, title: l.title })),
      assignees: [...new Set(items.map((i) => i.assigneeId))]
        .filter((id): id is string => !!id)
        .map((id) => ({ id, name: nameOf.get(id) ?? id, hasRunner: !!runnerOf.get(id) })),
      tasks: items.slice(0, DAG_PREVIEW_TITLES).map((item) => ({
        title: item.title,
        listId: item.listId ?? null,
        dependsOnRefs: item.dependsOnRefs ?? [],
        dependsOnTaskIds: item.dependsOnTaskIds ?? [],
        ref: item.ref ?? null,
        // The card's Starts when, Today and If never (docs/mocks/condition-triggers frame 2), on an item with one.
        ...(item.startWhen
          ? {
              startWhen: startWhenCardLines(
                item.startWhen,
                item.assigneeId ? nameOf.get(item.assigneeId) ?? null : null,
                !!item.assigneeId && awake.has(item.assigneeId),
              ),
            }
          : {}),
      })),
      // The card shows a window, not the whole batch: fifty rows is not something a person reads
      // before clicking, and the counts above are the decision.
      titlesTruncated: Math.max(0, items.length - DAG_PREVIEW_TITLES),
    };
  }

  /**
   * Create several tasks in one call, all-or-nothing. An item may carry a `ref` and later items
   * may list it in `dependsOnRefs`, so a whole dependency chain lands in a single round-trip
   * instead of one create per node (previously the only way to build one, since each edge needs
   * the id the previous call returned). Returns the created tasks in input order, echoing `ref`.
   * `credential` is the user door's, as on `create`.
   */
  async createMany(
    ownerId: string,
    dto: CreateTasksBatchDto,
    creator?: Creator,
    creatorSessionId?: string,
    credential?: AuthCredential,
  ) {
    await this.assertVerifierCreateHasCard(ownerId, TASK_BATCH_CARD_TOOL, dto.tasks, creatorSessionId);
    return this.writeBatch(ownerId, dto, creator, creatorSessionId, credential);
  }

  private async writeBatch(
    ownerId: string,
    dto: CreateTasksBatchDto,
    creator?: Creator,
    creatorSessionId?: string,
    credential?: AuthCredential,
  ) {
    // `dryRun: false` is what makes this a narrowing rather than a cast: the one branch below that
    // returns a preview instead of rows is the branch this call has just switched off, so the
    // callers of `createMany` keep the return type they have always had and the preview has a door
    // of its own (`previewPlan`).
    const written = await this.createManyPass(
      ownerId, { ...dto, dryRun: false }, creator, creatorSessionId, credential,
    );
    return written as Exclude<typeof written, PlanPreviewBody>;
  }

  /**
   * Unit L7: judge a plan and write none of it.
   *
   * The same call as `createMany`, taken to the same point and stopped there — not a second
   * validator. A preview implemented separately is a preview that drifts, and the drift always
   * goes one way: it promises a plan the write then refuses.
   */
  async previewPlan(
    ownerId: string,
    dto: CreateTasksBatchDto,
    creator?: Creator,
    creatorSessionId?: string,
  ): Promise<PlanPreviewBody> {
    return await this.createManyPass(
      ownerId, { ...dto, dryRun: true }, creator, creatorSessionId,
    ) as PlanPreviewBody;
  }

  private async createManyPass(
    ownerId: string,
    dto: CreateTasksBatchDto,
    creator?: Creator,
    creatorSessionId?: string,
    credential?: AuthCredential,
  ) {
    const validated = await this.assertBatchValid(ownerId, dto);
    // Unit L7. Read once, here, because it changes three things further down and they have to
    // agree: nothing is declared, the preflight reports instead of throwing, and the call returns
    // before the transaction opens.
    const dryRun = dto.dryRun === true;
    const origin = await this.resolveOwnedSession(ownerId, creatorSessionId);
    const sessionId = origin?.sessionId;
    // One turn for the whole batch (see create): the same key that collapses a re-run of a single
    // create collapses a re-run of a batch, item by item, without merging distinct items. A caller's
    // key for the batch stands in for the turn, each item keyed by its position (`callerKeyTurnSlot`);
    // a key on an item would be a second answer to "is this the same write", so it is refused.
    const callerKey = normaliseCallerIdempotencyKey(dto.idempotencyKey);
    const keyedItem = validated.findIndex((item) => item.idempotencyKey !== undefined && item.idempotencyKey !== null);
    if (keyedItem >= 0) {
      throw new BadRequestException(
        `tasks[${keyedItem}].idempotencyKey: a batch is keyed as a whole — send idempotencyKey beside tasks, not on an item`,
      );
    }
    const turnId = !callerKey && sessionId ? await this.currentTurnId(sessionId) : undefined;
    // WINNER FIRST, exactly as `create` is and for the same reason (§3 SC4): an item this turn
    // already committed is looked up, never re-decided. A batch re-run after a rotation would
    // otherwise be refused on the items it already wrote, leaving a caller that cannot find rows it
    // successfully created — and one whose session has drifted to another project would be admitted
    // for that project and then handed the rows from the first.
    //
    // Read outside the transaction, and read AGAIN inside it: this pass decides what still has to
    // be ADMITTED, and the find-or-create below decides what is actually written. A winner that
    // appears in between is simply found by the second read; the item was admitted, so nothing it
    // was allowed to do has been lost.
    // One descriptor per item, built once and used by every question asked about it: the pre-read
    // below, the find-or-create inside the transaction, and the P2002 reconstruction after it.
    const batchWriteOf = (item: CreateTaskBatchItemDto, index: number): IdempotentTaskWrite | undefined =>
      callerKey || (sessionId && turnId)
        ? {
            operation: 'CREATE_TASK',
            sessionId: sessionId ?? null,
            turnId: callerKey ? callerKeyTurnSlot(ownerId, callerKey, index) : turnId!,
            callerKeyed: callerKey !== undefined,
            title: item.title,
            description: item.description,
            acceptanceCommand: item.acceptanceCommand,
            acceptanceExpectedExitCode: item.acceptanceExpectedExitCode,
            completionCriterion: item.completionCriterion,
            completionCriterionOverrideReason: item.completionCriterionOverrideReason,
            fixesOpenItemId: item.fixesOpenItemId,
          }
        : undefined;
    const replayed = await Promise.all(validated.map(async (item, index) => {
      const write = batchWriteOf(item, index);
      return write ? await this.idempotencyWinner(this.prisma, ownerId, write) : null;
    }));
    await this.assertOwnedAttachments(
      ownerId,
      validated.flatMap((item, index) => replayed[index] ? [] : (item.attachmentIds ?? [])),
    );
    // Unit L3 §4, once for the whole batch and BEFORE the transaction: every item that is not a
    // replay is admitted and bound, or none is written. An item refused mid-transaction would be a
    // batch that took the owner lock and rolled back; admitted here, a refusal costs no row and no
    // lock (AC2).
    const scopeWrites: ScopeWriteInput[] = validated.map((item) => ({
      operation: 'CREATE_TASK',
      taskId: null,
      requestedProjectId: item.projectId === undefined ? undefined : (item.projectId ?? null),
      currentProjectId: null,
      scopeToken: item.scopeToken,
    }));
    const fresh = scopeWrites.filter((_, index) => !replayed[index]);
    const scopeWorld = await this.projectScopeWorld(this.prisma, ownerId, creatorSessionId, fresh);
    const scopeFences: Array<ScopeWriteInput & { boundProjectId: string | null }> = [];
    // Unit L4: one moment for the whole batch, outside the retry closure — a second attempt spends
    // the same approvals under the same expiry rather than fresher ones.
    const now = new Date();
    // Unit L4: every item's full identity, with each ref resolved to the identity of the item it
    // names. Computed over the batch as given, because the fields an approval binds — the plan, the
    // structure, the execution identity and the source evidence — are not what the scope binding
    // changes; that decides only WHICH project the write lands in, which the crossing states
    // separately as its two ends.
    const identities = this.handoffIdentities(validated, origin);
    const spends = new Map<number, HandoffSpend>();
    // Which items this call is NOT writing. A replayed winner is a frozen fact from here on: it is
    // returned, it can be named by a later item's ref, and it is judged by nothing — re-judging a
    // committed row against a world that has moved would turn a lost response into a refusal of
    // work that already exists (§3 SC4).
    const frozen = new Set<number>();
    const items: CreateTaskBatchItemDto[] = [];
    for (const [index, item] of validated.entries()) {
      const winner = replayed[index];
      if (winner) {
        this.auditReplayedProject(winner, item.projectId);
        frozen.add(index);
        // Pinned to the row that already exists, so the item this batch carries and the row the
        // transaction finds cannot describe two different projects.
        items.push((item.projectId ?? null) === (winner.projectId ?? null)
          ? item
          : { ...item, projectId: winner.projectId ?? undefined });
        continue;
      }
      const crossing = this.declaredCrossing(
        ownerId, item, identities[index], scopeWorld.scope, creatorSessionId,
      );
      const admitted = await this.admitDeclaredWrite(
        ownerId, scopeWorld, scopeWrites[index], crossing, now, { declare: !dryRun },
      );
      if (admitted.spend) spends.set(index, admitted.spend);
      // Copied AFTER the admission, so the fence carries the operation and the answer this item was
      // admitted under: re-deciding a declared crossing as an undeclared one would refuse at R7.
      scopeFences.push({ ...scopeWrites[index], boundProjectId: admitted.projectId });
      items.push((item.projectId ?? null) === admitted.projectId
        ? item
        : { ...item, projectId: admitted.projectId ?? undefined });
    }
    // Every fresh item gets the same link validation as the single-create door. Replayed winners
    // are frozen facts and are deliberately not re-judged.
    for (const [index, item] of items.entries()) {
      if (frozen.has(index)) continue;
      await this.assertFixesOpenItem(
        this.prisma, ownerId, item.projectId, item.fixesOpenItemId, creatorSessionId,
      );
    }
    // SR55, per item and over the project each was admitted into, like the link check above. A
    // replayed item's row already carries whatever fork it was written with.
    const forkColumns = new Map<number, TaskForkColumns>();
    for (const [index, item] of items.entries()) {
      if (frozen.has(index)) continue;
      const fork = await resolveTaskFork(this.prisma, ownerId, creatorSessionId, item, index);
      if (fork) forkColumns.set(index, fork);
    }
    // Item by item, over the project each one was ADMITTED into, and above the dry run for the
    // same reason the bound below is. A frozen item is a replay whose row already exists:
    // re-judging it could only refuse a write that already happened.
    this.assertBatchCriterionShapes(items, frozen);
    items.forEach((item, index) => {
      if (frozen.has(index)) return;
      this.assertCriterionHasAProject(
        item.completionCriterion, item.verifiesTaskId ?? item.verifiesRef ?? null, item.projectId,
        sessionId, index,
      );
    });
    // Owner rulings R1, R2, per item over the project each was admitted into and above the dry run, so a
    // preview is refused where the write would be: a model pin without Auto.
    for (const [index, item] of items.entries()) {
      if (frozen.has(index)) continue;
      await this.assertPinnedModelHasAuto(ownerId, {
        projectId: item.projectId ?? null,
        assigneeId: item.assigneeId ?? null,
        engine: item.engine ?? null,
        provider: item.provider ?? null,
        model: item.model ?? null,
      }, { itemIndex: index }, `tasks[${index}]: `);
    }
    // Unit T6, over the items this call would WRITE: a replay is frozen and is not re-charged to
    // today's allowance, since the attempt that wrote it already paid for it.
    //
    // Above the dry run rather than beside the preflight's findings, so a preview is refused
    // exactly where the real call would be. A preview that answered "this plan lands here" for a
    // plan the write refuses is the one thing a preview must not do.
    await this.assertTaskOpeningAuthorized(
      ownerId,
      creatorSessionId,
      items.filter((_, index) => !frozen.has(index)),
    );
    // Migration 0232, per item and over the projects the items were ADMITTED into. A frozen item
    // is a replay: its row exists and is not rewritten, so re-resolving its declaration could only
    // refuse a write that already happened. Above the dry run for the same reason the bound above
    // is — a preview that answered "this plan lands here" for a plan the write refuses is the one
    // thing a preview must not do.
    const criterionDeclarations = await this.resolveCriterionDeclarations(
      ownerId, items.map((item, index) => (frozen.has(index) ? {} : item)),
    );
    // Item by item over the same projects and the criteria just resolved, and above the dry run
    // for the reason the two checks above are. One item handed to the owner refuses the batch.
    await this.assertOwnerConfirmationDelegated(
      ownerId,
      creatorSessionId,
      items.flatMap((item, index) => (frozen.has(index) ? [] : [{
        itemIndex: index,
        completionCriterion: item.completionCriterion,
        projectId: item.projectId,
        criterionDefinitionId: criterionDeclarations.get(index)?.criterionDefinitionId,
        ownerConfirmationReason: item.ownerConfirmationReason ?? null,
      }])),
    );
    // Unit L4: the plan, judged whole and before the transaction. Every dimension, every item, all
    // findings at once — and nothing written if any of them refuses (AC5).
    // A dry run always preflights. `planNeedsPreflight` is false for the owner's own writes (§4 R1
    // puts them outside the contract and AC5 promises they pay nothing for it) — but a preview is
    // being asked FOR the answer, and "where would these fifty tasks land" is the part of it a user
    // needs most. Paying for the read is the whole request here rather than an overhead on it.
    const preflighting = dryRun || this.planNeedsPreflight(scopeWorld);
    const referencedTasks = preflighting ? await this.referencedTaskFacts(ownerId, items) : {};
    const dependencyCrossings: DependencyCrossings = preflighting
      ? await this.resolveDependencyCrossings(
          ownerId, items, identities, referencedTasks, scopeWorld, creatorSessionId, now, frozen,
        )
      : { answers: {}, edges: [] };
    const planAdmission = preflighting
      ? await this.assertPlanPreflight(
          ownerId, items, scopeWorld, referencedTasks, dependencyCrossings.answers, frozen,
          { throwOnRefusal: !dryRun },
        )
      : null;
    // Unit L7: judged, and not written. Before the transaction, before the locks — the same place
    // a refused plan stops, so a preview costs exactly what a refusal costs and no row either way.
    if (dryRun) return planPreviewBody(planAdmission!.findings, planAdmission!.facts);

    // The pairing rule, for the write that asked for no plan judgement. Every agent write preflights
    // (§4 R1 keeps only the owner outside it) and has already been answered in the plan's own
    // vocabulary — PLAN_VERIFICATION_SUBJECT_UNPAIRED, among every other finding. What is left is
    // the owner's write, refused here in the single door's words rather than in a plan's, and still
    // before the transaction: a refused batch costs no row and no lock (AC5).
    items.forEach((item, index) => {
      if (frozen.has(index)) return;
      const unpaired = verificationSubjectNeedsVerifierRefusal(item, items);
      if (unpaired) throw new BadRequestException({ ...unpaired, itemIndex: index });
    });

    // Only parents that already exist. A parentRef points at a row this very transaction writes,
    // which no other request can see — let alone move into another project — so there is nothing
    // for the lock or the DB check below to protect; its rules were settled in assertBatchValid,
    // where both sides of the pair were in the request.
    const hasParents = items.some((item) => !!item.parentTaskId || !!item.verifiesTaskId);
    // §13.6 SU7. A batch whose only cross-row work is a supersession took NO owner lock: each item
    // read `existing` on its own, two concurrent runs of one turn could both miss it, and the loser
    // surfaced a raw P2002 instead of the replay contract below. Several predecessors made it worse
    // — they were locked in item order, so two batches naming the same pair in opposite orders
    // deadlocked on the task rows. Folding it into the SAME owner lock the other two take gives one
    // serialization point and one order for all three.
    const hasSupersessions = items.some((item) => !!item.supersedesTaskId);
    const heldListIds = await this.pausedListIds(ownerId, items.map((item) => item.listId));
    // Retried whole, exactly as `create` is and for the same reason: PostgreSQL aborts a deadlock
    // victim's transaction entirely, so the only correct response is to run all of it again from a
    // new snapshot. Everything a retry must not re-derive is already outside the closure — the
    // validated `items`, the session, the turn the idempotency keys are built from, and the held
    // list ids — so a second attempt writes the same batch rather than a second one, and the
    // find-or-create by key inside makes an attempt that half-committed impossible to double up on
    // even in principle. `idByRef` and `rows` are rebuilt per attempt, because they name rows an
    // aborted attempt no longer has.
    const created = await withTransactionRetry(this.prisma, async (tx) => {
      // Same owner lock as create: the tasks and their edges must become visible together, or a
      // concurrent reverse-edge write could see a task before its prerequisites and close a cycle.
      // A batch naming parents takes it for the matching reason — each parent's project is read
      // here and relied on by the rows written next.
      //
      // Taken unconditionally, unlike `create`: a batch writes several `task` rows in item order,
      // which is not an order any other writer can be expected to share, and rank 10 of the
      // canonical order (lock-order.ts, I1) is what keeps two multi-row Task writes from taking
      // the same rows in opposite orders.
      await this.lockDependencyGraph(tx, ownerId);
      // Unit L4, rank 15: the workspaces and providers this plan was admitted against, taken before
      // the lists and sessions below and before anything is written.
      if (planAdmission) {
        await this.lockPlanExecutionIdentity(
          tx, ownerId, planAdmission.workspaceIds, planAdmission.providerSlugs,
        );
      }
      // Rank 20 and 30, in one ordered statement each and before the first Task/FK write: every
      // list this batch files into, the Session that created it, and — when items retire
      // predecessors — the creator Sessions of those predecessor rows, which this transaction
      // writes a second time. All are locks the row writes would otherwise take one at a time,
      // interleaved with the Task writes (I2).
      await lockTaskLists(tx, items.map((item) => item.listId));
      await this.preLockCreatorSessions(
        tx,
        ownerId,
        [sessionId],
        items.map((item) => item.supersedesTaskId),
      );
      // Rank 40, and the project prelock `create` takes, for the same reason and in the same
      // order: the task INSERT and the predecessor's retirement both reach
      // `project_acceptance_reopen`, which takes the PROJECT row, and the Coordinator holds
      // project-then-task. Sorted by UUID (§8.6 LO2), so two batches touching the same two
      // projects in opposite item orders cannot make a cycle.
      const supersessionProjectIds = hasSupersessions
        ? [...new Set(items
            .filter((item) => item.supersedesTaskId)
            .map((item) => item.projectId)
            .filter((projectId): projectId is string => !!projectId))].sort()
        : [];
      // Unit L3, rank 40 and for the same reason the supersession pre-lock is: the scope every
      // fresh item was admitted under, re-locked and re-read, so a rotation that commits between
      // the admission and this transaction refuses the whole batch rather than being written past.
      // Both sets are taken here in ONE sorted pass, so the loop below re-locks rows this
      // transaction already holds instead of reaching backwards for a smaller id.
      await this.refenceProjectScope(
        tx, ownerId, creatorSessionId, scopeWorld, scopeFences,
        // As in `create`, and for the same three reasons: what each fresh item is bound to, the
        // scope a declared crossing derives its authority from, and the far end of every edge.
        // Frozen items are deliberately absent — they were written by an earlier attempt and this
        // transaction neither re-judges nor re-writes them.
        [
          ...items.filter((_, index) => !frozen.has(index)).map((item) => item.projectId),
          scopeWorld.scope?.projectId,
          ...dependencyCrossings.edges.map((edge) => edge.authority.toProjectId),
          ...supersessionProjectIds,
        ],
      );
      for (const projectId of supersessionProjectIds) {
        await tx.$queryRaw`
          SELECT 1 FROM "project" WHERE "id" = ${projectId}::uuid FOR NO KEY UPDATE`;
      }
      // Under the lock, and before the first row: a batch is all-or-nothing, so an ineligible
      // parent in item 40 must not leave items 1-39 written.
      if (hasParents) await this.assertBatchHierarchy(tx, ownerId, items);
      // Unit L4: everything the preflight decided on, re-read under the locks now held — a reopen,
      // a soft-deleted workspace, a disabled provider or a lowered budget between the admission and
      // here refuses the whole batch rather than being written past.
      if (planAdmission) await this.assertPlanAuthorityUnchanged(tx, ownerId, planAdmission.snapshot);
      // And the crossings again, under a lock on the prerequisites (rank 50, sorted). The preflight
      // read their projects without one, and a move takes a mode that read does not conflict with —
      // so an edge that was inside one project when the plan was judged can be a crossing by the
      // time it is written.
      await this.assertDependencyCrossingsAtEffect(tx, ownerId, dependencyCrossings.edges, now);
      // Unit L4: every yes this batch spends, collected as the rows are written and applied in one
      // sorted pass at the end (see `spendAll`).
      const handoffSpends: Array<{ authority: HandoffAuthority; handoffId: string; taskId: string }> = [];
      const idByRef = new Map<string, string>();
      const rows: Array<Task & { ref?: string }> = [];
      // The rows this attempt inserted, as distinct from the ones a replay or a within-batch
      // duplicate found: only a write this call made is recorded as its credential's.
      const insertedIds: string[] = [];
      for (const [index, item] of items.entries()) {
        // find-or-create by the item's key: a re-run's items already exist (committed by the first
        // run), and a within-batch duplicate resolves to the row this same transaction just wrote.
        // A ref pointing at a collapsed item therefore resolves to the surviving task's id.
        const itemWrite = batchWriteOf(item, index);
        const idempotencyKey = itemWrite ? this.taskIdempotencyKey(itemWrite) : undefined;
        const existing = itemWrite
          ? await this.idempotencyWinner(tx, ownerId, itemWrite)
          : null;
        // A parentRef names an item of this same batch, so the id it stands for only exists now.
        // Resolved into the field an already-existing parent would have used, so one write path
        // serves both and nothing downstream has to know which spelling the caller used.
        // Non-null: every parentRef was proven to belong to an earlier, already-created item.
        // A parentRef or a verifiesRef names an item of this same batch, so the id it stands for
        // only exists now. Both are resolved into the field an already-existing link would have
        // used, so one write path serves either spelling and nothing downstream has to know which
        // the caller passed. Non-null: both were proven to belong to earlier, already-created
        // items.
        const row =
          item.parentRef === undefined && item.verifiesRef === undefined
            ? item
            : {
                ...item,
                ...(item.parentRef === undefined
                  ? {}
                  : { parentTaskId: idByRef.get(item.parentRef)! }),
                ...(item.verifiesRef === undefined
                  ? {}
                  : { verifiesTaskId: idByRef.get(item.verifiesRef)! }),
              };
        const task =
          existing ??
          (await tx.task.create({
            data: this.taskCreateData(
              ownerId,
              row,
              creator,
              origin,
              idempotencyKey,
              heldListIds,
              criterionDeclarations.get(index) ?? null,
              forkColumns.get(index) ?? null,
            ),
          }));
        if (!existing) {
          insertedIds.push(task.id);
          // Its startWhen, in this transaction, as the single door writes one (task-start-when.ts).
          if (item.startWhen) {
            await writeStartWhen(tx, this.conditions, {
              ownerId, taskId: task.id, workspaceId: task.assigneeId!, startWhen: item.startWhen,
              createdFromSessionId: origin?.sessionId ?? null, approvedAt: new Date(),
            });
          }
          await this.assertFixesOpenItem(
            tx, ownerId, task.projectId, item.fixesOpenItemId, creatorSessionId, true,
          );
        }
        if (!existing) await this.copyAttachmentsToTask(tx, ownerId, task.id, item.attachmentIds);
        // Unit L4's `APPLY`, for an item this call actually created: a replay found the row the
        // first run wrote, and that run already spent the approval on it.
        const spend = spends.get(index);
        if (!existing && spend) handoffSpends.push({ ...spend, taskId: task.id });
        if (!existing) {
          for (const edge of dependencyCrossings.edges) {
            if (edge.index === index && edge.handoffId) {
              handoffSpends.push({
                authority: edge.authority,
                handoffId: edge.handoffId,
                taskId: task.id,
              });
            }
          }
        }
        if (item.ref !== undefined) idByRef.set(item.ref, task.id);
        const dependsOnTaskIds = [
          ...new Set([
            ...(item.dependsOnTaskIds ?? []),
            // Non-null: every ref was proven to belong to an earlier, already-created item above.
            ...(item.dependsOnRefs ?? []).map((ref) => idByRef.get(ref)!),
          ]),
        ];
        // Only a newly created task needs its edges; an existing one already carries them from the
        // first run, and re-inserting would collide on the (taskId, dependsOnTaskId) unique index.
        if (!existing && dependsOnTaskIds.length)
          await tx.taskDependency.createMany({
            data: dependsOnTaskIds.map((dependsOnTaskId) => ({
              taskId: task.id,
              dependsOnTaskId,
              ...(item.waitForUpstream !== undefined ? { waitForUpstream: item.waitForUpstream } : {}),
            })),
          });
        // §13.6 SU7 in a batch, and only for a task this call actually created: a re-delivered
        // turn resolved `existing` to the row the first run wrote, and that run already linked the
        // predecessor. Attempting it again would hit the CAS and turn an idempotent re-run into a
        // conflict about a link this very batch established.
        if (item.supersedesTaskId) {
          if (existing) {
            // SU7-c, and a batch is all-or-nothing: a refusal here rolls back every item, which is
            // the only honest answer when one of them claimed a replacement that is not recorded.
            await this.assertSupersessionAlreadyRecorded(
              tx, ownerId, item.supersedesTaskId, task.id,
            );
          } else {
            await this.linkSupersededBy(
              tx, ownerId, item.supersedesTaskId,
              { id: task.id, projectId: task.projectId }, new Date(),
            );
          }
        }
        rows.push(item.ref === undefined ? task : { ...task, ref: item.ref });
      }
      await this.handoffs.spendAll(tx, handoffSpends, now);
      await this.recordTasksCreated(tx, ownerId, credential, insertedIds);
      return rows;
    }, this.transientWriteRetry('tasks.createMany')).catch(async (e) => {
      // §13.1 AG6's activation guard, FIRST and for the same reason `create` puts it first: 0132
      // refuses a child whose arrival would hand a RUNNING parent's completion to its subtasks, and
      // that refusal is about the request rather than about losing a race. Ahead of the idempotency
      // replay because a refused batch wrote nothing — there is no winner to reconstruct, and the
      // replay below would throw a misleading "cannot all be identified" over a plain 409.
      //
      // Outside the retry, not inside it: the guard raises `lock_not_available`, which
      // `classifyTransactionError` deliberately does not call transient — it is a control-flow
      // signal a path handles itself, and re-running the transaction would spend four attempts
      // re-earning the same correct refusal.
      const fenced = taskFenceConflictMessage(e);
      if (fenced) throw new ConflictException(fenced);
      // The concurrent half of SU7-c. Two runs of one turn can both miss `existing` and race to the
      // same idempotency key; the loser's whole transaction rolls back, so any link it was about to
      // write does not exist. Re-checking the winner's rows turns that into either a clean
      // idempotent answer or a typed 409 — never a batch that reports success over a supersession
      // nobody recorded. Read AFTER the rollback, deliberately: the winner is the only authority.
      //
      // EVERY shape of batch, not only one claiming a supersession. Gating this on
      // `hasSupersessions` left the ordinary batch's concurrent path with no winner authority at
      // all: it fell through to `translateProjectFk` and surfaced the index as an error, so the one
      // shape the caller could actually retry safely was the one that got told to give up. A single
      // create and a batch now answer a lost index the same way — with the winner, validated.
      if (this.isDuplicateKey(e)) {
        // Rebuilt in INPUT ORDER, with each item's `ref` echoed, because this returns in place of
        // the batch's own result and a caller wiring refs to ids cannot tell the two apart. Every
        // item is reconstructed, not only the ones claiming a supersession: a partial answer would
        // be a batch that reported some of what it was asked for.
        //
        // Resolved as a SET before anything is returned or asserted: all of them, or none. A batch
        // is all-or-nothing on the way in, and reporting it item by item on the way out would let a
        // half-identified batch answer half-successfully.
        const winners: Array<Task | null> = [];
        for (const [index, item] of items.entries()) {
          // Same validator as everywhere else. This is the batch's own concurrent path, and it read
          // rows back on the index alone — so a forged or foreign row under one item's key was
          // returned to the caller as that item's result. A mismatch throws from in here, which is
          // the typed 409 this whole branch owes the caller.
          const write = batchWriteOf(item, index);
          winners.push(write ? await this.idempotencyWinner(this.prisma, ownerId, write) : null);
        }
        // Nothing of this batch is under any of its keys, so the index that fired was not ours —
        // a project FK, a supersession guard, some other unique constraint. Say what it actually
        // was rather than inventing a replay that did not happen.
        if (winners.every((winner) => winner === null)) {
          throw await this.translateProjectFk(e, ownerId, items.map((item) => item.projectId));
        }
        if (winners.some((winner) => winner === null)) {
          // Some items are on disk under their keys and some are not. Whatever happened, it was not
          // this batch running twice — and this call's own transaction has already rolled back, so
          // nothing here is a claim about rows that exist.
          throw new ConflictException(
            'this batch lost a concurrent create and the winning tasks cannot all be identified — '
              + 'nothing from this call was written; retry',
          );
        }
        const replayed: Array<Task & { ref?: string }> = [];
        for (const [at, item] of items.entries()) {
          const winner = winners[at]!;
          if (item.supersedesTaskId) {
            // SU7-c: the winner's rows are the only authority on whether the link happened. A
            // mismatch throws, and since this whole batch has already rolled back, throwing leaves
            // the database exactly as the winner left it.
            await this.assertSupersessionAlreadyRecorded(
              this.prisma, ownerId, item.supersedesTaskId, winner.id,
            );
          }
          replayed.push(item.ref === undefined ? winner : { ...winner, ref: item.ref });
        }
        return replayed;
      }
      // A batch is all-or-nothing, so one item's project vanishing mid-write fails the whole call —
      // and it should say so in the language of the request, not as a 500 (see translateProjectFk).
      // Reached only once the retry loop is done with the error: a transient conflict never gets
      // here on an attempt that has another one coming.
      throw await this.translateProjectFk(e, ownerId, items.map((item) => item.projectId));
    });
    // As create: the input files copied onto the new tasks are rows of the account's stored usage.
    if (items.some((item) => item.attachmentIds?.length)) await flagDriveUsage(this.prisma, [ownerId]);
    // Same as create: rows arriving under a parent, or pointed at one, are a change to what that
    // parent's status is allowed to claim. Seeded from the links rather than from the new rows —
    // the parents and subjects are what get recomputed, and half of them are in this batch.
    const touched = [
      ...created.flatMap((task) =>
        [task.parentTaskId, task.verifiesTaskId].filter((id): id is string => !!id),
      ),
      // Same reason as create: each predecessor this batch retired has a parent and a subject whose
      // answers moved.
      ...items.map((item) => item.supersedesTaskId).filter((id): id is string => !!id),
    ];
    if (touched.length) {
      await this.recomputeAggregates(ownerId, touched).catch((e) =>
        this.logger.warn(`aggregation after batch create failed: ${e?.message ?? e}`),
      );
    }
    const predecessors = items
      .map((item) => item.supersedesTaskId)
      .filter((id): id is string => !!id);
    await this.publishAffectedTaskRows(
      ownerId,
      [
        ...created.map((task) => task.id),
        ...created.map((task) => task.parentTaskId),
        ...predecessors,
      ],
      [...created.map((task) => task.verifiesTaskId), ...predecessors],
    );
    // A batch usually leaves its projects further from settled, not closer. It is delivered all
    // the same: the predecessors it retired are terminal rows it just committed, and whether the
    // remaining set is closed is the producer's question to answer from the rows, not this
    // caller's to guess from the shape of its own write.
    await this.deliverSettledProjects(created.map((task) => task.projectId));
    // Each startWhen's Orbit Cloud runner, woken now, as the single create does.
    const waking = new Set(items.flatMap((item) => (item.startWhen && item.assigneeId ? [item.assigneeId] : [])));
    for (const workspaceId of waking) await this.conditions.wakeWorkspaceRunner(workspaceId);
    return created;
  }

  /**
   * The originating session, if it exists under this owner, and what it says about where the work
   * being filed was NOTICED (unit L2, contract §2).
   *
   * One query, not two: the same row that answers "is this session yours" also carries the task it
   * was executing and the project it coordinates, and those are precisely the provenance columns.
   * Splitting it would add a round trip to every in-session create for facts already in hand.
   *
   * Everything here is SERVER-DERIVED, and that is the whole value of it. The incident these
   * columns exist for is a coordinator session filing work into a project it does not coordinate;
   * a `discoveredFromProjectId` the caller supplied would simply have said the target project, and
   * the row would be as indistinguishable from a deliberate one as it is today. Nothing in the
   * request can reach these columns.
   */
  private async resolveOwnedSession(
    ownerId: string,
    sessionId?: string,
  ): Promise<CreationOrigin | undefined> {
    if (!sessionId) return undefined;
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId },
      select: {
        id: true,
        taskId: true,
        task: { select: { projectId: true } },
        coordinatorForProject: { select: { id: true } },
      },
    });
    if (!session) return undefined;
    return {
      sessionId: session.id,
      sourceTaskId: session.taskId,
      // The scope the writer was acting under, in the order the contract derives it: the project
      // this session coordinates, or failing that the project of the task it is executing. A
      // session that is neither leaves it null rather than guessing — "I could not tell" and "it
      // came from nowhere" are the same fact here, and inventing one would be the beginning of
      // reading this column as authority.
      discoveredFromProjectId:
        session.coordinatorForProject?.id ?? session.task?.projectId ?? null,
      triggerEvent: session.coordinatorForProject
        ? 'coordinator.session_filed'
        : session.taskId
          ? 'task.session_filed'
          : 'agent.session_filed',
    };
  }

  /**
   * Unit L3: the coordination scope this write is being made UNDER, derived from the session row.
   *
   * The client never names it. The reverse lookup through `project.coordinator_session_id` is the
   * whole derivation for a coordinator, and a task-bound run takes the project of the task it is
   * executing — both are columns the server owns, and both are re-read on EVERY write rather than
   * cached, which is what makes a rotation, a restart and a takeover produce the same answer
   * without anything having to notice that one happened (AC3).
   *
   * Not to be confused with the provenance `resolveOwnedSession` computes. That records where the
   * work was NOTICED and §3 SC7 forbids any gate from reading it; this is the authority, and it is
   * derived here a second time on purpose so that "evidence" and "authority" never share a value.
   *
   * The generation comes from `project_runtime.coordinator_generation` — the counter a rotation
   * advances — so a presented token can be compared against both halves of the pair at once.
   */
  private async deriveProjectScope(
    db: ScopeReadClient,
    ownerId: string,
    sessionId?: string,
  ): Promise<DerivedScope | null> {
    if (!sessionId) return null;
    const session = await db.session.findFirst({
      where: { id: sessionId, ownerId },
      select: {
        coordinatorForProject: { select: { id: true } },
        // Unit T3's one-shot judgment session, which is coordinated for a project without being
        // the conversation `project.coordinator_session_id` points at — that pointer is the
        // conversation a PERSON opened, and a judgment deliberately never takes it. Without this
        // arm a judgment session derives no scope at all, so R5 refuses every task it files into
        // the project it was woken for, and unit T6's bounded `OPEN_TASK` would be a bound on
        // something nothing could do.
        //
        // Filtered to `SESSION_OPENED`, which is what "the wake this session was opened for"
        // means since 0243: a fact DELIVERED to a standing coordinator names that conversation too,
        // and that one is not what grants scope — the conversation already has its own through
        // `coordinatorForProject`, and reading a delivered fact here would let a message decide
        // authority.
        coordinatorWakes: {
          where: { status: 'SESSION_OPENED' }, select: { projectId: true }, take: 1,
        },
        task: { select: { projectId: true } },
      },
    });
    if (!session) return null;
    const projectId = session.coordinatorForProject?.id
      // `?.` on the list itself, not only on its first member: the read it replaced was a to-one
      // relation, so every hand-built double of this row that has no wake simply omits the field —
      // six of them do — and `judgmentForWake?.projectId` answered `undefined` for all of them.
      // Indexing an omitted list would throw instead, which would make a mechanical rename stricter
      // than the read it renamed. Prisma returns `[]` here, so this chain never fires in production.
      ?? session.coordinatorWakes?.[0]?.projectId
      ?? session.task?.projectId
      ?? null;
    if (!projectId) return null;
    // Scoped by owner as well as by id: a scope is a tenant fact before it is a project fact, and
    // a project row reached without the owner clause would be an authority derived across tenants.
    const project = await db.project.findFirst({
      where: { id: projectId, ownerId },
      select: { id: true, runtime: { select: { coordinatorGeneration: true } } },
    });
    if (!project) return null;
    // A project with no runtime row has never been rotated, which is generation 0 — the same
    // default the column carries. Reading it as "no generation" would make every token presented
    // against a freshly created project fail R3 for a rotation that never happened.
    return {
      projectId: project.id,
      generation: String(project.runtime?.coordinatorGeneration ?? 0n),
    };
  }

  /**
   * Whether this session's scope is the project of the task it executes — a run's — rather than
   * one it coordinates or was woken to judge, which `deriveProjectScope` reads first. Asked only
   * where that difference decides the answer: a run's scope moves when its task does.
   */
  private async scopeFollowsTask(
    db: ScopeReadClient,
    ownerId: string,
    sessionId?: string,
  ): Promise<boolean> {
    return (await this.taskOfRun(db, ownerId, sessionId)) !== null;
  }

  /** The task this session executes when it is a run, as `scopeFollowsTask` means it; otherwise null. */
  private async taskOfRun(
    db: ScopeReadClient,
    ownerId: string,
    sessionId?: string,
  ): Promise<string | null> {
    if (!sessionId) return null;
    const session = await db.session.findFirst({
      where: { id: sessionId, ownerId },
      select: {
        taskId: true,
        coordinatorForProject: { select: { id: true } },
        coordinatorWakes: { where: { status: 'SESSION_OPENED' }, select: { projectId: true }, take: 1 },
      },
    });
    return session?.taskId && !session.coordinatorForProject && !session.coordinatorWakes?.length
      ? session.taskId
      : null;
  }

  /**
   * A run files a verifier only on the owner's answered card (`verifier-write-authority.ts`). Asked before anything else
   * about the write, and only of a create that names a verifier: every other create pays nothing. Any ALLOWED card counts,
   * a workspace's standing grant included, since that is what the tools act on; the card is not spent, because a retried
   * create is the same create.
   *
   * Since the runner doors card EVERY session create by caller (`task-write-approval.ts`), that universal gate answers
   * first at the HTTP door and this one is the backstop for any other caller that passes a session. Its refusal names
   * the narrower verifier reason, which is why it stays rather than being folded into the universal one.
   */
  private async assertVerifierCreateHasCard(
    ownerId: string,
    toolName: string,
    items: readonly unknown[],
    actingSessionId?: string,
  ): Promise<void> {
    if (!actingSessionId) return;
    const verifiers = verifiersNamedBy(items);
    if (verifiers.length === 0) return;
    if ((await taskOfRunBehind(this.prisma, ownerId, actingSessionId)) === null) return;
    const cards = await this.prisma.approval.findMany({
      where: { sessionId: actingSessionId, toolName, status: 'ALLOWED' },
      select: { input: true },
    });
    if (cards.some((card) => cardCoversVerifiers(toolName, card.input, verifiers))) return;
    throw new ForbiddenException(verifierCreateNeedsOwnerCardBody());
  }

  /**
   * §4 R8's world, read fail closed: a project this owner does not have simply is not in the map,
   * and `decideProjectScopeWrite` reads an absent status as NOT open.
   */
  private async projectScopeStatuses(
    db: ScopeReadClient,
    ownerId: string,
    projectIds: Array<string | null | undefined>,
  ): Promise<Record<string, ScopeProjectStatus>> {
    const ids = [...new Set(projectIds.filter((id): id is string => !!id))];
    if (!ids.length) return {};
    const rows = await db.project.findMany({
      where: { id: { in: ids }, ownerId },
      select: { id: true, status: true },
    });
    return Object.fromEntries(
      rows.map((row) => [row.id, row.status as unknown as ScopeProjectStatus]),
    );
  }

  /**
   * §4's world for a set of writes: who is writing, under which scope, and which of the projects
   * they touch are still open.
   *
   * Built once for a whole call so a fifty-item batch costs the same two reads a single create
   * does. It is also the only place the principal is decided, and it is decided from the SHAPE of
   * the call rather than from anything the caller declares: a write with no acting session came
   * through the user-facing controller or a CLI acting for the owner, and §4 R1 puts the owner
   * outside this contract entirely (AC5 — the explicit user path is untouched and pays not one
   * extra query for a boundary that does not apply to it).
   *
   * Keyed on the RAW session id, not on one that survived an ownership check: a session id that
   * does not resolve must become an agent with NO scope (refused by R5), never an absent one.
   */
  private async projectScopeWorld(
    db: ScopeReadClient,
    ownerId: string,
    actingSessionId: string | undefined,
    writes: readonly ScopeWriteInput[],
  ): Promise<ScopeWorld> {
    const scope = await this.deriveProjectScope(db, ownerId, actingSessionId);
    const principal: ScopePrincipal = !actingSessionId
      ? 'USER'
      : scope
        ? 'COORDINATOR'
        : 'WORKER';
    const mode = projectScopeMode();
    if (principal === 'USER') return { principal, scope, projectStatus: {}, mode };
    // The target and the surface are settled before any rule runs, so this pass answers both
    // without a status read — and the binding rule stays written in exactly one place.
    const candidates = writes.flatMap((write) => [
      admitProjectScopeWrite(this.scopeRequest(principal, scope, write, {})).projectId,
      write.currentProjectId,
      scope?.projectId ?? null,
    ]);
    return {
      principal,
      scope,
      projectStatus: await this.projectScopeStatuses(db, ownerId, candidates),
      mode,
    };
  }

  /** One write, as §4 reads it. Server-derived throughout; `scopeToken` is compared, never trusted. */
  private scopeRequest(
    principal: ScopePrincipal,
    scope: DerivedScope | null,
    write: ScopeWriteInput,
    projectStatus: Readonly<Record<string, ScopeProjectStatus>>,
  ): ScopeAdmissionRequest {
    return {
      principal,
      operation: write.operation,
      taskId: write.taskId,
      requestedProjectId: write.requestedProjectId,
      currentProjectId: write.currentProjectId,
      scope,
      presentedScopeToken: write.scopeToken,
      projectStatus,
      // Unit L4. Carried on the write rather than looked up here, so the SAME answer the admission
      // decided on is the one the effect-time fence re-decides on — the fence's job is to catch a
      // scope that moved, and re-reading the approval there would silently change the question.
      // What catches an approval that moved is the spend itself: one compare-and-set inside the
      // transaction that writes the task, which fails and takes the task with it.
      approval: write.approval ?? null,
      servesSourceCriterion: write.servesSourceCriterion,
    };
  }

  /**
   * §4, applied to one real write: which project it lands in, and whether it happens at all.
   *
   * Returns the project id the caller must write — the server-derived binding this whole unit
   * exists for. A coordinator write that names no project is filed under the project the server
   * says that session coordinates, for as long as that project can take new work, and under no
   * project once it cannot; one that names another project does not happen.
   *
   * Synchronous and total, so a batch can admit every item BEFORE opening its transaction: a
   * refusal then costs no row, no lock and no partial batch (AC1, AC2).
   *
   * §8 CM2's two phases: in `observe` the decision is audited and the write proceeds EXACTLY as it
   * did before this unit — including the binding, which is a behaviour change like any other — so
   * that what enforcement would reject is countable before it is switched on.
   */
  /**
   * §4's decision over one write, WITHOUT the throw.
   *
   * Split out for unit L4: a declared crossing has to be able to read its own refusal — "there is
   * no answer yet" is the one refusal that is answered by filing a question rather than by giving
   * up — and an exception is not a value you can branch on without making control flow out of
   * failure. `admitScopedWrite` is this plus the throw, so the ordinary paths are unchanged.
   */
  private decideScopedWrite(world: ScopeWorld, write: ScopeWriteInput): ScopeAdmission {
    return admitProjectScopeWrite(
      this.scopeRequest(world.principal, world.scope, write, world.projectStatus),
    );
  }

  private admitScopedWrite(world: ScopeWorld, write: ScopeWriteInput): string | null {
    const request = this.scopeRequest(world.principal, world.scope, write, world.projectStatus);
    const admission = this.decideScopedWrite(world, write);
    if (scopeWriteRefused(admission, world.mode)) {
      throw new ForbiddenException(scopeRefusalBody(admission.outcome!, write.taskId));
    }
    if (world.mode === 'observe') {
      if (admission.outcome && admission.outcome.decision !== 'ALLOW') {
        this.logger.warn(scopeObservationLine(admission, request));
      }
      // Pre-L3 behaviour, to the letter: what the caller asked for, or what the row already says.
      return write.requestedProjectId !== undefined
        ? write.requestedProjectId
        : write.currentProjectId;
    }
    return admission.projectId;
  }


  /**
   * Unit T6's `OPEN_TASK` bound, over the items this call would actually write.
   *
   * Two ordinary rules, both in `refuseTaskOpening`: the work has to name a criterion the project
   * states today, and the project's daily allowance has to cover it. Neither is a rule about WHERE
   * the work lands — that is unit L3's scope contract, which has already decided the project every
   * item below is bound to — and neither applies to anybody but a judgment session.
   *
   * Ordered after that binding and before the transaction, which is the only place both facts are
   * available at once: earlier, the project an item lands in is still whatever the caller happened
   * to name; later, a refusal would be a rolled-back batch that had already taken the owner lock.
   *
   * The two reads are per PROJECT rather than per item, so a fifty-item plan into one project pays
   * for one criteria read and one count. A replayed item is not passed in at all: it was earned by
   * the attempt that wrote it, and re-charging it to today's budget would make a lost response
   * cost the allowance twice.
   */
  private async assertTaskOpeningAuthorized(
    ownerId: string,
    actingSessionId: string | undefined,
    items: ReadonlyArray<{
      projectId?: string | null;
      criterionKey?: string;
      completionCriterion?: TaskCompletionCriterionValue | null;
    }>,
  ): Promise<void> {
    if (!actingSessionId || items.length === 0) return;
    const acting = await this.prisma.session.findFirst({
      where: { id: actingSessionId, ownerId },
      select: {
        dispatchOrigin: true,
        // The fact this judgment was opened for — the wake that OPENED it, as the scope derivation
        // reads it — because a settled project's judgment files nothing while the project's work is
        // still landing (`refuseTaskOpening`).
        coordinatorWakes: {
          where: { status: 'SESSION_OPENED' }, select: { event: true }, take: 1,
        },
      },
    });
    const principal = authorityPrincipal(acting?.dispatchOrigin);
    if (principal !== 'JUDGMENT') return;
    const openedFor = acting?.coordinatorWakes?.[0]?.event ?? null;
    const byProject = new Map<string, Array<{
      criterionKey?: string;
      completionCriterion?: TaskCompletionCriterionValue | null;
    }>>();
    for (const item of items) {
      // An item bound to no project is not on this bound: there is no goal for it to serve and no
      // budget it spends. It arrives one way only — a judgment session holds a scope, so §4 R4 has
      // already refused a create that explicitly asks for no project, and what is left is the
      // create the binding aimed nowhere because the scope's project is already settled. Skipping
      // it is what keeps this gate about authority rather than a second opinion on attribution.
      if (!item.projectId) continue;
      const group = byProject.get(item.projectId) ?? [];
      group.push(item);
      byProject.set(item.projectId, group);
    }
    const since = new Date(Date.now() - TASK_BUDGET_WINDOW_MS);
    for (const [projectId, group] of [...byProject.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const project = await this.prisma.project.findFirst({
        where: { id: projectId, ownerId },
        select: {
          sessionBudgetPerDay: true,
          acceptanceCriterionDefinitions: {
            select: { id: true, ordinal: true, text: true, revision: true, contentHash: true },
          },
        },
      });
      // Tenancy is `assertOwnedProject`'s and the scope contract's; a project that cannot be read
      // here is one those have already answered for.
      if (!project) continue;
      const statedCriterionKeys = criteriaFromDefinitions(
        project.acceptanceCriterionDefinitions ?? [],
      ).map((criterion) => criterion.key);
      // What judgment sessions have already opened here inside the window. Counted through the
      // creator SESSION's dispatch origin rather than through a column on the task, because that
      // is the same fact §1 derives the principal from — one spelling of "a judgment opened this",
      // and no second column for a writer to forget.
      const openedInWindow = await this.prisma.task.count({
        where: {
          ownerId,
          projectId,
          createdAt: { gte: since },
          creatorSession: { dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR },
        },
      });
      // Asked only of the judgment it applies to: a settled project's.
      const landing = openedFor === 'PROJECT_TASKS_SETTLED'
        && await landingInFlight(this.prisma, projectId);
      for (const item of group) {
        const refusal = refuseTaskOpening(principal, {
          completionCriterion: item.completionCriterion,
          declaredCriterionKey: item.criterionKey,
          statedCriterionKeys,
          openedInWindow,
          opening: group.length,
          budgetPerDay: project.sessionBudgetPerDay,
          openedFor,
          landingInFlight: landing,
        });
        if (refusal) throw new ForbiddenException(refusal);
      }
    }
  }

  /**
   * Which criterion each of these items DECLARED it serves, resolved to the row `criterionKey`
   * names — the write half of migration 0232.
   *
   * `refuseTaskOpening` above already reads the same key, and this is deliberately not part of it:
   * that is an AUTHORITY bound and answers only for judgment sessions, because a person filing
   * work has never had to justify it to a gate. This is about a value being written, so it answers
   * for every writer. The two agree where they overlap — an unknown key is `TASK_CRITERION_UNKNOWN`
   * either way — and the judgment path meets the authority bound first.
   *
   * THREE REFUSALS, ONE CODE
   * ------------------------
   * A key naming nothing, a key naming another project's criterion, and a key on work that is in
   * no project at all. They are one code because they are one fact from the caller's side — the
   * key does not resolve HERE — and the required action is the same sentence in all three: read
   * the project's criteria back and name one of them. §12 E2's rule against synonyms is why none
   * of them gets a code of its own, and it is why the middle case is not special-cased at all: the
   * resolution reads only the task's OWN project, so another project's key is simply absent from
   * the list, exactly as a deleted one is.
   *
   * Refusing rather than dropping the value is the point of the unit. A declaration the server
   * silently ignores is worse than no declaration: the caller is told the work was filed against a
   * criterion, and the database says it was filed against nothing.
   */
  private async resolveCriterionDeclarations(
    ownerId: string,
    items: ReadonlyArray<{ projectId?: string | null; criterionKey?: string }>,
  ): Promise<Map<number, { criterionDefinitionId: string; criterionRevision: number }>> {
    const resolved = new Map<number, { criterionDefinitionId: string; criterionRevision: number }>();
    // One read per PROJECT, not per item, so a fifty-item plan into one project pays for one.
    const statedByProject = new Map<string, ReturnType<typeof criteriaFromDefinitions>>();
    for (const [index, item] of items.entries()) {
      const declared = item.criterionKey?.trim();
      if (!declared) continue;
      if (!item.projectId) {
        throw new ForbiddenException(this.criterionUnknown(declared,
          'this task is not in any project, and a criterion is one project\'s statement of what it '
          + 'wants. File the work in the project whose criterion it serves, or leave `criterionKey` '
          + 'out: work outside every project serves no stated criterion, which is allowed.'));
      }
      let stated = statedByProject.get(item.projectId);
      if (!stated) {
        // Tenancy is `assertOwnedProject`'s and the scope contract's, both of which have already
        // run; the owner filter here is what keeps this read from being a second, weaker answer.
        const project = await this.prisma.project.findFirst({
          where: { id: item.projectId, ownerId },
          select: {
            acceptanceCriterionDefinitions: {
              select: { id: true, ordinal: true, text: true, revision: true, contentHash: true },
            },
          },
        });
        stated = criteriaFromDefinitions(project?.acceptanceCriterionDefinitions ?? []);
        statedByProject.set(item.projectId, stated);
      }
      const criterion = stated.find((candidate) => candidate.key === declared);
      if (!criterion) {
        throw new ForbiddenException(this.criterionUnknown(declared,
          `it does not name any acceptance criterion this project states today (it states `
          + `${stated.length}). Re-read them with project_get: a key is the criterion’s own id, `
          + 'so one that resolves nowhere here names a criterion that was deleted, or one of '
          + 'another project’s.'));
      }
      // The id is the live relation and the revision is the snapshot of what it said now. Both
      // read from the same row in the same statement, so they cannot describe two moments.
      resolved.set(index, {
        criterionDefinitionId: criterion.definitionId,
        criterionRevision: criterion.definitionRevision,
      });
    }
    return resolved;
  }

  /** The one refusal `criterionKey` has, in the vocabulary `refuseTaskOpening` already speaks. */
  private criterionUnknown(
    declared: string,
    why: string,
  ): { code: AuthorityRefusalCode; requiredAction: AuthorityRequiredAction; message: string } {
    return {
      code: 'TASK_CRITERION_UNKNOWN',
      requiredAction: 'NAME_THE_CRITERION_THIS_SERVES',
      message: `criterionKey ${declared} cannot be recorded: ${why}`,
    };
  }

  /**
   * `owner-confirmed-automatic-delegation.ts` and `owner-confirmation-reason.ts`, over the rows
   * these writes would leave: a session does not declare OWNER_CONFIRMED on work in a project
   * unless the criterion that work serves asks for the owner, nor on work in no project without
   * naming why only the owner can settle it.
   *
   * Asked by all three write doors after every declaration check and before the transaction, so a
   * refused write leaves no row and a refused batch none of its items. `criterionDefinitionId` is
   * the criterion each item serves once written — what `resolveCriterionDeclarations` resolved, or
   * on an update the one the row keeps — and a criterion of any other project than the one the
   * item lands in is none of that project's. `ownerConfirmationReason` is the reason the row would
   * carry. Items are asked in order and the first that fails answers, whichever rule it fails. A
   * write with no session, or with no OWNER_CONFIRMED item, reads nothing.
   */
  private async assertOwnerConfirmationDelegated(
    ownerId: string,
    actingSessionId: string | undefined,
    items: ReadonlyArray<{
      itemIndex: number | null;
      completionCriterion: TaskCompletionCriterionValue | null | undefined;
      projectId: string | null | undefined;
      criterionDefinitionId: string | null | undefined;
      ownerConfirmationReason: OwnerConfirmationReasonValue | null;
    }>,
  ): Promise<void> {
    if (!actingSessionId) return;
    const declared = items.filter((item) => item.completionCriterion === 'OWNER_CONFIRMED');
    if (declared.length === 0) return;
    const filedIn = [...new Set(declared
      .map((item) => item.projectId)
      .filter((id): id is string => !!id))];
    const projects = filedIn.length === 0 ? [] : await this.prisma.project.findMany({
      where: { id: { in: filedIn }, ownerId },
      select: { id: true },
    });
    const projectIds = projects.map((project) => project.id);
    const isGoverned = (item: { projectId: string | null | undefined }) =>
      !!item.projectId && projectIds.includes(item.projectId);
    const definitionIds = [...new Set(declared
      .filter(isGoverned)
      .map((item) => item.criterionDefinitionId)
      .filter((id): id is string => !!id))];
    const served = definitionIds.length === 0 ? [] : await this.prisma
      .projectAcceptanceCriterionDefinition.findMany({
        where: { id: { in: definitionIds }, projectId: { in: projectIds } },
        select: { id: true, projectId: true, verificationMethod: true },
      });
    for (const item of declared) {
      if (!isGoverned(item)) {
        // In no project: the agent names the owner's reason.
        if (item.ownerConfirmationReason !== null) continue;
        throw new ConflictException(ownerConfirmationReasonRequiredBody(item.itemIndex));
      }
      const criterion = served.find((definition) =>
        definition.id === item.criterionDefinitionId && definition.projectId === item.projectId);
      if (criterion && criterionAsksForOwnerConfirmation(criterion.verificationMethod)) continue;
      throw new ConflictException(ownerConfirmationNotDelegatedBody(
        criterion ? criterionKeyOf(criterion.id) : null, item.itemIndex,
      ));
    }
  }

  /**
   * `owner-confirmation-reason.ts`'s shape rule as a 400: a reason only beside OWNER_CONFIRMED, its
   * sentence only beside a reason. Whoever writes — it is about the request, not the caller.
   */
  private assertOwnerConfirmationReasonShape(
    declaration: {
      completionCriterion: TaskCompletionCriterionValue;
      reason: OwnerConfirmationReasonValue | null | undefined;
      note: string | null | undefined;
    },
    itemIndex?: number,
  ): void {
    const error = ownerConfirmationReasonShapeError({
      completionCriterion: declaration.completionCriterion,
      reason: declaration.reason ?? null,
      note: normaliseOwnerConfirmationReasonNote(declaration.note),
    });
    if (error) {
      throw new BadRequestException(itemIndex === undefined ? error : `tasks[${itemIndex}]: ${error}`);
    }
  }

  /**
   * Work that declared a criterion which no longer exists (migration 0232).
   *
   * `criterion_definition_id IS NULL AND criterion_revision IS NOT NULL` is the whole predicate,
   * and it is readable only because the two columns are stored apart: the id is a live relation
   * that `ON DELETE SET NULL` empties when the criterion is deleted, and the revision is a
   * snapshot nothing ever clears. A task that never declared anything has both columns NULL, so
   * the two states cannot be confused and no flag column has to be kept in step with a delete.
   *
   * A read, and only a read. It gates nothing, decides no status, and is not consulted by
   * dispatch: what to DO about work whose criterion was withdrawn is a judgement, and this only
   * makes the question askable.
   */
  async orphanedCriterionDeclarations(ownerId: string) {
    return this.prisma.task.findMany({
      where: { ownerId, criterionDefinitionId: null, criterionRevision: { not: null } },
      select: { id: true, projectId: true, criterionRevision: true, title: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Unit L4: declared crossings, and the plan preflight.
  // ---------------------------------------------------------------------------------------------

  /**
   * The full identity of one write — everything an approval for it binds.
   *
   * Every field, not just the prose. An approval that bound only the title and description would be
   * a yes the writer could spend on a task with another assignee, another provider, another parent,
   * another set of prerequisites or auto-run switched on: the user would have answered a question
   * about words and authorised a change in WHO does the work, WITH WHAT, WHEN it starts and what it
   * gates. The four provenance values come from `origin` — server-derived (`resolveOwnedSession`),
   * never from the request — and `ProjectHandoffService` re-derives them again under its own locks,
   * because binding a value into a digest makes it tamper-evident, not true.
   */
  private handoffIdentityOf(
    item: CreateTaskBatchItemDto,
    origin: CreationOrigin | undefined,
    refDigests: ReadonlyMap<string, string>,
  ): HandoffRequestIdentity {
    return {
      plan: {
        title: item.title,
        description: item.description ?? null,
        attachmentIds: item.attachmentIds,
        acceptanceCriteria: item.acceptanceCriteria ?? null,
        acceptanceCommand: item.acceptanceCommand ?? null,
        acceptanceExpectedExitCode: item.acceptanceExpectedExitCode ?? null,
        completionCriterion: item.completionCriterion ?? null,
        labels: item.labels ? normalizeTaskLabels(item.labels) : [],
        assigneeId: item.assigneeId ?? null,
        listId: item.listId ?? null,
        engine: item.engine ?? null,
        provider: item.provider ?? null,
        model: item.model ?? null,
        modelHint: item.modelHint ?? null,
        modelHintReason: item.modelHintReason ?? null,
        autoRunWhenReady: item.autoRunWhenReady ?? null,
        runAt: item.runAt ?? null,
        dueDate: item.dueDate ?? null,
        completionPolicy: item.completionPolicy ?? null,
        parentTaskId: item.parentTaskId ?? null,
        // A ref is a name local to one batch; two batches spell the same link differently and
        // different links the same. So what is bound is the identity of the item it names.
        parentRefDigest: item.parentRef ? (refDigests.get(item.parentRef) ?? null) : null,
        verifiesTaskId: item.verifiesTaskId ?? null,
        verifiesRefDigest: item.verifiesRef ? (refDigests.get(item.verifiesRef) ?? null) : null,
        supersedesTaskId: item.supersedesTaskId ?? null,
        dependsOnTaskIds: item.dependsOnTaskIds ?? [],
        dependsOnRefDigests: (item.dependsOnRefs ?? []).map((ref) => refDigests.get(ref) ?? ref),
      },
      source: {
        projectId: origin?.discoveredFromProjectId ?? null,
        taskId: origin?.sourceTaskId ?? null,
        sessionId: origin?.sessionId ?? null,
        triggerEvent: origin?.triggerEvent ?? null,
      },
    };
  }

  /**
   * Every item's identity, in order, with each ref resolved to the identity of the item it names.
   *
   * Order is what makes this possible at all: refs are backward-only, so by the time an item is
   * reached every ref it can name has already been digested.
   */
  private handoffIdentities(
    items: readonly CreateTaskBatchItemDto[],
    origin: CreationOrigin | undefined,
  ): HandoffRequestIdentity[] {
    const refDigests = new Map<string, string>();
    return items.map((item) => {
      const identity = this.handoffIdentityOf(item, origin, refDigests);
      if (item.ref !== undefined && !refDigests.has(item.ref)) {
        refDigests.set(item.ref, handoffPayloadDigest(identity));
      }
      return identity;
    });
  }

  /**
   * The crossing a write DECLARES, or null when it declares none.
   *
   * Three of the four "no crossing here" answers are deliberate rather than lenient: a declaration
   * from a session with no scope is left to R5, and one that names the project the session already
   * coordinates is not a crossing at all — a redundant declaration is harmless and refusing it
   * would punish a client for being explicit. The one refusal is a declaration that names no
   * destination, because a crossing without an end is not a request anybody can answer.
   */
  private declaredCrossing(
    ownerId: string,
    item: CreateTaskDto,
    identity: HandoffRequestIdentity,
    scope: DerivedScope | null,
    sessionId: string | undefined,
  ): { declaration: HandoffDeclaration; authority: HandoffAuthority } | null {
    if (!item.handoff) return null;
    if (item.projectId === undefined || item.projectId === null) {
      throw new BadRequestException(
        'a declared crossing has to say where it is going — name the target project (projectId)',
      );
    }
    if (!sessionId || !scope) return null;
    if (item.projectId === scope.projectId) return null;
    const declaration: HandoffDeclaration = {
      fromProjectId: scope.projectId,
      toProjectId: item.projectId,
      kind: 'FILE_TASK',
      subjectTaskId: null,
      identity,
      title: item.title,
      reason: item.handoff.reason ?? null,
      requestedBySessionId: sessionId,
    };
    return { declaration, authority: this.handoffs.authorityOf(ownerId, declaration) };
  }

  /**
   * §4 for a write that may be a declared crossing: decide, ask if it has to, decide again.
   *
   * The order is the point. The decision runs FIRST against whatever answer already exists, so a
   * crossing refused for another reason — a rotated scope, a settled destination, an approval aimed
   * at something else — is refused without a question being filed. Only `CROSS_PROJECT_APPROVAL_REQUIRED`
   * (R10: there is no answer yet) files one, and then the decision is re-run against what came back,
   * because the answer may already BE yes: when the owner has put both projects on AUTO, filing the
   * question and answering it are the same instant, and the write proceeds under R14.
   *
   * Returns what the caller must spend inside its transaction. Nothing is spent here: the approval
   * is not consumed by being read, only by the task that was written under it.
   */
  private async admitDeclaredWrite(
    ownerId: string,
    world: ScopeWorld,
    write: ScopeWriteInput,
    crossing: { declaration: HandoffDeclaration; authority: HandoffAuthority } | null,
    now: Date,
    // Unit L7: a dry run does not FILE the question either. Declaring a crossing writes a row and
    // leaves a person something to answer, so a preview that declared one would be a read with a
    // consequence — press it twice and there are two questions about a plan nobody submitted. The
    // DECISION is unchanged: with no answer on file this is still R10, and the caller is told
    // exactly that, which is what they wanted to know before submitting rather than after.
    options: { declare?: boolean } = {},
  ): Promise<{ projectId: string | null; spend: HandoffSpend | null }> {
    if (!crossing) return { projectId: this.admitScopedWrite(world, write), spend: null };
    write.operation = 'HANDOFF_TASK';
    const answer = await this.handoffs.answerFor(this.prisma, crossing.authority, now);
    write.approval = answer?.approval ?? null;
    let row = answer?.row ?? null;
    let admission = this.decideScopedWrite(world, write);
    if (
      options.declare !== false
      && admission.outcome?.code === 'CROSS_PROJECT_APPROVAL_REQUIRED'
      && world.scope
    ) {
      const filed = await this.handoffs.declare(ownerId, crossing.declaration, {
        projectId: world.scope.projectId,
        generation: world.scope.generation,
      }, now);
      write.approval = filed.approval;
      row = filed.row;
      admission = this.decideScopedWrite(world, write);
    }
    if (scopeWriteRefused(admission, world.mode)) {
      // The refusal names the question, so the caller has something to poll and a person has
      // something to open. `handoffId` is classified as a public id, so the exception filter
      // renders it base62 like every other address in an error body.
      throw new ForbiddenException({
        ...scopeRefusalBody(admission.outcome!, write.taskId),
        handoffId: row?.id ?? null,
        handoffState: row?.state ?? null,
      });
    }
    if (world.mode === 'observe') {
      return { projectId: this.admitScopedWrite(world, write), spend: null };
    }
    return {
      projectId: admission.projectId,
      spend: row && admission.outcome?.decision === 'ALLOW' && admission.outcome.rule === 'R14_HANDOFF_APPROVED'
        ? { authority: crossing.authority, handoffId: row.id }
        : null,
    };
  }

  /**
   * Unit L4 on the edit door: a session asks for an existing task to be MOVED into another project.
   *
   * A request, never a write — the account owner decided (2026-10-06) that a move is theirs to
   * confirm and an agent's only to ask for. So this always refuses, and the refusal is the answer:
   * the question it filed (`CROSS_PROJECT_APPROVAL_REQUIRED`, R10) or the one already waiting for
   * this task and destination (`APPROVAL_PENDING`, R11), named by `handoffId` in the same body a
   * declared filing gets. The task is not touched.
   *
   * In order:
   *   1. the request is the move and nothing else. Another field would be a second edit riding on a
   *      question, applied or not by an answer that was never about it (400);
   *   2. §4 against no answer, as for a declared filing: R2/R3/R5, R6 for a session that holds
   *      neither end, R8 for a settled end — except a settled source giving up a task none of its
   *      criteria count, and R8B for one that serves one of them. Only R10 goes on;
   *   3. a criterion it names is one the TARGET states (400);
   *   4. a question already waiting for this move answers it, whoever asked; an earlier answer to
   *      this same request is decided on (R12, R13), and a yes to it moves nothing here — applying a
   *      move is the account owner's confirmation, not a re-sent request;
   *   5. with nothing standing, what would make the move impossible is refused before anybody is
   *      asked: the task's own landing in flight, and the hierarchy rules every move of it meets;
   *   6. the question is filed.
   */
  private async requestMove(
    ownerId: string,
    task: {
      id: string;
      title: string;
      projectId: string;
      parentTaskId: string | null;
      verifiesTaskId: string | null;
      criterionDefinitionId: string | null;
    },
    dto: UpdateTaskDto,
    sessionId: string,
  ): Promise<never> {
    const from = task.projectId;
    // null: take the task out of every project. The confirmation files it under none.
    const to = (dto.projectId ?? null) as string | null;
    const extra = Object.entries(dto)
      .filter(([field, value]) => value !== undefined && !MOVE_REQUEST_FIELDS.has(field))
      .map(([field]) => field)
      .sort();
    if (extra.length) {
      throw new BadRequestException({
        code: 'MOVE_TASK_EXTRA_FIELDS',
        fields: extra,
        message:
          'a request to move a task carries projectId, handoff and optionally criterionKey, and '
          + `nothing else; this one also sent ${extra.join(', ')}. Nothing was written — send those `
          + 'in a separate task_update, before the move is asked for or after it is answered.',
      });
    }
    const criterionKey = typeof dto.criterionKey === 'string' ? dto.criterionKey.trim() : null;
    if (criterionKey === '') {
      throw new BadRequestException(this.criterionUnknown('""',
        'a blank key names no criterion. Leave criterionKey out to ask for the move without one, '
        + 'or pass one of the keys project_get returns for the project the task would move into.'));
    }
    if (criterionKey && to === null) {
      throw new BadRequestException(this.criterionUnknown(JSON.stringify(criterionKey),
        'a task taken out of every project serves no project\'s criterion. Leave criterionKey out '
        + 'to ask for it to be taken out, or name the project it should move into instead.'));
    }
    if (to !== null) await this.assertOwnedProject(ownerId, to);

    const write: ScopeWriteInput = {
      operation: 'HANDOFF_TASK',
      taskId: task.id,
      requestedProjectId: to,
      currentProjectId: from,
      scopeToken: dto.scopeToken,
      // What a settled source asks of the task before it lets it go (R8/R8B), read from its row
      // here and again under the locks the question is filed and confirmed under.
      servesSourceCriterion: await this.handoffs.servesCriterionOf(
        this.prisma, ownerId, task.id, from,
      ),
    };
    const world = await this.projectScopeWorld(this.prisma, ownerId, sessionId, [write]);
    const refusal = (admission: ScopeAdmission, row: HandoffAnswer['row'] | null) =>
      new ForbiddenException({
        ...scopeRefusalBody(admission.outcome!, task.id),
        handoffId: row?.id ?? null,
        handoffState: row?.state ?? null,
      });
    const unasked = this.decideScopedWrite(world, write);
    if (unasked.outcome?.code !== 'CROSS_PROJECT_APPROVAL_REQUIRED' || !world.scope) {
      throw refusal(unasked, null);
    }
    // Resolved in the target and nowhere else, by the rule every declaration is resolved by, and
    // refused as the malformed request it is rather than as an authority refusal.
    const criterion = criterionKey && to
      ? (await this.resolveCriterionDeclarations(ownerId, [{ projectId: to, criterionKey }])
          .catch((error: unknown) => {
            if (error instanceof ForbiddenException) throw new BadRequestException(error.getResponse());
            throw error;
          })).get(0) ?? null
      : null;

    // Who asked, derived from the session exactly as a filing's source is, and checked again under
    // the locks `declare` takes.
    const origin = await this.resolveOwnedSession(ownerId, sessionId);
    const declaration: HandoffDeclaration = {
      fromProjectId: from,
      toProjectId: to,
      kind: 'MOVE_TASK',
      subjectTaskId: task.id,
      requestedCriterionDefinitionId: criterion?.criterionDefinitionId ?? null,
      identity: {
        plan: { title: task.title },
        source: {
          projectId: origin?.discoveredFromProjectId ?? null,
          taskId: origin?.sourceTaskId ?? null,
          sessionId: origin?.sessionId ?? null,
          triggerEvent: origin?.triggerEvent ?? null,
        },
      },
      title: task.title,
      reason: dto.handoff?.reason ?? null,
      requestedBySessionId: sessionId,
    };
    const now = new Date();
    const answered = (answer: HandoffAnswer) => {
      write.approval = answer.approval;
      const decided = this.decideScopedWrite(world, write);
      if (decided.outcome?.decision !== 'ALLOW') return refusal(decided, answer.row);
      // R14: this very request has a yes. Re-sending it is not what applies a move.
      return new ConflictException({
        code: 'MOVE_TASK_ALREADY_APPROVED',
        taskId: task.id,
        handoffId: answer.row.id,
        handoffState: answer.row.state,
        message: answer.row.state === 'APPLIED'
          ? `this request was approved and applied once already (handoff ${uuidToBase62(answer.row.id)}`
            + '), and an answer is spent once — nothing was written. Ask with a different '
            + 'criterionKey, or ask the account owner to move the task.'
          : `the account owner has approved this move (handoff ${uuidToBase62(answer.row.id)}); it `
            + 'is applied by their confirmation, not by sending the request again — nothing was '
            + 'written.',
      });
    };
    const standing = (await this.handoffs.pendingMove(
      this.prisma, ownerId, { fromProjectId: from, toProjectId: to, subjectTaskId: task.id }, now,
    )) ?? (await this.handoffs.answerFor(
      this.prisma, this.handoffs.authorityOf(ownerId, declaration), now,
    ));
    if (standing) throw answered(standing);

    await this.handoffs.assertMoveNotLanding(this.prisma, ownerId, task.id);
    // The rules any move of this task meets, against the project it would land in. The criterion
    // it declares today is not one of them: the move takes it back, and the card says so.
    await this.assertHierarchyConsistent(this.prisma, ownerId, task.id, {
      projectId: from,
      parentTaskId: task.parentTaskId,
      verifiesTaskId: task.verifiesTaskId,
      criterionDefinitionId: task.criterionDefinitionId,
    }, { projectId: to, criterionKey });

    const filed = await this.handoffs.declare(ownerId, declaration, {
      projectId: world.scope.projectId,
      generation: world.scope.generation,
    }, now);
    throw filed.filed ? refusal(unasked, filed.row) : answered(filed);
  }

  /**
   * A request to move a task that is already where it asks to go: the request, sent again after
   * the account owner's confirmation applied it.
   *
   * From inside the project the task is in now — the target's coordinator, or the task's own run,
   * whose scope moved with it — that is an ordinary update, and this answers null so `update`
   * treats it as one. From the project the task LEFT it is not: the asker no longer holds the task,
   * and the ordinary rules would refuse it R6 for asking again for something that has happened. So
   * when THIS request — this session, this criterion, out of the asker's project into the task's —
   * is the one that was applied to this task, the answer is the task as it stands, with nothing
   * written and nothing filed. Anything else is not this request, and gets the ordinary rules.
   */
  private async appliedMoveReplay(
    ownerId: string,
    task: { id: string; title: string; projectId: string },
    dto: UpdateTaskDto,
    sessionId: string,
  ): Promise<Task | null> {
    if (Object.entries(dto).some(([field, value]) =>
      value !== undefined && !MOVE_REQUEST_FIELDS.has(field))) {
      return null;
    }
    const scope = await this.deriveProjectScope(this.prisma, ownerId, sessionId);
    if (!scope || scope.projectId === task.projectId) return null;
    const criterionKey = typeof dto.criterionKey === 'string' ? dto.criterionKey.trim() : '';
    const criterion = criterionKey
      ? (await this.resolveCriterionDeclarations(ownerId, [{ projectId: task.projectId, criterionKey }])
          .catch(() => null))?.get(0) ?? null
      : null;
    if (criterionKey && !criterion) return null;
    // The request's identity, derived exactly as `requestMove` derived it when it was asked.
    const origin = await this.resolveOwnedSession(ownerId, sessionId);
    const authority = this.handoffs.authorityOf(ownerId, {
      fromProjectId: scope.projectId,
      toProjectId: task.projectId,
      kind: 'MOVE_TASK',
      subjectTaskId: task.id,
      requestedCriterionDefinitionId: criterion?.criterionDefinitionId ?? null,
      identity: {
        plan: { title: task.title },
        source: {
          projectId: origin?.discoveredFromProjectId ?? null,
          taskId: origin?.sourceTaskId ?? null,
          sessionId: origin?.sessionId ?? null,
          triggerEvent: origin?.triggerEvent ?? null,
        },
      },
      title: task.title,
      requestedBySessionId: sessionId,
    });
    const answer = await this.handoffs.answerFor(this.prisma, authority, new Date()).catch(() => null);
    if (answer?.row.state !== 'APPLIED' || answer.row.appliedTaskId !== task.id) return null;
    return this.prisma.task.findFirst({ where: { id: task.id, ownerId } });
  }

  /**
   * Unit L4's APPLY for a move: the account owner confirms a MOVE_TASK request, and the confirmation
   * is the move (account owner, 2026-10-06 — "确认了就好了"). Reached only through
   * `ProjectHandoffService.decide`, which only the account owner reaches (§7 RB2): nothing a session
   * sends ends here, and the agent that asked sends nothing more.
   *
   * ONE transaction, in the canonical order (`common/lock-order.ts`) and the order the owner's own
   * move in `update` takes: the owner graph mutex (10) — the task's place in a hierarchy is judged
   * and rewritten, as on a re-parenting —, both projects FOR NO KEY UPDATE, sorted (40), the task
   * FOR UPDATE NOWAIT (50, for the reason `lockTaskForSupersessionWrite` gives), and then the
   * request itself (60).
   *
   * Under those locks everything that made the move legal when it was asked is asked again, because
   * the answer can come days later: the task is still in the project the request moves it out of,
   * the target is open and the source either open or giving up a task none of its criteria count
   * (HP1, `decideHandoffAcceptance`, the rule R8 held the request to), its landing is not queued or
   * running, the criterion the request names is
   * still one the target states, and the move leaves no subtask, verification, parent, verified
   * subject or supersession link on the other side of the line. When any of that no longer holds the
   * confirmation is refused with its own code and NOTHING is written — not the yes either — so the
   * request stays as it was, to be confirmed again once the obstacle is gone, or denied.
   *
   * Then, in this order: the yes (PENDING → APPROVED, this person, this moment); the task, moved —
   * declaring the target criterion the request named at that criterion's revision now, and taking
   * back whatever it declared of the source's; the spend (APPROVED → APPLIED on this task, `spend`'s
   * compare-and-set, 0155's guard behind it); and an `activity` row recording the move as this
   * person's, naming the request. A run in progress goes with the task (the same decision), so its
   * live claim does not refuse the move: 0389 lets exactly this transaction, named by the
   * transaction-local `orbit.move_task_handoff_id`, through `task_claimed_project_move_guard`.
   * So does evidence nobody has decided, which the target decides from then on: handed over after
   * the commit (`handOverMovedEvidence`).
   */
  async applyMoveApproval(
    ownerId: string,
    userId: string,
    handoffId: string,
    now: Date,
    credential?: AuthCredential,
  ): Promise<void> {
    // Which rows to lock. The two ends and the task are frozen on the request (0155), and the
    // request is read again under its own lock below before anything is decided on it.
    const { row: asked } = await this.handoffs.get(ownerId, handoffId, now);
    await this.applyMoves(ownerId, userId, [asked], null, now, credential);
  }

  /**
   * The person's yes to a whole batch of task moves (`ProjectHandoffService.decideBatch`), in ONE
   * transaction: the same locks a single yes takes — the owner graph mutex, both projects, every
   * task (sorted, one statement, NOWAIT) — then every request row (sorted, one statement), each
   * checked against the crossing key the person read and required still PENDING
   * (`assertBatchStillAsked`). Only then is each move applied, exactly as `applyMoveApproval` applies
   * one; a move it refuses refuses the batch, and nothing of it is written.
   */
  async applyMoveApprovals(
    ownerId: string,
    userId: string,
    answers: readonly TaskMoveAnswer[],
    now: Date,
    credential?: AuthCredential,
  ): Promise<void> {
    const asked = await Promise.all(
      answers.map(async (answer) => (await this.handoffs.get(ownerId, answer.handoffId, now)).row),
    );
    await this.applyMoves(ownerId, userId, asked, answers, now, credential);
  }

  /** `applyMoveApproval` and `applyMoveApprovals`: one move or one batch, one transaction. All the
   *  moves of a batch share their two ends (`decideBatch` refuses anything else). */
  private async applyMoves(
    ownerId: string,
    userId: string,
    asked: readonly HandoffRow[],
    fence: readonly TaskMoveAnswer[] | null,
    now: Date,
    credential?: AuthCredential,
  ): Promise<void> {
    for (const row of asked) {
      if (row.kind !== 'MOVE_TASK' || !row.subjectTaskId) {
        throw new Error(`handoff approval ${row.id} is a ${row.kind}, not a move`);
      }
    }
    const from = asked[0].fromProjectId;
    const to = asked[0].toProjectId;
    if (asked.some((row) => row.fromProjectId !== from || row.toProjectId !== to)) {
      throw new Error('a batch of moves shares its two ends');
    }
    const taskIds = orderedIds(asked.map((row) => row.subjectTaskId));
    // SR55, as on the edit door: a forked task is never moved into a project with a code binding.
    // Refused before the approval is spent, so the request stays answerable once the fork is resolved.
    // Asked of every task of a batch, in id order, so one forked task refuses the whole batch as it
    // refuses a single yes.
    if (to) {
      const forks = await this.prisma.task.findMany({
        where: { id: { in: taskIds }, ownerId },
        select: { id: true, forkRunnerId: true, forkSessionId: true },
        orderBy: { id: 'asc' },
      });
      for (const fork of forks) {
        if (fork.forkRunnerId && fork.forkSessionId) {
          await assertForkPlacement(this.prisma, ownerId,
            { forkRunnerId: fork.forkRunnerId, forkSessionId: fork.forkSessionId }, { projectId: to });
        }
      }
    }
    const moved = await withTransactionRetry(this.prisma, async (tx) => {
      await this.lockDependencyGraph(tx, ownerId);
      const projectIds = orderedIds([from, to]);
      await tx.$queryRaw`
        SELECT "id" FROM "project"
         WHERE "id" = ANY(${projectIds}::uuid[])
         ORDER BY "id"
         FOR NO KEY UPDATE`;
      try {
        await tx.$queryRaw`
          SELECT "id" FROM "task"
           WHERE "id" = ANY(${taskIds}::uuid[]) AND "owner_id" = ${ownerId}::uuid
           ORDER BY "id"
           FOR UPDATE NOWAIT`;
      } catch (error) {
        if (!isLockNotAvailable(error)) throw error;
        const [one] = asked;
        throw new ConflictException({
          code: 'MOVE_TASK_BUSY',
          requiredAction: 'CONFIRM_AGAIN',
          taskId: one.subjectTaskId,
          handoffId: one.id,
          ...(asked.length > 1 ? { taskIds, handoffIds: asked.map((row) => row.id) } : {}),
          message: asked.length > 1
            ? 'a task of this batch is being written by a run starting on it right now — nothing was '
              + 'written, and the requests are still waiting; confirm them again in a moment'
            : `task ${uuidToBase62(one.subjectTaskId!)} is being written by a run starting on it right `
              + 'now — nothing was written, and the request is still waiting; confirm it again in a moment',
        });
      }
      if (fence) {
        const locked = await this.handoffs.lockMovesForBatch(tx, ownerId, asked.map((row) => row.id));
        this.handoffs.assertBatchStillAsked(locked, fence);
      }
      const done: Array<{ taskId: string; parentTaskId: string | null; verifiesTaskId: string | null;
        criterionDefinitionId: string | null }> = [];
      for (const { id: handoffId, subjectTaskId } of asked) {
        const taskId = subjectTaskId!;
        const task = await this.applyOneMoveUnderLocks(
          tx, ownerId, userId, handoffId, taskId, from, to, now, credential,
        );
        done.push({
          taskId,
          parentTaskId: task.parentTaskId,
          verifiesTaskId: task.verifiesTaskId,
          criterionDefinitionId: task.criterionDefinitionId,
        });
      }
      return done;
    }, this.transientWriteRetry('tasks.applyMoveApproval')).catch((error) => {
      const fenced = taskFenceConflictMessage(error);
      if (fenced) throw new ConflictException(fenced);
      throw error;
    });
    for (const one of moved) await this.afterMoveCommitted(ownerId, one, from, to);
  }

  /** One move, inside `applyMoves`'s transaction and under its locks (the request row's is taken
   *  here, or was taken for the batch). Throws, writing nothing, when the move is no longer one that
   *  can be made. */
  private async applyOneMoveUnderLocks(
    tx: Prisma.TransactionClient,
    ownerId: string,
    userId: string,
    handoffId: string,
    taskId: string,
    from: string,
    to: string | null,
    now: Date,
    credential?: AuthCredential,
  ) {
    const row = await this.handoffs.lockMoveForConfirmation(tx, ownerId, handoffId, now);
    const refuse = (code: string, requiredAction: string, why: string) => new ConflictException({
      code,
      requiredAction,
      taskId,
      handoffId: row.id,
      handoffState: row.state,
      message: `${why} — nothing was written, and the request is still waiting for an answer`,
    });

    const task = await tx.task.findFirst({
      where: { id: taskId, ownerId },
      select: {
        id: true,
        projectId: true,
        parentTaskId: true,
        verifiesTaskId: true,
        criterionDefinitionId: true,
        supersededByTaskId: true,
      },
    });
    if (!task) {
      throw refuse('MOVE_TASK_SUBJECT_MOVED', 'DENY_THE_REQUEST',
        `task ${uuidToBase62(taskId)} no longer exists, so there is nothing left to move`);
    }
    if (task.projectId !== from) {
      throw refuse('MOVE_TASK_SUBJECT_MOVED', 'DENY_THE_REQUEST',
        `task ${uuidToBase62(taskId)} is no longer in project ${uuidToBase62(from)}, which this `
        + 'request moves it out of'
        + (task.projectId ? ` (it is in ${uuidToBase62(task.projectId)} now)` : ''));
    }
    // §4 R8, as the request was held to it, asked of the answer (HP1): a settled project takes no
    // work, and gives up only a task none of its criteria count. What the task serves is read
    // under this transaction's lock on it, so a declaration made while the request waited counts.
    const ends = await tx.project.findMany({
      where: { id: { in: orderedIds([from, to]) }, ownerId },
      select: { id: true, status: true },
    });
    // A project this read does not find is not open: fail closed, as R8 does. A move out of
    // every project lands nowhere, and nowhere is always open to take it.
    const statusOf = (id: string | null): HandoffProjectFacts =>
      id === null
        ? { status: 'OPEN' }
        : { status: ends.find((end) => end.id === id)?.status ?? 'CANCELLED' };
    const acceptance = decideHandoffAcceptance(statusOf(from), statusOf(to), {
      servesSourceCriterion: await this.handoffs.servesCriterionOf(tx, ownerId, taskId, from),
    });
    if (acceptance.refusal) {
      throw refuse(acceptance.refusal, 'REOPEN_PROJECT_FIRST',
        acceptance.refusal === 'MOVE_TASK_SERVES_SETTLED_CRITERION'
          ? `task ${uuidToBase62(taskId)} serves an acceptance criterion of project `
            + `${uuidToBase62(from)}, which is settled, and a settled project gives up only work `
            + 'none of its criteria count'
          : `project ${to ? uuidToBase62(to) : '(none)'} is not open, and a settled project takes no work until `
            + 'the account owner reopens it. The session that asked for this move can ask them with '
            + `${PROJECT_REOPEN_TOOL} (the project id, why, and the work it plans to add)`);
    }
    await this.handoffs.assertMoveNotLanding(tx, ownerId, taskId, {
      handoffId: row.id,
      handoffState: row.state,
    });
    // What the task will declare over there: the criterion the request named, at its revision
    // NOW — the same snapshot `resolveCriterionDeclarations` takes — read under the target's lock.
    const criterion = row.requestedCriterionDefinitionId && to
      ? await tx.projectAcceptanceCriterionDefinition.findFirst({
          where: { id: row.requestedCriterionDefinitionId, projectId: to, project: { ownerId } },
          select: { id: true, revision: true },
        })
      : null;
    if (row.requestedCriterionDefinitionId && !criterion) {
      throw refuse('MOVE_TASK_CRITERION_GONE', 'DENY_THE_REQUEST',
        `the criterion this request would have the task serve in project ${to ? uuidToBase62(to) : '(none)'} `
        + `(${criterionKeyOf(row.requestedCriterionDefinitionId)}) is no longer one that project `
        + 'states');
    }
    // The hierarchy rules every move meets, with the source's criterion taken back
    // (`criterionKey`), so only the structure is judged here.
    try {
      await this.assertHierarchyConsistent(tx, ownerId, taskId, task, {
        projectId: to,
        criterionKey: criterion ? criterionKeyOf(criterion.id) : null,
      } as UpdateTaskDto);
    } catch (error) {
      if (!(error instanceof BadRequestException) && !(error instanceof NotFoundException)) throw error;
      throw refuse('MOVE_TASK_HIERARCHY_CONFLICT', 'RESOLVE_THE_HIERARCHY_OR_DENY', error.message);
    }
    // §13.6 SU3 from both ends of the link, as `update` asks it of a move (0128 and 0130 refuse
    // the same rows, in a constraint's words): an attempt this task replaced, and the attempt that
    // replaced it, stay in the project it is in.
    const replaced = await tx.task.findMany({
      where: { ownerId, supersededByTaskId: taskId, NOT: { projectId: to } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const successor = task.supersededByTaskId
      ? await tx.task.findFirst({
          where: { id: task.supersededByTaskId, ownerId },
          select: { id: true, projectId: true },
        })
      : null;
    if (replaced.length || (successor && successor.projectId !== to)) {
      throw refuse('MOVE_TASK_HIERARCHY_CONFLICT', 'RESOLVE_THE_HIERARCHY_OR_DENY',
        `task ${uuidToBase62(taskId)} is linked by supersession to `
        + [...replaced.map((other) => other.id), ...(successor ? [successor.id] : [])]
          .map((id) => uuidToBase62(id)).join(', ')
        + ', and a replacement stays in the project of the attempt it replaced');
    }

    const authority = await this.handoffs.approveMoveForConfirmation(tx, row, userId, now);
    await tx.$queryRaw`SELECT set_config('orbit.move_task_handoff_id', ${row.id}, true)`;
    const written = await tx.task.updateMany({
      where: { id: taskId, ownerId, projectId: from },
      data: {
        projectId: to,
        criterionDefinitionId: criterion?.id ?? null,
        criterionRevision: criterion?.revision ?? null,
      },
    });
    await tx.$queryRaw`SELECT set_config('orbit.move_task_handoff_id', '', true)`;
    if (written.count !== 1) {
      throw new Error(`task ${taskId} moved underneath the lock this confirmation holds`);
    }
    await this.handoffs.spend(tx, authority, row.id, taskId, now);
    await tx.activity.create({
      data: {
        actorId: userId,
        type: 'task.moved',
        payload: {
          taskId,
          fromProjectId: from,
          toProjectId: to,
          handoffId: row.id,
          requestedBySessionId: row.requestedBySessionId,
          criterionDefinitionId: criterion?.id ?? null,
          withdrawnCriterionDefinitionId: task.criterionDefinitionId,
        },
        credentialKind: credential?.kind ?? null,
        credentialId: credential?.kind === 'PAT' ? credential.tokenId : null,
      },
    });
    return task;
  }

  /**
   * docs/design/agent-first-landing.md §7.2: the live landing candidates carrying these tasks are cancelled, after the
   * task write committed and with none of its locks held. A failure is logged: the task write stands, and the door that
   * would land the candidate asks about its tasks again (`LandingCandidateService.cancelIfTaskLeft`).
   */
  private async cancelLandingCandidatesOf(ownerId: string, taskIds: readonly string[], reason: string): Promise<void> {
    if (taskIds.length === 0) return;
    await this.landingCandidates?.cancelCandidatesOfTasks({ ownerId, taskIds, reason })
      .catch((error) => this.logger.warn(`landing candidates of ${taskIds.join(', ')} not cancelled: ${(error as Error)?.message ?? error}`));
  }

  /** What a committed move delivers, the same for a single yes and for each move of a batch. */
  private async afterMoveCommitted(
    ownerId: string,
    moved: { taskId: string; parentTaskId: string | null; verifiesTaskId: string | null;
      criterionDefinitionId: string | null },
    from: string,
    to: string | null,
  ): Promise<void> {
    const { taskId } = moved;
    await this.cancelLandingCandidatesOf(ownerId, [taskId], 'a task it carries was moved to another project');
    // §2.9 LS3 rule 3: the project the task left settles its open segment CANCELLED — the work it
    // was landing there is not that project's any more. The target opens its own segment through
    // that project's enqueue. Own transaction, after the move committed.
    await settleTaskSegmentAfterMove(this.prisma, { ownerId, taskId, fromProjectId: from })
      .catch((error) => this.logger.warn(`landing settlement after task move failed: ${(error as Error)?.message ?? error}`));
    // After the commit, what the owner's own move in `update` delivers: the task's row, and both
    // projects — either can be left settled, or holding a criterion that just became ready.
    await this.publishAffectedTaskRows(
      ownerId, [taskId, moved.parentTaskId], [taskId, moved.verifiesTaskId],
    );
    await this.deliverSettledProjects([from, to]);
    await this.deliverReadyCriteria([from, to]);
    await this.deliverUnlandedCriteria([from, to]);
    await this.deliverTaskExceptions([taskId]);
    await this.openItems?.resolveByFact([taskId]);
    await this.openItems?.deliverForTasks([taskId]);
    // And the evidence it brought along, which the project it is in now decides (the same decision
    // that moves the run with it): handed to that project's decider, or — when the move left it
    // quoting a standard the task is no longer held to — sent back to be filed again. A task taken
    // out of every project has no project to decide it, and is left as the owner's own unfiling
    // leaves it.
    if (to) {
      await this.handOverMovedEvidence(ownerId, {
        taskId,
        fromProjectId: from,
        toProjectId: to,
        withdrawnCriterionDefinitionId: moved.criterionDefinitionId,
      });
    }
  }

  /**
   * A confirmed move's evidence hand-over (`undecidable-evidence.ts` says what and why), after the
   * move's commit and from the rows it committed, the way every other delivery of that edge is.
   *
   * Nothing is said when there is nothing undecided: a task that is not EVIDENCE_JUDGMENT, one that
   * has settled, one with no evidence, and one whose latest revision is answered. Nor when the task
   * is no longer where this move put it — a later move hands over its own.
   *
   * A revision the decision door would take in the target is routed through the evidence door again,
   * keyed with the target (`completionEvidenceRevisedFact`'s `movedFromProjectId`). One it would
   * refuse takes the shared undecidable path (`tellEvidenceUndecidable`): each live run of the task
   * is steered with the standard it is held to now, and the target's live coordinator is told the
   * task arrived owing a new revision. Each message is keyed by the revision and the
   * standard, so a repeat says nothing twice; neither revives a conversation that has ended.
   *
   * Like every delivery on this edge, a failure is logged and never reported as a failed move: the
   * move committed. What a failed hand-over leaves is the state before this unit existed — the
   * revision on the target owner's card, or on the run's own waiting-on-you list.
   */
  private async handOverMovedEvidence(
    ownerId: string,
    move: {
      taskId: string;
      fromProjectId: string;
      toProjectId: string;
      withdrawnCriterionDefinitionId: string | null;
    },
  ): Promise<void> {
    try {
      const task = await this.prisma.task.findFirst({
        where: {
          id: move.taskId,
          ownerId,
          projectId: move.toProjectId,
          completionCriterion: 'EVIDENCE_JUDGMENT',
          status: { in: [TaskStatus.OPEN, TaskStatus.IN_PROGRESS] },
        },
        select: {
          id: true,
          title: true,
          projectId: true,
          criterionDefinitionId: true,
          criterionRevision: true,
          acceptanceCriteria: true,
          completionEvidence: {
            orderBy: { revision: 'desc' },
            take: 1,
            select: {
              id: true,
              revision: true,
              criterionRevision: true,
              evidenceDigest: true,
              evidence: true,
              decisions: { select: { id: true }, take: 1 },
            },
          },
        },
      });
      const [latest] = task?.completionEvidence ?? [];
      if (!task || !latest || latest.decisions.length > 0) return;

      // The door's own predicate, asked of the task as it stands in the target.
      if ((await criterionStandingRefusal(this.prisma, task, latest.evidence)) === null) {
        await this.completionInputs?.routeCompletionEvidence(completionEvidenceRevisedFact({
          projectId: move.toProjectId,
          taskId: task.id,
          revision: latest.revision.toString(),
          criterionRevision: latest.criterionRevision,
          evidenceDigest: latest.evidenceDigest,
          movedFromProjectId: move.fromProjectId,
        }));
        return;
      }

      // Not decidable there: the one shared path every undecidable revision takes
      // (`undecidable-evidence.ts`) — the live runs are steered, the target's live coordinator is
      // told, each once per revision and standard.
      const from = await this.prisma.project.findFirst({
        where: { id: move.fromProjectId, ownerId },
        select: { id: true, title: true },
      });
      if (!from) return;
      await tellEvidenceUndecidable(this.prisma, this.sessions, {
        ownerId,
        taskId: task.id,
        cause: {
          kind: 'MOVED',
          from,
          withdrawnCriterionDefinitionId: move.withdrawnCriterionDefinitionId,
        },
      });
    } catch (error) {
      this.logger.warn(`evidence of task ${move.taskId} was not handed over to project `
        + `${move.toProjectId} after its move: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * The cross-project prerequisite edges a plan asks for, and the answer that exists for each.
   *
   * An edge does not move a task between projects, so L1's write decision never sees it as a
   * crossing — and yet "my goal now waits on yours" is the same authority question about a
   * different row. It is asked here, filed under the same table and refused with the same codes.
   *
   * A question is only filed for an edge whose DEPENDENT is in the project this session actually
   * coordinates. A coordinator of A has no standing to ask B to wait on C, and the declaration
   * service would refuse it — so the plan is simply refused instead, which is the honest answer.
   */
  private async resolveDependencyCrossings(
    ownerId: string,
    items: readonly CreateTaskBatchItemDto[],
    identities: readonly HandoffRequestIdentity[],
    tasks: Readonly<Record<string, { projectId: string | null }>>,
    world: ScopeWorld,
    sessionId: string | undefined,
    now: Date,
    frozen: ReadonlySet<number>,
  ): Promise<DependencyCrossings> {
    const answers: Record<string, HandoffApproval | null> = {};
    const edges: DependencyCrossings['edges'] = [];
    if (world.principal === 'USER') return { answers, edges };
    for (const [index, item] of items.entries()) {
      // A replayed winner is a fact, not a plan: its edges were written and its crossings spent by
      // the attempt that committed them. Re-resolving them here would re-judge history against a
      // world that has moved (§3 SC4), and re-spending is what the spend's own compare-and-set
      // exists to refuse.
      if (frozen.has(index)) continue;
      const from = item.projectId ?? null;
      if (!from) continue;
      for (const prerequisiteId of item.dependsOnTaskIds ?? []) {
        const to = tasks[prerequisiteId]?.projectId ?? null;
        if (!to || to === from) continue;
        const declaration: HandoffDeclaration = {
          fromProjectId: from,
          toProjectId: to,
          kind: 'DEPEND_ON_TASK',
          subjectTaskId: prerequisiteId,
          dependentTaskId: null,
          identity: identities[index],
          title: item.title,
          reason: item.handoff?.reason ?? null,
          requestedBySessionId: sessionId ?? '',
        };
        const authority = this.handoffs.authorityOf(ownerId, declaration);
        const existing = await this.handoffs.answerFor(this.prisma, authority, now);
        if (existing) {
          answers[`${index}:${prerequisiteId}`] = existing.approval;
          edges.push({ index, from, prerequisiteId, authority, handoffId: existing.row.id });
          continue;
        }
        // Only a declared crossing files a question, and only from the scope that holds the
        // dependent end. Everything else is refused by the preflight with nothing written.
        if (item.handoff && sessionId && world.scope && world.scope.projectId === from) {
          const filed = await this.handoffs.declare(ownerId, declaration, {
            projectId: world.scope.projectId,
            generation: world.scope.generation,
          }, now);
          answers[`${index}:${prerequisiteId}`] = filed.approval;
          edges.push({ index, from, prerequisiteId, authority, handoffId: filed.row.id });
        } else {
          answers[`${index}:${prerequisiteId}`] = null;
          edges.push({ index, from, prerequisiteId, authority, handoffId: null });
        }
      }
    }
    return { answers, edges };
  }

  /**
   * Everything a plan has to satisfy before any of it is written — all of it, in one answer.
   *
   * Runs before the transaction, so a refused plan costs no row and no lock (AC5). The facts come
   * from bounded reads — one per kind of thing the plan names, not one per item — and the decision
   * itself is `preflightPlan`, which is pure, so the preview card and the write cannot disagree
   * about whether a plan is legal.
   */
  private async assertPlanPreflight(
    ownerId: string,
    items: readonly CreateTaskBatchItemDto[],
    world: ScopeWorld,
    referenced: Readonly<Record<string, PlanTaskFacts>>,
    dependencyAnswers: Readonly<Record<string, HandoffApproval | null>>,
    frozen: ReadonlySet<number>,
    // Unit L7: a dry run REPORTS what refuses instead of throwing it, so the preview lists every
    // finding at once — which is the same completeness property the refusal body has, applied to a
    // call that was never going to write anything.
    options: { throwOnRefusal?: boolean } = {},
  ): Promise<PlanAdmission> {
    const fresh = items.filter((_, index) => !frozen.has(index));
    const projectIds = [...new Set(fresh.map((item) => item.projectId).filter((id): id is string => !!id))];
    const assigneeIds = [...new Set(fresh.map((item) => item.assigneeId).filter((id): id is string => !!id))];
    const providerSlugs = [...new Set(fresh
      .map((item) => item.provider)
      .filter((provider): provider is string => !!provider)
      .filter((provider) => !Object.values(AgentProvider).includes(provider as AgentProvider)))];
    const [projects, workspaces, providers] = await Promise.all([
      projectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: projectIds }, ownerId },
            select: {
              id: true,
              // Unit L7: read for the preview, never for a check. `PLAN_PREFLIGHT_COVERAGE` names
              // every check and none of them matches on prose.
              title: true,
              status: true,
              maxConcurrentTasks: true,
              sessionBudgetPerDay: true,
              coordinatorSessionId: true,
              members: { select: { agentId: true, role: true } },
            },
          })
        : Promise.resolve([]),
      assigneeIds.length
        ? this.prisma.workspace.findMany({
            where: { id: { in: assigneeIds }, ownerId, ...VISIBLE_WORKSPACE },
            select: { id: true, ...taskBindingSelect() },
          })
        : Promise.resolve([]),
      providerSlugs.length
        ? usableProviderScope(this.prisma, ownerId).then((usable) => this.prisma.modelProvider.findMany({
            where: { slug: { in: providerSlugs }, enabled: true, ...usable },
            select: { slug: true },
          }))
        : Promise.resolve([]),
    ]);
    const facts: PlanFacts = {
      items: items.map((item, index) => ({
        index,
        frozen: frozen.has(index),
        ref: item.ref ?? null,
        projectId: item.projectId ?? null,
        parentTaskId: item.parentTaskId ?? null,
        parentRef: item.parentRef ?? null,
        verifiesTaskId: item.verifiesTaskId ?? null,
        verifiesRef: item.verifiesRef ?? null,
        // As the request spells them, unresolved: the pairing predicate resolves the criterion the
        // same way the write does, so an item that declares nothing is judged as the row it would
        // become rather than by this module's own guess at what a default means.
        completionCriterion: item.completionCriterion ?? null,
        completionPolicy: item.completionPolicy ?? null,
        dependsOnTaskIds: item.dependsOnTaskIds ?? [],
        dependsOnRefs: item.dependsOnRefs ?? [],
        assigneeId: item.assigneeId ?? null,
        listId: item.listId ?? null,
        autoRunWhenReady: item.autoRunWhenReady !== false,
      })),
      world: {
        principal: world.principal,
        projects: Object.fromEntries(projects.map((project) => [project.id, {
          title: project.title,
          status: project.status as 'OPEN' | 'DONE' | 'CANCELLED',
          maxConcurrentTasks: project.maxConcurrentTasks,
          sessionBudgetPerDay: project.sessionBudgetPerDay,
          memberWorkspaceIds: new Set(project.members.map((member) => member.agentId)),
        }])),
        tasks: referenced,
        workspaces: Object.fromEntries(workspaces.map((row) => [row.id, { hasRunner: !!taskBindingRunner(row) }])),
        dependencyAnswers,
      },
    };
    const findings = preflightPlan(facts);
    const refusals = planPreflightRefusals(findings);
    if (refusals.length && options.throwOnRefusal !== false) {
      throw new BadRequestException(planPreflightRefusalBody(findings, facts));
    }
    for (const warning of findings) {
      this.logger.warn(
        `plan preflight: ${warning.code} on item ${warning.index} (${warning.dimension})`,
      );
    }
    return {
      findings,
      facts,
      workspaceIds: assigneeIds,
      providerSlugs,
      // Only the facts that DECIDED something: the referenced tasks of fresh items, the projects
      // they land in, the workspaces and providers they name. A frozen item's world is not in here
      // — it is not being written, so nothing about it can drift into a refusal.
      snapshot: this.planAuthoritySnapshot(projects, workspaces, providers, Object.fromEntries(
        Object.entries(referenced).filter(([id]) => fresh.some((item) =>
          item.parentTaskId === id
          || item.verifiesTaskId === id
          || (item.dependsOnTaskIds ?? []).includes(id))),
      )),
    };
  }

  /**
   * Whether this plan has anything for the preflight to decide.
   *
   * §4 R1 puts the owner outside the scope contract, and AC5 is explicit that their path pays not
   * one extra query for a boundary that does not apply to it — a promise this unit keeps as
   * literally as L3 did. Every REFUSE the preflight can produce for a USER write is either already
   * answered inside the transaction (the hierarchy rules, under the owner lock, where the answer
   * still has to be true when the row is written) or is about a crossing the owner cannot make (§4
   * R1 again: their edge is an authorization in itself).
   *
   * There used to be one exception — the claim only a caller could make, "I planned this against
   * acceptance epoch N". Migration 0229 removed the epoch, so there is no such claim to honour and
   * the principal is the whole of it.
   */
  private planNeedsPreflight(world: ScopeWorld): boolean {
    return world.principal !== 'USER';
  }

  /** Every existing task a plan names, by id — the world its structural checks are judged against. */
  private async referencedTaskFacts(
    ownerId: string,
    items: readonly CreateTaskBatchItemDto[],
  ): Promise<Record<string, PlanTaskFacts>> {
    const ids = [...new Set(items.flatMap((item) => [
      item.parentTaskId,
      item.verifiesTaskId,
      ...(item.dependsOnTaskIds ?? []),
    ]).filter((id): id is string => !!id))];
    if (!ids.length) return {};
    const rows = await this.prisma.task.findMany({
      where: { id: { in: ids }, ownerId },
      select: { id: true, projectId: true, verifiesTaskId: true },
    });
    return Object.fromEntries(rows.map((row) => [row.id, {
      projectId: row.projectId,
      verifiesTaskId: row.verifiesTaskId,
    }]));
  }


  /**
   * Unit L4: every fact that decided this plan, captured at preflight and re-read before the first
   * write.
   *
   * The rule it enforces is one sentence: a field that decided REFUSE or ALLOW has to still say the
   * same thing inside the transaction that acts on it. The preflight reads the world without locks —
   * that is what makes it cheap and what makes a refusal cost nothing — so between it and the first
   * INSERT a project can be reopened (a new acceptance epoch, still OPEN), a workspace can be
   * soft-deleted, a configured provider can be disabled, a budget can be lowered. Each of those
   * would leave a plan admitted on a world that no longer exists, and none of them is visible to
   * `refenceProjectScope`, which is about the coordination scope and answers a different question.
   *
   * So: snapshot at preflight, re-read under the locks, compare field by field, and refuse the
   * WHOLE plan on any drift — no task, no edge, no approval spent. One helper for a single create
   * and for a fifty-item batch, because two copies of this would be two answers to "was the plan
   * still legal", and the one that drifted would be the one nobody ran.
   */
  private planProjectIdentityDigest(project: {
    coordinatorSessionId: string | null;
    members: ReadonlyArray<{ agentId: string; role: string }>;
  }): string {
    return createHash('sha256')
      .update(JSON.stringify([
        'plan-identity:v1',
        project.coordinatorSessionId ?? null,
        [...project.members]
          .map((member) => [member.agentId, member.role] as const)
          .sort(([a, aRole], [b, bRole]) => (a === b ? (aRole < bRole ? -1 : 1) : a < b ? -1 : 1)),
      ]))
      .digest('hex');
  }

  private planAuthoritySnapshot(
    projects: ReadonlyArray<{
      id: string;
      status: string;
      maxConcurrentTasks: number;
      sessionBudgetPerDay: number | null;
      coordinatorSessionId: string | null;
      members: ReadonlyArray<{ agentId: string; role: string }>;
    }>,
    workspaces: ReadonlyArray<{ id: string }>,
    providers: ReadonlyArray<{ slug: string }>,
    tasks: Readonly<Record<string, PlanTaskFacts>>,
  ): PlanAuthoritySnapshot {
    return {
      projects: Object.fromEntries(projects.map((project) => [project.id, {
        status: project.status,
        maxConcurrentTasks: project.maxConcurrentTasks,
        sessionBudgetPerDay: project.sessionBudgetPerDay,
        identityDigest: this.planProjectIdentityDigest(project),
      }])),
      workspaceIds: workspaces.map((workspace) => workspace.id).sort(),
      providerSlugs: providers.map((provider) => provider.slug).sort(),
      taskProjects: Object.fromEntries(
        Object.entries(tasks).map(([id, facts]) => [id, facts.projectId]),
      ),
    };
  }

  /**
   * Rank 15: the execution identity a plan was admitted against, locked before anything is written.
   *
   * `workspace` and `model_provider` are the two relations a plan's REFUSALS depend on that no
   * other lock in this transaction covers. Both are taken `FOR SHARE` — the mode that conflicts
   * with the `FOR NO KEY UPDATE` an ordinary `UPDATE` takes, which is what a soft-delete and a
   * disable both are; `FOR KEY SHARE` would be a lock that does not conflict with the write it is
   * protecting against, which is a comment rather than a lock.
   *
   * Rank 15 — after the owner mutex, before the task lists — is where they belong in the canonical
   * order: a task write already takes both relations' rows through its own foreign keys at
   * `FOR KEY SHARE`, and neither relation's writers wait on anything this transaction holds
   * (`WorkspacesService.remove` takes its own row `FOR UPDATE` and then waits for nothing;
   * `ProvidersService.update` writes one row and commits), so this adds an ordering, not an edge.
   */
  private async lockPlanExecutionIdentity(
    tx: Prisma.TransactionClient,
    ownerId: string,
    workspaceIds: readonly string[],
    providerSlugs: readonly string[],
  ): Promise<void> {
    const ids = orderedIds(workspaceIds);
    const slugs = [...new Set(providerSlugs)].sort();
    if (!ids.length && !slugs.length) return;
    // Rank 10 FIRST, unconditionally, in the mode the INSERT's own foreign key takes anyway.
    // Without it this is an inversion: a plain create with an assignee takes no rank-10 lock of its
    // own (`lockDependencyGraph` is conditional on the write restructuring the graph), so it would
    // take `workspace` at 15 and then reach back to `user` at 10 when the row is written — exactly
    // the shape the canonical order exists to make impossible. Re-locking a row this transaction
    // already holds at FOR UPDATE costs nothing.
    await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ${ownerId}::uuid FOR KEY SHARE`;
    if (ids.length) {
      await tx.$queryRaw`
        SELECT "id" FROM "workspace"
        WHERE "id" = ANY(${ids}::uuid[]) AND "owner_id" = ${ownerId}::uuid
        ORDER BY "id"
        FOR SHARE`;
    }
    if (slugs.length) {
      await tx.$queryRaw`
        SELECT "id" FROM "model_provider"
        WHERE "slug" = ANY(${slugs}::text[])
          AND ${usableProviderSql('"model_provider"', Prisma.sql`${ownerId}::uuid`)}
        ORDER BY "id"
        FOR SHARE`;
    }
  }

  /**
   * The same facts, read again under the locks this transaction now holds, and compared.
   *
   * Called after `refenceProjectScope` (rank 40) and before the first row is written. The project
   * rows are already held `FOR NO KEY UPDATE` by that fence, so a reopen — which writes `status`
   * and `acceptance_epoch` on the same row — is either wholly before this read or wholly after this
   * transaction. The workspaces and providers were taken at rank 15 above. The referenced tasks are
   * taken here at rank 50, `FOR SHARE`, in one sorted statement.
   */
  private async assertPlanAuthorityUnchanged(
    tx: Prisma.TransactionClient,
    ownerId: string,
    snapshot: PlanAuthoritySnapshot,
  ): Promise<void> {
    const drift = (what: string): never => {
      throw new ConflictException({
        code: 'PLAN_AUTHORITY_MOVED',
        message:
          `${what} changed while this plan was being admitted — nothing was written; re-read the `
          + 'world and submit the plan again',
        requiredAction: 'RE_DERIVE_SCOPE',
      });
    };
    const projectIds = orderedIds(Object.keys(snapshot.projects));
    if (projectIds.length) {
      const rows = await tx.project.findMany({
        where: { id: { in: projectIds }, ownerId },
        select: {
          id: true,
          status: true,
          maxConcurrentTasks: true,
          sessionBudgetPerDay: true,
          coordinatorSessionId: true,
          members: { select: { agentId: true, role: true } },
        },
      });
      if (rows.length !== projectIds.length) drift('a project this plan files into');
      for (const row of rows) {
        const before = snapshot.projects[row.id];
        if (before.status !== String(row.status)) drift('a project status');
        if (before.maxConcurrentTasks !== row.maxConcurrentTasks) drift('a project concurrency budget');
        if (before.sessionBudgetPerDay !== row.sessionBudgetPerDay) drift('a project session budget');
        if (before.identityDigest !== this.planProjectIdentityDigest(row)) {
          drift('a project team or its coordinator');
        }
      }
    }
    if (snapshot.workspaceIds.length) {
      const rows = await tx.workspace.findMany({
        where: { id: { in: snapshot.workspaceIds }, ownerId, ...VISIBLE_WORKSPACE },
        select: { id: true },
      });
      if (rows.length !== snapshot.workspaceIds.length) drift('an assignee workspace');
    }
    if (snapshot.providerSlugs.length) {
      const rows = await tx.modelProvider.findMany({
        where: {
          slug: { in: snapshot.providerSlugs },
          enabled: true,
          ...(await usableProviderScope(tx, ownerId)),
        },
        select: { slug: true },
      });
      if (new Set(rows.map((row) => row.slug)).size !== snapshot.providerSlugs.length) {
        drift('a configured provider');
      }
    }
    const taskIds = orderedIds(Object.keys(snapshot.taskProjects));
    if (taskIds.length) {
      const rows = await tx.$queryRaw<Array<{ id: string; project_id: string | null }>>(Prisma.sql`
        SELECT "id", "project_id" FROM "task"
         WHERE "id" = ANY(${taskIds}::uuid[]) AND "owner_id" = ${ownerId}::uuid
         ORDER BY "id"
         FOR SHARE
      `);
      if (rows.length !== taskIds.length) drift('a task this plan links to');
      for (const row of rows) {
        if ((snapshot.taskProjects[row.id] ?? null) !== (row.project_id ?? null)) {
          drift('the project of a task this plan links to');
        }
      }
    }
  }

  /**
   * The dependency crossings again, inside the transaction, under a lock on the prerequisites.
   *
   * The preflight reads a prerequisite's project without a lock, and `project_id` is not a key
   * column — an ordinary move takes `FOR NO KEY UPDATE`, which nothing in that read conflicts with.
   * So between the preflight and this transaction a prerequisite can move, turning an in-project
   * edge into a crossing nobody approved. Here the rows are taken `FOR SHARE` (rank 50, sorted,
   * the mode that DOES conflict with a move) and the question is asked again against what they say
   * now. A refusal aborts the whole batch, which is the only honest answer: an approval that was
   * about one shape of the graph is not an approval about another.
   */
  private async assertDependencyCrossingsAtEffect(
    tx: Prisma.TransactionClient,
    ownerId: string,
    edges: ReadonlyArray<{ from: string | null; prerequisiteId: string; authority: HandoffAuthority | null }>,
    now: Date,
  ): Promise<void> {
    const ids = orderedIds(edges.map((edge) => edge.prerequisiteId));
    if (!ids.length) return;
    const rows = await tx.$queryRaw<Array<{ id: string; project_id: string | null }>>(Prisma.sql`
      SELECT "id", "project_id" FROM "task"
       WHERE "id" = ANY(${ids}::uuid[]) AND "owner_id" = ${ownerId}::uuid
       ORDER BY "id"
       FOR SHARE
    `);
    const projectOf = new Map(rows.map((row) => [row.id, row.project_id]));
    for (const edge of edges) {
      const to = projectOf.get(edge.prerequisiteId) ?? null;
      if (!edge.from || !to || to === edge.from) continue;
      const answer = edge.authority
        ? await this.handoffs.answerFor(tx, edge.authority, now)
        : null;
      const refusal = dependencyCrossingRefusal(answer?.approval ?? null);
      if (refusal) {
        throw new ForbiddenException({
          code: refusal,
          message:
            'this edge would make one project wait on another project\'s work and no approval names '
            + 'it — nothing was written',
          requiredAction: 'AWAIT_HANDOFF_APPROVAL',
        });
      }
    }
  }

  /**
   * The conversation turn a task create belongs to, or undefined. The inbox delivers at most one
   * message/shell turn IN_FLIGHT per session at a time (the claim SQL only hands out a PENDING one
   * when none is in flight), so this is unambiguous. A redelivered turn keeps its row id, which is
   * precisely what lets the idempotency key below match between a turn's first run and its re-run.
   */
  private async currentTurnId(sessionId: string): Promise<string | undefined> {
    const turn = await this.prisma.conversationTurn.findFirst({
      where: { sessionId, status: 'IN_FLIGHT', kind: { in: ['message', 'shell'] } },
      orderBy: { seq: 'desc' },
      select: { id: true },
    });
    return turn?.id;
  }

  /**
   * The row already committed for an idempotent write, or null — the ONE place that question is
   * asked and the ONE place the answer is validated.
   *
   * Every path that can find a winner comes through here: the pre-read before the transaction, the
   * find-or-create inside the batch's transaction, and BOTH P2002 read-backs (the single create's
   * catch and the batch's supersession reconstruction). Those last two used to call `findUnique`
   * directly and return whatever came back, which meant the validator was a thing the happy path
   * did and the race path skipped — and the race path is the only one an attacker or a fault can
   * reach on purpose.
   *
   * `idempotency_key` is unique across the WHOLE table and is written by other subsystems under
   * their own templates, so "a row exists under this key" is not "this request already ran". Four
   * facts are checked, and a failure of any is a typed 409 with nothing written:
   *
   *   - **owner** — a key held by another tenant is neither a miss (that would send this write into
   *     an INSERT that can only fail on the index, surfacing a raw P2002) nor a hit (that would be
   *     a cross-tenant read of somebody else's task).
   *   - **operation and payload** — the key is REBUILT from the winner's own persisted title and
   *     description, this request's session and turn, and this operation's discriminator. A row
   *     that does not reproduce the key it is filed under was written by something other than this
   *     request: a raw fault, a repair script, another operation reusing the column.
   *   - **request identity** — the winner's `creator_session_id` must be the session asking. The
   *     rebuild above already binds the session (it is in the preimage), but the rebuild cannot see
   *     a row whose stored session was altered after the fact, and this can.
   *
   * `db` so the batch can ask inside its transaction, where the answer has to be the one its own
   * inserts will see.
   */
  private async idempotencyWinner(
    db: Pick<Prisma.TransactionClient, 'task'>,
    ownerId: string,
    write: IdempotentTaskWrite,
  ): Promise<Task | null> {
    const idempotencyKey = this.taskIdempotencyKey(write);
    const existing = await db.task.findUnique({ where: { idempotencyKey } });
    if (!existing) return null;
    const mismatch = (why: string): never => {
      // Deliberately says nothing about the row it refused: the caller has not been shown to own
      // it, so naming its id, its title or its account would be the leak this branch exists to
      // prevent. `why` is the SHAPE of the disagreement, which is all a retry needs.
      throw new ConflictException(
        `that idempotency key is already held by a different write (${why}) — `
          + 'nothing was written; retry with a new request',
      );
    };
    if (existing.ownerId !== ownerId) mismatch('different account');
    if ((existing.creatorSessionId ?? null) !== (write.sessionId ?? null)) mismatch('different session');
    if ((existing.acceptanceCommand ?? null) !== (write.acceptanceCommand ?? null)) {
      mismatch('different acceptance command');
    }
    if (
      (existing.acceptanceExpectedExitCode ?? null)
      !== (write.acceptanceExpectedExitCode ?? null)
    ) {
      mismatch('different expected exit code');
    }
    // Optional on purpose: pre-N1 callers never declared this field, so their replay remains
    // compatible. Once a caller does declare it, handing back a row with another criterion would
    // turn an idempotent retry into a different completion contract.
    if (
      write.completionCriterion != null
      && existing.completionCriterion !== write.completionCriterion
    ) mismatch('different completion criterion');
    if (
      (existing.completionCriterionOverrideReason ?? null)
        !== normaliseTaskCriterionOverrideReason(write.completionCriterionOverrideReason)
    ) mismatch('different completion criterion override reason');
    if (
      write.fixesOpenItemId !== undefined
      && (existing.fixesOpenItemId ?? null) !== (write.fixesOpenItemId ?? null)
    ) mismatch('different fixes open item');
    // A caller's key does not hash the payload, so the payload is compared: the same key with
    // another title or description is a different write, refused like any other mismatch.
    if (write.callerKeyed) {
      if (existing.title.trim() !== write.title.trim()) mismatch('different title');
      if ((existing.description ?? '').trim() !== (write.description ?? '').trim()) {
        mismatch('different description');
      }
    }
    // The winner rebuilt from what it actually holds. Same operation, same session, same turn, same
    // normalised payload — or it is not this write's earlier attempt.
    const rebuilt = this.taskIdempotencyKey({
      operation: write.operation,
      sessionId: write.sessionId,
      turnId: write.turnId,
      title: existing.title,
      description: existing.description,
      callerKeyed: write.callerKeyed,
    });
    if (rebuilt !== existing.idempotencyKey) mismatch('different operation or payload');
    return existing;
  }

  /**
   * A replay that asks for a different project than the row it is being handed.
   *
   * Not a refusal: the write already happened, under the scope that made it, and §6 says a later
   * takeover does not reach back into it. But it is worth a line — a retry that changed its mind
   * about where the work belongs is a coordinator whose plan moved between attempts, and the only
   * place that is visible is here.
   */
  private auditReplayedProject(winner: Task, requestedProjectId?: string | null): void {
    if (requestedProjectId === undefined) return;
    if ((requestedProjectId ?? null) === (winner.projectId ?? null)) return;
    this.logger.warn(
      `project scope replay: an idempotent retry asked for a different project than the row it `
      + `already committed; the committed project stands (task ${uuidToBase62(winner.id)})`,
    );
  }

  /**
   * §4 a second time, inside the transaction that writes the row, under the project's own lock.
   *
   * The admission before the transaction reads the world and decides. Between that read and the
   * INSERT there is a window, and a rotation is precisely the thing that can commit inside it: T1
   * derives scope (A, G) and is allowed; T2 atomically rotates the coordinator to a new session and
   * G+1 and commits; T1 then writes into A, authorized by a fact that is no longer true. Nothing
   * downstream would notice — the row is indistinguishable from one the CURRENT holder wrote, which
   * is §0's incident with a race in place of a mistake.
   *
   * Closing it needs two things, and one of them is not enough on its own:
   *
   *  1. **The lock.** `FOR NO KEY UPDATE` on the project row, which is what a rotation's own
   *     `UPDATE "project" SET "coordinator_session_id" = …` must take to commit. Whichever of the
   *     two gets it first is the one that happened first; there is no third outcome.
   *  2. **The re-read.** Holding a lock proves nothing about what was read before it. So the scope
   *     is derived AGAIN from the locked world, and the decision is re-run — with the scope the
   *     admission acted under presented as the claim. That is not a second, parallel rule: it is
   *     §4 R2/R3 doing exactly what they were written for, with the server's own earlier reading in
   *     the place a client's token would be. A rotation therefore refuses with
   *     `COORDINATOR_GENERATION_MOVED` and `YIELD_TO_CURRENT_SCOPE`, which is the same answer a
   *     stale client gets, because it is the same fact.
   *
   * Rank 40 in the canonical lock order (`common/lock-order.ts`) — after the owner mutex, the task
   * lists and the creator Sessions, before any task row — which is where this path ALREADY takes
   * the project row for `project_acceptance_reopen`. Same rank, same mode, same UUID ordering, so
   * it adds no edge to the lock graph and no new deadlock is reachable through it.
   *
   * Replays never reach here: the idempotency winner is returned before the transaction opens, so a
   * write that already committed is never re-decided by a scope that has moved since (§3 SC4).
   */
  private async refenceProjectScope(
    tx: Prisma.TransactionClient,
    ownerId: string,
    actingSessionId: string | undefined,
    admitted: ScopeWorld,
    writes: ReadonlyArray<ScopeWriteInput & { boundProjectId: string | null }>,
    /**
     * Projects the SAME transaction takes at rank 40 for another reason — the supersession
     * pre-lock. Folded into this one sorted pass and taken here, so the transaction's rank-40
     * acquisitions are one non-decreasing sequence rather than two overlapping ones: a later
     * statement re-locking a row already held is free, while a smaller id taken after a larger one
     * is the only shape at this rank that could make a cycle.
     */
    /**
     * Every project this plan touched at admission time: the project each fresh item is bound to,
     * the scope a declared crossing derives its authority FROM, the far end of every cross-project
     * edge, and any project another mechanism in this transaction pre-locks (the supersession).
     *
     * Required, and checked below rather than defaulted. It was a defaulted `alsoLock` before, and
     * that shape hid two holes at once: an ordinary USER plan passed nothing and locked NO project
     * at all — leaving the acceptance epoch, the status and the budget this plan was admitted
     * against free to move between the read and the INSERT — and a declared crossing passed only
     * the project it lands IN, while the generation authorising it is read from the project it
     * comes FROM. A parameter with a default is a parameter a call site can forget.
     */
    planProjects: ReadonlyArray<string | null | undefined>,
  ): Promise<void> {
    const fenced = admitted.principal === 'USER'
      // §4 R1: the owner is outside this contract, so there is no scope to re-decide for them.
      // The LOCKS below are still taken — unit L4 gave this transaction a second reason to hold
      // the project rows, and that reason applies to every principal: a plan admitted against an
      // acceptance epoch, a status or a budget read without a lock has to re-read them under one
      // before it writes, and the owner's plans are admitted the same way.
      ? []
      : writes.filter((write) => write.boundProjectId !== null || write.currentProjectId !== null);
    // Sorted by UUID (§8.6 LO2), one statement each, so two writers touching the same two projects
    // in opposite request orders cannot make a cycle.
    const projectIds = [...new Set([
      ...writes.flatMap((write) => [write.boundProjectId, write.currentProjectId]),
      ...planProjects,
    ].filter((id): id is string => !!id))].sort();
    // The invariant, asserted where it can actually be violated: every project the plan writes into
    // or authorises against is in the set this transaction is about to lock. A call site that
    // forgets one does not silently take fewer locks — it fails here, on every request, loudly.
    for (const write of writes) {
      for (const projectId of [write.boundProjectId, write.currentProjectId]) {
        if (projectId && !projectIds.includes(projectId)) {
          throw new Error(`plan project set is missing ${projectId} — the fence would not lock it`);
        }
      }
    }
    if (admitted.scope && writes.some((write) => write.operation === 'HANDOFF_TASK')
        && !projectIds.includes(admitted.scope.projectId)) {
      throw new Error(
        'plan project set is missing the scope a declared crossing derives its authority from',
      );
    }
    if (!projectIds.length) return;
    for (const projectId of projectIds) {
      await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${projectId}::uuid FOR NO KEY UPDATE`;
    }
    // Nothing to re-decide: this call exists only to take the caller's rank-40 locks in one sorted
    // pass with the fence's — because the caller is the owner, or because it had none of its own.
    if (!fenced.length || admitted.principal === 'USER') return;
    const scope = await this.deriveProjectScope(tx, ownerId, actingSessionId);
    // A run's scope is the project of the task it executes, so a task MOVED between the admission
    // and this lock — the account owner confirming a MOVE_TASK, which takes its run with it (unit
    // L4) — moves the run's scope with it. Nothing was taken over, and R3's "yield, do not retry"
    // would tell a run that still holds its task to stop. It is the stale snapshot
    // TASK_FACT_SCOPE_MOVED names instead: nothing was written, and the same write sent again is
    // admitted under the scope the run holds now. A coordinator's or a judgment's scope that moved
    // is still R3's below.
    if (admitted.scope && scope && scope.projectId !== admitted.scope.projectId
      && await this.scopeFollowsTask(tx, ownerId, actingSessionId)) {
      throw new ConflictException({
        code: TASK_FACT_SCOPE_MOVED,
        requiredAction: 'RETRY',
        message:
          'the task this session is executing was moved into another project while this write was '
          + 'being prepared — nothing was written; send it again',
      });
    }
    const projectStatus = await this.projectScopeStatuses(tx, ownerId, [
      ...projectIds,
      scope?.projectId,
    ]);
    // The claim being checked is the server's OWN earlier reading, expressed the way §2 spells a
    // scope on the wire. A caller-supplied token has already been compared against it before the
    // transaction, so substituting this one loses nothing and states more.
    const presented = admitted.scope ? derivedScopeToken(admitted.scope) : undefined;
    for (const write of fenced) {
      // The other half of the same window, for an edit: the TASK can be re-filed between the
      // admission and this transaction, and an edit authorised against the project it used to be
      // in is the same defect seen from the row's side. Re-read under the lock this transaction
      // now holds on that project — a move out of it has to take the same row (0127's reopen
      // reaches both ends), so what is read here cannot change before the write.
      const currentProjectId = write.operation === 'UPDATE_TASK' && write.taskId
        ? ((await tx.task.findFirst({
            where: { id: write.taskId, ownerId },
            select: { projectId: true },
          }))?.projectId ?? null)
        : write.currentProjectId;
      const outcome = admitProjectScopeWrite(this.scopeRequest(
        actingSessionId ? (scope ? 'COORDINATOR' : 'WORKER') : 'USER',
        scope,
        // The bound project, not what the caller asked for: what is fenced is the write that is
        // about to happen, including the project the server derived for it.
        { ...write, currentProjectId, requestedProjectId: write.boundProjectId, scopeToken: presented },
        projectStatus,
      ));
      if (!outcome.outcome || outcome.outcome.decision === 'ALLOW') continue;
      if (admitted.mode === 'observe') {
        this.logger.warn(
          `project scope observe (effect): ${outcome.outcome.code} at ${outcome.outcome.rule}`,
        );
        continue;
      }
      throw new ForbiddenException(scopeRefusalBody(outcome.outcome, write.taskId));
    }
  }

  /**
   * A best-effort key that collapses the SAME task created twice inside one turn — the shape of a
   * redelivered turn re-running its side effects (a lease expiry hands the turn back and the engine
   * re-creates the tasks it already created; see the runner's redelivery double-run). Scoped by
   * turnId so two DIFFERENT turns that each legitimately create an identically worded task are
   * never merged. The tradeoff — two byte-identical creates within ONE turn collapse to one — is
   * deliberate and far rarer than the duplicate it prevents.
   *
   * The preimage is (operation, session, turn, normalised payload), and every one of those four is
   * an INPUT rather than a literal spelled at the call site. That is what lets `idempotencyWinner`
   * verify a row instead of assuming one: it rebuilds this key from the winner's own persisted
   * columns and this request's identity, and a row that does not reproduce its own key is not this
   * request's earlier attempt whatever the column says.
   *
   * The operation reaches the preimage through `IDEMPOTENCY_OPERATION_TAG`, which is frozen: the
   * descriptor is for readers, the byte is for the rows already on disk.
   */
  private taskIdempotencyKey(write: IdempotentTaskWrite): string {
    // A caller-keyed preimage is (operation, session, key slot): the key names the write, and
    // `idempotencyWinner` compares the payload instead of hashing it.
    const preimage = write.callerKeyed
      ? [IDEMPOTENCY_OPERATION_TAG[write.operation], write.sessionId, write.turnId]
      : [
        IDEMPOTENCY_OPERATION_TAG[write.operation],
        write.sessionId,
        write.turnId,
        write.title.trim(),
        (write.description ?? '').trim(),
      ];
    return createHash('sha256').update(JSON.stringify(preimage)).digest('hex');
  }

  /** True for a unique-constraint violation — the idempotency index firing on a concurrent re-run
   *  that raced past the pre-check. */
  private isDuplicateKey(e: unknown): boolean {
    return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
  }

  /** `assignedTo`: the workspaces a token confined to them may see (`workspaceConfinement`). */
  async list(
    ownerId: string,
    query: Pick<ListTasksPageQuery, 'creatorSessionId'> = {},
    assignedTo?: readonly string[],
  ) {
    const where: Prisma.TaskWhereInput = { ownerId };
    if (assignedTo) where.assigneeId = { in: [...assignedTo] };
    // The paged list's scope of the same name, for the native task list, which reads this one.
    if (query.creatorSessionId) {
      if (!UUID_RE.test(query.creatorSessionId)) throw new BadRequestException('invalid creator session id');
      where.creatorSessionId = query.creatorSessionId;
    }
    const tasks = await this.prisma.task.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        // runner is included so the batch-run modal can show which runners back the
        // selection and pre-fill the concurrency from their current cap.
        assignee: { select: taskListAssigneeSelect() },
        _count: { select: { comments: true } },
      },
    });
    const [withRun, states] = await Promise.all([
      this.withRunning(ownerId, tasks),
      this.dependencyStatesFor(ownerId, tasks.map((t) => t.id)),
    ]);
    return withRun.map((t) => {
      const dependencyState = states.get(t.id) ?? 'NONE';
      // `blocked` drives the list's lock indicator: dependency readiness, the same predicate
      // execute/batch dispatch apply. 0205's control-plane obligation was the second half of it
      // until 0224 removed it.
      return { ...t, dependencyState, blocked: !canRun(dependencyState) };
    });
  }

  /**
   * The exact lightweight row used by task lists, for an incremental `task.changed` refresh.
   *
   * `GET /tasks/:id` deliberately hydrates comments, every run and both dependency directions;
   * using that detail payload as a list invalidation would replace one whole-list reload with a
   * different unbounded read. This endpoint instead reuses `TASK_LIST_SELECT`, derives the live
   * list overlays, and asks the Ready tab's authoritative predicate for this one id. Every overlay
   * read is restricted to this id, and the owned row is established first so an unknown/cross-
   * tenant id has the same 404 semantics as the detail endpoint without reading any relations.
   */
  async listRow(ownerId: string, id: string) {
    if (!UUID_RE.test(id)) throw new NotFoundException('task not found');
    const task = await this.prisma.task.findFirst({
      where: { id, ownerId },
      select: TASK_LIST_SELECT,
    });
    if (!task) throw new NotFoundException('task not found');

    const [withRun, states, runnable, awaitingIds] = await Promise.all([
      this.withRunning(ownerId, [task], true),
      this.dependencyStatesFor(ownerId, [id]),
      this.runnableTask(ownerId, id),
      this.awaitingOwnerConfirmation(ownerId, [task]),
    ]);
    const dependencyState = states.get(id) ?? 'NONE';
    return {
      ...withRun[0],
      dependencyState,
      blocked: !canRun(dependencyState),
      runnable,
      awaitingOwnerConfirmation: awaitingIds.awaiting.has(id),
      confirmationUnderReview: awaitingIds.underReview.has(id),
    };
  }

  /**
   * Cursor-paged task list for interactive clients. Filters run in PostgreSQL so the
   * browser never has to download an owner's entire task history just to search or open
   * one status tab. GET /tasks remains as a compatibility endpoint for existing runners.
   */
  listPage(ownerId: string, query: ListTasksPageQuery = {}) {
    // Build the key from the public query fields in a fixed order. URL parameter order therefore
    // cannot split equivalent requests, while explicitly different values (including label order)
    // remain isolated. The promise disappears on settlement; this never serves stale page data.
    const key = JSON.stringify([
      ownerId,
      query.cursor,
      query.limit,
      query.status,
      query.listId,
      query.projectId,
      query.assigneeId,
      query.labels,
      query.q,
      query.counts,
      query.creatorSessionId,
      query.minPriority,
    ]);
    return this.listPageSingleFlight.run(key, () =>
      this.serializeListPage(ownerId, () => this.loadListPage(ownerId, query)),
    );
  }

  /**
   * Keep page query groups for one owner from competing for the whole Prisma pool. Different owners
   * retain independent tails, and every tail resolves even when its query failed so the next query
   * can proceed. The identity check removes only the final tail in a chain.
   */
  private serializeListPage<T>(ownerId: string, start: () => Promise<T>): Promise<T> {
    const previous = this.listPageOwnerTails.get(ownerId);
    const run = previous ? previous.then(start) : start();
    let tail!: Promise<void>;
    const clear = () => {
      if (this.listPageOwnerTails.get(ownerId) === tail) {
        this.listPageOwnerTails.delete(ownerId);
      }
    };
    tail = run.then(clear, clear);
    this.listPageOwnerTails.set(ownerId, tail);
    return run;
  }

  private async loadListPage(ownerId: string, query: ListTasksPageQuery) {
    const limit = query.limit === undefined ? DEFAULT_TASK_PAGE_SIZE : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TASK_PAGE_SIZE) {
      throw new BadRequestException(`limit must be an integer from 1 to ${MAX_TASK_PAGE_SIZE}`);
    }

    const countsMode = query.counts?.trim().toLowerCase();
    if (countsMode !== undefined && countsMode !== 'none' && countsMode !== 'total') {
      throw new BadRequestException("counts must be 'none' or 'total' when set");
    }

    const status = query.status?.trim().toUpperCase();
    const runnableOnly = status === 'RUNNABLE';
    const runningOnly = status === 'RUNNING';
    let statuses: TaskStatus[] | undefined;
    if (status === 'ONGOING') statuses = [TaskStatus.OPEN, TaskStatus.IN_PROGRESS];
    else if (status && !runnableOnly && !runningOnly) {
      if (!Object.values(TaskStatus).includes(status as TaskStatus)) {
        throw new BadRequestException('invalid task status');
      }
      statuses = [status as TaskStatus];
    }

    const scopedWhere: Prisma.TaskWhereInput = { ownerId };
    if (query.listId === 'none') scopedWhere.listId = null;
    else if (query.listId) {
      if (!UUID_RE.test(query.listId)) throw new BadRequestException('invalid task list id');
      scopedWhere.listId = query.listId;
    }
    // Scope, not filter, for the same reason a label is: the tallies have to describe the project
    // being asked about, or a coordinator reads its own progress off the whole account's numbers.
    // `none` is the Tasks page's scope — the tasks filed under no project.
    applyProjectScope(scopedWhere, query.projectId);
    if (query.assigneeId) {
      if (!UUID_RE.test(query.assigneeId)) throw new BadRequestException('invalid assignee id');
      scopedWhere.assigneeId = query.assigneeId;
    }
    // Scope too: the tab badges then say how the session's own tasks are doing.
    if (query.creatorSessionId) {
      if (!UUID_RE.test(query.creatorSessionId)) throw new BadRequestException('invalid creator session id');
      scopedWhere.creatorSessionId = query.creatorSessionId;
    }
    // Scope, not filter: unlike `q` below, a label narrows the tab badges too. The question a
    // label filter is asked is "how far along is this batch", and counts that answered it for the
    // whole owner instead would be answering a question nobody asked while looking like they had.
    // ALL rather than ANY because labels name different axes (a snapshot AND a shard); ANY would
    // make adding a second label widen the result, which reads backwards.
    const labelFilter = parseLabelsQuery(query.labels);
    if (labelFilter.length) scopedWhere.labels = { hasEvery: labelFilter };
    // Scope for the label's reason: "how are the tasks I raised doing" is a question about those
    // tasks, badges included. `1` is "raised at all"; a negative floor reaches the lowered ones.
    if (query.minPriority !== undefined) {
      const text = String(query.minPriority).trim();
      const minPriority = Number(text);
      if (text === '' || !Number.isInteger(minPriority)
        || minPriority < TASK_PRIORITY_MIN || minPriority > TASK_PRIORITY_MAX) {
        throw new BadRequestException(
          `minPriority must be an integer from ${TASK_PRIORITY_MIN} to ${TASK_PRIORITY_MAX}`,
        );
      }
      scopedWhere.priority = { gte: minPriority };
    }

    // The Ready tab is served by RUNNABLE_TASK_SQL, not a Prisma where — see that constant for
    // why. Every other tab keeps its Prisma filter.
    const filteredWhere: Prisma.TaskWhereInput = runningOnly
      ? { ...scopedWhere, sessions: { some: turnStateFilter(['IN_FLIGHT']) } }
      : { ...scopedWhere };
    if (statuses) filteredWhere.status = { in: statuses };
    const search = query.q?.trim().slice(0, 200);
    if (search) filteredWhere.title = { contains: search, mode: 'insensitive' };

    const cursor = query.cursor ? decodeTaskPageCursor(query.cursor) : undefined;
    const pageWhere: Prisma.TaskWhereInput = cursor
      ? {
          AND: [
            filteredWhere,
            {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            },
          ],
        }
      : filteredWhere;

    // Three levels, because the response carries two different kinds of number.
    //
    // `counts` is scope-wide: no status filter, no search. It is the same for every tab, so a
    // client that keeps it never needs it again until the scope changes — `counts=total` says
    // so, and skips four aggregates over the whole task table.
    //
    // `total` is the filtered count, which does move with the tab and the search box, so it
    // stays available at `total` and above. `counts=none` drops both and is what paging uses.
    //
    // Opt-in rather than "skip when a cursor is set", because `counts` is a required field for
    // already-shipped native clients.
    const wantCounts = countsMode === undefined;
    const wantTotal = countsMode !== 'none';
    // On the Ready tab the filtered total IS the runnable count; count it once and share it.
    // A title search narrows the filtered total but deliberately not the tab badge, so that
    // case still needs its own count.
    const [rows, ownFilteredTotal, counts] = await Promise.all([
      runnableOnly
        ? this.runnableTaskPage(scopedWhere, { search, cursor, take: limit + 1 })
        : this.prisma.task.findMany({
            where: pageWhere,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: limit + 1,
            select: TASK_LIST_SELECT,
          }),
      // On the Ready tab the filtered total IS the runnable count, which the counts block
      // already has; a title search narrows the filtered total but deliberately not the tab
      // badge, so that case still needs its own count.
      // The full counts block already carries the Ready total. In `counts=total` mode it does not,
      // so Ready still needs its one authoritative count instead of falling back to page length.
      !wantTotal || (runnableOnly && !search && wantCounts)
        ? undefined
        : runnableOnly
          ? this.runnableTaskCount(scopedWhere, search)
          : this.prisma.task.count({ where: filteredWhere }),
      wantCounts ? this.scopeCounts(scopedWhere) : undefined,
    ]);

    const hasMore = rows.length > limit;
    const pageTasks = hasMore ? rows.slice(0, limit) : rows;
    const openIds = pageTasks.filter(mayBeSweepCandidate).map((task) => task.id);
    const [withRun, states, runnableIds, awaitingIds, holds, accountHolds] = await Promise.all([
      this.withRunning(ownerId, pageTasks),
      this.dependencyStatesFor(ownerId, pageTasks.map((task) => task.id)),
      this.runnableTaskIds(ownerId, pageTasks.map((task) => task.id)),
      this.awaitingOwnerConfirmation(ownerId, pageTasks),
      openIds.length > 0
        ? this.signInHolds(ownerId, Prisma.sql`t.id = ANY(${openIds}::uuid[])`)
        : new Map<string, SignInHold>(),
      this.accountHoldsFor(ownerId, openIds),
    ]);
    const items = withRun.map((task) => {
      const dependencyState = states.get(task.id) ?? 'NONE';
      return {
        ...task,
        dependencyState,
        blocked: !canRun(dependencyState),
        runnable: runnableIds.has(task.id),
        awaitingOwnerConfirmation: awaitingIds.awaiting.has(task.id),
        confirmationUnderReview: awaitingIds.underReview.has(task.id),
        // The row's Held pill: the task read's `hold`, by the same read (signInHolds).
        hold: holds.get(task.id) ?? null,
        // Why its next automatic start stands down: no account that could run it can run now (§7.5).
        accountHold: accountHolds.get(task.id) ?? null,
      };
    });
    const nextCursor =
      hasMore && items.length ? encodeTaskPageCursor(items[items.length - 1]) : null;
    if (!wantTotal) return { items, nextCursor };
    // On Ready without a search the runnable count is the filtered total: the full block carries
    // it, while `counts=total` computed `ownFilteredTotal` explicitly above.
    const total = ownFilteredTotal ?? counts?.runnable ?? items.length;
    if (!wantCounts) return { items, nextCursor, total };
    return { items, nextCursor, total, counts };
  }

  /**
   * The scope-wide tallies behind the progress bar and the tab badges.
   *
   * Every one of these reads `scope` alone — no status filter, no search term — which is exactly
   * why they belong to the scope and not to whichever tab is open. Extracted so the paged list
   * and the standalone counts endpoint compute them from one definition rather than two that can
   * drift apart.
   */
  private async scopeCounts(scope: Prisma.TaskWhereInput): Promise<TaskCounts> {
    const [statusGroups, running, queued, runnable] = await Promise.all([
      this.prisma.task.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
      this.prisma.task.count({
        where: { ...scope, sessions: { some: turnStateFilter(['IN_FLIGHT']) } },
      }),
      this.prisma.task.count({
        where: {
          ...scope,
          sessions: { some: turnStateFilter(['QUEUED']) },
          NOT: { sessions: { some: turnStateFilter(['IN_FLIGHT']) } },
        },
      }),
      this.runnableTaskCount(scope),
    ]);
    const byStatus = new Map(statusGroups.map((group) => [group.status, group._count._all]));
    return {
      total: statusGroups.reduce((sum, group) => sum + group._count._all, 0),
      open: byStatus.get(TaskStatus.OPEN) ?? 0,
      inProgress: byStatus.get(TaskStatus.IN_PROGRESS) ?? 0,
      done: byStatus.get(TaskStatus.DONE) ?? 0,
      failed: byStatus.get(TaskStatus.FAILED) ?? 0,
      cancelled: byStatus.get(TaskStatus.CANCELLED) ?? 0,
      running,
      queued,
      runnable,
    };
  }

  /**
   * The tallies on their own, so a client can hold them across tab changes.
   *
   * They cost four aggregates over the owner's whole task table, and they are identical for
   * every tab — asking for them again with each tab's first page was recomputing a constant.
   * Given their own request they are fetched once per scope and read from cache thereafter.
   */
  taskCounts(ownerId: string, query: TaskCountsQuery = {}) {
    const key = JSON.stringify([
      ownerId,
      query.listId,
      query.projectId,
      query.assigneeId,
      query.labels,
      query.creatorSessionId,
    ]);
    return this.taskCountsSingleFlight.run(key, () =>
      // Counts and page rows are two views of the same owner's task library. Serialize them on the
      // same owner tail so opening two clients cannot make both query groups occupy the DB pool.
      this.serializeListPage(ownerId, () => this.loadTaskCounts(ownerId, query)),
    );
  }

  private async loadTaskCounts(ownerId: string, query: TaskCountsQuery) {
    const scope: Prisma.TaskWhereInput = { ownerId };
    if (query.listId === 'none') scope.listId = null;
    else if (query.listId) {
      if (!UUID_RE.test(query.listId)) throw new BadRequestException('invalid task list id');
      scope.listId = query.listId;
    }
    if (query.assigneeId) {
      if (!UUID_RE.test(query.assigneeId)) throw new BadRequestException('invalid assignee id');
      scope.assigneeId = query.assigneeId;
    }
    if (query.creatorSessionId) {
      if (!UUID_RE.test(query.creatorSessionId)) throw new BadRequestException('invalid creator session id');
      scope.creatorSessionId = query.creatorSessionId;
    }
    applyProjectScope(scope, query.projectId);
    const labelFilter = parseLabelsQuery(query.labels);
    if (labelFilter.length) scope.labels = { hasEvery: labelFilter };
    if (scope.projectId !== null) return this.scopeCounts(scope);
    const [counts, inProjects] = await Promise.all([
      this.scopeCounts(scope),
      this.tasksInProjects(ownerId),
    ]);
    return { ...counts, inProjects };
  }

  /**
   * How much of the owner's work lives on project pages: the tasks filed under a project, and how
   * many projects they are spread over. Owner-wide on purpose — the sentence it feeds says where
   * the rest of the owner's tasks went, not where the rest of a list's did.
   */
  private async tasksInProjects(ownerId: string): Promise<{ tasks: number; projects: number }> {
    const [tasks, projects] = await Promise.all([
      this.prisma.task.count({ where: { ownerId, projectId: { not: null } } }),
      this.prisma.project.count({ where: { ownerId, tasks: { some: {} } } }),
    ]);
    return { tasks, projects };
  }

  /**
   * The tasks among these whose OWNER_CONFIRMED run is waiting on the owner right now — the same
   * reading the session list's needs-you signal takes (`readWaitingOwnerConfirmations`, here through
   * `readOwnerConfirmationRows`, which answers it and its other half at once), so a row
   * and the conversation it points at say it together. Only a row that declares OWNER_CONFIRMED
   * and has not settled can be waiting, so a page without one asks nothing at all.
   *
   * `underReview` is the other half of the same population: a run's confirmation still with its
   * reviewer (docs/owner-confirmation-review-contract.md §5 N3), which the row says "Under review"
   * about instead. A task is in at most one of the two.
   */
  private async awaitingOwnerConfirmation(
    ownerId: string,
    rows: ReadonlyArray<{ id: string; completionCriterion: string | null; status: string }>,
  ): Promise<{ awaiting: Set<string>; underReview: Set<string> }> {
    const wanted = new Set(
      rows
        .filter((row) => row.completionCriterion === 'OWNER_CONFIRMED'
          && (row.status === 'OPEN' || row.status === 'IN_PROGRESS'))
        .map((row) => row.id),
    );
    if (wanted.size === 0) return { awaiting: wanted, underReview: new Set() };
    const { waiting, underReview } = await readOwnerConfirmationRows(this.prisma, ownerId);
    return {
      awaiting: new Set(waiting.map((entry) => entry.taskId).filter((id) => wanted.has(id))),
      underReview: new Set(underReview.map((entry) => entry.taskId).filter((id) => wanted.has(id))),
    };
  }

  /**
   * The tasks that are happening or need somebody: running, queued, in progress, failed.
   *
   * This exists because a paged list ordered by creation time can never show them. Work is
   * executed oldest-first while the list is served newest-first, so the active tasks are
   * systematically the *last* rows an owner would ever page to — measured on this deployment,
   * the one running task sits at position 109,873 of 110,419, some 550 pages down. Client-side
   * sorting cannot fix that: it can only reorder rows already downloaded, so a status sort
   * promises "the important ones first" while the important ones are not in the set at all.
   *
   * Bounded rather than paged, and that bound is a property of the system rather than a guess:
   * running and queued are capped by the runners' own concurrency, so this answers with single
   * digits in normal operation. FAILED is the one that can arrive in bulk (one runner outage
   * fails a batch), which is why the cap exists and why the response reports the true total —
   * a pinned strip that silently truncates is the same lie in a smaller box.
   */
  async activeTasks(ownerId: string, query: LabelSummaryQuery = {}) {
    const scope: Prisma.TaskWhereInput = { ownerId };
    if (query.listId === 'none') scope.listId = null;
    else if (query.listId) {
      if (!UUID_RE.test(query.listId)) throw new BadRequestException('invalid task list id');
      scope.listId = query.listId;
    }
    applyProjectScope(scope, query.projectId);

    // Live execution state comes off the session table, so "has a live run" cannot be a column
    // predicate — it is the same `sessions: { some: ... }` the counts above use.
    const where: Prisma.TaskWhereInput = {
      ...scope,
      OR: [
        { sessions: { some: turnStateFilter(['IN_FLIGHT', 'QUEUED']) } },
        { status: { in: [TaskStatus.IN_PROGRESS, TaskStatus.FAILED] } },
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.task.findMany({
        where,
        // Newest first within the strip; the caller ranks by live state, which it must compute
        // from the run rows anyway.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: ACTIVE_TASK_STRIP_MAX,
        select: TASK_LIST_SELECT,
      }),
      this.prisma.task.count({ where }),
    ]);

    const [withRun, states, runnableIds, awaitingIds] = await Promise.all([
      this.withRunning(ownerId, rows, true),
      this.dependencyStatesFor(ownerId, rows.map((task) => task.id)),
      this.runnableTaskIds(ownerId, rows.map((task) => task.id)),
      this.awaitingOwnerConfirmation(ownerId, rows),
    ]);
    const items = withRun.map((task) => {
      const dependencyState = states.get(task.id) ?? 'NONE';
      return {
        ...task,
        dependencyState,
        blocked: !canRun(dependencyState),
        runnable: runnableIds.has(task.id),
        awaitingOwnerConfirmation: awaitingIds.awaiting.has(task.id),
        confirmationUnderReview: awaitingIds.underReview.has(task.id),
      };
    });
    return { items, total, truncated: total > items.length };
  }

  /**
   * Every label in scope with its own status breakdown — "how far along is each batch", asked
   * once.
   *
   * This is the question the labels column exists to answer, and the reason a label could not
   * just stay in the title. Filtering one batch at a time was always possible (the title has a
   * trigram index, so `q=CC-MAIN-2017-34` is not even slow); what was impossible was asking about
   * all of them without asking about each of them. Measured on this deployment's 110k tasks and
   * 110 snapshots: 198ms here against ~4.4s for 110 separate title searches, plus 110 round
   * trips — and that gap widens with every batch added, because the loop is the thing that grows.
   *
   * Scoped by list/assignee like listPage, so "the labels in this list" costs no extra endpoint.
   */
  async labelSummary(ownerId: string, query: LabelSummaryQuery = {}) {
    const scope: Prisma.TaskWhereInput = { ownerId };
    if (query.listId === 'none') scope.listId = null;
    else if (query.listId) {
      if (!UUID_RE.test(query.listId)) throw new BadRequestException('invalid task list id');
      scope.listId = query.listId;
    }
    applyProjectScope(scope, query.projectId);
    if (query.assigneeId) {
      if (!UUID_RE.test(query.assigneeId)) throw new BadRequestException('invalid assignee id');
      scope.assigneeId = query.assigneeId;
    }

    // Ranked by size and capped rather than returned whole: a caller that has been writing a
    // label per task turns this into a second copy of the task table, and the answer to "how far
    // along is each batch" stops being readable long before it stops being large. `labelTotal`
    // reports the count the cap was applied to, so a truncated answer says so instead of looking
    // complete.
    const rows = await this.prisma.$queryRaw<
      Array<{ label: string; status: TaskStatus; n: number; labelTotal: number }>
    >`
      WITH pairs AS (
        SELECT unnest(t.labels) AS label, t.status
        FROM "task" t
        WHERE ${taskScopeSql(scope)}
      ),
      by_status AS (SELECT label, status, count(*)::int AS n FROM pairs GROUP BY 1, 2),
      totals AS (SELECT label, sum(n) AS n FROM by_status GROUP BY 1),
      top AS (SELECT label FROM totals ORDER BY n DESC, label LIMIT ${TASK_LABEL_SUMMARY_MAX})
      SELECT b.label AS label,
             b.status AS status,
             b.n AS n,
             (SELECT count(*) FROM totals)::int AS "labelTotal"
      -- Ranking joins against the aggregate, not against the rows. Applying the cap to pairs
      -- instead reads correctly and costs three times as much: pairs is one row per (task,
      -- label) — 110k here — and every one of them goes through the hash join before being
      -- collapsed. Aggregating first makes the join operate on one row per (label, status),
      -- which is 550. Measured on this deployment: 137ms against 440ms.
      FROM by_status b JOIN top ON top.label = b.label
    `;

    const byLabel = new Map<string, Record<TaskStatus, number>>();
    for (const row of rows) {
      let counts = byLabel.get(row.label);
      if (!counts) {
        counts = { OPEN: 0, IN_PROGRESS: 0, DONE: 0, FAILED: 0, CANCELLED: 0 };
        byLabel.set(row.label, counts);
      }
      counts[row.status] = row.n;
    }
    const items = [...byLabel.entries()]
      .map(([label, counts]) => ({
        label,
        total: Object.values(counts).reduce((sum, n) => sum + n, 0),
        open: counts.OPEN,
        inProgress: counts.IN_PROGRESS,
        done: counts.DONE,
        failed: counts.FAILED,
        cancelled: counts.CANCELLED,
      }))
      // Label order, not size order: these are read as a progress table, and a table whose rows
      // reorder as the work moves is one nobody can follow across two refreshes.
      .sort((a, b) => a.label.localeCompare(b.label));

    return { items, labelTotal: rows[0]?.labelTotal ?? 0, truncated: (rows[0]?.labelTotal ?? 0) > items.length };
  }

  /**
   * One page of Ready-tab rows, newest first. Ranks the ids with the index-driven runnable
   * predicate, then hydrates just those rows through Prisma so the payload shape stays
   * identical to every other tab's.
   */
  private async runnableTaskPage(
    scope: Prisma.TaskWhereInput,
    opts: { search?: string; cursor?: { createdAt: Date; id: string }; take: number },
  ) {
    const clauses: Prisma.Sql[] = [taskScopeSql(scope), RUNNABLE_TASK_SQL()];
    if (opts.search) clauses.push(Prisma.sql`t.title ILIKE '%' || ${opts.search} || '%'`);
    if (opts.cursor) {
      // Bound as a naive timestamp to match the column's type: `created_at` is
      // `timestamp(3) without time zone` holding UTC, and an ISO string casts to exactly
      // the instant Prisma stored, whatever the server's timezone is.
      const at = opts.cursor.createdAt.toISOString();
      clauses.push(
        Prisma.sql`(t.created_at < ${at}::timestamp
          OR (t.created_at = ${at}::timestamp AND t.id < ${opts.cursor.id}::uuid))`,
      );
    }
    const ranked = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT t.id FROM task t
      WHERE ${Prisma.join(clauses, ' AND ')}
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT ${opts.take}`;
    if (ranked.length === 0) return [];
    const rows = await this.prisma.task.findMany({
      where: { id: { in: ranked.map((row) => row.id) } },
      select: TASK_LIST_SELECT,
    });
    // findMany does not preserve the ranked order, and the cursor is cut from the last row.
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ranked
      .map((row) => byId.get(row.id))
      .filter((row): row is (typeof rows)[number] => row !== undefined);
  }

  /** How many tasks in this scope are ready to run — the Ready tab's badge. */
  private async runnableTaskCount(
    scope: Prisma.TaskWhereInput,
    search?: string,
  ): Promise<number> {
    const clauses: Prisma.Sql[] = [taskScopeSql(scope), RUNNABLE_TASK_SQL()];
    if (search) clauses.push(Prisma.sql`t.title ILIKE '%' || ${search} || '%'`);
    const [row] = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM task t WHERE ${Prisma.join(clauses, ' AND ')}`;
    return row?.count ?? 0;
  }

  /** The Ready-tab predicate for one owned row, used by the incremental list-row endpoint. */
  private async runnableTask(ownerId: string, id: string): Promise<boolean> {
    return (await this.runnableTaskIds(ownerId, [id])).has(id);
  }

  /** Exact task_start eligibility for one bounded response page, in one shared-predicate read. The
   *  link cards read it too (`LinkPreviewsService`), so a card offers Run exactly where the list does. */
  async runnableTaskIds(ownerId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT t.id
        FROM task t
       WHERE t.owner_id = ${ownerId}::uuid
         AND t.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
         AND ${RUNNABLE_TASK_SQL()}`);
    return new Set(rows.map((row) => row.id));
  }

  /**
   * Tag each task with `running` = a work session is carrying it (a turn executing, or the session
   * parked waiting for something that will wake it — `sessions/task-work-carrier.ts`) and `queued`
   * = that session is PENDING, waiting for a runner slot. Both are the live ground truth, distinct
   * from Task.status (a workspace-maintained label that can lag): the list breathes only for
   * `running` and shows a distinct queued indicator for `queued`. `runReason` says which kind of
   * running it is, and `runStalled` that the background jobs holding it have gone quiet. One query
   * covers the whole page. The list-detail view (TaskListsService) reads the same carriers. Public
   * for the link cards (`link-previews/`), whose task pill is the list's.
   */
  async withRunning<T extends Parameters<typeof withTaskListRunner>[0]>(
    ownerId: string,
    tasks: T[],
    restrictToTaskIds = false,
  ): Promise<(T & TaskRunOverlay & { runningSince: Date | null })[]> {
    if (tasks.length === 0) return [];
    const carriers = await readTaskWorkCarriers(
      this.prisma,
      restrictToTaskIds
        ? Prisma.sql`carrier."owner_id" = ${ownerId}::uuid
            AND carrier."task_id" IN (${Prisma.join(tasks.map((task) => Prisma.sql`${task.id}::uuid`))})`
        : Prisma.sql`carrier."owner_id" = ${ownerId}::uuid`,
    );
    return tasks.map((t) => {
      const carrier = carriers.get(t.id);
      const overlay = taskRunOverlay(carrier);
      return {
        ...withTaskListRunner(t),
        ...overlay,
        // When the live run began — what a list row's time slot says while it runs ("12m"), the
        // way a session row says how long a turn has been going.
        runningSince: overlay.running ? (carrier?.startedAt ?? null) : null,
      };
    });
  }

  /**
   * Return a bounded dependency DAG around the focus task. The backwards-compatible
   * default follows transitive prerequisites (`upstream`); `both` treats dependency
   * rows as undirected while discovering nodes, so any task in the bounded weakly
   * connected component can be used as the focus. Returned edges always retain their
   * execution direction (prerequisite -> dependent), the inverse of TaskDependency's
   * stored `taskId depends on dependsOnTaskId` representation.
   *
   * Each breadth-first layer is fetched in at most two bounded queries, so query count
   * grows with graph depth, never with node count. A final bounded induced-edge query
   * restores cross-edges between already discovered nodes without repeatedly loading
   * parent edges during bidirectional traversal.
   */
  async dependencyGraph(
    ownerId: string,
    focusTaskId: string,
    query: DependencyGraphQuery = {},
  ) {
    if (!UUID_RE.test(focusTaskId)) throw new NotFoundException('task not found');
    const rawDirection = query.direction ?? 'upstream';
    if (rawDirection !== 'upstream' && rawDirection !== 'both') {
      throw new BadRequestException('direction must be upstream or both');
    }
    const direction: DependencyGraphDirection = rawDirection;
    const pairUnary = dependencyGraphBoolean(query.pairUnary, 'pairUnary');
    const maxDepth = dependencyGraphLimit(
      query.maxDepth,
      DEFAULT_DEPENDENCY_GRAPH_MAX_DEPTH,
      'maxDepth',
      MAX_DEPENDENCY_GRAPH_MAX_DEPTH,
    );
    const maxNodes = dependencyGraphLimit(
      query.maxNodes,
      DEFAULT_DEPENDENCY_GRAPH_MAX_NODES,
      'maxNodes',
      MAX_DEPENDENCY_GRAPH_MAX_NODES,
    );
    const maxEdges = Math.min(
      maxNodes * DEPENDENCY_GRAPH_EDGES_PER_NODE,
      MAX_DEPENDENCY_GRAPH_EDGES,
    );

    const focus = await this.prisma.task.findFirst({
      where: { id: focusTaskId, ownerId },
      select: { id: true, title: true, status: true, autoRunWhenReady: true },
    });
    if (!focus) throw new NotFoundException('task not found');

    const nodes = new Map<string, DependencyGraphNode>([
      [
        focus.id,
        {
          ...focus,
          status: focus.status as unknown as TaskStatus,
          depth: 0,
        },
      ],
    ]);
    // One discovery edge per newly admitted node is retained so a dense graph truncated
    // by maxEdges never returns orphan nodes. The final induced-edge query below fills in
    // all other relationships up to the response budget.
    const discoveryEdges = new Map<string, { sourceTaskId: string; targetTaskId: string }>();
    // Unary companions are discovered one level ahead of the ordinary BFS frontier.
    // Queue them by their real depth so later descendants keep correct depths and bounds.
    const scheduledFrontiers = new Map<number, Set<string>>();
    let frontier = [focus.id];
    let traversedDepth = 0;
    let deepestDepth = 0;
    const truncationReasons = new Set<'maxDepth' | 'maxNodes' | 'maxEdges'>();

    while (frontier.length > 0 && traversedDepth < maxDepth) {
      const nextDepth = traversedDepth + 1;
      const frontierIds = new Set(frontier);
      const visitedIds = [...nodes.keys()];
      const ownerScope = {
        task: { ownerId },
        dependsOnTask: { ownerId },
      } satisfies Prisma.TaskDependencyWhereInput;
      // Excluding the already visited opposite endpoint makes these discovery queries:
      // no parent edge is re-read on the next layer. In `both` mode each direction gets
      // its own bounded query, then rows are interleaved. A single OR ordered by createdAt
      // could otherwise let a large fan-in consume the whole budget and hide even one
      // direct dependent (or vice versa).
      const prerequisiteWhere = {
        ...ownerScope,
        taskId: { in: frontier },
        dependsOnTaskId: { notIn: visitedIds },
      } satisfies Prisma.TaskDependencyWhereInput;
      const dependentWhere = {
        ...ownerScope,
        dependsOnTaskId: { in: frontier },
        taskId: { notIn: visitedIds },
      } satisfies Prisma.TaskDependencyWhereInput;
      const fetchAdjacent = async (
        where: Prisma.TaskDependencyWhereInput,
      ): Promise<DependencyGraphTraversalRow[]> =>
        this.prisma.taskDependency.findMany({
          where,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          // Fetch one sentinel row so exact-cap layers remain complete while oversized
          // adjacency lists are reported as truncated without unbounded materialization.
          take: maxEdges + 1,
          select: {
            taskId: true,
            dependsOnTaskId: true,
            task: {
              select: { id: true, title: true, status: true, autoRunWhenReady: true },
            },
            dependsOnTask: {
              select: { id: true, title: true, status: true, autoRunWhenReady: true },
            },
          },
        });
      const [prerequisiteRows, dependentRows] = await Promise.all([
        fetchAdjacent(prerequisiteWhere),
        direction === 'both' ? fetchAdjacent(dependentWhere) : Promise.resolve([]),
      ]);
      const edgeLimitReached = prerequisiteRows.length + dependentRows.length > maxEdges;
      const rows: DependencyGraphTraversalRow[] = [];
      for (
        let prerequisiteIndex = 0, dependentIndex = 0;
        rows.length < maxEdges &&
        (prerequisiteIndex < prerequisiteRows.length || dependentIndex < dependentRows.length);
      ) {
        if (prerequisiteIndex < prerequisiteRows.length) {
          rows.push(prerequisiteRows[prerequisiteIndex]);
          prerequisiteIndex += 1;
        }
        if (rows.length < maxEdges && dependentIndex < dependentRows.length) {
          rows.push(dependentRows[dependentIndex]);
          dependentIndex += 1;
        }
      }
      // Optional display-oriented sampling keeps an admitted node with its sole
      // continuation in the same snapshot. Candidate degree and endpoints are fetched
      // in batches, and admission still follows the already interleaved row order, so
      // upstream/downstream fairness and every node/edge limit remain intact.
      const directCandidateIds = new Set<string>();
      const upstreamCandidateIds = new Set<string>();
      const downstreamCandidateIds = new Set<string>();
      for (const row of rows) {
        const isUpstream = direction === 'upstream' || frontierIds.has(row.taskId);
        const candidate = isUpstream ? row.dependsOnTask : row.task;
        if (nodes.has(candidate.id)) continue;
        directCandidateIds.add(candidate.id);
        (isUpstream ? upstreamCandidateIds : downstreamCandidateIds).add(candidate.id);
      }
      const unaryByCandidate = new Map<string, DependencyGraphTraversalRow>();
      if (pairUnary && nextDepth < maxDepth && directCandidateIds.size > 0) {
        const candidateCounts = await this.dependencyConnectionCounts(
          ownerId,
          [...directCandidateIds],
        );
        const unaryUpstreamIds = [...upstreamCandidateIds].filter(
          (id) => candidateCounts.get(id)?.prerequisiteCount === 1,
        );
        const unaryDownstreamIds = [...downstreamCandidateIds].filter(
          (id) => candidateCounts.get(id)?.dependentCount === 1,
        );
        const [unaryUpstreamRows, unaryDownstreamRows] = await Promise.all([
          unaryUpstreamIds.length
            ? fetchAdjacent({
                taskId: { in: unaryUpstreamIds },
                task: { ownerId },
                dependsOnTask: { ownerId },
              })
            : Promise.resolve([]),
          unaryDownstreamIds.length
            ? fetchAdjacent({
                dependsOnTaskId: { in: unaryDownstreamIds },
                task: { ownerId },
                dependsOnTask: { ownerId },
              })
            : Promise.resolve([]),
        ]);
        for (const row of unaryUpstreamRows) unaryByCandidate.set(row.taskId, row);
        for (const row of unaryDownstreamRows) unaryByCandidate.set(row.dependsOnTaskId, row);
      }
      const next = new Set<string>();
      for (const row of rows) {
        const isUpstream = direction === 'upstream' || frontierIds.has(row.taskId);
        const candidate = isUpstream ? row.dependsOnTask : row.task;
        if (!nodes.has(candidate.id)) {
          const unaryRow = unaryByCandidate.get(candidate.id);
          const unaryCandidate = unaryRow
            ? isUpstream
              ? unaryRow.dependsOnTask
              : unaryRow.task
            : undefined;
          // A continuation that is itself a direct candidate must retain its shallower
          // BFS depth; its own direct row will admit it normally.
          const admitUnary =
            unaryCandidate !== undefined &&
            !nodes.has(unaryCandidate.id) &&
            !directCandidateIds.has(unaryCandidate.id);
          const requiredNodeSlots = 1 + (admitUnary ? 1 : 0);
          if (nodes.size + requiredNodeSlots > maxNodes) {
            truncationReasons.add('maxNodes');
            continue;
          }
          const discovered: DependencyGraphNode = {
            ...candidate,
            status: candidate.status as unknown as TaskStatus,
            depth: nextDepth,
          };
          nodes.set(discovered.id, discovered);
          next.add(discovered.id);
          deepestDepth = nextDepth;
          const discoveryEdge = {
            sourceTaskId: row.dependsOnTaskId,
            targetTaskId: row.taskId,
          };
          discoveryEdges.set(
            `${discoveryEdge.sourceTaskId}:${discoveryEdge.targetTaskId}`,
            discoveryEdge,
          );
          if (admitUnary && unaryRow && unaryCandidate) {
            const unaryNode: DependencyGraphNode = {
              ...unaryCandidate,
              status: unaryCandidate.status as unknown as TaskStatus,
              depth: nextDepth + 1,
            };
            nodes.set(unaryNode.id, unaryNode);
            deepestDepth = Math.max(deepestDepth, nextDepth + 1);
            const scheduled = scheduledFrontiers.get(nextDepth + 1) ?? new Set<string>();
            scheduled.add(unaryNode.id);
            scheduledFrontiers.set(nextDepth + 1, scheduled);
            const unaryEdge = {
              sourceTaskId: unaryRow.dependsOnTaskId,
              targetTaskId: unaryRow.taskId,
            };
            discoveryEdges.set(`${unaryEdge.sourceTaskId}:${unaryEdge.targetTaskId}`, unaryEdge);
          }
        }
      }
      for (const scheduledId of scheduledFrontiers.get(nextDepth) ?? []) next.add(scheduledId);
      scheduledFrontiers.delete(nextDepth);
      frontier = [...next];
      traversedDepth = nextDepth;
      if (edgeLimitReached) {
        truncationReasons.add('maxEdges');
        break;
      }
    }

    // Reaching the requested depth is only truncation when a boundary node has a
    // relationship to a task outside the visited set. In `both` mode simply counting
    // all incident rows would always see the edge back to the previous layer and falsely
    // report truncation, so the opposite endpoint explicitly excludes visited nodes.
    if (truncationReasons.size === 0 && frontier.length > 0 && traversedDepth === maxDepth) {
      const visitedIds = [...nodes.keys()];
      const ownerScope = {
        task: { ownerId },
        dependsOnTask: { ownerId },
      } satisfies Prisma.TaskDependencyWhereInput;
      const hiddenWhere =
        direction === 'upstream'
          ? ({
              ...ownerScope,
              taskId: { in: frontier },
              dependsOnTaskId: { notIn: visitedIds },
            } satisfies Prisma.TaskDependencyWhereInput)
          : ({
              ...ownerScope,
              OR: [
                { taskId: { in: frontier }, dependsOnTaskId: { notIn: visitedIds } },
                { dependsOnTaskId: { in: frontier }, taskId: { notIn: visitedIds } },
              ],
            } satisfies Prisma.TaskDependencyWhereInput);
      const hiddenEdgeCount = await this.prisma.taskDependency.count({
        where: hiddenWhere,
      });
      if (hiddenEdgeCount > 0) truncationReasons.add('maxDepth');
    }

    // Materialize the bounded induced DAG once node discovery is complete. Discovery
    // edges are guaranteed to survive truncation so every returned node remains linked
    // to the focus in the weakly connected response.
    const nodeIds = [...nodes.keys()];
    const fetchedEdgeRows = await this.prisma.taskDependency.findMany({
      where: {
        taskId: { in: nodeIds },
        dependsOnTaskId: { in: nodeIds },
        task: { ownerId },
        dependsOnTask: { ownerId },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: maxEdges + 1,
      select: { taskId: true, dependsOnTaskId: true },
    });
    if (fetchedEdgeRows.length > maxEdges) truncationReasons.add('maxEdges');
    const edges = new Map<string, { sourceTaskId: string; targetTaskId: string }>();
    for (const row of fetchedEdgeRows.slice(0, maxEdges)) {
      const edge = { sourceTaskId: row.dependsOnTaskId, targetTaskId: row.taskId };
      edges.set(`${edge.sourceTaskId}:${edge.targetTaskId}`, edge);
    }
    for (const [key, edge] of discoveryEdges) edges.set(key, edge);
    // A discovery edge can fall beyond the database-order prefix in a dense graph. Make
    // room for it by dropping non-discovery cross-edges from the end of the prefix.
    if (edges.size > maxEdges) {
      const removable = [...edges.keys()].reverse();
      for (const key of removable) {
        if (edges.size <= maxEdges) break;
        if (!discoveryEdges.has(key)) edges.delete(key);
      }
    }

    const baseNodes = [...nodes.values()];
    const [withRun, dependencyStates, connectionCounts] = await Promise.all([
      this.withRunning(ownerId, baseNodes, true),
      this.dependencyStatesForGraph(ownerId, baseNodes.map((node) => node.id)),
      this.dependencyConnectionCounts(ownerId, baseNodes.map((node) => node.id)),
    ]);
    const graphNodes = withRun.map((node) => {
      const nodeCounts = connectionCounts.get(node.id) ?? {
        prerequisiteCount: 0,
        dependentCount: 0,
      };
      return {
        ...node,
        ...nodeCounts,
        dependencyState: dependencyStates.get(node.id) ?? 'NONE',
      };
    });
    const incoming = new Map<string, string[]>();
    const outgoing = new Map<string, string[]>();
    for (const edge of edges.values()) {
      const incomingSources = incoming.get(edge.targetTaskId);
      if (incomingSources) incomingSources.push(edge.sourceTaskId);
      else incoming.set(edge.targetTaskId, [edge.sourceTaskId]);
      const outgoingTargets = outgoing.get(edge.sourceTaskId);
      if (outgoingTargets) outgoingTargets.push(edge.targetTaskId);
      else outgoing.set(edge.sourceTaskId, [edge.targetTaskId]);
    }
    const reachable = (adjacency: ReadonlyMap<string, string[]>): Set<string> => {
      const reached = new Set<string>();
      const pending = [...(adjacency.get(focusTaskId) ?? [])];
      while (pending.length > 0) {
        const id = pending.pop()!;
        if (id === focusTaskId || reached.has(id)) continue;
        reached.add(id);
        pending.push(...(adjacency.get(id) ?? []));
      }
      return reached;
    };
    const upstreamIds = reachable(incoming);
    const downstreamIds = reachable(outgoing);
    const upstreamNodes = graphNodes.filter((node) => upstreamIds.has(node.id));
    const done = upstreamNodes.filter((node) => node.status === TaskStatus.DONE).length;
    const failed = upstreamNodes.filter(
      (node) => node.status === TaskStatus.FAILED || node.status === TaskStatus.CANCELLED,
    ).length;
    const collapsedGroups = this.dependencyGraphCollapsedGroups(
      ownerId,
      focusTaskId,
      direction,
      nodeIds,
      edges.values(),
      connectionCounts,
    );

    return {
      focusTaskId,
      direction,
      pairUnary,
      nodes: graphNodes,
      edges: [...edges.values()],
      counts: {
        upstream: upstreamNodes.length,
        downstream: downstreamIds.size,
        connected: graphNodes.length - 1,
        lateral: graphNodes.length - 1 - upstreamNodes.length - downstreamIds.size,
        total: graphNodes.length,
        done,
        remaining: upstreamNodes.length - done - failed,
        failed,
      },
      maxDepth: deepestDepth,
      truncated: truncationReasons.size > 0,
      truncationReasons: [...truncationReasons],
      collapsedGroups,
      limits: { maxDepth, maxNodes, maxEdges },
    };
  }

  /**
   * Refresh mutable payloads for every node in a client-maintained graph snapshot.
   * Remote expansion can grow beyond the bounded base GET, so refetching only that base
   * response would otherwise leave expanded titles, statuses, run flags and degree badges
   * stale after a task.changed event.
   */
  async dependencyGraphNodes(ownerId: string, focusTaskId: string, taskIds: string[]) {
    if (!UUID_RE.test(focusTaskId)) throw new NotFoundException('task not found');
    if (!Array.isArray(taskIds) || taskIds.length < 1) {
      throw new BadRequestException('taskIds must contain at least one task');
    }
    if (taskIds.length > MAX_DEPENDENCY_GRAPH_EXPANDED_NODES) {
      throw new BadRequestException(
        `taskIds must contain at most ${MAX_DEPENDENCY_GRAPH_EXPANDED_NODES} tasks`,
      );
    }
    if (taskIds.some((id) => !UUID_RE.test(id))) {
      throw new BadRequestException('dependency graph task ids must be UUIDs');
    }
    const uniqueTaskIds = [...new Set(taskIds)];
    if (!uniqueTaskIds.includes(focusTaskId)) {
      throw new BadRequestException('taskIds must include the focus task');
    }

    const taskRows = await this.prisma.task.findMany({
      where: { ownerId, id: { in: uniqueTaskIds } },
      select: { id: true, title: true, status: true, autoRunWhenReady: true },
    });
    const taskById = new Map(taskRows.map((task) => [task.id, task]));
    // The focus remains the authorization boundary and must exist. Other deleted,
    // unknown and cross-tenant ids are intentionally indistinguishable and omitted.
    if (!taskById.has(focusTaskId)) throw new NotFoundException('task not found');
    const existingTaskIds = uniqueTaskIds.filter((id) => taskById.has(id));
    const missingTaskIds = uniqueTaskIds.filter((id) => !taskById.has(id));
    const orderedTasks = existingTaskIds.map((id) => {
      const task = taskById.get(id)!;
      return { ...task, status: task.status as unknown as TaskStatus };
    });
    const [withRun, dependencyStates, connectionCounts, fetchedEdgeRows] = await Promise.all([
      this.withRunning(ownerId, orderedTasks, true),
      this.dependencyStatesForGraph(ownerId, existingTaskIds),
      this.dependencyConnectionCounts(ownerId, existingTaskIds),
      this.prisma.taskDependency.findMany({
        where: {
          taskId: { in: existingTaskIds },
          dependsOnTaskId: { in: existingTaskIds },
          task: { ownerId },
          dependsOnTask: { ownerId },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MAX_DEPENDENCY_GRAPH_EDGES + 1,
        select: { taskId: true, dependsOnTaskId: true },
      }),
    ]);
    const truncatedEdges = fetchedEdgeRows.length > MAX_DEPENDENCY_GRAPH_EDGES;
    const edges = fetchedEdgeRows.slice(0, MAX_DEPENDENCY_GRAPH_EDGES).map((row) => ({
      sourceTaskId: row.dependsOnTaskId,
      targetTaskId: row.taskId,
    }));
    const nodes = withRun.map((node) => ({
      ...node,
      ...(connectionCounts.get(node.id) ?? { prerequisiteCount: 0, dependentCount: 0 }),
      dependencyState: dependencyStates.get(node.id) ?? 'NONE',
    }));

    return {
      nodes,
      edges,
      collapsedGroups: this.dependencyGraphCollapsedGroups(
        ownerId,
        focusTaskId,
        'both',
        existingTaskIds,
        edges,
        connectionCounts,
      ),
      missingTaskIds,
      truncatedEdges,
    };
  }

  /**
   * Load one deterministic page of direct relationships for a collapsed branch.
   *
   * `knownTaskIds` controls which task payloads are returned, while
   * `loadedNeighborTaskIds` controls which direct edges are still missing. Keeping the
   * two sets separate is essential for diamonds: a neighbor can already be visible via
   * another parent while this anchor -> neighbor edge is still absent.
   */
  async expandDependencyGraph(
    ownerId: string,
    focusTaskId: string,
    query: ExpandDependencyGraphQuery,
  ) {
    if (!UUID_RE.test(focusTaskId) || !UUID_RE.test(query.anchorTaskId)) {
      throw new NotFoundException('task not found');
    }
    if (query.direction !== 'prerequisites' && query.direction !== 'dependents') {
      throw new BadRequestException('direction must be prerequisites or dependents');
    }
    const direction: DependencyGraphBranchDirection = query.direction;
    const limit = dependencyGraphExpansionLimit(query.limit);
    if (!Array.isArray(query.knownTaskIds) || query.knownTaskIds.length < 1) {
      throw new BadRequestException('knownTaskIds must contain at least one task');
    }
    if (query.knownTaskIds.length > MAX_DEPENDENCY_GRAPH_EXPANDED_NODES) {
      throw new BadRequestException(
        `knownTaskIds must contain at most ${MAX_DEPENDENCY_GRAPH_EXPANDED_NODES} tasks`,
      );
    }
    if (!Array.isArray(query.loadedNeighborTaskIds)) {
      throw new BadRequestException('loadedNeighborTaskIds must be an array');
    }
    const knownTaskIds = [...new Set(query.knownTaskIds)];
    const loadedNeighborTaskIds = [...new Set(query.loadedNeighborTaskIds)];
    if (knownTaskIds.length !== query.knownTaskIds.length) {
      throw new BadRequestException('knownTaskIds must not contain duplicates');
    }
    if (loadedNeighborTaskIds.length !== query.loadedNeighborTaskIds.length) {
      throw new BadRequestException('loadedNeighborTaskIds must not contain duplicates');
    }
    if (
      knownTaskIds.some((id) => !UUID_RE.test(id)) ||
      loadedNeighborTaskIds.some((id) => !UUID_RE.test(id))
    ) {
      throw new BadRequestException('dependency graph task ids must be UUIDs');
    }
    const knownTaskIdSet = new Set(knownTaskIds);
    if (!knownTaskIdSet.has(focusTaskId) || !knownTaskIdSet.has(query.anchorTaskId)) {
      throw new BadRequestException('knownTaskIds must include the focus and anchor tasks');
    }
    if (loadedNeighborTaskIds.some((id) => !knownTaskIdSet.has(id))) {
      throw new BadRequestException('loadedNeighborTaskIds must be present in knownTaskIds');
    }

    const cursor = decodeDependencyGraphBranchCursor(query.cursor);
    if (
      cursor.ownerScope !== dependencyGraphOwnerScope(ownerId) ||
      cursor.focusTaskId !== focusTaskId ||
      cursor.anchorTaskId !== query.anchorTaskId ||
      cursor.direction !== direction
    ) {
      throw new BadRequestException('dependency graph expansion cursor does not match request');
    }
    // Validate the entire client snapshot, not just the branch anchor. Besides preserving
    // tenant isolation, this prevents foreign ids from being used to distort pagination.
    await this.assertOwnedTasks(ownerId, knownTaskIds);

    const ownerScope = {
      task: { ownerId },
      dependsOnTask: { ownerId },
    } satisfies Prisma.TaskDependencyWhereInput;
    const fetchExpansionRows = async (
      where: Prisma.TaskDependencyWhereInput,
      take: number,
    ): Promise<DependencyGraphTraversalRow[]> =>
      this.prisma.taskDependency.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take,
        select: {
          taskId: true,
          dependsOnTaskId: true,
          task: {
            select: { id: true, title: true, status: true, autoRunWhenReady: true },
          },
          dependsOnTask: {
            select: { id: true, title: true, status: true, autoRunWhenReady: true },
          },
        },
      });

    // Missing edges to nodes already in the snapshot cost no node capacity. Fetch them
    // first and separately from unknown neighbors so hitting the 1000-node cap can never
    // strand a later diamond edge behind an earlier new-node row.
    const knownAdjacencyWhere =
      direction === 'prerequisites'
        ? ({
            ...ownerScope,
            taskId: query.anchorTaskId,
            dependsOnTaskId: { in: knownTaskIds, notIn: loadedNeighborTaskIds },
          } satisfies Prisma.TaskDependencyWhereInput)
        : ({
            ...ownerScope,
            dependsOnTaskId: query.anchorTaskId,
            taskId: { in: knownTaskIds, notIn: loadedNeighborTaskIds },
          } satisfies Prisma.TaskDependencyWhereInput);
    const knownNeighborRows = await fetchExpansionRows(knownAdjacencyWhere, limit);
    const remainingBatchSlots = limit - knownNeighborRows.length;
    const unknownAdjacencyWhere =
      direction === 'prerequisites'
        ? ({
            ...ownerScope,
            taskId: query.anchorTaskId,
            dependsOnTaskId: { notIn: [...loadedNeighborTaskIds, ...knownTaskIds] },
          } satisfies Prisma.TaskDependencyWhereInput)
        : ({
            ...ownerScope,
            dependsOnTaskId: query.anchorTaskId,
            taskId: { notIn: [...loadedNeighborTaskIds, ...knownTaskIds] },
          } satisfies Prisma.TaskDependencyWhereInput);
    const unknownNeighborRows =
      remainingBatchSlots > 0
        ? await fetchExpansionRows(unknownAdjacencyWhere, remainingBatchSlots)
        : [];

    // Preserve deterministic prefix pagination while enforcing the absolute node cap.
    // Existing-node edges cost no node capacity and are still returned.
    const availableNodeCapacity = MAX_DEPENDENCY_GRAPH_EXPANDED_NODES - knownTaskIds.length;
    const pageRows: DependencyGraphTraversalRow[] = [...knownNeighborRows];
    const newNodesById = new Map<
      string,
      { id: string; title: string; status: unknown; autoRunWhenReady: boolean }
    >();
    for (const row of unknownNeighborRows) {
      const neighbor = direction === 'prerequisites' ? row.dependsOnTask : row.task;
      if (
        !knownTaskIdSet.has(neighbor.id) &&
        !newNodesById.has(neighbor.id) &&
        newNodesById.size >= availableNodeCapacity
      ) {
        continue;
      }
      pageRows.push(row);
      if (!knownTaskIdSet.has(neighbor.id)) newNodesById.set(neighbor.id, neighbor);
    }

    const pageNeighborIds = pageRows.map((row) =>
      direction === 'prerequisites' ? row.dependsOnTaskId : row.taskId,
    );
    const updatedLoadedNeighborIds = [...loadedNeighborTaskIds, ...pageNeighborIds];
    const remainingWhere =
      direction === 'prerequisites'
        ? ({
            ...ownerScope,
            taskId: query.anchorTaskId,
            dependsOnTaskId: { notIn: updatedLoadedNeighborIds },
          } satisfies Prisma.TaskDependencyWhereInput)
        : ({
            ...ownerScope,
            dependsOnTaskId: query.anchorTaskId,
            taskId: { notIn: updatedLoadedNeighborIds },
          } satisfies Prisma.TaskDependencyWhereInput);
    const remainingCount = await this.prisma.taskDependency.count({ where: remainingWhere });

    // A very common wide-DAG shape is CHECK <- W <- P: the expanded CHECK branch
    // contains many W nodes and every W has exactly one prerequisite P. Batch-hydrate
    // that one unambiguous continuation so the UI gets a complete P -> W branch instead
    // of creating one "+1" placeholder per W. This follows only one extra hop and stays
    // under the same absolute node cap.
    const directNewTaskIds = [...newNodesById.keys()];
    const directConnectionCounts = await this.dependencyConnectionCounts(
      ownerId,
      directNewTaskIds,
    );
    const unaryAnchorIds = directNewTaskIds.filter((id) => {
      const counts = directConnectionCounts.get(id);
      return direction === 'prerequisites'
        ? counts?.prerequisiteCount === 1
        : counts?.dependentCount === 1;
    });
    const unaryCandidates: DependencyGraphTraversalRow[] =
      unaryAnchorIds.length === 0
        ? []
        : await this.prisma.taskDependency.findMany({
            where:
              direction === 'prerequisites'
                ? ({ ...ownerScope, taskId: { in: unaryAnchorIds } } satisfies Prisma.TaskDependencyWhereInput)
                : ({
                    ...ownerScope,
                    dependsOnTaskId: { in: unaryAnchorIds },
                  } satisfies Prisma.TaskDependencyWhereInput),
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: unaryAnchorIds.length,
            select: {
              taskId: true,
              dependsOnTaskId: true,
              task: {
                select: { id: true, title: true, status: true, autoRunWhenReady: true },
              },
              dependsOnTask: {
                select: { id: true, title: true, status: true, autoRunWhenReady: true },
              },
            },
          });
    const unaryRows: DependencyGraphTraversalRow[] = [];
    let autoExpandedNodeCount = 0;
    for (const row of unaryCandidates) {
      const neighbor = direction === 'prerequisites' ? row.dependsOnTask : row.task;
      if (
        !knownTaskIdSet.has(neighbor.id) &&
        !newNodesById.has(neighbor.id) &&
        newNodesById.size >= availableNodeCapacity
      ) {
        continue;
      }
      unaryRows.push(row);
      if (!knownTaskIdSet.has(neighbor.id) && !newNodesById.has(neighbor.id)) {
        newNodesById.set(neighbor.id, neighbor);
        autoExpandedNodeCount += 1;
      }
    }

    const newTaskIds = [...newNodesById.keys()];
    const augmentedKnownTaskIds = [...knownTaskIds, ...newTaskIds];
    const requiredEdges = new Map<string, { sourceTaskId: string; targetTaskId: string }>();
    for (const row of [...pageRows, ...unaryRows]) {
      const edge = { sourceTaskId: row.dependsOnTaskId, targetTaskId: row.taskId };
      requiredEdges.set(`${edge.sourceTaskId}:${edge.targetTaskId}`, edge);
    }

    // Return every induced relationship between a newly admitted node and the current
    // snapshot, not just the requested anchor edge. This fills diamonds immediately and
    // avoids visually duplicating a node under multiple parents.
    const inducedRows =
      newTaskIds.length === 0
        ? []
        : await this.prisma.taskDependency.findMany({
            where: {
              ...ownerScope,
              taskId: { in: augmentedKnownTaskIds },
              dependsOnTaskId: { in: augmentedKnownTaskIds },
              OR: [{ taskId: { in: newTaskIds } }, { dependsOnTaskId: { in: newTaskIds } }],
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: MAX_DEPENDENCY_GRAPH_EDGES + 1,
            select: { taskId: true, dependsOnTaskId: true },
          });
    const inducedEdgesTruncated = inducedRows.length > MAX_DEPENDENCY_GRAPH_EDGES;
    const edges = new Map<string, { sourceTaskId: string; targetTaskId: string }>();
    for (const row of inducedRows.slice(0, MAX_DEPENDENCY_GRAPH_EDGES)) {
      const edge = { sourceTaskId: row.dependsOnTaskId, targetTaskId: row.taskId };
      edges.set(`${edge.sourceTaskId}:${edge.targetTaskId}`, edge);
    }
    // Requested direct edges always survive a dense induced-edge cap.
    for (const [key, edge] of requiredEdges) edges.set(key, edge);
    if (edges.size > MAX_DEPENDENCY_GRAPH_EDGES) {
      for (const key of [...edges.keys()].reverse()) {
        if (edges.size <= MAX_DEPENDENCY_GRAPH_EDGES) break;
        if (!requiredEdges.has(key)) edges.delete(key);
      }
    }

    const baseNewNodes = [...newNodesById.values()].map((node) => ({
      ...node,
      status: node.status as unknown as TaskStatus,
    }));
    const [withRun, dependencyStates, connectionCounts] = await Promise.all([
      this.withRunning(ownerId, baseNewNodes, true),
      this.dependencyStatesForGraph(ownerId, newTaskIds),
      this.dependencyConnectionCounts(ownerId, newTaskIds),
    ]);
    const responseNodes = withRun.map((node) => ({
      ...node,
      ...(connectionCounts.get(node.id) ?? { prerequisiteCount: 0, dependentCount: 0 }),
      dependencyState: dependencyStates.get(node.id) ?? 'NONE',
    }));

    const atNodeCapacity = augmentedKnownTaskIds.length >= MAX_DEPENDENCY_GRAPH_EXPANDED_NODES;
    const remainingKnownNeighborCount =
      atNodeCapacity && remainingCount > 0
        ? await this.prisma.taskDependency.count({
            where:
              direction === 'prerequisites'
                ? ({
                    ...ownerScope,
                    taskId: query.anchorTaskId,
                    dependsOnTaskId: {
                      in: augmentedKnownTaskIds,
                      notIn: updatedLoadedNeighborIds,
                    },
                  } satisfies Prisma.TaskDependencyWhereInput)
                : ({
                    ...ownerScope,
                    dependsOnTaskId: query.anchorTaskId,
                    taskId: { in: augmentedKnownTaskIds, notIn: updatedLoadedNeighborIds },
                  } satisfies Prisma.TaskDependencyWhereInput),
          })
        : 0;
    const capacityReached = atNodeCapacity && remainingCount > remainingKnownNeighborCount;
    const nextCursor =
      remainingCount > 0 && (!atNodeCapacity || remainingKnownNeighborCount > 0)
        ? encodeDependencyGraphBranchCursor(
            ownerId,
            focusTaskId,
            query.anchorTaskId,
            direction,
          )
        : null;
    const collapsedGroups: DependencyGraphCollapsedGroup[] = [];
    if (remainingCount > 0) {
      collapsedGroups.push({
        anchorTaskId: query.anchorTaskId,
        direction,
        hiddenCount: remainingCount,
        cursor: nextCursor,
      });
    }
    // Exact degree metadata plus induced edges identifies the immediately expandable
    // boundaries on newly returned nodes. Existing groups remain client-owned; this list
    // is a delta, with the requested group replacing its previous value.
    const responseEdges = [...edges.values()];
    for (const node of responseNodes) {
      const loadedPrerequisites = new Set(
        responseEdges
          .filter((edge) => edge.targetTaskId === node.id)
          .map((edge) => edge.sourceTaskId),
      ).size;
      const loadedDependents = new Set(
        responseEdges
          .filter((edge) => edge.sourceTaskId === node.id)
          .map((edge) => edge.targetTaskId),
      ).size;
      const hiddenByDirection: Array<[DependencyGraphBranchDirection, number]> = [
        ['prerequisites', Math.max(0, node.prerequisiteCount - loadedPrerequisites)],
        ['dependents', Math.max(0, node.dependentCount - loadedDependents)],
      ];
      for (const [nodeDirection, hiddenCount] of hiddenByDirection) {
        if (hiddenCount === 0) continue;
        collapsedGroups.push({
          anchorTaskId: node.id,
          direction: nodeDirection,
          hiddenCount,
          cursor:
            augmentedKnownTaskIds.length < MAX_DEPENDENCY_GRAPH_EXPANDED_NODES
              ? encodeDependencyGraphBranchCursor(
                  ownerId,
                  focusTaskId,
                  node.id,
                  nodeDirection,
                )
              : null,
        });
      }
    }

    return {
      focusTaskId,
      anchorTaskId: query.anchorTaskId,
      direction,
      nodes: responseNodes,
      edges: responseEdges,
      remainingCount,
      nextCursor,
      collapsedGroups,
      autoExpandedNodeCount,
      capacityReached,
      truncatedEdges: inducedEdgesTruncated,
      limits: {
        batchSize: limit,
        maxBatchSize: MAX_DEPENDENCY_GRAPH_EXPANSION_BATCH_SIZE,
        maxNodes: MAX_DEPENDENCY_GRAPH_EXPANDED_NODES,
        maxEdges: MAX_DEPENDENCY_GRAPH_EDGES,
      },
    };
  }

  get(ownerId: string, id: string) {
    // Old native clients refresh the selected detail alongside the list index. A burst for the
    // same selected task should hydrate its unbounded relations once, not once per event.
    return this.detailSingleFlight.run(`${ownerId}:${id}`, () => this.loadDetail(ownerId, id));
  }

  private async loadDetail(ownerId: string, id: string) {
    if (!UUID_RE.test(id)) throw new NotFoundException('task not found');
    const task = await this.prisma.task.findFirst({
      where: { id, ownerId },
      include: {
        assignee: { select: { id: true, name: true, model: true } },
        // Its startWhen (docs/condition-triggers-design.md §6.2): what it waits for and the newest reading.
        startWhenCondition: { select: START_WHEN_VIEW_SELECT },
        // The project it is filed under, named: a project's task is not listed on the Tasks page,
        // so a task opened from a link says which project it belongs to and whether that project
        // is still going.
        project: { select: { id: true, title: true, status: true } },
        // author is polymorphic (no FK), so names are resolved separately below.
        comments: {
          orderBy: { createdAt: 'asc' },
          include: {
            // §13.8: what happened to each @-mention this comment made. Included on the read
            // because the whole point of the ledger is that a stuck delivery is VISIBLE — a status
            // nobody can see is a `logger.warn` with a table behind it.
            //
            // `mentionDeliveryVersion` 0 means the comment predates the ledger and was delivered by
            // the inline loop, which recorded nothing: clients render that as LEGACY_UNTRACKED
            // rather than as delivered or failed, because neither was ever established.
            deliveries: {
              orderBy: { createdAt: 'asc' },
              select: {
                id: true,
                workspaceId: true,
                status: true,
                attempts: true,
                errorCode: true,
                requiredAction: true,
                lastError: true,
                nextAttemptAt: true,
                targetSessionId: true,
                turnId: true,
              },
            },
          },
        },
        // The task's input files. Metadata only — the bytes are fetched per id from
        // `GET /attachments/:id`, exactly as the transcript fetches a message's images, so
        // hydrating a task detail never carries a design mock through this response.
        attachments: {
          orderBy: { createdAt: 'asc' },
          select: { id: true, mimeType: true, sizeBytes: true, fileName: true, createdAt: true },
        },
        sessions: {
          orderBy: { createdAt: 'desc' },
          select: {
            // What the run's word on the wire is derived from (sessions/session-legacy-words.ts). Its
            // `endReason` is on the wire too: a graceful recycle and a hard stop both read CANCELLED, so
            // the panel's run chip needs the reason to tell "dormant" from "cancelled" (TaskDetailPanel).
            ...LEGACY_STATUS_SELECT,
            id: true,
            title: true,
            completedAt: true,
            archivedAt: true,
            deletedAt: true,
            createdAt: true,
            // What the run actually ran on, for the Runs list's "model · effort" (model routing §9):
            // the route beside it says what smart selection picked, or would have picked.
            model: true,
            effort: true,
            // What the run has cost so far, for the panel's status line and its Now card.
            costUsd: true,
            // The run's own outcome sentence ("runner offline", "acceptance command exited 1; expected 0"):
            // the task run sidebar's status pill names its cause from it (@orbit/shared taskStatusReason).
            error: true,
            workspace: { select: { name: true } },
          },
        },
        creatorSession: {
          select: {
            ...LEGACY_STATUS_SELECT,
            id: true,
            title: true,
            completedAt: true,
            archivedAt: true,
            deletedAt: true,
          },
        },
        // Prerequisites this task waits on, and the tasks blocked until this one is DONE.
        dependsOn: {
          include: { dependsOnTask: { select: { id: true, title: true, status: true } } },
        },
        dependedOnBy: {
          include: { task: { select: { id: true, title: true, status: true } } },
        },
        // §13.6, the backward direction: the attempts this task replaced. Part of THIS query
        // rather than a second one — it is an indexed lookup either way, and `get` is on the path
        // of every task page.
        supersedes: {
          select: { id: true, title: true, status: true, terminalReason: true, supersededAt: true },
          orderBy: [{ supersededAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!task) throw new NotFoundException('task not found');
    // Read the same successor-tail facts as task_list, Run Now, both automatic starters and the
    // commit gate. The relation above intentionally remains the stored audit edge (W); readiness
    // is answered by the current work holder at the trusted chain tail (S).
    //
    // A verification subject's current verifier comes from the read behind the project page and its
    // graph, so the three cannot describe it differently. Which rows are subjects is
    // `completion_policy` with `verifies_task_id`, the same two columns the Ready predicate and the
    // work lanes ask: a `VERIFICATION` criterion says who settles the task, not whether it has work,
    // and a row with work of its own is one whose detail has a verifier state like any other.
    const routeReads = taskRouteReads(this.prisma, ownerId, this.now());
    const placement = await this.previewTaskMachine(routeReads, task, `${task.title}\n\n${task.description ?? ''}`).catch(e => {
      this.logger.warn(`task ${id}: machine placement not read: ${e.message ?? e}`);
      return undefined;
    });
    const [
      dependencyFacts, supersession, autoRunSkipped, workState, progress, verifier, routes, modelHintOptions, integrations,
      forkSource, runsWith, signInHolds, accountHold,
    ] =
      await Promise.all([
        this.dependencyFactsFor(ownerId, [id]),
        this.supersession(ownerId, task),
        this.autoRunSkipped(ownerId, task),
        task.completionPolicy === 'VERIFICATION_PASSED' && task.verifiesTaskId == null
          ? readTaskWorkState(this.prisma, ownerId, task.id)
          : null,
        readTaskProgress(this.prisma, ownerId, task.id),
        // The check that settles this row, for any row that has one: the panel shows it under the
        // subject itself, which is the one place the relation is legible without a query of one's own.
        readCurrentVerifier(this.prisma, ownerId, task.id),
        // The Route Decision behind each run, by the Session its plan named (model routing §7.5).
        readTaskRouteSummaries(this.prisma, ownerId, (task.sessions ?? []).map((session) => session.id)),
        this.modelHintOptions(routeReads, task, placement?.seedMachine),
        task.projectId ? readTaskIntegrationViews(this.prisma, ownerId, task.projectId, [id]) : new Map(),
        forkSourceLine(this.prisma, task),
        this.runsWith(ownerId, task, placement?.seedMachine),
        mayBeSweepCandidate(task)
          ? this.signInHolds(ownerId, Prisma.sql`t.id = ${task.id}::uuid`)
          : new Map<string, SignInHold>(),
        mayBeSweepCandidate(task) ? this.accountHold(ownerId, task, routeReads, placement) : null,
      ]);
    const dependencyState = computeDependencyState(dependencyFacts.get(id) ?? []);
    // The session facts of every run, from the function every other session payload reads
    // (sessions/session-phase.ts), so a run here answers as the same session does elsewhere.
    const runIds = (task.sessions ?? []).map((session) => session.id);
    const [runFacts, runBackground, landings, acceptanceRounds] = await Promise.all([
      readSessionPhaseFields(this.prisma, runIds),
      // And the Background mark's inputs, activity and runningBgCount, as the list row reads them.
      readSessionBackgroundFields(this.prisma, runIds),
      readLandingSettlements(this.prisma, task.sessions ?? []),
      // The EXECUTABLE acceptance rounds each run ran, newest first (migration 1672, tasks/task-acceptance-round.ts).
      readTaskAcceptanceRounds(this.prisma, ownerId, task.id, runIds),
    ]);
    return {
      ...task,
      sessions: (task.sessions ?? []).map((session) => ({
        ...withoutWordFacts(withSessionState(session, landings.get(session.id))),
        ...runFacts.get(session.id),
        ...runBackground.get(session.id),
        route: routes.get(session.id) ?? null,
        acceptanceRounds: acceptanceRounds.get(session.id) ?? [],
      })),
      creatorSession: task.creatorSession ? withoutWordFacts(withSessionState(task.creatorSession)) : null,
      comments: await this.resolveCommentAuthors(task.comments),
      dependencyState,
      blocked: !canRun(dependencyState),
      autoRunSkipped,
      // Why the auto-run sweep holds this task although it reads Ready: its engine is signed out on its
      // runner (signInHolds, the sweep's own rule). Null while nothing of the kind holds it.
      hold: signInHolds.get(task.id) ?? null,
      // Why its next automatic start stands down although it reads Ready: no account that could run it can run now
      // (docs/routing-account-health-design.md §7.5), with each account's line and when the first is tried again.
      // Null while an account can run it.
      accountHold: accountHold ?? null,
      // While it waits for its condition: "Waiting for: <text>", with the condition's lastValue and lastSampleAt.
      // Not a dependency state, and not read by the dependency gate: a peer of runAt (task-start-when.ts).
      startWhen: startWhenView(task.startWhenCondition),
      // Read once, as `startWhen` above.
      startWhenCondition: undefined,
      // The last change to this task's completion criterion, read back out of the audit column the
      // change door writes: which criterion it moved away from, which it landed on, and why.
      // Derived rather than stored a second time — the reason column already carries all three, and
      // a reader should not have to parse prose to learn that "what counts as done" was rewritten.
      // Null on every task whose criterion is still the one it was declared with.
      completionCriterionChange: readTaskCriterionChange(task.completionCriterionOverrideReason),
      // PENDING/BLOCKED/RUNNING/PASSED/FAILED/MISSING on a verification subject, null on every
      // other task.
      verificationState: workState?.verificationState ?? null,
      // The current check of this task, whatever settles it: the newest live row pointing at it,
      // read through the same selector the release rule and the work lanes use. Null when nothing
      // checks it — including on a subject, whose empty state says so in place.
      verifier,
      // What the task's run reported with task_progress_report, from the read that tool makes
      // (readTaskProgress), so the two cannot disagree: a task that never reported reads as epoch 0,
      // revision 0 with nothing in it, not as null. Not the top-level `lastProgressAt` spread in
      // above: that one, with `progressState` and `convergenceCounters`, is the project convergence
      // ledger's (projects/convergence-ledger.ts), which no progress report writes.
      progress,
      // What each suggested tier runs as for this task, so no client keeps a tier table of its own.
      modelHintOptions,
      // What the next fresh run starts on, by the resolution dispatch makes (SessionsService.taskRunsWith):
      // "Runs with" on every client reads this rather than the assignee's lastEngine/lastProvider.
      runsWith,
      // Where the work stands between DONE and main, with its newest LAND_TASK (§2.7a): the read
      // the project's task rows make, so the task's page and the project's cannot disagree.
      integration: integrations.get(id) ?? {
        state: 'NOT_APPLICABLE' as const,
        since: null,
        handler: null,
        openItemId: null,
        jobId: null,
        checksRunningForMs: null,
        landTask: null,
        // A task in no project lands on no project's main branch.
        mainBranch: null,
      },
      // SR18's sentence when this task was forked from a session (design §2.3), null otherwise: the
      // line every client shows where it shows the task's source.
      forkSource,
      ...supersession,
    };
  }

  /** The task's TaskRunsWith, or null when it could not be read: a decoration, never a reason to fail the read. */
  private async runsWith(
    ownerId: string,
    task: { id: string; engine: string | null; provider: string | null; model?: string | null; assigneeId: string | null },
    machine?: SeedMachine,
  ) {
    try {
      return await this.sessions.taskRunsWith(ownerId, {
        id: task.id, engine: task.engine, provider: task.provider, model: task.model, workspaceId: task.assigneeId, machine,
      });
    } catch (e) {
      this.logger.warn(`task ${task.id}: runsWith not read: ${(e as Error)?.message ?? e}`);
      return null;
    }
  }

  /**
   * The Suggested picker's tiers, resolved for this task's engine on its Agent's runner — or null
   * when they could not be read: a decoration on the task page, and never a reason to fail it.
   */
  private async modelHintOptions(
    reads: TaskRouteReads,
    task: { id: string; provider: string | null; assigneeId: string | null },
    machine?: SeedMachine,
  ) {
    try {
      return await readModelHintOptions(reads, task, machine);
    } catch (e) {
      this.logger.warn(`task ${task.id}: model hint options not read: ${(e as Error)?.message ?? e}`);
      return null;
    }
  }

  /**
   * Why the auto-run sweep leaves this task alone although it looks ready to start — for the one
   * cause that says so nowhere else: its current dispatch moment has already had its automatic run
   * (AUTO_RUN_MOMENT_DISPATCHED_SQL), so neither candidate predicate selects it, and the retry policy
   * has not given it a new one. `code` says which of its holds applies and `retryAt` until when
   * (autoRunRetryDecisions, the same decision the sweep acts on). Null for every task that is not
   * what holds, including one whose ended run is due its retry: the next sweep re-arms that moment.
   *
   * On the read because no other surface will ever carry it. The refusals the sweep leaves to its
   * log — quota, disk, the failure backoff, no free slot — are re-offered every minute and clear by
   * themselves; a task out of the candidate set is never offered, so it leaves no log line, and it
   * stays out until the retry policy re-arms it, somebody starts it, or its dispatch moment moves on.
   *
   * Asked only of a task the retry policy reads (AUTO_RUN_RETRY_CANDIDATE_SQL), and so not while a
   * run occupies it: that run is what holds the task then, and naming the moment would send a reader
   * after the wrong cause. `sessionId` is the receipt's, so it still names the run after that Session
   * has been purged; `sessionStatus` and `endReason` are null then.
   */
  private async autoRunSkipped(
    ownerId: string,
    task: { id: string; status: string; autoRunWhenReady: boolean },
  ) {
    if (task.status !== TaskStatus.OPEN || !task.autoRunWhenReady) return null;
    const [moment] = await this.endedAutoRunMoments(
      Prisma.sql`t.id = ${task.id}::uuid AND t.owner_id = ${ownerId}::uuid`,
    );
    if (!moment) return null;
    const decision = (await this.autoRunRetryDecisions([moment])).get(moment.id);
    if (!decision) return null;
    if (decision.code === 'RETRY') return null;
    return {
      code: decision.code,
      dispatchEpoch: moment.dispatchEpoch.toString(),
      sessionId: moment.sessionId,
      sessionStatus: moment.sessionStatus,
      endReason: moment.endReason,
      retryAt: decision.retryAt,
      requiredAction: AUTO_RUN_SKIPPED_REQUIRED_ACTION[decision.code],
    };
  }

  /**
   * §13.6, both directions, for one task.
   *
   * `outcome` is the word a client shows — the one place "failed", "cancelled" and "superseded"
   * are told apart, derived rather than stored so three clients cannot each derive it differently.
   *
   * `supersedes` is what this task replaced (its direct predecessors) and `successorChain` is what
   * replaced it, followed to the attempt that is actually live. The chain is the read the audit
   * wants: a cancelled attempt three replacements deep still answers "so who ended up doing this",
   * and answers it with rows rather than with a comment somebody wrote.
   *
   * One recursive query rather than a loop of finds: the walk is bounded by the same 256 hops the
   * database refuses to exceed, and a per-hop round trip on a page of tasks is the shape that turns
   * an audit read into a timeout.
   */
  private async supersession(
    ownerId: string,
    task: {
      id: string;
      status: string;
      supersededByTaskId: string | null;
      terminalReason: string | null;
      supersedes?: Array<{ id: string; title: string; status: string; terminalReason: string | null }>;
    },
  ) {
    const predecessors = task.supersedes ?? [];
    const forward =
      task.supersededByTaskId == null
        ? []
        : await this.prisma.$queryRaw<Array<{
            id: string; title: string; status: string;
            supersededByTaskId: string | null; terminalReason: string | null; depth: number;
          }>>(Prisma.sql`
            WITH RECURSIVE walk AS (
              SELECT t."id", t."title", t."status"::text, t."superseded_by_task_id", t."terminal_reason", 1 AS depth
                FROM "task" t
               WHERE t."id" = ${task.supersededByTaskId}::uuid AND t."owner_id" = ${ownerId}::uuid
              UNION ALL
              SELECT n."id", n."title", n."status"::text, n."superseded_by_task_id", n."terminal_reason", w.depth + 1
                FROM walk w
                JOIN "task" n ON n."id" = w."superseded_by_task_id" AND n."owner_id" = ${ownerId}::uuid
               WHERE w.depth < ${TASK_SUPERSESSION_MAX_HOPS}
            )
            SELECT "id", "title", "status",
                   "superseded_by_task_id" AS "supersededByTaskId",
                   "terminal_reason" AS "terminalReason",
                   depth
              FROM walk ORDER BY depth`);
    // The chain the pure function would build from the same edges, used to bound what the query
    // returned: a cycle is unwritable (0128's trigger), so if one is ever read it is reported as a
    // truncation rather than followed.
    const edges = new Map<string, string | null>([[task.id, task.supersededByTaskId]]);
    for (const row of forward) edges.set(row.id, row.supersededByTaskId);
    const { chain, truncated } = successorChain(task.id, edges);
    const byId = new Map(forward.map((row) => [row.id, row]));
    return {
      outcome: taskOutcome(task),
      supersededByTaskIdAbsentReason: supersededByAbsentReason(task),
      supersedes: predecessors,
      supersedesEmptyReason: predecessors.length > 0 ? null : ('SUPERSEDES_NOTHING' as const),
      successorChain: chain
        .map((id) => byId.get(id))
        .filter((row): row is NonNullable<typeof row> => row !== undefined)
        .map((row) => ({
          id: row.id,
          title: row.title,
          status: row.status,
          terminalReason: row.terminalReason,
        })),
      successorChainTruncated: truncated,
    };
  }

  /**
   * Resolve each comment's polymorphic author (USER|AGENT) to a display name in one
   * batched pass (no FK to include). Returns the comments with an added authorName.
   */
  private async resolveCommentAuthors(comments: TaskComment[]) {
    if (comments.length === 0) return [];
    const userIds = comments.filter((c) => c.authorType === CreatorType.USER).map((c) => c.authorId);
    const workspaceIds = comments.filter((c) => c.authorType === CreatorType.AGENT).map((c) => c.authorId);
    const [users, workspaces] = await Promise.all([
      userIds.length
        ? this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : [],
      workspaceIds.length
        ? this.prisma.workspace.findMany({ where: { id: { in: workspaceIds } }, select: { id: true, name: true } })
        : [],
    ]);
    const names = new Map<string, string>();
    for (const u of users) names.set(u.id, u.name);
    for (const a of workspaces) names.set(a.id, a.name);
    return comments.map((c) => ({ ...c, authorName: names.get(c.authorId) ?? null }));
  }

  /**
   * `actingSessionId` is the run this edit is being made FROM, when there is one — the runner
   * sends it on every task write an agent makes. It answers the two questions on this path that
   * turn on WHO is writing rather than on what is being written: §13.2's independence rule, and
   * the criterion-key bound on coordinator-opened work. Everything else about a task edit is
   * authorised by the owner, not by which run happened to make it, except that neither a verifier
   * nor the criterion a task serves is another run's to write (`verifier-write-authority.ts`).
   */
  async update(ownerId: string, id: string, dto: UpdateTaskDto, actingSessionId?: string) {
    // Internal write planning must receive its own raw UUID-shaped object. A public GET response is
    // mutated in place by PublicIdInterceptor, so joining that response's single-flight promise
    // could turn ids into their display spelling before this write uses them as database keys.
    const before = await this.loadDetail(ownerId, id);
    // DONE is the output of `deriveTaskCompletionStatus`, never an edit. Keep DONE in the DTO enum
    // so this boundary can answer with the task's actual criterion and its usable remedy; rejecting
    // it in generic request validation would recreate the "forbidden, but no path" wall this
    // change exists to remove. The rule applies equally to a person (no Session header), a project
    // judgment/coordinator Session, the task's own run, a verifier and any other Session.
    if (dto.status === TaskStatus.DONE) {
      const criterion = before.completionCriterion as TaskCompletionCriterionValue;
      const remedy = taskCompletionRequiredAction(criterion, {
        verifiesTaskId: before.verifiesTaskId,
      });
      throw new ForbiddenException({
        code: 'DIRECT_TASK_DONE_REFUSED',
        criterion,
        requiredAction: remedy.requiredAction,
        message:
          `task.status DONE is derived from the declared ${criterion} criterion and cannot be ` +
          `written directly by a person, coordinator or execution session; ${remedy.instruction}. ` +
          'A task run may still write FAILED as its conservative outcome.',
      });
    }
    // Who may write the verification relation (`verifier-write-authority.ts`). Ahead of the move
    // request below, which is a write of this row too, and read only when this row is a verifier or
    // is about to become one, so an ordinary edit from a run pays nothing. Before the transaction,
    // like every refusal on this path: a peer whose write lands just as the coordinator attaches
    // the row has done no more than an edit made a moment earlier, which is its to make.
    if (actingSessionId && (before.verifiesTaskId != null || dto.verifiesTaskId != null)) {
      const runsTask = await taskOfRunBehind(this.prisma, ownerId, actingSessionId);
      if (runsTask !== null && runsTask !== id) {
        throw new ForbiddenException(verifierWriteFromRunRefusalBody());
      }
    }
    // A task has at most one of runAt and startWhen (task_run_at_or_start_when_chk): refused here as a sentence
    // rather than at the CHECK as a 500.
    if (dto.runAt != null && before.startWhenConditionId) {
      throw new BadRequestException({
        code: TASK_START_WHEN_AND_RUN_AT,
        message: 'this task starts when its condition holds; a task has at most one of runAt and startWhen',
      });
    }
    // A schedule, or auto-run switched on, starts the task in Auto with no
    // session in the way, so a session that may not start that with `task_start` may not arrange it.
    if (actingSessionId && (dto.runAt != null || (dto.autoRunWhenReady === true && !before.autoRunWhenReady))) {
      await this.sessions.assertMayStartInMode(
        ownerId,
        actingSessionId,
        {
          engine: dto.engine ?? before.engine,
          provider: dto.provider ?? before.provider,
          model: dto.model ?? before.model,
          workspaceId: dto.assigneeId ?? before.assigneeId,
          permissionMode: PermissionMode.AUTO,
          anchor: () => taskRunAnchor(this.prisma, id),
        },
        'A schedule or auto-run would start this task in Auto. ' +
          'A person can press Start on the task page, or switch this session to Auto.',
      );
    }
    // Unit L4, the edit door's crossing: a session that sends another project WITH a `handoff` is
    // asking for this task to be moved, and a request is not a write — it files the question (or
    // finds the one already waiting) and moves nothing. Only a session asks: the owner's own move
    // is §4 R1's and goes on below exactly as before, `handoff` or not. Only from a project, since
    // a move leaves one. And only while the contract is enforced: in `observe` nothing is refused,
    // so the write proceeds as it did before this door existed. `projectId: null` with a `handoff`
    // asks for the task to be taken out of its project (account owner, 2026-11-13): §4 R4 refuses
    // a session that writes that, and this is how it asks instead.
    if (actingSessionId && dto.handoff != null
      && (typeof dto.projectId === 'string' || dto.projectId === null)
      && before.projectId && dto.projectId !== before.projectId
      && projectScopeMode() === 'enforce') {
      return this.requestMove(ownerId, { ...before, projectId: before.projectId }, dto, actingSessionId);
    }
    // A task's project decides who is directly related to its runs, so a session narrower than one of
    // them may not write it (sessions/session-reach.ts). Past the request above, which writes nothing and
    // goes to the owner. A person's own edit names no session and is not asked.
    if (actingSessionId && typeof dto.projectId === 'string' && dto.projectId !== before.projectId) {
      await this.sessions.assertMayMoveRuns(ownerId, actingSessionId, id);
    }
    // ...and the same request once the account owner's confirmation has moved the task: it is
    // already where it asked to go. See `appliedMoveReplay`; anything it does not recognise as that
    // request goes on below as the ordinary update it is.
    if (actingSessionId && dto.handoff != null && typeof dto.projectId === 'string'
      && before.projectId && dto.projectId === before.projectId
      && projectScopeMode() === 'enforce') {
      const replayed = await this.appliedMoveReplay(
        ownerId, { ...before, projectId: before.projectId }, dto, actingSessionId,
      );
      if (replayed) return replayed;
    }
    // A task written CANCELLED ends the run working it (the reaper's rule for a task gone terminal, which
    // leaves a session that is only reading it alone), so a session that may not end that run may not do it
    // from here (sessions/session-reach.ts). Past the two requests above, which write no status. A write that
    // changes nothing ends nothing, and a person's own edit names no session.
    if (dto.status === TaskStatus.CANCELLED && before.status !== TaskStatus.CANCELLED) {
      await this.assertMayStopRuns(ownerId, actingSessionId, { taskId: id, startsTaskWork: true }, 'cancelTask');
    }
    // Which criterion a task serves is what decides whether that criterion is satisfied: taking the
    // unfinished work off it, or naming it on finished work, satisfies it with nothing done. So a
    // run writes this for its own task and for no other. What settles a task is the same question:
    // given another task's standard, a run could have it settle on a command of its own choosing with
    // nobody judging anything, so those fields are not a run's to write either, on anything but a task
    // it filed itself that serves no criterion. A request to move a task is not this write, and has
    // gone above. Asked on the mention rather than on a change, and only when one is mentioned, so an
    // ordinary edit from a run pays nothing.
    const writesStandard = dto.completionCriterion !== undefined
      || dto.acceptanceCommand !== undefined
      || dto.acceptanceExpectedExitCode !== undefined
      || dto.completionPolicy !== undefined
      || dto.acceptanceCriteria !== undefined;
    if (actingSessionId && (dto.criterionKey !== undefined || writesStandard)) {
      const runsTask = await taskOfRunBehind(this.prisma, ownerId, actingSessionId);
      if (runsTask !== null && runsTask !== id) {
        if (dto.criterionKey !== undefined) throw new ForbiddenException(criterionKeyFromRunRefusalBody());
        if (before.creatorSessionId !== actingSessionId || before.criterionDefinitionId != null) {
          throw new ForbiddenException(completionStandardFromRunRefusalBody());
        }
      }
    }
    const acceptanceCommand = dto.acceptanceCommand === undefined
      ? before.acceptanceCommand
      : (dto.acceptanceCommand ?? null);
    const acceptanceExpectedExitCode = dto.acceptanceExpectedExitCode === undefined
      ? before.acceptanceExpectedExitCode
      : (dto.acceptanceExpectedExitCode ?? null);
    const acceptanceTimeoutSeconds = dto.acceptanceTimeoutSeconds === undefined
      ? before.acceptanceTimeoutSeconds
      : (dto.acceptanceTimeoutSeconds ?? null);
    const verifiesTaskIdAfter =
      dto.verifiesTaskId === undefined ? before.verifiesTaskId : (dto.verifiesTaskId ?? null);
    const attachesVerifier = before.verifiesTaskId == null && verifiesTaskIdAfter != null;
    let completionPolicy = dto.completionPolicy ?? before.completionPolicy;
    let completionCriterion = before.completionCriterion as TaskCompletionCriterionValue;
    if (dto.completionCriterion !== undefined) {
      completionCriterion = dto.completionCriterion;
    } else if (
      dto.acceptanceCommand !== undefined || dto.acceptanceExpectedExitCode !== undefined
    ) {
      completionCriterion = acceptanceCommand != null
        ? 'EXECUTABLE'
        : completionPolicy === 'VERIFICATION_PASSED' ? 'VERIFICATION' : 'EVIDENCE_JUDGMENT';
    } else if (dto.completionPolicy !== undefined) {
      completionCriterion = completionPolicy === 'VERIFICATION_PASSED'
        ? 'VERIFICATION'
        : completionCriterion === 'VERIFICATION' ? 'EVIDENCE_JUDGMENT' : completionCriterion;
    }
    // The relation is the verifier declaration. Attaching it without restating two more fields
    // produces the coherent role; explicit contradictions still reach the shared validator.
    if (verifiesTaskIdAfter != null) {
      if (dto.completionCriterion === undefined) completionCriterion = 'VERIFICATION';
      if (dto.completionPolicy === undefined) completionPolicy = 'MANUAL';
    } else if (before.verifiesTaskId != null && dto.verifiesTaskId === null
      && dto.completionCriterion === undefined) {
      throw new BadRequestException({
        code: 'VERIFIER_DETACH_REQUIRES_COMPLETION_DECLARATION',
        kind: 'REFUSAL',
        requiredAction: 'DECLARE_THE_ORDINARY_TASK_COMPLETION_CRITERION',
        message:
          'Detaching a verification task removes the verdict that completes it; declare its new ' +
          'completionCriterion (and matching completionPolicy/evidence fields) in the same request.',
      });
    }
    const touchesCompletionDeclaration = dto.completionCriterion !== undefined
      || dto.acceptanceCommand !== undefined
      || dto.acceptanceExpectedExitCode !== undefined
      || dto.acceptanceTimeoutSeconds !== undefined
      || dto.completionPolicy !== undefined
      || dto.verifiesTaskId !== undefined;
    if (touchesCompletionDeclaration) {
      // The MERGED declaration, so an edit that clears the command while a budget is still stored
      // is refused with a sentence here rather than by 0236's CHECK constraint as a 500.
      this.assertCompletionDeclaration({
        completionCriterion,
        acceptanceCommand,
        acceptanceExpectedExitCode,
        acceptanceTimeoutSeconds,
        completionPolicy,
        verifiesTaskId: verifiesTaskIdAfter,
      });
      // And the same merged value against the filing this write leaves behind. Merged rather than
      // as-spelled because on this door EVIDENCE_JUDGMENT is reachable without ever being named:
      // `{acceptanceCommand: null, acceptanceExpectedExitCode: null}` clears the pair and
      // re-resolves to it, which is the spelling a client can reach today. Ahead of the
      // criterion-change door below, so a caller who cannot make this edit at all is told that
      // rather than being asked to explain a change that is going to be refused anyway.
      this.assertCriterionHasAProject(
        completionCriterion,
        verifiesTaskIdAfter,
        dto.projectId === undefined ? before.projectId : (dto.projectId ?? null),
        before.creatorSessionId,
      );
    } else if (dto.projectId === null && completionCriterion === 'VERIFICATION') {
      // Taking the task out of its project touches no declaration, which is why EVIDENCE_JUDGMENT
      // is not asked about it: a row of that kind in no project still settles against its own
      // acceptanceCriteria. A verification subject settles nowhere outside a project — nobody there
      // files the verification it waits for — so unfiling one is refused as declaring one there is.
      this.assertCriterionHasAProject(
        completionCriterion, verifiesTaskIdAfter, null, before.creatorSessionId,
      );
    }
    // Migration 0373's reason and its sentence, as this write leaves them (`owner-confirmation-reason.ts`).
    // They explain OWNER_CONFIRMED and nothing else, so a write that lands on another criterion
    // clears both, and refuses only what it SENT: a reason or a sentence beside that criterion. On
    // OWNER_CONFIRMED the stored ones stand unless replaced, and null takes both back.
    let ownerConfirmationReasonAfter: OwnerConfirmationReasonValue | null = null;
    let ownerConfirmationReasonNoteAfter: string | null = null;
    if (completionCriterion !== 'OWNER_CONFIRMED') {
      this.assertOwnerConfirmationReasonShape({
        completionCriterion,
        reason: dto.ownerConfirmationReason,
        note: dto.ownerConfirmationReasonNote,
      });
    } else {
      ownerConfirmationReasonAfter = dto.ownerConfirmationReason === undefined
        ? (before.ownerConfirmationReason ?? null)
        : dto.ownerConfirmationReason;
      if (dto.ownerConfirmationReason === null) {
        this.assertOwnerConfirmationReasonShape({
          completionCriterion, reason: null, note: dto.ownerConfirmationReasonNote,
        });
      } else {
        ownerConfirmationReasonNoteAfter = dto.ownerConfirmationReasonNote === undefined
          ? (before.ownerConfirmationReasonNote ?? null)
          : normaliseOwnerConfirmationReasonNote(dto.ownerConfirmationReasonNote);
      }
      this.assertOwnerConfirmationReasonShape({
        completionCriterion,
        reason: ownerConfirmationReasonAfter,
        note: ownerConfirmationReasonNoteAfter,
      });
    }
    // The independence door, and the third question on this path that turns on WHO is writing.
    //
    // §13.2 walls off the ANSWER: a verdict cannot be concluded from the run of the task it
    // verifies, and an evidence decision cannot be made by the session that produced the evidence.
    // Nothing walled off the QUESTION, so a run that could not have itself judged done could
    // rewrite what done MEANT instead — declare EXECUTABLE, name a command of its own choosing,
    // and have that command's exit code settle its own task a minute later, with nothing on the
    // row afterwards to say the standard had moved at all.
    //
    // Only a real move is refused, and only the parts of the declaration that state the answer:
    // `acceptanceTimeoutSeconds` stays this run's to raise, because a budget bounds how long the
    // declared command may run without changing what it has to report.
    //
    // The session read is behind that test rather than beside it: an ordinary edit from a run —
    // a rename, a FAILED self-report, a dependency change — must not pay for a query about a rule
    // it cannot be breaking. Before the transaction, like every refusal on this path, and after
    // the two pure checks above so a request that is incoherent or that no caller could make is
    // told THAT rather than being told who is asking.
    if (actingSessionId && touchesCompletionDeclaration) {
      const rewritten = taskCompletionStandardRewrite(
        {
          completionCriterion: before.completionCriterion as TaskCompletionCriterionValue,
          acceptanceCommand: before.acceptanceCommand ?? null,
          acceptanceExpectedExitCode: before.acceptanceExpectedExitCode ?? null,
          completionPolicy: before.completionPolicy ?? null,
          verifiesTaskId: before.verifiesTaskId ?? null,
        },
        {
          completionCriterion,
          acceptanceCommand,
          acceptanceExpectedExitCode,
          completionPolicy,
          verifiesTaskId: verifiesTaskIdAfter,
        },
      );
      if (rewritten.length > 0) {
        const actingSession = await this.prisma.session.findFirst({
          where: { id: actingSessionId, ownerId },
          select: { taskId: true },
        });
        // A conversation a run opened answers as that run, or the run could hand this edit to one.
        if (actingSession?.taskId === id || await taskOfRunBehind(this.prisma, ownerId, actingSessionId) === id) {
          throw new ForbiddenException(taskSelfRewrittenStandardRefusalBody(rewritten));
        }
      }
    }
    // The criterion-change door (`task-completion-criterion-change-guard.ts`).
    //
    // Judged on the MERGED criterion, for the same reason the declaration above is: `EXECUTABLE` is
    // reachable without ever naming it — sending the acceptance pair alone derives it — so a door
    // that only watched `dto.completionCriterion` would refuse the spelling and wave the synonym
    // through. What is questioned is the criterion this write LANDS on differing from the stored
    // one, and only on a request that touches the completion declaration at all.
    //
    // Before the transaction, like every refusal on this path, so an unexplained change writes
    // nothing at all rather than being rolled back.
    let criterionChangeRecord: string | null = null;
    if (touchesCompletionDeclaration && completionCriterion !== before.completionCriterion) {
      const change = {
        from: before.completionCriterion as TaskCompletionCriterionValue,
        to: completionCriterion,
      };
      const reason = normaliseTaskCriterionOverrideReason(dto.completionCriterionOverrideReason);
      if (reason == null) throw new BadRequestException(taskCriterionChangeRefusalBody(change));
      criterionChangeRecord = formatTaskCriterionChange({ ...change, reason });
    }
    // Attaching a verifier role drops audit prose that has stopped describing the row (see the
    // write below). A stored change record never stops describing it, so it is not that prose.
    const clearsStaleOverrideReason = attachesVerifier
      && readTaskCriterionChange(before.completionCriterionOverrideReason) == null;
    // The codeless door (`task-codeless.ts`): turning an existing task codeless is asked why (it does not decide landing), and refused for a task whose commits are
    // already somewhere — those are work that has to land. Only the change is questioned: re-sending
    // the value the task has, or taking the declaration back, writes no reason and needs none.
    // Before the transaction, like every refusal on this path.
    const declaresCodeless = dto.codeless === true && !before.codeless;
    const withdrawsCodeless = dto.codeless === false && before.codeless;
    let codelessReason: string | null = null;
    if (declaresCodeless) {
      codelessReason = normaliseCodelessReason(dto.codelessReason);
      if (codelessReason == null) throw new BadRequestException(taskCodelessReasonRequiredBody());
      const commits = await readTaskCommitEvidence(this.prisma, id);
      if (commits.length > 0) throw new ConflictException(taskCodelessHasCommitsBody(commits));
    }
    if (dto.assigneeId) await this.assertOwnedWorkspace(ownerId, dto.assigneeId);
    if (dto.listId) await this.assertOwnedList(ownerId, dto.listId);
    if (dto.projectId) await this.assertOwnedProject(ownerId, dto.projectId);
    // SR55: an edit may not move a forked task where its next run could only be refused — into a
    // project with a code binding, or onto a workspace on another machine than its snapshot's. Asked of
    // what the edit changes only, before the transaction, like every refusal on this path.
    // `before` is the full row (loadDetail reads every column), so an ordinary task pays no query here.
    if ((dto.assigneeId || dto.projectId) && (dto.assigneeId !== before.assigneeId || dto.projectId !== before.projectId)) {
      if (before.forkRunnerId && before.forkSessionId) {
        await assertForkPlacement(this.prisma, ownerId,
          { forkRunnerId: before.forkRunnerId, forkSessionId: before.forkSessionId },
          {
            assigneeId: dto.assigneeId && dto.assigneeId !== before.assigneeId ? dto.assigneeId : null,
            projectId: dto.projectId && dto.projectId !== before.projectId ? dto.projectId : null,
          });
      }
    }
    // The engine, provider and model pins as this write leaves them — each three-state; a provider
    // alone carries the engine it runs on by default, and an engine alone is checked against the
    // provider pin the task keeps (docs/provider-engine-contract.md §3.5).
    const pins = dto.engine !== undefined || dto.provider !== undefined || dto.model !== undefined
      ? await this.resolvePins(ownerId, dto, { engine: before.engine, provider: before.provider })
      : {};
    // Unit L3 §4. An update never re-files a task on its own — a write that does not mention the
    // project leaves it exactly where it is — so this binds nothing and only refuses: it is what
    // stops a coordinator editing work inside another project's goal (R6), moving work across the
    // line without declaring it (R7), or emptying a task out of the project that counts it (R4).
    // Before the transaction, so a refusal writes nothing and takes no lock.
    let scopeWorld: ScopeWorld | undefined;
    let scopeFence: (ScopeWriteInput & { boundProjectId: string | null }) | undefined;
    // The project this write LANDS in, as the scope contract derives it rather than as the caller
    // spelled it. Read by the criterion declaration below, which resolves its key against that
    // project and no other — the same rule `create` states, for the same reason: a key read out of
    // a project the task is not in would resolve somewhere the work does not live.
    let boundProjectId: string | null = null;
    {
      const scopeWrite: ScopeWriteInput = {
        operation: 'UPDATE_TASK',
        taskId: id,
        requestedProjectId: dto.projectId === undefined ? undefined : (dto.projectId ?? null),
        currentProjectId: before.projectId ?? null,
        scopeToken: dto.scopeToken,
      };
      scopeWorld = await this.projectScopeWorld(
        this.prisma, ownerId, actingSessionId, [scopeWrite],
      );
      boundProjectId = this.admitScopedWrite(scopeWorld, scopeWrite);
      // Only a write that actually claims a goal is fenced. The owner's edits and edits to tasks
      // that belong to no project keep the one-statement path exactly as they had it.
      if (scopeWorld.principal !== 'USER'
        && (boundProjectId !== null || scopeWrite.currentProjectId !== null)) {
        scopeFence = { ...scopeWrite, boundProjectId };
      }
    }
    // Owner rulings R1, R2: a write that pins, or that moves a pinned task to another assignee (whose
    // runner decides), leaves the task on a model that has Auto, judged as the write leaves it. Before
    // the transaction, like every refusal here.
    if (dto.engine !== undefined || dto.provider !== undefined || dto.model !== undefined
      || (dto.assigneeId !== undefined && dto.assigneeId !== before.assigneeId)) {
      await this.assertPinnedModelHasAuto(ownerId, {
        id,
        projectId: dto.projectId === undefined ? before.projectId : (dto.projectId ?? null),
        assigneeId: dto.assigneeId === undefined ? before.assigneeId : (dto.assigneeId ?? null),
        engine: pins.engine !== undefined ? pins.engine : before.engine,
        provider: pins.provider !== undefined ? pins.provider : before.provider,
        model: pins.model !== undefined ? pins.model : before.model,
      }, { taskId: id });
    }
    // Validate a newly supplied link against the task's effective project before opening the
    // update transaction. Clearing the link (`null`) is always allowed and needs no item lookup.
    if (dto.fixesOpenItemId) {
      await this.assertFixesOpenItem(
        this.prisma,
        ownerId,
        dto.projectId === undefined ? before.projectId : (dto.projectId ?? null),
        dto.fixesOpenItemId,
        actingSessionId,
      );
    }
    // Migration 0232's declaration, on the edit door — the half `create` has had since T1 and this
    // one has not. Its absence is what made a stale declaration a mark with no remedy: the mark
    // asks somebody to re-read the criterion and declare again, and re-declaring was the one thing
    // no caller could do.
    //
    // A blank key is refused rather than read as the retraction. `null` is how a declaration is
    // taken back and there is deliberately no second spelling for it — an unset shell variable
    // arriving as `""` must not quietly detach work from the criterion it was filed under.
    if (typeof dto.criterionKey === 'string' && dto.criterionKey.trim() === '') {
      throw new ForbiddenException(this.criterionUnknown('""',
        'a blank key names no criterion, and it is not how a declaration is taken back. Pass one '
        + 'of the keys project_get returns, or `null`.'));
    }
    // Before the transaction, like every other refusal on this path, so a refused declaration
    // leaves the one the task already had exactly as it was.
    const criterionDeclaration = dto.criterionKey
      ? (await this.resolveCriterionDeclarations(
        ownerId, [{ projectId: boundProjectId, criterionKey: dto.criterionKey }],
      )).get(0) ?? null
      : null;
    // The task as this write leaves it — the merged criterion, the project it is filed under and
    // the criterion it serves — asked only when the write moves one of the three: a row that
    // already stands is not re-judged by an edit that declares nothing new. Before the transaction,
    // like every refusal on this path.
    {
      const projectId = dto.projectId === undefined ? before.projectId : (dto.projectId ?? null);
      const criterionDefinitionId = dto.criterionKey === undefined
        ? before.criterionDefinitionId
        : (criterionDeclaration?.criterionDefinitionId ?? null);
      if (completionCriterion !== before.completionCriterion
        || projectId !== before.projectId
        || criterionDefinitionId !== before.criterionDefinitionId) {
        await this.assertOwnerConfirmationDelegated(ownerId, actingSessionId, [{
          itemIndex: null, completionCriterion, projectId, criterionDefinitionId,
          ownerConfirmationReason: ownerConfirmationReasonAfter,
        }]);
      }
    }
    // Whether this write can move the task within the project/subtask structure. It decides both
    // that the hierarchy rules are checked at all and that the write takes the owner lock: the
    // check and the update it authorises have to be one serialized step, not two.
    const touchesHierarchy =
      dto.projectId !== undefined ||
      dto.parentTaskId !== undefined ||
      dto.verifiesTaskId !== undefined;
    const dependsOnTaskIds =
      dto.dependsOnTaskIds === undefined ? undefined : [...new Set(dto.dependsOnTaskIds)];
    if (dependsOnTaskIds?.includes(id)) {
      throw new BadRequestException('A task cannot depend on itself');
    }
    if (dependsOnTaskIds?.length) {
      await this.assertOwnedTasks(ownerId, dependsOnTaskIds);
    }
    // Set when this write touches §13.6's three supersession columns; applied as one statement
    // inside the transaction below (see where it is filled in for why it cannot go in `data`).
    let supersession: { successorId: string | null; at: Date | null; reason: string | null } | null =
      null;
    const data: Prisma.TaskUpdateInput = {
      title: dto.title,
      description: dto.description,
      status: dto.status,
      dueDate: dto.dueDate === null ? null : dto.dueDate ? new Date(dto.dueDate) : undefined,
      // Three-state, same as dueDate: omitted preserves the schedule, null cancels it, an instant
      // (re)schedules. Cancelling is a plain write with no dispatch consequence — nothing has been
      // consumed, so there is nothing to put back.
      runAt: dto.runAt === null ? null : dto.runAt ? new Date(dto.runAt) : undefined,
      // Whole-set replacement, not a merge: omitted keeps the current labels, [] clears them.
      // A merge would leave no way to remove one.
      labels: dto.labels === undefined ? undefined : normalizeTaskLabels(dto.labels),
      // Three-state like the FKs above, except these are plain columns: omitted keeps the current
      // pin, null goes back to inheriting the assignee's engine/provider/model (resolved above).
      engine: pins.engine,
      provider: pins.provider,
      model: pins.model,
      modelHint: dto.modelHint,
      modelHintReason: dto.modelHintReason,
      acceptanceCriteria:
        dto.acceptanceCriteria === undefined ? undefined : (dto.acceptanceCriteria ?? null),
      acceptanceCommand:
        dto.acceptanceCommand === undefined ? undefined : (dto.acceptanceCommand ?? null),
      acceptanceExpectedExitCode:
        dto.acceptanceExpectedExitCode === undefined
          ? undefined
          : (dto.acceptanceExpectedExitCode ?? null),
      // Clearing the command clears the budget with it: a budget outliving the command it bounds
      // is exactly what 0236's CHECK constraint refuses, and the caller did ask for the pair to go.
      acceptanceTimeoutSeconds:
        acceptanceCommand == null ? null
          : dto.acceptanceTimeoutSeconds === undefined
            ? undefined
            : (dto.acceptanceTimeoutSeconds ?? null),
      completionCriterion: touchesCompletionDeclaration ? completionCriterion : undefined,
      autoRunWhenReady: dto.autoRunWhenReady,
      // Three-state on the wire, two on the row: omitted keeps it, null goes back to the default.
      // Nothing is dispatched or fenced by this write — the doors read the column the next time
      // they have more ready tasks than room (see Task.priority).
      priority: dto.priority === undefined ? undefined : (dto.priority ?? 0),
      completionPolicy: touchesCompletionDeclaration ? completionPolicy : undefined,
      // A role declaration is not a criterion exception.  In particular, attaching an old task
      // must not preserve a EVIDENCE_JUDGMENT override reason that no longer describes the row.
      //
      // A change record is the exception to that clear, in both directions. One written by the
      // door above outranks it, because it is the sentence that describes the row this write
      // leaves behind; and one already stored survives it, because attaching a role is not a
      // licence to erase how this task came to carry the criterion it has.
      completionCriterionOverrideReason:
        criterionChangeRecord ?? (clearsStaleOverrideReason ? null : undefined),
      // Written only when the write moves them, so an edit that says nothing about them — the
      // common case — leaves the columns out of the UPDATE.
      ownerConfirmationReason:
        ownerConfirmationReasonAfter !== (before.ownerConfirmationReason ?? null)
          ? ownerConfirmationReasonAfter
          : undefined,
      ownerConfirmationReasonNote:
        ownerConfirmationReasonNoteAfter !== (before.ownerConfirmationReasonNote ?? null)
          ? ownerConfirmationReasonNoteAfter
          : undefined,
      // The declaration and its reason move together: written with the reason the door above
      // asked for, and taken back with it — a reason left on a task that lands again would be
      // explaining a declaration it no longer makes.
      codeless: declaresCodeless || withdrawsCodeless ? dto.codeless : undefined,
      codelessReason: declaresCodeless ? codelessReason : withdrawsCodeless ? null : undefined,
      // Three-state like the pins above: omitted keeps the conclusion, null revokes it. Revoking is
      // a real operation rather than an undo — a subject completed by VERIFICATION_PASSED goes back
      // to OPEN on the next reconcile, which is the point of storing the verdict rather than
      // reading "the verification finished" as a pass.
      verdict: dto.verdict === undefined ? undefined : (dto.verdict ?? null),
    };
    // What this task verifies AFTER the write, not before it: one call may both point a task at a
    // subject and conclude about it, and judging the verdict against the old column would refuse
    // the second half of a write whose first half made it legal.
    const verifiesTaskId = verifiesTaskIdAfter;
    // The column is only meaningful on a row that names what it verifies, and the database says so
    // too (0123's task_verdict_requires_subject). Checked here as well so the caller gets the
    // reason rather than a constraint name.
    if (dto.verdict != null && !verifiesTaskId) {
      throw new BadRequestException(
        'Only a verification task can carry a verdict — this task does not verify anything',
      );
    }
    if (dto.verdict != null && dto.verdict !== before.verdict && verifiesTaskId
      && (before.status === TaskStatus.CANCELLED || taskRetirement(before) != null)) {
      throw new ConflictException({
        code: 'RETIRED_VERIFIER_VERDICT_REFUSED',
        kind: 'REFUSAL',
        requiredAction: 'RESTORE_THE_VERIFIER_BEFORE_RECORDING_A_VERDICT',
        message:
          'A cancelled or retired verification task cannot record a verdict and be revived by ' +
          'that derived completion fact. Restore it explicitly first, or file a new verifier.',
      });
    }
    // `[K5]` criterion 6, and §13.2 V1 said as a refusal for the first time.
    //
    // "A check's carrier is its own TERMINAL state plus a structured result" was the legacy rule.
    // Direct DONE is now refused before this point and an explicit VERIFICATION criterion consumes
    // PASS itself, but this invariant remains for existing rows and non-API writers: a verifier row
    // that somehow reaches DONE without a verdict must still fail closed rather than look settled.
    //
    // Judged on the row AFTER the write, so both legal spellings survive: conclude and finish in
    // one call, or write the verdict first and the status after. What stops being expressible is
    // finishing a check without saying what it found. Migration 0141 carries the same rule for
    // writers that never reach this method.
    const concludedVerdict = dto.verdict === undefined ? before.verdict : (dto.verdict ?? null);
    const supersededByTaskIdAfter = dto.supersededByTaskId === undefined
      ? before.supersededByTaskId
      : (dto.supersededByTaskId ?? null);
    const terminalReasonAfter = supersededByTaskIdAfter
      ? 'SUPERSEDED'
      : dto.terminalReason === undefined
        ? (dto.supersededByTaskId !== undefined && before.terminalReason === 'SUPERSEDED'
            ? null
            : before.terminalReason)
        : (dto.terminalReason ?? null);
    const projectedVerifierStatus = projectVerifierCarrierStatus({
      verifiesTaskId,
      currentStatus: before.status,
      currentVerdict: before.verdict,
      nextVerdict: concludedVerdict,
      currentTerminalReason: before.terminalReason,
      nextTerminalReason: terminalReasonAfter,
      currentSupersededByTaskId: before.supersededByTaskId,
      nextSupersededByTaskId: supersededByTaskIdAfter,
      roleAttached: attachesVerifier,
      verdictChanged: dto.verdict !== undefined && (dto.verdict ?? null) !== before.verdict,
      requestedStatus: dto.status,
    });
    if (projectedVerifierStatus === TaskStatus.DONE && dto.status !== undefined) {
      throw new BadRequestException({
        code: 'VERIFIER_STATUS_DERIVED_FROM_VERDICT',
        kind: 'REFUSAL',
        requiredAction: 'REVOKE_THE_VERDICT_OR_OMIT_STATUS',
        message:
          'A verification task with PASS, FAIL or INCONCLUSIVE is DONE because its checking ' +
          'activity has concluded. Revoke the verdict in the same request before choosing another status.',
      });
    }
    if (projectedVerifierStatus != null) data.status = projectedVerifierStatus as TaskStatus;
    // A task that is not DONE has delivered nothing (§10.4): `task_reopen`, and every other write that
    // leaves it anything but DONE, clears its delivered identity in the same statement, and its next
    // DONE freezes one again (§10.5 O-L4).
    if (data.status !== undefined && data.status !== TaskStatus.DONE) {
      Object.assign(data, DELIVERED_IDENTITY_CLEARED);
    }
    // §13.2 V7 is a monotonic counter, and everything it has already caused — a reverted subject,
    // a defect subtask, a downstream block — is recorded against the subject this task named at
    // the time. Re-pointing it afterwards would leave the ledger asserting conclusions about a
    // task this verifier no longer checks, and there is no write that repairs that, because the
    // consequences were correct when they were applied. A new check is one task create.
    const changesVerifierSubject = dto.verifiesTaskId !== undefined
      && (dto.verifiesTaskId ?? null) !== (before.verifiesTaskId ?? null);
    if (changesVerifierSubject
      && (before.verdict != null || BigInt(before.verdictRevision ?? 0) > 0n)) {
      throw new BadRequestException(
        'This verification has already concluded — its subject can no longer be changed. File a ' +
          'new verification task for the other subject instead',
      );
    }
    // Does this write REACH a verdict? That is a narrower thing than "the verdict column was in
    // the request" — writing FAIL onto a row that already says FAIL concluded nothing — and it is
    // what §13.2 V7's revision counts.
    //
    // The counter itself, and the revocation that pairs with it, are migration 0124's triggers:
    // both rules have to hold for every write path including raw SQL, and a rule each writer is
    // trusted to remember is one the next writer forgets. What a trigger cannot do is the reason
    // this flag exists — take the project's acceptance-fact lock (§13.4 AE6-a) before the task
    // row is written, since by the time a trigger runs that row is already held and taking the
    // project lock there would reverse the loop's one lock order.
    const concludesVerdict = dto.verdict != null && dto.verdict !== before.verdict;
    // An OPEN evidence-bound request still needs consuming when a previous raw/secondary writer
    // managed to put the same verdict on its carrier. Treat an explicit non-null verdict as a
    // request-consumption attempt even when the scalar value itself is unchanged.
    const consumesVerificationRequest = dto.verdict != null && verifiesTaskId != null;
    // §13.1 AG6's other end, refused here so the API answers in a sentence rather than letting
    // `task_foreman_manual_policy` answer with a constraint name. `is_foreman` says "this task's
    // SESSION is the work"; a non-MANUAL policy says "the children decide when it is finished". A
    // row asserting both has two completion owners — a worker writing DONE and `planTaskAggregation`
    // writing DONE or dragging it back OPEN — and AG3's reopen makes whichever loses permanent.
    //
    // Read with its own query because `isForeman` is deliberately not in the list projection, and
    // only when this write actually asks for the combination: an update that leaves the policy
    // alone pays nothing.
    if (dto.completionPolicy != null) {
      const row = await this.prisma.task.findFirst({
        where: { id, ownerId },
        select: { isForeman: true },
      });
      // EFFECTIVE values, not "what this PATCH mentions": the conflict is a property of the row
      // this write LEAVES BEHIND, so each field is the one being set if the request names it and
      // the stored one otherwise. `isForeman` is not on the update DTO today, so its effective
      // value is always the stored one — written this way so that adding it to the DTO cannot
      // silently leave a half-checked guard behind. `task_foreman_manual_policy` is the backstop
      // for every writer that does not come through here.
      if (row && foremanPolicyConflict({
        isForeman: row.isForeman,
        completionPolicy: dto.completionPolicy,
      })) {
        throw new BadRequestException(
          'This task is a coordinating (foreman) task, so its own run is what finishes it — it ' +
            'cannot also be completed by aggregating subtasks. Clear the foreman role, or leave ' +
            'completionPolicy as MANUAL',
        );
      }
    }
    // §13.6 SU4, the direction only a status write can break.
    //
    // The supersession block below validates when the REQUEST mentions those fields. A PATCH that
    // mentions only `status` does not reach it, and 0128's trigger returns early whenever
    // `superseded_by_task_id IS NULL` — so on the two retirements that have no pointer (ABANDONED,
    // and SUPERSEDED whose successor was deleted) a plain reopen was accepted by both. Before this
    // release it produced an odd row; after it, every gate here reads that row as retired and never
    // dispatches it, while its status says OPEN. Nothing would move it again and nothing would say
    // why. 0130's `task_retirement_status_check` refuses it at the database; this exists so the
    // caller is told what to pass instead of being handed a constraint name.
    if (dto.status !== undefined
        && dto.supersededByTaskId === undefined && dto.terminalReason === undefined
        && !TASK_SUPERSEDABLE_STATUSES.has(dto.status)
        && taskRetirement(before) != null) {
      throw new BadRequestException(
        `task ${uuidToBase62(id)} is recorded as ${before.terminalReason ?? 'SUPERSEDED'}` +
          (before.supersededByTaskId
            ? ` by ${uuidToBase62(before.supersededByTaskId)}`
            : ' (its successor has since been deleted)') +
          `, so it cannot become ${dto.status} while that stands. Clear the retirement in the ` +
          'SAME request — supersededByTaskId: null with terminalReason: null — if this attempt is ' +
          'genuinely being picked up again',
      );
    }
    // §13.6: record that this attempt was replaced, without touching how it ended.
    //
    // The status this is judged against is the one AFTER the write, because the natural call is one
    // PATCH that cancels the attempt and names its successor — judging SU4 against the old status
    // would refuse the second half of a write whose first half made it legal. Migration 0128's
    // trigger checks every one of these again (and the acyclicity this cannot see); these refusals
    // exist so the caller is told which rule it broke instead of being handed a constraint name.
    if (dto.supersededByTaskId !== undefined || dto.terminalReason !== undefined) {
      const statusAfter = dto.status ?? before.status;
      const projectAfter =
        dto.projectId === undefined ? before.projectId : (dto.projectId ?? null);
      const successorId = supersededByTaskIdAfter;
      // The writer's own tasks only: another account's is not found, rather than refused in words
      // that say it exists and whose it is.
      const successor = successorId
        ? await this.prisma.task.findFirst({
            where: { id: successorId, ownerId },
            select: { id: true, ownerId: true, projectId: true },
          })
        : null;
      if (successorId && !successor) throw new NotFoundException('successor task not found');
      const refusal = supersessionRefusal({
        taskId: id,
        status: statusAfter,
        successor,
        ownerId,
        projectId: projectAfter,
      });
      if (refusal) throw new BadRequestException(refusal);
      // A successor IS the reason, so it never has to be spelled twice — and it may not be
      // contradicted: 'ABANDONED' means nothing replaced this, which is the opposite claim.
      if (successorId && dto.terminalReason != null && dto.terminalReason !== 'SUPERSEDED') {
        throw new BadRequestException(
          `A task with a successor is SUPERSEDED, not ${dto.terminalReason} — pass one or the other`,
        );
      }
      if (dto.terminalReason === 'SUPERSEDED' && !successorId) {
        throw new BadRequestException(
          'SUPERSEDED names the attempt that took over — pass supersededByTaskId, or use ' +
            'ABANDONED for a task nothing replaced',
        );
      }
      if (dto.terminalReason != null && !TASK_SUPERSEDABLE_STATUSES.has(statusAfter)) {
        throw new BadRequestException(
          `A terminal reason belongs to a task that has stopped — this one is ${statusAfter}`,
        );
      }
      // All THREE columns move together, in one statement, because 0128's link CHECK is about the
      // three of them at once and PostgreSQL evaluates a CHECK per statement. Prisma cannot write
      // them together: `supersededBy: { disconnect: true }` is issued as a SECOND statement after
      // the scalar update, so unlinking cleared the reason while the successor id was still set —
      // exactly the state the CHECK exists to refuse — and every unlink failed with a constraint
      // name. Raw SQL here is one statement, and it still goes through 0128's trigger, so the
      // tenant, project, terminal-status and acyclicity rules are unchanged.
      supersession = {
        successorId,
        // The instant it was replaced. Kept where it was on a re-statement of the same link, so
        // re-recording a supersession does not quietly move when it happened.
        at: successorId
          ? (before.supersededByTaskId === successorId && before.supersededAt
              ? before.supersededAt
              : new Date())
          : (terminalReasonAfter ? (before.supersededAt ?? new Date()) : null),
        reason: terminalReasonAfter,
      };
    }
    // assigneeId is a relation FK: connect to (re)assign, disconnect to clear.
    if (dto.assigneeId !== undefined) {
      data.assignee = dto.assigneeId ? { connect: { id: dto.assigneeId } } : { disconnect: true };
    }
    // listId is a relation FK: connect to (re)assign, disconnect to detach.
    if (dto.listId !== undefined) {
      data.list = dto.listId ? { connect: { id: dto.listId } } : { disconnect: true };
      // The hold belongs to the list the task is in, so it moves with it. Detaching releases:
      // a hold whose holder the task no longer belongs to can never be lifted, and a task that
      // can neither run nor be resumed is a wedge rather than a stop.
      data.dispatchHold = dto.listId
        ? (await this.pausedListIds(ownerId, [dto.listId])).has(dto.listId)
        : false;
    }
    // projectId and parentTaskId are relation FKs too, and unlike the list they carry nothing with
    // them: a project holds no dispatch policy, so re-filing a task cannot hold or release it.
    if (dto.projectId !== undefined) {
      data.project = dto.projectId ? { connect: { id: dto.projectId } } : { disconnect: true };
    }
    if (dto.fixesOpenItemId !== undefined) {
      data.fixesOpenItem = dto.fixesOpenItemId
        ? { connect: { id: dto.fixesOpenItemId } }
        : { disconnect: true };
    }
    if (dto.parentTaskId !== undefined) {
      data.parent = dto.parentTaskId ? { connect: { id: dto.parentTaskId } } : { disconnect: true };
    }
    // The verification link is a relation FK like the two above: connect to point this task at a
    // subject, disconnect to make it an ordinary task again.
    if (dto.verifiesTaskId !== undefined) {
      data.verifies = dto.verifiesTaskId
        ? { connect: { id: dto.verifiesTaskId } }
        : { disconnect: true };
    }
    // 0232's pair, and it moves together or not at all. The id is the live relation; the revision
    // is what that criterion said at the moment of THIS declaration, read from the row
    // `resolveCriterionDeclarations` just looked at. Re-stamping rather than preserving is the
    // whole point of the field: a caller re-sending the same key after the criterion was reworded
    // is saying they have read it again, and that is what puts the stale mark out.
    //
    // Taking it back writes both NULL, which is 0232's hand-cleared state. A revision left behind
    // without an id is the OTHER state — what `ON DELETE SET NULL` leaves when the criterion is
    // deleted, and what `orphanedCriterionDeclarations` reads as exactly that — so writing it here
    // would forge a deletion that never happened.
    if (dto.criterionKey !== undefined) {
      data.criterionDefinition = criterionDeclaration
        ? { connect: { id: criterionDeclaration.criterionDefinitionId } }
        : { disconnect: true };
      data.criterionRevision = criterionDeclaration?.criterionRevision ?? null;
    }
    // One owner lock covers both structures a task can be moved within — its dependency edges and
    // its place in a project's subtask tree — because a single request can touch both and because
    // serializing each against itself but not against the other would leave exactly the gap the
    // lock exists to close. An update that touches neither still takes no lock at all: renaming a
    // task must not queue behind another owner's DAG rewrite.
    //
    // A write that only re-files the task into another list joins them, because
    // `TaskListsService` locks a list row and then writes every Task in it: without the ordered
    // pre-lock below, that pause and this move take `task_list` and `task` in opposite orders.
    //
    // `status` and `completionPolicy` historically joined the transaction branch because the
    // task/acceptance AFTER trigger took the project afterwards. Migration 0182 removes that
    // trigger and excludes task state from DONE. The legacy predicate remains conservative here
    // for a mixed-version deployment; it is transaction routing only and feeds no acceptance
    // digest or completion decision.
    const touchesAcceptanceFacts = touchesAcceptanceFact(dto);
    // The dedicated task_reopen door is the exact three-field OPEN write shared by the runner,
    // web and native clients. Remember it transactionally; by the time this task reaches DONE its
    // status is IN_PROGRESS again, so a later reader cannot infer the door from status alone.
    const isTaskReopenDoor =
      dto.status === TaskStatus.OPEN
      && dto.supersededByTaskId === null
      && dto.terminalReason === null
      && ['DONE', 'CANCELLED', 'FAILED'].includes(String(before.status));
    // Restructuring is what rank 10 is for. A status write moves one row and no edge, so it must
    // not queue behind another request's DAG rewrite — the same reasoning that keeps a rename off
    // the lock entirely, applied to the writes that now need rank 40.
    const restructures =
      dependsOnTaskIds !== undefined ||
      touchesHierarchy ||
      consumesVerificationRequest ||
      !!supersession ||
      dto.listId !== undefined ||
      dto.fixesOpenItemId !== undefined ||
      isTaskReopenDoor;
    // The FK re-check only fires on a SECOND write of this task's row. A supersession is that
    // second write (its own statement, beside `task.update`). A dependency replacement no longer
    // is: since 0132 the edge write no longer re-writes the dependent Task (its statement triggers
    // advance `task_dispatch_epoch` instead), so replacing prerequisites alone leaves the row
    // written exactly once.
    const rewritesTaskRow = !!supersession;
    // Every input to §13.1 that this write could have moved: the task's own status, the policy
    // that reads its children, the verdict its subject's parent may be waiting on, and either end
    // of a re-parenting. Seeded with the task itself as well as its links, because the task can be
    // a parent, a child, a verifier and a subject at once and the closure starts from all of them.
    const aggregationSeeds = [
      id,
      before.parentTaskId,
      before.verifiesTaskId,
      dto.parentTaskId,
      verifiesTaskId,
      // §13.6 SU9: both ends of the supersession edge this write may have moved. The closure
      // walks the chain from a seed, so seeding the predecessor as well as the successor is
      // what makes a parent at the START of a chain recompute when a link at its END changes.
      before.supersededByTaskId,
      dto.supersededByTaskId ?? undefined,
    ].filter((taskId): taskId is string => !!taskId);
    // ...and what the plan reads of this task, as this write leaves it. Moving it can settle another task, whose run ends with it
    // just the same, so a session that may not end that run may not do it from here (sessions/session-reach.ts), by that same
    // plan (`tasksSettledBy`). Past every refusal of this write, on whichever branch writes it. Only for a session, and only when
    // this write really moves one of these, so nothing else spends the read: a rename, or the owner's own edit.
    const statusAfter = (data.status as TaskStatus | undefined) ?? before.status;
    const parentTaskIdAfter = dto.parentTaskId === undefined ? before.parentTaskId : (dto.parentTaskId ?? null);
    // As the write leaves them: the two locals above read as a verifier's for any edit of one, and only a declaration writes them.
    const completionPolicyAfter = touchesCompletionDeclaration ? completionPolicy : before.completionPolicy;
    const completionCriterionAfter = touchesCompletionDeclaration ? completionCriterion : before.completionCriterion;
    const movesAggregationFacts = statusAfter !== before.status
      || completionPolicyAfter !== before.completionPolicy
      || completionCriterionAfter !== before.completionCriterion
      || concludedVerdict !== before.verdict
      || verifiesTaskIdAfter !== before.verifiesTaskId
      || parentTaskIdAfter !== before.parentTaskId
      || supersededByTaskIdAfter !== before.supersededByTaskId
      || terminalReasonAfter !== before.terminalReason;
    const assertMaySettleWhatThisMoves = async (db: Prisma.TransactionClient): Promise<void> => {
      if (!actingSessionId || !movesAggregationFacts) return;
      await this.assertMaySettle(db, ownerId, actingSessionId, aggregationSeeds, (facts) => facts.map((fact) => (fact.id !== id ? fact : {
        ...fact,
        status: statusAfter as AggregationTaskStatus,
        completionPolicy: completionPolicyAfter,
        completionCriterion: completionCriterionAfter as TaskCompletionCriterionValue,
        verdict: concludedVerdict,
        verifiesTaskId: verifiesTaskIdAfter,
        parentTaskId: parentTaskIdAfter,
        supersededByTaskId: supersededByTaskIdAfter,
        retirement: taskRetirement({ terminalReason: terminalReasonAfter, supersededByTaskId: supersededByTaskIdAfter }),
      })));
    };
    const updated = await (
      // `scopeFence` joins the two conditions that already force the transaction branch, and for
      // the same kind of reason: a scope re-check that runs outside the transaction it is meant to
      // fence is a check the rotation it exists for can simply commit past. An agent edit inside a
      // project therefore takes the transaction; nothing else changes shape.
      !restructures && !(touchesAcceptanceFacts && before.projectId) && !scopeFence
        ? assertMaySettleWhatThisMoves(this.prisma).then(() => this.prisma.task.update({ where: { id }, data }))
        // Retried whole, on the transaction branch only. The one-statement branch is an
        // autocommit UPDATE with nothing to re-run: it has no transaction of its own, so a
        // conflict there leaves the global 503 boundary to answer it
        // (common/transient-db-conflict.filter). The closure below re-reads the task inside the
        // owner mutex on every attempt — `current`, the acceptance projects, the hierarchy check
        // and the edge set are all derived there — so a re-run judges the row the winner left
        // rather than replaying a decision made against a snapshot the server discarded.
        : withTransactionRetry(this.prisma, async (tx) => {
            if (restructures) await this.lockDependencyGraph(tx, ownerId);
            // Ranks 20 and 30 of the canonical order (common/lock-order.ts), both ahead of the
            // task write below. The list is the FK endpoint a concurrent pause holds FOR UPDATE;
            // the Session is the one `task_creator_session_id_fkey` re-checks — and it IS
            // re-checked here even though nothing about it changes, because this transaction
            // writes the task row and the supersession statement writes it a second time, which
            // re-runs every one of its foreign keys.
            await lockTaskLists(tx, [dto.listId]);
            if (rewritesTaskRow) await this.preLockCreatorSessions(tx, ownerId, [], [id]);
            // Compatibility pre-lock for the task/acceptance triggers retired by 0182. It remains
            // during the rolling-upgrade window and preserves the established rank-40 ordering,
            // but it no longer expresses acceptance semantics: no task column below enters the
            // project acceptance digest or DONE gate.
            const needsCurrent = touchesHierarchy || touchesAcceptanceFacts || !!supersession || isTaskReopenDoor;
            const current = needsCurrent
              ? await tx.task.findFirst({
                where: { id, ownerId },
                select: {
                  projectId: true,
                  parentTaskId: true,
                  verifiesTaskId: true,
                  // Read here rather than from `before`, for the reason every other fact in this
                  // row is: a declaration made between the pre-transaction read and this lock is
                  // one the move would strand, and a check against the older copy cannot see it.
                  criterionDefinitionId: true,
                },
              })
              : null;
            if (needsCurrent && !current) throw new NotFoundException('task not found');
            // A pure project MOVE stays on the compatibility path too, with both possible project
            // rows ordered exactly as they were before the 0182 trigger retirement.
            const movesProject = dto.projectId !== undefined
              && (dto.projectId ?? null) !== current!.projectId;
            // Unit L3's fence takes rank 40 first and takes the acceptance projects with it, so
            // this transaction's project locks are one non-decreasing sequence; the loop below then
            // re-locks rows it already holds.
            const acceptanceProjects = touchesAcceptanceFacts || supersession
              ? [...new Set([
                current!.projectId,
                dto.projectId === undefined ? current!.projectId : (dto.projectId ?? null),
              ].filter((projectId): projectId is string => !!projectId))].sort()
              : [];
            if (scopeWorld && scopeFence) {
              await this.refenceProjectScope(
                tx, ownerId, actingSessionId, scopeWorld, [scopeFence], acceptanceProjects,
              );
            }
            for (const projectId of acceptanceProjects) {
              await tx.$queryRaw`
                SELECT 1 FROM "project" WHERE "id" = ${projectId}::uuid FOR NO KEY UPDATE`;
            }
            // ...and the read that chose them was taken before the first of them was held, so it
            // was a guess. Between it and the lock this task can be re-filed into another project
            // — nothing above serializes a single-row status write against a move — and this
            // transaction would then hold the OLD project while the AFTER trigger reaches for the
            // new one. Deadlocking would be the loud version; committing on the guess is the quiet
            // one. Checked here, after rank 40 and before the first task write, so a refusal costs
            // nothing that has been written.
            if (acceptanceProjects.length > 0) {
              await assertAcceptanceScopeUnmoved(
                tx, ownerId, [id],
                [...acceptanceProjects, ...(dto.projectId ? [dto.projectId] : [])],
              );
            }

            // The marker and the status write share this task lock. A stale preflight may have
            // observed a stopped row that another writer already reopened; in that case this
            // update is still judged by the normal task rules, but it must not claim the dedicated
            // reopen door for a lifecycle it did not open.
            let reopenStatusBefore: string | null = null;
            if (isTaskReopenDoor) {
              const [lockedTask] = await tx.$queryRaw<Array<{ status: string }>>`
                SELECT "status"::text AS "status" FROM "task"
                 WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
                 FOR UPDATE`;
              reopenStatusBefore = lockedTask?.status ?? null;
            }

            // ...and the task row IMMEDIATELY after, before anything else in this transaction
            // touches it. `tx.task.update` below takes the same row with an ordinary blocking lock,
            // so a NOWAIT taken only at `writeSupersession` would be reached AFTER the wait it was
            // meant to prevent — the cycle would already have formed. Every supersession PATCH runs
            // that Prisma UPDATE, including the common `{status: CANCELLED, terminalReason:
            // ABANDONED}`, so this is the first thing after the project.
            // ...and the task row NOWAIT after them, on either path. `tx.task.update` below takes
            // this row with an ordinary blocking lock, so a move that skipped this would hold two
            // projects and then WAIT for a task — the cycle, assembled out of the very locks taken
            // to avoid it.
            if (supersession || movesProject) await this.lockTaskForSupersessionWrite(tx, ownerId, id);
            // A verifier request decides two Task rows: its own verdict carrier and its subject.
            // Lock both at rank 50 in UUID order before reading the rank-60 request, so concurrent
            // verdicts and evidence supersession cannot take the same pair backwards.
            //
            // Attaching the verifier role also takes its Task row before reading evidence. An
            // evidence submission takes that same row first, so the winner is unambiguous: either
            // evidence commits and this conversion is refused, or the role commits and the later
            // submission is consumed by the verifier verdict path. Reinterpreting existing
            // evidence would leave its old HUMAN/check-of-check request actionable beside the new
            // role, which is why the remedy is a fresh verifier rather than a partial conversion.
            if (attachesVerifier && !consumesVerificationRequest) {
              await tx.$queryRaw`
                SELECT "id" FROM "task"
                 WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
                 FOR UPDATE`;
            }
            if (consumesVerificationRequest && verifiesTaskId) {
              // The caller's own rows: a subject named from another account is not waited for or
              // held here — the hierarchy check below refuses it as not found.
              const taskIds = orderedIds([id, verifiesTaskId]);
              await tx.$queryRaw`
                SELECT "id" FROM "task"
                 WHERE "id" = ANY(${taskIds}::uuid[]) AND "owner_id" = ${ownerId}::uuid
                 ORDER BY "id" FOR UPDATE`;
            }
            if (attachesVerifier) {
              const priorEvidence = await tx.taskCompletionEvidence.findFirst({
                where: { taskId: id },
                select: { id: true },
              });
              if (priorEvidence) {
                throw new ConflictException({
                  code: 'VERIFIER_ATTACH_COMPLETION_EVIDENCE_EXISTS',
                  kind: 'REFUSAL',
                  requiredAction: 'FILE_A_NEW_VERIFICATION_TASK',
                  message:
                    'This task already has completion evidence of its own, so it cannot be ' +
                    'reinterpreted as a verifier. File a new verification task instead.',
                });
              }
            }
            // Authority attaches to the durable conclusion: reaching a verdict is the
            // independent operation, and nothing else now carries one.
            if (concludesVerdict && actingSessionId && verifiesTaskId) {
              const actingSession = await tx.session.findFirst({
                where: { id: actingSessionId, ownerId },
                select: { taskId: true, dispatchOrigin: true },
              });
              if (actingSession?.taskId && actingSession.taskId === verifiesTaskId) {
                throw new BadRequestException(
                  'A verification cannot be concluded from the session that ran the task it ' +
                    'verifies — the check has to be an independent run',
                );
              }
            }
            if (touchesHierarchy) {
              await this.assertHierarchyConsistent(tx, ownerId, id, current!, dto);
            }
            // §13.6 SU3, the direction nothing checked: this task may be somebody's SUCCESSOR, and
            // moving it out of their project would leave a supersession pointing across the line
            // SU3 draws — the predecessor's project would count its own failure as history while
            // the replacement had left that project's authority entirely. 0128's guard cannot see
            // this: it fires on the row that HOLDS the pointer, and that row is not the one moving.
            //
            // Read under the owner lock taken at the top of this transaction, which is also what
            // the link path takes — so a concurrent link and a concurrent move serialize there and
            // neither can read the other's rows as absent. `supersedes` is a set, not a single row:
            // several attempts can name one successor, and all of them have to still be legal.
            if (dto.projectId !== undefined && dto.projectId !== current!.projectId) {
              // §12.3 D3's claim guard, as a sentence rather than as a constraint name. A task
              // whose run is live belongs to the project that dispatched it: the action, the
              // authorization and both projects' concurrency counts are all scoped there. All four
              // live statuses, matching the trigger this mirrors — a conversation paused at
              // AWAITING_INPUT is as much a claim as a running one.
              await this.assertNotRunningBeforeRetiring(tx, ownerId, id).catch((error) => {
                if (!(error instanceof ConflictException)) throw error;
                throw new ConflictException(
                  `task ${uuidToBase62(id)} has a live run, so it cannot be moved to another ` +
                    'project — the run, the action that started it and both projects\' capacity ' +
                    'counts all belong to the project it is in. Move it once that run has reached ' +
                    'a terminal status of its own',
                );
              });
            }
            if (dto.projectId !== undefined) {
              const projectAfter = dto.projectId ?? null;
              const stranded = await tx.task.findMany({
                where: {
                  ownerId,
                  supersededByTaskId: id,
                  NOT: { projectId: projectAfter },
                },
                select: { id: true, projectId: true },
                orderBy: { id: 'asc' },
              });
              if (stranded.length > 0) {
                throw new BadRequestException(
                  `task ${uuidToBase62(id)} is the successor of ` +
                    `${stranded.map((row) => uuidToBase62(row.id)).join(', ')}, and a successor ` +
                    'must stay in the same project as the attempt it replaced — a replacement in ' +
                    'another project is work towards a different goal, which no acceptance read ' +
                    "could count. Unlink or re-point those attempts first (task_update " +
                    '--clear-superseded), then move this one',
                );
              }
            }
            if (dependsOnTaskIds?.length) {
              const edges = await tx.taskDependency.findMany({
                where: { task: { ownerId } },
                select: { taskId: true, dependsOnTaskId: true },
              });
              if (wouldReplacementCreateCycle(edges, id, dependsOnTaskIds)) {
                throw new BadRequestException(codedRefusal(400, 'DEPENDENCY_CYCLE', 'These dependencies would create a cycle', {
                  taskId: id,
                }));
              }
            }
            // A verdict settles its verifier, and a task reaching DONE ends the run working it, so a session
            // that may not end that run may not write this (sessions/session-reach.ts). Asked here, past every
            // refusal of this write and before anything of it. Whatever projects DONE is on this branch: a
            // verdict is `consumesVerificationRequest`, a retirement cleared is `supersession` and a role
            // attached is `touchesHierarchy`. A person's own edit names no session.
            if (actingSessionId && projectedVerifierStatus === TaskStatus.DONE && before.status !== TaskStatus.DONE) {
              await assertMayEndWorkingRuns(tx, ownerId, actingSessionId, id, 'writeVerdict');
            }
            await assertMaySettleWhatThisMoves(tx);
            // WHICH SIDE of the status write this goes on is not a style choice: one PATCH
            // routinely does both, and 0128's trigger judges every statement on its own.
            //
            //   linking   → cancel first, then link. Linking a task that is still OPEN is refused,
            //               so the status has to have moved already.
            //   unlinking → unlink first, then reopen. Reopening a task that still names a
            //               successor is refused, so the link has to be gone already.
            //
            // Either order taken for both cases leaves one legal request failing on an
            // intermediate state that no committed row would ever have held.
            const writeSupersession = async () => {
              if (!supersession) return;
              // §13.6 SU8, the same fence `linkSupersededBy` takes and for the same reason: this is
              // the OTHER public door onto the link, and a rule enforced at one door is a rule with
              // a way round it.
              //
              // Scoped to the FIRST RETIREMENT TRANSITION, exactly as 0130's trigger is: a task
              // that was already retired is not being taken away from anybody by a re-point, a
              // restatement, or a successor the FK cleared — and since a person is deliberately
              // allowed to open a USER session on a retired attempt to read or salvage it, checking
              // those would let that session block the correction. Un-retiring is never checked
              // either; refusing it because a session is running would make a mistake permanent.
              //
              // The row lock is ALREADY held — taken NOWAIT right after the project prelock, before
              // the Prisma UPDATE above could wait on it. Re-taking it here would be a second
              // acquisition of a lock this transaction owns: harmless, and a place for the two
              // spellings to drift apart. The live-session CHECK below is the part scoped to a
              // first retirement.
              const retiredBefore = taskRetirement(before) != null;
              if (!retiredBefore && supersession.reason != null) {
                await this.assertNotRunningBeforeRetiring(tx, ownerId, id);
              }
              await tx.$executeRaw`
                UPDATE "task"
                   SET "superseded_by_task_id" = ${supersession.successorId}::uuid,
                       "superseded_at"         = ${supersession.at},
                       "terminal_reason"       = ${supersession.reason}
                 WHERE "id" = ${id}::uuid`;
            };
            // WHICH SIDE of the status write this goes on is decided by the retirement this PATCH
            // is LEAVING BEHIND, not by whether a successor is named. Keying it on the successor
            // was wrong for the shape that has a reason and no pointer: one legal PATCH saying
            // `{status: CANCELLED, terminalReason: ABANDONED}` has a null successor, so it took the
            // unlink order and wrote ABANDONED onto a row that was still OPEN — which 0130's
            // `task_retirement_status_check` refuses, per statement, before the status write that
            // would have made it legal arrives.
            //
            //   retiring   → status first, then the three columns. A retirement on a non-terminal
            //                row is refused, so the status has to have moved already.
            //   un-retiring→ the three columns first, then the status. Reopening a row that still
            //                claims to be retired is refused, so the claim has to be gone already.
            const retiresAfter = supersession != null
              && (supersession.reason != null || supersession.successorId != null);
            if (supersession && !retiresAfter) await writeSupersession();
            // Delete before re-inserting so a retained prerequisite cannot collide with the
            // (taskId, dependsOnTaskId) unique key. The transaction keeps the scalar update and
            // full dependency replacement atomic; [] intentionally stops after the delete.
            // Every verifier has the same carrier lifecycle. `data.status` above derives DONE from
            // any verdict before this transaction decides an optional evidence-bound request.
            let task = await tx.task.update({ where: { id }, data });
            if (retiresAfter) {
              await writeSupersession();
              task = await tx.task.findUniqueOrThrow({ where: { id } });
            }
            if (
              isTaskReopenDoor
              && reopenStatusBefore != null
              && ['DONE', 'CANCELLED', 'FAILED'].includes(reopenStatusBefore)
              && task.status === TaskStatus.OPEN
            ) {
              await tx.taskReopenIntent.upsert({
                where: { taskId: id },
                create: { taskId: id },
                update: { createdAt: new Date() },
              });
            }
            // J-T8: a task put back to work, or one written CANCELLED / FAILED, stops its landing.
            // The landing rows are children of this transaction's rank-50 task lock (rank 60), so
            // the task and the stop are one fact: either both commit or neither does. A QUEUED
            // landing ends CANCELLED on the spot and a RUNNING one is asked to stop — or ended,
            // when it is already silent past its limit — by the one rule every stop door shares
            // (`stopInFlightJob`). An ordinary status edit (DONE → IN_PROGRESS) is work continuing
            // and stops nothing: the claim guard already waits for the work that is running.
            const stopsTheLanding =
              ((task.status === TaskStatus.CANCELLED || task.status === TaskStatus.FAILED)
                && before.status !== task.status)
              || (isTaskReopenDoor
                && reopenStatusBefore != null
                && ['DONE', 'CANCELLED', 'FAILED'].includes(reopenStatusBefore)
                && task.status === TaskStatus.OPEN);
            if (stopsTheLanding) {
              const landings = await tx.projectIntegrationJob.findMany({
                where: {
                  ownerId,
                  taskId: id,
                  kind: 'LAND_TASK',
                  state: { in: [...IN_FLIGHT_JOB_STATES] },
                },
                select: { id: true, projectId: true },
              });
              const stoppedAt = new Date();
              for (const landing of landings) {
                await stopInFlightJob(tx, {
                  projectId: landing.projectId,
                  jobId: landing.id,
                  now: stoppedAt,
                  cause: 'TASK_REOPEN',
                  actor: { type: 'PLATFORM' },
                  reason: 'the task was reopened, cancelled or failed',
                });
              }
            }
            // Revision 42 (§12.5 W7, W-T5): a DONE task reopened, cancelled, failed, replaced or moved out of its
            // project takes the failed landing its own work session holds back from it — TASK_MOVED_ON, in this
            // transaction (the items are rank 60, under this task's rank-50 lock), delivered to nobody: §4.2's facts
            // answer the item from here.
            if (before.status === TaskStatus.DONE && before.projectId
              && (task.status !== TaskStatus.DONE || task.supersededByTaskId !== null
                || task.projectId !== before.projectId)) {
              await handBackLandingFixesOfTask(tx, {
                taskId: id, projectId: before.projectId, reason: 'TASK_MOVED_ON',
              });
            }
            if (dto.fixesOpenItemId) {
              await this.assertFixesOpenItem(
                tx, ownerId, task.projectId, dto.fixesOpenItemId, actingSessionId, true,
              );
            }
            // A run's conservative self-report is a failure like any other, and the project hears
            // about it through the same item as every other door (contract §4.3 E). The attempt it is
            // about is the session that wrote it, when that session is a run of this task.
            if (dto.status === TaskStatus.FAILED && before.status !== TaskStatus.FAILED) {
              const attempt = actingSessionId
                ? await tx.session.findFirst({
                    where: { id: actingSessionId, taskId: id },
                    select: { id: true },
                  })
                : null;
              await recordTaskFailure(tx, {
                taskId: id,
                sessionId: attempt?.id ?? null,
                how: 'REPORTED_FAILED',
              });
            }
            if (dependsOnTaskIds !== undefined) {
              await tx.taskDependency.deleteMany({ where: { taskId: id } });
              if (dependsOnTaskIds.length) {
                await tx.taskDependency.createMany({
                  data: dependsOnTaskIds.map((dependsOnTaskId) => ({
                    taskId: id,
                    dependsOnTaskId,
                    ...(dto.waitForUpstream !== undefined ? { waitForUpstream: dto.waitForUpstream } : {}),
                  })),
                });
              }
            }
            return task;
          }, this.transientWriteRetry('tasks.update'))
    // Both branches share one translation: a project deleted between this request's check and its
    // write is the caller's race to hear about, not a server fault (see translateProjectFk). Only
    // an update that named a project can be relabelled, so every other FK failure is untouched.
    ).catch(async (e) => {
      // One of 0130's typed fences — a project being reconciled, a task being written, work that
      // has been replaced. Each has a name, a cause and a remedy, and each would otherwise reach
      // the caller as a 500. Anything this does not recognise is rethrown untouched.
      const fenced = taskFenceConflictMessage(e);
      if (fenced) throw new ConflictException(fenced);
      throw await this.translateProjectFk(e, ownerId, [dto.projectId]);
    });
    // The candidates' half of J-T8 above, plus the move: `stopsTheLanding`'s writes, any other write that puts a
    // settled task back to OPEN, and one that takes the task out of its project.
    if ((updated.status !== before.status
        && (updated.status === TaskStatus.CANCELLED || updated.status === TaskStatus.FAILED || updated.status === TaskStatus.OPEN))
      || updated.projectId !== before.projectId) {
      await this.cancelLandingCandidatesOf(ownerId, [id], 'a task it carries was reopened, cancelled, failed or moved');
    }
    if (dto.status === TaskStatus.CANCELLED && updated.status === TaskStatus.CANCELLED) {
      await this.reclaimFailedRuns({ ownerId, taskIds: [id], settledStatus: TaskStatus.CANCELLED });
    }
    // The other direction: something whose criterion derived DONE has been put back. That is the
    // verifier's rejection path (it has no verdict API — it just moves the task, deliberately),
    // but a human does it the same way and `update` carries no actor, so the note states the
    // observation and lets the reader infer the cause from the verification count rather than
    // asserting one. Either way it is a campaign's most consequential silent change: this
    // deployment reverted six tasks in one afternoon and nothing anywhere said so.
    const movesAggregationInput =
      dto.status !== undefined ||
      dto.completionPolicy !== undefined ||
      dto.verdict !== undefined ||
      dto.parentTaskId !== undefined ||
      dto.verifiesTaskId !== undefined ||
      // §13.6 SU6 made these two inputs to §13.1: a retired child settles like a cancelled one and
      // a retired verifier stops being an outstanding check. So linking or unlinking a supersession
      // changes what its parent's status is allowed to claim, exactly as writing `status` does —
      // and a PATCH that ONLY links (the common shape: the successor already exists, somebody is
      // recording the relation afterwards) would otherwise leave the parent asserting the old
      // answer until some unrelated write happened to recompute it.
      dto.supersededByTaskId !== undefined ||
      dto.terminalReason !== undefined;
    if (movesAggregationInput) {
      await this.recomputeAggregates(ownerId, aggregationSeeds)
        .catch((e) => this.logger.warn(`aggregation after update of ${id} failed: ${e?.message ?? e}`));

    }
    // A PASS on an evidence-bound verifier may have derived the SUBJECT's DONE inside the
    // transaction above. Release that subject's dependents now; keying this on the verifier id
    // would leave ready auto-run work asleep until a later sweep happened to rediscover it.
    if (dto.verdict === 'PASS' && verifiesTaskId) {
      await this.dispatchDependentsAfterCompletion(ownerId, verifiesTaskId).catch((e) =>
        this.logger.warn(
          `triggerDependents failed for verified task ${verifiesTaskId}: ${e?.message ?? e}`,
        ),
      );
    }
    if (before.status === 'DONE' && dto.status !== undefined && before.listId) {
      const checks = await this.prisma.task.count({ where: { verifiesTaskId: id } });
      // The id is encoded where it becomes prose. This detail is stored and replayed to agents,
      // and `PublicIdInterceptor` rewrites response *fields* only, so an id spelled here as the
      // raw uuid is one no reader can hand back to `task_get` / `task_update` — the id is the
      // only part of the note that says *which* completion was reverted. The count above and the
      // list this is filed under stay uuids: those are lookups, not text.
      await this.recordListEvent(
        before.listId,
        'completion_reverted',
        `Task “${before.title}” (${uuidToBase62(id)}) was reverted from DONE to ${dto.status}` +
          (checks > 0 ? `; ${checks} verification(s) were on record before` : '; no verification was on record before'),
      );
    }
    // Last, after auto-dispatch and aggregate recomputation, so the fetched overlays reflect the
    // final session/dependency state. Re-parenting changes the old/new parents' aggregate-only
    // runnable gate even when neither parent's stored status moves. Status, verdict, project and
    // supersession facts can also change every dependent in the task's verification family or
    // reverse supersession chain, which the bounded expansion names (or resyncs on overflow).
    const changesDependencyFacts =
      dto.status !== undefined
      || dto.verdict !== undefined
      || dto.verifiesTaskId !== undefined
      || dto.projectId !== undefined
      || dto.supersededByTaskId !== undefined
      || dto.terminalReason !== undefined;
    await this.publishAffectedTaskRows(
      ownerId,
      [id, before.parentTaskId, dto.parentTaskId],
      changesDependencyFacts
        ? [id, before.verifiesTaskId, verifiesTaskId]
        : [],
    );
    // Both sides of a re-filing: this write can leave EITHER project with nothing outstanding —
    // the one the task left, and the one it arrived in with its status already terminal.
    await this.deliverSettledProjects([before.projectId, updated.projectId, dto.projectId]);
    // And the criterion half, over the same two projects: this door is where an aggregate parent
    // reaches DONE from a child's write, and that parent can be the last work serving a criterion.
    await this.deliverReadyCriteria([before.projectId, updated.projectId, dto.projectId]);
    await this.deliverUnlandedCriteria([before.projectId, updated.projectId, dto.projectId]);
    // And the exception half of the same committed write: this door is where a run files its own
    // conservative FAILED, and where a task whose attempt already ended is edited again.
    await this.deliverTaskExceptions([id]);
    // The same committed write, read as the project's exceptions: a task that moved on — done,
    // cancelled, replaced, being attempted again — answers whatever was open about it, and a FAILED
    // this door just filed is handed to whoever is responsible for it (contract §4.2, §4.4).
    await this.openItems?.resolveByFact([id]);
    await this.openItems?.deliverForTasks([id]);
    if (
      updated.status === TaskStatus.FAILED
      && before.status !== TaskStatus.FAILED
      && actingSessionId
      && updated.projectId === null
      && before.creatorSessionId
      && before.creatorSessionId !== actingSessionId
    ) {
      await deliverTaskMarkedFailedToCreator(
        this.prisma, this.sessions, id, actingSessionId, updated.updatedAt,
      ).catch((error) => this.logger.warn(
        `task failure of ${id} not handed to its creating session: ${(error as Error)?.message ?? error}`,
      ));
    }
    // §2.9 LS3 rule 2: a task written CANCELLED settles its open segment. FAILED, a reopen and
    // every retry are deliberately not settlement facts (they keep the segment open for the next
    // generation). Own transaction, after the write committed.
    if (updated.status === TaskStatus.CANCELLED && before.status !== TaskStatus.CANCELLED) {
      await settleTaskSegmentAfterCancel(this.prisma, { ownerId, taskId: id })
        .catch((error) => this.logger.warn(`landing settlement after task cancel failed: ${(error as Error)?.message ?? error}`));
    }
    const changedFields = Object.keys(dto).sort();
    const updateIdentity = createHash('sha256')
      .update(JSON.stringify(changedFields.map((field) => [
        field,
        (dto as unknown as Record<string, unknown>)[field],
      ])))
      .digest('hex');
    return updated;
  }

  /**
   * WHICH MOMENT this task is at right now — `task_dispatch_epoch.epoch` (0137).
   *
   * The one-row read the doors that have no candidate scan need: the foreman creates a task in
   * order to run it once, immediately, so there is no sweep query to ride on. It calls it on a row
   * it has just created, which is at the epoch its seed trigger gave it; the read is what makes
   * that a fact this code took from the database rather than a constant it assumed, so a task ever
   * filed for a first run at a later moment names a different request.
   *
   * The three sweeps do NOT call this — they join the epoch into the statement that selects their
   * candidates, so the epoch they carry is the one every clause of their predicate was evaluated
   * against. A second read would be a second snapshot, and the fence would then be comparing two
   * different instants rather than proving one.
   */
  private async dispatchEpochOf(taskId: string): Promise<bigint> {
    const [row] = await this.prisma.$queryRaw<Array<{ epoch: bigint }>>`
      SELECT "epoch" FROM "task_dispatch_epoch" WHERE "task_id" = ${taskId}::uuid`;
    return row?.epoch ?? 0n;
  }

  /**
   * A prerequisite (`doneTaskId`) just reached DONE: find every task that depends on it
   * and auto-run the ones this completion unblocked. A dependent fires only when it is
   * now fully READY (all its prerequisites DONE), still actionable (OPEN), opted into
   * auto-run, and has an assignee bound to a runner. Each run is best-effort and isolated
   * so one failure doesn't stop the others. Downstream chains flow naturally: the workspace
   * marking that dependent DONE re-enters update() and triggers the next layer.
   *
   * It is also where "this task is DONE" is ANSWERED, for the doors that settle a task without
   * going through `update()`: the evidence judgment and the owner's own Confirm done each write the
   * DONE row inside a transaction of their own, and each comes back through here to release what
   * the completion unblocked. The answer to the task's open exception items (§4.2) belongs on that
   * same edge rather than at each of those doors, because it is derived from the committed row and
   * not from what the door believes it just wrote. `update()` is the one door that settles its own
   * task knowing it did, and it answers there, where it writes.
   */
  async dispatchDependentsAfterCompletion(ownerId: string, doneTaskId: string): Promise<void> {
    // §12.15 P-M1: a DONE over an open work session decides its landing, and releases its
    // dependents, at that session's finish — which the DONE requests here, rather than leaving it
    // to the reaper's next sweep. Every DONE door comes through this edge after its commit. The
    // finish arrives through the runner's finalize (`dispatchDependentsOfSettledWork`).
    await this.reclaimFailedRuns({ ownerId, taskIds: [doneTaskId], settledStatus: TaskStatus.DONE });
    await this.requestEndOfIdleWork(ownerId, doneTaskId);
    let undecided: string[] = [];
    try {
      undecided = await this.dispatchDependentsOf(ownerId, doneTaskId);
    } finally {
      // The completion edge every criterion shares. `update` reaches it for a verified subject and
      // the runner door reaches it for a task whose declared acceptance command just derived DONE
      // — which is where most tasks actually settle — so the fact is delivered from here rather
      // than from each door's own idea of what it committed. In `finally` because a dispatch that
      // failed still leaves the completed row behind, and that row is the fact.
      //
      // The answer to the task's open exception items, read off that same committed row rather than
      // taken on this call's word: `resolveByFact` closes only what the task says is over (done,
      // cancelled, replaced, being attempted again), so arriving here for a task that is not
      // finished answers nothing, and arriving twice answers nothing the second time. Being derived
      // is what makes it safe to hold here instead of at each door — and it is said first, ahead of
      // the delivery below, because it cannot fail: the delivery can, and a throw from it must not
      // take the answer to a failure this completion has already resolved with it.
      await this.openItems?.resolveByFact([doneTaskId]);
      //
      // It runs BEFORE the release below, which it did not used to. Delivering the fact is how
      // this edge finds out whether the delivery it just settled is one a person has to look at,
      // and finding that out afterwards would mean the next task had already started.
      const stopped = await this.deliverProjectFactsOfTask(doneTaskId);
      // What the dependency dispatch released and left for a decision: a dependent that does not
      // start by itself. After the facts above rather than beside the dispatch, so a coordinator
      // those facts reach is told about them first, exactly as it was before this fact existed; and
      // not behind `stopped`, for the reason the dependency dispatch is not — this starts nothing.
      await this.deliverReadyDependents(undecided);
      // The half of "start what this completion released" that the dependency dispatch above
      // cannot reach: a Project whose tasks depend on nothing releases nothing by finishing one of
      // them, so `dispatchDependentsOf` finds no edge, and until this pass existed a batch of
      // mutually independent tasks stopped dead after the first. Best-effort inside itself, for
      // the same reason the delivery is: the completed row is a fact whatever any dispatch does
      // with it.
      //
      // Unless the delivery stopped. `blocker-disposition.ts` §0 names the four deliveries a
      // coordinator may not settle, and "stop" means both halves of what it would otherwise do:
      // not merging it, and not releasing the next task on the strength of it. Releasing one
      // anyway would answer a question this edge has just established nobody may answer yet.
      // Narrow on purpose: only the pass this project added is gated, and only by the blocker
      // THIS completion raised. The dependency dispatch above is untouched, and a project carrying
      // an unrelated blocker from some earlier episode goes on releasing its work.
      if (!stopped) await this.dispatchIndependentSiblingsOf(ownerId, doneTaskId);
    }
  }

  /**
   * Ask for the end of a DONE task's idle work sessions now (`endIdleWorkOfDoneTask`): what the DONE
   * edge above does, and what a work session's park does when its task became DONE during the turn.
   * Best effort; anything it leaves, the reaper ends.
   */
  async requestEndOfIdleWork(ownerId: string, taskId: string): Promise<void> {
    await endIdleWorkOfDoneTask(this.prisma, this.realtime, this.logger, { ownerId, taskId }).catch((error) =>
      this.logger.warn(`the end of task ${taskId}'s idle work was not requested: ${
        error instanceof Error ? error.message : error}`));
  }

  // Start and settlement have committed. Take the session locks in a separate transaction so
  // neither edge acquires rank 30 under task locks. A filing failure cannot undo the resolution.
  private async reclaimFailedRuns(input: Parameters<typeof reclaimFailedTaskSessions>[1]): Promise<void> {
    try {
      const filed = await withTransactionRetry(this.prisma,
        (tx) => reclaimFailedTaskSessions(tx, input),
        this.transientWriteRetry('tasks.reclaimFailedRuns'));
      for (const sessionId of filed) this.realtime.publishSessionUpdated(sessionId);
    } catch (error) {
      this.logger.warn(`could not file failed runs for ${input.taskIds.join(', ')}: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * §12.15 P-M1: the finish that froze a DONE task's identity decided the route its DONE had left to
   * it, and a task that delivered nothing of its own releases its dependents on that finish (J10's
   * second edge, moved from the DONE to where the fact became known).
   */
  async dispatchDependentsOfSettledWork(ownerId: string, doneTaskId: string): Promise<void> {
    // The whole DONE edge, again: its facts were read while the landing was still undecided — the
    // settled project held as work still landing (`landingDeferred`) — and are re-derived now that it
    // is decided. Each step reads committed rows, so the parts the DONE already delivered answer
    // nothing the second time. The promotion candidate that landing held back first (M-F1), so the
    // settled facts read the check it may queue as work in flight.
    // A failure is logged: the finish is committed, and the next landing asks the same.
    if (this.completionInputs) {
      try {
        const task = await this.prisma.task.findFirst({
          where: { id: doneTaskId, ownerId }, select: { projectId: true },
        });
        await this.completionInputs.considerPromotionAfterSettledWork([task?.projectId]);
      } catch (e) {
        this.logger.error(`promotion candidate not considered after task ${doneTaskId}'s work settled: ${
          e instanceof Error ? e.message : e}`);
      }
    }
    await this.dispatchDependentsAfterCompletion(ownerId, doneTaskId);
  }

  /**
   * The dependency dispatch itself, separated so the completion edge above always delivers.
   *
   * Public because a completion is no longer the only fact that releases work: a committed merge
   * receipt is the other one (contract §2.5 J10), and `MergeReceiptService` calls this directly.
   * Both edges ask the same predicate about the same rows, so the one that arrives second finds
   * nothing left to start rather than starting anything twice.
   *
   * Returns the dependents it found READY and OPEN and did not start because they do not start by
   * themselves (`autoRunWhenReady = false`): a release that is a decision for the coordinator
   * rather than a dispatch. Each caller hands them to `DEPENDENT_READY`'s door once its own facts
   * are delivered; nothing here is told to anybody.
   *
   * What to start is `dependentRelease`'s answer; this only acts on it.
   */
  async dispatchDependentsOf(ownerId: string, doneTaskId: string): Promise<string[]> {
    const release = await this.dependentRelease(ownerId, doneTaskId);
    for (const dep of release.start) {
      try {
        // Carrying WHICH MOMENT this scan read, so `execute` can prove it is still acting on it:
        // between here and its own re-read the user may have scheduled this task for later, or the
        // prerequisite may have reopened, and either replaces the reason this loop had for starting
        // it. Both advance the epoch, so both are one comparison rather than a value check per fact.
        await this.dispatchReadyTask(ownerId, dep.id, dep.epoch, dep.budgetRunnerId);
      } catch (e) {
        this.logger.warn(
          `auto-run of dependent task ${dep.id} failed: ${e instanceof Error ? e.message : e}`,
        );
      }
    }
    return release.undecided;
  }

  /**
   * What `doneTaskId` finishing releases among the tasks that depend on it — the completion edge's
   * whole predicate, read and not acted on. `dispatchDependentsOf` starts what it gives a slot, and
   * the owner's confirmation card reads the same answer as what confirming would start
   * (`owner-confirmation-if-confirmed.ts`), so the card cannot promise what the edge would not do.
   *
   * A dependent is released when it is READY with this completion and still OPEN. Then it is
   * `undecided` when it does not start by itself; passed over when its project does not move by
   * itself, it is scheduled for later or nothing runs it; `waitingForSlot` when its list ranks other
   * ready work above it or its project, runner or list has no room; and in `start` otherwise, in the
   * order the pass offered the slots. Every one of them but `start` is left OPEN and READY.
   *
   * `assumeCompleted` asks before the completion is written: `doneTaskId` reads as DONE to its
   * dependents and as no longer holding its project's slot, which is what its DONE will make true.
   * Its own landing (§2.5 J9) is read as nothing to wait for — whether it will hold the release is
   * the caller's to say.
   */
  async dependentRelease(
    ownerId: string,
    doneTaskId: string,
    { assumeCompleted = false }: { assumeCompleted?: boolean } = {},
  ): Promise<DependentRelease> {
    // The stored edge may still name W while the completion event comes from its tail S. Resolve
    // that relation in PostgreSQL, using the same fail-closed rules as the candidate scans and
    // commit trigger. This is the instant path; without the reverse-tail match only the periodic
    // sweep would eventually notice S, and the two automatic starters would disagree meanwhile.
    //
    // Asked TAIL-FIRST, not edge-by-edge. `task_dependency_tail_id(d.depends_on_task_id) = $1` is
    // a function of every row of `task_dependency`, so PostgreSQL has to evaluate it on all of them
    // — 110k rows and 40 seconds on the 2026-09-16 corpus, holding a pool connection for the whole
    // walk on EVERY completion. The same relation read backwards is tiny: the completions that
    // resolve to X are X itself (when it is a terminal) and the predecessors that point at it
    // through FAILED/CANCELLED+SUPERSEDED attempts, and supersession chains are a handful of rows.
    // Those names are then an indexed lookup (`task_dependency_depends_on_task_id_idx`) instead of
    // a scan. The two spellings were compared over the whole live corpus before this replaced it:
    // identical on all 110,850 (dependent, tail) pairs.
    const edges = await this.prisma.$queryRaw<Array<{ taskId: string }>>(Prisma.sql`
      WITH RECURSIVE chain AS (
        SELECT t."id", 0 AS depth
          FROM "task" t
         WHERE t."id" = ${doneTaskId}::uuid
           AND t."owner_id" = ${ownerId}::uuid
           -- A terminal is a row nothing superseded and that is not itself a superseded husk: the
           -- statuses of the chain's interior are checked below, exactly as the function checks them.
           AND t."superseded_by_task_id" IS NULL
           AND t."terminal_reason" IS DISTINCT FROM 'SUPERSEDED'
        UNION ALL
        SELECT p."id", c.depth + 1
          FROM "task" p
          JOIN chain c ON p."superseded_by_task_id" = c."id"
         WHERE p."owner_id" = ${ownerId}::uuid
           AND p."status" IN ('FAILED'::task_status, 'CANCELLED'::task_status)
           AND p."terminal_reason" = 'SUPERSEDED'
           -- TASK_SUPERSESSION_MAX_HOPS, the same cap the function walks under (0128's trigger
           -- refuses to create the cycle this could otherwise spin on).
           AND c.depth < 256
      )
      SELECT DISTINCT d."task_id" AS "taskId"
        FROM "task_dependency" d
        JOIN "task" dependent ON dependent."id" = d."task_id"
       WHERE dependent."owner_id" = ${ownerId}::uuid
         AND d."depends_on_task_id" IN (SELECT "id" FROM chain)
    `);
    const dependentIds = [...new Set(edges.map((e) => e.taskId))];
    if (!dependentIds.length) return { start: [], waitingForSlot: [], undecided: [] };
    const states = await this.dependencyStatesFor(
      ownerId,
      dependentIds,
      assumeCompleted ? doneTaskId : undefined,
    );
    const dependents = await this.prisma.task.findMany({
      where: { id: { in: dependentIds }, ownerId },
      select: {
        id: true,
        status: true,
        autoRunWhenReady: true,
        runAt: true,
        // Its startWhen (task-start-when.ts): one that has not fired is the same veto as a run_at to come.
        startWhenCondition: { select: { firedAt: true, state: true } },
        // The list this candidate belongs to, because that is the batch whose budget the dispatch
        // below spends — read in the same statement as the rest of what decides the candidate.
        listId: true,
        // Its place in that list's queue: what decides whether it may take the slot now or has to
        // leave it to work the list ranks higher (readyPriorityAbove).
        priority: true,
        // Whether the project it is filed under moves by itself (project-pause-dispatch.ts), read
        // with the rest of what decides the candidate.
        projectId: true,
        project: { select: { startedAt: true, pausedAt: true } },
        assignee: { select: { id: true, ...taskBindingSelect() } },
        // The moment this unlock IS (0137), read here because it is what NAMES this dispatch: two
        // passes — a second apiserver, or this one after a restart — over the same moment are one
        // request, and the Session they race for carries the id both of them derive. Read in the
        // same statement as `status` and `runAt`, so the epoch is the one those values are at: the
        // prerequisite's own DONE advanced it in the transaction that committed that status, and
        // whatever moves either of them next advances it again. It is always present (the row is
        // created with the task).
        dispatchEpoch: { select: { epoch: true } },
      },
    });
    // The sweep's own budget, read once for the pass exactly as the sweep reads it.
    //
    // This edge exists to be the sweep's LATENCY — "a process crash here loses latency, not work,
    // because the periodic READY sweep observes the same dependency watermark" is what the runner's
    // own door says about it — and a second door into the same dispatch cannot carry a second set
    // of rules. The rule it was skipping is about the WORK, not about which door is asking: the
    // task table is already the durable queue, so materialising a run while its list has no free
    // slot buys nothing and costs that list its own sweep, because the copy is counted: `free`
    // goes negative and nothing materialises there again until the queue drains below the ceiling.
    // 2026-09-21, the WARC list: six runs arrived this way onto a cap-of-one list, took `free` to
    // -6, stopped the list's auto-run for good, and then sat queued for ten hours — which from
    // outside read as a runner that would not pick work up. Refused here, the task stays OPEN and
    // READY, and the sweep this edge anticipates materialises it the moment a slot frees.
    const budget = await this.materialisationBudget();
    const now = new Date();
    const start: DependentRelease['start'] = [];
    const waitingForSlot: string[] = [];
    const undecided: string[] = [];
    // One completion can release several tasks of one list; the list's slots go to them by priority
    // as the sweep would deal them, and in the order they were read while nothing is raised.
    const released = orderWithinLists(dependents);
    // What each of their lists holds ready that could outrank them — read at most once for the
    // pass, and only once one of them is about to take a slot (readyPriorityAbove).
    let ranked: Map<string, number> | undefined;
    // And how many each of their projects may still start — read at most once for the pass, the
    // first time one of them is about to take a slot (projectBudget). "At most N tasks at a time"
    // is the project's for every automatic door: a prerequisite finishing used to release all of its
    // dependents at once, past it (2026-09-29, four tasks of a project whose limit was three).
    let projectRoom: Map<string, number> | undefined;
    const machines = await this.sweepMachineStarts(released.filter(dep =>
      dep.autoRunWhenReady && dep.status === 'OPEN' && states.get(dep.id) === 'READY'));
    for (const dep of released) {
      if ((states.get(dep.id) ?? 'NONE') !== 'READY') continue;
      if (dep.status !== 'OPEN') continue; // already running/done/cancelled — leave it
      if (!dep.autoRunWhenReady) {
        // Gate kept, manual trigger only — and the manual trigger is somebody's decision, so the
        // caller is told which ones this release is waiting on (`DEPENDENT_READY`).
        undecided.push(dep.id);
        continue;
      }
      // Its project does not move by itself — not started, or paused: a prerequisite finishing is
      // no reason to start anything in it. Left OPEN and READY, like every refusal here, and the
      // sweep starts it once the project is started or resumed (AUTO_RUN_READY_SQL asks the same).
      // After the opt-in above rather than before it: a dependent that waits on a decision is still
      // handed to whoever makes it, which is a message and not a start.
      if (dep.projectId && !projectMoves(dep.project)) continue;
      // Scheduled for later: being ready is not permission to start early. The schedule is kept,
      // not consumed — dispatchDueScheduledTasks picks the task up once it comes due, and by then
      // this same READY state is one of the things it re-checks. Two independent triggers, and
      // the later of the two is the one that fires.
      if (dep.runAt && dep.runAt > now) continue;
      // Waiting for its condition: the same, and the scheduled sweep starts it once the condition fires.
      if (!startWhenPermits(dep.startWhenCondition)) continue;
      const machine = machines.get(dep.id);
      const runnerId = machine?.runnerId ?? taskBindingRunner(dep.assignee);
      if (!runnerId) continue; // nothing to run it on — stays ready for later
      // Its list holds ready work that outranks it: the slot this edge would fill is that work's,
      // and the sweep is what deals the list's slots by priority. Left OPEN and READY, like a
      // refusal by the budget below — this edge is the sweep's latency, never its order. Below the
      // default everything nobody raised outranks it, so a lowered task is left to the sweep
      // without asking.
      if (dep.listId != null) {
        if (dep.priority < 0) {
          waitingForSlot.push(dep.id);
          continue;
        }
        ranked ??= await this.readyPriorityAbove(released);
        if ((ranked.get(dep.listId) ?? 0) > dep.priority) {
          waitingForSlot.push(dep.id);
          continue;
        }
      }
      // Its project is running as many tasks as it may: left OPEN and READY, and the sweep starts it
      // once a slot frees — spending nothing of the runner's or the list's on it now.
      projectRoom ??= await this.projectBudget(
        released.map((candidate) => candidate.projectId),
        assumeCompleted ? doneTaskId : undefined,
      );
      // Both left to the sweep.
      if (projectBudgetSpent(projectRoom, dep.projectId)
        || !takeBudget(budget, runnerId, dep.listId)) {
        waitingForSlot.push(dep.id);
        continue;
      }
      spendProjectBudget(projectRoom, dep.projectId);
      start.push({ id: dep.id, epoch: dep.dispatchEpoch?.epoch ?? 0n, ...(multiMachineReads() && { budgetRunnerId: runnerId }) });
    }
    return { start, waitingForSlot, undecided };
  }

  /**
   * For each list these tasks are in, the highest priority among the OTHER tasks of the list that
   * are ready to start and rank above the lowest of these — the completion edge's one question
   * about priority.
   *
   * It has to ask one because it starts a task the moment its last prerequisite finishes, which is
   * also the moment a slot of its list is most likely to be free: without asking, the task that
   * happened to be released would take that slot from a higher-priority one that has been waiting
   * for it, and on a list fed by another list's completions that is most of its slots. A task below
   * its list's answer is left to the sweep, which deals the list's slots by priority within the
   * minute (orderWithinLists). A list with no answer holds nothing that outranks them. The tasks
   * asked about are left out of the answer: they are one pass's releases, dealt among themselves by
   * that pass's own order.
   *
   * "Ready to start" is the three automatic starters' own predicates, so a raised task that is
   * blocked, held, running or scheduled for later stands in nobody's way. What those three cannot
   * see — a spent quota, the disk floor, the failure backoff — can put a task in the answer that the
   * sweep then does not start; the sweep starts the one left to it instead, and the cost of the
   * mistake is that minute, never the order.
   *
   * One statement for the pass, however many tasks it released, and it reads only what somebody
   * raised: from the default up, every task that could outrank one of these carries a priority above
   * 0, which is what the partial index `task_list_priority_idx` holds and nothing else.
   * `priority > 0` and the OPEN clause are implied by the rest and spelled out because they are that
   * index's predicate; a list where nobody raised anything is an empty range of it. Each list is
   * walked from its highest priority down and stops at the first ready task, or at the lowest
   * priority among the released ones, below which nothing can outrank anybody. A lowered task never
   * reaches here (the caller leaves it to the sweep), which is what keeps that floor at 0 or above.
   */
  private async readyPriorityAbove(
    tasks: ReadonlyArray<{ id: string; listId: string | null; priority: number }>,
  ): Promise<Map<string, number>> {
    const floor = new Map<string, number>();
    for (const task of tasks) {
      if (task.listId == null || task.priority < 0) continue;
      floor.set(task.listId, Math.min(floor.get(task.listId) ?? task.priority, task.priority));
    }
    if (floor.size === 0) return new Map();
    const rows = await this.prisma.$queryRaw<Array<{ listId: string; priority: number }>>`
      SELECT q.list_id AS "listId", top.priority AS "priority"
        FROM unnest(${[...floor.keys()]}::uuid[], ${[...floor.values()]}::int[])
             AS q(list_id, min_priority)
       CROSS JOIN LATERAL (
         SELECT t.priority FROM task t
          WHERE t.list_id = q.list_id
            AND t.priority > q.min_priority
            AND t.priority > 0
            AND t.status = 'OPEN'::task_status
            AND NOT (t.id = ANY(${tasks.map((task) => task.id)}::uuid[]))
            AND (
              (${AUTO_RUN_READY_SQL()})
              OR (${SCHEDULED_DUE_SQL()})
              OR (${PROJECT_INDEPENDENT_READY_SQL()}
                  AND EXISTS (
                    SELECT 1 FROM project p
                     WHERE p.id = t.project_id AND ${Prisma.raw(projectMovesSql('p'))}
                  ))
            )
          ORDER BY t.priority DESC
          LIMIT 1
       ) top`;
    return new Map(rows.map((row) => [row.listId, Number(row.priority)]));
  }

  /**
   * A task in a coordinated Project finished: release that Project's tasks that depend on NOTHING.
   *
   * `dispatchDependentsOf` above answers "what did this completion unblock", and that question has
   * no answer for a task nobody was waiting on. A Project filed as a batch of independent tasks is
   * exactly that shape — finishing one releases no edge, the auto-run sweep requires a candidate to
   * HAVE one (AUTO_RUN_READY_SQL), and the batch stops after whatever a person started by hand.
   * This is the pass that starts the next one, and the reason it is keyed on the PROJECT rather
   * than on the finished task: what makes these tasks each other's next is being filed under the
   * same goal, which is the only relation they have.
   *
   * Three things decide. Whether the Project moves by itself is the switch: started by its owner
   * and not paused (projectMovesSql). It used to be the Automatic setting, while that doubled as
   * the project's on switch; there is no such setting since every project is Automatic.
   * `max_concurrent_tasks` is the Project's own budget, counted over the Project's outstanding tasks
   * that a work session carries (PROJECT_OCCUPIED_SQL), and it bounds what one completion may start.
   * Everything about the candidate itself is PROJECT_INDEPENDENT_READY_SQL, which is the sweep's
   * predicate with its one anchor inverted.
   *
   * Best-effort and self-contained, like the dependency dispatch it sits beside: every failure is
   * logged and none of them reaches the caller, because the completion this rides on is committed
   * and the facts delivered after it are not this pass's to lose.
   */
  private async dispatchIndependentSiblingsOf(ownerId: string, doneTaskId: string): Promise<void> {
    try {
      // WHICH Project finished something — the one question the completed row answers here, and
      // the same read `deliverProjectFactsOfTask` opens with. A task filed under no project has no
      // coordinator to release anything on its behalf, and that is most tasks.
      const done = await this.prisma.task.findFirst({
        where: { id: doneTaskId, ownerId },
        select: { projectId: true },
      });
      const projectId = done?.projectId;
      if (!projectId) return;
      // May this Project start anything, and how much room is there. One statement, because the
      // permission and the budget are read off the same row and a second round trip would let them
      // be answered at two different instants. A Project that does not move by itself — not started,
      // or paused — returns no row at all, which is the difference between "no room" and "not mine
      // to fill".
      //
      // The room is counted as every other door counts it (PROJECT_OCCUPIED_SQL): a slot is held by
      // a task still OUTSTANDING that a work session carries, which is why the count skips the
      // settled tasks rather than every task with a live session. A task's run does not end when the
      // task does: `statusAfterTurnCompleted` parks the session that just derived DONE at
      // AWAITING_INPUT, which is live and resumable — so counting it would have this pass find the
      // budget filled by the very completion that woke it, and a Project would stop releasing
      // anything for good once it had finished `max_concurrent_tasks` tasks. A session parked with
      // nothing to wake it holds no slot either. The shared count rather than a copy of it: this
      // pass used to spell its own, with the raw status list, which is how two doors come to
      // disagree about the same project.
      const [room] = await this.prisma.$queryRaw<Array<{ free: number }>>(Prisma.sql`
        WITH occupied AS MATERIALIZED (${PROJECT_OCCUPIED_SQL})
        SELECT p.max_concurrent_tasks - COALESCE(occupied."tasks", 0) AS "free"
          FROM project p
          LEFT JOIN occupied ON occupied.project_id = p.id
         WHERE p.id = ${projectId}::uuid
           AND p.owner_id = ${ownerId}::uuid
           AND ${Prisma.raw(projectMovesSql('p'))}`);
      if (!room) return;
      if (room.free <= 0) {
        // Not a fault, and deliberately not a queue: the tasks keep their OPEN row, and the next
        // completion in this Project is the next time anything looks at them.
        this.logger.log(
          `project ${projectId}: no independent task released — the concurrency budget is full`,
        );
        return;
      }
      const candidates = await this.prisma.$queryRaw<
        Array<{ id: string; dispatchEpoch: bigint | null; listId: string | null }>
      >(Prisma.sql`
        SELECT t.id, e.epoch AS "dispatchEpoch",
               t.list_id AS "listId"
          FROM task t
          -- 0137's dispatch epoch, joined into the scan that selects the candidate so the fence
          -- carries the moment every clause below was evaluated against, exactly as the two sweeps
          -- do it. A second read would be a second snapshot.
          LEFT JOIN task_dispatch_epoch e ON e.task_id = t.id
         WHERE t.project_id = ${projectId}::uuid
           AND t.owner_id = ${ownerId}::uuid
           AND ${PROJECT_INDEPENDENT_READY_SQL()}
         -- With more ready tasks than budget, the ones the project raised go first, and among
         -- equals the one that has waited longest — the sweep's own project rank, spelled the same.
         ORDER BY t.priority DESC, t.created_at, t.id
         LIMIT ${room.free}`);
      // The LIST's ceiling, read once outside the loop as the sweep reads it — and that dimension
      // alone, for the reason `takeListBudget` states: this pass releases tasks that depend on
      // NOTHING, the sweep cannot see those, so a refusal here is not a minute's delay but "the
      // next completion in this Project". The Project's own `max_concurrent_tasks` above answers
      // "may this Project start anything"; this answers "is there anywhere for it to land", and
      // until this guard existed a release could put runs past the list's ceiling. A copy of a run
      // is counted by `materialisationBudget`, so going past that ceiling takes the list's own
      // `free` negative and stops its auto-run entirely: on 2026-09-21 six runs reached a cap-of-one
      // list through the dependency edge (fixed in ab4d8c170) and the queue then sat for ten hours
      // reading, from outside, as a runner that would not pick work up. Refused here, the task keeps
      // its OPEN row and its READY state, and the door that would have released it — the next
      // completion in the Project — offers it again.
      const budget = await this.materialisationBudget();
      for (const candidate of candidates) {
        if (!takeListBudget(budget, candidate.listId)) continue; // left to the next completion
        try {
          await this.dispatchReadyTask(ownerId, candidate.id, candidate.dispatchEpoch ?? 0n);
        } catch (e) {
          this.logger.warn(
            `auto-run of independent task ${candidate.id} failed: ${e instanceof Error ? e.message : e}`,
          );
        }
      }
    } catch (e) {
      this.logger.warn(
        `releasing ${doneTaskId}'s independent siblings failed: ${e instanceof Error ? e.message : e}`,
      );
    }
  }

  /** Compatibility name for focused service fixtures that exercise the historical instant door. */
  private triggerDependents(ownerId: string, doneTaskId: string): Promise<void> {
    return this.dispatchDependentsAfterCompletion(ownerId, doneTaskId);
  }

  /**
   * The one automatic dependency-dispatch door shared by the completion edge and ready sweep.
   *
   * Both deliveries race through the same two fences and neither of them lives here: the dispatch
   * epoch carried in `observedEpoch`, which tells a pass whose moment has been overtaken that it
   * no longer has a reason to start anything, and `task_run_request` plus the unique live-session
   * claim, which make two passes over the same moment one request deriving one Session.
   *
   * 0205 wrapped this in an obligation recorder, so that a delivery that did NOT reach a Session
   * still left a typed reason and a persistent wake behind. 0224 removed it; a refusal is a log
   * line and the next sweep's re-offer again.
   */
  private dispatchReadyTask(
    ownerId: string,
    taskId: string,
    watermark: bigint,
    budgetRunnerId?: string,
  ): Promise<TaskRunAnswer> {
    return this.execute(
      ownerId,
      taskId,
      { observedEpoch: watermark, ...(budgetRunnerId && { budgetRunnerId }) },
      TASK_RUN_TRIGGER.dependency(taskId, watermark),
    );
  }

  /**
   * The retry policy for an auto-run task whose run ended while the task stayed OPEN (the account
   * owner's decision, 2026-09-14): give the task a NEW dispatch moment, so the candidate scans offer
   * it again and its dispatch is a new request with a new Session, rather than the old moment's
   * receipt answering with the run that ended.
   *
   * Nothing did this before. A Session ending moves no epoch, so from H2G (2026-08-23) such a task
   * was replayed every minute and started nothing, and since AUTO_RUN_MOMENT_DISPATCHED_SQL it was
   * left alone for good. The failure backoff and the quota gate written for exactly this case
   * (2026-08-03) were unreachable for all of that time.
   *
   * Re-armed only when autoRunRetryDecisions says RETRY, which is the decision the task read reports:
   * never for a run somebody asked to stop (autoRunEnd), not while the run's own automatic retry is
   * armed, not while the provider quota is spent, not before the failure backoff lets it go, and not
   * once the failure limit is reached. What else a dispatch meets — a Project's budget, the runner's
   * slots, the disk floor — the scans apply to the new moment as to any other.
   *
   * At most one re-arm per ended run, and that is what bounds a task to one new Session per backoff
   * window: the new moment has had no run, so it is not this policy's again until the scans have
   * started one and that one has ended too. Two passes racing over the same ended run advance the
   * epoch once (rearmAutoRunMoment), and their dispatches of the new moment are one request.
   */
  private async rearmEndedAutoRuns(): Promise<void> {
    const moments = await this.endedAutoRunMoments(Prisma.sql`true`);
    if (moments.length === 0) return;
    const decisions = await this.autoRunRetryDecisions(moments);
    for (const moment of moments) {
      // Held for failures that are not the task's (Orbit's, the machine's, a project rule's): said on the task and to
      // its owner, once (harness-fault-hold.ts).
      if (decisions.get(moment.id)?.code === 'ORBIT_FAULTS_HELD') await this.tellHarnessFaultHold(moment.id);
      if (decisions.get(moment.id)?.code !== 'RETRY') continue;
      if (!(await this.rearmAutoRunMoment(moment.id, moment.dispatchEpoch))) continue;
      this.logger.log(
        `re-armed auto-run task ${moment.id} past dispatch moment ${moment.dispatchEpoch}: its run ` +
          `${moment.sessionId} ended ${moment.sessionStatus}`,
      );
    }
  }

  /**
   * A task the retry policy holds for failures that are not its own (ORBIT_FAULTS_HELD: HARNESS, SETUP or POLICY_GATE
   * codes) is recorded on its timeline and its owner
   * alerted, once for each row of faults (recordHarnessFaultHold): the sweep reads a held task every minute, and the
   * comment is what says the alert was already sent. The push follows the commit and is best effort, as every alert
   * is; a failure here is logged and the hold stands.
   */
  private async tellHarnessFaultHold(taskId: string): Promise<void> {
    try {
      const alert = await recordHarnessFaultHold(this.prisma, taskId);
      if (!alert) return;
      this.logger.warn(`auto-run task ${taskId} held: its last ${HARNESS_FAULTS_IN_A_ROW} runs each failed for a reason not its own`);
      this.publishKnownTaskRows(alert.ownerId, [taskId]);
      await this.push?.notifyOwner(alert.ownerId, {
        title: `Task held after ${HARNESS_FAULTS_IN_A_ROW} failures that were not its own`,
        message: `"${alert.title}" stopped ${HARNESS_FAULTS_IN_A_ROW} times in a row before its work could be judged `
          + "(a fault of Orbit's own, a machine or workspace that cannot run it, or a project rule). "
          + 'Orbit will not start it again by itself.',
        priority: 'normal',
        url: orbitUrl({ taskId }),
      });
    } catch (e) {
      this.logger.warn(`hold of task ${taskId} for Orbit's faults not recorded: ${e instanceof Error ? e.message : e}`);
    }
  }

  /**
   * The replacement of an auto-run task's run held for its lost runner, once that run's own retry is spent
   * (sessions/lost-runner-run.ts; project "Runner disconnects keep their work", plan step 4).
   *
   * The reaper keeps such a run HELD at the silence deadline and arms its retry, so the task keeps its one execution
   * claim and every scan above stands aside: each asks that nothing hold the task. That is the stand-aside the retry
   * policy names RUN_RETRY_ARMED, and it holds for as long as the retry is armed or a claim of it is in flight — a run
   * whose `retry_at` or `retry_claimed_at` is set is not selected here. The auto-retry resumes the same session if its
   * runner comes back; once it has given up (the runner silent for 30 minutes, an Orbit Cloud one for 60), or somebody turned it
   * off, this starts the task again: an automatic run at the task's current moment, under a request named after the held run
   * (TASK_RUN_TRIGGER.lostRunner), so every pass that finds that run is one request and it is replaced once. The plan
   * that request makes is a CREATE that names the held run (planWorkspaceRun), and the run is released in the
   * transaction that inserts the replacement's session (SessionsService.create `releasesLostRun`): the task has one live
   * session before, during and after, and the old run is released by nothing else.
   *
   * Every stand-down an automatic door takes applies to it (execute), and the scan below asks the standing ones first,
   * as the candidate scans do: a held list, a cancelled or paused project, a retired task. The quota gate, the failure
   * backoff and the project's budget are not asked: the replacement takes the held run's place rather than adding one,
   * and the time the run waited for its runner bounds it to one start per lost run.
   *
   * Never on an Orbit Cloud runner that is still silent (runPlacement): with no other machine able to start it now, the
   * run stays held, and each later pass looks again until a machine can or the runner is back.
   *
   * The runner coming back first still wins after the retry gave up: a held run whose runner is present again when this
   * pass reaches it (runnerOfflineSql's negation, presence read as every reader reads it) is not replaced. Its retry is
   * armed again instead, due at once, so the auto-retry's next sweep resumes the same session in the same worktree.
   */
  private async replaceLostRuns(tick?: LoopTick): Promise<void> {
    const lost = await this.prisma.$queryRaw<Array<{
      sessionId: string; ownerId: string; taskId: string; epoch: bigint; runSource: string; runnerAway: boolean;
    }>>(Prisma.sql`
      SELECT s."id" AS "sessionId", s."owner_id" AS "ownerId", s."task_id" AS "taskId",
             moment."epoch" AS "epoch", s."run_source"::text AS "runSource",
             (r."id" IS NULL OR ${runnerOfflineSql('r')}) AS "runnerAway"
        FROM "session" s
        JOIN "task" t ON t."id" = s."task_id"
        JOIN "task_dispatch_epoch" moment ON moment."task_id" = t."id"
        LEFT JOIN "runner" r ON r."id" = s."assigned_runner_id"
       WHERE ${heldForLostRunnerSql('s')}
         AND s."starts_task_work" = true
         AND s."deleted_at" IS NULL AND s."completed_at" IS NULL AND s."archived_at" IS NULL
         AND s."cancel_requested_at" IS NULL
         -- RUN_RETRY_ARMED: the run's own retry goes first, armed or claimed.
         AND s."retry_at" IS NULL
         AND s."retry_claimed_at" IS NULL
         AND t."status" IN ('OPEN'::task_status, 'IN_PROGRESS'::task_status)
         AND t."auto_run_when_ready" = true
         AND t."dispatch_hold" = false
         AND ${Prisma.raw(projectNotCancelledSql('t'))}
         AND ${Prisma.raw(projectMovesForTaskSql('t'))}
         AND ${Prisma.raw(taskNotObsoleteSql('t'))}
         -- Its Orbit Cloud runner still silent and no other machine online: nowhere to start it, so it takes no place in
         -- this pass from a run that has one.
         AND NOT (
           ${runnerOfflineSql('r')}
           AND EXISTS (SELECT 1 FROM "managed_runner" mr WHERE mr."runner_id" = r."id" AND mr."management_state" = 'READY')
           AND NOT EXISTS (
             SELECT 1 FROM "workspace_machine" m JOIN "runner" other ON other."id" = m."runner_id"
              WHERE m."workspace_id" = t."assignee_id" AND m."deleted_at" IS NULL AND m."scheduling_mode" = 'AUTO'
                AND other."id" <> r."id" AND NOT ${runnerOfflineSql('other')}))
       ORDER BY s."runner_lost_at"
       LIMIT ${LOST_RUN_REPLACEMENTS_PER_PASS}`);
    tick?.handled(lost.length);
    for (const run of lost) {
      try {
        if (!run.runnerAway) {
          // Its runner is back before its replacement: the same session resumes. Armed again only while it still
          // stands where this read found it, so a turn queued or a retry armed meanwhile is left as it is.
          const rearmed = await this.prisma.$executeRaw`
            UPDATE "session" s SET "retry_at" = now()
             WHERE s."id" = ${run.sessionId}::uuid AND ${heldForLostRunnerSql('s')}
               AND s."retry_at" IS NULL AND s."retry_claimed_at" IS NULL`;
          if (rearmed > 0) {
            this.logger.log(`task ${run.taskId}: run ${run.sessionId}, held for its lost runner, has its runner back `
              + 'before a replacement; its retry is armed again, to resume the same session');
          }
          continue;
        }
        const answer = await this.execute(
          run.ownerId,
          run.taskId,
          { observedEpoch: BigInt(run.epoch), continuesManualStart: run.runSource === SessionRunSource.MANUAL },
          TASK_RUN_TRIGGER.lostRunner(run.taskId, run.sessionId),
        );
        if (answer.ok) {
          this.logger.log(`task ${run.taskId}: run ${run.sessionId} waited for its runner past its retry; `
            + `replaced by ${answer.sessionId}, which released it`);
        }
      } catch (e) {
        this.logger.warn(`task ${run.taskId}: run ${run.sessionId}, held for its lost runner, was not replaced: ${
          e instanceof Error ? e.message : e}`);
      }
    }
  }

  /**
   * §7.3 of docs/routing-account-health-design.md: a run its account refused at admission is replaced by a new run of
   * its task at once, with no backoff, for every task whether or not it auto-runs (owner decision Q3). Called by the
   * runner API once the run's release and its account health are committed, so the new dispatch routes on what the
   * refusal taught it.
   *
   * Which runs are replaced, and how they count, is replacementOf's. The bound: at most REPLACEMENTS_PER_HOUR a task
   * per hour, refused trials excepted (§6.5). Past it an auto-run task is the retry policy's again, which holds it for
   * the same window (autoRunRetryDecisions), and any other task stops with the last refusal shown.
   *
   * The dispatch is an automatic one at the task's current moment, under a request named after the refused run
   * (TASK_RUN_TRIGGER.replacement): both ends that report one refusal are one request, and every stand-down the
   * automatic doors take applies to it, the hold of §7.5 included (nothing can run it: no run is started, and the
   * task waits for the first trial). A task that does not auto-run records the replacement on its timeline.
   */
  async replaceRefusedRun(sessionId: string): Promise<TaskRunAnswer | null> {
    const run = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        id: true, ownerId: true, taskId: true, ...LEGACY_STATUS_SELECT, startsTaskWork: true, runSource: true,
        failureKind: true, failureCode: true, error: true, accountHealthEffect: true, admissionFailure: true, retryAt: true,
        createdAt: true,
      },
    });
    // Not until it is released: a failed turn's report can precede its release, and the run still holds the task until
    // then. The release asks again.
    if (!run?.finishedAt) return null;
    // The word derived from the facts (plan §3.1): FAILED exactly when it was released by a failure, which is what
    // replacementOf asks of it. A task's run is never a LANDING container, so no landing row.
    const kind = replacementOf({ ...run, status: legacySessionStatus(run) });
    if (!kind || !run.taskId) return null;
    const taskId = run.taskId;
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, ownerId: run.ownerId },
      select: { status: true, autoRunWhenReady: true, dispatchEpoch: { select: { epoch: true } } },
    });
    if (!task || (task.status !== TaskStatus.OPEN && task.status !== TaskStatus.IN_PROGRESS)) return null;
    const now = this.now();
    if (kind === 'REPLACE') {
      const counted = (await this.replacementStarts(run.ownerId, [taskId], now)).get(taskId) ?? [];
      const room = replacementRoom(counted, now);
      if (!room.room) {
        this.logger.log(`task ${taskId}: run ${run.id} was refused by its account; not replaced, the bound of `
          + `replacements an hour is spent until ${room.until.toISOString()}`);
        return null;
      }
    }
    const answer = await this.execute(
      run.ownerId,
      taskId,
      { observedEpoch: task.dispatchEpoch?.epoch ?? 0n, continuesManualStart: run.runSource === 'MANUAL' },
      TASK_RUN_TRIGGER.replacement(taskId, run.id, kind === 'TRIAL'),
    );
    if (answer.ok) {
      this.logger.log(`task ${taskId}: run ${run.id} was refused by its account; replaced by ${answer.sessionId}`);
      if (!task.autoRunWhenReady) {
        const ordinal = await this.prisma.session.count({
          where: { taskId, startsTaskWork: true, createdAt: { lte: run.createdAt } },
        });
        await postReplacementComment(this.prisma, taskId, replacementComment(ordinal)).catch((e) =>
          this.logger.warn(`task ${taskId}: replacement not recorded on the task: ${e?.message ?? e}`));
      }
    }
    return answer;
  }

  /**
   * The starts of each task's replacements in the last hour that count against the bound (§7.3): the replacement
   * requests that started a run, a refused trial's excepted (its token is its own kind).
   */
  private async replacementStarts(ownerId: string, taskIds: string[], now: Date): Promise<Map<string, Date[]>> {
    const starts = new Map<string, Date[]>();
    if (taskIds.length === 0) return starts;
    const rows = await this.prisma.$queryRaw<Array<{ taskId: string; createdAt: Date }>>`
      SELECT split_part(r."request_token", ':', 2) AS "taskId", r."created_at" AS "createdAt"
        FROM "task_run_request" r
       WHERE r."owner_id" = ${ownerId}::uuid
         AND r."action_kind" = ${TASK_RUN_ACTION.execute}
         AND r."created_at" > ${new Date(now.getTime() - REPLACEMENT_WINDOW_MS)}
         AND r."request_token" LIKE ${`${REPLACEMENT_TOKEN}%`}
         AND split_part(r."request_token", ':', 2) IN (${Prisma.join(taskIds)})
         AND r."result"->>'sessionId' IS NOT NULL`;
    for (const row of rows) starts.set(row.taskId, [...(starts.get(row.taskId) ?? []), row.createdAt]);
    return starts;
  }

  /**
   * Move one task's dispatch epoch past the moment the retry policy read, and only past that one.
   *
   * A compare-and-set on the epoch the scan saw. Two passes that both decided to re-arm the same
   * ended run advance it once: the second UPDATE waits on the first one's row lock, then finds the
   * epoch already moved and matches nothing. The occupancy clause narrows the one race the scan
   * cannot see, a run started by hand in between. `false` means something else moved the task on,
   * which is an answer rather than a failure.
   */
  private async rearmAutoRunMoment(taskId: string, observedEpoch: bigint): Promise<boolean> {
    const moved = await this.prisma.$executeRaw`
      UPDATE "task_dispatch_epoch" moment
         SET "epoch" = moment."epoch" + 1
       WHERE moment."task_id" = ${taskId}::uuid
         AND moment."epoch" = ${String(observedEpoch)}::bigint
         AND NOT EXISTS (
           SELECT 1 FROM "session" s
            WHERE s."task_id" = moment."task_id"
              AND ${sessionHeldSql('s')}
         )`;
    return moved > 0;
  }

  /**
   * Periodic backstop for the auto-run edges the completion path can miss. triggerDependents
   * fires only at the instant a prerequisite reaches DONE, so a dependent that is READY
   * then but not yet runnable — no assignee, its assignee's runner offline, or a transient
   * execute() failure — is left OPEN and never revisited. This pass re-dispatches any task
   * that has since become genuinely runnable: OPEN, opted into auto-run, all prerequisites
   * DONE (READY — it therefore HAS prerequisites), its assignee bound to a runner, and not
   * already occupied by a live/queued session.
   *
   * A task with no prerequisites at all is the SECOND scan below, and it is here for exactly the
   * same reason. `dispatchIndependentSiblingsOf` is the only thing that starts those, and it hangs
   * off a completion the same way triggerDependents does — one that a project which has gone quiet
   * never delivers: three call sites reach that edge, and an agent writing DONE through task_update
   * is none of them. A project filed as a batch of independent tasks therefore showed them ready
   * and started none of them, which is the asymmetry this backstop exists to close.
   *
   * Repeating the pass is only safe while something stops a *terminated* run from making its
   * task a candidate again: execute()'s session dedup covers a run still in flight, and once one
   * ends, AUTO_RUN_MOMENT_DISPATCHED_SQL keeps its task out until the task's dispatch moment moves
   * on — before it, the pass re-offered the task every minute and was answered with the ended run.
   * For a run that ended while its task stayed OPEN, this pass moves the moment on itself, first
   * (rearmEndedAutoRuns). However the moment moves on, the quota gate and the failure backoff below
   * are what bound the next attempt — without them this is an unbounded respawn loop.
   */
  private async reconcileReadyTasks(tick?: LoopTick): Promise<void> {
    // First, so the scans below read the moments it re-arms: a retry that is due starts in the pass
    // that decided it. Failing here costs this pass its retries and nothing else; the next pass
    // decides them again.
    try {
      await this.rearmEndedAutoRuns();
    } catch (e) {
      this.logger.warn(`re-arming ended auto-runs failed: ${e instanceof Error ? e.message : e}`);
    }
    // AUTO_RUN_READY_SQL resolves READY database-side — the task HAS prerequisites and none of
    // them is unfinished, the same predicate as computeDependencyState's READY, so BLOCKED and
    // BLOCKED_FAILED alike drop out. Filtering in SQL rather than in memory is what keeps this
    // sweep proportional to the work: a backlog is overwhelmingly BLOCKED tasks waiting their
    // turn, and loading all of them (plus every one of their dependency edges) once a minute
    // only to discard them dwarfs the dispatch it exists to do.
    // freeBytes/minFreeDiskMb ride along on the joins this scan already needs, so the disk gate
    // below costs no extra round trip. They arrive as bigint (BIGINT column) and number. So do the
    // task's provider pin and whether smart selection is on for its run — its account's switch
    // (there is no per-Agent one) — which say which engine the quota gate judges (dispatchEngines).
    const ready = await this.autoRunCandidates();
    tick?.handled(ready.length);
    if (ready.length === 0) return;
    // Two independent brakes. The quota gate comes first because it is the one that knows
    // *when* work can resume, and it prevents the doomed run rather than reacting to it.
    const { blocked: quotaBlocked, blind: quotaBlind } = await this.quotaGate(ready);
    // A third, beside the disk floor: the engine the run would start on is signed out on its runner,
    // so sessions.create would refuse it (signedOutEngineRefusal) on every pass until somebody signs in.
    const signedOut = await this.signedOutGate(ready);
    // Don't re-dispatch a task whose runs keep failing (see AUTO_RUN_RETRY_BACKOFF_MS). Tasks
    // whose run would spend a quota nothing reports are named so the backoff can damp a usage
    // limit the gate above had no reset time to hold on.
    const heldOff = await this.autoRunHoldOff(
      ready.map((t) => t.id),
      quotaBlind,
    );
    // How many more sessions it is worth materialising, per runner and per capped list.
    //
    // Deliberately a different question from the claim's `runnerActiveTurns`, and counted
    // differently: the claim asks "may this run now" and so counts only RUNNING, because an idle
    // resumable session holds no slot. This asks "is there any point creating another", and a
    // PENDING session is already queued for the next free slot — so it counts too. Materialising
    // past that produces rows that cannot be claimed and simply wait.
    //
    // Without this the sweep dispatched every ready task in one pass, and the cap only bit at
    // claim time: a released campaign turned into one PENDING session per task — ~10 KB each,
    // indistinguishable from real work in every session-scoped view — waiting on a cap that
    // permits one at a time.
    const budget = await this.materialisationBudget();
    // And how many each project may still start: "At most N tasks at a time" holds for every door
    // that starts one of its tasks by itself, not only the independent release that used to be the
    // only one to ask (2026-09-29: a prerequisite finishing released four tasks of a project whose
    // limit was three). One budget across both candidate sets, so the two scans together stay
    // inside it; the independent scan's own window only keeps it from offering more than that.
    const projectRoom = await this.projectBudget(ready.map((t) => t.projectId));
    let quotaHeld = 0;
    let diskHeld = 0;
    let cloneHeld = 0;
    // Per runner and engine, for the one line below: "on which machine, and which sign-in".
    const signedOutHeld = new Map<string, number>();
    let atCapacity = 0;
    let projectFull = 0;
    let overtaken = 0;
    let noAuto = 0;
    let tierHeld = 0;
    let resumesAt: Date | undefined;
    // Per list as well as in total. The aggregate below answers "is the fleet moving"; a list's
    // own console needs "is MY campaign moving", and one spent provider quota holds back every
    // list assigned to that runner at once. `cap` is the same question one level down and the one
    // the incident's operator had no way to ask: the list's OWN ceiling, spent by this sweep.
    const perList = new Map<
      string,
      { quota: number; disk: number; cap: number; resumesAt?: Date }
    >();
    const holdFor = (listId: string | null) => {
      if (!listId) return null;
      let e = perList.get(listId);
      if (!e) perList.set(listId, (e = { quota: 0, disk: 0, cap: 0 }));
      return e;
    };
    for (const t of ready) {
      const blockedUntil = quotaBlocked.get(t.id);
      if (blockedUntil) {
        quotaHeld += 1;
        if (!resumesAt || blockedUntil < resumesAt) resumesAt = blockedUntil;
        const e = holdFor(t.listId);
        if (e) {
          e.quota += 1;
          if (!e.resumesAt || blockedUntil < e.resumesAt) e.resumesAt = blockedUntil;
        }
        continue;
      }
      // Disk is checked before the failure backoff for the same reason quota is: it prevents a
      // doomed run rather than reacting to one. Unlike quota it has no reset time to report —
      // space comes back when somebody frees it — so the hold simply lifts on the sweep after
      // the runner's next heartbeat reports headroom again.
      if (t.diskShort) {
        diskHeld += 1;
        const e = holdFor(t.listId);
        if (e) e.disk += 1;
        continue;
      }
      // The clone gate, beside the disk gate and for the same reason: the run would start in a work dir that is not
      // there yet. It lifts on the sweep after the runner reports the clone READY; a FAILED clone waits for Retry.
      if (t.cloneHeld) {
        cloneHeld += 1;
        continue;
      }
      // The sign-in gate, for the same reason again: the run would be refused before it was created,
      // with the warning the sweep used to log for every such task every minute. It lifts on the sweep
      // after the runner's next heartbeat reports the engine signed in; nothing here can sign it in.
      const hold = signedOut.get(t.id);
      if (hold) {
        const where = `${hold.engineLabel} on runner "${hold.runnerName}"`;
        signedOutHeld.set(where, (signedOutHeld.get(where) ?? 0) + 1);
        continue;
      }
      if (heldOff.has(t.id)) continue;
      // Its project is running as many tasks as it may: left OPEN and READY for a later sweep, and
      // nothing of the runner's or the list's is spent on it.
      if (projectBudgetSpent(projectRoom, t.projectId)) {
        projectFull += 1;
        continue;
      }
      // Nothing left to claim it: leave the task OPEN and pick it up on a later sweep. The task
      // table is already the durable queue — it carries the assignee, the provider and the
      // description — so a second copy of it in `session` buys nothing until a slot exists.
      if (!takeBudget(budget, t.assignee.runnerId!, t.listId)) {
        atCapacity += 1;
        // Counted apart when it is the LIST that ran out, so that a campaign at its own ceiling can
        // say so on the list — where the operator is looking — instead of only in an aggregate log
        // line about "no free slot". The state this names is the one that hides worst: going past a
        // ceiling takes the budget negative, and a negative budget means this very sweep
        // materialises NOTHING for that list until the queue drains below the cap. It keeps
        // materialising for every other list, so the fleet looks healthy while one campaign is
        // wedged, and on 2026-09-21 that read from outside as a runner that would not pick work up.
        if (listBudgetSpent(budget, t.listId)) {
          const e = holdFor(t.listId);
          if (e) e.cap += 1;
        }
        continue;
      }
      spendProjectBudget(projectRoom, t.projectId);
      try {
        const res = await this.dispatchReadyTask(t.ownerId, t.id, t.dispatchEpoch, multiMachineReads() ? t.assignee.runnerId ?? undefined : undefined);
        // A task overtaken out from under this pass is not dispatched and must not be logged as
        // though it were; the budget it spent is returned by the next sweep reading capacity afresh.
        if (res.ok) this.logger.log(`reconciled ready task ${t.id} -> auto-run`);
        else if (res.skipped === 'model-has-no-auto' || res.skipped === 'placement-changed') {
          if (res.skipped === 'model-has-no-auto') noAuto += 1;
          else overtaken += 1;
          returnBudget(budget, projectRoom, { runnerId: t.assignee.runnerId!, listId: t.listId, projectId: t.projectId });
        } else if (res.skipped === 'model-tier-unavailable') tierHeld += 1;
        else overtaken += 1;
      } catch (e) {
        this.logger.warn(
          `reconcile auto-run of task ${t.id} failed: ${e instanceof Error ? e.message : e}`,
        );
      }
    }
    // One aggregate line per sweep, not one per task: a spent quota holds back whole fleets,
    // and "why is nothing running" needs an answer somewhere.
    if (quotaHeld > 0) {
      this.logger.log(
        `auto-run: ${quotaHeld} ready task(s) held — provider quota exhausted, earliest reset ${resumesAt?.toISOString()}`,
      );
    }
    if (cloneHeld > 0) {
      this.logger.log(`auto-run: ${cloneHeld} ready task(s) held — their GitHub workspace has not finished cloning`);
    }
    if (diskHeld > 0) {
      this.logger.log(
        `auto-run: ${diskHeld} ready task(s) held — free disk below the runner's floor`,
      );
    }
    if (signedOutHeld.size > 0) {
      const total = [...signedOutHeld.values()].reduce((sum, n) => sum + n, 0);
      this.logger.log(
        `auto-run: ${total} ready task(s) held — engine signed out on their runner: ` +
          [...signedOutHeld].map(([where, n]) => `${where} (${n})`).join(', '),
      );
    }
    if (atCapacity > 0) {
      // Not a fault: the work is queued in the table it already lives in, and the next sweep
      // dispatches whatever finished in between.
      this.logger.log(
        `auto-run: ${atCapacity} ready task(s) left for a later sweep — no free slot to claim them`,
      );
    }
    if (projectFull > 0) {
      this.logger.log(
        `auto-run: ${projectFull} ready task(s) left for a later sweep — their project is running `
          + 'as many tasks as it may at a time',
      );
    }
    if (overtaken > 0) {
      // The moment this pass selected them under is gone — rescheduled, reopened, a prerequisite
      // moved. Not a fault and not a retry: the pass that reads the NEW moment is the one that
      // decides what happens next, and each of these stood down without touching anything.
      this.logger.log(
        `auto-run: ${overtaken} ready task(s) were overtaken mid-sweep — the moment they were ` +
          'selected under has passed',
      );
    }
    if (tierHeld > 0) {
      this.logger.log(`auto-run: ${tierHeld} ready task(s) held — no model in their tier or one below can run`);
    }
    if (noAuto > 0) {
      this.logger.log(
        `auto-run: ${noAuto} ready task(s) not started — their model has no Auto on their runner ` +
          `(${TASK_MODEL_HAS_NO_AUTO}, said on each task)`,
      );
    }
    for (const [listId, e] of perList) {
      if (e.quota > 0) {
        await this.recordListEvent(
          listId,
          'quota_hold',
          `${e.quota} ready task(s) held back by quota` +
            (e.resumesAt ? `, resuming at ${e.resumesAt.toISOString()} at the earliest` : ', with no resume time given'),
        );
      }
      if (e.disk > 0) {
        await this.recordListEvent(
          listId,
          'disk_hold',
          `${e.disk} ready task(s) held back by the disk floor — a person has to free up space; it does not recover on its own`,
        );
      }
      if (e.cap > 0) {
        await this.recordListEvent(
          listId,
          'cap_hold',
          `${e.cap} ready task(s) not materialised because this list is at its concurrency cap — auto-run resumes only once the queue drains below the cap`,
        );
      }
    }
  }

  /**
   * Start the tasks whose scheduled time has arrived.
   *
   * The whole of the scheduling feature's runtime: a task carries an optional `run_at`, and this
   * is what reads it. Everything a run needs to be correct — which workspace, which
   * provider/model, whether its prerequisites are finished, whether its list is paused, whether
   * something is already running it, whether the runner has a slot — is decided by the code that
   * already decides it, because this dispatches through {@link execute} rather than creating a
   * session itself. A second way to start a task is a second set of rules to keep in step, and
   * the schedule is a trigger, not an execution model.
   *
   * At-least-once, and it has to be: a schedule that is due but cannot run right now — nothing
   * assigned, its list paused, a prerequisite still open — is skipped by the predicate WITHOUT
   * being consumed, so the next sweep reconsiders it. Missing the moment must not lose the
   * appointment; the appointment says "not before", not "then or never". What stops that from
   * becoming a repeat is the consumption on the other side: the first accepted run clears
   * `run_at`, and the task leaves the candidate set for good.
   *
   * The double-dispatch this leaves possible — this sweep and the auto-run sweep both finding the
   * same due, ready task — is absorbed where every other duplicate trigger in this service already
   * is, by the run doors' own session dedup (`planWorkspaceRun`). Both sweeps also ride the same timer, sequentially,
   * so in practice the second one runs after the first has already taken the task out of scope.
   */
  private async dispatchDueScheduledTasks(tick?: LoopTick): Promise<void> {
    // Ordered by when they came due, so a sweep that cannot dispatch everything takes the
    // longest-overdue work first rather than an arbitrary slice; `id` only breaks ties, so the
    // order is total and the same list twice in a row means the same decisions twice in a row.
    const due = await this.prisma.$queryRaw<
      {
        id: string; ownerId: string; runnerId: string; listId: string | null;
        dispatchEpoch: bigint | null; priority: number; projectId: string | null;
      }[]
    >`
      SELECT t.id, t.owner_id AS "ownerId", m.runner_id AS "runnerId", t.list_id AS "listId",
             e.epoch AS "dispatchEpoch", t.priority AS "priority", t.project_id AS "projectId"
      FROM task t
      ${taskMachineJoinSql(Prisma.sql`t.assignee_id`)}
      -- 0137's dispatch epoch: WHICH appointment this pass is keeping. Not the run_at instant,
      -- which comes back — 09:00 -> 10:00 -> 09:00 is a second, legitimate appointment that would
      -- re-derive the first one's name and be answered with the first one's Session (§7.7 D5-b4).
      -- The epoch is advanced by every write to run_at, including the consumption a kept
      -- appointment performs, so each appointment is its own moment and no moment repeats.
      LEFT JOIN task_dispatch_epoch e ON e.task_id = t.id
      WHERE ${SCHEDULED_DUE_SQL()}
      ORDER BY t.run_at ASC, t.id ASC
      LIMIT ${SCHEDULED_DISPATCH_MAX_PER_SWEEP}`;
    tick?.handled(due.length);
    if (due.length === 0) return;
    // Only now — the query above is one partial-index scan that finds nothing on almost every
    // sweep, and a deployment with no schedules should pay for exactly that and no more.
    const budget = await this.materialisationBudget();
    // A schedule coming due starts a task like any other automatic door, so it keeps the project to
    // "At most N tasks at a time" as they do — read after the ready sweep on the same tick, so what
    // that sweep started counts. Held back, the task keeps its `run_at` and is started by the sweep
    // that finds its project with room.
    const projectRoom = await this.projectBudget(due.map((t) => t.projectId));
    let dispatched = 0;
    let atCapacity = 0;
    let overtaken = 0;
    let noAuto = 0;
    let tierHeld = 0;
    // Longest-overdue first across lists, as ordered above; within a list, the one it raised
    // (orderWithinLists — the same dealing the ready sweep does, and the identity while nothing is).
    const machines = await this.sweepMachineStarts(due);
    for (const t of orderWithinLists(due)) {
      const machine = machines.get(t.id);
      const runnerId = machine?.runnerId ?? t.runnerId;
      // The same brake the auto-run sweep takes, for the same reason: materialising past what the
      // runner can claim produces sessions that sit PENDING and buy nothing. Here it is also what
      // makes "left for a later sweep" true rather than a hope — the task keeps its `run_at`, so
      // it is still due, and the sweep that finds a free slot is the one that starts it.
      if (projectBudgetSpent(projectRoom, t.projectId) || !takeBudget(budget, runnerId, t.listId)) {
        atCapacity += 1;
        continue;
      }
      spendProjectBudget(projectRoom, t.projectId);
      const epoch = t.dispatchEpoch ?? 0n;
      try {
        // The appointment this pass is keeping, carried so the dispatch can check it is still the
        // one on the row. A user who moves a due task to next week between the scan and here has
        // replaced the reason this loop had for starting it, and the sweep stands down: it starts
        // nothing, consumes nothing, and the new schedule is left to fire on its own.
        const res = await this.execute(
          t.ownerId,
          t.id,
          { observedEpoch: epoch, ...(multiMachineReads() && { budgetRunnerId: runnerId }) },
          // The appointment being kept, and it names the request: two passes over the same moment
          // are one dispatch, and the run this pass keeps consumes `run_at` back to NULL — which
          // advances the epoch, so the next appointment is a different name that this one cannot be
          // replayed into, and an older pass's name is one no future appointment can re-derive.
          TASK_RUN_TRIGGER.scheduled(t.id, epoch),
        );
        if (res.ok) dispatched += 1;
        else if (res.skipped === 'model-has-no-auto' || res.skipped === 'placement-changed') {
          if (res.skipped === 'model-has-no-auto') noAuto += 1;
          else overtaken += 1;
          returnBudget(budget, projectRoom, { ...t, runnerId });
        } else if (res.skipped === 'model-tier-unavailable') tierHeld += 1;
        else overtaken += 1;
      } catch (e) {
        // The schedule is untouched on this path (execute consumes it only after a run is away),
        // so the next sweep tries again. Warn rather than error: a task whose runner went offline
        // between the scan and the dispatch is an ordinary race, not a fault.
        this.logger.warn(
          `scheduled run of task ${t.id} failed: ${e instanceof Error ? e.message : e}`,
        );
      }
    }
    if (dispatched > 0) this.logger.log(`scheduled: ${dispatched} due task(s) dispatched`);
    if (overtaken > 0) {
      // Worth a line of its own: "the schedule fired and nothing ran" is otherwise indistinguishable
      // from a bug, and this is the one case where it is the correct outcome.
      this.logger.log(
        `scheduled: ${overtaken} due task(s) were overtaken mid-sweep — the appointment they were ` +
          'selected under has been replaced',
      );
    }
    if (tierHeld > 0) {
      this.logger.log(`scheduled: ${tierHeld} due task(s) held — no model in their tier or one below can run`);
    }
    if (noAuto > 0) {
      this.logger.log(
        `scheduled: ${noAuto} due task(s) not started — their model has no Auto on their runner ` +
          `(${TASK_MODEL_HAS_NO_AUTO}, said on each task)`,
      );
    }
    if (atCapacity > 0) {
      this.logger.log(
        `scheduled: ${atCapacity} due task(s) left for a later sweep — no free slot to claim them`,
      );
    }
  }

  /**
   * How many more of each of these projects' tasks may start now: its `max_concurrent_tasks` less its
   * outstanding tasks that a work session carries (PROJECT_OCCUPIED_SQL) — the count the independent
   * release spends too — for `projectBudgetSpent` and `spendProjectBudget`. One
   * statement for a pass, whatever it holds; a pass with no task in a project asks nothing.
   * `settling` is a task counted as already DONE (`projectOccupiedSql`).
   */
  private async projectBudget(
    projectIds: Iterable<string | null>,
    settling?: string,
  ): Promise<Map<string, number>> {
    const ids = [...new Set([...projectIds].filter((id): id is string => id != null))];
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<Array<{ projectId: string; free: number }>>(Prisma.sql`
      WITH occupied AS MATERIALIZED (${projectOccupiedSql(settling)})
      SELECT p.id AS "projectId", p.max_concurrent_tasks - COALESCE(occupied."tasks", 0) AS "free"
        FROM project p
        LEFT JOIN occupied ON occupied.project_id = p.id
       WHERE p.id = ANY(${ids}::uuid[])`);
    return new Map(rows.map((row) => [row.projectId, Number(row.free)]));
  }

  /**
   * How many more sessions each runner and each capped list can usefully hold.
   *
   * Counts RUNNING and PENDING together — see the caller for why that differs from the claim's
   * own slot count. A runner or list absent from the returned map has no cap and is unbounded.
   *
   * One grouped query each rather than a count per task: a released campaign is tens of thousands
   * of rows, and the point of this is to stop doing work proportional to that.
   */
  private async materialisationBudget(): Promise<MaterialisationBudget> {
    const [runners, lists] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: string; free: number }>>`
        SELECT r.id, r."max_concurrent" - count(s.id)::int AS free
        FROM "runner" r
        LEFT JOIN "session" s
          ON s."assigned_runner_id" = r.id AND ${sessionTurnStateSql('s')} IN ('IN_FLIGHT', 'QUEUED')
        GROUP BY r.id, r."max_concurrent"`,
      this.prisma.$queryRaw<Array<{ id: string; free: number }>>`
        SELECT tl.id, tl."max_concurrent" - count(s.id)::int AS free
        FROM "task_list" tl
        LEFT JOIN "session" s
          ON s."batch_id" = tl.id AND ${sessionTurnStateSql('s')} IN ('IN_FLIGHT', 'QUEUED')
        WHERE tl."max_concurrent" IS NOT NULL
        GROUP BY tl.id, tl."max_concurrent"`,
    ]);
    return {
      runner: new Map(runners.map((r) => [r.id, Number(r.free)])),
      list: new Map(lists.map((l) => [l.id, Number(l.free)])),
    };
  }

  /**
   * Note a condition about a list, or bump the one already noted.
   *
   * Upsert rather than insert: the sweep runs every 60s, so a four-hour quota outage is one
   * condition seen ~240 times. What a reader wants is the board — what is true now, since when,
   * how persistent — not 240 rows to page through.
   *
   * `deliveredAt` is deliberately left alone. Whether this needs re-reporting is decided by
   * comparing it against `lastSeenAt` at read time; clearing it here would re-announce a standing
   * outage on every single sweep.
   *
   * Best-effort by construction: this is a note for a human, and failing to write one must never
   * take down the sweep that was doing the actual work.
   */
  private async recordListEvent(listId: string, kind: string, detail: string): Promise<void> {
    try {
      await this.prisma.taskListEvent.upsert({
        where: { listId_kind: { listId, kind } },
        create: { listId, kind, detail },
        update: { detail, lastSeenAt: new Date(), occurrences: { increment: 1 } },
      });
    } catch (e) {
      this.logger.warn(
        `could not record ${kind} on list ${listId}: ${e instanceof Error ? e.message : e}`,
      );
    }
  }

  /**
   * File a coordination task on every list that has gone quiet with work left in it.
   *
   * "Stalled" is deliberately the absence of activity rather than the presence of an error. A
   * wedged session still holding its task, a livelocked merge, a spent quota, a dependency that
   * will never complete — from outside they are indistinguishable, none of them raises anything,
   * and the auto-run sweep has nothing to say about any of them because none of their tasks is a
   * candidate. What they share is that work remained, nothing was running, and nothing had
   * started for a long time.
   *
   * The foreman is dispatched as an ordinary task, so it queues behind the same slots, obeys the
   * same quota and disk gates, and leaves the same audit trail as any other run. It is not a
   * process that watches the list; it is a run that happens once and ends, and if it dies the
   * condition simply still holds and the next sweep files another.
   */
  private async dispatchStalledListForemen(tick?: LoopTick): Promise<void> {
    // Anchored on `foreman_workspace_id IS NOT NULL`, which is highly selective — the scan is
    // proportional to the lists that opted in, not to the task table.
    const stalled = await this.prisma.$queryRaw<
      { id: string; ownerId: string; title: string; workspaceId: string; minutes: number }[]
    >`
      SELECT tl.id, tl.owner_id AS "ownerId", tl.title,
             tl.foreman_workspace_id AS "workspaceId", tl.foreman_stall_minutes AS "minutes"
      FROM task_list tl
      WHERE tl.foreman_workspace_id IS NOT NULL
        AND tl.foreman_stall_minutes IS NOT NULL
        AND tl.paused = false
        -- Old enough to have been able to stall: a list created a minute ago whose tasks are all
        -- still blocked is starting up, not stuck.
        AND tl.created_at < now() - make_interval(mins => tl.foreman_stall_minutes)
        -- Work actually remains.
        AND EXISTS (
          SELECT 1 FROM task t
          WHERE t.list_id = tl.id AND t.status NOT IN ('DONE'::task_status, 'CANCELLED'::task_status)
        )
        -- Nothing is being worked. TASK_OCCUPYING, not just RUNNING: a session parked at
        -- AWAITING_INPUT is idle but alive, and calling that a stall would file a foreman over a
        -- run that is merely waiting for a human.
        AND NOT EXISTS (
          SELECT 1 FROM task t JOIN session s ON s.task_id = t.id
          WHERE t.list_id = tl.id
            AND ${sessionHeldSql('s')}
        )
        -- Nothing has started recently either, so this is quiet rather than merely between runs.
        AND NOT EXISTS (
          SELECT 1 FROM task t JOIN session s ON s.task_id = t.id
          WHERE t.list_id = tl.id
            AND s.created_at > now() - make_interval(mins => tl.foreman_stall_minutes)
        )
        -- One coordinator at a time. A stall persists by definition, so without this the sweep
        -- would file a fresh foreman every minute for as long as it lasted — the same unbounded
        -- respawn the auto-run reconciler had to be given a brake for.
        AND NOT EXISTS (
          SELECT 1 FROM task t
          WHERE t.list_id = tl.id AND t.is_foreman = true
            AND t.status NOT IN ('DONE'::task_status, 'CANCELLED'::task_status)
        )`;
    tick?.handled(stalled.length);
    // How many foremen have already run for this stall, and when the last one did. "For this
    // stall" is anchored on the newest session of a NON-foreman task: anything a coordinator
    // actually got moving resets the count, so the escalation measures repeated failure to fix
    // rather than the list's age.
    const history = await this.foremanHistory(stalled.map((l) => l.id));
    const now = Date.now();
    let heldOff = 0;
    for (const list of stalled) {
      const prior = history.get(list.id);
      if (prior) {
        if (prior.count >= MAX_CONSECUTIVE_FOREMEN) {
          heldOff += 1;
          continue;
        }
        const since = now - prior.lastAt.getTime();
        if (since < FOREMAN_RETRY_BACKOFF_MS[prior.count - 1]) {
          heldOff += 1;
          continue;
        }
      }
      try {
        // One coordinator per list however many sweeps meet here: one per apiserver process, while a
        // takeover overlaps the sweep it replaces (realtime/control-plane-leader.ts). The scan above read
        // without a lock, so the open-foreman clause is asked again under the list's own transaction lock,
        // which only this filing takes and never waits for: a sweep that finds it taken leaves the list to
        // the one filing for it, and one that comes after reads that one's foreman.
        const task = await withTransactionRetry(this.prisma, async (tx) => {
          const [{ turn }] = await tx.$queryRaw<Array<{ turn: boolean }>>`
            SELECT pg_try_advisory_xact_lock(hashtextextended(${foremanLock(list.id)}, 0)) AS "turn"`;
          if (!turn) return null;
          const [{ open }] = await tx.$queryRaw<Array<{ open: boolean }>>`
            SELECT EXISTS (
              SELECT 1 FROM task t
              WHERE t.list_id = ${list.id}::uuid AND t.is_foreman = true
                AND t.status NOT IN ('DONE'::task_status, 'CANCELLED'::task_status)
            ) AS "open"`;
          if (open) return null;
          return tx.task.create({
            data: {
              title: `[FOREMAN] ${list.title} — stalled ${list.minutes} min`.slice(0, 200),
              description: this.buildForemanBrief(list.title, list.minutes),
              ownerId: list.ownerId,
              listId: list.id,
              assigneeId: list.workspaceId,
              isForeman: true,
              // A foreman produces a diagnosis and may coordinate several unrelated repairs; no
              // single repository command or independent verifier truthfully settles that work.
              // Keep the existing owner-review contract, but state it instead of consuming the
              // database's legacy EVIDENCE_JUDGMENT default invisibly.
              completionCriterion: 'EVIDENCE_JUDGMENT',
              completionCriterionOverrideReason:
                'A stalled-list foreman produces a cross-task diagnosis for the owner to review.',
              // Nothing gates this run but the stall that caused it; it has no prerequisites, and
              // the auto-run sweep only ever considers tasks that do.
              autoRunWhenReady: false,
              creatorType: CreatorType.USER,
              creatorId: list.ownerId,
            },
            select: { id: true },
          });
        }, this.transientWriteRetry('tasks.dispatchStalledListForemen'));
        if (!task) continue;
        // Same failure window as verification filing: the Task committed before execute(), and a
        // failed dispatch has no session event that could otherwise reveal the new list row.
        this.publishKnownTaskRows(list.ownerId, [task.id]);
        // As with a filed verification: this task was created in order to be run, once.
        await this.execute(
          list.ownerId,
          task.id,
          undefined,
          TASK_RUN_TRIGGER.firstRun(task.id, await this.dispatchEpochOf(task.id)),
        );
        this.logger.log(`foreman dispatched for stalled list ${list.id} (task ${task.id})`);
        // The id is encoded where it becomes prose. This detail is stored and replayed to agents
        // — `describeList` prints it verbatim beside the list's own base62 id — and
        // `PublicIdInterceptor` rewrites response *fields* only, so a raw uuid here is the one
        // part of the note nobody can hand back to `task_get`. The dispatch above, the log line
        // and the list this is filed under stay uuids: those are lookups, not text.
        await this.recordListEvent(
          list.id,
          'foreman_filed',
          `Stalled for about ${list.minutes} min; coordinating task ${uuidToBase62(task.id)} was dispatched automatically to diagnose it`,
        );
      } catch (e) {
        this.logger.warn(
          `foreman dispatch for list ${list.id} failed: ${e instanceof Error ? e.message : e}`,
        );
      }
    }
    if (heldOff > 0) {
      this.logger.log(
        `foreman: ${heldOff} stalled list(s) held — a previous coordinator did not clear the stall`,
      );
    }
  }

  /**
   * For each of these lists: how many foremen have run since anything else did, and when the
   * newest of them was filed.
   *
   * A foreman that ran and left the list still stalled is evidence the next one will too, so the
   * count drives an escalating hold rather than a fixed one. Anchoring on the newest session of a
   * non-foreman task is what makes it self-resetting: the moment real work runs again the list is
   * no longer failing to recover, and the next stall starts from the first backoff step.
   */
  private async foremanHistory(
    listIds: string[],
  ): Promise<Map<string, { count: number; lastAt: Date }>> {
    const out = new Map<string, { count: number; lastAt: Date }>();
    if (listIds.length === 0) return out;
    const rows = await this.prisma.$queryRaw<{ listId: string; count: bigint; lastAt: Date }[]>`
      SELECT ft.list_id AS "listId", count(*) AS "count", max(ft.created_at) AS "lastAt"
      FROM task ft
      WHERE ft.is_foreman = true
        AND ft.list_id = ANY(${listIds}::uuid[])
        AND ft.created_at > COALESCE(
          (SELECT max(s.created_at)
             FROM task wt JOIN session s ON s.task_id = wt.id
            WHERE wt.list_id = ft.list_id AND wt.is_foreman = false),
          '-infinity'::timestamp)
      GROUP BY ft.list_id`;
    for (const row of rows) out.set(row.listId, { count: Number(row.count), lastAt: row.lastAt });
    return out;
  }

  /**
   * The foreman's brief. Self-contained on purpose: it is read by an agent with no memory of the
   * list, and it names the tools rather than the conclusion — what stalled a list is exactly what
   * nobody knew in advance, so instructing it to "resume the downloads" would be guessing on its
   * behalf.
   */
  private buildForemanBrief(title: string, minutes: number): string {
    return (
      `Task list “${title}” has been stalled for about ${minutes} min: it still has unfinished tasks, but none of them is running and no new run has been started.\n\n` +
      `Diagnose why and deal with it, then end this run. This is a one-off coordinating task: do not keep running or polling.\n\n` +
      `Suggested order:\n` +
      `1. Use tasklist_get / task_list to see how the list's tasks are spread across statuses and find the layer where they are stuck. ` +
      `**Read failuresByCause first**: it sorts the failures that have happened by "what actually broke" (quota / infrastructure / ` +
      `contentFilter / unattributed). Not one of these is fixed by changing the instructions — read the attribution first, then decide which lever to pull; ` +
      `do not start by suspecting the prompt is badly written.\n` +
      `2. Common causes: a prerequisite that will never finish, an assigned workspace with no runner bound, an exhausted provider quota, disk below the floor, a session from the last run still holding the task while making no progress.\n` +
      `3. Whatever can be fixed at the list's policy level (concurrency cap, pause, instructions), adjust directly; whatever needs a task or a dependency changed, handle with task_update / the dependency tools. A verification task is not a run's to edit, and neither is what settles another task (its completion criterion, acceptance command or criteria, completion policy, or the project criterion it serves): report either as in step 4.\n` +
      `4. If the cause lies outside the system (for example a person has to clean up disk, sign in again or top up quota), write the conclusion and the manual action needed with task_comment.\n\n` +
      `When you are done, submit an evidence envelope of your judgment and the changes you made with task_evidence_submit (claim / criterion / checks / gaps; `
      + `at least one check has to resolve to a row under this task's sessions). Do not use a comment in place of evidence, and do not write ` +
      `status=DONE: this task's status is derived from the completionCriterion it declares.`
    );
  }

  /**
   * Of these sweep candidates, the ones whose current moment's request (`dep:<task>:<epoch>`) is BOUND
   * to a single-run CREATE plan that dispatch will carry out AS BOUND — mapped, by task id, to the
   * engine and credential that plan creates its run on (null each: resolved at create, as the task's
   * own unpinned fields are).
   *
   * The same rule abandonStaleCreatePlan applies, read without a lease: a plan whose pins still match
   * the task is kept, and so is one whose Session exists. A stale plan with no Session is absent here,
   * because dispatch will plan afresh from the task's current pins — which is what the gates judge
   * for every task not in this map. Without a lease the read can be overtaken by a concurrent
   * delivery; the next sweep reads it again, and dispatch itself decides under the lease.
   */
  private async boundPlansInForce(
    rows: Array<{ id: string; ownerId: string; dispatchEpoch: bigint | null }>,
    starts: ReadonlyMap<string, TaskMachineStart>,
  ): Promise<Map<string, { engine: string | null; provider: string | null }>> {
    const inForce = new Map<string, { engine: string | null; provider: string | null }>();
    if (rows.length === 0) return inForce;
    const receipts = await this.prisma.$queryRaw<Array<{ ownerId: string; target: unknown }>>(Prisma.sql`
      SELECT r."owner_id"::text AS "ownerId", r."target"
        FROM "task_run_request" r
        JOIN unnest(${rows.map((t) => t.ownerId)}::uuid[], ${rows.map((t) =>
          TASK_RUN_TRIGGER.dependency(t.id, t.dispatchEpoch ?? 0n))}::text[]) AS c(owner_id, token)
          ON r."owner_id" = c.owner_id AND r."request_token" = c.token
       WHERE r."action_kind" = ${TASK_RUN_ACTION.execute}
         AND r."status" = 'BOUND'`);
    const plans = new Map<string, TaskRunExecuteTarget>();
    for (const receipt of receipts) {
      const run = readExecuteTarget(receipt.target);
      if (run && run.plan.kind === 'CREATE') plans.set(run.taskId, run);
    }
    if (plans.size === 0) return inForce;
    const tasks = await this.prisma.task.findMany({
      where: { id: { in: [...plans.keys()] } },
      select: {
        id: true, ownerId: true, engine: true, provider: true, model: true,
        assignee: { select: { id: true, ...taskBindingSelect(true) } },
      },
    });
    const sessionOf = new Map(
      (
        await this.prisma.session.findMany({
          where: { id: { in: [...plans.values()].map((p) => p.plan.sessionId) } },
          select: { id: true, ownerId: true, taskId: true },
        })
      ).map((s) => [s.id, s]),
    );
    for (const task of tasks) {
      const run = plans.get(task.id)!;
      // readOwnRun's test, on the batch read.
      const own = sessionOf.get(run.plan.sessionId);
      const created = own != null && own.ownerId === task.ownerId && (own.taskId == null || own.taskId === task.id);
      if (!created && staleCreatePlan(run, task, starts.get(task.id))) continue;
      inForce.set(task.id, {
        engine: run.fromVersion ? taskRunEngine(run, task) : run.engine,
        provider: run.provider,
      });
    }
    return inForce;
  }

  /**
   * The engine and the credential each task's next fresh run would be created on, as dispatch plans it
   * — what the sweep's quota gate judges, so that it holds back the quota a run will spend and not
   * another (docs/model-routing-design.md §6, docs/provider-engine-contract.md §4.5). The routed pair
   * when the task's account has smart selection on and routing applies; otherwise the task's pins, else
   * the Agent's seed (the project's last interactive session, migration 0088), which `sessions.create`
   * falls back to — resolved as `sessions.create` resolves them (routeEnvironment).
   *
   * The pins and the switch ride on the scan that found the candidates — on wherever the
   * account's switch is (common/model-routing-switch.ts; there is no per-Agent switch). Routing is planned only
   * there: anywhere else a route is never applied, so it could not move the engine. A route that cannot
   * be worked out leaves the run on the pins, exactly as dispatch does (routeFreshRun).
   */
  private async dispatchEngines(
    candidates: Array<{
      id: string;
      ownerId: string;
      workspaceId: string;
      runnerId: string | null;
      taskEngine?: string | null;
      taskProvider?: string | null;
      modelRouting?: boolean | null;
    }>,
    /** Bound plans dispatch will carry out as bound, by task id (boundPlansInForce): their pair is judged instead. */
    inForce: ReadonlyMap<string, { engine: string | null; provider: string | null }> = new Map(),
    starts: ReadonlyMap<string, TaskMachineStart> = new Map(),
  ): Promise<Map<string, DispatchCredential>> {
    const engines = new Map<string, DispatchCredential>();
    if (candidates.length === 0) return engines;
    if (multiMachineReads()) {
      for (const c of candidates) {
        const start = starts.get(c.id);
        // On a hard refusal there is no winning pair. Use the first AUTO runner for the diagnostic gates.
        const seed = start?.columns ?? (c.runnerId
          ? await taskRunSeed(this.prisma, c.id, c.workspaceId, { runnerId: c.runnerId, env: {} })
          : DEFAULT_AGENT_PROVIDER);
        const pins = inForce.get(c.id) ?? {
          engine: start ? null : c.taskEngine ?? null, provider: start ? null : c.taskProvider ?? null,
        };
        engines.set(c.id, dispatchCredentialOf(pins, seed));
      }
      return engines;
    }
    // One batched lookup for the whole sweep rather than one per row.
    const seeds = await lastProviderByWorkspace(this.prisma, candidates.map((c) => c.workspaceId));
    // A project's task runs on its coordinator's pair before the workspace's (start-anchor.ts).
    const anchors = await taskRunAnchors(this.prisma, candidates.map((c) => c.id));
    const taskIds = [...new Set(
      candidates.filter((c) => c.modelRouting === true && c.runnerId).map((c) => c.id),
    )];
    const tasks = new Map<string, TaskRouteSubject>();
    for (let offset = 0; offset < taskIds.length; offset += TASK_ID_QUERY_CHUNK) {
      const chunk = await this.prisma.task.findMany({
        where: { id: { in: taskIds.slice(offset, offset + TASK_ID_QUERY_CHUNK) } },
        select: {
          id: true, engine: true, provider: true, model: true, modelHint: true, modelHintReason: true,
          completionCriterion: true, acceptanceCommand: true, verifiesTaskId: true, isForeman: true,
        },
      });
      for (const task of chunk) tasks.set(task.id, task);
    }
    // One set of route reads per account, as a bulk Run shares them (§8.2).
    const reads = new Map<string, TaskRouteReads>();
    for (const c of candidates) {
      const task = tasks.get(c.id);
      const bound = inForce.get(c.id);
      let credential = dispatchCredentialOf(
        bound ?? { engine: c.taskEngine ?? null, provider: c.taskProvider ?? null },
        anchors.get(c.id) ?? seeds.get(c.workspaceId) ?? DEFAULT_AGENT_PROVIDER,
      );
      // A bound plan was routed (or not) when it was bound, and is carried out with what it names.
      if (task && c.runnerId && !bound) {
        if (!reads.has(c.ownerId)) reads.set(c.ownerId, taskRouteReads(this.prisma, c.ownerId, this.now()));
        const route = routeOfPlan(await this.routeFreshRun(
          reads.get(c.ownerId)!, task, { id: c.workspaceId, runnerId: c.runnerId }, '',
        ));
        // The routed engine and the credential it runs on: the baseline's, or that engine's own sign-in.
        if (route?.applied && route.provider) {
          credential = {
            provider: route.provider,
            login: route.provider === route.engine && isAccountEngine(route.provider),
          };
        }
      }
      engines.set(c.id, credential);
    }
    return engines;
  }

  /**
   * Of these tasks, which have an exhausted account quota to spend right now — mapped, by task id,
   * to the moment it frees up. Dispatching against one is pointless: the run dies on arrival with
   * the provider's own "usage limit" error, so the only effect is a failed session per sweep until
   * the window resets (a weekly limit means days of them).
   *
   * `assignee` is the engine and credential the run would be created on (dispatchEngines). A run on a
   * key spends the key's own quota, which no runner reports: it is never held here, and an API key is
   * never blind (docs/provider-engine-contract.md §4.5) — the slug of a key is in no runner's snapshot,
   * so judged like a sign-in it read as a quota nobody reports, and every usage-limit failure damped it.
   * A key holding a Claude subscription token is the exception: it has the subscription's windows and
   * prints its "hit your … limit" like a sign-in, so with nothing reporting them it is blind.
   *
   * The quota is the one the task's run would spend: its runner's for its provider, because one
   * runner can host workspaces on several runtimes and only some of their quotas may be spent — and
   * for Codex or Claude that runner's account its workspace runs on (runAccount), because one runner
   * can hold several accounts and only some of theirs may be spent. A task whose quota reports no
   * exhausted window, or an exhausted one with no reset time, is absent from `blocked`.
   *
   * An account pool's slug is in no runner's snapshot: its quota is its members', read the way the
   * claim reads them (QueueService.accountPoolResumesAt). Room on any member keeps the task out of
   * both, every member spent blocks it until the first of them resets, and a pool that reports
   * nothing to go by is blind like any other quota nobody reports.
   *
   * `blind` names the tasks this gate has *no quota data for at all*, which is a different
   * thing from "not blocked" and must not be confused with it: for a reported-and-healthy
   * quota, dispatching immediately after a usage-limit failure is right (the window reset),
   * while doing the same with no snapshot to go on is what produces the respawn loop
   * QUOTA_BLIND_RETRY_BACKOFF_MS exists to damp.
   */
  private async quotaGate(
    tasks: Array<{
      id: string;
      ownerId: string;
      model?: string | null;
      assignee: { provider: string; login?: boolean; runnerId: string | null; workspaceId: string; machine?: SeedMachine } | null;
    }>,
  ): Promise<{ blocked: Map<string, Date>; blind: Set<string> }> {
    const runnerIds = [
      ...new Set(
        tasks.map((t) => t.assignee?.runnerId).filter((id): id is string => typeof id === 'string'),
      ),
    ];
    const blocked = new Map<string, Date>();
    const blind = new Set<string>();
    if (runnerIds.length === 0) return { blocked, blind };
    const runners = await this.prisma.runner.findMany({
      where: { id: { in: runnerIds } },
      select: { id: true, planUsage: true, engines: true, defaultRemoved: true, accountPauses: true, runtimeDefaultModels: true },
    });
    const runnerById = new Map(runners.map((r) => [r.id, r]));
    // Which Codex or Claude account a run spends is its workspace's to say, so only those tasks' are
    // read.
    const accountWorkspaceIds = [
      ...new Set(
        tasks.flatMap((t) =>
          t.assignee?.runnerId && accountEnvVar(t.assignee.provider) ? [t.assignee.workspaceId] : [],
        ),
      ),
    ];
    const workspaceById = new Map(
      accountWorkspaceIds.length === 0
        ? []
        : (
            await this.prisma.workspace.findMany({
              where: { id: { in: accountWorkspaceIds } },
              select: {
                id: true, env: true, model: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true,
                cursorAccount: true,
              },
            })
          ).map((w) => [w.id, w]),
    );
    const now = this.now();
    // One pool read per owner's slug per pass, and one key read: null for a slug that is no key.
    const pools = new Map<string, Date | null>();
    const keys = new Map<string, { subscription: boolean } | null>();
    for (const t of tasks) {
      const assignee = t.assignee;
      if (!assignee?.runnerId) continue;
      const poolKey = `${t.ownerId}:${assignee.provider}`;
      if (this.queue && !pools.has(poolKey)) {
        pools.set(poolKey, await this.queue.accountPoolResumesAt(t.ownerId, assignee.provider, now));
      }
      const poolResumesAt = pools.get(poolKey);
      if (poolResumesAt) {
        if (poolResumesAt > now) blocked.set(t.id, poolResumesAt);
        continue;
      }
      // What the runner reports is its own sign-ins' quota. A run on a key spends the key's own, which
      // no runner sees: it is never held by the runner's numbers (docs/provider-engine-contract.md
      // §4.5). An API key is not blind for the want of them either: it is metered per token and has no
      // window to run out. A Claude subscription token has the subscription's, and hits them like a
      // sign-in does, so it is blind: a usage limit it hits holds the task off the way one on a sign-in
      // nobody reports does (QUOTA_BLIND_RETRY_BACKOFF_MS), rather than the sweep re-dispatching it
      // every minute until the window resets. Asked only of a credential that is no sign-in and no pool
      // with something to go by — a pool that reports nothing stays blind, as it always was.
      if (assignee.login === false) {
        const key = `${t.ownerId}:${assignee.provider}`;
        if (!keys.has(key)) keys.set(key, await this.keyQuota(t.ownerId, assignee.provider));
        const quota = keys.get(key);
        if (quota) {
          if (quota.subscription) blind.add(t.id);
          continue;
        }
      }
      // Automatic's pick skips an account health set aside, as sessions.create's does (§7.6 of
      // docs/routing-account-health-design.md), so that is the quota the run would spend.
      const reported = runnerById.get(assignee.runnerId);
      const runner = reported ? await withAccountHealth(this.prisma, t.ownerId, assignee.runnerId, reported, now) : reported;
      // Antigravity's quota travels with its engine health, and is weighed with the rest here.
      const usage = withEnginePlanUsage(
        runner?.planUsage as unknown as PlanUsage | null | undefined,
        sanitizeRunnerEngines(runner?.engines),
      );
      const base = workspaceById.get(assignee.workspaceId);
      const workspace = base && assignee.machine ? { ...base, env: assignee.machine.env } : base;
      // A task on an engine that keeps accounts, on a workspace that leaves the account to Orbit, gets
      // its session started on the runner's account whose quota resets soonest (automaticAccount), so
      // that is the quota it waits on — and with Default removed from Orbit, the account dispatch runs it
      // on instead (runAccount).
      const engine = isAccountEngine(assignee.provider) ? assignee.provider : null;
      const automatic = engine ? automaticAccount(engine, workspace, runner, now) : null;
      const account = runAccount(
        assignee.provider,
        workspace?.env,
        workspace && engine ? { ...workspace, [ACCOUNT_CHOICE[engine]]: automatic ?? workspace[ACCOUNT_CHOICE[engine]] } : workspace,
        runner,
        now,
      );
      if (!planUsageReported(usage, assignee.provider, account)) blind.add(t.id);
      const model = t.model ?? workspace?.model ?? sanitizeRuntimeDefaultModels(reported?.runtimeDefaultModels)?.antigravity ?? null;
      const until = planUsageBlockedUntil(usage, assignee.provider, now, account, model);
      if (until) blocked.set(t.id, until);
    }
    return { blocked, blind };
  }

  /**
   * The sweep's candidates, in the order it offers them slots, each with the engine and credential its
   * run would be created on (dispatchEngines over boundPlansInForce) and the facts its disk and clone
   * holds read. The sweep reads every candidate; the hold read (signInHolds) reads the same two scans
   * narrowed by `scope`, a predicate on the task row `t`, so the two judge one candidate set.
   */
  private async autoRunCandidates(scope?: Prisma.Sql) {
    // Nothing at all without a scope, so the sweep's statements stay exactly what they were.
    const narrowed = scope ? Prisma.sql` AND ${scope}` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        ownerId: string;
        workspaceId: string;
        runnerId: string | null;
        freeBytes: bigint | null;
        minFreeDiskMb: number | null;
        cloneHeld: boolean;
        listId: string | null;
        dispatchEpoch: bigint | null;
        priority: number;
        projectId: string | null;
        taskEngine: string | null;
        taskProvider: string | null;
        modelRouting: boolean | null;
      }[]
    >`
      SELECT t.id, t.owner_id AS "ownerId", t.assignee_id AS "workspaceId", m.runner_id AS "runnerId",
             m.work_dir_free_bytes AS "freeBytes", r.min_free_disk_mb AS "minFreeDiskMb",
             NOT ${Prisma.raw(taskMachineExistsSql('t.assignee_id', true))} AS "cloneHeld",
             t.list_id AS "listId", e.epoch AS "dispatchEpoch", t.priority AS "priority",
             t.project_id AS "projectId", t.engine AS "taskEngine", t.provider AS "taskProvider",
             ${modelRoutingEnabledSql('t.owner_id')} AS "modelRouting"
      FROM task t
      ${taskMachineJoinSql(Prisma.sql`t.assignee_id`)}
      LEFT JOIN runner r ON r.id = m.runner_id
      -- 0137's dispatch epoch, joined here because it NAMES this sweep's dispatch and fences it:
      -- two passes over the same moment are one request and derive the same Session id, and a pass
      -- whose moment has been overtaken between this scan and the dispatch is told so rather than
      -- starting work for it. Read in the SAME statement as the predicate below, so the epoch is
      -- the one every clause of AUTO_RUN_READY_SQL was evaluated against — a snapshot, not two.
      -- Riding on this scan rather than a second round trip.
      LEFT JOIN task_dispatch_epoch e ON e.task_id = t.id
      WHERE ${AUTO_RUN_READY_SQL()}${narrowed}`;
    // The sweep's SECOND candidate set, merged into the first rather than dispatched on its own:
    // a coordinated project's tasks that depend on NOTHING. The two scans cannot select the same
    // task — one requires an edge and the other requires none — so this is a union, not a race.
    //
    // Merged HERE, before the gates below, because those gates are the sweep's and not the
    // dependency scan's: the quota gate, the failure backoff, the disk floor, the materialisation
    // budget and the dispatch epoch fence each answer a question about starting a run, and a
    // second starter that reached `execute` around them would be a second set of rules to keep in
    // step. Riding this scan is also why the service still owns ONE timer rather than two: a
    // second one is how this reconciler once ran twice a minute (see onModuleInit).
    //
    // The candidate predicate is PROJECT_INDEPENDENT_READY_SQL unchanged, which is the predicate
    // the completion edge's release already applies (dispatchIndependentSiblingsOf). One clock and
    // one completion reaching the same tasks is fine; two spellings of "may this task start on its
    // own" is how they come to disagree, and the flags they read are on the task itself.
    //
    // The project join is both the gate and the entry point. Whether the project moves by itself is
    // the switch — started by its owner and not paused (projectMovesSql); it was the Automatic
    // setting while that doubled as the project's on switch — and it is also the only
    // SELECTIVE thing this scan has, standing where AUTO_RUN_READY_SQL puts its dependency anchor: a
    // candidate has to belong to one of the few projects that move, rather than be any OPEN task in
    // the deployment. The condition is on the project row (77 of them on 2026-09-29), so the plan is
    // the one it was: filter the projects, then reach each one's tasks through
    // `task_project_id_idx`. Selective only while those projects are small: on 2026-09-29 one of
    // them held 109,878 of the deployment's 112k tasks, and this scan reads its ~82k OPEN auto-run
    // tasks to find the ~55 with no edge (0.7–1.4s, through `task_project_id_idx`).
    //
    // Once that project was paused (2026-10-08) the planner stopped entering through the projects at
    // all: the gate is on another table, so it cannot know the 109k rows behind the one paused project
    // are the ones the join removes, and it read every OPEN task and joined afterwards (2026-11-19: a
    // sequential scan of all 32,829 pages, 105 ms, every pass). `t.project_id = ANY(...)` hands it the
    // moving projects as the task's own predicate, so it enters through `task_project_id_idx` again
    // (4,502 buffers, 29 ms, the same rows). The join below stays the gate; this only narrows, in the
    // same statement and so the same snapshot.
    //
    // The project's budget is counted ONCE per sweep, for every project together (`occupied`), and
    // not per candidate row. As a correlated subquery beside `rank` it was evaluated once for each
    // row the window emitted, re-counting the same project every time — measured 2026-09-29: 53
    // candidates of that one project, 294ms a count, 15.6s of a 16.3s statement. Entered through
    // the few sessions that occupy anything and grouped by project it is one pass of ~6ms, and it
    // is MATERIALIZED so that "once" is the statement's shape rather than the planner's choice.
    // The same count per project in the same snapshot, so the same rows; a project nothing occupies
    // has no `occupied` row, which is the zero the subquery counted.
    //
    // `project.status` is read by both predicates rather than by this join — through
    // projectNotCancelledSql, the clause every door applies — so the two scans cannot fork on it.
    rows.push(...(await this.prisma.$queryRaw<typeof rows>`
      -- Counted exactly as every other door counts it (PROJECT_OCCUPIED_SQL): a slot is held by an
      -- OUTSTANDING task that a work session carries — a turn queued or running, or a session parked
      -- with something that will wake it. So the parked AWAITING_INPUT run of a task that has just
      -- finished does not fill the budget it was released into, and neither does a session parked
      -- with nothing to wake it, waiting for a person or INTERRUPTED by one.
      WITH occupied AS MATERIALIZED (${PROJECT_OCCUPIED_SQL})
      SELECT c.id, c.owner_id AS "ownerId", c.assignee_id AS "workspaceId", m.runner_id AS "runnerId",
             m.work_dir_free_bytes AS "freeBytes", r.min_free_disk_mb AS "minFreeDiskMb",
             NOT ${Prisma.raw(taskMachineExistsSql('c.assignee_id', true))} AS "cloneHeld",
             c.list_id AS "listId", e.epoch AS "dispatchEpoch", c.priority AS "priority",
             c.project_id AS "projectId", c.engine AS "taskEngine", c.provider AS "taskProvider",
             ${modelRoutingEnabledSql('c.owner_id')} AS "modelRouting"
      FROM (
        SELECT t.id, t.owner_id, t.assignee_id, t.list_id, t.created_at, t.priority, t.project_id,
               t.engine, t.provider,
               -- The project's own budget, so this scan offers no project more than it has room
               -- for; the loop below spends that same budget across both candidate sets
               -- (projectBudgetSpent), and takeBudget the RUNNER's cap and a paused list's. Ranked
               -- by priority and then oldest first, so a project with more ready tasks than room
               -- releases the one it raised, and among equals the one that has waited longest —
               -- which, with nothing raised, is the whole of the order, exactly as it was.
               row_number() OVER (
                 PARTITION BY t.project_id ORDER BY t.priority DESC, t.created_at, t.id
               ) AS "rank",
               p.max_concurrent_tasks - COALESCE(occupied."tasks", 0) AS "free"
          FROM task t
          JOIN project p ON p.id = t.project_id AND ${Prisma.raw(projectMovesSql('p'))}
          LEFT JOIN occupied ON occupied.project_id = p.id
         WHERE t.project_id = ANY(ARRAY(SELECT mp.id FROM project mp WHERE ${Prisma.raw(projectMovesSql('mp'))}))
           AND ${PROJECT_INDEPENDENT_READY_SQL()}${narrowed}
      ) c
      ${taskMachineJoinSql(Prisma.sql`c.assignee_id`)}
      LEFT JOIN runner r ON r.id = m.runner_id
      LEFT JOIN task_dispatch_epoch e ON e.task_id = c.id
      WHERE c."rank" <= c."free"
      ORDER BY c.created_at, c.id
      LIMIT ${INDEPENDENT_DISPATCH_MAX_PER_SWEEP}`));
    if (rows.length === 0) return [];
    // The engine each run would be created on, as dispatch plans it (dispatchEngines): the quota
    // gate below judges that engine's quota and no other. Only the READY tasks reach here, so this
    // stays proportional to the work, like the filter above.
    //
    // Except where this moment's request already has a bound plan that dispatch will carry out as
    // bound (boundPlansInForce): then it is that plan's engine and credential, so the holds below
    // judge the run that will be attempted and not one that will not.
    const starts = await this.sweepMachineStarts(rows);
    const engines = await this.dispatchEngines(rows, await this.boundPlansInForce(rows, starts), starts);
    // Re-nest into the shape the quota gate and the dispatch loop below read. The join above
    // can only match (the predicate requires an assignee with a runner), so assignee is never
    // null here — unlike the Prisma `select` this replaced, which typed it as nullable.
    //
    // In the order the loop below offers slots: each list's candidates re-dealt by priority over
    // the positions the two scans gave that list, everything else where the scans put it. The
    // dependency scan states no ORDER BY, so "where the scan put it" is the plan's order — the one
    // this loop has always consumed, and kept exactly while nothing is raised (orderWithinLists).
    return orderWithinLists(rows).map((row) => ({
      id: row.id,
      ownerId: row.ownerId,
      model: starts.get(row.id)?.columns.model,
      assignee: {
        provider: engines.get(row.id)!.provider,
        login: engines.get(row.id)!.login,
        runnerId: starts.get(row.id)?.runnerId ?? row.runnerId,
        machine: starts.get(row.id)?.seedMachine,
        workspaceId: row.workspaceId,
      },
      diskShort: starts.get(row.id)?.diskShort ?? diskBelowFloor(row.freeBytes, row.minFreeDiskMb),
      // A GitHub workspace whose clone is not READY (docs/github-workspace-design.md §6): no run starts on it.
      cloneHeld: row.cloneHeld,
      listId: row.listId,
      projectId: row.projectId,
      // Read here so the dispatch below can prove it is still acting on this row. Scheduling a
      // previously unscheduled task is the commonest way for this scan to be overtaken, and it is
      // one of the transitions that advances this counter — so is the task reopening, and so is any
      // prerequisite's status moving. One number, compared once, rather than a value per fact.
      dispatchEpoch: row.dispatchEpoch ?? 0n,
    }));
  }

  /**
   * Of these tasks, the ones whose run would start on an engine's own sign-in that their runner reports
   * signed out — mapped, by task id, to how the hold names it (`Claude Code on runner "mac"`). The run
   * would never be created: sessions.create refuses it with EngineSignedOutConflict, which the sweep
   * logged as a warning per task per pass for as long as nobody signed in (2026-11-17: 308 in 2.5 hours
   * for two tasks).
   *
   * Judged by the preflight itself (signedOutEngineRefusal), on the facts it reads — the runner's
   * heartbeat `engines`, its accounts, its liveness — and for the account the run would use, picked the
   * way quotaGate and sessions.create pick it (automaticAccount). Everything the preflight lets through
   * is let through here: an offline runner, an `unknown` probe, an engine not installed, a credential the
   * workspace's env brings. A run on a key or a pool (`login` false) brings its own credential and is
   * never held.
   */
  private async signedOutGate(
    tasks: Array<{
      id: string;
      assignee: { provider: string; login?: boolean; runnerId: string | null; workspaceId: string; machine?: SeedMachine } | null;
    }>,
  ): Promise<Map<string, SignInHold>> {
    const held = new Map<string, SignInHold>();
    const judged = tasks.filter((t) => t.assignee?.login === true && t.assignee.runnerId);
    if (judged.length === 0) return held;
    const runners = await this.prisma.runner.findMany({
      where: { id: { in: [...new Set(judged.map((t) => t.assignee!.runnerId!))] } },
      select: {
        id: true, ownerId: true, name: true, displayName: true, status: true, ...RUNNER_BEATS, engines: true, accountNames: true,
        accountPauses: true, defaultRemoved: true, planUsage: true, capabilities: true,
      },
    });
    const runnerById = new Map(runners.map((r) => [r.id, r]));
    const workspaceById = new Map(
      (
        await this.prisma.workspace.findMany({
          where: { id: { in: [...new Set(judged.map((t) => t.assignee!.workspaceId))] } },
          select: {
            id: true, env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true,
            cursorAccount: true,
          },
        })
      ).map((w) => [w.id, w]),
    );
    const now = this.now();
    for (const t of judged) {
      const { provider, runnerId, workspaceId } = t.assignee!;
      const reported = runnerById.get(runnerId!);
      const base = workspaceById.get(workspaceId);
      const workspace = base && t.assignee!.machine ? { ...base, env: t.assignee!.machine.env } : base;
      if (!reported || !workspace || !isAccountEngine(provider)) continue;
      // The account sessions.create would pick: Automatic skips one account health set aside (§7.6).
      const runner = await withAccountHealth(this.prisma, reported.ownerId, runnerId, reported, now);
      const automatic = automaticAccount(provider, workspace, runner, now);
      const refusal = signedOutEngineRefusal({
        runtime: provider,
        bringsOwnCredentials: false,
        workspaceEnv: workspace.env,
        accounts: automatic ? { ...workspace, [ACCOUNT_CHOICE[provider]]: automatic } : workspace,
        runner,
        nowMs: now.getTime(),
      });
      if (refusal) {
        held.set(t.id, {
          kind: 'ENGINE_SIGNED_OUT',
          engine: provider,
          engineLabel: ENGINE_LABELS[provider],
          runnerId: runner.id,
          runnerName: runner.displayName || runner.name,
        });
      }
    }
    return held;
  }

  /**
   * Of the owner's tasks that `scope` names (a predicate on the task row `t`), the ones the auto-run
   * sweep holds right now because their engine is signed out on their runner — mapped, by task id, to
   * the hold. The sweep's own rule, not a copy of it: the same candidate scans (autoRunCandidates), the
   * same gates (quotaGate, signedOutGate), and the same order the sweep's loop asks them in, so a task
   * that a spent quota, a disk below the floor or a clone not ready holds first is not reported here,
   * exactly as the sweep counts it under that hold instead. Lifts on the read after the runner's next
   * heartbeat reports the engine signed in, as the sweep's hold does.
   *
   * What the task read (`hold`) and the project's Needs you (`signIns`) say. A decoration on both: a
   * failure reads as no hold, logged, never as a failed read.
   */
  async signInHolds(ownerId: string, scope: Prisma.Sql): Promise<Map<string, SignInHold>> {
    try {
      const ready = await this.autoRunCandidates(Prisma.sql`t.owner_id = ${ownerId}::uuid AND ${scope}`);
      if (ready.length === 0) return new Map();
      const [{ blocked }, signedOut] = await Promise.all([this.quotaGate(ready), this.signedOutGate(ready)]);
      const held = new Map<string, SignInHold>();
      for (const t of ready) {
        if (blocked.has(t.id) || t.diskShort || t.cloneHeld) continue;
        const hold = signedOut.get(t.id);
        if (hold) held.set(t.id, hold);
      }
      return held;
    } catch (e) {
      this.logger.warn(`sign-in holds not read: ${(e as Error)?.message ?? e}`);
      return new Map();
    }
  }

  /**
   * The key `slug` names for `ownerId`, as the quota gate weighs it: whether it holds a Claude
   * subscription token, or null when the slug is no key of theirs. The compatibility table's own
   * judgment (keyCredential, shared providerEngines.ts), which needs the key decrypted — so it is
   * decrypted only for a key on Anthropic's protocol, the one protocol a subscription token runs on.
   */
  private async keyQuota(ownerId: string, slug: string): Promise<{ subscription: boolean } | null> {
    // The LANDING provider's row is a compatibility fence, not a key (0436): it must never be
    // decrypted or read as an account's credential by the quota gate.
    if (slug === LANDING_PROVIDER_SLUG) return null;
    const row = await this.prisma.modelProvider.findFirst({
      where: { slug, OR: [{ ownerId }, { ownerId: null }] },
      select: { runtime: true, baseUrl: true, apiKeyEnc: true, presetSlug: true },
    });
    if (!row) return null;
    if (keyDialect(row.runtime) !== 'anthropic') return { subscription: false };
    const credential = keyCredential(row);
    return { subscription: credential.kind === 'key' && credential.subscriptionToken };
  }

  /**
   * Of `taskIds`, which must NOT be auto-run right now because their previous runs failed:
   * either the task is still inside the backoff window for its failure count, or it has
   * burned through MAX_AUTO_RUN_FAILURES and is left for a human. Counting every FAILED
   * session of the task is deliberate — a task that ever ran to completion is DONE, not a
   * reconciler candidate, so for an OPEN auto-run task these failures are its run history.
   * Tasks with no failed run are absent from the result and dispatch immediately.
   *
   * Runs killed by an exhausted provider quota are excluded from that budget: they carry no
   * evidence that anything is wrong with the task, so letting them spend it would leave a fleet
   * permanently un-runnable after one quota outage — exactly the tasks that should pick
   * themselves back up once the window resets.
   *
   * `quotaBlindTaskIds` are the ones whose quota nothing reports a snapshot of to judge by: a
   * sign-in its runner reports nothing for, a pool with nothing to go by, or a key holding a Claude
   * subscription token (quotaGate).
   * Only those get the flat QUOTA_BLIND_RETRY_BACKOFF_MS hold after a usage-limit failure. A task
   * whose runner *does* report a healthy quota is dispatched at once instead: that report is
   * positive evidence the window reset, and delaying it would be the very "un-runnable fleet"
   * this exemption exists to prevent.
   *
   * `countUnrequestedEnds` is the retry policy's question (autoRunRetryDecisions), not the
   * dispatch's: it also counts the runs released without a failure and without anybody asking (no
   * end reason, not for the work being finished: a cancel with no reason, an engine that exited by
   * itself), which that policy retries like failed ones and so has to count like them. A task reaching a new moment any
   * other way has never had a cancelled run held against it, and still does not.
   */
  private async autoRunHoldOff(
    taskIds: string[],
    quotaBlindTaskIds: ReadonlySet<string>,
    { countUnrequestedEnds = false, orbitFaults }: {
      countUnrequestedEnds?: boolean;
      /** Filled with the tasks held for failures not their own (harness-fault-hold.ts), for a caller that names the hold. */
      orbitFaults?: Map<string, HarnessFaultHold>;
    } = {},
  ): Promise<Map<string, Date | null>> {
    const held = new Map<string, Date | null>();
    const uniqueIds = [...new Set(taskIds)];
    const now = this.now().getTime();
    for (let offset = 0; offset < uniqueIds.length; offset += TASK_ID_QUERY_CHUNK) {
      const ids = uniqueIds.slice(offset, offset + TASK_ID_QUERY_CHUNK);
      // Orbit's own faults, a machine that cannot run the task and a project rule's refusal are not counted below, so
      // they have a brake of their own: three in a row hold the task (harness-fault-hold.ts), with no end to wait for,
      // as the failure limit holds it.
      for (const [taskId, fault] of await harnessFaultHolds(this.prisma, ids)) {
        held.set(taskId, null);
        orbitFaults?.set(taskId, fault);
      }
      const failures = await this.prisma.session.groupBy({
        by: ['taskId'],
        where: {
          taskId: { in: ids },
          // Released by a failure (common/session-release.ts) that counts against the task: the one definition tier
          // escalation reads too (common/run-not-counted.ts, routing-account-health-design §7.4). A spent quota, a model
          // at capacity, an account's refusal, a failure account health acted on, or a failure code classed HARNESS (a
          // fault of Orbit's own), SETUP (the machine or workspace cannot run it) or POLICY_GATE (a project rule refused
          // the start) is not the task's. A run that failed with no kind and no error text is an ordinary failure and
          // counts (countedFilter keeps those NULLs).
          AND: [releaseWasFailureFilter(), countedFilter()],
        },
        _count: { _all: true },
        _max: { createdAt: true },
      });
      const spent = new Map<string, { failed: number; lastFailedAt?: number }>();
      const spend = (rows: Array<{
        taskId: string | null;
        _count: { _all: number };
        _max: { createdAt: Date | null };
      }>) => {
        for (const row of rows) {
          if (!row.taskId) continue;
          const sofar = spent.get(row.taskId) ?? { failed: 0 };
          const at = row._max.createdAt?.getTime();
          spent.set(row.taskId, {
            failed: sofar.failed + row._count._all,
            lastFailedAt:
              at === undefined ? sofar.lastFailedAt : Math.max(at, sofar.lastFailedAt ?? at),
          });
        }
      };
      spend(failures);
      if (countUnrequestedEnds) {
        // autoRunEnd's UNREQUESTED ends that were not failures: released neither by a failure (counted
        // above) nor for the work being finished, no end reason, never filed away. Counted into the same
        // budget, because a retried end that spends none is a retry with no brake.
        const cancels = await this.prisma.session.groupBy({
          by: ['taskId'],
          where: {
            taskId: { in: ids },
            ...releasedFilter(),
            NOT: [releaseWasFailureFilter(), releaseFinishedTheWorkFilter()],
            endReason: null,
            completedAt: null,
            archivedAt: null,
            deletedAt: null,
          },
          _count: { _all: true },
          _max: { createdAt: true },
        });
        spend(cancels);
      }
      for (const [taskId, { failed, lastFailedAt }] of spent) {
        if (failed >= MAX_AUTO_RUN_FAILURES) {
          held.set(taskId, null);
          continue;
        }
        if (lastFailedAt === undefined) continue;
        const until = lastFailedAt + AUTO_RUN_RETRY_BACKOFF_MS[failed - 1];
        if (now < until) held.set(taskId, new Date(until));
      }
      // The mirror query: only the usage-limit failures, counted for their recency alone, and
      // only for the tasks the gate is blind on. A separate round trip rather than one
      // unfiltered groupBy because the two populations need different arithmetic — one
      // escalates and gives up, this one never does — and a single grouped row cannot tell
      // them apart.
      const blindIds = ids.filter((id) => quotaBlindTaskIds.has(id));
      if (blindIds.length === 0) continue;
      const quotaFailures = await this.prisma.session.groupBy({
        by: ['taskId'],
        where: {
          taskId: { in: blindIds },
          AND: [releaseWasFailureFilter(), failureKindIs([RunFailureKind.USAGE_LIMIT])],
        },
        _max: { createdAt: true },
      });
      for (const row of quotaFailures) {
        if (!row.taskId || held.has(row.taskId)) continue;
        const lastFailedAt = row._max.createdAt?.getTime();
        if (lastFailedAt === undefined) continue;
        const until = lastFailedAt + QUOTA_BLIND_RETRY_BACKOFF_MS;
        if (now < until) held.set(row.taskId, new Date(until));
      }
    }
    return held;
  }

  /**
   * The instant the auto-run retry policy decides against: the failure backoff, the quota gate and
   * the task read that reports them. One seam, so a spec can put those windows exactly where it needs
   * them; everything the candidate SQL decides still runs on the database's clock.
   */
  private now(): Date {
    return new Date();
  }

  /**
   * The auto-run tasks within `scope` (a condition on the outer `task t`) whose current dispatch
   * moment has had its automatic run, with the run's own row as the retry policy reads it. The
   * sweep's re-arm asks this of every task and the task read of one.
   */
  private endedAutoRunMoments(scope: Prisma.Sql): Promise<EndedAutoRunMoment[]> {
    return this.prisma.$queryRaw<EndedAutoRunMoment[]>(Prisma.sql`
      SELECT t.id, t.owner_id AS "ownerId", t.assignee_id AS "workspaceId",
             m.runner_id AS "runnerId", current_moment.epoch AS "dispatchEpoch",
             receipt.result->>'sessionId' AS "sessionId",
             -- The word derived from the facts (plan §3.1); null once the run's row is gone.
             CASE WHEN run.id IS NOT NULL THEN ${legacySessionStatusSql('run')} END AS "sessionStatus",
             run.finished_at AS "finishedAt", run.kind AS "sessionKind", run.end_reason AS "endReason",
             -- A failed run that was auto-filed by reclaimFailedTaskSessions solely because a newer
             -- work run started on the same task (and that newer run was not stopped on request) is
             -- superseded, not a user-requested stop of the task's auto-run retry policy.
             CASE WHEN run.last_turn_outcome = 'FAILED' AND run.end_reason IS NULL AND EXISTS (
               SELECT 1 FROM session newer
                WHERE newer.task_id = t.id
                  AND newer.starts_task_work = true
                  AND newer.id <> run.id
                  AND newer.created_at >= run.finished_at
                  AND newer.end_reason IS NULL
                  AND newer.completed_at IS NULL
                  AND newer.archived_at IS NULL
                  AND newer.deleted_at IS NULL
             ) THEN NULL ELSE run.completed_at END AS "completedAt",
             CASE WHEN run.last_turn_outcome = 'FAILED' AND run.end_reason IS NULL AND EXISTS (
               SELECT 1 FROM session newer
                WHERE newer.task_id = t.id
                  AND newer.starts_task_work = true
                  AND newer.id <> run.id
                  AND newer.created_at >= run.finished_at
                  AND newer.end_reason IS NULL
                  AND newer.completed_at IS NULL
                  AND newer.archived_at IS NULL
                  AND newer.deleted_at IS NULL
             ) THEN NULL ELSE run.archived_at END AS "archivedAt",
             run.deleted_at AS "deletedAt",
             run.retry_at AS "retryAt", run.retry_claimed_at AS "retryClaimedAt",
             t.engine AS "taskEngine", t.provider AS "taskProvider",
             ${modelRoutingEnabledSql('t.owner_id')} AS "modelRouting"
        FROM task t
        ${taskMachineJoinSql(Prisma.sql`t.assignee_id`)}
        JOIN task_dispatch_epoch current_moment ON current_moment.task_id = t.id
        JOIN task_run_request receipt ON ${AUTO_RUN_MOMENT_DISPATCHED_SQL(Prisma.sql`current_moment.epoch`)}
          -- The receipt names its task in its own token, so the planner is handed that name as an
          -- equality over the receipt and can enter this join from the receipt side
          -- (DEPENDENCY_TOKEN_TASK_SQL). Without it the only way to reach a receipt is through a
          -- task the statement has already read — and this scope is the deployment.
          AND t.id = ${DEPENDENCY_TOKEN_TASK_SQL}
        LEFT JOIN session run ON run.id = (receipt.result->>'sessionId')::uuid
       WHERE ${AUTO_RUN_RETRY_CANDIDATE_SQL()}
         AND ${scope}`);
  }

  /**
   * What the retry policy does with each of these moments: re-arm it now, or which hold keeps the
   * task where it is and until when. One decision for both of its readers, the sweep that acts on it
   * (rearmEndedAutoRuns) and the task read that explains it (autoRunSkipped), so the reason somebody
   * reads is the reason the sweep applied.
   *
   * In order: how the run ended (autoRunEnd), then the run's own armed retry, then the same quota
   * gate and failure budget the dispatch applies, on the provider the dispatch would use, so that a
   * moment re-armed here is not one the dispatch then holds back.
   */
  private async autoRunRetryDecisions(
    moments: EndedAutoRunMoment[],
  ): Promise<Map<string, AutoRunRetryDecision>> {
    const decisions = new Map<string, AutoRunRetryDecision>();
    const retryable: EndedAutoRunMoment[] = [];
    for (const moment of moments) {
      const ended = autoRunEnd(moment);
      if (ended === 'REQUESTED') {
        decisions.set(moment.id, { code: 'STOPPED_ON_REQUEST', retryAt: null });
      } else if (ended === 'FINISHED') {
        decisions.set(moment.id, { code: 'MOMENT_ALREADY_DISPATCHED', retryAt: null });
      } else if (moment.retryAt || moment.retryClaimedAt) {
        // AutoRetryService is going to resume this very Session. Two schedulers reviving one task
        // is how it gets two runs, so this one waits until that retry is spent or turned off —
        // and while the sweep's claim of it is in flight too: the claim clears `retry_at` before
        // the resume revives the Session, and a re-arm read in that gap would start a second run
        // beside the revive (realtime/lost-runner-replacement.pg.spec.ts).
        decisions.set(moment.id, { code: 'RUN_RETRY_ARMED', retryAt: moment.retryAt ?? moment.retryClaimedAt });
      } else {
        retryable.push(moment);
      }
    }
    if (retryable.length === 0) return decisions;
    const starts = await this.sweepMachineStarts(retryable);
    const engines = await this.dispatchEngines(retryable, undefined, starts);
    const assigned = retryable.map((moment) => ({
      id: moment.id,
      ownerId: moment.ownerId,
      model: starts.get(moment.id)?.columns.model,
      assignee: {
        provider: engines.get(moment.id)!.provider,
        login: engines.get(moment.id)!.login,
        runnerId: starts.get(moment.id)?.runnerId ?? moment.runnerId,
        machine: starts.get(moment.id)?.seedMachine,
        workspaceId: moment.workspaceId,
      },
    }));
    const { blocked, blind } = await this.quotaGate(assigned);
    const orbitFaults = new Map<string, HarnessFaultHold>();
    const heldOff = await this.autoRunHoldOff(
      assigned.map((t) => t.id),
      blind,
      { countUnrequestedEnds: true, orbitFaults },
    );
    // A task whose runs its accounts keep refusing has spent its replacements for the hour (§7.3): those failures
    // are not counted against it, so without this the policy would start it again every pass. It waits until the
    // window has room, then is retried like any other.
    const now = this.now();
    const replacedUntil = new Map<string, Date>();
    for (const ownerId of new Set(assigned.map((t) => t.ownerId))) {
      const ids = assigned.filter((t) => t.ownerId === ownerId).map((t) => t.id);
      for (const [taskId, starts] of await this.replacementStarts(ownerId, ids, now)) {
        const room = replacementRoom(starts, now);
        if (!room.room) replacedUntil.set(taskId, room.until);
      }
    }
    for (const t of assigned) {
      const quotaResetsAt = blocked.get(t.id);
      if (quotaResetsAt) {
        decisions.set(t.id, { code: 'QUOTA_EXHAUSTED', retryAt: quotaResetsAt });
      } else if (orbitFaults.has(t.id)) {
        decisions.set(t.id, { code: 'ORBIT_FAULTS_HELD', retryAt: null });
      } else if (replacedUntil.has(t.id) && !heldOff.has(t.id)) {
        decisions.set(t.id, { code: 'RETRY_BACKOFF', retryAt: replacedUntil.get(t.id)! });
      } else if (heldOff.has(t.id)) {
        const until = heldOff.get(t.id) ?? null;
        decisions.set(
          t.id,
          until
            ? { code: 'RETRY_BACKOFF', retryAt: until }
            : { code: 'RETRY_LIMIT_REACHED', retryAt: null },
        );
      } else {
        decisions.set(t.id, { code: 'RETRY', retryAt: null });
      }
    }
    return decisions;
  }

  /**
   * What a batch of dependency edits would do, without doing any of it.
   *
   * The half of a DAG proposal a human actually reads. The edge list says what is being written;
   * the state changes say what happens as a result — above all which tasks become runnable, since
   * the sweep collects those within the minute and starts spending real runs on them. A
   * restructure that reads as a tidy-up and quietly releases forty tasks is the outcome an
   * approval exists to catch, and it is invisible in the ops themselves.
   *
   * Cycles are checked over the owner's whole graph, not the list's: dependencies cross lists, so
   * a list-local check would pass a batch that closes a loop through a task somewhere else and
   * wedge the completion trigger for good.
   */
  async previewDag(ownerId: string, listId: string, ops: DagOp[]) {
    if (ops.length === 0) throw new BadRequestException('no dependency changes proposed');
    if (ops.length > MAX_DAG_OPS) {
      throw new BadRequestException(`at most ${MAX_DAG_OPS} dependency changes at a time`);
    }
    const list = await this.prisma.taskList.findFirst({
      where: { id: listId, ownerId },
      select: { id: true, title: true },
    });
    if (!list) throw new NotFoundException('task list not found');
    for (const op of ops) {
      if (op.taskId === op.dependsOnTaskId) {
        throw new BadRequestException('A task cannot depend on itself');
      }
    }
    const referenced = [...new Set(ops.flatMap((o) => [o.taskId, o.dependsOnTaskId]))];
    await this.assertOwnedTasks(ownerId, referenced);
    // The dependent must be in the list being restructured — that is what makes "this list's DAG"
    // a well-defined thing to approve. Prerequisites may live anywhere the owner owns, because a
    // task waiting on one in another list is an ordinary and useful shape.
    const dependents = [...new Set(ops.map((o) => o.taskId))];
    const inList = await this.prisma.task.count({
      where: { id: { in: dependents }, listId },
    });
    if (inList !== dependents.length) {
      throw new BadRequestException('every edited task must belong to the list being restructured');
    }
    const current = await this.prisma.taskDependency.findMany({
      where: { task: { ownerId } },
      select: { taskId: true, dependsOnTaskId: true },
    });
    const { effective, noop } = effectiveOps(current, ops);
    const after = resultingEdges(current, ops);
    const cycle = findCycle(after);
    // Statuses for everything whose state could move: the tasks in the batch, plus every
    // prerequisite of every one of them on either side of the change. Bounded by the batch, not
    // by the list — a 250-task list is not worth loading to describe an edit to three of them.
    const touched = new Set(referenced);
    for (const e of [...current, ...after]) {
      if (touched.has(e.taskId)) touched.add(e.dependsOnTaskId);
    }
    const tasks = await this.prisma.task.findMany({
      where: { id: { in: [...touched] }, ownerId },
      select: { id: true, title: true, status: true },
    });
    const titleOf = new Map(tasks.map((t) => [t.id, t.title]));
    const changes = stateChanges(
      current,
      after,
      new Map(tasks.map((t) => [t.id, t.status as TaskStatus])),
    ).filter((c) => titleOf.has(c.taskId));
    const name = (id: string) => titleOf.get(id) ?? id;
    return {
      listId: list.id,
      listTitle: list.title,
      ops: ops.map((o) => ({
        op: o.op,
        taskId: o.taskId,
        taskTitle: name(o.taskId),
        dependsOnTaskId: o.dependsOnTaskId,
        dependsOnTitle: name(o.dependsOnTaskId),
        noop: noop.includes(o),
      })),
      effectiveCount: effective.length,
      // Named, not just counted: a batch that is entirely no-ops means the proposer is working
      // from a stale read of the graph, which is exactly when nobody should be approving it.
      noopCount: noop.length,
      cycle: cycle?.map((id) => ({ taskId: id, title: name(id) })) ?? null,
      changes: changes.map((c) => ({ ...c, title: name(c.taskId) })),
      // Only READY. A task whose last prerequisite is *removed* becomes NONE, which is a different
      // transition and not a release by this batch: AUTO_RUN_READY_SQL anchors on the task HAVING
      // an edge, so losing its last one takes it OUT of that scan rather than through it. Counting
      // NONE here promised runs this restructure does not cause.
      becomingRunnable: changes.filter((c) => c.to === 'READY').length,
      // Freed from waiting. Whether anything then starts them is a question about their project,
      // not about this batch: filed under a coordinated one they are PROJECT_INDEPENDENT_READY_SQL's
      // to release, and under no project nobody will. This count does not read the project, so it
      // is "no longer waiting", not "waiting for a person" — the narrower claim it can support.
      becomingManual: changes.filter((c) => c.to === 'NONE').length,
      becomingBlocked: changes.filter((c) => c.to === 'BLOCKED' || c.to === 'BLOCKED_FAILED').length,
      edgesBefore: current.length,
      edgesAfter: after.length,
    };
  }

  /**
   * Apply a batch of dependency edits atomically.
   *
   * Re-validated here rather than trusted from the preview: a proposal is approved by a human at
   * human speed, and the graph it described may have moved in between. The whole batch is written
   * under the same owner-wide lock the single-edge paths take, so no dispatch decision is made
   * against a half-applied restructure — which is the reason this exists as a batch at all.
   */
  async applyDag(ownerId: string, listId: string, ops: DagOp[], actingSessionId?: string) {
    const preview = await this.previewDag(ownerId, listId, ops);
    if (preview.cycle) {
      throw new BadRequestException(
        `These changes would create a cycle: ${preview.cycle.map((c) => c.title).join(' → ')}`,
      );
    }
    await this.assertDagSparesVerifiers(ownerId, ops, actingSessionId);
    // Retried whole. Every decision this makes is re-derived inside the closure: the edge set is
    // re-read under the owner mutex and re-checked for cycles, and `effectiveOps` is computed from
    // that read — so a retry judges the graph the winning transaction left behind, not the one the
    // aborted attempt saw. `ops` and the human-facing `preview` are computed above, outside, and
    // are the same on every attempt. The publish and the reconcile below are outside the loop.
    const applied = await withTransactionRetry(this.prisma, async (tx) => {
      await this.lockDependencyGraph(tx, ownerId);
      // No rank-30 pre-lock any more. This batch writes edges and nothing else: since 0132 an edge
      // write no longer re-writes its dependent Task, so it no longer re-checks
      // `task_creator_session_id_fkey` and no longer takes FOR KEY SHARE on that Task's creator
      // Session — a lock that conflicts with the FOR UPDATE a runner holds while it owns the
      // Session, and so made a restructure wait on unrelated live runs. What its statement
      // triggers write is the dependents' `task_dispatch_epoch` rows, at rank 70.
      // The graph is re-read inside the lock and re-checked whole. The preview above is for the
      // human; this is the one that decides, and between them a concurrent edit may have made the
      // batch illegal.
      const current = await tx.taskDependency.findMany({
        where: { task: { ownerId } },
        select: { taskId: true, dependsOnTaskId: true },
      });
      const cycle = findCycle(resultingEdges(current, ops));
      if (cycle) {
        throw new ConflictException(
          'the graph changed while this was awaiting approval, and these changes would now create a cycle',
        );
      }
      // Both sides go through effectiveOps, not just the additions. An approval can be applied
      // twice — a retried tool call, a re-delivered turn — and the second time neither half should
      // claim to have written anything: `removed`/`added` are what the agent repeats back to the
      // human, and a count that includes a delete matching no rows reports a change that did not
      // happen. It also saves the pointless round trip.
      const effective = effectiveOps(current, ops).effective;
      const removals = effective.filter((o) => o.op === 'remove');
      const additions = effective.filter((o) => o.op === 'add');
      for (const op of removals) {
        await tx.taskDependency.deleteMany({
          where: { taskId: op.taskId, dependsOnTaskId: op.dependsOnTaskId },
        });
      }
      // Only the additions that are not already there, so an approval applied twice — a retried
      // tool call, a re-delivered turn — settles instead of colliding on the unique key.
      if (additions.length > 0) {
        await tx.taskDependency.createMany({
          data: additions.map((o) => ({
            taskId: o.taskId,
            dependsOnTaskId: o.dependsOnTaskId,
            ...(o.waitForUpstream !== undefined ? { waitForUpstream: o.waitForUpstream } : {}),
          })),
          skipDuplicates: true,
        });
      }
      return { removed: removals.length, added: additions.length };
    }, this.transientWriteRetry('tasks.applyDag'));
    // Releasing a task is only half of it: the sweep would collect the newly-runnable ones within
    // the minute anyway, and running it now makes the approval feel like it did something.
    await this.reconcileReadyTasks().catch((e) =>
      this.logger.warn(`reconcile after DAG change failed: ${e instanceof Error ? e.message : e}`),
    );
    // The edge writes change only their dependent rows. Publish after reconciliation so a row
    // auto-started by the newly-ready graph is hydrated with its final running/queued overlay.
    // `listId` used to masquerade as taskId here; it is not a task and named none of these rows.
    await this.publishAffectedTaskRows(ownerId, ops.map((op) => op.taskId));
    return { ...applied, preview };
  }

  /**
   * What a verifier waits for is part of what it is, and which its run starts after, so another run does not change it
   * (`verifier-write-authority.ts`). Only the row the edge makes wait is asked about: a sibling waiting on a verifier is
   * that sibling's edge, and a sibling is still a run's to edit.
   */
  private async assertEdgeSparesVerifier(ownerId: string, taskId: string, actingSessionId?: string): Promise<void> {
    if (!actingSessionId) return;
    const verifiers = await this.prisma.task.count({ where: { id: taskId, ownerId, verifiesTaskId: { not: null } } });
    if (verifiers === 0) return;
    const runsTask = await taskOfRunBehind(this.prisma, ownerId, actingSessionId);
    if (runsTask !== null && runsTask !== taskId) {
      throw new ForbiddenException(verifierWriteFromRunRefusalBody('change what a task that is a verifier waits for'));
    }
  }

  /**
   * The batch of edits, whose MCP tool asks the owner before it applies and whose CLI door does not, since a terminal is
   * usually the owner's. From a run, an edit of another task that is a verifier needs that answered card: the same one the
   * tool files, naming the edit, in this session, as a create needs (`assertVerifierCreateHasCard`).
   */
  private async assertDagSparesVerifiers(ownerId: string, ops: readonly DagOp[], actingSessionId?: string): Promise<void> {
    if (!actingSessionId) return;
    const runsTask = await taskOfRunBehind(this.prisma, ownerId, actingSessionId);
    if (runsTask === null) return;
    const verifiers = await this.prisma.task.findMany({
      where: { ownerId, id: { in: [...new Set(ops.map((op) => op.taskId))], not: runsTask }, verifiesTaskId: { not: null } },
      select: { id: true },
    });
    if (verifiers.length === 0) return;
    const onVerifiers = ops.filter((op) => verifiers.some((verifier) => verifier.id === op.taskId));
    const cards = await this.prisma.approval.findMany({
      where: { sessionId: actingSessionId, toolName: DAG_CHANGE_CARD_TOOL, status: 'ALLOWED' },
      select: { input: true },
    });
    if (cards.some((card) => cardCoversDagOps(card.input, onVerifiers))) return;
    throw new ForbiddenException(verifierDagNeedsOwnerCardBody());
  }

  /** Add a "task depends on dependsOnTaskId" edge; rejects self-deps and cycles. */
  async addDependency(
    ownerId: string,
    taskId: string,
    dependsOnTaskId: string,
    actingSessionId?: string,
    waitForUpstream?: boolean,
  ) {
    if (taskId === dependsOnTaskId) {
      throw new BadRequestException(codedRefusal(400, 'DEPENDENCY_SELF', 'A task cannot depend on itself', { taskId }));
    }
    await this.assertOwnedTasks(ownerId, [taskId, dependsOnTaskId]);
    await this.assertEdgeSparesVerifier(ownerId, taskId, actingSessionId);
    try {
      // Retried whole. The cycle check re-reads the whole edge set under the owner mutex on every
      // attempt, so a re-run cannot pass a check the winning graph would fail. A duplicate edge
      // arrives as P2002, which the classifier calls permanent — it is answered below on the first
      // attempt rather than retried into the same answer three more times.
      await withTransactionRetry(this.prisma, async (tx) => {
        await this.lockDependencyGraph(tx, ownerId);
        // Rank 10 only. Since 0132 the edge write touches no `task` row, so there is no second
        // write to re-check `task_creator_session_id_fkey` against and no creator Session to
        // pre-lock (common/lock-order.ts, I2); the INSERT's statement trigger advances the
        // dependent's `task_dispatch_epoch` row at rank 70.
        // Cycle check over this owner's whole dependency subgraph (both endpoints are
        // same-owner by construction, so filtering by the dependent's owner is enough).
        const edges = await tx.taskDependency.findMany({
          where: { task: { ownerId } },
          select: { taskId: true, dependsOnTaskId: true },
        });
        if (wouldCreateCycle(edges, taskId, dependsOnTaskId)) {
          throw new BadRequestException(codedRefusal(400, 'DEPENDENCY_CYCLE', 'This dependency would create a cycle', {
            taskId, dependsOnTaskId,
          }));
        }
        await tx.taskDependency.create({
          data: {
            taskId,
            dependsOnTaskId,
            ...(waitForUpstream !== undefined ? { waitForUpstream } : {}),
          },
        });
      }, this.transientWriteRetry('tasks.addDependency'));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(codedRefusal(409, 'DEPENDENCY_DUPLICATE', 'This dependency already exists', {
          taskId, dependsOnTaskId,
        }));
      }
      throw e;
    }
    // Workspace edits have no guaranteed session to publish through (the target may be web-created),
    // so nudge the owner's control stream directly. The graph query lives under ['task'] and
    // refreshes together with the detail/list views. Publish before response hydration so a rare
    // post-commit read failure cannot leave other clients stale or make a retry-only conflict.
    await this.publishAffectedTaskRows(ownerId, [taskId]);
    // This is post-write hydration and must not join a detail read that started before the edge
    // committed; the public GET single-flight is intentionally only a read-request optimization.
    return this.loadDetail(ownerId, taskId);
  }

  /** Remove a prerequisite edge (no-op if it doesn't exist). */
  async removeDependency(ownerId: string, taskId: string, dependsOnTaskId: string, actingSessionId?: string) {
    await this.assertOwnedTasks(ownerId, [taskId]);
    if (!UUID_RE.test(dependsOnTaskId)) throw new NotFoundException('task not found');
    await this.assertEdgeSparesVerifier(ownerId, taskId, actingSessionId);
    // Retried whole: one DELETE and the dispatch epoch row it advances, both re-derived under the owner
    // mutex on every attempt. Removing an edge that is already gone is the same answer either way.
    await withTransactionRetry(this.prisma, async (tx) => {
      await this.lockDependencyGraph(tx, ownerId);
      // Same shape as the add: the DELETE advances the same dispatch epoch row and writes no `task`.
      await tx.taskDependency.deleteMany({ where: { taskId, dependsOnTaskId } });
    }, this.transientWriteRetry('tasks.removeDependency'));
    await this.publishAffectedTaskRows(ownerId, [taskId]);
    return this.loadDetail(ownerId, taskId);
  }

  /**
   * What a run may delete: a task it filed itself, that serves no acceptance criterion of its project, is not a verifier and
   * has none. Deleting a task takes its checks with it (`verifiesTaskId` cascades), and deleting the last unfinished work of
   * a criterion leaves that criterion served entirely by DONE, which is what a decision on its evidence would have had to
   * earn. So nothing else is a run's to delete, the task it runs included; everybody else is as they were. Before the
   * transaction, like the refusals on the edit door.
   */
  private async assertRunMayDelete(ownerId: string, id: string, actingSessionId?: string): Promise<void> {
    if (!actingSessionId) return;
    if ((await taskOfRunBehind(this.prisma, ownerId, actingSessionId)) === null) return;
    const task = await this.prisma.task.findFirst({
      where: { id, ownerId },
      select: {
        creatorSessionId: true,
        criterionDefinitionId: true,
        verifiesTaskId: true,
        _count: { select: { verifiedBy: true } },
      },
    });
    if (
      task?.creatorSessionId === actingSessionId
      && task.criterionDefinitionId === null
      && task.verifiesTaskId === null
      && task._count.verifiedBy === 0
    ) {
      return;
    }
    throw new ForbiddenException(taskDeleteFromRunRefusalBody());
  }

  /** Whether this session may end the runs of what this write would settle besides (`tasksSettledBy`, sessions/session-reach.ts). */
  private async assertMaySettle(
    db: Prisma.TransactionClient,
    ownerId: string,
    actingSessionId: string,
    seeds: readonly string[],
    leaves: (facts: AggregationTaskFact[]) => AggregationTaskFact[],
  ): Promise<void> {
    for (const settled of await tasksSettledBy(db, ownerId, seeds, leaves)) {
      await assertMayEndWorkingRuns(db, ownerId, actingSessionId, settled, 'settleTask');
    }
  }

  /**
   * Whether this session may end each live run a write of this door would end (sessions/session-reach.ts). Asked
   * before the write and not under its locks, like every refusal on these paths, so a run that starts in between
   * is ended unasked.
   */
  private async assertMayStopRuns(
    ownerId: string,
    actingSessionId: string | undefined,
    runs: Prisma.SessionWhereInput,
    act: 'cancelTask' | 'deleteTask',
  ): Promise<void> {
    if (!actingSessionId) return;
    const live = await this.prisma.session.findMany({
      where: { ...runs, ownerId, ...heldFilter() },
      select: { id: true },
    });
    for (const run of live) await this.sessions.assertMayReach(ownerId, actingSessionId, run.id, act);
  }

  async remove(ownerId: string, id: string, actingSessionId?: string) {
    await this.loadDetail(ownerId, id);
    await this.assertRunMayDelete(ownerId, id, actingSessionId);
    // The runs `deleteAndStopRuns` ends: those of this task and of every check the delete takes with it. And those of what
    // is settled by these tasks leaving, which is the recomputation below, by the same plan.
    if (actingSessionId) {
      const doomed = await cascadedTaskClosure(this.prisma, ownerId, [id]);
      await this.assertMayStopRuns(ownerId, actingSessionId, { taskId: { in: doomed } }, 'deleteTask');
      await this.assertMaySettle(this.prisma, ownerId, actingSessionId, doomed, (facts) => facts.filter((fact) => !doomed.includes(fact.id)));
    }
    const { survivingLinks, projectIds, deletedTaskIds } = await this.deleteAndStopRuns(ownerId, [id]);
    // §2.9 LS3 rule 2: the subject of a deleted task settles DELETED, in its own transaction after
    // the delete committed. History references keep naming the task that is gone.
    await settleTaskSegmentsAfterDelete(this.prisma, { ownerId, taskIds: deletedTaskIds })
      .catch((error) => this.logger.warn(`landing settlement after task delete failed: ${(error as Error)?.message ?? error}`));
    // Cascades may remove prerequisite edges from other open DAGs, so the deleted id is not an
    // incremental answer: it cannot be fetched, and it does not name all surviving rows affected
    // by the cascades. Say explicitly that the owner's task snapshots must be reconciled.
    this.publishTaskResync(ownerId);
    // A task LEAVING is the third change to a parent's children, beside arriving and completing,
    // and it is the one that can complete a parent rather than reopen it: delete the last
    // outstanding subtask and ALL_CHILDREN_DONE is satisfied by what remains.
    //
    // `verifiesTaskId` cascades, so deleting a subject takes its checks with it — which is why
    // the seeds are the DELETED task's own links and not the checks that pointed at it.
    if (survivingLinks.length) {
      await this.recomputeAggregates(ownerId, survivingLinks).catch((e) =>
        this.logger.warn(`aggregation after delete of ${id} failed: ${e?.message ?? e}`),
      );
    }
    // Deleting the last outstanding task settles what remains, exactly as completing it would —
    // and leaves a criterion whose only unfinished work was that task served entirely by DONE.
    await this.deliverSettledProjects(projectIds);
    await this.deliverReadyCriteria(projectIds);
    await this.deliverUnlandedCriteria(projectIds);
    return { ok: true };
  }

  /**
   * Delete the caller's tasks among `ids`, and stop whatever was still running them.
   *
   * A task run settles by finishing its task: the workspace marks it DONE and the session ends
   * as `task_done`. Delete the task under a live run and that route is gone — the run finishes
   * its turn, parks at AWAITING_INPUT, and stays there. It costs nothing (the claim counts only
   * RUNNING, so an idle session holds no slot) but it never settles, and no later sweep can
   * recognize it: Session.taskId is SET NULL by the delete, leaving a run indistinguishable
   * from an ordinary chat. The reaper's rule for a task that goes terminal under a live run
   * cannot cover this one, because by the time it looks there is no task to read a status from.
   * This is the last moment the link exists, so it is the only place that can end them.
   *
   * Terminal sessions are deliberately left alone: detaching finished runs rather than
   * cascading them away is what keeps a deleted task's history readable.
   *
   * The tasks are locked before their runs are read. Inserting a session that references a task
   * takes FOR KEY SHARE on that task's row, which FOR UPDATE conflicts with, so a dispatch
   * landing at the same moment either commits first and is seen by the scan, or waits and then
   * fails its foreign key against the row just deleted. Unlocked it could slip in between the
   * scan and the delete and be stranded by the very code meant to prevent that.
   */
  private async deleteAndStopRuns(
    ownerId: string,
    ids: string[],
  ): Promise<{ deleted: number; survivingLinks: string[]; projectIds: string[]; deletedTaskIds: string[] }> {
    // Retried whole. Everything it decides is read inside the closure and under the owner mutex —
    // the surviving links, the occupying runs, the rows the DELETE names — so a re-run deletes
    // against the state the winning transaction left. The run teardown below is deliberately
    // OUTSIDE the loop and outside the transaction: it talks to runners, and a retry must not be
    // able to send a second cancel for a run the first attempt never actually deleted.
    //
    // ...and the fence translation sits OUTSIDE the retry, because the two answer different
    // conditions. §13.1 AG6 reaches this path without naming it: deleting a parent fires the FK's
    // `ON DELETE SET NULL` on every child's `parent_task_id`, a column
    // `task_aggregate_parent_shape_guard` is declared on, so a delete overlapping a reconcile that
    // holds the project gets that guard's typed `TASK_AGGREGATE_PROJECT_BUSY`. That is a
    // `lock_not_available`, which `classifyTransactionError` deliberately does not call transient —
    // it is a decision, not a fault. Retrying it would spend the attempts re-earning the same
    // correct refusal; untranslated it reaches the caller as a 500 with a SQLSTATE in it.
    const { deleted, runs, links, projectIds, deletedTaskIds, filed } = await this.runTaskWorkTranslatingFences(
      () => withTransactionRetry(
        this.prisma,
      async (tx) => {
        // Rank 10. A delete is a graph mutation — it cascades edges away and fires the dispatch
        // touch on whatever depended on these tasks — and it writes many `task` rows, so it takes
        // the same owner mutex every other multi-row Task write takes (lock-order.ts, I1). That
        // is what makes it unable to deadlock against a create, a dependency edit or a verdict,
        // whichever rows the two happen to share.
        await this.lockDependencyGraph(tx, ownerId);
        // Rank 30, and the reason this transaction is the order's one declared exception: the
        // DELETE below cascades `session.task_id` to NULL, which writes every run attached to
        // these tasks — a `session` lock taken from inside a `task` lock. Taking those rows here,
        // ordered, puts the ordinary case back in rank order. It cannot be complete (a dispatch
        // that commits between this statement and the task lock attaches a run this did not see),
        // which is exactly why the task lock below still comes before the run scan.
        //
        // `verifies_task_id` CASCADEs, so the rows this DELETE writes include the checks pointed at
        // these tasks — and their sessions are written by the same cascade. Taking only the named
        // tasks' sessions here left those out of rank 30 entirely.
        await tx.$queryRaw`
          SELECT "id" FROM "session"
          WHERE "owner_id" = ${ownerId}::uuid AND "task_id" IN (
            WITH RECURSIVE cascaded AS (
              SELECT t."id" FROM "task" t
               WHERE t."id" = ANY(${ids}::uuid[]) AND t."owner_id" = ${ownerId}::uuid
              UNION
              SELECT v."id" FROM cascaded c
                JOIN "task" v ON v."verifies_task_id" = c."id"
                             AND v."owner_id" = ${ownerId}::uuid
            )
            SELECT "id" FROM cascaded
          )
          ORDER BY "id"
          FOR UPDATE`;
        // Rank 40, and the same lock `project_acceptance_reopen` takes from an AFTER trigger on
        // every one of the DELETEs below — moved ahead of the task lock so this transaction is
        // never caught holding a task row while asking for its project, which is the reverse of
        // the order every live taker of these two rows uses (`SessionsService.resume` takes the
        // project FOR NO KEY UPDATE and only then confirms its scope with `FOR SHARE OF t NOWAIT`;
        // 0130's `session_admission_lock_order` takes the same pair in the same direction from a
        // Session write). Ordered, and read under the owner mutex, which is the only lock a task's
        // project can move under.
        await tx.$queryRaw`
          SELECT "id" FROM "project"
          WHERE "id" IN (
            SELECT DISTINCT "project_id" FROM "task"
             WHERE "id" = ANY(${ids}::uuid[]) AND "owner_id" = ${ownerId}::uuid
               AND "project_id" IS NOT NULL
          )
          ORDER BY "id"
          FOR NO KEY UPDATE`;
        // Ordered, so two deletes over overlapping selections cannot take the same rows in
        // opposite orders and deadlock.
        //
        // The two links come back off the SAME locked read, which is the only moment they are both
        // still true and no longer changeable: a parent whose last outstanding subtask this delete
        // removes has to be recomputed, and after the DELETE there is nothing left to ask.
        const locked = await tx.$queryRaw<
          Array<{
            projectId: string | null;
            parentTaskId: string | null;
            verifiesTaskId: string | null;
          }>
        >`
          SELECT id, "project_id" AS "projectId", "parent_task_id" AS "parentTaskId",
                 "verifies_task_id" AS "verifiesTaskId"
          FROM "task"
          WHERE id = ANY(${ids}::uuid[]) AND "owner_id" = ${ownerId}::uuid
          ORDER BY id
          FOR UPDATE`;
        // The runs to end are the runs on every task this DELETE actually REMOVES, which is more
        // than the ids it names: `verifies_task_id` is `ON DELETE CASCADE`, so deleting a subject
        // takes its checks with it, and a check of a check goes too.
        //
        // Scanning only `ids` left a live run sitting on a cascaded check. `session.task_id` is SET
        // NULL by the delete, so that run finishes its turn, parks at AWAITING_INPUT and stays
        // there: it holds no slot, nothing can recognise it as a task run any more, and the
        // reaper's rule for a task that goes terminal under a live run cannot reach it because by
        // then there is no task to read a status from. This is the last moment the link exists.
        //
        // A read, not a lock: the rank-30 statement above already took the session rows, and this
        // widens which of them the scan reports rather than adding an acquisition of its own.
        const doomed = await cascadedTaskClosure(tx, ownerId, ids);
        const occupying = await tx.session.findMany({
          where: { ownerId, taskId: { in: doomed }, ...heldFilter() },
          select: { id: true },
        });
        // The failed runs these tasks have already released go to Completed, while `task_id` still says
        // whose they were: after the DELETE sets it NULL nothing can tell them from an ordinary chat.
        // Their rows are among the rank-30 ones taken above.
        const filed = await reclaimFailedTaskSessions(tx, { ownerId, taskIds: doomed });
        const res = await tx.task.deleteMany({ where: { ownerId, id: { in: ids } } });
        return {
          deleted: res.count,
          runs: occupying.map((s) => s.id),
          filed,
          links: locked,
          // Every task the DELETE removed, cascaded verifiers included: a landing segment about
          // one of them settles DELETED after the commit (§2.9 LS3, rule 2).
          deletedTaskIds: doomed,
          projectIds: [
            ...new Set(locked.map((task) => task.projectId).filter((id): id is string => !!id)),
          ],
        };
      },
        this.transientWriteRetry('tasks.delete', {
          // The delete used to be one implicit statement under no client deadline. Inside an
          // interactive transaction Prisma's default aborts it at 5s, which a batch large enough to
          // cascade through thousands of comments and edges would hit — turning deletes that used
          // to work into P2028. The locks are held for as long as the delete takes either way.
          // Handed to every attempt, not only the first.
          transaction: { timeout: 60_000, maxWait: 10_000 },
          // Two, for the reason TaskListsService.remove gives: a cascade this size should absorb
          // one collision, not spend four deadlines on the same one.
          maxAttempts: 2,
        }),
      ),
    );
    await this.cancelLandingCandidatesOf(ownerId, deletedTaskIds, 'a task it carries was deleted');
    for (const sessionId of filed) this.realtime.publishSessionUpdated(sessionId);
    // The tasks' input files went with them (`Attachment.task`, ON DELETE CASCADE).
    if (deleted > 0) await flagDriveUsage(this.prisma, [ownerId]);
    for (const sessionId of runs) {
      // Each end is its own transaction, and one that fails must not take the delete with it:
      // the task is already gone either way, and an end nobody honors is force-finalized by
      // the reaper.
      await this.sessions
        .cancel(ownerId, sessionId, SessionEndReason.TASK_CANCELLED)
        .catch((e) =>
          this.logger.warn(
            `task delete: could not end run ${sessionId}: ${e instanceof Error ? e.message : e}`,
          ),
        );
    }
    if (runs.length > 0) {
      this.logger.log(`task delete: ended ${runs.length} in-flight run(s) across ${deleted} task(s)`);
    }
    // Only the links that OUTLIVE this delete are worth recomputing; anything inside the same
    // selection is gone. `links` is [] on a caller whose transaction returned nothing, which is
    // the same as having no aggregate to recompute.
    const doomed = new Set(ids);
    const survivingLinks = [
      ...new Set(
        (links ?? [])
          .flatMap((task) => [task.parentTaskId, task.verifiesTaskId])
          .filter((id): id is string => !!id && !doomed.has(id)),
      ),
    ];
    return { deleted, survivingLinks, projectIds, deletedTaskIds };
  }

  async addComment(
    ownerId: string,
    id: string,
    dto: CreateTaskCommentDto,
    author?: Creator,
    actingSessionId?: string,
  ) {
    await this.loadDetail(ownerId, id);
    if (!dto.body) throw new BadRequestException('body is required');
    // Every mentioned id has to resolve, and one that does not is REFUSED rather than dropped.
    //
    // Silently filtering was the old behaviour, and it has no honest outcome under §13.8: the
    // comment commits, the trigger files a ledger row for each id that survived, and the agent the
    // caller actually named gets nothing with nothing recorded. Refusing keeps the two halves
    // together — either the comment and all its deliveries exist, or neither does — and it names
    // which id was the problem, which "we dropped one" never could.
    //
    // The ids are not stored unresolved, so nothing cross-tenant reaches the row: this check is
    // what keeps the ledger's snapshot column honest without it having to hold a foreign id.
    const requested = [...new Set(dto.mentions ?? [])];
    const mentioned = await this.resolveMentionedWorkspaces(ownerId, requested);
    if (mentioned.length !== requested.length) {
      const resolved = new Set(mentioned.map((workspace) => workspace.id));
      const missing = requested.filter((id) => !resolved.has(id));
      throw new BadRequestException(
        `these mentioned agents do not exist or are not yours: ` +
          `${missing.map((id) => uuidToBase62(id)).join(', ')}. ` +
          'Remove them from the mention list and post again — a comment is not filed with a ' +
          'mention nobody can be given',
      );
    }
    // The run this comment came from (migration 0416). The runner sends its own session, so this is
    // a guard, not a trust boundary, as on a task create: an id this owner does not have, or one the
    // header middleware could not decode, is dropped rather than refused. The attempt is kept only
    // when it is one of THIS task's — a session running another task names its session here, never
    // that task's attempt.
    const run = actingSessionId && UUID_RE.test(actingSessionId)
      ? await this.prisma.session.findFirst({
          where: { id: actingSessionId, ownerId },
          select: { id: true, attempt: { select: { id: true, taskId: true } } },
        })
      : null;
    const comment = await this.prisma.taskComment.create({
      data: {
        taskId: id,
        // Defaults to the human (user-facing API); the runner path passes the workspace.
        authorType: author?.type ?? CreatorType.USER,
        authorId: author?.id ?? ownerId,
        body: dto.body,
        mentions: mentioned.map((a) => a.id),
        // §13.8. Version 1 is what makes 0131's trigger file the delivery ledger for this comment,
        // and it is written EXPLICITLY: the column defaults to 0 so a comment written by a binary
        // predating the ledger keeps the old inline contract and is not delivered twice by a sweep
        // that knows nothing about it.
        mentionDeliveryVersion: TASK_COMMENT_MENTION_DELIVERY_VERSION,
        sessionId: run?.id ?? null,
        attemptId: run?.attempt && run.attempt.taskId === id ? run.attempt.id : null,
      },
    });
    // A new comment changes only this task's list-row count and detail. Owner scope also covers
    // web-created tasks, which have no creator session to route a legacy nudge through.
    this.publishKnownTaskRows(ownerId, [id]);
    // §13.8: delivery is a LEDGER, not a loop.
    //
    // 0131's trigger filed one `task_comment_mention_delivery` row per mentioned agent in the SAME
    // statement that wrote this comment, because `mentionDeliveryVersion` is 1. Nothing is
    // delivered inline any more: the old loop ran after the commit, caught its own failures and
    // logged them, so a crash, an offline runner or a second mentioned agent produced a comment
    // that looked delivered and an agent that never heard about it.
    //
    // All this does is wake the sweep. A lost wake costs one tick — which is the difference
    // between an optimisation and a mechanism.
    void this.deliverMentions().catch((e) =>
      this.logger.warn(`mention delivery kick after comment ${comment.id} failed: ${e?.message ?? e}`),
    );
    return comment;
  }

  /** Filter mention ids down to workspaces this user owns; dedupe. */
  private async resolveMentionedWorkspaces(ownerId: string, ids?: string[]) {
    if (!ids?.length) return [];
    const unique = [...new Set(ids)];
    return this.prisma.workspace.findMany({
      // Never the owner's Drive-chat workspace, which takes no session but a Drive chat (visible-workspace.ts).
      where: { id: { in: unique }, ownerId, systemPurpose: null },
      select: { id: true },
    });
  }

  /**
   * Create the Session THIS RUN REQUEST is named after, or read back the one it already has.
   *
   * §7.7 D5's execution claim makes "one live run per task" a property of the database, so two
   * callers arriving together produce one insert and one duplicate-key error. That error is not the
   * answer either of them wanted: both asked for the task to be running, and it is.
   *
   * The id is the request's own (`task-run-identity.ts`), so which row the insert hit is decided by
   * READING — never inferred from the shape of the error, and never searched for:
   *
   *  1. **A row at that id.** It is this request's Session, because the id is a function of the
   *     request and of nothing else. It is returned WHATEVER STATUS IT IS IN, and that is the whole
   *     repair. The read this replaces was "the newest PENDING/RUNNING Session on this task", which
   *     had two ways to be wrong about the caller's own run: a winner that had since reached
   *     `SUCCEEDED`, `FAILED` or `CANCELLED` fell out of it, and the raw `P2002` then reached the
   *     API as a 500; a winner parked at `AWAITING_INPUT` or `INTERRUPTED` fell out of it too, into
   *     the branch below, where it was reported to its own caller as somebody ELSE's live claim.
   *     There is no status in this read, so there is no status it can be wrong about.
   *  2. **No row at that id, and a Session holding the claim.** Then this request did not run, and
   *     the row in the way is not its own — it cannot be. Named, never adopted and never reported
   *     as success, off the claim index's own predicate (`task_id`, not in the Trash, not released:
   *     `session_task_execution_claim_idx_finished_at`, migration 1426) rather than off "the newest"
   *     or "the live one".
   *  3. **Neither.** The claim was released between the insert and the read, so nothing of this
   *     request landed and there is nothing truthful to return. Refused with the reason — a raw
   *     duplicate-key error is not an answer, it is a 500 with a PostgreSQL sentence in it.
   */
  private async createTaskSessionOrReadWinner(
    ownerId: string,
    task: TaskRunTarget,
    workspace: { id: string; runnerId: string | null },
    /** This request's own name for its Session — see `taskRunDesiredSessionId`. */
    desiredSessionId: string,
    /** The right to write it, proved inside the insert's own transaction. */
    fence: TaskRunEffectFence | undefined,
    dto: Parameters<SessionsService['create']>[1],
    opts: Parameters<SessionsService['create']>[2],
  ): Promise<{ id: string }> {
    // Has this request already been served? Asked BEFORE the insert, not only after a conflict.
    //
    // It is the same read either way, and the difference is what it costs a redelivery: a replay
    // that goes on to attempt the insert takes the Session insert's own locks — 0122's capacity
    // serialization takes the PROJECT row — so two deliveries of one press landing together made
    // one of them lose a lock it never needed and answer "retry" about work that was finished. A
    // request whose row exists is a request that is over.
    const served = await this.readOwnRun(ownerId, task, desiredSessionId);
    if (served) {
      this.logger.log(
        `task ${uuidToBase62(task.id)}: this run request already holds session ` +
          `${uuidToBase62(served.id)} (${served.status}); returning it`,
      );
      return { id: served.id };
    }
    // The task's inputs, copied UNSCOPED so `sessions.create` adopts them onto the session it
    // makes and links them to the seeded first turn — the same path a compose-page upload takes,
    // so nothing downstream needs to know these came from a task.
    //
    // Made after the served-check (a request that is over makes no copies) and once for the whole
    // retry loop: a `create` that loses the fence leaves them unscoped, because adoption happens
    // after the session INSERT it did not reach, so the next attempt re-uses these same rows
    // rather than making a second set.
    const copies = await this.copyTaskAttachments(task.id, null);
    const dtoWithInputs = copies.length > 0
      ? { ...dto, attachmentIds: [...(dto.attachmentIds ?? []), ...copies] }
      : dto;
    let landed = false;
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const created = await this.sessions.create(
            ownerId, dtoWithInputs, { ...opts, id: desiredSessionId, fence });
          landed = true;
          return created;
        } catch (e) {
          // A NOWAIT fence, and the one two deliveries of ONE press reach: 0122's capacity
          // serialization takes the PROJECT row, so the loser is refused before its insert can
          // collide with the winner's — and "retry" is the entire remedy, which a request with a
          // stable name can act on itself. Bounded, and every attempt re-reads this request's own row
          // first, so the retry either finds the Session the contention was about or lands its own.
          if (isRetryableTaskFence(e) && attempt < TASK_RUN_FENCE_RETRIES) {
            await new Promise((resolve) => setTimeout(resolve, TASK_RUN_FENCE_BACKOFF_MS << attempt));
            const landed = await this.readOwnRun(ownerId, task, desiredSessionId);
            if (landed) return { id: landed.id };
            continue;
          }
          if (!this.isDuplicateKey(e) || !isTaskRunClaimConflict(e)) throw e;
        // 1. This request's own row, written by whoever won the race with this call.
        const mine = await this.readOwnRun(ownerId, task, desiredSessionId);
        if (mine) {
          this.logger.log(
            `task ${uuidToBase62(task.id)}: lost the race for this run request to session ` +
              `${uuidToBase62(mine.id)} (${mine.status}); returning it`,
          );
          return { id: mine.id };
        }
        // 2. Somebody else's claim. The unique index means there is at most one such row, so this is
        // an exact read rather than a pick — no `orderBy`, because there is nothing to order. It
        // carries no `owner_id` and no `workspace_id` filter for the same reason: the index carries
        // neither, and a reader narrower than the index it is explaining answers "nothing holds the
        // claim" for rows that do.
        const holder = await this.prisma.session.findFirst({
          where: { taskId: task.id, deletedAt: null, ...heldFilter() },
          select: {
            id: true, ...LEGACY_STATUS_SELECT, workspaceId: true, engine: true, provider: true, providerBuiltin: true,
            ownerId: true, model: true, startsTaskWork: true, cancelRequestedAt: true,
          },
        });
        if (holder) {
          throw this.foreignClaimRefusal(task, workspace, {
            ...holder,
            // The word derived from the facts (plan §3.1); a task's run is never a LANDING container.
            status: legacySessionStatus(holder),
            engine: await sessionEngine(this.prisma, holder),
          });
        }
        // 3. The insert collided and neither row is there now — the claim was released, or the id
        // this request derives was briefly taken by something that has since gone. Nothing of this
        // request is running, and saying so is the only honest answer: adopting a row would report a
        // start that did not happen, and rethrowing would put a duplicate-key error in front of a
        // person who asked for a task to run. A retry re-derives the same id.
          throw new ConflictException(
            `task ${uuidToBase62(task.id)} could not be started: its execution claim was taken and ` +
              'released while this request was writing, so nothing of it is running. Start the task ' +
              'again',
          );
        }
      }
    } finally {
      // Every way out of that loop except a session of this request's own making: the winner-read
      // returning somebody else's row, a foreign claim, a released claim, a rethrown error. In all
      // of them these bytes were adopted by nothing, and the session that WAS returned already has
      // its own copies from the request that made it — so leaving them would add a set of the
      // task's design mocks per losing delivery, attached to nothing and deleted by nothing.
      if (!landed) await this.discardTaskAttachmentCopies(ownerId, copies);
    }
  }

  private async assertOwnedAttachments(ownerId: string, attachmentIds?: string[]): Promise<void> {
    const ids = [...new Set(attachmentIds ?? [])];
    if (!ids.length) return;
    const count = await this.prisma.attachment.count({ where: { ownerId, id: { in: ids } } });
    if (count !== ids.length) throw new NotFoundException('attachment not found');
  }

  /** Copy, never move, so a task can reuse conversation or task inputs without changing history. */
  private async copyAttachmentsToTask(
    tx: Prisma.TransactionClient,
    ownerId: string,
    taskId: string,
    attachmentIds?: string[],
  ): Promise<void> {
    const ids = [...new Set(attachmentIds ?? [])];
    if (!ids.length) return;
    const sources = await tx.attachment.findMany({
      where: { ownerId, id: { in: ids } },
      select: { id: true, mimeType: true, sizeBytes: true, width: true, height: true, fileName: true, sha256: true, data: true, fileBundleId: true, expiredAt: true },
    });
    // Rechecked in the task's transaction: deletion after preflight must roll back the task too.
    if (sources.length !== ids.length) throw new NotFoundException('attachment not found');
    // A copy holds the bytes it names, so one of a file with a tombstone would name bytes on their way out, or gone.
    if (sources.some((source) => source.expiredAt)) {
      throw new BadRequestException('an expired file cannot be a task input: upload it again, or pin it first if its bytes are still kept');
    }
    // A folder bundle's row is its manifest, and a copy would be a list of files the new task cannot read.
    if (sources.some((source) => source.fileBundleId === source.id)) {
      throw new BadRequestException('a folder bundle cannot be a task input: pass the ids of the files in it, individually');
    }
    const byId = new Map(sources.map((source) => [source.id, source]));
    for (const id of ids) {
      const source = byId.get(id)!;
      await tx.attachment.create({
        data: {
          ownerId, taskId,
          mimeType: source.mimeType,
          sizeBytes: source.sizeBytes,
          width: source.width,
          height: source.height,
          fileName: source.fileName,
          // The same stored bytes as the source; only a row from before Drive carries `data`.
          sha256: source.sha256,
          data: source.data,
        },
        select: { id: true },
      });
    }
  }

  /**
   * Copy a task's input attachments (design mocks, specs) for one run of it.
   *
   * COPIES, never moves. A task outlives every session that runs it — a retry, a successor and a
   * verification each open their own — so the task-scoped rows are a template that stays put, and
   * what a run receives is its own set. Moving them would hand the second run an empty task, and
   * would put the only copy of the user's picture behind whichever session's lifecycle claimed it
   * first; `auto-retry.service.ts#copyAttachments` copies for the same reason at a smaller scale.
   *
   * `sessionId` null yields unscoped rows for `sessions.create` to adopt; a session id yields rows
   * already scoped to it, which is what `createTurn`/`resume` require of an attachment they link.
   * Returns [] for a task with no inputs, so a caller pays one indexed read and nothing else.
   *
   * A copy is a ROW, never the bytes again (docs/drive-design.md §2.1): it names the template's
   * stored bytes by their sha256, and the bytes are read by neither. A template from before Orbit
   * Files, whose bytes are still in `data`, has them kept in the file store the first time it is
   * copied (`FilesService.referenceOf`), and is copied the same way from then on.
   */
  private async copyTaskAttachments(taskId: string, sessionId: string | null): Promise<string[]> {
    const inputs = await this.prisma.attachment.findMany({
      where: { taskId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, ownerId: true, mimeType: true, sizeBytes: true, width: true, height: true, fileName: true, sha256: true },
    });
    const copies: string[] = [];
    for (const a of inputs) {
      const copy = await this.prisma.attachment.create({
        data: {
          ownerId: a.ownerId,
          sessionId,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
          width: a.width,
          height: a.height,
          fileName: a.fileName,
          sha256: await this.files.referenceOf(a),
        },
        select: { id: true },
      });
      copies.push(copy.id);
    }
    await flagDriveUsage(this.prisma, [...new Set(inputs.map((a) => a.ownerId))]);
    return copies;
  }

  /** Drop copies made for a dispatch that did not happen. `turnId: null` is the whole guard: one
   *  that did reach a turn is that turn's image now, not this dispatch's to delete. */
  private async discardTaskAttachmentCopies(ownerId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    try {
      await this.prisma.attachment.deleteMany({ where: { id: { in: ids }, turnId: null } });
      await flagDriveUsage(this.prisma, [ownerId]);
    } catch {
      // Bytes nobody will ever see, in the failure path of a dispatch that has its own answer to
      // give. Losing the cleanup must not replace that answer; the session's deletion collects
      // an adopted copy, and an unadopted one is unreachable by every read.
    }
  }

  /**
   * The receipt for this request, opened if it does not exist yet.
   *
   * Returns the row as it stands. `COMPLETED` is the whole answer and the caller must return it
   * BEFORE any mutable check — that is what makes a repeat of one press the same request rather
   * than a fresh evaluation of a world that has moved. `IN_FLIGHT` is not a latch: an attempt that
   * crashed leaves one, and the caller resolves it from the artifacts this request names.
   *
   * The insert is `ON CONFLICT DO NOTHING` followed by a read, so two deliveries landing together
   * settle it with the primary key rather than with an exception that would abort whatever
   * transaction they were in.
   */
  /** Whether this caller has already pressed with this token, whatever became of what it pressed on. */
  private async hasRunReceipt(ownerId: string, actionKind: string, requestToken: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "task_run_request"
       WHERE "owner_id" = ${ownerId}::uuid
         AND "action_kind" = ${actionKind}
         AND "request_token" = ${requestToken}`;
    return rows.length > 0;
  }

  private async leaseRunRequest(
    ownerId: string,
    actionKind: string,
    requestToken: string,
    fingerprint: string,
  ): Promise<TaskRunLease> {
    await this.prisma.$executeRaw`
      INSERT INTO "task_run_request" ("owner_id", "action_kind", "request_token", "fingerprint")
      VALUES (${ownerId}::uuid, ${actionKind}, ${requestToken}, ${fingerprint})
      ON CONFLICT DO NOTHING`;
    const holder = `${process.pid}:${randomUUID()}`;
    // ONE STATEMENT, and ONE CLOCK — PostgreSQL's.
    //
    // The statement decides "is it answered / is somebody answering it / may I answer it" off the
    // row rather than off a read this caller then acts on. The clock is the server's for a reason
    // the lease cannot survive without: two apiservers whose wall clocks differ by more than the
    // lease would take each other's requests over — the fast one declares a live lease expired, the
    // slow one keeps extending one it has lost — and "one evaluator at a time" would be a property
    // of NTP. `statement_timestamp()` is the same instant for both.
    const [taken] = await this.prisma.$queryRaw<Array<{
      attempt: number; status: 'OPEN' | 'BOUND'; target: unknown; fingerprint: string;
    }>>`
      UPDATE "task_run_request"
         SET "lease_holder" = ${holder},
             "lease_expires_at" =
               statement_timestamp() + make_interval(secs => ${TASK_RUN_LEASE_MS / 1000}),
             "attempt" = "attempt" + 1,
             "updated_at" = statement_timestamp()
       WHERE "owner_id" = ${ownerId}::uuid
         AND "action_kind" = ${actionKind}
         AND "request_token" = ${requestToken}
         AND "status" <> 'COMPLETED'
         AND ("lease_holder" IS NULL OR "lease_expires_at" <= statement_timestamp())
      RETURNING "attempt", "status", "target", "fingerprint"`;
    if (taken) {
      // One name, one request. A repeat carrying a different payload is refused rather than
      // answered from a row that describes something else.
      if (taken.fingerprint !== fingerprint) {
        await this.releaseRunRequest({
          ownerId, actionKind, requestToken, leaseHolder: holder, attempt: taken.attempt,
        });
        throw taskRunTokenMismatch(actionKind, requestToken);
      }
      return {
        held: true,
        claim: { ownerId, actionKind, requestToken, leaseHolder: holder, attempt: taken.attempt },
        status: taken.status,
        target: taken.target,
      };
    }
    const [row] = await this.prisma.$queryRaw<Array<TaskRunReceipt>>`
      SELECT "fingerprint", "status", "target", "result"
        FROM "task_run_request"
       WHERE "owner_id" = ${ownerId}::uuid
         AND "action_kind" = ${actionKind}
         AND "request_token" = ${requestToken}`;
    if (!row) throw new Error(`run receipt for ${actionKind}:${requestToken} vanished`);
    if (row.fingerprint !== fingerprint) throw taskRunTokenMismatch(actionKind, requestToken);
    if (row.status === 'COMPLETED') return { held: false, result: row.result };
    // Somebody else is evaluating it, and this delivery must not evaluate it a second time — that
    // is how two deliveries of one press end up applying two different effects and freezing one of
    // them as the answer.
    throw taskRunInProgress(actionKind, requestToken);
  }

  /**
   * Write down the plan, fenced, and hand back the one that is in force.
   *
   * A holder whose lease expired mid-evaluation loses this compare-and-set to whoever took over,
   * and reads the target that takeover bound — so two evaluators cannot disagree about what the
   * request is doing even when they overlapped.
   */
  private async bindRunRequest(claim: TaskRunClaim, target: unknown): Promise<unknown | null> {
    await this.prisma.$executeRaw`
      UPDATE "task_run_request"
         SET "status" = 'BOUND',
             "target" = ${JSON.stringify(target)}::jsonb,
             "bound_at" = statement_timestamp(),
             "updated_at" = statement_timestamp()
       WHERE "owner_id" = ${claim.ownerId}::uuid
         AND "action_kind" = ${claim.actionKind}
         AND "request_token" = ${claim.requestToken}
         AND "status" = 'OPEN'
         AND "lease_holder" = ${claim.leaseHolder}
         AND "attempt" = ${claim.attempt}`;
    // What the ROW says, and only that. A holder that lost this compare-and-set — its lease
    // expired, somebody took over, that takeover bound its own plan — must carry out the plan in
    // force, not the one it computed; and a row that is somehow still unbound means this delivery
    // no longer owns the request at all, which is a refusal rather than a licence.
    const [row] = await this.prisma.$queryRaw<Array<{ target: unknown }>>`
      SELECT "target" FROM "task_run_request"
       WHERE "owner_id" = ${claim.ownerId}::uuid
         AND "action_kind" = ${claim.actionKind}
         AND "request_token" = ${claim.requestToken}
         AND "status" <> 'OPEN'`;
    return row?.target ?? null;
  }

  /**
   * Give back a bound CREATE plan that is stale, so this delivery plans afresh. True when it did.
   *
   * THE RULE. A bound plan is normally carried out exactly as bound, never re-planned: that is what
   * makes a takeover of a half-done create finish the same create. But a plan whose create was
   * refused before it wrote anything — Claude Code signed out on the runner, an engine the provider
   * cannot run — stays BOUND (releaseRunRequest keeps the target), and a pin change does not move the
   * task's dispatch epoch, so the same refused plan used to be replayed on every pass for as long as
   * the token named the moment, whatever the task now said (2026-11-18: one `dep:` request at attempt
   * 908, replaying a Claude plan for a task re-pinned to Cursor). So a bound plan is abandoned when
   * BOTH hold:
   *
   *  1. it no longer describes the task: a dispatch-relevant pin changed since it was bound
   *     (staleCreatePlan). Nothing else counts. The other facts a plan was decided with — the
   *     prerequisites, the hold, the schedule — are the ones a takeover must not re-read, and a plan
   *     on unchanged pins replays to the same create whatever refused it last time.
   *  2. its effect provably never happened, and never can: the Session the plan names does not
   *     exist. That read is sound only because this delivery holds the lease. The Session insert
   *     proves its own lease inside its transaction with `SELECT … FOR UPDATE` on this request's row
   *     (SessionsService.assertFenceHeld), so an older holder's create either committed before this
   *     lease was taken — the lease UPDATE waited for its lock, and the read below sees the row — or
   *     it will find its holder replaced and write nothing. A plan whose Session exists, or whose
   *     create is in flight, is therefore still taken over, never replaced.
   *
   * Given back by a compare-and-set fenced on this lease, BOUND -> OPEN with the target cleared, so
   * the fresh plan is bound by the ordinary `bindRunRequest` and every gate in `executeLeased` is
   * asked again — the moment fence included. The token, and so the Session id a fresh CREATE names,
   * stays the same. Only single-run CREATE plans: a RESUME or ADOPT names a run that exists, a
   * stand-down is not judged, and a bulk Run's items are judged by replanStaleBatchItems.
   *
   * signedOutGate and quotaGate judge the same rule (boundPlansInForce), so the sweep's holds and
   * this dispatch agree about which plan will run.
   */
  private async abandonStaleCreatePlan(
    ownerId: string,
    lease: Extract<TaskRunLease, { held: true }>,
  ): Promise<boolean> {
    const run = readExecuteTarget(lease.target);
    if (!run || run.plan.kind !== 'CREATE') return false;
    if (await this.readOwnRun(ownerId, { id: run.taskId, title: run.title }, run.plan.sessionId)) return false;
    const task = await this.prisma.task.findFirst({
      where: { id: run.taskId, ownerId },
      select: { ...taskPlacementSelect, assignee: { select: { id: true, ...taskBindingSelect(true) } } },
    });
    if (!task) return false;
    const start = await this.previewTaskMachine(taskRouteReads(this.prisma, ownerId, this.now()), task, run.prompt);
    const stale = staleCreatePlan(run, task, start);
    if (!stale) return false;
    const reopened = await this.prisma.$executeRaw`
      UPDATE "task_run_request"
         SET "status" = 'OPEN', "target" = NULL, "bound_at" = NULL,
             "updated_at" = statement_timestamp()
       WHERE "owner_id" = ${lease.claim.ownerId}::uuid
         AND "action_kind" = ${lease.claim.actionKind}
         AND "request_token" = ${lease.claim.requestToken}
         AND "status" = 'BOUND'
         AND "lease_holder" = ${lease.claim.leaseHolder}
         AND "attempt" = ${lease.claim.attempt}`;
    // Lost the lease in between: the request is somebody else's to carry out, as bound.
    if (reopened === 0) throw taskRunInProgress(lease.claim.actionKind, lease.claim.requestToken);
    this.logger.log(
      `task ${uuidToBase62(run.taskId)}: run request ${lease.claim.requestToken} had a bound plan that never ` +
        `created its session and no longer matches the task (${stale}); planning it again`,
    );
    return true;
  }

  /**
   * Keep the right to evaluate, and say honestly when it is gone.
   *
   * A press over many tasks can take longer than one lease, and the danger is not that it stops —
   * it is that it keeps going beside the takeover that replaced it. So the holder re-proves itself
   * before each effect, and a `false` here means STOP: the request now belongs to somebody else.
   */
  private async renewRunRequest(claim: TaskRunClaim): Promise<boolean> {
    const renewed = await this.prisma.$executeRaw`
      UPDATE "task_run_request"
         SET "lease_expires_at" =
               statement_timestamp() + make_interval(secs => ${TASK_RUN_LEASE_MS / 1000}),
             "updated_at" = statement_timestamp()
       WHERE "owner_id" = ${claim.ownerId}::uuid
         AND "action_kind" = ${claim.actionKind}
         AND "request_token" = ${claim.requestToken}
         AND "status" <> 'COMPLETED'
         AND "lease_holder" = ${claim.leaseHolder}
         AND "attempt" = ${claim.attempt}`;
    return renewed > 0;
  }

  /** Give the right to evaluate back, so a refused request can be asked again immediately. */
  private async releaseRunRequest(claim: TaskRunClaim): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "task_run_request"
         SET "lease_holder" = NULL, "lease_expires_at" = NULL,
             "updated_at" = statement_timestamp()
       WHERE "owner_id" = ${claim.ownerId}::uuid
         AND "action_kind" = ${claim.actionKind}
         AND "request_token" = ${claim.requestToken}
         AND "status" <> 'COMPLETED'
         AND "lease_holder" = ${claim.leaseHolder}
         AND "attempt" = ${claim.attempt}`;
  }

  /**
   * Freeze what this door answered, so every later delivery of the same request answers the same.
   *
   * Compare-and-set on `IN_FLIGHT`: two deliveries that both got as far as producing an answer
   * agree about it — they name the same artifacts — and the first one to land is the one the
   * receipt keeps, rather than the last one to finish.
   */
  private async completeRunReceipt<T>(claim: TaskRunClaim, result: T): Promise<T> {
    await this.prisma.$executeRaw`
      UPDATE "task_run_request"
         SET "status" = 'COMPLETED',
             "result" = ${JSON.stringify(result)}::jsonb,
             "lease_holder" = NULL,
             "lease_expires_at" = NULL,
             "updated_at" = statement_timestamp()
       WHERE "owner_id" = ${claim.ownerId}::uuid
         AND "action_kind" = ${claim.actionKind}
         AND "request_token" = ${claim.requestToken}
         AND "status" <> 'COMPLETED'
         AND "lease_holder" = ${claim.leaseHolder}
         AND "attempt" = ${claim.attempt}`;
    // READ BACK, always, and return what the row says rather than what this call computed. A holder
    // that lost its lease mid-flight loses this compare-and-set too, and returning its own local
    // answer would hand a caller a result the request does not have — the exact half-success this
    // whole unit exists to remove, one layer up.
    const [row] = await this.prisma.$queryRaw<Array<{ result: unknown }>>`
      SELECT "result" FROM "task_run_request"
       WHERE "owner_id" = ${claim.ownerId}::uuid
         AND "action_kind" = ${claim.actionKind}
         AND "request_token" = ${claim.requestToken}
         AND "status" = 'COMPLETED'`;
    // No durable answer, no answer. This delivery lost its lease and the takeover that replaced it
    // has not finished, so the only true things to say are "not yet" and "ask again" — returning
    // the value THIS call computed would hand a caller a result the request does not have, which is
    // the same half-success the recovery below it exists to remove.
    if (!row) throw taskRunInProgress(claim.actionKind, claim.requestToken);
    return row.result as T;
  }

  /**
   * After a plan failed to apply: did it in fact happen, can it never happen, or is it worth
   * coming back for?
   *
   * Read off the plan's OWN artifact, by the id the plan named, and per kind — because "the target
   * is gone" means different rows for different plans:
   *
   *  - `CREATE` names a Session it writes. If that row is there the write landed after all (a lost
   *    response, a retry that raced its own predecessor); if it is not and the TASK is gone, the
   *    insert names a row `session_task_id_fkey` will refuse for ever.
   *  - `RESUME` names a turn on somebody else's Session. If the turn is there the delivery landed;
   *    if the Session has been hard-deleted, or has reached a terminal status, it can never receive
   *    that turn — a run that has ended is not revived, which is the rule this whole unit is built
   *    on. Checking only the TASK would miss both, and leave the request replaying for ever.
   *  - `ADOPT` writes nothing, so nothing it could fail at is reachable here; it is still answered
   *    from its own row rather than assumed.
   *
   * Everything else is transient by default. That is the safe direction: a request left BOUND is
   * re-attempted, while a request wrongly frozen is a run that never happens.
   */
  private async resolveAppliedArtifact(
    ownerId: string,
    task: TaskRunTarget,
    plan: TaskRunPlan,
  ): Promise<
    | { kind: 'DONE'; sessionId: string }
    | { kind: 'GONE'; why: string }
    | { kind: 'TRANSIENT' }
  > {
    if (plan.kind === 'RESUME') {
      if (await this.hasTurn(plan.sessionId, plan.turnId)) {
        return { kind: 'DONE', sessionId: plan.sessionId };
      }
      const target = await this.prisma.session.findUnique({
        where: { id: plan.sessionId },
        select: { id: true },
      });
      // Only a row that is GONE is monotone. A terminal status is NOT: `SessionsService.resume`
      // revives an ended run deliberately, so freezing a tombstone on it would answer a request
      // that could still be carried out — and answer it wrongly, for ever.
      if (!target) return { kind: 'GONE', why: 'the run it was to continue has been deleted' };
      return { kind: 'TRANSIENT' };
    }
    const mine = await this.readOwnRun(ownerId, task, plan.sessionId);
    if (mine) return { kind: 'DONE', sessionId: mine.id };
    const stillThere = await this.prisma.task.findFirst({
      where: { id: task.id }, select: { id: true },
    });
    if (stillThere) return { kind: 'TRANSIENT' };
    // READ COMMITTED, so the two reads above are two instants: another delivery could have
    // committed this request's Session between them, and the task could have been deleted after
    // that — `session_task_id_fkey` is `ON DELETE SET NULL`, so the winner survives with a null
    // `task_id` and the first read simply missed it. Asked again HERE, after the task is known
    // absent, the answer is monotone in the direction that matters: with no task row, no further
    // insert can name it, so a winner that is not there now can never appear.
    const late = await this.readOwnRun(ownerId, task, plan.sessionId);
    if (late) return { kind: 'DONE', sessionId: late.id };
    return { kind: 'GONE', why: 'the task has been deleted' };
  }

  /**
   * Somebody else's run holds this task. Said once, in one shape, from both doors that can see it.
   *
   * The pre-insert read and the post-`P2002` read reach the same fact by different routes, and they
   * used to answer it with two different sentences — so a client could not tell "wait for the run
   * that is going" from "you reused a triggerId" without parsing English. The payload carries a
   * stable code, the row in the way as a PUBLIC id, and what to do about it.
   */
  private foreignClaimRefusal(
    task: TaskRunTarget,
    workspace: { id: string },
    holder: {
      id: string;
      status?: RunStatus;
      workspaceId?: string | null;
      /** The engine the holder runs on, recorded or derived; null when nobody can tell. */
      engine?: AgentProvider | null;
      provider?: string | null;
      model?: string | null;
      startsTaskWork?: boolean;
      cancelRequestedAt?: Date | null;
    },
  ): ConflictException {
    const taskPublicId = uuidToBase62(task.id);
    const sessionPublicId = uuidToBase62(holder.id);
    // A run's engine and provider are fixed for its lifetime, so a holder on another pair is not this
    // task's work being done — it is the previous pin still running. This deployment has shipped a
    // provider mix-up before; reporting that as success is how it happens again. Its own code,
    // because the remedy differs: waiting fixes it, and so does clearing the pin. Compared as the pair
    // (docs/provider-engine-contract.md §3.5): the same key under another engine is another run.
    const conflict = holder.provider != null
      ? pinConflict(task, { engine: holder.engine ?? null, provider: holder.provider })
      : null;
    if (conflict) {
      return taskRunPinConflict({
        taskPublicId, sessionPublicId, field: 'provider',
        pinned: conflict.pinned, running: conflict.running,
      });
    }
    if (task.model != null && holder.model !== undefined && holder.model !== task.model) {
      return taskRunPinConflict({
        taskPublicId, sessionPublicId, field: 'model',
        pinned: task.model, running: holder.model ?? 'the agent default',
      });
    }
    return taskAlreadyRunning({
      taskPublicId,
      sessionPublicId,
      sessionStatus: holder.status ?? RunStatus.RUNNING,
      onAnotherAgent: holder.workspaceId != null && holder.workspaceId !== workspace.id,
      ending: holder.cancelRequestedAt != null,
      notWork: holder.startsTaskWork === false,
    });
  }

  /**
   * Did THIS request already put its turn on that run?
   *
   * The durable result of a delivery to a paused run, read by the same key the delivery is written
   * under (`taskRunResumeTurnId`) and made exact by `conversation_turn (session_id,
   * client_turn_id)`. Without it a repeat of one press reads a run that is live again — because its
   * own turn woke it — and refuses it as somebody else's work.
   */
  private hasDeliveredResumeTurn(requestToken: string, sessionId: string): Promise<boolean> {
    return this.hasTurn(sessionId, taskRunResumeTurnId(requestToken, sessionId));
  }

  /** Is that turn already on that session? `(session_id, client_turn_id)` is unique. */
  private async hasTurn(sessionId: string, clientTurnId: string): Promise<boolean> {
    const turn = await this.prisma.conversationTurn.findUnique({
      where: { sessionId_clientTurnId: { sessionId, clientTurnId } },
      select: { id: true },
    });
    return turn != null;
  }

  /**
   * The Session THIS request already has, if it has one.
   *
   * No status, no `deleted_at`, no ordering: every filter here is a property that MOVES while the
   * lookup is being made, and the request is entitled to its Session in every state a Session can
   * be in — which is the whole repair this unit makes.
   *
   * The id is the authority, because the id IS the request: nothing else can hold it. Owner and
   * task are CHECKED rather than filtered on, so a row that belongs to something else is reported
   * as absent and refused by the caller instead of being handed over as this caller's run.
   *
   * And the task check is only a collision guard, so it holds its tongue when the task is GONE.
   * `session_task_id_fkey` is `ON DELETE SET NULL`: deleting a task tombstones its runs rather than
   * destroying them, and requiring `task_id` to still match would make this request unable to find
   * the Session IT CREATED — after which it would try to create a second one against a task that no
   * longer exists and fail on the foreign key, for ever, under a token that can never answer. A
   * null `task_id` is not somebody else's row; it is this row, outliving what it ran.
   */
  private async readOwnRun(
    ownerId: string,
    task: TaskRunTarget,
    desiredSessionId: string,
  ): Promise<{ id: string; status: RunStatus } | null> {
    const row = await this.prisma.session.findUnique({
      where: { id: desiredSessionId },
      select: { id: true, taskId: true, ownerId: true, ...LEGACY_STATUS_SELECT },
    });
    if (!row || row.ownerId !== ownerId) return null;
    if (row.taskId != null && row.taskId !== task.id) return null;
    // The word derived from the facts (plan §3.1), for the log lines that name it.
    return { id: row.id, status: legacySessionStatus(row) };
  }

  /**
   * §13.8: work off the @-mention delivery ledger.
   *
   * At-least-once with an idempotent landing. Three things make it exactly-once in effect:
   *
   *  - `(comment_id, workspace_id)` is unique, so there is one row per mention however many
   *    comments, retries or workers exist;
   *  - the turn carries a FIXED `clientTurnId` derived from the delivery id, and
   *    `conversation_turn (session_id, client_turn_id)` is unique — so a worker that crashes
   *    between writing the turn and marking the row DELIVERED writes no second turn on retry;
   *  - the session it lands in is remembered on the row, so a retry continues the same
   *    conversation instead of opening another.
   *
   * Runs on the same timer as the other three sweeps (see `onModuleInit`) and is kicked directly
   * after a comment commits. The kick is an optimisation; the timer is the guarantee.
   */
  async deliverMentions(now = new Date(), tick?: LoopTick): Promise<void> {
    const holder = `${process.pid}:${randomUUID()}`;
    // Claim with SKIP LOCKED so two apiservers sweep the same table without either waiting, and
    // with a lease so a worker that dies mid-delivery frees its rows by expiry rather than
    // stranding them. `attempts` is spent HERE, on the claim: an attempt is a try, and a worker
    // that died having tried is not entitled to an unlimited number of them.
    // A delivery whose worker keeps dying before it can decide anything spends no budget and would
    // be re-leased for ever. `claims` bounds that: at the cap the row goes DEAD here, in the same
    // statement that would otherwise have handed it out again, so the loop cannot outlive it.
    await this.prisma.$executeRaw`
      UPDATE "task_comment_mention_delivery"
         SET "status" = 'DEAD',
             "error_code" = 'CLAIM_LOOP',
             "required_action" = 'inspect why the delivery worker is dying on this row, then re-file the mention',
             "last_error" = 'leased ' || "claims" ||
               ' times without reaching a decision — a worker is dying on this delivery',
             "lease_holder" = NULL, "lease_expires_at" = NULL, "updated_at" = ${now}
       WHERE "status" IN ('PENDING', 'DELIVERING', 'SESSION_CREATED', 'QUEUED', 'BLOCKED')
         AND "claims" >= ${MENTION_DELIVERY_MAX_CLAIMS}
         AND ("lease_expires_at" IS NULL OR "lease_expires_at" <= ${now})`;

    // ONE ROW PER CLAIM. A batch of twenty delivered serially would let the tail's lease expire
    // while the head was still working, and a second sweep would take rows this one still believes
    // it owns. Claiming one at a time makes the lease cover exactly the work it is protecting.
    const claimed: Array<{
      id: string; commentId: string; taskId: string; workspaceId: string; ownerId: string;
      attempts: number; desiredSessionId: string | null; targetSessionId: string | null;
    }> = [];
    for (let taken = 0; taken < MENTION_DELIVERY_PER_SWEEP; taken += 1) {
      const [row] = await this.prisma.$queryRaw<Array<{
        id: string; commentId: string; taskId: string; workspaceId: string; ownerId: string;
        attempts: number; desiredSessionId: string | null; targetSessionId: string | null;
      }>>(Prisma.sql`
        UPDATE "task_comment_mention_delivery" d
           SET "status" = 'DELIVERING',
               -- Only a lease that expired while still DELIVERING is a crash. A poll of a
               -- SESSION_CREATED row, or a retry of a BLOCKED one, is this system working — and
               -- counting those would drive a healthy delivery to DEAD by waiting for a runner.
               "claims" = d."claims" + CASE WHEN d."status" = 'DELIVERING' THEN 1 ELSE 0 END,
               "lease_holder" = ${holder},
               "lease_expires_at" = ${new Date(Date.now() + MENTION_DELIVERY_LEASE_MS)},
               "updated_at" = ${new Date()}
         WHERE d."id" = (
           SELECT c."id" FROM "task_comment_mention_delivery" c
            WHERE c."status" IN ('PENDING', 'DELIVERING', 'SESSION_CREATED', 'QUEUED', 'BLOCKED')
              AND c."next_attempt_at" <= ${now}
              AND c."claims" < ${MENTION_DELIVERY_MAX_CLAIMS}
              AND (c."lease_expires_at" IS NULL OR c."lease_expires_at" <= ${new Date()})
              AND NOT (c."id" = ANY (${claimed.map((d) => d.id)}::uuid[]))
            ORDER BY c."next_attempt_at", c."created_at"
            LIMIT 1
            FOR UPDATE SKIP LOCKED
         )
        RETURNING d."id", d."comment_id" AS "commentId", d."task_id" AS "taskId",
                  d."workspace_id" AS "workspaceId", d."owner_id" AS "ownerId",
                  d."attempts", d."desired_session_id" AS "desiredSessionId",
                  d."target_session_id" AS "targetSessionId"
      `);
      if (!row) break;
      claimed.push(row);
      tick?.handled(1);
      try {
        const landed = await this.deliverOneMention(row, holder);
        // CAS on the lease. Zero rows means this worker's lease expired and somebody else owns the
        // row now — its DELIVERED, its DEAD or its target must not be overwritten by a worker that
        // has already been replaced. Stand down; the owner finishes the job.
        //
        // SESSION_CREATED, not DELIVERED, when the conversation exists but no turn does: the
        // runner has not claimed it yet, and 0131's CHECK refuses a DELIVERED with no turn.
        const settled = await this.prisma.$executeRaw`
          UPDATE "task_comment_mention_delivery"
             SET "status" = ${landed.consumed
                   ? 'DELIVERED'
                   : landed.turnId ? 'QUEUED' : 'SESSION_CREATED'}
                   ::"task_comment_mention_delivery_status",
                 "turn_id" = ${landed.turnId}::uuid,
                 "target_session_id" = ${landed.sessionId}::uuid,
                 -- The conversation exists; what has not happened yet is the runner claiming it
                 -- and seeding the prompt turn. That is waiting, not failing, so waits advances the
                 -- backoff and neither budget is touched. claims resets: this worker settled.
                 -- Anything short of consumed is a wait: the turn is queued, or the session has
                 -- not been claimed. Both advance the backoff and spend no budget.
                 "waits" = CASE WHEN ${landed.consumed} THEN "waits" ELSE "waits" + 1 END,
                 "claims" = 0,
                 "error_code" = NULL, "required_action" = NULL, "last_error" = NULL,
                 "lease_holder" = NULL, "lease_expires_at" = NULL,
                 -- Backoff on the wait generation, not a fixed poll. A runner that is offline, or
                 -- a queue that has stalled, would otherwise be asked every fifteen seconds for
                 -- ever — a hot loop whose only output is load. Waiting still costs no budget.
                 "next_attempt_at" = CASE WHEN ${landed.consumed} THEN "next_attempt_at"
                   ELSE now() + make_interval(secs =>
                     LEAST(${MENTION_DELIVERY_MAX_BACKOFF_MS} / 1000.0,
                           ${MENTION_DELIVERY_TURN_POLL_MS} / 1000.0
                             * power(2, LEAST(12, "waits")))) END,
                 "updated_at" = ${new Date()}
           WHERE "id" = ${row.id}::uuid
             AND "status" = 'DELIVERING' AND "lease_holder" = ${holder}`;
        if (settled === 0) {
          this.logger.warn(`mention delivery ${row.id} was taken over mid-flight; standing down`);
        } else {
          // §13.8's state is shown on the task, so a change to it is a change to the task. Without
          // this an open panel only refreshes while a session is busy, and a delivery that went
          // BLOCKED or DELIVERED in between would sit there stale — a status nobody sees change is
          // barely better than the log line it replaced.
          this.publishKnownTaskRows(row.ownerId, [row.taskId]);
        }
      } catch (error) {
        await this.parkMentionDelivery(row, holder, error);
      }
    }
    return;

  }

  /**
   * Record why a delivery did not land, and when to try again.
   *
   * Two kinds of "not now", and only one of them spends the budget:
   *
   *   AVAILABILITY — no runner bound, a provider down, a project mid-reconcile. None of these is
   *     the mention's fault and all clear by themselves, so the attempt is REFUNDED. Eight tries at
   *     a rising backoff is about twenty minutes, and a runner being down for an afternoon is not
   *     a reason to give up on a message somebody sent;
   *   everything else — a real refusal. The budget is finite so a permanently undeliverable row
   *     ends up DEAD and visible rather than retried for ever.
   *
   * The park itself is CAS'd on the lease for the same reason the success path is.
   */
  private async parkMentionDelivery(
    delivery: { id: string; attempts: number; ownerId: string; taskId: string },
    holder: string,
    error: unknown,
  ): Promise<void> {
    const reason = error instanceof Error ? error.message : String(error);
    const code = error instanceof MentionUndeliverable ? error.code : 'DELIVERY_FAILED';
    const availability = error instanceof MentionUndeliverable && error.availability;
    const requiredAction = error instanceof MentionUndeliverable ? error.requiredAction : null;
    // Both counters move INSIDE the CAS, and DEAD is decided from what the database actually wrote.
    // Computing either from the value this worker read would be a lost update the moment two
    // workers touch one row — and would put "is the budget spent" a generation behind the counter
    // that answers it.
    //
    // Availability advances `waits` (the backoff) and leaves `attempts` alone, so a runner that is
    // down for an afternoon costs a message nothing. Everything else spends the budget.
    const [parked] = await this.prisma.$queryRaw<Array<{ attempts: number; status: string }>>(
      Prisma.sql`
        UPDATE "task_comment_mention_delivery"
           SET "attempts" = "attempts" + ${availability ? 0 : 1},
               "waits" = "waits" + ${availability ? 1 : 0},
               "status" = CASE
                 -- A condition that cannot change ends it now. Retrying a deleted agent seven more
                 -- times is a spinner pretending to be a mechanism.
                 WHEN ${MENTION_DELIVERY_TERMINAL_CODES.includes(code)}
                   THEN 'DEAD'::"task_comment_mention_delivery_status"
                 WHEN ${availability} THEN 'BLOCKED'::"task_comment_mention_delivery_status"
                 WHEN "attempts" + 1 >= ${MENTION_DELIVERY_MAX_ATTEMPTS}
                   THEN 'DEAD'::"task_comment_mention_delivery_status"
                 ELSE 'BLOCKED'::"task_comment_mention_delivery_status"
               END,
               -- A landing that is spent releases its binding, so the retry picks a new one
               -- instead of returning to a session that has already ended with the message unread.
               "desired_session_id" = CASE WHEN ${MENTION_DELIVERY_REBIND_CODES.includes(code)}
                 THEN NULL ELSE "desired_session_id" END,
               "target_session_id" = CASE WHEN ${MENTION_DELIVERY_REBIND_CODES.includes(code)}
                 THEN NULL ELSE "target_session_id" END,
               "turn_id" = CASE WHEN ${MENTION_DELIVERY_REBIND_CODES.includes(code)}
                 THEN NULL ELSE "turn_id" END,
               "error_code" = ${code},
               "required_action" = ${requiredAction},
               "last_error" = ${reason.slice(0, 2_000)},
               "next_attempt_at" = now() + make_interval(secs =>
                 LEAST(${MENTION_DELIVERY_MAX_BACKOFF_MS} / 1000.0,
                       10 * power(2, LEAST(20, ${availability ? 0 : 1} * "attempts" + "waits")))),
               -- Reaching a decision is proof this worker did not crash, so the CONSECUTIVE
               -- crash count starts again. Without the reset, sixty-four ordinary waits for a
               -- runner would eventually be indistinguishable from sixty-four dying workers.
               "claims" = 0,
               "lease_holder" = NULL, "lease_expires_at" = NULL, "updated_at" = ${new Date()}
         WHERE "id" = ${delivery.id}::uuid
           AND "status" = 'DELIVERING' AND "lease_holder" = ${holder}
        RETURNING "attempts", "status"::text AS "status"
      `,
    );
    if (!parked) return;
    this.publishKnownTaskRows(delivery.ownerId, [delivery.taskId]);
    this.logger.warn(
      `mention delivery ${delivery.id} ${parked.status === 'DEAD' ? 'gave up' : 'parked'} ` +
        `(${code}) after ${parked.attempts} attempt(s): ${reason}`,
    );
  }

  /**
   * Put one mention in front of one agent, at-least-once with an idempotent landing.
   *
   * The ORDER is the whole design, and every step is written so a crash between any two of them
   * leaves a state the next attempt reads correctly:
   *
   *  1. bind the target session id FIRST, under the lease. A crash after this leaves a binding and
   *     no session; the retry creates the session with the SAME id. A crash after the create
   *     leaves both, and the retry finds the session. Binding afterwards — which is what this did
   *     first — meant a crash in between opened a second conversation on every retry;
   *  2. deliver the turn under a FIXED `clientTurnId` derived from the delivery id. A crash before
   *     the ledger is marked writes no second turn, because `(session_id, client_turn_id)` is
   *     unique;
   *  3. the caller marks DELIVERED, CAS'd on the lease.
   *
   * A remembered target that has since ENDED is never revived — §13.6's rule about history applies
   * to conversations too. If the fixed turn is already in it the delivery is simply complete; if
   * not, a new conversation is opened and the binding moves.
   */
  private async deliverOneMention(
    // Reassigned once: a remembered target that ended is rotated away from, and the fresh-create
    // path below must not then reuse its id.
    // eslint-disable-next-line no-param-reassign
    delivery: {
      id: string; commentId: string; taskId: string; workspaceId: string; ownerId: string;
      desiredSessionId: string | null; targetSessionId: string | null;
    },
    holder: string,
  ): Promise<{ sessionId: string; turnId: string | null; consumed: boolean }> {
    // LEFT JOIN on the workspace, scoped to the owner: the mentioned id is a snapshot and may name
    // an agent that has since been deleted, or (on a hand-written comment) one belonging to
    // somebody else. Either is a fact to record, not a row to skip.
    const [comment] = await this.prisma.$queryRaw<Array<{
      body: string; taskTitle: string; workspaceModel: string | null; hasAutoMachine: boolean;
      workspaceExists: boolean; workspaceEnabled: boolean;
    }>>(Prisma.sql`
      SELECT c."body", t."title" AS "taskTitle",
             w."model" AS "workspaceModel", ${Prisma.raw(taskWorkspaceHasMachineSql('w'))} AS "hasAutoMachine",
             (w."id" IS NOT NULL) AS "workspaceExists",
             COALESCE(w."enabled", false) AS "workspaceEnabled"
        FROM "task_comment" c
        JOIN "task" t ON t."id" = c."task_id"
        LEFT JOIN "workspace" w
          ON w."id" = ${delivery.workspaceId}::uuid
         AND w."owner_id" = ${delivery.ownerId}::uuid
         AND w."deleted_at" IS NULL
       WHERE c."id" = ${delivery.commentId}::uuid
    `);
    if (!comment) throw new MentionUndeliverable('COMMENT_GONE', 'the comment no longer exists');
    if (!comment.workspaceExists) {
      // Terminal, and NOT an availability wait: a deleted agent does not come back, so retrying is
      // pretending. The row stays as the record that this mention was made and could not be
      // delivered — which is precisely what the old cascade destroyed.
      throw new MentionUndeliverable(
        'WORKSPACE_GONE',
        'the mentioned agent no longer exists',
        false,
        'mention an agent that still exists, in a new comment',
      );
    }
    if (!comment.workspaceEnabled) {
      // Availability: an agent can be disabled and re-enabled, and `SessionsService.create` refuses
      // one with a plain Forbidden. Left unmapped that reads as a delivery failure and spends the
      // budget — eight tries and DEAD — for a switch somebody flips back.
      throw new MentionUndeliverable(
        'WORKSPACE_DISABLED',
        'the mentioned agent is disabled',
        true,
        're-enable this agent; the mention then delivers itself with no further action',
      );
    }
    if (!comment.hasAutoMachine) {
      // Availability, not failure: binding a runner clears it, and the budget is not spent.
      throw new MentionUndeliverable(
        'NO_RUNNER',
        'the mentioned agent is not bound to a runner',
        true,
        'bind this agent to a runner; the mention then delivers itself with no further action',
      );
    }

    const clientTurnId = `task-comment-mention:${delivery.id}`;
    // The task id is spelled out, in Base62, in the instruction itself — not left to
    // `ORBIT_TASK_ID`. The runner does inject it for a conversation session (queue.service reads
    // `context_task_id` for exactly this), and belt-and-braces is right here: an agent that answers
    // a comment against the wrong task, or asks which task this is, is a delivery that arrived and
    // still failed.
    const publicTaskId = uuidToBase62(delivery.taskId);
    const prompt =
      `You were @-mentioned in the comments of task “${comment.taskTitle}” (${publicTaskId}).\n\n` +
      `The comment:\n${comment.body}\n\n` +
      `Use task_get(taskId: "${publicTaskId}") to read the task in full with its comment history, ` +
      `and task_comment(taskId: "${publicTaskId}", body: ...) to reply under the task.`;

    // Step 0: where this is going. A remembered binding wins, then the agent's own live run on the
    // task, then a new conversation.
    // Either column can name the session a previous attempt used: `target_session_id` once it
    // existed, `desired_session_id` from the moment it was intended. Both are consulted so a crash
    // in the window between them still finds the same conversation.
    // DESIRED WINS. Both columns can name a session, and when they differ the desired one is the
    // newer intent: a rotation away from an ended conversation writes the new id there and clears
    // the old target in the same statement. Reading `target` first would make a crash between that
    // rotation and the create come back to the row it had already rotated away from — and mint a
    // third id.
    let rememberedId = delivery.desiredSessionId ?? delivery.targetSessionId;
    const remembered = rememberedId
      ? await this.prisma.session.findFirst({
        where: { id: rememberedId, ownerId: delivery.ownerId },
        select: { id: true, ...LEGACY_STATUS_SELECT, deletedAt: true, contextTaskId: true },
      })
      : null;
    if (remembered) {
      // WHOSE session this is decides everything below, and it is read off the row rather than
      // inferred from its status.
      //
      // `context_task_id` is set only on a conversation this delivery opened. Such a session
      // ALREADY CARRIES the message — it is the opening prompt — and the ONLY turn that can be this
      // delivery's receipt is that opening one. A pre-existing WORK run is the opposite: its
      // opening prompt is the task's own instructions, and reading it as a receipt would mark the
      // mention delivered without ever having sent it. So each shape recognises exactly one key.
      const ours = remembered.contextTaskId === delivery.taskId;
      const receiptKey = ours
        ? SessionsService.initialTurnClientId(remembered.id)
        : clientTurnId;
      const already = await this.prisma.conversationTurn.findFirst({
        where: { sessionId: remembered.id, clientTurnId: receiptKey },
        select: { id: true, status: true, deliveredAt: true },
      });
      if (already) {
        // EXISTING is not DELIVERED. A turn still `PENDING` is durably queued and nothing more —
        // its session can fail before the engine ever reads it, and a work session that dies on
        // seq 1 leaves this one sitting in the table unread for ever.
        //
        // `deliveredAt` is the ONLY receipt. The inbox stamps it when the runner takes the turn, so
        // it is the moment the message stopped being ours and became the engine's — and it is the
        // one field nothing else writes.
        //
        // `status` is deliberately NOT a fallback, tempting as it looks. Finalize, the reaper's
        // drain and the failure paths settle a session's outstanding turns in bulk: those rows come
        // out ANSWERED with `delivered_at` still NULL, having been read by nobody. Accepting a
        // status would call every one of those delivered, which is the exact failure this ledger
        // was built to remove, reintroduced by a defensive `||`.
        //
        // A session that has ended with its turn unstamped is therefore stranded, whatever status
        // the teardown left on it: the ledger says so and the sweep re-homes the message.
        const consumed = already.deliveredAt != null;
        if (consumed) return { sessionId: remembered.id, turnId: already.id, consumed: true };
        // Held: LIVE and PENDING together (plan §2.1: H).
        const alive = !remembered.deletedAt && isHeld(remembered);
        if (alive) return { sessionId: remembered.id, turnId: already.id, consumed: false };
        throw new MentionUndeliverable(
          'TURN_STRANDED',
          `the run this mention was queued in (${uuidToBase62(remembered.id)}) ended before ` +
            'reading it',
          true,
          'no action needed — the mention will be re-delivered into a fresh conversation',
        );
      }

      // No receipt yet.
      //
      // Ours, and still going: WAIT. The prompt is on the row, and `ensurePromptSeeded` writes the
      // turn when the runner claims the session. Between the claim (PENDING → RUNNING) and that
      // seed the row is live and turn-less, and sending into it there would deliver the same text a
      // second time, beside the opening prompt it is about to grow.
      const live = !remembered.deletedAt && isHeld(remembered);
      if (ours && live) return { sessionId: remembered.id, turnId: null, consumed: false };
      if (live) {
        // A run that existed BEFORE this delivery. The comment is owed a turn of its own under the
        // fixed key — `createTurn` rather than `resume`, because this session is live and a revive
        // is not what is wanted; `resume` delegates to exactly that for a live row, and would
        // refuse a PENDING one outright.
        return this.enqueueMentionTurn(delivery.ownerId, remembered.id, clientTurnId, prompt);
      }
      // Terminal, or trashed, with nothing delivered into it. A terminal Session is what that run
      // WAS, and reviving it to carry a comment rewrites that record. Rotate: mint the next id and
      // publish it — clearing the old target in the SAME statement, so a crash immediately after
      // comes back to the rotation rather than to the row it rotated away from.
      const rotated = randomUUID();
      const moved = await this.prisma.$executeRaw`
        UPDATE "task_comment_mention_delivery"
           SET "desired_session_id" = ${rotated}::uuid,
               "target_session_id" = NULL, "turn_id" = NULL,
               "last_error" = ${`ROTATED: ${uuidToBase62(remembered.id)} ended (${legacySessionStatus(remembered)}) before carrying this mention`},
               "updated_at" = ${new Date()}
         WHERE "id" = ${delivery.id}::uuid
           AND "status" = 'DELIVERING' AND "lease_holder" = ${holder}`;
      if (moved === 0) {
        throw new MentionUndeliverable('LEASE_LOST', 'another worker owns this delivery now', true);
      }
      delivery = { ...delivery, desiredSessionId: rotated, targetSessionId: null };
      rememberedId = null;
    }

    // Only when nothing has been intended yet. A delivery that already has a desired id is
    // finishing that create, not choosing a different landing.
    if (!rememberedId) {
      const liveWork = await this.prisma.session.findFirst({
        where: {
          taskId: delivery.taskId,
          workspaceId: delivery.workspaceId,
          ownerId: delivery.ownerId,
          deletedAt: null,
          startsTaskWork: true,
          ...heldFilter(),
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (liveWork) {
        // BIND FIRST, then deliver. The other order loses the binding to a crash and sends the
        // mention into a second session on the retry.
        await this.bindMentionTarget(delivery.id, holder, liveWork.id);
        // `createTurn`, not `resume`: this row is live, the turn belongs on the running
        // conversation, and `startsTaskWork` is deliberately not passed — answering a comment never
        // relabels somebody else's run as the task's work.
        return this.enqueueMentionTurn(delivery.ownerId, liveWork.id, clientTurnId, prompt);
      }
    }

    // A conversation of its own. `taskId` is deliberately NULL — see this method's doc — and the id
    // is REUSED from a previous attempt when there was one: `desired_session_id` is written before
    // the session exists, so a crash between the two retries with the same id and the create either
    // succeeds or collides with the row it already wrote.
    const machine = multiMachineReads()
      ? await this.mentionMachine(delivery, prompt, comment.workspaceModel)
      : undefined;
    const seed = await agentProviderSeed(this.prisma, delivery.workspaceId, machine?.seedMachine);
    // The agent's provider has to be one it can actually run on RIGHT NOW. A configured provider
    // that has since been disabled or deleted must stop this delivery, not be quietly dropped from
    // the create — omitting it would inherit the default and answer the comment on Claude in an
    // agent's name, which is a worse outcome than waiting.
    //
    // Availability, so the delivery budget is untouched: re-enabling the provider clears it.
    if (!isBuiltinProvider(seed.provider, seed.providerBuiltin)) {
      const configured = await this.prisma.modelProvider.findFirst({
        where: {
          slug: seed.provider, enabled: true,
          ...(await usableProviderScope(this.prisma, delivery.ownerId)),
        },
        select: { slug: true },
      });
      const usable = configured ?? (await accountPoolRuntime(this.prisma, delivery.ownerId, seed.provider));
      // A shared provider runs an admin's sessions only: answered on it, the comment would hand its key to
      // this agent's runner. Promoted, or moved onto a provider of their own, the mention delivers itself.
      if (!usable && (await adminOnlyProviderRefusal(this.prisma, delivery.ownerId, seed.provider))) {
        throw new MentionUndeliverable(
          'PROVIDER_UNAVAILABLE',
          `this agent runs on "${seed.provider}", which is available to admins only`,
          true,
          'ask an admin to add you to a shared pool, or point this agent at a provider of your own; ' +
            'the mention then delivers itself',
        );
      }
      if (!usable) {
        throw new MentionUndeliverable(
          'PROVIDER_UNAVAILABLE',
          `this agent runs on "${seed.provider}", which is disabled or no longer configured`,
          true,
          `re-enable the "${seed.provider}" provider, or point this agent at one that is enabled; ` +
            'the mention then delivers itself',
        );
      }
      // An account pool with no account that can run is held the same way: answered on it, the comment
      // would be answered on the runner's own login. One of its accounts coming back clears it.
      const poolRefusal = configured ? null : await this.sessions.accountPoolRefusal(delivery.ownerId, seed.provider);
      if (poolRefusal) {
        throw new MentionUndeliverable(
          'PROVIDER_UNAVAILABLE',
          `this agent runs on an account pool, and ${poolRefusal}`,
          true,
          'fix an account in that pool, or point this agent at another provider; the mention then delivers itself',
        );
      }
    }
    const sessionId = delivery.desiredSessionId ?? randomUUID();
    await this.bindMentionTarget(delivery.id, holder, sessionId);
    try {
      await this.createMentionSession(
        delivery, sessionId, prompt, comment.taskTitle, seed, comment.workspaceModel, machine?.machineId,
      );
    } catch (error) {
      // The engine is signed out on a machine that is otherwise up. A 409, but an AVAILABILITY
      // one: signing in clears it and the mention delivers itself. Recognised by type — matching
      // the message would break the first time somebody improved the wording.
      if (isEngineSignedOut(error)) {
        throw new MentionUndeliverable(
          'PROVIDER_UNAVAILABLE',
          `the ${error.runtime} engine is signed out on this agent's runner`,
          true,
          `sign in to ${error.runtime} on that runner; the mention then delivers itself`,
        );
      }
      // The same kind of condition (docs/claude-region-check-contract.md §12): the agent's runner cannot use Anthropic
      // from where its Claude connection is, which an allowed check, another provider's key or another machine clears.
      if (isClaudeRegionRefused(error)) {
        throw new MentionUndeliverable(
          'PROVIDER_UNAVAILABLE',
          error.refusal.message,
          true,
          "point this agent at a key from another provider, or at a workspace on another machine; the mention then delivers itself",
        );
      }
      throw error;
    }
    // A fresh session's opening prompt IS the delivery, and its first turn is seeded by the runner
    // when it claims the session — so `turn_id` stays NULL and the row sits at SESSION_CREATED
    // until it appears. A column that names a turn must name one that exists.
    return { sessionId, turnId: null, consumed: false };
  }

  /** Resolve a fresh mention on the mentioned workspace, including each machine's seed and account. */
  private async mentionMachine(delivery: { ownerId: string; workspaceId: string }, prompt: string, model: string | null) {
    const { ownerId, workspaceId } = delivery;
    const workspace = await taskRouteReads(this.prisma, ownerId).workspace(workspaceId);
    try {
      return await resolveWorkspaceMachineStart(this.prisma, this.sessions.engineProviderDeps(), {
        ownerId, workspace: workspace ?? undefined, dto: { workspaceId, prompt, model: model ?? undefined }, freeTrial: null,
      }, { ownerPick: false });
    } catch (e) {
      if (!(e instanceof BadRequestException || e instanceof ConflictException)) throw e;
      throw new MentionUndeliverable('PROVIDER_UNAVAILABLE', e.message, true,
        'Restore an automatic machine and provider for this agent. The mention will retry.');
    }
  }

  /** The conversation itself, split out so the availability mapping above reads as one thing. */
  private async createMentionSession(
    delivery: { ownerId: string; workspaceId: string; taskId: string },
    sessionId: string,
    prompt: string,
    taskTitle: string,
    seed: AgentProviderSeed,
    model: string | null,
    machineId?: string,
  ): Promise<void> {
    // The seed's engine and credential, re-checked as a new session re-checks a seed: a credential
    // its engine no longer runs gives way to that credential's own default engine (engine-provider.ts).
    const resolved = await resolveEngineProvider(
      { db: this.prisma, poolRefusal: (owner, slug, db) => this.sessions.accountPoolRefusal(owner, slug, db) },
      { ownerId: delivery.ownerId, door: 'session', seed: async () => seed },
    );
    await this.sessions.create(
      delivery.ownerId,
      {
        prompt,
        workspaceId: delivery.workspaceId,
        ...(machineId && { machineId }),
        title: `Comment reply: ${taskTitle}`,
        // The MENTIONED AGENT's own seed, never the task's. This session is not running the task,
        // and pinning it to the task's engine would answer a comment on a runtime the agent was
        // never configured for.
        //
        // A workspace holds no provider column (migration 0088): the seed is derived from that
        // agent's own last session, which is exactly what the New Session screen shows for it — the
        // engine it ran on and the credential it spent, both carried.
        // A trial seed (trial-default.ts) is asked for as one, which pins its free model and marks the session.
        ...(seed.freeTrial
          ? { freeTrial: true }
          : { engine: resolved.engine, provider: resolved.provider, ...(model != null ? { model } : {}) }),
      } as never,
      {
        source: 'user',
        dispatchOrigin: SessionDispatchOrigin.USER,
        runSource: SessionRunSource.MANUAL,
        startsTaskWork: false,
        contextTaskId: delivery.taskId,
        id: sessionId,
        // The opening is the mention as the platform hands it on, not the owner's words (0493, design §3.5).
        promptByOrbit: true,
        openedBy: 'MENTION_REPLY',
        // A conversation about a task needs no branch and no worktree. Creating one would leave an
        // unmerged branch behind for a reply to a comment, which reads as work nobody finished.
        noWorktree: true,
      },
    );
  }

  /**
   * Put the mention's turn on a session that was live when this worker looked at it.
   *
   * The look was unlocked, so it is a guess: a run can reach a terminal status between the read and
   * the write, and `createTurn` — which takes the session row and re-checks its lifecycle — refuses
   * when it does. That refusal is not a failed delivery and must not spend the budget; it means
   * this landing is spent and the message needs another one.
   *
   * Re-read before deciding, because the same refusal covers two worlds: a turn this worker already
   * wrote before dying (in which case the delivery is queued and nothing is owed), and a session
   * that ended with nothing on it (in which case `TURN_STRANDED` releases the binding and the sweep
   * opens a fresh conversation). Neither touches the ended run, which keeps every field it has.
   */
  private async enqueueMentionTurn(
    ownerId: string,
    sessionId: string,
    clientTurnId: string,
    prompt: string,
  ): Promise<{ sessionId: string; turnId: string | null; consumed: boolean }> {
    try {
      const turn = await this.sessions.createTurn(ownerId, sessionId, {
        clientTurnId, content: prompt,
      } as never);
      // Just written, so it is unstamped by construction: queued, not yet seen.
      return { sessionId, turnId: turn.turnId, consumed: false };
    } catch (error) {
      if (isTaskWorkFence(error)) throw error;
      const already = await this.prisma.conversationTurn.findFirst({
        where: { sessionId, clientTurnId },
        select: { id: true, deliveredAt: true },
      });
      if (already) {
        return { sessionId, turnId: already.id, consumed: already.deliveredAt != null };
      }
      // Only a session that cannot take the message is a spent landing. `createTurn` fails for
      // ordinary reasons too — an oversized prompt, a database that is down, an owner that no
      // longer matches — and re-homing on those would spin the message between fresh sessions
      // forever while hiding the failure that actually needs reporting. So: believe the typed
      // refusal, which was decided under the row lock; for anything else look at the row, and if
      // it is still able to take a message, this was a real failure and must surface as one.
      if (!(error instanceof SessionNotSendable)) {
        const now = await this.prisma.session.findFirst({
          where: { id: sessionId },
          select: { finishedAt: true, deletedAt: true, cancelRequestedAt: true },
        });
        const spent = !now || now.deletedAt != null || now.cancelRequestedAt != null || isReleased(now);
        if (!spent) throw error;
      }
      throw new MentionUndeliverable(
        'TURN_STRANDED',
        `the run this mention was going into (${uuidToBase62(sessionId)}) stopped accepting ` +
          `messages first: ${error instanceof Error ? error.message : String(error)}`,
        true,
        'no action needed — the mention will be re-delivered into a fresh conversation',
      );
    }
  }

  /**
   * Remember where a delivery is going, BEFORE it goes there.
   *
   * Writes `desired_session_id`, which carries no foreign key — deliberately, because the row it
   * names does not exist yet, and that is the entire point: a crash between this and the create
   * retries with the same id instead of opening a second conversation. `target_session_id` is the
   * FK'd column and is written once the session is real.
   *
   * CAS'd on the lease like every other ledger write: a worker whose lease expired must not move a
   * target the new owner is already using.
   */
  private async bindMentionTarget(
    deliveryId: string,
    holder: string,
    sessionId: string,
  ): Promise<void> {
    const bound = await this.prisma.$executeRaw`
      UPDATE "task_comment_mention_delivery"
         SET "desired_session_id" = ${sessionId}::uuid, "updated_at" = ${new Date()}
       WHERE "id" = ${deliveryId}::uuid
         AND "status" = 'DELIVERING' AND "lease_holder" = ${holder}`;
    if (bound === 0) {
      throw new MentionUndeliverable(
        'LEASE_LOST', 'another worker owns this delivery now', true,
      );
    }
  }


  /**
   * DECIDE what this request will do, without doing any of it.
   *
   * Split from the doing so the decision can be written down first. Everything read here is
   * mutable — which run holds the task, whether one is parked, what the task is pinned to — so a
   * delivery that re-decided after a crash would answer something else: the run it started has
   * ended, or a second one was opened, or the pin changed. The plan is what a takeover repeats.
   */
  private async planWorkspaceRun(
    ownerId: string,
    task: TaskRunTarget,
    workspace: { id: string },
    requestToken: string,
  ): Promise<TaskRunPlan> {
    // THE NAME COMES FIRST, and every branch below is decided against it.
    //
    // It is a pure function of the token this call was made under, so two doors racing over one
    // task compute the same name and collapse onto one run — and a caller repeating a request it
    // never got an answer to gets its own Session back, whatever status that run has reached.
    // `task-run-identity` carries the whole argument, including why the token has to be CARRIED
    // rather than derived from anything the database knows.
    const desiredSessionId = taskRunDesiredSessionId(
      taskRunRequestKey({ taskId: task.id, requestToken }),
    );
    // The run carrying this task right now (`sessions/task-work-carrier.ts`): a turn queued or
    // running, or a session parked at AWAITING_INPUT while something will wake it — a background
    // job it started, a watch it observes, a scheduled wake-up. That run is going, and a press is
    // not a turn to hand it: it used to be, and an agent waiting for its own test matrix was handed
    // the whole task brief. A session parked with NOTHING to wake it is idle and is not this — it
    // falls through to the resume path below and is handed the prompt as a new turn rather than
    // no-oping (which is why "开始执行" on a parked task used to do nothing).
    //
    // With no ORDER BY: at most one row can satisfy this, because the execution claim index
    // (`session_task_execution_claim_idx_finished_at`) says so, and ordering a set that cannot have two members
    // only invites a reader to think it can.
    //
    // Everything the refusal names, so this door and the post-conflict one describe the row in the
    // way identically rather than one of them guessing.
    const [occupying] = await this.prisma.$queryRaw<TaskRunHolder[]>(Prisma.sql`
      SELECT s."id", ${legacySessionStatusSql('s')} AS "status", s."workspace_id" AS "workspaceId",
             s."engine", s."provider", s."provider_builtin" AS "providerBuiltin",
             s."owner_id"::text AS "ownerId", s."model", s."starts_task_work" AS "startsTaskWork",
             s."cancel_requested_at" AS "cancelRequestedAt"
        FROM "session" s
       WHERE s."task_id" = ${task.id}::uuid
         AND ${Prisma.raw(sessionCarriesTaskSql('s'))}`);
    if (occupying) {
      // WHOSE run is it? This used to return the id unconditionally — "the work is already under
      // way, so this call is idempotent" — which is true of THIS request's own run and false of
      // anybody else's. A different press, a sweep, a batch: each got somebody else's session id
      // reported to it as its own start, went on to record a manual Project request for it and to
      // spend the task's schedule, while the prompt it was carrying was never delivered.
      //
      // The name decides, and it is the same rule the conflict path below applies: this request's
      // Session, or a refusal that names the row in the way.
      if (occupying.id === desiredSessionId) return { kind: 'ADOPT', sessionId: occupying.id };
      // ...or a run this request already DELIVERED to. A press that finds the task paused hands it
      // the prompt as a turn on somebody else's Session (below), so that request's durable result
      // is the TURN, not a Session of its own — and by the time a repeat of it arrives, the run it
      // woke is live again and would be refused as foreign. `conversation_turn (session_id,
      // client_turn_id)` is unique and the key is the request, so this is an exact read of what
      // this request already did rather than an inference from what the task looks like now.
      if (await this.hasDeliveredResumeTurn(requestToken, occupying.id)) {
        return { kind: 'ADOPT', sessionId: occupying.id };
      }
      // The SAME refusal the post-conflict path gives, from the same builder. Two doors onto one
      // fact answered in two shapes is how a client ends up parsing English to tell them apart.
      throw this.foreignClaimRefusal(task, workspace, {
        ...occupying,
        engine: await sessionEngine(this.prisma, occupying),
      });
    }
    // A CONVERSATION session on this task is not a reason to refuse: since 0130 the execution claim
    // covers work sessions only, so it holds nothing and a run can start beside it. That is what
    // lets an @-mention and a run coexist, and what lets two agents each hold their own
    // conversation about one task.
    // The candidate to CONTINUE is a run that is still going, never one that has ended.
    //
    // This used to be "the latest session on this task", terminal or not, and a terminal one was
    // resumed — a real FAILED, SUCCEEDED or CANCELLED row written back to live, with its status,
    // its `finished_at` and its runtime thread rewritten. That contradicts the rule this whole unit
    // is built on: a failure keeps the status its run left, a replacement is a NEW attempt, and the
    // old run stays readable as what it was. It is also the mechanism §13.6 SU6 kept having to
    // defend against from the other side — every "can this revive be refused" question exists
    // because a revive was reachable here at all.
    //
    // So a new attempt gets a new Session, related to the old one through the Task and, when it is
    // a replacement, through the supersession link. Only `AWAITING_INPUT` / `INTERRUPTED` — a run
    // that is paused, not finished — receives the prompt as a new turn, which is what "开始执行 on
    // a parked task" has always meant and the one case where continuing is continuing.
    //
    // ...and only a paused run that is IDLE. One parked with something that will wake it is still
    // carrying the task, and is never handed the prompt: it is excluded here by the same predicate
    // the read above refuses on, so a wake source that appeared between the two reads cannot turn
    // that refusal into a delivery.
    //
    // ...and never an auto-run task's run held for its lost runner (sessions/lost-runner-run.ts), which this read finds
    // too and says so (`lostRunner`): its prompt would wait for a machine that may never come back. With its retry
    // armed it carries the task and was refused just above, which is the scheduler standing aside (RUN_RETRY_ARMED).
    // Otherwise this request replaces it, wherever it ran: a fresh Session, and the held run released in the
    // transaction that inserts it (`releasesLostRunId`). One claimed by the auto-retry meanwhile is not released, and
    // the insert meets it at the execution claim index. A task has one held session at most (the claim index), so
    // the one row this reads is either kind, never both.
    const [latest] = await this.prisma.$queryRaw<Array<{
      id: string; engine: string | null; provider: string; providerBuiltin: boolean; ownerId: string;
      lostRunner: boolean | null;
    }>>(Prisma.sql`
      SELECT s."id", s."engine", s."provider", s."provider_builtin" AS "providerBuiltin",
             s."owner_id"::text AS "ownerId", ${heldForLostRunnerSql('s')} AS "lostRunner"
        FROM "session" s
       WHERE s."task_id" = ${task.id}::uuid
         AND (s."workspace_id" = ${workspace.id}::uuid OR ${heldForLostRunnerSql('s')})
         AND s."owner_id" = ${ownerId}::uuid
         AND s."deleted_at" IS NULL
         -- Paused: held, and parked or its turn abandoned (plan §2.1: AI).
         AND s."finished_at" IS NULL
         AND COALESCE(${sessionTurnStateSql('s')}, 'PARKED') IN ('PARKED', 'ABANDONED')
         -- A paused WORK run is the one this call continues. A paused conversation is somebody
         -- else's thread about the task, and handing it the task's prompt would hijack it.
         AND s."starts_task_work" = true
         AND NOT ${Prisma.raw(sessionCarriesTaskSql('s'))}
       ORDER BY s."created_at" DESC
       LIMIT 1`);
    // This request's OWN paused run — the only way that row can carry this name is that this same
    // request created it, so this call is a repeat of the one that did. Its prompt was delivered
    // when the Session was written; delivering it again would put the task's brief in front of the
    // agent twice for one press. The request already has its answer: the Session.
    if (latest?.id === desiredSessionId) return { kind: 'ADOPT', sessionId: latest.id };
    // ...and a paused run this request has already spoken to. `resume` would collapse on the same
    // key anyway — that is what makes the delivery exactly-once — but reading it first keeps a
    // repeat from re-entering the whole resume path (its worktree checks, its lifecycle refusals)
    // for a turn that is already on the row.
    if (latest && await this.hasDeliveredResumeTurn(requestToken, latest.id)) {
      return { kind: 'ADOPT', sessionId: latest.id };
    }
    // The run held for its lost runner is replaced, not continued (above): whatever the task is pinned to now, the
    // replacement is created on it.
    if (latest?.lostRunner) {
      return { kind: 'CREATE', sessionId: desiredSessionId, releasesLostRunId: latest.id };
    }
    // A session's provider is fixed for its lifetime — its runtime thread belongs to the CLI that
    // created it — so a task re-pinned to a different provider can't be continued on the old
    // session. Falling through to create() is what makes re-pinning take effect on the next run;
    // resuming instead would silently keep running the previous provider forever. A model change
    // needs no such split: the paused run is moved onto the pinned model before the prompt is
    // handed to it (`applyWorkspaceRun`).
    // Compared as the pair a run is fixed to — its engine and its credential (docs/provider-engine-
    // contract.md §3.5) — so a task re-pinned onto another engine with the same key is a re-pin too.
    const paused = latest
      ? { engine: await sessionEngine(this.prisma, latest), provider: latest.provider }
      : null;
    const repinned = paused && pinConflict(task, paused);
    if (repinned) {
      // A session's provider is fixed for its lifetime, and the task has since been re-pinned. The
      // old behaviour fell through to create() — which, now that the execution claim covers all
      // four live statuses, cannot succeed: the paused run still holds the task. Say so instead of
      // failing on a unique index.
      throw new ConflictException(
        `task ${uuidToBase62(task.id)} has a paused run on ${repinned.running} and is now pinned to ` +
          `${repinned.pinned}; a run cannot change provider. Let that run reach a terminal status of ` +
          'its own, and the next attempt will start on the new provider',
      );
    }
    if (latest) {
      return {
        kind: 'RESUME',
        sessionId: latest.id,
        // A STABLE key, and stable in the only way that survives this turn being ANSWERED.
        // `conversation_turn (session_id, client_turn_id)` is unique, so one key means one turn and
        // the loser of a race returns the winner's.
        //
        // It used to be derived from `numTurns`, which collapses concurrent duplicates and nothing
        // else: a delivery whose response was lost re-arrives after the turn it wrote has been
        // answered, reads a HIGHER count, derives a different key and puts the task's brief in
        // front of the agent a second time. The count moves; the press does not.
        turnId: taskRunResumeTurnId(requestToken, latest.id),
      };
    }
    // A fresh Session, and the execution claim decides the race. Two callers with no live run both
    // reach here; the unique index lets exactly one insert, and the loser reads back the winner
    // rather than surfacing a duplicate-key error — the outcome either of them wanted is "the task
    // is running", and it is.
    return { kind: 'CREATE', sessionId: desiredSessionId };
  }

  /**
   * DO exactly what the plan says, and nothing the plan does not say.
   *
   * Every branch is idempotent by the id the plan named: adopting is a no-op, a resume collapses on
   * `conversation_turn (session_id, client_turn_id)`, and a create either lands the row or reads
   * back the one already at that id. So a takeover can run this against a plan it did not make and
   * produce the same one effect.
   */
  private async applyWorkspaceRun(
    ownerId: string,
    task: TaskRunTarget,
    workspace: { id: string; runnerId: string | null; machineId?: string; skippedMachines?: SkippedMachineRecord[] },
    prompt: string,
    newSessionTitle: string,
    batch: { id: string; maxConcurrent: number } | undefined,
    provenance: {
      dispatchOrigin: SessionDispatchOrigin;
      runSource: SessionRunSource;
      startsTaskWork?: boolean;
    } | undefined,
    plan: TaskRunPlan,
    /**
     * The right to make this effect, presented AT THE WRITE rather than checked before it. The
     * lease fences who may bind a plan and who may freeze an answer; without this it does not fence
     * the effect itself, and a holder whose lease expired mid-flight still commits the Session a
     * takeover has already answered for.
     */
    fence?: TaskRunEffectFence,
  ): Promise<string> {
    // Already this request's run: nothing to do, and nothing that could be done twice.
    if (plan.kind === 'ADOPT') return plan.sessionId;
    if (plan.kind === 'RESUME') {
      // The durable half of the delivery, read by the key the plan fixed. `resume` would collapse
      // on the same key anyway — the unique index is what makes it exactly-once — but reading first
      // keeps a takeover out of the whole resume path for a turn that is already on the row.
      if (await this.hasTurn(plan.sessionId, plan.turnId)) return plan.sessionId;
      // The task's model pin, put on the paused run BEFORE the turn that carries the prompt. Never
      // routed (model routing §8.3): a run that has started keeps its model unless the task pins one.
      if (task.model != null) await this.movePausedRunToPinnedModel(ownerId, plan.sessionId, task.model);
      // The task's inputs, copied into THIS session before the turn that carries them. After the
      // hasTurn check, so a redelivery of a turn already on the row makes no second copy.
      const resumeAttachments = await this.copyTaskAttachments(task.id, plan.sessionId);
      try {
        await this.sessions.resume(
          ownerId,
          plan.sessionId,
          {
            clientTurnId: plan.turnId,
            content: prompt,
            ...(resumeAttachments.length > 0 ? { attachmentIds: resumeAttachments } : {}),
            // Applied only if the run has ended by now and is revived: a live one takes this turn
            // through `createTurn`, which has no model — hence the move above.
            ...(task.model != null ? { model: task.model } : {}),
          },
          // §13.6 SU6: a paused run being handed the task's prompt IS doing the task's work, so the
          // row says so — otherwise a session first opened to look at the task keeps the salvage
          // exemption while executing it, and the reaper never follows the task's lifecycle for it.
          { batch: batch ?? null, startsTaskWork: true, fence },
        );
      } catch (error) {
        // The turn never landed, so these are not a message's pictures — just bytes. Dropped on
        // every way out of here (this path both rethrows and is retried by callers), which is what
        // keeps a refused dispatch from leaving a copy of every design mock behind each time.
        await this.discardTaskAttachmentCopies(ownerId, resumeAttachments);
        throw error;
      }
      await this.clearStaleDispatchRefusal(task.id, plan.sessionId);
      return plan.sessionId;
    }
    const created = task.routed
      ?? { engine: task.engine ?? null, provider: task.provider ?? null, model: task.model, effort: null };
    // Owner rulings R1, R2: a run that names no model would run the runner's default, which may have no
    // Auto. Such a run is created on the runner's first model that has Auto instead, as the plan froze it.
    const model = created.model ?? task.autoModel ?? null;
    const session = await this.createTaskSessionOrReadWinner(
      ownerId,
      task,
      workspace,
      plan.sessionId,
      fence,
      {
        prompt,
        workspaceId: workspace.id,
        ...(workspace.machineId ? { machineId: workspace.machineId }
          : multiMachineReads() && workspace.runnerId ? { assignedRunnerId: workspace.runnerId } : {}),
        taskId: task.id,
        title: newSessionTitle.slice(0, 80),
        permissionMode: PermissionMode.AUTO,
        // Unpinned (null) fields are left off entirely so the session keeps inheriting the
        // workspace's engine/provider/model/effort, exactly as before these columns existed — and an
        // engine pinned alone runs on that engine's own credential (engine-provider.ts). A routed run
        // names what routing chose (model routing §8.3).
        ...(created.engine != null ? { engine: created.engine } : {}),
        ...(created.provider != null ? { provider: created.provider } : {}),
        ...(model != null ? { model } : {}),
        ...(created.effort != null ? { effort: created.effort } : {}),
      },
      // Task runs belong in Active regardless of whether they were started manually,
      // as a batch, by dependency auto-run, or from an @-mention. Keep `source`
      // explicit so a future default change cannot silently move them back to System.
      {
        source: 'user',
        batch,
        dispatchOrigin: provenance?.dispatchOrigin ?? SessionDispatchOrigin.USER,
        runSource: provenance?.runSource ?? SessionRunSource.MANUAL,
        // Unconditionally true. Every caller of this method is starting the task's work — Run Now,
        // the schedule sweep, the dependency sweep, a batch — and none of them is somebody opening
        // a window onto a run that already happened. That is the distinction 0130's guard needs,
        // and asserting it here rather than per-caller is what keeps a future fifth caller from
        // quietly inheriting the salvage exemption.
        startsTaskWork: true,
        // Unpinned and unrouted, a project's task runs on its coordinator's pair, not the
        // workspace's newest conversation (docs/workspace-default-model-design.md §2.1).
        anchor: () => taskRunAnchor(this.prisma, task.id),
        // The run held for its lost runner this one replaces, released in the insert's own transaction
        // (sessions/lost-runner-run.ts).
        ...(plan.releasesLostRunId ? { releasesLostRun: plan.releasesLostRunId } : {}),
        ...(workspace.skippedMachines?.length ? { skippedMachines: workspace.skippedMachines } : {}),
      },
    );
    await this.reclaimFailedRuns({
      ownerId,
      taskIds: [task.id],
      excludeSessionId: session.id,
      ...(plan.releasesLostRunId ? { alsoExcludeSessionIds: [plan.releasesLostRunId] } : {}),
    });
    await this.clearStaleDispatchRefusal(task.id, session.id);
    return session.id;
  }

  /**
   * The model a fresh run that names none is created on so that it has Auto (task-run-auto.ts
   * autoModelForUnpinnedRun): null when the runner's own default has Auto, or when the model does not
   * decide Auto on the engine the run starts on. Decided when the run is planned and frozen with the plan
   * (`autoModel`), so a takeover creates the run on the same model.
   */
  private async autoModelFor(
    ownerId: string,
    taskId: string,
    workspaceId: string,
    dispatch: { engine: string | null; provider: string | null; model: string | null },
    runner: TaskRunAutoRunner | null,
    machine?: SeedMachine,
  ): Promise<string | null> {
    if (dispatch.model != null) return null;
    if (typeof this.sessions?.taskRunsWith !== 'function') return null;
    const subject = { id: taskId, assigneeId: workspaceId, machine, engine: dispatch.engine, provider: dispatch.provider, model: null };
    const runsWith = await this.claudeSignInRunsWith(ownerId, subject);
    if (!runsWith) return null;
    const inheritedModel = runsWith.model ?? null;
    const model = autoModelForUnpinnedRun(runner, inheritedModel);
    if (!model) return null;
    this.logger.log(
      inheritedModel
        ? `task ${uuidToBase62(taskId)}: the project coordinator's model ${inheritedModel} has no Auto on runner "${runner?.name ?? ''}"; ` +
            `this run is created on ${model}`
        : `task ${uuidToBase62(taskId)}: the default model of runner "${runner?.name ?? ''}" has no Auto; ` +
            `this run is created on ${model}`,
    );
    return model;
  }

  /**
   * Put a paused run on the model its task is pinned to, before the task's prompt is handed to it.
   *
   * `resume` cannot be relied on for this. A paused run is live, so `resume` hands the turn to
   * `createTurn`, whose dto has no model: the pin used to ride along there and was dropped, and the
   * run went on with the model it had. This is the same `updateConfig` a person's model picker
   * sends, which queues the change ahead of the turn written next.
   *
   * Only when the two differ — re-stating the same model would still queue a control turn — and only
   * while the run has not ended: `updateConfig` refuses an ended one, and `resume` revives that with
   * the pin applied from its own dto.
   */
  private async movePausedRunToPinnedModel(ownerId: string, sessionId: string, model: string): Promise<void> {
    // By id, as the plan named it; `updateConfig` itself is owner-scoped.
    const paused = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { model: true, finishedAt: true },
    });
    if (!paused || paused.model === model || isReleased(paused)) return;
    // Orbit's change, not the owner's pick: a mode change it causes is recorded as ORBIT_CHANGE.
    await this.sessions.updateConfig(ownerId, sessionId, { model }, undefined, { origin: 'ORBIT' });
  }

  /**
   * A run is away on this task, which answers the refusal its previous start met: the task stops
   * saying its latest start was refused (`task-dispatch-refusal.ts`). If this run is refused too,
   * its own finalize records it again.
   *
   * After the effect and outside it, so a start can never fail over bookkeeping — the run is the
   * authoritative result — and logged rather than raised for the same reason.
   */
  private async clearStaleDispatchRefusal(taskId: string, sessionId: string): Promise<void> {
    await clearDispatchRefusal(this.prisma, taskId, sessionId).catch((e) =>
      this.logger.warn(`dispatch refusal of task ${taskId} not cleared: ${e?.message ?? e}`));
  }

  /**
   * Manually kick off the task's responsible workspace from the "开始执行" button: same
   * resume-first-else-create flow as an @-mention, but as a user-facing action, so a
   * missing assignee / runner becomes a hard error instead of a silent skip.
   */
  async execute(
    ownerId: string,
    id: string,
    auto?: AutoDispatch,
    /**
     * What names this run REQUEST. A manual door passes the caller's `triggerId` — generated once
     * per press or per tool invocation and reused by every retry of it — and an automatic one
     * passes the durable fact it is acting on (`TASK_RUN_TRIGGER`).
     *
     * Absent, one is minted here. That is honest for a first press and it still makes two doors
     * racing over this task collapse onto a single run, because each names its own Session; what it
     * is NOT is lost-response idempotency. A token the caller never received is a token it cannot
     * send again, so a repeat of it is a new request and is treated as one.
     */
    requestToken?: string,
    /** The Session making an agent-side request, when the runner names it: `task_start` may not open a session wider than it. */
    actingSessionId?: string,
    /**
     * The runner's door — `task_start` and `orbit task start` — rather than the owner's own Run.
     * Only this door waits for the owner to start the task's project (`projectAwaitingStart`), and
     * is refused while they have paused it (`pausedProjectOf`).
     */
    runnerDoor = false,
  ): Promise<TaskRunAnswer> {
    // THE RECEIPT, BEFORE EVERYTHING.
    //
    // Every check below this line reads something mutable — the task's status, its hold, its
    // prerequisites, its assignee and that agent's runner, its Project, whether it has been
    // superseded — and a delivery of one press that arrives after any of them moved would answer a
    // different thing from the delivery it repeats: a 400 where the first returned a Session, a
    // second Session where the first returned one, a second Project trigger on a Project the press
    // never named. Stable artifact ids cannot fix that, because the door refuses before it reaches
    // them. So a request that has already been answered is answered from its answer.
    const runRequestToken = requestToken ?? randomUUID();
    // Except a press on a task the caller does not have — another account's, or none at all. The
    // receipt is the caller's own row, but a request about something it cannot see leaves nothing
    // behind (the tenant isolation census, docs/google-sign-in-design.md §11 T1), and what it would
    // be answered below is this same 404. A token already pressed is still answered from its receipt,
    // whatever has become of the task since.
    if (
      !(await this.prisma.task.findFirst({ where: { id, ownerId }, select: { id: true } }))
      && !(requestToken && (await this.hasRunReceipt(ownerId, TASK_RUN_ACTION.execute, requestToken)))
    ) {
      throw new NotFoundException('task not found');
    }
    const recordAnswer = async (answer: TaskRunAnswer): Promise<TaskRunAnswer> => answer;
    const lease = await this.leaseRunRequest(
      ownerId, TASK_RUN_ACTION.execute, runRequestToken, taskRunFingerprint.execute(id),
    );
    if (!lease.held) return recordAnswer(lease.result as TaskRunAnswer);
    try {
      return recordAnswer(
        await this.executeLeased(ownerId, id, auto, runRequestToken, lease, runnerDoor, actingSessionId),
      );
    } catch (e) {
      // A refused request is not a frozen one. Nothing about "prerequisites are not complete" or
      // "this list is paused" is an answer the caller should be given again after they have fixed
      // it, so the lease goes back and the receipt stays OPEN — the same token asked again
      // re-evaluates. What it does NOT do is leave the request evaluable by two deliveries at once,
      // which is the property the lease exists for.
      //
      // Except when this delivery is no longer the one: `TaskRunFenceLost` comes from inside the
      // effect's own transaction, so nothing was written, and the request now belongs to whoever
      // took it over. The release below writes nothing in that case — it is fenced on the same
      // holder and attempt — and the honest answer is that somebody else is answering it.
      await this.releaseRunRequest(lease.claim).catch(() => undefined);
      if (e instanceof TaskRunFenceLost) {
        throw taskRunInProgress(TASK_RUN_ACTION.execute, runRequestToken);
      }
      // An automatic start of a forked task refused by the session create door: recorded on the
      // task, so the candidate scans stop offering it until something it was decided on changes.
      if (auto && (e instanceof BadRequestException || e instanceof ConflictException)) {
        const refusal = e.getResponse();
        if (typeof refusal === 'object' && 'code' in refusal && refusal.code === TASK_MODEL_HAS_NO_AUTO) {
          await this.recordNoAutoStart(id, refusal as Record<string, unknown>);
          return { ok: false, skipped: 'model-has-no-auto' };
        }
      }
      if (auto) await this.recordForkRefusalOf(id, e);
      throw e;
    }
  }

  /** `recordForkDispatchRefusal` for an error that is a fork refusal; anything else is left alone. */
  private async recordForkRefusalOf(taskId: string, e: unknown): Promise<void> {
    if (!(e instanceof ConflictException)) return;
    const body = e.getResponse() as { code?: unknown; message?: unknown };
    const detached = body?.code === 'FORK_RUNNER_NOT_ATTACHED';
    const code = detached ? 'FORK_SOURCE_NOT_REACHABLE' : body?.code;
    if (code !== 'FORK_SOURCE_NOT_REACHABLE' && code !== 'FORK_IN_BOUND_PROJECT') return;
    await recordForkDispatchRefusal(
      this.prisma, taskId, { code, detached, message: String(body.message ?? '') }, new Date(),
    ).catch((err) =>
      this.logger.warn(`fork refusal of task ${taskId} not recorded: ${err?.message ?? err}`));
    await deliverDispatchRefusalToCreator(this.prisma, this.sessions, taskId).catch((err) =>
      this.logger.warn(`fork refusal of task ${taskId} not handed to its creating session: ${err?.message ?? err}`));
  }

  /**
   * End a delivery that is not going to start anything, by RELEASING its hold.
   *
   * One of the two endings a stand-down may take — the other is `applyStandDownTarget`, which
   * freezes one — and §7.7 D5-b4(6) is the rule for choosing between them: freezing is sound
   * exactly when the token names a moment that can never come back, and releasing is what every
   * other case owes the request. It is a decision per refusal, not a house style.
   *
   * This is that other case, and every automatic refusal in `execute` except the stale epoch takes
   * it: a supersession link can be removed, a completion policy can go back to MANUAL, a Project's
   * coordinator can be turned off. None of those facts is in the epoch's transition table, so a
   * later delivery can legitimately re-derive this very token — and it must be allowed to evaluate
   * rather than be answered with a refusal from a world that has since changed back.
   *
   * What NEITHER ending may do is what a bare `return` from inside the lease does: leave the
   * receipt OPEN with a live holder, so the next delivery of the same durable token is told the
   * request is in progress by a process that has already answered it.
   */
  private async standDownReleasing<T>(
    lease: Extract<TaskRunLease, { held: true }>,
    answer: T,
  ): Promise<T> {
    await this.releaseRunRequest(lease.claim).catch(() => undefined);
    return answer;
  }

  /**
   * CARRY OUT a frozen stand-down: bind it, then answer from the plan in force.
   *
   * The same two steps `applyExecuteTarget` takes, and for the same reason rather than for symmetry:
   * 0137's `task_run_request_target_check` says a receipt that is not OPEN HAS a plan, because a
   * state that claims a decision was made and a plan that is missing are the same fact disagreeing
   * with itself. Freezing an OPEN receipt straight to `COMPLETED` violates it — correctly, and this
   * is what it was protecting: a delivery that dies between deciding "this moment is gone" and
   * recording that answer must leave a row the next delivery can finish, and a bound plan is that
   * row.
   *
   * Reached identically by the holder that decided it and by a takeover that read it off the
   * receipt, which is what makes "the same request, the same answer" a property of the code.
   */
  private async applyStandDownTarget(
    lease: Extract<TaskRunLease, { held: true }>,
    frozen: TaskRunStandDownTarget,
  ): Promise<TaskRunAnswer> {
    const bound = await this.bindRunRequest(lease.claim, frozen) as TaskRunTargetRecord | null;
    if (!bound) throw taskRunInProgress(lease.claim.actionKind, lease.claim.requestToken);
    // The plan in force may not be the one this call computed — a takeover may have bound its own —
    // and a plan that is not a stand-down is not this method's to carry out. Read off the row,
    // never assumed from the door that got here.
    if (!(bound.v === 1 && bound.kind === 'STAND_DOWN')) {
      throw taskRunUnreadableTarget(lease.claim.actionKind, lease.claim.requestToken);
    }
    // The plan is to write nothing, so carrying it out is exactly freezing its answer.
    return this.completeRunReceipt<TaskRunAnswer>(
      lease.claim, { ok: false as const, skipped: bound.reason },
    );
  }

  /**
   * `execute` with the right to answer this request in hand.
   *
   * Split out so the lease is released on exactly one path — every refusal below, and every
   * unexpected failure, leaves the request askable again rather than held by a delivery that is
   * gone.
   */
  private async executeLeased(
    ownerId: string,
    id: string,
    auto: AutoDispatch | undefined,
    runRequestToken: string,
    lease: Extract<TaskRunLease, { held: true }>,
    runnerDoor: boolean,
    actingSessionId: string | undefined,
  ): Promise<TaskRunAnswer> {
    // ALREADY DECIDED. Not one mutable check below this line may run again: the holder that passed
    // them wrote down what it decided with, and re-reading a world that has moved is how a repeat
    // of one press answers something the press never asked — a 400 where it got a Session, a second
    // Session where it got one, a trigger on a Project it never named.
    //
    // Except a CREATE plan that never produced its Session and no longer describes the task
    // (abandonStaleCreatePlan): that one is given back, and this delivery plans afresh below.
    if (lease.status === 'BOUND' && !(await this.abandonStaleCreatePlan(ownerId, lease))) {
      const bound = lease.target as TaskRunTargetRecord;
      // Dispatched on what the row SAYS it is, never on which door read it: a bulk Run's plan and a
      // single run's are both `BOUND` receipts, and reading one as the other sends this takeover
      // looking for rows the request never named. Anything this binary does not recognise — a newer
      // version, a kind it has never heard of — is refused rather than guessed at: finishing
      // somebody else's command is worse than saying it cannot, and the replica that DOES
      // understand it still holds or will take the lease.
      const run = readExecuteTarget(bound);
      if (run && auto?.budgetRunnerId && auto.budgetRunnerId !== run.runnerId &&
          run.plan.kind === 'CREATE' && !await this.readOwnRun(ownerId, { id, title: run.title }, run.plan.sessionId)) {
        return this.standDownReleasing(lease, { ok: false as const, skipped: 'placement-changed' as const });
      }
      if (run) return this.applyExecuteTarget(lease, run);
      // A stand-down that was decided and bound but not yet frozen — its holder died in between.
      // The plan says the request writes nothing, so finishing it is recording that answer, which
      // is exactly what the holder was about to do.
      if (bound?.v === 1 && bound.kind === 'STAND_DOWN') {
        return this.applyStandDownTarget(lease, bound);
      }
      throw taskRunUnreadableTarget(lease.claim.actionKind, lease.claim.requestToken);
    }
    const task = await this.prisma.task.findFirst({
      where: { id, ownerId },
      select: {
        id: true,
        title: true,
        description: true,
        // What the run is judged against, read here because the prompt now carries it.
        acceptanceCriteria: true,
        acceptanceCommand: true,
        acceptanceExpectedExitCode: true,
        projectId: true, forkRunnerId: true,
        engine: true,
        provider: true,
        model: true,
        // The suggested tier, which routing reads for a fresh run.
        modelHint: true,
        modelHintReason: true,
        status: true,
        listId: true,
        isForeman: true,
        verifiesTaskId: true,
        dispatchHold: true,
        runAt: true,
        // Its startWhen (task-start-when.ts): the run that starts ends it, and a run its firing started is told so.
        startWhenConditionId: true,
        startWhenCondition: { select: dispatchConditionSelect },
        supersededByTaskId: true,
        terminalReason: true,
        // WHICH MOMENT this row is at (0137). An automatic delivery names one, and this is what it
        // is compared against — the fence below. Always present: the table is backfilled and seeded
        // by a trigger on every INSERT.
        dispatchEpoch: { select: { epoch: true } },
        // §13.1 AG6's two columns, plus the existence of one direct child. `take: 1` because the
        // question is existence, not a count — the parent of a hundred subtasks reads one row.
        completionPolicy: true,
        completionCriterion: true,
        children: { where: { ownerId }, select: { id: true }, take: 1 },
        // §13.6 SU6's derived half: a check of replaced work is obsolete even when the check itself
        // is healthy. Read here so the refusal is a sentence, not a raw constraint violation from
        // 0130's guard several layers down.
        verifies: { select: { supersededByTaskId: true, terminalReason: true } },
        list: { select: { maxConcurrent: true, instructions: true } },
        // Its runner's catalogue too: whether the run would have Auto (task-run-auto.ts).
        assignee: { select: { id: true, ...taskBindingSelect(), runner: !multiMachineReads() && { select: AUTO_RUNNER_SELECT } } },
        // How the run's work reaches its line, which the prompt says (§10.5 O-L3).
        codeless: true,
        project: { select: TASK_DELIVERY_SELECT },
        // The standard the prompt states for its evidence (step 3).
        ...TASK_STANDARD_SELECT,
      },
    });
    if (!task) throw new NotFoundException('task not found');
    // THE MOMENT FENCE. It is first among the ordinary dispatch gates because it decides whether
    // this delivery has any business evaluating them at all. Only automatic triggers pass `auto`;
    // an explicit Run Now is a person deciding to start the work now, and there is no moment for
    // it to be stale against.
    //
    // An automatic door names its request `<kind>:<task>:<epoch>` and carries the epoch its own
    // candidate scan read. If the row has moved to a later one, everything that scan concluded is
    // about a world that no longer exists — the appointment was replaced, the task reopened, a
    // prerequisite moved — and the pass that reads the NEW epoch is the one that gets to decide what
    // happens next. Starting anything here would take the execution claim under a name that belongs
    // to a moment that has passed, and the current moment's own request would then be refused as
    // "already running": the old event runs and the new one does not, which is the exact inversion
    // §7.7 D5-b4 exists to remove.
    //
    // FROZEN rather than released, and this is the one stand-down that may be. The epoch only ever
    // goes up, so this token names a moment that can never come back; every later delivery of it —
    // a redelivered sweep tick, a second replica that scanned before the change — is answering the
    // same gone moment and gets the same answer without touching a thing. Every other stand-down
    // below releases, because the fact that refused it can be un-done.
    const epoch = task.dispatchEpoch?.epoch ?? 0n;
    if (auto && !autoDispatchStillValid(epoch, auto.observedEpoch)) {
      return this.applyStandDownTarget(lease, {
        v: 1,
        kind: 'STAND_DOWN',
        taskId: task.id,
        reason: 'stale-epoch',
        observedEpoch: auto.observedEpoch.toString(),
        currentEpoch: epoch.toString(),
      });
    }
    // §13.6 SU6, BEFORE anything with an effect. Run Now used to reach the Session insert — which
    // 0130's guard deliberately allows, because the origin is USER and an owner-channel caller may
    // open a run on a replaced attempt — and only then reach `clearFailedForRetry`, whose
    // `FAILED → IN_PROGRESS` a retired row cannot legally take. The caller got a 500 with a Session
    // already started against it: the worst outcome available, since it is a half-success that
    // looks like a failure.
    //
    // The exception this does NOT close is the deliberate one: an explicit session_create against a
    // retired task still works. Reading a replaced attempt or salvaging something from it is a
    // decision somebody is making. "Run this task's work again", which is what execute means, is
    // the claim SU6 refuses — the work is being done by the successor.
    const refusal = taskWorkRefusal({
      supersededByTaskId: task.supersededByTaskId,
      terminalReason: task.terminalReason,
      subjectSupersededByTaskId: task.verifies?.supersededByTaskId ?? null,
      subjectTerminalReason: task.verifies?.terminalReason ?? null,
    }, uuidToBase62);
    if (refusal) {
      // A stand-down still ends this delivery's hold. Released rather than frozen: a supersession
      // link can be removed, and the same durable fact arriving later must be able to evaluate
      // again rather than replay a refusal from a world that has since changed back.
      if (auto) {
        return this.standDownReleasing(lease, { ok: false as const, skipped: 'superseded' as const });
      }
      throw new ConflictException(codedRefusal(409, 'TASK_RETIRED', `task ${uuidToBase62(id)}: ${refusal}`, {
        taskId: id,
        supersededByTaskId: task.supersededByTaskId ?? task.verifies?.supersededByTaskId,
      }));
    }
    // §13.1 AG6, in the same position and for the same reason it holds in §7.8's pass and at the
    // authorization commit point: after the two answers about whether this row is still the work,
    // before every clause that can lift.
    //
    // The door this method IS: Run Now, `task_start`, `orbit task start`, the dependency-unlock
    // trigger, the auto-run sweep, the scheduled sweep, the foreman sweep and the verification
    // filer all reach the Session through here. `batchExecute` does NOT — it classifies and calls
    // `planWorkspaceRun`/`applyWorkspaceRun` itself, so it carries the same predicate in its own
    // skip loop. The one
    // gate neither can bypass is migration 0132's trigger on the Session insert.
    //
    // An automatic caller SKIPS, like every other automatic stand-down here; a person gets a 409
    // with the sentence, because a manual Run on an aggregate parent is a real request that cannot
    // be honoured rather than a sweep that has nothing to do.
    if (taskStartOwnedByCompletion({
      completionPolicy: task.completionPolicy,
      completionCriterion: task.completionCriterion,
      verifiesTaskId: task.verifiesTaskId,
      hasDirectChildren: task.children.length > 0,
    })) {
      if (auto) {
        return this.standDownReleasing(
          lease, { ok: false as const, skipped: 'aggregate-parent' as const },
        );
      }
      const completionOwner = task.completionCriterion === 'VERIFICATION'
        && task.verifiesTaskId == null
        ? 'its independent verifier'
        : `aggregating its subtasks (${task.completionPolicy})`;
      throw new ConflictException(codedRefusal(
        409,
        'TASK_AGGREGATE_ONLY',
        `task ${uuidToBase62(id)}: this task is completed by ${completionOwner}, `
        + 'so it has no work of its own to run',
        { taskId: id },
      ));
    }
    // A cancelled project's tasks do not start, by any door (projectNotCancelledSql, which every
    // automatic scan applies before it gets here). Ahead of the prerequisites for the same reason as
    // the start check below: it holds every task in the project and outlasts them all. An automatic
    // caller stands down like every other here; a person — or an agent's `task_start` — is told
    // why and what lifts it.
    if (task.projectId) {
      const cancelled = await cancelledProjectOf(this.prisma, ownerId, task.projectId);
      if (cancelled) {
        if (auto) {
          return this.standDownReleasing(
            lease, { ok: false as const, skipped: 'project-cancelled' as const },
          );
        }
        throw new ConflictException({ ...projectCancelledRefusal(id, cancelled), taskId: id, projectId: task.projectId });
      }
    }
    // Nothing automatic starts a task in a project that does not move by itself: one its owner has
    // not started, or has paused (`project-pause-dispatch.ts`). Every automatic scan asks it in SQL
    // before it gets here; this is the answer for a scan that read the project before it was paused,
    // and for any automatic door that does not scan. Stands down like the others here, released, so
    // the same moment starts the task once the project moves again. A person's Run is not held.
    if (auto && task.projectId) {
      const still = await projectStandsStill(this.prisma, ownerId, task.projectId);
      if (still && !(still === 'project-not-started' && auto.continuesManualStart)) {
        return this.standDownReleasing(lease, { ok: false as const, skipped: still });
      }
    }
    // An agent does not start a project its owner has not started (`projectAwaitingStart`), nor one
    // its owner has paused (`pausedProjectOf`). Ahead of the prerequisites, because each holds every
    // task in the project and outlasts them all.
    if (runnerDoor && task.projectId) {
      const awaiting = await projectAwaitingStart(this.prisma, ownerId, task.projectId);
      if (awaiting) {
        throw new ConflictException({ ...projectNotStartedRefusal(id, awaiting), taskId: id, projectId: task.projectId });
      }
      const paused = await pausedProjectOf(this.prisma, ownerId, task.projectId);
      if (paused) throw new ConflictException({ ...projectPausedRefusal(id, paused), taskId: id, projectId: task.projectId });
    }
    const depFacts = (await this.dependencyFactsFor(ownerId, [id])).get(id) ?? [];
    const depState = computeDependencyState(depFacts);
    if (!canRun(depState)) {
      // §13.3 DEP: name the CHECK when a check is what refused. "Prerequisites are not all complete
      // yet" reads as a wait, and a verdict of FAIL is not one — it is a refusal with something to
      // go and do, and a person told to wait will simply click again.
      const gate = depFacts.find((fact) => fact.verificationGate != null)?.verificationGate;
      // §2.5 J9, said as what it is. "Prerequisites are not all complete yet" is false when they are
      // complete and one has not landed — and a person told that about a task whose prerequisite
      // finished an hour ago goes looking for work that nobody owes. The code says which of the three
      // it is: a refusal to act on (FAILED), or a wait for the system (NOT_LANDED, INCOMPLETE).
      const [code, message] = gate
        ? ['TASK_PREREQUISITE_FAILED', `A prerequisite cannot be treated as complete: ${verificationGateMessage(gate)}`]
        : depState === 'BLOCKED_FAILED'
          ? ['TASK_PREREQUISITE_FAILED', 'A prerequisite was cancelled — resolve it before running']
          : depFacts.some((fact) => fact.landed === false)
            ? ['TASK_PREREQUISITE_NOT_LANDED', await this.prerequisiteNotLandedRefusal(ownerId, id, depFacts)]
            : ['TASK_PREREQUISITES_INCOMPLETE', 'Prerequisites are not all complete yet, cannot run'];
      throw new BadRequestException(codedRefusal(400, code, message, { taskId: id }));
    }
    // The sweep already filters held tasks out in SQL; this is the manual button's half of the
    // same rule, so a pause cannot be quietly bypassed by clicking Run on a task inside one.
    // Reads the task's own hold, not its list's flag: the two must not be able to disagree, and
    // only one of them survives the list being deleted.
    if (task.dispatchHold) {
      throw new BadRequestException(codedRefusal(400, 'TASK_LIST_PAUSED', 'This task list is paused — resume it before running', {
        taskId: id, listId: task.listId,
      }));
    }
    if (!task.assignee) {
      throw new BadRequestException(codedRefusal(400, 'TASK_NO_ASSIGNEE', 'Assign a responsible workspace to the task first', { taskId: id }));
    }
    if (!multiMachineReads() && !taskBindingRunner(task.assignee)) {
      throw new BadRequestException(codedRefusal(
        400, 'TASK_ASSIGNEE_NO_RUNNER', 'The responsible workspace is not bound to a runner, cannot run',
        { taskId: id, assigneeId: task.assignee.id },
      ));
    }
    // The click is itself a durable semantic request to the Project coordinator. Record it only
    // after the run exists, NOT before it.
    //
    // It used to be written first, on the reasoning that a dispatch race would still leave a
    // truthful request for the coordinator. §13.6 SU6 makes that reasoning false: the run gates
    // above read the task before the transaction that starts it, and a supersession committing in
    // between makes the dispatch itself be refused — by 0130's guard, deterministically. Writing
    // the event first would then leave a durable USER request, and a Coordinator wake to answer it,
    // for a run that does not exist and never will. "Nothing happened" has to include the audit.
    //
    // Moved below the dispatch, the two failure directions are both honest: a refused dispatch
    // records nothing, and an event that fails to write leaves a session that is already running
    // and already announces itself through its own creation.
    // A run its condition started begins by saying so (docs/condition-triggers-design.md §6.2): the firing, and that
    // it checks the condition again itself before acting. Only an automatic start of a fired condition: a person's
    // task_start ignores the condition, and so does this brief.
    const prompt = this.buildExecutePrompt(task, auto ? task.startWhenCondition : null);
    // The commit-point half of the pre-check above. A supersession — or a lock this transaction
    // cannot have — landing between them is refused by the database, and arrives here as a typed
    // marker rather than as a session. Translated so the caller sees the same 409 either way,
    // instead of a 500 that depends on how narrowly it lost the race.
    const plannedRun = await this.planWorkspaceRun(
      ownerId,
      task,
      task.assignee,
      runRequestToken,
    );
    const routeReads = taskRouteReads(this.prisma, ownerId, this.now());
    const runWorkspace = await this.runPlacement(routeReads, task, task.assignee, plannedRun, prompt);
    if (auto?.budgetRunnerId && auto.budgetRunnerId !== runWorkspace.runnerId) {
      return this.standDownReleasing(lease, { ok: false as const, skipped: 'placement-changed' as const });
    }
    const runRunner = runWorkspace.runner;
    // Owner rulings R1, R2: a task runs only on a model that has Auto. The run this start would create,
    // or the paused run it would move onto the task's model pin, is refused before any session exists
    // when its model has none: a pin made before the rule, or a runner where no model has Auto. An
    // automatic start stands down instead, released like the others here, and says why on the task once.
    if (plannedRun.kind === 'CREATE' || (plannedRun.kind === 'RESUME' && task.model != null)) {
      const noAuto = await this.taskModelAutoRefusal(ownerId, {
        id: task.id,
        assigneeId: task.assignee!.id, machine: runWorkspace.machine,
        engine: task.engine,
        provider: task.provider,
        model: task.model,
      }, 'start', { taskId: id }, runRunner);
      if (noAuto) {
        if (auto) {
          await this.recordNoAutoStart(task.id, noAuto);
          return this.standDownReleasing(lease, { ok: false as const, skipped: 'model-has-no-auto' as const });
        }
        throw new BadRequestException(noAuto);
      }
    }
    // A paused run answers in its own mode, so handing it this brief is giving it a turn, and a session
    // reaches it as `session_send` would (sessions/session-reach.ts). Let through narrower, who pressed is
    // frozen with the plan and said in the block §2.2 delivers after the brief. The turn stays the task's
    // brief and is not signed: a signed turn is a session's message to every reader of that column, and
    // this one is drawn and settled as a brief. No wider than the run, it is as it was.
    const planned: TaskRunPlan = actingSessionId && plannedRun.kind === 'RESUME'
      && (await this.sessions.assertMayReach(ownerId, actingSessionId, plannedRun.sessionId, 'resumeRun')).narrower
      ? { ...plannedRun, narrowerSessionId: actingSessionId }
      : plannedRun;
    // Routed for a fresh run only (docs/model-routing-design.md §8.1). The decision is frozen,
    // recorded and dispatched with whenever a tier was decided; a run with no tier keeps the task's
    // pins and names no effort, as before routing. A RESUME or ADOPT is never
    // routed: that run has already started. With the account's switch off there is no decision at
    // all (planTaskRunRoute), and the run is planned as before routing existed.
    const plannedRoute = planned.kind === 'CREATE'
      ? await this.routeFreshRun(
        routeReads, task, runWorkspace,
        prompt,
        { ownerId, sessionId: planned.sessionId },
      )
      : null;
    // Nothing can run it (docs/routing-account-health-design.md §7.5): no run is started on an account that cannot run,
    // and the task waits for the first trial due. Nor more than one tier below the tier it asks
    // (docs/model-routing-design.md §3.6): the task waits for a model in reach. An automatic start stands down,
    // released, so the same moment starts it then; a person's start is told why and when.
    if (plannedRoute?.hold) {
      const hold = plannedRoute.hold;
      if (auto) {
        return this.standDownReleasing(lease, {
          ok: false as const,
          skipped: hold.kind === 'MODEL_TIER_UNAVAILABLE' ? 'model-tier-unavailable' as const : 'account-needs-action' as const,
        });
      }
      throw new ConflictException({
        statusCode: 409,
        code: hold.kind,
        message: hold.reason,
        taskId: task.id,
        hold,
      });
    }
    const route = routeOfPlan(plannedRoute);
    // A fresh run starts in Auto. A paused run keeps its own mode.
    if (actingSessionId && planned.kind === 'CREATE') {
      await this.sessions.assertMayStartInMode(
        ownerId,
        actingSessionId,
        {
          ...taskRunDispatch(task, route),
          workspaceId: task.assignee!.id, machine: runWorkspace.machine,
          permissionMode: PermissionMode.AUTO,
          anchor: () => taskRunAnchor(this.prisma, task.id),
        },
        'This task would start in Auto. A person can press Start on the task page, or ' +
          'switch this session to Auto.',
      );
    }
    // Owner rulings R1, R2: a fresh run that names no model is not left to a runner default without Auto.
    const autoModel = planned.kind === 'CREATE'
      ? await this.autoModelFor(
        ownerId, task.id, task.assignee!.id, taskRunDispatch(task, route), runRunner, runWorkspace.machine,
      )
      : null;
    const frozen: TaskRunExecuteTarget = {
      v: 3,
      kind: 'RUN',
      plan: planned,
      taskId: task.id,
      title: `Task: ${task.title}`,
      prompt,
      workspaceId: task.assignee!.id,
      runnerId: runWorkspace.runnerId,
      ...(runWorkspace.machineId && { workspaceMachineId: runWorkspace.machineId }),
      ...(runWorkspace.skippedMachines?.length ? { skippedMachines: runWorkspace.skippedMachines } : {}),
      ...taskRunDispatch(task, route),
      ...(autoModel ? { autoModel } : {}),
      route: withAutoModelReason(route, autoModel),
      projectId: task.projectId ?? null,
      // The list doubles as a durable batch so its cap is enforced by the claim transaction's
      // existing batch gate — no second scheduler. Only when the list actually sets a cap:
      // batch_id with a NULL batch_max_concurrent makes the gate's `count(*) < NULL` evaluate to
      // NULL, and the session would never be claimed at all.
      batch: task.listId && task.list?.maxConcurrent != null
        ? { id: task.listId, maxConcurrent: task.list.maxConcurrent }
        : null,
      dispatchOrigin: auto ? SessionDispatchOrigin.LEGACY_SWEEP : SessionDispatchOrigin.USER,
      runSource: auto ? SessionRunSource.TASK_LIST_AUTO : SessionRunSource.MANUAL,
      runAt: task.runAt ? task.runAt.toISOString() : null,
      startWhenConditionId: task.startWhenConditionId ?? null,
      clearFailed: task.status === TaskStatus.FAILED,
      auto: auto != null,
    };
    return this.applyExecuteTarget(lease, frozen);
  }

  /**
   * CARRY OUT a frozen command: bind it, apply it, apply its effects, freeze the answer.
   *
   * The only path that writes anything for a single run, reached identically by the holder that
   * planned it and by a takeover that read it off the receipt — which is what makes "the same
   * request, the same answer" a property of the code rather than of timing.
   */
  /**
   * A bound target with the engine its run is created on (docs/provider-engine-contract.md §6.4). A v3
   * target names one, or names none on purpose; one bound before targets carried an engine
   * (`fromVersion`) reads as none, which `sessions.create` resolves from its provider alone — except
   * where an older replica bound it in the mixed window for a task whose provider pin it names and
   * whose engine is pinned too: that run takes the engine pin (taskRunEngine).
   */
  private async withReceiptEngine<T extends { taskId: string; engine: string | null; provider: string | null }>(
    target: T,
    fromVersion: number | undefined,
  ): Promise<T> {
    if (!fromVersion || target.engine || !target.provider) return target;
    const task = await this.prisma.task.findUnique({
      where: { id: target.taskId },
      select: { engine: true, provider: true },
    });
    return { ...target, engine: taskRunEngine(target, task) };
  }

  private async applyExecuteTarget(
    lease: Extract<TaskRunLease, { held: true }>,
    frozen: TaskRunExecuteTarget,
  ): Promise<TaskRunAnswer> {
    const { ownerId, requestToken } = lease.claim;
    // The plan in force. A holder that lost its lease mid-plan loses this compare-and-set to
    // whoever took over and gets THAT plan back; a `null` here means the row is not bound and this
    // delivery no longer holds it, which is a refusal rather than a licence to use a local value.
    const bound = await this.bindRunRequest(lease.claim, frozen) as TaskRunTargetRecord | null;
    if (!bound) throw taskRunInProgress(lease.claim.actionKind, requestToken);
    // The plan in force may not be the one this call computed — a takeover may have bound its own —
    // and it may not even be a run. Both are read off the row rather than assumed.
    const read = readExecuteTarget(bound);
    if (!read) throw taskRunUnreadableTarget(lease.claim.actionKind, requestToken);
    const target = await this.withReceiptEngine(read, read.fromVersion);
    const task = boundRunTask(target);
    // The BOUND plan's decision, so a takeover records the one that is being carried out.
    await this.recordRouteDecision(ownerId, target.taskId, requestToken, target.plan, target.route);
    let sessionId: string;
    try {
      sessionId = await this.runTaskWorkTranslatingFences(() => this.applyWorkspaceRun(
        ownerId,
        task,
        { id: target.workspaceId, runnerId: target.runnerId, machineId: target.workspaceMachineId, skippedMachines: target.skippedMachines },
        target.prompt,
        target.title,
        target.batch ?? undefined,
        {
          dispatchOrigin: target.dispatchOrigin as SessionDispatchOrigin,
          runSource: target.runSource as SessionRunSource,
          // Unconditionally true. Every door through here is starting the task's work — Run Now,
          // the schedule sweep, the dependency sweep, a batch — and none of them is somebody
          // opening a window onto a run that already happened. That is the distinction 0130's guard
          // needs.
          startsTaskWork: true,
        },
        target.plan,
        lease.claim,
      ));
    } catch (e) {
      // THE PLAN FAILED. Which of two very different things that is has to be READ, because the
      // answers are opposite: a contended lock is worth coming back for, and a plan whose target no
      // longer exists is a request that can only ever fail — and leaving THAT one BOUND makes every
      // future delivery re-attempt the same doomed write for ever, under a token that can never
      // produce an answer.
      const settled = await this.resolveAppliedArtifact(ownerId, task, target.plan);
      if (settled.kind === 'TRANSIENT') throw e;
      if (settled.kind === 'DONE') {
        if (target.plan.kind === 'CREATE') {
          await this.reclaimFailedRuns({ ownerId, taskIds: [target.taskId], excludeSessionId: settled.sessionId });
        }
        this.logger.log(
          `task ${uuidToBase62(target.taskId)}: the planned effect was already on the row; ` +
            'answering from it rather than from the failure',
        );
        return this.completeRunReceipt<TaskRunAnswer>(
          lease.claim, { ok: true as const, sessionId: settled.sessionId },
        );
      }
      this.logger.warn(
        `task ${uuidToBase62(target.taskId)}: this request's target is gone (${settled.why}); ` +
          'answering it as tombstoned',
      );
      return this.completeRunReceipt<TaskRunAnswer>(
        lease.claim, { ok: false as const, skipped: 'target-tombstoned' as const },
      );
    }
    if (target.clearFailed) {
      await this.clearFailedForRetry(ownerId, target.taskId).catch((e) =>
        this.logger.warn(`clearFailedForRetry for task ${target.taskId} failed: ${e?.message ?? e}`));
    }
    // A run is away on this task, which answers the exception its last failure opened (§4.2 RETRIED).
    await this.openItems?.resolveByFact([target.taskId]);
    // The run is away, so the appointment has been kept — including when this call IS the button
    // that superseded it. A future run_at is deliberately not a veto on this path: "the earliest
    // time it starts by itself" says nothing about a person deciding to start it now, and a Run
    // button that refused would leave the only way to run a scheduled task early being to cancel
    // its schedule first.
    await this.consumeRunAt(
      ownerId, target.taskId, target.runAt ? new Date(target.runAt) : null,
    ).catch((e) =>
      this.logger.warn(`consumeRunAt for task ${target.taskId} failed: ${e?.message ?? e}`));
    // And a startWhen ends with the start that keeps it, whichever door this is: task_start ignores the condition
    // and ends it too (docs/condition-triggers-design.md §5.2).
    await this.consumeStartWhen(ownerId, target.taskId, target.startWhenConditionId).catch((e) =>
      this.logger.warn(`consumeStartWhen for task ${target.taskId} failed: ${e?.message ?? e}`));
    // Frozen last, and after the post-commit steps rather than before them: those are idempotent
    // recomputations of facts that follow from the Session, so a repeat that lands before this
    // write re-derives them harmlessly, while a repeat that lands after gets the same bytes without
    // touching anything.
    //
    // The value RETURNED is the row's, not this call's. A holder whose lease expired mid-flight
    // loses the compare-and-set to whoever took over, and handing back its own local answer would
    // give a caller a result the request does not have.
    return this.completeRunReceipt<TaskRunAnswer>(lease.claim, { ok: true as const, sessionId });
  }

  /**
   * The hold a dispatch of this task would meet now, routed as the dispatch routes it but claiming nothing: for an
   * account health set aside (§7.5), or for a model tier out of reach (docs/model-routing-design.md §3.6), which no
   * account's health says anything about, so the route is planned whatever health holds. One task's read pays that
   * plan; a list plans only the tasks that could be held (accountHoldsFor), sharing `reads` between them. A
   * decoration: a failure reads as no hold, logged.
   */
  private async accountHold(
    ownerId: string,
    task: TaskRouteSubject & { title: string; description?: string | null; assigneeId?: string | null },
    reads: TaskRouteReads = taskRouteReads(this.prisma, ownerId, this.now()),
    placement?: TaskMachineStart,
  ): Promise<ModelRoutingHold | null> {
    try {
      const health = await reads.health();
      // The task's own run is an account's trial now: it is not waiting, it is taking the trial (§7.5).
      const [ownTrial] = await this.prisma.$queryRaw<Array<{ one: number }>>`
        SELECT 1 AS "one" FROM "account_health" h JOIN "session" s ON s."id" = h."trial_session_id"
         WHERE h."owner_id" = ${ownerId}::uuid AND h."cleared_at" IS NULL AND s."task_id" = ${task.id}::uuid
         LIMIT 1`;
      if (ownTrial) return null;
      if (multiMachineReads()) {
        const start = placement ?? await this.previewTaskMachine(reads, task, `${task.title}\n\n${task.description ?? ''}`);
        return start?.route?.hold ?? null;
      }
      const workspace = task.assigneeId ? await reads.workspace(task.assigneeId) : null;
      if (!workspace?.runnerId) return null;
      const route = await planTaskRunRoute(reads, task, { id: task.assigneeId!, runnerId: workspace.runnerId },
        `${task.title}\n\n${task.description ?? ''}`, health);
      return route?.hold ?? null;
    } catch (e) {
      this.logger.warn(`task ${task.id}: account hold not read: ${(e as Error)?.message ?? e}`);
      return null;
    }
  }

  /**
   * The holds among a project's open auto-run tasks (§8 item 3), for the project's Needs you row.
   */
  async accountHolds(ownerId: string, projectId: string): Promise<Map<string, ModelRoutingHold>> {
    const tasks = await this.prisma.task.findMany({
      where: { ownerId, projectId, status: TaskStatus.OPEN, autoRunWhenReady: true, assigneeId: { not: null } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    return this.accountHoldsFor(ownerId, tasks.map((t) => t.id));
  }

  /**
   * What `accountHold` says of each of these tasks, for a list page or a project's tasks; at most 50 are asked.
   *
   * What it costs. Planning a route is a dozen or so reads, so a row is planned only when it could be held. While the
   * owner has a blocked account, every row could (§7.5). Otherwise only a tier wait can stand
   * (docs/model-routing-design.md §3.6), which takes smart model selection on, no model pin, no run carrying the task,
   * and a tier of L or higher: asked now, or reachable because an earlier run can raise it. Finding those rows is four
   * reads whatever the page holds (the blocked-account probe, the owner, the tasks, their runs), and a page with none
   * of them pays nothing more. Among the planned rows, those that have never run and ask the same tier of the same
   * workspace, project and pins share one plan, since nothing else about them changes whether a hold stands.
   */
  async accountHoldsFor(ownerId: string, taskIds: readonly string[]): Promise<Map<string, ModelRoutingHold>> {
    const held = new Map<string, ModelRoutingHold>();
    if (taskIds.length === 0) return held;
    const reads = taskRouteReads(this.prisma, ownerId, this.now());
    const [blocked] = await this.prisma.$queryRaw<Array<{ one: number }>>`
      SELECT 1 AS "one" FROM "account_health" WHERE "owner_id" = ${ownerId}::uuid AND "cleared_at" IS NULL AND "state" = 'BLOCKED' LIMIT 1`;
    const owner = await reads.owner();
    const routing = modelRoutingEnabled(owner);
    if (!blocked && !routing) return held;
    const ids = [...taskIds].slice(0, 50);
    const tasks = await this.prisma.task.findMany({
      where: {
        ownerId, id: { in: ids }, status: TaskStatus.OPEN, autoRunWhenReady: true, assigneeId: { not: null },
        ...(blocked ? {} : { model: null }),
      },
      select: {
        id: true, title: true, description: true, assigneeId: true, projectId: true, forkRunnerId: true, engine: true, provider: true, model: true,
        modelHint: true, modelHintReason: true, completionCriterion: true, acceptanceCommand: true, verifiesTaskId: true,
        isForeman: true, _count: { select: { dependedOnBy: true } },
      },
    });
    if (tasks.length === 0) return held;
    const runs = await this.prisma.$queryRaw<Array<{ id: string; carried: boolean }>>(Prisma.sql`
      SELECT t."id", ${Prisma.raw(taskCarriedSql('t'))} AS "carried"
        FROM "task" t
       WHERE t."owner_id" = ${ownerId}::uuid AND t."id" = ANY(${tasks.map((t) => t.id)}::uuid[])
         AND EXISTS (SELECT 1 FROM "session" s WHERE s."task_id" = t."id" AND s."starts_task_work" = true)`);
    const ran = new Map(runs.map((run) => [run.id, run.carried]));
    const plans = new Map<string, Promise<ModelRoutingHold | null>>();
    for (const task of tasks) {
      const asked = startingTier(MODEL_ROUTING_LEVELS.find((level) => level === task.modelHint), {
        completionCriterion: task.completionCriterion,
        hasAcceptanceCommand: task.acceptanceCommand != null,
        verifiesTask: task.verifiesTaskId != null,
        isForeman: task.isForeman,
        dependents: task._count.dependedOnBy,
        promptChars: `${task.title}\n\n${task.description ?? ''}`.length,
      }, optimizeForOf(owner)).level;
      const hasRun = ran.has(task.id);
      // A run carrying the task is not waiting for a tier.
      const carried = ran.get(task.id) === true;
      if (!blocked && (carried || (!hasRun && asked !== 'L' && asked !== 'XL'))) continue;
      const key = hasRun
        ? task.id
        : JSON.stringify([task.assigneeId, task.forkRunnerId, task.projectId, task.engine, task.provider, task.model, routing ? asked : null]);
      let plan = plans.get(key);
      if (!plan) plans.set(key, (plan = this.accountHold(ownerId, task, reads)));
      const hold = await plan;
      if (hold && !(carried && hold.kind === 'MODEL_TIER_UNAVAILABLE')) held.set(task.id, hold);
    }
    return held;
  }

  /** Preview only. A hard refusal still reaches the dispatch door for its normal recovery and fork-refusal record. */
  private async previewTaskMachine(
    reads: TaskRouteReads, task: TaskRouteSubject & { forkRunnerId?: string | null; assigneeId?: string | null },
    prompt: string,
  ) {
    if (!multiMachineReads() || !task.assigneeId) return undefined;
    try {
      return await this.machineForFreshRun(reads, task, task.assigneeId, prompt);
    } catch (e) {
      if (e instanceof BadRequestException || e instanceof ConflictException || e instanceof NotFoundException) return undefined;
      throw e;
    }
  }

  private async sweepMachineStarts(rows: readonly { id: string }[]) {
    const starts = new Map<string, TaskMachineStart>();
    if (!multiMachineReads()) return starts;
    const reads = new Map<string, TaskRouteReads>();
    for (let offset = 0; offset < rows.length; offset += TASK_ID_QUERY_CHUNK) {
      const tasks = await this.prisma.task.findMany({
        where: { id: { in: rows.slice(offset, offset + TASK_ID_QUERY_CHUNK).map(t => t.id) } },
        select: { ...taskPlacementSelect, startWhenCondition: { select: dispatchConditionSelect } },
      });
      for (const task of tasks) {
        let owner = reads.get(task.ownerId);
        if (!owner) {
          owner = taskRouteReads(this.prisma, task.ownerId, this.now());
          reads.set(task.ownerId, owner);
        }
        const start = await this.previewTaskMachine(owner, task, this.buildExecutePrompt(task, task.startWhenCondition));
        if (start) starts.set(task.id, start);
      }
    }
    return starts;
  }

  /** Existing sessions keep their runner. Only a fresh CREATE is placed by priority. */
  private async runPlacement(
    reads: TaskRouteReads, task: TaskRouteSubject & { forkRunnerId: string | null },
    workspace: NonNullable<BatchRunTask['assignee']>, plan: TaskRunPlan, prompt: string,
  ) {
    const silentRunnerId = plan.kind === 'CREATE' && plan.releasesLostRunId
      ? await this.silentManagedRunnerOf(plan.releasesLostRunId) : undefined;
    if (multiMachineReads()) {
      if (plan.kind === 'CREATE') {
        const start = await this.machineForFreshRun(reads, task, workspace.id, prompt, silentRunnerId);
        // Nor is the held run given up for a machine that could not start it now: it waits, and the next pass asks again.
        if (silentRunnerId && start.pass === 3) throw lostRunnerStillSilent();
        return { id: workspace.id, runnerId: start.runnerId, machineId: start.machineId, machine: start.seedMachine,
          skippedMachines: start.skippedMachines, runner: autoRunnerFrom(await reads.runner(start.runnerId)) };
      }
      const session = await this.prisma.session.findUniqueOrThrow({
        where: { id: plan.sessionId }, select: { assignedRunnerId: true, workspaceMachineId: true },
      });
      if (session.assignedRunnerId) {
        return { id: workspace.id, runnerId: session.assignedRunnerId, machineId: session.workspaceMachineId ?? undefined,
          runner: autoRunnerFrom(await reads.runner(session.assignedRunnerId)) };
      }
    }
    const runnerId = taskBindingRunner(workspace);
    if (!runnerId) throw new ConflictException({ code: 'WORKSPACE_NO_MACHINE', message: 'This workspace has no automatic machine.' });
    if (runnerId === silentRunnerId) throw lostRunnerStillSilent();
    return { id: workspace.id, runnerId, runner: autoRunnerFrom(workspace.runner) };
  }

  /**
   * The Orbit Cloud runner a lost run was held for, while it is still silent with no stop recorded (its manager calls it
   * READY): its replacement never starts there (owner decision, 2026-12-17).
   */
  private async silentManagedRunnerOf(lostRunId: string): Promise<string | undefined> {
    const run = await this.prisma.session.findUnique({
      where: { id: lostRunId },
      select: {
        assignedRunnerId: true,
        assignedRunner: { select: { status: true, ...RUNNER_BEATS, managedRunner: { select: { managementState: true } } } },
      },
    });
    const runner = run?.assignedRunner;
    return runner?.managedRunner?.managementState === 'READY' && !runnerIsOnline(runner) ? run!.assignedRunnerId! : undefined;
  }

  /** Choose placement before freezing a route. Only the winning machine can spend a trial claim or a batch allowance. */
  private async machineForFreshRun(
    reads: TaskRouteReads, task: TaskRouteSubject & { forkRunnerId?: string | null }, workspaceId: string, prompt: string,
    silentRunnerId?: string,
  ) {
    const workspace = await reads.workspace(workspaceId);
    if (!workspace) throw new NotFoundException('workspace not found');
    const codebase = await this.prisma.projectCodebase.findFirst({
      where: { ownerId: reads.ownerId, slot: 'primary', project: { tasks: { some: { id: task.id, codeless: false } } } },
      select: { canonicalRepoUrl: true, remoteName: true, refAuthority: true },
    });
    return resolveWorkspaceMachineStart(this.prisma, this.sessions.engineProviderDeps(), {
      ownerId: reads.ownerId, workspace, freeTrial: null, worktree: task.forkRunnerId ? 'fork' : undefined,
      sourceRepoUrl: codebase?.canonicalRepoUrl,
      sourceRemote: codebase?.refAuthority === 'REMOTE' ? codebase.remoteName ?? 'origin' : undefined,
      dto: { workspaceId, taskId: task.id, prompt, engine: task.engine ?? undefined, provider: task.provider ?? undefined,
        model: task.model ?? undefined, permissionMode: PermissionMode.AUTO },
      anchor: () => taskRunAnchor(this.prisma, task.id),
      taskRoute: machine => this.routeFreshRun(reads, task, { id: workspaceId, runnerId: machine.runnerId, machine }, prompt, undefined, true),
    }, { forkRunnerId: task.forkRunnerId ?? undefined, taskId: task.id, silentRunnerId, ownerPick: false });
  }

  /**
   * The route for one fresh run, or null when it could not be worked out — or when the account has
   * smart model selection off, which routes nothing. Routing never refuses (contract §7.2 P7): a
   * failure here is logged and the run is planned exactly as without it.
   */
  private async routeFreshRun(
    reads: TaskRouteReads,
    task: TaskRouteSubject,
    workspace: { id: string; runnerId: string; machine?: SeedMachine },
    prompt: string,
    run?: { ownerId: string; sessionId: string },
    preview = false,
  ): Promise<PlannedTaskRunRoute | null> {
    try {
      let health = await reads.health();
      // An account whose block ran out is tried by one run at a time (§6.5): the pick claims its trial for this run's
      // Session, and a dispatch that loses the claim routes again with that account read as being tried. Bounded:
      // each round excludes one more account.
      for (let round = 0; ; round += 1) {
        const route = await planTaskRunRoute(reads, task, workspace, prompt, health, preview);
        if (!route?.trial || !run || round >= TRIAL_CLAIM_ROUNDS) return route;
        const claim = await claimTrialByKey(this.prisma, run.ownerId, route.trial.subject, route.trial.scopeModel, run.sessionId, reads.now);
        if (claim !== 'HELD') return route;
        health = withTrialHeld(health, route.trial.subject);
      }
    } catch (e) {
      this.logger.warn(`task ${task.id}: no route decided: ${(e as Error)?.message ?? e}`);
      return null;
    }
  }

  /**
   * Record a bound CREATE plan's route as its Route Decision, after the bind and before the effect
   * (docs/model-routing-design.md §8.1). Idempotent per run request, so a replay adds nothing; and
   * never in the run's way — the decision is a record about the run, not a gate in front of it.
   */
  private async recordRouteDecision(
    ownerId: string,
    taskId: string,
    requestToken: string,
    plan: TaskRunPlan,
    route: TaskRunRoute | null,
  ): Promise<void> {
    if (!route || plan.kind !== 'CREATE') return;
    await recordTaskRouteDecision(this.prisma, {
      ownerId, taskId, requestToken, sessionId: plan.sessionId, route,
    }).catch((e) => this.logger.warn(`task ${taskId}: route decision not recorded: ${e?.message ?? e}`));
  }

  /** The fire hook: a task's condition fired, so the task gets a new dispatch moment, inside the firing's transaction. */
  private async onStartWhenFired(tx: Prisma.TransactionClient, firing: ConditionFiring): Promise<void> {
    if (!firing.condition.taskId) return;
    await tx.$executeRaw`SELECT "task_dispatch_epoch_advance"(ARRAY[${firing.condition.taskId}::uuid])`;
  }

  /** Spend a startWhen: its condition ends and the task's pointer clears, as consumeRunAt spends a runAt. */
  private async consumeStartWhen(ownerId: string, taskId: string, conditionId: string | null | undefined): Promise<void> {
    if (!conditionId) return;
    const cleared = await withTransactionRetry(
      this.prisma,
      (tx) => endStartWhen(tx, ownerId, taskId, conditionId, new Date()),
      this.transientWriteRetry('tasks.consumeStartWhen'),
    );
    if (cleared) this.publishKnownTaskRows(ownerId, [taskId]);
  }

  /**
   * Spend a one-shot schedule: the task has been dispatched, so `run_at` goes back to NULL and
   * the task will not be started by the clock again.
   *
   * Compare-and-set on the instant the caller read, NOT a blind `update({ runAt: null })`. A
   * dispatch is several awaits long — the read, the dependency check, the session create — and a
   * user rescheduling the task inside that window has stated a new intention about a run that had
   * not happened yet. Matching on the old value makes that write win: the clear applies to the
   * appointment that was kept, and a different one is left standing. It is also what makes the
   * consumption exactly-once under an at-least-once sweep, since the second attempt matches
   * nothing.
   *
   * Unscheduled tasks — the overwhelming majority, and every task that predates the column — cost
   * one comparison and no query at all.
   */
  private async consumeRunAt(
    ownerId: string,
    taskId: string,
    runAt: Date | null | undefined,
  ): Promise<void> {
    if (!runAt) return;
    const res = await this.prisma.task.updateMany({
      where: { id: taskId, ownerId, runAt },
      data: { runAt: null },
    });
    // Only when it actually cleared: a lost CAS means somebody else's schedule is now on the row,
    // and telling their clients the task changed because we failed to change it is noise.
    if (res.count > 0) {
      this.publishKnownTaskRows(ownerId, [taskId]);
    }
  }

  /**
   * Drop a task's FAILED label once a retry has actually been dispatched for it. Without
   * this the task keeps the status of the run that died: it stays counted under Failed and
   * listed in that filter while its row shows a live "Running" pill — the retry looks like
   * it never happened.
   *
   * IN_PROGRESS, not OPEN, is the target: it is the state reclaimStalledTask rewrites when
   * a run ends badly, so a retry that fails again lands back at FAILED. Parking it at OPEN
   * would silently swallow that second failure.
   *
   * The write is conditional on the task still being FAILED so a run that already reported
   * its own outcome is never dragged backwards.
   */
  private async clearFailedForRetry(ownerId: string, taskId: string): Promise<void> {
    // §13.6 SU6 in the WHERE clause, as a backstop rather than as the gate: `execute` refuses a
    // retired task before it has done anything, and this is what makes a supersession that landed
    // between that refusal and this write a no-op instead of a constraint violation. Matching zero
    // rows is already a normal outcome here (the task may have been retried by something else), so
    // there is nothing new to handle — which is the point of putting it here and not in a check.
    const res = await this.prisma.task.updateMany({
      where: {
        id: taskId,
        ownerId,
        status: TaskStatus.FAILED,
        terminalReason: null,
        supersededByTaskId: null,
      },
      data: { status: TaskStatus.IN_PROGRESS },
    });
    if (res.count > 0) {
      // FAILED -> IN_PROGRESS is also a prerequisite fact. Name every directly affected row; a
      // supersession-chain fan-out is deliberately answered by the helper's resync sentinel.
      await this.publishAffectedTaskRows(ownerId, [taskId], [taskId]);
    }
  }

  /**
   * The run prompt: what this task is, how its list's work is done, and the reporting protocol
   * every task run follows.
   *
   * The list's standing instructions are assembled in here at dispatch rather than copied into
   * each task at creation, which is what makes editing them take effect on every task not yet
   * started — including ones already queued — for one write instead of one per task.
   *
   * They sit after the task's own description because the description is what identifies the
   * work; the instructions are the procedure it belongs to. With no instructions the string is
   * byte-for-byte what it was before this layer existed, so an untouched list dispatches exactly
   * as it always did.
   */
  private buildExecutePrompt(task: {
    id: string;
    projectId?: string | null;
    criterionRevision?: number | null;
    criterionDefinition?: { id: string; text: string } | null;
    title: string;
    description?: string | null;
    acceptanceCriteria?: string | null;
    acceptanceCommand?: string | null;
    acceptanceExpectedExitCode?: number | null;
    completionCriterion?: TaskCompletionCriterionValue | null;
    isForeman?: boolean;
    verifiesTaskId?: string | null;
    list?: { instructions?: string | null } | null;
    codeless?: boolean | null;
    project?: Parameters<typeof buildTaskExecutionPrompt>[0]['project'];
  }, condition?: Prisma.ConditionGetPayload<{ select: typeof dispatchConditionSelect }> | null): string {
    // Neither a foreman nor a verifier is performing the list's work — one coordinates it, the
    // other checks it — so the standing instructions, which say how that work is done, would be
    // noise at best and misdirection at worst. For a verifier it is worse than noise: handing it
    // the work procedure is the surest way to get it to do the job itself instead of judging it,
    // which launders a failure into a pass.
    const brief = buildTaskExecutionPrompt(task);
    if (!condition || !startWhenPermits(condition)) return brief;
    const firing = conditionStartedBlock({ ...condition, firedValue: condition.events[0]?.value ?? null });
    return `${firing}\n\n${brief}`;
  }

  /**
   * Run several tasks in one action. Each task's responsible workspace is kicked off the
   * same way as {@link execute} (resume-or-create), but a missing assignee/runner skips
   * that task instead of failing the batch, and per-task errors are collected.
   *
   * `maxConcurrent`, when given, is a cap *for this batch only*: all the dispatched
   * sessions share one batchId and this limit, and the claim queue gates mid-turn sessions
   * per batch on it — independently of, and on top of, each runner's own max_concurrent.
   * It is NOT written to any runner, so a batch run never disturbs a runner's persistent
   * slots. The rest queue and start as batch (and runner) slots free.
   */
  /**
   * Run a task-work call, turning migration 0130's typed fences into 409s.
   *
   * The pre-checks in `execute` and `batchExecute` are the friendly half; this is what happens when
   * a supersession, or a lock this transaction cannot have, lands between the check and the write.
   * The database refuses by name, and without this the caller would get a 500 whose text is a
   * PostgreSQL constraint message — for a condition with a remedy they can act on.
   */
  private async runTaskWorkTranslatingFences<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const fenced = taskFenceConflictMessage(error);
      if (fenced) throw new ConflictException(fenced);
      throw error;
    }
  }

  async batchExecute(
    ownerId: string,
    taskIds: string[],
    maxConcurrent?: number,
    /**
     * What names this PRESS of the bulk Run. Each task inside it gets its own request name derived
     * from the pair (`TASK_RUN_TRIGGER.batch`), so a retry of the press is the same request for
     * every task in it while two different presses stay two. As on `execute`, a caller that sends
     * none gets one minted here and is owed no lost-response idempotency for it.
     */
    requestToken?: string,
  ): Promise<TaskBatchRunResult> {
    // The receipt, before every mutable check, exactly as the single door does it — and here it
    // decides more, because a bulk Run's answer is a TALLY. A repeat that re-evaluated the world
    // would report its own live runs as "already running", its own batch as a second empty one, and
    // a task that has since been paused as skipped: three different answers to one press.
    const pressToken = requestToken ?? randomUUID();
    const lease = await this.leaseRunRequest(
      ownerId,
      TASK_RUN_ACTION.batchExecute,
      pressToken,
      taskRunFingerprint.batchExecute(taskIds, maxConcurrent),
    );
    if (!lease.held) return lease.result as TaskBatchRunResult;
    try {
      // Already decided. As at the single door, not one mutable check may run again: a bulk Run's
      // answer is a tally over rows that all move, so re-classifying is answering a different
      // question with the same name on it.
      //
      // Except an item whose CREATE never produced its Session and no longer describes its task
      // (replanStaleBatchItems): that item is planned afresh, and the rest of the plan is kept.
      if (lease.status === 'BOUND') {
        const bound = readBatchPlan(lease.target);
        if (!bound) throw taskRunUnreadableTarget(TASK_RUN_ACTION.batchExecute, pressToken);
        return await this.applyBatchPlan(lease, await this.replanStaleBatchItems(lease, bound));
      }
      return await this.batchExecuteLeased(ownerId, taskIds, maxConcurrent, pressToken, lease);
    } catch (e) {
      await this.releaseRunRequest(lease.claim).catch(() => undefined);
      if (e instanceof TaskRunFenceLost) {
        throw taskRunInProgress(TASK_RUN_ACTION.batchExecute, pressToken);
      }
      throw e;
    }
  }

  /**
   * One task's item in a bulk Run's plan: where its run goes and everything applying it needs,
   * decided now. What a fresh press does per runnable task, and what a stale item is planned again
   * with (replanStaleBatchItems).
   */
  private async planBatchItem(
    ownerId: string,
    routeReads: TaskRouteReads,
    t: BatchRunTask,
    pressToken: string,
  ): Promise<TaskRunBatchItemPlan | { held: string }> {
    const prompt = this.buildExecutePrompt(t);
    const workspace = t.assignee!;
    const itemPlan = await this.planWorkspaceRun(
      ownerId, t, workspace, TASK_RUN_TRIGGER.batch(pressToken, t.id),
    );
    let runWorkspace;
    try {
      runWorkspace = await this.runPlacement(routeReads, t, workspace, itemPlan, prompt);
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) return { held: e.message };
      throw e;
    }
    const runRunner = runWorkspace.runner;
    // Owner rulings R1, R2, where the single Run asks it: a run whose model would have no Auto is not started, and is
    // skipped with the refusal's own sentence, before any session exists and before a route claims an account for it.
    const noAuto = itemPlan.kind === 'CREATE' || (itemPlan.kind === 'RESUME' && t.model != null)
      ? await this.taskModelAutoRefusal(ownerId, {
        id: t.id, assigneeId: t.assignee!.id, machine: runWorkspace.machine, engine: t.engine, provider: t.provider, model: t.model,
      }, 'start', { taskId: t.id }, runRunner)
      : null;
    if (noAuto) return { held: String(noAuto.message) };
    // Routed per item, exactly as the single Run does it: a fresh run only, and dispatched with
    // the route whenever it decided a tier. As at the single Run, an account whose trial is due is claimed for the
    // item's Session, and an item nothing can run is not started (docs/routing-account-health-design.md §6.5, §7.5):
    // it is skipped with the hold's sentence, where a single press is refused with it.
    const planned = itemPlan.kind === 'CREATE'
      ? await this.routeFreshRun(routeReads, t, runWorkspace, prompt, { ownerId, sessionId: itemPlan.sessionId })
      : null;
    if (planned?.hold) return { held: planned.hold.reason };
    const route = routeOfPlan(planned);
    // As the single Run decides it: a fresh run naming no model is not left to a default without Auto.
    const autoModel = itemPlan.kind === 'CREATE'
      ? await this.autoModelFor(ownerId, t.id, workspace.id, taskRunDispatch(t, route), runRunner, runWorkspace.machine)
      : null;
    return {
      taskId: t.id,
      title: `Task: ${t.title}`,
      prompt,
      workspaceId: workspace.id,
      runnerId: runWorkspace.runnerId,
      ...(runWorkspace.machineId && { workspaceMachineId: runWorkspace.machineId }),
      ...(runWorkspace.skippedMachines?.length ? { skippedMachines: runWorkspace.skippedMachines } : {}),
      ...taskRunDispatch(t, route),
      ...(autoModel ? { autoModel } : {}),
      route: withAutoModelReason(route, autoModel),
      runAt: t.runAt ? t.runAt.toISOString() : null,
      startWhenConditionId: t.startWhenConditionId ?? null,
      clearFailed: t.status === TaskStatus.FAILED,
      projectId: t.projectId ?? null,
      ...itemPlan,
    };
  }

  /** `batchExecute` with the right to answer this press in hand. See `executeLeased`. */
  private async batchExecuteLeased(
    ownerId: string,
    taskIds: string[],
    maxConcurrent: number | undefined,
    pressToken: string,
    lease: Extract<TaskRunLease, { held: true }>,
  ): Promise<TaskBatchRunResult> {
    const tasks = await this.prisma.task.findMany({
      where: { id: { in: taskIds }, ownerId },
      select: batchRunTaskSelect(ownerId),
    });

    const batchFacts = await this.dependencyFactsFor(ownerId, tasks.map((t) => t.id));
    const states = new Map([...batchFacts]
      .map(([taskId, facts]) => [taskId, computeDependencyState(facts)]));
    // Tasks that are already mid-flight: skip them so the batch doesn't double-queue a
    // task that's already running (`planWorkspaceRun` also guards this, but surfacing it here
    // lets us report it as skipped rather than silently dispatched).
    //
    // `sessionCarriesTaskSql`, not TASK_OCCUPYING: this must be the same "already running"
    // predicate the single-task 开始执行 uses, or the two Run buttons mean different
    // things. A session parked at AWAITING_INPUT with nothing to wake it, or INTERRUPTED, is idle —
    // the row's Run button, the Ready filter (manualRunnableTaskSql) and the detail panel all
    // treat such a task as runnable and nudge it with a new turn, so the batch must too. Widening
    // to TASK_OCCUPYING (which exists to answer reclaimStalledTask's different question — "is
    // anything still holding this task?") made bulk Run silently skip exactly the tasks the list
    // was offering as ready. One parked while a background job, a watch or a scheduled wake-up
    // will wake it is still running the task, is offered as running everywhere, and is skipped.
    //
    // It carries the SESSION, not just the fact, because "already running" is not the answer when
    // the run that is already running is THIS PRESS'S OWN. A bulk Run whose response was lost
    // re-arrives while its sessions are still live, and a set could only say "occupied" — so the
    // replay reported `dispatched: 0, skipped: N` about work it had itself started, which is a
    // different answer to the same request. The id is what tells the two apart.
    //
    // The predicate carries the claim index's `deleted_at IS NULL` and `starts_task_work`, which is
    // also what the comment above requires: the single-task button reads exactly this predicate,
    // and a batch that read a wider one would call a task occupied by a conversation somebody opened
    // against it.
    const occupied = new Map(
      (tasks.length === 0
        ? []
        : await this.prisma.$queryRaw<Array<{ taskId: string; id: string }>>(Prisma.sql`
          SELECT s."task_id" AS "taskId", s."id"
            FROM "session" s
           WHERE s."task_id" IN (${Prisma.join(tasks.map((t) => Prisma.sql`${t.id}::uuid`))})
             AND ${Prisma.raw(sessionCarriesTaskSql('s'))}`)
      ).map((row) => [row.taskId, row.id] as const),
    );
    /** What this press names the run it wants for one task — see `TASK_RUN_TRIGGER.batch`. */
    const desiredFor = (taskId: string) => taskRunDesiredSessionId(
      taskRunRequestKey({ taskId, requestToken: TASK_RUN_TRIGGER.batch(pressToken, taskId) }),
    );
    const runnable: typeof tasks = [];
    const skipped: { id: string; title: string; reason: string }[] = [];
    for (const t of tasks) {
      const state = states.get(t.id) ?? 'NONE';
      const workRefusal = taskWorkRefusal({
        supersededByTaskId: t.supersededByTaskId,
        terminalReason: t.terminalReason,
        subjectSupersededByTaskId: t.verifies?.supersededByTaskId ?? null,
        subjectTerminalReason: t.verifies?.terminalReason ?? null,
      }, uuidToBase62);
      const retirement = taskRetirement(t);
      // §13.6 SU6, first and by itself. A retired task must not reach the Project trigger set, the
      // dispatch pool, `clearFailedForRetry` or `consumeRunAt` — every one of those is a side
      // effect, and its dispatch is going to be refused by the database anyway. Classified rather
      // than dropped, so a person who selected fifty tasks is told which of them were already
      // re-done and by what.
      if (workRefusal) {
        skipped.push({
          id: t.id,
          title: t.title,
          reason: retirement
            ? (t.supersededByTaskId
              ? `Superseded by ${uuidToBase62(t.supersededByTaskId)}`
              : retirement === 'SUPERSEDED'
                ? 'Superseded (its successor has been deleted)'
                : 'Abandoned')
            : 'Obsolete: it checks work that was replaced',
        });
      } else if (taskStartOwnedByCompletion({
        completionPolicy: t.completionPolicy,
        completionCriterion: t.completionCriterion,
        verifiesTaskId: t.verifiesTaskId,
        hasDirectChildren: t.children.length > 0,
      })) {
        // §13.1 AG6, second and in the same position `execute` puts it: after the two answers about
        // whether the row is still the work, before every clause that can lift. Classified rather
        // than dropped, so somebody who selected fifty tasks is told which of them are roll-up
        // nodes rather than watching them silently not start.
        skipped.push({
          id: t.id,
          title: t.title,
          reason: t.completionCriterion === 'VERIFICATION' && t.verifiesTaskId == null
            ? 'Awaiting independent verification — the subject has no work of its own to run'
            : `Completed by aggregating its subtasks (${t.completionPolicy}) — run those instead`,
        });
      } else if (t.project?.status === ProjectStatus.CANCELLED) {
        // Third, where `execute` refuses it: a cancelled project's tasks do not start
        // (projectNotCancelledSql), and somebody who selected fifty is told which were in one.
        skipped.push({ id: t.id, title: t.title, reason: 'Project cancelled' });
      } else if (!t.assignee) skipped.push({ id: t.id, title: t.title, reason: 'No assignee' });
      else if (!taskBindingRunner(t.assignee))
        skipped.push({ id: t.id, title: t.title, reason: 'Assignee not bound to a runner' });
      else if (!canRun(state)) {
        // §13.3 DEP, and the same sentence `execute` gives: a batch that reports "prerequisites not
        // complete" for a check that concluded FAIL hides the one row somebody has to act on.
        const gate = (batchFacts.get(t.id) ?? [])
          .find((fact) => fact.verificationGate != null)?.verificationGate;
        skipped.push({
          id: t.id,
          title: t.title,
          reason: gate
            ? `Prerequisite not verified: ${verificationGateMessage(gate)}`
            : state === 'BLOCKED_FAILED'
              ? 'Prerequisite cancelled'
              : 'Prerequisites not complete',
        });
      }
      // Somebody ELSE's live run — a different press, a sweep, the single-task button — is what
      // "already running" means. This press's own live run is not: it is this request's authorised
      // answer, so the item goes through the dispatch path, which recognises the name and returns
      // that Session. A replay of one press therefore reports what the press reported.
      else if (occupied.has(t.id) && occupied.get(t.id) !== desiredFor(t.id))
        skipped.push({
          id: t.id,
          title: t.title,
          reason: `Already running or queued (session ${uuidToBase62(occupied.get(t.id)!)})`,
        });
      else runnable.push(t);
    }
    // taskIds with no matching owned task (deleted / not owned) are silently ignored.

    // One id ties this batch's sessions together; the queue counts live siblings by it. Derived
    // from the press, so a repeat of one press names the batch its own Sessions are already in
    // rather than answering with a second, empty one whose cap governs nothing.
    const batch = maxConcurrent != null
      ? { id: taskRunBatchId(ownerId, pressToken), maxConcurrent }
      : undefined;

    // THE PRESS'S PLAN, written down before any of it happens: which batch, which tasks are in it
    // and where each one goes, and which were classified out and why. A takeover performs this — it
    // does not re-classify, because a bulk Run's answer is a TALLY and every input to that tally is
    // mutable. Re-classifying is how a repeat reports `dispatched: 0, skipped: N` about work the
    // press itself started.
    const planned: TaskRunBatchPlan = {
      v: 3,
      kind: 'BATCH',
      batchId: batch?.id ?? null,
      maxConcurrent: maxConcurrent ?? null,
      skipped,
      runnerIds: [],
      items: [],
    };
    // One set of reads for the whole press: its tasks share a few Agents, runners and one account.
    const routeReads = taskRouteReads(this.prisma, ownerId, this.now());
    for (const t of runnable) {
      const item = await this.planBatchItem(ownerId, routeReads, t, pressToken);
      if ('held' in item) planned.skipped.push({ id: t.id, title: t.title, reason: item.held });
      else planned.items.push(item);
    }
    planned.runnerIds = [...new Set(planned.items.map(item => item.runnerId))];
    const bound = await this.bindRunRequest(lease.claim, planned);
    if (!bound) throw taskRunInProgress(TASK_RUN_ACTION.batchExecute, pressToken);
    const plan = readBatchPlan(bound);
    if (!plan) throw taskRunUnreadableTarget(TASK_RUN_ACTION.batchExecute, pressToken);
    return this.applyBatchPlan(lease, plan);
  }

  /**
   * The bulk Run's half of abandonStaleCreatePlan: re-plan the items of a bound press whose CREATE
   * never produced its Session and no longer describes the task, and keep every other item as bound.
   * Returns the plan in force — the bound one when nothing was stale.
   *
   * A refused item (Claude Code signed out on the runner, an engine the provider cannot run) leaves
   * the press unsettled with its plan BOUND, and a repeat of the press used to replay that item's
   * refused create whatever the task had been re-pinned to since. The rule is the single run's,
   * item by item: an item is planned again only when BOTH
   *
   *  1. a dispatch-relevant pin of its task changed since the press was bound (staleCreatePlan), and
   *  2. the Session it names provably does not exist. Sound under this press's lease for the same
   *     reason as the single run's: the item's Session insert proves the press's fence with
   *     `SELECT … FOR UPDATE` on this request row (SessionsService.assertFenceHeld), so an older
   *     holder's create either committed before this lease was taken, and is read below, or will
   *     find its holder replaced and write nothing. An item whose run exists, or whose create is in
   *     flight, is taken over, never replaced.
   *
   * The stale item is planned from what a fresh press reads (planBatchItem) under the same request
   * name, so a fresh CREATE names the same Session. The press's classification is not re-run: which
   * tasks it covers is the press's decision. Only an item that can no longer be placed at all — its
   * task lost its assignee or that Agent its runner — is moved to the skipped, with the reason a
   * fresh press gives. The new plan replaces the old one by a compare-and-set fenced on this lease,
   * BOUND -> BOUND; a holder that lost its lease matches nothing and is told the press is in progress.
   *
   * The sweep's holds (boundPlansInForce) have nothing to judge here: no sweep delivers a press.
   */
  private async replanStaleBatchItems(
    lease: Extract<TaskRunLease, { held: true }>,
    plan: TaskRunBatchPlan,
  ): Promise<TaskRunBatchPlan> {
    const { ownerId, requestToken: pressToken } = lease.claim;
    const creates = plan.items.filter((item) => item.kind === 'CREATE');
    if (creates.length === 0) return plan;
    const tasks = new Map((await this.prisma.task.findMany({
      where: { id: { in: creates.map((item) => item.taskId) }, ownerId },
      select: batchRunTaskSelect(ownerId, true),
    })).map((t) => [t.id, t] as const));
    const stale = new Map<string, string>();
    const routeReads = taskRouteReads(this.prisma, ownerId, this.now());
    for (const item of creates) {
      const task = tasks.get(item.taskId);
      if (!task) continue;
      if (await this.readOwnRun(ownerId, { id: item.taskId, title: item.title }, item.sessionId)) continue;
      const start = await this.previewTaskMachine(routeReads, { ...task, assigneeId: task.assignee?.id }, item.prompt);
      const why = staleCreatePlan({ ...item, plan: item, fromVersion: plan.fromVersion }, task, start);
      if (why) stale.set(item.taskId, why);
    }
    if (stale.size === 0) return plan;

    const items: TaskRunBatchItemPlan[] = [];
    const skipped = [...plan.skipped];
    for (const item of plan.items) {
      const t = stale.has(item.taskId) ? tasks.get(item.taskId)! : null;
      if (!t) {
        // Kept as bound. The rewritten plan is v3, so an item read back from an older receipt names
        // the engine its apply would have read beside the task's pins (withReceiptEngine), now.
        items.push(plan.fromVersion ? await this.withReceiptEngine(item, plan.fromVersion) : item);
        continue;
      }
      if (!t.assignee) skipped.push({ id: t.id, title: t.title, reason: 'No assignee' });
      else if (!taskBindingRunner(t.assignee)) skipped.push({ id: t.id, title: t.title, reason: 'Assignee not bound to a runner' });
      else {
        const replannedItem = await this.planBatchItem(ownerId, routeReads, t, pressToken);
        if ('held' in replannedItem) skipped.push({ id: t.id, title: t.title, reason: replannedItem.held });
        else items.push(replannedItem);
      }
    }
    const { fromVersion: _fromVersion, ...bound } = plan;
    const replanned: TaskRunBatchPlan = {
      ...bound,
      v: 3,
      items,
      skipped,
      runnerIds: [...new Set(items.map((item) => item.runnerId))],
    };
    const rebound = await this.prisma.$executeRaw`
      UPDATE "task_run_request"
         SET "target" = ${JSON.stringify(replanned)}::jsonb,
             "bound_at" = statement_timestamp(),
             "updated_at" = statement_timestamp()
       WHERE "owner_id" = ${lease.claim.ownerId}::uuid
         AND "action_kind" = ${lease.claim.actionKind}
         AND "request_token" = ${lease.claim.requestToken}
         AND "status" = 'BOUND'
         AND "lease_holder" = ${lease.claim.leaseHolder}
         AND "attempt" = ${lease.claim.attempt}`;
    // Lost the lease in between: the press is somebody else's to carry out, as bound.
    if (rebound === 0) throw taskRunInProgress(TASK_RUN_ACTION.batchExecute, pressToken);
    for (const [taskId, why] of stale) {
      this.logger.log(
        `task ${uuidToBase62(taskId)}: bulk run request ${pressToken} had a bound plan that never ` +
          `created its session and no longer matches the task (${why}); planning it again`,
      );
    }
    return replanned;
  }

  /**
   * CARRY OUT a frozen bulk Run: every item, then the press's durable signals, then the answer.
   *
   * Reached identically by the holder that planned it and by a takeover that read the plan off the
   * receipt, which is what makes a repeat of one press answer with the same tally, the same batch
   * and the same Sessions.
   */
  private async applyBatchPlan(
    lease: Extract<TaskRunLease, { held: true }>,
    plan: TaskRunBatchPlan,
  ): Promise<TaskBatchRunResult> {
    const { ownerId, requestToken: pressToken } = lease.claim;
    /** Items that ended in neither their artifact nor a monotone tombstone. */
    const unsettled: string[] = [];
    const dispatch = async (item: TaskRunBatchItemPlan) => {
      // FENCED PER ITEM, and renewed as it goes. A press over many tasks can outlive a fixed lease,
      // and a holder whose lease was taken over must stop rather than go on applying effects
      // alongside its successor — which is the one way two evaluators can both write.
      if (!(await this.renewRunRequest(lease.claim))) {
        throw taskRunInProgress(TASK_RUN_ACTION.batchExecute, pressToken);
      }
      const task = boundRunTask(await this.withReceiptEngine(item, plan.fromVersion));
      // Under this item's own request name, which is what its run is named by too.
      await this.recordRouteDecision(
        ownerId, item.taskId, TASK_RUN_TRIGGER.batch(pressToken, item.taskId), item, item.route,
      );
      try {
        const sessionId = await this.runTaskWorkTranslatingFences(() => this.applyWorkspaceRun(
          ownerId,
          task,
          { id: item.workspaceId, runnerId: item.runnerId, machineId: item.workspaceMachineId, skippedMachines: item.skippedMachines },
          item.prompt,
          item.title,
          plan.batchId != null && plan.maxConcurrent != null
            ? { id: plan.batchId, maxConcurrent: plan.maxConcurrent }
            : undefined,
          { dispatchOrigin: SessionDispatchOrigin.USER, runSource: SessionRunSource.MANUAL },
          item,
          lease.claim,
        ));
        // Post-commit, exactly as the single Run treats them: the Session is the authoritative
        // success, and neither of these may turn a live run into a reported failure. Both are
        // compare-and-sets that the reconcile sweep re-derives, so a failure here is degraded
        // bookkeeping about a run that is already going — not a run that did not start.
        if (item.clearFailed) {
          await this.clearFailedForRetry(ownerId, item.taskId).catch((e) =>
            this.logger.warn(`batchExecute: clearFailedForRetry for ${item.taskId} failed: ${e}`));
        }
        // A bulk Run keeps the appointment the same way the single one does. Without this a task
        // started here would keep its schedule and be started again by the clock afterwards —
        // "one-shot" has to mean one run, not one run per way of starting it.
        await this.consumeRunAt(
          ownerId, item.taskId, item.runAt ? new Date(item.runAt) : null,
        ).catch((e) =>
          this.logger.warn(`batchExecute: consumeRunAt for ${item.taskId} failed: ${e}`));
        // And a startWhen, as the single Run ends one.
        await this.consumeStartWhen(ownerId, item.taskId, item.startWhenConditionId).catch((e) =>
          this.logger.warn(`batchExecute: consumeStartWhen for ${item.taskId} failed: ${e}`));
        return { id: item.taskId, ok: true as const, sessionId };
      } catch (e) {
        // Losing the fence is not an item outcome at all — it says this DELIVERY is no longer the
        // one, so it stops the press rather than being written into its tally.
        if (e instanceof TaskRunFenceLost) throw e;
        // The same reading the single door does, per item: an exception is not an answer. The
        // Session or the turn may already be committed — a post-commit publish can throw, and a
        // holder whose lease was taken over can be inside the write while this delivery gives up —
        // so the item's result comes off its own durable artifact.
        const settled = await this.resolveAppliedArtifact(ownerId, task, item);
        if (settled.kind === 'DONE') {
          return { id: item.taskId, ok: true as const, sessionId: settled.sessionId };
        }
        if (settled.kind === 'GONE') {
          this.logger.warn(`batchExecute: task ${item.taskId} is gone: ${settled.why}`);
          return { id: item.taskId, ok: false as const, error: settled.why };
        }
        // No artifact, and the ERROR does not get to decide what that means. NOTHING may put an
        // item into a frozen tally except a fact about a row: the Session it created, the turn it
        // delivered, or the monotone absence of the task it names. An exception is a description of
        // one attempt, and a description is exactly what cannot be trusted here — the Session may
        // be committing right now under a holder that is still writing, and a caller handed
        // `{ ok: false }` has no reason to ask again while the next delivery would tell it that
        // same item is running.
        //
        // That includes refusals that LOOK permanent. If one of them has to be final, it has to
        // become a durable artifact this door can recover — which is what `GONE` is — rather than
        // a string this code recognised once.
        this.logger.warn(`batchExecute: task ${item.taskId} did not settle: ${e}`);
        unsettled.push(item.taskId);
        return { id: item.taskId, ok: false as const, error: 'did not settle' };
      }
    };
    // A fixed worker pool avoids an unbounded Promise.all fan-out while preserving the runnable
    // order in `results`, even when individual session initializations finish out of order.
    const results = new Array<Awaited<ReturnType<typeof dispatch>>>(plan.items.length);
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = nextIndex++;
        if (index >= plan.items.length) return;
        results[index] = await dispatch(plan.items[index]);
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(BATCH_EXECUTE_DISPATCH_CONCURRENCY, plan.items.length) },
        () => worker(),
      ),
    );

    // One explicit request per affected Project, not one per task, and only for the tasks that
    // actually started. Written AFTER the pool, for the same reason the single-task Run writes it
    // after its own dispatch: a task whose supersession commits between the classification above
    // and its dispatch is refused by the database, and an event recorded beforehand would leave a
    // durable USER request — and a Coordinator wake to answer it — for a run that never existed.
    // One transaction and one request id still name the whole click.
    // ...and it may not fail the call either. Several worker Sessions are live by now; a 500 here
    // would tell the caller nothing started, and a retry would start them all again.
    //
    const answer = {
      dispatched: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok),
      skipped: plan.skipped,
      runnerIds: plan.runnerIds,
      batchId: plan.batchId,
      maxConcurrent: plan.maxConcurrent,
      // The per-item half of the receipt: which task got which Session. The tally above says how
      // many, and a repeat has to be able to answer WHICH — that is what a client refreshing the
      // rows it just started needs, and what makes "the same bytes" checkable.
      results,
    };
    // A TALLY IS ONLY EVER FROZEN WHOLE. Every item in it is backed by its own row — the Session it
    // created, the turn it delivered, or the monotone fact that its target is gone — and an item
    // that ended in a contended lock or a lease taken over is none of those. Reporting that as a
    // failed item would make this press's answer contradict what the database is about to say, and
    // the caller would have no reason to ask again.
    //
    // So the request answers RETRYABLE and freezes nothing. Its plan is already bound, so the next
    // delivery re-applies exactly it: every item that landed resolves to its artifact, and the
    // answer that eventually freezes is one every part of which is true.
    if (unsettled.length > 0) {
      await this.releaseRunRequest(lease.claim).catch(() => undefined);
      throw taskRunUnsettled({
        actionKind: TASK_RUN_ACTION.batchExecute,
        requestToken: pressToken,
        pendingTaskIds: unsettled.map((id) => uuidToBase62(id)),
        attempt: lease.claim.attempt,
      });
    }
    return this.completeRunReceipt(lease.claim, answer);
  }

  /**
   * Stop a batch of tasks: cancel each selected task's in-flight session — running ones
   * have their claude process torn down, queued (PENDING) ones are dropped so they never
   * start. The mirror of {@link batchExecute}. Cancelled sessions settle to CANCELLED; a
   * task whose running session is torn down is reclaimed to OPEN by the runner's
   * /complete (retryable). Tasks with no stoppable session are silently no-ops.
   */
  async batchStop(ownerId: string, taskIds: string[]) {
    const sessions = await this.prisma.session.findMany({
      where: { ownerId, taskId: { in: taskIds }, ...heldFilter() },
      select: { id: true, taskId: true },
    });
    const results = await Promise.all(
      sessions.map(async (s) => {
        try {
          return { ok: await this.sessions.cancel(ownerId, s.id) };
        } catch (e) {
          this.logger.warn(`batchStop: session ${s.id} failed: ${e}`);
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
    return {
      stopped: results.filter((r) => r.ok).length,
      failed: results.filter((r) => 'error' in r),
      tasks: new Set(sessions.map((s) => s.taskId)).size,
    };
  }

  /**
   * Hard-delete many tasks with the same semantics as {@link remove}. The owner filter
   * is part of the DELETE statement, so unknown and cross-tenant ids are indistinguishable
   * and silently ignored. Task comments and dependency edges cascade-delete; finished task
   * sessions are retained and detached by the Session.taskId SET NULL foreign key, and runs
   * still in flight are ended — see {@link deleteAndStopRuns}.
   */
  async batchDelete(ownerId: string, taskIds: string[]) {
    const uniqueIds = [...new Set(taskIds)];
    if (uniqueIds.length === 0) return { deleted: 0 };
    const { deleted, survivingLinks, deletedTaskIds } = await this.deleteAndStopRuns(ownerId, uniqueIds);
    await settleTaskSegmentsAfterDelete(this.prisma, { ownerId, taskIds: deletedTaskIds })
      .catch((error) => this.logger.warn(`landing settlement after task delete failed: ${(error as Error)?.message ?? error}`));
    if (deleted > 0) {
      // A representative deleted id is neither fetchable nor complete (verification tasks and
      // dependency edges can cascade). Future incremental clients need an explicit reconciliation
      // signal rather than the first input id masquerading as the affected set.
      this.publishTaskResync(ownerId);
      // Same as remove, in bulk: a parent whose last outstanding subtask was in this selection is
      // completed by what is left of it, and nothing else recomputes it.
      if (survivingLinks.length) {
        await this.recomputeAggregates(ownerId, survivingLinks).catch((e) =>
          this.logger.warn(`aggregation after batch delete failed: ${e?.message ?? e}`),
        );
      }
    }
    return { deleted };
  }

  /** Set (or clear, when assigneeId is null) the responsible workspace on many tasks at once. */
  async batchAssign(ownerId: string, taskIds: string[], assigneeId?: string | null) {
    await this.assertOwnedWorkspace(ownerId, assigneeId);
    const ids = orderedIds(taskIds);
    if (ids.length === 0) return { updated: 0 };
    // A multi-row `task` write, so rank 10 of the canonical order applies (lock-order.ts, I1):
    // one `updateMany` takes its row locks in whatever order the plan produced them, and two
    // selections that overlap could take them in opposite orders. The owner mutex is what puts
    // this in one line with every other multi-row Task write instead of relying on the planner.
    // Retried whole. One conditional multi-row UPDATE under the owner mutex, and `ids` is sorted
    // and computed above, so every attempt names the same rows and writes the same value.
    const res = await withTransactionRetry(this.prisma, async (tx) => {
      await this.lockDependencyGraph(tx, ownerId);
      return tx.task.updateMany({
        where: { id: { in: ids }, ownerId },
        data: { assigneeId: assigneeId ?? null },
      });
    }, this.transientWriteRetry('tasks.batchAssign'));
    if (res.count > 0) {
      // updateMany deliberately ignores unknown/cross-tenant ids. Only when every requested id
      // matched is the input itself a complete changed-row set; otherwise reconcile without
      // disclosing which supplied ids belonged to this owner.
      if (res.count === ids.length) this.publishKnownTaskRows(ownerId, ids);
      else this.publishTaskResync(ownerId);
    }
    return { updated: res.count };
  }

  /**
   * Re-pin many tasks at once: set `provider` and/or `model` on every task a selector matches,
   * writing only the rows the pin actually changes.
   *
   * Why this door exists. `batchAssign` selects by id list, which is the wrong shape for the case
   * that provoked this one: re-pinning one project's 109,875 tasks from `deepseek-v4-pro` to
   * `deepseek-flash` arrived as one `PATCH /tasks/:id` per task — 81,219 of them inside a single
   * `pg_stat_statements` window (start 2026-09-17 17:07:39Z), 91.4 shared buffers and 7.4 kB of WAL
   * each, on a statement whose whole job is to change one text column. A client cannot spell "this
   * project" as an id list without reading the project first and posting megabytes of ids, so the
   * selection has to be one the database applies.
   *
   * What this removes, in order of size:
   *
   * * the round trips themselves. Measured on a throwaway fixture carrying this table's real 29
   *   indexes: 100,000 single-row updates against one project-scoped `UPDATE` is 218.6 s vs 31.0 s,
   *   the same rows written either way. Walking all 109,875 rows is 109,875 HTTP requests, 109,875
   *   transactions and 109,875 owner-mutex acquisitions; through this door it is 220 statements.
   * * rows that do not need writing. `IS DISTINCT FROM` means a row already carrying the target is
   *   not written at all, so the write volume is the true difference rather than whatever the
   *   caller's walk happens to cover. On the fixture, a selection half of which already carried the
   *   pin writes 37,425 rows instead of 100,000 — WAL 409 MB → 239 MB, WAL records 2.52 M → 0.91 M,
   *   dead tuples 100,000 → 37,425 — and those rows cost a heap tuple, 29 index entries and 7.4 kB
   *   of WAL each for no change.
   *
   * The second is a GUARANTEE, not a measured saving on this workload: the client that provoked the
   * door rewrites already-converted rows only in a trickle (the project's `deepseek-flash` count
   * tracks its call count to within ~1.3%, and an 8-row before/after 19 s apart is the direct
   * observation of it happening at all). Treat the fixture's ratio as what the mechanism does, not
   * as what this client is wasting today.
   *
   * `updated_at` is the one meaning that changes for a row this write does not need, and it has
   * exactly one reader: `readProjectListRollups` takes `max(task.updated_at)` per project as the
   * project's `lastActivityAt` (projects/project-list-rollup.ts). Skipping unchanged rows makes that
   * value more accurate, not less — it stops reporting activity for a write that changed nothing.
   * Nothing else in the product reads a task's `updated_at`; the column enters an index
   * (`task_project_rollup_covering_idx`) and no decision.
   *
   * Chunked, not one statement — TASK_BATCH_PIN_CHUNK. The rows this writes are still non-HOT (the
   * `updated_at` bump lands in that same covering index), so the chunking does not make the write
   * cheaper per row: what it bounds is lock footprint, and it takes the owner mutex once per chunk
   * rather than holding a project's rows — or the owner's writes — for the length of the whole
   * operation.
   */
  async pinMany(ownerId: string, dto: BatchPinTasksDto, actingSessionId?: string) {
    if (dto.engine === undefined && dto.provider === undefined && dto.model === undefined) {
      throw new BadRequestException({
        code: 'PIN_BATCH_NOTHING_TO_WRITE',
        message: 'name engine, provider and/or model; a batch pin that changes none of them writes nothing',
      });
    }
    const selectors: Prisma.Sql[] = [Prisma.sql`"owner_id" = ${ownerId}::uuid`];
    if (dto.taskIds?.length) selectors.push(Prisma.sql`"id" = ANY(${dto.taskIds}::uuid[])`);
    if (dto.projectId) selectors.push(Prisma.sql`"project_id" = ${dto.projectId}::uuid`);
    if (dto.listId) selectors.push(Prisma.sql`"list_id" = ${dto.listId}::uuid`);
    if (dto.labels?.length) selectors.push(Prisma.sql`"labels" @> ${dto.labels}::text[]`);
    if (selectors.length === 1) {
      // Refused rather than read as "everything this owner has". A selector is the whole of the
      // caller's intent here, and an omission is the one spelling of it that is unrecoverable.
      throw new BadRequestException({
        code: 'PIN_BATCH_NO_SELECTOR',
        message:
          'name at least one of taskIds, projectId, listId or labels — a batch pin with no ' +
          'selector would mean every task this owner has',
      });
    }
    // What the pins become, resolved once for the whole batch (docs/provider-engine-contract.md §3.5):
    // a provider — with its engine, or the one it runs on by default — does not depend on what each task
    // holds, so it is checked here, before anything is written. An engine written alone keeps each
    // task's provider pin, so every provider pin the selection holds is checked against it first.
    const pins = await this.resolvePins(ownerId, dto, null);
    const selector = Prisma.join(selectors, ' AND ');
    await this.assertPinSparesVerifiers(ownerId, selector, actingSessionId);
    const keeps = dto.engine !== undefined && dto.provider === undefined && pins.engine
      ? await this.pinnedProvidersRunOn(ownerId, selector, pins.engine)
      : null;
    await this.assertBatchPinHasAuto(ownerId, selector, pins, dto.engine !== undefined || pins.engine !== undefined);
    const assignments: Prisma.Sql[] = [];
    const differs: Prisma.Sql[] = [];
    if (dto.engine !== undefined || pins.engine !== undefined) {
      assignments.push(Prisma.sql`"engine" = ${pins.engine ?? null}`);
      differs.push(Prisma.sql`"engine" IS DISTINCT FROM ${pins.engine ?? null}`);
    }
    if (pins.provider !== undefined) {
      assignments.push(Prisma.sql`"provider" = ${pins.provider}`);
      differs.push(Prisma.sql`"provider" IS DISTINCT FROM ${pins.provider}`);
    }
    if (pins.model !== undefined) {
      assignments.push(Prisma.sql`"model" = ${pins.model}`);
      differs.push(Prisma.sql`"model" IS DISTINCT FROM ${pins.model}`);
    }
    // OR, not AND: a row whose provider differs still needs writing when its model does not.
    const difference = Prisma.join(differs, ' OR ');
    // An engine written alone only onto rows whose provider pin was checked against it: a row re-pinned
    // to another provider after that scan is left alone rather than written past the check.
    const checked = keeps
      ? Prisma.sql`AND ("provider" IS NULL OR "provider" = ANY(${keeps}::text[]))`
      : Prisma.empty;
    // Keyset pagination, and it is not a detail. `ORDER BY "id" LIMIT n` with no lower bound reads
    // from the first id every time, so chunk k re-reads everything the previous chunks already
    // wrote and skipped — measured on the fixture, walking one project in 500-row chunks that way
    // costs 71 s against this form's 29 s and one whole statement's 31 s (`Index Scan using
    // task_pkey`, `Rows Removed by Filter: 100000` on a chunk that finds nothing, versus an
    // `Index Cond: (id > …)` that starts where the last chunk stopped). It also makes termination
    // structural rather than a consequence of the predicate: `after` strictly increases every
    // chunk, so the loop cannot revisit a row even if something re-pins one behind it.
    const chunk = (after: string | null) => Prisma.sql`
      UPDATE "public"."task"
         SET ${Prisma.join(assignments, ', ')}, "updated_at" = now()
       WHERE "id" IN (
               SELECT "id" FROM "public"."task"
                WHERE ${selector}
                  ${after ? Prisma.sql`AND "id" > ${after}::uuid` : Prisma.empty}
                  AND (${difference})
                  ${checked}
                ORDER BY "id"
                LIMIT ${TASK_BATCH_PIN_CHUNK}
             )
      RETURNING "id"`;
    let changed = 0;
    let after: string | null = null;
    for (;;) {
      // The owner mutex, for `batchAssign`'s reason: one multi-row UPDATE takes its row locks in
      // whatever order the plan produced them, and two overlapping selections could take them in
      // opposite orders. Per chunk rather than around the loop, so a re-pin of a hundred thousand
      // rows never holds the owner's writes behind it for the length of the whole operation.
      const written = await withTransactionRetry(this.prisma, async (tx) => {
        await this.lockDependencyGraph(tx, ownerId);
        return tx.$queryRaw<Array<{ id: string }>>(chunk(after));
      }, this.transientWriteRetry('tasks.pinMany'));
      changed += written.length;
      // A short chunk is the last one: the subquery returns fewer than its own LIMIT only when the
      // scan ran out of rows, which is why the return value is the SUBQUERY's population and not a
      // count of what the write changed. Restating `(difference)` on the UPDATE as well would put a
      // concurrent writer in charge of that answer — a row it had already pinned would drop out of
      // the RETURNING set and end the loop with work left.
      if (written.length < TASK_BATCH_PIN_CHUNK) break;
      // The canonical uuid spelling compares in the same order as the type does, so the greatest
      // id of the chunk is the greatest string.
      for (const row of written) if (after === null || row.id > after) after = row.id;
    }
    // Resync rather than `publishKnownTaskRows`: the changed set is whatever the filter matched,
    // which is not a list this side ever held.
    if (changed > 0) this.publishTaskResync(ownerId);
    return { changed };
  }

  /**
   * A batch pin writes a task's engine, provider and model as an edit does, so a run's selection may hold no verifier but
   * its own task (`verifier-write-authority.ts`). The whole batch is refused, like every refusal on this door, rather than
   * written around them: the caller is told, and can name what it means to pin.
   */
  private async assertPinSparesVerifiers(ownerId: string, selector: Prisma.Sql, actingSessionId?: string): Promise<void> {
    const runsTask = await taskOfRunBehind(this.prisma, ownerId, actingSessionId);
    if (runsTask === null) return;
    const [{ verifiers }] = await this.prisma.$queryRaw<Array<{ verifiers: number }>>(Prisma.sql`
      SELECT count(*)::int AS "verifiers"
        FROM "public"."task"
       WHERE ${selector} AND "verifies_task_id" IS NOT NULL AND "id" <> ${runsTask}::uuid`);
    if (verifiers > 0) throw new ForbiddenException(verifierWriteFromRunRefusalBody());
  }

  /**
   * Owner rulings R1, R2 on the batch pin door: every task the selection holds is left on a model that has
   * Auto (task-run-auto.ts), or the whole batch is refused, like every refusal on this door. Judged once per
   * distinct assignee, project and pins the write leaves — read in one statement, however many tasks the
   * selection is — rather than per row. No read at all when the batch clears the model, or pins an engine
   * whose Auto is not the model's to decide.
   */
  private async assertBatchPinHasAuto(
    ownerId: string,
    selector: Prisma.Sql,
    pins: TaskPinWrite,
    writesEngine: boolean,
  ): Promise<void> {
    if (pins.model === null) return;
    if (writesEngine && pins.engine && pins.engine !== AgentProvider.CLAUDE) return;
    const groups = await this.prisma.$queryRaw<Array<{
      assigneeId: string | null; projectId: string | null; engine: string | null; provider: string | null;
      model: string | null; tasks: number;
    }>>(Prisma.sql`
      SELECT "assignee_id" AS "assigneeId", "project_id" AS "projectId", "engine", "provider", "model",
             count(*)::int AS "tasks"
        FROM "public"."task"
       WHERE ${selector}
       GROUP BY 1, 2, 3, 4, 5`);
    for (const group of groups) {
      const model = pins.model !== undefined ? pins.model : group.model;
      if (model == null) continue;
      const refusal = await this.taskModelAutoRefusal(ownerId, {
        projectId: group.projectId,
        assigneeId: group.assigneeId,
        engine: writesEngine ? (pins.engine ?? null) : group.engine,
        provider: pins.provider !== undefined ? pins.provider : group.provider,
        model,
      }, 'pin');
      if (refusal) {
        throw new BadRequestException({
          ...refusal,
          message: `${String(refusal.message)} ${group.tasks} of the selected tasks would run on it.`,
          tasks: group.tasks,
        });
      }
    }
  }

  /**
   * The provider pins a batch-pin selection holds, each checked against the `engine` it is about to be
   * pinned to (docs/provider-engine-contract.md §3.5): the whole batch is refused when any of them
   * cannot run there, naming each such provider and how many of the selected tasks pin it. Read once
   * over the selection rather than per row — a batch can be a hundred thousand tasks — and returned as
   * the set the write may then apply to. A pin naming nothing any more is no reason to refuse; its
   * run is refused with its own reason.
   */
  private async pinnedProvidersRunOn(ownerId: string, selector: Prisma.Sql, engine: AgentProvider): Promise<string[]> {
    const pinned = await this.prisma.$queryRaw<Array<{ provider: string; tasks: number }>>(Prisma.sql`
      SELECT "provider", count(*)::int AS "tasks"
        FROM "public"."task"
       WHERE ${selector} AND "provider" IS NOT NULL
       GROUP BY "provider"`);
    const refused: Array<{ provider: string; tasks: number; engines: AgentProvider[] }> = [];
    for (const { provider, tasks } of pinned) {
      const credential = await taskPinCredential(this.prisma, ownerId, provider);
      const engines = credential ? resolvedCredentialEngines(credential) : null;
      if (engines && !engines.includes(engine)) refused.push({ provider, tasks, engines });
    }
    if (refused.length > 0) {
      throw new BadRequestException({
        code: 'PROVIDER_ENGINE_INCOMPATIBLE',
        message: refused
          .map((row) =>
            `${engineIncompatibleMessage(row.provider, engine, row.engines)} ` +
            `(${row.tasks} of the selected tasks pin it)`)
          .join('; ') + '; nothing was written',
        engine,
        provider: refused[0].provider,
        engines: refused[0].engines,
        incompatible: refused,
      });
    }
    return pinned.map((row) => row.provider);
  }

  async removeComment(ownerId: string, id: string, commentId: string) {
    await this.loadDetail(ownerId, id);
    const comment = await this.prisma.taskComment.findFirst({
      where: { id: commentId, taskId: id },
      select: { id: true },
    });
    if (!comment) throw new NotFoundException('comment not found');
    await this.prisma.taskComment.delete({ where: { id: commentId } });
    this.publishKnownTaskRows(ownerId, [id]);
    return { ok: true };
  }
}
