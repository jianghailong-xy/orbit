// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  timelineMarkerId,
  type OpenItemChat,
  type ProjectOpenItemRow,
  type ProjectPromotionView,
  type SessionPermissionModeChange,
  type TimelineMarker,
} from '@orbit/shared';
import type { Runner } from './TasksSidePanel';
import { MOBILE_QUERY } from '../lib/useMediaQuery';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    getSession: vi.fn(),
    getSessionEventPage: vi.fn(),
    getSessionEventPageAround: vi.fn(),
    getSessionEventPageAfter: vi.fn(),
    getSessionPermissionModeChanges: vi.fn(),
    listApprovals: vi.fn(),
  };
});

vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const {
  api,
  getSession,
  getSessionEventPage,
  getSessionEventPageAround,
  getSessionEventPageAfter,
  getSessionPermissionModeChanges,
  listApprovals,
} = await import('../api');
const apiMock = vi.mocked(api);
const getSessionMock = vi.mocked(getSession);
const pageMock = vi.mocked(getSessionEventPage);
const aroundMock = vi.mocked(getSessionEventPageAround);
const afterMock = vi.mocked(getSessionEventPageAfter);
const modeChangesMock = vi.mocked(getSessionPermissionModeChanges);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-000000000071';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000072');
const COORDINATOR_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000073');
const PROJECT_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000074');
const SOURCE_PROJECT_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000075');
const TASK_ITEM = encodeId('0195c0de-0000-7000-8000-000000000076');
const UNPROJECTED_ITEM = encodeId('0195c0de-0000-7000-8000-000000000077');
const PROMOTION_ID = encodeId('0195c0de-0000-7000-8000-000000000078');
const CROSSING_ID = encodeId('0195c0de-0000-7000-8000-000000000079');
const TASK_ID = encodeId('0195c0de-0000-7000-8000-00000000007a');

const RUNNER: Runner = {
  id: RUNNER_ID,
  name: 'ws-01',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
  modelCatalog: {
    claude: [
      {
        value: 'claude-opus-5-5',
        label: 'Opus 5.5',
        permissionModes: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
      },
    ],
  },
} as unknown as Runner;

const BASE_SESSION = {
  id: COORDINATOR_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  projectId: PROJECT_PUBLIC,
  projectTitle: 'Timeline markers migration',
  title: 'Coordinator session',
  status: 'AWAITING_INPUT',
  runStatus: 'AWAITING_INPUT',
  runState: 'AWAITING_INPUT',
  lifecycleState: 'OPEN',
  provider: 'claude',
  engine: 'claude',
  model: 'claude-opus-5-5',
  permissionMode: 'auto',
  actualPermissionMode: 'auto',
  actualPermissionModeAt: '2026-09-11T03:15:00.000Z',
  createdAt: '2026-09-09T00:00:00.000Z',
  updatedAt: '2026-09-11T03:15:00.000Z',
};

const CHAT: OpenItemChat = { sessionId: COORDINATOR_PUBLIC, stage: 'WITH_OWNER', refusal: null };

const ESCALATED_ROW: ProjectOpenItemRow = {
  itemId: TASK_ITEM,
  kind: 'TASK_FAILED',
  title: 'Task failed: migrate timeline placement',
  detailLine: 'acceptance check exited 1',
  assignee: 'OWNER',
  assigneeReason: 'ESCALATED',
  waitingSince: '2026-09-11T01:00:00.000Z',
  escalateAt: null,
  escalatedAt: '2026-09-11T01:05:00.000Z',
  taskId: TASK_ID,
  sessionId: null,
  promotionId: null,
  fuseEpisodeId: null,
  delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
  actions: ['ASK_COORDINATOR_AGAIN', 'OPEN_TASK_SESSION', 'CANCEL_TASK'],
  question: null,
  facts: null,
  handling: null,
  outcome: null,
  chat: CHAT,
};

