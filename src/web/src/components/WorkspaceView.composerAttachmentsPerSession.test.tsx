// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runner } from './TasksSidePanel';

/**
 * Pictures and files staged in a session's composer stay with that session.
 *
 * Before, opening another session emptied the composer's attachment row: paste a picture into session A, look at
 * session B, come back to A, and the picture was gone while the text typed beside it was still there.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, api: vi.fn(), getSessionEventPage: vi.fn(), uploadAttachment: vi.fn(), sendTurn: vi.fn() };
});
// jsdom has no IndexedDB, and a cached transcript would seed the window instead of the stub.
vi.mock('../lib/transcriptStore', () => ({
  loadTranscript: async () => null,
  saveTranscript: async () => {},
}));

const { api, getSessionEventPage, uploadAttachment, sendTurn } = await import('../api');
const apiMock = vi.mocked(api);
const { WorkspaceView } = await import('./WorkspaceView');
const { encodeId } = await import('../lib/idCodec');

const RUNNER_ID = '0195c0de-0000-7000-8000-0000000000c1';
const WORKSPACE_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000c2');
const SESSION_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000c3');
const OTHER_PUBLIC = encodeId('0195c0de-0000-7000-8000-0000000000c4');

const RUNNER = {
  id: RUNNER_ID,
  name: 'wikova',
  online: true,
  maxConcurrent: 2,
  activeSessions: 1,
  engines: [{ engine: 'claude', installed: true, auth: 'yes' }],
} satisfies Runner;

/** Waiting for the next message, so the composer takes attachments. */
const SESSION = {
  id: SESSION_PUBLIC,
  workspaceId: WORKSPACE_PUBLIC,
  runnerId: RUNNER_ID,
  title: 'Session A',
  status: 'AWAITING_INPUT',
  runStatus: 'AWAITING_INPUT',
  runState: 'AWAITING_INPUT',
  provider: 'claude',
  createdAt: '2026-10-10T09:00:00Z',
  updatedAt: '2026-10-10T09:05:00Z',
};

const OTHER = { ...SESSION, id: OTHER_PUBLIC, title: 'Session B' };

let navigateTo: NavigateFunction | null = null;
function NavigateHandle() {
  navigateTo = useNavigate();
  return null;
}

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let client: QueryClient | null = null;

const mounted = (): HTMLDivElement => {
  if (!container) throw new Error('WorkspaceView is not mounted');
  return container;
};

/** Waits with the act environment off, as RTL's asyncWrapper does, then one act flushes what the wait saw. */
const waitForUi = async (assertion: () => void): Promise<void> => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await vi.waitFor(assertion, { timeout: 20_000, interval: 20 });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
  await act(async () => {});
};

async function mount(): Promise<void> {
  vi.mocked(getSessionEventPage).mockResolvedValue({ events: [], hasMore: false } as never);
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
        <MemoryRouter initialEntries={[`/sessions/${SESSION_PUBLIC}`]}>
          <NavigateHandle />
          <WorkspaceView runner={RUNNER} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  // The session is read: the composer under it takes attachments from here on.
  await waitForUi(() => {
    expect(mounted().querySelector('.workspace-name')?.textContent).toBe(SESSION.title);
  });
}

const png = (name: string): File => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });

/** Pastes files into the composer, as from the clipboard. */
async function paste(files: File[]): Promise<void> {
  const box = mounted().querySelector<HTMLTextAreaElement>('.composer-box textarea')!;
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { items: files.map((file) => ({ kind: 'file', getAsFile: () => file })) },
  });
  await act(async () => {
    box.dispatchEvent(event);
  });
}

const thumbnails = (): HTMLElement[] => [...mounted().querySelectorAll<HTMLElement>('.composer-attach .orbit-image')];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('EventSource', FakeEventSource);
  apiMock.mockReset();
  apiMock.mockImplementation((path: string) => {
    const reply = (value: unknown) => Promise.resolve(value) as Promise<never>;
    if (path === '/users/me') {
      return reply({ id: 'user-1', email: 'reader@example.com', name: 'Reader', createdAt: '2026-01-01T00:00:00Z', preferences: {} });
    }
    if (path === '/workspaces') {
      return reply([{ id: WORKSPACE_PUBLIC, name: 'orbit', runnerId: RUNNER_ID, createdAt: '2026-01-01T00:00:00Z', lastProvider: 'claude' }]);
    }
    for (const session of [SESSION, OTHER]) {
      if (!path.startsWith(`/sessions/${session.id}`)) continue;
      if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply(session);
    }
    if (path.startsWith(`/sessions/${SESSION_PUBLIC}`)) {
      if (path.includes('/events/page')) return reply({ events: [], hasMore: false });
      if (path.includes('/diff')) return reply({ files: [] });
      if (path.includes('/turns') || path.includes('/approvals') || path.includes('/background')) return reply([]);
      if (path.includes('/created-tasks')) return reply({ total: 0, running: 0, failed: 0, done: 0, items: [], projects: [] });
      return reply(SESSION);
    }
    if (path.startsWith('/sessions')) return reply([SESSION, OTHER]);
    if (path.startsWith('/tasks/evidence-decisions/pending')) {
      return reply({ decidingSessionId: null, count: 0, oldestAgeSeconds: null, pending: [], waitingOnYou: [] });
    }
    if (path.startsWith('/tasks/page')) return reply({ items: [], nextCursor: null });
    if (path.startsWith('/tasks')) return reply({ items: [], total: 0, counts: {} });
    return reply([]);
  });
  let uploaded = 0;
  vi.mocked(uploadAttachment).mockReset();
  vi.mocked(uploadAttachment).mockImplementation(async () => ({ id: `att-${(uploaded += 1)}` }) as never);
  vi.mocked(sendTurn).mockReset();
  vi.mocked(sendTurn).mockResolvedValue({ turnId: 'turn-1', placement: 'accepted' } as never);
  let made = 0;
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => `blob:staged-${(made += 1)}` });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
});

