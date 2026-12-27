// A folder opened in place on the workspace's own list (board docs/mocks/session-folder-expand/02-board):
// its first few sessions under its row, and which folders are open, remembered on this device.
import { filedListPage } from './sessionFolders';
import { MOBILE_QUERY } from './useMediaQuery';

/** How many of a folder's sessions show under its open row on the web; more than this, and the last row
 *  is Show all. */
export const FOLDER_PREVIEW_CAP = 8;

/**
 * A folder's rows in preview order: the ones waiting on you first, the rest in the folder page's order.
 */
export function folderPreviewOrder<T>(
  rows: readonly T[],
  needsYou: (row: T) => boolean,
): T[] {
  return [...rows.filter(needsYou), ...rows.filter((row) => !needsYou(row))];
}

/**
 * The rows an open folder shows, in `rows`' order (the folder page's) except that the ones waiting on
 * you come first. The open one is never cut off: past the cap it takes the last place. Nothing else
 * moves, so opening a row doesn't move it under the pointer.
 */
export function folderPreview<T extends { id: string }>(
  rows: readonly T[],
  needsYou: (row: T) => boolean,
  selectedId: string | null,
  cap = FOLDER_PREVIEW_CAP,
): T[] {
  const ordered = folderPreviewOrder(rows, needsYou);
  const shown = ordered.slice(0, cap);
  const open = selectedId ? ordered.slice(cap).find((row) => row.id === selectedId) : undefined;
  return open ? [...shown.slice(0, cap - 1), open] : shown;
}

const storeKey = (workspaceId: string): string => `orbit.sessionFolders.open.${workspaceId}`;

/** The folders open on `workspaceId`'s list on this device; none until one is opened, and none at phone width,
 *  where a folder's row opens its page instead (docs/mocks/mobile-web-session-list). */
export function readOpenFolders(workspaceId: string): Set<string> {
  if (typeof window.matchMedia === 'function' && window.matchMedia(MOBILE_QUERY).matches) return new Set();
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storeKey(workspaceId)) ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * The page a conversation's list opens on: the page it is filed on (filedListPage), except that a session
 * whose folder is open in place on its workspace's list on this device stays on that list, where the
 * folder's rows show it. The splash warms this page's read on a reload, and the console starts on it.
 */
export function conversationListPage(
  session: { runSource?: string | null; folderId?: string | null },
  workspaceId: string | null | undefined,
): string | null {
  const page = filedListPage(session);
  return page && workspaceId && session.folderId && readOpenFolders(workspaceId).has(session.folderId) ? null : page;
}

export function writeOpenFolders(workspaceId: string, open: ReadonlySet<string>): void {
  try {
    if (open.size) localStorage.setItem(storeKey(workspaceId), JSON.stringify([...open]));
    else localStorage.removeItem(storeKey(workspaceId));
  } catch {
    // Private mode: the folders stay open for this page.
  }
}
