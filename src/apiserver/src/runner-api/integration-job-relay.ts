import { runnerAccountsSql } from '../runners/added-runner';
import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { CreatorType, Prisma } from '@prisma/client';
import {
  IntegrationCheckBaselineRun,
  IntegrationCheckResult,
  IntegrationCheckSpec,
  IntegrationJobCommand,
  IntegrationJobCurrentCheck,
  IntegrationJobOutputCheck,
  IntegrationJobOutputRequest,
  IntegrationJobOutputResponse,
  IntegrationJobPhase,
  IntegrationJobProgressRequest,
  IntegrationJobProgressResponse,
  IntegrationJobReleaseRequest,
  IntegrationJobReleaseResponse,
  IntegrationJobResultRequest,
  IntegrationJobResultResponse,
  IntegrationJobState,
  IntegrationUnknownPush,
  UpstreamMovedCommits,
  UpstreamMovedCommitsEnriched,
  INTEGRATION_PULL_REQUEST_CAPABILITY,
  LANDING_FAST_CARRY_CAPABILITY,
  LANDING_STEP_SANDBOX_CAPABILITY,
  LANDING_STEP_SANDBOX_KINDS_CAPABILITY,
  LANDING_STEP_SANDBOX_MOUNT_CAPABILITY,
  PUSH_AS_ME_CAPABILITY,
  type ShellStepSandboxSpec,
} from '@orbit/shared';
import { PrismaService } from '../prisma/prisma.service';
import {
  candidateIdOfOpenItem,
  createNextCandidateGenerationAfterStageInTx,
} from '../projects/landing-fix-handoff';
import { canPushAsMe } from '../github/landing-person';
import { assertInCharge } from '../auth/work-decisions';
import { baselineHoldSql } from '../projects/baseline-hold';
import {
  SOURCE_RUNNER_FIRST_MS,
  jobCheckoutSql,
  jobRunnersSql,
  jobWorkspaceIdSql,
  sourceRunnerFreeSql,
} from '../projects/integration-job-runners';
import { lineSyncDedupeKey, lineSyncHoldSql } from '../projects/line-sync-hold';
import {
  legacyMainSyncTaskIds,
  lineSyncItemTitle,
  openLineSyncOf,
  resolveLineSyncOnLanding,
} from '../projects/line-sync-item';
import {
  FAST_LANE_INTEGRATION_JOB_KINDS,
  FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS,
  INTEGRATION_CLAIM_STALE_MS,
  INTEGRATION_JOBS_PER_HEARTBEAT,
  MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS,
  SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS,
  INTEGRATION_JOB_CLAIM,
  INTEGRATION_JOB_PHASES,
  INTEGRATION_JOB_STEPS,
  INTEGRATION_OBSERVE_CLAIM,
  CHECK_KILLED_ERROR_CODE,
  type IntegrationJobKind,
  INTEGRATION_PROGRESS_V2,
  INTEGRATION_PROGRESS_V2_PROTOCOL,
  LandingWorkSessionFacts,
  PROMOTION_AUTOMATIC_LAND,
  REPORTABLE_JOB_PHASES,
  REPORTABLE_JOB_STATES,
  checkKilledBackoffMs,
  checkSawTheFinishedBranch,
  checkTimeoutSeconds,
  checksFor,
  countConsecutiveCheckKilled,
  enqueueForDoneTask,
  integrationDedupeKey,
  integrationItemTitle,
  isTaskHoldingRef,
  isTaskStagingOrLandingKind,
  isTerminalJobState,
  jobLanded,
  landingFailureClass,
  landingFixWorkSession,
  skippedMergeCheck,
  type SkippedMergeCheckRecord,
  landingJudgedTooEarly,
  landingLeftWorkBehind,
  observationRefusal,
  openItemKindForJobState,
  pushBoundaryPassed,
  queueCheckKilledRetry,
  queueLandingBehindTheWork,
  queueLandingRetry,
  queueBaselineHeld,
  queueMainSyncHeld,
  queueSkippedLandingAfterStop,
  shortBranchName,
  timedOutErrorCode,
  workBranchEndedOn,
} from '../projects/project-integration-job';
import {
  abandonPushOutcome,
  INTEGRATION_ABANDON_COORDINATOR_ONLY,
  INTEGRATION_ABANDON_LEASE_LIVE,
  INTEGRATION_ABANDON_NOT_RUNNING,
} from '../projects/project-integration-abandon';
import {
  recordIntegrationFailure,
  rearmItemFixedBy,
  recordPromotionApproval,
  resolveHandledItems,
  resolveIntegrationItemsOnLanding,
  resolveLeaseExpiredItems,
  supersedeHandledItems,
} from '../projects/project-open-item';
import { sessionReportedWork } from '../projects/landing-source-branch';
import {
  OBSERVATION_FAILURE_LIMIT,
  hasPendingObservation,
  observationFailed,
  observationSourcesSql,
  observationWorkspaceSql,
  queueLandingObservation,
  readPendingObservations,
} from '../projects/landing-observation';
import { applyObservedResult, observedResultRefusal } from '../projects/landing-observation-result';
import { settleLandingAfterJobResult, ensureLandingSession } from '../projects/landing-session';
import {
  landingCommandFields,
  isLandingTargetPushKind,
  landingModeOf,
  pullRequestResultRefusal,
  pushedAsOwnerOf,
  recordPullRequestResult,
  type AbandonedLandingRef,
  type LandingMode,
} from '../projects/pull-request-landing';
import { GithubInstallationGrants } from '../github/github-installation-grants';
import { mainBranchOf } from '../projects/project-criterion-landing';
import { readInFlightJobs, readProjectCodebase } from '../projects/project-integration-line';
import {
  INTEGRATION_LOG_HEAD_BYTES,
  INTEGRATION_LOG_MAX_CHUNK_BYTES,
  INTEGRATION_LOG_TAIL_BYTES,
} from '../projects/project-integration-log';
import {
  LIVE_PROMOTION_STATES,
  PromotionState,
  promotionDedupeKey,
} from '../projects/project-promotion';
import {
  applyPromotionJobResult,
  automaticLandingRefusal,
  markPromotionRechecking,
  recoverPromotionPushReceipts,
  refileCandidateBehindTheWork,
  upstreamReceiptSubjects,
} from '../projects/project-promotion.service';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import {
  abandonedText,
  appendIntegrationJobEvent,
  cancelledText,
  checkFinishedText,
  checkStartedText,
  claimedText,
  handedToText,
  pushRefusedText,
  RECOVERED_PUSH_EVENT_KEY,
  recordCommittedIntegrationJobEvent,
  recoveredPushText,
  releasedText,
  requeuedText,
  resultText,
  roundText,
  stepText,
  takenOverText,
} from '../projects/project-integration-event';
import { MergeReceiptService, type MergeReceiptPullRequest, type MergeReceiptPushedAs } from '../sessions/merge-receipt.service';
import { clipCheckTail, redactCheckOutput, redactFailureDetail } from './check-output-redaction';
import { orderedIds } from '../common/lock-order';
import { loggedRetry, withTransactionRetry, type RetryLogger } from '../common/transaction-retry';
import { DISPATCH_PAUSED } from '../queue/dispatch-pause';
import { gitIdentityRefusal, pauseForGitIdentity } from '../owner-requests/git-identity';
import {
  assertLandTreePreconditions,
  isCandidateJobKind,
} from '../projects/landing-candidate';
import { fastCarryOffer } from '../projects/landing-fast-carry';
import { followCandidateInTx } from '../projects/landing-hold';
import { landingHoldsInUse, mustWaitFor } from '../projects/landing-hold-check';
import { recordRetiredCandidateRefsDeletedInTx, retiredCandidateRefsFor } from '../projects/landing-candidate-ref-cleanup';
import { resolveCandidateReceiptSubjects, writeCandidateLandedReceiptsInTx } from '../projects/landing-candidate-receipts';
import type { CandidateJobSettledEvent } from '../projects/landing-candidate.service';

/**
 * The heartbeat's half of the integration queue: what a runner is handed, and what it reports back
 * (`docs/project-integration-line-contract.md` §2.2, §2.3).
 *
 * A service rather than three module functions so its one retry can be labelled the way every other
 * retry in the tree is: through `loggedRetry`, taking this class's own logger and a written-out
 * operation name. That is what the conflict metrics and the runbook aggregate on, and what the two
 * surveys in `db-write-inventory.spec.ts` and `db-conflict-metrics.spec.ts` look for. It holds no
 * state beyond the Prisma client; the git work is `src/runner-go/integrate.go` and the rules are
 * `projects/project-integration-job.ts`.
 */
@Injectable()
export class IntegrationJobRelay {
  private readonly logger = new Logger(IntegrationJobRelay.name);

  constructor(
    private readonly prisma: PrismaService,
    /**
     * Where an exception item this class opens is handed to whoever it belongs to (contract §4.4
     * X-D4 (1)). Every OTHER failure here is opened inside a result the runner POSTED, and the
     * controller that answers that request delivers it afterwards — but a claim with nowhere to run
     * is ended by the dispatch itself, in a heartbeat that asked for work rather than reporting any,
     * and an item nobody is told about is exactly what §4 exists to rule out.
     *
     * `@Optional()` like the rest of this door's collaborators: a spec that constructs the relay to
     * exercise the queue passes none, and an undelivered item is still re-derived from its own row
     * by the coordinator's next turn (X-D4 (3)).
     */
    @Optional() private readonly openItems?: ProjectOpenItemService,
    /**
     * What each GitHub installation granted (docs/design/protected-branch-landing.md §3 rule 3, §10). `@Optional()`:
     * without it no landing goes through a pull request, and every landing pushes exactly as before.
     */
    @Optional() private readonly grants?: GithubInstallationGrants,
  ) {}

  /** §2.3 J-T2, J-T3 — see `dispatchIntegrationJobs`. */
  dispatch(heartbeat: IntegrationDispatchHeartbeat): Promise<IntegrationJobCommand[]> {
    const grants = this.grants;
    return dispatchIntegrationJobs(this.prisma, heartbeat, this.logger, this.openItems,
      grants ? (installationId) => grants.pullRequestsGranted(installationId) : undefined);
  }

  /** §2.2 J-T4 — see `receiveIntegrationJobProgress`. */
  progress(
    runnerId: string,
    jobId: string,
    body: IntegrationJobProgressRequest,
    ownerId?: string,
  ): Promise<IntegrationJobProgressResponse> {
    return receiveIntegrationJobProgress(this.prisma, runnerId, jobId, body, ownerId);
  }

  /** §2.2 J-T4's output route, §2.9 LS2 — see `receiveIntegrationJobOutput`. */
  output(
    jobId: string,
    runnerId: string,
    body: IntegrationJobOutputRequest,
    ownerId?: string,
  ): Promise<IntegrationJobOutputResponse> {
    return receiveIntegrationJobOutput(this.prisma, { jobId, runnerId, ownerId, body });
  }

  /**
   * §2.2 J-T11 — see `releaseIntegrationJob`. A job somebody asked to stop is not handed back: a
   * QUEUED row with a stop request is never claimed again, so it ends CANCELLED instead, through the
   * result transaction every runner-reported end goes through (J-T12).
   */
  async release(
    jobId: string,
    runnerId: string,
    body: IntegrationJobReleaseRequest,
    ownerId?: string,
  ): Promise<{ answer: IntegrationJobReleaseResponse; after: IntegrationResultAftermath | null }> {
    const released = await releaseIntegrationJob(this.prisma, { jobId, runnerId, ownerId, body });
    if (released.released) {
      // The job goes back to QUEUED, but its subject WAS claimed: LS1's row is owed regardless.
      await ensureLandingSessionAfterClaim(this.prisma, jobId);
      return { answer: { released: true, state: released.state ?? 'QUEUED' }, after: null };
    }
    const applied = await this.applyResult(jobId, runnerId, {
      claimGeneration: body.claimGeneration,
      leaseOwner: body.leaseOwner,
      state: 'CANCELLED',
      ...(released.phase ? { phase: released.phase } : {}),
    }, ownerId);
    return { answer: { released: false, state: applied.answer.state }, after: applied.after };
  }

  /**
   * §2.2 J-T5 to J-T7 — see `applyIntegrationJobResult`, whose transaction this labels.
   *
   * The retry is the ordinary one: everything the decision rests on is re-read inside the closure,
   * so a serialisation conflict is re-decided against the committed world rather than replayed.
   */
  applyResult(
    jobId: string,
    runnerId: string,
    body: IntegrationJobResultRequest,
    ownerId?: string,
  ): Promise<{ answer: IntegrationJobResultResponse; after: IntegrationResultAftermath | null }> {
    return applyIntegrationJobResult(
      this.prisma,
      { jobId, runnerId, ownerId, body },
      this.applyResultRetry(),
    );
  }

  /** §2.2 J-T10 — see `abandonIntegrationJob`. */
  abandon(
    input: Parameters<typeof abandonIntegrationJob>[1],
  ): Promise<{ abandoned: AbandonedIntegrationJob; after: IntegrationResultAftermath | null }> {
    return abandonIntegrationJob(this.prisma, input, this.applyResultRetry());
  }

  /**
   * The retry both doors of the result transaction run under. `abandonIntegrationJob` writes
   * through `applyIntegrationJobResult`, so the operation a retried conflict is attributed to is
   * the same one whether a runner reported the end or the platform decided it.
   */
  private applyResultRetry(): Parameters<typeof withTransactionRetry>[2] {
    return resultTransactionRetry(this.logger);
  }
}

/**
 * The one operation name the result transaction retries under, whichever door wrote the end: a runner's report, the
 * platform's abandon, or the pull request door's landing (docs/design/protected-branch-landing.md §4.2 J-T15).
 */
export function resultTransactionRetry(logger: RetryLogger): Parameters<typeof withTransactionRetry>[2] {
  return loggedRetry(logger, 'integrationJob.applyResult');
}

const logger = new Logger('IntegrationJobRelay');

/** What the heartbeat knows about the process asking for work. */
export interface IntegrationDispatchHeartbeat {
  runnerId: string;
  /** Null for a legacy heartbeat with no process identity: it is handed nothing. */
  leaseOwner: string | null;
  draining: boolean;
  capabilities: string[] | undefined;
}

/** A claim this process holds, joined with what the runner needs to act on it. */
interface HeldClaim {
  id: string;
  /** The account the job belongs to: J12's unknown-push list is that account's own queue. */
  ownerId: string;
  projectId: string;
  kind: string;
  claimGeneration: bigint;
  targetRef: string;
  upstreamRef: string;
  sourceRef: string;
  serialKey: string;
  workDir: string | null;
  remoteName: string;
  refAuthority: string;
  sessionBaseSha: string | null;
  acceptanceCommand: string | null;
  acceptanceExpectedExitCode: number | null;
  acceptanceTimeoutSeconds: number | null;
  cancelRequestedAt: Date | null;
  /** This generation runs no merge check (0393): the account owner approved skipping it. */
  skipMergeCheck: boolean;
  /** A promotion job's frozen source, and the two facts M-S3 compares before it lands. */
  jobSourceSha: string | null;
  promotionId: string | null;
  promotionSourceKind: string | null;
  upstreamShaChecked: string | null;
  mergeTreeSha: string | null;
  /** A landing the project's Automatic setting confirmed (M-T11), bound to the checked tip. */
  confirmedAutomatically: boolean;
  /** The protocol this claim is made under (§2.2 J-T4): `'v2'` or null (legacy). */
  progressProtocol: string | null;
  /** The landing subject this attempt belongs to (§2.9 SQL): what the claim's session row is for. */
  landingId: string | null;
  /** docs/design/protected-branch-landing.md §3: the mode an earlier hand-out of this claim recorded, and what a new
   *  one is decided from. Absent on a row a spec double built, which then lands as before. */
  landVia?: string | null;
  landingRef?: string | null;
  githubRepoId?: bigint | null;
  githubInstallationId?: bigint | null;
  landingSessionId?: string | null;
  openPullRequestHeadSha?: string | null;
  openPullRequestHeadRef?: string | null;
  pullRequestOpen?: boolean | null;
  /** §3 rule 4: the workspace's landing setting. */
  workspaceLandingMode?: string | null;
}

/** The row the claim statement returns: the claim it made, and what the row was before it. */
interface ClaimedRow extends HeldClaim {
  /** The job's state in the statement that claimed it: RUNNING means this claim is a takeover. */
  previousState: string;
}

/**
 * The jobs this heartbeat's process has just claimed (§2.3 J-T2, J-T3), after the claims it already
 * holds and has gone silent on (J-T3a).
 *
 * A claim IS the serialisation: the row moves to RUNNING inside one statement, and the partial unique
 * index over RUNNING rows means the second claimer of a repository-and-target-ref loses at the
 * database rather than by agreement between two runners. Two per beat at most, with distinct serial
 * keys, because a runner that took three would be holding the third's slot while it worked on the
 * first.
 *
 * A COMMITTED CLAIM CAN STILL FAIL TO REACH ITS RUNNER. Its command travels in the answer to the
 * one beat that made it: an answer the runner never reads, or a beat that fails after the claim
 * committed (`unresolvedUnknownPushes` below can throw, and the controller then answers without
 * this beat's jobs), leaves the row RUNNING under a process that is alive, beating and not running
 * it. `claimOne`'s takeover is for ANOTHER process, so on 2026-10-19 that held main's serial slot
 * for 31 hours, until the runner was restarted. So before claiming anything, this hands the process
 * the claims it holds and has not been heard from on, under the claim they were made under —
 * `silentClaimsOf` says which, and why that is safe for a job the runner IS running.
 *
 * A process with no lease owner, a draining one, or one that has not declared `integration-job/v1`
 * is handed nothing — never an error, because those are all ordinary states of a runner and none of
 * them is a failure of the job.
 */
export async function dispatchIntegrationJobs(
  prisma: PrismaService,
  heartbeat: IntegrationDispatchHeartbeat,
  log: Logger = logger,
  openItems?: Pick<ProjectOpenItemService, 'deliverForItems'>,
  /** Whether a GitHub installation granted the pull request permissions (§3 rule 3); absent, none has. */
  pullRequestsGranted?: (installationId: string) => Promise<boolean | null>,
): Promise<IntegrationJobCommand[]> {
  if (!heartbeat.leaseOwner || heartbeat.draining) return [];
  if (!heartbeat.capabilities?.includes(INTEGRATION_JOB_CLAIM)) return [];
  // docs/design/protected-branch-landing.md §3, §9 item 7: how this process's landings may reach a protected branch.
  const landing: LandingHandOut = {
    runnerId: heartbeat.runnerId,
    runnerDeclares: heartbeat.capabilities?.includes(INTEGRATION_PULL_REQUEST_CAPABILITY) === true,
    pushAsMeDeclared: heartbeat.capabilities?.includes(PUSH_AS_ME_CAPABILITY) === true,
    fastCarryDeclared: heartbeat.capabilities?.includes(LANDING_FAST_CARRY_CAPABILITY) === true,
    pullRequestsGranted,
  };

  const commands: IntegrationJobCommand[] = [];
  const taken: string[] = [];
  // §2.2 J-T4: the protocol this process's claims are recorded under. A runner that declared
  // `integration-progress/v2` is handed `reportBeforePush` and reports inside every 30 seconds; any
  // other is a legacy claim and keeps the old shape.
  const progressProtocol = heartbeat.capabilities?.includes(INTEGRATION_PROGRESS_V2)
    ? INTEGRATION_PROGRESS_V2_PROTOCOL
    : null;
  // M-T12: whether this process lands an automatic merge only onto the checked tip. One that has not
  // said so is never handed one — it would check a moved main again and merge it, which the
  // Automatic setting does not authorize.
  const landsAutomatically = heartbeat.capabilities?.includes(PROMOTION_AUTOMATIC_LAND) === true;
  // §10.6: whether this process observes landings. One that has not said so is never handed an
  // OBSERVE_LANDING — it would not know the command — and the job waits QUEUED for one that has.
  const observes = heartbeat.capabilities?.includes(INTEGRATION_OBSERVE_CLAIM) === true;
  // J-T3a: what this process already holds and has not been heard from on, handed to it again
  // before anything new is claimed. It claims nothing — no row is written — so it takes none of
  // this beat's claims, and a failure in it costs that one hand-out and nothing else: the next beat
  // reads the same rows again, and a beat must never stop claiming because a held row cannot be
  // handed out.
  const silent = await silentClaimsOf(prisma, heartbeat.runnerId, heartbeat.leaseOwner)
    .catch((error) => {
      log.warn(`integration jobs held by this process not read again: ${error?.message ?? error}`);
      return [] as HeldClaim[];
    });
  for (const row of silent) {
    taken.push(row.serialKey);
    const command = await handOut(prisma, row, heartbeat.leaseOwner, landsAutomatically, observes, log, openItems,
      { ...landing, again: true })
      .catch((error) => {
        log.warn(`integration job ${row.id} not handed again this beat: ${error?.message ?? error}`);
        return null;
      });
    if (!command) continue;
    log.log(`integration job ${row.id} handed again to the process holding claim ${row.claimGeneration}: `
      + 'it has not reported for longer than the lease');
    commands.push(command);
  }
  // J-T3a for an observation: it names no session, so `silentClaimsOf` cannot find its checkout; the
  // same rule over its own read, the checkout chosen again as the claim chose it.
  const silentObservations = observes
    ? await silentObservationClaimsOf(prisma, heartbeat.runnerId, heartbeat.leaseOwner).catch((error) => {
      log.warn(`observations held by this process not read again: ${error?.message ?? error}`);
      return [] as ObservationClaim[];
    })
    : [];
  for (const row of silentObservations) {
    taken.push(row.serialKey);
    const command = await handOutObservation(prisma, row, heartbeat.leaseOwner).catch((error) => {
      log.warn(`observation ${row.id} not handed again this beat: ${error?.message ?? error}`);
      return null;
    });
    if (!command) continue;
    log.log(`observation ${row.id} handed again to the process holding claim ${row.claimGeneration}: `
      + 'it has not reported for longer than the lease');
    commands.push(command);
  }
  // Resolved once, on the first claim of a beat that has one: the claim's timeline line names the
  // runner, and a beat that is handed nothing must not pay for a read it will not use.
  const leaseOwner = heartbeat.leaseOwner;
  let runnerName: string | null | undefined;
  const resolveRunnerName = async () => {
    if (runnerName === undefined) {
      runnerName = await prisma.runner
        .findFirst({ where: { id: heartbeat.runnerId }, select: { name: true } })
        .then((runner) => runner?.name ?? null)
        .catch(() => null);
    }
    return runnerName ?? null;
  };
  const runsSandboxSteps = heartbeat.capabilities?.includes(LANDING_STEP_SANDBOX_CAPABILITY) === true;
  const mountsSandboxSteps = heartbeat.capabilities?.includes(LANDING_STEP_SANDBOX_MOUNT_CAPABILITY) === true;
  const runsSandboxKinds = heartbeat.capabilities?.includes(LANDING_STEP_SANDBOX_KINDS_CAPABILITY) === true;
  const waiting = await promotionsWaitingForHold(prisma);
  const tryClaimWork = (lane: ClaimLane) =>
    claimOne(prisma, heartbeat.runnerId, leaseOwner, taken, landsAutomatically,
      progressProtocol, runsSandboxSteps, mountsSandboxSteps, lane, runsSandboxKinds, waiting)
      .catch((error) => {
        // A lost race against another runner's claim surfaces as the partial unique index. It is
        // the index doing its job, not an incident: the next beat looks again.
        log.warn(`integration job claim failed: ${error?.message ?? error}`);
        return null;
      });
  const finishWorkClaim = async (row: ClaimedRow) => {
    taken.push(row.serialKey);
    // §2.9 LS2: the claim and the takeover are the two facts written AFTER the claim statement
    // commits, in an independent transaction, backfilled from what that statement already decided.
    // A failure here costs the timeline one line (the reader derives the current claim from the job
    // row) and never the claim itself.
    await backfillClaimEvent(prisma, row, heartbeat, await resolveRunnerName(), log);
    const command = await handOut(prisma, row, leaseOwner, landsAutomatically, observes, log, openItems,
      { ...landing, again: false });
    if (command) commands.push(command);
  };
  const finishObservationClaim = async (observed: ObservationClaim) => {
    taken.push(observed.serialKey);
    await backfillClaimEvent(prisma, observed, heartbeat, await resolveRunnerName(), log);
    const command = await handOutObservation(prisma, observed, leaseOwner).catch((error) => {
      // The claim stands; J-T3a hands it to this process again once its lease has run out.
      log.warn(`observation ${observed.id} not handed out this beat: ${error?.message ?? error}`);
      return null;
    });
    if (command) commands.push(command);
  };

  // Phase 0a: prioritize fast-lane git control jobs ahead of heavy normal jobs (`LANDING_STEP_SHELL`,
  // legacy check/land kinds). When this runner observes (`OBSERVE_LANDING`, which is sessionless and
  // claimed by `claimObservation`), drain fast-lane work-queue jobs first, then `OBSERVE_LANDING`,
  // and only then normal/heavy work-queue jobs — all while respecting the separate fast-lane (+2)
  // and normal concurrency pools.
  let fastLaneWorkExhausted = false;
  let observationExhausted = !observes;
  for (let i = 0; i < INTEGRATION_JOBS_PER_HEARTBEAT; i += 1) {
    if (!observes) {
      const row = await tryClaimWork('ALL');
      if (!row) break;
      await finishWorkClaim(row);
      continue;
    }
    if (!fastLaneWorkExhausted) {
      const fastRow = await tryClaimWork('FAST_LANE');
      if (fastRow) {
        await finishWorkClaim(fastRow);
        continue;
      }
      fastLaneWorkExhausted = true;
    }
    if (!observationExhausted) {
      // An observation names no session — the checkout is any of the owner's on this runner that
      // reaches the repository (§10.6) — and shares the runner's +2 fast-lane pool.
      const observed = await claimObservation(prisma, heartbeat.runnerId, heartbeat.leaseOwner, taken, progressProtocol)
        .catch((error) => {
          log.warn(`observation claim failed: ${error?.message ?? error}`);
          return null;
        });
      if (observed) {
        await finishObservationClaim(observed);
        continue;
      }
      observationExhausted = true;
    }
    const normalRow = await tryClaimWork('NORMAL');
    if (!normalRow) break;
    await finishWorkClaim(normalRow);
  }
  return commands;
}

/**
 * The LAND_PROMOTION jobs that wait for a held branch (docs/design/parallel-landing-queue.md §3.12.2): every queued one,
 * or the claimed one asked about. A hold that cannot be read holds nothing back.
 */
async function promotionsWaitingForHold(prisma: PrismaService, claimedJobId?: string): Promise<string[]> {
  if (!landingHoldsInUse()) return [];
  try {
    const jobs = await prisma.$queryRaw<Array<{ id: string; ownerId: string; targetRef: string; repoUrl: string }>>(Prisma.sql`
      SELECT j."id", j."owner_id" AS "ownerId", j."target_ref" AS "targetRef", cb."canonical_repo_url" AS "repoUrl"
        FROM "project_integration_job" j
        JOIN "project_codebase" cb ON cb."id" = j."codebase_id"
       WHERE j."kind" = 'LAND_PROMOTION' AND j."cancel_requested_at" IS NULL
         AND ${claimedJobId ? Prisma.sql`j."id" = ${claimedJobId}::uuid` : Prisma.sql`j."state" = 'QUEUED'`}
         AND EXISTS (SELECT 1 FROM "landing_hold" hold
                      WHERE hold."owner_id" = j."owner_id" AND hold."state" IN ('TAKING', 'HELD', 'DRAINING'))`);
    const waiting: string[] = [];
    for (const { id, ownerId, repoUrl, targetRef } of jobs) {
      if (await mustWaitFor(prisma, { ownerId, repoUrl, branch: targetRef, kind: 'LAND_PROMOTION', id })) waiting.push(id);
    }
    return waiting;
  } catch (error) {
    logger.warn(`landing holds not read, so no LAND_PROMOTION waits: ${(error as Error)?.message ?? error}`);
    return [];
  }
}

/**
 * What a claim this process holds is handed out as, or null when it was ended here instead: right
 * after the claim statement committed (J-T2, J-T3), or again, for a claim the process has gone
 * silent on (J-T3a). The steps are the same either way, because handing a claim out again is its
 * own hand-out happening late — the authorization read once more, the repairs it is owed listed
 * afresh.
 */
async function handOut(
  prisma: PrismaService,
  row: HeldClaim,
  leaseOwner: string,
  landsAutomatically: boolean,
  /** Whether this process declared integration-observe/v1, and so takes a TASK_BRANCH check by its commit. */
  observes: boolean,
  log: Logger,
  openItems?: Pick<ProjectOpenItemService, 'deliverForItems'>,
  landing?: LandingHandOut & { again: boolean },
): Promise<IntegrationJobCommand | null> {
  // Asked once more now that the claim is committed: a hold being taken looks for claims, so one of the two sees the other.
  if (row.kind === 'LAND_PROMOTION' && landing && (await promotionsWaitingForHold(prisma, row.id)).length > 0) {
    await releaseIntegrationJob(prisma, {
      jobId: row.id, runnerId: landing.runnerId, body: { leaseOwner, claimGeneration: row.claimGeneration.toString() },
    });
    log.log(`integration job ${row.id} given back: its target branch is held`);
    return null;
  }
  // §2.9 LS1's compensation point: the claim is committed, so the subject's session row is owed
  // — at the latest before this command is handed out. Only a claimed subject can reach here; a
  // candidate superseded while QUEUED never does. A failure does not cost the runner its command
  // (the row is a record of the claim, not part of it) and the next progress/result compensates.
  await ensureLandingSessionAfterClaim(prisma, row.id);
  if (!row.workDir) {
    // Nothing to work in. Ended here rather than handed over, so it opens an item instead of
    // being redelivered every 30 seconds to a runner that cannot act on it — and the item is
    // handed on from here too, because this beat is the only door that knows it was opened.
    const after = await finishUnworkable(prisma, row.id, leaseOwner, row.claimGeneration);
    if (after && after.openItemIds.length > 0) {
      await openItems?.deliverForItems(after.openItemIds);
    }
    return null;
  }
  if (row.confirmedAutomatically && row.promotionId) {
    // M-T11 read again at the last moment the platform decides anything: the owner may have
    // paused the project since the check. A landing the rule no longer covers is ended here as
    // the owner's card (M-T12) instead of going out on a yes that was withdrawn — and one whose
    // authorization cannot be read at all is not sent either.
    const refusal = await automaticLandingRefusal(prisma, row.promotionId, landsAutomatically)
      .catch((error) => `the authorization could not be read: ${error?.message ?? error}`);
    if (refusal) {
      log.log(`automatic landing ${row.id} handed back to the owner: ${refusal}`);
      const after = await finishHandedBack(prisma, row.id, leaseOwner, row.claimGeneration);
      if (after && after.openItemIds.length > 0) {
        await openItems?.deliverForItems(after.openItemIds);
      }
      return null;
    }
  }
  // Agent-First Landing §7.1: defense-in-depth re-assertion of land_tree authority & J2 invariants
  // before handing a LAND_CANDIDATE job out to a runner (e.g., if owner edited the policy bumping
  // policyRevision after candidate entered LANDING).
  if (row.kind === 'LAND_CANDIDATE') {
    const refusal = await landCandidateHandOutRefusal(prisma, row);
    if (refusal) {
      log.warn(`LAND_CANDIDATE job ${row.id} refused at hand-out: ${refusal}`);
      await prisma.projectIntegrationJob.updateMany({
        where: { id: row.id, state: 'RUNNING', claimGeneration: row.claimGeneration },
        data: {
          state: 'ERROR',
          errorCode: 'LAND_TREE_AUTHORITY_REFUSED',
          errorDetail: { message: refusal } as unknown as Prisma.InputJsonValue,
          finishedAt: new Date(),
        },
      });
      return null;
    }
  }
  // J12's receipt repair: the earlier landings on this serial key whose push outcome nobody could
  // read, so this job's fetch can check whether they landed after all. Not a check's business —
  // a CHECK_PROMOTION, PREPARE_CANDIDATE, or LANDING_STEP_SHELL never pushes to the target ref.
  const unknownPushes =
    row.kind === 'CHECK_PROMOTION'
    || row.kind === 'PREPARE_CANDIDATE'
    || row.kind === 'LANDING_STEP_SHELL'
      ? []
      : await unresolvedUnknownPushes(prisma, row);
  // Agent-First Landing §7.1: populate candidate-specific command fields for PREPARE_CANDIDATE,
  // LANDING_STEP_SHELL, and LAND_CANDIDATE.
  const candidateFields = isCandidateJobKind(row.kind)
    ? await readCandidateCommandFields(prisma, row, landing?.fastCarryDeclared === true)
    : {};
  // §10.5 O-L5: a runner that declared integration-observe/v1 reads a TASK_BRANCH source that names
  // its commit as that commit, out of its own object store. One that has not is handed the check as it
  // always was — no commit, so it fetches the branch and resolves it (0293) — and the landing in
  // today's shape, which already named the commit the owner confirmed.
  const taskBranchCheck = row.kind === 'CHECK_PROMOTION' && row.promotionSourceKind === 'TASK_BRANCH';
  if (taskBranchCheck && observes && !row.jobSourceSha) {
    log.warn(`promotion check ${row.id} names no delivered commit: it is checked by its branch ${row.sourceRef}`);
  }
  const sourceSha = taskBranchCheck && !observes ? null : row.jobSourceSha;
  // docs/design/protected-branch-landing.md §3: how a landing reaches its target, decided now and fixed on the attempt.
  const mode = landing && isLandingTargetPushKind(row.kind)
    ? await landingModeAtHandOut(prisma, row, landing, log, { requireGithubPr: candidateFields.requireGithubPr === true })
    : null;
  return {
    jobId: row.id,
    kind: row.kind as IntegrationJobCommand['kind'],
    claimGeneration: row.claimGeneration.toString(),
    leaseOwner,
    workDir: row.workDir,
    remoteName: row.remoteName,
    refAuthority: row.refAuthority as 'REMOTE' | 'RUNNER_LOCAL',
    targetRef: row.targetRef,
    upstreamRef: row.upstreamRef,
    sourceRef: row.sourceRef,
    ...(row.sessionBaseSha ? { sessionBaseSha: row.sessionBaseSha } : {}),
    // A promotion names the exact commit the owner is being asked about, so the runner works from
    // that rather than from wherever the branch has got to since (§3.4 M-S1). A TASK_BRANCH
    // candidate no delivered commit names, and any for a runner from before O-L5, resolves the ref
    // itself (0293).
    ...(sourceSha ? { sourceSha } : {}),
    ...(row.promotionSourceKind
      ? { promotionSourceKind: row.promotionSourceKind as 'PROJECT_BRANCH' | 'TASK_BRANCH' }
      : {}),
    ...(row.upstreamShaChecked ? { upstreamShaChecked: row.upstreamShaChecked } : {}),
    ...(row.mergeTreeSha ? { mergeTreeSha: row.mergeTreeSha } : {}),
    ...(row.confirmedAutomatically ? { automatic: true } : {}),
    checks: isCandidateJobKind(row.kind) || row.kind === 'STAGE_TASK' ? [] : checksFor(row),
    cancelRequested: row.cancelRequestedAt != null,
    ...(unknownPushes.length > 0 ? { unknownPushes } : {}),
    // §2.2 J-T4: only a v2 claim is asked to report PUSH synchronously and wait for the answer.
    ...(row.progressProtocol === INTEGRATION_PROGRESS_V2_PROTOCOL ? { reportBeforePush: true as const } : {}),
    // §9 item 7: the mode travels only to a runner that declared it can act on it.
    ...(mode && landing ? landingCommandFields(mode, landing.runnerDeclares) : {}),
    ...candidateFields,
  };
}

