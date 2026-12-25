// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatUiTime } from '@orbit/shared';

/**
 * Projects › Brief, the page's default view (contract §13, board docs/mocks/projects-brief/board.png
 * revision 3), mounted over a stubbed `api` so what is asserted is both what is drawn and which
 * reads leave the page: GET /projects for everything, and the two wording reads only for the
 * projects that list says have something for their owner.
 */
vi.mock('../api', () => ({ api: vi.fn() }));
vi.mock('../components/ProjectDependencyGraph', async () => {
  const { createElement } = await import('react');
  return { ProjectDependencyGraph: () => createElement('div') };
});
const { api } = await import('../api');
const apiMock = vi.mocked(api);
const { ProjectsPage } = await import('./ProjectsPage');
const { encodeId } = await import('../lib/idCodec');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const IOS = '0195c0de-0000-7000-8000-0000000000d1';
const WIKI = '0195c0de-0000-7000-8000-0000000000d2';
const FEISHU = '0195c0de-0000-7000-8000-0000000000d3';
const QUIET = '0195c0de-0000-7000-8000-0000000000d4';
const MOVED = '0195c0de-0000-7000-8000-0000000000d5';

const NO_ATTENTION = {
  userBlockers: 0,
  coordinatorBlockers: 0,
  systemBlockers: 0,
  maxSeverity: null,
  attentionSinceAt: null,
  nextCheckAt: null,
  ownerItems: [],
  coordinatorItems: null,
  startRequest: null,
  doneRequest: null,
};

function project(id: string, title: string, over: Record<string, unknown> = {}) {
  return {
    id,
    title,
    status: 'OPEN',
    goal: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    _count: { tasks: 8 },
    buckets: { running: 0, ready: 0, blocked: 0, done: 0, cancelled: 0 },
    lastActivityAt: ago(3 * DAY),
    attention: NO_ATTENTION,
    integration: null,
    mainBranch: 'main',
    coordinatorActivity: { working: false, lastTurnAt: ago(3 * DAY) },
    ...over,
  };
}

const PROJECTS = [
  project(IOS, 'iOS client performance and memory', {
    attention: {
      ...NO_ATTENTION,
      userBlockers: 3,
      coordinatorBlockers: 1,
      maxSeverity: 'CRITICAL',
      attentionSinceAt: ago(116 * DAY),
    },
  }),
  project(WIKI, 'Wiki run failures', {
    attention: { ...NO_ATTENTION, startRequest: { waitingSince: ago(30 * DAY) } },
  }),
  project(FEISHU, 'Feishu bot integration', {
    attention: {
      ...NO_ATTENTION,
      ownerItems: [{ kind: 'COORDINATOR_QUESTION', count: 1, oldestWaitingSince: ago(12 * DAY) }],
    },
  }),
  project(QUIET, 'Quiet project'),
  project(MOVED, 'Moved project', { lastActivityAt: ago(60 * 60 * 1000) }),
];

function blocker(id: string, owner: string, waited: number, requiredAction: string) {
  return {
    id,
    kind: 'NEEDS_INPUT',
    owner,
    severity: 'CRITICAL',
    requiredAction,
    subjectType: 'PROJECT',
    subjectId: IOS,
    subjectTitle: null,
    criterionOrdinal: null,
    criterionRevision: null,
    detail: {},
    firstSeenAt: ago(waited),
    escalatedAt: null,
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
  };
}

