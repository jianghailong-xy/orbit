import { uuidToBase62, type RunnerHeartbeatRequest, type RunnerHeartbeatResponse, type SessionMoveReport } from '@orbit/shared';
import type { Prisma } from '@prisma/client';

export const SESSION_MACHINE_MOVE_V1 = 'session-machine-move/v1';

/** The lease-fenced release and the heartbeat of an already released source report the same tip.
 * A stale result cannot advance a retry, or a push advance the fetch on the other runner. */
export async function recordMovePush(
  db: Prisma.TransactionClient, runnerId: string, sessionId: string, phase: 'release' | 'push', report: SessionMoveReport,
) {
  const { moveSyncId, moveSyncRef, moveSyncSha, moveSyncError } = report;
  if (typeof moveSyncId !== 'string') return;
  const valid = moveSyncRef === 'refs/orbit/session-move/' + uuidToBase62(sessionId)
    && typeof moveSyncSha === 'string' && /^[a-f0-9]{40}$/.test(moveSyncSha);
  const error = typeof moveSyncError === 'string' && moveSyncError.trim()
    ? moveSyncError : valid ? null : 'The source machine did not confirm the session branch and commit.';
  await db.sessionMachineMove.updateMany({
    where: { sessionId, runnerId, operationId: moveSyncId, phase, expiresAt: { gt: new Date() } },
    data: error ? { phase: 'failed', error } : { phase: 'pushed', ref: moveSyncRef, sha: moveSyncSha },
  });
}

export async function sessionMoveHeartbeat(
  db: Prisma.TransactionClient, runnerId: string, leaseOwner: string,
  results: RunnerHeartbeatRequest['sessionMoveResults'], draining: boolean,
): Promise<NonNullable<RunnerHeartbeatResponse['sessionMoveRequests']>> {
  const requests: NonNullable<RunnerHeartbeatResponse['sessionMoveRequests']> = [];
  const pending = await db.sessionMachineMove.findMany({
    where: { runnerId, phase: { in: ['push', 'fetch'] }, expiresAt: { gt: new Date() } },
  });
  for (const row of pending) {
    const { sessionId, operationId, branch, workDir, ref, sha } = row;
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
      requests.push({
        moveSyncId: operationId, sessionId, leaseOwner, workDir, branch,
        ...(row.phase === 'fetch'
          ? { action: 'fetch', moveSyncRef: ref!, moveSyncSha: sha! }
          : { action: 'push' }),
      });
    }
  }
  return requests;
}
