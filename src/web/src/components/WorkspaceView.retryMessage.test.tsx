// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * The Retry button on a provider-outage card, for a session that is a RUN.
 *
 * The card offers to re-send the message the failure killed, and used to decide whether it had one
 * by looking through the events this page holds — its newest 200. That is the answer for a
 * conversation and the wrong one for a run: a task session is a single message followed by
 * thousands of tool events. The session this was reported on held 1,740 events with its only user
 * event at seq 1, so the window held no message, the card concluded there was nothing to re-send,
 * and it rendered with no button at all — on exactly the sessions a provider outage kills, where
 * the only thing left to do IS retry.
 *
 * So a card that finds nothing asks the server, which chooses with the same code the automatic
 * retry re-sends with. Both halves are held here: it asks when its window cannot answer, and it
 * does NOT ask when the window already did — that second one is what keeps this from becoming a
 * request on every long session anybody opens.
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
    resendSessionRetryMessage: vi.fn(),
    resumeSession: vi.fn(),
  };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSession, getSessionEventPage, getSessionRetryMessage, listQueuedTurns, resendSessionRetryMessage, resumeSession } =
  await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000a1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000a2');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000a3');

/** The failure exactly as this deployment reported it, screenshot and all. */
const RATE_LIMITED =
  "API Error: Request rejected (429) · This request would exceed your account's rate limit. " +
  'Please try again later.';
/** What the run was actually asked to do, thousands of events above the failure. */
const BURIED_MESSAGE = '请开始执行任务「平台自动集成进项目集成线」。';

const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

/** Parked the way a provider error leaves a task's run: failed, with nothing armed. */
const SESSION = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: '执行任务：平台自动集成进项目集成线',
  status: 'FAILED',
  provider: 'claude',
  numTurns: 277,
  retryAt: null,
  retryAttempts: 0,
  createdAt: '2026-09-17T18:32:15Z',
  updatedAt: '2026-09-17T23:44:18Z',
};

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

/** The tail this page paints: tool traffic, then the failure. No user message anywhere in it. */
const TAIL_WITHOUT_THE_MESSAGE = [
  { seq: 2_998, type: 'tool_use', payload: { id: 't1', name: 'Bash', input: { command: 'go test ./...' } } },
  { seq: 2_999, type: 'tool_result', payload: { toolUseId: 't1', content: 'ok' } },
  { seq: 3_000, type: 'assistant', payload: { text: '红跑重启了。等它和单测跑完。' } },
  { seq: 3_004, type: 'assistant', payload: { text: RATE_LIMITED } },
];

