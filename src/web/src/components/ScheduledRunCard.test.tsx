// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseScheduledRunBlock, type ScheduledRunCard as Card } from '@orbit/shared';
import { Transcript, type RunEvent } from './Transcript';

/**
 * A scheduled run's opening turn — the control plane's `<scheduled-run>` block, then the schedule's
 * prompt — is drawn as the run it starts (board docs/mocks/scheduled-run-opening-card), not as the
 * owner's own bubble: from the card recorded beside the echo, or read off the text of a turn echoed
 * before the card was recorded.
 */

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const PROMPT = '【定时专检：EU-TTP 机房 app_id=55 就绪日】\n只查 EU-TTP（euttp）的 app_id=55。';

/** The block as apiserver schedules/schedule-run-block.ts writes it (the reader is pinned to it there). */
const TEXT = [
  '<scheduled-run>',
  '  Run 17 of "[EU-TTP] app_id=55 就绪日 18:00 专检", planned 2026-12-04T10:00:00Z (18:00 Asia/Singapore), started 10:00:02Z.',
  '  The person asked: "Create scheduled tasks separately for US_TTP, EU_TTP, and SG with app_id = 55 — EU_TTP one"',
  '  Last run: NO_CHANGE on 2026-12-03.',
  '  Already reported (do not report again; link these instead of opening new ones):',
  '    olap-ready:euttp:app55:2026-11-17  baseline',
  '    olap-ready:euttp:app55:2026-11-21  first reported 2026-11-22',
  '    olap-ready:euttp:app55:2026-11-20  first reported 2026-11-22',
  '    olap-ready:euttp:app55:20261125  first reported 2026-11-26',
  '  Note from the last run: 读数来源与时刻：',
  '1) EU 的 olap_info 直读 @10:03Z。',
  '小结：本轮正常。',
  '  Access: OPEN_PR.',
  '  When you are done, call mcp__orbit__schedule_run_report exactly once.',
  '  Ending your turn without it fails this run (NO_REPORT) unless something is set to wake you: a bg_run job, a SubAgent, schedule_wakeup, task_await or session_await.',
  '</scheduled-run>',
  PROMPT,
].join('\n');

const SCHEDULE_ID = '01a24080-0000-7000-8000-000000000055';
const CARD: Card = { scheduleId: SCHEDULE_ID, ...parseScheduledRunBlock(TEXT)! };

function opening(payload: Record<string, unknown>): RunEvent {
  return { seq: 1, type: 'user', turnId: 'turn-1', ts: '2026-12-04T10:00:02.000Z', payload };
}

async function mount(events: RunEvent[]) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <Transcript events={events} />
      </MemoryRouter>,
    );
  });
}

const card = () => container.querySelector('.src');
const text = (selector: string) => card()!.querySelector(selector)?.textContent;

