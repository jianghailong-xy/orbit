// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPS_HOLD_MAX_MS, useStripsHeld, useWaitsForStrips } from './useStripsHeld';

let root: Root;
let client: QueryClient;
let drawn: boolean[];
const keys = (id: string) => [['tasks', id], ['sandboxes', id]];

function Probe({ id, ready }: { id: string | null; ready: boolean }) {
  drawn.push(useStripsHeld({ sessionId: id, reads: id ? keys(id) : [], ready }));
  return null;
}
const render = (id: string | null, ready = true) => act(async () => {
  root.render(<QueryClientProvider client={client}><Probe id={id} ready={ready} /></QueryClientProvider>);
});
const answer = (key: string, id: string) => act(async () => { client.setQueryData([key, id], []); });

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  client = new QueryClient();
  root = createRoot(document.createElement('div'));
  drawn = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe('useStripsHeld', () => {
  it('holds every strip until the last read has answered', async () => {
    await render('A', false);
    await answer('tasks', 'A');
    await answer('sandboxes', 'A');
    expect(drawn.at(-1)).toBe(true);
    await render('A', true);
    expect(drawn.at(-1)).toBe(false);
  });

  it('never holds a session whose reads are cached, not even for its first frame', async () => {
    await answer('tasks', 'A');
    await answer('sandboxes', 'A');
    await render('A');
    expect(drawn).not.toContain(true);
  });

  it('counts a read that failed as answered', async () => {
    await answer('tasks', 'A');
    await render('A');
    await act(async () => {
      await client.prefetchQuery({ queryKey: ['sandboxes', 'A'], queryFn: () => Promise.reject(new Error('404')), retry: false });
    });
    expect(drawn.at(-1)).toBe(false);
  });

  it('stops waiting at the cap, and stays shown', async () => {
    await render('A');
    await act(async () => { await vi.advanceTimersByTimeAsync(STRIPS_HOLD_MAX_MS - 1); });
    expect(drawn.at(-1)).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(drawn.at(-1)).toBe(false);
    await render('A', false);
    expect(drawn.at(-1)).toBe(false);
  });

  it('judges the next session afresh', async () => {
    await answer('tasks', 'A');
    await answer('sandboxes', 'A');
    await render('A');
    await render('B');
    expect(drawn.at(-1)).toBe(true);
    await render('A');
    expect(drawn.at(-1)).toBe(false);
  });
});

describe('useWaitsForStrips', () => {
  let waits: boolean[];
  function Pane(v: Parameters<typeof useWaitsForStrips>[0]) {
    waits.push(useWaitsForStrips(v));
    return null;
  }
  const open = (over: Partial<Parameters<typeof useWaitsForStrips>[0]> = {}) => act(async () => {
    root.render(<Pane sessionId="A" landed hasRows stripsHeld {...over} />);
  });
  beforeEach(() => { waits = []; });

  it('keeps a landed conversation covered until the strips are ready, then never covers it again', async () => {
    await open();
    expect(waits.at(-1)).toBe(true);
    await open({ stripsHeld: false });
    expect(waits.at(-1)).toBe(false);
    waits = [];
    await open({ stripsHeld: true });
    expect(waits).not.toContain(true);
  });

  it('does not cover a conversation that landed empty when its first row comes', async () => {
    await open({ hasRows: false });
    waits = [];
    await open();
    expect(waits).not.toContain(true);
  });

  it('judges a return afresh', async () => {
    await open({ stripsHeld: false });
    await open({ sessionId: 'B', stripsHeld: false });
    await open();
    expect(waits.at(-1)).toBe(true);
  });
});
