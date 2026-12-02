// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDependencyGraphResponse } from '../lib/projectDependencyGraph';
import { START_OPEN_WHOLE_GRAPH } from '../lib/projectStart';
import StartPlanGraph from './StartPlanGraph';

/** What the fit rule answers, and the ceilings it was asked under. */
const fit = { answer: false, ceilings: [] as number[] };
vi.mock('./ProjectDependencyGraph', () => ({
  START_STRIP_CEILING: Number.POSITIVE_INFINITY,
  startPlanGraphFits: (_data: unknown, _width: number, ceiling: number) => {
    fit.ceilings.push(ceiling);
    return fit.answer;
  },
  ProjectDependencyGraph: ({
    embedded = false,
    preview = false,
    frontierAtTop = false,
    fullScreenOnly = false,
    onClose,
  }: {
    embedded?: boolean;
    preview?: boolean;
    frontierAtTop?: boolean;
    fullScreenOnly?: boolean;
    onClose?: () => void;
  }) =>
    fullScreenOnly
      ? createElement('button', { type: 'button', 'data-testid': 'full-screen', onClick: onClose }, 'close')
      : createElement('div', {
          'data-testid': 'graph',
          'data-embedded': String(embedded),
          'data-preview': String(preview),
          'data-frontier': String(frontierAtTop),
        }),
}));

const data = {
  marks: [{ id: 'a' }],
  edges: [],
  taskCount: 21,
  folded: false,
  truncated: false,
} as unknown as ProjectDependencyGraphResponse;
let root: Root | null = null;
let node: HTMLElement | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fit.answer = false;
  fit.ceilings = [];
  // The column the graph is measured in: 650px wide, as the wide start dialog's plan column is.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(650);
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  act(() => root?.unmount());
  node?.remove();
  root = null;
  node = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function draw(column: boolean, graphData = data): Promise<{ drawn: boolean[] }> {
  const drawn: boolean[] = [];
  node = document.createElement('div');
  document.body.appendChild(node);
  root = createRoot(node);
  await act(async () => {
    root!.render(createElement(StartPlanGraph, {
      projectId: 'p1',
      data: graphData,
      column,
      fallback: createElement('ol', { 'data-testid': 'levels' }),
      onDrawn: (value: boolean) => drawn.push(value),
    }));
  });
  return { drawn };
}

const graph = (): HTMLElement | null => node!.querySelector<HTMLElement>('[data-testid="graph"]');

const opener = (): HTMLButtonElement | null => node!.querySelector<HTMLButtonElement>('.start-card-graph-open');
const levels = (): Element | null => node!.querySelector('[data-testid="levels"]');
const fullScreen = (): HTMLButtonElement | null =>
  node!.querySelector<HTMLButtonElement>('[data-testid="full-screen"]');

describe('the plan in the start card', () => {
  it.each([false, true])('draws the whole plan fitted, with no height cap (wide column=%s)', async (column) => {
    fit.answer = true;
    const { drawn } = await draw(column);
    expect(fit.ceilings.at(-1)).toBe(Number.POSITIVE_INFINITY);
    expect(graph()?.dataset.embedded).toBe('true');
    expect(graph()?.dataset.preview).toBe('false');
    expect(opener()).toBeNull();
    expect(levels()).toBeNull();
    expect(drawn.at(-1)).toBe(true);
  });

  it('draws a plan too big for the wide column to pan and zoom, opened on its frontier', async () => {
    const { drawn } = await draw(true);
    // The project page's own reading of a plan too big to fit: on its frontier, with its controls.
    expect(graph()?.dataset.embedded).toBe('false');
    expect(graph()?.dataset.preview).toBe('false');
    expect(graph()?.dataset.frontier).toBe('true');
    expect(opener()).toBeNull();
    expect(levels()).toBeNull();
    expect(drawn.at(-1)).toBe(true);
  });

  it('previews a plan too big for one column, and the press opens the graph full screen', async () => {
    const { drawn } = await draw(false);
    expect(graph()?.dataset.preview).toBe('true');
    expect(graph()?.dataset.frontier).toBe('true');
    // Nothing under the press takes one of its own.
    expect(graph()?.closest('[inert]')).not.toBeNull();
    expect(opener()?.textContent).toBe(START_OPEN_WHOLE_GRAPH);
    expect(levels()).toBeNull();
    expect(drawn.at(-1)).toBe(true);
    expect(fullScreen()).toBeNull();

    await act(async () => opener()!.click());
    expect(fullScreen()).not.toBeNull();
    await act(async () => fullScreen()!.click());
    expect(fullScreen()).toBeNull();
  });

  it.each([
    ['folded', { ...data, folded: true }],
    ['truncated', { ...data, truncated: true }],
    ['empty', { ...data, marks: [] }],
  ])('lists the plan by level in one column when a %s read leaves no graph to draw', async (_why, read) => {
    const { drawn } = await draw(false, read as ProjectDependencyGraphResponse);
    expect(levels()).not.toBeNull();
    expect(graph()).toBeNull();
    expect(opener()).toBeNull();
    expect(drawn.at(-1)).toBe(false);
  });
});
