// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';
import { modeChange as change, modeFacts } from '../test/permissionModeFixtures';

/**
 * The Mode capsule and the transcript's mode-change lines follow the mode running live, on a session page already
 * open at desktop width (task 35BWJUedI5UEV6RbayfCV; docs/mocks/permission-mode-actual). The server announces every
 * change of the mode running as the session's `session.updated` (apiserver actual-permission-mode.pg.spec (9)), and
 * the page reads the session again on it, without a remount:
 *  - a workspace that disables Auto: Claude settles in Default and the runner's correction is refused — the capsule
 *    goes from "Auto" to "Default" with the amber dot;
 *  - two owner picks from the capsule, Auto → Default → Auto: Claude's status frame lands first (ENGINE_REPORT) and the
 *    setconfig's acknowledgement then makes it the pick (OWNER_PICK) — each line reads "Mode set to … by you, on the
 *    web", never "not Auto" or "Started in Auto, not Default".
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual, api: vi.fn(), getToken: () => 'token', getSessionEventPage: vi.fn(), getSession: vi.fn(),
    getSessionPermissionModeChanges: vi.fn(), updateSessionConfig: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({ loadTranscript: async () => null, saveTranscript: async () => {} }));

const { api, getSession, getSessionEventPage, getSessionPermissionModeChanges, updateSessionConfig } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { ControlPlaneProvider } = await import('../lib/useControlPlane');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000e1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000e2');
const SESSION = encodeId('0195c0de-0000-7000-8000-0000000000f1');
const ALL_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];
const RUNNER = {
  id: RUNNER_ID,
  name: 'workstation-gpu',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  runsAsRoot: false,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
  modelCatalog: { claude: [{ value: 'claude-opus-5-5', label: 'Opus 5.5', permissionModes: ALL_MODES }] },
} as unknown as Runner;
const WORKSPACE = { id: WORKSPACE_PUBLIC, name: 'walk-disableauto', model: null, effort: null };
const REFUSAL = 'Cannot set permission mode to auto: auto mode disabled by settings';

const T0 = Date.now() - 600_000;
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
type Change = ReturnType<typeof change>;

/** What the server holds of the session now: its intent, its changes, and a refusal standing on the newest. */
let intent = 'auto';
let changes: Change[] = [];
let refusal: Record<string, unknown> | null = null;

const serverRow = () => ({
  id: SESSION,
  workspaceId: WORKSPACE_PUBLIC,
  workspace: WORKSPACE,
  runnerId: RUNNER_ID,
  title: 'Disable-auto walk',
  status: 'AWAITING_INPUT',
  runState: 'AWAITING_INPUT',
  lifecycleState: 'OPEN',
  provider: 'claude',
  engine: 'claude',
  model: 'claude-opus-5-5',
  permissionMode: intent,
  ...modeFacts(changes),
  numTurns: 1,
  createdAt: at(0),
  lastTurnAt: at(1),
});
const serverDetail = () => ({ ...serverRow(), permissionModeChanges: [...changes], permissionModeCorrectionRefusal: refusal });

const conversation = [
  { seq: 1, type: 'user', turnId: 't1', ts: at(0), payload: { text: 'Say hello.' } },
  { seq: 2, type: 'assistant', turnId: 't1', ts: at(1), payload: { text: 'Hello.' } },
];

class FakeEventSource {
  static streams: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeEventSource.streams.push(this);
  }
  close() {}
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;
const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}
async function until(check: () => void, timeout = 10_000): Promise<void> {
  await act(async () => {
    await vi.waitFor(check, { timeout, interval: 20 });
  });
}

const capsule = (): HTMLElement | null => mounted().querySelector<HTMLElement>('.composer-toolbar [data-mode-gap]');
const capsuleText = (): string => capsule()?.closest('.orbit-choice-value')?.textContent?.trim() ?? '';
const lines = (): string[] =>
  [...mounted().querySelectorAll('.chat-mode-line')].map(
    (el) => `${el.querySelector('.chat-mode-line-text')?.textContent}${el.classList.contains('is-gap') ? ' (amber)' : ''}`,
  );

/** The control-plane stream, and the server's announcement of the session over it. */
const control = (): FakeEventSource => {
  const stream = FakeEventSource.streams.find((candidate) => candidate.url.startsWith('/api/events?'));
  if (!stream) throw new Error('no control-plane stream');
  return stream;
};
async function announce(): Promise<void> {
  await act(async () => {
    control().onmessage?.({
      data: JSON.stringify({ type: 'session.updated', sessionId: SESSION, agentId: WORKSPACE_PUBLIC, data: serverRow() }),
    });
  });
}

