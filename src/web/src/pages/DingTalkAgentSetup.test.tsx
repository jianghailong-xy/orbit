// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DingTalkAppSettings, DingTalkIntegration, DingTalkSetupLookupResponse } from '@orbit/shared';
import { ApiError } from '../api';

/** Agent-first DingTalk setup on the settings page (docs/design/dingtalk-bot.md §10), over a stand-in for the server. */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const copied: string[] = [];
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn(async (text: string) => (copied.push(text), true)) }));
const { api } = await import('../api');
const { DingTalkIntegrationPage } = await import('./DingTalkIntegrationPage');
const { dingtalkAgentPrompt } = await import('./DingTalkAgentSetup');

const PAGE = '/settings/integrations/dingtalk';
const CODE = 'WXYZ4-8K2QP';
const saved = (over: Partial<DingTalkAppSettings> = {}): DingTalkAppSettings => ({
  clientId: 'ding-x', hasSecret: true, secretUnreadable: false, enabled: true, ownerStaffId: null, ownerName: null, connection: 'CONNECTED',
  defaultWorkspaceId: null, newSessionModel: null, alertsInDingTalk: false, approvalsInDingTalk: false, showOrbit: true, liveReplies: false, undelivered: [], nextAttemptAt: null, lastConnectedAt: null,
  lastMessageAt: null, lastError: null, quotaExceededAt: null, createdAt: '2026-12-28T07:00:00.000Z', updatedAt: '2026-12-28T07:00:00.000Z', ...over,
});
const staged = (over: Partial<DingTalkSetupLookupResponse> = {}): DingTalkSetupLookupResponse => ({
  userCode: CODE, clientId: 'ding-staged', requesterIp: '203.0.113.5', sameNetworkAsBrowser: true, status: 'PENDING',
  approvalExpiresAt: '2099-01-01T00:00:00.000Z', existingApp: null, ...over,
});

let server: DingTalkIntegration;
let request: DingTalkSetupLookupResponse | null;
let refuse: ApiError | null;
let writes: Array<{ path: string; body?: unknown }>;
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let location = '';

function LocationSpy() {
  const at = useLocation();
  location = `${at.pathname}${at.search}`;
  return null;
}
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function open(path = PAGE): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={client}>
          <LocationSpy />
          <DingTalkIntegrationPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}
