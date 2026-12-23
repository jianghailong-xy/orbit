// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import payloads from '../test/cloudRunnerSizePayloads.json';

/**
 * Admin → Users and each account's Cloud Runner size, over the answers of a real apiserver:
 * `src/test/cloudRunnerSizePayloads.json` is what managed-runner-size-admin.http.spec.ts wrote from the server's own
 * replies (a profile of 2 cores / 4 GiB, at least 0.5 cores / 2 GiB), and that spec holds the file to the server on
 * every run. The stand-in answers each request the page sends with the capture made for that same request, so a body
 * the page shapes differently from the captured one finds no answer. Cloud Runner size… in a row's menu shows the size
 * in force, sets, changes and resets it, shows the server's refusal as it says it, and says a change restarts the
 * runner once its running sessions finish.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const { api, ApiError } = await import('../api');
const {
  AdminUsersPage,
  CLOUD_RUNNER_RESTART_NOTE,
  CLOUD_RUNNER_SIZE,
  CLOUD_RUNNER_SIZE_RESET,
  CLOUD_RUNNER_SIZE_SAVED,
  CLOUD_RUNNER_WAITING_CAPACITY,
  RESET_TO_DEFAULT,
} = await import('./AdminUsersPage');

type Exchange = { request: { method: string; body: unknown }; status: number; body: Record<string, unknown> };
const captures = payloads as unknown as Record<string, Exchange>;

let users: Array<Record<string, unknown>>;
let requests: Array<{ path: string; method: string; body?: unknown }>;
let cloudRunnersOn: boolean;
/** What GET answers for each account: the capture of its size as it stands. */
let stored: Record<string, Exchange>;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

