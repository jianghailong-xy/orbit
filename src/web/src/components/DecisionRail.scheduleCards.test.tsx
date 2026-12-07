// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ScheduleCard, SessionScheduleCardsResponse } from '@orbit/shared';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DecisionStrip,
  GO_TO_CARD,
  type OwnerRequestCardPointer,
  type PendingDecisionQueue,
  type QuestionCardPointer,
  type ScheduleCardStripPointer,
} from './DecisionRail';
import { scheduleCardPointers } from './ScheduleCards';

/**
 * A schedule card this conversation put up ("Create scheduled task?") on the pinned line. The row was in Needs you
 * and said "Waiting for approval", but nothing at the top of the conversation went to the card, which could be a long
 * scroll away (owner 2026-12-03).
 */

vi.mock('../api', () => ({ api: vi.fn() }));

const CREATE: ScheduleCardStripPointer = {
  id: '357Sched0leCard000001',
  label: 'Create scheduled task · Production Postgres daily check',
  ageSeconds: 5 * 60,
  above: true,
};
const REQUEST: OwnerRequestCardPointer = { id: '352Rq0wnerReq0est00002', title: 'Paste the staging key', ageSeconds: 60 };
const ASKED: QuestionCardPointer = { itemId: '34yQN4tOBrdOBqh7FajW9', question: 'Keep the old column?', ageSeconds: 7200 };

const queue = (): PendingDecisionQueue => ({
  decidingSessionId: '61DehW1OsRMagU5WxOb2yZ',
  count: 0,
  oldestAgeSeconds: null,
  pending: [],
  waitingOnYou: [],
});

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
});

describe('a schedule card on the pinned line', () => {
  it('names what it asks and the schedule, with its wait and the way up to it', () => {
    const html = renderToStaticMarkup(
      <DecisionStrip queue={queue()} open={false} onToggle={() => {}} scheduleCards={[CREATE]} />,
    );
    expect(html).toContain(`<span class="decision-strip-title">${CREATE.label}</span>`);
    expect(html).toContain('<span class="decision-strip-quiet">5m</span>');
    expect(html).toContain('<span class="decision-strip-caret" aria-hidden="true">↑</span>');
    expect(html).toContain(`aria-label="1 waiting: ${CREATE.label}"`);
  });

  it('leads with the list row’s amber "Needs you" and ends in a "Go to card" button; a phone keeps only the arrow', () => {
    const wide = renderToStaticMarkup(
      <DecisionStrip queue={queue()} open={false} onToggle={() => {}} scheduleCards={[CREATE]} ownerRequests={[REQUEST]} />,
    );
    expect(wide).toMatch(/<span class="decision-strip-needs"><svg[^]*?<\/svg>Needs you<\/span>/u);
    expect(wide).toContain(`<span class="decision-strip-pos">1 of 2</span>`);
    expect(wide).toContain(`<span class="decision-strip-go" aria-hidden="true">${GO_TO_CARD}<span class="decision-strip-caret" aria-hidden="true">`);
    const phone = renderToStaticMarkup(
      <DecisionStrip queue={queue()} open={false} onToggle={() => {}} scheduleCards={[CREATE]} phone />,
    );
    expect(phone).toContain('<span class="decision-strip-go" aria-hidden="true"><span class="decision-strip-caret" aria-hidden="true">↑</span></span>');
    expect(phone).not.toContain(GO_TO_CARD);
  });

  it('goes to the card, after the owner requests and ahead of the questions', () => {
    const went: string[] = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(
      <DecisionStrip
        queue={queue()}
        open={false}
        onToggle={() => {}}
        questions={[ASKED]}
        ownerRequests={[REQUEST]}
        scheduleCards={[CREATE]}
        onRevealQuestion={(itemId) => went.push(`question:${itemId}`)}
        onRevealOwnerRequest={(id) => went.push(`request:${id}`)}
        onRevealScheduleCard={(id) => went.push(`schedule:${id}`)}
      />,
    ));
    const line = () => host!.querySelector<HTMLButtonElement>('.decision-strip-line')!;
    for (let i = 0; i < 3; i += 1) act(() => line().click());
    expect(went).toEqual([`request:${REQUEST.id}`, `schedule:${CREATE.id}`, `question:${ASKED.itemId}`]);
  });
});

describe('scheduleCardPointers', () => {
  const card = (over: Partial<ScheduleCard>): ScheduleCard => ({
    id: 'c', kind: 'CREATE', state: 'PENDING', createdAt: '2026-12-03T08:00:00.000Z', title: 'Daily check', ...over,
  }) as ScheduleCard;
  const of = (cards: ScheduleCard[]) => ({ run: null, cards, records: [] }) as SessionScheduleCardsResponse;

  it('keeps only the cards still waiting on a press, oldest first, named by what they ask', () => {
    const now = Date.parse('2026-12-03T08:10:00.000Z');
    const pointers = scheduleCardPointers(of([
      card({ id: 'later', kind: 'UPDATE', title: null, createdAt: '2026-12-03T08:05:00.000Z' }),
      card({ id: 'done', state: 'ALLOWED' }),
      card({ id: 'first' }),
    ]), now);
    expect(pointers).toEqual([
      { id: 'first', label: 'Create scheduled task · Daily check', ageSeconds: 600 },
      { id: 'later', label: 'Allow a scheduled task change', ageSeconds: 300 },
    ]);
  });

  it('is empty with no answer yet', () => {
    expect(scheduleCardPointers(undefined)).toEqual([]);
  });
});
