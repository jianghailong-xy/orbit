// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionMoveTargets } from '@orbit/shared';
import type { Runner } from './TasksSidePanel';
import { ToastViewport } from './ToastViewport';
import { clearToasts } from '../lib/toastStore';
import { setConversationProjectPage } from '../lib/conversationProjectPage';
import * as listingRules from '../../../apiserver/src/sessions/session-listing';
import { answerListing } from '../test/sessionListingAnswer';

/**
 * Session folders and Move on the web (docs/session-folders-move-design.md §3–§5, §7), through the
 * real WorkspaceView: the folder rows over the list, a folder's page, New Folder… / Rename… /
 * Delete Folder…, the row's Move… into a folder, and Move to another workspace.
 */

// These call api() from inside api.ts, where mocking the export cannot reach them, so each one the
// page uses is stubbed by name.
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    getSessionEventPage: vi.fn(),
    getSession: vi.fn(),
    createSessionFolder: vi.fn(),
    renameSessionFolder: vi.fn(),
    deleteSessionFolder: vi.fn(),
    moveSession: vi.fn(),
    completeSession: vi.fn(),
    completeProjectSessions: vi.fn(),
    getSessionMoveTargets: vi.fn(),
    endSession: vi.fn(),
    createInteractiveSession: vi.fn(),
  };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const apiModule = await import('../api');
const apiMock = vi.mocked(apiModule.api);
const { ApiError } = apiModule;
const { WorkspaceView } = await import('./WorkspaceView');
const { TasksSidePanel } = await import('./TasksSidePanel');
const { ThemeProvider } = await import('../lib/theme');
const { clearConversationFolderPage, rememberListFolder } = await import('../lib/workspaceListFolder');
const { encodeId } = await import('../lib/idCodec');
const { MOBILE_QUERY } = await import('../lib/useMediaQuery');

const uuid = (n: number) => `0195c0de-0000-7000-8000-${String(n).padStart(12, '0')}`;
const pid = (n: number) => encodeId(uuid(n));

const RUNNER_ID = uuid(901);
const WORKSPACE_ID = pid(902);
const OTHER_WORKSPACE_ID = pid(903);
const HPC_WORKSPACE_ID = pid(904);
const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 0,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;
const WORKSPACE = { id: WORKSPACE_ID, name: 'orbit' };

const RELEASE = { id: pid(911), workspaceId: WORKSPACE_ID, name: 'Release' };
const WIKI = { id: pid(912), workspaceId: WORKSPACE_ID, name: 'Wiki' };
const ELSEWHERE = { id: pid(913), workspaceId: OTHER_WORKSPACE_ID, name: 'Elsewhere' };

const row = (n: number, title: string, extra: Record<string, unknown> = {}) => ({
  id: pid(n),
  workspaceId: WORKSPACE_ID,
  workspace: WORKSPACE,
  runnerId: RUNNER_ID,
  assignedRunnerId: RUNNER_ID,
  title,
  status: 'AWAITING_INPUT',
  runState: 'AWAITING_INPUT',
  lifecycleState: 'OPEN',
  provider: 'claude',
  createdAt: '2026-10-01T09:00:00Z',
  folderId: null,
  ...extra,
});
const LOOSE = row(921, 'Loose one', { lastTurnAt: '2026-10-03T08:00:00Z' });
const FRONTEND = { id: pid(915), name: 'frontend', color: '#e8892b' };
const NOTES = row(922, 'Release notes', {
  folderId: RELEASE.id,
  pendingApprovals: 1,
  lastTurnAt: '2026-10-03T07:00:00Z',
  tags: [FRONTEND],
});
const BUILD = row(923, 'Tag the build', {
  folderId: RELEASE.id,
  status: 'RUNNING',
  runState: 'RUNNING',
  lastTurnAt: '2026-10-03T06:00:00Z',
});
const CURSOR = row(924, 'Wiki cursor', { folderId: WIKI.id, lastTurnAt: '2026-10-02T06:00:00Z' });

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;
let folders: Array<{ id: string; workspaceId: string; name: string }> = [];
let rows: Array<ReturnType<typeof row>> = [];
let listCalls: string[] = [];
let listingCalls: string[] = [];
let ended = false;
let phone = false;
let location = '';

function LocationProbe() {
  const l = useLocation();
  location = `${l.pathname}${l.search}`;
  return null;
}

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const until = async (assertion: () => void): Promise<void> => {
  await act(async () => {
    await vi.waitFor(assertion, { timeout: 20_000, interval: 20 });
  });
};

/** The console at `path`, with the sidebar beside it when `sidebar` — the rows a workspace switch is made from. */
async function mount(path: string, ready: () => void, sidebar = false): Promise<void> {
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
        <MemoryRouter initialEntries={[path]}>
          {sidebar && (
            <ThemeProvider>
              <TasksSidePanel />
            </ThemeProvider>
          )}
          <WorkspaceView runner={RUNNER} />
          <LocationProbe />
          <ToastViewport />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await until(ready);
  await settle();
}

const mountOnLoose = () =>
  mount(`/sessions/${LOOSE.id}`, () => expect(folderNames()).toEqual(['Release', 'Wiki']));

