// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionMessageCard as Card } from '@orbit/shared';
import type { ActiveSessionTurn } from '../api';
import type { Runner } from './TasksSidePanel';
import { hoverTooltip } from '../test/tooltipHover';

/**
 * The turn Orbit queues when one of this session's owner requests ends is written for the agent: the request's id,
 * its kind, a note that nobody typed it, and a JSON payload. Waiting on the queue it was drawn in the reader's tray as
 * if they had typed it, with a withdraw that would put those words in their composer and leave the agent never told.
 * Now it waits on the request's own card instead (docs/mocks/owner-request-ended-turn, option A): the card says the
 * agent reads it next turn, and Send now sends it into the turn running now.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  // These live in api.ts and call its module-local `api`, so replacing the exported `api` alone
  // would never intercept them.
  return {
    ...actual,
    api: vi.fn(),
    getSessionEventPage: vi.fn(),
    listQueuedTurns: vi.fn(),
    cancelQueuedTurn: vi.fn(),
    interruptSession: vi.fn(),
    steerQueuedTurn: vi.fn(),
  };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, cancelQueuedTurn, getSessionEventPage, interruptSession, listQueuedTurns, steerQueuedTurn } = await import('../api');
const steerMock = vi.mocked(steerQueuedTurn);
const apiMock = vi.mocked(api);
const cancelMock = vi.mocked(cancelQueuedTurn);
const interruptMock = vi.mocked(interruptSession);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-000000000051';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000052');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000053');
const ENDED_TURN = 'turn-ended';
const TYPED_TURN = 'turn-typed';
const TS = '2026-10-02T03:30:26.000Z';
const REQUEST_ID = '01a23c05-4fde-748c-b0bd-17daf864eccb';
const TYPED = 'and check the dark theme too';

/** Byte for byte what `ownerRequestResolutionTurn` writes on the server. */
const ENDED = [
  `Orbit owner request ${REQUEST_ID} (MANUAL_STEP) ended DONE: the owner did what was asked.`,
  '',
  'This turn was queued by Orbit when the request ended, not typed by a person. The request is final and will not wake this session again.',
  '',
  '```json',
  '{}',
  '```',
].join('\n');

const RUNNER = {
  id: RUNNER_ID,
  name: 'mac-01',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const SESSION = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: 'Coordinator: migrations',
  status: 'RUNNING',
  provider: 'claude',
  createdAt: '2026-10-02T03:00:00Z',
  updatedAt: '2026-10-02T03:30:00Z',
};

class FakeEventSource {
  static open: FakeEventSource[] = [];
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

/** The server's queue, until something takes a turn off it. */
let queue: ActiveSessionTurn[] = [];
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};

const composer = (): HTMLTextAreaElement | null =>
  mounted().querySelector<HTMLTextAreaElement>('.composer-field textarea');

const card = (): Element | null => mounted().querySelector('.owner-request-resolved');

// Below the test budget, so a wait that runs out fails its test instead of outliving it.
const waitForUi = async (assertion: () => void): Promise<void> => {
  // The act environment is off while the window is waited out, as RTL's own asyncWrapper
  // does it: React queues every render scheduled inside an in-flight act callback and flushes
  // none of them until that callback settles, so a page that answers inside the window can
  // never draw what the window exists to see — the wait times out with the data already in
  // the cache (workstation-gpu: e85b63ee9's second full run; the merge check reds here).
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await vi.waitFor(assertion, { timeout: 20_000, interval: 20 });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
  // And one act to close the window: the last commit the wait saw leaves its passive effects
  // scheduled, and what they carry — React Query's mutation options among it — is what the
  // test's next press runs on. The old act-wrapped wait flushed them on its way out; this
  // keeps that, without the freeze that made the wait itself blind.
  await act(async () => {});
};

const click = async (el: Element): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.open = [];
  queue = [
    { turnId: ENDED_TURN, kind: 'message', placement: 'queued', content: ENDED, createdAt: TS },
    { turnId: TYPED_TURN, kind: 'message', placement: 'queued', content: TYPED, createdAt: '2026-10-02T03:30:30.000Z' },
  ];
  apiMock.mockReset();
  cancelMock.mockReset();
  steerMock.mockReset();
  steerMock.mockImplementation(async (_session: string, turnId: string) => {
    queue = queue.map((turn) => (turn.turnId === turnId ? { ...turn, kind: 'steer', placement: 'steer' } : turn));
    return {} as never;
  });
  cancelMock.mockImplementation(async (_session: string, turnId: string) => {
    queue = queue.filter((turn) => turn.turnId !== turnId);
    return {};
  });
  // An interrupt drops everything queued behind the turn it stops.
  interruptMock.mockReset();
  interruptMock.mockImplementation(async () => {
    queue = [];
    return {} as never;
  });
  vi.mocked(listQueuedTurns).mockImplementation(async () => queue);
  vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
  apiMock.mockImplementation((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (path === '/users/me') {
      return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
    }
    if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
      if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply(SESSION);
    }
    if (path.startsWith('/sessions')) return reply([SESSION]);
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/owner-requests')) {
      return reply({
        requests: [{
          id: encodeId(REQUEST_ID), kind: 'MANUAL_STEP', state: 'DONE', title: 'Sign in to the npm registry on the build machine',
          why: '', blocksTaskIds: [], askedBySessionId: SESSION_PUBLIC, createdAt: '2026-10-02T03:20:00.000Z',
          resolvedAt: '2026-10-02T03:30:20.000Z', resolvedByUserId: 'user-1', resolvedClient: 'web',
        }],
      });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
});

