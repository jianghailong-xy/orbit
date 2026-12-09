// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

// These helpers call the module-local api(), so intercept the lifecycle writes by name.
vi.mock('../api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api')>(),
  api: vi.fn(), getSession: vi.fn(), getSessionEventPage: vi.fn(),
  completeSession: vi.fn(), restoreSession: vi.fn(), deleteSession: vi.fn(),
  purgeSession: vi.fn(), pinSession: vi.fn(), unpinSession: vi.fn(), getShareLink: vi.fn(),
  renameSession: vi.fn(), emptySessionTrash: vi.fn(),
}));
vi.mock('../lib/toastStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/toastStore')>();
  return { ...actual, showToast: vi.fn(actual.showToast) };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null, saveTranscript: async () => {},
}));

const apiModule = await import('../api');
const toastStore = await import('../lib/toastStore');
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');
const uuid = (n: number) => `0195c0de-0000-7000-8000-${String(n).padStart(12, '0')}`;
const RUNNER_ID = uuid(961);
const WORKSPACE_ID = encodeId(uuid(962));
const OPEN_ID = encodeId(uuid(963));
const TARGET_ID = encodeId(uuid(964));
const THIRD_ID = encodeId(uuid(965));
const FOURTH_ID = encodeId(uuid(966));
const RUNNER = {
  id: RUNNER_ID, name: 'desktop-runner', online: true, maxConcurrent: 2, activeSessions: 0,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;
type Scope = 'open' | 'completed' | 'trash';
const session = (id: string, title: string) => ({
  id, title, workspaceId: WORKSPACE_ID, workspace: { id: WORKSPACE_ID, name: 'orbit' },
  runnerId: RUNNER_ID, provider: 'claude', status: 'AWAITING_INPUT', runState: 'AWAITING_INPUT',
  lifecycleState: 'OPEN', createdAt: '2026-10-01T10:00:00Z',
  lastTurnAt: '2026-10-03T09:00:00Z', pinnedAt: null as string | null,
  capabilities: { canComplete: true, canRestore: true }, shared: false,
});
let rows: ReturnType<typeof session>[];
let location = '';
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

function LocationProbe() {
  location = useLocation().pathname;
  return null;
}

// React 19 holds renders inside an unfinished act callback. Wait outside it, then flush effects.
async function until(assertion: () => void): Promise<void> {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try { await vi.waitFor(assertion, { timeout: 10_000, interval: 20 }); }
  finally { env.IS_REACT_ACT_ENVIRONMENT = previous; }
  await act(async () => {});
}
async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy();
  await act(async () => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}
const TITLES: Record<string, string> = {
  [OPEN_ID]: 'Open conversation', [TARGET_ID]: 'Menu target', [THIRD_ID]: 'Third', [FOURTH_ID]: 'Fourth',
};
function row(id: string): HTMLElement {
  const title = TITLES[id];
  const found = [...container!.querySelectorAll<HTMLElement>('.session-row')].find(
    (el) => el.querySelector('.session-title')?.textContent === title,
  );
  if (!found) throw new Error(`Missing session row: ${title}`);
  return found;
}
const menu = (): HTMLElement | null =>
  document.querySelector('.session-row-menu[role="menu"]:not([data-closed])');
function item(label: string): HTMLElement | undefined {
  return [...(menu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find(
    (el) => el.textContent?.trim().startsWith(label),
  );
}
/** The menu that is open, whichever trigger opened it. */
const openMenuItems = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"]:not([data-closed]) [role="menuitem"]')];
async function openMenu(id = TARGET_ID): Promise<void> {
  await click(row(id).querySelector('button[aria-label="More actions"]'));
  await until(() => expect(menu()).not.toBeNull());
}
async function chord(modifier: 'metaKey' | 'ctrlKey' = 'metaKey', repeat = false): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key: 'd', [modifier]: true, repeat, bubbles: true, cancelable: true });
  await act(async () => { window.dispatchEvent(event); });
  return event;
}
async function mount(scope: Scope = 'open'): Promise<void> {
  if (scope !== 'open') for (const r of rows.slice(1)) r.lifecycleState = scope === 'trash' ? 'TRASH' : 'COMPLETED';
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client!}>
        <MemoryRouter initialEntries={[`/sessions/${OPEN_ID}`]}>
          <WorkspaceView runner={RUNNER} />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await until(() => expect(row(OPEN_ID)).toBeTruthy());
  if (scope !== 'open') {
    await click(container.querySelector('.session-scope-menu'));
    const label = scope === 'trash' ? 'Trash' : 'Completed';
    const scopeItem = () => openMenuItems().find((el) => el.textContent?.trim() === label);
    await until(() => expect(scopeItem()).toBeTruthy());
    await click(scopeItem());
  }
  await until(() => expect(row(TARGET_ID)).toBeTruthy());
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Newest first, as the list draws them.
  rows = [OPEN_ID, TARGET_ID, THIRD_ID, FOURTH_ID].map((id, i) => ({
    ...session(id, TITLES[id]), lastTurnAt: `2026-10-03T0${9 - i}:00:00Z`,
  }));
  location = '';
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', class { onmessage = null; onerror = null; close() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(hover: hover)', media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
  for (const name of ['completeSession', 'restoreSession', 'deleteSession', 'purgeSession', 'pinSession', 'unpinSession', 'renameSession'] as const) {
    vi.mocked(apiModule[name]).mockReset();
    vi.mocked(apiModule[name]).mockResolvedValue({});
  }
  vi.mocked(apiModule.emptySessionTrash).mockReset();
  vi.mocked(apiModule.emptySessionTrash).mockImplementation(async () => {
    const purged = rows.filter((s) => s.lifecycleState === 'TRASH').length;
    rows = rows.filter((s) => s.lifecycleState !== 'TRASH');
    return { purged };
  });
  vi.mocked(apiModule.completeSession).mockImplementation(async (id) => {
    rows = rows.filter((s) => s.id !== id);
    return {};
  });
  vi.mocked(apiModule.renameSession).mockImplementation(async (id, title) => {
    rows = rows.map((s) => (s.id === id ? { ...s, title } : s));
    return {};
  });
  vi.mocked(apiModule.getSession).mockReset();
  vi.mocked(apiModule.getSession).mockImplementation(async (id) => rows.find((s) => s.id === id) as never);
  vi.mocked(apiModule.getSessionEventPage).mockReset();
  vi.mocked(apiModule.getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
  vi.mocked(apiModule.getShareLink).mockReset();
  vi.mocked(apiModule.getShareLink).mockResolvedValue({ link: null, counts: { messages: 2, toolCalls: 0 } });
  vi.mocked(apiModule.api).mockReset();
  vi.mocked(apiModule.api).mockImplementation((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (path === '/users/me') return reply({ id: 'user-1', name: 'Reader', email: 'reader@example.com', preferences: {} });
    if (path === '/workspaces') return reply([{ id: WORKSPACE_ID, name: 'orbit', runnerId: RUNNER_ID, lastProvider: 'claude' }]);
    if (path.startsWith('/sessions?')) {
      const scope = new URLSearchParams(path.split('?')[1]).get('view') ?? 'open';
      if (scope === 'all') return reply(rows.filter((s) => s.lifecycleState !== 'TRASH'));
      return reply(rows.filter((s) => s.lifecycleState === (scope === 'trash' ? 'TRASH' : scope.toUpperCase())));
    }
    if (path.startsWith('/sessions/')) {
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      if (path.includes('/diff')) return reply({ files: [] });
      return reply([]);
    }
    if (path.startsWith('/tasks/evidence-decisions/pending')) return reply({ decidingSessionId: null, count: 0, pending: [], waitingOnYou: [] });
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  if (client) { await client.cancelQueries(); client.clear(); }
  root = null;
  client = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});


async function pick(id: string, how: 'shiftKey' | 'metaKey' | 'ctrlKey'): Promise<void> {
  await act(async () => { row(id).dispatchEvent(new MouseEvent('click', { bubbles: true, [how]: true })); });
}
const bar = (): HTMLElement | null => container!.querySelector('.session-picked-bar');
const barButton = (label: string): HTMLElement | undefined =>
  [...(bar()?.querySelectorAll<HTMLElement>('button') ?? [])].find((b) => b.textContent === label);
const pickedTitles = (): string[] =>
  [...container!.querySelectorAll('.session-row.picked .session-title')].map((el) => el.textContent ?? '');
const confirmation = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const confirmButton = (label: string) =>
  [...(confirmation()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);
async function key(k: string): Promise<void> {
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
}

describe('picking session rows with Shift and ⌘', () => {
  it('Shift-click picks the run from the open session, without opening anything, and Move to Trash moves them all', async () => {
    await mount();
    await pick(THIRD_ID, 'shiftKey');
    await until(() => expect(pickedTitles()).toEqual(['Open conversation', 'Menu target', 'Third']));
    expect(location).toBe(`/sessions/${OPEN_ID}`);
    expect(bar()?.textContent).toContain('3 selected');
    expect(container!.querySelector('.session-search')).toBeNull();
    await click(barButton('Move to Trash'));
    await until(() => expect(apiModule.deleteSession).toHaveBeenCalledTimes(3));
    expect(vi.mocked(apiModule.deleteSession).mock.calls.map(([id]) => id).sort()).toEqual([OPEN_ID, TARGET_ID, THIRD_ID].sort());
    // The open conversation was among them: the nearest row that stays opens instead.
    await until(() => expect(location).toBe(`/sessions/${FOURTH_ID}`));
    await until(() => expect(bar()).toBeNull());
    const toast = () => vi.mocked(toastStore.showToast).mock.calls.map(([t]) => t).find((t) => t.key === 'sessions-trash');
    await until(() => expect(toast()?.message).toBe('3 sessions moved to Trash'));
    await act(async () => toast()!.action!.onClick());
    await until(() => expect(apiModule.restoreSession).toHaveBeenCalledTimes(3));
  });

  it('⌘/Ctrl-click adds and removes one row, a Shift-click runs from the last one, and Esc lets go', async () => {
    await mount();
    await pick(TARGET_ID, 'metaKey');
    await pick(FOURTH_ID, 'ctrlKey');
    await until(() => expect(pickedTitles()).toEqual(['Menu target', 'Fourth']));
    await pick(THIRD_ID, 'shiftKey');
    await until(() => expect(pickedTitles()).toEqual(['Third', 'Fourth']));
    await pick(THIRD_ID, 'metaKey');
    await until(() => expect(pickedTitles()).toEqual(['Fourth']));
    await key('Escape');
    await until(() => expect(bar()).toBeNull());
    expect(pickedTitles()).toEqual([]);
    expect(apiModule.deleteSession).not.toHaveBeenCalled();
  });

  it("a picked row's menu acts on every picked row", async () => {
    await mount();
    await pick(TARGET_ID, 'metaKey');
    await pick(THIRD_ID, 'metaKey');
    await openMenu(THIRD_ID);
    expect(openMenuItems().map((el) => el.textContent?.trim())).toEqual(['Complete 2', 'Move 2 to Trash']);
    await click(item('Move 2 to Trash'));
    await until(() => expect(apiModule.deleteSession).toHaveBeenCalledTimes(2));
  });

  it('in Trash, Delete… asks once, then deletes every picked row permanently', async () => {
    await mount('trash');
    await pick(TARGET_ID, 'metaKey');
    await pick(FOURTH_ID, 'shiftKey');
    await until(() => expect(bar()?.textContent).toContain('3 selected'));
    await click(barButton('Delete…'));
    await until(() => expect(confirmation()?.textContent).toContain('Delete 3 sessions permanently?'));
    expect(apiModule.purgeSession).not.toHaveBeenCalled();
    await click(confirmButton('Delete permanently'));
    await until(() => expect(apiModule.purgeSession).toHaveBeenCalledTimes(3));
  });

  it('Complete completes every picked row, with one Undo for them all, and leaves out a row that cannot', async () => {
    rows[3].capabilities = { canComplete: false, canRestore: true };
    await mount();
    await pick(TARGET_ID, 'metaKey');
    await pick(FOURTH_ID, 'shiftKey');
    await until(() => expect(pickedTitles()).toEqual(['Menu target', 'Third', 'Fourth']));
    await click(barButton('Complete'));
    await until(() => expect(apiModule.completeSession).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiModule.completeSession).mock.calls.map(([id]) => id).sort()).toEqual([TARGET_ID, THIRD_ID].sort());
    expect(apiModule.deleteSession).not.toHaveBeenCalled();
    const toast = () => vi.mocked(toastStore.showToast).mock.calls.map(([t]) => t).find((t) => t.key === 'sessions-complete');
    await until(() => expect(toast()?.message).toBe('2 sessions completed'));
    expect(vi.mocked(toastStore.showToast).mock.calls.some(([t]) => t.message === "1 session can't be completed right now")).toBe(true);
    await act(async () => toast()!.action!.onClick());
    await until(() => expect(apiModule.restoreSession).toHaveBeenCalledTimes(2));
  });

  it('in Completed, the bar moves the picked rows back to Open', async () => {
    await mount('completed');
    await pick(TARGET_ID, 'metaKey');
    await pick(THIRD_ID, 'metaKey');
    expect(barButton('Complete')).toBeUndefined();
    await click(barButton('Move to Open'));
    await until(() => expect(apiModule.restoreSession).toHaveBeenCalledTimes(2));
  });

  it('the bar closes with its × in every view, Trash included', async () => {
    await mount('trash');
    await pick(TARGET_ID, 'metaKey');
    await until(() => expect(bar()).not.toBeNull());
    await click(bar()!.querySelector('button[aria-label="Clear selection"]'));
    await until(() => expect(bar()).toBeNull());
    expect(pickedTitles()).toEqual([]);
  });

  it('rows carry no checkbox: the tint is the pick; select-all on the bar takes every row, then none', async () => {
    await mount();
    expect(container!.querySelector('.session-row [role="checkbox"]')).toBeNull();
    await pick(TARGET_ID, 'metaKey');
    await until(() => expect(pickedTitles()).toEqual(['Menu target']));
    const all = () => bar()!.querySelector<HTMLElement>('.session-picked-all [role="checkbox"]');
    expect(all()?.getAttribute('aria-checked')).toBe('mixed');
    await click(all());
    await until(() => expect(pickedTitles()).toEqual(['Open conversation', 'Menu target', 'Third', 'Fourth']));
    expect(all()?.getAttribute('aria-checked')).toBe('true');
    await click(all());
    await until(() => expect(bar()).toBeNull());
    expect(location).toBe(`/sessions/${OPEN_ID}`);
  });

  it('in Trash, Move to Open brings every picked row back', async () => {
    await mount('trash');
    await pick(TARGET_ID, 'metaKey');
    await pick(THIRD_ID, 'metaKey');
    await click(barButton('Move to Open'));
    await until(() => expect(apiModule.restoreSession).toHaveBeenCalledTimes(2));
    expect(apiModule.purgeSession).not.toHaveBeenCalled();
  });
});

describe('Empty Trash', () => {
  const emptyLink = () => container!.querySelector<HTMLElement>('.session-trash-empty');

  it('says Trash empties itself, names how many go, and empties only this workspace once confirmed', async () => {
    await mount('trash');
    await until(() => expect(container!.querySelector('.session-trash-line')?.textContent).toContain('Auto-deletes after 30 days'));
    await click(emptyLink());
    await until(() => expect(confirmation()?.textContent).toContain("All 3 sessions in orbit's Trash"));
    expect(confirmation()?.textContent).toContain('cannot be recovered');
    expect(apiModule.emptySessionTrash).not.toHaveBeenCalled();
    await click(confirmButton('Empty Trash'));
    await until(() => expect(apiModule.emptySessionTrash).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ID));
    await until(() => expect(container!.querySelector('.chat-note')?.textContent).toBe('Trash is empty.'));
    expect(emptyLink()).toBeNull();
  });

  it('is not offered outside Trash', async () => {
    await mount('completed');
    expect(emptyLink()).toBeNull();
  });
});

