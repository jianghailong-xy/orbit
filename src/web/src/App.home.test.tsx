// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { ENGINE_CLI_NAMES, IOS_APP_STORE_URL, type LatestClientsResponse } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { BootGate } from './components/BootGate';
import { HOME_SEO } from './lib/homeSeo';
import { servesPublicHome } from './lib/publicHome';
import { ThemeProvider } from './lib/theme';
import { welcomeAgentPrompt } from './lib/welcomeCopy';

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

const HEADLINE = 'Distributed machines. Collaborating agents. Complex projects.';

const CLIENTS_PAYLOAD: LatestClientsResponse = {
  source: 'manifest',
  ios: { appStoreUrl: IOS_APP_STORE_URL, minOs: 'iOS 17+' },
  stable: {
    version: '0.4.2',
    tag: 'v0.4.2',
    publishedAt: '2026-12-18T00:00:00Z',
    macos: {
      version: '0.4.2',
      tag: 'v0.4.2',
      url: 'https://dl.orbitd.io/macos/v0.4.2/Orbitd-v0.4.2-arm64.dmg',
      filename: 'Orbitd-v0.4.2-arm64.dmg',
      minOs: 'macOS 14+',
    },
    android: {
      version: '0.4.2',
      tag: 'v0.4.2',
      url: 'https://dl.orbitd.io/android/v0.4.2/orbit-android-0.4.2.apk',
      filename: 'orbit-android-0.4.2.apk',
      minOs: 'Android 10+',
    },
  },
};

const originalUserAgent = navigator.userAgent;
const originalMaxTouchPoints = navigator.maxTouchPoints;

