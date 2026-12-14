// The one order the user arranges: the sidebar, ⌘1‒9, ⌘↑/↓ and the default landing all read it.
// `position` comes first (written by a reorder, or by migration 0369 for every workspace that
// existed); workspaces never placed (position null) follow, oldest-first by `createdAt` — mirroring
// the server. The runner is not a sort key, with one exception kept from the old Shared group: a
// config-only workspace stays below every workspace with an accessible console.

import { arrayMove } from '@dnd-kit/sortable';

export interface OrderableWorkspace {
  source?: string;
  machines?: readonly { runnerId: string }[];
  id: string;
  createdAt: string;
  // The slot the user arranged it into (0-based). null until placed, so it sorts last.
  position?: number | null;
  // The primary runner, also present on older payloads without attachments.
  runnerId?: string | null;
  runner?: { id: string } | null;
}

/** The workspace id → runner id, whichever shape the payload carries (nested `runner` or flat). */
export const workspaceRunnerId = (a: OrderableWorkspace): string | null => a.runner?.id ?? a.runnerId ?? null;

export const workspaceIsOpenable = (a: OrderableWorkspace): boolean =>
  a.source === 'GITHUB' || workspaceRunnerId(a) !== null;

export function orderWorkspaces<T extends OrderableWorkspace>(workspaces: readonly T[]): T[] {
  return [...workspaces].sort((a, b) => {
    const ha = workspaceIsOpenable(a) ? 0 : 1;
    const hb = workspaceIsOpenable(b) ? 0 : 1;
    if (ha !== hb) return ha - hb;
    const pa = a.position ?? null;
    const pb = b.position ?? null;
    if (pa !== null && pb !== null) return pa - pb;
    if (pa !== null) return -1;
    if (pb !== null) return 1;
    return a.createdAt < b.createdAt ? -1 : 1;
  });
}

/**
 * The full id list POST /workspaces/reorder takes once `activeId` is dropped on `overId`'s row, or
 * null when the drop moves nothing.
 */
export function reorderedWorkspaceIds(
  ordered: readonly { id: string }[],
  activeId: string,
  overId: string,
): string[] | null {
  const ids = ordered.map((a) => a.id);
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return null;
  return arrayMove(ids, from, to);
}

/** The first workspace whose console can open, including GitHub workspaces awaiting a machine. */
export function firstOpenableWorkspace<T extends OrderableWorkspace>(workspaces: readonly T[]): T | undefined {
  return orderWorkspaces(workspaces).find(workspaceIsOpenable);
}
