// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionDetail } from '../api';
import { SessionOutputs } from './SessionOutputs';

// jsdom has none, and the menu measures its trigger with one.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

/** The bar of a session in a repository with only `main`, its target menu open and `name` typed. */
async function typeTarget(name: string, onMerge: (target?: string) => void): Promise<void> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const detail = {
    id: 'session-to-merge',
    isolationStatus: 'worktree',
    branch: 'orbit/session-4d0665',
    changedFiles: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
    worktreeDirty: false,
    mergeTargets: ['main'],
  } as unknown as SessionDetail;
  await act(async () => {
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <SessionOutputs detail={detail} onMergeToMain={onMerge} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await act(async () => container!.querySelector<HTMLElement>('.wt-merge-caret')!.click());
  await settle();
  const search = document.querySelector<HTMLInputElement>('.wt-merge-menu-search input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, name);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

const rows = () => [...document.querySelectorAll<HTMLElement>('.wt-merge-menu [role="menuitem"]')];

describe('merging into a branch that does not exist yet', () => {
  it('offers the typed name, and merges into it only once the button is pressed', async () => {
    const onMerge = vi.fn();
    await typeTarget('develop', onMerge);
    expect(rows().map((row) => row.textContent)).toEqual(['Use “develop”']);
    await act(async () => rows()[0].click());
    await settle();
    expect(onMerge).not.toHaveBeenCalled();
    const merge = container!.querySelector<HTMLElement>('.wt-merge-btn')!;
    expect(merge.textContent).toBe('Merge to develop');
    await act(async () => merge.click());
    expect(onMerge).toHaveBeenCalledWith('develop');
  });

  it('offers no new branch for a name that exists', async () => {
    await typeTarget('main', vi.fn());
    expect(rows().map((row) => row.textContent)).toEqual(['mainselected']);
  });

  it.each(['bad name', 'a..b', '-x', 'x.lock', 'orbit/other', 'a/'])('offers no new branch for %j', async (name) => {
    await typeTarget(name, vi.fn());
    expect(rows()).toEqual([]);
    expect(document.querySelector('.wt-merge-menu-empty')?.textContent).toBe('No matching branches');
  });
});
