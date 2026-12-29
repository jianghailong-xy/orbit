import { deriveSessionLifecycleState, SessionEndReason, SessionLifecycleState } from '@orbit/shared';
import type { Prisma } from '@prisma/client';

import { sessionHasEnded, type SessionEndedRow } from '../common/session-release';
import { TURN_STATE_SELECT } from '../sessions/session-turn-state';

/** The end reasons that stop a sandbox with a preview: the session itself was ended, or its task was over. */
const PREVIEW_STOPPING_ENDS: readonly string[] = [
  SessionEndReason.ENDED, SessionEndReason.COMPLETED, SessionEndReason.DELETED, SessionEndReason.TASK_DONE, SessionEndReason.TASK_CANCELLED,
];

/** The preview routes sessionStopsSandbox reads: one that is not revoked is enough. */
export const LIVE_ROUTE = { where: { revokedAt: null }, select: { id: true }, take: 1 } satisfies Prisma.ManagedSandbox$routesArgs;

/** The session columns sessionStopsSandbox reads. */
export const SESSION_END_SELECT = {
  ...TURN_STATE_SELECT, endReason: true, completedAt: true, archivedAt: true, deletedAt: true,
} satisfies Prisma.SessionSelect;

/**
 * Whether the session a sandbox runs for stops it. Without a preview, any end does. With one, a link was given to a
 * person, so only a session filed in Completed or Trash, or ended for one of PREVIEW_STOPPING_ENDS, does: a failed
 * turn, an engine that exited, a lost runner, a stopped run and a move leave it to its idle time and its TTL.
 */
export function sessionStopsSandbox(row: { runsForSession: SessionEndedRow | null; routes: readonly unknown[] }): boolean {
  const session = row.runsForSession;
  if (!session || !sessionHasEnded(session)) return false;
  return row.routes.length === 0
    || deriveSessionLifecycleState(session) !== SessionLifecycleState.OPEN
    || PREVIEW_STOPPING_ENDS.includes(session.endReason ?? '');
}
