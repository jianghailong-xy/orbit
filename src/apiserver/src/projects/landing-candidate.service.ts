import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { type LandingHold, Prisma, TaskStatus } from '@prisma/client';
import {
  toUuid,
  uuidToBase62,
  type LandingFastCarryAttestRequest,
  type LandingFastCarryAttestResponse,
  type ProjectLandingCandidateDto,
  type ProjectLandingCandidateState,
  type ProjectLandingsResponse,
  type SubmitLandingCandidateCommitInput,
  type SubmitLandingCandidateResponse,
} from '@orbit/shared';
import { assertInCharge } from '../auth/work-decisions';
import type { WorkViewer } from '../auth/work-visibility';
import { timeLoopTick, type LoopTick } from '../common/background-loop-metrics';
import { isReleased } from '../common/session-release';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { progressRefusal } from '../runner-api/integration-job-relay';
import { readSessionProjectMembership } from '../sessions/session-project-membership';
import { SessionsService } from '../sessions/sessions.service';
import {
  MAX_NON_CLEAN_CATCH_UPS,
  MAX_TOTAL_CATCH_UP_LINEAGE,
  assertLandTreePreconditions,
  assertValidCandidateTransition,
  candidateHoldingRef,
  candidatePrepareSerialKey,
  deterministicLandingSessionId,
  fastCarriedCandidateId,
  isActiveCandidateSerialKeyConflict,
  isLandingJ1Conflict,
  isTerminalCandidateState,
  landTreePreconditionFailure,
  nextNonCleanCatchUpCount,
  ownerActionsFor,
  refuseLandingCandidateActingSession,
  shellStepResultSummary,
  stepWallTimeoutSummary,
  type CandidateFailureCode,
  type LandTreeGatePreconditions,
} from './landing-candidate';
import {
  baselineSentence,
  baselineSummaryOf,
  compareWithBaseline,
  FAILURE_FINGERPRINT_MAX_LINES,
  settledShellStepStatus,
} from './landing-baseline';
import {
  failAsVerificationIncompleteInTx,
  readOwnerReach,
  regateWaitingCandidatesInTx,
  serialLineBusyInTx,
  settleRegatedLandings,
  unfinishedStepNames,
} from './landing-owner-reach';
import {
  LandingCandidateCoordinatorProducer,
  declineReasonForWake,
  declineReasonKindForWake,
} from './landing-candidate-coordinator.producer';
import { hydrateLandingCandidateDtos } from './landing-candidate-dto';
import { runnersToWakeForJob } from './integration-job-runners';
import {
  isQueuedOwnerApproval,
  needsOwnerItemDedupeKey,
  ownerReviewResolutionFor,
  settleOwnerReviewItemsInTx,
  type LandingApprovalBinding,
  type LandingApprovalOutcome,
} from './landing-owner-review';
import { candidateHostSession } from './landing-candidate-host-session';
import { writeCandidateLandedReceiptsInTx } from './landing-candidate-receipts';
import { carriedPlanSteps, fastCarryAttestOf, fastCarryOffer, type FastCarryProof } from './landing-fast-carry';
import { openCandidateFailureItemInTx } from './landing-fix-handoff';
import {
  claimHoldReminders, claimHoldResults, followCandidateInTx, landingHoldEnabled, lockHeldBranchInTx, readLandingHoldSwitch,
  reapLandingHolds,
} from './landing-hold';
import { holdOnBranch, landingHoldsInUse, waitsFor } from './landing-hold-check';
import { recordSkipInTx } from './landing-hold-figures';
import { LandingHoldLineService } from './landing-hold-line.service';
import { candidateHolds, personReading, sessionReading, type HoldReader } from './landing-hold-view';
import { openCandidateLanding, settleCandidateLanding } from './landing-session';
import { appendIntegrationJobEvent, fastCarriedText } from './project-integration-event';
import { stopInFlightJob } from './project-integration-line';
import {
  LandingVerifierService,
  type VerifierStepReportOutcome,
} from './landing-verifier.service';
import { describePolicyGateSpawnFailure, type PolicyGateDiffMetadata } from './policy-gate';
import { PolicyGateService } from './policy-gate.service';
import { storeDerivedProjectStatus } from './project-done-derived';
import { readProjectLandingPolicySummary } from './project-landing-policy';
import { IN_FLIGHT_JOB_STATES, LIVE_CANDIDATE_STATES, LIVE_CANDIDATE_STATES_SQL, RUNNER_JOB_STATES_SQL } from './in-flight-job-states';
import { PROJECT_FUSE_PAUSED, openFuseEpisodeId } from './project-fuse';
import { ProjectFuseService } from './project-fuse.service';
import { branchName, landingRepositoryIdentity, LIVE_BINDING_WHERE } from './project-criterion-landing';
import { isTaskHoldingRef, shortBranchName } from './project-integration-job';
import { ProjectMergedProducer } from './project-merged.producer';
import { ProjectOpenItemService } from './project-open-item.service';
import { CompletionInputRouter } from './completion-input-router.service';
import { REQUEST_REOPEN_NEXT_STEP } from './project-acceptance';
import { runSettledStagingPass } from './settled-project-staging';

/**
 * Injectable holding-ref teardown callback for `refs/heads/orbit/candidate/<candidateId>`
 * (§7.1, §7.2). Defaults to a no-op: no runner job carries it. A candidate that settles without
 * landing has its ref deleted by the codebase's next PREPARE_CANDIDATE instead
 * (`landing-candidate-ref-cleanup.ts`, migration 2308); a LANDED one's by its LAND_CANDIDATE.
 */
export const CANDIDATE_HOLDING_REF_CLEANER = Symbol('CANDIDATE_HOLDING_REF_CLEANER');

/** Another candidate took the J1 serial line between the busy check and the `LANDING` write. */
class SerialLineTaken extends Error {}

/** A candidate row as the landing doors lock it. */
interface LockedLandingCandidate {
  id: string;
  projectId: string;
  ownerId: string;
  codebaseId: string;
  landingId: string;
  serialKey: string;
  policyRevision: number;
  upstreamRef: string;
  baseSha: string | null;
  candidateCommitSha: string | null;
  candidateTreeSha: string | null;
  candidateRef: string | null;
  state: string;
  gateVerdict: string | null;
  needsOwnerReason: string | null;
  decidedById: string | null;
  candidatePatchDigest: string | null;
  approvedPatchDigest: string | null;
  approvedPolicyRevision: number | null;
  approvedRiskLevel: string | null;
  approvedAt: Date | null;
  approvedByUserId: string | null;
  approvedGateVerdict: string | null;
  approvedNeedsOwnerReason: string | null;
  fastCarried: boolean;
  queuedToLandAt: Date | null;
  queuedBy: string | null;
  catchUpFromId: string | null;
  catchUpAttempt: number;
}

const LOCKED_CANDIDATE_COLUMNS = Prisma.raw(`
  "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
  "landing_id" AS "landingId", "serial_key" AS "serialKey", "policy_revision" AS "policyRevision",
  "upstream_ref" AS "upstreamRef", "base_sha" AS "baseSha",
  "candidate_commit_sha" AS "candidateCommitSha", "candidate_tree_sha" AS "candidateTreeSha",
  "candidate_ref" AS "candidateRef", "state", "gate_verdict" AS "gateVerdict",
  "needs_owner_reason" AS "needsOwnerReason",
  "candidate_patch_digest" AS "candidatePatchDigest",
  "approved_patch_digest" AS "approvedPatchDigest",
  "approved_policy_revision" AS "approvedPolicyRevision",
  "approved_risk_level" AS "approvedRiskLevel",
  "approved_at" AS "approvedAt",
  "approved_by_user_id" AS "approvedByUserId",
  "approved_gate_verdict" AS "approvedGateVerdict",
  "approved_needs_owner_reason" AS "approvedNeedsOwnerReason",
  "fast_carried" AS "fastCarried",
  "queued_to_land_at" AS "queuedToLandAt", "queued_by" AS "queuedBy", "decided_by_id" AS "decidedById",
  "catch_up_from_id" AS "catchUpFromId", "catch_up_attempt" AS "catchUpAttempt"`);

/** Lock one candidate `FOR UPDATE` by (id, project, owner), rank 60. */
async function lockCandidateForLandingInTx(
  tx: Prisma.TransactionClient,
  key: { candidateId?: string; id?: string; projectId: string; ownerId: string },
): Promise<LockedLandingCandidate | null> {
  const id = key.candidateId ?? key.id!;
  const [candidate] = await tx.$queryRaw<LockedLandingCandidate[]>`
    SELECT ${LOCKED_CANDIDATE_COLUMNS}
      FROM "project_landing_candidate"
     WHERE "id" = ${id}::uuid
       AND "project_id" = ${key.projectId}::uuid
       AND "owner_id" = ${key.ownerId}::uuid
       FOR UPDATE`;
  return candidate ?? null;
}

/** What `landTreePreconditionFailure` reads besides the candidate. */
async function readLandTreeInputsInTx(tx: Prisma.TransactionClient, candidate: { id: string; projectId: string }) {
  const [policy, plan, steps] = await Promise.all([
    tx.projectLandingPolicy.findUnique({
      where: { projectId: candidate.projectId },
      select: { confirmedAt: true, policyRevision: true, authority: true },
    }),
    tx.projectLandingPlan.findUnique({
      where: { candidateId: candidate.id },
      select: { candidateTreeSha: true, riskLevel: true, requiresOwnerNote: true },
    }),
    tx.projectLandingPlanStep.findMany({
      where: { candidateId: candidate.id },
      select: { id: true, name: true, status: true, finishedAt: true },
    }),
  ]);
  return { policy, plan, steps };
}

export interface CandidateHoldingRefCleaner {
  cleanupHoldingRef(input: {
    ownerId: string;
    projectId: string;
    codebaseId: string;
    candidateId: string;
    candidateRef: string;
    reason: string;
  }): Promise<void>;
}

export interface CreateLandingCandidateInput {
  ownerId: string;
  projectId: string;
  codebaseId: string;
  sourceTaskIds?: string[];
  sourceCommits?: Array<{ taskId?: string; sha: string; ref?: string }>;
  baseSha?: string | null;
  catchUpFromId?: string | null;
  catchUpAttempt?: number;
  hostSessionId?: string | null;
}

export interface SubmitLandingCandidateInput {
  ownerId: string;
  projectId: string;
  caller:
    | { kind: 'OWNER'; actingSessionId?: string }
    | { kind: 'COORDINATOR'; sessionId: string | undefined };
  taskIds?: unknown;
  commits?: unknown;
  note?: unknown;
}

const SHA40_RE = /^[0-9a-f]{40}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const MAX_SUBMIT_NOTE_CHARS = 2_000;
/** The states in which a newer submission is refused instead of superseding the candidate. */
const LANDING_IN_PROGRESS_STATES: ReadonlySet<string> = new Set(['QUEUED_TO_LAND', 'LANDING', 'PULL_REQUEST']);
const PROJECT_BRANCH_REF_PREFIX = 'refs/heads/project/';
const CANDIDATE_REF_PREFIX = 'refs/heads/orbit/candidate/';

function isHoldingOrStagingRef(ref: string, codebase: { integrationRef: string; upstreamRef: string }): boolean {
  if (isTaskHoldingRef(ref)) return true;
  if (ref.startsWith(CANDIDATE_REF_PREFIX) && ref.length > CANDIDATE_REF_PREFIX.length) return true;
  if (ref.startsWith(PROJECT_BRANCH_REF_PREFIX) && ref.length > PROJECT_BRANCH_REF_PREFIX.length) return true;
  return codebase.integrationRef !== codebase.upstreamRef && ref === codebase.integrationRef;
}

export interface CancelCandidateOutcome {
  candidateId: string;
  state: 'CANCELLED' | 'SUPERSEDED';
  alreadyTerminal: boolean;
  cancelledSessionIds: string[];
  cancelledQueuedJobIds: string[];
  cancelRequestedRunningJobIds: string[];
  stoppedSandboxIds: string[];
  cleanedHoldingRef: string | null;
  landingSettled: boolean;
}

export interface CandidateJobSettledEvent {
  jobId: string;
  ownerId: string;
  projectId: string;
  landingId: string | null;
  kind: 'PREPARE_CANDIDATE' | 'LANDING_STEP_SHELL' | 'LAND_CANDIDATE';
  state: string;
  upstreamSha?: string | null;
  testedSha?: string | null;
  testedTreeSha?: string | null;
  landedSha?: string | null;
  pullRequestId?: string | null;
  errorCode?: string | null;
  errorDetail?: unknown;
  conflicts?: string[];
  checks?: unknown;
  changedPaths?: string[];
  diffStat?: string | null;
  diffExcerpt?: string | null;
  candidatePatchDigest?: string | null;
}

type StrandedCandidateJob = {
  candidateId: string;
  candidateState: 'PREPARING' | 'VERIFYING' | 'LANDING';
  stepId: string | null;
  stepStatus: string | null;
  stepSummary: string | null;
  stageIndex: number;
} & (CandidateJobSettledEvent | {
  jobId: null;
  state: null;
  ownerId: string;
});

/**
 * Candidate State Machine & Lifecycle Orchestrator
 * (docs/design/agent-first-landing.md §7.1–7.2, §10.1–10.2).
 *
 * Lock-order discipline (`lock-order.ts`):
 *   - Every candidate/plan/step write commits inside its own rank-60 transaction with deterministic
 *     session IDs pre-allocated in the row.
 *   - Every `SessionsService.create`, `createTurn`, `interrupt`/`end`, `SandboxControl.stop`,
 *     holding-ref cleanup, and `settleCandidateLanding` (`session(30) -> project_landing(60)`)
 *     executes strictly on the **post-commit edge**.
 */
export const POLICY_GATE_ORPHAN_REAPER_TICK_MS = 60_000;
export const POLICY_GATE_MISSING_SESSION_GRACE_MS = 60_000;
export const POLICY_GATE_ENDED_SESSION_GRACE_MS = 30_000;
export const VERIFIER_IDLE_GRACE_MS = 60_000;