/** A press as a pointer makes it: what the house Select's trigger and its options answer to. */
async function press(el: Element): Promise<void> {
  await act(async () => {
    const init = { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', init));
    el.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
  });
}

/** Picks a mode from the composer's Mode capsule, as the owner does. */
async function pick(label: string): Promise<void> {
  const trigger = capsule()?.closest('[role="combobox"]');
  expect(trigger, 'the Mode capsule').toBeTruthy();
  await press(trigger!);
  const option = (): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((el) => el.textContent?.trim() === label);
  for (let frame = 0; frame < 100 && !option(); frame += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  }
  expect(option(), `the ${label} option`).toBeTruthy();
  await press(option()!);
}

/** Every state the page draws, as a DOM observer sees each one: the capsule's words and gap, and the mode lines. */
function watchDrawn(): { states: Array<{ capsule: string; gap: string | undefined; lines: string[] }>; stop: () => void } {
  const states: Array<{ capsule: string; gap: string | undefined; lines: string[] }> = [];
  const look = (): void => {
    const now = { capsule: capsuleText(), gap: capsule()?.dataset.modeGap, lines: lines() };
    const last = states.at(-1);
    if (!last || JSON.stringify(last) !== JSON.stringify(now)) states.push(now);
  };
  look();
  const observer = new MutationObserver(look);
  observer.observe(mounted(), { subtree: true, childList: true, characterData: true, attributes: true });
  return { states, stop: () => observer.disconnect() };
}

/** The conversation's own stream (GET /sessions/:id/events), on which the runner's events arrive live. */
const conversationStream = (): FakeEventSource => {
  const stream = FakeEventSource.streams.find((candidate) => candidate.url.startsWith(`/api/sessions/${SESSION}/events`));
  if (!stream) throw new Error('no conversation stream');
  return stream;
};

/** The owner's picks the page sent (PATCH /sessions/:id/config), in order. */
const configPatches = (): unknown[] => vi.mocked(updateSessionConfig).mock.calls.map(([, config]) => config);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  intent = 'auto';
  changes = [change('CLAIM', 'auto', null, at(0), null, 1)];
  refusal = null;
  FakeEventSource.streams = [];
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.mocked(getSessionEventPage).mockReset();
  vi.mocked(getSessionEventPage).mockImplementation((async () => ({ events: conversation, hasMore: false })) as never);
  vi.mocked(getSessionPermissionModeChanges).mockReset();
  vi.mocked(getSessionPermissionModeChanges).mockImplementation(async () => ({ changes: [], hasMore: false }));
  vi.mocked(updateSessionConfig).mockReset();
  vi.mocked(updateSessionConfig).mockImplementation(async () => ({}) as never);
  vi.mocked(getSession).mockReset();
  vi.mocked(getSession).mockImplementation(async () => serverDetail() as never);
  apiMock.mockReset();
  apiMock.mockImplementation(((path: string, init?: { method?: string }) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (init?.method && init.method !== 'GET') return reply({});
    if (path === '/users/me') {
      return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_PUBLIC, name: 'walk-disableauto', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastEngine: 'claude', lastProvider: 'claude' }]);
    }
    if (path.startsWith(`/sessions/${SESSION}`)) {
      if (path.includes('/events/page')) return reply({ events: conversation, hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply(serverDetail());
    }
    if (path.startsWith('/sessions')) return reply([serverRow()]);
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  }) as unknown as typeof api);
  // Desktop: no media query matches, so the page is the 1440 layout, list column beside the conversation.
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