/**
 * Defense-in-depth `land_tree` authority & J2 check before handing a `LAND_CANDIDATE` job out to a
 * runner (§7.1, §9.3). Returns a refusal reason string if any invariant is no longer satisfied.
 */
async function landCandidateHandOutRefusal(
  prisma: PrismaService,
  row: Pick<HeldClaim, 'id' | 'landingId' | 'confirmedAutomatically'>,
): Promise<string | null> {
  if (!row.landingId) return 'LAND_CANDIDATE job has no landingId';
  const candidate = await prisma.projectLandingCandidate.findFirst({
    where: { landingId: row.landingId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      projectId: true,
      state: true,
      policyRevision: true,
      candidateCommitSha: true,
      candidateTreeSha: true,
      gateVerdict: true,
    },
  });
  if (!candidate) return 'landing candidate not found';
  if (candidate.state !== 'LANDING') return `candidate state is ${candidate.state}, not LANDING`;
  const [policy, plan, steps] = await Promise.all([
    prisma.projectLandingPolicy.findUnique({
      where: { projectId: candidate.projectId },
      select: { confirmedAt: true, policyRevision: true, authority: true },
    }),
    prisma.projectLandingPlan.findUnique({
      where: { candidateId: candidate.id },
      select: { candidateTreeSha: true, requiresOwnerNote: true },
    }),
    prisma.projectLandingPlanStep.findMany({
      where: { candidateId: candidate.id },
      select: { id: true, name: true, status: true },
    }),
  ]);
  try {
    assertLandTreePreconditions({
      candidate,
      policy,
      plan,
      steps,
      // Candidate already passed either AUTOMATIC or owner /approve to enter LANDING;
      // re-assert policy confirmation, policyRevision, J2 candidateTreeSha, step receipts,
      // and PASS verdict at hand-out.
      mode: {
        kind: 'OWNER_APPROVE',
        candidateTreeSha: candidate.candidateTreeSha ?? '',
        policyRevision: candidate.policyRevision,
      },
    });
    return null;
  } catch (error) {
    return (error as Error)?.message ?? 'land_tree authority preconditions not satisfied';
  }
}

/** Populate typed candidate command fields for PREPARE_CANDIDATE, LANDING_STEP_SHELL, and LAND_CANDIDATE (§7.1). */
async function readCandidateCommandFields(
  prisma: PrismaService,
  row: { id: string; kind: string; landingId?: string | null },
  fastCarryDeclared: boolean,
): Promise<Partial<IntegrationJobCommand>> {
  if (!row.landingId) return {};
  const candidate = await prisma.projectLandingCandidate.findFirst({
    where: { landingId: row.landingId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      projectId: true,
      ownerId: true,
      codebaseId: true,
      candidateRef: true,
      sourceCommits: true,
      baseSha: true,
      candidateCommitSha: true,
      candidateTreeSha: true,
      needsOwnerReason: true,
      fastCarried: true,
      queuedBy: true,
      policyRevision: true,
      candidatePatchDigest: true,
      approvedPatchDigest: true,
      approvedPolicyRevision: true,
      approvedAt: true,
      approvedNeedsOwnerReason: true,
    },
  });
  if (!candidate) return {};
  const out: Partial<IntegrationJobCommand> = {
    candidateId: candidate.id,
    ...(candidate.candidateRef ? { candidateRef: candidate.candidateRef } : {}),
  };
  if (row.kind === 'PREPARE_CANDIDATE' && Array.isArray(candidate.sourceCommits)) {
    out.candidateSourceCommits = candidate.sourceCommits as IntegrationJobCommand['candidateSourceCommits'];
  }
  if (row.kind === 'PREPARE_CANDIDATE') {
    // Holding refs of this codebase's candidates that settled without landing (migration 2308).
    const retired = await retiredCandidateRefsFor(prisma, {
      ownerId: candidate.ownerId,
      codebaseId: candidate.codebaseId,
      excludeCandidateId: candidate.id,
    });
    if (retired.length > 0) out.retiredCandidateRefs = retired;
  }
  if (row.kind === 'LANDING_STEP_SHELL' || row.kind === 'LAND_CANDIDATE') {
    if (candidate.candidateCommitSha) out.candidateCommitSha = candidate.candidateCommitSha;
    if (candidate.candidateTreeSha) out.candidateTreeSha = candidate.candidateTreeSha;
  }
  if (row.kind === 'LANDING_STEP_SHELL') {
    // §3.1: a step whose command fails is run again on the base's tree under the candidate HEAD.
    if (candidate.baseSha) out.baselineSha = candidate.baseSha;
    const step = await prisma.projectLandingPlanStep.findFirst({
      where: { integrationJobId: row.id },
      select: { id: true, name: true, spec: true },
    });
    if (step) {
      out.planStepId = step.id;
      const spec = (step.spec ?? {}) as {
        command?: string;
        cwd?: string;
        expectedExitCode?: number;
        timeoutSeconds?: number;
        sandbox?: ShellStepSandboxSpec | null;
      };
      if (typeof spec.command === 'string') {
        out.shellStep = {
          name: step.name,
          command: spec.command,
          ...(typeof spec.cwd === 'string' ? { cwd: spec.cwd } : {}),
          ...(typeof spec.expectedExitCode === 'number' ? { expectedExitCode: spec.expectedExitCode } : {}),
          ...(typeof spec.timeoutSeconds === 'number' ? { timeoutSeconds: spec.timeoutSeconds } : {}),
          ...(spec.sandbox && typeof spec.sandbox === 'object' ? { sandbox: spec.sandbox } : {}),
        };
      }
    }
  }
  if (row.kind === 'LAND_CANDIDATE') {
    const policy = await prisma.projectLandingPolicy.findUnique({
      where: { projectId: candidate.projectId },
      select: { hardGuardrails: true },
    });
    const guardrails = Array.isArray(policy?.hardGuardrails) ? policy.hardGuardrails : [];
    const requireGithubPr = guardrails.some(
      (g) => g && typeof g === 'object' && (g as { kind?: unknown }).kind === 'REQUIRE_GITHUB_PR',
    );
    if (requireGithubPr) out.requireGithubPr = true;
    // docs/design/parallel-landing-queue.md §3.9: a target that moved past this base may be carried onto, instead of
    // sending the candidate through its checks again.
    const offer = fastCarryDeclared
      ? fastCarryOffer(candidate, await prisma.projectLandingPlan.findUnique({
        where: { candidateId: candidate.id },
        select: { scopeWidenedToAll: true },
      }))
      : null;
    if (offer) out.fastCarry = offer;
  }
  return out;
}

/** What a hand-out knows about the process it hands to, for §3. */
interface LandingHandOut {
  runnerId: string;
  /** The process declared `integration-pull-request/v1`. */
  runnerDeclares: boolean;
  /** The process declared `push-as-me/v1`: it asks for the owner's token at the push boundary (§5.2). */
  pushAsMeDeclared?: boolean;
  /** The process declared `landing-fast-carry/v1`: it can carry a checked candidate onto a target that moved. */
  fastCarryDeclared?: boolean;
  pullRequestsGranted?: (installationId: string) => Promise<boolean | null>;
}

/**
 * §3 at the hand-out (docs/design/protected-branch-landing.md): the mode this claim lands by, written on the job before
 * the command goes out — `land_via` is the record the result is judged against (J-T14). A claim handed out again under
 * the same generation (J-T3a) keeps the mode its first hand-out recorded; a new claim decides again. A failure to read
 * the installation's grant decides PUSH, which is how every landing went before; so does a mode that could not be
 * recorded. A process without the capability is handed nothing new and nothing is written: NULL is PUSH.
 */
async function landingModeAtHandOut(
  prisma: PrismaService,
  row: HeldClaim,
  landing: LandingHandOut & { again: boolean },
  log: Logger,
  options: { requireGithubPr?: boolean } = {},
): Promise<LandingMode> {
  if (!landing.runnerDeclares) return { landVia: 'PUSH', rule: 'RUNNER_OUTDATED' };
  if (landing.again && row.landVia) {
    return {
      landVia: row.landVia as LandingMode['landVia'],
      rule: row.pullRequestOpen ? 'OPEN_PULL_REQUEST' : 'DEFAULT',
      ...(row.landingRef ? { landingRef: row.landingRef } : {}),
      ...(row.pullRequestOpen && row.openPullRequestHeadSha ? { landingRefSha: row.openPullRequestHeadSha } : {}),
      ...(row.pullRequestOpen ? { pullRequestOpen: true as const } : {}),
    };
  }
  const installationId = row.githubInstallationId != null ? row.githubInstallationId.toString() : null;
  const granted = installationId && landing.runnerDeclares && landing.pullRequestsGranted
    ? await landing.pullRequestsGranted(installationId).catch(() => null)
    : null;
  const mode = landingModeOf({
    targetRef: row.targetRef,
    githubRepoId: row.githubRepoId ?? null,
    githubInstallationId: row.githubInstallationId ?? null,
    runnerDeclares: landing.runnerDeclares,
    permissionsGranted: granted,
    landingKey: row.landingSessionId ?? null,
    openPullRequest: row.openPullRequestHeadRef
      ? { headSha: row.openPullRequestHeadSha ?? null, headRef: row.openPullRequestHeadRef }
      : null,
    requireGithubPr: options.requireGithubPr === true,
    // §3 rule 4 and §5.2: the owner's token is answered only after a v2 claim's synchronous PUSH report, so a legacy
    // claim never lands as the owner.
    pushAsMe: landing.pushAsMeDeclared === true
      && row.progressProtocol === INTEGRATION_PROGRESS_V2_PROTOCOL
      && row.workspaceLandingMode === 'PUSH_AS_ME'
      && await canPushAsMe(prisma, row.ownerId, { projectId: row.projectId }, landing.runnerId),
  });
  const recorded = await prisma.projectIntegrationJob.updateMany({
    where: { id: row.id, state: 'RUNNING', claimGeneration: row.claimGeneration },
    data: { landVia: mode.landVia, landingRef: mode.landingRef ?? null },
  }).then((written) => written.count === 1).catch((error) => {
    log.warn(`integration job ${row.id}'s landing mode not recorded: ${error?.message ?? error}`);
    return false;
  });
  return recorded ? mode : { landVia: 'PUSH', rule: mode.rule };
}

/**
 * The landings on one serial key whose push outcome nobody could read and that have no receipt yet
 * (J12): what the next landing is handed so its fetch can check them.
 *
 * Only rows carrying a `tested_sha` are listed. A legacy claim that died before its synchronous
 * PUSH report left nothing to check, and "cannot tell" is not an answer to give. A receipt is
 * recognised by the job id its detail names — the repair is written against the unknown job, which
 * the terminal guard keeps from ever being rewritten itself (J4) — so a repaired one is not offered
 * again. A LAND_CANDIDATE may carry no task to write a receipt for, so its repair is also a line on
 * that job's own timeline, and either one answers it.
 */
async function unresolvedUnknownPushes(
  prisma: PrismaService,
  row: { ownerId: string; serialKey: string },
): Promise<IntegrationUnknownPush[]> {
  return prisma.$queryRaw<IntegrationUnknownPush[]>(Prisma.sql`
    SELECT j."id" AS "jobId", j."tested_sha" AS "testedSha"
      FROM "project_integration_job" j
     WHERE j."owner_id" = ${row.ownerId}::uuid
       AND j."serial_key" = ${row.serialKey}
       AND j."state" = 'ERROR'
       AND j."error_code" = 'PUSH_OUTCOME_UNKNOWN'
       AND j."tested_sha" IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM "session_merge_receipt" r
          WHERE r."owner_id" = j."owner_id"
            AND r."detail"->>'integrationJobId' = j."id"::text)
       AND NOT EXISTS (
         SELECT 1 FROM "project_integration_job_event" e
          WHERE e."job_id" = j."id" AND e."key" = ${RECOVERED_PUSH_EVENT_KEY})
     ORDER BY j."finished_at" ASC NULLS LAST, j."id"
     LIMIT 20`);
}

/**
 * Claim the oldest queued job this runner can work on, or take over one whose claimer stopped
 * heartbeating (J-T3).
 *
 * The two are one statement because they are one decision — "which row becomes this process's" —
 * and because splitting them opens a window in which the takeover and the claim each see the other's
 * slot as free.
 *
 * A SILENT CLAIM OF THIS SAME PROCESS IS NOT TAKEN OVER HERE (`claim_lease_owner IS DISTINCT FROM`
 * below). The takeover is for a claim whose process is gone: its new generation is what fences the
 * old process's reports off. The process asking is not gone — it is beating — and the runner tells
 * the jobs it runs apart by job id alone (`runloop.go`'s `integratingNow`), so a new generation
 * handed to a process that IS running the job would be skipped while the running job's next report
 * was refused STALE_CLAIM. Such a claim is handed to its process again under the generation it was
 * made under, by `silentClaimsOf` (J-T3a), and this statement leaves it alone.
 *
 * WHERE IT RUNS (docs/design/parallel-landing-queue.md §3.4): in its source session's own checkout, on
 * that session's runner — or, for PREPARE_CANDIDATE and LAND_CANDIDATE on a REMOTE codebase, in any
 * ready checkout of the repository on any runner that takes the job (`jobCheckoutSql`, `jobRunnersSql`). The source
 * session's own runner goes first while it would take the job now, for SOURCE_RUNNER_FIRST_MS, and a
 * silent claim of either kind may be taken over from another runner. The checkout it was claimed for is
 * written on the row (`claimed_work_dir`), so the claim handed out again (J-T3a) runs in the same one while
 * the runner has it.
 *
 * WHAT IT LOCKS IS THE JOB ROW, AND NOTHING ELSE (`FOR UPDATE OF c`). The candidate joins the job to
 * its source session and the checkouts that may run it to decide WHAT may be claimed, but those rows are
 * read for their committed values and are not held: a job gate must not wait on a session lock, and
 * with SKIP LOCKED it would otherwise SKIP a claimable job merely because that session happened to
 * be written at that instant. The judgement those rows feed — J-T1e, "the task's work has stopped
 * moving" — does not become weaker: this is an optimisation that keeps the queue honest, and the
 * authority is the result gate (`landingJudgedTooEarly`), which re-reads the sessions against the
 * claim's own instant before any too-early answer is written down. A session written in between
 * therefore costs a claim that answers too early, not a wrong answer.
 *
 * A STOP REQUESTED ON A RUNNING JOB DOES NOT PREVENT THE TAKEOVER: the new claim's command carries
 * `cancelRequested`, and the runner reports CANCELLED before doing any work. Refusing it would leave
 * the row held by a dead runner with nobody able to end it (J-T3, J-T12). The QUEUED branch is the
 * only one that filters on `cancel_requested_at`, because J-T8 ends such rows in the transaction
 * that asks; any left are rows written before that rule, which the migration backfills.
 */
type ClaimLane = 'ALL' | 'FAST_LANE' | 'NORMAL';

async function claimOne(
  prisma: PrismaService,
  runnerId: string,
  leaseOwner: string,
  alreadyTaken: string[],
  landsAutomatically: boolean,
  progressProtocol: string | null,
  /**
   * The process declared LANDING_STEP_SANDBOX_CAPABILITY: it may be handed a sandboxed SHELL step (§6.4.1), and
   * another runner's candidate job (CANDIDATE_JOBS_CAPABILITY).
   */
  runsSandboxSteps = false,
  /** The process declared LANDING_STEP_SANDBOX_MOUNT_CAPABILITY: it may be handed one whose tree is a mount. */
  mountsSandboxSteps = false,
  /** Restrict claiming to fast-lane kinds, normal/heavy kinds, or both (fast-lane prioritized first). */
  lane: ClaimLane = 'ALL',
  /** The process declared LANDING_STEP_SANDBOX_KINDS_CAPABILITY: it may be handed a macOS or Windows one. */
  runsSandboxKinds = false,
  /** The queued jobs that wait for a held branch (`promotionsWaitingForHold`). */
  waiting: string[] = [],
): Promise<ClaimedRow | null> {
  const staleBefore = new Date(Date.now() - INTEGRATION_CLAIM_STALE_MS);
  const fastLaneKinds: string[] = [...FAST_LANE_INTEGRATION_JOB_KINDS];
  const rows = await prisma.$queryRaw<ClaimedRow[]>(Prisma.sql`
    WITH candidate AS (
      SELECT c."id", c."state", c."codebase_id" AS "codebaseId", c."session_id" AS "sessionId",
             ${jobWorkspaceIdSql('c', 's')} AS "workspaceId", checkout."workDir"
        FROM "project_integration_job" c
        JOIN "project_codebase" cb ON cb."id" = c."codebase_id"
        LEFT JOIN "session" s ON s."id" = c."session_id"
       CROSS JOIN LATERAL ${jobCheckoutSql(Prisma.sql`${runnerId}::uuid`, 'c', 'cb', 's')} checkout
       WHERE (checkout."own"
              OR (${runsSandboxSteps}::boolean
                  AND NOT (c."created_at" > now() - (${SOURCE_RUNNER_FIRST_MS}::int * interval '1 millisecond')
                           AND ${sourceRunnerFreeSql('s')})))
         -- A member's own runner lands their work for the team, and other members' once it is open (added-runner.ts).
         AND ${runnerId}::uuid IN ${jobRunnersSql('c', 's')}
         AND NOT (c."serial_key" = ANY(${alreadyTaken}::text[]))
         AND NOT (c."id" = ANY(${waiting}::uuid[]))
         -- J-T1a / §2.6 / §3.4: a job whose subject is work is not judged while that work can still
         -- move. The runner commits a worktree when it FINISHES the session (SR13), so a branch
         -- handed to the line during that session is a branch that carries nothing yet: a landing
         -- can only answer ALREADY_LANDED about it, that answer is terminal by design, and the
         -- commit arrives afterwards with no route at all. The job stays QUEUED instead, and the
         -- first heartbeat after the session ends is handed it. landingWorkHasSettled is the same
         -- rule in TypeScript (projects/project-integration-job.ts), and the two are read together.
         --
         -- TWO KINDS, AND WHY THE SECOND ONE HAD TO BE ADDED. A LAND_TASK names its task. A
         -- CHECK_PROMOTION does not — a candidate's subject is a branch, which is why its row names
         -- no task on purpose (0293) — so the task is the one the job's own session belongs to, and
         -- for a TASK_BRANCH candidate that session is the work session the DONE froze. That check
         -- is the thing that resolves the branch's tip and freezes it as the commit the owner is
         -- about to be asked to merge (M-S1), so judging it while the task can still commit hands
         -- the owner a tip the work then moves past: the same race, one level up, and the check is
         -- the only thing that ever looks at that branch again. A PROJECT_BRANCH candidate's source
         -- is named by the platform before its check runs, so this holds it for no reason — it is
         -- the same question about the same work, and the answer costs it one heartbeat. A
         -- LAND_PROMOTION is deliberately out: the owner confirmed a NAMED commit, and a named
         -- commit does not change while a session runs.
         AND (c."kind" NOT IN ('LAND_TASK', 'STAGE_TASK', 'CHECK_PROMOTION') OR NOT EXISTS (
              SELECT 1 FROM "session" w
                JOIN "session" jw ON jw."id" = c."session_id"
               WHERE w."task_id" = COALESCE(c."task_id", jw."task_id")
                 AND w."starts_task_work" = true
                 AND w."deleted_at" IS NULL
                 AND w."finished_at" IS NULL))
         -- M-T12: a landing the Automatic setting confirmed goes only to a process that lands it
         -- onto the checked tip or not at all. Left queued otherwise, where the owner's Cancel
         -- still reaches it (M-T10), rather than handed to one that would re-check a moved main
         -- and merge it.
         AND (NOT c."confirmed_automatically" OR ${landsAutomatically}::boolean)
         -- agent-first-landing.md §6.4.1: a SHELL step the plan put in a sandbox goes only to a process that runs it
         -- there. An older runner would ignore the field and run the candidate's command on its host; left queued,
         -- the step waits for a runner that has been updated (or the candidate's cancel reaches it).
         AND (c."kind" <> 'LANDING_STEP_SHELL' OR ${runsSandboxSteps}::boolean OR NOT EXISTS (
              SELECT 1 FROM "project_landing_plan_step" ps
               WHERE ps."integration_job_id" = c."id"
                 AND ps."spec" -> 'sandbox' IS NOT NULL))
         -- And one whose tree the plan chose to mount (tree "mount") goes only to a process that serves the mount: a
         -- runner with the first capability alone would copy the tree in, which the plan did not choose.
         AND (c."kind" <> 'LANDING_STEP_SHELL' OR ${mountsSandboxSteps}::boolean OR NOT EXISTS (
              SELECT 1 FROM "project_landing_plan_step" ps
               WHERE ps."integration_job_id" = c."id"
                 AND ps."spec" -> 'sandbox' ->> 'tree' = 'mount'))
         -- And a macOS or Windows one only to a process that knows the kind: an older runner would treat it as Linux.
         AND (c."kind" <> 'LANDING_STEP_SHELL' OR ${runsSandboxKinds}::boolean OR NOT EXISTS (
              SELECT 1 FROM "project_landing_plan_step" ps
               WHERE ps."integration_job_id" = c."id"
                 AND ps."spec" -> 'sandbox' ->> 'kind' IS NOT NULL))
         -- M2: while the item about an unresolved absorb of the upstream is still open, no later
         -- landing on that same repository-and-ref is claimed. The conflict is not one task's — it
         -- is the branch's relationship with the upstream, so the NEXT landing would hit exactly the
         -- same paths and open exactly the same card, once per queued task. The item is the retry
         -- mechanism (J5): when the coordinator has dealt with it and the item closes, the queue
         -- moves again on its own.
         --
         -- Except the conflicted task's own later landings. Sending that task back is how a merge
         -- commit absorbing the upstream reaches its source branch (§3.1 M3), and held here, its
         -- next landing would wait on the item it is there to close. The claim cannot read git, so
         -- only the task is decided here; whether the source carries the absorb is J-S2's call on
         -- the runner. With both tips in it, the source lands by J-S4 MERGE and that landing closes
         -- the item. Without them, it meets the same conflict and opens another item, and every
         -- other task's landing waits as before.
         --
         -- And except the landings of a task filed to fix that item (fixes_open_item_id). That is
         -- the other way the absorb reaches the line, and the one task_create documents: a separate
         -- task whose source branch is the merge commit. Held here, it would wait on the item it
         -- exists to close, and the line would never move again. Only that item is passed over: a
         -- fix for any other item, and every other landing, is held as before. Its landing does
         -- not close the item, because the item is also the record that the conflicted task's own
         -- work is not on the line, and whether the fix carried it is not something the server can
         -- read; the landing hands the item back to the coordinator instead (X-D4 (5),
         -- rearmItemFixedBy). Without both tips, it meets the same conflict and opens an item of
         -- its own, on the fix task and assigned as any landing's failure is, which the fix's next
         -- landing is exempt from as the conflicted task's is.
         --
         -- docs/design/project-line-upstream-sync.md §4.3: what the above says is now the LEGACY item's rule, for an
         -- item opened about one task before the line-sync item existed. A MAIN_SYNC conflict now opens the line-sync
         -- item (IMS:<serial_key>, about the line, no task), which holds the conflicted task's own held generation as
         -- well — it would meet the same conflict — and lets through only its sync task, whose landing closes it.
         -- lineSyncHoldSql is the one predicate for both shapes, shared with the task and line readers.
         AND NOT EXISTS (
           SELECT 1 FROM "project_open_item" i
             JOIN "project_integration_job" f ON f."id" = i."integration_job_id"
            WHERE ${lineSyncHoldSql('c')})
         AND NOT EXISTS (
           SELECT 1 FROM "project_open_item" i
             JOIN "project_integration_job" f ON f."id" = i."integration_job_id"
            WHERE ${baselineHoldSql('c')})
         -- Two separate per-runner concurrency pools (Phase 0a):
         --  1. Fast-lane pool (STAGE_TASK, PREPARE_CANDIDATE, LAND_CANDIDATE, OBSERVE_LANDING):
         --     +2 dedicated slots per runner, counting ONLY non-stale RUNNING fast-lane jobs, so
         --     lightweight git control jobs claim immediately even when heavy LANDING_STEP_SHELL
         --     jobs saturate the normal pool — while still capping simultaneous fast-lane jobs at 2.
         --  2. Normal/heavy pool (LANDING_STEP_SHELL, LAND_TASK, CHECK_PROMOTION, LAND_PROMOTION):
         --     existing per-runner ceiling (2 on managed Cloud Runners; 2..4 scaled by max_concurrent
         --     on self-hosted runners), counting ONLY non-stale RUNNING non-fast-lane jobs so heavy
         --     jobs can NEVER consume the +2 fast-lane slots and fast-lane jobs never starve normal slots.
         AND (
           (
             ${lane !== 'NORMAL'}::boolean
             AND c."kind" = ANY(${fastLaneKinds}::text[])
             AND (
               SELECT count(*)
                 FROM "project_integration_job" active
                WHERE active."runner_id" = ${runnerId}::uuid
                  AND active."state" = 'RUNNING'
                  AND active."heartbeat_at" >= ${staleBefore}
                  AND active."kind" = ANY(${fastLaneKinds}::text[])
             ) < ${FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS}
           )
           OR (
             ${lane !== 'FAST_LANE'}::boolean
             AND NOT (c."kind" = ANY(${fastLaneKinds}::text[]))
             AND (
               SELECT count(*)
                 FROM "project_integration_job" active
                WHERE active."runner_id" = ${runnerId}::uuid
                  AND active."state" = 'RUNNING'
                  AND active."heartbeat_at" >= ${staleBefore}
                  AND NOT (active."kind" = ANY(${fastLaneKinds}::text[]))
             ) < CASE
               WHEN EXISTS (SELECT 1 FROM "managed_runner" mr WHERE mr."runner_id" = ${runnerId}::uuid)
                 THEN ${MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS}
               ELSE GREATEST(
                 2,
                 LEAST(
                   COALESCE((SELECT r."max_concurrent" FROM "runner" r WHERE r."id" = ${runnerId}::uuid), ${SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS}),
                   ${SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS}
                 )
               )
             END
           )
         )
         AND (
           -- A queued job whose repository and target ref nobody holds. A QUEUED row somebody asked
           -- to stop is never claimed: J-T8 ends those in the transaction that asks, so one that is
           -- still here is a row written before that rule existed (the migration backfills it). Nor is
           -- one while the runner dispatch pause is on (queue/dispatch-pause.ts): it waits for the pause
           -- to end. The takeover below is not held — that job is already running, and taking it over
           -- is how it finishes.
           (c."state" = 'QUEUED' AND c."cancel_requested_at" IS NULL
            AND (c."not_before_at" IS NULL OR c."not_before_at" <= now())
            AND NOT ${DISPATCH_PAUSED} AND NOT EXISTS (
              SELECT 1 FROM "project_integration_job" r
               WHERE r."serial_key" = c."serial_key" AND r."state" = 'RUNNING'))
           -- Or one this process may take over: claimed, and silent for longer than the lease.
           -- A stop requested while it ran does NOT keep it from being taken over (J-T3): the new
           -- process reads cancelRequested from the command and reports CANCELLED at once. To
           -- refuse the takeover would leave the row with nobody able to end it.
           OR (c."state" = 'RUNNING'
               AND (c."heartbeat_at" IS NULL OR c."heartbeat_at" < ${staleBefore})
               AND c."claim_lease_owner" IS DISTINCT FROM ${leaseOwner})
         )
       ORDER BY CASE WHEN c."kind" = ANY(${fastLaneKinds}::text[]) THEN 0 ELSE 1 END,
                c."created_at", c."id"
       FOR UPDATE OF c SKIP LOCKED
       LIMIT 1
    )
    UPDATE "project_integration_job" j
       SET "state" = 'RUNNING',
           "claim_generation" = j."claim_generation" + 1,
           "claim_lease_owner" = ${leaseOwner},
           "runner_id" = ${runnerId}::uuid,
           "claimed_work_dir" = candidate."workDir",
           "claimed_at" = now(),
           "heartbeat_at" = now(),
           "started_at" = COALESCE(j."started_at", now()),
           "phase" = 'FETCH',
           -- §2.2 J-T2 / J-T3: every claim records the protocol it is made under. The renewal
           -- fields describe the PREVIOUS claim, so they start empty; push_reported_generation
           -- does not — it is the push boundary's history (J-T4). The FETCH step starts now, which
           -- is the instant §7.2 V6 counts the landing's main clock from.
           "progress_protocol" = ${progressProtocol},
           "round" = NULL,
           "step" = NULL,
           "step_started_at" = now(),
           "output_moved_at" = NULL,
           "current_check" = NULL,
           -- J-T3: taking over a LEGACY claim whose push outcome was never recorded. That runner's
           -- PUSH report was best-effort, so the server cannot rule out that it pushed: the taken-
           -- over generation is written here, which is exactly what J12 reads to answer
           -- PUSH_OUTCOME_UNKNOWN rather than RUNNER_LOST. A v2 claim recorded its own PUSH
           -- synchronously or did not push at all, so it is never backfilled this way.
           "push_reported_generation" = CASE
             WHEN j."state" = 'RUNNING'
              AND (j."progress_protocol" IS DISTINCT FROM ${INTEGRATION_PROGRESS_V2_PROTOCOL})
              AND j."push_reported_generation" IS NULL
             THEN j."claim_generation"
             ELSE j."push_reported_generation" END,
           "updated_at" = now()
      FROM candidate
      JOIN "project_codebase" cb ON cb."id" = candidate."codebaseId"
      LEFT JOIN "session" s ON s."id" = candidate."sessionId"
      LEFT JOIN "workspace" w ON w."id" = candidate."workspaceId"
      LEFT JOIN "task" t ON t."id" = s."task_id"
     WHERE j."id" = candidate."id"
    RETURNING
      ${HELD_CLAIM_COLUMNS},
      candidate."workDir" AS "workDir",
      -- What the row was before this statement: RUNNING means the candidate was a silent claim and
      -- this one takes it over (J-T3). Read from the CTE the UPDATE just consumed, so the claim
      -- event's claim/takeover distinction is the statement's own fact and not a second reading of
      -- a row another runner may already have moved.
      (SELECT c."state" FROM candidate c) AS "previousState"
  `);
  return rows[0] ?? null;
}

/**
 * The columns a `HeldClaim` is read from, over the aliases both statements that read one use: the
 * job as `j`, its codebase as `cb`, its source session as `s`, its workspace as `w` (`jobWorkspaceIdSql`) and
 * the session's task as `t`. One list, because a claim handed out again (J-T3a) must be handed the very
 * command the claim itself was. Each statement adds the checkout, `workDir`, which both read from
 * `jobCheckoutSql`.
 */
