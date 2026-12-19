// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FEISHU_OPEN_DEFAULTS,
  type FeishuAppSettings,
  type FeishuIntegration,
  type FeishuSetupLookupResponse,
} from '@orbit/shared';
import { ApiError } from '../api';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const copied: string[] = [];
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn(async (text: string) => (copied.push(text), true)) }));

const { api } = await import('../api');
const { FeishuIntegrationPage } = await import('./FeishuIntegrationPage');

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let lastLocation = '';

function LocationSpy() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  return null;
}

const makeApp = (overrides: Partial<FeishuAppSettings> = {}): FeishuAppSettings => ({
  platform: 'LARK',
  appId: 'cli_a1b2c3d4e5f60708',
  hasSecret: true,
  secretUnreadable: false,
  enabled: true,
  messageDetail: 'FULL',
  approvalsInFeishu: true,
  showOrbit: true,
  alertsInFeishu: false,
  defaultWorkspaceId: null,
  ownerOpenId: null,
  ownerName: null,
  botName: 'Orbitd',
  lastConnectedAt: null,
  lastEventAt: null,
  lastError: null,
  connectedReplicas: 1,
  access: { mode: 'OWNER_ONLY', workspaceId: null, ...FEISHU_OPEN_DEFAULTS },
  createdAt: '2026-12-09T00:00:00.000Z',
  updatedAt: '2026-12-09T00:00:00.000Z',
  ...overrides,
});

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function open(initialPath = '/settings/integrations/feishu'): Promise<void> {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[initialPath]}>
        <QueryClientProvider client={client}>
          <LocationSpy />
          <FeishuIntegrationPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

