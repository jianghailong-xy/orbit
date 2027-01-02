import { encodeId, routeId } from './idCodec';

// The folder page each workspace's session list was last on (docs/session-folders-move-design.md §7):
// a workspace left on one of its folders comes back on that folder's page when the sidebar opens it
// again, not on its whole list (owner, 2026-10-27). In-memory only, as the console's last-open session
// per workspace is (WorkspaceView's `lastSessionByWorkspace`); a reload keeps its own `?folder=`.
const folderByWorkspace = new Map<string, string>();

/** The folder `workspaceId`'s list shows now — the route's `folder` param as it stands — or null on its
 *  own list. */
export function rememberListFolder(workspaceId: string, folder: string | null): void {
  if (folder) folderByWorkspace.set(workspaceId, folder);
  else folderByWorkspace.delete(workspaceId);
}

/** Where the sidebar opens `workspaceId`: its list, on the folder page it was left on. A folder deleted
 *  since is the console's to drop, as it drops any folder that isn't the workspace's. */
export const workspaceListPath = (workspaceId: string): string => {
  const folder = folderByWorkspace.get(workspaceId);
  return `/workspaces/${encodeId(workspaceId)}${folder ? `?folder=${encodeURIComponent(folder)}` : ''}`;
};

/**
 * The folder page the session list is on beside an open conversation in this tab. A conversation's
 * address carries no `?folder=` (owner 2026-11-25), so this tab-scoped entry keeps a reload on the
 * folder page (or root list) the reader was viewing — including when that folder is also expanded in
 * place on the workspace's root list (`orbit.sessionFolders.open.<workspaceId>`), or when the reader
 * entered a folder page while keeping another conversation open.
 */
export interface ConversationFolderPage {
  sessionId: string;
  workspaceId: string;
  folder: string | null;
}

const CONVERSATION_FOLDER_KEY = 'orbit.conversationFolderPage';

export function rememberConversationFolderPage(
  sessionId: string,
  workspaceId: string,
  folder: string | null,
): void {
  const sid = routeId(sessionId);
  const wid = routeId(workspaceId);
  if (!sid || !wid) return;
  const normalizedFolder = folder ? (routeId(folder) ?? null) : null;
  try {
    sessionStorage.setItem(
      CONVERSATION_FOLDER_KEY,
      JSON.stringify({ sessionId: sid, workspaceId: wid, folder: normalizedFolder }),
    );
  } catch {
    // Private/restricted storage: the choice lasts this load.
  }
}

export function keptConversationFolderEntry(
  sessionId: string | null | undefined,
  workspaceId?: string | null,
): ConversationFolderPage | null {
  const sid = routeId(sessionId);
  if (!sid) return null;
  try {
    const parsed = JSON.parse(sessionStorage.getItem(CONVERSATION_FOLDER_KEY) ?? 'null') as {
      sessionId?: unknown;
      workspaceId?: unknown;
      folder?: unknown;
    } | null;
    if (!parsed || typeof parsed.sessionId !== 'string' || typeof parsed.workspaceId !== 'string') return null;
    if (routeId(parsed.sessionId) !== sid) return null;
    const wid = workspaceId ? routeId(workspaceId) : null;
    const storedWid = routeId(parsed.workspaceId);
    if (!storedWid || (wid && storedWid !== wid)) return null;
    const folder = typeof parsed.folder === 'string'
      ? (routeId(parsed.folder) ?? null)
      : parsed.folder === null
        ? null
        : undefined;
    if (folder === undefined) return null;
    return { sessionId: sid, workspaceId: storedWid, folder };
  } catch {
    return null;
  }
}

export function keptConversationFolderPage(
  sessionId: string | null | undefined,
  workspaceId?: string | null,
): string | null | undefined {
  const entry = keptConversationFolderEntry(sessionId, workspaceId);
  return entry ? entry.folder : undefined;
}

export function clearConversationFolderPage(): void {
  try {
    sessionStorage.removeItem(CONVERSATION_FOLDER_KEY);
  } catch {
    // As above.
  }
}
