// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BootGate, useReportChatOnScreen } from './BootGate';
import * as apiModule from '../api';
import { routeId } from '../lib/idCodec';
import { writeOpenFolders } from '../lib/sessionFolderPreview';
import { clearConversationFolderPage, rememberConversationFolderPage } from '../lib/workspaceListFolder';

/**
 * A reload on /sessions/<id> used to lift the splash once the lists had loaded, before the chat had
 * read a single message: the page appeared with the transcript still a skeleton. The splash now holds
 * until the chat says its messages are on screen, with the 8 s backstop still in force.
 */

const h = vi.hoisted(() => ({
  n: 0, sessionId: '', workspaceId: '', show: () => {},
  // Where the session is filed, as its detail says (`folderId`, `runSource`).
  filed: {} as { folderId?: string | null; runSource?: string | null },
  // The workspace's folders, and whether it is a GitHub workspace.
  folders: [] as Array<{ id: string; workspaceId: string; name: string }>,
  github: false,
  // The session-list reads the splash made, and a hold on the one whose path has `held` in it.
  listReads: [] as string[],
  held: null as string | null,
  release: () => {},
  // The page's own reads, answered by hand: `pageReads` is what the stand-in page reads ('one', 'chain', none).
  pageReads: null as 'one' | 'chain' | null,
  answers: {} as Record<string, (value: string) => void>,
  client: null as QueryClient | null,
}));

vi.mock('../lib/transcriptStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/transcriptStore')>()),
  loadTranscript: vi.fn(async () => null),
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getToken: () => 'token',
  // Called from inside the api module, so the `api` mock below never sees it.
  getSession: vi.fn(async (id: string) =>
    id === h.sessionId ? { id, assignedRunnerId: 'R1', workspace: { id: h.workspaceId }, ...h.filed } : Promise.reject(new Error('404'))),
  getSessionEventPage: vi.fn(async () => ({ events: [], hasMore: false })),
  api: vi.fn(async (path: string) => {
    if (path === '/workspaces') {
      const answer = [{ id: h.workspaceId, runnerId: 'R1', name: 'orbit', ...(h.github ? { source: 'GITHUB' } : {}) }];
      if (h.held === path) return new Promise((done) => { h.release = () => done(answer); });
      return answer;
    }
    if (path === '/runners') return [{ id: 'R1', name: 'runner' }];
    if (path === '/session-folders') return h.folders;
    if (path === '/users/me') return { id: 'U1', email: 'owner@example.com' };
    // The left drawer's reads (TasksSidePanel), held like a list read when the test names one.
    if (path === '/wiki/spaces' || path === '/sessions/counts') {
      if (h.held && path === h.held) return new Promise((done) => { h.release = () => done([]); });
      return [];
    }
    if (path.startsWith('/sessions?') || path.startsWith('/sessions/listing?')) {
      h.listReads.push(path);
      const answer = path.startsWith('/sessions/listing?') ? { entries: [], folders: [], next: null } : [];
      if (h.held && path.includes(h.held)) return new Promise((done) => { h.release = () => done(answer); });
      return answer;
    }
    return [];
  }),
}));

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const pageRead = (key: string) => () => new Promise<string>((done) => { h.answers[key] = done; });

function Chat() {
  const [onScreen, setOnScreen] = useState(false);
  h.show = () => setOnScreen(true);
  useReportChatOnScreen(onScreen);
  h.client = useQueryClient();
  // A page that reads what it draws, as the Wiki, Drive or Scheduled page does: one read, or a list and then its rows.
  const first = useQuery({ queryKey: ['page', 'first'], queryFn: pageRead('first'), enabled: !!h.pageReads });
  const rows = useQuery({ queryKey: ['page', 'rows'], queryFn: pageRead('rows'), enabled: h.pageReads === 'chain' && !!first.data });
  return <div data-testid="app">chat {first.data} {rows.data}</div>;
}

