import { sessionMachineCheckout } from '../common/session-workspace-machine';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, TaskStatus } from '@prisma/client';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import {
  LANDING_FIX_TURN_KEY_PREFIX,
  deterministicTurnAttachmentCopyId,
} from '../sessions/landing-fix-turn-key';
import {
  candidateHoldingRef,
  candidatePrepareSerialKey,
  nextNonCleanCatchUpCount,
} from './landing-candidate';
import { LIVE_CANDIDATE_STATES } from './in-flight-job-states';
import { openCandidateLanding } from './landing-session';
import { LANDING_WORK_SESSION_SELECT, landingWorkSession } from './landing-source-branch';
import {
  type LandingFixHandBack,
  type LandingFixReturnReason,
} from './project-open-item';
import { runLastWords } from './run-last-words';
import { NEEDS_OWNER_FAILURE_CODE, needsOwnerItemDedupeKey } from './landing-owner-review';

/**
 * Phase 2 Attribution-Based Candidate Failure Routing & W7 Author Re-Entry
 * (docs/design/agent-first-landing.md §8.1):
 *
 *   - Single-task failures (`CONFLICT`, `SHELL` failure, or `AGENT_CHECK` failure clearly
 *     attributable to one task) hand off to the author's `task_done` work session under
 *     `landing-fix:v1:<candidateId>` (max 2 rounds) carrying either the failing log tail OR
 *     copied/readable `LANDING_VERIFIER` `evidenceFileIds` (annotated screenshots + findings),
 *     frozen on the item payload so G6 replays are byte-for-byte identical.
 *   - Multi-task batch conflicts, baseline failures, `GATE_SESSION_FAILED`,
 *     `TARGET_MOVED_EXHAUSTED`, `STEP_OUTPUT_STALLED`, `STEP_WALL_TIMEOUT`, and unattributable errors route directly
 *     to the Project Coordinator (or Account Owner if the Coordinator is absent/over) as open
 *     items carrying full frozen step receipts.
 *   - Once the author commits a fix and `/finalize` settles `delivered_sha`, W7 queues check-free
 *     `STAGE_TASK`; when that `STAGE_TASK` settles `LANDED`, the platform atomically creates the
 *     next `ProjectLandingCandidate` generation (`PREPARING` + `PREPARE_CANDIDATE`), closing the
 *     Phase 2 W7 re-entry loop.
 */

export const CANDIDATE_LANDING_FIX_ROUNDS = 2;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_STEP_TAIL_CHARS = 2_000;
const MAX_MESSAGE_TAIL_CHARS = 3_000;

export type CandidateFailureMode =
  | 'CONFLICT'
  | 'SHELL'
  | 'AGENT_CHECK'
  | 'MIXED'
  | 'BASELINE'
  | 'GATE_SESSION_FAILED'
  | 'TARGET_MOVED_EXHAUSTED'
  | 'STEP_OUTPUT_STALLED'
  | 'STEP_WALL_TIMEOUT'
  | 'ERROR';

export interface FrozenCandidateStepReceipt {
  stepId: string;
  stageIndex: number;
  kind: 'SHELL' | 'AGENT_CHECK';
  name: string;
  status: string;
  fromHardGuardrail: boolean;
  exitCode: number | null;
  summary: string | null;
  outputTail: string | null;
  evidenceFileIds: string[];
  reusedStepId: string | null;
  originalReceiptBaseSha: string | null;
}

export interface FrozenVerifierEvidenceFile {
  sourceId: string;
  fileName: string | null;
  label: string | null;
  mimeType: string;
  sizeBytes: number;
  stepId: string;
  stepName: string;
}

export interface CandidateFailureOpenItemPayload {
  candidateId: string;
  landingId: string;
  landingSessionId: string | null;
  failureCode: string;
  failureMode: CandidateFailureMode;
  detail: string;
  upstreamRef: string;
  baseSha: string | null;
  candidateCommitSha: string | null;
  candidateTreeSha: string | null;
  catchUpAttempt: number;
  sourceTaskIds: string[];
  conflicts: string[];
  stepReceipts: FrozenCandidateStepReceipt[];
  evidenceFiles: FrozenVerifierEvidenceFile[];
  attributedTaskId?: string | null;
  taskTitle?: string | null;
  failedSourceSha?: string | null;
  retryAnchorJobId?: string | null;
  workSession?: LandingFixHandBack;
}

