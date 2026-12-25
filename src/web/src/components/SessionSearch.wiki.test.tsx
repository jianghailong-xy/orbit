// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WIKI_SEARCH_PLACEHOLDER } from '../lib/wiki';
import { WIKI_SEARCH_ALL_PLACEHOLDER } from '../lib/wikiSpace';
import {
  SEARCH_FOOT_SEARCHING,
  SEARCH_PLACEHOLDER,
  WIKI_FOOT_IDLE,
  WIKI_FOOT_PATH,
  WIKI_FOOT_SHORT,
  WIKI_SEARCH_FAILED,
  WIKI_SEARCH_RETRY,
  SessionSearch,
  openSessionSearch,
  openWikiSearch,
  setSessionSearchScope,
  wikiEmpty,
  wikiEmptyIn,
  wikiFootFound,
  wikiShowAll,
} from './SessionSearch';

/**
 * ⌘K lists sessions only; the Wiki page's search line opens the same palette over the wiki alone.
 *
 * Held down here: ⌘K never asks `/api/wiki/search` nor draws an entry, and the wiki palette never
 * asks `/api/sessions/search` nor draws a session. A wiki hit is not a `SessionSearchHit` and is not
 * drawn as one (design §6: the endpoint exists for exactly that).
 */

const ENTRY = '34UDFnrgM4q5oGQloG3uq';
const SESSION_ID = '01a0d1f2-3a44-7c11-9b02-5f6e7d8c9a10';

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let at: string;

