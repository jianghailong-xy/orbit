// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timelineMarkerId, type ProjectOpenItemRow, type ProjectPromotionView } from '@orbit/shared';
import type { Runner } from './TasksSidePanel';
import { MERGED_HEADING, RESOLVING } from './ProjectPromotionCard';
import { createTimelinePlacementSource, placeTimelineMarker } from '../lib/decisionReceipt';

/**
 * WHERE A PROMOTION'S CARD IS DRAWN IN THE CONVERSATION, WHICH IS A QUESTION ABOUT A MOMENT.
 *
 * Two of §3.3's four states are not questions, and both were drawn by the pane's card strip, from
 * `/promotions/current` — the slot where the cards that ask something NOW live. Pinned there they
 * sat at the bottom of the conversation for as long as they stood: under every later message, in a
 * conversation started afterwards, days later. The owner reported it twice — of the merge receipt on
 * 2026-09-21 ("fixed at the bottom of the conversation": it belongs where the merge happened) and of
 * the blocked candidate on 2026-09-24. Once the branch was offered again the same strip described a
 * different merge in the same place, which is the second half of the same defect.
 *
 * Each is a fact about a moment, and each is drawn at it with `decisionReceiptAnchor` — the rule the
 * criteria, evidence, owner and settlement receipts beside them are drawn by (`promotionRecordMoment`
 * is where the moment comes from): a merge from `merged_at` on a row that is terminal and guarded
 * (`project_promotion_terminal_guard`), a blocked candidate from `decided_at`, the instant a check
 * refused it. Only the view can place either: where a moment falls among the events is a fact about
 * a transcript that moves, and off a read that is not the one the live candidate comes from.
 *
 * A blocked candidate is the one that is still LIVE there — the row says who is on it and for how
 * long — so it is the card itself, rebuilt on every poll, where the merge leaves a read-only
 * receipt. The strip keeps what is asking (READY) and what is under way (CONFIRMED, RECHECKING).
 *
 * AS ONE LINE (owner decision 2026-10-06). The merge's card lives on the project's sessions view;
 * the conversation keeps, at each of these places, one line that says the card's state and opens
 * the card itself as its review. What is asserted below is where the LINE sits, and what the card
 * it opens says.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  // Both call the module-local `api`, so replacing the exported one alone would not reach them.
  return { ...actual, api: vi.fn(), getSessionEventPage: vi.fn(), listApprovals: vi.fn() };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSessionEventPage, listApprovals } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-000000000051';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000052');
const COORDINATOR_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000053');
const PROJECT_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000054');
const ORDINARY_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000055');
const PROMOTION_ID = '3fFMHLbE7JTsr3vHFOzIDM';
const NEXT_PROMOTION_ID = '3fFMHLbE7JTsr3vHFOzIDN';
/** The commit the merge put on main, and the one a later candidate would put there instead. */
const MERGED_SHA = 'd0bae85bc5c687634550ae95bb5a0e4f749f3560';
const NEXT_SOURCE_SHA = 'a286c7a060e3a836ac2b6159cf138b54f584093b';
/** The opening event is at 03:10:00 and the merge at :30 past it, so where the record belongs is a
 *  fact about the transcript rather than about which poll happened to land first. */
const OPENING_AT = '2026-09-11T03:10:00Z';
const MERGED_AT = '2026-09-11T03:10:30Z';
/** Between the opening event and the notes below, so a blocked candidate has an event to land
 *  after — the moment is what places it, not the poll that happened to bring the read back. */
const BLOCKED_AT = '2026-09-11T03:10:45Z';
const LATER_AT = '2026-09-11T03:12:00Z';

