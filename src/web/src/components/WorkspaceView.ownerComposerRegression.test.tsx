// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * Owner-composer regression spec (project 3504qZwKVUy7ccEQYo3HR, D1):
 * Introducing the `guest` role on `SessionComposer` and opt-in quoting on `Transcript` must leave the owner's
 * composer and transcript unchanged: `+` attachment menu (with File + Image inputs), permission mode select,
 * model/effort chip, context meter, ✦ Optimize via the owner route, Stop while running with an empty draft,
 * `!` shell mode, `/` slash command autocomplete, owner localStorage history recall, and no guest limits line.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    getSessionEventPage: vi.fn(),
    listQueuedTurns: vi.fn(),
    listApprovals: vi.fn(),
    optimizePrompt: vi.fn(),
    optimizeGuestPrompt: vi.fn(),
    sendTurn: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSessionEventPage, listQueuedTurns, listApprovals, optimizePrompt, optimizeGuestPrompt } =
  await import('../api');
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000d1';
const WORKSPACE_ID = '0195c0de-0000-7000-8000-0000000000d2';
const SESSION_ID = '0195c0de-0000-7000-8000-0000000000d3';
const SESSION_PUBLIC = encodeId(SESSION_ID);
const WORKSPACE_PUBLIC = encodeId(WORKSPACE_ID);

const RUNNER = {
  id: RUNNER_ID,
  name: 'mac-01',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const SEED = [
  { seq: 1, type: 'user', payload: { text: 'Fix the flaky test' }, turnId: 'turn-1', ts: '2026-12-01T10:00:00Z' },
  { seq: 2, type: 'assistant', payload: { text: 'Done — retried only @flaky tests.' }, turnId: 'turn-1', ts: '2026-12-01T10:00:10Z' },
  { seq: 3, type: 'turn_end', payload: { subtype: 'success', numTurns: 1 }, turnId: 'turn-1', ts: '2026-12-01T10:00:11Z' },
];

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;
let sessionStatus: 'RUNNING' | 'AWAITING_INPUT' = 'RUNNING';
let stored: Record<string, string> = {};

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView not mounted');
  return container;
};

const waitForUi = async (assertion: () => void): Promise<void> => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await vi.waitFor(assertion, { timeout: 10_000, interval: 20 });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
  await act(async () => {});
};

async function mount(): Promise<void> {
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
  await waitForUi(() => {
    expect(mounted().querySelector('.composer-box textarea')).not.toBeNull();
  });
}

async function typeText(value: string): Promise<void> {
  const box = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStatus = 'RUNNING';
  stored = {};
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored[key] ?? null,
    setItem: (key: string, value: string) => {
      stored[key] = value;
    },
    removeItem: (key: string) => {
      delete stored[key];
    },
  });
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });

  vi.mocked(listQueuedTurns).mockReset().mockResolvedValue([]);
  vi.mocked(listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(optimizePrompt).mockReset().mockResolvedValue({
    text: 'Owner optimized draft.',
    segments: [{ text: 'Owner optimized draft.', added: true }],
    language: 'en',
    contextUsed: [{ kind: 'TURNS', count: 2 }],
  });
  vi.mocked(optimizeGuestPrompt).mockReset();
  vi.mocked(getSessionEventPage).mockReset().mockResolvedValue({ events: SEED, hasMore: false } as never);
  vi.mocked(api).mockReset().mockImplementation((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    const session = {
      id: SESSION_PUBLIC,
      workspaceId: WORKSPACE_PUBLIC,
      runnerId: RUNNER_ID,
      title: 'Owner regression check',
      status: sessionStatus,
      runStatus: sessionStatus,
      runState: sessionStatus,
      engineTurnActive: sessionStatus === 'RUNNING',
      pendingApprovals: 0,
      provider: 'claude',
      permissionMode: 'auto',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:01:00Z',
    };
    if (path === '/users/me') {
      return reply({
        id: 'owner-1',
        email: 'owner@example.com',
        name: 'Lin Wei',
        createdAt: '2026-01-01T00:00:00Z',
        preferences: { promptOptimizer: true },
        promptOptimizerAvailable: true,
      });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
    }
    if (path.startsWith('/sessions/') && path.includes('/events/page')) return reply({ events: SEED, hasMore: false });
    if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
      if (path.includes('/turns')) return reply([]);
      if (path.includes('/approvals')) return reply([]);
      if (path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      if (path.includes('/diff')) return reply({ files: [] });
      return reply(session);
    }
    if (path.startsWith('/sessions')) return reply([session]);
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({ decidingSessionId: SESSION_ID, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  if (client) {
    await client.cancelQueries();
    client.clear();
  }
  container?.remove();
  root = null;
  client = null;
  container = null;
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('owner SessionComposer regression', { timeout: 60_000 }, () => {
  it('renders all owner toolbar controls, Stop while running, shell mode, slash autocomplete, owner ✦ route, and owner history without guest elements', async () => {
    stored[`orbit.composerHistory:${SESSION_PUBLIC}`] = JSON.stringify(['Previous owner message']);
    await mount();

    const box = mounted().querySelector('.composer-box')!;
    // All owner controls are present; no guest-only limits line or opt-in transcript reply buttons.
    expect(box.querySelector('.composer-guest-limits')).toBeNull();
    expect(mounted().querySelector('.chat-reply-btn')).toBeNull();
    expect(box.querySelector('[aria-label="Add attachment"]')).not.toBeNull();
    expect(box.querySelector('.orbit-select')).not.toBeNull();
    expect(box.querySelector('.composer-model-chip')).not.toBeNull();
    expect(box.querySelector('.composer-optimize')).not.toBeNull();
    expect([...box.querySelectorAll('input[type="file"]')]).toHaveLength(2);
    // While running with an empty draft, Stop is drawn instead of Send.
    expect(box.querySelector('[aria-label="Stop"]')).not.toBeNull();

    // ↑ recalls from the owner's localStorage history.
    const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
    ta.selectionStart = ta.selectionEnd = 0;
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(ta.value).toBe('Previous owner message');

    // Typing `!ls` activates shell mode with Leave shell mode button.
    await typeText('!ls');
    expect(mounted().querySelector('.composer-box-shell')).not.toBeNull();
    expect(box.querySelector('[aria-label="Leave shell mode"]')).not.toBeNull();

    // Typing `/stat` opens the slash menu.
    await typeText('/stat');
    expect(mounted().querySelector('.composer-slash-menu')).not.toBeNull();

    // ✦ Optimize calls the owner route (never optimizeGuestPrompt).
    await typeText('Tighten the retry logic');
    await act(async () => {
      box.querySelector<HTMLButtonElement>('.composer-optimize')!.click();
    });
    await waitForUi(() => {
      expect(mounted().querySelector('.composer-optimized')).not.toBeNull();
    });
    expect(vi.mocked(optimizePrompt)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(optimizeGuestPrompt)).not.toHaveBeenCalled();
  });
});
