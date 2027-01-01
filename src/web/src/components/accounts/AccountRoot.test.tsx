// @vitest-environment jsdom
import { act } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { Link, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../../lib/accounts';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  getToken: () => token,
  tokenUserId: () => (token ? 'u1' : null),
}));
let token: string | null = 'signed-in';
const { api } = await import('../../api');
const accountsLib = await import('../../lib/accounts');
const { AccountRoot } = await import('./AccountRoot');
const { SwitcherMenu } = await import('../../test/teamAccount');
const { PageAccountChip } = await import('./AccountMark');
const { SameOriginLink } = await import('../SameOriginLink');
const { ControlPlaneProvider } = await import('../../lib/useControlPlane');

const own: Account = { id: 'own', kind: 'PERSONAL', name: 'Hailong', slug: 'own', role: 'OWNER', memberCount: 1, waitingCount: 0 };
const acme: Account = { id: 'acme-id', kind: 'TEAM', name: 'Acme', slug: 'acme', role: 'ADMIN', memberCount: 6, waitingCount: 3 };
const lab: Account = { id: 'lab-id', kind: 'TEAM', name: 'Lab', slug: 'lab', role: 'MEMBER', memberCount: 3, waitingCount: 0 };

let accounts: Account[] = [];
/** Which account can read which item. */
let items: Record<string, string> = {};
let asked: Array<{ path: string; account?: string }> = [];
let root: Root | null = null;
let host: HTMLDivElement;

function Page() {
  const { pathname } = useLocation();
  return (
    <>
      <SwitcherMenu />
      <PageAccountChip />
      <p data-page>{pathname}</p>
      <Link to="/tasks/inside">inside</Link>
      <SameOriginLink href="/a/acme/tasks/t1">written, Acme</SameOriginLink>
      <SameOriginLink href="/sessions/s1">written, no account</SameOriginLink>
    </>
  );
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

async function open(address: string, state: unknown = null) {
  window.history.replaceState(state, '', address);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(<AccountRoot>{() => <Page />}</AccountRoot>));
  await settle();
}

const row = () => host.querySelector<HTMLButtonElement>('[data-switcher]')!;
const page = () => host.querySelector('[data-page]')?.textContent;
const press = async (element: Element) => {
  await act(async () => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
  await settle();
};
const named = (text: string) => [...host.querySelectorAll('a')].find((link) => link.textContent === text)!;
const menuRows = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  token = 'signed-in';
  accounts = [own, acme, lab];
  items = {};
  asked = [];
  localStorage.clear();
  vi.mocked(api).mockImplementation((async (path: string, options?: { headers?: Record<string, string> }) => {
    asked.push({ path, account: options?.headers?.['x-orbit-account'] ?? accountsLib.accountHeaders()['x-orbit-account'] });
    if (path === '/accounts') return accounts;
    if (path === '/users/me') return { id: 'own', name: 'Hailong', email: 'h@example.com', avatarUpdatedAt: null };
    if (items[path] && items[path] === options?.headers?.['x-orbit-account']) return { id: 'x' };
    throw new Error('404');
  }) as never);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-boot');
  accountsLib.setAccounts(null);
  accountsLib.enterAccount(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the account in the address', () => {
  it("opens a team's address in that team, with the page's own path inside it", async () => {
    await open('/a/acme/tasks/t1');
    expect(row().textContent).toBe('Acme');
    expect(page()).toBe('/tasks/t1');
    expect(named('inside').getAttribute('href')).toBe('/a/acme/tasks/inside');
    expect(accountsLib.accountHeaders()).toEqual({ 'x-orbit-account': 'acme-id' });
  });

  it('says so when the address names a team this person is not in', async () => {
    await open('/a/other/tasks/t1');
    expect(host.textContent).toContain('You are not in this team');
    expect(host.querySelector('[data-switcher]')).toBeNull();
  });

  it('opens the account used last on this device at the bare address, and signs nobody into a team by itself', async () => {
    localStorage.setItem('orbit_last_account:u1', 'lab-id');
    await open('/');
    expect(window.location.pathname).toBe('/a/lab');
    expect(row().textContent).toContain('Lab');
  });

  it('finds the account an unmarked link belongs to, switches first, and says so', async () => {
    items['/sessions/s1'] = 'acme-id';
    await open('/sessions/s1');
    expect(window.location.pathname).toBe('/a/acme/sessions/s1');
    expect(page()).toBe('/sessions/s1');
    expect(accountsLib.currentAccount()?.name).toBe('Acme');
  });

  it('leaves a page of the own account alone when it is loaded again', async () => {
    items['/sessions/s1'] = 'own';
    await open('/sessions/s1', { idx: 3 });
    expect(page()).toBe('/sessions/s1');
    expect(asked.filter(({ path }) => path === '/sessions/s1')).toEqual([]);
  });

  it('keeps the splash progress bar visible and stepped past 8% while finding which account holds a workspace link', async () => {
    let releaseAccounts!: (value: Account[]) => void;
    vi.mocked(api).mockImplementation(((path: string, options?: { headers?: Record<string, string> }) => {
      if (path === '/accounts') return new Promise<Account[]>((resolve) => { releaseAccounts = resolve; });
      if (path === '/workspaces/w1' && options?.headers?.['x-orbit-account'] === 'acme-id') return Promise.resolve({ id: 'w1' });
      return Promise.reject(new Error('404'));
    }) as never);

    const splash = document.body.appendChild(document.createElement('div'));
    splash.id = 'boot';
    splash.innerHTML = '<div id="boot-fill" style="width: 8%"></div>';
    window.history.replaceState(null, '', '/workspaces/w1');
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<AccountRoot>{() => <Page />}</AccountRoot>));

    expect(document.documentElement.getAttribute('data-boot')).toBe('app');
    expect(document.getElementById('boot-fill')?.style.width).toBe('16%');

    await act(async () => releaseAccounts([own, acme, lab]));
    await settle();
    expect(window.location.pathname).toBe('/a/acme/workspaces/w1');
    expect(page()).toBe('/workspaces/w1');
  });

  it('asks nothing about accounts signed out', async () => {
    token = null;
    await open('/tasks/t1');
    expect(page()).toBe('/tasks/t1');
    expect(asked.filter(({ path }) => path === '/accounts')).toEqual([]);
  });
});

