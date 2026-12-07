import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import {
  PROJECT_LANDING_CANDIDATE_STATES,
  PROJECT_LANDING_CANDIDATE_TERMINAL_STATES,
  type ProjectLandingCandidateState,
  type ProjectLandingCandidateTerminalState,
} from '@orbit/shared';
import type { LandingSettledAs } from './landing-session';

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
  'TARGET_MOVED_EXHAUSTED',
  'CHECK_FAILED',
  'CHECK_MUTATED_TREE',
  'VERIFIER_FAILED',
  'VERDICT_FAIL',
  'PREPARE_ERROR',
  'LAND_ERROR',
  'PULL_REQUEST_CLOSED',
  'PULL_REQUEST_HEAD_CHANGED',
] as const;
export type CandidateFailureCode = (typeof CANDIDATE_FAILURE_CODES)[number];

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
