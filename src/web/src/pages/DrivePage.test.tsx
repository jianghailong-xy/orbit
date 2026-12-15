// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastViewport } from '../components/ToastViewport';
import { clearToasts } from '../lib/toastStore';

/**
 * The Files page (docs/mocks/drive/02-web) against a drive held in memory, answered the way the owner's routes
 * answer (apiserver drive/drive.controller.ts, share-links.controller.ts): what each press sends, and what the page
 * shows of what comes back.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  authedFetch: vi.fn(),
  getSession: vi.fn(),
}));
const { api, authedFetch, getSession } = await import('../api');
const { DrivePage, DRIVE_ROWS_DRAG_TYPE } = await import('./DrivePage');
const { resetDriveUploadsForTest } = await import('../lib/driveUploads');

// ── the drive in memory ────────────────────────────────────────────────────────────────────────

interface Entry {
  id: string;
  parentId: string | null;
  kind: 'FILE' | 'FOLDER';
  name: string;
  sizeBytes: number;
  writer?: { kind: string; sessionId: string | null };
  bytes?: string;
}

const AT = '2026-11-20T09:00:00.000Z';
let entries: Entry[];
let links: Array<{ id: string; token: string; driveEntryId: string; pinnedIsCurrent: boolean; state: string }>;
let groups: unknown[];
let calls: Array<{ method: string; path: string; body?: unknown }>;
let chunks: Array<{ path: string; sha256: string; size: number; body: string }>;
let shareCheck: { warnings: Array<{ kind: string; line: number }>; checkedBytes: number; partial: boolean };
let uploadStatus: Record<string, { chunks: Array<{ idx: number; sha256: string; sizeBytes: number }> }>;
let uploadSeq = 0;

const view = (e: Entry) => ({
  id: e.id,
  parentId: e.parentId,
  kind: e.kind,
  name: e.name,
  sizeBytes: e.sizeBytes,
  mtime: AT,
  currentVersionId: e.kind === 'FILE' ? `v-${e.id}` : null,
  seq: 1,
  createdAt: AT,
  updatedAt: AT,
  lastWriter: { kind: e.writer?.kind ?? 'OWNER', sessionId: e.writer?.sessionId ?? null, runnerId: null, at: AT },
  trashedAt: null,
  trashGroupId: null,
});

const pathOf = (id: string): string => {
  const e = entries.find((x) => x.id === id)!;
  if (!e.parentId) return '/';
  const up = pathOf(e.parentId);
  return `${up === '/' ? '' : up}/${e.name}`;
};

function seed(): void {
  entries = [
    { id: 'root', parentId: null, kind: 'FOLDER', name: '' },
    { id: 'f-ui', parentId: 'root', kind: 'FOLDER', name: 'Orbit UI migration' },
    { id: 'f-data', parentId: 'root', kind: 'FOLDER', name: 'Datasets' },
    { id: 'f-screens', parentId: 'f-ui', kind: 'FOLDER', name: 'screens' },
    {
      id: 'sign-in',
      parentId: 'f-ui',
      kind: 'FILE',
      name: 'sign-in-v3.png',
      sizeBytes: 1_200_000,
      writer: { kind: 'AGENT', sessionId: 'sess-1' },
    },
    {
      id: 'notes',
      parentId: 'f-ui',
      kind: 'FILE',
      name: 'migration-notes.md',
      sizeBytes: 18_000,
      writer: { kind: 'AGENT', sessionId: null },
      bytes: '# Migration notes\n\nThree pages are left.\n',
    },
    { id: 'deploy', parentId: 'f-ui', kind: 'FILE', name: 'deploy-checklist.docx', sizeBytes: 7_000, bytes: 'AWS key' },
  ].map((e) => ({ sizeBytes: 0, ...e })) as Entry[];
  links = [];
  groups = [];
  calls = [];
  chunks = [];
  uploadStatus = {};
  uploadSeq = 0;
  shareCheck = { warnings: [], checkedBytes: 7_000, partial: false };
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

function serve(): void {
  vi.mocked(getSession).mockImplementation((async (id: string) => ({ id, title: 'Redesign the sign-in page' })) as never);
  vi.mocked(api).mockImplementation((async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    calls.push({ method, path, body: options.body });
    const url = new URL(path, 'http://x');
    const p = url.pathname;
    if (method === 'GET' && p === '/drive/entries') {
      const parentId = url.searchParams.get('parentId') ?? 'root';
      const folder = entries.find((e) => e.id === parentId)!;
      return {
        folder: view(folder),
        entries: entries.filter((e) => e.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name)).map(view),
        nextCursor: null,
      };
    }
    if (method === 'GET' && p === '/drive/search') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const hits = entries.filter((e) => e.parentId && e.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
      return {
        entries: hits.map((e) => ({ ...view(e), path: pathOf(e.id), folderPath: pathOf(e.parentId!) })),
        nextCursor: null,
      };
    }
    let m = /^\/drive\/entries\/([^/]+)$/.exec(p);
    if (m && method === 'GET') return { ...view(entries.find((e) => e.id === m![1])!), path: pathOf(m[1]) };
    if (m && method === 'PATCH') {
      const e = entries.find((x) => x.id === m![1])!;
      const body = options.body as { name?: string; parentId?: string };
      if (body.name) e.name = body.name;
      if (body.parentId) e.parentId = body.parentId;
      return view(e);
    }
    if (m && method === 'DELETE') {
      entries = entries.filter((x) => x.id !== m![1]);
      return { trashGroupId: 'group-1' };
    }
    m = /^\/drive\/entries\/([^/]+)\/versions$/.exec(p);
    if (m) return { entry: view(entries.find((e) => e.id === m![1])!), versions: [] };
    m = /^\/drive\/entries\/([^/]+)\/share-check$/.exec(p);
    if (m) return { versionId: `v-${m[1]}`, ...shareCheck };
    if (p === '/share-links' && method === 'GET') {
      return {
        links: links.map((l) => ({
          id: l.id,
          kind: 'DRIVE_FILE',
          token: l.token,
          state: l.state,
          root: { id: l.driveEntryId, title: 'x', pinnedIsCurrent: l.pinnedIsCurrent },
        })),
      };
    }
    if (p === '/share-links' && method === 'POST') {
      const body = options.body as { driveEntryId: string };
      const link = { id: 'link-1', token: 'Gk2e8TqB', driveEntryId: body.driveEntryId, pinnedIsCurrent: true, state: 'ACTIVE' };
      links = [link];
      return {
        link: { id: link.id, kind: 'DRIVE_FILE', token: link.token, state: 'ACTIVE', root: { id: body.driveEntryId, title: 'x', pinnedIsCurrent: true } },
        ...shareCheck,
      };
    }
    if (p === '/drive/folders') {
      const body = options.body as { parentId: string; name: string };
      const made: Entry = { id: `folder-${entries.length}`, parentId: body.parentId, kind: 'FOLDER', name: body.name, sizeBytes: 0 };
      entries.push(made);
      return view(made);
    }
    if (p === '/drive/uploads' && method === 'POST') {
      const body = options.body as { parentId: string; name: string; size: number; relativePath?: string; dropRootId?: string };
      uploadSeq += 1;
      const id = `upload-${uploadSeq}`;
      uploadStatus[id] = { chunks: [] };
      let dropRootId: string | null = null;
      if (body.relativePath) dropRootId = body.dropRootId ?? `droproot-${uploadSeq}`;
      // A tiny chunk size, so a few bytes make several chunks.
      return { id, chunkSize: 4, parentId: body.parentId, name: body.name, dropRootId };
    }
    m = /^\/drive\/uploads\/([^/]+)$/.exec(p);
    if (m && method === 'GET') return { id: m[1], chunkSize: 4, ...uploadStatus[m[1]], completed: false, entryId: null };
    m = /^\/drive\/uploads\/([^/]+)\/complete$/.exec(p);
    if (m) {
      const opened = calls.find((c) => c.path === '/drive/uploads' && c.method === 'POST')!.body as { parentId: string; name: string; size: number };
      const made: Entry = { id: `file-${m[1]}`, parentId: opened.parentId, kind: 'FILE', name: opened.name, sizeBytes: opened.size };
      entries.push(made);
      return { ...view(made), path: pathOf(made.id) };
    }
    m = /^\/drive\/entries\/([^/]+)\/download-link$/.exec(p);
    if (m && method === 'POST') return { path: `/api/drive/dl/token-for-${m[1]}`, expiresAt: AT };
    m = /^\/drive\/trash\/groups\/([^/]+)\/items\/([^/]+)\/restore$/.exec(p);
    if (m) return { entryIds: [m[2]] };
    if (p === '/drive/trash' && method === 'GET') return { groups, nextCursor: null };
    m = /^\/drive\/trash\/groups\/([^/]+)\/restore$/.exec(p);
    if (m) return { entryIds: ['x'] };
    m = /^\/drive\/trash\/groups\/([^/]+)$/.exec(p);
    if (m && method === 'DELETE') return { deleted: true };
    m = /^\/drive\/versions\/([^/]+)\/restore$/.exec(p);
    if (m) return view(entries.find((e) => e.id === 'sign-in')!);
    throw new Error(`unstubbed ${method} ${path}`);
  }) as never);
  vi.mocked(authedFetch).mockImplementation((async (input: string, init: RequestInit = {}) => {
    const m = /^\/api\/drive\/uploads\/([^/]+)\/chunks\/(\d+)$/.exec(input);
    if (m && init.method === 'PUT') {
      const body = await (init.body as Blob).text();
      const sha256 = (init.headers as Record<string, string>)['x-orbit-chunk-sha256'];
      chunks.push({ path: input, sha256, size: body.length, body });
      uploadStatus[m[1]].chunks.push({ idx: Number(m[2]), sha256, sizeBytes: body.length });
      return json({ sha256, sizeBytes: body.length });
    }
    const c = /^\/api\/drive\/entries\/([^/]+)\/content$/.exec(input);
    if (c) return new Response(entries.find((e) => e.id === c[1])?.bytes ?? 'bytes', { status: 200 });
    throw new Error(`unstubbed fetch ${input}`);
  }) as never);
}

// ── mounting ───────────────────────────────────────────────────────────────────────────────────

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let location = '';

function Probe() {
  const loc = useLocation();
  location = `${loc.pathname}${loc.search}`;
  return null;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function visit(path: string): Promise<void> {
  if (root) {
    const mounted = root;
    await act(async () => mounted.unmount());
    root = null;
  }
  container?.remove();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={client}>
          <Routes>
            <Route path="/drive" element={<DrivePage />} />
            <Route path="/drive/trash" element={<DrivePage view="trash" />} />
          </Routes>
          <Probe />
          <ToastViewport />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await settle();
}

async function until(check: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(check, { timeout: 5000, interval: 10 });
  });
}

const row = (name: string) => document.querySelector<HTMLElement>(`tr[data-entry="${name}"]`)!;
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label)!;

async function click(element: Element): Promise<void> {
  await act(async () => (element as HTMLElement).click());
  await settle();
}
const click_ = click;

async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function key(element: Element, name: string): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  });
  await settle();
}

/** Open a row's ⋯ menu and press one of its items. */
async function menu(name: string, item: string): Promise<void> {
  const trigger = row(name).querySelector<HTMLButtonElement>(`button[aria-label="More for ${name}"]`)!;
  await act(async () => trigger.click());
  let found: HTMLElement | undefined;
  await until(() => {
    found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.trim() === item);
    if (!found) throw new Error(`no ${item} in the menu`);
  });
  await click(found!);
}

