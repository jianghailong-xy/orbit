import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  toUuid,
  type GateVerdict,
  type LandingPlanRiskLevel,
  type LandingPlanStepKind,
  type LandingPlanStepStatus,
  type ProjectLandingCandidateDto,
  type ProjectLandingCandidateState,
  type ProjectLandingPlanDto,
  type ProjectLandingPlanStepDto,
  type ProjectLandingsResponse,
} from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { readSessionProjectMembership } from '../sessions/session-project-membership';
import { SessionsService } from '../sessions/sessions.service';
import {
  assertLandTreePreconditions,
  assertValidCandidateTransition,
  candidateHoldingRef,
  candidatePrepareSerialKey,
  computeStepQuiet,
  deterministicLandingSessionId,
  isLandingJ1Conflict,
  isTerminalCandidateState,
  refuseLandingCandidateActingSession,
  type CandidateFailureCode,
} from './landing-candidate';
import { writeCandidateLandedReceiptsInTx } from './landing-candidate-receipts';
import { openCandidateLanding, settleCandidateLanding } from './landing-session';
import {
  LandingVerifierService,
  type VerifierStepReportOutcome,
} from './landing-verifier.service';
import type { PolicyGateDiffMetadata } from './policy-gate';
import { PolicyGateService } from './policy-gate.service';
import { storeDerivedProjectStatus } from './project-done-derived';
import { ProjectMergedProducer } from './project-merged.producer';
import { ProjectOpenItemService } from './project-open-item.service';
import { PULL_REQUEST_VIEW_SELECT, pullRequestViewOf } from './pull-request-landing';

/**
 * Injectable holding-ref teardown callback for `refs/heads/orbit/candidate/<candidateId>`
 * (§7.1, §7.2). Defaults to a logged no-op until a runner git-cleanup dispatcher is wired.
 */
