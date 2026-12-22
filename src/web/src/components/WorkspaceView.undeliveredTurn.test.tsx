// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * A message whose turn failed before the runner echoed it, on the session page itself: the sent words
 * and files stay in the conversation, marked `Not delivered`, whichever card says why the run failed,
 * and they leave it when the message goes out again.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  // These live in api.ts and call its module-local `api`, so replacing the exported `api` alone
  // would never intercept them.
  return {
    ...actual,
    api: vi.fn(),
    getSession: vi.fn(),
    getSessionEventPage: vi.fn(),
    getSessionRetryMessage: vi.fn(),
    listQueuedTurns: vi.fn(),
    resumeSession: vi.fn(),
  };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSession, getSessionEventPage, getSessionRetryMessage, listQueuedTurns, resumeSession } =
  await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000a1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000a2');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000a3');
const FAILED_TURN = encodeId('0195c0de-0000-7000-8000-0000000000b1');
const RETRY_TURN = encodeId('0195c0de-0000-7000-8000-0000000000b2');

const RUNNER = {
  id: RUNNER_ID,
  name: 'mac-mini.local',
  online: true,
  maxConcurrent: 2,
  activeSessions: 0,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const SENT = 'Check the crawl log in the screenshot';
/** What the turn carries for its engine: the bubble and the composer get the person's own words. */
const RETRY = {
  text: SENT,
  displayPrompt: SENT,
  turnId: FAILED_TURN,
  attachments: [
    { id: 'att-image', mime: 'image/png', name: 'crawl.png' },
    { id: 'att-file', mime: 'text/plain', name: 'crawl.log' },
  ],
};

const FAILED = {
  id: SESSION_PUBLIC,
  title: 'Crawl log',
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  provider: 'claude',
  status: 'FAILED',
  numTurns: 0,
  engineStartedAt: null as string | null,
  error: 'runner offline' as string | null,
  createdAt: '2026-12-20T07:45:28Z',
  updatedAt: '2026-12-20T07:45:43Z',
  prompt: SENT,
  startedAt: '2026-12-20T07:45:30Z',
  capabilities: { canSend: true, canResume: true },
};
const TALKED = [
  { seq: 1, type: 'user', payload: { text: 'The first question' }, turnId: 't1', ts: '2026-12-20T07:21:43Z' },
  { seq: 2, type: 'assistant', payload: { text: 'The first answer' }, turnId: 't1', ts: '2026-12-20T07:22:03Z' },
  { seq: 3, type: 'turn_end', payload: { subtype: 'success' }, turnId: 't1', ts: '2026-12-20T07:22:04Z' },
];
const OVERLOADED = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
const NEEDS_KEY =
  'Failed to authenticate: Antigravity runs on an API key (GEMINI_API_KEY), and neither this session nor the runner has one';
const failure = (seq: number, message: string) => ({ seq, type: 'error', payload: { message }, ts: '2026-12-20T07:45:43Z' });

class FakeEventSource {
  static open: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeEventSource.open.push(this);
  }
  close() {
    FakeEventSource.open = FakeEventSource.open.filter((es) => es !== this);
  }
}

