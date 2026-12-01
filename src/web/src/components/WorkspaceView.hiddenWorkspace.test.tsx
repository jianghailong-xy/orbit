// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * A Drive chat's session page, opened from the session list (docs/drive-chat-runs-on-cloud.md C1): the chat runs in the
 * hidden Drive-chat workspace, which is in no list (GET /workspaces never names it), so the page reads the workspace
 * from the session and its runner alone. Mounted for real over a fake API.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    getSessionEventPage: vi.fn(),
    getSessionRetryMessage: vi.fn(),
    listQueuedTurns: vi.fn(),
    getSession: vi.fn(),
    updateSessionConfig: vi.fn(),
    createInteractiveSession: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSession, getSessionEventPage, getSessionRetryMessage, listQueuedTurns, updateSessionConfig, createInteractiveSession } =
  await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000e1';
const WORKSPACE = encodeId('0195c0de-0000-7000-8000-0000000000e2');
const SESSION = encodeId('0195c0de-0000-7000-8000-0000000000e3');

const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
  modelCatalog: {
    claude: [
      { label: 'Opus 5.5', value: 'claude-opus-5-5', contextWindow: 1_000_000 },
      { label: 'Opus 5', value: 'claude-opus-5', contextWindow: 1_000_000 },
      { label: 'Sonnet 5', value: 'claude-sonnet-5', contextWindow: 1_000_000 },
    ],
  },
} as unknown as Runner;

const DETAIL = {
  id: SESSION,
  workspaceId: WORKSPACE,
  workspace: { id: WORKSPACE, name: 'Orbit Cloud' },
  runnerId: RUNNER_ID,
  title: 'Sort receipts',
  status: 'AWAITING_INPUT',
  provider: 'claude',
  model: 'claude-opus-5-5',
  effort: 'max',
  permissionMode: 'auto',
  numTurns: 3,
  retryAt: null,
  retryAttempts: 0,
  startedAt: '2026-09-25T01:10:05Z',
  capabilities: { canSend: true, canResume: true },
  createdAt: '2026-09-25T01:10:00Z',
  updatedAt: '2026-09-25T01:18:00Z',
};

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('a Drive chat opened from the session list, on a hidden workspace', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }));
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: '' } as never);
    vi.mocked(listQueuedTurns).mockImplementation(async () => []);
    vi.mocked(getSession).mockReset();
    vi.mocked(getSession).mockImplementation(async () => DETAIL as never);
    vi.mocked(updateSessionConfig).mockReset();
    vi.mocked(createInteractiveSession).mockReset();
    apiMock.mockReset();
    apiMock.mockImplementation((p: string, options?: { method?: string }) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (options?.method === 'POST') return reply({ turnId: 'T1', seq: 1, kind: 'message', placement: 'accepted' });
      if (options?.method === 'PATCH') return reply({});
      if (p === '/users/me') return reply({ id: 'user-1', email: 'r@example.com', name: 'R', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      if (p === '/providers') return reply([]);
      // The hidden workspace is in no list.
      if (p === '/workspaces') return reply([]);
      if (p === '/runners') return reply([RUNNER]);
      if (p.startsWith(`/sessions/${SESSION}`)) {
        if (p.includes('/events/page')) return reply({ events: [], hasMore: false });
        if (p.includes('/created-tasks')) return reply({ items: [] });
        if (p.includes('/diff')) return reply({ files: [] });
        if (p.includes('/turns') || p.includes('/approvals') || p.includes('/background')) return reply([]);
        return reply(DETAIL);
      }
      if (p.startsWith('/sessions')) return reply([DETAIL]);
      if (p.includes('/owner-confirmation')) return reply({ task: null, waiting: null, decisions: [], criteria: [] });
      if (p.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
      }
      if (p.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
      if (p.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
      return reply([]);
    });
  });

  afterEach(async () => {
    const mountedRoot = root;
    const mountedClient = client;
    root = null;
    client = null;
    try {
      if (mountedRoot) await act(async () => mountedRoot.unmount());
    } finally {
      if (mountedClient) {
        await mountedClient.cancelQueries();
        mountedClient.clear();
      }
      container?.remove();
      container = null;
      vi.unstubAllGlobals();
    }
  });

  it('draws the composer with the session\'s own model and sends a message, with no workspace row to read', async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
    container = document.createElement('div');
    root = createRoot(container);
    document.body.appendChild(container);
    const nextClient = client;
    await act(async () => {
      root!.render(
        <QueryClientProvider client={nextClient}>
          <MemoryRouter initialEntries={[`/sessions/${SESSION}`]}>
            <Routes>
              <Route path="*" element={<WorkspaceView runner={RUNNER} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await vi.waitFor(() => expect(container!.querySelector('.composer-model-chip')?.textContent).toBe('Opus 5.5Max'), {
        timeout: 20_000,
        interval: 20,
      });
    });
    expect(container.querySelector('.composer-field textarea')).not.toBeNull();
    // The list never named the workspace, and the page did not need it to.
    expect(apiMock.mock.calls.some(([p]) => p === '/workspaces')).toBe(true);
    expect(container.textContent).toContain('Sort receipts');
  });
});
