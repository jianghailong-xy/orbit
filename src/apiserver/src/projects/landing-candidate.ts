import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import {
  PROJECT_LANDING_CANDIDATE_STATES,
  PROJECT_LANDING_CANDIDATE_TERMINAL_STATES,
  type ProjectLandingCandidateState,
  type ProjectLandingCandidateTerminalState,
} from '@orbit/shared';
import { isReleased } from '../common/session-release';
import type { LandingSettledAs } from './landing-session';
import { branchName } from './project-criterion-landing';

/**
 * Closed candidate state machine helpers (docs/design/agent-first-landing.md §7.2, §10.1–10.2).
 *
 * Pure definitions shared by `LandingCandidateService`, `PolicyGateService`,
 * `LandingVerifierService`, and `landing-session.ts`:
 *   - Closed transition graph across active states (`PREPARING -> PLANNING -> VERIFYING -> JUDGING ->
 *     AWAITING_OWNER | LANDING -> PULL_REQUEST -> LANDED`) and terminal states
 *     (`CONFLICT | FAILED | DECLINED | CANCELLED | SUPERSEDED`).
 *   - Deterministic UUID pre-allocation for `POLICY_GATE` and `LANDING_VERIFIER` sessions inside
 *     rank-60 transactions so sessions are spawned/woken strictly on post-commit edges.
 *   - Holding ref and job serial key conventions (`refs/heads/orbit/candidate/<id>`).
 */

export const CANDIDATE_STATES: readonly ProjectLandingCandidateState[] = PROJECT_LANDING_CANDIDATE_STATES;

export const CANDIDATE_TERMINAL_STATES: ReadonlySet<ProjectLandingCandidateTerminalState> = new Set(
  PROJECT_LANDING_CANDIDATE_TERMINAL_STATES,
);

export const CANDIDATE_FAILURE_CODES = [
  'GATE_SESSION_FAILED',
  'STEP_OUTPUT_STALLED',
  'STEP_WALL_TIMEOUT',
  'STEP_SANDBOX_FAILED',
  'TARGET_MOVED_EXHAUSTED',
  'BASELINE_FAILED',
  'CHECK_FAILED',
  'CHECK_MUTATED_TREE',
  'VERIFIER_FAILED',
  'VERDICT_FAIL',
  'CANDIDATE_JOB_RESULT_INVALID',
  'CANDIDATE_JOB_MISSING',
  'PREPARE_ERROR',
  'LAND_ERROR',
  'PULL_REQUEST_CLOSED',
  'PULL_REQUEST_HEAD_CHANGED',
] as const;
export type CandidateFailureCode = (typeof CANDIDATE_FAILURE_CODES)[number];

/** Maximum Smart Catch-Up child cycles before `TARGET_MOVED_EXHAUSTED` (§7.4, D3). */
export const MAX_SMART_CATCH_UP_ATTEMPTS = 3;

const RISK_LEVEL_RANK: Readonly<Record<string, number>> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
};

/** Ordered risk rank (`LOW < MEDIUM < HIGH`) for D3 Smart Catch-Up M7 approval inheritance. */
export function riskLevelRank(level: string | null | undefined): number {
  if (!level) return Number.POSITIVE_INFINITY;
  return RISK_LEVEL_RANK[level] ?? Number.POSITIVE_INFINITY;
}

/**
 * D3 / M7 guard for inheriting owner `/approve` across Smart Catch-Up child candidates (§7.4):
 * An `ASK_OWNER`-approved parent's approval carries forward ONLY when:
 *   1. The parent (and its approved chain) was explicitly owner-approved under `ASK_OWNER`,
 *   2. `policy.confirmedAt !== null`,
 *   3. `policyRevision` did not change (`child.policyRevision === policy.policyRevision` AND every
 *      approved ancestor's `policyRevision === policy.policyRevision`),
 *   4. `childPlan.requiresOwnerNote === null` (`requiresOwnerReview` is unset), and
 *   5. `riskLevel` did not increase (`riskLevelRank(child) <= riskLevelRank(parent)` and does not
 *      exceed any approved ancestor's `riskLevel`).
 */