@Injectable()
export class LandingCandidateService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LandingCandidateService.name);
  private reaperTimer?: ReturnType<typeof setInterval>;
  private reapingOrphans = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly policyGate: PolicyGateService,
    private readonly verifiers: LandingVerifierService,
    @Optional() private readonly sessions?: SessionsService,
    @Optional() private readonly openItems?: ProjectOpenItemService,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() @Inject(CANDIDATE_HOLDING_REF_CLEANER) private readonly refCleaner?: CandidateHoldingRefCleaner,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly mergedProducer?: ProjectMergedProducer,
    @Optional() private readonly fuse?: ProjectFuseService,
    @Optional() private readonly landingCoordinator?: LandingCandidateCoordinatorProducer,
    @Optional() private readonly completionInputs?: CompletionInputRouter,
    @Optional() private readonly holdLine?: LandingHoldLineService,
  ) {
    this.holdLine?.setLandings({
      land: (serialKey) => this.landNext(serialKey),
      takeBack: (candidateId, now) => this.takeBackLanding(candidateId, now),
    });
    // The owner's answer to a coordinator question bound to a NEEDS_OWNER candidate approves through
    // `approveCandidate`, the owner's own door (`landing-owner-review.ts`). Registered rather than
    // injected: `ProjectOpenItemService` lives below this service in the module graph.
    this.openItems?.setLandingApprovalDoor?.((input) => this.approveFromOwnerAnswer(input));
    // A PASS the gate queued lands from here, for the same reason.
    this.policyGate.setLandingQueue?.((serialKey, candidateId) => this.promoteQueue(serialKey, candidateId));
  }

  onModuleInit(): void {
    if (process.env.ORBIT_DISABLE_LANDING_REAPER === '1') return;
    // The deploy-time reconcile (docs/landing-agent-first-design.md §9.2): once per boot, idempotent.
    void this.reconcileOwnerReviews().catch((error) => {
      this.logger.warn(`landing owner-review reconcile failed: ${(error as Error)?.message ?? error}`);
    });
    for (const entry of readLandingHoldSwitch().unreadable) {
      this.logger.warn(`ORBIT_LANDING_HOLD_REPOS names no repository in "${entry}": it is ignored`);
    }
    this.reaperTimer = setInterval(() => {
      if (this.reapingOrphans) return;
      this.reapingOrphans = true;
      void timeLoopTick('landing_candidate_reaper', (tick) => runSettledStagingPass(this.prisma)
        .catch((error) => this.logger.warn(`settled staging pass failed: ${(error as Error)?.message ?? error}`))
        .then(() => this.lookAfterHolds())
        .catch((error) => this.logger.warn(`landing hold pass failed: ${(error as Error)?.message ?? error}`))
        .then(() => this.holdLine?.advance())
        .then(() => this.reconcileCandidateJobs(undefined, tick))
        .then(() => this.reapOrphanedPolicyGateCandidates({}, tick))
        .then(() => this.endStalledVerifierWaits())
        .then(() => this.surfaceOwnerReviewsDue(undefined, tick))
        .then(() => this.promoteQueues(tick))
        .then(() => this.policyGate.endSettledGateSessions()))
        .catch((error) => {
          this.logger.warn(
            `landing candidate reaper failed: ${(error as Error)?.message ?? error}`,
          );
        })
        .finally(() => {
          this.reapingOrphans = false;
        });
    }, POLICY_GATE_ORPHAN_REAPER_TICK_MS);
    this.reaperTimer.unref();
  }

  /**
   * The minute's pass over holds, and what it has to say: each end that comes within 15 minutes, and each hold that has
   * ended. Each is told once, and at most a minute late.
   */
  async lookAfterHolds(now = new Date()): Promise<void> {
    await reapLandingHolds(this.prisma, now);
    for (const hold of await claimHoldReminders(this.prisma, now)) await this.push?.notifyLandingHold('REMINDER', hold, now);
    for (const hold of await claimHoldResults(this.prisma, now)) await this.push?.notifyLandingHold('RESULT', hold, now);
  }

  onModuleDestroy(): void {
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = undefined;
    }
  }

  /**
   * `landing_submit_candidate` (`POST /runner/projects/:id/landings/candidates` and
   * `POST /projects/:id/landings/candidates`, agent-first-landing.md §5.1, §9.4, §10.3):
   *
   * Allows the project's active Coordinator session (or interactive Account Owner) to submit 1 task
   * or a batch of N staged tasks (`taskIds[]` / `commits[]`) as a `ProjectLandingCandidate`
   * targeting `ProjectCodebase.upstreamRef`.
   *
   * Validates:
   *   1. Tenant ownership and active Coordinator (or Owner) authority.
   *   2. Project F1 spend fuse is not paused (for Coordinator callers).
   *   3. Every referenced task belongs to `(projectId, ownerId)`, is `DONE`, has no in-flight
   *      `STAGE_TASK`, and every source commit is durably reachable on a holding
   *      (`refs/heads/orbit/task/<taskId>`, `refs/heads/orbit/candidate/<id>`) or staging
   *      (`refs/heads/project/<slug>`) ref of this project.
   *   4. Creates the `PREPARING` candidate + `PREPARE_CANDIDATE` job targeting `upstreamRef`, and
   *      triggers F1 spend metering (`ProjectFuseService.afterCandidateSubmitted`).
   */
  async submitCandidate(input: SubmitLandingCandidateInput): Promise<SubmitLandingCandidateResponse> {
    const project = await this.prisma.project.findFirst({
      where: { id: input.projectId, ownerId: input.ownerId },
      select: {
        id: true,
        status: true,
        coordinatorSessionId: true,
      },
    });
    if (!project) throw new NotFoundException('project not found');

    // Authorize caller: active Coordinator session (runner route, or acting session on owner route)
    // or interactive Owner (owner route with no acting session).
    let actingCoordinatorSessionId: string | null = null;
    if (input.caller.kind === 'COORDINATOR') {
      actingCoordinatorSessionId = await this.assertActiveCoordinatorSession(
        input.ownerId,
        project.coordinatorSessionId,
        input.caller.sessionId,
      );
    } else if (input.caller.actingSessionId !== undefined && input.caller.actingSessionId.trim() !== '') {
      actingCoordinatorSessionId = await this.assertActiveCoordinatorSession(
        input.ownerId,
        project.coordinatorSessionId,
        input.caller.actingSessionId,
      );
    }

    if (project.status !== 'OPEN') {
      throw new ForbiddenException({
        code: 'PROJECT_REOPEN_REQUIRED',
        rule: 'R8_SETTLED_PROJECT',
        requiredAction: 'REOPEN_PROJECT_FIRST',
        projectId: input.projectId,
        message:
          `Cannot submit landing candidate: project is ${project.status} and takes no new work until the account owner reopens it. `
          + REQUEST_REOPEN_NEXT_STEP,
      });
    }

    const policy = await this.prisma.projectLandingPolicy.findUnique({
      where: { projectId: input.projectId },
      select: { confirmedAt: true },
    });
    if (!policy || policy.confirmedAt === null) {
      throw new ConflictException({
        code: 'LANDING_POLICY_UNCONFIRMED',
        message: 'Cannot submit landing candidate: project landing policy has not been confirmed by the owner.',
      });
    }

    // F1 spend fuse gate: a Coordinator paused by the spend fuse cannot submit new candidates until
    // the account owner resumes the project (Owner submissions remain allowed).
    if (actingCoordinatorSessionId) {
      const openEpisode = await openFuseEpisodeId(this.prisma, input.projectId);
      if (openEpisode) {
        throw new ConflictException({
          code: PROJECT_FUSE_PAUSED,
          message:
            'Cannot submit landing candidate while the coordinator is paused by the project spend fuse. '
            + 'Ask the account owner to resume the project.',
          episodeId: openEpisode,
        });
      }
    }

    // Parse & validate input payload.
    const rawTaskIds = input.taskIds !== undefined ? input.taskIds : [];
    const rawCommits = input.commits !== undefined ? input.commits : [];
    if (!Array.isArray(rawTaskIds)) {
      throw new BadRequestException({
        code: 'CANDIDATE_INVALID_INPUT',
        message: 'taskIds must be an array of task IDs.',
      });
    }
    if (!Array.isArray(rawCommits)) {
      throw new BadRequestException({
        code: 'CANDIDATE_INVALID_INPUT',
        message: 'commits must be an array of commit SHAs or { taskId?, sha, ref? } objects.',
      });
    }

    let note: string | undefined;
    if (input.note !== undefined && input.note !== null) {
      if (typeof input.note !== 'string') {
        throw new BadRequestException({
          code: 'CANDIDATE_INVALID_INPUT',
          message: 'note must be a string.',
        });
      }
      const trimmed = input.note.trim();
      if (trimmed.length > MAX_SUBMIT_NOTE_CHARS) {
        throw new BadRequestException({
          code: 'CANDIDATE_INVALID_INPUT',
          message: `note must be at most ${MAX_SUBMIT_NOTE_CHARS} characters.`,
        });
      }
      if (trimmed.length > 0) note = trimmed;
    }

    const requestedTaskIds: string[] = [];
    const seenRequestedTaskIds = new Set<string>();
    for (const rawId of rawTaskIds) {
      if (typeof rawId !== 'string' || !rawId.trim()) {
        throw new BadRequestException({
          code: 'CANDIDATE_INVALID_INPUT',
          message: 'Every entry in taskIds must be a non-empty task ID string.',
        });
      }
      let uuid: string;
      try {
        uuid = toUuid(rawId.trim());
      } catch {
        throw new BadRequestException({
          code: 'CANDIDATE_INVALID_INPUT',
          message: `Invalid taskId: ${rawId}`,
        });
      }
      if (!seenRequestedTaskIds.has(uuid)) {
        seenRequestedTaskIds.add(uuid);
        requestedTaskIds.push(uuid);
      }
    }

    const requestedCommits: Array<{ taskId?: string; sha: string; ref?: string }> = [];
    const explicitCommitTaskIds = new Set<string>();
    for (const rawEntry of rawCommits) {
      let shaRaw: unknown;
      let refRaw: unknown;
      let taskIdRaw: unknown;
      if (typeof rawEntry === 'string') {
        shaRaw = rawEntry;
      } else if (rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry)) {
        const obj = rawEntry as SubmitLandingCandidateCommitInput;
        shaRaw = obj.sha;
        refRaw = obj.ref;
        taskIdRaw = obj.taskId;
      } else {
        throw new BadRequestException({
          code: 'CANDIDATE_INVALID_INPUT',
          message: 'Each entry in commits must be a 40-char hex SHA string or { taskId?, sha, ref? } object.',
        });
      }
      if (typeof shaRaw !== 'string' || !SHA40_RE.test(shaRaw.trim())) {
        throw new BadRequestException({
          code: 'CANDIDATE_INVALID_INPUT',
          message: `Invalid commit SHA: ${String(shaRaw)}`,
        });
      }
      let ref: string | undefined;
      if (refRaw !== undefined && refRaw !== null && refRaw !== '') {
        if (typeof refRaw !== 'string' || !refRaw.trim().startsWith('refs/heads/')) {
          throw new BadRequestException({
            code: 'CANDIDATE_INVALID_INPUT',
            message: `Invalid commit ref: ${String(refRaw)} (must start with refs/heads/)`,
          });
        }
        ref = refRaw.trim();
      }
      let taskId: string | undefined;
      if (taskIdRaw !== undefined && taskIdRaw !== null && taskIdRaw !== '') {
        if (typeof taskIdRaw !== 'string') {
          throw new BadRequestException({
            code: 'CANDIDATE_INVALID_INPUT',
            message: 'commits[].taskId must be a task ID string.',
          });
        }
        try {
          taskId = toUuid(taskIdRaw.trim());
        } catch {
          throw new BadRequestException({
            code: 'CANDIDATE_INVALID_INPUT',
            message: `Invalid commits[].taskId: ${taskIdRaw}`,
          });
        }
        explicitCommitTaskIds.add(taskId);
      }
      requestedCommits.push({
        ...(taskId ? { taskId } : {}),
        sha: shaRaw.trim().toLowerCase(),
        ...(ref ? { ref } : {}),
      });
    }

    if (requestedTaskIds.length === 0 && requestedCommits.length === 0) {
      throw new BadRequestException({
        code: 'CANDIDATE_EMPTY_SUBMISSION',
        message: 'Provide at least one taskId or commit to submit as a landing candidate.',
      });
    }

    const codebase = await this.prisma.projectCodebase.findFirst({
      where: { projectId: input.projectId, ...LIVE_BINDING_WHERE },
      select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
    });
    if (!codebase) {
      throw new ConflictException({
        code: 'PROJECT_CODEBASE_NOT_BOUND',
        message: 'Cannot submit landing candidate: project has no primary repository binding.',
      });
    }

    // Validate ownership & project scope of every referenced taskId (strict tenant isolation: 404).
    const allReferencedTaskIds = [...new Set([...requestedTaskIds, ...explicitCommitTaskIds])];
    const tasks = allReferencedTaskIds.length > 0
      ? await this.prisma.task.findMany({
          where: {
            id: { in: allReferencedTaskIds },
            ownerId: input.ownerId,
            projectId: input.projectId,
          },
          select: {
            id: true,
            title: true,
            status: true,
            deliveredSha: true,
            deliveredBaseSha: true,
            deliveredSessionId: true,
          },
        })
      : [];
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    for (const id of allReferencedTaskIds) {
      if (!taskById.has(id)) {
        throw new NotFoundException(`task ${id} not found in project`);
      }
    }
    for (const id of requestedTaskIds) {
      const task = taskById.get(id)!;
      if (task.status !== TaskStatus.DONE) {
        throw new ConflictException({
          code: 'CANDIDATE_TASK_NOT_DONE',
          message: `Cannot submit task "${task.title}" (${task.id}): task status is ${task.status}, not DONE.`,
          taskId: task.id,
          status: task.status,
        });
      }
    }

    // Load durable staging records for this project: completed STAGE_TASK / LAND_TASK jobs,
    // in-flight staging jobs, staging SessionMergeReceipts on project/<slug>, and prior candidate
    // holding refs.
    const stagingBranchShort = codebase.integrationRef !== codebase.upstreamRef
      ? shortBranchName(codebase.integrationRef)
      : null;

    const [stageJobs, stagingReceipts, priorCandidates] = await Promise.all([
      this.prisma.projectIntegrationJob.findMany({
        where: {
          projectId: input.projectId,
          ownerId: input.ownerId,
          kind: { in: ['STAGE_TASK', 'LAND_TASK'] },
          state: { in: ['LANDED', 'ALREADY_LANDED', ...IN_FLIGHT_JOB_STATES] },
        },
        select: {
          id: true,
          taskId: true,
          kind: true,
          state: true,
          targetRef: true,
          sourceSha: true,
          landedSha: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      stagingBranchShort
        ? this.prisma.sessionMergeReceipt.findMany({
            where: {
              projectId: input.projectId,
              ownerId: input.ownerId,
              targetBranch: stagingBranchShort,
              result: { in: ['MERGED', 'ALREADY_MERGED'] },
            },
            select: {
              id: true,
              taskId: true,
              sourceSha: true,
              targetShaAfter: true,
              createdAt: true,
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          })
        : Promise.resolve([]),
      requestedCommits.length > 0
        ? this.prisma.projectLandingCandidate.findMany({
            where: {
              projectId: input.projectId,
              ownerId: input.ownerId,
              candidateCommitSha: { not: null },
              candidateRef: { not: null },
            },
            select: {
              candidateCommitSha: true,
              candidateRef: true,
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 100,
          })
        : Promise.resolve([]),
    ]);

    const inFlightStates = new Set<string>(IN_FLIGHT_JOB_STATES);
    const completedStageJobsByTask = new Map<string, typeof stageJobs>();
    const inFlightStageTaskIds = new Set<string>();
    const reachableBySha = new Map<string, Array<{ ref: string; taskId?: string }>>();

    const addReachable = (sha: string | null | undefined, ref: string, taskId?: string | null) => {
      if (!sha) return;
      const key = sha.toLowerCase();
      const list = reachableBySha.get(key) ?? [];
      list.push({ ref, ...(taskId ? { taskId } : {}) });
      reachableBySha.set(key, list);
    };

    for (const job of stageJobs) {
      if (inFlightStates.has(job.state)) {
        if (job.taskId) inFlightStageTaskIds.add(job.taskId);
        continue;
      }
      if (!isHoldingOrStagingRef(job.targetRef, codebase)) continue;
      if (job.taskId) {
        const list = completedStageJobsByTask.get(job.taskId) ?? [];
        list.push(job);
        completedStageJobsByTask.set(job.taskId, list);
      }
      addReachable(job.landedSha, job.targetRef, job.taskId);
      addReachable(job.sourceSha, job.targetRef, job.taskId);
    }

    const stagingReceiptsByTask = new Map<string, typeof stagingReceipts>();
    for (const receipt of stagingReceipts) {
      if (receipt.taskId) {
        const list = stagingReceiptsByTask.get(receipt.taskId) ?? [];
        list.push(receipt);
        stagingReceiptsByTask.set(receipt.taskId, list);
      }
      addReachable(receipt.targetShaAfter, codebase.integrationRef, receipt.taskId);
      addReachable(receipt.sourceSha, codebase.integrationRef, receipt.taskId);
    }

    for (const prev of priorCandidates) {
      if (prev.candidateCommitSha && prev.candidateRef) {
        addReachable(prev.candidateCommitSha, prev.candidateRef, null);
      }
    }

    // Resolve and validate every requested taskId -> reachable (sha, ref).
    const resolvedSourceCommits: Array<{ taskId?: string; sha: string; ref: string }> = [];
    const seenCommitKeys = new Set<string>();
    const resolvedTaskIdSet = new Set<string>();

    const pushSourceCommit = (entry: { taskId?: string; sha: string; ref: string }) => {
      if (entry.taskId) resolvedTaskIdSet.add(entry.taskId);
      const key = `${entry.sha.toLowerCase()}@${entry.ref}`;
      if (seenCommitKeys.has(key)) return;
      seenCommitKeys.add(key);
      resolvedSourceCommits.push(entry);
    };

    for (const taskId of requestedTaskIds) {
      const task = taskById.get(taskId)!;
      if (inFlightStageTaskIds.has(taskId)) {
        throw new ConflictException({
          code: 'CANDIDATE_TASK_STAGING_IN_FLIGHT',
          message: `Cannot submit task "${task.title}" (${taskId}): its STAGE_TASK job is still in flight.`,
          taskId,
        });
      }
      const deliveredSha = task.deliveredSha?.toLowerCase() ?? null;
      const taskStageJobs = completedStageJobsByTask.get(taskId) ?? [];
      const matchingJob = taskStageJobs.find((job) => {
        if (!deliveredSha) return Boolean(job.landedSha ?? job.sourceSha);
        return job.sourceSha?.toLowerCase() === deliveredSha
          || job.landedSha?.toLowerCase() === deliveredSha
          || job.sourceSha === null;
      });
      if (matchingJob) {
        const sha = (matchingJob.landedSha ?? matchingJob.sourceSha ?? deliveredSha)?.toLowerCase();
        if (sha) {
          pushSourceCommit({ taskId, sha, ref: matchingJob.targetRef });
          continue;
        }
      }

      const taskReceipts = stagingReceiptsByTask.get(taskId) ?? [];
      const matchingReceipt = taskReceipts.find((receipt) => {
        if (!deliveredSha) return Boolean(receipt.targetShaAfter ?? receipt.sourceSha);
        return receipt.sourceSha.toLowerCase() === deliveredSha
          || receipt.targetShaAfter?.toLowerCase() === deliveredSha;
      });
      if (matchingReceipt) {
        const sha = (matchingReceipt.targetShaAfter ?? matchingReceipt.sourceSha).toLowerCase();
        pushSourceCommit({ taskId, sha, ref: codebase.integrationRef });
        continue;
      }

      throw new ConflictException({
        code: 'CANDIDATE_SOURCE_COMMIT_UNREACHABLE',
        message:
          `Cannot submit task "${task.title}" (${taskId}): its delivered commit is not yet reachable on `
          + 'a holding ref (refs/heads/orbit/task/<taskId>) or staging branch (refs/heads/project/<slug>).',
        taskId,
      });
    }

    // Validate every explicit commit entry against verified holding/staging refs of this project.
    for (const commit of requestedCommits) {
      const candidates = reachableBySha.get(commit.sha) ?? [];
      const match = commit.ref
        ? candidates.find((entry) => entry.ref === commit.ref)
        : candidates[0];
      if (!match) {
        throw new ConflictException({
          code: 'CANDIDATE_SOURCE_COMMIT_UNREACHABLE',
          message:
            `Source commit ${commit.sha}`
            + `${commit.ref ? ` on ${commit.ref}` : ''} is not reachable on any holding or staging ref of this project.`,
          sha: commit.sha,
          ...(commit.ref ? { ref: commit.ref } : {}),
        });
      }
      const effectiveTaskId = commit.taskId ?? match.taskId;
      pushSourceCommit({
        ...(effectiveTaskId ? { taskId: effectiveTaskId } : {}),
        sha: commit.sha,
        ref: match.ref,
      });
    }

    const sourceTaskIds = [...resolvedTaskIdSet];
    const hostSessionId = await this.resolveCandidateHostSessionId(
      input.ownerId,
      project.coordinatorSessionId,
      sourceTaskIds,
      tasks,
    );

    const serialKey = `${codebase.canonicalRepoUrl}#${codebase.upstreamRef}`;
    let created: Awaited<ReturnType<LandingCandidateService['createCandidate']>> | undefined;
    let supersededPrior = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const existingActive = await this.prisma.projectLandingCandidate.findMany({
        where: {
          projectId: input.projectId,
          ownerId: input.ownerId,
          serialKey,
          state: { in: [...LIVE_CANDIDATE_STATES] },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, state: true },
      });

      // A candidate that is ready and waiting its turn is as good as landing: a newer submission never drops it.
      const landingInFlight = existingActive.find((c) => LANDING_IN_PROGRESS_STATES.has(c.state));
      if (landingInFlight) {
        throw new ConflictException({
          code: 'CANDIDATE_LANDING_IN_PROGRESS',
          message:
            `Cannot submit new landing candidate: candidate ${landingInFlight.id} is already in ${landingInFlight.state} `
            + `on ${branchName(codebase.upstreamRef)}.`,
          candidateId: landingInFlight.id,
          state: landingInFlight.state,
        });
      }

      for (const prior of existingActive) {
        const cancelled = await this.cancelOrSupersedeCandidate({
          ownerId: input.ownerId,
          projectId: input.projectId,
          candidateId: prior.id,
          targetState: 'SUPERSEDED',
          reason: 'Superseded by newer candidate submission',
          refuseIfLanding: true,
          replacedByPendingSubmission: true,
        });
        if (!cancelled.alreadyTerminal) supersededPrior = true;
      }

      try {
        created = await this.createCandidate({
          ownerId: input.ownerId,
          projectId: input.projectId,
          codebaseId: codebase.id,
          sourceTaskIds,
          sourceCommits: resolvedSourceCommits,
          hostSessionId,
        });
        break;
      } catch (error) {
        if (!isActiveCandidateSerialKeyConflict(error) || attempt === 1) {
          if (supersededPrior) {
            await this.completionInputs?.routeLandingWorkReady([input.projectId]).catch((wakeError: unknown) => {
              this.logger.warn(
                `LANDING_WORK_READY delivery after failed replacement in project ${input.projectId} failed: ${
                  (wakeError as Error)?.message ?? wakeError
                }`,
              );
            });
          }
          if (isActiveCandidateSerialKeyConflict(error)) {
            throw new ConflictException({
              code: 'CANDIDATE_LANDING_IN_PROGRESS',
              message: `Another active landing candidate is already in progress on ${branchName(codebase.upstreamRef)}.`,
            });
          }
          throw error;
        }
      }
    }
    if (!created) {
      throw new ConflictException({
        code: 'CANDIDATE_LANDING_IN_PROGRESS',
        message: `Another active landing candidate is already in progress on ${branchName(codebase.upstreamRef)}.`,
      });
    }

    // F1 spend fuse metering (§9.4): evaluate spend immediately on Coordinator submissions.
    if (actingCoordinatorSessionId) {
      await this.fuse?.afterCandidateSubmitted(input.projectId, created.candidateId);
    }

    // If a superseded candidate carried staged tasks the replacement did not cover, wake the
    // coordinator for the remaining uncovered set; a no-op when the replacement covers everything.
    if (supersededPrior) {
      await this.completionInputs?.routeLandingWorkReady([input.projectId]).catch((wakeError: unknown) => {
        this.logger.warn(
          `LANDING_WORK_READY delivery after partial replacement in project ${input.projectId} failed: ${
            (wakeError as Error)?.message ?? wakeError
          }`,
        );
      });
    }

    return {
      projectId: input.projectId,
      candidateId: created.candidateId,
      landingId: created.landingId,
      landingSessionId: created.landingSessionId,
      prepareJobId: created.prepareJobId,
      candidateRef: created.candidateRef,
      upstreamRef: codebase.upstreamRef,
      policyRevision: created.policyRevision,
      state: 'PREPARING',
      sourceTaskIds,
      sourceCommits: resolvedSourceCommits,
      ...(note ? { note } : {}),
    };
  }

  private async assertActiveCoordinatorSession(
    ownerId: string,
    coordinatorSessionId: string | null,
    rawSessionId: string | undefined,
  ): Promise<string> {
    const trimmed = rawSessionId?.trim();
    if (!trimmed) {
      throw new ForbiddenException({
        code: 'LANDING_SUBMIT_COORDINATOR_ONLY',
        message: 'landing_submit_candidate requires X-Orbit-Session-Id naming this project’s active coordinator session.',
      });
    }
    let resolvedSessionId: string;
    try {
      resolvedSessionId = toUuid(trimmed);
    } catch {
      throw new ForbiddenException({
        code: 'LANDING_SUBMIT_COORDINATOR_ONLY',
        message: 'Only this project’s active coordinator session may submit a landing candidate.',
      });
    }
    if (!coordinatorSessionId || coordinatorSessionId !== resolvedSessionId) {
      throw new ForbiddenException({
        code: 'LANDING_SUBMIT_COORDINATOR_ONLY',
        message: 'Only this project’s active coordinator session may submit a landing candidate.',
      });
    }
    const session = await this.prisma.session.findFirst({
      where: {
        id: resolvedSessionId,
        ownerId,
        deletedAt: null,
        finishedAt: null,
      },
      select: { id: true },
    });
    if (!session) {
      throw new ForbiddenException({
        code: 'LANDING_SUBMIT_COORDINATOR_ONLY',
        message: 'Only an active coordinator session may submit a landing candidate.',
      });
    }
    return resolvedSessionId;
  }

  private async resolveCandidateHostSessionId(
    ownerId: string,
    coordinatorSessionId: string | null,
    sourceTaskIds: string[],
    tasks: ReadonlyArray<{ id: string; deliveredSessionId: string | null }>,
  ): Promise<string | null> {
    if (coordinatorSessionId) {
      const coord = await this.prisma.session.findFirst({
        where: { id: coordinatorSessionId, ownerId, workspaceId: { not: null } },
        select: { id: true },
      });
      if (coord) return coord.id;
    }
    for (const task of tasks) {
      if (task.deliveredSessionId) return task.deliveredSessionId;
    }
    if (sourceTaskIds.length > 0) {
      const work = await this.prisma.session.findFirst({
        where: {
          taskId: { in: sourceTaskIds },
          ownerId,
          startsTaskWork: true,
          deletedAt: null,
          workspaceId: { not: null },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      if (work) return work.id;
    }
    return coordinatorSessionId;
  }

  /**
   * Create a new `ProjectLandingCandidate` in `PREPARING`, open its `CANDIDATE` `ProjectLanding`
   * container, and enqueue its `PREPARE_CANDIDATE` `ProjectIntegrationJob`.
   */
  async createCandidate(input: CreateLandingCandidateInput): Promise<{
    candidateId: string;
    landingId: string;
    landingSessionId: string;
    prepareJobId: string;
    candidateRef: string;
    policyRevision: number;
  }> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [project, codebase, policy] = await Promise.all([
        tx.project.findFirst({
          where: { id: input.projectId, ownerId: input.ownerId },
          select: {
            id: true,
            coordinatorSessionId: true,
          },
        }),
        tx.projectCodebase.findFirst({
          where: { id: input.codebaseId, projectId: input.projectId },
          select: { id: true, canonicalRepoUrl: true, upstreamRef: true },
        }),
        tx.projectLandingPolicy.findUnique({
          where: { projectId: input.projectId },
          select: { policyRevision: true },
        }),
      ]);
      if (!project) throw new NotFoundException('project not found');
      if (!codebase) throw new NotFoundException('project codebase not found');

      const openedLanding = await openCandidateLanding(tx, {
        ownerId: input.ownerId,
        projectId: input.projectId,
        codebaseId: codebase.id,
      });

      const candidateId = randomUUID();
      const candidateRef = candidateHoldingRef(candidateId);
      const serialKey = `${codebase.canonicalRepoUrl}#${codebase.upstreamRef}`;
      const policyRevision = policy?.policyRevision ?? 1;

      await tx.projectLandingCandidate.create({
        data: {
          id: candidateId,
          projectId: input.projectId,
          ownerId: input.ownerId,
          codebaseId: codebase.id,
          landingId: openedLanding.id,
          serialKey,
          policyRevision,
          upstreamRef: codebase.upstreamRef,
          sourceTaskIds: input.sourceTaskIds ?? [],
          sourceCommits: (input.sourceCommits ?? []) as unknown as Prisma.InputJsonValue,
          baseSha: input.baseSha ?? null,
          candidateRef,
          state: 'PREPARING',
          catchUpFromId: input.catchUpFromId ?? null,
          catchUpAttempt: input.catchUpAttempt ?? 0,
        },
        select: { id: true },
      });

      const prepareJobId = randomUUID();
      await tx.projectIntegrationJob.create({
        data: {
          id: prepareJobId,
          projectId: input.projectId,
          ownerId: input.ownerId,
          codebaseId: codebase.id,
          kind: 'PREPARE_CANDIDATE',
          generation: 1,
          sessionId: input.hostSessionId ?? project.coordinatorSessionId ?? null,
          landingId: openedLanding.id,
          serialKey: candidatePrepareSerialKey(candidateId),
          targetRef: candidateRef,
          upstreamRef: codebase.upstreamRef,
          sourceRef: candidateRef,
          state: 'QUEUED',
          idempotencyKey: `ij:v1:PREPARE_CANDIDATE:${candidateId}:1`,
        },
        select: { id: true },
      });

      return {
        candidateId,
        landingId: openedLanding.id,
        landingSessionId: openedLanding.sessionId,
        prepareJobId,
        candidateRef,
        policyRevision,
        wakeRunnerIds: await runnersToWakeForJob(tx, prepareJobId),
      };
    }, loggedRetry(this.logger, 'landingCandidate.create'));

    for (const runnerId of committed.wakeRunnerIds) this.realtime?.notifyRunnerWake(runnerId);

    return {
      candidateId: committed.candidateId,
      landingId: committed.landingId,
      landingSessionId: committed.landingSessionId,
      prepareJobId: committed.prepareJobId,
      candidateRef: committed.candidateRef,
      policyRevision: committed.policyRevision,
    };
  }

  /**
   * Transition `PREPARING -> PLANNING | CONFLICT | FAILED` after `prepare_candidate` settles.
   * On `READY`: pre-allocates deterministic `policySessionId` in rank-60 tx and spawns `POLICY_GATE`
   * Turn 1 strictly on the post-commit edge.
   */
  async onPrepareCompleted(input: {
    ownerId: string;
    candidateId: string;
    outcome: 'READY' | 'CONFLICT' | 'FAILED';
    baseSha?: string | null;
    candidateCommitSha?: string | null;
    candidateTreeSha?: string | null;
    candidatePatchDigest?: string | null;
    conflicts?: string[];
    errorDetail?: string;
    diffOverride?: Partial<PolicyGateDiffMetadata>;
  }): Promise<{
    candidateId: string;
    state: ProjectLandingCandidateState;
    policySessionId: string | null;
    openItemId: string | null;
  }> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        candidateRef: string | null;
        state: string;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "candidate_ref" AS "candidateRef", "state"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      if (candidate.state !== 'PREPARING') {
        return {
          alreadyTerminal: true,
          candidate,
          state: candidate.state as ProjectLandingCandidateState,
          policySessionId: null,
          openItemId: null,
        };
      }

      const now = new Date();
      if (input.outcome === 'READY') {
        assertValidCandidateTransition(candidate.state, 'PLANNING');
        if (!input.candidateCommitSha || !input.candidateTreeSha) {
          throw new ConflictException('READY prepare result requires candidateCommitSha and candidateTreeSha');
        }
        const policySessionId = deterministicLandingSessionId('POLICY_GATE', candidate.id, 0);
        const normalizedPatchDigest =
          typeof input.candidatePatchDigest === 'string' && SHA256_RE.test(input.candidatePatchDigest.trim())
            ? input.candidatePatchDigest.trim().toLowerCase()
            : null;
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: {
            state: 'PLANNING',
            baseSha: input.baseSha ?? null,
            candidateCommitSha: input.candidateCommitSha,
            candidateTreeSha: input.candidateTreeSha,
            ...(normalizedPatchDigest ? { candidatePatchDigest: normalizedPatchDigest } : {}),
            candidateRef: candidate.candidateRef ?? candidateHoldingRef(candidate.id),
            policySessionId,
          },
          select: { id: true },
        });
        // Persist prepare-diff metadata on the PREPARE_CANDIDATE job ledger (idempotent ON CONFLICT DO NOTHING)
        // so Policy Gate retries can reconstruct the exact diff context even without a caller-supplied diffOverride.
        const diffOverridePaths = input.diffOverride?.changedPaths?.filter((p) => p.trim().length > 0) ?? [];
        if (diffOverridePaths.length > 0 || input.diffOverride?.diffStat || input.diffOverride?.diffText) {
          const prepareJob = await tx.projectIntegrationJob.findFirst({
            where: { landingId: candidate.landingId, kind: 'PREPARE_CANDIDATE' },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { id: true, claimGeneration: true },
          });
          if (prepareJob) {
            await appendIntegrationJobEvent(tx, {
              jobId: prepareJob.id,
              key: 'prepare-diff',
              kind: 'RESULT',
              claim: prepareJob.claimGeneration,
              phase: 'VERIFY',
              actor: { type: 'RUNNER' },
              data: {
                changedPaths: diffOverridePaths,
                ...(input.diffOverride?.diffStat ? { diffStat: input.diffOverride.diffStat } : {}),
                ...(input.diffOverride?.diffText ? { diffExcerpt: input.diffOverride.diffText } : {}),
                ...(normalizedPatchDigest ? { candidatePatchDigest: normalizedPatchDigest } : {}),
              },
              text: diffOverridePaths.length > 0
                ? `Prepared candidate diff (${diffOverridePaths.length} ${diffOverridePaths.length === 1 ? 'file' : 'files'} changed).`
                : 'Prepared candidate diff.',
              at: now,
            });
          }
        }
        return {
          alreadyTerminal: false,
          candidate,
          state: 'PLANNING' as const,
          policySessionId,
          openItemId: null,
        };
      }

      if (input.outcome === 'CONFLICT') {
        assertValidCandidateTransition(candidate.state, 'CONFLICT');
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: { state: 'CONFLICT', settledAt: now },
          select: { id: true },
        });
        await followCandidateInTx(tx, candidate.id, now);
        const prepareJob = await tx.projectIntegrationJob.findFirst({
          where: { landingId: candidate.landingId, kind: 'PREPARE_CANDIDATE' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true },
        });
        const opened = await openCandidateFailureItemInTx(tx, {
          ownerId: candidate.ownerId,
          projectId: candidate.projectId,
          candidateId: candidate.id,
          kind: 'INTEGRATION_CONFLICT',
          failureCode: 'CONFLICT',
          title: 'Landing candidate conflicted during prepare_candidate',
          detail: (input.conflicts ?? []).join(', ') || 'Merge/rebase conflict preparing candidate.',
          conflicts: input.conflicts ?? [],
          retryAnchorJobId: prepareJob?.id ?? null,
          now,
        });
        return {
          alreadyTerminal: false,
          candidate,
          state: 'CONFLICT' as const,
          policySessionId: null,
          openItemId: opened.itemId,
        };
      }

      assertValidCandidateTransition(candidate.state, 'FAILED');
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: 'FAILED', failureCode: 'PREPARE_ERROR', settledAt: now },
        select: { id: true },
      });
      await followCandidateInTx(tx, candidate.id, now);
      const openItemId = await this.policyGate.openCandidateExceptionItemInTx(tx, {
        ownerId: candidate.ownerId,
        projectId: candidate.projectId,
        candidateId: candidate.id,
        kind: 'INTEGRATION_ERROR',
        failureCode: 'PREPARE_ERROR',
        title: 'Landing candidate prepare_candidate failed',
        detail: input.errorDetail ?? 'prepare_candidate failed with an error.',
        now,
      });
      return {
        alreadyTerminal: false,
        candidate,
        state: 'FAILED' as const,
        policySessionId: null,
        openItemId,
      };
    }, loggedRetry(this.logger, 'landingCandidate.onPrepareCompleted'));

    if (!committed.alreadyTerminal) {
      if (committed.state === 'PLANNING' && committed.policySessionId) {
        try {
          await this.policyGate.spawnPolicyGateForPlanning(
            input.ownerId,
            committed.candidate.id,
            committed.policySessionId,
            input.diffOverride,
          );
        } catch (error) {
          // Never leave the candidate in PLANNING behind a session that does not exist.
          const detail = describePolicyGateSpawnFailure('PLANNING', error);
          this.logger.warn(`candidate ${committed.candidate.id}: ${detail}`);
          const failed = await this.failCandidateWithRouting({
            ownerId: input.ownerId,
            candidateId: committed.candidate.id,
            failureCode: 'GATE_SESSION_FAILED',
            kind: 'INTEGRATION_ERROR',
            title: 'Policy Gate could not start its PLANNING session',
            detail,
            onlyIf: { state: 'PLANNING', policySessionId: committed.policySessionId },
          });
          if (failed) {
            return {
              candidateId: committed.candidate.id,
              state: 'FAILED',
              policySessionId: committed.policySessionId,
              openItemId: failed.openItemId,
            };
          }
        }
      } else if (isTerminalCandidateState(committed.state)) {
        await this.settleAndCleanHoldingRefPostCommit(committed.candidate, `prepare:${committed.state}`);
        if (committed.openItemId) {
          await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
        }
      }
    }

    return {
      candidateId: committed.candidate.id,
      state: committed.state,
      policySessionId: committed.policySessionId,
      openItemId: committed.openItemId,
    };
  }

  /**
   * Record a `LANDING_STEP_SHELL` job result on its `ProjectLandingPlanStep` and advance the
   * staged plan (launching Stage 1+ or transitioning to mandatory Turn 2 `JUDGING`).
   */
  async onShellStepCompleted(input: {
    ownerId: string;
    integrationJobId: string;
    jobState: string;
    exitCode?: number | null;
    errorCode?: string | null;
    summary?: string | null;
    /** The command's exit code the step expects (the check's `expectedExitCode`); 0 when absent. */
    expectedExitCode?: number;
    /** The check's whole reported tail, which the baseline comparison reads (`summary` is only its end). */
    outputTail?: string | null;
    /** The runner's `checks[0].baseline` (§3.1); absent from a runner that predates the baseline view. */
    baseline?: unknown;
    /** STEP_WALL_TIMEOUT: the ceiling the runner enforced, from its errorDetail. */
    wallCeilingSeconds?: number | null;
    /** How long the step's command ran, from the runner's check; falls back to the step's own start. */
    durationMs?: number | null;
  }): Promise<{
    stepId: string | null;
    candidateId: string | null;
    stepStatus: string | null;
  }> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{ state: string }>>`
        SELECT c.state FROM project_landing_candidate c
        JOIN project_landing_plan_step s ON s.candidate_id = c.id
        WHERE s.integration_job_id = ${input.integrationJobId}::uuid AND c.owner_id = ${input.ownerId}::uuid
        FOR UPDATE OF c`;
      if (candidate?.state !== 'VERIFYING') return null;
      const step = await tx.projectLandingPlanStep.findFirst({
        where: { integrationJobId: input.integrationJobId, ownerId: input.ownerId },
        select: {
          id: true, candidateId: true, planId: true, stageIndex: true, status: true, name: true, fromHardGuardrail: true, startedAt: true,
        },
      });
      if (!step) return null;
      if (step.status !== 'RUNNING' && step.status !== 'PENDING') {
        return {
          stepId: step.id,
          candidateId: step.candidateId,
          stageIndex: step.stageIndex,
          stepStatus: step.status,
          alreadySettled: true,
          stalled: false,
          wallTimeout: false,
          sandboxFailed: false,
          summary: null as string | null,
        };
      }

      const now = new Date();
      const stalled = input.errorCode === 'STEP_OUTPUT_STALLED';
      // §7.3: the runner stopped the step at its wall-clock ceiling. Infrastructure, like a stall: no check failed.
      const wallTimeout = input.errorCode === 'STEP_WALL_TIMEOUT';
      const mutated = input.errorCode === 'CHECK_MUTATED_TREE';
      // §6.4.1: the step's sandbox could not be provisioned or seeded, so its command never ran.
      const sandboxFailed = input.errorCode === 'SANDBOX_PROVISION_FAILED' || input.errorCode === 'SANDBOX_SEED_FAILED';
      const ranStatus =
        input.jobState === 'READY' || input.jobState === 'LANDED'
          ? 'PASSED'
          : input.jobState === 'CANCELLED'
            ? 'CANCELLED'
            : 'FAILED';
      // §3.1: a command that exited wrong is compared with its run in the baseline view, before anything is skipped.
      // A timeout, a stall, a lost sandbox or a mutated tree keeps today's handling and is never compared.
      const comparison = ranStatus === 'FAILED' && input.jobState === 'CHECK_FAILED' && !input.errorCode
        && typeof input.exitCode === 'number'
        ? compareWithBaseline({
            expectedExitCode: input.expectedExitCode ?? 0,
            candidate: { exitCode: input.exitCode, outputTail: input.outputTail ?? '' },
            baseline: input.baseline,
          })
        : null;
      // Choice 2A: a hard guardrail is never PREEXISTING. Failing the same way on the base, it stays FAILED, and
      // its receipt says baselineFailure so the gate sends it to the coordinator, who fixes the base first.
      const nextStatus = settledShellStepStatus(ranStatus, comparison, step.fromHardGuardrail);
      const ranSummary = mutated
        ? `CHECK_MUTATED_TREE: ${input.summary ?? 'shell step modified tracked files'}`
        : stalled
          ? `STEP_OUTPUT_STALLED: ${input.summary ?? 'shell step produced no output past idle ceiling'}`
          : wallTimeout
            ? stepWallTimeoutSummary({
                stepName: step.name,
                wallCeilingSeconds: input.wallCeilingSeconds ?? null,
                ranMs: input.durationMs ?? (step.startedAt ? now.getTime() - step.startedAt.getTime() : null),
              })
          : sandboxFailed
            ? `${input.errorCode}: ${input.summary ?? 'the step\'s sandbox could not run it'}`
            : (input.summary ?? (nextStatus === 'PASSED' ? 'Shell step passed.' : `Shell step ended ${input.jobState}.`));
      const summary = comparison
        ? `${baselineSentence(comparison, step.fromHardGuardrail)}\n${ranSummary}`
        : ranSummary;

      await tx.projectLandingPlanStep.update({
        where: { id: step.id },
        data: {
          status: nextStatus,
          exitCode: input.exitCode ?? (nextStatus === 'PASSED' ? 0 : null),
          summary,
          finishedAt: now,
          ...(comparison
            ? {
                baselineOutcome: comparison.outcome,
                baselineExitCode: comparison.baseExitCode,
                baselineSummary: baselineSummaryOf(comparison.sharedLines),
                failureFingerprint: {
                  exitCode: input.exitCode ?? null,
                  problemLines: comparison.problemLines.slice(0, FAILURE_FINGERPRINT_MAX_LINES),
                },
              }
            : {}),
        },
        select: { id: true },
      });

      if (nextStatus === 'FAILED') {
        await tx.projectLandingPlanStep.updateMany({
          where: { planId: step.planId, stageIndex: { gt: step.stageIndex }, status: 'PENDING' },
          data: {
            status: 'SKIPPED_UPSTREAM_FAIL',
            summary: `Skipped because stage ${step.stageIndex} step "${step.name}" failed.`,
            finishedAt: now,
          },
        });
      }

      return {
        stepId: step.id,
        candidateId: step.candidateId,
        stageIndex: step.stageIndex,
        stepStatus: nextStatus,
        alreadySettled: false,
        stalled,
        wallTimeout,
        sandboxFailed,
        summary,
      };
    }, loggedRetry(this.logger, 'landingCandidate.onShellStepCompleted'));

    if (!committed) {
      // The candidate ended before this job did (a sibling step failed it, or it was superseded). Nothing is recorded,
      // but this job's sandbox still goes (§6.4.1): one left QUEUED would start later and idle for nobody.
      const late = await this.prisma.projectLandingPlanStep.findFirst({
        where: { integrationJobId: input.integrationJobId, ownerId: input.ownerId },
        select: { id: true },
      });
      if (late) await this.verifiers.deleteShellStepSandboxes(input.ownerId, late.id);
      return { stepId: null, candidateId: null, stepStatus: null };
    }
    // §6.4.1: a sandboxed step's sandbox goes with its result, deleted rather than stopped (a no-op for a host step).
    await this.verifiers.deleteShellStepSandboxes(input.ownerId, committed.stepId);
    if (!committed.alreadySettled && committed.stepStatus !== 'CANCELLED') {
      await this.policyGate.advanceAfterStepFinished(
        input.ownerId,
        committed.candidateId,
        committed.stageIndex,
        {
          stalled: committed.stalled,
          wallTimeout: committed.wallTimeout,
          sandboxFailed: committed.sandboxFailed,
          stallSummary: committed.summary ?? undefined,
        },
      );
    }
    return {
      stepId: committed.stepId,
      candidateId: committed.candidateId,
      stepStatus: committed.stepStatus,
    };
  }

  /**
   * `verifier_report_step_result` entry point: runs honesty & isolation enforcement via
   * `LandingVerifierService`, then advances staged `execute_plan` / `JUDGING` if the step settled.
   */
  async reportVerifierStepResult(input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    stepId: string;
    actingSessionId: string;
    rawReport: unknown;
  }): Promise<VerifierStepReportOutcome> {
    const outcome = await this.verifiers.recordStepResult(input);
    if (outcome.stepFinished) {
      await this.policyGate.advanceAfterStepFinished(
        input.ownerId,
        outcome.candidateId,
        outcome.stageIndex,
      );
    }
    return outcome;
  }

  /**
   * Owner interactive `/approve` (`POST /projects/:id/landings/:candidateId/approve`, §7.1, §9.3, §10.3).
   *
   * Refuses ANY request carrying `X-Orbit-Session-Id` before reading anything, then atomically
   * enforces all `land_tree` authority & J2/M7 invariants under the J1 partial unique index:
   *   - `policy.confirmedAt !== null`
   *   - `candidate.policyRevision === policy.policyRevision`
   *   - `plan.candidateTreeSha === candidate.candidateTreeSha` and every step is `PASSED` or `REUSED`
   *   - `candidate.gateVerdict === 'PASS'`
   *   - `{ candidateTreeSha, policyRevision }` CAS matches the standing candidate and policy
   * Transitions `AWAITING_OWNER -> QUEUED_TO_LAND`, and the queue lands it: at once when no other landing
   * holds the serial line (J1), otherwise when its turn comes (docs/design/parallel-landing-queue.md §3.3).
   */
  async approveCandidate(input: {
    ownerId: string;
    /** The person approving; the account itself when none is named. */
    actorId?: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string | undefined;
    candidateTreeSha: string;
    policyRevision: number;
  }): Promise<{
    candidateId: string;
    state: 'LANDING' | 'QUEUED_TO_LAND';
    landJobId: string | null;
    candidateTreeSha: string;
    policyRevision: number;
    approvalQueued?: true;
    queuedToLandAt?: string | null;
    queuePosition?: number | null;
    queueLength?: number | null;
  }> {
    refuseLandingCandidateActingSession(input.actingSessionId);
    if (typeof input.candidateTreeSha !== 'string' || typeof input.policyRevision !== 'number') {
      throw new BadRequestException({
        code: 'CANDIDATE_APPROVAL_CAS_INVALID',
        message: 'approve requires candidateTreeSha (40-char hex) and policyRevision (positive integer).',
      });
    }
    const approvedById = await this.assertDecides(input);

    const committed = await this.approveOnce({ ...input, approvedById });
    const landed = await this.promoteQueue(committed.serialKey, committed.candidateId);
    const landJobId = landed?.candidateId === committed.candidateId ? landed.landJobId : null;
    this.push?.scheduleBadgeSync(input.ownerId);

    let queuePosition: number | null = null;
    let queueLength: number | null = null;
    if (!landJobId) {
      const [pos] = await this.prisma.$queryRaw<Array<{ queuePosition: number; queueLength: number }>>`
        SELECT ranked."queuePosition", ranked."queueLength"
          FROM (
            SELECT "id",
                   ROW_NUMBER() OVER (ORDER BY "queued_to_land_at" ASC, "id" ASC)::int AS "queuePosition",
                   COUNT(*) OVER ()::int AS "queueLength"
              FROM "project_landing_candidate"
             WHERE "serial_key" = ${committed.serialKey}
               AND "state" = 'QUEUED_TO_LAND'
          ) ranked
         WHERE ranked."id" = ${committed.candidateId}::uuid`;
      queuePosition = pos?.queuePosition ?? null;
      queueLength = pos?.queueLength ?? null;
    }

    return {
      candidateId: committed.candidateId,
      state: landJobId ? 'LANDING' : 'QUEUED_TO_LAND',
      landJobId,
      candidateTreeSha: committed.candidateTreeSha,
      policyRevision: committed.policyRevision,
      ...(landJobId
        ? {}
        : {
            approvalQueued: true as const,
            queuedToLandAt: committed.queuedToLandAt?.toISOString() ?? null,
            queuePosition,
            queueLength,
          }),
    };
  }

  /** The person deciding a landing, who must be the one its project answers to. */
  private async assertDecides(input: { ownerId: string; actorId?: string; projectId: string }): Promise<string> {
    const personId = input.actorId ?? input.ownerId;
    await assertInCharge(this.prisma, input.ownerId, personId, { projectId: input.projectId });
    return personId;
  }

  /** The one transaction of `approveCandidate`. Pressing again while the approval waits in the queue changes nothing. */
  private async approveOnce(input: {
    ownerId: string;
    approvedById: string;
    projectId: string;
    candidateId: string;
    candidateTreeSha: string;
    policyRevision: number;
  }): Promise<{
    candidateId: string;
    serialKey: string;
    candidateTreeSha: string;
    policyRevision: number;
    queuedToLandAt: Date | null;
  }> {
    return withTransactionRetry(this.prisma, async (tx) => {
      const candidate = await lockCandidateForLandingInTx(tx, {
        candidateId: input.candidateId,
        projectId: input.projectId,
        ownerId: input.ownerId,
      });
      if (!candidate) throw new NotFoundException('landing candidate not found');
      const alreadyQueued = isQueuedOwnerApproval(candidate);
      if (candidate.state !== 'AWAITING_OWNER' && !alreadyQueued) {
        throw new ConflictException({
          code: 'CANDIDATE_NOT_AWAITING_OWNER',
          message: `Cannot approve landing candidate in state ${candidate.state}.`,
          state: candidate.state,
        });
      }

      const { policy, plan, steps } = await readLandTreeInputsInTx(tx, candidate);
      assertLandTreePreconditions({
        candidate,
        policy,
        plan,
        steps,
        mode: {
          kind: 'OWNER_APPROVE',
          candidateTreeSha: input.candidateTreeSha,
          policyRevision: input.policyRevision,
        },
      });

      let queuedToLandAt = candidate.queuedToLandAt;
      if (!alreadyQueued) {
        const now = new Date();
        queuedToLandAt = candidate.queuedToLandAt ?? now;
        await settleOwnerReviewItemsInTx(tx, {
          projectId: candidate.projectId,
          candidateId: candidate.id,
          resolution: 'APPROVED',
          resolvedBy: 'USER',
          resolvedByUserId: input.approvedById,
          note: 'The account owner approved this landing candidate.',
          now,
        });
        // Durable approval binding (parallel-landing-queue.md §1.3): PROMPT_INJECTION approvals are
        // strictly single-tree and never persisted as carryable approvals.
        const durable = candidate.needsOwnerReason !== 'PROMPT_INJECTION';
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: {
            state: 'QUEUED_TO_LAND',
            queuedToLandAt,
            queuedBy: 'OWNER',
            decidedById: input.approvedById,
            ...(durable
              ? {
                  approvedPatchDigest: candidate.candidatePatchDigest,
                  approvedPolicyRevision: policy!.policyRevision,
                  approvedRiskLevel: plan!.riskLevel,
                  approvedAt: now,
                  approvedByUserId: input.approvedById,
                  approvedGateVerdict: candidate.gateVerdict,
                  approvedNeedsOwnerReason:
                    candidate.gateVerdict === 'NEEDS_OWNER' && candidate.needsOwnerReason === 'OWNER_JUDGMENT'
                      ? 'OWNER_JUDGMENT'
                      : null,
                }
              : {}),
          },
          select: { id: true },
        });
        await followCandidateInTx(tx, candidate.id, now);
      }
      return {
        candidateId: candidate.id,
        serialKey: candidate.serialKey,
        candidateTreeSha: candidate.candidateTreeSha!,
        policyRevision: candidate.policyRevision,
        queuedToLandAt,
      };
    }, loggedRetry(this.logger, 'landingCandidate.approve'));
  }

  /**
   * `QUEUED_TO_LAND -> LANDING` and its `LAND_CANDIDATE` job, in the caller's transaction (the candidate row
   * held `FOR UPDATE`, its land-tree preconditions checked). The job carries an `owner-approved` event unless
   * it lands on an AUTOMATIC policy, where the owner approved nothing. `waited` words that event: another
   * landing held the line when the candidate was queued. A J1 unique violation surfaces as `SerialLineTaken`.
   */
  private async enterLandingInTx(
    tx: Prisma.TransactionClient,
    candidate: LockedLandingCandidate,
    waited: boolean,
  ): Promise<{ landJobId: string; wakeRunnerIds: string[] }> {
    assertValidCandidateTransition(candidate.state, 'LANDING');
    try {
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: 'LANDING' },
        select: { id: true },
      });
    } catch (error) {
      if (isLandingJ1Conflict(error)) throw new SerialLineTaken();
      throw error;
    }

    const project = await tx.project.findFirst({
      where: { id: candidate.projectId, ownerId: candidate.ownerId },
      select: { coordinatorSessionId: true },
    });
    const host = await candidateHostSession(tx, {
      coordinatorSessionId: project?.coordinatorSessionId, landingId: candidate.landingId,
    });
    const existingJobs = await tx.projectIntegrationJob.count({
      where: { landingId: candidate.landingId, kind: 'LAND_CANDIDATE' },
    });
    const generation = existingJobs + 1;
    const landJobId = randomUUID();
    await tx.projectIntegrationJob.create({
      data: {
        id: landJobId,
        projectId: candidate.projectId,
        ownerId: candidate.ownerId,
        codebaseId: candidate.codebaseId,
        kind: 'LAND_CANDIDATE',
        generation,
        sessionId: host.sessionId,
        landingId: candidate.landingId,
        serialKey: candidate.serialKey,
        targetRef: candidate.upstreamRef,
        upstreamRef: candidate.upstreamRef,
        sourceRef: candidate.candidateRef ?? candidateHoldingRef(candidate.id),
        sourceSha: candidate.candidateCommitSha,
        upstreamSha: candidate.baseSha,
        testedSha: candidate.candidateCommitSha,
        testedTreeSha: candidate.candidateTreeSha,
        // project_integration_job_automatic_chk (0301) allows true on LAND_PROMOTION only; what lets a
        // candidate land is its own `queued_by`.
        confirmedAutomatically: false,
        state: 'QUEUED',
        idempotencyKey: `ij:v1:LAND_CANDIDATE:${candidate.id}:${generation}`,
      },
      select: { id: true },
    });

    if (candidate.queuedBy !== 'AUTOMATIC') {
      const inherited = candidate.queuedBy === 'INHERITED_OWNER_APPROVAL';
      await appendIntegrationJobEvent(tx, {
        jobId: landJobId,
        key: 'owner-approved',
        kind: 'ENQUEUED',
        // An approval from before 2390 has nobody stored with it. It is a personal account's, whose id is its person's.
        actor: { type: 'OWNER', userId: candidate.decidedById ?? candidate.ownerId },
        data: {
          cause: 'DECISION',
          approvalSource: inherited ? 'INHERITED_OWNER_APPROVAL' : waited ? 'QUEUED_OWNER_APPROVAL' : 'OWNER_APPROVED',
          candidateId: candidate.id,
          ...(inherited ? { parentCandidateId: candidate.catchUpFromId } : {}),
          policyRevision: candidate.policyRevision,
          queuedToLandAt: candidate.queuedToLandAt!.toISOString(),
        },
        text: inherited
          ? `Inherited owner approval for Smart Catch-Up child candidate${waited ? ', queued while another landing held the line, is landing now' : ''}.`
          : waited
            ? 'Owner approval, queued while another landing held the line, is landing now.'
            : 'Owner approved landing candidate.',
      });
    }

    return { landJobId, wakeRunnerIds: await runnersToWakeForJob(tx, landJobId) };
  }

  /**
   * Land what waits for one serial line, first come first served (docs/design/parallel-landing-queue.md
   * §3.6), if the line is free. Runs after the commit of whatever queued a candidate or freed the line, and
   * for every line on the reaper's tick. At most one candidate lands; one that may no longer land on the
   * authority that queued it leaves the queue (`reconcileOwnerReview`: it is gated again, goes to agents,
   * or waits for the owner like any other candidate) and the next one is tried. `justQueuedId` names the
   * candidate the caller queued a moment ago. Returns the one it landed, null when none did. It never throws:
   * whatever it could not land is still in the queue for the next call. What freed the line may have ended a hold, so
   * whatever waited for the branch gets its turn as well.
   */
  async promoteQueue(serialKey: string, justQueuedId?: string): Promise<{ candidateId: string; landJobId: string } | null> {
    const landed = await this.landNext(serialKey, justQueuedId);
    if (landingHoldsInUse()) await this.holdLine?.advance();
    return landed;
  }

  /** `promoteQueue` for the candidates alone. */
  private async landNext(serialKey: string, justQueuedId?: string): Promise<{ candidateId: string; landJobId: string } | null> {
    try {
      for (;;) {
        const head = await this.promoteQueueHead(serialKey, justQueuedId);
        if (head === 'LINE_BUSY') {
          // Whoever freed the line while that transaction held the head had to skip it, so look again now.
          if (await this.prisma.projectLandingCandidate.count({ where: { serialKey, state: 'LANDING' } }) > 0) return null;
          continue;
        }
        if (!head) return null;
        const { id, ownerId, projectId } = head.candidate;
        if (head.landJobId !== null) {
          for (const runnerId of head.wakeRunnerIds) this.realtime?.notifyRunnerWake(runnerId);
          this.push?.scheduleBadgeSync(ownerId);
          return { candidateId: id, landJobId: head.landJobId };
        }
        const moved = await this.reconcileOwnerReview({ id, ownerId, projectId }).catch((error) => {
          this.logger.warn(`reconciling landing candidate ${id} failed: ${(error as Error)?.message ?? error}`);
          return undefined;
        });
        // Still landable, but only on the owner's say: it is an ordinary approval now, so tell them.
        if (moved === null) {
          void this.push?.notifyLandingCandidateAwaitingOwner(id);
          this.push?.scheduleBadgeSync(ownerId);
        }
      }
    } catch (error) {
      this.logger.warn(`promoting the landing queue of ${serialKey} failed: ${(error as Error)?.message ?? error}`);
      return null;
    }
  }

  /**
   * One transaction of `promoteQueue`. It locks the head of the queue and no other candidate row (rank 60),
   * and moves it to LANDING, or to AWAITING_OWNER (`landJobId` null) when its authority no longer holds.
   * `LINE_BUSY` when another candidate is landing; null when the queue is empty, somebody else holds the head, or the
   * branch is held and it is not this candidate's turn.
   *
   * Under a hold the head is the first that may go (`headUnderHoldsInTx`): the landing that has the branch, however early
   * the others were queued.
   */
  private async promoteQueueHead(serialKey: string, justQueuedId?: string): Promise<{
    candidate: LockedLandingCandidate;
    landJobId: string | null;
    wakeRunnerIds: string[];
  } | 'LINE_BUSY' | null> {
    try {
      return await withTransactionRetry(this.prisma, async (tx) => {
        const mayGo = landingHoldsInUse() ? await this.headUnderHoldsInTx(tx, serialKey) : undefined;
        if (mayGo === null) return null;
        // SKIP LOCKED skips a held head and never passes it: its holder is deciding it, and promotes afterwards.
        const [candidate] = await tx.$queryRaw<LockedLandingCandidate[]>`
          SELECT ${LOCKED_CANDIDATE_COLUMNS}
            FROM "project_landing_candidate"
           WHERE "id" = (
                   SELECT head."id"
                     FROM "project_landing_candidate" head
                    WHERE head."serial_key" = ${serialKey}
                      AND head."state" = 'QUEUED_TO_LAND'
                      ${mayGo ? Prisma.sql`AND head."id" = ${mayGo}::uuid` : Prisma.empty}
                    ORDER BY head."queued_to_land_at" ASC, head."id" ASC
                    LIMIT 1)
             AND "state" = 'QUEUED_TO_LAND'
             FOR UPDATE SKIP LOCKED`;
        if (!candidate) return null;
        if (await serialLineBusyInTx(tx, candidate)) return 'LINE_BUSY';

        const { policy, plan, steps } = await readLandTreeInputsInTx(tx, candidate);
        const mode = await this.queuedLandingModeInTx(tx, candidate, policy, plan);
        if (mode === null || landTreePreconditionFailure({ candidate, policy, plan, steps, mode })) {
          assertValidCandidateTransition(candidate.state, 'AWAITING_OWNER');
          await tx.projectLandingCandidate.update({
            where: { id: candidate.id },
            data: { state: 'AWAITING_OWNER', queuedBy: null, decidedById: null },
            select: { id: true },
          });
          await followCandidateInTx(tx, candidate.id);
          return { candidate, landJobId: null, wakeRunnerIds: [] };
        }
        return { candidate, ...await this.enterLandingInTx(tx, candidate, candidate.id !== justQueuedId) };
      }, loggedRetry(this.logger, 'landingCandidate.promoteQueueHead'));
    } catch (error) {
      if (error instanceof SerialLineTaken) return 'LINE_BUSY';
      throw error;
    }
  }

  /**
   * The first candidate queued on this serial line that its account's hold lets land now (landing-hold-check.ts); null when
   * every one has to wait. Each account's lock is the one a hold is taken under (landing-hold.ts#takeHold), so none begins
   * meanwhile, and it comes before every row lock. A hold of one account keeps no other account's landing waiting.
   */
  private async headUnderHoldsInTx(tx: Prisma.TransactionClient, serialKey: string): Promise<string | null> {
    const queued = await tx.projectLandingCandidate.findMany({
      where: { serialKey, state: 'QUEUED_TO_LAND' }, orderBy: [{ queuedToLandAt: 'asc' }, { id: 'asc' }],
      select: { id: true, ownerId: true, codebaseId: true, upstreamRef: true },
    });
    const codebases = await tx.projectCodebase.findMany({
      where: { id: { in: queued.map((one) => one.codebaseId) } }, select: { id: true, canonicalRepoUrl: true },
    });
    const holds = new Map<string, LandingHold | null>();
    for (const ownerId of [...new Set(queued.map((one) => one.ownerId))].sort()) {
      const { codebaseId, upstreamRef } = queued.find((one) => one.ownerId === ownerId)!;
      const repoUrl = codebases.find((codebase) => codebase.id === codebaseId)?.canonicalRepoUrl;
      const repoKey = landingRepositoryIdentity(repoUrl);
      if (!repoKey || !landingHoldEnabled(repoKey)) continue;
      await lockHeldBranchInTx(tx, { ownerId, repoKey, branchRef: `refs/heads/${branchName(upstreamRef)}` });
      holds.set(ownerId, await holdOnBranch(tx, { ownerId, repoUrl, branch: upstreamRef }, { inTransaction: true }));
    }
    const mayGo = queued.filter(({ id, ownerId, upstreamRef }) =>
      !waitsFor(holds.get(ownerId) ?? null, { kind: 'PROJECT_LANDING', id, branch: upstreamRef }));
    return (mayGo.find(({ id, ownerId }) => holds.get(ownerId)?.candidateId === id) ?? mayGo[0])?.id ?? null;
  }

  /**
   * Take back a landing whose turn no runner took up in 90 seconds, so the next in line can go (§3.12.2). One conditional
   * write cancels its job while it was never claimed, and the candidate goes back to its place only if that write changed
   * the row: a runner claiming it at the same moment either has the job, and the landing goes on, or finds it cancelled.
   */
  private takeBackLanding(candidateId: string, now: Date): Promise<boolean> {
    return withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{ state: string; landingId: string }>>`
        SELECT "state", "landing_id" AS "landingId" FROM "project_landing_candidate" WHERE "id" = ${candidateId}::uuid FOR UPDATE`;
      if (candidate?.state !== 'LANDING' && candidate?.state !== 'QUEUED_TO_LAND') return false;
      if (candidate.state === 'LANDING') {
        const cancelled = await tx.projectIntegrationJob.updateMany({
          where: { landingId: candidate.landingId, kind: 'LAND_CANDIDATE', state: 'QUEUED', claimedAt: null, claimGeneration: 0 },
          data: { state: 'CANCELLED', finishedAt: now, updatedAt: now },
        });
        if (cancelled.count === 0) return false;
        assertValidCandidateTransition(candidate.state, 'QUEUED_TO_LAND');
      }
      const { queuedToLandAt } = await tx.projectLandingCandidate.update({
        where: { id: candidateId }, data: { state: 'QUEUED_TO_LAND', landSkippedAt: now }, select: { queuedToLandAt: true },
      });
      await recordSkipInTx(tx, { kind: 'PROJECT_LANDING', id: candidateId, queuedAt: queuedToLandAt! }, 'NOT_CLAIMED', now);
      return true;
    }, loggedRetry(this.logger, 'landingCandidate.takeBackLanding'));
  }

  /**
   * The authority a queued candidate lands on: the one that queued it and no other. Only the owner's own press is an
   * owner approval, and a PASS has to qualify again the way it did when it was signed. Null when it no longer does.
   */
  private async queuedLandingModeInTx(
    tx: Prisma.TransactionClient,
    candidate: Parameters<PolicyGateService['passLandingModeInTx']>[1] & { queuedBy: string | null },
    policy: Parameters<PolicyGateService['passLandingModeInTx']>[2],
    plan: Parameters<PolicyGateService['passLandingModeInTx']>[3],
  ): Promise<LandTreeGatePreconditions['mode'] | null> {
    if (candidate.queuedBy === 'OWNER') {
      return {
        kind: 'OWNER_APPROVE',
        candidateTreeSha: candidate.candidateTreeSha ?? '',
        policyRevision: candidate.policyRevision,
      };
    }
    const passMode = await this.policyGate.passLandingModeInTx(tx, candidate, policy, plan);
    return passMode?.kind === candidate.queuedBy ? passMode : null;
  }

  /** The reaper's pass over every serial line with a queue, for a promotion that was lost. Returns the ids it landed. */
  async promoteQueues(tick?: LoopTick): Promise<string[]> {
    const lines = await this.prisma.projectLandingCandidate.findMany({
      where: { state: 'QUEUED_TO_LAND' },
      distinct: ['serialKey'],
      select: { serialKey: true },
    });
    tick?.handled(lines.length);
    const landed: string[] = [];
    for (const { serialKey } of lines) {
      const promoted = await this.promoteQueue(serialKey);
      if (promoted) landed.push(promoted.candidateId);
    }
    return landed;
  }

  /**
   * "It's safe · let agents continue" (`POST /projects/:id/landings/:candidateId/clear-injection`,
   * docs/landing-agent-first-design.md §3.4, R3, choice 10A). The owner read the content the gate flagged
   * as a prompt injection on a candidate whose checks did not all finish, and hands it back to agents:
   * the candidate goes `AWAITING_OWNER -> FAILED` (`VERIFICATION_INCOMPLETE`) with who cleared it and
   * when, and its landing-fix item opens. Accepts exactly what sets `ownerActions.clearInjection`; any
   * request carrying `X-Orbit-Session-Id` is refused first.
   */
  async clearInjection(input: {
    ownerId: string;
    actorId?: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string | undefined;
  }): Promise<{ candidateId: string; state: 'FAILED'; failureCode: 'VERIFICATION_INCOMPLETE'; openItemId: string }> {
    refuseLandingCandidateActingSession(input.actingSessionId);
    const clearedById = await this.assertDecides(input);
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const candidate = await lockCandidateForLandingInTx(tx, input);
      if (!candidate) throw new NotFoundException('landing candidate not found');
      if (candidate.state !== 'AWAITING_OWNER') {
        throw new ConflictException({
          code: 'CANDIDATE_NOT_AWAITING_OWNER',
          message: `Cannot clear a flagged injection on a landing candidate in state ${candidate.state}.`,
          state: candidate.state,
        });
      }
      const { policy, plan, steps } = await readLandTreeInputsInTx(tx, candidate);
      const actions = ownerActionsFor(candidate, policy, plan, steps);
      if (!actions?.clearInjection) {
        throw new ConflictException({
          code: 'CANDIDATE_INJECTION_NOT_CLEARABLE',
          message: 'Only a candidate the Policy Gate flagged as a prompt injection, with checks that did not all '
            + 'finish, can be handed back to agents this way.',
        });
      }
      const now = new Date();
      const unfinished = unfinishedStepNames(steps);
      const opened = await failAsVerificationIncompleteInTx(tx, {
        ownerId: candidate.ownerId,
        projectId: candidate.projectId,
        candidateId: candidate.id,
        detail: `The owner reviewed the content the Policy Gate flagged on tree ${candidate.candidateTreeSha?.slice(0, 7) ?? 'unknown'} `
          + `and cleared it at ${now.toISOString()}. ${unfinished.length} check(s) had not finished: ${unfinished.join(', ')}. `
          + 'Agents fix them and resubmit.',
        data: { injectionClearedAt: now, injectionClearedByUserId: clearedById },
        now,
      });
      return { candidate, openItemId: opened.itemId };
    }, loggedRetry(this.logger, 'landingCandidate.clearInjection'));

    await settleCandidateLanding(this.prisma, committed.candidate.landingId);
    await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
    this.push?.scheduleBadgeSync(input.ownerId);
    return {
      candidateId: committed.candidate.id,
      state: 'FAILED',
      failureCode: 'VERIFICATION_INCOMPLETE',
      openItemId: committed.openItemId,
    };
  }

  /**
   * Owner interactive `/decline` (`POST /projects/:id/landings/:candidateId/decline`, §9.3, §10.3).
   * Strictly refuses any request carrying `X-Orbit-Session-Id`.
   */
  async declineCandidate(input: {
    ownerId: string;
    actorId?: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string | undefined;
    reason?: string;
    /** `DO_NOT_LAND` or `NEEDS_CHANGES`; anything else reads as `NEEDS_CHANGES` (`declineReasonKindForWake`). */
    reasonKind?: unknown;
  }): Promise<{ candidateId: string; state: 'DECLINED'; landingSettled: boolean; cleanedHoldingRef: string | null }> {
    refuseLandingCandidateActingSession(input.actingSessionId);
    const decidedById = await this.assertDecides(input);
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        serialKey: string;
        candidateRef: string | null;
        state: string;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "serial_key" AS "serialKey", "candidate_ref" AS "candidateRef", "state"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "project_id" = ${input.projectId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      assertValidCandidateTransition(candidate.state, 'DECLINED');

      // The reason and its kind are kept on the candidate (2293), normalised exactly as the wake
      // carries them, so a client reading the DECLINED row later shows the same words and meaning.
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: {
          state: 'DECLINED',
          settledAt: new Date(),
          decidedById,
          declineReason: declineReasonForWake(input.reason),
          declineReasonKind: declineReasonKindForWake(input.reasonKind),
        },
        select: { id: true },
      });
      await followCandidateInTx(tx, candidate.id);
      return candidate;
    }, loggedRetry(this.logger, 'landingCandidate.decline'));

    if (committed.state === 'QUEUED_TO_LAND') await this.promoteQueue(committed.serialKey);
    const teardown = await this.settleAndCleanHoldingRefPostCommit(
      committed,
      `declined:${input.reason?.trim() || 'owner declined'}`,
    );
    this.push?.scheduleBadgeSync(input.ownerId);
    // Tell the standing coordinator, after the commit: DECLINED is terminal and nothing else
    // re-derives the staged work this candidate carried (`LANDING_CANDIDATE_DECLINED`). A failed
    // delivery must not turn the owner's committed decline into an error.
    await this.landingCoordinator?.afterDeclined(committed.id, input.reason, input.reasonKind).catch((error: unknown) => {
      this.logger.warn(
        `LANDING_CANDIDATE_DECLINED delivery for candidate ${committed.id} failed: ${(error as Error)?.message ?? error}`,
      );
    });

    return {
      candidateId: committed.id,
      state: 'DECLINED',
      landingSettled: teardown.landingSettled,
      cleanedHoldingRef: teardown.cleanedHoldingRef,
    };
  }

  /**
   * Owner interactive `/cancel` (`POST /projects/:id/landings/:candidateId/cancel`, §7.2, §9.3, §10.3).
   * Strictly refuses any request carrying `X-Orbit-Session-Id`.
   */
  async cancelCandidateForOwner(input: {
    ownerId: string;
    actorId?: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string | undefined;
    reason?: string;
  }): Promise<CancelCandidateOutcome> {
    refuseLandingCandidateActingSession(input.actingSessionId);
    const decidedById = await this.assertDecides(input);
    const outcome = await this.cancelOrSupersedeCandidate({
      ownerId: input.ownerId,
      decidedById,
      projectId: input.projectId,
      candidateId: input.candidateId,
      targetState: 'CANCELLED',
      reason: input.reason?.trim() || 'Cancelled by owner',
    });
    this.push?.scheduleBadgeSync(input.ownerId);
    return outcome;
  }

  /**
   * Observe a project's landing candidates (`GET /projects/:id/landings`, §7.3, §10.3), computing
   * read-derived `quiet` and `quietSeconds` when `outputMovedAt` is > 15 minutes old.
   */
  async listLandings(input: {
    ownerId: string;
    projectId: string;
    candidateId?: string;
    state?: string;
    followLineage?: boolean;
    now?: Date;
    /** Who reads, for what they may do about a hold: this person (the account's owner when absent), or an agent. */
    personId?: string;
    agent?: HoldReader;
  }): Promise<ProjectLandingsResponse> {
    const project = await this.prisma.project.findFirst({
      where: { id: input.projectId, ownerId: input.ownerId },
      select: { id: true },
    });
    if (!project) throw new NotFoundException('project not found');

    const now = input.now ?? new Date();
    const holdsOf = (rows: Parameters<typeof candidateHolds>[2]) => candidateHolds(
      this.prisma, input.ownerId, rows, () => input.agent ?? personReading(this.prisma, input.ownerId, input.personId ?? input.ownerId), now,
    );
    const trimmedState = input.state?.trim();
    const stateFilter: Prisma.ProjectLandingCandidateWhereInput = trimmedState
      ? trimmedState.toLowerCase() === 'active'
        ? { state: { in: [...LIVE_CANDIDATE_STATES] } }
        : { state: trimmedState }
      : {};

    if (input.candidateId) {
      const [landingPolicy, requested] = await Promise.all([
        readProjectLandingPolicySummary(this.prisma, input.projectId),
        this.prisma.projectLandingCandidate.findFirst({
          where: {
            id: input.candidateId,
            projectId: input.projectId,
            ownerId: input.ownerId,
          },
        }),
      ]);
      if (!requested) {
        throw new NotFoundException('landing candidate not found');
      }

      // Smart Catch-Up descendant resolution: walk catchUpFromId -> newest active/latest child.
      const visited = new Set<string>([requested.id]);
      let latestDescendant: typeof requested | null = null;
      let cursorId = requested.id;
      for (let depth = 0; depth < 32; depth += 1) {
        const children = await this.prisma.projectLandingCandidate.findMany({
          where: {
            projectId: input.projectId,
            ownerId: input.ownerId,
            catchUpFromId: cursorId,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 5,
        });
        const nextChild =
          children.find((child) => (LIVE_CANDIDATE_STATES as readonly string[]).includes(child.state) && !visited.has(child.id))
          ?? children.find((child) => !visited.has(child.id));
        if (!nextChild) break;
        visited.add(nextChild.id);
        latestDescendant = nextChild;
        cursorId = nextChild.id;
      }

      const toHydrate = latestDescendant ? [requested, latestDescendant] : [requested];
      const hydrated = await hydrateLandingCandidateDtos(this.prisma, input.ownerId, toHydrate, { now, holdById: await holdsOf(toHydrate) });
      const requestedDto = hydrated[0]!;
      const latestInLineageDto = latestDescendant ? hydrated[1]! : null;

      const selectedRow = input.followLineage && latestDescendant ? latestDescendant : requested;
      const matchesState =
        !trimmedState
        || (trimmedState.toLowerCase() === 'active'
          ? (LIVE_CANDIDATE_STATES as readonly string[]).includes(selectedRow.state)
          : selectedRow.state === trimmedState);

      return {
        projectId: input.projectId,
        landingPolicy,
        candidates: matchesState ? [input.followLineage && latestInLineageDto ? latestInLineageDto : requestedDto] : [],
        latestInLineage: latestInLineageDto,
      };
    }

    const [landingPolicy, candidates] = await Promise.all([
      readProjectLandingPolicySummary(this.prisma, input.projectId),
      this.prisma.projectLandingCandidate.findMany({
        where: {
          projectId: input.projectId,
          ownerId: input.ownerId,
          ...stateFilter,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 50,
      }),
    ]);
    if (candidates.length === 0) {
      return { projectId: input.projectId, landingPolicy, candidates: [], latestInLineage: null };
    }

    const dtos = await hydrateLandingCandidateDtos(this.prisma, input.ownerId, candidates, { now, holdById: await holdsOf(candidates) });

    return { projectId: input.projectId, landingPolicy, candidates: dtos, latestInLineage: null };
  }

  /**
   * MCP `project_landing_get` (`GET /runner/projects/:id/landings`, §10.3): read-only candidate
   * observation scoped strictly to a session belonging to this project and owner.
   */
  async listLandingsForAgent(input: {
    ownerId: string;
    projectId: string;
    sessionId: string | undefined;
    viewer: WorkViewer;
    candidateId?: string;
    state?: string;
    followLineage?: boolean;
    now?: Date;
  }): Promise<ProjectLandingsResponse> {
    const project = await this.prisma.project.findFirst({
      where: { id: input.projectId, ownerId: input.ownerId },
      select: { id: true },
    });
    if (!project) throw new NotFoundException('project not found');

    const rawSessionId = input.sessionId?.trim();
    if (!rawSessionId) {
      throw new ForbiddenException({
        code: 'LANDING_READ_SESSION_REQUIRED',
        message: 'project_landing_get requires X-Orbit-Session-Id naming a session of this project.',
      });
    }
    let resolvedSessionId: string;
    try {
      resolvedSessionId = toUuid(rawSessionId);
    } catch {
      throw new ForbiddenException({
        code: 'NOT_PROJECT_SESSION',
        message: 'X-Orbit-Session-Id does not belong to this project.',
      });
    }
    const session = await this.prisma.session.findFirst({
      where: { id: resolvedSessionId, ownerId: input.ownerId },
      select: { id: true },
    });
    const membership = session ? await readSessionProjectMembership(this.prisma, resolvedSessionId) : null;
    if (membership?.projectId !== input.projectId) {
      throw new ForbiddenException({
        code: 'NOT_PROJECT_SESSION',
        message: 'X-Orbit-Session-Id does not belong to this project.',
      });
    }

    return this.listLandings({
      ownerId: input.ownerId,
      projectId: input.projectId,
      candidateId: input.candidateId,
      state: input.state,
      followLineage: input.followLineage,
      now: input.now,
      agent: sessionReading(input.viewer, resolvedSessionId),
    });
  }

  /**
   * Guarded candidate state transition across the remaining state machine edges
   * (`AWAITING_OWNER -> DECLINED`, `LANDING -> PULL_REQUEST | LANDED | FAILED`,
   * `PULL_REQUEST -> LANDED | FAILED`), enforcing the closed transition table, writing M9
   * per-task `SessionMergeReceipt` rows + `storeDerivedProjectStatus` + rev 47
   * `PROJECT_MERGED_INTO_UPSTREAM` wake on `LANDED`, and settling `ProjectLanding` + cleaning
   * holding refs on every terminal state.
   */
  async transitionCandidateState(input: {
    ownerId: string;
    candidateId: string;
    to: ProjectLandingCandidateState;
    failureCode?: CandidateFailureCode | null;
    pullRequestId?: string | null;
    landedSha?: string | null;
    landedTreeSha?: string | null;
    targetShaBefore?: string | null;
    integrationJobId?: string | null;
    confirmedAutomatically?: boolean;
  }): Promise<{
    candidateId: string;
    from: ProjectLandingCandidateState;
    to: ProjectLandingCandidateState;
    receiptIds?: string[];
  }> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        upstreamRef: string;
        sourceTaskIds: string[];
        sourceCommits: Prisma.JsonValue;
        baseSha: string | null;
        candidateCommitSha: string | null;
        candidateTreeSha: string | null;
        candidateRef: string | null;
        state: string;
        createdAt: Date;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "upstream_ref" AS "upstreamRef",
               "source_task_ids" AS "sourceTaskIds", "source_commits" AS "sourceCommits",
               "base_sha" AS "baseSha", "candidate_commit_sha" AS "candidateCommitSha",
               "candidate_tree_sha" AS "candidateTreeSha", "candidate_ref" AS "candidateRef",
               "state", "created_at" AS "createdAt"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      if (candidate.state === input.to) {
        return { candidate, from: input.to, to: input.to, terminal: false, receiptIds: [], alreadyApplied: true };
      }
      assertValidCandidateTransition(candidate.state, input.to);

      const terminal = isTerminalCandidateState(input.to);
      let receiptIds: string[] = [];
      if (input.to === 'LANDED' && input.landedSha) {
        const landJob = input.integrationJobId
          ? { id: input.integrationJobId, confirmedAutomatically: input.confirmedAutomatically === true }
          : await tx.projectIntegrationJob.findFirst({
              where: { landingId: candidate.landingId, kind: 'LAND_CANDIDATE' },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              select: { id: true, confirmedAutomatically: true },
            });
        const written = await writeCandidateLandedReceiptsInTx(tx, {
          candidate,
          jobId: landJob?.id ?? candidate.id,
          state: 'LANDED',
          landedSha: input.landedSha,
          targetShaBefore: input.targetShaBefore ?? candidate.baseSha,
          testedTreeSha: candidate.candidateTreeSha,
          landedTreeSha: input.landedTreeSha ?? candidate.candidateTreeSha,
          confirmedAutomatically: input.confirmedAutomatically ?? (landJob?.confirmedAutomatically === true),
        });
        receiptIds = written.receiptIds;
      }

      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: {
          state: input.to,
          ...(input.failureCode !== undefined ? { failureCode: input.failureCode } : {}),
          ...(input.pullRequestId !== undefined ? { pullRequestId: input.pullRequestId } : {}),
          ...(input.landedSha !== undefined ? { landedSha: input.landedSha } : {}),
          ...(terminal ? { settledAt: new Date() } : {}),
        },
        select: { id: true },
      });
      await followCandidateInTx(tx, candidate.id);
      return {
        candidate,
        from: candidate.state as ProjectLandingCandidateState,
        to: input.to,
        terminal,
        receiptIds,
      };
    }, loggedRetry(this.logger, 'landingCandidate.transitionState'));

    if (committed.terminal) {
      await this.settleAndCleanHoldingRefPostCommit(committed.candidate, `transition:${committed.to}`);
    }
    if (!committed.alreadyApplied && committed.to === 'LANDED') {
      await this.deliverLandedPostCommit(committed.candidate.ownerId, committed.candidate.projectId, committed.candidate.id);
    }

    return {
      candidateId: committed.candidate.id,
      from: committed.from,
      to: committed.to,
      receiptIds: committed.receiptIds,
    };
  }

  /**
   * Cancellation / supersession (`J-T8`, `M-T6`, `M-T10`, §7.2):
   * Allowed from ANY pre-`PUSH` non-terminal state (`PREPARING`, `PLANNING`, `VERIFYING`,
   * `JUDGING`, `AWAITING_OWNER`, `QUEUED_TO_LAND`, `PULL_REQUEST`, and `LANDING` before its synchronous
   * `PUSH` boundary). Refuses with `409 CANDIDATE_PAST_PUSH_BOUNDARY` once `LAND_CANDIDATE` crosses `PUSH`.
   * A candidate that was fast-carried since the caller read it is asked of the carried one, which its job lands now
   * (docs/design/parallel-landing-queue.md §3.9).
   *
   * Rank-60 transaction records `CANCELLED`/`SUPERSEDED`, cancels plan steps, ends `QUEUED` jobs
   * directly (`0433`), sets `cancelRequestedAt` on `RUNNING` jobs, and ends a job waiting on its pull
   * request (J-T18), so the pull request door has nothing left to merge.
   * Post-commit edge tears down active `POLICY_GATE`/`LANDING_VERIFIER` sessions, auto-stops
   * `SANDBOX_SMOKE` sandboxes, cleans `refs/heads/orbit/candidate/<candidateId>`, and settles
   * `ProjectLanding`.
   */
  async cancelOrSupersedeCandidate(input: {
    ownerId: string;
    /** The person who called it back, when one did. */
    decidedById?: string;
    projectId?: string;
    candidateId: string;
    targetState: 'CANCELLED' | 'SUPERSEDED';
    reason: string;
    refuseIfLanding?: boolean;
    /**
     * Set by `submitCandidate` while it supersedes an older candidate immediately before creating
     * its replacement so we do not falsely wake the coordinator mid-replacement.
     */
    replacedByPendingSubmission?: boolean;
  }): Promise<CancelCandidateOutcome> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        serialKey: string;
        candidateRef: string | null;
        state: string;
        policySessionId: string | null;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "serial_key" AS "serialKey", "candidate_ref" AS "candidateRef",
               "state", "policy_session_id" AS "policySessionId"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           ${input.projectId ? Prisma.sql`AND "project_id" = ${input.projectId}::uuid` : Prisma.empty}
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');

      if (isTerminalCandidateState(candidate.state)) {
        return {
          alreadyTerminal: true as const,
          candidate,
          state: (candidate.state === 'SUPERSEDED' ? 'SUPERSEDED' : 'CANCELLED') as 'CANCELLED' | 'SUPERSEDED',
          sessionIds: [] as string[],
          stepsForSandboxStop: [] as Array<{ stepId: string; verifierSessionIds: string[] }>,
          cancelledQueuedJobIds: [] as string[],
          cancelRequestedRunningJobIds: [] as string[],
        };
      }

      if (input.refuseIfLanding && LANDING_IN_PROGRESS_STATES.has(candidate.state)) {
        throw new ConflictException({
          code: 'CANDIDATE_LANDING_IN_PROGRESS',
          message: `Cannot supersede candidate ${candidate.id} while it is in ${candidate.state}.`,
          candidateId: candidate.id,
          state: candidate.state,
        });
      }

      assertValidCandidateTransition(candidate.state, input.targetState);

      // Check synchronous PUSH boundary when state === 'LANDING' (§7.2).
      if (candidate.state === 'LANDING') {
        const landJob = await tx.projectIntegrationJob.findFirst({
          where: {
            landingId: candidate.landingId,
            kind: 'LAND_CANDIDATE',
            state: 'RUNNING',
          },
          orderBy: { createdAt: 'desc' },
          select: { id: true, claimGeneration: true, pushReportedGeneration: true },
        });
        if (landJob && landJob.pushReportedGeneration !== null && landJob.pushReportedGeneration === landJob.claimGeneration) {
          throw new ConflictException({
            code: 'CANDIDATE_PAST_PUSH_BOUNDARY',
            message: 'Cannot cancel or supersede a candidate whose LAND_CANDIDATE job has already crossed the synchronous PUSH boundary.',
          });
        }
      }

      const now = new Date();
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: input.targetState, settledAt: now, ...(input.decidedById ? { decidedById: input.decidedById } : {}) },
        select: { id: true },
      });

      const steps = await tx.projectLandingPlanStep.findMany({
        where: { candidateId: candidate.id },
        select: { id: true, status: true, verifierSessionId: true },
      });

      await tx.projectLandingPlanStep.updateMany({
        where: {
          candidateId: candidate.id,
          status: { in: ['PENDING', 'RUNNING', 'INCONCLUSIVE'] },
        },
        data: {
          status: 'CANCELLED',
          summary: `${input.targetState}: ${input.reason}`,
          finishedAt: now,
        },
      });

      // Cancel QUEUED integration jobs immediately (0433 forbids cancelRequestedAt on QUEUED rows).
      const queuedJobs = await tx.projectIntegrationJob.findMany({
        where: { landingId: candidate.landingId, state: 'QUEUED' },
        select: { id: true },
      });
      if (queuedJobs.length > 0) {
        await tx.projectIntegrationJob.updateMany({
          where: { id: { in: queuedJobs.map((j) => j.id) }, state: 'QUEUED' },
          data: { state: 'CANCELLED', finishedAt: now, updatedAt: now },
        });
      }

      // Request cancellation on RUNNING integration jobs (J-T8).
      const runningJobs = await tx.projectIntegrationJob.findMany({
        where: { landingId: candidate.landingId, state: 'RUNNING', cancelRequestedAt: null },
        select: { id: true },
      });
      if (runningJobs.length > 0) {
        await tx.projectIntegrationJob.updateMany({
          where: { id: { in: runningJobs.map((j) => j.id) }, state: 'RUNNING' },
          data: { cancelRequestedAt: now, updatedAt: now },
        });
      }

      // J-T18: a job waiting on its pull request holds no runner to ask, so it ends here. Read after the ask above:
      // a claim that answered PULL_REQUEST before the ask reached it is among these.
      const pullRequestJobs = await tx.projectIntegrationJob.findMany({
        where: { landingId: candidate.landingId, state: 'PULL_REQUEST' },
        select: { id: true },
      });
      for (const job of pullRequestJobs) {
        await stopInFlightJob(tx, {
          projectId: candidate.projectId,
          jobId: job.id,
          now,
          cause: input.targetState === 'SUPERSEDED' ? 'SUPERSEDE' : 'STOP',
          reason: input.reason,
        });
      }

      await followCandidateInTx(tx, candidate.id, now);

      const sessionIds = new Set<string>();
      if (candidate.policySessionId) sessionIds.add(candidate.policySessionId);
      const stepsForSandboxStop: Array<{ stepId: string; verifierSessionIds: string[] }> = [];
      for (const step of steps) {
        const vIds: string[] = [];
        if (step.verifierSessionId) {
          sessionIds.add(step.verifierSessionId);
          vIds.push(step.verifierSessionId);
        }
        stepsForSandboxStop.push({ stepId: step.id, verifierSessionIds: vIds });
      }

      return {
        alreadyTerminal: false as const,
        candidate,
        state: input.targetState,
        sessionIds: [...sessionIds],
        stepsForSandboxStop,
        cancelledQueuedJobIds: queuedJobs.map((j) => j.id),
        cancelRequestedRunningJobIds: runningJobs.map((j) => j.id),
      };
    }, loggedRetry(this.logger, 'landingCandidate.cancelOrSupersede'));

    if (committed.alreadyTerminal) {
      const carried = await this.prisma.projectLandingCandidate.findFirst({
        where: { id: fastCarriedCandidateId(committed.candidate.id), state: { in: [...LIVE_CANDIDATE_STATES] } },
        select: { id: true },
      });
      if (carried) return this.cancelOrSupersedeCandidate({ ...input, candidateId: carried.id });
      return {
        candidateId: committed.candidate.id,
        state: committed.state,
        alreadyTerminal: true,
        cancelledSessionIds: [],
        cancelledQueuedJobIds: [],
        cancelRequestedRunningJobIds: [],
        stoppedSandboxIds: [],
        cleanedHoldingRef: null,
        landingSettled: false,
      };
    }

    // It left the serial line or its queue, so the next in line may go.
    if (committed.candidate.state === 'LANDING' || committed.candidate.state === 'QUEUED_TO_LAND') {
      await this.promoteQueue(committed.candidate.serialKey);
    }

    // Post-commit teardown 1: interrupt/end all active POLICY_GATE & LANDING_VERIFIER sessions.
    const cancelledSessionIds: string[] = [];
    for (const sid of committed.sessionIds) {
      const tornDown = await this.teardownLandingSessionPostCommit(input.ownerId, sid);
      if (tornDown) cancelledSessionIds.push(sid);
    }

    // Post-commit teardown 2: auto-stop all SANDBOX_SMOKE sandboxes tagged with any plan step.
    const stoppedSandboxIds: string[] = [];
    for (const entry of committed.stepsForSandboxStop) {
      const stopped = await this.verifiers.stopStepSandboxes(
        input.ownerId,
        entry.stepId,
        entry.verifierSessionIds,
      );
      stoppedSandboxIds.push(...stopped);
      // A sandboxed SHELL step's sandbox is deleted, not kept (§6.4.1); the stop above already ended its command.
      await this.verifiers.deleteShellStepSandboxes(input.ownerId, entry.stepId);
    }

    // Post-commit teardown 3 & 4: clean holding ref and settle ProjectLanding (`subject = 'CANDIDATE'`).
    const { cleanedHoldingRef, landingSettled } = await this.settleAndCleanHoldingRefPostCommit(
      committed.candidate,
      `${committed.state}:${input.reason}`,
    );

    // Post-commit edge (never inside the rank-60 transaction): when a candidate ends CANCELLED or
    // SUPERSEDED with no live replacement covering its staged tasks, wake the coordinator again
    // under the new episode so uncovered staged work does not stall.
    if (!input.replacedByPendingSubmission) {
      await this.completionInputs?.routeLandingWorkReady([committed.candidate.projectId]).catch((error: unknown) => {
        this.logger.warn(
          `LANDING_WORK_READY delivery after ${committed.state} candidate ${committed.candidate.id} failed: ${
            (error as Error)?.message ?? error
          }`,
        );
      });
    }

    return {
      candidateId: committed.candidate.id,
      state: committed.state,
      alreadyTerminal: false,
      cancelledSessionIds,
      cancelledQueuedJobIds: committed.cancelledQueuedJobIds,
      cancelRequestedRunningJobIds: committed.cancelRequestedRunningJobIds,
      stoppedSandboxIds,
      cleanedHoldingRef,
      landingSettled,
    };
  }

  /**
   * §7.2: a task that was reopened, cancelled, failed, deleted or moved out of its project takes every
   * live candidate carrying it along. Called after the task write committed, holding no lock: each
   * cancel is its own rank-60 transaction with its own teardown after it.
   *
   * A candidate past its `PUSH` boundary refuses and is left to its runner's result: a push that
   * landed is a fact, and any other answer meets `cancelIfTaskLeft`.
   */
  async cancelCandidatesOfTasks(input: { ownerId: string; taskIds: readonly string[]; reason: string }): Promise<void> {
    const refused: string[] = [];
    // Read again until none is left: a Smart Catch-Up may put a child in a candidate's place meanwhile.
    for (;;) {
      const live = await this.prisma.projectLandingCandidate.findMany({
        where: {
          ownerId: input.ownerId,
          sourceTaskIds: { hasSome: [...input.taskIds] },
          state: { in: [...LIVE_CANDIDATE_STATES] },
          id: { notIn: refused },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      if (live.length === 0) return;
      for (const { id } of live) {
        try {
          await this.cancelOrSupersedeCandidate({
            ownerId: input.ownerId, candidateId: id, targetState: 'CANCELLED', reason: input.reason,
          });
        } catch (error) {
          refused.push(id);
          this.logger.warn(`candidate ${id} not cancelled (${input.reason}): ${(error as Error)?.message ?? error}`);
        }
      }
      this.push?.scheduleBadgeSync(input.ownerId);
    }
  }

  /**
   * Cancel this candidate when a task it carries has left it: gone, in another project, cancelled,
   * failed, or reopened (`task_reopen_intent`) and not DONE again. Answers whether it did. `cancelCandidatesOfTasks` normally got there
   * first; this is for the candidate it could not reach (past its `PUSH` boundary, created while the
   * task was being reopened, or a process that stopped between the two commits).
   */
  async cancelIfTaskLeft(input: { ownerId: string; candidateId: string }): Promise<boolean> {
    const [left] = await this.prisma.$queryRaw<Array<{ taskId: string }>>`
      SELECT carried."id" AS "taskId"
        FROM "project_landing_candidate" c
       CROSS JOIN LATERAL unnest(c."source_task_ids") AS carried("id")
        LEFT JOIN "task" t ON t."id" = carried."id" AND t."project_id" = c."project_id"
        LEFT JOIN "task_reopen_intent" reopened ON reopened."task_id" = t."id"
       WHERE c."id" = ${input.candidateId}::uuid
         AND c."owner_id" = ${input.ownerId}::uuid
         AND (t."id" IS NULL
           OR t."status" IN ('CANCELLED', 'FAILED')
           OR (t."status" <> 'DONE' AND reopened."task_id" IS NOT NULL))
       LIMIT 1`;
    if (!left) return false;
    await this.cancelOrSupersedeCandidate({
      ownerId: input.ownerId,
      candidateId: input.candidateId,
      targetState: 'CANCELLED',
      reason: `task ${uuidToBase62(left.taskId)} was reopened, cancelled, failed, deleted or moved`,
    });
    this.push?.scheduleBadgeSync(input.ownerId);
    return true;
  }

  /**
   * Smart Catch-Up on `upstreamRef` move (docs/design/agent-first-landing.md §7.4, D3):
   *
   *   - When `LANDING` or `PULL_REQUEST` (J-T17) observes `upstreamRef` moved
   *     (`oldBaseSha -> newBaseSha`): atomically transitions the parent
   *     candidate terminally to `SUPERSEDED` (releasing J1 immediately while keeping parent
   *     receipts 100% immutable) and in the same transaction creates a child
   *     `ProjectLandingCandidate` (`catchUpFromId = parent.id`, `catchUpAttempt = parent.catchUpAttempt + 1`)
   *     + `PREPARE_CANDIDATE` job, and hands the parent's open pull request to the child. The child
   *     carries the parent's `queuedToLandAt`, so once it passes it goes ahead of every candidate
   *     queued while it caught up (docs/design/parallel-landing-queue.md §1.1).
   *   - After `MAX_NON_CLEAN_CATCH_UPS` cycles in a row that did not come out clean, or
   *     `MAX_TOTAL_CATCH_UP_LINEAGE` cycles in all: transitions terminally to
   *     `FAILED (TARGET_MOVED_EXHAUSTED)` and opens a Coordinator exception item with full step
   *     receipts.
   */
  async handleUpstreamMoved(input: {
    ownerId: string;
    candidateId: string;
    oldBaseSha?: string | null;
    newBaseSha?: string | null;
    pullRequestId?: string | null;
    reason?: string;
  }): Promise<{
    action: 'SPAWNED_CHILD' | 'EXHAUSTED' | 'ALREADY_TERMINAL';
    parentCandidateId: string;
    parentState: ProjectLandingCandidateState;
    failureCode: CandidateFailureCode | null;
    childCandidateId: string | null;
    childLandingId: string | null;
    childPrepareJobId: string | null;
    catchUpAttempt: number;
    openItemId: string | null;
  }> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [parent] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        serialKey: string;
        policyRevision: number;
        upstreamRef: string;
        sourceTaskIds: string[];
        sourceCommits: Prisma.JsonValue;
        baseSha: string | null;
        candidateRef: string | null;
        state: string;
        failureCode: string | null;
        gateVerdict: string | null;
        needsOwnerReason: string | null;
        catchUpFromId: string | null;
        catchUpAttempt: number;
        fastCarried: boolean;
        nonCleanCatchUpCount: number;
        queuedToLandAt: Date | null;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "serial_key" AS "serialKey", "policy_revision" AS "policyRevision",
               "upstream_ref" AS "upstreamRef", "source_task_ids" AS "sourceTaskIds",
               "source_commits" AS "sourceCommits", "base_sha" AS "baseSha",
               "candidate_ref" AS "candidateRef", "state", "failure_code" AS "failureCode",
               "gate_verdict" AS "gateVerdict", "needs_owner_reason" AS "needsOwnerReason",
               "catch_up_from_id" AS "catchUpFromId", "catch_up_attempt" AS "catchUpAttempt",
               "fast_carried" AS "fastCarried", "non_clean_catch_up_count" AS "nonCleanCatchUpCount",
               "queued_to_land_at" AS "queuedToLandAt"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!parent) throw new NotFoundException('landing candidate not found');

      if (isTerminalCandidateState(parent.state)) {
        const existingChild = parent.state === 'SUPERSEDED'
          ? await tx.projectLandingCandidate.findFirst({
              where: { catchUpFromId: parent.id, ownerId: input.ownerId },
              orderBy: { createdAt: 'desc' },
              select: { id: true, landingId: true, catchUpAttempt: true },
            })
          : null;
        return {
          action: 'ALREADY_TERMINAL' as const,
          parent,
          parentState: parent.state as ProjectLandingCandidateState,
          failureCode: (parent.failureCode as CandidateFailureCode | null) ?? null,
          childCandidateId: existingChild?.id ?? null,
          childLandingId: existingChild?.landingId ?? null,
          childPrepareJobId: null as string | null,
          catchUpAttempt: existingChild?.catchUpAttempt ?? parent.catchUpAttempt,
          openItemId: null as string | null,
          wakeRunnerIds: [] as string[],
        };
      }

      if (parent.state !== 'LANDING' && parent.state !== 'PULL_REQUEST') {
        throw new ConflictException({
          code: 'CANDIDATE_INVALID_TRANSITION',
          message: `Smart Catch-Up applies only in LANDING or PULL_REQUEST state (got ${parent.state}).`,
        });
      }

      const now = new Date();
      const oldSha = input.oldBaseSha ?? parent.baseSha ?? null;
      const newSha = input.newBaseSha && SHA40_RE.test(input.newBaseSha.trim())
        ? input.newBaseSha.trim().toLowerCase()
        : null;

      // Out of cycles: terminal FAILED (TARGET_MOVED_EXHAUSTED) + Coordinator item.
      const nonCleanCatchUpCount = nextNonCleanCatchUpCount(parent);
      const spent = nonCleanCatchUpCount >= MAX_NON_CLEAN_CATCH_UPS
        ? `${nonCleanCatchUpCount} Smart Catch-Up cycles in a row without a clean one`
        : parent.catchUpAttempt >= MAX_TOTAL_CATCH_UP_LINEAGE
          ? `${parent.catchUpAttempt} Smart Catch-Up cycles`
          : null;
      if (spent) {
        assertValidCandidateTransition(parent.state, 'FAILED');
        await tx.projectLandingCandidate.update({
          where: { id: parent.id },
          data: {
            state: 'FAILED',
            failureCode: 'TARGET_MOVED_EXHAUSTED',
            settledAt: now,
          },
          select: { id: true },
        });
        await followCandidateInTx(tx, parent.id, now);
        const opened = await openCandidateFailureItemInTx(tx, {
          ownerId: parent.ownerId,
          projectId: parent.projectId,
          candidateId: parent.id,
          kind: 'INTEGRATION_ERROR',
          failureCode: 'TARGET_MOVED_EXHAUSTED',
          title: `Landing candidate exhausted ${spent} (TARGET_MOVED_EXHAUSTED)`,
          detail:
            input.reason
            ?? `Upstream ${parent.upstreamRef} moved again (${oldSha ? oldSha.slice(0, 12) : 'unknown'} -> ${newSha ? newSha.slice(0, 12) : 'new tip'}) after ${spent}.`,
          now,
        });
        return {
          action: 'EXHAUSTED' as const,
          parent,
          parentState: 'FAILED' as const,
          failureCode: 'TARGET_MOVED_EXHAUSTED' as const,
          childCandidateId: null,
          childLandingId: null,
          childPrepareJobId: null,
          catchUpAttempt: parent.catchUpAttempt,
          openItemId: opened.itemId,
          wakeRunnerIds: [] as string[],
        };
      }

      // Atomically supersede parent (releasing J1 immediately, keeping parent receipts untouched) and
      // create child candidate + PREPARE_CANDIDATE in one tx.
      assertValidCandidateTransition(parent.state, 'SUPERSEDED');
      await tx.projectLandingCandidate.update({
        where: { id: parent.id },
        data: { state: 'SUPERSEDED', settledAt: now },
        select: { id: true },
      });

      // Cancel any queued jobs on the parent landing so nothing else claims on the superseded parent.
      await tx.projectIntegrationJob.updateMany({
        where: { landingId: parent.landingId, state: 'QUEUED' },
        data: { state: 'CANCELLED', finishedAt: now, updatedAt: now },
      });

      const [policy, project] = await Promise.all([
        tx.projectLandingPolicy.findUnique({
          where: { projectId: parent.projectId },
          select: { policyRevision: true },
        }),
        tx.project.findFirst({
          where: { id: parent.projectId, ownerId: parent.ownerId },
          select: {
            coordinatorSessionId: true,
          },
        }),
      ]);

      const host = await candidateHostSession(tx, {
        coordinatorSessionId: project?.coordinatorSessionId, landingId: parent.landingId,
      });

      const openedChildLanding = await openCandidateLanding(tx, {
        ownerId: parent.ownerId,
        projectId: parent.projectId,
        codebaseId: parent.codebaseId,
      });

      // The parent's open pull request goes on with the child, which updates it on the branch it is on. Handed over
      // here, before the parent's landing settles: a settled landing's open pull request is closed
      // (protected-branch-landing.md §4.8).
      const [openPr] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "github_pull_request"
         WHERE "landing_id" = ${parent.landingId}::uuid AND "state" IN ('OPENING', 'OPEN')
           FOR UPDATE`;
      if (openPr) {
        await tx.githubPullRequest.update({
          where: { id: openPr.id },
          data: { landingId: openedChildLanding.id },
          select: { id: true },
        });
      }

      const childCandidateId = randomUUID();
      const childCandidateRef = candidateHoldingRef(childCandidateId);
      const nextAttempt = parent.catchUpAttempt + 1;
      const childPolicyRevision = policy?.policyRevision ?? parent.policyRevision;

      await tx.projectLandingCandidate.create({
        data: {
          id: childCandidateId,
          projectId: parent.projectId,
          ownerId: parent.ownerId,
          codebaseId: parent.codebaseId,
          landingId: openedChildLanding.id,
          serialKey: parent.serialKey,
          policyRevision: childPolicyRevision,
          upstreamRef: parent.upstreamRef,
          sourceTaskIds: parent.sourceTaskIds,
          sourceCommits: parent.sourceCommits as Prisma.InputJsonValue,
          baseSha: newSha,
          candidateRef: childCandidateRef,
          state: 'PREPARING',
          catchUpFromId: parent.id,
          catchUpAttempt: nextAttempt,
          nonCleanCatchUpCount,
          queuedToLandAt: parent.queuedToLandAt,
          pullRequestId: openPr?.id ?? null,
        },
        select: { id: true },
      });

      const childPrepareJobId = randomUUID();
      await tx.projectIntegrationJob.create({
        data: {
          id: childPrepareJobId,
          projectId: parent.projectId,
          ownerId: parent.ownerId,
          codebaseId: parent.codebaseId,
          kind: 'PREPARE_CANDIDATE',
          generation: 1,
          sessionId: host.sessionId,
          landingId: openedChildLanding.id,
          serialKey: candidatePrepareSerialKey(childCandidateId),
          targetRef: childCandidateRef,
          upstreamRef: parent.upstreamRef,
          upstreamSha: newSha,
          sourceRef: childCandidateRef,
          state: 'QUEUED',
          idempotencyKey: `ij:v1:PREPARE_CANDIDATE:${childCandidateId}:1`,
        },
        select: { id: true },
      });
      // The child goes on under its parent's hold, to the same limit.
      await followCandidateInTx(tx, parent.id, now);

      return {
        action: 'SPAWNED_CHILD' as const,
        parent,
        parentState: 'SUPERSEDED' as const,
        failureCode: null,
        childCandidateId,
        childLandingId: openedChildLanding.id,
        childPrepareJobId,
        catchUpAttempt: nextAttempt,
        openItemId: null,
        wakeRunnerIds: await runnersToWakeForJob(tx, childPrepareJobId),
      };
    }, loggedRetry(this.logger, 'landingCandidate.handleUpstreamMoved'));

    if (committed.action !== 'ALREADY_TERMINAL') {
      await this.settleAndCleanHoldingRefPostCommit(
        committed.parent,
        committed.action === 'SPAWNED_CHILD'
          ? `smart-catchup:cycle-${committed.catchUpAttempt}`
          : 'smart-catchup:TARGET_MOVED_EXHAUSTED',
      );
      for (const runnerId of committed.wakeRunnerIds) this.realtime?.notifyRunnerWake(runnerId);
      if (committed.openItemId) {
        await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
      }
      if (committed.childCandidateId) {
        await this.landingCoordinator?.afterStartedOver(committed.childCandidateId).catch((error: unknown) => {
          this.logger.warn(
            `LANDING_HOLD_SUGGESTED delivery for candidate ${committed.childCandidateId} failed: ${(error as Error)?.message ?? error}`,
          );
        });
      }
    }

    return {
      action: committed.action,
      parentCandidateId: committed.parent.id,
      parentState: committed.parentState,
      failureCode: committed.failureCode,
      childCandidateId: committed.childCandidateId,
      childLandingId: committed.childLandingId,
      childPrepareJobId: committed.childPrepareJobId,
      catchUpAttempt: committed.catchUpAttempt,
      openItemId: committed.openItemId,
    };
  }

  /**
   * Record the candidate a runner carried onto its moved target, before anything is pushed (FAST_REBASE_AND_LAND,
   * docs/design/parallel-landing-queue.md §1.2, §3.9). Nothing else writes a FAST_CARRIED candidate, plan or step.
   *
   * In one transaction the checked candidate becomes SUPERSEDED, with its plan and receipts as they were; a child with
   * the carried commit and tree takes the serial line from it, with a plan and steps that cite those receipts; and the
   * running job becomes the child's. What the job lands is therefore again exactly the tree a plan names (J2).
   *
   * What the runner alone can know, that nothing the candidate depends on changed, is kept as the proof it sent. The
   * rest is checked here: the claim is still its own, it was handed this very candidate, and the candidate could be
   * promoted right now on the authority that queued it. Any refusal is a 409, and the runner then gives the line up
   * (TARGET_MOVED). The same request again answers the same, so a lost answer is safe to ask for twice.
   */
  async attestFastCarry(input: {
    jobId: string;
    runnerId: string;
    ownerId: string;
    body: LandingFastCarryAttestRequest;
  }): Promise<LandingFastCarryAttestResponse> {
    const carry = fastCarryAttestOf(input.body);
    const refused = (why: string) => new ConflictException({
      code: 'FAST_CARRY_REFUSED', message: `This candidate has to be checked again: ${why}.`,
    });
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      // The candidate first and then its job, as every writer that holds both takes them (rank 60).
      const named = await tx.projectIntegrationJob.findFirst({
        where: { id: input.jobId, ownerId: input.ownerId, kind: 'LAND_CANDIDATE' },
        select: { landingId: true },
      });
      const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
          FROM "project_landing_candidate"
         WHERE "landing_id" = ${named?.landingId ?? null}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      const [job] = await tx.$queryRaw<Array<{ landingId: string }>>`
        SELECT "landing_id" AS "landingId"
          FROM "project_integration_job"
         WHERE "id" = ${input.jobId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           AND "runner_id" = ${input.runnerId}::uuid
           AND "kind" = 'LAND_CANDIDATE'
           AND "state" = 'RUNNING'
           AND "claim_lease_owner" = ${carry.leaseOwner}
           AND "claim_generation" = ${BigInt(carry.claimGeneration)}
           FOR NO KEY UPDATE`;
      if (!locked || !job) throw await progressRefusal(tx, { jobId: input.jobId, ownerId: input.ownerId });

      // What the job lands now: the locked candidate, unless an earlier copy of this request moved the job on while
      // this one waited for that lock.
      const parent = await tx.projectLandingCandidate.findFirstOrThrow({ where: { landingId: job.landingId } });
      if (parent.fastCarried) {
        if (
          parent.state !== 'LANDING'
          || parent.fastCarryFromBaseSha !== carry.fromBaseSha
          || parent.baseSha !== carry.toBaseSha
          || parent.candidateCommitSha !== carry.candidateCommitSha
          || parent.candidateTreeSha !== carry.candidateTreeSha
        ) {
          throw refused('it was carried once already');
        }
        return { childId: parent.id, superseded: null };
      }
      if (parent.state !== 'LANDING') throw refused(`it is ${parent.state}, not LANDING`);
      if (
        parent.baseSha !== carry.fromBaseSha
        || parent.candidateCommitSha !== carry.fromCandidateCommitSha
        || parent.candidateTreeSha !== carry.fromCandidateTreeSha
      ) {
        throw refused('what was carried is not the candidate this job was given');
      }

      const [policy, plan, steps] = await Promise.all([
        tx.projectLandingPolicy.findUnique({
          where: { projectId: parent.projectId },
          select: { confirmedAt: true, policyRevision: true, authority: true },
        }),
        tx.projectLandingPlan.findUnique({ where: { candidateId: parent.id } }),
        tx.projectLandingPlanStep.findMany({
          where: { candidateId: parent.id },
          orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
        }),
      ]);
      if (!plan || !fastCarryOffer(parent, plan)) throw refused('its review does not allow carrying it');
      if (
        carry.candidatePatchDigest
        && parent.candidatePatchDigest
        && carry.candidatePatchDigest !== parent.candidatePatchDigest
      ) {
        throw refused('the carried patch digest differs from the checked candidate');
      }
      // Durable approval carry-over on strictly-disjoint fast-carry (§1.3): includes PASS and
      // NEEDS_OWNER (OWNER_JUDGMENT), excludes PROMPT_INJECTION, and requires matching patch digest
      // and policy revision.
      if (parent.queuedBy === 'OWNER' || parent.queuedBy === 'INHERITED_OWNER_APPROVAL') {
        if (
          parent.approvedAt === null
          || !parent.approvedPatchDigest
          || parent.needsOwnerReason === 'PROMPT_INJECTION'
          || parent.approvedNeedsOwnerReason === 'PROMPT_INJECTION'
          || !policy
          || policy.confirmedAt === null
          || parent.approvedPolicyRevision !== policy.policyRevision
          || !carry.candidatePatchDigest
          || carry.candidatePatchDigest !== parent.approvedPatchDigest
          || parent.candidatePatchDigest !== parent.approvedPatchDigest
        ) {
          throw refused('the durable owner approval no longer matches the carried patch or policy');
        }
      }
      const mode = await this.queuedLandingModeInTx(tx, parent, policy, plan);
      const failure = mode && landTreePreconditionFailure({ candidate: parent, policy, plan, steps, mode });
      if (!mode || failure) throw refused(failure?.body.message ?? 'what let it land no longer holds');

      const now = new Date();
      assertValidCandidateTransition(parent.state, 'SUPERSEDED');
      await tx.projectLandingCandidate.update({
        where: { id: parent.id },
        data: { state: 'SUPERSEDED', settledAt: now },
        select: { id: true },
      });

      const childId = fastCarriedCandidateId(parent.id);
      const landing = await openCandidateLanding(tx, {
        ownerId: parent.ownerId,
        projectId: parent.projectId,
        codebaseId: parent.codebaseId,
      });
      const proof: FastCarryProof = {
        verifiedCommitSha: carry.fromCandidateCommitSha,
        verifiedTreeSha: carry.fromCandidateTreeSha,
        ...carry.proof,
      };
      await tx.projectLandingCandidate.create({
        data: {
          id: childId,
          projectId: parent.projectId,
          ownerId: parent.ownerId,
          codebaseId: parent.codebaseId,
          landingId: landing.id,
          serialKey: parent.serialKey,
          policyRevision: parent.policyRevision,
          upstreamRef: parent.upstreamRef,
          sourceTaskIds: parent.sourceTaskIds,
          sourceCommits: parent.sourceCommits as Prisma.InputJsonValue,
          baseSha: carry.toBaseSha,
          candidateCommitSha: carry.candidateCommitSha,
          candidateTreeSha: carry.candidateTreeSha,
          candidatePatchDigest: carry.candidatePatchDigest ?? parent.candidatePatchDigest,
          candidateRef: candidateHoldingRef(childId),
          state: 'LANDING',
          catchUpFromId: parent.id,
          catchUpAttempt: parent.catchUpAttempt + 1,
          nonCleanCatchUpCount: nextNonCleanCatchUpCount(parent),
          gateVerdict: parent.gateVerdict,
          gateSummary: parent.gateSummary,
          needsOwnerReason: parent.needsOwnerReason,
          ownerBrief: parent.ownerBrief,
          ...(parent.approvedAt !== null && parent.needsOwnerReason !== 'PROMPT_INJECTION'
            ? {
                approvedPatchDigest: parent.approvedPatchDigest,
                approvedPolicyRevision: parent.approvedPolicyRevision,
                approvedRiskLevel: parent.approvedRiskLevel,
                approvedAt: parent.approvedAt,
                approvedByUserId: parent.approvedByUserId,
                approvedGateVerdict: parent.approvedGateVerdict,
                approvedNeedsOwnerReason: parent.approvedNeedsOwnerReason,
              }
            : {}),
          queuedToLandAt: parent.queuedToLandAt,
          queuedBy: parent.queuedBy,
          decidedById: parent.decidedById,
          fastCarried: true,
          fastCarryFromBaseSha: carry.fromBaseSha,
          fastCarryProof: proof as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      const planId = randomUUID();
      await tx.projectLandingPlan.create({
        data: {
          id: planId,
          candidateId: childId,
          ownerId: parent.ownerId,
          candidateCommitSha: carry.candidateCommitSha,
          candidateTreeSha: carry.candidateTreeSha,
          riskLevel: plan.riskLevel,
          rationale: plan.rationale,
          staticDiffFindings: plan.staticDiffFindings as Prisma.InputJsonValue,
          wikiSourcesUsed: plan.wikiSourcesUsed as Prisma.InputJsonValue,
          explicitlySkipped: plan.explicitlySkipped as Prisma.InputJsonValue,
          requiresOwnerNote: plan.requiresOwnerNote,
          origin: 'FAST_CARRY_ATTESTED',
        },
        select: { id: true },
      });
      await tx.projectLandingPlanStep.createMany({
        data: carriedPlanSteps(
          { baseSha: parent.baseSha, steps },
          { planId, candidateId: childId, ownerId: parent.ownerId, finishedAt: now },
        ),
      });

      await tx.projectIntegrationJob.update({
        where: { id: input.jobId },
        data: {
          landingId: landing.id,
          sourceRef: candidateHoldingRef(childId),
          sourceSha: carry.candidateCommitSha,
          upstreamSha: carry.toBaseSha,
          testedSha: carry.candidateCommitSha,
          testedTreeSha: carry.candidateTreeSha,
        },
        select: { id: true },
      });
      await followCandidateInTx(tx, parent.id, now);
      await appendIntegrationJobEvent(tx, {
        jobId: input.jobId,
        key: `fast-carry:${carry.claimGeneration}`,
        kind: 'STEP',
        claim: BigInt(carry.claimGeneration),
        phase: 'REBASE',
        actor: { type: 'PLATFORM' },
        data: { fromCandidateId: parent.id, candidateId: childId, fromBaseSha: carry.fromBaseSha, toBaseSha: carry.toBaseSha },
        text: fastCarriedText({ upstreamRef: parent.upstreamRef, fromBaseSha: carry.fromBaseSha, toBaseSha: carry.toBaseSha }),
        at: now,
      });
      return { childId, superseded: parent };
    }, loggedRetry(this.logger, 'landingCandidate.attestFastCarry'));

    if (committed.superseded) await this.settleAndCleanHoldingRefPostCommit(committed.superseded, 'fast-carry');
    return { candidateId: committed.childId, candidateRef: candidateHoldingRef(committed.childId) };
  }

  /** Select the stage's job, including each parallel shell step. Agent checks run in sessions. */
  private strandedJobs(db: Pick<PrismaService, '$queryRaw'>, cutoff: Date, candidateId?: string) {
    return db.$queryRaw<StrandedCandidateJob[]>`
      SELECT c.id AS "candidateId", c.state AS "candidateState", c.owner_id AS "ownerId",
             c.project_id AS "projectId", c.landing_id AS "landingId", s.id AS "stepId",
             s.status AS "stepStatus", s.summary AS "stepSummary", s.stage_index AS "stageIndex",
             j.id AS "jobId", j.kind, j.state, j.upstream_sha AS "upstreamSha", j.tested_sha AS "testedSha",
             j.tested_tree_sha AS "testedTreeSha", j.landed_sha AS "landedSha", j.pull_request_id AS "pullRequestId",
             j.error_code AS "errorCode", j.error_detail AS "errorDetail", j.checks, j.conflicts
        FROM project_landing_candidate c
        LEFT JOIN project_landing_plan_step s ON c.state = 'VERIFYING' AND s.candidate_id = c.id
          AND (s.status = 'RUNNING' OR (s.status = 'INCONCLUSIVE' AND s.finished_at IS NULL)
               OR (s.id = (SELECT last.id FROM project_landing_plan_step last WHERE last.candidate_id = c.id
                            AND last.finished_at IS NOT NULL ORDER BY last.stage_index DESC, last.finished_at DESC LIMIT 1)
                   AND NOT EXISTS (SELECT 1 FROM project_landing_plan_step live WHERE live.candidate_id = c.id
                                    AND (live.status = 'RUNNING' OR (live.status = 'INCONCLUSIVE' AND live.finished_at IS NULL)))))
        LEFT JOIN LATERAL (
          SELECT j.* FROM project_integration_job j
           WHERE j.landing_id = c.landing_id AND j.owner_id = c.owner_id
             AND j.kind = CASE c.state WHEN 'PREPARING' THEN 'PREPARE_CANDIDATE'
                                       WHEN 'VERIFYING' THEN 'LANDING_STEP_SHELL' ELSE 'LAND_CANDIDATE' END
             AND (c.state <> 'VERIFYING' OR j.id = s.integration_job_id)
           ORDER BY j.created_at DESC, j.id DESC LIMIT 1
        ) j ON true
       WHERE c.state IN ('PREPARING', 'VERIFYING', 'LANDING')
         AND (s.kind IS NULL OR s.kind = 'SHELL')
         AND GREATEST(s.finished_at, COALESCE(j.finished_at, j.updated_at, s.started_at, c.created_at)) <= ${cutoff}
         AND (j.id IS NULL OR j.state NOT IN ${RUNNER_JOB_STATES_SQL})
         ${candidateId ? Prisma.sql`AND c.id = ${candidateId}::uuid` : Prisma.empty}`;
  }

  async reconcileCandidateJobs(now = new Date(), tick?: LoopTick): Promise<void> {
    const cutoff = new Date(now.getTime() - 60_000);
    const stranded = await this.strandedJobs(this.prisma, cutoff);
    tick?.handled(stranded.length);
    for (const job of stranded) {
      try {
        let detail = `No job exists for the candidate in ${job.candidateState}.`;
        if (job.jobId !== null) {
          try {
            await this.replayCandidateJob(job);
            continue;
          } catch (error) {
            if (!(error instanceof ConflictException || error instanceof BadRequestException)) throw error;
            detail = `Cannot apply ${job.kind} result from job ${job.jobId}. ${error.message}`;
          }
        }
        await this.failCandidateWithRouting({
          candidateId: job.candidateId, ownerId: job.ownerId,
          onlyIf: { state: job.candidateState }, kind: 'INTEGRATION_ERROR',
          failureCode: job.jobId ? 'CANDIDATE_JOB_RESULT_INVALID' : 'CANDIDATE_JOB_MISSING',
          title: 'Landing candidate cannot progress',
          detail,
          confirmInTx: async tx => (await this.strandedJobs(tx, cutoff, job.candidateId))
            .some(row => row.stepId === job.stepId && row.jobId === job.jobId && row.state === job.state && row.stepStatus === job.stepStatus),
        });
      } catch (error) {
        this.logger.warn(`Candidate ${job.candidateId} reconciliation failed: ${error}`);
      }
    }
    await this.endStrandedPullRequestJobs(cutoff, tick);
  }

  /**
   * A job still waiting on its pull request although its candidate ended: J-T18's stop, which that ending missed. The
   * landing settles first, so a failure between the two leaves the job to be found again, and the pull request door
   * hears of the settlement and closes the pull request (docs/design/protected-branch-landing.md §4.8).
   */
  private async endStrandedPullRequestJobs(cutoff: Date, tick?: LoopTick): Promise<void> {
    const stranded = await this.prisma.$queryRaw<Array<{ jobId: string; projectId: string; landingId: string; state: string }>>`
      SELECT j."id" AS "jobId", j."project_id" AS "projectId", j."landing_id" AS "landingId", c."state"
        FROM "project_integration_job" j
        JOIN LATERAL (
          SELECT "state", COALESCE("settled_at", "created_at") AS "ended_at" FROM "project_landing_candidate"
           WHERE "landing_id" = j."landing_id" ORDER BY "created_at" DESC, "id" DESC LIMIT 1
        ) c ON c."state" NOT IN ${LIVE_CANDIDATE_STATES_SQL} AND c."ended_at" <= ${cutoff}
       WHERE j."state" = 'PULL_REQUEST'`;
    tick?.handled(stranded.length);
    for (const job of stranded) {
      try {
        await settleCandidateLanding(this.prisma, job.landingId);
        await withTransactionRetry(this.prisma, (tx) => stopInFlightJob(tx, {
          projectId: job.projectId, jobId: job.jobId, now: new Date(),
          cause: job.state === 'SUPERSEDED' ? 'SUPERSEDE' : 'STOP',
          reason: `The landing candidate is ${job.state}.`,
        }), loggedRetry(this.logger, 'landingCandidate.endStrandedPullRequestJobs'));
      } catch (error) {
        this.logger.warn(`Job ${job.jobId} of an ended candidate not stopped: ${error}`);
      }
    }
  }

  private async replayCandidateJob(job: StrandedCandidateJob & CandidateJobSettledEvent): Promise<void> {
    if (job.kind === 'LAND_CANDIDATE' && !['PULL_REQUEST', 'LANDED', 'ALREADY_LANDED',
      'CANCELLED', 'ERROR', 'CHECK_FAILED', 'CONFLICT'].includes(job.state)) {
      throw new ConflictException(`Unsupported land result ${job.state}.`);
    }
    if (job.state === 'PULL_REQUEST' && !job.pullRequestId) {
      throw new ConflictException('Pull request result is missing the pull request ID.');
    }
    if (job.kind === 'LANDING_STEP_SHELL' && job.state === 'CANCELLED') {
      // A cancelled candidate is excluded by the scan. A still-verifying candidate
      // cannot accept a cancelled check as a pass.
      throw new ConflictException('The verification job was cancelled.');
    }
    if (job.kind === 'LANDING_STEP_SHELL' && job.stepStatus !== 'RUNNING') {
      // A crash can also fall between the step commit and advancing its stage.
      await this.policyGate.advanceAfterStepFinished(job.ownerId, job.candidateId, job.stageIndex, {
        stalled: job.errorCode === 'STEP_OUTPUT_STALLED',
        wallTimeout: job.errorCode === 'STEP_WALL_TIMEOUT',
        sandboxFailed: job.errorCode === 'SANDBOX_PROVISION_FAILED' || job.errorCode === 'SANDBOX_SEED_FAILED',
        stallSummary: job.stepSummary ?? undefined,
      });
    } else {
      let candidatePatchDigest = job.candidatePatchDigest ?? null;
      if (job.kind === 'PREPARE_CANDIDATE' && job.state === 'READY' && !candidatePatchDigest) {
        const diffEvent = await this.prisma.projectIntegrationJobEvent.findFirst({
          where: { jobId: job.jobId, key: 'prepare-diff' },
          select: { data: true },
        });
        const rawDigest = diffEvent?.data && typeof diffEvent.data === 'object' && !Array.isArray(diffEvent.data)
          ? (diffEvent.data as { candidatePatchDigest?: unknown }).candidatePatchDigest
          : undefined;
        if (typeof rawDigest === 'string' && SHA256_RE.test(rawDigest.trim())) {
          candidatePatchDigest = rawDigest.trim().toLowerCase();
        }
      }
      await this.onIntegrationJobSettled(
        candidatePatchDigest ? { ...job, candidatePatchDigest } : job,
        job.candidateId,
      );
    }
  }

  /**
   * Post-commit hook invoked by `IntegrationJobRelay` / `deliverIntegrationAftermath` whenever
   * a `PREPARE_CANDIDATE`, `LANDING_STEP_SHELL`, or `LAND_CANDIDATE` job commits a result.
   */
  async onIntegrationJobSettled(event: CandidateJobSettledEvent, replayCandidateId?: string): Promise<void> {
    if (!event.landingId) return;
    const candidate = await this.prisma.projectLandingCandidate.findFirst({
      where: { id: replayCandidateId, landingId: event.landingId, ownerId: event.ownerId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, state: true, serialKey: true },
    });
    if (!candidate) return;

    if (event.kind === 'PREPARE_CANDIDATE') {
      if (event.state === 'CANCELLED') {
        if (!isTerminalCandidateState(candidate.state)) {
          await this.cancelOrSupersedeCandidate({
            ownerId: event.ownerId,
            candidateId: candidate.id,
            targetState: 'CANCELLED',
            reason: 'PREPARE_CANDIDATE job cancelled',
          });
        }
        return;
      }
      const outcome = event.state === 'READY'
        ? 'READY'
        : event.state === 'CONFLICT'
          ? 'CONFLICT'
          : 'FAILED';
      const hasPreparedDiff = (event.changedPaths?.length ?? 0) > 0
        || Boolean(event.diffStat)
        || Boolean(event.diffExcerpt);
      const diffOverride: Partial<PolicyGateDiffMetadata> | undefined = outcome === 'READY' && hasPreparedDiff
        ? {
            ...(event.changedPaths?.length ? { changedPaths: event.changedPaths } : {}),
            ...(event.diffStat ? { diffStat: event.diffStat } : {}),
            ...(event.diffExcerpt ? { diffText: event.diffExcerpt } : {}),
          }
        : undefined;
      await this.onPrepareCompleted({
        ownerId: event.ownerId,
        candidateId: candidate.id,
        outcome,
        baseSha: event.upstreamSha ?? null,
        candidateCommitSha: event.testedSha ?? null,
        candidateTreeSha: event.testedTreeSha ?? null,
        ...(event.candidatePatchDigest ? { candidatePatchDigest: event.candidatePatchDigest } : {}),
        conflicts: event.conflicts ?? [],
        errorDetail: event.errorCode ?? undefined,
        ...(diffOverride ? { diffOverride } : {}),
      });
      return;
    }

    if (event.kind === 'LANDING_STEP_SHELL') {
      const checks = Array.isArray(event.checks)
        ? (event.checks as Array<{ exitCode?: unknown; outputTail?: unknown; expectedExitCode?: unknown; baseline?: unknown; durationMs?: unknown }>)
        : [];
      const firstCheck = checks[0];
      const exitCode = typeof firstCheck?.exitCode === 'number' ? firstCheck.exitCode : null;
      const summary = shellStepResultSummary(firstCheck?.outputTail, event.errorDetail);
      const detail = event.errorDetail && typeof event.errorDetail === 'object' && !Array.isArray(event.errorDetail)
        ? (event.errorDetail as { wallCeilingSeconds?: unknown })
        : {};
      await this.onShellStepCompleted({
        ownerId: event.ownerId,
        integrationJobId: event.jobId,
        jobState: event.state,
        exitCode,
        errorCode: event.errorCode ?? null,
        summary,
        ...(typeof firstCheck?.expectedExitCode === 'number' ? { expectedExitCode: firstCheck.expectedExitCode } : {}),
        outputTail: typeof firstCheck?.outputTail === 'string' ? firstCheck.outputTail : null,
        baseline: firstCheck?.baseline,
        wallCeilingSeconds: typeof detail.wallCeilingSeconds === 'number' ? detail.wallCeilingSeconds : null,
        durationMs: typeof firstCheck?.durationMs === 'number' ? firstCheck.durationMs : null,
      });
      return;
    }

    if (event.kind === 'LAND_CANDIDATE') {
      try {
        await this.onLandCandidateJobSettled(event, candidate, replayCandidateId);
      } finally {
        // Whatever this job did (landed, failed, opened a pull request, or found the target moved), the serial
        // line may be free now.
        await this.promoteQueue(candidate.serialKey);
      }
    }
  }

  private async onLandCandidateJobSettled(event: CandidateJobSettledEvent, candidate: { id: string }, replayCandidateId?: string): Promise<void> {
    const fullCandidate = await this.prisma.projectLandingCandidate.findFirst({
      where: { id: candidate.id, ownerId: event.ownerId },
      select: {
        id: true,
        ownerId: true,
        projectId: true,
        codebaseId: true,
        landingId: true,
        baseSha: true,
        candidateCommitSha: true,
        candidateRef: true,
        state: true,
      },
    });
    if (!fullCandidate) return;

    // Whatever this job answered short of landing, a candidate whose task has left it goes no further: it neither
    // waits on a pull request nor catches up.
    if (event.state !== 'LANDED' && event.state !== 'ALREADY_LANDED' && !isTerminalCandidateState(fullCandidate.state)
      && await this.cancelIfTaskLeft({ ownerId: event.ownerId, candidateId: fullCandidate.id })) return;

    if (event.state === 'PULL_REQUEST') {
      if (fullCandidate.state === 'LANDING') {
        await this.transitionCandidateState({
          ownerId: event.ownerId,
          candidateId: fullCandidate.id,
          to: 'PULL_REQUEST',
          pullRequestId: event.pullRequestId ?? null,
        });
      }
      return;
    }

    if (event.state === 'LANDED' || event.state === 'ALREADY_LANDED') {
      if (!isTerminalCandidateState(fullCandidate.state)) {
        const landedSha = event.landedSha ?? fullCandidate.candidateCommitSha;
        if (!landedSha) throw new ConflictException('Land result has no landed or candidate commit SHA.');
        await this.transitionCandidateState({
          ownerId: event.ownerId,
          candidateId: fullCandidate.id,
          to: 'LANDED',
          landedSha,
          integrationJobId: event.jobId,
        });
      } else if (!replayCandidateId && fullCandidate.state === 'LANDED') {
        // When `applyIntegrationJobResult` already moved the candidate to LANDED atomically in the
        // job result transaction (with M9 receipts), still run post-commit cleanup, status
        // derivation, and rev 47 PROJECT_MERGED_INTO_UPSTREAM wake idempotently.
        await this.settleAndCleanHoldingRefPostCommit(fullCandidate, 'job:LANDED');
        await this.deliverLandedPostCommit(fullCandidate.ownerId, fullCandidate.projectId, fullCandidate.id);
      }
      return;
    }

    if (isTerminalCandidateState(fullCandidate.state)) return;

    if (event.state === 'CANCELLED') {
      await this.cancelOrSupersedeCandidate({
        ownerId: event.ownerId,
        candidateId: fullCandidate.id,
        targetState: 'CANCELLED',
        reason: 'LAND_CANDIDATE job cancelled',
      });
    } else if (event.errorCode === 'TARGET_MOVED') {
      // Smart Catch-Up (D3, §7.4) triggered from either direct LANDING or PULL_REQUEST (J-T17).
      const detailObj = event.errorDetail && typeof event.errorDetail === 'object' && !Array.isArray(event.errorDetail)
        ? (event.errorDetail as { newBaseSha?: unknown; message?: unknown })
        : null;
      const explicitNewBase = typeof detailObj?.newBaseSha === 'string' && SHA40_RE.test(detailObj.newBaseSha.trim())
        ? detailObj.newBaseSha.trim().toLowerCase()
        : null;
      const reportedUpstream = event.upstreamSha && SHA40_RE.test(event.upstreamSha.trim())
        ? event.upstreamSha.trim().toLowerCase()
        : null;
      const newBaseSha = explicitNewBase
        ?? (reportedUpstream && reportedUpstream !== fullCandidate.baseSha?.toLowerCase() ? reportedUpstream : null);
      await this.handleUpstreamMoved({
        ownerId: event.ownerId,
        candidateId: fullCandidate.id,
        oldBaseSha: fullCandidate.baseSha,
        newBaseSha,
        pullRequestId: event.pullRequestId ?? null,
        reason: typeof detailObj?.message === 'string' ? detailObj.message : undefined,
      });
    } else if (event.state === 'ERROR' || event.state === 'CHECK_FAILED' || event.state === 'CONFLICT') {
      const failureCode: CandidateFailureCode = event.errorCode === 'PULL_REQUEST_CLOSED'
        ? 'PULL_REQUEST_CLOSED'
        : event.errorCode === 'PULL_REQUEST_HEAD_CHANGED'
          ? 'PULL_REQUEST_HEAD_CHANGED'
          : event.errorCode === 'CHECK_FAILED' || event.state === 'CHECK_FAILED'
            ? 'CHECK_FAILED'
            : 'LAND_ERROR';
      const checks = Array.isArray(event.checks)
        ? (event.checks as Array<{ command?: unknown; outputTail?: unknown }>)
        : [];
      const checkTail = checks
        .map((c) => (typeof c?.outputTail === 'string' ? c.outputTail : ''))
        .filter(Boolean)
        .join('\n')
        .slice(-2_000) || null;
      const detailObj = event.errorDetail && typeof event.errorDetail === 'object' && !Array.isArray(event.errorDetail)
        ? (event.errorDetail as { message?: unknown })
        : null;
      const detail = typeof detailObj?.message === 'string' && detailObj.message.trim()
        ? detailObj.message.trim()
        : `LAND_CANDIDATE failed (${failureCode}).`;
      await this.failCandidateWithRouting({
        ownerId: event.ownerId,
        candidateId: fullCandidate.id,
        failureCode,
        kind: failureCode === 'CHECK_FAILED' ? 'INTEGRATION_CHECK_FAILED' : 'INTEGRATION_ERROR',
        title: failureCode === 'CHECK_FAILED'
          ? 'Landing candidate check failed on target'
          : `Landing candidate failed (${failureCode})`,
        detail,
        conflicts: event.conflicts ?? [],
        retryAnchorJobId: event.jobId,
        extraCheckOutputTail: checkTail,
      });
    }
  }

  /**
   * Unified post-commit handler for `turn-complete` (no-tool-call), `finalize` (crash), and
   * `ReaperService` (reap) on `POLICY_GATE` and `LANDING_VERIFIER` sessions.
   */
  async handleSessionEnded(
    sessionId: string,
    reason: 'CRASH' | 'REAP' | 'NO_TOOL_CALL',
    now: Date = new Date(),
  ): Promise<void> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { openedBy: true },
    });
    if (!session) return;
    if (session.openedBy === 'POLICY_GATE') {
      await this.policyGate.handlePolicyGateSessionEnded(sessionId, reason);
    } else if (session.openedBy === 'LANDING_VERIFIER') {
      const outcome = await this.verifiers.handleVerifierSessionEnded(sessionId, reason, now);
      if (outcome.handled && outcome.stepFinished && outcome.ownerId && outcome.candidateId && outcome.stageIndex !== undefined) {
        await this.policyGate.advanceAfterStepFinished(
          outcome.ownerId,
          outcome.candidateId,
          outcome.stageIndex,
        );
      }
    }
  }

  /**
   * The minute's pass over verifiers whose turn ended on a wait (`LandingVerifierService.isWaiting`): one
   * nothing will wake any more, or past its budget, ends there as a turn without a report does.
   */
  async endStalledVerifierWaits(now = new Date()): Promise<void> {
    for (const sessionId of await this.verifiers.idleVerifierSessionIds(now, VERIFIER_IDLE_GRACE_MS)) {
      await this.handleSessionEnded(sessionId, 'NO_TOOL_CALL', now);
    }
  }

  // ── Post-commit helpers ────────────────────────────────────────────────────────────────────────

  private async failCandidateWithRouting(input: {
    ownerId: string;
    candidateId: string;
    failureCode: CandidateFailureCode;
    kind: 'INTEGRATION_CONFLICT' | 'INTEGRATION_CHECK_FAILED' | 'INTEGRATION_ERROR';
    title: string;
    detail: string;
    conflicts?: readonly string[];
    retryAnchorJobId?: string | null;
    extraCheckOutputTail?: string | null;
    confirmInTx?: (tx: Prisma.TransactionClient) => Promise<boolean>;
    /** Fail the candidate only while it is still in this state (and on this POLICY_GATE session). */
    onlyIf?: { state: ProjectLandingCandidateState; policySessionId?: string };
  }): Promise<{ openItemId: string } | null> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        ownerId: string;
        projectId: string;
        codebaseId: string;
        landingId: string;
        candidateRef: string | null;
        state: string;
        policySessionId: string | null;
      }>>`
        SELECT "id", "owner_id" AS "ownerId", "project_id" AS "projectId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "candidate_ref" AS "candidateRef", "state",
               "policy_session_id" AS "policySessionId"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate || isTerminalCandidateState(candidate.state)) return null;
      if (input.onlyIf && (
        candidate.state !== input.onlyIf.state
        || (input.onlyIf.policySessionId !== undefined && candidate.policySessionId !== input.onlyIf.policySessionId)
      )) {
        return null;
      }
      if (input.confirmInTx && !await input.confirmInTx(tx)) return null;
      assertValidCandidateTransition(candidate.state, 'FAILED');
      const now = new Date();
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: 'FAILED', failureCode: input.failureCode, settledAt: now },
        select: { id: true },
      });
      await followCandidateInTx(tx, candidate.id, now);
      const opened = await openCandidateFailureItemInTx(tx, {
        ownerId: candidate.ownerId,
        projectId: candidate.projectId,
        candidateId: candidate.id,
        kind: input.kind,
        failureCode: input.failureCode,
        title: input.title,
        detail: input.detail,
        conflicts: input.conflicts,
        retryAnchorJobId: input.retryAnchorJobId,
        extraCheckOutputTail: input.extraCheckOutputTail,
        now,
      });
      return { candidate, openItemId: opened.itemId };
    }, loggedRetry(this.logger, 'landingCandidate.failWithRouting'));

    if (!committed) return null;
    await this.settleAndCleanHoldingRefPostCommit(committed.candidate, `failed:${input.failureCode}`);
    await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
    return { openItemId: committed.openItemId };
  }

  /**
   * Periodic watchdog reaper: fails any `PLANNING` or `JUDGING` candidate whose `policySessionId`
   * does not exist or has terminally ended without submitting a plan/verdict past the configured
   * grace window, settling its `ProjectLanding` container, cleaning its holding ref, and delivering
   * an `INTEGRATION_ERROR` (`GATE_SESSION_FAILED`) open item to the project Coordinator.
   */
  async reapOrphanedPolicyGateCandidates(options: {
    now?: Date;
    missingSessionGraceMs?: number;
    endedSessionGraceMs?: number;
  } = {}, tick?: LoopTick): Promise<{ reapedCandidateIds: string[]; openItemIds: string[] }> {
    const now = options.now ?? new Date();
    const missingSessionGraceMs = options.missingSessionGraceMs ?? POLICY_GATE_MISSING_SESSION_GRACE_MS;
    const endedSessionGraceMs = options.endedSessionGraceMs ?? POLICY_GATE_ENDED_SESSION_GRACE_MS;

    const candidates = await this.prisma.projectLandingCandidate.findMany({
      where: { state: { in: ['PLANNING', 'JUDGING'] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 100,
      select: {
        id: true,
        projectId: true,
        ownerId: true,
        landingId: true,
        state: true,
        policySessionId: true,
        createdAt: true,
      },
    });
    tick?.handled(candidates.length);
    if (candidates.length === 0) {
      return { reapedCandidateIds: [], openItemIds: [] };
    }

    const sessionIds = [
      ...new Set(candidates.map((c) => c.policySessionId).filter((id): id is string => id !== null)),
    ];
    const landingIds = [...new Set(candidates.map((c) => c.landingId))];
    const candidateIds = candidates.map((c) => c.id);

    const [sessions, prepareJobs, plans, finishedSteps] = await Promise.all([
      sessionIds.length > 0
        ? this.prisma.session.findMany({
            where: { id: { in: sessionIds } },
            select: {
              id: true,
              finishedAt: true,
              completedAt: true,
              deletedAt: true,
              retryAt: true,
              updatedAt: true,
            },
          })
        : Promise.resolve([]),
      this.prisma.projectIntegrationJob.findMany({
        where: { landingId: { in: landingIds }, kind: 'PREPARE_CANDIDATE', finishedAt: { not: null } },
        select: { landingId: true, finishedAt: true },
      }),
      this.prisma.projectLandingPlan.findMany({
        where: { candidateId: { in: candidateIds } },
        select: { candidateId: true, createdAt: true },
      }),
      this.prisma.projectLandingPlanStep.findMany({
        where: { candidateId: { in: candidateIds }, finishedAt: { not: null } },
        select: { candidateId: true, finishedAt: true },
      }),
    ]);

    const sessionById = new Map(sessions.map((s) => [s.id, s]));
    const prepareFinishedByLanding = new Map<string, Date>();
    for (const job of prepareJobs) {
      if (!job.landingId || !job.finishedAt) continue;
      const prev = prepareFinishedByLanding.get(job.landingId);
      if (!prev || job.finishedAt > prev) prepareFinishedByLanding.set(job.landingId, job.finishedAt);
    }
    const planCreatedByCandidate = new Map(plans.map((p) => [p.candidateId, p.createdAt]));
    const maxStepFinishedByCandidate = new Map<string, Date>();
    for (const step of finishedSteps) {
      if (!step.finishedAt) continue;
      const prev = maxStepFinishedByCandidate.get(step.candidateId);
      if (!prev || step.finishedAt > prev) maxStepFinishedByCandidate.set(step.candidateId, step.finishedAt);
    }

    const reapedCandidateIds: string[] = [];
    const openItemIds: string[] = [];

    for (const c of candidates) {
      let enteredStageAt = c.createdAt;
      if (c.state === 'PLANNING') {
        const preparedAt = prepareFinishedByLanding.get(c.landingId);
        if (preparedAt && preparedAt > enteredStageAt) enteredStageAt = preparedAt;
      } else {
        const planAt = planCreatedByCandidate.get(c.id);
        const stepAt = maxStepFinishedByCandidate.get(c.id);
        if (planAt && planAt > enteredStageAt) enteredStageAt = planAt;
        if (stepAt && stepAt > enteredStageAt) enteredStageAt = stepAt;
      }

      let orphanReason: string | null = null;
      const ps = c.policySessionId ? sessionById.get(c.policySessionId) : undefined;
      if (!c.policySessionId || !ps) {
        if (now.getTime() - enteredStageAt.getTime() >= missingSessionGraceMs) {
          orphanReason = c.policySessionId
            ? `POLICY_GATE session ${c.policySessionId} no longer exists`
            : 'no POLICY_GATE session was allocated';
        }
      } else if (ps.deletedAt !== null || ps.completedAt !== null || (isReleased(ps) && ps.retryAt === null)) {
        const endedAt = ps.deletedAt ?? ps.completedAt ?? ps.finishedAt ?? ps.updatedAt;
        const graceAnchorMs = Math.max(enteredStageAt.getTime(), endedAt.getTime());
        if (now.getTime() - graceAnchorMs >= endedSessionGraceMs) {
          orphanReason = ps.deletedAt !== null
            ? `POLICY_GATE session ${ps.id} was deleted without submitting`
            : ps.completedAt !== null
              ? `POLICY_GATE session ${ps.id} completed without submitting`
              : `POLICY_GATE session ${ps.id} ended without submitting`;
        }
      }
      if (!orphanReason) continue;

      const committed = await withTransactionRetry(this.prisma, async (tx) => {
        const [locked] = await tx.$queryRaw<Array<{
          id: string;
          ownerId: string;
          projectId: string;
          codebaseId: string;
          landingId: string;
          candidateRef: string | null;
          state: string;
          policySessionId: string | null;
        }>>`
          SELECT "id", "owner_id" AS "ownerId", "project_id" AS "projectId", "codebase_id" AS "codebaseId",
                 "landing_id" AS "landingId", "candidate_ref" AS "candidateRef",
                 "state", "policy_session_id" AS "policySessionId"
            FROM "project_landing_candidate"
           WHERE "id" = ${c.id}::uuid
             FOR UPDATE`;
        if (!locked) return null;
        if (locked.state !== 'PLANNING' && locked.state !== 'JUDGING') return null;
        if (locked.state !== c.state || locked.policySessionId !== c.policySessionId) return null;

        assertValidCandidateTransition(locked.state, 'FAILED');
        await tx.projectLandingCandidate.update({
          where: { id: locked.id },
          data: { state: 'FAILED', failureCode: 'GATE_SESSION_FAILED', settledAt: now },
          select: { id: true },
        });
        await tx.projectLandingPlanStep.updateMany({
          where: {
            candidateId: locked.id,
            status: { in: ['PENDING', 'RUNNING', 'INCONCLUSIVE'] },
          },
          data: {
            status: 'CANCELLED',
            summary: `FAILED (GATE_SESSION_FAILED): ${orphanReason}`,
            finishedAt: now,
          },
        });
        await tx.projectIntegrationJob.updateMany({
          where: { landingId: locked.landingId, state: 'QUEUED' },
          data: { state: 'CANCELLED', finishedAt: now, updatedAt: now },
        });
        await followCandidateInTx(tx, locked.id, now);
        const opened = await openCandidateFailureItemInTx(tx, {
          ownerId: locked.ownerId,
          projectId: locked.projectId,
          candidateId: locked.id,
          kind: 'INTEGRATION_ERROR',
          failureCode: 'GATE_SESSION_FAILED',
          title: `Policy Gate orphaned during ${locked.state}`,
          detail: `Policy Gate failed during ${locked.state}: ${orphanReason}.`,
          now,
        });
        return { candidate: locked, openItemId: opened.itemId };
      }, loggedRetry(this.logger, 'landingCandidate.reapOrphanedPolicyGateCandidates'));

      if (!committed) continue;
      reapedCandidateIds.push(committed.candidate.id);
      if (committed.openItemId) openItemIds.push(committed.openItemId);
      await this.settleAndCleanHoldingRefPostCommit(committed.candidate, 'failed:GATE_SESSION_FAILED');
      if (committed.openItemId) {
        await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
      }
    }

    return { reapedCandidateIds, openItemIds };
  }

  private async teardownLandingSessionPostCommit(ownerId: string, sessionId: string): Promise<boolean> {
    const existing = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId, deletedAt: null },
      select: { id: true, finishedAt: true, completedAt: true },
    });
    if (!existing) return false;

    if (this.sessions) {
      try {
        await this.sessions.interrupt(ownerId, sessionId);
      } catch {
        // Session may not be actively mid-turn; continue to end/mark cancelled below.
      }
    }
    if (existing.finishedAt === null) {
      const now = new Date();
      await this.prisma.session.updateMany({
        where: { id: sessionId, ownerId, finishedAt: null },
        data: {
          cancelRequestedAt: now,
          endReason: 'cancelled',
          turnState: null,
          finishedAt: now,
          completedAt: now,
        },
      });
    }
    return true;
  }

  private async settleAndCleanHoldingRefPostCommit(
    candidate: {
      id: string;
      ownerId: string;
      projectId: string;
      codebaseId: string;
      landingId: string;
      candidateRef: string | null;
    },
    reason: string,
  ): Promise<{ cleanedHoldingRef: string | null; landingSettled: boolean }> {
    let cleanedHoldingRef: string | null = null;
    if (candidate.candidateRef) {
      cleanedHoldingRef = candidate.candidateRef;
      if (this.refCleaner) {
        await this.refCleaner
          .cleanupHoldingRef({
            ownerId: candidate.ownerId,
            projectId: candidate.projectId,
            codebaseId: candidate.codebaseId,
            candidateId: candidate.id,
            candidateRef: candidate.candidateRef,
            reason,
          })
          .catch((error) => {
            this.logger.warn(
              `failed to clean candidate holding ref ${candidate.candidateRef}: ${(error as Error)?.message ?? error}`,
            );
          });
      }
    }
    const landingSettled = await settleCandidateLanding(this.prisma, candidate.landingId);
    await this.settleOwnerReviewItemPostCommit(candidate).catch((error) => {
      this.logger.warn(
        `failed to close the NEEDS_OWNER item of candidate ${candidate.id}: ${(error as Error)?.message ?? error}`,
      );
    });
    return { cleanedHoldingRef, landingSettled };
  }

  /** A candidate that left AWAITING_OWNER no longer needs its coordinator's NEEDS_OWNER item. */
  private async settleOwnerReviewItemPostCommit(candidate: { id: string; ownerId: string; projectId: string }): Promise<void> {
    const row = await this.prisma.projectLandingCandidate.findUnique({
      where: { id: candidate.id },
      select: { state: true, decidedById: true },
    });
    if (!row || row.state === 'AWAITING_OWNER') return;
    const resolution = ownerReviewResolutionFor(row.state);
    await settleOwnerReviewItemsInTx(this.prisma as unknown as Prisma.TransactionClient, {
      projectId: candidate.projectId,
      candidateId: candidate.id,
      resolution,
      resolvedBy: resolution === 'DECLINED' ? 'USER' : 'PLATFORM',
      resolvedByUserId: resolution === 'DECLINED' ? row.decidedById ?? candidate.ownerId : null,
      note: `The landing candidate is ${row.state}.`,
      now: new Date(),
    });
  }

  /**
   * The owner picked an option of a coordinator question bound to one NEEDS_OWNER candidate. When it is
   * the approve option, approve exactly the bound `{ candidateTreeSha, policyRevision }` through
   * `approveCandidate` — the `/approve` door, with its compare-and-swap. Any refusal of that door (the
   * tree or the policy revision moved, the candidate is no longer AWAITING_OWNER) lands nothing and is
   * reported as STALE: the coordinator has to ask again.
   */
  async approveFromOwnerAnswer(input: {
    ownerId: string;
    actorId?: string;
    projectId: string;
    binding: LandingApprovalBinding;
  }): Promise<LandingApprovalOutcome> {
    try {
      const approved = await this.approveCandidate({
        ownerId: input.ownerId,
        actorId: input.actorId,
        projectId: input.projectId,
        candidateId: input.binding.candidateId,
        actingSessionId: undefined,
        candidateTreeSha: input.binding.candidateTreeSha,
        policyRevision: input.binding.policyRevision,
      });
      return approved.landJobId
        ? { outcome: 'LANDING', candidateId: approved.candidateId, landJobId: approved.landJobId }
        : { outcome: 'QUEUED', candidateId: approved.candidateId };
    } catch (error) {
      if (error instanceof ConflictException || error instanceof NotFoundException
        || error instanceof BadRequestException || error instanceof ForbiddenException) {
        const body = error.getResponse() as { code?: unknown } | string;
        const code = typeof body === 'object' && typeof body.code === 'string' ? body.code : error.name;
        return { outcome: 'STALE', candidateId: input.binding.candidateId, code };
      }
      throw error;
    }
  }

  /**
   * Hand every coordinator-held NEEDS_OWNER candidate whose hold is over to the owner's approval card:
   * its `owner_review_escalate_at` has passed, or its coordinator item is no longer open in the
   * coordinator's hands (closed) — and in either case no owner question bound to it is
   * still open, because then the owner already has it in front of them. Run on the reaper's tick.
   * Only a candidate the owner could merge surfaces (docs/landing-agent-first-design.md R1, §2.3): one
   * that is no longer landable goes to agents instead (`reconcileOwnerReview`).
   * Returns the candidate ids it surfaced.
   */
  async surfaceOwnerReviewsDue(now: Date = new Date(), tick?: LoopTick): Promise<string[]> {
    const held = await this.prisma.projectLandingCandidate.findMany({
      where: { state: 'AWAITING_OWNER', ownerReviewHolder: 'COORDINATOR' },
      select: { id: true, ownerId: true, projectId: true, ownerReviewEscalateAt: true },
      take: 200,
    });
    tick?.handled(held.length);
    const surfaced: string[] = [];
    for (const candidate of held) {
      const [item, boundQuestion] = await Promise.all([
        this.prisma.projectOpenItem.findFirst({
          where: { projectId: candidate.projectId, dedupeKey: needsOwnerItemDedupeKey(candidate.id), state: 'OPEN' },
          select: { assignee: true },
        }),
        this.prisma.projectOpenItem.findFirst({
          where: {
            projectId: candidate.projectId,
            kind: 'COORDINATOR_QUESTION',
            state: 'OPEN',
            payload: { path: ['landingApproval', 'candidateId'], equals: candidate.id },
          },
          select: { id: true },
        }),
      ]);
      if (boundQuestion) continue;
      const due = candidate.ownerReviewEscalateAt !== null && candidate.ownerReviewEscalateAt.getTime() <= now.getTime();
      const letGo = !item;
      if (!due && !letGo) continue;
      const reach = await readOwnerReach(this.prisma, candidate.id);
      if (!reach?.mayReachOwner) {
        await this.reconcileOwnerReview(candidate);
        continue;
      }
      const moved = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.projectLandingCandidate.updateMany({
          where: { id: candidate.id, state: 'AWAITING_OWNER', ownerReviewHolder: 'COORDINATOR' },
          data: { ownerReviewHolder: 'OWNER', ownerReviewEscalateAt: null },
        });
        if (updated.count === 0) return false;
        await followCandidateInTx(tx, candidate.id, now);
        await settleOwnerReviewItemsInTx(tx, {
          projectId: candidate.projectId,
          candidateId: candidate.id,
          resolution: 'HANDLED',
          resolvedBy: 'PLATFORM',
          note: due
            ? 'The coordinator neither asked the account owner nor replaced the candidate within the project’s '
              + 'exceptionEscalationSeconds, so the candidate went to the owner’s approval card.'
            : 'The coordinator closed this item, so the candidate went to the owner’s approval card.',
          now,
        });
        return true;
      });
      if (!moved) continue;
      surfaced.push(candidate.id);
      void this.push?.notifyLandingCandidateAwaitingOwner(candidate.id);
      this.push?.scheduleBadgeSync(candidate.ownerId);
    }
    return surfaced;
  }

  /**
   * The deploy-time reconcile (docs/landing-agent-first-design.md §9.2): every `AWAITING_OWNER` candidate
   * the owner could not merge and that does not flag a prompt injection leaves the owner — re-gated when
   * only its policy revision moved (R4), otherwise `FAILED` with `VERIFICATION_INCOMPLETE` and its
   * landing-fix item opened (R2). Idempotent: a landable or injection candidate is left alone, and a
   * second pass finds nothing. Run once at boot. Returns what it moved.
   */
  async reconcileOwnerReviews(): Promise<{ failed: string[]; regated: string[] }> {
    const moved = { failed: [] as string[], regated: [] as string[] };
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.projectLandingCandidate.findMany({
        where: { state: 'AWAITING_OWNER', ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: 'asc' },
        select: { id: true, ownerId: true, projectId: true },
        take: 200,
      });
      if (page.length === 0) break;
      for (const row of page) {
        const outcome = await this.reconcileOwnerReview(row).catch((error) => {
          this.logger.warn(`reconciling landing candidate ${row.id} failed: ${(error as Error)?.message ?? error}`);
          return null;
        });
        if (outcome === 'FAILED') moved.failed.push(row.id);
        if (outcome === 'REGATED') moved.regated.push(row.id);
      }
      cursor = page[page.length - 1]!.id;
    }
    return moved;
  }

  /** One candidate of `reconcileOwnerReviews`; null when it may stay in front of the owner. */
  private async reconcileOwnerReview(row: { id: string; ownerId: string; projectId: string }): Promise<'FAILED' | 'REGATED' | null> {
    const reach = await readOwnerReach(this.prisma, row.id);
    if (!reach || reach.candidate.state !== 'AWAITING_OWNER' || reach.mayReachOwner) return null;

    const policyMovedOnly = reach.refusal?.body.code === 'LANDING_POLICY_REVISION_MISMATCH'
      && reach.policyConfirmed
      && reach.currentPolicyRevision !== null
      && reach.candidate.policyRevision < reach.currentPolicyRevision;
    if (policyMovedOnly) {
      const regated = await withTransactionRetry(this.prisma, async (tx) => {
        // Project first (rank 40), as the policy doors that move the revision lock it.
        await tx.$queryRaw`
          SELECT "id" FROM "project"
           WHERE "id" = ${row.projectId}::uuid AND "owner_id" = ${row.ownerId}::uuid
             FOR NO KEY UPDATE`;
        return regateWaitingCandidatesInTx(tx, { ownerId: row.ownerId, projectId: row.projectId, now: new Date() });
      }, loggedRetry(this.logger, 'landingCandidate.reconcileRegate'));
      await settleRegatedLandings(this.prisma, regated);
      for (const runnerId of regated.wakeRunnerIds) this.realtime?.notifyRunnerWake(runnerId);
      this.push?.scheduleBadgeSync(row.ownerId);
      return regated.superseded.some((old) => old.candidateId === row.id) ? 'REGATED' : null;
    }

    const failed = await withTransactionRetry(this.prisma, async (tx) => {
      const candidate = await lockCandidateForLandingInTx(tx, row);
      if (!candidate || candidate.state !== 'AWAITING_OWNER') return null;
      const locked = await readOwnerReach(tx, row.id);
      if (!locked || locked.mayReachOwner) return null;
      const { steps } = await readLandTreeInputsInTx(tx, candidate);
      const unfinished = unfinishedStepNames(steps);
      const opened = await failAsVerificationIncompleteInTx(tx, {
        ownerId: candidate.ownerId,
        projectId: candidate.projectId,
        candidateId: candidate.id,
        detail: 'This candidate was waiting for the owner, but the owner could not merge it '
          + `(${locked.refusal?.body.code ?? 'not landable'}${unfinished.length > 0 ? `: ${unfinished.join(', ')}` : ''}). `
          + 'Orbit puts only a landing the owner can merge in front of them, so agents fix it and resubmit.',
        now: new Date(),
      });
      return { landingId: candidate.landingId, itemId: opened.itemId };
    }, loggedRetry(this.logger, 'landingCandidate.reconcileFail'));
    if (!failed) return null;
    await settleCandidateLanding(this.prisma, failed.landingId);
    await this.openItems?.deliverForItems([failed.itemId]).catch(() => undefined);
    this.push?.scheduleBadgeSync(row.ownerId);
    return 'FAILED';
  }

  /**
   * Post-commit edge after a `ProjectLandingCandidate` reaches `LANDED` (§7.1, rev 47):
   * re-projects `project.status` (`storeDerivedProjectStatus`) from the committed M9 receipts
   * and emits the idempotent `PROJECT_MERGED_INTO_UPSTREAM` Coordinator wake.
   */
  private async deliverLandedPostCommit(
    ownerId: string,
    projectId: string,
    candidateId: string,
  ): Promise<void> {
    await storeDerivedProjectStatus(this.prisma, ownerId, projectId, {
      sessions: this.sessions,
      push: this.push,
    }).catch((error) => {
      this.logger.warn(
        `failed to re-project project status after candidate ${candidateId} landed: ${(error as Error)?.message ?? error}`,
      );
    });
    await this.mergedProducer?.afterCandidateLanded(candidateId).catch((error) => {
      this.logger.warn(
        `failed to deliver PROJECT_MERGED_INTO_UPSTREAM wake for candidate ${candidateId}: ${(error as Error)?.message ?? error}`,
      );
    });
    this.push?.scheduleBadgeSync(ownerId);
  }
}