const treeRow = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('.files-tree-row')]
    .find((r) => r.querySelector('.files-tree-name')?.textContent === name)!;

/** A browser's data transfer for a Drive-row drag: what onDragStart writes, and what the drop reads. */
function dragTransfer() {
  let payload = '';
  const setDragImage = vi.fn();
  const dataTransfer = {
    types: [DRIVE_ROWS_DRAG_TYPE],
    setData: (_type: string, value: string) => { payload = value; },
    getData: () => payload,
    setDragImage,
    effectAllowed: '',
    dropEffect: '',
  };
  const fire = async (element: Element, type: string) => {
    await act(async () => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      element.dispatchEvent(event);
    });
  };
  return { dataTransfer, setDragImage, fire };
}

async function dragStart(source: Element) {
  const transfer = dragTransfer();
  await transfer.fire(source, 'dragstart');
  return transfer;
}

/** Drag a row (with whatever is picked with it) onto a folder, as the browser would. */
async function drag(source: Element, target: Element) {
  const transfer = await dragStart(source);
  await transfer.fire(target, 'dragover');
  expect(target.className).toContain('drop-over');
  await transfer.fire(target, 'drop');
  return transfer;
}

const dragRows = (source: string, target: string) => drag(row(source), treeRow(target));

async function pick(input: HTMLInputElement, files: File[]): Promise<void> {
  await act(async () => {
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  resetDriveUploadsForTest();
  seed();
  serve();
});

afterEach(async () => {
  if (root) {
    const mounted = root;
    await act(async () => mounted.unmount());
  }
  container?.remove();
  container = null;
  root = null;
  document.body.innerHTML = '';
  clearToasts();
  vi.unstubAllGlobals();
  vi.mocked(api).mockReset();
  vi.mocked(authedFetch).mockReset();
  vi.mocked(getSession).mockReset();
});

// ── the tests ──────────────────────────────────────────────────────────────────────────────────

describe('the folder tree and the list', () => {
  it('lists a folder with who last wrote each file: you, an agent in its session, or an agent on Orbit Cloud', async () => {
    entries.find((e) => e.id === 'deploy')!.writer = { kind: 'OWNER', sessionId: null };
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('sign-in-v3.png')).toBeTruthy());
    const writer = (name: string) => row(name).querySelector('.files-col-writer')!.textContent;
    await until(() => expect(writer('sign-in-v3.png')).toBe('Redesign the sign-in page'));
    expect(row('sign-in-v3.png').querySelector('a')!.getAttribute('aria-label')).toBe('Agent in Redesign the sign-in page');
    expect(row('sign-in-v3.png').querySelector('a')!.getAttribute('href')).toBe('/sessions/sess-1');
    expect(writer('migration-notes.md')).toBe('An agent on Orbit Cloud');
    expect(writer('deploy-checklist.docx')).toBe('You');
    // The tree has the drive's folders, from its root.
    const tree = [...document.querySelectorAll('.files-tree .files-tree-name')].map((n) => n.textContent);
    expect(tree).toEqual(['Drive', 'Datasets', 'Orbit UI migration', 'screens']);
  });

  it('searches the whole drive from the box, each result with its folder, and opens a result in its folder', async () => {
    entries.push({ id: 'notes2', parentId: 'f-data', kind: 'FILE', name: 'field-notes.csv', sizeBytes: 10 });
    await visit('/drive?folder=f-data');
    const box = document.querySelector<HTMLInputElement>('input[aria-label="Search Drive"]')!;
    await type(box, 'NOTES');
    // The box asks the server once typing has stopped.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    await settle();
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    expect(row('field-notes.csv').querySelector('.files-col-writer')!.textContent).toBe('Drive/Datasets');
    expect(row('migration-notes.md').querySelector('.files-col-writer')!.textContent).toBe('Drive/Orbit UI migration');
    expect(row('sign-in-v3.png')).toBeNull();
    await click(row('migration-notes.md'));
    expect(location).toBe('/drive?folder=f-ui&file=notes');
    expect(document.querySelector('input[aria-label="Search Drive"]')).toBeTruthy();
    expect((document.querySelector('input[aria-label="Search Drive"]') as HTMLInputElement).value).toBe('');
  });

  it("gives each folder row its count, as the Mac app does, and a chevron only where there are subfolders", async () => {
    await visit('/drive');
    const size = (name: string) => row(name).querySelector('.files-col-size')!.textContent;
    await until(() => expect(size('Orbit UI migration')).toBe('4 items'));
    expect(size('Datasets')).toBe('0 items');
    const toggle = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('.files-tree-row')]
        .find((r) => r.querySelector('.files-tree-name')!.textContent === name)!
        .querySelector<HTMLButtonElement>('.files-tree-toggle')!;
    await until(() => expect(toggle('Datasets').hidden).toBe(true));
    expect(toggle('Drive').hidden).toBe(false);
    expect(toggle('Orbit UI migration').hidden).toBe(false);
  });

  it('opens a folder from the tree', async () => {
    await visit('/drive');
    await until(() => expect(document.querySelectorAll('.files-tree .files-tree-name').length).toBe(3));
    const datasets = [...document.querySelectorAll<HTMLElement>('.files-tree-row')].find((r) => r.textContent?.includes('Datasets'))!;
    await click(datasets);
    expect(location).toBe('/drive?folder=f-data');
  });

  it('drags the folder column wider by its border and keeps the width for the next visit', async () => {
    await visit('/drive');
    await until(() => expect(document.querySelector('.files-side-resizer')).toBeTruthy());
    const page = () => document.querySelector<HTMLElement>('.files-page')!;
    // Until dragged, the stylesheet's width holds.
    expect(page().style.getPropertyValue('--files-side-w')).toBe('');
    const handle = document.querySelector<HTMLElement>('.files-side-resizer')!;
    handle.parentElement!.getBoundingClientRect = () => ({ width: 220 }) as DOMRect;
    document.querySelector<HTMLElement>('.files-list-wrap')!.getBoundingClientRect = () => ({ width: 900 }) as DOMRect;
    await act(async () => {
      handle.dispatchEvent(new MouseEvent('pointerdown', { clientX: 220, bubbles: true }));
      handle.dispatchEvent(new MouseEvent('pointermove', { clientX: 300, bubbles: true }));
      handle.dispatchEvent(new MouseEvent('pointerup', { clientX: 300, bubbles: true }));
    });
    expect(page().style.getPropertyValue('--files-side-w')).toBe('300px');
    expect(localStorage.getItem('orbit:drive-folders-width')).toBe('300');
  });

  it('opens a folder row on a single click', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('screens')).toBeTruthy());
    await click(row('screens'));
    expect(location).toBe('/drive?folder=f-screens');
  });

  describe('the full-window viewer (boards drive-image-preview 01 ③, drive-file-viewer 01)', () => {
    const viewer = () => document.querySelector<HTMLElement>('.orbit-image-preview');
    const shown = () => viewer()?.querySelector<HTMLImageElement>('.orbit-image-preview-img');
    const caption = () => viewer()?.querySelector('.files-viewer-caption')?.textContent ?? '';
    const reads = () => vi.mocked(authedFetch).mock.calls.map(([input]) => String(input));
    beforeEach(() => {
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => `blob:${b.size}`, revokeObjectURL: () => {} }));
      entries.push(
        { id: 'home', parentId: 'f-ui', kind: 'FILE', name: 'home.png', sizeBytes: 4, bytes: 'home' },
        { id: 'huge', parentId: 'f-ui', kind: 'FILE', name: 'zz-huge.jpg', sizeBytes: 40_000_000, bytes: 'huge-bytes' },
      );
    });

    it('opens a file on a single click and pages the folder’s files, leaving the last selected in the list', async () => {
      await visit('/drive?folder=f-ui');
      await click(row('home.png'));
      await until(() => expect(shown()?.getAttribute('src')).toBe('blob:4'));
      expect(location).toBe('/drive?folder=f-ui&file=home');
      // deploy-checklist.docx, home.png, migration-notes.md, sign-in-v3.png, zz-huge.jpg.
      expect(viewer()!.querySelector('.orbit-image-preview-progress')?.textContent).toBe('2 / 5');
      expect(caption()).toContain('home.png');
      expect(caption()).toContain('4 B · You ·');
      expect(document.querySelector('.files-pane')).toBeNull();
      // The Markdown next to it was read ahead; the picture after that was not.
      await until(() => expect(reads()).toContain('/api/drive/entries/notes/content'));
      expect(reads()).not.toContain('/api/drive/entries/sign-in/content');

      await key(document.body, 'ArrowRight');
      expect(location).toBe('/drive?folder=f-ui&file=notes');
      await until(() => expect(viewer()!.querySelector('.files-doc-markdown h1')?.textContent).toBe('Migration notes'));
      expect(shown()).toBeNull();
      // A page has no zoom or rotate, only the viewer's own buttons plus Full screen.
      expect([...viewer()!.querySelectorAll('.orbit-image-preview-action')].map((b) => b.getAttribute('aria-label'))).toEqual([
        'Download',
        'Share link…',
        'Details',
        'Full screen',
      ]);
      await key(document.body, 'ArrowRight');
      expect(caption()).toContain('sign-in-v3.png');
      await key(document.body, 'ArrowRight');
      expect(caption()).toContain('Too large to preview (40 MB). Download it to open.');
      expect(reads()).not.toContain('/api/drive/entries/huge/content');

      await click(viewer()!.querySelector('[aria-label="Close"]')!);
      await until(() => expect(viewer()).toBeNull());
      expect(location).toBe('/drive?folder=f-ui');
      expect(row('zz-huge.jpg').classList.contains('selected')).toBe(true);
      expect(document.querySelector('.files-pane')).toBeNull();
    });

    it('opens a file the address names, as a link or a search does', async () => {
      await visit('/drive?folder=f-ui&file=notes');
      await until(() => expect(viewer()?.querySelector('.files-doc-markdown h1')?.textContent).toBe('Migration notes'));
      expect(row('migration-notes.md').classList.contains('selected')).toBe(true);
    });

    it('opens the selected file on Enter or Space, but not from a field', async () => {
      await visit('/drive?folder=f-ui');
      await click(row('home.png'));
      await until(() => expect(viewer()).not.toBeNull());
      await click(viewer()!.querySelector('[aria-label="Close"]')!);
      await until(() => expect(viewer()).toBeNull());
      await key(document.querySelector('.files-search-box input')!, 'Enter');
      expect(viewer()).toBeNull();
      await key(document.body, ' ');
      await until(() => expect(viewer()).not.toBeNull());
      await click(viewer()!.querySelector('[aria-label="Close"]')!);
      await until(() => expect(viewer()).toBeNull());
      await key(document.body, 'Enter');
      await until(() => expect(viewer()).not.toBeNull());

    });

    it('opens a file with no preview too, saying so, with Download and Share link…, and reads none of it (board drive-file-details 02, C)', async () => {
      await visit('/drive?folder=f-ui');
      await click(row('deploy-checklist.docx'));
      const card = () => viewer()?.querySelector<HTMLElement>('.files-no-preview');
      await until(() => expect(card()?.textContent).toContain('No preview for this kind of file'));
      expect(card()!.querySelector('h3')?.textContent).toBe('deploy-checklist.docx');
      expect(location).toBe('/drive?folder=f-ui&file=deploy');
      expect(document.querySelector('.files-pane'), 'no column beside the list').toBeNull();
      expect(button('Download', card()!)).toBeTruthy();
      // Read neither when shown nor ahead, from the file next to it.
      await key(document.body, 'ArrowRight');
      expect(caption()).toContain('home.png');
      expect(reads()).not.toContain('/api/drive/entries/deploy/content');
      await key(document.body, 'ArrowLeft');
      await click(button('Share link…', card()!));
      await until(() => expect(viewer()).toBeNull());
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('deploy-checklist.docx');
    });

    it('picks a file or a folder with Ctrl without opening anything', async () => {
      await visit('/drive?folder=f-ui');
      for (const name of ['deploy-checklist.docx', 'screens']) {
        await act(async () => {
          row(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        });
        await settle();
        expect(row(name).classList.contains('selected')).toBe(true);
        expect(viewer()).toBeNull();
        expect(document.querySelector('.files-pane')).toBeNull();
        expect(location).toBe('/drive?folder=f-ui');
        await act(async () => {
          row(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        });
      }
    });

    it('shows the file’s details in a card over it, kept open while paging, and Esc closes the card before the viewer', async () => {
      await visit('/drive?folder=f-ui');
      await menu('sign-in-v3.png', 'Open');
      await until(() => expect(caption()).toContain('sign-in-v3.png'));
      expect(location).toBe('/drive?folder=f-ui&file=sign-in');
      const details = () => viewer()!.querySelector('[aria-label="Details"]')!;
      expect(details().getAttribute('aria-pressed')).toBe('false');
      await click(details());
      expect(details().getAttribute('aria-pressed')).toBe('true');
      const panel = () => viewer()!.querySelector('.orbit-image-preview-aside .files-pane.in-viewer');
      expect(panel()?.closest('.orbit-image-preview-footer'), 'the card stands on the bar, not in a column').toBeTruthy();
      await until(() => expect(panel()?.querySelector('.files-pane-path')?.textContent).toBe('/Drive/Orbit UI migration/sign-in-v3.png'));
      // Download and Share link… are the pill's, not the panel's.
      expect(button('Download', panel()!)).toBeUndefined();
      await key(document.body, 'ArrowLeft');
      await until(() => expect(panel()?.querySelector('.files-pane-path')?.textContent).toBe('/Drive/Orbit UI migration/migration-notes.md'));
      await key(document.body, 'Escape');
      await until(() => expect(panel()).toBeNull());
      expect(viewer()).not.toBeNull();

      await click(viewer()!.querySelector('[aria-label="Share link…"]')!);
      await until(() => expect(viewer()).toBeNull());
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('migration-notes.md');
    });

    it('plays a video from a play URL, says when the browser can’t, and Space plays and pauses (board drive-video-player 01)', async () => {
      entries.push(
        { id: 'ep1', parentId: 'f-data', kind: 'FILE', name: 'Episode 01.mkv', sizeBytes: 842_000_000, bytes: 'mkv' },
        { id: 'ep2', parentId: 'f-data', kind: 'FILE', name: 'Episode 02.mp4', sizeBytes: 48_000_000, bytes: 'mp4' },
      );
      let paused = true;
      const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => { paused = false; });
      const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => { paused = true; });
      const isPaused = vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => paused);
      try {
        await visit('/drive?folder=f-data');
        await click(row('Episode 02.mp4'));
        const player = () => viewer()?.querySelector<HTMLVideoElement>('video.files-video');
        await until(() => expect(player()?.getAttribute('src')).toBe('/api/drive/dl/token-for-ep2'));
        expect(calls.find((c) => c.path === '/drive/entries/ep2/download-link')?.body).toEqual({ play: true });
        // Streamed by the browser from the URL: the page reads none of its bytes.
        expect(reads()).not.toContain('/api/drive/entries/ep2/content');
        expect(player()!.hasAttribute('controls')).toBe(true);
        expect(player()!.getAttribute('preload')).toBe('metadata');
        // Space plays and pauses, though focus starts on the close button.
        await key(viewer()!.querySelector('[aria-label="Close"]')!, ' ');
        expect(play).toHaveBeenCalledTimes(1);
        await key(viewer()!.querySelector('[aria-label="Close"]')!, ' ');
        expect(pause).toHaveBeenCalledTimes(1);
        expect(viewer()).not.toBeNull();

        // One the browser can't decode says so, with Download.
        await key(document.body, 'ArrowLeft');
        await until(() => expect(player()?.getAttribute('src')).toBe('/api/drive/dl/token-for-ep1'));
        Object.defineProperty(player()!, 'error', { value: { code: 4 }, configurable: true });
        await act(async () => player()!.dispatchEvent(new Event('error')));
        const card = viewer()!.querySelector('.files-video-card')!;
        expect(card.querySelector('h3')?.textContent).toBe("This browser can't play this video");
        expect(button('Download (842 MB)', card)).toBeTruthy();
        expect(player()).toBeNull();
      } finally {
        play.mockRestore();
        pause.mockRestore();
        isPaused.mockRestore();
      }
    });

    it('clears the file from the address on close so refreshing after closing a video does not reopen the player', async () => {
      entries.push(
        { id: 'ep2', parentId: 'f-data', kind: 'FILE', name: 'Episode 02.mp4', sizeBytes: 48_000_000, bytes: 'mp4' },
      );
      await visit('/drive?folder=f-data');
      await click(row('Episode 02.mp4'));
      await until(() => expect(viewer()?.querySelector('video.files-video')).toBeTruthy());
      expect(location).toBe('/drive?folder=f-data&file=ep2');

      await click(viewer()!.querySelector('[aria-label="Close"]')!);
      await until(() => expect(viewer()).toBeNull());
      expect(location).toBe('/drive?folder=f-data');
      expect(row('Episode 02.mp4').classList.contains('selected')).toBe(true);

      // Refreshing at the current address keeps the player closed.
      await visit(location);
      await until(() => expect(row('Episode 02.mp4')).toBeTruthy());
      expect(viewer()).toBeNull();

      // Opening directly from a link and closing also stays closed after refresh.
      await visit('/drive?folder=f-data&file=ep2');
      await until(() => expect(viewer()?.querySelector('video.files-video')).toBeTruthy());
      await click(viewer()!.querySelector('[aria-label="Close"]')!);
      await until(() => expect(viewer()).toBeNull());
      expect(location).toBe('/drive?folder=f-data');
      await visit(location);
      await until(() => expect(row('Episode 02.mp4')).toBeTruthy());
      expect(viewer()).toBeNull();

      // Ctrl-clicking a video picks it without putting it in the address; Space still opens it.
      await act(async () => {
        row('Episode 02.mp4').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      });
      await settle();
      expect(viewer()).toBeNull();
      expect(location).toBe('/drive?folder=f-data');
      expect(row('Episode 02.mp4').classList.contains('selected')).toBe(true);
      await key(document.body, ' ');
      await until(() => expect(viewer()?.querySelector('video.files-video')).toBeTruthy());
      expect(location).toBe('/drive?folder=f-data&file=ep2');
    });

    it('shows code coloured as written, plain text with the note for a long one, a page in a frame that runs nothing, and a PDF in a frame of its own', async () => {
      const made: Blob[] = [];
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => `blob:file-${made.push(b)}`, revokeObjectURL: () => {} }));
      entries.push(
        { id: 'cfg', parentId: 'f-data', kind: 'FILE', name: 'run.json', sizeBytes: 20, bytes: '{ "ok": true }\n<b>x</b>' },
        { id: 'log', parentId: 'f-data', kind: 'FILE', name: 'runner.log', sizeBytes: 6_400_000, bytes: 'heartbeat ok' },
        { id: 'page', parentId: 'f-data', kind: 'FILE', name: 'report.html', sizeBytes: 60, bytes: '<h1>Week 47</h1><script>parent.x=1</script>' },
        { id: 'pdf', parentId: 'f-data', kind: 'FILE', name: 'review.pdf', sizeBytes: 1_800, bytes: '%PDF-1.4' },
        { id: 'scan', parentId: 'f-data', kind: 'FILE', name: 'scan.pdf', sizeBytes: 48_000_000, bytes: '%PDF-1.4' },
        { id: 'zip', parentId: 'f-data', kind: 'FILE', name: 'eval.zip', sizeBytes: 10, bytes: 'PK' },
      );
      const source = () => viewer()?.querySelector('.files-doc-source');
      await visit('/drive?folder=f-data&file=cfg');
      // Coloured by its type, and still text, not markup: the angle brackets stay as written.
      await until(() => expect(source()?.textContent).toBe('{ "ok": true }\n<b>x</b>'));
      expect(source()!.querySelector('.hljs-attr')?.textContent).toBe('"ok"');
      expect(source()!.querySelector('b')).toBeNull();
      expect(viewer()!.querySelector('.files-doc-lines')?.textContent).toBe('1\n2');
      expect(viewer()!.querySelector('.files-doc-note')).toBeNull();

      await key(document.body, 'ArrowRight');
      await until(() => expect(source()?.textContent).toBe('heartbeat ok'));
      // A log is plain text: nothing coloured.
      expect(source()!.querySelector('.hljs')).toBeNull();
      expect(viewer()!.querySelector('.files-doc-note')?.textContent).toBe(
        'Showing the first 1 MB of 6.4 MB. Download it to read all of it.',
      );
      const logReads = vi.mocked(authedFetch).mock.calls.filter(([input]) => String(input) === '/api/drive/entries/log/content');
      expect((logReads[0][1] as RequestInit).headers).toEqual({ range: 'bytes=0-1048575' });

      await key(document.body, 'ArrowRight');
      await until(() => expect(viewer()!.querySelector('.files-doc-message')?.textContent).toBe('Too large to preview (48 MB). Download it to open.'));
      expect(reads()).not.toContain('/api/drive/entries/scan/content');

      await key(document.body, 'ArrowLeft');
      await key(document.body, 'ArrowLeft');
      await key(document.body, 'ArrowLeft');
      await until(() => expect(viewer()!.querySelector('iframe.files-doc-pdf')?.getAttribute('src')).toMatch(/^blob:file-\d+#navpanes=0$/));
      const pdfSrc = viewer()!.querySelector('iframe.files-doc-pdf')!.getAttribute('src')!;
      const pdf = made[Number(pdfSrc.slice('blob:file-'.length, pdfSrc.indexOf('#'))) - 1];
      expect(pdf.type).toBe('application/pdf');
      // Paging away and back keeps the cached PDF blob URL without re-fetching it.
      const pdfReadsBefore = reads().filter((u) => u === '/api/drive/entries/pdf/content').length;
      await key(document.body, 'ArrowRight');
      await key(document.body, 'ArrowLeft');
      await until(() => expect(viewer()!.querySelector('iframe.files-doc-pdf')?.getAttribute('src')).toBe(pdfSrc));
      expect(reads().filter((u) => u === '/api/drive/entries/pdf/content').length).toBe(pdfReadsBefore);

      await key(document.body, 'ArrowLeft');
      await until(() => expect(viewer()!.querySelector('.files-doc-html iframe')).toBeTruthy());
      const page = viewer()!.querySelector<HTMLIFrameElement>('.files-doc-html iframe')!;
      // Every sandbox permission off: no script, no origin, no form, no navigation.
      expect(page.getAttribute('sandbox')).toBe('');
      expect(page.getAttribute('srcdoc')).toBe('<h1>Week 47</h1><script>parent.x=1</script>');
      expect(page.getAttribute('src')).toBeNull();

      await click(viewer()!.querySelector('[aria-label="Close"]')!);
      await until(() => expect(viewer()).toBeNull());
      await click(row('eval.zip'));
      await until(() => expect(viewer()?.querySelector('.files-no-preview h3')?.textContent).toBe('eval.zip'));
    });
  });
});

