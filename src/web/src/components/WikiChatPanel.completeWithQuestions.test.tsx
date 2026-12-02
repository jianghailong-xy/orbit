// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../lib/useSessionStream', () => ({
  useSessionStream: () => ({
    events: [], eventsSessionId: null, transcriptEvents: [], approvals: [], setApprovals: () => {}, idle: true,
    setIdle: () => {}, setAcceptedUserTurns: () => {}, queued: [], visibleQueuedTurns: [], setQueued: () => {},
  }),
}));
vi.mock('./SessionConversation', () => ({ SessionConversation: () => <div className="conversation" /> }));
vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: vi.fn() } }));

const { WikiPage } = await import('../pages/WikiPage');

/**
 * Complete in the wiki chat history's ⋯ asks first when the chat has a question waiting on the owner, as the session
 * list's Complete does: the server would otherwise bring it straight back to Open.
 */

const SPACE_ID = '0196f000-0000-7000-8000-000000000001';
const SPACE = {
  id: SPACE_ID, slug: 'orbit', title: 'orbit', repoUrlNorm: 'github.com/x/orbit', rootCommitSha: 'b'.repeat(40),
  settings: {}, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', pendingOps: 0,
};
const DEVELOP = { id: 'w1', name: 'orbit-develop', runner: 'HPC', online: true };
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const chatRow = {
  sessionId: 'S2work', title: 'Split chapter 4', status: 'AWAITING_INPUT', open: true, completed: false, working: false,
  createdAt: at(600), updatedAt: at(5), lastActiveAt: at(5), drafts: 0, needsYou: 1,
};
const waitingRequest = () => ({
  id: 'req1', kind: 'CONFIRM', state: 'PENDING', title: 'Ship it', why: 'It waits.', blocksTaskIds: [], ifUnanswered: null,
  options: null, recommendedOption: null, steps: null, secretSpec: null, secretGrant: null, verifyHint: null,
  expiresAt: null, askedBySessionId: 'S2work', projectId: null, resolvedAt: null, resolvedByUserId: null,
  resolvedBySessionId: null, resolutionNote: null, answer: null, createdAt: at(10),
});

let requests: unknown[];
let writes: Array<{ method: string; path: string; body: Record<string, unknown> }>;
const reply = (status: number, body: unknown): Response =>
  ({ ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  const path = url.split('?')[0]!;
  const method = (init?.method ?? 'GET').toUpperCase();
  const space = `/api/wiki/spaces/${SPACE_ID}`;
  if (method !== 'GET') {
    writes.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : {} });
    return reply(200, { ok: true });
  }
  if (path === '/api/wiki/spaces') return reply(200, [SPACE]);
  if (path === space) return reply(200, SPACE);
  if (path === `${space}/chats`) {
    return reply(200, { spaceId: SPACE_ID, workspace: { ...DEVELOP, eligible: true }, choices: [DEVELOP], fab: { needsYou: 1, working: false, updated: 0 }, chats: [chatRow], more: false });
  }
  if (path === '/api/owner-requests') return reply(200, { requests });
  if (path === `${space}/docs`) return reply(200, { spaceId: SPACE_ID, docs: [], topics: [] });
  if (path === `${space}/plan`) return reply(200, { spaceId: SPACE_ID, confirmed: null, draft: null, proposals: [], job: null });
  if (path === `${space}/entries`) return reply(200, []);
  if (path === `${space}/timeline`) return reply(200, { items: [] });
  if (path === '/api/workspaces') return reply(200, [{ id: 'w1', name: 'orbit-develop', runnerId: 'r1', provider: null, model: null }]);
  if (path === '/api/runners') return reply(200, [{ id: 'r1', name: 'hpc-01', displayName: 'HPC', online: true, modelCatalog: {} }]);
  if (path === '/api/providers') return reply(200, []);
  if (path === '/api/users/me') return reply(200, { id: 'u1', preferences: {} });
  return reply(404, { message: `${url} is not in this fixture` });
}

let container: HTMLDivElement;
let root: Root;
const store = (items: Map<string, string>) => ({
  getItem: (key: string) => items.get(key) ?? null,
  setItem: (key: string, value: string) => void items.set(key, value),
  removeItem: (key: string) => void items.delete(key),
});
async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}
const press = async (node: Element | null | undefined): Promise<void> => {
  expect(node).toBeTruthy();
  await act(async () => (node as HTMLElement).click());
  await settle();
};
const completeWrites = () => writes.filter((w) => w.path === '/api/sessions/S2work/complete');
const dialog = (): HTMLElement | null => document.querySelector('[role="alertdialog"], [role="dialog"]');
const button = (label: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  requests = [waitingRequest()];
  writes = [];
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('localStorage', store(new Map()));
  vi.stubGlobal('sessionStorage', store(new Map()));
  vi.stubGlobal('fetch', vi.fn(serve));
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1500 });
});

async function mount(): Promise<void> {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/wiki/orbit?chat=new']}>
          <Routes><Route path="/wiki/:space" element={<WikiPage route="home" />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
  await press(document.querySelector('.wk-chat-panel .wk-chat-title'));
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const pressComplete = async (): Promise<void> => {
  await mount();
  const row = document.querySelector('.wk-chat-history-row')!;
  await press(row.querySelector('.wk-chat-history-more'));
  await press([...document.body.querySelectorAll('[role="menu"] [role="menuitem"]')].find((i) => i.textContent === 'Complete'));
};

it('asks before completing a chat with a question waiting, and sends nothing yet', async () => {
  await pressComplete();
  expect(dialog()?.textContent).toContain('This session has a question waiting on you');
  expect(completeWrites()).toEqual([]);
}, 120_000);

it('withdraws the question once Complete and withdraw is pressed', async () => {
  await pressComplete();
  await press(button('Complete and withdraw'));
  expect(completeWrites()).toHaveLength(1);
  expect(completeWrites()[0]).toMatchObject({ method: 'POST', body: { withdrawPendingQuestions: true } });
}, 120_000);

it('sends nothing when the owner keeps it open', async () => {
  await pressComplete();
  await press(button('Keep it open'));
  expect(completeWrites()).toEqual([]);
}, 120_000);

it('completes at once, with no dialog, when nothing waits', async () => {
  requests = [];
  await pressComplete();
  expect(dialog()).toBeNull();
  expect(completeWrites()).toHaveLength(1);
  expect(completeWrites()[0]!.body).toEqual({});
}, 120_000);
