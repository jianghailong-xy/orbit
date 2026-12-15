// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeId } from '../lib/idCodec';
import { TasksSidePanel } from './TasksSidePanel';

/**
 * A Workspace row's own actions in the sidebar (docs/mocks/workspace-row-menu): a ⋯ on the row, and a
 * right-click anywhere on it, open things you do with the workspace — Wake machine (an asleep Orbit
 * Cloud machine), New session, Add machine… (GitHub workspaces) — and Settings, last. Deleting and
 * disabling live on the workspace's Settings page, not here.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../lib/theme', () => ({ useThemeMode: () => ({ mode: 'system', setMode: () => {} }) }));
const { api, getSession } = await import('../api');

const A = encodeId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
const B = encodeId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
const SHARED = encodeId('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
const RUNNER = encodeId('0000000f-0000-4000-8000-00000000000f');

const fixture = JSON.parse(
  readFileSync(
    [resolve(process.cwd(), '../shared/src/managed-runner-states.fixture.json'), resolve(process.cwd(), 'src/shared/src/managed-runner-states.fixture.json')].find(existsSync)!,
    'utf8',
  ),
) as { capabilities: { name: string; body: unknown }[]; states: { name: string; status: { runnerId: string } }[] };
const SLEEPING = fixture.states.find((c) => c.name === 'sleeping')!.status;
const SWITCHED_ON = fixture.capabilities.find((c) => c.name === 'switched on')!.body;

let workspaces: Array<Record<string, unknown>> = [];
let posts: string[] = [];
let managed = false;
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let location = '';

function RouterProbe() {
  const loc = useLocation();
  location = `${loc.pathname}${loc.search}`;
  return null;
}

function serve() {
  vi.mocked(api).mockImplementation((async (path: string, options?: { method?: string }) => {
    if (options?.method === 'POST') {
      posts.push(path);
      return SLEEPING;
    }
    if (path === '/auth/capabilities') {
      if (managed) return SWITCHED_ON;
      throw new Error('unstubbed /auth/capabilities');
    }
    if (path === '/managed-runner') return SLEEPING;
    if (path === '/runners')
      return [
        { id: RUNNER, name: 'wikova', online: true },
        ...(managed ? [{ id: SLEEPING.runnerId, name: 'cloud', online: false, managed: true }] : []),
      ];
    if (path === '/workspaces') return workspaces;
    if (path === '/projects/sidebar') return [];
    if (path === '/sessions/counts') return [];
    if (path === '/users/me') return { id: 'me', name: 'Me', email: 'me@example.com', role: 'USER' };
    if (path === '/wiki/spaces') return [];
    throw new Error(`unstubbed ${path}`);
  }) as never);
  vi.mocked(getSession).mockImplementation((() => new Promise(() => {})) as never);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function visit(path: string): Promise<void> {
  serve();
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

const text = (el: Element | null | undefined) => el?.textContent?.trim() ?? null;
const rowNames = () => [...container!.querySelectorAll('.tp-workspace-name')].map(text);
const row = (name: string) =>
  [...container!.querySelectorAll<HTMLElement>('.tp-workspace-name')]
    .find((label) => label.textContent === name)!.closest<HTMLElement>('.tp-item')!;
const menuItems = () => [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
const menuItem = (label: string) => menuItems().find((item) => text(item) === label)!;

async function click(element: HTMLElement): Promise<void> {
  await act(async () => element.click());
  await settle();
}

/** The row's ⋯, as a pointer reaches it (it shows on hover). */
async function openMenu(name: string): Promise<string[]> {
  await click(row(name).querySelector<HTMLElement>('.tp-workspace-more')!);
  return menuItems().map((item) => text(item)!);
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
  workspaces = [
    { id: A, name: 'alpha', createdAt: '2026-09-01T00:00:00.000Z', position: 0, runnerId: RUNNER },
    { id: B, name: 'bravo', createdAt: '2026-09-02T00:00:00.000Z', position: 1, runnerId: RUNNER },
  ];
  posts = [];
  managed = false;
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
  vi.mocked(getSession).mockReset();
});