describe('the header', () => {
  // Project acceptance: these controls in this order, and none of what they replaced.
  it('holds Search Drive, New folder, Upload and a primary Agents; no Settings gear, no Trash', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('sign-in-v3.png')).toBeTruthy());
    const controls = [
      ...document.querySelectorAll<HTMLElement>('.files-head-actions input:not([type="file"]), .files-head-actions button'),
    ];
    const names = controls.map((c) => c.getAttribute('aria-label') ?? c.textContent!.trim());
    expect(names).toEqual(['Search Drive', 'New folder', 'Upload', 'Agents']);
    const [search, , , agents] = controls;
    expect(search.getAttribute('placeholder')).toBe('Search Drive');
    expect(controls.filter((c) => c.classList.contains('orbit-button-primary'))).toEqual([agents]);

    // Storage is Settings' (docs/mocks/drive-settings-to-settings), and so is Trash: opened from Settings → Storage.
    expect(document.querySelector('[aria-label="Settings"], .anticon-setting')).toBeNull();
    expect([...document.querySelectorAll('button, a')].filter((el) => /^Trash\b/.test((el.textContent ?? el.getAttribute('aria-label') ?? '').trim()))).toEqual([]);
    expect(document.querySelector('[aria-label="Trash"]')).toBeNull();
    expect([...document.querySelectorAll('button, a')].filter((el) => /^Storage\b/.test((el.textContent ?? '').trim()))).toEqual([]);
    expect(document.querySelector('.files-crumbs')).toBeNull();
    expect(document.querySelector('.files-tray')).toBeNull();
    expect(document.querySelector('.wk-chat-fab')).toBeNull();
  });
});

