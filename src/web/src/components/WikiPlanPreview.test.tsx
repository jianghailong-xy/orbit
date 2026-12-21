// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiChatDraftView, WikiPlanVersion } from '@orbit/shared';
import { WikiDraftCard, WikiDraftCardCtx, type WikiDraftCardHost } from './WikiDraftCard';
import { WikiPlanPreviewPage } from './WikiPlanPreview';
import { wikiPlanFoldLine, wikiPlanMapTicks, wikiPlanPreview, wikiPlanPreviewBlocks } from '../lib/wikiPlanPreview';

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
    expect(preview.counts).toEqual({ added: 2, removed: 1, changed: 2, renumbered: 3, fields: 1 });
    const fold = wikiPlanPreviewBlocks(doc.rows).find((block) => 'fold' in block) as { fold: typeof doc.rows };
    expect(wikiPlanFoldLine(fold.fold)).toBe('2 unchanged, were §3–§4');
  });

  it('a long document shares ticks, each wearing its most telling kind', () => {
    const rows = wikiPlanPreview(BASE, CHANGE)!.docs[0]!.rows;
    expect(wikiPlanMapTicks(rows, 3)).toEqual(['changed', 'added', 'changed']);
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
    expect([...container.querySelectorAll('.wk-pv-chip')].map((one) => one.textContent)).toEqual(['+2 sections', '−1 section', '~2 changed', '1 field']);
    expect([...container.querySelectorAll('.wk-pv-map .ticks > i')].map((one) => one.className)).toEqual(['changed', 'removed', 'added', 'added', 'same', 'same', 'changed']);
    expect(container.querySelector('.wk-pv-map .cap')?.textContent).toBe('6 sections, was 5');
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
  const at = () => container.querySelector('.wk-pv-step .at')!.textContent;
  const current = () => container.querySelector('.cur')?.id;

  it('steps through the changes with Next and N, and outlines the one it is at', async () => {
    await open();
    expect(at()).toBe('Change 1 of 5');
    expect(current()).toBe('wk-pv-run-fields');
    await press('Next ›');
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
    expect(container.querySelector('.wk-pv-bar .sub')!.textContent).toContain('1 kept · 0 dropped · 4 left');
    await press('Drop');
    expect(writes.at(-1)).toEqual({ path: '/api/wiki/chat-drafts/D1/check', body: { dropped: ['sec:run:s1'] } });
    expect(at()).toBe('Change 3 of 5');
    await press('Drop');
    expect(container.querySelector('.wk-pv-gate')!.textContent).toContain('Can’t drop this change.');
    expect(container.querySelector('.wk-pv-gate')!.textContent).toContain('3.1 would be over its length');
    expect(at()).toBe('Change 3 of 5');
    expect(button('Apply kept & rebuild')).toBeTruthy();
    await press('Apply kept & rebuild');
    expect(writes.at(-1)).toEqual({ path: '/api/wiki/chat-drafts/D1/apply', body: { dropped: ['sec:run:s1'] } });
    expect(where).toBe('/wiki/ops/plan');
  });
});