/** Deterministic RFC-4122 UUID for the next `ProjectLandingCandidate` generation created by a W7 `STAGE_TASK` landing. */
export function deterministicW7ReentryCandidateId(stageJobId: string): string {
  const hash = createHash('sha256').update(`orbit:w7-reentry-candidate:v1:${stageJobId}`).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Extract `candidateId` from a `ProjectOpenItem.payload`, or null when the item is not about a `ProjectLandingCandidate`. */
export function candidateIdOfOpenItem(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = (payload as { candidateId?: unknown }).candidateId;
  return typeof raw === 'string' && UUID_RE.test(raw) ? raw : null;
}

/** Parse a frozen `CandidateFailureOpenItemPayload` from `ProjectOpenItem.payload`, or null if absent. */
export function candidateFailurePayloadOf(payload: unknown): CandidateFailureOpenItemPayload | null {
  const candidateId = candidateIdOfOpenItem(payload);
  if (!candidateId) return null;
  const obj = payload as Record<string, unknown>;
  return {
    candidateId,
    landingId: typeof obj.landingId === 'string' ? obj.landingId : '',
    landingSessionId: typeof obj.landingSessionId === 'string' ? obj.landingSessionId : null,
    failureCode: typeof obj.failureCode === 'string' ? obj.failureCode : 'FAILED',
    failureMode: (typeof obj.failureMode === 'string' ? obj.failureMode : 'ERROR') as CandidateFailureMode,
    detail: typeof obj.detail === 'string' ? obj.detail : '',
    upstreamRef: typeof obj.upstreamRef === 'string' ? obj.upstreamRef : 'refs/heads/main',
    baseSha: typeof obj.baseSha === 'string' ? obj.baseSha : null,
    candidateCommitSha: typeof obj.candidateCommitSha === 'string' ? obj.candidateCommitSha : null,
    candidateTreeSha: typeof obj.candidateTreeSha === 'string' ? obj.candidateTreeSha : null,
    catchUpAttempt: typeof obj.catchUpAttempt === 'number' ? obj.catchUpAttempt : 0,
    sourceTaskIds: Array.isArray(obj.sourceTaskIds)
      ? obj.sourceTaskIds.filter((id): id is string => typeof id === 'string')
      : [],
    conflicts: Array.isArray(obj.conflicts)
      ? obj.conflicts.filter((c): c is string => typeof c === 'string')
      : [],
    stepReceipts: Array.isArray(obj.stepReceipts)
      ? (obj.stepReceipts as FrozenCandidateStepReceipt[])
      : [],
    evidenceFiles: Array.isArray(obj.evidenceFiles)
      ? (obj.evidenceFiles as FrozenVerifierEvidenceFile[])
      : [],
    attributedTaskId: typeof obj.attributedTaskId === 'string' ? obj.attributedTaskId : null,
    taskTitle: typeof obj.taskTitle === 'string' ? obj.taskTitle : null,
    failedSourceSha: typeof obj.failedSourceSha === 'string' ? obj.failedSourceSha : null,
    retryAnchorJobId: typeof obj.retryAnchorJobId === 'string' ? obj.retryAnchorJobId : null,
    ...(obj.workSession && typeof obj.workSession === 'object'
      ? { workSession: obj.workSession as LandingFixHandBack }
      : {}),
  };
}

const COORDINATOR_ONLY_FAILURE_CODES: ReadonlySet<string> = new Set([
  'BASELINE_FAILED',
  'GATE_SESSION_FAILED',
  'TARGET_MOVED_EXHAUSTED',
  'STEP_OUTPUT_STALLED',
  // A step the runner stopped at its wall-clock ceiling (§7.3): the time ran out, no check failed.
  'STEP_WALL_TIMEOUT',
  // A sandboxed SHELL step whose sandbox could not be provisioned or seeded (§6.4.1): infrastructure, never the author's.
  'STEP_SANDBOX_FAILED',
  'CANDIDATE_JOB_RESULT_INVALID',
  'CANDIDATE_JOB_MISSING',
  'PREPARE_ERROR',
  'LAND_ERROR',
  'PULL_REQUEST_CLOSED',
  'PULL_REQUEST_HEAD_CHANGED',
]);

/**
 * Pure attribution classifier (§8.1): decides whether a candidate failure is attributable to a
 * single task (eligible for W4–W8 author-session routing) or must route to the Coordinator.
 */
export function attributeCandidateFailure(input: {
  failureCode: string;
  sourceTaskIds: readonly string[];
  stepReceipts: readonly FrozenCandidateStepReceipt[];
  attributedTaskId?: string | null;
  baselineFailure?: boolean;
}): {
  attributedTaskId: string | null;
  failureMode: CandidateFailureMode;
} {
  if (input.baselineFailure === true || input.failureCode === 'BASELINE_FAILED') {
    return { attributedTaskId: null, failureMode: 'BASELINE' };
  }
  if (input.failureCode === 'GATE_SESSION_FAILED') {
    return { attributedTaskId: null, failureMode: 'GATE_SESSION_FAILED' };
  }
  if (input.failureCode === 'TARGET_MOVED_EXHAUSTED') {
    return { attributedTaskId: null, failureMode: 'TARGET_MOVED_EXHAUSTED' };
  }
  if (input.failureCode === 'STEP_OUTPUT_STALLED') {
    return { attributedTaskId: null, failureMode: 'STEP_OUTPUT_STALLED' };
  }
  if (input.failureCode === 'STEP_WALL_TIMEOUT') {
    return { attributedTaskId: null, failureMode: 'STEP_WALL_TIMEOUT' };
  }
  if (COORDINATOR_ONLY_FAILURE_CODES.has(input.failureCode)) {
    return { attributedTaskId: null, failureMode: 'ERROR' };
  }

  if (input.failureCode === 'CONFLICT') {
    // Multi-task batch conflicts ALWAYS route to the Coordinator (§8.1).
    if (input.sourceTaskIds.length !== 1) {
      return { attributedTaskId: null, failureMode: 'CONFLICT' };
    }
    return { attributedTaskId: input.sourceTaskIds[0], failureMode: 'CONFLICT' };
  }

  // VERIFICATION_INCOMPLETE (docs/landing-agent-first-design.md §10): what is to blame is a check that
  // went red, never a question the reviewer asked; with no red check at all, nobody's task is to blame.
  const incomplete = input.failureCode === 'VERIFICATION_INCOMPLETE';
  if (incomplete && !input.stepReceipts.some((s) => s.status === 'FAILED' || s.status === 'INCONCLUSIVE')) {
    return { attributedTaskId: null, failureMode: 'ERROR' };
  }

  // SHELL / AGENT_CHECK / VERDICT_FAIL / CHECK_FAILED: classify step modality first.
  const failedSteps = input.stepReceipts.filter(
    (s) => s.status === 'FAILED' || s.status === 'INCONCLUSIVE' || (!incomplete && s.status === 'NEEDS_OWNER'),
  );
  const hasFailedShell = failedSteps.some((s) => s.kind === 'SHELL');
  const hasFailedAgent = failedSteps.some((s) => s.kind === 'AGENT_CHECK');
  const failureMode: CandidateFailureMode = hasFailedShell && hasFailedAgent
    ? 'MIXED'
    : hasFailedAgent
      ? 'AGENT_CHECK'
      : 'SHELL';

  if (input.sourceTaskIds.length === 1) {
    return { attributedTaskId: input.sourceTaskIds[0], failureMode };
  }
  if (input.attributedTaskId) {
    let normalized: string | null = null;
    try {
      normalized = toUuid(input.attributedTaskId.trim());
    } catch {
      normalized = null;
    }
    if (normalized && input.sourceTaskIds.includes(normalized)) {
      return { attributedTaskId: normalized, failureMode };
    }
  }
  return { attributedTaskId: null, failureMode };
}

function tryNormalizeUuid(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (UUID_RE.test(trimmed)) return trimmed.toLowerCase();
  try {
    return toUuid(trimmed).toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Snapshot every step receipt of a candidate (including `SHELL` log tails from
 * `ProjectIntegrationJobLog` / `checks[].outputTail` and `VERIFIER` `evidenceFileIds`) inside a
 * rank-60 transaction so both author-session turns and Coordinator open items are 100% immutable
 * for G6 replay.
 */
export async function freezeCandidateStepReceiptsInTx(
  tx: Prisma.TransactionClient,
  candidateId: string,
): Promise<FrozenCandidateStepReceipt[]> {
  const steps = await tx.projectLandingPlanStep.findMany({
    where: { candidateId },
    orderBy: [{ stageIndex: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      stageIndex: true,
      kind: true,
      name: true,
      status: true,
      fromHardGuardrail: true,
      integrationJobId: true,
      reusedStepId: true,
      originalReceiptBaseSha: true,
      exitCode: true,
      summary: true,
      evidenceFileIds: true,
    },
  });
  if (steps.length === 0) return [];

  const jobIds = steps.map((s) => s.integrationJobId).filter((id): id is string => Boolean(id));
  const [jobs, logs] = jobIds.length > 0
    ? await Promise.all([
        tx.projectIntegrationJob.findMany({
          where: { id: { in: jobIds } },
          select: { id: true, checks: true },
        }),
        tx.projectIntegrationJobLog.findMany({
          where: { jobId: { in: jobIds } },
          orderBy: [{ jobId: 'asc' }, { seq: 'desc' }],
          take: Math.min(jobIds.length * 4, 80),
          select: { jobId: true, seq: true, text: true },
        }),
      ])
    : [[], []];

  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const logTailByJob = new Map<string, string>();
  for (const jobId of jobIds) {
    const chunks = logs.filter((l) => l.jobId === jobId).sort((a, b) => a.seq - b.seq);
    if (chunks.length > 0) {
      logTailByJob.set(jobId, chunks.map((c) => c.text).join('').slice(-MAX_STEP_TAIL_CHARS));
    }
  }

  return steps.map((s) => {
    const job = s.integrationJobId ? jobById.get(s.integrationJobId) : undefined;
    const checks = Array.isArray(job?.checks) ? (job!.checks as Array<{ outputTail?: unknown }>) : [];
    const checkTail = checks
      .map((c) => (typeof c?.outputTail === 'string' ? c.outputTail : ''))
      .filter(Boolean)
      .join('\n')
      .slice(-MAX_STEP_TAIL_CHARS);
    const outputTail = checkTail || (s.integrationJobId ? (logTailByJob.get(s.integrationJobId) ?? null) : null);
    const evidenceFileIds = Array.isArray(s.evidenceFileIds)
      ? s.evidenceFileIds.filter((id): id is string => typeof id === 'string')
      : [];
    return {
      stepId: s.id,
      stageIndex: s.stageIndex,
      kind: s.kind as 'SHELL' | 'AGENT_CHECK',
      name: s.name,
      status: s.status,
      fromHardGuardrail: s.fromHardGuardrail,
      exitCode: s.exitCode,
      summary: s.summary,
      outputTail,
      evidenceFileIds,
      reusedStepId: s.reusedStepId,
      originalReceiptBaseSha: s.originalReceiptBaseSha,
    };
  });
}

/**
 * Snapshot immutable metadata of non-expired owner-scoped `LANDING_VERIFIER` `Attachment` rows
 * cited by non-passing `AGENT_CHECK` steps so `offerLandingFix` can copy and attach them
 * deterministically on G6 replay.
 */
export async function freezeVerifierEvidenceFilesInTx(
  tx: Prisma.TransactionClient,
  ownerId: string,
  stepReceipts: readonly FrozenCandidateStepReceipt[],
): Promise<FrozenVerifierEvidenceFile[]> {
  const stepByFileId = new Map<string, { stepId: string; stepName: string }>();
  const orderedIds: string[] = [];
  for (const step of stepReceipts) {
    if (step.kind !== 'AGENT_CHECK') continue;
    if (step.status === 'PASSED' || step.status === 'REUSED') continue;
    for (const rawId of step.evidenceFileIds) {
      const uuid = tryNormalizeUuid(rawId);
      if (!uuid || stepByFileId.has(uuid)) continue;
      stepByFileId.set(uuid, { stepId: step.stepId, stepName: step.name });
      orderedIds.push(uuid);
    }
  }
  if (orderedIds.length === 0) return [];

  const rows = await tx.attachment.findMany({
    where: {
      id: { in: orderedIds },
      ownerId,
      expiredAt: null,
      OR: [
        { session: { openedBy: 'LANDING_VERIFIER' } },
        { sessionId: null, taskId: null },
      ],
    },
    select: {
      id: true,
      fileName: true,
      label: true,
      mimeType: true,
      sizeBytes: true,
    },
  });
  const byId = new Map(rows.map((r) => [r.id.toLowerCase(), r]));
  const result: FrozenVerifierEvidenceFile[] = [];
  for (const id of orderedIds) {
    const row = byId.get(id);
    const meta = stepByFileId.get(id);
    if (!row || !meta) continue;
    result.push({
      sourceId: row.id,
      fileName: row.fileName,
      label: row.label,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      stepId: meta.stepId,
      stepName: meta.stepName,
    });
  }
  return result;
}

function sourceShaForTask(
  sourceCommits: Prisma.JsonValue,
  taskId: string,
  fallbackDeliveredSha: string | null,
): string | null {
  if (Array.isArray(sourceCommits)) {
    for (const entry of sourceCommits) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const obj = entry as { taskId?: unknown; sha?: unknown };
        if (obj.taskId === taskId && typeof obj.sha === 'string' && obj.sha.length === 40) {
          return obj.sha;
        }
      }
    }
  }
  return fallbackDeliveredSha;
}

/**
 * Evaluate W4 eligibility and W8 round cap (`CANDIDATE_LANDING_FIX_ROUNDS = 2`) for handing a
 * single-task candidate failure to its author's `task_done` work session.
 *
 * Plain reads only (zero locks). Admits `end_reason = 'task_done'` sessions whose
 * `cancel_requested_at` was set by `claimParkedSessionEnd` (wiki pitfall `3590hpohGRv3OKyVtYY4W`).
 */
export async function eligibleCandidateFixWorkSession(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    sourceCommits: Prisma.JsonValue;
  },
): Promise<{
  sessionId: string;
  taskTitle: string;
  failedSourceSha: string | null;
  roundsExhausted: LandingFixHandBack | null;
} | null> {
  const task = await tx.task.findFirst({
    where: { id: input.taskId, ownerId: input.ownerId, projectId: input.projectId },
    select: {
      id: true,
      title: true,
      status: true,
      supersededByTaskId: true,
      deliveredSha: true,
      deliveredSessionId: true,
      sessions: {
        where: { startsTaskWork: true, deletedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 10,
        select: {
          ...LANDING_WORK_SESSION_SELECT,
          sessionKind: true,
          startsTaskWork: true,
          deletedAt: true,
          finishedAt: true,
          endReason: true,
          taskId: true,
          lastAssistantText: true,
        },
      },
    },
  });
  if (!task || task.status !== TaskStatus.DONE || task.supersededByTaskId !== null) return null;

  const work = landingWorkSession(task.sessions);
  const newest = task.sessions[0];
  if (!work || !newest || work.id !== newest.id) return null;

  const session = newest;
  if (
    session.sessionKind !== 'CONVERSATION'
    || !session.startsTaskWork
    || session.deletedAt !== null
    || session.taskId !== input.taskId
  ) {
    return null;
  }
  if (session.endReason !== null && session.endReason !== 'task_done') return null;
  if (session.finishedAt !== null && session.endReason !== 'task_done') return null;

  const failedSourceSha = sourceShaForTask(input.sourceCommits, input.taskId, task.deliveredSha);

  // W8 round cap: count landing/staging retries already requested by this work session for this task.
  const rounds = await tx.projectIntegrationJob.count({
    where: {
      taskId: input.taskId,
      retryRequestedBySessionId: session.id,
    },
  });

  if (rounds >= CANDIDATE_LANDING_FIX_ROUNDS) {
    const priorFixTurn = await tx.conversationTurn.findFirst({
      where: {
        sessionId: session.id,
        clientTurnId: { startsWith: LANDING_FIX_TURN_KEY_PREFIX },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    return {
      sessionId: session.id,
      taskTitle: task.title,
      failedSourceSha,
      roundsExhausted: {
        sessionId: session.id,
        rounds,
        lastMessage: priorFixTurn ? runLastWords(session.lastAssistantText) : null,
      },
    };
  }

  return {
    sessionId: session.id,
    taskTitle: task.title,
    failedSourceSha,
    roundsExhausted: null,
  };
}

/**
 * Open an idempotent `ProjectOpenItem` for a failed `ProjectLandingCandidate` inside a rank-60
 * transaction (§7.2, §7.4, §8.1):
 *   - Freezes full `stepReceipts[]` and verifier `evidenceFiles[]` into `payload`.
 *   - Routes single-task `CONFLICT`, `SHELL`, or `AGENT_CHECK` failures to the author's `task_done`
 *     work session (`workSessionId` + `workSessionOfferedAt`, max 2 rounds) when W4 holds.
 *   - Routes multi-task batch conflicts, baseline failures, `GATE_SESSION_FAILED`,
 *     `TARGET_MOVED_EXHAUSTED`, `STEP_OUTPUT_STALLED`, exhausted rounds (`ROUNDS_EXHAUSTED`), and
 *     W4-ineligible failures directly to the Project Coordinator (or Account Owner if Coordinator
 *     is unavailable) with full step receipts.
 */
export async function openCandidateFailureItemInTx(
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
): Promise<{
  itemId: string;
  routedTo: 'AUTHOR_SESSION' | 'COORDINATOR' | 'OWNER';
  workSessionId: string | null;
  roundsExhausted: boolean;
}> {
  const dedupeKey = `IE:candidate:${input.candidateId}:${input.failureCode}`;
  const existing = await tx.projectOpenItem.findFirst({
    where: { projectId: input.projectId, dedupeKey, state: 'OPEN' },
    select: {
      id: true,
      assignee: true,
      workSessionId: true,
      workSessionOfferedAt: true,
      workSessionReturnedAt: true,
      workSessionReturnReason: true,
    },
  });
  if (existing) {
    const inAuthorHands = existing.workSessionOfferedAt !== null && existing.workSessionReturnedAt === null;
    return {
      itemId: existing.id,
      routedTo: inAuthorHands ? 'AUTHOR_SESSION' : (existing.assignee as 'COORDINATOR' | 'OWNER'),
      workSessionId: existing.workSessionId,
      roundsExhausted: existing.workSessionReturnReason === 'ROUNDS_EXHAUSTED',
    };
  }

  const [candidate, stepReceipts] = await Promise.all([
    tx.projectLandingCandidate.findUnique({
      where: { id: input.candidateId },
      select: {
        id: true,
        landingId: true,
        upstreamRef: true,
        baseSha: true,
        candidateCommitSha: true,
        candidateTreeSha: true,
        catchUpAttempt: true,
        sourceTaskIds: true,
        sourceCommits: true,
      },
    }),
    freezeCandidateStepReceiptsInTx(tx, input.candidateId),
  ]);

  const landing = candidate?.landingId
    ? await tx.projectLanding.findUnique({
        where: { id: candidate.landingId },
        select: { sessionId: true },
      })
    : null;

  // If an external check (e.g. GitHub PR required check J-T16) failed outside plan steps, append its
  // synthetic receipt so both author and coordinator see the failing tail.
  const allStepReceipts: FrozenCandidateStepReceipt[] = [...stepReceipts];
  if (input.extraCheckOutputTail && input.extraCheckOutputTail.trim() && !stepReceipts.some((s) => s.status === 'FAILED')) {
    allStepReceipts.push({
      stepId: input.retryAnchorJobId ?? input.candidateId,
      stageIndex: 0,
      kind: 'SHELL',
      name: 'Landing check',
      status: 'FAILED',
      fromHardGuardrail: false,
      exitCode: 1,
      summary: input.detail,
      outputTail: input.extraCheckOutputTail.trim().slice(-MAX_STEP_TAIL_CHARS),
      evidenceFileIds: [],
      reusedStepId: null,
      originalReceiptBaseSha: null,
    });
  }

  const evidenceFiles = await freezeVerifierEvidenceFilesInTx(tx, input.ownerId, allStepReceipts);

  const attribution = candidate
    ? attributeCandidateFailure({
        failureCode: input.failureCode,
        sourceTaskIds: candidate.sourceTaskIds,
        stepReceipts: allStepReceipts,
        attributedTaskId: input.attributedTaskId,
        baselineFailure: input.baselineFailure,
      })
    : { attributedTaskId: null, failureMode: 'ERROR' as CandidateFailureMode };

  const eligible = candidate && attribution.attributedTaskId
    ? await eligibleCandidateFixWorkSession(tx, {
        ownerId: input.ownerId,
        projectId: input.projectId,
        taskId: attribution.attributedTaskId,
        sourceCommits: candidate.sourceCommits,
      })
    : null;

  const assignee: 'COORDINATOR' | 'OWNER' = 'COORDINATOR';
  const assigneeReason = 'DEFAULT';

  const workSessionId = eligible && !eligible.roundsExhausted ? eligible.sessionId : null;
  const exhausted = eligible?.roundsExhausted ?? null;
  const escalateAt = null;

  const payload: CandidateFailureOpenItemPayload = {
    candidateId: input.candidateId,
    landingId: candidate?.landingId ?? '',
    landingSessionId: landing?.sessionId ?? null,
    failureCode: input.failureCode,
    failureMode: attribution.failureMode,
    detail: input.detail,
    upstreamRef: candidate?.upstreamRef ?? 'refs/heads/main',
    baseSha: candidate?.baseSha ?? null,
    candidateCommitSha: candidate?.candidateCommitSha ?? null,
    candidateTreeSha: candidate?.candidateTreeSha ?? null,
    catchUpAttempt: candidate?.catchUpAttempt ?? 0,
    sourceTaskIds: candidate?.sourceTaskIds ?? [],
    conflicts: [...(input.conflicts ?? [])].slice(0, 200),
    stepReceipts: allStepReceipts,
    evidenceFiles,
    ...(attribution.attributedTaskId ? { attributedTaskId: attribution.attributedTaskId } : {}),
    ...(eligible ? { taskTitle: eligible.taskTitle, failedSourceSha: eligible.failedSourceSha } : {}),
    ...(input.retryAnchorJobId ? { retryAnchorJobId: input.retryAnchorJobId } : {}),
    ...(exhausted ? { workSession: exhausted } : {}),
  };

  const created = await tx.projectOpenItem.create({
    data: {
      projectId: input.projectId,
      ownerId: input.ownerId,
      kind: input.kind,
      state: 'OPEN',
      assignee,
      assigneeReason,
      taskId: attribution.attributedTaskId ?? null,
      sessionId: eligible?.sessionId ?? null,
      integrationJobId: null,
      dedupeKey,
      title: input.title.slice(0, 160),
      payload: payload as unknown as Prisma.InputJsonValue,
      waitingSince: input.now,
      assignedAt: input.now,
      escalateAt,
      workSessionId: workSessionId ?? exhausted?.sessionId ?? null,
      workSessionOfferedAt: workSessionId || exhausted ? input.now : null,
      workSessionReturnedAt: exhausted ? input.now : null,
      workSessionReturnReason: exhausted ? ('ROUNDS_EXHAUSTED' satisfies LandingFixReturnReason) : null,
    },
    select: { id: true },
  });

  return {
    itemId: created.id,
    routedTo: workSessionId ? 'AUTHOR_SESSION' : assignee,
    workSessionId: workSessionId ?? exhausted?.sessionId ?? null,
    roundsExhausted: Boolean(exhausted),
  };
}

/**
 * Open the coordinator's NEEDS_OWNER item for one candidate, in the verdict's transaction.
 *
 * The payload is a `CandidateFailureOpenItemPayload`, so every reader of candidate items (cards, facts,
 * the coordinator message) reads it, and `failureCode: NEEDS_OWNER` is what tells the message to say
 * "waiting on a decision" rather than "failed". `taskId` stays NULL: the item is about the candidate, not
 * one task, so no task fact closes it — the candidate's own transitions do (`settleOwnerReviewItemsInTx`).
 * No work session is offered and no `escalate_at` is set: the hold's clock is the candidate's own
 * `owner_review_escalate_at`, because the item-level automatic escalation is retired.
 */
export async function openCandidateNeedsOwnerItemInTx(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    candidateId: string;
    summary: string;
    now: Date;
  },
): Promise<{ itemId: string }> {
  const dedupeKey = needsOwnerItemDedupeKey(input.candidateId);
  const existing = await tx.projectOpenItem.findFirst({
    where: { projectId: input.projectId, dedupeKey, state: 'OPEN' },
    select: { id: true },
  });
  if (existing) return { itemId: existing.id };

  const [candidate, stepReceipts] = await Promise.all([
    tx.projectLandingCandidate.findUniqueOrThrow({
      where: { id: input.candidateId },
      select: {
        landingId: true,
        upstreamRef: true,
        baseSha: true,
        candidateCommitSha: true,
        candidateTreeSha: true,
        catchUpAttempt: true,
        sourceTaskIds: true,
      },
    }),
    freezeCandidateStepReceiptsInTx(tx, input.candidateId),
  ]);
  const landing = await tx.projectLanding.findUnique({
    where: { id: candidate.landingId },
    select: { sessionId: true },
  });
  const evidenceFiles = await freezeVerifierEvidenceFilesInTx(tx, input.ownerId, stepReceipts);
  const payload: CandidateFailureOpenItemPayload = {
    candidateId: input.candidateId,
    landingId: candidate.landingId,
    landingSessionId: landing?.sessionId ?? null,
    failureCode: NEEDS_OWNER_FAILURE_CODE,
    failureMode: 'ERROR',
    detail: input.summary,
    upstreamRef: candidate.upstreamRef,
    baseSha: candidate.baseSha,
    candidateCommitSha: candidate.candidateCommitSha,
    candidateTreeSha: candidate.candidateTreeSha,
    catchUpAttempt: candidate.catchUpAttempt,
    sourceTaskIds: candidate.sourceTaskIds,
    conflicts: [],
    stepReceipts,
    evidenceFiles,
  };
  const created = await tx.projectOpenItem.create({
    data: {
      projectId: input.projectId,
      ownerId: input.ownerId,
      kind: 'INTEGRATION_CHECK_FAILED',
      state: 'OPEN',
      assignee: 'COORDINATOR',
      assigneeReason: 'DEFAULT',
      taskId: null,
      sessionId: null,
      integrationJobId: null,
      dedupeKey,
      title: 'Landing candidate needs a decision',
      payload: payload as unknown as Prisma.InputJsonValue,
      waitingSince: input.now,
      assignedAt: input.now,
      escalateAt: null,
    },
    select: { id: true },
  });
  return { itemId: created.id };
}

/** The checks of a frozen receipt list that never ran: skipped after an earlier red, or cancelled. */
export function checksThatNeverRan(
  stepReceipts: readonly FrozenCandidateStepReceipt[],
): FrozenCandidateStepReceipt[] {
  return stepReceipts.filter((s) => s.status === 'SKIPPED_UPSTREAM_FAIL' || s.status === 'CANCELLED');
}

/**
 * Deterministic, immutable W6 landing-fix turn message for a failed `ProjectLandingCandidate`
 * (`landing-fix:v1:<candidateId>`, §8.1).
 *
 * Reads ONLY from the frozen `CandidateFailureOpenItemPayload` + deterministic copy attachment IDs
 * (`deterministicTurnAttachmentCopyId`) so G6 replays are byte-for-byte identical.
 * Product copy: English (`AGENTS.md` §5).
 */
export function candidateLandingFixMessage(input: {
  payload: CandidateFailureOpenItemPayload;
  authorSessionId: string;
  clientTurnId: string;
}): string {
  const { payload, authorSessionId, clientTurnId } = input;
  const targetBranch = payload.upstreamRef.startsWith('refs/heads/')
    ? payload.upstreamRef.slice('refs/heads/'.length)
    : payload.upstreamRef;
  const title = payload.taskTitle?.trim() || 'your task';

  const lines: string[] = [
    `Orbit could not land your work for "${title}" into ${targetBranch} (candidate ${uuidToBase62(payload.candidateId)}).`,
    '',
  ];
  const incomplete = payload.failureCode === 'VERIFICATION_INCOMPLETE';
  if (incomplete) {
    // R2: the gate asked for the owner while checks were unfinished; agents finish the work instead.
    lines.push(payload.detail || 'Verification did not finish, so the owner was not asked.', '');
  }

  if (payload.failureMode === 'CONFLICT') {
    lines.push(
      `Conflict while preparing the candidate on ${targetBranch}${payload.baseSha ? ` at ${payload.baseSha.slice(0, 12)}` : ''}:`,
      payload.conflicts.length > 0 ? payload.conflicts.join(', ') : '(no conflicting paths were listed)',
    );
  } else {
    const failedShellSteps = payload.stepReceipts.filter(
      (s) => s.kind === 'SHELL' && (s.status === 'FAILED' || s.status === 'INCONCLUSIVE'),
    );
    const failedAgentSteps = payload.stepReceipts.filter(
      (s) => s.kind === 'AGENT_CHECK' && (s.status === 'FAILED' || s.status === 'INCONCLUSIVE' || s.status === 'NEEDS_OWNER'),
    );

    if (failedShellSteps.length > 0) {
      lines.push('Failing shell verification step(s):');
      for (const step of failedShellSteps) {
        lines.push(
          `- ${step.name} (${step.status}${step.exitCode !== null ? `, exit ${step.exitCode}` : ''}): ${step.summary ?? 'failed'}`,
        );
        if (step.outputTail) {
          lines.push('  Log tail:', step.outputTail.slice(-MAX_MESSAGE_TAIL_CHARS));
        }
      }
    }

    if (failedAgentSteps.length > 0) {
      if (failedShellSteps.length > 0) lines.push('');
      lines.push('Failing runtime verifier check(s):');
      for (const step of failedAgentSteps) {
        lines.push(`- ${step.name} (${step.status}): ${step.summary ?? 'failed'}`);
      }
      if (payload.evidenceFiles.length > 0) {
        lines.push('', 'Copied verifier evidence attached to this turn (readable via file_fetch):');
        for (const file of payload.evidenceFiles) {
          const copyId = deterministicTurnAttachmentCopyId(authorSessionId, clientTurnId, file.sourceId);
          const name = file.fileName ?? file.label ?? file.mimeType;
          const labelPart = file.label && file.label !== name ? ` — ${file.label}` : '';
          lines.push(`- ${name}${labelPart} (${file.mimeType}, fileId: ${uuidToBase62(copyId)}, step: ${file.stepName})`);
        }
      }
    }

    const neverRan = payload.failureCode === 'VERIFICATION_INCOMPLETE' ? checksThatNeverRan(payload.stepReceipts) : [];
    if (neverRan.length > 0) {
      lines.push(
        '',
        `${neverRan.length} check(s) never ran because an earlier one failed; they run on the fixed landing:`,
        ...neverRan.map((step) => `- ${step.name} (${step.status})`),
      );
    }

    if (failedShellSteps.length === 0 && failedAgentSteps.length === 0 && !incomplete) {
      lines.push(`Policy Gate verdict failed: ${payload.detail || payload.failureCode}`);
      for (const step of payload.stepReceipts) {
        if (step.outputTail) {
          lines.push(`- ${step.name} output tail:`, step.outputTail.slice(-MAX_MESSAGE_TAIL_CHARS));
        }
      }
    }
  }

  lines.push(
    '',
    `Nothing was merged. ${targetBranch} is unchanged.`,
    '',
    'Fix it on your own branch, in this checkout:',
    ...(payload.failureMode === 'CONFLICT'
      ? [`1. Merge ${targetBranch} into your branch and resolve the conflicting files.`]
      : ['1. Address the failure above and verify your fix locally.']),
    '2. Commit your fix, then end your turn.',
    '',
    `Orbit will automatically stage your new commit and create the next landing candidate generation. Do not push ${targetBranch}.`,
    'If this is not yours to fix, end your turn without committing and say why; the project coordinator will take over.',
    `The full record: landing ${payload.landingSessionId ? uuidToBase62(payload.landingSessionId) : 'not recorded'}.`,
  );

  return lines.join('\n');
}

/**
 * Create the next `ProjectLandingCandidate` generation (`PREPARING` + `PREPARE_CANDIDATE`) inside
 * the rank-60 transaction that settles a W7 `STAGE_TASK` job `LANDED` / `ALREADY_LANDED` (§8.1).
 *
 * Idempotent via `deterministicW7ReentryCandidateId(stageJobId)`: a replay of the stage job result
 * finds the already-created candidate and writes nothing twice.
 */
export async function createNextCandidateGenerationAfterStageInTx(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    codebaseId: string;
    priorCandidateId: string;
    fixedTaskId: string;
    fixedSha: string | null;
    fixedRef: string;
    stageJobId: string;
    hostSessionId: string | null;
  },
): Promise<{
  candidateId: string;
  landingId: string;
  prepareJobId: string;
  wakeRunnerId: string | null;
  replayed: boolean;
} | null> {
  const nextCandidateId = deterministicW7ReentryCandidateId(input.stageJobId);
  const existing = await tx.projectLandingCandidate.findUnique({
    where: { id: nextCandidateId },
    select: { id: true, landingId: true },
  });
  if (existing) {
    const existingJob = await tx.projectIntegrationJob.findFirst({
      where: { landingId: existing.landingId, kind: 'PREPARE_CANDIDATE' },
      select: { id: true },
    });
    return {
      candidateId: existing.id,
      landingId: existing.landingId,
      prepareJobId: existingJob?.id ?? '',
      wakeRunnerId: null,
      replayed: true,
    };
  }

  const [prior, codebase, policy, project, fixedTask] = await Promise.all([
    tx.projectLandingCandidate.findFirst({
      where: { id: input.priorCandidateId, ownerId: input.ownerId, projectId: input.projectId },
      select: {
        id: true,
        upstreamRef: true,
        sourceTaskIds: true,
        sourceCommits: true,
        policyRevision: true,
        state: true,
        gateVerdict: true,
        needsOwnerReason: true,
        catchUpFromId: true,
        nonCleanCatchUpCount: true,
      },
    }),
    tx.projectCodebase.findUnique({
      where: { id: input.codebaseId },
      select: { id: true, canonicalRepoUrl: true, upstreamRef: true },
    }),
    tx.projectLandingPolicy.findUnique({
      where: { projectId: input.projectId },
      select: { policyRevision: true },
    }),
    tx.project.findFirst({
      where: { id: input.projectId, ownerId: input.ownerId },
      select: {
        coordinatorSessionId: true,
      },
    }),
    tx.task.findFirst({
      where: { id: input.fixedTaskId, ownerId: input.ownerId },
      select: { deliveredSha: true },
    }),
  ]);
  if (!prior || !codebase || !project) return null;

  const resolvedFixedSha = input.fixedSha ?? fixedTask?.deliveredSha ?? null;
  const sourceTaskIds = prior.sourceTaskIds.includes(input.fixedTaskId)
    ? [...prior.sourceTaskIds]
    : [...prior.sourceTaskIds, input.fixedTaskId];

  const priorCommits = Array.isArray(prior.sourceCommits)
    ? (prior.sourceCommits as Array<{ taskId?: string; sha: string; ref?: string }>)
    : [];
  const updatedCommits: Array<{ taskId?: string; sha: string; ref?: string }> = [];
  let replaced = false;
  for (const entry of priorCommits) {
    if (entry.taskId === input.fixedTaskId) {
      if (!replaced && resolvedFixedSha) {
        updatedCommits.push({ taskId: input.fixedTaskId, sha: resolvedFixedSha.toLowerCase(), ref: input.fixedRef });
        replaced = true;
      }
      continue;
    }
    updatedCommits.push(entry);
  }
  if (!replaced && resolvedFixedSha) {
    updatedCommits.push({ taskId: input.fixedTaskId, sha: resolvedFixedSha.toLowerCase(), ref: input.fixedRef });
  }

  const candidateRef = candidateHoldingRef(nextCandidateId);
  const serialKey = `${codebase.canonicalRepoUrl}#${codebase.upstreamRef}`;
  const policyRevision = policy?.policyRevision ?? prior.policyRevision;

  // Enforce single-active-candidate invariant (migration 2274): if a newer candidate is already
  // live on (projectId, serialKey), do not fail the STAGE_TASK settlement with a P2002.
  const existingActive = await tx.projectLandingCandidate.findFirst({
    where: {
      projectId: input.projectId,
      serialKey,
      state: { in: [...LIVE_CANDIDATE_STATES] },
    },
    select: { id: true },
  });
  if (existingActive) {
    return null;
  }

  const openedLanding = await openCandidateLanding(tx, {
    ownerId: input.ownerId,
    projectId: input.projectId,
    codebaseId: codebase.id,
  });

  await tx.projectLandingCandidate.create({
    data: {
      id: nextCandidateId,
      projectId: input.projectId,
      ownerId: input.ownerId,
      codebaseId: codebase.id,
      landingId: openedLanding.id,
      serialKey,
      policyRevision,
      upstreamRef: codebase.upstreamRef,
      sourceTaskIds,
      sourceCommits: updatedCommits as unknown as Prisma.InputJsonValue,
      baseSha: null,
      candidateRef,
      state: 'PREPARING',
      catchUpFromId: null,
      catchUpAttempt: 0,
      nonCleanCatchUpCount: nextNonCleanCatchUpCount(prior),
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
      serialKey: candidatePrepareSerialKey(nextCandidateId),
      targetRef: candidateRef,
      upstreamRef: codebase.upstreamRef,
      sourceRef: candidateRef,
      state: 'QUEUED',
      idempotencyKey: `ij:v1:PREPARE_CANDIDATE:${nextCandidateId}:1`,
    },
    select: { id: true },
  });

  return {
    candidateId: nextCandidateId,
    landingId: openedLanding.id,
    prepareJobId,
    wakeRunnerId: (await sessionMachineCheckout(tx, input.hostSessionId ?? project.coordinatorSessionId))?.runnerId ?? null,
    replayed: false,
  };
}
