// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TasksSidePanel } from './TasksSidePanel';

/**
 * Resources in the account menu (docs/mocks/account-menu-resources, A): a row under Machines whose level lists the
 * Resources pages Settings lists on this server.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
vi.mock('../lib/theme', () => ({ useThemeMode: () => ({ mode: 'system', setMode: () => {} }) }));
const { api } = await import('../api');

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let pathname = '';

function RouterProbe() {
  pathname = useLocation().pathname;
  return null;
}

function serve(has: { drive: boolean; sandboxes: boolean; services: boolean; billing?: boolean }) {
  vi.mocked(api).mockImplementation((async (path: string) => {
    if (path === '/projects/sidebar') return [];
    if (path === '/runners') return [];
    if (path === '/workspaces') return [];
    if (path === '/sessions/counts') return [];
    if (path === '/auth/capabilities') return { managedRunners: { enabled: false }, documents: { enabled: has.drive } };
    if (path === '/users/me') {
      return {
        id: 'me', name: 'Me', email: 'me@example.com', role: 'MEMBER', avatarUpdatedAt: null, preferences: {},
        sandboxesAvailable: has.sandboxes, servicesAvailable: has.services, billingAvailable: has.billing,
      };
    }
    if (path === '/wiki/spaces') return [];
    throw new Error(`unstubbed ${path}`);
  }) as never);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function visit(path: string): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  const next = createRoot(container);
  root = next;
  await act(async () => {
    next.render(
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={client}>
          <TasksSidePanel />
          <RouterProbe />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

async function openAccountMenu(): Promise<void> {
  const trigger = container!.querySelector<HTMLButtonElement>('.tp-user-trigger')!;
  await act(async () => trigger.click());
  await settle();
}

const rows = (menu: string) => [...document.querySelectorAll<HTMLElement>(`[role="menu"].${menu} [role="menuitem"]`)];
const resourcesRow = () => rows('tp-account-menu').find((row) => row.textContent === 'Resources');

async function press(row: HTMLElement): Promise<void> {
  await act(async () => {
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await settle();
}

async function openResources(): Promise<HTMLElement[]> {
  await press(resourcesRow()!);
  await act(async () => {
    await vi.waitFor(() => expect(rows('tp-account-submenu').length).toBeGreaterThan(0), { timeout: 5_000, interval: 20 });
  });
  return rows('tp-account-submenu');
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    await act(async () => mounted.unmount());
  }
  container?.remove();
  container = null;
  root = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.mocked(api).mockReset();
});

describe('Resources in the account menu', () => {
  it("sits under Machines and lists Settings' Resources pages, each with its icon", async () => {
    serve({ drive: true, sandboxes: true, services: true });
    await visit('/projects');
    await openAccountMenu();
    const labels = rows('tp-account-menu').map((row) => row.textContent);
    expect(labels.indexOf('Resources')).toBe(labels.indexOf('MachinesNone') + 1);
    const pages = await openResources();
    expect(pages.map((row) => row.textContent)).toEqual(['Storage', 'Sandboxes', 'Apps']);
    expect(pages.every((row) => row.querySelector('svg'))).toBe(true);
  });

  it.each([
    ['Storage', '/settings/storage'],
    ['Sandboxes', '/settings/sandboxes'],
    ['Apps', '/settings/apps'],
  ])('opens %s at %s', async (label, path) => {
    serve({ drive: true, sandboxes: true, services: true });
    await visit('/projects');
    await openAccountMenu();
    await press((await openResources()).find((row) => row.textContent === label)!);
    expect(pathname).toBe(path);
  });

  it('has Billing, last, only on a server that bills', async () => {
    serve({ drive: true, sandboxes: true, services: true, billing: true });
    await visit('/projects');
    await openAccountMenu();
    const pages = await openResources();
    expect(pages.map((row) => row.textContent)).toEqual(['Storage', 'Sandboxes', 'Apps', 'Billing']);
    expect(pages.at(-1)!.querySelector('svg')).not.toBeNull();
    await press(pages.at(-1)!);
    expect(pathname).toBe('/settings/billing');
  });

  it('leaves out the pages this server does not have', async () => {
    serve({ drive: false, sandboxes: true, services: false });
    await visit('/projects');
    await openAccountMenu();
    expect((await openResources()).map((row) => row.textContent)).toEqual(['Sandboxes']);
  });

  it('is not there at all on a server with none of them', async () => {
    serve({ drive: false, sandboxes: false, services: false });
    await visit('/projects');
    await openAccountMenu();
    expect(rows('tp-account-menu').some((row) => row.textContent === 'Settings')).toBe(true);
    expect(resourcesRow()).toBeUndefined();
  });
});
