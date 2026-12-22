// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiChatDraftView, WikiPlanVersion } from '@orbit/shared';
import { WikiDraftCard, WikiDraftCardCtx, type WikiDraftCardHost } from './WikiDraftCard';
import { WikiPlanPreviewPage } from './WikiPlanPreview';
import { WikiContentsProvider, WikiDirectory } from './WikiDirectory';
import { wikiPlanDirectory, wikiPlanDirFoldLine, wikiPlanFoldLine, wikiPlanMapTicks, wikiPlanPreview, wikiPlanPreviewBlocks, wikiPlanPreviewChips, wikiPlanTextDiff, wikiPlanTree, wikiPlanTreeFoldLine } from '../lib/wikiPlanPreview';

/**
 * A plan card's change laid over its version (board docs/mocks/wiki-plan-change-diff): the rows and stops the page and
 * the card draw (② ③), the card's counts and outline with Preview in wiki, and the page's Next, Keep, Drop — a Drop the
 * plan's gate refuses stays undecided, with its reason — and the Apply that leaves the dropped changes out (④).
 */

const SPACE = '0196f000-0000-7000-8000-000000000001';
const sec = (key: string, title: string, covers = `${title}.`) => ({ id: key, key, position: 0, title, kind: 'concept' as const, covers, length: 1000, sources: { docs: [], code: [], contracts: [], sessions: null }, extra: {} });
const input = (key: string, title: string, covers = `${title}.`) => ({ key, title, kind: 'concept' as const, covers, length: 1000, sources: { docs: [], code: [], contracts: [], sessions: null } });

/** 3.1 as version 4 has it: an overview, the old state machine, transport, delivery and Resume. */
const BASE = {
  version: 4,
  categories: [{ key: 'runtime', title: 'Runtime', question: '', forAgents: false, extra: {} }],
  docs: [{
    id: 'd', position: 0, category: 'runtime', slug: 'run', title: 'Session runtime', question: 'Which runState?', audience: ['Server'], scopeIn: [], scopeOut: [],
    length: { min: 1000, max: 9000 }, protected: false, extra: {},
    sections: [sec('s1', 'Overview', 'Bounds. Lists the runState machine.'), sec('s2', 'Old states'), sec('s3', 'Transport'), sec('s4', 'Delivery'), sec('s5', 'Resume', 'When INTERRUPTED, resume.')],
  }],
} as unknown as WikiPlanVersion;

/** The change: §1's covers, §2 replaced by two sections, Resume's covers; the question too. */
const CHANGE: NonNullable<WikiChatDraftView['change']> = {
  baseVersion: 4,
  version: null,
  docs: [{
    slug: 'run', title: 'Session runtime', number: '3.1', added: false, category: { key: 'runtime', title: 'Runtime', opens: false }, fields: ['question'],
    sections: [
      { key: 's1', title: 'Overview', number: 1, edit: 'changed', fields: ['covers'], covers: 'Bounds. Lists the state model.' },
      { key: 's6', title: 'State model', number: 2, edit: 'added', fields: [], covers: 'State model.' },
      { key: 's7', title: 'Three phases', number: 3, edit: 'added', fields: [], covers: 'Three phases.' },
      { key: 's5', title: 'Resume', number: 6, edit: 'changed', fields: ['covers'], covers: 'When released, resume.' },
      { key: 's2', title: 'Old states', number: 2, edit: 'removed', fields: [], covers: null },
    ],
  }],
  moves: [],
  draft: {
    categories: [],
    docs: [{
      category: 'runtime', slug: 'run', title: 'Session runtime', question: 'Which facts decide it?', audience: ['Server'], scopeIn: [], scopeOut: [], length: { min: 1000, max: 9000 },
      sections: [input('s1', 'Overview', 'Bounds. Lists the state model.'), input('s6', 'State model'), input('s7', 'Three phases'), input('s3', 'Transport'), input('s4', 'Delivery'), input('s5', 'Resume', 'When released, resume.')],
    }],
  },
  dropped: [],
};

