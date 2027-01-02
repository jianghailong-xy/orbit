// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginPage } from './LoginPage';

/**
 * Signing in with Apple on the web login page (aligned with iPhone's LoginView.swift): the button
 * shows only where GET /api/auth/methods says `appleWeb: true`, above Continue with Google when
 * both are on; pressing it keeps a PKCE verifier and `next` in this tab and leaves for
 * /api/auth/apple/start; Apple's callback returns to /login with `apple_ticket` or `apple_error`.
 */

type Answer = { status: number; body: unknown } | 'network down';

const SESSION = { accessToken: 'access-token', refreshToken: 'refresh-token', user: { id: 'u1' } };
const STARTED_KEY = 'orbit_apple_sign_in';
const NEXT = '/enroll?code=WXYZ4-8K2QP';
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';

let methods: Answer;
let exchange: Answer;
let passwordLogin: Answer;
let requests: Array<{ url: string; method: string; body: unknown; addressBar: string }>;
let container: HTMLDivElement;
let root: Root | null = null;

const ok = (body: unknown): Answer => ({ status: 200, body });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  sessionStorage.clear();
  requests = [];
  methods = ok({ password: true, google: false, googleSignup: false, apple: true, appleWeb: true, appleSignup: false });
  exchange = ok(SESSION);
  passwordLogin = ok(SESSION);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      requests.push({
        url,
        method: init.method ?? 'GET',
        body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
        addressBar: location.pathname + location.search,
      });
      const answer =
        url === '/api/auth/methods'
          ? methods
          : url === '/api/auth/apple/exchange'
            ? exchange
            : url === '/api/auth/login'
              ? passwordLogin
              : { status: 404, body: { statusCode: 404, message: `Cannot GET ${url}` } };
      if (answer === 'network down') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    root = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function open(path: string): Promise<void> {
  window.history.replaceState(null, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<LoginPage />));
  await settle();
}

async function settle(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !done(); i += 1) await settle(1);
  expect(done(), what).toBe(true);
}

function recordNavigation(): { assigned: string[]; href: string[] } {
  const real = window.location;
  const sent = { assigned: [] as string[], href: [] as string[] };
  vi.stubGlobal(
    'location',
    new Proxy({} as Location, {
      get: (_, key) => {
        if (key === 'assign') return (url: string | URL) => sent.assigned.push(String(url));
        const value: unknown = Reflect.get(real, key, real);
        return typeof value === 'function' ? value.bind(real) : value;
      },
      set: (_, key, value) => {
        if (key !== 'href') return Reflect.set(real, key, value, real);
        sent.href.push(String(value));
        return true;
      },
    }),
  );
  return sent;
}

const appleButton = (): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find(
    (button) => (button.textContent ?? '').trim() === 'Continue with Apple',
  );
const googleButton = (): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find(
    (button) => (button.textContent ?? '').trim() === 'Continue with Google',
  );
const signupLine = (): Element | undefined =>
  [...container.querySelectorAll('p')].find((p) => p.textContent?.includes('New to Orbit?'));
const alertText = (): string | null => container.querySelector('[role="alert"]')?.textContent ?? null;
const addressBar = (): string => window.location.pathname + window.location.search;
const exchanges = () => requests.filter((request) => request.url === '/api/auth/apple/exchange');
const signedIn = (): boolean => localStorage.getItem('orbit_token') !== null;
const s256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

function startedHere(started: { verifier: string; next: string | null }): void {
  sessionStorage.setItem(STARTED_KEY, JSON.stringify(started));
}

async function pressApple(): Promise<void> {
  const button = appleButton();
  expect(button, 'the Continue with Apple button').toBeTruthy();
  await act(async () => button!.click());
}