/** The captured answer to `method` with `body`, among those of an account with (or without) a Cloud Runner. */
function captured(method: string, body: unknown, withRunner: boolean): Exchange | undefined {
  const keys = withRunner ? ['set', 'changed', 'refused', 'cleared'] : ['noCloudRunnerSet'];
  return keys.map((key) => captures[key]).find((c) => c.request.method === method && JSON.stringify(c.request.body) === JSON.stringify(body ?? null));
}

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
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
async function openMenu(email: string): Promise<void> {
  await click(rowOf(email)?.querySelector(`button[aria-label="More actions for ${email}"]`), `${email}'s menu`);
}
async function closeMenu(): Promise<void> {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
}
const dialog = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].find((d) => d.textContent?.includes('Cloud Runner size'));
async function openSize(email: string): Promise<HTMLElement> {
  await openMenu(email);
  await click(menuItems().find((item) => item.textContent?.trim() === CLOUD_RUNNER_SIZE), `${CLOUD_RUNNER_SIZE} in ${email}'s menu`);
  await vi.waitFor(() => expect(dialog()?.querySelector('.admin-drive-quota-use, .admin-signin-error')).toBeTruthy());
  return dialog()!;
}
const button = (d: HTMLElement, label: string) => [...d.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
const field = (d: HTMLElement, label: string) => d.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const current = (d: HTMLElement) => d.querySelector('.admin-drive-quota-use')?.textContent?.replace(/\s+/g, ' ').trim();
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}
async function enter(d: HTMLElement, cpu: string, memory: string): Promise<void> {
  await type(field(d, 'CPU (cores)'), cpu);
  await type(field(d, 'Memory (GiB)'), memory);
}
const writes = () => requests.filter((r) => r.method !== 'GET' && r.path.endsWith('/cloud-runner-size'));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  for (const fn of Object.values(toast)) fn.mockReset();
  requests = [];
  cloudRunnersOn = true;
  const base = { role: 'MEMBER', createdAt: '2026-02-01T12:00:00.000Z', signInMethods: { password: true, google: null }, disabledAt: null };
  users = [
    { ...base, id: 'U1', email: 'admin@example.test', name: 'Admin', role: 'ADMIN' },
    { ...base, id: 'U2', email: 'mira@example.test', name: 'Mira' },
    { ...base, id: 'U3', email: 'new@example.test', name: 'New' },
  ];
  stored = { U1: captures.profileDefault, U2: captures.profileDefault, U3: captures.noCloudRunner };
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    requests.push({ path, method, body: options.body });
    if (path === '/admin/users' && method === 'GET') return structuredClone(users);
    if (path === '/auth/methods') return { password: true, google: false, googleSignup: false };
    if (path === '/auth/capabilities') return { managedRunners: { enabled: cloudRunnersOn, contractVersion: 1 } };
    if (path === '/users/me') return { id: 'U1', email: 'admin@example.test', name: 'Admin', role: 'ADMIN' };
    const size = /^\/admin\/users\/(U\d)\/cloud-runner-size$/.exec(path);
    if (size && method === 'GET') return structuredClone(stored[size[1]].body);
    if (size) {
      const reply = captured(method, options.body, stored[size[1]].body.hasCloudRunner === true);
      if (!reply) throw new Error(`no capture answers ${method} ${path} ${JSON.stringify(options.body)}`);
      if (reply.status !== 200) throw new ApiError(String(reply.body.message), reply.status, undefined, reply.body);
      stored[size[1]] = reply;
      return structuredClone(reply.body);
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

describe('Admin → Users · Cloud Runner size', { timeout: 60_000 }, () => {
  it('offers Cloud Runner size… on every account while the server runs Cloud Runners, and on none otherwise', async () => {
    await open();
    await openMenu('mira@example.test');
    expect(menuItems().map((item) => item.textContent?.trim())).toContain(CLOUD_RUNNER_SIZE);
    await closeMenu();
    await openMenu('admin@example.test');
    expect(menuItems().map((item) => item.textContent?.trim())).toContain(CLOUD_RUNNER_SIZE);
    await closeMenu();
    root!.unmount();
    root = null;
    container!.remove();

    cloudRunnersOn = false;
    await open();
    await openMenu('mira@example.test');
    expect(menuItems().map((item) => item.textContent?.trim())).not.toContain(CLOUD_RUNNER_SIZE);
  });

  it('shows the profile default, sets a size of its own, and says a change restarts the runner after its sessions', async () => {
    await open();
    let d = await openSize('mira@example.test');
    expect(current(d)).toBe('Current size: Default (2 cores / 4 GiB), the server’s profile.');
    expect(d.textContent).toContain('From 0.5 cores / 2 GiB to 8 cores / 64 GiB.');
    expect(d.textContent).toContain(CLOUD_RUNNER_RESTART_NOTE);
    expect(button(d, RESET_TO_DEFAULT), 'nothing to reset on the default').toBeUndefined();
    expect(button(d, 'Save')?.disabled, 'nothing to save before both amounts are entered').toBe(true);
    await type(field(d, 'CPU (cores)'), '4');
    expect(button(d, 'Save')?.disabled, 'memory still missing').toBe(true);
    await type(field(d, 'Memory (GiB)'), '8');
    await click(button(d, 'Save'), 'Save');

    expect(writes()).toEqual([{ path: '/admin/users/U2/cloud-runner-size', method: 'PUT', body: captures.set.request.body }]);
    expect(toast.success).toHaveBeenCalledWith(CLOUD_RUNNER_SIZE_SAVED, 'mira@example.test');
    expect(dialog(), 'the dialog closes once saved').toBeUndefined();

    d = await openSize('mira@example.test');
    expect(current(d)).toBe('Current size: 4 cores / 8 GiB, set by an administrator.');
    expect(field(d, 'CPU (cores)').value).toBe('4');
    expect(field(d, 'Memory (GiB)').value).toBe('8');
    expect(button(d, 'Save')?.disabled, 'unchanged').toBe(true);
  });

  it('changes a size of its own, with millicores and GiB as typed', async () => {
    stored.U2 = captures.set;
    await open();
    const d = await openSize('mira@example.test');
    await enter(d, '2.5', '12');
    await click(button(d, 'Save'), 'Save');
    expect(writes()).toEqual([{ path: '/admin/users/U2/cloud-runner-size', method: 'PUT', body: captures.changed.request.body }]);
    expect(toast.success).toHaveBeenCalledWith(CLOUD_RUNNER_SIZE_SAVED, 'mira@example.test');
    const again = await openSize('mira@example.test');
    expect(current(again)).toBe('Current size: 2.5 cores / 12 GiB, set by an administrator.');
  });

  it('shows a refused size in the server’s own words, keeps the dialog open, and saves nothing', async () => {
    stored.U2 = captures.set;
    await open();
    const d = await openSize('mira@example.test');
    await enter(d, '4', '65');
    await click(button(d, 'Save'), 'Save');
    expect(writes()).toEqual([{ path: '/admin/users/U2/cloud-runner-size', method: 'PUT', body: captures.refused.request.body }]);
    expect(d.querySelector('[role="alert"]')?.textContent).toBe(String(captures.refused.body.message));
    expect(d.querySelector('[role="alert"]')?.textContent).toBe('A Cloud Runner can have at most 64 GiB of memory; 65 GiB was asked for.');
    expect(dialog(), 'still open to correct the amount').toBe(d);
    expect(toast.success).not.toHaveBeenCalled();
    expect(current(d)).toBe('Current size: 4 cores / 8 GiB, set by an administrator.');
  });

  it('resets a size of its own to the profile default', async () => {
    stored.U2 = captures.changed;
    await open();
    let d = await openSize('mira@example.test');
    expect(current(d)).toBe('Current size: 2.5 cores / 12 GiB, set by an administrator.');
    await click(button(d, RESET_TO_DEFAULT), RESET_TO_DEFAULT);
    expect(writes()).toEqual([{ path: '/admin/users/U2/cloud-runner-size', method: 'DELETE', body: undefined }]);
    expect(toast.success).toHaveBeenCalledWith(CLOUD_RUNNER_SIZE_RESET, 'mira@example.test');
    d = await openSize('mira@example.test');
    expect(current(d)).toBe('Current size: Default (2 cores / 4 GiB), the server’s profile.');
    expect(field(d, 'CPU (cores)').value).toBe('');
    expect(field(d, 'Memory (GiB)').value).toBe('');
    expect(button(d, RESET_TO_DEFAULT)).toBeUndefined();
  });

  it('says an account without a Cloud Runner yet has no size to set', async () => {
    await open();
    const d = await openSize('new@example.test');
    expect(current(d)).toBe('Current size: Default (2 cores / 4 GiB), the server’s profile.');
    expect(d.textContent).toContain('This account has no Cloud Runner yet. It gets one when it first uses Orbit Cloud, and its size can be set then.');
    expect(d.querySelector('input[aria-label="CPU (cores)"]')).toBeNull();
    expect(button(d, 'Save')?.disabled).toBe(true);
  });

  it('shows the owner’s notice while the account’s Cloud Runner waits for room at its size, and none otherwise', async () => {
    stored.U2 = captures.waitingForCapacity;
    await open();
    const d = await openSize('mira@example.test');
    expect(current(d)).toBe('Current size: 8 cores / 64 GiB, set by an administrator.');
    expect(d.querySelector('[role="status"]')?.textContent).toBe(
      `${CLOUD_RUNNER_WAITING_CAPACITY} No machine in the cluster has room for this runner's size (8 cores / 64 GiB) right now, so it is queued. `
        + 'It starts by itself once room frees up; nothing was removed or resized to make room.',
    );
    await closeMenu();
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    stored.U2 = captures.profileDefault;
    await open();
    const plain = await openSize('admin@example.test');
    expect(plain.querySelector('[role="status"]')).toBeNull();
  });

  it('says under the current size what a running Cloud Runner waits for before it restarts at its new size', async () => {
    stored.U2 = captures.resizing;
    await open();
    const d = await openSize('mira@example.test');
    expect(current(d)).toBe('Current size: 4 cores / 8 GiB, set by an administrator.');
    const notice = d.querySelector('[role="status"]');
    expect(notice?.textContent).toBe('Restarting at 4 cores / 8 GiB after 2 background jobs finish.');
    // Right under the current size.
    expect(notice?.previousElementSibling?.classList.contains('admin-drive-quota-use')).toBe(true);
  });
});