describe('wikiPlanPreview', () => {
  it('lays the change over its version: the new order, the removal where it stood, the kept run folded, the stops', () => {
    const preview = wikiPlanPreview(BASE, CHANGE)!;
    const doc = preview.docs[0]!;
    expect(doc.rows.map((row) => `${row.kind} ${row.title} ${row.number ?? '-'}/${row.was ?? '-'}`)).toEqual([
      'changed Overview 1/1', 'removed Old states -/2', 'added State model 2/-', 'added Three phases 3/-',
      'same Transport 4/3', 'same Delivery 5/4', 'changed Resume 6/5',
    ]);
    expect(preview.stops.map((stop) => [stop.label, stop.ids])).toEqual([
      ['3.1 document fields', ['doc:run']],
      ['3.1 §1 changed', ['sec:run:s1']],
      ['3.1 §2 removed', ['sec:run:s2']],
      ['3.1 §2–3 added', ['sec:run:s6', 'sec:run:s7']],
      ['3.1 §6 changed', ['sec:run:s5']],
    ]);
    expect(preview.counts).toEqual({ added: 2, removed: 1, changed: 2, moved: 0, renumbered: 3, fields: 1, categories: 0 });
    expect(preview.fieldNames).toEqual(['question']);
    const fold = wikiPlanPreviewBlocks(doc.rows).find((block) => 'fold' in block) as { fold: typeof doc.rows };
    expect(wikiPlanFoldLine(fold.fold)).toBe('2 unchanged, were §3–§4');
  });

  it('compares by sentence, and a dot inside a name ends none', () => {
    const rows = wikiPlanTextDiff('Reads session.status first. Then v1.2 stops。好。', 'Reads session.status first. Then v1.3 stops。好。');
    expect(rows.map((row) => row.text)).toEqual(['Reads session.status first.', 'Then v1.2 stops。', 'Then v1.3 stops。', '好。']);
  });

  it('a long document shares ticks, each wearing its most telling kind', () => {
    const rows = wikiPlanPreview(BASE, CHANGE)!.docs[0]!.rows;
    expect(wikiPlanMapTicks(rows, 3)).toEqual(['removed', 'added', 'changed']);
    expect(wikiPlanMapTicks(rows)).toHaveLength(7);
  });

  it('is null for a change without its draft (an older server)', () => {
    expect(wikiPlanPreview(BASE, { ...CHANGE, draft: undefined })).toBeNull();
  });
});

// ── The card and the page, over a fake API ─────────────────────────────────────────────────────────

let card: WikiChatDraftView;
let writes: Array<{ path: string; body: Record<string, unknown> }>;
/** The check answers this refusal when it drops one of these ids. */
let refuseDropOf: string | null;

const reply = (status: number, body: unknown): Response =>
  ({ ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  const path = url.split('?')[0]!;
  if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    writes.push({ path, body });
    if (path.endsWith('/check')) {
      if (refuseDropOf && (body.dropped as string[]).includes(refuseDropOf)) {
        return reply(422, { code: 'WIKI_PLAN_GATE', message: 'the plan cannot take this change without it', errors: [{ path: 'docs[0].length', message: '3.1 would be over its length' }] });
      }
      return reply(200, { ok: true });
    }
    card = { ...card, state: path.endsWith('/discard') ? 'discarded' : 'applied' };
    return reply(200, { replayed: false, draft: card });
  }
  if (path === '/api/wiki/chat-drafts/D1') return reply(200, card);
  if (path === `/api/wiki/spaces/${SPACE}/plan/versions/4`) return reply(200, BASE);
  return reply(404, { message: `${url} is not in this fixture` });
}

const draft = (): WikiChatDraftView => ({
  id: 'D1', sessionId: 'S1', kind: 'plan', state: 'draft', label: 'Plan change', rationale: 'The redesign is in main.',
  ops: [], sections: [], rewrites: [], similar: [], tainted: false, replaces: null, replacedBy: null, decision: null, decidedAt: null,
  undoneAt: null, undoable: false, changesetId: null, rewrite: null, change: CHANGE, createdAt: '2026-12-21T10:00:00.000Z',
});

let container: HTMLDivElement;
let root: Root;
let where: string;

