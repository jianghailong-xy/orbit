// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { MANAGED_RUNNER_COPY, type ManagedRunnerStatus } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A managed runner's workspace in the real console (WorkspaceConsole → WorkspaceView), driven by
 * the server state samples every client is rendered from. Its state stands above the composer;
 * asleep, a message is accepted rather than refused as offline, and sending it shows the runner
 * waking; before the runner was ever ready, its default workspace offers no engine for a first
 * session (the server would refuse it with MODEL_UNAVAILABLE); a failure's Retry calls the server's
 * retry. A self-managed runner's offline console, and the console of a server without the
 * capability, are what they were.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  // These call api.ts's own `api`, so each is replaced on its own.
  return {
    ...actual,
    api: vi.fn(),
    createInteractiveSession: vi.fn(),
    getSession: vi.fn(),
    getSessionEventPage: vi.fn(),
    getSessionRetryMessage: vi.fn(),
    listQueuedTurns: vi.fn(),
    resumeSession: vi.fn(),
  };
});
// jsdom has no IndexedDB.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, createInteractiveSession, getSession, getSessionEventPage, getSessionRetryMessage, listQueuedTurns, resumeSession } =
  await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceConsole } = await import('./WorkspaceConsole');
const { encodeId } = await import('../lib/idCodec');

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../shared/src/managed-runner-states.fixture.json'), 'utf8'),
) as {
  capabilities: { name: string; body: unknown }[];
  states: { name: string; status: ManagedRunnerStatus }[];
};
const state = (name: string) => fixture.states.find((c) => c.name === name)!.status;
const capability = (name: string) => fixture.capabilities.find((c) => c.name === name)!.body;

const MANAGED_RUNNER = state('sleeping').runnerId!;
const MANAGED_WORKSPACE = '33zx0JhRhJo8rd25d3qAT';
const OWN_RUNNER = encodeId('0195c0de-0000-7000-8000-0000000000b1');
const OWN_WORKSPACE = encodeId('0195c0de-0000-7000-8000-0000000000b2');
const NEW_SESSION = encodeId('0195c0de-0000-7000-8000-0000000000b3');
const ENDED_SESSION = encodeId('0195c0de-0000-7000-8000-0000000000b4');

/** A conversation that ended while its managed runner slept: the server says RUNNER_OFFLINE. */
const ENDED = {
  id: ENDED_SESSION,
  title: 'Tidy the release notes',
  status: 'SUCCEEDED',
  runStatus: 'SUCCEEDED',
  runState: 'SUCCEEDED',
  lifecycleState: 'OPEN',
  provider: 'claude',
  startedAt: '2026-10-09T06:00:00Z',
  createdAt: '2026-10-09T06:00:00Z',
  lastTurnAt: '2026-10-09T06:05:00Z',
  numTurns: 2,
  runtimeSessionId: 'runtime-1',
  assignedRunnerId: MANAGED_RUNNER,
  runnerId: MANAGED_RUNNER,
  workspaceId: MANAGED_WORKSPACE,
  workspace: { id: MANAGED_WORKSPACE, name: 'Default' },
  capabilities: { canSend: false, canResume: false, resumeBlockedReason: 'RUNNER_OFFLINE', canComplete: true, canRestore: false },
};

const runner = (id: string, name: string, online = false, auth = 'yes', opencode = false, enginesOverride?: unknown) => ({
  id,
  name,
  online,
  status: online ? 'ONLINE' : 'OFFLINE',
  maxConcurrent: 2,
  activeSessions: 0,
  engines:
    enginesOverride !== undefined
      ? enginesOverride
      : [{ engine: 'claude', installed: true, auth }, ...(opencode ? [{ engine: 'opencode', installed: true, auth: 'unknown' }] : [])],
});

