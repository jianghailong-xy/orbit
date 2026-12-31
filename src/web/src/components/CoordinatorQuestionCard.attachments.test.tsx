// @vitest-environment jsdom
import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CoordinatorQuestionCard,
  linkQuestionFiles,
  questionAttachments,
  questionFilesLead,
  type ProjectOpenItemRow,
} from './CoordinatorQuestionCard';
import { fetchAttachment } from '../api';
import { AttachmentResolverContext } from '../lib/attachmentResolver';
import { closeHtmlFile, registerHtmlFilePanel, useOpenHtmlFile, type HtmlFileRequest } from '../lib/htmlFilePanel';
import { saveUserFile } from '../lib/userFile';

/**
 * The pictures a coordinator attaches to a question. `file_upload` answers an `orbit-attachment:`
 * link to put in a reply, and a question is often a choice between the mocks those links carry —
 * the ids alone say nothing to the person answering.
 */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
  fetchAttachment: vi.fn(),
}));
vi.mock('../lib/userFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/userFile')>()),
  saveUserFile: vi.fn(),
}));

const PROJECT_ID = '34ODoUKJGEsfbgcJDGS4q';
const ITEM_ID = '4BLRNxGq7TOI1lIiOh4g1j';
const NOW = Date.parse('2026-09-13T12:00:00.000Z');

const A = '354FYvqAYfCe18PmyjskL';
const B = '354FYxERKqRJdsLqG6U5c';

const ASKED = [
  'Which layout should the Plan usage popover use?',
  '',
  '- Option A:',
  `\n![Option A — three accounts](orbit-attachment:${A})`,
  '',
  '- Option B:',
  `\n![Option B — compact rows](orbit-attachment:${B} "option-b.png")`,
  '',
  'In both options, an account with 0 credits shows no card.',
].join('\n');

