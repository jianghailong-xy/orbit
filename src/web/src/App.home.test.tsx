// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { ENGINE_CLI_NAMES } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { BootGate } from './components/BootGate';
import { servesPublicHome } from './lib/publicHome';
import { ThemeProvider } from './lib/theme';

/**
 * The public front page: what a signed-out visitor sees at the root of Orbit's own hosted service, and nowhere
 * else. A server someone runs themselves still sends its root to sign in, a signed-in visitor still lands in the
 * app, and every other address still asks for a sign-in first.
 *
 * Mounted as main.tsx mounts it, the theme and BootGate around the App under the real BrowserRouter, so the
 * routes and BootGate's wait are the real ones. Which service the page is on is the one thing swapped: jsdom's
 * address is localhost. Every request the app makes is recorded.
 */

vi.mock('./lib/publicHome', () => ({ servesPublicHome: vi.fn(() => false) }));
vi.mock('./components/AppShell', async () => {
  const { Outlet } = await import('react-router-dom');
  return {
    AppShell: () => <div data-testid="shell"><Outlet /></div>,
    DocView: ({ children }: { children: ReactNode }) => children,
    FlushView: ({ children }: { children: ReactNode }) => children,
    BareView: ({ children }: { children: ReactNode }) => children,
  };
});

const HEADLINE = 'Every machine. Many agents. One project.';

let container: HTMLDivElement;
let root: Root | null = null;
let requests: string[] = [];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); // signed out
  requests = [];
  vi.mocked(servesPublicHome).mockReturnValue(true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requests.push(url);
      const answer: [number, unknown] =
        url === '/api/auth/setup-status'
          ? [200, { needsSetup: false }]
          : url === '/api/auth/methods'
            ? [200, { password: true, google: false, googleSignup: false }]
            : url === '/api/users/me'
              ? [200, { id: 'u1', email: 'ada@example.com', name: 'Ada', createdAt: '', preferences: {} }]
              : [200, []];
      return new Response(JSON.stringify(answer[1]), {
        status: answer[0],
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  // The theme follows the system's, and jsdom ships no matchMedia.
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
  await unmount();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function unmount(): Promise<void> {
  if (!root) return;
  const mounted = root;
  root = null;
  await act(async () => mounted.unmount());
  container.remove();
}

/** Load `path`, as a page load does: the address bar says it before the app first renders. */
async function visit(path: string): Promise<void> {
  await unmount();
  window.history.replaceState(null, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <BrowserRouter>
            <BootGate>
              <App />
            </BootGate>
          </BrowserRouter>
        </ThemeProvider>
      </QueryClientProvider>,
    );
  });
  // Long enough for a setup check or an account read to answer and what follows it to land.
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const addressBar = (): string => window.location.pathname + window.location.search;
const headline = (): string | undefined => container.querySelector('.home-page h1')?.textContent ?? undefined;
const hrefOf = (text: string): Array<string | null> =>
  [...container.querySelectorAll('.home-page a')].filter((a) => a.textContent === text).map((a) => a.getAttribute('href'));

async function openTab(name: string): Promise<void> {
  const tab = [...container.querySelectorAll('[role="tab"]')].find((t) => t.textContent === name);
  expect(tab, `the ${name} tab`).toBeTruthy();
  await act(async () => (tab as HTMLElement).click());
}

describe('the root of Orbit\'s hosted service, signed out', () => {
  it('is the front page, at its own address, with nothing asked of the server first', async () => {
    await visit('/');

    expect(addressBar()).toBe('/');
    expect(headline()).toBe(HEADLINE);
    expect(container.querySelector('input[type="password"]'), 'a login form').toBeNull();
    expect(requests).toEqual([]);
    expect(document.title).toBe('Orbit: every machine, many agents, one project');
  });

  it('is the front page whatever query the link to it carried', async () => {
    await visit('/?utm_source=newsletter');

    expect(addressBar()).toBe('/?utm_source=newsletter');
    expect(headline()).toBe(HEADLINE);
  });

  it('leads to sign in, the downloads, the help center and the source', async () => {
    await visit('/');

    expect(hrefOf('Sign in')).toEqual(['/login']);
    expect(hrefOf('Get started')).toEqual(['/login', '/login', '/login']);
    expect(hrefOf('Docs')).toEqual(['/help', '/help']);
    expect(hrefOf('Download')).toEqual(['/download', '/download']);
    expect(hrefOf('macOS, iPhone and Android')).toEqual(['/download']);
    expect(hrefOf('Privacy')).toEqual(['/privacy']);
    expect(hrefOf('GitHub')).toEqual(Array(2).fill('https://github.com/jianghailong-xy/orbit'));
    expect(hrefOf('Self-host')).toEqual([]);
  });

  it('names every engine the product runs, by the product\'s names, with its mark, and says nine because there are nine', async () => {
    await visit('/');

    const items = [...container.querySelectorAll('.home-engines .home-engine')];
    const named = items.map((item) => item.querySelector('b')?.textContent);
    expect(named).toEqual(Object.values(ENGINE_CLI_NAMES));
    // Every engine badge carries the product's own tile mark beside its name.
    expect(items.every((item) => item.querySelector('.home-engine-mark[aria-hidden="true"] .provider-tile'))).toBe(true);
    // The copy counts them in words ("Nine engines", "and six more"): a tenth engine has to change those too.
    expect(named).toHaveLength(9);
    expect(container.textContent).toContain('Nine engines, chosen per session.');
  });

  it('draws one view at a time in its window, the one whose tab was pressed', async () => {
    await visit('/');
    const drawing = () => container.querySelector('[role="tabpanel"]')!;
    const selected = () =>
      [...container.querySelectorAll('[role="tab"]')].filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.textContent);

    expect(selected()).toEqual(['A project']);
    expect(drawing().textContent).toContain('Billing API v2');
    expect(drawing().querySelectorAll('.home-node')).toHaveLength(6);

    await openTab('Your machines');
    expect(selected()).toEqual(['Your machines']);
    expect(drawing().textContent).toContain('curl -fsSL https://orbitd.io/install.sh | bash');
    expect(drawing().querySelectorAll('.home-node')).toHaveLength(0);

    await openTab('Orbit Cloud');
    expect(drawing().textContent).toContain('sandbox_create');

    await openTab('What needs you');
    expect(drawing().textContent).toContain('Confirm this task is done?');
    expect(container.querySelector('.home-caption')?.textContent).toBe(
      'Six sessions open, three of them waiting on you, each saying what it wants. A drawing with demo data.',
    );
  });

  it('is only the root: any other address of the app still asks for a sign-in and comes back', async () => {
    await visit('/tasks');

    expect(addressBar()).toBe('/login?next=%2Ftasks');
    expect(headline()).toBeUndefined();
  });
});

describe('the root anywhere else', () => {
  it('on a server someone runs themselves, signed out, goes to sign in after the setup check', async () => {
    vi.mocked(servesPublicHome).mockReturnValue(false);
    await visit('/');

    expect(addressBar()).toBe('/login');
    expect(headline()).toBeUndefined();
    expect(requests).toContain('/api/auth/setup-status');
  });

  it('on the hosted service, signed in, is the app', async () => {
    localStorage.setItem('orbit_token', 'access-token');
    await visit('/');

    expect(headline()).toBeUndefined();
    expect(container.querySelector('[data-testid="shell"]'), 'the app shell').not.toBeNull();
  });
});
