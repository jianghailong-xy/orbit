// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { WikiChangeset, WikiChangesetOp } from '@orbit/shared';
import { wikiProposalsBanner, wikiProposalsWaiting, wikiWaiting } from '../lib/wikiSpace';
import { WikiReviewPage } from './WikiReviewPage';

// Nothing in these tests may reach the network: every read is answered from the query cache the
// fixture seeds, and a fetch that did happen would be a request this file has no server for. The
// real module is spread in first — the transcript's own helpers are imported by the components under
// test, and replacing the whole module would take those with it.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: () => new Promise(() => undefined),
}));

/**
 * Review, rendered from a fixture: one ADD, one AMEND and one RETIRE, which are the three cards the
 * design draws (mock 04).
 *
 * WHAT IS ASSERTED IS WHAT THE OWNER'S RULER NAMES: the three ops are three cards with the right
 * chips; the button row is `Accept · Edit · Reject` IN THAT ORDER with the primary on Accept, because
 * the primary-first rule and the phone's stacked column both read off the DOM order; a rejected
 * proposal must name one of the contract's four reasons; and a web-derived proposal says so, because
 * accepting it shows web text to agents.
 *
 * Rendered statically rather than driven: these are arrangements, and the arrangement is exactly what
 * a diff cannot keep honest.
 */

let counter = 0;
const id = (): string => `0196b000-0000-7000-8000-${String(++counter).padStart(12, '0')}`;

function op(over: Partial<WikiChangesetOp> = {}): WikiChangesetOp {
  return {
    id: id(),
    changesetId: 'changeset',
    seq: 0,
    op: 'add',
    entryId: null,
    baseRevision: null,
    payload: {},
    similar: [],
    tainted: false,
    decision: 'pending',
    decisionReason: null,
    decisionNote: null,
    resultEntryId: null,
    resultRevision: null,
    decidedAt: null,
    ...over,
  } as WikiChangesetOp;
}

function changeset(over: Partial<WikiChangeset> = {}): WikiChangeset {
  return {
    id: 'changeset',
    spaceId: 'space',
    origin: 'agent',
    sessionId: '0196b000-0000-7000-8000-00000000aaaa',
    toolCallId: null,
    rationale: 'Orbit wiki review',
    status: 'pending',
    createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    decidedAt: null,
    expiresAt: new Date(Date.now() + 14 * 86_400_000).toISOString(),
    ops: [],
    ...over,
  } as WikiChangeset;
}

const ADD = op({
  op: 'add',
  payload: {
    entry: {
      kind: 'pitfall',
      title: 'Secret redaction lets ENV_VAR=value secrets through',
      summary: 'A watch delivery stores the value unredacted.',
      fields: {
        trigger: { paths: ['src/apiserver/src/watches/'], commands: [] },
        symptom: 'The value is stored in the delivery’s lastError',
        cause: 'The key pattern starts with a word boundary',
        fix: 'Let the key follow _ as well as a word boundary',
      },
      anchors: [{ type: 'path', path: 'src/apiserver/src/watches/watch-redaction.ts' }],
    },
    sources: [{ kind: 'turn', ref: 'self', quote: 'POSTGRES_PASSWORD=hunter2 => POSTGRES_PASSWORD=hunter2' }],
  },
});

const AMEND = op({
  op: 'amend',
  entryId: '0196b000-0000-7000-8000-00000000bbbb',
  baseRevision: 3,
  tainted: true,
  payload: {
    changes: { summary: 'Deploy apiserver and web' },
    sources: [{ kind: 'tool_call', ref: id(), quote: 'Refreshing the Postgres image is opt-in: --pull-base' }],
  },
});

const RETIRE = op({
  op: 'retire',
  entryId: '0196b000-0000-7000-8000-00000000cccc',
  baseRevision: 1,
  payload: { reason: 'Fix landed: wakeups are held by the server' },
});

const THREE: WikiChangeset[] = [
  changeset({ ops: [ADD] }),
  changeset({ id: 'changeset-two', ops: [AMEND] }),
  changeset({ id: 'changeset-three', ops: [RETIRE] }),
];

