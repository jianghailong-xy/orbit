// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchSessionArtifactObjectUrl } from '../api';
import { closeHtmlFile, openHtmlFile, registerHtmlFilePanel, type HtmlFileRequest } from '../lib/htmlFilePanel';
import { FIT_PAGE_WIDTH, HtmlFilePanel } from './HtmlFileView';
import { type RunEvent, Transcript } from './Transcript';

/**
 * An HTML file a reply linked opens in the right panel beside the conversation (docs/mocks/html-preview-panel,
 * owner 2026-11-29), not a dialog over it: the reply that explains the board stays readable, and can be answered.
 * Where no panel is drawn (a phone, the shared page) the chip keeps its dialog; Transcript.localArtifact.test
 * covers that.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  fetchSessionArtifactObjectUrl: vi.fn(),
}));

const SESSION = '01a0c992-61c0-727a-bbbb-d985dd45d0e0';
const PAGE = '<!doctype html><h1>Task link card</h1>';
const resolve = vi.mocked(fetchSessionArtifactObjectUrl);

let container: HTMLDivElement;
let root: Root;
let width = 720;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(PAGE)));
  URL.revokeObjectURL = vi.fn();
  width = 720;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 800);
  resolve.mockReset();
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
    const all = { file: file(), back: null, onClose: vi.fn(), expanded: false, onExpandedChange: vi.fn(), ...props };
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
    await renderPanel({ back: { label: 'Remove Waiting on you', onBack } });
    const back = container.querySelector<HTMLButtonElement>('.html-panel-back')!;
    expect(back.getAttribute('aria-label')).toBe('Back to Remove Waiting on you');
    await act(async () => back.click());
    expect(onBack).toHaveBeenCalledTimes(1);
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
});
