import { BadRequestException } from '@nestjs/common';
import type { Prisma, ProjectLandingPlanStep } from '@prisma/client';
import type { LandingFastCarryAttestRequest, LandingFastCarryOffer, LandingFastCarryRunnerProof } from '@orbit/shared';
import { candidateHoldingRef, currentPlanSteps, fastCarriedCandidateId } from './landing-candidate';

/**
 * FAST_REBASE_AND_LAND on the platform's side (docs/design/parallel-landing-queue.md §1.2, §3.9). When its target
 * moved without touching anything a checked candidate depends on, the runner carries the candidate onto the new tip
 * (`landing_fast_carry.go` decides, by the repository's own `.orbit/landing-scopes.json`), and
 * `LandingCandidateService.attestFastCarry` records what came out as a candidate of its own before anything is pushed.
 *
 * Here is the part of that with no database in it: when a carry is offered, what the runner's request has to say, and
 * what becomes of the plan's steps.
 */

const SHA40 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** As many of the target's changed paths as the runner lists (`fastCarryMaxPaths`). */
const MAX_PROOF_PATHS = 200;
const MAX_PROOF_SCOPES = 200;
const MAX_PROOF_STRING = 4096;

/** What `project_landing_candidate.fast_carry_proof` holds (migration 2376). */
export interface FastCarryProof extends LandingFastCarryRunnerProof {
  /** The commit and tree the checks ran on: the candidate this one was carried from, which `catch_up_from_id` names. */
  verifiedCommitSha: string;
  verifiedTreeSha: string;
}

/**
 * What a LAND_CANDIDATE is handed so that it may carry its candidate. Null when any move of the target sends the
 * candidate through its checks again: its reviewer said everything can change what the plan proves, somebody tried to
 * steer that reviewer (§9.1), or it was carried once already, so that the checks behind a carried candidate are always
 * its parent's.
 */
export function fastCarryOffer(
  candidate: {
    id: string;
    baseSha: string | null;
    needsOwnerReason: string | null;
    fastCarried: boolean;
    queuedBy?: string | null;
    policyRevision?: number;
    candidatePatchDigest?: string | null;
    approvedPatchDigest?: string | null;
    approvedPolicyRevision?: number | null;
    approvedAt?: Date | null;
    approvedNeedsOwnerReason?: string | null;
  },
  plan: { scopeWidenedToAll: boolean } | null,
): LandingFastCarryOffer | null {
  if (candidate.fastCarried || !candidate.baseSha || candidate.needsOwnerReason === 'PROMPT_INJECTION') return null;
  if (!plan || plan.scopeWidenedToAll) return null;
  // Durable approval carry-over (§1.3): an owner-approved candidate is offered fast-carry only when its
  // durable patch digest and policy revision match the candidate and no PROMPT_INJECTION is attached.
  if (candidate.queuedBy === 'OWNER' || candidate.queuedBy === 'INHERITED_OWNER_APPROVAL') {
    if (
      candidate.approvedAt == null
      || !candidate.approvedPatchDigest
      || candidate.candidatePatchDigest !== candidate.approvedPatchDigest
      || candidate.approvedPolicyRevision !== candidate.policyRevision
      || candidate.approvedNeedsOwnerReason === 'PROMPT_INJECTION'
    ) {
      return null;
    }
  }
  return { baseSha: candidate.baseSha, candidateRef: candidateHoldingRef(fastCarriedCandidateId(candidate.id)) };
}

