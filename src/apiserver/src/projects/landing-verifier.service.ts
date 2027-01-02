import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { type ManagedSandboxKind, Prisma, SessionDispatchOrigin, SessionRunSource } from '@prisma/client';
import { PermissionMode, type AgentInspectionStep } from '@orbit/shared';
import { personOfProject } from '../auth/work-people';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { ManagedRunnerBrowserService } from '../managed-runners/browser-state';
import { theirMachine } from '../managed-runners/team-machines';
import { SandboxControl } from '../managed-runners/sandbox-control';
import { PrismaService } from '../prisma/prisma.service';
import { hasPendingWakeSource } from '../sessions/session-request';
import { turnStateFilter } from '../sessions/session-turn-state';
import { SessionsService } from '../sessions/sessions.service';
import { deterministicLandingSessionId } from './landing-candidate';
import {
  LANDING_VERIFIER_ATTEMPT_BUDGET,
  MAX_STEP_EXPECTED_EVIDENCE,
  MAX_STEP_INSTRUCTIONS,
  MAX_STEP_NAME,
  MAX_STEP_WHY,
  clipPromptText,
  resolvePolicyGateModelSeed,
  sanitizeUntrustedFenceText,
} from './policy-gate';
import type { SourceCodebaseInput } from './source-selector';

/**
 * Isolated `LANDING_VERIFIER` runtime & honesty enforcement
 * (docs/design/agent-first-landing.md §6.4, §7.2, §9.2, §9.4).
 *
 * Responsibilities:
 *   - Spawns isolated `LANDING_VERIFIER` sessions (`kind = 'CONVERSATION'`,
 *     `opened_by = 'LANDING_VERIFIER'`, `source_kind = 'CANDIDATE_COMMIT'`) strictly on
 *     post-commit edges using deterministic session IDs pre-allocated in rank-60 transactions.
 *   - Inherits the project coordinator's model (D5) and enforces `LANDING_VERIFIER_ATTEMPT_BUDGET`.
 *   - Prepares `BROWSER_VISUAL` login isolation (`browser_clear_logins` on managed browser runner
 *     or sandbox-browser instruction fence).
 *   - Auto-stops every `SANDBOX_SMOKE` sandbox tagged with `landingStepId` (or created/run by its
 *     verifier session) on step completion, failure, retry, or cancellation.
 *   - Enforces honesty on `verifier_report_step_result`: rejects `PASS` without `evidenceFileIds`
 *     when `expectedEvidence` is declared -> marks `INCONCLUSIVE`, retries once, then settles
 *     `INCONCLUSIVE` so the candidate advances to `JUDGING`.
 */

export const MAX_VERIFIER_RETRIES = 1;
const MAX_VERIFIER_SUMMARY = 4_000;
const VERIFIER_RESULTS = ['PASS', 'FAIL', 'NEEDS_OWNER'] as const;
export type VerifierStepReportResult = (typeof VERIFIER_RESULTS)[number];

export interface VerifierStepReportInput {
  result: VerifierStepReportResult;
  summary: string;
  evidenceFileIds?: string[];
  checkMutatedTree?: boolean;
}

export interface VerifierStepReportOutcome {
  accepted: boolean;
  rejectedReason: 'EVIDENCE_REQUIRED' | null;
  stepId: string;
  candidateId: string;
  stageIndex: number;
  stepStatus: string;
  retrying: boolean;
  nextVerifierSessionId: string | null;
  /** True when the step has finished (no pending retry) and stage/candidate advancement should run. */
  stepFinished: boolean;
  stepFailed: boolean;
}

export interface SpawnVerifierInput {
  ownerId: string;
  projectId: string;
  candidateId: string;
  candidateCommitSha: string;
  candidateTreeSha: string;
  stepId: string;
  plannedSessionId: string;
  retryCount: number;
  spec: AgentInspectionStep;
  codebase: SourceCodebaseInput;
  workspaceId: string;
  previousFailureReason?: string;
}

export type BrowserVisualIsolationMode = 'CLEARED_HOST_BROWSER' | 'SANDBOX_BROWSER';

export interface SpawnVerifierResult {
  sessionId: string;
  replayed: boolean;
  browserIsolationMode: BrowserVisualIsolationMode | null;
  modelSource: string;
}