const HELD_CLAIM_COLUMNS = Prisma.sql`
      j."id" AS "id",
      j."owner_id" AS "ownerId",
      j."project_id" AS "projectId",
      j."kind" AS "kind",
      j."claim_generation" AS "claimGeneration",
      j."target_ref" AS "targetRef",
      j."upstream_ref" AS "upstreamRef",
      j."source_ref" AS "sourceRef",
      j."serial_key" AS "serialKey",
      cb."remote_name" AS "remoteName",
      cb."ref_authority" AS "refAuthority",
      s."base_sha" AS "sessionBaseSha",
      t."acceptance_command" AS "acceptanceCommand",
      t."acceptance_expected_exit_code" AS "acceptanceExpectedExitCode",
      t."acceptance_timeout_seconds" AS "acceptanceTimeoutSeconds",
      j."cancel_requested_at" AS "cancelRequestedAt",
      -- §2.4 J-S5 / 0393: a generation whose merge check was approved away. It travels with the
      -- claim because the command this beat builds is where the check would have been handed over.
      j."skip_merge_check" AS "skipMergeCheck",
      j."progress_protocol" AS "progressProtocol",
      j."landing_id" AS "landingId",
      j."source_sha" AS "jobSourceSha",
      j."promotion_id" AS "promotionId",
      j."confirmed_automatically" AS "confirmedAutomatically",
      -- Scalar subqueries rather than another join: the FROM list of an UPDATE cannot join ON a
      -- column of the table being updated -- 42P01, invalid reference to FROM-clause entry for
      -- table j -- and a claim that raises is a claim this relay swallows as a warning, which reads
      -- as a queue nobody ever picks up rather than as an error.
      (SELECT p."source_kind" FROM "project_promotion" p
        WHERE p."id" = j."promotion_id") AS "promotionSourceKind",
      (SELECT p."upstream_sha_checked" FROM "project_promotion" p
        WHERE p."id" = j."promotion_id") AS "upstreamShaChecked",
      (SELECT p."merge_tree_sha" FROM "project_promotion" p
        WHERE p."id" = j."promotion_id") AS "mergeTreeSha",
      -- docs/design/protected-branch-landing.md §3: what the hand-out decides how this attempt lands from — the mode
      -- an earlier hand-out of this claim recorded, the workspace's GitHub repository and installation, the landing
      -- session the landing branch is named after, and the subject's open pull request.
      j."land_via" AS "landVia",
      j."landing_ref" AS "landingRef",
      w."github_repo_id" AS "githubRepoId",
      w."github_installation_id" AS "githubInstallationId",
      (SELECT l."session_id" FROM "project_landing" l
        WHERE l."id" = j."landing_id") AS "landingSessionId",
      (SELECT pr."head_sha" FROM "github_pull_request" pr
        WHERE pr."landing_id" = j."landing_id" AND pr."state" IN ('OPENING', 'OPEN')
        LIMIT 1) AS "openPullRequestHeadSha",
      (SELECT pr."head_ref" FROM "github_pull_request" pr
        WHERE pr."landing_id" = j."landing_id" AND pr."state" IN ('OPENING', 'OPEN')
        LIMIT 1) AS "openPullRequestHeadRef",
      EXISTS (SELECT 1 FROM "github_pull_request" pr
        WHERE pr."landing_id" = j."landing_id" AND pr."state" IN ('OPENING', 'OPEN')) AS "pullRequestOpen",
      -- §3 rule 4: whether the owner chose Push as me for this workspace. Whether the one it would push as is still
      -- connected to GitHub is read at the hand-out (github/landing-person.ts).
      w."landing_mode" AS "workspaceLandingMode"`;

/**
 * The claims this process holds and has gone silent on, to be handed to it again under the claim
 * they were made under (§2.3 J-T3a): RUNNING under this lease owner on this runner, whose current claim
 * §7.2 V6 reads `LEASE_EXPIRED` — and which is either a v2 claim or one that has never reported since it
 * was made. In the checkout it was claimed for while the runner has it, else in the one a claim would get
 * now. A claim made for another runner's session is not here while this runner has none: it waits to be
 * taken over.
 *
 * WHY IT IS SAFE FOR A JOB THE RUNNER IS RUNNING. The runner starts a job its process is not
 * already running and skips one it is (`runloop.go`'s `integratingNow`, kept by job id for exactly
 * this: the heartbeat is at-least-once). So the same command handed out again starts a claim that
 * never reached its runner, and changes nothing about one that is running. That is why the claim
 * generation does not move: a new one would be skipped by a runner that has the job, and the next
 * report of the job it is running would be refused STALE_CLAIM.
 *
 * WHY NOTHING IS WRITTEN. The lease is not renewed, so §7.2 V6, X-E5's owner item and the abandon
 * door go on reading the silence the claim really has: a runner that never picks the job up — its
 * job id stuck in that map, say — is still the owner's after fifteen minutes. Only the claim's own
 * report ends the hand-outs, which is the at-least-once delivery the runner was built for: the same
 * claim, handed out on every beat until it is heard from.
 *
 * WHY A LEGACY CLAIM ONLY WHEN IT NEVER REPORTED. A legacy runner reads no answer to its reports
 * and pushes without asking, so a hand-out racing the end of one long, silent step — the result
 * applied and the job gone from that map just before the answer is read — would start a second run
 * that nothing can stop before its push. A legacy claim that never reported is not yet at its first
 * step: it reports FETCH as soon as it holds the local lock, and what can end it before that (a stop
 * requested, a checkout that is not one) pushes nothing. A v2 claim's every report is answered, and
 * its synchronous PUSH report is refused once the job is written down, so a second run of it stops
 * before it pushes. 2026-10-19's claim was legacy: runner 0.1.232 declared no v2.
 *
 * The limit is V6's for both: a v2 claim's is always the lease, and a legacy claim that never
 * reported is still in the FETCH its claim wrote. V6's local-lock rule holds too — a claim queued
 * behind an older job of the same runner, repository and ref is waiting, not silent.
 */
async function silentClaimsOf(
  prisma: PrismaService,
  runnerId: string,
  leaseOwner: string,
): Promise<HeldClaim[]> {
  return prisma.$queryRaw<HeldClaim[]>(Prisma.sql`
    SELECT ${HELD_CLAIM_COLUMNS},
      checkout."workDir" AS "workDir"
      FROM "project_integration_job" j
      JOIN "project_codebase" cb ON cb."id" = j."codebase_id"
      LEFT JOIN "session" s ON s."id" = j."session_id"
      LEFT JOIN "workspace" w ON w."id" = ${jobWorkspaceIdSql('j', 's')}
      LEFT JOIN "task" t ON t."id" = s."task_id"
     CROSS JOIN LATERAL ${jobCheckoutSql(Prisma.sql`${runnerId}::uuid`, 'j', 'cb', 's')} checkout
     WHERE j."state" = 'RUNNING'
       AND j."runner_id" = ${runnerId}::uuid
       AND j."claim_lease_owner" = ${leaseOwner}
       AND COALESCE(j."heartbeat_at", j."claimed_at")
           < now() - (${INTEGRATION_CLAIM_STALE_MS}::int * interval '1 millisecond')
       AND (j."progress_protocol" = ${INTEGRATION_PROGRESS_V2_PROTOCOL}
            OR j."heartbeat_at" <= j."claimed_at")
       -- readInFlightJobs' local-lock rule, spelled as it and X-E5 spell it.
       AND NOT COALESCE(
         j."heartbeat_at" <= j."claimed_at"
         AND EXISTS (
           SELECT 1 FROM "project_integration_job" o
             JOIN "project_codebase" ocb ON ocb."id" = o."codebase_id"
            WHERE o."state" = 'RUNNING'
              AND o."runner_id" = j."runner_id"
              AND o."target_ref" = j."target_ref"
              AND ocb."canonical_repo_url" = cb."canonical_repo_url"
              AND o."claimed_at" < j."claimed_at"
              AND o."id" <> j."id"), false)
     ORDER BY j."claimed_at", j."id"`);
}

/** An OBSERVE_LANDING this process holds, with the checkout it is run in (§10.6). */
interface ObservationClaim {
  id: string;
  ownerId: string;
  projectId: string;
  claimGeneration: bigint;
  targetRef: string;
  upstreamRef: string;
  sourceRef: string;
  serialKey: string;
  workDir: string;
  remoteName: string;
  refAuthority: string;
  cancelRequestedAt: Date | null;
  progressProtocol: string | null;
  /** RUNNING when this claim took a silent one over (J-T3). */
  previousState: string;
}

/**
 * Claim the oldest OBSERVE_LANDING this runner may run, or take over one whose claimer on this same
 * runner stopped heartbeating (§10.6 「领取」, J-T2 and J-T3 of the same door).
 *
 * The work queue's statement (`claimOne`) finds a job through its source session's checkout. An
 * observation names no session (§10.4): any checkout of the job owner's on this runner that reaches
 * the project's repository will do, because it only fetches and reads — `observationWorkspaceSql`
 * picks it, a waiting task's own checkout first. Who may claim it:
 *
 *  - under RUNNER_LOCAL authority, the authority runner alone;
 *  - under REMOTE, any runner with such a checkout — but while the runner one of the waiting tasks'
 *    source sessions ran on would take it now (`observationSourcesSql`), only that runner, because it
 *    alone holds the delivered commits and can answer `fullyApplied`.
 *
 * The rest is `claimOne`'s: QUEUED with no stop request and the dispatch pause off, its serial key
 * (`#observe:<project>`) not RUNNING anywhere (J1), the oldest first, one row locked SKIP LOCKED. An
 * observation never pushes, so the push fact a legacy takeover backfills does not apply.
 */
async function claimObservation(
  prisma: PrismaService,
  runnerId: string,
  leaseOwner: string,
  alreadyTaken: string[],
  progressProtocol: string | null,
): Promise<ObservationClaim | null> {
  const staleBefore = new Date(Date.now() - INTEGRATION_CLAIM_STALE_MS);
  const fastLaneKinds: string[] = [...FAST_LANE_INTEGRATION_JOB_KINDS];
  const rows = await prisma.$queryRaw<ObservationClaim[]>(Prisma.sql`
    WITH candidate AS (
      SELECT c."id", c."state", checkout."workDir"
        FROM "project_integration_job" c
        JOIN "project_codebase" cb ON cb."id" = c."codebase_id"
        CROSS JOIN LATERAL ${observationSourcesSql('c')} sources
        CROSS JOIN LATERAL ${observationWorkspaceSql(runnerId, 'c', 'cb', 'sources')} checkout
       WHERE c."kind" = 'OBSERVE_LANDING'
         AND c."owner_id" IN ${runnerAccountsSql(Prisma.sql`${runnerId}::uuid`)}
         AND NOT (c."serial_key" = ANY(${alreadyTaken}::text[]))
         AND (cb."ref_authority" <> 'RUNNER_LOCAL' OR cb."authority_runner_id" = ${runnerId}::uuid)
         AND (cb."ref_authority" = 'RUNNER_LOCAL'
              OR ${runnerId}::uuid = ANY(COALESCE(sources."runnerIds", '{}'::uuid[]))
              OR NOT sources."runnerAvailable")
         -- Phase 0a: OBSERVE_LANDING shares the runner's dedicated +2 fast-lane concurrency pool
         -- with STAGE_TASK, PREPARE_CANDIDATE, and LAND_CANDIDATE so it is never starved by heavy
         -- LANDING_STEP_SHELL jobs while still respecting the 2-slot fast-lane ceiling.
         AND (
           SELECT count(*)
             FROM "project_integration_job" active
            WHERE active."runner_id" = ${runnerId}::uuid
              AND active."state" = 'RUNNING'
              AND active."heartbeat_at" >= ${staleBefore}
              AND active."kind" = ANY(${fastLaneKinds}::text[])
         ) < ${FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS}
         AND (
           (c."state" = 'QUEUED' AND c."cancel_requested_at" IS NULL
            AND (c."not_before_at" IS NULL OR c."not_before_at" <= now())
            AND NOT ${DISPATCH_PAUSED} AND NOT EXISTS (
              SELECT 1 FROM "project_integration_job" r
               WHERE r."serial_key" = c."serial_key" AND r."state" = 'RUNNING'))
           OR (c."state" = 'RUNNING'
               AND c."runner_id" = ${runnerId}::uuid
               AND (c."heartbeat_at" IS NULL OR c."heartbeat_at" < ${staleBefore})
               AND c."claim_lease_owner" IS DISTINCT FROM ${leaseOwner})
         )
       ORDER BY c."created_at", c."id"
       FOR UPDATE OF c SKIP LOCKED
       LIMIT 1
    )
    UPDATE "project_integration_job" j
       SET "state" = 'RUNNING',
           "claim_generation" = j."claim_generation" + 1,
           "claim_lease_owner" = ${leaseOwner},
           "runner_id" = ${runnerId}::uuid,
           "claimed_at" = now(),
           "heartbeat_at" = now(),
           "started_at" = COALESCE(j."started_at", now()),
           "phase" = 'FETCH',
           "progress_protocol" = ${progressProtocol},
           "round" = NULL,
           "step" = NULL,
           "step_started_at" = now(),
           "output_moved_at" = NULL,
           "current_check" = NULL,
           "updated_at" = now()
      FROM candidate, "project_codebase" cb
     WHERE j."id" = candidate."id"
       AND cb."id" = j."codebase_id"
    RETURNING j."id" AS "id", j."owner_id" AS "ownerId", j."project_id" AS "projectId",
              j."claim_generation" AS "claimGeneration", j."target_ref" AS "targetRef",
              j."upstream_ref" AS "upstreamRef", j."source_ref" AS "sourceRef", j."serial_key" AS "serialKey",
              candidate."workDir" AS "workDir", cb."remote_name" AS "remoteName",
              cb."ref_authority" AS "refAuthority", j."cancel_requested_at" AS "cancelRequestedAt",
              j."progress_protocol" AS "progressProtocol", candidate."state" AS "previousState"
  `);
  return rows[0] ?? null;
}

/**
 * The observations this process holds and has gone silent on (J-T3a), to be handed to it again under
 * the claim they were made under — `silentClaimsOf`'s rule (V6's lease, a v2 claim or one that never
 * reported), read without a session; the checkout is chosen again as the claim chose it.
 */
async function silentObservationClaimsOf(
  prisma: PrismaService,
  runnerId: string,
  leaseOwner: string,
): Promise<ObservationClaim[]> {
  return prisma.$queryRaw<ObservationClaim[]>(Prisma.sql`
    SELECT j."id" AS "id", j."owner_id" AS "ownerId", j."project_id" AS "projectId",
           j."claim_generation" AS "claimGeneration", j."target_ref" AS "targetRef",
           j."upstream_ref" AS "upstreamRef", j."source_ref" AS "sourceRef", j."serial_key" AS "serialKey",
           checkout."workDir" AS "workDir", cb."remote_name" AS "remoteName",
           cb."ref_authority" AS "refAuthority", j."cancel_requested_at" AS "cancelRequestedAt",
           j."progress_protocol" AS "progressProtocol", j."state" AS "previousState"
      FROM "project_integration_job" j
      JOIN "project_codebase" cb ON cb."id" = j."codebase_id"
      CROSS JOIN LATERAL ${observationSourcesSql('j')} sources
      CROSS JOIN LATERAL ${observationWorkspaceSql(runnerId, 'j', 'cb', 'sources')} checkout
     WHERE j."kind" = 'OBSERVE_LANDING'
       AND j."state" = 'RUNNING'
       AND j."runner_id" = ${runnerId}::uuid
       AND j."claim_lease_owner" = ${leaseOwner}
       AND COALESCE(j."heartbeat_at", j."claimed_at")
           < now() - (${INTEGRATION_CLAIM_STALE_MS}::int * interval '1 millisecond')
       AND (j."progress_protocol" = ${INTEGRATION_PROGRESS_V2_PROTOCOL}
            OR j."heartbeat_at" <= j."claimed_at")
     ORDER BY j."claimed_at", j."id"`);
}

/**
 * An observation's command (§10.6 O-J2): the line's two refs, the checkout, and the tasks waiting to
 * be observed, read now from committed rows (`landingPendingObservationSql`) — a task that went DONE
 * while the job was queued is in it, one that landed meanwhile is not. No checks and no unknown
 * pushes: it merges, checks and pushes nothing. A v2 claim is told to report as every v2 claim does.
 */
async function handOutObservation(
  prisma: PrismaService,
  row: ObservationClaim,
  leaseOwner: string,
): Promise<IntegrationJobCommand> {
  const tasks = await readPendingObservations(prisma, row.projectId);
  return {
    jobId: row.id,
    kind: 'OBSERVE_LANDING',
    claimGeneration: row.claimGeneration.toString(),
    leaseOwner,
    workDir: row.workDir,
    remoteName: row.remoteName,
    refAuthority: row.refAuthority as 'REMOTE' | 'RUNNER_LOCAL',
    targetRef: row.targetRef,
    upstreamRef: row.upstreamRef,
    sourceRef: row.sourceRef,
    checks: [],
    cancelRequested: row.cancelRequestedAt != null,
    observeTasks: tasks.map((task) => ({
      taskId: task.taskId, deliveredSha: task.deliveredSha, baseSha: task.baseSha ?? null,
    })),
    ...(row.progressProtocol === INTEGRATION_PROGRESS_V2_PROTOCOL ? { reportBeforePush: true as const } : {}),
  };
}

/**
 * Record the claim the statement just committed (§2.9 LS2): `Claimed by runner … · claim 1` for a
 * job taken off the queue, `Taken over by a new process … · claim 2` when the row was RUNNING (a
 * silent claim this process takes over, J-T3). The distinction is the claim statement's own —
 * `previousState` travels back with the row — never a second reading of a row another runner may
 * have moved by now.
 *
 * Its own transaction, after the claim committed: a failure is logged and costs the timeline one
 * line, and `readLandingTimeline` derives the current claim from the job row when the event is
 * missing, so the attempt does not read as unclaimed.
 */
async function backfillClaimEvent(
  prisma: PrismaService,
  row: Pick<ClaimedRow, 'id' | 'claimGeneration' | 'previousState'>,
  heartbeat: IntegrationDispatchHeartbeat,
  runnerName: string | null,
  log: Logger,
): Promise<void> {
  const claim = Number(row.claimGeneration);
  const takeover = row.previousState === 'RUNNING';
  try {
    await recordCommittedIntegrationJobEvent(prisma, {
      jobId: row.id,
      key: `claim:${claim}`,
      kind: takeover ? 'TAKEN_OVER' : 'CLAIMED',
      claim,
      phase: 'FETCH',
      actor: { type: 'RUNNER' },
      data: {
        claimGeneration: claim,
        runnerId: heartbeat.runnerId,
        runnerName,
        previousState: row.previousState,
      },
      text: takeover ? takenOverText(claim, runnerName) : claimedText(claim, runnerName),
    });
  } catch (error) {
    log.warn(`claim event for job ${row.id} not recorded: ${(error as Error)?.message ?? String(error)}`);
  }
}

/**
 * A claim of a job with nowhere to run it: ended as an ERROR so somebody sees it once.
 *
 * Answers with the same aftermath the result route answers with, because the item it just opened is
 * owed the same delivery — and this caller is the only one that will ever know it happened.
 */
async function finishUnworkable(
  prisma: PrismaService,
  jobId: string,
  leaseOwner: string,
  claimGeneration: bigint,
): Promise<IntegrationResultAftermath | null> {
  const applied = await applyIntegrationJobResult(prisma, {
    jobId,
    body: {
      claimGeneration: claimGeneration.toString(),
      leaseOwner,
      state: 'ERROR',
      errorCode: 'INTEGRATION_REPOSITORY_UNKNOWN',
      errorDetail: { reason: 'the source session names no working directory on this runner' },
    },
  }).catch((error) => {
    logger.warn(`could not end an unworkable job: ${error?.message ?? error}`);
    return null;
  });
  return applied?.after ?? null;
}

/**
 * A claim of an automatic landing the owner's authorization no longer covers: ended as READY
 * without going to a runner — the very result a runner reports when it finds main moved — and
 * decided where that result is applied (`automaticLandingCameBack`), which reads the authorization
 * again: gone, and the promotion goes back to the owner as the card they were spared (M-T12).
 * Answers with the aftermath, because that card is owed its delivery and this caller is the only one
 * that knows it opened.
 */
async function finishHandedBack(
  prisma: PrismaService,
  jobId: string,
  leaseOwner: string,
  claimGeneration: bigint,
): Promise<IntegrationResultAftermath | null> {
  const applied = await applyIntegrationJobResult(prisma, {
    jobId,
    body: { claimGeneration: claimGeneration.toString(), leaseOwner, state: 'READY', phase: 'FETCH' },
  }).catch((error) => {
    logger.warn(`could not hand an automatic landing back to the owner: ${error?.message ?? error}`);
    return null;
  });
  return applied?.after ?? null;
}

// ── progress and result ───────────────────────────────────────────────────────────────────────

/**
 * The work sessions of one task, as the two landing rules read them (§2.6 J-T1a).
 *
 * The same three columns `enqueueForDoneTask` freezes a session from, plus the two the finalize
 * writes about how it left the checkout — and every one of them is the runner's fact about its own
 * checkout, never something this process infers.
 */
async function readLandingWorkSessions(
  tx: Prisma.TransactionClient,
  taskId: string,
): Promise<LandingWorkSessionFacts[]> {
  const rows = await tx.session.findMany({
    where: { taskId, startsTaskWork: true, deletedAt: null },
    select: {
      id: true, branch: true, worktreeBranch: true, finishedAt: true, assignedRunnerId: true,
    },
  });
  return rows.map((row) => ({
    sessionId: row.id,
    branch: row.branch,
    worktreeBranch: row.worktreeBranch,
    finishedAt: row.finishedAt,
    runnerId: row.assignedRunnerId,
  }));
}

/**
 * The work of the task a candidate's job belongs to, and which task that is (§3.4 J-T1e).
 *
 * One level up from `readLandingWorkSessions`: a promotion job names no task of its own — the session
 * it carries is how the queue finds a checkout to work in, which is why it names one at all — and for
 * a `TASK_BRANCH` candidate that session is the work session the DONE froze. The task is read off it
 * and the same rule then applies to that task's work. Null when the job names no session or that
 * session belongs to no task: there is no work to ask about, and a candidate nothing can be said
 * about is judged as it always was.
 */
async function readCandidateWork(
  tx: Prisma.TransactionClient,
  sessionId: string | null,
): Promise<{ taskId: string; sessions: LandingWorkSessionFacts[] } | null> {
  if (!sessionId) return null;
  const session = await tx.session.findUnique({
    where: { id: sessionId },
    select: { taskId: true },
  });
  if (!session?.taskId) return null;
  return { taskId: session.taskId, sessions: await readLandingWorkSessions(tx, session.taskId) };
}

/** Thrown inside the result transaction when a PULL_REQUEST answers a claim somebody asked to stop (J-T14, J-T8), with
 *  the landing branch the attempt pushed. */
class CancelInsteadOfPullRequest extends Error {
  constructor(readonly abandoned: AbandonedLandingRef | null) {
    super();
  }
}

/** Why a report was refused, in the shape the controller turns into a status code. */
export type IntegrationResultRefusal = 'STALE_CLAIM' | 'NOT_FOUND' | 'ALREADY_FINAL' | 'INVALID_RESULT';

export const INTEGRATION_RESULT_REFUSAL_STATUS: Record<IntegrationResultRefusal, number> = {
  STALE_CLAIM: 409,
  NOT_FOUND: 404,
  ALREADY_FINAL: 409,
  INVALID_RESULT: 400,
};

export class IntegrationJobRefused extends Error {
  constructor(readonly refusal: IntegrationResultRefusal, message?: string) {
    super(message ?? refusal);
  }
}

/** Why the abandon door refused, in the shape the controllers turn into a status code (J-T10). */
export type IntegrationAbandonRefusal =
  | 'NOT_FOUND'
  | 'COORDINATOR_ONLY'
  | 'NOT_RUNNING'
  | 'LEASE_LIVE';

export const INTEGRATION_ABANDON_REFUSAL_STATUS: Record<IntegrationAbandonRefusal, number> = {
  NOT_FOUND: 404,
  COORDINATOR_ONLY: 403,
  NOT_RUNNING: 409,
  LEASE_LIVE: 409,
};

/** The `code` each refusal answers with, as §4.7's route table spells it. */
export const INTEGRATION_ABANDON_REFUSAL_CODE: Record<IntegrationAbandonRefusal, string> = {
  // No route table names this one; another account's job, or one of another project, is answered
  // as an id that names nothing, exactly as the retry and job-list doors answer it.
  NOT_FOUND: 'INTEGRATION_ABANDON_NOT_FOUND',
  COORDINATOR_ONLY: INTEGRATION_ABANDON_COORDINATOR_ONLY,
  NOT_RUNNING: INTEGRATION_ABANDON_NOT_RUNNING,
  LEASE_LIVE: INTEGRATION_ABANDON_LEASE_LIVE,
};

export class IntegrationAbandonRefused extends Error {
  constructor(readonly refusal: IntegrationAbandonRefusal, message?: string) {
    super(message ?? refusal);
  }
}

/**
 * The error a door sends: the refusal classes carry a code and a status, and everything else is
 * rethrown untouched. Used by the owner door and the coordinator's runner door alike, so one
 * refusal cannot read two ways.
 */
export function integrationAbandonHttpError(error: unknown): unknown {
  if (error instanceof IntegrationAbandonRefused) {
    return new HttpException(
      { code: INTEGRATION_ABANDON_REFUSAL_CODE[error.refusal], message: error.message },
      INTEGRATION_ABANDON_REFUSAL_STATUS[error.refusal],
    );
  }
  if (error instanceof IntegrationJobRefused) {
    return new HttpException(
      { code: error.refusal, message: error.message },
      INTEGRATION_RESULT_REFUSAL_STATUS[error.refusal],
    );
  }
  return error;
}

/**
 * The extra facts a PLATFORM-written terminal state carries (J-T10's abandon door).
 *
 * A result is reported by the runner that holds the claim, and its fence is
 * `(leaseOwner, claimGeneration)`. The platform ends a job nobody is reporting any more, so it has
 * no lease owner to fence on: the gate is re-decided inside the result transaction — the job is
 * RUNNING, its claim's lease has expired by §7.2 V6, and the coordinator (on the runner door) is
 * the project's current one — and the terminal write is a compare-and-set on the state,
 * `claim_generation`, and the `heartbeat_at` the timeout was judged from. `claim_generation` moves
 * on, so a report or result that arrives after this end is refused.
 */
export interface IntegrationJobPlatformEnd {
  /** Which channel pressed: the owner's user door or the project coordinator's runner door. */
  by: 'owner' | 'coordinator';
  /** The acting session the runner door names; checked against the project's coordinator pointer. */
  sessionId?: string;
  /** Who pressed on the owner's door. */
  userId?: string;
  /** The coordinator's explanation, kept on `error_detail`; the owner's door carries none. */
  reason?: string;
}

/**
 * A heartbeat from the runner working on a job (J-T4): the phase it reached, the current check, and
 * the lease renewal that keeps another runner from taking it over.
 *
 * THE ANSWER IS THE STOP SIGNAL IN THE OTHER DIRECTION (§2.2 J-T4): every accepted report answers
 * `cancelRequested`, and a v2 runner that reads true kills the check's process group and reports
 * CANCELLED within 30 seconds. A fence that no longer matches is told apart, because each answer
 * means something different to the runner: 409 STALE_CLAIM (the claim was taken over, released or
 * abandoned), 409 ALREADY_FINAL (the job is written down and the claim can never report again) and
 * 404 (another account's job, or none). All three are stop signals, and none is retried as a
 * transient error.
 *
 * THE PUSH REPORT IS SYNCHRONOUS (§2.2 J-T4): a `phase = PUSH` report writes
 * `push_reported_generation = claim_generation` in the SAME statement that renews the lease, BEFORE
 * this function answers — that row fact is the push boundary every later reader uses, and a runner
 * only pushes after it reads `cancelRequested = false` from this answer.
 *
 * A RENEWAL MUST NOT INVALIDATE THE OPEN LIST'S VERSION: the statement updates the job row, and
 * the table's Open-list counter skips an UPDATE that changed nothing but these renewal-only columns
 * (`open_list_bump_owner`, migration 0511).
 */
export async function receiveIntegrationJobProgress(
  prisma: PrismaService,
  runnerId: string,
  jobId: string,
  body: IntegrationJobProgressRequest,
  /** The reporting runner's owner: another account's job is answered as one that does not exist. */
  ownerId?: string,
): Promise<IntegrationJobProgressResponse> {
  const report = progressReport(body);
  // §2.9 LS2: a step's start, a round's start and a check's start are facts the report carries, and
  // they are written in the SAME transaction as the renewal that accepts them — a pure renewal (the
  // pair unchanged) writes the row and no event, which is what "a plain heartbeat is not a timeline
  // line" means. The fence is the statement's, exactly as before: the row it names is read FOR
  // UPDATE first so the events can see what the pair WAS, and the update that follows can only
  // match the id it just locked.
  await withTransactionRetry(prisma, async (tx) => {
    const [before] = await tx.$queryRaw<Array<{
      kind: string; phase: string | null; step: string | null; round: number | null; currentCheck: unknown;
      sourceRef: string; upstreamRef: string; targetRef: string;
    }>>(Prisma.sql`
      SELECT "kind", "phase", "step", "round", "current_check" AS "currentCheck",
             "source_ref" AS "sourceRef", "upstream_ref" AS "upstreamRef", "target_ref" AS "targetRef"
        FROM "project_integration_job"
       WHERE "id" = ${jobId}::uuid
         AND "runner_id" = ${runnerId}::uuid
         AND "state" = 'RUNNING'
         AND "claim_lease_owner" = ${report.leaseOwner}
         AND "claim_generation" = ${BigInt(report.claimGeneration)}
       -- FOR NO KEY UPDATE, not FOR UPDATE: this is a renewal, nothing here changes a key, and the
       -- FOR KEY SHARE that every log-chunk and event INSERT takes on the same row must not wait on
       -- a heartbeat (§2.9 LS2 — the progress gate is a job gate, and its writers must not queue
       -- behind each other's key-share locks).
       FOR NO KEY UPDATE`);
    if (!before) throw await progressRefusal(tx, { jobId, ownerId });
    // §10.6: OBSERVE is an observation's step alone, and an observation reports only its fetch and
    // its look — refused before anything is written, as an unknown phase is.
    const misfit = observationRefusal(before.kind, { phase: report.phase });
    if (misfit) throw new IntegrationJobRefused('INVALID_RESULT', misfit);
    await tx.$executeRaw(Prisma.sql`
      UPDATE "project_integration_job"
         SET "heartbeat_at" = now(),
             "phase" = ${report.phase},
             "step" = ${report.step},
             "round" = ${report.round},
             "current_check" = ${report.check ? JSON.stringify(report.check) : null}::jsonb,
             "output_moved_at" = CASE
               WHEN ${report.outputIdleMs}::int IS NULL THEN NULL
               ELSE now() - (${report.outputIdleMs}::int * interval '1 millisecond') END,
             -- §7.2 V6: the landing head's main timer counts from here, and a "step" in J-T4 /
             -- J-T9 is the (phase, sub-step) pair. Any change of that pair — including a sub-step
             -- going back to none, when the phase moves on — starts the clock again; a pure
             -- renewal (both unchanged) leaves it where it was.
             "step_started_at" = CASE
               WHEN "phase" IS DISTINCT FROM ${report.phase}::text
                 OR "step" IS DISTINCT FROM ${report.step}::text
                 THEN now()
               ELSE "step_started_at" END,
             -- §2.2 J-T4's push boundary, written in the statement that accepts the report.
             "push_reported_generation" = CASE
               WHEN ${report.phase}::text = 'PUSH' THEN "claim_generation"
               ELSE "push_reported_generation" END,
             -- J12: what the synchronous PUSH report says about the commit about to be pushed. It is
             -- safe to record only here — the report is sent before the push, and the claim still
             -- holds the row — and it is what lets the next landing on this serial key check an
             -- unknown outcome later. COALESCE: a report never overwrites a fact already written.
             "tested_sha" = COALESCE("tested_sha", ${report.testedSha}::char(40)),
             "tested_tree_sha" = COALESCE("tested_tree_sha", ${report.testedTreeSha}::char(40)),
             "source_sha" = COALESCE("source_sha", ${report.sourceSha}::char(40)),
             "target_sha_before" = COALESCE("target_sha_before", ${report.targetShaBefore}::char(40)),
             "updated_at" = now()
       WHERE "id" = ${jobId}::uuid`);
    await appendProgressEvents(tx, {
      jobId,
      runnerId,
      report,
      before,
    });
    // §4.6 X-E5: an accepted report is the claim talking again, so the item about its silence is
    // answered inside the SAME transaction as the renewal and its timeline lines — never a second
    // one on this path. A report from a claim that was taken over, released or abandoned never
    // reaches here: the FOR NO KEY UPDATE read above matched no row.
    await resolveLeaseExpiredItems(tx, jobId);
    // Agent-First Landing §7.3: mirror live `output_moved_at` onto `project_landing_plan_step`
    // for `LANDING_STEP_SHELL` jobs so UI liveness (`QUIET`) reads directly from the step row.
    if (before.kind === 'LANDING_STEP_SHELL' && report.outputIdleMs !== null) {
      const outputMovedAt = new Date(Date.now() - report.outputIdleMs);
      await tx.projectLandingPlanStep.updateMany({
        where: { integrationJobId: jobId },
        data: { outputMovedAt },
      });
    }
  }, loggedRetry(logger, 'integrationJob.progress'));
  // M-T7: the upstream moved after the owner confirmed, so the job is redoing the merge and the
  // checks on the new tip. A progress report rather than a question — the owner confirmed these
  // tasks and these checks, and the checks passing again is the same answer (M5).
  if (body.upstreamMoved) {
    const job = await prisma.projectIntegrationJob.findUnique({
      where: { id: jobId },
      select: { promotionId: true, kind: true },
    });
    if (job?.promotionId && job.kind === 'LAND_PROMOTION') {
      // How far it moved is the runner's count, because the commits are in the runner's repository.
      // Absent when git could not count them, and then the card says less rather than zero.
      await markPromotionRechecking(prisma, job.promotionId, body.upstreamMoved.commits ?? null);
    }
  }
  // Read AFTER the write, so a stop written between the report and this answer is in it: the
  // runner acts on this answer before it pushes.
  const [job] = await prisma.$queryRaw<Array<{ cancelRequestedAt: Date | null }>>(Prisma.sql`
    SELECT "cancel_requested_at" AS "cancelRequestedAt"
      FROM "project_integration_job"
     WHERE "id" = ${jobId}::uuid`);
  // §2.9 LS1's compensation point: the report's write is committed, so a subject still without its
  // session row (a claim whose insert failed) is given one now.
  await ensureLandingSessionAfterClaim(prisma, jobId);
  return { accepted: true, cancelRequested: job?.cancelRequestedAt != null };
}