function paint(changesets: WikiChangeset[] = THREE, spaceSlug: string | null = null): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const spaceId = spaceSlug ? '0196b000-0000-7000-8000-0000000000dd' : null;
  client.setQueryData(['wiki', 'review', spaceId], changesets);
  client.setQueryData(
    ['wiki', 'spaces'],
    spaceSlug ? [{ id: spaceId, slug: spaceSlug, title: 'Orbit', pendingOps: changesets.length }] : [],
  );
  // Ninety-six entries is the corpus the mock's own card says `similar[]` was computed against. Only
  // seeded when there IS a space: with none, the same key holds nothing and the card must say so.
  if (spaceId) {
    client.setQueryData(
      ['wiki', 'space', spaceId, 'entries'],
      Array.from({ length: 96 }, (_, index) => ({ id: `entry-${index}` })),
    );
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WikiReviewPage spaceSlug={spaceSlug} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Review — one card per op', () => {
  it('draws the three ops the queue holds, each with its own chip', () => {
    const html = paint();
    expect(html).toContain('ADD');
    expect(html).toContain('AMEND');
    expect(html).toContain('RETIRE');
    expect(html).toContain('Secret redaction lets ENV_VAR=value secrets through');
    expect(html).toContain('Deploy apiserver and web');
    expect(html).toContain('Fix landed: wakeups are held by the server');
  });

  it('leads the action row with the primary, and puts Reject last', () => {
    const html = paint([changeset({ ops: [ADD] })]);
    const accept = html.indexOf('>Accept<');
    const edit = html.indexOf('>Edit<');
    const reject = html.indexOf('>Reject');
    expect(accept).toBeGreaterThan(-1);
    expect(edit).toBeGreaterThan(accept);
    expect(reject).toBeGreaterThan(edit);
    // Accept is the primary one, and it is the FIRST button in the row — which is what makes the
    // phone's stacked column put it on top (`@media (max-width: 600px) .card-actions`).
    expect(html).toContain('card-action card-action--primary">Accept');
  });

  it('keeps the record of what an agent proposed, and who to blame for it', () => {
    const html = paint([changeset({ ops: [ADD] })]);
    expect(html).toContain('Proposed by');
    expect(html).toContain('/sessions/0196b000-0000-7000-8000-00000000aaaa');
    expect(html).toContain('Accepting makes it Confirmed');
  });

  it('warns that a web-derived proposal was written after reading the web', () => {
    const html = paint([changeset({ id: 'changeset-two', ops: [AMEND] })]);
    expect(html).toContain('Web-derived');
    expect(html).toContain('this session read web pages before proposing');
    expect(html).toContain('Web-derived is never auto-accepted');
  });

  it('offers Retire and Keep — not Accept — for a retirement', () => {
    const html = paint([changeset({ id: 'changeset-three', ops: [RETIRE] })]);
    expect(html).toContain('card-action card-action--primary">Retire<');
    expect(html).toContain('>Keep<');
    expect(html).not.toContain('>Accept<');
    expect(html).toContain('Agents stop getting this entry');
  });

  it('names the entry a retirement is about by the title the queue carries, before its own read lands', () => {
    const named = { ...RETIRE, entryTitle: 'Wakeups are lost when the engine is recycled' } as WikiChangesetOp;
    const html = paint([changeset({ id: 'changeset-three', ops: [named] })]);
    expect(html).toContain('Retire <span class="q">“Wakeups are lost when the engine is recycled”</span>');
    // Without it the card can only say "entry" until the entry's own read answers.
    expect(paint([changeset({ id: 'changeset-three', ops: [RETIRE] })])).toContain(
      'Retire <span class="q">“entry”</span>',
    );
  });

  it('says what an add was compared against, and that it collided with nothing', () => {
    const html = paint([changeset({ ops: [ADD] })], 'orbit');
    expect(html).toContain('Similar entries');
    expect(html).toContain('None');
    expect(html).toContain('compared with 96 entries');
  });

  it('leaves the corpus out of it when the queue spans every space', () => {
    // Review's own route has no space, so there is no one corpus to name — and saying "compared with
    // 0 entries" there would be a number that means "unknown" wearing the word for "none".
    const html = paint([changeset({ ops: [ADD] })]);
    expect(html).toContain('Similar entries');
    expect(html).toContain('None');
    expect(html).not.toContain('compared with');
  });

  it('counts the queue by the tab each op falls under', () => {
    const html = paint();
    // All 3, Add 1, Amend 1, Retire 1 — and the amend tab is where a supersede would be counted.
    expect(html).toContain('All<b>3</b>');
    expect(html).toContain('Add<b>1</b>');
    expect(html).toContain('Amend<b>1</b>');
    expect(html).toContain('Retire<b>1</b>');
  });

  it('says which two things never ask, and what always does', () => {
    const html = paint();
    expect(html).toContain('Auto-accept');
    expect(html).toContain('Reinforce');
    expect(html).toContain('Adds a source to an existing entry');
    expect(html).toContain('Challenge');
    expect(html).toContain('Always asks you');
  });

  it('says nothing is waiting rather than drawing an empty queue', () => {
    const html = paint([]);
    expect(html).toContain('Nothing is waiting for you.');
    expect(html).not.toContain('class="approval-card');
  });
});

/**
 * Review's head over every space (design §12.3.3, the owner's call of 2026-10-06): the proposals alone —
 * what Activity's first banner counts, every space's `pendingOps` — and nothing a plan waits on, which the
 * sidebar and the head's Activity badge add to them.
 */