export function canInheritOwnerApprovalForCatchUp(input: {
  policy: { confirmedAt: Date | null; policyRevision: number; authority: string } | null;
  childPolicyRevision: number;
  childPlan: { riskLevel: string; requiresOwnerNote: string | null } | null;
  approvedAncestors: ReadonlyArray<{
    policyRevision: number;
    riskLevel: string | null;
    ownerApproved: boolean;
  }>;
}): boolean {
  if (!input.policy || input.policy.confirmedAt === null) return false;
  if (!input.childPlan || input.childPlan.requiresOwnerNote !== null) return false;
  if (input.childPolicyRevision !== input.policy.policyRevision) return false;
  if (input.approvedAncestors.length === 0) return false;

  const childRank = riskLevelRank(input.childPlan.riskLevel);
  if (!Number.isFinite(childRank)) return false;

  for (const ancestor of input.approvedAncestors) {
    if (!ancestor.ownerApproved) return false;
    if (ancestor.policyRevision !== input.policy.policyRevision) return false;
    const ancestorRank = riskLevelRank(ancestor.riskLevel);
    if (!Number.isFinite(ancestorRank) || childRank > ancestorRank) return false;
  }
  return true;
}

/** Legal directed transitions in the closed candidate state machine (§7.2). */
export const CANDIDATE_TRANSITIONS: Readonly<
  Record<ProjectLandingCandidateState, readonly ProjectLandingCandidateState[]>
> = {
  PREPARING: ['PLANNING', 'CONFLICT', 'FAILED', 'CANCELLED', 'SUPERSEDED'],
  PLANNING: ['VERIFYING', 'JUDGING', 'FAILED', 'CANCELLED', 'SUPERSEDED'],
  VERIFYING: ['JUDGING', 'FAILED', 'CANCELLED', 'SUPERSEDED'],
  JUDGING: ['AWAITING_OWNER', 'LANDING', 'FAILED', 'CANCELLED', 'SUPERSEDED'],
  AWAITING_OWNER: ['LANDING', 'DECLINED', 'CANCELLED', 'SUPERSEDED'],
  LANDING: ['PULL_REQUEST', 'LANDED', 'FAILED', 'CANCELLED', 'SUPERSEDED'],
  PULL_REQUEST: ['LANDED', 'FAILED', 'CANCELLED', 'SUPERSEDED'],
  LANDED: [],
  CONFLICT: [],
  FAILED: [],
  DECLINED: [],
  CANCELLED: [],
  SUPERSEDED: [],
};

export function isTerminalCandidateState(state: string): state is ProjectLandingCandidateTerminalState {
  return CANDIDATE_TERMINAL_STATES.has(state as ProjectLandingCandidateTerminalState);
}

export function canTransitionCandidateState(
  from: ProjectLandingCandidateState,
  to: ProjectLandingCandidateState,
): boolean {
  return CANDIDATE_TRANSITIONS[from].includes(to);
}

export function assertValidCandidateTransition(
  from: string,
  to: ProjectLandingCandidateState,
): void {
  if (!(CANDIDATE_STATES as readonly string[]).includes(from)
    || !canTransitionCandidateState(from as ProjectLandingCandidateState, to)) {
    throw new ConflictException({
      code: 'CANDIDATE_INVALID_TRANSITION',
      message: `Cannot transition landing candidate from ${from} to ${to}.`,
      from,
      to,
    });
  }
}

/**
 * Deterministic RFC-4122 UUID pre-allocated inside rank-60 transactions so `POLICY_GATE` and
 * `LANDING_VERIFIER` sessions are created strictly on post-commit edges (lock-order.ts §rank 60)
 * while remaining crash-recoverable and idempotent across retries.
 */
