import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import {
  candidateHoldingRef,
  candidatePrepareSerialKey,
  currentPlanSteps,
  landTreePreconditionFailure,
  mayReachOwner,
  verificationOf,
  type CandidateFacts,
  type CandidateVerification,
  type LandTreeRefusal,
} from './landing-candidate';
import { openCandidateFailureItemInTx } from './landing-fix-handoff';
import { followCandidateInTx } from './landing-hold';
import { ownerReviewResolutionFor, settleOwnerReviewItemsInTx } from './landing-owner-review';
import { openCandidateLanding, settleCandidateLanding } from './landing-session';
import { runnersToWakeForJob } from './integration-job-runners';

/**
 * Whether a landing candidate may be in front of the owner, read from the database, and what the
 * platform does with one that may not (docs/landing-agent-first-design.md §2.2 R1-R4, §3.6, §9.2).
 *
 * Every reader decides with `mayReachOwner`, the merge door's own check (`landTreePreconditionFailure`
 * in `OWNER_APPROVE` mode) or a flagged prompt injection, so routing, escalation, the bound question
 * and the merge door cannot disagree.
 */

type Db = Pick<
  Prisma.TransactionClient,
  'projectLandingCandidate' | 'projectLandingPolicy' | 'projectLandingPlan' | 'projectLandingPlanStep'
>;

export interface OwnerReach {
  candidate: CandidateFacts & { projectId: string; ownerId: string };
  /** The owner could merge it: the approve door would accept the candidate's own tree and revision. */
  landable: boolean;
  /** `landable`, or a PROMPT_INJECTION verdict (R3). */
  mayReachOwner: boolean;
  /** Why the merge door would refuse it, null when `landable`. */
  refusal: LandTreeRefusal | null;
  verification: CandidateVerification;
  /** The current policy revision, null when the project has no policy row. */
  currentPolicyRevision: number | null;
  policyConfirmed: boolean;
}

/** Reads one candidate's landability. Null when the candidate does not exist. */
export async function readOwnerReach(db: Db, candidateId: string): Promise<OwnerReach | null> {
  const candidate = await db.projectLandingCandidate.findUnique({
    where: { id: candidateId },
    select: {
      id: true,
      projectId: true,
      ownerId: true,
      state: true,
      policyRevision: true,
      candidateCommitSha: true,
      candidateTreeSha: true,
      gateVerdict: true,
      needsOwnerReason: true,
    },
  });
  if (!candidate) return null;
  const [policy, plan, steps] = await Promise.all([
    db.projectLandingPolicy.findUnique({
      where: { projectId: candidate.projectId },
      select: { confirmedAt: true, policyRevision: true, authority: true },
    }),
    db.projectLandingPlan.findUnique({
      where: { candidateId },
      select: { candidateTreeSha: true, requiresOwnerNote: true },
    }),
    db.projectLandingPlanStep.findMany({
      where: { candidateId },
      select: { id: true, name: true, status: true, finishedAt: true },
    }),
  ]);
  const refusal = landTreePreconditionFailure({
    candidate,
    policy,
    plan,
    steps,
    mode: {
      kind: 'OWNER_APPROVE',
      candidateTreeSha: candidate.candidateTreeSha ?? '',
      policyRevision: candidate.policyRevision,
    },
  });
  return {
    candidate,
    landable: refusal === null,
    mayReachOwner: mayReachOwner(candidate, policy, plan, steps),
    refusal,
    verification: verificationOf(steps),
    currentPolicyRevision: policy?.policyRevision ?? null,
    policyConfirmed: policy?.confirmedAt != null,
  };
}

/** Whether another candidate holds the J1 serial line (`LANDING` on the same `repo#branch`, any project). */
export async function serialLineBusyInTx(
  tx: Prisma.TransactionClient,
  candidate: { id: string; serialKey: string },
): Promise<boolean> {
  const holder = await tx.projectLandingCandidate.findFirst({
    where: { serialKey: candidate.serialKey, state: 'LANDING', id: { not: candidate.id } },
    select: { id: true },
  });
  return holder !== null;
}

/** The names of the current steps that did not finish clean, for the words agents read. */
export function unfinishedStepNames(steps: ReadonlyArray<{ name: string; status: string }>): string[] {
  return currentPlanSteps(steps)
    .filter((s) => !['PASSED', 'REUSED', 'FAST_CARRIED', 'PREEXISTING', 'NEEDS_OWNER'].includes(s.status))
    .map((s) => `${s.name} (${s.status})`);
}

/** The title every VERIFICATION_INCOMPLETE landing-fix item carries. */
export const VERIFICATION_INCOMPLETE_TITLE = 'Agents are fixing a check before this landing can reach the owner';