interface Server {
  capabilities: unknown;
  /** What GET /managed-runner answers, in turn: the last one repeats. */
  statuses: ManagedRunnerStatus[];
  /** What the managed default workspace says it starts a session on. */
  lastProvider: string;
  /** Optional model seed on the managed workspace. */
  lastModel?: string;
  /** The owner's configured providers (GET /providers). */
  providers?: unknown[];
  /** The managed runner's row still reads online (it has just gone to sleep; its last beat is fresh). */
  managedOnline?: boolean;
  /** Claude Code's sign-in on the managed runner. */
  managedAuth?: 'yes' | 'no';
  /** Override the managed runner's reported engines (e.g. null before first heartbeat). */
  managedEngines?: unknown;
  /** The account's Completed list: one session unless a test says the account is new. */
  history?: unknown[];
  /** What GET /free-model-trial answers; unanswered when absent. */
  trial?: unknown;
}
let server: Server;
let statusReads = 0;
let workspaceReads = 0;

/** The owner's DeepSeek key, as GET /providers lists it: what the fixture's `deepseek` names. */
const DEEPSEEK_KEY = {
  slug: 'deepseek',
  label: 'DeepSeek',
  runtime: 'claude',
  presetSlug: 'deepseek',
  engines: ['claude', 'opencode', 'dsh'],
  models: [{ value: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash' }],
  defaultModel: 'deepseek-v4-flash',
};
let posted: { path: string; body: Record<string, unknown> }[] = [];

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  statusReads = 0;
  workspaceReads = 0;
  posted = [];
  vi.mocked(getSession).mockReset();
  vi.mocked(getSession).mockResolvedValue(ENDED as never);
  vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
  vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: '' } as never);
  vi.mocked(listQueuedTurns).mockImplementation(async () => []);
  vi.mocked(resumeSession).mockReset();
  vi.mocked(resumeSession).mockImplementation(async (sessionId: string) => {
    posted.push({ path: `/sessions/${sessionId}/resume`, body: {} });
    return { turnId: 'turn-3', placement: 'accepted' } as never;
  });
  vi.mocked(createInteractiveSession).mockReset();
  vi.mocked(createInteractiveSession).mockImplementation(async (body) => {
    posted.push({ path: '/sessions', body: body as unknown as Record<string, unknown> });
    return { id: NEW_SESSION };
  });
  apiMock.mockReset();
  apiMock.mockImplementation(((path: string, options?: { method?: string; body?: Record<string, unknown> }) => {
    if (options?.method === 'POST') {
      posted.push({ path, body: options.body ?? {} });
      if (path === '/managed-runner/retry') return Promise.resolve(state('preparing: requested'));
      return Promise.reject(new Error(`unstubbed POST ${path}`));
    }
    if (path === '/auth/capabilities') return Promise.resolve(server.capabilities);
    if (path === '/managed-runner') {
      const answer = server.statuses[Math.min(statusReads, server.statuses.length - 1)];
      statusReads += 1;
      return Promise.resolve(answer);
    }
    if (path === '/users/me') {
      return Promise.resolve({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/runners') {
      return Promise.resolve([
        runner(MANAGED_RUNNER, 'Managed runner', server.managedOnline, server.managedAuth, !!server.trial, server.managedEngines),
        runner(OWN_RUNNER, 'mac-01'),
      ]);
    }
    if (path === '/workspaces') {
      workspaceReads += 1;
      return Promise.resolve([
        { id: OWN_WORKSPACE, name: 'orbit', runnerId: OWN_RUNNER, createdAt: '2026-01-01T00:00:00Z', position: 0, lastProvider: 'claude' },
        {
          id: MANAGED_WORKSPACE,
          name: 'Default',
          runnerId: MANAGED_RUNNER,
          createdAt: '2026-10-09T00:00:00Z',
          position: null,
          lastProvider: server.lastProvider,
          ...(server.lastModel ? { lastModel: server.lastModel } : {}),
        },
      ]);
    }
    if (path.startsWith('/free-model-trial') && server.trial) return Promise.resolve(server.trial);
    if (path === '/providers') return Promise.resolve(server.providers ?? []);
    if (['/providers/pools', '/providers/shared-pools', '/session-tags', '/session-folders'].includes(path)) return Promise.resolve([]);
    if (path === '/sessions?view=completed&limit=1') return Promise.resolve(server.history ?? [{ id: 'earlier' }]);
    if (path.startsWith('/sessions?')) return Promise.resolve([]);
    if (path.startsWith(`/sessions/${ENDED_SESSION}`)) {
      if (path.includes('/diff')) return Promise.resolve({ files: [] });
      if (path.includes('/created-tasks')) return Promise.resolve({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return Promise.resolve([]);
    }
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return Promise.resolve({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/tasks/page')) return Promise.resolve({ items: [], nextCursor: null });
    return Promise.reject(new Error(`unstubbed endpoint: ${path}`));
  }) as typeof api);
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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('EventSource', class { onmessage = null; onerror = null; close() {} addEventListener() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
});

afterEach(async () => {
  const mountedRoot = root;
  const mountedClient = client;
  const mountedNode = container;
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
    mountedNode?.remove();
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    vi.unstubAllGlobals();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  }
});

async function waitForUi(assertion: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(assertion, { timeout: 8_000, interval: 20 });
  });
}

const mounted = () => {
  if (!container) throw new Error('not mounted');
  return container;
};
const composer = () => mounted().querySelector<HTMLTextAreaElement>('.workspace-composer textarea')!;
const sendButton = () => mounted().querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
const notice = () => mounted().querySelector<HTMLElement>('.workspace-composer .managed-runner-notice');
const noticeTitle = () => notice()?.querySelector('.managed-runner-notice-title')?.textContent ?? null;
/** Asleep is one calm line above the composer, the shared words, instead of the notice (owner, 2026-11-14). */
const asleepLine = () => mounted().querySelector('.managed-runner-composer-line')?.textContent ?? null;

/** Open the New Session draft of a workspace in the console, the way its route does (or `entry`). */
async function open(workspaceId: string, entry = `/workspaces/${workspaceId}/new`): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client!}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route element={<WorkspaceConsole />}>
              <Route path="workspaces/:id/*" />
              <Route path="sessions/:id" />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitForUi(() => expect(composer()).toBeTruthy());
}

async function type(text: string): Promise<void> {
  const area = composer();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('a managed workspace in the console', () => {
  it('asleep: says so, takes a message instead of refusing it as offline, and shows the runner waking', async () => {
    server = {
      capabilities: capability('switched on'),
      statuses: [state('sleeping'), state('waking: a message asked the sleeping runner')],
      lastProvider: 'claude',
    };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(asleepLine()).toBe(MANAGED_RUNNER_COPY.asleep.composer));
    expect(notice()).toBeNull();
    // Not "Runner offline", no registration anywhere, and the engine it was ready with is offered.
    expect(composer().placeholder).toBe('Send this workspace a task…');
    expect(mounted().textContent?.toLowerCase()).not.toContain('register');
    expect(mounted().querySelector('.np-hero')).toBeTruthy();
    expect(mounted().querySelector('.composer-model-chip')).toBeTruthy();

    await type('Pick up where we left off');
    await waitForUi(() => expect(sendButton().disabled).toBe(false));
    await act(async () => sendButton().click());

    await waitForUi(() => expect(posted.map(({ path }) => path)).toEqual(['/sessions']));
    expect(posted[0].body.workspaceId).toBe(MANAGED_WORKSPACE);
    // The send asks the status again at once: the message is what woke it.
    await waitForUi(() => expect(noticeTitle()).toBe('Waking your managed runner'));
  });

  it('just gone to sleep, its row still online: a message reads the status at once, so it shows waking', async () => {
    // Seen on the lab's k3s (T07): a runner asleep for 15 s still read online (last beat 30 s old), so the
    // console went on saying "asleep" while the message woke it and was answered.
    server = {
      capabilities: capability('switched on'),
      statuses: [state('sleeping'), state('waking: a message asked the sleeping runner')],
      lastProvider: 'claude',
      managedOnline: true,
    };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(asleepLine()).toBe(MANAGED_RUNNER_COPY.asleep.composer));
    expect(notice()).toBeNull();
    const reads = statusReads;
    await type('Wake up');
    await waitForUi(() => expect(sendButton().disabled).toBe(false));
    await act(async () => sendButton().click());
    await waitForUi(() => expect(posted.map(({ path }) => path)).toEqual(['/sessions']));
    await waitForUi(() => expect(statusReads).toBeGreaterThan(reads));
    await waitForUi(() => expect(noticeTitle()).toBe('Waking your managed runner'));
  });

  it('before it was ever ready: an existing workspace offers its engine and lets the server queue the session', async () => {
    server = { capabilities: capability('switched on'), statuses: [state('preparing: starting')], lastProvider: 'claude' };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Preparing your managed runner'));
    expect(mounted().querySelector('.np-hero')).toBeTruthy();
    expect(mounted().querySelector('.composer-model-chip')).toBeTruthy();
    expect(composer().placeholder).toBe('Send this workspace a task…');
    await type('Hello');
    expect(sendButton().disabled).toBe(false);
  });

  it('preparing Orbit Cloud runner with free-model trial eligible: brand-new user composes, accepts FreeModelCard, and queues immediately', async () => {
    const FREE = 'opencode/deepseek-v4.1-flash-free';
    server = {
      capabilities: capability('switched on'),
      statuses: [{ ...state('preparing: starting'), firstSessionProvider: 'opencode' }],
      lastProvider: 'opencode',
      lastModel: FREE,
      managedOnline: false,
      managedEngines: null,
      history: [],
      trial: {
        eligible: true,
        reason: null,
        consented: false,
        models: [{ id: FREE, label: 'DeepSeek V4.1 Flash', dataPolicy: 'NONE', isDefault: true }],
        defaultModel: FREE,
      },
    };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Preparing your managed runner'));
    expect(mounted().querySelector('.composer-model-chip.is-no-model')).toBeNull();
    expect(composer().placeholder).toBe('Send this workspace a task…');

    await type('Build a quick hello world script');
    await waitForUi(() => expect(sendButton().disabled).toBe(false));
    await act(async () => sendButton().click());

    // Held under FreeModelCard until the user accepts; nothing posted yet.
    await waitForUi(() => expect(mounted().querySelector('.fmc')).toBeTruthy());
    expect(mounted().textContent).toContain('Not sent yet');
    expect(mounted().querySelector('.fmc')?.textContent).toContain('No model is connected yet');
    expect(posted).toEqual([]);

    const useFree = [...mounted().querySelectorAll<HTMLButtonElement>('.fmc button')].find(
      (button) => button.textContent === 'Use the free model',
    )!;
    expect(useFree).toBeTruthy();
    await act(async () => useFree.click());

    await waitForUi(() => expect(posted.map(({ path }) => path)).toEqual(['/sessions']));
    expect(posted[0].body).toMatchObject({
      prompt: 'Build a quick hello world script',
      workspaceId: MANAGED_WORKSPACE,
      engine: 'opencode',
      provider: 'opencode',
      model: FREE,
      freeTrial: true,
      freeTrialConsent: true,
    });
    expect(posted[0].body).not.toHaveProperty('assignedRunnerId');
  });

  it('waiting for capacity with the owner\'s key named: the first session is offered on it and sent with nothing named', async () => {
    server = {
      capabilities: capability('switched on'),
      statuses: [state("waiting for capacity before the first start, a first session waits on the owner's key")],
      lastProvider: 'deepseek',
      providers: [DEEPSEEK_KEY],
    };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Waiting for capacity'));
    // The runner's state stays above the composer, and the draft offers the key's engine and model.
    expect(notice()!.textContent).toContain('It starts by itself when room frees up');
    await waitForUi(() => expect(mounted().querySelector('.np-hero')).toBeTruthy());
    expect(mounted().querySelector('.composer-model-chip')).toBeTruthy();
    expect(mounted().textContent?.toLowerCase()).not.toContain('register');

    await type('Start on the release notes');
    await waitForUi(() => expect(sendButton().disabled).toBe(false));
    await act(async () => sendButton().click());
    await waitForUi(() => expect(posted.map(({ path }) => path)).toEqual(['/sessions']));
    // Nothing named: the server's own default for the workspace — the key — is what it queues on.
    expect(posted[0].body.workspaceId).toBe(MANAGED_WORKSPACE);
    expect(posted[0].body.provider).toBeUndefined();
    expect(posted[0].body.engine).toBeUndefined();
    expect(posted[0].body.model).toBe('deepseek-v4-flash');
  });

  it('the owner adds a key while it waits: the ordinary workspace follows the server provider seed', async () => {
    server = {
      capabilities: capability('switched on'),
      statuses: [state('waiting for capacity before the first start')],
      lastProvider: 'claude',
      providers: [],
    };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Waiting for capacity'));
    expect(mounted().querySelector('.np-hero')).toBeTruthy();
    const readsBefore = workspaceReads;

    // The key is added: the server now names it for a first session, and derives it as the workspace's default.
    server.statuses = [state("waiting for capacity before the first start, a first session waits on the owner's key")];
    server.lastProvider = 'deepseek';
    server.providers = [DEEPSEEK_KEY];
    statusReads = 0;
    await act(async () => {
      await client!.invalidateQueries({ queryKey: ['providers'] });
      await client!.invalidateQueries({ queryKey: ['managed-runner'] });
    });
    await waitForUi(() => expect(workspaceReads).toBeGreaterThan(readsBefore));
    await waitForUi(() => expect(mounted().querySelector('.np-hero')).toBeTruthy());

    await type('Hello');
    await waitForUi(() => expect(sendButton().disabled).toBe(false));
    await act(async () => sendButton().click());
    await waitForUi(() => expect(posted.map(({ path }) => path)).toEqual(['/sessions']));
    expect(posted[0].body.model).toBe('deepseek-v4-flash');
  });

  it('started without a signed-in runtime: keeps its notice and existing workspace engine', async () => {
    server = {
      capabilities: capability('switched on'),
      statuses: [state('model unavailable: started without a signed-in runtime')],
      lastProvider: 'claude',
    };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Orbit Cloud needs a model'));
    // Board free-model-trial/04 ②: Connect a model, opened here, in place of a link away.
    expect([...notice()!.querySelectorAll('a')]).toEqual([]);
    const connect = [...notice()!.querySelectorAll('button')].find((b) => b.textContent === 'Connect a model')!;
    await act(async () => connect.click());
    await waitForUi(() => expect(document.querySelector('[data-testid="connect-model"]')).toBeTruthy());
    expect(document.querySelector('[data-testid="connect-model"] a[href="/settings/providers/new"]')).toBeTruthy();
    expect(mounted().querySelector('.np-hero')).toBeTruthy();
    expect(mounted().querySelector('.composer-model-chip')).toBeTruthy();
    await type('Hello');
    expect(sendButton().disabled).toBe(false);
  });

  it('no model and OpenCode on Orbit Cloud: offers no free model it cannot run, and the chip opens Connect a model', async () => {
    // Board free-model-trial/04 ②: the trial is off on Orbit Cloud until OpenCode approves it, so listing its free
    // models there ticked one that a send would be refused on.
    server = {
      capabilities: capability('switched on'),
      statuses: [state('model unavailable: started without a signed-in runtime')],
      lastProvider: 'opencode',
      managedAuth: 'no',
      trial: { eligible: false, reason: 'MANAGED_RUNNER', consented: false, models: [], defaultModel: 'opencode/deepseek-v4.1-flash-free' },
    };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(mounted().querySelector('.composer-model-chip.is-no-model')?.textContent).toBe('No model'));
    await act(async () => (mounted().querySelector('.composer-model-chip.is-no-model') as HTMLButtonElement).click());
    await waitForUi(() => expect(document.querySelector('[data-testid="connect-model"]')).toBeTruthy());
    expect(document.body.textContent).toContain('for Orbit Cloud · your message stays here');
    expect(document.body.textContent).not.toContain('DeepSeek V4.1 Flash');
  });

  it('no signed-in runtime and keyless OpenCode on Orbit Cloud: does not silently fall back to OpenCode', async () => {
    server = {
      capabilities: capability('switched on'),
      statuses: [state('model unavailable: started without a signed-in runtime')],
      lastProvider: 'claude',
      managedOnline: true,
      managedAuth: 'no',
      trial: { eligible: false, reason: 'MANAGED_RUNNER', consented: false, models: [], defaultModel: 'opencode/deepseek-v4.1-flash-free' },
    };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Orbit Cloud needs a model'));
    expect(mounted().querySelector('.np-card')?.getAttribute('aria-label')).toBe('Engine: Claude Code');
    await type('hello');
    expect(sendButton().disabled).toBe(true);
  });

  it('failed: Retry calls the server’s retry with the revision it read, and the console follows the answer', async () => {
    server = { capabilities: capability('switched on'), statuses: [state('failed: retryable')], lastProvider: 'claude' };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Managed runner failed'));
    expect(composer().placeholder).toBe('Managed runner failed');
    const retry = [...notice()!.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!;
    await act(async () => retry.click());
    await waitForUi(() => expect(posted.map(({ path }) => path)).toEqual(['/managed-runner/retry']));
    expect(posted[0].body.revision).toBe(state('failed: retryable').revision);
    expect(typeof posted[0].body.idempotencyKey).toBe('string');
    await waitForUi(() => expect(noticeTitle()).toBe('Preparing your managed runner'));
  });

  it('asleep, a conversation that ended: its message resumes it rather than being refused as offline', async () => {
    server = {
      capabilities: capability('switched on'),
      statuses: [state('sleeping'), state('waking: a message asked the sleeping runner')],
      lastProvider: 'claude',
    };
    await open(MANAGED_WORKSPACE, `/sessions/${ENDED_SESSION}`);
    await waitForUi(() => expect(asleepLine()).toBe(MANAGED_RUNNER_COPY.asleep.composer));
    expect(notice()).toBeNull();
    await waitForUi(() => expect(mounted().textContent).toContain('Send a message to resume this session.'));
    expect(mounted().textContent).not.toContain('cannot accept messages');

    await type('One more thing');
    await waitForUi(() => expect(sendButton().disabled).toBe(false));
    await act(async () => sendButton().click());
    await waitForUi(() => expect(posted.map(({ path }) => path)).toEqual([`/sessions/${ENDED_SESSION}/resume`]));
    expect(vi.mocked(resumeSession).mock.calls[0].slice(0, 2)).toEqual([ENDED_SESSION, 'One more thing']);
    expect(createInteractiveSession).not.toHaveBeenCalled();
    await waitForUi(() => expect(noticeTitle()).toBe('Waking your managed runner'));
  });

  it('removed: says so and takes nothing', async () => {
    server = { capabilities: capability('switched on'), statuses: [state('removed')], lastProvider: 'claude' };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Managed runner removed'));
    expect(composer().placeholder).toBe('Managed runner removed');
    await type('Hello');
    expect(sendButton().disabled).toBe(true);
  });
});