/** Mounts the session page once, inside the control plane, with its stream open; every later step reuses this mount. */
async function mount(): Promise<HTMLDivElement> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  root = createRoot(container);
  document.body.appendChild(container);
  const nextClient = client;
  const nextRoot = root;
  await act(async () => {
    nextRoot.render(
      <QueryClientProvider client={nextClient}>
        <MemoryRouter initialEntries={[`/sessions/${SESSION}`]}>
          <ControlPlaneProvider>
            <WorkspaceView runner={RUNNER} />
          </ControlPlaneProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await until(() => expect(capsuleText()).toBe('Auto'), 20_000);
  await act(async () => control().onopen?.());
  await settle();
  return container;
}

describe('the mode running, live on an open desktop session page', { timeout: 60_000 }, () => {
  it('Claude settling in Default in a workspace that disables Auto turns the capsule to "Default" with the amber dot', async () => {
    const page = await mount();
    expect(capsule()?.dataset.modeGap).toBe('none');

    // The engine's init frame says Default, and the runner's correction to Auto is refused: what the server records.
    changes = [...changes, change('ENGINE_REPORT', 'default', 'auto', at(2), null, 2)];
    refusal = { mode: 'default', requestedMode: 'auto', reason: REFUSAL, at: at(2) };
    await announce();

    await until(() => expect(capsuleText()).toBe('Default'));
    expect(capsule()?.dataset.modeGap).toBe('lasting');
    expect(capsule()?.querySelector('.composer-mode-dot')).not.toBeNull();
    expect(mounted(), 'the same mount, never remounted').toBe(page);
  });

  it('two owner picks, Auto → Default → Auto, each read "Mode set to … by you, on the web"', async () => {
    const page = await mount();

    for (const [label, mode, from, seq] of [['Default', 'default', 'auto', 2], ['Auto', 'auto', 'default', 3]] as const) {
      await pick(label);
      await until(() => expect(configPatches().at(-1)).toEqual({ permissionMode: mode }));
      intent = mode;
      // Claude's status frame confirming the mode lands first, as the engine's report; the acknowledgement of the
      // setconfig then makes that row the owner's pick. Each is announced as it is recorded.
      changes = [...changes, change('ENGINE_REPORT', mode, from, at(10 * seq), null, seq)];
      await announce();
      await until(() => expect(capsuleText()).toBe(label));
      changes = [...changes.slice(0, -1), change('OWNER_PICK', mode, from, at(10 * seq), 'web', seq)];
      await announce();
      await until(() => expect(lines().at(-1)).toBe(`Mode set to ${label} by you, on the web`));
    }

    expect(lines()).toEqual(['Mode set to Default by you, on the web', 'Mode set to Auto by you, on the web']);
    expect(capsuleText()).toBe('Auto');
    expect(capsule()?.dataset.modeGap).toBe('none');
    expect(mounted(), 'the same mount, never remounted').toBe(page);
  });

  it('an owner pick on its way is never drawn as a gap or a claim: no line but "Mode set to … by you, on the web"', async () => {
    await mount();
    const drawn = watchDrawn();

    for (const [label, mode, from, seq] of [['Default', 'default', 'auto', 2], ['Auto', 'auto', 'default', 3]] as const) {
      await pick(label);
      await until(() => expect(configPatches().at(-1)).toEqual({ permissionMode: mode }));
      // As production: the server stores the intent at once and announces the row while the engine still runs in
      // the mode before; Claude's status frame then lands as its report (ENGINE_REPORT), announced; the setconfig's
      // acknowledgement makes that row the pick (OWNER_PICK), announced again.
      intent = mode;
      await announce();
      await settle();
      changes = [...changes, change('ENGINE_REPORT', mode, from, at(10 * seq), null, seq)];
      await announce();
      await settle();
      changes = [...changes.slice(0, -1), change('OWNER_PICK', mode, from, at(10 * seq), 'web', seq)];
      await announce();
      await until(() => expect(lines().at(-1)).toBe(`Mode set to ${label} by you, on the web`));
      await settle();
    }
    drawn.stop();

    const allowed = new Set(['Mode set to Default by you, on the web', 'Mode set to Auto by you, on the web']);
    const wrongLines = drawn.states.flatMap((state) => state.lines).filter((line) => !allowed.has(line));
    expect(wrongLines, 'a mode line other than the owner’s pick').toEqual([]);
    expect(drawn.states.filter((state) => state.gap !== 'none'), 'a gap drawn for a pick on its way').toEqual([]);
    expect(drawn.states.map((state) => state.capsule).filter((text) => text.includes('→'))).toEqual([]);
    expect(lines()).toEqual(['Mode set to Default by you, on the web', 'Mode set to Auto by you, on the web']);
  });

  it('a refused correction arriving live turns the capsule to "Default" with the amber dot from that event, with no read', async () => {
    await mount();
    const reads = vi.mocked(getSession).mock.calls.length;
    const pages = apiMock.mock.calls.filter(([path]) => String(path).startsWith(`/sessions/${SESSION}`)).length;

    // The runner's report that Claude stays in Default arrives on the conversation's stream; the server's
    // announcement of the row, and so any read of the session, has not come yet.
    const refused = {
      seq: 3, type: 'system', turnId: 't1', ts: at(3),
      payload: { subtype: 'permission_mode_correction_failed', mode: 'default', requested: 'auto', reason: REFUSAL },
    };
    await until(() => expect(conversationStream()).toBeTruthy());
    await act(async () => conversationStream().onmessage?.({ data: JSON.stringify(refused) }));

    await until(() => expect(capsuleText()).toBe('Default'), 5_000);
    expect(capsule()?.dataset.modeGap).toBe('lasting');
    expect(capsule()?.querySelector('.composer-mode-dot')).not.toBeNull();
    expect(lines()).toEqual([`Claude stays in Default — the runner couldn’t switch it to Auto: ${REFUSAL} (amber)`]);
    expect(vi.mocked(getSession).mock.calls.length, 'no read of the session').toBe(reads);
    expect(apiMock.mock.calls.filter(([path]) => String(path).startsWith(`/sessions/${SESSION}`)).length, 'no read of the session').toBe(pages);
  });
});
