// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Where each Brief row goes (contract §13.5): every row kind's button opens the review surface that
 * already exists for its item, "Reply to coordinator" opens the project's coordinator conversation,
 * and the Brief itself offers no approve, confirm, start, merge or batch control of its own.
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
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const PROJECT = '0195c0de-0000-7000-8000-0000000000e1';
const TITLE = 'Search relevance';
const SESSION = '0195c0de-0000-7000-8000-0000000000f1';
const page = (anchor: string) => `/projects/${encodeURIComponent(encodeId(PROJECT))}#${anchor}`;
const session = `/sessions/${encodeURIComponent(encodeId(SESSION))}`;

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

function listRow(id: string, title: string, attention: Record<string, unknown>) {
  return {
    id,
    title,
    status: 'OPEN',
    goal: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    _count: { tasks: 4 },
    buckets: { running: 0, ready: 0, blocked: 0, done: 0, cancelled: 0 },
    lastActivityAt: ago(3 * DAY),
    attention: { ...NO_ATTENTION, ...attention },
    integration: null,
    mainBranch: 'main',
    coordinatorActivity: { working: false, lastTurnAt: ago(3 * DAY) },
  };
}

function ownerRow(itemId: string, kind: string, over: Record<string, unknown> = {}) {
  return {
    itemId,
    kind,
    assignee: 'OWNER',
    assigneeReason: 'DEFAULT',
    waitingSince: ago(2 * DAY),
    title: 'An item',
    promotionId: null,
    landingCandidateId: null,
    question: null,
    ...over,
  };
}

function openItems(over: Record<string, unknown>) {
  return {
    needsYou: [],
    withCoordinator: [],
    startRequest: null,
    doneRequest: null,
    mainBranch: 'main',
    awaitingLandingCandidate: null,
    ...over,
  };
}

const BLOCKER = {
  id: 'blk1',
  kind: 'NEEDS_INPUT',
  owner: 'USER',
  severity: 'WARNING',
  requiredAction: 'Pick the ranking model',
  subjectType: 'PROJECT',
  subjectId: PROJECT,
  subjectTitle: null,
  criterionOrdinal: null,
  criterionRevision: null,
  detail: {},
  firstSeenAt: ago(2 * DAY),
  escalatedAt: null,
  resolvedAt: null,
  resolvedBy: null,
  resolutionNote: null,
};

/** One project holding exactly one item of the kind, as the list and its wording read serve it. */
interface Case {
  kind: string;
  /** The row's visible button. */
  button: string;
  attention: Record<string, unknown>;
  reads: Record<string, unknown>;
  /** Where the press lands: a project-page anchor, or the coordinator conversation. */
  lands: string;
}

const ownerItem = (kind: string) => ({ ownerItems: [{ kind, count: 1, oldestWaitingSince: ago(2 * DAY) }] });
const itemsPath = `/projects/${PROJECT}/open-items`;

const CASES: Case[] = [
  {
    kind: 'BLOCKER',
    button: 'Open blocker ›',
    attention: { userBlockers: 1, maxSeverity: 'WARNING', attentionSinceAt: ago(2 * DAY) },
    reads: { [`/projects/${PROJECT}`]: { id: PROJECT, blockers: { open: [BLOCKER], resolved: [], resolvedCount: 0 } } },
    lands: page('blocker-blk1'),
  },
  {
    kind: 'COORDINATOR_QUESTION',
    button: 'Answer ›',
    attention: ownerItem('COORDINATOR_QUESTION'),
    reads: {
      [itemsPath]: openItems({
        needsYou: [ownerRow('q1', 'COORDINATOR_QUESTION', { question: { question: 'Which index?' } })],
      }),
    },
    lands: page('question-q1'),
  },
  {
    kind: 'ESCALATED',
    button: 'Open item ›',
    attention: ownerItem('ESCALATED'),
    reads: {
      [itemsPath]: openItems({
        needsYou: [ownerRow('e1', 'TASK_FAILED', { assigneeReason: 'ESCALATED', title: 'Reindex failed' })],
      }),
    },
    lands: page('open-item-e1'),
  },
  {
    kind: 'PROMOTION_APPROVAL',
    button: 'Review merge ›',
    attention: ownerItem('PROMOTION_APPROVAL'),
    reads: {
      [itemsPath]: openItems({
        needsYou: [ownerRow('m1', 'PROMOTION_APPROVAL', { landingCandidateId: 'cand1' })],
        awaitingLandingCandidate: { id: 'cand1', sourceTaskIds: ['t1', 't2'] },
      }),
    },
    lands: page('promotion'),
  },
  {
    kind: 'FUSE_PAUSED',
    button: 'Review spend ›',
    attention: ownerItem('FUSE_PAUSED'),
    reads: { [itemsPath]: openItems({ needsYou: [ownerRow('f1', 'FUSE_PAUSED')] }) },
    lands: page('fuse-f1'),
  },
  {
    kind: 'LANDED_WITHOUT_CONFIRMATION',
    button: 'Review landing ›',
    attention: ownerItem('LANDED_WITHOUT_CONFIRMATION'),
    reads: { [itemsPath]: openItems({ needsYou: [ownerRow('l1', 'LANDED_WITHOUT_CONFIRMATION')] }) },
    lands: page('open-item-l1'),
  },
  {
    kind: 'DONE_REQUEST',
    button: 'Review done ›',
    attention: { doneRequest: { waitingSince: ago(2 * DAY) } },
    reads: {
      [itemsPath]: openItems({
        doneRequest: { itemId: 'd1', kind: 'DONE_REQUEST', waitingSince: ago(2 * DAY), doneRequest: { gaps: [] } },
      }),
    },
    lands: page('done-request'),
  },
  {
    kind: 'START_REQUEST',
    button: 'Review start ›',
    attention: { startRequest: { waitingSince: ago(2 * DAY) } },
    reads: {
      [itemsPath]: openItems({ startRequest: { itemId: 's1', kind: 'START_REQUEST', waitingSince: ago(2 * DAY) } }),
    },
    lands: `${session}?intent=start-project`,
  },
];

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;
let answers: Record<string, unknown> = {};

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
  return <output data-testid="location">{location.pathname + location.search + location.hash}</output>;
}

