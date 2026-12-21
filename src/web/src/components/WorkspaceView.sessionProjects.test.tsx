// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { conversationProjectPage, setConversationProjectPage } from '../lib/conversationProjectPage';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as listingRules from '../../../apiserver/src/sessions/session-listing';
import { answerListing } from '../test/sessionListingAnswer';
import type { Runner } from './TasksSidePanel';
import { SessionSearch } from './SessionSearch';
import { hoverTooltip } from '../test/tooltipHover';

// Exercise the real list, its view/tag menu and the shell's search palette. Named API reads call
// api() within api.ts, so stub them separately from the query factories' api export.
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual, api: vi.fn(), getSessionEventPage: vi.fn(), getSession: vi.fn(),
    pinSession: vi.fn(), completeSession: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const apiModule = await import('../api');
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const uuid = (n: number) => `0195c0de-0000-7000-8000-${String(n).padStart(12, '0')}`;
const pid = (n: number) => encodeId(uuid(n));
const RUNNER_ID = uuid(801);
const WORKSPACE_ID = pid(802);
const PROJECT_ID = pid(803);
const OTHER_WORKSPACE_ID = pid(807);
const WORKSPACE = { id: WORKSPACE_ID, name: 'orbit' };
const TAG = { id: pid(804), name: 'Release', color: '#3b82f6' };
const FOLDER = { id: pid(805), workspaceId: WORKSPACE_ID, name: 'Project work' };
const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 0,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const membership = (role: string) => ({
  projectId: PROJECT_ID,
  projectTitle: 'Project Alpha',
  projectStatus: 'OPEN',
  role,
});
interface FixtureSession {
  id: string;
  title: string;
  lifecycleState: string;
  createdAt: string;
  lastTurnAt: string;
  listedAt?: string;
  folderId: string | null;
  projectMembership?: ReturnType<typeof membership>;
  [key: string]: unknown;
}
const row = (n: number, title: string, extra: Record<string, unknown> = {}): FixtureSession => ({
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
  lastTurnAt: '2026-10-03T08:00:00Z', listedAt: '2026-10-03T08:00:00Z',
  folderId: null,
  ...extra,
});
const LOOSE = row(811, 'Loose conversation', { lastAssistantText: 'A regular session preview' });
const COORDINATOR = row(812, 'Plan the release', {
  projectMembership: membership('COORDINATOR'),
  projectId: PROJECT_ID,
  projectTitle: 'Project Alpha',
  lastAssistantText: 'The release plan is ready',
  tags: [TAG],
});
const TASK = row(813, 'Build the package', {
  projectMembership: membership('TASK'),
  status: 'RUNNING',
  runState: 'RUNNING',
  lastToolUse: 'Bash',
  lastTurnAt: '2026-10-04T08:00:00Z', listedAt: '2026-10-04T08:00:00Z',
  tags: [TAG],
});
const project = (extra: Record<string, unknown> = {}) => ({
  id: PROJECT_ID,
  title: 'Project Alpha',
  status: 'OPEN',
  createdAt: '2026-10-01T09:00:00Z',
  lastActivityAt: '2026-10-04T08:00:00Z',
  buckets: { running: 1 },
  taskCounts: { done: 2, failed: 1, total: 5 },
  attention: { ownerItems: [], startRequest: null, coordinatorItems: null },
  coordinatorActivity: { working: false, lastTurnAt: COORDINATOR.lastTurnAt },
  ...extra,
});

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

let root: Root | null = null;
let client: QueryClient | null = null;
let container: HTMLDivElement | null = null;
let rows: Array<ReturnType<typeof row>> = [];
let remoteRows: Array<ReturnType<typeof row>> = [];
let projects: Array<ReturnType<typeof project>> = [];
let folders: Array<typeof FOLDER> = [];
let listCalls: string[] = [];
/** The router's own address. */
let address = '';
/** Where the console is: its address, and beside a conversation the project page the console keeps
 *  (lib/conversationProjectPage), spelled as a list's address spells it. A conversation's address names
 *  no project page itself (owner 2026-11-25); `address` is what a copied link holds. */
const shown = (): string => {
  const kept = conversationProjectPage();
  if (!kept || !/^\/sessions\/[^/?]+(?:\?|$)/.test(address)) return address;
  return `${address}${address.includes('?') ? '&' : '?'}project=${kept.project}${kept.completed ? '&view=completed' : ''}`;
};
let routerNavigate: NavigateFunction;

function LocationProbe() {
  const l = useLocation();
  routerNavigate = useNavigate();
  address = `${l.pathname}${l.search}`;
  return null;
}
const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};
const projectRows = (): HTMLElement[] => [...mounted().querySelectorAll<HTMLElement>('.session-project-row')];
// The session list's rows, not the project sessions column's beside the conversation.
const titles = (): string[] => [...(mounted().querySelector('.session-col:not(.session-project-column)') ?? mounted())
  .querySelectorAll('.session-row .session-title')].map((el) => el.textContent ?? '');
const projectRow = (): HTMLElement => {
  const found = projectRows()[0];
  if (!found) throw new Error('no project row');
  return found;
};
const preview = (): HTMLElement | null => projectRow().querySelector('.session-preview');
/** An ordinary session's row, by its title. */
const sessionRow = (title: string): HTMLElement => {
  const found = [...mounted().querySelectorAll<HTMLElement>('.session-row:not(.session-project-row)')]
    .find((el) => el.querySelector('.session-title')?.textContent === title);
  if (!found) throw new Error(`no session row ${title}`);
  return found;
};
const until = async (assertion: () => void): Promise<void> => {
  await act(async () => {
    await vi.waitFor(assertion, { timeout: 20_000, interval: 20 });
  });
};
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}
/** For a navigation the app starts on its own while the test waits: the router navigates in a transition,
 *  which React runs only once the act scope it was scheduled in closes, so `until`'s one long scope would
 *  never see it. This checks between short scopes instead. */
