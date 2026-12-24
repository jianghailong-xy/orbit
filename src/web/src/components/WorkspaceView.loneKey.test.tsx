// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * The model menu's Provider row when the session's engine has one credential to run on: a key is named,
 * since nothing else in the menu says which key is spent (DeepSeek Harness has no sign-in of its own, so
 * one DeepSeek key is all it lists); a lone sign-in is still left out.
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
    createInteractiveSession: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSession, getSessionEventPage, getSessionRetryMessage, listQueuedTurns } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000e1';
const WORKSPACE = encodeId('0195c0de-0000-7000-8000-0000000000e2');
const SESSION = encodeId('0195c0de-0000-7000-8000-0000000000e3');

/** A machine that runs Harness but reports no model catalogue for it. */
const RUNNER = {
  id: RUNNER_ID,
  name: 'orbit',
  online: true,
  maxConcurrent: 2,
  activeSessions: 0,
  capabilities: ['provider:dsh'],
  engines: [
    { engine: 'dsh', installed: true, auth: 'unknown' },
    { engine: 'claude', installed: true, auth: 'yes' },
  ],
  modelCatalog: { claude: [{ value: 'claude-opus-5-5', label: 'Opus 5.5' }] },
} as unknown as Runner;

const DEEPSEEK_KEY = {
  slug: 'deepseek',
  label: 'DeepSeek',
  runtime: 'claude',
  models: [{ value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' }],
  defaultModel: 'deepseek-flash',
  presetSlug: 'deepseek',
  modelsFromRuntime: false,
  engines: ['claude', 'opencode', 'dsh', 'pi'],
};

const session = (provider: string, engine: string) => ({
  id: SESSION,
  workspaceId: WORKSPACE,
  runnerId: RUNNER_ID,
  assignedRunnerId: RUNNER_ID,
  title: 'Check the deploy',
  status: 'AWAITING_INPUT',
  engine,
  provider,
  model: null,
  permissionMode: 'default',
  workspace: { id: WORKSPACE },
  numTurns: 1,
  retryAt: null,
  retryAttempts: 0,
  startedAt: '2026-12-01T01:10:05Z',
  capabilities: { canSend: true, canResume: true },
  createdAt: '2026-12-01T01:10:00Z',
  updatedAt: '2026-12-01T01:18:00Z',
});

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('the Provider row with one credential to run on', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;
  let detail: Record<string, unknown> = {};
  let keys: unknown[] = [];

  /** Mounts the session, opens its model menu once it is titled `engine`, and returns the menu. */
  const openModelMenu = async (engine: string) => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
    container = document.createElement('div');
    root = createRoot(container);
    document.body.appendChild(container);
    const [nextClient, nextRoot, node] = [client, root, container];
    await act(async () => {
      nextRoot.render(
        <QueryClientProvider client={nextClient}>
          <MemoryRouter initialEntries={[`/sessions/${SESSION}`]}>
            <Routes>
              <Route path="*" element={<WorkspaceView runner={RUNNER} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    const until = (check: () => void) =>
      act(async () => {
        await vi.waitFor(check, { timeout: 20_000, interval: 20 });
      });
    await until(() => {
      expect(node.querySelector('button.composer-model-chip')).not.toBeNull();
      expect(apiMock.mock.calls.some(([path]) => path === '/providers')).toBe(true);
    });
    await act(async () => {
      node.querySelector('button.composer-model-chip')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    const menu = () => document.querySelector<HTMLElement>('[role="menu"]:not([data-closed])');
    await until(() => expect(menu()?.querySelector('.composer-engine-title-name')?.textContent).toBe(engine));
    return menu()!;
  };
  const providerRow = (menu: HTMLElement) =>
    [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.startsWith('Provider'))?.textContent;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    detail = session('deepseek', 'dsh');
    keys = [DEEPSEEK_KEY];
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: '' } as never);
    vi.mocked(listQueuedTurns).mockImplementation(async () => []);
    vi.mocked(getSession).mockReset();
    vi.mocked(getSession).mockImplementation(async () => detail as never);
    apiMock.mockReset();
    apiMock.mockImplementation(((p: string) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (p === '/users/me') {
        return reply({ id: 'user-1', email: 'r@example.com', name: 'R', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      }
      if (p === '/providers') return reply(keys);
      if (p === '/workspaces') {
        return reply([{ id: WORKSPACE, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'deepseek', lastEngine: 'dsh' }]);
      }
      if (p.startsWith(`/sessions/${SESSION}`)) {
        if (p.includes('/events/page')) return reply({ events: [], hasMore: false });
        if (p.includes('/diff')) return reply({ files: [] });
        if (p.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
        if (p.includes('/turns') || p.includes('/approvals') || p.includes('/background')) return reply([]);
        return reply(detail);
      }
      if (p.startsWith('/sessions')) return reply([detail]);
      if (p.includes('/owner-confirmation')) return reply({ task: null, waiting: null, decisions: [], criteria: [] });
      if (p.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
      }
      if (p.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
      if (p.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
      return reply([]);
    }) as never);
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

  it('names the one DeepSeek key a DeepSeek Harness session runs on', async () => {
    const menu = await openModelMenu('DeepSeek Harness');
    await vi.waitFor(() => expect(providerRow(menu)).toBe('ProviderDeepSeek'));
  });

  it('still leaves out a lone sign-in', async () => {
    detail = session('claude', 'claude');
    keys = [];
    const menu = await openModelMenu('Claude Code');
    expect(providerRow(menu)).toBeUndefined();
  });
});
