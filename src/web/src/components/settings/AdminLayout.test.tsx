// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { resetSettingsReturn } from '../../lib/settingsReturn';

/**
 * Admin drawn as Settings is (owner's choice A, docs/mocks/admin-settings-style): it takes over the window, no
 * app sidebar, a nav of its pages in four groups — Accounts (Users with its count, Sign-in), Support (User feedback
 * with a badge of the reports that wait for an answer, Help feedback), Server (Email, Model tiers with its row count),
 * Integrations (Feishu bots, DingTalk bots, GitHub App) — each setting's On / Off as a dot, and Back to Orbit and Esc return to the page Admin
 * was opened from, across pages inside it. The addresses stay /admin, /admin/sign-in, /admin/email and
 * /admin/integrations, with the GitHub App at /admin/integrations/github; Help feedback is /admin/help-feedback and
 * Model tiers /admin/model-tiers.
 *
 * Mounted through the real App routes under the real BrowserRouter; the pages are reduced to a line saying which
 * one answered.
 */

vi.mock('../../api', async (original) => ({ ...(await original<typeof import('../../api')>()), api: vi.fn() }));
const { api } = await import('../../api');
const apiMock = vi.mocked(api);

vi.mock('../AppShell', async () => {
  const { Outlet } = await import('react-router-dom');
  return {
    AppShell: () => (
      <div data-testid="app-shell">
        <Outlet />
      </div>
    ),
    DocView: ({ children }: { children: ReactNode }) => children,
    FlushView: ({ children }: { children: ReactNode }) => children,
    BareView: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../../pages/TaskRoute', () => ({ TaskRoute: () => <p data-page="tasks">the task list</p> }));
vi.mock('../WorkspaceConsole', () => ({ WorkspaceConsole: () => <p data-page="console">console</p> }));
vi.mock('../../pages/AdminUsersPage', () => ({ AdminUsersPage: () => <p data-page="users">users</p> }));
vi.mock('../../pages/AdminSignInPage', async (original) => ({
  ...(await original<typeof import('../../pages/AdminSignInPage')>()),
  AdminSignInPage: () => <p data-page="sign-in">sign-in</p>,
}));
vi.mock('../../pages/AdminEmailPage', async (original) => ({
  ...(await original<typeof import('../../pages/AdminEmailPage')>()),
  AdminEmailPage: () => <p data-page="email">email</p>,
}));
vi.mock('../../pages/AdminUserFeedbackPage', () => ({
  AdminUserFeedbackPage: () => <p data-page="user-feedback">user feedback</p>,
}));
vi.mock('../../pages/AdminHelpFeedbackPage', () => ({ AdminHelpFeedbackPage: () => <p data-page="help-feedback">help feedback</p> }));
vi.mock('../../pages/AdminModelTiersPage', async (original) => ({
  ...(await original<typeof import('../../pages/AdminModelTiersPage')>()),
  AdminModelTiersPage: () => <p data-page="model-tiers">model tiers</p>,
}));
vi.mock('../../pages/AdminSandboxesPage', async (original) => ({
  ...(await original<typeof import('../../pages/AdminSandboxesPage')>()),
  AdminSandboxesPage: () => <p data-page="sandboxes">sandboxes</p>,
}));
vi.mock('../../pages/AdminBillingPage', async (original) => ({
  ...(await original<typeof import('../../pages/AdminBillingPage')>()),
  AdminBillingPage: () => <p data-page="billing">billing</p>,
}));
vi.mock('../../pages/AdminIntegrationsPage', async (original) => ({
  ...(await original<typeof import('../../pages/AdminIntegrationsPage')>()),
  AdminIntegrationsPage: () => <p data-page="integrations">integrations</p>,
}));
vi.mock('../../pages/AdminDingTalkPage', async (original) => ({
  ...(await original<typeof import('../../pages/AdminDingTalkPage')>()),
  AdminDingTalkPage: () => <p data-page="dingtalk">dingtalk</p>,
}));
vi.mock('../../pages/AdminGithubPage', async (original) => ({
  ...(await original<typeof import('../../pages/AdminGithubPage')>()),
  AdminGithubPage: () => <p data-page="github">github</p>,
}));

let container: HTMLDivElement;
let root: Root | null = null;
/** What GET /users/me says of sandboxes on this server. */
let sandboxesAvailable: boolean;
let billingAvailable: boolean;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('orbit_token', 'access-token');
  resetSettingsReturn();
  sandboxesAvailable = false;
  billingAvailable = false;
  apiMock.mockImplementation((async (path: string) => {
    if (path === '/users/me') return { id: 'u1', role: 'ADMIN', sandboxesAvailable, billingAvailable };
    if (path === '/admin/users') return [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }];
    // Google: switched on but no secret saved, so not working: Off.
    if (path === '/admin/sign-in/google') {
      return { enabled: true, clientId: 'abc', hasSecret: false, secretUnreadable: false, signupPolicy: 'EXISTING_ACCOUNTS', redirectUri: 'x' };
    }
    if (path === '/admin/email') return { on: true };
    if (path === '/admin/model-tiers') return { rows: [{ id: 'r1' }, { id: 'r2' }], onServer: [] };
    if (path === '/admin/integrations/feishu') return { allowed: true, connectedApps: 0, enabledApps: 0 };
    if (path === '/admin/integrations/dingtalk') return { allowed: false, connectedApps: 0, enabledApps: 0 };
    // GitHub: saved, but switched off: Off.
    if (path === '/admin/integrations/github') {
      return { enabled: false, appId: '1', slug: 'x', clientId: 'Iv1', secretSaved: true, keySaved: true, secretUnreadable: false, callbackUrl: 'x', connectedUsers: 0, clonedWorkspaces: 0 };
    }
    if (path === '/admin/user-feedback?status=new') return { waiting: 2, rows: [], next: null, counts: { new: 1, planned: 0, resolved: 1, declined: 0 } };
    return [];
  }) as typeof api);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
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
    root = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  apiMock.mockReset();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function visit(path: string): Promise<void> {
  window.history.replaceState(null, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

async function go(path: string): Promise<void> {
  await act(async () => {
    window.history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await settle();
}

async function click(el: Element | null | undefined): Promise<void> {
  expect(el).toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
  });
  await settle();
}

const addressBar = (): string => window.location.pathname + window.location.search + window.location.hash;
const nav = () => container.querySelector('nav.settings-nav[aria-label="Admin"]')!;
const groups = () =>
  [...nav().querySelectorAll<HTMLElement>('[role="group"]')].map((group) => ({
    title: group.getAttribute('aria-label'),
    rows: [...group.querySelectorAll<HTMLAnchorElement>('a.settings-nav-row')].map((a) => ({
      label: a.querySelector('.settings-nav-label')?.textContent,
      href: a.getAttribute('href'),
      meta: a.querySelector('.settings-nav-meta')?.textContent ?? null,
      dot: a.querySelector('.settings-dot')?.getAttribute('aria-label') ?? null,
    })),
  }));
const active = () => nav().querySelector('a.settings-nav-row.active .settings-nav-label')?.textContent;
const page = () => container.querySelector('[data-page]')?.getAttribute('data-page');
const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name);

describe('the Admin window', () => {
  it('takes over the window with its own nav: four groups, a count on Users, On / Off on the rest', async () => {
    await visit('/admin');
    expect(container.querySelector('[data-testid="app-shell"]')).toBeNull();
    expect(nav().querySelector('.settings-title')?.textContent).toBe('Admin');
    expect(groups()).toEqual([
      {
        title: 'Accounts',
        rows: [
          { label: 'Users', href: '/admin', meta: '3', dot: null },
          { label: 'Sign-in', href: '/admin/sign-in', meta: null, dot: 'Off' },
        ],
      },
      {
        title: 'Support',
        rows: [
          { label: 'User feedback', href: '/admin/user-feedback', meta: null, dot: null },
          { label: 'Help feedback', href: '/admin/help-feedback', meta: null, dot: null },
        ],
      },
      {
        title: 'Server',
        rows: [
          { label: 'Email', href: '/admin/email', meta: null, dot: 'On' },
          { label: 'Model tiers', href: '/admin/model-tiers', meta: '2', dot: null },
        ],
      },
      {
        title: 'Integrations',
        rows: [
          { label: 'Feishu bots', href: '/admin/integrations', meta: null, dot: 'On' },
          { label: 'DingTalk bots', href: '/admin/integrations/dingtalk', meta: null, dot: 'Off' },
          { label: 'GitHub App', href: '/admin/integrations/github', meta: null, dot: 'Off' },
        ],
      },
    ]);
    expect(nav().querySelector('a[href="/admin/user-feedback"] .settings-nav-count')?.textContent).toBe('2');
    expect(page()).toBe('users');
    expect(active()).toBe('Users');
  });

  it('each row opens its page at the address it always had, and only that row is lit', async () => {
    await visit('/admin');
    for (const [label, address, answered] of [
      ['Sign-in', '/admin/sign-in', 'sign-in'],
      ['Email', '/admin/email', 'email'],
      ['Model tiers', '/admin/model-tiers', 'model-tiers'],
      ['Feishu bots', '/admin/integrations', 'integrations'],
      ['User feedback', '/admin/user-feedback', 'user-feedback'],
      ['Help feedback', '/admin/help-feedback', 'help-feedback'],
      ['GitHub App', '/admin/integrations/github', 'github'],
      ['DingTalk bots', '/admin/integrations/dingtalk', 'dingtalk'],
      ['Feishu bots', '/admin/integrations', 'integrations'],
      ['Users', '/admin', 'users'],
    ] as const) {
      await click([...nav().querySelectorAll('a.settings-nav-row')].find((a) => a.textContent?.includes(label)));
      expect(addressBar()).toBe(address);
      expect(page()).toBe(answered);
      expect(active()).toBe(label);
      expect(nav().querySelectorAll('a.settings-nav-row.active')).toHaveLength(1);
    }
  });

  it('has Sandboxes under Server where the server has sandboxes, and no such page where it has none', async () => {
    sandboxesAvailable = true;
    await visit('/admin');
    expect(groups()[2].rows.map((row) => row.label)).toEqual(['Email', 'Model tiers', 'Sandboxes']);
    await click(nav().querySelector('a[href="/admin/sandboxes"]'));
    expect(addressBar()).toBe('/admin/sandboxes');
    expect(page()).toBe('sandboxes');
    expect(active()).toBe('Sandboxes');
  });

  it('answers /admin/sandboxes as not found on a server without sandboxes', async () => {
    await visit('/admin/sandboxes');
    expect(nav().querySelector('a[href="/admin/sandboxes"]')).toBeNull();
    expect(page()).toBeUndefined();
  });

  it('has Billing under Server when billing is on, and no menu entry or page when billing is off', async () => {
    await visit('/admin/billing');
    expect(nav().querySelector('a[href="/admin/billing"]')).toBeNull();
    expect(page()).toBeUndefined();

    billingAvailable = true;
    await visit('/admin');
    expect(groups()[2].rows.map((row) => row.label)).toEqual(['Email', 'Model tiers', 'Billing']);
    await click(nav().querySelector('a[href="/admin/billing"]'));
    expect(addressBar()).toBe('/admin/billing');
    expect(page()).toBe('billing');
    expect(active()).toBe('Billing');
  });

  it('Back to Orbit returns to the page Admin was opened from, across pages inside it', async () => {
    await visit('/tasks?scope=mine');
    await go('/admin');
    await click(nav().querySelector('a[href="/admin/email"]'));
    await click(nav().querySelector('a[href="/admin/sign-in"]'));
    await click(button('Back to Orbit'));
    expect(addressBar()).toBe('/tasks?scope=mine');
    expect(container.querySelector('[data-testid="app-shell"]')).not.toBeNull();
  });

  it('Esc does what Back to Orbit does, unless something is open over the page', async () => {
    await visit('/tasks');
    await go('/admin/email');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(addressBar()).toBe('/admin/email');
    dialog.remove();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(addressBar()).toBe('/tasks');
  });
});