async function click(element: Element | null | undefined, what: string): Promise<void> {
  expect(element, `${what} is on screen`).toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

async function type(input: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> {
  await act(async () => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function press(input: Element, key: string): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
  await settle();
}

const folderRows = (): HTMLElement[] => [...mounted().querySelectorAll<HTMLElement>('.session-folder-row:not(.editing)')];
const folderNames = (): string[] => folderRows().map((r) => r.querySelector('.session-folder-name')?.textContent ?? '');
const folderRow = (name: string): HTMLElement => {
  const found = folderRows().find((r) => r.querySelector('.session-folder-name')?.textContent === name);
  if (!found) throw new Error(`no folder row ${name}`);
  return found;
};
const sessionTitles = (): string[] =>
  [...mounted().querySelectorAll('.session-row .session-title')].map((el) => el.textContent ?? '');
const listRow = (title: string): HTMLElement => {
  const found = [...mounted().querySelectorAll<HTMLElement>('.session-row')].find(
    (el) => el.querySelector('.session-title')?.textContent === title,
  );
  if (!found) throw new Error(`no list row titled ${title}`);
  return found;
};
const submenuRows = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"][aria-haspopup]')];
/** Picks a tag from the scope menu's Filter by Tag, the mouse coming to rest on that row. */
async function filterByTag(name: string): Promise<void> {
  await click(mounted().querySelector('.session-scope-menu'), 'the scope menu');
  await until(() => expect(submenuRows()).not.toHaveLength(0));
  const filter = submenuRows().find((el) => el.textContent?.startsWith('Filter by Tag'));
  expect(filter, 'Filter by Tag is on screen').toBeTruthy();
  await act(async () => {
    filter!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }));
    filter!.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse', relatedTarget: document.body }));
    filter!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
    filter!.dispatchEvent(new MouseEvent('mouseenter', { relatedTarget: document.body }));
    filter!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  });
  const tagItem = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]:not([data-closed]) [role="menuitem"]')]
    .find((el) => (el.textContent ?? '').trim().startsWith(name));
  await until(() => expect(tagItem()).toBeTruthy());
  await click(tagItem(), `the ${name} tag`);
}
const openMenu = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="menu"]:not([data-closed])');
const menuItem = (label: string): HTMLElement | undefined =>
  [...(openMenu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find((el) =>
    (el.textContent ?? '').trim().startsWith(label),
  );
/** The folder name field New Folder… or Rename… opens in place: it opens once the menu has closed. */
const nameField = async (): Promise<HTMLInputElement> => {
  const field = () => mounted().querySelector<HTMLInputElement>('.session-folder-row.editing input');
  await until(() => expect(field(), 'the name field is open').toBeTruthy());
  return field()!;
};
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('.move-dialog');
const option = (label: string): HTMLButtonElement | undefined =>
  [...(dialog()?.querySelectorAll<HTMLButtonElement>('.move-dialog-option') ?? [])].find((el) =>
    (el.querySelector('.move-dialog-name')?.textContent ?? '').startsWith(label),
  );

const TARGETS: SessionMoveTargets = {
  workspaceId: WORKSPACE_ID,
  folderId: null,
  folders: [
    { id: RELEASE.id, name: 'Release', sessionCount: 2 },
    { id: WIKI.id, name: 'Wiki', sessionCount: 1 },
  ],
  reason: null,
  needsEnd: true,
  branch: 'orbit/review-import-3fa21c',
  changedFiles: 3,
  unmergedFiles: 3,
  mergeTarget: 'main',
  targets: [
    {
      workspaceId: OTHER_WORKSPACE_ID,
      name: 'wikova-develop',
      provider: 'codex',
      runnerId: RUNNER_ID,
      runnerName: 'wikova',
      runnerOnline: true,
      workDir: '/srv/wikova-develop',
      reason: null,
      conversation: 'continues',
      folders: [{ id: pid(931), name: 'Bugs', sessionCount: 12 }],
    },
    {
      workspaceId: HPC_WORKSPACE_ID,
      name: 'HPC',
      provider: 'claude',
      runnerId: uuid(905),
      runnerName: 'HPC',
      runnerOnline: true,
      workDir: null,
      reason: 'Update HPC to move sessions here',
      conversation: 'rebuilt',
      folders: [],
    },
  ],
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  folders = [RELEASE, WIKI, ELSEWHERE];
  rows = [LOOSE, NOTES, BUILD, CURSOR];
  listCalls = [];
  listingCalls = [];
  ended = false;
  location = '';
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.mocked(apiModule.getSessionEventPage).mockReset();
  vi.mocked(apiModule.getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
  vi.mocked(apiModule.getSession).mockReset();
  vi.mocked(apiModule.getSession).mockImplementation(async (id: string) => {
    const found = rows.find((r) => r.id === id) ?? LOOSE;
    return (ended ? { ...found, runState: 'ENDED', status: 'ENDED' } : found) as never;
  });
  vi.mocked(apiModule.createSessionFolder).mockReset();
  vi.mocked(apiModule.createSessionFolder).mockImplementation(async ({ workspaceId, name }) => {
    const made = { id: pid(940 + folders.length), workspaceId, name };
    folders = [...folders, made];
    return made;
  });
  vi.mocked(apiModule.renameSessionFolder).mockReset();
  vi.mocked(apiModule.renameSessionFolder).mockImplementation(async (id, name) => {
    folders = folders.map((f) => (f.id === id ? { ...f, name } : f));
    return folders.find((f) => f.id === id)!;
  });
  vi.mocked(apiModule.deleteSessionFolder).mockReset();
  vi.mocked(apiModule.deleteSessionFolder).mockImplementation(async (id) => {
    folders = folders.filter((f) => f.id !== id);
    rows = rows.map((r) => (r.folderId === id ? { ...r, folderId: null } : r));
    return { ok: true };
  });
  vi.mocked(apiModule.moveSession).mockReset();
  vi.mocked(apiModule.moveSession).mockImplementation(async (id, body) => {
    rows = rows.map((r) => (r.id === id ? { ...r, folderId: body.folderId } : r));
    return { id, workspaceId: body.workspaceId ?? WORKSPACE_ID, folderId: body.folderId };
  });
  vi.mocked(apiModule.completeSession).mockReset();
  vi.mocked(apiModule.completeSession).mockImplementation(async (id) => {
    rows = rows.filter((r) => r.id !== id);
    return { id, lifecycleState: 'COMPLETED' };
  });
  vi.mocked(apiModule.completeProjectSessions).mockReset();
  vi.mocked(apiModule.completeProjectSessions).mockImplementation(async (projectId) => {
    const before = rows.length;
    rows = rows.filter((r) => (r as { projectMembership?: { projectId: string } }).projectMembership?.projectId !== projectId);
    return { completed: before - rows.length } as never;
  });
  vi.mocked(apiModule.getSessionMoveTargets).mockReset();
  vi.mocked(apiModule.getSessionMoveTargets).mockResolvedValue(TARGETS);
  vi.mocked(apiModule.endSession).mockReset();
  vi.mocked(apiModule.endSession).mockImplementation(async () => {
    ended = true;
  });
  vi.mocked(apiModule.createInteractiveSession).mockReset();
  vi.mocked(apiModule.createInteractiveSession).mockResolvedValue({ id: pid(950) });
  apiMock.mockReset();
  apiMock.mockImplementation(((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (path === '/users/me') {
      return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_ID, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
    }
    if (path === '/session-folders') return reply(folders.map((f) => ({ ...f })));
    if (path === '/session-tags') return reply([FRONTEND]);
    if (path.startsWith('/sessions?')) {
      listCalls.push(path);
      return reply(path.includes('view=open') || !path.includes('view=') ? rows : []);
    }
    if (path.startsWith('/sessions/listing?')) {
      listingCalls.push(path);
      return reply(answerListing(listingRules, rows, folders, path));
    }
    if (path.startsWith('/sessions/project-placement?')) return reply({ projects: [] });
    if (path.startsWith('/sessions/')) {
      if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply([]);
    }
    if (path.endsWith('/criteria-decisions/pending')) return reply({ pending: [], settled: [] });
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  }) as unknown as typeof apiModule.api);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone ? query === MOBILE_QUERY : query === '(hover: hover)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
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
    await act(async () => { clearToasts(); setConversationProjectPage(null); clearConversationFolderPage(); });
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

describe('the session list on a phone (docs/mocks/mobile-web-session-list)', { timeout: 60_000 }, () => {
  beforeEach(() => { phone = true; });
  afterEach(() => { phone = false; });
  const bar = () => mounted().querySelector<HTMLElement>('.session-phone-bar')!;
  const inBar = (label: string) => bar().querySelector<HTMLElement>(`[aria-label="${label}"]`);
  const list = `/workspaces/${WORKSPACE_ID}`;

  it('has one bar with search, filter and New session, and neither the button nor the field under it', async () => {
    await mount(list, () => expect(folderNames()).toEqual(['Release', 'Wiki']));
    expect(bar().textContent).toBe('orbit');
    expect(inBar('Search sessions')).not.toBeNull();
    expect(inBar('Session scope, Open')).not.toBeNull();
    expect(mounted().querySelector('.session-new, .session-search')).toBeNull();
    await click(inBar('New session'), 'New session');
    await until(() => expect(location).toBe(`${list}/new`));
  });

  it('names a view other than Open under the workspace', async () => {
    await mount(list, () => expect(folderNames()).toEqual(['Release', 'Wiki']));
    await click(inBar('Session scope, Open'), 'the filter');
    await until(() => expect(menuItem('Completed')).toBeTruthy());
    await click(menuItem('Completed'), 'Completed');
    await until(() => expect(inBar('Session scope, Completed')).not.toBeNull());
    expect(bar().querySelector('.session-folder-workspace')?.textContent).toBe('Completed');
  });

  it('says what is in a folder on a second line, and opens its page from the whole row', async () => {
    // Open in place on this device from a wide window: a phone still draws it closed.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === `orbit.sessionFolders.open.${WORKSPACE_ID}` ? JSON.stringify([RELEASE.id]) : null),
      setItem: () => {}, removeItem: () => {},
    });
    await mount(list, () => expect(folderNames()).toEqual(['Release', 'Wiki']));
    expect(folderRow('Release').querySelector('.session-folder-toggle')).toBeNull();
    expect(mounted().querySelector('.session-folder-preview')).toBeNull();
    expect(folderRow('Release').querySelector('.session-folder-line-needs')?.textContent).toBe('Needs you');
    expect(folderRow('Release').querySelector('.session-folder-line-title')?.textContent).toBe('Release notes');
    expect(folderRow('Wiki').querySelector('.session-folder-line-title')?.textContent).toBe('Wiki cursor');
    expect(folderRow('Wiki').querySelector('.session-folder-line-time')).not.toBeNull();

    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(bar().querySelector('.session-folder-title')?.textContent).toBe('Release'));
    expect(inBar('Search in Release')).not.toBeNull();
    // The folder's own actions are in the filter menu.
    await click(inBar('Session scope, Open'), 'the filter');
    await until(() => expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim()))
      .toEqual(expect.arrayContaining(['Completed', 'Rename…', 'Delete Folder…'])));
  });

  it('says an empty folder has no sessions', async () => {
    rows = [LOOSE];
    await mount(list, () => expect(folderNames()).toEqual(['Release', 'Wiki']));
    expect(folderRow('Wiki').querySelector('.session-folder-line')?.textContent).toBe('No sessions');
  });

  it('leads a session row with its title, its state beside the time', async () => {
    await mount(list, () => expect(sessionTitles()).toEqual(['Loose one']));
    const loose = listRow('Loose one')!;
    expect(loose.querySelector('.session-icon')).toBeNull();
    expect(loose.querySelector('.session-title-row .session-live')).not.toBeNull();
  });
});