/** The optional half of a report, validated once, in the shape the row is written with. */
function progressReport(body: IntegrationJobProgressRequest): {
  claimGeneration: string;
  leaseOwner: string;
  phase: IntegrationJobPhase;
  step: string | null;
  round: number | null;
  check: IntegrationJobCurrentCheck | null;
  outputIdleMs: number | null;
  testedSha: string | null;
  testedTreeSha: string | null;
  sourceSha: string | null;
  targetShaBefore: string | null;
} {
  if (typeof body?.leaseOwner !== 'string' || body.leaseOwner === ''
      || typeof body?.claimGeneration !== 'string' || !/^\d{1,19}$/.test(body.claimGeneration)) {
    throw new IntegrationJobRefused(
      'INVALID_RESULT', 'a progress report names the claim it renews: claimGeneration and leaseOwner',
    );
  }
  if (!REPORTABLE_JOB_PHASES.includes(body.phase as never)) {
    throw new IntegrationJobRefused('INVALID_RESULT', `unknown phase ${body.phase}`);
  }
  const step = body.step ?? null;
  if (step != null && !INTEGRATION_JOB_STEPS.includes(step as never)) {
    throw new IntegrationJobRefused('INVALID_RESULT', `unknown step ${step}`);
  }
  const round = body.round ?? null;
  if (round != null && (!Number.isSafeInteger(round) || round < 1)) {
    throw new IntegrationJobRefused('INVALID_RESULT', `round must be an integer from 1, not ${round}`);
  }
  const check = body.check ?? null;
  let current: IntegrationJobCurrentCheck | null = null;
  if (check != null) {
    const name = check.name;
    if (name !== 'TASK_ACCEPTANCE' && name !== 'MERGE_CHECK' && name !== 'LANDING_CHECK') {
      throw new IntegrationJobRefused('INVALID_RESULT', `unknown check name ${name}`);
    }
    if (![check.index, check.count, check.budgetSeconds].every((n) => Number.isSafeInteger(n) && n >= 1)) {
      throw new IntegrationJobRefused(
        'INVALID_RESULT', 'a current check carries a positive integer index, count and budgetSeconds',
      );
    }
    const startedAt = new Date(check.startedAt);
    if (typeof check.startedAt !== 'string' || Number.isNaN(startedAt.getTime())) {
      throw new IntegrationJobRefused('INVALID_RESULT', `check.startedAt is not an instant: ${check.startedAt}`);
    }
    current = {
      name, index: check.index, count: check.count, budgetSeconds: check.budgetSeconds,
      startedAt: startedAt.toISOString(),
    };
  }
  const outputIdleMs = body.outputIdleMs ?? null;
  if (outputIdleMs != null && (!Number.isFinite(outputIdleMs) || outputIdleMs < 0)) {
    throw new IntegrationJobRefused('INVALID_RESULT', `outputIdleMs must be a non-negative number, not ${outputIdleMs}`);
  }
  // J12's push facts are the PUSH report's own, and nowhere else's — a later phase going by does
  // not describe a commit this job is about to push. Absent is "not measured".
  const onPush = body.phase === 'PUSH';
  return {
    claimGeneration: body.claimGeneration,
    leaseOwner: body.leaseOwner,
    phase: body.phase,
    step,
    round,
    check: current,
    outputIdleMs: outputIdleMs == null ? null : Math.round(outputIdleMs),
    testedSha: onPush ? reportSha(body.testedSha, 'testedSha') : null,
    testedTreeSha: onPush ? reportSha(body.testedTreeSha, 'testedTreeSha') : null,
    sourceSha: onPush ? reportSha(body.sourceSha, 'sourceSha') : null,
    targetShaBefore: onPush ? reportSha(body.targetShaBefore, 'targetShaBefore') : null,
  };
}

/** A commit a progress report names, or null when it names none. A malformed one is refused. */
function reportSha(value: unknown, field: string): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) {
    throw new IntegrationJobRefused('INVALID_RESULT', `${field} is not a full commit sha: ${String(value)}`);
  }
  return value;
}

/** The `current_check` a report replaces, read back in the shape it was stored with. */
function storedCurrentCheck(value: unknown): { name: string; index: number; startedAt: string } | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  return typeof row.name === 'string' && Number.isSafeInteger(row.index) && typeof row.startedAt === 'string'
    ? { name: row.name, index: row.index as number, startedAt: row.startedAt }
    : null;
}

/**
 * The facts a progress report carries, appended in the transaction that accepted it (§2.9 LS2).
 *
 * A PURE RENEWAL WRITES NOTHING: the pair (phase, step), the round and the check are compared with
 * what the row held before the statement, and only a change is a line. A check's start is the
 * runner's own `startedAt`, so the line sorts where the check really began even though it is
 * written when the first report naming it arrives.
 */
async function appendProgressEvents(
  tx: Prisma.TransactionClient,
  input: {
    jobId: string;
    runnerId: string;
    report: ReturnType<typeof progressReport>;
    before: {
      kind: string; phase: string | null; step: string | null; round: number | null; currentCheck: unknown;
      sourceRef: string; upstreamRef: string; targetRef: string;
    };
  },
): Promise<void> {
  const claim = Number(input.report.claimGeneration);
  const round = input.report.round;
  if (round !== null && round !== input.before.round) {
    await appendIntegrationJobEvent(tx, {
      jobId: input.jobId,
      key: `round:${claim}:${round}`,
      kind: 'ROUND',
      claim,
      round,
      phase: input.report.phase,
      data: { round },
      text: roundText(round, input.before.kind),
    });
  }
  if (input.report.phase !== input.before.phase || input.report.step !== input.before.step) {
    // The occurrence number is what keeps a step that starts twice inside one claim — a LAND_TASK's
    // re-fetch — from colliding with its own earlier line. It is computed under the row lock, and a
    // replayed report never reaches here (it changes nothing).
    const stepOrdinal = 1 + await tx.projectIntegrationJobEvent.count({
      where: { jobId: input.jobId, kind: 'STEP', claimGeneration: BigInt(claim) },
    });
    await appendIntegrationJobEvent(tx, {
      jobId: input.jobId,
      key: `step:${claim}:${round ?? 0}:${input.report.phase}:${input.report.step ?? 'none'}:${stepOrdinal}`,
      kind: 'STEP',
      claim,
      round,
      phase: input.report.phase,
      step: input.report.step,
      data: { phase: input.report.phase, step: input.report.step, round },
      text: stepText({
        phase: input.report.phase,
        step: input.report.step,
        sourceRef: input.before.sourceRef,
        upstreamRef: input.before.upstreamRef,
        targetRef: input.before.targetRef,
      }),
    });
  }
  const check = input.report.check;
  const prior = storedCurrentCheck(input.before.currentCheck);
  if (check && (prior?.name !== check.name || prior?.index !== check.index
      || prior?.startedAt !== check.startedAt)) {
    const runner = await tx.runner.findFirst({ where: { id: input.runnerId }, select: { name: true } });
    await appendIntegrationJobEvent(tx, {
      jobId: input.jobId,
      key: `check-start:${claim}:${round ?? 0}:${check.index}`,
      kind: 'CHECK_STARTED',
      claim,
      round,
      check: { name: check.name, index: check.index },
      phase: 'CHECK',
      data: {
        name: check.name,
        index: check.index,
        count: check.count,
        budgetSeconds: check.budgetSeconds,
        startedAt: check.startedAt,
      },
      text: checkStartedText(check, claim, runner?.name ?? null),
      at: new Date(check.startedAt),
    });
  }
}

/**
 * Why a progress report matched no row: the three answers §2.2 J-T4 gives a runner, each of which
 * makes it stop. A job of another account is answered as one that does not exist, exactly as the
 * release and result doors answer it; a terminal job is ALREADY_FINAL; anything else is a claim
 * that was taken over, released or abandoned (STALE_CLAIM).
 */
export async function progressRefusal(
  prisma: Pick<PrismaService, 'projectIntegrationJob'>,
  input: { jobId: string; ownerId?: string },
): Promise<IntegrationJobRefused> {
  const job = await prisma.projectIntegrationJob.findFirst({
    where: { id: input.jobId, ...(input.ownerId != null ? { ownerId: input.ownerId } : {}) },
    select: { state: true },
  });
  if (!job) return new IntegrationJobRefused('NOT_FOUND');
  if (isTerminalJobState(job.state)) return new IntegrationJobRefused('ALREADY_FINAL');
  return new IntegrationJobRefused('STALE_CLAIM');
}

/**
 * One chunk of a running check's output (POST /runner/integration-jobs/:jobId/output, contract
 * §2.2 J-T4, §2.9 LS2), written to `project_integration_job_log` under the claim it names.
 *
 * THE FENCE IS THE PROGRESS REPORT'S. The job row is taken FOR NO KEY UPDATE in the transaction,
 * matched on this runner, `RUNNING`, the exact (leaseOwner, claimGeneration), so a chunk from a claim
 * that was taken over, released or abandoned writes nothing and is told STALE_CLAIM; a terminal job
 * is ALREADY_FINAL; another account's job is 404. A takeover therefore cannot receive output from
 * the process it replaced, which is the same property a result has.
 *
 * FOR NO KEY UPDATE, NOT FOR UPDATE, for the progress report's reason: a chunk writes no column of
 * the job row, let alone a key, so it must not hold off the FOR KEY SHARE that a child row's foreign
 * key takes on the same row — the foreign key of a timeline fact or an item another transaction
 * writes beside the job does not wait on a chunk, nor a chunk on it. What the lock is there for is
 * unchanged: every door that moves the claim on writes the row, a DELETE of the job takes it FOR
 * UPDATE, and both conflict with FOR NO KEY UPDATE exactly as they did with FOR UPDATE.
 *
 * THE CAP IS APPLIED IN THE SAME TRANSACTION, after the insert: the check's chunks are read in seq
 * order, the first bytes up to the head cap and the last bytes up to the tail cap are kept, and every
 * chunk between them is deleted with its byte count (and any bytes it already marked) added to the
 * first retained tail row's `truncatedBytes`. Holding the job row while it trims serialises two
 * chunks of one check — FOR NO KEY UPDATE conflicts with itself — so two writers cannot each compute
 * a cap the other then exceeds.
 *
 * NOTHING ELSE IS WRITTEN: no job row column, no run_event (this is not a transcript event), no
 * session. The route is a job gate and never waits on a session lock (§2.9 LS2).
 *
 * A chunk whose seq is already stored is the chunk already stored: the insert is ON CONFLICT DO
 * NOTHING and the answer is still accepted, so a runner that resends after a lost answer does not
 * create a second copy or a failure.
 *
 * WHAT IS STORED IS NOT QUITE WHAT WAS SENT: no NUL, which PostgreSQL's text cannot hold and which made
 * this door answer 500, and nothing `redactCheckOutput` recognises. A chunk is read on its own here, so
 * a secret split across two of them is the runner's to catch, and it holds output back for that.
 */