const RUNNER = {
  id: RUNNER_ID,
  name: 'mac-01',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

function conversation(id: string, projectId: string | null, title: string) {
  return {
    id,
    workspaceId: WORKSPACE_PUBLIC,
    runnerId: RUNNER_ID,
    projectId,
    title,
    status: 'RUNNING',
    runStatus: 'RUNNING',
    runState: 'RUNNING',
    engineTurnActive: true,
    provider: 'claude',
    // Created before every record these tests place (handoff v2 §4: one stamped before it is not drawn).
    createdAt: '2026-09-09T00:00:00Z',
    updatedAt: '2026-09-11T03:10:00Z',
  };
}

/** The project's coordinator conversation, and a conversation that coordinates nothing. */
const COORDINATOR = conversation(COORDINATOR_PUBLIC, PROJECT_PUBLIC, 'coordinating the merge');
const ORDINARY = conversation(ORDINARY_PUBLIC, null, 'an ordinary conversation');
const NOTE: Record<string, string> = {
  [COORDINATOR_PUBLIC]: 'coordinator note',
  [ORDINARY_PUBLIC]: 'ordinary note',
};

/** A merge that happened at `at`, as `/promotions/merged` serves one: terminal, and its own. */
function merged(over: Partial<ProjectPromotionView> = {}): ProjectPromotionView {
  return {
    promotionId: PROMOTION_ID,
    state: 'MERGED',
    sourceKind: 'PROJECT_BRANCH',
    sourceRef: 'project/34ODoUKJGEsfbgcJDGS4q',
    sourceSha: 'c9bb07c5d58ca13c1ac116b3b567cf12af6712ae',
    upstreamRef: 'main',
    commitsAhead: 3,
    filesChanged: 12,
    tasks: [{ taskId: '34OEE9DwfWYjo3aRFuBgo', title: 'the exception card’s action row' }],
    taskIds: ['34OEE9DwfWYjo3aRFuBgo'],
    checks: [],
    conflicts: [],
    upstreamShaChecked: '9a1b2c3d4e5f60718293a4b5c6d7e8f901234567',
    upstream: { syncedAt: null, conflicts: false },
    landsTreeSha: null,
    landsAs: 'MERGE_COMMIT',
    askedAt: '2026-09-11T03:00:00Z',
    recheckedAt: null,
    recheck: null,
    decidedAt: MERGED_AT,
    merged: { sha: MERGED_SHA, byUserId: 'user-1', at: MERGED_AT, automatic: false, revert: null },
    ...over,
  };
}

/** The next candidate: state A, asking, and about a different commit than the one that landed. */
function candidate(over: Partial<ProjectPromotionView> = {}): ProjectPromotionView {
  return merged({
    promotionId: NEXT_PROMOTION_ID,
    state: 'READY',
    sourceSha: NEXT_SOURCE_SHA,
    commitsAhead: 7,
    askedAt: '2026-09-11T03:20:00Z',
    decidedAt: null,
    merged: null,
    ...over,
  });
}

/** And the candidate a check refused at `BLOCKED_AT`: state D, which is what the conversation draws
 *  at that moment. Its checks came back empty with nothing in `conflicts`, which is the shape a
 *  landing job that never got as far as a merge leaves (`blockPromotion`) — the real one, 2026-09-24. */
function blocked(over: Partial<ProjectPromotionView> = {}): ProjectPromotionView {
  return candidate({
    state: 'BLOCKED',
    sourceKind: 'TASK_BRANCH',
    sourceRef: 'orbit/runner-web-714027',
    askedAt: BLOCKED_AT,
    decidedAt: BLOCKED_AT,
    ...over,
  });
}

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

/** What a blocked candidate's item says, for the row the card draws its `Who` line from. */
function blockedItem(over: Partial<ProjectOpenItemRow> = {}): ProjectOpenItemRow {
  return {
    itemId: '4BLRNxGq7TOI1lIiOh4g1j',
    kind: 'INTEGRATION_ERROR',
    title: 'Integration error: merging the project branch into main',
    detailLine: 'the job ended with SOURCE_BRANCH_MISSING',
    assignee: 'COORDINATOR',
    assigneeReason: 'DEFAULT',
    waitingSince: BLOCKED_AT,
    escalateAt: null,
    escalatedAt: null,
    taskId: null,
    sessionId: null,
    promotionId: NEXT_PROMOTION_ID,
    fuseEpisodeId: null,
    delivery: { state: 'DELIVERED', sessionId: COORDINATOR_PUBLIC, at: BLOCKED_AT },
    actions: ['OPEN_COORDINATOR'],
    question: null,
    facts: null,
    ...over,
  };
}

/** Every path the page asked the api for, in order, and the ones nothing answered for. */
const requested: string[] = [];
const unstubbed: string[] = [];
/** What the two promotion doors serve. Reset per case like every other stub. */
let currentPromotion: ProjectPromotionView | null = null;
let mergesOnRecord: ProjectPromotionView[] = [];
let openItemRows: { needsYou: ProjectOpenItemRow[]; withCoordinator: ProjectOpenItemRow[] } = {
  needsYou: [],
  withCoordinator: [],
};
let mergedReads = 0;
let currentReads = 0;
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};
const count = (selector: string): number => mounted().querySelectorAll(selector).length;
/** The merge's record in the conversation: its line, which is the row drawn in the flow. */
const record = (): HTMLElement | null =>
  mounted().querySelector<HTMLElement>('[id^="promotion-receipt-"]');