const ANSWERS: Record<string, unknown> = {
  '/projects?status=OPEN': PROJECTS,
  '/workspaces': [],
  '/runners': [],
  [`/projects/${IOS}`]: {
    id: IOS,
    blockers: {
      open: [
        blocker('b1', 'USER', 116 * DAY, 'Allow background refresh on cellular data?'),
        blocker('b2', 'USER', 100 * DAY, 'Sample blocker 2'),
        blocker('b3', 'USER', 90 * DAY, 'Sample blocker 3'),
        blocker('b4', 'COORDINATOR', 200 * DAY, 'Not the owner’s'),
      ],
      resolved: [],
      resolvedCount: 0,
    },
  },
  [`/projects/${WIKI}/open-items`]: {
    needsYou: [],
    withCoordinator: [],
    startRequest: { itemId: 's1', kind: 'START_REQUEST', waitingSince: ago(30 * DAY) },
    doneRequest: null,
    mainBranch: 'main',
  },
  [`/projects/${FEISHU}/open-items`]: {
    needsYou: [
      {
        itemId: 'q1',
        kind: 'COORDINATOR_QUESTION',
        assignee: 'OWNER',
        assigneeReason: 'DEFAULT',
        waitingSince: ago(12 * DAY),
        title: 'Coordinator asks',
        promotionId: null,
        question: { question: 'How often should the bot post?' },
      },
    ],
    withCoordinator: [],
    startRequest: null,
    doneRequest: null,
    mainBranch: 'main',
  },
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

function mounted(): HTMLDivElement {
  if (!container) throw new Error('ProjectsPage is not mounted');
  return container;
}

async function waitForUi(assertion: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(assertion, { timeout: 8_000, interval: 20 });
  });
}

function RouteProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

function stubViewport(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query === '(max-width: 640px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

const reads = (): string[] => apiMock.mock.calls.map(([path]) => path as string);
const location = () => mounted().querySelector('[data-testid="location"]')?.textContent;
const text = () => mounted().textContent ?? '';
const rows = () => [...mounted().querySelectorAll<HTMLElement>('.projects-brief-row')];

function buttonNamed(label: string): HTMLElement {
  const found = [...mounted().querySelectorAll<HTMLElement>('button, a, [role="radio"]')].find(
    (el) => el.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no control named ${label}`);
  return found;
}

async function press(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
  });
}

async function mount(entry = '/projects'): Promise<void> {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  container = document.createElement('div');
  root = createRoot(container);
  document.body.appendChild(container);
  const mountedClient = client;
  const mountedRoot = root;
  await act(async () => {
    mountedRoot.render(
      <QueryClientProvider client={mountedClient}>
        <MemoryRouter initialEntries={[entry]}>
          <ProjectsPage />
          <RouteProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  stubViewport(false);
  apiMock.mockReset();
  apiMock.mockImplementation((path: string) => {
    if (!(path in ANSWERS)) return Promise.reject(new Error(`unstubbed endpoint: ${path}`));
    return Promise.resolve(ANSWERS[path]) as Promise<never>;
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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
    vi.unstubAllGlobals();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  }
});

describe('Projects opens on the Brief', () => {
  it('draws the headline, both groups, the cap, the rest line and the closing line', async () => {
    await mount();
    await waitForUi(() => expect(rows().length).toBe(3));

    expect(location()).toBe('/projects');
    const tabs = [...mounted().querySelectorAll<HTMLElement>('.projects-tab-switch [role="radio"]')];
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Brief', 'All projects 5']);
    expect(tabs[0]?.getAttribute('aria-checked')).toBe('true');
    // Search, History and New project stay where they were.
    expect(mounted().querySelector('input[aria-label="Search projects"]')).not.toBeNull();
    expect(buttonNamed('History')).toBeTruthy();
    expect(buttonNamed('New project')).toBeTruthy();
    // The All / Running / Ready scope belongs to All projects.
    expect(mounted().querySelector('.projects-toolbar-filter')).toBeNull();

    expect(mounted().querySelector('.projects-brief-headline')?.textContent).toBe(
      '5 things need you, across 3 projects. 1 other project moved today.',
    );

    const groups = [...mounted().querySelectorAll<HTMLElement>('.projects-brief-group-head')];
    expect(groups.map((head) => head.textContent)).toEqual([
      'Work already under way4blockers, questions, merges and other items on running projects · longest wait first',
      'Not started yet1Start requests · longest wait first',
    ]);

    // Longest wait first; one row per project, its other blockers counted on it.
    expect(rows().map((row) => row.textContent)).toEqual([
      'BLOCKERAllow background refresh on cellular data?iOS client performance and memory · Critical · 116d · +2 more blockers on this projectReply to coordinatorOpen blocker ›',
      'QUESTIONHow often should the bot post?Feishu bot integration · from the coordinator · 12dAnswer ›',
      'STARTStart "Wiki run failures"?8 tasks · requested 30d agoReply to coordinatorReview start ›',
    ]);
    const open = rows()[0]!.querySelector<HTMLAnchorElement>('a.projects-brief-button');
    expect(open?.getAttribute('href')).toBe(`/projects/${encodeURIComponent(encodeId(IOS))}#blocker-b1`);

    const rest = [...mounted().querySelectorAll<HTMLAnchorElement>('.projects-brief-rest a')];
    expect(rest.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['1 moved today ›', '/projects?tab=all&rest=moved'],
      ['1 quiet for a day or more ›', '/projects?tab=all&rest=quiet'],
    ]);
    expect(mounted().querySelector('.projects-brief-closing')?.textContent).toBe(
      'No other project is asking for you.Checked just now',
    );
  });

  it('reads open-items and blockers only for the projects that have items', async () => {
    await mount();
    await waitForUi(() => expect(rows().length).toBe(3));

    expect([...reads()].sort()).toEqual([
      '/projects/0195c0de-0000-7000-8000-0000000000d1', // IOS: user blockers only
      '/projects/0195c0de-0000-7000-8000-0000000000d2/open-items', // WIKI: a start request
      '/projects/0195c0de-0000-7000-8000-0000000000d3/open-items', // FEISHU: a question
      '/projects?status=OPEN',
      '/runners',
      '/workspaces',
    ]);
    // The two projects with nothing for their owner cost no request of their own.
    for (const quiet of [QUIET, MOVED]) {
      expect(reads().some((path) => path.includes(quiet))).toBe(false);
    }
    // A blocker-only project is not read for open items, and an items-only one not for blockers.
    expect(reads()).not.toContain(`/projects/${IOS}/open-items`);
    expect(reads()).not.toContain(`/projects/${WIKI}`);
    expect(reads()).not.toContain(`/projects/${FEISHU}`);
  });

  it('expands "+N more" in place into every item of that project, oldest first', async () => {
    await mount();
    await waitForUi(() => expect(rows().length).toBe(3));

    await press(buttonNamed('+2 more blockers on this project'));
    await waitForUi(() => expect(rows().length).toBe(5));
    expect(rows().map((row) => row.querySelector('.projects-brief-question')?.textContent)).toEqual([
      'Allow background refresh on cellular data?',
      'Sample blocker 2',
      'Sample blocker 3',
      'How often should the bot post?',
      'Start "Wiki run failures"?',
    ]);
    expect(text()).not.toContain('more blockers on this project');
    expect(text()).not.toContain('Not the owner’s');
  });
});

