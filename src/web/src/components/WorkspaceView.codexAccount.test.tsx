// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * A runner with two Codex accounts signed in. The composer's Provider menu lists them as Codex's own
 * sign-in on that machine (board 4 ④), each with its own quota; the one picked travels with the new
 * session (`codexAccount`), and the composer's quota gauge is that account's, and its popover names it —
 * on a draft and on a session started on it. Without a pick nothing travels, and the session runs on its
 * workspace's account, as it always did. A Claude session runs on its workspace's Claude account, and its
 * gauge is that account's too. Accounts are the sign-in's alone: a key is no account.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    getSessionEventPage: vi.fn(),
    getSessionRetryMessage: vi.fn(),
    listQueuedTurns: vi.fn(),
    getSession: vi.fn(),
    // Its POST goes through the module's own `api`, which the mock above cannot reach.
    createInteractiveSession: vi.fn(),
    // So does the account PATCH.
    switchSessionAccount: vi.fn(),
    // …and the config PATCH a provider switch goes out as.
    updateSessionConfig: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const {
  api,
  createInteractiveSession,
  getSession,
  getSessionEventPage,
  getSessionRetryMessage,
  listQueuedTurns,
  switchSessionAccount,
  updateSessionConfig,
} = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000e1';
const WORKSPACE = encodeId('0195c0de-0000-7000-8000-0000000000e2');
const SESSION = encodeId('0195c0de-0000-7000-8000-0000000000e3');
const CREATED = encodeId('0195c0de-0000-7000-8000-0000000000e4');
const WORK = '3fa91c2e';
const WORK_HOME = '/root/.orbit/codex-accounts/3fa91c2e';
const RESETS = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

/** Default's 5-hour window is spent; Work reports a weekly window with room. */
const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 4,
  activeSessions: 0,
  engines: [
    { engine: 'claude', installed: true, auth: 'yes' },
    {
      engine: 'codex',
      installed: true,
      auth: 'yes',
      accounts: [
        { id: 'default', home: '/root/.codex', codexHome: '/root/.codex', auth: 'yes' },
        { id: WORK, name: 'Work', home: WORK_HOME, codexHome: WORK_HOME, auth: 'yes' },
      ],
    },
  ],
  modelCatalog: { codex: [{ value: 'gpt-5.5', label: 'GPT-5.5' }] },
  runtimeDefaultModels: { codex: 'gpt-5.5' },
  planUsage: {
    codex: {
      provider: 'codex',
      primary: { utilization: 100, windowDurationMins: 300, resetsAt: RESETS },
      accounts: {
        [WORK]: { provider: 'codex', primary: { utilization: 0, windowDurationMins: 10080, resetsAt: RESETS } },
      },
    },
  },
} as unknown as Runner;

