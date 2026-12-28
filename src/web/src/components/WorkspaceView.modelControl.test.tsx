// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * The composer's model control: provider, model, effort and speed as ONE button in the card's
 * toolbar — "Opus 5.5 Max" — whose menu lists the provider's models and keeps the provider and the
 * effort one level down. Mounted for real, so the rows are the ones the view builds from its own
 * reads, and a pick is judged by the request it makes (or does not make).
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
    updateSessionConfig: vi.fn(),
    createInteractiveSession: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSession, getSessionEventPage, getSessionRetryMessage, listQueuedTurns, updateSessionConfig, createInteractiveSession } =
  await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000e1';
const WORKSPACE = encodeId('0195c0de-0000-7000-8000-0000000000e2');
const SESSION = encodeId('0195c0de-0000-7000-8000-0000000000e3');

const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
  modelCatalog: {
    claude: [
      { label: 'Opus 5.5', value: 'claude-opus-5-5', contextWindow: 1_000_000 },
      { label: 'Opus 5', value: 'claude-opus-5', contextWindow: 1_000_000 },
      { label: 'Sonnet 5', value: 'claude-sonnet-5', contextWindow: 1_000_000 },
    ],
  },
} as unknown as Runner;

const DETAIL = {
  id: SESSION,
  workspaceId: WORKSPACE,
  runnerId: RUNNER_ID,
  title: 'the model control',
  status: 'AWAITING_INPUT',
  provider: 'anthropic-2',
  model: 'claude-opus-5-5',
  effort: 'max',
  permissionMode: 'auto',
  numTurns: 3,
  retryAt: null,
  retryAttempts: 0,
  startedAt: '2026-09-25T01:10:05Z',
  capabilities: { canSend: true, canResume: true },
  createdAt: '2026-09-25T01:10:00Z',
  updatedAt: '2026-09-25T01:18:00Z',
};

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('the composer model control', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;

  const mounted = (): HTMLDivElement => {
    if (!container) throw new Error('WorkspaceView is not mounted');
    return container;
  };

  const mount = async (chipText = 'Opus 5.5Max', route = `/sessions/${SESSION}`, runner = RUNNER): Promise<void> => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
    container = document.createElement('div');
    root = createRoot(container);
    document.body.appendChild(container);
    const nextClient = client;
    const nextRoot = root;
    await act(async () => {
      nextRoot.render(
        <QueryClientProvider client={nextClient}>
          <MemoryRouter initialEntries={[route]}>
            <Routes>
              <Route path="*" element={<WorkspaceView runner={runner} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    // The provider row needs the configured providers read; the effort's name, the session's.
    await act(async () => {
      await vi.waitFor(
        () => expect(chip()?.textContent).toBe(chipText),
        { timeout: 20_000, interval: 20 },
      );
    });
  };

  const chip = () => mounted().querySelector<HTMLButtonElement>('.composer-model-chip');
  /** What the view asked the server to change, pick by pick (PATCH /sessions/:id/config). */
  const configCalls = () => vi.mocked(updateSessionConfig).mock.calls.map(([, cfg]) => cfg);
  /** A menu row's own words: its label, without the value it says on its right or its tick. */
  const rowLabel = (el: HTMLElement): string => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('.scope-menu-value, .scope-menu-check').forEach((node) => node.remove());
    return (copy.textContent ?? '').trim();
  };
  /** A row of the open menus, by what it says. */
  const row = (label: string) =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')).find((el) => rowLabel(el) === label);
  /** A row that opens a level down. */
  const submenu = (label: string) =>
    Array.from(document.querySelectorAll<HTMLElement>('.composer-model-menu [role="menuitem"][aria-haspopup="menu"]')).find(
      (el) => el.textContent?.startsWith(label),
    );
  const click = async (el: HTMLElement | undefined | null, what: string) => {
    if (!el) throw new Error(`nothing to click: ${what}`);
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
  };
  const open = async () => {
    await click(chip(), 'the model control');
    await act(async () => {
      await vi.waitFor(() => expect(row('Opus 5.5')).toBeDefined(), { timeout: 20_000, interval: 20 });
    });
  };
  const openSub = async (label: string, rowInIt: string) => {
    await click(submenu(label), `the ${label} row`);
    await act(async () => {
      await vi.waitFor(() => expect(row(rowInIt)).toBeDefined(), { timeout: 20_000, interval: 20 });
    });
  };
  /**
   * What the pointer can do, as `useMediaQuery('(hover: hover)')` reads it. Must be called before
   * mount: the composer decides a level-down row's gesture from this at render, and re-decides
   * when the media query changes.
   */
  let pointer: 'mouse' | 'touch' = 'touch';
  const stubPointer = (canHover: boolean) => {
    pointer = canHover ? 'mouse' : 'touch';
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: canHover && query === '(hover: hover)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
  };
  /** The pointer coming to rest on `el`, as the browser reports it: the pointer events of the device's pointer (a
   *  mouse where it can hover, a finger where it cannot), then the mouse events that follow them. */
  const hover = async (el: HTMLElement | undefined, what: string) => {
    if (!el) throw new Error(`nothing to hover: ${what}`);
    await act(async () => {
      el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: pointer, relatedTarget: document.body }));
      el.dispatchEvent(new PointerEvent('pointerenter', { pointerType: pointer, relatedTarget: document.body }));
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      el.dispatchEvent(new MouseEvent('mouseenter', { relatedTarget: document.body }));
      el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
  };
  /** Let a mutation that was going to fire, fire. */
  const settle = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: '' } as never);
    vi.mocked(listQueuedTurns).mockImplementation(async () => []);
    vi.mocked(getSession).mockReset();
    vi.mocked(getSession).mockImplementation(async () => DETAIL as never);
    vi.mocked(updateSessionConfig).mockReset();
    vi.mocked(updateSessionConfig).mockResolvedValue({} as never);
    vi.mocked(createInteractiveSession).mockReset();
    vi.mocked(createInteractiveSession).mockResolvedValue({ id: SESSION });
    apiMock.mockReset();
    apiMock.mockImplementation((p: string, options?: { method?: string }) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (options?.method === 'PATCH') return reply({});
      if (p === '/users/me') {
        return reply({ id: 'user-1', email: 'r@example.com', name: 'R', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      }
      if (p === '/providers') {
        return reply([
          { slug: 'anthropic-2', label: 'orbitd@Claude', runtime: 'claude', models: [], presetSlug: 'anthropic', modelsFromRuntime: true },
          {
            slug: 'deepseek', label: 'DeepSeek', runtime: 'claude', presetSlug: 'deepseek',
            models: [{ label: 'DeepSeek V4 Flash', value: 'deepseek-flash' }],
          },
        ]);
      }
      if (p === '/workspaces') {
        return reply([{ id: WORKSPACE, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z' }]);
      }
      if (p.startsWith(`/sessions/${SESSION}`)) {
        if (p.includes('/events/page')) return reply({ events: [], hasMore: false });
        if (p.includes('/created-tasks')) return reply({ items: [] });
        if (p.includes('/diff')) return reply({ files: [] });
        if (p.includes('/turns') || p.includes('/approvals') || p.includes('/background')) return reply([]);
        return reply(DETAIL);
      }
      if (p.startsWith('/sessions')) return reply([DETAIL]);
      if (p.includes('/owner-confirmation')) return reply({ task: null, waiting: null, decisions: [], criteria: [] });
      if (p.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
      }
      if (p.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
      if (p.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
      return reply([]);
    });
    stubPointer(false);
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

  const codexRunner = {
    ...RUNNER,
    engines: [{ engine: 'codex', installed: true, auth: 'yes' }],
    runtimeDefaultModels: { codex: 'gpt-5.6-sol' },
    modelCatalog: {
      codex: [
        { value: 'gpt-5.6-sol', label: 'GPT-5.6-Sol', reasoningLevels: ['medium', 'max'] },
        { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', reasoningLevels: ['high', 'ultra'] },
      ],
    },
  } as unknown as Runner;

  // The workspace payload carries what its last person-opened session ran on (lastEngine, lastProvider,
  // lastModel); `preferences` is the account's, which no longer says anything about a draft's model.
  const serveCodexDraft = (
    preferences: Record<string, unknown> = {},
    last: Record<string, unknown> = {},
  ) => {
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (p, options) => {
      if (p === '/users/me/preferences' && options?.method === 'PATCH') return {} as never;
      if (p === '/workspaces') {
        return [{ id: WORKSPACE, name: 'orbit', runnerId: RUNNER_ID, lastEngine: 'codex', lastProvider: 'codex', lastModel: null, ...last }] as never;
      }
      if (p === '/users/me') {
        return { id: 'user-1', email: 'r@example.com', preferences } as never;
      }
      return served(p, options);
    });
  };
  const preferenceWrites = () => apiMock.mock.calls.filter(([p]) => p === '/users/me/preferences').map(([, o]) => o?.body);

  it('opens under the engine the session runs on, as a title that picks nothing', async () => {
    // The session is on `anthropic-2`, a configured Claude-runtime provider: the title names the CLI
    // that executes, not the vendor whose models it writes. And it is a title, not a row — clicking
    // it asks the server for nothing.
    await mount();
    await open();
    const title = document.querySelector<HTMLElement>('.composer-engine-title .composer-engine-title-name');
    expect(title?.textContent).toBe('Claude Code');
    await click(row('Claude Code'), 'the engine title');
    expect(configCalls()).toHaveLength(0);
  });

  it('starts a new Codex session with the workspace’s lastModel and clamps effort for that model', async () => {
    // An old client's account-wide memory names another model: it is no longer read.
    serveCodexDraft({ defaultModels: { 'codex:codex': 'gpt-5.6-sol', codex: 'gpt-5.6-sol' }, defaultEffort: 'max' }, { lastModel: 'gpt-6.1-sol' });
    await mount('GPT-6.1-SolDefault', `/workspaces/${WORKSPACE}/new`, codexRunner);
    expect(chip()?.querySelector('.composer-model-name')?.textContent).toBe('GPT-6.1-Sol');
    expect(configCalls()).toHaveLength(0);
    const box = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Use the last model');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(mounted().querySelector<HTMLButtonElement>('button[aria-label="Send"]') ?? undefined, 'Send');
    await settle();
    expect(vi.mocked(createInteractiveSession).mock.calls[0]?.[0]).toMatchObject({ model: 'gpt-6.1-sol', effort: '' });
  });

  it('applies an explicit draft model pick to that draft only, and writes no account preference', async () => {
    serveCodexDraft();
    await mount('GPT-5.6-SolDefault', `/workspaces/${WORKSPACE}/new`, codexRunner);
    await click(chip(), 'the model control');
    await act(async () => {
      await vi.waitFor(() => expect(row('GPT-6.1-Sol')).toBeDefined());
    });
    await click(row('GPT-6.1-Sol'), 'GPT-6.1-Sol');
    await settle();
    expect(chip()?.textContent).toBe('GPT-6.1-SolDefault');
    expect(preferenceWrites()).toEqual([]);
    expect(client?.getQueryData<{ preferences: unknown }>(['user', 'me'])?.preferences).toEqual({});

    await act(async () => {
      root!.render(
        <QueryClientProvider client={client!}>
          <MemoryRouter initialEntries={[`/workspaces/${WORKSPACE}/new`]}>
            <Routes>
              <Route path="*" element={<WorkspaceView key="next-draft" runner={codexRunner} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    await act(async () => {
      await vi.waitFor(() => expect(chip()?.textContent).toBe('GPT-5.6-SolDefault'));
    });
  });

  it('falls back to the runner default when the workspace’s lastModel has been retired', async () => {
    serveCodexDraft({}, { lastModel: 'gpt-retired' });
    await mount('GPT-5.6-SolDefault', `/workspaces/${WORKSPACE}/new`, codexRunner);
  });

  it('adopts a late lastModel only while the new-session picker is untouched', async () => {
    serveCodexDraft();
    await mount('GPT-5.6-SolDefault', `/workspaces/${WORKSPACE}/new`, codexRunner);
    const workspaceWith = (lastModel: string) => [
      { id: WORKSPACE, name: 'orbit', runnerId: RUNNER_ID, lastEngine: 'codex', lastProvider: 'codex', lastModel },
    ];
    await act(async () => {
      client!.setQueryData(['workspaces'], workspaceWith('gpt-6.1-sol'));
    });
    await act(async () => {
      await vi.waitFor(() => expect(chip()?.textContent).toBe('GPT-6.1-SolDefault'));
    });
    await click(chip(), 'the model control');
    await act(async () => {
      await vi.waitFor(() => expect(row('GPT-5.6-Sol')).toBeDefined());
    });
    await click(row('GPT-5.6-Sol'), 'a manual model choice');
    await act(async () => {
      client!.setQueryData(['workspaces'], workspaceWith('gpt-6.1-sol'));
    });
    expect(chip()?.textContent).toBe('GPT-5.6-SolDefault');
    expect(preferenceWrites()).toEqual([]);
  });

  it('changes the model of an existing session alone, writing no account preference', async () => {
    await mount();
    await open();
    await click(row('Sonnet 5'), 'another model');
    await settle();
    expect(preferenceWrites()).toEqual([]);
    expect(configCalls()).toHaveLength(1);
  });

  // A session the loaded list has no row for (past its page, or filed where the list does not draw it) is drawn
  // from its detail alone, so a pick has to reach that cache too.
  const serveUnlisted = () => {
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((p, options) =>
      p.startsWith('/sessions') && !p.startsWith(`/sessions/${SESSION}`) ? (Promise.resolve([]) as Promise<never>) : served(p, options));
  };

  it('shows the picked model at once on a session the list does not hold, and re-reads its detail', async () => {
    serveUnlisted();
    await mount();
    await open();
    // The write is still out: what the button says is the pick, not the server's answer.
    let answer!: () => void;
    vi.mocked(updateSessionConfig).mockImplementation(() => new Promise((resolve) => { answer = () => resolve({} as never); }));
    await click(row('Sonnet 5'), 'another model');
    await settle();
    expect(configCalls()).toEqual([expect.objectContaining({ model: 'claude-sonnet-5' })]);
    expect(chip()?.querySelector('.composer-model-name')?.textContent).toBe('Sonnet 5');
    const reads = vi.mocked(getSession).mock.calls.length;
    vi.mocked(getSession).mockImplementation(async () => ({ ...DETAIL, model: 'claude-sonnet-5' }) as never);
    await act(async () => answer());
    await settle();
    expect(vi.mocked(getSession).mock.calls.length).toBeGreaterThan(reads);
    expect(chip()?.querySelector('.composer-model-name')?.textContent).toBe('Sonnet 5');
  });

  it('puts the model back when the server refuses the pick on a session the list does not hold', async () => {
    serveUnlisted();
    await mount();
    await open();
    vi.mocked(updateSessionConfig).mockRejectedValue(new Error('refused'));
    await click(row('Sonnet 5'), 'another model');
    await settle();
    expect(configCalls()).toHaveLength(1);
    expect(chip()?.querySelector('.composer-model-name')?.textContent).toBe('Opus 5.5');
  });

  it('writes the model and its effort as one control, with the provider and the effort a level down', async () => {
    await mount();
    expect(chip()?.querySelector('.composer-model-name')?.textContent).toBe('Opus 5.5');
    expect(chip()?.querySelector('.composer-model-effort')?.textContent).toBe('Max');
    // The toolbar carries no provider, model or effort Select of its own: Mode is its one Select
    // on a session that already has its workspace.
    expect(mounted().querySelectorAll('.composer-toolbar .orbit-select')).toHaveLength(1);
    // …and the toolbar is inside the card, with the text above it.
    const box = mounted().querySelector('.composer-box')!;
    expect(box.lastElementChild?.classList.contains('composer-toolbar')).toBe(true);
    expect(box.querySelector('.composer-field + .composer-toolbar')).not.toBeNull();

    await open();
    expect(submenu('Provider')?.textContent).toBe('Providerorbitd@Claude');
    expect(submenu('Effort')?.textContent).toBe('EffortMax');
    // The rows under the Provider row, before the effort: the provider's models.
    const models = Array.from(document.querySelectorAll<HTMLElement>('.composer-model-menu > [role="menuitem"]:not([aria-haspopup])'))
      .slice(1);
    expect(models.map((el) => el.textContent)).toEqual(['Opus 5.5', 'Opus 5', 'Sonnet 5']);
    // The check marks the model that is running, and only that one.
    expect(models.map((el) => !!el?.querySelector('.scope-menu-check .anticon'))).toEqual([true, false, false]);

    await openSub('Provider', 'DeepSeek');
    expect(row('orbitd@Claude')?.querySelector('.scope-menu-check .anticon')).not.toBeNull();
    expect(row('DeepSeek')?.textContent).toContain('DeepSeek');
  });

  it('leaves the session config alone when the pick is already running, and PATCHes a change once', async () => {
    await mount();

    // Unlike a Select, a menu reports a click on the row already chosen. Re-picking the running
    // model, effort or provider is not a change, and must not reach the server as one — a
    // provider PATCH re-spawns the engine.
    await open();
    await click(row('Opus 5.5'), 'the running model');
    await settle();
    await open();
    await openSub('Effort', 'Max');
    await click(row('Max'), 'the running effort');
    await settle();
    await open();
    await openSub('Provider', 'orbitd@Claude');
    await click(row('orbitd@Claude'), 'the running provider');
    await settle();
    expect(configCalls()).toHaveLength(0);

    await open();
    await click(row('Sonnet 5'), 'another model');
    await act(async () => {
      await vi.waitFor(() => expect(configCalls()).toHaveLength(1), { timeout: 20_000, interval: 20 });
    });
    expect(configCalls()[0]).toMatchObject({ model: 'claude-sonnet-5' });

    await open();
    await openSub('Effort', 'High');
    await click(row('High'), 'another effort');
    await act(async () => {
      await vi.waitFor(() => expect(configCalls()).toHaveLength(2), { timeout: 20_000, interval: 20 });
    });
    expect(configCalls()[1]).toEqual({ effort: 'high' });
  });

  it('opens a level-down row on hover where the pointer can hover, and picks from it', async () => {
    // The menu is one control for both clients, so the gesture is the pointer's to decide: a mouse
    // reaches the Provider / Effort / Speed rows the way it reaches any other menu's — by hovering.
    stubPointer(true);
    await mount();
    await open();
    await hover(submenu('Provider'), 'the Provider row');
    await act(async () => {
      await vi.waitFor(() => expect(row('DeepSeek')).toBeDefined(), { timeout: 20_000, interval: 20 });
    });
    // The level the hover opened is the same one a click opens, and it picks as before.
    await click(row('DeepSeek'), 'DeepSeek');
    await act(async () => {
      await vi.waitFor(() => expect(configCalls()).toHaveLength(1), { timeout: 20_000, interval: 20 });
    });
    expect(configCalls()[0]).toMatchObject({ provider: 'deepseek' });
  });

  it('leaves the tap as the gesture where there is no hover', async () => {
    // A touch device (the default `stubPointer(false)`, and the reading a phone really gets): the
    // pointer resting on a level-down row opens nothing — however long it rests, past the delay a
    // hover would open it after — and the tap is still what opens it.
    await mount();
    await open();
    await hover(submenu('Effort'), 'the Effort row');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(row('High')).toBeUndefined();
    await openSub('Effort', 'High');
    expect(row('High')).toBeDefined();
  });

  it("names a Pi draft on its own config with no model reported Default, not an empty row", async () => {
    // A new session on Pi's own ~/.pi/agent config, on a runner that reports no Pi catalogue and no
    // default: the draft names no model, and Pi runs its own. The chip and the row say so.
    const piRunner = { ...RUNNER, engines: [{ engine: 'pi', installed: true, auth: 'yes' }], modelCatalog: {} } as unknown as Runner;
    serveCodexDraft({}, { lastEngine: 'pi', lastProvider: 'pi' });
    await mount('DefaultDefault', `/workspaces/${WORKSPACE}/new`, piRunner);
    await click(chip(), 'the model control');
    await act(async () => {
      await vi.waitFor(() => expect(submenu('Effort')).toBeDefined(), { timeout: 20_000, interval: 20 });
    });
    // The model rows: the menu's rows that pick (a tick slot), not ones that open a level down.
    const models = Array.from(document.querySelectorAll<HTMLElement>('.composer-model-menu [role="menuitem"]:not([aria-haspopup])'))
      .filter((el) => el.querySelector('.scope-menu-check'))
      .map(rowLabel);
    expect(models).toEqual(['Default']);
  });

  it('offers a self-hosted model only the efforts it declares, and names the one it runs at', async () => {
    // A session stored at Max on a vLLM model that takes only low/medium/xhigh: dispatch runs it at
    // xhigh (apiserver effortWithinDeclaredLevels), so that is the level the control names.
    const vllm = { ...DETAIL, provider: 'local-vllm', model: 'qwen3.8-27b-fp8', effort: 'max' };
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (p: string, options?: Parameters<typeof api>[1]): Promise<never> => {
      if (p === '/providers') {
        return [
          {
            slug: 'local-vllm', label: 'Local vLLM', runtime: 'claude', presetSlug: null,
            models: [{ label: 'Qwen3.8 27B FP8', value: 'qwen3.8-27b-fp8', contextWindow: 131_072,
              reasoningLevels: ['low', 'medium', 'xhigh'] }],
          },
        ] as never;
      }
      const value: unknown = await served(p, options);
      return (value === DETAIL ? vllm : Array.isArray(value) && value[0] === DETAIL ? [vllm] : value) as never;
    });
    vi.mocked(getSession).mockImplementation(async () => vllm as never);

    const openVllm = async () => {
      await click(chip(), 'the model control');
      await act(async () => {
        await vi.waitFor(() => expect(row('Qwen3.8 27B FP8')).toBeDefined(), { timeout: 20_000, interval: 20 });
      });
    };
    await mount('Qwen3.8 27B FP8xHigh');
    await openVllm();
    expect(submenu('Effort')?.textContent).toBe('EffortxHigh');
    await openSub('Effort', 'xHigh');
    // The level-down rows: '' (the session's own default), then each level the model declares.
    const offered = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"][data-nested] [role="menuitem"]')).map(rowLabel);
    expect(offered).toEqual(['Default', 'Low', 'Medium', 'xHigh', 'Ultra']);

    // xHigh is what runs already, so picking it is no change; a level the model has is one PATCH.
    await click(row('xHigh'), 'the level it runs at');
    await settle();
    expect(configCalls()).toHaveLength(0);
    await openVllm();
    await openSub('Effort', 'Medium');
    await click(row('Medium'), 'a declared level');
    await act(async () => {
      await vi.waitFor(() => expect(configCalls()).toHaveLength(1), { timeout: 20_000, interval: 20 });
    });
    expect(configCalls()[0]).toEqual({ effort: 'medium' });
  });
});
