// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import type { ManagedRunnerStatus } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enterAccount, setAccounts, type Account, type AccountRole } from './lib/accounts';
import type { ManagedRunner } from './lib/managedRunner';

/**
 * Managed runners on the web's own routes (docs/managed-runner-design.md, "Server and three client
 * interfaces"), driven by the server state samples every client is rendered from.
 *
 * With the capability missing — a server from before it, its member absent, the switch off, a
 * contract this client does not know, a malformed answer — the default landing, the workspace a
 * person lands in, a self-managed runner's onboarding and the deep links go exactly where they went
 * before, and the managed status is never even read. With it on, an account with nothing to open is
 * shown its managed runner instead of the registration guide, and a managed workspace's console is
 * handed its runner's state (and only a managed runner's console is).
 *
 * Mounted under the real BrowserRouter, so what is checked is the address bar.
 */

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
  // A /sessions/<id> deep link resolves its runner from the session; getSession calls api.ts's own
  // fetch, so it is answered here.
  getSession: vi.fn(),
}));
const { api, ApiError, getSession } = await import('./api');
const apiMock = vi.mocked(api);

vi.mock('./components/AppShell', async () => {
  const { Outlet } = await import('react-router-dom');
  return {
    AppShell: () => <Outlet />,
    DocView: ({ children }: { children: ReactNode }) => children,
    FlushView: ({ children }: { children: ReactNode }) => children,
    BareView: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('./components/RunnerRegisterGuide', () => ({ RunnerRegisterGuide: () => <p>register a machine</p> }));
vi.mock('./components/settings/MachineSettingsPage', () => ({ MachineSettingsPage: () => <p>a machine’s page</p> }));
vi.mock('./components/settings', async () => {
  const { Outlet } = await import('react-router-dom');
  return { SettingsLayout: () => <Outlet /> };
});
// The console's own view, reduced to what WorkspaceConsole hands it: whose runner, and what managed state.
vi.mock('./components/WorkspaceView', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./components/WorkspaceView')>()),
  WorkspaceView: ({ runner, managed }: { runner: { name: string }; managed?: ManagedRunner | null }) => (
    <p data-testid="console">
      {runner.name}|{managed?.display.kind ?? 'no managed state'}
    </p>
  ),
}));

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../shared/src/managed-runner-states.fixture.json'), 'utf8'),
) as {
  ids: { runner: string; workspace: string };
  capabilities: { name: string; httpStatus: number; body: unknown; offered: boolean }[];
  states: { name: string; status: ManagedRunnerStatus }[];
};
const state = (name: string) => fixture.states.find((c) => c.name === name)!.status;
const capability = (name: string) => fixture.capabilities.find((c) => c.name === name)!;

// A managed runner and an ordinary workspace on it (public ids).
const MANAGED_RUNNER = state('sleeping').runnerId!;
const MANAGED_WORKSPACE = '33zx0JhRhJo8rd25d3qAT';
const MAC = '33zx0JhRhJo8rd25d3qAM';
const HPC = '33zx0JhRhJo8rd25d3qAN';
const MAC_WORKSPACE = '33zx0JhRhJo8rd25d3qAP';
const SESSION = '33zx0JhRhJo8rd25d3qAQ';

const runner = (id: string, name: string, online: boolean) => ({ id, name, online, activeSessions: 0, maxConcurrent: 2 });
const workspace = (id: string, runnerId: string, createdAt: string, position: number | null = null) => ({
  id,
  name: id === MANAGED_WORKSPACE ? 'Default' : 'orbit',
  runnerId,
  createdAt,
  position,
});

interface Server {
  priorSession?: "open" | "completed";
  /** The session lists cannot be read: they answer 500. */
  sessionsError?: boolean;
  /** GET /api/free-model-trial's answer; day one on Orbit Cloud by default. */
  trial?: { eligible: boolean; reason: string | null };
  /** The trial read itself fails with a 500. */
  trialError?: boolean;
  /** The next POST /managed-runner/wake is refused with a 409, once. */
  wakeError?: boolean;
  capabilities: { httpStatus: number; body: unknown };
  status?: ManagedRunnerStatus | 'error';
  runners: unknown[];
  workspaces: unknown[];
}
let server: Server;

