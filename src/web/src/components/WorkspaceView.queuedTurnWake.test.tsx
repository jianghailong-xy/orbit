// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveSessionTurn } from '../api';
import type { Runner } from './TasksSidePanel';

/**
 * A wake a watch queued waits in the queued tail like any follow-up (docs/watch-contract.md §6). Drawn
 * as a queued message it put the watch's head line, raw id and whole JSON payload under the user's
 * name and filled the pane (owner's report, 2026-09-14). It is the watch's line there too — the one
 * the transcript draws once a runner takes it, dashed — with the words the agent will read folded
 * away. And nobody typed it: withdrawing it is not Cancel, and neither that nor Stop hands its words
 * to the composer as if they were the user's.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  // These live in api.ts and call its module-local `api`, so replacing the exported `api` alone
  // would never intercept them.
  return {
    ...actual,
    api: vi.fn(),
    getSessionEventPage: vi.fn(),
    listQueuedTurns: vi.fn(),
    cancelQueuedTurn: vi.fn(),
    interruptSession: vi.fn(),
  };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, cancelQueuedTurn, getSessionEventPage, interruptSession, listQueuedTurns } = await import('../api');
const apiMock = vi.mocked(api);
const cancelMock = vi.mocked(cancelQueuedTurn);
const interruptMock = vi.mocked(interruptSession);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-000000000031';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000032');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000033');
const WATCH = '0195c0de-0000-7000-8000-0000000000c3';
const TASKS = ['0195c0de-0000-7000-8000-0000000000d4', '0195c0de-0000-7000-8000-0000000000d5'];

// The wake from the report, built the way watch-delivery.service.ts `watchTurnContent` builds it
// (lib/watches.test.ts holds the two to the same words).
const WAKE = [
  `Orbit Watch ${WATCH} matched at generation 1: ALL TASK_DONE 2/2`,
  '',
  'This turn was queued by the watch, not typed by a person. What the watch recorded when its condition held:',
  '',
  '```json',
  JSON.stringify(
    {
      watchId: WATCH,
      generation: 1,
      matchedAt: '2026-09-14T16:40:00.000Z',
      reason: 'ALL TASK_DONE 2/2',
      changedTargets: TASKS.map((id) => ({ kind: 'TASK', id, state: 'SATISFIED', observed: { status: 'DONE' } })),
      latestSnapshot: { evaluatedAt: '2026-09-14T16:40:00.000Z', targets: [] },
    },
    null,
    2,
  ),
  '```',
].join('\n');
const TYPED = 'and check the dark theme too';

const CONSEQUENCE = "If withdrawn, this session is not woken this time, and the watch won't send it again.";

const RUNNER = {
  id: RUNNER_ID,
  name: 'mac-01',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const SESSION = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: 'Coordinator: Watch project',
  status: 'RUNNING',
  provider: 'claude',
  createdAt: '2026-09-14T16:00:00Z',
  updatedAt: '2026-09-14T16:40:00Z',
};

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

/** The server's queue: both turns wait behind the running one until something takes them off it. */
let queue: ActiveSessionTurn[] = [];
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};

const composer = (): HTMLTextAreaElement | null =>
  mounted().querySelector<HTMLTextAreaElement>('.composer-field textarea');

// Below the test budget, so a wait that runs out fails its test instead of outliving it.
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
    await vi.waitFor(assertion, { timeout: 20_000, interval: 20 });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
  // And one act to close the window: the last commit the wait saw leaves its passive effects
  // scheduled, and what they carry — React Query's mutation options among it — is what the
  // test's next press runs on. The old act-wrapped wait flushed them on its way out; this
  // keeps that, without the freeze that made the wait itself blind.
  await act(async () => {});
};