async function untilAt(path: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (shown() !== path && Date.now() < deadline) await settle();
  expect(shown()).toBe(path);
}
async function mount(
  ready: () => void = () => expect(projectRows()).toHaveLength(1),
  path = `/sessions/${LOOSE.id}`,
): Promise<void> {
  const nextClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  const nextContainer = document.createElement('div');
  const nextRoot = createRoot(nextContainer);
  root = nextRoot;
  client = nextClient;
  container = nextContainer;
  document.body.appendChild(nextContainer);
  await act(async () => {
    nextRoot.render(
      <QueryClientProvider client={nextClient}>
        <MemoryRouter initialEntries={[path]}>
          <WorkspaceView runner={RUNNER} />
          <SessionSearch />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await until(ready);
  await settle();
}
async function click(element: Element | null | undefined, what: string): Promise<void> {
  expect(element, `${what} is on screen`).toBeTruthy();
  await act(async () => element!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await settle();
}
/** The menus' plain items, open or on their way out (a row that opens a submenu is not one). Submenus use their
 *  own portal, outside their parent menu's element. */
const menuItem = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]:not([aria-haspopup])')].find(
    (el) => el.textContent?.trim().startsWith(label),
  );
/** A row that opens a submenu. */
const submenuRows = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"][aria-haspopup]')];
async function chooseView(label: string): Promise<void> {
  await click(mounted().querySelector('.session-scope-menu'), 'the view menu');
  await until(() => expect(menuItem(label)).toBeTruthy());
  await click(menuItem(label), label);
  if (['Open', 'Completed', 'Trash'].includes(label)) {
    await until(() => expect(mounted().querySelector('.session-scope-menu')?.textContent).toBe(label));
  }
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  rows = [LOOSE, COORDINATOR, TASK];
  remoteRows = [];
  projects = [project()];
  folders = [];
  listCalls = [];
  address = '';
  setConversationProjectPage(null);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.mocked(apiModule.getSessionEventPage).mockReset();
  vi.mocked(apiModule.getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
  vi.mocked(apiModule.getSession).mockReset();
  vi.mocked(apiModule.getSession).mockImplementation(async (id) => (rows.find((r) => r.id === id) ?? LOOSE) as never);
  vi.mocked(apiModule.pinSession).mockReset();
  vi.mocked(apiModule.pinSession).mockResolvedValue({} as never);
  vi.mocked(apiModule.completeSession).mockReset();
  vi.mocked(apiModule.completeSession).mockResolvedValue({} as never);
  vi.mocked(apiModule.api).mockReset();
  vi.mocked(apiModule.api).mockImplementation(((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (path === '/users/me') return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', preferences: {} });
    if (path === '/workspaces') return reply([{ ...WORKSPACE, runnerId: RUNNER_ID, lastProvider: 'claude', createdAt: '2026-01-01T00:00:00Z' }]);
    if (path === '/session-folders') return reply(folders);
    if (path === '/session-tags') return reply([TAG]);
    if (path === '/projects/sidebar') return reply(projects);
    if (path.startsWith('/sessions/search?')) return reply({
      q: '', contentSearched: false, total: rows.length,
      hits: rows.map((r) => ({ ...r, matchField: 'title', snippet: null })),
    });
    if (path.startsWith('/sessions?')) {
      listCalls.push(path);
      const params = new URLSearchParams(path.split('?')[1]);
      const lifecycle = params.get('view') === 'completed' ? 'COMPLETED' : params.get('view') === 'trash' ? 'TRASH' : 'OPEN';
      const inScope = params.has('workspaceId') ? rows : [...rows, ...remoteRows];
      return reply(inScope.filter((r) => r.lifecycleState === lifecycle &&
        (!params.has('projectId') || r.projectMembership?.projectId === params.get('projectId'))));
    }
    if (path.startsWith('/sessions/listing?')) {
      listCalls.push(path);
      return reply(answerListing(listingRules, [...rows, ...remoteRows], folders, path));
    }
    if (path.startsWith('/sessions/project-placement?')) {
      // What the server answers (SessionsService.projectPlacement), from every workspace's rows.
      listCalls.push(path);
      const params = new URLSearchParams(path.split('?')[1]);
      const lifecycle = params.get('view') === 'completed' ? 'COMPLETED' : 'OPEN';
      const all = [...rows, ...remoteRows];
      return reply({ projects: (params.get('projectIds') ?? '').split(',').filter(Boolean).map((projectId) => {
        const ofProject = all.filter((r) => r.projectMembership?.projectId === projectId);
        const coordinator = ofProject.find((r) => r.projectMembership?.role === 'COORDINATOR' && r.lifecycleState !== 'TRASH') ?? null;
        const inView = ofProject.filter((r) => r.lifecycleState === lifecycle);
        return {
          projectId,
          coordinator,
          waiting: inView.filter((r) => ((r as { pendingApprovals?: number }).pendingApprovals ?? 0) > 0),
          sessionCount: new Set([...inView.map((r) => r.id), ...(coordinator ? [coordinator.id] : [])]).size,
        };
      }) });
    }
    if (path.startsWith('/sessions/')) {
      if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply([]);
    }
    if (path.startsWith('/tasks/evidence-decisions/pending')) return reply({ decidingSessionId: null, count: 0, pending: [], waitingOnYou: [] });
    if (path.endsWith('/acceptance/criteria-decisions/pending')) return reply({
      projectId: PROJECT_ID, readAt: new Date().toISOString(), count: 0,
      oldestAgeSeconds: null, decidableCount: 0, pending: [], settled: [],
    });
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  }) as unknown as typeof apiModule.api);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(hover: hover)', media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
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

describe('project entry typography', () => {
  const fromRepo = (...candidates: string[]): string => {
    const found = candidates.map((each) => resolve(process.cwd(), each)).find(existsSync);
    if (!found) throw new Error(`none of ${candidates.join(', ')} exists from ${process.cwd()}`);
    return readFileSync(found, 'utf8');
  };

  it('uses the same title weight as ordinary session rows (owner 10-04)', () => {
    const css = fromRepo('src/index.css', 'src/web/src/index.css').replace(/\/\*[\s\S]*?\*\//gu, '');
    const overrides = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(([, selector, body]) =>
      /\.session-project-row\s+\.session-title\b/u.test(selector) && /\bfont-weight\s*:/u.test(body));
    expect(overrides, '项目条目标题与会话行同一字重（owner 10-04）').toHaveLength(0);
  });

  it('shows keyboard focus as the row tint, not a ring the list edge or the kebab fade would cut', () => {
    const css = fromRepo('src/index.css', 'src/web/src/index.css').replace(/\/\*[\s\S]*?\*\//gu, '');
    // Every session row's, a project's included: the project row is its coordinator's session row.
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].find(([, selector]) =>
      /^\.session-row:focus-visible\s*$/u.test(selector.trim()));
    expect(rule?.[2]).toMatch(/outline\s*:\s*none/u);
    expect(rule?.[2]).toMatch(/background\s*:\s*var\(--bg-hover\)/u);
    expect(rule?.[2]).toMatch(/--session-menu-surface\s*:\s*var\(--bg-hover\)/u);
    const folder = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].find(([, selector]) =>
      /^\.session-folder-row:focus-visible\s*$/u.test(selector.trim()));
    expect(folder?.[2], 'folder rows show focus the same way').toMatch(/outline\s*:\s*none/u);
    expect(folder?.[2]).toMatch(/background\s*:\s*var\(--bg-hover\)/u);
  });
});

describe('project entries in the session list', { timeout: 60_000 }, () => {
  it('merges Open members into one two-line session row with a project icon and progress', async () => {
    await mount();
    expect(titles()).toEqual(expect.arrayContaining(['Project Alpha', 'Loose conversation']));
    expect(titles()).toHaveLength(2);
    const entry = projectRow();
    const ordinary = mounted().querySelector<HTMLElement>('.session-row:not(.session-project-row)')!;
    for (const rendered of [entry, ordinary]) {
      expect(rendered.classList.contains('session-row')).toBe(true);
      expect(rendered.querySelectorAll('.session-main > .session-title-row')).toHaveLength(1);
      expect(rendered.querySelectorAll('.session-main > .session-sub')).toHaveLength(1);
    }
    expect(entry.querySelector('.session-project-icon svg')).not.toBeNull();
    const progress = entry.querySelector('.session-project-progress');
    expect(progress?.textContent).toContain('2/5');
    expect(await hoverTooltip(progress!)).toBe('2 sessions · 1 running');
    expect(entry.querySelector('.session-sub')?.firstElementChild).toBe(progress);
    expect(entry.querySelector('.coordinator-badge')).toBeNull();
    expect(entry.querySelector('.session-folder-needs')).toBeNull();
    expect(entry.querySelector('button[aria-label="Project actions"]')).not.toBeNull();
    const actions = [...entry.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? button.textContent);
    for (const answer of ['Confirm done', 'Chat about this', 'Approve', 'Reject', 'Start project']) {
      expect(actions).not.toContain(answer);
    }
    // Grouping reads the server's listing even in a workspace with no manual folders.
    expect(listCalls.some((p) => p.startsWith('/sessions/listing?') && p.includes(`workspaceId=${WORKSPACE_ID}`))).toBe(true);
  });

  it('merges Completed members and uses the Open coordinator without showing its session row', async () => {
    rows = [LOOSE, COORDINATOR, { ...TASK, lifecycleState: 'COMPLETED', status: 'SUCCEEDED', runState: 'SUCCEEDED' }];
    await mount();
    await chooseView('Completed');
    await until(() => expect(titles()).toEqual(['Project Alpha']));
    expect(projectRows()).toHaveLength(1);
    expect(preview()?.textContent).toBe('The release plan is ready');
    expect(projectRow().querySelector('.session-project-status')).toBeNull();
  });

  // Completed follows the rule Open does (owner 11-07): the coordinator, read through the project, runs in
  // another workspace, so the project has no row here and its member is a row of its own.
  it('reads a Completed coordinator in another workspace and lists the local Completed member as its own row', async () => {
    rows = [LOOSE, { ...TASK, lifecycleState: 'COMPLETED', status: 'SUCCEEDED', runState: 'SUCCEEDED' }];
    remoteRows = [{
      ...COORDINATOR,
      workspaceId: OTHER_WORKSPACE_ID,
      workspace: { id: OTHER_WORKSPACE_ID, name: 'other workspace' },
      lifecycleState: 'COMPLETED', status: 'ENDED', runState: 'ENDED',
      lastAssistantText: 'Completed coordinator summary',
    }];
    await mount(() => expect(titles()).toEqual(['Loose conversation']));
    await chooseView('Completed');
    await until(() => expect(titles()).toEqual(['Build the package']));
    expect(projectRows()).toHaveLength(0);
    const mark = sessionRow('Build the package').querySelector('.session-sub > .session-project-progress');
    expect(mark?.textContent).toBe('PA');
    expect(await hoverTooltip(mark!)).toBe('Project Alpha · 2/5 done · open its sessions');
    expect(listCalls.some((p) => p.startsWith('/sessions/project-placement?') && p.includes('view=completed') &&
      new URLSearchParams(p.split('?')[1]).get('projectIds') === PROJECT_ID)).toBe(true);
    expect(listCalls.some((p) => p.startsWith('/sessions?') && p.includes('view=completed') &&
      !p.includes('workspaceId=') && !p.includes('projectId='))).toBe(false);
  });

  it('keeps legacy server sessions flat when projectMembership is absent', async () => {
    rows = rows.map(({ projectMembership: _membership, ...s }) => s);
    await mount(() => expect(titles()).toHaveLength(3));
    expect(projectRows()).toHaveLength(0);
    expect(titles()).toEqual(expect.arrayContaining(['Plan the release', 'Build the package', 'Loose conversation']));
  });

  it('shows project status alone when the sidebar has no summary for the project', async () => {
    projects = [];
    rows = rows.map((s) => s.projectMembership ? { ...s, projectMembership: { ...s.projectMembership, projectStatus: 'DONE' } } : s);
    await mount();
    expect(projectRow().querySelector('.session-project-progress')?.textContent).toBe('DONE');
    expect(projectRow().querySelector('.session-project-progress-bar')).toBeNull();
  });

  // The tasks the coordinator started outside its project, and its waiting on a watch, sit on the project's title
  // line as on a session row (owner 2026-12-03, docs/mocks/project-row-created-tasks, option A).
  it('draws the coordinator\'s eye and created-tasks ring on the project row, and nothing when it has neither', async () => {
    rows = rows.map((s) => s.id === COORDINATOR.id ? {
      ...s, phase: 'RUNNING', released: false, waitingOn: 'WAKE',
      createdTasksActive: { running: 2, queued: 0, done: 0, failed: 0, total: 2 },
    } : s);
    await mount();
    const title = projectRow().querySelector('.session-title-row')!;
    const ring = title.querySelector('[data-icon="CREATED_TASKS"]');
    expect(ring?.textContent).toBe('0/2');
    expect(ring?.getAttribute('aria-label')).toBe('0 of 2 tasks done · 2 running');
    expect(title.querySelector('[data-icon="WILL_RESUME"]')).not.toBeNull();
    // Both before the time, where a session row draws them.
    expect(title.lastElementChild?.classList.contains('session-time')).toBe(true);
  });

  it('draws no ring on a project row whose coordinator started nothing outside the project', async () => {
    await mount();
    expect(projectRow().querySelector('[data-icon="CREATED_TASKS"]')).toBeNull();
    expect(projectRow().querySelector('[data-icon="WILL_RESUME"]')).toBeNull();
  });

  it('opens the coordinator with the project sessions column when the project entry is clicked', async () => {
    await mount();
    await click(projectRow(), 'the project entry');
    await until(() => expect(mounted().querySelector('.session-project-column')).not.toBeNull());
    expect(shown().split('?')[0]).toBe(`/sessions/${COORDINATOR.id}`);
    expect(new URLSearchParams(shown().split('?')[1]).get('project')).toBeTruthy();
    expect(mounted().querySelector('.session-project-page')).toBeNull();
    expect(projectRows()).toHaveLength(1);
  });

  it('a project’s row is picked as its coordinator, and the bar acts on it with the other picked rows', async () => {
    await mount();
    const loose = [...mounted().querySelectorAll<HTMLElement>('.session-row')].find((el) => el.textContent?.includes(LOOSE.title))!;
    await act(async () => { projectRow().dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })); });
    await act(async () => { loose.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })); });
    await until(() => expect(projectRow().classList.contains('picked')).toBe(true));
    expect(mounted().querySelector('.session-picked-bar')?.textContent).toContain('2 selected');
    expect(mounted().querySelector('.session-project-column')).toBeNull();
    const complete = [...mounted().querySelectorAll<HTMLElement>('.session-picked-bar button')].find((b) => b.textContent === 'Complete');
    await click(complete!, 'Complete on the bar');
    await until(() => expect(vi.mocked(apiModule.completeSession).mock.calls.map(([id]) => id).sort())
      .toEqual([COORDINATOR.id, LOOSE.id].sort()));
  });

  it('files all project members under the coordinator folder, including members filed elsewhere', async () => {
    const elsewhere = { ...FOLDER, id: pid(806), name: 'Other work' };
    folders = [FOLDER, elsewhere];
    rows = [LOOSE, { ...COORDINATOR, folderId: FOLDER.id }, { ...TASK, folderId: elsewhere.id }];
    await mount(() => expect(mounted().querySelectorAll('.session-folder-row')).toHaveLength(2));
    expect(mounted().querySelector('.session-search')).not.toBeNull();
    expect(projectRows()).toHaveLength(0);
    const folder = [...mounted().querySelectorAll<HTMLElement>('.session-folder-row')].find((el) => el.textContent?.includes(FOLDER.name))!;
    // The folder row draws no count of what it holds; its page lists the project once.
    expect(folder.querySelector('.session-folder-count')).toBeNull();
    // Its page, from the row's ⋯: a click on the row opens the folder in place.
    await click(folder.querySelector('.session-folder-more'), 'the coordinator folder ⋯');
    await until(() => expect(menuItem('Open Folder Page')).toBeTruthy());
    await click(menuItem('Open Folder Page'), 'Open Folder Page');
    await until(() => expect(titles()).toEqual(['Project Alpha']));
    expect(projectRows()).toHaveLength(1);
    expect(mounted().querySelector('.session-search')).not.toBeNull();
  });

  it('keeps Trash sessions flat', async () => {
    rows = [LOOSE, { ...COORDINATOR, lifecycleState: 'TRASH' }, { ...TASK, lifecycleState: 'TRASH' }];
    await mount(() => expect(titles()).toEqual(['Loose conversation']));
    await chooseView('Trash');
    await until(() => expect(titles()).toHaveLength(2));
    expect(projectRows()).toHaveLength(0);
    expect(titles()).toEqual(expect.arrayContaining(['Plan the release', 'Build the package']));
  });

  it('keeps Group by Tag sessions flat', async () => {
    await mount();
    await chooseView('Group by Tag');
    await until(() => expect(titles()).toHaveLength(3));
    expect(projectRows()).toHaveLength(0);
    expect(titles()).toContain('Build the package');
  });

  it('keeps Filter by Tag sessions flat', async () => {
    await mount();
    await click(mounted().querySelector('.session-scope-menu'), 'the view menu');
    await until(() => expect(submenuRows()).not.toHaveLength(0));
    const filter = submenuRows().find((el) => el.textContent?.startsWith('Filter by Tag'));
    expect(filter, 'Filter by Tag is on screen').toBeTruthy();
    // A mouse coming to rest on the row, as the browser reports it: its pointer events, then the mouse events after them.
    await act(async () => {
      filter!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }));
      filter!.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse', relatedTarget: document.body }));
      filter!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      filter!.dispatchEvent(new MouseEvent('mouseenter', { relatedTarget: document.body }));
      filter!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    await until(() => expect(menuItem('Release')).toBeTruthy());
    await click(menuItem('Release'), 'the Release tag');
    await until(() => expect(projectRows()).toHaveLength(0));
    expect(titles()).toEqual(expect.arrayContaining(['Plan the release', 'Build the package']));
    expect(listCalls.some((p) => p.includes(`tagId=${TAG.id}`))).toBe(true);
  });

  it('keeps search results flat so each member can be opened directly', async () => {
    await mount();
    await click(mounted().querySelector('.session-search'), 'Search sessions');
    await until(() => expect(document.querySelectorAll('.ssearch-row')).toHaveLength(3));
    const hits = [...document.querySelectorAll('.ssearch-title')].map((el) => el.textContent);
    expect(hits).toEqual(['Loose conversation', 'Plan the release', 'Build the package']);
    expect(document.querySelector('.ssearch-list .session-project-row')).toBeNull();
  });
});