describe('the switcher', () => {
  it('lists every account with its kind, size, role and what waits there, and goes to one with no reload', async () => {
    await open('/projects', { idx: 0 });
    expect(row().textContent).toBe('Hailong');
    expect(row().hasAttribute('data-elsewhere')).toBe(true);
    // Their own account has nobody else in it, so its pages carry no chip.
    expect(host.querySelector('.account-chip')).toBeNull();
    await press(row());
    expect(menuRows().map((item) => item.textContent)).toEqual([
      'HHailongPersonal · only you', 'AAcmeTeam · 6 members · Admin3', 'LLabTeam · 3 members · Member',
      'Waiting on you', 'Create a team', 'Manage Acme…',
    ]);
    await press(menuRows()[1]);
    expect(window.location.pathname).toBe('/a/acme/');
    expect(row().textContent).toContain('Acme');
    expect(host.querySelector('.account-chip')?.textContent).toBe('AAcme');
    // Nothing waits anywhere else, so there is no dot in Acme.
    expect(row().hasAttribute('data-elsewhere')).toBe(false);
    expect(localStorage.getItem('orbit_last_account:u1')).toBe('acme-id');
    await act(async () => { window.history.back(); await new Promise((resolve) => setTimeout(resolve, 30)); });
    await settle();
    expect(page()).toBe('/projects');
    expect(row().textContent).toContain('Hailong');
  });

  it('shows somebody in no team a way to create one, and nothing else', async () => {
    accounts = [own];
    await open('/projects');
    expect(row().textContent).toBe('Hailong');
    expect(row().hasAttribute('data-elsewhere')).toBe(false);
    expect(host.querySelector('.account-chip')).toBeNull();
    await press(row());
    expect(menuRows().map((item) => item.textContent)).toEqual(['Create a team']);
  });
});

describe('a link somebody wrote', () => {
  it('switches to the team it names before opening', async () => {
    await open('/projects', { idx: 0 });
    await press(named('written, Acme'));
    expect(window.location.pathname).toBe('/a/acme/tasks/t1');
    expect(page()).toBe('/tasks/t1');
  });

  it('that names no account is opened in the one that has it', async () => {
    items['/sessions/s1'] = 'lab-id';
    await open('/projects', { idx: 0 });
    await press(named('written, no account'));
    expect(window.location.pathname).toBe('/a/lab/sessions/s1');
  });

  it('stays here when it is here', async () => {
    items['/sessions/s1'] = 'acme-id';
    await open('/a/acme/projects', { idx: 0 });
    await press(named('written, no account'));
    expect(window.location.pathname).toBe('/a/acme/sessions/s1');
    await press(named('written, Acme'));
    expect(window.location.pathname).toBe('/a/acme/tasks/t1');
  });
});