export function validateVerifierStepReport(raw: unknown): VerifierStepReportInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('verifier report must be an object');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.result !== 'string' || !(VERIFIER_RESULTS as readonly string[]).includes(obj.result)) {
    throw new BadRequestException(`result must be one of ${VERIFIER_RESULTS.join(', ')}`);
  }
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  if (!summary || summary.length > MAX_VERIFIER_SUMMARY) {
    throw new BadRequestException(`summary must be 1..${MAX_VERIFIER_SUMMARY} characters`);
  }
  let evidenceFileIds: string[] = [];
  if (obj.evidenceFileIds !== undefined) {
    if (!Array.isArray(obj.evidenceFileIds) || !obj.evidenceFileIds.every((id) => typeof id === 'string')) {
      throw new BadRequestException('evidenceFileIds must be an array of file IDs');
    }
    evidenceFileIds = [...new Set(obj.evidenceFileIds.map((id) => id.trim()).filter((id) => id.length > 0))];
  }
  const checkMutatedTree = obj.checkMutatedTree === true;
  return {
    result: obj.result as VerifierStepReportResult,
    summary,
    evidenceFileIds,
    checkMutatedTree,
  };
}

/** Upper bounds for the two verifier prompt inputs that plan validation does not cap. */
const VERIFIER_FOCUS_PATHS_CHARS = 4_000;
const VERIFIER_PREVIOUS_FAILURE_CHARS = 2_000;

/**
 * The LANDING_VERIFIER prompt. Spec fields are clipped to the limits `policy_gate_submit_plan`
 * validates, and focus paths and the previous failure note have their own caps, so the prompt
 * stays far below `MAX_PROMPT_CHARS` whatever is stored on the step.
 */
export function renderLandingVerifierPrompt(input: {
  projectId: string;
  candidateId: string;
  stepId: string;
  candidateCommitSha: string;
  candidateTreeSha: string;
  spec: AgentInspectionStep;
  retryCount: number;
  browserIsolationMode: BrowserVisualIsolationMode | null;
  previousFailureReason?: string;
}): string {
  const lines: string[] = [
    'You are Orbit\'s isolated LANDING_VERIFIER session.',
    'You are strictly read-only: NEVER modify tracked repository files or run git commit/push (CHECK_MUTATED_TREE is enforced).',
    `Project: ${input.projectId}`,
    `Candidate: ${input.candidateId} (commit ${input.candidateCommitSha}, tree ${input.candidateTreeSha})`,
    `Step: ${input.stepId} — ${clipPromptText(input.spec.name, MAX_STEP_NAME)} [mode: ${input.spec.mode}]`,
    `Why: ${clipPromptText(input.spec.why, MAX_STEP_WHY)}`,
    `Attempt: ${input.retryCount + 1} of ${MAX_VERIFIER_RETRIES + 1}`,
  ];
  if (input.previousFailureReason) {
    lines.push(`Previous attempt note: ${clipPromptText(sanitizeUntrustedFenceText(input.previousFailureReason), VERIFIER_PREVIOUS_FAILURE_CHARS)}`);
  }
  if (input.spec.mode === 'BROWSER_VISUAL') {
    lines.push(
      input.browserIsolationMode === 'CLEARED_HOST_BROWSER'
        ? 'Browser isolation: host browser logins have been cleared (`browser_clear_logins`) for this isolated verification run.'
        : 'Browser isolation: run any browser checks strictly inside an isolated Orbit Sandbox (`sandbox_create`), never against logged-in host browser profiles.',
    );
  }
  if (input.spec.mode === 'SANDBOX_SMOKE') {
    lines.push(
      `Sandbox lifecycle: any Orbit Sandbox you create via \`sandbox_create\` is automatically tagged with landingStepId=${input.stepId} and stopped by the platform when this step finishes, fails, or is cancelled.`,
    );
  }
  if (input.spec.focusPaths?.length) {
    lines.push(clipPromptText(
      `Focus paths: ${input.spec.focusPaths.join(', ')}`,
      VERIFIER_FOCUS_PATHS_CHARS,
      ' … (more focus paths omitted)',
    ));
  }
  lines.push(
    '',
    '## Verification Checklist',
    clipPromptText(input.spec.instructions, MAX_STEP_INSTRUCTIONS),
    '',
    '## Required Evidence',
    input.spec.expectedEvidence
      ? `${clipPromptText(input.spec.expectedEvidence, MAX_STEP_EXPECTED_EVIDENCE)} (MANDATORY: upload artifacts via \`file_upload\` and pass their IDs in \`evidenceFileIds\`; reporting PASS without \`evidenceFileIds\` will be rejected as INCONCLUSIVE.)`
      : 'None required, though uploading supporting transcripts/screenshots via `file_upload` is encouraged.',
    'If you take screenshots of the change, the owner sees them after it lands. Upload the three or fewer that show it best as single image files, each with a short `label` saying what it shows (for example "Projects page, dark mode"), and put their IDs first in `evidenceFileIds`, best first. Other screenshots can go in a folder.',
    '',
    `AttemptBudget: maxTurns=${LANDING_VERIFIER_ATTEMPT_BUDGET.maxTurns}, maxWallClockMs=${LANDING_VERIFIER_ATTEMPT_BUDGET.maxWallClockMs}, maxToolCalls=${LANDING_VERIFIER_ATTEMPT_BUDGET.maxToolCalls}.`,
    'When finished, call `verifier_report_step_result` with `{ projectId, candidateId, stepId, result: "PASS" | "FAIL" | "NEEDS_OWNER", summary, evidenceFileIds }`.',
  );
  return lines.join('\n');
}