const MERGED_PROMOTION: ProjectPromotionView = {
  promotionId: PROMOTION_ID,
  state: 'MERGED',
  sourceKind: 'PROJECT_BRANCH',
  sourceRef: 'project/timeline-markers',
  sourceSha: 'a'.repeat(40),
  upstreamRef: 'main',
  commitsAhead: 2,
  filesChanged: 5,
  taskIds: [TASK_ID],
  tasks: [{ taskId: TASK_ID, title: 'Tier 2 Web markers' }],
  checks: [],
  conflicts: [],
  upstreamShaChecked: 'b'.repeat(40),
  upstream: { syncedAt: null, conflicts: false },
  landsTreeSha: null,
  landsAs: 'MERGE_COMMIT',
  askedAt: '2026-09-10T01:00:00.000Z',
  recheckedAt: null,
  recheck: null,
  decidedAt: '2026-09-10T01:05:00.000Z',
  merged: {
    sha: 'c'.repeat(40),
    at: '2026-09-10T01:05:00.000Z',
    by: 'OWNER',
  },
};

const userEv = (seq: number, text: string, ts: string) => ({
  seq,
  type: 'user',
  turnId: `turn-${seq}`,
  ts,
  payload: { text },
});

const assistantEv = (seq: number, text: string, ts: string) => ({
  seq,
  type: 'assistant',
  turnId: `turn-${seq - 1}`,
  ts,
  payload: { text },
});

class FakeEventSource {
  static open: FakeEventSource[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.open.push(this);
  }
  close() {
    this.closed = true;
  }
}

let openItems: {
  needsYou: ProjectOpenItemRow[];
  withCoordinator: ProjectOpenItemRow[];
  settled: ProjectOpenItemRow[];
};
let mergedPromotions: ProjectPromotionView[];
let crossings: Array<Record<string, unknown>>;
let sessionDetail: Record<string, unknown>;
let postedRequests: Array<{ path: string; body: unknown }>;
let scrolledTo: Element[];
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};

const waitForUi = async (assertion: () => void): Promise<void> => {
  const deadline = Date.now() + 8_000;
  for (;;) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
};

