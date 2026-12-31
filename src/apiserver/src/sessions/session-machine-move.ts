import { uuidToBase62, type RunnerHeartbeatRequest, type RunnerHeartbeatResponse, type SessionMoveReport } from '@orbit/shared';
import type { Prisma } from '@prisma/client';

import { WORK_PEOPLE } from '../auth/work-people';
import { branchName } from '../projects/project-criterion-landing';
import { onlyPersonOf, runnerRefusal } from '../runners/added-runner';

export const SESSION_MACHINE_MOVE_V1 = 'session-machine-move/v1';

const isCommitSha = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

/** The lease-fenced release and the heartbeat of an already released source report the same tip.
 * A stale result cannot advance a retry, or a push advance the fetch on the other runner. */
export async function recordMovePush(
  db: Prisma.TransactionClient, runnerId: string, sessionId: string, phase: 'release' | 'push', report: SessionMoveReport,
) {
  const { moveSyncId, moveSyncRef, moveSyncSha, moveSyncBaseSha, moveSyncError } = report;
  if (typeof moveSyncId !== 'string') return;
  const valid = moveSyncRef === 'refs/orbit/session-move/' + uuidToBase62(sessionId)
    && isCommitSha(moveSyncSha);
  const error = typeof moveSyncError === 'string' && moveSyncError.trim()
    ? moveSyncError : valid ? null : 'The source machine did not confirm the session branch and commit.';
  await db.sessionMachineMove.updateMany({
    where: { sessionId, runnerId, operationId: moveSyncId, phase, expiresAt: { gt: new Date() } },
    data: error ? { phase: 'failed', error } : {
      phase: 'pushed', ref: moveSyncRef, sha: moveSyncSha,
      // Not a reason to refuse the switch: without it the new machine works the base out itself.
      baseSha: isCommitSha(moveSyncBaseSha) ? moveSyncBaseSha : null,
    },
  });
}

export async function sessionMoveHeartbeat(
  db: Prisma.TransactionClient, runnerId: string, leaseOwner: string,
  results: RunnerHeartbeatRequest['sessionMoveResults'], draining: boolean,
): Promise<NonNullable<RunnerHeartbeatResponse['sessionMoveRequests']>> {
  const requests: NonNullable<RunnerHeartbeatResponse['sessionMoveRequests']> = [];
  const pending = await db.sessionMachineMove.findMany({
    where: { runnerId, phase: { in: ['push', 'fetch'] }, expiresAt: { gt: new Date() } },
    include: {
      session: {
        select: {
          ownerId: true, ...WORK_PEOPLE, mergeTarget: true, workspace: { select: { defaultMergeTarget: true } },
          task: {
            select: {
              codeless: true,
              project: { select: { codebases: { where: { slot: 'primary' }, select: { integrationRef: true }, take: 1 } } },
            },
          },
        },
      },
    },
  });
  for (const row of pending) {
    const { sessionId, operationId, branch, workDir, ref, sha, baseSha } = row;
    const result = Array.isArray(results) ? results.find(r => r?.sessionId === sessionId && r.moveSyncId === operationId) : undefined;
    const where = { sessionId, operationId, runnerId, phase: row.phase, expiresAt: { gt: new Date() } };
    if (result?.status === 'failed') {
      const error = typeof result.moveSyncError === 'string' && result.moveSyncError.trim()
        ? result.moveSyncError : 'The machine could not transfer the session branch.';
      await db.sessionMachineMove.updateMany({ where, data: { phase: 'failed', error } });
    } else if (row.phase === 'push' && result?.status === 'pushed') {
      await recordMovePush(db, runnerId, sessionId, 'push', result);
    } else if (row.phase === 'fetch' && result?.status === 'fetched' && ref && sha
      && result.moveSyncRef === ref && result.moveSyncSha === sha && !result.moveSyncError) {
      await db.sessionMachineMove.updateMany({ where, data: { phase: 'fetched' } });
    } else if (!draining) {
      // Asked of it only while it takes the session's work: a member's own may have been closed or taken back since.
      const refusal = await runnerRefusal(db, runnerId, row.session.ownerId, onlyPersonOf(row.session));
      if (refusal) {
        await db.sessionMachineMove.updateMany({ where, data: { phase: 'failed', error: refusal.message } });
        continue;
      }
      const { mergeTarget: recorded, workspace, task } = row.session;
      const line = task && !task.codeless ? task.project?.codebases[0]?.integrationRef : null;
      // As in the claim: the session has ended there, and its base is only sent if it is safe for this branch.
      const mergeTarget = recorded ?? (line ? branchName(line) : workspace?.defaultMergeTarget);
      requests.push({
        moveSyncId: operationId, sessionId, leaseOwner, workDir, branch,
        ...(row.phase === 'fetch'
          ? { action: 'fetch', moveSyncRef: ref!, moveSyncSha: sha!, ...(baseSha ? { moveSyncBaseSha: baseSha } : {}) }
          : { action: 'push', ...(mergeTarget ? { mergeTarget } : {}) }),
      });
    }
  }
  return requests;
}

/** What a claim carries until the new machine has recorded the checkout. The move wrote baseSha beside the pair. */
export function claimedMove(session: { moveSyncRef: string | null; moveSyncSha: string | null; baseSha: string | null }) {
  if (!session.moveSyncRef) return {};
  return {
    moveSyncRef: session.moveSyncRef, moveSyncSha: session.moveSyncSha!,
    ...(session.baseSha ? { moveSyncBaseSha: session.baseSha } : {}),
  };
}