@Injectable()
export class LandingVerifierService {
  private readonly logger = new Logger(LandingVerifierService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly sessions?: SessionsService,
    @Optional() private readonly sandboxes?: SandboxControl,
    @Optional() private readonly browser?: ManagedRunnerBrowserService,
  ) {}

  /**
   * Prepare `BROWSER_VISUAL` login isolation (§6.4): if the person the verifier runs for has an Orbit
   * Cloud browser runner in the account (their own Cloud Machine — never the Team Cloud Machine, which offers no
   * browser), clear its browser logins before launching the verifier so untrusted candidate dev servers cannot read
   * host cookies. Otherwise instruct the verifier to use a sandbox browser.
   */
  async prepareBrowserVisualIsolation(ownerId: string, personId: string): Promise<BrowserVisualIsolationMode> {
    if (!this.browser) return 'SANDBOX_BROWSER';
    const managed = await this.prisma.managedRunner.findFirst({
      where: theirMachine(ownerId, personId),
      select: { runnerId: true },
    });
    if (!managed) return 'SANDBOX_BROWSER';
    try {
      await this.browser.clear(ownerId, personId, managed.runnerId);
      return 'CLEARED_HOST_BROWSER';
    } catch (error) {
      this.logger.warn(
        `BROWSER_VISUAL login clear fell back to SANDBOX_BROWSER for owner ${ownerId}: ${(error as Error)?.message ?? error}`,
      );
      return 'SANDBOX_BROWSER';
    }
  }

  /**
   * Auto-stop every `SANDBOX_SMOKE` sandbox tagged with `landingStepId` (or linked to its
   * verifier session(s)) on step completion, failure, retry, or cancellation (§6.4, §9.4).
   */
  async stopStepSandboxes(
    ownerId: string,
    landingStepId: string,
    verifierSessionIds: readonly string[] = [],
  ): Promise<string[]> {
    if (!this.sandboxes) return [];
    try {
      return await this.sandboxes.stopForLandingStep(ownerId, landingStepId, verifierSessionIds);
    } catch (error) {
      this.logger.warn(
        `failed to auto-stop sandboxes for landing step ${landingStepId}: ${(error as Error)?.message ?? error}`,
      );
      return [];
    }
  }

  /**
   * Delete a sandboxed `SHELL` step's sandboxes (§6.4.1) once its result is written or its candidate is torn down.
   * A failure is logged, never thrown: the result is already committed, and the next claim's provision or the
   * sandbox's own TTL takes what is left.
   */
  async deleteShellStepSandboxes(ownerId: string, landingStepId: string): Promise<string[]> {
    if (!this.sandboxes) return [];
    try {
      return await this.sandboxes.deleteLandingShellStepSandboxes(ownerId, landingStepId);
    } catch (error) {
      this.logger.warn(
        `failed to delete sandboxes for landing SHELL step ${landingStepId}: ${(error as Error)?.message ?? error}`,
      );
      return [];
    }
  }

  /** Why a `SHELL` step cannot run in a sandbox for this owner now, or null (§6.4.1). */
  async shellStepSandboxRefusal(ownerId: string): Promise<{ code: string; message: string } | null> {
    if (!this.sandboxes) return { code: 'SANDBOXES_UNAVAILABLE', message: 'This Orbit server has no sandboxes.' };
    return this.sandboxes.landingStepSandboxRefusal(ownerId);
  }

  /** The kinds of sandbox this owner may have on this server; read only when `shellStepSandboxRefusal` is null. */
  sandboxKinds(ownerId: string): ManagedSandboxKind[] {
    return this.sandboxes?.kinds(ownerId) ?? [];
  }

