// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectOpenItemRow } from '@orbit/shared';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import {
  DecisionStrip,
  GO_TO_NEXT_CARD_HINT,
  cardSide,
  revealOwnerItemCard,
  wayPosition,
  type ExceptionCardPointer,
  type PendingDecisionQueue,
  type PendingDecisionRow,
} from './DecisionRail';
import { ItemAsCard } from './ProjectProgressStatus';
import { hoverTooltip } from '../test/tooltipHover';

/**
 * The cards the owner answers by pressing — an exception that became theirs, the pause only they
 * can lift — on the pinned line.
 *
 * These are drawn among the messages, at the moment each became the owner's, rather than at the
 * foot with the questions. The line pointed at questions only, so an escalation hours up the
 * conversation had nothing pointing at it on the web while the phone's bar pointed at the same card
 * (the account owner's report, 2026-10-02). The fixture is that report's escalation.
 *
 * Static renders for what the line says; jsdom, with the real cards under the strip as the page
 * draws them, for where a press goes.
 */

vi.mock('../api', () => ({ api: vi.fn() }));

const PROJECT_ID = '34ODoUKJGEsfbgcJDGS4q';
const HOUR = 3600;
const MINUTE = 60;

function item(over: Partial<ProjectOpenItemRow> = {}): ProjectOpenItemRow {
  return {
    itemId: '3mZLAZL3OvQix77hxsBQYH',
    kind: 'INTEGRATION_CHECK_FAILED',
    title: 'Checks failed on the combined tree: merging the project branch into main',
    detailLine: 'npm --prefix src/apiserver test exited 1 after 30m 3s',
    assignee: 'OWNER',
    assigneeReason: 'ESCALATED',
    waitingSince: '2026-10-01T19:41:40.338Z',
    escalateAt: null,
    escalatedAt: '2026-10-01T21:49:29.794Z',
    taskId: null,
    sessionId: null,
    promotionId: null,
    fuseEpisodeId: null,
    delivery: { state: 'NOT_REQUIRED', sessionId: null, at: null },
    actions: ['ASK_COORDINATOR_AGAIN'],
    question: null,
    facts: null,
    ...over,
  };
}

const ESCALATED = item();
const PAUSED = item({
  itemId: '6fWujE4NBkVyzMWkL975oc',
  kind: 'FUSE_PAUSED',
  title: 'The coordinator paused itself',
  detailLine: 'It started 31 turns on its own today — the limit is 30.',
  assigneeReason: 'DEFAULT',
  waitingSince: '2026-10-02T00:40:00.000Z',
  escalatedAt: null,
  fuseEpisodeId: '5Grmtl4G1LatjDDEmX492i',
  actions: ['RESUME'],
});

const pointer = (
  row: ProjectOpenItemRow,
  above: boolean,
  ageSeconds: number | null = 3 * HOUR + 10 * MINUTE,
): ExceptionCardPointer => ({ row, ageSeconds, above });

function evidence(over: Partial<PendingDecisionRow> = {}): PendingDecisionRow {
  return {
    taskId: '34IovIcRNjv3rAC1vespN',
    title: 'the derived pending queue',
    projectId: PROJECT_ID,
    criterion: { key: '3t4PyphGUWQtzDGfvOLY9R', text: 'the pending queue is derived from facts' },
    evidenceRevision: '2',
    ageSeconds: 5 * HOUR,
    claim: 'the web render test passed',
    gaps: [],
    citations: [],
    decidability: { decidable: true, refusal: null, requiredAction: null },
    independence: { independent: true, disqualification: null, requiredAction: null },
    ...over,
  };
}

function queue(pending: PendingDecisionRow[] = []): PendingDecisionQueue {
  return {
    decidingSessionId: '61DehW1OsRMagU5WxOb2yZ',
    count: pending.length,
    oldestAgeSeconds: pending[0]?.ageSeconds ?? null,
    pending,
    waitingOnYou: [],
  };
}