const click = async (el: Element): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  queue = [
    { turnId: 'turn-wake', kind: 'message', placement: 'queued', content: WAKE, createdAt: '2026-09-14T16:40:01.000Z' },
    { turnId: 'turn-typed', kind: 'message', placement: 'queued', content: TYPED, createdAt: '2026-09-14T16:40:05.000Z' },
  ];
  apiMock.mockReset();
  cancelMock.mockReset();
  cancelMock.mockImplementation(async (_session: string, turnId: string) => {
    queue = queue.filter((turn) => turn.turnId !== turnId);
    return {};
  });
  // An interrupt drops everything queued behind the turn it stops.
  interruptMock.mockReset();
  interruptMock.mockImplementation(async () => {
    queue = [];
    return {} as never;
  });
  vi.mocked(listQueuedTurns).mockImplementation(async () => queue);
  vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
  apiMock.mockImplementation((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (path === '/users/me') {
      return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
    }
    if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
      if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply(SESSION);
    }
    if (path.startsWith('/sessions')) return reply([SESSION]);
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  });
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

/** Mounts the session and waits for both queued turns to be drawn. */
async function mountQueue(): Promise<void> {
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
        <MemoryRouter initialEntries={[`/sessions/${SESSION_PUBLIC}`]}>
          <WorkspaceView runner={RUNNER} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitForUi(() => {
    expect(mounted().querySelector('.watch-wake')).not.toBeNull();
    // The message the reader typed behind it waits in the tray above the composer.
    expect(mounted().querySelector('.pending-tray-row')).not.toBeNull();
  });
}