export async function receiveIntegrationJobOutput(
  prisma: PrismaService,
  input: { jobId: string; runnerId: string; ownerId?: string; body: IntegrationJobOutputRequest },
): Promise<IntegrationJobOutputResponse> {
  const chunk = outputChunk(input.body);
  await withTransactionRetry(
    prisma,
    async (tx) => {
      const [job] = await tx.$queryRaw<Array<{ round: number }>>(Prisma.sql`
        SELECT COALESCE("round", 1)::int AS "round"
          FROM "project_integration_job"
         WHERE "id" = ${input.jobId}::uuid
           AND "runner_id" = ${input.runnerId}::uuid
           ${input.ownerId != null ? Prisma.sql`AND "owner_id" = ${input.ownerId}::uuid` : Prisma.empty}
           AND "state" = 'RUNNING'
           AND "claim_lease_owner" = ${chunk.leaseOwner}
           AND "claim_generation" = ${BigInt(chunk.claimGeneration)}
         FOR NO KEY UPDATE`);
      if (!job) throw await progressRefusal(tx, input);
      // The claim is ours: the chunk row. A resent seq inserts nothing, which is the idempotency
      // the key names; either way the trim below runs against the committed set.
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "project_integration_job_log"
               ("id", "job_id", "claim_generation", "round", "check_name", "check_index", "seq", "text")
        VALUES (gen_random_uuid(), ${input.jobId}::uuid, ${BigInt(chunk.claimGeneration)}, ${job.round},
                ${chunk.check.name}, ${chunk.check.index}, ${chunk.seq}, ${chunk.text})
        ON CONFLICT ("job_id", "claim_generation", "round", "check_name", "check_index", "seq")
        DO NOTHING`);
      await trimIntegrationJobLog(tx, {
        jobId: input.jobId,
        claimGeneration: chunk.claimGeneration,
        round: job.round,
        check: chunk.check,
      });
    },
    loggedRetry(logger, 'integrationJob.output'),
  );
  return { accepted: true };
}

/** What one upload's body must be, validated once, in the shape the row is written with. */
function outputChunk(body: IntegrationJobOutputRequest): {
  claimGeneration: string;
  leaseOwner: string;
  check: IntegrationJobOutputCheck;
  seq: number;
  text: string;
} {
  if (typeof body?.leaseOwner !== 'string' || body.leaseOwner === ''
      || typeof body?.claimGeneration !== 'string' || !/^\d{1,19}$/.test(body.claimGeneration)) {
    throw new IntegrationJobRefused(
      'INVALID_RESULT', 'an output chunk names the claim it belongs to: claimGeneration and leaseOwner',
    );
  }
  const name = body.check?.name;
  if (name !== 'TASK_ACCEPTANCE' && name !== 'MERGE_CHECK' && name !== 'LANDING_CHECK') {
    throw new IntegrationJobRefused('INVALID_RESULT', `unknown check name ${String(name)}`);
  }
  const index = body.check.index;
  if (!Number.isSafeInteger(index) || index < 1) {
    throw new IntegrationJobRefused('INVALID_RESULT', `check.index must be an integer from 1, not ${String(index)}`);
  }
  if (!Number.isSafeInteger(body.seq) || body.seq < 0) {
    throw new IntegrationJobRefused('INVALID_RESULT', `seq must be a non-negative integer, not ${String(body.seq)}`);
  }
  if (typeof body.text !== 'string') {
    throw new IntegrationJobRefused('INVALID_RESULT', 'text is the chunk itself');
  }
  // Measured again once redacted: a marker can be longer than what it replaces, and the table holds
  // the stored text to this same number. Far past anything a runner's 16 KiB chunk comes to.
  const tooLong = (text: string): boolean => Buffer.byteLength(text, 'utf8') > INTEGRATION_LOG_MAX_CHUNK_BYTES;
  const text = tooLong(body.text) ? body.text : redactCheckOutput(body.text);
  if (tooLong(text)) {
    throw new IntegrationJobRefused(
      'INVALID_RESULT',
      `one chunk carries at most ${INTEGRATION_LOG_MAX_CHUNK_BYTES} bytes`,
    );
  }
  return {
    claimGeneration: body.claimGeneration,
    leaseOwner: body.leaseOwner,
    check: { name, index },
    seq: body.seq,
    text,
  };
}

/**
 * Keep one check's output within its cap: the head and the tail stay, the middle goes, and the bytes
 * it held are recorded where a reader meets the gap.
 *
 * Chunks are the unit, not bytes, so a row that straddles the head (or tail) boundary is kept whole
 * and the retained total can exceed the cap by at most one chunk per side. The gap belongs on the
 * FIRST retained tail row, because that is where the head stops and the tail starts; a marker row
 * that itself later falls out of the tail takes its accumulated count with it into the new gap.
 */
async function trimIntegrationJobLog(
  tx: Prisma.TransactionClient,
  key: { jobId: string; claimGeneration: string; round: number; check: IntegrationJobOutputCheck },
): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string; seq: number; bytes: number; truncatedBytes: number }>>(Prisma.sql`
    SELECT "id", "seq", octet_length("text")::int AS "bytes", "truncated_bytes" AS "truncatedBytes"
      FROM "project_integration_job_log"
     WHERE "job_id" = ${key.jobId}::uuid
       AND "claim_generation" = ${BigInt(key.claimGeneration)}
       AND "round" = ${key.round}
       AND "check_name" = ${key.check.name}
       AND "check_index" = ${key.check.index}
     ORDER BY "seq" ASC`);
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  if (total <= INTEGRATION_LOG_HEAD_BYTES + INTEGRATION_LOG_TAIL_BYTES) return;
  const head = new Set<string>();
  let headBytes = 0;
  for (const row of rows) {
    if (headBytes >= INTEGRATION_LOG_HEAD_BYTES) break;
    head.add(row.id);
    headBytes += row.bytes;
  }
  const tail = new Set<string>();
  let tailBytes = 0;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (tailBytes >= INTEGRATION_LOG_TAIL_BYTES) break;
    tail.add(rows[i].id);
    tailBytes += rows[i].bytes;
  }
  // With both caps kept and the total above them, the tail always holds at least one row, so there is
  // always somewhere to record the gap.
  const marker = rows.find((row) => tail.has(row.id));
  const middle = rows.filter((row) => !head.has(row.id) && !tail.has(row.id));
  if (!marker || middle.length === 0) return;
  const gap = middle.reduce((sum, row) => sum + row.bytes + row.truncatedBytes, 0);
  await tx.projectIntegrationJobLog.deleteMany({ where: { id: { in: middle.map((row) => row.id) } } });
  await tx.projectIntegrationJobLog.update({
    where: { id: marker.id },
    data: { truncatedBytes: { increment: gap } },
  });
}

/** What a release came to when nothing was refused: back in the queue, or owed a CANCELLED end. */
export type IntegrationJobReleaseOutcome =
  /** Back in the queue — or, for an observation whose project already has one queued, ended
   *  SUPERSEDED by it (§10.4: one queued observation per project). */
  | { released: true; state?: 'QUEUED' | 'SUPERSEDED' }
  | { released: false; phase: IntegrationJobPhase | null };

/**
 * A claimed job handed back by the process that holds it (J-T11): a runner that is stopping, for a
 * job it never started or one it stopped before its push. Nothing was pushed under the claim, so the
 * job goes back to QUEUED for the next heartbeat that asks for work — on a stopping runner, its next
 * process — instead of staying RUNNING until the lease runs out ten minutes after its last report.
 *
 * ONE TRANSACTION (§2.9 LS2): the row moves back to QUEUED and the timeline's `RELEASED` fact is
 * written with it. Release is a fact of the job gate like any other — only the claim and the
 * takeover are the contract's after-commit exceptions — so the hand-back never leaves a row that
 * moved without its line. The fence is the claim the request names: the row is read FOR NO KEY
 * UPDATE under it, and a stop already asked answers `released: false` for the caller to end (J-T12).
 * The claim generation moves on, so a late report under the claim given back is refused
 * STALE_CLAIM; the lease and the step are cleared, which frees the serial key (J1); the first
 * `started_at` stays.
 */
export async function releaseIntegrationJob(
  prisma: PrismaService,
  input: { jobId: string; runnerId: string; ownerId?: string; body: IntegrationJobReleaseRequest },
): Promise<IntegrationJobReleaseOutcome> {
  const body = input.body;
  if (typeof body?.leaseOwner !== 'string' || body.leaseOwner === ''
      || typeof body.claimGeneration !== 'string' || !/^\d{1,19}$/.test(body.claimGeneration)) {
    throw new IntegrationJobRefused('INVALID_RESULT', 'a release names the claim it gives back: claimGeneration and leaseOwner');
  }
  const claimGeneration = BigInt(body.claimGeneration);
  return withTransactionRetry(prisma, async (tx) => {
    // An observation goes back into a queue that admits one per project (§10.4), and the enqueue
    // decides that under the binding's lock (rank 55): taken here too, before the job row (60).
    const [subject] = await tx.$queryRaw<Array<{ kind: string; projectId: string }>>(Prisma.sql`
      SELECT "kind", "project_id" AS "projectId" FROM "project_integration_job" WHERE "id" = ${input.jobId}::uuid`);
    if (subject?.kind === 'OBSERVE_LANDING') {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "project_codebase"
         WHERE "project_id" = ${subject.projectId}::uuid AND "slot" = 'primary'
         FOR UPDATE`);
    }
    const [held] = await tx.$queryRaw<Array<{
      state: string; runnerId: string | null; leaseOwner: string | null; claimGeneration: bigint;
      cancelRequestedAt: Date | null; phase: string | null; round: number | null;
      kind: string; serialKey: string;
    }>>(Prisma.sql`
      SELECT "state", "runner_id" AS "runnerId", "claim_lease_owner" AS "leaseOwner",
             "claim_generation" AS "claimGeneration", "cancel_requested_at" AS "cancelRequestedAt",
             "phase", "round", "kind", "serial_key" AS "serialKey"
        FROM "project_integration_job"
       WHERE "id" = ${input.jobId}::uuid
         ${input.ownerId != null ? Prisma.sql`AND "owner_id" = ${input.ownerId}::uuid` : Prisma.empty}
       FOR NO KEY UPDATE`);
    // Another account's job is answered as one that does not exist, exactly as the result route does.
    if (!held) throw new IntegrationJobRefused('NOT_FOUND');
    if (isTerminalJobState(held.state)) throw new IntegrationJobRefused('ALREADY_FINAL');
    if (held.state !== 'RUNNING' || held.runnerId !== input.runnerId
        || held.leaseOwner !== body.leaseOwner || held.claimGeneration !== claimGeneration) {
      throw new IntegrationJobRefused('STALE_CLAIM');
    }
    // A job somebody asked to stop is not handed back: a QUEUED row with a stop request is never
    // claimed, so the caller ends it through the result transaction (J-T12).
    if (held.cancelRequestedAt) {
      return {
        released: false,
        phase: INTEGRATION_JOB_PHASES.includes(held.phase as never) ? held.phase as IntegrationJobPhase : null,
      };
    }
    const runner = await tx.runner.findFirst({ where: { id: input.runnerId }, select: { name: true } });
    // §10.4: a project has at most one queued observation, and a later trigger may have queued it
    // while this one ran. That one looks at everything this one would have, from when it is claimed,
    // so the one handed back ends here rather than becoming a second.
    const [queuedObservation] = held.kind === 'OBSERVE_LANDING'
      ? await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id" FROM "project_integration_job"
           WHERE "serial_key" = ${held.serialKey} AND "kind" = 'OBSERVE_LANDING' AND "state" = 'QUEUED'
           LIMIT 1`)
      : [];
    await tx.projectIntegrationJob.updateMany({
      where: { id: input.jobId, state: 'RUNNING', claimGeneration },
      data: queuedObservation
        ? { state: 'SUPERSEDED', claimGeneration: { increment: 1 }, finishedAt: new Date() }
        : {
          state: 'QUEUED',
          phase: null,
          claimGeneration: { increment: 1 },
          claimLeaseOwner: null,
          claimedAt: null,
          heartbeatAt: null,
        },
    });
    await appendIntegrationJobEvent(tx, {
      jobId: input.jobId,
      key: `released:${claimGeneration.toString()}`,
      kind: 'RELEASED',
      claim: claimGeneration,
      round: held.round ?? null,
      actor: { type: 'RUNNER' },
      data: {
        claimGeneration: claimGeneration.toString(), runnerId: input.runnerId, runnerName: runner?.name ?? null,
        ...(queuedObservation ? { supersededBy: queuedObservation.id } : {}),
      },
      text: releasedText(Number(claimGeneration), runner?.name ?? null),
    });
    // §4.6 X-E5: handing the claim back answers the item about its silence, inside the same
    // transaction as the row and its timeline line — never a second one.
    await resolveLeaseExpiredItems(tx, input.jobId);
    return { released: true, state: queuedObservation ? 'SUPERSEDED' : 'QUEUED' };
  }, loggedRetry(logger, 'integrationJob.release'));
}

/** What the caller must do after the transaction that applied a result committed. */
export interface IntegrationResultAftermath {
  projectId: string;
  landedTaskId: string | null;
  /**
   * The exception items this result opened — and, for a fix task's landing, the item it fixes,
   * re-keyed for its coordinator (§4.4 X-D4 5) — by id, for the door that delivered the result to
   * hand over. By item rather than by task because a promotion job names no task (§3.4): the caller
   * is the only thing holding that row's id, and no read finds it by a task it does not have.
   */
  openItemIds: string[];
  /** An observation's result (§10.6 O-R1): every task whose landing it recorded, for J10. */
  landedTaskIds?: string[];
  /**
   * The `LANDED_WITHOUT_CONFIRMATION` items this result opened (§10.6 O-R3, §10.5 O-L6, and the
   * deploy-time pass's one item per project, §10.9), for the door that delivered the result to push
   * once after the commit (§7.6 V12, `MergeReceiptService.deliverProjectFactsAfterCommit`).
   */
  ownerItemIds?: string[];
  /** Set for an observation's own result, which has just looked at the line (O-T3 skips it). */
  observed?: boolean;
  /** The receipts this result wrote: a landing into main among them is a fact the wiki follows (`docs.follow`). */
  receiptIds?: string[];
  /** The promotion this result moved to MERGED, whose coordinator is told of the merge. */
  mergedPromotionId?: string | null;
  /** The landing candidate this result moved to LANDED, whose coordinator receives rev 47 PROJECT_MERGED_INTO_UPSTREAM. */
  mergedCandidateId?: string | null;
  /** The pull requests this result left waiting on GitHub (docs/design/protected-branch-landing.md §4.2 J-T14), for
   *  the pull request door to open after the commit. */
  pullRequestIds?: string[];
  /** The landing branch of an attempt stopped after it pushed one (J-T14 answered as J-T12), for the pull request door
   *  to delete after the commit (docs/design/protected-branch-landing.md §4.8). */
  abandonedLandingRef?: AbandonedLandingRef;
  /**
   * The project whose next promotion candidate is now worth looking for (§3.4 M-F1, M-F4), or null.
   *
   * After the commit rather than inside it, because the condition it tests is "the queue is empty",
   * and a queue is only empty of rows that committed. Re-derivable: the next landing asks again, and
   * nothing about the rows it reads expires.
   */
  /**
   * Agent-First Landing §7.1–7.2: committed result of a `PREPARE_CANDIDATE`, `LANDING_STEP_SHELL`,
   * or `LAND_CANDIDATE` job, handed to `LandingCandidateService.onIntegrationJobSettled` after commit.
   */
  candidateJobResult?: CandidateJobSettledEvent;
  /**
   * Agent-First Landing §5.1: project whose check-free `STAGE_TASK` just settled on a holding or
   * staging ref, so `LANDING_WORK_READY` is evaluated after commit.
   */
  stagedProjectId?: string | null;
  /**
   * Agent-First Landing §5.1: task whose `STAGE_TASK` targeted `refs/heads/project/<slug>` and
   * wrote a staging `SessionMergeReceipt`, unblocking J9 dependents immediately.
   */
  stagedBranchTaskId?: string | null;
  /**
   * Agent-First Landing §8.1 W7 re-entry: when a `STAGE_TASK` triggered by an author landing-fix
   * landed cleanly and atomically created the next `ProjectLandingCandidate` generation, the
   * candidate id and runner to wake for its queued `PREPARE_CANDIDATE` job.
   */
  w7ReentryCandidateId?: string | null;
  w7ReentryWakeRunnerIds?: string[];
  considerPromotionProjectId: string | null;
}

/**
 * Set only by the pull request door (docs/design/protected-branch-landing.md §4.2): GitHub answered about the attempt's
 * pull request and the server, not a runner, ends the attempt. J-T15: it merged — Orbit's merge or a person's on
 * GitHub — and the landing is written, its receipts saying `SERVER` and naming it. J-T16: a required check failed
 * (`CHECK_FAILED`, the GitHub check in `checks`). J-T17: the target moved (`ERROR / TARGET_MOVED`, `catchUp`). J-T19:
 * it was closed on GitHub (`ERROR / PULL_REQUEST_CLOSED`, `closedBy`). J-T20: its head is not Orbit's push
 * (`ERROR / PULL_REQUEST_HEAD_CHANGED`). The job is `PULL_REQUEST` and names this pull request.
 */
export interface IntegrationJobPullRequestEnd {
  pullRequestId: string;
  number: number;
  url: string;
  mergeMethod: string | null;
  mergedBy: string | null;
  /** J-T17: the next attempt is queued in this transaction; `counted` for a merge GitHub refused because the base
   *  moved (§4.5), not for a catch-up. */
  catchUp?: { counted: boolean };
  /** J-T19: who closed it on GitHub. */
  closedBy?: string | null;
}

/** What the pull request door may end an attempt as, beside J-T15's LANDED (§4.2). */
function pullRequestEndRefusal(state: string, errorCode: string | null | undefined, end: IntegrationJobPullRequestEnd): string | null {
  if (state === 'LANDED' || state === 'CHECK_FAILED') return end.catchUp ? 'only a moved target catches up' : null;
  if (state !== 'ERROR') return 'the pull request door writes a landing or one of its failures, and nothing else';
  if (errorCode === 'TARGET_MOVED') return end.catchUp ? null : 'a moved target names its catch-up';
  if (errorCode === 'PULL_REQUEST_CLOSED' || errorCode === 'PULL_REQUEST_HEAD_CHANGED') {
    return end.catchUp ? 'only a moved target catches up' : null;
  }
  return `the pull request door does not end an attempt with ${errorCode ?? 'no error code'}`;
}

/** K5: whether the task was filed to fix the OPEN baseline item (`ICB:`) of this serial key. */
async function taskFixesOpenBaselineItem(tx: Prisma.TransactionClient, taskId: string, serialKey: string): Promise<boolean> {
  const task = await tx.task.findUnique({ where: { id: taskId }, select: { fixesOpenItemId: true } });
  if (!task?.fixesOpenItemId) return false;
  const item = await tx.projectOpenItem.findUnique({
    where: { id: task.fixesOpenItemId }, select: { state: true, dedupeKey: true },
  });
  return item?.state === 'OPEN' && !!item.dedupeKey?.startsWith(`ICB:${serialKey}:`);
}

const PREPARE_CANDIDATE_MAX_CHANGED_PATHS = 500;
const PREPARE_CANDIDATE_MAX_PATH_CHARS = 512;
const PREPARE_CANDIDATE_MAX_DIFF_STAT_CHARS = 8 * 1024;
const PREPARE_CANDIDATE_MAX_DIFF_EXCERPT_CHARS = 24 * 1024;

interface PreparedCandidateDiffPayload {
  changedPaths: string[];
  diffStat?: string;
  diffExcerpt?: string;
  candidatePatchDigest?: string;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function sanitizeCandidatePatchDigest(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  return SHA256_HEX_RE.test(trimmed) ? trimmed : undefined;
}

function sanitizePreparedCandidateDiff(body: IntegrationJobResultRequest): PreparedCandidateDiffPayload | null {
  const changedPaths = Array.isArray(body.changedPaths)
    ? [...new Set(
        body.changedPaths
          .filter((p): p is string => typeof p === 'string')
          .map((p) => p.trim().replace(/^\.?\//u, ''))
          .filter((p) => p.length > 0 && p.length <= PREPARE_CANDIDATE_MAX_PATH_CHARS),
      )].sort().slice(0, PREPARE_CANDIDATE_MAX_CHANGED_PATHS)
    : [];
  const rawStat = typeof body.diffStat === 'string' && body.diffStat.trim()
    ? redactCheckOutput(body.diffStat).slice(0, PREPARE_CANDIDATE_MAX_DIFF_STAT_CHARS)
    : undefined;
  const rawExcerpt = typeof body.diffExcerpt === 'string' && body.diffExcerpt.trim()
    ? redactCheckOutput(body.diffExcerpt).slice(0, PREPARE_CANDIDATE_MAX_DIFF_EXCERPT_CHARS)
    : undefined;
  const candidatePatchDigest = sanitizeCandidatePatchDigest(body.candidatePatchDigest);
  if (changedPaths.length === 0 && !rawStat && !rawExcerpt && !candidatePatchDigest) return null;
  return {
    changedPaths,
    ...(rawStat ? { diffStat: rawStat } : {}),
    ...(rawExcerpt ? { diffExcerpt: rawExcerpt } : {}),
    ...(candidatePatchDigest ? { candidatePatchDigest } : {}),
  };
}

/**
 * Apply one finished job (J-T5, J-T6, J-T7).
 *
 * Everything that follows from the job's terminal state is written in the SAME transaction as that
 * state: the receipt for a landing, the exception item for a failure. A reader of the row therefore
 * never sees a landed job with no receipt or a conflicted one with nobody assigned, whatever the
 * process does next — and the two post-commit edges (delivering the item, dispatching what the
 * landing released) are re-derivable from the committed rows if this process dies before them.
 */
export async function applyIntegrationJobResult(
  prisma: PrismaService,
  /**
   * `ownerId`, the reporting runner's owner: another account's job is answered as one that does not
   * exist. `projectId` is set only by the abandon door, which addresses a job under a project; the
   * result route names the job alone.
   */
  input: {
    jobId: string; projectId?: string; runnerId?: string; ownerId?: string;
    body: IntegrationJobResultRequest;
  },
  onRetry?: Parameters<typeof withTransactionRetry>[2],
  /** Set only by the abandon door (J-T10): the platform, not a runner, writes this terminal state. */
  platformEnd?: IntegrationJobPlatformEnd,
  /** Set only by the pull request door (J-T15): GitHub merged the attempt's pull request. */
  pullRequestEnd?: IntegrationJobPullRequestEnd,
): Promise<{ answer: IntegrationJobResultResponse; after: IntegrationResultAftermath | null }> {
  let body = input.body;
  const state = body?.state;
  // docs/design/protected-branch-landing.md §4.2 J-T14: PULL_REQUEST is a runner's answer that is not final — the
  // landing waits for GitHub — and it is taken here, behind the same fence as every result.
  const waitsOnPullRequest = state === 'PULL_REQUEST' && !platformEnd && !pullRequestEnd;
  if (!REPORTABLE_JOB_STATES.includes(state as never) || (!isTerminalJobState(state) && !waitsOnPullRequest)) {
    throw new IntegrationJobRefused('INVALID_RESULT', `${state} is not a result`);
  }
  const pullRequestMisfit = pullRequestEnd ? pullRequestEndRefusal(state, body.errorCode, pullRequestEnd) : null;
  if (pullRequestMisfit) throw new IntegrationJobRefused('INVALID_RESULT', pullRequestMisfit);
  // A required check GitHub ran on a pull request is the server's to record (J-T16), never a runner's to report.
  if (!pullRequestEnd && (body.checks ?? []).some((check) => check.name === 'GITHUB_CHECK')) {
    throw new IntegrationJobRefused('INVALID_RESULT', 'GITHUB_CHECK is recorded by the server, not reported by a runner');
  }
  for (const check of body.checks ?? []) {
    if (check.skipped === undefined) continue;
    const pathsExempt = check.skipped === 'PATHS_EXEMPT' && check.reason === undefined
      && Array.isArray(check.files) && check.files.length > 0
      && check.files.every((file) => typeof file === 'string' && file.length > 0);
    const taskExempt = check.skipped === 'TASK_EXEMPT' && check.files === undefined
      && typeof check.reason === 'string' && check.reason.trim() !== ''
      && check.reason.length <= 280;
    if (check.name !== 'LANDING_CHECK' || !(pathsExempt || taskExempt)) {
      throw new IntegrationJobRefused('INVALID_RESULT',
        'a skipped landing check names PATHS_EXEMPT and its files, or TASK_EXEMPT and its reason');
    }
  }
  if (body.baselineRed === true && (state !== 'CHECK_FAILED'
    || !body.checks?.some((check) => check.scope === 'BASELINE'))) {
    throw new IntegrationJobRefused('INVALID_RESULT', 'baselineRed requires CHECK_FAILED and a BASELINE check');
  }
  // J2, said before the database says it, so the runner gets the reason rather than a constraint. A pull request
  // GitHub merged onto a target that moved meanwhile is §4.4's one recorded exception, which only the pull request
  // door writes, beside the item that asks for the project's check on the target.
  if (state === 'LANDED' && (!body.landedTreeSha || (body.landedTreeSha !== body.testedTreeSha && !pullRequestEnd))) {
    throw new IntegrationJobRefused(
      'INVALID_RESULT',
      'a LANDED result must name a landed tree equal to the tested one',
    );
  }
  // §10.6 O-S3: what an observation saw, read whole before anything is decided on it.
  if (state === 'OBSERVED') {
    const unreadable = observedResultRefusal(body);
    if (unreadable) throw new IntegrationJobRefused('INVALID_RESULT', unreadable);
  }

  const applied = await withTransactionRetry(prisma, async (tx) => {
    // Found among the reporting runner's owner's jobs only, before anything about it is answered: a
    // runner of another account is told neither that the job exists, nor the state it ended in, nor
    // that it is still live — an id that names nothing is what it gets (T2 of the tenant isolation
    // census). A runner of the same owner meets the claim fence below, as J-T3 has it.
    const job = await tx.projectIntegrationJob.findFirst({
      where: {
        id: input.jobId,
        ...(input.projectId != null ? { projectId: input.projectId } : {}),
        ...(input.ownerId != null ? { ownerId: input.ownerId } : {}),
      },
      select: {
        id: true, projectId: true, ownerId: true, kind: true, state: true,
        taskId: true, sessionId: true, promotionId: true, targetRef: true, sourceRef: true,
        upstreamRef: true,
        // J12: the queue the job belongs to, which is the scope an unknown push is repaired on.
        serialKey: true,
        codebaseId: true, cancelRequestedAt: true,
        claimLeaseOwner: true, claimGeneration: true, runnerId: true, claimedAt: true,
        // The columns J-T10's gate and J12's answer are read from: the phase the job stopped at,
        // the protocol the current claim was made under, and whether that claim recorded a PUSH.
        phase: true, progressProtocol: true, pushReportedGeneration: true,
        generation: true, retryOfJobId: true, retryFailureClass: true, retryReason: true,
        retryRequestedBySessionId: true,
        retryRequestedByUserId: true,
        // 0393: what this generation ran instead of its merge check, so the failure it goes on to
        // open can say so — a red reported by a landing whose check never ran must not read as a
        // check that failed.
        skipMergeCheck: true, skipReason: true, skipApprovedByUserId: true, skipApprovalId: true,
        // §2.9 LS1 / §4.2: the landing subject this attempt belongs to, whose session the item it
        // opens names, and the round this claim last reported (the failure's own round).
        landingId: true, round: true,
        // docs/design/protected-branch-landing.md §4.2: how the attempt was handed out to land, and the pull request
        // it waits on.
        landVia: true, landingRef: true, pullRequestId: true,
        // §5.2: the claim generation the owner's token was answered for, which a Push as me landing is judged by.
        ownerTokenGeneration: true,
        confirmedAutomatically: true,
      },
    });
    if (!job) throw new IntegrationJobRefused('NOT_FOUND');
    /**
     * J-T10's common gate, decided in THIS transaction and before anything is written: the caller
     * is the project's current coordinator (the runner door), the job is RUNNING, and its claim's
     * lease has expired by §7.2 V6's one definition (read through `readInFlightJobs`, which also
     * knows that a job waiting on this runner's local lock is not timed out). No retry door's item
     * ownership, Automatic switch or owner-blocker rule applies: an abandoned job is not a failure
     * anybody is deciding, it is a runner that will never report again.
     */
    let platformHeartbeatAt: Date | null | undefined;
    if (platformEnd) {
      const project = await tx.project.findFirst({
        where: { id: job.projectId, ownerId: job.ownerId },
        select: { coordinatorSessionId: true },
      });
      if (!project) throw new IntegrationAbandonRefused('NOT_FOUND');
      if (platformEnd.by === 'coordinator'
          && (!platformEnd.sessionId || project.coordinatorSessionId !== platformEnd.sessionId)) {
        throw new IntegrationAbandonRefused('COORDINATOR_ONLY',
          'only the conversation this project is coordinated from may abandon one of its jobs. '
          + 'A task\'s own run does not decide what happens to the work it finished, and another '
          + 'project\'s coordinator does not decide this one\'s.');
      }
      if (job.state !== 'RUNNING') {
        throw new IntegrationAbandonRefused('NOT_RUNNING',
          `this job is ${job.state}, not RUNNING: there is no claim to abandon. A queued job is `
          + 'stopped by the stop door, and a finished one has already been written down.');
      }
      const [silent] = await readInFlightJobs(tx, job.projectId, job.id);
      if (!silent || silent.state !== 'RUNNING') {
        throw new IntegrationAbandonRefused('NOT_RUNNING',
          'this job stopped being RUNNING while the abandon was being decided: there is no claim '
          + 'left to abandon. Read the job again.');
      }
      if (!silent.timedOut) {
        throw new IntegrationAbandonRefused('LEASE_LIVE',
          'this job\'s runner is still reporting: its lease has not expired, so the work is not '
          + 'lost and abandoning it would end a job somebody is working on. Wait for its result, or '
          + 'stop it if it must not go on.');
      }
      // The gate's own answer, and the answer J12 gives for this kind and claim. Anything that
      // may have pushed says so: only a CHECK_PROMOTION, or a landing whose current claim is v2
      // and recorded no PUSH, may claim nothing was pushed.
      const errorCode = timedOutErrorCode(job);
      const pushRecorded = pushBoundaryPassed(job);
      platformHeartbeatAt = silent.heartbeatAt;
      body = {
        ...body,
        claimGeneration: job.claimGeneration.toString(),
        leaseOwner: job.claimLeaseOwner ?? '',
        ...(job.phase ? { phase: job.phase as IntegrationJobPhase } : {}),
        errorCode,
        errorDetail: {
          abandoned: true,
          by: platformEnd.by,
          ...(platformEnd.sessionId ? { sessionId: platformEnd.sessionId } : {}),
          ...(platformEnd.reason ? { reason: platformEnd.reason } : {}),
          phase: job.phase,
          lastReportAt: (silent.heartbeatAt ?? job.claimedAt ?? new Date()).toISOString(),
          limitSeconds: silent.limitSeconds,
          runnerName: silent.runnerName,
          pushRecorded,
          pushOutcome: abandonPushOutcome(errorCode),
        },
      };
    }
    if (isTerminalJobState(job.state)) {
      if (platformEnd) {
        throw new IntegrationAbandonRefused('NOT_RUNNING', 'this job is already terminal');
      }
      // Not an error the runner has to do anything about: a result whose response was lost is
      // resent, and the second copy finds the job already written down.
      return {
        answer: { accepted: false, state: job.state as never, receiptIds: [], openItemId: null },
        after: null,
      };
    }
    if (pullRequestEnd) {
      // J-T15's fence: the attempt waits on this very pull request. No runner holds it, so there is no claim to
      // check; a job that has moved on (another generation, a stop) is not this door's to land.
      if (job.state !== 'PULL_REQUEST' || job.pullRequestId !== pullRequestEnd.pullRequestId) {
        throw new IntegrationJobRefused('STALE_CLAIM', 'the job no longer waits on this pull request');
      }
      body = { ...body, claimGeneration: job.claimGeneration.toString(), leaseOwner: job.claimLeaseOwner ?? '' };
      // J-T17 for a task's own landing queues its next generation below, which `queueLandingRetry` does under the
      // task's row lock (rank 50) — taken here, before this transaction's first rank-60 write, as DONE takes it.
      if (pullRequestEnd.catchUp && job.kind === 'LAND_TASK' && job.taskId) {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "task" WHERE "id" = ${job.taskId}::uuid FOR UPDATE`);
      }
    } else if (!platformEnd && (
      job.claimLeaseOwner !== body.leaseOwner
      || job.claimGeneration !== BigInt(body.claimGeneration)
      || (input.runnerId != null && job.runnerId !== input.runnerId)
    )) {
      throw new IntegrationJobRefused('STALE_CLAIM');
    }
    if (waitsOnPullRequest) {
      const sessionWorkspace = job.sessionId
        ? (await tx.session.findFirst({
          where: { id: job.sessionId },
          select: { workspace: { select: { id: true, githubRepoId: true, githubInstallationId: true } } },
        }))?.workspace ?? null
        : null;
      const workspace = sessionWorkspace ?? (job.kind === 'LAND_CANDIDATE'
        ? (await tx.project.findFirst({
            where: { id: job.projectId, ownerId: job.ownerId },
            select: { coordinatorWorkspace: { select: { id: true, githubRepoId: true, githubInstallationId: true } } },
          }))?.coordinatorWorkspace ?? null
        : null);
      // J-T14 (docs/design/protected-branch-landing.md §4.2). A stop asked of this claim is answered as the stop it
      // is: the landing branch was pushed and the target was not, so the attempt ends CANCELLED by the ordinary
      // door (J-T12) rather than opening a pull request nobody wants (J-T18 keeps one that is already open).
      if (job.cancelRequestedAt !== null) {
        throw new CancelInsteadOfPullRequest(
          job.landingId && job.landingRef && workspace?.githubRepoId && workspace.githubInstallationId
            ? {
                landingId: job.landingId, headRef: job.landingRef,
                githubRepoId: workspace.githubRepoId, installationId: workspace.githubInstallationId,
              }
            : null,
        );
      }
      const refusal = pullRequestResultRefusal(job, body);
      if (refusal) throw new IntegrationJobRefused('INVALID_RESULT', refusal);
      if (!workspace?.githubRepoId || !workspace.githubInstallationId) {
        throw new IntegrationJobRefused('INVALID_RESULT',
          'the attempt\'s workspace was not cloned from GitHub, so it has no pull request to land through');
      }
      const checks = clipChecks(body.checks ?? []);
      const { pullRequestId } = await recordPullRequestResult(tx, job, body, checks, {
        id: workspace.id, githubRepoId: workspace.githubRepoId, githubInstallationId: workspace.githubInstallationId,
      });
      // Agent-First Landing §7.5: atomically transition LANDING -> PULL_REQUEST (releasing the J1
      // partial unique index while GitHub CI/reviews wait).
      if (job.kind === 'LAND_CANDIDATE' && job.landingId) {
        const moved = await tx.projectLandingCandidate.updateManyAndReturn({
          where: { landingId: job.landingId, ownerId: job.ownerId, state: 'LANDING' },
          data: { state: 'PULL_REQUEST', pullRequestId },
          select: { id: true },
        });
        for (const candidate of moved) await followCandidateInTx(tx, candidate.id);
      }
      await appendCheckResultEvents(tx, { job, checks: checks.filter(isRunnerCheck), finishedAt: new Date() });
      // The claim is over (§4.6 X-E5): no runner holds the job now, so an item about its silence is answered.
      await resolveLeaseExpiredItems(tx, job.id);
      return {
        answer: { accepted: true, state: 'PULL_REQUEST' as never, receiptIds: [], openItemId: null },
        after: {
          projectId: job.projectId, landedTaskId: null, openItemIds: [], considerPromotionProjectId: null,
          pullRequestIds: [pullRequestId],
          ...(job.kind === 'LAND_CANDIDATE'
            ? {
                candidateJobResult: {
                  jobId: job.id,
                  ownerId: job.ownerId,
                  projectId: job.projectId,
                  landingId: job.landingId,
                  kind: 'LAND_CANDIDATE' as const,
                  state: 'PULL_REQUEST',
                  upstreamSha: body.upstreamSha ?? null,
                  testedSha: body.testedSha ?? null,
                  testedTreeSha: body.testedTreeSha ?? null,
                  landedSha: null,
                  pullRequestId,
                  errorCode: null,
                  errorDetail: null,
                  conflicts: [],
                  checks,
                },
              }
            : {}),
        },
      };
    }
    if (body.baselineRed === true && job.kind !== 'LAND_TASK') {
      throw new IntegrationJobRefused('INVALID_RESULT', 'only LAND_TASK may report baselineRed');
    }
    if (body.baselineRed === true) {
      const validSha = (sha: unknown): sha is string => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha);
      if (![body.upstreamSha, body.targetShaBefore, body.checks?.find((check) => check.scope === 'BASELINE')?.treeSha]
        .every(validSha)) {
        // K3 runners predate treeSha. Without complete provenance, keep their original per-job
        // failure rather than rejecting the result or opening a hold we cannot reliably identify.
        body = {
          ...body,
          baselineRed: false,
          upstreamSha: validSha(body.upstreamSha) ? body.upstreamSha : undefined,
          targetShaBefore: validSha(body.targetShaBefore) ? body.targetShaBefore : undefined,
        };
      }
    }

    // §10.6: OBSERVED and OBSERVE are an observation's alone, and an observation ends only OBSERVED,
    // ERROR or CANCELLED — said by the kind of the row, now that it is read.
    if (job.kind !== 'LAND_TASK' && body.checks?.some((check) => check.skipped !== undefined)) {
      throw new IntegrationJobRefused('INVALID_RESULT', 'only LAND_TASK may skip a landing check');
    }
    const misfit = observationRefusal(job.kind, { state, phase: body.phase ?? null });
    if (misfit) throw new IntegrationJobRefused('INVALID_RESULT', misfit);
    // O-J3: an observation that looked writes what it saw, task by task, with its terminal state.
    if (job.kind === 'OBSERVE_LANDING' && state === 'OBSERVED') {
      const observed = await applyObservedResult(tx, {
        id: job.id,
        projectId: job.projectId,
        ownerId: job.ownerId,
        targetRef: job.targetRef,
        upstreamRef: job.upstreamRef,
        claimGeneration: job.claimGeneration,
        round: job.round ?? null,
        generation: job.generation,
      }, body);
      return {
        answer: { accepted: true, state: 'OBSERVED' as never, receiptIds: observed.receiptIds, openItemId: null },
        after: {
          projectId: job.projectId,
          landedTaskId: null,
          landedTaskIds: observed.landedTaskIds,
          openItemIds: observed.openItemIds,
          ownerItemIds: observed.ownerItemIds,
          // M-F1: a receipt on a project branch moved the line, as a landing does.
          considerPromotionProjectId: observed.receiptIds.length > 0 ? job.projectId : null,
          observed: true,
          receiptIds: observed.receiptIds,
        },
      };
    }
    // Agent-First Landing §7.1–7.2, §7.5: record terminal candidate job result, write M9 per-task
    // SessionMergeReceipt rows atomically on LAND_CANDIDATE LANDED (direct push or J-T15 PR merge,
    // preserving protected-branch-landing.md §4.4 post-merge J2 exception), and hand off post-commit
    // settlement & wakes to `LandingCandidateService.onIntegrationJobSettled` and `MergeReceiptService`.
    if (isCandidateJobKind(job.kind)) {
      const checks = clipChecks(body.checks ?? []);
      const now = new Date();
      let candidateReceiptIds: string[] = [];
      let candidateLandedTaskIds: string[] = [];
      let mergedCandidateId: string | null = null;
      let candidateOpenItemId: string | null = null;
      let candidateHandedTo: ResultHandedTo | null = null;
      const pushedAs = state === 'LANDED' && !pullRequestEnd ? pushedAsOwnerOf(job, body) : null;
      // J12's repairs, found before anything is locked, and the sessions their receipts and this landing's own clear
      // taken in one statement before the candidate row (rank 30 before 60), as the other landings take them below.
      const repairs = await planUnknownPushRepairs(tx, {
        jobId: job.id,
        ownerId: job.ownerId,
        serialKey: job.serialKey,
        checks: Array.isArray(body.unknownPushes) ? body.unknownPushes : [],
      });
      let recoveryHeld: ReadonlySet<string> | undefined;
      if (repairs.length > 0) {
        const landed = state === 'LANDED' || state === 'ALREADY_LANDED' ? await landedCandidateOf(tx, job) : null;
        recoveryHeld = await MergeReceiptService.lockLandedRecoveries(tx, [
          ...repairs.flatMap((repair) => repair.sessionIds),
          ...(landed ? (await candidateReceiptSubjectIds(tx, landed)).sessionIds : []),
        ]);
      }

      if (job.kind === 'LAND_CANDIDATE' && job.landingId && (state === 'LANDED' || state === 'ALREADY_LANDED')) {
        const [candidate] = await tx.$queryRaw<Array<{
          id: string;
          ownerId: string;
          projectId: string;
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
        }>>(Prisma.sql`
          SELECT "id", "owner_id" AS "ownerId", "project_id" AS "projectId", "codebase_id" AS "codebaseId",
                 "landing_id" AS "landingId", "upstream_ref" AS "upstreamRef",
                 "source_task_ids" AS "sourceTaskIds", "source_commits" AS "sourceCommits",
                 "base_sha" AS "baseSha", "candidate_commit_sha" AS "candidateCommitSha",
                 "candidate_tree_sha" AS "candidateTreeSha", "candidate_ref" AS "candidateRef",
                 "state", "created_at" AS "createdAt"
            FROM "project_landing_candidate"
           WHERE "landing_id" = ${job.landingId}::uuid
             AND "owner_id" = ${job.ownerId}::uuid
           ORDER BY "created_at" DESC
           LIMIT 1
           FOR UPDATE`);

        if (candidate && (candidate.state === 'LANDING' || candidate.state === 'PULL_REQUEST')) {
          // J2 invariant: verified candidateTreeSha must equal landedTreeSha unless GitHub merged
          // a PR onto a target that moved in between (protected-branch-landing.md §4.4).
          if (
            state === 'LANDED'
            && !pullRequestEnd
            && candidate.candidateTreeSha
            && body.landedTreeSha !== candidate.candidateTreeSha
          ) {
            throw new IntegrationJobRefused(
              'INVALID_RESULT',
              `landedTreeSha (${body.landedTreeSha ?? 'null'}) does not match verified candidateTreeSha (${candidate.candidateTreeSha}) (J2)`,
            );
          }

          const effectiveLandedSha = body.landedSha ?? candidate.candidateCommitSha;
          if (effectiveLandedSha) {
            const policy = await tx.projectLandingPolicy.findUnique({
              where: { projectId: candidate.projectId },
              select: { authority: true },
            });
            const written = await writeCandidateLandedReceiptsInTx(tx, {
              candidate: { ...candidate, landingId: job.landingId },
              jobId: job.id,
              state,
              landedSha: effectiveLandedSha,
              targetShaBefore: body.targetShaBefore ?? candidate.baseSha,
              testedTreeSha: body.testedTreeSha ?? candidate.candidateTreeSha,
              landedTreeSha: body.landedTreeSha ?? body.testedTreeSha ?? candidate.candidateTreeSha,
              confirmedAutomatically: policy?.authority === 'AUTOMATIC',
              recoveryHeld,
              ...(pullRequestEnd ? { pullRequest: pullRequestReceipt(pullRequestEnd) } : {}),
              ...(pushedAs ? { pushedAs } : {}),
            });
            candidateReceiptIds = written.receiptIds;
            candidateLandedTaskIds = written.landedTaskIds;
          }

          await tx.projectLandingCandidate.update({
            where: { id: candidate.id },
            data: {
              state: 'LANDED',
              landedSha: effectiveLandedSha ?? null,
              settledAt: now,
            },
            select: { id: true },
          });
          await followCandidateInTx(tx, candidate.id, now);
          mergedCandidateId = candidate.id;
        }
      }

      const upstreamMovedCommits = await enrichUpstreamMovedCommits(tx, {
        ownerId: job.ownerId,
        serialKey: job.serialKey,
        moved: body.upstreamMovedCommits ?? null,
      });
      candidateReceiptIds = [...candidateReceiptIds, ...await recoverUnknownPushReceipts(repairs, recoveryHeld)];

      const terminalCandidateJobData = {
        state,
        ...(body.phase !== undefined ? { phase: body.phase } : {}),
        ...(body.upstreamSha !== undefined ? { upstreamSha: body.upstreamSha } : {}),
        ...(body.testedSha !== undefined ? { testedSha: body.testedSha } : {}),
        ...(body.testedTreeSha !== undefined ? { testedTreeSha: body.testedTreeSha } : {}),
        ...(body.landedSha !== undefined ? { landedSha: body.landedSha } : {}),
        ...(body.landedTreeSha !== undefined ? { landedTreeSha: body.landedTreeSha } : {}),
        conflicts: Array.isArray(body.conflicts) ? body.conflicts : [],
        checks: checks as unknown as Prisma.InputJsonValue,
        errorCode: body.errorCode ?? null,
        errorDetail: body.errorDetail !== undefined
          ? (redactFailureDetail(body.errorDetail) as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        upstreamMovedCommits: (upstreamMovedCommits ?? undefined) as Prisma.InputJsonValue | undefined,
        receiptIds: candidateReceiptIds,
        finishedAt: now,
        updatedAt: now,
      };

      if (platformEnd) {
        // J-T10's compare-and-set, as every other kind's below: still RUNNING under the claim and at the heartbeat the
        // lease expiry was read from, and the generation moves on so a late report or result is refused.
        const ended = await tx.projectIntegrationJob.updateMany({
          where: {
            id: job.id, state: 'RUNNING', claimGeneration: job.claimGeneration, heartbeatAt: platformHeartbeatAt ?? null,
          },
          data: { ...terminalCandidateJobData, claimGeneration: { increment: 1 } },
        });
        if (ended.count !== 1) {
          throw new IntegrationAbandonRefused('LEASE_LIVE',
            'this job\'s runner reported again while the abandon was being decided, so its claim is '
            + 'not expired any more. Read the job again.');
        }
      } else if (pullRequestEnd) {
        const updated = await tx.projectIntegrationJob.updateMany({
          where: { id: job.id, state: 'PULL_REQUEST', pullRequestId: pullRequestEnd.pullRequestId },
          data: terminalCandidateJobData,
        });
        if (updated.count !== 1) {
          throw new IntegrationJobRefused('STALE_CLAIM', 'the job no longer waits on this pull request');
        }
        if (state === 'LANDED') {
          await tx.githubPullRequest.update({
            where: { id: pullRequestEnd.pullRequestId },
            data: {
              state: 'MERGED',
              mergedSha: body.landedSha ?? null,
              mergedBy: pullRequestEnd.mergedBy,
              mergeMethod: pullRequestEnd.mergeMethod,
              mergedAt: now,
              observedAt: now,
              condition: null,
            },
          });
          // protected-branch-landing.md §4.4: record post-merge J2 exception ONLY on LANDED (J-T15)
          // when GitHub's merged tree differs from the tested tree.
          if (body.landedTreeSha && body.testedTreeSha && body.landedTreeSha !== body.testedTreeSha) {
            const landingSessionId = job.landingId
              ? (await tx.projectLanding.findUnique({ where: { id: job.landingId }, select: { sessionId: true } }))?.sessionId ?? null
              : null;
            const targetBranch = shortBranchName(job.targetRef);
            const opened = await recordIntegrationFailure(tx, {
              projectId: job.projectId,
              ownerId: job.ownerId,
              jobId: job.id,
              taskId: null,
              sessionId: job.sessionId,
              promotionId: null,
              state: 'ERROR',
              title: `Run the project's check on ${targetBranch}: pull request #${pullRequestEnd.number} merged onto a ${targetBranch} that had moved`,
              dedupeKey: `IE:pull-request-tree:${job.id}`,
              payload: failurePayload('ERROR', {
                kind: job.kind,
                phase: 'VERIFY',
                targetRef: job.targetRef,
                targetSha: body.targetShaBefore ?? null,
                conflicts: [],
                checks,
                checkBudgets: null,
                errorCode: 'LANDED_TREE_MISMATCH',
                errorDetail: {
                  detail: `GitHub merged pull request #${pullRequestEnd.number} after ${targetBranch} moved, so the tree on `
                    + `${targetBranch} is not the one Orbit's checks passed on. The work is on ${targetBranch}; run the `
                    + 'project\'s check there.',
                  pullRequest: { number: pullRequestEnd.number, url: pullRequestEnd.url },
                  expectedTree: body.testedTreeSha ?? null,
                  actualTree: body.landedTreeSha ?? null,
                  landedSha: body.landedSha ?? null,
                },
                upstreamMovedCommits: null,
                outdatedRunner: null,
                candidateSourceKind: null,
                landingSessionId,
                round: job.round ?? null,
                generation: job.generation,
                retry: null,
                skippedCheck: null,
              }),
            });
            if (opened) {
              candidateOpenItemId = opened.itemId;
              candidateHandedTo = { itemId: opened.itemId, assignee: opened.assignee, itemKind: 'INTEGRATION_ERROR' };
            }
          }
        } else if (body.errorCode === 'PULL_REQUEST_CLOSED') {
          await tx.githubPullRequest.update({
            where: { id: pullRequestEnd.pullRequestId },
            data: { state: 'CLOSED', closedBy: pullRequestEnd.closedBy ?? null, closedAt: now, condition: null },
          });
        }
      } else {
        await tx.projectIntegrationJob.update({
          where: { id: job.id },
          data: terminalCandidateJobData,
          select: { id: true },
        });
      }

      if (job.kind === 'PREPARE_CANDIDATE') {
        await recordRetiredCandidateRefsDeletedInTx(tx, {
          ownerId: job.ownerId,
          codebaseId: job.codebaseId,
          jobId: job.id,
          refs: body.retiredCandidateRefsDeleted,
          now,
        });
      }

      const preparedDiff = job.kind === 'PREPARE_CANDIDATE' && state === 'READY'
        ? sanitizePreparedCandidateDiff(body)
        : null;
      if (preparedDiff) {
        const count = preparedDiff.changedPaths.length;
        await appendIntegrationJobEvent(tx, {
          jobId: job.id,
          key: 'prepare-diff',
          kind: 'RESULT',
          claim: job.claimGeneration,
          phase: body.phase ?? 'VERIFY',
          actor: { type: 'RUNNER' },
          data: {
            changedPaths: preparedDiff.changedPaths,
            ...(preparedDiff.diffStat ? { diffStat: preparedDiff.diffStat } : {}),
            ...(preparedDiff.diffExcerpt ? { diffExcerpt: preparedDiff.diffExcerpt } : {}),
            ...(preparedDiff.candidatePatchDigest ? { candidatePatchDigest: preparedDiff.candidatePatchDigest } : {}),
          },
          text: count > 0
            ? `Prepared candidate diff (${count} ${count === 1 ? 'file' : 'files'} changed).`
            : 'Prepared candidate diff.',
          at: now,
        });
      }

      await resolveLeaseExpiredItems(tx, job.id, leaseItemResolver(platformEnd, job.ownerId));
      // §2.9 LS2: a landing's answer, with who it was pushed as and the rules GitHub let it past. The timeline is the one
      // record of that for a candidate of commits alone, which writes no receipt. The jobs that prepare and verify a
      // candidate say their own answers; what they have in common with a landing is being abandoned.
      if (job.kind === 'LAND_CANDIDATE' || platformEnd) {
        await appendResultEvents(tx, {
          job,
          requestedState: state,
          effectiveState: state,
          body,
          checks,
          upstreamMovedCommits,
          platformEnd,
          pullRequestEnd,
          pushedAs,
          handedTo: candidateHandedTo,
          finishedAt: now,
        });
      }
      return {
        answer: {
          accepted: true,
          state: state as never,
          receiptIds: candidateReceiptIds,
          openItemId: candidateOpenItemId,
        },
        after: {
          projectId: job.projectId,
          landedTaskId: null,
          ...(candidateLandedTaskIds.length > 0 ? { landedTaskIds: candidateLandedTaskIds } : {}),
          openItemIds: candidateOpenItemId ? [candidateOpenItemId] : [],
          considerPromotionProjectId: null,
          receiptIds: candidateReceiptIds,
          ...(mergedCandidateId ? { mergedCandidateId } : {}),
          candidateJobResult: {
            jobId: job.id,
            ownerId: job.ownerId,
            projectId: job.projectId,
            landingId: job.landingId,
            kind: job.kind,
            state,
            upstreamSha: body.upstreamSha ?? null,
            testedSha: body.testedSha ?? null,
            testedTreeSha: body.testedTreeSha ?? null,
            landedSha: body.landedSha ?? null,
            pullRequestId: job.pullRequestId ?? pullRequestEnd?.pullRequestId ?? null,
            errorCode: body.errorCode ?? null,
            errorDetail: body.errorDetail,
            conflicts: Array.isArray(body.conflicts) ? body.conflicts : [],
            checks,
            ...(preparedDiff
              ? {
                  changedPaths: preparedDiff.changedPaths,
                  diffStat: preparedDiff.diffStat ?? null,
                  diffExcerpt: preparedDiff.diffExcerpt ?? null,
                  candidatePatchDigest: preparedDiff.candidatePatchDigest ?? null,
                }
              : {}),
          },
        },
      };
    }
    // O-J4: a failed observation may queue the next one in this transaction, under the binding's lock
    // (rank 55) — taken here, before the first rank-60 write, as a stopped landing takes it.
    const observationFailing = job.kind === 'OBSERVE_LANDING' && state === 'ERROR';
    if (observationFailing) {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "project_codebase"
         WHERE "project_id" = ${job.projectId}::uuid AND "slot" = 'primary'
         FOR UPDATE`);
    }

    // J-T8: a stop was asked of this claim. What that changes below — a result that came back
    // "too early", a branch the work did not end on, a failure nobody asked to hear about — is
    // read from here rather than inferred from the state.
    const cancelRequested = job.cancelRequestedAt !== null;
    // J-T8: a stopped LAND_TASK is serialized with the DONE transaction that may be queueing at the
    // same moment. That transaction takes the project binding (rank 55) and then counts this
    // generation as in flight; this one takes the SAME row, BEFORE it reads the marker or the task
    // and before any rank-60 write, and it takes it for every stopped LAND_TASK rather than only
    // when the marker is already visible. The two orders then have exactly two outcomes:
    //   * the DONE commits first — this read sees DONE and the marker, and queues the generation;
    //   * this transaction wins — the DONE waits for it, then counts this generation as terminal
    //     and queues its own generation with no loss.
    // A lock taken only on what a plain pre-read saw would close neither: the DONE transaction
    // never waits for a reader, so the result could commit after a DONE that found this generation
    // still in flight, and both would decide the other was queueing.
    //
    // An ABANDONED LAND_TASK is one of the stopped generations J-T8 names (revision 24): the
    // DONE that was deferred behind this generation is queued in the transaction that ends it,
    // even though abandoning never retries the abandoned generation itself.
    const stoppedLanding = isTaskStagingOrLandingKind(job.kind) && job.taskId != null
      && (cancelRequested || platformEnd !== undefined);
    // J12's repairs, found before anything is locked: the sessions and tasks their receipts name are
    // locked with this result's own. Reads only, of rows this transaction does not write.
    const repairs = await planUnknownPushRepairs(tx, {
      jobId: job.id,
      ownerId: job.ownerId,
      serialKey: job.serialKey,
      checks: Array.isArray(body.unknownPushes) ? body.unknownPushes : [],
    });
    // Once a pre-lock below has run, the sessions it took FOR NO KEY UPDATE: every merge-recovery clear in
    // this result is limited to them (`MergeReceiptService.lockLandedRecoveries`). Unset, a clear locks
    // what it clears where its receipt is written.
    let recoveryHeld: ReadonlySet<string> | undefined;
    // A stopped LAND_TASK takes everything of a lower rank that it goes on to need BEFORE the binding, in
    // rank order (common/lock-order.ts), because the transactions it meets there hold some of it already:
    // turnComplete's DONE holds the session (its lease fence) and the task FOR UPDATE when it reaches the
    // binding, and a project delete holds the project FOR UPDATE when its cascade does. A receipt's foreign
    // keys take all three FOR KEY SHARE, which conflicts with FOR UPDATE, so taking them after the binding
    // would leave each side waiting on the other. In order:
    //   * the sessions its receipts name — its own and J12's — FOR NO KEY UPDATE when one still holds a
    //     merge recovery with no merge in flight (the clear beside its receipt writes it), FOR KEY SHARE
    //     otherwise;
    //   * the project, FOR KEY SHARE;
    //   * the tasks its receipts and comment name, FOR KEY SHARE;
    //   * then the binding.
    // K5 needs the same lower-rank parents before enqueueing; its task lock also serializes generations.
    // docs/design/project-line-upstream-sync.md §4.2 / §4.6 item 7: so does a MAIN_SYNC conflict, whose held generation
    // is queued here, and a landing that releases the line for tasks still under a legacy MAIN_SYNC item, whose
    // landings it queues again (those tasks are locked with it, in the same id order).
    const mainSyncConflict = isTaskStagingOrLandingKind(job.kind) && state === 'CONFLICT' && body.phase === 'MAIN_SYNC';
    const checkKilledRetryCandidate = isTaskStagingOrLandingKind(job.kind)
      && state === 'ERROR'
      && body.errorCode === CHECK_KILLED_ERROR_CODE
      && !cancelRequested
      && platformEnd === undefined
      && job.taskId != null;
    const legacySyncTaskIds = isTaskStagingOrLandingKind(job.kind) && state === 'LANDED' && !isTaskHoldingRef(job.targetRef)
      ? await legacyMainSyncTaskIds(tx, { projectId: job.projectId, serialKey: job.serialKey, exceptTaskId: job.taskId })
      : [];
    const queuesHeld = body.baselineRed === true || mainSyncConflict || legacySyncTaskIds.length > 0 || checkKilledRetryCandidate;
    if (stoppedLanding || queuesHeld) {
      recoveryHeld = await MergeReceiptService.lockLandedRecoveries(
        tx, [job.sessionId, ...repairs.flatMap((repair) => repair.sessionIds)], true);
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "project" WHERE "id" = ${job.projectId}::uuid FOR KEY SHARE`);
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "task"
         WHERE "id" = ANY(${orderedIds([job.taskId, ...repairs.flatMap((repair) => repair.taskIds), ...legacySyncTaskIds])}::uuid[])
         ORDER BY "id"
         ${queuesHeld ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR KEY SHARE`}`);
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "project_codebase"
         WHERE "project_id" = ${job.projectId}::uuid AND "slot" = 'primary'
         FOR UPDATE`);
    }
    // A stopped LAND_TASK whose task was reopened and written DONE again is owed the next
    // generation, queued in THIS transaction once the row below stops being the live one (J-T8).
    // WHATEVER RESULT the stopped generation reports: today's runner reads `cancelRequested` once,
    // when it starts, so a stop asked mid-job is almost always followed by the real answer —
    // LANDED, ALREADY_LANDED, NOTHING_TO_LAND, CHECK_FAILED, CONFLICT, ERROR — and the commits of
    // the DONE that came after the reopen are on a branch no generation of that DONE was ever
    // queued for. The marker is what says that DONE is waiting, and it is consumed by the enqueue.
    const queuesReopenedDone = stoppedLanding
      && (await tx.taskReopenIntent.findFirst({
        where: { taskId: job.taskId! }, select: { taskId: true },
      })) !== null
      && (await tx.task.findFirst({
        where: { id: job.taskId! }, select: { status: true },
      }))?.status === 'DONE';
    /**
     * Queue the generation the DONE written after the reopen is owed, once this one is terminal —
     * whatever it ended as. The marker and the task's status are asked again here, after the
     * terminal write: the binding lock above orders this transaction against the DONE, and this
     * second read keeps a task somebody took away again in between from being queued. A task that
     * is still being reworked queues nothing, and its marker lives until a DONE comes.
     */
    const queueReopenedDone = async (): Promise<void> => {
      if (!queuesReopenedDone || job.taskId == null) return;
      const intent = await tx.taskReopenIntent.findFirst({
        where: { taskId: job.taskId }, select: { taskId: true },
      });
      if (!intent) return;
      const nowDone = await tx.task.findFirst({
        where: { id: job.taskId }, select: { status: true },
      });
      if (nowDone?.status !== 'DONE') return;
      await enqueueForDoneTask(tx, job.ownerId, job.taskId);
    };
    /**
     * The owner skipped the landing check of this generation while it ran (§2.4 J-S5, in flight):
     * the stop was asked so the generation without the check could take J3's one place. Queued once
     * this row is terminal, from what the stop's own line asked — and not for an abandon, which ends
     * a generation nobody will run again (J-T10).
     */
    const queueSkippedLanding = async (endedAs: string): Promise<void> => {
      if (!stoppedLanding || !cancelRequested || platformEnd !== undefined || job.taskId == null) return;
      await queueSkippedLandingAfterStop(tx, {
        id: job.id, ownerId: job.ownerId, projectId: job.projectId, taskId: job.taskId,
      }, endedAs);
    };

    // The task this job is about, read BESIDE the job rather than below it: `task_id` is a history
    // reference with no foreign key (0423), so it may name a task that is no longer there — the
    // trace a deleted task leaves behind — and a job of a deleted task still has a result to record.
    // A read that may find nothing, where a relation could only ever be null for a promotion.
    const task = job.taskId
      ? await tx.task.findFirst({
        where: { id: job.taskId },
        select: { title: true, assigneeId: true, creatorType: true, creatorId: true },
      })
      : null;
    // The session it was queued from, read beside it for the same reason: `session_id` is a history
    // reference too (0424), and a session purged from Trash leaves its id behind. Not found is the
    // NULL the key used to write — which is all the receipt below may be written against, since its
    // `session_id` IS a foreign key — and the same goes for the task the receipt and an item name.
    const session = job.sessionId
      ? await tx.session.findFirst({ where: { id: job.sessionId }, select: { id: true, baseSha: true } })
      : null;
    const liveTaskId = task ? job.taskId : null;

    // §2.6 J-T1a: the task's own work, as the two rules below read it. A landing whose subject is one
    // task is judged against that task's sessions — which is the whole of "can this branch still
    // move", and the reason a job's own `session_id` is not enough here: the incident this rule was
    // written for had its work in a session the enqueue had not frozen.
    const work = isTaskStagingOrLandingKind(job.kind) && job.taskId
      ? await readLandingWorkSessions(tx, job.taskId)
      : [];

    // J-S4's NOTHING_TO_LAND about a branch that DID carry commits of the task's own, every one of
    // which the target already had (`sourceFullyApplied`, 0410). It pushed nothing, like every
    // NOTHING_TO_LAND. Unlike the empty branch's, it says the task's work IS on the target: the
    // positive answer ALREADY_LANDED gives, measured on the commits' changes rather than on the tip.
    // So it is held to the same two rules: an answer taken before the work stopped moving is not
    // written down (J-T1e), and an answer about a branch the work did not end on lands nothing of it
    // (§2.6). When it speaks for the task's work, it is followed by what follows a landing.
    const fullyApplied = isTaskStagingOrLandingKind(job.kind) && state === 'NOTHING_TO_LAND'
      && body.sourceFullyApplied === true;

    if (isTaskStagingOrLandingKind(job.kind) && job.taskId
        && (state === 'ALREADY_LANDED' || fullyApplied) && landingJudgedTooEarly(job.claimedAt, work)) {
      // Not written down as final, and NOT without a trace: the row goes back to the queue it came
      // from, clearing the claim, and the line will be handed it again — which, by the claim guard
      // above, is the first heartbeat after this task's work has stopped moving. Nothing follows
      // from this result as an answer (no receipt, no item opened, none of the items a landing or a
      // failure settles resolved, nothing for the caller to deliver): it is not an answer, it is the
      // same question asked too early, and the runner is told so rather than told an error, because
      // nothing about its work was wrong. What the transaction does write is about the claim, not
      // the answer: the row's requeue (or CANCELLED end) and its timeline line, the landing a DONE
      // written after a reopen is owed (J-T8), and — the claim being over either way — the
      // resolution of the job's open X-E5 `LANDING_LEASE_EXPIRED` items, as on every other edge that
      // ends a claim (§4.6).
      //
      // A STOP WAS ASKED, though, and a QUEUED row is never left carrying one (J-T8, and the CHECK
      // the migration adds): the row ends CANCELLED here rather than becoming a row nothing would
      // ever claim. The answer it was asked for is not written down either — same reason as above.
      await tx.projectIntegrationJob.update({
        where: { id: job.id },
        data: cancelRequested
          ? { state: 'CANCELLED', phase: null, finishedAt: new Date() }
          : {
            state: 'QUEUED',
            phase: null,
            claimLeaseOwner: null,
            claimedAt: null,
            heartbeatAt: null,
          },
      });
      // §2.9 LS2: the requeue (or, stopped, the CANCELLED end) is a fact of this door's
      // transaction. The row goes back without an answer, and without this line the attempt would
      // show no reason for being asked again.
      await appendIntegrationJobEvent(tx, {
        jobId: job.id,
        key: cancelRequested ? 'cancelled' : `requeued:${Number(job.claimGeneration)}`,
        kind: cancelRequested ? 'CANCELLED' : 'REQUEUED',
        claim: Number(job.claimGeneration),
        round: job.round ?? null,
        phase: job.phase,
        actor: { type: 'PLATFORM' },
        ...(cancelRequested ? { reason: 'the answer was asked for while the work was still moving' } : {}),
        data: { cause: 'TASK_WORK_STILL_MOVING' },
        text: cancelRequested ? cancelledText(false) : requeuedText(),
      });
      // A stopped generation that answered too early still ends here, so the DONE written after
      // the reopen has room for its own generation (J-T8) — the same requeue every other terminal
      // result takes below.
      await queueReopenedDone();
      if (cancelRequested) await queueSkippedLanding('CANCELLED');
      // §4.6 X-E5: the claim is over either way — cleared for a requeue, ended for a stop that was
      // asked — so the item about its silence is answered in this transaction like every other edge.
      await resolveLeaseExpiredItems(tx, job.id);
      return {
        answer: {
          accepted: true,
          state: (cancelRequested ? 'CANCELLED' : 'QUEUED') as never,
          receiptIds: [],
          openItemId: null,
        },
        after: null,
      };
    }

    // The answer about a branch with nothing of the task's own on it (0300), which a runner gives before
    // J-S2 since contract revision 33 (§2.4), and from inside J-S3 before that. It is not a landing,
    // so the receipt below is not automatic: what a reader of a receipt asks is "is this task's work
    // on that target", and this answer says the branch it was handed holds none of it. It is written
    // only when the task has no work of its own ANYWHERE — where the honest answer is that there is
    // nothing of this task's to land, which is the fact §2.5 J9 releases dependents on.
    //
    // TWO SPELLINGS REACH HERE, and both are the same fact. A runner of 0300's vintage reports
    // NOTHING_TO_LAND outright. A runner older than that reports ALREADY_LANDED — which its J-S3 reached
    // by asking whether the source tip is contained in the base, and an EMPTY branch is contained in
    // everything: its tip is the commit it forked at. That spelling is recognised from the row rather
    // than from git, because the row holds both halves: a source tip equal to the session's own base
    // is a branch that never moved off the commit it started at. This is the branch the incident of
    // 2026-09-23 came through — the retry session that died on a 429, its branch tip being the
    // upstream commit it forked at — and an old runner talking to a new control plane must not be
    // able to write the positive answer about it.
    //
    // It is a LAND_TASK's answer and not a promotion's: a promotion merges a whole branch into an
    // upstream and its empty-source case has an owner-approved card of its own (§3.4), which this
    // does not decide.
    const wroteNothingOfItsOwn = isTaskStagingOrLandingKind(job.kind)
      && (state === 'NOTHING_TO_LAND'
        || (state === 'ALREADY_LANDED'
          && body.sourceSha != null
          && session?.baseSha != null
          && body.sourceSha === session.baseSha));
    const effectiveState: IntegrationJobState = wroteNothingOfItsOwn ? 'NOTHING_TO_LAND' : state;
    const ownWork = wroteNothingOfItsOwn && job.taskId
      ? await workSessionsReportingWork(tx, job.taskId)
      : [];
    // A positive answer about a branch the task's work did not end on (§2.6): it says nothing about
    // that work, which is owed a landing of its own (queued below, once this job is written).
    const leftWorkBehind = isTaskStagingOrLandingKind(job.kind) && (state === 'ALREADY_LANDED' || fullyApplied)
      && landingLeftWorkBehind(job, work);
    // A fully applied branch holds its own session's reported work, and that work is the work the
    // line measured on the target: only work reported on ANOTHER branch keeps its receipt back.
    const workElsewhere = ownWork.filter((branch) => branch !== shortBranchName(job.sourceRef));
    // The states a receipt is written for: a landing, whose receipt says the work is on the target,
    // and a no-commit answer where the task has no work of its own anywhere — where that is exactly
    // what the receipt has to say for the dependents waiting on it. A fully applied answer says the
    // first in the second's spelling: the work is on the target, and nothing moved, when the branch
    // it measured is where all of the task's work is and where it ended.
    //
    // Read off `effectiveState` and not off what the runner called it: an answer downgraded above is
    // NOT a landing, however it was spelled — and the incident's own row is exactly the downgraded
    // one, so a receipt written there is the false claim all of this exists to stop.
    const receiptState: 'LANDED' | 'ALREADY_LANDED' | 'NOTHING_TO_LAND' | null =
      jobLanded(effectiveState) ? effectiveState
        : fullyApplied ? (workElsewhere.length === 0 && !leftWorkBehind ? 'NOTHING_TO_LAND' : null)
          : wroteNothingOfItsOwn && ownWork.length === 0 ? 'NOTHING_TO_LAND'
            : null;
    // §3.4, J-T1e one level up: a candidate's subject is a BRANCH, so the task it is about is the one
    // its session belongs to — and the same two questions are asked of that task's work before the
    // check may freeze the tip it resolved as the commit the owner will be shown. A `TASK_BRANCH`
    // candidate's source is resolved by the check itself (M-S1, 0293), and the check is the only
    // thing that ever looks at that branch: freeze a tip while the work can still move and the owner
    // is asked to merge a commit the branch has already moved past, with nothing left to ask again.
    //
    // A TASK_BRANCH check that found the commit already on the upstream is held to the same two
    // questions (§10.5 O-L6): its answer now writes the receipt that says the task's work is there.
    const checkedSourceKind = job.kind === 'CHECK_PROMOTION' && job.promotionId
      ? (await tx.projectPromotion.findUnique({
        where: { id: job.promotionId },
        select: { sourceKind: true },
      }))?.sourceKind ?? null
      : null;
    if (job.kind === 'CHECK_PROMOTION' && job.promotionId
        && (state === 'READY' || (state === 'ALREADY_LANDED' && checkedSourceKind === 'TASK_BRANCH'))) {
      const candidate = await readCandidateWork(tx, job.sessionId);
      if (candidate) {
        if (landingJudgedTooEarly(job.claimedAt, candidate.sessions)) {
          // The same refusal as the landing above, and for the same reason: this is not an answer, it
          // is the same question asked too early. The row goes back to the queue, where the claim
          // guard above holds it until the task's work has stopped moving; the check then resolves
          // the branch as it stands by then — carrying the commit this one could not have seen.
          // A stop asked of it ends it CANCELLED instead: a QUEUED row never keeps one (J-T8).
          await tx.projectIntegrationJob.update({
            where: { id: job.id },
            data: cancelRequested
              ? { state: 'CANCELLED', phase: null, finishedAt: new Date() }
              : {
                state: 'QUEUED',
                phase: null,
                claimLeaseOwner: null,
                claimedAt: null,
                heartbeatAt: null,
              },
          });
          // §2.9 LS2: the requeue (or the stopped end) is this door's fact, and the timeline owes
          // it the reason the check was asked again.
          await appendIntegrationJobEvent(tx, {
            jobId: job.id,
            key: cancelRequested ? 'cancelled' : `requeued:${Number(job.claimGeneration)}`,
            kind: cancelRequested ? 'CANCELLED' : 'REQUEUED',
            claim: Number(job.claimGeneration),
            round: job.round ?? null,
            phase: job.phase,
            actor: { type: 'PLATFORM' },
            ...(cancelRequested ? { reason: 'the check answered while the work was still moving' } : {}),
            data: { cause: 'CANDIDATE_WORK_STILL_MOVING' },
            text: cancelRequested ? cancelledText(false) : requeuedText(),
          });
          // §4.6 X-E5: the check's claim is over the same two ways, so its item is answered here.
          await resolveLeaseExpiredItems(tx, job.id);
          return {
            answer: {
              accepted: true,
              state: (cancelRequested ? 'CANCELLED' : 'QUEUED') as never,
              receiptIds: [],
              openItemId: null,
            },
            after: null,
          };
        }
        // A check of the commit the task delivered looked at the work itself (§10.3 O1), whatever the
        // branch is called: there is no branch for it to have been wrong about.
        const delivered = await tx.task.findUnique({
          where: { id: candidate.taskId },
          select: { deliveredSha: true },
        });
        const checkedDeliveredCommit = body.sourceSha != null && body.sourceSha === delivered?.deliveredSha;
        if (!checkedDeliveredCommit && !checkSawTheFinishedBranch(job, candidate.sessions)) {
          // The check looked at a branch the task's work did not end on, so the tip it resolved is
          // not the work's — and no re-check of that branch would ever make it so. The candidate is
          // retired and the branch the work IS on gets the candidate it was owed, which is what
          // asking the owner about this work means. Written BEFORE the promotion is applied below,
          // and that order is the whole of how the freeze is refused: `applyPromotionJobResult` will
          // not move a promotion that has already ended. The job row still records what this check
          // answered, about the branch it was handed — the fact that retired the candidate.
          await refileCandidateBehindTheWork(tx, {
            promotionId: job.promotionId,
            taskId: candidate.taskId,
            sessions: candidate.sessions,
          });
        }
      }
    }

    // A result that writes J12's receipts beside its own, or beside its promotion's, takes the sessions all
    // of them clear in one statement, in id order, before the first of them — not each set's after the
    // receipts written before it (rank 30 after rank 60). A stopped LAND_TASK took them above.
    if (recoveryHeld === undefined && repairs.length > 0) {
      const promotionSessions = job.kind === 'LAND_PROMOTION' && job.promotionId
        && (state === 'LANDED' || state === 'ALREADY_LANDED')
        ? (await upstreamReceiptSubjects(tx, job.promotionId)).sessionIds
        : [];
      recoveryHeld = await MergeReceiptService.lockLandedRecoveries(tx, [
        ...(receiptState && session && !job.promotionId ? [session.id] : []),
        ...repairs.flatMap((repair) => repair.sessionIds),
        ...promotionSessions,
      ]);
    }
    // docs/design/protected-branch-landing.md §5.2: a landing the runner pushed with the owner's own token, as this
    // claim was handed out to and as the credential door answered for it — never on the runner's word alone.
    const pushedAs = state === 'LANDED' && !pullRequestEnd ? pushedAsOwnerOf(job, body) : null;
    // Phase 2 (§5.1): STAGE_TASK targeting a per-task holding ref (`refs/heads/orbit/task/<taskId>`)
    // makes commits cross-runner reachable without merging onto project/<slug> or main, so it does
    // NOT write a SessionMergeReceipt; STAGE_TASK targeting `refs/heads/project/<slug>` DOES write
    // a staging SessionMergeReceipt so J9 unblocks dependent tasks immediately.
    const writesStagingOrLandingReceipt = receiptState !== null
      && session !== null
      && !job.promotionId
      && !(job.kind === 'STAGE_TASK' && isTaskHoldingRef(job.targetRef));
    const receiptIds = writesStagingOrLandingReceipt
      ? await MergeReceiptService.fromIntegrationJob(tx, {
        ownerId: job.ownerId,
        sessionId: session.id,
        taskId: liveTaskId,
        projectId: job.projectId,
        jobId: job.id,
        state: receiptState,
        sourceBranch: shortBranchName(job.sourceRef),
        targetBranch: shortBranchName(job.targetRef),
        sourceSha: body.sourceSha ?? null,
        targetShaBefore: body.targetShaBefore ?? null,
        landedSha: body.landedSha ?? null,
        rebaseBaseSha: body.mainSyncSha ?? body.targetShaBefore ?? null,
        testedTreeSha: body.testedTreeSha ?? null,
        landedTreeSha: body.landedTreeSha ?? null,
        mainSyncSha: body.mainSyncSha ?? null,
        recoveryHeld,
        ...(pullRequestEnd ? { pullRequest: pullRequestReceipt(pullRequestEnd) } : {}),
        ...(pushedAs ? { pushedAs } : {}),
      })
      : [];
    // The visible signal J-T5 owes a person when the line says it was handed a branch carrying
    // nothing: the job row is not somewhere anybody looks, and the answer is silent otherwise.
    if (wroteNothingOfItsOwn && job.taskId && task) {
      await tx.taskComment.create({
        data: {
          taskId: job.taskId,
          authorType: task.assigneeId ? CreatorType.AGENT : task.creatorType,
          authorId: task.assigneeId ?? task.creatorId,
          body: fullyApplied
            ? fullyAppliedComment({
              branch: shortBranchName(job.sourceRef),
              targetBranch: shortBranchName(job.targetRef),
              branchesWithWork: workElsewhere,
              endedOn: leftWorkBehind ? workBranchEndedOn(work)?.branch ?? null : null,
            })
            : nothingToLandComment({
              branch: shortBranchName(job.sourceRef),
              targetBranch: shortBranchName(job.targetRef),
              branchesWithWork: ownWork,
            }),
        },
      });
    }

    const checks = clipChecks(body.checks ?? []);
    // The job row and the item's payload store this, and the item's delivery text quotes it.
    const errorDetail = redactFailureDetail(body.errorDetail ?? null);
    // J-T13's commits, with the control plane's own reading of each one: whether it arrived from
    // outside the landing queue, and which merge of this account's put it there. Written on the job
    // row — never in `errorDetail`, which is copied verbatim into an item's payload and its
    // delivery text.
    const upstreamMovedCommits = await enrichUpstreamMovedCommits(tx, {
      ownerId: job.ownerId,
      serialKey: job.serialKey,
      moved: body.upstreamMovedCommits ?? null,
    });
    // J12: an earlier landing on this queue whose push outcome nobody could read, now found on the
    // target. Its receipt is written against THAT job — the row is terminal and must not be
    // rewritten (J4) — and this job's result transaction is where it happens.
    const recoveredReceiptIds = await recoverUnknownPushReceipts(repairs, recoveryHeld);
    // §4.7 H2 for a candidate: the coordinator's rerun of a blocked candidate's check passed, so the
    // items it was handling are HANDLED in its name — BEFORE the promotion is applied below, because
    // the platform's own rule counts every open integration item of the project (M-T11), and
    // an item this very check just answered must not be what keeps the candidate from it. An item the
    // owner holds by now is not touched, and is counted: the merge then waits on their card.
    if (job.kind === 'CHECK_PROMOTION' && job.promotionId && state === 'READY') {
      await resolveHandledItems(tx, job.id);
    }
    // §3: a promotion job's result is the promotion's, and moves it in the same transaction — a
    // MERGED promotion and the receipts saying its tasks are on the upstream are one fact (M9).
    // BEFORE the job's own update, not after: `project_integration_job_terminal_guard` refuses a
    // second write to a row that has reached a terminal state, so everything this result implies has
    // to be known by the time that one statement runs.
    const promotion = job.promotionId
      ? await applyPromotionJobResult(tx, {
        promotionId: job.promotionId,
        jobId: job.id,
        jobKind: job.kind,
        runnerId: job.runnerId,
        state,
        upstreamSha: body.upstreamSha ?? null,
        // M-S1: what the job worked from. For a task-branch candidate the runner resolved it off the
        // source ref because nobody had resolved it yet (0293), and this is where the promotion
        // learns the commit the owner is being offered.
        sourceSha: body.sourceSha ?? null,
        testedSha: body.testedSha ?? null,
        testedTreeSha: body.testedTreeSha ?? null,
        landedSha: body.landedSha ?? null,
        targetShaBefore: body.targetShaBefore ?? null,
        aheadOfUpstream: body.aheadOfUpstream ?? null,
        filesChanged: body.filesChanged ?? null,
        checks,
        conflicts: body.conflicts ?? [],
        // J-T8: the result settles a cancellation that was asked of this claim — unless it landed,
        // or it cannot prove it did not push (§2.6 J12), which the step it stopped at tells.
        cancelRequested,
        phase: (REPORTABLE_JOB_PHASES.includes(body.phase as never) ? body.phase : null) ?? job.phase ?? null,
        // J12's code, so the promotion can tell a push that lost a race (J-T13) from a failure M-T9
        // blocks for, and whether the runner is one that reports the move at all: an older runner's
        // ERROR / TARGET_MOVED keeps today's path.
        errorCode: body.errorCode ?? null,
        movedCommitsReported: upstreamMovedCommits !== null,
        // The same enriched list, for the two facts the promotion's own transition records in this
        // transaction: an automatic landing that found main moved checks again (M-T12), and an
        // owner-confirmed one queues the next generation under the same confirmation (J-T13).
        movedCommits: upstreamMovedCommits,
        recoveryHeld,
        // J-T15: the merge GitHub made, which the receipts say the server recorded, with its real tree.
        ...(pullRequestEnd && state === 'LANDED'
          ? { pullRequest: pullRequestReceipt(pullRequestEnd), landedTreeSha: body.landedTreeSha ?? null }
          : {}),
        ...(pushedAs ? { pushedAs } : {}),
        // J-T17: the pull request's catch-up, which is not one of J-T13's three unless GitHub refused the merge.
        ...(pullRequestEnd?.catchUp ? { pullRequestCatchUp: pullRequestEnd.catchUp } : {}),
      })
      : null;
    const promotionReceiptIds = promotion?.receiptIds ?? [];
    const terminalData = {
      // The state the row is WRITTEN with, which is the answer rather than the spelling an older
      // runner sent it in: a no-commit answer recorded as `ALREADY_LANDED` is the positive
      // conclusion this exists to stop writing, and a row that says so is what a promotion card
      // and a landing lane go on to read.
      state: effectiveState,
      phase: REPORTABLE_JOB_PHASES.includes(body.phase as never) ? body.phase : undefined,
      sourceSha: body.sourceSha ?? undefined,
      targetShaBefore: body.targetShaBefore ?? undefined,
      upstreamSha: body.upstreamSha ?? undefined,
      mainSyncSha: body.mainSyncSha ?? undefined,
      testedSha: body.testedSha ?? undefined,
      testedTreeSha: body.testedTreeSha ?? undefined,
      landedSha: body.landedSha ?? undefined,
      landedTreeSha: body.landedTreeSha ?? undefined,
      aheadOfUpstream: body.aheadOfUpstream ?? undefined,
      // The runner's measurement and nothing else (0346): only a boolean it sent is written, so a
      // row an older runner answered keeps NULL — "not measured" — which §1.4 withholds on.
      sourceOnUpstream: typeof body.sourceOnUpstream === 'boolean' ? body.sourceOnUpstream : undefined,
      // The same for the other measurement a NOTHING_TO_LAND carries (0410).
      sourceFullyApplied: typeof body.sourceFullyApplied === 'boolean' ? body.sourceFullyApplied : undefined,
      baselineRed: body.baselineRed === true,
      checks: checks as unknown as Prisma.InputJsonValue,
      conflicts: (body.conflicts ?? []).slice(0, 200),
      errorCode: body.errorCode ?? undefined,
      errorDetail: (errorDetail ?? undefined) as Prisma.InputJsonValue | undefined,
      // J-T13's list, enriched above. NULL for every job that did not move the upstream.
      upstreamMovedCommits: (upstreamMovedCommits ?? undefined) as Prisma.InputJsonValue | undefined,
      receiptIds: [...receiptIds, ...promotionReceiptIds, ...recoveredReceiptIds],
      finishedAt: new Date(),
      heartbeatAt: new Date(),
    };
    if (platformEnd) {
      // J-T10's compare-and-set: still RUNNING under the claim this gate was judged on, at the very
      // heartbeat the lease expiry was read from. A report that arrived since moved the heartbeat
      // and a takeover moved the generation; either way the end is refused rather than written over
      // work that is talking again, and `claim_generation + 1` closes the door on late reports and
      // results (they are ALREADY_FINAL / rejected).
      const ended = await tx.projectIntegrationJob.updateMany({
        where: {
          id: job.id,
          state: 'RUNNING',
          claimGeneration: job.claimGeneration,
          ...(platformHeartbeatAt === null
            ? { heartbeatAt: null }
            : { heartbeatAt: platformHeartbeatAt }),
        },
        data: { ...terminalData, claimGeneration: { increment: 1 } },
      });
      if (ended.count !== 1) {
        throw new IntegrationAbandonRefused('LEASE_LIVE',
          'this job\'s runner reported again while the abandon was being decided, so its claim is '
          + 'not expired any more. Read the job again.');
      }
    } else if (pullRequestEnd) {
      // J-T15's compare-and-set: still waiting on this pull request when the landing is written. A second read of
      // the same merge — a webhook and the re-read at once — finds the row moved on and writes nothing.
      const landed = await tx.projectIntegrationJob.updateMany({
        where: { id: job.id, state: 'PULL_REQUEST', pullRequestId: pullRequestEnd.pullRequestId },
        data: terminalData,
      });
      if (landed.count !== 1) throw new IntegrationJobRefused('STALE_CLAIM', 'the job no longer waits on this pull request');
      if (state === 'LANDED') {
        await tx.githubPullRequest.update({
          where: { id: pullRequestEnd.pullRequestId },
          data: {
            state: 'MERGED',
            mergedSha: body.landedSha ?? null,
            mergedBy: pullRequestEnd.mergedBy,
            mergeMethod: pullRequestEnd.mergeMethod,
            mergedAt: terminalData.finishedAt,
            observedAt: terminalData.finishedAt,
            condition: null,
          },
        });
      } else if (body.errorCode === 'PULL_REQUEST_CLOSED') {
        // J-T19: closed on GitHub. A retry opens the subject's next pull request.
        await tx.githubPullRequest.update({
          where: { id: pullRequestEnd.pullRequestId },
          data: { state: 'CLOSED', closedBy: pullRequestEnd.closedBy ?? null, closedAt: terminalData.finishedAt, condition: null },
        });
      }
      // J-T16, J-T17 and J-T20 leave it open: the subject's next attempt pushes to the same landing branch.
    } else {
      await tx.projectIntegrationJob.update({ where: { id: job.id }, data: terminalData });
    }
    // §4.6 X-E5: the job is terminal, so the item about its claim's silence is answered — by the
    // party that ended it (the owner pressing Abandon is USER, with their id on the row; the
    // coordinator's integration_abandon is COORDINATOR, with its conversation) or by the platform
    // when a result closed it. Written in the same transaction as the terminal state, which is the
    // fact the item was asking somebody to bring about.
    await resolveLeaseExpiredItems(tx, job.id, leaseItemResolver(platformEnd, job.ownerId));

    // §2.6, the other half: the line answered about a branch this task's work did not end on, so the
    // commits are on a branch nothing has offered and nothing will — the row just written is terminal
    // and a terminal job is not queued again. The task is owed the NEXT generation bound to the
    // branch the work ended on, and it is written here, after that state (J3's one-inflight-landing
    // index only has room for it once this row has stopped being the live one) and in the same
    // transaction (a landing owed and not recorded is the bug this whole rule is about).
    //
    // EXCEPT WHEN SOMEBODY ASKED IT TO STOP (J-T8): a generation being cancelled does not queue the
    // next one. The stop is the answer — the task was reopened or taken away — and a landing queued
    // here would be work nobody asked for. (A reopened task written DONE again gets its generation
    // from the marker below, not from this rule.)
    if (leftWorkBehind && job.taskId && !cancelRequested) {
      await queueLandingBehindTheWork(tx, {
        ownerId: job.ownerId,
        projectId: job.projectId,
        taskId: job.taskId,
        sessions: work,
      });
    }

    // §2.2 J-T8: the generation was stopped, and the task was reopened and written DONE again while
    // it was still in flight — that DONE could not queue (J3's index still named this row), and its
    // marker was kept for this moment. The row above is now terminal, whatever it ended as (a
    // legacy runner never reads the stop, so LANDED / CHECK_FAILED / CONFLICT / ERROR are all
    // ordinary answers here), so the next generation has room. `enqueueForDoneTask` is the DONE's
    // own route (it consumes the marker), so the new generation is exactly the one that DONE would
    // have queued.
    await queueReopenedDone();
    await queueSkippedLanding(effectiveState);

    // J-T17 for a task's own landing (docs/design/protected-branch-landing.md §4.5): its next generation, as J-T1b's,
    // rebuilt on the new tip and pushed to the same landing branch — the task's segment is still open, so it names the
    // same pull request. A promotion's is queued by its own transition above.
    const caughtUp = pullRequestEnd?.catchUp !== undefined && (promotion?.caughtUp === true
      || (job.kind === 'LAND_TASK' && job.taskId !== null && !cancelRequested
        && (await queueLandingRetry(tx, { ownerId: job.ownerId, projectId: job.projectId, taskId: job.taskId, cause: 'RETRY' })) !== null));

    // A check killed by SIGKILL / exit 137 / OOM (`ERROR / CHECK_KILLED`) is a machine error, never a
    // red baseline. Retry it automatically up to CHECK_KILLED_AUTO_RETRY_LIMIT times with increasing
    // backoff (`not_before_at`), opening no item and holding no landing line; once the retry limit is
    // exhausted, fall through to the existing INTEGRATION_ERROR item path telling the owner it was killed.
    let autoRetriedCheckKilled = false;
    if (checkKilledRetryCandidate && liveTaskId && job.sessionId) {
      const consecutiveKills = await countConsecutiveCheckKilled(tx, {
        taskId: liveTaskId,
        kind: job.kind as IntegrationJobKind,
        currentJobId: job.id,
      });
      const backoffMs = checkKilledBackoffMs(consecutiveKills);
      if (backoffMs !== null) {
        const queued = await queueCheckKilledRetry(tx, {
          ownerId: job.ownerId,
          projectId: job.projectId,
          taskId: liveTaskId,
          sessionId: job.sessionId,
          sourceRef: job.sourceRef,
          runnerId: job.runnerId,
          notBeforeAt: new Date(Date.now() + backoffMs),
        });
        autoRetriedCheckKilled = queued !== null;
      }
    }

    // §2.6: a failed job is somebody's to look at, and the platform does not retry it by itself.
    let openItemId: string | null = null;
    /** The item or card this result handed to somebody, for the timeline's `HANDED_TO` fact. */
    let handedTo: ResultHandedTo | null = null;
    // §10.6 O-J4, the exception to both: a failed observation opens no item about itself, and while
    // tasks still wait it is queued again, here — until the third failure in a row since the
    // project's last OBSERVED, which opens `IE:observe:<projectId>` instead and queues nothing more.
    if (observationFailing) {
      const failure = await observationFailed(tx, {
        jobId: job.id, ownerId: job.ownerId, projectId: job.projectId,
      });
      if (failure.itemId && failure.assignee) {
        openItemId = failure.itemId;
        handedTo = { itemId: failure.itemId, assignee: failure.assignee, itemKind: 'INTEGRATION_ERROR' };
      }
      if (failure.failures < OBSERVATION_FAILURE_LIMIT && await hasPendingObservation(tx, job.projectId)) {
        await queueLandingObservation(tx, {
          ownerId: job.ownerId, projectId: job.projectId, trigger: 'FAILED_OBSERVATION',
        });
      }
    }
    if (promotion?.openApproval) {
      // M-T2: the one card in this whole line that is the owner's rather than the coordinator's.
      // Producing it IS the push event §3.3 names; sending the push is the client task's (criterion
      // 13), and nothing here reaches a device. Absent when the project's Automatic setting
      // confirmed the merge instead (M-T11) — and opened after all, off a landing job, when that
      // merge was handed back because main moved (M-T12).
      const opened = await recordPromotionApproval(tx, {
        projectId: job.projectId,
        ownerId: job.ownerId,
        promotionId: promotion.promotionId,
        jobId: job.id,
        taskId: job.taskId,
        sessionId: job.sessionId,
        title: promotion.openApproval.title,
        dedupeKey: promotionDedupeKey(promotion.promotionId),
        payload: {
          promotionId: promotion.promotionId,
          sourceRef: job.sourceRef,
          upstreamRef: job.targetRef,
          upstreamShaChecked: promotion.openApproval.upstreamShaChecked,
          taskIds: promotion.openApproval.taskIds,
          checks: promotion.openApproval.checks,
          landsAs: 'MERGE_COMMIT',
        },
      });
      openItemId = opened;
      if (openItemId) {
        handedTo = { itemId: openItemId, assignee: 'OWNER', itemKind: 'PROMOTION_APPROVAL' };
        await tx.projectPromotion.update({
          where: { id: promotion.promotionId },
          data: { openItemId },
        });
      }
    }
    // An observation's failure is O-J4's, above: it opens no item of this table (§10.6).
    const itemKind = job.kind === 'OBSERVE_LANDING' ? null : openItemKindForJobState(effectiveState);
    // §4.2: a promotion job's failure belongs to its candidate, and a candidate that left the live
    // states while the job ran — superseded, declined, cancelled or merged — is waiting on nobody.
    // `applyPromotionJobResult` kept the answer it had for that reason, and the report is on the job
    // row written above; an item opened about it would be a todo nothing is left to close, escalated
    // to the owner and counted against the project's next candidate by M-T11.
    const candidateRow = itemKind !== null && job.promotionId !== null
      ? await tx.projectPromotion.findUnique({
        where: { id: job.promotionId },
        select: { state: true, sourceKind: true, taskId: true },
      })
      : null;
    const candidateMovedOn = itemKind !== null && job.promotionId !== null
      && !LIVE_PROMOTION_STATES.includes(candidateRow?.state as PromotionState);
    // J-T8: a job somebody asked to stop does not open a card for the work it is stopping. A
    // failure it reports before it gets the stop is a fact about work nobody is waiting for any
    // more — the task was reopened or taken away, the candidate was superseded or retired — and an
    // item about it would be a todo with no door its owner would take. Revision 24 extends that to
    // a STOPPED generation that is then abandoned: stop and abandon both say it is not wanted.
    // Abandoning a generation that was NOT stopped is the other case and keeps the item (J-T10 and
    // §4's INTEGRATION_ERROR row): its work is not on the line, no result will ever say so, and the
    // item is the door through which the coordinator reaches `integration_retry`. The condition is
    // therefore `cancelRequested` alone, not the abandon path as such.
    //
    // J-T13: neither does a refused push that was re-queued as the next generation under the same
    // confirmation. Nobody is being asked to fix anything — the candidate is still the owner's, and
    // the new landing is already queued — so an item would be a todo whose only answer is "wait".
    // The third consecutive one is BLOCKED instead, and that result opens its item as any failure.
    // A task's landing that its runner refused because git has no name or email for the repository wrote nothing: it is
    // paused, not failed. No item is opened about it — nobody has a fix to make — and the account owner is asked for an
    // identity instead (owner-requests/git-identity.ts), whose answer queues the next generation of this landing. The
    // job row keeps the ERROR · GIT_IDENTITY_MISSING it ended with; the task and its landing subject stay as they are.
    // A promotion's check or landing is paused the same way when its candidate kept its place for it
    // (`pausedForGitIdentity`, project-promotion.service.ts): it joins the same request, and the answer resumes it
    // through the candidate's own doors.
    const pausable = state === 'ERROR' && !!job.runnerId && !cancelRequested
      && (isTaskStagingOrLandingKind(job.kind) ? !!liveTaskId : promotion?.pausedForGitIdentity === true);
    const identity = pausable
      ? gitIdentityRefusal(body.errorCode, (body.errorDetail as Record<string, unknown> | null | undefined)?.root)
      : null;
    if (identity) {
      const landingSession = job.landingId
        ? (await tx.projectLanding.findUnique({ where: { id: job.landingId }, select: { sessionId: true } }))?.sessionId ?? null
        : null;
      const coordinator = landingSession || job.sessionId ? null
        : (await tx.project.findUnique({ where: { id: job.projectId }, select: { coordinatorSessionId: true } }))?.coordinatorSessionId ?? null;
      const askingSessionId = landingSession ?? job.sessionId ?? coordinator;
      if (askingSessionId) {
        await pauseForGitIdentity(tx, {
          ownerId: job.ownerId,
          runnerId: job.runnerId!,
          root: identity.root,
          askingSessionId,
          projectId: job.projectId,
          write: isTaskStagingOrLandingKind(job.kind)
            ? { kind: 'LANDING', sessionId: job.sessionId, taskId: liveTaskId, projectId: job.projectId, jobId: job.id }
            : { kind: 'PROMOTION', sessionId: null, taskId: null, projectId: job.projectId, jobId: job.id, promotionId: job.promotionId! },
        });
      }
    }
    if (itemKind && !identity && !candidateMovedOn && !cancelRequested && promotion?.requeuedUnderConfirmation !== true
        && promotion?.requeuedForCheckKilled !== true && !caughtUp && !autoRetriedCheckKilled) {
      // A promotion's item is named after the merge it is about: into the project's main branch.
      const mainBranch = isTaskStagingOrLandingKind(job.kind)
        ? null
        : mainBranchOf(await readProjectCodebase(tx, job.projectId));
      // §10.5 O-L8: a TASK_BRANCH candidate's merge is its task's, and a promotion's job row names no
      // task, so the title comes through the candidate. `task_id` is a history reference there too.
      const candidateTask = candidateRow?.sourceKind === 'TASK_BRANCH' && candidateRow.taskId
        ? await tx.task.findFirst({ where: { id: candidateRow.taskId }, select: { title: true } })
        : null;
      // §10.5 O-L8: a runner that does not declare integration-observe/v1 is handed this check with no
      // commit (`handOut`), so all this code says is that the branch is not on the remote by that name.
      const outdatedRunner = checkedSourceKind === 'TASK_BRANCH' && body.errorCode === 'SOURCE_BRANCH_MISSING' && job.runnerId
        ? await outdatedRunnerName(tx, job.runnerId)
        : null;
      // §4.2 / §2.9 LS1: the landing session this attempt belongs to. Read from the landing row —
      // its session id is pre-generated when the subject opens, so it exists even before the claim
      // inserted the session itself. The item's card opens it (`OPEN_LANDING`).
      const landingSessionId = job.landingId
        ? (await tx.projectLanding.findUnique({
            where: { id: job.landingId },
            select: { sessionId: true },
          }))?.sessionId ?? null
        : null;
      // A check the platform stopped at its budget: the limit it was stopped at, recorded on the item
      // so its text can say it without reading a project setting that may have changed since (G6).
      const stoppedCheckTimeoutSeconds = state === 'CHECK_FAILED' && checks.some((check) => check.timedOut)
        ? await checkBudgetsOf(tx, job)
        : null;
      // Revision 42 (§12.3, W4, W-T1 / W-T6): a conflict or a red check of the work's own making goes
      // first to the task's own work session, when W4 holds; any other result, or W4 false, opens the
      // item for the coordinator exactly as before. W8: with the session's rounds used up, it opens handed back,
      // ROUNDS_EXHAUSTED, and is the coordinator's at once.
      // docs/design/project-line-upstream-sync.md §4.1–§4.2: a task landing's MAIN_SYNC conflict is the line's. It opens,
      // or adds to, the one line-sync item of this serial key, which names no task; the task that hit it stays DONE and
      // untouched, and its landing is queued again behind that item. Read before the item is written: whether the task
      // is itself the sync task filed against the item that is already open (L-T2), which gets no held generation.
      const lineSync = mainSyncConflict
        ? await openLineSyncOf(tx, {
          projectId: job.projectId, serialKey: job.serialKey, upstreamRef: job.upstreamRef, taskId: liveTaskId,
        })
        : null;
      const handOff = await landingFixWorkSession(tx, {
        phase: body.phase ?? null,
        jobKind: job.kind,
        sessionId: job.sessionId,
        taskId: isTaskStagingOrLandingKind(job.kind) ? liveTaskId : candidateRow?.taskId ?? null,
        landingId: job.landingId,
        failureClass: landingFailureClass({ state, checks, baselineRed: body.baselineRed === true }),
        candidateSourceKind: candidateRow?.sourceKind ?? null,
        retryOfJobId: job.retryOfJobId,
      });
      const workSessionId = handOff && !handOff.roundsExhausted ? handOff.sessionId : null;
      const opened = await recordIntegrationFailure(tx, {
        projectId: job.projectId,
        ownerId: job.ownerId,
        jobId: job.id,
        // The item's `task_id` is a foreign key; its `session_id` is history, like the job's (0278). The line-sync
        // item's subject is the project branch, so it names no task.
        taskId: lineSync ? null : liveTaskId,
        sessionId: job.sessionId,
        promotionId: job.promotionId,
        state: state as 'CONFLICT' | 'CHECK_FAILED' | 'ERROR',
        title: lineSync
          ? lineSyncItemTitle(lineSync.upstreamRef)
          : integrationItemTitle(state, job.kind, task?.title ?? candidateTask?.title ?? 'a task', mainBranch,
            candidateRow?.sourceKind ?? null, body.errorCode ?? null),
        dedupeKey: lineSync
          ? lineSyncDedupeKey(job.serialKey)
          : body.baselineRed === true
            ? `ICB:${job.serialKey}:${body.upstreamSha}:${body.targetShaBefore}`
            : integrationDedupeKey(state, job.id),
        ...(lineSync ? {
          lineSync: {
            heldTaskId: liveTaskId && !lineSync.taskFixesIt ? liveTaskId : null,
            attempt: {
              jobId: job.id, taskId: liveTaskId, upstreamSha: body.upstreamSha ?? null,
              targetSha: body.targetShaBefore ?? null, sourceSha: body.sourceSha ?? null,
              conflicts: body.conflicts ?? [],
            },
          },
        } : {}),
        workSessionId,
        roundsExhausted: handOff?.roundsExhausted ?? null,
        payload: {
          // Revision 42 (§12.5 W6): the title the landing-fix turn names the work by, as it was when the
          // work failed to land — a task can be renamed, and the turn's words are a replay's to compare.
          ...(workSessionId ? { taskTitle: task?.title ?? candidateTask?.title ?? null } : {}),
          ...(body.baselineRed === true ? {
            baseline: {
              upstreamSha: body.upstreamSha!, targetSha: body.targetShaBefore!,
              // Read from the check stored on this job, not mainSyncSha: a source-side absorb includes task work.
              mergeTreeSha: checks.find((check) => check.scope === 'BASELINE')!.treeSha!,
              check: checks.find((check) => check.scope === 'BASELINE')!,
            },
            heldTaskIds: liveTaskId ? [liveTaskId] : [],
          } : {}),
          // §4.1: the line-sync item's own facts. heldTaskIds and attempts are append-only (recordIntegrationFailure).
          ...(lineSync ? {
            subject: 'LINE',
            upstreamRef: lineSync.upstreamRef,
            upstreamSha: body.upstreamSha ?? null,
            heldTaskIds: liveTaskId && !lineSync.taskFixesIt ? [liveTaskId] : [],
            attempts: [{
              jobId: job.id, taskId: liveTaskId, upstreamSha: body.upstreamSha ?? null,
              targetSha: body.targetShaBefore ?? null, sourceSha: body.sourceSha ?? null,
              conflicts: body.conflicts ?? [],
            }],
          } : {}),
          ...failurePayload(state, {
            kind: job.kind,
            phase: body.phase ?? null,
            targetRef: job.targetRef,
            targetSha: body.targetShaBefore ?? null,
            conflicts: body.conflicts ?? [],
            checks,
            checkBudgets: stoppedCheckTimeoutSeconds,
            baselineRed: body.baselineRed === true,
            errorCode: body.errorCode ?? null,
            errorDetail,
            // J-T13: at the payload's TOP level, a field of its own — the delivery text's generator
            // does not read it, so the replay it does stays byte-for-byte the same.
            upstreamMovedCommits,
            outdatedRunner,
            candidateSourceKind: candidateRow?.sourceKind ?? null,
            // §4.2 / §2.9: the same rule for the landing session and the round it failed in — the
            // card reads them, the delivery text never does.
            landingSessionId,
            round: job.round ?? null,
            generation: job.generation,
            retry: job.retryOfJobId
              ? {
                  retryOfJobId: job.retryOfJobId,
                  failureClass: job.retryFailureClass,
                  reason: job.retryReason,
                  requestedBySessionId: job.retryRequestedBySessionId,
                  requestedByUserId: job.retryRequestedByUserId,
                }
              : null,
            skippedCheck: skippedMergeCheck(job),
          }),
        },
      });
      openItemId = opened?.itemId ?? openItemId;
      if (opened) {
        handedTo = { itemId: opened.itemId, assignee: opened.assignee, itemKind };
      }
      // §4.7 H3: a rerun that failed again supersedes the items it was handling with the one it just
      // opened, in this transaction — the old card ends RETRIED and points at the new failure, which
      // is in front of somebody; nothing about it is closed quietly.
      if (opened) await supersedeHandledItems(tx, job.id, opened.itemId);
      // K5 follow-up: the task filed to fix the OPEN baseline item on this key is exempt from its hold
      // (`baselineHoldSql`), so a held generation queued for it would be claimed at once and run the same red
      // check on the same source. It gets none; the item, re-keyed above, is in front of the coordinator again.
      const fixesOpenBaseline = body.baselineRed === true && liveTaskId
        ? await taskFixesOpenBaselineItem(tx, liveTaskId, job.serialKey)
        : false;
      if (body.baselineRed === true && liveTaskId && !fixesOpenBaseline) await queueBaselineHeld(tx, {
        ownerId: job.ownerId, projectId: job.projectId, taskId: liveTaskId,
        sessionId: job.sessionId!, sourceRef: job.sourceRef, runnerId: job.runnerId,
      });
      // §4.2: the conflicted landing is held, not failed — unless the task is the item's own sync task, whose branch
      // cannot change without a new commit (L-T2: the attempt is on the item, and the item is delivered again).
      if (lineSync && liveTaskId && !lineSync.taskFixesIt && job.sessionId) await queueMainSyncHeld(tx, {
        ownerId: job.ownerId, projectId: job.projectId, taskId: liveTaskId,
        sessionId: job.sessionId, sourceRef: job.sourceRef, runnerId: job.runnerId,
        kind: job.kind === 'STAGE_TASK' ? 'STAGE_TASK' : 'LAND_TASK',
        targetRef: job.targetRef,
      });
    }
    // §2.2 J-T5: the task's landing answers what was open about landing it, in this same
    // transaction — beside the receipt that says the work is there, which is the fact the item was
    // waiting for. Read by TASK rather than by this job: what is still open is an older
    // generation's item, and this landing is what closes it. An answer about a branch the work did
    // NOT end on is not that landing: it says nothing about the work, and the item it would close can
    // be the only record that the work has not reached the line — the landing owed for it failed, and
    // a generation of the work is owed only one (§2.3 J-T1e, `landingBehindTheWorkKey`). A fully
    // applied answer that speaks for the work (its receipt state is set) is that landing too: the work
    // is on the target, and nothing was pushed because nothing was missing.
    let w7ReentryCandidateId: string | null = null;
    let w7ReentryWakeRunnerIds: string[] = [];
    if ((jobLanded(effectiveState) || (fullyApplied && receiptState !== null)) && job.taskId && !leftWorkBehind) {
      // Agent-First Landing §8.1 W7 re-entry: if this STAGE_TASK was queued by an author session
      // fixing a failed ProjectLandingCandidate, atomically create the next candidate generation
      // (PREPARING + PREPARE_CANDIDATE) before resolving the handled open item and before
      // LANDING_WORK_READY runs post-commit.
      if (job.kind === 'STAGE_TASK') {
        const handledItems = await tx.projectOpenItem.findMany({
          where: {
            projectId: job.projectId,
            state: 'OPEN',
            handlingJobId: job.id,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, payload: true },
        });
        for (const handled of handledItems) {
          const priorCandidateId = candidateIdOfOpenItem(handled.payload);
          if (!priorCandidateId) continue;
          const fixedSha = body.landedSha ?? body.sourceSha ?? null;
          const created = await createNextCandidateGenerationAfterStageInTx(tx, {
            ownerId: job.ownerId,
            projectId: job.projectId,
            codebaseId: job.codebaseId,
            priorCandidateId,
            fixedTaskId: job.taskId,
            fixedSha,
            fixedRef: job.targetRef,
            stageJobId: job.id,
            hostSessionId: job.sessionId,
          });
          if (created) {
            w7ReentryCandidateId = created.candidateId;
            w7ReentryWakeRunnerIds = created.wakeRunnerIds;
          }
          break;
        }
      }
      // §4.7 H2 first: the items the coordinator's rerun was handling are HANDLED in its name, and
      // only then does the landing answer whatever else is open about the task (LANDED, by the
      // platform) — including an item the clock gave the owner while the rerun ran.
      await resolveHandledItems(tx, job.id);
      await resolveIntegrationItemsOnLanding(tx, job.taskId);
    }
    // §4.4 X-D4 (5): this task was filed to fix an exception, and its landing is in — receipted, and
    // not the answer about a branch the work did not end on. Whether the work that exception is
    // about went in with it is the coordinator's to check, so the item goes back in front of it.
    // docs/design/project-line-upstream-sync.md §4.5 L-T3: a landing that pushed onto the project branch carries the
    // upstream tip its own fetch read, which came after the fetch that conflicted, so the line has absorbed it and
    // the line-sync item closes. Before rearmItemFixedBy, so a sync task's landing closes the item instead of
    // delivering it again. §4.6 item 7: the tasks still under a legacy MAIN_SYNC item on this line get their landing
    // queued again, and that landing closes their item.
    if (isTaskStagingOrLandingKind(job.kind) && state === 'LANDED' && !isTaskHoldingRef(job.targetRef)) {
      await resolveLineSyncOnLanding(tx, { projectId: job.projectId, serialKey: job.serialKey, jobId: job.id });
      for (const legacyTaskId of legacySyncTaskIds) {
        await queueLandingRetry(tx, {
          ownerId: job.ownerId, projectId: job.projectId, taskId: legacyTaskId, cause: 'MAIN_SYNC_HELD',
        });
      }
    }
    const rearmedItemId = isTaskStagingOrLandingKind(job.kind) && job.taskId
      && (receiptState !== null || (job.kind === 'STAGE_TASK' && isTaskHoldingRef(job.targetRef) && jobLanded(effectiveState)))
      && !leftWorkBehind
      ? await rearmItemFixedBy(tx, job.taskId, job.serialKey)
      : null;

    // docs/design/protected-branch-landing.md §4.4: GitHub merged the pull request onto a target that moved in the
    // second after Orbit read it, so the tree on the target is not the tree the checks passed on. The work is on the
    // target and the job is LANDED with the real tree — J2's one exception, recorded rather than hidden — and this
    // item, opened in the same transaction, asks for the project's check to run on the target. Opened after the
    // landing answered the task's open items above, so the landing does not close the item it is the reason for.
    if (pullRequestEnd && state === 'LANDED' && body.landedTreeSha !== body.testedTreeSha) {
      const landingSessionId = job.landingId
        ? (await tx.projectLanding.findUnique({ where: { id: job.landingId }, select: { sessionId: true } }))?.sessionId ?? null
        : null;
      const targetBranch = shortBranchName(job.targetRef);
      const opened = await recordIntegrationFailure(tx, {
        projectId: job.projectId,
        ownerId: job.ownerId,
        jobId: job.id,
        taskId: liveTaskId,
        sessionId: job.sessionId,
        promotionId: job.promotionId,
        state: 'ERROR',
        title: `Run the project's check on ${targetBranch}: pull request #${pullRequestEnd.number} merged onto a ${targetBranch} that had moved`,
        dedupeKey: `IE:pull-request-tree:${job.id}`,
        payload: failurePayload('ERROR', {
          kind: job.kind,
          phase: 'VERIFY',
          targetRef: job.targetRef,
          targetSha: body.targetShaBefore ?? null,
          conflicts: [],
          checks,
          checkBudgets: null,
          errorCode: 'LANDED_TREE_MISMATCH',
          errorDetail: {
            detail: `GitHub merged pull request #${pullRequestEnd.number} after ${targetBranch} moved, so the tree on `
              + `${targetBranch} is not the one Orbit's checks passed on. The work is on ${targetBranch}; run the `
              + 'project\'s check there.',
            pullRequest: { number: pullRequestEnd.number, url: pullRequestEnd.url },
            expectedTree: body.testedTreeSha ?? null,
            actualTree: body.landedTreeSha ?? null,
            landedSha: body.landedSha ?? null,
          },
          upstreamMovedCommits: null,
          outdatedRunner: null,
          candidateSourceKind: null,
          landingSessionId,
          round: job.round ?? null,
          generation: job.generation,
          retry: null,
          skippedCheck: null,
        }),
      });
      if (opened) {
        openItemId = opened.itemId;
        handedTo = { itemId: opened.itemId, assignee: opened.assignee, itemKind: 'INTEGRATION_ERROR' };
      }
    }
    // §2.9 LS2: the facts this result IS — each check's result, a refused push, the answer itself,
    // who it was handed to, an abandonment — recorded in the transaction that wrote the terminal
    // state, after every write above so the row they read is the one that stands. A replay writes
    // none of them twice: each key is the fact.
    await appendResultEvents(tx, {
      job,
      requestedState: state,
      effectiveState,
      body,
      checks,
      upstreamMovedCommits,
      platformEnd,
      pullRequestEnd,
      handedTo,
      movedMain: promotion?.movedMain ?? null,
      finishedAt: terminalData.finishedAt,
    });

    return {
      answer: {
        accepted: true,
        state: state as never,
        receiptIds: [...receiptIds, ...promotionReceiptIds, ...recoveredReceiptIds],
        openItemId,
      },
      after: {
        projectId: job.projectId,
        // J10: the release the tasks downstream were waiting for is the receipt, so this is non-null
        // exactly when one was written above — a `NOTHING_TO_LAND` with the task's work on another
        // branch released nothing, and dispatching the dependents of work that did not move would be
        // the same false claim one layer out. A `STAGE_TASK` targeting a per-task holding ref writes
        // no staging receipt (`writesStagingOrLandingReceipt === false`).
        landedTaskId: ((jobLanded(effectiveState) && !(job.kind === 'STAGE_TASK' && isTaskHoldingRef(job.targetRef)))
          || receiptIds.length > 0) && !job.promotionId
          ? job.taskId
          : null,
        // §10.5 O-L6: a task branch's check that saw the work on the upstream wrote its receipt.
        ...(promotion?.landedTaskIds?.length ? { landedTaskIds: promotion.landedTaskIds } : {}),
        ...(promotion?.ownerItemIds?.length ? { ownerItemIds: promotion.ownerItemIds } : {}),
        openItemIds: [openItemId, rearmedItemId].filter((id): id is string => id !== null),
        // M-F1 for a landing, M-F4 for a promotion that ended: both are the queue getting shorter.
        considerPromotionProjectId:
          job.kind === 'LAND_TASK' || job.kind === 'LAND_PROMOTION' ? job.projectId : null,
        // Agent-First Landing §5.1: wake Coordinator via LANDING_WORK_READY once staged code settles,
        // and unblock J9 dependents immediately when STAGE_TASK targeted `refs/heads/project/<slug>`.
        ...(job.kind === 'STAGE_TASK' && jobLanded(effectiveState) && !leftWorkBehind
          ? {
              stagedProjectId: job.projectId,
              ...(!isTaskHoldingRef(job.targetRef) && job.taskId ? { stagedBranchTaskId: job.taskId } : {}),
            }
          : {}),
        ...(w7ReentryCandidateId ? { w7ReentryCandidateId, w7ReentryWakeRunnerIds } : {}),
        receiptIds: [...receiptIds, ...promotionReceiptIds, ...recoveredReceiptIds],
        ...(promotion?.state === 'MERGED' ? { mergedPromotionId: promotion.promotionId } : {}),
      },
    };
  }, onRetry).catch((error: unknown) => {
    if (error instanceof CancelInsteadOfPullRequest) return error;
    throw error;
  });
  if (applied instanceof CancelInsteadOfPullRequest) {
    // J-T14 with a stop asked of the claim: the attempt pushed only its landing branch, and it ends as the stop
    // asked — through this same door, as a runner's CANCELLED would, in a transaction of its own.
    const stopped = await applyIntegrationJobResult(prisma, {
      ...input,
      body: { ...input.body, state: 'CANCELLED', phase: 'PUSH' },
    }, onRetry);
    return applied.abandoned && stopped.after
      ? { ...stopped, after: { ...stopped.after, abandonedLandingRef: applied.abandoned } }
      : stopped;
  }
  // §2.9 LS3: the landing / cancellation fact is committed, so the subjects it settles close in
  // their own transaction — never inside this one, and never from a claim. Idempotent: a resend
  // finds the job terminal, and this still runs and settles what is still open.
  await settleLandingAfterJobResult(prisma, input.jobId);
  // §2.9 LS1's last compensation point: the result is committed and its subjects settled, so a
  // subject that never got its row gets one now — terminal, exactly as `ensure` writes a settled
  // subject. It runs after settlement on purpose: the row then starts in the status the subject
  // ended in, instead of being inserted open and moved a statement later.
  await ensureLandingSessionAfterClaim(prisma, input.jobId);
  return applied;
}