describe('folders in the session list', { timeout: 60_000 }, () => {
  it('pairs New session with the workspace and the view menu with search on desktop', async () => {
    await mountOnLoose();
    expect(mounted().querySelector('.session-col-head button.session-new')?.textContent).toContain('New session');
    expect(mounted().querySelector('.session-search')?.parentElement?.querySelector('.session-scope-menu')?.textContent).toBe('Open');
  });

  it('draws the workspace’s folders above the list, reporting for the sessions filed in them', async () => {
    await mountOnLoose();

    // Only this workspace's folders, by name; the sessions filed in them are left out of the list.
    expect(folderNames()).toEqual(['Release', 'Wiki']);
    expect(sessionTitles()).toEqual(['Loose one']);
    const release = folderRow('Release');
    // One number: who waits on you takes the total's place, and the total moves into its label.
    expect(release.querySelector('.session-folder-count')).toBeNull();
    expect(release.querySelector('.session-folder-needs')?.textContent).toBe('1');
    expect(release.querySelector('.session-folder-needs')?.getAttribute('aria-label'))
      .toBe('1 session needs your reply · 2 sessions');
    expect(release.querySelector('.session-folder-activity:not(.jobs)'), 'a running session lights the folder').not.toBeNull();
    const wiki = folderRow('Wiki');
    // No count of what a folder holds: only who waits on you, and whether it is doing something.
    expect(wiki.querySelector('.session-folder-count')).toBeNull();
    expect(wiki.textContent).toBe('Wiki');
    expect(wiki.querySelector('.session-folder-needs')).toBeNull();
    expect(wiki.querySelector('.session-folder-activity')).toBeNull();
    // A workspace with folders reads its listing a page at a time, the folder rows' counts the server's: never
    // its whole list.
    expect(listingCalls.length).toBeGreaterThan(0);
    expect(listingCalls.every((p) => p.includes('limit=40'))).toBe(true);
    expect(listCalls.filter((p) => !p.includes('limit='))).toEqual([]);
  });

  it('shows the queued clock on a folder whose sessions have a queued turn, but a running folder keeps its dot', async () => {
    rows = [
      ...rows,
      row(925, 'Queued in Wiki', {
        folderId: WIKI.id, status: 'PENDING', runStatus: 'PENDING', phase: 'PENDING', released: false,
      }),
      row(926, 'Queued in Release', {
        folderId: RELEASE.id, status: 'PENDING', runStatus: 'PENDING', phase: 'PENDING', released: false,
      }),
    ];
    await mountOnLoose();
    const wiki = folderRow('Wiki');
    const clock = wiki.querySelector('.session-folder-waiting');
    expect(clock?.getAttribute('aria-label')).toBe('Queued');
    expect(wiki.querySelector('.session-folder-activity')).toBeNull();
    // Release runs one session already: the running dot wins over its queued one.
    const release = folderRow('Release');
    expect(release.querySelector('.session-folder-activity')).not.toBeNull();
    expect(release.querySelector('.session-folder-waiting')).toBeNull();
  });

  it('pages the list as before in a workspace without folders', async () => {
    folders = [ELSEWHERE];
    await mount(`/sessions/${LOOSE.id}`, () => expect(sessionTitles()).toHaveLength(4));
    expect(folderRows()).toHaveLength(0);
    expect(listCalls.length).toBeGreaterThan(0);
    expect(listCalls.every((p) => p.includes('limit=40'))).toBe(true);
    expect(listCalls.some((p) => p.includes('scheduled=1'))).toBe(false);
  });

  it('opens a folder’s page in place, and its back button returns to the list', async () => {
    await mountOnLoose();

    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release'));
    expect(mounted().querySelector('.session-folder-workspace')?.textContent).toBe('orbit');
    expect(sessionTitles()).toEqual(['Release notes', 'Tag the build']);
    expect(folderRows()).toHaveLength(0);
    // The conversation on the right stays, and its address names no list page (owner 2026-11-25).
    expect(location).toBe(`/sessions/${LOOSE.id}`);

    await click(mounted().querySelector('.session-folder-back'), 'the back button');
    await until(() => expect(folderNames()).toEqual(['Release', 'Wiki']));
    expect(location).toBe(`/sessions/${LOOSE.id}`);
    expect(sessionTitles()).toEqual(['Loose one']);
  });

  it('opens a session from a folder’s page without leaving the page', async () => {
    await mountOnLoose();
    await click(folderRow('Wiki'), 'the Wiki folder row');
    await until(() => expect(sessionTitles()).toEqual(['Wiki cursor']));

    await click(listRow('Wiki cursor'), 'the Wiki cursor row');
    await until(() => expect(location).toBe(`/sessions/${CURSOR.id}`));
    expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Wiki');
  });

  it('opens a conversation’s own address on the folder it is filed in', async () => {
    await mount(`/sessions/${CURSOR.id}`, () =>
      expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Wiki'));
    expect(sessionTitles()).toEqual(['Wiki cursor']);
    expect(location).toBe(`/sessions/${CURSOR.id}`);
  });

  it('drops the page an older conversation link names, and opens where the conversation is', async () => {
    await mount(`/sessions/${LOOSE.id}?folder=${RELEASE.id}`, () => expect(location).toBe(`/sessions/${LOOSE.id}`));
    await until(() => expect(folderNames()).toEqual(['Release', 'Wiki']));
    expect(sessionTitles()).toEqual(['Loose one']);
  });

  it('starts a session composed on a folder’s page in that folder', async () => {
    await mount(`/workspaces/${WORKSPACE_ID}/new?folder=${RELEASE.id}`, () =>
      expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release'),
    );
    const box = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea')!;
    await type(box, 'Draft the release notes');
    await click(mounted().querySelector('button[aria-label="Send"]'), 'Send');
    await until(() => expect(apiModule.createInteractiveSession).toHaveBeenCalled());
    expect(vi.mocked(apiModule.createInteractiveSession).mock.calls[0][0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      folderId: RELEASE.id,
    });
  });
});

describe('opening a folder in place', { timeout: 60_000 }, () => {
  const toggle = (name: string) => folderRow(name).querySelector<HTMLButtonElement>('.session-folder-toggle');
  const childTitles = (): string[] =>
    [...mounted().querySelectorAll('.session-folder-preview .session-row .session-title')].map((el) => el.textContent ?? '');

  it('opens under its row from the triangle, drawing the list’s own rows, and the rest of the row still opens the page', async () => {
    await mountOnLoose();
    expect(toggle('Release')?.getAttribute('aria-expanded')).toBe('false');

    await click(toggle('Release'), 'the Release triangle');
    await until(() => expect(childTitles()).toEqual(['Release notes', 'Tag the build']));
    expect(toggle('Release')?.getAttribute('aria-expanded')).toBe('true');
    // Still the workspace's own list: no folder page opened.
    expect(mounted().querySelector('.session-folder-title')).toBeNull();
    expect(folderNames()).toEqual(['Release', 'Wiki']);
    // The rows are the list's own: two lines, the status glyph, and the row's ⋯.
    const first = mounted().querySelector('.session-folder-preview .session-row');
    expect(first?.querySelector('.session-icon')).toBeTruthy();
    expect(first?.querySelector('.session-kebab')).toBeTruthy();
    // A folder with a triangle has no ›; the main list's sessions are still only the loose one.
    expect(folderRow('Release').querySelector('.session-folder-chev')).toBeNull();
    expect(sessionTitles().filter((t) => !childTitles().includes(t))).toEqual(['Loose one']);
    // Two sessions, both shown: no Show all.
    expect(mounted().querySelector('.session-folder-show-all')).toBeNull();

    const rowNode = folderRow('Release');
    rowNode.focus();
    await press(rowNode, 'ArrowLeft');
    expect(childTitles()).toEqual([]);
    // The row is the same node, still focused, so ← and → keep working on it.
    expect(folderRow('Release')).toBe(rowNode);
    expect(document.activeElement).toBe(rowNode);
    await press(folderRow('Release'), 'ArrowRight');
    await until(() => expect(childTitles()).toEqual(['Release notes', 'Tag the build']));

    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release'));
  });

  it('reloads a session in a folder open in place on the list, not on the folder’s page', async () => {
    // The Wiki folder was left open on this device.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key.startsWith('orbit.sessionFolders.open.') ? JSON.stringify([WIKI.id]) : null),
      setItem: () => {}, removeItem: () => {},
    });
    await mount(`/sessions/${CURSOR.id}`, () => expect(childTitles()).toEqual(['Wiki cursor']));
    await settle();
    expect(mounted().querySelector('.session-folder-title')).toBeNull();
    expect(folderNames()).toEqual(['Release', 'Wiki']);
    expect(mounted().querySelector('.session-folder-preview .session-row.active .session-title')?.textContent).toBe('Wiki cursor');
    expect(location).toBe(`/sessions/${CURSOR.id}`);
  });

  it('stays on a folder’s page across a reload even when that folder is also expanded on the root list', async () => {
    const openStorage = new Map<string, string>([
      [`orbit.sessionFolders.open.${WORKSPACE_ID}`, JSON.stringify([WIKI.id])],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => openStorage.get(key) ?? null,
      setItem: (key: string, val: string) => { openStorage.set(key, val); },
      removeItem: (key: string) => { openStorage.delete(key); },
    });
    // Start on the root list with Wiki expanded in place, enter Wiki's own folder page, and open Wiki cursor.
    await mount(`/sessions/${CURSOR.id}`, () => expect(childTitles()).toEqual(['Wiki cursor']));
    await click(folderRow('Wiki'), 'the Wiki folder row');
    await until(() => expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Wiki'));
    expect(location).toBe(`/sessions/${CURSOR.id}`);

    // Unmount and remount in the same tab (a browser refresh, with BootGate having pre-read the session detail).
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    container = null;
    client!.clear();
    client = null;

    const reloadClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
    reloadClient.setQueryData(['session', CURSOR.id], { ...CURSOR });
    const reloadContainer = document.createElement('div');
    const reloadRoot = createRoot(reloadContainer);
    client = reloadClient;
    container = reloadContainer;
    root = reloadRoot;
    document.body.appendChild(reloadContainer);
    await act(async () => {
      reloadRoot.render(
        <QueryClientProvider client={reloadClient}>
          <MemoryRouter initialEntries={[`/sessions/${CURSOR.id}`]}>
            <WorkspaceView runner={RUNNER} />
            <LocationProbe />
            <ToastViewport />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await until(() => expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Wiki'));
    await settle();
    expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Wiki');
    expect(folderRows()).toHaveLength(0);
    expect(sessionTitles()).toEqual(['Wiki cursor']);
  });

  it('stays on a folder’s page across a reload when browsing it beside a conversation outside the folder', async () => {
    await mountOnLoose();
    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release'));
    expect(location).toBe(`/sessions/${LOOSE.id}`);

    // Refreshing `/sessions/${LOOSE.id}` keeps the Release folder page open on the left.
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    container = null;
    client!.clear();
    client = null;

    await mount(`/sessions/${LOOSE.id}`, () =>
      expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release'));
    await settle();
    expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release');
    expect(sessionTitles()).toEqual(['Release notes', 'Tag the build']);
  });

  it('steps ↑ / ↓ line by line through folder rows and an open folder’s rows, and ← / → close and open', async () => {
    await mountOnLoose();
    await click(toggle('Release'), 'the Release triangle');
    await until(() => expect(childTitles()).toEqual(['Release notes', 'Tag the build']));

    // From the Release row, ↓ opens the first row inside it, then the next.
    folderRow('Release').focus();
    await press(folderRow('Release'), 'ArrowDown');
    await until(() => expect(location).toBe(`/sessions/${NOTES.id}`));
    await press(document.body, 'ArrowDown');
    await until(() => expect(location).toBe(`/sessions/${BUILD.id}`));
    // The next line is the Wiki folder's row: focus goes there, and the open session stays.
    await press(document.body, 'ArrowDown');
    await until(() => expect(document.activeElement).toBe(folderRow('Wiki')));
    expect(location).toBe(`/sessions/${BUILD.id}`);
    // Wiki is closed, so the line after it is the list's own session.
    await press(folderRow('Wiki'), 'ArrowDown');
    await until(() => expect(location).toBe(`/sessions/${LOOSE.id}`));
    await press(document.body, 'ArrowUp');
    await until(() => expect(document.activeElement).toBe(folderRow('Wiki')));
    await press(folderRow('Wiki'), 'ArrowUp');
    await until(() => expect(location).toBe(`/sessions/${BUILD.id}`));

    // ← on a row inside a folder closes the folder and puts the focus on its row; → opens it again.
    await press(document.body, 'ArrowLeft');
    await until(() => expect(childTitles()).toEqual([]));
    expect(document.activeElement).toBe(folderRow('Release'));
    expect(location).toBe(`/sessions/${BUILD.id}`);
    await press(folderRow('Release'), 'ArrowRight');
    await until(() => expect(childTitles()).toEqual(['Release notes', 'Tag the build']));
  });

  it('opens a session from under its folder', async () => {
    await mountOnLoose();
    await click(toggle('Wiki'), 'the Wiki triangle');
    await until(() => expect(childTitles()).toEqual(['Wiki cursor']));

    const child = mounted().querySelector('.session-folder-preview .session-row');
    await click(child, 'the Wiki cursor row');
    await until(() => expect(location).toBe(`/sessions/${CURSOR.id}`));
    await settle();
    // The list stays as it was, the folder open with the session marked in it, not on the folder's page.
    expect(mounted().querySelector('.session-folder-title')).toBeNull();
    expect(mounted().querySelector('.session-folder-preview .session-row.active .session-title')?.textContent).toBe('Wiki cursor');
  });

  const pressCmdD = async () => {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true, bubbles: true, cancelable: true }));
    });
  };

  it('stays inside an open folder after ⌘D, stepping down then up on the last row, and leaves only when empty', async () => {
    const THIRD = row(927, 'Ship release', { folderId: RELEASE.id, lastTurnAt: '2026-10-03T05:00:00Z' });
    rows = [LOOSE, NOTES, BUILD, THIRD, CURSOR];
    await mountOnLoose();
    await click(toggle('Release'), 'the Release triangle');
    await until(() => expect(childTitles()).toEqual(['Release notes', 'Tag the build', 'Ship release']));

    // Open the first row in Release and press ⌘D: moves down to the next row inside Release.
    await click(mounted().querySelectorAll('.session-folder-preview .session-row')[0], 'Release notes');
    await until(() => expect(location).toBe(`/sessions/${NOTES.id}`));
    await pressCmdD();
    await until(() => expect(apiModule.completeSession).toHaveBeenCalledWith(NOTES.id));
    await until(() => expect(location).toBe(`/sessions/${BUILD.id}`));
    expect(mounted().querySelector('.session-folder-title')).toBeNull();

    // Open the last row in Release and press ⌘D: stays inside Release (moves up to Tag the build), not Loose one.
    await click(mounted().querySelectorAll('.session-folder-preview .session-row')[1], 'Ship release');
    await until(() => expect(location).toBe(`/sessions/${THIRD.id}`));
    await pressCmdD();
    await until(() => expect(apiModule.completeSession).toHaveBeenCalledWith(THIRD.id));
    await until(() => expect(location).toBe(`/sessions/${BUILD.id}`));
    expect(mounted().querySelector('.session-folder-title')).toBeNull();

    // Complete the last remaining row in Release: folder is now empty, so selection moves to Loose one.
    await pressCmdD();
    await until(() => expect(apiModule.completeSession).toHaveBeenCalledWith(BUILD.id));
    await until(() => expect(location).toBe(`/sessions/${LOOSE.id}`));
  });

  it('stays inside an open folder past the 8-row preview cap when completing the 8th row with ⌘D', async () => {
    const folderRowsList = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
      row(930 + n, `Wiki item ${n}`, {
        folderId: WIKI.id,
        lastTurnAt: `2026-10-03T0${10 - n}:00:00Z`,
      }),
    );
    rows = [LOOSE, ...folderRowsList];
    await mountOnLoose();
    await click(toggle('Wiki'), 'the Wiki triangle');
    await until(() => expect(childTitles()).toEqual([
      'Wiki item 1', 'Wiki item 2', 'Wiki item 3', 'Wiki item 4', 'Wiki item 5', 'Wiki item 6', 'Wiki item 7',
      'Wiki item 8',
    ]));

    // Select the 8th row and press ⌘D: advances to the 9th row sliding into slot 8 inside Wiki.
    await click(mounted().querySelectorAll('.session-folder-preview .session-row')[7], 'Wiki item 8');
    await until(() => expect(location).toBe(`/sessions/${folderRowsList[7].id}`));
    await pressCmdD();
    await until(() => expect(apiModule.completeSession).toHaveBeenCalledWith(folderRowsList[7].id));
    await until(() => expect(location).toBe(`/sessions/${folderRowsList[8].id}`));
    expect(mounted().querySelector('.session-folder-title')).toBeNull();
  });

  it('keeps a row’s More actions menu open inside an expanded folder and completes it with ⌘D', async () => {
    await mountOnLoose();
    await click(toggle('Release'), 'the Release triangle');
    await until(() => expect(childTitles()).toEqual(['Release notes', 'Tag the build']));

    const firstRow = mounted().querySelectorAll<HTMLElement>('.session-folder-preview .session-row')[0];
    await click(firstRow.querySelector('button[aria-label="More actions"]'), 'Release notes More actions');
    await until(() => expect(menuItem('Complete')).toBeTruthy());

    await pressCmdD();
    await until(() => expect(apiModule.completeSession).toHaveBeenCalledWith(NOTES.id));
    // Loose one was open on the right, so completing a non-open folder row leaves Loose one open.
    expect(location).toBe(`/sessions/${LOOSE.id}`);
  });

  it.each(['selected coordinator', 'open menu'] as const)('completes a DONE project inside an expanded folder with ⌘D from its %s', async (from) => {
    const PROJECT_ID = pid(970);
    const membership = { projectId: PROJECT_ID, projectTitle: 'Ship it', projectStatus: 'DONE' };
    const coordinator = row(971, 'Ship it', {
      folderId: RELEASE.id,
      lastTurnAt: '2026-10-03T07:30:00Z',
      projectId: PROJECT_ID,
      projectTitle: 'Ship it',
      projectMembership: { ...membership, role: 'COORDINATOR' },
    });
    const member = row(972, 'Ship it task', {
      folderId: RELEASE.id,
      lastTurnAt: '2026-10-03T07:20:00Z',
      projectMembership: { ...membership, role: 'TASK' },
    });
    rows = [LOOSE, coordinator, member, BUILD, CURSOR];
    await mountOnLoose();
    await click(toggle('Release'), 'the Release triangle');
    await until(() => expect(childTitles()).toEqual(['Tag the build', 'Ship it']));

    const projectRow = mounted().querySelectorAll<HTMLElement>('.session-folder-preview .session-row')[1];
    if (from === 'open menu') {
      await click(projectRow.querySelector('button[aria-label="Project actions"]'), 'the project row menu button');
      await until(() => expect(menuItem('Complete')).toBeTruthy());
    } else {
      await click(projectRow, 'the project row');
      await until(() => expect(location).toContain(`/sessions/${coordinator.id}`));
    }
    await pressCmdD();
    await until(() => expect(apiModule.completeProjectSessions).toHaveBeenCalledWith(PROJECT_ID));
    expect(apiModule.completeSession).not.toHaveBeenCalled();
    await until(() => expect(childTitles()).toEqual(['Tag the build']));
    await until(() => expect(location).toBe(`/sessions/${from === 'open menu' ? LOOSE.id : BUILD.id}`));
  });

  it('marks a project in an expanded folder whose member waits on you, as the folder’s page does', async () => {
    const membership = (role: string) => ({
      projectId: pid(970), projectTitle: 'DingTalk bot integration', projectStatus: 'OPEN', role,
    });
    const coordinator = row(971, 'DingTalk bot integration', {
      folderId: RELEASE.id, projectId: pid(970), projectMembership: membership('COORDINATOR'),
    });
    const member = row(972, 'S3', {
      projectId: pid(970), pendingApprovals: 1, projectMembership: membership('WORKER'),
    });
    rows = [LOOSE, coordinator, member, CURSOR];
    // As the server: a project is placed only when the read names it.
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(((path: string, ...rest: unknown[]) => {
      if (!path.startsWith('/sessions/project-placement?')) return (base as (...args: unknown[]) => unknown)(path, ...rest);
      const asked = new URLSearchParams(path.split('?')[1]).get('projectIds')!.split(',');
      return Promise.resolve({ projects: asked.includes(pid(970))
        ? [{ projectId: pid(970), coordinator, waiting: [member], sessionCount: 2 }] : [] });
    }) as unknown as typeof apiModule.api);

    await mountOnLoose();
    await click(toggle('Release'), 'the Release triangle');
    await until(() => expect(childTitles()).toEqual(['DingTalk bot integration']));
    await until(() => expect(
      mounted().querySelector('.session-folder-preview .session-row .session-project-status.needs-you'),
    ).toBeTruthy());
  });

  it('says what a project’s coordinator watches for in an expanded folder, as the folder’s page does', async () => {
    const coordinator = row(981, 'Release train', {
      folderId: RELEASE.id,
      lastAssistantText: 'Coordinator’s last reply',
      projectId: pid(980),
      projectMembership: { projectId: pid(980), projectTitle: 'Release train', projectStatus: 'OPEN', role: 'COORDINATOR' },
    });
    rows = [LOOSE, coordinator, CURSOR];
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(((path: string, ...rest: unknown[]) => {
      if (!path.startsWith('/watches')) return (base as (...args: unknown[]) => unknown)(path, ...rest);
      const now = new Date().toISOString();
      const later = new Date(Date.now() + 3_600_000).toISOString();
      return Promise.resolve([{
        id: pid(982), observerType: 'SESSION', observerSessionId: coordinator.id, predicateVersion: 1,
        predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'TASK_TERMINAL' }, mode: 'ONE_SHOT', action: 'RESUME_SESSION',
        state: 'ACTIVE', generation: 0, expiresAt: later, nextEvaluateAt: later, lastEvaluatedAt: now, idempotencyKey: null,
        createdAt: now, updatedAt: now, matches: [], expiryDeliveries: [],
        targets: [{ targetKind: 'TASK', targetResourceId: pid(983), state: 'OBSERVED', targetEpoch: 0, lastEvaluatedAt: now }],
      }]);
    }) as unknown as typeof apiModule.api);
    const line = () => [...mounted().querySelectorAll('.session-row')]
      .find((el) => el.querySelector('.session-title')?.textContent === 'Release train')?.querySelector('.session-preview')?.textContent;

    await mountOnLoose();
    await click(toggle('Release'), 'the Release triangle');
    await until(() => expect(line()).toMatch(/^Watching/));
    const inPlace = line();
    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release'));
    await until(() => expect(line()).toBe(inPlace));
  });

  it('keeps project row order and needs-you indicator stable while switching to another session in an expanded folder', async () => {
    const DEPLOY_PROJECT_ID = pid(960);
    const VM_PROJECT_ID = pid(961);
    const deployCoord = row(962, 'Orbit Cloud deploys', {
      folderId: RELEASE.id,
      listedAt: '2026-10-03T06:00:00Z',
      lastTurnAt: '2026-10-03T06:00:00Z',
      pendingApprovals: 1,
      waitingKind: 'START_REQUEST',
      projectId: DEPLOY_PROJECT_ID,
      projectTitle: 'Orbit Cloud deploys',
      projectMembership: {
        projectId: DEPLOY_PROJECT_ID,
        projectTitle: 'Orbit Cloud deploys',
        projectStatus: 'OPEN',
        role: 'COORDINATOR',
      },
    });
    const vmCoord = row(963, 'Cloud runner microVMs', {
      folderId: RELEASE.id,
      listedAt: '2026-10-03T07:00:00Z',
      lastTurnAt: '2026-10-03T07:00:00Z',
      pendingApprovals: 0,
      projectId: VM_PROJECT_ID,
      projectTitle: 'Cloud runner microVMs',
      projectMembership: {
        projectId: VM_PROJECT_ID,
        projectTitle: 'Cloud runner microVMs',
        projectStatus: 'OPEN',
        role: 'COORDINATOR',
      },
    });
    const plainChild = row(964, 'FUSE notes', {
      folderId: RELEASE.id,
      listedAt: '2026-10-02T06:00:00Z',
      lastTurnAt: '2026-10-02T06:00:00Z',
    });
    rows = [LOOSE, deployCoord, vmCoord, plainChild, CURSOR];
    await mountOnLoose();
    await click(toggle('Release'), 'the Release triangle');
    await until(() => expect(childTitles()).toEqual(['Orbit Cloud deploys', 'Cloud runner microVMs', 'FUSE notes']));

    // Hold GET /sessions/:id pending for the clicked folder row so the intermediate render while
    // detailForSelected is null stays observable (selectedFromList misses sessions inside folders).
    let releaseDetail!: (value: unknown) => void;
    const pendingDetail = new Promise((resolve) => {
      releaseDetail = resolve;
    });
    const baseGetSession = vi.mocked(apiModule.getSession).getMockImplementation()!;
    vi.mocked(apiModule.getSession).mockImplementation((id: string) =>
      id === plainChild.id ? (pendingDetail as Promise<never>) : baseGetSession(id),
    );

    await click(mounted().querySelectorAll('.session-folder-preview .session-row')[2], 'FUSE notes');
    await until(() => expect(location).toBe(`/sessions/${plainChild.id}`));
    expect(childTitles()).toEqual(['Orbit Cloud deploys', 'Cloud runner microVMs', 'FUSE notes']);
    expect(
      mounted().querySelector('.session-folder-preview .session-row .session-project-status.needs-you'),
    ).toBeTruthy();

    releaseDetail(plainChild);
    await settle();
    expect(childTitles()).toEqual(['Orbit Cloud deploys', 'Cloud runner microVMs', 'FUSE notes']);
  });
});