describe('upload', () => {
  it('sends a picked file in chunks, each named by its sha256, then completes it into the open folder', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('sign-in-v3.png')).toBeTruthy());
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Files to upload"]')!;
    await pick(input, [new File(['hello world'], 'labels.csv', { lastModified: 1 })]);
    await until(() => expect(calls.some((c) => c.path === '/drive/uploads/upload-1/complete')).toBe(true));
    expect(calls.find((c) => c.path === '/drive/uploads')!.body).toEqual({ parentId: 'f-ui', name: 'labels.csv', size: 11 });
    // Chunks of the size the open answered (4 bytes here), every one with its digest.
    expect(chunks.map((c) => c.body)).toEqual(['hell', 'o wo', 'rld']);
    expect(chunks.map((c) => c.sha256)).toEqual(['hell', 'o wo', 'rld'].map(sha));
    expect(document.querySelector('.files-tray')).toBeNull();
    await until(() => expect(row('labels.csv')).toBeTruthy());
  });

  it('goes on from a reload when the same file is chosen again on the row: only the chunks the server lacks are sent', async () => {
    uploadStatus['upload-7'] = { chunks: [{ idx: 0, sha256: sha('hell'), sizeBytes: 4 }] };
    localStorage.setItem(
      'orbit:drive-uploads',
      JSON.stringify([
        { key: 'k1', name: 'eval.zip', size: 11, lastModified: 5, parentId: 'f-data', parentName: 'Datasets', relativePath: null, dropKey: null, uploadId: 'upload-7' },
      ]),
    );
    resetDriveUploadsForTest();
    await visit('/drive?folder=f-data');
    await until(() => expect(document.querySelector('tr.pending')?.textContent).toContain('Stopped'));
    expect(document.querySelector('.files-tray')).toBeNull();
    const pending = document.querySelector<HTMLElement>('tr.pending')!;
    expect(button('Choose file again', pending)).toBeTruthy();
    expect(button('Cancel', pending)).toBeTruthy();
    const again = pending.querySelector<HTMLInputElement>('input[aria-label="Pick eval.zip again"]')!;
    await pick(again, [new File(['hello world'], 'eval.zip', { lastModified: 5 })]);
    await until(() => expect(calls.some((c) => c.path === '/drive/uploads/upload-7/complete')).toBe(true));
    // Nothing opened anew; chunk 0 was there already.
    expect(calls.filter((c) => c.path === '/drive/uploads' && c.method === 'POST')).toEqual([]);
    expect(chunks.map((c) => c.path)).toEqual(['/api/drive/uploads/upload-7/chunks/1', '/api/drive/uploads/upload-7/chunks/2']);
  });

  it('pauses on a lost connection, saying so on its row, and goes on from there on Resume', async () => {
    let fail = true;
    const served = vi.mocked(authedFetch).getMockImplementation()!;
    vi.mocked(authedFetch).mockImplementation((async (input: string, init: RequestInit) => {
      if (fail && input.includes('/chunks/1')) throw new TypeError('Failed to fetch');
      return served(input, init);
    }) as never);
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout'] });
    try {
      await visit('/drive?folder=f-ui');
      await until(() => expect(row('sign-in-v3.png')).toBeTruthy());
      await pick(document.querySelector<HTMLInputElement>('input[aria-label="Files to upload"]')!, [new File(['hello world'], 'big.bin')]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      await until(() => expect(document.querySelector('tr.pending')?.textContent).toContain('Connection lost'));
      expect(document.querySelector('.files-tray')).toBeNull();
      fail = false;
      await click(button('Resume', document.querySelector('tr.pending')!));
      await until(() => expect(calls.some((c) => c.path === '/drive/uploads/upload-1/complete')).toBe(true));
      expect(chunks.map((c) => c.body)).toEqual(['hell', 'o wo', 'rld']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops on a full Drive at once, saying so, and does not try again as it would a lost connection', async () => {
    const GIB = 1024 ** 3;
    const served = vi.mocked(authedFetch).getMockImplementation()!;
    let refused = 0;
    vi.mocked(authedFetch).mockImplementation((async (input: string, init: RequestInit) => {
      if (input.includes('/chunks/1')) {
        refused += 1;
        return new Response(
          JSON.stringify({ code: 'DRIVE_STORAGE_FULL', message: 'Drive is full', usedBytes: Math.round(52.1 * GIB), quotaBytes: 50 * GIB }),
          { status: 507, headers: { 'content-type': 'application/json' } },
        );
      }
      return served(input, init);
    }) as never);
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('sign-in-v3.png')).toBeTruthy());
    await pick(document.querySelector<HTMLInputElement>('input[aria-label="Files to upload"]')!, [new File(['hello world'], 'dataset.tar')]);
    await until(() =>
      expect(document.querySelector('tr.pending')?.textContent).toContain(
        'Drive is full: 52.1 GiB of 50 GiB in use, so “dataset.tar” (11 B) was not uploaded. Empty Trash or delete files to make room, or ask your administrator for a larger quota.',
      ));
    expect(document.querySelector('tr.pending')?.textContent).not.toContain('Connection lost');
    expect(refused, 'asked once, not again').toBe(1);
    expect(calls.some((c) => c.path === '/drive/uploads/upload-1/complete')).toBe(false);
  });

  it('cancels a paused upload from its row', async () => {
    localStorage.setItem(
      'orbit:drive-uploads',
      JSON.stringify([
        { key: 'k2', name: 'old.zip', size: 11, lastModified: 5, parentId: 'f-ui', parentName: 'UI', relativePath: null, dropKey: null, uploadId: null },
      ]),
    );
    resetDriveUploadsForTest();
    await visit('/drive?folder=f-ui');
    await until(() => expect(document.querySelector('tr.pending')).toBeTruthy());
    await click(button('Cancel', document.querySelector('tr.pending')!));
    expect(document.querySelector('tr.pending')).toBeNull();
  });

  it('drops a folder as one drop: its files keep their paths and share the top folder the first one made', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('sign-in-v3.png')).toBeTruthy());
    const file = (name: string, text: string) => ({
      isFile: true, isDirectory: false, name, file: (done: (f: File) => void) => done(new File([text], name)),
    });
    const dir = (name: string, children: unknown[]) => {
      let read = false;
      return {
        isFile: false,
        isDirectory: true,
        name,
        createReader: () => ({ readEntries: (done: (e: unknown[]) => void) => { done(read ? [] : children); read = true; } }),
      };
    };
    const survey = dir('survey-2026', [file('a.csv', 'aa'), dir('raw', [file('b.csv', 'bb')])]);
    const dataTransfer = { types: ['Files'], items: [{ kind: 'file', webkitGetAsEntry: () => survey }], files: [] };
    const zone = document.querySelector('.files-list-wrap')!;
    await act(async () => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      zone.dispatchEvent(event);
    });
    await until(() => expect(calls.filter((c) => c.path === '/drive/uploads' && c.method === 'POST')).toHaveLength(2));
    const opens = calls.filter((c) => c.path === '/drive/uploads' && c.method === 'POST').map((c) => c.body);
    expect(opens[0]).toEqual({ parentId: 'f-ui', name: 'a.csv', size: 2, relativePath: 'survey-2026/a.csv' });
    expect(opens[1]).toEqual({ parentId: 'f-ui', name: 'b.csv', size: 2, relativePath: 'survey-2026/raw/b.csv', dropRootId: 'droproot-1' });
  });
});

