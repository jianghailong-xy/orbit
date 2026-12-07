// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * The line under a turn an OpenCode free model could not run (the runner's FREE_MODEL_UNAVAILABLE), and its Try:
 * the same words again on the next free model, through the resume that revives the failed run.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  // These live in api.ts and call its module-local `api`, so replacing the exported `api` alone
  // would never intercept them.
  return {
    ...actual,
    api: vi.fn(),
    getSession: vi.fn(),
    getSessionEventPage: vi.fn(),
    listQueuedTurns: vi.fn(),
    resumeSession: vi.fn(),
  };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSession, getSessionEventPage, listQueuedTurns, resumeSession } =
  await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000a1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000a2');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000a3');

const MESSAGE = 'Add a dark mode toggle to the settings page';
const SAID = 'Upstream request failed: Model is unavailable.';

const RUNNER = {
  id: RUNNER_ID,
  name: 'my-laptop',
  online: true,
  maxConcurrent: 2,
  activeSessions: 0,
  engines: [{ engine: 'opencode', installed: true, auth: 'unknown' }],
} satisfies Runner;

const SESSION = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: MESSAGE,
  status: 'FAILED',
  engine: 'opencode',
  provider: 'opencode',
  model: 'opencode/deepseek-v4.1-flash-free',
  freeTrial: true,
  numTurns: 1,
  retryAt: null,
  retryAttempts: 0,
  startedAt: '2026-12-02T16:00:00Z',
  createdAt: '2026-12-02T16:00:00Z',
  updatedAt: '2026-12-02T16:01:00Z',
};

const EVENTS = [
  { seq: 1, type: 'user', turnId: 't1', payload: { text: MESSAGE } },
  {
    seq: 2,
    type: 'error',
    turnId: 't1',
    payload: { message: SAID, code: 'FREE_MODEL_UNAVAILABLE', model: 'opencode/deepseek-v4.1-flash-free' },
  },
];

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('the line under a free model that failed', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;

  const mounted = (): HTMLDivElement => {
    if (!container) throw new Error('WorkspaceView is not mounted');
    return container;
  };
  const card = (): HTMLElement => {
    const found = mounted().querySelector<HTMLElement>('.chat-quota');
    if (!found) throw new Error(`no free-model line on screen:\n${mounted().innerHTML.slice(0, 2000)}`);
    return found;
  };
  const mount = async (): Promise<void> => {
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: EVENTS, hasMore: false } as never);
    const nextClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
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
    await act(async () => {
      await vi.waitFor(() => expect(mounted().querySelector('.chat-quota')).not.toBeNull(), {
        timeout: 20_000,
        interval: 20,
      });
    });
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    apiMock.mockReset();
    vi.mocked(getSession).mockReset();
    vi.mocked(resumeSession).mockReset();
    vi.mocked(listQueuedTurns).mockImplementation(async () => []);
    apiMock.mockImplementation((path: string) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (path === '/users/me') {
        return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      }
      if (path === '/workspaces') {
        return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'opencode' }]);
      }
      if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
        if (path.includes('/events/page')) return reply({ events: EVENTS, hasMore: false });
        if (path.includes('/diff')) return reply({ files: [] });
        if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
        if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
        return reply(SESSION);
      }
      if (path.startsWith('/sessions')) return reply([SESSION]);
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

  it('says the free model is unavailable and continues the conversation on the next one in the list', async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION as never);
    vi.mocked(resumeSession).mockResolvedValue({
      turnId: 'turn-next', seq: 3, kind: 'message' as never, placement: 'accepted',
    } as never);
    await mount();

    expect(card().querySelector('.chat-quota-title')!.textContent).toBe('The free model is unavailable right now.');
    // OpenCode's own words are behind the line, not on the page.
    expect(mounted().textContent).not.toContain(SAID);
    const button = (): HTMLButtonElement => card().querySelector<HTMLButtonElement>('.chat-quota-retry')!;
    await act(async () => {
      await vi.waitFor(() => expect(button()).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });
    expect(button().textContent).toBe('Try Hy4 Flash');

    await act(async () => {
      button().click();
    });
    await act(async () => {
      await vi.waitFor(() => expect(vi.mocked(resumeSession)).toHaveBeenCalled(), { timeout: 20_000, interval: 20 });
    });
    const [sessionId, content, config] = vi.mocked(resumeSession).mock.calls[0];
    expect(sessionId).toBe(SESSION_PUBLIC);
    expect(content).toBe(MESSAGE);
    expect(config?.model).toBe('opencode/hy4-flash-free');
    // The session keeps its provider, and with it the trial marker on its row.
    expect(config?.provider).toBeUndefined();
  });
});