describe('scoping a folder’s page', { timeout: 60_000 }, () => {
  it('lays its head out as the workspace’s list does, and scopes without New Folder…', async () => {
    await mountOnLoose();
    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release'));

    const head = mounted().querySelector('.session-folder-head')!;
    const searchRow = mounted().querySelector('.session-search-row')!;
    expect(head.querySelector('button.session-new')?.textContent).toContain('New session');
    expect(mounted().querySelectorAll('.session-new')).toHaveLength(1);
    expect(searchRow.querySelector('.session-scope-menu')?.textContent).toBe('Open');
    expect(head.querySelector('.session-kebab'), 'the head has no ⋯, as the workspace’s has none').toBeNull();
    expect(mounted().querySelector('.session-search')?.textContent).toContain('Search in Release');

    await click(searchRow.querySelector('.session-scope-menu'), 'the scope menu');
    await until(() => expect(menuItem('Completed')).toBeTruthy());
    expect(menuItem('New Folder…'), 'no folder is made inside a folder').toBeUndefined();
    expect(menuItem('Delete Folder…'), 'the folder’s own actions are in this menu').toBeTruthy();
    await click(menuItem('Rename…'), 'Rename…');
    await until(() => expect(head.querySelector<HTMLInputElement>('.folder-name-input')?.value).toBe('Release'));
  });

  it('narrows the folder by a tag, and Back gives the list its folders again without it', async () => {
    await mountOnLoose();
    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(sessionTitles()).toEqual(['Release notes', 'Tag the build']));

    await filterByTag('frontend');
    // Still the folder's page, narrowed to its tagged session.
    await until(() => expect(sessionTitles()).toEqual(['Release notes']));
    expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release');
    expect(location).toBe(`/sessions/${LOOSE.id}`);
    const chip = mounted().querySelector('.session-tag-chip');
    expect(chip?.textContent).toContain('frontend');

    // The chip clears the filter in one click.
    await click(chip, 'the tag chip');
    await until(() => expect(sessionTitles()).toEqual(['Release notes', 'Tag the build']));
    expect(mounted().querySelector('.session-tag-chip')).toBeNull();

    // Filtered again, then Back: the tag was the page's, so the list has its folders.
    await filterByTag('frontend');
    await until(() => expect(sessionTitles()).toEqual(['Release notes']));
    await click(mounted().querySelector('.session-folder-back'), 'the back button');
    await until(() => expect(folderNames()).toEqual(['Release', 'Wiki']));
    expect(sessionTitles()).toEqual(['Loose one']);
    expect(mounted().querySelector('.session-scope-menu')?.classList.contains('on')).toBe(false);
  });

  it('says what narrowed the page when nothing is left, and clears it from there', async () => {
    await mountOnLoose();
    await click(folderRow('Wiki'), 'the Wiki folder row');
    await until(() => expect(sessionTitles()).toEqual(['Wiki cursor']));

    await filterByTag('frontend');
    await until(() => expect(mounted().querySelector('.chat-note')?.textContent)
      .toContain('No sessions with “frontend” in this folder.'));
    await click(mounted().querySelector('.chat-note-action'), 'Clear filter');
    await until(() => expect(sessionTitles()).toEqual(['Wiki cursor']));
  });

  it('switches to Completed on the page, and Trash leaves it', async () => {
    await mount(`/workspaces/${WORKSPACE_ID}?folder=${RELEASE.id}`, () =>
      expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release'));

    await click(mounted().querySelector('.session-scope-menu'), 'the scope menu');
    await until(() => expect(menuItem('Completed')).toBeTruthy());
    await click(menuItem('Completed'), 'Completed');
    await until(() => expect(mounted().querySelector('.session-scope-menu')?.textContent).toBe('Completed'));
    expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release');
    expect(location).toBe(`/workspaces/${WORKSPACE_ID}?folder=${RELEASE.id}`);
    await until(() => expect(mounted().querySelector('.chat-note')?.textContent)
      .toContain('No completed sessions in this folder.'));

    await click(mounted().querySelector('.session-scope-menu'), 'the scope menu');
    await until(() => expect(menuItem('Trash')).toBeTruthy());
    await click(menuItem('Trash'), 'Trash');
    await until(() => expect(location).toBe(`/workspaces/${WORKSPACE_ID}`));
    expect(mounted().querySelector('.session-folder-title')).toBeNull();
    expect(mounted().querySelector('.session-scope-menu')?.textContent).toBe('Trash');
  });
});