describe('a team this person is not in any more', () => {
  const realApi = vi.importActual<typeof import('../../api')>('../../api');
  /** Teams the server refuses, whatever is asked in them. */
  let refused: string[] = [];
  /** What the server answers a read of the accounts with, when it is not the list. */
  let accountsFail: (() => Response | Promise<Response>) | null = null;
  let sent: Array<{ path: string; account: string | null }> = [];
  let client: QueryClient;

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const reads = () => sent.filter(({ path }) => path === '/api/accounts').length;

  /** A page of a team: what it read, and a way to ask for more. */
  function TeamPage() {
    client = useQueryClient();
    const work = useQuery({ queryKey: ['work'], queryFn: () => api<{ title: string }>('/work'), retry: false });
    return <><SwitcherMenu /><p data-page>{useLocation().pathname}</p><p data-work>{work.data?.title}</p></>;
  }
  async function openTeam(address: string) {
    window.history.replaceState({ idx: 0 }, '', address);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<AccountRoot>{() => <TeamPage />}</AccountRoot>));
    await settle();
  }
  const ask = async (...paths: string[]) => {
    await act(async () => { await Promise.all(paths.map((path) => api(path).catch(() => {}))); });
    await settle();
  };
  /** Acme refuses this person; `left` is what the list of their accounts says from now on. */
  const removed = (left: Account[] = [own, lab]) => { refused = ['acme-id']; accounts = left; };
  const inAcme = () => {
    expect(host.textContent).not.toContain('You are not in this team');
    expect(row().textContent).toContain('Acme');
    expect(host.querySelector('[data-work]')?.textContent).toBe('work of acme-id');
  };
  const outOfAcme = () => {
    expect(host.textContent).toContain('You are not in this team');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/');
    expect(host.querySelector('[data-switcher]')).toBeNull();
    expect(host.textContent).not.toContain('work of acme-id');
    expect(accountsLib.rememberedAccounts('u1')?.map(({ id }) => id)).not.toContain('acme-id');
  };

  beforeEach(async () => {
    refused = [];
    accountsFail = null;
    sent = [];
    const { api: real } = await realApi;
    vi.mocked(api).mockImplementation(real as never);
    vi.stubGlobal('fetch', async (path: string, init: { headers: Record<string, string> }) => {
      const account = init.headers['x-orbit-account'] ?? null;
      sent.push({ path, account });
      if (account && refused.includes(account)) return json(404, { code: 'ACCOUNT_NOT_FOUND', message: 'account not found' });
      if (path === '/api/accounts') return accountsFail ? accountsFail() : json(200, accounts);
      if (path === '/api/users/me') return json(200, { id: 'own', name: 'Hailong', email: 'h@example.com', avatarUpdatedAt: null });
      if (path === '/api/work') return json(200, { title: `work of ${account ?? 'own'}` });
      if (path === '/api/broken') return json(503, { message: 'down' });
      return json(404, { message: 'task not found' });
    });
  });
  afterEach(() => vi.useRealTimers());

  it('leaves an untouched tab at the next read of the accounts, within a minute', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await openTeam('/a/acme/tasks');
    inAcme();
    removed();
    await act(async () => { vi.advanceTimersByTime(59_000); });
    await settle();
    inAcme();
    await act(async () => { vi.advanceTimersByTime(1_000); });
    await settle();
    outOfAcme();
  });

  /** The live stream of the page on screen, which the server ends or a lost network drops: a browser tells neither apart. */
  const streams: Array<{ url: string; onerror?: () => void; close: () => void }> = [];
  async function openStreaming(address: string) {
    streams.length = 0;
    vi.stubGlobal('EventSource', class { constructor(public url: string) { streams.push(this as never); } close() {} });
    window.history.replaceState({ idx: 0 }, '', address);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<AccountRoot>{() => <ControlPlaneProvider><TeamPage /></ControlPlaneProvider>}</AccountRoot>));
    await settle();
  }
  const streamEnds = async () => {
    await act(async () => streams.at(-1)!.onerror!());
    await settle();
  };

  it('leaves an untouched tab as soon as the server ends its live stream', async () => {
    await openStreaming('/a/acme/tasks');
    inAcme();
    removed();
    const before = reads();
    await streamEnds();
    outOfAcme();
    expect(reads() - before).toBe(1);
  });

  it('says nothing of it to somebody leaving or deleting the team themselves, who is on their way home', async () => {
    await openStreaming('/a/acme/tasks');
    const before = reads();
    let answer = () => {};
    const leaving = accountsLib.leavingTeam(() => new Promise<void>((resolve) => { answer = resolve; }));
    removed();
    await streamEnds();
    await ask('/tasks/t1');
    expect(host.textContent).not.toContain('You are not in this team');
    expect(reads()).toBe(before);
    // Refused after all, or taken out meanwhile: the next request says so.
    answer();
    await leaving;
    await ask('/tasks/t1');
    outOfAcme();
  });

  it('stays when the stream drops for any other reason, and reads nothing for it outside a team', async () => {
    await openStreaming('/a/acme/tasks');
    await streamEnds();
    inAcme();
    await act(async () => root?.unmount());
    document.body.innerHTML = '';
    await openStreaming('/projects');
    const before = reads();
    await streamEnds();
    expect(page()).toBe('/projects');
    expect(reads()).toBe(before);
  });

  it('leaves at once on the next request, and forgets what was read of the team and nothing else', async () => {
    await openTeam('/projects');
    const ownClient = client;
    await press(row());
    await press(menuRows()[1]);
    inAcme();
    const teamClient = client;
    removed();
    await ask('/tasks/t1');
    outOfAcme();
    expect(teamClient.getQueryCache().getAll()).toEqual([]);
    expect(ownClient.getQueryData(['work'])).toEqual({ title: 'work of own' });
    // Back is the person's own page, as it was; the switcher there lists the team no more.
    await act(async () => { window.history.back(); await new Promise((resolve) => setTimeout(resolve, 30)); });
    await settle();
    expect(page()).toBe('/projects');
    expect(host.querySelector('[data-work]')?.textContent).toBe('work of own');
    await press(row());
    expect(menuRows().map((item) => item.textContent).join()).not.toContain('Acme');
    // Forward asks again, and Back from there is not stuck on the page that says no.
    await act(async () => { window.history.forward(); await new Promise((resolve) => setTimeout(resolve, 30)); });
    await settle();
    outOfAcme();
    await act(async () => { window.history.back(); await new Promise((resolve) => setTimeout(resolve, 30)); });
    await settle();
    expect(page()).toBe('/projects');
  });

  it('leaves a team that was deleted, for somebody it was the only one of', async () => {
    accounts = [own, acme];
    await openTeam('/a/acme/settings/members');
    inAcme();
    removed([own]);
    await ask('/account/members');
    outOfAcme();
  });

  it('does not come back when the page is loaded again', async () => {
    // Removed while the tab was closed: this device still remembers the team.
    accountsLib.rememberAccounts('u1', [own, acme, lab]);
    accountsLib.rememberLastAccount('u1', 'acme-id');
    removed();
    await openTeam('/a/acme/tasks');
    outOfAcme();
    await act(async () => root?.unmount());
    document.body.innerHTML = '';
    await openTeam('/a/acme/tasks');
    outOfAcme();
    await act(async () => root?.unmount());
    document.body.innerHTML = '';
    await openTeam('/');
    expect(row().textContent).toContain('Hailong');
  });

  it('reads the accounts once for many requests refused together', async () => {
    await openTeam('/a/acme/tasks');
    removed();
    const before = reads();
    await ask(...Array.from({ length: 30 }, (_, i) => `/tasks/t${i}`));
    outOfAcme();
    expect(reads() - before).toBe(1);
  });

  it('does not read them over and over while the list still has the team', async () => {
    await openTeam('/a/acme/tasks');
    removed([own, acme, lab]);
    const before = reads();
    for (let i = 0; i < 5; i += 1) await ask('/tasks/t1', '/tasks/t2');
    inAcme();
    expect(reads() - before).toBe(1);
  });

  it('stays through an ordinary 404, and reads nothing for it', async () => {
    await openTeam('/a/acme/tasks');
    const before = reads();
    await ask('/tasks/gone', '/tasks/gone-too');
    inAcme();
    expect(reads()).toBe(before);
  });

  it.each([
    ['a 5xx', () => json(503, { message: 'down' })],
    ['a lost network', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('stays through %s, refused or not, and goes once the accounts are read', async (_, fail) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await openTeam('/a/acme/tasks');
    accountsFail = fail;
    await ask('/broken');
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await settle();
    inAcme();
    removed();
    await ask('/tasks/t1');
    inAcme();
    accountsFail = null;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await settle();
    outOfAcme();
  });

  it('says nothing of a team while no server says which accounts there are, and asks again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const drain = () => act(async () => { await vi.advanceTimersByTimeAsync(100); });
    accountsFail = () => json(502, { message: 'down' });
    window.history.replaceState(null, '', '/a/acme/tasks');
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<AccountRoot>{() => <TeamPage />}</AccountRoot>));
    await drain();
    expect(host.textContent).toBe('');
    accountsFail = null;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    await drain();
    inAcme();
  });

  it('changes nothing for somebody in no team: one read of the accounts, and no account named on anything else', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    accounts = [own];
    await openTeam('/projects');
    const opened = reads();
    await ask('/tasks/gone', '/broken');
    await act(async () => { vi.advanceTimersByTime(180_000); });
    await settle();
    expect(page()).toBe('/projects');
    expect(row().textContent).toBe('Hailong');
    expect(reads()).toBe(opened);
    expect(sent.filter(({ path, account }) => path !== '/api/accounts' && account !== null)).toEqual([]);
  });
});
