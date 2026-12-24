import { Prisma } from '@prisma/client';
import {
  MergeReceiptService,
  type MergeReceiptPullRequest,
  type MergeReceiptPushedAs,
} from '../sessions/merge-receipt.service';
import { branchName, LANDED_RESULTS } from './project-criterion-landing';

const SHA40 = /^[0-9a-f]{40}$/i;

export interface CandidateReceiptSourceCommit {
  taskId?: string;
  sha?: string;
  ref?: string;
}

export interface WriteCandidateLandedReceiptsInput {
  candidate: {
    id: string;
    ownerId: string;
    projectId: string;
    codebaseId: string;
    landingId?: string | null;
    upstreamRef: string;
    sourceTaskIds: readonly string[];
    sourceCommits: unknown;
    baseSha: string | null;
    candidateCommitSha: string | null;
    candidateTreeSha: string | null;
    candidateRef: string | null;
    createdAt: Date;
  };
  jobId: string;
  state: 'LANDED' | 'ALREADY_LANDED';
  landedSha: string;
  targetShaBefore?: string | null;
  testedTreeSha?: string | null;
  landedTreeSha?: string | null;
  confirmedAutomatically?: boolean;
  recoveryHeld?: ReadonlySet<string>;
  pullRequest?: MergeReceiptPullRequest;
  pushedAs?: MergeReceiptPushedAs;
  /** J12: written by a later landing that found this job's unknown push on the target. */
  recoveredUnknownPush?: boolean;
}

export interface WrittenCandidateReceipts {
  receiptIds: string[];
  landedTaskIds: string[];
}

function normalizeHexSha(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return SHA40.test(trimmed) ? trimmed : null;
}

function parseSourceCommits(raw: unknown): CandidateReceiptSourceCommit[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is CandidateReceiptSourceCommit => Boolean(item) && typeof item === 'object');
}

/**
 * Resolve every `(taskId -> sessionId, sourceSha, sourceBranch)` for a `ProjectLandingCandidate`
 * before writing M9 `SessionMergeReceipt` rows (0424-safe: checks live sessions & live tasks so a
 * purged session or deleted task never triggers an FK error; preserves `sourceSha` lineage for
 * `upstreamReceiptCarriesLine`).
 */
