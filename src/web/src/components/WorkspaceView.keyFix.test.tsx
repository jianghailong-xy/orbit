// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeId } from '../lib/idCodec';
import { readKeyFixHandoff, setKeyFixHandoff } from '../lib/keyFixPrompt';
import type { Runner } from './TasksSidePanel';

/**
 * Fix with an agent lands on a New Session (docs/mocks/provider-connect-fix-with-agent ②④): the message
 * the connect page left fills the empty draft once, and a reload does not put it back.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn(), createInteractiveSession: vi.fn(async () => ({ id: 'made-1' })) };
});

const { api, createInteractiveSession } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');

const RUNNER_ID = '0195c0de-0000-7000-8000-000000000011';
const WORKSPACE_ID = '0195c0de-0000-7000-8000-000000000012';
const NEW_SESSION_PATH = `/workspaces/${WORKSPACE_ID}/new`;
const RUNNER = {
  id: RUNNER_ID,
  name: 'mac-01',
  online: true,
  maxConcurrent: 2,
  activeSessions: 0,
  engines: [
    { engine: 'claude', installed: true, auth: 'yes' },
    { engine: 'codex', installed: true, auth: 'yes' },
    { engine: 'kimi', installed: true, auth: 'yes' },
  ],
} satisfies Runner;

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

function mountedContainer(): HTMLDivElement {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
}

async function waitForUi(assertion: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(assertion, { timeout: 8_000, interval: 20 });
  });
}

beforeEach(() => {
  sessionStorage.clear();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });
  apiMock.mockReset();
  apiMock.mockImplementation((path: string) => {
    if (path === '/users/me') {
      return Promise.resolve({
        id: 'user-1',
        email: 'reader@example.com',
        name: 'Reader',
        createdAt: '2026-01-01T00:00:00Z',
        preferences: { defaultEffort: 'high' },
      }) as Promise<never>;
    }
    if (path === '/providers' || path === '/providers/pools' || path === '/session-tags' || path === '/session-folders') {
      return Promise.resolve([]) as Promise<never>;
    }
    if (path === '/workspaces') {
      return Promise.resolve([
        {
          // The server's spelling: the web asks for public ids, so the route's id resolves to this one.
          id: encodeId(WORKSPACE_ID),
          name: 'orbit',
          runnerId: RUNNER_ID,
          createdAt: '2026-01-01T00:00:00Z',
          lastProvider: 'claude',
          effort: 'high',
        },
      ]) as Promise<never>;
    }
    if (path.startsWith('/sessions?')) return Promise.resolve([]) as Promise<never>;
    return Promise.reject(new Error(`unstubbed endpoint: ${path}`));
  });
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
  // A /sessions/<id> mount opens the session's event stream; jsdom has no EventSource.
  vi.stubGlobal(
    'EventSource',
    class {
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      close() {}
    },
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: () => {},
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: () => {},
  });
});

afterEach(async () => {
  const mountedRoot = root;
  const mountedClient = client;
  const mountedNode = container;
  root = null;
  client = null;
  container = null;
  try {
    if (mountedRoot) await act(async () => mountedRoot.unmount());
  } finally {
    try {
      if (mountedClient) {
        await mountedClient.cancelQueries();
        mountedClient.clear();
      }
    } finally {
      mountedNode?.remove();
      delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      vi.unstubAllGlobals();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    }
  }
});

async function mount(entry: string): Promise<void> {
  const nextClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const nextContainer = document.createElement('div');
  const nextRoot = createRoot(nextContainer);
  client = nextClient;
  container = nextContainer;
  root = nextRoot;
  document.body.appendChild(nextContainer);
  await act(async () => {
    nextRoot.render(
      <QueryClientProvider client={nextClient}>
        <MemoryRouter initialEntries={[entry]}>
          <WorkspaceView runner={RUNNER} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitForUi(() => expect(nextContainer.querySelector('textarea')).toBeTruthy());
}

const composer = () => mountedContainer().querySelector('textarea')!.value;
const MESSAGE = 'The API key “My endpoint” (slug my-endpoint) failed its connection test: 404. It is saved as disabled.';

describe('a Fix with an agent message on the New Session', () => {
  it('fills the empty draft once, and is gone from storage when it does', async () => {
    setKeyFixHandoff({ label: 'My endpoint', text: MESSAGE });
    await mount(NEW_SESSION_PATH);
    await waitForUi(() => expect(composer()).toBe(MESSAGE));
    expect(readKeyFixHandoff()).toBeNull();
  });

  it('takes a report from Admin → User feedback with its screenshots', async () => {
    setKeyFixHandoff({ label: 'Pasting does nothing', text: MESSAGE, feedback: { id: 'fb-1', images: [{ id: 'copy-1', mime: 'image/png', name: 'screenshot-1.png' }] } });
    await mount(NEW_SESSION_PATH);
    await waitForUi(() => expect(composer()).toBe(MESSAGE));
    await waitForUi(() => expect(mountedContainer().querySelectorAll('.composer-attach')).toHaveLength(1));
    expect(readKeyFixHandoff()).toBeNull();
  });

  it.each([
    ['records the session sent from a report on it', 'Fix this: Pasting does nothing', 1],
    ['records nothing once the message is about something else', 'Say hello', 0],
  ])('%s', async (_name, sent, recorded) => {
    const base = apiMock.getMockImplementation()!;
    const writes: string[] = [];
    apiMock.mockImplementation(((path: string, opts?: { method?: string }) => {
      if (!opts?.method || opts.method === 'GET') return base(path);
      writes.push(`${opts.method} ${path}`);
      return Promise.resolve(undefined);
    }) as unknown as typeof api);
    vi.mocked(createInteractiveSession).mockClear();
    setKeyFixHandoff({ label: 'Pasting does nothing', text: 'Fix this: Pasting does nothing', feedback: { id: 'fb-1', images: [] } });
    await mount(NEW_SESSION_PATH);
    await waitForUi(() => expect(composer()).toBe('Fix this: Pasting does nothing'));
    const box = mountedContainer().querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, sent);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => mountedContainer().querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
    await waitForUi(() => expect(createInteractiveSession).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(writes.filter((write) => write === 'PUT /admin/user-feedback/fb-1/sessions/made-1')).toHaveLength(recorded);
  });

  it('opens empty with nothing handed over', async () => {
    await mount(NEW_SESSION_PATH);
    expect(composer()).toBe('');
  });
});