describe('download', () => {
  it('navigates to a minted URL for the browser to stream, rather than reading the file into the page', async () => {
    const opened: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      opened.push(this.getAttribute('href') ?? '');
    });
    try {
      await visit('/drive?folder=f-ui&file=deploy');
      await until(() => expect(document.querySelector('.files-no-preview')).toBeTruthy());
      await click_(button('Download', document.querySelector('.files-no-preview')!));
      await until(() => expect(opened).toEqual(['/api/drive/dl/token-for-deploy']));
      expect(calls.find((c) => c.path === '/drive/entries/deploy/download-link')).toEqual({
        method: 'POST', path: '/drive/entries/deploy/download-link', body: {},
      });
      // No byte of it went through the page.
      const reads = vi.mocked(authedFetch).mock.calls.filter(([input]) => String(input).includes('/entries/deploy/content'));
      expect(reads).toEqual([]);
    } finally {
      click.mockRestore();
    }
  });

  it('downloads a file directly from its inline row button without opening the viewer, and guards double-clicks while minting', async () => {
    const opened: string[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      opened.push(this.getAttribute('href') ?? '');
    });
    let releaseLink!: (value: { path: string; expiresAt: string }) => void;
    const prevApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (path: string, options?: { method?: string; body?: unknown }) => {
      if (options?.method === 'POST' && path === '/drive/entries/notes/download-link') {
        calls.push({ method: 'POST', path, body: options.body });
        return new Promise((resolve) => {
          releaseLink = resolve;
        });
      }
      return prevApi(path, options as never);
    }) as never);
    try {
      await visit('/drive?folder=f-ui');
      await until(() => expect(row('migration-notes.md')).toBeTruthy());
      // Folders have no inline download button; files do.
      expect(row('screens').querySelector('button[aria-label^="Download "]')).toBeNull();
      const dl = row('migration-notes.md').querySelector<HTMLButtonElement>('button[aria-label="Download migration-notes.md"]')!;
      expect(dl).toBeTruthy();

      await act(async () => {
        dl.click();
        dl.click();
      });
      // Clicking the inline button does not open the file viewer, and marks the button busy while minting.
      expect(document.querySelector('.orbit-image-preview')).toBeNull();
      expect(dl.disabled).toBe(true);
      expect(dl.getAttribute('aria-busy')).toBe('true');
      expect(calls.filter((c) => c.path === '/drive/entries/notes/download-link')).toHaveLength(1);

      await act(async () => {
        releaseLink({ path: '/api/drive/dl/token-for-notes', expiresAt: AT });
      });
      await until(() => expect(opened).toEqual(['/api/drive/dl/token-for-notes']));
      await until(() => expect(dl.disabled).toBe(false));
    } finally {
      clickSpy.mockRestore();
    }
  });

  it('opens the row context menu on right-click and downloads from it', async () => {
    const opened: string[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      opened.push(this.getAttribute('href') ?? '');
    });
    try {
      await visit('/drive?folder=f-ui');
      await until(() => expect(row('deploy-checklist.docx')).toBeTruthy());
      await act(async () => {
        row('deploy-checklist.docx').dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 240, clientY: 180 }),
        );
      });
      let downloadItem: HTMLElement | undefined;
      await until(() => {
        downloadItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (el) => el.textContent?.trim() === 'Download',
        );
        if (!downloadItem) throw new Error('no context menu');
      });
      await click(downloadItem!);
      await until(() => expect(opened).toEqual(['/api/drive/dl/token-for-deploy']));
    } finally {
      clickSpy.mockRestore();
    }
  });

  it('shows the selection bar for multi-select, downloads all selected files, and clears on Escape', async () => {
    const opened: string[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      opened.push(this.getAttribute('href') ?? '');
    });
    try {
      await visit('/drive?folder=f-ui');
      await until(() => expect(row('migration-notes.md')).toBeTruthy());
      for (const name of ['deploy-checklist.docx', 'migration-notes.md', 'screens']) {
        await act(async () => {
          row(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        });
      }
      const bar = document.querySelector<HTMLElement>('.files-selection-bar')!;
      expect(bar).toBeTruthy();
      expect(bar.textContent).toContain('3 selected');
      expect(bar.textContent).toContain('25 KB');
      const dlAll = button('Download (2)', bar)!;
      expect(dlAll).toBeTruthy();
      await click(dlAll);
      await until(() => expect(opened).toEqual(['/api/drive/dl/token-for-deploy', '/api/drive/dl/token-for-notes']));

      // Right-clicking one of the selected rows keeps the multi-selection and shows the batch menu.
      await act(async () => {
        row('migration-notes.md').dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 160 }),
        );
      });
      await until(() => {
        const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((el) => el.textContent?.trim());
        expect(labels).toEqual(['Download 2 files', 'Move 3 items to…', 'Move 3 items to Trash']);
      });

      // Close menu, then Escape clears the multi-selection bar.
      await key(document.activeElement as HTMLElement, 'Escape');
      await until(() => expect(document.querySelector('[role="menuitem"]')).toBeNull());
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await until(() => expect(document.querySelector('.files-selection-bar')).toBeNull());
    } finally {
      clickSpy.mockRestore();
    }
  });

  it('moves and trashes multiple selected rows from the selection bar with Undo', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    for (const name of ['deploy-checklist.docx', 'migration-notes.md']) {
      await act(async () => {
        row(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      });
    }
    const bar = document.querySelector<HTMLElement>('.files-selection-bar')!;
    await click(button('Move to…', bar)!);
    await until(() => expect(document.querySelector('.files-move-dialog')).toBeTruthy());
    expect(document.querySelector('.files-move-dialog')!.textContent).toContain('Move 2 items');
    const pickerRow = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('.files-picker-row')].find((r) => r.textContent?.includes(name))!;
    await until(() => expect(pickerRow('Datasets')).toBeTruthy());
    await click(pickerRow('Datasets'));
    await click(button('Move to Datasets'));
    await until(() =>
      expect(calls.filter((c) => c.method === 'PATCH')).toEqual([
        { method: 'PATCH', path: '/drive/entries/deploy', body: { parentId: 'f-data' } },
        { method: 'PATCH', path: '/drive/entries/notes', body: { parentId: 'f-data' } },
      ]),
    );
    await until(() => expect(document.querySelector('.files-selection-bar')).toBeNull());

    // Batch Move to Trash from the selection bar.
    await visit('/drive?folder=f-data');
    await until(() => expect(row('deploy-checklist.docx')).toBeTruthy());
    for (const name of ['deploy-checklist.docx', 'migration-notes.md']) {
      await act(async () => {
        row(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      });
    }
    await click(button('Move to Trash', document.querySelector<HTMLElement>('.files-selection-bar')!)!);
    await until(() =>
      expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([
        '/drive/entries/deploy',
        '/drive/entries/notes',
      ]),
    );
    await until(() => expect(document.body.textContent).toContain('Moved 2 items to Trash'));
    await click(document.querySelector('button[aria-label="Undo moving 2 items to Trash"]')!);
    await until(() =>
      expect(calls.filter((c) => c.method === 'POST' && c.path === '/drive/trash/groups/group-1/restore')).toHaveLength(2),
    );
  });

  it('supports inline download and right-click menu on Search Drive result rows without leaving search', async () => {
    const opened: string[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      opened.push(this.getAttribute('href') ?? '');
    });
    try {
      await visit('/drive');
      await until(() => expect(row('Orbit UI migration')).toBeTruthy());
      const searchBox = document.querySelector<HTMLInputElement>('input[aria-label="Search Drive"]')!;
      await type(searchBox, 'notes');
      await act(async () => {
        await new Promise((r) => setTimeout(r, 400));
      });
      await settle();
      await until(() => expect(row('migration-notes.md')).toBeTruthy());

      const dl = row('migration-notes.md').querySelector<HTMLButtonElement>('button[aria-label="Download migration-notes.md"]')!;
      expect(dl).toBeTruthy();
      await click(dl);
      await until(() => expect(opened).toEqual(['/api/drive/dl/token-for-notes']));
      // Still on the search results view.
      expect(searchBox.value).toBe('notes');

      await act(async () => {
        row('migration-notes.md').dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 150 }),
        );
      });
      await until(() => {
        const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((el) => el.textContent?.trim());
        expect(labels).toEqual(['Open', 'Download', 'Share link…', 'Move to…', 'Move to Trash']);
      });
    } finally {
      clickSpy.mockRestore();
    }
  });
});