describe('what stays as it was', () => {
  it('a self-managed runner offline: no managed notice, and "Runner offline" as before', async () => {
    server = { capabilities: capability('switched on'), statuses: [state('failed: retryable')], lastProvider: 'claude' };
    await open(OWN_WORKSPACE);
    await waitForUi(() => expect(composer().placeholder).toBe('Runner offline'));
    expect(notice()).toBeNull();
    await type('Hello');
    expect(sendButton().disabled).toBe(true);
  });

  it('without the capability, a conversation that ended on it is refused as offline, as before', async () => {
    server = { capabilities: capability('switched off'), statuses: [state('sleeping')], lastProvider: 'claude' };
    await open(MANAGED_WORKSPACE, `/sessions/${ENDED_SESSION}`);
    await waitForUi(() => expect(mounted().textContent).toContain(ENDED.title));
    await waitForUi(() => expect(composer().placeholder).toBe('Runner offline'));
    expect(notice()).toBeNull();
    expect(statusReads).toBe(0);
  });

  it('without the capability the managed workspace is one more offline runner, and its status is never read', async () => {
    server = { capabilities: capability('switched off'), statuses: [state('sleeping')], lastProvider: 'claude' };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(composer().placeholder).toBe('Runner offline'));
    expect(notice()).toBeNull();
    expect(statusReads).toBe(0);
    await type('Hello');
    expect(sendButton().disabled).toBe(true);
  });
});

/**
 * A new account's first draft in its managed default workspace wears the welcome card
 * (docs/mocks/new-user-onboarding, P1 and P2) in place of the runner's notice and the engine hero.
 */
describe('an ordinary workspace on the managed runner', () => {
  it('keeps the session hero for a new account, without the removed welcome draft', async () => {
    server = { capabilities: capability('switched on'), statuses: [state('preparing: starting')], lastProvider: 'claude', history: [] };
    await open(MANAGED_WORKSPACE);
    await waitForUi(() => expect(noticeTitle()).toBe('Preparing your managed runner'));
    expect(mounted().querySelector('.welcome-card')).toBeNull();
    expect(mounted().querySelector('.np-hero')).toBeTruthy();
  });
});