function Where() {
  const location = useLocation();
  where = `${location.pathname}${location.search}`;
  return null;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  card = draft();
  sessionStorage.clear();
  writes = [];
  refuseDropOf = null;
  vi.stubGlobal('fetch', vi.fn(serve));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
const buttons = () => [...container.querySelectorAll('button')].map((one) => one.textContent!.trim());
const button = (label: string) => [...container.querySelectorAll('button')].find((one) => one.textContent!.trim() === label)!;
async function press(label: string) {
  await act(async () => button(label).click());
  await settle();
}

function Plan() {
  return useLocation().search ? <WikiPlanPreviewPage spaceId={SPACE} spaceSlug="ops" draftId="D1" /> : null;
}

describe('the Documents block (board 04 ④)', () => {
  const doc = (category: string, slug: string, title: string, sections = [sec('s1', 'One')]) => ({
    id: slug, position: 0, category, slug, title, question: 'q?', audience: ['Server'], scopeIn: [], scopeOut: [],
    length: { min: 1000, max: 9000 }, protected: false, extra: {}, sections,
  });
  const cats = [
    { key: 'session', title: 'Session', question: '', forAgents: false, extra: {} },
    { key: 'runner', title: 'Runner', question: '', forAgents: false, extra: {} },
  ];
  const base = {
    version: 9,
    categories: cats,
    docs: [
      doc('session', 'run', 'Session runtime', [sec('s1', 'Overview'), sec('s2', 'Old states'), sec('s3', 'Resume')]),
      doc('session', 'sync', 'Sync'),
      doc('runner', 'r1', 'Runner register'), doc('runner', 'mv', 'Runner resume'), doc('runner', 'r3', 'Sandboxes'),
      doc('runner', 'r4', 'Heartbeat'), doc('runner', 'r5', 'Drain'),
    ],
  } as unknown as WikiPlanVersion;
  const draftDoc = (category: string, slug: string, title: string, sections = [input('s1', 'One')]) => ({
    category, slug, title, question: 'q?', audience: ['Server'], scopeIn: [], scopeOut: [], length: { min: 1000, max: 9000 }, sections,
  });
  const viewDoc = (slug: string, title: string, number: string, added: boolean, category: string, fields: string[], sections: unknown[]) =>
    ({ slug, title, number, added, category: { key: category, title: category, opens: category === 'release' }, fields, sections });
  // run gives §2 to a new document, state; mv moves to Session and is renamed; release opens with rel.
  const change = {
    baseVersion: 9,
    version: null,
    docs: [
      viewDoc('run', 'Session runtime', '1.1', false, 'session', [], []),
      viewDoc('state', 'State model', '1.3', true, 'session', [], [{ key: 's2', title: 'Phases', number: 2, edit: 'added', fields: [], covers: 'Phases.' }]),
      viewDoc('mv', 'Session resume on the runner', '1.4', false, 'session', ['title', 'category'], []),
      viewDoc('rel', 'Two-stage release', '3.1', true, 'release', [], [{ key: 's1', title: 'One', number: 1, edit: 'added', fields: [], covers: 'One.' }]),
    ],
    moves: [{ title: 'Old states', from: { doc: 'run', number: '1.1', key: 's2', section: 2 }, to: { doc: 'state', number: '1.3', key: 's1', section: 1 }, fields: [], covers: null }],
    draft: {
      categories: [{ key: 'release', title: 'Release', question: 'q', forAgents: false }],
      docs: [
        draftDoc('session', 'run', 'Session runtime', [input('s1', 'Overview'), input('s3', 'Resume')]),
        draftDoc('session', 'state', 'State model', [input('s1', 'Old states'), input('s2', 'Phases')]),
        draftDoc('session', 'mv', 'Session resume on the runner'),
        draftDoc('release', 'rel', 'Two-stage release'),
      ],
    },
    dropped: [],
  } as unknown as NonNullable<WikiChatDraftView['change']>;

  it('says what the change does to the documents: a move out, a new document by its neighbour, a category move with its ghost and the numbers behind it', () => {
    const preview = wikiPlanPreview(base, change)!;
    expect(wikiPlanPreviewChips(preview).map((chip) => chip.text)).toEqual(['+2 documents', '+1 category', '+2 sections', '1 moved', 'Document title · category']);
    const groups = wikiPlanDirectory(base, change, preview);
    const lines = groups.map((group) => [
      group.title,
      group.opens,
      group.rows.map((one) => ('fold' in one ? `fold ${wikiPlanDirFoldLine(one.fold)}` : `${one.row.kind} ${one.row.number} ${one.row.title} | ${one.row.note}`)),
    ]);
    expect(lines).toEqual([
      ['Session', false, [
        'changed 1.1 Session runtime | 1 → 1.3',
        'added 1.3 State model | new · 2 sections · after 1.2 Sync',
        'moved 1.4 Session resume on the runner | from 2.2 · Runner · renamed',
      ]],
      ['Runner', false, [
        'ghost 2.2 Runner resume | → 1.4',
        'shifted 2.2 Sandboxes | was 2.3',
        'fold 2.3–2.4 · 2 move up one, were 2.4–2.5',
      ]],
      ['Release', true, ['added 3.1 Two-stage release | new · 1 section']],
    ]);
    const moved = groups[0]!.rows[2]!;
    expect('row' in moved && moved.row.titleBefore).toBe('Runner resume');
    // The move belongs to both of its documents: dropping it says so on the one it leaves.
    const stop = preview.docs[0]!.rows.find((row) => row.movedTo)!.stop!;
    expect('row' in groups[0]!.rows[1]! && groups[0]!.rows[1]!.row.stops).toContain(stop);
    const after = wikiPlanDirectory(base, change, preview, new Set([stop]));
    expect('row' in after[0]!.rows[0]! && after[0]!.rows[0]!.row.note).toBe('1 move dropped');
  });

  it('the tree lists every document: one neighbour beside a change, the rest of a run and an untouched category folded', () => {
    const wide = {
      ...base,
      categories: [{ key: 'about', title: 'About', question: '', forAgents: false, extra: {} }, ...cats],
      docs: [doc('about', 'a1', 'What'), doc('about', 'a2', 'Why'), ...base.docs, doc('runner', 'r6', 'Update')],
    } as unknown as WikiPlanVersion;
    const tree = wikiPlanTree(wide, change, wikiPlanDirectory(wide, change, wikiPlanPreview(wide, change)!));
    expect(tree.map((group) => [
      group.title,
      group.rows.map((one) => ('fold' in one ? wikiPlanTreeFoldLine(one.fold) : `${one.row.kind} ${one.row.number}`)),
    ])).toEqual([
      ['About', ['1.1–1.2 · 2 unchanged']],
      ['Session', ['changed 2.1', 'same 2.2', 'added 2.3', 'moved 2.4']],
      ['Runner', ['same 3.1', 'ghost 3.2', 'shifted 3.2', '3.3–3.5 · 3 unchanged, were 3.4–3.6']],
      ['Release', ['added 4.1']],
    ]);
  });

  describe('in the directory column (board 04 ⑤)', () => {
    const tree = () => container.querySelector('nav .wk-pv-tree');
    const row = (title: string) => [...container.querySelectorAll<HTMLElement>('nav .wk-pv-tr')].find((one) => one.querySelector('.t')?.textContent?.startsWith(title))!;
    const click = async (el: Element | null) => {
      await act(async () => (el as HTMLElement).click());
      await settle();
    };
    beforeEach(async () => {
      localStorage.removeItem('orbit.wikiDraftDirectoryHidden');
      card = { ...draft(), change };
      vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (url.includes('/plan/versions/9') ? Promise.resolve(reply(200, base)) : serve(url, init))));
      await act(async () => {
        root.render(
          <QueryClientProvider client={client()}>
            <MemoryRouter initialEntries={['/wiki/ops/plan?preview=D1']}>
              <Where />
              <WikiContentsProvider spaceId={SPACE} spaceSlug="ops" at={{ view: 'plan' }}>
                <WikiDirectory spaceId={SPACE} spaceSlug="ops" at={{ view: 'plan' }} draftSlot />
                <Routes>
                  <Route path="/wiki/ops/plan" element={<Plan />} />
                </Routes>
              </WikiContentsProvider>
            </MemoryRouter>
          </QueryClientProvider>,
        );
      });
      await settle();
    });

    it('marks the documents, goes to a document’s first open change, and drops and restores a new one', async () => {
      expect(container.querySelector('nav .wk-pv-strip')!.textContent).toBe('Draft directory2 change, 2 new, 1 new categoryHide');
      expect(container.querySelector('.wk-pv-page')!.classList.contains('treed')).toBe(true);
      expect(row('Session resume on the runner').textContent).toContain('from 2.2');
      expect(row('Sync').querySelector('button')).toBeNull();
      // The page numbers a document as the tree does, and says the number it had.
      const heads = [...container.querySelectorAll('.wk-pv-doc > .dh')].map((one) => `${one.querySelector('.no')!.textContent} ${one.querySelector('.tt')!.textContent} | ${one.querySelector('.ct')!.textContent}`);
      expect(heads).toEqual(['1.1 Session runtime | 2 sections (was 3)', '1.3 State model | 2 sections', '1.4 Session resume on the runner | was 2.2 · 1 sections (was 1)', '3.1 Two-stage release | 1 sections']);
      await click(row('Two-stage release').querySelector('.go'));
      expect(row('Two-stage release').classList.contains('cur')).toBe(true);
      expect(container.querySelector('.wk-pv-doc .cur')!.id).toContain('wk-pv-rel');
      await click(row('Two-stage release').querySelector('.drop'));
      expect(writes.at(-1)!.path).toBe('/api/wiki/chat-drafts/D1/check');
      expect(row('Two-stage release').querySelector('.w')!.textContent).toBe('dropped');
      await click(row('Two-stage release').querySelector('.lk'));
      expect(row('Two-stage release').querySelector('.w')!.textContent).toBe('new');
    });

    it('Hide brings the wiki’s own directory and the block back, and stays; leaving the preview takes it all away', async () => {
      await click(button('Hide'));
      expect(tree()).toBeNull();
      expect(container.querySelector('.wk-pv-page')!.classList.contains('treed')).toBe(false);
      expect(localStorage.getItem('orbit.wikiDraftDirectoryHidden')).toBe('1');
      await click(button('Show'));
      expect(tree()).toBeTruthy();
      await click(container.querySelector('[aria-label="Close preview"]'));
      expect(where).toBe('/wiki/ops/plan');
      expect(container.querySelector('nav .wk-toc-draft')!.childElementCount).toBe(0);
    });
  });
});