describe('managing folders', { timeout: 60_000 }, () => {
  it('names a new folder in place from New Folder… in the list’s menu', async () => {
    await mountOnLoose();

    await click(mounted().querySelector('.session-scope-menu'), 'the Open ▾ menu');
    await until(() => expect(menuItem('New Folder…')).toBeTruthy());
    await click(menuItem('New Folder…'), 'New Folder…');
    const field = await nameField();
    expect(document.activeElement).toBe(field);
    await type(field, '  Design review ');
    await press(field, 'Enter');

    expect(apiModule.createSessionFolder).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, name: 'Design review' });
    await until(() => expect(folderNames()).toEqual(['Design review', 'Release', 'Wiki']));
    expect(mounted().querySelector('.session-folder-row.editing')).toBeNull();
  });

  it('says a name the workspace already has under the field, and Esc closes it', async () => {
    vi.mocked(apiModule.createSessionFolder).mockRejectedValue(
      new ApiError('a folder with that name already exists in this workspace', 409),
    );
    await mountOnLoose();
    await click(mounted().querySelector('.session-scope-menu'), 'the Open ▾ menu');
    await until(() => expect(menuItem('New Folder…')).toBeTruthy());
    await click(menuItem('New Folder…'), 'New Folder…');
    const field = await nameField();
    await type(field, 'Release');
    await press(field, 'Enter');

    await until(() =>
      expect(mounted().querySelector('.session-folder-row.editing .session-folder-error')?.textContent).toBe(
        'There’s already a folder named “Release” in orbit. Choose another name.',
      ),
    );
    await press(field, 'Escape');
    expect(mounted().querySelector('.session-folder-row.editing')).toBeNull();
    expect(apiModule.createSessionFolder).toHaveBeenCalledTimes(1);
  });

  it('renames a folder from its row’s ⋯', async () => {
    await mountOnLoose();
    await click(folderRow('Release').querySelector('.session-folder-more'), 'the Release ⋯');
    await until(() => expect(menuItem('Rename…')).toBeTruthy());
    await click(menuItem('Rename…'), 'Rename…');

    const field = await nameField();
    expect(field.value).toBe('Release');
    expect(document.activeElement).toBe(field);
    await type(field, 'Release 1.0');
    await press(field, 'Enter');

    expect(apiModule.renameSessionFolder).toHaveBeenCalledWith(RELEASE.id, 'Release 1.0');
    expect(apiModule.renameSessionFolder).toHaveBeenCalledTimes(1);
    await until(() => expect(folderNames()).toEqual(['Release 1.0', 'Wiki']));
  });

  it('deletes only the folder after asking, in the iOS words', async () => {
    await mountOnLoose();
    await click(folderRow('Release').querySelector('.session-folder-more'), 'the Release ⋯');
    await until(() => expect(menuItem('Delete Folder…')).toBeTruthy());
    await click(menuItem('Delete Folder…'), 'Delete Folder…');

    await until(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    const confirm = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    // Named by its title, described by its sentence.
    expect(document.getElementById(confirm.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Delete “Release”?');
    expect(document.getElementById(confirm.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Its sessions move back to the list. No session is deleted.',
    );
    const remove = [...confirm.querySelectorAll<HTMLElement>('button')].find((button) => button.textContent === 'Delete');
    expect(remove?.classList.contains('orbit-button-danger')).toBe(true);
    await click(remove, 'Delete');

    expect(apiModule.deleteSessionFolder).toHaveBeenCalledWith(RELEASE.id);
    await until(() => expect(folderNames()).toEqual(['Wiki']));
    expect(sessionTitles()).toEqual(expect.arrayContaining(['Loose one', 'Release notes', 'Tag the build']));
  });
});

describe('Move', { timeout: 60_000 }, () => {
  it('files a row in a folder at once from its More actions menu', async () => {
    await mountOnLoose();
    await click(listRow('Loose one').querySelector('button[aria-label="More actions"]'), 'the row’s More actions');
    await until(() => expect(menuItem('Move…')).toBeTruthy());
    await click(menuItem('Move…'), 'the row’s Move…');
    await until(() => expect(option('Wiki')).toBeTruthy());

    expect(dialog()!.querySelector('.move-dialog-sub')?.textContent).toBe('Loose one');
    expect(dialog()!.querySelector('.move-dialog-group')?.textContent).toBe('Folder in orbit');
    expect(option('No Folder')!.getAttribute('aria-pressed')).toBe('true');
    await until(() => expect(option('Release')!.querySelector('.move-dialog-count')?.textContent).toBe('2'));

    await click(option('Wiki'), 'the Wiki folder');
    expect(apiModule.moveSession).toHaveBeenCalledWith(LOOSE.id, { folderId: WIKI.id });
    await until(() => expect(document.body.textContent).toContain('Moved to “Wiki”'));
    await until(() => expect(sessionTitles()).not.toContain('Loose one'));
  });

  it('moves the open idle session to another workspace in one request, after saying what stays behind', async () => {
    await mountOnLoose();
    await click(mounted().querySelector('.workspace-header button[aria-label="More actions"]'), 'the header ⋯');
    await until(() => expect(menuItem('Move…')).toBeTruthy());
    await click(menuItem('Move…'), 'Move…');
    await until(() => expect(option('wikova-develop')).toBeTruthy());

    // The server's answer, as it is: an open row, and a greyed one with its reason.
    expect(option('wikova-develop')!.querySelector('small')?.textContent).toBe('Codex · wikova');
    expect(option('HPC')!.disabled).toBe(true);
    expect(option('HPC')!.querySelector('small')?.textContent).toBe('Update HPC to move sessions here');

    await click(option('wikova-develop'), 'wikova-develop');
    expect(dialog()!.querySelector('.move-dialog-group')?.textContent).toBe('Folder in wikova-develop');
    expect(dialog()!.querySelector('.move-dialog-foot')?.textContent).toBe(
      'Same runner (wikova). The conversation carries over as it is. The agent works in /srv/wikova-develop from your next message.',
    );
    await click(option('Bugs'), 'the Bugs folder');

    // The question stacks on the Move dialog: an alert dialog, named by its title.
    const question = () =>
      [...document.querySelectorAll<HTMLElement>('[role="alertdialog"]')].find(
        (el) => document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent === 'Move to wikova-develop?',
      );
    await until(() => expect(question()).toBeTruthy());
    const confirm = question()!;
    expect([...confirm.querySelectorAll('.move-confirm-body p')].map((p) => p.textContent)).toEqual([
      'The conversation moves with it. Your next message continues it in wikova-develop.',
      '3 changed files aren’t merged into main yet. They stay on branch orbit/review-import-3fa21c in orbit.',
    ]);
    const ok = [...confirm.querySelectorAll<HTMLElement>('button')].find((button) => button.textContent === 'Move')!;
    expect(ok.classList.contains('orbit-button-primary')).toBe(true);
    await click(ok, 'Move');

    // Still held (needsEnd): the server lets it go before it moves it. The client sends the move alone, and never
    // says the session is ending.
    await until(() => expect(apiModule.moveSession).toHaveBeenCalled());
    expect(apiModule.endSession).not.toHaveBeenCalled();
    expect(apiModule.moveSession).toHaveBeenCalledWith(LOOSE.id, {
      folderId: pid(931),
      workspaceId: OTHER_WORKSPACE_ID,
    });
    expect(document.body.textContent).not.toMatch(/Ending|End and Move/);
    await until(() => expect(document.body.textContent).toContain('Moved to wikova-develop'));
  });
});

// jsdom has no DragEvent or DataTransfer: a plain event of the drag's type carries a stand-in, which
// React's drag handlers read as they would the browser's.
const transfer = (types: string[] = []) => {
  const data = new Map<string, string>(types.map((t) => [t, ''] as const));
  return {
    get types() { return [...data.keys()]; },
    setData(type: string, value: string) { data.set(type, value); },
    getData(type: string) { return data.get(type) ?? ''; },
    effectAllowed: 'all',
    dropEffect: 'none',
    files: [] as File[],
  };
};
type Transfer = ReturnType<typeof transfer>;
async function drag(type: string, target: Element, dataTransfer: Transfer, clientY = 0): Promise<boolean> {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  Object.defineProperty(event, 'clientY', { value: clientY });
  Object.defineProperty(event, 'relatedTarget', { value: null });
  await act(async () => {
    target.dispatchEvent(event);
  });
  // Taken: the target called preventDefault, which is how a page accepts a drag.
  return event.defaultPrevented;
}
async function pointer(
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  target: EventTarget,
  { clientX = 100, clientY = 100, button = 0, buttons = type === 'pointerup' ? 0 : 1, pointerId = 1, pointerType = 'mouse' } = {},
): Promise<void> {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button, buttons, clientX, clientY });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  await act(async () => {
    target.dispatchEvent(event);
  });
}
async function startPointerDrag(row: Element, { clientX = 100, clientY = 100 } = {}): Promise<void> {
  await pointer('pointerdown', row, { clientX, clientY });
  await pointer('pointermove', row, { clientX: clientX + 12, clientY: clientY + 12 });
}
const folderHead = (): HTMLElement => mounted().querySelector<HTMLElement>('.session-folder-head')!;

