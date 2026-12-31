import { candidateHostSession } from './landing-candidate-host-session';
import { runnerOs, runnerTools } from '../common/runner-platform';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, SessionDispatchOrigin, SessionRunSource } from '@prisma/client';
import {
  PermissionMode,
  WIKI_VOUCHED_TRUST,
  type AgentInspectionStep,
  type GateVerdict,
  type LandingPlanRiskLevel,
  type ShellInspectionStep,
  type ShellStepSandboxSpec,
} from '@orbit/shared';
import { personOf, WORK_PEOPLE } from '../auth/work-people';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { turnStateFilter } from '../sessions/session-turn-state';
import { SessionsService } from '../sessions/sessions.service';
import { normalizeRepoUrl } from '../wiki/wiki.service';
import {
  MAX_TOTAL_CATCH_UP_LINEAGE,
  assertLandTreePreconditions,
  assertValidCandidateTransition,
  canInheritOwnerApprovalForCatchUp,
  type ApprovedCatchUpAncestor,
  candidateHoldingRef,
  candidateStepSerialKey,
  deterministicLandingSessionId,
  landTreePreconditionFailure,
  mayReachOwner,
  type LandTreeGatePreconditions,
} from './landing-candidate';
import { failAsVerificationIncompleteInTx, unfinishedStepNames } from './landing-owner-reach';
import { openCandidateFailureItemInTx } from './landing-fix-handoff';
import { followCandidateInTx } from './landing-hold';
import { settleCandidateLanding } from './landing-session';
import {
  LandingVerifierService,
  type SpawnVerifierInput,
} from './landing-verifier.service';
import {
  MAX_PLAN_AMENDMENTS,
  MAX_PLAN_STAGES,
  MAX_PLAN_STEPS,
  MAX_POLICY_GATE_RETRIES,
  POLICY_GATE_ATTEMPT_BUDGET,
  assertStepsAllowPassVerdict,
  customSandboxImagesInPlan,
  describePolicyGateSpawnFailure,
  enforceHardGuardrailsInPlan,
  enforceWikiTrustOnPlanSkips,
  partitionPolicyGateWikiEntries,
  renderPolicyGateJudgingPrompt,
  renderPolicyGatePlanningPrompt,
  resolvePolicyGateModelSeed,
  sameShellStepPlacement,
  validateGateVerdictInput,
  validatePlanAmendmentInput,
  validateSubmittedInspectionPlan,
  type PlanAmendmentRecord,
  type PolicyGateCatchUpContext,
  type PolicyGateContextBundle,
  type PolicyGateDiffMetadata,
  type PolicyGatePriorReceipt,
  type PolicyGateTransitiveDelta,
  type StepJudgingReceipt,
  type SubmittedInspectionPlan,
  type SubmittedInspectionStep,
} from './policy-gate';
import { effectiveHardGuardrails, readProjectLandingPolicy } from './project-landing-policy';
import { openCandidateNeedsOwnerItemInTx } from './landing-fix-handoff';
import { ProjectOpenItemService } from './project-open-item.service';
import type { SourceCodebaseInput } from './source-selector';

/**
 * Independent Two-Turn `POLICY_GATE` Orchestrator
 * (docs/design/agent-first-landing.md §6, §7.2, §9.1, D2, D5).
 *
 *   - Inherits coordinator model (D5: `coordinatorSession -> previousCoordinatorAnchor ->
 *     agentProviderSeed`), bounded by `POLICY_GATE_ATTEMPT_BUDGET`.
 *   - Assembles deterministic context bundle with sealed `ProjectLandingPolicy` (or synthesized
 *     legacy `mergeCheckCommand` guardrail on unmigrated v1 projects), path-matched verified Repo
 *     Wiki entries ONLY as trusted guidance (`owner` / `confirmed`), unreviewed agent Wiki notes
 *     strictly fenced as `UNVERIFIED_AGENT_NOTE` (forbidden from justifying skips under `AUTOMATIC`),
 *     and fenced untrusted candidate diff text.
 *   - Turn 1 (`PLANNING` -> `policy_gate_submit_plan`): enforces verbatim hard guardrails, validates
 *     `REUSED` steps against `candidateTreeSha` (or Smart Catch-Up), persists `ProjectLandingPlan`
 *     + staged `ProjectLandingPlanStep` rows, and launches Stage 0.
 *   - Staged `execute_plan`: runs Stage 0 before Stage 1+; short-circuits later stages to
 *     `SKIPPED_UPSTREAM_FAIL` on failure.
 *   - Turn 2 (`JUDGING` -> `policy_gate_record_verdict`, mandatory per D2): always resumes
 *     `POLICY_GATE` (or spawns a fresh session with full receipts if the prior session/runner is
 *     unavailable) before signing `PASS | FAIL | NEEDS_OWNER`.
 *   - Bounded retries: crash/reap/no-tool retries once (`policyRetryCount = 1`); second failure
 *     transitions to `FAILED (GATE_SESSION_FAILED)` and opens a `COORDINATOR` (or `OWNER`)
 *     exception item.
 */

/** The modes in which a PASS lands with no owner press (`PolicyGateService.passLandingModeInTx`). */
export type PassLandingMode = Exclude<LandTreeGatePreconditions['mode'], { kind: 'OWNER_APPROVE' }>;

/**
 * Lands the next candidate in a serial line's queue (`LandingCandidateService.promoteQueue`): the one it landed,
 * null when none did. `justQueuedId` is the candidate the caller queued a moment ago.
 */
export type LandingQueue = (serialKey: string, justQueuedId: string) => Promise<{ candidateId: string; landJobId: string } | null>;

export interface PolicyGateSubmitPlanResult {
  planId: string;
  candidateId: string;
  candidateState: 'VERIFYING' | 'JUDGING';
  launchedStageIndex: number | null;
  stepsCreated: number;
  shellJobsQueued: string[];
  verifierSessionsPlanned: Array<{ stepId: string; sessionId: string }>;
}

export interface PolicyGateRecordVerdictResult {
  candidateId: string;
  verdict: GateVerdict;
  summary: string;
  candidateState: 'AWAITING_OWNER' | 'QUEUED_TO_LAND' | 'LANDING' | 'FAILED';
  openItemId: string | null;
  landJobId?: string | null;
  inheritedOwnerApproval?: boolean;
  routedTo?: 'AUTHOR_SESSION' | 'COORDINATOR' | 'OWNER';
  workSessionId?: string | null;
  roundsExhausted?: boolean;
  /** A NEEDS_OWNER verdict named no reason, and was read as OWNER_JUDGMENT (§3.3). */
  reasonDefaulted?: boolean;
  /**
   * Queued behind another landing on the serial line (J1). The verdict is recorded and the candidate
   * lands when its turn comes. Nobody has to act.
   */
  landingQueued?: true;
}

export interface PolicyGateAmendPlanResult {
  candidateId: string;
  /** This amendment's round, 1..MAX_PLAN_AMENDMENTS. */
  round: number;
  roundsLeft: number;
  planRevision: number;
  /** VERIFYING when steps run again; JUDGING when nothing is left to run and the verdict is due now. */
  candidateState: 'VERIFYING' | 'JUDGING';
  launchedStageIndex: number | null;
  replaced: Array<{ stepId: string; byStepId: string | null; why: string }>;
  addedStepIds: string[];
  requeuedStepIds: string[];
  shellJobsQueued: string[];
  verifierSessionsPlanned: Array<{ stepId: string; sessionId: string }>;
  next: string;
}

export interface PolicyGateSessionEndedResult {
  handled: boolean;
  action?: 'RETRIED' | 'GATE_SESSION_FAILED';
  candidateId?: string;
  candidateState?: string;
  policyRetryCount?: number;
  nextPolicySessionId?: string | null;
  openItemId?: string | null;
}

interface PendingVerifierLaunch {
  stepId: string;
  plannedSessionId: string;
  retryCount: number;
  spec: AgentInspectionStep;
}

/**
 * The tag that keeps each Turn 2 round's deterministic session ids apart: the retry budget starts over after an
 * amendment, so `(retryCount, 'judging')` alone would name a session an earlier round already used. Empty before
 * any amendment, so those ids are unchanged.
 */
function judgingRoundTag(planAmendCount: number): string {
  return planAmendCount > 0 ? `-amend${planAmendCount}` : '';
}

/** The candidate an amendment may touch: in JUDGING, under this session, with a round left (§3.2). */
function assertAmendableCandidate(
  candidate: { state: string; policySessionId: string | null; planAmendCount: number },
  actingSessionId: string,
): void {
  if (candidate.state !== 'JUDGING') {
    throw new ConflictException({
      code: 'CANDIDATE_NOT_JUDGING',
      message: `Cannot amend the plan while the candidate is in state ${candidate.state}.`,
    });
  }
  if (candidate.policySessionId !== actingSessionId) {
    throw new ForbiddenException({
      code: 'POLICY_GATE_SESSION_MISMATCH',
      message: 'This POLICY_GATE session is not the active gate session for this candidate.',
    });
  }
  if (candidate.planAmendCount >= MAX_PLAN_AMENDMENTS) {
    throw new ConflictException({
      code: 'AMEND_ROUNDS_EXHAUSTED',
      message: `This candidate's plan was already amended ${candidate.planAmendCount} time(s), the most allowed `
        + `(${MAX_PLAN_AMENDMENTS}). Sign a verdict with policy_gate_record_verdict.`,
    });
  }
}

/** The `spec` a plan step row stores: the submitted step without its reuse fields. */
function persistedStepSpec(
  step: SubmittedInspectionStep,
  fromHardGuardrail: boolean,
): ShellInspectionStep | AgentInspectionStep {
  return step.kind === 'SHELL'
    ? {
        kind: 'SHELL' as const,
        id: step.id,
        name: step.name,
        command: step.command,
        ...(step.cwd !== undefined ? { cwd: step.cwd } : {}),
        ...(step.expectedExitCode !== undefined ? { expectedExitCode: step.expectedExitCode } : {}),
        ...(step.timeoutSeconds !== undefined ? { timeoutSeconds: step.timeoutSeconds } : {}),
        ...(step.sandbox ? { sandbox: step.sandbox } : {}),
        why: step.why,
        ...(fromHardGuardrail ? { fromHardGuardrail: true } : {}),
      }
    : {
        kind: 'AGENT_CHECK' as const,
        id: step.id,
        name: step.name,
        mode: step.mode,
        instructions: step.instructions,
        ...(step.focusPaths ? { focusPaths: step.focusPaths } : {}),
        expectedEvidence: step.expectedEvidence,
        why: step.why,
      };
}

@Injectable()
export class PolicyGateService {
  private readonly logger = new Logger(PolicyGateService.name);
  private landingQueue?: LandingQueue;

  constructor(
    private readonly prisma: PrismaService,
    private readonly verifiers: LandingVerifierService,
    @Optional() private readonly sessions?: SessionsService,
    @Optional() private readonly openItems?: ProjectOpenItemService,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly push?: PushService,
  ) {}

  /** Registered by `LandingCandidateService`, which lives above this service in the module graph. */
  setLandingQueue(queue: LandingQueue): void {
    this.landingQueue = queue;
  }