describe('Review’s head across spaces', () => {
  it('counts every space’s proposals, and not what the plans wait on', () => {
    const spaces = [
      { id: 'orbit', slug: 'orbit', title: 'orbit', repoUrlNorm: 'github.com/jianghailong-xy/orbit', pendingOps: 1, planWaiting: 1 },
      { id: 'wikova', slug: 'wikova', title: 'wikova', repoUrlNorm: 'github.com/jianghailong-xy/wikova', pendingOps: 2, planWaiting: 2 },
    ];
    const queue = [
      changeset({ id: 'in-orbit', spaceId: 'orbit', ops: [op()] }),
      changeset({ id: 'in-wikova', spaceId: 'wikova', sessionId: '0196b000-0000-7000-8000-00000000abcd', ops: [op(), op()] }),
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['wiki', 'review', null], queue);
    client.setQueryData(['wiki', 'spaces'], spaces);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WikiReviewPage spaceSlug={null} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const proposals = wikiProposalsWaiting(spaces);
    expect(proposals).toBe(3);
    expect(wikiWaiting(spaces)).toBe(6);
    expect(html).toContain(`<div class="rv-sub">${proposals} proposals from 2 sessions · oldest`);
    // The banner that opens this page says the same number first.
    expect(wikiProposalsBanner(spaces, 'orbit')).toBe(`${proposals} proposals to review · 2 in wikova`);
  });
});

/**
 * Review across every space lists cards of several wikis together, so each card says which wiki it is in; one
 * wiki's own Review does not repeat its name. A spot check (contract `reviewModes.spotChecks`) is something the
 * review mode already applied, and its card says so and what each answer does — an ordinary proposal does not.
 */
describe('Review — which wiki, and a spot check', () => {
  const SPACES = [
    { id: 'orbit', slug: 'github-com-jianghailong-xy-orbit', title: 'orbit', repoUrlNorm: 'github.com/jianghailong-xy/orbit', pendingOps: 1 },
    { id: 'wikova', slug: 'github-com-jianghailong-xy-wikova', title: 'wikova-data', repoUrlNorm: 'github.com/jianghailong-xy/wikova', pendingOps: 0 },
  ];
  const SPOT_ADD = op({ op: 'add', appliedByMode: 'automatic', spotCheck: true, payload: { entry: { kind: 'concept', title: 'wikova_users_online counts distinct authenticated SSE users' } } } as Partial<WikiChangesetOp>);
  const SPOT_AMEND = op({ op: 'amend', entryId: '0196b000-0000-7000-8000-00000000eeee', baseRevision: 1, appliedByMode: 'tiered', spotCheck: true, payload: { changes: { summary: 'Counted per user' } } } as Partial<WikiChangesetOp>);
  const PROPOSAL = op({ op: 'add', spotCheck: false, payload: { entry: { kind: 'pitfall', title: 'An ordinary proposal' } } } as Partial<WikiChangesetOp>);
  const QUEUE = [
    changeset({ id: 'in-orbit', spaceId: 'orbit', ops: [PROPOSAL] }),
    changeset({ id: 'in-wikova', spaceId: 'wikova', sessionId: null, origin: 'maintenance', ops: [SPOT_ADD, SPOT_AMEND] }),
  ];

  function render(spaceSlug: string | null, queue: WikiChangeset[] = QUEUE): HTMLElement {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const space = spaceSlug ? SPACES.find((row) => row.slug === spaceSlug)! : null;
    client.setQueryData(['wiki', 'review', space?.id ?? null], space ? queue.filter((row) => row.spaceId === space.id) : queue);
    client.setQueryData(['wiki', 'spaces'], SPACES);
    const root = document.createElement('div');
    root.innerHTML = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WikiReviewPage spaceSlug={spaceSlug} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return root;
  }
  const cards = (root: HTMLElement) => [...root.querySelectorAll('.wk-prop')];
  const titleOf = (card: Element) => card.querySelector('.wk-prop-t')!.textContent;

  it('names each card’s wiki on Review across every wiki, first in its head', () => {
    const root = render(null);
    expect(cards(root).map((card) => [card.querySelector('.approval-head > :first-child')!.textContent, titleOf(card)])).toEqual([
      ['orbit', 'An ordinary proposal'],
      ['wikova', 'wikova_users_online counts distinct authenticated SSE users'],
      ['wikova', expect.any(String)],
    ]);
  });

  it('does not repeat the wiki’s name on that wiki’s own Review', () => {
    const root = render('github-com-jianghailong-xy-wikova');
    expect(cards(root)).toHaveLength(2);
    expect(root.querySelector('.rv-space')).toBeNull();
  });

  it('says a spot check is already applied, and what Accept, Reject and leaving it do — for an add and an amend', () => {
    const root = render(null);
    const [proposal, spotAdd, spotAmend] = cards(root);
    expect(spotAdd.querySelector('.wk-spot-check')!.textContent).toBe(
      'Spot check · already applied · This entry is already live: the wiki applied it on its own and picked it for you to check. '
        + 'Accept confirms it, Reject takes it out, and if you leave it, it stays.',
    );
    expect(spotAmend.querySelector('.wk-spot-check')!.textContent).toBe(
      'Spot check · already applied · This change is already live: the wiki applied it on its own and picked it for you to check. '
        + 'Accept confirms it, Reject puts back the version before it, and if you leave it, it stays.',
    );
    // An ordinary proposal keeps today's words.
    expect(proposal.querySelector('.wk-spot-check')).toBeNull();
    expect(proposal.textContent).not.toContain('Spot check');
    expect(proposal.querySelector('.card-actions .note')!.textContent).toBe('Accepting makes it Confirmed');
  });
});