afterEach(async () => {
  const mountedRoot = root;
  const mountedClient = client;
  const node = container;
  root = null;
  client = null;
  container = null;
  try {
    if (mountedRoot) await act(async () => mountedRoot.unmount());
  } finally {
    if (mountedClient) {
      await mountedClient.cancelQueries();
      mountedClient.clear();
    }
    node?.remove();
    document.body.innerHTML = '';
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    vi.unstubAllGlobals();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  }
});

/** Mounts the session and waits for the card to be drawn. */
async function mountSession(): Promise<void> {
  const nextClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  const nextContainer = document.createElement('div');
  const nextRoot = createRoot(nextContainer);
  client = nextClient;
  container = nextContainer;
  root = nextRoot;
  document.body.appendChild(nextContainer);
  await act(async () => {
    nextRoot.render(
      <QueryClientProvider client={nextClient}>
        <MemoryRouter initialEntries={[`/sessions/${SESSION_PUBLIC}`]}>
          <WorkspaceView runner={RUNNER} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitForUi(() => {
    expect(card(), 'no card was drawn').not.toBeNull();
  });
}

/** Publish the frames the way the server does: one `message` per event, once the stream is open. */
async function publish(events: ReadonlyArray<Record<string, unknown>>): Promise<void> {
  let stream: FakeEventSource | undefined;
  await waitForUi(() => {
    stream = FakeEventSource.open.find(
      (es) => !es.closed && es.url.startsWith(`/api/sessions/${SESSION_PUBLIC}/events`),
    );
    expect(stream, 'the session opened no event stream').toBeTruthy();
  });
  await act(async () => {
    for (const event of events) stream!.onmessage?.({ data: JSON.stringify(event) });
  });
}

const cancelIn = (row: Element | null | undefined): Element => {
  const link = [...(row?.querySelectorAll('.chat-queued-meta a') ?? [])].find((a) => a.textContent === 'Cancel');
  expect(link, 'the row offers Cancel').toBeDefined();
  return link!;
};

describe('an owner request’s ending, waiting in the queue', { timeout: 60_000 }, () => {
  it('waits on the request’s card, not in the reader’s tray', async () => {
    await mountSession();

    await waitForUi(() => expect(card()!.textContent).toContain('Agent reads it next turn'));
    // The tray holds only what the reader typed.
    const rows = mounted().querySelectorAll<HTMLElement>('.pending-tray-row');
    expect([...rows].map((row) => row.querySelector('.pending-tray-text')?.textContent)).toEqual([TYPED]);
    // Nor is it drawn in the queued tail, or anywhere as the reader's words.
    expect(mounted().textContent).not.toContain('Orbit owner request');
    expect(mounted().querySelector('.owner-request-turn-divider')).toBeNull();
  });

  it('Send now sends it into the turn running now', async () => {
    await mountSession();

    let press: Element | undefined;
    await waitForUi(() => {
      press = [...card()!.querySelectorAll('button')].find((b) => b.textContent === 'Send now');
      expect(press, 'a running Claude turn takes it now').toBeDefined();
    });
    await click(press!);
    await waitForUi(() => {
      expect(steerMock).toHaveBeenCalledWith(SESSION_PUBLIC, ENDED_TURN);
      expect(card()!.textContent).toContain('Sent into this turn');
    });
  });

  it('says the agent has it once its echo is in the conversation', async () => {
    queue = queue.filter((turn) => turn.turnId !== ENDED_TURN);
    await mountSession();

    await publish([{ seq: 1, type: 'user', turnId: ENDED_TURN, ts: '2026-10-02T03:31:00.000Z', payload: { text: ENDED } }]);
    await waitForUi(() => expect(card()!.textContent).toContain('Agent has it'));
    expect(mounted().querySelector('.owner-request-turn-divider')?.textContent).toContain('Owner action resolved');
  });
});
