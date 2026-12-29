// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import type { Me, SignInMethods } from '../lib/queries';

/**
 * Profile → Sign-in methods (docs/google-sign-in-design.md §5.3, §5.4, §8.1): whether the account has
 * a password, and its Google account — Connect Google (a verifier kept in this tab, its challenge sent
 * with POST /auth/google/link, the browser sent to Google), the return to /settings/profile with a
 * ticket confirmed with that verifier, and Disconnect. An account with a password is offered Change on
 * its Password row; one without is offered Set password, which confirms with Google first, and no
 * Disconnect, which would lock it out. With Google sign-in
 * off, an ordinary account still has the card, with the Password row alone.
 *
 * The real page under a router at the address Google sends the browser back to, over a stand-in for
 * the server's `/api` that records every request; `location` is a stand-in that records where the
 * page sends the browser, since jsdom navigates nowhere.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api } = await import('../api');
const { ProfilePage } = await import('./ProfilePage');
const { CHANGE_PASSWORD_BUTTON, CONNECT_GOOGLE, DISCONNECT_GOOGLE, GOOGLE_OFF, GOOGLE_ONLY_WAY_IN, SET_PASSWORD_BUTTON, SIGN_IN_METHODS_TITLE } = await import(
  '../components/SignInMethodsCard'
);
const { GOOGLE_LINK_VERIFIER_KEY, GOOGLE_PASSWORD_VERIFIER_KEY } = await import('../lib/googleLink');

const AUTHORIZATION_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=c&state=s';
const GOOGLE_EMAIL = 'ada@gmail.com';

/** What the stand-in server holds, and every request it was sent. `google` null: /auth/methods never answers. */
let server: { me: Me; google: boolean | null; confirm?: () => Promise<unknown>; setPassword?: () => Promise<unknown> };
let requests: Array<{ path: string; method: string; body?: unknown }>;
let sentTo: string[];
let address: string;
let container: HTMLDivElement;
let root: Root | null = null;

const account = (signInMethods: SignInMethods): Me => ({
  id: 'U1',
  email: 'ada@example.com',
  name: 'Ada',
  createdAt: '2026-09-01T00:00:00.000Z',
  avatarUpdatedAt: null,
  signInMethods,
});