  /**
   * Build the deterministic Turn 1 (`PLANNING`) context bundle for a candidate (§6.2, §9.1).
   * Pure DB read — takes no locks and performs no writes.
   */
  async buildContextBundle(
    ownerId: string,
    candidateId: string,
    diffOverride?: Partial<PolicyGateDiffMetadata>,
  ): Promise<PolicyGateContextBundle> {
    const candidate = await this.prisma.projectLandingCandidate.findFirst({
      where: { id: candidateId, ownerId },
    });
    if (!candidate) throw new NotFoundException('landing candidate not found');

    const [project, codebase, policy, tasks, persistedPrepareDiff] = await Promise.all([
      this.prisma.project.findFirst({
        where: { id: candidate.projectId, ownerId },
        select: { id: true, title: true },
      }),
      this.prisma.projectCodebase.findUnique({
        where: { id: candidate.codebaseId },
        select: { id: true, canonicalRepoUrl: true, upstreamRef: true },
      }),
      readProjectLandingPolicy(this.prisma, ownerId, candidate.projectId),
      candidate.sourceTaskIds.length > 0
        ? this.prisma.task.findMany({
            where: { id: { in: candidate.sourceTaskIds }, ownerId },
            orderBy: { id: 'asc' },
            select: { id: true, title: true, acceptanceCriteria: true, deliveredSessionId: true },
          })
        : Promise.resolve([]),
      this.loadPersistedPrepareDiff(candidate.landingId),
    ]);
    if (!project || !codebase) throw new NotFoundException('project or codebase not found');

    // Collect changed paths deterministically from diffOverride, persisted PREPARE_CANDIDATE job
    // metadata (preserving context across Policy Gate retries), or fallback task sessions'
    // changedFiles (for older runners that omit changedPaths on PREPARE_CANDIDATE).
    const explicitPaths = (diffOverride?.changedPaths ?? [])
      .map((p) => p.trim().replace(/^\.?\//u, ''))
      .filter(Boolean);
    const persistedPaths = (persistedPrepareDiff?.changedPaths ?? [])
      .map((p) => p.trim().replace(/^\.?\//u, ''))
      .filter(Boolean);
    let rawChangedPaths = explicitPaths.length > 0 ? explicitPaths : persistedPaths;
    if (rawChangedPaths.length === 0 && candidate.sourceTaskIds.length > 0) {
      rawChangedPaths = await this.loadFallbackSessionChangedPaths(
        ownerId,
        candidate.sourceTaskIds,
        tasks.map((t) => t.deliveredSessionId).filter((id): id is string => Boolean(id)),
      );
    }
    const changedPaths = [...new Set(rawChangedPaths)].sort();
    const resolvedDiffStat = diffOverride?.diffStat ?? persistedPrepareDiff?.diffStat;
    const resolvedDiffText = diffOverride?.diffText ?? persistedPrepareDiff?.diffExcerpt;

    // Query Repo Wiki entries for the repository space and apply §9.1 strict trust fence.
    const repoNorm = normalizeRepoUrl(codebase.canonicalRepoUrl);
    const space = repoNorm
      ? await this.prisma.wikiSpace.findFirst({
          where: { ownerId, repoUrlNorm: repoNorm, deletedAt: null },
          select: { id: true },
        })
      : null;
    const rawWikiEntries = space && changedPaths.length > 0
      ? await this.prisma.wikiEntry.findMany({
          where: {
            ownerId,
            spaceId: space.id,
            status: 'active',
            challenged: false,
            unsupported: false,
          },
          select: {
            id: true,
            kind: true,
            status: true,
            trust: true,
            title: true,
            summary: true,
            anchorState: true,
            tainted: true,
            challenged: true,
            unsupported: true,
            anchors: true,
            fields: true,
          },
        })
      : [];

    const { trustedEntries, unverifiedAgentNotes } = partitionPolicyGateWikiEntries(
      rawWikiEntries,
      changedPaths,
      { includeUnverifiedFenced: true },
    );

    // Collect prior platform-executed PASSED receipts and Smart Catch-Up transitive deltas (§6.5, §7.4, D3).
    const newBaseSha = diffOverride?.baseSha ?? candidate.baseSha ?? null;
    const { priorReceipts, catchUp } = await this.loadPriorReceiptsAndCatchUp({
      ownerId,
      projectId: candidate.projectId,
      excludeCandidateId: candidate.id,
      catchUpFromId: candidate.catchUpFromId,
      catchUpAttempt: candidate.catchUpAttempt,
      newBaseSha,
      overrideDeltas: diffOverride?.transitiveDeltas,
    });

    const diff: PolicyGateDiffMetadata = {
      baseSha: newBaseSha,
      candidateCommitSha: diffOverride?.candidateCommitSha ?? candidate.candidateCommitSha ?? '0'.repeat(40),
      candidateTreeSha: diffOverride?.candidateTreeSha ?? candidate.candidateTreeSha ?? '0'.repeat(40),
      changedPaths,
      ...(resolvedDiffStat ? { diffStat: resolvedDiffStat } : {}),
      ...(diffOverride?.diffNameStatus ? { diffNameStatus: diffOverride.diffNameStatus } : {}),
      ...(resolvedDiffText ? { diffText: resolvedDiffText } : {}),
      ...(diffOverride?.commitMessages ? { commitMessages: diffOverride.commitMessages } : {}),
      ...(diffOverride?.transitiveDeltas ? { transitiveDeltas: diffOverride.transitiveDeltas } : {}),
    };

    const effectiveGuardrails = effectiveHardGuardrails(policy);
    const sandboxRefusal = await this.verifiers.shellStepSandboxRefusal(ownerId);
    const partialBundle: Omit<PolicyGateContextBundle, 'prompt'> = {
      candidateId: candidate.id,
      projectId: project.id,
      projectTitle: project.title,
      upstreamRef: candidate.upstreamRef,
      policy,
      effectiveGuardrails,
      diff,
      tasks: tasks.map(({ id, title, acceptanceCriteria }) => ({ id, title, acceptanceCriteria })),
      trustedWikiEntries: trustedEntries,
      unverifiedAgentNotes,
      priorReceipts,
      catchUp,
      shellSandbox: sandboxRefusal
        ? { available: false, reason: `${sandboxRefusal.code}: ${sandboxRefusal.message}` }
        : { available: true, kinds: this.verifiers.sandboxKinds(ownerId) },
      shellHost: await this.shellHost(candidate.projectId, candidate.landingId),
      attemptBudget: POLICY_GATE_ATTEMPT_BUDGET,
    };
    const prompt = renderPolicyGatePlanningPrompt(partialBundle);
    return { ...partialBundle, prompt };
  }

  /** The machine this candidate's host steps would be queued to now, as its runner last reported it. */
  private async shellHost(projectId: string, landingId: string): Promise<PolicyGateContextBundle['shellHost']> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { coordinatorSessionId: true } });
    const { wakeRunnerId } = await candidateHostSession(this.prisma, {
      coordinatorSessionId: project?.coordinatorSessionId, landingId,
    });
    const runner = wakeRunnerId
      ? await this.prisma.runner.findUnique({ where: { id: wakeRunnerId }, select: { capabilities: true } })
      : null;
    return runner && { os: runnerOs(runner.capabilities), tools: runnerTools(runner.capabilities) };
  }

  /**
   * Spawn the `POLICY_GATE` Turn 1 (`PLANNING`) session strictly on a post-commit edge using
   * the deterministic `plannedSessionId` already stored on `ProjectLandingCandidate` (lock-order §60).
   */
  async spawnPolicyGateForPlanning(
    ownerId: string,
    candidateId: string,
    plannedSessionId: string,
    diffOverride?: Partial<PolicyGateDiffMetadata>,
  ): Promise<{ sessionId: string; replayed: boolean; modelSource: string }> {
    if (!this.sessions) {
      throw new ConflictException('SessionsService is unavailable; cannot spawn POLICY_GATE session');
    }
    const candidate = await this.prisma.projectLandingCandidate.findFirst({
      where: { id: candidateId, ownerId },
      select: {
        id: true,
        projectId: true,
        codebaseId: true,
        candidateCommitSha: true,
      },
    });
    if (!candidate || !candidate.candidateCommitSha) {
      throw new ConflictException('candidate has no prepared candidateCommitSha');
    }

    const [project, codebase, bundle] = await Promise.all([
      this.prisma.project.findFirst({
        where: { id: candidate.projectId, ownerId },
        select: { id: true, title: true, coordinatorWorkspaceId: true, ...WORK_PEOPLE },
      }),
      this.prisma.projectCodebase.findUnique({
        where: { id: candidate.codebaseId },
        select: {
          id: true,
          canonicalRepoUrl: true,
          rootCommitSha: true,
          remoteName: true,
          upstreamRef: true,
          integrationRef: true,
          configRevision: true,
          refAuthority: true,
          authorityRunnerId: true,
        },
      }),
      this.buildContextBundle(ownerId, candidateId, diffOverride),
    ]);
    if (!project?.coordinatorWorkspaceId || !codebase) {
      throw new ConflictException('project has no coordinator workspace or codebase for POLICY_GATE');
    }

    const modelSeed = await resolvePolicyGateModelSeed(this.prisma, project.id, project.coordinatorWorkspaceId);
    const title = `Policy Gate · ${project.title}`.slice(0, 120);

    return this.spawnPolicyGateSession({
      ownerId,
      requestedById: personOf(project),
      workspaceId: project.coordinatorWorkspaceId,
      plannedSessionId,
      title,
      prompt: bundle.prompt,
      modelSeed,
      codebase: {
        id: codebase.id,
        canonicalRepoUrl: codebase.canonicalRepoUrl,
        rootCommitSha: codebase.rootCommitSha,
        remoteName: codebase.remoteName,
        upstreamRef: codebase.upstreamRef,
        integrationRef: codebase.integrationRef,
        configRevision: codebase.configRevision,
        refAuthority: codebase.refAuthority as SourceCodebaseInput['refAuthority'],
        authorityRunnerId: codebase.authorityRunnerId,
      },
      candidateId: candidate.id,
      candidateCommitSha: candidate.candidateCommitSha,
    });
  }

  /**
   * Turn 1 (`PLANNING` -> `policy_gate_submit_plan`, §6.3, §7.1, §9.1):
   *   1. Verifies caller is the candidate's active `POLICY_GATE` session in `PLANNING`.
   *   2. Validates `InspectionPlan` schema & enforces verbatim presence of all `SHELL` hard
   *      guardrails (owner + legacy `mergeCheckCommand`).
   *   3. Cross-checks `wikiSourcesUsed` against DB `WikiEntry.trust` and blocks using
   *      unverified agent Wiki notes to skip checks under `AUTOMATIC`.
   *   4. Strictly validates `REUSED` steps against platform-executed `PASSED` receipts for
   *      `candidateTreeSha` (or Smart Catch-Up lineage).
   *   5. Persists `ProjectLandingPlan` + staged `ProjectLandingPlanStep` rows in a rank-60 tx
   *      and launches Stage 0 (`SHELL` jobs + pre-allocated deterministic `LANDING_VERIFIER` IDs).
   *   6. Post-commit edge: spawns Stage 0 `LANDING_VERIFIER` sessions, wakes runners, or launches
   *      mandatory Turn 2 `JUDGING` if all steps were `REUSED`.
   */
  async submitPlan(input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string;
    rawPlan: unknown;
  }): Promise<PolicyGateSubmitPlanResult> {
    const actingSessionId = input.actingSessionId.trim();
    if (!actingSessionId) {
      throw new ForbiddenException({
        code: 'POLICY_GATE_SESSION_REQUIRED',
        message: 'policy_gate_submit_plan requires X-Orbit-Session-Id of the candidate\'s POLICY_GATE session.',
      });
    }
    const session = await this.prisma.session.findFirst({
      where: { id: actingSessionId, ownerId: input.ownerId, deletedAt: null },
      select: { id: true, openedBy: true },
    });
    if (!session || session.openedBy !== 'POLICY_GATE') {
      throw new ForbiddenException({
        code: 'POLICY_GATE_SESSION_ONLY',
        message: 'Only the candidate\'s POLICY_GATE session may call policy_gate_submit_plan.',
      });
    }

    const plan = validateSubmittedInspectionPlan(input.rawPlan);
    const policy = await readProjectLandingPolicy(this.prisma, input.ownerId, input.projectId);
    const { guardrailStepIds, resolvedWikiSources, requiresOwnerNote } = await this.validatePlanSteps({
      ownerId: input.ownerId,
      projectId: input.projectId,
      plan,
      policy,
    });

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        upstreamRef: string;
        baseSha: string | null;
        candidateCommitSha: string | null;
        candidateTreeSha: string | null;
        candidateRef: string | null;
        state: string;
        policySessionId: string | null;
        catchUpFromId: string | null;
        catchUpAttempt: number;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "upstream_ref" AS "upstreamRef", "base_sha" AS "baseSha",
               "candidate_commit_sha" AS "candidateCommitSha", "candidate_tree_sha" AS "candidateTreeSha",
               "candidate_ref" AS "candidateRef", "state", "policy_session_id" AS "policySessionId",
               "catch_up_from_id" AS "catchUpFromId", "catch_up_attempt" AS "catchUpAttempt"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "project_id" = ${input.projectId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      if (candidate.state !== 'PLANNING') {
        throw new ConflictException({
          code: 'CANDIDATE_NOT_PLANNING',
          message: `Cannot submit plan while candidate is in state ${candidate.state}.`,
        });
      }
      if (candidate.policySessionId !== actingSessionId) {
        throw new ForbiddenException({
          code: 'POLICY_GATE_SESSION_MISMATCH',
          message: 'This POLICY_GATE session is not the active gate session for this candidate.',
        });
      }
      if (!candidate.candidateCommitSha || !candidate.candidateTreeSha) {
        throw new ConflictException('candidate has not been prepared with candidateCommitSha/candidateTreeSha');
      }

      // Strictly validate every REUSED step against platform-executed PASSED receipts (§6.5).
      const allSteps = plan.stages.flatMap((stage) =>
        stage.steps.map((step) => ({ stageIndex: stage.stageIndex, step })),
      );
      const reusedIds = [...new Set(
        allSteps.map((s) => s.step.reusedStepId).filter((id): id is string => Boolean(id)),
      )];
      const priorStepMap = new Map<string, {
        id: string;
        status: string;
        kind: string;
        candidateId: string;
        planTreeSha: string;
        candidateBaseSha: string | null;
        projectId: string;
        spec: unknown;
      }>();
      if (reusedIds.length > 0) {
        const priorRows = await tx.$queryRaw<Array<{
          id: string;
          status: string;
          kind: string;
          candidateId: string;
          planTreeSha: string;
          candidateBaseSha: string | null;
          projectId: string;
          spec: unknown;
        }>>`
          SELECT s."id", s."status", s."kind", s."candidate_id" AS "candidateId", s."spec",
                 p."candidate_tree_sha" AS "planTreeSha",
                 c."base_sha" AS "candidateBaseSha",
                 c."project_id" AS "projectId"
            FROM "project_landing_plan_step" s
            JOIN "project_landing_plan" p ON p."id" = s."plan_id"
            JOIN "project_landing_candidate" c ON c."id" = s."candidate_id"
           WHERE s."id" = ANY(${reusedIds}::uuid[])
             AND s."owner_id" = ${input.ownerId}::uuid`;
        for (const r of priorRows) priorStepMap.set(r.id, r);
      }

      const catchUpAncestorIds = candidate.catchUpFromId && candidate.catchUpAttempt > 0
        ? await this.loadCatchUpAncestorIdsInTx(tx, input.ownerId, candidate.catchUpFromId)
        : new Set<string>();

      for (const { step } of allSteps) {
        if (!step.reusedStepId) continue;
        const prior = priorStepMap.get(step.reusedStepId);
        if (!prior || prior.projectId !== candidate.projectId || prior.status !== 'PASSED' || prior.kind !== step.kind) {
          throw new BadRequestException({
            code: 'REUSED_STEP_INVALID',
            message: `REUSED step "${step.name}" references ${step.reusedStepId}, which is not a platform-executed PASSED ${step.kind} receipt in this project.`,
          });
        }
        // §6.4.1: a receipt stands only for a step that ran where this one would — a host receipt is no proof that the
        // command passes in a bare sandbox, nor the reverse.
        if (step.kind === 'SHELL' && !sameShellStepPlacement(
          (prior.spec as { sandbox?: ShellStepSandboxSpec } | null)?.sandbox,
          step.sandbox,
        )) {
          throw new BadRequestException({
            code: 'REUSED_STEP_INVALID',
            message: `REUSED step "${step.name}" cites receipt ${step.reusedStepId}, which did not run where this step runs (the runner host or a sandbox, and the sandbox's kind, image and size). Run the step instead.`,
          });
        }
        const exactTreeMatch = prior.planTreeSha === candidate.candidateTreeSha;
        const validCatchUpReuse =
          candidate.catchUpFromId !== null
          && candidate.catchUpAttempt > 0
          && catchUpAncestorIds.has(prior.candidateId)
          && Boolean(step.originalReceiptBaseSha)
          && (prior.candidateBaseSha === null || step.originalReceiptBaseSha === prior.candidateBaseSha);
        if (!exactTreeMatch && !validCatchUpReuse) {
          throw new BadRequestException({
            code: 'REUSED_STEP_INVALID',
            message: `REUSED step "${step.name}" cites receipt ${step.reusedStepId} for tree ${prior.planTreeSha} (original base ${prior.candidateBaseSha ?? 'unknown'}), which does not match candidateTreeSha ${candidate.candidateTreeSha} or non-drifted Smart Catch-Up ancestor originalReceiptBaseSha.`,
          });
        }
      }

      const now = new Date();
      const planId = randomUUID();
      await tx.projectLandingPlan.create({
        data: {
          id: planId,
          candidateId: candidate.id,
          ownerId: input.ownerId,
          candidateCommitSha: candidate.candidateCommitSha,
          candidateTreeSha: candidate.candidateTreeSha,
          riskLevel: plan.riskLevel,
          rationale: plan.rationale,
          staticDiffFindings: plan.staticDiffFindings as unknown as Prisma.InputJsonValue,
          wikiSourcesUsed: resolvedWikiSources as unknown as Prisma.InputJsonValue,
          explicitlySkipped: plan.explicitlySkipped as unknown as Prisma.InputJsonValue,
          requiresOwnerNote,
          scopeWidenedToAll: plan.scopeWidenedToAll === true,
        },
        select: { id: true },
      });

      const createdSteps: Array<{
        id: string;
        stageIndex: number;
        kind: 'SHELL' | 'AGENT_CHECK';
        name: string;
        spec: ShellInspectionStep | AgentInspectionStep;
        status: 'PENDING' | 'REUSED';
      }> = [];

      for (const { stageIndex, step } of allSteps) {
        const dbStepId = randomUUID();
        const isReused = Boolean(step.reusedStepId);
        const prior = step.reusedStepId ? priorStepMap.get(step.reusedStepId) : undefined;
        const fromHardGuardrail = guardrailStepIds.has(step.id) || (step.kind === 'SHELL' && step.fromHardGuardrail === true);
        const cleanSpec = persistedStepSpec(step, fromHardGuardrail);

        await tx.projectLandingPlanStep.create({
          data: {
            id: dbStepId,
            planId,
            candidateId: candidate.id,
            ownerId: input.ownerId,
            stageIndex,
            kind: step.kind,
            name: step.name,
            why: step.why,
            spec: cleanSpec as unknown as Prisma.InputJsonValue,
            fromHardGuardrail,
            status: isReused ? 'REUSED' : 'PENDING',
            reusedStepId: step.reusedStepId ?? null,
            originalReceiptBaseSha: isReused
              ? (step.originalReceiptBaseSha ?? prior?.candidateBaseSha ?? null)
              : null,
            ...(isReused ? { finishedAt: now, summary: `Reused verified receipt ${step.reusedStepId}.` } : {}),
          },
          select: { id: true },
        });
        createdSteps.push({
          id: dbStepId,
          stageIndex,
          kind: step.kind,
          name: step.name,
          spec: cleanSpec,
          status: isReused ? 'REUSED' : 'PENDING',
        });
      }

      // Find the lowest stageIndex with PENDING steps (Stage 0 first).
      const pendingSteps = createdSteps.filter((s) => s.status === 'PENDING');
      if (pendingSteps.length === 0) {
        // All steps were validly REUSED (or 0 executable steps): advance straight to mandatory Turn 2 JUDGING (D2).
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: { state: 'JUDGING' },
          select: { id: true },
        });
        return {
          planId,
          candidateId: candidate.id,
          codebaseId: candidate.codebaseId,
          candidateCommitSha: candidate.candidateCommitSha,
          candidateTreeSha: candidate.candidateTreeSha,
          candidateState: 'JUDGING' as const,
          launchedStageIndex: null,
          stepsCreated: createdSteps.length,
          shellJobsQueued: [] as string[],
          verifierLaunches: [] as PendingVerifierLaunch[],
          wakeRunnerId: null as string | null,
        };
      }