export function deterministicLandingSessionId(
  role: 'POLICY_GATE' | 'LANDING_VERIFIER',
  subjectId: string,
  attempt: number,
  tag?: string,
): string {
  const input = tag
    ? `orbit:landing-session:v1:${role}:${subjectId}:${attempt}:${tag}`
    : `orbit:landing-session:v1:${role}:${subjectId}:${attempt}`;
  const hash = createHash('sha256').update(input).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  // RFC 4122 version 5 + variant 10xx bits so PostgreSQL uuid accepts it cleanly.
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Holding ref pushed by `prepare_candidate` and cleaned on candidate settlement (§7.1). */
export function candidateHoldingRef(candidateId: string): string {
  return `refs/heads/orbit/candidate/${candidateId}`;
}

/** Dedicated non-J1 serial key for `PREPARE_CANDIDATE` jobs so preparation never blocks target pushes. */
export function candidatePrepareSerialKey(candidateId: string): string {
  return `candidate:${candidateId}:prepare`;
}

/** Dedicated per-step serial key for `LANDING_STEP_SHELL` jobs so parallel steps in one stage run concurrently. */
export function candidateStepSerialKey(candidateId: string, stepId: string): string {
  return `candidate:${candidateId}:step:${stepId}`;
}

/**
 * A finished LANDING_STEP_SHELL job's step summary: the tail of its command's output, or, for a step whose command
 * never ran (its sandbox could not be provisioned or seeded, §6.4.1), the runner's own reason from
 * `errorDetail.detail`, such as "copying the candidate tree into the sandbox: ...".
 */
export function shellStepResultSummary(outputTail: unknown, errorDetail: unknown): string | null {
  if (typeof outputTail === 'string' && outputTail.trim()) return outputTail.trim().slice(-500);
  const detail = errorDetail && typeof errorDetail === 'object' && !Array.isArray(errorDetail)
    ? (errorDetail as { detail?: unknown }).detail
    : undefined;
  return typeof detail === 'string' && detail.trim() ? detail.trim().slice(0, 500) : null;
}

/** A whole-second duration as people read it: `45m`, `1h 30m`, `2m 5s`, `0s`. */
function formatStepDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const parts = [h ? `${h}h` : '', m ? `${m}m` : '', s ? `${s}s` : ''].filter(Boolean);
  return parts.length ? parts.join(' ') : '0s';
}

/**
 * The summary of a landing `SHELL` step the runner stopped at its wall-clock ceiling (`STEP_WALL_TIMEOUT`, §7.3): the
 * step, the ceiling it hit and how long it ran. Either number may be unknown (an older runner, a lost check), and the
 * sentence says so rather than inventing one.
 */
export function stepWallTimeoutSummary(input: {
  stepName: string;
  wallCeilingSeconds: number | null;
  ranMs: number | null;
}): string {
  const ceiling = input.wallCeilingSeconds != null ? formatStepDuration(input.wallCeilingSeconds) : 'an unknown length';
  const ran = input.ranMs != null ? formatStepDuration(input.ranMs / 1000) : 'an unknown time';
  return `STEP_WALL_TIMEOUT: Step "${input.stepName}" ran for ${ran} and hit its wall-clock ceiling of ${ceiling}, `
    + 'so the runner stopped it. This is a time limit, not a failing check: look at the host\'s load, or raise the '
    + 'step\'s timeoutSeconds in the landing policy, before running it again.';
}

/** Maps a terminal candidate state to `project_landing.settled_as` (`project_landing_settled_as_check`, 0436). */
export function candidateSettledAs(state: ProjectLandingCandidateTerminalState): LandingSettledAs {
  switch (state) {
    case 'LANDED':
      return 'LANDED';
    case 'DECLINED':
      return 'DECLINED';
    case 'CONFLICT':
    case 'FAILED':
    case 'CANCELLED':
    case 'SUPERSEDED':
      return 'CANCELLED';
  }
}

/** Candidate integration job kinds introduced by Agent-First Landing Phase 1. */
export const CANDIDATE_JOB_KINDS = [
  'PREPARE_CANDIDATE',
  'LANDING_STEP_SHELL',
  'LAND_CANDIDATE',
] as const;
export type CandidateJobKind = (typeof CANDIDATE_JOB_KINDS)[number];

export function isCandidateJobKind(kind: string): kind is CandidateJobKind {
  return (CANDIDATE_JOB_KINDS as readonly string[]).includes(kind);
}

/** Refusal code when an acting session (`X-Orbit-Session-Id`) calls an owner-interactive candidate door (§9.3). */
export const LANDING_CANDIDATE_OWNER_CHANNEL_ONLY = 'LANDING_CANDIDATE_OWNER_CHANNEL_ONLY';

