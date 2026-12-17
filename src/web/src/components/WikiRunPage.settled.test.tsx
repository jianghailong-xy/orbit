// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiChangesetView } from '@orbit/shared';
import { WikiRunDrawer } from './WikiRunPage';

/**
 * What a run settled about challenged entries (contract `reviewModes.challenge.triage.apply`), the owner's own and the ones
 * they confirmed among them: its own group on the run's page, each with what was done and why, what the entry said or
 * pointed at before, and Undo while the server lists the op as one it can undo alone (`undoableOpIds`,
 * `reviewModes.revert.one`), which takes that op back through `POST /api/wiki/changesets/:id/revert` with its `opId` —
 * and Undone once the server lists it among those undone alone (`undoneOpIds`).
 */

const RUN_ID = '0196ba00-0000-7000-8000-000000000001';
const at = '2026-12-16T08:00:00.000Z';

const entry = (id: string, title: string, summary: string, trust: string, status = 'active') => ({
  id, spaceId: 'space-1', kind: id.endsWith('e2') ? 'concept' : 'decision', status, trust, currentRevision: 2, title, summary, fields: {},
  topics: [], aliases: [], anchors: [], anchorState: 'verified', anchorCheckedRef: null, anchorCheckedAt: null, tainted: false, challenged: false,
  unsupported: false, pinned: false, supersedesId: null, supersededById: null, validFrom: at, validTo: null, recordedAt: at, retiredAt: null,
});

const op = (id: string, seq: number, kind: 'amend' | 'retire', entryId: string, payload: Record<string, unknown>) => ({
  id, changesetId: RUN_ID, seq, op: kind, entryId, baseRevision: 1, payload: { op: kind, entryId, baseRevision: 1, answersChallenge: `challenge-${seq}`, ...payload },
  similar: [], tainted: false, decision: 'auto_applied', decisionReason: null, decisionNote: null, resultEntryId: entryId, resultRevision: kind === 'retire' ? null : 2,
  decidedAt: null, appliedByMode: 'automatic', spotCheck: false, verification: null,
});

const VIEW = {
  id: RUN_ID, spaceId: 'space-1', origin: 'maintenance', sessionId: null, toolCallId: null, rationale: 'Resolve challenges against the maintenance repository snapshot.',
  status: 'settled', createdAt: at, decidedAt: at, expiresAt: null, appliedByMode: 'automatic',
  counts: { applied: 3, auto: 0, unreviewed: 0, rejectedByCheck: 0, toReview: 0 },
  revertible: true, revert: { adds: 0, amends: 2, retires: 1 },
  undoableOpIds: ['op-retire', 'op-amend'],
  entries: [
    entry('0196ba00-0000-7000-8000-0000000000e1', 'Agents get the wiki through MCP', 'Sessions read the wiki through its MCP server.', 'confirmed', 'retired'),
    entry('0196ba00-0000-7000-8000-0000000000e2', 'Antigravity', 'The engine people pick in the new-session picker.', 'owner'),
    entry('0196ba00-0000-7000-8000-0000000000e3', 'The UI says Antigravity; model names keep Gemini', 'Everywhere people read it, the provider is called Antigravity.', 'confirmed'),
  ],
  ops: [
    op('op-retire', 0, 'retire', '0196ba00-0000-7000-8000-0000000000e1', {
      reason: 'The MCP server was removed in favour of the push; nothing serves wiki_search any more.', trust: 'confirmed',
      before: { title: 'Agents get the wiki through MCP', summary: 'Sessions read the wiki through its MCP server.', fields: {}, anchors: [{ type: 'path', path: 'src/mcp/wiki.ts' }] },
    }),
    op('op-amend', 1, 'amend', '0196ba00-0000-7000-8000-0000000000e2', {
      reason: 'The picker names the engine now.', trust: 'owner', changes: { summary: 'The engine people pick in the new-session picker.' },
      before: { title: 'Antigravity', summary: 'The engine shown on the Infrastructure page.', fields: {}, anchors: [] },
    }),
    op('op-repair', 2, 'amend', '0196ba00-0000-7000-8000-0000000000e3', {
      reason: 'src/web/src/lib/sessionProviderChoices.ts still names the engine Antigravity and its models Gemini.', trust: 'confirmed',
      changes: { anchors: [{ type: 'path', path: 'src/web/src/lib/sessionProviderChoices.ts' }] },
      before: { title: 'The UI says Antigravity; model names keep Gemini', summary: 'Everywhere people read it, the provider is called Antigravity.', fields: {},
        anchors: [{ type: 'path', path: 'src/web/src/pages/InfrastructurePage.tsx' }] },
    }),
  ],
} as unknown as WikiChangesetView;