describe('All in the scope menu (docs/mocks/session-scope-all)', () => {
  const stored = new Map<string, string>();
  const completedMark = (id: string) => row(id).querySelector('.session-completed-mark')?.textContent ?? null;
  async function showAll(): Promise<void> {
    await click(container!.querySelector('.session-scope-menu'));
    await until(() => expect(openMenuItems().length).toBeGreaterThan(0));
    // All leads the menu, above Open, Completed and Trash.
    expect(openMenuItems().slice(0, 4).map((el) => el.textContent?.trim())).toEqual(['All', 'Open', 'Completed', 'Trash']);
    await click(openMenuItems().find((el) => el.textContent?.trim() === 'All'));
    await until(() => expect(container!.querySelector('.session-scope-menu')?.textContent).toBe('All'));
  }
  beforeEach(() => {
    stored.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); },
    });
    rows[2].lifecycleState = 'COMPLETED';
  });

  it('lists Open and Completed together, marks the Completed rows, and is remembered', async () => {
    await mount();
    expect(() => row(THIRD_ID)).toThrow();
    await showAll();
    await until(() => expect(completedMark(THIRD_ID)).toBe('Completed'));
    expect(row(THIRD_ID).querySelector('.session-title')?.classList.contains('is-completed')).toBe(true);
    expect(completedMark(TARGET_ID)).toBeNull();
    expect(vi.mocked(apiModule.api).mock.calls.some(([path]) => String(path).startsWith('/sessions?') && String(path).includes('view=all'))).toBe(true);
    // The open conversation stays open: All lists it.
    expect(location).toBe(`/sessions/${OPEN_ID}`);
    expect(stored.get('orbit.sessionListView')).toBe('all');

    // Open again forgets it.
    await click(container!.querySelector('.session-scope-menu'));
    await until(() => expect(openMenuItems().length).toBeGreaterThan(0));
    await click(openMenuItems().find((el) => el.textContent?.trim() === 'Open'));
    await until(() => expect(() => row(THIRD_ID)).toThrow());
    expect(stored.has('orbit.sessionListView')).toBe(false);
  });

  it('opens in All when it was chosen last', async () => {
    stored.set('orbit.sessionListView', 'all');
    await mount();
    await until(() => expect(completedMark(THIRD_ID)).toBe('Completed'));
    expect(container!.querySelector('.session-scope-menu')?.textContent).toBe('All');
  });

  it('picked rows of both lifecycles: Complete takes the Open ones and Move to Open the Completed ones, and every row stays', async () => {
    vi.mocked(apiModule.completeSession).mockImplementation(async (id) => {
      rows = rows.map((s) => (s.id === id ? { ...s, lifecycleState: 'COMPLETED' } : s));
      return {};
    });
    await mount();
    await showAll();
    await until(() => expect(completedMark(THIRD_ID)).toBe('Completed'));
    await pick(TARGET_ID, 'metaKey');
    await pick(THIRD_ID, 'metaKey');
    await until(() => expect(pickedTitles()).toEqual(['Menu target', 'Third']));
    expect(barButton('Complete')).toBeTruthy();
    expect(barButton('Move to Open')).toBeTruthy();
    await click(barButton('Complete'));
    await until(() => expect(apiModule.completeSession).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiModule.completeSession).mock.calls[0][0]).toBe(TARGET_ID);
    await until(() => expect(bar()).toBeNull());
    await until(() => expect(completedMark(TARGET_ID)).toBe('Completed'));
    expect(row(THIRD_ID)).toBeTruthy();
    expect(location).toBe(`/sessions/${OPEN_ID}`);

    await pick(THIRD_ID, 'metaKey');
    await pick(OPEN_ID, 'metaKey');
    await until(() => expect(bar()).not.toBeNull());
    await click(barButton('Move to Open'));
    await until(() => expect(apiModule.restoreSession).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiModule.restoreSession).mock.calls[0][0]).toBe(THIRD_ID);
    expect(container!.querySelector('.session-scope-menu')?.textContent).toBe('All');
  });
});