export const CANDIDATE_HOLDING_REF_CLEANER = Symbol('CANDIDATE_HOLDING_REF_CLEANER');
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
}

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
@Injectable()
export class LandingCandidateService {
  private readonly logger = new Logger(LandingCandidateService.name);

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
  ) {}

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
            coordinatorWorkspace: { select: { runnerId: true } },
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
        wakeRunnerId: project.coordinatorWorkspace?.runnerId ?? null,
      };
    }, loggedRetry(this.logger, 'landingCandidate.create'));

    if (committed.wakeRunnerId) {
      this.realtime?.notifyRunnerWake(committed.wakeRunnerId);
    }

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
      if (isTerminalCandidateState(candidate.state)) {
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
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: {
            state: 'PLANNING',
            baseSha: input.baseSha ?? null,
            candidateCommitSha: input.candidateCommitSha,
            candidateTreeSha: input.candidateTreeSha,
            candidateRef: candidate.candidateRef ?? candidateHoldingRef(candidate.id),
            policySessionId,
          },
          select: { id: true },
        });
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
        const openItemId = await this.policyGate.openCandidateExceptionItemInTx(tx, {
          ownerId: candidate.ownerId,
          projectId: candidate.projectId,
          candidateId: candidate.id,
          kind: 'INTEGRATION_CONFLICT',
          failureCode: 'CONFLICT',
          title: 'Landing candidate conflicted during prepare_candidate',
          detail: (input.conflicts ?? []).join(', ') || 'Merge/rebase conflict preparing candidate.',
          now,
        });
        return {
          alreadyTerminal: false,
          candidate,
          state: 'CONFLICT' as const,
          policySessionId: null,
          openItemId,
        };
      }

      assertValidCandidateTransition(candidate.state, 'FAILED');
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: 'FAILED', failureCode: 'PREPARE_ERROR', settledAt: now },
        select: { id: true },
      });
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
        await this.policyGate
          .spawnPolicyGateForPlanning(
            input.ownerId,
            committed.candidate.id,
            committed.policySessionId,
            input.diffOverride,
          )
          .catch((error) => {
            this.logger.warn(
              `failed to spawn POLICY_GATE PLANNING session ${committed.policySessionId}: ${(error as Error)?.message ?? error}`,
            );
          });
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
  }): Promise<{
    stepId: string | null;
    candidateId: string | null;
    stepStatus: string | null;
  }> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const step = await tx.projectLandingPlanStep.findFirst({
        where: { integrationJobId: input.integrationJobId, ownerId: input.ownerId },
        select: { id: true, candidateId: true, planId: true, stageIndex: true, status: true, name: true },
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
          summary: null as string | null,
        };
      }

      const now = new Date();
      const stalled = input.errorCode === 'STEP_OUTPUT_STALLED';
      const mutated = input.errorCode === 'CHECK_MUTATED_TREE';
      const nextStatus =
        input.jobState === 'READY' || input.jobState === 'LANDED'
          ? 'PASSED'
          : input.jobState === 'CANCELLED'
            ? 'CANCELLED'
            : 'FAILED';
      const summary = mutated
        ? `CHECK_MUTATED_TREE: ${input.summary ?? 'shell step modified tracked files'}`
        : stalled
          ? `STEP_OUTPUT_STALLED: ${input.summary ?? 'shell step produced no output past idle ceiling'}`
          : (input.summary ?? (nextStatus === 'PASSED' ? 'Shell step passed.' : `Shell step ended ${input.jobState}.`));

      await tx.projectLandingPlanStep.update({
        where: { id: step.id },
        data: {
          status: nextStatus,
          exitCode: input.exitCode ?? (nextStatus === 'PASSED' ? 0 : null),
          summary,
          finishedAt: now,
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
        summary,
      };
    }, loggedRetry(this.logger, 'landingCandidate.onShellStepCompleted'));

    if (!committed) return { stepId: null, candidateId: null, stepStatus: null };
    if (!committed.alreadySettled && committed.stepStatus !== 'CANCELLED') {
      await this.policyGate.advanceAfterStepFinished(
        input.ownerId,
        committed.candidateId,
        committed.stageIndex,
        { stalled: committed.stalled, stallSummary: committed.summary ?? undefined },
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
   * Transitions `AWAITING_OWNER -> LANDING` and enqueues `LAND_CANDIDATE` in the same rank-60 tx.
   */
  async approveCandidate(input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string | undefined;
    candidateTreeSha: string;
    policyRevision: number;
  }): Promise<{
    candidateId: string;
    state: 'LANDING';
    landJobId: string;
    candidateTreeSha: string;
    policyRevision: number;
  }> {
    refuseLandingCandidateActingSession(input.actingSessionId);
    if (typeof input.candidateTreeSha !== 'string' || typeof input.policyRevision !== 'number') {
      throw new BadRequestException({
        code: 'CANDIDATE_APPROVAL_CAS_INVALID',
        message: 'approve requires candidateTreeSha (40-char hex) and policyRevision (positive integer).',
      });
    }

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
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
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "serial_key" AS "serialKey", "policy_revision" AS "policyRevision",
               "upstream_ref" AS "upstreamRef", "base_sha" AS "baseSha",
               "candidate_commit_sha" AS "candidateCommitSha", "candidate_tree_sha" AS "candidateTreeSha",
               "candidate_ref" AS "candidateRef", "state", "gate_verdict" AS "gateVerdict"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "project_id" = ${input.projectId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      if (candidate.state !== 'AWAITING_OWNER') {
        throw new ConflictException({
          code: 'CANDIDATE_NOT_AWAITING_OWNER',
          message: `Cannot approve landing candidate in state ${candidate.state}.`,
          state: candidate.state,
        });
      }

      const [policy, plan, steps, project] = await Promise.all([
        tx.projectLandingPolicy.findUnique({
          where: { projectId: candidate.projectId },
          select: { confirmedAt: true, policyRevision: true, authority: true },
        }),
        tx.projectLandingPlan.findUnique({
          where: { candidateId: candidate.id },
          select: { candidateTreeSha: true, requiresOwnerNote: true },
        }),
        tx.projectLandingPlanStep.findMany({
          where: { candidateId: candidate.id },
          select: { id: true, name: true, status: true },
        }),
        tx.project.findFirst({
          where: { id: candidate.projectId, ownerId: candidate.ownerId },
          select: {
            coordinatorSessionId: true,
            coordinatorWorkspace: { select: { runnerId: true } },
          },
        }),
      ]);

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

      try {
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: { state: 'LANDING' },
          select: { id: true },
        });
      } catch (error) {
        if (isLandingJ1Conflict(error)) {
          throw new ConflictException({
            code: 'LANDING_J1_SERIAL_CONFLICT',
            message: `Another landing candidate is already LANDING on ${candidate.serialKey} (J1).`,
          });
        }
        throw error;
      }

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
          sessionId: project?.coordinatorSessionId ?? null,
          landingId: candidate.landingId,
          serialKey: candidate.serialKey,
          targetRef: candidate.upstreamRef,
          upstreamRef: candidate.upstreamRef,
          sourceRef: candidate.candidateRef ?? candidateHoldingRef(candidate.id),
          sourceSha: candidate.candidateCommitSha,
          upstreamSha: candidate.baseSha,
          testedSha: candidate.candidateCommitSha,
          testedTreeSha: candidate.candidateTreeSha,
          confirmedAutomatically: false,
          state: 'QUEUED',
          idempotencyKey: `ij:v1:LAND_CANDIDATE:${candidate.id}:${generation}`,
        },
        select: { id: true },
      });

      return {
        candidateId: candidate.id,
        landJobId,
        candidateTreeSha: candidate.candidateTreeSha!,
        policyRevision: candidate.policyRevision,
        wakeRunnerId: project?.coordinatorWorkspace?.runnerId ?? null,
      };
    }, loggedRetry(this.logger, 'landingCandidate.approve'));

    if (committed.wakeRunnerId) {
      this.realtime?.notifyRunnerWake(committed.wakeRunnerId);
    }
    this.push?.scheduleBadgeSync(input.ownerId);

    return {
      candidateId: committed.candidateId,
      state: 'LANDING',
      landJobId: committed.landJobId,
      candidateTreeSha: committed.candidateTreeSha,
      policyRevision: committed.policyRevision,
    };
  }

  /**
   * Owner interactive `/decline` (`POST /projects/:id/landings/:candidateId/decline`, §9.3, §10.3).
   * Strictly refuses any request carrying `X-Orbit-Session-Id`.
   */
  async declineCandidate(input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string | undefined;
    reason?: string;
  }): Promise<{ candidateId: string; state: 'DECLINED'; landingSettled: boolean; cleanedHoldingRef: string | null }> {
    refuseLandingCandidateActingSession(input.actingSessionId);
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
           AND "project_id" = ${input.projectId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      assertValidCandidateTransition(candidate.state, 'DECLINED');

      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: 'DECLINED', settledAt: new Date() },
        select: { id: true },
      });
      return candidate;
    }, loggedRetry(this.logger, 'landingCandidate.decline'));

    const teardown = await this.settleAndCleanHoldingRefPostCommit(
      committed,
      `declined:${input.reason?.trim() || 'owner declined'}`,
    );
    this.push?.scheduleBadgeSync(input.ownerId);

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
    projectId: string;
    candidateId: string;
    actingSessionId: string | undefined;
    reason?: string;
  }): Promise<CancelCandidateOutcome> {
    refuseLandingCandidateActingSession(input.actingSessionId);
    const outcome = await this.cancelOrSupersedeCandidate({
      ownerId: input.ownerId,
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
    now?: Date;
  }): Promise<ProjectLandingsResponse> {
    const project = await this.prisma.project.findFirst({
      where: { id: input.projectId, ownerId: input.ownerId },
      select: { id: true },
    });
    if (!project) throw new NotFoundException('project not found');

    const now = input.now ?? new Date();
    const candidates = await this.prisma.projectLandingCandidate.findMany({
      where: {
        projectId: input.projectId,
        ownerId: input.ownerId,
        ...(input.candidateId ? { id: input.candidateId } : {}),
        ...(input.state ? { state: input.state } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    if (input.candidateId && candidates.length === 0) {
      throw new NotFoundException('landing candidate not found');
    }
    if (candidates.length === 0) {
      return { projectId: input.projectId, candidates: [] };
    }

    const candidateIds = candidates.map((c) => c.id);
    const landingIds = [...new Set(candidates.map((c) => c.landingId))];
    const prIds = [...new Set(candidates.map((c) => c.pullRequestId).filter((id): id is string => Boolean(id)))];

    const [plans, steps, landings, prs] = await Promise.all([
      this.prisma.projectLandingPlan.findMany({
        where: { candidateId: { in: candidateIds }, ownerId: input.ownerId },
      }),
      this.prisma.projectLandingPlanStep.findMany({
        where: { candidateId: { in: candidateIds }, ownerId: input.ownerId },
        orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.projectLanding.findMany({
        where: { id: { in: landingIds }, ownerId: input.ownerId },
        select: { id: true, sessionId: true },
      }),
      prIds.length > 0
        ? this.prisma.githubPullRequest.findMany({
            where: { id: { in: prIds }, ownerId: input.ownerId },
            select: { id: true, ...PULL_REQUEST_VIEW_SELECT },
          })
        : Promise.resolve([]),
    ]);

    const planByCandidate = new Map(plans.map((p) => [p.candidateId, p]));
    const stepsByPlan = new Map<string, typeof steps>();
    for (const step of steps) {
      const list = stepsByPlan.get(step.planId) ?? [];
      list.push(step);
      stepsByPlan.set(step.planId, list);
    }
    const landingSessionById = new Map(landings.map((l) => [l.id, l.sessionId]));
    const prById = new Map(prs.map((p) => [p.id, pullRequestViewOf(p)]));

    const dtos: ProjectLandingCandidateDto[] = candidates.map((c) => {
      const planRow = planByCandidate.get(c.id);
      let candidateQuiet = false;
      let candidateQuietSeconds: number | null = null;
      let planDto: ProjectLandingPlanDto | null = null;

      if (planRow) {
        const planSteps = (stepsByPlan.get(planRow.id) ?? []).map((s): ProjectLandingPlanStepDto => {
          const { quiet, quietSeconds } = computeStepQuiet(s.status, s.outputMovedAt, now);
          if (quiet) {
            candidateQuiet = true;
            if (quietSeconds !== null && (candidateQuietSeconds === null || quietSeconds > candidateQuietSeconds)) {
              candidateQuietSeconds = quietSeconds;
            }
          }
          return {
            id: s.id,
            planId: s.planId,
            candidateId: s.candidateId,
            stageIndex: s.stageIndex,
            kind: s.kind as LandingPlanStepKind,
            name: s.name,
            why: s.why,
            spec: s.spec as unknown as ProjectLandingPlanStepDto['spec'],
            fromHardGuardrail: s.fromHardGuardrail,
            status: s.status as LandingPlanStepStatus,
            integrationJobId: s.integrationJobId,
            verifierSessionId: s.verifierSessionId,
            verifierRetryCount: s.verifierRetryCount,
            reusedStepId: s.reusedStepId,
            originalReceiptBaseSha: s.originalReceiptBaseSha,
            exitCode: s.exitCode,
            summary: s.summary,
            evidenceFileIds: Array.isArray(s.evidenceFileIds)
              ? s.evidenceFileIds.filter((id): id is string => typeof id === 'string')
              : [],
            outputMovedAt: s.outputMovedAt?.toISOString() ?? null,
            quiet,
            quietSeconds,
            startedAt: s.startedAt?.toISOString() ?? null,
            finishedAt: s.finishedAt?.toISOString() ?? null,
          };
        });
        planDto = {
          id: planRow.id,
          candidateId: planRow.candidateId,
          candidateCommitSha: planRow.candidateCommitSha,
          candidateTreeSha: planRow.candidateTreeSha,
          riskLevel: planRow.riskLevel as LandingPlanRiskLevel,
          rationale: planRow.rationale,
          staticDiffFindings: Array.isArray(planRow.staticDiffFindings)
            ? planRow.staticDiffFindings.filter((item): item is string => typeof item === 'string')
            : [],
          wikiSourcesUsed: Array.isArray(planRow.wikiSourcesUsed)
            ? (planRow.wikiSourcesUsed as unknown as ProjectLandingPlanDto['wikiSourcesUsed'])
            : [],
          explicitlySkipped: Array.isArray(planRow.explicitlySkipped)
            ? (planRow.explicitlySkipped as unknown as ProjectLandingPlanDto['explicitlySkipped'])
            : [],
          requiresOwnerNote: planRow.requiresOwnerNote,
          createdAt: planRow.createdAt.toISOString(),
          steps: planSteps,
        };
      }

      return {
        id: c.id,
        projectId: c.projectId,
        codebaseId: c.codebaseId,
        landingId: c.landingId,
        landingSessionId: landingSessionById.get(c.landingId) ?? null,
        serialKey: c.serialKey,
        policyRevision: c.policyRevision,
        upstreamRef: c.upstreamRef,
        sourceTaskIds: c.sourceTaskIds,
        sourceCommits: Array.isArray(c.sourceCommits)
          ? (c.sourceCommits as unknown as ProjectLandingCandidateDto['sourceCommits'])
          : [],
        baseSha: c.baseSha,
        candidateCommitSha: c.candidateCommitSha,
        candidateTreeSha: c.candidateTreeSha,
        candidateRef: c.candidateRef,
        state: c.state as ProjectLandingCandidateState,
        failureCode: c.failureCode,
        catchUpFromId: c.catchUpFromId,
        catchUpAttempt: c.catchUpAttempt,
        policySessionId: c.policySessionId,
        policyRetryCount: c.policyRetryCount,
        gateVerdict: (c.gateVerdict as GateVerdict | null) ?? null,
        gateSummary: c.gateSummary,
        pullRequestId: c.pullRequestId,
        pullRequest: c.pullRequestId ? (prById.get(c.pullRequestId) ?? null) : null,
        landedSha: c.landedSha,
        quiet: candidateQuiet,
        quietSeconds: candidateQuietSeconds,
        createdAt: c.createdAt.toISOString(),
        settledAt: c.settledAt?.toISOString() ?? null,
        plan: planDto,
      };
    });

    return { projectId: input.projectId, candidates: dtos };
  }

  /**
   * MCP `project_landing_get` (`GET /runner/projects/:id/landings`, §10.3): read-only candidate
   * observation scoped strictly to a session belonging to this project and owner.
   */
  async listLandingsForAgent(input: {
    ownerId: string;
    projectId: string;
    sessionId: string | undefined;
    candidateId?: string;
    state?: string;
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
      now: input.now,
    });
  }

  /**
   * Guarded candidate state transition across the remaining state machine edges
   * (`AWAITING_OWNER -> LANDING | DECLINED`, `LANDING -> PULL_REQUEST | LANDED | FAILED`,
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
    if (committed.to === 'LANDED') {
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
   * `JUDGING`, `AWAITING_OWNER`, `PULL_REQUEST`, and `LANDING` before its synchronous `PUSH`
   * boundary). Refuses with `409 CANDIDATE_PAST_PUSH_BOUNDARY` once `LAND_CANDIDATE` crosses `PUSH`.
   *
   * Rank-60 transaction records `CANCELLED`/`SUPERSEDED`, cancels plan steps, ends `QUEUED` jobs
   * directly (`0433`), and sets `cancelRequestedAt` on `RUNNING` jobs.
   * Post-commit edge tears down active `POLICY_GATE`/`LANDING_VERIFIER` sessions, auto-stops
   * `SANDBOX_SMOKE` sandboxes, cleans `refs/heads/orbit/candidate/<candidateId>`, and settles
   * `ProjectLanding`.
   */
  async cancelOrSupersedeCandidate(input: {
    ownerId: string;
    projectId?: string;
    candidateId: string;
    targetState: 'CANCELLED' | 'SUPERSEDED';
    reason: string;
  }): Promise<CancelCandidateOutcome> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        candidateRef: string | null;
        state: string;
        policySessionId: string | null;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "candidate_ref" AS "candidateRef",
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
        data: { state: input.targetState, settledAt: now },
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
    }

    // Post-commit teardown 3 & 4: clean holding ref and settle ProjectLanding (`subject = 'CANDIDATE'`).
    const { cleanedHoldingRef, landingSettled } = await this.settleAndCleanHoldingRefPostCommit(
      committed.candidate,
      `${committed.state}:${input.reason}`,
    );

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
   * Post-commit hook invoked by `IntegrationJobRelay` / `deliverIntegrationAftermath` whenever
   * a `PREPARE_CANDIDATE`, `LANDING_STEP_SHELL`, or `LAND_CANDIDATE` job commits a result.
   */
  async onIntegrationJobSettled(event: CandidateJobSettledEvent): Promise<void> {
    if (!event.landingId) return;
    const candidate = await this.prisma.projectLandingCandidate.findFirst({
      where: { landingId: event.landingId, ownerId: event.ownerId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, state: true },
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
      await this.onPrepareCompleted({
        ownerId: event.ownerId,
        candidateId: candidate.id,
        outcome,
        baseSha: event.upstreamSha ?? null,
        candidateCommitSha: event.testedSha ?? null,
        candidateTreeSha: event.testedTreeSha ?? null,
        conflicts: event.conflicts ?? [],
        errorDetail: event.errorCode ?? undefined,
      });
      return;
    }

    if (event.kind === 'LANDING_STEP_SHELL') {
      const checks = Array.isArray(event.checks) ? (event.checks as Array<{ exitCode?: unknown; outputTail?: unknown }>) : [];
      const firstCheck = checks[0];
      const exitCode = typeof firstCheck?.exitCode === 'number' ? firstCheck.exitCode : null;
      const summary = typeof firstCheck?.outputTail === 'string' && firstCheck.outputTail.trim()
        ? firstCheck.outputTail.trim().slice(-500)
        : null;
      await this.onShellStepCompleted({
        ownerId: event.ownerId,
        integrationJobId: event.jobId,
        jobState: event.state,
        exitCode,
        errorCode: event.errorCode ?? null,
        summary,
      });
      return;
    }

    if (event.kind === 'LAND_CANDIDATE') {
      const fullCandidate = await this.prisma.projectLandingCandidate.findFirst({
        where: { id: candidate.id, ownerId: event.ownerId },
        select: {
          id: true,
          ownerId: true,
          projectId: true,
          codebaseId: true,
          landingId: true,
          candidateRef: true,
          state: true,
        },
      });
      if (!fullCandidate) return;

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
          await this.transitionCandidateState({
            ownerId: event.ownerId,
            candidateId: fullCandidate.id,
            to: 'LANDED',
            landedSha: event.landedSha ?? null,
            integrationJobId: event.jobId,
          });
        } else if (fullCandidate.state === 'LANDED') {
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
      } else if (event.state === 'ERROR' || event.state === 'CHECK_FAILED' || event.state === 'CONFLICT') {
        await this.transitionCandidateState({
          ownerId: event.ownerId,
          candidateId: fullCandidate.id,
          to: 'FAILED',
          failureCode: event.errorCode === 'PULL_REQUEST_CLOSED'
            ? 'PULL_REQUEST_CLOSED'
            : event.errorCode === 'PULL_REQUEST_HEAD_CHANGED'
              ? 'PULL_REQUEST_HEAD_CHANGED'
              : event.errorCode === 'CHECK_FAILED' || event.state === 'CHECK_FAILED'
                ? 'CHECK_FAILED'
                : 'LAND_ERROR',
        });
      }
    }
  }

  /**
   * Unified post-commit handler for `turn-complete` (no-tool-call), `finalize` (crash), and
   * `ReaperService` (reap) on `POLICY_GATE` and `LANDING_VERIFIER` sessions.
   */
  async handleSessionEnded(
    sessionId: string,
    reason: 'CRASH' | 'REAP' | 'NO_TOOL_CALL',
  ): Promise<void> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { openedBy: true },
    });
    if (!session) return;
    if (session.openedBy === 'POLICY_GATE') {
      await this.policyGate.handlePolicyGateSessionEnded(sessionId, reason);
    } else if (session.openedBy === 'LANDING_VERIFIER') {
      const outcome = await this.verifiers.handleVerifierSessionEnded(sessionId, reason);
      if (outcome.handled && outcome.stepFinished && outcome.ownerId && outcome.candidateId && outcome.stageIndex !== undefined) {
        await this.policyGate.advanceAfterStepFinished(
          outcome.ownerId,
          outcome.candidateId,
          outcome.stageIndex,
        );
      }
    }
  }

  // ── Post-commit helpers ────────────────────────────────────────────────────────────────────────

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
    return { cleanedHoldingRef, landingSettled };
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