async function click(el: Element | null | undefined, what: string): Promise<void> {
  expect(el, `${what} should be present`).toBeTruthy();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

async function type(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const findButton = (label: string) =>
  [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  for (const fn of Object.values(toast)) fn.mockReset();
  copied.length = 0;
  lastLocation = '';
  vi.mocked(api).mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe('Agent-First Feishu setup UI', () => {
  it('shows Set up with an agent prompt, hides Orbit agent CTA unless agentSetupReady, and copies /feishu-setup.md prompt', async () => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/integrations/feishu') return { allowed: true, app: null } satisfies FeishuIntegration;
      if (path === '/workspaces') return [];
      throw new ApiError('Not found', 404);
    });

    await open();
    expect(container!.textContent).toContain('Set up with an agent');
    expect(container!.textContent).toContain('/feishu-setup.md');
    expect(findButton('Set up with Orbit agent')).toBeUndefined();

    await click(findButton('Copy prompt'), 'Copy prompt');
    expect(copied[0]).toContain('/feishu-setup.md');

    await click(findButton('Having trouble?'), 'Having trouble?');
    expect(container!.textContent).toContain('/feishu-setup.md#troubleshooting');
  });

  it('shows Set up with Orbit agent when agentSetupReady is true and navigates to the new session', async () => {
    vi.mocked(api).mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === '/integrations/feishu') return { allowed: true, app: null, agentSetupReady: true } satisfies FeishuIntegration;
      if (path === '/integrations/feishu/agent-setup' && opts?.method === 'POST') {
        return { sessionId: '01a2558a-9eb7-735a-ad90-28ff41781ad1', workspaceId: 'ws-1', workspaceName: 'cloud', title: 'Set up Feishu bot' };
      }
      if (path === '/workspaces') return [];
      throw new ApiError('Not found', 404);
    });

    await open();
    await click(findButton('Set up with Orbit agent'), 'Set up with Orbit agent');
    expect(lastLocation).toMatch(/^\/sessions\//);
  });

  it('opens ?setup= approval card, strips ?setup= from URL, requires App Secret, and approves', async () => {
    const approveCalls: Array<{ path: string; body: unknown }> = [];
    let currentApp: FeishuAppSettings | null = null;
    const lookup: FeishuSetupLookupResponse = {
      userCode: 'WXYZ4-8K2QP',
      platform: 'LARK',
      appId: 'cli_a1b2c3d4e5f60708',
      requesterIp: '203.0.113.5',
      sameNetworkAsBrowser: true,
      status: 'PENDING',
      approvalExpiresAt: '2099-01-01T00:10:00.000Z',
      existingApp: null,
    };

    vi.mocked(api).mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/integrations/feishu') return { allowed: true, app: currentApp } satisfies FeishuIntegration;
      if (path === '/users/me') return { id: 'u1', email: 'owner@example.com', name: 'Owner' };
      if (path === '/integrations/feishu/setup-sessions/WXYZ4-8K2QP') return lookup;
      if (path === '/integrations/feishu/setup-sessions/WXYZ4-8K2QP/approve' && opts?.method === 'POST') {
        approveCalls.push({ path, body: opts.body });
        currentApp = makeApp();
        return { allowed: true, app: currentApp } satisfies FeishuIntegration;
      }
      if (path === '/workspaces') return [];
      if (path.startsWith('/integrations/feishu/chats')) return { routes: [], pending: null };
      throw new ApiError('Not found', 404);
    });

    await open('/settings/integrations/feishu?setup=WXYZ4-8K2QP');
    // URL query param stripped immediately to prevent reload throttling.
    expect(lastLocation).toBe('/settings/integrations/feishu');
    expect(container!.textContent).toContain('Approve Feishu app?');
    expect(container!.textContent).toContain('Same network as this browser');
    expect(container!.textContent).toContain('owner@example.com');

    const approveBtn = findButton('Approve & connect');
    expect(approveBtn?.disabled).toBe(true);

    const secretInput = container!.querySelector<HTMLInputElement>('.feishu-setup-approval input[type="password"]');
    await type(secretInput, 'my-secret-value');
    expect(findButton('Approve & connect')?.disabled).toBe(false);

    await click(findButton('Approve & connect'), 'Approve & connect');
    expect(approveCalls).toEqual([
      { path: '/integrations/feishu/setup-sessions/WXYZ4-8K2QP/approve', body: { appSecret: 'my-secret-value' } },
    ]);
  });

  it('requires confirmReplace checkbox when ?setup= replaces a different existing app (Decision D5)', async () => {
    const approveCalls: unknown[] = [];
    const existing = makeApp({ appId: 'cli_1122334455667788', botName: 'OldBot', ownerOpenId: 'ou_1', ownerName: 'Owner' });
    const lookup: FeishuSetupLookupResponse = {
      userCode: 'ABCD2-EFGH3',
      platform: 'LARK',
      appId: 'cli_a1b2c3d4e5f60708',
      requesterIp: '203.0.113.5',
      sameNetworkAsBrowser: false,
      status: 'PENDING',
      approvalExpiresAt: '2099-01-01T00:10:00.000Z',
      existingApp: {
        platform: 'LARK',
        appId: 'cli_1122334455667788',
        botName: 'OldBot',
        isSameApp: false,
        connectedGroupCount: 2,
      },
    };

    vi.mocked(api).mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === '/integrations/feishu') return { allowed: true, app: existing } satisfies FeishuIntegration;
      if (path === '/users/me') return { id: 'u1', email: 'owner@example.com', name: 'Owner' };
      if (path === '/integrations/feishu/setup-sessions/ABCD2-EFGH3') return lookup;
      if (path === '/integrations/feishu/setup-sessions/ABCD2-EFGH3/approve' && opts?.method === 'POST') {
        approveCalls.push(opts.body);
        return { allowed: true, app: makeApp() } satisfies FeishuIntegration;
      }
      if (path === '/workspaces') return [];
      if (path.startsWith('/integrations/feishu/chats')) return { routes: [], pending: null };
      throw new ApiError('Not found', 404);
    });

    await open('/settings/integrations/feishu?setup=ABCD2-EFGH3');
    expect(container!.textContent).toContain('This will replace your current Feishu app');
    expect(container!.textContent).toContain('all 2 connected group route(s)');

    const secretInput = container!.querySelector<HTMLInputElement>('.feishu-setup-approval input[type="password"]');
    await type(secretInput, 'replacement-secret');
    // Still disabled until confirmReplace checkbox is ticked.
    expect(findButton('Approve & connect')?.disabled).toBe(true);

    const checkbox = container!.querySelector<HTMLInputElement>('.feishu-replace-confirm input[type="checkbox"]');
    await click(checkbox, 'confirmReplace checkbox');
    expect(findButton('Approve & connect')?.disabled).toBe(false);

    await click(findButton('Approve & connect'), 'Approve & connect');
    expect(approveCalls).toEqual([{ appSecret: 'replacement-secret', confirmReplace: true }]);
  });

  it('never auto-generates an owner connect code on mount; generates only on explicit Step 4 click', async () => {
    let connectCodeCalls = 0;
    const connectedUnbound = makeApp({ connectedReplicas: 1, ownerOpenId: null });

    vi.mocked(api).mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === '/integrations/feishu') return { allowed: true, app: connectedUnbound } satisfies FeishuIntegration;
      if (path === '/integrations/feishu/connect-codes' && opts?.method === 'POST') {
        connectCodeCalls += 1;
        return { code: 'KQ7M2XPA', expiresAt: '2099-01-01T08:10:00.000Z', applink: 'https://applink.larksuite.com/client/bot/open?appId=cli_a1b2c3d4e5f60708' };
      }
      if (path === '/workspaces') return [];
      if (path.startsWith('/integrations/feishu/chats')) return { routes: [], pending: null };
      throw new ApiError('Not found', 404);
    });

    await open();
    expect(connectCodeCalls).toBe(0);
    await click(findButton('Generate owner code'), 'Generate owner code');
    expect(connectCodeCalls).toBe(1);
    expect(container!.textContent).toContain('KQ7M2XPA');
  });

  it('shows Day-2 Configure with an agent card and inline owner-name fix prompt when an app is already connected', async () => {
    const connectedWithUnreadableName = makeApp({
      connectedReplicas: 1,
      ownerOpenId: 'ou_owner',
      ownerName: null,
      botName: 'Orbitd',
    });

    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/integrations/feishu') return { allowed: true, app: connectedWithUnreadableName } satisfies FeishuIntegration;
      if (path === '/workspaces') return [];
      if (path.startsWith('/integrations/feishu/chats')) return { routes: [], pending: null };
      throw new ApiError('Not found', 404);
    });

    await open();
    expect(container!.textContent).toContain('Configure or troubleshoot with an agent');
    expect(container!.textContent).toContain('Orbitd');
    expect(container!.textContent).toContain('contact:user.base:readonly');

    await click(findButton('Copy prompt'), 'Copy prompt');
    expect(copied[0]).toContain('cli_a1b2c3d4e5f60708');
    expect(copied[0]).toContain('/feishu-setup.md#troubleshooting');

    await click(findButton('Copy fix prompt'), 'Copy fix prompt');
    expect(copied[1]).toContain('contact:user.base:readonly');
  });
});
