// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveSessionTurn } from '../api';
import type { Runner } from './TasksSidePanel';
import type { RunEvent } from './Transcript';

/**
 * The free-model trial on the new-session page (board docs/mocks/free-model-trial/01-one-tap-card): an owner with no
 * model connected sends a first message, which is held ('Not sent yet') under a card offering an OpenCode free model.
 * One press of 'Use the free model' sends one create carrying freeTrial and freeTrialConsent and the message as typed;
 * 'Connect your own' turns the card into the connect options and keeps the message held. An owner who accepted once
 * goes straight onto the trial, and one who is not offered it never sees the card.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    getSessionEventPage: vi.fn(),
    listQueuedTurns: vi.fn(),
    cancelQueuedTurn: vi.fn(),
    steerQueuedTurn: vi.fn(),
    sendTurn: vi.fn(),
    createInteractiveSession: vi.fn(),
  };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, cancelQueuedTurn, getSessionEventPage, listQueuedTurns, sendTurn, steerQueuedTurn } = await import('../api');
const apiMock = vi.mocked(api);
const cancelMock = vi.mocked(cancelQueuedTurn);
const steerMock = vi.mocked(steerQueuedTurn);
const sendMock = vi.mocked(sendTurn);
const { createInteractiveSession } = await import('../api');
const createMock = vi.mocked(createInteractiveSession);
const { WorkspaceView } = await import('./WorkspaceView');
const { ToastViewport } = await import('./ToastViewport');
const { clearToasts } = await import('../lib/toastStore');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-000000000041';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000042');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-000000000043');
const WORDS = 'Add a dark mode toggle to the settings page';
const FREE = 'opencode/deepseek-v4.1-flash-free';

const ORBIT_MODEL = { value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000 };
let providerRows: unknown[] | null = null;

const RUNNER = {
  id: RUNNER_ID,
  name: 'hpc',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  // A new user's machine: Claude Code and Codex installed and not signed in, OpenCode installed.
  engines: [
    { engine: 'claude', installed: true, auth: 'no' },
    { engine: 'codex', installed: true, auth: 'no' },
    { engine: 'opencode', installed: true },
  ],
} satisfies Runner;

type Eligibility = { eligible: boolean; reason: string | null; consented: boolean };
const ELIGIBLE: Eligibility = { eligible: true, reason: null, consented: false };
let eligibility: Eligibility = ELIGIBLE;
let eligibilityReads: string[] = [];
/** `orbitModels` of the same read: absent on a server without Orbit's own models. */
let orbit: { eligible: boolean; reason: string | null; accepted: boolean } | null = null;
/** POST /orbit-models/credit: how many presses reached it, and what it answers. */
let credits = 0;
let creditAnswer: () => Promise<unknown> = async () => ({});
let session: Record<string, unknown> = {};

const SESSION_BASE = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: 'Fix the export script',
  status: 'AWAITING_INPUT',
  provider: 'claude',
  createdAt: '2026-10-15T09:00:00Z',
  updatedAt: '2026-10-15T09:40:00Z',
};

/** A finished exchange: the session waits for the next message. */
const IDLE: RunEvent[] = [
  { seq: 1, type: 'user', turnId: 'turn-1', ts: '2026-10-15T09:40:00Z', payload: { text: 'export last night' } },
  { seq: 2, type: 'assistant', turnId: 'turn-1', ts: '2026-10-15T09:41:00Z', payload: { text: 'Done, the export finished.' } },
  { seq: 3, type: 'turn_end', turnId: 'turn-1', ts: '2026-10-15T09:41:01Z', payload: {} },
];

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

let events: RunEvent[] = IDLE;
let queue: ActiveSessionTurn[] = [];
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};
const composer = (): HTMLTextAreaElement | null => mounted().querySelector<HTMLTextAreaElement>('.composer-field textarea');
const bubble = (): HTMLElement | undefined =>
  [...mounted().querySelectorAll<HTMLElement>('.chat-user-wrap')].find((w) => w.textContent?.includes(WORDS));
const buttonIn = (scope: Element | undefined, label: string): HTMLElement | undefined =>
  [...(scope?.querySelectorAll<HTMLElement>('button') ?? [])].find((b) => b.textContent === label);

