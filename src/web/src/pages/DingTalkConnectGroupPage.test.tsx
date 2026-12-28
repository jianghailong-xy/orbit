// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DingTalkChatPending } from '@orbit/shared';
import { ApiError } from '../api';

/**
 * Orbit's confirm page for connecting a DingTalk group (docs/design/dingtalk-bot.md §5.1), opened from the link the bot sent the
 * owner: it names the group, asks for the workspace and advises one of its own, says what the permission mode lets the group do
 * and what the group will read, asks who may start sessions among those DingTalk has shown, and the two limits, and confirms
 * with one POST. A link that no longer works is said to, with nothing to submit. Over a stand-in for the server.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('../lib/toast', () => ({ useToast: () => toast }));

import { api } from '../api';
import { DingTalkConnectGroupPage } from './DingTalkConnectGroupPage';

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let pending: DingTalkChatPending | null;
let workspaces: Array<{ id: string; name: string; enabled: boolean; runner: { name: string; displayName: string } }>;
let posted: unknown[];
let refuse: Error | null;

beforeEach(() => {
  pending = {
    chatName: 'Release team', expiresAt: '2099-01-01T00:00:00.000Z', connected: false,
    people: [{ staffId: 'staff-bob', name: 'Bob' }, { staffId: 'staff-carol', name: 'Carol' }, { staffId: 'staff-dan', name: null }],
    sessions: [
      { id: 's-1', title: 'Export bug', workspaceId: 'ws-1', permissionMode: 'acceptEdits' },
      { id: 's-2', title: 'Database move', workspaceId: 'ws-1', permissionMode: null },
    ],
  };
  workspaces = [{ id: 'ws-1', name: 'groups workspace', enabled: true, runner: { name: 'build-box', displayName: 'Build box' } }];
  posted = [];
  refuse = null;
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (path: string, options: { method?: string; body?: unknown } = {}) => {
    if (path === '/workspaces') return workspaces;
    if (path === '/integrations/dingtalk/chats?ticket=t-123') return { routes: [], pending };
    if (path === '/integrations/dingtalk/chats/confirm' && options.method === 'POST') {
      if (refuse) throw refuse;
      posted.push(structuredClone(options.body));
      return { id: 'route-1' };
    }
    throw new Error(`the stand-in server has no ${options.method ?? 'GET'} ${path}`);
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

async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function open(url = '/settings/integrations/dingtalk/connect-group?ticket=t-123') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[url]}>
        <QueryClientProvider client={client}>
          <Routes>
            <Route path="/settings/integrations/dingtalk/connect-group" element={<DingTalkConnectGroupPage />} />
            <Route path="/settings/integrations/dingtalk" element={<div>the DingTalk settings</div>} />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}
async function click(element: Element | null | undefined, what: string) {
  expect(element, `${what} is on screen`).toBeTruthy();
  await act(async () => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await settle();
}
/** A press of the mouse, whole: a list opens and picks on more than the click. */
async function press(element: Element | null | undefined, what: string) {
  expect(element, `${what} is on screen`).toBeTruthy();
  const init = { bubbles: true, cancelable: true, button: 0 };
  await act(async () => {
    element!.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse' }));
    element!.dispatchEvent(new MouseEvent('mousedown', init));
    element!.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerType: 'mouse' }));
    element!.dispatchEvent(new MouseEvent('mouseup', init));
    element!.dispatchEvent(new MouseEvent('click', init));
  });
  await settle();
}
const button = (label: string) => [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label);
const member = (name: string) =>
  [...container!.querySelectorAll<HTMLElement>('[aria-label="Allowed senders"] label.orbit-choice')]
    .find((l) => l.textContent === name)?.querySelector<HTMLElement>('[role="checkbox"]');
const radio = (label: string) =>
  [...container!.querySelectorAll<HTMLElement>('label.orbit-choice')].find((l) => l.textContent?.startsWith(label))?.querySelector<HTMLElement>('[role="radio"]');

