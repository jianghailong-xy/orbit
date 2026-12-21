// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { WikiChangeset, WikiChangesetOp } from '@orbit/shared';
import { wikiProposalsBanner } from '../lib/wikiSpace';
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

function paint(changesets: WikiChangeset[] = THREE, spaceSlug = 'orbit', settings?: Record<string, unknown>): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const spaceId = '0196b000-0000-7000-8000-0000000000dd';
  client.setQueryData(['wiki', 'review', spaceId], changesets);
  client.setQueryData(['wiki', 'spaces'], [{ id: spaceId, slug: spaceSlug, title: 'Orbit', pendingOps: changesets.length, settings }]);
  // Ninety-six entries is the corpus the mock's own card says `similar[]` was computed against.
  client.setQueryData(
    ['wiki', 'space', spaceId, 'entries'],
    Array.from({ length: 96 }, (_, index) => ({ id: `entry-${index}` })),
  );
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
    expect(html).toContain('Add, Amend and Retire, and anything a session proposed after reading the web.');
  });

  it('says what still asks in an Automatic space, where the System model decides the rest', () => {
    const html = paint(THREE, 'orbit', { reviewMode: 'automatic' });
    expect(html).toContain('Principles, and anything a session proposed after reading the web. The System model decides every other change');
    expect(html).not.toContain('Add, Amend and Retire');
  });

  it('says nothing is waiting rather than drawing an empty queue', () => {
    const html = paint([]);
    expect(html).toContain('Nothing is waiting for you.');
    expect(html).not.toContain('class="approval-card');
  });
});

/**
 * Each space is a wiki of its own, reviewed in its own Review (owner, 2026-12-17): the head counts this
 * space's proposals alone — what Activity's first banner says — and nothing of another space's.
 */
describe('Review’s head, in one space of two', () => {
  it('counts this space’s proposals, and not another space’s', () => {
    const spaces = [
      { id: 'orbit', slug: 'orbit', title: 'orbit', repoUrlNorm: 'github.com/jianghailong-xy/orbit', pendingOps: 1, planWaiting: 1 },
      { id: 'wikova', slug: 'wikova', title: 'wikova', repoUrlNorm: 'github.com/jianghailong-xy/wikova', pendingOps: 2, planWaiting: 2 },
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['wiki', 'review', 'orbit'], [changeset({ id: 'in-orbit', spaceId: 'orbit', ops: [op()] })]);
    client.setQueryData(['wiki', 'review', 'wikova'], [changeset({ id: 'in-wikova', spaceId: 'wikova', ops: [op(), op()] })]);
    client.setQueryData(['wiki', 'spaces'], spaces);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WikiReviewPage spaceSlug="orbit" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(html).toContain('<div class="rv-sub">1 proposal from 1 session · oldest');
    expect(html).not.toContain('wikova');
    // The banner that opens this page says the same number.
    expect(wikiProposalsBanner(spaces, 'orbit')).toBe('1 proposal to review');
  });
});

/**
 * A spot check (contract `reviewModes.spotChecks`) is something the review mode already applied, and its card
 * says so and what each answer does — an ordinary proposal does not.
 */
describe('Review — a spot check', () => {
  const SPOT_ADD = op({ op: 'add', appliedByMode: 'automatic', spotCheck: true, payload: { entry: { kind: 'concept', title: 'wikova_users_online counts distinct authenticated SSE users' } } } as Partial<WikiChangesetOp>);
  const SPOT_AMEND = op({ op: 'amend', entryId: '0196b000-0000-7000-8000-00000000eeee', baseRevision: 1, appliedByMode: 'tiered', spotCheck: true, payload: { changes: { summary: 'Counted per user' } } } as Partial<WikiChangesetOp>);
  const PROPOSAL = op({ op: 'add', spotCheck: false, payload: { entry: { kind: 'pitfall', title: 'An ordinary proposal' } } } as Partial<WikiChangesetOp>);

  function render(): HTMLElement {
    const root = document.createElement('div');
    root.innerHTML = paint([
      changeset({ id: 'a-session', ops: [PROPOSAL] }),
      changeset({ id: 'maintenance', sessionId: null, origin: 'maintenance', ops: [SPOT_ADD, SPOT_AMEND] }),
    ]);
    return root;
  }
  const cards = (root: HTMLElement) => [...root.querySelectorAll('.wk-prop')];

  it('says a spot check is already applied, and what Accept, Reject and leaving it do — for an add and an amend', () => {
    const root = render();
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
