// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeId } from '../lib/idCodec';
import { ProjectDetailPage } from './ProjectsPage';

// The start card's own reads are its own suite's; here only where its "View tasks" goes.
vi.mock('../components/StartProjectCard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ProjectStartDialog: ({ onViewTasks }: { onViewTasks?: () => void }) => (
    <button type="button" data-testid="view-tasks" onClick={onViewTasks} />
  ),
}));

/** The project page's pinned bar: Back in every state, and the name once the large title is behind it. */
const P1 = '11111111-1111-4111-8111-111111111111';
const TITLE = 'Walk through the pages';
const DOCUMENT = {
  id: P1,
  title: TITLE,
  goal: 'Ship it',
  instructions: null,
  acceptanceCriteriaItems: [],
  status: 'OPEN',
  startedAt: '2026-01-01T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  _count: { tasks: 0 },
  tasksByStatus: {},
};

type Observer = { cb: IntersectionObserverCallback; options?: IntersectionObserverInit; target?: Element };
let observers: Observer[];
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  observers = [];
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {},
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class {
    record: Observer;
    constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.record = { cb, options };
      observers.push(this.record);
    }
    observe(target: Element) { this.record.target = target; }
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

async function mount(project: () => Promise<Response>): Promise<void> {
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    url === `/api/projects/${encodeId(P1)}`
      ? project()
      : ({ ok: false, status: 500, statusText: 'Error', json: async () => ({ message: 'unstubbed' }) } as Response)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  container = document.createElement('div');
  container.className = 'app-view--doc';
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/projects/${encodeId(P1)}`]}>
          <Routes><Route path="/projects/:id" element={<ProjectDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
}

const back = () => container.querySelector('.project-detail-topbar > a')?.textContent;
const small = () => container.querySelector('.project-detail-topbar-title');

describe('the project page’s pinned bar', () => {
  it('holds Back alone while the project loads', async () => {
    await mount(() => new Promise<Response>(() => {}));
    expect(back()).toBe('← Back');
    expect(small()).toBeNull();
  });

  it('holds Back alone when the project could not be loaded', async () => {
    await mount(async () => ({ ok: false, status: 404, statusText: 'Error', json: async () => ({ message: 'gone' }) } as Response));
    expect(container.textContent).toContain('gone');
    expect(back()).toBe('← Back');
    expect(small()).toBeNull();
  });

  it('shows the name only while the large title is behind it', async () => {
    await mount(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(DOCUMENT) } as Response));
    expect(back()).toBe('← Back');
    expect(small()!.textContent).toBe(TITLE);
    expect(small()!.getAttribute('aria-hidden')).toBe('true');
    expect(small()!.classList.contains('is-shown')).toBe(false);

    const watch = observers.find((o) => o.target?.matches('h2.page-title'))!;
    expect(watch.options?.root).toBe(container);
    const report = (isIntersecting: boolean) => act(async () => {
      watch.cb([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    await report(false);
    expect(small()!.classList.contains('is-shown')).toBe(true);
    await report(true);
    expect(small()!.classList.contains('is-shown')).toBe(false);
  });

  it('pins at the scroller’s edge, and jumps stop clear of it', () => {
    const css = readFileSync('src/index.css', 'utf8');
    // Minus `.app-view--doc`'s own top padding, on a desktop and below the drawer breakpoint.
    expect(css).toMatch(/\n\.app-view--doc \{[^}]*padding: 24px 32px;/);
    expect(css).toMatch(/\n\.project-detail-topbar \{\s*position: sticky;\s*top: -24px;[^}]*height: 46px;/);
    expect(css).toMatch(/\n  \.app-view--doc,\s*\.wk-chat-host--doc \{\s*padding: 16px;/);
    expect(css).toMatch(/@media \(max-width: 960px\) \{\s*\.project-detail-topbar \{\s*top: -16px;/);
    expect(css).toMatch(/\.app-view--doc:has\(\.project-detail-topbar\) \{\s*scroll-padding-top: 46px;/);
  });

  it('scrolls the start card’s View tasks to something with a box of its own', async () => {
    await mount(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ...DOCUMENT, startedAt: null }) } as Response));
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
    try {
      await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="view-tasks"]')!.click());
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
    // A page block is `display: contents`: scrolling to one moves nothing.
    expect(scrolled.map((el) => el.id)).toEqual(['project-tasks']);
  });
});
