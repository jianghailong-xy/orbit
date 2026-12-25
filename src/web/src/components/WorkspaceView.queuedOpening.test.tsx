// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveSessionTurn } from '../api';
import type { Runner } from './TasksSidePanel';

/**
 * A session no runner has claimed yet opens on its first message, not on an empty page.
 *
 * `GET /sessions/:id/turns?view=active` lists the opening prompt as the accepted head, marked
 * `opening`, under the id its turn will have, until the runner's echo of it lands (apiserver session-create-attachments-alone.pg.spec.ts). The console
 * draws it from that row, beside the Queued state, and when the claimed turn's `user` event arrives
 * the transcript holds the one copy.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn(), getSessionEventPage: vi.fn(), listQueuedTurns: vi.fn(), switchSessionAccount: vi.fn() };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSessionEventPage, listQueuedTurns, switchSessionAccount } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const TS = '2026-11-14T09:30:00.000Z';
const OPENING = 'Fix: Codex update failed on orbit@austin. Read the install log and fix it.';
const OPENING_TURN = '0195c0de-0000-7000-8000-0000000000a1';

const RUNNER_ID = '0195c0de-0000-7000-8000-000000000051';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000052');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000053');

const RUNNER = {
  id: RUNNER_ID,
  name: 'austin',
  online: false,
  maxConcurrent: 2,
  activeSessions: 0,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

/** Created, and no runner has claimed it. */
const SESSION = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: 'Fix: Codex update failed on orbit@austin',
  prompt: OPENING,
  status: 'PENDING',
  runState: 'QUEUED',
  provider: 'claude',
  numTurns: 0,
  createdAt: TS,
  updatedAt: TS,
};

const openingRow: ActiveSessionTurn = {
  turnId: OPENING_TURN,
  kind: 'message',
  placement: 'accepted',
  content: OPENING,
  createdAt: TS,
  attachments: [],
  opening: true,
};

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

const mounted: { root: Root; el: HTMLDivElement }[] = [];
let client: QueryClient;
/** What the active view lists now: the opening until the echo lands, then nothing. */
let activeRows: ActiveSessionTurn[] = [];
let sessionRow: Record<string, unknown>;
let sessionDetail: Record<string, unknown>;
let runner: Runner;