const location = () => mounted().querySelector('[data-testid="location"]')?.textContent;
const rows = () => [...mounted().querySelectorAll<HTMLElement>('.projects-brief-row')];
const brief = () => mounted().querySelector<HTMLElement>('.projects-brief')!;
const writes = () =>
  apiMock.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method);

async function press(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
  });
}

async function mount(): Promise<void> {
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
        <MemoryRouter initialEntries={['/projects']}>
          <ProjectsPage />
          <RouteProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  apiMock.mockReset();
  apiMock.mockImplementation((path: string, init?: { method?: string }) => {
    if (init?.method === 'POST' && /^\/projects\/[^/]+\/coordinator$/.test(path)) {
      return Promise.resolve({ sessionId: SESSION, created: false }) as Promise<never>;
    }
    if (init?.method || !(path in answers)) {
      return Promise.reject(new Error(`unstubbed endpoint: ${init?.method ?? 'GET'} ${path}`));
    }
    return Promise.resolve(answers[path]) as Promise<never>;
  });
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

function serve(cases: readonly Case[]): void {
  answers = { '/workspaces': [], '/runners': [] };
  const projects = cases.map((each, i) => {
    const id = i === 0 ? PROJECT : PROJECT.replace(/e1$/, `e${i + 2}`);
    const title = i === 0 ? TITLE : `${TITLE} ${i + 1}`;
    for (const [path, body] of Object.entries(each.reads)) answers[path.replace(PROJECT, id)] = body;
    return listRow(id, title, each.attention);
  });
  answers['/projects?status=OPEN'] = projects;
}

describe("each Brief row's button opens its item's existing review surface", () => {
  it.each(CASES)('$kind → its target', async (each) => {
    serve([each]);
    await mount();
    await waitForUi(() => expect(rows().length).toBe(1));
    const row = rows()[0]!;
    expect(row.dataset.kind).toBe(each.kind);

    const primary = row.querySelector<HTMLElement>('.projects-brief-button')!;
    expect(primary.textContent).toBe(each.button);
    // Its own focusable control, named with the project, inside a row that is not itself a link.
    expect(['A', 'BUTTON']).toContain(primary.tagName);
    expect(primary.getAttribute('aria-label')).toBe(`${each.button.replace(/ ›$/, '')}, ${TITLE}`);
    expect(row.closest('a')).toBeNull();
    expect(row.querySelectorAll('a').length + row.querySelectorAll('button').length)
      .toBe(row.querySelectorAll('.projects-brief-button, .projects-brief-secondary, .projects-brief-link').length);

    if (primary.tagName === 'A') expect(primary.getAttribute('href')).toBe(each.lands);
    await press(primary);
    await waitForUi(() => expect(location()).toBe(each.lands));
    // Pressing it decided nothing: the only write any row can send resolves the coordinator door.
    for (const [path] of writes()) expect(path).toBe(`/projects/${PROJECT}/coordinator`);
  });

  it('"Reply to coordinator" opens the project\'s coordinator conversation', async () => {
    serve([CASES[0]!]);
    await mount();
    await waitForUi(() => expect(rows().length).toBe(1));
    const reply = rows()[0]!.querySelector<HTMLElement>('.projects-brief-secondary')!;
    expect(reply.textContent).toBe('Reply to coordinator');
    expect(reply.tagName).toBe('BUTTON');
    expect(reply.getAttribute('aria-label')).toBe(`Reply to coordinator, ${TITLE}`);

    await press(reply);
    await waitForUi(() => expect(location()).toBe(session));
    expect(writes().map(([path, init]) => [path, (init as { method: string }).method])).toEqual([
      [`/projects/${PROJECT}/coordinator`, 'POST'],
    ]);
  });

  it.each([
    { label: 'Reply to coordinator', hasCoordinator: true },
    { label: 'Start a coordinator', hasCoordinator: false },
  ])('on phone, "$label" opens the coordinator conversation while primary stays accessible', async ({
    label,
    hasCoordinator,
  }) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 640px)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    serve([CASES[0]!]);
    if (!hasCoordinator) {
      const list = answers['/projects?status=OPEN'] as Record<string, unknown>[];
      list[0] = { ...list[0]!, coordinatorActivity: null };
    }
    await mount();
    await waitForUi(() => expect(brief().classList.contains('projects-brief-phone')).toBe(true));
    await waitForUi(() => expect(rows().length).toBe(1));

    const row = rows()[0]!;
    const primary = row.querySelector<HTMLElement>('.projects-brief-button')!;
    const secondary = row.querySelector<HTMLElement>('.projects-brief-secondary')!;
    expect(primary.textContent).toBe('Open ›');
    expect(primary.getAttribute('aria-label')).toBe(`Open, ${TITLE}`);
    expect(secondary.textContent).toBe(label);
    expect(secondary.getAttribute('aria-label')).toBe(`${label}, ${TITLE}`);

    await press(secondary);
    await waitForUi(() => expect(location()).toBe(session));
    expect(writes().map(([path, init]) => [path, (init as { method: string }).method])).toEqual([
      [`/projects/${PROJECT}/coordinator`, 'POST'],
    ]);
  });
});