/**
 * R2: move a candidate the owner may not see to `FAILED` with `VERIFICATION_INCOMPLETE` and open its
 * landing-fix item (the author's task session when one task is to blame and can take it, otherwise the
 * coordinator) in the caller's transaction. The caller holds the candidate row `FOR UPDATE` and has
 * checked the transition; `data` is written with the state change (the gate's verdict, who cleared an
 * injection). Settling the candidate's landing and delivering the item happen after the commit.
 */
export async function failAsVerificationIncompleteInTx(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    detail: string;
    data?: Prisma.ProjectLandingCandidateUpdateInput;
    attributedTaskId?: string | null;
    now: Date;
  },
): Promise<{
  itemId: string;
  routedTo: 'AUTHOR_SESSION' | 'COORDINATOR' | 'OWNER';
  workSessionId: string | null;
  roundsExhausted: boolean;
}> {
  await tx.projectLandingCandidate.update({
    where: { id: input.candidateId },
    data: {
      ...input.data,
      state: 'FAILED',
      failureCode: 'VERIFICATION_INCOMPLETE',
      settledAt: input.now,
    },
    select: { id: true },
  });
  await followCandidateInTx(tx, input.candidateId, input.now);
  // A coordinator-held NEEDS_OWNER item is no longer owed: the candidate left AWAITING_OWNER.
  await settleOwnerReviewItemsInTx(tx, {
    projectId: input.projectId,
    candidateId: input.candidateId,
    resolution: ownerReviewResolutionFor('FAILED'),
    resolvedBy: 'PLATFORM',
    note: 'The landing candidate could not be merged as it stood, so it went to agents to fix (VERIFICATION_INCOMPLETE).',
    now: input.now,
  });
  const steps = await tx.projectLandingPlanStep.findMany({
    where: { candidateId: input.candidateId },
    orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
    select: { kind: true, status: true, integrationJobId: true },
  });
  const anchor = currentPlanSteps(steps)
    .find((s) => s.kind === 'SHELL' && s.status === 'FAILED' && s.integrationJobId)?.integrationJobId ?? null;
  return openCandidateFailureItemInTx(tx, {
    ownerId: input.ownerId,
    projectId: input.projectId,
    candidateId: input.candidateId,
    kind: 'INTEGRATION_CHECK_FAILED',
    failureCode: 'VERIFICATION_INCOMPLETE',
    title: VERIFICATION_INCOMPLETE_TITLE,
    detail: input.detail,
    attributedTaskId: input.attributedTaskId ?? null,
    retryAnchorJobId: anchor,
    now: input.now,
  });
}

export interface RegateResult {
  /** The waiting candidates superseded, with the landing each one settles after the commit. */
  superseded: Array<{ candidateId: string; landingId: string; replacedBy: string }>;
  /** The runners to wake for the replacements' PREPARE_CANDIDATE jobs. */
  wakeRunnerIds: string[];
}

/**
 * R4 / §3.6: in the transaction that moves a project's landing policy revision, re-gate every
 * `AWAITING_OWNER` or `QUEUED_TO_LAND` candidate of the project that was gated under an older revision.
 * Each one is superseded and resubmitted — a new `PREPARING` candidate over the same tasks and commits, on the
 * current revision, through the same `PREPARE_CANDIDATE` path a submission takes — so the owner is
 * never left holding a Merge the approve door refuses (`LANDING_POLICY_REVISION_MISMATCH`). Steps that
 * passed on the same tree can be `REUSED` by the new plan. A coordinator's NEEDS_OWNER item is settled
 * as moved on; an owner question bound to the old candidate answers STALE.
 *
 * The caller must already hold the project row lock and have written the new revision. Idempotent: a
 * candidate on the current revision is left alone.
 */
