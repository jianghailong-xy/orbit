// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BootGate, useReportChatOnScreen } from './BootGate';
import * as apiModule from '../api';
import { routeId } from '../lib/idCodec';

/**
 * A reload on /sessions/<id> used to lift the splash once the lists had loaded, before the chat had
 * read a single message: the page appeared with the transcript still a skeleton. The splash now holds
 * until the chat says its messages are on screen, with the 8 s backstop still in force.
 */

const h = vi.hoisted(() => ({ n: 0, sessionId: '', workspaceId: '', show: () => {} }));

vi.mock('../lib/transcriptStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/transcriptStore')>()),
  loadTranscript: vi.fn(async () => null),
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getToken: () => 'token',
  // Called from inside the api module, so the `api` mock below never sees it.
  getSession: vi.fn(async (id: string) =>
    id === h.sessionId ? { id, assignedRunnerId: 'R1', workspace: { id: h.workspaceId } } : Promise.reject(new Error('404'))),
  getSessionEventPage: vi.fn(async () => ({ events: [], hasMore: false })),
  api: vi.fn(async (path: string) => {
    if (path === '/workspaces') return [{ id: h.workspaceId, runnerId: 'R1', name: 'orbit' }];
    if (path === '/runners') return [{ id: 'R1', name: 'runner' }];
    if (path === '/users/me') return { id: 'U1', email: 'owner@example.com' };
    return [];
  }),
}));

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function Chat() {
  const [onScreen, setOnScreen] = useState(false);
  h.show = () => setOnScreen(true);
  useReportChatOnScreen(onScreen);
  return <div data-testid="app">chat</div>;
}

const splash = () => document.getElementById('boot');
const app = () => container?.querySelector('[data-testid="app"]') ?? null;

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function boot(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  const next = createRoot(container);
  root = next;
  await act(async () => {
    next.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <BootGate><Chat /></BootGate>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 10 && !app(); i += 1) await advance(10);
  expect(app(), 'the app never mounted').not.toBeNull();
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // A session of its own per test: the head start's slot is module-wide, and the stand-in chat never
  // takes it, so a seed one test left would read as already started in the next.
  h.n += 1;
  h.sessionId = `S${h.n}`;
  h.workspaceId = routeId('W1') ?? 'W1';
  const boot = document.createElement('div');
  boot.id = 'boot';
  boot.innerHTML = '<div id="boot-fill"></div>';
  document.body.appendChild(boot);
});

afterEach(async () => {
  vi.mocked(apiModule.getSessionEventPage).mockClear();
  try {
    if (root) {
      const mounted = root;
      await act(async () => mounted.unmount());
    }
  } finally {
    container?.remove();
    container = null;
    root = null;
    splash()?.remove();
    vi.useRealTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  }
});

describe('BootGate on a session reload', () => {
  it('mounts the chat behind the splash and lifts the splash once its messages are on screen', async () => {
    await boot(`/sessions/${h.sessionId}`);
    await advance(1000);
    expect(splash()?.classList.contains('hide'), 'lifted before the chat was on screen').toBe(false);
    expect(document.getElementById('boot-fill')?.style.width).toBe('80%');

    await act(async () => h.show());
    expect(splash()?.classList.contains('hide')).toBe(true);
    await advance(400);
    expect(splash()).toBeNull();
  });

  it('lifts the splash at the 8 s backstop when the chat never reports', async () => {
    await boot(`/sessions/${h.sessionId}`);
    await advance(7000);
    expect(splash()?.classList.contains('hide')).toBe(false);
    await advance(1100);
    expect(splash()?.classList.contains('hide')).toBe(true);
  });

  it('starts the chat\'s newest messages with the warm-up, before the chat mounts', async () => {
    // The stand-in chat reads nothing itself, so the one read here is the splash's head start.
    await boot(`/sessions/${h.sessionId}`);
    expect(vi.mocked(apiModule.getSessionEventPage).mock.calls).toEqual([[h.sessionId, { tail: 200 }]]);
  });

  it('starts no tail read for a link to one record, which opens around that record', async () => {
    await boot(`/sessions/${h.sessionId}?at=${h.sessionId}`);
    expect(apiModule.getSessionEventPage).not.toHaveBeenCalled();
  });

  it('does not wait for a chat anywhere else', async () => {
    await boot(`/workspaces/${h.workspaceId}`);
    expect(splash()?.classList.contains('hide')).toBe(true);
    expect(apiModule.getSessionEventPage).not.toHaveBeenCalled();
  });
});
