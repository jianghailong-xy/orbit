// @vitest-environment jsdom
import { act, useEffect, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVEAL_HOLD_MAX_MS, useRevealHeld } from './useRevealHeld';

type View = Parameters<typeof useRevealHeld>[0];
// Every committed value of `held`, and whether a passive effect ever saw one that was true.
let committed: boolean[];
let passiveSawHeld: boolean;
function Pane(view: View) {
  const held = useRevealHeld(view);
  useLayoutEffect(() => { committed.push(held); });
  useEffect(() => { if (held) passiveSawHeld = true; });
  return null;
}

let root: Root;
const render = async (view: Partial<View> & { sessionId: string }): Promise<void> => {
  const full: View = { seeding: false, landed: true, eligible: true, pending: false, ...view };
  await act(async () => root.render(<Pane {...full} />));
};
const last = (): boolean | undefined => committed.at(-1);
const coldOpen = async (id: string, landedView: Partial<View> = {}): Promise<void> => {
  await render({ sessionId: id, seeding: true, landed: false });
  await render({ sessionId: id, pending: true, ...landedView });
};

describe('useRevealHeld', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    committed = [];
    passiveSawHeld = false;
    root = createRoot(document.createElement('div'));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
  });

  it('holds a cold open until pending clears', async () => {
    await coldOpen('S1');
    expect(last()).toBe(true);
    await render({ sessionId: 'S1', pending: false });
    expect(last()).toBe(true); // over on the next task, so a picture started in this commit can cancel it
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(last()).toBe(false);
  });

  it('ends at the cap when pending never clears', async () => {
    await coldOpen('S1');
    await act(async () => { await vi.advanceTimersByTimeAsync(REVEAL_HOLD_MAX_MS - 1); });
    expect(last()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(last()).toBe(false);
  });

  it('an empty session that gets its first row later is never held', async () => {
    await coldOpen('S1', { eligible: false });
    await render({ sessionId: 'S1', eligible: true, pending: true });
    expect(committed.every((held) => !held)).toBe(true);
  });

  it('an aimed open is never held, including after the aim clears', async () => {
    await coldOpen('S1', { eligible: false });
    await render({ sessionId: 'S1', eligible: true, pending: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(REVEAL_HOLD_MAX_MS); });
    expect(committed.every((held) => !held)).toBe(true);
  });

  it('an ineligible landing ends in the layout phase', async () => {
    await coldOpen('S1', { eligible: false });
    expect(passiveSawHeld).toBe(false);
    expect(last()).toBe(false);
  });

  it('leaving mid-hold and returning warm is not held', async () => {
    await coldOpen('S1');
    expect(last()).toBe(true);
    await render({ sessionId: 'S2' }); // a cached session: never seeding
    await render({ sessionId: 'S1', pending: true }); // back, cached now
    expect(committed.slice(-2)).toEqual([false, false]);
  });

  it('a second cold open of the same session holds again', async () => {
    await coldOpen('S1');
    await act(async () => { await vi.advanceTimersByTimeAsync(REVEAL_HOLD_MAX_MS); });
    await render({ sessionId: 'S2' });
    await coldOpen('S1');
    expect(last()).toBe(true);
  });

  it('a hold that ended stays over while pending comes back', async () => {
    await coldOpen('S1');
    await render({ sessionId: 'S1', pending: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await render({ sessionId: 'S1', pending: true });
    expect(last()).toBe(false);
  });
});