/**
 * Each check's start and result, as a result records them (§2.9 LS2): reconstructed from the result's durations for a
 * legacy claim, which reports only at step boundaries. Also written by J-T14 when the checks' answer is a pull request
 * (docs/design/protected-branch-landing.md §4.2): the landing that follows hours later keeps these instants, because
 * each key is the check and a replay inserts nothing.
 */
async function appendCheckResultEvents(
  tx: Prisma.TransactionClient,
  input: { job: ResultJobRow; checks: RunnerCheckResult[]; finishedAt: Date },
): Promise<void> {
  const job = input.job;
  const claim = Number(job.claimGeneration);
  const round = job.round ?? null;
  const runner = input.checks.length > 0 && job.runnerId
    ? await tx.runner.findFirst({ where: { id: job.runnerId }, select: { name: true } })
    : null;
  // The checks ran one after the other, so the one that finished last ended at `finishedAt` and
  // the one before it the later check's duration earlier; each started its own duration before
  // that. The instants are explicit so the section reads start → finish → the answer, whatever
  // order the rows are written in.
  let trailingMs = 0;
  const instants: Array<{ startedAt: Date; endedAt: Date }> = new Array(input.checks.length);
  for (let index = input.checks.length; index >= 1; index -= 1) {
    const durationMs = Math.max(0, input.checks[index - 1].durationMs);
    const endedAt = new Date(input.finishedAt.getTime() - trailingMs);
    instants[index - 1] = { startedAt: new Date(endedAt.getTime() - durationMs), endedAt };
    trailingMs += durationMs;
  }
  for (let index = 1; index <= input.checks.length; index += 1) {
    const check = input.checks[index - 1];
    const { startedAt, endedAt } = instants[index - 1];
    await appendIntegrationJobEvent(tx, {
      jobId: job.id,
      key: `check-start:${claim}:${round ?? 0}:${index}`,
      kind: 'CHECK_STARTED',
      claim,
      round,
      check: { name: check.name, index },
      phase: 'CHECK',
      data: {
        name: check.name,
        index,
        ...(check.scope ? { scope: check.scope } : {}),
        startedAt: startedAt.toISOString(),
        derivedFromDuration: true,
      },
      text: checkStartedText(check, claim, runner?.name ?? null),
      at: startedAt,
    });
    await appendIntegrationJobEvent(tx, {
      jobId: job.id,
      key: `check-done:${claim}:${round ?? 0}:${index}`,
      kind: 'CHECK_FINISHED',
      claim,
      round,
      check: { name: check.name, index },
      phase: 'CHECK',
      data: {
        name: check.name,
        index,
        ...(check.scope ? { scope: check.scope } : {}),
        ...(check.skipped ? { skipped: check.skipped, files: check.files, reason: check.reason } : {}),
        exitCode: check.exitCode,
        expectedExitCode: check.expectedExitCode,
        timedOut: check.timedOut,
        durationMs: check.durationMs,
        finishedAt: endedAt.toISOString(),
      },
      text: checkFinishedText(check),
      at: endedAt,
    });
  }
}

