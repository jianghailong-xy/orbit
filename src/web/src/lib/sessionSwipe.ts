import type { SessionListView } from './queries';

// Touch swipe actions on a session row, laid out the way the iOS list lays them out
// (`SessionRowActions.swift`): a rightward swipe reveals the positive actions on the leading edge,
// a leftward one reveals Delete on the trailing edge, with Move and Share inside it. Pure, so a
// gesture's outcome is testable without mounting the workspace.

export type SwipeSide = 'leading' | 'trailing';
export type SwipeAction = 'complete' | 'restore' | 'pin' | 'share' | 'move' | 'delete' | 'purge';

/** Width of one revealed action button's slot (px), and the gap at the screen edge, between slots
 *  and before the slid row — the iOS row's (`RowSwipeGeometry.slot` / `gap`) and the mockup's
 *  (docs/mocks/session-move/01-swipe-and-move). */
export const SWIPE_ACTION_WIDTH = 60;
export const SWIPE_ACTION_GAP = 10;

/** How far a row slides to show this many buttons: two make 150, three make 220. */
const openWidth = (count: number): number => (count ? count * SWIPE_ACTION_WIDTH + (count + 1) * SWIPE_ACTION_GAP : 0);
/** How far past a fully revealed edge the row still follows the finger (px). */
const OVERDRAG = 20;
/** Dragging an open edge back toward closed by more than this (px) shuts it. */
const CLOSE_SLOP = 16;
/** Share of the row's width a rightward drag must pass for its release to be a full swipe. */
const FULL_SWIPE_FRACTION = 0.6;

/**
 * The actions each edge reveals, outermost first. As on iOS: a full swipe performs the first
 * leading action, Pin rides along everywhere but Trash, and Delete is never a full swipe — in Trash
 * it is the permanent purge. Share and Move sit inside Delete, so the row reads Share · Move ·
 * Delete from left to right (docs/session-folders-move-design.md §2); Trash has neither, since a
 * trashed session can't be shared or filed.
 */
export function sessionSwipeActions(view: SessionListView, movable = true): Record<SwipeSide, SwipeAction[]> {
  if (view === 'trash') return { leading: ['restore'], trailing: ['purge'] };
  return {
    leading: [view === 'completed' ? 'restore' : 'complete', 'pin'],
    trailing: movable ? ['delete', 'move', 'share'] : ['delete', 'share'],
  };
}

/** Whether a session can be moved on its own: a project's members go where its coordinator goes, so
 *  only the coordinator — or a session in no project — offers Move, in the menu and on the swipe
 *  alike (OrbitKit `SessionRowActions.moveAction`). */
export const sessionMovable = (session: { projectMembership?: { role: string } | null; [key: string]: unknown }): boolean =>
  !session.projectMembership || session.projectMembership.role === 'COORDINATOR';

/** One edge's actions in the order they sit on screen, left to right: the leading edge's outermost
 *  is at the row's left end, the trailing edge's at its right end. */
export const swipeActionsOnScreen = <T = SwipeAction>(side: SwipeSide, actions: readonly T[]): T[] =>
  side === 'leading' ? [...actions] : [...actions].reverse();

/** The distance (px) over which a half-revealed button grows in. */
const SWIPE_GROWTH = 30;

/** How far a side's button has grown in, 0 to 1, with the row slid `revealed` px: button `index`,
 *  counted from the screen edge inward, grows from a dot over the last `SWIPE_GROWTH` px before its
 *  slot is clear of the row, so a partial swipe shows whole small buttons, never clipped slivers
 *  (OrbitKit `RowSwipeGeometry.reveal`). */
export function swipeReveal(index: number, revealed: number): number {
  const clear = openWidth(index + 1);
  return Math.min(1, Math.max(0, (Math.abs(revealed) - (clear - SWIPE_GROWTH)) / SWIPE_GROWTH));
}

export interface SwipeWidths {
  leadingWidth: number;
  trailingWidth: number;
}

export interface SwipeGeometry extends SwipeWidths {
  /** Offset at or past which releasing performs the first leading action; null when it can't run. */
  fullSwipeAt: number | null;
  /** Furthest the content may slide right. */
  maxOffset: number;
}

/** How wide each edge's revealed actions are: a slot per action, with the gaps around them. Any row's action set —
 *  a session's (`sessionSwipeActions`) or a project's Pin and Move. */
export function actionWidths(actions: Record<SwipeSide, readonly unknown[]>): SwipeWidths {
  return {
    leadingWidth: openWidth(actions.leading.length),
    trailingWidth: openWidth(actions.trailing.length),
  };
}

export function swipeWidths(view: SessionListView, movable = true): SwipeWidths {
  return actionWidths(sessionSwipeActions(view, movable));
}

/** A row's swipe geometry from the widths of its action set. `canFullSwipe` is whether the first
 *  leading action can run now. */
export function actionGeometry(widths: SwipeWidths, rowWidth: number, canFullSwipe: boolean): SwipeGeometry {
  return {
    ...widths,
    fullSwipeAt: canFullSwipe ? rowWidth * FULL_SWIPE_FRACTION : null,
    maxOffset: canFullSwipe ? rowWidth : widths.leadingWidth + OVERDRAG,
  };
}

/** `canFullSwipe` is whether the first leading action (Complete / Move to Open) can run now. */
export function swipeGeometry(
  view: SessionListView,
  rowWidth: number,
  canFullSwipe: boolean,
  movable = true,
): SwipeGeometry {
  return actionGeometry(swipeWidths(view, movable), rowWidth, canFullSwipe);
}

/** Where a row's content rests (px; positive = slid right) with `side` held open. */
export function restingOffset(side: SwipeSide | null, w: SwipeWidths): number {
  return side === 'leading' ? w.leadingWidth : side === 'trailing' ? -w.trailingWidth : 0;
}

/** The content's offset while a finger that went down with `from` open has moved `mx` px. */
export function dragOffset(from: SwipeSide | null, mx: number, g: SwipeGeometry): number {
  return Math.max(-(g.trailingWidth + OVERDRAG), Math.min(g.maxOffset, restingOffset(from, g) + mx));
}

export function isFullSwipe(offset: number, g: SwipeGeometry): boolean {
  return g.fullSwipeAt !== null && offset >= g.fullSwipeAt;
}

/**
 * What a release at `offset` does. Past the full-swipe mark it performs the first leading action
 * and closes. Otherwise the side the content sits on opens once it is half revealed — or, when that
 * side was already open, stays open unless dragged back by more than a small slop.
 */
export function settleSwipe(
  from: SwipeSide | null,
  offset: number,
  g: SwipeGeometry,
): { open: SwipeSide | null; fullSwipe: boolean } {
  if (isFullSwipe(offset, g)) return { open: null, fullSwipe: true };
  const side: SwipeSide | null = offset > 0 ? 'leading' : offset < 0 ? 'trailing' : null;
  if (!side) return { open: null, fullSwipe: false };
  const width = side === 'leading' ? g.leadingWidth : g.trailingWidth;
  const needed = from === side ? width - CLOSE_SLOP : width / 2;
  return { open: Math.abs(offset) >= needed ? side : null, fullSwipe: false };
}
