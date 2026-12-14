// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveChatCloud, DriveChatList, DriveChatRow } from '@orbit/shared';

// The conversation is the session page's own, whose tests own it: here a stand-in that names the session shown.
vi.mock('../lib/useSessionStream', () => ({
  useSessionStream: () => ({
    events: [],
    eventsSessionId: null,
    transcriptEvents: [],
    approvals: [],
    setApprovals: () => {},
    idle: true,
    setIdle: () => {},
    setAcceptedUserTurns: () => {},
    queued: [],
    visibleQueuedTurns: [],
    setQueued: () => {},
  }),
}));
vi.mock('../components/SessionConversation', () => ({
  SessionConversation: ({ sessionId }: { sessionId: string }) => <div className="conversation" data-session={sessionId} />,
}));

const { DrivePage } = await import('./DrivePage');

/**
 * The Drive chat (board docs/mocks/drive-chat/01-board.html ② ⑤, owner Q1 A and Q3 A) on the real Drive page over a fake
 * API: the Wiki's chat host, open by default as the right-hand panel at ≥ 1200 on the chat that needs the owner, else
 * the most recent open one, else New chat; ✕ remembered per account on this device until Agents is pressed;
 * the button's four looks; a new chat on Orbit Cloud with no workspace picker, its frames drawn from cloud.state;
 * the folder open as a removable chip `Folder · <name>`; and the history of Drive chats.
 */

const AT = '2026-11-26T09:00:00.000Z';
// The Drive chat's own workspace is hidden: it is in no list but this one's `workspace`, and null before the first chat.
const CLOUD = { id: 'w-cloud', name: 'Orbit Cloud', runner: 'Orbit Cloud', online: true };
const SEED = { engine: 'claude', provider: 'claude', providerBuiltin: true, model: null, effort: null };
const READY: DriveChatCloud = { state: 'READY', runner: 'Orbit Cloud', online: true, runnerId: 'r-cloud', seed: SEED };

const folders: Record<string, { id: string; parentId: string | null; name: string }> = {
  root: { id: 'root', parentId: null, name: '' },
  scans: { id: 'scans', parentId: 'root', name: 'Scans' },
};
const entryView = (f: { id: string; parentId: string | null; name: string }) => ({
  id: f.id, parentId: f.parentId, kind: 'FOLDER', name: f.name, sizeBytes: 0, mtime: AT, currentVersionId: null, seq: 1,
  createdAt: AT, updatedAt: AT, lastWriter: { kind: 'OWNER', sessionId: null, runnerId: null, at: AT }, trashedAt: null, trashGroupId: null,
});

const row = (over: Partial<DriveChatRow> & { sessionId: string }): DriveChatRow => ({
  title: over.sessionId, status: 'AWAITING_INPUT', open: true, completed: false, working: false, needsYou: 0,
  workspaceId: 'w-cloud', createdAt: AT, updatedAt: AT, lastActiveAt: AT, ...over,
});

let chats: DriveChatList;
let sessionRunState = 'AWAITING_INPUT';
let providers: unknown[] = [];
let me: { id: string };
let writes: Array<{ method: string; path: string; body: Record<string, unknown> }>;
let chatReads: string[];
let client: QueryClient;

