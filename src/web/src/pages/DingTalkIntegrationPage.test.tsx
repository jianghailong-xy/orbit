// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DINGTALK_APP_PERMISSIONS, DINGTALK_CONSOLE_URL, formatUiDate, type DingTalkAppChange, type DingTalkAppConnect, type DingTalkAppSettings, type DingTalkChatRoute,
  type DingTalkIntegration,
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
  CONNECT_ACCOUNT, DingTalkIntegrationPage, NOT_ALLOWED_NOTICE, NO_OWNER_HINT, ONE_CONSUMER_NOTE, SECRET_UNREADABLE_NOTICE, SEND_TEST,
} = await import('./DingTalkIntegrationPage');

const SECRET = 'dingtalk-secret-never-shown-again';
const saved = (over: Partial<DingTalkAppSettings> = {}): DingTalkAppSettings => ({
  clientId: 'ding-x', hasSecret: true, secretUnreadable: false, enabled: true, ownerStaffId: null, ownerName: null, connection: 'CONNECTED',
  defaultWorkspaceId: null, newSessionModel: null, groupTemplateId: null, alertsInDingTalk: false, approvalsInDingTalk: false, showOrbit: true, liveReplies: false, undelivered: [], nextAttemptAt: null, lastConnectedAt: '2026-12-23T08:00:00.000Z', lastMessageAt: null, lastError: null, quotaExceededAt: null,
  createdAt: '2026-12-23T07:00:00.000Z', updatedAt: '2026-12-23T07:00:00.000Z', ...over,
});

