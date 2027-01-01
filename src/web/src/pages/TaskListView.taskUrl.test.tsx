// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeId } from '../lib/idCodec';
import { TaskListView } from './TaskListView';

/**
 * A task opened from the list puts its own address in the bar.
 *
 * The list and the panel above it used to be one place with one address: a click moved a piece of
 * component state and left the URL alone, so a task could not be linked to — the production
 * database holds task URLs pasted three times against 106 for sessions. Both directions of the
 * panel are `replace`, because the panel is not a place you navigate *to*: `push` would leave one
 * history entry per row and turn Back into a walk back up the list.
 */

// The view reaches for the network on mount; every answer it needs is seeded into the cache
// instead, so that a test which renders all-tasks rows has provably read the *list's* page.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(() => new Promise(() => {})),
}));

const row = (n: number, title: string) => ({
  id: encodeId(`00000000-0000-7000-8000-00000000001${n}`),
  title,
  status: 'OPEN',
  running: false,
  queued: false,
  blocked: false,
  dependencyState: 'NONE',
  assignee: null,
});
const FIRST = row(1, 'Download shard 000');
const SECOND = row(2, 'Download shard 001');

const counts = {
  total: 2,
  open: 2,
  inProgress: 0,
  done: 0,
  failed: 0,
  cancelled: 0,
  running: 0,
  queued: 0,
  runnable: 2,
};

let container: HTMLDivElement;
let root: Root | null = null;
let qc: QueryClient;

const page = (items: unknown[]) => ({
  pages: [{ items, nextCursor: null, total: items.length, counts }],
  pageParams: [null],
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The tab is remembered per browser, so a leftover would key the paged query somewhere the
  // seeds below do not answer.
  localStorage.clear();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The page browses the tasks filed under no project.
  qc.setQueryData(
    ['tasks', 'page', { filter: 'ALL', query: '', projectId: 'none' }],
    page([FIRST, SECOND]),
  );
  qc.setQueryData(['tasks', 'counts', [], { projectId: 'none' }], counts);
  // jsdom implements neither, and the view measures its scrolling body with both.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Open `path` the way a page load does: the address bar says it before the view first renders. */
async function visit(path: string): Promise<void> {
  window.history.replaceState(null, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <BrowserRouter>
          <Routes>
            {/* The two routes the app draws this view at: all tasks, and one of them. */}
            <Route path="/tasks" element={<TaskListView />} />
            <Route path="/tasks/:id" element={<TaskListView />} />
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

/** The click, the navigation and the effects it starts, each on a later tick. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const address = (): string => window.location.pathname + window.location.search;
const taskRows = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('.task-row')];
const click = async (el: Element): Promise<void> => {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await settle();
};
const press = async (key: string, init: KeyboardEventInit = {}): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
  });
  await settle();
};
const closePanel = async (): Promise<void> => {
  const close = container.querySelector('[aria-label="Close"]');
  expect(close, 'the detail panel’s close button').toBeTruthy();
  await click(close!);
};

describe('opening a task from a list', () => {
  it('writes the task’s own address, keeps the list behind it, and replaces rather than pushes', async () => {
    await visit('/tasks');
    expect(taskRows().map((r) => r.textContent)).toEqual([
      expect.stringContaining(FIRST.title),
      expect.stringContaining(SECOND.title),
    ]);
    // The bug this exists for: the address said `/tasks` while a task was open over it.
    const historyLength = window.history.length;
    const pushState = vi.spyOn(window.history, 'pushState');

    await click(taskRows()[0]);

    expect(address()).toBe(`/tasks/${FIRST.id}`);
    // Still the list behind the panel.
    expect(container.textContent).toContain(FIRST.title);
    expect(container.querySelector('.task-detail-panel')).toBeTruthy();
    expect(pushState).not.toHaveBeenCalled();
    expect(window.history.length).toBe(historyLength);
  });

  it('puts the list’s own address back when the panel closes', async () => {
    await visit('/tasks');
    const historyLength = window.history.length;
    const pushState = vi.spyOn(window.history, 'pushState');
    await click(taskRows()[0]);
    expect(address()).toBe(`/tasks/${FIRST.id}`);

    await closePanel();

    expect(address()).toBe('/tasks');
    expect(container.querySelector('.task-detail-panel')).toBeNull();
    expect(container.textContent).toContain(FIRST.title);
    expect(pushState).not.toHaveBeenCalled();
    expect(window.history.length).toBe(historyLength);
  });

});

describe('stepping down the list with the arrow keys', () => {
  it('moves the address with the cursor, replacing each time', async () => {
    await visit('/tasks');
    const historyLength = window.history.length;
    const pushState = vi.spyOn(window.history, 'pushState');

    await press('ArrowDown');

    expect(address()).toBe(`/tasks/${FIRST.id}`);
    await press('ArrowDown');
    expect(address()).toBe(`/tasks/${SECOND.id}`);

    expect(pushState).not.toHaveBeenCalled();
    expect(window.history.length).toBe(historyLength);
  });

  it('leaves the multi-selection alone, though the address changes under it', async () => {
    // The selection is scoped to the visible rows, and a panel opening does not change those —
    // so looking at a task must not silently drop what the user just checked.
    await visit('/tasks');
    await press('ArrowDown', { shiftKey: true });
    await press('ArrowDown', { shiftKey: true });
    expect(container.querySelectorAll('.task-row.checked').length).toBe(2);

    await click(taskRows()[0]);

    expect(address()).toBe(`/tasks/${FIRST.id}`);
    expect(container.querySelectorAll('.task-row.checked').length).toBe(2);
  });
});

describe('the list’s keys while one of its controls has focus', () => {
  /** A key as a browser delivers it to the focused element: keydown, then keyup, both bubbling. */
  const pressOn = async (el: HTMLElement, key: string): Promise<void> => {
    await act(async () => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
    });
    await settle();
  };
  const checkbox = (row: HTMLElement): HTMLElement => row.querySelector<HTMLElement>('[role="checkbox"]')!;
  const checked = (): boolean[] => taskRows().map((r) => r.classList.contains('checked'));

  it('Space with a task open checks that task, not the row whose checkbox has focus', async () => {
    // A native checkbox did not act on a Space whose keydown the list had taken; the checkbox drawn
    // as a span acts on the keyup, which would also check (or uncheck) the focused row.
    await visit('/tasks');
    await click(taskRows()[0]);
    expect(address()).toBe(`/tasks/${FIRST.id}`);
    checkbox(taskRows()[1]).focus();

    await pressOn(checkbox(taskRows()[1]), ' ');

    expect(checked()).toEqual([true, false]);
    await pressOn(checkbox(taskRows()[1]), ' ');
    expect(checked()).toEqual([false, false]);
  });

  it('Space on the open task’s own checkbox checks it once', async () => {
    await visit('/tasks');
    await click(taskRows()[0]);
    checkbox(taskRows()[0]).focus();

    await pressOn(checkbox(taskRows()[0]), ' ');

    expect(checked()).toEqual([true, false]);
    expect(checkbox(taskRows()[0]).getAttribute('aria-checked')).toBe('true');
  });

  it('Space with no task open is the focused checkbox’s own', async () => {
    await visit('/tasks');
    checkbox(taskRows()[1]).focus();

    await pressOn(checkbox(taskRows()[1]), ' ');

    expect(checked()).toEqual([false, true]);
  });

});
