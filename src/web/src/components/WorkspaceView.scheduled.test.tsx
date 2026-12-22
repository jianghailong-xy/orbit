import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * WHERE SCHEDULED TASKS MEET THE CONSOLE (docs/mocks/scheduled-tasks/web/02-board.png).
 *
 * The owner's rulings: Scheduled lives in the left navigation. A workspace's session list draws no run session and no
 * Scheduled runs row at the top; run sessions are reached from Scheduled, notifications, or direct session links.
 * What the conversation does draw is read from the composition, as the landing's place is (WorkspaceView.landingSession.test.tsx): the cards and change
 * lines a session put up, and in a run's session the strip and the report; its page is otherwise any session's.
 */

const SOURCE = readFileSync(new URL('./WorkspaceView.tsx', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('./Scheduled.css', import.meta.url), 'utf8');

describe('a workspace’s session list', () => {
  it('leaves scheduled run sessions out of the list, even ones a server sent', () => {
    expect(SOURCE).toContain("row.runSource !== 'SCHEDULE_CHANGE' && row.runSource !== 'SCHEDULE');");
    // Every list the column draws comes from those rows; nothing re-reads the raw answer for rows.
    expect(SOURCE).not.toMatch(/sessionsQ\.data \?\? \[\]\)\.slice\(\)/);
  });

  it('draws no Scheduled runs row and does not poll scheduled=1', () => {
    expect(SOURCE).not.toContain('session-scheduled-runs-row');
    expect(SOURCE).not.toContain('SCHEDULED_RUNS_FOLDER');
    expect(SOURCE).not.toContain('scheduledRunsQ');
  });
});

describe('a conversation', () => {
  it('draws its scheduled-task cards and change lines where they happened', () => {
    expect(SOURCE).toContain('const scheduleCards = useSessionScheduleCards(selectedTrashed ? null : selectedId);');
    expect(SOURCE).toMatch(
      /const scheduleInserts = useSessionScheduleInserts\(\n\s+selectedTrashed \? null : selectedId,\n\s+scheduleCards,\n\s+timelinePlacement,\n\s+scheduleRun,/,
    );
    expect(SOURCE).toMatch(/\[\.\.\.movedInserts, \.\.\.decisionReceipts, \.\.\.questionRecords, \.\.\.ownerRequestCards, \.\.\.scheduleInserts,/);
  });

  it('no longer seeds a new conversation for Change…: that is the schedule’s change conversation (§8.2)', () => {
    expect(SOURCE).not.toContain('composerText');
  });
});

describe('a run’s session (board 2/2 ⑤ ⑥)', () => {
  it('is known by the detail’s runSource and finds its run from the session alone', () => {
    expect(SOURCE).toContain("const isScheduleRun = detailForSelected?.runSource === 'SCHEDULE';");
    expect(SOURCE).toContain('useScheduleRunOfSession(isScheduleRun && !selectedTrashed ? selectedId : null, scheduleCards)');
    expect(SOURCE).not.toContain("searchParams.get('schedule')");
  });

  it('has an ordinary session’s header: no crumb, the title’s row and Follow in ⋯ (2026-11-19; one row 2026-11-26)', () => {
    expect(SOURCE).not.toContain('ScheduleRunCrumb');
    expect(SOURCE).not.toContain('scheduleRunHeadText');
    // The header is the title's row alone now, and Follow is a ⋯ item on every width, so no pill
    // is drawn on a phone for a schedule run's session either.
    expect(SOURCE).toContain('<SessionWatchBadges sessionId={selectedId} follow={false} />');
    expect(SOURCE).not.toContain('follow={isMobile}');
  });

  it('keeps the session column: a run’s session is an ordinary session page (owner 2026-11-19)', () => {
    expect(SOURCE).not.toContain('is-schedule-run');
    expect(CSS).not.toContain('is-schedule-run');
  });
});
