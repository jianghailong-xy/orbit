// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../lib/useSessionStream', () => ({
  useSessionStream: () => ({
    events: [], eventsSessionId: null, transcriptEvents: [], approvals: [], setApprovals: () => {}, idle: true,
    setIdle: () => {}, setAcceptedUserTurns: () => {}, queued: [], visibleQueuedTurns: [], setQueued: () => {},
  }),
}));
vi.mock('./SessionConversation', () => ({ SessionConversation: () => <div className="conversation" /> }));

const { SessionChat, SessionChatNew } = await import('./WikiChatPanel');

/**
 * A session shown on its own in a column (a scheduled run on the Scheduled page, docs/mocks/schedule-run-session ①): the
 * session page's composer stays on an ended session that can be resumed, and a message to it resumes it, as the session
 * page's does. One that cannot be resumed says so, with no New chat.
 */

let session: Record<string, unknown>;
let writes: Array<{ method: string; path: string; body: Record<string, unknown> }>;
const reply = (status: number, body: unknown): Response =>
  ({ ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  const path = url.split('?')[0]!;
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    writes.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : {} });
    return reply(200, { turnId: 't1', seq: 1, kind: 'message', placement: 'accepted' });
  }
  if (path === '/api/sessions/R1run') return reply(200, session);
  if (path === '/api/workspaces') return reply(200, [{ id: 'w1', name: 'orbit-ws01', runnerId: 'r1', provider: null, model: null }]);
  if (path === '/api/runners') return reply(200, [{ id: 'r1', name: 'hpc-01', displayName: 'HPC', online: true, modelCatalog: {} }]);
  if (path === '/api/providers') return reply(200, []);
  if (path === '/api/users/me') return reply(200, { id: 'u1', preferences: {} });
  if (path === '/api/sessions/R1run/schedule-cards') return reply(200, { cards: [], records: [], run: null, change: null });
  return reply(404, { message: `${url} is not in this fixture` });
}

let container: HTMLDivElement;
let root: Root;
async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}
const byLabel = (label: string): HTMLElement | null => container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const field = (): HTMLTextAreaElement | null => container.querySelector<HTMLTextAreaElement>('.composer-field textarea');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  writes = [];
  // A run that ended: released, and its context can be resumed.
  session = {
    id: 'R1run', title: 'Engine version bump', runState: 'COMPLETED', status: 'COMPLETED', released: true,
    startedAt: '2026-12-02T22:00:04.331Z', workspace: { id: 'w1', name: 'orbit-ws01' }, assignedRunnerId: 'r1',
    engine: 'claude', provider: 'claude', model: 'claude-opus-5-5', permissionMode: 'auto',
    capabilities: { canSend: true, canResume: true },
  };
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('fetch', vi.fn(serve));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function mount(): Promise<void> {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SessionChat sessionId="R1run" placeholder="Ask about this run…" scheduleRun />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

it('keeps the composer on an ended session that can be resumed, and a message resumes it', async () => {
  await mount();
  expect(container.querySelector('.wk-chat-ended')).toBeNull();
  expect(field()!.placeholder).toBe('Ask about this run…');
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(field(), 'Why did codex move?');
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => byLabel('Send')!.click());
  await settle();
  expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(['POST /api/sessions/R1run/resume']);
  expect(writes[0]!.body).toMatchObject({ content: 'Why did codex move?', model: 'claude-opus-5-5', permissionMode: 'auto' });
});

it('an ended session that cannot be resumed says so, without New chat', async () => {
  session = { ...session, capabilities: { canSend: true, canResume: false } };
  await mount();
  expect(field()).toBeNull();
  expect(container.querySelector('.wk-chat-ended .t')!.textContent).toContain('This chat has ended');
  expect(container.querySelector('.wk-chat-ended-new')).toBeNull();
});

it('before the conversation exists: the lead over the session page\'s own composer, whose first words go to create', async () => {
  const create = vi.fn(async () => ({ sessionId: 'S-new' }));
  const onCreated = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SessionChatNew
            workspace={{ id: 'w1', name: 'orbit-ws01', runner: null, online: true }}
            placeholder="Say what to change…"
            lead={<div data-lead="">the card</div>}
            create={create}
            onCreated={onCreated}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
  expect(container.querySelector('[data-lead]')!.textContent).toBe('the card');
  // The column's head names where it runs: no Runs in line of the panel's.
  expect(container.querySelector('.wk-chat-run')).toBeNull();
  expect(container.querySelector('.composer-box')).not.toBeNull();
  expect(field()!.placeholder).toBe('Say what to change…');
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(field(), 'Run it at 07:00');
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => byLabel('Send')!.click());
  await settle();
  expect(create).toHaveBeenCalledTimes(1);
  const body = (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
  expect(body).toMatchObject({ content: 'Run it at 07:00' });
  expect(body).not.toHaveProperty('workspaceId');
  expect(onCreated).toHaveBeenCalledWith('S-new', { text: 'Run it at 07:00', attachments: [] });
  expect(writes).toEqual([]);
});