/** Unconditionally refuses any request carrying an acting agent session (`X-Orbit-Session-Id`) (§9.3). */
export function refuseLandingCandidateActingSession(actingSessionId: string | undefined): void {
  if (actingSessionId !== undefined && actingSessionId.trim() !== '') {
    throw new ForbiddenException({
      code: LANDING_CANDIDATE_OWNER_CHANNEL_ONLY,
      message:
        'Landing candidate approve, decline, and cancel doors are strictly owner-interactive and refuse any request carrying X-Orbit-Session-Id.',
    });
  }
}

/** Read-derived QUIET threshold (§7.3): 15 minutes with no `outputMovedAt` or session/job progress. */
export const STEP_QUIET_THRESHOLD_SECONDS = 15 * 60;

/**
 * Read-derived step liveness (§7.3): when a step is `RUNNING` and `anchor = outputMovedAt ?? fallbackAt`
 * is strictly more than 15 minutes old, returns `{ quiet: true, quietSeconds }`; zero DB writes, zero LLM wakes.
 */
export function computeStepQuiet(
  status: string,
  outputMovedAt: Date | null | undefined,
  now: Date = new Date(),
  fallbackAt?: Date | null,
): { quiet: boolean; quietSeconds: number | null } {
  const anchor = outputMovedAt ?? fallbackAt ?? null;
  if (status !== 'RUNNING' || !anchor) {
    return { quiet: false, quietSeconds: null };
  }
  const idleMs = now.getTime() - anchor.getTime();
  const idleSeconds = Math.max(0, Math.floor(idleMs / 1000));
  if (idleMs > STEP_QUIET_THRESHOLD_SECONDS * 1000) {
    return { quiet: true, quietSeconds: idleSeconds };
  }
  return { quiet: false, quietSeconds: null };
}

/** True when a POLICY_GATE (or verifier) Session row has been released, completed, or deleted. */
export function isPolicySessionEnded(session: {
  finishedAt: Date | null;
  completedAt: Date | null;
  deletedAt: Date | null;
}): boolean {
  return isReleased(session) || session.completedAt !== null || session.deletedAt !== null;
}

export interface CandidateQuietInput {
  state: string;
  createdAt: Date;
  planCreatedAt?: Date | null;
  policySessionId?: string | null;
  policySession?: {
    exists: boolean;
    ended: boolean;
    lastTurnAt?: Date | null;
    updatedAt?: Date | null;
    endedAt?: Date | null;
  } | null;
  activeJob?: {
    heartbeatAt?: Date | null;
    claimedAt?: Date | null;
    createdAt?: Date | null;
  } | null;
  steps?: ReadonlyArray<{
    status: string;
    outputMovedAt: Date | null;
    startedAt: Date | null;
  }>;
}

function idlePastThreshold(
  anchor: Date,
  now: Date,
): { quiet: boolean; quietSeconds: number | null } {
  const idleMs = now.getTime() - anchor.getTime();
  const idleSeconds = Math.max(0, Math.floor(idleMs / 1000));
  if (idleMs > STEP_QUIET_THRESHOLD_SECONDS * 1000) {
    return { quiet: true, quietSeconds: idleSeconds };
  }
  return { quiet: false, quietSeconds: null };
}

/**
 * Full-lifecycle read-derived quiet predicate for a `ProjectLandingCandidate`:
 * - `VERIFYING`: checks `RUNNING` steps via `outputMovedAt ?? startedAt ?? planCreatedAt ?? createdAt`;
 *   if no step is `RUNNING`, checks active job or plan/candidate creation anchor.
 * - `PLANNING` / `JUDGING`: immediately `quiet: true` when `policySessionId` points to a missing or
 *   released/ended session; otherwise measures against `lastTurnAt ?? updatedAt ?? createdAt`.
 * - `PREPARING` / `LANDING`: measures against active job `heartbeatAt ?? claimedAt ?? createdAt ?? candidate.createdAt`.
 * - `AWAITING_OWNER`, `PULL_REQUEST`, and terminal states never report quiet.
 */