describe('All projects', () => {
  it('is the list unchanged, one press away, and reads nothing more', async () => {
    await mount();
    await waitForUi(() => expect(rows().length).toBe(3));
    const before = reads().length;

    await press(buttonNamed('All projects 5'));
    await waitForUi(() => expect(mounted().querySelectorAll('.project-row').length).toBe(5));
    expect(location()).toBe('/projects?tab=all');
    expect(mounted().querySelector('.projects-brief')).toBeNull();
    expect(mounted().querySelector('.projects-toolbar-filter')).not.toBeNull();
    expect(reads().length).toBe(before);
  });

  it('opened from the rest line, lists only that half', async () => {
    await mount('/projects?tab=all&rest=quiet');
    await waitForUi(() => expect(mounted().querySelectorAll('.project-row').length).toBe(1));
    expect(mounted().querySelector('.project-row-title')?.textContent).toBe('Quiet project');
    expect(text()).toContain('Projects quiet for a day or more, with nothing waiting on you');
    // The list costs no wording reads.
    expect(reads().filter((path) => path.startsWith('/projects/'))).toEqual([]);

    await press(buttonNamed('Show all open projects'));
    await waitForUi(() => expect(mounted().querySelectorAll('.project-row').length).toBe(5));
    expect(location()).toBe('/projects?tab=all');
  });
});

