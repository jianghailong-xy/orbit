// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WIKI_SEARCH_PLACEHOLDER } from '../lib/wiki';
import {
  SEARCH_FOOT_SEARCHING,
  SEARCH_PLACEHOLDER,
  WIKI_FOOT_IDLE,
  WIKI_FOOT_SEARCHING,
  SessionSearch,
  openSessionSearch,
  openWikiSearch,
  setSessionSearchScope,
  wikiEmpty,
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
    url.startsWith('/api/wiki/search') ? okJson(wikiAnswer) : url.startsWith('/api/sessions/search') ? okJson(sessionAnswer) : okJson({}),
  );
  vi.stubGlobal('fetch', fetchMock);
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
  at = useLocation().pathname;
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
  it('opens the palette over the wiki alone, unscoped, and asks nothing until something is typed', async () => {
    setSessionSearchScope({ folderId: 'f', name: 'Release' });
    await mount(openWikiSearch);
    expect(document.querySelector('.ssearch-input')?.getAttribute('placeholder')).toBe(WIKI_SEARCH_PLACEHOLDER);
    expect(document.querySelector('.ssearch-scope')).toBeNull();
    expect(texts('.ssearch-foot')[0]).toContain(WIKI_FOOT_IDLE);
    expect(asked('/api/wiki/search')).toEqual([]);
    expect(asked('/api/sessions/search')).toEqual([]);
    expect(inDoc('.ssearch-row')).toHaveLength(0);
    expect(inDoc('.ssearch-empty')).toHaveLength(0);
  });

  it('asks the wiki and never the sessions, and draws entries only', async () => {
    await mount(openWikiSearch);
    await type('exit');
    expect(asked('/api/sessions/search')).toEqual([]);
    // The wiki's read asks for where an entry lives, because this caller opens what it finds.
    expect(asked('/api/wiki/search').at(-1)).toMatch(/[?&]include=space,topics$/u);
    const rows = inDoc('.ssearch-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('EXECUTABLE judges by exit code and records nothing');
    expect(texts('.ssearch-foot')[0]).toContain(WIKI_FOOT_SEARCHING);
  });

  it('says what a wiki row is: its kind, its trust, its topic and its anchor check', async () => {
    await mount(openWikiSearch);
    await type('exit');
    const row = inDoc('.ssearch-row')[0];
    expect(row.querySelector('.wk-kind')).not.toBeNull();
    expect(row.querySelector('.tdp-badge')?.textContent).toBe('Confirmed');
    expect(row.querySelector('.ssearch-workspace')?.textContent).toBe('Decision');
    expect(row.querySelector('.ssearch-meta')?.textContent).toContain('tasks-and-dispatch');
    expect(row.querySelector('.wk-anchor')?.textContent).toBe('4db4f9f');
  });

  it('opens an entry at its own page', async () => {
    await mount(openWikiSearch);
    await type('exit');
    await act(async () => {
      inDoc('.ssearch-row')[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // `/wiki/<space>/e/<id>` — both halves, which is what the space's slug was asked for.
    expect(at).toBe(`/wiki/orbit/e/${ENTRY}`);
  });

  it('says so when nothing matches', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/wiki/search') ? okJson({ q: 'zzz', semantic: false, hits: [] }) : okJson({}),
    );
    await mount(openWikiSearch);
    await type('zzz');
    expect(texts('.ssearch-empty')).toEqual([wikiEmpty('zzz')]);
  });
});