let reverts: Array<{ url: string; body: unknown }> = [];
let view: WikiChangesetView = VIEW;

const reply = (status: number, body: unknown): Response =>
  ({ ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  if (init?.method === 'POST' && url === `/api/wiki/changesets/${RUN_ID}/revert`) {
    const body = JSON.parse(String(init.body)) as { opId?: string };
    reverts.push({ url, body });
    view = { ...view, undoableOpIds: (view.undoableOpIds ?? []).filter((id) => id !== body.opId), undoneOpIds: [...(view.undoneOpIds ?? []), body.opId!] };
    return reply(200, { revertedChangesetId: RUN_ID, changesetId: 'undo', skipped: [] });
  }
  if (url === `/api/wiki/changesets/${RUN_ID}`) return reply(200, view);
  return reply(404, { message: `${url} is not in this fixture` });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('fetch', vi.fn(serve));
  reverts = [];
  view = VIEW;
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

async function render(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter><WikiRunDrawer spaceSlug="orbit" changesetId={RUN_ID} onClose={() => {}} /></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(container.querySelector('.wk-run-settled')).not.toBeNull());
}

const rows = () => [...container.querySelectorAll<HTMLElement>('.wk-run-settled')];

describe('what a run settled about challenged entries', () => {
  it('is its own group, each with what was done and why, and what the entry said or pointed at before', async () => {
    await render();
    expect([...container.querySelectorAll('.tdp-section-title')].map((node) => node.textContent)).toEqual(['Settled challenges3']);
    expect(rows().map((row) => [...row.querySelectorAll('.d')].map((line) => line.textContent))).toEqual([
      ['Retired · The MCP server was removed in favour of the push; nothing serves wiki_search any more.',
        'Before · Sessions read the wiki through its MCP server.'],
      ['Amended · The picker names the engine now.', 'Before · The engine shown on the Infrastructure page.'],
      ['File reference updated · src/web/src/lib/sessionProviderChoices.ts still names the engine Antigravity and its models Gemini.',
        'Before · src/web/src/pages/InfrastructurePage.tsx'],
    ]);
    expect(rows().map((row) => row.querySelector('.tdp-badge')?.textContent ?? null)).toEqual([null, 'Owner', 'Confirmed']);
    expect(container.querySelector('.wk-run-counts'), 'a run that only settled challenges has no counts to show').toBeNull();
  });

  it('offers Undo on what the server can undo alone, undoes that one op, and says it was undone', async () => {
    await render();
    expect(rows().map((row) => row.querySelector('.wk-run-undo')?.textContent ?? null)).toEqual(['Undo', 'Undo', null]);
    await act(async () => rows()[1]!.querySelector<HTMLButtonElement>('.wk-run-undo')!.click());
    await vi.waitFor(() => expect(reverts).toEqual([{ url: `/api/wiki/changesets/${RUN_ID}/revert`, body: { opId: 'op-amend' } }]));
    await vi.waitFor(() => expect(rows()[1]!.querySelector('.wk-run-undo')).toBeNull());
    expect(rows().map((row) => row.querySelector('.wk-run-undone')?.textContent ?? null), 'the record says so').toEqual([null, 'Undone', null]);
  });
});
