import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ProjectLandingCandidateState } from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import {
  assertValidCandidateTransition,
  candidateHoldingRef,
  candidatePrepareSerialKey,
  deterministicLandingSessionId,
  isTerminalCandidateState,
  type CandidateFailureCode,
} from './landing-candidate';
import { openCandidateLanding, settleCandidateLanding } from './landing-session';
import {
  LandingVerifierService,
  type VerifierStepReportOutcome,
} from './landing-verifier.service';
import type { PolicyGateDiffMetadata } from './policy-gate';
import { PolicyGateService } from './policy-gate.service';
import { ProjectOpenItemService } from './project-open-item.service';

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
   * Guarded candidate state transition across the remaining state machine edges
   * (`AWAITING_OWNER -> LANDING | DECLINED`, `LANDING -> PULL_REQUEST | LANDED | FAILED`,
   * `PULL_REQUEST -> LANDED | FAILED`), enforcing the closed transition table and settling
   * `ProjectLanding` + cleaning holding refs on every terminal state.
   */
  async transitionCandidateState(input: {
    ownerId: string;
    candidateId: string;
    to: ProjectLandingCandidateState;
    failureCode?: CandidateFailureCode | null;
    pullRequestId?: string | null;
    landedSha?: string | null;
  }): Promise<{ candidateId: string; from: ProjectLandingCandidateState; to: ProjectLandingCandidateState }> {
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
      assertValidCandidateTransition(candidate.state, input.to);

      const terminal = isTerminalCandidateState(input.to);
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
      };
    }, loggedRetry(this.logger, 'landingCandidate.transitionState'));

    if (committed.terminal) {
      await this.settleAndCleanHoldingRefPostCommit(committed.candidate, `transition:${committed.to}`);
    }

    return { candidateId: committed.candidate.id, from: committed.from, to: committed.to };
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
      if (isTerminalCandidateState(candidate.state)) return;
      if (event.state === 'PULL_REQUEST') {
        await this.transitionCandidateState({
          ownerId: event.ownerId,
          candidateId: candidate.id,
          to: 'PULL_REQUEST',
          pullRequestId: event.pullRequestId ?? null,
        });
      } else if (event.state === 'LANDED' || event.state === 'ALREADY_LANDED') {
        await this.transitionCandidateState({
          ownerId: event.ownerId,
          candidateId: candidate.id,
          to: 'LANDED',
          landedSha: event.landedSha ?? null,
        });
      } else if (event.state === 'CANCELLED') {
        await this.cancelOrSupersedeCandidate({
          ownerId: event.ownerId,
          candidateId: candidate.id,
          targetState: 'CANCELLED',
          reason: 'LAND_CANDIDATE job cancelled',
        });
      } else if (event.state === 'ERROR' || event.state === 'CHECK_FAILED' || event.state === 'CONFLICT') {
        await this.transitionCandidateState({
          ownerId: event.ownerId,
          candidateId: candidate.id,
          to: 'FAILED',
          failureCode: event.errorCode === 'PULL_REQUEST_CLOSED'
            ? 'PULL_REQUEST_CLOSED'
            : event.errorCode === 'PULL_REQUEST_HEAD_CHANGED'
              ? 'PULL_REQUEST_HEAD_CHANGED'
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
}
