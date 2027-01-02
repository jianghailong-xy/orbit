// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';

/**
 * Admin → Sign-in (docs/google-sign-in-design.md §7.1): the Google OAuth client and the sign-up
 * policy, saved with PUT /admin/sign-in/google and read back with GET. The secret is written, never
 * read: the field is always empty and only says whether one is saved, and whether the key in force can
 * still decrypt it — a rotation turns that answer into a warning asking for the secret again, not into
 * an On badge. A save that leaves it
 * empty keeps the saved one. Choosing open sign-up says that any Google account can open an account
 * here; the redirect URI to register is shown with a Copy button. Over a stand-in for the server that
 * keeps the setting the way SignInProvidersService does.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api } = await import('../api');
const {
  AdminSignInPage,
  EMAIL_CHANNEL_OFF_WARNING,
  EMAIL_OPEN_SIGNUP_WARNING,
  INCOMPLETE_WARNING,
  OPEN_SIGNUP_WARNING,
  SECRET_UNREADABLE_WARNING,
} = await import('./AdminSignInPage');

const REDIRECT_URI = 'https://orbit.example.com/api/auth/google/callback';
const SECRET = 'GOCSPX-never-shown-again';

/** The `sign_in_provider` row the stand-in keeps: the secret as stored, which no answer carries. */
let stored: { enabled: boolean; clientId: string; secret: string; signupPolicy: 'EXISTING_ACCOUNTS' | 'OPEN' } | null;
let emailStored: { allowSignup: boolean; emailChannelOn: boolean };
let readable: boolean;
/** The row holds a secret the key in force cannot decrypt: what rotating PROVIDER_SECRET_KEY leaves. */
let secretUnreadable: boolean;
let puts: unknown[];
let emailPuts: unknown[];
let container: HTMLDivElement | null = null;
let root: Root | null = null;

const settings = () => ({
  enabled: stored?.enabled ?? false,
  clientId: stored?.clientId ?? '',
  hasSecret: (stored?.secret ?? '') !== '',
  secretUnreadable,
  signupPolicy: stored?.signupPolicy ?? 'EXISTING_ACCOUNTS',
  redirectUri: REDIRECT_URI,
});

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function click(element: Element | null | undefined, what: string): Promise<void> {
  expect(element, `${what} is on screen`).toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

/** A full pointer press, as Base UI's list takes one to pick an option. */
async function press(element: HTMLElement | null | undefined, what: string): Promise<void> {
  expect(element, `${what} is on screen`).toBeTruthy();
  await act(async () => {
    const init = { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 };
    element!.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' }));
    element!.dispatchEvent(new MouseEvent('mousedown', init));
    element!.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerType: 'mouse' }));
    element!.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
    element!.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
  });
  await settle();
}

