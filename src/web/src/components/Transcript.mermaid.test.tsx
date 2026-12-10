// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

import { AssistantBubble, ExportCtx, MD, Transcript, type RunEvent } from './Transcript';
import { TranslationCtx } from './TranslationParts';

const FLOWCHART = [
  'flowchart TD',
  '  Start["Task Run / Read Request"] --> HasPin{"Task pins engine?"}',
  '  HasPin -- "Yes" --> Explicit["resolveEngineProvider"]',
  '  HasPin -- "No" --> Fallback["default"]',
].join('\n');

const SECOND_CHART = ['sequenceDiagram', '  Client->>Server: request', '  Server-->>Client: reply'].join('\n');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mermaid.initialize.mockReset();
  mermaid.render.mockReset();
  document.documentElement.setAttribute('data-theme', 'light');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.documentElement.removeAttribute('data-theme');
  vi.restoreAllMocks();
});

async function waitUntil(check: () => void): Promise<void> {
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    check();
  });
}

describe('Mermaid charts in session transcript markdown', () => {
  it('renders fenced mermaid blocks with beautiful-mermaid and copies raw source via the copy button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const markdown = `### 1. Model Resolution\n\n\`\`\`mermaid\n${FLOWCHART}\n\`\`\``;
    await act(async () => root.render(<MD>{markdown}</MD>));

    await waitUntil(() => {
      const figure = container.querySelector('.md-codeblock figure.wk-dc-diagram.md-diagram');
      expect(figure?.getAttribute('aria-busy')).toBe('false');
      expect(figure?.querySelector('svg')).not.toBeNull();
    });

    const svg = container.querySelector('.md-codeblock figure.wk-dc-diagram.md-diagram svg')!;
    expect(svg.textContent).toContain('Task Run / Read Request');
    expect(svg.querySelector('style')?.textContent ?? '').not.toContain('fonts.googleapis.com');
    expect(container.querySelector('.md-codeblock pre')).toBeNull();
    expect(mermaid.render).not.toHaveBeenCalled();

    const copyBtn = container.querySelector<HTMLButtonElement>('.md-codeblock button[aria-label="Copy code"]');
    expect(copyBtn).not.toBeNull();
    await act(async () => copyBtn?.click());
    expect(writeText).toHaveBeenCalledWith(FLOWCHART);

    // Toggle to source code and back to diagram.
    const viewCodeBtn = container.querySelector<HTMLButtonElement>('.md-codeblock button[aria-label="View code"]');
    expect(viewCodeBtn).not.toBeNull();
    await act(async () => viewCodeBtn?.click());
    expect(container.querySelector('.md-codeblock pre code')?.textContent?.trim()).toBe(FLOWCHART);
    expect(container.querySelector('.md-codeblock figure.md-diagram')).toBeNull();

    const viewDiagramBtn = container.querySelector<HTMLButtonElement>('.md-codeblock button[aria-label="View diagram"]');
    expect(viewDiagramBtn).not.toBeNull();
    await act(async () => viewDiagramBtn?.click());
    await waitUntil(() => {
      expect(container.querySelector('.md-codeblock figure.md-diagram svg')).not.toBeNull();
    });

    // Expand into the zoomable dialog and adjust zoom.
    const expandBtn = container.querySelector<HTMLButtonElement>('.md-codeblock button[aria-label="Expand diagram"]');
    expect(expandBtn).not.toBeNull();
    await act(async () => expandBtn?.click());
    await waitUntil(() => {
      expect(document.querySelector('.md-diagram-dialog .md-diagram-expanded svg')).not.toBeNull();
    });
    const zoomInBtn = document.querySelector<HTMLButtonElement>('.md-diagram-dialog button[aria-label="Zoom in"]');
    await act(async () => zoomInBtn?.click());
    expect(document.querySelector('.md-diagram-zoom-pct')?.textContent).toBe('125%');
  });

  it('matches mermaid language tags case-insensitively and renders multiple charts in one reply', async () => {
    const markdown = [
      '```Mermaid',
      FLOWCHART,
      '```',
      '',
      '```mermaid',
      SECOND_CHART,
      '```',
    ].join('\n');
    await act(async () => root.render(<MD>{markdown}</MD>));

    await waitUntil(() => {
      expect(container.querySelectorAll('figure.md-diagram svg')).toHaveLength(2);
    });
    const svgs = [...container.querySelectorAll('figure.md-diagram svg')];
    expect(svgs[0].textContent).toContain('resolveEngineProvider');
    expect(svgs[1].textContent).toContain('request');
  });

  it('falls back to Mermaid for unsupported diagram types and to a single code block when both fail', async () => {
    mermaid.render.mockResolvedValueOnce({ svg: '<svg data-pie="ok"></svg>' });
    await act(async () => root.render(<MD>{'```mermaid\npie\n  "A" : 1\n```'}</MD>));
    await waitUntil(() => {
      expect(container.querySelector('figure.md-diagram svg[data-pie="ok"]')).not.toBeNull();
    });

    mermaid.render.mockRejectedValueOnce(new Error('Syntax error'));
    await act(async () => root.render(<MD>{'```mermaid\nnot a valid diagram\n```'}</MD>));
    await waitUntil(() => {
      expect(container.querySelector('figure.md-diagram')).toBeNull();
      expect(container.querySelectorAll('.md-codeblock .md-copy')).toHaveLength(1);
      expect(container.querySelector('.md-codeblock pre code')?.textContent?.trim()).toBe('not a valid diagram');
    });
  });

  it('keeps mermaid as code while streaming and renders it once finalized', async () => {
    const text = `\`\`\`mermaid\n${FLOWCHART}\n\`\`\``;

    await act(async () => root.render(<AssistantBubble text={text} streaming />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(container.querySelector('figure.md-diagram')).toBeNull();
    expect(container.querySelector('.md-codeblock pre code')?.textContent?.trim()).toBe(FLOWCHART);

    await act(async () => root.render(<AssistantBubble text={text} streaming={false} />));
    await waitUntil(() => {
      expect(container.querySelector('figure.md-diagram svg')?.textContent).toContain('Task Run / Read Request');
    });
  });

  it('leaves non-mermaid code blocks as plain code and keeps mermaid source in static HTML export', async () => {
    await act(async () => root.render(<MD>{'```ts\nconst x = 1;\n```\n\n```\nflowchart TD\n  A --> B\n```'}</MD>));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(container.querySelector('figure.md-diagram')).toBeNull();
    expect(container.querySelectorAll('.md-codeblock pre')).toHaveLength(2);

    const exported = renderToStaticMarkup(
      <ExportCtx.Provider value={{ images: new Map() }}>
        <MD>{`\`\`\`mermaid\n${FLOWCHART}\n\`\`\``}</MD>
      </ExportCtx.Provider>,
    );
    expect(exported).toContain('<pre>');
    expect(exported).toContain('flowchart TD');
    expect(exported).not.toContain('aria-busy="true"');
  });

  it('renders mermaid diagrams inside bilingual interleaved replies', async () => {
    const events: RunEvent[] = [
      {
        seq: 1,
        type: 'assistant',
        payload: {
          text: `### 1. Model Resolution\n\n\`\`\`mermaid\n${FLOWCHART}\n\`\`\``,
          translation: {
            lang: 'zh-Hans',
            text: `### 1. Model Dispatch\n\n\`\`\`mermaid\n${FLOWCHART}\n\`\`\``,
          },
        },
      },
    ];

    await act(async () =>
      root.render(
        <TranslationCtx.Provider
          value={{
            on: true,
            bilingual: true,
            agentLanguage: 'en',
            retranslate: () => {},
            isOriginalShown: () => false,
            toggleOriginal: () => {},
          }}
        >
          <Transcript events={events} />
        </TranslationCtx.Provider>,
      ),
    );

    await waitUntil(() => {
      expect(container.querySelector('.chat-interleaved figure.md-diagram svg')?.textContent).toContain(
        'Task Run / Read Request',
      );
    });
  });
});
