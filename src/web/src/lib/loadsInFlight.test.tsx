// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { trackLoad, useLoadsInFlight } from './loadsInFlight';

describe('trackLoad', () => {
  it('notifies only when the count crosses zero', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const seen: boolean[] = [];
    function Probe() {
      seen.push(useLoadsInFlight());
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    const settle: Array<() => void> = [];
    const picture = () => trackLoad(new Promise<void>((resolve) => settle.push(resolve)));
    await act(async () => { void picture(); });
    await act(async () => { void picture(); void picture(); });
    await act(async () => { settle[0](); settle[1](); });
    expect(seen).toEqual([false, true]); // two more starts and two ends while one is still coming: no render
    await act(async () => { settle[2](); });
    expect(seen).toEqual([false, true, false]);
    await act(async () => root.unmount());
  });

  it('counts a picture that fails as done', async () => {
    let fail!: (e: Error) => void;
    const loading = trackLoad(new Promise<void>((_, reject) => { fail = reject; }));
    fail(new Error('gone'));
    await expect(loading).rejects.toThrow('gone');
  });
});
