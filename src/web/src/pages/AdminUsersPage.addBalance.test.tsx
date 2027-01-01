// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminBillingAccountView, AdminBillingEntryPage } from '@orbit/shared';
import { ApiError } from '../api';

/**
 * Admin → Users · Add balance… menu item and shared dialog: shown right after Sandbox usage… only while
 * `billingAvailable` is true (desktop and phone), loads `/admin/accounts/billing` on demand, matches strictly by
 * `user.id`, handles loading/error/missing states without a sendable form, and keeps the shared dialog + "not known"
 * warning open when a lost answer is followed by failing re-reads.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));

const { api } = await import('../api');
const { AdminUsersPage } = await import('./AdminUsersPage');

let billingAvailable: boolean;
let sandboxesAvailable: boolean;
let phoneMode: boolean;
let accountsGetCount: number;
let accountsResponse: () => Promise<AdminBillingAccountView[]>;
let entriesResponse: (accountId: string) => Promise<AdminBillingEntryPage>;
let grantResponse: (accountId: string, body: { amount: number; currency: 'USD' | 'CNY'; reason: string }) => Promise<unknown>;
let posts: Array<{ path: string; body: unknown }>;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

const base = { role: 'MEMBER', createdAt: '2026-02-01T12:00:00.000Z', signInMethods: { password: true, google: null }, disabledAt: null };
const users = [
  { ...base, id: 'u-admin', email: 'admin@example.test', name: 'Admin', role: 'ADMIN' },
  { ...base, id: 'u-alex-1', email: 'alex1@example.test', name: 'Alex Chen' },
  { ...base, id: 'u-alex-2', email: 'alex2@example.test', name: 'Alex Chen' },
  { ...base, id: 'u-closed', email: 'closed@example.test', name: 'Closed User' },
];

const defaultAccounts: AdminBillingAccountView[] = [
  { id: 'u-admin', kind: 'PERSONAL', name: 'Admin', email: 'admin@example.test', plan: 'PRO', currency: 'USD', available: 50 },
  { id: 'u-alex-1', kind: 'PERSONAL', name: 'Alex Chen', email: 'alex1@example.test', plan: 'FREE', currency: 'USD', available: 10 },
  { id: 'u-alex-2', kind: 'PERSONAL', name: 'Alex Chen', email: 'alex2@example.test', plan: 'PRO', currency: 'CNY', available: 88.5 },
  { id: 'team-1', kind: 'TEAM', name: 'Alex Chen', email: null, plan: 'TEAM', currency: 'USD', available: 500 },
];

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

async function setInput(el: HTMLInputElement | null, value: string): Promise<void> {
  expect(el, 'input element').toBeTruthy();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
    el!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

async function open(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={['/admin']}>
        <QueryClientProvider client={client}>
          <AdminUsersPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await vi.waitFor(() => expect(container!.querySelectorAll('tbody tr').length).toBe(users.length));
  await settle();
}

const rowOf = (email: string) =>
  [...container!.querySelectorAll<HTMLTableRowElement>('tbody tr')].find((row) => row.querySelector('.admin-users-email')?.textContent === email);
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');

async function openMenu(email: string): Promise<void> {
  await click(rowOf(email)?.querySelector(`button[aria-label="More actions for ${email}"]`), `${email}'s menu`);
}

async function closeMenu(): Promise<void> {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  billingAvailable = true;
  sandboxesAvailable = true;
  phoneMode = false;
  accountsGetCount = 0;
  posts = [];
  for (const fn of Object.values(toast)) fn.mockReset();

  accountsResponse = async () => structuredClone(defaultAccounts);
  entriesResponse = async () => ({ entries: [], nextBefore: null });
  grantResponse = async (_accountId, body) => ({ entryId: 'e-1', currency: body.currency, balance: body.amount, available: body.amount });

  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phoneMode && query.includes('max-width'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

  vi.mocked(api).mockReset().mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    if (path === '/admin/users' && method === 'GET') return structuredClone(users);
    if (path === '/auth/methods') return { password: true, google: false, googleSignup: false };
    if (path === '/users/me') return { id: 'u-admin', email: 'admin@example.test', name: 'Admin', role: 'ADMIN', sandboxesAvailable, billingAvailable };
    if (path === '/admin/sandboxes/usage') return { asOf: '2026-12-18T10:00:00.000Z', month: '2026-12', accounts: [] };
    if (path === '/admin/accounts/billing' && method === 'GET') {
      accountsGetCount += 1;
      return accountsResponse();
    }
    const entriesMatch = /^\/admin\/accounts\/([^/]+)\/billing\/entries$/.exec(path);
    if (entriesMatch && method === 'GET') return entriesResponse(decodeURIComponent(entriesMatch[1]));
    const grantMatch = /^\/admin\/accounts\/([^/]+)\/grants$/.exec(path);
    if (grantMatch && method === 'POST') {
      const accountId = decodeURIComponent(grantMatch[1]);
      const body = options.body as { amount: number; currency: 'USD' | 'CNY'; reason: string };
      posts.push({ path, body });
      return grantResponse(accountId, body);
    }
    throw new Error(`Unexpected api call: ${method} ${path}`);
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

describe('Admin → Users · Add balance…', { timeout: 60_000 }, () => {
  it('shows Add balance… right after Sandbox usage… while billing is on (desktop and phone), and hides it while off', async () => {
    await open();
    expect(accountsGetCount).toBe(0);

    await openMenu('alex1@example.test');
    const desktopLabels = menuItems().map((el) => el.textContent?.trim());
    expect(desktopLabels).toContain('Add balance…');
    expect(desktopLabels.indexOf('Add balance…')).toBe(desktopLabels.indexOf('Sandbox usage…') + 1);
    await closeMenu();

    await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;

    phoneMode = true;
    await open();
    await openMenu('alex1@example.test');
    const phoneLabels = menuItems().map((el) => el.textContent?.trim());
    expect(phoneLabels).toContain('Add balance…');
    expect(phoneLabels.indexOf('Add balance…')).toBe(phoneLabels.indexOf('Sandbox usage…') + 1);
    await closeMenu();

    await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;

    billingAvailable = false;
    phoneMode = false;
    await open();
    await openMenu('alex1@example.test');
    expect(menuItems().map((el) => el.textContent?.trim())).not.toContain('Add balance…');
  });

  it('requests accounts only when used, matches strictly by id across same-name users, and submits one grant POST', async () => {
    await open();
    expect(accountsGetCount).toBe(0);

    await openMenu('alex2@example.test');
    await click(menuItems().find((el) => el.textContent?.trim() === 'Add balance…'), 'Add balance… menu item');
    expect(accountsGetCount).toBe(1);

    const d = dialog()!;
    expect(d).toBeTruthy();
    expect(d.textContent).toContain('Alex Chen (alex2@example.test)');
    expect(d.querySelector('[data-testid="dialog-balance"]')?.textContent).toContain('¥88.50');
    expect(d.querySelector('[data-testid="fixed-currency"]')?.textContent).toBe('CNY');

    const otherBtn = [...d.querySelectorAll('button, [role="radio"]')].find((b) => b.textContent?.trim() === 'Other');
    await click(otherBtn, 'Other amount');
    await setInput(d.querySelector<HTMLInputElement>('input[inputmode="decimal"]'), '15.25');
    await setInput(d.querySelector<HTMLInputElement>('input[placeholder*="History"]'), 'Support credit');

    const submitBtn = d.querySelector<HTMLButtonElement>('button[type="submit"]');
    await click(submitBtn, 'Submit Add balance');

    expect(posts).toEqual([
      {
        path: '/admin/accounts/u-alex-2/grants',
        body: { amount: 15.25, currency: 'CNY', reason: 'Support credit' },
      },
    ]);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    expect(container!.querySelector('.admin-users-page')).toBeTruthy();
  });

  it('shows loading, failed read, and missing account in words with nothing that can be sent', async () => {
    let resolveAccounts!: (rows: AdminBillingAccountView[]) => void;
    accountsResponse = () => new Promise<AdminBillingAccountView[]>((resolve) => { resolveAccounts = resolve; });

    await open();
    await openMenu('alex1@example.test');
    await click(menuItems().find((el) => el.textContent?.trim() === 'Add balance…'), 'Add balance… menu item');

    const loadingDialog = dialog()!;
    expect(loadingDialog.textContent).toContain('Loading billing account…');
    expect(loadingDialog.querySelector('form')).toBeNull();
    expect(loadingDialog.querySelector('button[type="submit"]')).toBeNull();

    resolveAccounts(structuredClone(defaultAccounts));
    await settle();
    expect(dialog()!.querySelector('form')).toBeTruthy();
    await click([...dialog()!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Cancel'), 'Cancel');

    // Failed read
    accountsResponse = async () => { throw new Error('Billing store offline'); };
    await openMenu('alex1@example.test');
    await click(menuItems().find((el) => el.textContent?.trim() === 'Add balance…'), 'Add balance… menu item');
    const errorDialog = dialog()!;
    expect(errorDialog.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t load billing accounts: Billing store offline');
    expect(errorDialog.querySelector('form')).toBeNull();
    expect(errorDialog.querySelector('button[type="submit"]')).toBeNull();
    await click([...errorDialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Close'), 'Close');

    // Missing account (closed user not in open accounts list)
    accountsResponse = async () => structuredClone(defaultAccounts);
    await openMenu('closed@example.test');
    await click(menuItems().find((el) => el.textContent?.trim() === 'Add balance…'), 'Add balance… menu item');
    const missingDialog = dialog()!;
    expect(missingDialog.textContent).toContain('This user’s billing account is not available. Closed accounts cannot receive a balance.');
    expect(missingDialog.querySelector('form')).toBeNull();
    expect(missingDialog.querySelector('button[type="submit"]')).toBeNull();
  });

  it('keeps the shared dialog and its not-known warning open after a lost answer with failing re-reads', async () => {
    await open();
    await openMenu('alex1@example.test');
    await click(menuItems().find((el) => el.textContent?.trim() === 'Add balance…'), 'Add balance… menu item');

    const d = dialog()!;
    await setInput(d.querySelector<HTMLInputElement>('input[placeholder*="History"]'), 'Retry check');

    grantResponse = async () => { throw new ApiError('Bad Gateway', 502); };
    accountsResponse = async () => { throw new Error('Accounts unavailable'); };
    entriesResponse = async () => { throw new Error('Entries unavailable'); };

    await click(d.querySelector<HTMLButtonElement>('button[type="submit"]'), 'Submit Add balance');

    const openDialog = dialog()!;
    expect(openDialog).toBeTruthy();
    expect(openDialog.textContent).toContain('It is not known whether the amount was added');
    expect(openDialog.textContent).toContain('refreshing the balance and latest entries failed');
  });
});
