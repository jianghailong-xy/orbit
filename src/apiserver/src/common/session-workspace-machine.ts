import { Prisma } from '@prisma/client';

/** A pinned machine wins, even after detach. Only an unstamped session can use the active pair. */
export function sessionWorkspaceMachineIdSql(session: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`COALESCE(${session}."workspace_machine_id", (
    SELECT wm."id" FROM "workspace_machine" wm
     WHERE wm."workspace_id" = ${session}."workspace_id"
       AND wm."runner_id" = ${session}."assigned_runner_id"
       AND wm."deleted_at" IS NULL
  ))`;
}

// Wake and directory reads use the same machine as the claim, not the workspace mirror.
export async function sessionMachineCheckout(db: Pick<Prisma.TransactionClient, '$queryRaw'>, sessionId?: string | null): Promise<{ runnerId: string; workDir: string | null } | null> {
  if (!sessionId) return null;
  const [row] = await db.$queryRaw<{ runnerId: string; workDir: string | null }[]>`
    SELECT wm."runner_id" AS "runnerId", wm."work_dir" AS "workDir" FROM "session" s
    JOIN "workspace_machine" wm ON wm."id" = ${sessionWorkspaceMachineIdSql(Prisma.sql`s`)}
    WHERE s."id" = ${sessionId}::uuid
  `;
  return row ?? null;
}

export const claimMachineSelect = { workDir: true, autoCreateWorkDir: true, autoInitGit: true, env: true } as const;

export function workspaceMachineEnv(workspaceEnv: Prisma.JsonValue | undefined, machineEnv: Prisma.JsonValue | undefined) {
  const base = workspaceEnv as Record<string, string> | null | undefined;
  return machineEnv == null ? base ?? null : { ...base, ...machineEnv as Record<string, string> };
}