export async function regateWaitingCandidatesInTx(
  tx: Prisma.TransactionClient,
  input: { ownerId: string; projectId: string; now: Date },
): Promise<RegateResult> {
  const policy = await tx.projectLandingPolicy.findUnique({
    where: { projectId: input.projectId },
    select: { policyRevision: true },
  });
  if (!policy) return { superseded: [], wakeRunnerIds: [] };
  const waiting = await tx.$queryRaw<Array<{
    id: string;
    codebaseId: string;
    landingId: string;
    serialKey: string;
    upstreamRef: string;
    sourceTaskIds: string[];
    sourceCommits: Prisma.JsonValue;
  }>>`
    SELECT "id", "codebase_id" AS "codebaseId", "landing_id" AS "landingId", "serial_key" AS "serialKey",
           "upstream_ref" AS "upstreamRef", "source_task_ids" AS "sourceTaskIds", "source_commits" AS "sourceCommits"
      FROM "project_landing_candidate"
     WHERE "project_id" = ${input.projectId}::uuid
       AND "owner_id" = ${input.ownerId}::uuid
       AND "state" IN ('AWAITING_OWNER', 'QUEUED_TO_LAND')
       AND "policy_revision" < ${policy.policyRevision}
     ORDER BY "created_at", "id"
       FOR UPDATE`;
  if (waiting.length === 0) return { superseded: [], wakeRunnerIds: [] };

  const project = await tx.project.findFirst({
    where: { id: input.projectId, ownerId: input.ownerId },
    select: { coordinatorSessionId: true },
  });
  const result: RegateResult = { superseded: [], wakeRunnerIds: [] };
  for (const old of waiting) {
    // A waiting candidate has no running check, so superseding it is one row; the guard keeps a racing
    // approval or promotion (which also locks the row) from being overwritten.
    const moved = await tx.projectLandingCandidate.updateMany({
      where: { id: old.id, state: { in: ['AWAITING_OWNER', 'QUEUED_TO_LAND'] } },
      data: { state: 'SUPERSEDED', settledAt: input.now },
    });
    if (moved.count === 0) continue;
    await tx.projectLandingPlanStep.updateMany({
      where: { candidateId: old.id, status: { in: ['PENDING', 'RUNNING', 'INCONCLUSIVE'] } },
      data: { status: 'CANCELLED', summary: 'SUPERSEDED: the landing policy revision changed', finishedAt: input.now },
    });
    await tx.projectIntegrationJob.updateMany({
      where: { landingId: old.landingId, state: 'QUEUED' },
      data: { state: 'CANCELLED', finishedAt: input.now, updatedAt: input.now },
    });
    await followCandidateInTx(tx, old.id, input.now);
    await settleOwnerReviewItemsInTx(tx, {
      projectId: input.projectId,
      candidateId: old.id,
      resolution: ownerReviewResolutionFor('SUPERSEDED'),
      resolvedBy: 'PLATFORM',
      note: 'The landing policy changed while this candidate waited, so Orbit verifies it again under the new policy.',
      now: input.now,
    });

    // The host the old candidate was prepared on prepares its replacement.
    const prepared = await tx.projectIntegrationJob.findFirst({
      where: { landingId: old.landingId, kind: 'PREPARE_CANDIDATE' },
      orderBy: { createdAt: 'desc' },
      select: { sessionId: true },
    });
    const hostSessionId = prepared?.sessionId ?? project?.coordinatorSessionId ?? null;
    const landing = await openCandidateLanding(tx, {
      ownerId: input.ownerId,
      projectId: input.projectId,
      codebaseId: old.codebaseId,
    });
    const candidateId = randomUUID();
    const candidateRef = candidateHoldingRef(candidateId);
    await tx.projectLandingCandidate.create({
      data: {
        id: candidateId,
        projectId: input.projectId,
        ownerId: input.ownerId,
        codebaseId: old.codebaseId,
        landingId: landing.id,
        serialKey: old.serialKey,
        policyRevision: policy.policyRevision,
        upstreamRef: old.upstreamRef,
        sourceTaskIds: old.sourceTaskIds,
        sourceCommits: (old.sourceCommits ?? []) as Prisma.InputJsonValue,
        baseSha: null,
        candidateRef,
        state: 'PREPARING',
      },
      select: { id: true },
    });
    const prepareJobId = randomUUID();
    await tx.projectIntegrationJob.create({
      data: {
        id: prepareJobId,
        projectId: input.projectId,
        ownerId: input.ownerId,
        codebaseId: old.codebaseId,
        kind: 'PREPARE_CANDIDATE',
        generation: 1,
        sessionId: hostSessionId,
        landingId: landing.id,
        serialKey: candidatePrepareSerialKey(candidateId),
        targetRef: candidateRef,
        upstreamRef: old.upstreamRef,
        sourceRef: candidateRef,
        state: 'QUEUED',
        idempotencyKey: `ij:v1:PREPARE_CANDIDATE:${candidateId}:1`,
      },
      select: { id: true },
    });
    result.superseded.push({ candidateId: old.id, landingId: old.landingId, replacedBy: candidateId });
    for (const runnerId of await runnersToWakeForJob(tx, prepareJobId)) {
      if (!result.wakeRunnerIds.includes(runnerId)) result.wakeRunnerIds.push(runnerId);
    }
  }
  return result;
}

/** After a re-gate commits: settle each superseded candidate's landing (session rank 30, so never in the transaction). */
export async function settleRegatedLandings(
  db: Parameters<typeof settleCandidateLanding>[0],
  result: RegateResult,
): Promise<void> {
  for (const old of result.superseded) {
    await settleCandidateLanding(db, old.landingId).catch(() => false);
  }
}
