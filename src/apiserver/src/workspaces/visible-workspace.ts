import { Prisma } from '@prisma/client';

/**
 * Workspaces Orbit makes for itself (Workspace.systemPurpose, migration 2047; docs/drive-chat-runs-on-cloud.md S5, S6).
 *
 * The one there is today is the owner's Drive-chat workspace: on their Orbit Cloud runner, workDir /home/orbit/Drive,
 * made by the first Drive chat (drive/drive-chat.ts). It is the owner's, and its sessions show in the session list as
 * any session's do, but it is no workspace the owner picks, edits or hands work to:
 *
 *   - every owner-facing read of workspaces filters it out with VISIBLE_WORKSPACE (or visibleWorkspaceSql in raw SQL):
 *     listings and pickers, agent_list, the name-taken read, the reads behind a door that stores a workspace (a task's
 *     assignee, a schedule, Feishu, a project's coordinator, an access token's confinement, a session's move);
 *   - so every such door answers it as it answers a workspace that is not there, and every write door (edit, delete,
 *     reorder, permission rules, the runner's approval door, restore) refuses it as absent;
 *   - the reads a runner makes of its own workspaces keep seeing it (workspace-visibility-census.spec.ts lists them):
 *     the runner runs its sessions in it.
 *
 * The only session it takes is a Drive chat: SessionsService.create looks a workspace up with VISIBLE_WORKSPACE unless
 * the session is one.
 */

/** Workspace.systemPurpose of the owner's Drive-chat workspace. */
export const DRIVE_CHAT_PURPOSE = 'DRIVE_CHAT';

/** A workspace the owner made and has not deleted: what every owner-facing read lists. */
export const VISIBLE_WORKSPACE = { deletedAt: null, systemPurpose: null } as const satisfies Prisma.WorkspaceWhereInput;

/** VISIBLE_WORKSPACE in raw SQL, over the workspace row aliased `alias` (an identifier this code wrote, never input). */
export function visibleWorkspaceSql(alias: string): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/u.test(alias)) throw new Error(`visibleWorkspaceSql: ${JSON.stringify(alias)} is no SQL alias`);
  return Prisma.raw(`${alias}."deleted_at" IS NULL AND ${alias}."system_purpose" IS NULL`);
}

/** A workspace Orbit made for itself: one VISIBLE_WORKSPACE leaves out whether or not it is deleted. */
export function isSystemWorkspace(workspace: { systemPurpose: string | null } | null | undefined): boolean {
  return !!workspace?.systemPurpose;
}