/** How many records the conversation draws — lines, since the receipt is the review each opens. */
const recordLines = (): number => count('.promotion-line.is-receipt');
/** The receipt a record's line opens, kept mounted behind it. */
const receiptOpened = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('.project-promotion-receipt');
/** The candidate's line in the conversation; the full card is the review it opens. */
const promotionPreview = (): HTMLElement | null =>
  mounted().querySelector<HTMLElement>(`#promotion-${NEXT_PROMOTION_ID}`);
/** Every promotion form or receipt, including the form opened from a compact preview. */
const cardsOfState = (state: string): number =>
  document.querySelectorAll(`.project-promotion[data-state="${state}"]`).length;

const waitForUi = async (assertion: () => void): Promise<void> => {
  // The act environment is off while the window is waited out, as RTL's own asyncWrapper
  // does it: React queues every render scheduled inside an in-flight act callback and flushes
  // none of them until that callback settles, so a page that answers inside the window can
  // never draw what the window exists to see — the wait times out with the data already in
  // the cache (workstation-gpu: e85b63ee9's second full run; the merge check reds here).
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await vi.waitFor(assertion, { timeout: 8_000, interval: 20 });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
  // And one act to close the window: the last commit the wait saw leaves its passive effects
  // scheduled, and what they carry — React Query's mutation options among it — is what the
  // test's next press runs on. The old act-wrapped wait flushed them on its way out; this
  // keeps that, without the freeze that made the wait itself blind.
  await act(async () => {});
};

/** The candidate's line, pressed: the conversation draws one line on every width, and the card it
 *  stands for is the review that line opens. */
