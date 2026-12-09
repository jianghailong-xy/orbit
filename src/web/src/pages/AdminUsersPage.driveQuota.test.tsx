// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Admin → Users and each account's Drive quota (docs/mocks/drive-account-quota): the Drive column says what each
 * account's Drive keeps against its limit, marks an account's own limit Custom and a full Drive Full; Drive quota… in a
 * row's menu sets the instance default, a size of its own or no limit, and warns before a limit under what the account
 * keeps. Over a stand-in for the server's `/api`.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api } = await import('../api');
const { AdminUsersPage, DRIVE_QUOTA, DRIVE_QUOTA_UPDATED } = await import('./AdminUsersPage');

const GIB = 1024 ** 3;
const TIB = 1024 ** 4;
const DEFAULT = 50 * GIB;

let users: Array<Record<string, unknown>>;
let requests: Array<{ path: string; method: string; body?: unknown }>;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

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
  await vi.waitFor(() => expect(userRows().length).toBe(users.length));
  await settle();
}
const userRows = () => [...container!.querySelectorAll<HTMLTableRowElement>('tbody tr')].filter((row) => row.cells.length > 1);
const rowOf = (email: string) => userRows().find((row) => row.querySelector('.admin-users-email')?.textContent === email);
const headers = () => [...container!.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
/** `email`'s Drive cell as it reads: its figures, then each tag, a space apart. */
const drive = (email: string) => {
  const cell = rowOf(email)?.querySelectorAll('td')[headers().indexOf('Drive')];
  const parts = [...(cell?.querySelectorAll('.admin-users-drive-nums > *') ?? [])].map((part) => part.textContent ?? '');
  return (parts.length ? parts.join('').replace(/(\S)(Custom|Full)/g, '$1 $2') : cell?.textContent ?? '').replace(/\s+/g, ' ').trim();
};
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
async function openMenu(email: string): Promise<void> {
  await click(rowOf(email)?.querySelector(`button[aria-label="More actions for ${email}"]`), `${email}'s menu`);
}
async function menuOf(email: string): Promise<string[]> {
  await openMenu(email);
  const offered = menuItems().map((item) => item.textContent?.trim() ?? '');
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
  return offered;
}
async function openQuota(email: string): Promise<HTMLElement> {
  await openMenu(email);
  await click(menuItems().find((item) => item.textContent?.trim() === DRIVE_QUOTA), `${DRIVE_QUOTA} in ${email}'s menu`);
  const dialog = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].find((d) => d.textContent?.includes('Drive quota'));
  expect(dialog, 'the Drive quota dialog').toBeTruthy();
  return dialog!;
}
const choice = (dialog: HTMLElement, label: string) =>
  [...dialog.querySelectorAll<HTMLElement>('label')].find((l) => l.textContent?.trim().startsWith(label));
const saveButton = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Save');
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}
const patches = () => requests.filter((r) => r.method === 'PATCH');

const quota = (mode: string, customBytes: number | null, limitBytes: number | null) => ({ mode, customBytes, limitBytes, defaultBytes: DEFAULT });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  for (const fn of Object.values(toast)) fn.mockReset();
  requests = [];
  const base = { role: 'MEMBER', createdAt: '2026-02-01T12:00:00.000Z', signInMethods: { password: true, google: null }, disabledAt: null };
  users = [
    { ...base, id: 'U1', email: 'admin@example.test', name: 'Admin', role: 'ADMIN', driveUsedBytes: Math.round(12.4 * GIB), driveQuota: quota('DEFAULT', null, DEFAULT) },
    { ...base, id: 'U2', email: 'mira@example.test', name: 'Mira', driveUsedBytes: 380 * GIB, driveQuota: quota('CUSTOM', TIB, TIB) },
    { ...base, id: 'U3', email: 'dev@example.test', name: 'Dev', driveUsedBytes: Math.round(52.1 * GIB), driveQuota: quota('DEFAULT', null, DEFAULT) },
    { ...base, id: 'U4', email: 'ops@example.test', name: 'Ops', driveUsedBytes: Math.round(3.2 * TIB), driveQuota: quota('UNLIMITED', null, null) },
    // A server that predates Drive quotas says nothing of them.
    { ...base, id: 'U5', email: 'old@example.test', name: 'Old' },
  ];
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    requests.push({ path, method, body: options.body });
    if (path === '/admin/users' && method === 'GET') return structuredClone(users);
    if (path === '/auth/methods') return { password: true, google: false, googleSignup: false };
    if (path === '/users/me') return { id: 'U1', email: 'admin@example.test', name: 'Admin', role: 'ADMIN' };
    const set = /^\/admin\/users\/(U\d)\/drive-quota$/.exec(path);
    if (set && method === 'PATCH') return { id: set[1] };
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