function row(question = ASKED): ProjectOpenItemRow {
  return {
    itemId: ITEM_ID,
    kind: 'COORDINATOR_QUESTION',
    title: 'Coordinator asks: which layout?',
    detailLine: 'Blocks 1 task · If you don’t answer: the task stays blocked',
    assignee: 'OWNER',
    assigneeReason: 'DEFAULT',
    escalateAt: null,
    escalatedAt: null,
    taskId: null,
    sessionId: null,
    promotionId: null,
    fuseEpisodeId: null,
    delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
    actions: [],
    facts: null,
    waitingSince: new Date(NOW - 44 * 1000).toISOString(),
    question: {
      question,
      options: [
        { label: 'Option A', description: 'Keeps the iOS stacking' },
        { label: 'Option B', description: 'A shorter popover' },
      ],
      recommendedOption: 0,
      blocksTaskIds: [],
      ifUnanswered: 'the task stays blocked',
    },
  };
}

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function markup(ui: JSX.Element): string {
  return renderToStaticMarkup(<QueryClientProvider client={client()}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}

describe('questionAttachments', () => {
  it('takes the pictures out of the words, in the order they were written', () => {
    const { text, images } = questionAttachments(ASKED);
    expect(images).toEqual([
      { id: A, alt: 'Option A — three accounts' },
      { id: B, alt: 'Option B — compact rows' },
    ]);
    expect(text).not.toContain('orbit-attachment:');
    expect(text).not.toContain('![');
    expect(text).toContain('- Option A:');
    expect(text).toContain('In both options, an account with 0 credits shows no card.');
  });

  it('reads the pictures from the question as asked, whatever the translation did to the words', () => {
    // What a translated card carries when the Markdown was flattened: the id became prose.
    const shown = `哪种布局？\n\n- 选项 A: orbit-attachment:${A}\n- 选项 B: orbit-attachment:${B}\n\n两者都不显示额度为 0 的账号。`;
    const { text, images } = questionAttachments(ASKED, shown);
    expect(images.map((image) => image.id)).toEqual([A, B]);
    expect(text).toContain('选项 A:');
    expect(text).toContain('额度为 0');
    expect(text).not.toContain('orbit-attachment:');
  });

  it('leaves an id alone when the question never drew it as a picture', () => {
    const { text, images } = questionAttachments(`see orbit-attachment:${A} for the mock`);
    expect(images).toEqual([]);
    expect(text).toContain(`orbit-attachment:${A}`);
  });

  it('drops a list item the picture was the whole of', () => {
    const { text } = questionAttachments(`first\n\n- ![the mock](orbit-attachment:${A})\n\nlast`);
    expect(text).toBe('first\n\nlast');
  });
});

describe('the card with pictures', () => {
  it('draws them as tiles under the words, not as ids in them', () => {
    const html = markup(<CoordinatorQuestionCard projectId={PROJECT_ID} row={row()} now={NOW} />);
    expect(html).toContain('coordinator-question-images');
    expect(html).not.toContain('is-single');
    expect(html).toContain('2 images · tap any to open it full size');
    expect(html).not.toContain('orbit-attachment:');
    expect(html).not.toContain('![');
    expect(html).toContain('<p>Option A:</p>');
  });

  it('draws a lone picture full width', () => {
    const one = `Which one?\n\n![the only mock](orbit-attachment:${A})`;
    const html = markup(<CoordinatorQuestionCard projectId={PROJECT_ID} row={row(one)} now={NOW} />);
    expect(html).toContain('coordinator-question-images is-single');
    expect(html).toContain('1 image · tap to open it full size');
  });

  it('says nothing about pictures when the question has none', () => {
    const plain = row('Which one starts first?');
    const html = markup(<CoordinatorQuestionCard projectId={PROJECT_ID} row={plain} now={NOW} />);
    expect(html).not.toContain('coordinator-question-images');
  });
});

describe('files the question links', () => {
  it('turns a bare id into a link the card can open', () => {
    expect(linkQuestionFiles(`报告第"v1 finding"节：orbit-attachment:${A}`)).toBe(
      `报告第"v1 finding"节：[Attached file](orbit-attachment:${A})`,
    );
  });

  it('names a flattened link by the file the question as asked linked', () => {
    const asked = `See [the v1 report](orbit-attachment:${A} "sandbox-v1.md").`;
    expect(linkQuestionFiles(asked, `见报告：orbit-attachment:${A}。`)).toBe(
      `见报告：[sandbox-v1.md](orbit-attachment:${A})。`,
    );
  });

  it('leaves a link that is still a link, and code, as they are', () => {
    const shown = `[报告](orbit-attachment:${A}) and \`orbit-attachment:${B}\``;
    expect(linkQuestionFiles(shown)).toBe(shown);
  });

  it('draws the file as a chip, not as its id', () => {
    const html = markup(
      <CoordinatorQuestionCard projectId={PROJECT_ID} row={row(`Section "v1 finding" of the report: orbit-attachment:${A}`)} now={NOW} />,
    );
    expect(html).toContain('chat-file');
    expect(html).toContain('Attached file');
    expect(html).not.toContain(`orbit-attachment:${A}`);
  });
});

describe('the folded summary', () => {
  it('names a bare id rather than showing it', () => {
    expect(questionFilesLead(`报告第"v1 finding"节：orbit-attachment:${A}`)).toBe(
      `报告第"v1 finding"节：Attached file`,
    );
  });

  it('names a flattened link by the file the question as asked linked', () => {
    const asked = `See [the v1 report](orbit-attachment:${A} "sandbox-v1.md").`;
    expect(questionFilesLead(asked, `见报告：orbit-attachment:${A}。`)).toBe(`见报告：sandbox-v1.md。`);
  });

  it('reads a link that is still a link as its name, and leaves code alone', () => {
    expect(questionFilesLead(`[报告](orbit-attachment:${A} "v1.md") and \`orbit-attachment:${B}\``)).toBe(
      `v1.md and \`orbit-attachment:${B}\``,
    );
  });

  it('shows the file’s name in the folded card, never the raw id', () => {
    // The summary is the compact card's line; jsdom ships no matchMedia, so stub the narrow reading.
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {},
    }));
    const html = markup(
      <CoordinatorQuestionCard projectId={PROJECT_ID} row={row(`Section "v1 finding" of the report: orbit-attachment:${A}`)} now={NOW} />,
    );
    vi.unstubAllGlobals();
    const summary = html.match(/review-card-summary">([\s\S]*?)<\/span>/)?.[1] ?? '';
    expect(summary).toContain('Attached file');
    expect(summary).not.toContain(`orbit-attachment:${A}`);
  });
});

describe('the pictures themselves', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  });

  async function draw(resolve: (id: string) => Promise<string>) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client()}>
          <MemoryRouter>
            <AttachmentResolverContext.Provider value={resolve}>
              <CoordinatorQuestionCard projectId={PROJECT_ID} row={row()} now={NOW} />
            </AttachmentResolverContext.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
  }

  async function until(held: () => boolean, what: string) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      if (held()) return;
      if (Date.now() >= deadline) throw new Error(`never became true within 10000ms: ${what}`);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  }

  it('fetches each one by its attachment id and opens the viewer from the tile', async () => {
    const asked: string[] = [];
    await draw((id) => {
      asked.push(id);
      return Promise.resolve(`blob:${id}`);
    });
    await until(() => host.querySelectorAll('.coordinator-question-images img').length === 2, 'both pictures');
    const images = [...host.querySelectorAll<HTMLImageElement>('.coordinator-question-images img')];
    expect(images.map((image) => image.getAttribute('src'))).toEqual([`blob:${A}`, `blob:${B}`]);
    expect(images.map((image) => image.getAttribute('alt'))).toEqual([
      'Option A — three accounts',
      'Option B — compact rows',
    ]);
    expect(asked).toEqual([A, B]);
    // Each tile is the viewer's own button, named by the picture.
    expect(
      [...host.querySelectorAll('.coordinator-question-images [role="button"]')].map((tile) =>
        tile.getAttribute('aria-label'),
      ),
    ).toEqual(['Option A — three accounts', 'Option B — compact rows']);
  });

  it('keeps a chip saying what the picture was when its bytes cannot be read', async () => {
    await draw(() => Promise.reject(new Error('gone')));
    await until(() => host.querySelector('.md-image-unavailable') !== null, 'the unavailable chip');
    expect(host.querySelector('.md-image-unavailable')?.textContent).toContain('Option A — three accounts');
  });
});

