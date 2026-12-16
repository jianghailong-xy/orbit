// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginPage, REMEMBERED_EMAIL_KEY } from './LoginPage';

/**
 * The login page remembers the email of the last password sign-in and, when it has one, starts
 * in the password field. It never keeps the password.
 */

let loginStatus: number;
let container: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  loginStatus = 200;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const [status, body] =
        url === '/api/auth/login'
          ? loginStatus === 200
            ? [200, { accessToken: 'access-token', refreshToken: 'refresh-token' }]
            : [401, { statusCode: 401, message: 'Invalid email or password' }]
          : [404, { statusCode: 404, message: `Cannot GET ${url}` }];
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }),
  );
  // A successful sign-in leaves the page; keep jsdom where it is.
  const real = window.location;
  vi.stubGlobal(
    'location',
    new Proxy({} as Location, {
      get: (_, key) => {
        const value: unknown = Reflect.get(real, key, real);
        return typeof value === 'function' ? value.bind(real) : value;
      },
      set: (_, key, value) => (key === 'href' ? true : Reflect.set(real, key, value, real)),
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
});

async function open(): Promise<void> {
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

const emailInput = () => container.querySelector<HTMLInputElement>('input[name="email"]')!;
const passwordInput = () => container.querySelector<HTMLInputElement>('input[name="password"]')!;

function type(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function signIn(email: string, password: string): Promise<void> {
  type(emailInput(), email);
  type(passwordInput(), password);
  await act(async () => {
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await settle();
}

describe('LoginPage remembered email', () => {
  it('starts empty, in the email field, when nothing is remembered', async () => {
    await open();
    expect(emailInput().value).toBe('');
    expect(document.activeElement).toBe(emailInput());
  });

  it('prefills the remembered email and starts in the password field', async () => {
    localStorage.setItem(REMEMBERED_EMAIL_KEY, 'you@example.com');
    await open();
    expect(emailInput().value).toBe('you@example.com');
    expect(passwordInput().value).toBe('');
    expect(document.activeElement).toBe(passwordInput());
  });

  it('remembers the email of a successful sign-in, and never the password', async () => {
    await open();
    await signIn('me@example.com', 'hunter2-secret');
    expect(localStorage.getItem(REMEMBERED_EMAIL_KEY)).toBe('me@example.com');
    const stored = Object.keys(localStorage).map((key) => localStorage.getItem(key) ?? '');
    expect(stored.some((value) => value.includes('hunter2-secret'))).toBe(false);
  });

  it('does not remember an email that failed to sign in', async () => {
    localStorage.setItem(REMEMBERED_EMAIL_KEY, 'you@example.com');
    loginStatus = 401;
    await open();
    await signIn('typo@example.com', 'wrong');
    expect(localStorage.getItem(REMEMBERED_EMAIL_KEY)).toBe('you@example.com');
  });
});