describe('dragging a row onto a folder', { timeout: 60_000 }, () => {
  it('files the row in the folder it is dropped on, with Move…’s request and toast', async () => {
    await mountOnLoose();
    const loose = listRow('Loose one');
    expect(loose.getAttribute('data-session-draggable')).toBe('true');

    await startPointerDrag(loose);
    expect(document.querySelector('.session-drag-card.floating')?.textContent).toBe('Loose one');
    await pointer('pointermove', folderRow('Wiki'), { clientX: 120, clientY: 140 });
    // Only the folder under the pointer lights up.
    expect(folderRow('Wiki').classList.contains('drop-target')).toBe(true);
    expect(folderRow('Release').classList.contains('drop-target')).toBe(false);
    await pointer('pointerup', folderRow('Wiki'), { clientX: 120, clientY: 140 });
    await settle();

    expect(apiModule.moveSession).toHaveBeenCalledTimes(1);
    expect(apiModule.moveSession).toHaveBeenCalledWith(LOOSE.id, { folderId: WIKI.id });
    await until(() => expect(document.body.textContent).toContain('Moved to “Wiki”'));
    await until(() => expect(sessionTitles()).not.toContain('Loose one'));
    expect(folderRows().some((r) => r.classList.contains('drop-target'))).toBe(false);
    expect(document.querySelector('.session-drag-card.floating')).toBeNull();
  });

  it('moves a session dragged from an expanded folder directly onto another folder and releases cleanly', async () => {
    await mountOnLoose();
    await click(folderRow('Release').querySelector('.session-folder-toggle'), 'the Release triangle');
    await until(() => expect(mounted().querySelector('.session-folder-preview .session-row')).toBeTruthy());
    const inRelease = [...mounted().querySelectorAll<HTMLElement>('.session-folder-preview .session-row')]
      .find((el) => el.querySelector('.session-title')?.textContent === 'Release notes')!;
    expect(inRelease.getAttribute('data-session-draggable')).toBe('true');

    await startPointerDrag(inRelease);
    expect(document.querySelector('.session-drag-card.floating')?.textContent).toBe('Release notes');
    // Hovering its own folder does not light it up; hovering Wiki does.
    await pointer('pointermove', folderRow('Release'), { clientX: 120, clientY: 80 });
    expect(folderRow('Release').classList.contains('drop-target')).toBe(false);
    await pointer('pointermove', folderRow('Wiki'), { clientX: 120, clientY: 220 });
    expect(folderRow('Wiki').classList.contains('drop-target')).toBe(true);

    await pointer('pointerup', folderRow('Wiki'), { clientX: 120, clientY: 220 });
    await settle();

    expect(apiModule.moveSession).toHaveBeenCalledTimes(1);
    expect(apiModule.moveSession).toHaveBeenCalledWith(NOTES.id, { folderId: WIKI.id });
    await until(() => expect(document.body.textContent).toContain('Moved to “Wiki”'));
    expect(folderRow('Wiki').classList.contains('drop-target')).toBe(false);
    expect(document.querySelector('.session-drag-card.floating')).toBeNull();
    expect(mounted().querySelector('.session-col-list')?.classList.contains('dragging-session')).toBe(false);
  });

  it('clears drag state on Escape, window blur, or pointermove after release outside the window', async () => {
    await mountOnLoose();
    const loose = listRow('Loose one');

    // Escape cancels the active drag.
    await startPointerDrag(loose);
    await pointer('pointermove', folderRow('Wiki'), { clientX: 120, clientY: 140 });
    expect(folderRow('Wiki').classList.contains('drop-target')).toBe(true);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(folderRow('Wiki').classList.contains('drop-target')).toBe(false);
    expect(document.querySelector('.session-drag-card.floating')).toBeNull();

    // Pointer moving back with buttons === 0 (released outside window) cancels cleanly.
    await startPointerDrag(loose);
    await pointer('pointermove', folderRow('Wiki'), { clientX: 120, clientY: 140 });
    expect(folderRow('Wiki').classList.contains('drop-target')).toBe(true);
    await pointer('pointermove', folderRow('Wiki'), { clientX: 125, clientY: 145, buttons: 0 });
    expect(folderRow('Wiki').classList.contains('drop-target')).toBe(false);
    expect(document.querySelector('.session-drag-card.floating')).toBeNull();
    expect(apiModule.moveSession).not.toHaveBeenCalled();
  });

  it('takes a row out of the open folder when it is dropped on the page’s head', async () => {
    await mountOnLoose();
    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(sessionTitles()).toEqual(['Release notes', 'Tag the build']));

    await startPointerDrag(listRow('Release notes'));
    // The back control is part of the head, and takes the drop as the title does.
    await pointer('pointermove', mounted().querySelector('.session-folder-back')!, { clientX: 40, clientY: 20 });
    expect(folderHead().classList.contains('drop-target')).toBe(true);
    await pointer('pointerup', mounted().querySelector('.session-folder-back')!, { clientX: 40, clientY: 20 });
    await settle();

    expect(apiModule.moveSession).toHaveBeenCalledWith(NOTES.id, { folderId: null });
    await until(() => expect(document.body.textContent).toContain('Moved out of “Release”'));
    await until(() => expect(sessionTitles()).toEqual(['Tag the build']));
    // The drop is not a press of Back: the page stays.
    expect(mounted().querySelector('.session-folder-title')?.textContent).toBe('Release');
  });

  it('dragging one of the picked rows files them all, with one toast', async () => {
    await mountOnLoose();
    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(sessionTitles()).toEqual(['Release notes', 'Tag the build']));
    for (const title of ['Release notes', 'Tag the build']) {
      await act(async () => { listRow(title).dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })); });
    }
    await until(() => expect(mounted().querySelectorAll('.session-row.picked').length).toBe(2));

    await startPointerDrag(listRow('Tag the build'));
    expect(document.querySelector('.session-drag-card.floating')?.textContent).toBe('2 sessions');
    await pointer('pointermove', mounted().querySelector('.session-folder-back')!, { clientX: 40, clientY: 20 });
    await pointer('pointerup', mounted().querySelector('.session-folder-back')!, { clientX: 40, clientY: 20 });
    await settle();

    expect(apiModule.moveSession).toHaveBeenCalledTimes(2);
    expect(apiModule.moveSession).toHaveBeenCalledWith(NOTES.id, { folderId: null });
    expect(apiModule.moveSession).toHaveBeenCalledWith(BUILD.id, { folderId: null });
    await until(() => expect(document.body.textContent).toContain('2 sessions moved out of their folders'));
    expect(document.body.textContent).not.toContain('Moved out of “Release”');
  });

  it('picks up a project’s row by its coordinator and files it with Move…’s request', async () => {
    rows = [
      LOOSE,
      row(925, 'Coordinates a project', { projectMembership: { projectId: pid(960), role: 'COORDINATOR' } }),
      row(926, 'A task of a project', { projectMembership: { projectId: pid(960), role: 'TASK' } }),
    ];
    await mount(`/sessions/${LOOSE.id}`, () =>
      expect(mounted().querySelector('.session-project-row'), 'the project row').toBeTruthy());
    const project = mounted().querySelector('.session-project-row')!;
    expect(project.getAttribute('data-session-draggable')).toBe('true');
    expect(listRow('Loose one').getAttribute('data-session-draggable')).toBe('true');
    // The project's member is not a row of its own: only the loose session and the project row.
    expect(mounted().querySelectorAll('.session-row[data-session-draggable]')).toHaveLength(2);

    await startPointerDrag(project);
    await pointer('pointermove', folderRow('Wiki'), { clientX: 120, clientY: 140 });
    expect(folderRow('Wiki').classList.contains('drop-target')).toBe(true);
    await pointer('pointerup', folderRow('Wiki'), { clientX: 120, clientY: 140 });
    await settle();
    expect(apiModule.moveSession).toHaveBeenCalledTimes(1);
    expect(apiModule.moveSession).toHaveBeenCalledWith(pid(925), { folderId: WIKI.id });
    await until(() => expect(document.body.textContent).toContain('Moved to “Wiki”'));
  });

  it('drags a pinned project row and a pinned plain session as it does an unpinned one', async () => {
    rows = [
      row(927, 'Pinned loose', { pinnedAt: '2026-11-01T00:00:00Z' }),
      row(925, 'Coordinates a project', { pinnedAt: '2026-11-01T00:00:00Z', projectMembership: { projectId: pid(960), role: 'COORDINATOR' } }),
      row(926, 'A task of a project', { projectMembership: { projectId: pid(960), role: 'TASK' } }),
    ];
    await mount(`/sessions/${uuid(927)}`, () =>
      expect(mounted().querySelector('.session-project-row'), 'the project row').toBeTruthy());
    expect(mounted().querySelector('.session-project-row')!.getAttribute('data-session-draggable')).toBe('true');
    expect(listRow('Pinned loose').getAttribute('data-session-draggable')).toBe('true');
  });

  it('takes a project row out of the open folder when it is dropped on the page’s head', async () => {
    rows = [
      LOOSE,
      row(925, 'Coordinates a project', { folderId: RELEASE.id, projectMembership: { projectId: pid(960), role: 'COORDINATOR' } }),
      row(926, 'A task of a project', { folderId: RELEASE.id, projectMembership: { projectId: pid(960), role: 'TASK' } }),
    ];
    await mount(`/sessions/${LOOSE.id}`, () => expect(folderRow('Release')).toBeTruthy());
    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(mounted().querySelector('.session-project-row'), 'the project row').toBeTruthy());
    const project = mounted().querySelector('.session-project-row')!;
    expect(project.getAttribute('data-session-draggable')).toBe('true');

    await startPointerDrag(project);
    await pointer('pointermove', mounted().querySelector('.session-folder-back')!, { clientX: 40, clientY: 20 });
    expect(folderHead().classList.contains('drop-target')).toBe(true);
    await pointer('pointerup', mounted().querySelector('.session-folder-back')!, { clientX: 40, clientY: 20 });
    await settle();
    expect(apiModule.moveSession).toHaveBeenCalledWith(pid(925), { folderId: null });
    await until(() => expect(document.body.textContent).toContain('Moved out of “Release”'));
  });

  it('draws rows draggable on a list with no folders: the sidebar’s other workspaces take them', async () => {
    folders = [ELSEWHERE];
    await mount(`/sessions/${LOOSE.id}`, () => expect(sessionTitles()).toHaveLength(4));
    expect(listRow('Loose one').getAttribute('data-session-draggable')).toBe('true');
  });

  it('scrolls the list while the drag is held near its bottom edge', async () => {
    await mountOnLoose();
    const list = mounted().querySelector<HTMLElement>('.session-col-list')!;
    let scrollTop = 0;
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v; } });
    Object.defineProperty(list, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 0, bottom: 400, left: 0, right: 300, width: 300, height: 400, x: 0, y: 0, toJSON: () => ({}) }),
    });
    const loose = listRow('Loose one');
    await startPointerDrag(loose, { clientX: 100, clientY: 100 });
    await pointer('pointermove', loose, { clientX: 100, clientY: 395 });
    await until(() => expect(scrollTop).toBeGreaterThan(0));
    const scrolled = scrollTop;
    // Away from the edges it holds still, and once the drag ends it stops.
    await pointer('pointermove', loose, { clientX: 100, clientY: 200 });
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(scrollTop - scrolled).toBeLessThanOrEqual(16);
    await pointer('pointerup', loose, { clientX: 100, clientY: 200 });
  });

  it('leaves the session pane’s drop-to-upload to files', async () => {
    await mountOnLoose();
    const pane = mounted().querySelector('.workspace-view')!;
    // A dragged row uses pointer events, never Files: the pane never shows "Drop files to upload".
    await startPointerDrag(listRow('Loose one'));
    await pointer('pointermove', pane, { clientX: 500, clientY: 200 });
    expect(mounted().querySelector('.workspace-dropzone')).toBeNull();
    await pointer('pointerup', pane, { clientX: 500, clientY: 200 });
    // Files still are.
    const files = transfer(['Files']);
    expect(await drag('dragenter', pane, files)).toBe(true);
    await until(() => expect(mounted().querySelector('.workspace-dropzone')?.textContent).toContain('Drop files to upload'));
    expect(apiModule.moveSession).not.toHaveBeenCalled();
  });
});