async function click(element: Element | null | undefined, what: string): Promise<void> {
  expect(element, `${what} is on screen`).toBeTruthy();
  await act(async () => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await settle();
}
async function type(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const text = () => container!.textContent ?? '';
const button = (label: string) => [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
const approval = () => container!.querySelector<HTMLElement>('.feishu-setup-approval');
const secret = () => approval()?.querySelector<HTMLInputElement>('input[type="password"]');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  for (const fn of Object.values(toast)) fn.mockReset();
  copied.length = 0;
  server = { allowed: true, pausedUntil: null, app: null };
  request = staged();
  refuse = null;
  writes = [];
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    if (options.method === 'POST') writes.push({ path, body: options.body });
    if (refuse && options.method === 'POST') throw refuse;
    if (path === '/integrations/dingtalk') return structuredClone(server);
    if (path === '/users/me') return { id: 'u1', email: 'owner@example.com', name: 'Owner' };
    if (path === '/workspaces' || path === '/runners' || path.startsWith('/providers')) return [];
    if (path === '/integrations/dingtalk/chats') return { routes: [], pending: null };
    if (path === '/integrations/dingtalk/agent-setup') return { sessionId: '01a2558a-9eb7-735a-ad90-28ff41781ad1', workspaceId: 'ws-1', workspaceName: 'cloud', title: 'Set up DingTalk bot' };
    if (path === `/integrations/dingtalk/setup-sessions/${CODE}` && request) return request;
    if (path === `/integrations/dingtalk/setup-sessions/${CODE}/approve`) {
      server.app = saved({ clientId: 'ding-staged' });
      return { allowed: true, pausedUntil: null, app: server.app };
    }
    if (path === `/integrations/dingtalk/setup-sessions/${CODE}/deny`) return { status: 'DENIED' };
    throw new ApiError('Setup code not found.', 404);
  });
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe('agent-first DingTalk setup', () => {
  it('offers the prompt, and Orbit\'s own agent only where it can run', async () => {
    await open();
    expect(text()).toContain('Set up with an agent');
    expect(button('Set up with Orbit agent')).toBeUndefined();
    await click(button('Copy prompt'), 'Copy prompt');
    expect(copied).toEqual([dingtalkAgentPrompt(window.location.origin, null)]);
    expect(copied[0]).toContain('/dingtalk-setup.md');
    await click(button('Having trouble?'), 'Having trouble?');
    expect(text()).toContain('/dingtalk-setup.md#troubleshooting');
  });

  it('starts Orbit\'s agent and opens its session', async () => {
    server.agentSetupReady = true;
    await open();
    await click(button('Set up with Orbit agent'), 'Set up with Orbit agent');
    expect(writes.map((w) => w.path)).toEqual(['/integrations/dingtalk/agent-setup']);
    expect(location).toMatch(/^\/sessions\//);
  });

  it('opens a linked request, takes the code out of the address, and connects it with the Client Secret', async () => {
    server.agentSetupReady = true;
    await open(`${PAGE}?setup=${CODE}`);
    expect(location).toBe(PAGE);
    for (const shown of [CODE, 'ding-staged', '203.0.113.5', 'Same network as this browser', 'owner@example.com']) expect(approval()?.textContent).toContain(shown);
    expect(button('Approve & connect')?.disabled).toBe(true);
    await type(secret(), ' the-secret ');
    await click(button('Approve & connect'), 'Approve & connect');
    expect(writes).toEqual([{ path: `/integrations/dingtalk/setup-sessions/${CODE}/approve`, body: { clientSecret: 'the-secret' } }]);
    expect(approval()).toBeNull();
    expect(text()).toContain('DingTalk app ding-staged is saved.');
    expect(button('Configure with Orbit agent')).toBeTruthy();
  });

  it('keeps the request open, with DingTalk\'s reason, when the secret is refused', async () => {
    await open(`${PAGE}?setup=${CODE}`);
    refuse = new ApiError('DingTalk did not accept this Client ID and Client Secret', 400);
    await type(secret(), 'mistyped');
    await click(button('Approve & connect'), 'Approve & connect');
    expect(approval()?.textContent).toContain('DingTalk did not accept this Client ID and Client Secret');
    expect(secret()?.value).toBe('mistyped');
  });

  it('replaces another app only once that is ticked', async () => {
    server.app = saved({ ownerStaffId: 'staff-1', ownerName: 'Alice' });
    request = staged({ existingApp: { clientId: 'ding-x', isSameApp: false, connectedGroupCount: 2 } });
    await open(`${PAGE}?setup=${CODE}`);
    expect(approval()?.textContent).toContain('Replacing ding-x removes its 2 connected groups');
    await type(secret(), 'the-secret');
    expect(button('Approve & connect')?.disabled).toBe(true);
    await click(approval()!.querySelector('input[type="checkbox"]'), 'the confirmation');
    await click(button('Approve & connect'), 'Approve & connect');
    expect(writes.map((w) => w.body)).toEqual([{ clientSecret: 'the-secret', confirmReplace: true }]);
  });

  it('takes a code typed by hand, declines it, and says when one is unknown or over', async () => {
    await open();
    const enter = async (value: string) => {
      await click(button('Have a setup code from an agent? Enter it here'), 'the code link');
      await type(container!.querySelector<HTMLInputElement>('input[aria-label="DingTalk setup code"]'), value);
      await click(button('Check code'), 'Check code');
    };
    await enter(CODE.toLowerCase());
    await click(button('Decline'), 'Decline');
    expect(writes.map((w) => w.path)).toEqual([`/integrations/dingtalk/setup-sessions/${CODE}/deny`]);
    expect(approval()).toBeNull();

    request = staged({ status: 'EXPIRED' });
    await enter(`https://orbit.example.test${PAGE}?setup=${CODE}`);
    expect(approval()?.textContent).toContain('This setup request has expired');
    expect(secret()).toBeFalsy();
    await click(button('Dismiss'), 'Dismiss');

    request = null;
    await enter(CODE);
    expect(approval()?.textContent).toContain('This setup code was not found');
  });

  it('tells the agent what is wrong with a connected app, and shows the progress until the owner is connected', async () => {
    server.app = saved({ connection: 'RETRYING', lastError: 'invalid clientId or clientSecret', quotaExceededAt: '2026-12-28T07:00:00.000Z' });
    await open();
    expect(container!.querySelector('[aria-label="DingTalk setup progress"]')).toBeTruthy();
    await click(button('Copy prompt'), 'Copy prompt');
    for (const said of ['ding-x', 'it is not connected (invalid clientId or clientSecret)', 'monthly API quota', 'my DingTalk account is not connected yet']) {
      expect(copied[0]).toContain(said);
    }
    expect(dingtalkAgentPrompt('https://o.test', saved({ ownerStaffId: 'staff-1' }))).not.toContain('Current issue');
  });

  it('is gone while the server has DingTalk bots off, and the progress once the owner is connected', async () => {
    server = { allowed: false, pausedUntil: null, app: null };
    await open(`${PAGE}?setup=${CODE}`);
    expect(text()).not.toContain('Set up with an agent');
    expect(approval()).toBeNull();
    await act(async () => root!.unmount());
    container!.remove();
    server = { allowed: true, pausedUntil: null, app: saved({ ownerStaffId: 'staff-1', ownerName: 'Alice' }) };
    await open();
    expect(text()).toContain('Configure or troubleshoot with an agent');
    expect(container!.querySelector('[aria-label="DingTalk setup progress"]')).toBeNull();
  });
});
