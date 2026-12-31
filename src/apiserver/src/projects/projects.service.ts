import { multiMachineReads, primaryAutoMachine } from '../workspaces/workspace-machine';
import { createHash, randomUUID } from 'node:crypto';
import { ANCHOR_ROLE, previousCoordinatorAnchor, sessionAnchor, type AnchorSeed } from '../workspaces/start-anchor';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PushService } from '../push/push.service';
import {
  Prisma,
  ProjectIdentitySource,
  ProjectRole,
  ProjectStatus,
  type Runner,
  TaskStatus,
  type WorkVisibility,
} from '@prisma/client';
import {
  type CoordinatorFuseUsage,
  type CoordinatorWakeups,
  deriveSessionLifecycleState,
  LANDING_POLICY_CHANGE_NOTES,
  type ProjectIntegrationRead,
  type ProjectLandingPolicyDto,
  type ProjectListCoordinatorActivity,
  type ProjectSidebarFuse,
  type ProjectPauseState,
  RunEventType,
  type RunStatus,
  SessionLifecycleState,
  type SessionFilingState,
  type SessionRunState,
  toUuid,
  type MoveCriterionRefusal,
  type MoveCriterionResult,
  type TaskSignInHold,
} from '@orbit/shared';
import { countLiveApprovals } from '../sessions/abandoned-approvals';
import { refuseOwnerFieldsToToken } from '../auth/pat-scope.decorator';
import { assertInCharge } from '../auth/work-decisions';
import type { AuthCredential } from '../common/current-user.decorator';
import { isSessionGenerating } from '../common/session-generating';
import { codedRefusal } from '../common/refusal-recovery';
import { SingleFlight } from '../common/single-flight';
import { modelRoutingEnabled } from '../common/model-routing-switch';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { type CoordinatorPendingWait, pendingWaitLabel } from './coordinator-pending-waits';
import { settlePendingLandingPolicyChanges } from '../owner-requests/landing-policy-change';
import {
  landingPolicySummary,
  readProjectLandingPolicy,
  updateProjectLandingPolicy,
} from './project-landing-policy';
import { settleRegatedLandings } from './landing-owner-reach';

/** A handoff a replacement completes (`ProjectsService.coordinator`'s `handoff`). */
export interface CoordinatorHandoffBinding {
  /** The coordinator_handoff row, which must be HANDING_OVER. */
  id: string;
  /** The coordinator it hands over; the project must still name it. */
  fromSessionId: string;
  /** Appended to the successor's opening; null when the note was skipped. */
  note: string | null;
  /** The pending-waits preview read before the swap, for the moved waits' labels. */
  waits: readonly CoordinatorPendingWait[];
  /** What the owner named for the successor to run on; null keeps the previous coordinator's. */
  successor?: CoordinatorHandoffSuccessor | null;
}
import { MergeReceiptRow, mergeReceiptRow } from '../sessions/merge-receipt';
import { readHandoffSuccessor, successorEffort } from './coordinator-handoff';
import {
  DependencyState,
  dependencyStateFromCounts,
  prerequisiteLandedSql,
} from '../tasks/task-dependencies';
import {
  DEFAULT_TASK_PAGE_SIZE,
  MAX_TASK_PAGE_SIZE,
  decodeTaskPageCursor,
  encodeTaskPageCursor,
  mayBeSweepCandidate,
} from '../tasks/tasks.service';
import {
  // §13.3 DEP's epoch, the same fragments the run gate and the sweeps read: the graph counts them
  // rather than judging a prerequisite a second time in a spelling of its own.
  verificationEpochNeedsHumanSql,
  verificationEpochOpenSql,
} from '../tasks/verification-dependency';
import { type CoordinatorHandoffSuccessor, PROJECT_REOPEN_NOTES, ProjectStatus as SharedProjectStatus, uuidToBase62 } from '@orbit/shared';
import { settlePendingProjectReopens, type SettledProjectReopen } from '../owner-requests/project-reopen';
import {
  CRITERIA_DECISIONS,
  CreateProjectDto,
  type CriteriaDecision,
  type DecideCriteriaChangeDto,
  MAX_PROJECT_ACCEPTANCE_CRITERIA_CHARS,
  MAX_PROJECT_ACCEPTANCE_CRITERIA_ITEMS,
  MAX_PROJECT_ACCEPTANCE_VERIFICATION_METHOD_CHARS,
  MAX_PROJECT_BRIEF_CHARS,
  REMOVED_CRITERION_WIRING_FIELDS,
  removedCriterionWiring,
  type MoveCriterionDto,
  UpdateProjectDto,
  type UpdateProjectAcceptanceCriterionDto,
} from './dto';
import { type PendingAddresseeRead, readPendingAddressees } from './pending-addressees';
import { planCriterionMove, readCriterionMoveFacts, writeCriterionMove } from './criterion-move';
import { readCriterionMoveRecord } from './criterion-move-record';
import { readLiveRulings } from './project-ruling';
import { settleTaskSegmentAfterMove } from './landing-session';
import { endStagingAfterDone } from './settled-project-staging';
import { lockOwnerTaskGraph, orderedIds } from '../common/lock-order';
import {
  CRITERIA_DECISION_ALREADY_SETTLED,
  CRITERIA_DECISION_BASE_SEAL_MOVED,
  criteriaDecisionRecorded,
  criteriaProposalDiff,
  readPendingCriteriaDecisionsForOwner,
  stillUnanswered,
  type OwnerPendingCriteriaDecisionQueue,
} from './criteria-pending-decisions';
import { CRITERIA_CHANGE_FIELDS, queueOwnerCardTranslation, translatedInto, translationInto } from '../sessions/card-translation';
import { workTranslation, translationLanguages, type TranslationLanguages } from '../sessions/turn-translation';
import {
  PROJECT_TEXT_FIELDS,
  projectTextDigest,
  type StoredProjectTextTranslation,
  usableProjectTextTranslation,
} from './project-text-translation';
import { type CriteriaEditDirection, classifyCriteriaEdit } from './criteria-edit-classification';
import { type CriteriaDecisionReply, sendCriteriaDecisionReply } from './criteria-decision-reply';
import {
  CRITERIA_WEAKENING_EFFECT_CLASS,
  type CriteriaWeakeningAction,
  type CriteriaWeakeningSupersession,
  criteriaUnchangedNotice,
  criteriaWeakeningActionDigest,
  criteriaWeakeningRequest,
  criteriaWeakeningSupersessionReason,
} from './criteria-weakening-intent';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { countOwnerDecisionsBySession } from './owner-decision-signal';
import {
  type StandardSetConfirmationStanding,
  criteriaFromDefinitions,
  criterionKeyOf,
  sha256,
  standardSetVersion,
} from './project-acceptance';
import { DEFAULT_FOLD_OPTIONS, foldProjectGraph } from './project-graph-fold';
import { readStateDigest } from './coordinator-digest';
import {
  buildCoordinatorInstructions,
  buildCoordinatorOpening,
  buildChildCoordinatorPrompt,
  coordinatorSessionTitle,
} from './coordinator-opening';
import {
  authorityPrincipal,
  refuseHumanOnlyAction,
  refuseJudgmentProjectSpinoff,
  refuseProjectStatusWrite,
  refuseSessionAuthoredCriteriaDecision,
} from './coordinator-authority';
import { verifyProjectSpinoffApproval } from './project-spinoff-approval';
import { LEGACY_STATUS_SELECT } from '../sessions/session-legacy-words';
import { isParked, TURN_STATE_SELECT } from '../sessions/session-turn-state';
import { withSessionState } from '../sessions/session-state';
import { readSessionProjectMembership } from '../sessions/session-project-membership';
import { chargeSessionMessage, SessionMessageRateLimited } from '../sessions/session-message';
import {
  chargeOpenRequest,
  recordSessionRequest,
  selfRequestRefusal,
  type SessionRequestAsk,
  sessionRequestReceipt,
  TooManyOpenRequests,
} from '../sessions/session-request';
import {
  readTaskWorkCarriers,
  taskRunOverlay,
  type TaskRunOverlay,
} from '../sessions/task-work-carrier';
import { SessionsService, type SessionReceiveBlockedReason } from '../sessions/sessions.service';
import { isReleased } from '../common/session-release';
import { tellEvidenceUndecidable } from '../tasks/undecidable-evidence';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorEvidenceQueueService } from './coordinator-evidence-queue.service';
import { coordinatorFuseUsage, readCoordinatorWakeups } from './coordinator-progress';
import { type OpenFuseEpisode, openFuseEpisodeId, readOpenFuseEpisodes } from './project-fuse';
import { ProjectPanorama, readProjectPanorama } from './project-panorama';
import { readTaskIntegrationViews } from './project-task-integration';
import {
  emptyProjectListRollup,
  readProjectListRollups,
  readClosedProjectsLanding,
  readProjectSidebarRollups,
} from './project-list-rollup';
import {
  emptyProjectListAttention,
  readProjectListAttention,
} from './project-list-attention';
import {
  DEFAULT_BLOCKING_LIMIT,
  MAX_BLOCKING_LIMIT,
  ProjectBlockingLeaderboard,
  readProjectBlockingLeaderboard,
} from './project-panorama-blocking';
import {
  type CriterionSatisfaction,
  readCriterionSatisfaction,
} from './project-criterion-satisfaction';
import { CRITERION_SATISFIED_BY, type CriterionSatisfiedByValue } from './project-criterion-confirmation';
import {
  type CriterionLanding,
  landingBranchesFor,
  PROJECT_FOLDER_SELECT,
  projectFolderNotGit,
} from './project-criterion-landing';
import {
  readCriterionLandingReasonFacts,
  readInFlightLandingJobs,
} from './criterion-landing-reason';
import {
  configureProjectIntegration,
  type IntegrationReadSelectors,
  type IntegrationSettings,
  lastMainBranchView,
  projectIntegrationView,
  readMainBranchMemory,
  readProjectIntegrationRead,
  readProjectIntegrationView,
  type ProjectIntegrationView,
  readProjectCodebase,
  readProjectListBindings,
} from './project-integration-line';
import {
  readProjectBlockers,
  resolveProjectBlocker,
  type BlockerResolver,
} from './project-blocker-resolution';
import { ProjectOpenItemService } from './project-open-item.service';
import { CompletionInputRouter } from './completion-input-router.service';
import {
  readCriterionIndependence,
  type CriterionIndependenceAnswer,
} from './project-criterion-independence';
import {
  NO_DONE_RECORD,
  NO_REOPEN_RECORD,
  criterionLandingWithReasons,
  derivedDoneFromLanes,
  readStandardSetConfirmationState,
  reopenRecordOfPress,
} from './project-done-derived';
import { refreshProjectDone } from './project-done-request';
import { ProjectReadyToRun, readProjectReadyToRun } from './project-ready-to-run';
import { tellCoordinatorProjectPaused, tellCoordinatorProjectStarted } from './project-started';
import {
  type ProjectPauseRow,
  ownerPauseWrite,
  projectPauseSessionRefusal,
  projectPauseState,
  resumeWrite,
} from './project-pause';
import { ALWAYS_AUTOMATIC_READ, RETIRED_AUTOMATIC_FIELDS, refuseAutomaticOff } from './project-always-automatic';
import { readProjectTaskWorkStates, type ProjectTaskWorkStateFields } from './project-task-work-state';
import {
  isLockNotAvailable,
  taskNotRetiredSql,
  verificationFailureIsHistorySql,
} from '../tasks/task-supersession';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import {
  askerInSession, askerOf, personOf, preferencesHolderOf, SESSION_ASKER, WORK_PEOPLE, WORK_PREFERENCES,
} from '../auth/work-people';
import { newWorkVisibility, seenWhere, viewerFrom, viewerKey, type WorkReader, type WorkViewer } from '../auth/work-visibility';
import { toolCallsInSession } from '../common/run-event-tool-calls';
import {
  MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS,
  normaliseTaskCriterionOverrideReason,
} from '../tasks/task-criterion-shape-advice';
import { personBehindAgent, recordForTeam } from '../accounts/team-audit';

/**
 * "This project's coordinator belongs in a workspace that will not have it."
 *
 * Exported because it is a contract value rather than a message: the control loop opens a blocker
 * with this code (§7.5, §11), and clients switch on it to send the owner to the one setting that
 * resolves it.
 */
export const COORDINATOR_UNAVAILABLE_CODE = 'COORDINATOR_UNAVAILABLE';

/**
 * "This project's coordinator is a conversation somebody is still in."
 *
 * Exported for `COORDINATOR_UNAVAILABLE_CODE`'s reason, and spelled exactly as §7.5's rotation
 * spells it in the action audit: one situation, one name, whether it was reached by the loop
 * declining to rotate or by an owner trying to move the landing out from under a live run.
 */
export const COORDINATOR_SESSION_LIVE_CODE = 'COORDINATOR_SESSION_LIVE';

/**
 * "The conversation was resolved, and this message still did not reach it."
 *
 * The other half of the pair `COORDINATOR_UNAVAILABLE_CODE` opens, and deliberately not the same
 * one. That code says the project has nowhere to open a coordinator and only the account owner can
 * fix it (its `requiredAction` is a rebind); this one says a coordinator WAS found — possibly a
 * fresh one, opened for this very message — and the write onto it was refused. Same addressee in
 * neither case: the sentence that refused the write rides along inside this one, because a caller
 * that has to tell "no coordinator anywhere" from "the coordinator would not take it" cannot read
 * both out of one phrase.
 */
export const COORDINATOR_MESSAGE_UNDELIVERED_CODE = 'COORDINATOR_MESSAGE_UNDELIVERED';

/**
 * "The project has nowhere to open the coordinator that runs it" (`assertStartCanOpenCoordinator`).
 * A 409 that writes nothing: the start is refused before it begins.
 */
export const START_COORDINATOR_UNAVAILABLE = 'START_COORDINATOR_UNAVAILABLE';

/**
 * Which press `coordinator` is answering.
 *
 * `open` resolves-or-creates and never leaves a standing conversation behind; `replace` is the
 * owner saying that the completed one is over and this project needs the next. Two words rather
 * than a boolean, because the second is a decision with a conversation attached to it and reads at
 * the call site as one.
 */
export type CoordinatorIntent = 'open' | 'replace';

/**
 * What a project created from inside a session is bound to: the conversation it is coordinated
 * from, and where that conversation runs.
 *
 * Both halves or neither, which is why it is one argument rather than two. A session with no
 * record of where it was opened cannot answer what the next `coordinator` call asks of it, and a
 * workspace with no session is the state this pair exists to stop producing — a project that opens
 * a SECOND conversation about work that has already been discussed in one. `createInSession`
 * resolves both from the same session row, so the two cannot disagree.
 */
export interface ProjectCoordinatorSeed {
  sessionId: string;
  workspaceId: string;
  dispatchOrigin?: string | null;
  /** The person that session works for now, who is the project's requester (auth/work-people.ts). */
  personId?: string;
}

/** Provenance stamped on a spin-off project (`newCoordinator: true`), never read from the DTO. */
export interface ProjectSpinoffProvenance {
  createdByApprovalId: string;
  originSessionId: string;
}

/** Authenticated provenance for an atomic creation-time owner decision. It is transport context,
 * never accepted from CreateProjectDto. */
export interface ProjectCreatePrincipal {
  type: 'OWNER' | 'RUNNER' | 'SYSTEM';
  id: string;
  /** The requester of a project a session records without coordinating it. An OWNER is the requester. */
  personId?: string;
  sessionId?: string;
}

/** Internal retry signal: the coordinator pointer changed between the optimistic pre-read (which
 * tells us which rank-30 Session to lock first) and the rank-40 Project lock that validates it. */
class CoordinatorBindingChanged extends Error {}

export interface ProjectTaskPageQuery {
  /** Absent = the project's top level. Present = that task's direct children, and only those. */
  parentId?: string;
  cursor?: string;
  limit?: string | number;
  status?: string;
}

/**
 * What ONE row of the project's task tree needs, and nothing else.
 *
 * The tree's first screen shows a title, where the work stands, when it is due and who would run
 * it — so `description` is out for the reason it is out of `TASK_LIST_SELECT` (~500 bytes a task,
 * parsed and thrown away by every client that renders a row), and `comments`, `sessions` and
 * `children` are out because each is an unbounded collection that turns one page into a fan-out.
 *
 * The child tally a row needs in order to know whether it has anything to expand is added by
 * `taskPage` rather than listed here, because it is scoped to the request's owner and project.
 * It is a `_count` — one joined aggregate — and NOT `children: true` with a `.length`, which is
 * the difference between an integer per row and every subtask of every row on the page.
 */
export const PROJECT_TASK_TREE_SELECT = {
  id: true,
  title: true,
  status: true,
  parentTaskId: true,
  acceptanceCriteria: true,
  createdAt: true,
  updatedAt: true,
  dueDate: true,
  // Both instants a row carries, and they answer different questions: `dueDate` is when the work
  // is wanted by, `runAt` is when it starts by itself. Omitting this one made a schedule saved
  // through the task API unreadable through the project tree — the client could set it and then
  // could not see it, which reads as the write having been lost.
  runAt: true,
  // §13.1 / §13.2, and the reason they are on the TREE rather than only on the task: this is the
  // page a plan is read through, and "which of these rows completes itself", "which of them is a
  // check" and "of what, concluding what" are the three questions a phase is judged by. Without
  // them a coordinator looking at its own project cannot tell a verification from a subtask.
  completionCriterion: true,
  completionPolicy: true,
  verdict: true,
  verifiesTaskId: true,
  autoRunWhenReady: true,
  assignee: { select: { id: true, name: true } },
} satisfies Prisma.TaskSelect;

/**
 * What a page row says about its place in the project's dependency graph.
 *
 * Derived on every read from the current graph, never stored — the same rule the rest of the
 * system derives `dependencyState` by (`task-dependencies.ts`), so a row here and the same task on
 * the task list cannot disagree about whether it is waiting.
 *
 * None of these four names is id-shaped, which is deliberate: `PUBLIC_ID_FIELDS` classifies by
 * field NAME, so a tally called `blockedById` would be run through the Base62 encoder as though it
 * were an address. Counts are counts.
 */
interface ProjectTaskDependencyFields {
  /** Prerequisites that are neither DONE nor CANCELLED — what this task is still waiting on. */
  unmetCount: number;
  /** Tasks that name this one as a prerequisite: what finishing it would release. */
  blocksCount: number;
  /** Longest prerequisite path to this task inside this project. A source sits at 0. */
  topoLevel: number;
  /**
   * `READY` | `BLOCKED` | `BLOCKED_FAILED`, from the one vocabulary the task list already uses.
   * `NONE` is not a fourth word here: a row with no prerequisites at all is a row nothing is
   * holding back, which is what READY says, and a client rendering a lock icon would have had to
   * treat the two identically anyway.
   */
  dependencyState: Exclude<DependencyState, 'NONE'>;
  /**
   * Prerequisites that are FINISHED and not yet on this project's integration line (§2.5 J9) —
   * the count behind the task row's "Waits for N task(s) to land" (§7.3 V10).
   *
   * A strict subset of what `unmetCount` never said: those are prerequisites somebody still has to
   * do, these are prerequisites that are done and on their way. Only the second starts this task by
   * itself, which is why a row saying "Blocked" about it was sending readers to look for somebody
   * to chase.
   */
  landingWaitCount: number;
}

/** The raw tallies the graph query returns, before the state rule is applied to them. */
interface ProjectTaskDependencyRow extends Omit<ProjectTaskDependencyFields, 'dependencyState'> {
  id: string;
  prerequisiteCount: number;
  terminalCount: number;
  doneCount: number;
  /** How many of them are finished code work that is not on the project's line yet (§2.5 J9). */
  unlandedCount: number;
  /** Of those, the ones §13.3 DEP's epoch holds: no current PASS behind them. */
  unverifiedCount: number;
  /** Of those, the ones NOTHING will release without somebody acting — the `BLOCKED_FAILED` tier. */
  stalledCount: number;
  /** Of those, the ones whose work is FINISHED: the prerequisites this task is waiting to LAND,
   *  as opposed to waiting for somebody to do. */
  landingWaitCount: number;
}

/** A task with no edges at all — also the shape a row falls back to, so no key ever goes missing. */
const UNCONNECTED_TASK: ProjectTaskDependencyFields = {
  unmetCount: 0,
  blocksCount: 0,
  topoLevel: 0,
  dependencyState: 'READY',
  landingWaitCount: 0,
};

/** The shared rule, with this payload's collapse of `NONE` onto `READY` applied once. */
function projectTaskDependencyState(
  counts: Parameters<typeof dependencyStateFromCounts>[0],
): ProjectTaskDependencyFields['dependencyState'] {
  const state = dependencyStateFromCounts(counts);
  return state === 'NONE' ? 'READY' : state;
}

/**
 * What every project response says about its coordination, and the two rows it is read from.
 *
 * `coordinatorAgentId` lives on a `project_member` row rather than on a column of `project`,
 * because the coordinator is one role of a team and the same fact in two places is the one that
 * drifts. Clients are handed the fact, not the row: the team itself is not this phase's API, and a
 * `members` array in every project payload would be one.
 */
/**
 * The most tasks one project-graph response carries. Far above the size at which a node-link
 * picture is still readable — the client refuses to draw long before this — so it is a fence
 * against an unbounded response rather than a display limit.
 */
/**
 * The most tasks one project graph request reads before it gives up on being complete.
 *
 * Not a drawing limit — the fold decides what is drawn. This is the ceiling on how much of a
 * project one request will hold in memory to fold at all, and it sits far above the largest
 * project here (23,442 tasks) so that `truncated` means "this project is bigger than anything we
 * have ever seen" rather than "you have more than thirty tasks".
 */
const PROJECT_GRAPH_MAX_TASKS = 50_000;

const COORDINATION_INCLUDE = {
  members: { where: { role: ProjectRole.COORDINATOR }, select: { agentId: true } },
  runtime: { select: { coordinatorGeneration: true } },
} satisfies Prisma.ProjectInclude;

/**
 * A row on the project index, as opposed to a project document.
 *
 * The detail-only prose and policy fields are intentionally absent. In production, 22 OPEN
 * projects carried more than 60 KiB of acceptance criteria and instructions that every list
 * client parsed and discarded. The task total is absent too: the rollup already visits every
 * scoped task and returns that count, so asking Prisma for a second aggregate only repeats work.
 */
/** The coordinator conversation's columns `coordinatorActivityOf` reads, and nothing else of it. */
const COORDINATOR_ACTIVITY_SELECT = {
  // isSessionGenerating's (common/session-generating.ts) and isParked's.
  ...TURN_STATE_SELECT,
  engineTurnActive: true,
  runningSubagents: true,
  lastTurnAt: true,
  _count: { select: { approvals: { where: { status: 'PENDING' } } } },
} satisfies Prisma.SessionSelect;

const PROJECT_LIST_SELECT = {
  id: true,
  title: true,
  status: true,
  doneBy: true,
  doneById: true,
  doneAt: true,
  acceptedGaps: true,
  goal: true,
  createdAt: true,
  updatedAt: true,
  ...COORDINATION_INCLUDE,
  // At most one row apiece, joined by its own unique key, like the two above.
  coordinatorSession: { select: COORDINATOR_ACTIVITY_SELECT },
} satisfies Prisma.ProjectSelect;

/**
 * A row of `GET /projects/sidebar`, as opposed to a project document.
 *
 * The rail draws activity, attention, title and task progress. This select supplies the project
 * fields; `readProjectSidebarRollups` reads progress from the maintained status tally. `goal`,
 * `updatedAt` and coordination bindings are absent on purpose: nothing on the rail reads them,
 * and a 15-second poll does not carry what a page view carries. `startedAt` is the one column the
 * project sessions page reads off this row: null is a project nobody has started, which that page
 * offers to start under its progress strip.
 */
const SIDEBAR_PROJECT_SELECT = {
  id: true,
  title: true,
  status: true,
  createdAt: true,
  startedAt: true,
  // The row's pause line and its Pause / Resume action (design §4.2 2b, §4.3).
  pausedAt: true,
  pausedReason: true,
  // Its workspace too: a landing is no session, so the workspace row reads it off the project.
  coordinatorSession: { select: { ...COORDINATOR_ACTIVITY_SELECT, workspaceId: true } },
} satisfies Prisma.ProjectSelect;

const ACCEPTANCE_DEFINITIONS_INCLUDE = {
  orderBy: { ordinal: 'asc' as const },
  select: {
    id: true,
    ordinal: true,
    text: true,
    verificationMethod: true,
    completionCriterionOverrideReason: true,
    revision: true,
    contentHash: true,
    semanticRevision: true,
    semanticHash: true,
    satisfiedBy: true,
  },
};

/**
 * A criteria edit resolved against the rows on record, before any of it is written.
 *
 * `existing` is the whole definition row because the baseline seal a held proposal names is taken
 * over `revision` and `contentHash` as well as the words; `desired` is what the edit asks for,
 * with `retainedId` recording which of those ids the REQUEST named and which this server invented
 * for a criterion being added.
 */
interface ResolvedAcceptanceEdit {
  existing: Array<{
    id: string;
    ordinal: number;
    text: string;
    verificationMethod: string;
    completionCriterionOverrideReason: string | null;
    revision: number;
    contentHash: string;
    satisfiedBy: CriterionSatisfiedByValue;
  }>;
  desired: Array<{
    id: string;
    retainedId: string | null;
    ordinal: number;
    text: string;
    verificationMethod: string;
    completionCriterionOverrideReason: string | null;
    /** Resolved: what the request sent, or the row's own mode when it sent none. */
    satisfiedBy: CriterionSatisfiedByValue;
  }>;
  direction: CriteriaEditDirection;
}

/**
 * What a caller is told when its criteria edit was HELD rather than applied.
 *
 * Returned beside the project on the very response to the write, and beside criteria that are the
 * UNCHANGED ones: `applied: false` is the machine-readable half of that and `notice` is the half a
 * person reads. No `commitToken` — see `criteria-weakening-intent.ts`.
 *
 * Named `acceptanceCriteriaHold` on the wire and not after the word "proposal": migrations 0217
 * and 0223 built and then removed a whole criteria-change channel, and its removal spec scans the
 * entire tree for that channel's identifiers. A field reusing one of them would read to everyone
 * downstream — and to that scan — as the removed channel coming back.
 */
export interface HeldCriteriaEdit {
  applied: false;
  intentId: string;
  actionDigest: string;
  baselineSeal: string;
  supersededIntentId: string | null;
  notice: string;
}

/**
 * What the decision door answers with.
 *
 * It carries the criteria and the confirmation standing as well as the decision, because an
 * APPROVE has three consequences and a caller that reads only `applied: true` will see one of
 * them: the edit landed, the seal moved, and the owner's confirmation of the previous set is
 * therefore STALE. `resultingSeal` equals `baseSeal` exactly when nothing was applied.
 */
export interface CriteriaDecisionResult {
  intentId: string;
  decision: CriteriaDecision;
  decidedAt: Date;
  decidedById: string;
  /** The version that stood when this was decided, which is also the one the proposal named. */
  baseSeal: string;
  /** The version standing afterwards, read back off the rows rather than recomputed. */
  resultingSeal: string;
  /** True for an APPROVE and only an APPROVE: whether any criterion moved. */
  applied: boolean;
  /** The criteria in force at this moment, in `project_get`'s spelling. */
  acceptanceCriteriaItems: ReturnType<typeof acceptanceCriteriaItemsOf>;
  confirmation: StandardSetConfirmationStanding;
  /**
   * Where the answer was sent: to the session that proposed the change, to its task when that
   * session had ended, or nowhere and why. Null when the owner filed the edit with no session.
   */
  reply: CriteriaDecisionReply | null;
}

/** One digest per task serving a criterion, which only the projection reads: nothing a person or a
 *  coordinator could use, and it would cost every `project_get` context for as long as a press stands.
 *  `reopenedAt` is what says a press is on record. */
const NOT_IN_THE_PROJECT_DOCUMENT = { reopenedFacts: true } as const satisfies Prisma.ProjectOmit;

type ProjectMutationPayload = Prisma.ProjectGetPayload<{
  omit: typeof NOT_IN_THE_PROJECT_DOCUMENT;
  include: typeof COORDINATION_INCLUDE & {
    acceptanceCriterionDefinitions: typeof ACCEPTANCE_DEFINITIONS_INCLUDE;
  };
}>;

type WithCoordination = {
  members: Array<{ agentId: string }>;
  runtime: { coordinatorGeneration: bigint } | null;
};

/**
 * Fold those two rows into the two fields a client reads, and drop the rows.
 *
 * `coordinatorGeneration` is how many times the coordinator SESSION has been replaced, which is
 * the one thing that distinguishes "this project has always been coordinated here" from "its
 * conversation has been reopened four times" — the identity (`coordinatorAgentId`) is unchanged by
 * every one of those.
 */
function withCoordination<T extends WithCoordination>(
  project: T,
): Omit<T, keyof WithCoordination> & typeof ALWAYS_AUTOMATIC_READ & {
  coordinatorAgentId: string | null;
  coordinatorGeneration: bigint;
} {
  const { members, runtime, ...rest } = project;
  return {
    ...rest,
    // Every project is Automatic. Said as a constant, with no column behind it since 2225, for the
    // installed clients that draw their switch from it (`project-always-automatic.ts`).
    ...ALWAYS_AUTOMATIC_READ,
    coordinatorAgentId: members[0]?.agentId ?? null,
    // A project whose runtime row is somehow missing reads as generation 0 rather than as an
    // error: the row is created with the project and backfilled by the migration, so its absence
    // can only mean "nothing has rotated", and a 500 on a read would be the wrong way to say that.
    coordinatorGeneration: runtime?.coordinatorGeneration ?? 0n,
  };
}

/**
 * What the coordinator's conversation is doing, as a list row states it.
 *
 * `working` is the session list's spinner, so the two cannot disagree about one conversation: a
 * dispatched turn, a turn the runtime started for itself, or a sub-agent it started still going —
 * and not while a card on it waits for an answer, which the list draws as waiting instead
 * (OrbitKit's `SessionStatusGlyph`, the web's `StatusIcon`).
 */
function coordinatorActivityOf(
  session: Prisma.SessionGetPayload<{ select: typeof COORDINATOR_ACTIVITY_SELECT }> | null | undefined,
): ProjectListCoordinatorActivity<Date> | null {
  if (!session) return null;
  const working =
    session._count.approvals === 0 &&
    (isSessionGenerating(session) ||
      (isParked(session) && session.runningSubagents.length > 0));
  return { working, lastTurnAt: session.lastTurnAt };
}

/** A sidebar row's `fuse`: never absent, so a client reads one shape whether or not it is paused. */
function sidebarFuse(episode: OpenFuseEpisode | undefined): ProjectSidebarFuse {
  return episode
    ? { paused: true, episodeId: episode.id, observed: episode.observed, limit: episode.limit }
    : { paused: false, episodeId: null, observed: null, limit: null };
}

type WithAcceptanceDefinitions = {
  acceptanceCriterionDefinitions?: Array<{
    id: string;
    ordinal: number;
    text: string;
    verificationMethod: string;
    completionCriterionOverrideReason: string | null;
    revision: number;
    contentHash: string;
    semanticRevision: number;
    semanticHash: string;
    satisfiedBy?: CriterionSatisfiedByValue;
  }>;
};

/**
 * The author-facing array itself, out of the storage rows.
 *
 * Separated from the fold below so that a surface which returns the criteria WITHOUT returning a
 * project — the criteria-decision door — reports them in the same spelling `project_get` uses. A
 * second mapping would be a second answer to "what are this project's criteria" and the one that
 * drifts.
 */
export function acceptanceCriteriaItemsOf(
  definitions: NonNullable<WithAcceptanceDefinitions['acceptanceCriterionDefinitions']>,
) {
  return definitions.map((criterion) => ({
    id: criterion.id,
    ordinal: criterion.ordinal,
    text: criterion.text,
    verificationMethod: criterion.verificationMethod,
    completionCriterionOverrideReason: criterion.completionCriterionOverrideReason ?? null,
    // How it is met (migration 0545): by its tasks, or by a confirmation of its current revision.
    satisfiedBy: criterion.satisfiedBy ?? 'TASKS',
    // The name `criterionKey` carries, beside the revision that says which wording it names.
    // Two fields rather than one content hash: `criterionKeyOf` has why. `contentHash` stays on
    // the projection — it is still what the row stores — and nothing derives the key from it.
    key: criterionKeyOf(criterion.id),
    revision: criterion.revision,
    contentHash: criterion.contentHash,
    // Rolling/mock compatibility: old readers can omit the semantic digest lane. Real rows on
    // migration 0195 always contain it, and then its two fields are returned together as one
    // coherent projection rather than leaking `undefined` keys into legacy API shapes. The
    // evaluation-plan lane that stood beside it went with migration 0234.
    ...(criterion.semanticRevision === undefined ? {} : {
      semanticRevision: criterion.semanticRevision,
      semanticHash: criterion.semanticHash,
    }),
  }));
}

/** Fold the storage relation into the author-facing array. Migration 0229 removed the legacy text
 * column and its parser, so this array is the whole of a project's stated criteria — there is no
 * second representation for it to disagree with, and nothing that judges the items in it. */
function withAcceptanceDefinitions<T extends WithAcceptanceDefinitions>(project: T) {
  const { acceptanceCriterionDefinitions, ...rest } = project;
  return {
    ...rest,
    acceptanceCriteriaItems: acceptanceCriteriaItemsOf(acceptanceCriterionDefinitions ?? []),
  };
}

/**
 * What the work side says about one stated criterion, carried onto the item that states it.
 *
 * Beside the criterion rather than in a list of its own: they are two answers about the same row,
 * and a caller holding one would otherwise have to join the other by id. The derivation's own two
 * fields come across under their own names, which is the point — a second vocabulary for the same
 * answer is a second thing to keep in step, and there is nothing here for the API to add.
 *
 * `satisfied` is NOT a fourth fact standing beside the three clauses and able to disagree with
 * them: it is `unmet` being empty, decided once where the clauses are folded. So the two are
 * copied together off the row that derived them and neither is recomputed here.
 *
 * A criterion the derivation did not answer for — one written or removed between this read's two
 * queries, since both name the same rows under the same predicate — is projected without an
 * answer rather than with an invented one, the same way the semantic-digest lane above omits
 * itself rather than reporting a digest nobody stored.
 */
function criterionAnswer(
  derived: CriterionSatisfaction | undefined,
): Partial<Pick<CriterionSatisfaction, 'satisfied' | 'unmet' | 'confirmation'>> {
  return derived === undefined
    ? {}
    : { satisfied: derived.satisfied, unmet: derived.unmet, confirmation: derived.confirmation };
}

/**
 * What the independence lane says about one stated criterion, carried onto the same row.
 *
 * Always present, and defaulted rather than omitted — the shape `landing` takes and not the shape
 * `satisfied` takes, because the two absences mean different things. A criterion the satisfaction
 * derivation did not answer for has no answer to state; a criterion this lane did not answer for
 * HAS one, and it is `INDEPENDENT`: the predicate needs a session on both sides of an equality, so
 * an author nobody recorded cannot make it true, and reading that absence as a violation is the
 * thing `project-criterion-independence.ts` refuses at length under "WHY AN UNKNOWN AUTHOR IS NOT
 * A VIOLATION". Omitting the fields instead would leave each client to re-decide that for itself,
 * which is how the three of them would come to disagree.
 *
 * The remedy sentence is COPIED off the answer, never composed here. It is stated once in
 * `criterionIndependenceRemedy()` so a card, a strip and this read quote the same words; a second
 * copy in the service layer is a second thing to keep in step, and the drift would be invisible —
 * the field would still be there, still non-null, still wrong.
 */
function criterionIndependenceAnswer(
  derived: CriterionIndependenceAnswer | undefined,
): Pick<CriterionIndependenceAnswer, 'independence' | 'conflicts' | 'remedy'> {
  return derived === undefined
    ? { independence: 'INDEPENDENT', conflicts: [], remedy: null }
    : { independence: derived.independence, conflicts: derived.conflicts, remedy: derived.remedy };
}

/**
 * The four buckets a project's coordination sorts into.
 *
 * A project-coordination bucket rather than a session run state, which is the distinction the
 * whole card turns on: a LIVE coordinator sitting in a workspace that was disabled underneath it
 * is still LIVE, because `coordinator`'s reuse branch returns the bound session and never reaches
 * the landing. The truth table is in `docs/project-coordinator-status-contract.md`.
 */
export type ProjectCoordinationState = 'NEVER_OPENED' | 'LIVE' | 'TRASHED' | 'UNAVAILABLE';

/** The read's name for the 400 `coordinatorLanding` throws when a FIRST coordinator has nowhere to
 *  open. The other refusal it predicts already has a name clients switch on
 *  (`COORDINATOR_UNAVAILABLE_CODE`), and this one is given a name for the same reason. */
const NO_LANDING_WORKSPACE_CODE = 'NO_LANDING_WORKSPACE';

/** The session columns the coordinator status read needs. `archivedAt` is here only because
 *  `withSessionState` folds it into `completedAt`; it is never served under its own name. */
const COORDINATOR_STATUS_SESSION_SELECT = {
  ...LEGACY_STATUS_SELECT,
  id: true,
  title: true,
  completedAt: true,
  archivedAt: true,
  deletedAt: true,
  // The card's "last active": moved by every turn the conversation takes, which none of the three
  // lifecycle stamps above are — a coordinator that has been talking all week started once.
  lastTurnAt: true,
  engineTurnActive: true,
  // Read by the approval count below: the live set a card's `background_job_id` has to be in to
  // still be a question on a conversation that is not generating (migration 0291).
  runningBgShells: true,
  // And the SubAgents still running, whose cards are questions on it too (docs/subagent-design.md §5.3).
  runningSubagents: true,
} satisfies Prisma.SessionSelect;

type CoordinatorStatusSessionRow = Prisma.SessionGetPayload<{
  select: typeof COORDINATOR_STATUS_SESSION_SELECT;
}>;

/**
 * What `GET /projects/:id/coordinator/status` serves.
 *
 * Every fact with no value is `null` beside a closed-set `<field>AbsentReason` rather than dropped
 * — that is what lets a client tell "this project has never had a coordinator" from "this server
 * does not report one". Nothing is ever omitted from the body.
 */