let server: DingTalkIntegration;
let groups: DingTalkChatRoute[];
let keys: unknown[];
let ownKeys: unknown[];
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
  groups = [];
  keys = [];
  ownKeys = [];
  refuse = null;
  requests = [];
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    requests.push({ method, path, ...(options.body === undefined ? {} : { body: structuredClone(options.body) }) });
    if (refuse && method !== 'GET') throw refuse;
    if (path === '/integrations/dingtalk/test' && method === 'POST') return { sent: true };
    if (path === '/integrations/dingtalk/connect-codes' && method === 'POST') return { code: 'ABCD2345', expiresAt: '2099-01-01T00:00:00.000Z' };
    if (path === '/workspaces') return [{ id: 'ws-1', name: 'orbit' }, { id: 'ws-2', name: 'docs' }];
    if (path === '/providers') return structuredClone(keys);
    if (path === '/providers/mine') return structuredClone(ownKeys);
    if (path === '/providers/pools' || path === '/providers/shared-pools' || path === '/runners') return [];
    if (path === '/integrations/dingtalk/chats') return { routes: structuredClone(groups), pending: null };
    const group = groups.find((g) => path === `/integrations/dingtalk/chats/${g.id}`);
    if (group && method === 'PATCH') return Object.assign(group, options.body, { disabledReason: (options.body as { enabled: boolean }).enabled ? null : 'OWNER' });
    if (group && method === 'DELETE') { groups = groups.filter((g) => g !== group); return { removed: true }; }
    if (path !== '/integrations/dingtalk') throw new Error(`the stand-in server has no ${method} ${path}`);
    if (method === 'PUT') server.app = saved({ clientId: (options.body as DingTalkAppConnect).clientId, connection: 'CONNECTING', lastConnectedAt: null });
    if (method === 'PATCH') server.app = { ...server.app!, ...(options.body as DingTalkAppChange) };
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
    expect(alerts()[0]).toContain(`DingTalk error x: no such pair. Orbit tries again at ${formatUiDate(new Date('2099-01-01T00:00:00.000Z'), 'en', { dateStyle: 'medium', timeStyle: 'short' })}.`);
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

  it('shows a one-time code to send to the bot, until somebody became the owner with it', async () => {
    server.app = saved();
    await open();
    expect(card('Your DingTalk account')!.textContent).toContain('Not connected');
    await click(button(CONNECT_ACCOUNT), CONNECT_ACCOUNT);
    expect(writes()).toEqual([{ method: 'POST', path: '/integrations/dingtalk/connect-codes' }]);
    const code = () => container!.querySelector('[aria-label="Your code"]');
    expect(code()!.textContent).toContain('ABCD2345');
    await click(button('Copy', code()!), 'Copy');
    expect(copied).toEqual(['ABCD2345']);
    // The page reads the app again when it is changed; by then the code was used.
    server.app = saved({ ownerStaffId: 'staff-1', ownerName: 'Ada' });
    await click(container!.querySelector('[role="switch"]'), 'Use this app');
    expect(card('Your DingTalk account')!.textContent).toContain('Connected as Ada.');
    expect(code()).toBeNull();
    expect(button('Connect a different account')).toBeTruthy();
  });

  it('chooses the default workspace of direct messages with PATCH, and clears it', async () => {
    server.app = saved();
    await open();
    const row = [...card('Your app')!.querySelectorAll<HTMLElement>('.admin-signin-row')]
      .find((r) => r.querySelector('.admin-signin-label')?.textContent?.trim() === 'Default workspace')!;
    const picker = () => row.querySelector<HTMLElement>('[role="combobox"]')!;
    await click(picker(), 'Default workspace');
    const docs = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === 'docs')!;
    await act(async () => {
      const init = { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 };
      docs.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' }));
      docs.dispatchEvent(new MouseEvent('mousedown', init));
      docs.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerType: 'mouse' }));
      docs.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      docs.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
    });
    await settle();
    expect(writes().at(-1)).toEqual({ method: 'PATCH', path: '/integrations/dingtalk', body: { defaultWorkspaceId: 'ws-2' } });
    expect(picker().textContent).toContain('docs');
    await click(row.querySelector('[aria-label="No default workspace"]'), 'clear');
    expect(writes().at(-1)?.body).toEqual({ defaultWorkspaceId: null });
  });

  describe('the model for new sessions', () => {
    const key = (slug: string, label: string, engines: string[]) => ({
      slug, label, engines, runtime: 'claude', presetSlug: null, defaultModel: 'glm-5.3', planUsage: null,
      models: [{ value: 'glm-5.3', label: 'GLM 5.3' }, { value: 'glm-5.3-air', label: 'GLM 5.3 Air' }],
    });
    const picker = (label: string) => {
      const id = [...card('Your app')!.querySelectorAll('[id]')].find((e) => e.textContent?.trim() === label)?.id;
      return id ? card('Your app')!.querySelector<HTMLElement>(`[role="combobox"][aria-labelledby="${id}"]`) : null;
    };
    const options = () => [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];
    async function pick(label: string, option: string): Promise<void> {
      await click(picker(label), label);
      const target = options().find((o) => o.textContent === option);
      expect(target, `${option} is offered`).toBeTruthy();
      await act(async () => {
        const init = { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 };
        target!.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' }));
        target!.dispatchEvent(new MouseEvent('mousedown', init));
        target!.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerType: 'mouse' }));
        target!.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
        target!.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
      });
      await settle();
    }

    it('follows the workspace until a key is chosen, then asks for its model, and no engine where there is one', async () => {
      keys = [key('gateway', 'Company gateway', ['claude'])];
      server.app = saved();
      await open();
      expect(picker('Model for new sessions')!.textContent).toContain('Same as the workspace');
      expect(picker('Model')).toBeNull();
      await pick('Model for new sessions', 'Company gateway');
      expect(writes().at(-1)?.body).toEqual({ newSessionModel: { engine: 'claude', provider: 'gateway', model: null } });
      expect(picker('Engine')).toBeNull();
      expect(picker('Model')!.textContent).toContain('Default model');
      await pick('Model', 'GLM 5.3 Air');
      expect(writes().at(-1)?.body).toEqual({ newSessionModel: { engine: 'claude', provider: 'gateway', model: 'glm-5.3-air' } });
      await pick('Model', 'Default model');
      expect(writes().at(-1)?.body).toEqual({ newSessionModel: { engine: 'claude', provider: 'gateway', model: null } });
      await pick('Model for new sessions', 'Same as the workspace');
      expect(writes().at(-1)?.body).toEqual({ newSessionModel: null });
      expect(picker('Model')).toBeNull();
    });

    it('offers the engines of a key that runs on several, and starts the model over with another one', async () => {
      keys = [key('gateway', 'Company gateway', ['claude', 'opencode'])];
      server.app = saved({ newSessionModel: { engine: 'claude', provider: 'gateway', model: 'glm-5.3-air' } });
      await open();
      expect(picker('Engine')!.textContent).toContain('Claude Code');
      expect(picker('Model')!.textContent).toContain('GLM 5.3 Air');
      await pick('Engine', 'OpenCode');
      expect(writes().at(-1)?.body).toEqual({ newSessionModel: { engine: 'opencode', provider: 'gateway', model: null } });
    });

    it('says when the key chosen was turned off or removed, by its name while it has one', async () => {
      ownKeys = [{ ...key('gateway', 'Company gateway', ['claude']), id: 'key-1', enabled: false }];
      server.app = saved({ newSessionModel: { engine: 'claude', provider: 'gateway', model: null } });
      await open();
      expect(alerts()).toEqual([
        "Company gateway is turned off, so this bot can't start new sessions. Turn it on again in Machines & models, or choose another here.",
      ]);
      expect(picker('Model for new sessions')!.textContent).toContain('Company gateway');
      expect(picker('Model')).toBeNull();
      await act(async () => root!.unmount());
      root = null;
      container!.remove();
      ownKeys = [];
      await open();
      expect(alerts()).toEqual(["gateway was removed, so this bot can't start new sessions. Choose another here."]);
    });
  });

  it('lists the messages that may not have arrived, each with its session, and nothing when there are none', async () => {
    server.app = saved();
    await open();
    expect(card('Messages that may not have arrived')).toBeUndefined();
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    server.app = saved({
      undelivered: [
        { sessionId: 's-1', title: 'Fix the export bug', state: 'UNKNOWN', error: 'no answer within 10s', at: '2026-12-24T08:00:00.000Z' },
        { sessionId: 's-2', title: null, state: 'GAVE_UP', error: null, at: '2026-12-24T07:00:00.000Z' },
        { sessionId: null, title: 'A runner is offline', state: 'UNKNOWN', error: null, at: '2026-12-24T06:00:00.000Z' },
      ],
    });
    await open();
    const rows = [...card('Messages that may not have arrived')!.querySelectorAll('li')];
    expect(rows[0].querySelector('a')?.getAttribute('href')).toBe('/sessions/s-1');
    expect(rows[0].textContent).toContain('Delivery unknown');
    expect(rows[0].textContent).toContain('no answer within 10s');
    expect(rows[1].textContent).toContain('A deleted session');
    expect(rows[1].textContent).toContain('Not delivered');
    expect(rows[2].textContent).toContain('A runner is offline');
    expect(rows[2].querySelector('a')).toBeNull();
  });

  it('has alerts off until they are turned on, and offers approvals in DingTalk only with them', async () => {
    server.app = saved();
    await open();
    const toggle = (label: string) => {
      const row = [...container!.querySelectorAll('.admin-signin-row')].find((r) => r.querySelector('.admin-signin-label')?.textContent === label);
      return row?.querySelector('[role="switch"]');
    };
    expect(toggle('Send alerts to DingTalk')?.getAttribute('aria-checked')).toBe('false');
    expect(toggle('Answer approvals in DingTalk')).toBeUndefined();
    await click(toggle('Send alerts to DingTalk'), 'Send alerts to DingTalk');
    expect(toggle('Answer approvals in DingTalk')?.getAttribute('aria-checked')).toBe('false');
    await click(toggle('Answer approvals in DingTalk'), 'Answer approvals in DingTalk');
    expect(writes().map((r) => r.body)).toEqual([{ alertsInDingTalk: true }, { approvalsInDingTalk: true }]);
  });

  it('shows Orbit in DingTalk until it is switched off, with or without alerts', async () => {
    server.app = saved();
    await open();
    const row = () => [...container!.querySelectorAll('.admin-signin-row')].find((r) => r.querySelector('.admin-signin-label')?.textContent === 'Show Orbit in DingTalk');
    const toggle = () => row()?.querySelector('[role="switch"]');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(row()?.textContent).toContain('no Open in Orbit link');
    await click(toggle(), 'Show Orbit in DingTalk');
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(writes().map((r) => r.body)).toEqual([{ showOrbit: false }]);
  });

  it('shows replies while they are written once that is switched on', async () => {
    server.app = saved();
    await open();
    const row = () => Array.from(container!.querySelectorAll('.admin-signin-row')).find((r) => r.textContent?.includes('Show replies as they are written'));
    const toggle = () => row()?.querySelector('[role="switch"]') ?? null;
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await click(toggle(), 'Show replies as they are written');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(writes().map((r) => r.body)).toEqual([{ liveReplies: true }]);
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

  it('lists the console steps in order, with the permissions copyable and a link to the console', async () => {
    await open();
    const steps = [...card('Set up the app in DingTalk')!.querySelectorAll('ol > li > .admin-signin-label')].map((s) => s.textContent);
    expect(steps).toEqual([
      'Create an internal app',
      'Add a robot that receives messages in Stream mode',
      'Grant it these permissions',
      'Enter its Client ID and Client Secret in Orbit',
      'Publish the app',
      'Connect your DingTalk account',
    ]);
    expect(container!.querySelector(`a[href="${DINGTALK_CONSOLE_URL}"]`)).toBeTruthy();
    for (const name of DINGTALK_APP_PERMISSIONS) await click(container!.querySelector(`[aria-label="Copy ${name}"]`), `Copy ${name}`);
    expect(copied).toEqual([...DINGTALK_APP_PERMISSIONS]);
    expect(container!.textContent).toContain(ONE_CONSUMER_NOTE);
  });
});

