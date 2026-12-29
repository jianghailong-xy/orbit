// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * The composer's `@` picker searches sessions as you type. It used to send one server search per
 * keystroke and blank the list to skeletons on each, which read as lag: typing `@iOS` asked for
 * `i`, `iO` and `iOS`, and showed three grey bars in between. A typed query now waits out a pause
 * (as the ⌘K palette does) and the rows already drawn stay up while the next answer is on its way.
 * The `#` picker's task search had the same per-letter requests and gets the same pause.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn(), getSessionEventPage: vi.fn() };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSessionEventPage } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000b1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000b2');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000b3');

const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const SESSION = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: 'Composer mention search',
  status: 'OPEN',
  provider: 'claude',
  createdAt: '2026-09-22T09:00:00Z',
  updatedAt: '2026-09-22T09:05:00Z',
};

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('the composer @ and # pickers', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;
  let searches: string[] = [];
  let taskSearches: string[] = [];

  const mounted = (): HTMLDivElement => {
    if (!container) throw new Error('WorkspaceView is not mounted');
    return container;
  };

  const mount = async (): Promise<void> => {
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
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
  };

  const typeText = async (value: string): Promise<void> => {
    const box = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, value);
      box.setSelectionRange(value.length, value.length);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  /**
   * Types on a held clock, so the search's pause cannot run out between two letters however slow the
   * host is. The next `vi.waitFor` moves the clock on.
   */
  const typeQuickly = async (...values: string[]): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (const value of values) await typeText(value);
  };
  const menu = (): HTMLElement | null => document.querySelector<HTMLElement>('.composer-ref-menu');

  beforeEach(() => {
    searches = [];
    taskSearches = [];
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    apiMock.mockReset();
    apiMock.mockImplementation((path: string) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (path === '/auth/capabilities') return reply({ managedRunners: { enabled: false }, documents: { enabled: true } });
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
      if (path.startsWith('/sessions/search')) {
        const q = new URL(path, 'http://x').searchParams.get('q') ?? '';
        searches.push(q);
        return reply({ q, contentSearched: false, total: 1, hits: [{ id: `hit-${q || 'recent'}`, title: `Hit for ${q || 'recents'}`, taskId: null }] });
      }
      if (path.startsWith('/sessions')) return reply([SESSION]);
      if (path.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
      }
      if (path.startsWith('/tasks/page')) {
        const q = new URL(path, 'http://x').searchParams.get('q') ?? '';
        taskSearches.push(q);
        return reply({ items: [{ id: `task-${q}`, title: `Task for ${q}` }], nextCursor: null });
      }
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
    vi.useRealTimers();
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

  it('searches once for a quickly typed query and keeps the rows up meanwhile', async () => {
    await mount();
    await act(async () => {
      await vi.waitFor(() => expect(mounted().querySelector('.composer-box textarea')).not.toBeNull(), {
        timeout: 20_000,
        interval: 20,
      });
    });
    await typeText('@');
    await act(async () => {
      await vi.waitFor(() => expect(menu()?.textContent).toContain('Hit for recents'), { timeout: 5_000, interval: 10 });
    });
    expect(searches).toEqual(['']);

    await typeQuickly('@i', '@iO', '@iOS');
    // Between keystrokes the recents stay drawn: no skeleton, no search per letter.
    expect(menu()?.querySelector('.composer-ref-skel')).toBeNull();
    expect(menu()?.textContent).toContain('Hit for recents');
    expect(searches).toEqual(['']);

    await act(async () => {
      await vi.waitFor(() => expect(menu()?.textContent).toContain('Hit for iOS'), { timeout: 5_000, interval: 10 });
    });
    expect(searches).toEqual(['', 'iOS']);
  });

  it('searches tasks once for a quickly typed # query and keeps the tasks found meanwhile', async () => {
    await mount();
    await act(async () => {
      await vi.waitFor(() => expect(mounted().querySelector('.composer-box textarea')).not.toBeNull(), {
        timeout: 20_000,
        interval: 20,
      });
    });
    await typeText('#lo');
    await act(async () => {
      await vi.waitFor(() => expect(menu()?.textContent).toContain('Task for lo'), { timeout: 5_000, interval: 10 });
    });
    expect(taskSearches).toEqual(['lo']);

    await typeQuickly('#log', '#logi', '#login');
    expect(menu()?.textContent).toContain('Task for lo');
    expect(taskSearches).toEqual(['lo']);

    await act(async () => {
      await vi.waitFor(() => expect(menu()?.textContent).toContain('Task for login'), { timeout: 5_000, interval: 10 });
    });
    expect(taskSearches).toEqual(['lo', 'login']);
  });
});