describe('the Brief approves nothing', () => {
  it('draws no approve, confirm, start, merge or batch control of its own', async () => {
    serve(CASES);
    await mount();
    await waitForUi(() => expect(rows().length).toBeGreaterThan(0));
    // Open everything the Brief can fold away, so every control it can draw is on the page.
    for (let guard = 0; guard < 10; guard += 1) {
      const more = [...brief().querySelectorAll<HTMLElement>('.projects-brief-link')];
      if (more.length === 0) break;
      await press(more[0]!);
    }
    await waitForUi(() => expect(rows().length).toBe(CASES.length));

    // No selection: nothing to batch.
    expect(brief().querySelectorAll('input, select, textarea, [role="checkbox"], [role="switch"]').length).toBe(0);

    const controls = [...brief().querySelectorAll<HTMLElement>('a, button, [role="button"], [role="menuitem"]')];
    const doors = controls.filter((el) => el.closest('.projects-brief-row'));
    // Every control on a row is one of its two doors: the item's review surface or the coordinator.
    for (const el of doors) {
      expect(el.matches('.projects-brief-button, .projects-brief-secondary')).toBe(true);
    }
    // Nothing anywhere on the Brief is worded as a decision taken here.
    const decision = /^(approve|confirm|accept|start|merge|land|resolve|record|mark|batch|select|dismiss)\b/i;
    for (const el of controls) {
      const words = el.textContent?.trim() ?? '';
      if (words === 'Start a coordinator') continue; // the coordinator door, §13.4
      // The many state's kind chips ("Start 3", "Merge 1", §13.7) filter the rows in place: a toggle,
      // not a decision.
      if (el.matches('.projects-brief-chip')) {
        expect(el.getAttribute('aria-pressed')).toMatch(/^(true|false)$/);
        continue;
      }
      expect(words).not.toMatch(decision);
      expect(words).not.toMatch(/\b(all|batch)\b.*\b(approve|accept|merge|start)/i);
    }

    // Pressing every door writes nothing but the coordinator resolve.
    for (const el of doors.filter((each) => each.tagName === 'BUTTON')) await press(el);
    await waitForUi(() => expect(writes().length).toBeGreaterThan(0));
    for (const [path, init] of writes()) {
      expect(path).toMatch(/^\/projects\/[^/]+\/coordinator$/);
      expect((init as { method: string }).method).toBe('POST');
    }
  });
});
