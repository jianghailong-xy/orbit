// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn(), getSessionEventPage: vi.fn(), uploadAttachment: vi.fn(), sendTurn: vi.fn() };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSessionEventPage, uploadAttachment } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000d1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000d2');
const SESSION_A_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000d3');
const SESSION_B_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000d4');

const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const SESSION_A = {
  id: SESSION_A_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: 'Antigravity retry cards',
  status: 'AWAITING_INPUT',
  runStatus: 'AWAITING_INPUT',
  runState: 'AWAITING_INPUT',
  phase: 'IDLE',
  released: false,
  waitingOn: 'PERSON',
  pendingApprovals: 1,
  recapText: 'Rendered runner-specific retry cards',
  provider: 'claude',
  createdAt: '2026-10-10T09:00:00Z',
  updatedAt: '2026-10-10T09:05:00Z',
};

const SESSION_B = {
  ...SESSION_A,
  id: SESSION_B_PUBLIC,
  title: 'Wiki search ranking',
  waitingOn: null,
  pendingApprovals: 0,
  recapText: 'Ranking weights title hits 3x over body hits',
};

let navigateTo: NavigateFunction | null = null;
function NavigateHandle() {
  navigateTo = useNavigate();
  return null;
}

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};

const waitForUi = async (assertion: () => void): Promise<void> => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await vi.waitFor(assertion, { timeout: 20_000, interval: 20 });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
  await act(async () => {});
};

function stubApi() {
  apiMock.mockReset();
  apiMock.mockImplementation((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (path === '/users/me') {
      return reply({ id: 'user-1', email: 'owner@example.com', name: 'Owner', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
    }
    for (const session of [SESSION_A, SESSION_B]) {
      if (!path.startsWith(`/sessions/${session.id}`)) continue;
      if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply(session);
    }
    if (path.startsWith('/sessions')) return reply([SESSION_A, SESSION_B]);
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  });
  vi.mocked(uploadAttachment).mockReset();
  vi.mocked(uploadAttachment).mockResolvedValue({ id: 'att-1', mimeType: 'image/png', filename: 'shot.png', sizeBytes: 4 } as never);
}

async function mount(initialPath = `/sessions/${SESSION_A_PUBLIC}`): Promise<void> {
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
        <MemoryRouter initialEntries={[initialPath]}>
          <NavigateHandle />
          <WorkspaceView runner={RUNNER} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitForUi(() => {
    expect(mounted().querySelectorAll('.session-row').length).toBeGreaterThanOrEqual(2);
    expect(mounted().querySelector('.composer-box textarea')).not.toBeNull();
  });
}

async function unmount(): Promise<void> {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  client?.clear();
  client = null;
  navigateTo = null;
}

function rowForTitle(title: string): HTMLElement {
  const rows = Array.from(mounted().querySelectorAll<HTMLElement>('.session-row'));
  const found = rows.find((r) => r.querySelector('.session-title')?.textContent?.trim() === title);
  if (!found) throw new Error(`Row "${title}" not found`);
  return found;
}

function setComposerText(value: string): void {
  const ta = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea');
  if (!ta) throw new Error('Composer textarea not found');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(ta, value);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('WorkspaceView session list Composer draft display', () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    stubApi();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    });
  });

  afterEach(async () => {
    await unmount();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('hides the Draft pill while editing the active session, shows it after switching and reload, keeps Needs you chip, and clears when emptied', async () => {
    await mount(`/sessions/${SESSION_A_PUBLIC}`);

    await act(async () => {
      setComposerText('Merge into main\nto upgrade');
    });

    // While Session A is actively being edited, its sidebar row must not show the Draft pill.
    await waitForUi(() => {
      const ta = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea');
      expect(ta?.value).toBe('Merge into main\nto upgrade');
      const rowA = rowForTitle(SESSION_A.title);
      expect(rowA.querySelector('.session-draft-pill')).toBeNull();
      expect(rowA.querySelector('.session-draft-preview')).toBeNull();
      expect(rowA.querySelector('.session-mark.tone-amber')?.textContent).toContain('Needs you');
      const rowB = rowForTitle(SESSION_B.title);
      expect(rowB.querySelector('.session-draft-pill')).toBeNull();
    });

    // Switch to Session B: Session A now displays its draft preview in the list (keeping Needs you),
    // and Session B's composer is empty.
    await act(async () => {
      navigateTo!(`/sessions/${SESSION_B_PUBLIC}`);
    });
    await waitForUi(() => {
      const ta = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea');
      expect(ta?.value).toBe('');
      const rowA = rowForTitle(SESSION_A.title);
      expect(rowA.querySelector('.session-draft-pill')?.textContent).toContain('Draft');
      expect(rowA.querySelector('.session-draft-preview')?.textContent).toBe('Merge into main to upgrade');
      expect(rowA.querySelector('.session-mark.tone-amber')?.textContent).toContain('Needs you');
    });

    // Simulate a full reload (unmount + remount on Session B): Session A's draft is still in the list from localStorage.
    await unmount();
    await mount(`/sessions/${SESSION_B_PUBLIC}`);
    await waitForUi(() => {
      const rowA = rowForTitle(SESSION_A.title);
      expect(rowA.querySelector('.session-draft-pill')?.textContent).toContain('Draft');
      expect(rowA.querySelector('.session-draft-preview')?.textContent).toBe('Merge into main to upgrade');
    });

    // Switch back to Session A: composer restores the full multiline draft, and its list row hides
    // the Draft pill again while being edited.
    await act(async () => {
      navigateTo!(`/sessions/${SESSION_A_PUBLIC}`);
    });
    await waitForUi(() => {
      const ta = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea');
      expect(ta?.value).toBe('Merge into main\nto upgrade');
      const rowA = rowForTitle(SESSION_A.title);
      expect(rowA.querySelector('.session-draft-pill')).toBeNull();
    });

    // Clearing Session A's draft and switching away keeps the Draft pill gone.
    await act(async () => {
      setComposerText('   ');
    });
    await act(async () => {
      navigateTo!(`/sessions/${SESSION_B_PUBLIC}`);
    });
    await waitForUi(() => {
      const rowA = rowForTitle(SESSION_A.title);
      expect(rowA.querySelector('.session-draft-pill')).toBeNull();
    });
  });

  it('shows attachment-only draft label after switching away from a session with a pasted image', async () => {
    await mount(`/sessions/${SESSION_B_PUBLIC}`);
    const box = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea')!;
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { items: [{ kind: 'file', getAsFile: () => file }] },
    });
    await act(async () => {
      box.dispatchEvent(event);
    });

    // Staged attachment appears in the composer, but the active row stays clean until switching away.
    await waitForUi(() => {
      expect(mounted().querySelector('.composer-attach')).not.toBeNull();
      const rowB = rowForTitle(SESSION_B.title);
      expect(rowB.querySelector('.session-draft-pill')).toBeNull();
    });

    await act(async () => {
      navigateTo!(`/sessions/${SESSION_A_PUBLIC}`);
    });

    await waitForUi(() => {
      const rowB = rowForTitle(SESSION_B.title);
      expect(rowB.querySelector('.session-draft-pill')?.textContent).toContain('Draft');
      const preview = rowB.querySelector('.session-draft-preview');
      expect(preview?.textContent).toBe('1 image');
      expect(preview?.classList.contains('is-attachment')).toBe(true);
    });
  });
});