const session = (codexAccount: string | null, workspaceAccount: string | null) => ({
  id: SESSION,
  workspaceId: WORKSPACE,
  runnerId: RUNNER_ID,
  assignedRunnerId: RUNNER_ID,
  title: 'on codex',
  status: 'AWAITING_INPUT',
  provider: 'codex',
  model: 'gpt-5.5',
  codexAccount,
  workspace: { id: WORKSPACE, codexAccount: workspaceAccount },
  numTurns: 1,
  retryAt: null,
  retryAttempts: 0,
  startedAt: '2026-09-29T01:10:05Z',
  capabilities: { canSend: true, canResume: true },
  createdAt: '2026-09-29T01:10:00Z',
  updatedAt: '2026-09-29T01:18:00Z',
});

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('the runner account a session runs on', { timeout: 60_000 }, () => {
  let runner: Runner = RUNNER;
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;
  let detail: Record<string, unknown> = session(null, null);
  let workspaceAccount: string | null = null;
  let creates: Array<Record<string, unknown>> = [];

  const mounted = (): HTMLDivElement => {
    if (!container) throw new Error('WorkspaceView is not mounted');
    return container;
  };

  /** Renders the route and waits for `ready`. A draft's `ready` is the hero card *enabled*
   *  (`.np-card:not([disabled])`), not merely painted: the card is drawn disabled until the
   *  workspace has landed, and the workspace is where the engine, its account and the composer's
   *  gauge all come from — reading any of them off a card that is only painted is reading a page
   *  that has not been told what it is yet. */
  const mount = async (entry: string, ready: string): Promise<void> => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
    container = document.createElement('div');
    root = createRoot(container);
    document.body.appendChild(container);
    const nextClient = client;
    const nextRoot = root;
    await act(async () => {
      nextRoot.render(
        <QueryClientProvider client={nextClient}>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route path="*" element={<WorkspaceView runner={runner} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await vi.waitFor(() => expect(mounted().querySelector(ready)).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  const click = async (el: Element | null | undefined) => {
    if (!el) throw new Error('nothing to click');
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  // The plan gauge, not the context ring beside it (which shares the pill class).
  const usage = () => mounted().querySelector<HTMLElement>('button.composer-usage[aria-label^="Plan usage"]');
  /** Which Codex account the quota gauge's popover names (portaled out of the mount), and the note
   *  under it: opened by a press, as on a phone. */
  const gaugeAccount = async () => {
    if (!document.querySelector('.orbit-popover:not([data-closed]) .cu-pop')) await click(usage());
    return {
      name: document.querySelector('.cu-account-name')?.textContent ?? null,
      note: document.querySelector('.cu-account .cu-reset')?.textContent ?? null,
    };
  };
  /** Named in the composer's own row it crowds the model out on a phone: it lives in the popover. */
  const composerRowNamesNoAccount = () =>
    expect(mounted().querySelector('.composer-toolbar .composer-account')).toBeNull();

  const sendMessage = async (text: string) => {
    const box = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(mounted().querySelector('button[aria-label="Send"]'));
    await act(async () => {
      await vi.waitFor(() => expect(creates).toHaveLength(1), { timeout: 20_000, interval: 20 });
    });
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    detail = session(null, null);
    workspaceAccount = null;
    runner = RUNNER;
    creates = [];
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: '' } as never);
    vi.mocked(listQueuedTurns).mockImplementation(async () => []);
    vi.mocked(getSession).mockReset();
    vi.mocked(getSession).mockImplementation(async () => detail as never);
    vi.mocked(createInteractiveSession).mockReset();
    vi.mocked(createInteractiveSession).mockImplementation(async (body) => {
      creates.push(body as Record<string, unknown>);
      return { id: CREATED };
    });
    apiMock.mockReset();
    apiMock.mockImplementation(((p: string) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (p === '/users/me') {
        return reply({ id: 'user-1', email: 'r@example.com', name: 'R', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      }
      if (p === '/workspaces') {
        return reply([
          {
            id: WORKSPACE,
            name: 'orbit',
            runnerId: RUNNER_ID,
            createdAt: '2026-01-01T00:00:00Z',
            lastProvider: 'codex',
            codexAccount: workspaceAccount,
          },
        ]);
      }
      if (p.startsWith(`/sessions/${SESSION}`) || p.startsWith(`/sessions/${CREATED}`)) {
        if (p.includes('/events/page')) return reply({ events: [], hasMore: false });
        if (p.includes('/diff')) return reply({ files: [] });
        if (p.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
        if (p.includes('/turns') || p.includes('/approvals') || p.includes('/background')) return reply([]);
        return reply(detail);
      }
      if (p.startsWith('/sessions')) return reply([detail]);
      if (p.includes('/owner-confirmation')) return reply({ task: null, waiting: null, decisions: [], criteria: [] });
      if (p.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
      }
      if (p.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
      if (p.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
      return reply([]);
    }) as never);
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

  /** A draft's Provider submenu row that starts with `name`: Automatic, an account, a key. */
  const draftRow = async (name: string) => (await providerMenuRows())!.find((row) => rowName(row).startsWith(name));

  it('with no account picked, a new session starts on the one Automatic picks, and says which', async () => {
    await mount(`/workspaces/${WORKSPACE}/new`, '.np-card:not([disabled])');
    // Default's 5-hour window is spent, so Automatic would start it on Work, whose quota the gauge shows.
    expect(usage()?.getAttribute('aria-label')).toBe('Plan usage 0%');
    expect(await gaugeAccount()).toEqual({ name: 'Work', note: 'Automatic — the account whose quota resets soonest' });
    composerRowNamesNoAccount();

    // The accounts are the composer's to pick, as on a session already running — and a draft needs no
    // runner capability to start on one. They are Codex's sign-in on this machine: that is their heading.
    const rows = (await providerMenuRows())!;
    expect(rows.map(rowText)).toEqual(['AutomaticSwitches to soonest reset ✓', 'Default5h 100%', 'WorkWeekly 0%']);
    expect(providerGroups()).toEqual(['Signed in on wikova']);

    await sendMessage('fix the flaky test');
    // Nothing is sent: the server makes the same choice when it creates the session, and stores it.
    expect(creates[0]).toMatchObject({ prompt: 'fix the flaky test' });
    expect('codexAccount' in creates[0]).toBe(false);
    // Neither was changed, so neither is sent: the server starts where the project last ran.
    expect(creates[0].provider).toBeUndefined();
    expect(creates[0].engine).toBeUndefined();
  });

  it('starts the new session on an account picked under Codex, and Automatic takes the pick back', async () => {
    await mount(`/workspaces/${WORKSPACE}/new`, '.np-card:not([disabled])');
    await click(await draftRow('Default'));
    expect(usage()?.getAttribute('aria-label')).toBe('Plan usage 100%');
    // Picked, so no note: it starts where the pick says.
    expect(await gaugeAccount()).toEqual({ name: 'Default', note: null });

    // Finish dismissing the usage popover before opening the model menu again.
    await click(usage());
    await vi.waitFor(() => expect(document.querySelector('.cu-pop')).toBeNull(), { timeout: 20_000, interval: 20 });

    await click(await draftRow('Automatic'));
    expect(usage()?.getAttribute('aria-label')).toBe('Plan usage 0%');

    await click(await draftRow('Default'));
    await sendMessage('fix the flaky test');
    expect(creates[0]).toMatchObject({ prompt: 'fix the flaky test', codexAccount: 'default' });
  });

  it("on a workspace that picked an account, offers no Automatic, starts there, and sends nothing", async () => {
    workspaceAccount = WORK;
    await mount(`/workspaces/${WORKSPACE}/new`, '.np-card:not([disabled])');
    expect(usage()?.getAttribute('aria-label')).toBe('Plan usage 0%');
    expect((await providerMenuRows())!.map(rowText)).toEqual(['Default5h 100%', 'WorkWeekly 0% ✓']);

    await sendMessage('hello');
    expect('codexAccount' in creates[0]).toBe(false);
  });

  /** The gauge once the session's detail row — which says its account — is in. */
  const settlesOn = async (label: string) => {
    await act(async () => {
      await vi.waitFor(() => expect(vi.mocked(getSession)).toHaveBeenCalled(), { timeout: 20_000, interval: 20 });
      await vi.waitFor(() => expect(usage()?.getAttribute('aria-label')).toBe(label), { timeout: 20_000, interval: 20 });
    });
  };

  it("shows the quota of the account a session was started on, over its workspace's", async () => {
    detail = session(WORK, null);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 0%');
    // Named in the gauge's popover, so whose quota it is can be read off the session.
    expect(await gaugeAccount()).toEqual({ name: 'Work', note: null });
    composerRowNamesNoAccount();
  });

  it('a session that picked Default shows Default’s quota on a workspace set to another account', async () => {
    detail = session('default', WORK);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 100%');
    expect(await gaugeAccount()).toEqual({ name: 'Default', note: null });
  });

  it("a session with no pick of its own shows its workspace's account's quota", async () => {
    detail = session(null, WORK);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 0%');
  });

  it("a Claude session shows the quota of its workspace's Claude account", async () => {
    const claudeWork = { id: WORK, name: 'Work', home: '/root/.orbit/claude-accounts/3fa91c2e', auth: 'yes' };
    runner = {
      ...RUNNER,
      engines: [
        { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }, claudeWork] },
      ],
      planUsage: {
        claude: {
          provider: 'claude',
          fiveHour: { utilization: 100, resetsAt: RESETS },
          accounts: { [WORK]: { provider: 'claude', fiveHour: { utilization: 30, resetsAt: RESETS } } },
        },
      },
    } as unknown as Runner;
    detail = {
      ...session(null, null),
      provider: 'claude',
      model: 'claude-opus-5',
      workspace: { id: WORKSPACE, codexAccount: null, claudeAccount: WORK },
    };
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 30%');
    // Named for Claude as for Codex; its workspace picked it, so there is nothing automatic to say.
    expect(await gaugeAccount()).toEqual({ name: 'Work', note: null });
  });

  it('starts a new Claude session on the Claude account picked under Claude', async () => {
    const claudeWork = { id: WORK, name: 'Work', home: '/root/.orbit/claude-accounts/3fa91c2e', auth: 'yes' };
    runner = {
      ...RUNNER,
      engines: [
        { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }, claudeWork] },
        ...(RUNNER.engines ?? []).filter((engine) => engine.engine !== 'claude'),
      ],
    } as unknown as Runner;
    await mount(`/workspaces/${WORKSPACE}/new`, '.np-card:not([disabled])');
    // The engine on the hero — no accounts there — then the account in the composer.
    await click(mounted().querySelector('.np-card'));
    await render(() => document.querySelector('.np-list'));
    // Each engine by its CLI's name (ENGINE_CLI_NAMES), in ALL_ENGINES order. OpenCode is listed
    // whether or not the runner has it — this one hasn't — so it is a row here too, carrying its reason
    // rather than vanishing; so is DeepSeek Harness, as "Update runner" on a runner too old for it.
    expect([...document.querySelectorAll('.np-list .np-row-name')].map((row) => row.textContent)).toEqual([
      'Claude Code',
      'Codex',
      'Kimi Code',
      'OpenCode',
      'DeepSeek Harness',
      'Grok Build',
      'PI',
      'Connect a provider…',
    ]);
    await click([...document.querySelectorAll('.np-list .np-row')].find((row) => row.textContent?.startsWith('Claude Code')));
    await click(await draftRow('Work'));
    await sendMessage('fix the flaky test');
    // The engine and the provider of it travel as the pair the draft picked.
    expect(creates[0]).toMatchObject({ engine: 'claude', provider: 'claude', claudeAccount: WORK });
    expect('codexAccount' in creates[0]).toBe(false);
  });

  it("starts a new session on a key picked in the composer's Provider menu, and the hero says so", async () => {
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(((p: string, ...rest: unknown[]) =>
      p === '/providers'
        ? (Promise.resolve([
            { slug: 'orbitd', label: 'orbitd@Claude', runtime: 'claude', models: [{ value: 'claude-opus-5', label: 'Opus 5' }] },
          ]) as Promise<never>)
        : (served as (...args: unknown[]) => Promise<never>)(p, ...rest)) as never);
    await mount(`/workspaces/${WORKSPACE}/new`, '.np-card:not([disabled])');
    await click(mounted().querySelector('.np-card'));
    await render(() => document.querySelector('.np-list'));
    await click([...document.querySelectorAll('.np-list .np-row')].find((row) => row.textContent?.startsWith('Claude Code')));
    await click(await draftRow('orbitd@Claude'));
    // The key is a credential of the engine: the hero still names Claude Code.
    expect(mounted().querySelector('.np-card')?.getAttribute('aria-label')).toBe('Engine: Claude Code');
    await sendMessage('fix the flaky test');
    expect(creates[0]).toMatchObject({ engine: 'claude', provider: 'orbitd' });
    expect('claudeAccount' in creates[0]).toBe(false);
  });

  it('runs a new session on OpenCode with a configured key, picked in the composer under OpenCode', async () => {
    runner = {
      ...RUNNER,
      engines: [...(RUNNER.engines ?? []), { engine: 'opencode', installed: true, auth: 'unknown' }],
    } as unknown as Runner;
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(((p: string, ...rest: unknown[]) =>
      p === '/providers'
        ? (Promise.resolve([
            {
              slug: 'deepseek',
              label: 'DeepSeek',
              runtime: 'claude',
              presetSlug: 'deepseek',
              defaultModel: 'deepseek-v4-pro',
              models: [{ value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' }],
              runsOnOpenCode: true,
            },
          ]) as Promise<never>)
        : (served as (...args: unknown[]) => Promise<never>)(p, ...rest)) as never);
    await mount(`/workspaces/${WORKSPACE}/new`, '.np-card:not([disabled])');
    await click(mounted().querySelector('.np-card'));
    await render(() => document.querySelector('.np-list'));
    await click(
      [...document.querySelectorAll('.np-list .np-row')].find((row) => row.querySelector('.np-row-name')?.textContent === 'OpenCode'),
    );
    // OpenCode's own config: the draft leaves Codex's model behind for a named one, the free default while the machine
    // has reported no catalogue (board docs/mocks/free-model-trial/03-opencode-picker.png).
    expect(mounted().querySelector('button.composer-model-chip')?.textContent).toContain('DeepSeek V4.1 Flash');
    // Under OpenCode: its own sign-in on the machine, and the key — which is listed under Claude Code as
    // well, the same key.
    expect((await providerMenuRows())!.map(rowText)).toEqual(["OpenCode's own sign-inopencode auth ✓", 'DeepSeek']);
    expect(providerGroups()).toEqual(['On wikova', 'API keys']);
    await click(await draftRow('DeepSeek'));
    expect(mounted().querySelector('.np-card')?.getAttribute('aria-label')).toBe('Engine: OpenCode');
    await sendMessage('fix the flaky test');
    // The key is the provider, and the model is the key's own: nothing is encoded into the model.
    expect(creates[0]).toMatchObject({ engine: 'opencode', provider: 'deepseek', model: 'deepseek-v4-pro' });
  });

  /** The composer's model menu, opened, with its Provider submenu open: that submenu's rows. */
  /** Waits for `what` to render, some frames after the click that asked for it: the menus are portals,
   *  and a loaded CI host takes longer to paint one than a local run does. */
  const render = async (what: () => Element | null) => {
    await act(async () => {
      await vi.waitFor(() => expect(what()).not.toBeNull(), { timeout: 20_000, interval: 20 });
    });
  };
  const providerMenuRows = async () => {
    // A press on the chip of a menu already open closes it: the menu is opened once.
    if (!document.querySelector('[role="menu"]:not([data-closed])')) await click(mounted().querySelector('button.composer-model-chip'));
    await render(() => document.querySelector('[role="menu"]:not([data-closed])'));
    // A row that opens a level down.
    const provider = [...document.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup="menu"]')].find((el) =>
      el.textContent?.startsWith('Provider'),
    );
    if (!provider) return null;
    if (!document.querySelector('[role="menu"][data-nested]:not([data-closed])')) await click(provider);
    // Its items too: the submenu opens on a later frame than the title does.
    await render(() => document.querySelector('[role="menu"][data-nested] [role="menuitem"]'));
    return [...document.querySelectorAll<HTMLElement>('[role="menu"][data-nested] [role="menuitem"]')];
  };
  /** A row's words, without the vendor mark drawn before a key's or a pool's name. */
  const rowName = (row: HTMLElement): string => {
    const words = row.querySelector('.scope-menu-row')?.cloneNode(true) as HTMLElement | undefined;
    words?.querySelectorAll('.np-mark').forEach((mark) => mark.remove());
    return words?.textContent ?? '';
  };
  /** A row as it reads: its words, and ✓ where it is ticked. */
  const rowText = (row: HTMLElement) => `${rowName(row)}${row.querySelector('.scope-menu-check svg') ? ' ✓' : ''}`;
  /** The Provider submenu's headings: where its credentials come from. */
  const providerGroups = () =>
    [...document.querySelectorAll('[role="menu"][data-nested] .orbit-menu-group-label')].map((el) => el.textContent);

  it('a live Codex session moves to another account from the Provider menu, and back onto Automatic', async () => {
    runner = { ...RUNNER, capabilities: ['codex-account-move/v1'] } as unknown as Runner;
    detail = { ...session('default', null), codexAccountPinned: false };
    vi.mocked(switchSessionAccount).mockResolvedValue({ ok: true } as never);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 100%');
    const rows = (await providerMenuRows())!;
    // Nothing picked it by hand, so the tick is on Automatic, not on the account it happens to be on.
    expect(rows.map(rowText)).toEqual(['AutomaticSwitches to soonest reset ✓', 'Default5h 100%', 'WorkWeekly 0%']);
    await click(rows.find((row) => row.textContent?.startsWith('Work')));
    expect(vi.mocked(switchSessionAccount)).toHaveBeenCalledWith(SESSION, WORK);
  });

  it("moves a live session from the Plan usage popover's Switch, as the Provider menu does", async () => {
    runner = { ...RUNNER, capabilities: ['codex-account-move/v1'] } as unknown as Runner;
    detail = { ...session('default', null), codexAccountPinned: false };
    vi.mocked(switchSessionAccount).mockResolvedValue({ ok: true } as never);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 100%');
    await click(usage());
    await render(() => document.querySelector('.cu-accts'));
    // The session's own account is the popover's windows; the others are a line each.
    expect([...document.querySelectorAll('.cu-acct-name')].map((name) => name.textContent)).toEqual(['Work']);
    await click(document.querySelector('button[aria-label="Switch to Work"]'));
    expect(vi.mocked(switchSessionAccount)).toHaveBeenCalledWith(SESSION, WORK);
  });

  it('a session pinned to an account is ticked there, and Automatic puts it back', async () => {
    runner = { ...RUNNER, capabilities: ['codex-account-move/v1'] } as unknown as Runner;
    detail = { ...session(WORK, null), codexAccountPinned: true };
    vi.mocked(switchSessionAccount).mockResolvedValue({ ok: true } as never);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 0%');
    const rows = (await providerMenuRows())!;
    expect(rows.map(rowText)).toEqual(['AutomaticSwitches to soonest reset', 'Default5h 100%', 'WorkWeekly 0% ✓']);
    await click(rows.find((row) => row.textContent?.startsWith('Automatic')));
    expect(vi.mocked(switchSessionAccount)).toHaveBeenCalledWith(SESSION, 'automatic');
  });

  it('offers no account in the menu on a runner that cannot carry a conversation to another one', async () => {
    detail = session('default', null);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 100%');
    // Codex alone, and no account to move to: there is no Provider row to open at all.
    expect(await providerMenuRows()).toBeNull();
  });

  it("on an API key, the Provider menu lists Claude Code's own sign-in with its accounts, and one of them is a switch that lands there", async () => {
    const claudeWork = { id: WORK, name: 'Work', home: '/root/.orbit/claude-accounts/3fa91c2e', auth: 'yes' };
    runner = {
      ...RUNNER,
      capabilities: ['claude-account-move/v1'],
      engines: [
        { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }, claudeWork] },
      ],
      planUsage: {
        claude: {
          provider: 'claude',
          fiveHour: { utilization: 0, resetsAt: RESETS },
          sevenDay: { utilization: 100, resetsAt: RESETS },
          accounts: { [WORK]: { provider: 'claude', fiveHour: { utilization: 30, resetsAt: RESETS } } },
        },
      },
    } as unknown as Runner;
    detail = {
      ...session(null, null),
      provider: 'orbitd',
      providerBuiltin: false,
      model: 'claude-opus-5',
      claudeAccount: null,
      claudeAccountPinned: false,
      workspace: { id: WORKSPACE, codexAccount: null, claudeAccount: null },
    };
    // An API key of the owner's own, on the claude runtime.
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(((p: string, ...rest: unknown[]) =>
      p === '/providers'
        ? (Promise.resolve([
            { slug: 'orbitd', label: 'orbitd@Claude', runtime: 'claude', models: [{ value: 'claude-opus-5', label: 'Opus 5' }] },
          ]) as Promise<never>)
        : (served as (...args: unknown[]) => Promise<never>)(p, ...rest)) as never);
    vi.mocked(updateSessionConfig).mockResolvedValue({ ok: true } as never);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await act(async () => {
      await vi.waitFor(() => expect(vi.mocked(getSession)).toHaveBeenCalled(), { timeout: 20_000, interval: 20 });
    });
    const rows = (await providerMenuRows())!;
    // As the New Session picker lists them — and no tick among them: the session is on the key.
    expect(rows.map(rowText)).toEqual(['AutomaticSwitches to soonest reset', 'DefaultWeekly 100%', 'Work5h 30%', 'orbitd@Claude ✓']);
    expect(providerGroups()).toEqual(['Signed in on wikova', 'API keys']);
    await click(rows.find((row) => row.textContent?.startsWith('Work')));
    expect(vi.mocked(updateSessionConfig)).toHaveBeenCalledWith(SESSION, expect.objectContaining({ provider: 'claude', account: WORK }));
    expect(vi.mocked(switchSessionAccount)).not.toHaveBeenCalled();
  });

  it('a live OpenCode session an older client started on a key is read as that key, and moves to OpenCode’s own config', async () => {
    runner = {
      ...RUNNER,
      engines: [...(RUNNER.engines ?? []), { engine: 'opencode', installed: true, auth: 'unknown' }],
    } as unknown as Runner;
    detail = { ...session(null, null), provider: 'opencode', model: 'orbit-deepseek/deepseek-v4-pro' };
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(((p: string, ...rest: unknown[]) =>
      p === '/providers'
        ? (Promise.resolve([
            {
              slug: 'deepseek',
              label: 'DeepSeek',
              runtime: 'claude',
              presetSlug: 'deepseek',
              defaultModel: 'deepseek-v4-pro',
              models: [{ value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' }],
              runsOnOpenCode: true,
            },
          ]) as Promise<never>)
        : (served as (...args: unknown[]) => Promise<never>)(p, ...rest)) as never);
    vi.mocked(updateSessionConfig).mockResolvedValue({ ok: true } as never);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await act(async () => {
      await vi.waitFor(() => expect(mounted().querySelector('button.composer-model-chip')?.textContent).toContain('DeepSeek V4 Pro'), {
        timeout: 20_000,
        interval: 20,
      });
    });
    const rows = (await providerMenuRows())!;
    expect(rows.map(rowText)).toEqual(["OpenCode's own sign-inopencode auth", 'DeepSeek ✓']);
    // The key is the provider now, so leaving it for OpenCode's own configuration is a provider switch
    // — on the same engine — onto the model that configuration runs, named: the free default, with no catalogue reported.
    await click(rows.find((row) => rowName(row).startsWith("OpenCode's own sign-in")));
    expect(vi.mocked(updateSessionConfig)).toHaveBeenCalledWith(SESSION, {
      provider: 'opencode',
      model: 'opencode/deepseek-v4.1-flash-free',
    });
  });

  it("a live Claude session lists its runner's Claude accounts as Claude Code's sign-in", async () => {
    const claudeWork = { id: WORK, name: 'Work', home: '/root/.orbit/claude-accounts/3fa91c2e', auth: 'yes' };
    runner = {
      ...RUNNER,
      capabilities: ['claude-account-move/v1'],
      engines: [
        { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }, claudeWork] },
      ],
      planUsage: {
        claude: {
          provider: 'claude',
          fiveHour: { utilization: 0, resetsAt: RESETS },
          sevenDay: { utilization: 100, resetsAt: RESETS },
          accounts: { [WORK]: { provider: 'claude', fiveHour: { utilization: 30, resetsAt: RESETS } } },
        },
      },
    } as unknown as Runner;
    detail = {
      ...session(null, null),
      provider: 'claude',
      model: 'claude-opus-5',
      claudeAccount: 'default',
      claudeAccountPinned: true,
      workspace: { id: WORKSPACE, codexAccount: null, claudeAccount: null },
    };
    vi.mocked(switchSessionAccount).mockResolvedValue({ ok: true } as never);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    // The gauge reads the window that stops the login — Default's spent week, though its 5-hour one
    // reads 0% — as the menu's row for it does.
    await settlesOn('Plan usage 100%');
    const rows = (await providerMenuRows())!;
    // The row reads the window that stops it: Default's weekly one, though its 5-hour one reads 0%.
    expect(rows.map(rowText)).toEqual(['AutomaticSwitches to soonest reset', 'DefaultWeekly 100% ✓', 'Work5h 30%']);
    await click(rows.find((row) => row.textContent?.startsWith('Work')));
    expect(vi.mocked(switchSessionAccount)).toHaveBeenCalledWith(SESSION, WORK);
  });

  /** Two Google accounts for Antigravity, their quota on the engine's own health (never in the
   *  heartbeat's planUsage): Default has 90% of its 5-hour bucket left, Work 4%. */
  const withGoogleAccounts = (capabilities: string[] = []) =>
    ({
      ...RUNNER,
      capabilities,
      antigravity: {
        supported: true,
        installed: true,
        version: '1.3.0',
        envKeyAvailable: true,
        authSource: 'google',
        googleLogin: 'available',
      },
      engines: [
        ...(RUNNER.engines ?? []),
        {
          engine: 'antigravity',
          installed: true,
          auth: 'yes',
          authSource: 'google',
          version: '1.3.0',
          accounts: [
            { id: 'default', home: '/root/.orbit/antigravity/google', auth: 'yes' },
            { id: WORK, name: 'Work', home: `/root/.orbit/antigravity-accounts/${WORK}`, auth: 'yes' },
          ],
          planUsage: {
            provider: 'antigravity',
            buckets: [{ id: 'gemini-5h', window: '5h', remainingFraction: 0.9, resetTime: RESETS }],
            accounts: {
              [WORK]: {
                provider: 'antigravity',
                buckets: [{ id: 'gemini-5h', window: '5h', remainingFraction: 0.04, resetTime: RESETS }],
              },
            },
          },
        },
      ],
    }) as unknown as Runner;

  it('starts a new Antigravity session on the Google account picked under Antigravity, its gauge saying the share used', async () => {
    runner = withGoogleAccounts();
    await mount(`/workspaces/${WORKSPACE}/new`, '.np-card:not([disabled])');
    await click(mounted().querySelector('.np-card'));
    await render(() => document.querySelector('.np-list'));
    await click(
      [...document.querySelectorAll('.np-list .np-row')].find((row) => row.querySelector('.np-row-name')?.textContent === 'Antigravity CLI'),
    );
    // Work's 5-hour bucket is nearly spent, so Automatic would start on Default.
    expect(usage()?.getAttribute('aria-label')).toBe('Plan usage 10%');
    expect(await gaugeAccount()).toEqual({ name: 'Default', note: 'Automatic — the account whose quota resets soonest' });
    expect((await providerMenuRows())!.map(rowText)).toEqual([
      'AutomaticSwitches to soonest reset ✓',
      'Defaultgemini-5h 10%',
      'Workgemini-5h 96%',
    ]);

    await click(await draftRow('Work'));
    expect(usage()?.getAttribute('aria-label')).toBe('Plan usage 96%');
    expect(await gaugeAccount()).toEqual({ name: 'Work', note: null });
    await sendMessage('fix the flaky test');
    expect(creates[0]).toMatchObject({ engine: 'antigravity', provider: 'antigravity', antigravityAccount: WORK });
    expect('codexAccount' in creates[0]).toBe(false);
    expect('claudeAccount' in creates[0]).toBe(false);
  });

  const onAntigravity = (antigravityAccount: string, pinned: boolean) => ({
    ...session(null, null),
    provider: 'antigravity',
    model: 'gemini-3.8-flash',
    antigravityAccount,
    antigravityAccountPinned: pinned,
    workspace: { id: WORKSPACE, codexAccount: null, claudeAccount: null, antigravityAccount: null },
  });

  it('a live Antigravity session moves to another Google account from the Provider menu', async () => {
    runner = withGoogleAccounts(['antigravity-account-login/v1']);
    detail = onAntigravity('default', false);
    vi.mocked(switchSessionAccount).mockResolvedValue({ ok: true } as never);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 10%');
    const rows = (await providerMenuRows())!;
    expect(rows.map(rowText)).toEqual([
      'AutomaticSwitches to soonest reset ✓',
      'Defaultgemini-5h 10%',
      'Workgemini-5h 96%',
    ]);
    await click(rows.find((row) => row.textContent?.startsWith('Work')));
    expect(vi.mocked(switchSessionAccount)).toHaveBeenCalledWith(SESSION, WORK);
  });

  it('a session pinned to a Google account shows its quota, and offers no move where the runner does not declare Antigravity accounts', async () => {
    runner = withGoogleAccounts();
    detail = onAntigravity(WORK, true);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 96%');
    expect(await gaugeAccount()).toEqual({ name: 'Work', note: null });
    expect(await providerMenuRows()).toBeNull();
  });

  /** Two Kimi Code accounts — Default on kimi.ai, Work on kimi.com — their quota in the heartbeat's
   *  planUsage.kimi: Default's month is 41% used, Work's 5-hour window 97%. Default's coding share is
   *  above its month, which Kimi never reports (the share is part of the month), so that a gauge or a
   *  row still weighing it would name it. */
  const withKimiAccounts = (capabilities: string[] = []) =>
    ({
      ...RUNNER,
      capabilities,
      engines: [
        ...(RUNNER.engines ?? []),
        {
          engine: 'kimi',
          installed: true,
          auth: 'yes',
          version: '2.1.1',
          kimiRegion: 'global',
          accounts: [
            { id: 'default', home: '/root/.kimi-code', auth: 'yes', kimiRegion: 'global' },
            { id: WORK, name: 'Work', home: `/root/.orbit/kimi-accounts/${WORK}`, auth: 'yes', kimiRegion: 'mainland-cn' },
          ],
        },
      ],
      planUsage: {
        ...(RUNNER.planUsage ?? {}),
        kimi: {
          provider: 'kimi',
          fiveHour: { utilization: 12, resetsAt: RESETS },
          month: { utilization: 41, resetsAt: RESETS },
          monthCode: { utilization: 88, resetsAt: RESETS },
          accounts: { [WORK]: { provider: 'kimi', fiveHour: { utilization: 97, resetsAt: RESETS } } },
        },
      },
    }) as unknown as Runner;

  it('starts a new Kimi session on the Kimi account picked under Kimi, its gauge that account’s', async () => {
    runner = withKimiAccounts();
    await mount(`/workspaces/${WORKSPACE}/new`, '.np-card:not([disabled])');
    await click(mounted().querySelector('.np-card'));
    await render(() => document.querySelector('.np-list'));
    await click([...document.querySelectorAll('.np-list .np-row')].find((row) => row.querySelector('.np-row-name')?.textContent === 'Kimi Code'));
    // Work's 5-hour window is nearly spent, so Automatic would start on Default, whose month the gauge shows.
    expect(usage()?.getAttribute('aria-label')).toBe('Plan usage 41%');
    expect(await gaugeAccount()).toEqual({ name: 'Default', note: 'Automatic — the account whose quota resets soonest' });
    // The month is its total: the coding share beside it is neither listed nor what the gauge reads.
    expect([...document.querySelectorAll('.cu-pop .cu-row .cu-head')].map((head) => head.textContent)).toEqual([
      '5h limit12%',
      'Monthly limit41%',
    ]);
    expect((await providerMenuRows())!.map(rowText)).toEqual([
      'AutomaticSwitches to soonest reset ✓',
      'DefaultMonthly 41%',
      'Work5h 97%',
    ]);

    await click(await draftRow('Work'));
    expect(usage()?.getAttribute('aria-label')).toBe('Plan usage 97%');
    expect(await gaugeAccount()).toEqual({ name: 'Work', note: null });
    await sendMessage('fix the flaky test');
    expect(creates[0]).toMatchObject({ engine: 'kimi', provider: 'kimi', kimiAccount: WORK });
    expect('codexAccount' in creates[0]).toBe(false);
    expect('antigravityAccount' in creates[0]).toBe(false);
  });

  const onKimi = (kimiAccount: string, pinned: boolean) => ({
    ...session(null, null),
    provider: 'kimi',
    model: 'kimi-code/kimi-for-coding',
    kimiAccount,
    kimiAccountPinned: pinned,
    workspace: { id: WORKSPACE, codexAccount: null, claudeAccount: null, antigravityAccount: null, kimiAccount: null },
  });

  it('a live Kimi session moves to another Kimi account from the Provider menu, on a runner that carries the conversation', async () => {
    runner = withKimiAccounts(['kimi-account-move/v1']);
    detail = onKimi('default', false);
    vi.mocked(switchSessionAccount).mockResolvedValue({ ok: true } as never);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 41%');
    const rows = (await providerMenuRows())!;
    expect(rows.map(rowText)).toEqual(['AutomaticSwitches to soonest reset ✓', 'DefaultMonthly 41%', 'Work5h 97%']);
    await click(rows.find((row) => row.textContent?.startsWith('Work')));
    expect(vi.mocked(switchSessionAccount)).toHaveBeenCalledWith(SESSION, WORK);
  });

  it('a session pinned to a Kimi account shows its quota, and offers no move on a runner that cannot carry the conversation', async () => {
    runner = withKimiAccounts();
    detail = onKimi(WORK, true);
    await mount(`/sessions/${SESSION}`, '.composer-box textarea');
    await settlesOn('Plan usage 97%');
    expect(await gaugeAccount()).toEqual({ name: 'Work', note: null });
    expect(await providerMenuRows()).toBeNull();
  });
});