async function openPromotion(state: ProjectPromotionView['state']): Promise<HTMLElement> {
  const selector = `.project-promotion[data-state="${state}"]`;
  const opened = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(`.review-card-dialog[data-open] ${selector}`);
  await waitForUi(() => {
    expect(count(`.review-card#promotion-${NEXT_PROMOTION_ID}`)).toBe(1);
    // A re-offer moves this id from the blocked transcript line to the strip's new mount.
    expect(promotionPreview()!.querySelector('.review-card-preview.promotion-line')).not.toBeNull();
    // The line's own state, not the one before it: a re-offer redraws the same id.
    expect(document.querySelector(selector), `no ${state} candidate stands behind the line`).not.toBeNull();
  });
  expect(promotionPreview()!.querySelector(selector), 'the card was drawn whole in the conversation').toBeNull();
  await act(async () => promotionPreview()!.querySelector<HTMLButtonElement>('.promotion-line')!.click());
  await waitForUi(() => {
    expect(opened(), 'the line did not open the card').not.toBeNull();
  });
  return opened()!;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  FakeEventSource.open = [];
  requested.length = 0;
  unstubbed.length = 0;
  currentPromotion = null;
  mergesOnRecord = [];
  openItemRows = { needsYou: [], withCoordinator: [] };
  mergedReads = 0;
  currentReads = 0;
  container = null;
  root = null;
  client = null;
  // The page keeps interval polls armed while no push stream is up (jsdom connects none): the
  // session list's 4s and the open conversation's 5s. React Query skips an interval's fetch while
  // the tab is not focused, so the tab is declared unfocused — what these cases drive is the
  // stream and `reread()`, and a poll landing inside a case would be a request nobody pressed for.
  focusManager.setFocused(false);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  apiMock.mockReset();
  vi.mocked(getSessionEventPage).mockReset();
  vi.mocked(getSessionEventPage).mockImplementation(async (id: string) => ({
    events: [{ seq: 1, type: 'assistant', payload: { text: `${NOTE[id]}, opening` }, turnId: 'turn-1', ts: OPENING_AT }],
    hasMore: false,
  }));
  vi.mocked(listApprovals).mockReset();
  vi.mocked(listApprovals).mockImplementation(async () => []);
  apiMock.mockImplementation(((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    requested.push(path);
    if (path === `/projects/${PROJECT_PUBLIC}/promotions/current`) {
      currentReads += 1;
      return reply(currentPromotion);
    }
    // The merges this project has already made — the read the record is drawn from.
    if (path === `/projects/${PROJECT_PUBLIC}/promotions/merged`) {
      mergedReads += 1;
      return reply(mergesOnRecord);
    }
    if (path === `/projects/${PROJECT_PUBLIC}/acceptance/confirmation`) {
      return reply({ state: 'UNCONFIRMED', confirmed: false, currentVersion: { digest: 'd'.repeat(64), material: [] }, confirmation: null });
    }
    if (path === `/projects/${PROJECT_PUBLIC}`) {
      return reply({ id: PROJECT_PUBLIC, title: 'the merge card', status: 'OPEN', coordinatorEnabled: true, _count: { tasks: 1 }, acceptanceCriteriaItems: [], tasksByStatus: {} });
    }
    if (path === `/projects/${PROJECT_PUBLIC}/open-items`) {
      return reply(openItemRows);
    }
    if (path === `/projects/${PROJECT_PUBLIC}/acceptance/criteria-decisions/pending`) {
      return reply({ readAt: OPENING_AT, projectId: PROJECT_PUBLIC, count: 0, oldestAgeSeconds: null, decidableCount: 0, pending: [], settled: [] });
    }
    if (path === '/users/me') {
      return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
    }
    for (const session of [COORDINATOR, ORDINARY]) {
      if (path.startsWith(`/sessions/${session.id}`)) {
        if (path.includes('/turns')) return reply([]);
        if (path.includes('/approvals')) return reply([]);
        if (path.includes('/background')) return reply([]);
        if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
        if (path.includes('/diff')) return reply({ files: [] });
        return reply(session);
      }
    }
    if (path.startsWith('/sessions')) return reply([COORDINATOR, ORDINARY]);
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({ decidingSessionId: COORDINATOR_PUBLIC, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    if (path === '/providers' || path === '/providers/pools' || path === '/session-tags' || path === '/session-folders' || path === '/task-lists' || path === '/runners' || path === '/watches' || path === '/watches?state=ACTIVE' || path === '/watches?state=PAUSED' || path === '/watches?needsAttention=true' || path === '/watches?following=true') return reply([]);
    unstubbed.push(path);
    return reply([]);
  }) as unknown as typeof api);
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
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    focusManager.setFocused(undefined);
    vi.unstubAllGlobals();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  }
});

