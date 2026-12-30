// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TasksSidePanel } from './TasksSidePanel';
import { HelpDrawer } from './HelpDrawer';
import { GuidePanel } from './GuidePanel';
import { HELP_DRAWER_EVENT, HelpDrawerProvider } from '../lib/helpDrawer';
import { GuideProvider } from '../lib/guide';

/**
 * The ways into help on the web (board docs/mocks/help-center/01-web.png ⓪): the account menu's Help center row (the
 * full /help) and the ? key, which is a character while typing; Esc closes the drawer. The sidebar's foot holds the
 * account button and the guide's ✦ entrance (board docs/mocks/guide-in-ask/04 B), which opens the guide's own panel
 * and stays on the collapsed rail. The drawer's frame (①): Help center, articles only — the Ask tab is the guide's now.
 * The guide is there only when the server's capability read says it holds a DeepSeek key (§8 Q1 = A); without one
 * there is no ✦.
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

/** `helpAsk`: what `GET /auth/capabilities` says of the guide; null is a server from before the field. */
function serve(role: 'ADMIN' | 'MEMBER', helpAsk: { enabled: boolean } | null = { enabled: true }) {
  vi.mocked(api).mockImplementation((async (path: string) => {
    if (path === '/auth/capabilities') return { managedRunners: { enabled: false, contractVersion: 1 }, ...(helpAsk ? { helpAsk } : {}) };
    if (path === '/projects/sidebar') return [];
    if (path === '/runners') return [];
    if (path === '/workspaces') return [];
    if (path === '/sessions/counts') return [];
    if (path === '/users/me') return { id: 'me', name: 'Me', email: 'me@example.com', role, avatarUpdatedAt: null };
    if (path === '/wiki/spaces') return [];
    if (path === '/help') return { categories: [], articles: [] };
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

async function visit(path: string, onNavigate?: () => void): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  const next = createRoot(container);
  root = next;
  await act(async () => {
    next.render(
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={client}>
          <HelpDrawerProvider>
            <GuideProvider>
              <TasksSidePanel onNavigate={onNavigate} />
              <input aria-label="A field" />
              <textarea aria-label="A text area" />
              <div aria-label="An editor" contentEditable suppressContentEditableWarning />
              <HelpDrawer />
              <GuidePanel />
            </GuideProvider>
          </HelpDrawerProvider>
          <RouterProbe />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

const drawer = () => document.querySelector<HTMLElement>('aside.help-drawer');
const guide = () => document.querySelector<HTMLElement>('aside.guide-panel');
const guideButton = () => container!.querySelector<HTMLButtonElement>('.tp-user .tp-guide');

async function press(node: HTMLElement): Promise<void> {
  await act(async () => node.click());
  await settle();
}

/** A key pressed where focus is: on `target`, or on the page's body. */
async function key(init: KeyboardEventInit, target: HTMLElement = document.body): Promise<KeyboardEvent> {
  target.focus();
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  await settle();
  return event;
}
const QUESTION = { key: '?', code: 'Slash', shiftKey: true };

async function openAccountMenu(): Promise<void> {
  await press(container!.querySelector<HTMLButtonElement>('.tp-user-trigger')!);
}
const menuRows = () =>
  [...document.querySelectorAll('[role="menu"].tp-account-menu [role="menuitem"]:not(.tp-account-profile):not([aria-haspopup])')].map(
    (row) => row.textContent,
  );

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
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

describe('the sidebar foot', () => {
  it('holds the account button and, beside the avatar, the guide’s ✦ entrance', async () => {
    serve('MEMBER');
    await visit('/projects');
    const foot = container!.querySelector('.tp-user')!;
    expect([...foot.children].map((child) => child.className.split(' ')[0])).toEqual(['tp-user-trigger', 'tp-guide']);
    expect(guideButton()!.textContent).toBe('✦');
    expect(guideButton()!.querySelector('.tp-guide-unread')).toBeNull();
    expect(guideButton()!.getAttribute('aria-label')).toBe('Orbit Assistant');
    expect(guideButton()!.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('an unread update on feedback the person sent (guide-in-ask board 11)', () => {
  it('puts a red dot on ✦ and says how many there are', async () => {
    serve('MEMBER');
    const answers = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (path: string) => (path === '/help/ask/updates'
      ? { reports: [{ askId: 'a', feedbackId: 'f', title: 'Merge spins', count: 2, status: null, note: 'Found it.' }] }
      : answers(path))) as never);
    await visit('/projects');
    expect(guideButton()!.querySelector('.tp-guide-unread')).not.toBeNull();
    expect(guideButton()!.getAttribute('aria-label')).toBe('Orbit Assistant, 2 unread updates');
  });
});

describe('the guide’s ✦ entrance (board guide-in-ask 04 B)', () => {
  it('opens the guide’s panel and closes it again', async () => {
    serve('MEMBER');
    await visit('/projects');
    expect(guide()).toBeNull();
    await press(guideButton()!);
    expect(guide()).toBeTruthy();
    expect(guide()!.getAttribute('aria-label')).toBe('Orbit Assistant');
    expect(guide()!.querySelector('.guide-panel-title')!.textContent).toBe('✦Orbit Assistant');
    expect(guideButton()!.getAttribute('aria-pressed')).toBe('true');
    expect(drawer(), 'the guide is not the Help center').toBeNull();

    await press(guideButton()!);
    expect(guide()).toBeNull();
    expect(guideButton()!.getAttribute('aria-pressed')).toBe('false');
  });

  it('closes the narrow layout’s menu it was pressed in', async () => {
    serve('MEMBER');
    const onNavigate = vi.fn();
    await visit('/projects', onNavigate);
    await press(guideButton()!);
    expect(guide()).toBeTruthy();
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  it('is there on the collapsed rail, beside the avatar, and opens and closes the panel from it', async () => {
    localStorage.setItem('orbit:sidebar-collapsed', '1');
    serve('MEMBER');
    await visit('/projects');
    expect(container!.querySelector('.app-nav')!.className).toContain('collapsed');
    const foot = container!.querySelector('.app-nav.collapsed .tp-user')!;
    expect([...foot.children].map((child) => child.className.split(' ')[0])).toEqual(['tp-user-trigger', 'tp-guide']);
    await press(guideButton()!);
    expect(guide()).toBeTruthy();
    await press(guideButton()!);
    expect(guide()).toBeNull();
  });

  it('opens over the Help center, and closing it gives the Help center back', async () => {
    serve('MEMBER');
    await visit('/projects');
    await key(QUESTION);
    expect(drawer()).toBeTruthy();
    await press(guideButton()!);
    expect(guide()).toBeTruthy();
    expect(drawer()).toBeNull();
    expect(guide()!.querySelector('[aria-label="Back to Help center"]')).toBeTruthy();

    await press(guideButton()!);
    expect(guide()).toBeNull();
    expect(drawer()).toBeTruthy();
  });
});

describe('a server with no DeepSeek key (§8 Q1 = A)', () => {
  for (const [server, helpAsk] of [
    ['says it has no key', { enabled: false }],
    ['predates the capability', null],
  ] as const) {
    it(`${server}: no ✦ beside the avatar, expanded or on the collapsed rail`, async () => {
      serve('MEMBER', helpAsk);
      await visit('/projects');
      expect([...container!.querySelector('.tp-user')!.children].map((child) => child.className.split(' ')[0])).toEqual(['tp-user-trigger']);
      expect(guideButton()).toBeNull();
      expect(container!.textContent).not.toContain('✦');
      await act(async () => root!.unmount());
      container!.remove();
      root = null;

      localStorage.setItem('orbit:sidebar-collapsed', '1');
      serve('MEMBER', helpAsk);
      await visit('/projects');
      expect(container!.querySelector('.app-nav')!.className).toContain('collapsed');
      expect(container!.querySelector('.tp-guide')).toBeNull();
    });
  }

  it('the Help center still opens from the ? key, with nothing of the guide in it', async () => {
    serve('MEMBER', { enabled: false });
    await visit('/projects');
    await key(QUESTION);
    expect(drawer()).toBeTruthy();
    expect(guide()).toBeNull();
  });
});

describe('the help drawer', () => {
  it('opens the drawer frame: Help center, articles only (the Ask tab is the guide’s now), open in /help and close', async () => {
    serve('MEMBER');
    await visit('/projects');
    await key(QUESTION);
    const frame = drawer()!;
    expect(frame.getAttribute('aria-label')).toBe('Help center');
    expect(frame.querySelector('.help-drawer-title')?.textContent).toBe('Help center');
    expect(frame.querySelectorAll('[role="radio"]')).toHaveLength(0);
    expect(frame.textContent).not.toContain('Ask');
    expect(frame.querySelector('[data-help-pane="ask"]')).toBeNull();
    expect(frame.querySelector('[data-help-pane="articles"]')).toBeTruthy();

    await press(drawer()!.querySelector<HTMLElement>('[aria-label="Open in help center"]')!);
    expect(pathname).toBe('/help');
    expect(drawer()).toBeNull();

    await key(QUESTION);
    await press(drawer()!.querySelector<HTMLElement>('[aria-label="Close help"]')!);
    expect(drawer()).toBeNull();
  });

  it('opens at an article when asked by the window event others send', async () => {
    serve('MEMBER');
    await visit('/projects');
    await act(async () => {
      window.dispatchEvent(new CustomEvent(HELP_DRAWER_EVENT, { detail: { slug: 'machine-offline' } }));
    });
    expect(drawer()!.querySelector('[data-help-pane="article"]')?.getAttribute('data-help-slug')).toBe('machine-offline');
    expect(guide()).toBeNull();
  });
});

describe('the account menu', () => {
  it('has Help center before Settings and Admin, and it opens /help', async () => {
    serve('ADMIN');
    await visit('/projects');
    await openAccountMenu();
    expect(menuRows()).toEqual(['MachinesNone', 'Download apps', 'Help center', 'Settings', 'Admin', 'Log out']);

    const row = [...document.querySelectorAll<HTMLElement>('[role="menu"].tp-account-menu [role="menuitem"]')].find(
      (item) => item.textContent === 'Help center',
    )!;
    await press(row);
    expect(pathname).toBe('/help');
  });

  it('has Help center before Settings for a member too', async () => {
    serve('MEMBER');
    await visit('/projects');
    await openAccountMenu();
    expect(menuRows()).toEqual(['MachinesNone', 'Download apps', 'Help center', 'Settings', 'Log out']);
  });

  it('opens /download from the Download apps row', async () => {
    serve('MEMBER');
    await visit('/projects');
    await openAccountMenu();

    const row = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find(
      (item) => item.textContent?.trim() === 'Download apps',
    );
    expect(row).toBeDefined();
    await press(row!);
    expect(pathname).toBe('/download');
  });
});

describe('the ? key', () => {
  it('toggles the drawer from the page', async () => {
    serve('MEMBER');
    await visit('/projects');
    const event = await key(QUESTION);
    expect(drawer()).toBeTruthy();
    expect(event.defaultPrevented).toBe(true);
    await key(QUESTION);
    expect(drawer()).toBeNull();
  });

  it('is a character while typing: in an input, a textarea or an editable', async () => {
    serve('MEMBER');
    await visit('/projects');
    for (const label of ['A field', 'A text area', 'An editor']) {
      const target = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
      const event = await key(QUESTION, target);
      expect(drawer(), label).toBeNull();
      expect(event.defaultPrevented, label).toBe(false);
    }
  });

  it('is not taken with a modifier (⌘? / Ctrl+?)', async () => {
    serve('MEMBER');
    await visit('/projects');
    await key({ ...QUESTION, metaKey: true });
    await key({ ...QUESTION, ctrlKey: true });
    expect(drawer()).toBeNull();
  });
});

describe('Esc', () => {
  it('closes the open drawer, and an Esc that closes it is not passed on', async () => {
    serve('MEMBER');
    await visit('/projects');
    await key(QUESTION);
    expect(drawer()).toBeTruthy();
    let seen: boolean | null = null;
    const later = (event: KeyboardEvent) => (seen = event.defaultPrevented);
    document.addEventListener('keydown', later);
    await key({ key: 'Escape' });
    document.removeEventListener('keydown', later);
    expect(drawer()).toBeNull();
    expect(seen, 'Settings reads defaultPrevented and does not leave').toBe(true);
  });

  it('leaves Esc alone while the drawer is closed', async () => {
    serve('MEMBER');
    await visit('/projects');
    const event = await key({ key: 'Escape' });
    expect(event.defaultPrevented).toBe(false);
  });

  it('closes the drawer even from a field', async () => {
    serve('MEMBER');
    await visit('/projects');
    await key(QUESTION);
    await key({ key: 'Escape' }, document.querySelector<HTMLElement>('[aria-label="A field"]')!);
    expect(drawer()).toBeNull();
  });
});