const reply = (status: number, body: unknown): Response =>
  ({ ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  const [path, query = ''] = url.split('?') as [string, string?];
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    writes.push({ method, path, body });
    if (path === '/api/drive/chats') {
      const made = row({ sessionId: 'S1', title: '' });
      chats = { ...chats, chats: [made, ...chats.chats] };
      return reply(201, { sessionId: 'S1', chat: made, workspace: CLOUD });
    }
    if (path.endsWith('/turns/current-work-routing')) {
      return reply(201, { turnId: `T${writes.length}`, seq: writes.length, kind: 'message', placement: 'accepted' });
    }
    return reply(200, { ok: true });
  }
  if (path === '/api/drive/entries') {
    const parentId = new URLSearchParams(query).get('parentId') ?? 'root';
    const folder = folders[parentId]!;
    return reply(200, { folder: entryView(folder), entries: Object.values(folders).filter((f) => f.parentId === parentId).map(entryView), nextCursor: null });
  }
  const entry = /^\/api\/drive\/entries\/([^/]+)$/.exec(path);
  if (entry) return reply(200, { ...entryView(folders[entry[1]!]!), path: entry[1] === 'root' ? '/' : `/${folders[entry[1]!]!.name}` });
  if (path === '/api/drive/chats') {
    chatReads.push(query);
    const params = new URLSearchParams(query);
    const q = (params.get('q') ?? '').toLowerCase();
    return reply(200, { ...chats, chats: chats.chats.filter((c) => !q || c.title.toLowerCase().includes(q)) });
  }
  if (path === '/api/share-links') return reply(200, { links: [] });
  if (path === '/api/drive/syncs') return reply(200, { syncs: [] });
  if (path === '/api/users/me') return reply(200, { ...me, preferences: { defaultPermissionMode: 'default' } });
  if (path === '/api/workspaces') {
    // The hidden Drive-chat workspace is in no list.
    return reply(200, [
      { id: 'w-hpc', name: 'orbit-develop', runnerId: 'r-hpc', provider: null, model: null },
    ]);
  }
  if (path === '/api/runners') {
    return reply(200, [
      { id: 'r-cloud', name: 'cloud-1', displayName: 'Orbit Cloud', online: true, modelCatalog: { claude: [{ value: 'claude-opus-5-5', label: 'Claude Opus 5.5' }, { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }], codex: [{ value: 'gpt-5-codex', label: 'GPT-5 Codex' }] } },
      { id: 'r-hpc', name: 'hpc-01', displayName: 'HPC', online: true },
    ]);
  }
  if (path === '/api/providers') return reply(200, providers);
  const session = /^\/api\/sessions\/([^/]+)$/.exec(path);
  if (session) {
    return reply(200, {
      id: session[1], title: `Chat ${session[1]}`, runState: sessionRunState, status: sessionRunState, workspace: { id: 'w-cloud', name: 'Orbit Cloud' },
      assignedRunnerId: 'r-cloud', engine: 'claude', provider: 'claude', model: 'claude-opus-5-5', permissionMode: 'default',
    });
  }
  return reply(404, { message: `${url} is not in this fixture` });
}

let container: HTMLDivElement;
let root: Root;
let storage: { local: Map<string, string>; session: Map<string, string> };

const store = (items: Map<string, string>) => ({
  getItem: (key: string) => items.get(key) ?? null,
  setItem: (key: string, value: string) => void items.set(key, value),
  removeItem: (key: string) => void items.delete(key),
});

function windowWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionRunState = 'AWAITING_INPUT';
  providers = [];
  chats = { workspace: null, workspaceFrom: null, cloud: READY, fab: { needsYou: 0, working: false }, chats: [], more: false };
  me = { id: 'u1' };
  writes = [];
  chatReads = [];
  storage = { local: new Map(), session: new Map() };
  windowWidth(1440);
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('localStorage', store(storage.local));
  vi.stubGlobal('sessionStorage', store(storage.session));
  vi.stubGlobal('fetch', vi.fn(serve));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

function Where() {
  const location = useLocation();
  return <output data-where={`${location.pathname}${location.search}`} />;
}