const okJson = (body: unknown) =>
  ({ ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

const wikiAnswer = {
  q: 'exit',
  semantic: false,
  hits: [
    {
      id: ENTRY,
      kind: 'decision',
      title: 'EXECUTABLE judges by exit code and records nothing',
      summary: 'A command settles a task.',
      trust: 'confirmed',
      anchorState: 'verified',
      anchorCheckedRef: '4db4f9f0c1a2b3d4e5f60718293a4b5c6d7e8f90',
      match: ['keyword'],
      score: 0.03,
      spaceSlug: 'orbit',
      topics: ['tasks-and-dispatch'],
    },
  ],
};

const sessionAnswer = {
  q: 'exit',
  contentSearched: true,
  total: 1,
  hits: [
    {
      id: SESSION_ID,
      title: 'Orbit：给任务加优先级，让派发器尊重它',
      status: 'RUNNING',
      runStatus: 'RUNNING',
      runState: 'RUNNING',
      sessionState: 'RUNNING',
      lifecycleState: 'OPEN',
      matchField: 'message',
      snippet: '…exit -1 is compared literally…',
      agent: { id: 'w', name: 'orbit' },
    },
  ],
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  fetchMock = vi.fn(async (url: string) =>
    url.startsWith('/api/wiki/search') ? okJson(wikiAnswer) : url.startsWith('/api/sessions/search') ? okJson(sessionAnswer) : url.startsWith('/api/wiki/spaces') ? okJson([]) : okJson({}),
  );
  vi.stubGlobal('fetch', fetchMock);
  // jsdom has no layout, and the arrows scroll the lit row into view.
  Element.prototype.scrollIntoView = () => {};
  setSessionSearchScope(null);
  at = '';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function LocationProbe() {
  const { pathname, hash } = useLocation();
  at = pathname + hash;
  return null;
}

async function mount(open: () => void = openSessionSearch) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
        <MemoryRouter>
          <LocationProbe />
          <Routes>
            <Route path="*" element={<SessionSearch />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await act(async () => open());
}

/** Type into the field and let the palette's own debounce (200ms) elapse. */
async function type(value: string) {
  const input = document.querySelector('.ssearch-input') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 260)));
  for (let tick = 0; tick < 3; tick += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

// From `document`, not the mount container: the palette is a dialog, which portals itself onto the
// body.
const inDoc = (selector: string) => [...document.querySelectorAll(selector)];
const texts = (selector: string) => inDoc(selector).map((node) => node.textContent ?? '');

const asked = (prefix: string) => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith(prefix));

describe('⌘K lists sessions only', () => {
  it('asks the sessions and never the wiki, and draws no entry', async () => {
    await mount();
    expect(document.querySelector('.ssearch-input')?.getAttribute('placeholder')).toBe(SEARCH_PLACEHOLDER);
    await type('exit');
    expect(asked('/api/sessions/search').length).toBeGreaterThan(0);
    expect(asked('/api/wiki/search')).toEqual([]);
    const rows = inDoc('.ssearch-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Orbit：给任务加优先级，让派发器尊重它');
    expect(rows[0].querySelector('.wk-kind')).toBeNull();
    expect(texts('.ssearch-foot')[0]).toContain(SEARCH_FOOT_SEARCHING);
  });
});

describe('the Wiki page’s search line', () => {
  it('opened from no wiki, is over every wiki, whatever folder the session list is on, and asks nothing until something is typed', async () => {
    setSessionSearchScope({ folderId: 'f', name: 'Release' });
    await mount(() => openWikiSearch());
    expect(document.querySelector('.ssearch-input')?.getAttribute('placeholder')).toBe(WIKI_SEARCH_ALL_PLACEHOLDER);
    expect(document.querySelector('.ssearch-scope')).toBeNull();
    expect(texts('.ssearch-foot')[0]).toContain(WIKI_FOOT_IDLE);
    expect(asked('/api/wiki/search')).toEqual([]);
    expect(asked('/api/sessions/search')).toEqual([]);
    expect(inDoc('.ssearch-row')).toHaveLength(0);
    expect(inDoc('.ssearch-empty')).toHaveLength(0);
  });

  it('asks the wiki and never the sessions, and draws entries only', async () => {
    await mount(() => openWikiSearch());
    await type('exit');
    expect(asked('/api/sessions/search')).toEqual([]);
    // The wiki's read asks for where an entry lives, because this caller opens what it finds.
    expect(asked('/api/wiki/search').at(-1)).toMatch(/[?&]include=space,topics,docs$/u);
    const rows = inDoc('.ssearch-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('EXECUTABLE judges by exit code and records nothing');
    expect(texts('.ssearch-foot')[0]).toContain(wikiFootFound(1));
  });

  it('says what a wiki row is: its kind, its trust, its topic and its anchor check', async () => {
    await mount(() => openWikiSearch());
    await type('exit');
    const row = inDoc('.ssearch-row')[0];
    expect(row.querySelector('.wk-kind')).not.toBeNull();
    expect(row.querySelector('.tdp-badge')?.textContent).toBe('Confirmed');
    expect(row.querySelector('.ssearch-workspace')?.textContent).toBe('Decision');
    expect(row.querySelector('.ssearch-meta')?.textContent).toContain('tasks-and-dispatch');
    expect(row.querySelector('.wk-anchor')?.textContent).toBe('4db4f9f');
  });

  it('opens an entry at its own page', async () => {
    await mount(() => openWikiSearch());
    await type('exit');
    await act(async () => {
      inDoc('.ssearch-row')[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // `/wiki/<space>/e/<id>` — both halves, which is what the space's slug was asked for.
    expect(at).toBe(`/wiki/orbit/e/${ENTRY}`);
  });

  it('says so when nothing matches', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/wiki/search') ? okJson({ q: 'zzz', semantic: false, hits: [] }) : url.startsWith('/api/wiki/spaces') ? okJson([]) : okJson({}),
    );
    await mount(() => openWikiSearch());
    await type('zzz');
    expect(texts('.ssearch-empty')).toEqual([wikiEmpty('zzz')]);
  });
});

describe('a search opened inside one wiki', () => {
  const SCOPE = { spaceId: 'sp-orbit', name: 'orbit' };
  const SPACES = [
    { id: 'sp-orbit', slug: 'orbit', title: 'Orbit', repoUrlNorm: 'github.com/acme/orbit' },
    { id: 'sp-billing', slug: 'billing', title: 'Billing', repoUrlNorm: 'github.com/acme/billing' },
  ];
  /** The wiki answers `search`; the spaces list is `spaces`. */
  const answer = (search: (url: string) => Response, spaces: unknown = SPACES) =>
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/wiki/search') ? search(url) : url.startsWith('/api/wiki/spaces') ? okJson(spaces) : okJson({}),
    );
  const none = () => okJson({ q: 'zzz', semantic: false, hits: [] });
  const press = (key: string) =>
    act(async () => {
      document.querySelector('.ssearch-input')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

  it('asks that wiki alone, under a chip with its name, and names no wiki on the rows', async () => {
    answer(() => okJson(wikiAnswer));
    await mount(() => openWikiSearch(SCOPE));
    expect(document.querySelector('.ssearch-scope-name')?.textContent).toBe('orbit');
    expect(document.querySelector('.ssearch-input')?.getAttribute('placeholder')).toBe(WIKI_SEARCH_PLACEHOLDER);
    await type('exit');
    expect(asked('/api/wiki/search').every((url) => url.includes('&space=sp-orbit&'))).toBe(true);
    expect(inDoc('.ssearch-row')).toHaveLength(1);
    expect(document.querySelector('.ssearch-wiki')).toBeNull();
  });

  it('widens to every wiki by the chip’s x, keeping the query, and then names each row’s wiki', async () => {
    answer(() => okJson(wikiAnswer));
    await mount(() => openWikiSearch(SCOPE));
    await type('exit');
    await act(async () => {
      document.querySelector('.ssearch-scope-remove')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(document.querySelector('.ssearch-scope')).toBeNull();
    expect(asked('/api/wiki/search').at(-1)).toBe('/api/wiki/search?q=exit&include=space,topics,docs');
    expect(document.querySelector('.ssearch-wiki')?.textContent?.trim()).toBe('orbit');
  });

  it('widens by Backspace in an empty field', async () => {
    await mount(() => openWikiSearch(SCOPE));
    await press('Backspace');
    expect(document.querySelector('.ssearch-scope')).toBeNull();
  });

  it('offers every wiki when this one has nothing, and Enter takes the offer', async () => {
    answer((url) => (url.includes('space=sp-orbit') ? none() : okJson(wikiAnswer)));
    await mount(() => openWikiSearch(SCOPE));
    await type('exit');
    expect(texts('.ssearch-empty')).toEqual([wikiEmptyIn('orbit', 'exit')]);
    expect(texts('.ssearch-action')).toEqual([WIKI_SEARCH_ALL_PLACEHOLDER]);
    await press('Enter');
    await settle();
    expect(document.querySelector('.ssearch-scope')).toBeNull();
    expect(texts('.ssearch-title')).toEqual(['EXECUTABLE judges by exit code and records nothing']);
  });

  it('offers nothing wider when this is the only wiki', async () => {
    answer(none, SPACES.slice(0, 1));
    await mount(() => openWikiSearch(SCOPE));
    await type('zzz');
    expect(texts('.ssearch-empty')).toEqual([wikiEmptyIn('orbit', 'zzz')]);
    expect(inDoc('.ssearch-action')).toHaveLength(0);
  });

  it('says a failed search failed, not that nothing matched, and Enter asks again', async () => {
    let down = true;
    answer(() => (down ? ({ ok: false, status: 500, text: async () => '{}', json: async () => ({}) } as unknown as Response) : okJson(wikiAnswer)));
    await mount(() => openWikiSearch(SCOPE));
    await type('exit');
    expect(texts('.ssearch-empty')).toEqual([WIKI_SEARCH_FAILED]);
    expect(texts('.ssearch-action')).toEqual([WIKI_SEARCH_RETRY]);
    expect(document.querySelector('.ssearch-foot [role="status"]')?.textContent).toBe(WIKI_SEARCH_FAILED);
    down = false;
    await press('Enter');
    await settle();
    expect(inDoc('.ssearch-empty')).toHaveLength(0);
    expect(texts('.ssearch-title')).toEqual(['EXECUTABLE judges by exit code and records nothing']);
  });

  it('points the field at the lit option for a screen reader', async () => {
    answer(() => okJson(wikiAnswer));
    await mount(() => openWikiSearch(SCOPE));
    await type('exit');
    const lit = document.getElementById(document.querySelector('.ssearch-input')!.getAttribute('aria-activedescendant')!);
    expect(lit?.getAttribute('role')).toBe('option');
    expect(lit?.getAttribute('aria-selected')).toBe('true');
    expect(lit?.closest('[role="listbox"]')).not.toBeNull();
  });

  it('forgets the wiki when the all-wikis page opens it next', async () => {
    await mount(() => openWikiSearch(SCOPE));
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await act(async () => openWikiSearch());
    expect(document.querySelector('.ssearch-scope')).toBeNull();
  });
});

describe('the documents in the wiki palette', () => {
  const section = (n: number) => ({
    spaceSlug: 'orbit', docSlug: 'session-runtime', docTitle: 'Session runtime', sectionKey: `s${n}`, sectionTitle: `Part ${n}`,
    snippet: `Part ${n} says the lease ends at expiry.`,
  });
  const answer = (docs: unknown, entries: unknown[] = wikiAnswer.hits) =>
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/wiki/search') ? okJson({ q: 'expiry lease', semantic: false, hits: entries, docs }) : url.startsWith('/api/wiki/spaces') ? okJson([]) : okJson({}),
    );
  const found = (n: number, total = n) => ({ searched: true, total, hits: Array.from({ length: n }, (_, i) => section(i)) });
  const press = (key: string) =>
    act(async () => {
      document.querySelector('.ssearch-input')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });

  it('come before the entries, each word of the query marked, and open at the section', async () => {
    answer(found(2));
    await mount(() => openWikiSearch({ spaceId: 'sp', name: 'orbit' }));
    await type('expiry lease');
    expect(texts('.ssearch-group')).toEqual(['Documents 2', 'Entries 1']);
    expect(texts('.ssearch-title')).toEqual(['Session runtime › Part 0', 'Session runtime › Part 1', wikiAnswer.hits[0].title]);
    expect([...inDoc('.ssearch-row')[0].querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['lease', 'expiry']);
    expect(document.querySelector('.ssearch-foot [role="status"]')?.textContent).toBe('2 sections · 1 entry');
    await press('ArrowDown');
    await press('Enter');
    expect(at).toBe('/wiki/orbit/d/session-runtime#sec-s1');
  });

  it('show five and open the rest in place, from the keyboard, with the entries still reachable below', async () => {
    answer(found(20, 34));
    await mount(() => openWikiSearch());
    await type('expiry lease');
    expect(inDoc('.ssearch-snippet')).toHaveLength(5);
    expect(texts('.ssearch-more').map((text) => text.trim())).toEqual([wikiShowAll(20, 34)]);
    expect(document.querySelector('.ssearch-foot [role="status"]')?.textContent).toBe('Top 20 of 34 sections · 1 entry');
    for (let i = 0; i < 5; i += 1) await press('ArrowDown');
    await press('Enter');
    expect(inDoc('.ssearch-snippet')).toHaveLength(20);
    expect(inDoc('.ssearch-more')).toHaveLength(0);
    // The selection is on the first row that was hidden.
    expect(document.querySelector('.ssearch-row.active .ssearch-title')?.textContent).toBe('Session runtime › Part 5');
    for (let i = 0; i < 15; i += 1) await press('ArrowDown');
    await press('Enter');
    expect(at).toBe(`/wiki/orbit/e/${ENTRY}`);
  });

  it('leave no heading behind when only the other group has results, and are not "nothing" on their own', async () => {
    answer(found(1), []);
    await mount(() => openWikiSearch());
    await type('expiry lease');
    expect(texts('.ssearch-group')).toEqual(['Documents 1']);
    expect(inDoc('.ssearch-empty')).toHaveLength(0);
    expect(document.querySelector('.ssearch-foot [role="status"]')?.textContent).toBe('1 section');
  });

  it('say when they were not searched', async () => {
    answer({ searched: false, total: 0, hits: [] });
    await mount(() => openWikiSearch());
    await type('db');
    expect(document.querySelector('.ssearch-foot [role="status"]')?.textContent).toBe(WIKI_FOOT_SHORT);
    await type('src/web/src');
    expect(document.querySelector('.ssearch-foot [role="status"]')?.textContent).toBe(WIKI_FOOT_PATH);
  });
});
