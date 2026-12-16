// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contentDispositionFileName, fetchAttachmentObjectUrl, fetchSessionArtifactObjectUrl } from '../api';
import { PDF_PREVIEW_BYTES, PICTURE_PREVIEW_BYTES, TEXT_PREVIEW_BYTES } from '../lib/drive';
import {
  closeHtmlFile,
  openHtmlFile,
  registerHtmlFilePanel,
  registerShellHtmlFilePanel,
  useHtmlFilePanelAvailable,
  useShellHtmlFilePanelActive,
  type HtmlFileRequest,
} from '../lib/htmlFilePanel';
import { saveUserFile } from '../lib/userFile';
import { FIT_PAGE_WIDTH, HtmlFilePanel, previewFileKind } from './HtmlFileView';
import { type RunEvent, Transcript } from './Transcript';

/**
 * An HTML file a reply linked opens in the right panel beside the conversation (docs/mocks/html-preview-panel,
 * owner 2026-11-29), not a dialog over it: the reply that explains the board stays readable, and can be answered.
 * Where no panel is drawn (a phone, the shared page) the chip keeps its dialog; Transcript.localArtifact.test
 * covers that.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  fetchAttachmentObjectUrl: vi.fn(),
  fetchSessionArtifactObjectUrl: vi.fn(),
}));
vi.mock('../lib/userFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/userFile')>()),
  saveUserFile: vi.fn(),
}));

const SESSION = '01a0c992-61c0-727a-bbbb-d985dd45d0e0';
const PAGE = '<!doctype html><h1>Task link card</h1>';
const resolve = vi.mocked(fetchSessionArtifactObjectUrl);
const resolveAttachment = vi.mocked(fetchAttachmentObjectUrl);
const saveFile = vi.mocked(saveUserFile);

let container: HTMLDivElement;
let root: Root;
let width = 720;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(PAGE)));
  URL.revokeObjectURL = vi.fn();
  URL.createObjectURL = vi.fn(() => 'blob:created');
  width = 720;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 800);
  resolve.mockReset();
  resolveAttachment.mockReset();
  saveFile.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  closeHtmlFile();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

describe('a chip beside a conversation', () => {
  it('opens the file in the right panel, marks its chip, and a second press closes it', async () => {
    const release = registerHtmlFilePanel();
    const opened: Array<HtmlFileRequest | null> = [];
    try {
      resolve.mockResolvedValue('blob:board');
      const event: RunEvent = { seq: 3, type: 'assistant', turnId: 't', ts: '2026-11-29T00:00:00.000Z',
        payload: { text: 'The HTML source is [board.html](docs/mocks/task-link-card/board.html).\n' } };
      await act(async () => {
        root.render(<MemoryRouter><Transcript events={[event]} artifactSessionId={SESSION} /></MemoryRouter>);
      });
      const chip = () => container.querySelector<HTMLButtonElement>('button.chat-file')!;
      expect(chip().getAttribute('aria-pressed')).toBe('false');

      const { useOpenHtmlFile } = await import('../lib/htmlFilePanel');
      function Probe() {
        opened.push(useOpenHtmlFile());
        return null;
      }
      const probeRoot = createRoot(document.createElement('div'));
      await act(async () => probeRoot.render(<Probe />));

      await act(async () => chip().click());
      const open = opened.at(-1)!;
      expect(open.key).toBe('artifact:docs/mocks/task-link-card/board.html');
      expect(open.name).toBe('board.html');
      expect(open.path).toBe('docs/mocks/task-link-card/board.html');
      expect(chip().getAttribute('aria-pressed')).toBe('true');
      expect(chip().classList.contains('is-open')).toBe(true);
      // The panel reads the file, not the chip: nothing is fetched, and no dialog opens.
      expect(resolve).not.toHaveBeenCalled();
      expect(document.querySelector('.chat-html-preview')).toBeNull();
      await expect(open.load()).resolves.toBe('blob:board');
      expect(resolve).toHaveBeenCalledWith(SESSION, 'docs/mocks/task-link-card/board.html');

      await act(async () => chip().click());
      expect(opened.at(-1)).toBeNull();
      expect(chip().getAttribute('aria-pressed')).toBe('false');
      act(() => probeRoot.unmount());
    } finally {
      act(() => release());
    }
  });

  it('closes whatever file was open when the panel goes', () => {
    const release = registerHtmlFilePanel();
    openHtmlFile({ key: 'attachment:a', name: 'a.html', path: null, load: async () => 'blob:a' });
    act(() => release());
    let seen: HtmlFileRequest | null | undefined;
    return import('../lib/htmlFilePanel').then(async ({ useOpenHtmlFile }) => {
      function Probe() {
        seen = useOpenHtmlFile();
        return null;
      }
      await act(async () => root.render(<Probe />));
      expect(seen).toBeNull();
    });
  });
});

describe('the panel', () => {
  const file = (over: Partial<HtmlFileRequest> = {}): HtmlFileRequest => ({
    key: 'artifact:docs/mocks/task-link-card/board.html',
    name: 'board.html',
    path: 'docs/mocks/task-link-card/board.html',
    load: async () => 'blob:board',
    ...over,
  });

  async function renderPanel(props: Partial<Parameters<typeof HtmlFilePanel>[0]> = {}) {
    const all = { file: file(), onClose: vi.fn(), expanded: false, onExpandedChange: vi.fn(), ...props };
    await act(async () => root.render(<HtmlFilePanel {...all} />));
    await settle();
    return all;
  }
  const frame = () => container.querySelector<HTMLIFrameElement>('iframe.html-panel-page');

  it('heads the page with its name and where it is, and draws it with its scripts in the frame page', async () => {
    await renderPanel();
    expect(container.querySelector('.session-folder-title')?.textContent).toBe('board.html');
    expect(container.querySelector('.session-folder-workspace')?.textContent).toBe('HTML · docs/mocks/task-link-card/board.html');
    expect(frame()?.getAttribute('src')).toBe('/html-frame.html');
    expect(frame()?.getAttribute('sandbox')).toBe('allow-scripts');
    const win = frame()!.contentWindow!;
    const send = vi.spyOn(win, 'postMessage').mockImplementation(() => undefined);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'orbit-html-preview-ready' }, source: win }));
    expect(send).toHaveBeenCalledWith({ type: 'orbit-html-preview', html: PAGE }, '*');
  });

  it('says which stylesheets a page links but was not attached with, and says nothing of a page that carries its own', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      '<!doctype html><head><link rel="stylesheet" href="board.css"><link rel="stylesheet" href="../kit/kit.css?v=2">' +
        '<link rel="stylesheet" href="https://cdn.example/x.css"><link rel="alternate stylesheet" href="dark.css"></head><h1>Board</h1>',
    )));
    await renderPanel();
    const note = container.querySelector('.file-preview-styles-note');
    expect(note?.textContent).toBe("This page may be missing styles: board.css and kit.css weren't attached with it.");
    expect(note?.nextElementSibling?.classList.contains('html-panel-body')).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html><style>h1{color:red}</style><h1>Board</h1>')));
    await renderPanel({ file: file({ key: 'attachment:standalone' }) });
    expect(container.querySelector('.file-preview-styles-note')).toBeNull();
  });

  it('names an attachment by where it came from', async () => {
    await renderPanel({ file: file({ key: 'attachment:x', path: null }) });
    expect(container.querySelector('.session-folder-workspace')?.textContent).toBe('HTML · Attached to this conversation');
  });

  it('fits a desktop-wide page to the panel, and 100% draws it at the panel\'s own width', async () => {
    await renderPanel();
    expect(frame()?.style.width).toBe(`${FIT_PAGE_WIDTH}px`);
    expect(frame()?.style.transform).toBe(`scale(${720 / FIT_PAGE_WIDTH})`);
    const actual = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) => el.textContent === '100%')!;
    await act(async () => actual.click());
    expect(frame()?.style.transform).toBe('');
    expect(frame()?.style.width).toBe('');
  });

  it('leads back to the project page it took the place of', async () => {
    const onBack = vi.fn();
    const { rightSlot } = await import('../lib/rightSlot');
    rightSlot.open({ id: 'project', backLabel: 'Remove Waiting on you', onEvict: vi.fn() }, 'replace');
    rightSlot.open({ id: 'html', onEvict: onBack }, 'push');
    await renderPanel();
    const back = container.querySelector<HTMLButtonElement>('.html-panel-back')!;
    expect(back.getAttribute('aria-label')).toBe('Back to Remove Waiting on you');
    await act(async () => back.click());
    expect(onBack).toHaveBeenCalledTimes(1);
    act(() => rightSlot.closeAll());
  });

  it('expands over the conversation, and closes', async () => {
    const props = await renderPanel();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Expand over the conversation"]')!.click());
    expect(props.onExpandedChange).toHaveBeenCalledWith(true);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('says it could not load the file, and Try again reads it again', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('artifact: 503')).mockResolvedValueOnce('blob:board');
    const onError = vi.fn();
    await renderPanel({ file: file({ load, onError }) });
    expect(container.querySelector('.html-panel-state')?.textContent).toContain("Couldn't load board.html.");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Download board.html"]')?.disabled).toBe(true);
    const retry = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
    await act(async () => retry.click());
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(frame()).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Download board.html"]')?.disabled).toBe(false);
  });

  it('previews code files with syntax highlighting, line numbers, no zoom bar, and working Download', async () => {
    const goSource = 'package main\n\nfunc main() {}\n';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(goSource)));
    await renderPanel({
      file: file({
        key: 'attachment:go-1',
        name: 'subagent_concurrency_test.go',
        path: null,
        load: async () => 'blob:go-1',
      }),
    });
    expect(container.querySelector('.session-folder-title')?.textContent).toBe('subagent_concurrency_test.go');
    expect(container.querySelector('.session-folder-workspace')?.textContent).toBe('Go · Attached to this conversation');
    expect(container.querySelector('.html-panel-zoom')).toBeNull();
    expect(container.querySelector('.html-panel-body')?.getAttribute('data-kind')).toBe('text');
    expect(container.querySelector('.file-preview-lines')?.textContent).toBe('1\n2\n3');
    expect(container.querySelector('.file-preview-source code.hljs')?.textContent).toBe(goSource);
    expect(container.querySelector('.file-preview-note')).toBeNull();

    const dl = container.querySelector<HTMLButtonElement>('[aria-label="Download subagent_concurrency_test.go"]')!;
    expect(dl.disabled).toBe(false);
    await act(async () => dl.click());
    expect(saveFile).toHaveBeenCalledWith('blob:created', 'subagent_concurrency_test.go');
  });

  it('previews plain text without syntax highlighting and truncates files larger than 1 MB', async () => {
    const huge = 'a'.repeat(TEXT_PREVIEW_BYTES + 2048);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(huge)));
    await renderPanel({
      file: file({
        key: 'artifact:build.log',
        name: 'build.log',
        path: 'build.log',
        load: async () => 'blob:log',
      }),
    });
    expect(container.querySelector('.session-folder-workspace')?.textContent).toBe('Log file · build.log');
    expect(container.querySelector('.file-preview-source code.hljs')).toBeNull();
    expect(container.querySelector('.file-preview-source')?.textContent?.length).toBe(TEXT_PREVIEW_BYTES);
    expect(container.querySelector('.file-preview-note')?.textContent).toContain('Showing the first 1 MB of');
  });

  it('renders Markdown files in the preview panel', async () => {
    const md = '# Release notes\n\n- Added preview\n';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(md)));
    await renderPanel({
      file: file({
        key: 'artifact:docs/README.md',
        name: 'README.md',
        path: 'docs/README.md',
        load: async () => 'blob:readme',
      }),
    });
    expect(container.querySelector('.session-folder-workspace')?.textContent).toBe('Markdown · docs/README.md');
    expect(container.querySelector('.html-panel-zoom')).toBeNull();
    expect(container.querySelector('.file-preview-markdown h1')?.textContent).toBe('Release notes');
    expect(container.querySelector('.file-preview-markdown li')?.textContent).toBe('Added preview');
  });

  it('previews PDFs in an iframe and guards oversized PDFs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['%PDF-1.7'], { type: 'application/octet-stream' }))));
    await renderPanel({
      file: file({
        key: 'attachment:pdf-1',
        name: 'spec.pdf',
        path: null,
        load: async () => 'blob:pdf-1',
      }),
    });
    expect(container.querySelector('.session-folder-workspace')?.textContent).toBe('PDF document · Attached to this conversation');
    expect(container.querySelector('.html-panel-zoom')).toBeNull();
    expect(frame()?.getAttribute('src')).toBe('blob:created');
    expect(frame()?.getAttribute('title')).toBe('spec.pdf');

    const oversized = { size: PDF_PREVIEW_BYTES + 1 } as Blob;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => oversized } as Response)));
    await renderPanel({
      file: file({
        key: 'attachment:pdf-big',
        name: 'huge.pdf',
        path: null,
        load: async () => 'blob:pdf-big',
      }),
    });
    expect(frame()).toBeNull();
    expect(container.querySelector('.html-panel-state')?.textContent).toContain('Too large to preview');
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Download huge.pdf"]')?.disabled).toBe(false);
  });

  it('previews raster images in the right panel and guards oversized images', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['png'], { type: 'image/png' }))));
    await renderPanel({
      file: file({
        key: 'attachment:img-1',
        name: 'Attached file',
        mime: 'image/png',
        path: null,
        load: async () => 'blob:img-1',
      }),
    });
    expect(container.querySelector('.session-folder-workspace')?.textContent).toBe('Image · Attached to this conversation');
    expect(container.querySelector('.html-panel-zoom')).toBeNull();
    expect(container.querySelector('.html-panel-body')?.getAttribute('data-kind')).toBe('image');
    const img = container.querySelector<HTMLImageElement>('img.file-preview-image');
    expect(img?.getAttribute('src')).toBe('blob:created');
    expect(img?.getAttribute('alt')).toBe('Attached file');

    const oversized = { size: PICTURE_PREVIEW_BYTES + 1, type: 'image/png' } as Blob;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => oversized } as Response)));
    await renderPanel({
      file: file({
        key: 'attachment:img-big',
        name: 'huge.png',
        mime: 'image/png',
        path: null,
        load: async () => 'blob:img-big',
      }),
    });
    expect(container.querySelector('img.file-preview-image')).toBeNull();
    expect(container.querySelector('.html-panel-state')?.textContent).toContain('Too large to preview');
  });
});

describe('non-HTML attachment chips', () => {
  it('opens a referenced Go attachment in the right panel instead of downloading', async () => {
    const release = registerHtmlFilePanel();
    const opened: Array<HtmlFileRequest | null> = [];
    try {
      const { useOpenHtmlFile } = await import('../lib/htmlFilePanel');
      function Probe() {
        opened.push(useOpenHtmlFile());
        return null;
      }
      const probeRoot = createRoot(document.createElement('div'));
      await act(async () => probeRoot.render(<Probe />));

      const event: RunEvent = {
        seq: 4,
        type: 'assistant',
        turnId: 't2',
        ts: '2026-12-09T00:00:00.000Z',
        payload: { text: 'Added tests in [subagent_concurrency_test.go](orbit-attachment:att-go "subagent_concurrency_test.go").' },
      };
      await act(async () => {
        root.render(<MemoryRouter><Transcript events={[event]} /></MemoryRouter>);
      });
      const chip = container.querySelector<HTMLButtonElement>('button.chat-file')!;
      expect(chip.getAttribute('aria-label')).toBe('Preview subagent_concurrency_test.go');
      await act(async () => chip.click());
      expect(opened.at(-1)?.key).toBe('attachment:att-go');
      expect(opened.at(-1)?.name).toBe('subagent_concurrency_test.go');
      expect(saveFile).not.toHaveBeenCalled();
      act(() => probeRoot.unmount());
    } finally {
      act(() => release());
    }
  });

  it('opens a referenced Go attachment in a dialog when no panel is registered', async () => {
    resolveAttachment.mockResolvedValue('blob:att-go');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('package runner\n')));
    const event: RunEvent = {
      seq: 5,
      type: 'assistant',
      turnId: 't3',
      ts: '2026-12-09T00:00:00.000Z',
      payload: { text: 'See [subagent_concurrency_test.go](orbit-attachment:att-go "subagent_concurrency_test.go").' },
    };
    await act(async () => {
      root.render(<MemoryRouter><Transcript events={[event]} /></MemoryRouter>);
    });
    const chip = container.querySelector<HTMLButtonElement>('button.chat-file')!;
    await act(async () => chip.click());
    await settle();
    expect(resolveAttachment).toHaveBeenCalledWith('att-go');
    expect(document.querySelector('.chat-file-preview-doc .file-preview-source')?.textContent).toBe('package runner\n');
    expect(saveFile).not.toHaveBeenCalled();
  });

  it('classifies previewable vs download-only files', () => {
    expect(previewFileKind('board.html')).toBe('html');
    expect(previewFileKind('README.md')).toBe('markdown');
    expect(previewFileKind('spec.pdf')).toBe('pdf');
    expect(previewFileKind('subagent_concurrency_test.go')).toBe('text');
    expect(previewFileKind('go.mod')).toBe('text');
    expect(previewFileKind('.gitignore')).toBe('text');
    expect(previewFileKind('Untitled file', 'text/plain')).toBe('text');
    expect(previewFileKind('board-1.png')).toBe('image');
    expect(previewFileKind('Attached file', 'image/png')).toBe('image');
    expect(previewFileKind('archive.zip')).toBeNull();
    expect(previewFileKind('diagram.svg', 'image/svg+xml')).toBeNull();
  });

  it('shell fallback panel is available on document pages and yields to page-owned panels', async () => {
    const snapshots: Array<{ available: boolean; shellActive: boolean }> = [];
    function Probe() {
      snapshots.push({
        available: useHtmlFilePanelAvailable(),
        shellActive: useShellHtmlFilePanelActive(),
      });
      return null;
    }
    await act(async () => root.render(<Probe />));
    expect(snapshots.at(-1)).toEqual({ available: false, shellActive: false });

    let releaseShell!: () => void;
    act(() => { releaseShell = registerShellHtmlFilePanel(); });
    expect(snapshots.at(-1)).toEqual({ available: true, shellActive: true });

    let releasePage!: () => void;
    act(() => { releasePage = registerHtmlFilePanel(); });
    expect(snapshots.at(-1)).toEqual({ available: true, shellActive: false });

    act(() => releasePage());
    expect(snapshots.at(-1)).toEqual({ available: true, shellActive: true });

    act(() => releaseShell());
    expect(snapshots.at(-1)).toEqual({ available: false, shellActive: false });
  });

  it('parses ASCII and UTF-8 Content-Disposition filenames', () => {
    expect(contentDispositionFileName('attachment; filename="board.html"')).toBe('board.html');
    expect(contentDispositionFileName(`attachment; filename="r_sum_.html"; filename*=UTF-8''r%C3%A9sum%C3%A9.html`)).toBe('résumé.html');
    expect(contentDispositionFileName('inline')).toBeNull();
    expect(contentDispositionFileName(null)).toBeNull();
  });
});
