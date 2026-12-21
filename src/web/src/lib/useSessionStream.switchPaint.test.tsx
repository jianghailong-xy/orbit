// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiModule from '../api';
import { useSessionStream } from './useSessionStream';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getSessionEventPage: vi.fn(),
  getSessionEventPageAfter: vi.fn(),
  listApprovals: vi.fn(async () => []),
  listQueuedTurns: vi.fn(async () => ({ turns: [] })),
  getBackgroundShells: vi.fn(async () => []),
}));

const ev = (seq: number) => ({ seq, type: 'assistant', payload: { text: `m${seq}` }, ts: '2026-11-22T00:00:00Z' });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ev(from + i));

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {}
  close(): void {}
}

// What the pane holds once React hands the frame back to the browser: the last commit's state.
let painted: { events: number; seeding: boolean } = { events: -1, seeding: false };
function Probe({ id }: { id: string }): null {
  const s = useSessionStream({ sessionId: id, live: false, runStatus: 'COMPLETED', runTerminal: true });
  useLayoutEffect(() => {
    painted = { events: s.transcriptEvents.length, seeding: s.seeding };
  });
  return null;
}

let root: Root;
const qc = new QueryClient();
const tree = (id: string) => <QueryClientProvider client={qc}><Probe id={id} /></QueryClientProvider>;
const open = async (id: string): Promise<void> => {
  await act(async () => root.render(tree(id)));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
};
// One synchronous frame: render, commit, layout effects and the updates they schedule — but not
// passive effects, which a browser may run only after it has painted.
const switchTo = (id: string): void => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  flushSync(() => root.render(tree(id)));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
};

describe('the first frame after a session switch', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
    vi.mocked(apiModule.getSessionEventPage).mockImplementation(async () => ({ events: range(1, 20), hasMore: false }) as never);
    vi.mocked(apiModule.getSessionEventPageAfter).mockResolvedValue({ events: [], before: 20, after: null } as never);
    root = createRoot(document.createElement('div'));
  });
  afterEach(async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await act(async () => root.unmount());
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('shows the skeleton for an unvisited session, never an empty pane', async () => {
    await open('S1');
    expect(painted).toEqual({ events: 20, seeding: false });
    switchTo('S2');
    expect(painted).toEqual({ events: 0, seeding: true });
  });

  it('shows a visited session\'s cached transcript at once', async () => {
    await open('S1');
    await open('S2');
    switchTo('S1');
    expect(painted).toEqual({ events: 20, seeding: false });
  });
});