export function computeCandidateQuiet(
  input: CandidateQuietInput,
  now: Date = new Date(),
): { quiet: boolean; quietSeconds: number | null } {
  if (input.state === 'VERIFYING') {
    const runningSteps = (input.steps ?? []).filter((s) => s.status === 'RUNNING');
    if (runningSteps.length > 0) {
      let maxQuietSeconds: number | null = null;
      for (const step of runningSteps) {
        const { quiet, quietSeconds } = computeStepQuiet(
          step.status,
          step.outputMovedAt,
          now,
          step.startedAt ?? input.planCreatedAt ?? input.createdAt,
        );
        if (quiet && quietSeconds !== null && (maxQuietSeconds === null || quietSeconds > maxQuietSeconds)) {
          maxQuietSeconds = quietSeconds;
        }
      }
      return maxQuietSeconds !== null
        ? { quiet: true, quietSeconds: maxQuietSeconds }
        : { quiet: false, quietSeconds: null };
    }
    if (!input.activeJob) return { quiet: false, quietSeconds: null };
    const anchor =
      input.activeJob.heartbeatAt
      ?? input.activeJob?.claimedAt
      ?? input.activeJob?.createdAt
      ?? input.planCreatedAt
      ?? input.createdAt;
    return idlePastThreshold(anchor, now);
  }

  if (input.state === 'PLANNING' || input.state === 'JUDGING') {
    if (input.policySessionId && input.policySession && (!input.policySession.exists || input.policySession.ended)) {
      const anchor =
        input.policySession.endedAt
        ?? input.policySession.lastTurnAt
        ?? input.policySession.updatedAt
        ?? input.createdAt;
      const idleSeconds = Math.max(0, Math.floor((now.getTime() - anchor.getTime()) / 1000));
      return { quiet: true, quietSeconds: idleSeconds };
    }
    const anchor =
      input.policySession?.lastTurnAt
      ?? input.policySession?.updatedAt
      ?? input.createdAt;
    return idlePastThreshold(anchor, now);
  }

  if (input.state === 'PREPARING' || input.state === 'LANDING') {
    if (!input.activeJob) return { quiet: false, quietSeconds: null };
    const anchor =
      input.activeJob.heartbeatAt
      ?? input.activeJob?.claimedAt
      ?? input.activeJob?.createdAt
      ?? input.createdAt;
    return idlePastThreshold(anchor, now);
  }

  return { quiet: false, quietSeconds: null };
}

const SHA40_RE = /^[0-9a-f]{40}$/i;

export interface LandTreeGatePreconditions {
  candidate: {
    id: string;
    policyRevision: number;
    candidateCommitSha: string | null;
    candidateTreeSha: string | null;
    gateVerdict: string | null;
  };
  policy: {
    confirmedAt: Date | null;
    policyRevision: number;
    authority: string;
  } | null;
  plan: {
    candidateTreeSha: string;
    requiresOwnerNote: string | null;
  } | null;
  steps: ReadonlyArray<{
    id: string;
    name: string;
    status: string;
  }>;
  mode:
    | { kind: 'AUTOMATIC' }
    | { kind: 'OWNER_APPROVE'; candidateTreeSha: string; policyRevision: number }
    | {
        kind: 'INHERITED_OWNER_APPROVAL';
        approvedAncestors: ReadonlyArray<{
          policyRevision: number;
          riskLevel: string | null;
          ownerApproved: boolean;
        }>;
        childRiskLevel: string;
      };
  /** Overrides `candidate.gateVerdict` when called inside `recordVerdict` as `'PASS'` is being written. */
  effectiveGateVerdict?: string | null;
}

/**
 * Atomically enforces every `land_tree` authority & physics invariant (J2, M7, §7.1, §9.3) before
 * a candidate enters `LANDING` or is handed out to a runner:
 *   1. `policy.confirmedAt !== null`
 *   2. `candidate.policyRevision === policy.policyRevision`
 *   3. `plan.candidateTreeSha === candidate.candidateTreeSha` and every plan step is `PASSED` or `REUSED`
 *   4. `gateVerdict === 'PASS'`
 *   An owner `/approve` also accepts `NEEDS_OWNER` steps and a `NEEDS_OWNER` verdict: the Policy Gate
 *   handed exactly that call to the owner (agent-first-landing.md, approval view), so refusing it here
 *   left the candidate with no way to land.
 *   5. (`authority === 'AUTOMATIC'` with no `requiresOwnerNote`) OR owner `/approve` with matching
 *      `{ candidateTreeSha, policyRevision }` CAS.
 */