export interface ProjectCoordinatorStatus {
  projectId: string;
  readAt: Date;
  state: ProjectCoordinationState;
  coordination: {
    sessionId: string | null;
    sessionIdAbsentReason: CoordinatorSessionAbsentReason;
    session: {
      id: string;
      title: string;
      runStatus: `${RunStatus}`;
      runState: SessionRunState;
      lifecycleState: SessionLifecycleState;
      /** @deprecated Compatibility mirror of `lifecycleState`, as on every Session payload. */
      filingState: SessionFilingState;
      endReason: string | null;
      endReasonAbsentReason: 'SESSION_NOT_ENDED' | null;
      startedAt: Date | null;
      startedAtAbsentReason: 'SESSION_NEVER_STARTED' | null;
      finishedAt: Date | null;
      finishedAtAbsentReason: 'SESSION_STILL_RUNNING' | null;
      completedAt: Date | null;
      completedAtAbsentReason: 'SESSION_NOT_COMPLETED' | null;
      deletedAt: Date | null;
      deletedAtAbsentReason: 'SESSION_NOT_TRASHED' | null;
      lastTurnAt: Date | null;
      lastTurnAtAbsentReason: 'SESSION_NEVER_TOOK_A_TURN' | null;
      engineTurnActive: boolean;
      pendingApprovals: number;
    } | null;
    sessionAbsentReason: CoordinatorSessionAbsentReason;
    /** Serialised as a decimal string by the global `BigInt.prototype.toJSON`: the counter only
     *  ever goes up, and JSON numbers are doubles. */
    coordinatorGeneration: bigint;
    workspaceId: string | null;
    workspaceIdAbsentReason: CoordinationWorkspaceAbsentReason;
    workspaceName: string | null;
    workspaceNameAbsentReason: CoordinationWorkspaceAbsentReason | 'COORDINATION_WORKSPACE_TRASHED';
    agentId: string | null;
    agentIdAbsentReason: 'NO_COORDINATOR_AGENT' | null;
    agentName: string | null;
    agentNameAbsentReason: 'NO_COORDINATOR_AGENT' | null;
    /** Whether the platform's last word to this conversation reached it (§7.2 V7 / V9). */
    wakeups: CoordinatorWakeups<Date>;
    /** What it has started on its own today, against what it may (§6.1, §7.2 V9). */
    fuse: CoordinatorFuseUsage;
  };
  openability: {
    canOpen: boolean;
    willCreate: boolean;
    refusalCode: typeof COORDINATOR_UNAVAILABLE_CODE | typeof NO_LANDING_WORKSPACE_CODE | null;
    /** A refinement of `refusalCode`, null exactly when that is — so it shares
     *  `refusalCodeAbsentReason` rather than carrying a second one. */
    refusalDetail: CoordinatorRefusalDetail;
    refusalCodeAbsentReason: 'NOTHING_REFUSES' | null;
    requiredAction: string | null;
    requiredActionAbsentReason: 'NOTHING_REFUSES' | null;
    landing: {
      workspaceId: string | null;
      workspaceIdAbsentReason: LandingAbsentReason;
      workspaceName: string | null;
      workspaceNameAbsentReason: LandingAbsentReason;
      /** Always null. A landing is a place, not an identity, and `WorkspaceAliasInterceptor` would
       *  otherwise invent one from the `workspaceId` beside it. */
      agentId: null;
      agentName: null;
      fixed: boolean;
    };
  };
}

/** Told apart by the WORKSPACE, never by the generation — a first bind is generation 0 by design. */
type CoordinatorSessionAbsentReason = 'COORDINATOR_NEVER_OPENED' | 'COORDINATOR_SESSION_PURGED' | null;

/** The pointer is emptied by a workspace HARD delete only; a soft delete leaves it standing. */
type CoordinationWorkspaceAbsentReason =
  | 'NO_COORDINATION_WORKSPACE'
  | 'COORDINATION_WORKSPACE_PURGED'
  | null;

type CoordinatorRefusalDetail =
  | 'WORKSPACE_TRASHED'
  | 'WORKSPACE_DISABLED'
  | 'WORKSPACE_UNBOUND'
  | 'WORKSPACE_FORGOTTEN'
  | 'NO_TASK_ASSIGNEE'
  | null;

type LandingAbsentReason = 'COORDINATOR_ALREADY_LIVE' | 'LANDING_REFUSED' | null;

/**
 * Projects: what a body of work is trying to achieve, and how anyone would know it got there.
 *
 * Nothing here dispatches, cancels, holds or releases a TASK, and that is a property to preserve
 * rather than an omission to fill in: a project carries no authority over how its tasks run, so no
 * write on this service can change what the sweep, the claim gate or a runner does.
 * `TaskListsService.remove` has to disarm its tasks before deleting a list precisely because a
 * list *does* carry that authority; the equivalent here would be code with nothing to do.
 *
 * `coordinator` opens a session, which is the one thing on this service that starts anything — and
 * it starts a conversation ABOUT the project, not any of its work. Nothing on the dispatch path
 * reads the binding it writes, so the property above survives it intact.
 */
