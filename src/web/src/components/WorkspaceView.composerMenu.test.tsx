// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/** A stylesheet itself, as text — the working directory is not the same under every runner. */
const stylesheet = (path: string): string => {
  const found = [resolve(process.cwd(), 'src', path), resolve(process.cwd(), 'src/web/src', path)].find(existsSync);
  if (!found) throw new Error(`${path} not found from the test working directory`);
  return readFileSync(found, 'utf8');
};
const indexCss = stylesheet('index.css');
/** The Orbit Menu's stylesheet, which holds the `attachment` variant the `+` menu asks for. */
const menuCss = stylesheet('components/ui/Floating.css');

/**
 * The composer's `+` menu.
 *
 * One component draws it for both clients, and the two clients draw it from opposite ends: this
 * menu opens upward, so the array's LAST entry sits beside the `+`, while the native menu
 * (ComposerView.swift `addMenu`) hands its items to the system first-nearest-the-button and gets
 * them back reversed. The order asserted below is therefore the order on screen, and it is the
 * native menu's order — Command under the thumb, Drive at the far end, a divider between the two
 * groups — which is what the phone screenshot this was reported from was missing. See
 * docs/mocks/composer-attach-menu-phone.html.
 *
 * The same two clients want different DENSITY, so the phone half of that lives in the Orbit Menu's
 * `attachment` variant (ui/Floating.css) under the phone breakpoint and is pinned here too: jsdom has
 * no layout engine, so the metrics are read off the stylesheet the way
 * WorkspaceView.projectBackLink.test.ts reads its flex contract.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn(), getSessionEventPage: vi.fn() };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSessionEventPage } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000b1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000b2');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000b3');

const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

const SESSION = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: '把 + 菜单排成 iOS 的样子',
  status: 'OPEN',
  provider: 'claude',
  createdAt: '2026-09-22T09:00:00Z',
  updatedAt: '2026-09-22T09:05:00Z',
};

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

describe('the composer + menu', { timeout: 60_000 }, () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let client: QueryClient | null = null;

  const mounted = (): HTMLDivElement => {
    if (!container) throw new Error('WorkspaceView is not mounted');
    return container;
  };

  const mount = async (): Promise<void> => {
    vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
    const nextClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    const nextContainer = document.createElement('div');
    const nextRoot = createRoot(nextContainer);
    client = nextClient;
    container = nextContainer;
    root = nextRoot;
    document.body.appendChild(nextContainer);
    await act(async () => {
      nextRoot.render(
        <QueryClientProvider client={nextClient}>
          <MemoryRouter initialEntries={[`/sessions/${SESSION_PUBLIC}`]}>
            <WorkspaceView runner={RUNNER} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
  };

  /** Opens the menu the way a thumb does, and hands back the popup as the menu mounted it. */
  const openMenu = async (): Promise<HTMLElement> => {
    await mount();
    await act(async () => {
      await vi.waitFor(
        () => expect(mounted().querySelector('[aria-label="Add attachment"]')).not.toBeNull(),
        { timeout: 20_000, interval: 20 },
      );
    });
    const button = mounted().querySelector<HTMLElement>('[aria-label="Add attachment"]')!;
    await act(async () => {
      button.click();
    });
    await act(async () => {
      await vi.waitFor(() => expect(document.querySelector('.composer-attach-menu')).not.toBeNull(), {
        timeout: 20_000,
        interval: 20,
      });
    });
    const menu = document.querySelector<HTMLElement>('.composer-attach-menu');
    if (!menu) throw new Error(`the + menu did not open:\n${mounted().innerHTML.slice(0, 2000)}`);
    return menu;
  };

  /** What the menu draws, top to bottom. The divider counts as a row: it is what groups them. */
  const drawn = (menu: HTMLElement): (string | undefined)[] =>
    [...menu.querySelectorAll('[role="menuitem"], [role="separator"]')].map((el) => {
      if (el.getAttribute('role') === 'separator') return '─';
      // Shell appends what one particular session cannot do. Which session this is has nothing to
      // do with the order the menu draws its rows in, which is what this test is about.
      return el.textContent?.trim().replace(/ \(session unavailable\)$/, '');
    });

  const item = (menu: HTMLElement, label: string): HTMLElement => {
    const found = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.trim().startsWith(label),
    );
    if (!found) throw new Error(`no ${label} row in the menu:\n${menu.outerHTML}`);
    return found;
  };

  // What /auth/capabilities answers: the Documents switch (ORBIT_DRIVE_ENABLED).
  let capabilities: unknown = { managedRunners: { enabled: false }, documents: { enabled: true } };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    capabilities = { managedRunners: { enabled: false }, documents: { enabled: true } };
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('EventSource', FakeEventSource);
    apiMock.mockReset();
    apiMock.mockImplementation((path: string) => {
      const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
      if (path === '/auth/capabilities') return reply(capabilities);
      if (path === '/users/me') {
        return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
      }
      if (path === '/workspaces') {
        return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
      }
      if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
        if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
        if (path.includes('/diff')) return reply({ files: [] });
        if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
        if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
        return reply(SESSION);
      }
      if (path.startsWith('/sessions')) return reply([SESSION]);
      if (path.startsWith('/tasks/evidence-decisions/pending')) {
        return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
      }
      if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
      if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
      return reply([]);
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
  });

  afterEach(async () => {
    const mountedRoot = root;
    const mountedClient = client;
    const node = container;
    root = null;
    client = null;
    container = null;
    try {
      if (mountedRoot) await act(async () => mountedRoot.unmount());
    } finally {
      if (mountedClient) {
        await mountedClient.cancelQueries();
        mountedClient.clear();
      }
      node?.remove();
      document.body.innerHTML = '';
      delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      vi.unstubAllGlobals();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    }
  });

  it('draws the native menu: command group under the thumb, media group above the rule', async () => {
    const menu = await openMenu();

    expect(drawn(menu)).toEqual(['Drive', 'File', 'Image', '─', 'Shell', 'Skill', 'Command']);
    // …in the variant that sizes it like the native one on a phone (below).
    expect(menu.dataset.variant).toBe('attachment');
  });

  it('offers Drive when the capability member is absent (a server from before the switch)', async () => {
    capabilities = { managedRunners: { enabled: false } };
    const menu = await openMenu();
    expect(drawn(menu)).toContain('Drive');
  });

  it('leaves out Drive, and asks nothing of the drive, when Drive is off', async () => {
    capabilities = { managedRunners: { enabled: false }, documents: { enabled: false } };
    const menu = await openMenu();
    expect(drawn(menu)).toEqual(['File', 'Image', '─', 'Shell', 'Skill', 'Command']);
    expect(apiMock.mock.calls.filter(([path]) => /^\/(drive|documents)/.test(String(path)))).toEqual([]);
  });

  it('gives Command and Shell the glyphs the native menu gives them', async () => {
    const menu = await openMenu();

    expect(item(menu, 'Command').querySelector('svg[data-glyph="slash-command"]')).not.toBeNull();
    // The terminal box, which @ant-design/icons v6 spells `CodeOutlined`.
    expect(item(menu, 'Shell').querySelector('.anticon-code')).not.toBeNull();
    // …and the SQL monitor that appeared in neither client is gone for good.
    expect(menu.querySelector('.anticon-console-sql')).toBeNull();
  });
});

