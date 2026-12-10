// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeId } from '../lib/idCodec';
import { TasksSidePanel } from './TasksSidePanel';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../lib/theme', () => ({ useThemeMode: () => ({ mode: 'system', setMode: () => {} }) }));
const { api, getSession } = await import('../api');

const A = encodeId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
const B = encodeId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
const CLOUD = '0196a000-0000-7000-8000-000000000001';
const MAC = '0196a000-0000-7000-8000-000000000002';
const BUILD = '0196a000-0000-7000-8000-000000000003';

let runners: Array<Record<string, unknown>> = [];
let workspaces: Array<Record<string, unknown>> = [];
let reordered: string[][] = [];
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let location = '';
let onNavigate = vi.fn();

function RouterProbe() {
  const loc = useLocation();
  location = `${loc.pathname}${loc.search}`;
  return null;
}

function serve() {
  vi.mocked(api).mockImplementation((async (path: string, options?: { method?: string; body?: { ids?: string[] } }) => {
    if (path === '/workspaces/reorder' && options?.method === 'POST') {
      const ids = options.body?.ids ?? [];
      reordered.push(ids);
      const rank = new Map(ids.map((id, position) => [id, position]));
      workspaces = workspaces.map((w) => ({ ...w, position: rank.get(String(w.id)) ?? w.position }));
      return workspaces;
    }
    if (path === '/runners') return runners;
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
          <TasksSidePanel onNavigate={onNavigate} />
          <RouterProbe />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

const text = (el: Element | null | undefined) => el?.textContent?.trim() ?? null;
const head = () => container!.querySelector<HTMLElement>('.tp-group-workspaces .tp-group-head');
const addBtn = () => container!.querySelector<HTMLButtonElement>('.tp-group-workspaces .tp-group-add');
const rowNames = () => [...container!.querySelectorAll('.tp-group-workspaces .tp-workspace-name')].map(text);
const row = (name: string) =>
  [...container!.querySelectorAll<HTMLElement>('.tp-group-workspaces .tp-workspace-name')]
    .find((label) => label.textContent === name)!
    .closest<HTMLElement>('.tp-item')!;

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
  reordered = [];
  location = '';
  onNavigate = vi.fn();
  runners = [{ id: MAC, name: 'mac-mini', online: true }];
  workspaces = [
    { id: A, name: 'alpha', createdAt: '2026-01-01T00:00:00Z', position: 0, runnerId: MAC },
    { id: B, name: 'bravo', createdAt: '2026-01-02T00:00:00Z', position: 1, runnerId: MAC },
  ];
});

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
  }
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Workspaces + button (macOS parity)', () => {
  it('with one machine, clicking + opens its add-workspace page directly without folding the group', async () => {
    await visit(`/workspaces/${A}`);
    expect(head()!.querySelector('.tp-group-action')).toBeNull();
    expect(addBtn()!.getAttribute('aria-label')).toBe('New workspace');

    await act(async () => addBtn()!.click());
    await settle();

    expect(location).toBe(`/runners/${encodeId(MAC)}/new?add=1`);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(rowNames()).toEqual(['alpha', 'bravo']);
  });

  it('with multiple machines, + opens the New workspace on menu (Orbit Cloud first) and opens the chosen machine', async () => {
    runners = [
      { id: MAC, name: 'mac-mini', online: true },
      { id: CLOUD, name: 'managed-runner', online: true, managed: true },
      { id: BUILD, name: 'build-box', online: false },
    ];
    await visit(`/workspaces/${A}`);

    await act(async () => addBtn()!.click());
    await settle();

    const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).toBeTruthy();
    expect(menu!.textContent).toContain('New workspace on');
    const items = [...menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((el) => el.querySelector('.tp-new-workspace-name')?.textContent)).toEqual([
      'Orbit Cloud',
      'mac-mini',
      'build-box',
    ]);
    expect(items.map((el) => el.querySelector('.tp-new-workspace-detail')?.textContent)).toEqual([
      'No workspaces yet',
      '2 workspaces',
      'Offline · No workspaces yet',
    ]);
    expect(items.map((el) => el.querySelector('.tp-account-machine-dot')?.getAttribute('data-online'))).toEqual([
      'true',
      'true',
      'false',
    ]);

    // Picking a machine with workspaces opens /runners/:id/new?add=1.
    await act(async () => items[1].click());
    await settle();
    expect(location).toBe(`/runners/${encodeId(MAC)}/new?add=1`);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('picking a machine with no workspaces yet opens /runners/:id/new without ?add=1', async () => {
    runners = [
      { id: MAC, name: 'mac-mini', online: true },
      { id: BUILD, name: 'build-box', online: false },
    ];
    await visit(`/workspaces/${A}`);
    await act(async () => addBtn()!.click());
    await settle();

    const items = [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
    await act(async () => items[1].click());
    await settle();
    expect(location).toBe(`/runners/${encodeId(BUILD)}/new`);
  });
});

describe('default drag-to-reorder on workspace rows', () => {
  const ROW_HEIGHT = 36;

  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const sortable = this.closest('.tp-workspace-sortable');
      const siblings = sortable?.parentElement
        ? [...sortable.parentElement.querySelectorAll(':scope > .tp-workspace-sortable')]
        : [];
      const index = sortable ? Math.max(0, siblings.indexOf(sortable)) : 0;
      const top = index * ROW_HEIGHT;
      return {
        x: 0,
        y: top,
        top,
        left: 0,
        right: 240,
        bottom: top + ROW_HEIGHT,
        width: 240,
        height: ROW_HEIGHT,
        toJSON: () => ({}),
      } as DOMRect;
    });
  });

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    vi.restoreAllMocks();
  });

  it('drags a workspace row directly to reorder and swallows the trailing click without opening it', async () => {
    await visit(`/workspaces/${A}`);
    expect(rowNames()).toEqual(['alpha', 'bravo']);

    const target = row('alpha');
    const pointer = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        isPrimary: true,
        pointerType: 'mouse',
        clientX: x,
        clientY: y,
      });

    await act(async () => {
      target.dispatchEvent(pointer('pointerdown', 40, 18));
    });
    for (let step = 1; step <= 4; step += 1) {
      await act(async () => {
        document.dispatchEvent(pointer('pointermove', 40, 18 + (ROW_HEIGHT * step) / 4));
      });
    }
    const trailingClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    await act(async () => {
      document.dispatchEvent(pointer('pointerup', 40, 18 + ROW_HEIGHT));
    });
    await act(async () => {
      target.dispatchEvent(trailingClick);
    });
    await settle();

    expect(reordered).toEqual([[B, A]]);
    expect(rowNames()).toEqual(['bravo', 'alpha']);
    expect(location).toBe(`/workspaces/${A}`);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('a normal click without moving still opens the workspace', async () => {
    await visit(`/workspaces/${A}`);
    await act(async () => row('bravo').click());
    await settle();
    expect(reordered).toEqual([]);
    expect(location).toBe(`/workspaces/${B}`);
  });
});