export async function resolveCandidateReceiptSubjects(
  tx: Prisma.TransactionClient,
  candidate: Pick<
    WriteCandidateLandedReceiptsInput['candidate'],
    'id' | 'projectId' | 'codebaseId' | 'landingId' | 'upstreamRef' | 'sourceTaskIds' | 'sourceCommits' | 'candidateCommitSha' | 'candidateRef' | 'createdAt'
  >,
): Promise<{
  liveTasks: Set<string>;
  liveSessions: Set<string>;
  entries: Array<{ taskId: string; sessionId: string | null; sourceSha: string | null; sourceBranch: string }>;
}> {
  const taskIds = [...new Set(candidate.sourceTaskIds)];
  if (taskIds.length === 0) {
    return { liveTasks: new Set(), liveSessions: new Set(), entries: [] };
  }

  const [codebase, project, landingRow, tasks, landings, taskSessions] = await Promise.all([
    tx.projectCodebase.findUnique({
      where: { id: candidate.codebaseId },
      select: { integrationRef: true, upstreamRef: true },
    }),
    tx.project.findUnique({
      where: { id: candidate.projectId },
      select: { coordinatorSessionId: true },
    }),
    candidate.landingId
      ? tx.projectLanding.findUnique({
          where: { id: candidate.landingId },
          select: { sessionId: true },
        })
      : Promise.resolve(null),
    tx.task.findMany({
      where: { id: { in: taskIds } },
      select: { id: true, deliveredSha: true, deliveredSessionId: true, deliveredBranch: true },
    }),
    tx.projectIntegrationJob.findMany({
      where: {
        projectId: candidate.projectId,
        kind: 'LAND_TASK',
        taskId: { in: taskIds },
        state: { in: ['LANDED', 'ALREADY_LANDED'] },
        finishedAt: { lte: candidate.createdAt },
      },
      orderBy: [{ finishedAt: 'asc' }, { id: 'asc' }],
      select: { taskId: true, sessionId: true, landedSha: true, sourceSha: true, sourceRef: true },
    }),
    tx.session.findMany({
      where: { taskId: { in: taskIds } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, taskId: true, branch: true, startsTaskWork: true },
    }),
  ]);

  const integrationBranch = codebase ? branchName(codebase.integrationRef) : null;
  const upstreamBranch = branchName(candidate.upstreamRef);
  const lineReceipts = integrationBranch && integrationBranch !== upstreamBranch
    ? await tx.sessionMergeReceipt.findMany({
        where: {
          taskId: { in: taskIds },
          result: { in: [...LANDED_RESULTS] },
          targetBranch: integrationBranch,
          createdAt: { lte: candidate.createdAt },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { taskId: true, sessionId: true, sourceSha: true, targetShaAfter: true, sourceBranch: true },
      })
    : [];

  const taskById = new Map(tasks.map((row) => [row.id, row]));
  const liveTasks = new Set(tasks.map((row) => row.id));
  const landingByTask = new Map<string, (typeof landings)[number]>();
  for (const row of landings) {
    if (row.taskId) landingByTask.set(row.taskId, row);
  }
  const lineReceiptByTask = new Map<string, (typeof lineReceipts)[number]>();
  for (const row of lineReceipts) {
    if (row.taskId && !lineReceiptByTask.has(row.taskId)) {
      lineReceiptByTask.set(row.taskId, row);
    }
  }
  const sourceCommitByTask = new Map<string, CandidateReceiptSourceCommit>();
  for (const commit of parseSourceCommits(candidate.sourceCommits)) {
    if (commit.taskId && !sourceCommitByTask.has(commit.taskId)) {
      sourceCommitByTask.set(commit.taskId, commit);
    }
  }

  // Newest work session per task (preferring `startsTaskWork = true`).
  const workSessionByTask = new Map<string, (typeof taskSessions)[number]>();
  for (const row of taskSessions) {
    if (!row.taskId) continue;
    const prev = workSessionByTask.get(row.taskId);
    if (!prev || (!prev.startsTaskWork && row.startsTaskWork)) {
      workSessionByTask.set(row.taskId, row);
    }
  }

  const candidateSessionIds = new Set<string>();
  if (landingRow?.sessionId) candidateSessionIds.add(landingRow.sessionId);
  if (project?.coordinatorSessionId) candidateSessionIds.add(project.coordinatorSessionId);
  for (const taskId of taskIds) {
    const task = taskById.get(taskId);
    const landing = landingByTask.get(taskId);
    const lineReceipt = lineReceiptByTask.get(taskId);
    const work = workSessionByTask.get(taskId);
    for (const sid of [landing?.sessionId, lineReceipt?.sessionId, task?.deliveredSessionId, work?.id]) {
      if (sid) candidateSessionIds.add(sid);
    }
  }

  const liveSessionRows = candidateSessionIds.size > 0
    ? await tx.session.findMany({
        where: { id: { in: [...candidateSessionIds] } },
        select: { id: true },
      })
    : [];
  const liveSessions = new Set(liveSessionRows.map((row) => row.id));
  // 0424 safety: SessionMergeReceipt.sessionId is NOT NULL FK -> Session. When a task's original
  // work session was purged from Trash, anchor its receipt to the live CANDIDATE landing session
  // (or coordinator session) so M9 receipts and criterion landing stay intact without FK errors.
  const fallbackLiveSessionId = [landingRow?.sessionId, project?.coordinatorSessionId]
    .find((sid): sid is string => Boolean(sid && liveSessions.has(sid))) ?? null;

  const fallbackSourceBranch = branchName(
    candidate.candidateRef ?? codebase?.integrationRef ?? candidate.upstreamRef,
  );

  const entries = taskIds.map((taskId) => {
    const task = taskById.get(taskId);
    const landing = landingByTask.get(taskId);
    const lineReceipt = lineReceiptByTask.get(taskId);
    const commit = sourceCommitByTask.get(taskId);
    const work = workSessionByTask.get(taskId);

    const sessionId = [
      landing?.sessionId,
      lineReceipt?.sessionId,
      task?.deliveredSessionId,
      work?.id,
      fallbackLiveSessionId,
    ].find((sid): sid is string => Boolean(sid && liveSessions.has(sid))) ?? null;

    // Preserve `sourceSha` lineage for `upstreamReceiptCarriesLine`:
    //   1. Exact line receipt `sourceSha` (matches `upstream.sourceSha === onLine.sourceSha`),
    //   2. Explicit commit recorded in `candidate.sourceCommits[]`,
    //   3. Prior `LAND_TASK` landing (`landedSha ?? sourceSha`),
    //   4. Task's `deliveredSha`,
    //   5. Candidate's prepared `candidateCommitSha`.
    const sourceSha =
      normalizeHexSha(lineReceipt?.sourceSha)
      ?? normalizeHexSha(commit?.sha)
      ?? normalizeHexSha(landing?.landedSha)
      ?? normalizeHexSha(landing?.sourceSha)
      ?? normalizeHexSha(task?.deliveredSha)
      ?? normalizeHexSha(candidate.candidateCommitSha);

    const sourceBranch =
      (commit?.ref ? branchName(commit.ref) : null)
      ?? (task?.deliveredBranch ? branchName(task.deliveredBranch) : null)
      ?? (lineReceipt?.sourceBranch ? branchName(lineReceipt.sourceBranch) : null)
      ?? (landing?.sourceRef ? branchName(landing.sourceRef) : null)
      ?? (work?.branch ? branchName(work.branch) : null)
      ?? fallbackSourceBranch;

    return { taskId, sessionId, sourceSha, sourceBranch };
  });

  return { liveTasks, liveSessions, entries };
}

/**
 * Write M9-compatible `SessionMergeReceipt` rows for every task in `candidate.sourceTaskIds[]`
 * on `LANDED` (§7.1, 0424-safe for deleted sessions/tasks, preserving `sourceSha` lineage for
 * `upstreamReceiptCarriesLine`).
 */
export async function writeCandidateLandedReceiptsInTx(
  tx: Prisma.TransactionClient,
  input: WriteCandidateLandedReceiptsInput,
): Promise<WrittenCandidateReceipts> {
  // A fast-carried candidate holds its parent's commits and stands on its parent's checks (parallel-landing-queue.md
  // §3.9): what it carried is read as of the parent, and its receipts say which tree those checks ran on.
  const [carriedFrom] = await tx.$queryRaw<Array<{ baseSha: string; candidateTreeSha: string; createdAt: Date }>>`
    SELECT parent."base_sha" AS "baseSha", parent."candidate_tree_sha" AS "candidateTreeSha",
           parent."created_at" AS "createdAt"
      FROM "project_landing_candidate" carried
      JOIN "project_landing_candidate" parent ON parent."id" = carried."catch_up_from_id"
     WHERE carried."id" = ${input.candidate.id}::uuid
       AND carried."fast_carried"`;
  const { liveTasks, liveSessions, entries } = await resolveCandidateReceiptSubjects(tx, {
    ...input.candidate,
    createdAt: carriedFrom?.createdAt ?? input.candidate.createdAt,
  });
  const usedSessionIds = [...new Set(entries.map((e) => e.sessionId).filter((id): id is string => Boolean(id)))];
  if (usedSessionIds.length > 0) {
    await MergeReceiptService.clearLandedRecoveries(tx, usedSessionIds, input.recoveryHeld);
  }

  const targetBranch = branchName(input.candidate.upstreamRef);
  const testedTreeSha = input.testedTreeSha ?? input.candidate.candidateTreeSha;
  const landedTreeSha = input.landedTreeSha ?? testedTreeSha;
  const targetShaBefore = input.targetShaBefore ?? input.candidate.baseSha;

  const receiptIds: string[] = [];
  const landedTaskIds: string[] = [];

  for (const entry of entries) {
    if (!entry.sessionId || !liveSessions.has(entry.sessionId) || !entry.sourceSha) continue;
    const written = await MergeReceiptService.fromIntegrationJob(tx, {
      ownerId: input.candidate.ownerId,
      sessionId: entry.sessionId,
      taskId: liveTasks.has(entry.taskId) ? entry.taskId : null,
      projectId: input.candidate.projectId,
      jobId: input.jobId,
      state: input.state,
      sourceBranch: entry.sourceBranch,
      targetBranch,
      sourceSha: entry.sourceSha,
      targetShaBefore,
      landedSha: input.landedSha,
      rebaseBaseSha: targetShaBefore,
      testedTreeSha,
      landedTreeSha,
      mainSyncSha: null,
      confirmedAutomatically: input.confirmedAutomatically === true,
      recoveryHeld: input.recoveryHeld,
      ...(carriedFrom
        ? { fastCarry: { verifiedTreeSha: carriedFrom.candidateTreeSha, fromBaseSha: carriedFrom.baseSha } }
        : {}),
      ...(input.pullRequest ? { pullRequest: input.pullRequest } : {}),
      ...(input.pushedAs ? { pushedAs: input.pushedAs } : {}),
      ...(input.recoveredUnknownPush ? { recoveredUnknownPush: true } : {}),
    });
    receiptIds.push(...written);
    if (liveTasks.has(entry.taskId)) landedTaskIds.push(entry.taskId);
  }

  return { receiptIds, landedTaskIds };
}
