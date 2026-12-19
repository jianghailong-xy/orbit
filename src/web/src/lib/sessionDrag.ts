// Dragging a session row onto a folder row: a shortcut for Move…'s first group, filing a session in
// a folder of its own workspace (docs/session-folders-move-design.md §7). Dropped on another
// workspace's row in the sidebar, it is Move… → Another Workspace with that workspace picked: the
// same server check and the same confirmation, into No Folder there. Move… stays the complete way to
// move. Pure, so the rules are tested without mounting the console.
import { sessionMovable } from './sessionSwipe';
import type { SessionListView } from './queries';

/** The drag data type a session row carries: its own, so the session pane's drop-to-upload (which
 *  takes `Files` only) and the composer (which takes text) never read a dragged row as theirs. */
export const SESSION_DRAG_TYPE = 'application/x-orbit-session';

/** What a drag carries, by the types its data transfer lists (the data itself can only be read on drop). */
export const dragCarriesSession = (types: readonly string[] | undefined): boolean =>
  !!types && Array.from(types).includes(SESSION_DRAG_TYPE);
export const dragCarriesFiles = (types: readonly string[] | undefined): boolean =>
  !!types && Array.from(types).includes('Files');

/** The session being dragged, as its row has it. */
export interface DraggedSession {
  id: string;
  title?: string | null;
  workspaceId: string;
  folderId: string | null;
  projectId?: string;
}

/** Where a drop lands: a folder of a workspace, or that workspace's list (`folderId` null, No Folder). */
export interface FolderDropTarget {
  workspaceId: string;
  folderId: string | null;
}

/**
 * What dropping the dragged session on a target does. `move` files it there; `here` is the folder
 * it is already in, which takes no drop (no request, no toast); `refused` is anything else — another
 * workspace's folder, which only Move… reaches. A session whose folder isn't among the workspace's
 * known folders (deleted since the list was read) is in no folder, where the list draws it.
 */
export function folderDropVerdict(
  dragged: DraggedSession,
  target: FolderDropTarget,
  knownFolderIds: ReadonlySet<string>,
): 'move' | 'here' | 'refused' {
  if (dragged.workspaceId !== target.workspaceId) return 'refused';
  if (target.folderId !== null && !knownFolderIds.has(target.folderId)) return 'refused';
  const current = dragged.folderId && knownFolderIds.has(dragged.folderId) ? dragged.folderId : null;
  return current === target.folderId ? 'here' : 'move';
}

/** How far the pointer must move from pointerdown before a click becomes a session drag (px). */
export const SESSION_DRAG_THRESHOLD = 6;

/** The drag under way, for drop targets outside the list (the sidebar's workspace rows). */
let activeDrag: (DraggedSession & { with?: DraggedSession[] }) | null = null;
export const setActiveSessionDrag = (drag: (DraggedSession & { with?: DraggedSession[] }) | null): void => {
  activeDrag = drag;
  if (!drag) setHoveredWorkspaceDrop(null);
};
export const activeSessionDrag = (): (DraggedSession & { with?: DraggedSession[] }) | null => activeDrag;

/** Which sidebar workspace row is currently hovered as a valid drop target for the active session drag. */
let hoveredWorkspaceId: string | null = null;
const workspaceHoverListeners = new Set<(workspaceId: string | null) => void>();
const workspaceDropHandlers = new Map<string, (session: DraggedSession) => void>();

export const setHoveredWorkspaceDrop = (workspaceId: string | null): void => {
  if (hoveredWorkspaceId === workspaceId) return;
  hoveredWorkspaceId = workspaceId;
  for (const listener of workspaceHoverListeners) listener(workspaceId);
};

export const hoveredWorkspaceDrop = (): string | null => hoveredWorkspaceId;

export const subscribeWorkspaceDropHover = (listener: (workspaceId: string | null) => void): (() => void) => {
  workspaceHoverListeners.add(listener);
  return () => { workspaceHoverListeners.delete(listener); };
};

export const registerWorkspaceDropHandler = (
  workspaceId: string,
  handler: (session: DraggedSession) => void,
): (() => void) => {
  workspaceDropHandlers.set(workspaceId, handler);
  return () => {
    if (workspaceDropHandlers.get(workspaceId) === handler) workspaceDropHandlers.delete(workspaceId);
  };
};

export const dispatchWorkspaceDrop = (workspaceId: string, session: DraggedSession): boolean => {
  const handler = workspaceDropHandlers.get(workspaceId);
  if (!handler) return false;
  handler(session);
  return true;
};

/** Whether a workspace's sidebar row takes the dragged session: one session (rows picked together
 *  each need their own confirmation, so only Move… takes them), from another workspace. */
export const workspaceDropTakes = (
  dragged: (DraggedSession & { with?: DraggedSession[] }) | null,
  workspaceId: string,
): dragged is DraggedSession => !!dragged && !dragged.with && dragged.workspaceId !== workspaceId;

/**
 * Whether a session row may be picked up. Only where there is somewhere to drop it — a workspace's
 * list, whose sidebar holds the other workspaces and may hold folder rows, or a folder's page, whose
 * head means No Folder — and only a row Move…
 * would file: not in Trash, and not a member that goes where its project's coordinator goes. A
 * project's row is its coordinator's session row, so it is asked about its coordinator, and the
 * members follow; a project with no coordinator is no session row and is never asked. Not on a
 * touch screen, where a held press opens the row's menu and a sideways one swipes it.
 */
export function sessionRowDraggable(
  row: {
    projectMembership?: { role: string } | null;
    projectMark?: unknown;
    [key: string]: unknown;
  },
  context: { view: SessionListView; dropTargets: boolean; touch: boolean; renaming: boolean },
): boolean {
  if (!context.dropTargets || context.touch || context.renaming || context.view === 'trash') return false;
  return sessionMovable(row) || !!row.projectMark;
}

/** How far the list scrolls on one frame of a drag held near its top or bottom edge (px): negative
 *  up, positive down, 0 away from both. Faster the closer the pointer is to the edge. */
export function dragEdgeScrollStep(
  pointerY: number,
  list: { top: number; bottom: number },
  edge = 48,
  maxStep = 16,
): number {
  const height = list.bottom - list.top;
  const zone = Math.min(edge, height / 3);
  if (zone <= 0 || pointerY < list.top || pointerY > list.bottom) return 0;
  const intoTop = list.top + zone - pointerY;
  if (intoTop > 0) return -Math.ceil((intoTop / zone) * maxStep);
  const intoBottom = pointerY - (list.bottom - zone);
  if (intoBottom > 0) return Math.ceil((intoBottom / zone) * maxStep);
  return 0;
}
