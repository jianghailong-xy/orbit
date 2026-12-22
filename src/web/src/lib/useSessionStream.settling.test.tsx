// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiModule from '../api';
import * as store from './transcriptStore';
import { useSessionStream } from './useSessionStream';

vi.mock('./transcriptStore', async (importOriginal) => {
  const real = await importOriginal<typeof import('./transcriptStore')>();
  return { ...real, loadTranscript: vi.fn(async () => null), saveTranscript: vi.fn() };
});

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

// Every committed (settling, rows) pair, so a test can say what was on screen while it settled.
let seen: { settling: boolean; rows: number }[];
function Probe({ id }: { id: string }): null {
  const s = useSessionStream({ sessionId: id, live: false, runStatus: 'COMPLETED', runTerminal: true });
  seen.push({ settling: s.settling, rows: s.transcriptEvents.length });
  return null;
}

let root: Root;
const qc = new QueryClient();
const open = async (id: string): Promise<void> => {
  await act(async () => root.render(<QueryClientProvider client={qc}><Probe id={id} /></QueryClientProvider>));
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

describe('useSessionStream settling', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
    seen = [];
    root = createRoot(document.createElement('div'));
  });
  afterEach(async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await act(async () => root.unmount());
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('a cold tail page settles only once the rows its first paint held back are drawn', async () => {
    vi.mocked(apiModule.getSessionEventPage).mockResolvedValue({ events: range(1, 120), hasMore: false } as never);
    await open('S1');
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(seen.find((c) => c.rows === 50)?.settling).toBe(true); // the first slice, still settling
    expect(seen.at(-1)).toEqual({ settling: false, rows: 120 });
    expect(seen.some((c) => !c.settling && c.rows > 0 && c.rows < 120)).toBe(false);
  });

  it('a stored copy settles only once the page after it has answered', async () => {
    vi.mocked(store.loadTranscript).mockResolvedValue({ events: range(1, 30), oldestSeq: 1, hasMoreOlder: false } as never);
    const after = deferred<unknown>();
    vi.mocked(apiModule.getSessionEventPageAfter).mockReturnValue(after.promise as never);
    await open('S2');
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(seen.at(-1)).toEqual({ settling: true, rows: 30 }); // drawn, not yet caught up
    await act(async () => {
      after.resolve({ events: range(31, 34), before: 31, after: null });
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(seen.at(-1)).toEqual({ settling: false, rows: 34 });
  });

  it('a session whose transcript is cached in this page never settles at all', async () => {
    vi.mocked(apiModule.getSessionEventPage).mockResolvedValue({ events: range(1, 10), hasMore: false } as never);
    vi.mocked(apiModule.getSessionEventPageAfter).mockResolvedValue({ events: [], before: null, after: null } as never);
    await open('S3');
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    await open('S4');
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const from = seen.length;
    await open('S3');
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(seen.slice(from).filter((c) => c.rows > 0).every((c) => !c.settling)).toBe(true);
  });
});