async function type(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** The page as a fresh visit draws it: a new query client, so everything it shows is read from the server. */
async function open(): Promise<void> {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/admin/sign-in']}>
        <QueryClientProvider client={client}>
          <AdminSignInPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

const field = (label: string) => {
  const forId = [...container!.querySelectorAll('label')].find((l) => l.textContent === label)?.htmlFor;
  return forId ? container!.querySelector<HTMLInputElement>(`[id="${forId}"]`) : null;
};
const switchControl = () => container!.querySelector<HTMLElement>('[role="switch"]');
/** Who can sign in with Google: the picker in its row. */
const policy = () => container!.querySelector<HTMLElement>('[role="combobox"]');
async function choosePolicy(label: string): Promise<void> {
  await click(policy(), 'the sign-up picker');
  await press([...document.body.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((o) => o.textContent === label), label);
}
const status = () => container!.querySelector('.settings-section-action')?.textContent;
const button = (label: string) => [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const fn of Object.values(toast)) fn.mockReset();
  stored = null;
  emailStored = { allowSignup: false, emailChannelOn: false };
  readable = true;
  secretUnreadable = false;
  puts = [];
  emailPuts = [];
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    if (path === '/admin/sign-in/google' && method === 'GET') {
      if (!readable) throw new ApiError('admin only', 403);
      return settings();
    }
    if (path === '/admin/sign-in/email' && method === 'GET') {
      if (!readable) throw new ApiError('admin only', 403);
      return { ...emailStored };
    }
    if (path === '/admin/sign-in/google' && method === 'PUT') {
      const body = options.body as { enabled: boolean; clientId: string; clientSecret?: string; signupPolicy: 'EXISTING_ACCOUNTS' | 'OPEN' };
      puts.push(structuredClone(body));
      stored = {
        enabled: body.enabled,
        clientId: body.clientId,
        secret: body.clientSecret ?? stored?.secret ?? '',
        signupPolicy: body.signupPolicy,
      };
      // A secret entered again is one the key in force wrote: readable from here on.
      if (body.clientSecret) secretUnreadable = false;
      return settings();
    }
    if (path === '/admin/sign-in/email' && method === 'PUT') {
      const body = options.body as { allowSignup: boolean };
      emailPuts.push(structuredClone(body));
      emailStored = { ...emailStored, allowSignup: body.allowSignup };
      return { ...emailStored };
    }
    if (path === '/auth/methods') return { password: true, google: false, googleSignup: false, emailSignup: false, passwordReset: false };
    throw new Error(`the stand-in server has no ${method} ${path}`);
  });
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Admin → Sign-in', { timeout: 60_000 }, () => {
  it('reads the saved setting: Off, no client yet, a secret field that says none is saved, existing accounts only, and the redirect URI to register', async () => {
    await open();
    expect(status()).toBe('Off');
    expect(switchControl()?.getAttribute('aria-checked')).toBe('false');
    expect(field('Client ID')?.value).toBe('');
    expect(field('Client secret')?.type).toBe('password');
    expect(field('Client secret')?.value).toBe('');
    expect(field('Client secret')?.placeholder).toBe('Paste the client secret');
    expect(policy()?.textContent).toContain('Existing accounts only');
    expect(container!.textContent).not.toContain(OPEN_SIGNUP_WARNING);
    expect(container!.querySelector('.admin-row-code')?.textContent).toBe(REDIRECT_URI);
    expect(button('Save')?.disabled).toBe(true);
  });

  it('saves the whole setting in one PUT, the secret only when typed, and reads back what the server holds — the secret never', async () => {
    await open();
    await click(switchControl(), 'the switch');
    expect(container!.textContent).toContain(INCOMPLETE_WARNING);
    await type(field('Client ID'), '  1234-abc.apps.googleusercontent.com ');
    await type(field('Client secret'), SECRET);
    await choosePolicy('Anyone with a Google account');
    expect(container!.querySelector('[role="note"]')?.textContent).toBe(OPEN_SIGNUP_WARNING);
    expect(container!.textContent).not.toContain(INCOMPLETE_WARNING);

    await click(button('Save'), 'Save');
    expect(puts).toEqual([
      { enabled: true, clientId: '1234-abc.apps.googleusercontent.com', signupPolicy: 'OPEN', clientSecret: SECRET },
    ]);
    expect(toast.success).toHaveBeenCalledWith('Sign-in settings saved');
    // What the server answered is what the page shows: on, and a secret saved but not shown.
    expect(status()).toBe('On');
    expect(field('Client secret')?.value).toBe('');
    expect(field('Client secret')?.placeholder).toBe('Saved — enter a new one to replace it');
    expect(container!.textContent).toContain('A secret is saved. It is never shown again; leave this empty to keep it.');
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(container!.innerHTML).not.toContain(SECRET);
    expect(button('Save')?.disabled).toBe(true);

    // A visit afterwards reads the same back.
    await open();
    expect(status()).toBe('On');
    expect(switchControl()?.getAttribute('aria-checked')).toBe('true');
    expect(field('Client ID')?.value).toBe('1234-abc.apps.googleusercontent.com');
    expect(policy()?.textContent).toContain('Anyone with a Google account');
    expect(container!.querySelector('[role="note"]')?.textContent).toBe(OPEN_SIGNUP_WARNING);
    expect(container!.innerHTML).not.toContain(SECRET);

    // A save without a secret keeps the saved one.
    await type(field('Client ID'), '5678-def.apps.googleusercontent.com');
    await choosePolicy('Existing accounts only');
    await click(button('Save'), 'Save');
    expect(puts[1]).toEqual({ enabled: true, clientId: '5678-def.apps.googleusercontent.com', signupPolicy: 'EXISTING_ACCOUNTS' });
    expect(stored?.secret).toBe(SECRET);
    expect(status()).toBe('On');
    expect(container!.textContent).not.toContain(OPEN_SIGNUP_WARNING);
  });

  it('a saved secret PROVIDER_SECRET_KEY can no longer decrypt is called that, and the page asks for the secret again', async () => {
    stored = {
      enabled: true,
      clientId: '1234-abc.apps.googleusercontent.com',
      secret: SECRET,
      signupPolicy: 'EXISTING_ACCOUNTS',
    };
    secretUnreadable = true;
    await open();

    // The switch still shows what is saved, but nothing on the page claims Google sign-in is working.
    expect(switchControl()?.getAttribute('aria-checked')).toBe('true');
    expect(status()).toBe('Off');
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe(SECRET_UNREADABLE_WARNING);
    expect(container!.textContent).toContain('usually because PROVIDER_SECRET_KEY changed');
    expect(container!.textContent).toContain('paste the client secret again and save');
    expect(field('Client secret')?.placeholder).toBe('Not readable — paste the client secret again');
    expect(container!.textContent).toContain('The saved secret cannot be decrypted. Paste the client secret again to replace it.');
    expect(container!.textContent).not.toContain('A secret is saved. It is never shown again; leave this empty to keep it.');
    expect(container!.innerHTML).not.toContain(SECRET);

    // Entering the secret again is the fix the warning asks for; the save answers it readable.
    await type(field('Client secret'), SECRET);
    await click(button('Save'), 'Save');
    expect(puts).toEqual([
      { enabled: true, clientId: '1234-abc.apps.googleusercontent.com', signupPolicy: 'EXISTING_ACCOUNTS', clientSecret: SECRET },
    ]);
    expect(status()).toBe('On');
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(field('Client secret')?.placeholder).toBe('Saved — enter a new one to replace it');
  });

  it('Copy puts the redirect URI on the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await open();
    await click(button('Copy'), 'Copy');
    expect(writeText).toHaveBeenCalledWith(REDIRECT_URI);
    expect(toast.success).toHaveBeenCalledWith('Redirect URI copied');
  });

  it('someone the server refuses sees why, and no form', async () => {
    readable = false;
    await open();
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain('admin only');
    expect(container!.querySelector('form')).toBeNull();
  });

  it('saves the Email & password sign-up switch and warns while outgoing email is off', async () => {
    await open();
    const switches = container!.querySelectorAll<HTMLElement>('[role="switch"]');
    const emailSwitch = switches[1];
    const sectionActions = container!.querySelectorAll('.settings-section-action');
    expect(emailSwitch?.getAttribute('aria-checked')).toBe('false');
    expect(sectionActions[1]?.textContent).toBe('Off');

    await click(emailSwitch, 'Allow email sign-up');
    expect(container!.textContent).toContain(EMAIL_OPEN_SIGNUP_WARNING);
    expect(container!.textContent).toContain(EMAIL_CHANNEL_OFF_WARNING);

    await click(button('Save'), 'Save');
    expect(emailPuts).toEqual([{ allowSignup: true }]);
    expect(puts).toEqual([]);
    // Saved on, but outgoing email is still off so the section badge stays Off.
    expect(container!.querySelectorAll('.settings-section-action')[1]?.textContent).toBe('Off');

    // Once Admin → Email is turned on, reloading shows Email & password On and Forgot password On.
    emailStored.emailChannelOn = true;
    await open();
    expect(container!.querySelectorAll('.settings-section-action')[1]?.textContent).toBe('On');
    expect(container!.textContent).not.toContain(EMAIL_CHANNEL_OFF_WARNING);
  });
});