const splash = () => document.getElementById('boot');
const app = () => container?.querySelector('[data-testid="app"]') ?? null;

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function boot(path: string, { mounts = true } = {}) {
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
  if (mounts) expect(app(), 'the app never mounted').not.toBeNull();
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // A session of its own per test: the head start's slot is module-wide, and the stand-in chat never
  // takes it, so a seed one test left would read as already started in the next.
  h.n += 1;
  h.sessionId = `S${h.n}`;
  h.workspaceId = routeId('W1') ?? 'W1';
  h.filed = {};
  h.folders = [];
  h.github = false;
  h.listReads = [];
  h.held = null;
  h.pageReads = null;
  h.answers = {};
  const boot = document.createElement('div');
  boot.id = 'boot';
  boot.innerHTML = '<div id="boot-fill"></div>';
  document.body.appendChild(boot);
});

afterEach(async () => {
  clearConversationFolderPage();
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
    // Mounted plus five settled milestones (runners, the session, its list, the drawer, the page's reads) of seven,
    // the chat the last.
    expect(document.getElementById('boot-fill')?.style.width).toBe('86%');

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
    await advance(200);
    expect(splash()?.classList.contains('hide')).toBe(true);
    expect(apiModule.getSessionEventPage).not.toHaveBeenCalled();
  });

  it('warms the folder the session is filed in, and holds the splash until its rows are read', async () => {
    // A conversation's address names no folder, so the list opens on the one the session is filed in: the
    // splash used to warm the workspace's own list instead, and the folder's rows loaded after it lifted.
    const folderId = '3570Fq1KjD23YPzNo1dbN';
    h.filed = { folderId, runSource: 'MANUAL' };
    h.held = `folderId=${folderId}`;
    await boot(`/sessions/${h.sessionId}`, { mounts: false });
    await advance(1000);
    expect(app(), 'mounted before the folder\'s rows were read').toBeNull();
    expect(h.listReads).toEqual([`/sessions/listing?workspaceId=${h.workspaceId}&view=open&folderId=${folderId}&limit=40`]);

    await act(async () => h.release());
    await advance(10);
    expect(app()).not.toBeNull();
  });

  it('warms the folder page kept by this tab even when that folder is also open in place on the root list', async () => {
    const folderId = '3570Fq1KjD23YPzNo1dbN';
    h.folders = [{ id: folderId, workspaceId: h.workspaceId, name: 'Web' }];
    h.filed = { folderId, runSource: 'MANUAL' };
    writeOpenFolders(h.workspaceId, new Set([folderId]));
    rememberConversationFolderPage(h.sessionId, h.workspaceId, folderId);
    try {
      await boot(`/sessions/${h.sessionId}`);
      expect(h.listReads).toEqual([
        `/sessions/listing?workspaceId=${h.workspaceId}&view=open&folderId=${folderId}&limit=40`,
      ]);
    } finally {
      writeOpenFolders(h.workspaceId, new Set());
    }
  });

  it('warms the workspace\'s own list for a scheduled run, without reading scheduled=1', async () => {
    h.filed = { runSource: 'SCHEDULE', folderId: null };
    await boot(`/sessions/${h.sessionId}`);
    expect(h.listReads).toEqual([`/sessions?runnerId=R1&workspaceId=${h.workspaceId}&view=open&limit=40`]);
  });

  it('warms the workspace\'s own list for a session in no folder', async () => {
    await boot(`/sessions/${h.sessionId}`);
    expect(h.listReads).toEqual([`/sessions?runnerId=R1&workspaceId=${h.workspaceId}&view=open&limit=40`]);
  });

  it('starts the rows of the folders open in place beside the list, not once the console has mounted', async () => {
    const [open, shut, gone] = ['3570Fq1KjD23YPzNo1dbN', '3570Fq1KjD23YPzNo1dbP', '3570Fq1KjD23YPzNo1dbQ'];
    h.folders = [open, shut].map((id) => ({ id, workspaceId: h.workspaceId, name: id }));
    writeOpenFolders(h.workspaceId, new Set([open, gone]));
    h.held = 'view=open&limit=40';
    try {
      await boot(`/sessions/${h.sessionId}`, { mounts: false });
      await advance(1000);
      expect(app(), 'mounted before the list was read').toBeNull();
      expect([...h.listReads].sort()).toEqual([
        `/sessions/listing?workspaceId=${h.workspaceId}&view=open&folderId=${open}&limit=40`,
        `/sessions/listing?workspaceId=${h.workspaceId}&view=open&limit=40`,
      ]);
    } finally {
      writeOpenFolders(h.workspaceId, new Set());
    }
  });

  it('warms a GitHub workspace\'s list under the key the console reads, which names no machine', async () => {
    h.github = true;
    await boot(`/sessions/${h.sessionId}`);
    expect(h.listReads).toEqual([`/sessions?workspaceId=${h.workspaceId}&view=open&limit=40`]);
  });

  // The left drawer reads its Workspaces group, its Wiki group and each workspace's counts as it mounts. On a session
  // reload the workspaces list was never warmed, and none of the three was waited on, so the drawer filled in after
  // the splash lifted.
  for (const held of ['/workspaces', '/wiki/spaces', '/sessions/counts']) {
    it(`holds the splash for the left drawer's ${held} on a session reload`, async () => {
      h.held = held;
      await boot(`/sessions/${h.sessionId}`, { mounts: false });
      await advance(1000);
      expect(app(), `mounted before ${held} was read`).toBeNull();
      await act(async () => h.release());
      await advance(10);
      expect(app()).not.toBeNull();
    });
  }

  it('holds the splash for the left drawer on a workspace page too', async () => {
    h.held = '/wiki/spaces';
    await boot(`/workspaces/${h.workspaceId}`, { mounts: false });
    await advance(1000);
    expect(app()).toBeNull();
    await act(async () => h.release());
    await advance(10);
    expect(app()).not.toBeNull();
  });
});

