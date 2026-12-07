// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * A conversation whose runner stopped cleanly while its turn ran (docs/runner-link-design.md §15.18), drawn through
 * the session page itself: the list row and the open conversation say "Runner stopped — resumes when it restarts" in
 * place of a running turn — no Working… clock, no Starting notice — while a runner that only went silent keeps its
 * running turn and the Runner unreachable chip. The rows carry what the server builds (sessions.service.ts
 * listRowsByIds and get): the phase facts, runnerUnreachable, and runnerAway.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    getSession: vi.fn(),
    getSessionEventPage: vi.fn(),
    getSessionRetryMessage: vi.fn(),
    getSessionMoveTargets: vi.fn(),
    listQueuedTurns: vi.fn(),
    resumeSession: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSession, getSessionEventPage, getSessionMoveTargets, getSessionRetryMessage, listQueuedTurns } =
  await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000c1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000c2');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000c3');
const STOPPED_LINE = 'Runner stopped — resumes when it restarts';

const RUNNER = {
  id: RUNNER_ID,
  name: 'HPC',
  displayName: 'HPC',
  online: false,
  maxConcurrent: 16,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;
const KEYS: unknown[] = [];

/** An answered turn, then a message whose turn was running when the runner stopped. */
const T1 = 't-0001';
const T2 = 't-0002';
const EVENTS = [
  { seq: 1, type: 'user', payload: { text: 'List the open migrations.' }, turnId: T1, ts: '2026-12-01T09:20:00Z' },
  { seq: 2, type: 'assistant', payload: { text: 'Two are open: 1880 and 1891.' }, turnId: T1, ts: '2026-12-01T09:24:00Z' },
  { seq: 3, type: 'turn_end', payload: { subtype: 'success' }, turnId: T1, ts: '2026-12-01T09:24:00Z' },
  { seq: 4, type: 'user', payload: { text: 'Now apply them on staging.' }, turnId: T2, ts: '2026-12-01T09:59:00Z' },
  { seq: 5, type: 'assistant', payload: { text: 'Applying 1880 first.' }, turnId: T2, ts: '2026-12-01T09:59:10Z' },
];

/** A running conversation as the server sends it, its runner away for the reason given. */
const sessionAway = (runnerAway: 'STOPPED' | 'UNREACHABLE') => ({
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  workspace: { id: WORKSPACE_PUBLIC, name: 'orbit-develop' },
  runnerId: RUNNER_ID,
  assignedRunnerId: RUNNER_ID,
  title: 'Apply the migrations',
  provider: 'claude',
  engine: 'claude',
  status: 'RUNNING',
  runState: 'RUNNING',
  lifecycleState: 'OPEN',
  phase: 'RUNNING',
  released: false,
  lastTurnOutcome: 'ANSWERED',
  waitingOn: null,
  workFinished: false,
  activity: 'TURN',
  numTurns: 2,
  createdAt: '2026-12-01T09:20:00Z',
  updatedAt: '2026-12-01T09:59:10Z',
  startedAt: '2026-12-01T09:20:00Z',
  lastTurnAt: '2026-12-01T09:59:00Z',
  engineStartedAt: '2026-12-01T09:59:02Z',
  lastUserText: 'Now apply them on staging.',
  runnerUnreachable: true,
  runnerAway,
});
type Shown = ReturnType<typeof sessionAway>;
let LISTED: Shown = sessionAway('STOPPED');

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('the open conversation of a session whose runner is away', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;

  const mounted = (): HTMLDivElement => {
    if (!container) throw new Error('WorkspaceView is not mounted');
    return container;
  };
  const waitFor = (check: () => void) =>
    act(async () => {
      await vi.waitFor(check, { timeout: 20_000, interval: 20 });
    });

  const mount = async (session: Shown, runner: Runner = RUNNER): Promise<void> => {
    LISTED = session;
    vi.mocked(getSession).mockResolvedValue(session as never);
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
            <WorkspaceView runner={runner} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    // The history is on the page.
    await waitFor(() => expect(mounted().textContent).toContain('Applying 1880 first.'));
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    apiMock.mockReset();
    vi.mocked(getSession).mockReset();
    vi.mocked(getSessionEventPage).mockReset();
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: EVENTS, hasMore: false } as never);
    vi.mocked(getSessionRetryMessage).mockReset();
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: '' });
    vi.mocked(getSessionMoveTargets).mockReset();
    vi.mocked(getSessionMoveTargets).mockResolvedValue({ folders: [], targets: [] } as never);
    vi.mocked(listQueuedTurns).mockImplementation(async () => []);
    apiMock.mockImplementation((path: string) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (path === '/users/me') {
        return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      }
      if (path === '/workspaces') {
        return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit-develop', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z',
          lastProvider: 'claude', lastEngine: 'claude', runner: { id: RUNNER_ID, name: 'HPC', displayName: 'HPC' } }]);
      }
      if (path === '/providers') return reply(KEYS);
      if (path.endsWith('/region-check')) return reply({ requestedAt: new Date().toISOString() });
      if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
        if (path.includes('/events/page')) return reply({ events: EVENTS, hasMore: false });
        if (path.includes('/diff')) return reply({ files: [] });
        if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
        if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      }
      // The workspace's list holds the session.
      if (path.startsWith('/sessions?')) return reply([LISTED]);
      if (path.startsWith('/sessions')) return reply([]);
      if (path.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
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

  const rowLines = () => [...mounted().querySelectorAll('.session-sub .session-preview')].map((n) => n.textContent);
  const foot = () => mounted().querySelector('.chat-runner-updating')?.textContent ?? null;

  it('says Runner stopped — resumes when it restarts in the row and under the running turn, with no working clock', async () => {
    await mount(sessionAway('STOPPED'));
    await waitFor(() => expect(rowLines()).toContain(STOPPED_LINE));
    await waitFor(() => expect(foot()).toBe(STOPPED_LINE));
    const page = mounted().textContent ?? '';
    expect(page).not.toMatch(/Working for|Working…|Starting/);
    expect(mounted().querySelector('[data-mark="RUNNER_UNREACHABLE"]')).toBeNull();
    // The foot sits under the message whose turn the stop cut.
    const html = mounted().innerHTML;
    expect(html.lastIndexOf(STOPPED_LINE)).toBeGreaterThan(html.lastIndexOf('Now apply them on staging.'));
    // The answered turn keeps its own clock.
    expect(page).toContain('Worked for 4m');
  });

  it('keeps the running turn and the Runner unreachable chip for a runner that only went silent', async () => {
    await mount(sessionAway('UNREACHABLE'));
    await waitFor(() => expect(mounted().textContent).toMatch(/Working for|Working…/));
    await waitFor(() => expect(mounted().textContent).toContain('Runner unreachable'));
    expect(mounted().textContent).not.toContain(STOPPED_LINE);
    expect(rowLines()).not.toContain(STOPPED_LINE);
  });
});
