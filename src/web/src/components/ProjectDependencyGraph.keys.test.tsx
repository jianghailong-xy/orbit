// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDependencyGraphResponse } from '../lib/projectDependencyGraph';
import { useDecisionCardKeys } from './CardHotkey';
import { ProjectDependencyGraph } from './ProjectDependencyGraph';

/**
 * The full-screen graph the start card opens (docs/design/start-card-system.md §6: Enter starts the
 * project only while the review is open): while it covers the card, Enter is not the card's.
 */

const data: ProjectDependencyGraphResponse = {
  marks: [{ kind: 'TASK', id: 'a', taskId: 'a', title: 'A', status: 'OPEN', parentTaskId: null }],
  edges: [],
  taskCount: 1,
  folded: false,
  truncated: false,
  limits: { maxTasks: 500, maxMarks: 500 },
};

let root: Root | null = null;
let node: HTMLElement | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
});

afterEach(() => {
  act(() => root?.unmount());
  node?.remove();
  root = null;
  node = null;
  vi.unstubAllGlobals();
});

function Card({ onConfirm }: { onConfirm: () => void }) {
  const anchor = useRef<HTMLParagraphElement>(null);
  const keys = useDecisionCardKeys({ confirmEnabled: true, onConfirm, anchor });
  return <p ref={anchor} data-testid="card">{keys ? 'holds the keys' : 'waits'}</p>;
}

const enter = (): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  });

describe('the full-screen graph and the card under it', () => {
  it('takes Enter from the card while it is open, and gives it back once closed', async () => {
    const confirmed = vi.fn();
    node = document.createElement('div');
    document.body.appendChild(node);
    root = createRoot(node);
    const client = new QueryClient();
    const draw = (open: boolean) =>
      act(async () => {
        root!.render(
          <MemoryRouter>
            <QueryClientProvider client={client}>
              {/* Inside a review form of its own, as the start card is: the graph opened over it is on top. */}
              <div className="review-card-content" data-review-open="true">
                <Card onConfirm={confirmed} />
              </div>
              {open ? <ProjectDependencyGraph data={data} fullScreenOnly /> : null}
            </QueryClientProvider>
          </MemoryRouter>,
        );
      });
    const card = () => node!.querySelector('[data-testid="card"]')!.textContent;

    await draw(false);
    await enter();
    expect(confirmed).toHaveBeenCalledTimes(1);

    await draw(true);
    expect(card()).toBe('waits');
    await enter();
    expect(confirmed).toHaveBeenCalledTimes(1);

    await draw(false);
    expect(card()).toBe('holds the keys');
    await enter();
    expect(confirmed).toHaveBeenCalledTimes(2);
  });
});