describe('the confirm page', () => {
  it('names the group, advises a workspace of its own, and confirms the choices in one POST', async () => {
    await open();
    const text = container!.textContent!;
    expect(text).toContain('Release team');
    expect(text).toContain('A workspace of its own, with nothing sensitive in its folder, is safest.');
    expect(text).toContain('People in this group can make agents act on Build box in Auto mode.');
    expect(text).toContain("Approvals and agents' questions come only to you, never to the group.");
    expect(text).toContain('Answers are posted in the group for everyone in it to read, people from other organizations included');
    await click(radio('Accept Edits'), 'Accept Edits');
    expect(container!.textContent).toContain('People in this group can make agents act on Build box in Accept Edits mode.');
    await click(radio('Only these people'), 'Only these people');
    expect([...container!.querySelectorAll('[aria-label="Allowed senders"] label.orbit-choice')].map((l) => l.textContent))
      .toEqual(['Bob', 'Carol', 'staff-dan']);
    expect(container!.textContent).toContain("DingTalk doesn't say who is in a group");
    await click(member('Carol'), 'Carol');
    await click(member('Bob'), 'Bob');
    await click(button('Connect group'), 'Connect group');
    expect(posted).toEqual([{
      ticket: 't-123', workspaceId: 'ws-1', permissionMode: 'acceptEdits', allowedStaffIds: ['staff-bob', 'staff-carol'],
      maxConcurrentSessions: 2, sessionsPerDay: 20,
    }]);
    expect(container!.textContent).toContain('the DingTalk settings');
    expect(toast.success).toHaveBeenCalledWith('Group connected', 'Release team can now start sessions in groups workspace.');
  });

  it('sends null for everyone, and an empty list, which is the owner alone, when nobody is chosen', async () => {
    await open();
    await click(button('Connect group'), 'Connect group');
    expect(posted).toEqual([{
      ticket: 't-123', workspaceId: 'ws-1', permissionMode: 'auto', allowedStaffIds: null, maxConcurrentSessions: 2, sessionsPerDay: 20,
    }]);
    pending = { ...pending!, people: [] };
    await open();
    await click(radio('Only these people'), 'Only these people');
    expect(container!.querySelector('[aria-label="Allowed senders"]')).toBeNull();
    expect(container!.textContent).toContain('With nobody chosen, only you can start sessions.');
    await click(button('Connect group'), 'Connect group');
    expect((posted[1] as { allowedStaffIds: string[] }).allowedStaffIds).toEqual([]);
  });

  it('follows one session, which only the owner instructs unless they choose others', async () => {
    await open();
    await click(radio('Follow one session'), 'Follow one session');
    const text = container!.textContent!;
    expect(text).toContain('so that it follows one session');
    expect(text).toContain('Who can give instructions');
    expect(text).toContain('With nobody chosen, only you can give instructions.');
    expect(text).not.toContain('New sessions per day');
    expect(text).not.toContain('A workspace of its own');
    expect(button('Connect group')?.disabled).toBe(true);
    await press(container!.querySelector('[role="combobox"]'), 'the session list');
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(['Export bug · groups workspace', 'Database move · groups workspace']);
    await press(options[0], 'Export bug');
    expect(container!.textContent).toContain('Only you can make the agent act on Build box from this group, in Accept Edits mode.');
    await click(member('Bob'), 'Bob');
    expect(container!.textContent).toContain('People in this group can make agents act on Build box in Accept Edits mode.');
    await click(member('Bob'), 'Bob');
    await click(button('Connect group'), 'Connect group');
    expect(posted).toEqual([{ ticket: 't-123', sessionId: 's-1', allowedStaffIds: [] }]);
    expect(toast.success).toHaveBeenCalledWith('Group connected', 'Release team now follows Export bug.');
  });

  it('asks for a workspace when there are several, and says that confirming replaces a connected group\'s settings', async () => {
    workspaces.push({ ...workspaces[0], id: 'ws-2', name: 'other workspace' });
    pending = { ...pending!, connected: true };
    await open();
    expect(container!.textContent).toContain('This group is already connected: confirming replaces its settings.');
    expect(button('Connect group')?.disabled).toBe(true);
  });

  it('shows the server\'s refusal and stays', async () => {
    refuse = new ApiError('This link to connect a group has expired or was already used.', 409);
    await open();
    await click(button('Connect group'), 'Connect group');
    expect(container!.textContent).toContain("Couldn't connect the group");
    expect(container!.textContent).toContain('expired or was already used');
  });

  it('says a link no longer works, with nothing to submit', async () => {
    pending = null;
    await open();
    expect(container!.textContent).toContain('This link has expired or was already used');
    expect(button('Connect group')).toBeUndefined();
    await open('/settings/integrations/dingtalk/connect-group');
    expect(container!.textContent).toContain('This link has expired or was already used');
  });
});
