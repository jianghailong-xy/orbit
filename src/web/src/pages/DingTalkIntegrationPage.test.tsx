// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DINGTALK_APP_PERMISSIONS, DINGTALK_CONSOLE_URL, type DingTalkAppConnect, type DingTalkAppSettings, type DingTalkIntegration,
} from '@orbit/shared';
import { ApiError } from '../api';

/**
 * Settings → Integrations → DingTalk: the account's own DingTalk app. The Client ID and Client Secret are saved with one PUT, which
 * asks DingTalk first: a refusal shows DingTalk's own reason and leaves the account without an app. The secret is written, never
 * read back. The page shows the connection, the last error, the quota and this server's pause, the setup steps, and a test button that
 * waits for an owner. Over a stand-in for the server.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../lib/toast', () => ({ useToast: () => toast }));
const copied: string[] = [];
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn(async (text: string) => (copied.push(text), true)) }));
const { api } = await import('../api');
const {
  DingTalkIntegrationPage, NOT_ALLOWED_NOTICE, NO_OWNER_HINT, ONE_CONSUMER_NOTE, SECRET_UNREADABLE_NOTICE, SEND_TEST,
} = await import('./DingTalkIntegrationPage');

const SECRET = 'dingtalk-secret-never-shown-again';
const saved = (over: Partial<DingTalkAppSettings> = {}): DingTalkAppSettings => ({
  clientId: 'ding-x', hasSecret: true, secretUnreadable: false, enabled: true, ownerStaffId: null, ownerName: null, connection: 'CONNECTED',
  nextAttemptAt: null, lastConnectedAt: '2026-12-23T08:00:00.000Z', lastMessageAt: null, lastError: null, quotaExceededAt: null,
  createdAt: '2026-12-23T07:00:00.000Z', updatedAt: '2026-12-23T07:00:00.000Z', ...over,
});

let server: DingTalkIntegration;
let refuse: ApiError | null;
let requests: Array<{ method: string; path: string; body?: unknown }>;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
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
async function open(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <DingTalkIntegrationPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}
const field = (label: string) => {
  const forId = [...container!.querySelectorAll('label')].find((l) => l.textContent === label)?.htmlFor;
  return forId ? container!.querySelector<HTMLInputElement>(`[id="${forId}"]`) : null;
};
const button = (label: string, within: ParentNode = container!) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
const card = (title: string) =>
  [...container!.querySelectorAll<HTMLElement>('.orbit-card')].find((c) => c.querySelector('.orbit-card-title')?.textContent === title);
const badge = () => card('Your app')?.querySelector('.orbit-card-head .orbit-badge')?.textContent;
const alerts = () => [...container!.querySelectorAll('[role="alert"]')].map((a) => a.textContent ?? '');
const writes = () => requests.filter((r) => r.method !== 'GET');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  for (const fn of Object.values(toast)) fn.mockReset();
  copied.length = 0;
  server = { allowed: true, pausedUntil: null, app: null };
  refuse = null;
  requests = [];
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    requests.push({ method, path, ...(options.body === undefined ? {} : { body: structuredClone(options.body) }) });
    if (refuse && method !== 'GET') throw refuse;
    if (path === '/integrations/dingtalk/test' && method === 'POST') return { sent: true };
    if (path !== '/integrations/dingtalk') throw new Error(`the stand-in server has no ${method} ${path}`);
    if (method === 'PUT') server.app = saved({ clientId: (options.body as DingTalkAppConnect).clientId, connection: 'CONNECTING', lastConnectedAt: null });
    if (method === 'PATCH') server.app = { ...server.app!, ...(options.body as { enabled: boolean }) };
    if (method === 'DELETE') server.app = null;
    return structuredClone(server);
  });
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  document.body.innerHTML = '';
});

describe('Settings → Integrations → DingTalk', () => {
  it('saves the Client ID and Client Secret trimmed in one PUT, and never shows the secret again', async () => {
    await open();
    expect(card('Your app')).toBeUndefined();
    expect(button('Connect')?.disabled).toBe(true);
    await type(field('Client ID'), '  ding-new ');
    expect(button('Connect')?.disabled, 'no secret yet').toBe(true);
    await type(field('Client Secret'), `${SECRET} `);
    expect(field('Client Secret')?.type).toBe('password');
    await click(button('Connect'), 'Connect');
    expect(writes()).toEqual([{ method: 'PUT', path: '/integrations/dingtalk', body: { clientId: 'ding-new', clientSecret: SECRET } }]);
    expect(toast.success).toHaveBeenCalledWith('DingTalk app saved', 'DingTalk accepted the Client ID and Client Secret.');
    expect(card('Connect your app')).toBeUndefined();
    expect(badge()).toBe('Connecting');
    expect(card('Your app')!.textContent).toContain('ding-new');
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it("shows DingTalk's own reason when it refuses the credentials, and clears it once a field changes", async () => {
    refuse = new ApiError('DingTalk did not accept this Client ID and Client Secret: no such pair (code invalidClientIdOrSecret). Nothing was saved.', 400);
    await open();
    await type(field('Client ID'), 'ding-x');
    await type(field('Client Secret'), 'wrong');
    await click(button('Connect'), 'Connect');
    expect(alerts().join()).toContain('no such pair (code invalidClientIdOrSecret). Nothing was saved.');
    expect(card('Your app')).toBeUndefined();
    await type(field('Client Secret'), 'another');
    expect(alerts()).toEqual([]);
  });

  it('says how the connection stands, the last error with the next attempt, and when the last message came', async () => {
    server.app = saved({ connection: 'RETRYING', lastError: 'DingTalk error x: no such pair', nextAttemptAt: '2099-01-01T00:00:00.000Z' });
    await open();
    expect(badge()).toBe('Not connected');
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toContain(`DingTalk error x: no such pair. Orbit tries again at ${new Date('2099-01-01T00:00:00.000Z').toLocaleString()}.`);
    expect(card('Your app')!.textContent).toContain('None received yet');
  });

  it("shows the organization's quota and this server's pause", async () => {
    server = { allowed: true, pausedUntil: '2099-01-01T00:00:00.000Z', app: saved({ quotaExceededAt: '2026-12-23T08:30:00.000Z' }) };
    await open();
    expect(badge()).toBe('Connected');
    expect(alerts().some((a) => a.includes('DingTalk is paused on this server'))).toBe(true);
    expect(alerts().some((a) => a.includes("Over DingTalk's monthly quota"))).toBe(true);
  });

  it('keeps the test message for an app with an owner, and sends it with one POST', async () => {
    server.app = saved();
    await open();
    expect(button(SEND_TEST)?.disabled).toBe(true);
    expect(container!.textContent).toContain(NO_OWNER_HINT);
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    server.app = saved({ ownerStaffId: 'staff-1', ownerName: 'Ada' });
    await open();
    expect(container!.textContent).toContain('Goes to Ada in their chat with the bot.');
    await click(button(SEND_TEST), SEND_TEST);
    expect(writes()).toEqual([{ method: 'POST', path: '/integrations/dingtalk/test' }]);
    expect(toast.success).toHaveBeenCalledWith('Test message sent', 'Look for it in your chat with the bot.');
  });

  it('switches the app off, replaces its credentials, and removes it after a question', async () => {
    server.app = saved();
    await open();
    await click(container!.querySelector('[role="switch"]'), 'Use this app');
    expect(badge()).toBe('Off');
    await click(button('Replace credentials'), 'Replace credentials');
    expect(field('Client ID')?.value).toBe('ding-x');
    expect(field('Client Secret')?.value).toBe('');
    await click(button('Cancel'), 'Cancel');
    expect(card('Replace credentials')).toBeUndefined();
    await click(button('Remove app'), 'Remove app');
    expect(writes().map((r) => r.method)).toEqual(['PATCH']);
    await click(button('Remove app', document.body.querySelector('.orbit-popconfirm') ?? document.body.lastElementChild!), 'the confirmation');
    expect(writes().map((r) => r.method)).toEqual(['PATCH', 'DELETE']);
    expect(card('Connect your app')).toBeTruthy();
  });

  it('says a saved secret can no longer be read', async () => {
    server.app = saved({ secretUnreadable: true, connection: 'DISCONNECTED' });
    await open();
    expect(badge()).toBe('Needs its Client Secret');
    expect(alerts()).toContain(SECRET_UNREADABLE_NOTICE);
  });

  it('takes no credentials while the server has DingTalk bots off, and shows the app it keeps as off', async () => {
    server.allowed = false;
    await open();
    expect(alerts()[0]).toContain(NOT_ALLOWED_NOTICE);
    expect(field('Client ID')?.disabled).toBe(true);
    expect(button('Connect')?.disabled).toBe(true);
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    server.app = saved({ connection: 'DISCONNECTED' });
    await open();
    expect(badge()).toBe('Off');
    expect(button('Replace credentials')?.disabled).toBe(true);
  });

  it('lists the console steps in order, with the permission copyable and a link to the console', async () => {
    await open();
    const steps = [...card('Set up the app in DingTalk')!.querySelectorAll('ol > li > .admin-signin-label')].map((s) => s.textContent);
    expect(steps).toEqual([
      'Create an internal app',
      'Add a robot that receives messages in Stream mode',
      'Grant it this permission',
      'Enter its Client ID and Client Secret in Orbit',
      'Publish the app',
    ]);
    expect(container!.querySelector(`a[href="${DINGTALK_CONSOLE_URL}"]`)).toBeTruthy();
    await click(container!.querySelector(`[aria-label="Copy ${DINGTALK_APP_PERMISSIONS[0]}"]`), 'Copy');
    expect(copied).toEqual([...DINGTALK_APP_PERMISSIONS]);
    expect(container!.textContent).toContain(ONE_CONSUMER_NOTE);
  });
});