/** The runner's request with nothing in it but what is recorded, or 400 when any of that is missing or malformed. */
export function fastCarryAttestOf(body: LandingFastCarryAttestRequest): LandingFastCarryAttestRequest {
  const invalid = (what: string) => new BadRequestException({
    code: 'INVALID_FAST_CARRY', message: `A fast-carry attestation needs ${what}.`,
  });
  const text = (value: unknown, pattern: RegExp, field: string): string => {
    if (typeof value !== 'string' || !pattern.test(value)) throw invalid(`a valid ${field}`);
    return value;
  };
  const count = (value: unknown, field: string): number => {
    if (!Number.isSafeInteger(value) || (value as number) < 0) throw invalid(`a valid ${field}`);
    return value as number;
  };
  const list = (value: unknown, max: number, field: string): string[] => {
    if (!Array.isArray(value) || value.length > max
      || !value.every((item) => typeof item === 'string' && item !== '' && item.length <= MAX_PROOF_STRING)) {
      throw invalid(`at most ${max} ${field}`);
    }
    return [...value];
  };
  const proof: Partial<LandingFastCarryRunnerProof> = body?.proof ?? {};
  const candidatePatchDigest = body?.candidatePatchDigest !== undefined
    ? text(body.candidatePatchDigest, SHA256, 'candidatePatchDigest')
    : undefined;
  return {
    leaseOwner: text(body?.leaseOwner, /^.+$/s, 'leaseOwner'),
    claimGeneration: text(body?.claimGeneration, /^\d{1,19}$/, 'claimGeneration'),
    fromBaseSha: text(body?.fromBaseSha, SHA40, 'fromBaseSha'),
    toBaseSha: text(body?.toBaseSha, SHA40, 'toBaseSha'),
    fromCandidateCommitSha: text(body?.fromCandidateCommitSha, SHA40, 'fromCandidateCommitSha'),
    fromCandidateTreeSha: text(body?.fromCandidateTreeSha, SHA40, 'fromCandidateTreeSha'),
    candidateCommitSha: text(body?.candidateCommitSha, SHA40, 'candidateCommitSha'),
    candidateTreeSha: text(body?.candidateTreeSha, SHA40, 'candidateTreeSha'),
    ...(candidatePatchDigest !== undefined ? { candidatePatchDigest } : {}),
    proof: {
      scopesBlobSha: text(proof.scopesBlobSha, SHA40, 'proof.scopesBlobSha'),
      candidateScopes: list(proof.candidateScopes, MAX_PROOF_SCOPES, 'proof.candidateScopes'),
      candidateFilesChanged: count(proof.candidateFilesChanged, 'proof.candidateFilesChanged'),
      candidateDeltaDigest: text(proof.candidateDeltaDigest, SHA256, 'proof.candidateDeltaDigest'),
      upstreamScopes: list(proof.upstreamScopes, MAX_PROOF_SCOPES, 'proof.upstreamScopes'),
      upstreamFilesChanged: count(proof.upstreamFilesChanged, 'proof.upstreamFilesChanged'),
      upstreamDeltaDigest: text(proof.upstreamDeltaDigest, SHA256, 'proof.upstreamDeltaDigest'),
      upstreamPaths: list(proof.upstreamPaths, MAX_PROOF_PATHS, 'proof.upstreamPaths'),
    },
  };
}

/**
 * A carried candidate's plan steps: its parent's current ones. One that passed is FAST_CARRIED and cites the receipt
 * it stands on, which is the original one when the parent only reused it. One that the baseline view or the owner
 * excused (PREEXISTING, NEEDS_OWNER) keeps saying so: a carry never turns it into a pass.
 */
export function carriedPlanSteps(
  parent: { baseSha: string | null; steps: readonly ProjectLandingPlanStep[] },
  child: { planId: string; candidateId: string; ownerId: string; finishedAt: Date },
): Prisma.ProjectLandingPlanStepCreateManyInput[] {
  return currentPlanSteps(parent.steps).map((step) => ({
    ...child,
    stageIndex: step.stageIndex,
    kind: step.kind,
    name: step.name,
    why: step.why,
    spec: step.spec as Prisma.InputJsonValue,
    fromHardGuardrail: step.fromHardGuardrail,
    status: step.status === 'PASSED' || step.status === 'REUSED' ? 'FAST_CARRIED' : step.status,
    reusedStepId: step.reusedStepId ?? step.id,
    originalReceiptBaseSha: step.originalReceiptBaseSha ?? parent.baseSha,
    exitCode: step.exitCode,
    summary: step.summary,
    evidenceFileIds: step.evidenceFileIds as Prisma.InputJsonValue,
    baselineOutcome: step.baselineOutcome,
    baselineExitCode: step.baselineExitCode,
    baselineSummary: step.baselineSummary,
  }));
}