describe('the plan card with its draft (board 02 ②)', () => {
  it('is compact: counts, a change map and its Why, and the whole card opens Preview in wiki', async () => {
    const calls: string[] = [];
    const host: WikiDraftCardHost = {
      spaceId: SPACE, openSection: () => {}, openEntry: () => {}, openReview: () => {}, openSettings: () => {},
      openPlan: () => void calls.push('plan'), previewPlan: (id) => void calls.push(`preview ${id}`), send: async () => {}, focus: null,
    };
    await act(async () => {
      root.render(
        <QueryClientProvider client={client()}>
          <MemoryRouter>
            <WikiDraftCardCtx.Provider value={host}>
              <WikiDraftCard draftId="D1" />
            </WikiDraftCardCtx.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    expect([...container.querySelectorAll('.wk-pv-chip')].map((one) => one.textContent)).toEqual(['+2 sections', '−1 section', '~2 changed', 'Document question']);
    expect([...container.querySelectorAll('.wk-pv-map .tk > i')].map((one) => one.className)).toEqual(['changed', 'removed', 'added', 'added', 'same', 'same', 'changed']);
    expect(container.querySelector('.wk-pv-map .cap')?.textContent).toBe('6 sections, was 5');
    expect(container.querySelector('.wk-pv-map .ticks')?.getAttribute('title')).toBe('§2–3 added, §1 and §6 changed, 1 removed');
    expect(container.querySelector('.wk-pv-door-b')?.getAttribute('aria-label')).toBe('Preview in wiki: 3.1 Session runtime');
    expect(container.querySelector('.wk-pv-why b')?.textContent).toBe('Why');
    // No outline and no Rewrites on the card: the preview has them.
    expect(container.querySelector('.wk-draft-kv')).toBeNull();
    expect(buttons().slice(1)).toEqual(['Apply & rebuild', 'Discard']);
    // Its heading's button, the card's padding, its label: each opens the preview; Discard does not.
    await act(async () => container.querySelector<HTMLButtonElement>('.wk-pv-door-b')!.click());
    await act(async () => container.querySelector<HTMLElement>('.wk-pv-door')!.click());
    await act(async () => container.querySelector<HTMLElement>('.wk-pv-door-lk')!.click());
    expect(calls).toEqual(['preview D1', 'preview D1', 'preview D1']);
    await act(async () => button('Discard').click());
    expect(calls).toEqual(['preview D1', 'preview D1', 'preview D1']);
  });

  it("shares the preview's review: it says how far it is, and its Apply sends the same drops", async () => {
    // The owner kept the document's fields and dropped §1's change in the preview, then closed it.
    const stops = wikiPlanPreview(BASE, CHANGE)!.stops;
    sessionStorage.setItem('orbit.wikiPlanReview.D1', JSON.stringify({
      sig: stops.map((stop) => stop.ids.join(',')).join('|'), decisions: [[0, 'kept'], [1, 'dropped']], at: 2, open: false,
    }));
    const host: WikiDraftCardHost = {
      spaceId: SPACE, openSection: () => {}, openEntry: () => {}, openReview: () => {}, openSettings: () => {},
      openPlan: () => {}, previewPlan: () => {}, send: async () => {}, focus: null,
    };
    await act(async () => {
      root.render(
        <QueryClientProvider client={client()}>
          <MemoryRouter>
            <WikiDraftCardCtx.Provider value={host}>
              <WikiDraftCard draftId="D1" />
            </WikiDraftCardCtx.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(container.querySelector('.wk-pv-pill')?.textContent).toBe('2 of 5 reviewed · 1 dropped');
    await press('Apply 4 of 5 & rebuild');
    expect(writes.at(-1)).toEqual({ path: '/api/wiki/chat-drafts/D1/apply', body: { dropped: ['sec:run:s1'] } });
    expect(sessionStorage.getItem('orbit.wikiPlanReview.D1')).toBeNull();
  });
});

describe('Preview in wiki (board ③ ④)', () => {
  async function open() {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client()}>
          <MemoryRouter initialEntries={['/wiki/ops/plan?preview=D1']}>
            <Where />
            <Routes>
              <Route path="/wiki/ops/plan" element={<WikiPlanPreviewPage spaceId={SPACE} spaceSlug="ops" draftId="D1" />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await settle();
  }
  const at = () => container.querySelector('.wk-pv-step .at .long')!.textContent;
  const current = () => container.querySelector('.wk-pv-doc .cur')?.id;

  it('steps through the changes with Next and N, and outlines the one it is at', async () => {
    await open();
    expect(at()).toBe('Change 1 of 5');
    expect(current()).toBe('wk-pv-run-fields');
    await press('›');
    expect(at()).toBe('Change 2 of 5');
    expect(current()).toBe('wk-pv-run-s1');
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n' })));
    expect(current()).toBe('wk-pv-run-s2-was');
    expect(container.querySelector('.wk-pv-sec.removed .t')!.textContent).toContain('Old states');
  });

  it('keeps, drops after the gate agrees, refuses a Drop it does not, and applies with the dropped left out', async () => {
    refuseDropOf = 'sec:run:s2';
    await open();
    await press('Keep');
    expect(container.querySelector('.wk-pv-bar .sub')!.textContent).toBe('4 not reviewed');
    expect(container.querySelector('#wk-pv-run-fields .wk-pv-tag')!.textContent).toBe('✓ Kept');
    await press('Drop');
    expect(writes.at(-1)).toEqual({ path: '/api/wiki/chat-drafts/D1/check', body: { dropped: ['sec:run:s1'] } });
    expect(at()).toBe('Change 3 of 5');
    expect(container.querySelector('.wk-pv-bar .sub')!.textContent).toBe('1 dropped · 3 not reviewed');
    expect(container.querySelector('#wk-pv-run-s1 .wk-pv-tag')!.textContent).toBe('Dropped');
    await press('Drop');
    expect(container.querySelector('.wk-pv-gate')!.textContent).toContain('Can’t drop this change.');
    expect(container.querySelector('.wk-pv-gate')!.textContent).toContain('3.1 would be over its length');
    expect(at()).toBe('Change 3 of 5');
    expect(button('Apply 4 of 5 & rebuild')).toBeTruthy();
    await press('Apply 4 of 5 & rebuild');
    expect(writes.at(-1)).toEqual({ path: '/api/wiki/chat-drafts/D1/apply', body: { dropped: ['sec:run:s1'] } });
    expect(where).toBe('/wiki/ops/plan');
  });

  it('Discard draft goes at once with nothing decided, and asks first once a change is decided', async () => {
    await open();
    await press('Keep');
    await press('Discard draft');
    expect(writes.some((one) => one.path.endsWith('/discard'))).toBe(false);
    expect(container.querySelector('.wk-pv-confirm')!.textContent).toContain('All 5 changes go, with the 1 you kept and the 0 you dropped.');
    await act(async () => container.querySelector<HTMLButtonElement>('.wk-pv-confirm .orbit-button-danger')!.click());
    await settle();
    expect(writes.at(-1)!.path).toBe('/api/wiki/chat-drafts/D1/discard');
    expect(sessionStorage.getItem('orbit.wikiPlanReview.D1')).toBeNull();
  });
});