describe('project entry status and second line', { timeout: 60_000 }, () => {
  it('puts the coordinator’s waiting words before member waits and active work', async () => {
    rows = [LOOSE, { ...COORDINATOR, pendingApprovals: 1, waitingKind: 'OWNER_CONFIRMATION' }, { ...TASK, pendingApprovals: 1 }];
    await mount();
    expect(preview()?.textContent).toBe('Waiting for your confirmation');
    expect(preview()?.classList.contains('tone-approval')).toBe(true);
    expect(projectRow().querySelector('.session-project-status')?.getAttribute('data-state')).toBe('needs-you');
  });

  it('names the oldest waiting member after its waiting words', async () => {
    const newer = { ...TASK, id: pid(814), title: 'Newer question', pendingApprovals: 1, waitingKind: 'OWNER_CONFIRMATION', ownerItems: [{ since: '2026-10-04T09:00:00Z' }] };
    const older = { ...TASK, pendingApprovals: 1, waitingKind: 'OWNER_CONFIRMATION', ownerItems: [{ since: '2026-10-03T09:00:00Z' }] };
    rows = [LOOSE, COORDINATOR, newer, older];
    await mount();
    expect(preview()?.textContent).toBe('Waiting for your confirmation · Build the package');
    // jsdom lays nothing out: give the label a cut-off box so its tip opens.
    Object.defineProperty(preview()!, 'scrollWidth', { value: 500, configurable: true });
    Object.defineProperty(preview()!, 'clientWidth', { value: 200, configurable: true });
    expect(await hoverTooltip(preview()!)).toBe('Waiting for your confirmation · Build the package');
    expect(preview()?.classList.contains('tone-approval')).toBe(true);
  });

  // In the coordinator's workspace, the one place the project has a row (owner 11-07).
  it('names a member waiting in another workspace while keeping the running spinner local', async () => {
    rows = [LOOSE, COORDINATOR, TASK];
    const elsewhere = { workspaceId: OTHER_WORKSPACE_ID, workspace: { id: OTHER_WORKSPACE_ID, name: 'other workspace' } };
    remoteRows = [
      {
        ...TASK, ...elsewhere, id: pid(815), title: 'Resolve issue elsewhere',
        status: 'AWAITING_INPUT', runState: 'AWAITING_INPUT',
        pendingApprovals: 1, waitingKind: 'OWNER_CONFIRMATION',
        ownerItems: [{ since: '2026-10-03T09:00:00Z' }],
      },
    ];
    await mount();
    await until(() => expect(preview()?.textContent).toBe('Waiting for your confirmation · Resolve issue elsewhere'));
    expect(titles()).toEqual(expect.arrayContaining(['Loose conversation', 'Project Alpha']));
    expect(titles()).toHaveLength(2);
    expect(preview()?.classList.contains('tone-approval')).toBe(true);
    expect(projectRow().querySelector('.session-project-icon .anticon-loading')).not.toBeNull();
    expect(projectRow().querySelector('.session-project-icon .sidebar-nav-icon')).toBeNull();
    expect(projectRow().querySelector('.session-project-status')).toBeNull();
    expect(await hoverTooltip(projectRow().querySelector('.session-project-progress')!)).toBe('3 sessions · 1 running');
  });

  it('shows the coordinator’s exception handling words with an age and no Coordinator prefix', async () => {
    const now = Date.now();
    projects = [project({ attention: { ownerItems: [], startRequest: null, coordinatorItems: {
      count: 1, leadKind: 'INTEGRATION_CONFLICT',
      oldestWaitingSince: new Date(now - 18 * 60_000).toISOString(),
      nextEscalationAt: new Date(now + 60_000).toISOString(),
    } } })];
    await mount();
    expect(preview()?.textContent).toBe('Resolving a merge conflict · 18m');
    expect(preview()?.classList.contains('tone-running')).toBe(true);
  });

  it('marks a coordinator that is down, retrying, or ended and paused, and no healthy one', async () => {
    const released = { phase: 'IDLE', released: true, lastTurnOutcome: 'FAILED', endReason: null, retryAt: null };
    const icons = () => [...projectRow().querySelectorAll('.session-title-row .session-row-icon')];
    const cases = [
      { coordinator: released, text: 'Coordinator failed', tone: 'tone-failed', icon: 'FAILED', label: 'Failed' },
      { coordinator: { ...released, retryAt: '2026-10-04T09:30:00Z' }, text: 'Coordinator retrying', tone: null, icon: 'RETRYING', label: 'Retrying' },
      { coordinator: { ...released, lastTurnOutcome: 'SUCCEEDED', endReason: 'completed' }, text: 'Coordinator ended', tone: 'tone-warning', icon: null, label: null,
        pause: { startedAt: '2026-10-01T09:00:00Z', pausedAt: '2026-10-04T08:00:00Z', pausedReason: 'COORDINATOR_ENDED' } },
    ];
    for (const each of cases) {
      rows = [LOOSE, { ...COORDINATOR, ...each.coordinator }, TASK];
      projects = [project(each.pause)];
      await mount();
      expect(preview()?.textContent).toBe(each.text);
      expect(preview()?.className).toBe(each.tone ? `session-preview ${each.tone}` : 'session-preview');
      expect(preview()?.querySelector('.session-project-pause-glyph') !== null).toBe(each.pause !== undefined);
      expect(icons().map((icon) => [icon.getAttribute('data-icon'), icon.getAttribute('aria-label')]))
        .toEqual(each.icon ? [[each.icon, each.label]] : []);
      // Before the time, as on an ordinary session row.
      if (each.icon) expect(icons()[0].nextElementSibling?.className).toBe('session-time');
      await act(async () => root!.unmount());
      root = null;
      client!.clear();
      container!.remove();
    }
    rows = [LOOSE, COORDINATOR, TASK];
    projects = [project()];
    await mount();
    expect(icons()).toEqual([]);
    expect(preview()?.textContent).not.toContain('Coordinator');
  });

  it('uses the coordinator’s ordinary running line and the session’s blue spinner', async () => {
    rows = [LOOSE, { ...COORDINATOR, status: 'RUNNING', runState: 'RUNNING', lastToolUse: 'Bash' }, TASK];
    await mount();
    expect(preview()?.textContent).toBe('Running Bash…');
    expect(preview()?.classList.contains('tone-running')).toBe(true);
    expect(projectRow().querySelector('.session-project-icon .anticon-loading')).not.toBeNull();
    expect(projectRow().querySelector('.session-project-icon .sidebar-nav-icon')).toBeNull();
    expect(projectRow().querySelector('.session-project-status')).toBeNull();
  });

  // The sixth line (§4.2) is the coordinator's own row line, so it names who sent the message it
  // previews the same way: a task's report is the task's, and only the owner's words are "You" (§3.5,
  // owner 11-07). An ordinary row beside it says it the same way.
  it('names the session the coordinator’s unanswered message came from', async () => {
    const from = { sessionId: TASK.id, title: 'Build the package' };
    rows = [
      { ...LOOSE, lastUserText: 'Which **branch** should I use?', lastUserFrom: { sessionId: COORDINATOR.id, title: 'Plan the release' } },
      { ...COORDINATOR, lastUserText: 'Done: **the package builds**', lastUserFrom: from },
      TASK,
    ];
    await mount();
    expect(preview()?.textContent).toBe('Build the package: Done: the package builds');
    expect(preview()?.classList.contains('tone-approval')).toBe(false);
    expect(preview()?.classList.contains('tone-running')).toBe(false);
    expect(sessionRow('Loose conversation').querySelector('.session-preview')?.textContent)
      .toBe('Plan the release: Which branch should I use?');
  });

  // Orbit's own notification to the coordinator says Orbit and the sentence its line in the
  // conversation says; any other message of Orbit's, its first line (§3.5, owner 11-07).
  it('says Orbit for the notification the coordinator has not answered yet', async () => {
    const card = {
      kind: 'EVIDENCE_SUBMITTED', task: { id: TASK.id, title: 'Build the package' }, revision: 2, count: null,
      deliveredAt: '2026-11-07T07:30:00.000Z', toCoordinator: true,
    };
    rows = [
      LOOSE,
      {
        ...COORDINATOR,
        lastUserText: 'From Orbit · project “Release” has a revision of completion evidence for you to decide\n\nTask “Build the package” …',
        lastUserFrom: null,
        lastUserFromOrbit: { coordinatorDelivery: card },
      },
      TASK,
    ];
    await mount();
    expect(preview()?.textContent).toBe('Orbit: Evidence revision 2 submitted: Build the package');
    expect(preview()?.classList.contains('tone-approval')).toBe(false);
  });

  it('says Orbit and the first line for a message of Orbit’s with no notification card', async () => {
    rows = [
      LOOSE,
      {
        ...COORDINATOR,
        lastUserText: 'Orbit Watch w-1 matched at generation 1: the build finished\n\nThis turn was queued by the watch, not typed by a person.',
        lastUserFromOrbit: { coordinatorDelivery: null },
      },
      TASK,
    ];
    await mount();
    expect(preview()?.textContent).toBe('Orbit: Orbit Watch w-1 matched at generation 1: the build finished');
  });

  it.each([
    ['the owner sent it', { lastUserFrom: null }],
    ['an older server names no sender', {}],
  ])('says You for an unanswered message to the coordinator when %s', async (_, sender) => {
    rows = [LOOSE, { ...COORDINATOR, lastUserText: 'Ship the release', ...sender }, TASK];
    await mount();
    expect(preview()?.textContent).toBe('You: Ship the release');
  });

  it('says No coordinator when none is available', async () => {
    rows = [LOOSE, TASK];
    projects = [project({ coordinatorActivity: null })];
    await mount();
    expect(preview()?.textContent).toBe('No coordinator');
    expect(preview()?.classList.contains('tone-running')).toBe(false);
    expect(preview()?.classList.contains('tone-approval')).toBe(false);
  });

  // A member with a job in flight spins on its own row (`phase` RUNNING), so the project row spins too rather than breathing.
  it('spins for a background job in flight after all member turns have parked', async () => {
    rows = [LOOSE, COORDINATOR, { ...TASK, status: 'AWAITING_INPUT', runState: 'AWAITING_INPUT', runningBgCount: 1, runningBgJobCount: 1 }];
    await mount();
    expect(projectRow().querySelector('.session-project-icon .anticon-loading')).not.toBeNull();
    expect(projectRow().querySelector('.session-project-status')).toBeNull();
  });
});