async function mount(path: string): Promise<void> {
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
          <WorkspaceView runner={RUNNER} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

/** Events on one conversation's stream, which opens behind WorkspaceView's switch debounce. */
async function publish(sessionId: string, events: ReadonlyArray<Record<string, unknown>>): Promise<void> {
  let stream: FakeEventSource | undefined;
  await waitForUi(() => {
    stream = FakeEventSource.open.find((es) => !es.closed && es.url.startsWith(`/api/sessions/${sessionId}/events`));
    expect(stream, 'the conversation opened no event stream').toBeTruthy();
  });
  await act(async () => {
    for (const event of events) stream!.onmessage?.({ data: JSON.stringify(event) });
  });
}

/** One of the reads coming round again, as its poll brings it: the whole project's, because the
 *  candidate and the merges already made are two doors onto one project's line. */
async function rereadProject(reads: ReadonlyArray<() => number>): Promise<void> {
  const before = reads.map((read) => read());
  await act(async () => {
    await client!.invalidateQueries({ queryKey: ['project', PROJECT_PUBLIC] });
  });
  await waitForUi(() => {
    reads.forEach((read, index) => {
      expect(read()).toBeGreaterThan(before[index]!);
    });
  });
}

/** Moves the conversation on by a note, and waits until the pane has drawn it. */
async function note(sessionId: string, round: number, at = LATER_AT): Promise<void> {
  const text = `${NOTE[sessionId]}, round ${round}`;
  await publish(sessionId, [
    { seq: 1 + round, type: 'assistant', payload: { text }, turnId: 'turn-1', ts: at },
  ]);
  await waitForUi(() => {
    expect(mounted().textContent).toContain(text);
  });
}

describe('the record a merge leaves, in the conversation it happened in', { timeout: 60_000 }, () => {
  it('is drawn among the events, at the moment it happened, and not in the pane’s card strip', async () => {
    mergesOnRecord = [merged()];
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(recordLines()).toBe(1);
    });
    // A merge is not a question, so the strip that holds the questions draws nothing for it.
    expect(count('.project-promotion-actions'), 'the receipt was drawn with the merge button').toBe(0);

    await note(COORDINATOR_PUBLIC, 2);
    const receipt = record()!;
    expect(receipt.textContent, 'the record is not the merge that happened').toContain(MERGED_HEADING);
    expect(receipt.textContent, 'the record does not name the commit it put on main').toContain(MERGED_SHA.slice(0, 7));
    expect(receiptOpened()?.getAttribute('data-state'), 'the line opens no receipt').toBe('MERGED');

    // It is IN the flow: the thing after it is an event of the conversation, not the strip.
    expect(receipt.nextElementSibling?.hasAttribute('data-seq')).toBe(true);
    const later = mounted().querySelector<HTMLElement>('[data-seq="3"]');
    expect(later, 'the message published after the merge is not in the conversation').toBeTruthy();
    expect(
      receipt.compareDocumentPosition(later!) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the record is drawn below a message that came after the merge — a tail, not its moment',
    ).toBeTruthy();
  });

  it('still says its own merge once the project has moved on to the next candidate', async () => {
    mergesOnRecord = [merged()];
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(recordLines()).toBe(1);
    });

    // The next candidate is offered: `/promotions/current` moves on to a different commit, which is
    // exactly the moment the old card used to start describing a merge that had not happened.
    currentPromotion = candidate();
    await rereadProject([() => currentReads, () => mergedReads]);
    await openPromotion('READY');

    await waitForUi(() => {
      expect(cardsOfState('READY'), 'the next candidate is not being asked about').toBe(1);
      // The record too, and in the same window: it is drawn from its own read of the merges on
      // record, and reading it synchronously right after the window is how a loaded host took a
      // null where a receipt was asserted.
      expect(recordLines(), 'the merge stopped being drawn at all').toBe(1);
    });
    const receipt = record()!;
    expect(receiptOpened()?.getAttribute('data-state'), 'the record followed the new candidate').toBe('MERGED');
    expect(receipt.textContent, 'the record now names a commit that never landed').toContain(MERGED_SHA.slice(0, 7));
    expect(receipt.textContent, 'the record took the next candidate’s commit').not.toContain(NEXT_SOURCE_SHA.slice(0, 7));
    // One record and one question: the merge is not redrawn as the thing being asked about.
    expect(recordLines()).toBe(1);
  });

  it('leads at the head of a conversation whose window begins after the merge', async () => {
    mergesOnRecord = [merged({ merged: { sha: MERGED_SHA, byUserId: 'user-1', at: '2026-09-11T02:00:00Z', automatic: false, revert: null } })];
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(mounted().textContent).toContain(`${NOTE[COORDINATOR_PUBLIC]}, opening`);
      // The record itself, not only the note: the merges on record are their own read, and they can
      // land after the conversation's opening. Read synchronously, `record()` came back null on a
      // merge check and the very next line's `compareDocumentPosition` threw on it
      // (workstation-gpu, the sibling task's third generation).
      expect(record(), 'the merge was not drawn as a record').not.toBeNull();
    });
    // Older than every loaded event: drawn ABOVE the conversation's first row, not dropped and not
    // at the tail (see `decisionReceiptAnchor`) — a record that disappears on a long conversation
    // is a record the owner cannot find, and one under everything after it says it happened now.
    const receipt = record()!;
    const first = mounted().querySelector<HTMLElement>('[data-seq]');
    expect(first, 'the conversation drew no event to compare against').toBeTruthy();
    expect(
      receipt.compareDocumentPosition(first!) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the record is not ahead of the first loaded event',
    ).toBeTruthy();
  });

  it('is not drawn in a conversation created after it (handoff v2 §4: it starts clean)', async () => {
    mergesOnRecord = [merged({ merged: { sha: MERGED_SHA, byUserId: 'user-1', at: '2026-09-08T02:00:00Z', automatic: false, revert: null } })];
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(mounted().textContent).toContain(`${NOTE[COORDINATOR_PUBLIC]}, opening`);
      expect(
        requested.some((path) => path.endsWith('/promotions/merged')),
        'the merges on record were never read',
      ).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(record(), 'a merge from before this conversation was drawn in it').toBeNull();
  });

  it('is drawn in no conversation that coordinates no project, which reads nothing for one', async () => {
    mergesOnRecord = [merged()];
    await mount(`/sessions/${ORDINARY_PUBLIC}`);
    await waitForUi(() => {
      expect(mounted().textContent).toContain(`${NOTE[ORDINARY_PUBLIC]}, opening`);
    });
    expect(recordLines()).toBe(0);
    expect(
      requested.filter((path) => path.endsWith('/promotions/merged')),
      'a conversation with no project read the merges of one',
    ).toEqual([]);
    expect(
      requested.filter((path) => path.endsWith('/promotions/current')),
      'a conversation with no project read the candidate of one',
    ).toEqual([]);
  });
});