let container: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('orbit_token', 'access-token');
  apiMock.mockImplementation((async (path: string, options?: { method?: string }) => {
    if (path === '/auth/capabilities') {
      const { httpStatus, body } = server.capabilities;
      if (httpStatus !== 200) throw new ApiError('Not Found', httpStatus);
      return body;
    }
    if (path === '/managed-runner' && !options?.method) {
      if (!server.status || server.status === 'error') throw new ApiError('Internal Server Error', 500);
      return server.status;
    }
    if (path === '/managed-runner/wake' && options?.method === 'POST') {
      if (server.wakeError) {
        server.wakeError = false;
        throw new ApiError('A SLEEPING managed runner cannot be woken.', 409);
      }
      // The demand is recorded: the desired state goes to RUNNING, and a drain is called off.
      const status = server.status as ManagedRunnerStatus;
      server.status = { ...status, managementState: status.managementState === 'DRAINING' ? 'READY' : status.managementState, desiredState: 'RUNNING', usable: true };
      return server.status;
    }
    if (path === '/managed-runner/ensure') return state('preparing: requested');
    if (path === '/runners') return server.runners;
    // What the server answers a sign-in asked of a runner that is not connected (runners.service.ts startLogin).
    if (path === `/runners/${MANAGED_RUNNER}/login` && options?.method === 'POST') {
      throw new ApiError('Runner is offline — it can only sign in while connected', 400);
    }
    if (path === '/workspaces' && options?.method === 'POST') {
      const made = workspace(MANAGED_WORKSPACE, MANAGED_RUNNER, '2026-10-09T00:00:00Z');
      server.workspaces.push(made);
      return made;
    }
    if (path === '/workspaces') return [...server.workspaces];
    if (path === '/users/me') return { id: 'user-1', name: 'Mia Chen', email: 'mia@example.com', preferences: {} };
    if (path.startsWith('/free-model-trial')) {
      if (server.trialError) throw new ApiError('Internal Server Error', 500);
      return {
        ...(server.trial ?? { eligible: false, reason: 'MANAGED_RUNNER' }),
        consented: false,
        models: [{ id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash', dataPolicy: 'NONE', isDefault: true }],
        defaultModel: 'opencode/deepseek-v4.1-flash-free',
      };
    }
    if (path.startsWith('/sessions?view=')) {
      if (server.sessionsError) throw new ApiError('Internal Server Error', 500);
      return path.includes(`view=${server.priorSession}&`) ? [{ id: SESSION }] : [];
    }
    throw new Error(`unexpected ${path}`);
  }) as typeof api);
  vi.mocked(getSession).mockImplementation((async (id: string) => {
    if (id === SESSION) return { id: SESSION, assignedRunnerId: MAC, workspace: { id: MAC_WORKSPACE } };
    throw new ApiError('Not Found', 404);
  }) as unknown as typeof getSession);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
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
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    root = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  apiMock.mockReset();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function visit(path: string): Promise<void> {
  window.history.replaceState(null, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const { App } = await import('./App');
const addressBar = () => window.location.pathname + window.location.search;
const asked = (path: string) => apiMock.mock.calls.some(([called]) => called === path);
const buttonNamed = (label: string) => [...container.querySelectorAll('button')].find(button => button.textContent === label);
const consoleShows = () => container.querySelector('[data-testid="console"]')?.textContent ?? null;

/** Where an account lands, for each runner/workspace shape the default landing knows. */
const LANDINGS = [
  { label: 'no runner and no workspace: the registration guide', runners: [], workspaces: [], lands: '/runners/register', shows: 'register a machine' },
  // Board rule 11: nothing to open, so the first machine that can start something.
  { label: 'one machine online, no workspace: its new session page', runners: [runner(MAC, 'Mac', true)], workspaces: [], lands: `/runners/${MAC}/new`, shows: 'Mac|no managed state' },
  {
    label: 'several machines, no workspace: the first online one’s new session page',
    runners: [runner(HPC, 'HPC', false), runner(MAC, 'Mac', true)],
    workspaces: [],
    lands: `/runners/${MAC}/new`,
    shows: 'Mac|no managed state',
  },
  {
    label: 'one machine offline, no workspace: its Settings page',
    runners: [runner(MAC, 'Mac', false)],
    workspaces: [],
    lands: `/settings/machines/${MAC}`,
    shows: 'a machine’s page',
  },
  {
    label: 'every machine offline, no workspace: the first one’s Settings page',
    runners: [runner(MAC, 'Mac', false), runner(HPC, 'HPC', false)],
    workspaces: [],
    lands: `/settings/machines/${MAC}`,
    shows: 'a machine’s page',
  },
  {
    label: 'a workspace: its console',
    runners: [runner(MAC, 'Mac', false)],
    workspaces: [workspace(MAC_WORKSPACE, MAC, '2026-09-01T00:00:00Z', 0)],
    lands: `/workspaces/${MAC_WORKSPACE}`,
    shows: 'Mac|no managed state',
  },
];

describe('without the capability, every landing and deep link is what it was', () => {
  const missing = fixture.capabilities.filter(({ offered }) => !offered);

  it('the fixture holds every way the capability can be missing', () => {
    expect(missing.map(({ name }) => name)).toEqual([
      'a server from before the feature',
      'no managedRunners member',
      'switched off',
      'a contract this client does not know',
      'malformed',
    ]);
  });

  for (const cap of missing) {
    for (const landing of LANDINGS) {
      it(`${cap.name} — ${landing.label}`, async () => {
        server = { capabilities: cap, status: state('sleeping'), runners: landing.runners, workspaces: landing.workspaces };
        await visit('/');
        expect(addressBar()).toBe(landing.lands);
        expect(container.textContent).toContain(landing.shows);
        expect(asked('/managed-runner')).toBe(false);
        expect(container.querySelector('.managed-runner-notice')).toBeNull();
      });
    }

    it(`${cap.name} — deep links open their console and nothing managed`, async () => {
      server = {
        capabilities: cap,
        status: state('sleeping'),
        runners: [runner(MAC, 'Mac', true), runner(MANAGED_RUNNER, 'Managed runner', false)],
        workspaces: [workspace(MAC_WORKSPACE, MAC, '2026-09-01T00:00:00Z', 0), workspace(MANAGED_WORKSPACE, MANAGED_RUNNER, '2026-10-09T00:00:00Z')],
      };
      await visit(`/sessions/${SESSION}`);
      expect(addressBar()).toBe(`/sessions/${SESSION}`);
      expect(consoleShows()).toBe('Mac|no managed state');

      await act(async () => root!.unmount());
      root = null;
      container.remove();
      await visit(`/workspaces/${MANAGED_WORKSPACE}`);
      expect(addressBar()).toBe(`/workspaces/${MANAGED_WORKSPACE}`);
      expect(consoleShows()).toBe('Managed runner|no managed state');
      expect(asked('/managed-runner')).toBe(false);
    });
  }
});


describe('a team with no workspace', () => {
  const inTeam = (role: AccountRole) => {
    const team: Account = { id: 'acme-id', kind: 'TEAM', name: 'Acme', slug: 'acme', role, memberCount: 2, waitingCount: 0 };
    setAccounts([team]);
    enterAccount(team);
  };
  afterEach(() => {
    setAccounts(null);
    enterAccount(null);
  });

  it('opens on Get started for who can finish it, and its Set up goes on to the step that is next', async () => {
    inTeam('ADMIN');
    server = { capabilities: capability('switched off'), runners: [runner(MAC, 'Mac', true)], workspaces: [] };
    await visit('/');
    expect(addressBar()).toBe('/get-started');
    await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Set up')!.click());
    await vi.waitFor(() => expect(addressBar()).toBe(`/runners/${MAC}/new`));
  });

  it('opens on what is shared for a member, never on registering a machine', async () => {
    inTeam('MEMBER');
    server = { capabilities: capability('switched off'), runners: [], workspaces: [] };
    for (const address of ['/', '/get-started']) {
      await visit(address);
      expect(addressBar()).toBe('/welcome');
    }
  });

  it('opens its first workspace once there is one', async () => {
    inTeam('OWNER');
    server = { capabilities: capability('switched off'), runners: [runner(MAC, 'Mac', true)], workspaces: [workspace(MAC_WORKSPACE, MAC, '2026-09-01T00:00:00Z', 0)] };
    await visit('/');
    expect(addressBar()).toBe(`/workspaces/${MAC_WORKSPACE}`);
  });
});

describe('with the capability switched on', () => {
  const on = capability('switched on');

  it('an account with nothing to open is offered Set up, with the registration guide a link away', async () => {
    server = { capabilities: on, status: state('no mapping, offered'), runners: [], workspaces: [] };
    await visit('/');
    expect(addressBar()).toBe('/');
    expect(container.querySelector('.managed-runner-notice-title')?.textContent).toBe('Set up a managed runner');
    const register = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Register your own machine');
    expect(register?.getAttribute('href')).toBe('/runners/register');

    const setUp = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Set up')!;
    await act(async () => setUp.click());
    expect(apiMock.mock.calls.some(([path, options]) => path === '/managed-runner/ensure' && (options as { method?: string })?.method === 'POST')).toBe(true);
    await vi.waitFor(() => expect(container.querySelector('.managed-runner-notice-title')?.textContent).toBe('Preparing your managed runner'));
  });

  it('an account the server gives none to is told why, and keeps the registration guide', async () => {
    server = { capabilities: on, status: state('no mapping, account not eligible'), runners: [], workspaces: [] };
    await visit('/');
    expect(container.querySelector('.managed-runner-notice-detail')?.textContent).toBe(
      state('no mapping, account not eligible').reason!.message,
    );
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Set up')).toBe(false);
    expect([...container.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/runners/register')).toBe(true);
  });

  it('a status that cannot be read is no managed UI: the landing goes where it always went', async () => {
    server = { capabilities: on, status: 'error', runners: [], workspaces: [] };
    await visit('/');
    // One retry of the read, then the landing it always had: a wait with an end, never a spinner.
    await vi.waitFor(() => expect(addressBar()).toBe('/runners/register'), { timeout: 5_000 });
  });

  it('lands in the sleeping managed workspace, not in registration, and hands its console the state', async () => {
    server = {
      capabilities: on,
      status: state('sleeping'),
      runners: [runner(MANAGED_RUNNER, 'Managed runner', false)],
      workspaces: [workspace(MANAGED_WORKSPACE, MANAGED_RUNNER, '2026-10-09T00:00:00Z')],
    };
    await visit('/');
    expect(addressBar()).toBe(`/workspaces/${MANAGED_WORKSPACE}`);
    await vi.waitFor(() => expect(consoleShows()).toBe('Managed runner|sleeping'));
    expect(container.textContent).not.toContain('register a machine');
  });

  for (const name of ['preparing: starting', 'sleeping', 'waking: starting again']) {
    it(`lands on the managed setup card while ${name}`, async () => {
      server = { capabilities: on, status: state(name), runners: [runner(MANAGED_RUNNER, 'Managed runner', false)], workspaces: [] };
      await visit('/');
      await vi.waitFor(() => expect(addressBar()).toBe(`/runners/${MANAGED_RUNNER}/new`));
      await vi.waitFor(() => expect(consoleShows()).toContain('Managed runner|'));
    });
  }

  it('keeps the workspace a person already had first, and hands no managed state to a self-managed console', async () => {
    server = {
      capabilities: on,
      status: state('failed: retryable'),
      runners: [runner(MAC, 'Mac', true), runner(MANAGED_RUNNER, 'Managed runner', false)],
      workspaces: [workspace(MAC_WORKSPACE, MAC, '2026-09-01T00:00:00Z', 0), workspace(MANAGED_WORKSPACE, MANAGED_RUNNER, '2026-10-09T00:00:00Z')],
    };
    await visit('/');
    expect(addressBar()).toBe(`/workspaces/${MAC_WORKSPACE}`);
    expect(consoleShows()).toBe('Mac|no managed state');
  });

  it('a deep link into the managed workspace opens it with its state; one into a session elsewhere is untouched', async () => {
    server = {
      capabilities: on,
      status: state('waking: starting again'),
      runners: [runner(MAC, 'Mac', true), runner(MANAGED_RUNNER, 'Managed runner', false)],
      workspaces: [workspace(MAC_WORKSPACE, MAC, '2026-09-01T00:00:00Z', 0), workspace(MANAGED_WORKSPACE, MANAGED_RUNNER, '2026-10-09T00:00:00Z')],
    };
    await visit(`/workspaces/${MANAGED_WORKSPACE}`);
    expect(addressBar()).toBe(`/workspaces/${MANAGED_WORKSPACE}`);
    await vi.waitFor(() => expect(consoleShows()).toBe('Managed runner|waking'));

    await act(async () => root!.unmount());
    root = null;
    container.remove();
    await visit(`/sessions/${SESSION}`);
    expect(addressBar()).toBe(`/sessions/${SESSION}`);
    expect(consoleShows()).toBe('Mac|no managed state');
  });
});

describe('first run in the guide (board 05)', () => {
  const setupPath = `/runners/${MANAGED_RUNNER}/new`;
  beforeEach(() => {
    server = {
      capabilities: { httpStatus: 200, body: { ...capability('switched on').body as object, helpAsk: { enabled: true } } },
      status: state('preparing: starting'),
      runners: [runner(MANAGED_RUNNER, 'Managed runner', false)],
      workspaces: [],
    };
  });

  it('opens /guide for a new account and Skip setup opens its existing card', async () => {
    await visit('/');
    expect(addressBar()).toBe('/guide');
    expect(container.textContent).toContain('Getting started');
    await act(async () => container.querySelector<HTMLAnchorElement>('a[href="/"]')!.click());
    expect(addressBar()).toBe(setupPath);
  });

  it('an open session does not keep the guide out: /guide all the same', async () => {
    server.priorSession = 'open';
    await visit('/');
    expect(addressBar()).toBe('/guide');
    expect(container.textContent).toContain('Getting started');
  });

  it('deleted last workspace: earlier sessions land on /guide all the same', async () => {
    server.priorSession = 'completed';
    await visit('/');
    expect(addressBar()).toBe('/guide');
  });

  it('a failed session read does not matter: /guide, and the session lists are never asked', async () => {
    server.sessionsError = true;
    await visit('/');
    expect(addressBar()).toBe('/guide');
    expect(asked('/sessions?view=open&limit=1')).toBe(false);
    expect(asked('/sessions?view=completed&limit=1')).toBe(false);
  });

  it('a returning account with a model already connected starts at the workspace step', async () => {
    server.priorSession = 'completed';
    server.trial = { eligible: false, reason: 'ENGINE_SIGNED_IN' };
    await visit('/');
    expect(addressBar()).toBe('/guide');
    expect(container.querySelector('[data-step="model"]')).toBeNull();
    expect(container.querySelector('li[aria-current="step"]')?.textContent).toBe('2 · A workspace');
  });

  it('Skip setup opens the ordinary setup card for a returning account too, and does not loop back', async () => {
    server.priorSession = 'completed';
    await visit('/');
    expect(addressBar()).toBe('/guide');
    await act(async () => container.querySelector<HTMLAnchorElement>('a[href="/"]')!.click());
    expect(addressBar()).toBe(setupPath);
    // The ordinary card is where they stay: a beat later the address has not moved back to /guide.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(addressBar()).toBe(setupPath);
  });

  it('config-only workspace keeps the prior landing even with no sessions', async () => {
    server.workspaces = [{ id: MAC_WORKSPACE, runnerId: null }];
    await visit('/');
    expect(addressBar()).toBe(setupPath);
  });

  it('an openable workspace in the list opens, not the guide', async () => {
    server.workspaces = [workspace(MAC_WORKSPACE, MANAGED_RUNNER, '2026-10-09T00:00:00Z')];
    await visit('/');
    expect(addressBar()).toBe(`/workspaces/${MAC_WORKSPACE}`);
  });

  it.each(['/', '/guide'])('no DeepSeek key: %s opens the prior setup card', async path => {
    server.capabilities.body = { ...capability('switched on').body as object, helpAsk: { enabled: false } };
    await visit(path);
    expect(addressBar()).toBe(setupPath);
  });

  it('managed runners off: opens registration', async () => {
    server.capabilities.body = { ...capability('switched off').body as object, helpAsk: { enabled: true } };
    server.runners = [];
    await visit('/');
    expect(addressBar()).toBe('/runners/register');
  });

  it('failed Orbit Cloud shows Retry and withholds workspace creation', async () => {
    server.status = state('failed: retryable');
    localStorage.setItem('orbit.firstRun.modelStep.user-1', 'skipped');
    await visit('/guide');
    expect(container.querySelector('.managed-runner-notice')?.textContent).toContain('Retry');
    expect(container.querySelector('.msc')).toBeNull();
  });

  it('only Create workspace writes, opens the workspace, and ends first run on subsequent visits', async () => {
    await visit('/');
    await act(async () => buttonNamed('Skip for now')!.click());
    const folder = container.querySelector<HTMLInputElement>('[data-field="folder"] input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(folder, 'weather-site');
      folder.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const writes = () => apiMock.mock.calls.filter(([, options]) => options?.method && options.method !== 'GET');
    expect(writes()).toEqual([]);
    const create = [...container.querySelectorAll('button')].find(button => button.textContent === 'Create workspace')!;
    expect(create.disabled).toBe(false);
    await act(async () => create.click());
    expect(writes()).toEqual([['/workspaces', expect.objectContaining({
      method: 'POST', body: expect.objectContaining({ name: 'weather-site', runnerId: MANAGED_RUNNER }),
    })]]);
    await vi.waitFor(() => expect(addressBar()).toBe(`/workspaces/${MANAGED_WORKSPACE}`));
    await act(async () => root!.unmount());
    container.remove();
    await visit('/');
    expect(addressBar()).toBe(`/workspaces/${MANAGED_WORKSPACE}`);
  });
});

describe('first run, step 1: a model (board 05 parts 1, 2 and 4)', () => {
  const KEY = 'orbit.firstRun.modelStep.user-1';
  beforeEach(() => {
    server = {
      capabilities: { httpStatus: 200, body: { ...capability('switched on').body as object, helpAsk: { enabled: true } } },
      status: state('preparing: starting'),
      runners: [runner(MANAGED_RUNNER, 'Managed runner', false)],
      workspaces: [],
    };
  });
  const step = () => container.querySelector<HTMLElement>('[data-step="model"]');
  const writes = () => apiMock.mock.calls.filter(([, options]) => options?.method && options.method !== 'GET');

  it('day one: Connect a model inline, a key only before Orbit Cloud reports, free models coming, and Skip for now', async () => {
    await visit('/guide');
    expect(asked(`/free-model-trial?runnerId=${MANAGED_RUNNER}`)).toBe(true);
    const text = step()!.textContent!;
    expect(text).toContain('A model to think with');
    expect(text).toContain('Orbit Cloud is starting. Sign-ins for the engines it has appear here once it reports them.');
    // The heading stays above the starting line, as the board draws it.
    expect(text).toContain('Sign in on this machine');
    expect(text).toContain('Add an API key');
    expect(step()!.querySelector('a[href="/settings/providers/new"]')?.textContent).toBe('Add key');
    expect(text).toContain('Free models are coming to Orbit Cloud.');
    expect(buttonNamed('Skip for now')).toBeTruthy();
    expect(buttonNamed('Use a free model for now')).toBeUndefined();
    expect(container.querySelector('.msc')).toBeNull();
  });

  it('offers sign-ins for the engines Orbit Cloud has reported', async () => {
    server.runners = [{ ...runner(MANAGED_RUNNER, 'Managed runner', true),
      engines: [{ engine: 'claude', installed: true, auth: 'no' }, { engine: 'codex', installed: true, auth: 'no' }, { engine: 'kimi', installed: false }] }];
    await visit('/guide');
    const text = step()!.textContent!;
    expect(text).toContain('Sign in on this machine');
    expect(text).toContain('Claude Code');
    expect(text).toContain('Codex');
    expect(text).not.toContain('Kimi Code');
    expect(text).not.toContain('Orbit Cloud is starting.');
  });

  it('while Orbit Cloud is starting the line says so, not Needs a model', async () => {
    await visit('/guide');
    const line = container.querySelector('.first-run-cloud')!;
    expect(line.querySelector('[role="status"]')!.textContent).toBe('Preparing');
    expect(line.querySelector('[data-attention]')).toBeNull();
  });

  it('up but no model connected: Needs a model, in the attention tone', async () => {
    server.status = state('available');
    server.runners = [{ ...runner(MANAGED_RUNNER, 'Managed runner', true),
      engines: [{ engine: 'claude', installed: true, auth: 'no' }] }];
    await visit('/guide');
    const status = container.querySelector('.first-run-cloud [role="status"]')!;
    expect(status.textContent).toBe('Needs a model');
    expect(status.getAttribute('data-attention')).toBe('true');
  });

  const wakePosts = () => apiMock.mock.calls.filter(([path, options]) =>
    path === '/managed-runner/wake' && (options as { method?: string })?.method === 'POST');
  const cloudLine = () => container.querySelector('.first-run-cloud')!.textContent!;

  it('asleep waiting for a sign-in: the page asks Orbit Cloud to wake, and the line says so', async () => {
    server.status = state('sleeping: waiting for a login');
    await visit('/guide');
    expect(wakePosts().length).toBe(1);
    const status = container.querySelector('.first-run-cloud [role="status"]')!;
    expect(status.textContent).toContain('Needs a model');
    expect(status.textContent).toContain('Waking up to sign in');
  });

  it('going to sleep waiting for a sign-in: the same wake, which calls the drain off', async () => {
    server.status = {
      ...state('stopping: draining for sleep'),
      reason: { code: 'MODEL_UNAVAILABLE', message: 'No runtime is signed in.', retryable: true },
    };
    await visit('/guide');
    expect(wakePosts().length).toBe(1);
    expect(container.querySelector('.first-run-cloud [role="status"]')!.textContent).toContain('Needs a model');
  });

  it('asleep with no wake the server would perform: Needs a model, and no wake is asked', async () => {
    server.status = state('asleep, its account disabled');
    await visit('/guide');
    expect(apiMock.mock.calls.some(([path]) => path === '/managed-runner/wake')).toBe(false);
    expect(container.querySelector('.first-run-cloud [role="status"]')!.textContent).toBe('Needs a model · Asleep');
    expect(buttonNamed('Wake machine')).toBeUndefined();
  });

  it('the wake refused: the line says Asleep, and Wake machine asks again', async () => {
    server.status = state('sleeping: waiting for a login');
    server.wakeError = true;
    await visit('/guide');
    await vi.waitFor(() => expect(cloudLine()).toContain('Needs a model · Asleep'));
    expect(wakePosts().length).toBe(1);
    await act(async () => buttonNamed('Wake machine')!.click());
    expect(wakePosts().length).toBe(2);
    await vi.waitFor(() => expect(cloudLine()).toContain('Waking up to sign in'));
  });

  it('asleep again with the tab open: no second wake is sent, and the line offers Wake machine', { timeout: 15000 }, async () => {
    server.status = state('sleeping: waiting for a login');
    await visit('/guide');
    await vi.waitFor(() => expect(cloudLine()).toContain('Waking up to sign in'));
    expect(wakePosts().length).toBe(1);
    // The machine goes back to sleep: the next status read says so.
    server.status = state('sleeping: waiting for a login');
    await vi.waitFor(() => expect(cloudLine()).toContain('Needs a model · Asleep'), { timeout: 9000 });
    expect(wakePosts().length).toBe(1);
    expect(buttonNamed('Wake machine')).toBeTruthy();
  });

  it('a model already connected: no wake is asked, and the line keeps the runner’s words', async () => {
    server.status = state('sleeping: waiting for a login');
    server.trial = { eligible: false, reason: 'MODEL_KEY' };
    await visit('/guide');
    expect(apiMock.mock.calls.some(([path]) => path === '/managed-runner/wake')).toBe(false);
    expect(container.querySelector('.first-run-cloud [role="status"]')!.textContent).toBe('Asleep');
  });

  it('not responding keeps the runner’s own words, not Needs a model', async () => {
    server.status = state('unresponsive: ready with a stale heartbeat');
    await visit('/guide');
    expect(container.querySelector('.first-run-cloud [role="status"]')!.textContent).toBe('Not responding');
  });

  it('the trial read failing is not Needs a model: the line keeps the runner’s words', async () => {
    server.status = state('available');
    server.trialError = true;
    server.runners = [{ ...runner(MANAGED_RUNNER, 'Managed runner', true),
      engines: [{ engine: 'claude', installed: true, auth: 'no' }] }];
    await visit('/guide');
    expect(container.querySelector('.first-run-cloud [role="status"]')!.textContent).toBe('Ready');
  });

  it('Sign in pressed before Orbit Cloud is connected shows the server’s sentence; the wake is already asked for', async () => {
    // The engines it reported before it slept are still offered; the press itself wakes nothing.
    server.status = state('sleeping: waiting for a login');
    server.runners = [{ ...runner(MANAGED_RUNNER, 'Managed runner', false),
      engines: [{ engine: 'claude', installed: true, auth: 'no' }] }];
    await visit('/guide');
    await act(async () => buttonNamed('Sign in')!.click());
    await vi.waitFor(() =>
      expect(container.textContent).toContain('Runner is offline — it can only sign in while connected'));
    expect(apiMock.mock.calls.some(([path, options]) =>
      path === '/managed-runner/wake' && (options as { method?: string })?.method === 'POST')).toBe(true);
  });

  it.each(['ENGINE_SIGNED_IN', 'MODEL_KEY', 'ACCOUNT_POOL'])('done by the trial read (%s): starts at step 2', async reason => {
    server.trial = { eligible: false, reason };
    await visit('/guide');
    expect(step()).toBeNull();
    expect(container.querySelector('[data-step="model-done"]')?.textContent).toContain('Connected');
    expect(container.querySelector('li[aria-current="step"]')?.textContent).toBe('2 · A workspace');
    expect(container.querySelector('.msc')).not.toBeNull();
  });

  it.each(['MANAGED_RUNNER', 'OPENCODE_NOT_INSTALLED'])('not done for any other answer (%s)', async reason => {
    server.trial = { eligible: false, reason };
    await visit('/guide');
    expect(step()).not.toBeNull();
    expect(container.querySelector('.msc')).toBeNull();
  });

  it('eligible: Use a free model for now, with the default model and its policy line, replaces Skip for now', async () => {
    server.trial = { eligible: true, reason: null };
    await visit('/guide');
    const text = step()!.textContent!;
    expect(text).toContain('Start on a free one: DeepSeek V4.1 Flash, through OpenCode.');
    expect(text).toContain("Your messages and code go to OpenCode and DeepSeek. They keep nothing and don't train on it.");
    expect(buttonNamed('Use a free model for now')).toBeTruthy();
    expect(buttonNamed('Skip for now')).toBeUndefined();
    expect(text).not.toContain('Free models are coming');
  });

  it('Skip for now: step 2 with nothing sent to the server, kept in this browser, gone once its state is cleared', async () => {
    await visit('/guide');
    await act(async () => buttonNamed('Skip for now')!.click());
    expect(writes()).toEqual([]);
    expect(localStorage.getItem(KEY)).toBe('skipped');
    expect(container.querySelector('[data-step="model-done"]')?.textContent).toContain('Skipped');
    expect(container.textContent).toContain('Your workspace will ask for a model before its first task.');
    expect(container.querySelector('.msc')).not.toBeNull();

    await act(async () => root!.unmount());
    container.remove();
    await visit('/guide');
    expect(step()).toBeNull();
    expect(container.querySelector('.msc')).not.toBeNull();

    await act(async () => root!.unmount());
    container.remove();
    localStorage.clear();
    localStorage.setItem('orbit_token', 'access-token');
    await visit('/guide');
    expect(step()).not.toBeNull();
    expect(container.querySelector('.msc')).toBeNull();
  });

  it('Use a free model for now: step 2 with nothing sent, kept in this browser, gone once its state is cleared', async () => {
    server.trial = { eligible: true, reason: null };
    await visit('/guide');
    await act(async () => buttonNamed('Use a free model for now')!.click());
    expect(writes()).toEqual([]);
    expect(localStorage.getItem(KEY)).toBe('free');
    expect(container.querySelector('[data-step="model-done"]')?.textContent).toContain('Free model for now');
    expect(container.textContent).toContain('first message will start on DeepSeek V4.1 Flash');

    await act(async () => root!.unmount());
    container.remove();
    await visit('/guide');
    expect(step()).toBeNull();

    await act(async () => root!.unmount());
    container.remove();
    localStorage.clear();
    localStorage.setItem('orbit_token', 'access-token');
    await visit('/guide');
    expect(step()).not.toBeNull();
  });

  it("another account's choice in this browser is not this one's", async () => {
    localStorage.setItem('orbit.firstRun.modelStep.someone-else', 'skipped');
    await visit('/guide');
    expect(step()).not.toBeNull();
  });
});