const waitForUi = async (assertion: () => void): Promise<void> => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await vi.waitFor(assertion, { timeout: 20_000, interval: 20 });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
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
  events = IDLE;
  eligibility = ELIGIBLE;
  eligibilityReads = [];
  orbit = null;
  credits = 0;
  providerRows = null;
  creditAnswer = async () => ({});
  session = SESSION_BASE;
  FakeEventSource.open = [];
  queue = [];
  apiMock.mockReset();
  cancelMock.mockReset();
  steerMock.mockReset();
  sendMock.mockReset();
  createMock.mockReset();
  where = '';
  vi.mocked(listQueuedTurns).mockImplementation(async () => queue);
  vi.mocked(getSessionEventPage).mockImplementation(async () => ({ events, hasMore: false }) as never);
  apiMock.mockImplementation((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (path.startsWith('/free-model-trial')) {
      eligibilityReads.push(path);
      return reply({
        ...eligibility,
        models: [{ id: FREE, label: 'DeepSeek V4.1 Flash', dataPolicy: 'NONE', isDefault: true }],
        defaultModel: FREE,
        ...(orbit
          ? { orbitModels: { ...orbit, provider: 'orbit-models', models: [ORBIT_MODEL], defaultModel: ORBIT_MODEL.value } }
          : {}),
      });
    }
    if (path === '/orbit-models/credit') {
      credits += 1;
      return creditAnswer() as Promise<never>;
    }
    if (path === '/providers' && providerRows) return reply(providerRows);
    if (path === '/users/me') {
      return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_PUBLIC, name: 'dp', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
    }
    if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
      if (path.includes('/events/page')) return reply({ events, hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply(session);
    }
    // The session a first message opens: its own detail, an empty conversation, nothing else yet.
    const other = /^\/sessions\/([^/?]+)(\/[^?]*)?/.exec(path);
    if (other && other[1] !== SESSION_PUBLIC && !['listing', 'counts'].includes(other[1])) {
      if (!other[2]) return reply({ ...SESSION_BASE, id: other[1], status: 'PENDING' });
      if (other[2] === '/events/page') return reply({ events: [], hasMore: false });
      if (other[2] === '/created-tasks') return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply([]);
    }
    if (path.startsWith('/sessions')) return reply([session]);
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
    await act(async () => clearToasts());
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

let where = '';
function Where() {
  where = useLocation().pathname;
  return null;
}

async function mountSession(
  ready: () => void,
  entry = `/sessions/${SESSION_PUBLIC}`,
  props: { runner?: Runner; managed?: import('../lib/managedRunner').ManagedRunner | null } = {},
): Promise<void> {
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
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="*" element={<WorkspaceView runner={props.runner ?? RUNNER} managed={props.managed ?? null} />} />
          </Routes>
          <Where />
          <ToastViewport />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitForUi(ready);
}


/** Types into the composer, as the reader does. */
async function type(words: string): Promise<HTMLTextAreaElement> {
  const box = composer()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  box.focus();
  return box;
}
async function pressEnter(box: HTMLTextAreaElement): Promise<void> {
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
}

const NEW_PAGE = `/workspaces/${WORKSPACE_PUBLIC}/new`;
const NEW_SESSION = encodeId('0195c0de-0000-7000-8000-000000000044');
const card = (): HTMLElement | null => mounted().querySelector<HTMLElement>('.fmc');
const buttonNamed = (label: string): HTMLElement | undefined => buttonIn(mounted(), label);

async function sendFirstMessage(): Promise<void> {
  await mountSession(() => expect(composer()).not.toBeNull(), NEW_PAGE);
  // The read has come back before the reader sends, as it has long before anyone has typed a sentence.
  await waitForUi(() => expect(eligibilityReads.length).toBeGreaterThan(0));
  await pressEnter(await type(WORDS));
}

describe('the free-model card on a first message', { timeout: 60_000 }, () => {
  it('asks about this runner and workspace', async () => {
    createMock.mockResolvedValue({ id: NEW_SESSION });
    await sendFirstMessage();
    expect(eligibilityReads[0]).toBe(`/free-model-trial?runnerId=${RUNNER_ID}&workspaceId=${WORKSPACE_PUBLIC}`);
  });

  it('holds the message, Not sent yet, under the card naming the model and its policy, and sends nothing', async () => {
    await sendFirstMessage();

    await waitForUi(() => expect(card()).not.toBeNull());
    expect(bubble()?.textContent).toContain('Not sent yet');
    expect(composer()!.value).toBe('');
    const text = card()!.textContent ?? '';
    expect(text).toContain('No model is connected yet');
    expect(text).toContain('Try it now with a free model: DeepSeek V4.1 Flash, through OpenCode.');
    expect(text).toContain(
      "Your messages and code go to OpenCode and DeepSeek. They keep nothing and don't train on it. Free models can be slower and less capable.",
    );
    expect(buttonIn(card()!, 'Use the free model')).toBeTruthy();
    expect(buttonIn(card()!, 'Connect your own')).toBeTruthy();
    expect(createMock).not.toHaveBeenCalled();
    // One first message at a time: a second waits for the card's answer.
    await type('something else');
    expect(mounted().querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(true);
  });

  it("sends one create on 'Use the free model', with freeTrial, freeTrialConsent and the message unchanged", async () => {
    createMock.mockResolvedValue({ id: NEW_SESSION });
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());

    await click(buttonNamed('Use the free model')!);
    await waitForUi(() => expect(where).toBe(`/sessions/${NEW_SESSION}`));
    expect(createMock).toHaveBeenCalledTimes(1);
    const body = createMock.mock.calls[0][0];
    expect(body).toMatchObject({
      prompt: WORDS,
      engine: 'opencode',
      provider: 'opencode',
      model: FREE,
      freeTrial: true,
      freeTrialConsent: true,
      workspaceId: WORKSPACE_PUBLIC,
    });
    expect(body).not.toHaveProperty('assignedRunnerId');
    expect(body.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(card()).toBeNull();
  });

  it('goes straight onto the trial with no card once the account has accepted it', async () => {
    eligibility = { ...ELIGIBLE, consented: true };
    createMock.mockResolvedValue({ id: NEW_SESSION });
    await sendFirstMessage();

    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(card()).toBeNull();
    const body = createMock.mock.calls[0][0];
    expect(body).toMatchObject({ prompt: WORDS, engine: 'opencode', provider: 'opencode', model: FREE, freeTrial: true });
    expect(body.freeTrialConsent).toBeUndefined();
    await waitForUi(() => expect(where).toBe(`/sessions/${NEW_SESSION}`));
  });

  it("first run's Use a free model for now, pressed in this browser, sends the first message on the trial with consent", async () => {
    const stored: Record<string, string> = { 'orbit.firstRun.modelStep.user-1': 'free' };
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored[key] ?? null, setItem: () => {}, removeItem: () => {} });
    createMock.mockResolvedValue({ id: NEW_SESSION });
    await sendFirstMessage();

    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(card()).toBeNull();
    expect(createMock.mock.calls[0][0]).toMatchObject({ prompt: WORDS, model: FREE, freeTrial: true, freeTrialConsent: true });
  });

  it("another account's first-run choice in this browser pre-selects nothing: the card asks", async () => {
    const stored: Record<string, string> = { 'orbit.firstRun.modelStep.someone-else': 'free' };
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored[key] ?? null, setItem: () => {}, removeItem: () => {} });
    await sendFirstMessage();

    await waitForUi(() => expect(card()).not.toBeNull());
    expect(createMock).not.toHaveBeenCalled();
  });

  it('never shows the card to an owner who is not offered the trial, and sends as today', async () => {
    eligibility = { eligible: false, reason: 'ENGINE_SIGNED_IN', consented: false };
    createMock.mockResolvedValue({ id: NEW_SESSION });
    await sendFirstMessage();

    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(card()).toBeNull();
    const body = createMock.mock.calls[0][0];
    expect(body.prompt).toBe(WORDS);
    expect(body.freeTrial).toBeUndefined();
    expect(body.freeTrialConsent).toBeUndefined();
  });

  it("turns the card into the connect options on 'Connect your own', with the message still held", async () => {
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());

    await click(buttonNamed('Connect your own')!);
    await waitForUi(() => expect(card()?.textContent).toContain('Connect a model'));
    const options = [...card()!.querySelectorAll('.fmc-option')].map((option) => option.textContent);
    expect(options).toEqual(['Sign in Claude Codesubscription', 'Sign in Codexsubscription', 'Add an API keyany vendor']);
    expect(card()!.querySelector<HTMLAnchorElement>('a.fmc-option')?.target).toBe('_blank');
    expect(bubble()?.textContent).toContain('Not sent yet');
    expect(createMock).not.toHaveBeenCalled();

    await click(buttonNamed('Back to the free model')!);
    await waitForUi(() => expect(card()?.textContent).toContain('No model is connected yet'));
    expect(bubble()?.textContent).toContain('Not sent yet');
    expect(createMock).not.toHaveBeenCalled();
  });

  it('runs the held message as any first message once a model is connected while it waits', async () => {
    createMock.mockResolvedValue({ id: NEW_SESSION });
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());
    await click(buttonNamed('Connect your own')!);
    await waitForUi(() => expect(card()?.textContent).toContain('Connect a model'));

    // A key added in another tab: the next read says the owner has a model.
    eligibility = { eligible: false, reason: 'MODEL_KEY', consented: false };
    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
    const body = createMock.mock.calls[0][0];
    expect(body.prompt).toBe(WORDS);
    expect(body.freeTrial).toBeUndefined();
    await waitForUi(() => expect(where).toBe(`/sessions/${NEW_SESSION}`));
  });

  it('allows composing, showing FreeModelCard, accepting consent, and queueing while a managed runner is Preparing', async () => {
    createMock.mockResolvedValue({ id: NEW_SESSION });
    const preparingRunner: Runner = {
      id: RUNNER_ID,
      name: 'Orbit Cloud',
      online: false,
      maxConcurrent: 2,
      activeSessions: 0,
      engines: undefined,
    };
    const preparingManaged: import('../lib/managedRunner').ManagedRunner = {
      status: {
        contractVersion: 1,
        enabled: true,
        managementState: 'STARTING',
        desiredState: 'RUNNING',
        usable: false,
        runnerId: RUNNER_ID,
        workspaceId: WORKSPACE_PUBLIC,
        initialProvider: null,
        firstSessionProvider: 'opencode',
        revision: 2,
        reason: null,
        actions: { canEnsure: false, canRetry: false, canWake: false, canSleep: false, canDelete: false },
      } as unknown as import('../lib/managedRunner').ManagedRunner['status'],
      display: {
        kind: 'preparing',
        title: 'Preparing your managed runner',
        detail: 'Orbit is setting up a runner for you. Sessions can start here once it is ready.',
        retry: false,
        ensure: false,
        signIn: false,
        acceptsWork: true,
        startsNewSession: true,
        moving: true,
      },
    };
    await mountSession(() => expect(composer()).not.toBeNull(), NEW_PAGE, {
      runner: preparingRunner,
      managed: preparingManaged,
    });
    await waitForUi(() => expect(eligibilityReads.length).toBeGreaterThan(0));
    const readsBeforeAccept = eligibilityReads.length;

    await pressEnter(await type(WORDS));
    await waitForUi(() => expect(card()).not.toBeNull());
    expect(bubble()?.textContent).toContain('Not sent yet');
    expect(createMock).not.toHaveBeenCalled();

    await click(buttonNamed('Use the free model')!);
    await waitForUi(() => expect(where).toBe(`/sessions/${NEW_SESSION}`));
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0][0]).toMatchObject({
      prompt: WORDS,
      engine: 'opencode',
      provider: 'opencode',
      model: FREE,
      freeTrial: true,
      freeTrialConsent: true,
      workspaceId: WORKSPACE_PUBLIC,
    });
    expect(createMock.mock.calls[0][0]).not.toHaveProperty('assignedRunnerId');
    expect(eligibilityReads.length).toBeGreaterThanOrEqual(readsBeforeAccept);
  });
});

