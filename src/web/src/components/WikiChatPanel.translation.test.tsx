// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunEvent } from './Transcript';
import type { QueuedTurn } from '../lib/useSessionStream';

let streamEvents: RunEvent[] = [];
let streamQueued: QueuedTurn[] = [];
let setQueuedSpy: ReturnType<typeof vi.fn>;

vi.mock('../lib/useSessionStream', () => ({
  useSessionStream: () => ({
    events: streamEvents,
    eventsSessionId: 'R1run',
    transcriptEvents: streamEvents,
    approvals: [],
    setApprovals: () => {},
    idle: true,
    setIdle: () => {},
    setAcceptedUserTurns: () => {},
    queued: streamQueued,
    visibleQueuedTurns: streamQueued,
    setQueued: setQueuedSpy,
    liveToolOutputs: {},
    taskActivity: { active: [], done: [] },
    streamingDrafts: {},
    streamingAfterSeq: null,
    subagentRefreshTick: 0,
    serverBgShells: [],
    fetchEventFull: async () => null,
  }),
}));

const { SessionChat } = await import('./WikiChatPanel');
const { EmptyMachineWorkspace } = await import('./EmptyMachineWorkspace');
const { mergeQueuedTurn } = await import('../lib/useSessionTranslation');

const reply = (status: number, body: unknown): Response =>
  ({ ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

let preferences: Record<string, unknown>;
let writes: Array<{ method: string; path: string; body: Record<string, unknown> }>;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  const path = url.split('?')[0]!;
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    writes.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (path.endsWith('/translation/retry') && path.includes('/turns/')) {
      return reply(200, { turnId: 't-held', translation: { state: 'TRANSLATING', from: 'zh-Hans', original: '再查一下' } });
    }
    if (path.endsWith('/translation/send-as-written')) {
      return reply(200, { turnId: 't-held', translation: { state: 'SENT_AS_WRITTEN', from: 'zh-Hans', original: '再查一下' } });
    }
    if (path.endsWith('/translation/retry') && path.includes('/events/')) {
      return reply(200, { queued: true });
    }
    return reply(200, { ok: true });
  }
  if (path === '/api/sessions/R1run') {
    return reply(200, {
      id: 'R1run',
      title: 'Engine version bump',
      runState: 'COMPLETED',
      status: 'COMPLETED',
      released: true,
      startedAt: '2026-12-21T01:00:00Z',
      workspace: { id: 'w1', name: 'orbit-ws01' },
      assignedRunnerId: 'r1',
      engine: 'claude',
      provider: 'claude',
      model: 'claude-opus-5-5',
      permissionMode: 'auto',
      capabilities: { canSend: true, canResume: true },
    });
  }
  if (path === '/api/workspaces') return reply(200, [{ id: 'w1', name: 'orbit-ws01', runnerId: 'r1', provider: null, model: null }]);
  if (path === '/api/runners') return reply(200, [{ id: 'r1', name: 'hpc-01', displayName: 'HPC', online: true, modelCatalog: {} }]);
  if (path === '/api/providers') return reply(200, []);
  if (path === '/api/users/me') {
    return reply(200, { id: 'u1', email: 'owner@example.com', name: 'Owner', createdAt: '2026-01-01T00:00:00Z', preferences, translationAvailable: true });
  }
  if (path === '/api/sessions/R1run/schedule-cards') return reply(200, { cards: [], records: [], run: null, change: null });
  if (path === '/api/sessions/R1run/approvals') return reply(200, []);
  if (path === '/api/sessions/R1run/subagent-runs') return reply(200, []);
  if (path === '/api/sessions/R1run/workflow-runs') return reply(200, []);
  if (path === '/api/sessions/R1run/events/page') return reply(200, { events: streamEvents, hasMore: false });
  return reply(404, { message: `${url} is not in this fixture` });
}

let container: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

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

const REPLY_EN = 'I bumped OpenCode from 2.6.5 to 2.6.6 and committed it.';
const REPLY_ZH = '我把 OpenCode 从 2.6.5 升级到了 2.6.6 并已提交。';

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  writes = [];
  preferences = { translationEnabled: true, translationLanguage: 'zh-Hans', translationBilingual: true };
  setQueuedSpy = vi.fn();
  streamQueued = [];
  streamEvents = [
    {
      seq: 1,
      type: 'user',
      turnId: 't-1',
      ts: '2026-12-21T01:00:00Z',
      payload: {
        text: 'Check for engine updates',
        translation: { state: 'DONE', from: 'zh-Hans', original: '检查引擎更新' },
      },
    },
    {
      seq: 2,
      type: 'assistant',
      turnId: 't-1',
      ts: '2026-12-21T01:05:00Z',
      payload: {
        text: REPLY_EN,
        translation: { lang: 'zh-Hans', text: REPLY_ZH },
      },
    },
  ];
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