async function mount(route: string): Promise<void> {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  container = document.createElement('div');
  root = createRoot(container);
  document.body.appendChild(container);
  const nextClient = client;
  const nextRoot = root;
  await act(async () => {
    nextRoot.render(
      <QueryClientProvider client={nextClient}>
        <MemoryRouter initialEntries={[route]}>
          <WorkspaceView runner={RUNNER} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  FakeEventSource.open = [];
  openItems = { needsYou: [], withCoordinator: [], settled: [] };
  mergedPromotions = [];
  crossings = [];
  sessionDetail = { ...BASE_SESSION };
  postedRequests = [];
  scrolledTo = [];
  Element.prototype.scrollIntoView = function scrollIntoViewStub() {
    scrolledTo.push(this);
  };
  HTMLElement.prototype.scrollTo = function scrollToStub() {};
  focusManager.setFocused(false);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false && query === MOBILE_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));

  apiMock.mockReset();
  getSessionMock.mockReset();
  pageMock.mockReset();
  aroundMock.mockReset();
  afterMock.mockReset();
  afterMock.mockImplementation(() => new Promise(() => {}));
  modeChangesMock.mockReset();
  vi.mocked(listApprovals).mockReset();
  vi.mocked(listApprovals).mockResolvedValue([]);

  getSessionMock.mockImplementation(async () => sessionDetail as never);
  apiMock.mockImplementation(((path: string, init?: { method?: string; body?: unknown }) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (init?.method === 'POST') {
      postedRequests.push({
        path,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      });
      if ((path.includes('/handoffs/') || path.includes('/crossings/')) && path.endsWith('/decision')) {
        return reply({ ok: true });
      }
    }
    if (path === `/projects/${PROJECT_PUBLIC}`) {
      return reply({
        id: PROJECT_PUBLIC,
        title: 'Timeline markers migration',
        status: 'OPEN',
        coordinatorEnabled: true,
        coordinatorSessionId: COORDINATOR_PUBLIC,
        startedAt: '2026-09-09T00:00:00.000Z',
        _count: { tasks: 1 },
        acceptanceCriteriaItems: [],
      });
    }
    if (path === `/projects/${PROJECT_PUBLIC}/open-items`) return reply(openItems);
    if (path === `/projects/${PROJECT_PUBLIC}/promotions/current`) return reply(null);
    if (path === `/projects/${PROJECT_PUBLIC}/promotions/merged`) return reply(mergedPromotions);
    if (path === `/projects/${PROJECT_PUBLIC}/acceptance/confirmation`) return reply(null);
    if (path === `/projects/${PROJECT_PUBLIC}/acceptance/criteria-decisions/pending`) {
      return reply({
        readAt: '2026-09-11T03:15:00.000Z',
        projectId: PROJECT_PUBLIC,
        count: 0,
        oldestAgeSeconds: null,
        decidableCount: 0,
        pending: [],
        settled: [],
      });
    }
    if (path === `/projects/${PROJECT_PUBLIC}/handoffs`) {
      return reply(crossings);
    }
    if (path === `/sessions/${COORDINATOR_PUBLIC}/task-moves`) {
      return reply([]);
    }
    if (path === `/sessions/${COORDINATOR_PUBLIC}/schedule-cards`) {
      return reply({ cards: [], records: [], change: null });
    }
    if (path.startsWith('/owner-requests')) {
      return reply({ requests: [] });
    }
    if (path === '/users/me') {
      return reply({
        id: 'user-1',
        email: 'reader@example.com',
        name: 'Reader',
        createdAt: '2026-01-01T00:00:00Z',
        preferences: {},
      });
    }
    if (path === '/workspaces') {
      return reply([
        {
          id: WORKSPACE_PUBLIC,
          name: 'orbit',
          runnerId: RUNNER_ID,
          createdAt: '2026-01-01T00:00:00Z',
          lastProvider: 'claude',
        },
      ]);
    }
    if (path.startsWith(`/sessions/${COORDINATOR_PUBLIC}`)) {
      if (path.includes('/turns')) return reply([]);
      if (path.includes('/approvals')) return reply([]);
      if (path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) {
        return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      }
      if (path.includes('/diff')) return reply({ files: [] });
      return reply(sessionDetail);
    }
    if (path.startsWith('/sessions')) return reply([sessionDetail]);
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({
        decidingSessionId: COORDINATOR_PUBLIC,
        count: 0,
        oldestAgeSeconds: null,
        pending: [],
        waitingOnYou: [],
      });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  }) as unknown as typeof api);
});

afterEach(async () => {
  const activeRoot = root;
  root = null;
  if (activeRoot) {
    await act(async () => activeRoot.unmount());
  }
  container?.remove();
  container = null;
  client?.clear();
  client = null;
  vi.unstubAllGlobals();
});