describe('a free-trial session', { timeout: 60_000 }, () => {
  it("names its model '<label> · Free trial' in the model pill", async () => {
    session = { ...SESSION_BASE, provider: 'opencode', engine: 'opencode', model: FREE, freeTrial: true };
    await mountSession(() => expect(composer()).not.toBeNull());
    await waitForUi(() =>
      expect(mounted().querySelector('.composer-model-chip')?.textContent).toBe('DeepSeek V4.1 Flash · Free trial'),
    );
    expect(mounted().querySelector('.composer-model-chip')?.classList.contains('is-free-trial')).toBe(true);
    // The phone rule that lets Orbit's label shrink is not this one's.
    expect(mounted().querySelector('.is-orbit-model')).toBeNull();
  });

  it("drops 'Free trial' once the session runs on the owner's own key", async () => {
    session = { ...SESSION_BASE, provider: 'my-deepseek', engine: 'opencode', model: 'deepseek-v4.1-flash-1214', freeTrial: true };
    await mountSession(() => expect(composer()).not.toBeNull());
    await waitForUi(() => expect(mounted().querySelector('.composer-model-chip')).not.toBeNull());
    expect(mounted().querySelector('.composer-model-chip')?.textContent).not.toContain('Free trial');
    expect(mounted().querySelector('.composer-model-chip.is-free-trial')).toBeNull();
  });

  it('leaves the pill of any other session alone', async () => {
    session = { ...SESSION_BASE, provider: 'opencode', engine: 'opencode', model: FREE };
    await mountSession(() => expect(composer()).not.toBeNull());
    await waitForUi(() => expect(mounted().querySelector('.composer-model-chip')).not.toBeNull());
    expect(mounted().querySelector('.composer-model-chip')?.textContent).not.toContain('Free trial');
    expect(mounted().querySelector('.composer-model-chip.is-free-trial')).toBeNull();
  });
});

