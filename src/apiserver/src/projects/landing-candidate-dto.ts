import type {
  BaselineOutcome,
  GateVerdict,
  LandingDeclineReasonKind,
  LandingPlanRiskLevel,
  LandingPlanStepKind,
  LandingPlanStepStatus,
  ProjectLandingCandidateDto,
  ProjectLandingCandidateState,
  ProjectLandingPlanAmendmentDto,
  ProjectLandingPlanDto,
  ProjectLandingPlanStepDto,
} from '@orbit/shared';
import { isQueuedOwnerApproval, isQueuedPass, ownerReviewHolderOf } from './landing-owner-review';
import type { Prisma } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import { isInFlightJobState } from './in-flight-job-states';
import {
  computeCandidateQuiet,
  computeStepQuiet,
  isPolicySessionEnded,
  isTerminalCandidateState,
  ownerActionsFor,
  verificationOf,
} from './landing-candidate';
import type { CandidateHold } from './landing-hold-view';
import { landedPicturesOf } from './landing-evidence-pictures';
import { PULL_REQUEST_VIEW_SELECT, pullRequestViewOf } from './pull-request-landing';

export interface LandingCandidateHydrationRow {
  id: string;
  projectId: string;
  codebaseId: string;
  landingId: string;
  serialKey: string;
  policyRevision: number;
  upstreamRef: string;
  sourceTaskIds: string[];
  sourceCommits: Prisma.JsonValue;
  baseSha: string | null;
  candidateCommitSha: string | null;
  candidateTreeSha: string | null;
  candidateRef: string | null;
  state: string;
  failureCode: string | null;
  catchUpFromId: string | null;
  catchUpAttempt: number;
  policySessionId: string | null;
  policyRetryCount: number;
  gateVerdict: string | null;
  gateSummary: string | null;
  ownerReviewHolder?: string | null;
  needsOwnerReason?: string | null;
  declineReason?: string | null;
  declineReasonKind?: string | null;
  decidedById?: string | null;
  ownerBrief?: string | null;
  planAmendCount?: number;
  queuedToLandAt?: Date | null;
  queuedBy?: string | null;
  fastCarried?: boolean;
  fastCarryFromBaseSha?: string | null;
  candidatePatchDigest?: string | null;
  approvedAt?: Date | null;
  pullRequestId: string | null;
  landedSha: string | null;
  createdAt: Date;
  settledAt: Date | null;
}

export interface HydrateLandingCandidateDtosOptions {
  now?: Date;
  landingSessionIdById?: ReadonlyMap<string, string | null>;
  pullRequestById?: ReadonlyMap<string, NonNullable<ProjectLandingCandidateDto['pullRequest']>>;
  /** What each says about a hold on its branch, for the one who reads (`candidateHolds`). */
  holdById?: ReadonlyMap<string, CandidateHold>;
}

type HydrationPrisma = Pick<
  PrismaService,
  | 'projectLandingPolicy'
  | 'projectLandingPlan'
  | 'projectLandingPlanStep'
  | 'projectLanding'
  | 'githubPullRequest'
  | 'session'
  | 'projectIntegrationJob'
  | '$queryRaw'
  | 'task'
>;

function pickActiveJobForCandidate<
  T extends { landingId: string | null; state: string; heartbeatAt: Date | null; claimedAt: Date | null; createdAt: Date },
>(jobs: readonly T[]): T | null {
  if (jobs.length === 0) return null;
  let best = jobs[0]!;
  for (let i = 1; i < jobs.length; i += 1) {
    const job = jobs[i]!;
    const bestRunning = best.state === 'RUNNING' ? 1 : 0;
    const jobRunning = job.state === 'RUNNING' ? 1 : 0;
    if (jobRunning !== bestRunning) {
      if (jobRunning > bestRunning) best = job;
      continue;
    }
    const bestAt = (best.heartbeatAt ?? best.claimedAt ?? best.createdAt).getTime();
    const jobAt = (job.heartbeatAt ?? job.claimedAt ?? job.createdAt).getTime();
    if (jobAt > bestAt) best = job;
  }
  return best;
}

