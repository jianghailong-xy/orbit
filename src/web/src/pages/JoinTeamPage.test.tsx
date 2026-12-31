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
const { api, ApiError, readSignedOut } = await import('../api');
const accountsLib = await import('../lib/accounts');
const { AccountRoot } = await import('../components/accounts/AccountRoot');
const { JoinTeamPage } = await import('./JoinTeamPage');

const own: Account = { id: 'own', kind: 'PERSONAL', name: 'Mei', slug: 'own', role: 'OWNER', memberCount: 1, waitingCount: 0 };
const acme: Account = { id: 'acme-id', kind: 'TEAM', name: 'Acme', slug: 'acme', role: 'MEMBER', memberCount: 6, waitingCount: 0 };
const NOWHERE = { account: null, request: null };
const asked = (state: string) => ({ account: null, request: { id: 'j1', state, teamName: 'Acme' } });
let accounts: Account[];
let mine: unknown;
let view: () => unknown;
let ask: () => unknown;
let root: Root;

const Address = () => { const { pathname, search } = useLocation(); return <p data-page>{pathname}{search}</p>; };
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
async function open(address: string) {
  window.history.replaceState(null, '', address);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(
    <AccountRoot>{() => <Routes><Route path="/join" element={<JoinTeamPage />} /><Route path="*" element={<Address />} /></Routes>}</AccountRoot>,
  ));
  await settle();
}
const press = async (name: string) => {
  const button = [...document.querySelectorAll('button')].find((each) => each.textContent === name)!;
  await act(async () => button.click());
  await settle();
};
const said = () => document.body.textContent;
const sent = (path: string) => vi.mocked(api).mock.calls.filter(([each]) => each === path).map(([, options]) => options);
const gone = () => { throw new ApiError('This link no longer works', 404, 'TEAM_LINK_NOT_FOUND'); };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  token = 'signed-in';
  accounts = [own];
  mine = NOWHERE;
  view = () => ({ teamName: 'Acme', invitedBy: 'Hailong' });
  ask = () => (mine = asked('PENDING'));
  sessionStorage.clear();
  localStorage.clear();
  vi.mocked(api).mockReset().mockImplementation((async (path: string) => {
    if (path === '/accounts') return accounts;
    if (path === '/users/me') return { id: 'own', name: 'Mei', email: 'mei@acme.test' };
    if (path === '/accounts/join/view') return view();
    if (path === '/accounts/join/mine') return mine;
    if (path === '/accounts/join') return ask();
    if (path === '/accounts/join/j1') return (mine = NOWHERE);
    if (path === '/auth/methods') return { password: true, google: true, googleSignup: true };
    throw new Error('404');
  }) as never);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  accountsLib.setAccounts(null);
  accountsLib.enterAccount(null);
});

describe("the page a team's link opens", () => {
  it('signed out, says the team, who invited and what comes next, and keeps the link through signing in', async () => {
    token = null;
    await open('/join#s3cret');
    expect(readSignedOut('/join')).toBe(true);
    expect(window.location.href).not.toContain('s3cret');
    for (const words of ['Join Acme on Orbit', 'Hailong invited you.', 'An owner or admin lets each person in.', 'Google sign-in creates your account']) expect(said()).toContain(words);
    expect(sent('/accounts/join/mine')).toEqual([]);
    await press('Sign in to ask');
    expect(document.querySelector('[data-page]')?.textContent).toBe('/login?next=%2Fjoin');
    expect(Object.values({ ...sessionStorage })).toContain('s3cret');
  });

  it('asks once pressed, and then waits, with a way to take it back', async () => {
    await open('/join#s3cret');
    expect(said()).toContain('Ask to join Acme');
    expect(sent('/accounts/join')).toEqual([]);
    await press('Ask to join');
    expect(sent('/accounts/join')).toEqual([{ method: 'POST', body: { token: 's3cret' } }]);
    expect(said()).toContain('You asked to join Acme');
    await press('Withdraw request');
    expect(sent('/accounts/join/j1')).toEqual([{ method: 'DELETE' }]);
    expect(said()).toContain('Ask to join Acme');
  });

  it('let in, opens the team on its first visit', async () => {
    mine = { account: acme, request: null };
    accounts = [own, acme];
    await open('/join#s3cret');
    expect(said()).toContain('You are in Acme');
    await press('Open Acme');
    expect(window.location.pathname).toBe('/a/acme/welcome');
    expect(sessionStorage).toHaveLength(0);
  });

  it('tells somebody who asked what came of it after the link was replaced, and anybody else that it is gone', async () => {
    view = gone;
    mine = asked('DECLINED');
    await open('/join#s3cret');
    expect(said()).toContain('Acme declined your request');
    await act(async () => root.unmount());
    mine = NOWHERE;
    await open('/join#s3cret');
    expect(said()).toContain('This link no longer works');
  });

  it('says why a request was refused, and asks for the link when there is none', async () => {
    ask = () => { throw new ApiError('Too many people asked by this link today; try again tomorrow', 429, 'TEAM_JOIN_LIMIT'); };
    await open('/join#s3cret');
    await press('Ask to join');
    expect(said()).toContain('Too many people asked by this link today');
    await act(async () => root.unmount());
    sessionStorage.clear();
    await open('/join');
    expect(said()).toContain('Open the link again');
  });
});