const drawn = (exceptions: ExceptionCardPointer[], pending: PendingDecisionRow[] = []): string =>
  renderToStaticMarkup(
    <DecisionStrip
      queue={queue(pending)}
      open={false}
      hasCard={() => true}
      onToggle={() => {}}
      exceptions={exceptions}
    />,
  );

/** What the caret says, in a static render of the line. */
const caretOf = (html: string): string | undefined =>
  /class="decision-strip-caret"[^>]*>([^<]*)</u.exec(html)?.[1];

describe('the cards the owner presses, on the line', () => {
  it('uses the short server need and keeps a pause ahead of other exceptions', () => {
    const escalated = {
      ...pointer({ ...ESCALATED, requiredAction: 'Fix the combined tree.' }, false),
      need: 'Checks failed',
    } satisfies ExceptionCardPointer;
    const html = renderToStaticMarkup(
      <DecisionStrip
        queue={queue()}
        open={false}
        hasCard={() => true}
        onToggle={() => {}}
        needsYou={[escalated, pointer(PAUSED, false)]}
      />,
    );
    expect(html).toContain('The coordinator paused itself');
    expect(html).toContain('aria-label="2 waiting:');
    const onlyEscalation = renderToStaticMarkup(
      <DecisionStrip
        queue={queue()}
        open={false}
        hasCard={() => true}
        onToggle={() => {}}
        needsYou={[escalated]}
      />,
    );
    expect(onlyEscalation).toContain('Escalated to you · Checks failed');
  });

  // §10.7 / §7.6 V13 (owner 2026-10-28): work that reached main without the owner's confirmation is
  // theirs from birth — no escalation marker — and the line names it by the kind word the server's
  // `need` carries, which all three clients copy verbatim.
  it('names work that reached main without the owner’s confirmation by its kind word', () => {
    const landed = item({
      itemId: '4pULanded000000000001',
      kind: 'LANDED_WITHOUT_CONFIRMATION',
      title: 'Reached main without your confirmation: Fix the login redirect',
      detailLine: '7d3e9b01c2a4 is on main · seen by Orbit',
      assigneeReason: 'DEFAULT',
      escalatedAt: null,
      waitingSince: '2026-10-29T01:00:00.000Z',
      actions: ['ACCEPT', 'OPEN_TASK_SESSION'],
      requiredAction: 'This work reached main without your confirmation — accept it, or use Chat about this '
        + 'to have the coordinator file a task that reverts it.',
    });
    const html = renderToStaticMarkup(
      <DecisionStrip
        queue={queue()}
        open={false}
        hasCard={() => true}
        onToggle={() => {}}
        needsYou={[{ ...pointer(landed, false), need: 'Landed without your confirmation' }]}
      />,
    );
    expect(html).toContain('>Landed without your confirmation<');
    expect(html).toContain('aria-label="1 waiting: Landed without your confirmation"');
    expect(html).not.toContain('Escalated to you');
  });

  it('keeps needsYou to anchored exceptions, not question or merge cards', () => {
    const html = renderToStaticMarkup(
      <DecisionStrip
        queue={queue()}
        open={false}
        hasCard={() => true}
        onToggle={() => {}}
        needsYou={[
          pointer({ ...ESCALATED, kind: 'COORDINATOR_QUESTION' }, false),
          pointer({ ...ESCALATED, itemId: 'unanchored', kind: 'INTEGRATION_ERROR', escalatedAt: null, waitingSince: null }, false),
          pointer({ ...PAUSED, itemId: 'merge', kind: 'PROMOTION_APPROVAL' }, false),
          pointer(ESCALATED, false),
        ]}
      />,
    );
    expect(html).toContain('aria-label="1 waiting:');
    expect(html).toContain(ESCALATED.title);
    expect(html).not.toContain('unanchored');
  });

  it('names an escalation in its session row’s word, then the item, with how long it has been theirs', () => {
    const html = drawn([pointer(ESCALATED, true)]);
    expect(html).toContain(`>Escalated to you · ${ESCALATED.title}<`);
    expect(html).toContain('>3h 10m<');
    expect(html).toContain(
      `aria-label="1 waiting: Escalated to you · ${ESCALATED.title}"`,
    );
  });

  it('is drawn for an exception alone, with no question waiting', () => {
    expect(drawn([])).toBe('');
    expect(drawn([pointer(ESCALATED, false)])).toContain('decision-strip-line');
  });

  it('names the pause by its own title, which is its card’s heading', () => {
    const html = drawn([pointer(PAUSED, false, 19 * MINUTE)]);
    expect(html).toContain('>The coordinator paused itself<');
    expect(html).not.toContain('Escalated to you');
  });

  it('puts them ahead of every question, as the conversation draws them, and counts them all', () => {
    // The evidence row is older, and is still named second: its card waits at the foot of the
    // conversation, under every message — the exception's is among them.
    const html = drawn([pointer(ESCALATED, true)], [evidence()]);
    expect(html).toContain(`>Escalated to you · ${ESCALATED.title}<`);
    expect(html).not.toContain('>the derived pending queue<');
    expect(html).toContain(wayPosition(1, 2));
  });

  it('points up at a card above the reader, and down at one that is not', () => {
    expect(caretOf(drawn([pointer(ESCALATED, true)]))).toBe('↑');
    expect(caretOf(drawn([pointer(ESCALATED, false)]))).toBe('↓');
    // A question is never above: its card is at the foot.
    expect(caretOf(drawn([], [evidence()]))).toBe('↓');
  });
});