/** The recorded NEEDS_OWNER reason kind (2287); null for every other verdict and for an unknown spelling. */
function needsOwnerReasonOf(
  gateVerdict: string | null,
  raw: string | null | undefined,
): ProjectLandingCandidateDto['needsOwnerReason'] {
  if (gateVerdict !== 'NEEDS_OWNER') return null;
  return raw === 'PROMPT_INJECTION' || raw === 'OWNER_JUDGMENT' ? raw : null;
}

/** The recorded decline reason kind (2293); null when none was recorded (a decline before 2293). */
function declineReasonKindOf(raw: string | null | undefined): LandingDeclineReasonKind | null {
  return raw === 'DO_NOT_LAND' || raw === 'NEEDS_CHANGES' ? raw : null;
}

/**
 * For each DECLINED or SUPERSEDED candidate: the newest candidate created after it in the same project,
 * under the same owner and for the same target (`upstream_ref`), whose `source_task_ids` overlap its
 * own — the work resubmitted in its place. One query, one indexed lookup per declined candidate; no column.
 */
async function replacementsOf(
  prisma: Pick<PrismaService, '$queryRaw'>,
  ownerId: string,
  declinedIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = await prisma.$queryRaw<Array<{ declinedId: string; replacementId: string }>>`
    SELECT d."id" AS "declinedId", r."id" AS "replacementId"
      FROM "project_landing_candidate" d
      CROSS JOIN LATERAL (
        SELECT c."id"
          FROM "project_landing_candidate" c
         WHERE c."project_id" = d."project_id"
           AND c."owner_id" = d."owner_id"
           AND c."upstream_ref" = d."upstream_ref"
           AND c."source_task_ids" && d."source_task_ids"
           AND (c."created_at", c."id") > (d."created_at", d."id")
         ORDER BY c."created_at" DESC, c."id" DESC
         LIMIT 1
      ) r
     WHERE d."id" = ANY(${[...declinedIds]}::uuid[])
       AND d."owner_id" = ${ownerId}::uuid`;
  return new Map(rows.map((row) => [row.declinedId, row.replacementId]));
}

async function queuePositionsOf(
  prisma: Pick<PrismaService, '$queryRaw'>,
  serialKeys: readonly string[],
): Promise<Map<string, { queuePosition: number; queueLength: number }>> {
  if (serialKeys.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ id: string; queuePosition: number; queueLength: number }>>`
    SELECT "id",
           ROW_NUMBER() OVER (PARTITION BY "serial_key" ORDER BY "queued_to_land_at" ASC, "id" ASC)::int AS "queuePosition",
           COUNT(*) OVER (PARTITION BY "serial_key")::int AS "queueLength"
      FROM "project_landing_candidate"
     WHERE "state" = 'QUEUED_TO_LAND'
       AND "serial_key" = ANY(${[...serialKeys]}::text[])`;
  return new Map(rows.map((r) => [r.id, { queuePosition: Number(r.queuePosition), queueLength: Number(r.queueLength) }]));
}

/**
 * Shared read-model hydration for `ProjectLandingCandidateDto[]`: loads plans, steps, landing
 * container session ids, pull requests, policy-gate sessions, in-flight jobs, and FIFO queue
 * positions in bounded batch queries, and computes full-lifecycle step + candidate quiet status
 * without writing to the DB.
 */
