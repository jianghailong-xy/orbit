import { describe, expect, it } from 'vitest';
import {
  dragOffset,
  isFullSwipe,
  restingOffset,
  sessionMovable,
  sessionSwipeActions,
  settleSwipe,
  swipeActionsOnScreen,
  swipeGeometry,
  swipeReveal,
} from './sessionSwipe';

// A 400px phone row. Open reveals two leading actions (150px) and three trailing (220px); a full
// swipe is armed at 60% of the row (240px).
const ROW = 400;
const open = swipeGeometry('open', ROW, true);

describe('sessionSwipeActions', () => {
  // Hand-synced with `SessionRowActions.swift`: leading = positive actions (outermost first, the
  // full-swipe one leads), trailing = Delete outermost, then Move, then Share.
  it('lays each list out like the iOS row', () => {
    expect(sessionSwipeActions('open')).toEqual({
      leading: ['complete', 'pin'],
      trailing: ['delete', 'move', 'share'],
    });
    expect(sessionSwipeActions('completed')).toEqual({
      leading: ['restore', 'pin'],
      trailing: ['delete', 'move', 'share'],
    });
    expect(sessionSwipeActions('trash')).toEqual({ leading: ['restore'], trailing: ['purge'] });
  });

  // A project's member goes where its coordinator goes, so its row offers no Move — on the swipe as
  // in the menu, and the trailing edge is narrower by the one button it lost.
  it('offers Move only to a session that can be moved on its own', () => {
    expect(sessionSwipeActions('open', false).trailing).toEqual(['delete', 'share']);
    expect(swipeGeometry('open', ROW, true, false).trailingWidth).toBe(150);
    expect(sessionMovable({})).toBe(true);
    expect(sessionMovable({ projectMembership: null })).toBe(true);
    expect(sessionMovable({ projectMembership: { role: 'COORDINATOR' } })).toBe(true);
    expect(sessionMovable({ projectMembership: { role: 'TASK' } })).toBe(false);
  });

  it('reads Share · Move · Delete from left to right on the trailing edge', () => {
    const { leading, trailing } = sessionSwipeActions('open');
    expect(swipeActionsOnScreen('leading', leading)).toEqual(['complete', 'pin']);
    expect(swipeActionsOnScreen('trailing', trailing)).toEqual(['share', 'move', 'delete']);
  });
});

describe('settleSwipe', () => {
  it('opens the side a closed row was dragged to once half of it shows', () => {
    expect(settleSwipe(null, dragOffset(null, 74, open), open)).toEqual({ open: null, fullSwipe: false });
    expect(settleSwipe(null, dragOffset(null, 75, open), open)).toEqual({
      open: 'leading',
      fullSwipe: false,
    });
    expect(settleSwipe(null, dragOffset(null, -109, open), open).open).toBeNull();
    expect(settleSwipe(null, dragOffset(null, -110, open), open).open).toBe('trailing');
  });

  it('keeps an open side through a small drag back and shuts it past the slop', () => {
    expect(settleSwipe('leading', dragOffset('leading', -16, open), open).open).toBe('leading');
    expect(settleSwipe('leading', dragOffset('leading', -17, open), open).open).toBeNull();
    expect(settleSwipe('trailing', dragOffset('trailing', 16, open), open).open).toBe('trailing');
    expect(settleSwipe('trailing', dragOffset('trailing', 17, open), open).open).toBeNull();
  });

  it('carries one drag from an open side through to the other', () => {
    const offset = dragOffset('leading', -260, open);
    expect(offset).toBe(-110);
    expect(settleSwipe('leading', offset, open).open).toBe('trailing');
  });

  it('performs the first leading action on a release past 60% of the row, and closes', () => {
    expect(isFullSwipe(dragOffset(null, 239, open), open)).toBe(false);
    expect(settleSwipe(null, dragOffset(null, 239, open), open)).toEqual({
      open: 'leading',
      fullSwipe: false,
    });
    expect(settleSwipe(null, dragOffset(null, 240, open), open)).toEqual({
      open: null,
      fullSwipe: true,
    });
    // Dragged past the mark and back under it: no longer a full swipe.
    expect(settleSwipe('leading', dragOffset('leading', 89, open), open).fullSwipe).toBe(false);
  });

  it('cannot full swipe while the first action is unavailable', () => {
    const blocked = swipeGeometry('open', ROW, false);
    const offset = dragOffset(null, 390, blocked);
    expect(offset).toBe(170); // stops just past the revealed actions
    expect(settleSwipe(null, offset, blocked)).toEqual({ open: 'leading', fullSwipe: false });
  });

  it('never turns a long leftward drag into Delete', () => {
    const offset = dragOffset(null, -390, open);
    expect(offset).toBe(-240);
    expect(settleSwipe(null, offset, open)).toEqual({ open: 'trailing', fullSwipe: false });
  });

  it('rests Trash rows on its single-action edges', () => {
    const trash = swipeGeometry('trash', ROW, true);
    expect(restingOffset('leading', trash)).toBe(80);
    expect(restingOffset('trailing', trash)).toBe(-80);
    expect(settleSwipe(null, dragOffset(null, 40, trash), trash).open).toBe('leading');
  });
});

describe('swipeReveal', () => {
  // A half-swiped row shows whole, smaller buttons (as iOS does), not each squeezed into a share of
  // the gap and clipped into slivers.
  // A slot is clear once the row has slid past it and the gaps either side: 80, 150, 220.
  it('grows each button in over the last 30px before its slot clears, outermost first', () => {
    expect(swipeReveal(0, 0)).toBe(0);
    expect(swipeReveal(0, 50)).toBe(0);
    expect(swipeReveal(0, 65)).toBe(0.5);
    expect(swipeReveal(0, 80)).toBe(1);
    expect(swipeReveal(1, 120)).toBe(0);
    expect(swipeReveal(2, -205)).toBe(0.5); // trailing drags are negative
    expect(swipeReveal(2, -220)).toBe(1);
  });
});