describe('the turn that opens a scheduled run', () => {
  it('draws the run, folded, instead of the owner\'s bubble', async () => {
    await mount([opening({ text: TEXT, scheduledRun: CARD })]);

    expect(card(), `no card was drawn:\n${container.innerHTML}`).not.toBeNull();
    expect(container.querySelector('.chat-user'), 'the turn was also drawn as the owner\'s message').toBeNull();
    expect(card()!.hasAttribute('data-orbit-round')).toBe(true);
    expect(text('.tsc-head')).toBe('Scheduled run startedRun 17');
    expect(text('.tsc-title')).toBe('[EU-TTP] app_id=55 就绪日 18:00 专检');
    expect(text('.tsc-where')).toBe('Asked: “Create scheduled tasks separately for US_TTP, EU_TTP, and SG with app_id = 55 — EU_TTP one”');
    const facts = [...card()!.querySelectorAll('.src-facts dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
    expect(facts.map(([label]) => label)).toEqual(['Last run', 'Already reported', 'Note']);
    expect(facts[0]![1]).toBe('No change · Dec 3');
    // The newest three keys, then a count of the rest; no dates while folded.
    expect([...card()!.querySelectorAll('.src-key')].map((k) => k.textContent)).toEqual([
      'olap-ready:euttp:app55:20261125', 'olap-ready:euttp:app55:2026-11-20', 'olap-ready:euttp:app55:2026-11-21',
    ]);
    expect(text('.src-key-more')).toBe('+1 more');
    expect(card()!.querySelector('.src-note')?.className).toContain('is-folded');
    expect(text('.src-note')).toBe('读数来源与时刻：\n1) EU 的 olap_info 直读 @10:03Z。\n小结：本轮正常。');
    expect(card()!.querySelector('.src-prompt')?.className).toContain('is-folded');
    expect(text('.src-prompt')).toContain('只查 EU-TTP（euttp）的 app_id=55。');
    // The protocol is not on the card; the turn, verbatim, is one disclosure away.
    const drawn = card()!.cloneNode(true) as Element;
    drawn.querySelector('details.src-raw')!.remove();
    expect(drawn.textContent).not.toContain('schedule_run_report');
    expect(text('details.src-raw summary')).toBe('Show what the agent was handed');
    expect(text('details.src-raw pre')).toBe(TEXT);
    const link = card()!.querySelector<HTMLAnchorElement>('.tsc-links a');
    expect(link?.textContent).toBe('Open the scheduled task ↗');
    expect(link?.getAttribute('href')).toBe(`/scheduled?id=${SCHEDULE_ID}`);
    expect(text('.tsc-meta')).toMatch(/^Run 17 · planned 18:00 Asia\/Singapore/);
  });

  it('opens to every key with its first report, the whole note and the whole prompt', async () => {
    await mount([opening({ text: TEXT, scheduledRun: CARD })]);
    const more = [...card()!.querySelectorAll('button.src-more')].find((b) => b.textContent === 'Show details')!;
    await act(async () => { more.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    expect([...card()!.querySelectorAll('.src-key')].map((k) => k.textContent)).toEqual([
      'olap-ready:euttp:app55:20261125Nov 26',
      'olap-ready:euttp:app55:2026-11-20Nov 22',
      'olap-ready:euttp:app55:2026-11-21Nov 22',
      'olap-ready:euttp:app55:2026-11-17baseline',
    ]);
    expect(card()!.querySelector('.src-key-more')).toBeNull();
    expect(card()!.querySelector('.src-note')?.className).not.toContain('is-folded');
    expect(card()!.querySelector('.src-prompt')?.className).not.toContain('is-folded');
    expect([...card()!.querySelectorAll('button.src-more')].map((b) => b.textContent)).toEqual(['Hide details']);
  });

  it('reads a turn echoed before the card was recorded off its text, with no schedule to open', async () => {
    await mount([opening({ text: TEXT })]);

    expect(container.querySelector('.chat-user')).toBeNull();
    expect(text('.tsc-title')).toBe('[EU-TTP] app_id=55 就绪日 18:00 专检');
    expect(card()!.querySelector('.tsc-links a')).toBeNull();
  });

  it('says what fired a condition run', async () => {
    const fired: Card = {
      ...CARD, trigger: 'CONDITION',
      firing: { condition: 'Raw used above 90%', reading: '90.4%', held: '10 min' },
    };
    await mount([opening({ text: TEXT, scheduledRun: fired })]);

    expect(text('.tsc-head')).toBe('Condition run startedRun 17');
    const first = card()!.querySelector('.src-facts dt');
    expect(first?.textContent).toBe('Fired because');
    expect(first?.nextElementSibling?.textContent).toBe('Raw used above 90% · 90.4%, held 10 min');
    expect(text('.tsc-meta')).toMatch(/^Run 17 · fired 18:00 Asia\/Singapore/);
  });

  it('leaves a block it cannot read as the owner\'s words', async () => {
    await mount([opening({ text: '<scheduled-run>\n  Run seventeen\n</scheduled-run>\nhello' })]);
    expect(card()).toBeNull();
    expect(container.querySelector('.chat-user')).not.toBeNull();
  });
});
