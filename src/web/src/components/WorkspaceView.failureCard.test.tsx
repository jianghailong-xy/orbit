// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { CONTINUE_MESSAGE, ORBIT_MODELS_STOP_MESSAGES } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * A failed session drawn through the session page itself (docs/mocks/session-failure-cards): one card per failure, in
 * place of the transcript's own line and the never-started card, whose presses send or open what they name; and an
 * older server, which sends no class, keeps the card it had.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: vi.fn(),
    getSession: vi.fn(),
    getSessionEventPage: vi.fn(),
    getSessionRetryMessage: vi.fn(),
    getSessionMoveTargets: vi.fn(),
    listQueuedTurns: vi.fn(),
    resendSessionRetryMessage: vi.fn(),
    resumeSession: vi.fn(),
  };
});
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const {
  api, getSession, getSessionEventPage, getSessionMoveTargets, getSessionRetryMessage, listQueuedTurns, resendSessionRetryMessage,
  resumeSession,
} = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId, routeId } = await import('../lib/idCodec');
const { useTaskOverPage } = await import('../lib/taskInPlace');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000b1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000b2');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000b3');
const TASK_ID = '0195c0de-0000-7000-8000-0000000000b4';
const PREREQUISITE_ID = '0195c0de-0000-7000-8000-0000000000b5';