function LocationProbe() {
  const { pathname, search } = useLocation();
  address = pathname + search;
  return null;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function open(at = '/settings/profile'): Promise<void> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route
              path="/settings/profile"
              element={
                <>
                  <ProfilePage />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

async function click(element: Element | null | undefined, what: string): Promise<void> {
  expect(element, `${what} is on screen`).toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

/** Every card on the page, in order: a region named by its title. */
const cards = () => [...container.querySelectorAll<HTMLElement>('section[aria-labelledby]')];
const titleOf = (section: HTMLElement) => document.getElementById(section.getAttribute('aria-labelledby')!)?.textContent;
const card = () => cards().find((section) => titleOf(section) === SIGN_IN_METHODS_TITLE);
const row = (method: 'password' | 'google') => card()?.querySelector<HTMLElement>(`[data-method="${method}"]`);
const buttonIn = (within: ParentNode | null | undefined, label: string) =>
  [...(within?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => b.textContent?.trim() === label);
const cardTitles = () => cards().map(titleOf);
const confirmDialog = () => document.body.querySelector<HTMLElement>('.orbit-confirm[data-open]');
const sent = (path: string, method: string) => requests.filter((r) => r.path === path && r.method === method);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  sessionStorage.clear();
  requests = [];
  sentTo = [];
  address = '';
  toast.success.mockClear();
  toast.error.mockClear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const real = window.location;
  vi.stubGlobal(
    'location',
    new Proxy({} as Location, {
      get: (_, key) => {
        if (key === 'assign') return (url: string) => sentTo.push(url);
        const value: unknown = Reflect.get(real, key, real);
        return typeof value === 'function' ? value.bind(real) : value;
      },
    }),
  );
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    requests.push({ path, method, body: options.body });
    if (path === '/users/me' && method === 'GET') return structuredClone(server.me);
    if (path === '/auth/methods') {
      if (server.google === null) return new Promise(() => {});
      return { password: true, google: server.google, googleSignup: false };
    }
    if (path === '/auth/google/link' && method === 'POST') return { authorizationUrl: AUTHORIZATION_URL };
    if (path === '/auth/google/link/confirm' && method === 'POST') {
      if (server.confirm) return server.confirm();
      server.me.signInMethods = { password: server.me.signInMethods!.password, google: { email: GOOGLE_EMAIL } };
      return { signInMethods: server.me.signInMethods };
    }
    if (path === '/auth/google/password' && method === 'POST') return { authorizationUrl: AUTHORIZATION_URL };
    if (path === '/auth/google/password/confirm' && method === 'POST') {
      if (server.setPassword) return server.setPassword();
      server.me.signInMethods = { ...server.me.signInMethods!, password: true };
      return { signInMethods: server.me.signInMethods };
    }
    if (path === '/auth/google/link' && method === 'DELETE') {
      server.me.signInMethods = { password: server.me.signInMethods!.password, google: null };
      return { signInMethods: server.me.signInMethods };
    }
    throw new Error(`the stand-in server has no ${method} ${path}`);
  });
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Profile · Sign-in methods', () => {
  it('Connect Google keeps a verifier in this tab, opens the link with its S256 challenge, and sends the browser to Google', async () => {
    server = { me: account({ password: true, google: null }), google: true };
    await open();

    expect(row('password')?.textContent).toContain('Set');
    expect(row('google')?.textContent).toContain('Not connected');
    await click(buttonIn(row('google'), CONNECT_GOOGLE), 'Connect Google');
    // The challenge is hashed off the main thread, so a loaded machine can answer it after the click settles.
    await act(() => vi.waitFor(() => expect(sentTo).toHaveLength(1)));

    const verifier = sessionStorage.getItem(GOOGLE_LINK_VERIFIER_KEY);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [link] = sent('/auth/google/link', 'POST');
    expect(link?.body).toEqual({ codeChallenge: createHash('sha256').update(verifier!).digest('base64url') });
    expect(sentTo).toEqual([AUTHORIZATION_URL]);
    expect(sent('/auth/google/link/confirm', 'POST')).toEqual([]);
  });

  it('back from Google with a ticket: the address is cleaned, the ticket is confirmed once with this tab\'s verifier, and the card shows the Google account', async () => {
    server = { me: account({ password: true, google: null }), google: true };
    sessionStorage.setItem(GOOGLE_LINK_VERIFIER_KEY, 'v'.repeat(43));
    await open('/settings/profile?google_link_ticket=T-123&tab=keep');

    expect(sent('/auth/google/link/confirm', 'POST')).toEqual([
      { path: '/auth/google/link/confirm', method: 'POST', body: { ticket: 'T-123', codeVerifier: 'v'.repeat(43) } },
    ]);
    expect(address).toBe('/settings/profile?tab=keep');
    expect(sessionStorage.getItem(GOOGLE_LINK_VERIFIER_KEY)).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Google connected', GOOGLE_EMAIL);
    expect(row('google')?.textContent).toContain(`Connected as ${GOOGLE_EMAIL}`);
    expect(buttonIn(row('google'), DISCONNECT_GOOGLE)?.disabled).toBe(false);
    expect(buttonIn(row('google'), CONNECT_GOOGLE)).toBeUndefined();
  });

  it('back with a ticket but no verifier in this tab: nothing is confirmed, and the person is told to connect again', async () => {
    server = { me: account({ password: true, google: null }), google: true };
    await open('/settings/profile?google_link_ticket=T-123');

    expect(sent('/auth/google/link/confirm', 'POST')).toEqual([]);
    expect(address).toBe('/settings/profile');
    expect(toast.error).toHaveBeenCalledWith("Couldn't connect Google", expect.stringMatching(/connect Google again/));
    expect(row('google')?.textContent).toContain('Not connected');
  });

  it('back with google_error: the reason is said, the verifier dropped, and the address cleaned', async () => {
    server = { me: account({ password: true, google: null }), google: true };
    sessionStorage.setItem(GOOGLE_LINK_VERIFIER_KEY, 'v'.repeat(43));
    await open('/settings/profile?google_error=GOOGLE_CANCELLED');

    expect(toast.error).toHaveBeenCalledWith("Couldn't connect Google", 'You cancelled at Google — nothing was connected.');
    expect(sessionStorage.getItem(GOOGLE_LINK_VERIFIER_KEY)).toBeNull();
    expect(address).toBe('/settings/profile');
    expect(sent('/auth/google/link/confirm', 'POST')).toEqual([]);
  });

  it("a refused confirmation says the server's reason and connects nothing", async () => {
    const reason = 'This Google account is already linked to another Orbit account — disconnect it there first, or ask an administrator';
    server = {
      me: account({ password: true, google: null }),
      google: true,
      confirm: () => Promise.reject(new ApiError(reason, 409, 'GOOGLE_ALREADY_LINKED')),
    };
    sessionStorage.setItem(GOOGLE_LINK_VERIFIER_KEY, 'v'.repeat(43));
    await open('/settings/profile?google_link_ticket=T-123');

    expect(toast.error).toHaveBeenCalledWith("Couldn't connect Google", reason);
    expect(row('google')?.textContent).toContain('Not connected');
    expect(buttonIn(row('google'), CONNECT_GOOGLE)).toBeTruthy();
  });

  it('Disconnect asks first, then unlinks with DELETE /auth/google/link, and the card offers Connect Google again', async () => {
    server = { me: account({ password: true, google: { email: GOOGLE_EMAIL } }), google: true };
    await open();
    expect(row('google')?.textContent).toContain(`Connected as ${GOOGLE_EMAIL}`);

    await click(buttonIn(row('google'), DISCONNECT_GOOGLE), 'Disconnect');
    expect(confirmDialog()?.querySelector('.orbit-overlay-title')?.textContent).toContain('Disconnect Google?');
    expect(confirmDialog()?.textContent).toContain(GOOGLE_EMAIL);
    expect(sent('/auth/google/link', 'DELETE')).toEqual([]);
    await click(buttonIn(confirmDialog()?.querySelector('.orbit-overlay-footer'), DISCONNECT_GOOGLE), 'the dialog\'s Disconnect');

    expect(sent('/auth/google/link', 'DELETE')).toHaveLength(1);
    expect(toast.success).toHaveBeenCalledWith('Google disconnected');
    expect(row('google')?.textContent).toContain('Not connected');
    expect(buttonIn(row('google'), CONNECT_GOOGLE)).toBeTruthy();
    expect(row('password')?.textContent).toContain('Set');
  });

  it('an account without a password: Set password in place of Change, and Disconnect is off with the reason', async () => {
    server = { me: account({ password: false, google: { email: GOOGLE_EMAIL } }), google: true };
    await open();

    expect(cardTitles()).toEqual(['Basic information', SIGN_IN_METHODS_TITLE]);
    expect(row('password')?.textContent).toContain('Not set');
    expect(buttonIn(row('password'), CHANGE_PASSWORD_BUTTON)).toBeUndefined();
    expect(buttonIn(row('password'), SET_PASSWORD_BUTTON)).toBeTruthy();
    expect(row('password')?.textContent).toContain('you sign in with Google');
    expect(buttonIn(row('google'), DISCONNECT_GOOGLE)?.disabled).toBe(true);
    expect(row('google')?.textContent).toContain(GOOGLE_ONLY_WAY_IN);
  });

  const setDialog = () => document.body.querySelector<HTMLElement>('.set-password-dialog[data-open]');
  async function choose(first: string, second = first): Promise<void> {
    const inputs = [...setDialog()!.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    expect(inputs).toHaveLength(2);
    for (const [i, value] of [first, second].entries()) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[i], value);
        inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await act(async () => setDialog()!.querySelector('form')!.requestSubmit());
    await settle();
  }
  const googleOnly = () => account({ password: false, google: { email: GOOGLE_EMAIL } });

  it('Set password goes to Google first, with the challenge of a verifier kept in this tab', async () => {
    server = { me: googleOnly(), google: true };
    await open();
    await click(buttonIn(row('password'), SET_PASSWORD_BUTTON), 'Set password');
    await act(() => vi.waitFor(() => expect(sentTo).toEqual([AUTHORIZATION_URL])));

    const verifier = sessionStorage.getItem(GOOGLE_PASSWORD_VERIFIER_KEY)!;
    expect(sent('/auth/google/password', 'POST')[0]?.body).toEqual({
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    expect(setDialog()).toBeNull();
  });

  it('back from Google with a password ticket: the address is cleaned, the dialog checks the two passwords, and the account then has one', async () => {
    server = { me: googleOnly(), google: true };
    sessionStorage.setItem(GOOGLE_PASSWORD_VERIFIER_KEY, 'v'.repeat(43));
    await open('/settings/profile?google_password_ticket=T-9');
    expect(address).toBe('/settings/profile');
    expect(sessionStorage.getItem(GOOGLE_PASSWORD_VERIFIER_KEY)).toBeNull();
    expect(setDialog()?.textContent).toContain('ada@example.com');

    await choose('new-secret', 'other-secret');
    expect(setDialog()?.textContent).toContain('Passwords do not match');
    expect(sent('/auth/google/password/confirm', 'POST')).toEqual([]);

    await choose('new-secret');
    expect(sent('/auth/google/password/confirm', 'POST').map((r) => r.body)).toEqual([
      { ticket: 'T-9', codeVerifier: 'v'.repeat(43), newPassword: 'new-secret' },
    ]);
    expect(setDialog()).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Password set');
    expect(buttonIn(row('password'), CHANGE_PASSWORD_BUTTON)).toBeTruthy();
    expect(buttonIn(row('google'), DISCONNECT_GOOGLE)?.disabled).toBe(false);
  });

  it('a refusal spent the ticket, so the dialog closes and says why; a failure that never reached it can be tried again', async () => {
    server = { me: googleOnly(), google: true, setPassword: () => Promise.reject(new Error('Network error')) };
    sessionStorage.setItem(GOOGLE_PASSWORD_VERIFIER_KEY, 'v'.repeat(43));
    await open('/settings/profile?google_password_ticket=T-9');
    await choose('new-secret');
    expect(setDialog()?.textContent).toContain('Network error');

    server.setPassword = () => Promise.reject(new ApiError('confirm with Google again', 400, 'GOOGLE_FLOW_MISMATCH'));
    await choose('new-secret');
    expect(setDialog()).toBeNull();
    expect(toast.error).toHaveBeenCalledWith("Couldn't set the password", 'confirm with Google again');
    expect(buttonIn(row('password'), SET_PASSWORD_BUTTON)).toBeTruthy();
  });

  it('back with another Google account, or in a tab that started nothing: the reason is said and no dialog opens', async () => {
    server = { me: googleOnly(), google: true };
    await open('/settings/profile?google_password_error=GOOGLE_ACCOUNT_MISMATCH');
    expect(toast.error).toHaveBeenCalledWith("Couldn't set the password", expect.stringMatching(/isn't the Google account/));
    expect(address).toBe('/settings/profile');
    expect(setDialog()).toBeNull();
    const first = root;
    root = null;
    await act(async () => first?.unmount());

    await open('/settings/profile?google_password_ticket=T-9');
    expect(toast.error).toHaveBeenLastCalledWith("Couldn't set the password", expect.stringMatching(/another browser/));
    expect(setDialog()).toBeNull();
  });

  it('without Google to confirm with, no Set password: an administrator sets it', async () => {
    server = { me: googleOnly(), google: false };
    await open();
    expect(row('password')?.querySelectorAll('button')).toHaveLength(0);
    expect(row('password')?.textContent).toContain('An administrator can set one for you');
  });

  it('with a password, the Password row offers Change and the page has no password form of its own', async () => {
    server = { me: account({ password: true, google: null }), google: true };
    await open();
    expect(cardTitles()).toEqual(['Basic information', SIGN_IN_METHODS_TITLE]);
    expect(buttonIn(row('password'), CHANGE_PASSWORD_BUTTON)).toBeTruthy();
    expect(container.querySelectorAll('input[type="password"]')).toHaveLength(0);
  });

  it('until the server says whether Google sign-in is on, a linked account is shown its link, offered nothing, and not told it is off', async () => {
    server = { me: account({ password: true, google: { email: GOOGLE_EMAIL } }), google: null };
    await open();
    expect(row('google')?.textContent).toContain(`Connected as ${GOOGLE_EMAIL}`);
    expect(row('google')?.textContent).not.toContain(GOOGLE_OFF);
    expect(row('google')?.querySelectorAll('button')).toHaveLength(0);
  });

  it('Google sign-in off: an ordinary account sees the Password row alone, Change on it; a linked one sees its link and no Google button', async () => {
    server = { me: account({ password: true, google: null }), google: false };
    await open();
    expect(cardTitles()).toEqual(['Basic information', SIGN_IN_METHODS_TITLE]);
    expect(row('google')).toBeNull();
    expect(buttonIn(row('password'), CHANGE_PASSWORD_BUTTON)).toBeTruthy();
    const first = root;
    root = null;
    await act(async () => first?.unmount());

    server = { me: account({ password: true, google: { email: GOOGLE_EMAIL } }), google: false };
    await open();
    expect(row('google')?.textContent).toContain(`Connected as ${GOOGLE_EMAIL}`);
    expect(row('google')?.textContent).toContain(GOOGLE_OFF);
    expect(row('google')?.querySelectorAll('button')).toHaveLength(0);
  });
});
