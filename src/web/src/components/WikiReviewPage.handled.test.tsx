// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WIKI_CHALLENGE_TRIAGE, type WikiChangeset, type WikiChangesetOp } from '@orbit/shared';
import { WikiReviewPage } from './WikiReviewPage';

/**
 * The challenges that are maintenance's (contract `reviewModes.challenge.ownerQueue`) on the Review page: in none of its
 * counts, behind one quiet line that reads them when it is pressed, each with what maintenance last found and the answers
 * a challenge always had. The fetch below is a small server that keeps the two lists apart, as the real one does.
 */

const SPACE = '0196b800-0000-7000-8000-0000000000dd';
const ENTRY = {
  id: '0196b800-0000-7000-8000-00000000bbbb', spaceId: SPACE, kind: 'concept', title: 'Where the app starts', summary: 'In main.',
  fields: {}, topics: [], aliases: [], anchors: [], trust: 'auto', status: 'active', currentRevision: 1, sources: [], history: [], exposure: [],
};

const challenge = (seq: number, entryTitle: string, payload: Record<string, unknown> = {}): WikiChangesetOp => ({
  id: `0196b800-0000-7000-8000-00000000000${seq}`, changesetId: 'handled', seq, op: 'challenge', entryId: ENTRY.id, baseRevision: null,
  payload: { reason: 'It may have moved.', ...payload }, similar: [], tainted: false, decision: 'pending', decisionReason: null, decisionNote: null,
  resultEntryId: null, resultRevision: null, decidedAt: null, appliedByMode: null, spotCheck: false, entryTitle,
}) as unknown as WikiChangesetOp;

const changeset = (id: string, ops: WikiChangesetOp[]): WikiChangeset => ({
  id, spaceId: SPACE, origin: 'agent', sessionId: null, toolCallId: null, rationale: 'a session', status: 'pending',
  createdAt: new Date(Date.now() - 60_000).toISOString(), decidedAt: null, expiresAt: null, ops,
}) as WikiChangeset;

let handled: WikiChangeset[] = [];
let asked: string[] = [];
let decides: Array<Record<string, unknown>> = [];

const reply = (status: number, body: unknown): Response =>
  ({ ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  asked.push(url);
  if (init?.method === 'POST') {
    decides.push(...(JSON.parse(String(init.body)) as { decisions: Array<Record<string, unknown>> }).decisions);
    const answered = handled.map((row) => ({ ...row, ops: row.ops.map((op) => (op.id === decides.at(-1)!.opId ? { ...op, decision: 'accepted' } : op)) }));
    handled = answered.map((row) => ({ ...row, ops: row.ops.filter((op) => op.decision === 'pending') })) as WikiChangeset[];
    return reply(200, answered[0]);
  }
  if (url.startsWith('/api/wiki/review')) return reply(200, url.includes('handled=true') ? handled : []);
  if (url.startsWith('/api/wiki/spaces')) {
    return reply(200, [{ id: SPACE, slug: 'orbit', title: 'Orbit', pendingOps: 0, maintenanceChallenges: handled.flatMap((row) => row.ops).length }]);
  }
  if (url.startsWith(`/api/wiki/entries/${ENTRY.id}`)) return reply(200, ENTRY);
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
  vi.stubGlobal('fetch', vi.fn(serve));
  asked = [];
  decides = [];
  handled = [changeset('handled', [
    challenge(1, 'A researched entry', { research: { verdict: 'escalate', rationale: 'src/app.go does not settle it.', revision: 1 } }),
    challenge(2, 'An entry to retire', { research: { verdict: 'retire', rationale: 'The file was taken out.', revision: 1, method: WIKI_CHALLENGE_TRIAGE.method, deferred: true } }),
    challenge(3, 'An unanswered entry', { researchFailure: { count: 1 } }),
    challenge(4, 'A new one'),
    challenge(5, 'An answered one', { research: { asked: true, method: 3, revision: 1 }, question: {
      id: 'q-5', text: 'Did main move?', found: 'src/app.go no longer has main.', why: 'cmd/app has it.', revision: 1, askedAt: '2026-12-16T08:00:00.000Z',
      answers: [{ label: 'Yes', description: 'Point it at cmd/app.' }, { label: 'No', description: 'Keep it.' }],
      reply: { text: 'Yes', picked: 0, at: '2026-12-16T08:05:00.000Z' },
    } }),
  ])];
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function mount(at = '/wiki/review', spaceSlug: string | null = null): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[at]}><WikiReviewPage spaceSlug={spaceSlug} /></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(line()).toBeTruthy());
}