describe('a wake a watch queued, in the queued tail', { timeout: 60_000 }, () => {
  it('is the watch’s line with the queue’s line under it, and its JSON stays folded', async () => {
    await mountQueue();

    const card = mounted().querySelector<HTMLElement>('.watch-wake')!;
    expect(card.classList.contains('is-queued'), 'drawn as still queued').toBe(true);
    expect(card.querySelector('.bgwake-title')?.textContent?.trim()).toBe('Watch triggered');
    expect(card.querySelector('.bgwake-name')?.textContent).toBe('2 tasks');
    expect(card.querySelectorAll('.watch-wake-changed li')).toHaveLength(2);
    // The delivered line's own fold (Transcript.watchWake.test.tsx); when it was queued is on the line.
    expect(card.querySelector('.bgwake-meta')?.textContent).toBe('Queued by a watch, not typed by you · generation 1');
    expect(card.hasAttribute('data-seq'), 'a queued wake is no event for ⌘F to land on').toBe(false);

    // What the agent will read is kept whole, one closed disclosure away.
    const raw = card.querySelector('details.bgwake-raw')!;
    expect(raw.hasAttribute('open')).toBe(false);
    expect(raw.querySelector('pre')?.textContent).toBe(WAKE);
    // Outside it, none of the head line, the raw id or the payload is on the page.
    const shown = card.cloneNode(true) as HTMLElement;
    shown.querySelector('details.bgwake-raw')!.remove();
    expect(shown.textContent).not.toContain('Orbit Watch');
    expect(shown.textContent).not.toContain(WATCH);
    expect(shown.textContent).not.toContain('latestSnapshot');
    expect(
      [...mounted().querySelectorAll('.chat-user')].some((bubble) => bubble.textContent?.includes('Orbit Watch')),
      'no part of the wake is drawn as something the user typed',
    ).toBe(false);

    // The queue's own line: its state and the action named for what it does. What that costs is
    // said when the action asks to confirm (below), not under a one-line event.
    const line = card.querySelector('.bgwake-queued .chat-queued-meta')!;
    expect(line.querySelector('.chat-queued-tag')?.textContent).toBe('Queued for next turn');
    expect(line.querySelector('.chat-queued-why')).toBeNull();
    expect([...line.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Withdraw wake']);

    // The message typed behind it is the reader's: a row of the tray above the composer, with its
    // way back.
    expect(mounted().querySelectorAll('.chat-queued')).toHaveLength(0);
    const rows = mounted().querySelectorAll<HTMLElement>('.pending-tray-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector('.pending-tray-text')?.textContent).toBe(TYPED);
    expect(rows[0].querySelector('.pending-tray-state')?.textContent).toBe('Queued for next turn');
    expect(rows[0].querySelector('[aria-label="Withdraw"]')).not.toBeNull();
  });

  it('asks before withdrawing it, withdraws only it, and puts none of it in the composer', async () => {
    await mountQueue();

    const withdraw = [...mounted().querySelectorAll('.watch-wake .bgwake-queued a')].find((a) => a.textContent === 'Withdraw wake')!;
    await click(withdraw);

    let dialog: HTMLElement | null = null;
    await waitForUi(() => {
      dialog = document.querySelector<HTMLElement>('[role="alertdialog"]');
      expect(dialog, 'withdrawing asks first').not.toBeNull();
    });
    // Named by its title.
    expect(document.getElementById(dialog!.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Withdraw this wake?');
    expect(dialog!.textContent).toContain(CONSEQUENCE);
    expect(cancelMock, 'nothing is withdrawn until the owner confirms').not.toHaveBeenCalled();

    const confirm = [...dialog!.querySelectorAll('button')].find((b) => b.textContent === 'Withdraw wake')!;
    await click(confirm);

    await waitForUi(() => {
      expect(cancelMock).toHaveBeenCalledWith(SESSION_PUBLIC, 'turn-wake');
      expect(mounted().querySelector('.watch-wake')).toBeNull();
    });
    expect(cancelMock).toHaveBeenCalledTimes(1);
    // The watch's words were never the user's to edit and send again.
    expect(composer()?.value).toBe('');
    expect(mounted().querySelector('.pending-tray-row')?.textContent).toContain(TYPED);
  });

  it('is left out when Stop folds the queue back into the composer', async () => {
    await mountQueue();

    let stop: Element | null = null;
    await waitForUi(() => {
      stop = mounted().querySelector('[aria-label="Stop"]');
      expect(stop, 'a running session offers Stop').not.toBeNull();
    });
    await click(stop!);

    await waitForUi(() => {
      // The composer's Stop: this session, no follow-up, and the explicit ask that its
      // background work ends with the turn (see WorkspaceView.stopBackgroundWork.test.tsx).
      expect(interruptMock).toHaveBeenCalledWith(SESSION_PUBLIC, undefined, expect.objectContaining({
        stopBackgroundWork: true,
      }));
      // What was typed comes back to be edited and resent; the watch's words do not come with it.
      expect(composer()?.value).toBe(TYPED);
    });
  });
});

// The turn the control plane opened for a finished bg_run job — the block that filled an iPhone's
// composer on 2026-09-25 — and two more turns nobody typed that a Stop or a Cancel reaches as often:
// the acceptance round every message turn of a task queues, and a task run's brief.
const BG_WAKE = [
  '<background-job-wake>',
  '  A background job you started with bg_run has news you were waiting for; the control plane opened this turn for it:',
  '    bgj_10bca948d369｜job｜bash scripts/run-pg-spec.sh src/apiserver/src/tasks/task-dispatch-priority.pg.spec.ts｜land gate',
  '      ended｜completed｜exit code 0',
  '      output /root/.orbit/runs/01a0d619/bgj_10bca948d369.output｜this covers bytes 0–821',
  '  The control plane recorded this for you; the user did not say it. Read the full output with mcp__orbit__bg_output by id; pass sinceOffset to read only what is new.',
  '</background-job-wake>',
].join('\n');
const ACCEPTANCE = 'npm test -w @orbit/web';
const BRIEF = '请开始执行任务「Fix the race」。\n\n任务描述：the dispatcher double-counts a slot.';
// A job that ended while the turn ran is written into that turn (a steer), not queued behind it: it
// waits for the runner in the same tail, but it is on its way into the running turn and nothing takes
// it back (BackgroundWakeSteer.test.tsx).
const BG_STEERED = BG_WAKE.replace('bgj_10bca948d369', 'bgj_3c9d2e1f0a4b').replace(
  'has news you were waiting for; the control plane opened this turn for it:',
  'has news you were waiting for. It ended while you were working, so this message was added to the turn you are in:',
);

describe('turns nobody typed, taken off the queue unrun', { timeout: 60_000 }, () => {
  beforeEach(() => {
    const at = '2026-09-25T03:30:26.000Z';
    queue = [
      { turnId: 'turn-wake', kind: 'message', placement: 'queued', content: WAKE, createdAt: at, authoredByOrbit: true },
      { turnId: 'turn-bg-wake', kind: 'message', placement: 'queued', content: BG_WAKE, createdAt: at, authoredByOrbit: true },
      { turnId: 'turn-acceptance', kind: 'shell', placement: 'queued', content: ACCEPTANCE, createdAt: at, authoredByOrbit: true },
      { turnId: 'turn-brief', kind: 'message', placement: 'queued', content: BRIEF, createdAt: at, authoredByOrbit: true },
      { turnId: 'turn-typed', kind: 'message', placement: 'queued', content: TYPED, createdAt: at },
      {
        turnId: 'turn-steered-wake', kind: 'steer', placement: 'steer', targetTurnId: 'turn-running',
        content: BG_STEERED, createdAt: at, authoredByOrbit: true,
      },
    ];
  });

  it('are left out when Stop folds the queue back into the composer', async () => {
    await mountQueue();

    let stop: Element | null = null;
    await waitForUi(() => {
      stop = mounted().querySelector('[aria-label="Stop"]');
      expect(stop, 'a running session offers Stop').not.toBeNull();
    });
    await click(stop!);

    await waitForUi(() => {
      // The composer's Stop: this session, no follow-up, and the explicit ask that its
      // background work ends with the turn (see WorkspaceView.stopBackgroundWork.test.tsx).
      expect(interruptMock).toHaveBeenCalledWith(SESSION_PUBLIC, undefined, expect.objectContaining({
        stopBackgroundWork: true,
      }));
      expect(composer()?.value).toBe(TYPED);
    });
  });

  it('are withdrawn without putting any of their words in the composer', async () => {
    await mountQueue();
    const cancelIn = (row: Element | undefined): Element => {
      const link = [...(row?.querySelectorAll('.chat-queued-meta a') ?? [])].find((a) => a.textContent === 'Cancel');
      expect(link, 'the row offers Cancel').toBeDefined();
      return link!;
    };
    // A turn Orbit wrote (the acceptance round's command, the task's brief) is the From Orbit line (OrbitEventLine),
    // not a bubble, and the command reads there without its `!`; each queue line offers the same Cancel.
    const bubbleSaying = (text: string): Element | undefined =>
      [...mounted().querySelectorAll('.chat-queued, .orbitwake.is-queued')].find((bubble) => bubble.textContent?.includes(text));

    await click(cancelIn(bubbleSaying(ACCEPTANCE)));
    await waitForUi(() => expect(cancelMock).toHaveBeenCalledWith(SESSION_PUBLIC, 'turn-acceptance'));
    await click(cancelIn(bubbleSaying('请开始执行任务')));
    await waitForUi(() => expect(cancelMock).toHaveBeenCalledWith(SESSION_PUBLIC, 'turn-brief'));
    expect(composer()?.value).toBe('');

    // A background job's wakes, queued or written into the running turn, draw no row in the tail (job-card
    // board E1): a queued one waits on its job's card with Don't send (WorkspaceView.queuedJobWake.test.tsx), and
    // a steered one is on its way with nothing to withdraw.
    expect(mounted().querySelectorAll('.bgwake')).toHaveLength(0);
    expect(cancelMock).not.toHaveBeenCalledWith(SESSION_PUBLIC, 'turn-steered-wake');

    // Withdrawing a message somebody typed — from the tray — still hands it back, so the empty
    // composer above is the rule and not a Cancel that restores nothing.
    await click(mounted().querySelector('.pending-tray-row [aria-label="Withdraw"]')!);
    await waitForUi(() => expect(composer()?.value).toBe(TYPED));
  });
});
