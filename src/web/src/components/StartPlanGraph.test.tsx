// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDependencyGraphResponse } from '../lib/projectDependencyGraph';
import StartPlanGraph from './StartPlanGraph';

/** What the fit rule answers, and the ceilings it was asked under. */
const fit = { answer: false, ceilings: [] as number[] };
vi.mock('./ProjectDependencyGraph', () => ({
  EMBEDDED_STRIP_CEILING: 760,
  START_COLUMN_STRIP_CEILING: Number.POSITIVE_INFINITY,
  startPlanGraphFits: (_data: unknown, _width: number, ceiling: number) => {
    fit.ceilings.push(ceiling);
    return fit.answer;
  },
  ProjectDependencyGraph: ({ embedded = false, stripCeiling }: { embedded?: boolean; stripCeiling?: number }) =>
    createElement('div', {
      'data-testid': 'graph',
      'data-embedded': String(embedded),
      'data-ceiling': String(stripCeiling),
    }),
}));

const data = { marks: [], edges: [], taskCount: 21, folded: false, truncated: false } as unknown as ProjectDependencyGraphResponse;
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

async function draw(column: boolean): Promise<{ drawn: boolean[] }> {
  const drawn: boolean[] = [];
  node = document.createElement('div');
  document.body.appendChild(node);
  root = createRoot(node);
  await act(async () => {
    root!.render(createElement(StartPlanGraph, {
      projectId: 'p1',
      data,
      column,
      fallback: createElement('ol', { 'data-testid': 'levels' }),
      onDrawn: (value: boolean) => drawn.push(value),
    }));
  });
  return { drawn };
}

const graph = (): HTMLElement | null => node!.querySelector<HTMLElement>('[data-testid="graph"]');

describe('the plan in the start card', () => {
  it('lists the plan by level on the card when the whole of it does not fit', async () => {
    const { drawn } = await draw(false);
    expect(node!.querySelector('[data-testid="levels"]')).not.toBeNull();
    expect(graph()).toBeNull();
    expect(fit.ceilings.at(-1)).toBe(760);
    expect(drawn.at(-1)).toBe(false);
  });

  it('draws the whole plan fitted in the wide dialog’s column, with no height cap', async () => {
    fit.answer = true;
    const { drawn } = await draw(true);
    expect(fit.ceilings.at(-1)).toBe(Number.POSITIVE_INFINITY);
    expect(graph()?.dataset.embedded).toBe('true');
    expect(graph()?.dataset.ceiling).toBe('Infinity');
    expect(drawn.at(-1)).toBe(true);
  });

  it('still draws the graph in the column when the plan is too wide to fit: to pan and zoom, never the list', async () => {
    const { drawn } = await draw(true);
    expect(node!.querySelector('[data-testid="levels"]')).toBeNull();
    // The project page's own reading of a plan too big to fit: on its frontier, with its controls.
    expect(graph()?.dataset.embedded).toBe('false');
    expect(drawn.at(-1)).toBe(true);
  });
});