/** The body of every `@media (max-width: 600px)` block, brace-matched — what a phone gets. */
function phoneBlocks(css: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const query = '@media (max-width: 600px)';
  let from = 0;
  for (;;) {
    const at = css.indexOf(query, from);
    if (at < 0) return ranges;
    const open = css.indexOf('{', at);
    let depth = 0;
    let end = open;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    ranges.push([at, end + 1]);
    from = end + 1;
  }
}

describe('the composer menu on a phone', () => {
  const css = menuCss;
  const ranges = phoneBlocks(css);
  const phone = ranges.map(([from, to]) => css.slice(from, to)).join('\n');
  const desktop = ranges.reduceRight((acc, [from, to]) => acc.slice(0, from) + acc.slice(to), css);
  const box = /\.orbit-menu\[data-variant='attachment'\]\s*\{([^}]*)\}/.exec(phone)?.[1] ?? '';
  const row = /\.orbit-menu\[data-variant='attachment'\] \.orbit-menu-item\s*\{([^}]*)\}/.exec(phone)?.[1] ?? '';

  it('is sized like the native one', () => {
    // The box, in the numbers the iOS screenshot measures: 250 wide, 42.4 rows, 17px type and
    // a 26px corner.
    expect(box).toMatch(/min-width:\s*250px/);
    expect(box).toMatch(/border-radius:\s*26px/);
    expect(row).toMatch(/height:\s*42\.4px/);
    expect(row).toMatch(/font-size:\s*17px/);
    // The rule between the two groups is the menu's own, as the phone has drawn it all along: the
    // 9.5px/24px inset this file pinned under the replaced menu never reached the screen, that
    // menu's own rule outranking it (measured in docs/evidence/base-ui-migration/p2.2/revision-2).
    expect(phone).not.toMatch(/orbit-menu-separator/);
    // One row's label ("Shell (session unavailable)") is wider than 250 at 17px. A card that
    // wraps it stops reading as the native menu, so 250 is a floor and the row stays one line.
    expect(box).toMatch(/width:\s*max-content/);
    expect(desktop).toMatch(/\.orbit-menu-item\s*\{[^}]*white-space:\s*nowrap/);
  });

  it('leaves the desktop menu at the ordinary density', () => {
    // Desktop is the box the mock's "before" column measured; a phone-sized menu there would be a
    // menu nobody asked for, so the metrics must not leak out of the breakpoint.
    expect(desktop).not.toContain('42.4px');
    expect(desktop).not.toMatch(/attachment[^}]*250px/);
    // Nor does the page restyle the `+` menu around the variant, at either size.
    expect(indexCss).not.toMatch(/\.composer-attach-menu[^{]*\{/);
  });
});

