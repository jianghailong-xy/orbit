// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const beautiful = vi.hoisted(() => ({ renderMermaidSVG: vi.fn() }));
vi.mock('beautiful-mermaid', () => beautiful);

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

import {
  WIKI_DIAGRAM_COLORS,
  WikiDiagram,
  wikiDiagramFinish,
  wikiDiagramOptions,
  wikiDiagramTurned,
  wikiDiagramWrap,
} from './WikiDiagram';

const SOURCE = 'flowchart LR\n  n1["Turn stored"]\n  n2["Delivered"]\n  n1 --> n2';
const TURNED = 'flowchart TB\n  n1["Turn stored"]\n  n2["Delivered"]\n  n1 --> n2';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  beautiful.renderMermaidSVG.mockReset();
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
});

async function settle(): Promise<void> {
  for (let tick = 0; tick < 5; tick += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

async function show(source: string): Promise<void> {
  await act(async () => root.render(<WikiDiagram source={source} />));
  await settle();
}

/** beautiful-mermaid's answer for a source: an SVG as wide as `widths` says for its first line. */
function drawsAt(widths: Record<string, number>): void {
  beautiful.renderMermaidSVG.mockImplementation((source: string) => {
    const first = source.split('\n')[0];
    const width = widths[first];
    return `<svg data-drawn="${first}" viewBox="0 0 ${width} 100" width="${width}"></svg>`;
  });
}

let room = 0;
let resized: (() => void) | null = null;

describe("a section's diagram", () => {
  beforeEach(() => {
    room = 0;
    resized = null;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room);
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe(): void {}
      disconnect(): void {}
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('draws the flowchart with beautiful-mermaid in light colours, without loading Mermaid', async () => {
    beautiful.renderMermaidSVG.mockReturnValue('<svg data-drawn="yes"><text>Turn stored</text></svg>');
    await show(SOURCE);
    const figure = container.querySelector('figure.wk-dc-diagram');
    expect([figure?.getAttribute('role'), figure?.getAttribute('aria-label'), figure?.getAttribute('aria-busy')]).toEqual([
      'img',
      'Diagram',
      'false',
    ]);
    expect(figure?.querySelector('svg[data-drawn="yes"]')?.textContent).toBe('Turn stored');
    expect(beautiful.renderMermaidSVG).toHaveBeenCalledWith(SOURCE, wikiDiagramOptions(false));
    expect(wikiDiagramOptions(false)).toEqual({
      ...WIKI_DIAGRAM_COLORS.light,
      transparent: true,
      padding: 16,
      nodeSpacing: 22,
      layerSpacing: 28,
    });
    expect(mermaid.render).not.toHaveBeenCalled();
  });

  it('follows the page into its dark theme and back', async () => {
    beautiful.renderMermaidSVG.mockReturnValue('<svg></svg>');
    document.documentElement.setAttribute('data-theme', 'dark');
    await show(SOURCE);
    expect(beautiful.renderMermaidSVG).toHaveBeenCalledWith(SOURCE, expect.objectContaining(WIKI_DIAGRAM_COLORS.dark));
    await act(async () => document.documentElement.setAttribute('data-theme', 'light'));
    await settle();
    expect(beautiful.renderMermaidSVG).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining(WIKI_DIAGRAM_COLORS.light),
    );
    expect(beautiful.renderMermaidSVG.mock.calls.filter(([source]) => source === SOURCE)).toHaveLength(2);
  });

  it('draws a left-to-right flowchart top to bottom while it is wider than the figure, and as written once it fits', async () => {
    drawsAt({ 'flowchart LR': 640, 'flowchart TB': 180 });
    room = 320;
    await show(SOURCE);
    expect(beautiful.renderMermaidSVG).toHaveBeenCalledWith(TURNED, expect.any(Object));
    const drawing = () => container.querySelector('figure.wk-dc-diagram svg')?.getAttribute('data-drawn');
    expect(drawing()).toBe('flowchart TB');
    room = 700;
    await act(async () => resized?.());
    expect(drawing()).toBe('flowchart LR');
    room = 600;
    await act(async () => resized?.());
    expect(drawing()).toBe('flowchart TB');
    expect(beautiful.renderMermaidSVG).toHaveBeenCalledTimes(2);
  });

  it('keeps a diagram as written when turning it is no narrower, when the figure is unmeasured, and when it runs top to bottom', async () => {
    drawsAt({ 'flowchart LR': 640, 'flowchart TB': 700 });
    room = 320;
    await show(SOURCE);
    expect(container.querySelector('figure svg')?.getAttribute('data-drawn')).toBe('flowchart LR');
    act(() => root.unmount());
    root = createRoot(container);
    drawsAt({ 'flowchart LR': 640, 'flowchart TB': 180 });
    room = 0;
    await show(SOURCE);
    expect(container.querySelector('figure svg')?.getAttribute('data-drawn')).toBe('flowchart LR');
    beautiful.renderMermaidSVG.mockClear();
    await show(TURNED);
    expect(beautiful.renderMermaidSVG.mock.calls.map(([source]) => source)).toEqual([TURNED]);
    expect(wikiDiagramTurned(TURNED)).toBeNull();
    expect(wikiDiagramTurned('flowchart LR\n  n1["a"]\n  subgraph s1["g"]\n    direction LR\n  end')).toBe(
      'flowchart TB\n  n1["a"]\n  subgraph s1["g"]\n    direction LR\n  end',
    );
  });

  it('wraps long flowchart node labels while keeping subgraph titles and explicit breaks intact', () => {
    const input = [
      'flowchart TD',
      '  subgraph s1["A very long subgraph title that should stay on one line"]',
      '    A["Task Run / Read Request (task.engine, task.provider, task.model)"] --> B{"Task in a project with non-trashed coordinator?"}',
      '    C["Already<br/>wrapped label stays untouched even when it is very long"]',
      '  end',
    ].join('\n');
    const wrapped = wikiDiagramWrap(input);
    expect(wrapped).toContain('subgraph s1["A very long subgraph title that should stay on one line"]');
    expect(wrapped).toContain('A["Task Run / Read Request<br/>(task.engine, task.provider,<br/>task.model)"]');
    expect(wrapped).toContain('B{"Task in a project with<br/>non-trashed<br/>coordinator?"}');
    expect(wrapped).toContain('C["Already<br/>wrapped label stays untouched even when it is very long"]');
    // Non-flowchart diagrams are untouched.
    const seq = 'sequenceDiagram\n  Client->>Server: a long message';
    expect(wikiDiagramWrap(seq)).toBe(seq);
  });

  it('strips external font imports, scopes styles and marker IDs, polishes shapes, and decodes entity codes', () => {
    const template = document.createElement('template');
    template.innerHTML = [
      '<svg id="wk-diagram-1" viewBox="0 0 200 100">',
      '<style>',
      "  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400&display=swap');",
      "  text { font-family: 'Inter', system-ui, sans-serif; }",
      "  .mono { font-family: 'JetBrains Mono', monospace; }",
      '  svg { --_text: var(--fg); }',
      '</style>',
      '<defs><marker id="arrowhead"><polygon points="0 0, 8 2.5, 0 5" /></marker></defs>',
      '<g class="subgraph"><rect x="10" y="10" width="180" height="80" rx="0" ry="0" /><rect x="10" y="10" width="180" height="28" rx="0" ry="0" fill="var(--_group-hdr)" /></g>',
      '<polyline class="edge" points="10,50 90,50" stroke-width="1" marker-end="url(#arrowhead)" />',
      '<g class="edge-label"><rect x="30" y="35" width="40" height="30.3" rx="2" ry="2" /></g>',
      '<g class="node" data-shape="rectangle"><rect x="20" y="40" width="60" height="36" rx="0" ry="0" stroke-width="0.75" /></g>',
      '<g class="node" data-shape="diamond"><polygon points="100,20 120,40 100,60 80,40" stroke-width="0.75" /></g>',
      '<text>Turn #quot;stored#quot; #amp; #lt;ok#gt; #35;1</text>',
      '</svg>',
    ].join('\n');
    const svg = template.content.firstElementChild!;
    wikiDiagramFinish(svg, 'system-ui, sans-serif');
    const css = svg.querySelector('style')?.textContent ?? '';
    expect(css).not.toContain('@import');
    expect(css).not.toContain('fonts.googleapis.com');
    expect(css).toContain('#wk-diagram-1 text { font-family: system-ui, sans-serif; }');
    expect(css).toContain('#wk-diagram-1 .mono {');
    expect(css).toContain('#wk-diagram-1 {');
    expect(svg.querySelector('defs marker')?.id).toBe('wk-diagram-1-arrowhead');
    expect(svg.querySelector('polyline.edge')?.getAttribute('marker-end')).toBe('url(#wk-diagram-1-arrowhead)');
    expect(svg.querySelector('polyline.edge')?.getAttribute('stroke-width')).toBe('1.2');
    expect(svg.querySelector('polyline.edge')?.getAttribute('stroke-linejoin')).toBe('round');
    expect(svg.querySelector('g.node[data-shape="rectangle"] rect')?.getAttribute('rx')).toBe('6');
    expect(svg.querySelector('g.node[data-shape="rectangle"] rect')?.getAttribute('stroke-width')).toBe('1');
    expect(svg.querySelector('g.node[data-shape="diamond"] polygon')?.getAttribute('stroke-width')).toBe('1');
    expect(svg.querySelector('g.edge-label rect')?.getAttribute('height')).toBe('22.3');
    expect(svg.querySelector('g.edge-label rect')?.getAttribute('rx')).toBe('6');
    expect(svg.querySelector('g.subgraph > rect')?.getAttribute('rx')).toBe('8');
    expect(svg.querySelector('g.subgraph > path')?.getAttribute('fill')).toBe('var(--_group-hdr)');
    expect(svg.querySelector('text')?.textContent).toBe('Turn "stored" & <ok> #1');
  });

  it('falls back to Mermaid for unsupported diagram types and serializes concurrent fallback renders', async () => {
    beautiful.renderMermaidSVG.mockImplementation(() => {
      throw new Error('Invalid mermaid header: "pie"');
    });
    let active = 0;
    let maxActive = 0;
    mermaid.render.mockImplementation(async (_id: string, source: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return { svg: `<svg data-fallback="${source.split('\n')[0]}"></svg>` };
    });
    await act(async () =>
      root.render(
        <div>
          <WikiDiagram source={'pie\n  "A" : 1'} />
          <WikiDiagram source={'gantt\n  title Plan'} />
        </div>,
      ),
    );
    for (let i = 0; i < 100 && container.querySelectorAll('figure svg').length < 2; i += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    }
    expect(mermaid.initialize).toHaveBeenLastCalledWith(expect.objectContaining({ suppressErrorRendering: true }));
    // Mermaid 13 paints an unset edge-label background near-white, in dark mode too.
    expect(mermaid.initialize.mock.lastCall?.[0].themeVariables.edgeLabelBackground).toBe(WIKI_DIAGRAM_COLORS.light.surface);
    expect([...container.querySelectorAll('figure svg')].map((el) => el.getAttribute('data-fallback'))).toEqual([
      'pie',
      'gantt',
    ]);
    expect(maxActive).toBe(1);
  });

  it('shows its source as code (or custom fallback) when both renderers fail', async () => {
    beautiful.renderMermaidSVG.mockImplementation(() => {
      throw new Error('Parse error');
    });
    mermaid.render.mockRejectedValue(new Error('Parse error on line 2'));
    await show(SOURCE);
    expect(container.querySelector('figure')).toBeNull();
    expect(container.querySelector('pre.wk-dc-code code')?.textContent).toBe(SOURCE);

    await act(async () =>
      root.render(
        <WikiDiagram
          source={TURNED}
          className="wk-dc-diagram md-diagram"
          fallback={<pre data-fallback="yes"><code>{TURNED}</code></pre>}
        />,
      ),
    );
    await settle();
    expect(container.querySelector('pre[data-fallback="yes"] code')?.textContent).toBe(TURNED);
  });
});
