// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Admin → Users' Sandbox column and Sandbox usage… dialog: every account shows this month's core-hours, 0 for one with
 * none, and opens its months; an account with nothing this month still shows the months it did use. Over a stand-in
 * for the server's `/api`.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api } = await import('../api');
const { AdminUsersPage } = await import('./AdminUsersPage');

let sandboxesAvailable: boolean;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

const base = { role: 'MEMBER', createdAt: '2026-02-01T12:00:00.000Z', signInMethods: { password: true, google: null }, disabledAt: null };
const users = [
  { ...base, id: 'U1', email: 'admin@example.test', name: 'Admin', role: 'ADMIN' },
  { ...base, id: 'U2', email: 'idle@example.test', name: 'Idle', lastActive: { at: '2026-12-10T00:00:00.000Z', via: 'WEB' } },
  { ...base, id: 'U3', email: 'bea@example.test', name: 'Bea', createdAt: '2026-06-01T12:00:00.000Z', lastActive: null },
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
const headers = () => [...container!.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
const rowOf = (email: string) =>
  [...container!.querySelectorAll<HTMLTableRowElement>('tbody tr')].find((row) => row.querySelector('.admin-users-email')?.textContent === email);
const sandboxCell = (email: string) => rowOf(email)?.querySelectorAll('td')[headers().indexOf('Sandbox (Dec)')];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  sandboxesAvailable = true;
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string } = {}) => {
    const method = options.method ?? 'GET';
    if (path === '/admin/users' && method === 'GET') return structuredClone(users);
    if (path === '/auth/methods') return { password: true, google: false, googleSignup: false };
    if (path === '/users/me') return { id: 'U1', email: 'admin@example.test', name: 'Admin', role: 'ADMIN', sandboxesAvailable };
    if (path === '/admin/sandboxes/usage') return { asOf: '2026-12-18T10:00:00.000Z', month: '2026-12', accounts: [{ userId: 'U1', coreHours: 12.5 }, { userId: 'U3', coreHours: 40 }] };
    if (path === '/admin/sandboxes/usage/U2') {
      return {
        asOf: '2026-12-18T10:00:00.000Z',
        months: [
          { month: '2026-12', coreHours: 0, sandboxes: [], days: [] },
          { month: '2026-10', coreHours: 7.25, sandboxes: [{ sandboxId: 'S1', coreHours: 7.25 }], days: [{ day: '2026-10-03', coreHours: 7.25, sandboxes: 1 }] },
        ],
        sandboxes: [{ sandboxId: 'S1', coreHours: 7.25 }],
        days: [],
      };
    }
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

describe('Admin → Users · Sandbox usage and ordering', { timeout: 60_000 }, () => {
  it('shows this month’s core-hours for every account, 0 for one with none', async () => {
    await open();
    expect(headers()).toEqual(['User', 'Sign-in', 'Status', 'Drive', 'Sandbox (Dec)', 'Last active', 'Created', '']);
    expect(sandboxCell('admin@example.test')?.textContent).toBe('12.5 core-h');
    expect(sandboxCell('idle@example.test')?.textContent).toBe('0 core-h');
  });

  it('opens an account with no usage this month, and goes to an earlier month it did use', async () => {
    await open();
    await click(sandboxCell('idle@example.test')?.querySelector('button'), 'the idle account’s Sandbox cell');
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('December 2026 so far');
    expect(dialog.querySelector('.sandbox-hero-figure')?.textContent).toBe('0core-hours');
    const october = [...dialog.querySelectorAll('.admin-sandbox-usage-months button')].find((b) => b.textContent?.includes('October 2026'));
    expect(october?.textContent).toBe('October 20267.25 core-hours');
    await click(october, 'October in the months with usage');
    expect(dialog.querySelector('.sandbox-hero')?.getAttribute('data-usage-month')).toBe('2026-10');
    expect(dialog.querySelector('.sandbox-hero-figure')?.textContent).toBe('7.25core-hours');
  });

  it('orders the list by a column’s title, the other way on a second click, an account without a value last', async () => {
    await open();
    const order = () => [...container!.querySelectorAll('tbody .admin-users-email')].map((e) => e.textContent);
    const title = (name: string) =>
      [...container!.querySelectorAll<HTMLButtonElement>('thead .admin-users-sort')].find((b) => b.textContent === name);
    expect(order()).toEqual(['admin@example.test', 'idle@example.test', 'bea@example.test']);

    await click(title('Sandbox (Dec)'), 'the Sandbox title');
    expect(order()).toEqual(['bea@example.test', 'admin@example.test', 'idle@example.test']);
    expect(title('Sandbox (Dec)')!.closest('th')!.getAttribute('aria-sort')).toBe('descending');
    await click(title('Sandbox (Dec)'), 'the Sandbox title again');
    expect(order()).toEqual(['idle@example.test', 'admin@example.test', 'bea@example.test']);
    expect(title('Sandbox (Dec)')!.closest('th')!.getAttribute('aria-sort')).toBe('ascending');

    await click(title('User'), 'the User title');
    expect(order()).toEqual(['admin@example.test', 'bea@example.test', 'idle@example.test']);
    expect(title('Sandbox (Dec)')!.closest('th')!.hasAttribute('aria-sort')).toBe(false);

    // Bea never used Orbit: last whichever way.
    await click(title('Last active'), 'the Last active title');
    expect(order().at(-1)).toBe('bea@example.test');
    await click(title('Last active'), 'the Last active title again');
    expect(order().at(-1)).toBe('bea@example.test');

    // Sign-in has no order to give.
    expect([...container!.querySelectorAll('thead th')].find((th) => th.textContent === 'Sign-in')?.querySelector('button')).toBeNull();
  });

  it('has no Sandbox column on a server without sandboxes', async () => {
    sandboxesAvailable = false;
    await open();
    expect(headers().some((h) => h.startsWith('Sandbox'))).toBe(false);
    expect(vi.mocked(api).mock.calls.some(([path]) => String(path).startsWith('/admin/sandboxes'))).toBe(false);
  });
});