describe('clicking attached files in a coordinator question', () => {
  const mockedFetchAttachment = vi.mocked(fetchAttachment);
  const mockedSaveUserFile = vi.mocked(saveUserFile);
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:preview' });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
    mockedFetchAttachment.mockReset();
    mockedSaveUserFile.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    closeHtmlFile();
    vi.unstubAllGlobals();
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    }
  }

  it('opens a bare HTML attachment in the right sidebar panel and toggles closed on second click', async () => {
    const release = registerHtmlFilePanel();
    const opened: Array<HtmlFileRequest | null> = [];
    function Probe() {
      opened.push(useOpenHtmlFile());
      return null;
    }
    try {
      mockedFetchAttachment.mockResolvedValue({
        blob: new Blob(['<!doctype html><h1>W10 board</h1>'], { type: 'text/html' }),
        mime: 'text/html',
        fileName: 'board.html',
      });
      await act(async () => {
        root.render(
          <QueryClientProvider client={client()}>
            <MemoryRouter>
              <Probe />
              <CoordinatorQuestionCard
                projectId={PROJECT_ID}
                row={row(`Board: orbit-attachment:${A}`)}
                now={NOW}
              />
            </MemoryRouter>
          </QueryClientProvider>,
        );
      });
      const chip = () => host.querySelector<HTMLButtonElement>('button.chat-file')!;
      expect(chip().textContent).toContain('Attached file');

      await act(async () => chip().click());
      await settle();

      expect(mockedFetchAttachment).toHaveBeenCalledWith(A);
      expect(mockedSaveUserFile).not.toHaveBeenCalled();
      const open = opened.at(-1);
      expect(open?.key).toBe(`attachment:${A}`);
      expect(open?.name).toBe('board.html');
      expect(open?.mime).toBe('text/html');
      expect(chip().textContent).toContain('board.html');
      expect(chip().getAttribute('aria-pressed')).toBe('true');
      expect(chip().classList.contains('is-open')).toBe(true);

      // Clicking again closes the right sidebar without refetching.
      await act(async () => chip().click());
      expect(opened.at(-1)).toBeNull();
      expect(chip().getAttribute('aria-pressed')).toBe('false');
      expect(mockedFetchAttachment).toHaveBeenCalledTimes(1);
    } finally {
      act(() => release());
    }
  });

  it('opens a bare raster image attachment in the right sidebar panel', async () => {
    const release = registerHtmlFilePanel();
    const opened: Array<HtmlFileRequest | null> = [];
    function Probe() {
      opened.push(useOpenHtmlFile());
      return null;
    }
    try {
      mockedFetchAttachment.mockResolvedValue({
        blob: new Blob(['png-bytes'], { type: 'image/png' }),
        mime: 'image/png',
        fileName: null,
      });
      await act(async () => {
        root.render(
          <QueryClientProvider client={client()}>
            <MemoryRouter>
              <Probe />
              <CoordinatorQuestionCard
                projectId={PROJECT_ID}
                row={row(`See board ①: orbit-attachment:${B}`)}
                now={NOW}
              />
            </MemoryRouter>
          </QueryClientProvider>,
        );
      });
      await act(async () => host.querySelector<HTMLButtonElement>('button.chat-file')!.click());
      await settle();

      const open = opened.at(-1);
      expect(open?.key).toBe(`attachment:${B}`);
      expect(open?.name).toBe('Attached file');
      expect(open?.mime).toBe('image/png');
      expect(mockedSaveUserFile).not.toHaveBeenCalled();
    } finally {
      act(() => release());
    }
  });

  it('downloads a bare non-previewable binary attachment under its real server filename', async () => {
    const release = registerHtmlFilePanel();
    const opened: Array<HtmlFileRequest | null> = [];
    function Probe() {
      opened.push(useOpenHtmlFile());
      return null;
    }
    try {
      mockedFetchAttachment.mockResolvedValue({
        blob: new Blob(['zip-bytes'], { type: 'application/zip' }),
        mime: 'application/zip',
        fileName: 'artifacts.zip',
      });
      await act(async () => {
        root.render(
          <QueryClientProvider client={client()}>
            <MemoryRouter>
              <Probe />
              <CoordinatorQuestionCard
                projectId={PROJECT_ID}
                row={row(`Archive: orbit-attachment:${A}`)}
                now={NOW}
              />
            </MemoryRouter>
          </QueryClientProvider>,
        );
      });
      await act(async () => host.querySelector<HTMLButtonElement>('button.chat-file')!.click());
      await settle();

      expect(opened.at(-1)).toBeNull();
      expect(mockedSaveUserFile).toHaveBeenCalledWith('blob:preview', 'artifacts.zip');
    } finally {
      act(() => release());
    }
  });
});