@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);
  private readonly listSingleFlight = new SingleFlight();

  /**
   * A commit token, as a shape. Anchored and case-insensitive: it is compared byte for byte
   * against a `uuid` column, never resolved as a public id — `NEVER_PUBLIC_ID_FIELDS` classifies
   * it, and decoding a base62 spelling of one here would break exactly the fencing it exists for.
   */
  private static readonly COMMIT_TOKEN_PATTERN =
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

  /**
   * The fields that decide whether an action the coordinator wants to take may happen — and the
   * complete list of them, which is the property that matters.
   *
   * Three things read it, and they must not disagree: writing any of them bumps `configRevision`
   * (so a revoke that races an action is a comparison rather than an archaeology), the runner door
   * refuses all of them (an agent does not widen its own authority), and the user door refuses all
   * of them to a personal access token (a script does not set them for the owner —
   * `governanceFields`). A field that can change what the coordinator is allowed to do and is not
   * in here is a hole in all three.
   *
   * `automationPolicy` was the third until the column went: it said HOW FAR the coordinator may go,
   * and it was the one entry that could widen what a decider was allowed to do without any action
   * being named. What is left decides whether there is a coordinator, how much of it runs at once,
   * and what it may spend — all of it a bound rather than a grant.
   *
   * `coordinatorEnabled` and `automatic` were in it while a project had an Automatic switch. Every
   * project is Automatic now, so neither is written by any door and neither bumps `configRevision`;
   * the runner door and the token door still refuse both by name (`RETIRED_AUTOMATIC_FIELDS`,
   * `project-always-automatic.ts`).
   *
   * `coordinatorAgentId` is deliberately NOT one: it says WHO decides, not what a decider may do.
   * Nor is a pause: it has doors of its own (`pause`, `resume`), which the runner door does not
   * carry, and it grants nothing — every automatic door re-reads it at the moment it would act.
   */
  static readonly AUTHORIZATION_FIELDS = [
    'maxConcurrentTasks',
    'sessionBudgetPerDay',
  ] as const;

  /**
   * The fields an agent and a personal access token are refused by name, in the order a refusal
   * lists them: the two retired names of the Automatic switch, the authorization set, and
   * `coordinatorAgentId`. One list for both doors (`RunnerProjectsController.refuseGovernance`,
   * `governanceFields`), so a field added here is refused at both.
   */
  static readonly GOVERNANCE_FIELDS = [
    ...RETIRED_AUTOMATIC_FIELDS,
    ...ProjectsService.AUTHORIZATION_FIELDS,
    'coordinatorAgentId',
  ] as const;

  /**
   * How far this project's coordinator may act and who it is, as `dto` carries them
   * (`GOVERNANCE_FIELDS`) — what `create` and `update` refuse a personal access token, whole
   * (docs/personal-access-token-design.md §5.1).
   */
  private static governanceFields(dto: CreateProjectDto | UpdateProjectDto): Record<string, unknown> {
    const sent = dto as unknown as Record<string, unknown>;
    return Object.fromEntries(
      ProjectsService.GOVERNANCE_FIELDS.map((field) => [field, sent[field]]),
    );
  }

  /** One wording for every reason an agent id is not one this project may coordinate with —
   *  unknown, another owner's, or deleted. Distinguishing them would answer "does this id exist"
   *  for ids the caller has no business knowing about. */
  private static readonly NO_SUCH_AGENT =
    'no such agent to coordinate this project — coordinatorAgentId must name an agent of this ' +
    'account that has not been deleted';

  /** The same answer for a landing, which is a workspace rather than an identity and so has one
   *  more way to be unusable: `enabled`. A disabled landing is refused HERE rather than left to
   *  `sessions.create`, because accepting it would write the `COORDINATOR_UNAVAILABLE` this call
   *  exists to resolve — the owner would rebind, get a 200, and find the coordinator just as
   *  unopenable as before. See `lastCoordinatorWorkspace` for the read side of the same two
   *  conditions. */
  private static readonly NO_SUCH_LANDING =
    'no such workspace to coordinate this project in — workspaceId must name an agent of this ' +
    'account that has not been deleted or disabled';

  /**
   * One wording for "the session you said you are in is not one I will make a coordinator of",
   * whichever of the several reasons applies. See `coordinatorFromSession`.
   */
  private static readonly NO_SESSION_COORDINATOR =
    'no session to record as this project’s coordinator — the session this request came from ' +
    'is not one this runner is running for this owner, or the workspace it ran in cannot be run in';

  /** The one wording for an edit's acting session that is no session of this account (`assertHumanOnlyProjectWrites`). */
  private static readonly NO_SUCH_ACTING_SESSION = 'X-Orbit-Session-Id names no session of this account';

  /**
   * The other half of the binding, refused. `coordinator_session_id` is UNIQUE, so a session
   * coordinates at most one project; a second project recorded from the same conversation cannot
   * be bound to it, and landing unbound while reporting success is the defect this whole path
   * exists to stop producing.
   *
   * This is the bare rule, as `create` raises it. `createInSession` replaces it with the refusal the
   * caller can act on (`alreadyCoordinatingRefusal`): the project the session coordinates, and the
   * child-session recovery chain for the one it could not record.
   */
  private static readonly ALREADY_COORDINATING =
    'this session already coordinates another project, and a session coordinates at most one';

  /**
   * `acceptance` carries its own default so that the several dozen existing constructions of this
   * service — every one of them in a test, over a Prisma double — keep compiling and keep meaning
   * what they meant. Nest still injects the module's singleton in production: the parameter is
   * typed, so `design:paramtypes` names it and the DI container resolves it like the other two.
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly acceptance: ProjectAcceptanceService = new ProjectAcceptanceService(prisma),
    // Only `coordinator` needs it — the one path that opens a conversation. Defaulted so the specs
    // that construct this service by hand to exercise a read do not each have to stub a session
    // service they never reach; Nest injects the real one by type, not by position.
    private readonly sessions: SessionsService = undefined as unknown as SessionsService,
    // Only the two writes that change the owner's pending criteria decisions publish through it,
    // and it is defaulted for the same reason again. `RealtimeModule` is global, so Nest injects it
    // by type without a new import.
    private readonly realtime: RealtimeService = undefined as unknown as RealtimeService,
    // Only `coordinator` needs it, for the same reason and with the same default: when a project's
    // coordinator conversation is replaced, whatever its exceptions were owed to the previous one is
    // owed to this one (contract §4.4 X-D4 2).
    private readonly openItems: ProjectOpenItemService = undefined as unknown as ProjectOpenItemService,
    // Only `coordinatorStatus` needs it, and defaulted for the third time for the same reason: the
    // specs that build this service by hand to exercise a write must not each have to stub a
    // reading they never reach. Its absence costs that one read the fuse row and nothing else.
    private readonly convergence: CoordinatorConvergenceService =
      undefined as unknown as CoordinatorConvergenceService,
    // Only `coordinator` needs it, beside `openItems` and for the same reason: the evidence that
    // waited for the conversation being replaced is the new one's to decide. Defaulted like the rest.
    private readonly evidenceQueue: CoordinatorEvidenceQueueService =
      undefined as unknown as CoordinatorEvidenceQueueService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly completionInputs?: CompletionInputRouter,
  ) {}

  /**
   * Ownership check for the write paths, and the 404 every unknown or cross-tenant id gets.
   *
   * Cheap on purpose (cf. `TaskListsService.assertOwned`): a project's detail read counts its
   * tasks, which is the right shape for a detail page and absurd as authorization for setting
   * one field.
   */
  private async assertOwned(ownerId: string, id: string): Promise<void> {
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: { id: true },
    });
    if (!project) throw new NotFoundException('project not found');
  }

  /**
   * The tenancy check a task-scoped project route needs: this owner's task, filed under this
   * owner's project. One query rather than two, so a task that exists but belongs to another
   * project cannot be read through this project's URL — and `not found` is the same answer for
   * "no such task" and "not yours", which is what stops the route from confirming ids.
   */
  async assertTaskInProject(ownerId: string, projectId: string, taskId: string): Promise<void> {
    await this.assertOwned(ownerId, projectId);
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, ownerId, projectId },
      select: { id: true },
    });
    if (!task) throw new NotFoundException('task not found');
  }

  /**
   * Blank prose is stored as null so "not set" has exactly one representation — the same rule
   * `TaskListsService.update` applies to a list's instructions, and for the same reason: an empty
   * string and a null must not be able to mean different things to whatever reads them later.
   * `undefined` (the field was not sent) is passed through untouched, so a rename cannot blank a
   * goal.
   */
  private static blankToNull(value: string | null | undefined): string | null | undefined {
    if (value === undefined) return undefined;
    return value?.trim() ? value : null;
  }

  /** Validate the invariant decorators cannot express on an optional array property. */
  private static assertOneAcceptanceAuthoringShape(dto: {
    acceptanceCriteriaItems?: unknown;
  }): void {
    if (dto.acceptanceCriteriaItems === null) {
      throw new BadRequestException(
        'acceptanceCriteriaItems must be an array stating the whole set, or omitted to leave it unchanged',
      );
    }
  }

  /**
   * `SETTLE_PROJECT_DONE` is graded `AUTOMATIC` — "no principal writes it" — so a request made
   * from a session may not write `status`. The rule, the code and the reasoning for all three
   * values live in `refuseProjectStatusWrite`; this is the one place it is checked, because it is
   * the one place the column is written.
   *
   * Static and query-free, and checked BEFORE the session lookup next door: the answer depends on
   * whether there is an acting session at all and not on what kind it is, so a refused request
   * costs no round trip. It is a WIDER boundary than the HUMAN_ONLY rows for that same reason —
   * those restrict the one-shot judgment role, while an ordinary execution session settling its
   * own project is the same act by a different principal.
   *
   * Before the transaction, so a refusal writes nothing — including the other fields the same
   * request carried, which is what stops this reading as "the field was ignored".
   */
  private static assertStatusIsNotWrittenFromASession(
    dto: UpdateProjectDto,
    actingSessionId: string | undefined,
  ): void {
    const refusal = refuseProjectStatusWrite(dto.status, actingSessionId);
    if (refusal) throw new ForbiddenException(refusal);
  }

  /**
   * What a write of `status` does to the record of the owner's Reopen project (migration 0469), which
   * is what `storeDerivedProjectStatus` leaves standing.
   *
   * Only the account owner signed in, taking the row out of DONE or CANCELLED, is the press. A session
   * never gets this far (`assertStatusIsNotWrittenFromASession`) and neither does a token
   * (`refuseOwnerFieldsToToken`). The runner credential with no session header still writes the column
   * as it always has, and that is not the owner's press: the projection answers it on its next edge.
   * `{ "status": "OPEN" }` on a project already OPEN reopens nothing, so it leaves any press as it was.
   * Any other status takes the row out of OPEN, and a press is about an OPEN project.
   *
   * Under the project lock, after any criteria this same write stated: what is recorded is what the
   * press was made over.
   */
  private static async reopenRecord(
    tx: Prisma.TransactionClient,
    ownerId: string,
    id: string,
    requested: UpdateProjectDto['status'],
    current: string,
    credential: AuthCredential | undefined,
  ): Promise<Prisma.ProjectUpdateInput> {
    if (requested === undefined) return {};
    if (requested !== SharedProjectStatus.OPEN) return NO_REOPEN_RECORD;
    if (current === SharedProjectStatus.OPEN) return {};
    if (credential?.kind !== 'LOGIN') return NO_REOPEN_RECORD;
    return reopenRecordOfPress(tx, ownerId, id);
  }

  /**
   * Recording a project: an integration choice made in the same request that creates it. The whole
   * object is the owner's here, merge check included, because there is no project yet for a card to
   * be bound to — the card that authorises a merge-check change names the project it changes, and
   * at this point there is nothing to name. A project created from a session therefore takes the
   * default line and no merge check, and both are set afterwards: the line from the owner's own
   * doors, the merge check from a session once there is a card (`project-integration-approval.ts`).
   *
   * Checked before the transaction like `status` above, so a refused request writes nothing it
   * carried — including no project.
   */
  private static assertIntegrationIsNotWrittenFromASession(
    dto: CreateProjectDto,
    actingSessionId: string | undefined,
  ): void {
    if (dto.integration === undefined || !actingSessionId?.trim()) return;
    throw new ForbiddenException({
      statusCode: 403,
      code: 'INTEGRATION_SETTINGS_OWNER_ONLY',
      message: 'a new project’s integration line and merge check are the account owner’s to set, '
        + 'not this session’s — a card for a merge-check change names the project it changes, and '
        + 'this one does not exist yet. Ask them to set both from the Orbit web app, the user API '
        + 'or `orbit project update` at their own terminal; once the project exists, this session '
        + 'can change its merge check through the project_update tool, which asks them first',
    });
  }

  /**
   * The integration object on an UPDATE is owner-only (contract L5). Any write from an acting
   * session is refused before the transaction starts.
   */
  private assertIntegrationIsWrittenByItsOwner(
    dto: UpdateProjectDto,
    actingSessionId: string | undefined,
  ): void {
    const settings = dto.integration as Record<string, unknown> | undefined;
    if (settings === undefined) return;
    const sessionId = actingSessionId?.trim();
    if (!sessionId) return;
    const named = Object.keys(settings).filter((key) => settings[key] !== undefined).sort();
    throw new ForbiddenException({
      statusCode: 403,
      code: 'INTEGRATION_SETTINGS_OWNER_ONLY',
      message: named.includes('line') || named.includes('projectBranchName')
        || named.includes('upstreamRef')
        ? 'a project’s integration line is the account owner’s to set, not this session’s — ask '
          + 'them to set it from the Orbit web app, the user API or `orbit project update` at '
          + 'their own terminal'
        : `a project’s integration settings are the account owner’s to set, not this session’s: `
          + `${named.join(', ') || 'an empty integration object'} can only `
          + 'be changed from the Orbit web app, the user API or `orbit project update` at their '
          + 'own terminal.',
    });
  }

  /**
   * Unit T6: the acceptance-authoring act on this DTO is routed to owner review and refused for a
   * judgment session. Since 0229 there is one authoring shape, so `EDIT_ACCEPTANCE_CRITERIA` has
   * one place to be checked.
   *
   * Checked BEFORE the update's own transaction, so a refusal writes nothing. The session is read
   * once and only when the request actually asks for it. A no-session request is NON_JUDGMENT by
   * this role contract, so the user API and headless/internal paths keep their existing behavior;
   * that negative classification is not proof a person held the credential.
   *
   * A named session that is not one of this account's is refused rather than read as no session:
   * the edit writes its id as the criteria's author or as the held decision's principal, and
   * another account's session — the tenant isolation census's T2 — is answered as an id that
   * names nothing, before anything of it is recorded.
   */
  private async assertHumanOnlyProjectWrites(
    ownerId: string,
    dto: UpdateProjectDto,
    actingSessionId: string | undefined,
  ): Promise<void> {
    if (!actingSessionId) return;
    if (dto.acceptanceCriteriaItems === undefined) return;
    const acting = await this.prisma.session.findFirst({
      where: { id: actingSessionId, ownerId },
      select: { dispatchOrigin: true },
    });
    if (!acting) throw new ForbiddenException(ProjectsService.NO_SUCH_ACTING_SESSION);
    const principal = authorityPrincipal(acting.dispatchOrigin);
    const refusal = refuseHumanOnlyAction(principal, 'EDIT_ACCEPTANCE_CRITERIA');
    if (refusal) throw new ForbiddenException(refusal);
  }

  /** Normalize structurally bounded item text and keep the compatibility projection inside the
   * same total size older clients already enforce. This is repeated in the service because runner
   * tests and internal callers invoke it directly without Nest's validation pipe. */
  private static normalizeAcceptanceItems(
    items: Array<{
      text: string;
      verificationMethod: string;
      completionCriterionOverrideReason?: string | null;
      satisfiedBy?: CriterionSatisfiedByValue;
    }>,
  ): Array<{
    text: string;
    verificationMethod: string;
    completionCriterionOverrideReason: string | null;
    /** Undefined when the request did not say: a retained criterion keeps its mode. */
    satisfiedBy: CriterionSatisfiedByValue | undefined;
  }> {
    if (!Array.isArray(items)) {
      throw new BadRequestException('acceptanceCriteriaItems must be an array');
    }
    if (items.length > MAX_PROJECT_ACCEPTANCE_CRITERIA_ITEMS) {
      throw new BadRequestException(
        `acceptanceCriteriaItems must contain at most ${MAX_PROJECT_ACCEPTANCE_CRITERIA_ITEMS} items`,
      );
    }
    const normalized = items.map((item, index) => {
      // The four fields migration 0233 dropped, refused HERE as well as on the DTO. Over HTTP the
      // pipe refuses first; this is the same refusal for the callers that reach the service
      // directly — the runner tests and internal paths this function already exists for.
      //
      // The VALUE is what is checked, and it has to be: a DTO instance always carries all four
      // keys. They are declared on `CreateProjectAcceptanceCriterionDto` precisely so `whitelist:
      // true` cannot strip them silently, and a declared class field is materialised on every
      // instance (`useDefineForClassFields`, target ES2022) holding `undefined`. Keying this on
      // `field in item` therefore refused every criterion that arrived over HTTP, including ones
      // that sent only `text` and `verificationMethod` — the DTO's `@Equals(undefined)` passed and
      // this threw about a field nobody wrote.
      //
      // `undefined` is read as "not sent" here, the same reading `@Equals(undefined)` gives it and
      // the same one `IsSent()` gives it in `dto.ts`. Nothing else gets through: JSON has no
      // `undefined`, so a caller who explicitly sends one of these over HTTP sends `null` or a
      // value, and `acceptanceCommand: null` is still a caller asserting something about a column
      // that is gone.
      for (const field of REMOVED_CRITERION_WIRING_FIELDS) {
        if (
          item !== null
          && typeof item === 'object'
          && (item as Record<string, unknown>)[field] !== undefined
        ) {
          throw new BadRequestException(
            `acceptance criterion ${index + 1}: ${removedCriterionWiring(field)}`,
          );
        }
      }
      const text = typeof item?.text === 'string' ? item.text.trim() : '';
      const verificationMethod = typeof item?.verificationMethod === 'string'
        ? item.verificationMethod.trim()
        : '';
      const completionCriterionOverrideReason = normaliseTaskCriterionOverrideReason(
        item?.completionCriterionOverrideReason,
      );
      if (text === '') {
        throw new BadRequestException(`acceptance criterion ${index + 1} must not be blank`);
      }
      if (/[\r\n]/u.test(text)) {
        throw new BadRequestException(
          `acceptance criterion ${index + 1} must be one line during the legacy compatibility window`,
        );
      }
      if (verificationMethod === '') {
        throw new BadRequestException(
          `acceptance criterion ${index + 1} requires a verificationMethod`,
        );
      }
      if (verificationMethod.length > MAX_PROJECT_ACCEPTANCE_VERIFICATION_METHOD_CHARS) {
        throw new BadRequestException(
          `acceptance criterion ${index + 1} verificationMethod must contain at most ${MAX_PROJECT_ACCEPTANCE_VERIFICATION_METHOD_CHARS} characters`,
        );
      }
      if (
        completionCriterionOverrideReason !== null
        && completionCriterionOverrideReason.length > MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS
      ) {
        throw new BadRequestException(
          `acceptance criterion ${index + 1} completionCriterionOverrideReason must contain at ` +
          `most ${MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS} characters`,
        );
      }
      const satisfiedBy = item?.satisfiedBy ?? undefined;
      if (satisfiedBy !== undefined && !CRITERION_SATISFIED_BY.includes(satisfiedBy)) {
        throw new BadRequestException(
          `acceptance criterion ${index + 1} satisfiedBy must be one of ${CRITERION_SATISFIED_BY.join(', ')}`,
        );
      }
      return {
        text,
        verificationMethod,
        completionCriterionOverrideReason,
        satisfiedBy,
      };
    });
    const total = normalized.reduce((sum, criterion) => sum + criterion.text.length, 0);
    if (total > MAX_PROJECT_ACCEPTANCE_CRITERIA_CHARS) {
      throw new BadRequestException(
        `acceptance criteria must contain at most ${MAX_PROJECT_ACCEPTANCE_CRITERIA_CHARS} characters in total`,
      );
    }
    return normalized;
  }

  /**
   * One row per criterion VERSION, saying which conversation wrote it (migration 0251).
   *
   * `versions` carries revisions READ BACK from the database, never the ones the caller sent:
   * `project_acceptance_definition_normalize` overwrites the `revision` the statement above
   * supplies, so a number taken from the DTO names a version that does not exist.
   *
   * `ON CONFLICT DO NOTHING` (`skipDuplicates`) is what makes reordering not an authoring event:
   * a criterion whose text and method are restated byte for byte keeps its revision, so the write
   * lands on a primary key that is already there and the original author stands.
   */
  private static async recordCriterionAuthorship(
    tx: Prisma.TransactionClient | PrismaService,
    projectId: string,
    ownerId: string,
    authoredBySessionId: string | null,
    versions: ReadonlyArray<{ id: string; revision: number }>,
  ): Promise<void> {
    if (versions.length === 0) return;
    await tx.projectCriteriaAuthorship.createMany({
      data: versions.map((version) => ({
        definitionId: version.id,
        revision: version.revision,
        projectId,
        ownerId,
        authoredBySessionId,
        // The two doors this service has, and they are different facts: a runner request names the
        // session it is acting from, the owner-authenticated channel names none. Neither is the
        // `SYSTEM` 0251 backfilled, which means nobody knows.
        authoredByType: authoredBySessionId === null ? 'USER' : 'AGENT',
      })),
      skipDuplicates: true,
    });
  }

  /**
   * Resolve a whole structured collection against the rows on record, WITHOUT WRITING ANYTHING.
   *
   * Separated from the write below because the answer decides whether the write happens at all: an
   * edit that loosens the ruler is held as a proposal instead of applied, and "held" has to mean
   * that no definition row was touched — which is only checkable if classifying and writing are
   * two steps rather than one function that has already overwritten `existing` by the time it
   * reports what direction the edit went.
   *
   * `retainedId` is kept beside the resolved `id` because they are different facts: the resolved
   * id of an ADDED criterion is a fresh uuid this function invented, and a proposal's digest may
   * only be taken over values the request itself named.
   */
  private static async resolveAcceptanceEdit(
    tx: Prisma.TransactionClient | PrismaService,
    projectId: string,
    items: UpdateProjectAcceptanceCriterionDto[],
  ): Promise<ResolvedAcceptanceEdit> {
    const normalized = ProjectsService.normalizeAcceptanceItems(items);
    const existing = await tx.projectAcceptanceCriterionDefinition.findMany({
      where: { projectId },
      orderBy: { ordinal: 'asc' },
      select: {
        id: true,
        ordinal: true,
        text: true,
        verificationMethod: true,
        completionCriterionOverrideReason: true,
        revision: true,
        contentHash: true,
        satisfiedBy: true,
      },
    });
    const byId = new Map(existing.map((criterion) => [criterion.id, criterion]));
    const used = new Set<string>();
    const desired = normalized.map((criterion, index) => {
      const supplied = items[index]?.id;
      let id: string;
      if (supplied === undefined) {
        id = randomUUID();
      } else {
        try {
          id = toUuid(supplied);
        } catch {
          throw new BadRequestException(`acceptance criterion ${index + 1} has an invalid id`);
        }
        if (!byId.has(id)) {
          throw new BadRequestException(
            `acceptance criterion ${index + 1} does not belong to this project's current definitions`,
          );
        }
      }
      if (used.has(id)) {
        throw new BadRequestException(`acceptance criterion id ${supplied ?? id} is repeated`);
      }
      used.add(id);
      return {
        ...criterion,
        id,
        retainedId: supplied === undefined ? null : id,
        ordinal: index + 1,
        // Not sent keeps what the row has, so a caller that predates the field and restates the
        // set cannot flip an owner's CONFIRMATION criterion back to TASKS without saying so.
        satisfiedBy: criterion.satisfiedBy ?? byId.get(id)?.satisfiedBy ?? 'TASKS',
      };
    });
    // Classified against the rows as they still stand, which is the only state they are ever
    // classified against: nothing below this line writes.
    return { existing, desired, direction: classifyCriteriaEdit(existing, desired) };
  }

  /** Apply a resolved collection while preserving every id the caller retained. Existing
   * ordinals are first moved out of the way so swapping two rows never transiently violates the
   * unique `(project, ordinal)` constraint.
   *
   * Reached only by an edit `resolveAcceptanceEdit` classified `ADDITIVE` — the ruler walking
   * toward strictness, which is the walk it may take on its own. There is nothing to re-seal
   * afterwards: the standard set's seal is a function of the rows this leaves behind, and the
   * definition trigger has already moved `revision` and `content_hash` by the time anybody reads
   * it.
   *
   * `authoredBySessionId` is the conversation whose words these are — null when the request
   * carried none, which is the owner-authenticated channel. It is recorded, not read: nothing
   * allows or refuses anything on it yet. */
  private static async replaceAcceptanceDefinitions(
    tx: Prisma.TransactionClient | PrismaService,
    projectId: string,
    ownerId: string,
    edit: ResolvedAcceptanceEdit,
    authoredBySessionId: string | null,
  ): Promise<void> {
    const { existing, desired } = edit;
    const byId = new Map(existing.map((criterion) => [criterion.id, criterion]));
    const used = desired.map((criterion) => criterion.id);

    if (existing.length > 0) {
      await tx.projectAcceptanceCriterionDefinition.updateMany({
        where: { projectId },
        data: { ordinal: { increment: 1_000_000_000 } },
      });
    }
    await tx.projectAcceptanceCriterionDefinition.deleteMany({
      where: { projectId, ...(used.length > 0 ? { id: { notIn: used } } : {}) },
    });
    for (const criterion of desired) {
      const previous = byId.get(criterion.id);
      const contentHash = sha256(criterion.text);
      if (previous) {
        await tx.projectAcceptanceCriterionDefinition.update({
          where: { id: criterion.id },
          data: {
            ordinal: criterion.ordinal,
            text: criterion.text,
            verificationMethod: criterion.verificationMethod,
            completionCriterionOverrideReason: criterion.completionCriterionOverrideReason,
            satisfiedBy: criterion.satisfiedBy,
            contentHash,
            revision:
              previous.text === criterion.text
              && previous.verificationMethod === criterion.verificationMethod
                ? previous.revision
                : previous.revision + 1,
          },
        });
      } else {
        await tx.projectAcceptanceCriterionDefinition.create({
          data: {
            id: criterion.id,
            projectId,
            ordinal: criterion.ordinal,
            text: criterion.text,
            verificationMethod: criterion.verificationMethod,
            completionCriterionOverrideReason: criterion.completionCriterionOverrideReason,
            satisfiedBy: criterion.satisfiedBy,
            revision: 1,
            contentHash,
          },
        });
      }
    }

    // Read back, in one statement, after every definition of this project has been written: the
    // revision each row ENDED UP on is the trigger's answer, not the one the loop above sent.
    const written = await tx.projectAcceptanceCriterionDefinition.findMany({
      where: { projectId },
      select: { id: true, revision: true },
    });
    await ProjectsService.recordCriterionAuthorship(
      tx, projectId, ownerId, authoredBySessionId, written,
    );
  }

  /**
   * File a loosening edit as a PROPOSAL and change nothing else.
   *
   * The row goes into `project_ratified_action_intent` directly rather than through 0195's
   * `project_submit_ratified_action`, which would take it: the two disagree about what
   * `action_digest` is taken over, and the column holds one answer. That entry pins it to
   * `outcome_sha256_json(p_action)` — the whole action ENVELOPE, including the six contract
   * digests it requires be packed in first. What a proposal needs here is an identity
   * recomputable from the ask alone: `actionDigest = sha256(canonicalJson(action.request))`,
   * which is what `criteriaWeakeningActionDigest` computes in `criteria-weakening-intent.ts`.
   * The two are not interchangeable. Going around it keeps both guarantees that matter — the
   * BEFORE INSERT trigger still demands the project's CURRENT `contract_digest`, and the BEFORE
   * UPDATE OR DELETE trigger still makes what is filed unrewritable.
   *
   * ONE PENDING PROPOSAL PER PROJECT, and the newer one wins. That is enforced here by SUPERSEDING
   * rather than by the unique key: the intent row cannot be updated or deleted, so a proposal is
   * displaced by the arrival of a later one naming it, with the reason recorded in the row that
   * did the displacing. A proposal identical to the one already pending displaces nothing and
   * files nothing — the caller gets the proposal it already has, which is what makes every
   * recorded supersession an ask that genuinely changed.
   *
   * BOTH OF THOSE READ `pendingWeakeningProposal`, AND THAT IS WHY IT EXCLUDES ANSWERED ONES. An
   * ANSWERED proposal is not the proposal the caller already has: its key is spent. Were it still
   * "pending" here, the identical-ask branch would hand a rejected proposal's id back to whoever
   * re-made the edit, and `supersedes` would claim a later edit "replaced" something the owner had
   * already answered — which is not what happened to it, and not what the reason text says.
   */
  private static async holdWeakeningAcceptanceEdit(
    tx: Prisma.TransactionClient,
    ownerId: string,
    projectId: string,
    edit: ResolvedAcceptanceEdit,
    actingSessionId: string | undefined,
    actorId: string,
  ): Promise<HeldCriteriaEdit> {
    const request = criteriaWeakeningRequest(projectId, edit.desired.map((criterion) => ({
      id: criterion.retainedId,
      ordinal: criterion.ordinal,
      text: criterion.text,
      verificationMethod: criterion.verificationMethod,
      completionCriterionOverrideReason: criterion.completionCriterionOverrideReason,
      // Only a CONFIRMATION criterion carries the field, so a TASKS-only proposal's digest is the
      // one it had before migration 0545.
      ...(criterion.satisfiedBy === 'CONFIRMATION' ? { satisfiedBy: criterion.satisfiedBy } : {}),
    })));
    const actionDigest = criteriaWeakeningActionDigest(request);
    // The seal of the set that stands, computed off the same rows and by the same function the
    // confirmation read path uses, so the baseline a proposal names is the value a reader of
    // `GET /projects/:id/acceptance/confirmation` sees beside it.
    const baseline = standardSetVersion(criteriaFromDefinitions(edit.existing));

    const pending = await ProjectsService.pendingWeakeningProposal(tx, projectId);
    if (pending && pending.actionDigest === actionDigest && pending.seal === baseline.digest) {
      // The same ask against the same ruler, still unanswered: this is the proposal already on
      // record, not a second one. Re-filing it would displace a proposal with a copy of itself.
      return {
        applied: false,
        intentId: pending.id,
        actionDigest,
        baselineSeal: baseline.digest,
        supersededIntentId: null,
        notice: criteriaUnchangedNotice(pending.id),
      };
    }
    const supersedes: CriteriaWeakeningSupersession | null = pending
      ? {
        intentId: pending.id,
        actionDigest: pending.actionDigest,
        reason: criteriaWeakeningSupersessionReason(actionDigest),
      }
      : null;

    // Every digest the row binds comes from the contract as it stands. The BEFORE INSERT trigger
    // re-derives `contract_revision` from `(project_id, contract_digest)` and raises
    // RATIFIED_ACTION_BINDING_STALE if that pair no longer resolves, which is what makes a
    // proposal filed against a contract that has since moved impossible rather than merely wrong.
    const contract = await tx.projectCompletionContract.findUnique({
      where: { projectId },
      select: {
        contractDigest: true,
        contractRevision: true,
        evaluationPlanDigest: true,
        riskPolicyDigest: true,
        permissionDigest: true,
        budgetDigest: true,
        recipientDigest: true,
      },
    });
    if (!contract) {
      throw new ConflictException(
        'this project has no completion contract to file a criteria proposal against — '
        + 're-read it and try again',
      );
    }

    const action: CriteriaWeakeningAction = {
      request,
      baseline: { seal: baseline.digest, material: baseline.material },
      supersedes,
    };
    const intentId = randomUUID();
    await tx.projectRatifiedActionIntent.create({
      data: {
        id: intentId,
        projectId,
        ownerId,
        // WHO asked, in the vocabulary the column's CHECK allows. A request with no acting session
        // reached the API as a signed-in person's own; one with a session is that session's ask,
        // and neither classification is proof of who held a credential.
        principalType: actingSessionId ? 'AGENT' : 'OWNER',
        principalId: actingSessionId ?? actorId,
        triggerKind: 'MANUAL',
        effectClass: CRITERIA_WEAKENING_EFFECT_CLASS,
        ...contract,
        // Nothing has been spent: a proposal grants no effect. The column is read when an intent
        // is committed — copied onto the commit row and checked against the project's limit — and
        // 0195 then sums those commit rows over a rolling 24 hours. Zero keeps a proposal, and any
        // later commit of it, out of a budget that is about actions that HAPPENED.
        budgetCharge: 0,
        action: action as unknown as Prisma.InputJsonValue,
        actionDigest,
        // Per WRITE, not per content. A proposal can be displaced and then made again — proposing
        // A, then B, then A once more is an ordinary change of mind — and a key derived from the
        // ask would make that third write collide with the first proposal's dead row. What "one
        // pending proposal" is enforced by is the supersession above, which a repeat can perform
        // and a unique key cannot.
        idempotencyKey: randomUUID(),
        // The second key, and the proposer never sees it: `criteriaUnchangedNotice` returns the
        // proposal's address and nothing that could act on it.
        commitToken: randomUUID(),
      },
    });
    return {
      applied: false,
      intentId,
      actionDigest,
      baselineSeal: baseline.digest,
      supersededIntentId: pending?.id ?? null,
      notice: criteriaUnchangedNotice(intentId),
    };
  }

  /**
   * The project's one pending weakening proposal, or null.
   *
   * "Pending" is DERIVED and has to be: the intent row has no status column and cannot be updated,
   * so nothing can mark one settled in place. It is the proposal that is neither DISPLACED nor
   * ANSWERED — and both halves are needed, because they are two different ways of stopping being
   * pending and neither implies the other.
   *
   * DISPLACED is read off the supersession links themselves rather than off `created_at`, because
   * two transactions can share a timestamp and "the newest row" would then be a coin toss where
   * the invariant needs an answer.
   *
   * ANSWERED is one row in `project_criteria_decision`, keyed by the intent — the same single
   * predicate the decision door refuses a second answer with, so "settled" means the same thing on
   * the read that composes a proposal and on the door that answers one. It is COMPOSED rather than
   * spelled here: `criteriaDecisionRecorded` lives in `criteria-pending-decisions.ts`, beside the
   * derived read whose whole subject is what "answered" means, so the write path and that read
   * cannot come to mean different things by one of them being edited. WITHOUT this half, a
   * REJECTED proposal stays pending forever: `holdWeakeningAcceptanceEdit` would hand the same
   * edit back its id rather than filing a fresh one, and that proposal's commit token is already
   * spent, so the caller would be pointed at a proposal nobody can answer. Rejecting an edit has
   * to leave it re-proposable; it is a "no" to this ask, not a ban on ever asking again.
   */
  private static async pendingWeakeningProposal(
    tx: Prisma.TransactionClient,
    projectId: string,
  ): Promise<{ id: string; actionDigest: string; seal: string } | null> {
    const rows = await tx.$queryRaw<Array<{ id: string; action_digest: string; seal: string }>>(Prisma.sql`
      SELECT i."id", i."action_digest", i."action"->'baseline'->>'seal' AS "seal"
        FROM "project_ratified_action_intent" i
       WHERE i."project_id" = ${projectId}::uuid
         AND i."effect_class" = ${CRITERIA_WEAKENING_EFFECT_CLASS}
         AND NOT EXISTS (
           SELECT 1 FROM "project_ratified_action_intent" s
            WHERE s."project_id" = i."project_id"
              AND s."effect_class" = i."effect_class"
              AND s."action"->'supersedes'->>'intentId' = i."id"::text)
         AND NOT ${criteriaDecisionRecorded('i')}
       ORDER BY i."created_at" DESC
       LIMIT 1`);
    const [row] = rows;
    return row ? { id: row.id, actionDigest: row.action_digest, seal: row.seal } : null;
  }

  /**
   * Every stated criterion as the rows hold it — the input both the seal and the response items
   * are taken over.
   *
   * One read for both, deliberately: the seal is `criteriaSemanticRevision` of these rows and the
   * response's `acceptanceCriteriaItems` is `acceptanceCriteriaItemsOf` of the same ones, so a
   * caller cannot be handed a digest of one moment beside a list from another.
   */
  private static async acceptanceDefinitions(
    tx: Prisma.TransactionClient,
    projectId: string,
  ) {
    return tx.projectAcceptanceCriterionDefinition.findMany({
      where: { projectId },
      orderBy: { ordinal: 'asc' },
      select: {
        id: true,
        ordinal: true,
        text: true,
        verificationMethod: true,
        completionCriterionOverrideReason: true,
        revision: true,
        contentHash: true,
        semanticRevision: true,
        semanticHash: true,
      },
    });
  }

  /**
   * ── THE KEY SIDE OF THE DECISION DOOR ──────────────────────────────────────────────────────
   *
   * What this project's owner is being asked to decide, with the key each answer needs in it.
   *
   * WHY THE READ IS ON THE SAME RAIL AS THE DOOR
   * --------------------------------------------
   * It hands out `commitToken`, and a commitToken is not a description of a proposal — it is the
   * ability to answer one. So "who may read this" is the same question as "who may decide this",
   * and it gets the same answer from the same predicate rather than a second one that could drift:
   * `refuseSessionAuthoredCriteriaDecision`, which `decideCriteriaChange` applies one method down.
   * A session that could read the keys would be a session that could decide, whatever the door
   * below it says, and the refusal would be a rule enforced at one door — which
   * `coordinator-authority.ts` §2 says is not a boundary.
   *
   * The refusal is not a claim that a session may not know a proposal is waiting. It may: the write
   * that filed one says so in its own response (`acceptanceCriteriaHold`), and
   * `readPendingCriteriaDecisions` derives the question without selecting a key. What a session may
   * not have is the means to answer, which is why the two reads are two functions.
   *
   * NOTHING IS WRITTEN HERE, INCLUDING BY THE REFUSAL. The read is derived from committed rows
   * every time it is asked, so there is no queue state for a refused read to have consumed.
   */
  async pendingCriteriaDecisions(
    ownerId: string,
    projectId: string,
    actingSessionId?: string,
    readerId = ownerId,
  ): Promise<OwnerPendingCriteriaDecisionQueue> {
    const refusal = refuseSessionAuthoredCriteriaDecision(actingSessionId);
    if (refusal) throw new ForbiddenException(refusal);
    // Before the derivation and not after: an unknown or another tenant's id is a 404 rather than
    // an empty queue, so this route cannot be used to learn which project ids exist by the
    // difference between two successful answers.
    await this.assertOwned(ownerId, projectId);
    const queue = await readPendingCriteriaDecisionsForOwner(
      this.prisma as unknown as Prisma.TransactionClient,
      ownerId,
      projectId,
    );
    // Decision 1A: a pending proposal with no translation in the owner's current language gets one queued as it
    // is read; one already tried in this language, failed or not, is left.
    if (queue.pending.length > 0) {
      const langs = await translationLanguages(this.prisma, readerId).catch((error: Error) => {
        this.logger.warn(`queueing proposal translations failed: ${error.message}`);
        return null;
      });
      for (const row of queue.pending) {
        if (langs && !translatedInto(row.translation, langs)) this.queueProposalTranslation(ownerId, projectId, row.intentId, langs, readerId !== ownerId);
        if (readerId !== ownerId) row.translation = translationInto(row.translation, langs?.owner) as typeof row.translation;
      }
    }
    return queue;
  }

  /**
   * Queue the translation of one criteria proposal's words into the owner's language
   * (sessions/card-translation.ts) while it is still a question. 0195 freezes the proposal itself, so the
   * translation is kept in project_criteria_change_translation beside it; the owner's pending criteria
   * decisions are then announced changed, as filing it was. Returns at once: true when it queued one.
   */
  queueProposalTranslation(ownerId: string, projectId: string, intentId: string, langs: TranslationLanguages, keepsEachLanguage = false): boolean {
    return queueOwnerCardTranslation({
      keepsEachLanguage,
      key: `criteria-change:${intentId}`,
      read: async () => {
        const db = this.prisma as unknown as Prisma.TransactionClient;
        const rows = await db.projectRatifiedActionIntent.findMany({
          where: { ownerId, projectId, effectClass: CRITERIA_WEAKENING_EFFECT_CLASS },
          select: { id: true, action: true },
        });
        const open = (await stillUnanswered(db, rows)).find((row) => row.id === intentId);
        if (!open) return null;
        const stored = await this.prisma.projectCriteriaChangeTranslation.findUnique({
          where: { intentId },
          select: { translation: true },
        });
        const proposed = (open.action as { request?: { proposed?: unknown } } | null)?.request?.proposed;
        return { source: { proposed }, fields: CRITERIA_CHANGE_FIELDS, translation: stored?.translation ?? null };
      },
      write: async (translation) => {
        const value = translation as unknown as Prisma.InputJsonValue;
        await this.prisma.projectCriteriaChangeTranslation.upsert({
          where: { intentId },
          create: { intentId, ownerId, translation: value },
          update: { translation: value },
        });
        return true;
      },
      published: () => this.realtime?.publishForUser(ownerId, RunEventType.PROJECT_CRITERIA_DECISIONS_CHANGED, projectId),
    }, langs);
  }

  /**
   * Queue the translation of a project's title and its criteria's text into the owner's language
   * (sessions/card-translation.ts, project-text-translation.ts), kept in project_text_translation with the digest of
   * the words it was made from. A stored one made from the words the project still has, in this language, is left
   * alone; one made from older words is replaced. Once written, the project is announced changed, as an edit of it
   * is, so the clients read the document again. Returns at once: true when it queued one.
   */
  queueProjectTextTranslation(ownerId: string, projectId: string, langs: TranslationLanguages, keepsEachLanguage = false): boolean {
    // What read() saw, so write() attaches the ids and the digest of exactly the words that were translated.
    let ids: string[] = [];
    let texts: string[] = [];
    let digest = '';
    return queueOwnerCardTranslation({
      keepsEachLanguage,
      key: `project-text:${projectId}`,
      read: async () => {
        const project = await this.prisma.project.findFirst({
          where: { id: projectId, ownerId },
          select: {
            title: true,
            acceptanceCriterionDefinitions: { orderBy: { ordinal: 'asc' }, select: { id: true, text: true } },
            textTranslation: { select: { translation: true } },
          },
        });
        if (!project) return null;
        const criteria = project.acceptanceCriterionDefinitions;
        ids = criteria.map((criterion) => criterion.id);
        texts = criteria.map((criterion) => criterion.text);
        digest = projectTextDigest(project.title, criteria);
        const stored = (project.textTranslation?.translation ?? null) as { sourceDigest?: unknown } | null;
        return {
          source: { title: project.title, criteria: texts.map((text) => ({ text })) },
          fields: PROJECT_TEXT_FIELDS,
          translation: stored?.sourceDigest === digest ? stored : null,
        };
      },
      write: async (translation) => {
        const translated = translation as { criteria?: Array<{ text?: string }> };
        const stored = {
          ...translation,
          ...(translated.criteria
            ? { criteria: translated.criteria.map((entry, at) => ({ id: ids[at], text: entry.text ?? texts[at] })) }
            : {}),
          sourceDigest: digest,
        } as StoredProjectTextTranslation;
        const value = stored as unknown as Prisma.InputJsonValue;
        await this.prisma.projectTextTranslation.upsert({
          where: { projectId },
          create: { projectId, ownerId, translation: value },
          update: { translation: value },
        });
        return true;
      },
      published: () => this.realtime?.publishForUser(ownerId, RunEventType.PROJECT_CHANGED, projectId),
    }, langs);
  }

  /**
   * ── THE DECISION DOOR ──────────────────────────────────────────────────────────────────────
   *
   * The account owner answering one held criteria proposal. `APPROVE` applies the edit that was
   * held, advances the seal and records the approval — carrying the owner's confirmation to the
   * new seal when it named the one the edit started from — all inside ONE transaction; `REJECT`
   * settles the proposal and touches no criterion.
   *
   * TWO KEYS, AND THEY BIND DIFFERENT THINGS
   * ----------------------------------------
   * `commitToken` binds WHAT is being decided: it is the proposal's own one-time secret, the
   * proposer never receives it (`criteriaUnchangedNotice` returns an address and nothing that
   * could act on one), and it is compared byte for byte. The owner credential the caller arrived
   * with binds WHO decided, and `refuseSessionAuthoredCriteriaDecision` is the whole of that rule.
   * Either one alone is not a decision: a token without the credential is the proposer answering
   * itself, and the credential without the token is an owner approving whatever happens to be
   * pending, which is not the same as approving what they read.
   *
   * `baseSeal` is a THIRD binding and is not a key. It binds WHEN — the version of the standard
   * set the answer was composed against — so its refusal is its own code. A caller that holds both
   * keys and answers a card rendered against a ruler that has since moved has done nothing wrong;
   * it has answered a stale question, and the answer to that is "read it again", not "you may not".
   *
   * THE ORDER IS FIXED: credential, key, already-settled, seal
   * ---------------------------------------------------------
   * The same order `confirmStandardSet` refuses in, for the same reason: answer "do you have any
   * standing to ask this" before "is what you are asking about still there". A caller with no
   * standing must not be able to learn, from the shape of the refusal, whether a given proposal
   * exists or how it was settled.
   *
   * NOTHING IS WRITTEN BY ANY REFUSAL. Every one of them is raised before the first write, and the
   * three that are raised inside the transaction abort it, so "refused" and "no effective row" are
   * the same fact rather than two that have to be kept in step.
   */
  async decideCriteriaChange(
    ownerId: string,
    projectId: string,
    intentId: string,
    dto: DecideCriteriaChangeDto,
    actingSessionId?: string,
    actorId = ownerId,
  ): Promise<CriteriaDecisionResult> {
    // (1) THE CREDENTIAL. In the service and not at a controller, so the runner door, the user
    // door and a direct call all meet it — `coordinator-authority.ts` §2.
    const refusal = refuseSessionAuthoredCriteriaDecision(actingSessionId);
    if (refusal) throw new ForbiddenException(refusal);
    await assertInCharge(this.prisma, ownerId, actorId, { projectId });

    // (2) THE KEY, as a shape. Restated here rather than left to the DTO's validators for the
    // reason above: a direct caller has no pipe in front of it, and "the token was missing" has
    // to be one typed answer wherever the call came from rather than a class-validator sentence
    // on one door and an undefined comparison on another.
    const commitToken = typeof dto?.commitToken === 'string' ? dto.commitToken.trim() : '';
    if (!ProjectsService.COMMIT_TOKEN_PATTERN.test(commitToken)) {
      throw new BadRequestException({
        code: 'PROJECT_CRITERIA_DECISION_KEY_MISSING',
        message:
          'This decision carried no usable commitToken. The token is the proposal’s own one-time '
          + 'key and it says WHICH held edit is being answered — without it the request is “apply '
          + 'whatever is pending”, which is not something anybody read. Read the proposal again '
          + 'and send the token beside the decision. Nothing was written.',
      });
    }
    const decision = dto?.decision as CriteriaDecision;
    if (!CRITERIA_DECISIONS.includes(decision)) {
      throw new BadRequestException(
        `decision must be one of ${CRITERIA_DECISIONS.join(', ')}`,
      );
    }
    const baseSeal = typeof dto?.baseSeal === 'string' ? dto.baseSeal.trim().toLowerCase() : '';
    const note = dto?.note?.trim() ? dto.note.trim() : null;

    const decided = await withTransactionRetry(this.prisma, async (tx) => {
      // The project row, under the same lock and in the same order as every other writer of this
      // project's definitions — `projects.update` takes it at rank 40 before touching them.
      const [locked] = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT p."id" FROM "project" p
         WHERE p."id" = ${projectId}::uuid AND p."owner_id" = ${ownerId}::uuid
         FOR NO KEY UPDATE`);
      if (!locked) throw new NotFoundException('project not found');

      const intent = await tx.projectRatifiedActionIntent.findFirst({
        where: {
          id: intentId,
          projectId,
          ownerId,
          effectClass: CRITERIA_WEAKENING_EFFECT_CLASS,
        },
        select: {
          id: true, commitToken: true, contractDigest: true, action: true,
          // Read for authorship and for nothing else: who ASKED for this version.
          principalType: true, principalId: true,
        },
      });
      // A 404 and not a refusal: an id that names no proposal OF THIS PROJECT is an address that
      // does not resolve, and answering anything else would let a caller enumerate other tenants'
      // proposals by the difference between two error bodies.
      if (!intent) throw new NotFoundException('no such criteria proposal on this project');

      // (3) THE KEY, as a fact. Byte for byte against the row.
      if (intent.commitToken !== commitToken) {
        throw new ForbiddenException({
          code: 'PROJECT_CRITERIA_DECISION_TOKEN_INVALID',
          message:
            'That commitToken is not this proposal’s. The token binds a decision to the exact edit '
            + 'it answers, so one that does not match is either a different proposal’s key or a '
            + 'guess — and neither is an approval of what is actually pending here. Nothing was '
            + 'written; read the proposal again and answer it with its own token.',
        });
      }

      // (4) ALREADY SETTLED. One row, one predicate, both outcomes: `project_criteria_decision`
      // is keyed by the intent, so "has this been answered" needs no case analysis — and the
      // primary key is also the backstop for two requests that get past this read at once.
      //
      // The two codes this door refuses with are IMPORTED from `criteria-pending-decisions.ts`
      // rather than spelled here, and that is the same rule as the predicate above: the derived
      // read tells a reader which proposals could be decided and, when one could not, which
      // refusal it would meet. A promise made in one spelling against a refusal given in another
      // is a drift nobody sees until a card lights a button this door turns down.
      const settled = await tx.projectCriteriaDecision.findUnique({
        where: { intentId },
        select: { decision: true, decidedAt: true },
      });
      if (settled) {
        throw new ConflictException({
          code: CRITERIA_DECISION_ALREADY_SETTLED,
          settledAs: settled.decision,
          decidedAt: settled.decidedAt.toISOString(),
          message:
            `This proposal was already settled as ${settled.decision}. A proposal gets one answer: `
            + 'the first one is the decision, and a second would either re-apply an edit that is '
            + 'already in force or quietly overwrite an answer somebody gave. Nothing was written '
            + 'by this request. If the criteria should change again, edit them — a new edit that '
            + 'loosens the ruler files a new proposal of its own.',
        });
      }

      // (5) THE SEAL. Read under the lock, off the rows themselves.
      const before = await ProjectsService.acceptanceDefinitions(tx, projectId);
      const currentSeal = standardSetVersion(criteriaFromDefinitions(before)).digest;
      const action = intent.action as unknown as CriteriaWeakeningAction;
      const proposalSeal = action?.baseline?.seal ?? '';
      // Two comparisons, ONE rule: the ruler that stands has to be the ruler this decision is
      // about. The caller's `baseSeal` says which version was in front of whoever answered; the
      // proposal's own `baseline.seal` says which version it was composed against. Checking only
      // the first would let a freshly-rendered card approve a proposal written against an older
      // set — which would silently undo whatever tightening landed in between, and that is exactly
      // the walk this whole arrangement exists to forbid.
      if (currentSeal !== baseSeal || currentSeal !== proposalSeal) {
        throw new ConflictException({
          code: CRITERIA_DECISION_BASE_SEAL_MOVED,
          currentSeal,
          proposalSeal,
          message:
            'The acceptance criteria moved after this proposal was composed or after the decision '
            + 'was read. A decision names the version of the standard set it was given against, '
            + 'because applying an edit written for an older set would take back whatever was '
            + 'stated in the meantime. Nothing was written and the proposal is still pending. Read '
            + 'the criteria again; if the change is still wanted against the set that stands now, '
            + 'make it again and answer the proposal that files.',
        });
      }

      // ── THE DIFF, TAKEN BEFORE ANYTHING IS APPLIED ───────────────────────────────────────────
      // Not a sixth gate — the numbered steps above are the refusals, and this refuses nothing.
      // It is the last moment the words a
      // rewrite REPLACES exist anywhere: `replaceAcceptanceDefinitions` below overwrites them,
      // the proposal states only what it asks for, and the sealed baseline holds hashes. Off
      // `before` — the definitions this transaction has already read for the seal — so the
      // snapshot costs no second read and is taken from the very rows the seal was compared
      // against. The same call the pending card was drawn from, so the receipt and the question
      // are one comparison rather than two that could disagree.
      const diffSnapshot = criteriaProposalDiff(
        action.request.proposed, criteriaFromDefinitions(before),
      );

      // ── APPROVE: apply, re-read the seal, record — all three or none of them ─────────────────
      let resultingSeal = currentSeal;
      if (decision === 'APPROVE') {
        // The proposal is replayed through the ordinary write path rather than a second one. What
        // makes it land where the original write did not is only that the owner answered: the
        // classification is not consulted here, because it already was, and its answer is what
        // filed this proposal in the first place.
        const edit = await ProjectsService.resolveAcceptanceEdit(
          tx,
          projectId,
          action.request.proposed.map((criterion) => ({
            ...(criterion.id === null ? {} : { id: criterion.id }),
            text: criterion.text,
            verificationMethod: criterion.verificationMethod,
            ...(criterion.completionCriterionOverrideReason === null
              ? {}
              : { completionCriterionOverrideReason: criterion.completionCriterionOverrideReason }),
            // A proposal states every criterion's mode: CONFIRMATION when it carries the field,
            // TASKS when it does not (a proposal filed before 0545 knew no other mode).
            satisfiedBy: criterion.satisfiedBy ?? 'TASKS',
          })),
        );
        await ProjectsService.replaceAcceptanceDefinitions(
          tx, projectId, ownerId, edit,
          // The PROPOSER, not the owner who answered. An approval permits a version somebody else
          // composed, and the question authorship exists to answer is who WROTE the criterion, not
          // who let it through. `principalType` is `AGENT` exactly when a session made the ask and
          // `OWNER` when the request carried no session at all, so this reproduces on the held path
          // the same answer the applied path records directly.
          intent.principalType === 'AGENT' ? intent.principalId : null,
        );
        // READ BACK, never recomputed in TypeScript: `content_hash` and `revision` are written by
        // the definition's BEFORE trigger out of the assertion AND its verification method, and
        // the hash this service computes elsewhere covers the assertion alone. A `resultingSeal`
        // calculated here would be a second recipe, and the one that disagrees.
        const resultingCriteria = criteriaFromDefinitions(
          await ProjectsService.acceptanceDefinitions(tx, projectId),
        );
        const resulting = standardSetVersion(resultingCriteria);
        resultingSeal = resulting.digest;

        // THE CONFIRMATION MOVES WITH THE EDIT — when, and only when, it named the set this answer
        // started from. A confirmation stops counting once the criteria move so that nobody is on
        // record approving words they never saw (`criteria-seal-additive.pg.spec.ts`). An edit
        // answered HERE is not that: this door takes the confirmation door's credential rule, the
        // token says which edit was read, and the seal check above says it was read against the
        // set that stands. An owner who confirmed that set and has just approved this change has
        // had every word of the result in front of them, so asking them to confirm it again asks
        // nothing new (2026-09-27: every approval on one project was followed by that second
        // press, one of them eight seconds later). Everything else is still asked: a set nobody
        // has confirmed — confirming is also what starts a project, which an approval must not do
        // — and one an unheld edit already moved past its confirmation, whose words this approval
        // never showed anybody. In this transaction, so no read sees the new criteria without it.
        const confirmed = await tx.projectStandardSetConfirmation.findFirst({
          where: { projectId },
          orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
          select: { criteriaDigest: true },
        });
        if (confirmed?.criteriaDigest === currentSeal) {
          await tx.projectStandardSetConfirmation.create({
            data: {
              ...(await ProjectAcceptanceService.confirmationWords(tx, projectId, resultingCriteria)),
              projectId,
              ownerId,
              confirmedById: actorId,
              criteriaDigest: resulting.digest,
              criteriaMaterial: resulting.material as unknown as Prisma.InputJsonValue,
            },
          });
        }
      }

      const row = await tx.projectCriteriaDecision.create({
        data: {
          intentId,
          projectId,
          ownerId,
          decision,
          // The credentialed actor. In a personal account the same row as `ownerId`, stored
          // separately because it records WHO answered rather than whose project it is.
          decidedById: actorId,
          baseSeal: currentSeal,
          resultingSeal,
          note,
          // On BOTH answers. A refusal's snapshot is what the words that were turned down would
          // have done to the ruler standing at the time — the only record of what was refused,
          // and the one a reader asking "what did we decide not to do" has nothing else to go on.
          diffSnapshot: diffSnapshot as unknown as Prisma.InputJsonValue,
        },
        select: { decision: true, decidedAt: true, decidedById: true, baseSeal: true, resultingSeal: true },
      });

      if (decision === 'APPROVE') {
        // 0195's own table, so that its two-phase machine is self-consistent on the proposals this
        // door commits: the intent has a commit row, and its primary key refuses a second one even
        // if this whole method were somehow reached twice. `budgetCharge` is 0 for the reason the
        // proposal carried 0 — the 24-hour ratified-action budget sums these rows, and moving a
        // criteria decision into that sum would spend an allowance that is about something else.
        await tx.projectRatifiedActionCommit.create({
          data: {
            intentId,
            projectId,
            ownerId,
            contractDigest: intent.contractDigest,
            budgetCharge: 0,
          },
        });
      }

      return {
        row,
        definitions: await ProjectsService.acceptanceDefinitions(tx, projectId),
        proposer: { type: intent.principalType, id: intent.principalId },
      };
    }, loggedRetry(this.logger, 'projects.decideCriteriaChange'));

    // The answered proposal leaves the owner's pending read on every client, not only the one that
    // answered it: the same nudge the hold sent, saying as little.
    this.realtime?.publishForUser(
      ownerId, RunEventType.PROJECT_CRITERIA_DECISIONS_CHANGED, projectId,
    );
    this.push?.scheduleBadgeSync(ownerId);

    // After the commit, and outside it, for `confirmStandardSet`'s reason: the projection reads
    // committed rows, it decides nothing about whether this decision was allowed, and a projection
    // that could not be recomputed must not undo a decision that was. Only for an APPROVE — a
    // REJECT moved no criterion, so there is nothing whose projection could have changed.
    if (decided.row.decision === 'APPROVE') await this.reprojectProjectStatus(ownerId, projectId);
    // An approved edit may have reworded or deleted a criterion some task's unanswered evidence is
    // bound to: those revisions are told to whoever can file them again, after the commit.
    if (decided.row.decision === 'APPROVE') await this.tellUndecidableEvidenceOfProject(ownerId, projectId);

    // After the commit too: the session that asked for this change is waiting on the answer, and
    // what to tell it is settled now (`criteria-decision-reply.ts`). A reply that could not be sent
    // must not report a recorded decision as a failed one, so a fault is said on the reply instead.
    const reply = await this.replyToCriteriaProposer(ownerId, projectId, intentId)
      .catch((e: unknown): CriteriaDecisionReply | null => {
        this.logger.error(`criteria decision ${intentId}: the reply to its proposer failed: ${
          (e as { message?: string })?.message ?? String(e)}`);
        return decided.proposer.type === 'AGENT'
          ? { channel: 'NOT_SENT', sessionId: decided.proposer.id, reason: 'DELIVERY_FAILED' }
          : null;
      });

    return {
      intentId,
      decision: decided.row.decision as CriteriaDecision,
      decidedAt: decided.row.decidedAt,
      decidedById: decided.row.decidedById,
      baseSeal: decided.row.baseSeal,
      resultingSeal: decided.row.resultingSeal,
      applied: decided.row.decision === 'APPROVE',
      acceptanceCriteriaItems: acceptanceCriteriaItemsOf(decided.definitions),
      // The second consequence of an APPROVE, handed back on the same response so the caller sees
      // it rather than discovering it: the seal moved, so the confirmation either moved with it —
      // the owner had confirmed the set this answer started from — or still names the old one, is
      // STALE, and the project has stopped projecting DONE. That is not an extra; it is the half of
      // this decision the caller did not ask for.
      confirmation: await this.acceptance.standardSetConfirmation(ownerId, projectId),
      reply,
    };
  }

  /**
   * After a criteria edit committed (`replaceAcceptanceDefinitions`): every unsettled task of the
   * project that declares one of its criteria and whose latest revision is unanswered goes through
   * the shared undecidable path (`tellEvidenceUndecidable`), which says nothing about a revision
   * that is still decidable and nothing twice about one whose standard it has already said. So a
   * rewording, a deletion and an edit that touched neither all take the same call.
   *
   * Never raised: the edit committed, and a lost notice leaves the owner's read as it was.
   */
  private async tellUndecidableEvidenceOfProject(ownerId: string, projectId: string): Promise<void> {
    if (!this.sessions) return;
    try {
      const tasks = await this.prisma.task.findMany({
        where: {
          ownerId,
          projectId,
          // A declaration, live or deleted (`heldToProjectCriterion`): the tasks a criteria edit can reach.
          criterionRevision: { not: null },
          completionCriterion: 'EVIDENCE_JUDGMENT',
          status: { in: [TaskStatus.OPEN, TaskStatus.IN_PROGRESS] },
          completionEvidence: { some: {} },
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      for (const task of tasks) {
        await tellEvidenceUndecidable(this.prisma, this.sessions, {
          ownerId, taskId: task.id, cause: { kind: 'CRITERIA_CHANGED' },
        });
      }
    } catch (error) {
      this.logger.warn(`undecidable evidence of project ${projectId} was not told after its criteria changed: `
        + `${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Send the answer to one decided criteria proposal back to the session that filed it — once per
   * proposal however many times it is processed (`criteria-decision-reply.ts` §2). The decision
   * door calls it after its commit; calling it again reports the reply already sent.
   *
   * Null when nobody was waiting: the owner filed the edit, or the proposal is not decided. Also
   * null from a service constructed by hand without a session service, which has no way to send.
   */
  async replyToCriteriaProposer(
    ownerId: string,
    projectId: string,
    intentId: string,
  ): Promise<CriteriaDecisionReply | null> {
    if (!this.sessions) return null;
    return sendCriteriaDecisionReply(this.prisma, this.sessions, ownerId, projectId, intentId);
  }

  /**
   * `coordinator` is a SERVER-DERIVED argument, never a field of `CreateProjectDto`: the only
   * caller that passes one is `createInSession`, which resolved it from the session the request
   * came from. Putting it on the DTO would let any caller name any session and any workspace on a
   * project it is creating — which is to say claim a conversation it does not own as this
   * project’s coordinator, and point it into a workspace it was never given.
   *
   * `credential` is the user door's: a personal access token does not choose the integration line
   * either, nor how far the coordinator may act or who it is (docs/personal-access-token-design.md
   * §5.1), and is refused before anything is written.
   */
  async create(
    ownerId: string,
    dto: CreateProjectDto,
    coordinator?: ProjectCoordinatorSeed,
    principal: ProjectCreatePrincipal = { type: 'SYSTEM', id: ownerId },
    credential?: AuthCredential,
    spinoff?: ProjectSpinoffProvenance,
  ) {
    if (!dto.title) throw new BadRequestException('title is required');
    refuseOwnerFieldsToToken(credential, { integration: dto.integration, ...ProjectsService.governanceFields(dto) });
    // An Automatic off is refused; an on is accepted and writes nothing (`project-always-automatic.ts`).
    refuseAutomaticOff(dto);
    ProjectsService.assertOneAcceptanceAuthoringShape(dto);
    const structuredCriteria = dto.acceptanceCriteriaItems === undefined
      ? undefined
      : ProjectsService.normalizeAcceptanceItems(dto.acceptanceCriteriaItems);
    try {
      // `await` inside the `try`, not a returned promise: a returned one rejects in the caller,
      // where the catch below cannot see it.
      const writeProject = async (client: PrismaService | Prisma.TransactionClient) => {
        const created = await client.project.create({
          data: {
            title: dto.title,
            ownerId,
            visibility: await newWorkVisibility(client, ownerId, principal.type === 'OWNER' ? principal.id : principal.personId ?? coordinator?.personId, coordinator?.sessionId ?? spinoff?.originSessionId ?? principal.sessionId),
            requestedById: principal.type === 'OWNER' ? principal.id : principal.personId ?? coordinator?.personId,
            goal: ProjectsService.blankToNull(dto.goal),
            instructions: ProjectsService.blankToNull(dto.instructions),
            ...(dto.maxConcurrentTasks !== undefined
              ? { maxConcurrentTasks: dto.maxConcurrentTasks }
              : {}),
            ...(dto.sessionBudgetPerDay !== undefined
              ? { sessionBudgetPerDay: dto.sessionBudgetPerDay }
              : {}),
            // The control loop's row, created with the project so that "has a runtime row" is never
            // a question a later reader has to answer with a fallback.
            //
            // `coordinatorIdentityLandingId` is the landing the membership below was derived FROM,
            // written in the same insert as the membership itself. Nobody has CHOSEN a coordinator
            // here — the agent seated is the one whose session recorded the project — so the source
            // stays DERIVED (the column default) and this project's identity remains correctable if
            // its landing later moves (migration 0113, validation 04R). Recording the baseline is
            // what lets migration 0114 tell that later move apart from an owner's explicit choice.
            runtime: {
              create: coordinator
                ? { coordinatorIdentityLandingId: coordinator.workspaceId }
                : {},
            },
            ...(spinoff
              ? {
                  createdByApprovalId: spinoff.createdByApprovalId,
                  originSessionId: spinoff.originSessionId,
                }
              : {}),
            // Both columns in the SAME insert as the project itself, which is the whole of
            // "bound atomically": one statement, so there is no instant in which the project exists
            // pointing at no conversation, and no failure in which the row lands and the binding
            // does not. A second write would have both.
            ...(coordinator
              ? {
                  coordinatorSessionId: coordinator.sessionId,
                  coordinatorWorkspaceId: coordinator.workspaceId,
                  // And the identity behind that conversation, in the same insert. The agent running
                  // the session that recorded this project is the agent coordinating it — the same
                  // fact the two columns above state about the CONVERSATION, stated about WHO. It is
                  // what survives every later rotation of that conversation, so a project planned in
                  // a session does not lose its coordinator the first time the session is replaced.
                  members: {
                    create: { agentId: coordinator.workspaceId, role: ProjectRole.COORDINATOR },
                  },
                }
              : {}),
          },
          include: {
            ...COORDINATION_INCLUDE,
            acceptanceCriterionDefinitions: ACCEPTANCE_DEFINITIONS_INCLUDE,
          },
        });
        let finalProject = created;

        if (structuredCriteria !== undefined) {
          // In the same transaction as the project row, so no project can commit half-authored.
          // Always applied and never held: a project stating its criteria for the first time has
          // no earlier ruler to have loosened, so `resolveAcceptanceEdit` classifies every one of
          // these ADDITIVE.
          await ProjectsService.replaceAcceptanceDefinitions(
            client,
            created.id,
            ownerId,
            await ProjectsService.resolveAcceptanceEdit(
              client,
              created.id,
              dto.acceptanceCriteriaItems ?? [],
            ),
            // The conversation this project was recorded from, when there was one. `coordinator`
            // and `spinoff` are server-derived from the authenticated session context, so
            // authorship cannot be claimed for a session the caller merely names.
            coordinator?.sessionId ?? spinoff?.originSessionId ?? null,
          );
          finalProject = await client.project.findUniqueOrThrow({
            where: { id: created.id },
            include: {
              ...COORDINATION_INCLUDE,
              acceptanceCriterionDefinitions: ACCEPTANCE_DEFINITIONS_INCLUDE,
            },
          });
        }

        return { project: finalProject };
      };
      // Promoting an existing conversation changes two facts that must never split: the Project
      // points at this Session, and this Session's title becomes managed by that Project. Lock/write
      // the Session first (rank 30), then insert the new Project (rank 40). A unique conflict or any
      // other insert failure rolls the title change back with it, so a failed project_create cannot
      // leave the conversation renamed.
      const createdResult = coordinator
        ? await withTransactionRetry(this.prisma, async (tx) => {
            // The Project INSERT below re-checks its owner/workspace foreign keys. Take those
            // exact key-share locks before the Session row, preserving the global 12 → 15 → 30 →
            // 40 order instead of discovering a lower-ranked parent after promotion has started.
            await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
              SELECT "id" FROM "account"
               WHERE "id" = ${ownerId}::uuid
               FOR KEY SHARE`);
            const landing = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
              SELECT "id" FROM "workspace"
               WHERE "id" = ${coordinator.workspaceId}::uuid
                 AND "owner_id" = ${ownerId}::uuid
                 AND "deleted_at" IS NULL
                 AND "system_purpose" IS NULL
                 AND "enabled" = TRUE
               FOR SHARE`);
            if (landing.length === 0) {
              throw new ForbiddenException(ProjectsService.NO_SESSION_COORDINATOR);
            }
            const renamed = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
              UPDATE "session"
                 SET "title_before_project_management" =
                       CASE WHEN "title_managed_by_project"
                            THEN "title_before_project_management"
                            ELSE COALESCE("title_before_project_management", "title") END,
                     "title" = ${coordinatorSessionTitle(dto.title)},
                     "title_managed_by_project" = TRUE,
                     -- A coordinator no longer counts toward the workspace default (0670).
                     "opened_by" = 'COORDINATOR',
                     "updated_at" = CURRENT_TIMESTAMP
               WHERE "id" = ${coordinator.sessionId}::uuid
                 AND "owner_id" = ${ownerId}::uuid
                 AND "workspace_id" = ${coordinator.workspaceId}::uuid
                 AND "deleted_at" IS NULL
              RETURNING "id"`);
            // `coordinatorFromSession` already checked this row. Re-check inside the transaction
            // because deletion or relocation between that read and this write must not create a
            // project pointing at context that is no longer usable.
            if (renamed.length === 0) {
              throw new ForbiddenException(ProjectsService.NO_SESSION_COORDINATOR);
            }
            return writeProject(tx);
          }, loggedRetry(this.logger, 'projects.create'))
        : structuredCriteria !== undefined
          ? await withTransactionRetry(
              this.prisma,
              (tx) => writeProject(tx),
              loggedRetry(this.logger, 'projects.create'),
            )
          : await writeProject(this.prisma);
      if (coordinator) this.sessions?.announceProjectSessionChanged?.(coordinator.sessionId);
      // The line, when the request chose one (L1). After the project row rather than inside its
      // insert: the binding it writes is a row in another table under another lock (rank 55 after
      // the project's 40), and the project is a complete, usable record without it — a repository
      // the server cannot name is a 409 about the LINE, not a project that failed to be created.
      if (dto.integration) {
        await this.configureIntegration(ownerId, createdResult.project.id, dto.integration);
      }
      return withAcceptanceDefinitions(withCoordination(createdResult.project));
    } catch (e) {
      // One insert, and exactly one unique index it can violate — `coordinator_session_id`, and
      // only when a coordinator was seeded (`id` is a server-generated uuid v7). The rows nested
      // above add none: both are keyed by the project id this insert is generating, so nothing
      // else can already hold them. So P2002 here means one thing, and it is a 409 rather than the
      // 500 an unhandled Prisma error becomes:
      // "a session coordinates at most one project" is a rule the caller can act on.
      //
      // There is nothing half-written to clean up. A rejected INSERT writes no row, so the project
      // this conflict is about does not exist — which is what makes the report safe to act on.
      if (coordinator && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: 'ALREADY_COORDINATING',
          message: ProjectsService.ALREADY_COORDINATING,
        });
      }
      throw e;
    }
  }

  /**
   * A project recorded by an agent from inside a session, which is where a project usually gets
   * recorded now that `project_create` reaches a runner.
   *
   * THAT session becomes the project's coordinator, and its workspace the workspace of record.
   * The conversation in which a body of work was planned is the conversation about that body of
   * work — so coming back to the project comes back to the reasoning, and `coordinator` hands the
   * session back instead of opening a second one that knows none of it. Recording only the
   * workspace was the near miss: the project was openable, but opening it started a stranger in
   * the right room.
   *
   * Neither half is client-controlled: both are read off the session row this request came from,
   * under this owner and this runner — see `coordinatorFromSession`.
   *
   * Headless `project_create` (a cron bridge, no session) keeps calling `create` and keeps getting
   * a project bound to nothing, which is the truthful answer: no session, nothing to inherit.
   * `coordinator` opens one for it the way it always has.
   */
  async createInSession(
    ownerId: string,
    runnerId: string,
    sessionId: string,
    dto: CreateProjectDto,
  ) {
    // Same door rule as the update path for the line (L5), and stricter for the merge check: a
    // card has to name the project it changes, and this one is being created by the request that
    // would carry it. Checked before anything is written, so a refused request leaves no project
    // behind for the caller to wonder about.
    ProjectsService.assertIntegrationIsNotWrittenFromASession(dto, sessionId);
    const seed = await this.coordinatorFromSession(ownerId, runnerId, sessionId);
    const principal = { type: 'RUNNER', id: runnerId } as const;
    let project: Awaited<ReturnType<ProjectsService['create']>>;
    try {
      project = await this.create(ownerId, dto, seed, principal);
    } catch (e) {
      if (!ProjectsService.isAlreadyCoordinating(e)) throw e;
      throw await this.alreadyCoordinatingRefusal(ownerId, seed.sessionId, dto);
    }
    return {
      // `project_create` runs inside the turn that is being promoted. A prompt attached to a
      // later claim cannot reach backwards into that turn, while rewriting Session.prompt would
      // falsify the conversation's opening and established runtimes would not re-read it anyway.
      // Returning the transition instruction makes it part of this tool result — and therefore
      // the current provider transcript — while runner inbox delivery supplies the same standing
      // context again on later messages, including warm and reclaimed runtimes.
      coordinatorInstructions: buildCoordinatorInstructions(
        project.title,
        project.id,
        // Read on its own rather than with the project, whose payload is returned as it is.
        modelRoutingEnabled(await this.prisma.user.findUnique({
          where: { id: seed.personId ?? ownerId },
          select: { preferences: true },
        })),
        false,
        false,
        projectFolderNotGit(await this.prisma.project.findUnique({
          where: { id: project.id }, select: PROJECT_FOLDER_SELECT,
        })),
      ),
      // Keep the transition first in the serialized tool result. Project payloads can contain long
      // acceptance definitions, and the role change is what the currently-running turn must see.
      ...project,
    };
  }

  /**
   * Spin off a new project with a fresh coordinator session (`project_create` with
   * `newCoordinator: true`), without rebinding or renaming the calling session and without
   * requiring Session Orchestration.
   *
   * Authority comes from a server-verified, human-decided `orbit_project_create` confirmation card
   * (`approvalId`, `decidedById != null`, same session, canonical payload match). One-shot judgment
   * sessions (`dispatchOrigin = 'PROJECT_COORDINATOR'`) are refused 403. The new coordinator opens
   * in the calling session's workspace anchored to its engine/provider/model, with
   * `parentSessionId: null`, and the response is `get()` (with `coordinatorSessionId` and no
   * `coordinatorInstructions`) so the calling session is never told it was promoted.
   */
  async createWithNewCoordinator(
    ownerId: string,
    runnerId: string,
    sessionId: string,
    dto: CreateProjectDto,
  ) {
    ProjectsService.assertIntegrationIsNotWrittenFromASession(dto, sessionId);
    if (dto.brief !== undefined && dto.brief.length > MAX_PROJECT_BRIEF_CHARS) {
      throw new BadRequestException(`brief must be at most ${MAX_PROJECT_BRIEF_CHARS} characters`);
    }
    const seed = await this.coordinatorFromSession(ownerId, runnerId, sessionId);
    const judgmentRefusal = refuseJudgmentProjectSpinoff(authorityPrincipal(seed.dispatchOrigin));
    if (judgmentRefusal) throw new ForbiddenException(judgmentRefusal);
    const verified = await verifyProjectSpinoffApproval(this.prisma, {
      ownerId,
      sessionId: seed.sessionId,
      approvalId: dto.approvalId,
      dto,
    });
    const createdByApprovalId = verified.approvalId;
    const findStampedProject = () => this.prisma.project.findUnique({
      where: { createdByApprovalId },
      select: { id: true, coordinatorSessionId: true },
    });
    let project = await findStampedProject();
    if (!project) {
      try {
        project = await this.create(ownerId, dto, undefined, { type: 'RUNNER', id: runnerId, personId: seed.personId }, undefined,
          { createdByApprovalId, originSessionId: seed.sessionId });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
        project = await findStampedProject();
        if (!project) throw error;
      }
    }
    if (!project.coordinatorSessionId) {
      await this.coordinator(ownerId, project.id, seed.workspaceId, 'open', undefined, undefined, undefined, {
        anchor: () => sessionAnchor(this.prisma, ownerId, seed.sessionId, ANCHOR_ROLE.origin, true),
        brief: dto.brief,
      });
    }
    return this.get(ownerId, project.id);
  }

  /**
   * Record a project and open its coordinator in a NAMED workspace.
   *
   * The door for "this project is coordinated in W" — and it is one door rather than two because
   * the two facts cannot be separated: `rebindCoordinator` refuses to record a landing beside a
   * null session pointer, since `coordinatorStatus` folds that pair to `TRASHED` and would tell a
   * project that never had a coordinator that one of its conversations had been deleted. Naming a
   * workspace therefore OPENS the conversation, and both columns are written together by
   * `coordinator`'s own compare-and-swap.
   *
   * TWO WRITES, in this order, and the order is the whole of the failure design. Creating the
   * session first and the project second would leave a live conversation in a workspace no project
   * points at when the second write fails — the leak `coordinator` keeps a whole discard path to
   * avoid. This way a failed open leaves an ordinary coordinator-less project: visible, openable
   * from the card's own workspace picker, and reported with the reason rather than silently
   * half-built. Nothing here is swallowed.
   *
   * Re-read rather than folded from what was sent: binding the coordinator also seats the
   * project's COORDINATOR membership (`project_coordinator_companions_bind`), so a response built
   * from the create's own return would name a coordinator agent of `null` for a project that has
   * one.
   */
  async createInWorkspace(
    ownerId: string,
    dto: CreateProjectDto,
    workspaceId: string,
    principal: ProjectCreatePrincipal = { type: 'SYSTEM', id: ownerId },
    /** The session that proved the caller may name a workspace, when one did. Its presence is what
     *  makes an integration choice in the same request this session's rather than the owner's. */
    actingSessionId?: string,
    /** The user door's credential, handed to `create`, which refuses a token's integration choice. */
    credential?: AuthCredential,
  ) {
    ProjectsService.assertIntegrationIsNotWrittenFromASession(dto, actingSessionId);
    if (principal.type !== 'OWNER') principal = { ...principal, personId: await askerInSession(this.prisma, actingSessionId), sessionId: actingSessionId };
    const project = await this.create(ownerId, dto, undefined, principal, credential);
    await this.coordinator(ownerId, project.id, workspaceId);
    return this.get(ownerId, project.id);
  }

  /**
   * ALREADY_COORDINATING as the acting session receives it: which project it is bound to, and the
   * whole recovery chain for the project it could not record (docs/recovery-contract.md §9).
   *
   * The rule stays: a session coordinates at most one project. What the caller is owed beside it
   * is what it needs to act without guessing. `coordinatingProject` is the binding it keeps, by
   * public id and title, so it can reconcile first: the answer to an earlier create may have been
   * lost, and a project it already recorded is not a second one. (A repeat the receipts can prove
   * is answered by `RunnerProjectsController` before this reaches the caller.) A project that
   * really is a second one is the user's to open somewhere else, so the recovery block says a
   * person confirms first, and `childSessionPrompt` is the self-contained first prompt of the child
   * session that records it: once the user agrees, `session_create` with that prompt, and the
   * child's own `project_create` makes the child the new project's coordinator, with
   * `parentSessionId` keeping where it came from. Without `session_create` the same prompt is the
   * manual fallback.
   *
   * Nothing is opened here any more. Opening a conversation on the caller's behalf, unasked, was
   * the earlier answer; it spent a session nobody agreed to and kept no link to the one that
   * planned the work.
   */
  private async alreadyCoordinatingRefusal(
    ownerId: string,
    sessionId: string,
    dto: CreateProjectDto,
  ): Promise<ConflictException> {
    const current = await this.prisma.project.findFirst({
      where: { ownerId, coordinatorSessionId: sessionId },
      select: { id: true, title: true },
    });
    const sessionPublicId = uuidToBase62(sessionId);
    const coordinatingProject = current
      ? { id: uuidToBase62(current.id), title: current.title }
      : null;
    const childSessionPrompt = current
      ? buildChildCoordinatorPrompt(dto, { sessionId, projectId: current.id, projectTitle: current.title })
      : null;
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: 'ALREADY_COORDINATING',
      message: current
        ? `this session already coordinates project “${current.title}” (id: ${coordinatingProject!.id}), and a `
          + 'session coordinates at most one. If that is the project you were creating, it is already recorded. '
          + 'Otherwise ask the user first; if they agree, call session_create once with childSessionPrompt as its '
          + 'prompt (the child records the project and becomes its coordinator) and do not follow it with '
          + 'session_send. Without session_create, the user starts a new session in this workspace and sends '
          + 'childSessionPrompt as its first message.'
        : ProjectsService.ALREADY_COORDINATING,
      requiredAction: 'CREATE_PROJECT_IN_CHILD_SESSION',
      sessionId: sessionPublicId,
      coordinatingProject,
      childSessionPrompt,
      recovery: {
        effect: 'NONE',
        retryPolicy: 'NEVER',
        actionCode: 'CREATE_PROJECT_IN_CHILD_SESSION',
        actor: 'CALLER',
        userConfirmation: 'REQUIRED',
        resources: [
          ...(coordinatingProject ? [{ type: 'PROJECT', id: coordinatingProject.id }] : []),
          { type: 'SESSION', id: sessionPublicId },
        ],
      },
    });
  }

  /**
   * The one refusal `create` raises that `createInSession` can answer by itself.
   *
   * Read off the machine `code` rather than the message: a 409 from this service is several
   * different refusals, and only this one means "the acting session is already somebody's
   * coordinator".
   */
  private static isAlreadyCoordinating(e: unknown): boolean {
    if (!(e instanceof ConflictException)) return false;
    const body = e.getResponse();
    return typeof body === 'object' && body !== null
      && (body as { code?: unknown }).code === 'ALREADY_COORDINATING';
  }

  /**
   * The session a runner request says it is coming from, and the workspace it runs in — or a 403.
   *
   * Scoped by BOTH `ownerId` and `assignedRunnerId`, so the header can only ever name a session
   * this very runner is running for this very owner. The credential authenticates a machine, and
   * a machine that could name any session id would be able to plant a project pointing into
   * somebody else's workspace and then open a coordinator in it.
   *
   * Every rejection is the SAME 403 with the same wording — unknown id, another owner's session,
   * another runner's session, a deleted one, one whose workspace has since been deleted or
   * disabled, one that never had a workspace. Distinguishing them would answer "does this session
   * id exist" for ids the caller has no business knowing about, and the caller can act on none of
   * the distinctions anyway. 403 rather than 404 for the same reason `resolveAgentCreator` refuses
   * an unusable `X-Orbit-Workspace-Id` with one: the id is context the caller asserted about
   * itself, not a resource it asked for.
   *
   * Refusing is the point. Creating the project anyway, minus the binding, is exactly the
   * coordinator-less project this whole path exists to stop producing.
   */
  private async coordinatorFromSession(
    ownerId: string,
    runnerId: string,
    sessionId: string,
  ): Promise<ProjectCoordinatorSeed> {
    let id: string;
    try {
      // `publicIdHeaders` already normalized base62 to a UUID; it deliberately leaves a value it
      // could not decode alone for the handler to reject, which is this. Decoding again is
      // idempotent on a UUID, so the middleware's work stands and garbage is a 403 rather than
      // the P2023 a `@db.Uuid` column answers a base62-shaped string with.
      id = toUuid(sessionId);
    } catch {
      throw new ForbiddenException(ProjectsService.NO_SESSION_COORDINATOR);
    }
    const session = await this.prisma.session.findFirst({
      where: {
        id,
        ownerId,
        assignedRunnerId: runnerId,
        deletedAt: null,
        // The two states `sessions.create` refuses, checked here rather than trusted. Workspaces
        // are soft-deleted, so the FK never nulls for one, and `enabled` is an ordinary column a
        // person flips at any time — either way the id goes on naming a workspace no coordinator
        // can be opened in. Seeding a default from one produces exactly the unopenable project
        // this path exists to stop producing, and it produces it silently: the create succeeds and
        // the failure only surfaces later, at the coordinator, as a 403 about a workspace nobody
        // chose. `enabled` is compared to `true` rather than read for falsiness because the column
        // is non-nullable with a default, which is how sessions.create reads it.
        workspace: { deletedAt: null, enabled: true },
      },
      select: { workspaceId: true, dispatchOrigin: true, ...SESSION_ASKER },
    });
    if (!session?.workspaceId) throw new ForbiddenException(ProjectsService.NO_SESSION_COORDINATOR);
    // `id` rather than the header: what was validated is what gets bound, in the spelling the
    // column keys by.
    return { sessionId: id, workspaceId: session.workspaceId, dispatchOrigin: session.dispatchOrigin, personId: askerOf(session) };
  }

  /**
   * The owner's projects, newest first.
   *
   * Finished and cancelled ones are included unless the caller narrows by status. `status` says
   * what happened to the work, not whether anyone wants to look at it, so it is not the column to
   * decide a default visibility from — a project nobody can see through the only endpoint that
   * lists projects is deleted in every respect except the one that matters when something goes
   * wrong.
   *
   * The task tally is a count, not an embedded task array. It comes from the same page-wide
   * aggregate that produces the buckets: asking Prisma for `_count.tasks` separately made the
   * database visit the largest project's task index twice merely to return the same population.
   *
   * `_count.tasks` is kept and is no longer the number a reader acts on: it counts DONE and
   * CANCELLED alongside the rest, so it says how big a project is and nothing about where it
   * stands. `buckets` and `lastActivityAt` are that — see `readProjectListRollups`, which
   * produces them for the WHOLE page in one grouped query rather than once per project. Open
   * blockers are folded separately into `attention`: their owner is the durable answer to who
   * must act, and joining them into the task aggregate would multiply both counts.
   */
  list(reader: WorkReader, status?: ProjectStatus) {
    // A projects page refresh can arrive from several open clients at once. The aggregate is the
    // expensive part, so identical concurrent reads share it; settlement removes the promise and
    // the next request always reads fresh state.
    const viewer = viewerFrom(reader);
    return this.listSingleFlight.run(`${viewerKey(viewer)}:${status ?? '*'}`, () =>
      this.loadList(viewer, status));
  }

  private async loadList(viewer: WorkViewer, status?: ProjectStatus) {
    const { ownerId } = viewer;
    const projects = await this.prisma.project.findMany({
      where: { ...seenWhere(viewer, 'project'), ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      select: PROJECT_LIST_SELECT,
    });
    if (projects.length === 0) return [];
    // Bounded by the page, not by the project: at most one coordinator row and one runtime row
    // apiece, both joined by their own primary/unique key; the integration bindings by
    // `(project_id, slot)`; the exception items grouped in the database.
    const [rollups, attention, bindings] = await Promise.all([
      readProjectListRollups(this.prisma, ownerId, status),
      readProjectListAttention(this.prisma, ownerId, status),
      readProjectListBindings(this.prisma, projects.map((project) => project.id)),
    ]);
    return projects.map(({ coordinatorSession, ...project }) => {
      // A project with no tasks has no group in the aggregate. It reports a zero total, seven zero
      // buckets and no activity rather than making every client handle two shapes.
      const { taskCount, ...rollup } = rollups.get(project.id) ?? emptyProjectListRollup();
      return {
        ...withCoordination(project),
        // Preserve the established wire shape while sourcing the value from the rollup's one
        // task pass. Tenant scope now matches the buckets exactly even if malformed raw data ever
        // points another owner's task at this project.
        _count: { tasks: taskCount },
        ...rollup,
        // The same total shape for a project with no open blockers: clients never have to infer
        // whether an absent field means "none" or "this server did not compute attention".
        attention: attention.get(project.id) ?? emptyProjectListAttention(),
        // Where this project's finished work lands (§7.1 V1). Null rather than absent for the
        // common case — a project nobody has decided a line for — so a client draws its row from
        // one shape, and never has to tell "no line yet" from "this server does not report lines".
        integration: bindings.get(project.id)?.integration ?? null,
        // The main branch the row's merge approval names; null with no repository bound.
        mainBranch: bindings.get(project.id)?.mainBranch ?? null,
        // What moves a project that its task rollup cannot see: the coordinator working. Null on a
        // project with no coordinator bound.
        coordinatorActivity: coordinatorActivityOf(coordinatorSession),
      };
    });
  }

  /**
   * One project, with how its work is distributed — but not the work itself, for the reason
   * `list` gives above. One grouped query, so the cost is bounded by the number of task statuses
   * rather than by the number of tasks.
   *
   * `acceptanceCriteriaItems` is the other half of "is this project done", and since 0229 it is
   * only the half that STATES it: `tasksByStatus` measures the PROCESS and can read 100% while
   * nothing the project was for has been checked, and the criteria say what being checked would
   * mean. Beside each stated criterion this now also says whether the WORK filed under it has met
   * it — `criterionSatisfaction`'s three clauses, and for each one that does not hold, the tasks
   * holding it up. That is a reading of work rows, not a verdict on the criterion's text: nothing
   * judges what a criterion says. This read was the answer's only consumer until 2026-09-08, when
   * `project-done-derived.ts` became a second one — it folds the same answer together with
   * `landing` and the owner's standard-set confirmation and stores what the three project into
   * `project.status`. HERE it is still served and not acted on, and `project.status = 'DONE'` is
   * still gated by it nowhere: the projection refuses no write, which is the decision 0223 and
   * 0229 recorded and is not quietly reopened by making the answer visible.
   *
   * `landing` is a FOURTH fact beside those, and the one that keeps `satisfied` honest: settling
   * happens in a task session's own worktree and says nothing about the default branch, so a
   * criterion can read satisfied while the code implementing it is on nobody's `main`. It is
   * additive — no value of it moves `satisfied` — and it is three-valued for the reason its module
   * gives at length, of which the short version is that "no receipt" means "no evidence", never
   * "not merged".
   *
   * `independence`, with `conflicts` and `remedy`, is the FIFTH, and it is here because it is the
   * only one of the five that can withhold settlement while the other four all read green: a
   * criterion whose author is also the conversation producing its evidence is satisfied, landed,
   * confirmed — and does not count. `project-done-derived.ts` folds that into `project.status`,
   * and a stored OPEN says nothing about WHICH criterion or WHY. Served here, the reason travels
   * with the criterion it is about, which is what lets a card name the conversation and the work
   * that collide instead of showing a project that will not go green for no stated reason.
   */
  async get(ownerId: string, id: string, readerId?: string) {
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      omit: NOT_IN_THE_PROJECT_DOCUMENT,
      include: {
        // No `_count: { select: { tasks: true } }`. That relation aggregate is a second pass over
        // this project's own task rows, and the tally below has already walked them; the total is
        // summed off that tally instead. See the fold for why it is the same number.
        ...COORDINATION_INCLUDE,
        acceptanceCriterionDefinitions: ACCEPTANCE_DEFINITIONS_INCLUDE,
      },
    });
    if (!project) throw new NotFoundException('project not found');
    const [
      byStatus,
      satisfaction,
      landingFacts,
      codebase,
      inFlight,
      independence,
      blockers,
      standardSetConfirmation,
      mainBranchMemory,
      moveRecord,
      rulings,
      translationTarget,
      storedTextTranslation,
      landingPolicyRow,
    ] = await Promise.all([
      // One lookup by primary key, not a tally of this project's tasks.
      //
      // This was `task.groupBy({ by: ['status'], where: { projectId: id } })`, and its filter is
      // real — but the predicate is not what the statement costs. What it costs is the number of
      // ROWS the project has, and on this deployment one project holds 98.33% of the `task` table
      // (109,872 of 111,738). For that project the read is a traversal of the whole covering index
      // whatever the plan: measured on production 2026-09-18, `Index Only Scan using
      // task_project_rollup_covering_idx` at 3,679 buffers and 76–124 ms per call, against ~21% of
      // a 128MB `shared_buffers`. `enable_indexonlyscan = off` is worse, not different in kind —
      // 20,501 buffers — and no filter or narrower index makes an exact count of 109,872 rows
      // cheap, because those rows are genuinely being counted.
      //
      // `project_task_status_count` (0282) holds those counts as rows maintained by statement
      // triggers on `task`, so this read touches one row per status this project actually has.
      // `count > 0` rather than deleting zero rows on the write path: it keeps `tasksByStatus` the
      // partial map it has always been — the statuses the project has, not all five — and it is
      // the same shape the groupBy produced, which is what every caller decodes.
      this.prisma.projectTaskStatusCount.findMany({
        where: { projectId: id, count: { gt: 0 } },
        select: { status: true, count: true },
      }),
      // One more query, not one per criterion: the derivation is a single findMany whose nested
      // select carries every serving task's settlement facts with it.
      readCriterionSatisfaction(this.prisma, ownerId, id),
      // And one more of the same shape for the landing lane, issued in the SAME batch as the read
      // above rather than per criterion or per task. It is a second call because the lane is bolted
      // on beside the derivation instead of inside it, which is what keeps the three clauses out of
      // reach of it; its cost is one findMany whose nested select carries every serving task's
      // merge receipts, so it is bounded by this project's criteria and not by its work. It carries
      // each serving task's newest work session too, one relation further down, which is what a
      // criterion's landing reason reads beside the receipts (`criterion-landing-reason.ts`).
      readCriterionLandingReasonFacts(this.prisma, ownerId, id),
      // The project's binding, one statement: which two branches those receipts count on, and the
      // integration line this read serves beside the criteria.
      readProjectCodebase(this.prisma, id),
      // And the landings and merges into the upstream queued or running, one statement: the one
      // input of a landing reason that is not about any one criterion's work (IN_FLIGHT).
      readInFlightLandingJobs(this.prisma, id),
      // And the independence lane, in the same batch and on the same terms. Two findManys rather
      // than one — the criteria with their serving work's sessions, and this project's authorship
      // rows — because 0251 deliberately puts no foreign key on `definition_id`, so Prisma has no
      // relation to walk and the join is made in the fold. Neither is per criterion: the four
      // statements the pair costs are one per relation, counted and argued one by one in
      // `project-get-query-count.pg.spec.ts`.
      readCriterionIndependence(this.prisma, ownerId, id),
      // What is standing in this project's way and who has to act: every open blocker with its
      // kind, what it asks for and its detail, and the latest resolved. One statement.
      readProjectBlockers(this.prisma, ownerId, id),
      // And the confirmation half of the DONE projection, from the definitions the project query
      // above already brought in — one more statement, and the only input `derivedDone` needs
      // that none of the lanes beside it reads. Served on this document so a client renders WHY
      // the column says what it says instead of re-deriving the rule for itself.
      readStandardSetConfirmationState(this.prisma, project.acceptanceCriterionDefinitions, id),
      // And the main branch this account chose last for the project's repository (contract L6),
      // one statement keyed by the project: what a coordinator reads before it asks to start, to
      // know whether it has to suggest one.
      readMainBranchMemory(this.prisma, id),
      // And the criterion move record (board 02 G/I): the criteria this project moved out to a
      // follow-up, and where each of its own came from. One statement over the move activity rows,
      // found by 0555's partial indexes and bounded by the moves, not by anything else the project holds.
      readCriterionMoveRecord(this.prisma, ownerId, id, criterionKeyOf),
      // And the owner rulings still live (coordinator handoff v2 §2): one statement, oldest first.
      readLiveRulings(this.prisma, ownerId, id),
      // Settings › Translation (migration 1600): the owner's languages, one statement (none with no translator
      // configured), and the stored translation of the title and criteria, one statement by primary key.
      // With no reader, the languages are those of who answers for the project, named on the row read above.
      workTranslation(this.prisma, ownerId, { projectId: id }, readerId ?? personOf(project)),
      this.prisma.projectTextTranslation.findUnique({ where: { projectId: id }, select: { translation: true } }),
      // The landing policy row (Agent-First Landing §10.3), one statement by its unique project id:
      // the ruler a coordinator reads before it proposes a change. Its upstream comes off the
      // binding read above.
      this.prisma.projectLandingPolicy.findUnique({ where: { projectId: id } }),
    ]);
    // Served only in the owner's current language and while made from the words the project has now; otherwise one
    // is queued (decision 1A), and this read serves none.
    const langs = translationTarget?.langs;
    const textTranslation = langs && usableProjectTextTranslation(
      translationInto(storedTextTranslation?.translation, langs.owner),
      langs,
      projectTextDigest(project.title, project.acceptanceCriterionDefinitions),
    );
    if (langs && !textTranslation) this.queueProjectTextTranslation(ownerId, id, langs, translationTarget.inTeam);
    const landingAnswers = criterionLandingWithReasons(
      landingFacts,
      landingBranchesFor(codebase),
      inFlight,
    );
    const answered = new Map(satisfaction.map((row) => [row.definitionId, row]));
    const landed = new Map(landingAnswers.map((row) => [row.definitionId, row.landing]));
    const independent = new Map(independence.map((row) => [row.definitionId, row]));
    const stated = withAcceptanceDefinitions({
      ...withCoordination(project),
      // The total, summed from the tally rather than asked for beside it.
      //
      // Prisma compiles `_count.tasks` on this relation to a LEFT JOIN onto an UNFILTERED
      // `GROUP BY task.project_id` over the whole `task` table — the `WHERE $6=$7` in it is an
      // always-true placeholder — and it is therefore not the shape it looks like: because the
      // join key here IS the grouping key, PostgreSQL folds the outer row's id into the aggregate
      // and the plan never scans the table. Measured in production on 2026-09-18, that statement
      // reads 40.1 buffers per call and the tally beside it read 15.5 on average — the second pass
      // was the expensive half of the pair, and for the project of 109,872 rows it was the whole
      // cost of the read.
      //
      // Summing the buckets deletes that pass without touching the number: the maintained counts
      // and the relation aggregate count the same rows — `project_id = <this project>`, no filter
      // of any kind above it, which is what the placeholder in the aggregate means — so every row
      // the aggregate counted is in exactly one bucket here. Still exact, still served as
      // `_count.tasks`, which is the shape callers decode (`projects.service.spec.ts` pins the
      // fold; the pg spec pins the total against `count(*)` in the database).
      _count: { tasks: byStatus.reduce((total, row) => total + row.count, 0) },
      tasksByStatus: Object.fromEntries(byStatus.map((row) => [row.status, row.count])),
    });
    return {
      ...stated,
      acceptanceCriteriaItems: stated.acceptanceCriteriaItems.map((item) => ({
        ...item,
        ...criterionAnswer(answered.get(item.id)),
        // Always present, where `satisfied` is omitted for a criterion the derivation did not
        // answer for. The two are not inconsistent: an omitted `satisfied` avoids INVENTING a
        // claim, and UNKNOWN is the absence of one — the honest answer for a criterion this lane
        // has no receipt about is the same as for one it never saw.
        landing: landed.get(item.id) ?? ('UNKNOWN' satisfies CriterionLanding),
        // The fifth fact, and the only one that WITHHOLDS settlement without any of the other
        // four being able to show why: a criterion can read satisfied, landed and confirmed and
        // still not count. `project-done-derived.ts` already folds it into the stored column; this
        // is where the reason itself leaves the server, so that a reader who is shown a project
        // that will not settle is shown which criterion, which conversation, and what to do.
        ...criterionIndependenceAnswer(independent.get(item.id)),
        // Where the criterion came from, when it was moved here from another project; else null.
        movedFrom: moveRecord.movedFrom.get(item.id) ?? null,
      })),
      // The criteria this project moved out to a follow-up, in the order they stood here.
      criteriaMovedOut: moveRecord.movedOut,
      // The owner rulings still live, oldest first; a superseded one is kept but not listed.
      rulings,
      // Retired v1 landing-check setting changes (kept empty for wire compatibility with older clients).
      settingChanges: [],
      // The title and criteria in the owner's language (ProjectTextTranslation); absent with translation off.
      ...(textTranslation ? { translation: textTranslation } : {}),
      blockers,
      // The project's current landing policy, or null when it has none (`GET /landing-policy` serves the full view).
      landingPolicy: landingPolicySummary(landingPolicyRow, codebase),
      integration: {
        ...projectIntegrationView(codebase, project.exceptionEscalationSeconds, project),
        lastMainBranch: lastMainBranchView(mainBranchMemory),
      },
      // The projection itself, whole: `withheld` is every clause that does not hold — ALL of them,
      // not the first — and `criteria` carries each one's three lane answers. One fold
      // (`derivedDoneFromLanes`) is shared with the write at the bottom of this file, so what a
      // reader is shown and what the column says cannot drift apart.
      derivedDone: derivedDoneFromLanes(
        satisfaction,
        landingAnswers,
        independence,
        standardSetConfirmation,
      ),
    };
  }

  /**
   * The open projects the web sidebar's Projects group draws, and only what it draws them from —
   * plus any closed project whose landing is still in flight (`readClosedProjectsLanding`), under its
   * own status, so readers that mean "open projects" filter on `status === 'OPEN'`.
   *
   * `list`'s Open read is the same rows plus seven task lanes and the whole
   * attention summary, and the rail polls this every 15 seconds from every open tab. Classifying
   * every task of every project for a dot that reads one lane is what made a browser tab the
   * single largest consumer of this database (2026-09-29: ~5,400 calls/day, ~1.1s of PostgreSQL
   * execution each, ~100 minutes/day), so the rail got its own read: the same `running` count and
   * the same `lastActivityAt`, plus progress from the maintained task-status tally, through
   * `readProjectSidebarRollups`.
   *
   * The fields it keeps are the ones `SidebarProject` declares — `buckets` carries `running` alone,
   * and `attention` is the same whole summary the index sends (its `ownerItems` and
   * `startRequest` are what the row's amber count reads). Absent fields are absent for a reason:
   * depth here is paid for twice a minute by every open tab.
   * Integration activity comes from a page-wide filtered count, so landing and merging keep the
   * dot active after their task sessions finish, without counting stopped exceptions as work.
   *
   * `buckets.running` is the index's own number, not a second reading of IN_PROGRESS — see the
   * reader, which reaches it with the same `projectTaskWorkStateSql` the index uses. A rail that
   * disagreed with the page it opens would be worse than a slow one.
   */
  listSidebar(reader: WorkReader) {
    // Several open tabs poll in lockstep, and a project write invalidates all of them at once.
    // Same argument as `list`: identical concurrent reads share one pass.
    const viewer = viewerFrom(reader);
    return this.listSingleFlight.run(`${viewerKey(viewer)}:sidebar`, () => this.loadSidebar(viewer));
  }

  private async loadSidebar(viewer: WorkViewer) {
    const { ownerId } = viewer;
    // A project recorded done while its work is still landing stays on the rail until it lands, with
    // its real status: without its row the session list could only say DONE over a landing that runs.
    const landing = await readClosedProjectsLanding(this.prisma, ownerId);
    const projects = await this.prisma.project.findMany({
      where: landing.length === 0
        ? { ...seenWhere(viewer, 'project'), status: ProjectStatus.OPEN }
        : { ...seenWhere(viewer, 'project'), OR: [{ status: ProjectStatus.OPEN }, { id: { in: landing } }] },
      orderBy: { createdAt: 'desc' },
      select: SIDEBAR_PROJECT_SELECT,
    });
    if (projects.length === 0) return [];
    const projectIds = projects.map((project) => project.id);
    const [rollups, attention, bindings, fuses] = await Promise.all([
      readProjectSidebarRollups(this.prisma, ownerId, landing),
      // The same reader the index folds, narrowed to the projects this read returns, so the rail
      // and the page cannot disagree about what waits on the reader.
      readProjectListAttention(this.prisma, ownerId, ProjectStatus.OPEN),
      readProjectListBindings(this.prisma, projectIds),
      // One statement for the whole page, never one per project: this read is the 15-second poll.
      readOpenFuseEpisodes(this.prisma, projectIds),
    ]);
    return projects.map(({ coordinatorSession, ...project }) => ({
      ...project,
      // A project with no tasks has no group in the aggregate, and reports nothing in flight and
      // no activity rather than making the client read two shapes.
      ...(rollups.get(project.id) ?? {
        taskCounts: { done: 0, failed: 0, total: 0 },
        buckets: { running: 0 },
        lastActivityAt: null,
      }),
      attention: attention.get(project.id) ?? emptyProjectListAttention(),
      coordinatorActivity: coordinatorActivityOf(coordinatorSession),
      // The workspace the project is listed in, which runs while the project is landing.
      coordinatorWorkspaceId: coordinatorSession?.workspaceId ?? null,
      integration: bindings.get(project.id)?.integration ?? null,
      // The main branch the session list's landing line names; null with no repository bound.
      mainBranch: bindings.get(project.id)?.mainBranch ?? null,
      // The daily limit's pause (design §4.2 2a), lifted by `/fuse/:episodeId/resume`; apart from
      // `pausedAt`, which is the owner's Pause (or the older Automatic switch) and `/resume`'s.
      fuse: sidebarFuse(fuses.get(project.id)),
    }));
  }

  /** The project's integration line, as `GET /projects/:id/integration` serves it (contract §1.6). */
  async integration(ownerId: string, id: string): Promise<ProjectIntegrationView> {
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: { exceptionEscalationSeconds: true, title: true },
    });
    if (!project) throw new NotFoundException('project not found');
    return readProjectIntegrationView(
      this.prisma,
      id,
      projectIntegrationView(
        await readProjectCodebase(this.prisma, id),
        project.exceptionEscalationSeconds,
        { id, title: project.title },
      ),
    );
  }

  /**
   * An agent's read of a project's integration line — `GET /runner/projects/:id/integration`, the
   * `project_integration_get` tool (contract §2.2 J-T4, §2.9 LS6).
   *
   * The queue, the three job kinds, each task's newest landing and each candidate's newest check and
   * merge, composed from the same reads the project page and the task rows use. READ ONLY: this is
   * the door that replaces a coordinator querying the production database to find out why a landing
   * is stuck.
   *
   * The acting session is the second half of the gate: the line is a project's own work, so the
   * header has to name a session of THIS project. A missing header, another project's session and
   * another account's session are refused alike, without saying which row exists — the same
   * rule the coordinator's doors keep. A project of another account is the ordinary 404.
   */
  async integrationForAgent(
    ownerId: string,
    id: string,
    sessionId: string | undefined,
    selectors: IntegrationReadSelectors,
  ): Promise<ProjectIntegrationRead<Date>> {
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: { title: true, exceptionEscalationSeconds: true },
    });
    if (!project) throw new NotFoundException('project not found');
    await this.assertProjectSession(ownerId, id, sessionId);
    return readProjectIntegrationRead(
      this.prisma,
      { id, title: project.title, exceptionEscalationSeconds: project.exceptionEscalationSeconds },
      selectors,
    );
  }

  /** The acting session an agent's project read names must belong to this project and this owner. */
  private async assertProjectSession(
    ownerId: string,
    projectId: string,
    sessionId: string | undefined,
  ): Promise<void> {
    if (!sessionId) {
      throw new ForbiddenException({
        code: 'INTEGRATION_READ_SESSION_REQUIRED',
        message: 'reading a project’s integration line needs the acting session: send '
          + 'X-Orbit-Session-Id naming a session of this project',
      });
    }
    // The header middleware decodes the spellings a client may send and leaves what it cannot
    // decode untouched. A value no column can hold is the same refusal as a session of another
    // project — not a 500 from the uuid cast.
    let resolved: string;
    try {
      resolved = toUuid(sessionId);
    } catch {
      throw ProjectsService.notThisProjectsSession();
    }
    const session = await this.prisma.session.findFirst({
      where: { id: resolved, ownerId },
      select: { id: true },
    });
    const membership = session ? await readSessionProjectMembership(this.prisma, resolved) : null;
    if (!session || membership?.projectId !== projectId) {
      throw ProjectsService.notThisProjectsSession();
    }
  }

  /** The one refusal for a session that is not one of the project's, whichever way it misses. */
  private static notThisProjectsSession(): ForbiddenException {
    return new ForbiddenException({
      code: 'INTEGRATION_READ_NOT_PROJECT_SESSION',
      message: 'the acting session is not one of this project’s: a project’s integration '
        + 'line is read only from inside the project',
    });
  }

  /**
   * The account owner choosing this project's integration line, merge check and delivery mode
   * (`PATCH /projects/:id/integration`, contract L5, O-L1). Once the project started integrating, a
   * change that would move the line is 409 `INTEGRATION_LINE_LOCKED`. A request carrying an acting
   * session is refused whole before anything is read: this door is the owner's, card or no card.
   */
  async configureIntegration(
    ownerId: string,
    id: string,
    settings: IntegrationSettings,
    actingSessionId?: string,
    actorId = ownerId,
  ): Promise<ProjectIntegrationView> {
    if (actingSessionId?.trim()) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'INTEGRATION_SETTINGS_OWNER_ONLY',
        message: 'a project’s integration settings — its line, merge check and delivery mode — are '
          + 'the account owner’s to set on this door, not this session’s. Ask them to set them from '
          + 'the Orbit web app, the user API or `orbit project update` at their own terminal',
      });
    }
    await assertInCharge(this.prisma, ownerId, actorId, { projectId: id });
    await this.assertOwned(ownerId, id);
    const written = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const view = await configureProjectIntegration(tx, { ownerId, projectId: id, settings });
        await recordForTeam(tx, ownerId, actorId, 'team.landing_rules_changed', { projectId: id });
        return view;
      },
      loggedRetry(this.logger, 'projects.configureIntegration'),
    );
    // The same shape the GET answers, composed after the write rather than inside it: what the
    // queue is doing is not part of what was just decided, and reading it in the transaction would
    // put two more statements under the binding's lock for a row nobody is waiting on.
    return readProjectIntegrationView(this.prisma, id, written);
  }

  /** Read this project's landing policy (sealed row or unmigrated v1 compat view, §10.3, §12 D6). */
  async landingPolicy(ownerId: string, id: string): Promise<ProjectLandingPolicyDto> {
    return readProjectLandingPolicy(this.prisma, ownerId, id);
  }

  /**
   * Owner-interactive landing policy edit (`PATCH /projects/:id/landing-policy`, §9.3, §10.3).
   * Strictly refuses any request carrying `X-Orbit-Session-Id` before reading anything.
   */
  async updateLandingPolicy(
    ownerId: string,
    id: string,
    dto: unknown,
    actingSessionId?: string,
    actorId = ownerId,
  ): Promise<ProjectLandingPolicyDto> {
    const { policy, withdrawnRequestAskers, regated } = await updateProjectLandingPolicy(
      this.prisma,
      ownerId,
      id,
      dto,
      actingSessionId,
      this.logger,
      actorId,
    );
    await settleRegatedLandings(this.prisma, regated);
    for (const runnerId of regated.wakeRunnerIds) this.realtime?.notifyRunnerWake(runnerId);
    if (withdrawnRequestAskers.length > 0) {
      this.realtime?.publishOwnerSignalChanged(ownerId, withdrawnRequestAskers);
    }
    this.realtime?.publishForUser(ownerId, RunEventType.PROJECT_CHANGED, id);
    return policy;
  }

  /**
   * Ending one of this project's blockers with a written reason — the account owner at their own
   * door, or an agent at the runner door once the owner has said yes to its card (`BlockerResolver`
   * is where the difference is recorded).
   */
  async resolveBlocker(
    ownerId: string,
    projectId: string,
    blockerId: string,
    reason: unknown,
    resolvedBy?: BlockerResolver,
    actorId = ownerId,
  ) {
    await assertInCharge(this.prisma, ownerId, actorId, { projectId });
    return resolveProjectBlocker(this.prisma, { ownerId, projectId, blockerId, reason, resolvedBy, actorId });
  }

  /**
   * The two sets of numbers the project page leads with: where its work actually stands, and what
   * shape its dependency graph is.
   *
   * Separate from `get` rather than folded into it, because they answer different questions at
   * different costs: `get` is the project's own record and its per-status tally, this walks every
   * dependency edge in the project. A page that only wants the title should not pay for the walk.
   */
  async panorama(ownerId: string, projectId: string): Promise<ProjectPanorama> {
    await this.assertOwned(ownerId, projectId);
    return readProjectPanorama(this.prisma, ownerId, projectId);
  }

  /**
   * Which unfinished tasks are holding up the most of this project, most first.
   *
   * The question the buckets raise and cannot answer: `blocked: 30` says the project is stuck and
   * says nothing about where to push. Ranked by how much each task releases through the WHOLE
   * dependency chain rather than one hop out — see `readProjectBlockingLeaderboard` for why the
   * direct edge count is not a usable ranking.
   */
  async panoramaBlocking(
    ownerId: string,
    projectId: string,
    query: { limit?: string } = {},
  ): Promise<ProjectBlockingLeaderboard> {
    await this.assertOwned(ownerId, projectId);
    const limit = query.limit === undefined ? DEFAULT_BLOCKING_LIMIT : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BLOCKING_LIMIT) {
      throw new BadRequestException(`limit must be an integer from 1 to ${MAX_BLOCKING_LIMIT}`);
    }
    return readProjectBlockingLeaderboard(this.prisma, ownerId, projectId, limit);
  }

  /**
   * The project's active and manually runnable tasks, plus otherwise-runnable paused candidates.
   *
   * Unlike the blocking leaderboard, this includes runnable leaves with an impact of zero and
   * excludes every task-level static condition the Run action would currently refuse. A task that
   * has just crossed into QUEUED/RUNNING remains beside that ready queue until its work Session
   * ends. A held task is only included when resuming its actual list is the sole remaining Run
   * gate. Keeping this separate preserves the full unfinished ranking consumed by the
   * chain-progress strip while giving the actionable card a stable execution surface.
   */
  async panoramaReady(
    ownerId: string,
    projectId: string,
    query: { limit?: string } = {},
  ): Promise<ProjectReadyToRun> {
    await this.assertOwned(ownerId, projectId);
    const limit = query.limit === undefined ? DEFAULT_BLOCKING_LIMIT : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BLOCKING_LIMIT) {
      throw new BadRequestException(`limit must be an integer from 1 to ${MAX_BLOCKING_LIMIT}`);
    }
    // This query deliberately carries the exact Run gate, including the verification-epoch SQL.
    // PostgreSQL's JIT spends ~16s compiling that large expression on the 23k-task production
    // project while the query itself takes under a second. Keep the setting transaction-local so
    // it cannot change another endpoint sharing the pool connection.
    return withTransactionRetry(this.prisma, async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL jit = off');
      return readProjectReadyToRun(tx, ownerId, projectId, limit);
    }, loggedRetry(this.logger, 'projects.panoramaReady'));
  }

  /**
   * One level of the project's task tree, newest first.
   *
   * The tree is read a level at a time rather than as a tree. `parentId` absent means the
   * project's top level (`parentTaskId IS NULL`) and NEVER a subtask; `parentId` present means
   * that task's direct children and never a grandchild. So the cost of opening a project is one
   * page of its roots, and the cost of expanding a node is one page of that node's children —
   * neither is the size of the project, which is the property the whole endpoint exists for.
   *
   * Every query here is bounded by all three of `ownerId`, `projectId` and `parentTaskId`
   * together. The project alone would be the shape that has to be avoided: "load the project's
   * tasks and assemble the tree in memory" is exactly the read that stops working at the size a
   * project reaches when it is worth having.
   *
   * `(createdAt DESC, id DESC)` because `createdAt` alone is not a total order — tasks filed in
   * one batch share a millisecond, and a page boundary landing inside such a group would repeat
   * some of them and skip others. `id` breaks the tie, and the cursor carries both.
   */
  async taskPage(ownerId: string, projectId: string, query: ProjectTaskPageQuery = {}) {
    await this.assertOwned(ownerId, projectId);

    const limit = query.limit === undefined ? DEFAULT_TASK_PAGE_SIZE : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TASK_PAGE_SIZE) {
      throw new BadRequestException(`limit must be an integer from 1 to ${MAX_TASK_PAGE_SIZE}`);
    }

    const status = ProjectsService.parseTaskStatus(query.status);
    const parentTaskId = query.parentId
      ? await this.assertParentInProject(ownerId, projectId, query.parentId)
      : null;

    const scope: Prisma.TaskWhereInput = {
      ownerId,
      projectId,
      parentTaskId,
      ...(status ? { status } : {}),
    };
    const cursor = query.cursor ? decodeTaskPageCursor(query.cursor) : undefined;
    const where: Prisma.TaskWhereInput = cursor
      ? {
          AND: [
            scope,
            {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            },
          ],
        }
      : scope;

    // One row over the page: the only thing `nextCursor` must not do is promise a page that turns
    // out to be empty, and counting the remainder to find that out would cost the scan the paging
    // is here to avoid.
    const rows = await this.prisma.task.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        ...PROJECT_TASK_TREE_SELECT,
        // Scoped to the same owner and project as the page it would open, so the number a row
        // shows is the number expanding it returns. Today those clauses match every child a task
        // can have — a subtask is created into its parent's project and cannot be moved out of it
        // while it is still linked — which is exactly why they are stated rather than assumed: an
        // invariant enforced elsewhere is not a reason for this count to be a guess.
        _count: { select: { children: { where: { ownerId, projectId } } } },
      },
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    // One pass over the project's graph for the whole page, never one per row: the level a task
    // sits at is a fact about the graph rather than about the row, so it cannot be answered by
    // selecting more columns of `task`.
    const openIds = page.filter(mayBeSweepCandidate).map((task) => task.id);
    const [dependencies, workStates, integrations, holds, accountHolds] = await Promise.all([
      this.taskDependencyFields(
        ownerId,
        projectId,
        page.map((task) => task.id),
      ),
      readProjectTaskWorkStates(
        this.prisma,
        ownerId,
        projectId,
        page.map((task) => task.id),
      ),
      // Where each row sits between done and on main (§2.7). One pass for the page, on the same
      // terms as the two above: which side of the line a task is on is a fact about receipts,
      // jobs and open items, so no number of extra `task` columns could answer it.
      readTaskIntegrationViews(
        this.prisma,
        ownerId,
        projectId,
        page.map((task) => task.id),
      ),
      // Why the sweep holds a row that reads Ready (the task read's `hold`, by the same read).
      openIds.length > 0 && this.openItems
        ? this.openItems.signInHolds(ownerId, Prisma.sql`t.id = ANY(${openIds}::uuid[])`)
        : new Map<string, TaskSignInHold>(),
      // Why its next automatic start stands down: no account that could run it can run now (§7.5).
      openIds.length > 0 && this.openItems
        ? this.openItems.accountHoldsFor(ownerId, openIds)
        : new Map(),
    ]);
    const items = page.map(({ _count, ...task }) => {
      const dependency = dependencies.get(task.id) ?? UNCONNECTED_TASK;
      const work: ProjectTaskWorkStateFields = workStates.get(task.id) ?? {
        workState: 'BLOCKED',
        verificationState: null,
        runReason: null,
        runStalled: false,
      };
      return {
        ...task,
        ...work,
        // Never spread-with-fallback into nothing here either: every row carries an integration
        // view, and NOT_APPLICABLE is an answer — "this task has nothing to land" — while an
        // absent key would read to a client as "this server does not report integration".
        integration: integrations.get(task.id) ?? {
          state: 'NOT_APPLICABLE' as const,
          since: null,
          handler: null,
          openItemId: null,
          jobId: null,
          checksRunningForMs: null,
          landTask: null,
        },
        childCount: _count.children,
        // Never spread-with-fallback into nothing: a row that somehow missed the graph pass still
        // carries all four keys, because an absent key reads to a client as "this endpoint does not
        // report dependencies" rather than as "this task has none".
        ...dependency,
        blocked: dependency.dependencyState !== 'READY',
        hold: holds.get(task.id) ?? null,
        accountHold: accountHolds.get(task.id) ?? null,
      };
    });
    return {
      items,
      nextCursor: hasMore && page.length ? encodeTaskPageCursor(page[page.length - 1]) : null,
    };
  }

  /**
   * Where each of these tasks sits in its project's dependency graph, in one recursive query.
   *
   * Four derived facts, and they are not all scoped the same way, because they answer different
   * questions:
   *   - `unmetCount`, `blocksCount` and `dependencyState` count EVERY edge this owner has into or
   *     out of the task. A prerequisite filed under another project still stops the dispatcher, so
   *     a project-scoped tally here would show `READY` on a row nothing will start.
   *   - `topoLevel` is the longest prerequisite path INSIDE this project, which is what a reader
   *     of this project's plan is asking for. A task whose only prerequisite is elsewhere is a
   *     source of this graph, at level 0, and its `dependencyState` still says it is waiting.
   *
   * The level is a longest path, not a shortest one: a task belongs below everything it waits on,
   * so a node reachable at depths 1 and 3 sits at 3. `UNION` (not `UNION ALL`) is what keeps that
   * affordable — the recursion dedupes `(task, level)` pairs against everything already produced,
   * so a diamond is walked once per level rather than once per path, and a 118-node project costs
   * one query instead of 118.
   *
   * ## Why the walk starts at the page and climbs, instead of starting at the project
   *
   * This read used to scope every CTE to the whole project and mention the page only in the final
   * `WHERE`, which made one page turn cost one pass over the entire graph. On the 109,872-task
   * project in this deployment that is 68 seconds and 1.6 GB of temp files FOR TWO HUNDRED ROWS,
   * paid again on every page turn — and it grows with the project, which is the one property a
   * paged endpoint exists not to have.
   *
   * So `ancestry` climbs from the page's own rows through the prerequisites they wait on, and the
   * walk runs inside that closure. The level it produces is the SAME NUMBER, not an approximation:
   * a longest path ending at a page row is made entirely of that row's ancestors, `ancestry` is
   * closed under taking prerequisites, so every path the project-wide walk could have found is
   * inside the closure, and a closure node with no in-closure prerequisite has none in the project
   * either. Measured on that project: 55.6 s -> 0.3 s with all 200 rows byte-identical, and the
   * closure of its deepest page is 2,984 of 109,872 tasks.
   *
   * The recursive term joins `task_dependency` directly rather than scanning the `edge` CTE, which
   * is what lets each level cost an index probe per frontier row instead of re-sorting the whole
   * edge set once per level — the same rewrite, and the same reason, as the walk in
   * `projectTaskDependencyFactsSql`.
   */
  private async taskDependencyFields(
    ownerId: string,
    projectId: string,
    taskIds: string[],
  ): Promise<Map<string, ProjectTaskDependencyFields>> {
    if (taskIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<Array<ProjectTaskDependencyRow>>(Prisma.sql`
      WITH RECURSIVE
      "page" AS (
        SELECT t."id", t."verifies_task_id"
          FROM "task" t
         WHERE t."owner_id" = ${ownerId}::uuid AND t."project_id" = ${projectId}::uuid
           AND t."id" IN (${Prisma.join(taskIds)})
      ),
      -- Every task of this project that a row of this page waits on, transitively. UNION dedupes
      -- by task, so this costs the closure once and terminates on a cycle rather than needing the
      -- fence the level walk below carries.
      "ancestry" AS (
        SELECT s."id" FROM "page" s
         UNION
        SELECT d."depends_on_task_id"
          FROM "ancestry" a
          JOIN "task_dependency" d ON d."task_id" = a."id"
          JOIN "task" q ON q."id" = d."depends_on_task_id"
           AND q."owner_id" = ${ownerId}::uuid AND q."project_id" = ${projectId}::uuid
      ),
      "inbound" AS (
        SELECT d."task_id" AS "id", COALESCE(p."status"::text, 'FAILED') AS "status",
               -- §2.5 J9, the same predicate the dispatch gate reads. Without it this tally says
               -- READY about a task every door that starts it calls BLOCKED, which is one screen
               -- telling a person to wonder why nothing is starting.
               ${Prisma.raw(prerequisiteLandedSql('p', 'd'))} AS "landed",
               -- §13.3 DEP, the same epoch the dispatch gate reads, on the same row: the tail the
               -- edge resolves to. s is the WAITING task, which is what exempts a check from
               -- waiting for the subject it checks — the same self-exemption dependenciesSatisfied
               -- passes to the runtime gate.
               ${Prisma.raw(verificationEpochOpenSql('p', 's'))} AS "epochOpen",
               ${Prisma.raw(verificationEpochNeedsHumanSql('p', 's'))} AS "needsHuman"
          FROM "task_dependency" d
          JOIN "page" s ON s."id" = d."task_id"
          LEFT JOIN "task" p
            ON p."id" = task_dependency_tail_id(d."depends_on_task_id")
           AND p."owner_id" = ${ownerId}::uuid
      ),
      "tally" AS (
        SELECT "id",
               COUNT(*)::int AS "prerequisiteCount",
               COUNT(*) FILTER (WHERE "status" NOT IN ('DONE', 'CANCELLED'))::int AS "unmetCount",
               COUNT(*) FILTER (WHERE "status" IN ('CANCELLED', 'FAILED'))::int AS "terminalCount",
               COUNT(*) FILTER (WHERE "status" = 'DONE')::int AS "doneCount",
               COUNT(*) FILTER (WHERE NOT "landed")::int AS "unlandedCount",
               COUNT(*) FILTER (WHERE "status" = 'DONE' AND NOT "landed")::int AS "landingWaitCount",
               COUNT(*) FILTER (WHERE NOT "epochOpen")::int AS "unverifiedCount",
               COUNT(*) FILTER (WHERE "needsHuman")::int AS "stalledCount"
          FROM "inbound"
         GROUP BY "id"
      ),
      "outbound" AS (
        SELECT d."depends_on_task_id" AS "id", COUNT(*)::int AS "blocksCount"
          FROM "task_dependency" d
          JOIN "page" s ON s."id" = d."depends_on_task_id"
          JOIN "task" c ON c."id" = d."task_id" AND c."owner_id" = ${ownerId}::uuid
         GROUP BY d."depends_on_task_id"
      ),
      "edge" AS (
        SELECT d."task_id", d."depends_on_task_id"
          FROM "task_dependency" d
          JOIN "ancestry" a ON a."id" = d."task_id"
          JOIN "ancestry" b ON b."id" = d."depends_on_task_id"
      ),
      "walk" AS (
        SELECT a."id", 0 AS "lvl"
          FROM "ancestry" a
         WHERE NOT EXISTS (SELECT 1 FROM "edge" e WHERE e."task_id" = a."id")
         UNION
        SELECT d."task_id", w."lvl" + 1
          FROM "walk" w
          JOIN "task_dependency" d ON d."depends_on_task_id" = w."id"
          JOIN "ancestry" a ON a."id" = d."task_id"
         -- A DAG's longest path is shorter than its node count, so this bound is unreachable by a
         -- well-formed graph and is the fence that stops a cycle that slipped past the write-side
         -- check from spinning here forever.
         WHERE w."lvl" < (SELECT COUNT(*) FROM "ancestry")
      ),
      "topo" AS (SELECT "id", MAX("lvl")::int AS "topoLevel" FROM "walk" GROUP BY "id")
      SELECT s."id",
             COALESCE(t."unmetCount", 0) AS "unmetCount",
             COALESCE(o."blocksCount", 0) AS "blocksCount",
             COALESCE(p."topoLevel", 0) AS "topoLevel",
             COALESCE(t."prerequisiteCount", 0) AS "prerequisiteCount",
             COALESCE(t."terminalCount", 0) AS "terminalCount",
             COALESCE(t."doneCount", 0) AS "doneCount",
             COALESCE(t."unlandedCount", 0) AS "unlandedCount",
             COALESCE(t."landingWaitCount", 0) AS "landingWaitCount",
             COALESCE(t."unverifiedCount", 0) AS "unverifiedCount",
             COALESCE(t."stalledCount", 0) AS "stalledCount"
        FROM "page" s
        LEFT JOIN "tally" t ON t."id" = s."id"
        LEFT JOIN "outbound" o ON o."id" = s."id"
        LEFT JOIN "topo" p ON p."id" = s."id"
    `);
    return new Map(
      rows.map((row) => [
        row.id,
        {
          unmetCount: row.unmetCount,
          blocksCount: row.blocksCount,
          topoLevel: row.topoLevel,
          landingWaitCount: row.landingWaitCount,
          dependencyState: projectTaskDependencyState({
            prerequisites: row.prerequisiteCount,
            terminal: row.terminalCount,
            done: row.doneCount,
            unlanded: row.unlandedCount,
            unverified: row.unverifiedCount,
            stalled: row.stalledCount,
          }),
        },
      ]),
    );
  }

  /**
   * This project's dependency graph, folded to something a canvas can hold.
   *
   * Its own endpoint rather than `GET /tasks/:id/dependency-graph` pointed at the project's first
   * task, which was the cheaper option and was evaluated first. Three things make that endpoint
   * answer a different question than this page asks:
   *   - it is a breadth-first walk out of ONE focus, so what comes back is that task's weakly
   *     connected component. A project's unconnected tasks are simply not in the picture, and a
   *     picture that silently omits tasks is worse on a project page than no picture;
   *   - its traversal is scoped by `ownerId` and never by project (`tasks.service.ts`), so a
   *     dependency filed across a project boundary drags the neighbouring project's tasks in;
   *   - its depth is capped at `MAX_DEPENDENCY_GRAPH_MAX_DEPTH` (32), and a chain-shaped project
   *     of 118 tasks is 117 levels deep.
   *
   * ## Marks, not rows
   *
   * What comes back is `marks`: a mark is one task, or a folded run of them, or one stage of a
   * motif that repeats across the project (`project-graph-fold.ts` decides which, and why). This
   * replaced a plain `take: 500` ordered by `created_at`, which was truncation by clock — on the
   * 23,442-task batch project here it drew 500 arbitrary tasks, silently dropped 22,942, and the
   * 500 it drew were 125 disconnected stubs of a pipeline. Folding that same project answers with
   * eight marks that account for every one of its tasks.
   *
   * `truncated` now means only what its name says: the project is larger than one request reads,
   * or its fold is larger than one response carries. Neither has ever been true in this database.
   *
   * ## Live runs
   *
   * Each mark carries `running` / `queued` from the Sessions on its tasks, not just the task's
   * stored status — see `liveTaskState` below for why the column alone cannot say whether a task
   * is being worked on.
   *
   * An edge with one end outside the project is dropped rather than drawn to a stub node: it
   * belongs to another project's plan, and a node this page cannot open is worse than a missing
   * line. What a task waits on across that boundary is what the task page's `dependencyState`
   * already reports.
   */
  async dependencyGraph(ownerId: string, projectId: string) {
    await this.assertOwned(ownerId, projectId);

    // One row past the ceiling, so a project too large to answer for is REPORTED as truncated
    // rather than served short and read as the whole plan.
    const rows = await this.prisma.task.findMany({
      where: { ownerId, projectId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: PROJECT_GRAPH_MAX_TASKS + 1,
      select: {
        id: true,
        title: true,
        status: true,
        parentTaskId: true,
        createdAt: true,
        completionCriterion: true,
        autoRunWhenReady: true,
      },
    });
    const overCeiling = rows.length > PROJECT_GRAPH_MAX_TASKS;
    const rowsInGraph = overCeiling ? rows.slice(0, PROJECT_GRAPH_MAX_TASKS) : rows;
    const [liveByTaskId, workStates] = rowsInGraph.length
      ? await Promise.all([
          this.liveTaskState(ownerId, projectId),
          readProjectTaskWorkStates(
            this.prisma,
            ownerId,
            projectId,
            rowsInGraph.map((task) => task.id),
          ),
        ])
      : [
          new Map<string, TaskRunOverlay>(),
          new Map(),
        ];
    const tasks = rowsInGraph.map(({ createdAt: _createdAt, ...task }) => ({
      ...task,
      ...(liveByTaskId.get(task.id) ?? {}),
      ...(workStates.get(task.id) ?? {}),
    }));

    // Scoped by the two ends' project rather than by a list of task ids: the id list would be as
    // long as the project, and a 23,442-element `IN` is a query plan nobody wants.
    //
    // ...and, once the node read has truncated, by the same window it truncated to. An edge with
    // an end past the ceiling is one `foldProjectGraph` discards — it keeps only edges whose two
    // ends are both drawn — so this drops exactly those and nothing else, rather than capping the
    // edge count at a number of its own. That distinction is the whole point: an edge cap ordered
    // by `created_at` would drop the NEWEST edges, including edges between two tasks this graph
    // does draw, and leave the picture disconnected while `truncated` went on meaning only "too
    // many tasks". On the 109,874-task project here the endpoint reads 109,710 edges to draw at
    // most 49,922 of them. The window is the keyset spelling of the node read's own ORDER BY.
    const boundary = overCeiling ? rowsInGraph[rowsInGraph.length - 1] : null;
    const withinGraph = boundary
      ? {
          OR: [
            { createdAt: { lt: boundary.createdAt } },
            { createdAt: boundary.createdAt, id: { lte: boundary.id } },
          ],
        }
      : {};
    const dependencies = tasks.length
      ? await this.prisma.taskDependency.findMany({
          where: {
            task: { ownerId, projectId, ...withinGraph },
            dependsOnTask: { ownerId, projectId, ...withinGraph },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { taskId: true, dependsOnTaskId: true },
        })
      : [];

    const fold = foldProjectGraph(
      tasks,
      // `depends_on_task_id` is the PREREQUISITE and `task_id` is the task waiting on it — the
      // opposite order to how the column names read, and the one thing here that is easy to get
      // backwards. Arrows flow prerequisite -> dependent, so the prerequisite is the source.
      dependencies.map((edge) => ({
        sourceTaskId: edge.dependsOnTaskId,
        targetTaskId: edge.taskId,
      })),
    );

    return {
      marks: fold.marks,
      edges: fold.edges,
      taskCount: fold.taskCount,
      folded: fold.folded,
      truncated: overCeiling || fold.truncated,
      limits: { maxTasks: PROJECT_GRAPH_MAX_TASKS, maxMarks: DEFAULT_FOLD_OPTIONS.maxMarks },
    };
  }

  /**
   * Which of this project's tasks have a run on them right now: `running` = a work Session
   * carrying it (a turn executing, or the session parked waiting for something that will wake it),
   * `queued` = a PENDING one, plus why it is running and whether its background jobs went quiet.
   *
   * The graph needs this because `Task.status` does not carry it. Dispatch opens a Session and
   * leaves the row `OPEN` — only `reclaimStalledTask` and a retry ever write `IN_PROGRESS` — so a
   * project graph drawn from the column alone reports the task somebody is watching as untouched,
   * which is exactly the state a reader opens the picture to find.
   *
   * The same flags, derived from the same carriers (`sessions/task-work-carrier.ts`), as
   * `TasksService.withRunning`: the task list, the task-rooted graph and this canvas must not
   * describe one running task in three ways. Scoped by the tasks' PROJECT rather than by their
   * ids, for the reason the edge query is — the id list is as long as the project, and a
   * 23,442-element `IN` is a query plan nobody wants.
   */
  private async liveTaskState(
    ownerId: string,
    projectId: string,
  ): Promise<Map<string, TaskRunOverlay>> {
    const carriers = await readTaskWorkCarriers(
      this.prisma,
      Prisma.sql`carrier."owner_id" = ${ownerId}::uuid
        AND carrier."task_id" IN (
          SELECT project_task."id" FROM "task" project_task
           WHERE project_task."owner_id" = ${ownerId}::uuid
             AND project_task."project_id" = ${projectId}::uuid)`,
    );
    return new Map([...carriers].map(([taskId, carrier]) => [taskId, taskRunOverlay(carrier)]));
  }

  /**
   * The parent a subtask page may be asked for: a task this owner has, in THIS project.
   *
   * Both halves are checked in the one query that resolves it, so a parent in someone else's
   * account and a parent in the caller's own next project are the same 404 — an id that is not
   * part of this tree is not part of it, and saying which kind of not-part-of-it it was would
   * answer a question about another project's contents.
   */
  private async assertParentInProject(
    ownerId: string,
    projectId: string,
    parentId: string,
  ): Promise<string> {
    const parent = await this.prisma.task.findFirst({
      where: { id: parentId, ownerId, projectId },
      select: { id: true },
    });
    if (!parent) throw new NotFoundException('parent task not found');
    return parent.id;
  }

  /**
   * A task status, or a 400 naming the ones that exist.
   *
   * Only the real `TaskStatus` values: `GET /tasks/page` also answers to RUNNABLE, RUNNING and
   * ONGOING, and those are questions about runs and tabs rather than about a tree. An unknown
   * value is refused rather than ignored, for the reason the project filter refuses one — a
   * silently dropped filter reports the unfiltered tree as if it were the answer.
   */
  private static parseTaskStatus(status?: string): TaskStatus | undefined {
    if (status === undefined || status.trim() === '') return undefined;
    const value = status.trim().toUpperCase();
    if (!Object.values<string>(TaskStatus).includes(value)) {
      throw new BadRequestException(`status must be one of ${Object.values(TaskStatus).join(', ')}`);
    }
    return value as TaskStatus;
  }

  /**
   * The opening message of a project's coordinator.
   *
   * Self-contained, because the agent reading it has no idea which project it is in or that a
   * coordinator is a thing — so it names the project and carries its id, which is the only thing
   * in the message that ties the conversation back to a row.
   *
   * That id is spelled base62, the same as the `id` the agent gets back from `project_get`. Prose
   * is the one boundary `PublicIdInterceptor` cannot reach — it rewrites response *fields*, and a
   * message body is not one — so the encode happens here, where the id becomes text. An id worth
   * carrying is an id meant to be used, and a coordinator told one spelling and shown another has
   * no way to tell it is looking at its own project.
   *
   * It names the tools a coordinator actually has, and only those. `project_get`, the task tools
   * and `project_update` all reach a runner now, so the older wording — "assume you have nothing
   * that can change anything" — had stopped being caution and become a false statement: the one
   * session built to coordinate a project was the one told not to try. A prompt that undersells
   * the tools produces a coordinator that asks a human to do what it was handed the authority to
   * do; a prompt that oversells them produces an opening turn spent hunting for tools that are not
   * there, and then a confident report assembled from whatever it found instead. Both are wrong in
   * the same way, so this names the real set.
   *
   * Read before write, in that order, because neither the goal nor the acceptance criteria is
   * repeated in a task's description — a coordinator that starts by editing has nothing to have
   * based the edit on. And coordinating is not doing: the implementation belongs to each task's
   * own session, which is what having a project full of tasks is for.
   *
   * Still no promise of listing projects, opening another coordinator, or driving a runner
   * directly. None of those reaches a runner, and naming one would recreate the hunt. Deletion
   * does reach the runner now, but stays out of startup guidance: it is a destructive cleanup
   * operation for an explicit request, not part of ordinary coordination.
   */

  /** Each field is written only when the caller sent it, so cancelling a project cannot blank the
   * goal that says what it was for, and a rename cannot reopen it. A requested status change writes
   * nothing to the project's tasks (though CANCELLED is read by every door that starts one, which
   * then starts none: tasks/project-cancelled-dispatch.ts), and whether it is written at all turns
   * on who asks: refused whole when an acting session is on the request, written verbatim when
   * there is none, for `refuseProjectStatusWrite`'s reasons. Neither answer decides what DONE says:
   * that is projected from rows already committed by `projects/project-done-derived.ts`, on this
   * method's own post-commit edge as much as anywhere else. The one write it leaves standing is the
   * owner's Reopen project (`reopenRecord`): the project stays OPEN until the owner records it done,
   * the criteria change, or the facts of the work serving them do.
   *
   * `credential` is the user door's. A personal access token is refused `status`, `integration` and
   * `acceptanceCriteriaItems` whole, and the authorization set and `coordinatorAgentId`, as the
   * runner door refuses an agent them: they are the account owner's own decisions
   * (docs/personal-access-token-design.md §5.1). Every other field is a token's to write.
   *
   * An acting session is refused `status` the same way, and `integration` by FIELD rather than
   * whole: the line is still the owner's alone, while the merge check is written when a card the
   * owner has answered covers exactly this change (`assertIntegrationIsWrittenByItsOwner`). A token
   * stays refused the whole object, card or no card — it is not a session, so there is nothing for
   * a card to be bound to — which is the one asymmetry here.
   *
   * In a team the fields a token is refused are the person's the project answers to, and every other
   * field is any member's (`actorId`, docs/team-design.md §5). */
  async update(
    ownerId: string,
    id: string,
    dto: UpdateProjectDto,
    actingSessionId?: string,
    credential?: AuthCredential,
    actorId = ownerId,
    /** The runner an agent's call came from, which names no `actorId`: a team's audit log names the person behind it. */
    runner?: Runner,
  ) {
    const current = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: { id: true, coordinatorSessionId: true },
    });
    if (!current) throw new NotFoundException('project not found');
    ProjectsService.assertOneAcceptanceAuthoringShape(dto);
    if (dto.coordinatorEnabled !== undefined && dto.automatic !== undefined) {
      throw new BadRequestException(
        'send Automatic as one of `automatic` or `coordinatorEnabled`, not both: they name the same '
          + 'setting',
      );
    }
    ProjectsService.assertStatusIsNotWrittenFromASession(dto, actingSessionId);
    this.assertIntegrationIsWrittenByItsOwner(dto, actingSessionId);
    const ownerFields = {
      status: dto.status,
      integration: dto.integration,
      acceptanceCriteriaItems: dto.acceptanceCriteriaItems,
      ...ProjectsService.governanceFields(dto),
    };
    refuseOwnerFieldsToToken(credential, ownerFields);
    if (Object.values(ownerFields).some((value) => value !== undefined)) {
      await assertInCharge(this.prisma, ownerId, actorId, { projectId: id });
    }
    // An Automatic off is refused here, before anything is locked or written. An on is accepted and
    // is not a write: no column, no `configRevision` bump, no pause lifted, nobody told
    // (`project-always-automatic.ts`).
    refuseAutomaticOff(dto);
    await this.assertHumanOnlyProjectWrites(ownerId, dto, actingSessionId);

    const agentId =
      dto.coordinatorAgentId === undefined || dto.coordinatorAgentId === null
        ? (dto.coordinatorAgentId as null | undefined)
        : await this.resolveAgent(ownerId, dto.coordinatorAgentId);

    const authorizationWrites = ProjectsService.AUTHORIZATION_FIELDS.filter(
      (field) => dto[field] !== undefined,
    );

    const data: Prisma.ProjectUpdateInput = {
      ...(dto.title !== undefined ? { title: dto.title } : {}),
      ...(dto.status !== undefined ? { status: dto.status } : {}),
      // Who recorded a DONE is a fact about a DONE: a project this write takes out of it carries no
      // record of one (`project.done_*`, migration 0345).
      ...(dto.status !== undefined && dto.status !== SharedProjectStatus.DONE
        ? NO_DONE_RECORD
        : {}),
      ...(dto.status === SharedProjectStatus.DONE ? { doneById: actorId } : {}),
      ...(dto.goal !== undefined ? { goal: ProjectsService.blankToNull(dto.goal) } : {}),
      ...(dto.instructions !== undefined
        ? { instructions: ProjectsService.blankToNull(dto.instructions) }
        : {}),
      ...(dto.maxConcurrentTasks !== undefined
        ? { maxConcurrentTasks: dto.maxConcurrentTasks }
        : {}),
      ...(dto.sessionBudgetPerDay !== undefined
        ? { sessionBudgetPerDay: dto.sessionBudgetPerDay }
        : {}),
      // One bump per write of the authorization set, however many of its fields the write carried:
      // a revision is a version of that set, not a count of columns. `increment` rather than a
      // read-then-write, so two writes cannot land on the same number.
      ...(authorizationWrites.length > 0 ? { configRevision: { increment: 1 } } : {}),
    };

    // A title sync must lock Session (rank 30) before Project (rank 40). The pointer is discovered
    // optimistically, then verified under the project lock; a concurrent rotation makes us retry
    // with its winner rather than reverse the lock order or leave the new coordinator stale.
    let expectedCoordinatorSessionId = current.coordinatorSessionId;
    // Retried whole. The project row is locked and re-read inside the closure, and every field the
    // update derives — the managed title — comes from that read, so a re-run writes against the row
    // the winner left rather than an aborted attempt's row.
    const writeProject = (expectedSessionId: string | null) =>
      withTransactionRetry(this.prisma, async (tx) => {
        // Declared inside the closure, so a retried attempt reports the proposal IT filed rather
        // than one an aborted attempt wrote and PostgreSQL threw away.
        let held: HeldCriteriaEdit | null = null;
        if (dto.title !== undefined && expectedSessionId) {
          await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id" FROM "session"
             WHERE "id" = ${expectedSessionId}::uuid
             FOR UPDATE`);
        }
        // This project lock is the lock a coordinator has to take before committing anything the
        // fields above authorize. Taking it here is what makes "the user revoked it"
        // and "the coordinator acted on what it read" two orderings rather than an interleaving:
        // whichever commits first, the other sees it. It also fixes the order of the two writes
        // below (project before its team row), which is the order every path takes.
        const select = Prisma.sql`
          SELECT "config_revision", "status"::text AS "status",
                 "coordinator_session_id" AS "coordinator_session_id"
            FROM "project"
           WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid`;
        const [locked] = await tx.$queryRaw<Array<{
          config_revision: bigint;
          status: string;
          coordinator_session_id: string | null;
        }>>(Prisma.sql`${select} FOR NO KEY UPDATE`);
        if (!locked) throw new NotFoundException('project not found');
        if (
          dto.title !== undefined &&
          locked.coordinator_session_id !== expectedSessionId
        ) {
          throw new CoordinatorBindingChanged();
        }
        // Under the lock, so the comparison and the write cannot be separated by another writer.
        // Throwing here rolls the transaction back, which is the whole guarantee a stale write
        // needs: refused AND nothing written, including the team row below.
        ProjectsService.assertConfigRevision(dto.expectedConfigRevision, locked.config_revision, id);

        // The integration line, under its binding's own lock: rank 55, after the project row above
        // and before any criterion row below.
        if (dto.integration !== undefined) {
          await configureProjectIntegration(tx, {
            ownerId,
            projectId: id,
            settings: dto.integration,
          });
          await recordForTeam(tx, ownerId, runner ? () => personBehindAgent(tx, runner, actingSessionId) : actorId, 'team.landing_rules_changed', { projectId: id });
        }

        // Definitions change under the already-held project lock. Nothing derives from them any
        // more: 0229 removed the evaluator that used to re-judge a project when its exam changed.
        //
        // An ADDITIVE edit — the ruler walking toward strictness — takes effect where it is made,
        // and takes effect completely: the definition trigger moves `revision` and `content_hash`,
        // so the next read of the standard set's seal is already the new one and an owner
        // confirmation of the old one reads STALE from that moment. Nothing re-seals, and nothing
        // carries a confirmation forward — a set the owner has not seen is not a set the owner
        // confirmed.
        //
        // A WEAKENING edit does not reach the write at all. It becomes one proposal row under the
        // same project lock — so the baseline it names is the set that stood when it was composed,
        // and not one a concurrent edit moved between the classification and the filing — and the
        // criteria this method goes on to return are the ones that were already there.
        if (dto.acceptanceCriteriaItems !== undefined) {
          const edit = await ProjectsService.resolveAcceptanceEdit(
            tx, id, dto.acceptanceCriteriaItems,
          );
          if (edit.direction === 'ADDITIVE') {
            await ProjectsService.replaceAcceptanceDefinitions(
              tx, id, ownerId, edit, actingSessionId ?? null,
            );
          } else {
            held = await ProjectsService.holdWeakeningAcceptanceEdit(
              tx, ownerId, id, edit, actingSessionId, actorId,
            );
          }
        }

        if (agentId !== undefined) {
          await ProjectsService.writeCoordinatorAgent(tx, ownerId, id, agentId);
        }
        const reopen = await ProjectsService.reopenRecord(
          tx, ownerId, id, dto.status, locked.status, credential,
        );
        // A write that takes the project out of DONE or CANCELLED answers every agent's waiting request to reopen it
        // (PROJECT_REOPEN, docs/project-reopen-request-design.md §4.3), in this transaction: no card stays up for a
        // project that is already open.
        const reopened = dto.status === SharedProjectStatus.OPEN && locked.status !== SharedProjectStatus.OPEN;
        const reopenRequests = reopened
          ? await settlePendingProjectReopens(tx, ownerId, id, 'DONE', {
            resolvedByUserId: credential?.kind === 'LOGIN' ? actorId : null,
            resolutionNote: PROJECT_REOPEN_NOTES.reopenedFromPage,
          }, new Date())
          : [];
        const project = await tx.project.update({
          where: { id },
          data: { ...data, ...reopen },
          omit: NOT_IN_THE_PROJECT_DOCUMENT,
          include: {
            ...COORDINATION_INCLUDE,
            acceptanceCriterionDefinitions: ACCEPTANCE_DEFINITIONS_INCLUDE,
          },
        });
        let changedSessionId: string | null = null;
        if (dto.title !== undefined && locked.coordinator_session_id) {
          await tx.session.updateMany({
            where: {
              id: locked.coordinator_session_id,
              ownerId,
              titleManagedByProject: true,
            },
            data: { title: coordinatorSessionTitle(dto.title) },
          });
          // Even an unmanaged coordinator did visibly change: its projected `projectTitle` did.
          // Publish after commit so list/detail clients refresh the backlink as well as the title.
          changedSessionId = locked.coordinator_session_id;
        }
        return { project, changedSessionId, held, reopenRequests, reopened };
      }, loggedRetry(this.logger, 'projects.update'));
    try {
      let projectResult: {
        project: ProjectMutationPayload;
        changedSessionId: string | null;
        held: HeldCriteriaEdit | null;
        reopenRequests: SettledProjectReopen[];
        reopened: boolean;
      } | null = null;
      for (let bindingAttempt = 1; bindingAttempt <= 4; bindingAttempt += 1) {
        try {
          projectResult = await writeProject(expectedCoordinatorSessionId);
          break;
        } catch (e) {
          if (!(e instanceof CoordinatorBindingChanged)) throw e;
          if (bindingAttempt === 4) {
            throw new ConflictException(
              'this project’s coordinator kept changing while its title was updated — try again',
            );
          }
          const refreshed = await this.prisma.project.findFirst({
            where: { id, ownerId },
            select: { coordinatorSessionId: true },
          });
          if (!refreshed) throw new NotFoundException('project not found');
          expectedCoordinatorSessionId = refreshed.coordinatorSessionId;
        }
      }
      if (!projectResult) throw new CoordinatorBindingChanged();
      const { project, changedSessionId, held, reopenRequests, reopened } = projectResult;
      if (changedSessionId) this.sessions?.announceProjectSessionChanged?.(changedSessionId);
      // The answered reopen requests' askers read their waiting state again; the delivery worker's poll sends the endings.
      if (reopenRequests.length > 0) {
        this.realtime?.publishOwnerSignalChanged(ownerId, reopenRequests.flatMap((request) => request.askers));
      }
      // Post-commit edge: a project written DONE stages nothing more.
      if (dto.status === SharedProjectStatus.DONE) await endStagingAfterDone(this.prisma, id);
      // Post-commit edge: reopening a project with uncovered staged work re-wakes its coordinator
      // under the new reopen episode so it can submit a landing candidate.
      if (reopened) {
        await this.completionInputs?.routeLandingWorkReady([id]).catch((error: unknown) => {
          this.logger.warn(
            `LANDING_WORK_READY delivery after reopening project ${id} failed: ${
              (error as { message?: string })?.message ?? String(error)
            }`,
          );
        });
      }
      // A held edit is a new question on the owner's pending criteria decisions. The nudge names
      // the project and nothing else: the proposal, and the key that answers it, stay on the
      // owner's own read.
      if (held) {
        this.realtime?.publishForUser(ownerId, RunEventType.PROJECT_CRITERIA_DECISIONS_CHANGED, id);
        // And translated for the owner in the background, when their translation is on (decision 1A).
        const { intentId } = held;
        void workTranslation(this.prisma, ownerId, { projectId: id })
          .then((target) => { if (target) this.queueProposalTranslation(ownerId, id, intentId, target.langs, target.inTeam); })
          .catch((error: Error) => this.logger.warn(`translating proposal ${intentId} failed to queue: ${error.message}`));
      }
      // The criteria a project states are one of the two facts its `status` is projected from, and
      // this write is the only thing that moves them — when it moves them at all. A HELD edit
      // moved none of them, so there is nothing to re-project and no reason to re-decide a column
      // the owner may have just written by hand.
      if (dto.acceptanceCriteriaItems !== undefined && !held) {
        await this.reprojectProjectStatus(ownerId, id);
        // And the same applied edit may have reworded or deleted a criterion some task's unanswered
        // evidence is bound to: told to whoever can file it again, after the commit.
        await this.tellUndecidableEvidenceOfProject(ownerId, id);
      }
      if (dto.status === ProjectStatus.DONE || dto.status === ProjectStatus.CANCELLED) {
        this.push?.scheduleBadgeSync(ownerId);
      }
      // Spread rather than nested, and only when there IS one: a caller whose edit was applied
      // sees exactly the response it saw before this existed, and a caller whose edit was held
      // cannot read the criteria in this body without the field that says they are the OLD ones.
      const updated = withAcceptanceDefinitions(withCoordination(project));
      return held ? { ...updated, acceptanceCriteriaHold: held } : updated;
    } catch (e) {
      // The partial unique index behind "one coordinator per project", reached only by a second
      // writer that got between the read and the write above. Reported as the rule it is rather
      // than as a 500 — the caller can re-read and decide.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(
          'this project already has a coordinator agent — re-read it and set the one you meant',
        );
      }
      // A foreign key that no longer resolves: the agent was deleted between the check and the
      // write. Same answer as naming a deleted one outright.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
        throw new BadRequestException(ProjectsService.NO_SUCH_AGENT);
      }
      throw e;
    }
  }

  /**
   * `POST /projects/:id/pause` — Pause project: nothing starts the project's tasks by itself, an
   * agent's `task_start` is refused, and Automatic merges nothing into main; runs already going
   * finish, and the owner's own Run still starts a task (`project-pause.ts`,
   * `tasks/project-pause-dispatch.ts`). A changed press leaves one fact-keyed notification on its
   * existing live coordinator conversation; it is not a wake event and asks the coordinator to do
   * nothing.
   *
   * The owner's alone: a request carrying an acting session is refused 403 before anything is read.
   * A project nobody has started is refused 409 PROJECT_NOT_STARTED — it runs nothing by itself
   * already, and a pause left on it would still stand after the owner pressed Start. Pausing a
   * paused project changes nothing, except that a pause the older Automatic switch wrote, or the
   * orphan sweep wrote over an ended coordinator, becomes the owner's, which neither that switch nor
   * the coordinator coming back can then lift.
   */
  async pause(ownerId: string, id: string, actingSessionId?: string, actorId = ownerId): Promise<ProjectPauseState> {
    ProjectsService.refusePauseFromSession(actingSessionId);
    await assertInCharge(this.prisma, ownerId, actorId, { projectId: id });
    const written = await withTransactionRetry(
      this.prisma,
      (tx) => ProjectsService.writePause(tx, ownerId, id, 'PAUSE'),
      loggedRetry(this.logger, 'projects.pause'),
    );
    return this.afterPause(ownerId, id, 'PAUSE', written);
  }

  /**
   * `POST /projects/:id/resume` — Resume project: the project moves by itself again, whichever way
   * it was paused. The owner's alone, like the pause. A changed press tells its existing live
   * coordinator which tasks move automatically and which still wait to be started by hand.
   * Resuming a project that is not paused changes nothing and says so.
   *
   * What the pause held is not replayed here: the automatic doors re-read the project on their own
   * next pass — the sweep within the minute, a prerequisite finishing at once — and start what is
   * ready then.
   */
  async resume(ownerId: string, id: string, actingSessionId?: string, actorId = ownerId): Promise<ProjectPauseState> {
    ProjectsService.refusePauseFromSession(actingSessionId);
    await assertInCharge(this.prisma, ownerId, actorId, { projectId: id });
    const written = await withTransactionRetry(
      this.prisma,
      (tx) => ProjectsService.writePause(tx, ownerId, id, 'RESUME'),
      loggedRetry(this.logger, 'projects.resume'),
    );
    return this.afterPause(ownerId, id, 'RESUME', written);
  }

  /**
   * `POST /projects/:id/criteria/:criterionKey/move` — the done card's "Move to a follow-up…": one
   * unmet criterion of this project and its serving tasks that are not DONE or CANCELLED, moved to
   * `toProjectId` or to a project this move creates (`newProject`), in ONE transaction.
   * `criterion-move.ts` says what moves, what stays and every refusal.
   *
   * The owner's alone: a request made from a session is refused 403 before anything is read. No
   * session may move work across projects without the owner's answer (project_crossings), and this
   * move IS that answer, so there is no coordinator door to it.
   *
   * Locks, in the canonical order: the owner's rows (10 and 12, the task-graph mutex, which also covers the
   * new project's foreign key), both projects FOR NO KEY UPDATE sorted (40), the source's serving
   * tasks FOR UPDATE NOWAIT sorted (50, CRITERION_MOVE_BUSY rather than a wait), and then the rows
   * written under them. Every refusal is decided under those locks before the first write.
   */
  async moveCriterion(
    ownerId: string,
    projectId: string,
    criterionKey: string,
    dto: MoveCriterionDto,
    actingSessionId?: string,
    credential?: AuthCredential,
    /** The member moving it, who asked for the project the move makes. */
    actorId: string = ownerId,
  ): Promise<MoveCriterionResult> {
    if (actingSessionId?.trim()) {
      throw new ForbiddenException({
        code: 'CRITERION_MOVE_OWNER_ONLY',
        message: 'Moving a criterion to another project is the account owner\'s own decision, so a '
          + 'request made from a session is refused. Nothing was written.',
      });
    }
    const badTarget = (message: string) => new BadRequestException({
      code: 'CRITERION_MOVE_TARGET_REQUIRED' satisfies MoveCriterionRefusal, message,
    });
    const toProjectId = typeof dto?.toProjectId === 'string' && dto.toProjectId.trim()
      ? dto.toProjectId.trim()
      : null;
    const newProject = dto?.newProject ?? null;
    if ((toProjectId === null) === (newProject === null)) {
      throw badTarget('name exactly one destination: toProjectId, or newProject with a title');
    }
    const newTitle = typeof newProject?.title === 'string' ? newProject.title.trim() : '';
    if (newProject && !newTitle) throw badTarget('the new project needs a title');
    let criterionId: string;
    let targetId: string | null;
    try {
      criterionId = toUuid(criterionKey);
      targetId = toProjectId === null ? null : toUuid(toProjectId);
    } catch {
      throw new NotFoundException('no such criterion or project');
    }
    if (targetId === projectId) {
      throw new BadRequestException({
        code: 'CRITERION_MOVE_SAME_PROJECT' satisfies MoveCriterionRefusal,
        message: 'the criterion is already in this project; choose another one or create a new one',
      });
    }
    // What each of the two is judged by changes, so both answer to the person moving it.
    await assertInCharge(this.prisma, ownerId, actorId, { projectId });
    if (targetId) await assertInCharge(this.prisma, ownerId, actorId, { projectId: targetId });

    const moved = await withTransactionRetry(this.prisma, async (tx) => {
      await lockOwnerTaskGraph(tx, ownerId);
      const locked = await tx.$queryRaw<Array<{ id: string; visibility: WorkVisibility }>>(Prisma.sql`
        SELECT "id", "visibility" FROM "project"
         WHERE "id" = ANY(${orderedIds([projectId, targetId])}::uuid[])
           AND "owner_id" = ${ownerId}::uuid
         ORDER BY "id"
         FOR NO KEY UPDATE`);
      if (locked.length !== (targetId ? 2 : 1)) throw new NotFoundException('project not found');
      const definition = await tx.projectAcceptanceCriterionDefinition.findFirst({
        where: { id: criterionId, projectId },
        select: { id: true },
      });
      if (!definition) throw new NotFoundException('this project states no such criterion');

      const serving = await tx.task.findMany({
        where: { ownerId, projectId, criterionDefinitionId: criterionId },
        select: { id: true },
      });
      try {
        await tx.$queryRaw`
          SELECT "id" FROM "task"
           WHERE "id" = ANY(${orderedIds(serving.map((task) => task.id))}::uuid[])
           ORDER BY "id"
           FOR UPDATE NOWAIT`;
      } catch (error) {
        if (!isLockNotAvailable(error)) throw error;
        throw new ConflictException({
          code: 'CRITERION_MOVE_BUSY' satisfies MoveCriterionRefusal,
          message: 'a task serving this criterion is being written right now (a run starting on it, '
            + 'most likely); nothing was written — try again in a moment',
          taskIds: serving.map((task) => task.id),
          itemIds: [],
        });
      }

      const facts = await readCriterionMoveFacts(tx, ownerId, { sourceId: projectId, targetId, criterionId });
      if (!facts) throw new NotFoundException('this project states no such criterion');
      const decided = planCriterionMove(facts);
      if ('refusal' in decided) {
        const { code, message, taskIds, itemIds } = decided.refusal;
        throw new ConflictException({ code, message: `${message}. Nothing was written.`, taskIds, itemIds });
      }

      const target = targetId ?? (await tx.project.create({
        data: {
          ownerId,
          requestedById: actorId,
          // Seen by whom the project it leaves is, so nobody loses sight of a task of theirs that moves with it.
          visibility: locked[0].visibility,
          title: newTitle,
          goal: ProjectsService.blankToNull(newProject?.goal ?? undefined),
          runtime: { create: {} },
        },
        select: { id: true },
      })).id;
      const seals = await writeCriterionMove(tx, ownerId, {
        sourceId: projectId, targetId: target, criterionId, plan: decided.plan, actorId,
      }, credential);
      return { target, plan: decided.plan, seals };
    }, loggedRetry(this.logger, 'projects.moveCriterion')).catch((error: unknown) => {
      // 0389's guard, reached only by a run claimed after the read above: the same refusal.
      if (error instanceof Error && error.message.includes('TASK_CLAIMED_PROJECT_MOVE')) {
        throw new ConflictException({
          code: 'CRITERION_MOVE_TASK_RUNNING' satisfies MoveCriterionRefusal,
          message: 'a task serving this criterion started a run while it was being moved. Nothing was written.',
          taskIds: [],
          itemIds: [],
        });
      }
      throw error;
    });

    // After the commit: the landing A had open for each moved task is not A's any more (the move
    // confirmation's rule), and both projects' derived status and done requests are read again.
    for (const taskId of moved.plan.movedTaskIds) {
      await settleTaskSegmentAfterMove(this.prisma, { ownerId, taskId, fromProjectId: projectId })
        .catch((e) => this.logger.warn(`landing settlement after criterion move failed: ${
          (e as { message?: string })?.message ?? String(e)}`));
    }
    await this.reprojectProjectStatus(ownerId, projectId);
    await this.reprojectProjectStatus(ownerId, moved.target);
    if (this.openItems && moved.plan.movedOpenItemIds.length > 0) {
      await this.openItems.deliverForItems(moved.plan.movedOpenItemIds)
        .catch((e) => this.logger.warn(`moved open items not delivered: ${
          (e as { message?: string })?.message ?? String(e)}`));
    }
    for (const id of [projectId, moved.target]) {
      this.realtime?.publishForUser(ownerId, RunEventType.PROJECT_CHANGED, id);
    }
    for (const taskId of [...moved.plan.movedTaskIds, ...moved.plan.keptTaskIds]) {
      this.realtime?.publishForUser(ownerId, RunEventType.TASK_CHANGED, taskId);
    }
    return {
      fromProjectId: projectId,
      toProjectId: moved.target,
      createdProject: targetId === null,
      criterionKey: criterionKeyOf(criterionId),
      movedTaskIds: moved.plan.movedTaskIds,
      keptTaskIds: moved.plan.keptTaskIds,
      movedOpenItemIds: moved.plan.movedOpenItemIds,
      fromCriteriaDigest: moved.seals,
    };
  }

  /**
   * `POST /projects/:id/sessions/complete` — Complete on a finished project's row
   * (docs/session-list-projects-design.md §3.6): its coordinator and its members still in Open, in
   * every workspace, moved to Completed together (`SessionsService.completeProjectSessions`), which
   * answers how many moved. Nothing moves them by itself: a coordinator still watching something
   * after its project is done is the owner's to put away when they choose.
   *
   * The owner's press: a request carrying an acting session is refused 403 before anything is read.
   */
  async completeSessions(ownerId: string, id: string, actingSessionId?: string, actorId = ownerId): Promise<{ completed: number }> {
    const session = actingSessionId?.trim();
    if (session) {
      throw new ForbiddenException({
        code: 'PROJECT_SESSIONS_COMPLETE_OWNER_ONLY',
        message:
          `this request carries the session header of ${session}, so an agent session is making it; `
          + "moving a finished project's sessions to Completed is the account owner's press, from the "
          + 'Orbit app with their own sign-in.',
      });
    }
    await assertInCharge(this.prisma, ownerId, actorId, { projectId: id });
    return this.sessions.completeProjectSessions(ownerId, id);
  }

  /** Refused whole before anything is read: a request from a session does not pause or resume. */
  private static refusePauseFromSession(actingSessionId: string | undefined): void {
    const refusal = projectPauseSessionRefusal(actingSessionId);
    if (refusal) throw new ForbiddenException(refusal);
  }

  /**
   * Both doors' write, inside their transaction: decided under the project lock (rank 40, the lock
   * `update` takes before it writes the same row), so a pause cannot interleave with the older
   * switch's pause or with a start.
   */
  private static async writePause(
    tx: Prisma.TransactionClient,
    ownerId: string,
    id: string,
    press: 'PAUSE' | 'RESUME',
  ): Promise<{
    row: ProjectPauseRow;
    moved: boolean;
    episodePausedAt: Date | null;
    pressedAt: Date | null;
  }> {
    const [locked] = await tx.$queryRaw<ProjectPauseRow[]>(Prisma.sql`
      SELECT "started_at" AS "startedAt", "paused_at" AS "pausedAt",
             "paused_reason" AS "pausedReason"
        FROM "project"
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
         FOR NO KEY UPDATE`);
    if (!locked) throw new NotFoundException('project not found');
    const pressedAt = new Date();
    const write = press === 'PAUSE' ? ownerPauseWrite(locked, pressedAt) : resumeWrite(locked);
    if (write === 'NOT_STARTED') {
      throw new ConflictException({
        code: 'PROJECT_NOT_STARTED',
        message:
          'This project has not been started, so there is nothing to pause: it runs nothing by '
          + 'itself until its owner starts it. Nothing was written.',
      });
    }
    if (!write) {
      return { row: locked, moved: false, episodePausedAt: locked.pausedAt, pressedAt: null };
    }
    await tx.project.update({ where: { id }, data: write });
    return {
      row: { ...locked, ...write },
      moved: true,
      // The durable identity of either notification is the pause episode this press wrote or
      // lifted. A legacy Automatic-off pause keeps its original instant when the owner claims it.
      episodePausedAt: press === 'PAUSE' ? write.pausedAt : locked.pausedAt,
      pressedAt,
    };
  }

  /** After the commit, and only when something changed: clients and the coordinator are told. */
  private async afterPause(
    ownerId: string,
    id: string,
    press: 'PAUSE' | 'RESUME',
    written: {
      row: ProjectPauseRow;
      moved: boolean;
      episodePausedAt: Date | null;
      pressedAt: Date | null;
    },
  ): Promise<ProjectPauseState> {
    const state = projectPauseState(id, written.row);
    if (!written.moved) return state;

    this.realtime?.publishForUser(ownerId, RunEventType.PROJECT_CHANGED, id);
    if (this.sessions && written.episodePausedAt && written.pressedAt) {
      const telling = press === 'PAUSE'
        ? tellCoordinatorProjectPaused(this.prisma, this.sessions, {
          ownerId,
          projectId: id,
          pausedAt: written.episodePausedAt,
        })
        : tellCoordinatorProjectStarted(this.prisma, this.sessions, {
          ownerId,
          projectId: id,
          start: {
            by: 'RESUME',
            pausedAt: written.episodePausedAt,
            at: written.pressedAt,
          },
        });
      await telling.catch((e) =>
        this.logger.warn(`coordinator not told project ${id} was ${
          press === 'PAUSE' ? 'paused' : 'resumed'}: ${
          (e as { message?: string })?.message ?? String(e)}`),
      );
    }
    return state;
  }

  /**
   * Re-project `project.status` from the criteria and the owner's confirmation, on the post-commit
   * edge of the write that just restated those criteria.
   *
   * WHY AN EDIT NEEDS AN EDGE AT ALL
   * --------------------------------
   * `project-done-derived.ts` projects the column from two committed facts, and the second of them
   * is a confirmation naming THE VERSION OF THE CRITERIA THAT STANDS TODAY. Replacing the
   * definitions moves that version, so a confirmation that was current one statement ago has
   * stopped counting and the projection stops saying DONE. The derivation says so either way —
   * `get` reads it live — but the STORED column is what `project_list` and the scope contract
   * consult, and without this it would go on asserting DONE until some unrelated task write or a
   * second confirmation happened along.
   *
   * ONLY WHEN THE CRITERIA WERE WRITTEN, which is where this differs from its siblings on the task
   * and merge-receipt edges. Those re-project every project their write touched, because which
   * projects a task write settled or unsettled is not something that write knows. This one does
   * know: the criteria are the only input to that projection any field of `UpdateProjectDto`
   * reaches, and re-projecting after an ordinary rename would also re-decide the column behind an
   * owner who had just written it by hand — a write r2 still allows, and not this method's to take
   * back. An edit that moves the criteria also ends any Reopen press standing on the old ones, which
   * the projection reads for itself.
   *
   * AFTER THE COMMIT and outside every transaction, for the reason `storeDerivedProjectStatus`
   * gives at length: it reads rows that have already committed, and anything landing between its
   * read and its statement only means the next edge re-derives from the newer rows. It carries no
   * `status` from any caller either, which is what lets it stand in the very method that hosts
   * r2's refusal — the DTO path above is untouched, and a session still cannot ask for this column.
   *
   * Logged, never raised: the criteria are already stated, and a projection that could not be
   * stored must no more un-state them than a wake that could not be delivered un-records a merge.
   */
  private async reprojectProjectStatus(ownerId: string, projectId: string): Promise<void> {
    await refreshProjectDone(this.prisma, ownerId, projectId, {
      sessions: this.sessions,
      push: this.push,
    }).catch((e) =>
      this.logger.warn(`derived project status not re-projected after a criteria edit: ${
        (e as { message?: string })?.message ?? String(e)}`),
    );
  }

  /**
   * The compare-and-swap every control write goes through, or nothing if the caller did not state
   * a revision.
   *
   * Not sending one is a legitimate request — it is what every client sent before this existed,
   * and what a caller with no reason to fence still sends. Sending one is a claim: "I composed
   * this against revision N". If the project has moved on, the edit is refused with both numbers
   * in the body, so the client can re-read, re-decide and retry rather than guess what changed.
   */
  private static assertConfigRevision(expected: string | undefined, actual: bigint, projectId: string): void {
    if (expected === undefined) return;
    if (expected === String(actual)) return;
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: 'STALE_CONFIG_REVISION',
      message:
        `this project is at configRevision ${actual}, not ${expected} — its coordination settings ` +
        'changed after you read them, so nothing was written',
      owner: 'USER',
      requiredAction: 're-read this project, decide against the current settings, and write again',
      expectedConfigRevision: expected,
      configRevision: String(actual),
      // The project to re-read before deciding again (refusal-recovery.ts, REREAD_AND_DECIDE).
      projectId,
    });
  }

  /**
   * The workspace behind a `coordinatorAgentId`, or a 400 naming what is wrong with it.
   *
   * An Agent is a `workspace` row today (MCP `agent_list`, `orbit agent` and `task.assigneeId` all
   * mean this table), so this is the same ownership-and-liveness check every other agent-shaped id
   * gets. Checked here rather than left to the foreign key because the foreign key cannot tell a
   * cross-tenant id from a deleted one, and both have to be refused with something the caller can
   * act on.
   */
  private async resolveAgent(ownerId: string, agentId: string): Promise<string> {
    // Never the owner's Drive-chat workspace, which takes no session but a Drive chat (visible-workspace.ts).
    const agent = await this.prisma.workspace.findFirst({
      where: { id: agentId, ownerId, ...VISIBLE_WORKSPACE },
      select: { id: true },
    });
    if (!agent) throw new BadRequestException(ProjectsService.NO_SUCH_AGENT);
    return agent.id;
  }

  /**
   * Set, replace or remove the project's coordinator — one row, whichever of the three it is.
   *
   * Replacing edits the existing row rather than deleting and re-inserting: the membership is the
   * identity, and a delete/insert pair would make a coordinator briefly absent inside the
   * transaction for no reason. Naming the agent that is already coordinating is a no-op, so a
   * client that replays its own request writes nothing.
   *
   * Setting or replacing re-checks the agent HERE, under a lock, and not only in `resolveAgent`
   * before the transaction started. Agents are soft-deleted, so the foreign key cannot refuse one:
   * it proves the row exists, which a soft-deleted row does. Without the lock the check and the
   * write straddle another transaction's delete, and the membership commits pointing at an agent
   * that is gone (validation 04, P1-03).
   */
  private static async writeCoordinatorAgent(
    tx: Prisma.TransactionClient,
    ownerId: string,
    projectId: string,
    agentId: string | null,
  ): Promise<void> {
    if (agentId !== null) await ProjectsService.lockLiveAgent(tx, ownerId, agentId);
    const current = await tx.projectMember.findFirst({
      where: { projectId, role: ProjectRole.COORDINATOR },
      select: { id: true, agentId: true },
    });
    // Every one of the four outcomes below is the owner deciding WHO, so every one of them records
    // that — in this transaction, next to the row it is about (validation 04R2, P1-04R2-01).
    // Without it the next writer that only knows the 0110 columns relocates the coordination
    // workspace and the database silently re-derives the identity from it, which is a change to
    // WHO that nobody authorized and that PAC R3 forbids inferring from WHERE.
    //
    // Naming the agent that is already coordinating is still a decision, so it is recorded even
    // though the membership row does not change: it is the one case the database cannot recognise
    // structurally, because a seat that equals the landing is exactly what a derivation looks
    // like. Clearing is recorded for the same reason — "this project has no coordinator" is a
    // choice a landing event must not answer by seating one.
    await ProjectsService.recordExplicitIdentity(tx, projectId);
    if (agentId === null) {
      if (current) await tx.projectMember.delete({ where: { id: current.id } });
      return;
    }
    if (current?.agentId === agentId) return;
    if (current) {
      await tx.projectMember.update({ where: { id: current.id }, data: { agentId } });
      return;
    }
    await tx.projectMember.create({
      data: { projectId, agentId, role: ProjectRole.COORDINATOR },
    });
  }

  /**
   * "This identity was chosen, not worked out" — the one fact `project` and `project_member` cannot
   * state between them.
   *
   * An upsert rather than an update: a project inserted by a binary that predates `project_runtime`
   * has no runtime row until the deferred trigger gives it one at COMMIT, which is after this runs.
   * Creating it here is not a race with that trigger — the trigger's own insert absorbs the
   * conflict — and it is the only way the choice being made now is on record by the time the same
   * COMMIT reconciles the project.
   *
   * `coordinatorIdentityLandingId` is cleared with it: it is the baseline a DERIVED identity is
   * measured against, and keeping a stale one next to an EXPLICIT source would be a second answer
   * to a question that now has one.
   */
  private static async recordExplicitIdentity(
    tx: Prisma.TransactionClient,
    projectId: string,
  ): Promise<void> {
    await tx.projectRuntime.upsert({
      where: { projectId },
      update: {
        coordinatorIdentitySource: ProjectIdentitySource.EXPLICIT,
        coordinatorIdentityLandingId: null,
      },
      create: {
        projectId,
        coordinatorIdentitySource: ProjectIdentitySource.EXPLICIT,
      },
    });
  }

  /**
   * Hold this agent still, alive, and the caller's, for the rest of the transaction.
   *
   * `FOR SHARE` rather than a plain read, and it is the whole fix. Deleting an agent is an UPDATE
   * of `deleted_at`, which takes `FOR NO KEY UPDATE` — a lock that conflicts with this one and not
   * with the `FOR KEY SHARE` the membership's foreign key takes by itself. So the two orderings
   * are now orderings rather than an interleaving:
   *
   *   * this transaction first — the delete waits behind it, then finds a coordinator membership
   *     and is refused (`WorkspacesService.remove`);
   *   * the delete first — this SELECT waits, re-evaluates its WHERE against the row the deleter
   *     committed (Postgres re-checks a locked row's qualifier), finds `deleted_at` set, returns
   *     nothing, and the membership is refused with the same 400 as naming a deleted agent.
   *
   * Neither order can commit a coordinator pointing at a deleted agent, and neither can deadlock:
   * this path takes the project's row lock and then an agent's, and the delete path takes an
   * agent's and never a project's.
   */
  private static async lockLiveAgent(
    tx: Prisma.TransactionClient,
    ownerId: string,
    agentId: string,
  ): Promise<void> {
    const held = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "workspace"
      WHERE id = ${agentId}::uuid AND "owner_id" = ${ownerId}::uuid AND "deleted_at" IS NULL AND "system_purpose" IS NULL
      FOR SHARE`;
    if (held.length === 0) throw new BadRequestException(ProjectsService.NO_SUCH_AGENT);
  }

  /**
   * Delete a project, but only while it is empty.
   *
   * A task's `projectId` is what the task is FOR, so there is no harmless way to remove a project
   * out from under one: detaching would erase that record invisibly (nothing about a project-less
   * task says it ever had a project), and deleting the tasks would destroy work nobody asked to
   * lose. Refusing is the only option that leaves the caller able to decide, so this reports how
   * many tasks are in the way and stops.
   *
   * The count and the delete run in one transaction that takes the project's row lock first. That
   * lock is what makes the check binding rather than advisory: inserting a task that references
   * this project takes FOR KEY SHARE on this very row, which FOR UPDATE conflicts with, so a
   * concurrent file-into-the-project either commits before the count sees it or waits behind the
   * delete and then fails its foreign key. (The same mechanism `TasksService.deleteAndStopRuns`
   * relies on for tasks and their sessions.)
   *
   * And if something still gets past all of that, `ON DELETE RESTRICT` refuses at the database.
   * P2003 is translated to the same 409 the check raises, so one race cannot produce two different
   * answers to the same question.
   */
  async remove(ownerId: string, id: string) {
    let releasedCoordinatorSessionId: string | null = null;
    let withdrawnReopenRequests: SettledProjectReopen[] = [];
    try {
      // Retried whole: a delete re-reads what it is deleting under the row lock, and deleting
      // something already gone is the same answer on any attempt.
      await withTransactionRetry(this.prisma, async (tx) => {
        const locked = await tx.$queryRaw<Array<{
          id: string;
          coordinator_session_id: string | null;
        }>>`
          SELECT id, "coordinator_session_id" FROM "project"
          WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
          FOR UPDATE`;
        if (locked.length === 0) throw new NotFoundException('project not found');
        releasedCoordinatorSessionId = locked[0].coordinator_session_id;
        const tasks = await tx.task.count({ where: { projectId: id } });
        if (tasks > 0) throw new ConflictException(this.notEmptyRefusal(id, tasks));
        // An agent's waiting request to reopen it has nothing left to reopen (PROJECT_REOPEN, design §4.3).
        const now = new Date();
        withdrawnReopenRequests = await settlePendingProjectReopens(tx, ownerId, id, 'WITHDRAWN', {
          resolutionNote: PROJECT_REOPEN_NOTES.projectDeleted,
        }, now);
        await settlePendingLandingPolicyChanges(tx, ownerId, id, {
          resolutionNote: LANDING_POLICY_CHANGE_NOTES.projectDeleted,
        }, now);
        await tx.project.delete({ where: { id } });
      }, loggedRetry(this.logger, 'projects.remove'));
    } catch (e) {
      // The database's own refusal, phrased as the endpoint's. Reached only by a writer that beat
      // the lock — but a 500 there would say "we broke" about a rule working exactly as intended.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
        throw new ConflictException(this.notEmptyRefusal(id));
      }
      throw e;
    }
    if (withdrawnReopenRequests.length > 0) {
      this.realtime?.publishOwnerSignalChanged(ownerId, withdrawnReopenRequests.flatMap((request) => request.askers));
    }
    if (releasedCoordinatorSessionId) {
      // The Project is already durably gone. Provenance cleanup is best effort: surfacing its
      // failure would tell the caller DELETE failed even though retrying can now only return 404.
      try {
        await this.sessions?.releaseProjectTitleManagement?.(ownerId, releasedCoordinatorSessionId);
      } catch (e) {
        this.logger.error(
          `project ${id} was deleted but coordinator session ${releasedCoordinatorSessionId} ` +
            'kept its internal managed-title marker',
          e instanceof Error ? e.stack : String(e),
        );
      }
      // The relation itself is list-visible even if the internal cleanup failed.
      this.sessions?.announceProjectSessionChanged?.(releasedCoordinatorSessionId);
    }
    return { ok: true };
  }

  /** One answer for both paths, so it does not depend on who noticed. Moving or deleting the tasks is
   *  the owner's decision (refusal-recovery.ts, PROJECT_NOT_EMPTY), never a side effect of the delete. */
  private notEmptyRefusal(projectId: string, tasks?: number): Record<string, unknown> {
    return codedRefusal(
      409,
      'PROJECT_NOT_EMPTY',
      `This project still holds ${tasks ?? 'one or more'} task(s) and cannot be deleted — ` +
        'move them to another project or delete them first',
      { projectId, taskCount: tasks },
    );
  }

  /**
   * The session this project is coordinated from, opening one if it has none it can still use.
   *
   * Resolve-or-create, for the reason `TaskListsService.console` is: the point of the binding is
   * that coming back to a project comes back to the same conversation, with the reasoning behind
   * everything decided in it still there. Calling this twice therefore returns one session and
   * says `created: false` the second time — it is not a "new coordinator" endpoint that happens to
   * be reachable twice.
   *
   * A project recorded from inside a session arrives here ALREADY bound, to the conversation it
   * was planned in (`createInSession`). So its first open creates nothing: the resolve branch
   * hands that session straight back, which is the whole of "do not open a second conversation
   * about work that has already been discussed in one".
   *
   * A bound session is reused even when it has FAILED: that is a terminal state Orbit revives with
   * a new turn, and the history is the thing worth keeping. A session the user put in Trash, or one
   * deleted out from under the pointer, earns a replacement — those are the cases where the
   * conversation is genuinely gone rather than merely finished.
   *
   * `intent` is the one other case, and the only one the caller has to ask for. A conversation that
   * is merely finished is not gone — it is the record of everything decided in it — but the project
   * it coordinates still has work. `replace` leaves it behind and opens the next one; `open` goes on
   * resolving, because it is the press behind every link to a coordinator and a reader who meant to
   * READ a conversation must never be the reason a second one exists.
   *
   * A `replace` aimed at a conversation that is still OPEN completes it first, in the same words its
   * own Complete button uses. Two reasons, and neither is politeness: a project may name exactly one
   * coordinator, so a bare pointer swap would leave a LIVE conversation silently demoted — still
   * being written to, no longer able to act (`coordinator-authority` reads the pointer) — and the
   * conversation being left behind deserves an ending rather than a discovery. The completion runs
   * AFTER the landing is resolved, so a project that could not have opened a replacement anywhere
   * does not lose the coordinator it has.
   *
   * What `open` deliberately will NOT do is move an existing coordinator. A request naming a
   * different workspace than the binding was made in is a 409, not a re-point: the conversation is
   * where the work was discussed, and relocating it is a decision someone has to make on purpose.
   * Moving the conversation itself is the session's Move (`SessionsService.move`), which takes the
   * project's coordination workspace along.
   *
   * A `replace` that names a workspace is that decision made on purpose: "start a new coordinator
   * THERE" (docs/mocks/coordinator-move-workspace). The outgoing conversation is completed where it
   * is, and the new one opens in the named workspace, which the pointer swap below records with it.
   * A `replace` that names none keeps the workspace where it was, as it always has.
   */
  async coordinator(
    ownerId: string,
    id: string,
    workspaceId?: string,
    intent: CoordinatorIntent = 'open',
    /**
     * A handoff this replacement completes (coordinator-handoff.service.ts): the note goes into the
     * successor's opening, and the handoff row turns COMPLETED in the swap's own transaction, naming
     * the successor and the waits that moved. Refused 409 when the project's coordinator is no longer
     * the one the handoff started from. Only with `replace`.
     */
    handoff?: CoordinatorHandoffBinding,
    /** What a plain `replace` opens the replacement on (the owner's pick on the replace card); a
     *  handoff names its own. Unvalidated input: read and checked here before anything ends. */
    successor?: unknown,
    /** The owner's first instruction to a plain `replace`'s new coordinator (the New Session page's draft): queued as
     *  their own next turn, after the opening, so the opening stays the platform's words. */
    firstMessage?: string,
    options?: {
      anchor?: () => Promise<AnchorSeed | null>;
      brief?: string;
      /** The member at the button: the sender of `firstMessage`. The coordinator itself is for the project's person. */
      actorId?: string;
    },
  ): Promise<{
    sessionId: string;
    created: boolean;
    workspaceId: string | null;
    /** Set when a first message was given: whether it was queued in the new coordinator. */
    firstMessageQueued?: boolean;
    /** How many of the outgoing coordinator's live (ACTIVE or PAUSED) watches now observe the new one; 0 unless this call swapped. */
    movedWatches: number;
  }> {
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: {
        id: true,
        title: true,
        // Whether the opening asks for a tier: the owner's smart model selection, the switch
        // delivery reads (`coordinator-opening.ts`).
        ...WORK_PREFERENCES,
        ...WORK_PEOPLE,
        ...PROJECT_FOLDER_SELECT,
        originSessionId: true,
        coordinatorSessionId: true,
        coordinatorWorkspaceId: true,
        // Both halves of the fold `deriveSessionLifecycleState` takes, rather than a second reading
        // of either: `archived_at` is the legacy mirror of `completed_at`, and a row written by an
        // older binary carries only that one.
        coordinatorSession: {
          select: { id: true, deletedAt: true, completedAt: true, archivedAt: true, workspaceId: true, folderId: true },
        },
      },
    });
    if (!project) throw new NotFoundException('project not found');
    if (handoff && (intent !== 'replace' || project.coordinatorSessionId !== handoff.fromSessionId)) {
      throw new ConflictException(
        'this project’s coordinator changed since the handover started — the handover was not completed',
      );
    }

    // Trashed, not merely ended: reviving a session out of Trash behind the user's back would undo
    // a deletion they performed deliberately.
    const standing =
      project.coordinatorSession && !project.coordinatorSession.deletedAt
        ? project.coordinatorSession
        : null;
    // Whether the conversation this call is leaving behind has already ended. Derived rather than
    // read off a column, so "is it finished" is answered here the way every other Session payload
    // answers it — `archived_at` is the legacy spelling and the fold covers both.
    const finished =
      standing != null
      && deriveSessionLifecycleState(standing) === SessionLifecycleState.COMPLETED;
    if (standing && intent === 'open') {
      // Only when BOTH are known. A workspace deleted since the binding leaves `null` here (the FK
      // is SET NULL), and "different from something we no longer know" is not a conflict anyone
      // could act on — so that case returns the coordinator it has, which re-points nothing.
      if (
        workspaceId &&
        project.coordinatorWorkspaceId &&
        workspaceId !== project.coordinatorWorkspaceId
      ) {
        throw new ConflictException(ProjectsService.ELSEWHERE);
      }
      return {
        sessionId: standing.id,
        created: false,
        workspaceId: project.coordinatorWorkspaceId,
        movedWatches: 0,
      };
    }

    // Where a coordinator opens — which on a project that has had one is not a decision this call
    // gets to make. See `coordinatorLanding`. Resolved BEFORE the completion below: this is the one
    // refusal a replacement can still meet, and meeting it after ending the outgoing conversation
    // would take a project's coordinator away and give it nothing back.
    const { workspaceId: runIn, fixed } =
      intent === 'replace' && workspaceId
        ? { workspaceId: await this.namedReplacementLanding(ownerId, workspaceId), fixed: false }
        : await this.coordinatorLanding(ownerId, project, workspaceId);
    // The replacement's model, when the owner named one — the last coordinator's may be the reason
    // for replacing it (its quota ran out). Checked here, before the completion below, for the same
    // reason as the landing: a pick that cannot start must not cost the project its coordinator.
    const pickedSuccessor = intent === 'replace' && !handoff ? readHandoffSuccessor(successor) : undefined;
    if (pickedSuccessor) await this.sessions.assertStartResolves(ownerId, { ...pickedSuccessor, workspaceId: runIn });
    const named = handoff?.successor ?? pickedSuccessor ?? null;
    // The effort the owner picked on the New Session page, on a plain replace only; '' or none is the model's default.
    const pickedEffort = intent === 'replace' && !handoff ? successorEffort(successor) : null;

    // The conversation being replaced is ENDED, in the same words and by the same method its own
    // Complete button uses. Not a courtesy: `project.coordinator_session_id` is what says who may
    // coordinate, so a swap that left this one open would demote a conversation still being written
    // to — it would go on being talked to and quietly stop being able to act. Already-completed is
    // the no-op case, and the one this call reached through the ordinary route.
    // A handoff's outgoing coordinator leaves its SubAgent runs and bg_run jobs running; their end wakes the
    // successor (docs/coordinator-handoff-v2-design.md §1).
    if (standing && !finished) await this.sessions.complete(ownerId, standing.id, { handingOver: handoff != null });

    // Ownership, soft-deletion, "is it disabled" and "is it bound to a runner" are all checked by
    // sessions.create, which is the only thing that may build a session row. Re-deriving any of
    // that here would be a second opinion on a question that already has an owner.
    //
    // Its refusals are translated on the FIXED path, and only there. A project choosing its first
    // workspace can be told plainly that the one it named is disabled or unbound, because the
    // caller can name another. A replacement cannot: the only workspace it is allowed to open in
    // is the one that will not have it, so "workspace is disabled" is the whole of the blocker —
    // the coordinator is unavailable until its owner rebinds it, which is a different sentence
    // with a different addressee. Anything that is not one of those two refusals is a fault rather
    // than a state of this project, and is left alone.
    // A successor opens with the project's state rendered in (docs/coordinator-handoff-v2-design.md
    // §3), read here, after the outgoing conversation is completed, so it is as of the swap. Every
    // successor, not only a handoff's: one opened by the owner's replace, a workspace switch or a
    // recovery has no note, and the digest is all it inherits of the decisions made before it —
    // including the owner's answers, which are no longer replayed to it one turn each (§5.2 R11).
    const openingHandoff = handoff || project.coordinatorSessionId
      ? { note: handoff?.note ?? null, digest: await readStateDigest(this.prisma, ownerId, project.id) }
      : null;
    const originSessionId = !openingHandoff ? project.originSessionId : null;
    const origin = originSessionId ? await this.prisma.session.findFirst({
      where: { id: originSessionId, ownerId },
      select: {
        coordinatorForProject: { select: { id: true } },
        task: { select: { projectId: true } },
        contextTask: { select: { projectId: true } },
      },
    }) : null;
    const landingPolicyRow = await this.prisma.projectLandingPolicy?.findUnique({
      where: { projectId: project.id },
      select: { confirmedAt: true },
    });
    const policySealed = landingPolicyRow?.confirmedAt != null;
    const previous = project.coordinatorSession;
    const keptFolderId = previous?.folderId && previous.workspaceId === runIn ? previous.folderId : null;
    let session: { id: string };
    try {
      session = await this.sessions.create(
        ownerId,
        {
          workspaceId: runIn,
          // A successor on what the owner named (on a handoff or the replace card), when they named something: the previous
          // coordinator's model may be the very reason for handing over. Otherwise the anchor below.
          ...(named?.engine ? { engine: named.engine } : {}),
          ...(named?.provider ? { provider: named.provider } : {}),
          ...(named?.model ? { model: named.model } : {}),
          ...(pickedEffort ? { effort: pickedEffort } : {}),
          // The folder the previous coordinator was filed in, when the next one runs in the same workspace: starting a new
          // coordinator does not move the project's conversation out of the folder its owner put it in.
          ...(keptFolderId ? { folderId: keptFolderId } : {}),
          title: coordinatorSessionTitle(project.title),
          prompt: buildCoordinatorOpening(
            project.title,
            project.id,
            modelRoutingEnabled(preferencesHolderOf(project)),
            openingHandoff,
            originSessionId ? {
              sessionId: originSessionId,
              projectId: origin?.coordinatorForProject?.id ?? origin?.task?.projectId ?? origin?.contextTask?.projectId,
              brief: options?.brief,
            } : null,
            policySealed,
            projectFolderNotGit(project),
          ),
        },
        // The opening is the platform's own words, not the owner's (0493, design §3.5).
        {
          source: 'user',
          titleManagedByProject: true,
          requestedById: personOf(project) ?? options?.actorId,
          promptByOrbit: true,
          openedBy: 'COORDINATOR',
          // A re-created or replacing coordinator starts where the one before it ran, not on the
          // workspace's newest conversation (docs/workspace-default-model-design.md §2.1). Read before
          // the pointer swap below, so it is the previous coordinator, trashed or completed.
          // A spin-off passes its own anchor resolving to the calling session's engine/provider/model.
          anchor: options?.anchor ?? (() => previousCoordinatorAnchor(this.prisma, project.id)),
        },
      );
    } catch (e) {
      if (fixed && (e instanceof ForbiddenException || e instanceof BadRequestException)) {
        throw ProjectsService.coordinatorUnavailable(
          `the workspace this project is coordinated in will not run a session (${
            (e.getResponse() as { message?: string }).message ?? e.message
          })`,
        );
      }
      throw e;
    }

    // Written only after the session exists, so a failed create leaves the project exactly as it
    // was rather than pointing at a session that was never made — and written as a compare-and-swap
    // against the pointer this call read, not as an unconditional update. Two people opening the
    // coordinator at once both see it unbound and both write; the swap is what makes exactly one
    // of those writes land, in the database rather than in this process.
    //
    // The condition is the value we READ rather than "still null", because the reuse path above
    // also replaces a trashed session — swapping on what we saw covers both without a second branch.
    //
    // A row lock held across the create would avoid the wasted session altogether. Not here, for
    // the reason the console gives: sessions.create is heavy, Prisma's interactive transactions
    // time out at five seconds, and holding a lock across one trades a rare harmless race for a
    // rarer and far more confusing failure.
    // `ownerId` is in the swap as well as the id. The project was resolved by owner above, so this
    // cannot currently narrow anything — it is here because this is a WRITE, and a write that
    // carries its own tenant scope stays correct if the read above is ever moved, cached or
    // refactored into something that does not.
    //
    // The swap and the rotation count are ONE statement, because the count is the DATABASE's:
    // `project_coordinator_rotation_count` (migration 0112) advances the generation on any update
    // that replaces one session pointer with a different one. A replacement that landed without
    // its count, or a count without its replacement, would each make the same generation describe
    // two different conversations — and a generation is what later keys are derived from, so two
    // runs would look like one. Written here, that held only while this service was the only
    // writer; written as a trigger, it holds for the 0110 binary still serving requests during a
    // rolling deploy as well (validation 04, P1-06).
    //
    // The pointer replacement remains one statement inside the transaction below: only a
    // REPLACEMENT counts, and the trigger's condition is the same one this code applied — a first
    // coordinator is generation 0, "the coordinator this project has always had".
    let claimed: { count: number; movedWatches: string[] };
    try {
      claimed = await withTransactionRetry(this.prisma, async (tx) => {
        // Updating the Project pointer re-checks its workspace FK. Hold the landing before any
        // Session (rank 15 → 30), and at FOR SHARE so a concurrent soft-delete/disable cannot turn
        // the freshly bound coordinator unavailable between validation and commit.
        const landing = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id" FROM "workspace"
           WHERE "id" = ${runIn}::uuid AND "owner_id" = ${ownerId}::uuid
             AND "deleted_at" IS NULL AND "system_purpose" IS NULL AND "enabled" = TRUE
           FOR SHARE`);
        if (landing.length === 0) {
          throw ProjectsService.coordinatorUnavailable(
            'the coordinator workspace changed while its conversation was being opened',
          );
        }
        // Candidate and previous Session rows first (rank 30), in stable UUID order so two
        // simultaneous rotations cannot each hold one and wait for the other. The expensive
        // session creation happened before this transaction; these locks cover only the CAS.
        const sessionIds = [...new Set(
          [project.coordinatorSessionId, session.id].filter((value): value is string => !!value),
        )].sort();
        await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id" FROM "session"
           WHERE "id" IN (${Prisma.join(sessionIds.map((value) => Prisma.sql`${value}::uuid`))})
           ORDER BY "id"
           FOR UPDATE`);

        // Then Project (rank 40). Re-read both pointer and title under this lock: the pointer is
        // the CAS identity, while the title may have changed since the candidate Session was
        // created. A winning bind therefore starts with the latest committed project name.
        const [locked] = await tx.$queryRaw<Array<{
          coordinator_session_id: string | null;
          title: string;
        }>>(Prisma.sql`
          SELECT "coordinator_session_id", "title"
            FROM "project"
           WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
           FOR NO KEY UPDATE`);
        if (!locked || locked.coordinator_session_id !== project.coordinatorSessionId) {
          return { count: 0, movedWatches: [] };
        }

        const swapped = await tx.project.updateMany({
          where: { id, ownerId, coordinatorSessionId: project.coordinatorSessionId },
          data: { coordinatorSessionId: session.id, coordinatorWorkspaceId: runIn },
        });
        if (swapped.count === 0) return { count: 0, movedWatches: [] };

        // A manual rename can race in the tiny create-before-bind window. It clears the managed
        // bit, so this conditional write honors that choice while still binding the conversation.
        await tx.session.updateMany({
          where: { id: session.id, ownerId, titleManagedByProject: true },
          data: { title: coordinatorSessionTitle(locked.title) },
        });
        let movedWatches: string[] = [];
        if (project.coordinatorSessionId && project.coordinatorSessionId !== session.id) {
          await tx.session.updateMany({
            where: { id: project.coordinatorSessionId, titleManagedByProject: true },
            data: { titleManagedByProject: false },
          });
          // The waits the outgoing coordinator set go to its successor, in this transaction: a
          // completed observer is refused every delivery (OBSERVER_SESSION_COMPLETED), so a
          // `task_await` left addressed to it would never wake anyone. Live ones only, ACTIVE and
          // PAUSED — a PAUSED watch keeps its state, since the statement writes only the observer; a
          // watch that has ended stays with the conversation it ended for. Rank 45, after the project
          // (40), rows locked in id order in one statement; the new observer's FK check is covered by
          // the Session lock already held.
          const moved = await tx.$queryRaw<Array<{ id: string; state: string }>>`
            UPDATE "watch" SET "observer_session_id" = ${session.id}::uuid, "updated_at" = now()
             WHERE "id" IN (
               SELECT "id" FROM "watch"
                WHERE "observer_session_id" = ${project.coordinatorSessionId}::uuid
                  AND "owner_id" = ${ownerId}::uuid AND "state" IN ('ACTIVE', 'PAUSED')
                ORDER BY "id"
                FOR UPDATE)
            RETURNING "id", "state"`;
          movedWatches = moved.map((row) => row.id);
          // Then the outgoing coordinator's scheduled wakeups and its wakeup loop (design v2 §1), still in
          // this transaction: a wakeup filed onto a completed session is dropped, and a loop's ticks would
          // stop. The loop first and its PENDING tick after it — the order the wakeup worker takes them in
          // (settleLoopTick: session, loop, tick) — each FOR UPDATE in id order in one statement. Only
          // `session_id` changes, so a loop keeps its schedule, and its tick its due time. A wakeup already
          // DELIVERED stays with the turn it was filed onto. Their new session FK check takes the candidate
          // Session FOR KEY SHARE, already held.
          const movedLoops = await tx.$queryRaw<Array<{ id: string }>>`
            UPDATE "session_wakeup_loop" SET "session_id" = ${session.id}::uuid
             WHERE "id" IN (
               SELECT "id" FROM "session_wakeup_loop"
                WHERE "session_id" = ${project.coordinatorSessionId}::uuid AND "state" = 'ACTIVE'
                ORDER BY "id"
                FOR UPDATE)
            RETURNING "id"`;
          const movedWakeups = await tx.$queryRaw<Array<{ id: string; loop_id: string | null }>>`
            UPDATE "session_scheduled_wakeup" SET "session_id" = ${session.id}::uuid
             WHERE "id" IN (
               SELECT "id" FROM "session_scheduled_wakeup"
                WHERE "session_id" = ${project.coordinatorSessionId}::uuid AND "state" = 'PENDING'
                ORDER BY "id"
                FOR UPDATE)
            RETURNING "id", "loop_id"`;
          // The handoff this replacement completes, in the same transaction as the swap (rank 46,
          // after the watches): COMPLETED with its successor and the waits that moved, labelled as the
          // preview read them before the swap. A compare-and-set on HANDING_OVER — the one state a
          // replacement is run from — so a handoff that is not that any more rolls the swap back.
          if (handoff) {
            const preview = new Map(handoff.waits.map((wait) => [`${wait.kind}:${wait.id}`, wait]));
            // Oldest first, as the preview lists them (RETURNING has no order); one created since
            // the preview, last.
            const rank = new Map(handoff.waits.map((wait, index) => [`${wait.kind}:${wait.id}`, index]));
            const rows: CoordinatorPendingWait[] = [
              ...moved.map((row): CoordinatorPendingWait => ({
                id: row.id,
                kind: 'WATCH',
                label: preview.get(`WATCH:${row.id}`)?.label ?? pendingWaitLabel(null, []),
                paused: row.state === 'PAUSED',
              })),
              ...movedLoops.map((row): CoordinatorPendingWait => ({
                id: row.id,
                kind: 'LOOP',
                label: preview.get(`LOOP:${row.id}`)?.label ?? 'Wakeup loop',
                paused: false,
              })),
              // A loop's tick moves with its loop and is listed as the loop.
              ...movedWakeups.filter((row) => row.loop_id === null).map((row): CoordinatorPendingWait => ({
                id: row.id,
                kind: 'WAKEUP',
                label: preview.get(`WAKEUP:${row.id}`)?.label ?? 'Scheduled wakeup',
                paused: false,
              })),
              // SubAgent runs and bg_run jobs move no row: their wakes are forwarded when they end
              // (runner-api/handoff-wake-forward.ts), so the preview's list of them is what moved.
              ...handoff.waits.filter((wait) => wait.kind === 'SUBAGENT' || wait.kind === 'JOB'),
            ];
            const key = (wait: CoordinatorPendingWait) => `${wait.kind}:${wait.id}`;
            const movedWaits = rows.sort((a, b) =>
              (rank.get(key(a)) ?? Number.MAX_SAFE_INTEGER) - (rank.get(key(b)) ?? Number.MAX_SAFE_INTEGER)
              || key(a).localeCompare(key(b)));
            const completed = await tx.coordinatorHandoff.updateMany({
              where: { id: handoff.id, fromSessionId: project.coordinatorSessionId, state: 'HANDING_OVER' },
              data: {
                state: 'COMPLETED',
                toSessionId: session.id,
                movedWaits: movedWaits as unknown as Prisma.InputJsonValue,
                endedAt: new Date(),
              },
            });
            if (completed.count === 0) {
              throw new ConflictException('this handover is no longer in progress — the handover was not completed');
            }
          }
        }
        return { count: swapped.count, movedWatches };
      }, loggedRetry(this.logger, 'projects.coordinator'));
    } catch (e) {
      // The swap did not happen — it FAILED, which is not the same as losing the race below and is
      // the case that used to leak. The session this call made is live, in a workspace, and no
      // project points at it; the only difference from a lost race is that nobody won, so the
      // cleanup is the same one and it runs before anything else can return or throw.
      this.logger.error(
        `the coordinator swap on project ${id} failed after its session was created — discarding ` +
          `session ${session.id}`,
        e instanceof Error ? e.stack : String(e),
      );
      await this.discardLoser(ownerId, session.id);
      throw e;
    }
    if (claimed.count === 0) {
      // We lost. Discard the session this call made BEFORE deciding anything else, so that every
      // path out of here — adopted, conflicted, or retryable — has already dealt with it. If the
      // discard itself fails, this throws rather than returning: reporting success while a live
      // agent sits in a workspace nobody points at is the one outcome that must never be reachable.
      await this.discardLoser(ownerId, session.id);

      const winner = await this.prisma.project.findFirst({
        where: { id, ownerId },
        select: {
          coordinatorWorkspaceId: true,
          coordinatorSession: { select: { id: true, deletedAt: true } },
        },
      });
      // Adopted only if it is a conversation the caller can actually open. A pointer that is empty
      // again, or that leads into Trash, is not something to hand back as this project's
      // coordinator — the caller would get an id it cannot use and a `created: false` saying that
      // was the intended answer. Both are transient, so both say "try again".
      if (!winner?.coordinatorSession || winner.coordinatorSession.deletedAt) {
        throw new ConflictException(
          'this project’s coordinator changed while one was being opened for it — try again',
        );
      }
      // The cross-workspace contract holds however the binding got there. Losing a race is not a
      // reason to hand back a coordinator somewhere the caller did not ask for and would have been
      // refused a moment earlier — the answer to "not where you asked" must not depend on timing.
      if (
        workspaceId &&
        winner.coordinatorWorkspaceId &&
        workspaceId !== winner.coordinatorWorkspaceId
      ) {
        throw new ConflictException(ProjectsService.ELSEWHERE);
      }
      return {
        sessionId: winner.coordinatorSession.id,
        created: false,
        workspaceId: winner.coordinatorWorkspaceId,
        movedWatches: 0,
      };
    }
    if (project.coordinatorSessionId && project.coordinatorSessionId !== session.id) {
      this.sessions?.announceProjectSessionChanged?.(project.coordinatorSessionId);
    }
    for (const watchId of claimed.movedWatches) this.realtime?.publishWatchChanged(ownerId, watchId);
    this.sessions?.announceProjectSessionChanged?.(session.id);
    // §4.4 X-D4 (2): the conversation this project's open exceptions are owed to is now this one, so
    // everything still waiting is handed over rather than left addressed to the conversation before,
    // with every owner answer no coordinator has read yet (§5.2 R11); the ones already read are in
    // this conversation's opening digest instead.
    await this.openItems?.deliverOwed(id);
    // And the evidence revisions waiting for a coordinator: handed to this one, oldest first
    // (projects/coordinator-evidence-queue.service.ts).
    await this.evidenceQueue?.deliverOwed(id);
    // The owner's first instruction, as their own message after the opening. The new coordinator already exists and
    // the old one is completed, so a refusal here is said in the answer rather than undoing the swap.
    const owed = intent === 'replace' && !handoff ? firstMessage?.trim() : undefined;
    let firstMessageQueued: boolean | undefined;
    if (owed) {
      try {
        await this.sessions.createTurn(
          ownerId,
          session.id,
          { clientTurnId: randomUUID(), content: owed, intent: 'NEXT_TURN' },
          { translate: true, listed: true, sentById: options?.actorId },
        );
        firstMessageQueued = true;
      } catch (error) {
        this.logger.warn(`queueing the first message of coordinator ${session.id} failed: ${(error as Error).message}`);
        firstMessageQueued = false;
      }
    }
    return {
      sessionId: session.id,
      created: true,
      workspaceId: runIn,
      movedWatches: claimed.movedWatches.length,
      ...(firstMessageQueued !== undefined ? { firstMessageQueued } : {}),
    };
  }

  /**
   * The pending work a replacement hands over (see the swap in `coordinator`), oldest first, each with its
   * kind, for the confirm dialog (docs/coordinator-handoff-v2-design.md §1):
   *
   *   WATCH    — every live watch, ACTIVE or PAUSED, whose observer is this project's current coordinator;
   *   SUBAGENT — its running `delegate` runs that owe it a wake, labelled by their description;
   *   JOB      — the `bg_run` jobs it has running (`Session.runningBgJobs`), labelled by the description the
   *              job was started with, else its command;
   *   WAKEUP   — its pending one-shot `schedule_wakeup`, labelled by its reason;
   *   LOOP     — its running wakeup loop, labelled by its reason, else its prompt.
   *
   * Empty when the project has no coordinator or it is waiting on nothing.
   */
  async coordinatorPendingWaits(ownerId: string, id: string): Promise<CoordinatorPendingWait[]> {
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: { coordinatorSessionId: true },
    });
    if (!project) throw new NotFoundException('project not found');
    const sessionId = project.coordinatorSessionId;
    if (!sessionId) return [];
    const [watches, runs, coordinator, wakeups, loops] = await Promise.all([
      this.prisma.watch.findMany({
        where: { ownerId, observerSessionId: sessionId, state: { in: ['ACTIVE', 'PAUSED'] } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          state: true,
          predicate: true,
          createdAt: true,
          targets: { select: { targetKind: true, targetResourceId: true }, orderBy: { id: 'asc' } },
        },
      }),
      this.prisma.subagentRun.findMany({
        where: { ownerId, sessionId, status: 'RUNNING', wakeOwed: true, wakeFiledAt: null },
        select: { id: true, description: true, createdAt: true },
      }),
      this.prisma.session.findFirst({ where: { id: sessionId, ownerId }, select: { runningBgJobs: true } }),
      this.prisma.sessionScheduledWakeup.findMany({
        where: { sessionId, loopId: null, state: 'PENDING' },
        select: { id: true, reason: true, prompt: true, createdAt: true },
      }),
      this.prisma.sessionWakeupLoop.findMany({
        where: { sessionId, state: 'ACTIVE' },
        select: { id: true, reason: true, prompt: true, createdAt: true },
      }),
    ]);
    const jobIds = coordinator?.runningBgJobs ?? [];
    const ids = (kind: string) => [...new Set(watches.flatMap((w) =>
      w.targets.filter((t) => t.targetKind === kind).map((t) => t.targetResourceId)))];
    const [tasks, sessions, jobCalls] = await Promise.all([
      this.prisma.task.findMany({ where: { id: { in: ids('TASK') }, ownerId }, select: { id: true, title: true } }),
      this.prisma.session.findMany({
        where: { id: { in: ids('SESSION') }, ownerId },
        select: { id: true, title: true },
      }),
      // The launch the runner recorded for each job (runner-go background_job.go: a Bash tool_use whose id is
      // the job's), which carries the description bg_run was given.
      toolCallsInSession(this.prisma, sessionId, jobIds),
    ]);
    const titles = new Map<string, string>([...tasks, ...sessions].map((row) => [row.id, row.title ?? 'Untitled']));
    const launches = new Map(jobCalls.map((call) => [call.toolUseId, call]));
    const text = (...values: Array<unknown>) =>
      values.map((value) => (typeof value === 'string' ? value.trim() : '')).find((value) => value !== '') ?? null;
    const dated: Array<{ at: number; wait: CoordinatorPendingWait }> = [
      ...watches.map((w) => ({
        at: w.createdAt.getTime(),
        wait: {
          id: w.id,
          kind: 'WATCH' as const,
          label: pendingWaitLabel(w.predicate, w.targets.map((t) => titles.get(t.targetResourceId) ?? null)),
          paused: w.state === 'PAUSED',
        },
      })),
      ...runs.map((run) => ({
        at: run.createdAt.getTime(),
        wait: { id: run.id, kind: 'SUBAGENT' as const, label: text(run.description) ?? 'SubAgent run', paused: false },
      })),
      ...jobIds.map((jobId) => {
        const launch = launches.get(jobId);
        const input = (launch?.input ?? {}) as { description?: unknown; command?: unknown };
        return {
          at: launch?.startedAt?.getTime() ?? Number.MAX_SAFE_INTEGER,
          wait: { id: jobId, kind: 'JOB' as const, label: text(input.description, input.command) ?? jobId, paused: false },
        };
      }),
      ...wakeups.map((wakeup) => ({
        at: wakeup.createdAt.getTime(),
        wait: {
          id: wakeup.id,
          kind: 'WAKEUP' as const,
          label: text(wakeup.reason, wakeup.prompt) ?? 'Scheduled wakeup',
          paused: false,
        },
      })),
      ...loops.map((loop) => ({
        at: loop.createdAt.getTime(),
        wait: { id: loop.id, kind: 'LOOP' as const, label: text(loop.reason, loop.prompt) ?? 'Wakeup loop', paused: false },
      })),
    ];
    // Stable: watches keep the (created_at, id) order they were read in.
    return dated.sort((a, b) => a.at - b.at).map((entry) => entry.wait);
  }

  /**
   * Whether a start can leave this project the coordinator it needs — checked BEFORE the start
   * writes anything, so a start that could not have one changes nothing.
   *
   * Every project is Automatic: the coordinator runs it for its owner, deciding when tasks are done,
   * handling what goes wrong, merging. A project with no coordinator at all — the owner's own
   * Start… on a project nobody planned from a conversation — would be started into a state where
   * that is nobody's job. So the start opens its first one (`coordinatorAfterStart`), and this is
   * the half of that which can still refuse: the same landing `coordinator` would choose for a
   * first coordinator (`coordinatorLanding`'s free branch — where the project's work already runs),
   * read rather than opened, and the two refusals `sessions.create` would give for it.
   *
   * Nothing to check, and nothing refused here, for a project that is not there or already started
   * (the start's own 404 and 409 say so), or that already has a coordinator. In a team, whoever may
   * not start it is told that first.
   */
  async assertStartCanOpenCoordinator(ownerId: string, id: string, actorId = ownerId): Promise<void> {
    await assertInCharge(this.prisma, ownerId, actorId, { projectId: id });
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: { ...WORK_PEOPLE, startedAt: true, coordinatorSessionId: true, coordinatorWorkspaceId: true },
    });
    if (!project || project.startedAt || project.coordinatorSessionId) return;
    const landing = project.coordinatorWorkspaceId ?? (await this.busiestAssignee(id));
    const workspace = landing
      ? await this.prisma.workspace.findFirst({
          where: { id: landing, ownerId, ...VISIBLE_WORKSPACE },
          select: { enabled: true, runnerId: true },
        })
      : null;
    if (workspace?.enabled && (multiMachineReads() ? await primaryAutoMachine(this.prisma, landing!, personOf(project)) : workspace.runnerId)) return;
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: START_COORDINATOR_UNAVAILABLE,
      message: landing
        ? 'A project starts with a coordinator, and the workspace this project’s tasks run in cannot '
          + 'open one: it is disabled, deleted or not on a runner. Nothing was started.'
        : 'A project starts with a coordinator, and this project has nowhere to open one: none of its '
          + 'tasks is assigned to a workspace. Nothing was started.',
      requiredAction: 'Assign the project’s tasks to a workspace on a runner.',
    });
  }

  /**
   * The coordinator a start leaves the project with, for the start's answer.
   *
   * Resolve-or-create through `coordinator`, the same door every link that opens a coordinator
   * goes through — the standing conversation handed back, or the project's first one opened where
   * its work runs (`assertStartCanOpenCoordinator` checked it could be, before the start). Opened
   * AFTER the start committed, so its opening is written for a started project.
   *
   * Never a reason the start did not happen: it already has. A coordinator that could not be opened
   * after all is logged and answered as null, and the project page offers to open one.
   */
  async coordinatorAfterStart(
    ownerId: string,
    id: string,
  ): Promise<{ sessionId: string; created: boolean } | null> {
    try {
      const opened = await this.coordinator(ownerId, id);
      return { sessionId: opened.sessionId, created: opened.created };
    } catch (error) {
      this.logger.warn(`project ${id} was started and no coordinator opened: ${
        (error as { message?: string })?.message ?? String(error)}`);
      return null;
    }
  }

  /**
   * A coordinator for a project whose own conversation can no longer be reached — the agent's door.
   *
   * `coordinator` above resolves-or-creates and never leaves a standing conversation behind, which
   * is exactly right for a reader: every link that OPENS a coordinator goes through it, and a
   * reader who meant to read must not be the reason a second conversation exists. It is also, until
   * this method, the reason an agent had nowhere to go: a coordinator that finds the conversation
   * its project points at unreachable could neither deliver to it (the pointer is not a mailbox)
   * nor replace it (`replace` ends a conversation, and it is behind the owner's confirmation card),
   * so the project simply had no coordinator and the only way out was telling a person.
   *
   * This door is for that agent, and the whole of what it adds is the JUDGEMENT of when a
   * replacement is allowed. Three outcomes, and only the middle one writes:
   *
   *   reachable → the conversation is handed straight back, `created: false`, and not one row is
   *     written. Ended-but-revivable counts as reachable, deliberately and not merely by default:
   *     an ended conversation is the record of everything decided in it, and a project whose work
   *     continues should go on being discussed in it — which is `coordinator`'s own resolution;
   *   unreachable → the rotation `replace` performs, delegated rather than re-derived: the same
   *     compare-and-swap, the same `project_coordinator_rotation_count` and the same fixed landing,
   *     so §7.5's "the SESSION is replaced; the agent and the workspace are not" holds of an agent's
   *     rotation for exactly the reason it holds of an owner's;
   *   no pointer at all → the free branch, by calling `coordinator` as the owner's open does. A
   *     project that has never had a coordinator must not come to have two different first
   *     conversations depending on which door was used.
   *
   * Reachability is `SessionsService.receiveBlockedReasonFor` and nothing else — alive, or ended
   * with a revival that would work, with §13.6 SU6 applied on top. This method does not re-judge
   * any of it; it only decides what to do about the answer.
   *
   * A landing that cannot open at all goes out as `COORDINATOR_UNAVAILABLE`, raised by the
   * delegation and deliberately NOT translated here: its `requiredAction` names the account owner
   * (moving a coordinator is theirs, PAC §8.2), and an agent that meets it should hand it to a
   * person rather than retry.
   */
  async ensureCoordinator(
    ownerId: string,
    id: string,
    actingSessionId: string,
  ): Promise<{
    sessionId: string;
    created: boolean;
    workspaceId: string | null;
    /** The conversation this call ended, when it rotated. Absent when it reused or created one. */
    replacedSessionId?: string;
    /** Why the conversation it left behind could not be handed a message. */
    replaceReason?: SessionReceiveBlockedReason;
    /** How many waits moved to the new conversation, when this call opened or replaced one. */
    movedWatches?: number;
  }> {
    const project = await this.prisma.project.findFirst({
      where: { id, ownerId },
      select: { id: true, coordinatorSessionId: true, coordinatorWorkspaceId: true },
    });
    if (!project) throw new NotFoundException('project not found');

    // A coordinator opens in the account's default mode, so a session that may not start that may
    // not open one. Refused rather than narrowed: the project's standing conversation would keep the
    // narrower mode, and everything it starts after it.
    const assertMayOpen = () => this.sessions.assertMayStartInMode(
      ownerId,
      actingSessionId,
      { workspaceId: project.coordinatorWorkspaceId, anchor: () => previousCoordinatorAnchor(this.prisma, project.id) },
      "A project's coordinator opens in the account default. A person can open it from the project's " +
        'page, or switch this session to Auto.',
    );

    const standing = project.coordinatorSessionId;
    if (standing == null) {
      await assertMayOpen();
      return this.coordinator(ownerId, id);
    }

    const blockedReason = await this.sessions.receiveBlockedReasonFor(ownerId, standing);
    if (blockedReason == null || standing === actingSessionId) {
      // The second arm is not a courtesy. A rotation COMPLETES the conversation it leaves behind,
      // and completing a LIVE one is not a lifecycle write: it enqueues an `end` control turn and
      // cancels the runner's process. A session that is authenticating this very request is running
      // that process, so replacing the source when the source IS the caller would stop the caller
      // mid-request — and a conversation that is talking to us is not one this door may declare
      // unreachable while it does.
      return { sessionId: standing, created: false, workspaceId: project.coordinatorWorkspaceId };
    }

    await assertMayOpen();
    const replaced = await this.coordinator(ownerId, id, undefined, 'replace');
    // Only a rotation this call actually performed is reported as one. Losing the swap means
    // somebody else bound the next conversation, and naming the session they replaced as OURS would
    // attribute their rotation to this request.
    return replaced.created
      ? { ...replaced, replacedSessionId: standing, replaceReason: blockedReason }
      : replaced;
  }

  /**
   * After a person or an agent moves a session to Trash: when it was the coordinator of an OPEN
   * project, open the next one at once (account owner, 2026-11-14). A project with no live
   * coordinator has nowhere to draw its decision cards — crossings, criteria — and nobody to carry
   * its work; DONE and CANCELLED projects are left without one. The trashed conversation is not
   * revived: `coordinator` treats a trashed pointer as unbound and swaps it on what it read.
   *
   * An agent that trashes another project's coordinator opens the next one through
   * `ensureCoordinator`, so the account-default gate applies to it as to any agent opening one.
   * Best effort: the delete has already happened and stands. A failure is logged, and the project
   * page lists the crossings no conversation can answer until someone opens the coordinator.
   */
  async reopenTrashedCoordinator(
    ownerId: string,
    sessionId: string,
    actingSessionId?: string,
  ): Promise<{ projectId: string; sessionId: string } | null> {
    const project = await this.prisma.project.findFirst({
      where: {
        ownerId,
        coordinatorSessionId: sessionId,
        status: ProjectStatus.OPEN,
        coordinatorSession: { deletedAt: { not: null } },
      },
      select: { id: true },
    });
    if (!project) return null;
    try {
      const opened = actingSessionId && actingSessionId !== sessionId
        ? await this.ensureCoordinator(ownerId, project.id, actingSessionId)
        : await this.coordinator(ownerId, project.id);
      return { projectId: project.id, sessionId: opened.sessionId };
    } catch (e) {
      this.logger.error(
        `project ${project.id}: could not open a coordinator after ${sessionId} was trashed`,
        e instanceof Error ? e.stack : String(e),
      );
      return null;
    }
  }

  /**
   * Hand one message to whichever conversation coordinates this project — the address resolved at
   * the moment of DELIVERY, which is the whole of what this door adds to `ensureCoordinator` above.
   *
   * THE HOLE IT CLOSES. Resolving a coordinator and then sending to the id that came back is two
   * requests, and between them a rotation is invisible to the caller: the id it is holding names a
   * conversation that no longer coordinates anything, and the message lands on a reader instead of
   * on the project's coordinator. So a caller addresses the PROJECT and this resolves the
   * conversation inside the same request, in the same order the server's own deliveries do
   * (`coordinator-delivery.service.ts` — the dependent-ready and dispatch-refusal facts).
   *
   * THREE OUTCOMES, and the middle one is the only one that writes anything:
   *
   *   * reachable → delivered to the standing conversation. `created: false`, and nothing about the
   *     coordination changed;
   *   * unreachable → the SAME resolution, and the same rotation, `ensureCoordinator` above performs
   *     (delegated to it rather than re-derived: one rule, one compare-and-swap, one generation),
   *     and the message then goes to the conversation that replaced the one it could not use. This
   *     is the honest reading of "deliver to this project's coordinator" — the caller asked for a
   *     delivery, not for a particular row — and the response says what happened rather than leaving
   *     the caller to discover it;
   *   * no coordinator at all → the first one, opened exactly as the owner's own open opens it, and
   *     the message is queued behind its opening turn.
   *
   * "REACHABLE" INCLUDES ENDED-BUT-REVIVABLE, and that case is a REVIVE rather than a replacement —
   * the direct consequence of the rule above: a conversation is only replaced when it cannot be
   * handed a message, and a conversation whose runner can still bring it back can be. So the
   * delivery asks `resume` for an ended conversation (which is `session send --resume-if-ended`) and
   * `createTurn` for every other shape, which is the same pair, and the same placement rules, the
   * send door uses. Nothing is added here about WHERE the message sits: a live turn joins it, a
   * queued one queues behind it, and a conversation that has just been opened reads it after its
   * opening turn.
   *
   * IDEMPOTENCY AND SPEND ARE THE SEND DOOR'S, unchanged. `clientTurnId` is the caller's key and the
   * turn's uniqueness: a retry that repeats it gets its committed turn back on whichever
   * conversation it was written to, and — because the conversation it was written to is the one the
   * project points at — a retry does not rotate, since the replacement is reachable by construction.
   * The attempt charge is the caller's (`participateSendTransaction` → `SessionAttemptService.chargeSteer`,
   * supplied by the runner door, which holds that dependency) and runs under the same lock and in the
   * same transaction as the turn: a retry that observes the durable key spends nothing.
   *
   * WHO IT IS FROM is the acting session, written on the turn as its sender — the same column, and
   * the same hourly limit between the two sessions, `session_send` has (sessions/session-message.ts).
   * The limit is charged beside the steer against the conversation this resolved, and is the one
   * refusal that leaves as itself rather than as an undelivered message.
   *
   * WHAT IT REFUSES, and this is the distinction the code above exists for: a landing that cannot
   * open does not come back here as anything of this method's making — `ensureCoordinator`'s
   * delegation raises `COORDINATOR_UNAVAILABLE`, whose addressee is the account owner. A write that
   * is refused AFTER the conversation was resolved comes back as `COORDINATOR_MESSAGE_UNDELIVERED`,
   * which says the opposite thing to a caller: there is a coordinator, and this message is not on
   * it. Every ordinary refusal from the send is translated that way; anything else is a fault and is
   * re-raised as itself.
   */
  async sendToCoordinator(
    ownerId: string,
    id: string,
    actingSessionId: string,
    message: string,
    clientTurnId: string,
    opts?: {
      /**
       * The orchestration charge, against the conversation this call ends up delivering to.
       *
       * A function of the session rather than a ready-made `participateSendTransaction`, because
       * WHICH conversation this is, is this method's answer to compute and not the caller's to know:
       * the caller supplies the verb (`SessionAttemptService.chargeSteer`, which the runner door
       * holds), and this decides what it is spent on. Invoked inside the transaction that writes the
       * turn, so a retry that replays its key never reaches it.
       */
      chargeSteer?: (sessionId: string, tx: Prisma.TransactionClient) => Promise<void>;
      /**
       * The message asks for a reply (contract §3.1, sessions/session-request.ts). The request names
       * the conversation this call DELIVERS to and stays with it: a later rotation does not move it,
       * and its outcome is then RECIPIENT_ENDED.
       */
      ask?: SessionRequestAsk;
    },
  ): Promise<{
    sessionId: string;
    created: boolean;
    workspaceId: string | null;
    /** The conversation this call ended, when it rotated. Absent when it reused or created one. */
    replacedSessionId?: string;
    /** Why the conversation it left behind could not be handed a message. */
    replaceReason?: SessionReceiveBlockedReason;
    /** The turn the message became, by the key the caller can repeat. */
    turn: { clientTurnId: string };
    /** The request the message is, and its deadline, when it asked for a reply. */
    requestId?: string;
    replyBy?: string;
  }> {
    const resolved = await this.ensureCoordinator(ownerId, id, actingSessionId);
    const ask = opts?.ask ?? null;
    // A coordinator asking its own project's coordinator is asking itself (§3.1).
    if (ask && resolved.sessionId === actingSessionId) throw selfRequestRefusal();
    // `session_send`'s rule (sessions/session-reach.ts), on the conversation this resolved. Before the
    // `try` below, because it answers the caller and says nothing about whether the coordinator can be
    // reached: it leaves as itself rather than as an undelivered message. A rotation or a first open above
    // only happens for a session no narrower than the account default, the mode what it opened runs in, so a
    // refusal here normally has nothing to strand.
    await this.sessions.assertMayReach(ownerId, actingSessionId, resolved.sessionId, 'message', clientTurnId);
    const turn = { clientTurnId, content: message };
    const charge = {
      // The message is the acting session's (contract §2.1), signed with the identity the runner door
      // proved — the same column `session_send` writes.
      senderSessionId: actingSessionId,
      // §2.4's hourly limit is charged against the conversation this call resolved, the way the
      // steer is: the pair is (caller → this coordinator), however the caller addressed it.
      participateSendTransaction: async (tx: Prisma.TransactionClient) => {
        await chargeSessionMessage(tx, actingSessionId, resolved.sessionId);
        if (ask) await chargeOpenRequest(tx, actingSessionId);
        await opts?.chargeSteer?.(resolved.sessionId, tx);
      },
      ...(ask
        ? {
            onTurnWritten: (tx: Prisma.TransactionClient, written: { id: string; clientTurnId: string; content: string | null }) =>
              recordSessionRequest(tx, {
                ownerId,
                fromSessionId: actingSessionId,
                toSessionId: resolved.sessionId,
                turn: written,
                ask,
              }),
          }
        : {}),
    };
    try {
      // One branch, and it is the send door's own: `resume` is the only verb that may write to a
      // conversation whose run has ended (it revives it), and `createTurn` is the only one that may
      // write to a conversation that is live or still waiting for a runner — a PENDING row that has
      // not been claimed yet is neither terminal nor resumable, so `resume` refuses it (`NOT_TERMINAL`)
      // while queueing onto it is exactly what the composer does.
      if (await this.conversationHasEnded(ownerId, resolved.sessionId)) {
        await this.sessions.resume(ownerId, resolved.sessionId, turn, charge);
      } else {
        await this.sessions.createTurn(ownerId, resolved.sessionId, turn, charge);
      }
    } catch (e) {
      // The one refusal that is the CALLER's and not the delivery's: it has messaged this
      // coordinator as often as one session may in an hour. Said as itself, because what to do next
      // — wait with session_await rather than ask again — is the opposite of what an undelivered
      // message asks for. The fifty-open-requests refusal is the caller's in the same way.
      if (e instanceof SessionMessageRateLimited || e instanceof TooManyOpenRequests) throw e;
      // The refusals a send gives for an ordinary state of the world rather than a fault: the
      // conversation is gone, it ended or is being written right now (`SessionNotSendable` is one of
      // these), its workspace is gone or disabled, it runs on no runner, the attempt budget refused
      // the steer, or the key names a turn written with another body. Same set and same reading as
      // `coordinator-delivery.service.ts` translates for the server's own deliveries; anything else
      // is a fault and is left alone.
      if (
        e instanceof NotFoundException
        || e instanceof ConflictException
        || e instanceof ForbiddenException
        || e instanceof BadRequestException
      ) {
        throw ProjectsService.coordinatorMessageUndelivered(
          resolved.replacedSessionId == null
            ? ProjectsService.refusalSentence(e)
            : `${ProjectsService.refusalSentence(e)} (the coordinator this project named was ` +
              'replaced by this same call, and the message did not reach the replacement either)',
        );
      }
      throw e;
    }
    // What the send answers beside the delivery when it was a request: the request and its deadline,
    // read by the key the turn went under so a replay answers the request it already made.
    const receipt = await sessionRequestReceipt(this.prisma, resolved.sessionId, clientTurnId, ask != null);
    if (receipt) {
      this.realtime?.publishSessionUpdated(actingSessionId);
      this.realtime?.publishSessionUpdated(resolved.sessionId);
    }
    return { ...resolved, turn: { clientTurnId }, ...(receipt ?? {}) };
  }

  /**
   * Whether this conversation's run is over — the branch the delivery above takes.
   *
   * Deliberately the same line `resume` draws for itself: a released run (the release column,
   * common/session-release.ts) is what a revive is for, and every other state a resolved coordinator can be in — live,
   * waiting for a runner, awaiting input — is written to directly. Read here rather than inferred
   * from `receiveBlockedReasonFor`'s answer, which says whether a message CAN be delivered and not
   * which verb delivers it. A row that vanished between the resolution and this read is not read as
   * ended: the write below is what refuses it, with the refusal this door translates.
   */
  private async conversationHasEnded(ownerId: string, sessionId: string): Promise<boolean> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId },
      select: { finishedAt: true },
    });
    return session != null && isReleased(session);
  }

  /** The sentence an `HttpException` carries, for the refusal that wraps it. */
  private static refusalSentence(error: Error): string {
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    return typeof response === 'string'
      ? response
      : ((response as { message?: string } | undefined)?.message ?? error.message);
  }

  /**
   * The delivery refusal above, structured the way the coordinator pair is: a code a caller switches
   * on, and the sentence that actually refused the write inside the message.
   *
   * It carries no ids and no `requiredAction`, and both omissions are the contrast with
   * `coordinatorUnavailable`: there is nothing here for the account owner to press, and the caller's
   * own next move (retry, or read the conversation and decide) does not depend on knowing which row
   * it was — which is also why an id could not be put here even if it helped: error bodies are the
   * one response `PublicIdInterceptor` does not rewrite, so it would go out raw.
   */
  private static coordinatorMessageUndelivered(reason: string): ConflictException {
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: COORDINATOR_MESSAGE_UNDELIVERED_CODE,
      message: `${reason} — the message was not handed to this project’s coordinator`,
    });
  }

  /**
   * Move where this project's coordinator opens — the endpoint `coordinator` says is not it.
   *
   * §7.5 freezes a rotation as "the SESSION is replaced; the agent and the workspace are not", and
   * every automatic path is held to it: `coordinator` refuses a different workspace with
   * `ELSEWHERE`, and `coordinatorLanding` turns a landing that has gone dead into
   * `COORDINATOR_UNAVAILABLE` rather than quietly borrowing another. Both of those name the same
   * addressee — the owner — and until this door existed there was nothing for them to open:
   * `REBIND_REQUIRED_ACTION` was an instruction with no verb behind it, and the card's only
   * affordance was a Retry that returned the same 409 forever.
   *
   * This is an owner's explicit decision, which is why it is a route of its own rather than a field
   * on `PATCH :id`: moving a coordinator is not something that should be reachable by a request
   * that meant to rename something. It is the rule's exit, not a hole in it — `coordinator` still
   * refuses to move one as a side effect of being asked for one.
   *
   * WHAT IT WRITES is `coordinator_workspace_id`, and nothing else.
   *
   *   * not `coordinator_session_id`: pointing a project at a different conversation is a ROTATION,
   *     which is the thing §7.5 froze. See the refusal below for what that costs;
   *   * not the coordinator identity — the `project_member` COORDINATOR row is WHO coordinates, and
   *     PAC R3 forbids deriving either of those from the other. An owner who means to move both
   *     sends `coordinatorAgentId` to `PATCH :id` as well, and gets to see it was two decisions;
   *   * not `coordinator_generation`: `project_coordinator_rotation_count` (migration 0112) counts
   *     one session pointer swapped for a different one, so a write that touches no pointer spends
   *     no generation. Nothing here has to arrange that — it follows from writing one column.
   *
   * The one write this DOES have a consequence for is the identity of a project that has none:
   * `project_coordinator_companions_bind` fires on NULL → set and seats a COORDINATOR membership
   * from the new landing when the project has no coordinator row at all. That is the database's own
   * invariant ("a project that names a coordination workspace HAS a coordinator"), it only ever
   * FILLS what nobody wrote, and it is left alone here for the same reason `create` leaves it alone.
   *
   * Not part of the authorization set, for `coordinatorAgentId`'s reason: it says where the next
   * coordinator opens, not what a coordinator may do. So it bumps no `configRevision`, and a
   * revision read before it is still the revision an authorization edit was composed against.
   */
  async rebindCoordinator(
    ownerId: string,
    id: string,
    workspaceId: string,
  ): Promise<{
    projectId: string;
    coordinatorWorkspaceId: string;
    /** Untouched by this call, and served so that "untouched" is visible rather than promised. */
    coordinatorSessionId: string | null;
    /** False when the project already recorded this landing — a replay writes nothing. */
    moved: boolean;
  }> {
    return withTransactionRetry(this.prisma, async (tx) => {
      // The landing FIRST, and that order is `lock-order.ts` rather than preference: `workspace` is
      // rank 15 and `project` is rank 40, so reading the project before the workspace would lock
      // upward — the exact shape rank 15 exists to keep out of these paths. Nothing here needs the
      // project row in order to know which landing was named, so the ranks and the data agree. The
      // visible consequence is that a caller who owns neither is answered about the landing rather
      // than about the project; neither refusal confirms the other's row exists, so nothing leaks.
      //
      // `FOR SHARE` because a workspace is SOFT-deleted and disabling one is an ordinary UPDATE of
      // a non-key column: the foreign key this row is about to be referenced by takes FOR KEY
      // SHARE, which neither of those conflicts with, so without this lock the check and the write
      // straddle them and the project commits pointing at a landing that just went dead.
      //
      // The four conditions are `lastCoordinatorWorkspace`'s, exactly — unknown, another owner's,
      // trashed, disabled — so the read side of "can this project's coordinator open where it
      // belongs" and the write side of "may it belong here" cannot come to disagree. Deliberately
      // NOT `runner_id IS NOT NULL`: an unbound workspace is refused by `sessions.create` rather
      // than by the column, it is a landing whose owner can bind a runner to it without moving
      // anything, and `NO_SUCH_LANDING` does not claim to have checked it.
      const [target] = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id" FROM "workspace"
         WHERE "id" = ${workspaceId}::uuid AND "owner_id" = ${ownerId}::uuid
           AND "deleted_at" IS NULL AND "system_purpose" IS NULL AND "enabled" = TRUE
         FOR SHARE`);
      if (!target) throw new BadRequestException(ProjectsService.NO_SUCH_LANDING);

      // Then the project under its own lock. This reads a pointer that `coordinator`'s
      // compare-and-swap also writes, and what it read has to still be true at the commit that
      // moves the landing out from under it. `FOR NO KEY UPDATE` rather than `FOR UPDATE` — this
      // settles nothing about acceptance, and §8.6 LO3 forbids starting weak and upgrading, so the
      // strength is chosen here.
      const [locked] = await tx.$queryRaw<Array<{
        coordinator_workspace_id: string | null;
        coordinator_session_id: string | null;
      }>>(Prisma.sql`
        SELECT "coordinator_workspace_id", "coordinator_session_id"
          FROM "project"
         WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
         FOR NO KEY UPDATE`);
      if (!locked) throw new NotFoundException('project not found');

      // Already there, answered as a no-op and answered BEFORE the pointer check below: a client
      // retrying a request whose response it never saw must not be told its own rebind was refused,
      // and a call that moves nothing has no reason to care what the conversation it is leaving
      // alone happens to be doing.
      if (locked.coordinator_workspace_id === target.id) {
        return {
          projectId: id,
          coordinatorWorkspaceId: target.id,
          coordinatorSessionId: locked.coordinator_session_id,
          moved: false,
        };
      }

      // The pair, which is what `project_coordinator_pointer_guard` (migration 0126, deliberately
      // KEPT by 0164) rules on: a project may not name a coordination workspace AND a coordinator
      // session that does not run in it. The guard is a BEFORE trigger over both columns, so a
      // landing that moves away from a standing pointer is not a row this database will hold — it
      // raises COORDINATOR_POINTER_RELOCATED, which would reach the caller as a 500 about nothing
      // they can act on.
      //
      // So the pointer is CHECKED here rather than cleared. Clearing it is the other way to satisfy
      // the guard and it is a rotation by another name: `coordinator` would then open a second
      // conversation about work that has already been discussed in one, which is the defect the
      // whole binding exists to prevent. Told instead, the owner decides — the conversation is
      // theirs to end and delete, and this endpoint is not allowed to do it on their behalf.
      //
      // Read without a lock: `session` is rank 30 and the project row is already held at 40, so
      // locking one here would be locking upward. It does not need one — the guard re-reads the
      // same row inside the UPDATE below, so a session that moves under us fails the write rather
      // than passing this check, and the failure is the same refusal arriving from the database.
      if (locked.coordinator_session_id != null) {
        const [bound] = await tx.$queryRaw<Array<{ workspace_id: string | null }>>(Prisma.sql`
          SELECT "workspace_id" FROM "session" WHERE "id" = ${locked.coordinator_session_id}::uuid`);
        if (bound?.workspace_id !== target.id) throw ProjectsService.coordinatorSessionLive();
      }

      // One column, one statement. `updateMany` rather than `update` so the owner predicate travels
      // with the WRITE as well as with the read above: this is a write, and a write that carries
      // its own tenant scope stays correct if the read is ever moved, cached or refactored.
      await tx.project.updateMany({
        where: { id, ownerId },
        data: { coordinatorWorkspaceId: target.id },
      });

      return {
        projectId: id,
        coordinatorWorkspaceId: target.id,
        coordinatorSessionId: locked.coordinator_session_id,
        moved: true,
      };
    }, loggedRetry(this.logger, 'projects.rebindCoordinator'));
  }

  /**
   * What this project's coordination IS, and what pressing "open the coordinator" would do.
   *
   * A read, and only a read: it takes no lock, opens nothing and writes nothing. The card it feeds
   * has to know whether a coordinator exists, whether the conversation is alive, whether it is in
   * Trash and whether the button would refuse — all four BEFORE the press, which is what the POST
   * alone can never say.
   *
   * `openability` is therefore a projection of the branches `coordinator` and `coordinatorLanding`
   * would take rather than a second set of rules, so a card built on this and the button behind it
   * cannot come to describe one project two ways. It is a prediction from committed rows and the
   * POST is what decides: it cannot see a workspace disabled BETWEEN this read and the press, and
   * it does not model refusals that are not about the landing (a provider that is not configured).
   * A client still handles a 409 or a 400 — this exists so the common cases are visible before the
   * press, not so the press becomes infallible.
   *
   * Every absent fact is `null` beside a closed-set reason rather than dropped. `ELSEWHERE` is
   * deliberately not modelled: it is a property of the request body, and this endpoint takes none.
   */
  /**
   * `GET /projects/:id/pending-addressees`: for each unfinished task, the item it waits on, who can
   * move it and when they were told, and whether it is an orphan
   * (docs/evidence-always-has-an-addressee-design.md §4, `pending-addressees.ts`). A read: it writes
   * nothing, and the orphan sweep reports what it finds here.
   */
  async pendingAddressees(ownerId: string, projectId: string): Promise<PendingAddresseeRead> {
    const read = await readPendingAddressees(this.prisma, ownerId, projectId);
    if (!read) throw new NotFoundException('project not found');
    return read;
  }

  async coordinatorStatus(ownerId: string, projectId: string): Promise<ProjectCoordinatorStatus> {
    const readAt = new Date();
    const project = await this.prisma.project.findFirst({
      // The same 404 every other project read gives an id belonging to somebody else, decided by
      // this query's own owner predicate rather than by a second lookup — so there is no window in
      // which the row is checked and then read.
      where: { id: projectId, ownerId },
      select: {
        id: true,
        ...WORK_PEOPLE,
        coordinatorSessionId: true,
        coordinatorWorkspaceId: true,
        coordinatorSession: { select: COORDINATOR_STATUS_SESSION_SELECT },
        // Not re-scoped to `ownerId`: the column is only ever written to a workspace this owner
        // already owns (`createProjectInSession`, and the swap in `coordinator` behind
        // `lastCoordinatorWorkspace` / `busiestAssignee`), and it is reached here through a project
        // this query has already proved is theirs.
        coordinatorWorkspace: {
          select: { name: true, deletedAt: true, enabled: true, runnerId: true },
        },
        members: {
          where: { role: ProjectRole.COORDINATOR },
          select: { agentId: true, agent: { select: { name: true } } },
        },
        runtime: { select: { coordinatorGeneration: true } },
      },
    });
    if (!project) throw new NotFoundException('project not found');

    const session = project.coordinatorSession;
    const workspace = project.coordinatorWorkspace;
    // The same fold every other project payload takes, so "generation 0" cannot come to mean two
    // things. The agent's NAME is read off the membership row before the fold drops it.
    const { coordinatorAgentId, coordinatorGeneration } = withCoordination(project);
    const agentName = project.members[0]?.agent.name ?? null;
    const agentAbsentReason = coordinatorAgentId == null ? ('NO_COORDINATOR_AGENT' as const) : null;

    // Which of the recorded landing's columns refuses, if any — read ONCE, because `state` and
    // `openability.refusalDetail` are the same fact seen from two sides and must not be able to
    // drift apart. The first two conditions are `lastCoordinatorWorkspace`'s own filter; the third
    // is `sessions.create` refusing an unbound workspace, which `coordinator` translates on the
    // fixed branch — it is here so this read can say WHICH refusal rather than merely that there
    // is one. Evaluated in the order `coordinatorLanding` reaches them.
    const boundRunner = workspace && (multiMachineReads()
      ? (await primaryAutoMachine(this.prisma, project.coordinatorWorkspaceId!, personOf(project)))?.runnerId
      : workspace.runnerId);
    const landingRefusal: CoordinatorRefusalDetail =
      workspace == null
        ? null
        : workspace.deletedAt != null
          ? 'WORKSPACE_TRASHED'
          : !workspace.enabled
            ? 'WORKSPACE_DISABLED'
            : boundRunner == null
              ? 'WORKSPACE_UNBOUND'
              : null;
    const landingUsable = workspace != null && landingRefusal == null;

    // The four states, in the order the truth table decides them.
    let state: ProjectCoordinationState;
    if (session != null && session.deletedAt == null) state = 'LIVE';
    else if (project.coordinatorWorkspaceId != null) {
      state = landingUsable ? 'TRASHED' : 'UNAVAILABLE';
    } else if (project.coordinatorSessionId != null) state = 'UNAVAILABLE';
    else state = 'NEVER_OPENED';

    // Told apart by the WORKSPACE, not by the generation: both columns are written in the same
    // statement whenever a coordinator is bound, so a FIRST coordinator that was purged still sits
    // at generation 0. The generation is the fallback for the one case where the workspace was
    // hard-deleted too.
    const sessionAbsentReason: CoordinatorSessionAbsentReason =
      project.coordinatorSessionId != null
        ? null
        : project.coordinatorWorkspaceId != null || coordinatorGeneration > 0n
          ? 'COORDINATOR_SESSION_PURGED'
          : 'COORDINATOR_NEVER_OPENED';

    // The mirror image. Only a workspace HARD delete empties this pointer (the FK's SET NULL); a
    // soft delete leaves it standing, which is why a trashed workspace is still POINTED AT here.
    const workspaceAbsentReason: CoordinationWorkspaceAbsentReason =
      project.coordinatorWorkspaceId != null
        ? null
        : project.coordinatorSessionId != null || coordinatorGeneration > 0n
          ? 'COORDINATION_WORKSPACE_PURGED'
          : 'NO_COORDINATION_WORKSPACE';
    // The id survives a soft delete because it is what the owner needs in order to restore it; the
    // name does not, so nothing can print a workspace that is in Trash as though it were there.
    const workspaceNameAbsentReason =
      workspace == null
        ? workspaceAbsentReason
        : workspace.deletedAt != null
          ? ('COORDINATION_WORKSPACE_TRASHED' as const)
          : null;

    // What waits on the owner in this conversation, counted the way the session list counts its row
    // — the same two reads, so the two surfaces cannot come to different totals for the same row.
    // The cards it is still being asked: that includes a self-driven turn, which stays at
    // AWAITING_INPUT while it runs and whose prompt is no less blocking for it, and the card a
    // runner-hosted job is still reading on a conversation that is parked — a coordinator
    // conversation is exactly the shape such a job asks on. And the owner decisions drawn in it: a
    // question it asked with `ask_owner`, an item escalated to the owner, a merge to approve, a
    // request to start or close the project. Those wait while the conversation is parked, and the
    // card says "Needs you" off this count alone — a turn that merely ended reads Idle (owner
    // decision, 2026-10-15), so a question left out here would read as nothing waiting.
    const pendingApprovals = session == null
      ? 0
      : await countLiveApprovals(this.prisma, session)
        + ((await countOwnerDecisionsBySession(this.prisma, ownerId, { sessionIds: [session.id] }))
          .get(session.id) ?? 0);

    // The two progress rows (§7.2 V9). Read here rather than on their own endpoint because they are
    // the same subject as everything else on this card — what the conversation is doing and whether
    // it can — and because they are read only for a coordinator that exists: a project with none has
    // nothing to have been delivered and nothing to have spent.
    const [wakeups, fuse] = await Promise.all([
      readCoordinatorWakeups(this.prisma, project.coordinatorSessionId),
      this.readFuseUsage(project.id),
    ]);

    // What the POST would do if pressed right now, branch for branch.
    let refusalCode: ProjectCoordinatorStatus['openability']['refusalCode'] = null;
    let refusalDetail: CoordinatorRefusalDetail = null;
    let landingWorkspaceId: string | null = null;
    let landingWorkspaceName: string | null = null;
    if (state === 'LIVE') {
      // Nothing to predict: the reuse branch hands the bound session back and never reaches the
      // landing, which is why a live coordinator in a workspace that was disabled underneath it
      // still opens.
    } else if (workspace != null) {
      if (landingRefusal != null) {
        refusalCode = COORDINATOR_UNAVAILABLE_CODE;
        refusalDetail = landingRefusal;
      } else {
        landingWorkspaceId = project.coordinatorWorkspaceId;
        landingWorkspaceName = workspace.name;
      }
    } else if (project.coordinatorSessionId != null) {
      // It had a coordinator and no longer records where it ran. Picking a new home for it is
      // precisely what §7.5 forbids, so there is nothing to offer.
      refusalCode = COORDINATOR_UNAVAILABLE_CODE;
      refusalDetail = 'WORKSPACE_FORGOTTEN';
    } else {
      // The free branch: only a project that has never had one gets to choose, and what it chooses
      // is where this project's work already runs.
      const borrowed = await this.busiestAssignee(project.id);
      const home =
        borrowed == null
          ? null
          : await this.prisma.workspace.findUnique({
              where: { id: borrowed },
              select: { id: true, name: true },
            });
      if (home == null) {
        refusalCode = NO_LANDING_WORKSPACE_CODE;
        refusalDetail = 'NO_TASK_ASSIGNEE';
      } else {
        landingWorkspaceId = home.id;
        landingWorkspaceName = home.name;
      }
    }
    const landingAbsentReason: LandingAbsentReason =
      landingWorkspaceId != null ? null : state === 'LIVE' ? 'COORDINATOR_ALREADY_LIVE' : 'LANDING_REFUSED';
    // One wording per refusal, taken from the throw itself rather than restated — two phrasings
    // would read as two different rules to anyone who hit both the button and this card.
    const requiredAction =
      refusalCode == null
        ? null
        : refusalCode === COORDINATOR_UNAVAILABLE_CODE
          ? ProjectsService.REBIND_REQUIRED_ACTION
          : ProjectsService.NO_LANDING_WORKSPACE;
    const nothingRefuses = refusalCode == null ? ('NOTHING_REFUSES' as const) : null;

    return {
      projectId: project.id,
      readAt,
      state,
      coordination: {
        sessionId: project.coordinatorSessionId,
        sessionIdAbsentReason: sessionAbsentReason,
        session: session == null ? null : ProjectsService.coordinatorSessionState(session, pendingApprovals),
        sessionAbsentReason,
        coordinatorGeneration,
        // All four of these names are emitted even when null. `WorkspaceAliasInterceptor` only ever
        // ADDS the missing half of a workspace/agent pair, so a `workspaceId` served without an
        // `agentId` beside it comes back with `agentId` silently set to the WORKSPACE's id — and an
        // explicit null is what suppresses that.
        workspaceId: project.coordinatorWorkspaceId,
        workspaceIdAbsentReason: workspaceAbsentReason,
        workspaceName: workspaceNameAbsentReason == null && workspace != null ? workspace.name : null,
        workspaceNameAbsentReason,
        agentId: coordinatorAgentId,
        agentIdAbsentReason: agentAbsentReason,
        agentName,
        agentNameAbsentReason: agentAbsentReason,
        wakeups,
        fuse,
      },
      openability: {
        canOpen: refusalCode == null,
        // False only on the reuse branch. Everywhere else the press makes a new conversation —
        // whether it would be allowed to is `canOpen`, which is a different question.
        willCreate: state !== 'LIVE',
        refusalCode,
        refusalDetail,
        refusalCodeAbsentReason: nothingRefuses,
        requiredAction,
        requiredActionAbsentReason: nothingRefuses,
        landing: {
          workspaceId: landingWorkspaceId,
          workspaceIdAbsentReason: landingAbsentReason,
          workspaceName: landingWorkspaceName,
          workspaceNameAbsentReason: landingAbsentReason,
          // Constant null, for the reason the four above are always emitted: a landing is a place,
          // not an identity, and the alias mirror would otherwise invent one.
          agentId: null,
          agentName: null,
          fixed: project.coordinatorWorkspaceId != null,
        },
      },
    };
  }

  /** The coordinator conversation's run and lifecycle state, derived the one way every other
   *  Session payload derives it — a second mapping here is a second answer to "is it finished". */
  private static coordinatorSessionState(
    session: CoordinatorStatusSessionRow,
    pendingApprovals: number,
  ): NonNullable<ProjectCoordinatorStatus['coordination']['session']> {
    const derived = withSessionState(session);
    return {
      id: session.id,
      title: session.title,
      runStatus: derived.runStatus,
      runState: derived.runState,
      lifecycleState: derived.lifecycleState,
      filingState: derived.filingState,
      endReason: session.endReason,
      endReasonAbsentReason: session.endReason == null ? 'SESSION_NOT_ENDED' : null,
      startedAt: session.startedAt,
      startedAtAbsentReason: session.startedAt == null ? 'SESSION_NEVER_STARTED' : null,
      finishedAt: session.finishedAt,
      finishedAtAbsentReason: session.finishedAt == null ? 'SESSION_STILL_RUNNING' : null,
      // The canonical fold of the legacy `archivedAt` mirror, not a second reading of it.
      completedAt: derived.completedAt,
      completedAtAbsentReason: derived.completedAt == null ? 'SESSION_NOT_COMPLETED' : null,
      deletedAt: session.deletedAt,
      deletedAtAbsentReason: session.deletedAt == null ? 'SESSION_NOT_TRASHED' : null,
      lastTurnAt: session.lastTurnAt,
      lastTurnAtAbsentReason: session.lastTurnAt == null ? 'SESSION_NEVER_TOOK_A_TURN' : null,
      engineTurnActive: session.engineTurnActive,
      pendingApprovals,
    };
  }

  /**
   * The workspace a `replace` named, checked BEFORE the outgoing conversation is completed: a press
   * that could not open its replacement there must not cost the project the coordinator it has.
   * The same conditions `sessions.create` (and the swap's landing lock) hold a workspace to, in the
   * sentences the clients show; another owner's workspace is not found.
   */
  private async namedReplacementLanding(ownerId: string, workspaceId: string): Promise<string> {
    const named = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, ownerId, ...VISIBLE_WORKSPACE },
      select: { id: true, enabled: true, runnerId: true },
    });
    if (!named) throw new NotFoundException('workspace not found');
    if (!named.enabled) throw new ConflictException('This workspace is disabled.');
    if (!named.runnerId) throw new ConflictException('This workspace has no runner.');
    return named.id;
  }

  /**
   * Where this project's coordinator may open, and whether that was fixed or chosen.
   *
   * A project that records a coordination workspace opens there, and the answer is `fixed`. Not as
   * a preference with fallbacks behind it — as the only permitted answer. §7.5 freezes a rotation
   * as "the SESSION is replaced; the agent and the workspace are not", so every way this call
   * could land somewhere else is a silent migration wearing a different hat:
   *
   *   * a caller naming another workspace is the 409 the live-coordinator branch already gives,
   *     and the answer must not depend on whether the old conversation happens to be in Trash;
   *   * a recorded workspace that has been soft-deleted or disabled used to fall through to "the
   *     workspace most of this project's tasks run in", which moves the coordinator on the most
   *     ordinary path there is — the trashed-coordinator path — and moves it silently. It is now
   *     the blocker §7.5 calls for: the coordinator is unavailable, and rebinding it is the
   *     owner's decision to make;
   *   * a project whose recorded workspace was hard-deleted out from under it (the FK's SET NULL)
   *     has no home to go back to. That is the same blocker rather than a free choice: this call
   *     knows the project HAD a coordinator, and picking a new home for it is precisely what it is
   *     not allowed to do.
   *
   * Only a project that has never had one gets to choose, which is a binding rather than a
   * rotation: what the caller said, else where this project's work already runs.
   */
  private async coordinatorLanding(
    ownerId: string,
    project: {
      id: string;
      coordinatorSessionId: string | null;
      coordinatorWorkspaceId: string | null;
    },
    workspaceId?: string,
  ): Promise<{ workspaceId: string; fixed: boolean }> {
    if (project.coordinatorWorkspaceId) {
      if (workspaceId && workspaceId !== project.coordinatorWorkspaceId) {
        throw new ConflictException(ProjectsService.ELSEWHERE);
      }
      const home = await this.lastCoordinatorWorkspace(ownerId, project);
      if (!home) {
        throw ProjectsService.coordinatorUnavailable(
          'the workspace this project is coordinated in has been deleted or disabled',
        );
      }
      return { workspaceId: home, fixed: true };
    }
    if (project.coordinatorSessionId) {
      throw ProjectsService.coordinatorUnavailable(
        'this project no longer records the workspace its coordinator ran in',
      );
    }
    const chosen = workspaceId ?? (await this.busiestAssignee(project.id));
    if (!chosen) {
      throw new BadRequestException(ProjectsService.NO_LANDING_WORKSPACE);
    }
    return { workspaceId: chosen, fixed: false };
  }

  /**
   * The one refusal that means "this project's coordinator belongs somewhere it cannot open".
   *
   * Structured rather than prose, because it is the HTTP shape of the `COORDINATOR_UNAVAILABLE`
   * blocker the control loop persists once blockers exist (contract §7.5, §11): the same code, the
   * same owner and the same required action, so the endpoint and the loop cannot come to describe
   * one situation two ways. `owner: USER` is the whole point of it — nothing the server retries
   * fixes this, and moving the coordinator to a workspace that does work is exactly what §7.5
   * forbids.
   *
   * It carries no ids. Error bodies are the one response `PublicIdInterceptor` does not rewrite,
   * so a uuid put in here would go out raw; the caller already reads this project's workspace, in
   * base62, from the project itself.
   */
  private static coordinatorUnavailable(reason: string): ConflictException {
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: COORDINATOR_UNAVAILABLE_CODE,
      message: `${reason} — its coordinator cannot be opened anywhere else`,
      owner: 'USER',
      requiredAction: ProjectsService.REBIND_REQUIRED_ACTION,
    });
  }

  /**
   * The other refusal a rebind can give: "this project is still bound to a conversation, and it
   * does not run where you are moving the project to".
   *
   * `project_coordinator_pointer_guard` (0126) is what makes this a refusal rather than a policy:
   * a project may not name a coordination workspace and a coordinator session that runs somewhere
   * else, so moving the landing away from a standing pointer is a row the database will not hold.
   * The endpoint says so in words the owner can act on instead of letting a plpgsql exception
   * arrive as a 500 about `COORDINATOR_POINTER_RELOCATED`.
   *
   * `COORDINATOR_SESSION_LIVE` covers a pointer into Trash as well as one into a running turn,
   * because the two are one situation to the guard and to the caller: the pointer STANDS, and what
   * frees the project is the same act either way. The required action says both halves of it — a
   * soft delete leaves the pointer exactly where it was, and only the permanent delete empties it
   * (the FK is SET NULL).
   *
   * Structured for `coordinatorUnavailable`'s reason, and `owner: USER` for the same one: nothing
   * the server retries changes it. It carries no ids, because error bodies are the one response
   * `PublicIdInterceptor` does not rewrite and a uuid put in here would go out raw.
   */
  private static coordinatorSessionLive(): ConflictException {
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: COORDINATOR_SESSION_LIVE_CODE,
      message:
        'this project is still bound to a coordinator conversation, and that conversation does ' +
        'not run in the workspace you are moving it to — a project cannot name one place and be ' +
        'coordinated from another',
      owner: 'USER',
      requiredAction:
        'delete this project’s coordinator conversation — Trash it, then delete it permanently, ' +
        'which is what empties the pointer — and then rebind its coordination workspace',
    });
  }

  /**
   * Get rid of a coordinator this call created and then lost the race to bind.
   *
   * `remove` rather than `end`, which is the difference between a finished session and one that is
   * gone: the loser is a conversation nobody will ever open — no project points at it and nothing
   * links to it — so leaving it in Open is litter that looks exactly like a real coordinator. The
   * soft delete also recycles the runtime on its way out (it ends the session first, exactly as
   * `end` would), so this is strictly more cleanup, not different cleanup. Nothing is destroyed:
   * the row, the transcript and the billing stay, and it is restorable from Trash.
   *
   * A failure here is re-thrown, never swallowed. The whole reason the loser is discarded is that
   * an unreferenced live session must not exist; a caught-and-ignored failure would report success
   * in precisely the case where that guarantee was not met. The id is logged first, because at that
   * point it is the only place the orphan is named — the caller's retry will resolve the winner and
   * never mention this session again.
   */
  private async discardLoser(ownerId: string, sessionId: string): Promise<void> {
    if (this.sessions.discardProjectCoordinatorCandidate) {
      const discarded = await this.sessions.discardProjectCoordinatorCandidate(ownerId, sessionId);
      if (!discarded) {
        // An ambiguous commit can make the candidate the real winner even though the CAS caller
        // observed a failure. The locked relation check is authoritative; never Trash that winner.
        this.logger.log(
          `coordinator candidate ${sessionId} was adopted before discard and was preserved`,
        );
      }
      return;
    }
    // Compatibility path for hand-built service doubles and a mixed-version SessionsService.
    // Clear the provisional marker before the soft-delete attempt. If recycling the runtime fails
    // and `remove` has to leave a live orphan behind, at least no Project can later overwrite its
    // title. The helper re-checks adoption under the Session lock, so a real winner keeps the bit.
    try {
      await this.sessions.releaseProjectTitleManagement?.(ownerId, sessionId);
    } catch (e) {
      this.logger.error(
        `coordinator candidate ${sessionId} could not release its managed-title marker before discard`,
        e instanceof Error ? e.stack : String(e),
      );
    }
    try {
      await this.sessions.remove(ownerId, sessionId);
    } catch (e) {
      this.logger.error(
        `lost the coordinator race and could not discard session ${sessionId} — it may still be ` +
          'live and is bound to no project',
        e instanceof Error ? e.stack : String(e),
      );
      throw e;
    }
    // Retry after soft-delete in case the first best-effort cleanup exhausted a transient retry.
    // This provenance cleanup still cannot make a successfully discarded candidate an API failure.
    try {
      await this.sessions.releaseProjectTitleManagement?.(ownerId, sessionId);
    } catch (e) {
      this.logger.error(
        `discarded coordinator candidate ${sessionId} kept its managed-title marker`,
        e instanceof Error ? e.stack : String(e),
      );
    }
  }

  /**
   * The workspace this project records as its coordinator's, if that workspace can still run one.
   *
   * "last" in the name is the case that named it — where the previous coordinator ran — and the
   * workspace `createInSession` recorded is the same fact arrived at from the other side: it is
   * where the coordinator it bound at creation was already running. Both are read identically, and
   * deliberately: the question here is "where does this project say its coordinator belongs".
   *
   * Checked for liveness rather than trusted, and the check is now what DECIDES rather than what
   * filters. Workspaces are SOFT-deleted, so the FK's SET NULL never fires for one and the column
   * goes on naming a workspace `sessions.create` will refuse. This used to fall through to the
   * borrow-a-workspace fallback, which is the silent migration `coordinatorLanding` exists to
   * refuse; returning null here is now how that project reports `COORDINATOR_UNAVAILABLE`.
   */
  private async lastCoordinatorWorkspace(
    ownerId: string,
    project: { coordinatorWorkspaceId: string | null },
  ): Promise<string | null> {
    if (!project.coordinatorWorkspaceId) return null;
    const workspace = await this.prisma.workspace.findFirst({
      // `enabled` alongside the soft delete, because both are the same question here — can this
      // project's coordinator open where it belongs — and the caller has to be told no in the same
      // words either way. A disabled workspace reaching `sessions.create` would come back as a 403
      // about a workspace, which says nothing about the project or about who has to fix it.
      where: { id: project.coordinatorWorkspaceId, ownerId, ...VISIBLE_WORKSPACE, enabled: true },
      select: { id: true },
    });
    return workspace?.id ?? null;
  }

  /**
   * Today's self-started turns against today's limit (§7.2 V9).
   *
   * The open episode decides `paused`, and it is read first: the assessment is a rolling 24-hour
   * window that stays over the limit for the rest of the day after a pause, so a card driven by the
   * reading alone would go on saying "paused" to an owner who had already resumed.
   *
   * A server built without the fuse reading — the specs that construct this service by hand for a
   * write — answers the shape with zeroes rather than throwing: the card draws one row less.
   */
  private async readFuseUsage(projectId: string): Promise<CoordinatorFuseUsage> {
    const episodeId = await openFuseEpisodeId(this.prisma, projectId);
    if (this.convergence == null) {
      return { selfStartedToday: 0, limit: null, paused: episodeId != null, episodeId };
    }
    return coordinatorFuseUsage(await this.convergence.assessSpend(projectId), episodeId);
  }

  /**
   * The workspace most of this project's tasks are assigned to, or null.
   *
   * A coordinator is a conversation about the project, so it belongs where the project's work
   * actually runs. Soft-deleted workspaces are excluded rather than merely sorted last:
   * `sessions.create` filters on `deletedAt: null`, so borrowing one produces a coordinator that
   * cannot be opened at all — a 403 in place of the 400 that would at least have said what to do.
   */
  private async busiestAssignee(projectId: string): Promise<string | null> {
    const rows = await this.prisma.task.groupBy({
      by: ['assigneeId'],
      where: { projectId, assigneeId: { not: null }, assignee: { deletedAt: null } },
      _count: { _all: true },
      orderBy: { _count: { assigneeId: 'desc' } },
      take: 1,
    });
    return rows[0]?.assigneeId ?? null;
  }

  /**
   * One wording for "this project's coordinator is not where you asked", whether that was noticed
   * before a session was created or after losing the race to bind one. Two phrasings would read as
   * two different rules to anyone who hit both.
   */
  private static readonly ELSEWHERE =
    'this project already has a coordinator, and it runs in a different workspace — open it where ' +
    'it is, or delete it first. Moving a coordinator is not something this endpoint does as a side ' +
    'effect of asking for one.';

  /**
   * The one thing that clears `COORDINATOR_UNAVAILABLE`, in the words the refusal itself uses.
   *
   * Named rather than written twice because `coordinatorStatus` predicts this refusal before the
   * press and `coordinatorUnavailable` delivers it after: two phrasings of one required action
   * would read as two different rules to anyone who saw both.
   */
  private static readonly REBIND_REQUIRED_ACTION =
    'rebind this project’s coordination workspace (or restore/enable the one it names), then ' +
    'open the coordinator again';

  /** The 400 a FIRST coordinator gets when this project has nowhere to borrow a workspace from.
   *  Named for the same reason `REBIND_REQUIRED_ACTION` is: the read predicts it, the throw
   *  delivers it, and they have to say the same thing. */
  private static readonly NO_LANDING_WORKSPACE =
    'no workspace to open the coordinator in — none of this project’s tasks has an assignee ' +
    'to borrow one from. Assign a task, or pass workspaceId.';
}