const line = () => container.querySelector<HTMLButtonElement>('.rv-handled-line');
const rows = () => [...container.querySelectorAll<HTMLButtonElement>('.rv-handled-row')];
const press = (button: HTMLElement) => act(async () => button.click());

describe('the challenges maintenance handles', () => {
  it('are one closed line under an empty Review, and are not read until it is pressed', async () => {
    await mount();
    expect(line()!.textContent).toBe('5 challenges handled by maintenance');
    expect(line()!.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).toContain('Nothing is waiting for you.');
    expect([...container.querySelectorAll('.wk-seg b')].map((count) => count.textContent)).toEqual(['0', '0', '0', '0']);
    expect(asked.some((url) => url.includes('handled=true'))).toBe(false);
  });

  it('open as a row each with what maintenance last found, and one row as its card with the same answers', async () => {
    await mount();
    await press(line()!);
    await vi.waitFor(() => expect(rows()).toHaveLength(5));
    expect(rows().map((row) => row.querySelector('.d')!.textContent)).toEqual([
      'Maintenance will look into it again',
      'Maintenance concluded retire, applied in the next run · The file was taken out.',
      'The last maintenance run got no answer about this one.',
      'Waits for the next maintenance run.',
      'You answered “Yes” · Maintenance continues from what it found.',
    ]);
    expect(container.querySelectorAll('.approval-card')).toHaveLength(0);

    await press(rows()[0]!);
    const card = container.querySelector('.approval-card')!;
    await vi.waitFor(() => expect(card.textContent).toContain('Amend…'));
    const labels = [...card.querySelectorAll('button')].map((button) => button.textContent);
    expect(labels).toEqual(['Keep', 'Amend…', 'Retire…']);
    expect(card.textContent).not.toContain('until you answer');

    await press([...card.querySelectorAll('button')][0]!);
    expect(decides).toEqual([{ opId: '0196b800-0000-7000-8000-000000000001', action: 'reconfirm' }]);
    await vi.waitFor(() => expect(line()!.textContent).toBe('4 challenges handled by maintenance'));
  });

  it('open at the one a link names', async () => {
    await mount('/wiki/review#rv-handled-3');
    await vi.waitFor(() => expect(container.querySelector('.approval-card')?.id).toBe('rv-handled-3'));
    expect(container.querySelectorAll('.approval-card')).toHaveLength(1);
  });

  it('name their wiki on Review across every wiki, and not on that wiki’s own', async () => {
    await mount();
    await press(line()!);
    await vi.waitFor(() => expect(rows()).toHaveLength(5));
    expect(rows().map((row) => row.querySelector('.rv-space')?.textContent)).toEqual(['Orbit', 'Orbit', 'Orbit', 'Orbit', 'Orbit']);
    await press(rows()[0]!);
    expect(container.querySelector('.approval-head .rv-space')!.textContent).toBe('Orbit');

    act(() => root.unmount());
    root = createRoot(container);
    await mount('/wiki/orbit/review', 'orbit');
    await press(line()!);
    await vi.waitFor(() => expect(rows()).toHaveLength(5));
    await press(rows()[0]!);
    expect(container.querySelector('.approval-card')).not.toBeNull();
    expect(container.querySelector('.rv-space')).toBeNull();
  });
});
