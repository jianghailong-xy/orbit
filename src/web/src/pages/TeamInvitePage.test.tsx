// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../lib/accounts';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../lib/locale';
import { englishTranslator, setActiveTranslator } from '../lib/localeState';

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

type InviteCopyFixture = {
  refusals: Record<string, { en: { title: string; text: string }; zhHans: { title: string; text: string }; buttonsEn: string[]; buttonsZhHans: string[] }>;
  webMissingLink: { en: { title: string; text: string; button: string }; zhHans: { title: string; text: string; button: string } };
};
const copyFixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../shared/src/team-invite-copy.fixture.json'), 'utf8'),
) as InviteCopyFixture;

const own: Account = { id: 'own', kind: 'PERSONAL', name: 'Mei', slug: 'own', role: 'OWNER', memberCount: 1, waitingCount: 0 };
const acme: Account = { id: 'acme-id', kind: 'TEAM', name: 'Acme', slug: 'acme', role: 'MEMBER', memberCount: 6, waitingCount: 0 };
let accounts: Account[];
let accept: () => unknown;
let mine: object[];
let view: () => unknown;
let methods: Record<string, boolean>;
let mePreferences: { uiLanguage?: 'en' | 'zh-Hans' } | undefined;
let root: Root;

const Address = () => { const { pathname, search } = useLocation(); return <p data-page>{pathname}{search}</p>; };
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
async function open(address: string, ui: 'en' | 'zh-Hans' = 'en') {
  window.history.replaceState(null, '', address);
  if (ui === 'zh-Hans') localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
  else localStorage.removeItem(UI_LANGUAGE_STORAGE_KEY);
  mePreferences = ui === 'zh-Hans' ? { uiLanguage: 'zh-Hans' } : { uiLanguage: 'en' };
  root = createRoot(document.body.appendChild(document.createElement('div')));
  const routes = (
    <LocaleProvider>
      <Routes><Route path="/team-invite" element={<TeamInvitePage />} /><Route path="*" element={<Address />} /></Routes>
    </LocaleProvider>
  );
  await act(async () => root.render(
    <AccountRoot>{() => routes}</AccountRoot>,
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
  mePreferences = { uiLanguage: 'en' };
  localStorage.removeItem(UI_LANGUAGE_STORAGE_KEY);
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
    if (path === '/users/me') return { id: 'own', name: 'Mei', email: 'mei@acme.test', preferences: mePreferences };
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
  setActiveTranslator(englishTranslator, 'en');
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
    [403, 'TEAM_INVITE_OTHER_EMAIL'],
    [410, 'TEAM_INVITE_EXPIRED'],
    [404, 'TEAM_INVITE_NOT_FOUND'],
  ])('%s refusal card in English', async (status, code) => {
    const row = copyFixture.refusals[code];
    accept = () => { throw new ApiError(code, status, code); };
    await open('/team-invite#s3cret');
    await press('Join Acme');
    expect(title()).toBe(row.en.title);
    expect(document.body.textContent).toContain(row.en.text);
    expect([...document.querySelectorAll('button')].map((each) => each.textContent)).toEqual(row.buttonsEn);
    const kept = code === 'TEAM_INVITE_OTHER_EMAIL';
    expect(sessionStorage.length > 0).toBe(kept);
  });

  it('missing-link card in English', async () => {
    const card = copyFixture.webMissingLink.en;
    await open('/team-invite');
    expect(title()).toBe(card.title);
    expect(document.body.textContent).toContain(card.text);
    expect([...document.querySelectorAll('button')].map((each) => each.textContent)).toEqual([card.button]);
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

  it('tells somebody with no account they can create one by email when email sign-up is open', async () => {
    token = null;
    methods = { password: true, google: false, googleSignup: false, emailSignup: true };
    await open('/team-invite#s3cret');
    expect(document.body.textContent).toContain('Create an account with your email on the sign-in page.');
    await press('Create an account');
    expect(document.querySelector('[data-page]')?.textContent).toBe('/login?mode=signup&next=%2Fteam-invite');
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

});

describe('the invitation page in Chinese', () => {
  it.each([
    [403, 'TEAM_INVITE_OTHER_EMAIL'],
    [410, 'TEAM_INVITE_EXPIRED'],
    [404, 'TEAM_INVITE_NOT_FOUND'],
  ])('%s refusal card', async (status, code) => {
    const row = copyFixture.refusals[code];
    accept = () => { throw new ApiError(code, status, code); };
    await open('/team-invite#s3cret', 'zh-Hans');
    await vi.waitFor(async () => {
      await settle();
      expect(document.body.textContent).toContain('加入 Acme');
    });
    await press('加入 Acme');
    await vi.waitFor(async () => {
      await settle();
      expect(title()).toBe(row.zhHans.title);
    });
    expect(document.body.textContent).toContain(row.zhHans.text);
    expect([...document.querySelectorAll('button')].map((each) => each.textContent)).toEqual(row.buttonsZhHans);
  });

  it('missing-link card', async () => {
    const card = copyFixture.webMissingLink.zhHans;
    await open('/team-invite', 'zh-Hans');
    await vi.waitFor(async () => {
      await settle();
      expect(title()).toBe(card.title);
    });
    expect(document.body.textContent).toContain(card.text);
    expect([...document.querySelectorAll('button')].map((each) => each.textContent)).toEqual([card.button]);
  });
});
