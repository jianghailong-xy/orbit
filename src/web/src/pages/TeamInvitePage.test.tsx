// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../lib/accounts';

let token: string | null = 'signed-in';
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  getToken: () => token,
  tokenUserId: () => (token ? 'u1' : null),
}));
const { api, ApiError } = await import('../api');
const accountsLib = await import('../lib/accounts');
const { AccountRoot } = await import('../components/accounts/AccountRoot');
const { TeamInvitePage } = await import('./TeamInvitePage');

const own: Account = { id: 'own', kind: 'PERSONAL', name: 'Mei', slug: 'own', role: 'OWNER', memberCount: 1, waitingCount: 0 };
const acme: Account = { id: 'acme-id', kind: 'TEAM', name: 'Acme', slug: 'acme', role: 'MEMBER', memberCount: 6, waitingCount: 0 };
let accounts: Account[];
let accept: () => unknown;
let mine: object[];
let view: () => unknown;
let methods: Record<string, boolean>;
let root: Root;

const Address = () => { const { pathname, search } = useLocation(); return <p data-page>{pathname}{search}</p>; };
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
async function open(address: string) {
  window.history.replaceState(null, '', address);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(
    <AccountRoot>{() => <Routes><Route path="/team-invite" element={<TeamInvitePage />} /><Route path="*" element={<Address />} /></Routes>}</AccountRoot>,
  ));
  await settle();
}
const press = async (name: string) => {
  const button = [...document.querySelectorAll('button')].find((each) => each.textContent === name)!;
  await act(async () => button.click());
  await settle();
};
const title = () => document.querySelector('h2')?.textContent;
const accepted = () => vi.mocked(api).mock.calls.filter(([path]) => path === '/accounts/invites/accept');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  token = 'signed-in';
  accounts = [own];
  mine = [];
  accept = () => { accounts = [own, acme]; return acme; };
  view = () => ({ teamName: 'Acme', invitedBy: 'Hailong', role: 'MEMBER', email: 'm•••@acme.test', expiresAt: '2027-01-07T00:00:00Z' });
  methods = { password: true, google: true, googleSignup: true };
  localStorage.clear();
  sessionStorage.clear();
  vi.mocked(api).mockReset().mockImplementation((async (path: string) => {
    if (path === '/accounts') return accounts;
    if (path === '/users/me') return { id: 'own', name: 'Mei', email: 'mei@acme.test' };
    if (path === '/accounts/invites/accept' || path === '/accounts/invites/i1/accept') return accept();
    if (path === '/accounts/invites') return mine;
    if (path === '/accounts/invites/view') return view();
    if (path === '/auth/methods') return methods;
    throw new Error('404');
  }) as never);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  accountsLib.setAccounts(null);
  accountsLib.enterAccount(null);
});

describe('the page an invitation opens', () => {
  it('takes the token off the address, says who is joining, and opens the team', async () => {
    await open('/team-invite#s3cret');
    expect(window.location.href).not.toContain('s3cret');
    expect(title()).toBe('Join Acme on Orbit');
    for (const said of ['Hailong invited you.', 'You join as a member', 'The team sees your name, your email', 'You are signed in as mei@acme.test.']) {
      expect(document.body.textContent).toContain(said);
    }
    expect(accepted()).toEqual([]);
    await press('Join Acme');
    expect(accepted()).toEqual([['/accounts/invites/accept', { method: 'POST', body: { token: 's3cret' } }]]);
    expect(window.location.pathname).toBe('/a/acme/welcome');
    expect(sessionStorage).toHaveLength(0);
  });

  it('opens from the account menu by its id, with no link', async () => {
    mine = [{ id: 'i1', teamName: 'Acme', invitedBy: 'Hailong', role: 'MEMBER', email: 'mei@acme.test', expiresAt: '' }];
    await open('/team-invite?id=i1');
    expect(title()).toBe('Join Acme on Orbit');
    await press('Join Acme');
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === '/accounts/invites/i1/accept')).toHaveLength(1);
    expect(window.location.pathname).toBe('/a/acme/welcome');
  });

  it('says so when that invitation is gone, and signs in first when nobody is', async () => {
    await open('/team-invite?id=i1');
    expect(document.body.textContent).toContain('This invitation is no longer valid');
    await act(async () => root.unmount());
    token = null;
    await open('/team-invite?id=i1');
    expect(document.querySelector('[data-page]')?.textContent).toBe('/login?next=%2Fteam-invite%3Fid%3Di1');
  });

  it('signed out, goes to sign in and has the invitation still when it comes back', async () => {
    token = null;
    await open('/team-invite#s3cret');
    expect(title()).toBe('Join Acme on Orbit');
    expect(document.body.textContent).toContain('Sign in with the address it was sent to: m•••@acme.test.');
    expect(document.body.textContent).toContain('New here? Google sign-in creates your account.');
    await press('Sign in to join');
    expect(document.querySelector('[data-page]')?.textContent).toBe('/login?next=%2Fteam-invite');
    await act(async () => root.unmount());
    token = 'signed-in';
    await open('/team-invite');
    await press('Join Acme');
    expect(accepted()[0][1]).toEqual({ method: 'POST', body: { token: 's3cret' } });
  });

  it.each([
    [403, 'TEAM_INVITE_OTHER_EMAIL', 'This invitation is for another address', ['Not now', 'Use another account'], true],
    [410, 'TEAM_INVITE_EXPIRED', 'This invitation has expired', ['Go to Orbit'], false],
    [404, 'TEAM_INVITE_NOT_FOUND', 'This invitation is no longer valid', ['Go to Orbit'], false],
  ])('%i %s: says why and what to do', async (status, code, said, buttons, kept) => {
    accept = () => { throw new ApiError(code, status, code); };
    await open('/team-invite#s3cret');
    await press('Join Acme');
    expect(title()).toBe(said);
    expect([...document.querySelectorAll('button')].map((each) => each.textContent)).toEqual(buttons);
    // Only the right address can use it still, so only then is it worth keeping.
    expect(sessionStorage.length > 0).toBe(kept);
  });

  it('can be tried again when the server did not answer', async () => {
    accept = () => { throw new Error('Failed to fetch'); };
    await open('/team-invite#s3cret');
    await press('Join Acme');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Failed to fetch');
    accept = () => { accounts = [own, acme]; return acme; };
    await press('Join Acme');
    expect(window.location.pathname).toBe('/a/acme/welcome');
  });

  it('says a used up invitation before anybody signs in, and keeps nothing of it', async () => {
    token = null;
    view = () => { throw new ApiError('gone', 410, 'TEAM_INVITE_EXPIRED'); };
    await open('/team-invite#s3cret');
    expect(title()).toBe('This invitation has expired');
    expect(sessionStorage).toHaveLength(0);
  });

  it('sends somebody with no account to the administrator where the server opens none', async () => {
    token = null;
    methods = { password: true, google: false, googleSignup: false };
    await open('/team-invite#s3cret');
    expect(document.body.textContent).toContain("Ask this server's administrator for one.");
  });

  it('can be opened again when the server did not answer', async () => {
    const answer = view;
    view = () => { throw new Error('Failed to fetch'); };
    await open('/team-invite#s3cret');
    expect(title()).toBe("Couldn't open the invitation");
    view = answer;
    await press('Retry');
    expect(title()).toBe('Join Acme on Orbit');
  });

  it('asks for the link when there is no invitation in it', async () => {
    await open('/team-invite');
    expect(title()).toBe('Open your invitation again');
  });
});