export function assertLandTreePreconditions(input: LandTreeGatePreconditions): void {
  const { candidate, policy, plan, steps, mode } = input;
  const verdict = input.effectiveGateVerdict !== undefined ? input.effectiveGateVerdict : candidate.gateVerdict;

  if (!policy || policy.confirmedAt === null) {
    throw new ConflictException({
      code: 'LANDING_POLICY_UNCONFIRMED',
      message: 'Cannot land candidate: project landing policy has not been confirmed by the owner.',
    });
  }
  if (candidate.policyRevision !== policy.policyRevision) {
    throw new ConflictException({
      code: 'LANDING_POLICY_REVISION_MISMATCH',
      message: `Cannot land candidate: candidate policyRevision ${candidate.policyRevision} does not match current policyRevision ${policy.policyRevision}.`,
      candidatePolicyRevision: candidate.policyRevision,
      currentPolicyRevision: policy.policyRevision,
    });
  }
  if (!candidate.candidateCommitSha || !candidate.candidateTreeSha || !SHA40_RE.test(candidate.candidateTreeSha)) {
    throw new ConflictException({
      code: 'CANDIDATE_NOT_PREPARED',
      message: 'Cannot land candidate without a prepared candidateCommitSha and candidateTreeSha.',
    });
  }
  if (!plan || plan.candidateTreeSha !== candidate.candidateTreeSha) {
    throw new ConflictException({
      code: 'CANDIDATE_TREE_MISMATCH',
      message: 'Cannot land candidate: verified InspectionPlan candidateTreeSha does not match candidate.candidateTreeSha (J2).',
      candidateTreeSha: candidate.candidateTreeSha,
      planTreeSha: plan?.candidateTreeSha ?? null,
    });
  }
  const ownerDecides = mode.kind === 'OWNER_APPROVE';
  const unpassed = steps.filter((step) =>
    step.status !== 'PASSED'
    && step.status !== 'REUSED'
    && !(ownerDecides && step.status === 'NEEDS_OWNER'));
  if (unpassed.length > 0) {
    throw new ConflictException({
      code: 'CANDIDATE_STEPS_NOT_PASSED',
      message: `Cannot land candidate: ${unpassed.length} verification step(s) are not PASSED or REUSED (${unpassed.map((s) => `${s.name}:${s.status}`).join(', ')}).`,
    });
  }
  if (verdict !== 'PASS' && !(ownerDecides && verdict === 'NEEDS_OWNER')) {
    throw new ConflictException({
      code: 'CANDIDATE_GATE_VERDICT_REQUIRED',
      message: `Cannot land candidate: Policy Agent gateVerdict must be PASS (got ${verdict ?? 'null'}).`,
      gateVerdict: verdict,
    });
  }

  if (mode.kind === 'AUTOMATIC') {
    if (policy.authority !== 'AUTOMATIC' || plan.requiresOwnerNote !== null) {
      throw new ConflictException({
        code: 'LANDING_OWNER_APPROVAL_REQUIRED',
        message: 'Cannot land automatically: policy requires owner approval or the plan flagged requiresOwnerReview.',
      });
    }
    return;
  }

  if (mode.kind === 'INHERITED_OWNER_APPROVAL') {
    if (!canInheritOwnerApprovalForCatchUp({
      policy,
      childPolicyRevision: candidate.policyRevision,
      childPlan: { riskLevel: mode.childRiskLevel, requiresOwnerNote: plan.requiresOwnerNote },
      approvedAncestors: mode.approvedAncestors,
    })) {
      throw new ConflictException({
        code: 'LANDING_OWNER_APPROVAL_REQUIRED',
        message: 'Cannot inherit owner approval on Smart Catch-Up child: riskLevel increased, requiresOwnerReview is set, or policyRevision changed (M7).',
      });
    }
    return;
  }

  const normalizedTreeSha = mode.candidateTreeSha.trim().toLowerCase();
  if (!SHA40_RE.test(normalizedTreeSha) || !Number.isInteger(mode.policyRevision) || mode.policyRevision < 1) {
    throw new BadRequestException({
      code: 'CANDIDATE_APPROVAL_CAS_INVALID',
      message: 'approve requires a 40-char hex candidateTreeSha and positive integer policyRevision.',
    });
  }
  if (
    normalizedTreeSha !== candidate.candidateTreeSha.toLowerCase()
    || mode.policyRevision !== candidate.policyRevision
    || mode.policyRevision !== policy.policyRevision
  ) {
    throw new ConflictException({
      code: 'CANDIDATE_APPROVAL_CAS_MISMATCH',
      message: 'Approval CAS mismatch: candidateTreeSha or policyRevision does not match the standing candidate/policy.',
      expectedCandidateTreeSha: candidate.candidateTreeSha,
      expectedPolicyRevision: policy.policyRevision,
    });
  }
}

