// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginPage, REMEMBERED_EMAIL_KEY } from './LoginPage';

type Answer = { status: number; body: unknown };

const SESSION = { accessToken: 'access-token', refreshToken: 'refresh-token', user: { id: 'u1' } };

let methods: Answer;
let signupSendCode: Answer;
let signupVerify: Answer;
let resetSendCode: Answer;
let resetVerify: Answer;
let requests: Array<{ url: string; method: string; body: unknown }>;
let container: HTMLDivElement;
let root: Root | null = null;

const ok = (body: unknown): Answer => ({ status: 200, body });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  sessionStorage.clear();
  requests = [];
  methods = ok({
    password: true,
    google: false,
    googleSignup: false,
    emailSignup: true,
    passwordReset: true,
  });
  signupSendCode = ok({ sent: true });
  signupVerify = ok(SESSION);
  resetSendCode = ok({ sent: true });
  resetVerify = ok(SESSION);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      requests.push({
        url,
        method: init.method ?? 'GET',
        body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      const answer =
        url === '/api/auth/methods'
          ? methods
          : url === '/api/auth/signup/send-code'
            ? signupSendCode
            : url === '/api/auth/signup/verify'
              ? signupVerify
              : url === '/api/auth/password-reset/send-code'
                ? resetSendCode
                : url === '/api/auth/password-reset/verify'
                  ? resetVerify
                  : { status: 404, body: { statusCode: 404, message: `Cannot ${init.method ?? 'GET'} ${url}` } };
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

async function settle(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function open(path = '/login'): Promise<void> {
  window.history.replaceState(null, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<LoginPage />));
  await settle();
}

function recordNavigation(): string[] {
  const real = window.location;
  const hrefs: string[] = [];
  vi.stubGlobal(
    'location',
    new Proxy({} as Location, {
      get: (_, key) => {
        const value: unknown = Reflect.get(real, key, real);
        return typeof value === 'function' ? value.bind(real) : value;
      },
      set: (_, key, value) => {
        if (key !== 'href') return Reflect.set(real, key, value, real);
        hrefs.push(String(value));
        return true;
      },
    }),
  );
  return hrefs;
}

function type(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const buttonByText = (label: string): HTMLButtonElement | undefined =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);

describe('LoginPage email sign-up and forgot password', () => {
  it('hides Create an account and Forgot password? when /auth/methods turns them off', async () => {
    methods = ok({ password: true, google: false, googleSignup: false, emailSignup: false, passwordReset: false });
    await open('/login');
    expect(buttonByText('Create an account')).toBeUndefined();
    expect(buttonByText('Forgot password?')).toBeUndefined();
  });

  it('offers email sign-up and forgot password on orbitd.work while hiding Apple and Google', async () => {
    vi.stubGlobal('location', new URL('https://orbitd.work/login'));
    methods = ok({
      password: true,
      google: true,
      googleSignup: true,
      apple: true,
      appleWeb: true,
      appleSignup: true,
      emailSignup: true,
      passwordReset: true,
    });
    await open('/login');
    expect(buttonByText('Create an account')).toBeTruthy();
    expect(buttonByText('Forgot password?')).toBeTruthy();
    expect(container.textContent).not.toContain('Google');
    expect(container.textContent).not.toContain('Apple');
  });

  it('completes the two-step email sign-up flow with a 6-digit verification code and preserves next', async () => {
    const sentTo = recordNavigation();
    await open('/login?next=%2Fenroll%3Fcode%3DABC');

    const createLink = buttonByText('Create an account');
    expect(createLink).toBeTruthy();
    await act(async () => createLink!.click());
    await settle();

    expect(container.querySelector('h1')?.textContent).toBe('Create your account');
    type(container.querySelector<HTMLInputElement>('input[name="name"]')!, 'Ada Lovelace');
    type(container.querySelector<HTMLInputElement>('input[name="email"]')!, 'ada@example.com');
    type(container.querySelector<HTMLInputElement>('input[name="password"]')!, 'short');

    await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Password must be at least 6 characters');
    expect(requests.filter((r) => r.url === '/api/auth/signup/send-code')).toHaveLength(0);

    type(container.querySelector<HTMLInputElement>('input[name="password"]')!, 'ada-secret-123');
    await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    await settle();

    expect(requests.find((r) => r.url === '/api/auth/signup/send-code')?.body).toEqual({
      email: 'ada@example.com',
    });
    expect(container.querySelector('h1')?.textContent).toBe('Check your email');

    // Pasting spaces or non-digits normalizes to the 6 digits.
    const codeInput = container.querySelector<HTMLInputElement>('input[name="code"]')!;
    type(codeInput, ' 482 910 ');
    expect(codeInput.value).toBe('482910');

    await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    await settle();

    expect(requests.find((r) => r.url === '/api/auth/signup/verify')?.body).toEqual({
      email: 'ada@example.com',
      code: '482910',
      password: 'ada-secret-123',
      name: 'Ada Lovelace',
    });
    expect(localStorage.getItem('orbit_token')).toBe(SESSION.accessToken);
    expect(localStorage.getItem(REMEMBERED_EMAIL_KEY)).toBe('ada@example.com');
    expect(sentTo).toEqual(['/enroll?code=ABC']);
  });

  it('completes the two-step forgot-password flow and signs straight in', async () => {
    const sentTo = recordNavigation();
    await open('/login');

    type(container.querySelector<HTMLInputElement>('input[name="email"]')!, 'ada@example.com');
    const forgot = buttonByText('Forgot password?');
    expect(forgot).toBeTruthy();
    await act(async () => forgot!.click());
    await settle();

    expect(container.querySelector('h1')?.textContent).toBe('Reset your password');
    // Keeps the email the visitor already typed on Sign In.
    expect(container.querySelector<HTMLInputElement>('input[name="email"]')!.value).toBe('ada@example.com');

    await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    await settle();

    expect(requests.find((r) => r.url === '/api/auth/password-reset/send-code')?.body).toEqual({
      email: 'ada@example.com',
    });

    type(container.querySelector<HTMLInputElement>('input[name="code"]')!, '901234');
    type(container.querySelector<HTMLInputElement>('input[name="newPassword"]')!, 'new-password-456');

    await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    await settle();

    expect(requests.find((r) => r.url === '/api/auth/password-reset/verify')?.body).toEqual({
      email: 'ada@example.com',
      code: '901234',
      newPassword: 'new-password-456',
    });
    expect(localStorage.getItem('orbit_token')).toBe(SESSION.accessToken);
    expect(sentTo).toEqual(['/']);
  });
});