describe('the group template', () => {
  it('is saved trimmed, and cleared by a blank one', async () => {
    server.app = saved();
    await open();
    const save = () => field('Group template ID (optional)')!.closest('form')!.querySelector<HTMLButtonElement>('button')!;
    expect(field('Group template ID (optional)')!.value).toBe('');
    expect(save().disabled).toBe(true);
    await type(field('Group template ID (optional)'), ' tpl-1 ');
    await click(save(), 'Save');
    expect(field('Group template ID (optional)')!.value).toBe('tpl-1');
    expect(save().disabled).toBe(true);
    await type(field('Group template ID (optional)'), '');
    await click(save(), 'Save');
    expect(writes().map((w) => w.body)).toEqual([{ groupTemplateId: 'tpl-1' }, { groupTemplateId: null }]);
  });
});

describe('the connected groups', () => {
  const group = (over: Partial<DingTalkChatRoute>): DingTalkChatRoute => ({
    id: 'g-1', chatName: 'Release team', workspaceId: 'ws-1', permissionMode: 'auto', allowedSenders: null, people: [], maxConcurrentSessions: 2,
    sessionsPerDay: 20, sessionsToday: 1, enabled: true, disabledReason: null, confirmedAt: '2026-12-23T08:00:00.000Z', followsSession: null, ...over,
  });
  const row = (name: string) => card('Groups')?.querySelector<HTMLElement>(`li[aria-label="${name}"]`);

  it('says how to use one, and nothing about groups before there is an app', async () => {
    await open();
    expect(card('Groups')).toBeUndefined();
    server.app = saved();
    await open();
    expect(card('Groups')!.textContent).toContain('add it there and mention it');
    expect(card('Groups')!.textContent).toContain('send "@bot connect" there');
    expect(card('Groups')!.textContent).toContain('No groups are connected.');
  });

  it('shows each group\'s settings and why one is off, and switches and removes one', async () => {
    server.app = saved();
    groups = [
      group({}),
      group({ id: 'g-2', chatName: 'Gone', allowedSenders: [{ staffId: 's-1', name: 'Bob' }], enabled: false, disabledReason: 'BOT_REMOVED' }),
      group({ id: 'g-3', chatName: 'Mine', allowedSenders: [] }),
      group({ id: 'g-5', chatName: 'Made', allowedSenders: [], enabled: false, disabledReason: 'BOT_PENDING', followsSession: { id: 's-2', title: 'New' } }),
      group({ id: 'g-4', chatName: 'Export', allowedSenders: [], followsSession: { id: 's-1', title: 'Export bug' } }),
    ];
    await open();
    expect(row('Export')!.textContent).toContain('Follows Export bug · only you');
    expect(row('Export')!.textContent).not.toContain('started today');
    expect(row('Release team')!.textContent).toContain('orbit · Auto mode · Everyone in the group from your organization · up to 2 at a time, 20 a day');
    expect(row('Release team')!.textContent).toContain('1 session started today (UTC).');
    expect(row('Mine')!.textContent).toContain('only you');
    expect(row('Made')!.textContent).toContain('Waiting for the bot');
    expect(row('Made')!.querySelector('[role="switch"]')!.getAttribute('aria-disabled')).toBe('true');
    expect(row('Gone')!.textContent).toContain('1 person and you');
    expect(row('Gone')!.textContent).toContain('The bot was removed from the group. Add it back and mention it there');
    const gone = row('Gone')!.querySelector('[role="switch"]')!;
    expect(gone.hasAttribute('data-disabled') || gone.getAttribute('aria-disabled') === 'true').toBe(true);
    await click(row('Release team')!.querySelector('[role="switch"]'), 'the switch');
    expect(row('Release team')!.textContent).toContain('Switched off: mentions in the group start nothing.');
    await click(button('Remove', row('Mine')!), 'Remove');
    await click(button('Remove group', document.body), 'Remove group');
    expect(row('Mine')).toBeNull();
    expect(writes()).toEqual([
      { method: 'PATCH', path: '/integrations/dingtalk/chats/g-1', body: { enabled: false } },
      { method: 'DELETE', path: '/integrations/dingtalk/chats/g-3' },
    ]);
  });
});