const OFFERED = { eligible: true, reason: null, accepted: false };
const ON_ORBIT = { prompt: WORDS, engine: 'opencode', provider: 'orbit-models', model: 'deepseek-flash', workspaceId: WORKSPACE_PUBLIC };
/** Orbit Cloud with OpenCode's free models off there, as it runs today. */
const NO_TRIAL: Eligibility = { eligible: false, reason: 'MANAGED_RUNNER', consented: false };

describe("Orbit's model on a first message", { timeout: 60_000 }, () => {
  beforeEach(() => {
    orbit = OFFERED;
    eligibility = NO_TRIAL;
    createMock.mockResolvedValue({ id: NEW_SESSION });
  });

  it.each([false, true])('sends a team first message without a free-model card when Orbit models are enabled: %s', async (enabled) => {
    orbit = enabled ? { eligible: false, reason: 'TEAM_ACCOUNT', accepted: false } : null;
    await mountSession(() => expect(composer()).not.toBeNull(), NEW_PAGE, {
      runner: { ...RUNNER, teamShared: true },
    });
    await pressEnter(await type(WORDS));
    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
    const [body] = createMock.mock.calls[0];
    expect(body).toMatchObject({ prompt: WORDS, workspaceId: WORKSPACE_PUBLIC });
    expect(body).not.toHaveProperty('provider');
    expect(body).not.toHaveProperty('freeTrial');
    expect(card()).toBeNull();
    expect(eligibilityReads).toEqual([]);
    expect(credits).toBe(0);
  });

  it('holds the message under the card, in the words of board 01, and sends nothing', async () => {
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());
    expect(bubble()?.textContent).toContain('Not sent yet');
    const text = card()!.textContent ?? '';
    expect(text).toContain('No model is connected yet');
    expect(text).toContain("Start now on Orbit's model, DeepSeek V4.1 Flash. Your first $0.50 of use is free.");
    expect(text).toContain(
      'Your messages, and the code the agent reads, go through Orbit to DeepSeek. When the free use is finished, the agent stops. Nothing is charged unless you turn it on.',
    );
    expect(credits).toBe(0);
    expect(createMock).not.toHaveBeenCalled();
    expect(mounted().querySelector('.composer-model-chip')?.textContent).toContain('DeepSeek V4.1 Flash');
  });

  it("comes before OpenCode's free models where both are offered", async () => {
    eligibility = ELIGIBLE;
    await sendFirstMessage();
    await waitForUi(() => expect(card()?.dataset.offer).toBe('orbit'));
    expect(mounted().querySelectorAll('.fmc')).toHaveLength(1);
  });

  it("asks even an account that accepted OpenCode's free models: that was another offer", async () => {
    eligibility = { ...ELIGIBLE, consented: true };
    await sendFirstMessage();
    await waitForUi(() => expect(card()?.dataset.offer).toBe('orbit'));
    expect(createMock).not.toHaveBeenCalled();
  });

  describe("with OpenCode's own models picked for this draft", () => {
    const menuRow = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.startsWith(name));
    const pickProvider = async (name: string): Promise<void> => {
      await click(mounted().querySelector('.composer-model-chip')!);
      await waitForUi(() => expect(menuRow('Provider')).toBeTruthy());
      await click(menuRow('Provider')!);
      await waitForUi(() => expect(menuRow(name)).toBeTruthy());
      await click(menuRow(name)!);
    };
    const chip = () => mounted().querySelector('.composer-model-chip')!;
    const openDraft = async (): Promise<void> => {
      await mountSession(() => expect(composer()).not.toBeNull(), NEW_PAGE);
      await waitForUi(() => expect(chip().classList.contains('is-orbit-model')).toBe(true));
    };

    it("asks for the free model's own consent, and sends on it", async () => {
      eligibility = ELIGIBLE;
      await openDraft();
      await pickProvider("OpenCode's own sign-in");
      await waitForUi(() => expect(chip().classList.contains('is-orbit-model')).toBe(false));
      await pressEnter(await type(WORDS));
      await waitForUi(() => expect(card()).not.toBeNull());
      expect(card()!.dataset.offer).toBeUndefined();
      expect(createMock).not.toHaveBeenCalled();
      await click(buttonNamed('Use the free model')!);
      await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
      expect(createMock.mock.calls[0][0]).toMatchObject({
        prompt: WORDS, engine: 'opencode', provider: 'opencode', model: FREE, freeTrial: true, freeTrialConsent: true,
      });
      expect(credits).toBe(0);
    });

    it('sends straight on it once that consent is given', async () => {
      eligibility = { ...ELIGIBLE, consented: true };
      await openDraft();
      await pickProvider("OpenCode's own sign-in");
      await waitForUi(() => expect(chip().classList.contains('is-orbit-model')).toBe(false));
      await pressEnter(await type(WORDS));
      await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
      expect(card()).toBeNull();
      const body = createMock.mock.calls[0][0];
      expect(body).toMatchObject({ prompt: WORDS, engine: 'opencode', provider: 'opencode', model: FREE, freeTrial: true });
      expect(body).not.toHaveProperty('freeTrialConsent');
      expect(credits).toBe(0);
    });

    it("offers Orbit's model again once it is picked back", async () => {
      eligibility = ELIGIBLE;
      await openDraft();
      await pickProvider("OpenCode's own sign-in");
      await waitForUi(() => expect(chip().classList.contains('is-orbit-model')).toBe(false));
      await pickProvider('DeepSeek V4.1 Flash$0.15');
      await waitForUi(() => expect(chip().classList.contains('is-orbit-model')).toBe(true));
      await pressEnter(await type(WORDS));
      await waitForUi(() => expect(card()?.dataset.offer).toBe('orbit'));
      expect(createMock).not.toHaveBeenCalled();
    });
  });

  it('accepts the credit and sends the held message once on Start free', async () => {
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());
    await click(buttonNamed('Start free')!);
    await waitForUi(() => expect(where).toBe(`/sessions/${NEW_SESSION}`));
    expect(credits).toBe(1);
    expect(createMock).toHaveBeenCalledTimes(1);
    const body = createMock.mock.calls[0][0];
    expect(body).toMatchObject(ON_ORBIT);
    expect(body.freeTrial).toBeUndefined();
    expect(card()).toBeNull();
  });

  it('sends once when Start free is pressed twice, and the acceptance is read back before the press answers', async () => {
    let answer: (credit: unknown) => void = () => {};
    creditAnswer = () => new Promise((resolve) => { answer = resolve; });
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());
    const start = buttonNamed('Start free')!;
    await act(async () => {
      start.click();
      start.click();
    });
    expect(credits).toBe(1);
    expect(createMock).not.toHaveBeenCalled();
    // Another read says it is accepted while the press still waits for its answer.
    orbit = { ...OFFERED, accepted: true };
    await act(async () => { await client!.invalidateQueries({ queryKey: ['free-model-trial'] }); });
    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
    await act(async () => answer({}));
    await waitForUi(() => expect(where).toBe(`/sessions/${NEW_SESSION}`));
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0][0]).toMatchObject(ON_ORBIT);
  });

  it('keeps the message held, and says why, when the credit is not given', async () => {
    creditAnswer = async () => { throw new Error('Try again in a minute.'); };
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());
    await click(buttonNamed('Start free')!);
    await waitForUi(() => expect(card()?.querySelector('[role="alert"]')?.textContent).toContain('Try again in a minute.'));
    expect(bubble()?.textContent).toContain('Not sent yet');
    expect(createMock).not.toHaveBeenCalled();
    creditAnswer = async () => ({});
    await click(buttonNamed('Start free')!);
    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
  });

  it("keeps the message held on 'Connect your own', and goes back to Orbit's model", async () => {
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());
    await click(buttonNamed('Connect your own')!);
    await waitForUi(() => expect(card()?.textContent).toContain('Connect a model'));
    expect([...card()!.querySelectorAll('.fmc-option')].map((option) => option.textContent)).toEqual([
      'Sign in Claude Codesubscription', 'Sign in Codexsubscription', 'Add an API keyany vendor',
    ]);
    expect(bubble()?.textContent).toContain('Not sent yet');
    await click(buttonNamed("Back to Orbit's model")!);
    await waitForUi(() => expect(buttonNamed('Start free')).toBeTruthy());
    expect(credits).toBe(0);
    expect(createMock).not.toHaveBeenCalled();
  });

  it('runs the held message on the model connected while it waited, never on Orbit', async () => {
    await sendFirstMessage();
    await waitForUi(() => expect(card()).not.toBeNull());
    await click(buttonNamed('Connect your own')!);
    orbit = { eligible: false, reason: 'MODEL_KEY', accepted: false };
    eligibility = { eligible: false, reason: 'MODEL_KEY', consented: false };
    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
    const body = createMock.mock.calls[0][0];
    expect(body.prompt).toBe(WORDS);
    expect(body.provider).not.toBe('orbit-models');
    expect(body.model).not.toBe('deepseek-flash');
    expect(credits).toBe(0);
  });

  it('goes straight onto it with no card once the credit is accepted', async () => {
    orbit = { ...OFFERED, accepted: true };
    await sendFirstMessage();
    await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(card()).toBeNull();
    expect(credits).toBe(0);
    expect(createMock.mock.calls[0][0]).toMatchObject(ON_ORBIT);
  });

  it.each(['ENGINE_SIGNED_IN', 'MODEL_KEY', 'ACCOUNT_POOL', 'WORKSPACE_CREDENTIAL', 'TEAM_ACCOUNT'])(
    'never offers it, nor starts on it, for %s',
    async (reason) => {
      orbit = { eligible: false, reason, accepted: false };
      eligibility = { eligible: false, reason: reason === 'TEAM_ACCOUNT' ? 'MANAGED_RUNNER' : reason, consented: false };
      await sendFirstMessage();
      await waitForUi(() => expect(createMock).toHaveBeenCalledTimes(1));
      expect(card()).toBeNull();
      expect(credits).toBe(0);
      expect(createMock.mock.calls[0][0].provider).not.toBe('orbit-models');
      expect(mounted().textContent).not.toContain('Start free');
    },
  );
});

