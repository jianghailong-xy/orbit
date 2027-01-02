// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlPlaneProvider } from './useControlPlane';

/**
 * A `session.updated` summary reaches the rows this tab already holds at once — why the run failed, how many
 * turns it had, what holds it — so an open page neither waits for the read the event asks for nor keeps a
 * failure that is over. A null is a value: it clears.
 */

vi.mock('../api', () => ({ getToken: () => 'token' }));

class FakeEventSource {
  static open: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.open.push(this);
  }
  close() {
    this.closed = true;
  }
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function mount(): Promise<QueryClient> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  const next = createRoot(container);
  root = next;
  await act(async () => {
    next.render(
      <QueryClientProvider client={client}>
        <ControlPlaneProvider><div /></ControlPlaneProvider>
      </QueryClientProvider>,
    );
  });
  return client;
}

const latest = (): FakeEventSource => FakeEventSource.open[FakeEventSource.open.length - 1];

async function publish(type: string, data: Record<string, unknown> = {}): Promise<void> {
  await act(async () => {
    latest().onmessage?.({ data: JSON.stringify({ type, sessionId: 'S1', data }) });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(async () => {
  try {
    if (root) {
      const mounted = root;
      await act(async () => mounted.unmount());
    }
  } finally {
    container?.remove();
    container = null;
    root = null;
    FakeEventSource.open = [];
    vi.useRealTimers();
    vi.unstubAllGlobals();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  }
});

const ROW = { id: 'S1', title: 'Crawl log', status: 'PENDING', runState: 'QUEUED', error: null, numTurns: 1, queuedReason: 'runner_offline' };
const OTHER = { id: 'S2', title: 'Other', status: 'PENDING', runState: 'QUEUED', error: 'runner offline', numTurns: 0, queuedReason: null };
const listing = (row: unknown) => ({ pages: [{ entries: [{ kind: 'session', session: row }] }], pageParams: [null] });

describe('a session.updated summary is adopted by the cached rows of its session', () => {
  it('in its lists, its listing and its detail, and by no other session', async () => {
    const client = await mount();
    client.setQueryData(['sessions', 'open'], [ROW, OTHER]);
    client.setQueryData(['sessions', 'listing'], listing(ROW));
    client.setQueryData(['project-sessions', 'P1'], [ROW]);
    client.setQueryData(['session', 'S1'], ROW);
    client.setQueryData(['session', 'S1', 'retry-message'], { text: 'kept' });

    const failed = { status: 'FAILED', runState: 'FAILED', error: 'runner offline', failureReason: { class: 'HARNESS', code: 'RUNNER_LOST', said: null, canRetry: true }, numTurns: 2, queuedReason: null };
    await publish('session.updated', { id: 'S1', ...failed });

    const now = { ...ROW, ...failed };
    expect(client.getQueryData(['sessions', 'open'])).toEqual([now, OTHER]);
    expect(client.getQueryData(['sessions', 'listing'])).toEqual(listing(now));
    expect(client.getQueryData(['project-sessions', 'P1'])).toEqual([now]);
    expect(client.getQueryData(['session', 'S1'])).toEqual(now);
    expect(client.getQueryData(['session', 'S1', 'retry-message'])).toEqual({ text: 'kept' });
  });

  it('clears a stale error and a stale gate on an explicit null, with the run state they are read with', async () => {
    const client = await mount();
    const stale = { ...ROW, status: 'FAILED', runState: 'FAILED', error: 'runner offline', queuedReason: 'runner_offline' };
    client.setQueryData(['session', 'S1'], stale);

    await publish('session.updated', { id: 'S1', status: 'RUNNING', runState: 'RUNNING', error: null, numTurns: 1, queuedReason: null });

    expect(client.getQueryData(['session', 'S1'])).toEqual({ ...stale, status: 'RUNNING', runState: 'RUNNING', error: null, queuedReason: null });
  });

  it('keeps what a summary does not say, and leaves a read that is due still due', async () => {
    const client = await mount();
    client.setQueryData(['sessions', 'closed'], [ROW], { updatedAt: 1 });
    await client.invalidateQueries({ queryKey: ['sessions', 'closed'], refetchType: 'none' });

    await publish('session.updated', { id: 'S1', error: 'runner offline' });

    expect(client.getQueryData(['sessions', 'closed'])).toEqual([{ ...ROW, error: 'runner offline' }]);
    expect(client.getQueryState(['sessions', 'closed'])).toMatchObject({ isInvalidated: true, dataUpdatedAt: 1 });
  });

  it('adopts engineStartedAt, enginePhase and their clocks immediately so a streaming turn clears Starting without waiting on a list read', async () => {
    const client = await mount();
    const starting = {
      ...ROW,
      status: 'RUNNING',
      runState: 'RUNNING',
      queuedReason: null,
      runClaimedAt: '2027-01-02T02:58:16.462Z',
      engineStartedAt: null,
      enginePhase: 'compacting',
      enginePhaseSince: '2027-01-02T02:58:17.000Z',
    };
    client.setQueryData(['sessions', 'open'], [starting]);
    client.setQueryData(['session', 'S1'], starting);

    await publish('session.updated', {
      id: 'S1',
      status: 'RUNNING',
      runState: 'RUNNING',
      engineStartedAt: '2027-01-02T02:58:18.100Z',
      enginePhase: null,
      enginePhaseSince: null,
      runClaimedAt: '2027-01-02T02:58:16.462Z',
    });

    const started = {
      ...starting,
      engineStartedAt: '2027-01-02T02:58:18.100Z',
      enginePhase: null,
      enginePhaseSince: null,
    };
    expect(client.getQueryData(['sessions', 'open'])).toEqual([started]);
    expect(client.getQueryData(['session', 'S1'])).toEqual(started);
  });
});