describe('rename and move', () => {
  it('renames in the row: Enter sends the new name', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    await menu('migration-notes.md', 'Rename');
    const input = document.querySelector<HTMLInputElement>('input[aria-label="New name for migration-notes.md"]')!;
    expect(input.value).toBe('migration-notes.md');
    // The menu closing hands focus to the field, not back to its ⋯: typing goes into the name.
    await until(() => expect(document.activeElement).toBe(input));
    await type(input, 'brief-v2.md');
    await key(input, 'Enter');
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ method: 'PATCH', path: '/drive/entries/notes', body: { name: 'brief-v2.md' } });
    await until(() => expect(row('brief-v2.md')).toBeTruthy());
  });

  it('Escape leaves the name as it was', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    await menu('migration-notes.md', 'Rename');
    const input = document.querySelector<HTMLInputElement>('input[aria-label="New name for migration-notes.md"]')!;
    await type(input, 'other.md');
    await key(input, 'Escape');
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('moves into a folder picked in Move to…, its own folder greyed', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    await menu('migration-notes.md', 'Move to…');
    await until(() => expect(document.querySelector('.files-move-dialog .files-picker-row')).toBeTruthy());
    const pickerRow = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('.files-picker-row')].find((r) => r.textContent?.includes(name))!;
    await until(() => expect(pickerRow('Datasets')).toBeTruthy());
    expect(pickerRow('Orbit UI migration').getAttribute('aria-disabled')).toBe('true');
    expect(pickerRow('Orbit UI migration').textContent).toContain('(here now)');
    await click(pickerRow('Datasets'));
    await click(button('Move to Datasets'));
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ method: 'PATCH', path: '/drive/entries/notes', body: { parentId: 'f-data' } });
  });

  it('drags a row onto a folder in the tree to move it', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    expect(row('migration-notes.md').getAttribute('draggable')).toBe('true');
    await dragRows('migration-notes.md', 'Datasets');
    await until(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toEqual({
        method: 'PATCH', path: '/drive/entries/notes', body: { parentId: 'f-data' },
      }),
    );
    expect(entries.find((e) => e.id === 'notes')!.parentId).toBe('f-data');
    await until(() => expect(document.body.textContent).toContain('Moved to Datasets'));
  });

  it('drags the picked rows together: one drop moves all of them', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    for (const name of ['migration-notes.md', 'deploy-checklist.docx']) {
      await act(async () => {
        row(name).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      });
    }
    const transfer = await dragRows('migration-notes.md', 'Datasets');
    expect(transfer.setDragImage.mock.calls[0]![0].textContent).toBe('2 items');
    await until(() =>
      expect(calls.filter((c) => c.method === 'PATCH')).toEqual([
        { method: 'PATCH', path: '/drive/entries/notes', body: { parentId: 'f-data' } },
        { method: 'PATCH', path: '/drive/entries/deploy', body: { parentId: 'f-data' } },
      ]),
    );
    await until(() => expect(document.body.textContent).toContain('Moved 2 items to Datasets'));
  });

  it('drags a folder from the tree into another folder', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(treeRow('screens')).toBeTruthy());
    expect(treeRow('screens').getAttribute('draggable')).toBe('true');
    await drag(treeRow('screens'), treeRow('Datasets'));
    await until(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toEqual({
        method: 'PATCH', path: '/drive/entries/f-screens', body: { parentId: 'f-data' },
      }),
    );
    expect(entries.find((e) => e.id === 'f-screens')!.parentId).toBe('f-data');
  });

  it('drags a folder from the list onto a folder in the tree', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('screens')).toBeTruthy());
    await drag(row('screens'), treeRow('Datasets'));
    await until(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toEqual({
        method: 'PATCH', path: '/drive/entries/f-screens', body: { parentId: 'f-data' },
      }),
    );
  });

  it('drags a tree folder the open folder does not list into another folder', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(treeRow('Datasets')).toBeTruthy());
    // Datasets is a folder of the root, not of the open folder, so only the tree knows it.
    await drag(treeRow('Datasets'), treeRow('screens'));
    await until(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toEqual({
        method: 'PATCH', path: '/drive/entries/f-data', body: { parentId: 'f-screens' },
      }),
    );
  });

  it('drops a row onto a folder row in the list', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    await drag(row('migration-notes.md'), row('screens'));
    await until(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toEqual({
        method: 'PATCH', path: '/drive/entries/notes', body: { parentId: 'f-screens' },
      }),
    );
  });

  it('shows a compact drag card and dims the row in place, as a session does', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    const transfer = await dragStart(row('migration-notes.md'));
    expect(transfer.setDragImage).toHaveBeenCalledTimes(1);
    expect(transfer.setDragImage.mock.calls[0]![0].textContent).toBe('migration-notes.md');
    await until(() => expect(row('migration-notes.md').className).toContain('dragging'));
  });
});