describe('Tier 2 Web server-projected timeline markers & ?around= navigation', { timeout: 60_000 }, () => {
  it('places markers strictly by server afterSeq across tail and loadOlder without client timestamp joins', async () => {
    const unprojectedSettled: ProjectOpenItemRow = {
      ...ESCALATED_ROW,
      itemId: UNPROJECTED_ITEM,
      title: 'Unprojected item should not join by clock',
      escalatedAt: '2026-09-11T03:11:00.000Z',
      outcome: { state: 'RESOLVED', resolution: 'HANDLED', at: '2026-09-11T03:12:00.000Z' },
    };
    // ESCALATED_ROW's timestamp (01:05Z) is older than seq 201 (03:10Z), so a client timestamp join
    // would place it at 'head' — whereas the server marker explicitly places it at afterSeq: 202.
    openItems = {
      needsYou: [ESCALATED_ROW],
      withCoordinator: [],
      settled: [unprojectedSettled],
    };
    mergedPromotions = [MERGED_PROMOTION];

    const tailMarkers: TimelineMarker[] = [
      {
        id: timelineMarkerId('open_item', TASK_ITEM),
        kind: 'open_item',
        refId: TASK_ITEM,
        at: ESCALATED_ROW.escalatedAt!,
        afterSeq: 202,
        summary: { title: ESCALATED_ROW.title, live: true },
      },
    ];
    const olderMarkers: TimelineMarker[] = [
      {
        id: timelineMarkerId('promotion_receipt', PROMOTION_ID),
        kind: 'promotion_receipt',
        refId: PROMOTION_ID,
        at: MERGED_PROMOTION.merged!.at,
        afterSeq: 'head',
        summary: { title: 'Merged to main', outcome: 'MERGED' },
      },
    ];

    let resolveOlderPage: (() => void) | null = null;
    pageMock.mockImplementation(async (_id, opts) => {
      if (opts?.before !== undefined) {
        await new Promise<void>((resolve) => {
          resolveOlderPage = resolve;
        });
        return {
          events: [
            userEv(1, 'opening question', '2026-09-10T02:00:00.000Z'),
            assistantEv(2, 'opening answer', '2026-09-10T02:01:00.000Z'),
          ],
          hasMore: false,
          before: null,
          after: 2,
          markers: olderMarkers,
        };
      }
      return {
        events: [
          userEv(201, 'tail question one', '2026-09-11T03:10:00.000Z'),
          assistantEv(202, 'tail answer one', '2026-09-11T03:11:00.000Z'),
          userEv(203, 'tail question two', '2026-09-11T03:14:00.000Z'),
        ],
        hasMore: true,
        before: 201,
        after: null,
        markers: tailMarkers,
      };
    });

    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(mounted().querySelector(`[data-open-item="${TASK_ITEM}"]`)).not.toBeNull();
    });

    const card = mounted().querySelector<HTMLElement>(`[data-open-item="${TASK_ITEM}"]`)!;
    const seq202 = mounted().querySelector<HTMLElement>('[data-seq="202"]')!;
    const seq203 = mounted().querySelector<HTMLElement>('[data-seq="203"]')!;
    // Placed strictly after seq 202 and before seq 203, ignoring ESCALATED_ROW's 01:05Z timestamp.
    expect(seq202.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(seq203) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Unprojected settled row and unloaded page-1 head promotion receipt are NOT rendered on the tail page.
    expect(mounted().querySelector(`[data-open-item="${UNPROJECTED_ITEM}"]`)).toBeNull();
    expect(mounted().querySelector('[id^="promotion-receipt-"]')).toBeNull();

    // Once loadOlder resolves page 1, olderMarkers ('head') merges with tailMarkers without duplication.
    await waitForUi(() => expect(resolveOlderPage).not.toBeNull());
    await act(async () => {
      resolveOlderPage!();
    });

    await waitForUi(() => {
      expect(mounted().querySelector('[id^="promotion-receipt-"]')).not.toBeNull();
    });
    const receipt = mounted().querySelector<HTMLElement>('[id^="promotion-receipt-"]')!;
    const seq1 = mounted().querySelector<HTMLElement>('[data-seq="1"]')!;
    expect(receipt.compareDocumentPosition(seq1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mounted().querySelectorAll(`[data-open-item="${TASK_ITEM}"]`)).toHaveLength(1);
  });

  it('hydrates live crossingKey capability tokens from the control-plane door while placing by marker afterSeq', async () => {
    const batchRefId = `crossing-batch-${CROSSING_ID}`;
    crossings = [
      {
        id: '0195c0de-0000-7000-8000-000000000079',
        publicId: CROSSING_ID,
        kind: 'FILE_TASK',
        state: 'PENDING',
        fromProjectId: '0195c0de-0000-7000-8000-000000000075',
        toProjectId: '0195c0de-0000-7000-8000-000000000074',
        toProjectPublicId: PROJECT_PUBLIC,
        requestedBySessionId: COORDINATOR_PUBLIC,
        requestedAt: '2026-09-11T02:00:00.000Z',
        decidedAt: null,
        expiresAt: null,
        subjectTaskId: null,
        subjectTask: null,
        requestedCriterion: null,
        withdrawnCriterion: null,
        title: 'Add cross-project verification task',
        reason: 'Needs coordinated check',
        crossingKey: 'xk_door_hydrated_capability',
        fromProject: { title: 'Source project', status: 'OPEN' },
        toProject: { title: 'Timeline markers migration', status: 'OPEN' },
      },
    ];

    pageMock.mockResolvedValue({
      events: [
        userEv(10, 'first turn', '2026-09-11T03:00:00.000Z'),
        assistantEv(11, 'first reply', '2026-09-11T03:01:00.000Z'),
      ],
      hasMore: false,
      before: null,
      after: null,
      markers: [
        {
          id: timelineMarkerId('crossing_batch', batchRefId),
          kind: 'crossing_batch',
          refId: batchRefId,
          at: '2026-09-11T02:00:00.000Z',
          afterSeq: 10,
          // Sanitized page marker carries zero crossingKey / secret tokens.
          summary: { title: 'File this task here?', outcome: 'PENDING', live: true },
        },
      ],
    });

    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(mounted().querySelector(`[data-crossing-batch="${batchRefId}"]`)).not.toBeNull();
    });

    const wrap = mounted().querySelector<HTMLElement>(`[data-crossing-batch="${batchRefId}"]`)!;
    const seq10 = mounted().querySelector<HTMLElement>('[data-seq="10"]')!;
    const seq11 = mounted().querySelector<HTMLElement>('[data-seq="11"]')!;
    expect(seq10.compareDocumentPosition(wrap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(wrap.compareDocumentPosition(seq11) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Open the ReviewCard dialog and click Approve to verify the door's crossingKey is posted.
    const previewBtn = wrap.querySelector<HTMLButtonElement>('.review-card-preview')!;
    await act(async () => {
      previewBtn.click();
    });
    const approveBtn = await (async () => {
      let btn: HTMLButtonElement | undefined;
      await waitForUi(() => {
        btn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
          b.textContent?.includes('Approve'),
        );
        expect(btn).toBeTruthy();
      });
      return btn!;
    })();
    await act(async () => {
      approveBtn.click();
    });
    await waitForUi(() => {
      expect(
        postedRequests.some(
          (req) =>
            req.path === `/projects/${PROJECT_PUBLIC}/handoffs/${CROSSING_ID}/decision`
            && (req.body as { acknowledgedCrossingKey?: string })?.acknowledgedCrossingKey === 'xk_door_hydrated_capability',
        ),
      ).toBe(true);
    });
  });

  it('opens pre-window blockers via ?around=<markerId> from DecisionRail and merges markers across loadNewer', async () => {
    const newerSettled: ProjectOpenItemRow = {
      ...ESCALATED_ROW,
      itemId: UNPROJECTED_ITEM,
      title: 'Later resolved item on newer page',
      escalatedAt: '2026-09-11T02:00:00.000Z',
      outcome: { state: 'RESOLVED', resolution: 'HANDLED', at: '2026-09-11T02:05:00.000Z' },
    };
    openItems = { needsYou: [ESCALATED_ROW], withCoordinator: [], settled: [newerSettled] };
    pageMock.mockImplementation(async (_id, opts) => {
      // Keep any background scrollTop=0 older-page probe pending so the test stays on the tail page until clicked.
      if (opts?.before !== undefined) return new Promise(() => {});
      return {
        events: [
          userEv(300, 'recent tail prompt', '2026-09-11T03:10:00.000Z'),
          assistantEv(301, 'recent tail reply', '2026-09-11T03:11:00.000Z'),
        ],
        hasMore: true,
        before: 300,
        after: null,
        markers: [],
      };
    });
    let resolveNewer: (() => void) | null = null;
    afterMock.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        resolveNewer = resolve;
      });
      return {
        events: [
          assistantEv(14, 'later reply after newer page', '2026-09-11T02:01:00.000Z'),
        ],
        before: 11,
        after: null,
        markers: [
          {
            id: timelineMarkerId('open_item', UNPROJECTED_ITEM),
            kind: 'open_item',
            refId: UNPROJECTED_ITEM,
            at: newerSettled.escalatedAt!,
            afterSeq: 14,
            summary: { title: newerSettled.title, outcome: 'HANDLED' },
          },
        ],
      };
    });
    aroundMock.mockResolvedValue({
      events: [
        userEv(11, 'early prompt', '2026-09-11T01:04:00.000Z'),
        assistantEv(12, 'early reply before escalation', '2026-09-11T01:04:30.000Z'),
        userEv(13, 'follow-up after escalation', '2026-09-11T01:06:00.000Z'),
      ],
      hasMore: true,
      before: 11,
      after: 13,
      anchor: {
        kind: 'marker',
        id: timelineMarkerId('open_item', TASK_ITEM),
        seq: 12,
        afterSeq: 12,
      },
      markers: [
        {
          id: timelineMarkerId('open_item', TASK_ITEM),
          kind: 'open_item',
          refId: TASK_ITEM,
          at: ESCALATED_ROW.escalatedAt!,
          afterSeq: 12,
          summary: { title: ESCALATED_ROW.title, live: true },
        },
      ],
    });

    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    // Pre-window exception is not mounted on the tail page, but DecisionRail points up (`↑`) to it.
    let stripBtn: HTMLButtonElement | null = null;
    await waitForUi(() => {
      stripBtn = mounted().querySelector<HTMLButtonElement>('.decision-strip-line');
      expect(stripBtn).not.toBeNull();
      expect(stripBtn?.textContent).toContain('↑');
    });
    expect(mounted().querySelector(`[data-open-item="${TASK_ITEM}"]`)).toBeNull();

    // Clicking DecisionRail jumps straight via ?around=open_item:<itemId> without manual 200-event paging.
    pageMock.mockClear();
    await act(async () => {
      stripBtn!.click();
    });
    await waitForUi(() => {
      expect(aroundMock).toHaveBeenCalledWith(
        COORDINATOR_PUBLIC,
        timelineMarkerId('open_item', TASK_ITEM),
        expect.objectContaining({ limit: 200 }),
      );
      expect(mounted().querySelector(`[data-open-item="${TASK_ITEM}"]`)).not.toBeNull();
    });
    expect(pageMock.mock.calls.filter(([, opts]) => opts?.before !== undefined)).toHaveLength(0);

    const card = mounted().querySelector<HTMLElement>(`[data-open-item="${TASK_ITEM}"]`)!;
    const seq12 = mounted().querySelector<HTMLElement>('[data-seq="12"]')!;
    const seq13 = mounted().querySelector<HTMLElement>('[data-seq="13"]')!;
    expect(seq12.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(seq13) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scrolledTo.some((el) => el.getAttribute('data-open-item') === TASK_ITEM)).toBe(true);

    // Resolve loadNewer from the detached ?around= window and verify newer page.markers merge in cleanly.
    await waitForUi(() => expect(resolveNewer).not.toBeNull());
    await act(async () => {
      resolveNewer!();
    });
    await waitForUi(() => {
      expect(mounted().querySelector(`[data-open-item="${UNPROJECTED_ITEM}"]`)).not.toBeNull();
    });
    expect(mounted().querySelectorAll(`[data-open-item="${TASK_ITEM}"]`)).toHaveLength(1);
  });

  it('opens pre-window /sessions/:id?item=<itemId> deep links directly via ?around=open_item:<itemId>', async () => {
    openItems = { needsYou: [ESCALATED_ROW], withCoordinator: [], settled: [] };
    pageMock.mockResolvedValue({
      events: [
        userEv(300, 'recent tail prompt', '2026-09-11T03:10:00.000Z'),
        assistantEv(301, 'recent tail reply', '2026-09-11T03:11:00.000Z'),
      ],
      hasMore: true,
      before: 300,
      after: null,
      markers: [],
    });
    aroundMock.mockResolvedValue({
      events: [
        userEv(11, 'early prompt', '2026-09-11T01:04:00.000Z'),
        assistantEv(12, 'early reply before escalation', '2026-09-11T01:04:30.000Z'),
      ],
      hasMore: true,
      before: 11,
      after: 12,
      anchor: {
        kind: 'marker',
        id: timelineMarkerId('open_item', TASK_ITEM),
        seq: 12,
        afterSeq: 12,
      },
      markers: [
        {
          id: timelineMarkerId('open_item', TASK_ITEM),
          kind: 'open_item',
          refId: TASK_ITEM,
          at: ESCALATED_ROW.escalatedAt!,
          afterSeq: 12,
          summary: { title: ESCALATED_ROW.title, live: true },
        },
      ],
    });

    await mount(`/sessions/${COORDINATOR_PUBLIC}?item=${TASK_ITEM}`);
    await waitForUi(() => {
      expect(aroundMock).toHaveBeenCalledWith(
        COORDINATOR_PUBLIC,
        timelineMarkerId('open_item', TASK_ITEM),
        expect.objectContaining({ limit: 200 }),
      );
      expect(mounted().querySelector(`[data-open-item="${TASK_ITEM}"]`)).not.toBeNull();
      expect(scrolledTo.some((el) => el.getAttribute('data-open-item') === TASK_ITEM)).toBe(true);
    });
  });

  it('skips /permission-mode-changes side-pagination when /events/page supplies permission_mode_change markers', async () => {
    const detailChanges: SessionPermissionModeChange[] = [
      {
        seq: 52,
        fromMode: 'plan',
        toMode: 'auto',
        cause: 'OWNER_PICK',
        client: 'web',
        at: '2026-09-11T03:12:00.000Z',
      },
    ];
    sessionDetail = {
      ...BASE_SESSION,
      permissionModeChanges: detailChanges,
      permissionModeChangesHasMore: true,
    };

    let resolveOlder: (() => void) | null = null;
    pageMock.mockImplementation(async (_id, opts) => {
      if (opts?.before !== undefined) {
        await new Promise<void>((resolve) => {
          resolveOlder = resolve;
        });
        return {
          events: [
            userEv(1, 'initial prompt', '2026-09-11T01:00:00.000Z'),
            assistantEv(2, 'initial reply', '2026-09-11T01:02:00.000Z'),
          ],
          hasMore: false,
          before: null,
          after: 2,
          markers: [
            {
              id: timelineMarkerId('permission_mode_change', '1'),
              kind: 'permission_mode_change',
              refId: '1',
              at: '2026-09-11T01:00:05.000Z',
              afterSeq: 1,
              summary: {
                title: 'Permission mode changed to auto',
                outcome: 'auto',
                meta: { seq: 1, fromMode: null, toMode: 'auto', cause: 'CLAIM' },
              },
            },
            {
              id: timelineMarkerId('permission_mode_change', '2'),
              kind: 'permission_mode_change',
              refId: '2',
              at: '2026-09-11T01:01:00.000Z',
              afterSeq: 1,
              summary: {
                title: 'Permission mode changed to plan',
                outcome: 'plan',
                meta: { seq: 2, fromMode: 'auto', toMode: 'plan', cause: 'OWNER_PICK', client: 'ios' },
              },
            },
          ],
        };
      }
      return {
        events: [
          userEv(50, 'later prompt', '2026-09-11T03:10:00.000Z'),
          assistantEv(51, 'later reply', '2026-09-11T03:15:00.000Z'),
        ],
        hasMore: true,
        before: 50,
        after: null,
        markers: [
          {
            id: timelineMarkerId('permission_mode_change', '52'),
            kind: 'permission_mode_change',
            refId: '52',
            at: '2026-09-11T03:12:00.000Z',
            afterSeq: 50,
            summary: {
              title: 'Permission mode changed to auto',
              outcome: 'auto',
              meta: { seq: 52, fromMode: 'plan', toMode: 'auto', cause: 'OWNER_PICK', client: 'web' },
            },
          },
        ],
      };
    });

    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(mounted().querySelectorAll('.chat-mode-line')).toHaveLength(1);
    });
    expect(modeChangesMock).not.toHaveBeenCalled();

    // Load the older page: older permission_mode_change markers render without calling /permission-mode-changes.
    await waitForUi(() => expect(resolveOlder).not.toBeNull());
    await act(async () => {
      resolveOlder!();
    });

    await waitForUi(() => {
      expect(mounted().querySelectorAll('.chat-mode-line')).toHaveLength(2);
    });
    expect(modeChangesMock).not.toHaveBeenCalled();
  });
});