  /**
   * Spawn an isolated `LANDING_VERIFIER` session strictly on a post-commit edge using the
   * deterministic `plannedSessionId` already committed on `ProjectLandingPlanStep` (lock-order §60).
   */
  async spawnVerifierSession(input: SpawnVerifierInput): Promise<SpawnVerifierResult> {
    if (!this.sessions) {
      throw new ConflictException('SessionsService is unavailable; cannot spawn LANDING_VERIFIER session');
    }
    const requestedById = await personOfProject(this.prisma, input.projectId);
    const browserIsolationMode = input.spec.mode === 'BROWSER_VISUAL'
      ? await this.prepareBrowserVisualIsolation(input.ownerId, requestedById ?? input.ownerId)
      : null;

    const modelSeed = await resolvePolicyGateModelSeed(this.prisma, input.projectId, input.workspaceId);
    const title = `Verify · ${input.spec.name}`.slice(0, 120);
    const prompt = renderLandingVerifierPrompt({
      projectId: input.projectId,
      candidateId: input.candidateId,
      stepId: input.stepId,
      candidateCommitSha: input.candidateCommitSha,
      candidateTreeSha: input.candidateTreeSha,
      spec: input.spec,
      retryCount: input.retryCount,
      browserIsolationMode,
      previousFailureReason: input.previousFailureReason,
    });

    try {
      const created = await this.sessions.create(
        input.ownerId,
        {
          workspaceId: input.workspaceId,
          title,
          prompt,
          permissionMode: PermissionMode.AUTO,
          ...(modelSeed.provider ? { provider: modelSeed.provider } : {}),
          ...(modelSeed.model ? { model: modelSeed.model } : {}),
        },
        {
          id: input.plannedSessionId,
          requestedById,
          dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
          runSource: SessionRunSource.PROJECT_COORDINATOR,
          promptByOrbit: true,
          openedBy: 'LANDING_VERIFIER',
          ...(modelSeed.anchor ? { anchor: async () => modelSeed.anchor } : {}),
          candidateCommit: {
            codebase: input.codebase,
            candidateId: input.candidateId,
            candidateCommitSha: input.candidateCommitSha,
          },
        },
      );
      return {
        sessionId: created.id,
        replayed: false,
        browserIsolationMode,
        modelSource: modelSeed.source,
      };
    } catch (error) {
      // Crash-recovery replay on the deterministic pre-allocated UUID (same pattern as CoordinatorJudgmentService).
      const existing = await this.prisma.session.findFirst({
        where: {
          id: input.plannedSessionId,
          ownerId: input.ownerId,
          openedBy: 'LANDING_VERIFIER',
          deletedAt: null,
        },
        select: { id: true },
      });
      if (existing) {
        return {
          sessionId: existing.id,
          replayed: true,
          browserIsolationMode,
          modelSource: modelSeed.source,
        };
      }
      throw error;
    }
  }