      const firstStage = Math.min(...pendingSteps.map((s) => s.stageIndex));
      const launched = await this.launchStageInTx(tx, {
        candidate: {
          id: candidate.id,
          projectId: candidate.projectId,
          ownerId: candidate.ownerId,
          codebaseId: candidate.codebaseId,
          landingId: candidate.landingId,
          upstreamRef: candidate.upstreamRef,
          candidateCommitSha: candidate.candidateCommitSha,
          candidateTreeSha: candidate.candidateTreeSha,
          candidateRef: candidate.candidateRef ?? candidateHoldingRef(candidate.id),
        },
        steps: pendingSteps.filter((s) => s.stageIndex === firstStage),
        now,
      });

      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: 'VERIFYING' },
        select: { id: true },
      });

      return {
        planId,
        candidateId: candidate.id,
        codebaseId: candidate.codebaseId,
        candidateCommitSha: candidate.candidateCommitSha,
        candidateTreeSha: candidate.candidateTreeSha,
        candidateState: 'VERIFYING' as const,
        launchedStageIndex: firstStage,
        stepsCreated: createdSteps.length,
        shellJobsQueued: launched.shellJobIds,
        verifierLaunches: launched.verifierLaunches,
        wakeRunnerId: launched.wakeRunnerId,
      };
    }, loggedRetry(this.logger, 'policyGate.submitPlan'));

    // Post-commit edges (strictly outside rank-60 tx!).
    if (committed.wakeRunnerId) {
      this.realtime?.notifyRunnerWake(committed.wakeRunnerId);
    }
    if (committed.verifierLaunches.length > 0) {
      await this.spawnPlannedVerifiersPostCommit({
        ownerId: input.ownerId,
        projectId: input.projectId,
        candidateId: committed.candidateId,
        codebaseId: committed.codebaseId,
        candidateCommitSha: committed.candidateCommitSha,
        candidateTreeSha: committed.candidateTreeSha,
        launches: committed.verifierLaunches,
      });
    }
    if (committed.candidateState === 'JUDGING') {
      await this.launchPolicyGateForJudging(input.ownerId, committed.candidateId).catch((error) =>
        this.failCandidateOnGateSpawnError({
          ownerId: input.ownerId,
          candidateId: committed.candidateId,
          state: 'JUDGING',
          error,
        }));
    }

    return {
      planId: committed.planId,
      candidateId: committed.candidateId,
      candidateState: committed.candidateState,
      launchedStageIndex: committed.launchedStageIndex,
      stepsCreated: committed.stepsCreated,
      shellJobsQueued: committed.shellJobsQueued,
      verifierSessionsPlanned: committed.verifierLaunches.map((v) => ({
        stepId: v.stepId,
        sessionId: v.plannedSessionId,
      })),
    };
  }

  /**
   * Turn 2 self-repair (`policy_gate_amend_plan`, docs/landing-agent-first-design.md §3.2): the reviewer replaces or
   * drops steps of its own plan that were wrong, and may add steps, instead of signing a verdict.
   *
   *   - At most MAX_PLAN_AMENDMENTS rounds per candidate (`plan_amend_count`).
   *   - Only current `FAILED`, finished `INCONCLUSIVE`, `PREEXISTING` and `NEEDS_OWNER` steps can be replaced or
   *     dropped, and never a hard-guardrail step; `PASSED` and `REUSED` steps are facts about this tree and stay.
   *   - The amended plan passes `validatePlanSteps` as Turn 1 did, with the dropped steps as its skips, so wiki trust
   *     applies to every drop.
   *
   * In one transaction: the plan revision goes up by one and `amendments` records the round; replaced rows become
   * `AMENDED`; the new rows are `PENDING` at the new revision; `SKIPPED_UPSTREAM_FAIL` rows go back to `PENDING` in
   * place; the candidate's retry budget starts over for the next turn; and the earliest stage with pending work
   * launches through `launchStageInTx`, moving the candidate `JUDGING -> VERIFYING`. When the work finishes,
   * `launchPolicyGateForJudging` resumes this same session for Turn 2 again. With nothing left to run (only drops),
   * the candidate stays `JUDGING` and the reviewer signs its verdict in this turn.
   */
  async amendPlan(input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string;
    rawAmendment: unknown;
  }): Promise<PolicyGateAmendPlanResult> {
    const actingSessionId = input.actingSessionId.trim();
    if (!actingSessionId) {
      throw new ForbiddenException({
        code: 'POLICY_GATE_SESSION_REQUIRED',
        message: 'policy_gate_amend_plan requires X-Orbit-Session-Id of the candidate\'s POLICY_GATE session.',
      });
    }
    const session = await this.prisma.session.findFirst({
      where: { id: actingSessionId, ownerId: input.ownerId, deletedAt: null },
      select: { id: true, openedBy: true },
    });
    if (!session || session.openedBy !== 'POLICY_GATE') {
      throw new ForbiddenException({
        code: 'POLICY_GATE_SESSION_ONLY',
        message: 'Only the candidate\'s POLICY_GATE session may call policy_gate_amend_plan.',
      });
    }
    const amendment = validatePlanAmendmentInput(input.rawAmendment);

    const read = await this.prisma.projectLandingCandidate.findFirst({
      where: { id: input.candidateId, projectId: input.projectId, ownerId: input.ownerId },
      select: { id: true, state: true, policySessionId: true, planAmendCount: true },
    });
    if (!read) throw new NotFoundException('landing candidate not found');
    assertAmendableCandidate(read, actingSessionId);
    const [plan, steps] = await Promise.all([
      this.prisma.projectLandingPlan.findUnique({
        where: { candidateId: read.id },
        select: { id: true, riskLevel: true, rationale: true, requiresOwnerNote: true, revision: true, amendments: true },
      }),
      this.prisma.projectLandingPlanStep.findMany({
        where: { candidateId: read.id },
        orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
        select: { id: true, stageIndex: true, name: true, spec: true, status: true, fromHardGuardrail: true, finishedAt: true },
      }),
    ]);
    if (!plan) throw new ConflictException({ code: 'CANDIDATE_HAS_NO_PLAN', message: 'This candidate has no plan to amend.' });

    // Which steps the amendment may touch (§3.2).
    const current = steps.filter((step) => step.status !== 'AMENDED');
    const currentById = new Map(current.map((step) => [step.id, step]));
    for (const r of amendment.replace) {
      const step = currentById.get(r.stepId);
      if (!step) {
        const amended = steps.some((s) => s.id === r.stepId);
        throw new BadRequestException({
          code: 'AMEND_STEP_NOT_FOUND',
          message: amended
            ? `Step ${r.stepId} was already replaced by an earlier amendment; amend the step that replaced it.`
            : `Step ${r.stepId} is not a step of this candidate's plan; use the stepId its receipt shows.`,
        });
      }
      if (step.fromHardGuardrail) {
        throw new ConflictException({
          code: 'AMEND_HARD_GUARDRAIL_REFUSED',
          message: `"${step.name}" is a hard guardrail the owner confirmed: it cannot be replaced or dropped. `
            + 'If it fails the same way on the base, sign FAIL with baselineFailure.',
        });
      }
      const replaceable = step.status === 'FAILED' || step.status === 'PREEXISTING' || step.status === 'NEEDS_OWNER'
        || (step.status === 'INCONCLUSIVE' && step.finishedAt !== null);
      if (!replaceable) {
        throw new ConflictException({
          code: 'AMEND_STEP_NOT_REPLACEABLE',
          message: `"${step.name}" is ${step.status}: only FAILED, INCONCLUSIVE, PREEXISTING and NEEDS_OWNER steps can be `
            + 'replaced or dropped; PASSED and REUSED steps are facts about this tree.',
        });
      }
    }

    // The amended plan, as Turn 1 would have submitted it.
    const replacedIds = new Set(amendment.replace.map((r) => r.stepId));
    const byStage = new Map<number, SubmittedInspectionStep[]>();
    const place = (stageIndex: number, step: SubmittedInspectionStep) =>
      byStage.set(stageIndex, [...(byStage.get(stageIndex) ?? []), step]);
    for (const step of current) {
      if (!replacedIds.has(step.id)) place(step.stageIndex, step.spec as unknown as SubmittedInspectionStep);
    }
    const lastStage = current.reduce((max, step) => Math.max(max, step.stageIndex), 0);
    const newSteps: Array<{ stageIndex: number; step: SubmittedInspectionStep; replaces: string | null }> = [
      ...amendment.replace.flatMap((r) => (r.with
        ? [{ stageIndex: currentById.get(r.stepId)!.stageIndex, step: r.with, replaces: r.stepId }]
        : [])),
      ...amendment.add.map((a) => ({ stageIndex: a.stageIndex ?? lastStage, step: a.step, replaces: null })),
    ];
    for (const n of newSteps) place(n.stageIndex, n.step);
    const specIds = [...byStage.values()].flat().map((step) => step.id);
    const duplicate = specIds.find((id, i) => specIds.indexOf(id) !== i);
    if (duplicate) {
      throw new BadRequestException({
        code: 'AMEND_DUPLICATE_STEP_ID',
        message: `Step id "${duplicate}" is already used in this plan; give a new or replacing step its own id.`,
      });
    }
    if (specIds.length > MAX_PLAN_STEPS || byStage.size > MAX_PLAN_STAGES) {
      throw new BadRequestException(`An amended plan has at most ${MAX_PLAN_STEPS} steps in ${MAX_PLAN_STAGES} stages.`);
    }
    const dropped = amendment.replace.filter((r) => r.with === null);
    const amendedPlan: SubmittedInspectionPlan = {
      riskLevel: plan.riskLevel as LandingPlanRiskLevel,
      rationale: plan.rationale,
      staticDiffFindings: [],
      wikiSourcesUsed: amendment.wikiSourcesUsed,
      stages: [...byStage.entries()].sort(([a], [b]) => a - b).map(([stageIndex, stageSteps]) => ({ stageIndex, steps: stageSteps })),
      // A dropped step is a skipped check: wiki trust judges its reason as it judges Turn 1's skips.
      explicitlySkipped: dropped.map((r) => ({
        checkName: currentById.get(r.stepId)!.name,
        reason: `${r.why}\n${amendment.reason}`,
      })),
      ...(plan.requiresOwnerNote ? { requiresOwnerReview: { reason: plan.requiresOwnerNote } } : {}),
    };
    const policy = await readProjectLandingPolicy(this.prisma, input.ownerId, input.projectId);
    const { guardrailStepIds, requiresOwnerNote } = await this.validatePlanSteps({
      ownerId: input.ownerId,
      projectId: input.projectId,
      plan: amendedPlan,
      policy,
      newStepIds: new Set(newSteps.map((n) => n.step.id)),
    });

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        upstreamRef: string;
        candidateCommitSha: string | null;
        candidateTreeSha: string | null;
        candidateRef: string | null;
        state: string;
        policySessionId: string | null;
        planAmendCount: number;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "upstream_ref" AS "upstreamRef",
               "candidate_commit_sha" AS "candidateCommitSha", "candidate_tree_sha" AS "candidateTreeSha",
               "candidate_ref" AS "candidateRef", "state", "policy_session_id" AS "policySessionId",
               "plan_amend_count" AS "planAmendCount"
          FROM "project_landing_candidate"
         WHERE "id" = ${read.id}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      assertAmendableCandidate(candidate, actingSessionId);
      if (candidate.planAmendCount !== read.planAmendCount) {
        throw new ConflictException({
          code: 'AMEND_CONFLICT',
          message: 'The plan was amended while this amendment was being checked; read the receipts again.',
        });
      }
      if (!candidate.candidateCommitSha || !candidate.candidateTreeSha) {
        throw new ConflictException('candidate has not been prepared with candidateCommitSha/candidateTreeSha');
      }

      const now = new Date();
      const round = candidate.planAmendCount + 1;
      const planRevision = plan.revision + 1;
      const created = new Map<string, string>(); // spec id -> new row id
      for (const n of newSteps) {
        const id = randomUUID();
        const fromHardGuardrail = guardrailStepIds.has(n.step.id);
        await tx.projectLandingPlanStep.create({
          data: {
            id,
            planId: plan.id,
            candidateId: candidate.id,
            ownerId: input.ownerId,
            stageIndex: n.stageIndex,
            kind: n.step.kind,
            name: n.step.name,
            why: n.step.why,
            spec: persistedStepSpec(n.step, fromHardGuardrail) as unknown as Prisma.InputJsonValue,
            fromHardGuardrail,
            status: 'PENDING',
            planRevision,
          },
          select: { id: true },
        });
        created.set(n.step.id, id);
      }
      const replaced = amendment.replace.map((r) => ({
        stepId: r.stepId,
        byStepId: r.with ? created.get(r.with.id)! : null,
        why: r.why,
      }));
      for (const r of replaced) {
        const moved = await tx.projectLandingPlanStep.updateMany({
          where: {
            id: r.stepId,
            planId: plan.id,
            fromHardGuardrail: false,
            OR: [
              { status: { in: ['FAILED', 'PREEXISTING', 'NEEDS_OWNER'] } },
              { status: 'INCONCLUSIVE', finishedAt: { not: null } },
            ],
          },
          data: { status: 'AMENDED', amendedByStepId: r.byStepId },
        });
        if (moved.count !== 1) {
          throw new ConflictException({
            code: 'AMEND_CONFLICT',
            message: `Step ${r.stepId} changed while this amendment was being checked; read the receipts again.`,
          });
        }
      }
      // Skipped steps never ran and carry no result: they go back to PENDING in place.
      const skipped = await tx.projectLandingPlanStep.findMany({
        where: { planId: plan.id, status: 'SKIPPED_UPSTREAM_FAIL' },
        select: { id: true },
      });
      if (skipped.length > 0) {
        await tx.projectLandingPlanStep.updateMany({
          where: { id: { in: skipped.map((row) => row.id) }, status: 'SKIPPED_UPSTREAM_FAIL' },
          data: { status: 'PENDING', summary: null, startedAt: null, finishedAt: null },
        });
      }

      const record: PlanAmendmentRecord = {
        round,
        reason: amendment.reason,
        replaced,
        ...(amendment.add.length > 0 ? { added: amendment.add.map((a) => created.get(a.step.id)!) } : {}),
        at: now.toISOString(),
      };
      const priorAmendments = Array.isArray(plan.amendments) ? (plan.amendments as unknown as PlanAmendmentRecord[]) : [];
      await tx.projectLandingPlan.update({
        where: { id: plan.id },
        data: {
          revision: planRevision,
          amendments: [...priorAmendments, record] as unknown as Prisma.InputJsonValue,
          requiresOwnerNote,
        },
        select: { id: true },
      });

      const pending = await tx.projectLandingPlanStep.findMany({
        where: { planId: plan.id, status: 'PENDING' },
        select: { id: true, stageIndex: true, kind: true, name: true, spec: true },
      });
      const base = {
        round,
        planRevision,
        replaced,
        addedStepIds: amendment.add.map((a) => created.get(a.step.id)!),
        requeuedStepIds: skipped.map((row) => row.id),
        codebaseId: candidate.codebaseId,
        candidateCommitSha: candidate.candidateCommitSha,
        candidateTreeSha: candidate.candidateTreeSha,
      };
      if (pending.length === 0) {
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: { planAmendCount: round },
          select: { id: true },
        });
        return {
          ...base,
          candidateState: 'JUDGING' as const,
          launchedStageIndex: null,
          shellJobIds: [] as string[],
          verifierLaunches: [] as PendingVerifierLaunch[],
          wakeRunnerId: null as string | null,
        };
      }
      const firstStage = Math.min(...pending.map((row) => row.stageIndex));
      const launched = await this.launchStageInTx(tx, {
        candidate: {
          id: candidate.id,
          projectId: candidate.projectId,
          ownerId: candidate.ownerId,
          codebaseId: candidate.codebaseId,
          landingId: candidate.landingId,
          upstreamRef: candidate.upstreamRef,
          candidateCommitSha: candidate.candidateCommitSha,
          candidateTreeSha: candidate.candidateTreeSha,
          candidateRef: candidate.candidateRef ?? candidateHoldingRef(candidate.id),
        },
        steps: pending.filter((row) => row.stageIndex === firstStage).map((row) => ({
          id: row.id,
          stageIndex: row.stageIndex,
          kind: row.kind as 'SHELL' | 'AGENT_CHECK',
          name: row.name,
          spec: row.spec as unknown as ShellInspectionStep | AgentInspectionStep,
        })),
        now,
      });
      assertValidCandidateTransition(candidate.state, 'VERIFYING');
      // The next Turn 2 is a new turn: its retry budget starts over (§10, handlePolicyGateSessionEnded).
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: 'VERIFYING', planAmendCount: round, policyRetryCount: 0 },
        select: { id: true },
      });
      return {
        ...base,
        candidateState: 'VERIFYING' as const,
        launchedStageIndex: firstStage,
        shellJobIds: launched.shellJobIds,
        verifierLaunches: launched.verifierLaunches,
        wakeRunnerId: launched.wakeRunnerId,
      };
    }, loggedRetry(this.logger, 'policyGate.amendPlan'));

    if (committed.wakeRunnerId) this.realtime?.notifyRunnerWake(committed.wakeRunnerId);
    if (committed.verifierLaunches.length > 0) {
      await this.spawnPlannedVerifiersPostCommit({
        ownerId: input.ownerId,
        projectId: input.projectId,
        candidateId: read.id,
        codebaseId: committed.codebaseId,
        candidateCommitSha: committed.candidateCommitSha!,
        candidateTreeSha: committed.candidateTreeSha!,
        launches: committed.verifierLaunches,
      });
    }

    const roundsLeft = MAX_PLAN_AMENDMENTS - committed.round;
    return {
      candidateId: read.id,
      round: committed.round,
      roundsLeft,
      planRevision: committed.planRevision,
      candidateState: committed.candidateState,
      launchedStageIndex: committed.launchedStageIndex,
      replaced: committed.replaced,
      addedStepIds: committed.addedStepIds,
      requeuedStepIds: committed.requeuedStepIds,
      shellJobsQueued: committed.shellJobIds,
      verifierSessionsPlanned: committed.verifierLaunches.map((v) => ({ stepId: v.stepId, sessionId: v.plannedSessionId })),
      next: committed.candidateState === 'VERIFYING'
        ? 'The amended steps and every skipped step are running. End this turn: when they finish, this session is asked '
          + `to judge again (${roundsLeft} amendment round(s) left).`
        : 'Nothing is left to run. Sign your verdict now with policy_gate_record_verdict.',
    };
  }

  /**
   * The checks a plan's steps pass before any is written, run by Turn 1 (`submitPlan`) and by each Turn 2
   * amendment (`amendPlan`, docs/landing-agent-first-design.md §3.2): every hard guardrail verbatim
   * (`enforceHardGuardrailsInPlan`), the sandbox refusal, and wiki trust on `plan.explicitlySkipped`
   * (`enforceWikiTrustOnPlanSkips`). Returns the steps that satisfy a guardrail, the cited wiki sources as the DB
   * reads them, and the plan's fresh-review escalation note (`requiresOwnerNote`): explicit `requiresOwnerReview`,
   * any enforced unverified-wiki skip note, and a note naming any custom sandbox image. Routine owner-facing
   * summaries belong in Turn 2 `ownerBrief`, never here.
   * `newStepIds`, when given, limits the sandbox refusal and the image note to the steps that will run now.
   */
  private async validatePlanSteps(input: {
    ownerId: string;
    projectId: string;
    plan: SubmittedInspectionPlan;
    policy: Awaited<ReturnType<typeof readProjectLandingPolicy>>;
    newStepIds?: ReadonlySet<string>;
  }): Promise<{
    guardrailStepIds: Set<string>;
    resolvedWikiSources: Array<{ wikiId: string; title: string; verified: boolean }>;
    requiresOwnerNote: string | null;
  }> {
    const { plan, policy } = input;
    const guardrailStepIds = enforceHardGuardrailsInPlan(plan, policy);
    // Only the steps that will run now face the sandbox refusal and the image review: a step that already ran keeps
    // the placement it ran with.
    const runs = (step: { id: string }) => !input.newStepIds || input.newStepIds.has(step.id);
    const runnable = { ...plan, stages: plan.stages.map((stage) => ({ ...stage, steps: stage.steps.filter(runs) })) };

    // §6.4.1: a sandboxed SHELL step is refused here, while the Policy Agent can still revise the plan, when this
    // account cannot have a sandbox now. Whether one fits the cluster is the provision's to say, at run time.
    const sandboxedSteps = runnable.stages.flatMap((stage) => stage.steps.filter((step) => step.kind === 'SHELL' && step.sandbox));
    if (sandboxedSteps.length > 0) {
      const refusal = await this.verifiers.shellStepSandboxRefusal(input.ownerId);
      if (refusal) {
        throw new BadRequestException({
          code: 'SHELL_STEP_SANDBOX_UNAVAILABLE',
          message: `SHELL step(s) ${sandboxedSteps.map((s) => `"${s.name}"`).join(', ')} ask for a sandbox, which this account cannot have now `
            + `(${refusal.code}: ${refusal.message}). Run them on the runner host (drop \`sandbox\`), use another check, or list them in explicitlySkipped.`,
          sandboxRefusal: refusal.code,
        });
      }
      const kinds = this.verifiers.sandboxKinds(input.ownerId);
      const missing = sandboxedSteps.filter((s) => s.kind === 'SHELL' && s.sandbox?.kind && !kinds.includes(s.sandbox.kind === 'macos' ? 'MACOS' : 'WINDOWS'));
      if (missing.length > 0) {
        throw new BadRequestException({
          code: 'SHELL_STEP_SANDBOX_UNAVAILABLE',
          message: `SHELL step(s) ${missing.map((s) => `"${s.name}"`).join(', ')} ask for a kind of sandbox this account cannot have here. `
            + `It can have: ${kinds.join(', ')}. Use another kind, the runner host or another check, or list them in explicitlySkipped.`,
        });
      }
    }
    // §9.1: a candidate's diff is untrusted text the planner reads, so an image it names is never pulled unreviewed.
    const customImages = customSandboxImagesInPlan(runnable);

    // Cross-check cited wiki sources against DB trust (never trust agent's self-reported `verified` flag).
    const citedWikiIds = [...new Set(plan.wikiSourcesUsed.map((w) => w.wikiId))];
    const wikiRows = citedWikiIds.length > 0
      ? await this.prisma.wikiEntry.findMany({
          where: { id: { in: citedWikiIds }, ownerId: input.ownerId },
          select: { id: true, title: true, trust: true, status: true, challenged: true, unsupported: true },
        })
      : [];
    const wikiById = new Map(wikiRows.map((row) => [row.id, row]));
    const resolvedWikiSources = plan.wikiSourcesUsed.map((cited) => {
      const row = wikiById.get(cited.wikiId);
      const verified = row != null
        && row.status === 'active'
        && !row.challenged
        && !row.unsupported
        && (WIKI_VOUCHED_TRUST as readonly string[]).includes(row.trust);
      return {
        wikiId: cited.wikiId,
        title: row?.title ?? cited.title,
        verified,
      };
    });

    // Also load unverified active wiki entries in this project's repo space so skip-text referencing
    // an unverified note by title or ID is caught even if omitted from `wikiSourcesUsed`.
    const codebaseRow = await this.prisma.projectCodebase.findFirst({
      where: { projectId: input.projectId, slot: 'primary' },
      select: { canonicalRepoUrl: true },
    });
    const repoNorm = codebaseRow ? normalizeRepoUrl(codebaseRow.canonicalRepoUrl) : null;
    const unverifiedRepoNotes = repoNorm
      ? await this.prisma.wikiEntry.findMany({
          where: {
            ownerId: input.ownerId,
            status: 'active',
            trust: { notIn: [...WIKI_VOUCHED_TRUST] },
            space: { repoUrlNorm: repoNorm, deletedAt: null },
          },
          select: { id: true, title: true },
        })
      : [];

    const { requiresOwnerNote: wikiOwnerNote } = enforceWikiTrustOnPlanSkips({
      authority: policy.authority,
      plan,
      verifiedWikiSources: resolvedWikiSources,
      unverifiedWikiEntries: unverifiedRepoNotes,
    });
    const imageNote = customImages.length > 0
      ? `Sandboxed SHELL step(s) name their own image, which the owner reviews before it is pulled: ${customImages.map((c) => `"${c.stepName}" uses ${c.image}`).join('; ')}.`
      : null;
    const requiresOwnerNote = [wikiOwnerNote, imageNote].filter((n): n is string => Boolean(n)).join('\n') || null;
    return { guardrailStepIds, resolvedWikiSources, requiresOwnerNote };
  }

  /**
   * Advance staged `execute_plan` after any `LANDING_STEP_SHELL` or `LANDING_VERIFIER` step
   * finishes (§6.5, §7.2):
   *   - Short-circuits later stages to `SKIPPED_UPSTREAM_FAIL` after a final `FAILED` or `INCONCLUSIVE`;
   *     `NEEDS_OWNER`, `PREEXISTING` and `AMENDED` never skip anything.
   *   - Transitions to `FAILED (STEP_OUTPUT_STALLED)` on 30m idle-output kill, and to
   *     `FAILED (STEP_WALL_TIMEOUT)` when the runner stops a step at its wall-clock ceiling.
   *   - Launches the next stage when the current stage passes cleanly.
   *   - Transitions `VERIFYING -> JUDGING` and invokes mandatory Turn 2 `POLICY_GATE` once all
   *     running steps finish.
   */
  async advanceAfterStepFinished(
    ownerId: string,
    candidateId: string,
    finishedStageIndex: number,
    options: { stalled?: boolean; wallTimeout?: boolean; stallSummary?: string; sandboxFailed?: boolean } = {},
  ): Promise<{
    action: 'NOOP' | 'WAIT' | 'LAUNCHED_NEXT_STAGE' | 'JUDGING' | 'FAILED_STALLED';
    nextStageIndex?: number;
    shellJobsQueued?: string[];
    verifierSessionsPlanned?: Array<{ stepId: string; sessionId: string }>;
    openItemId?: string | null;
  }> {
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        upstreamRef: string;
        candidateCommitSha: string | null;
        candidateTreeSha: string | null;
        candidateRef: string | null;
        state: string;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "upstream_ref" AS "upstreamRef",
               "candidate_commit_sha" AS "candidateCommitSha", "candidate_tree_sha" AS "candidateTreeSha",
               "candidate_ref" AS "candidateRef", "state"
          FROM "project_landing_candidate"
         WHERE "id" = ${candidateId}::uuid
           AND "owner_id" = ${ownerId}::uuid
           FOR UPDATE`;
      if (!candidate || candidate.state !== 'VERIFYING') {
        return { action: 'NOOP' as const };
      }

      const plan = await tx.projectLandingPlan.findUnique({
        where: { candidateId: candidate.id },
        select: { id: true },
      });
      if (!plan) return { action: 'NOOP' as const };

      const now = new Date();

      // A stalled step, or a sandboxed step whose sandbox never ran it (§6.4.1): the candidate fails on the
      // infrastructure, and the item goes to the Coordinator rather than to a task author (landing-fix-handoff.ts).
      // A step the runner stopped at its wall-clock ceiling (STEP_WALL_TIMEOUT, §7.3) is the same kind of failure.
      if (options.stalled || options.wallTimeout || options.sandboxFailed) {
        const failureCode = options.stalled
          ? 'STEP_OUTPUT_STALLED'
          : options.wallTimeout ? 'STEP_WALL_TIMEOUT' : 'STEP_SANDBOX_FAILED';
        await tx.projectLandingPlanStep.updateMany({
          where: { planId: plan.id, status: 'PENDING' },
          data: {
            status: 'SKIPPED_UPSTREAM_FAIL',
            summary: options.stalled
              ? 'Skipped because an earlier step stalled (STEP_OUTPUT_STALLED).'
              : options.wallTimeout
                ? 'Skipped because an earlier step hit its wall-clock ceiling (STEP_WALL_TIMEOUT).'
                : 'Skipped because an earlier step\'s sandbox could not run it (STEP_SANDBOX_FAILED).',
            finishedAt: now,
          },
        });
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: { state: 'FAILED', failureCode, settledAt: now },
          select: { id: true },
        });
        await followCandidateInTx(tx, candidate.id, now);
        const openItemId = await this.openCandidateExceptionItemInTx(tx, {
          ownerId: candidate.ownerId,
          projectId: candidate.projectId,
          candidateId: candidate.id,
          kind: 'INTEGRATION_ERROR',
          failureCode,
          title: options.stalled
            ? 'Landing verification step stalled with no output'
            : options.wallTimeout
              ? 'Landing verification step hit its wall-clock ceiling'
              : 'Landing verification step\'s sandbox could not run it',
          detail: options.stallSummary ?? (options.stalled
            ? 'A landing verification step produced no output past the idle ceiling.'
            : options.wallTimeout
              ? 'A landing verification step ran past its wall-clock ceiling and the runner stopped it.'
              : 'The sandbox for a landing verification step could not be provisioned or seeded.'),
          now,
        });
        return {
          action: 'FAILED_STALLED' as const,
          landingId: candidate.landingId,
          openItemId,
        };
      }

      // AMENDED steps were replaced by the reviewer (§5.2): they are not "the steps" any more.
      const steps = await tx.projectLandingPlanStep.findMany({
        where: { planId: plan.id, status: { not: 'AMENDED' } },
        orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          stageIndex: true,
          kind: true,
          name: true,
          spec: true,
          status: true,
          finishedAt: true,
        },
      });

      // A final FAILED skips later stages. PREEXISTING is its own status (the same red is on the base), so it never does.
      const currentStageSteps = steps.filter((s) => s.stageIndex === finishedStageIndex);
      const anyFailedInCurrentStage = currentStageSteps.some((s) => s.status === 'FAILED');
      if (anyFailedInCurrentStage) {
        await tx.projectLandingPlanStep.updateMany({
          where: { planId: plan.id, stageIndex: { gt: finishedStageIndex }, status: 'PENDING' },
          data: {
            status: 'SKIPPED_UPSTREAM_FAIL',
            summary: `Skipped because stage ${finishedStageIndex} failed.`,
            finishedAt: now,
          },
        });
      }

      // Wait if any step in the current stage is still actively running or pending honesty retry.
      const stillInFlight = currentStageSteps.some(
        (s) => s.status === 'RUNNING' || (s.status === 'INCONCLUSIVE' && s.finishedAt === null),
      );
      if (stillInFlight) {
        return { action: 'WAIT' as const };
      }

      // Only a final FAILED or INCONCLUSIVE skips later stages (§5.2). NEEDS_OWNER is a question, not a red: the
      // remaining checks still run, so the candidate reaches the judging turn complete.
      const stageHadProblem = currentStageSteps.some(
        (s) => s.status === 'FAILED' || s.status === 'INCONCLUSIVE',
      );
      if (stageHadProblem) {
        await tx.projectLandingPlanStep.updateMany({
          where: { planId: plan.id, stageIndex: { gt: finishedStageIndex }, status: 'PENDING' },
          data: {
            status: 'SKIPPED_UPSTREAM_FAIL',
            summary: `Skipped because stage ${finishedStageIndex} did not pass cleanly.`,
            finishedAt: now,
          },
        });
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: { state: 'JUDGING' },
          select: { id: true },
        });
        return { action: 'JUDGING' as const };
      }

      // Current stage passed cleanly: if a later stage is already in flight (for example, a second
      // parallel step in finishedStageIndex completed back-to-back after the first completion already
      // launched the next stage), wait for that later stage to finish instead of entering JUDGING.
      const laterStageInFlight = steps.some(
        (s) => s.stageIndex > finishedStageIndex
          && (s.status === 'RUNNING' || (s.status === 'INCONCLUSIVE' && s.finishedAt === null)),
      );
      if (laterStageInFlight) {
        return { action: 'WAIT' as const };
      }

      // Current stage passed cleanly: check for next stage with PENDING steps.
      const remainingPending = steps.filter((s) => s.stageIndex > finishedStageIndex && s.status === 'PENDING');
      if (remainingPending.length === 0) {
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: { state: 'JUDGING' },
          select: { id: true },
        });
        return { action: 'JUDGING' as const };
      }

      const nextStageIndex = Math.min(...remainingPending.map((s) => s.stageIndex));
      const stageSteps = remainingPending
        .filter((s) => s.stageIndex === nextStageIndex)
        .map((s) => ({
          id: s.id,
          stageIndex: s.stageIndex,
          kind: s.kind as 'SHELL' | 'AGENT_CHECK',
          name: s.name,
          spec: s.spec as unknown as ShellInspectionStep | AgentInspectionStep,
        }));

      const launched = await this.launchStageInTx(tx, {
        candidate: {
          id: candidate.id,
          projectId: candidate.projectId,
          ownerId: candidate.ownerId,
          codebaseId: candidate.codebaseId,
          landingId: candidate.landingId,
          upstreamRef: candidate.upstreamRef,
          candidateCommitSha: candidate.candidateCommitSha!,
          candidateTreeSha: candidate.candidateTreeSha!,
          candidateRef: candidate.candidateRef ?? candidateHoldingRef(candidate.id),
        },
        steps: stageSteps,
        now,
      });

      return {
        action: 'LAUNCHED_NEXT_STAGE' as const,
        projectId: candidate.projectId,
        codebaseId: candidate.codebaseId,
        candidateCommitSha: candidate.candidateCommitSha!,
        candidateTreeSha: candidate.candidateTreeSha!,
        nextStageIndex,
        shellJobsQueued: launched.shellJobIds,
        verifierLaunches: launched.verifierLaunches,
        wakeRunnerId: launched.wakeRunnerId,
      };
    }, loggedRetry(this.logger, 'policyGate.advanceAfterStepFinished'));

    if (committed.action === 'FAILED_STALLED') {
      await settleCandidateLanding(this.prisma, committed.landingId);
      if (committed.openItemId) {
        await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
      }
      return { action: 'FAILED_STALLED', openItemId: committed.openItemId };
    }

    if (committed.action === 'LAUNCHED_NEXT_STAGE') {
      if (committed.wakeRunnerId) {
        this.realtime?.notifyRunnerWake(committed.wakeRunnerId);
      }
      if (committed.verifierLaunches.length > 0) {
        await this.spawnPlannedVerifiersPostCommit({
          ownerId,
          projectId: committed.projectId,
          candidateId,
          codebaseId: committed.codebaseId,
          candidateCommitSha: committed.candidateCommitSha,
          candidateTreeSha: committed.candidateTreeSha,
          launches: committed.verifierLaunches,
        });
      }
      return {
        action: 'LAUNCHED_NEXT_STAGE',
        nextStageIndex: committed.nextStageIndex,
        shellJobsQueued: committed.shellJobsQueued,
        verifierSessionsPlanned: committed.verifierLaunches.map((v) => ({
          stepId: v.stepId,
          sessionId: v.plannedSessionId,
        })),
      };
    }

    if (committed.action === 'JUDGING') {
      const failed = await this.launchPolicyGateForJudging(ownerId, candidateId).then(
        () => null,
        (error) => this.failCandidateOnGateSpawnError({ ownerId, candidateId, state: 'JUDGING', error }),
      );
      if (failed?.failed) return { action: 'JUDGING', openItemId: failed.openItemId };
      return { action: 'JUDGING' };
    }

    return { action: committed.action };
  }

  /**
   * Mandatory Turn 2 (`JUDGING`, D2): always resumes the candidate's `POLICY_GATE` session
   * with every step's output tail, exit code, `CHECK_MUTATED_TREE`, and evidence; if the
   * original session or its runner is unavailable, pre-allocates a fresh deterministic session ID
   * in a rank-60 transaction and spawns a fresh `POLICY_GATE` session on the post-commit edge.
   */
  async launchPolicyGateForJudging(
    ownerId: string,
    candidateId: string,
    plannedRetrySessionId?: string,
  ): Promise<{ mode: 'RESUMED' | 'SPAWNED_FRESH'; sessionId: string; prompt: string }> {
    const candidate = await this.prisma.projectLandingCandidate.findFirst({
      where: { id: candidateId, ownerId },
    });
    if (!candidate) throw new NotFoundException('landing candidate not found');
    if (candidate.state !== 'JUDGING') {
      throw new ConflictException(`Candidate ${candidateId} is in state ${candidate.state}, not JUDGING`);
    }

    const [plan, steps, policy, project, codebase] = await Promise.all([
      this.prisma.projectLandingPlan.findUnique({ where: { candidateId: candidate.id } }),
      this.prisma.projectLandingPlanStep.findMany({
        where: { candidateId: candidate.id },
        orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
      }),
      readProjectLandingPolicy(this.prisma, ownerId, candidate.projectId),
      this.prisma.project.findFirst({
        where: { id: candidate.projectId, ownerId },
        select: { id: true, title: true, coordinatorWorkspaceId: true, ...WORK_PEOPLE },
      }),
      this.prisma.projectCodebase.findUnique({
        where: { id: candidate.codebaseId },
        select: {
          id: true,
          canonicalRepoUrl: true,
          rootCommitSha: true,
          remoteName: true,
          upstreamRef: true,
          integrationRef: true,
          configRevision: true,
          refAuthority: true,
          authorityRunnerId: true,
        },
      }),
    ]);

    const receipts = await this.buildStepJudgingReceipts(steps, candidate.baseSha);
    const prompt = renderPolicyGateJudgingPrompt({
      projectId: candidate.projectId,
      candidateId: candidate.id,
      candidateCommitSha: candidate.candidateCommitSha ?? '0'.repeat(40),
      candidateTreeSha: candidate.candidateTreeSha ?? '0'.repeat(40),
      policyRevision: candidate.policyRevision,
      authority: policy.authority,
      riskLevel: plan?.riskLevel ?? 'MEDIUM',
      planRationale: plan?.rationale ?? '',
      receipts,
      amendmentRoundsLeft: Math.max(0, MAX_PLAN_AMENDMENTS - candidate.planAmendCount),
      amendments: Array.isArray(plan?.amendments) ? (plan.amendments as unknown as PlanAmendmentRecord[]) : [],
    });

    // Attempt 1: resume the existing POLICY_GATE session (D2 primary path), unless a fresh
    // retry session ID was already pre-allocated by handlePolicyGateSessionEnded.
    if (!plannedRetrySessionId && candidate.policySessionId && this.sessions) {
      const existing = await this.prisma.session.findFirst({
        where: { id: candidate.policySessionId, ownerId, deletedAt: null },
        select: { id: true, assignedRunnerId: true },
      });
      if (existing) {
        const blocked = await this.sessions.receiveBlockedReasonFor(ownerId, existing.id).catch(() => 'UNAVAILABLE');
        const runner = existing.assignedRunnerId
          ? await this.prisma.runner.findUnique({
              where: { id: existing.assignedRunnerId },
              select: { status: true },
            })
          : null;
        if (blocked === null && runner?.status === 'ONLINE') {
          try {
            await this.sessions.createTurn(
              ownerId,
              existing.id,
              {
                content: prompt,
                // Each Turn 2 after an amendment is a new turn of the same session, so it needs its own id.
                clientTurnId: `policy-gate:judging:${candidate.id}:${candidate.policyRetryCount}`
                  + (candidate.planAmendCount > 0 ? `:amend${candidate.planAmendCount}` : ''),
              },
            );
            return { mode: 'RESUMED', sessionId: existing.id, prompt };
          } catch (error) {
            this.logger.warn(
              `POLICY_GATE resume failed for ${existing.id}; spawning fresh JUDGING session: ${(error as Error)?.message ?? error}`,
            );
          }
        }
      }
    }

    // Fallback: runner or prior session unavailable -> pre-allocate fresh deterministic session ID
    // in a rank-60 tx (unless retry already pre-allocated it) and spawn a fresh POLICY_GATE session
    // with full receipts post-commit.
    const freshSessionId =
      plannedRetrySessionId
      ?? deterministicLandingSessionId(
        'POLICY_GATE',
        candidate.id,
        candidate.policyRetryCount,
        `judging-fresh${judgingRoundTag(candidate.planAmendCount)}`,
      );
    if (!plannedRetrySessionId) {
      await withTransactionRetry(this.prisma, async (tx) => {
        const [locked] = await tx.$queryRaw<Array<{ id: string; state: string }>>`
          SELECT "id", "state" FROM "project_landing_candidate"
           WHERE "id" = ${candidate.id}::uuid AND "owner_id" = ${ownerId}::uuid
             FOR UPDATE`;
        if (!locked || locked.state !== 'JUDGING') return;
        await tx.projectLandingCandidate.update({
          where: { id: locked.id },
          data: { policySessionId: freshSessionId },
          select: { id: true },
        });
      }, loggedRetry(this.logger, 'policyGate.allocateFreshJudgingSession'));
    }

    if (this.sessions && project?.coordinatorWorkspaceId && codebase && candidate.candidateCommitSha) {
      const modelSeed = await resolvePolicyGateModelSeed(this.prisma, project.id, project.coordinatorWorkspaceId);
      await this.spawnPolicyGateSession({
        ownerId,
        requestedById: personOf(project),
        workspaceId: project.coordinatorWorkspaceId,
        plannedSessionId: freshSessionId,
        title: `Policy Gate (Judging) · ${project.title}`.slice(0, 120),
        prompt,
        modelSeed,
        codebase: {
          id: codebase.id,
          canonicalRepoUrl: codebase.canonicalRepoUrl,
          rootCommitSha: codebase.rootCommitSha,
          remoteName: codebase.remoteName,
          upstreamRef: codebase.upstreamRef,
          integrationRef: codebase.integrationRef,
          configRevision: codebase.configRevision,
          refAuthority: codebase.refAuthority as SourceCodebaseInput['refAuthority'],
          authorityRunnerId: codebase.authorityRunnerId,
        },
        candidateId: candidate.id,
        candidateCommitSha: candidate.candidateCommitSha,
      });
    }

    return { mode: 'SPAWNED_FRESH', sessionId: freshSessionId, prompt };
  }

  /**
   * Turn 2 (`JUDGING` -> `policy_gate_record_verdict`, mandatory per D2):
   * Records `PASS | FAIL | NEEDS_OWNER` and transitions to `QUEUED_TO_LAND | AWAITING_OWNER | FAILED`.
   * A PASS that needs no owner press joins its serial line's queue, which lands it after the commit: at once
   * when the line is free, otherwise when its turn comes (`landingQueued`). The gate session never waits for it
   * (docs/design/parallel-landing-queue.md §3.3).
   */
  async recordVerdict(input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    actingSessionId: string;
    rawVerdict: unknown;
  }): Promise<PolicyGateRecordVerdictResult> {
    const actingSessionId = input.actingSessionId.trim();
    if (!actingSessionId) {
      throw new ForbiddenException({
        code: 'POLICY_GATE_SESSION_REQUIRED',
        message: 'policy_gate_record_verdict requires X-Orbit-Session-Id of the candidate\'s POLICY_GATE session.',
      });
    }
    const session = await this.prisma.session.findFirst({
      where: { id: actingSessionId, ownerId: input.ownerId, deletedAt: null },
      select: { id: true, openedBy: true },
    });
    if (!session || session.openedBy !== 'POLICY_GATE') {
      throw new ForbiddenException({
        code: 'POLICY_GATE_SESSION_ONLY',
        message: 'Only the candidate\'s POLICY_GATE session may call policy_gate_record_verdict.',
      });
    }

    const { verdict, summary, attributedTaskId, baselineFailure, needsOwnerReason, reasonDefaulted, ownerBrief } =
      validateGateVerdictInput(input.rawVerdict);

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
        candidatePatchDigest: string | null;
        candidateRef: string | null;
        state: string;
        catchUpFromId: string | null;
        catchUpAttempt: number;
        policySessionId: string | null;
        gateVerdict: string | null;
        needsOwnerReason: string | null;
        queuedToLandAt: Date | null;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "landing_id" AS "landingId", "serial_key" AS "serialKey", "policy_revision" AS "policyRevision",
               "upstream_ref" AS "upstreamRef", "base_sha" AS "baseSha",
               "candidate_commit_sha" AS "candidateCommitSha", "candidate_tree_sha" AS "candidateTreeSha",
               "candidate_patch_digest" AS "candidatePatchDigest",
               "candidate_ref" AS "candidateRef", "state",
               "catch_up_from_id" AS "catchUpFromId", "catch_up_attempt" AS "catchUpAttempt",
               "policy_session_id" AS "policySessionId", "gate_verdict" AS "gateVerdict",
               "needs_owner_reason" AS "needsOwnerReason",
               "queued_to_land_at" AS "queuedToLandAt"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "project_id" = ${input.projectId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      if (candidate.state !== 'JUDGING') {
        throw new ConflictException({
          code: 'CANDIDATE_NOT_JUDGING',
          message: `Cannot record verdict while candidate is in state ${candidate.state}.`,
        });
      }
      if (candidate.policySessionId !== actingSessionId) {
        throw new ForbiddenException({
          code: 'POLICY_GATE_SESSION_MISMATCH',
          message: 'This POLICY_GATE session is not the active gate session for this candidate.',
        });
      }

      const [plan, steps, policyRow] = await Promise.all([
        tx.projectLandingPlan.findUnique({
          where: { candidateId: candidate.id },
          select: { id: true, candidateTreeSha: true, riskLevel: true, requiresOwnerNote: true },
        }),
        tx.projectLandingPlanStep.findMany({
          where: { candidateId: candidate.id },
          select: { id: true, name: true, status: true, integrationJobId: true, finishedAt: true },
        }),
        tx.projectLandingPolicy.findUnique({
          where: { projectId: candidate.projectId },
          select: { authority: true, policyRevision: true, confirmedAt: true },
        }),
      ]);

      const now = new Date();

      if (verdict === 'FAIL') {
        const failureCode = baselineFailure ? 'BASELINE_FAILED' : 'VERDICT_FAIL';
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: {
            state: 'FAILED',
            gateVerdict: 'FAIL',
            gateSummary: summary,
            failureCode,
            settledAt: now,
          },
          select: { id: true },
        });
        await followCandidateInTx(tx, candidate.id, now);
        const firstFailedShellJobId = steps.find((s) => s.status === 'FAILED' && s.integrationJobId)?.integrationJobId ?? null;
        const opened = await openCandidateFailureItemInTx(tx, {
          ownerId: candidate.ownerId,
          projectId: candidate.projectId,
          candidateId: candidate.id,
          kind: 'INTEGRATION_CHECK_FAILED',
          failureCode,
          title: baselineFailure
            ? 'Landing candidate failed on baseline verification'
            : 'Policy Gate rejected landing candidate',
          detail: summary,
          attributedTaskId,
          baselineFailure,
          retryAnchorJobId: firstFailedShellJobId,
          now,
        });
        return {
          candidateId: candidate.id,
          landingId: candidate.landingId,
          verdict,
          summary,
          candidateState: 'FAILED' as const,
          openItemId: opened.itemId,
          routedTo: opened.routedTo,
          workSessionId: opened.workSessionId,
          roundsExhausted: opened.roundsExhausted,
          inheritedOwnerApproval: false,
        };
      }

      if (verdict === 'NEEDS_OWNER') {
        // R1/R2 first (docs/landing-agent-first-design.md §2.2, §3.3): a NEEDS_OWNER the owner could
        // not merge — a check did not finish, or the policy moved — goes to agents through the
        // landing-fix path, never to the owner, whatever its reason, unless it flags a prompt injection.
        const reachesOwner = mayReachOwner(
          { ...candidate, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: needsOwnerReason ?? null },
          policyRow,
          plan,
          steps,
        );
        if (!reachesOwner) {
          const unfinished = unfinishedStepNames(steps);
          const opened = await failAsVerificationIncompleteInTx(tx, {
            ownerId: candidate.ownerId,
            projectId: candidate.projectId,
            candidateId: candidate.id,
            detail: (unfinished.length > 0
              ? `The Policy Gate signed NEEDS_OWNER while ${unfinished.length} check(s) had not finished: `
                + `${unfinished.join(', ')}. Orbit does not put unfinished verification in front of the owner, `
                + 'so agents fix it and resubmit.'
              : 'The Policy Gate signed NEEDS_OWNER, but the owner could not merge this candidate as it stands, '
                + 'so agents fix it and resubmit.')
              + `\nThe reviewer wrote: ${summary}`,
            data: {
              gateVerdict: 'NEEDS_OWNER',
              gateSummary: summary,
              needsOwnerReason: needsOwnerReason ?? null,
            },
            attributedTaskId,
            now,
          });
          return {
            candidateId: candidate.id,
            landingId: candidate.landingId,
            verdict,
            summary,
            candidateState: 'FAILED' as const,
            openItemId: opened.itemId,
            routedTo: opened.routedTo,
            workSessionId: opened.workSessionId,
            roundsExhausted: opened.roundsExhausted,
            inheritedOwnerApproval: false,
          };
        }

        // Durable approval carry-over on non-disjoint Smart Catch-Up (§1.3): after Turn 2 JUDGING,
        // a repeated NEEDS_OWNER (OWNER_JUDGMENT) carries the owner's prior OWNER_JUDGMENT approval
        // ONLY when patch digest, policy revision, risk ceiling, and owner-review notes all hold.
        if (
          needsOwnerReason === 'OWNER_JUDGMENT'
          && candidate.catchUpFromId !== null
          && candidate.catchUpAttempt > 0
        ) {
          const inheritedMode = await this.passLandingModeInTx(tx, candidate, policyRow, plan, {
            gateVerdict: 'NEEDS_OWNER',
            needsOwnerReason: 'OWNER_JUDGMENT',
          });
          if (inheritedMode?.kind === 'INHERITED_OWNER_APPROVAL') {
            assertLandTreePreconditions({
              candidate: { ...candidate, needsOwnerReason: 'OWNER_JUDGMENT' },
              policy: policyRow,
              plan,
              steps,
              mode: inheritedMode,
              effectiveGateVerdict: 'NEEDS_OWNER',
            });
            const origin = inheritedMode.approvedAncestors[0]!;
            assertValidCandidateTransition(candidate.state, 'QUEUED_TO_LAND');
            await tx.projectLandingCandidate.update({
              where: { id: candidate.id },
              data: {
                state: 'QUEUED_TO_LAND',
                gateVerdict: 'NEEDS_OWNER',
                gateSummary: summary,
                ownerBrief: ownerBrief ?? null,
                needsOwnerReason: 'OWNER_JUDGMENT',
                queuedToLandAt: candidate.queuedToLandAt ?? now,
                queuedBy: 'INHERITED_OWNER_APPROVAL',
                decidedById: origin.approvedByUserId,
                approvedPatchDigest: origin.approvedPatchDigest,
                approvedPolicyRevision: origin.approvedPolicyRevision,
                approvedRiskLevel: plan!.riskLevel,
                approvedAt: origin.approvedAt,
                approvedByUserId: origin.approvedByUserId,
                approvedGateVerdict: origin.approvedGateVerdict,
                approvedNeedsOwnerReason: origin.approvedNeedsOwnerReason,
              },
              select: { id: true },
            });
            return {
              candidateId: candidate.id,
              landingId: candidate.landingId,
              verdict,
              summary,
              candidateState: 'QUEUED_TO_LAND' as const,
              serialKey: candidate.serialKey,
              openItemId: null,
              inheritedOwnerApproval: true,
            };
          }
        }

        // Coordinator first (owner ruling 2026-12-12), unless a person must look before any agent
        // does: a verdict that names prompt injection, a plan that asked for owner review, or a
        // project with nobody coordinating it goes straight to the owner. A verdict that named no
        // reason was read as OWNER_JUDGMENT (§3.3).
        const project = await tx.project.findFirst({
          where: { id: candidate.projectId, ownerId: candidate.ownerId },
          select: { coordinatorSessionId: true, exceptionEscalationSeconds: true },
        });
        const coordinatorFirst = needsOwnerReason === 'OWNER_JUDGMENT'
          && (plan?.requiresOwnerNote ?? null) === null
          && !!project?.coordinatorSessionId;
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: {
            state: 'AWAITING_OWNER',
            gateVerdict: 'NEEDS_OWNER',
            gateSummary: summary,
            ownerBrief: ownerBrief ?? null,
            needsOwnerReason: needsOwnerReason ?? null,
            ownerReviewHolder: coordinatorFirst ? 'COORDINATOR' : 'OWNER',
            ownerReviewEscalateAt: coordinatorFirst
              ? new Date(now.getTime() + project!.exceptionEscalationSeconds * 1_000)
              : null,
          },
          select: { id: true },
        });
        await followCandidateInTx(tx, candidate.id, now);
        const opened = coordinatorFirst
          ? await openCandidateNeedsOwnerItemInTx(tx, {
              ownerId: candidate.ownerId,
              projectId: candidate.projectId,
              candidateId: candidate.id,
              summary,
              now,
            })
          : null;
        return {
          candidateId: candidate.id,
          landingId: candidate.landingId,
          verdict,
          summary,
          candidateState: 'AWAITING_OWNER' as const,
          openItemId: opened?.itemId ?? null,
          routedTo: coordinatorFirst ? 'COORDINATOR' as const : 'OWNER' as const,
          inheritedOwnerApproval: false,
        };
      }

      // verdict === 'PASS': platform physics guard (§7.1).
      assertStepsAllowPassVerdict(steps);

      const passMode = await this.passLandingModeInTx(tx, candidate, policyRow, plan);
      if (!passMode) {
        // R1 (docs/landing-agent-first-design.md §2.2): a PASS waits for the owner only when the owner
        // could merge it. Every step passed (the guard above), so what is left is the policy (moved or
        // unconfirmed) or the tree; that goes to agents through the landing-fix path, never the owner.
        if (!mayReachOwner({ ...candidate, gateVerdict: 'PASS', needsOwnerReason: null }, policyRow, plan, steps)) {
          const refusal = landTreePreconditionFailure({
            candidate,
            policy: policyRow,
            plan,
            steps,
            mode: { kind: 'OWNER_APPROVE', candidateTreeSha: candidate.candidateTreeSha ?? '', policyRevision: candidate.policyRevision },
            effectiveGateVerdict: 'PASS',
          });
          const opened = await failAsVerificationIncompleteInTx(tx, {
            ownerId: candidate.ownerId,
            projectId: candidate.projectId,
            candidateId: candidate.id,
            detail: `The Policy Gate signed PASS, but the owner could not merge this candidate as it stands `
              + `(${refusal?.body.code ?? 'not landable'}: ${refusal?.body.message ?? 'unknown'}). `
              + 'Orbit puts only a landing the owner can merge in front of them, so agents resubmit it.'
              + `\nThe reviewer wrote: ${summary}`,
            data: { gateVerdict: 'PASS', gateSummary: summary },
            attributedTaskId,
            now,
          });
          return {
            candidateId: candidate.id,
            landingId: candidate.landingId,
            verdict,
            summary,
            candidateState: 'FAILED' as const,
            openItemId: opened.itemId,
            routedTo: opened.routedTo,
            workSessionId: opened.workSessionId,
            roundsExhausted: opened.roundsExhausted,
            inheritedOwnerApproval: false,
          };
        }
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: {
            state: 'AWAITING_OWNER',
            gateVerdict: 'PASS',
            gateSummary: summary,
            ownerBrief: ownerBrief ?? null,
          },
          select: { id: true },
        });
        await followCandidateInTx(tx, candidate.id, now);
        return {
          candidateId: candidate.id,
          landingId: candidate.landingId,
          verdict,
          summary,
          candidateState: 'AWAITING_OWNER' as const,
          openItemId: null,
          inheritedOwnerApproval: false,
        };
      }

      // Enforce all land_tree authority & J2 preconditions (§7.1). The queue checks them again before it lands.
      assertLandTreePreconditions({
        candidate,
        policy: policyRow,
        plan,
        steps,
        mode: passMode,
        effectiveGateVerdict: 'PASS',
      });

      assertValidCandidateTransition(candidate.state, 'QUEUED_TO_LAND');
      const inheritedOrigin = passMode.kind === 'INHERITED_OWNER_APPROVAL'
        ? passMode.approvedAncestors[0] ?? null
        : null;
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: {
          state: 'QUEUED_TO_LAND',
          gateVerdict: 'PASS',
          gateSummary: summary,
          ownerBrief: ownerBrief ?? null,
          // A Smart Catch-Up child already holds the place its parent had.
          queuedToLandAt: candidate.queuedToLandAt ?? now,
          queuedBy: passMode.kind,
          ...(inheritedOrigin
            ? {
                decidedById: inheritedOrigin.approvedByUserId,
                approvedPatchDigest: inheritedOrigin.approvedPatchDigest,
                approvedPolicyRevision: inheritedOrigin.approvedPolicyRevision,
                approvedRiskLevel: plan!.riskLevel,
                approvedAt: inheritedOrigin.approvedAt,
                approvedByUserId: inheritedOrigin.approvedByUserId,
                approvedGateVerdict: inheritedOrigin.approvedGateVerdict,
                approvedNeedsOwnerReason: inheritedOrigin.approvedNeedsOwnerReason,
              }
            : {}),
        },
        select: { id: true },
      });
      return {
        candidateId: candidate.id,
        landingId: candidate.landingId,
        verdict,
        summary,
        candidateState: 'QUEUED_TO_LAND' as const,
        serialKey: candidate.serialKey,
        openItemId: null,
        inheritedOwnerApproval: passMode.kind === 'INHERITED_OWNER_APPROVAL',
      };
    }, loggedRetry(this.logger, 'policyGate.recordVerdict'));

    let landJobId: string | null = null;
    if (committed.candidateState === 'FAILED') {
      await settleCandidateLanding(this.prisma, committed.landingId);
      if (committed.openItemId) {
        await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
      }
    } else if (committed.candidateState === 'QUEUED_TO_LAND') {
      const landed = await this.landingQueue?.(committed.serialKey, committed.candidateId);
      if (landed?.candidateId === committed.candidateId) landJobId = landed.landJobId;
    } else if (committed.candidateState === 'AWAITING_OWNER') {
      if (committed.openItemId) {
        // Held by the coordinator: its item is delivered, and the owner is not notified yet.
        await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
      } else {
        void this.push?.notifyLandingCandidateAwaitingOwner(committed.candidateId);
      }
    }

    // Last: the verdict and what it owed others are done, and this stops the turn that called.
    await this.endGateSession(input.ownerId, actingSessionId);

    return {
      candidateId: committed.candidateId,
      verdict: committed.verdict,
      summary: committed.summary,
      candidateState: committed.candidateState === 'QUEUED_TO_LAND'
        ? (landJobId ? 'LANDING' : 'QUEUED_TO_LAND')
        : committed.candidateState,
      openItemId: committed.openItemId,
      landJobId,
      ...(committed.inheritedOwnerApproval ? { inheritedOwnerApproval: true } : {}),
      ...(committed.candidateState === 'QUEUED_TO_LAND' && landJobId === null ? { landingQueued: true as const } : {}),
      ...(committed.routedTo ? { routedTo: committed.routedTo } : {}),
      ...(committed.workSessionId !== undefined ? { workSessionId: committed.workSessionId } : {}),
      ...(committed.roundsExhausted !== undefined ? { roundsExhausted: committed.roundsExhausted } : {}),
      ...(reasonDefaulted ? { reasonDefaulted: true } : {}),
    };
  }

  /**
   * End a `POLICY_GATE` session its candidate no longer needs, as End does. Its candidate has left `PLANNING` / `JUDGING`
   * by now, so `handlePolicyGateSessionEnded` reads nothing to retry in this end. A failure never undoes the verdict: it is
   * logged, and `endSettledGateSessions` ends the session later.
   */
  private async endGateSession(ownerId: string, sessionId: string): Promise<boolean> {
    if (!this.sessions) return false;
    try {
      await this.sessions.end(ownerId, sessionId);
      return true;
    } catch (error) {
      this.logger.warn(`POLICY_GATE session ${sessionId} was not ended: ${(error as Error)?.message ?? error}`);
      return false;
    }
  }

  /**
   * The backstop of `recordVerdict`'s end, run by the landing candidate reaper: ends every idle `POLICY_GATE` session that no
   * unsettled candidate names. That is one whose end failed or was cut off by a restart, one a retry replaced, and one whose
   * candidate failed without a verdict. A candidate names its session before the session exists, so none is ended early.
   */
  async endSettledGateSessions(): Promise<number> {
    const idle = await this.prisma.session.findMany({
      where: {
        openedBy: 'POLICY_GATE',
        ...turnStateFilter([null]),
        startedAt: { not: null },
        cancelRequestedAt: null,
        deletedAt: null,
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, ownerId: true },
    });
    if (idle.length === 0) return 0;
    const live = await this.prisma.projectLandingCandidate.findMany({
      where: {
        policySessionId: { in: idle.map((s) => s.id) },
        state: { in: ['PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING'] },
      },
      select: { policySessionId: true },
    });
    const named = new Set(live.map((c) => c.policySessionId));
    let ended = 0;
    for (const session of idle) {
      if (!named.has(session.id) && await this.endGateSession(session.ownerId, session.id)) ended += 1;
    }
    return ended;
  }

  /**
   * Bounded retry handler for `POLICY_GATE` crash, reap, or no-tool-call turn (§7.2):
   *   - Retries ONCE (`policyRetryCount = 1`) with a fresh deterministic `policySessionId`
   *     allocated in a rank-60 tx and spawned strictly on the post-commit edge.
   *   - Second failure (`policyRetryCount >= 1`) transitions to `FAILED (GATE_SESSION_FAILED)`,
   *     opens a `COORDINATOR` (or `OWNER` if coordinator down) exception item, and settles
   *     `ProjectLanding` on the post-commit edge.
   */
  async handlePolicyGateSessionEnded(
    sessionId: string,
    reason: 'CRASH' | 'REAP' | 'NO_TOOL_CALL',
  ): Promise<PolicyGateSessionEndedResult> {
    const active = await this.prisma.projectLandingCandidate.findFirst({
      where: {
        policySessionId: sessionId,
        state: { in: ['PLANNING', 'JUDGING'] },
      },
      select: { id: true, ownerId: true },
    });
    if (!active) return { handled: false };

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        landingId: string;
        state: string;
        policySessionId: string | null;
        policyRetryCount: number;
        planAmendCount: number;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "landing_id" AS "landingId",
               "state", "policy_session_id" AS "policySessionId", "policy_retry_count" AS "policyRetryCount",
               "plan_amend_count" AS "planAmendCount"
          FROM "project_landing_candidate"
         WHERE "id" = ${active.id}::uuid
           FOR UPDATE`;
      if (!candidate || candidate.policySessionId !== sessionId) return null;
      if (candidate.state !== 'PLANNING' && candidate.state !== 'JUDGING') return null;
      // The turn that amended the plan can end after the amended steps already finished and the next Turn 2 was
      // queued on this same session (§3.2): that end is not the judging turn's, which is not answered yet. A crash
      // still counts: the queued turn would not run.
      if (reason === 'NO_TOOL_CALL' && candidate.state === 'JUDGING' && candidate.planAmendCount > 0) {
        const queuedJudging = await tx.conversationTurn.findFirst({
          where: {
            sessionId,
            status: { in: ['PENDING', 'IN_FLIGHT'] },
            clientTurnId: { startsWith: `policy-gate:judging:${candidate.id}:` },
          },
          select: { id: true },
        });
        if (queuedJudging) return null;
      }

      if (candidate.policyRetryCount < MAX_POLICY_GATE_RETRIES) {
        const nextRetryCount = candidate.policyRetryCount + 1;
        const nextSessionId = deterministicLandingSessionId(
          'POLICY_GATE',
          candidate.id,
          nextRetryCount,
          candidate.state === 'JUDGING'
            ? `judging${judgingRoundTag(candidate.planAmendCount)}`
            : candidate.state.toLowerCase(),
        );
        await tx.projectLandingCandidate.update({
          where: { id: candidate.id },
          data: {
            policyRetryCount: nextRetryCount,
            policySessionId: nextSessionId,
          },
          select: { id: true },
        });
        return {
          action: 'RETRIED' as const,
          ownerId: candidate.ownerId,
          projectId: candidate.projectId,
          candidateId: candidate.id,
          landingId: candidate.landingId,
          state: candidate.state as 'PLANNING' | 'JUDGING',
          policyRetryCount: nextRetryCount,
          nextPolicySessionId: nextSessionId,
          openItemId: null,
        };
      }

      const now = new Date();
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: {
          state: 'FAILED',
          failureCode: 'GATE_SESSION_FAILED',
          settledAt: now,
        },
        select: { id: true },
      });
      await followCandidateInTx(tx, candidate.id, now);
      const openItemId = await this.openCandidateExceptionItemInTx(tx, {
        ownerId: candidate.ownerId,
        projectId: candidate.projectId,
        candidateId: candidate.id,
        kind: 'INTEGRATION_ERROR',
        failureCode: 'GATE_SESSION_FAILED',
        title: `Policy Gate failed during ${candidate.state}`,
        detail: `POLICY_GATE session failed twice during ${candidate.state} (${reason}).`,
        now,
      });
      return {
        action: 'GATE_SESSION_FAILED' as const,
        ownerId: candidate.ownerId,
        projectId: candidate.projectId,
        candidateId: candidate.id,
        landingId: candidate.landingId,
        state: 'FAILED' as const,
        policyRetryCount: candidate.policyRetryCount,
        nextPolicySessionId: null,
        openItemId,
      };
    }, loggedRetry(this.logger, 'policyGate.handleSessionEnded'));

    if (!committed) return { handled: false };

    if (committed.action === 'RETRIED' && committed.nextPolicySessionId) {
      const retrySessionId = committed.nextPolicySessionId;
      const retryState = committed.state;
      const spawned = retryState === 'PLANNING'
        ? this.spawnPolicyGateForPlanning(committed.ownerId, committed.candidateId, retrySessionId)
        : this.launchPolicyGateForJudging(committed.ownerId, committed.candidateId, retrySessionId);
      const spawnFailure = await spawned.then(
        () => null,
        (error) => this.failCandidateOnGateSpawnError({
          ownerId: committed.ownerId,
          candidateId: committed.candidateId,
          state: retryState,
          policySessionId: retrySessionId,
          error,
        }),
      );
      if (spawnFailure?.failed) {
        return {
          handled: true,
          action: 'GATE_SESSION_FAILED',
          candidateId: committed.candidateId,
          candidateState: 'FAILED',
          policyRetryCount: committed.policyRetryCount,
          nextPolicySessionId: retrySessionId,
          openItemId: spawnFailure.openItemId,
        };
      }
    } else if (committed.action === 'GATE_SESSION_FAILED') {
      await settleCandidateLanding(this.prisma, committed.landingId);
      if (committed.openItemId) {
        await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
      }
    }

    return {
      handled: true,
      action: committed.action,
      candidateId: committed.candidateId,
      candidateState: committed.state,
      policyRetryCount: committed.policyRetryCount,
      nextPolicySessionId: committed.nextPolicySessionId,
      openItemId: committed.openItemId,
    };
  }

  /**
   * Fail a candidate whose `POLICY_GATE` session could not be started — for example a prompt the
   * session layer refuses — instead of leaving it in `PLANNING` / `JUDGING` behind a session that
   * does not exist: `FAILED (GATE_SESSION_FAILED)` with an exception item carrying the error, and
   * the `ProjectLanding` settled on the post-commit edge. A candidate that has meanwhile left
   * `state` (or moved to another `policySessionId`) is left alone.
   */
  async failCandidateOnGateSpawnError(input: {
    ownerId: string;
    candidateId: string;
    state: 'PLANNING' | 'JUDGING';
    policySessionId?: string;
    error: unknown;
  }): Promise<{ failed: boolean; openItemId: string | null }> {
    const detail = describePolicyGateSpawnFailure(input.state, input.error);
    this.logger.warn(`candidate ${input.candidateId}: ${detail}`);
    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        landingId: string;
        state: string;
        policySessionId: string | null;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "landing_id" AS "landingId",
               "state", "policy_session_id" AS "policySessionId"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate || candidate.state !== input.state) return null;
      if (input.policySessionId !== undefined && candidate.policySessionId !== input.policySessionId) return null;

      const now = new Date();
      await tx.projectLandingCandidate.update({
        where: { id: candidate.id },
        data: { state: 'FAILED', failureCode: 'GATE_SESSION_FAILED', settledAt: now },
        select: { id: true },
      });
      await followCandidateInTx(tx, candidate.id, now);
      const openItemId = await this.openCandidateExceptionItemInTx(tx, {
        ownerId: candidate.ownerId,
        projectId: candidate.projectId,
        candidateId: candidate.id,
        kind: 'INTEGRATION_ERROR',
        failureCode: 'GATE_SESSION_FAILED',
        title: `Policy Gate could not start its ${input.state} session`,
        detail,
        now,
      });
      return { landingId: candidate.landingId, openItemId };
    }, loggedRetry(this.logger, 'policyGate.failCandidateOnGateSpawnError'));

    if (!committed) return { failed: false, openItemId: null };
    await settleCandidateLanding(this.prisma, committed.landingId);
    if (committed.openItemId) {
      await this.openItems?.deliverForItems([committed.openItemId]).catch(() => undefined);
    }
    return { failed: true, openItemId: committed.openItemId };
  }

  // ── Internal helpers ───────────────────────────────────────────────────────────────────────────

  private async loadPersistedPrepareDiff(
    landingId: string,
  ): Promise<{ changedPaths: string[]; diffStat?: string; diffExcerpt?: string } | null> {
    const rows = await this.prisma.$queryRaw<Array<{ data: Prisma.JsonValue }>>`
      SELECT e."data"
        FROM "project_integration_job_event" e
        JOIN "project_integration_job" j ON j."id" = e."job_id"
       WHERE j."landing_id" = ${landingId}::uuid
         AND j."kind" = 'PREPARE_CANDIDATE'
         AND e."key" = 'prepare-diff'
       ORDER BY e."seq" DESC
       LIMIT 1`;
    const data = rows[0]?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const rec = data as Record<string, unknown>;
    const changedPaths = Array.isArray(rec.changedPaths)
      ? rec.changedPaths
          .filter((p): p is string => typeof p === 'string')
          .map((p) => p.trim().replace(/^\.?\//u, ''))
          .filter(Boolean)
      : [];
    const diffStat = typeof rec.diffStat === 'string' && rec.diffStat.trim() ? rec.diffStat : undefined;
    const diffExcerpt = typeof rec.diffExcerpt === 'string' && rec.diffExcerpt.trim() ? rec.diffExcerpt : undefined;
    if (changedPaths.length === 0 && !diffStat && !diffExcerpt) return null;
    return {
      changedPaths,
      ...(diffStat ? { diffStat } : {}),
      ...(diffExcerpt ? { diffExcerpt } : {}),
    };
  }

  private async loadFallbackSessionChangedPaths(
    ownerId: string,
    sourceTaskIds: readonly string[],
    deliveredSessionIds: readonly string[],
  ): Promise<string[]> {
    const orFilters: Prisma.SessionWhereInput[] = [];
    if (sourceTaskIds.length > 0) {
      orFilters.push({ taskId: { in: [...sourceTaskIds] } });
    }
    if (deliveredSessionIds.length > 0) {
      orFilters.push({ id: { in: [...new Set(deliveredSessionIds)] } });
    }
    if (orFilters.length === 0) return [];
    const sessions = await this.prisma.session.findMany({
      where: {
        ownerId,
        deletedAt: null,
        OR: orFilters,
      },
      select: { changedFiles: true },
    });
    const paths: string[] = [];
    for (const s of sessions) {
      if (!Array.isArray(s.changedFiles)) continue;
      for (const entry of s.changedFiles) {
        const rawPath = typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object' && !Array.isArray(entry) && typeof (entry as { path?: unknown }).path === 'string'
            ? (entry as { path: string }).path
            : '';
        const norm = rawPath.trim().replace(/^\.?\//u, '');
        if (norm) paths.push(norm);
      }
    }
    return paths;
  }

  private async launchStageInTx(
    tx: Prisma.TransactionClient,
    input: {
      candidate: {
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        landingId: string;
        upstreamRef: string;
        candidateCommitSha: string;
        candidateTreeSha: string;
        candidateRef: string;
      };
      steps: ReadonlyArray<{
        id: string;
        stageIndex: number;
        kind: 'SHELL' | 'AGENT_CHECK';
        name: string;
        spec: ShellInspectionStep | AgentInspectionStep;
      }>;
      now: Date;
    },
  ): Promise<{
    shellJobIds: string[];
    verifierLaunches: PendingVerifierLaunch[];
    wakeRunnerId: string | null;
  }> {
    const shellJobIds: string[] = [];
    const verifierLaunches: PendingVerifierLaunch[] = [];
    const project = await tx.project.findFirst({
      where: { id: input.candidate.projectId, ownerId: input.candidate.ownerId },
      select: {
        coordinatorSessionId: true,
        coordinatorWorkspaceId: true,
      },
    });
    const host = await candidateHostSession(tx, {
      coordinatorSessionId: project?.coordinatorSessionId, landingId: input.candidate.landingId,
    });

    for (const step of input.steps) {
      if (step.kind === 'SHELL') {
        const jobId = randomUUID();
        await tx.projectIntegrationJob.create({
          data: {
            id: jobId,
            projectId: input.candidate.projectId,
            ownerId: input.candidate.ownerId,
            codebaseId: input.candidate.codebaseId,
            kind: 'LANDING_STEP_SHELL',
            generation: 1,
            sessionId: host.sessionId,
            landingId: input.candidate.landingId,
            serialKey: candidateStepSerialKey(input.candidate.id, step.id),
            targetRef: input.candidate.upstreamRef,
            upstreamRef: input.candidate.upstreamRef,
            sourceRef: input.candidate.candidateRef,
            sourceSha: input.candidate.candidateCommitSha,
            testedSha: input.candidate.candidateCommitSha,
            testedTreeSha: input.candidate.candidateTreeSha,
            state: 'QUEUED',
            idempotencyKey: `ij:v1:LANDING_STEP_SHELL:${step.id}:1`,
          },
          select: { id: true },
        });
        await tx.projectLandingPlanStep.update({
          where: { id: step.id },
          data: {
            status: 'RUNNING',
            integrationJobId: jobId,
            startedAt: input.now,
          },
          select: { id: true },
        });
        shellJobIds.push(jobId);
      } else {
        const plannedSessionId = deterministicLandingSessionId('LANDING_VERIFIER', step.id, 0);
        await tx.projectLandingPlanStep.update({
          where: { id: step.id },
          data: {
            status: 'RUNNING',
            verifierSessionId: plannedSessionId,
            startedAt: input.now,
          },
          select: { id: true },
        });
        verifierLaunches.push({
          stepId: step.id,
          plannedSessionId,
          retryCount: 0,
          spec: step.spec as AgentInspectionStep,
        });
      }
    }

    return { shellJobIds, verifierLaunches, wakeRunnerId: host.wakeRunnerId };
  }

  private async spawnPlannedVerifiersPostCommit(input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    codebaseId: string;
    candidateCommitSha: string;
    candidateTreeSha: string;
    launches: readonly PendingVerifierLaunch[];
  }): Promise<void> {
    if (!this.sessions || input.launches.length === 0) return;
    const [project, codebase] = await Promise.all([
      this.prisma.project.findFirst({
        where: { id: input.projectId, ownerId: input.ownerId },
        select: { coordinatorWorkspaceId: true },
      }),
      this.prisma.projectCodebase.findUnique({
        where: { id: input.codebaseId },
        select: {
          id: true,
          canonicalRepoUrl: true,
          rootCommitSha: true,
          remoteName: true,
          upstreamRef: true,
          integrationRef: true,
          configRevision: true,
          refAuthority: true,
          authorityRunnerId: true,
        },
      }),
    ]);
    if (!project?.coordinatorWorkspaceId || !codebase) {
      const reason = !project?.coordinatorWorkspaceId
        ? 'project coordinator workspace is not configured'
        : `project codebase ${input.codebaseId} was not found`;
      this.logger.warn(
        `failing ${input.launches.length} planned LANDING_VERIFIER step(s) for candidate ${input.candidateId}: ${reason}`,
      );
      await this.failVerifierStepOnSpawnError(
        input.ownerId,
        input.candidateId,
        input.launches.map((l) => l.stepId),
        reason,
      );
      return;
    }
    const cbInput: SourceCodebaseInput = {
      id: codebase.id,
      canonicalRepoUrl: codebase.canonicalRepoUrl,
      rootCommitSha: codebase.rootCommitSha,
      remoteName: codebase.remoteName,
      upstreamRef: codebase.upstreamRef,
      integrationRef: codebase.integrationRef,
      configRevision: codebase.configRevision,
      refAuthority: codebase.refAuthority as SourceCodebaseInput['refAuthority'],
      authorityRunnerId: codebase.authorityRunnerId,
    };

    for (const launch of input.launches) {
      const spawnInput: SpawnVerifierInput = {
        ownerId: input.ownerId,
        projectId: input.projectId,
        candidateId: input.candidateId,
        candidateCommitSha: input.candidateCommitSha,
        candidateTreeSha: input.candidateTreeSha,
        stepId: launch.stepId,
        plannedSessionId: launch.plannedSessionId,
        retryCount: launch.retryCount,
        spec: launch.spec,
        codebase: cbInput,
        workspaceId: project.coordinatorWorkspaceId,
      };
      try {
        await this.verifiers.spawnVerifierSession(spawnInput);
      } catch (error) {
        const message = (error as Error)?.message ?? String(error);
        this.logger.warn(
          `failed to spawn LANDING_VERIFIER session ${launch.plannedSessionId} for step ${launch.stepId}: ${message}`,
        );
        await this.failVerifierStepOnSpawnError(
          input.ownerId,
          input.candidateId,
          [launch.stepId],
          message,
        );
      }
    }
  }

  private async failVerifierStepOnSpawnError(
    ownerId: string,
    candidateId: string,
    stepIds: readonly string[],
    reason: string,
  ): Promise<void> {
    if (stepIds.length === 0) return;
    const summary = `Failed to spawn verifier session: ${reason}`.slice(0, 500);
    const committedStageIndices = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{ id: string; state: string }>>`
        SELECT "id", "state"
          FROM "project_landing_candidate"
         WHERE "id" = ${candidateId}::uuid
           AND "owner_id" = ${ownerId}::uuid
           FOR UPDATE`;
      if (!candidate || candidate.state !== 'VERIFYING') return [] as number[];

      const lockedSteps = await tx.$queryRaw<Array<{ id: string; stageIndex: number; status: string; finishedAt: Date | null }>>`
        SELECT "id", "stage_index" AS "stageIndex", "status", "finished_at" AS "finishedAt"
          FROM "project_landing_plan_step"
         WHERE "candidate_id" = ${candidateId}::uuid
           AND "owner_id" = ${ownerId}::uuid
           AND "id" = ANY(${[...stepIds]}::uuid[])
         ORDER BY "stage_index" ASC, "id" ASC
           FOR UPDATE`;
      const targetSteps = lockedSteps.filter(
        (s) => s.status === 'RUNNING' || (s.status === 'INCONCLUSIVE' && s.finishedAt === null),
      );
      if (targetSteps.length === 0) return [] as number[];

      const now = new Date();
      await tx.projectLandingPlanStep.updateMany({
        where: { id: { in: targetSteps.map((s) => s.id) } },
        data: { status: 'FAILED', summary, finishedAt: now },
      });
      return [...new Set(targetSteps.map((s) => s.stageIndex))];
    }, loggedRetry(this.logger, 'policyGate.failVerifierStepOnSpawnError'));

    for (const stageIndex of committedStageIndices) {
      await this.advanceAfterStepFinished(ownerId, candidateId, stageIndex);
    }
  }

  private async spawnPolicyGateSession(input: {
    ownerId: string;
    requestedById?: string;
    workspaceId: string;
    plannedSessionId: string;
    title: string;
    prompt: string;
    modelSeed: Awaited<ReturnType<typeof resolvePolicyGateModelSeed>>;
    codebase: SourceCodebaseInput;
    candidateId: string;
    candidateCommitSha: string;
  }): Promise<{ sessionId: string; replayed: boolean; modelSource: string }> {
    if (!this.sessions) {
      throw new ConflictException('SessionsService is unavailable; cannot spawn POLICY_GATE session');
    }
    try {
      const created = await this.sessions.create(
        input.ownerId,
        {
          workspaceId: input.workspaceId,
          title: input.title,
          prompt: input.prompt,
          permissionMode: PermissionMode.AUTO,
          ...(input.modelSeed.provider ? { provider: input.modelSeed.provider } : {}),
          ...(input.modelSeed.model ? { model: input.modelSeed.model } : {}),
        },
        {
          id: input.plannedSessionId,
          requestedById: input.requestedById,
          dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
          runSource: SessionRunSource.PROJECT_COORDINATOR,
          promptByOrbit: true,
          openedBy: 'POLICY_GATE',
          ...(input.modelSeed.anchor ? { anchor: async () => input.modelSeed.anchor } : {}),
          candidateCommit: {
            codebase: input.codebase,
            candidateId: input.candidateId,
            candidateCommitSha: input.candidateCommitSha,
          },
        },
      );
      return { sessionId: created.id, replayed: false, modelSource: input.modelSeed.source };
    } catch (error) {
      const existing = await this.prisma.session.findFirst({
        where: {
          id: input.plannedSessionId,
          ownerId: input.ownerId,
          openedBy: 'POLICY_GATE',
          deletedAt: null,
        },
        select: { id: true },
      });
      if (existing) {
        return { sessionId: existing.id, replayed: true, modelSource: input.modelSeed.source };
      }
      throw error;
    }
  }

  private async loadCatchUpAncestorIdsInTx(
    tx: Prisma.TransactionClient,
    ownerId: string,
    catchUpFromId: string,
  ): Promise<Set<string>> {
    const visited = new Set<string>();
    let cursor: string | null = catchUpFromId;
    for (let depth = 0; depth < MAX_TOTAL_CATCH_UP_LINEAGE && cursor; depth += 1) {
      if (visited.has(cursor)) break;
      const row: { id: string; catchUpFromId: string | null } | null =
        await tx.projectLandingCandidate.findFirst({
          where: { id: cursor, ownerId },
          select: { id: true, catchUpFromId: true },
        });
      if (!row) break;
      visited.add(row.id);
      cursor = row.catchUpFromId;
    }
    return visited;
  }

  /**
   * How a candidate signed PASS lands with no owner press: under an AUTOMATIC policy, or (D3 / M7, §7.4)
   * as a Smart Catch-Up child inheriting its chain's owner approval. The child inherits ONLY if the parent
   * chain was owner-approved, riskLevel did not increase, requiresOwnerReview is unset and policyRevision is
   * unchanged. Null when the owner has to approve it, or the tree or policy revision no longer matches.
   *
   * `LandingCandidateService.promoteQueue` asks again when a queued PASS's turn comes: any other answer than
   * the one it was queued with, null included, lands nothing.
   */
  async passLandingModeInTx(
    tx: Prisma.TransactionClient,
    candidate: {
      ownerId: string;
      policyRevision: number;
      candidateTreeSha: string | null;
      candidatePatchDigest?: string | null;
      gateVerdict?: string | null;
      needsOwnerReason?: string | null;
      catchUpFromId: string | null;
      catchUpAttempt: number;
    },
    policy: { authority: string; policyRevision: number; confirmedAt: Date | null } | null,
    plan: { candidateTreeSha: string; riskLevel: string; requiresOwnerNote: string | null } | null,
    effective?: { gateVerdict?: string | null; needsOwnerReason?: string | null },
  ): Promise<PassLandingMode | null> {
    if (
      policy === null
      || plan === null
      || candidate.candidateTreeSha === null
      || plan.candidateTreeSha !== candidate.candidateTreeSha
    ) {
      return null;
    }
    const verdict = effective?.gateVerdict !== undefined ? effective.gateVerdict : (candidate.gateVerdict ?? 'PASS');
    const reason = effective?.needsOwnerReason !== undefined ? effective.needsOwnerReason : (candidate.needsOwnerReason ?? null);
    if (verdict === 'PASS' && policy.authority === 'AUTOMATIC') {
      return policy.confirmedAt !== null
        && policy.policyRevision === candidate.policyRevision
        && plan.requiresOwnerNote == null
        ? { kind: 'AUTOMATIC' }
        : null;
    }
    const allowNeedsOwnerJudgment = verdict === 'NEEDS_OWNER' && reason === 'OWNER_JUDGMENT';
    if (verdict !== 'PASS' && !allowNeedsOwnerJudgment) return null;
    if (candidate.catchUpFromId === null || candidate.catchUpAttempt <= 0) {
      return null;
    }
    const approvedAncestors = await this.loadApprovedCatchUpAncestorsInTx(
      tx,
      candidate.ownerId,
      candidate.catchUpFromId,
    );
    return canInheritOwnerApprovalForCatchUp({
      policy,
      childPolicyRevision: candidate.policyRevision,
      childPatchDigest: candidate.candidatePatchDigest ?? null,
      childVerdict: verdict,
      childNeedsOwnerReason: reason,
      childPlan: { riskLevel: plan.riskLevel, requiresOwnerNote: plan.requiresOwnerNote },
      approvedAncestors,
    })
      ? {
          kind: 'INHERITED_OWNER_APPROVAL',
          approvedAncestors,
          childRiskLevel: plan.riskLevel,
          ...(allowNeedsOwnerJudgment ? { allowNeedsOwnerJudgment: true } : {}),
        }
      : null;
  }

  private async loadApprovedCatchUpAncestorsInTx(
    tx: Prisma.TransactionClient,
    ownerId: string,
    catchUpFromId: string,
  ): Promise<ApprovedCatchUpAncestor[]> {
    const ancestors: ApprovedCatchUpAncestor[] = [];
    const seen = new Set<string>();
    let cursor: string | null = catchUpFromId;
    for (let depth = 0; depth < MAX_TOTAL_CATCH_UP_LINEAGE && cursor; depth += 1) {
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const row: {
        id: string;
        state: string;
        gateVerdict: string | null;
        needsOwnerReason: string | null;
        policyRevision: number;
        catchUpFromId: string | null;
        fastCarried: boolean;
        queuedBy: string | null;
        approvedPatchDigest: string | null;
        approvedPolicyRevision: number | null;
        approvedRiskLevel: string | null;
        approvedAt: Date | null;
        approvedByUserId: string | null;
        approvedGateVerdict: string | null;
        approvedNeedsOwnerReason: string | null;
      } | null = await tx.projectLandingCandidate.findFirst({
        where: { id: cursor, ownerId },
        select: {
          id: true,
          state: true,
          gateVerdict: true,
          needsOwnerReason: true,
          policyRevision: true,
          catchUpFromId: true,
          fastCarried: true,
          queuedBy: true,
          approvedPatchDigest: true,
          approvedPolicyRevision: true,
          approvedRiskLevel: true,
          approvedAt: true,
          approvedByUserId: true,
          approvedGateVerdict: true,
          approvedNeedsOwnerReason: true,
        },
      });
      if (!row) break;
      const plan = await tx.projectLandingPlan.findUnique({
        where: { candidateId: row.id },
        select: { riskLevel: true },
      });
      const verdictEligible =
        row.gateVerdict === 'PASS'
        || (row.gateVerdict === 'NEEDS_OWNER' && row.needsOwnerReason === 'OWNER_JUDGMENT');
      const ownerApproved =
        row.state === 'SUPERSEDED'
        && verdictEligible
        && row.approvedAt !== null
        && row.approvedPatchDigest !== null
        && row.needsOwnerReason !== 'PROMPT_INJECTION'
        && row.approvedNeedsOwnerReason !== 'PROMPT_INJECTION';
      ancestors.push({
        policyRevision: row.policyRevision,
        approvedPolicyRevision: row.approvedPolicyRevision,
        approvedPatchDigest: row.approvedPatchDigest,
        riskLevel: plan?.riskLevel ?? null,
        approvedRiskLevel: row.approvedRiskLevel,
        approvedAt: row.approvedAt,
        approvedByUserId: row.approvedByUserId,
        approvedGateVerdict: row.approvedGateVerdict,
        approvedNeedsOwnerReason: row.approvedNeedsOwnerReason,
        needsOwnerReason: row.needsOwnerReason,
        ownerApproved,
      });
      // Stop walking once we reach the directly owner-approved ancestor so a fresh explicit /approve
      // sets a clean approval ceiling unaffected by older pre-approval hops.
      if (ownerApproved && row.queuedBy === 'OWNER' && !row.fastCarried) break;
      cursor = row.catchUpFromId;
    }
    return ancestors;
  }

  private async loadPriorReceiptsAndCatchUp(input: {
    ownerId: string;
    projectId: string;
    excludeCandidateId: string;
    catchUpFromId: string | null;
    catchUpAttempt: number;
    newBaseSha: string | null;
    overrideDeltas?: ReadonlyArray<Partial<PolicyGateTransitiveDelta> & { originalReceiptBaseSha: string }>;
  }): Promise<{
    priorReceipts: PolicyGatePriorReceipt[];
    catchUp: PolicyGateCatchUpContext | null;
  }> {
    const ancestorIds: string[] = [];
    let parentBaseSha: string | null = null;
    let parentRiskLevel: LandingPlanRiskLevel | null = null;
    let parentOwnerApproved = false;

    if (input.catchUpFromId && input.catchUpAttempt > 0) {
      const seen = new Set<string>();
      let cursor: string | null = input.catchUpFromId;
      for (let depth = 0; depth < MAX_TOTAL_CATCH_UP_LINEAGE && cursor; depth += 1) {
        if (seen.has(cursor)) break;
        seen.add(cursor);
        const row: {
          id: string;
          landingId: string;
          baseSha: string | null;
          state: string;
          gateVerdict: string | null;
          needsOwnerReason: string | null;
          approvedAt: Date | null;
          catchUpFromId: string | null;
        } | null = await this.prisma.projectLandingCandidate.findFirst({
          where: { id: cursor, ownerId: input.ownerId },
          select: {
            id: true,
            landingId: true,
            baseSha: true,
            state: true,
            gateVerdict: true,
            needsOwnerReason: true,
            approvedAt: true,
            catchUpFromId: true,
          },
        });
        if (!row) break;
        ancestorIds.push(row.id);
        if (depth === 0) {
          parentBaseSha = row.baseSha;
          const [parentPlan, approvedRows] = await Promise.all([
            this.prisma.projectLandingPlan.findUnique({
              where: { candidateId: row.id },
              select: { riskLevel: true },
            }),
            this.prisma.$queryRaw<Array<{ id: string }>>`
              SELECT e."id"
                FROM "project_integration_job_event" e
                JOIN "project_integration_job" j ON j."id" = e."job_id"
               WHERE j."landing_id" = ${row.landingId}::uuid
                 AND j."kind" = 'LAND_CANDIDATE'
                 AND e."key" = 'owner-approved'
                 AND e."actor_type" = 'OWNER'
               LIMIT 1`,
          ]);
          parentRiskLevel = (parentPlan?.riskLevel as LandingPlanRiskLevel | null) ?? null;
          parentOwnerApproved =
            row.state === 'SUPERSEDED'
            && (row.gateVerdict === 'PASS' || (row.gateVerdict === 'NEEDS_OWNER' && row.needsOwnerReason === 'OWNER_JUDGMENT'))
            && (row.approvedAt !== null || approvedRows.length > 0);
        }
        cursor = row.catchUpFromId;
      }
    }

    const ancestorSet = new Set(ancestorIds);
    const parentGreenReceipts: PolicyGatePriorReceipt[] = [];
    const seenStepIds = new Set<string>();

    // For Smart Catch-Up children (D3): walk the immediate parent's green steps (PASSED + REUSED + FAST_CARRIED)
    // and resolve every step that cites a receipt back to that original platform-executed PASSED receipt and true
    // `originalReceiptBaseSha` (preventing drift across cycles 1 -> 2 -> 3).
    if (input.catchUpFromId && ancestorIds.length > 0) {
      const parentSteps = await this.prisma.$queryRaw<Array<{
        stepId: string;
        name: string;
        kind: string;
        status: string;
        candidateTreeSha: string;
        baseSha: string | null;
        reusedStepId: string | null;
        originalReceiptBaseSha: string | null;
        spec: Prisma.JsonValue;
        summary: string | null;
      }>>`
        SELECT s."id" AS "stepId", s."name", s."kind", s."status",
               p."candidate_tree_sha" AS "candidateTreeSha",
               c."base_sha" AS "baseSha",
               s."reused_step_id" AS "reusedStepId",
               s."original_receipt_base_sha" AS "originalReceiptBaseSha",
               s."spec", s."summary"
          FROM "project_landing_plan_step" s
          JOIN "project_landing_plan" p ON p."id" = s."plan_id"
          JOIN "project_landing_candidate" c ON c."id" = s."candidate_id"
         WHERE s."owner_id" = ${input.ownerId}::uuid
           AND s."candidate_id" = ${input.catchUpFromId}::uuid
           AND s."status" IN ('PASSED', 'REUSED', 'FAST_CARRIED')
         ORDER BY s."stage_index" ASC, s."id" ASC`;

      const underlyingIds = [...new Set(
        parentSteps
          .filter((s) => s.status !== 'PASSED' && s.reusedStepId)
          .map((s) => s.reusedStepId!),
      )];
      const underlyingById = new Map<string, {
        stepId: string;
        name: string;
        kind: string;
        status: string;
        candidateTreeSha: string;
        baseSha: string | null;
        spec: Prisma.JsonValue;
        summary: string | null;
      }>();
      if (underlyingIds.length > 0) {
        const origRows = await this.prisma.$queryRaw<Array<{
          stepId: string;
          name: string;
          kind: string;
          status: string;
          candidateTreeSha: string;
          baseSha: string | null;
          spec: Prisma.JsonValue;
          summary: string | null;
        }>>`
          SELECT s."id" AS "stepId", s."name", s."kind", s."status",
                 p."candidate_tree_sha" AS "candidateTreeSha",
                 c."base_sha" AS "baseSha",
                 s."spec", s."summary"
            FROM "project_landing_plan_step" s
            JOIN "project_landing_plan" p ON p."id" = s."plan_id"
            JOIN "project_landing_candidate" c ON c."id" = s."candidate_id"
           WHERE s."id" = ANY(${underlyingIds}::uuid[])
             AND s."owner_id" = ${input.ownerId}::uuid
             AND s."status" = 'PASSED'`;
        for (const r of origRows) underlyingById.set(r.stepId, r);
      }

      for (const s of parentSteps) {
        const resolved = s.status !== 'PASSED' && s.reusedStepId
          ? underlyingById.get(s.reusedStepId)
          : {
              stepId: s.stepId,
              name: s.name,
              kind: s.kind,
              status: s.status,
              candidateTreeSha: s.candidateTreeSha,
              baseSha: s.baseSha,
              spec: s.spec,
              summary: s.summary,
            };
        if (!resolved || seenStepIds.has(resolved.stepId)) continue;
        seenStepIds.add(resolved.stepId);
        const origBase = resolved.baseSha ?? s.originalReceiptBaseSha ?? null;
        const range = origBase && input.newBaseSha ? `${origBase}..${input.newBaseSha}` : null;
        parentGreenReceipts.push({
          stepId: resolved.stepId,
          name: resolved.name,
          kind: resolved.kind as 'SHELL' | 'AGENT_CHECK',
          status: resolved.status,
          candidateTreeSha: resolved.candidateTreeSha,
          originalReceiptBaseSha: origBase,
          ...(resolved.kind === 'SHELL' && resolved.spec && typeof resolved.spec === 'object' && 'command' in resolved.spec
            ? { command: String((resolved.spec as { command?: unknown }).command ?? '') }
            : {}),
          summary: resolved.summary,
          fromParentChain: true,
          transitiveDiffRange: range,
          transitiveDiffCommand: range ? `git diff ${range}` : null,
        });
      }
    }

    const otherRows = await this.prisma.$queryRaw<Array<{
      stepId: string;
      name: string;
      kind: string;
      status: string;
      candidateTreeSha: string;
      baseSha: string | null;
      spec: Prisma.JsonValue;
      summary: string | null;
      candidateId: string;
    }>>`
      SELECT s."id" AS "stepId", s."name", s."kind", s."status",
             p."candidate_tree_sha" AS "candidateTreeSha",
             c."base_sha" AS "baseSha",
             s."spec", s."summary", s."candidate_id" AS "candidateId"
        FROM "project_landing_plan_step" s
        JOIN "project_landing_plan" p ON p."id" = s."plan_id"
        JOIN "project_landing_candidate" c ON c."id" = s."candidate_id"
       WHERE s."owner_id" = ${input.ownerId}::uuid
         AND c."project_id" = ${input.projectId}::uuid
         AND s."candidate_id" <> ${input.excludeCandidateId}::uuid
         AND s."status" = 'PASSED'
       ORDER BY (CASE WHEN s."candidate_id" = ${input.catchUpFromId ?? '00000000-0000-0000-0000-000000000000'}::uuid THEN 0 ELSE 1 END),
                s."finished_at" DESC NULLS LAST,
                s."id" ASC
       LIMIT 30`;

    const priorReceipts: PolicyGatePriorReceipt[] = [...parentGreenReceipts];
    for (const r of otherRows) {
      if (seenStepIds.has(r.stepId)) continue;
      seenStepIds.add(r.stepId);
      const fromParentChain = ancestorSet.has(r.candidateId);
      const range = fromParentChain && r.baseSha && input.newBaseSha ? `${r.baseSha}..${input.newBaseSha}` : null;
      priorReceipts.push({
        stepId: r.stepId,
        name: r.name,
        kind: r.kind as 'SHELL' | 'AGENT_CHECK',
        status: r.status,
        candidateTreeSha: r.candidateTreeSha,
        originalReceiptBaseSha: r.baseSha,
        ...(r.kind === 'SHELL' && r.spec && typeof r.spec === 'object' && 'command' in r.spec
          ? { command: String((r.spec as { command?: unknown }).command ?? '') }
          : {}),
        summary: r.summary,
        fromParentChain,
        transitiveDiffRange: range,
        transitiveDiffCommand: range ? `git diff ${range}` : null,
      });
    }

    let catchUp: PolicyGateCatchUpContext | null = null;
    if (input.catchUpFromId && input.catchUpAttempt > 0) {
      const overrideByBase = new Map(
        (input.overrideDeltas ?? []).map((d) => [d.originalReceiptBaseSha.toLowerCase(), d]),
      );
      const uniqueOrigBases = [...new Set(
        priorReceipts
          .filter((r) => r.fromParentChain && r.originalReceiptBaseSha)
          .map((r) => r.originalReceiptBaseSha!.toLowerCase()),
      )];
      if (uniqueOrigBases.length === 0 && parentBaseSha) {
        uniqueOrigBases.push(parentBaseSha.toLowerCase());
      }
      const transitiveDeltas: PolicyGateTransitiveDelta[] = [];
      if (input.newBaseSha) {
        for (const origBase of uniqueOrigBases) {
          const supplied = overrideByBase.get(origBase);
          transitiveDeltas.push({
            originalReceiptBaseSha: origBase,
            newBaseSha: input.newBaseSha,
            gitDiffCommand: `git diff ${origBase}..${input.newBaseSha}`,
            ...(supplied?.changedPaths ? { changedPaths: supplied.changedPaths } : {}),
            ...(supplied?.diffNameStatus ? { diffNameStatus: supplied.diffNameStatus } : {}),
            ...(supplied?.diffStat ? { diffStat: supplied.diffStat } : {}),
            ...(supplied?.diffText ? { diffText: supplied.diffText } : {}),
          });
        }
      }
      catchUp = {
        catchUpFromId: input.catchUpFromId,
        catchUpAttempt: input.catchUpAttempt,
        maxCatchUpAttempts: MAX_TOTAL_CATCH_UP_LINEAGE,
        parentBaseSha,
        newBaseSha: input.newBaseSha,
        parentRiskLevel,
        parentOwnerApproved,
        transitiveDeltas,
      };
    }

    return { priorReceipts, catchUp };
  }

  private async buildStepJudgingReceipts(
    steps: ReadonlyArray<{
      id: string;
      stageIndex: number;
      kind: string;
      name: string;
      status: string;
      fromHardGuardrail: boolean;
      integrationJobId: string | null;
      reusedStepId: string | null;
      exitCode: number | null;
      summary: string | null;
      evidenceFileIds: Prisma.JsonValue;
      baselineOutcome?: string | null;
      baselineExitCode?: number | null;
      amendedByStepId?: string | null;
    }>,
    baseSha?: string | null,
  ): Promise<StepJudgingReceipt[]> {
    const jobIds = steps.map((s) => s.integrationJobId).filter((id): id is string => Boolean(id));
    const jobs = jobIds.length > 0
      ? await this.prisma.projectIntegrationJob.findMany({
          where: { id: { in: jobIds } },
          select: { id: true, errorCode: true, checks: true },
        })
      : [];
    const jobById = new Map(jobs.map((j) => [j.id, j]));

    const logs = jobIds.length > 0
      ? await this.prisma.projectIntegrationJobLog.findMany({
          where: { jobId: { in: jobIds } },
          orderBy: [{ jobId: 'asc' }, { seq: 'desc' }],
          take: Math.min(jobIds.length * 4, 80),
          select: { jobId: true, seq: true, text: true },
        })
      : [];
    const logTailByJob = new Map<string, string>();
    for (const jobId of jobIds) {
      const chunks = logs.filter((l) => l.jobId === jobId).sort((a, b) => a.seq - b.seq);
      if (chunks.length > 0) {
        logTailByJob.set(jobId, chunks.map((c) => c.text).join('').slice(-4_000));
      }
    }

    return steps.map((s) => {
      const job = s.integrationJobId ? jobById.get(s.integrationJobId) : undefined;
      const checks = Array.isArray(job?.checks) ? (job!.checks as Array<{ outputTail?: unknown }>) : [];
      const checkTail = checks
        .map((c) => (typeof c?.outputTail === 'string' ? c.outputTail : ''))
        .filter(Boolean)
        .join('\n')
        .slice(-4_000);
      const outputTail = checkTail || (s.integrationJobId ? (logTailByJob.get(s.integrationJobId) ?? null) : null);
      const checkMutatedTree =
        job?.errorCode === 'CHECK_MUTATED_TREE'
        || (s.summary?.includes('CHECK_MUTATED_TREE') ?? false);
      const evidenceFileIds = Array.isArray(s.evidenceFileIds)
        ? s.evidenceFileIds.filter((id): id is string => typeof id === 'string')
        : [];
      return {
        stepId: s.id,
        stageIndex: s.stageIndex,
        kind: s.kind,
        name: s.name,
        status: s.status,
        fromHardGuardrail: s.fromHardGuardrail,
        exitCode: s.exitCode,
        checkMutatedTree,
        outputTail,
        summary: s.summary,
        evidenceFileIds,
        reusedStepId: s.reusedStepId,
        ...(s.status === 'AMENDED' ? { amendedByStepId: s.amendedByStepId ?? null } : {}),
        ...(s.baselineOutcome
          ? {
              baseline: {
                outcome: s.baselineOutcome,
                baseSha7: baseSha ? baseSha.slice(0, 7) : null,
                exitCode: s.baselineExitCode ?? null,
                baselineFailure: s.baselineOutcome === 'SAME' && s.fromHardGuardrail && s.status === 'FAILED',
              },
            }
          : {}),
      };
    });
  }

  /**
   * Open an idempotent exception item inside a rank-60 transaction with full frozen step receipts,
   * routing single-task attributable failures (`CONFLICT`, `SHELL`, `AGENT_CHECK`) to the author's
   * `task_done` session (W4–W8) and multi-task/baseline/gate/exhausted failures to `COORDINATOR`
   * (or `OWNER` if coordinator is absent/over) (§7.2, §7.4, §8.1).
   */
  async openCandidateExceptionItemInTx(
    tx: Prisma.TransactionClient,
    input: {
      ownerId: string;
      projectId: string;
      candidateId: string;
      kind: 'INTEGRATION_CONFLICT' | 'INTEGRATION_CHECK_FAILED' | 'INTEGRATION_ERROR';
      failureCode: string;
      title: string;
      detail: string;
      conflicts?: readonly string[];
      attributedTaskId?: string | null;
      baselineFailure?: boolean;
      retryAnchorJobId?: string | null;
      extraCheckOutputTail?: string | null;
      now: Date;
    },
  ): Promise<string | null> {
    const opened = await openCandidateFailureItemInTx(tx, input);
    return opened.itemId;
  }
}