afterEach(async () => {
  const mountedRoot = root;
  const mountedClient = client;
  const node = container;
  root = null;
  client = null;
  container = null;
  try {
    if (mountedRoot) await act(async () => mountedRoot.unmount());
  } finally {
    if (mountedClient) {
      await mountedClient.cancelQueries();
      mountedClient.clear();
    }
    node?.remove();
    document.body.innerHTML = '';
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    vi.unstubAllGlobals();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  }
});

async function open(session: typeof SESSION): Promise<void> {
  await act(async () => {
    navigateTo!(`/sessions/${session.id}`);
  });
  await waitForUi(() => {
    expect(mounted().querySelector('.workspace-name')?.textContent).toBe(session.title);
  });
}

describe('pictures staged in a session composer', { timeout: 60_000 }, () => {
  it('are still staged after opening another session and coming back, and do not follow into the other one', async () => {
    await mount();
    await paste([png('screenshot.png')]);
    await waitForUi(() => expect(thumbnails()).toHaveLength(1));

    await open(OTHER);
    expect(thumbnails()).toHaveLength(0);

    await open(SESSION);
    await waitForUi(() => expect(thumbnails()).toHaveLength(1));
    expect(thumbnails()[0].getAttribute('aria-label')).toBe('screenshot.png');
  });

  it('finish uploading in their own session when the reader has moved on before the upload returned', async () => {
    let finish: ((value: { id: string }) => void) | null = null;
    vi.mocked(uploadAttachment).mockImplementation(() => new Promise((resolve) => (finish = resolve)) as never);
    await mount();
    await paste([png('screenshot.png')]);
    await waitForUi(() => expect(thumbnails()).toHaveLength(1));
    expect(mounted().querySelector('.composer-attach-spin')).not.toBeNull();

    await open(OTHER);
    await act(async () => finish!({ id: 'att-late' }));
    expect(thumbnails()).toHaveLength(0);

    await open(SESSION);
    await waitForUi(() => expect(thumbnails()).toHaveLength(1));
    // Uploaded: the chip no longer shows the upload spinner.
    expect(mounted().querySelector('.composer-attach-spin')).toBeNull();
  });

  it('hold a Send pressed mid-upload and send it, picture included, once the upload lands', async () => {
    let finish: ((value: { id: string }) => void) | null = null;
    vi.mocked(uploadAttachment).mockImplementation(() => new Promise((resolve) => (finish = resolve)) as never);
    await mount();
    await paste([png('screenshot.png')]);
    await waitForUi(() => expect(thumbnails()).toHaveLength(1));
    const sendButton = () => mounted().querySelector<HTMLButtonElement>('button.composer-send')!;
    // Only a picture, still uploading: Send is offered rather than greyed out.
    expect(sendButton().disabled).toBe(false);

    await act(async () => sendButton().click());
    // Held, not dropped: nothing went out, the chip is still staged, and the button says it is busy.
    expect(sendTurn).not.toHaveBeenCalled();
    expect(thumbnails()).toHaveLength(1);
    expect(sendButton().disabled).toBe(true);

    await act(async () => finish!({ id: 'att-held' }));
    await waitForUi(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sendTurn).mock.calls[0][0]).toBe(SESSION_PUBLIC);
    expect(vi.mocked(sendTurn).mock.calls[0][2]).toEqual(['att-held']);
  });

  it('drop a held Send when the reader opens another session before the upload lands', async () => {
    let finish: ((value: { id: string }) => void) | null = null;
    vi.mocked(uploadAttachment).mockImplementation(() => new Promise((resolve) => (finish = resolve)) as never);
    await mount();
    await paste([png('screenshot.png')]);
    await waitForUi(() => expect(thumbnails()).toHaveLength(1));
    await act(async () => mounted().querySelector<HTMLButtonElement>('button.composer-send')!.click());

    await open(OTHER);
    await act(async () => finish!({ id: 'att-late' }));
    await open(SESSION);
    await waitForUi(() => expect(thumbnails()).toHaveLength(1));
    expect(sendTurn).not.toHaveBeenCalled();
  });
});