describe('a sidebar Workspace row’s menu', () => {
  it('offers New session and Settings, last, from the row’s ⋯, without opening the workspace', async () => {
    await visit(`/workspaces/${A}`);
    expect(await openMenu('bravo')).toEqual(['New session', 'Settings']);
    expect(menuItems().some((item) => item.getAttribute('data-danger') !== null)).toBe(false);
    expect(location).toBe(`/workspaces/${A}`);
  });

  it('opens the same menu on a right-click anywhere on the row, instead of the browser’s', async () => {
    await visit(`/workspaces/${A}`);
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    await act(async () => {
      row('bravo').querySelector('.tp-workspace-name')!.dispatchEvent(event);
    });
    await settle();
    expect(event.defaultPrevented).toBe(true);
    expect(menuItems().map((item) => text(item))).toEqual(['New session', 'Settings']);
    expect(row('bravo').classList.contains('menu-open')).toBe(true);
    expect(location).toBe(`/workspaces/${A}`);
  });

  it('New session opens the workspace’s new-session composer', async () => {
    await visit(`/workspaces/${A}`);
    await openMenu('bravo');
    await click(menuItem('New session'));
    expect(location).toBe(`/workspaces/${B}/new`);
  });

  it('Settings opens the workspace’s Settings page', async () => {
    await visit(`/workspaces/${A}`);
    await openMenu('bravo');
    await click(menuItem('Settings'));
    expect(location).toBe(`/settings/workspaces/${B}`);
  });

  it('a GitHub workspace adds Add machine…, which opens Settings with its Add machine dialog', async () => {
    workspaces.push({
      id: SHARED, name: 'repo', createdAt: '2026-09-03T00:00:00.000Z', position: 2, source: 'GITHUB', runnerId: null,
      machines: [{ runnerId: RUNNER, schedulingMode: 'AUTO', cloneState: 'READY' }],
    });
    await visit(`/workspaces/${A}`);
    expect(await openMenu('repo')).toEqual(['New session', 'Add machine…', 'Settings']);
    await click(menuItem('Add machine…'));
    expect(location).toBe(`/settings/workspaces/${SHARED}?addMachine=1`);
  });

  it('a GitHub workspace with no machine yet leads with Add machine…, and has no New session', async () => {
    workspaces.push({ id: SHARED, name: 'repo', createdAt: '2026-09-03T00:00:00.000Z', position: 2, source: 'GITHUB', runnerId: null, machines: [] });
    await visit(`/workspaces/${A}`);
    expect(await openMenu('repo')).toEqual(['Add machine…', 'Settings']);
  });

  it('a workspace with no machine has only Settings, where it can be deleted', async () => {
    workspaces.push({ id: SHARED, name: 'shared', createdAt: '2026-09-03T00:00:00.000Z', position: 2, runnerId: null });
    await visit(`/workspaces/${A}`);
    expect(await openMenu('shared')).toEqual(['Settings']);
    await click(menuItem('Settings'));
    expect(location).toBe(`/settings/workspaces/${SHARED}`);
  });

  it('an asleep Orbit Cloud machine leads with Wake machine, which asks the server to wake it', async () => {
    managed = true;
    workspaces.push({ id: SHARED, name: 'cloud-ws', createdAt: '2026-09-03T00:00:00.000Z', position: 2, runnerId: SLEEPING.runnerId });
    await visit(`/workspaces/${A}`);
    expect(await openMenu('cloud-ws')).toEqual(['Wake machine', 'New session', 'Settings']);
    await click(menuItem('Wake machine'));
    expect(posts).toEqual(['/managed-runner/wake']);
    expect(location).toBe(`/workspaces/${A}`);
  });

  it('keeps ⋯ actions available on every draggable workspace row with no Edit mode', async () => {
    await visit(`/workspaces/${A}`);
    expect(container!.querySelectorAll('.tp-workspace-more')).toHaveLength(2);
    expect(container!.querySelector('.tp-group-action')).toBeNull();
    expect(container!.querySelectorAll('.tp-workspace-sortable')).toHaveLength(2);
  });
});

describe('where the row’s ⋯ shows', () => {
  const styles = readFileSync(
    [resolve(process.cwd(), 'src/index.css'), resolve(process.cwd(), 'src/web/src/index.css')].find(existsSync)!,
    'utf8',
  );
  const rule = (selector: string) => {
    const at = styles.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThan(-1);
    return styles.slice(at, styles.indexOf('}', at));
  };

  it('stays hidden until the row is hovered or its menu is open, and then takes the ⌘N’s place', () => {
    expect(rule('.tp-workspace-actions')).toContain('display: none');
    expect(styles).toMatch(/\.tp-item:hover \.tp-workspace-actions,\s*\.tp-item\.menu-open \.tp-workspace-actions \{\s*display: flex;/);
    expect(styles).toMatch(
      /\.app-shell \.app-nav:not\(\.collapsed\) \.tp-item:hover \.tp-workspace-shortcut,\s*\.app-shell \.app-nav:not\(\.collapsed\) \.tp-item\.menu-open \.tp-workspace-shortcut \{\s*display: none;/,
    );
  });

  it('always shows in the touch drawer, which has no hover', () => {
    expect(styles).toMatch(/@media \(max-width: 960px\) \{\s*\.tp-workspace-actions \{\s*display: flex;/);
  });

  it('takes a needs-you count’s place the same way, so nothing on the row moves over for it', () => {
    const swap =
      /\.app-shell \.app-nav:not\(\.collapsed\) \.tp-item:hover \.tp-workspace-label ~ \.tp-count\.needs-you,\s*\.app-shell \.app-nav:not\(\.collapsed\) \.tp-item\.menu-open \.tp-workspace-label ~ \.tp-count\.needs-you \{\s*display: none;/;
    expect(styles).toMatch(swap);
    // On the desktop sidebar only: the drawer shows every row's ⋯, so there the count stays beside it.
    const at = styles.search(swap);
    expect(styles.slice(styles.lastIndexOf('@media', at), at)).toMatch(/^@media \(min-width: 961px\) \{/);
  });
});