/** Which elements were scrolled to and marked, in order. jsdom has neither `scrollIntoView` nor Web
 *  Animations, so these are the whole implementations rather than spies over them. */
const scrolled: Element[] = [];
const marked: Element[] = [];

beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = function (
    this: Element,
  ): void {
    scrolled.push(this);
  };
  (Element.prototype as unknown as { animate: () => unknown }).animate = function (
    this: Element,
  ): unknown {
    marked.push(this);
    return { pause() {}, play() {} };
  };
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  scrolled.length = 0;
  marked.length = 0;
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  container?.remove();
  container = null;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

/** The strip over the conversation's cards, wired the way `SessionDecisionStrip` wires the press. */
async function page(
  exceptions: ExceptionCardPointer[],
  pending: PendingDecisionRow[] = [],
): Promise<HTMLElement> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const node = document.createElement('div');
  document.body.appendChild(node);
  container = node;
  root = createRoot(node);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <DecisionStrip
            queue={queue(pending)}
            open={false}
            hasCard={() => true}
            onToggle={() => {}}
            exceptions={exceptions}
            onRevealException={(row) => revealOwnerItemCard(row.itemId)}
          />
          {exceptions.map(({ row }) => (
            <ItemAsCard key={row.itemId} projectId={PROJECT_ID} row={row} now={Date.now()} />
          ))}
        </QueryClientProvider>
      </MemoryRouter>,
    ),
  );
  return node;
}

const line = (scope: HTMLElement): HTMLButtonElement =>
  scope.querySelector<HTMLButtonElement>('.decision-strip-line')!;

/** The line's tip, read as a pointer arriving on it afresh. */
async function tip(element: Element): Promise<string | null> {
  await act(async () => element.dispatchEvent(new MouseEvent('mouseleave')));
  return hoverTooltip(element);
}