interface UniqueConstraintInspection {
  isUnique: boolean;
  haystack: string;
  fields: Set<string>;
}

function inspectUniqueConstraint(error: unknown): UniqueConstraintInspection | null {
  if (!error || typeof error !== 'object') return null;
  const err = error as {
    code?: unknown;
    message?: unknown;
    meta?: {
      target?: unknown;
      constraint?: unknown;
      driverAdapterError?: {
        cause?: {
          originalCode?: unknown;
          originalMessage?: unknown;
          constraint?: { fields?: unknown } | unknown;
        };
      };
    };
  };
  const driverCause = err.meta?.driverAdapterError?.cause;
  const isUnique =
    err.code === 'P2002'
    || err.code === '23505'
    || driverCause?.originalCode === '23505';
  if (!isUnique) return null;

  const parts: string[] = [];
  if (typeof err.message === 'string') parts.push(err.message);
  if (Array.isArray(err.meta?.target)) parts.push(err.meta!.target.map(String).join(','));
  else if (err.meta?.target != null) parts.push(String(err.meta.target));
  if (err.meta?.constraint != null) {
    parts.push(typeof err.meta.constraint === 'string' ? err.meta.constraint : JSON.stringify(err.meta.constraint));
  }
  if (typeof driverCause?.originalMessage === 'string') parts.push(driverCause.originalMessage);
  if (driverCause?.constraint != null) {
    parts.push(
      typeof driverCause.constraint === 'string'
        ? driverCause.constraint
        : JSON.stringify(driverCause.constraint),
    );
  }

  const fields = new Set<string>();
  const collectFields = (raw: unknown): void => {
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (typeof item === 'string') fields.add(item.trim().toLowerCase());
    }
  };
  collectFields(err.meta?.target);
  if (driverCause?.constraint && typeof driverCause.constraint === 'object') {
    collectFields((driverCause.constraint as { fields?: unknown }).fields);
  }

  return { isUnique: true, haystack: parts.join(' '), fields };
}

/** Detects a J1 unique violation on `project_landing_candidate_landing_serial_key`. */
export function isLandingJ1Conflict(error: unknown): boolean {
  const info = inspectUniqueConstraint(error);
  if (!info) return false;
  if (info.haystack.includes('project_landing_candidate_landing_serial_key')) return true;
  if (info.haystack.includes('project_landing_candidate_active_serial_key')) return false;
  const hasSerialKey = info.fields.has('serial_key') || info.fields.has('serialkey');
  const hasProjectId = info.fields.has('project_id') || info.fields.has('projectid');
  return hasSerialKey && !hasProjectId;
}

/** Detects a single-active-candidate unique violation on `project_landing_candidate_active_serial_key`. */
export function isActiveCandidateSerialKeyConflict(error: unknown): boolean {
  const info = inspectUniqueConstraint(error);
  if (!info) return false;
  if (info.haystack.includes('project_landing_candidate_active_serial_key')) return true;
  const hasSerialKey = info.fields.has('serial_key') || info.fields.has('serialkey');
  const hasProjectId = info.fields.has('project_id') || info.fields.has('projectid');
  return hasSerialKey && hasProjectId;
}

/** Shared owner-facing approval title for an `AWAITING_OWNER` landing candidate (used by signals and open-items). */
export function awaitingOwnerCandidateTitle(candidate: {
  upstreamRef: string;
  sourceTaskIds: readonly string[];
  gateVerdict: string | null;
}): string {
  const targetBranch = branchName(candidate.upstreamRef);
  const taskCount = candidate.sourceTaskIds.length;
  return candidate.gateVerdict === 'NEEDS_OWNER'
    ? `Policy Gate flagged landing into ${targetBranch} for owner review`
    : `Approve landing into ${targetBranch}${taskCount > 0 ? ` (${taskCount} task${taskCount === 1 ? '' : 's'})` : ''}`;
}
