import { Prisma } from '@prisma/client';

import { sessionWorkspaceMachineIdSql } from './session-workspace-machine';

export const WORKSPACE_CLONING = 'WORKSPACE_CLONING';
export const WORKSPACE_CLONE_FAILED = 'WORKSPACE_CLONE_FAILED';

/** A session waits for its own machine's clone, not the workspace's current mirror. */
export function workspaceCloneHoldSql(session: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "workspace_machine" clone_gate
     WHERE clone_gate."id" = ${sessionWorkspaceMachineIdSql(session)}
       AND clone_gate."clone_state" <> 'READY'
  )`;
}

/** The clone gate's queued reason, or NULL when the machine does not hold the session. */
export function workspaceCloneReasonSql(session: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(
    SELECT CASE clone_gate."clone_state"
             WHEN 'FAILED' THEN ${WORKSPACE_CLONE_FAILED}::text
             ELSE ${WORKSPACE_CLONING}::text
           END
      FROM "workspace_machine" clone_gate
     WHERE clone_gate."id" = ${sessionWorkspaceMachineIdSql(session)}
       AND clone_gate."clone_state" <> 'READY'
  )`;
}

/** The same gate on a clone state already read: the reason, or null. */
export function workspaceCloneReason(cloneState: string | null | undefined): typeof WORKSPACE_CLONING | typeof WORKSPACE_CLONE_FAILED | null {
  if (cloneState == null || cloneState === 'READY') return null;
  return cloneState === 'FAILED' ? WORKSPACE_CLONE_FAILED : WORKSPACE_CLONING;
}