function setUserAgent(userAgent: string, maxTouchPoints = 0): void {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(window.navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
}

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
              : url === '/api/clients/latest'
                ? [200, CLIENTS_PAYLOAD]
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
  setUserAgent(originalUserAgent, originalMaxTouchPoints);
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
    expect(document.title).toBe(HOME_SEO.title);
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(HOME_SEO.description);
    expect(container.querySelector('.home-page header')).not.toBeNull();
    expect(container.querySelector('.home-page main')).not.toBeNull();
    expect(container.querySelector('.home-page footer')).not.toBeNull();
    expect([...container.querySelectorAll('.home-sec')].map((s) => s.id)).toEqual([
      'machines',
      'agents',
      'projects',
      'wiki',
      'cloud',
      'deploys',
      'anywhere',
      'pricing',
    ]);
    expect(container.querySelector('#faq')).toBeNull();
    expect(container.querySelector('.home-close h2')?.textContent).toBe('Start in Orbit Cloud.');
    expect(container.querySelector('.home-close p')?.textContent).toBe(
      'Sign up and start your first session with nothing to install. Add your own machines whenever you want.',
    );
  });

  it('is the front page whatever query the link to it carried', async () => {
    await visit('/?utm_source=newsletter');

    expect(addressBar()).toBe('/?utm_source=newsletter');
    expect(headline()).toBe(HEADLINE);
  });

  it('leads to sign in, the downloads and the help center, with no links to GitHub', async () => {
    await visit('/');

    expect(hrefOf('Sign in')).toEqual(['/login']);
    expect(hrefOf('Get started')).toEqual(['/login?mode=signup']);
    expect(hrefOf('Start on the web')).toEqual(['/login?mode=signup', '/login?mode=signup']);
    expect(hrefOf('Pricing')).toEqual(['#pricing', '#pricing']);
    expect(hrefOf('Docs')).toEqual(['/help', '/help']);
    expect(hrefOf('Download')).toEqual(['/download', '/download']);
    expect(hrefOf('Download apps')).toEqual(['/download']);
    expect(hrefOf('Privacy')).toEqual(['/privacy']);
    expect(
      [...container.querySelectorAll('.home-nav-links a')].map((a) => [a.textContent?.trim(), a.getAttribute('href')]),
    ).toEqual([
      ['Download', '/download'],
      ['Docs', '/help'],
      ['Pricing', '#pricing'],
    ]);
    expect(
      [...container.querySelectorAll('.home-footer nav a')].map((a) => [a.textContent?.trim(), a.getAttribute('href')]),
    ).toEqual([
      ['Download', '/download'],
      ['Docs', '/help'],
      ['Pricing', '#pricing'],
      ['Privacy', '/privacy'],
    ]);
    expect(hrefOf('GitHub')).toEqual([]);
    expect(hrefOf('Changelog')).toEqual([]);
    expect(hrefOf('Self-host')).toEqual([]);
    const hrefs = [...container.querySelectorAll('.home-page a')].map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((href) => /github\.com/i.test(href))).toBe(false);
    expect(container.textContent).not.toMatch(/open[- ]source/i);
    expect(container.textContent).not.toMatch(/\bMIT\b/);
    expect(container.textContent).not.toMatch(/self[- ]?host/i);
  });

  it('adapts the hero CTA for macOS and lazily loads phone QR codes when opening the popover', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15');
    await visit('/');

    expect(requests).toEqual([]);
    expect(hrefOf('Start on the web')).toEqual(['/login?mode=signup', '/login?mode=signup']);
    expect(hrefOf('Download for Mac')).toEqual(['/download', '/download']);

    const trigger = [...container.querySelectorAll('.home-cta button')].find((b) =>
      b.textContent?.includes('iPhone & Android'),
    ) as HTMLButtonElement | undefined;
    expect(trigger).toBeTruthy();

    await act(async () => {
      trigger!.click();
    });
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    expect(requests).toEqual(['/api/clients/latest']);
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelectorAll('.home-qr-svg')).toHaveLength(2);
    expect(dialog!.textContent).toContain('Stable · v0.4.2');
    expect(dialog!.querySelector('a[href="/download"]')?.textContent).toContain('All downloads & SHA-256');
    // After lazy fetch resolves, the Download for Mac pill points directly at the signed DMG.
    expect(hrefOf('Download for Mac')).toEqual([
      'https://dl.orbitd.io/macos/v0.4.2/Orbitd-v0.4.2-arm64.dmg',
      'https://dl.orbitd.io/macos/v0.4.2/Orbitd-v0.4.2-arm64.dmg',
    ]);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('offers Mobile & Mac apps popover on Linux and Windows desktops without claiming a desktop installer', async () => {
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36');
    await visit('/');

    expect(requests).toEqual([]);
    expect(hrefOf('Download for Mac')).toEqual([]);

    const trigger = [...container.querySelectorAll('.home-cta button')].find((b) =>
      b.textContent?.includes('Mobile & Mac apps'),
    ) as HTMLButtonElement | undefined;
    expect(trigger).toBeTruthy();

    await act(async () => {
      trigger!.click();
    });
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelectorAll('.home-qr-svg')).toHaveLength(2);
    expect(dialog!.textContent).toContain('Orbit for Mac');
  });

  it('shows a direct App Store link on iPhone/iPad and a direct APK button on Android with no QR popover', async () => {
    setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15', 5);
    await visit('/');

    expect(requests).toEqual([]);
    expect(hrefOf('App Store')).toEqual([IOS_APP_STORE_URL, IOS_APP_STORE_URL]);
    expect(hrefOf('Mac and Android')).toEqual(['/download']);
    expect(container.querySelector('.home-cta button')).toBeNull();

    setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36', 5);
    await visit('/');

    expect(requests).toEqual([]);
    expect(hrefOf('Download APK')).toEqual(['/download', '/download']);
    expect(hrefOf('Mac, iPhone & iPad')).toEqual(['/download']);
    expect(container.querySelector('.home-cta button')).toBeNull();
  });

  it('renders a single-line copyable command bar across macOS/Linux, Windows, and Ask an agent modes', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15');
    await visit('/');

    const section = () => container.querySelector('#machines')!;
    const code = () => section().querySelector('.home-cmdbar-code')!;
    const copyBtn = () => section().querySelector('.home-cmdbar-copy') as HTMLButtonElement;
    const modeBtn = (label: string) =>
      [...section().querySelectorAll('.home-cmdbar-tabs button')].find((b) => b.textContent === label) as HTMLButtonElement;

    // The code element holds only the exact single-line command — no shell prompt prefix or comments.
    expect(code().textContent).toBe(`curl -fsSL ${window.location.origin}/install.sh | bash`);
    expect(modeBtn('macOS & Linux').getAttribute('aria-pressed')).toBe('true');
    expect(modeBtn('Windows').getAttribute('aria-pressed')).toBe('false');
    expect(modeBtn('Ask an agent').getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      copyBtn().click();
    });
    expect(writeText).toHaveBeenLastCalledWith(`curl -fsSL ${window.location.origin}/install.sh | bash`);
    expect(copyBtn().textContent).toBe('Copied');

    // Switching to Windows swaps the single-line command in place and clears the Copied badge.
    await act(async () => {
      modeBtn('Windows').click();
    });
    expect(modeBtn('Windows').getAttribute('aria-pressed')).toBe('true');
    expect(code().textContent).toBe(`irm ${window.location.origin}/install.ps1 | iex`);
    expect(copyBtn().textContent).toBe('Copy');

    await act(async () => {
      copyBtn().click();
    });
    expect(writeText).toHaveBeenLastCalledWith(`irm ${window.location.origin}/install.ps1 | iex`);
    expect(copyBtn().textContent).toBe('Copied');

    // Switching to Ask an agent shows the single-line agent setup prompt in the same bar.
    await act(async () => {
      modeBtn('Ask an agent').click();
    });
    expect(modeBtn('Ask an agent').getAttribute('aria-pressed')).toBe('true');
    expect(code().textContent).toBe(welcomeAgentPrompt(window.location.origin));
    expect(copyBtn().textContent).toBe('Copy');

    await act(async () => {
      copyBtn().click();
    });
    expect(writeText).toHaveBeenLastCalledWith(welcomeAgentPrompt(window.location.origin));
    expect(copyBtn().textContent).toBe('Copied');

    // Visiting from a Windows browser selects the Windows command by default.
    setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
    await visit('/');
    expect(modeBtn('Windows').getAttribute('aria-pressed')).toBe('true');
    expect(code().textContent).toBe(`irm ${window.location.origin}/install.ps1 | iex`);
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

  it('shows the work-from-anywhere experience on computer and phone simultaneously', async () => {
    await visit('/');

    const anywhere = container.querySelector('#anywhere');
    expect(anywhere).not.toBeNull();
    expect(anywhere!.querySelector('h2')?.textContent).toContain('Work from anywhere.');

    const deviceLabels = [...anywhere!.querySelectorAll('.home-device-col > .home-note > b')].map((el) =>
      el.textContent?.trim(),
    );
    expect(deviceLabels).toEqual(['On your computer.', 'On your phone.']);

    // One desktop window and one phone handset share the same live Coordinator session without duplicate mobile frames.
    expect(anywhere!.querySelectorAll('.home-desktop')).toHaveLength(1);
    expect(anywhere!.querySelectorAll('.home-handset')).toHaveLength(1);
    expect(anywhere!.querySelector('.home-desktop')?.textContent).toContain('Merge to main');
    expect(anywhere!.querySelector('.home-handset')?.textContent).toContain('Merge to main');
    expect(anywhere!.querySelector('.home-handset')?.textContent).toContain('Queued for next turn');
    expect(anywhere!.textContent).toContain('One live workspace, every screen.');
    expect(anywhere!.textContent).toContain('Your laptop can stay closed.');
    expect(hrefOf('downloads page')).toEqual(['/download']);
    expect(requests).toEqual([]);
  });

  it('shows Free, Pro and Team plans with their limits and links', async () => {
    await visit('/');

    const pricing = container.querySelector('#pricing');
    expect(pricing).not.toBeNull();
    const plans = [...pricing!.querySelectorAll('.home-plan')];
    expect(plans.map((p) => p.querySelector('.home-plan-head b')?.textContent)).toEqual([
      'Free',
      'Pro',
      'Team',
    ]);
    expect(pricing!.textContent).toContain('Pay for cloud hardware, not for agents.');
    expect(pricing!.textContent).toContain('Own logins · $0 markup');
    // Every plan answers the same questions in the same order, so the cards compare line by line.
    const rows = plans.map((p) => [...p.querySelectorAll('.home-row .home-meta')].map((l) => l.textContent));
    expect(rows[0]).not.toContain('Sandbox cap');
    expect(rows[0]).toContain('Sandboxes');
    expect(rows[1]).toEqual(rows[0]);
    expect(rows[2]).toEqual(rows[0]);
    expect(plans[0].querySelector('.home-tag')).toBeNull();
    expect(pricing!.textContent).toContain('Shared projects, runners, secrets and approvals');
    expect(pricing!.textContent).toContain('Cloud Machine');
    expect(pricing!.textContent).toContain('2 cores · 4 GiB · 256 GiB disk');
    expect(pricing!.textContent).toContain('4 cores · 8 GiB · 512 GiB disk');
    expect(pricing!.textContent).toContain('4 cores · 8 GiB · 512 GiB disk / seat');
    expect(pricing!.textContent).toContain('+ 8 cores · 16 GiB · 1 TiB shared');
    expect(pricing!.textContent).not.toContain('kept 7d');
    expect(pricing!.textContent).not.toContain('kept 30d');
    expect(pricing!.textContent).not.toContain('Cloud Runner');
    expect(pricing!.textContent).toContain('50 GiB');
    expect(pricing!.textContent).toContain('500 GiB');
    expect(pricing!.textContent).toContain('1 TiB / seat · shared pool');
    expect(pricing!.textContent).toContain('100 core-h / mo · then $0.04/core-h');
    expect(pricing!.textContent).toContain('200 core-h/seat pooled · +$0.04/core-h');
    expect(pricing!.textContent).toContain('$0.04 per core-hour');
    expect(pricing!.textContent).toContain('First month $1');
    expect(pricing!.textContent).toContain('$1first month · then $15 / mo');
    expect(pricing!.textContent).toContain(
      'First-month $1 trial applies once per new Pro account and renews at $15 / month unless cancelled.',
    );
    expect(pricing!.textContent).toContain(
      'Each account may trial at most one Team at $1 / seat for the first month, renewing at $20 / seat / month unless cancelled.',
    );
    expect(pricing!.textContent).toContain('First month $1 / seat');
    expect(pricing!.textContent).toContain('$1first month / seat · then $20 / seat / mo');
    expect(pricing!.textContent).not.toContain('Coming soon');
    expect(pricing!.textContent).not.toContain('Request early access');
    expect(pricing!.textContent).not.toContain('Pre-1.0 pricing');
    expect(pricing!.textContent).not.toContain('after 1.0');
    expect(hrefOf('Start for free')).toEqual(['/login?mode=signup']);
    expect(hrefOf('Try Pro for $1')).toEqual(['/login?mode=signup']);
    expect(hrefOf('Try Team for $1')).toEqual(['/login?mode=signup']);
    expect(hrefOf('self-hosting guide')).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('scrolls #pricing into view when opened via /#pricing from /download', async () => {
    const scrolledIds: string[] = [];
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: HTMLElement) {
        scrolledIds.push(this.id);
      },
    });
    try {
      await visit('/download');
      const pricingLink = [...container.querySelectorAll('.download-nav-links a')].find(
        (a) => a.textContent?.trim() === 'Pricing',
      ) as HTMLAnchorElement | undefined;
      expect(pricingLink).toBeTruthy();

      await act(async () => {
        pricingLink!.click();
      });

      expect(window.location.pathname + window.location.hash).toBe('/#pricing');
      expect(scrolledIds).toContain('pricing');
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('draws one view at a time in its window, the one whose tab was pressed', async () => {
    await visit('/');
    const drawing = () => container.querySelector('[role="tabpanel"]')!;
    const selected = () =>
      [...container.querySelectorAll('[role="tab"]')].filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.textContent);

    expect(selected()).toEqual(['A project']);
    expect(drawing().textContent).toContain('Billing API v2');
    const nodes = [...drawing().querySelectorAll('.home-node')] as HTMLElement[];
    expect(nodes).toHaveLength(6);
    for (const node of nodes) {
      expect(node.style.top).toMatch(/^calc\(\d+(?:\.\d+)?% - var\(--home-node-h, 76px\) \/ 2\)$/);
    }

    await openTab('Your machines');
    expect(selected()).toEqual(['Your machines']);
    expect(drawing().textContent).toContain(`curl -fsSL ${window.location.origin}/install.sh | bash`);
    expect(drawing().querySelectorAll('.home-node')).toHaveLength(0);

    await openTab('Orbit Cloud');
    expect(drawing().textContent).toContain('sandbox_create');
    expect(drawing().textContent).toContain('sandbox_stop');

    const cloudSection = container.querySelector('#cloud');
    expect(cloudSection?.querySelector('h2')?.textContent).toContain('A cloud development environment ready when you sign up');
    expect(cloudSection?.querySelector('h2')?.textContent).toContain('elastic compute your agents use on demand and return at any time');
    expect(cloudSection?.querySelector('.home-cloud-stage')?.textContent).toContain('Elastic Sandboxes');
    expect(cloudSection?.querySelector('.home-cloud-stage')?.textContent).toContain('0 CPU · returned');
    expect(cloudSection?.querySelectorAll('.home-cloud-bridge .home-cloud-lane')).toHaveLength(2);
    expect(cloudSection?.querySelectorAll('.home-cloud-stage .home-cloud-vstem')).toHaveLength(3);
    expect(cloudSection?.querySelector('.home-cloud-pill--out')?.textContent).toContain('outputs persist to ~/Drive');
    expect(cloudSection?.querySelector('.home-cloud-drive .home-panel-head-right')?.textContent).toBe('Web & Phone');
    expect(cloudSection?.textContent).toContain('A cloud-based development environment for your agents');
    expect(cloudSection?.textContent).toContain('Elastic compute available at any time');

    await openTab('What needs you');
    expect(drawing().textContent).toContain('Confirm this task is done?');
    expect(container.querySelector('.home-caption')?.textContent).toBe(
      'Six sessions open, three of them waiting on you, each saying what it wants.',
    );
  });

  it('steps one pinned hero scene at a time on Space/Shift+Space without skipping a scene', async () => {
    await visit('/');
    const page = container.querySelector('.home-page') as HTMLDivElement;
    const pin = container.querySelector('.home-pin') as HTMLDivElement;
    const stage = pin.firstElementChild as HTMLDivElement;

    // Mirror a 900px desktop viewport where the natural-height stage (755px) sits below the 60px sticky nav
    // with slack beneath it, plus 356px hero above the pin and 4 stretches of 495px.
    const PIN_TOP = 356;
    const STICK_AT = 60;
    const STAGE_HEIGHT = 755;
    const TRAVEL = 4 * 495;
    stage.style.top = `${STICK_AT}px`;
    Object.defineProperty(pin, 'offsetHeight', { value: STAGE_HEIGHT + TRAVEL, configurable: true });
    Object.defineProperty(stage, 'offsetHeight', { value: STAGE_HEIGHT, configurable: true });
    page.getBoundingClientRect = () => new DOMRect(0, 0, 1400, 900);
    pin.getBoundingClientRect = () => new DOMRect(0, PIN_TOP - page.scrollTop, 1228, STAGE_HEIGHT + TRAVEL);

    const scrolledTo: number[] = [];
    let autoApplyScroll = true;
    page.scrollTo = ((arg: ScrollToOptions | number, y?: number) => {
      const top = typeof arg === 'number' ? (y ?? 0) : (arg.top ?? 0);
      scrolledTo.push(top);
      if (autoApplyScroll) {
        page.scrollTop = top;
        page.dispatchEvent(new Event('scroll'));
      }
    }) as typeof page.scrollTo;

    const selected = () =>
      [...container.querySelectorAll('[role="tab"]')]
        .filter((t) => t.getAttribute('aria-selected') === 'true')
        .map((t) => t.textContent);

    const press = async (init: KeyboardEventInit, target: EventTarget = window): Promise<KeyboardEvent> => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      await act(async () => {
        target.dispatchEvent(event);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      return event;
    };

    // From the very top of the page, Space pins the first scene, then steps through every scene one by one.
    expect((await press({ key: ' ', code: 'Space' })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['A project']);

    expect((await press({ key: ' ', code: 'Space' })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['Orbit Cloud']);

    expect((await press({ key: ' ', code: 'Space' })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['Your machines']);

    expect((await press({ key: ' ', code: 'Space' })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['What needs you']);
    // The final scene lands at the end of the pinned travel so the engines strip sits directly below the stage.
    expect(page.scrollTop).toBe(Math.ceil(PIN_TOP - STICK_AT + TRAVEL));

    // One more Space leaves the pinned stage cleanly to the engines strip and sections below.
    const afterPin = PIN_TOP - STICK_AT + TRAVEL + STAGE_HEIGHT;
    expect((await press({ key: ' ', code: 'Space' })).defaultPrevented).toBe(true);
    expect(page.scrollTop).toBe(afterPin);

    // Below the pinned stage, Space is left to native page scrolling.
    expect((await press({ key: ' ', code: 'Space' })).defaultPrevented).toBe(false);

    // Shift+Space walks back one scene at a time from just below the pin to the top of the page.
    expect((await press({ key: ' ', code: 'Space', shiftKey: true })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['What needs you']);

    expect((await press({ key: ' ', code: 'Space', shiftKey: true })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['Your machines']);

    expect((await press({ key: ' ', code: 'Space', shiftKey: true })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['Orbit Cloud']);

    expect((await press({ key: ' ', code: 'Space', shiftKey: true })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['A project']);

    expect((await press({ key: ' ', code: 'Space', shiftKey: true })).defaultPrevented).toBe(true);
    expect(page.scrollTop).toBe(0);

    // Starting late inside "A project" (where native Space's ~860px jump used to skip "Orbit Cloud" straight to
    // "Your machines"), pressing Space once moves strictly to "Orbit Cloud".
    page.scrollTop = 700;
    await act(async () => {
      page.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(selected()).toEqual(['A project']);
    expect((await press({ key: ' ', code: 'Space' })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['Orbit Cloud']);

    // Key repeat inside the pin is swallowed without jumping extra scenes.
    const beforeRepeat = page.scrollTop;
    expect((await press({ key: ' ', code: 'Space', repeat: true })).defaultPrevented).toBe(true);
    expect(page.scrollTop).toBe(beforeRepeat);

    // Rapid Space presses while smooth scroll is still animating advance one scene per press instead of stalling.
    autoApplyScroll = false;
    const countBefore = scrolledTo.length;
    await press({ key: ' ', code: 'Space' });
    await press({ key: ' ', code: 'Space' });
    expect(scrolledTo.slice(countBefore)).toEqual([
      Math.ceil(PIN_TOP - STICK_AT + (TRAVEL * 2) / 4) + 1,
      Math.ceil(PIN_TOP - STICK_AT + TRAVEL),
    ]);
    autoApplyScroll = true;

    // When a short viewport caps the stage at max-height (so the window may need vertical panning), the final
    // scene still lands at the start of its stretch so the reader sees the top of the window first.
    Object.defineProperty(stage, 'offsetHeight', { value: 900 - STICK_AT, configurable: true });
    Object.defineProperty(pin, 'offsetHeight', { value: 900 - STICK_AT + TRAVEL, configurable: true });
    page.dispatchEvent(new Event('wheel'));
    page.scrollTop = Math.ceil(PIN_TOP - STICK_AT + (TRAVEL * 2) / 4) + 1;
    await act(async () => {
      page.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(selected()).toEqual(['Your machines']);
    expect((await press({ key: ' ', code: 'Space' })).defaultPrevented).toBe(true);
    expect(selected()).toEqual(['What needs you']);
    expect(page.scrollTop).toBe(Math.ceil(PIN_TOP - STICK_AT + (TRAVEL * 3) / 4) + 1);

    // Space on a focused interactive button is left untouched for native activation.
    const tab = container.querySelector('[role="tab"]') as HTMLButtonElement;
    tab.focus();
    const buttonEvent = await press({ key: ' ', code: 'Space' }, tab);
    expect(buttonEvent.defaultPrevented).toBe(false);
  });

  it('switches scenes in place without scroll-jacking when the hero is unpinned on mobile', async () => {
    await visit('/');
    const page = container.querySelector('.home-page') as HTMLDivElement;
    const pin = container.querySelector('.home-pin') as HTMLDivElement;
    const stage = pin.firstElementChild as HTMLDivElement;
    const win = container.querySelector('.home-window') as HTMLDivElement;

    // On mobile/tablet (<= 1020px), CSS removes the sticky pin travel so pin and stage match height.
    Object.defineProperty(pin, 'offsetHeight', { value: 980, configurable: true });
    Object.defineProperty(stage, 'offsetHeight', { value: 980, configurable: true });
    win.scrollTop = 120;

    const scrollToSpy = vi.fn();
    page.scrollTo = scrollToSpy as typeof page.scrollTo;

    await openTab('Orbit Cloud');
    expect(scrollToSpy).not.toHaveBeenCalled();
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain('sandbox_create');
    expect(pin.dataset.heroShrink).toBeUndefined();
    expect((container.querySelector('.home-window') as HTMLDivElement).scrollTop).toBe(0);

    await openTab('Your machines');
    expect(scrollToSpy).not.toHaveBeenCalled();
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain('Add a machine');

    // Resizing from a panned state into the unpinned layout resets any leftover inner scrollTop.
    const activeWin = container.querySelector('.home-window') as HTMLDivElement;
    activeWin.scrollTop = 90;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(activeWin.scrollTop).toBe(0);

    // Space stays native when the hero is not pinned.
    const space = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    await act(async () => {
      window.dispatchEvent(space);
    });
    expect(space.defaultPrevented).toBe(false);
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