describe('a message whose turn failed before its echo', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;
  let session: typeof FAILED & Record<string, unknown> = FAILED;

  const mounted = (): HTMLDivElement => {
    if (!container) throw new Error('WorkspaceView is not mounted');
    return container;
  };
  const $$ = (selector: string): HTMLElement[] => [...mounted().querySelectorAll<HTMLElement>(selector)];
  const waitFor = (check: () => void): Promise<void> =>
    act(async () => {
      await vi.waitFor(check, { timeout: 10_000, interval: 20 });
    });
  const bubbles = (): HTMLElement[] => $$('.chat-user-wrap').filter((el) => el.textContent?.includes(SENT));
  const undelivered = (): HTMLElement[] => $$('.chat-undelivered');
  const press = async (label: string): Promise<void> => {
    const find = () => $$('button').find((el) => el.textContent?.trim() === label);
    await waitFor(() => expect(find(), label).toBeTruthy());
    await act(async () => find()!.click());
  };
  /** The one bubble of the failed message, marked, and its place before the card that says why. */
  const expectUndelivered = async (cardSelector?: string): Promise<void> => {
    await waitFor(() => expect(undelivered()).toHaveLength(1));
    if (cardSelector) await waitFor(() => expect($$(cardSelector)).toHaveLength(1));
    expect(bubbles()).toHaveLength(1);
    const [bubble] = bubbles();
    expect(bubble.contains(undelivered()[0])).toBe(true);
    expect(undelivered()[0].textContent).toContain('Not delivered');
    expect(undelivered()[0].textContent).toContain('Put back in the composer');
    if (cardSelector) {
      expect(bubble.compareDocumentPosition($$(cardSelector)[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  };
  /** One event of the session's own stream, as the server sends it. */
  const stream = async (event: Record<string, unknown>): Promise<void> => {
    const source = () => FakeEventSource.open.find((es) => es.url.includes(SESSION_PUBLIC));
    await waitFor(() => expect(source()).toBeTruthy());
    await act(async () => source()!.onmessage?.({ data: JSON.stringify(event) }));
  };

  const mount = async (
    row: typeof FAILED & Record<string, unknown>,
    page: { events: unknown[]; hasMore?: boolean } = { events: [] },
    retry: unknown = RETRY,
  ): Promise<void> => {
    session = row;
    vi.mocked(getSession).mockImplementation(async () => session as never);
    vi.mocked(getSessionEventPage).mockResolvedValue({ hasMore: false, ...page } as never);
    vi.mocked(getSessionRetryMessage).mockResolvedValue(retry as never);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client!}>
          <MemoryRouter initialEntries={[`/sessions/${SESSION_PUBLIC}`]}>
            <WorkspaceView runner={RUNNER} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => expect(mounted().textContent).toContain(row.title));
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.open = [];
    apiMock.mockReset();
    vi.mocked(getSession).mockReset();
    vi.mocked(getSessionEventPage).mockReset();
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
    vi.mocked(getSessionRetryMessage).mockReset();
    vi.mocked(resumeSession).mockReset();
    vi.mocked(resumeSession).mockImplementation(async () => {
      session = { ...session, status: 'PENDING', error: null };
      return { turnId: RETRY_TURN, seq: 9, kind: 'message', placement: 'accepted' } as never;
    });
    vi.mocked(listQueuedTurns).mockImplementation(async () => []);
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
      }
      if (path.startsWith('/sessions')) return reply([]);
      if (path.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
      }
      // The confirmation read `WorkspaceView` makes for a session that has a task; a bare array
      // here is what made the receipt fold read `.decisions` off an array.
      if (/^\/tasks\/[^/]+\/owner-confirmation$/.test(path)) {
        return reply({ decisions: [], waiting: null });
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

  it('stands above a run that never started, with its image and its file', async () => {
    await mount(FAILED);
    await expectUndelivered('[data-run-never-started="RUNNER_OFFLINE"]');
    const [bubble] = bubbles();
    expect(bubble.querySelector('.chat-images')).not.toBeNull();
    expect(bubble.querySelector('.chat-files')?.textContent).toContain('crawl.log');
  });

  it('stands above a refused SOURCE, on a row whose run status never settled', async () => {
    await mount({ ...FAILED, status: 'RUNNING', error: null, sourceState: 'REFUSED', sourceRefusalCode: 'BASE_REF_NOT_FOUND' });
    await expectUndelivered('[data-run-never-started="SOURCE_REFUSED"]');
  });

  it('stands above the retry card of a first turn that failed while starting', async () => {
    await mount({ ...FAILED, error: OVERLOADED }, { events: [failure(1, OVERLOADED)] });
    await expectUndelivered('.chat-quota');
  });

  it('stands above the repair card of an engine that could not start', async () => {
    await mount(
      { ...FAILED, provider: 'antigravity', engine: 'antigravity', error: NEEDS_KEY },
      { events: [failure(1, NEEDS_KEY)] },
    );
    await expectUndelivered('.chat-authfix');
  });

  it('stands after the last answer when a follow-up was reaped before the runner read it', async () => {
    await mount({ ...FAILED, numTurns: 1, error: 'runtime not initialized' }, { events: TALKED });
    await expectUndelivered();
    const text = mounted().textContent ?? '';
    expect(text.indexOf('The first answer')).toBeLessThan(text.indexOf(SENT));
  });

  it('stands after a crashed turn that never wrote its end, when the next message was lost', async () => {
    await mount({ ...FAILED, numTurns: 1 }, { events: TALKED.slice(0, 2) });
    await expectUndelivered();
    const text = mounted().textContent ?? '';
    expect(text.indexOf('The first answer')).toBeLessThan(text.indexOf(SENT));
  });

  it('keeps the words of an opening message no turn was made for', async () => {
    await mount(FAILED, { events: [] }, { ...RETRY, turnId: null });
    await expectUndelivered('[data-run-never-started]');
  });

  it.each([
    ['its turn', FAILED_TURN, FAILED_TURN],
    ['an opening no turn was made for', encodeId('0195c0de-0000-7000-8000-0000000000b9'), null],
  ])('is drawn once, marked, when the server lists it as accepted too: %s', async (_, listedId, retryTurnId) => {
    vi.mocked(listQueuedTurns).mockImplementation(async () => [{
      turnId: listedId, kind: 'message', placement: 'accepted', opening: true, content: SENT,
      createdAt: '2026-12-20T07:45:28Z', attachments: [],
    }] as never);
    await mount(FAILED, { events: [] }, { ...RETRY, turnId: retryTurnId });
    await expectUndelivered('[data-run-never-started]');
  });

  it('marks nothing on a message the runner echoed', async () => {
    await mount({ ...FAILED, numTurns: 1 }, {
      events: [{ seq: 1, type: 'user', payload: { text: SENT }, turnId: FAILED_TURN }, failure(2, OVERLOADED)],
    });
    await waitFor(() => expect(getSessionRetryMessage).toHaveBeenCalled());
    await waitFor(() => expect($$('.chat-quota')).toHaveLength(1));
    expect(bubbles()).toHaveLength(1);
    expect(undelivered()).toHaveLength(0);
  });

  it('marks nothing while the echo may be among older events that are not loaded', async () => {
    await mount({ ...FAILED, numTurns: 1 }, {
      events: [{ seq: 900, type: 'assistant', payload: { text: 'Still working' }, turnId: FAILED_TURN }, failure(901, OVERLOADED)],
      hasMore: true,
    });
    await waitFor(() => expect(getSessionRetryMessage).toHaveBeenCalled());
    await waitFor(() => expect($$('.chat-quota')).toHaveLength(1));
    expect(undelivered()).toHaveLength(0);
  });

  it('goes back into the composer with its files, and is sent from there with them', async () => {
    await mount(FAILED);
    await expectUndelivered();
    await press('Put back in the composer');
    const box = () => $$('textarea')[0] as HTMLTextAreaElement;
    await waitFor(() => expect(box().value).toBe(SENT));
    await act(async () => {
      box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await waitFor(() => expect(resumeSession).toHaveBeenCalledTimes(1));
    const [, content, , attachmentIds] = vi.mocked(resumeSession).mock.calls[0];
    expect(content).toBe(SENT);
    expect(attachmentIds).toEqual(['att-image', 'att-file']);
  });

  it('gives way to the message sent again, before and after its echo: one bubble throughout', async () => {
    await mount(FAILED);
    await expectUndelivered('[data-run-never-started]');
    await press('Send it again');
    await waitFor(() => expect(resumeSession).toHaveBeenCalledTimes(1));
    expect(vi.mocked(resumeSession).mock.calls[0][1]).toBe(SENT);
    expect(vi.mocked(resumeSession).mock.calls[0][3]).toEqual(['att-image', 'att-file']);
    await waitFor(() => expect(undelivered()).toHaveLength(0));
    expect(bubbles()).toHaveLength(1);

    await stream({ seq: 1, type: 'user', payload: { text: SENT }, turnId: RETRY_TURN });
    expect(bubbles()).toHaveLength(1);
    expect(undelivered()).toHaveLength(0);

    // The retried turn fails in its turn, after its echo: the old answer marks nothing.
    session = { ...FAILED, numTurns: 1, error: OVERLOADED };
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ ...RETRY, turnId: RETRY_TURN } as never);
    await stream(failure(2, OVERLOADED));
    await act(async () => { await client!.invalidateQueries({ queryKey: ['session', SESSION_PUBLIC] }); });
    await waitFor(() => expect($$('.chat-quota')).toHaveLength(1));
    expect(bubbles()).toHaveLength(1);
    expect(undelivered()).toHaveLength(0);
  });
});