/** Open `path` as a fresh load: a new router and a new cache (the device's storage is kept). */
async function open(path: string): Promise<void> {
  act(() => root.unmount());
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/drive" element={<DrivePage />} />
            <Route path="/drive/trash" element={<DrivePage view="trash" />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

/** The chats read again, as a session event or the working poll reads it. */
async function reread(): Promise<void> {
  await act(async () => client.invalidateQueries({ queryKey: ['drive', 'chats'] }));
  await settle();
}

const where = (): string | null => container.querySelector('output')?.getAttribute('data-where') ?? null;
const fab = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>('.files-head-actions button.files-agents');
const panel = (): HTMLElement | null => document.querySelector<HTMLElement>('.wk-chat-panel');
const frame = (): HTMLElement | null => document.querySelector<HTMLElement>('.wk-chat-frame');
const title = (): string | null => document.querySelector('.wk-chat-title .t')?.textContent ?? null;
const shownSession = (): string | null => document.querySelector('.conversation')?.getAttribute('data-session') ?? null;
const chips = (): string[] => [...document.querySelectorAll('.wk-chat-chip')].map((chip) => chip.textContent?.replace(/\s+/g, ' ').trim() ?? '');
const scope = (): string | null => document.querySelector('.wk-chat-scope')?.textContent ?? null;
const byLabel = (label: string): HTMLElement | null => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const field = (): HTMLTextAreaElement => document.querySelector<HTMLTextAreaElement>('.wk-chat-composer .composer-field textarea')!;
const press = async (node: Element | null | undefined): Promise<void> => {
  expect(node).toBeTruthy();
  await act(async () => (node as HTMLElement).click());
  await settle();
};

async function type(value: string): Promise<void> {
  const area = field();
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('open by default (board ②, owner Q1 A)', () => {
  it('docks as the right-hand panel at ≥ 1200 on a new chat when there is none', async () => {
    await open('/drive?folder=scans');
    expect(panel()?.classList.contains('is-wide')).toBe(true);
    expect(frame()?.className).toBe('wk-chat-frame panel-row is-columned is-drive');
    expect(title()).toBe('New chat');
    expect(fab()?.getAttribute('aria-pressed'), 'Agents is pressed while the panel shows').toBe('true');
    expect(document.querySelector('.wk-chat-fab'), 'no round button on Drive').toBeNull();
    expect(document.querySelector('.files-tray'), 'no upload tray on Drive').toBeNull();
    expect(where(), 'derived, never written to the address').toBe('/drive?folder=scans');

    windowWidth(1200);
    await act(async () => window.dispatchEvent(new Event('resize')));
    await settle();
    expect(panel()?.classList.contains('is-docked')).toBe(true);
  });

  it('keeps the file details between the list and docked chat on a wide window', async () => {
    windowWidth(1920);
    await open('/drive?file=scans&chat=new');
    expect(document.querySelector('.files-list')).toBeTruthy();
    expect(document.querySelector('.files-pane:not(.is-over) .files-pane-name')?.textContent).toBe('Scans');
    expect(frame()?.classList.contains('is-columned')).toBe(true);
    expect(panel()).toBeTruthy();
  });

  it('continues the chat that needs the owner, else the most recent open one; never a completed one', async () => {
    chats.chats = [row({ sessionId: 'S-done', completed: true }), row({ sessionId: 'S-recent' }), row({ sessionId: 'S-asks', needsYou: 1 })];
    chats.fab = { needsYou: 1, working: false };
    await open('/drive');
    expect(shownSession()).toBe('S-asks');

    chats.chats = [row({ sessionId: 'S-done', completed: true }), row({ sessionId: 'S-recent' }), row({ sessionId: 'S-older' })];
    chats.fab = { needsYou: 0, working: false };
    await open('/drive');
    expect(shownSession()).toBe('S-recent');
  });

  it('is not opened by default at 640–1199: the button slides it over the list with no scrim; under 640 it is a sheet', async () => {
    windowWidth(1000);
    await open('/drive');
    expect(panel()).toBeNull();
    await press(fab());
    expect(panel()?.classList.contains('is-over')).toBe(true);
    expect(frame()?.classList.contains('is-columned')).toBe(false);
    expect(document.querySelector('.wk-scrim')).toBeNull();
    // Over the list it covers the Agents button, so it has its own ✕ (board drive-chat 03 ② ①).
    await press(byLabel('Hide chat'));
    expect(panel()).toBeNull();

    windowWidth(500);
    storage.session.clear();
    await open('/drive');
    expect(panel()).toBeNull();
    await press(fab());
    expect(panel()?.classList.contains('is-sheet')).toBe(true);
    expect(byLabel('Hide chat')).toBeTruthy();
  });

  it('is not on Trash', async () => {
    await open('/drive/trash');
    expect(panel()).toBeNull();
    expect(fab()).toBeNull();
  });

  it('ends the header with Agents, the only primary button, which opens and closes the panel', async () => {
    await open('/drive');
    // The hidden file input is not a control: the last control is the last button.
    const buttons = document.querySelectorAll<HTMLElement>('.files-head-actions button');
    const last = buttons[buttons.length - 1]!;
    expect(last).toBe(fab());
    expect(last.textContent).toBe('Agents');
    expect(document.querySelectorAll('.files-head .orbit-button-primary')).toHaveLength(1);
    expect(last.classList.contains('orbit-button-primary')).toBe(true);
    expect(panel()).toBeTruthy();
    await press(fab());
    expect(panel()).toBeNull();
    expect(fab()?.getAttribute('aria-pressed')).toBe('false');
    await press(fab());
    expect(panel()).toBeTruthy();
    expect(fab()?.classList.contains('is-open')).toBe(true);
  });
});

describe('closing (board ② note 1, drive-chat 03 ② ①)', () => {
  it('docked, the head has no ✕ and no ↗: Agents closes it, remembered per account on this device until Agents opens it', async () => {
    await open('/drive');
    expect(byLabel('Hide chat')).toBeNull();
    expect(byLabel('Open as a full session')).toBeNull();
    expect([...document.querySelectorAll('.wk-chat-head button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'New chat',
      'New chat',
    ]);
    await press(fab());
    expect(panel()).toBeNull();
    expect(fab()?.getAttribute('aria-pressed')).toBe('false');
    expect(JSON.parse(storage.local.get('orbit.driveChat.closed')!)).toEqual({ u1: true });

    // A reload, and a new tab: still hidden.
    storage.session.clear();
    await open('/drive');
    expect(panel()).toBeNull();
    expect(fab()?.getAttribute('aria-pressed')).toBe('false');

    // Another account on this device opens by default as ever.
    me = { id: 'u2' };
    await open('/drive');
    expect(panel()).toBeTruthy();

    // Back to the first account: the button undoes ✕, and pages open with the panel again.
    me = { id: 'u1' };
    storage.session.clear();
    await open('/drive');
    expect(panel()).toBeNull();
    await press(fab());
    expect(panel()).toBeTruthy();
    expect(JSON.parse(storage.local.get('orbit.driveChat.closed')!)).toEqual({});
    storage.session.clear();
    await open('/drive');
    expect(panel()).toBeTruthy();
  });

  it('leaves the Wiki’s own ✕ alone', async () => {
    storage.local.set('orbit.wikiChat.closed', JSON.stringify({ orbit: true }));
    await open('/drive');
    expect(panel()).toBeTruthy();
    await press(fab());
    expect(JSON.parse(storage.local.get('orbit.wikiChat.closed')!)).toEqual({ orbit: true });
  });
});

describe('the Agents button (board drive-web 01 ①④)', () => {
  beforeEach(() => storage.local.set('orbit.driveChat.closed', JSON.stringify({ u1: true })));

  const look = () => ({
    ring: !!fab()?.querySelector('.files-agents-ring'),
    count: fab()?.querySelector('.files-agents-count')?.textContent ?? null,
  });

  it('is quiet at rest, rings while a chat works, and counts what needs the owner in amber', async () => {
    chats.chats = [row({ sessionId: 'S1' })];
    await open('/drive');
    expect(look()).toEqual({ ring: false, count: null });

    chats.chats = [row({ sessionId: 'S1', working: true })];
    chats.fab = { needsYou: 0, working: true };
    await reread();
    expect(look()).toEqual({ ring: true, count: null });

    chats.chats = [row({ sessionId: 'S1', needsYou: 2 })];
    chats.fab = { needsYou: 2, working: false };
    await reread();
    expect(look()).toEqual({ ring: false, count: '2' });
    expect(fab()?.querySelector('.files-agents-count')?.getAttribute('aria-label')).toBe('2 need you');

    // Pressing it opens the chat that needs the owner.
    await press(fab());
    expect(shownSession()).toBe('S1');
    await press(fab());
    expect(panel()).toBeNull();
    expect(document.querySelector('.wk-chat-fab')).toBeNull();
  });
});

describe('a new chat (board ②, drive-chat 02)', () => {
  it('is the examples alone over a composer of + and Send: no Runs on line, no picker, no empty-state words', async () => {
    await open('/drive?folder=scans');
    expect(document.querySelector('.wk-chat-run'), 'no Runs on line').toBeNull();
    expect(document.querySelector('.wk-chat-choose, .wk-chat-pick'), 'no workspace picker').toBeNull();
    expect(document.querySelector('.wk-chat-empty'), 'no empty-state words').toBeNull();
    expect(field().getAttribute('placeholder')).toBe('Ask about your files');
    // The composer is the session page's whole composer: the mode and the model stay (owner 12-02).
    const toolbar = document.querySelector('.wk-chat-composer .composer-toolbar')!;
    expect(toolbar.querySelector('.composer-model-chip')).toBeTruthy();
    expect(toolbar.querySelector('.composer-pill')).toBeTruthy();
    expect(toolbar.querySelector('.composer-attach-btn')).toBeTruthy();
    expect(byLabel('Send')).toBeTruthy();
    const examples = [...document.querySelectorAll<HTMLButtonElement>('.wk-chat-examples.is-rows .wk-chat-example')];
    expect(examples.map((b) => b.textContent)).toEqual([
      'Sort these receipts into Receipts 2026 by month',
      'What’s taking up the most space?',
      'Find the lease and tell me when the notice period ends',
    ]);
    await press(examples[1]);
    expect(field().value).toBe('What’s taking up the most space?');
    expect(writes, 'an example sends nothing').toEqual([]);
    expect(document.querySelectorAll('.wk-chat-example'), 'gone once the box holds words').toHaveLength(0);
  });

  it('works on the first chat, before the hidden workspace exists: no workspace read, the seed\'s model, and a create that names no workspace', async () => {
    expect(chats.workspace).toBeNull();
    await open('/drive?folder=scans');
    // The composer is drawn from cloud.seed (Claude Code's models), not from a workspace row.
    expect(document.querySelector('.wk-chat-composer')).not.toBeNull();
    expect(document.body.textContent).toContain('Claude Opus 5.5');
    await type('Sort these scans by month');
    await press(byLabel('Send'));
    const created = writes.find((w) => w.path === '/api/drive/chats')!;
    expect(created.method).toBe('POST');
    expect(created.body).toMatchObject({ text: 'Sort these scans by month', folderId: 'scans' });
    expect(created.body).not.toHaveProperty('workspaceId');
    expect(created.body).not.toHaveProperty('noFolder');
    expect(typeof created.body.clientTurnId).toBe('string');
    expect(shownSession()).toBe('S1');
    expect(document.querySelector('.wk-chat-run')).toBeNull();
    expect(where()).toBe('/drive?folder=scans&chat=S1');
  });

  it('works with the hidden workspace made and absent from GET /workspaces, and still names none', async () => {
    chats.workspace = { ...CLOUD };
    await open('/drive');
    expect(document.querySelector('.wk-chat-run select')).toBeNull();
    await type('What is here?');
    await press(byLabel('Send'));
    const body = writes.find((w) => w.path === '/api/drive/chats')?.body;
    expect(body).toMatchObject({ text: 'What is here?' });
    expect(body).not.toHaveProperty('workspaceId');
  });
});

/** Each frame of the board (docs/mocks/drive-chat/02-runs-on-cloud.html), drawn from the list's `cloud`. */
describe('the frames of cloud.state (board drive-chat 02)', () => {
  const frameOf = (cloud: Partial<DriveChatCloud> & Pick<DriveChatCloud, 'state'>) => {
    chats.cloud = { ...READY, online: false, ...cloud };
  };
  const text = (): string => document.querySelector('[data-testid="drive-cloud-frame"]')?.textContent ?? '';
  const noComposer = (): void => {
    expect(document.querySelector('.wk-chat-composer'), 'no composer in a frame that cannot start a chat').toBeNull();
    expect(document.querySelector('.wk-chat-empty .wk-chat-example')).toBeNull();
  };

  it('b1 OFF: one sentence, no button', async () => {
    frameOf({ state: 'OFF', runnerId: null, seed: null, reason: { code: 'DRIVE_CHAT_CLOUD_OFF', message: 'Drive chat is not available on this server' } });
    await open('/drive');
    expect(text()).toBe('Drive chat is not available on this server');
    expect(document.querySelector('[data-testid="drive-cloud-frame"] button')).toBeNull();
    noComposer();
  });

  it('b2 UNAVAILABLE: one sentence, no button', async () => {
    frameOf({ state: 'UNAVAILABLE', runnerId: null, seed: null });
    await open('/drive');
    expect(text()).toBe('Drive chat needs Orbit Cloud, which is not available for this account');
    expect(document.querySelector('[data-testid="drive-cloud-frame"] button')).toBeNull();
    noComposer();
  });

  it('b3 FAILED: the status as the title, the server’s reason, and Open Orbit Cloud to its machine page', async () => {
    frameOf({
      state: 'FAILED',
      reason: {
        code: 'DRIVE_CHAT_CLOUD_FAILED',
        message: 'Drive chat runs on Orbit Cloud, which stopped. Orbit Cloud is FAILED (MANAGED_RUNNER_STARTUP_TIMEOUT: The runner did not report in before its startup deadline. It can be retried.).',
      },
    });
    await open('/drive');
    expect(text()).toBe('Orbit Cloud failedThe runner did not report in before its startup deadline. It can be retried.Open Orbit Cloud');
    noComposer();
    await press([...document.querySelectorAll('[data-testid="drive-cloud-frame"] button')].find((b) => b.textContent === 'Open Orbit Cloud'));
    expect(where()).toMatch(/^\/settings\/machines\/./);
  });

  it('b3 FENCING keeps Open Orbit Cloud; DELETING has no link', async () => {
    frameOf({ state: 'FAILED', reason: { code: 'DRIVE_CHAT_CLOUD_FAILED', message: 'It stopped. Orbit Cloud is FENCING.' } });
    await open('/drive');
    expect(text()).toBe('Orbit Cloud is waiting for an operatorIt stopped. Orbit Cloud is FENCING.Open Orbit Cloud');
    frameOf({ state: 'FAILED', reason: { code: 'DRIVE_CHAT_CLOUD_FAILED', message: 'It stopped. Orbit Cloud is DELETING.' } });
    await open('/drive');
    expect(text()).toBe('Orbit Cloud is being removedIt stopped. Orbit Cloud is DELETING.');
  });

  it('b4 UPDATING: one sentence, no composer', async () => {
    frameOf({ state: 'UPDATING', online: true });
    await open('/drive');
    expect(text()).toBe('Orbit Cloud is updating; try again in a few minutes');
    noComposer();
  });

  it('b5 NO_MODEL: asks for a model and links Add a model', async () => {
    frameOf({ state: 'NO_MODEL', online: true });
    await open('/drive');
    expect(text()).toBe('Orbit Cloud needs a modelSign in to an engine or add a model key to chat about your files.Add a model');
    noComposer();
    await press([...document.querySelectorAll('[data-testid="drive-cloud-frame"] button')].find((b) => b.textContent === 'Add a model'));
    expect(where()).toMatch(/^\/settings\/machines\/./);
  });

  it('b6 NOT_PROVISIONED: Set up Orbit Cloud opens the existing setup', async () => {
    frameOf({ state: 'NOT_PROVISIONED', runnerId: null, seed: null });
    await open('/drive');
    expect(text()).toBe('Drive chat runs on Orbit CloudOrbit runs a runner for you on this server.Set up Orbit Cloud');
    noComposer();
    await press([...document.querySelectorAll('[data-testid="drive-cloud-frame"] button')].find((b) => b.textContent === 'Set up Orbit Cloud'));
    expect(where()).toBe('/settings/machines/managed');
  });

  it('a READY: the composer, with no Runs on line and no asleep note', async () => {
    await open('/drive');
    expect(text()).toBe('');
    expect(document.querySelector('.wk-chat-asleep')).toBeNull();
    expect(field()).toBeTruthy();
  });

  it('c1 ASLEEP: the composer works and says sending wakes it; the first message is created', async () => {
    frameOf({ state: 'ASLEEP' });
    await open('/drive');
    expect(document.querySelector('.wk-chat-asleep')?.textContent).toBe('Orbit Cloud is asleep. Sending wakes it.');
    await type('What’s taking up the most space?');
    await press(byLabel('Send'));
    expect(writes.find((w) => w.path === '/api/drive/chats')?.body).toMatchObject({ text: 'What’s taking up the most space?' });
  });

  it('c2 after sending while asleep: the chat waits and says it is waking Orbit Cloud', async () => {
    frameOf({ state: 'ASLEEP' });
    chats.chats = [row({ sessionId: 'S1', working: true })];
    sessionRunState = 'QUEUED';
    await open('/drive?chat=S1');
    expect(document.querySelector('.wk-chat-waking')?.textContent).toBe('Waking Orbit Cloud…Your message runs once it is up.');
    // Once it is up the note goes.
    frameOf({ state: 'READY', online: true });
    await reread();
    expect(document.querySelector('.wk-chat-waking')).toBeNull();
  });

  /** The owner has a Codex key and a DeepSeek key: a new Drive chat still offers Claude Code's models only (S7c). */
  const otherEngines = (): void => {
    providers = [
      { slug: 'codex-key', label: 'Codex key', runtime: 'codex', presetSlug: 'openai', models: [{ label: 'GPT-5 Codex', value: 'gpt-5-codex' }] },
      { slug: 'deepseek', label: 'DeepSeek', runtime: 'claude', presetSlug: 'deepseek', models: [{ label: 'DeepSeek V4 Flash', value: 'deepseek-flash' }] },
    ];
  };
  const modelMenuText = async (): Promise<string> => {
    await press(document.querySelector('.composer-model-chip'));
    return [...document.querySelectorAll('[role="menu"]')].map((menu) => menu.textContent ?? '').join(' | ');
  };

  it('offers only Claude Code’s models for a new chat when the owner has Codex and DeepSeek providers', async () => {
    otherEngines();
    await open('/drive');
    const menu = await modelMenuText();
    expect(menu).toContain('Claude Opus 5.5');
    expect(menu).not.toMatch(/GPT-5|Codex|DeepSeek/u);
    await type('What is here?');
    await press(byLabel('Send'));
    const body = writes.find((w) => w.path === '/api/drive/chats')?.body;
    expect(body).not.toHaveProperty('workspaceId');
    expect(body?.model ?? 'claude-opus-5-5').not.toBe('gpt-5-codex');
  });

  it('reads a seed that names another engine as Claude Code, never offering that engine’s models', async () => {
    otherEngines();
    chats.cloud = { ...READY, seed: { engine: 'codex', provider: 'codex-key', providerBuiltin: false, model: 'gpt-5-codex', effort: null } };
    await open('/drive');
    const menu = await modelMenuText();
    expect(menu).toContain('Claude Opus 5.5');
    expect(menu).not.toMatch(/GPT-5|Codex/u);
    await type('What is here?');
    await press(byLabel('Send'));
    expect(writes.find((w) => w.path === '/api/drive/chats')?.body?.model ?? 'claude-opus-5-5').not.toBe('gpt-5-codex');
  });

  it('keeps the Drive chat’s composer for an older chat on a workspace that is in no list', async () => {
    chats.chats = [row({ sessionId: 'S1', workspaceId: 'w-hidden' })];
    await open('/drive?chat=S1');
    expect(shownSession()).toBe('S1');
    expect(document.querySelector('.wk-chat-composer')).not.toBeNull();
  });
});

describe('the scope line (board drive-chat 03 ② ④, owner Q3 A)', () => {
  it('says the folder open under the box with no chip, follows the folder, and sends it; at the top level it is all of Drive, sent as null', async () => {
    chats.chats = [row({ sessionId: 'S1' })];
    await open('/drive?folder=scans');
    expect(shownSession()).toBe('S1');
    expect(chips()).toEqual([]);
    expect(scope()).toBe('In Scans');
    await type('What is in here?');
    await press(byLabel('Send'));
    const first = writes.find((w) => w.path === '/api/sessions/S1/turns/current-work-routing')!;
    expect(first.body).toMatchObject({ content: 'What is in here?', driveContext: { folderId: 'scans', entryIds: [] } });

    await press([...document.querySelectorAll('.files-title a')].find((a) => a.textContent === 'Drive'));
    expect(scope()).toBe('In all of Drive');
    await type('Anything big?');
    await press(byLabel('Send'));
    const second = writes.filter((w) => w.path === '/api/sessions/S1/turns/current-work-routing')[1]!;
    expect(second.body).toMatchObject({ driveContext: { folderId: null, entryIds: [] } });
    expect(shownSession(), 'turning folders keeps the chat').toBe('S1');
  });

  it('on a new chat at the top level the first message goes as folderId null', async () => {
    await open('/drive');
    expect(chips()).toEqual([]);
    expect(scope()).toBe('In all of Drive');
    await type('Anything big?');
    await press(byLabel('Send'));
    const created = writes.find((w) => w.path === '/api/drive/chats')!;
    expect(created.body).toMatchObject({ folderId: null });
    expect(created.body).not.toHaveProperty('noFolder');
  });
});

describe('the history (board ④ note 3)', () => {
  it('lists Drive chats only, Open and Completed, searched on the server, with the row ⋯ of the Wiki', async () => {
    chats.chats = [row({ sessionId: 'S1', title: 'Sort receipts' }), row({ sessionId: 'S2', title: 'Find the lease', completed: true })];
    await open('/drive');
    await press(document.querySelector('.wk-chat-title'));
    const history = document.querySelector('.wk-chat-history')!;
    expect(history.getAttribute('aria-label')).toBe('Drive chats');
    expect(title()).toBe('Chats');
    expect([...history.querySelectorAll('.wk-chat-history-group')].map((g) => g.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Open 1', 'Completed 1']);
    expect(chatReads.every((q) => !q.includes('space')), 'the Drive chats read, not a space’s').toBe(true);

    const search = history.querySelector<HTMLInputElement>('.wk-chat-history-search input')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(search, 'lease');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    expect(chatReads).toContain('q=lease');

    await press(document.querySelector('.wk-chat-history-row .wk-chat-history-more'));
    expect([...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((item) => item.textContent)).toEqual([
      'Rename…', 'Open as a full session', 'Move to Trash',
    ]);
  });
});