async function openConsole(): Promise<HTMLDivElement> {
  vi.mocked(listQueuedTurns).mockImplementation(async () => activeRows);
  vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  mounted.push({ root, el });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/sessions/${SESSION_PUBLIC}`]}>
          <WorkspaceView runner={runner} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  return el;
}

async function drawn(check: () => void): Promise<void> {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await vi.waitFor(check, { timeout: 20_000, interval: 20 });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = true;
  }
  await act(async () => {});
}

async function publish(events: ReadonlyArray<Record<string, unknown>>): Promise<void> {
  let stream: FakeEventSource | undefined;
  await drawn(() => {
    stream = FakeEventSource.open.find(
      (es) => !es.closed && es.url.startsWith(`/api/sessions/${SESSION_PUBLIC}/events`),
    );
    expect(stream, 'the session opened no event stream').toBeTruthy();
  });
  await act(async () => {
    for (const event of events) stream!.onmessage?.({ data: JSON.stringify(event) });
  });
}

/** The reader's own bubbles, by what they say. */
const bubbles = (el: HTMLElement): string[] =>
  [...el.querySelectorAll('.chat-user .md')].map((md) => md.textContent?.trim() ?? '');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  activeRows = [openingRow];
  // The list names no gate: the opening is simply not claimed yet.
  sessionRow = { ...SESSION, queuedReason: null };
  sessionDetail = SESSION;
  runner = RUNNER;
  FakeEventSource.open = [];
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  apiMock.mockReset();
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
      return reply(sessionDetail);
    }
    if (path.startsWith('/sessions')) return reply([sessionRow]);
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
  for (const { root, el } of mounted.splice(0)) {
    await act(async () => root.unmount());
    el.remove();
  }
  await client.cancelQueries();
  client.clear();
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('a session no runner has claimed yet', { timeout: 60_000 }, () => {
  it('shows its first message in the transcript, beside the Queued state', async () => {
    const el = await openConsole();
    await drawn(() => expect(bubbles(el)).toEqual([OPENING]));

    expect(el.textContent, 'the session no longer says it is queued').toContain('Queued');
    expect(el.textContent).not.toContain('Working for');
    // The accepted head: nothing for the reader to cancel, and no line of the queue's own.
    expect(el.querySelector('.chat-queued-meta')).toBeNull();
  });

  it('once the claimed turn’s echo arrives, the first message is there exactly once', async () => {
    const el = await openConsole();
    await drawn(() => expect(bubbles(el)).toEqual([OPENING]));

    // The runner claims it: the active view stops listing the opening once its echo is stored.
    activeRows = [];
    await publish([
      { seq: 1, type: 'system', turnId: OPENING_TURN, ts: TS, payload: { subtype: 'init' } },
      { seq: 2, type: 'user', turnId: OPENING_TURN, ts: TS, payload: { text: OPENING } },
      { seq: 3, type: 'assistant', turnId: OPENING_TURN, ts: TS, payload: { text: 'Reading the install log.' } },
    ]);
    await drawn(() => expect(el.textContent).toContain('Reading the install log.'));

    expect(bubbles(el)).toEqual([OPENING]);
    expect(el.querySelectorAll('[data-seq]').length, 'the bubble is the echo, not the placeholder').toBeGreaterThan(0);
  });

  it('renders session.waiting-to-resume when the assigned runner is offline', async () => {
    sessionRow = sessionDetail = { ...SESSION, queuedReason: 'runner_offline' };
    const el = await openConsole();
    await drawn(() => {
      const card = el.querySelector('.chat-queued-state, .chat-slot-wait');
      expect(card?.getAttribute('data-help-error')).toBe('session.waiting-to-resume');
      expect(card?.querySelector('[data-help-article="sessions-that-pause-and-resume"]')).toBeTruthy();
    });
  });

  it('offers Start anyway on a Low disk space hold, and posts it', async () => {
    sessionRow = { ...SESSION, queuedReason: 'disk_below_floor' };
    const fetchMock = vi.fn(async (url: string) => {
      if (url === `/api/sessions/${SESSION_PUBLIC}`) return new Response(JSON.stringify(sessionDetail));
      if (url !== `/api/sessions/${SESSION_PUBLIC}/start-anyway`) return new Response('[]');
      return new Response(JSON.stringify({ ok: true, alreadyWaived: false }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const el = await openConsole();
    await drawn(() => expect(el.textContent).toContain('Low disk space'));
    const button = el.querySelector<HTMLButtonElement>('.queued-start-anyway button')!;
    expect(button.textContent).toBe('Start anyway');
    await act(async () => button.click());
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/sessions/${SESSION_PUBLIC}/start-anyway`, expect.objectContaining({ method: 'POST' }),
    );
  });

  it('offers Start anyway on a Runner disk busy hold, and posts it', async () => {
    sessionRow = { ...SESSION, queuedReason: 'runner_disk_busy' };
    const fetchMock = vi.fn(async (url: string) => {
      if (url === `/api/sessions/${SESSION_PUBLIC}`) return new Response(JSON.stringify(sessionDetail));
      if (url !== `/api/sessions/${SESSION_PUBLIC}/start-anyway`) return new Response('[]');
      return new Response(JSON.stringify({ ok: true, alreadyWaived: false }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const el = await openConsole();
    await drawn(() => expect(el.textContent).toContain('Runner disk busy'));
    expect(el.textContent).toContain("This machine's disk is overloaded.");
    const button = el.querySelector<HTMLButtonElement>('.queued-start-anyway button')!;
    expect(button.textContent).toBe('Start anyway');
    await act(async () => button.click());
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/sessions/${SESSION_PUBLIC}/start-anyway`, expect.objectContaining({ method: 'POST' }),
    );
  });

  it('under a transcript, draws the Low disk space hold as a warning row ending in Start anyway', async () => {
    sessionRow = { ...SESSION, queuedReason: 'disk_below_floor' };
    const el = await openConsole();
    await publish([
      { seq: 1, type: 'system', turnId: OPENING_TURN, ts: TS, payload: { subtype: 'init' } },
      { seq: 2, type: 'user', turnId: OPENING_TURN, ts: TS, payload: { text: OPENING } },
    ]);
    await drawn(() => expect(el.querySelector('.chat-disk-low')).not.toBeNull());
    const row = el.querySelector('.chat-disk-low')!;
    expect(row.firstElementChild?.classList.contains('chat-disk-low-icon')).toBe(true);
    expect(row.querySelector('.chat-disk-low-text')?.textContent).toContain('Low disk space');
    expect(row.lastElementChild?.textContent).toBe('Start anyway');
  });

  it('held by its paused account, says so and offers a switch to the other account and Resume', async () => {
    const WORK = '0195c0de-0000-7000-8000-0000000000c1';
    runner = {
      ...RUNNER,
      capabilities: ['claude-account-move/v1'],
      engines: [{
        engine: 'claude', installed: true, auth: 'yes',
        accounts: [
          { id: 'default', home: '/root/.claude', auth: 'yes' },
          { id: WORK, name: 'Work', home: '/root/.orbit/claude-accounts/c1', auth: 'yes', pausedUntil: '2099-01-01T00:00:00.000Z' },
        ],
      }],
    } as unknown as Runner;
    const held = {
      ...SESSION, queuedReason: null, claudeAccount: WORK, claudeAccountPinned: true,
      error: 'Account paused until 2099-01-01T00:00:00.000Z',
      phase: 'PENDING', released: false, lastTurnOutcome: null, waitingOn: 'HOLD', holdReason: 'ACCOUNT_PAUSED',
      endReason: null, workFinished: false,
    };
    sessionRow = held;
    sessionDetail = held;
    vi.mocked(switchSessionAccount).mockResolvedValue({ ok: true } as never);
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      new Response(url === `/api/sessions/${SESSION_PUBLIC}` ? JSON.stringify(sessionDetail) : '[]')));
    const el = await openConsole();
    await drawn(() => expect(el.querySelector('.chat-account-paused')).not.toBeNull());
    const card = el.querySelector('.chat-account-paused')!;
    expect(card.querySelector('.chat-disk-low-text')?.textContent).toBe(
      'Account pausedWork is paused, so this session is waiting. Switch it to another account to continue, or resume Work.',
    );
    // In place of the queued note, which would read as an ordinary wait.
    expect(el.textContent).not.toContain('Waiting for the runner to pick it up');
    const buttons = [...card.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toEqual(['Switch to Default', 'Resume account']);
    await act(async () => card.querySelector('button')!.click());
    expect(vi.mocked(switchSessionAccount)).toHaveBeenCalledWith(SESSION_PUBLIC, 'default');
  });

  it('keeps the queued note for a hold that is not a paused account', async () => {
    sessionRow = {
      ...SESSION, queuedReason: null,
      phase: 'PENDING', released: false, lastTurnOutcome: null, waitingOn: 'HOLD', holdReason: null,
      endReason: null, workFinished: false,
    };
    const el = await openConsole();
    await drawn(() => expect(bubbles(el)).toEqual([OPENING]));
    expect(el.querySelector('.chat-account-paused')).toBeNull();
  });

  it('offers no Start anyway on a session waiting for anything else', async () => {
    sessionRow = { ...SESSION, queuedReason: null };
    const el = await openConsole();
    await drawn(() => expect(bubbles(el)).toEqual([OPENING]));
    expect(el.querySelector('.queued-start-anyway')).toBeNull();
  });

  it('keeps Run now under the held message while another waits in the tray behind it', async () => {
    sessionRow = {
      ...SESSION, queuedReason: 'runner_at_capacity', queuedActive: 16, queuedLimit: 16, runNowAvailable: true,
    };
    activeRows = [openingRow, {
      turnId: '0195c0de-0000-7000-8000-0000000000a2', kind: 'message', placement: 'queued',
      content: 'Is the driver the latest version?', createdAt: TS, attachments: [],
    }];
    const el = await openConsole();
    await drawn(() => expect(el.querySelector('.pending-tray-state')?.textContent).toBe('Queued·runner full'));
    const foot = [...el.querySelectorAll('.chat-user-meta .chat-runner-updating-reason')];
    expect(foot.length, 'the held message lost its tag').toBe(1);
    await act(async () => (foot[0] as HTMLButtonElement).click());
    expect(document.querySelector('.queued-run-now-action button')?.textContent).toBe('Run now');
  });

  it('posts Run now immediately and marks only the running overflow turn with its tooltip', async () => {
    sessionRow = {
      ...SESSION, queuedReason: 'runner_at_capacity', queuedActive: 16, queuedLimit: 16, runNowAvailable: true,
    };
    const fetchMock = vi.fn(async (url: string) => {
      if (url === `/api/sessions/${SESSION_PUBLIC}`) return new Response(JSON.stringify(sessionDetail));
      if (url !== `/api/sessions/${SESSION_PUBLIC}/run-now`) return new Response('[]');
      sessionDetail = {
        ...SESSION, status: 'RUNNING', runState: 'RUNNING', engineStartedAt: TS,
      };
      sessionRow = {
        ...sessionDetail,
        runningOverLimit: { active: 17, limit: 16, runnerName: 'HPC' },
      };
      return new Response(JSON.stringify({ ok: true, turnId: OPENING_TURN, alreadyPassed: false }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const el = await openConsole();
    await drawn(() => expect(el.querySelector('.chat-runner-updating-reason')?.textContent).toBe('runner full'));
    await act(async () => el.querySelector<HTMLButtonElement>('.chat-runner-updating-reason')!.click());
    const button = document.querySelector<HTMLButtonElement>('.queued-run-now-action button')!;
    expect(button.textContent).toBe('Run now');
    await act(async () => button.click());
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/sessions/${SESSION_PUBLIC}/run-now`, expect.objectContaining({ method: 'POST' }),
    );

    activeRows = [];
    await publish([
      { seq: 1, type: 'user', turnId: OPENING_TURN, ts: TS, payload: { text: OPENING } },
      { seq: 2, type: 'user', ts: TS, payload: { text: 'One more detail', steer: true } },
    ]);
    await drawn(() => expect(el.querySelector('.chat-over-limit')?.textContent).toBe('over limit · 17/16'));
    const tag = el.querySelector<HTMLElement>('.chat-over-limit')!;
    expect(tag.parentElement?.textContent).toBe('Runningover limit · 17/16');
    expect(tag.closest('.chat-user-meta')?.previousElementSibling?.textContent).toContain(OPENING);
    // One row under the message: the tag ends the bubble's own copy-and-time row, not a second row below it.
    expect(tag.closest('.chat-user-meta')?.querySelector('.chat-copy')).not.toBeNull();
    expect(tag.closest('.chat-user-meta')?.nextElementSibling?.classList.contains('chat-user-meta')).not.toBe(true);
    await act(async () => tag.focus());
    await drawn(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Started over HPC's limit by you"));

    sessionDetail = { ...sessionDetail, status: 'AWAITING_INPUT', runState: 'AWAITING_INPUT' };
    await act(async () => client.invalidateQueries({ queryKey: ['session'] }));
    await drawn(() => expect(el.querySelector('.chat-over-limit')).toBeNull());
  });
});
