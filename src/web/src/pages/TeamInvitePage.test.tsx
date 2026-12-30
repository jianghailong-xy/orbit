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
  accept = () => { accounts = [own, acme]; return acme; };
  localStorage.clear();
  sessionStorage.clear();
  vi.mocked(api).mockReset().mockImplementation((async (path: string) => {
    if (path === '/accounts') return accounts;
    if (path === '/users/me') return { id: 'own', name: 'Mei', email: 'mei@acme.test' };
    if (path === '/accounts/invites/accept') return accept();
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
    expect(title()).toBe('Join a team on Orbit');
    expect(document.body.textContent).toContain('You are signed in as mei@acme.test.');
    expect(accepted()).toEqual([]);
    await press('Join the team');
    expect(accepted()).toEqual([['/accounts/invites/accept', { method: 'POST', body: { token: 's3cret' } }]]);
    expect(window.location.pathname).toBe('/a/acme/');
    expect(sessionStorage).toHaveLength(0);
  });

  it('signed out, goes to sign in and has the invitation still when it comes back', async () => {
    token = null;
    await open('/team-invite#s3cret');
    expect(title()).toBe('Sign in to join the team');
    await press('Sign in');
    expect(document.querySelector('[data-page]')?.textContent).toBe('/login?next=%2Fteam-invite');
    await act(async () => root.unmount());
    token = 'signed-in';
    await open('/team-invite');
    await press('Join the team');
    expect(accepted()[0][1]).toEqual({ method: 'POST', body: { token: 's3cret' } });
  });

  it.each([
    [403, 'TEAM_INVITE_OTHER_EMAIL', 'This invitation is for another address', ['Not now', 'Use another account'], true],
    [410, 'TEAM_INVITE_EXPIRED', 'This invitation has expired', ['Go to Orbit'], false],
    [404, 'TEAM_INVITE_NOT_FOUND', 'This invitation is no longer valid', ['Go to Orbit'], false],
  ])('%i %s: says why and what to do', async (status, code, said, buttons, kept) => {
    accept = () => { throw new ApiError(code, status, code); };
    await open('/team-invite#s3cret');
    await press('Join the team');
    expect(title()).toBe(said);
    expect([...document.querySelectorAll('button')].map((each) => each.textContent)).toEqual(buttons);
    // Only the right address can use it still, so only then is it worth keeping.
    expect(sessionStorage.length > 0).toBe(kept);
  });

  it('can be tried again when the server did not answer', async () => {
    accept = () => { throw new Error('Failed to fetch'); };
    await open('/team-invite#s3cret');
    await press('Join the team');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Failed to fetch');
    accept = () => { accounts = [own, acme]; return acme; };
    await press('Join the team');
    expect(window.location.pathname).toBe('/a/acme/');
  });

  it('asks for the link when there is no invitation in it', async () => {
    await open('/team-invite');
    expect(title()).toBe('Open your invitation again');
  });
});
