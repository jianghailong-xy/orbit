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

async function settle(): Promise<void> {
  for (let tick = 0; tick < 5; tick += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

describe('Mermaid charts in session transcript markdown', () => {
  it('renders fenced mermaid blocks as diagrams and copies raw source via the copy button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mermaid.render.mockResolvedValue({ svg: '<svg data-drawn="flowchart"><text>Task Run</text></svg>' });

    const markdown = `### 1. Model Resolution\n\n\`\`\`mermaid\n${FLOWCHART}\n\`\`\``;
    await act(async () => root.render(<MD>{markdown}</MD>));
    await settle();

    const figure = container.querySelector('.md-codeblock figure.wk-dc-diagram.md-diagram');
    expect(figure).not.toBeNull();
    expect(figure?.getAttribute('aria-busy')).toBe('false');
    expect(figure?.querySelector('svg[data-drawn="flowchart"]')).not.toBeNull();
    expect(container.querySelector('.md-codeblock pre')).toBeNull();
    expect(mermaid.render).toHaveBeenCalledWith(expect.stringMatching(/^wk-diagram-/u), FLOWCHART);

    const copyBtn = container.querySelector<HTMLButtonElement>('.md-codeblock .md-copy');
    expect(copyBtn).not.toBeNull();
    await act(async () => copyBtn?.click());
    expect(writeText).toHaveBeenCalledWith(FLOWCHART);
  });

  it('matches mermaid language tags case-insensitively and renders multiple charts in one reply', async () => {
    mermaid.render.mockImplementation(async (_id: string, source: string) => ({
      svg: `<svg data-first-line="${source.split('\n')[0]}"></svg>`,
    }));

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
    await settle();

    const drawn = [...container.querySelectorAll('figure.md-diagram svg')].map((svg) => svg.getAttribute('data-first-line'));
    expect(drawn).toEqual(['flowchart TD', 'sequenceDiagram']);
  });

  it('falls back to a single code block with one copy button when Mermaid fails to draw', async () => {
    mermaid.render.mockRejectedValue(new Error('Syntax error'));

    await act(async () => root.render(<MD>{`\`\`\`mermaid\n${FLOWCHART}\n\`\`\``}</MD>));
    await settle();

    expect(container.querySelector('figure.md-diagram')).toBeNull();
    expect(container.querySelectorAll('.md-codeblock .md-copy')).toHaveLength(1);
    expect(container.querySelector('.md-codeblock pre code')?.textContent?.trim()).toBe(FLOWCHART);
  });

  it('keeps mermaid as code while streaming and renders it once finalized', async () => {
    mermaid.render.mockResolvedValue({ svg: '<svg data-drawn="ready"></svg>' });
    const text = `\`\`\`mermaid\n${FLOWCHART}\n\`\`\``;

    await act(async () => root.render(<AssistantBubble text={text} streaming />));
    await settle();
    expect(mermaid.render).not.toHaveBeenCalled();
    expect(container.querySelector('figure.md-diagram')).toBeNull();
    expect(container.querySelector('.md-codeblock pre code')?.textContent?.trim()).toBe(FLOWCHART);

    await act(async () => root.render(<AssistantBubble text={text} streaming={false} />));
    await settle();
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    expect(container.querySelector('figure.md-diagram svg[data-drawn="ready"]')).not.toBeNull();
  });

  it('leaves non-mermaid code blocks as plain code and keeps mermaid source in static HTML export', async () => {
    mermaid.render.mockResolvedValue({ svg: '<svg></svg>' });

    await act(async () => root.render(<MD>{'```ts\nconst x = 1;\n```\n\n```\nflowchart TD\n  A --> B\n```'}</MD>));
    await settle();
    expect(mermaid.render).not.toHaveBeenCalled();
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
    mermaid.render.mockResolvedValue({ svg: '<svg data-drawn="bilingual"></svg>' });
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
    await settle();

    expect(container.querySelector('.chat-interleaved figure.md-diagram svg[data-drawn="bilingual"]')).not.toBeNull();
  });
});