describe('Trash', () => {
  it('moves to Trash without asking, and Undo restores the group it went in', async () => {
    await visit('/drive?folder=f-ui');
    await until(() => expect(row('migration-notes.md')).toBeTruthy());
    await menu('migration-notes.md', 'Move to Trash');
    expect(calls.find((c) => c.method === 'DELETE')!.path).toBe('/drive/entries/notes');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await until(() => expect(document.body.textContent).toContain('Moved to Trash'));
    await click(document.querySelector('button[aria-label="Undo moving migration-notes.md to Trash"]')!);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/drive/trash/groups/group-1/restore')).toBe(true);
  });

  it('lists Trash one row per deletion under day headings; several items open under a chevron and restore one by one', async () => {
    const actor = { kind: 'AGENT', sessionId: null, runnerId: null };
    groups = [
      {
        id: 'g-del', kind: 'DELETE', folderId: 'f-ui', folderPath: '/Orbit UI migration', createdAt: AT, itemCount: 18,
        sizeBytes: 46_000_000, actor, items: [{ ...view({ id: 'old-screens', parentId: 'f-ui', kind: 'FOLDER', name: 'old-screens', sizeBytes: 0 }) }],
        version: null,
      },
      {
        id: 'g-ver', kind: 'VERSION', folderId: 'f-ui', folderPath: '/Orbit UI migration', createdAt: AT, itemCount: 1,
        sizeBytes: 1_100_000, actor,
        version: {
          id: 'ver-1', entryId: 'sign-in', sizeBytes: 1_100_000, chunkCount: 1, createdAt: AT, current: false,
          writer: { kind: 'OWNER', sessionId: null, runnerId: null }, replacedAt: AT, trashGroupId: 'g-ver',
          entry: view(entries.find((e) => e.id === 'sign-in')!),
        },
        items: [],
      },
      {
        id: 'g-data', kind: 'DELETE', folderId: 'f-data', folderPath: '/Datasets', createdAt: '2026-11-18T09:00:00.000Z', itemCount: 2,
        sizeBytes: 2_600_000_000, actor: { kind: 'OWNER', sessionId: null, runnerId: null },
        items: [
          view({ id: 'draft', parentId: 'f-data', kind: 'FILE', name: 'eval-runs-draft.zip', sizeBytes: 2_500_000_000 }),
          view({ id: 'labels-old', parentId: 'f-data', kind: 'FILE', name: 'labels-old.csv', sizeBytes: 80_000_000 }),
        ],
        version: null,
      },
    ];
    await visit('/drive/trash');
    await until(() => expect(document.querySelectorAll('.files-trash-list tbody')).toHaveLength(2));
    // Two days, the first holding the folder and the version, each one row.
    const days = [...document.querySelectorAll('.files-trash-day')].map((d) => d.textContent);
    expect(days[1]).toBe('Nov 18');
    expect(row('old-screens').textContent).toContain('17 items');
    expect(row('old-screens').textContent).toContain('Orbit UI migration');
    expect(row('old-screens').textContent).toContain('An agent on Orbit Cloud');
    expect(row('old-screens').textContent).toContain('46 MB');
    expect(row('sign-in-v3.png').textContent).toContain('Earlier version');
    // A deletion of several items is one row; its chevron lists them, each with its own Restore (rule 3).
    expect(row('eval-runs-draft.zip')).toBeNull();
    await click(document.querySelector('button[aria-label="Show the 2 items from Datasets"]')!);
    await click(row('eval-runs-draft.zip').querySelector('button[aria-label="Restore eval-runs-draft.zip"]')!);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/drive/trash/groups/g-data/items/draft/restore')).toBe(true);
    expect(calls.some((c) => c.path === '/drive/trash/groups/g-data/restore')).toBe(false);
    await click(row('2 items').querySelector('button[aria-label="Restore 2 items"]')!);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/drive/trash/groups/g-data/restore')).toBe(true);
  });

  it("asks how to restore an earlier version, and opens a row's facts in the pane", async () => {
    groups = [
      {
        id: 'g-ver', kind: 'VERSION', folderId: 'f-ui', folderPath: '/Orbit UI migration', createdAt: AT, itemCount: 1,
        sizeBytes: 1_100_000, actor: { kind: 'AGENT', sessionId: null, runnerId: null },
        version: {
          id: 'ver-1', entryId: 'sign-in', sizeBytes: 1_100_000, chunkCount: 1, createdAt: AT, current: false,
          writer: { kind: 'OWNER', sessionId: null, runnerId: null }, replacedAt: AT, trashGroupId: 'g-ver',
          entry: view(entries.find((e) => e.id === 'sign-in')!),
        },
        items: [],
      },
    ];
    await visit('/drive/trash');
    await until(() => expect(row('sign-in-v3.png')).toBeTruthy());
    // Restore does not overwrite on one click: it asks.
    await act(async () => row('sign-in-v3.png').querySelector<HTMLButtonElement>('button[aria-label="Restore sign-in-v3.png"]')!.click());
    let current: HTMLElement | undefined;
    await until(() => {
      current = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.trim() === 'Make it the current version');
      if (!current) throw new Error('no menu');
    });
    expect(calls.some((c) => c.path === '/drive/versions/ver-1/restore')).toBe(false);
    await click(current!);
    expect(calls.find((c) => c.path === '/drive/versions/ver-1/restore')!.body).toEqual({ as: 'CURRENT' });
    await until(() => expect(document.body.textContent).toContain('Restored as the current version'));
    await menu('sign-in-v3.png', 'Restore as a copy');
    expect(calls.filter((c) => c.path === '/drive/versions/ver-1/restore').map((c) => c.body)).toEqual([{ as: 'CURRENT' }, { as: 'COPY' }]);
    // A click on the row opens its facts: who wrote the version and who replaced it.
    await click(row('sign-in-v3.png'));
    const pane = document.querySelector<HTMLElement>('.files-trash-pane')!;
    expect(pane.textContent).toContain('Earlier version');
    expect(pane.textContent).toContain('Drive/Orbit UI migration');
    expect(pane.textContent).toContain('Written');
    expect(pane.textContent).toContain('Replaced');
    expect(button('Make it current', pane)).toBeTruthy();
    await click(document.querySelector('button[aria-label="Close details"]')!);
    expect(document.querySelector('.files-trash-pane')).toBeNull();
  });

  it('leads back to Settings → Storage, where it is opened from', async () => {
    await visit('/drive/trash');
    await until(() => expect(document.querySelector('a.files-title-parent')?.textContent).toBe('Storage'));
    await click(document.querySelector('a.files-title-parent')!);
    expect(location).toBe('/settings/storage');
  });

  it('asks before deleting for good, and says when that ends a share link', async () => {
    groups = [
      {
        id: 'g-data', kind: 'DELETE', folderId: 'f-data', folderPath: '/Datasets', createdAt: AT, itemCount: 1, sizeBytes: 80,
        actor: { kind: 'OWNER', sessionId: null, runnerId: null },
        items: [view({ id: 'shared-file', parentId: 'f-data', kind: 'FILE', name: 'labels-old.csv', sizeBytes: 80 })],
        version: null,
      },
    ];
    links = [{ id: 'link-9', token: 't', driveEntryId: 'shared-file', pinnedIsCurrent: true, state: 'PAUSED' }];
    entries.push({ id: 'shared-file', parentId: 'f-data', kind: 'FILE', name: 'labels-old.csv', sizeBytes: 80 });
    await visit('/drive/trash');
    await until(() => expect(row('labels-old.csv')).toBeTruthy());
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="More for labels-old.csv"]')!;
    await act(async () => trigger.click());
    let item: HTMLElement | undefined;
    await until(() => {
      item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('Delete for good'));
      if (!item) throw new Error('no menu');
    });
    await click(item!);
    await until(() => expect(document.body.textContent).toContain('Delete for good?'));
    expect(document.body.textContent).toContain('This ends a share link.');
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent?.trim() === 'Delete for good').at(-1)!;
    await click(confirm);
    await until(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/drive/trash/groups/g-data')).toBe(true));
  });
});