describe('the card a blocked candidate leaves, in the conversation it happened in', { timeout: 60_000 }, () => {
  it('withholds a blocked record before an older page and beyond a detached window', async () => {
    currentPromotion = blocked({ decidedAt: '2026-09-11T03:09:00Z' });
    vi.mocked(getSessionEventPage).mockImplementation(async (id: string, opts?: { before?: number }) => {
      if (opts?.before !== undefined) return new Promise(() => {});
      return { events: [{ seq: 1, type: 'assistant', payload: { text: `${NOTE[id]}, opening` }, turnId: 'turn-1', ts: OPENING_AT }], hasMore: true };
    });
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(mounted().textContent).toContain(`${NOTE[COORDINATOR_PUBLIC]}, opening`);
      expect(currentReads).toBeGreaterThan(0);
    });
    expect(promotionPreview()).toBeNull();
    const headMarker = {
      id: timelineMarkerId('promotion_blocked', 'promo-blocked-1'),
      kind: 'promotion_blocked' as const,
      refId: 'promo-blocked-1',
      at: BLOCKED_AT,
      afterSeq: 'head' as const,
      summary: { title: 'Blocked' },
    };
    expect(
      placeTimelineMarker(
        createTimelinePlacementSource({ markers: [headMarker], markersSupported: true, hasMoreOlder: true }),
        'promotion_blocked',
        'promo-blocked-1',
      ),
    ).toBeNull();
    expect(
      placeTimelineMarker(
        createTimelinePlacementSource({ markers: [headMarker], markersSupported: true, hasMoreOlder: false }),
        'promotion_blocked',
        'promo-blocked-1',
      ),
    ).toBe('head');
  });

  it('is drawn among the events, at the moment it was blocked, and not in the pane’s card strip', async () => {
    currentPromotion = blocked();
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    const details = await openPromotion('BLOCKED');
    await waitForUi(() => {
      expect(cardsOfState('BLOCKED'), 'no blocked candidate is drawn').toBe(1);
    });
    await note(COORDINATOR_PUBLIC, 2);

    const card = promotionPreview()!;
    expect(details.textContent, 'the card does not name the branch it could not merge').toContain(
      'orbit/runner-web-714027',
    );
    // It is IN the flow: the thing after it is an event of the conversation, and the message
    // published after the block is below it — a moment, not the tail of the pane.
    expect(card.nextElementSibling?.hasAttribute('data-seq')).toBe(true);
    const later = mounted().querySelector<HTMLElement>('[data-seq="3"]');
    expect(later, 'the message published after the block is not in the conversation').toBeTruthy();
    expect(
      card.compareDocumentPosition(later!) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the blocked card is drawn below a message that came after the block — a tail, not its moment',
    ).toBeTruthy();
  });

  it('keeps saying who is on it, from the item read, rather than only what was true when it was blocked', async () => {
    currentPromotion = blocked();
    openItemRows = { needsYou: [], withCoordinator: [blockedItem()] };
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    const details = await openPromotion('BLOCKED');
    // The card is a RECORD of the block and still a LIVE reading of it: the row it reads names who
    // is resolving the candidate, which is nowhere on the candidate itself. The press says it now,
    // with how long they have had it — and the wait is the row's to know.
    await waitForUi(() => {
      expect(details.textContent).toContain(`${RESOLVING} · `);
    });
  });

  it('goes once the branch is offered again, which the strip draws as the question it is', async () => {
    currentPromotion = blocked();
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await openPromotion('BLOCKED');
    await waitForUi(() => {
      expect(cardsOfState('BLOCKED')).toBe(1);
    });

    currentPromotion = candidate();
    await rereadProject([() => currentReads]);
    await openPromotion('READY');
    await waitForUi(() => {
      expect(cardsOfState('READY'), 'the next candidate is not being asked about').toBe(1);
    });
    expect(cardsOfState('BLOCKED'), 'the block is still drawn after the branch was offered again').toBe(0);
  });

  it('keeps the strip’s card when the stamp is one nothing can parse', async () => {
    currentPromotion = blocked({ decidedAt: 'some time last Tuesday' });
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await openPromotion('BLOCKED');
    await waitForUi(() => {
      expect(cardsOfState('BLOCKED')).toBe(1);
    });
    await note(COORDINATOR_PUBLIC, 2);
    // Drawn at the tail rather than dropped: a candidate is not taken off the screen for a clock
    // this build cannot read (the fallback `DeliveryAnchor.exception` keeps on the native ends).
    const card = promotionPreview()!;
    const later = mounted().querySelector<HTMLElement>('[data-seq="3"]')!;
    expect(
      later.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
      'a card with an unreadable stamp is not drawn at all',
    ).toBeTruthy();
  });
});