export async function hydrateLandingCandidateDtos(
  prisma: HydrationPrisma,
  ownerId: string,
  rows: readonly LandingCandidateHydrationRow[],
  options: HydrateLandingCandidateDtosOptions = {},
): Promise<ProjectLandingCandidateDto[]> {
  if (rows.length === 0) return [];
  // Expose real stored state (including QUEUED_TO_LAND), while keeping approvalQueued / landingQueued
  // populated for rolling-deploy compatibility with older installed clients.
  const candidates = rows.map((row) => ({
    ...row,
    approvalQueued: isQueuedOwnerApproval(row),
    landingQueued: isQueuedPass(row),
  }));
  const queuedSerialKeys = [
    ...new Set(candidates.filter((c) => c.state === 'QUEUED_TO_LAND').map((c) => c.serialKey)),
  ];
  const now = options.now ?? new Date();
  const candidateIds = candidates.map((c) => c.id);
  const missingLandingIds = candidates
    .map((c) => c.landingId)
    .filter((id) => !options.landingSessionIdById?.has(id));
  const missingPrIds = [
    ...new Set(
      candidates
        .map((c) => c.pullRequestId)
        .filter((id): id is string => id !== null && !options.pullRequestById?.has(id)),
    ),
  ];
  const policySessionIds = [
    ...new Set(
      candidates
        .filter((c) => c.policySessionId !== null && (c.state === 'PLANNING' || c.state === 'JUDGING'))
        .map((c) => c.policySessionId!),
    ),
  ];
  const jobCheckLandingIds = [
    ...new Set(
      candidates
        .filter((c) => c.state === 'PREPARING' || c.state === 'VERIFYING' || c.state === 'LANDING' || c.state === 'PULL_REQUEST')
        .map((c) => c.landingId),
    ),
  ];

  const declinedIds = candidates.filter((c) => c.state === 'DECLINED' || c.state === 'SUPERSEDED').map((c) => c.id);
  const awaitingOwnerProjectIds = [
    ...new Set(candidates.filter((c) => c.state === 'AWAITING_OWNER').map((c) => c.projectId)),
  ];

  const sourceTaskIds = [...new Set(candidates.flatMap((c) => c.sourceTaskIds))];

  const [plans, steps, landings, prs, policySessions, activeJobs, replacements, policies, queuePositions, sourceTaskRows] = await Promise.all([
    prisma.projectLandingPlan.findMany({
      where: { candidateId: { in: candidateIds }, ownerId },
    }),
    prisma.projectLandingPlanStep.findMany({
      where: { candidateId: { in: candidateIds }, ownerId },
      orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
    }),
    missingLandingIds.length > 0
      ? prisma.projectLanding.findMany({
          where: { id: { in: missingLandingIds }, ownerId },
          select: { id: true, sessionId: true },
        })
      : Promise.resolve([]),
    missingPrIds.length > 0
      ? prisma.githubPullRequest.findMany({
          where: { id: { in: missingPrIds }, ownerId },
          select: { id: true, ...PULL_REQUEST_VIEW_SELECT },
        })
      : Promise.resolve([]),
    policySessionIds.length > 0
      ? prisma.session.findMany({
          where: { id: { in: policySessionIds }, ownerId },
          select: {
            id: true,
            finishedAt: true,
            completedAt: true,
            deletedAt: true,
            lastTurnAt: true,
            updatedAt: true,
          },
        })
      : Promise.resolve([]),
    jobCheckLandingIds.length > 0
      ? prisma.projectIntegrationJob.findMany({
          where: {
            landingId: { in: jobCheckLandingIds },
            ownerId,
            kind: { in: ['PREPARE_CANDIDATE', 'LANDING_STEP_SHELL', 'LAND_CANDIDATE'] },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: {
            landingId: true,
            kind: true,
            id: true,
            state: true,
            heartbeatAt: true,
            claimedAt: true,
            createdAt: true,
          },
        })
      : Promise.resolve([]),
    declinedIds.length > 0 ? replacementsOf(prisma, ownerId, declinedIds) : Promise.resolve(new Map<string, string>()),
    awaitingOwnerProjectIds.length > 0
      ? prisma.projectLandingPolicy.findMany({
          where: { projectId: { in: awaitingOwnerProjectIds }, ownerId },
          select: { projectId: true, confirmedAt: true, policyRevision: true, authority: true },
        })
      : Promise.resolve([]),
    queuedSerialKeys.length > 0
      ? queuePositionsOf(prisma, queuedSerialKeys)
      : Promise.resolve(new Map<string, { queuePosition: number; queueLength: number }>()),
    sourceTaskIds.length > 0
      ? prisma.task.findMany({
          where: { id: { in: sourceTaskIds }, ownerId },
          select: { id: true, title: true },
        })
      : Promise.resolve([]),
  ]);
  const landed = candidates.filter((c) => c.state === 'LANDED');
  const pictures = await landedPicturesOf(prisma, ownerId, landed, steps);
  const taskTitleById = new Map(sourceTaskRows.map((task) => [task.id, task.title]));

  const planByCandidate = new Map(plans.map((p) => [p.candidateId, p]));
  const stepsByPlan = new Map<string, typeof steps>();
  for (const step of steps) {
    const list = stepsByPlan.get(step.planId) ?? [];
    list.push(step);
    stepsByPlan.set(step.planId, list);
  }
  const landingSessionById = new Map<string, string | null>(options.landingSessionIdById ?? []);
  for (const landing of landings) {
    landingSessionById.set(landing.id, landing.sessionId);
  }
  const prById = new Map<string, NonNullable<ProjectLandingCandidateDto['pullRequest']>>(
    options.pullRequestById ?? [],
  );
  for (const pr of prs) {
    prById.set(pr.id, pullRequestViewOf(pr));
  }
  const policySessionById = new Map(policySessions.map((s) => [s.id, s]));
  const policyByProject = new Map(policies.map((p) => [p.projectId, p]));
  const jobsByLandingId = new Map<string, typeof activeJobs>();
  for (const job of activeJobs) {
    if (!job.landingId) continue;
    const list = jobsByLandingId.get(job.landingId) ?? [];
    list.push(job);
    jobsByLandingId.set(job.landingId, list);
  }

  return candidates.map((c): ProjectLandingCandidateDto => {
    const planRow = planByCandidate.get(c.id);
    const planStepsRows = planRow ? (stepsByPlan.get(planRow.id) ?? []) : [];
    const planDto: ProjectLandingPlanDto | null = planRow
      ? {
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
          revision: planRow.revision,
          amendments: Array.isArray(planRow.amendments)
            ? (planRow.amendments as unknown as ProjectLandingPlanAmendmentDto[])
            : [],
          origin: planRow.origin === 'FAST_CARRY_ATTESTED' ? 'FAST_CARRY_ATTESTED' : 'POLICY_GATE',
          createdAt: planRow.createdAt.toISOString(),
          steps: planStepsRows.map((s): ProjectLandingPlanStepDto => {
            const { quiet, quietSeconds } = computeStepQuiet(
              s.status,
              s.outputMovedAt,
              now,
              s.startedAt ?? planRow.createdAt ?? c.createdAt,
            );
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
              baseline: s.baselineOutcome
                ? {
                    outcome: s.baselineOutcome as BaselineOutcome,
                    // A step carried from another candidate was compared on that one's base.
                    baseSha7: (s.originalReceiptBaseSha ?? c.baseSha ?? '').slice(0, 7),
                    exitCode: s.baselineExitCode,
                    summary: s.baselineSummary,
                  }
                : null,
              planRevision: s.planRevision,
              amendedByStepId: s.amendedByStepId,
            };
          }),
        }
      : null;

    const psRow = c.policySessionId ? policySessionById.get(c.policySessionId) : undefined;
    const policySession =
      c.policySessionId !== null && (c.state === 'PLANNING' || c.state === 'JUDGING')
        ? psRow
          ? {
              exists: true,
              ended: isPolicySessionEnded(psRow),
              lastTurnAt: psRow.lastTurnAt,
              updatedAt: psRow.updatedAt,
              endedAt: psRow.deletedAt ?? psRow.completedAt ?? psRow.finishedAt,
            }
          : {
              exists: false,
              ended: true,
            }
        : null;

    const stageJobs = (jobsByLandingId.get(c.landingId) ?? []).filter(job => {
      if (c.state === 'PREPARING') return job.kind === 'PREPARE_CANDIDATE';
      if (c.state === 'LANDING' || c.state === 'PULL_REQUEST') return job.kind === 'LAND_CANDIDATE';
      return c.state === 'VERIFYING' && planStepsRows.some(step =>
        step.status === 'RUNNING' && step.integrationJobId === job.id);
    });
    const currentJobs = c.state === 'VERIFYING' ? stageJobs : stageJobs.slice(0, 1);
    const activeJob = pickActiveJobForCandidate(currentJobs.filter(job => isInFlightJobState(job.state)));
    const currentJob = activeJob ?? currentJobs[0];
    const { quiet, quietSeconds } = computeCandidateQuiet(
      {
        state: c.state,
        createdAt: c.createdAt,
        planCreatedAt: planRow?.createdAt ?? null,
        policySessionId: c.policySessionId,
        policySession,
        activeJob,
        steps: planStepsRows,
      },
      now,
    );

    // The merge door's own check (docs/landing-agent-first-design.md §2.3): ownerActions.merge is exactly what approveCandidate would accept.
    const ownerActions = ownerActionsFor(
      {
        id: c.id,
        state: c.state,
        policyRevision: c.policyRevision,
        candidateCommitSha: c.candidateCommitSha,
        candidateTreeSha: c.candidateTreeSha,
        gateVerdict: c.gateVerdict,
        needsOwnerReason: c.needsOwnerReason ?? null,
      },
      policyByProject.get(c.projectId) ?? null,
      planRow ? { candidateTreeSha: planRow.candidateTreeSha, requiresOwnerNote: planRow.requiresOwnerNote } : null,
      planStepsRows,
    );
    // No plan yet means no check has run: in progress until the candidate settles without one.
    const verification = planRow
      ? verificationOf(planStepsRows)
      : isTerminalCandidateState(c.state) ? 'INCOMPLETE' : 'IN_PROGRESS';

    const sourceTasks = c.sourceTaskIds.flatMap((id) => {
      const title = taskTitleById.get(id);
      return title === undefined ? [] : [{ id, title }];
    });

    return {
      id: c.id,
      projectId: c.projectId,
      codebaseId: c.codebaseId,
      landingId: c.landingId,
      currentJobId: currentJob?.id ?? null,
      currentJobState: currentJob?.state ?? null,
      landingSessionId: landingSessionById.get(c.landingId) ?? null,
      serialKey: c.serialKey,
      policyRevision: c.policyRevision,
      upstreamRef: c.upstreamRef,
      sourceTaskIds: c.sourceTaskIds,
      sourceTasks,
      ...(c.state === 'LANDED'
        ? {
            sourceTaskTitles: sourceTasks.map((task) => task.title),
            evidencePictures: pictures.get(c.id) ?? [],
          }
        : {}),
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
      reviewHolder: c.state === 'AWAITING_OWNER' ? ownerReviewHolderOf(c.ownerReviewHolder) : null,
      needsOwnerReason: needsOwnerReasonOf(c.gateVerdict, c.needsOwnerReason),
      declineReason: c.state === 'DECLINED' ? (c.declineReason ?? null) : null,
      declineReasonKind: c.state === 'DECLINED' ? declineReasonKindOf(c.declineReasonKind) : null,
      decidedById: c.state === 'DECLINED' ? (c.decidedById ?? null) : null,
      replacedByCandidateId: c.state === 'DECLINED' || c.state === 'SUPERSEDED' ? (replacements.get(c.id) ?? null) : null,
      pullRequestId: c.pullRequestId,
      pullRequest: c.pullRequestId ? (prById.get(c.pullRequestId) ?? null) : null,
      landedSha: c.landedSha,
      quiet,
      quietSeconds,
      createdAt: c.createdAt.toISOString(),
      settledAt: c.settledAt?.toISOString() ?? null,
      plan: planDto,
      verification,
      ownerActions,
      ownerBrief: c.ownerBrief ?? null,
      planAmendCount: c.planAmendCount ?? 0,
      approvalQueued: c.approvalQueued,
      ...(c.landingQueued ? { landingQueued: true } : {}),
      queuedToLandAt: c.queuedToLandAt?.toISOString() ?? null,
      queuePosition: c.state === 'QUEUED_TO_LAND' ? (queuePositions.get(c.id)?.queuePosition ?? null) : null,
      queueLength: c.state === 'QUEUED_TO_LAND' ? (queuePositions.get(c.id)?.queueLength ?? null) : null,
      queuedBy: c.queuedBy === 'OWNER' || c.queuedBy === 'AUTOMATIC' || c.queuedBy === 'INHERITED_OWNER_APPROVAL'
        ? c.queuedBy
        : null,
      fastCarried: Boolean(c.fastCarried),
      fastCarryFromBaseSha: c.fastCarryFromBaseSha ?? null,
      candidatePatchDigest: c.candidatePatchDigest ?? null,
      approvalCarried: c.queuedBy === 'INHERITED_OWNER_APPROVAL' || (Boolean(c.fastCarried) && c.approvedAt != null),
      ...options.holdById?.get(c.id),
    };
  });
}