describe('SessionChat translation wiring', () => {
  it('displays replies and user messages bilingually by default when translationBilingual is enabled', async () => {
    await mount();
    const reply = container.querySelector('.chat-translated-reply')!;
    expect(reply.textContent).toContain(REPLY_ZH);
    expect(reply.textContent).toContain(REPLY_EN);
    expect(reply.querySelector('.chat-bilingual-original')).not.toBeNull();
    // Bilingual foot offers Hide original / Hide translation, not the single-language Show original flip.
    expect(reply.querySelector('.chat-translate-foot')?.textContent).toContain('Hide original');
    expect(reply.querySelector('.chat-translate-foot')?.textContent).toContain('Hide translation');
    // User bubble also shows both languages.
    const user = container.querySelector('.chat-user')!;
    expect(user.textContent).toContain('检查引擎更新');
    expect(user.textContent).toContain('Check for engine updates');
    expect(user.querySelector('.chat-bilingual')).not.toBeNull();
  });

  it('displays single-language translation with Show original when translationBilingual is off', async () => {
    preferences = { translationEnabled: true, translationLanguage: 'zh-Hans', translationBilingual: false };
    await mount();
    const reply = container.querySelector('.chat-translated-reply')!;
    expect(reply.textContent).toContain(REPLY_ZH);
    expect(reply.textContent).not.toContain(REPLY_EN);
    expect(reply.querySelector('.chat-translate-foot')?.textContent).toBe('Translated·Show original');
  });

  it('wires failed reply Retry to the session reply translation retry endpoint', async () => {
    streamEvents = [
      {
        seq: 2,
        type: 'assistant',
        turnId: 't-1',
        ts: '2026-12-21T01:05:00Z',
        payload: {
          text: REPLY_EN,
          translation: { lang: 'zh-Hans', failed: true },
        },
      },
    ];
    await mount();
    const retryBtn = [...container.querySelectorAll<HTMLButtonElement>('.chat-translate-action')].find((b) => b.textContent === 'Retry')!;
    expect(retryBtn).toBeTruthy();
    expect(retryBtn.disabled).toBe(false);
    await act(async () => retryBtn.click());
    await settle();
    expect(writes).toEqual([{ method: 'POST', path: '/api/sessions/R1run/events/2/translation/retry', body: {} }]);
  });

  it('draws a message held for translation in the conversation and wires Retry and Send as written', async () => {
    streamQueued = [
      {
        turnId: 't-held',
        content: '再查一下',
        placement: 'queued',
        translation: { state: 'FAILED', from: 'zh-Hans', original: '再查一下' },
      },
    ];
    await mount();
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('.chat-translate-foot.is-error .chat-translate-action')];
    const retry = buttons.find((b) => b.textContent === 'Retry')!;
    const sendAsWritten = buttons.find((b) => b.textContent === 'Send as written')!;
    expect(retry.disabled).toBe(false);
    expect(sendAsWritten.disabled).toBe(false);
    await act(async () => retry.click());
    await settle();
    await act(async () => sendAsWritten.click());
    await settle();
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
      'POST /api/sessions/R1run/turns/t-held/translation/retry',
      'POST /api/sessions/R1run/turns/t-held/translation/send-as-written',
    ]);
  });

  it('mergeQueuedTurn never reverts a settled translation back to TRANSLATING', () => {
    const settled: QueuedTurn = {
      turnId: 't-1',
      content: '再查一下',
      placement: 'queued',
      translation: { state: 'FAILED', from: 'zh-Hans', original: '再查一下' },
    };
    const lateReceipt: QueuedTurn = {
      turnId: 't-1',
      content: '再查一下',
      placement: 'queued',
      translation: { state: 'TRANSLATING', from: 'zh-Hans', original: '再查一下' },
    };
    expect(mergeQueuedTurn([settled], lateReceipt)).toEqual([settled]);
  });

  it('EmptyMachineWorkspace displays read-only session history bilingually when translationBilingual is enabled', async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <EmptyMachineWorkspace workspace={{ id: 'w1', name: 'orbit-ws01' }} session={{ id: 'R1run', title: 'Engine version bump' }} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    const reply = container.querySelector('.chat-translated-reply')!;
    expect(reply.textContent).toContain(REPLY_ZH);
    expect(reply.textContent).toContain(REPLY_EN);
    expect(reply.querySelector('.chat-bilingual-original')).not.toBeNull();
  });
});