describe('the Brief on a phone', () => {
  it('stacks each row and uses the short button', async () => {
    stubViewport(true);
    await mount();
    await waitForUi(() => expect(mounted().querySelector('.projects-brief-phone')).not.toBeNull());
    await waitForUi(() => expect(rows().length).toBe(3));

    expect(rows().map((row) => row.querySelector('.projects-brief-button')?.textContent)).toEqual([
      'Open ›',
      'Answer ›',
      'Review ›',
    ]);
    // Eligible kinds still expose the coordinator door on a phone row; non-eligible kinds do not.
    expect(
      rows().map((row) => row.querySelector('.projects-brief-secondary')?.textContent ?? null),
    ).toEqual(['Reply to coordinator', null, 'Reply to coordinator']);
    // The group's small print gives way, as the list's section notes do.
    expect(mounted().querySelector('.projects-brief-note')).toBeNull();
  });
});

describe('the Brief when a refresh fails', () => {
  const listUpdatedAt = () =>
    client!.getQueryState(['projects', 'OPEN'])?.dataUpdatedAt ?? 0;
  const clock = (at: number) => formatUiTime(at, 'en', { timeStyle: 'short' });

  it('keeps the last rows, dimmed, and moves "Checked" only on a refresh that succeeds', async () => {
    await mount();
    await waitForUi(() => expect(rows().length).toBe(3));
    const firstRead = listUpdatedAt();
    expect(firstRead).toBeGreaterThan(0);

    apiMock.mockImplementation((path: string) => {
      if (path === '/projects?status=OPEN') return Promise.reject(new Error('offline'));
      if (!(path in ANSWERS)) return Promise.reject(new Error(`unstubbed endpoint: ${path}`));
      return Promise.resolve(ANSWERS[path]) as Promise<never>;
    });
    await act(async () => {
      await client!.refetchQueries();
    });

    await waitForUi(() =>
      expect(mounted().querySelector('.projects-brief-banner')?.textContent).toBe(
        `⚠ Couldn't refresh. Showing what was true at ${clock(firstRead)}.Retry`,
      ),
    );
    expect(listUpdatedAt()).toBe(firstRead);
    expect(mounted().querySelector('.projects-brief-stale')).not.toBeNull();
    expect(rows()).toHaveLength(3);
    expect(mounted().querySelector('.projects-brief-headline')?.textContent).toBe(
      '5 things needed you, across 3 projects.',
    );
    expect(mounted().querySelector('.projects-brief-rest')).toBeNull();
    expect(mounted().querySelector('.projects-brief-closing')?.textContent).toBe(
      `Can't say whether anything else is asking for you.Last checked ${clock(firstRead)}`,
    );

    // Retry reads again; once it succeeds the page is current, and only then.
    apiMock.mockImplementation((path: string) => {
      if (!(path in ANSWERS)) return Promise.reject(new Error(`unstubbed endpoint: ${path}`));
      return Promise.resolve(ANSWERS[path]) as Promise<never>;
    });
    const before = apiMock.mock.calls.length;
    await press(buttonNamed('Retry'));
    await waitForUi(() => expect(mounted().querySelector('.projects-brief-banner')).toBeNull());
    expect(reads().slice(before)).toContain('/projects?status=OPEN');
    expect(listUpdatedAt()).toBeGreaterThanOrEqual(firstRead);
    expect(mounted().querySelector('.projects-brief-stale')).toBeNull();
    expect(mounted().querySelector('.projects-brief-closing')?.textContent).toBe(
      'No other project is asking for you.Checked just now',
    );
  });
});