describe("a session on Orbit's model", { timeout: 60_000 }, () => {
  const ORBIT_ROW = { slug: 'orbit-models', label: 'Orbit', runtime: 'opencode', engines: ['opencode'], models: [ORBIT_MODEL], defaultModel: ORBIT_MODEL.value };
  const KEY_ROW = { slug: 'my-deepseek', label: 'My DeepSeek', runtime: 'claude', engines: ['claude', 'opencode'], models: [{ value: 'deepseek-v4.1-flash-1214', label: 'V4.1 Flash' }] };

  it("names its model 'Orbit · DeepSeek V4.1 Flash'", async () => {
    session = { ...SESSION_BASE, provider: 'orbit-models', engine: 'opencode', model: 'deepseek-flash' };
    await mountSession(() => expect(composer()).not.toBeNull());
    await waitForUi(() =>
      expect(mounted().querySelector('.composer-model-chip')?.textContent).toBe('Orbit · DeepSeek V4.1 Flash'),
    );
  });

  it("lists Orbit models in a group of their own after the person's own, with the price", async () => {
    providerRows = [KEY_ROW, ORBIT_ROW];
    session = { ...SESSION_BASE, provider: 'my-deepseek', engine: 'opencode', model: 'deepseek-v4.1-flash-1214' };
    await mountSession(() => expect(composer()).not.toBeNull());
    await waitForUi(() => expect(mounted().querySelector('.composer-model-chip')?.textContent).toContain('V4.1 Flash'));
    await click(mounted().querySelector('.composer-model-chip')!);
    const row = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.startsWith('Provider'));
    await waitForUi(() => expect(row()).toBeTruthy());
    await click(row()!);
    await waitForUi(() => expect(document.body.textContent).toContain('Orbit models'));
    const text = document.body.textContent!;
    expect(text.indexOf('My DeepSeek')).toBeLessThan(text.indexOf('Orbit models'));
    expect(text).toContain('Orbit modelsDeepSeek V4.1 Flash$0.15 input, $0.003 cached input, $0.60 output per million tokens');
  });

  it.each([
    ['ORBIT_MODELS_CREDIT_USED_UP', 'Your free use is finished'],
    ['ORBIT_MODELS_CREDIT_ENDED', 'Your free use has ended'],
    ['ORBIT_MODELS_CREDIT_NONE', "This account has no free use of Orbit's model"],
    ['ORBIT_MODELS_CREDIT_HELD', 'The rest of your free use is held by work still running'],
    ['ORBIT_MODELS_FREE_DAILY_LIMIT', "Orbit's free use has reached its limit for today"],
  ])('ends a turn stopped with %s on its card, whose only way on is a model of their own', async (code, title) => {
    session = { ...SESSION_BASE, provider: 'orbit-models', engine: 'opencode', model: 'deepseek-flash' };
    events = [IDLE[0], { seq: 2, type: 'error', turnId: 'turn-1', ts: '2026-10-15T09:41:00Z', payload: { code, message: 'the gateway said so' } }];
    await mountSession(() => expect(composer()).not.toBeNull());
    const stop = () => mounted().querySelector<HTMLElement>(`[data-orbit-stop="${code}"]`);
    await waitForUi(() => expect(stop()).not.toBeNull());
    expect(stop()!.textContent).toContain(title);
    expect(mounted().textContent).not.toContain('the gateway said so');
    expect([...stop()!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Connect your own']);
    await click(buttonIn(stop()!, 'Connect your own')!);
    await waitForUi(() => expect(document.querySelector('[data-testid="connect-model"]')).not.toBeNull());
  });

  it('says it once when the stop also failed the session', async () => {
    const error = 'Your free use is finished.';
    session = {
      ...SESSION_BASE, status: 'FAILED', provider: 'orbit-models', engine: 'opencode', model: 'deepseek-flash', error,
      failureReason: { class: 'PROVIDER_LIMIT', code: 'ORBIT_MODELS_CREDIT_USED_UP', said: error },
    };
    events = [IDLE[0], { seq: 2, type: 'error', turnId: 'turn-1', ts: '2026-10-15T09:41:00Z', payload: { code: 'ORBIT_MODELS_CREDIT_USED_UP', message: error } }];
    await mountSession(() => expect(composer()).not.toBeNull());
    await waitForUi(() => expect(mounted().querySelector('[data-orbit-stop]')).not.toBeNull());
    expect(mounted().querySelectorAll('[data-orbit-stop], .failure-card')).toHaveLength(1);
  });

  const failedOn = (code: string, message: string) => {
    session = {
      ...SESSION_BASE, status: 'FAILED', provider: 'orbit-models', engine: 'opencode', model: 'deepseek-flash', error: message,
      failureReason: { class: 'PROVIDER_LIMIT', code, said: message },
    };
    events = [IDLE[0], { seq: 2, type: 'error', turnId: 'turn-1', ts: '2026-10-15T09:41:00Z', payload: { code, message } }];
  };

  it.each([
    'ORBIT_MODELS_CREDIT_USED_UP', 'ORBIT_MODELS_CREDIT_ENDED', 'ORBIT_MODELS_CREDIT_NONE', 'ORBIT_MODELS_CREDIT_HELD',
    'ORBIT_MODELS_FREE_DAILY_LIMIT',
  ])('asks for no message under the stop card of a session that %s failed', async (code) => {
    failedOn(code, 'the gateway said so');
    await mountSession(() => expect(composer()).not.toBeNull());
    await waitForUi(() => expect(mounted().querySelector(`[data-orbit-stop="${code}"]`)).not.toBeNull());
    expect(mounted().textContent).not.toContain('Session failed');
    expect(mounted().textContent).not.toContain('Send a message to resume');
  });

  it('keeps the line under any other failure', async () => {
    failedOn('PROVIDER_QUOTA', 'the provider said so');
    await mountSession(() => expect(composer()).not.toBeNull());
    await waitForUi(() => expect(mounted().textContent).toContain('Session failed.'));
    expect(mounted().querySelector('[data-orbit-stop]')).toBeNull();
  });
});