/**
 * The card's contents start where its 24px corner stops curving, 24px in from the outer edge: the
 * staged thumbnails, the text, and — under them — the `+`'s left arm. Lining up the `+`'s arm
 * rather than its centre was chosen on 2026-09-27 over leaving the button centred on the corner's
 * own centre, so a `+` that drifts back onto the corner is a regression, not a tidy-up. jsdom has
 * no layout, so the `+` is placed the way the stylesheet places it: border, toolbar padding, the
 * icon's offset inside its circle, and PlusOutlined's own margin.
 */
describe('the composer card, 24px in', () => {
  const css = indexCss;
  const ranges = phoneBlocks(css);
  const phone = ranges.map(([from, to]) => css.slice(from, to)).join('\n');
  const desktop = ranges.reduceRight((acc, [from, to]) => acc.slice(0, from) + acc.slice(to), css);
  const px = (sheet: string, rule: RegExp) => Number(rule.exec(sheet)?.[1]);

  it('starts the thumbnails and the text where the corner stops curving', () => {
    expect(px(desktop, /\.composer-box\s*\{[^}]*border-radius:\s*([\d.]+)px/)).toBe(24);
    // 1px of border + 23. The mirror behind the textarea claims the same declaration, and so does
    // the Orbit Textarea the composer types in.
    expect(desktop).toMatch(
      /\.composer-field \.composer-mirror,\s*\.composer-field textarea\.orbit-textarea\s*\{[^}]*padding:\s*12px 23px 2px/,
    );
    expect(desktop).toMatch(/\.composer-attachments\s*\{[^}]*padding:\s*12px 23px 0/);
  });

  it("puts the +'s left arm on that line too, at both sizes, with Send mirroring it", () => {
    const icon = px(desktop, /\.composer-box \.composer-attach-btn\.orbit-button\s*\{[^}]*font-size:\s*([\d.]+)px/);
    // PlusOutlined draws its bar from x=152 of its 64–960 viewBox.
    const margin = ((152 - 64) / 896) * icon;
    const leftArm = (sheet: string) =>
      1 +
      // Three values, so the right side (Send's) is the same as the left.
      px(sheet, /\.composer-toolbar\s*\{[^}]*padding:\s*[\d.]+px ([\d.]+)px [\d.]+px;/) +
      (px(sheet, /\.composer-box \.composer-send\.orbit-button\s*\{[^}]*\swidth:\s*([\d.]+)px/) - icon) / 2 +
      margin;
    expect(leftArm(desktop)).toBeCloseTo(24, 1);
    expect(leftArm(phone)).toBeCloseTo(24, 1);
  });

  it("matches toolbar pills to the +'s 32px capsule height and hover wash without changing thumbnails", () => {
    const endHeight = (sheet: string) =>
      px(sheet, /\.composer-box \.composer-send\.orbit-button\s*\{[^}]*\sheight:\s*([\d.]+)px/);
    expect(px(desktop, /\.composer-toolbar \.composer-pill\s*\{[^}]*\sheight:\s*([\d.]+)px/)).toBe(endHeight(desktop));
    expect(px(phone, /\.composer-toolbar \.composer-pill\s*\{[^}]*\sheight:\s*([\d.]+)px/)).toBe(endHeight(phone));
    expect(desktop).toMatch(/\.composer-toolbar \.composer-pill\s*\{[^}]*border-radius:\s*999px/);
    expect(desktop).toMatch(/\.composer-toolbar \.orbit-select\[data-size='small'\]\s*\{[^}]*height:\s*100%[^}]*border-radius:\s*999px/);
    expect(desktop).toMatch(/\.composer-model-chip\s*\{[^}]*height:\s*32px[^}]*border-radius:\s*999px/);
    expect(desktop).toMatch(/\.composer-box \.composer-attach-btn\.orbit-button\[data-popup-open\]\s*\{[^}]*background:\s*var\(--orbit-control-hover-bg\)/);
    expect(desktop).toMatch(
      /\.composer-toolbar \.composer-pill:hover,\s*\.composer-toolbar \.composer-pill\[data-popup-open\],\s*\.composer-toolbar \.composer-pill:has\(\.orbit-select\[data-open\]\)\s*\{[^}]*background:\s*var\(--orbit-control-hover-bg\)/,
    );
    expect(desktop).toMatch(/\.composer-optimize:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--orbit-control-hover-bg\)/);
    // Base `.composer-pill` still keeps 6px corners for staged `.composer-attach` thumbnails.
    expect(px(desktop, /(?:^|\n)\.composer-pill\s*\{[^}]*border-radius:\s*([\d.]+)px/)).toBe(6);
  });
});