/**
 * The negative control: nothing that is not a merge is drawn as one. The events carry no promotion
 * payload — an event that merely TALKS about merging is a message, and it stays one.
 */
describe('what is not a record', { timeout: 60_000 }, () => {
  it('draws no card, and leaves the events as themselves, when nothing has merged', async () => {
    currentPromotion = candidate();
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await openPromotion('READY');
    await waitForUi(() => {
      expect(cardsOfState('READY'), 'no candidate is being asked about').toBe(1);
    });
    expect(recordLines(), 'a receipt was drawn for a project that merged nothing').toBe(0);
  });

  it('draws a message about merging as a message, not as a card made out of it', async () => {
    mergesOnRecord = [merged()];
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(recordLines()).toBe(1);
    });
    // An event that mentions the merge in its text and carries junk shaped like a promotion
    // payload: read off its own fields it is an ordinary reply, and drawing it as a card would be
    // inventing a second record for a merge that already has one.
    const text = 'the merge into main landed at 15:28';
    await publish(COORDINATOR_PUBLIC, [
      {
        seq: 4,
        type: 'assistant',
        payload: { text, promotion: { sha: MERGED_SHA, state: 'MERGED' } },
        turnId: 'turn-2',
        ts: LATER_AT,
      },
    ]);
    await waitForUi(() => {
      expect(mounted().textContent).toContain(text);
    });
    expect(recordLines(), 'an event with a promotion-shaped payload became a card').toBe(1);
    expect(cardsOfState('MERGED'), 'the merge was drawn twice').toBe(1);
  });
});

describe('the card strip', { timeout: 60_000 }, () => {
  it('does not keep a card of its own for a promotion that has already merged', async () => {
    currentPromotion = merged();
    mergesOnRecord = [merged()];
    await mount(`/sessions/${COORDINATOR_PUBLIC}`);
    await waitForUi(() => {
      expect(recordLines()).toBe(1);
    });
    expect(
      cardsOfState('MERGED'),
      'the merged promotion is drawn twice: the strip keeps a card for a merge that already happened',
    ).toBe(1);
    expect(count('.project-promotion-actions')).toBe(0);
  });
});

describe('where the record comes from', () => {
  /** Both spellings, because the web suite runs from `src/web` and a runner may start at the root. */
  const source = (): string => {
    const found = ['src/components/WorkspaceView.tsx', 'src/web/src/components/WorkspaceView.tsx']
      .map((each) => resolve(process.cwd(), each))
      .find(existsSync);
    if (!found) throw new Error(`WorkspaceView.tsx is not under ${process.cwd()}`);
    return readFileSync(found, 'utf8');
  };

  it('reads the merges already made, and places each one where it happened', () => {
    const view = source();
    expect(view, 'the pane never reads the merges this project has made').toContain(
      'projectMergedPromotionsQuery',
    );
    expect(view, 'the record is not placed from server timeline markers').toContain(
      'placeTimelineMarker(',
    );
    expect(view, 'the strip was not told that the record is drawn in the transcript').toContain(
      'drawRecords={false}',
    );
  });

  it('reads the candidate on offer, and places a blocked one at the moment a check refused it', () => {
    const view = source();
    expect(view, 'the pane never reads the candidate on offer').toContain('projectPromotionQuery');
    expect(view, 'the blocked card is not placed by its own moment').toContain(
      'promotionRecordMoment(current)',
    );
  });
});