describe('the Continue with Apple button', () => {
  it('is not offered when appleWeb is false, even when native apple is true', async () => {
    methods = ok({ password: true, google: false, googleSignup: false, apple: true, appleWeb: false, appleSignup: true });
    await open('/login');

    expect(appleButton()).toBeUndefined();
    expect(signupLine()).toBeUndefined();
    expect(container.textContent).not.toContain('Apple');
  });

  it('is offered above Continue with Google when both are on, matching iPhone order', async () => {
    methods = ok({ password: true, google: true, googleSignup: false, apple: true, appleWeb: true, appleSignup: false });
    await open('/login');

    const apple = appleButton();
    const google = googleButton();
    expect(apple).toBeTruthy();
    expect(google).toBeTruthy();
    expect(apple!.type).toBe('button');
    expect(apple!.className).toContain('login-apple');
    expect(apple!.querySelector('svg.login-apple-mark')).toBeTruthy();
    const submit = container.querySelector('button[type="submit"]')!;
    expect(submit.compareDocumentPosition(apple!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(apple!.compareDocumentPosition(google!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(signupLine()).toBeUndefined();
  });

  it('matches iPhone signup lines for Apple only, Google only, and both', async () => {
    methods = ok({ password: true, google: false, googleSignup: false, apple: true, appleWeb: true, appleSignup: true });
    await open('/login');
    expect(signupLine()?.textContent).toBe('New to Orbit? Sign in with Apple to create an account.');

    await act(async () => root!.unmount());
    root = null;
    container.remove();

    methods = ok({ password: true, google: true, googleSignup: true, apple: true, appleWeb: true, appleSignup: true });
    await open('/login');
    expect(signupLine()?.textContent).toBe('New to Orbit? Continue with Apple or Google to create an account.');
  });

  it.each(['orbitd.work', 'www.orbitd.work'])('hides both Apple and Google sign-in on %s', async (host) => {
    vi.stubGlobal('location', new URL(`https://${host}/login`));
    methods = ok({ password: true, google: true, googleSignup: true, apple: true, appleWeb: true, appleSignup: true });
    await open('/login');

    expect(requests.map((request) => request.url)).toEqual(['/api/auth/methods']);
    expect(container.querySelector('input[type="password"]')).toBeTruthy();
    expect(container.querySelector('.login-or')).toBeNull();
    expect(appleButton()).toBeUndefined();
    expect(googleButton()).toBeUndefined();
    expect(signupLine()).toBeUndefined();
    expect(container.textContent).not.toContain('Apple');
    expect(container.textContent).not.toContain('Google');
  });

  it.each(['orbitd.io', 'sub.orbitd.work', 'orbitd.work.example'])(
    'still offers Apple and Google on %s when enabled',
    async (host) => {
      vi.stubGlobal('location', new URL(`https://${host}/login`));
      methods = ok({ password: true, google: true, googleSignup: true, apple: true, appleWeb: true, appleSignup: true });
      await open('/login');

      expect(appleButton()).toBeTruthy();
      expect(googleButton()).toBeTruthy();
      expect(signupLine()?.textContent).toBe('New to Orbit? Continue with Apple or Google to create an account.');
    },
  );
});

describe('pressing Continue with Apple', () => {
  it('keeps a verifier and next in this tab and leaves for /api/auth/apple/start with the S256 challenge', async () => {
    await open(`/login?next=${encodeURIComponent(NEXT)}`);
    const sent = recordNavigation();
    await pressApple();
    await until(() => sent.assigned.length > 0, 'the browser sent on to Apple');

    const started = JSON.parse(sessionStorage.getItem(STARTED_KEY)!) as { verifier: string; next: string | null };
    expect(started.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(started.next).toBe(NEXT);
    expect(sent.assigned).toEqual([`/api/auth/apple/start?client=web&code_challenge=${s256(started.verifier)}`]);
    expect(sent.href).toEqual([]);
    expect(signedIn()).toBe(false);
  });

  it('resets busy state when restored from back/forward cache (pageshow)', async () => {
    await open('/login');
    const sent = recordNavigation();
    await pressApple();
    await until(() => sent.assigned.length === 1, 'the first start');

    expect(appleButton()!.getAttribute('aria-busy')).toBe('true');
    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    await act(async () => window.dispatchEvent(restored));
    expect(appleButton()!.getAttribute('aria-busy')).toBeNull();
  });

  it('can be pressed again when Safari’s Apple sheet is closed and the page never left', async () => {
    await open('/login');
    const sent = recordNavigation();
    await pressApple();
    await until(() => sent.assigned.length === 1, 'the first start');
    expect(appleButton()!.getAttribute('aria-busy')).toBe('true');

    // No pageshow or any other event: closing the sheet tells the page nothing.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3100));
    });
    expect(appleButton()!.getAttribute('aria-busy')).toBeNull();

    await pressApple();
    await until(() => sent.assigned.length === 2, 'the second start');
  });

  it('shows an actionable error when WebCrypto is unavailable (off HTTPS)', async () => {
    await open('/login');
    const sent = recordNavigation();
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes });
    await pressApple();
    await until(() => alertText() !== null, 'an error shown');

    expect(alertText()).toBe(
      "Couldn't start Sign in with Apple in this browser. Make sure Orbit is open over HTTPS, then try again.",
    );
    expect(sent.assigned).toEqual([]);
    expect(sessionStorage.getItem(STARTED_KEY)).toBeNull();
  });
});

describe('back from Apple with a ticket', () => {
  it('clears the URL, exchanges the ticket with this tab’s verifier, and goes on to next signed in', async () => {
    startedHere({ verifier: VERIFIER, next: NEXT });
    const sent = recordNavigation();
    await open('/login?apple_ticket=T1');
    await until(() => sent.href.length > 0, 'the signed-in page sent on');

    expect(exchanges()).toEqual([
      {
        url: '/api/auth/apple/exchange',
        method: 'POST',
        body: { ticket: 'T1', codeVerifier: VERIFIER },
        addressBar: `/login?next=${encodeURIComponent(NEXT)}`,
      },
    ]);
    expect(localStorage.getItem('orbit_token')).toBe(SESSION.accessToken);
    expect(localStorage.getItem('orbit_refresh')).toBe(SESSION.refreshToken);
    expect(sent.href).toEqual([NEXT]);
    expect(sessionStorage.getItem(STARTED_KEY)).toBeNull();
  });

  it('burns a ticket from another tab without signing in', async () => {
    const sent = recordNavigation();
    await open('/login?apple_ticket=T2');
    await until(() => alertText() !== null, 'an error shown');

    expect(exchanges()).toHaveLength(1);
    expect(exchanges()[0].body).toEqual({ ticket: 'T2', codeVerifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(alertText()).toBe(
      "This Sign in with Apple didn't start in this browser tab, so it can't finish here. Continue with Apple again from this page.",
    );
    expect(signedIn()).toBe(false);
    expect(sent.href).toEqual([]);
    expect(addressBar()).toBe('/login');
  });

  const refusals: Array<[name: string, status: number, code: string | undefined, sentence: string]> = [
    [
      'APPLE_FLOW_MISMATCH',
      400,
      'APPLE_FLOW_MISMATCH',
      'This Sign in with Apple expired or was already used. Continue with Apple again from this page.',
    ],
    [
      'APPLE_NOT_CONFIGURED',
      404,
      'APPLE_NOT_CONFIGURED',
      'Sign in with Apple is turned off on this Orbit server. Sign in with your email and password, or ask an administrator to turn it on.',
    ],
    [
      'APPLE_EMAIL_MISSING',
      403,
      'APPLE_EMAIL_MISSING',
      "Apple didn't share an email address for this Apple ID. Sign in with your password or Google instead.",
    ],
    [
      'APPLE_ACCOUNT_NOT_FOUND',
      403,
      'APPLE_ACCOUNT_NOT_FOUND',
      'No Orbit account uses this Apple ID yet. Ask an administrator to create one for your email address, or sign in another way.',
    ],
    [
      'APPLE_EMAIL_NOT_AUTHORITATIVE',
      403,
      'APPLE_EMAIL_NOT_AUTHORITATIVE',
      "Apple can't confirm that this email address is still yours. Sign in with your password or Google instead.",
    ],
    [
      'ACCOUNT_DISABLED',
      403,
      'ACCOUNT_DISABLED',
      'This Orbit account is disabled. Ask an administrator to enable it again.',
    ],
    [
      'rate limit (429)',
      429,
      undefined,
      'Too many Apple sign-ins from your network. Wait a minute, then continue with Apple again.',
    ],
  ];

  it.each(refusals)('refused with %s: shows guidance, keeps next, signs nobody in', async (_, status, code, sentence) => {
    exchange = {
      status,
      body: code === undefined ? { statusCode: status, message: 'slow down' } : { code, message: 'server text' },
    };
    startedHere({ verifier: VERIFIER, next: NEXT });
    const sent = recordNavigation();
    await open('/login?apple_ticket=T3');
    await until(() => alertText() !== null, 'an error shown');

    expect(alertText()).toBe(sentence);
    expect(signedIn()).toBe(false);
    expect(sent.href).toEqual([]);
    expect(addressBar()).toBe(`/login?next=${encodeURIComponent(NEXT)}`);
  });
});

describe('back from Apple with apple_error', () => {
  const failures: Array<[code: string, sentence: string]> = [
    ['APPLE_CANCELLED', 'Sign in with Apple was cancelled. Continue with Apple to try again, or sign in with your password.'],
    ['APPLE_FLOW_EXPIRED', 'That Sign in with Apple expired or was finished in a different browser. Continue with Apple again from this page.'],
    ['APPLE_SIGN_IN_FAILED', "Orbit couldn't confirm your sign-in with Apple. Try again in a moment, or sign in with your password."],
    ['APPLE_RATE_LIMITED', 'Too many Apple sign-ins from your network. Wait a minute, then continue with Apple again.'],
    ['APPLE_SIGN_IN_BUSY', 'Too many Apple sign-ins are in progress on this Orbit server. Wait a few minutes, then continue with Apple again, or sign in with your password.'],
    ['UNKNOWN_CODE', "Couldn't sign in with Apple. Continue with Apple to try again, or sign in with your password."],
  ];

  it.each(failures)('%s: shows guidance, exchanges nothing, clears address bar', async (code, sentence) => {
    startedHere({ verifier: VERIFIER, next: NEXT });
    await open(`/login?apple_error=${code}`);
    await until(() => alertText() !== null, 'an error shown');

    expect(alertText()).toBe(sentence);
    expect(exchanges()).toEqual([]);
    expect(signedIn()).toBe(false);
    expect(addressBar()).toBe(`/login?next=${encodeURIComponent(NEXT)}`);
    expect(sessionStorage.getItem(STARTED_KEY)).toBeNull();
  });
});