/** The item or card a result handed to somebody, for the timeline's `HANDED_TO` fact. */
interface ResultHandedTo { itemId: string; assignee: 'COORDINATOR' | 'OWNER'; itemKind: string }

/** Who answered the item about a claim's silence (§4.6 X-E5): whoever ended the job, or the platform for a result. */
function leaseItemResolver(platformEnd: IntegrationJobPlatformEnd | undefined, ownerId: string): Parameters<typeof resolveLeaseExpiredItems>[2] {
  if (!platformEnd) return { resolvedBy: 'PLATFORM' };
  return platformEnd.by === 'owner'
    ? { resolvedBy: 'USER', resolvedByUserId: platformEnd.userId ?? ownerId }
    : { resolvedBy: 'COORDINATOR', resolvedBySessionId: platformEnd.sessionId ?? null };
}

/** The job columns the result's timeline facts are written from. */
interface ResultJobRow {
  id: string;
  ownerId: string;
  kind: string;
  targetRef: string;
  upstreamRef: string;
  sourceRef: string;
  claimGeneration: bigint;
  runnerId: string | null;
  round: number | null;
}

/**
 * The facts a result IS, appended in the transaction that wrote the terminal state (§2.9 LS2):
 * each check's start and result, a refused push with its moved commits, the answer, who it was
 * handed to, and — for J-T10 — the abandonment with who pressed it and why.
 *
 * A CHECK START THE RUNNER NEVER REPORTED is reconstructed from the result's own durations: a
 * legacy claim reports only at step boundaries, and the timeline still owes each check a start
 * line. The instant is the result's `finishedAt` less the durations of the checks that ran at or
 * after it, and the event says so (`derivedFromDuration`); a start a v2 report already recorded is
 * the row that stands, because the key is the check.
 */