describe('searching the Brief', () => {
  async function typeSearch(value: string): Promise<void> {
    const input = mounted().querySelector<HTMLInputElement>('input[aria-label="Search projects"]');
    if (!input) throw new Error('no search input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('never claims nothing needs you when a search hides every waiting project', async () => {
    await mount();
    await waitForUi(() => expect(rows().length).toBe(3));

    await typeSearch('Quiet');

    await waitForUi(() => expect(rows().length).toBe(0));
    expect(text()).not.toContain('Nothing needs you.');
    expect(text()).not.toContain('No project is asking for you.');
    expect(text()).not.toContain('No other project is asking for you.');
    expect(mounted().querySelector('.projects-brief-headline')?.textContent).toContain(
      '5 things need you, across 3 projects.',
    );
    expect(mounted().querySelector('.projects-brief-search-empty')?.textContent).toBe(
      'No waiting items match your search.',
    );
    expect(mounted().querySelector('.projects-brief-closing')?.textContent).toBe(
      '5 waiting items are hidden by your search.Checked just now',
    );
  });

  it('never claims no other project is asking when a search hides a waiting project', async () => {
    await mount();
    await waitForUi(() => expect(rows().length).toBe(3));

    await typeSearch('Feishu');

    await waitForUi(() => expect(rows().length).toBe(1));
    expect(rows()[0]?.textContent).toContain('Feishu bot integration');
    expect(text()).not.toContain('Nothing needs you.');
    expect(text()).not.toContain('No project is asking for you.');
    expect(text()).not.toContain('No other project is asking for you.');
    expect(mounted().querySelector('.projects-brief-headline')?.textContent).toContain(
      '5 things need you, across 3 projects.',
    );
    expect(mounted().querySelector('.projects-brief-closing')?.textContent).toBe(
      '4 waiting items are hidden by your search.Checked just now',
    );
  });

  it('stays honest when a search hides waiting items and a refresh fails', async () => {
    await mount();
    await waitForUi(() => expect(rows().length).toBe(3));

    apiMock.mockImplementation((path: string) => {
      if (path === '/projects?status=OPEN') return Promise.reject(new Error('offline'));
      if (!(path in ANSWERS)) return Promise.reject(new Error(`unstubbed endpoint: ${path}`));
      return Promise.resolve(ANSWERS[path]) as Promise<never>;
    });
    await act(async () => {
      await client!.refetchQueries();
    });
    await waitForUi(() => expect(mounted().querySelector('.projects-brief-banner')).not.toBeNull());

    await typeSearch('Quiet');

    await waitForUi(() => expect(rows().length).toBe(0));
    expect(text()).not.toContain('Nothing needs you.');
    expect(text()).not.toContain('No project is asking for you.');
    expect(text()).not.toContain('No other project is asking for you.');
    expect(mounted().querySelector('.projects-brief-headline')?.textContent).toBe(
      '5 things needed you, across 3 projects.',
    );
    expect(mounted().querySelector('.projects-brief-search-empty')?.textContent).toBe(
      'No waiting items match your search.',
    );
    expect(mounted().querySelector('.projects-brief-closing')?.textContent).toContain(
      "Can't say whether anything else is asking for you.",
    );
  });

  it('distinguishes a kind chip filter from all waiting items when search matches another kind', async () => {
    const manyProjects = [
      ...Array.from({ length: 6 }, (_, i) => {
        const id = `0195c0de-0000-7000-8000-0000000000e${i + 1}`;
        return project(id, `Blocker project ${i + 1}`, {
          attention: {
            ...NO_ATTENTION,
            userBlockers: 1,
            maxSeverity: 'CRITICAL',
            attentionSinceAt: ago((10 + i) * DAY),
          },
        });
      }),
      project(WIKI, 'Wiki run failures', {
        attention: { ...NO_ATTENTION, startRequest: { waitingSince: ago(30 * DAY) } },
      }),
    ];
    apiMock.mockImplementation((path: string) => {
      if (path === '/projects?status=OPEN') return Promise.resolve(manyProjects) as Promise<never>;
      if (path === '/workspaces' || path === '/runners') return Promise.resolve([]) as Promise<never>;
      if (path === `/projects/${WIKI}/open-items`) return Promise.resolve(ANSWERS[path]) as Promise<never>;
      const match = path.match(/^\/projects\/(0195c0de-0000-7000-8000-0000000000e\d)$/);
      if (match) {
        return Promise.resolve({
          id: match[1],
          blockers: {
            open: [blocker(`b-${match[1]}`, 'USER', 10 * DAY, 'Need decision')],
            resolved: [],
            resolvedCount: 0,
          },
        }) as Promise<never>;
      }
      return Promise.reject(new Error(`unstubbed endpoint: ${path}`));
    });

    await mount();
    await waitForUi(() => expect(mounted().querySelectorAll('.projects-brief-chip').length).toBeGreaterThan(0));

    await press(buttonNamed('Blockers 6'));
    await typeSearch('Wiki');

    await waitForUi(() => expect(rows().length).toBe(0));
    expect(mounted().querySelector('.projects-brief-search-empty')?.textContent).toBe(
      'No waiting items of this kind match your search.',
    );
    expect(text()).not.toContain('No waiting items match your search.');
  });
});