async function press(scope: HTMLElement): Promise<void> {
  await act(async () => {
    line(scope).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

describe('a press goes to the card', () => {
  it('scrolls to the escalation’s card and marks it as the one the press meant', async () => {
    const scope = await page([pointer(ESCALATED, true)]);
    const card = scope.querySelector(`#open-item-${ESCALATED.itemId}`);
    expect(card, 'the escalation’s card is not on the page').not.toBeNull();

    await press(scope);
    expect(scrolled).toEqual([card]);
    expect(marked).toEqual([card]);
  });

  it('reaches the pause by the same handle, though its card has an id of its own', async () => {
    const scope = await page([pointer(PAUSED, true)]);
    const card = scope.querySelector(`#fuse-${PAUSED.itemId}`);
    expect(card, 'the pause’s card is not on the page').not.toBeNull();

    await press(scope);
    expect(scrolled).toEqual([card]);
  });

  it('points the caret at the card the line names, not where the next press goes', async () => {
    const scope = await page([pointer(ESCALATED, true)], [evidence()]);
    expect(line(scope).querySelector('.decision-strip-caret')?.textContent).toBe('↑');

    await press(scope);
    // The line names the card it went to, above; the next press goes down, to the question at the
    // foot, but the arrow is about the words beside it (owner, 2026-11-25).
    expect(line(scope).querySelector('.decision-strip-title')?.textContent)
      .toBe(`Escalated to you · ${ESCALATED.title}`);
    expect(await tip(line(scope))).toBe(GO_TO_NEXT_CARD_HINT);
    expect(line(scope).querySelector('.decision-strip-caret')?.textContent).toBe('↑');
  });
});

describe('where the caret says the card is', () => {
  /** A card in a transcript scroller, each given the box a laid-out page would. */
  const placed = (view: [number, number], box: [number, number]): HTMLElement => {
    const scroller = document.createElement('div');
    scroller.className = 'workspace-sessions';
    const card = document.createElement('div');
    scroller.appendChild(card);
    const rect = ([top, bottom]: [number, number]) => () => ({ top, bottom, height: bottom - top } as DOMRect);
    scroller.getBoundingClientRect = rect(view);
    card.getBoundingClientRect = rect(box);
    return card;
  };

  it('is nothing to say once the card is on screen', () => {
    expect(cardSide(placed([100, 700], [300, 500]))).toBe('here');
    // Half of a short card showing is on screen; a sliver of a tall one is not.
    expect(cardSide(placed([100, 700], [680, 720]))).toBe('here');
    expect(cardSide(placed([100, 700], [690, 1200]))).toBe('below');
  });

  it('is above or below by the side the card is on', () => {
    expect(cardSide(placed([100, 700], [-400, 60]))).toBe('above');
    expect(cardSide(placed([100, 700], [900, 1100]))).toBe('below');
  });

  it('is unknown where the page has no layout, so the line falls back to what it was told', () => {
    expect(cardSide(placed([0, 0], [0, 0]))).toBeNull();
    expect(cardSide(document.createElement('div'))).toBeNull();
    expect(cardSide(null)).toBeNull();
  });
});

describe('the strip drawn in halves', () => {
  it('draws only the line as the capsule segment, and only the fold as the bar', () => {
    const both = { exceptions: [pointer(ESCALATED, true)], pending: [evidence()] };
    const half = (part: 'line' | 'fold'): string => renderToStaticMarkup(
      <DecisionStrip
        queue={{ ...queue(both.pending), waitingOnYou: [evidence()] }}
        open={false}
        hasCard={() => true}
        onToggle={() => {}}
        exceptions={both.exceptions}
        part={part}
      />,
    );
    const line = half('line');
    expect(line.startsWith('<span class="decision-strip"'), 'the capsule segment is not inline').toBe(true);
    expect(line).toContain(ESCALATED.title);
    expect(line).not.toContain('aria-expanded');
    const fold = half('fold');
    expect(fold).toContain('aria-expanded');
    expect(fold).not.toContain(ESCALATED.title);
  });
});

describe('Agent-First Landing AWAITING_OWNER candidate on DecisionRail', () => {
  const candidateDto = (over: Partial<ProjectLandingCandidateDto> = {}): ProjectLandingCandidateDto => ({
    id: '35CandAwait0000000001',
    projectId: PROJECT_ID,
    landingId: '35LandAwait0000000001',
    landingSessionId: '35LsessAwait000000001',
    serialKey: 'main',
    upstreamRef: 'refs/heads/main',
    baseSha: '11111112222222',
    sourceTaskIds: ['task-1', 'task-2'],
    sourceCommits: [],
    candidateCommitSha: 'aaaaaaa1111111',
    candidateTreeSha: 'bbbbbbb2222222',
    state: 'AWAITING_OWNER',
    policyRevision: 1,
    policySessionId: '35PsessAwait000000001',
    plan: null,
    gateVerdict: 'NEEDS_OWNER',
    gateSummary: 'Policy Gate requested owner review before landing.',
    landedSha: null,
    landedAt: null,
    catchUpAttempt: 0,
    catchUpFromId: null,
    failureCode: null,
    failureDetail: null,
    pullRequest: null,
    quiet: false,
    quietSeconds: null,
    createdAt: '2026-10-02T00:40:00.000Z',
    settledAt: null,
    ...over,
  });

  it('stamps data-owner-item-id on CandidateReceiptCard only when state === AWAITING_OWNER', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const awaitingHtml = renderToStaticMarkup(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <CandidateReceiptCard candidate={candidateDto()} projectId={PROJECT_ID} variant="inline" />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(awaitingHtml).toContain('data-owner-item-id="35CandAwait0000000001"');

    const verifyingHtml = renderToStaticMarkup(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <CandidateReceiptCard candidate={candidateDto({ state: 'VERIFYING' })} projectId={PROJECT_ID} variant="inline" />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(verifyingHtml).not.toContain('data-owner-item-id=');
  });

  it('includes synthesized AWAITING_OWNER PROMOTION_APPROVAL in needsYou and scrolls straight to [data-owner-item-id]', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const node = document.createElement('div');
    document.body.appendChild(node);
    container = node;
    root = createRoot(node);

    const cand = candidateDto();
    const awaitingRow = item({
      itemId: cand.id,
      kind: 'PROMOTION_APPROVAL',
      title: 'Ready to merge into main · 2 tasks',
      assignee: 'OWNER',
      assigneeReason: 'DEFAULT',
      escalatedAt: null,
      waitingSince: '2026-10-02T00:40:00.000Z',
      landingCandidateId: cand.id,
      actions: ['REVIEW'],
      requiredAction: 'Review and approve the merge to main.',
    });
    const legacyRow = item({
      itemId: 'legacy-promo',
      kind: 'PROMOTION_APPROVAL',
      title: 'Legacy promotion approval',
      assignee: 'OWNER',
      assigneeReason: 'DEFAULT',
      escalatedAt: null,
      waitingSince: '2026-10-02T00:30:00.000Z',
      landingCandidateId: null,
    });

    await act(async () =>
      root!.render(
        <MemoryRouter>
          <QueryClientProvider client={qc}>
            <DecisionStrip
              queue={queue()}
              open={false}
              hasCard={() => true}
              onToggle={() => {}}
              needsYou={[pointer(legacyRow, false), pointer(awaitingRow, false)]}
              onRevealException={(row) => revealOwnerItemCard(row.itemId)}
            />
            <CandidateReceiptCard candidate={cand} projectId={PROJECT_ID} variant="inline" />
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    );

    const btn = line(node);
    expect(btn).not.toBeNull();
    expect(btn.getAttribute('aria-label')).toBe('1 waiting: Ready to merge into main · 2 tasks');
    expect(btn.textContent).toContain('Ready to merge into main · 2 tasks');

    const card = node.querySelector(`[data-owner-item-id="${cand.id}"]`);
    expect(card).not.toBeNull();

    await press(node);
    expect(scrolled).toEqual([card]);
    expect(marked).toEqual([card]);
  });
});