describe('Admin → Users · Drive quota', { timeout: 60_000 }, () => {
  it('the Drive column says what each Drive keeps against its limit, in binary units, Custom and Full where they apply', async () => {
    await open();
    expect(drive('admin@example.test')).toBe('12.4 GiB of 50 GiB');
    expect(drive('mira@example.test')).toBe('380 GiB of 1 TiB Custom');
    expect(drive('dev@example.test')).toBe('52.1 GiB of 50 GiB Full');
    expect(drive('ops@example.test')).toBe('3.2 TiB · No limit Custom');
    expect(drive('old@example.test')).toBe('—');
    expect(rowOf('dev@example.test')!.querySelector('.admin-users-drive-full')).toBeTruthy();
  });

  it('offers Drive quota… on every account the server gives a quota, after Access tokens, and on no other', async () => {
    await open();
    const offered = await menuOf('dev@example.test');
    expect(offered.indexOf(DRIVE_QUOTA)).toBe(offered.indexOf('Access tokens') + 1);
    expect(await menuOf('admin@example.test')).toContain(DRIVE_QUOTA);
    expect(await menuOf('old@example.test')).not.toContain(DRIVE_QUOTA);
  });

  it('sets an account its own size, and says so', async () => {
    await open();
    const dialog = await openQuota('admin@example.test');
    expect(dialog.textContent).toContain('Uses 12.4 GiB of Drive: files, their older versions and Trash.');
    expect(dialog.textContent).toContain('Instance default · 50 GiB');
    await click(choice(dialog, 'Custom')?.querySelector('button, input, [role="radio"]') ?? choice(dialog, 'Custom'), 'Custom');
    expect(saveButton(dialog)?.disabled, 'nothing to save without a size').toBe(true);
    await type(dialog.querySelector<HTMLInputElement>('input[aria-label="Quota size"]')!, '1024');
    await click(saveButton(dialog), 'Save');
    expect(patches()).toEqual([{ path: '/admin/users/U1/drive-quota', method: 'PATCH', body: { mode: 'CUSTOM', bytes: TIB } }]);
    expect(toast.success).toHaveBeenCalledWith(DRIVE_QUOTA_UPDATED, 'admin@example.test');
  });

  it('warns before a limit under what the account keeps, and sets no limit or the default as asked', async () => {
    await open();
    let dialog = await openQuota('mira@example.test');
    expect((dialog.querySelector<HTMLInputElement>('input[aria-label="Quota size"]'))?.value, 'its own size, in TiB').toBe('1');
    await type(dialog.querySelector<HTMLInputElement>('input[aria-label="Quota size"]')!, '0.25');
    expect(dialog.textContent).toContain('Mira already keeps 380 GiB. Nothing is deleted; new Drive writes are refused until they are under 256 GiB.');
    await click(choice(dialog, 'Instance default')?.querySelector('button, input, [role="radio"]') ?? choice(dialog, 'Instance default'), 'Instance default');
    expect(dialog.textContent).toContain('until they are under 50 GiB.');
    await click(choice(dialog, 'No limit')?.querySelector('button, input, [role="radio"]') ?? choice(dialog, 'No limit'), 'No limit');
    expect(dialog.textContent).not.toContain('Nothing is deleted');
    await click(saveButton(dialog), 'Save');
    expect(patches().at(-1)).toEqual({ path: '/admin/users/U2/drive-quota', method: 'PATCH', body: { mode: 'UNLIMITED' } });

    dialog = await openQuota('ops@example.test');
    await click(choice(dialog, 'Instance default')?.querySelector('button, input, [role="radio"]') ?? choice(dialog, 'Instance default'), 'Instance default');
    await click(saveButton(dialog), 'Save');
    expect(patches().at(-1)).toEqual({ path: '/admin/users/U4/drive-quota', method: 'PATCH', body: { mode: 'DEFAULT' } });
  });
});