const RUNNER = {
  id: RUNNER_ID, name: 'studio-mac', displayName: 'studio-mac', online: true, maxConcurrent: 16, activeSessions: 0,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const MESSAGE = 'Review the release notes.';
const event = (seq: number, type: string, payload: unknown) => ({ seq, type, payload, turnId: 't-0001', ts: '2026-12-18T11:20:00Z' });
const asked = event(1, 'user', { text: MESSAGE });
const worked = event(2, 'tool_use', { id: 'tu-1', name: 'Bash', input: { command: 'git log' } });
const failedWith = (error: string) => event(9, 'error', { message: error });

/** A session its last turn failed, as the server sends it; `failureReason` left out is an older server. */
const failed = (error: string, extra: Record<string, unknown> = {}) => ({
  id: SESSION_PUBLIC, workspaceId: WORKSPACE_PUBLIC, workspace: { id: WORKSPACE_PUBLIC, name: 'orbit-develop' },
  runnerId: RUNNER_ID, assignedRunnerId: RUNNER_ID, title: 'Review the release', provider: 'claude', engine: 'claude',
  status: 'FAILED', runStatus: 'FAILED', sessionState: 'FAILED', runState: 'FAILED', lifecycleState: 'OPEN',
  phase: 'IDLE', released: true, lastTurnOutcome: 'FAILED', waitingOn: null, endReason: null, numTurns: 1,
  createdAt: '2026-12-18T11:20:00Z', updatedAt: '2026-12-18T11:21:00Z', startedAt: '2026-12-18T11:20:00Z',
  lastTurnAt: '2026-12-18T11:21:00Z', engineStartedAt: null, error, ...extra,
});
const reason = (cls: string | null, code: string, canRetry = true) => ({ failureReason: { class: cls, code, said: null, canRetry } });

/** The task open over the page, which the app shell draws. */
function OpenTask() {
  return <output data-open-task>{useTaskOverPage()}</output>;
}

/** Every address the page went to: with no router around it, the session page here outlives a press that leaves it and
 *  may put its own address back. */
const visited: string[] = [];
function At() {
  visited.push(useLocation().pathname);
  return null;
}

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('the failure card on the session page', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;
  let events: ReturnType<typeof event>[] = [];
  let session: ReturnType<typeof failed>;
  let login: Record<string, unknown> = { status: 'idle' };
  let keys: Record<string, unknown>[] = [];

  const page = (): HTMLDivElement => container!;
  const cards = () => [...page().querySelectorAll<HTMLElement>('.failure-card')];
  const button = (label: string) =>
    [...page().querySelectorAll<HTMLButtonElement>('.failure-card button')].find((b) => b.textContent === label) ?? null;
  const waitFor = (check: () => void) =>
    act(async () => {
      await vi.waitFor(check, { timeout: 20_000, interval: 20 });
    });
  /** How many times the page says `text` outside Show details, which holds the raw error on purpose. */
  const said = (text: string): number => {
    const copy = page().cloneNode(true) as HTMLElement;
    copy.querySelectorAll('details').forEach((d) => d.remove());
    return (copy.textContent ?? '').split(text).length - 1;
  };

  const mount = async (shown: ReturnType<typeof failed>, history: ReturnType<typeof event>[], runner: Runner = RUNNER): Promise<void> => {
    session = shown;
    events = history;
    vi.mocked(getSession).mockResolvedValue(shown as never);
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: history, hasMore: false } as never);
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
            <WorkspaceView runner={runner} />
            <OpenTask />
            <At />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    if (history.length) await waitFor(() => expect(page().textContent).toContain(MESSAGE));
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    login = { status: 'idle' };
    keys = [];
    visited.length = 0;
    apiMock.mockReset();
    vi.mocked(getSession).mockReset();
    vi.mocked(getSessionEventPage).mockReset();
    vi.mocked(resumeSession).mockReset();
    vi.mocked(resumeSession).mockResolvedValue({ turnId: 't-0002' } as never);
    vi.mocked(resendSessionRetryMessage).mockReset();
    vi.mocked(resendSessionRetryMessage).mockResolvedValue({ turnId: 't-0002' });
    vi.mocked(getSessionRetryMessage).mockReset();
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: MESSAGE });
    vi.mocked(getSessionMoveTargets).mockReset();
    vi.mocked(getSessionMoveTargets).mockResolvedValue({ folders: [], targets: [] } as never);
    vi.mocked(listQueuedTurns).mockImplementation(async () => []);
    apiMock.mockImplementation((path: string) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (path === '/users/me') {
        return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      }
      if (path === '/workspaces') {
        return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit-develop', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z',
          lastProvider: 'claude', lastEngine: 'claude', runner: { id: RUNNER_ID, name: 'studio-mac', displayName: 'studio-mac' } }]);
      }
      if (path === '/providers') return reply(keys);
      if (path === '/providers/mine') return reply(keys);
      if (path === `/runners/${RUNNER_ID}/login`) return reply(login);
      if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
        if (path.includes('/events/page')) return reply({ events, hasMore: false });
        if (path.includes('/diff')) return reply({ files: [] });
        if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
        if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      }
      if (path.startsWith('/sessions?')) return reply([session]);
      if (path.startsWith('/sessions')) return reply([]);
      if (path.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
      }
      if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
      if (path.endsWith('/owner-confirmation')) return reply({ decisions: [] });
      if (path === `/tasks/${TASK_ID}`) {
        return reply({ id: TASK_ID, title: 'Cut the release', status: 'OPEN', dependsOn: [{ dependsOnTaskId: PREREQUISITE_ID }] });
      }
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

  it('draws one card, and Try again sends the message again', async () => {
    const error = 'Codex startup handshake timed out.';
    await mount(failed(error, reason('HARNESS', 'ENGINE_START_TIMEOUT')), [asked, failedWith(error)]);
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0].textContent).toContain("Nothing had run yet, so it's safe to try again.");
    // The transcript's own line for the same failure gives way: the raw error is under Show details alone.
    expect(said(error)).toBe(0);
    expect(page().querySelector('[data-run-never-started]')).toBeNull();
    await waitFor(() => expect(button('Try again')).not.toBeNull());
    await act(async () => button('Try again')!.click());
    await waitFor(() => expect(vi.mocked(resumeSession)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(resumeSession).mock.calls[0].slice(0, 2)).toEqual([SESSION_PUBLIC, MESSAGE]);
  });

  it('offers Continue once work had run, and sends the platform’s continue', async () => {
    const error = 'Engine process exited unexpectedly.';
    await mount(failed(error, reason('HARNESS', 'ENGINE_EXITED')), [asked, worked, failedWith(error)]);
    await waitFor(() => expect(button('Continue')).not.toBeNull());
    expect(button('Try again')).toBeNull();
    await act(async () => button('Continue')!.click());
    await waitFor(() => expect(vi.mocked(resumeSession)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(resumeSession).mock.calls[0][1]).toBe(CONTINUE_MESSAGE);
  });

  it('offers Try again, not Continue, under a message lost before its echo, and draws that message', async () => {
    const error = 'Engine process exited unexpectedly.';
    const lost = 'And the changelog too.';
    vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: lost, displayPrompt: lost, turnId: 't-0002' } as never);
    await mount(failed(error, reason('HARNESS', 'ENGINE_EXITED')), [asked, worked, event(3, 'turn_end', { subtype: 'success' })]);
    await waitFor(() => expect(page().textContent).toContain(lost));
    expect(cards()).toHaveLength(1);
    await waitFor(() => expect(button('Try again')).not.toBeNull());
    expect(button('Continue')).toBeNull();
    await act(async () => button('Try again')!.click());
    await waitFor(() => expect(vi.mocked(resumeSession)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(resumeSession).mock.calls[0][1]).toBe(lost);
  });

  it('draws a limit as one card, not beside the transcript’s own retry card', async () => {
    const error = "You've hit your session limit · resets 6:20pm (Europe/Berlin)";
    await mount(failed(error, reason('PROVIDER_LIMIT', 'USAGE_LIMIT')), [asked, failedWith(error)]);
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0].textContent).toContain('5-hour limit reached');
    expect(page().querySelectorAll('.chat-quota')).toHaveLength(1);
  });

  describe('continuing on another engine (docs/limit-engine-switch-design.md)', () => {
    const error = "You've hit your session limit · resets 6:20pm (Europe/Berlin)";
    const withCodex = (used: number) => ({
      ...RUNNER,
      engines: [...RUNNER.engines, { engine: 'codex', installed: true, auth: 'yes' }],
      planUsage: { codex: { provider: 'codex', primary: { utilization: used, resetsAt: new Date(Date.now() + 3_600_000).toISOString() } } },
    }) as unknown as Runner;
    const limited = (extra: Record<string, unknown> = {}) =>
      failed(error, { ...reason('PROVIDER_LIMIT', 'USAGE_LIMIT'), canSwitchEngine: true, ...extra });
    const codexRow = () =>
      [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((row) => row.textContent?.startsWith('Codex ·')) ?? null;
    const openMenu = async () => {
      await waitFor(() => expect(button('Switch account or model')).not.toBeNull());
      await act(async () => button('Switch account or model')!.click());
      await waitFor(() => expect(document.body.textContent).toContain("Continues from Orbit's record"));
    };
    const dialogButton = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button, [role="dialog"] button')]
        .find((b) => b.textContent === label)!;
    const pickCodex = async () => {
      await openMenu();
      await act(async () => codexRow()!.click());
      await waitFor(() => expect(document.body.textContent).toContain("This session's history will be sent to OpenAI."));
    };

    it('asks once, then sends the failed message again on the engine picked', async () => {
      await mount(limited(), [asked, failedWith(error)], withCodex(29));
      await openMenu();
      expect(codexRow()!.textContent).toContain('71% left');
      await pickCodex();
      expect(vi.mocked(resendSessionRetryMessage)).not.toHaveBeenCalled();
      await act(async () => dialogButton('Continue').click());
      await waitFor(() => expect(vi.mocked(resendSessionRetryMessage)).toHaveBeenCalledTimes(1));
      expect(vi.mocked(resendSessionRetryMessage).mock.calls[0]).toEqual([
        SESSION_PUBLIC, expect.objectContaining({ engine: 'codex', provider: 'codex', switchEngine: true }),
      ]);
      expect(vi.mocked(resumeSession)).not.toHaveBeenCalled();
    });

    it('sends the platform’s continue when the turn had already done work', async () => {
      await mount(limited(), [asked, worked, failedWith(error)], withCodex(29));
      await pickCodex();
      await act(async () => dialogButton('Continue').click());
      await waitFor(() => expect(vi.mocked(resumeSession)).toHaveBeenCalledTimes(1));
      expect(vi.mocked(resumeSession).mock.calls[0].slice(0, 3)).toEqual([
        SESSION_PUBLIC, CONTINUE_MESSAGE, expect.objectContaining({ engine: 'codex', switchEngine: true }),
      ]);
    });

    it('keeps the confirmation open with the server’s reason when the switch is refused', async () => {
      vi.mocked(resendSessionRetryMessage).mockRejectedValue(new Error('Update studio-mac to continue this session on another engine.'));
      await mount(limited(), [asked, failedWith(error)], withCodex(29));
      await pickCodex();
      await act(async () => dialogButton('Continue').click());
      await waitFor(() => expect(document.querySelector('[role="alert"].orbit-confirm-error')?.textContent).toContain('Update studio-mac'));
    });

    it('lists a spent engine without letting it be picked', async () => {
      await mount(limited(), [asked, failedWith(error)], withCodex(100));
      await openMenu();
      expect(codexRow()!.textContent).toContain('Resets');
      expect(codexRow()!.getAttribute('aria-disabled')).toBe('true');
    });

    it('offers nothing where the server does not', async () => {
      await mount(limited({ canSwitchEngine: false }), [asked, failedWith(error)], withCodex(29));
      await waitFor(() => expect(cards()).toHaveLength(1));
      const press = button('Switch account or model');
      if (press) await act(async () => press.click());
      await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
      expect(document.body.textContent).not.toContain("Continues from Orbit's record");
    });

    it('offers nothing beside the card of a session Orbit’s own models stopped', async () => {
      const stopped = ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_USED_UP;
      await mount(
        failed(stopped, {
          ...reason('PROVIDER_LIMIT', 'ORBIT_MODELS_CREDIT_USED_UP'), canSwitchEngine: true, provider: 'orbit-models', engine: 'opencode',
          model: 'deepseek-flash',
        }),
        [asked, event(9, 'error', { message: stopped, code: 'ORBIT_MODELS_CREDIT_USED_UP' })], withCodex(29),
      );
      await waitFor(() => expect(page().textContent).toContain('Your free use is finished'));
      expect(said('Your free use is finished')).toBe(1);
      expect(button('Switch account or model')).toBeNull();
      const chip = page().querySelector<HTMLElement>('.composer-model-chip')!;
      await act(async () => chip.click());
      const provider = () =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup="menu"]')].find((row) => row.textContent?.startsWith('Provider'));
      await waitFor(() => expect(provider()).toBeDefined());
      await act(async () => provider()!.click());
      await waitFor(() => expect(document.querySelectorAll('[role="menu"][data-nested] [role^="menuitem"]').length).toBeGreaterThan(0));
      expect(document.body.textContent).not.toContain("Continues from Orbit's record");
      expect(codexRow()).toBeNull();
    });

    it('leaves no Continue of an earlier Antigravity turn beside that card', async () => {
      const stopped = ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_USED_UP;
      await mount(
        failed(stopped, {
          ...reason('PROVIDER_LIMIT', 'ORBIT_MODELS_CREDIT_USED_UP'), canSwitchEngine: true, provider: 'orbit-models', engine: 'opencode',
          model: 'deepseek-flash',
        }),
        [
          asked,
          event(2, 'system', { noticeKind: 'antigravity-steps-incomplete', notice: 'Antigravity ended this turn with steps still in progress.' }),
          { ...event(3, 'user', { text: 'Go on here.' }), turnId: 't-0002' },
          { ...event(9, 'error', { message: stopped, code: 'ORBIT_MODELS_CREDIT_USED_UP' }), turnId: 't-0002' },
        ],
        withCodex(29),
      );
      await waitFor(() => expect(page().textContent).toContain('Your free use is finished'));
      expect(page().textContent).toContain('Antigravity ended this turn with steps still in progress.');
      expect([...page().querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Continue')).toEqual([]);
    });

    it('draws the switch as a plain line in the conversation', async () => {
      const line = event(3, 'system', {
        noticeKind: 'engine-switched', notice: 'server words', fromEngine: 'claude', toEngine: 'codex', model: 'gpt-x',
      });
      await mount(limited(), [asked, line, failedWith(error)], withCodex(29));
      await waitFor(() => expect(page().textContent).toContain('Continued on Codex (gpt-x). It ran on Claude Code before.'));
      expect(page().querySelector('.chat-notice')).toBeNull();
    });
  });

  it('draws OpenCode’s free usage limit as the limit card, not as This run failed', async () => {
    const error = 'Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.';
    const model = 'opencode/deepseek-v4.1-flash-free';
    await mount(
      failed(error, { ...reason('PROVIDER_LIMIT', 'USAGE_LIMIT'), provider: 'opencode', engine: 'opencode', model }),
      [asked, event(9, 'error', { message: error, code: 'FREE_MODEL_UNAVAILABLE', model })],
    );
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0].textContent).toContain('Usage limit reached');
    expect(cards()[0].textContent).toContain('OpenCode');
    expect(page().textContent).not.toContain('This run failed');
  });

  describe('a refused sign-in', () => {
    const REFUSED =
      'Failed to authenticate: Claude Code is installed on this runner but not signed in — sign in from here, or run `claude auth login` on that machine.';
    const refused = () => failed(REFUSED, { ...reason('AUTH', 'CREDENTIAL_REFUSED'), finishedAt: '2026-12-18T11:21:00Z' });
    const signedInAt = (at: string) => {
      login = { status: 'done', engine: 'claude', account: null, url: null, userCode: null, message: null, at };
    };
    /** No second card for it: neither the transcript's own sign-in card nor the never-started one. */
    const onlyTheFailureCard = () => {
      expect(cards()).toHaveLength(1);
      expect(page().querySelectorAll('.chat-authfix')).toHaveLength(0);
      expect(page().querySelector('[data-run-never-started]')).toBeNull();
      expect(said(REFUSED)).toBe(0);
    };

    it('draws one card, which an older sign-in does not settle', async () => {
      signedInAt('2026-12-18T11:00:00Z');
      await mount(refused(), [asked, failedWith(REFUSED)]);
      await waitFor(() => expect(button('Try again')).not.toBeNull());
      onlyTheFailureCard();
      expect(cards()[0].textContent).toContain('Sign in to Claude Code');
      expect(cards()[0].dataset.signedIn).toBeUndefined();
      expect(button('Open Machines & models')!.dataset.primary).toBe('true');
    });

    it('says it is signed in once it is, and Try again sends the message', async () => {
      signedInAt('2026-12-18T11:25:00Z');
      await mount(refused(), [asked, failedWith(REFUSED)]);
      await waitFor(() => expect(cards()[0]?.dataset.signedIn).toBe('true'));
      onlyTheFailureCard();
      expect(cards()[0].textContent).toContain('Signed in to Claude Code on “studio-mac”');
      expect(cards()[0].textContent).not.toContain('was refused');
      await waitFor(() => expect(button('Try again')?.dataset.primary).toBe('true'));
      await act(async () => button('Try again')!.click());
      await waitFor(() => expect(vi.mocked(resumeSession)).toHaveBeenCalledTimes(1));
      expect(vi.mocked(resumeSession).mock.calls[0][1]).toBe(MESSAGE);
    });

    it('offers Continue when the refused turn had nothing of the reader’s to send again', async () => {
      vi.mocked(getSessionRetryMessage).mockResolvedValue({ text: '', nothingToResend: true });
      signedInAt('2026-12-18T11:25:00Z');
      await mount(refused(), [
        asked, event(2, 'assistant', { text: 'Done.' }), event(3, 'turn_end', { subtype: 'success' }), failedWith(REFUSED),
      ]);
      await waitFor(() => expect(button('Continue')?.dataset.primary).toBe('true'));
      onlyTheFailureCard();
      expect(button('Try again')).toBeNull();
      await act(async () => button('Continue')!.click());
      await waitFor(() => expect(vi.mocked(resumeSession)).toHaveBeenCalledTimes(1));
      expect(vi.mocked(resumeSession).mock.calls[0][1]).toBe(CONTINUE_MESSAGE);
    });

    it('is not settled by a sign-in when the account itself needs attention', async () => {
      const error = 'Credit balance is too low';
      signedInAt('2026-12-18T11:25:00Z');
      await mount(failed(error, reason('AUTH', 'ACCOUNT_ACTION_REQUIRED')), [asked, failedWith(error)]);
      await waitFor(() => expect(button('Try again')).not.toBeNull());
      expect(cards()).toHaveLength(1);
      expect(cards()[0].textContent).toContain('Claude account needs attention');
      expect(cards()[0].dataset.signedIn).toBeUndefined();
    });
  });

  it('opens the DeepSeek key whose account is out of balance, not the list of keys', async () => {
    const KEY_ID = '0195c0de-0000-7000-8000-0000000000b6';
    const error = 'Insufficient Balance (request_id: bcc470f5-7ea2-4d10-8005-ee80cff05115)';
    keys = [{
      id: KEY_ID, slug: 'deepseek-1', label: 'DeepSeek', runtime: 'claude', engines: ['claude', 'opencode'], models: [],
      presetSlug: 'deepseek', baseUrl: 'https://api.deepseek.com/anthropic', hasApiKey: true, enabled: true,
    }];
    await mount(
      failed(error, {
        provider: 'deepseek-1', engine: 'opencode',
        failureReason: { class: 'AUTH', code: 'ACCOUNT_ACTION_REQUIRED', said: error, canRetry: true },
      }),
      [asked, failedWith(error)],
    );
    await waitFor(() => expect(button('View key and balance')?.dataset.primary).toBe('true'));
    expect(cards()).toHaveLength(1);
    expect(said('request_id')).toBe(0);
    await act(async () => button('View key and balance')!.click());
    await waitFor(() => expect(visited).toContain(`/settings/providers/keys/${encodeId(KEY_ID)}`));
  });

  it('opens the prerequisite of a run a project rule stopped before it started', async () => {
    await mount(
      failed('Dependency commits have not landed on project/release.', {
        ...reason('POLICY_GATE', 'DEPENDENCY_BASE_NOT_LANDED', false), taskId: TASK_ID, sourceRef: 'refs/heads/project/release',
      }),
      [],
    );
    await waitFor(() => expect(button('Open the prerequisite')).not.toBeNull());
    expect(cards()).toHaveLength(1);
    expect(cards()[0].textContent).toContain('Waiting for a prerequisite');
    expect(page().querySelector('[data-run-never-started]')).toBeNull();
    await act(async () => button('Open the prerequisite')!.click());
    await waitFor(() => expect(page().querySelector('[data-open-task]')!.textContent).toBe(routeId(PREREQUISITE_ID)));
  });

  it('says This run failed for a class this build does not know', async () => {
    const error = 'Something new.';
    await mount(failed(error, reason('NEWER_CLASS', 'NEWER_CODE')), [asked, failedWith(error)]);
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0].textContent).toContain('This run failed');
  });

  it('keeps an older server’s own quota card, and draws This run failed for a plain error', async () => {
    const limit = "You've hit your session limit · resets 6:20pm (Europe/Berlin)";
    await mount(failed(limit), [asked, failedWith(limit)]);
    await waitFor(() => expect(page().querySelectorAll('.chat-quota')).toHaveLength(1));
    expect(cards()).toHaveLength(0);
    await act(async () => root!.unmount());
    const plain = 'The engine exited unexpectedly.';
    await mount(failed(plain), [asked, failedWith(plain)]);
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0].textContent).toContain('This run failed');
  });
});