// Owner 11-07 (docs/mocks/project-rows-by-workspace, option A; it replaces the 10-17 rule of
// docs/mocks/project-row-other-workspace): a project is a row only in the workspace its coordinator runs in,
// where the row stands for the coordinator. Anywhere else the project's members are that workspace's own
// rows, marked with the project's progress, and the arrow keys, the landing, Pin, Move… and Complete treat
// them as any session. A project with no coordinator is a row like a folder's wherever it has members.
describe('project members outside the coordinator’s workspace, the arrow keys and the landing', { timeout: 60_000 }, () => {
  const elsewhere = { workspaceId: OTHER_WORKSPACE_ID, workspace: { id: OTHER_WORKSPACE_ID, name: 'other workspace' } };
  const OLDER = row(816, 'Older conversation', { lastTurnAt: '2026-10-02T08:00:00Z', listedAt: '2026-10-02T08:00:00Z', lastAssistantText: 'An older session preview' });
  const IDLE_TASK = { ...TASK, status: 'AWAITING_INPUT', runState: 'AWAITING_INPUT' };
  const THREE = ['Loose conversation', 'Build the package', 'Older conversation'];
  // A session opened from the list in another workspace reads as itself, not as this workspace's first row.
  beforeEach(() => {
    vi.mocked(apiModule.getSession).mockImplementation(async (id) =>
      ([...rows, ...remoteRows].find((r) => r.id === id) ?? LOOSE) as never);
  });
  const press = async (key: 'ArrowDown' | 'ArrowUp'): Promise<void> => {
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    await settle();
  };
  /** One more workspace in the sidebar's list, for a case that opens it. The list remembers each workspace's last
   *  session for the page's lifetime (a module-level map), so each landing case opens a workspace no other case has. */
  const withWorkspace = (id: string, name: string) => {
    const fixtureApi = vi.mocked(apiModule.api).getMockImplementation()!;
    vi.mocked(apiModule.api).mockImplementation(((path: string, ...rest: unknown[]) => path === '/workspaces'
      ? Promise.resolve([WORKSPACE, { id, name }].map((workspace) => ({
        ...workspace, runnerId: RUNNER_ID, lastProvider: 'claude', createdAt: '2026-01-01T00:00:00Z',
      })))
      : (fixtureApi as (...args: unknown[]) => unknown)(path, ...rest)) as unknown as typeof apiModule.api);
    return { workspaceId: id, workspace: { id, name } };
  };

  it('lists a member there as its own row, the project’s progress first on its second line', async () => {
    rows = [{ ...LOOSE, lastTurnAt: '2026-10-05T08:00:00Z', listedAt: '2026-10-05T08:00:00Z' }, TASK, OLDER];
    remoteRows = [{ ...COORDINATOR, ...elsewhere }];
    await mount(() => expect(titles()).toEqual(['Build the package', 'Loose conversation', 'Older conversation']));
    expect(projectRows()).toHaveLength(0);
    const member = sessionRow('Build the package');
    const mark = member.querySelector('.session-project-progress');
    expect(member.querySelector('.session-sub')?.firstElementChild).toBe(mark);
    // The project's abbreviation, not its progress (owner 2026-11-29): the count is in the hover.
    expect(mark?.querySelector('.session-project-abbr')?.textContent).toBe('PA');
    expect(mark?.textContent).toBe('PA');
    expect(mark?.querySelector('.session-project-progress-bar')).toBeNull();
    expect(mark?.classList.contains('done')).toBe(false);
    expect(await hoverTooltip(mark!)).toBe('Project Alpha · 2/5 done · open its sessions');
    // The rest of the row is the session's own: its line and its status, not the project's grid.
    expect(member.querySelector('.session-preview')?.textContent).toBe('Running Bash…');
    expect(member.querySelector('.session-project-icon')).toBeNull();
    expect(sessionRow('Loose conversation').querySelector('.session-project-progress')).toBeNull();
  });

  it('names a project the sidebar does not list too, green once done, with no count to hover', async () => {
    projects = [];
    const done = (role: string) => ({ ...membership(role), projectStatus: 'DONE' });
    rows = [LOOSE, { ...TASK, projectMembership: done('TASK') }];
    remoteRows = [{ ...COORDINATOR, ...elsewhere, projectMembership: done('COORDINATOR') }];
    await mount(() => expect(sessionRow('Build the package').querySelector('.session-project-progress')?.textContent).toBe('PA'));
    const mark = sessionRow('Build the package').querySelector('.session-project-progress');
    expect(mark?.querySelector('.session-project-progress-bar')).toBeNull();
    expect(mark?.classList.contains('done')).toBe(true);
    expect(await hoverTooltip(mark!)).toBe('Project Alpha · open its sessions');
  });

  it('opens the project’s sessions column from the mark, and the member from the rest of its row', async () => {
    rows = [{ ...LOOSE, lastTurnAt: '2026-10-05T08:00:00Z', listedAt: '2026-10-05T08:00:00Z' }, IDLE_TASK, OLDER];
    remoteRows = [{ ...COORDINATOR, ...elsewhere }];
    await mount(() => expect(titles()).toEqual(THREE));
    await click(sessionRow('Build the package').querySelector('.session-project-progress'), 'the member’s mark');
    const column = (): Element | null => mounted().querySelector('.session-project-column');
    await until(() => expect(column()).not.toBeNull());
    // The member opens with its project's column beside it, and the list stays this workspace's.
    await until(() => expect(shown().split('?')[0]).toBe(`/sessions/${TASK.id}`));
    expect(new URLSearchParams(shown().split('?')[1]).get('project')).toBe(encodeId(PROJECT_ID));
    expect(titles()).toEqual(THREE);
    // The title bar's button folds the column; the address keeps the project so it can bring it back.
    await click(mounted().querySelector('.workspace-header button[aria-label="Project sessions"]'), 'the Project sessions button');
    await until(() => expect(column()).toBeNull());
    expect(new URLSearchParams(shown().split('?')[1]).get('project')).toBe(encodeId(PROJECT_ID));
    await until(() => expect(titles()).toEqual(THREE));
    await click(sessionRow('Build the package').querySelector('.session-title'), 'the member’s title');
    await until(() => expect(shown().split('?')[0]).toBe(`/sessions/${TASK.id}`));
    expect(column()).toBeNull();
  });

  it('steps onto a member there with ↓ and ↑, and the list stays in this workspace', async () => {
    rows = [{ ...LOOSE, lastTurnAt: '2026-10-05T08:00:00Z', listedAt: '2026-10-05T08:00:00Z' }, IDLE_TASK, OLDER];
    remoteRows = [{ ...COORDINATOR, ...elsewhere }];
    await mount(() => expect(titles()).toEqual(THREE));
    await press('ArrowDown');
    await until(() => expect(shown()).toBe(`/sessions/${TASK.id}`));
    expect(sessionRow('Build the package').classList.contains('active')).toBe(true);
    expect(titles()).toEqual(THREE);
    await press('ArrowDown');
    await until(() => expect(shown()).toBe(`/sessions/${OLDER.id}`));
    await press('ArrowUp');
    await until(() => expect(shown()).toBe(`/sessions/${TASK.id}`));
    await press('ArrowUp');
    await until(() => expect(shown()).toBe(`/sessions/${LOOSE.id}`));
    expect(listCalls.some((p) => p.includes(`workspaceId=${OTHER_WORKSPACE_ID}`))).toBe(false);
  });

  it('offers Move…, Pin and Complete on a member there, each acting on the member', async () => {
    rows = [{ ...LOOSE, lastTurnAt: '2026-10-05T08:00:00Z', listedAt: '2026-10-05T08:00:00Z' }, IDLE_TASK, OLDER];
    remoteRows = [{ ...COORDINATOR, ...elsewhere }];
    await mount(() => expect(titles()).toEqual(THREE));
    const openMenu = async (): Promise<void> => {
      await click(sessionRow('Build the package').querySelector('.session-kebab'), 'the member’s ⋯');
      await until(() => expect(menuItem('Move…')).toBeTruthy());
    };
    await openMenu();
    for (const label of ['Complete', 'Pin', 'Rename…', 'Share…', 'Move…', 'Delete']) {
      expect(menuItem(label), label).toBeTruthy();
    }
    await click(menuItem('Move…'), 'Move…');
    await until(() => expect(document.querySelector('.move-dialog-sub')?.textContent).toBe('Build the package'));
    expect(document.querySelector('.move-dialog-group')?.textContent).toBe('Folder in orbit');
    await click(document.querySelector('.orbit-overlay-close'), 'the Move dialog’s close');
    await until(() => expect(document.querySelector('.move-dialog-sub')).toBeNull());
    await openMenu();
    await click(menuItem('Pin'), 'Pin');
    await until(() => expect(vi.mocked(apiModule.pinSession).mock.calls).toEqual([[TASK.id]]));
    await openMenu();
    await click(menuItem('Complete'), 'Complete');
    await until(() => expect(vi.mocked(apiModule.completeSession).mock.calls).toEqual([[TASK.id]]));
  });

  it('passes over a project with no coordinator, as over a folder row', async () => {
    projects = [project({ coordinatorActivity: null })];
    rows = [{ ...LOOSE, lastTurnAt: '2026-10-05T08:00:00Z', listedAt: '2026-10-05T08:00:00Z' }, IDLE_TASK, OLDER];
    await mount(() => expect(titles()).toEqual(['Loose conversation', 'Project Alpha', 'Older conversation']));
    expect(preview()?.textContent).toBe('No coordinator');
    await press('ArrowDown');
    await until(() => expect(shown()).toBe(`/sessions/${OLDER.id}`));
    await press('ArrowUp');
    await until(() => expect(shown()).toBe(`/sessions/${LOOSE.id}`));
  });

  it('opens the coordinator from its entry in the coordinator’s own workspace', async () => {
    rows = [{ ...LOOSE, lastTurnAt: '2026-10-05T08:00:00Z', listedAt: '2026-10-05T08:00:00Z' }, COORDINATOR, IDLE_TASK];
    await mount();
    expect(titles()).toEqual(['Loose conversation', 'Project Alpha']);
    // Wider than a phone, stepping onto the project's row opens its column beside the coordinator, as a click does.
    await press('ArrowDown');
    await until(() => expect(shown()).toBe(`/sessions/${COORDINATOR.id}?project=${encodeId(PROJECT_ID)}`));
  });

  it('stays on a folder’s page when the arrow keys open a coordinator with a question for the owner', async () => {
    const ITEM_ID = pid(817);
    const BELOW = { ...OLDER, folderId: FOLDER.id };
    folders = [FOLDER];
    rows = [LOOSE, BELOW, TASK, { ...COORDINATOR, folderId: FOLDER.id, pendingApprovals: 1, waitingKind: 'OWNER_ITEM',
      ownerItems: [{ itemId: ITEM_ID, kind: 'COORDINATOR_QUESTION', since: '2026-10-03T09:00:00Z' }] }];
    // The conversation's own address opens the list on the folder it is filed in.
    await mount(() => expect(projectRows()).toHaveLength(1), `/sessions/${BELOW.id}`);
    expect(titles()).toEqual(['Project Alpha', 'Older conversation']);
    await press('ArrowUp');
    await until(() => expect(shown().split('?')[0]).toBe(`/sessions/${COORDINATOR.id}`));
    const search = new URLSearchParams(shown().split('?')[1]);
    expect(search.get('item')).toBe(ITEM_ID);
    expect(search.get('folder')).toBeNull();
    expect(mounted().querySelector('.session-folder-title')?.textContent).toBe(FOLDER.name);
    expect(titles()).toEqual(['Project Alpha', 'Older conversation']);
  });

  it('lands on a member there when a workspace opens on it from the sidebar', async () => {
    const here = withWorkspace(pid(808), 'landing workspace');
    rows = [{ ...TASK, ...here }, { ...OLDER, ...here }];
    remoteRows = [{ ...COORDINATOR, ...elsewhere }];
    await mount(() => expect(titles()).toEqual(['Build the package', 'Older conversation']), `/workspaces/${here.workspaceId}`);
    await untilAt(`/sessions/${TASK.id}`);
    expect(titles()).toEqual(['Build the package', 'Older conversation']);
  });

  it('lands only once it knows where the coordinator runs, so a member is not passed over for an older row', async () => {
    const here = withWorkspace(pid(823), 'slow workspace');
    rows = [{ ...TASK, ...here }, { ...OLDER, ...here }];
    remoteRows = [{ ...COORDINATOR, ...elsewhere }];
    // The placement read is held. The listing has placed the member as its own row already (its coordinator runs
    // elsewhere), and the list still lands only once the placement answers.
    let answer = (): void => {};
    const held = new Promise<void>((resolve) => { answer = resolve; });
    const fixtureApi = vi.mocked(apiModule.api).getMockImplementation()! as (...args: unknown[]) => Promise<unknown>;
    vi.mocked(apiModule.api).mockImplementation(((path: string, ...rest: unknown[]) =>
      path.startsWith('/sessions/project-placement?')
        ? held.then(() => fixtureApi(path, ...rest))
        : fixtureApi(path, ...rest)) as unknown as typeof apiModule.api);
    await mount(() => expect(titles()).toEqual(['Build the package', 'Older conversation']), `/workspaces/${here.workspaceId}`);
    await settle();
    expect(shown()).toBe(`/workspaces/${here.workspaceId}`);
    await act(async () => answer());
    await untilAt(`/sessions/${TASK.id}`);
    expect(titles()).toEqual(['Build the package', 'Older conversation']);
  });

  it('reopens the member a workspace last had open', async () => {
    const here = withWorkspace(pid(821), 'remembering workspace');
    rows = [{ ...LOOSE, ...here, lastTurnAt: '2026-10-05T08:00:00Z', listedAt: '2026-10-05T08:00:00Z' }, { ...IDLE_TASK, ...here }];
    remoteRows = [{ ...COORDINATOR, ...elsewhere }];
    await mount(() => expect(titles()).toEqual(['Loose conversation', 'Build the package']), `/sessions/${TASK.id}`);
    // The sidebar opens a workspace with no session in the address; the newest row is not the one it had open.
    await act(async () => routerNavigate(`/workspaces/${here.workspaceId}`));
    await untilAt(`/sessions/${TASK.id}`);
  });

  it('never lands on a project with no coordinator when a workspace opens', async () => {
    const here = withWorkspace(pid(822), 'quiet workspace');
    projects = [project({ coordinatorActivity: null })];
    rows = [{ ...TASK, ...here }, { ...OLDER, ...here }];
    await mount(() => expect(titles()).toEqual(['Project Alpha', 'Older conversation']), `/workspaces/${here.workspaceId}`);
    await untilAt(`/sessions/${OLDER.id}`);
  });
});
