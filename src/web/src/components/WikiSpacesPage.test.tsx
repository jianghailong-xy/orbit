// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WikiSpaceRow } from '../lib/wiki';
import { WikiPage } from '../pages/WikiPage';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: () => new Promise(() => undefined),
}));

const makeSpace = (over: Partial<WikiSpaceRow> & Pick<WikiSpaceRow, 'id' | 'slug'>): WikiSpaceRow => ({
  title: over.slug,
  repoUrlNorm: `github.com/orbit/${over.slug}`,
  rootCommitSha: 'b'.repeat(40),
  settings: { push: true, autoAcceptReinforce: true, maintenance: { enabled: true } },
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
  pendingOps: 0,
  planWaiting: 0,
  chatWaiting: 0,
  workspaceIds: [],
  docs: { written: 10, total: 10 },
  ...over,
});

const SPACES: WikiSpaceRow[] = [
  makeSpace({
    id: '2zwQZ2hd93IvLb59t6pDl',
    slug: 'orbit',
    pendingOps: 2,
    docs: { written: 35, total: 35 },
    updatedAt: '2026-12-19T10:00:00.000Z',
  }),
  makeSpace({
    id: '2zwQZ2hd93IvLb59t6pDm',
    slug: 'wikova',
    pendingOps: 4,
    planWaiting: 1,
    docs: { written: 28, total: 28 },
    updatedAt: '2026-12-20T11:00:00.000Z',
  }),
  makeSpace({
    id: '2zwQZ2hd93IvLb59t6pDn',
    slug: 'orbit-mobile',
    pendingOps: 3,
    chatWaiting: 1,
    docs: { written: 14, total: 20 },
    updatedAt: '2026-12-20T08:00:00.000Z',
  }),
  makeSpace({
    id: '2zwQZ2hd93IvLb59t6pDo',
    slug: 'orbit-docs',
    docs: { written: 18, total: 18 },
    updatedAt: '2026-12-17T10:00:00.000Z',
  }),
  makeSpace({
    id: '2zwQZ2hd93IvLb59t6pDp',
    slug: 'billing-service',
    settings: { push: true, autoAcceptReinforce: true, maintenance: { enabled: false } },
    docs: null,
    updatedAt: '2026-12-14T10:00:00.000Z',
  }),
];

let container: HTMLDivElement;
let root: Root | null = null;
let at = '';

function Where() {
  at = useLocation().pathname;
  return null;
}

async function visit(
  path: string,
  { spaces = SPACES, trashed = 0 }: { spaces?: WikiSpaceRow[]; trashed?: number } = {},
) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['wiki', 'spaces'], spaces);
  client.setQueryData(
    ['wiki', 'trash'],
    {
      spaces: Array.from({ length: trashed }, (_, i) => ({
        id: `trash-${i}`,
        slug: `old-${i}`,
        title: `old-${i}`,
        repoUrlNorm: null,
        entries: 0,
        docsWritten: 0,
        deletedAt: '2026-12-18T00:00:00.000Z',
        purgeAt: '2027-01-17T00:00:00.000Z',
      })),
    },
  );
  for (const row of spaces) client.setQueryData(['wiki', 'space', row.id], row);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Where />
          <Routes>
            <Route path="/wiki" element={<WikiPage route="home" />} />
            <Route path="/wiki/:space" element={<WikiPage route="home" />} />
            <Route path="/wiki/:space/activity" element={<span data-page="activity" />} />
            <Route path="/settings/wikis/:space" element={<span data-page="settings" />} />
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => (el as HTMLElement).click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};

describe('the /wiki directory page (Option A + Variant 1)', () => {
  it('groups wikis into Waiting on you (highest waiting first) and All wikis, matching the total waiting count', async () => {
    await visit('/wiki', { trashed: 1 });
    expect(container.querySelector('.wk-index-head h1')?.textContent).toBe('Wiki');

    const sections = [...container.querySelectorAll('.wk-index-section')];
    expect(sections).toHaveLength(2);
    expect(sections[0].querySelector('.wk-index-sec-head')?.textContent).toContain('Waiting on you');
    expect(sections[0].querySelector('.wk-index-sec-head')?.textContent).toContain('3 wikis · 11 items');

    const waitingNames = [...sections[0].querySelectorAll('.wk-dir-row-name')].map((n) => n.textContent);
    expect(waitingNames).toEqual(['wikova', 'orbit-mobile', 'orbit']);

    const waitingBadges = [...sections[0].querySelectorAll('.wk-dir-row-badge')].map((n) => n.textContent);
    expect(waitingBadges).toEqual(['5', '4', '2']);

    expect(sections[0].textContent).toContain('4 proposals · 1 plan');
    expect(sections[0].textContent).toContain('3 proposals · 1 chat');
    expect(sections[0].textContent).toContain('14 of 20 written');

    const restNames = [...sections[1].querySelectorAll('.wk-dir-row-name')].map((n) => n.textContent);
    expect(restNames).toEqual(['orbit-docs', 'billing-service']);
    expect(sections[1].textContent).toContain('No documents yet');
    expect(sections[1].textContent).toContain('Maintenance off');

    expect(container.querySelector('.wk-index-foot')?.textContent).toContain('5 wikis · 95 documents written');
    expect(container.querySelector('.wk-index-trash')?.textContent).toContain('Trash (1)');
  });

  it('opens a wiki on row click, opens Activity on badge click, and exposes Settings in the row menu', async () => {
    await visit('/wiki');

    await click(container.querySelector('.wk-dir-row-link'));
    expect(at).toBe('/wiki/wikova');
    // Inside a wiki, ← All wikis links back to /wiki.
    const back = container.querySelector('.wk-rail-top .wk-all-wikis-back');
    expect(back?.getAttribute('href')).toBe('/wiki');
    expect(back?.textContent).toContain('All wikis');

    await click(back);
    expect(at).toBe('/wiki');

    await click(container.querySelector('.wk-dir-row-badge'));
    expect(at).toBe('/wiki/wikova/activity');
  });

  it('opens Settings from the row overflow menu', async () => {
    await visit('/wiki');
    await click(container.querySelector('.wk-dir-row-more'));
    const settingsItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === 'Settings');
    await click(settingsItem);
    expect(at).toBe('/settings/wikis/wikova');
  });

  it('keeps the directory page even for a single wiki (without redundant section headers) and hides Trash at zero', async () => {
    await visit('/wiki', { spaces: [SPACES[0]], trashed: 0 });
    expect(container.querySelector('.wk-index-page')).not.toBeNull();
    expect(container.querySelectorAll('.wk-dir-row')).toHaveLength(1);
    expect(container.querySelector('.wk-index-sec-head')).toBeNull();
    expect(container.querySelector('.wk-index-trash')).toBeNull();
  });
});