describe('the Retry button on a run that a provider outage killed', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;

  const mounted = (): HTMLDivElement => {
    if (!container) throw new Error('WorkspaceView is not mounted');
    return container;
  };
  const card = (): HTMLElement => {
    const found = mounted().querySelector<HTMLElement>('.chat-quota');
    if (!found) throw new Error(`no auto-retry card on screen:\n${mounted().innerHTML.slice(0, 2000)}`);
    return found;
  };
  const retryButton = (): HTMLElement | null =>
    card().querySelector<HTMLElement>('.chat-quota-retry');

  const mount = async (events: unknown[]): Promise<void> => {
    vi.mocked(getSessionEventPage).mockResolvedValue({ events, hasMore: true } as never);
    const nextClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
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
    await act(async () => {
      await vi.waitFor(() => expect(mounted().querySelector('.chat-quota')).not.toBeNull(), {
        timeout: 20_000,
        interval: 20,
      });
    });
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    apiMock.mockReset();
    vi.mocked(getSessionRetryMessage).mockReset();
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: BURIED_MESSAGE });
    vi.mocked(getSession).mockReset();
    vi.mocked(resumeSession).mockReset();
    vi.mocked(resendSessionRetryMessage).mockReset();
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
        if (path.includes('/events/page')) return reply({ events: TAIL_WITHOUT_THE_MESSAGE, hasMore: true });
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

  it('asks the server for the words its window never held, and offers them', async () => {
    await mount(TAIL_WITHOUT_THE_MESSAGE);

    expect(card().textContent).toContain('Provider unavailable');
    await act(async () => {
      await vi.waitFor(() => expect(retryButton()).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });

    // Asked for THIS session, and the button says what it would re-send rather than promising
    // "your last message" with nothing behind it.
    expect(vi.mocked(getSessionRetryMessage).mock.calls.map(([id]) => id)).toContain(SESSION_PUBLIC);
    expect(retryButton()!.textContent).toBe('Retry now');
    expect(card().textContent).toContain(BURIED_MESSAGE);
  });

  it('carries the attachments returned by retry-message when the window holds no echoed user bubble', async () => {
    const attId = encodeId('0195c0de-0000-7000-8000-0000000000f1');
    vi.mocked(getSessionRetryMessage).mockResolvedValue({
      text: BURIED_MESSAGE,
      attachments: [{ id: attId, mime: 'image/png', name: 'mockup.png' }],
    });
    vi.mocked(getSession).mockResolvedValue({ ...SESSION, startedAt: '2026-09-17T18:32:20Z' } as never);
    vi.mocked(resumeSession).mockResolvedValue({
      turnId: 'turn-retry-img', seq: 3_010, kind: 'message' as never, placement: 'accepted',
    } as never);
    await mount([
      {
        seq: 1,
        type: 'error',
        payload: {
          message:
            'cannot safely inspect the checkout\'s .agents configuration: inspect "/home/orbit/orbit/.git": stat /home/orbit/orbit/.git: input/output error',
        },
      },
    ]);

    await act(async () => {
      await vi.waitFor(() => expect(retryButton()).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });
    await act(async () => {
      retryButton()!.click();
    });
    await act(async () => {
      await vi.waitFor(() => expect(vi.mocked(resumeSession).mock.calls.length).toBe(1), {
        timeout: 20_000,
        interval: 20,
      });
    });
    expect(vi.mocked(resumeSession).mock.calls[0][1]).toBe(BURIED_MESSAGE);
    expect(vi.mocked(resumeSession).mock.calls[0][3]).toEqual([attId]);
  });

  // Sent from here the words would go out without the message they answer; the server's re-send keeps it.
  it('has the server re-send a Feishu reply, which keeps the message it answers', async () => {
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: 'Why?', repliedTo: 'The build host has 41 GB free.' });
    vi.mocked(getSession).mockResolvedValue({ ...SESSION, startedAt: '2026-09-17T18:32:20Z' } as never);
    vi.mocked(resendSessionRetryMessage).mockResolvedValue({ turnId: 'turn-retry-quoted' });
    await mount([
      { seq: 3_001, type: 'user', payload: { text: 'Why?', repliedTo: 'The build host has 41 GB free.' } },
      { seq: 3_004, type: 'assistant', payload: { text: RATE_LIMITED } },
    ]);

    await act(async () => {
      await vi.waitFor(() => expect(retryButton()).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });
    await act(async () => {
      retryButton()!.click();
    });
    await act(async () => {
      await vi.waitFor(() => expect(vi.mocked(resendSessionRetryMessage).mock.calls.length).toBe(1),
        { timeout: 20_000, interval: 20 });
    });
    expect(vi.mocked(resendSessionRetryMessage).mock.calls[0][0]).toBe(SESSION_PUBLIC);
    expect(vi.mocked(resumeSession).mock.calls.length).toBe(0);
  });

  // Sent from here an outsider's words would go out as the account owner's; the server's re-send keeps them theirs.
  it.each([
    ['a Feishu group member', { source: 'FEISHU', name: 'Li Wei' }],
    ['a DingTalk group member', { source: 'DINGTALK', name: 'Li Wei' }],
    ['an invited guest', { source: 'ORBIT_GUEST', name: 'Dana Guest' }],
  ] as const)('has the server re-send the message of %s', async (_who, externalSender) => {
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: 'Deploy it', externalSender });
    vi.mocked(getSession).mockResolvedValue({ ...SESSION, startedAt: '2026-09-17T18:32:20Z' } as never);
    vi.mocked(resendSessionRetryMessage).mockResolvedValue({ turnId: 'turn-retry-outsider' });
    await mount([
      { seq: 3_001, type: 'user', payload: { text: 'Deploy it', externalSender } },
      { seq: 3_004, type: 'assistant', payload: { text: RATE_LIMITED } },
    ]);

    await act(async () => {
      await vi.waitFor(() => expect(retryButton()).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });
    await act(async () => {
      retryButton()!.click();
    });
    await act(async () => {
      await vi.waitFor(() => expect(vi.mocked(resendSessionRetryMessage).mock.calls.length).toBe(1),
        { timeout: 20_000, interval: 20 });
    });
    expect(vi.mocked(resendSessionRetryMessage).mock.calls[0][0]).toBe(SESSION_PUBLIC);
    expect(vi.mocked(resumeSession).mock.calls.length).toBe(0);
  });

  // A limit that killed a turn nobody sent: there are no words of the reader's to re-send, and the
  // server says so. What the card offers then is Continue — and, because the sentence is the
  // platform's rather than theirs, the card quotes it under the button it will go out from.
  it('offers Continue when the server says there is nothing to re-send, and sends that sentence', async () => {
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: '', nothingToResend: true });
    // A run parked the way an outage leaves it: not live, but resumable — so the press revives
    // THIS session rather than starting a new one.
    vi.mocked(getSession).mockResolvedValue({ ...SESSION, startedAt: '2026-09-17T18:32:20Z' } as never);
    vi.mocked(resumeSession).mockResolvedValue({
      turnId: 'turn-continue', seq: 3_010, kind: 'message' as never, placement: 'accepted',
    } as never);
    await mount(TAIL_WITHOUT_THE_MESSAGE);

    await act(async () => {
      await vi.waitFor(() => expect(retryButton()).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });
    expect(retryButton()!.textContent).toBe('Continue');
    expect(card().textContent).toContain('Nothing to re-send');
    expect(card().textContent).toContain('Sends “Continue where you left off.”');

    await act(async () => {
      retryButton()!.click();
    });
    await act(async () => {
      await vi.waitFor(() => expect(vi.mocked(resumeSession).mock.calls.length).toBe(1),
        { timeout: 20_000, interval: 20 });
    });
    // The sentence the card quoted is the sentence that goes out — sent as the reader's own
    // message, so it travels through the ordinary resume with everything the composer holds.
    expect(vi.mocked(resumeSession).mock.calls[0][1]).toBe('Continue where you left off.');
  });

  // The card names the provider the way the composer does, never by its slug: "The claude API" read as
  // a typo, and a key's slug ("qwen") is not the name its owner gave it (DashScope 406, 2026-11-13).
  it('names an engine sign-in by its CLI', async () => {
    await mount(TAIL_WITHOUT_THE_MESSAGE);

    expect(card().textContent).toContain('The Claude Code API could not answer');
    expect(card().textContent).not.toContain('The claude API');
  });

  it('names a key by its own label', async () => {
    const timedOut = 'API Error: 406 Post "https://dashscope-intl.aliyuncs.com/apps/anthropic/v1/messages": read tcp '
      + '[fdbd:dc53:2a:630::37]:38248->[64:ff9b::2fec:75bf]:443: read: connection timed out';
    const qwen = { ...SESSION, provider: 'qwen', engine: 'claude', model: 'qwen3.7-max' };
    const key = { slug: 'qwen', label: 'Qwen (Model Studio)', runtime: 'claude', presetSlug: 'qwen', engines: ['claude'],
      models: [{ value: 'qwen3.7-max', label: 'Qwen3.7 Max' }], defaultModel: 'qwen3.7-max' };
    const fallback = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(((path: string, ...rest: unknown[]) => {
      if (path === '/providers') return Promise.resolve([key]) as Promise<never>;
      if (path.startsWith(`/sessions/${SESSION_PUBLIC}`) && !path.slice(`/sessions/${SESSION_PUBLIC}`.length)) {
        return Promise.resolve(qwen) as Promise<never>;
      }
      if (path === '/sessions' || path.startsWith('/sessions?')) return Promise.resolve([qwen]) as Promise<never>;
      return (fallback as (...a: unknown[]) => Promise<never>)(path, ...rest);
    }) as typeof fallback);
    await mount([...TAIL_WITHOUT_THE_MESSAGE.slice(0, 3), { seq: 3_004, type: 'assistant', payload: { text: timedOut } }]);

    await act(async () => {
      await vi.waitFor(() => expect(card().textContent).toContain('The Qwen (Model Studio) API could not answer'),
        { timeout: 20_000, interval: 20 });
    });
    expect(card().textContent).not.toContain('The qwen API');
  });

  it('asks nobody when the message is right there in the window', async () => {
    await mount([
      { seq: 3_001, type: 'user', payload: { text: 'try that again' } },
      { seq: 3_004, type: 'assistant', payload: { text: RATE_LIMITED } },
    ]);

    await act(async () => {
      await vi.waitFor(() => expect(retryButton()).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });

    // (Not quoted back: the bubble is the line directly above, see `afterUserMsg`.)
    expect(retryButton()!.textContent).toBe('Retry now');
    expect(
      vi.mocked(getSessionRetryMessage).mock.calls.length,
      'the window answered — a second answer would be a request per session opened',
    ).toBe(0);
  });
});