// Every other page reads what it draws once it mounts: the Wiki its space, Drive its folder, Scheduled its schedules. The
// splash used to lift as the page mounted, so each of them filled in after it.
describe('BootGate on a reload of any page', () => {
  for (const path of ['/wiki', '/drive', '/scheduled']) {
    it(`holds the splash on ${path} until the page's own read has landed`, async () => {
      h.pageReads = 'one';
      await boot(path);
      await advance(1000);
      expect(splash()?.classList.contains('hide'), 'lifted before the page had read what it draws').toBe(false);
      await act(async () => h.answers.first('drawn'));
      await advance(200);
      expect(splash()?.classList.contains('hide')).toBe(true);
      expect(app()?.textContent).toContain('drawn');
    });
  }

  it('holds the splash through a read that starts only once another has landed', async () => {
    h.pageReads = 'chain';
    await boot('/wiki');
    await act(async () => h.answers.first('list'));
    await advance(1000);
    expect(splash()?.classList.contains('hide'), 'lifted between the list and its rows').toBe(false);
    await act(async () => h.answers.rows('rows'));
    await advance(200);
    expect(splash()?.classList.contains('hide')).toBe(true);
  });

  it('is not held by a read no page watches, nor by a refresh of what is already drawn', async () => {
    h.pageReads = 'one';
    await boot('/wiki');
    await act(async () => h.answers.first('drawn'));
    await act(async () => {
      // A prefetch with no page behind it, and a refresh of the page's read: neither has anything new to draw.
      void h.client!.prefetchQuery({ queryKey: ['unwatched'], queryFn: () => new Promise(() => {}) });
      void h.client!.invalidateQueries({ queryKey: ['page', 'first'] });
    });
    await advance(200);
    expect(splash()?.classList.contains('hide')).toBe(true);
  });

  it('lifts the splash at the 8 s backstop when a page read never lands', async () => {
    h.pageReads = 'one';
    await boot('/drive');
    await advance(7000);
    expect(splash()?.classList.contains('hide')).toBe(false);
    await advance(1100);
    expect(splash()?.classList.contains('hide')).toBe(true);
  });
});