describe('the one-file share link', () => {
  it('warns, naming what the check found, and the owner can still share', async () => {
    shareCheck = { warnings: [{ kind: 'an AWS access key id', line: 14 }], checkedBytes: 26_214_400, partial: true };
    await visit('/drive?folder=f-ui&file=deploy');
    await until(() => expect(document.querySelector('.files-no-preview')).toBeTruthy());
    await click(button('Share link…', document.querySelector('.files-no-preview')!));
    await until(() => expect(document.querySelector('.files-share-warning')).toBeTruthy());
    const warning = document.querySelector('.files-share-warning')!.textContent!;
    expect(warning).toContain('This file looks like it holds secrets');
    expect(warning).toContain('An AWS access key id');
    expect(warning).toContain('line 14');
    expect(warning).toContain('Only the first 26 MB of this file was checked for secrets.');
    expect(warning).toContain('You can still share it.');
    // Nothing is made before the owner says so.
    expect(calls.some((c) => c.path === '/share-links' && c.method === 'POST')).toBe(false);
    await click(button('Share anyway'));
    expect(calls.find((c) => c.path === '/share-links' && c.method === 'POST')!.body).toEqual({ kind: 'DRIVE_FILE', driveEntryId: 'deploy' });
    await until(() =>
      expect(document.querySelector<HTMLInputElement>('input[aria-label="Share link"]')?.value).toBe(`${window.location.origin}/s/Gk2e8TqB`),
    );
  });

  it('makes the link at once when the check finds nothing', async () => {
    await visit('/drive?folder=f-ui&file=deploy');
    await until(() => expect(document.querySelector('.files-no-preview')).toBeTruthy());
    await click(button('Share link…', document.querySelector('.files-no-preview')!));
    await until(() => expect(document.querySelector<HTMLInputElement>('input[aria-label="Share link"]')).toBeTruthy());
    expect(document.querySelector('.files-share-warning')).toBeNull();
    expect(calls.filter((c) => c.path.endsWith('/share-check')).map((c) => c.path)).toEqual(['/drive/entries/deploy/share-check']);
  });

  it('offers Share this version when the link pins an earlier one, and moves it', async () => {
    links = [{ id: 'link-1', token: 'Gk2e8TqB', driveEntryId: 'deploy', pinnedIsCurrent: false, state: 'ACTIVE' }];
    await visit('/drive?folder=f-ui&file=deploy');
    await until(() => expect(document.querySelector('.files-no-preview')).toBeTruthy());
    await click(document.querySelector('.orbit-image-preview [aria-label="Details"]')!);
    await until(() => expect(document.querySelector('.files-pane-shared')?.textContent).toContain('An earlier version'));
    await click(button('Share this version'));
    await until(() => expect(calls.some((c) => c.path === '/share-links' && c.method === 'POST')).toBe(true));
    expect(calls.some((c) => c.path === '/drive/entries/deploy/share-check')).toBe(true);
  });
});