describe('a folder across a workspace switch', { timeout: 60_000 }, () => {
  const ELSEWHERE_ROW = row(925, 'Elsewhere notes', {
    workspaceId: OTHER_WORKSPACE_ID,
    workspace: { id: OTHER_WORKSPACE_ID, name: 'wikova-develop' },
    folderId: ELSEWHERE.id,
  });
  const workspaceRow = (name: string): HTMLElement => {
    const found = [...mounted().querySelectorAll<HTMLElement>('.tp-item')].find(
      (el) => el.querySelector('.tp-workspace-name')?.textContent === name,
    );
    if (!found) throw new Error(`no sidebar row ${name}`);
    return found;
  };
  const folderTitle = (): string | null => mounted().querySelector('.session-folder-title')?.textContent ?? null;

  beforeEach(() => {
    // Two workspaces on the one runner, for the sidebar to switch between, each listing its own
    // sessions as the server does.
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(((path: string, ...rest: unknown[]) => {
      if (path === '/workspaces') {
        return Promise.resolve([
          { id: WORKSPACE_ID, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', position: 0 },
          { id: OTHER_WORKSPACE_ID, name: 'wikova-develop', runnerId: RUNNER_ID, createdAt: '2026-01-02T00:00:00Z', position: 1 },
        ]);
      }
      if (path === '/runners') return Promise.resolve([RUNNER]);
      const reply = (served as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
      const workspaceId = path.startsWith('/sessions?') ? new URLSearchParams(path.split('?')[1]).get('workspaceId') : null;
      return workspaceId
        ? reply.then((list) => (list as Array<{ workspaceId: string }>).filter((s) => s.workspaceId === workspaceId))
        : reply;
    }) as never);
    rows = [...rows, ELSEWHERE_ROW];
    // What earlier cases left the console's memory on.
    rememberListFolder(WORKSPACE_ID, null);
    rememberListFolder(OTHER_WORKSPACE_ID, null);
  });

  it('comes back to the folder page each workspace was left on', async () => {
    await mount(`/sessions/${LOOSE.id}`, () => expect(folderNames()).toEqual(['Release', 'Wiki']), true);
    await click(folderRow('Release'), 'the Release folder row');
    await click(listRow('Release notes'), 'the Release notes row');
    await until(() => expect(location).toBe(`/sessions/${NOTES.id}`));

    await click(workspaceRow('wikova-develop'), 'the wikova-develop row');
    await until(() => expect(folderNames()).toEqual(['Elsewhere']));
    expect(folderTitle()).toBeNull();
    await click(folderRow('Elsewhere'), 'the Elsewhere folder row');
    await until(() => expect(folderTitle()).toBe('Elsewhere'));

    // Back in orbit: its folder's page, and the conversation the page was left on.
    await click(workspaceRow('orbit'), 'the orbit row');
    await until(() => expect(location).toBe(`/sessions/${NOTES.id}`));
    await until(() => expect(folderTitle()).toBe('Release'));
    expect(sessionTitles()).toEqual(['Release notes', 'Tag the build']);

    // And wikova-develop keeps its own.
    await click(workspaceRow('wikova-develop'), 'the wikova-develop row');
    await until(() => expect(location).toBe(`/sessions/${ELSEWHERE_ROW.id}`));
    await until(() => expect(folderTitle()).toBe('Elsewhere'));
    expect(sessionTitles()).toEqual(['Elsewhere notes']);
  });

  it('comes back to the list when the folder was left before the switch', async () => {
    await mount(`/sessions/${LOOSE.id}`, () => expect(folderNames()).toEqual(['Release', 'Wiki']), true);
    await click(folderRow('Release'), 'the Release folder row');
    await click(mounted().querySelector('.session-folder-back'), 'the back button');
    await until(() => expect(location).toBe(`/sessions/${LOOSE.id}`));

    await click(workspaceRow('wikova-develop'), 'the wikova-develop row');
    await until(() => expect(folderNames()).toEqual(['Elsewhere']));
    await click(workspaceRow('orbit'), 'the orbit row');
    await until(() => expect(location).toBe(`/sessions/${LOOSE.id}`));
    expect(folderTitle()).toBeNull();
    expect(folderNames()).toEqual(['Release', 'Wiki']);
  });

  /** Opens Wiki cursor from under its folder on orbit's list, then goes to the other workspace. */
  const leaveFromInsideWiki = async (): Promise<void> => {
    await mount(`/sessions/${LOOSE.id}`, () => expect(folderNames()).toEqual(['Release', 'Wiki']), true);
    await click(folderRow('Wiki').querySelector('.session-folder-toggle'), 'the Wiki triangle');
    await until(() => expect(sessionTitles()).toContain('Wiki cursor'));
    await click(listRow('Wiki cursor'), 'the Wiki cursor row');
    await until(() => expect(location).toBe(`/sessions/${CURSOR.id}`));
    await click(workspaceRow('wikova-develop'), 'the wikova-develop row');
    await until(() => expect(folderNames()).toEqual(['Elsewhere']));
  };

  it('comes back to the session it had open inside a folder on the list, with the list as it was', async () => {
    await leaveFromInsideWiki();
    await click(workspaceRow('orbit'), 'the orbit row');
    await until(() => expect(location).toBe(`/sessions/${CURSOR.id}`));
    await settle();
    // On the workspace's list, not taken to the folder's page. (This suite's storage keeps no open folder.)
    expect(folderTitle()).toBeNull();
    expect(folderNames()).toEqual(['Release', 'Wiki']);
  });

  it('opens the list’s first session when the one inside a folder was completed while away', async () => {
    await leaveFromInsideWiki();
    rows = rows.map((r) => (r.id === CURSOR.id ? { ...r, lifecycleState: 'COMPLETED' } : r));
    await act(async () => client!.invalidateQueries());
    await settle();
    await click(workspaceRow('orbit'), 'the orbit row');
    await until(() => expect(location).toBe(`/sessions/${LOOSE.id}`));
  });

  it('comes back to the list when the folder was deleted while away', async () => {
    await mount(`/sessions/${LOOSE.id}`, () => expect(folderNames()).toEqual(['Release', 'Wiki']), true);
    await click(folderRow('Release'), 'the Release folder row');
    await until(() => expect(folderTitle()).toBe('Release'));

    await click(workspaceRow('wikova-develop'), 'the wikova-develop row');
    await until(() => expect(folderNames()).toEqual(['Elsewhere']));
    // Deleted on another device: its sessions go back to the list.
    folders = folders.filter((f) => f.id !== RELEASE.id);
    rows = rows.map((r) => (r.folderId === RELEASE.id ? { ...r, folderId: null } : r));
    await act(async () => client!.invalidateQueries());
    await settle();

    await click(workspaceRow('orbit'), 'the orbit row');
    await until(() => expect(location).toBe(`/sessions/${LOOSE.id}`));
    expect(folderTitle()).toBeNull();
    await until(() => expect(folderNames()).toEqual(['Wiki']));
  });
});