async function appendResultEvents(
  tx: Prisma.TransactionClient,
  input: {
    job: ResultJobRow;
    /** The state the runner spelled; `effectiveState` is what the row was written with. */
    requestedState: string;
    effectiveState: string;
    body: IntegrationJobResultRequest;
    checks: IntegrationCheckResult[];
    upstreamMovedCommits: UpstreamMovedCommitsEnriched | null;
    platformEnd?: IntegrationJobPlatformEnd | undefined;
    pullRequestEnd?: IntegrationJobPullRequestEnd | undefined;
    /** The push carried the owner's own token (Push as me, §5.2), and the rules GitHub said it went past. */
    pushedAs?: MergeReceiptPushedAs | null;
    handedTo: ResultHandedTo | null;
    /** A moved-main fact the promotion's own transition produced, written after the answer. */
    movedMain?: { kind: 'RECHECK_ON_MOVED_MAIN' | 'NEXT_GENERATION'; text: string; data: Record<string, unknown> } | null;
    finishedAt: Date;
  },
): Promise<void> {
  const job = input.job;
  const claim = Number(job.claimGeneration);
  const round = job.round ?? null;
  const phase = input.body.phase ?? null;

  // A required check GitHub ran on the pull request (J-T16) is not one of the runner's: its line is the pull request
  // door's (`PULL_REQUEST`), and the runner's own were written when the attempt began to wait (J-T14).
  await appendCheckResultEvents(tx, {
    job, checks: input.checks.filter(isRunnerCheck), finishedAt: input.finishedAt,
  });

  // J-T13 / M-T12: the push was refused because the upstream moved, with the control plane's own
  // reading of each commit (`outsideQueue`, and `landedBy` — ids for this account, only the reason
  // for another account's). A refused push is what the runner says it is: it reached PUSH and the
  // remote would not take it, whether it answers ERROR (an owner-confirmed landing ends there) or
  // READY (an Automatic landing hands the candidate back and checks again) — the v4 board shows
  // `Push refused` before `main moved … checking again` in both. A moved list reported before the
  // push (phase FETCH) is not a refusal and belongs to the recheck line alone.
  if (input.upstreamMovedCommits && phase === 'PUSH') {
    await appendIntegrationJobEvent(tx, {
      jobId: job.id,
      key: 'push-refused',
      kind: 'PUSH_REFUSED',
      claim,
      round,
      phase,
      data: { upstreamMovedCommits: input.upstreamMovedCommits },
      text: pushRefusedText(input.upstreamMovedCommits),
      // The push was refused before the runner reported the result; the two facts share this
      // transaction's instant and are ordered by the ledger's sequence, which is write order.
      at: input.finishedAt,
    });
  }

  await appendIntegrationJobEvent(tx, {
    jobId: job.id,
    key: 'result',
    kind: 'RESULT',
    claim,
    round,
    phase,
    data: {
      state: input.effectiveState,
      requestedState: input.requestedState,
      errorCode: input.body.errorCode ?? null,
      sourceFullyApplied:
        typeof input.body.sourceFullyApplied === 'boolean' ? input.body.sourceFullyApplied : null,
      landedSha: input.body.landedSha ?? null,
      targetShaBefore: input.body.targetShaBefore ?? null,
      finishedAt: input.finishedAt.toISOString(),
      ...(input.platformEnd ? { abandoned: true } : {}),
      ...(input.pullRequestEnd
        ? { pullRequest: { number: input.pullRequestEnd.number, url: input.pullRequestEnd.url } }
        : {}),
      ...(input.pushedAs ? { pushedAs: input.pushedAs.pushedAs, bypassedRules: input.pushedAs.bypassedRules } : {}),
    },
    ...(input.pullRequestEnd ? { actor: { type: 'PLATFORM' as const } } : {}),
    text: resultText({
      state: input.requestedState,
      effectiveState: input.effectiveState,
      phase,
      targetRef: job.targetRef,
      upstreamRef: job.upstreamRef,
      landedSha: input.body.landedSha ?? null,
      targetShaBefore: input.body.targetShaBefore ?? null,
      sourceFullyApplied: input.body.sourceFullyApplied ?? null,
      errorCode: input.body.errorCode ?? null,
    }),
    at: input.finishedAt,
  });

  // docs/design/protected-branch-landing.md §14: the landing timeline's own line for the merge GitHub made. The door's
  // failure ends (J-T16 to J-T20) write their own line after the commit.
  if (input.pullRequestEnd && input.requestedState === 'LANDED') {
    await appendIntegrationJobEvent(tx, {
      jobId: job.id,
      key: 'pull-request:merged',
      kind: 'PULL_REQUEST',
      claim,
      round,
      phase,
      actor: { type: 'PLATFORM' },
      data: {
        step: 'MERGED',
        number: input.pullRequestEnd.number,
        url: input.pullRequestEnd.url,
        mergeMethod: input.pullRequestEnd.mergeMethod,
        mergedBy: input.pullRequestEnd.mergedBy,
        landedSha: input.body.landedSha ?? null,
      },
      text: `Merged pull request #${input.pullRequestEnd.number}${input.pullRequestEnd.mergedBy ? ` (${input.pullRequestEnd.mergedBy})` : ''}`,
      at: input.finishedAt,
    });
  }

  // A moved main the promotion answered inside this same transaction: checking again (M-T12) or
  // the next generation under an owner's confirmation (J-T13). It is written AFTER the answer it
  // follows, with this attempt's claim and round, so the section draws in the order the door acted.
  if (input.movedMain) {
    await appendIntegrationJobEvent(tx, {
      jobId: job.id,
      key: input.movedMain.kind === 'RECHECK_ON_MOVED_MAIN' ? 'recheck-on-moved-main' : 'next-generation',
      kind: input.movedMain.kind,
      claim,
      round,
      data: input.movedMain.data,
      text: input.movedMain.text,
      at: input.finishedAt,
    });
  }

  // Who it was handed to, in the transaction that opened the item (LS2): derived lines read the
  // item's own row, but "this attempt handed it to somebody" is the attempt's fact.
  if (input.handedTo) {
    await appendIntegrationJobEvent(tx, {
      jobId: job.id,
      key: `handed:${input.handedTo.itemId}`,
      kind: 'HANDED_TO',
      claim,
      round,
      phase,
      actor: { type: input.handedTo.assignee === 'OWNER' ? 'OWNER' : 'COORDINATOR' },
      data: { itemId: input.handedTo.itemId, assignee: input.handedTo.assignee, itemKind: input.handedTo.itemKind },
      text: handedToText({
        assignee: input.handedTo.assignee,
        itemKind: input.handedTo.itemKind,
        targetRef: job.upstreamRef,
      }),
      // The hand-off follows the answer; same instant, later in write order.
      at: input.finishedAt,
    });
  }

  // J-T10: the platform ended a job nobody was reporting any more. Which door pressed it is the
  // fact the row cannot tell apart from a runner's own ERROR afterwards, so it is written here with
  // the reason the coordinator gave (the owner's door carries none).
  if (input.platformEnd) {
    const by = input.platformEnd.by === 'owner' ? 'OWNER' : 'COORDINATOR';
    await appendIntegrationJobEvent(tx, {
      jobId: job.id,
      key: 'abandoned',
      kind: 'ABANDONED',
      claim,
      round,
      phase,
      actor: {
        type: by,
        sessionId: input.platformEnd.sessionId ?? null,
        userId: by === 'OWNER' ? input.platformEnd.userId ?? job.ownerId : null,
      },
      reason: input.platformEnd.reason ?? null,
      data: {
        by: input.platformEnd.by,
        ...(input.platformEnd.sessionId ? { sessionId: input.platformEnd.sessionId } : {}),
        errorCode: input.body.errorCode ?? null,
      },
      text: abandonedText(by, input.platformEnd.reason ?? null),
      at: input.finishedAt,
    });
  }
}

/**
 * Insert the LANDING session row of the subject a claimed job belongs to (contract §2.9 LS1).
 *
 * Called only after a claim is committed — dispatch, a progress report, a result — which is the
 * rule LS1 states: only a claimed subject opens a conversation, and never a clock. The subject is
 * read off the job row rather than passed in, so a caller cannot name a subject this attempt does
 * not belong to. A subject whose row already exists is a no-op (`ensure` answers `created: false`),
 * and a failure here is logged rather than thrown: the fact that warranted the row is committed
 * either way, and the next compensation point tries again.
 */
async function ensureLandingSessionAfterClaim(prisma: PrismaService, jobId: string): Promise<void> {
  try {
    const job = await prisma.projectIntegrationJob.findUnique({
      where: { id: jobId },
      select: { landingId: true },
    });
    if (!job?.landingId) return;
    await ensureLandingSession(prisma, job.landingId, jobId);
  } catch (error) {
    logger.warn(
      `landing session for job ${jobId} not ensured: ${(error as Error)?.message ?? String(error)}`,
    );
  }
}

/** What the abandon door answers once the job is ended. */
export interface AbandonedIntegrationJob {
  jobId: string;
  kind: string;
  state: 'ERROR';
  /** J12's answer for this kind and claim: the only sentence the record may say about the push. */
  errorCode: 'RUNNER_LOST' | 'PUSH_OUTCOME_UNKNOWN';
  openItemId: string | null;
}

/**
 * J-T10's abandon (contract §2.2, §4.7): end a RUNNING job whose runner has stopped reporting, as
 * `ERROR`, through the SAME result transaction every runner-reported end goes through.
 *
 * WHY IT SHARES THAT TRANSACTION. Everything a result implies has to be written with it or not at
 * all, and an abandoned job implies the same things: its promotion's `BLOCKED` state (an error the
 * candidate's owner has to look at) and the J-T8 deferred DONE an abandoned `LAND_TASK` was
 * holding. Writing them anywhere else would let a reader see a terminal job with a transition
 * still owed, or the reverse.
 *
 * THE FAILURE ITEM, AND THE ONE IT DOES NOT OPEN. An abandoned generation is an `ERROR` like any
 * other, so it opens the project's `INTEGRATION_ERROR` item (§4 X table names J-T10's codes as a
 * source): the work is not on the line, no runner will ever report on it, and that item is how the
 * coordinator reaches `integration_retry`. The exception (J-T8, revision 24) is the generation
 * that was ALREADY ASKED TO STOP (`cancel_requested_at` set): stop and abandon both say that
 * generation is not wanted, and a card asking somebody to fix work deliberately given up would
 * have no door its owner would take. A promotion is blocked either way.
 *
 * WHAT IT DOES NOT DO. It does not queue the next generation (J-T1b): abandonment is "only end,
 * never re-queue", for all three kinds. The one exception is J-T8's deferred DONE — the enqueue a
 * task's second DONE was already owed when this generation was still in flight, which
 * `applyIntegrationJobResult` performs when the marker and the task's DONE are still there.
 *
 * WHICH ERROR CODE. `timedOutErrorCode`, J12's one rule, read off the row inside the transaction:
 * `CHECK_PROMOTION` is always `RUNNER_LOST` (it never pushes); `LAND_TASK` / `LAND_PROMOTION` are
 * `RUNNER_LOST` only when the current claim is v2 and `push_reported_generation IS NULL`; every
 * other claim, legacy included, is `PUSH_OUTCOME_UNKNOWN` and may not claim nothing was pushed.
 */
export async function abandonIntegrationJob(
  prisma: PrismaService,
  input: {
    jobId: string;
    projectId: string;
    /** The tenant the caller acts in: another account's project or job answers as one that is not there. */
    ownerId: string;
    by: 'owner' | 'coordinator';
    /** The coordinator's acting session, checked against the project's current one. */
    sessionId?: string;
    /** Who pressed on the owner's door: in a team, only the project's person in charge may. */
    userId?: string;
    /** The coordinator's explanation, kept on `error_detail`; the owner's door carries none. */
    reason?: string;
  },
  onRetry?: Parameters<typeof withTransactionRetry>[2],
): Promise<{ abandoned: AbandonedIntegrationJob; after: IntegrationResultAftermath | null }> {
  const pressedBy = input.by === 'owner' ? input.userId ?? input.ownerId : null;
  if (pressedBy) await assertInCharge(prisma, input.ownerId, pressedBy, { projectId: input.projectId });
  const applied = await applyIntegrationJobResult(prisma, {
    jobId: input.jobId,
    projectId: input.projectId,
    ownerId: input.ownerId,
    // The claim the fence names is decided inside the transaction; these are placeholders the
    // platform-end branch replaces with the row's own claim before anything reads them.
    body: { claimGeneration: '0', leaseOwner: '', state: 'ERROR' },
  }, onRetry, {
    by: input.by,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(pressedBy ? { userId: pressedBy } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
  });
  // The row is terminal and immutable now (J4), so this read is a fact, not a race.
  const row = await prisma.projectIntegrationJob.findUniqueOrThrow({
    where: { id: input.jobId },
    select: { kind: true, errorCode: true },
  });
  return {
    abandoned: {
      jobId: input.jobId,
      kind: row.kind,
      state: 'ERROR',
      errorCode: (row.errorCode ?? 'RUNNER_LOST') as AbandonedIntegrationJob['errorCode'],
      openItemId: applied.answer.openItemId,
    },
    after: applied.after,
  };
}

/**
 * J-T13's commits as the job row stores them: the runner's list, with the control plane's own
 * reading of each entry added.
 *
 * `outsideQueue` is true when no LANDED LAND_PROMOTION or LAND_CANDIDATE on this serial key names the commit as its
 * `landed_sha` — it arrived on the upstream by some other route (a session's own merge, a hand
 * push, another queue's work that this one did not record). `landedBy` names that landing when one
 * exists: this account gets its job and candidate ids, and another account gets only the fact —
 * never its ids, which are not this account's to read.
 *
 * A malformed list from a runner is stored as much of itself as can be read, or not at all: what a
 * job reports must not be able to fail the result that records it.
 */
async function enrichUpstreamMovedCommits(
  tx: Prisma.TransactionClient,
  input: { ownerId: string; serialKey: string; moved: UpstreamMovedCommits | null },
): Promise<UpstreamMovedCommitsEnriched | null> {
  const moved = input.moved;
  if (!moved || typeof moved !== 'object' || !Array.isArray(moved.commits)) return null;
  const commits = moved.commits
    .filter((commit) => commit != null && typeof commit.sha === 'string' && SHA40.test(commit.sha))
    .slice(0, 20)
    .map((commit) => ({
      sha: commit.sha,
      subject: typeof commit.subject === 'string' ? [...commit.subject].slice(0, 200).join('') : '',
    }));
  const total = Number.isSafeInteger(moved.total) && moved.total >= 0 ? moved.total : commits.length;
  if (commits.length === 0 && total === 0) return null;
  const landings = commits.length === 0 ? [] : await tx.projectIntegrationJob.findMany({
    where: {
      serialKey: input.serialKey,
      OR: [{ kind: 'LAND_PROMOTION', promotionId: { not: null } }, { kind: 'LAND_CANDIDATE' }],
      state: 'LANDED',
      landedSha: { in: commits.map((commit) => commit.sha) },
    },
    orderBy: { finishedAt: 'asc' },
    select: { id: true, ownerId: true, promotionId: true, landingId: true, landedSha: true },
  });
  const candidateLandings = landings.flatMap((landing) =>
    landing.promotionId === null && landing.landingId && landing.ownerId === input.ownerId ? [landing.landingId] : []);
  const candidates = new Map(candidateLandings.length === 0 ? [] : (await tx.projectLandingCandidate.findMany({
    where: { landingId: { in: candidateLandings } },
    select: { id: true, landingId: true },
  })).map((candidate) => [candidate.landingId, candidate.id] as const));
  const bySha = new Map<string, (typeof landings)[number]>();
  for (const landing of landings) {
    if (landing.landedSha && !bySha.has(landing.landedSha)) bySha.set(landing.landedSha, landing);
  }
  return {
    total,
    commits: commits.map((commit) => {
      const landing = bySha.get(commit.sha);
      return {
        ...commit,
        outsideQueue: landing === undefined,
        ...(landing
          ? {
            landedBy: landing.ownerId === input.ownerId
              ? landing.promotionId
                ? { jobId: landing.id, promotionId: landing.promotionId }
                : { jobId: landing.id, candidateId: candidates.get(landing.landingId ?? '') ?? null }
              : { reason: 'ANOTHER_ACCOUNT' as const },
          }
          : {}),
      };
    }),
  };
}

/** A full commit sha, as the result route accepts one. */
const SHA40 = /^[0-9a-f]{40}$/;

/**
 * J12's receipt repair: for each earlier landing on this serial key whose push outcome nobody could
 * read and whose tested commit the runner found on the target, write the receipt that landing never
 * got to report — against ITS job, in this job's result transaction.
 *
 * The old ERROR row is not touched (J4): its state is the record of what was known then, and the
 * receipt's detail names it (`integrationJobId`), which is the association. A task's landing writes
 * the J8 receipt; a promotion's, and a landing candidate's, write the M9 receipts for the tasks they
 * carried, and a candidate's a line on its own job's timeline too, which is all there is to write when
 * it carried commits alone. Like a promotion, the candidate itself is not moved. Nothing is written
 * when the facts a receipt needs are missing (a purged session, a task whose branch tip was never
 * recorded), and a result that names a job this queue never listed is ignored.
 *
 * Found here, before the result transaction locks or writes anything, and written by
 * `recoverUnknownPushReceipts`: the sessions and tasks each repair's receipts name are locked with the
 * result's own (`applyIntegrationJobResult`). Reads only, of rows that transaction does not write. A job
 * named twice is repaired once.
 */
async function planUnknownPushRepairs(
  tx: Prisma.TransactionClient,
  /** `jobId`: the landing whose fetch found them. */
  input: { jobId: string; ownerId: string; serialKey: string; checks: { jobId?: unknown; landed?: unknown }[] },
): Promise<UnknownPushRepair[]> {
  const repairs: UnknownPushRepair[] = [];
  const named = new Set<string>();
  for (const check of input.checks) {
    if (check == null || check.landed !== true || typeof check.jobId !== 'string' || named.has(check.jobId)) continue;
    named.add(check.jobId);
    const unknown = await tx.projectIntegrationJob.findFirst({
      where: {
        id: check.jobId,
        ownerId: input.ownerId,
        serialKey: input.serialKey,
        state: 'ERROR',
        errorCode: 'PUSH_OUTCOME_UNKNOWN',
      },
      select: {
        id: true, kind: true, projectId: true, sessionId: true, taskId: true, promotionId: true,
        sourceRef: true, targetRef: true, targetShaBefore: true, testedSha: true,
        testedTreeSha: true, sourceSha: true, mainSyncSha: true, confirmedAutomatically: true, landingId: true,
        claimGeneration: true, events: { where: { key: RECOVERED_PUSH_EVENT_KEY }, select: { id: true } },
      },
    });
    if (!unknown || !unknown.testedSha || unknown.events.length > 0) continue;
    const testedSha = unknown.testedSha;
    const already = await tx.sessionMergeReceipt.findFirst({
      where: {
        ownerId: input.ownerId,
        detail: { path: ['integrationJobId'], equals: unknown.id },
      },
      select: { id: true },
    });
    if (already) continue;
    if (isTaskStagingOrLandingKind(unknown.kind) && !isTaskHoldingRef(unknown.targetRef)) {
      const session = unknown.sessionId
        ? await tx.session.findFirst({ where: { id: unknown.sessionId }, select: { id: true } })
        : null;
      // The receipt's session is a foreign key; a purged one gets none, exactly as the ordinary
      // landing path writes one only for a session that is still there.
      if (!session || !unknown.sourceSha) continue;
      const sourceSha = unknown.sourceSha;
      const task = unknown.taskId
        ? await tx.task.findFirst({ where: { id: unknown.taskId }, select: { id: true } })
        : null;
      repairs.push({
        sessionIds: [session.id],
        taskIds: task ? [task.id] : [],
        write: (recoveryHeld) => MergeReceiptService.fromIntegrationJob(tx, {
          ownerId: input.ownerId,
          sessionId: session.id,
          taskId: task?.id ?? null,
          projectId: unknown.projectId,
          jobId: unknown.id,
          // The push happened: the target holds the tested commit, and that is what landed.
          state: 'LANDED',
          sourceBranch: shortBranchName(unknown.sourceRef),
          targetBranch: shortBranchName(unknown.targetRef),
          sourceSha,
          targetShaBefore: unknown.targetShaBefore,
          landedSha: testedSha,
          rebaseBaseSha: unknown.mainSyncSha ?? unknown.targetShaBefore,
          testedTreeSha: unknown.testedTreeSha,
          landedTreeSha: unknown.testedTreeSha,
          mainSyncSha: unknown.mainSyncSha,
          recoveredUnknownPush: true,
          recoveryHeld,
        }),
      });
      continue;
    }
    if (unknown.kind === 'LAND_PROMOTION' && unknown.promotionId) {
      const promotionId = unknown.promotionId;
      repairs.push({
        ...await upstreamReceiptSubjects(tx, promotionId),
        write: (recoveryHeld) => recoverPromotionPushReceipts(tx, {
          promotionId,
          jobId: unknown.id,
          testedSha,
          targetShaBefore: unknown.targetShaBefore,
          testedTreeSha: unknown.testedTreeSha,
          confirmedAutomatically: unknown.confirmedAutomatically,
          recoveryHeld,
        }),
      });
      continue;
    }
    if (unknown.kind === 'LAND_CANDIDATE') {
      const candidate = await landedCandidateOf(tx, unknown);
      if (!candidate) continue;
      repairs.push({
        ...await candidateReceiptSubjectIds(tx, candidate),
        write: async (recoveryHeld) => {
          const { receiptIds } = await writeCandidateLandedReceiptsInTx(tx, {
            candidate,
            jobId: unknown.id,
            state: 'LANDED',
            landedSha: testedSha,
            targetShaBefore: unknown.targetShaBefore,
            testedTreeSha: unknown.testedTreeSha,
            recoveredUnknownPush: true,
            recoveryHeld,
          });
          await appendIntegrationJobEvent(tx, {
            jobId: unknown.id,
            key: RECOVERED_PUSH_EVENT_KEY,
            kind: 'RESULT',
            claim: unknown.claimGeneration,
            actor: { type: 'PLATFORM' },
            data: { state: 'LANDED', recoveredUnknownPush: true, landedSha: testedSha, foundByJobId: input.jobId },
            text: recoveredPushText(unknown.targetRef, testedSha),
          });
          return receiptIds;
        },
      });
    }
  }
  return repairs;
}

/** The candidate a LAND_CANDIDATE job lands, as its receipts are written from it. A plain read. */
function landedCandidateOf(tx: Prisma.TransactionClient, job: { landingId: string | null }) {
  if (!job.landingId) return null;
  return tx.projectLandingCandidate.findFirst({
    where: { landingId: job.landingId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, ownerId: true, projectId: true, codebaseId: true, landingId: true, upstreamRef: true, sourceTaskIds: true,
      sourceCommits: true, baseSha: true, candidateCommitSha: true, candidateTreeSha: true, candidateRef: true, createdAt: true,
    },
  });
}

/** The live sessions and tasks a candidate's receipts name, to be locked before they are written. */
async function candidateReceiptSubjectIds(
  tx: Prisma.TransactionClient,
  candidate: Parameters<typeof resolveCandidateReceiptSubjects>[1],
): Promise<{ sessionIds: string[]; taskIds: string[] }> {
  const { liveTasks, entries } = await resolveCandidateReceiptSubjects(tx, candidate);
  return { sessionIds: entries.flatMap((entry) => (entry.sessionId ? [entry.sessionId] : [])), taskIds: [...liveTasks] };
}

/** One earlier landing J12 writes the receipts of: the sessions and tasks they name, and the write. */
interface UnknownPushRepair {
  sessionIds: string[];
  taskIds: string[];
  write: (recoveryHeld: ReadonlySet<string> | undefined) => Promise<string[]>;
}

/** J12's receipts, written in this job's result transaction as `planUnknownPushRepairs` found them. */
async function recoverUnknownPushReceipts(
  repairs: readonly UnknownPushRepair[],
  recoveryHeld: ReadonlySet<string> | undefined,
): Promise<string[]> {
  const receiptIds: string[] = [];
  for (const repair of repairs) receiptIds.push(...await repair.write(recoveryHeld));
  return receiptIds;
}

/**
 * The branches of this task whose sessions reported work of their own — the branches a delivery is
 * on, read by the same predicate that chose which one the line should have been handed
 * (`landing-source-branch.ts`).
 *
 * This is what decides whether the line's `NOTHING_TO_LAND` is a fact about the TASK or about the
 * branch it happened to be handed. No session reporting work: the task has nothing of its own to
 * land, and the receipt the answer writes is the fact §2.5 J9 releases its dependents on. Some
 * session reporting work: the task's delivery is somewhere the line was not shown, and a receipt
 * naming this target would be the false claim the incident of 2026-09-23 was made of.
 */
async function workSessionsReportingWork(
  tx: Prisma.TransactionClient,
  taskId: string,
): Promise<string[]> {
  const sessions = await tx.session.findMany({
    where: {
      taskId,
      startsTaskWork: true,
      deletedAt: null,
      isolationStatus: 'worktree',
      branch: { not: null },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { branch: true, changedFiles: true },
  });
  return [...new Set(
    sessions.filter(sessionReportedWork).map((session) => session.branch as string),
  )];
}

/**
 * What the task is told when the line reports that the branch it was handed carried nothing of the
 * task's own — the visible signal J-T5 owes, since the job row is not somewhere a person looks.
 *
 * It says what the line observed and, when the task has work on another branch, names it: that is
 * the delivery that is not on the target, and the reason the receipt was withheld.
 */
function nothingToLandComment(input: {
  branch: string;
  targetBranch: string;
  branchesWithWork: string[];
}): string {
  const where = input.branchesWithWork.length > 0
    ? `This task's own work is on \`${input.branchesWithWork.join('`, `')}\`, and the integration line was handed a different branch; `
      + `that delivery is not on \`${input.targetBranch}\` yet, so no receipt was written either.`
    : 'No session of this task ever reported work, so there really is nothing to land.';
  return `**Integration line: no commits to land (recorded by Orbit)**\n\n`
    + `The integration line was handed this task's branch \`${input.branch}\`, which has no commits since that session's starting point `
    + `(a session that ended after 0 turns, or one that never committed, leaves an empty branch like this). The landing job did not record it as landed, and pushed nothing.\n\n`
    + where;
}

/**
 * What the task is told when the line found every commit of the branch it was handed already on the
 * target (0410). This is the same visible signal, because nothing was pushed here either. The branch
 * DID carry the task's work, so the empty branch's words would be false. This says where the work is:
 * on the target, or, when the receipt was kept back, what kept it back.
 */
function fullyAppliedComment(input: {
  branch: string;
  targetBranch: string;
  branchesWithWork: string[];
  /** The branch the task's work ended on, when that is not the one the line was handed. */
  endedOn: string | null;
}): string {
  const where = input.endedOn !== null
    ? `This task's work last ended on branch \`${input.endedOn}\`, not on the one the integration line was handed; no receipt was written this time.`
    : input.branchesWithWork.length > 0
      ? `This task has other work on \`${input.branchesWithWork.join('`, `')}\`, which the integration line was not handed; `
        + `that part of the delivery is not on \`${input.targetBranch}\` yet, so no receipt was written.`
      : `This task's work is already on \`${input.targetBranch}\`.`;
  return `**Integration line: the branch's commits are already on the target (recorded by Orbit)**\n\n`
    + `The integration line was handed this task's branch \`${input.branch}\`, which carries this task's own commits, `
    + `but \`${input.targetBranch}\` already has every one of these changes (during the rebase each commit was skipped because its patch was already upstream). `
    + `The landing job did not record it as landed, and pushed nothing.\n\n`
    + where;
}

/** A check one of the runner's own steps ran: every check but a GITHUB_CHECK (J-T16). */
type RunnerCheckResult = IntegrationCheckResult & { name: Exclude<IntegrationCheckResult['name'], 'GITHUB_CHECK'> };

function isRunnerCheck(check: IntegrationCheckResult): check is RunnerCheckResult {
  return check.name !== 'GITHUB_CHECK';
}

/** What a person is shown about a failure (§4.2's payload column). */export function failurePayload(
  state: string,
  detail: {
    kind: string;
    baselineRed?: boolean;
    phase: string | null;
    targetRef: string;
    targetSha: string | null;
    conflicts: string[];
    checks: IntegrationCheckResult[];
    /** The budgets the checks were given, read only when one of them was stopped at its budget. */
    checkBudgets: CheckBudgets | null;
    errorCode: string | null;
    errorDetail: Record<string, unknown> | null;
    /** J-T13's commits, when a LAND_PROMOTION ended because the upstream moved under it. Its own
     *  top-level field, never inside `errorDetail` (which the delivery text quotes verbatim). */
    upstreamMovedCommits: UpstreamMovedCommitsEnriched | null;
    /** §10.5 O-L8: the runner a TASK_BRANCH check's SOURCE_BRANCH_MISSING came from, when it is out of date. */
    outdatedRunner: string | null;
    /** §10.5 O-L8: the source of the candidate this job is about, when it is about one. */
    candidateSourceKind: string | null;
    /** §2.9 LS1: the landing session this attempt belongs to; null for a job with no subject.
     *  Top-level, never inside `errorDetail`, and never read by the delivery text (G6). */
    landingSessionId: string | null;
    /** The round the failed claim last reported, from 1; null before one was reported (§2.2 J-T4). */
    round: number | null;
    /** Which generation of the landing this was, and — when the coordinator asked for it through
     *  `integration_retry` — what it reran and why (migration 0344). */
    generation: number;
    retry: {
      retryOfJobId: string;
      failureClass: string | null;
      reason: string | null;
      requestedBySessionId: string | null;
      requestedByUserId: string | null;
    } | null;
    /**
     * The merge check this generation did NOT run, when the account owner approved skipping it
     * (§2.4 J-S5, 0393). A failure of such a generation is about the rest of its work, and the item
     * has to say so: without it, a tree that came back red on the TASK_ACCEPTANCE alone would read
     * as the very check the owner had just taken off it.
     */
    skippedCheck: SkippedMergeCheckRecord | null;
  },
): Record<string, unknown> {
  // What every failure says about itself beside its own facts: the class its next step turns on
  // (J-T1b), and, for a rerun, the generation it was and what it was asked to answer — so a second
  // red is read as a second red, not as a first one.
  const classified = {
    failureClass: landingFailureClass({ state, checks: detail.checks, baselineRed: detail.baselineRed }),
    generation: detail.generation,
    // §4.2's payload: the landing this failure belongs to and the round it failed in, at the top
    // level of every INTEGRATION_* kind. `errorDetail` is quoted verbatim by the delivery text (G6),
    // so these never go inside it.
    landingSessionId: detail.landingSessionId,
    round: detail.round,
    // §10.5 O-L8: a candidate that is one task's branch, recorded for the words its item is written in.
    // The delivery text reads this one, so a project branch's payload stays without it (G6).
    ...(detail.candidateSourceKind === 'TASK_BRANCH' ? { sourceKind: detail.candidateSourceKind } : {}),
    ...(detail.retry ? { retry: detail.retry } : {}),
    ...(detail.skippedCheck ? { skippedCheck: detail.skippedCheck } : {}),
  };
  if (state === 'CONFLICT') {
    return {
      jobKind: detail.kind,
      phase: detail.phase,
      targetRef: detail.targetRef,
      targetSha: detail.targetSha,
      files: detail.conflicts.slice(0, 200),
      // Said explicitly because it is the first question a reader has: the branch did not move.
      nothingLanded: true,
      ...classified,
    };
  }
  if (state === 'CHECK_FAILED') {
    const failed = detail.checks.find((check) => !check.skipped && check.exitCode !== check.expectedExitCode)
      ?? detail.checks[detail.checks.length - 1];
    // A check stopped at its budget carries that budget, so its item says the limit it hit.
    const budget = failed?.timedOut && detail.checkBudgets && isRunnerCheck(failed)
      ? checkTimeoutSeconds(failed.name, detail.checkBudgets) : null;
    return {
      jobKind: detail.kind,
      check: failed ? { ...failed, ...(budget != null ? { timeoutSeconds: budget } : {}) } : null,
      branchUnchanged: true,
      ...classified,
    };
  }
  return {
    jobKind: detail.kind,
    errorCode: detail.errorCode,
    errorDetail: detail.errorDetail,
    ...(detail.upstreamMovedCommits ? { upstreamMovedCommits: detail.upstreamMovedCommits } : {}),
    ...(detail.outdatedRunner ? { outdatedRunner: detail.outdatedRunner } : {}),
    ...classified,
  };
}

type CheckBudgets = Parameters<typeof checkTimeoutSeconds>[1];

/**
 * The budgets the job's checks run under, from the same columns the claim's command reads them from
 * (`HELD_CLAIM_COLUMNS`): the task of the job's session, and the job's codebase.
 */
async function checkBudgetsOf(
  tx: Prisma.TransactionClient,
  job: { sessionId: string | null; codebaseId: string },
): Promise<CheckBudgets | null> {
  const rows = await tx.$queryRaw<CheckBudgets[]>(Prisma.sql`
    SELECT t."acceptance_timeout_seconds" AS "acceptanceTimeoutSeconds"
      FROM "project_codebase" cb
      LEFT JOIN "session" s ON s."id" = ${job.sessionId}::uuid
      LEFT JOIN "task" t ON t."id" = s."task_id"
     WHERE cb."id" = ${job.codebaseId}::uuid`);
  return rows[0] ?? null;
}

/**
 * §10.5 O-L8: the name to put on the item when this runner does not declare integration-observe/v1 at
 * this moment — its display name, else its name — or null when it does, or is gone.
 */
async function outdatedRunnerName(tx: Prisma.TransactionClient, runnerId: string): Promise<string | null> {
  const runner = await tx.runner.findFirst({
    where: { id: runnerId },
    select: { name: true, displayName: true, capabilities: true },
  });
  if (!runner || runner.capabilities.includes(INTEGRATION_OBSERVE_CLAIM)) return null;
  return runner.displayName || runner.name;
}

/** The runner clips its own output, and this clips it again: a row is not a log file. */
/** What a receipt the server writes for a merged pull request says about it (J-T15). */
function pullRequestReceipt(end: IntegrationJobPullRequestEnd): MergeReceiptPullRequest {
  return { number: end.number, url: end.url, mergeMethod: end.mergeMethod, mergedBy: end.mergedBy };
}

function clipChecks(checks: IntegrationCheckResult[]): IntegrationCheckResult[] {
  return checks.slice(0, 8).map((check) => ({
    ...check,
    outputTail: typeof check.outputTail === 'string' ? clipCheckTail(check.outputTail) : '',
    ...(check.baseline && typeof check.baseline === 'object'
      ? { baseline: clipBaselineRun(check.baseline) }
      : {}),
  }));
}

/** A baseline run (§3.1) is held to what its check is: the tail clipped and redacted, the error clipped. */
function clipBaselineRun(run: IntegrationCheckBaselineRun): IntegrationCheckBaselineRun {
  return {
    baseSha: typeof run.baseSha === 'string' ? run.baseSha.slice(0, 64) : '',
    ...(typeof run.exitCode === 'number' && Number.isInteger(run.exitCode) ? { exitCode: run.exitCode } : {}),
    ...(typeof run.durationMs === 'number' && Number.isFinite(run.durationMs) ? { durationMs: run.durationMs } : {}),
    ...(typeof run.outputTail === 'string' ? { outputTail: clipCheckTail(run.outputTail) } : {}),
    ...(typeof run.error === 'string' ? { error: redactCheckOutput(run.error).slice(0, 1_000) } : {}),
  };
}