  /**
   * `verifier_report_step_result` (§6.4, §10.3): record a `LANDING_VERIFIER` step outcome with
   * strict `CHECK_MUTATED_TREE` and honesty enforcement (`PASS` without `evidenceFileIds` when
   * `expectedEvidence` is declared -> `INCONCLUSIVE`, retry once, then finalize `INCONCLUSIVE`).
   *
   * Rank-60 writes commit before any post-commit session teardown, sandbox auto-stop, or retry spawn.
   */
  async recordStepResult(input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    stepId: string;
    actingSessionId: string;
    rawReport: unknown;
  }): Promise<VerifierStepReportOutcome> {
    const report = validateVerifierStepReport(input.rawReport);
    const actingSessionId = input.actingSessionId.trim();
    if (!actingSessionId) {
      throw new ForbiddenException({
        code: 'LANDING_VERIFIER_SESSION_REQUIRED',
        message: 'verifier_report_step_result requires X-Orbit-Session-Id of the step\'s LANDING_VERIFIER session.',
      });
    }

    const session = await this.prisma.session.findFirst({
      where: { id: actingSessionId, ownerId: input.ownerId, deletedAt: null },
      select: { id: true, openedBy: true },
    });
    if (!session || session.openedBy !== 'LANDING_VERIFIER') {
      throw new ForbiddenException({
        code: 'LANDING_VERIFIER_SESSION_ONLY',
        message: 'Only the step\'s LANDING_VERIFIER session may call verifier_report_step_result.',
      });
    }

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        state: string;
        candidateCommitSha: string | null;
        candidateTreeSha: string | null;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "state", "candidate_commit_sha" AS "candidateCommitSha", "candidate_tree_sha" AS "candidateTreeSha"
          FROM "project_landing_candidate"
         WHERE "id" = ${input.candidateId}::uuid
           AND "project_id" = ${input.projectId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!candidate) throw new NotFoundException('landing candidate not found');
      if (candidate.state !== 'VERIFYING') {
        throw new ConflictException({
          code: 'CANDIDATE_NOT_VERIFYING',
          message: `Cannot record verifier result while candidate is in state ${candidate.state}.`,
        });
      }

      const [step] = await tx.$queryRaw<Array<{
        id: string;
        planId: string;
        candidateId: string;
        stageIndex: number;
        kind: string;
        name: string;
        spec: Prisma.JsonValue;
        status: string;
        verifierSessionId: string | null;
        verifierRetryCount: number;
      }>>`
        SELECT "id", "plan_id" AS "planId", "candidate_id" AS "candidateId",
               "stage_index" AS "stageIndex", "kind", "name", "spec", "status",
               "verifier_session_id" AS "verifierSessionId", "verifier_retry_count" AS "verifierRetryCount"
          FROM "project_landing_plan_step"
         WHERE "id" = ${input.stepId}::uuid
           AND "candidate_id" = ${input.candidateId}::uuid
           AND "owner_id" = ${input.ownerId}::uuid
           FOR UPDATE`;
      if (!step) throw new NotFoundException('landing plan step not found');
      if (step.kind !== 'AGENT_CHECK') {
        throw new ConflictException('verifier_report_step_result applies only to AGENT_CHECK steps');
      }
      if (step.verifierSessionId !== actingSessionId) {
        throw new ForbiddenException({
          code: 'LANDING_VERIFIER_SESSION_MISMATCH',
          message: 'This LANDING_VERIFIER session is not the active verifier for this step.',
        });
      }
      if (step.status !== 'RUNNING' && step.status !== 'INCONCLUSIVE') {
        throw new ConflictException({
          code: 'LANDING_STEP_NOT_RUNNING',
          message: `Step is already settled with status ${step.status}.`,
        });
      }

      const now = new Date();
      const spec = step.spec as unknown as AgentInspectionStep;
      const expectedEvidence = typeof spec?.expectedEvidence === 'string' ? spec.expectedEvidence.trim() : '';
      const evidenceIds = report.evidenceFileIds ?? [];

      // 1. CHECK_MUTATED_TREE unconditionally fails the step (§6.4, §9.2).
      if (report.checkMutatedTree) {
        await tx.projectLandingPlanStep.update({
          where: { id: step.id },
          data: {
            status: 'FAILED',
            summary: `CHECK_MUTATED_TREE: ${report.summary}`,
            evidenceFileIds: evidenceIds as unknown as Prisma.InputJsonValue,
            finishedAt: now,
          },
          select: { id: true },
        });
        await tx.projectLandingPlanStep.updateMany({
          where: {
            planId: step.planId,
            stageIndex: { gt: step.stageIndex },
            status: 'PENDING',
          },
          data: {
            status: 'SKIPPED_UPSTREAM_FAIL',
            summary: `Skipped because stage ${step.stageIndex} step "${step.name}" failed (CHECK_MUTATED_TREE).`,
            finishedAt: now,
          },
        });
        return {
          outcome: {
            accepted: true,
            rejectedReason: null,
            stepId: step.id,
            candidateId: candidate.id,
            stageIndex: step.stageIndex,
            stepStatus: 'FAILED',
            retrying: false,
            nextVerifierSessionId: null,
            stepFinished: true,
            stepFailed: true,
          } satisfies VerifierStepReportOutcome,
          spawnRetry: null,
          sessionsToCleanup: [actingSessionId],
        };
      }

      // 2. Honesty check (§6.4): reject PASS without evidenceFileIds when expectedEvidence is declared.
      if (report.result === 'PASS' && expectedEvidence.length > 0 && evidenceIds.length === 0) {
        if (step.verifierRetryCount < MAX_VERIFIER_RETRIES) {
          const nextRetryCount = step.verifierRetryCount + 1;
          const nextVerifierSessionId = deterministicLandingSessionId('LANDING_VERIFIER', step.id, nextRetryCount);
          await tx.projectLandingPlanStep.update({
            where: { id: step.id },
            data: {
              status: 'INCONCLUSIVE',
              verifierRetryCount: nextRetryCount,
              verifierSessionId: nextVerifierSessionId,
              summary: 'INCONCLUSIVE: PASS rejected because expectedEvidence requires non-empty evidenceFileIds; retrying verifier once.',
            },
            select: { id: true },
          });
          return {
            outcome: {
              accepted: false,
              rejectedReason: 'EVIDENCE_REQUIRED' as const,
              stepId: step.id,
              candidateId: candidate.id,
              stageIndex: step.stageIndex,
              stepStatus: 'INCONCLUSIVE',
              retrying: true,
              nextVerifierSessionId,
              stepFinished: false,
              stepFailed: false,
            } satisfies VerifierStepReportOutcome,
            spawnRetry: {
              candidateId: candidate.id,
              codebaseId: candidate.codebaseId,
              candidateCommitSha: candidate.candidateCommitSha,
              candidateTreeSha: candidate.candidateTreeSha,
              stepId: step.id,
              plannedSessionId: nextVerifierSessionId,
              retryCount: nextRetryCount,
              spec,
            },
            sessionsToCleanup: [actingSessionId],
          };
        }

        // Second honesty failure: settle step as terminal INCONCLUSIVE so candidate advances to JUDGING.
        await tx.projectLandingPlanStep.update({
          where: { id: step.id },
          data: {
            status: 'INCONCLUSIVE',
            summary: 'INCONCLUSIVE: PASS rejected twice without required evidenceFileIds; escalating to Policy Gate JUDGING.',
            finishedAt: now,
          },
          select: { id: true },
        });
        return {
          outcome: {
            accepted: false,
            rejectedReason: 'EVIDENCE_REQUIRED' as const,
            stepId: step.id,
            candidateId: candidate.id,
            stageIndex: step.stageIndex,
            stepStatus: 'INCONCLUSIVE',
            retrying: false,
            nextVerifierSessionId: null,
            stepFinished: true,
            stepFailed: false,
          } satisfies VerifierStepReportOutcome,
          spawnRetry: null,
          sessionsToCleanup: [actingSessionId],
        };
      }

      // 3. Valid PASS / FAIL / NEEDS_OWNER outcome.
      const nextStatus = report.result === 'PASS'
        ? 'PASSED'
        : report.result === 'FAIL'
          ? 'FAILED'
          : 'NEEDS_OWNER';
      await tx.projectLandingPlanStep.update({
        where: { id: step.id },
        data: {
          status: nextStatus,
          summary: report.summary,
          evidenceFileIds: evidenceIds as unknown as Prisma.InputJsonValue,
          finishedAt: now,
        },
        select: { id: true },
      });
      if (nextStatus === 'FAILED') {
        await tx.projectLandingPlanStep.updateMany({
          where: {
            planId: step.planId,
            stageIndex: { gt: step.stageIndex },
            status: 'PENDING',
          },
          data: {
            status: 'SKIPPED_UPSTREAM_FAIL',
            summary: `Skipped because stage ${step.stageIndex} step "${step.name}" failed.`,
            finishedAt: now,
          },
        });
      }

      return {
        outcome: {
          accepted: true,
          rejectedReason: null,
          stepId: step.id,
          candidateId: candidate.id,
          stageIndex: step.stageIndex,
          stepStatus: nextStatus,
          retrying: false,
          nextVerifierSessionId: null,
          stepFinished: true,
          stepFailed: nextStatus === 'FAILED',
        } satisfies VerifierStepReportOutcome,
        spawnRetry: null,
        sessionsToCleanup: [actingSessionId],
      };
    }, loggedRetry(this.logger, 'landingVerifier.recordStepResult'));

    // Post-commit edge: auto-stop any SANDBOX_SMOKE sandboxes from the finished/failed/retried verifier.
    await this.stopStepSandboxes(input.ownerId, input.stepId, committed.sessionsToCleanup);

    // Post-commit edge: spawn the single retry verifier session when honesty check triggered retry.
    if (committed.spawnRetry && this.sessions) {
      const retry = committed.spawnRetry;
      if (retry.candidateCommitSha && retry.candidateTreeSha) {
        const [project, codebase] = await Promise.all([
          this.prisma.project.findUnique({
            where: { id: input.projectId },
            select: { coordinatorWorkspaceId: true },
          }),
          this.prisma.projectCodebase.findUnique({
            where: { id: retry.codebaseId },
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
        if (project?.coordinatorWorkspaceId && codebase) {
          try {
            await this.spawnVerifierSession({
              ownerId: input.ownerId,
              projectId: input.projectId,
              candidateId: retry.candidateId,
              candidateCommitSha: retry.candidateCommitSha,
              candidateTreeSha: retry.candidateTreeSha,
              stepId: retry.stepId,
              plannedSessionId: retry.plannedSessionId,
              retryCount: retry.retryCount,
              spec: retry.spec,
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
              workspaceId: project.coordinatorWorkspaceId,
              previousFailureReason:
                'Previous attempt reported PASS without uploading required evidenceFileIds. Upload artifacts via file_upload and include their IDs in evidenceFileIds.',
            });
          } catch (error) {
            this.logger.warn(
              `failed to spawn retry LANDING_VERIFIER session ${retry.plannedSessionId} for step ${retry.stepId}: ${(error as Error)?.message ?? error}`,
            );
          }
        }
      }
    }

    return committed.outcome;
  }

  /**
   * Whether a verifier between turns will be given another: a turn of its own is queued, or something will
   * wake it (`hasPendingWakeSource` — the background job it left running, a sandbox being made). Never past
   * its wall-clock budget, so a job that does not end cannot hold the candidate.
   */
  private async isWaiting(sessionId: string, now: Date): Promise<boolean> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        id: true, createdAt: true, startedAt: true, runningBgJobs: true, runningSubagents: true, retryAt: true,
      },
    });
    if (!session) return false;
    const ranMs = now.getTime() - (session.startedAt ?? session.createdAt).getTime();
    if (ranMs >= LANDING_VERIFIER_ATTEMPT_BUDGET.maxWallClockMs!) return false;
    const queued = await this.prisma.conversationTurn.findFirst({
      where: { sessionId, status: { in: ['PENDING', 'IN_FLIGHT'] } },
      select: { id: true },
    });
    return queued !== null || await hasPendingWakeSource(this.prisma, session);
  }

  /**
   * The verifiers that stand between turns with their step unreported, for the minute's pass to ask
   * `handleVerifierSessionEnded` about again: the wait its turn ended on can be over without waking it (a
   * job started without `wakeOnExit`), or outlast its budget. Within the budget, only one that has been
   * still for `graceMs`: a job's end is reported moments before the wake it files.
   */
  async idleVerifierSessionIds(now: Date, graceMs: number): Promise<string[]> {
    const candidates = await this.prisma.projectLandingCandidate.findMany({
      where: { state: 'VERIFYING' },
      select: { id: true },
    });
    if (candidates.length === 0) return [];
    const steps = await this.prisma.projectLandingPlanStep.findMany({
      where: {
        candidateId: { in: candidates.map((c) => c.id) },
        kind: 'AGENT_CHECK',
        status: { in: ['RUNNING', 'INCONCLUSIVE'] },
        finishedAt: null,
        verifierSessionId: { not: null },
      },
      select: { verifierSessionId: true },
    });
    if (steps.length === 0) return [];
    const sessions = await this.prisma.session.findMany({
      where: {
        id: { in: steps.map((s) => s.verifierSessionId!) },
        AND: [turnStateFilter([null])],
        engineTurnActive: false,
        cancelRequestedAt: null,
        deletedAt: null,
        OR: [
          { updatedAt: { lte: new Date(now.getTime() - graceMs) } },
          { startedAt: { lte: new Date(now.getTime() - LANDING_VERIFIER_ATTEMPT_BUDGET.maxWallClockMs!) } },
        ],
      },
      select: { id: true },
    });
    return sessions.map((s) => s.id);
  }

  /**
   * Handle abnormal end (crash / reap / no-tool-call) of a `LANDING_VERIFIER` session (§7.2).
   * Retries once with a fresh deterministic `verifierSessionId`; second failure marks step
   * `INCONCLUSIVE` so the candidate advances to `JUDGING`. Always auto-stops sandboxes on post-commit.
   *
   * A turn that ended while the verifier waits for something of its own (`isWaiting`) is not such an
   * end: nothing is handled, and the step stays with its session.
   */
  async handleVerifierSessionEnded(
    sessionId: string,
    reason: 'CRASH' | 'REAP' | 'NO_TOOL_CALL',
    now: Date = new Date(),
  ): Promise<{
    handled: boolean;
    ownerId?: string;
    projectId?: string;
    candidateId?: string;
    stageIndex?: number;
    stepFinished?: boolean;
    retrying?: boolean;
    nextVerifierSessionId?: string | null;
  }> {
    const active = await this.prisma.projectLandingPlanStep.findFirst({
      where: {
        verifierSessionId: sessionId,
        kind: 'AGENT_CHECK',
        status: { in: ['RUNNING', 'INCONCLUSIVE'] },
        finishedAt: null,
      },
      select: { id: true, candidateId: true, ownerId: true },
    });
    if (!active) return { handled: false };
    if (reason === 'NO_TOOL_CALL' && await this.isWaiting(sessionId, now)) return { handled: false };

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      const [candidate] = await tx.$queryRaw<Array<{
        id: string;
        projectId: string;
        ownerId: string;
        codebaseId: string;
        state: string;
        candidateCommitSha: string | null;
        candidateTreeSha: string | null;
      }>>`
        SELECT "id", "project_id" AS "projectId", "owner_id" AS "ownerId", "codebase_id" AS "codebaseId",
               "state", "candidate_commit_sha" AS "candidateCommitSha", "candidate_tree_sha" AS "candidateTreeSha"
          FROM "project_landing_candidate"
         WHERE "id" = ${active.candidateId}::uuid
           FOR UPDATE`;
      if (!candidate || candidate.state !== 'VERIFYING') return null;

      const [step] = await tx.$queryRaw<Array<{
        id: string;
        stageIndex: number;
        spec: Prisma.JsonValue;
        status: string;
        verifierSessionId: string | null;
        verifierRetryCount: number;
        finishedAt: Date | null;
      }>>`
        SELECT "id", "stage_index" AS "stageIndex", "spec", "status",
               "verifier_session_id" AS "verifierSessionId", "verifier_retry_count" AS "verifierRetryCount",
               "finished_at" AS "finishedAt"
          FROM "project_landing_plan_step"
         WHERE "id" = ${active.id}::uuid
           FOR UPDATE`;
      if (!step || step.finishedAt !== null || step.verifierSessionId !== sessionId) return null;

      if (step.verifierRetryCount < MAX_VERIFIER_RETRIES) {
        const nextRetryCount = step.verifierRetryCount + 1;
        const nextVerifierSessionId = deterministicLandingSessionId('LANDING_VERIFIER', step.id, nextRetryCount);
        await tx.projectLandingPlanStep.update({
          where: { id: step.id },
          data: {
            status: 'RUNNING',
            verifierRetryCount: nextRetryCount,
            verifierSessionId: nextVerifierSessionId,
            summary: `Verifier session ended (${reason}); retrying once.`,
          },
          select: { id: true },
        });
        return {
          ownerId: candidate.ownerId,
          projectId: candidate.projectId,
          candidateId: candidate.id,
          codebaseId: candidate.codebaseId,
          candidateCommitSha: candidate.candidateCommitSha,
          candidateTreeSha: candidate.candidateTreeSha,
          stepId: step.id,
          stageIndex: step.stageIndex,
          spec: step.spec as unknown as AgentInspectionStep,
          retrying: true,
          nextRetryCount,
          nextVerifierSessionId,
          stepFinished: false,
        };
      }

      await tx.projectLandingPlanStep.update({
        where: { id: step.id },
        data: {
          status: 'INCONCLUSIVE',
          summary: `Verifier session ended twice (${reason}); escalating to Policy Gate JUDGING.`,
          finishedAt: new Date(),
        },
        select: { id: true },
      });
      return {
        ownerId: candidate.ownerId,
        projectId: candidate.projectId,
        candidateId: candidate.id,
        codebaseId: candidate.codebaseId,
        candidateCommitSha: candidate.candidateCommitSha,
        candidateTreeSha: candidate.candidateTreeSha,
        stepId: step.id,
        stageIndex: step.stageIndex,
        spec: step.spec as unknown as AgentInspectionStep,
        retrying: false,
        nextRetryCount: step.verifierRetryCount,
        nextVerifierSessionId: null,
        stepFinished: true,
      };
    }, loggedRetry(this.logger, 'landingVerifier.handleSessionEnded'));

    if (!committed) return { handled: false };

    await this.stopStepSandboxes(committed.ownerId, committed.stepId, [sessionId]);

    if (committed.retrying && committed.nextVerifierSessionId && this.sessions && committed.candidateCommitSha && committed.candidateTreeSha) {
      const [project, codebase] = await Promise.all([
        this.prisma.project.findUnique({
          where: { id: committed.projectId },
          select: { coordinatorWorkspaceId: true },
        }),
        this.prisma.projectCodebase.findUnique({
          where: { id: committed.codebaseId },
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
      if (project?.coordinatorWorkspaceId && codebase) {
        try {
          await this.spawnVerifierSession({
            ownerId: committed.ownerId,
            projectId: committed.projectId,
            candidateId: committed.candidateId,
            candidateCommitSha: committed.candidateCommitSha,
            candidateTreeSha: committed.candidateTreeSha,
            stepId: committed.stepId,
            plannedSessionId: committed.nextVerifierSessionId,
            retryCount: committed.nextRetryCount,
            spec: committed.spec,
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
            workspaceId: project.coordinatorWorkspaceId,
            previousFailureReason: `Previous verifier session ended unexpectedly (${reason}).`,
          });
        } catch (error) {
          this.logger.warn(
            `failed to spawn retry LANDING_VERIFIER session ${committed.nextVerifierSessionId}: ${(error as Error)?.message ?? error}`,
          );
        }
      }
    }

    return {
      handled: true,
      ownerId: committed.ownerId,
      projectId: committed.projectId,
      candidateId: committed.candidateId,
      stageIndex: committed.stageIndex,
      stepFinished: committed.stepFinished,
      retrying: committed.retrying,
      nextVerifierSessionId: committed.nextVerifierSessionId,
    };
  }
}
