// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_ROW_ROTATE_CHANGE_MS,
  BACKGROUND_ROW_ROTATE_PER_NAME_MS,
  type BackgroundRow,
  type BackgroundRowInput,
  type BackgroundRowItem,
  type BgShell,
} from '@orbit/shared';
import type { RunEvent } from './Transcript';
import { hoverTooltip } from '../test/tooltipHover';
import { BackgroundShellsTray, lastAgentTurnStartedAt, lastUserMessageAt } from './BackgroundShellsTray';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, getBackgroundJobTail: vi.fn(), stopBackgroundJob: vi.fn() };
});
const { ApiError, getBackgroundJobTail, stopBackgroundJob } = await import('../api');

/**
 * The folded Background row draws what the shared rule says (src/shared backgroundRow.ts). Its
 * cases are read out of `background-row.fixture.json`, the file OrbitKit and Android read too, so
 * the three clients cannot drift; a copy of them here would be free to agree with a row no other
 * client draws.
 */

interface RowCase {
  case: string;
  list: BackgroundRowInput[];
  events?: RunEvent[];
  lastUserMessageAt: string | null;
  lastAgentTurnStartedAt?: string | null;
  sessionLive: boolean;
  expect: BackgroundRow;
}

/** A file of this repository, by both spellings: the web suite runs from `src/web`, a runner may
 *  start at the root. */
function fromRepo(...candidates: string[]): string {
  const found = candidates.map((each) => resolve(process.cwd(), each)).find(existsSync);
  if (!found) throw new Error(`none of ${candidates.join(', ')} is under ${process.cwd()}`);
  return readFileSync(found, 'utf8');
}

const fixture = JSON.parse(
  fromRepo('../shared/src/background-row.fixture.json', 'src/shared/src/background-row.fixture.json'),
) as { rotation: { perNameMs: number; changeMs: number }; cases: RowCase[] };

const css = fromRepo('src/index.css', 'src/web/src/index.css');

const shell = (s: BackgroundRowInput & Partial<BgShell>): BgShell => ({
  kind: 'shell',
  toolUseId: `toolu_${s.shellId}`,
  outputPath: '',
  ...s,
  description: s.description ?? undefined,
  endedAt: s.endedAt ?? undefined,
});

/** The person's message at `at`, as the event stream carries it. */
const userAt = (at: string | null, seq = 1): RunEvent[] =>
  at ? [{ seq, type: 'user', ts: at, turnId: `turn-${seq}`, payload: { text: 'Go on' } }] : [];

/** The agent's turn starting at `at`: an assistant event of its own turn. */
const agentTurnAt = (at: string | null | undefined, seq = 50): RunEvent[] =>
  at ? [{ seq, type: 'assistant', ts: at, turnId: `turn-agent-${seq}`, payload: { text: 'On it' } }] : [];

const MARK_CLASS: Record<BackgroundRowItem['mark'], string> = {
  running: 'running',
  done: 'ok',
  failed: 'err',
  killed: 'pending',
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

function render(list: BgShell[], events: RunEvent[], live: boolean) {
  act(() => root.render(<BackgroundShellsTray events={events} live={live} serverShells={list} />));
}

const one = (selector: string) => container.querySelector<HTMLElement>(selector);
const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
const toggle = () => act(() => one('.bg-tray-row')!.click());
const shownName = () => one('.bg-rot-name:not(.bg-rot-out)')?.textContent;

describe('the folded row, by background-row.fixture.json', () => {
  it('reads the rotation constants the shared rule uses', () => {
    expect(fixture.rotation).toEqual({
      perNameMs: BACKGROUND_ROW_ROTATE_PER_NAME_MS,
      changeMs: BACKGROUND_ROW_ROTATE_CHANGE_MS,
    });
  });

  it.each(fixture.cases.map((c) => [c.case, c] as const))('%s', (_name, c) => {
    // A case that carries its transcript is read through the reader, as every client must.
    if (c.events) {
      expect(lastUserMessageAt(c.events)).toBe(c.lastUserMessageAt);
      expect(lastAgentTurnStartedAt(c.events)).toBe(c.lastAgentTurnStartedAt ?? null);
    }
    render(
      c.list.map(shell),
      c.events ?? [...userAt(c.lastUserMessageAt), ...agentTurnAt(c.lastAgentTurnStartedAt)],
      c.sessionLive,
    );
    const want = c.expect;
    if (want.hidden) {
      expect(container.innerHTML).toBe('');
      return;
    }
    expect(one('.bg-tray-label')?.textContent).toBe(want.label);
    expect(container.textContent).not.toMatch(/total/);
    expect(one('.wt-expand')?.getAttribute('aria-label')).toBe(want.accessibilityLabel);

    const marks = all('.bg-tray-row .chat-tool-status');
    expect(marks).toHaveLength(1);
    if (want.name.mode === 'rotate') {
      expect(one('.bg-rot')?.getAttribute('aria-hidden')).toBe('true');
      expect(all('.bg-rot-name').map((n) => n.textContent)).toEqual([want.name.items[0].name]);
      expect(one('.bg-rot-name')?.dataset.truncate).toBe(want.name.items[0].truncate);
      expect(one('.bg-tray-name')).toBeNull();
      expect(marks[0].classList.contains('running')).toBe(true);
    } else {
      const item = want.name.item;
      expect(one('.bg-rot')).toBeNull();
      expect(one('.bg-tray-name')?.textContent).toBe(item.name);
      expect(one('.bg-tray-name')?.dataset.truncate).toBe(item.truncate);
      expect(marks[0].classList.contains(MARK_CLASS[item.mark])).toBe(true);
    }

    if (want.countLine === null) {
      expect(one('.bg-tray-count')).toBeNull();
    } else {
      expect(one('.bg-tray-count')?.textContent).toBe(want.countLine);
    }

    // As the Agents row: the name, then past the spacer the count, the mark, the arrow at the edge.
    const name = one(want.name.mode === 'rotate' ? '.bg-rot' : '.bg-tray-name')!;
    const order = [name, one('.wt-spacer')!, one('.bg-tray-count'), marks[0], one('.wt-expand')!].filter(
      (el): el is HTMLElement => el !== null,
    );
    const rowChildren = [...one('.bg-tray-row')!.children];
    expect(order.map((el) => rowChildren.indexOf(el))).toEqual(
      [...order.map((el) => rowChildren.indexOf(el))].sort((a, b) => a - b),
    );
    expect(order.every((el) => rowChildren.includes(el))).toBe(true);
    expect(rowChildren.slice(-2)).toEqual([marks[0], one('.wt-expand')]);
    if (want.countLine !== null) expect(rowChildren.slice(-3, -2)).toEqual([one('.bg-tray-count')]);
  });

  it('lets the rotating names, not the spacer, take the free space', () => {
    expect(css).toMatch(/\.bg-rot\s*\{[^}]*flex:\s*1 1 auto/);
    expect(css).toMatch(/\.bg-rot \+ \.wt-spacer\s*\{[^}]*flex:\s*none/);
  });

  it('draws the one name in the brand tint, as the Tasks card draws its .ct-one', () => {
    expect(css).toMatch(/\.ct-one,\s*\.bg-tray-name\s*\{[^}]*color:\s*var\(--brand\)/);
    expect(css).toMatch(/\.bg-rot-name\s*\{[^}]*color:\s*var\(--brand\)/);
  });
});

// Three running, the newest started last in the list: the row names it first.
const THREE = [
  shell({ shellId: 'bgj_a', command: '', description: 'web tsc + full Vitest suite', startedSeq: 10, status: 'running', endedAt: null }),
  shell({ shellId: 'bgj_b', command: '', description: 'OrbitKit swift test', startedSeq: 20, status: 'running', endedAt: null }),
  shell({ shellId: 'bgj_c', command: '', description: 'apiserver tsc + full npm test', startedSeq: 30, status: 'running', endedAt: null }),
];
const NEWEST_FIRST = ['apiserver tsc + full npm test', 'OrbitKit swift test', 'web tsc + full Vitest suite'];
const SINCE = userAt('2026-11-16T02:40:00.000Z');

describe('the rotation', () => {
  it('pushes the next name up every 3000 ms in a 300 ms change, newest first, and loops', () => {
    vi.useFakeTimers();
    render(THREE, SINCE, true);
    const rot = one('.bg-rot')!;
    expect(rot.classList.contains('is-push')).toBe(true);
    expect(rot.style.getPropertyValue('--bg-rot-change')).toBe(`${BACKGROUND_ROW_ROTATE_CHANGE_MS}ms`);
    expect(shownName()).toBe(NEWEST_FIRST[0]);

    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS - 1));
    expect(shownName()).toBe(NEWEST_FIRST[0]);
    act(() => vi.advanceTimersByTime(1));
    // Mid-change: the old name leaves, the new one comes in.
    expect(one('.bg-rot-out')?.textContent).toBe(NEWEST_FIRST[0]);
    expect(one('.bg-rot-in')?.textContent).toBe(NEWEST_FIRST[1]);
    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_CHANGE_MS));
    expect(one('.bg-rot-out')).toBeNull();
    expect(one('.bg-rot-in')).toBeNull();
    expect(shownName()).toBe(NEWEST_FIRST[1]);

    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS * 2));
    expect(shownName()).toBe(NEWEST_FIRST[0]);
    // The count and the label never move.
    expect(one('.bg-tray-count')?.textContent).toBe('3 running');
    expect(one('.wt-expand')?.getAttribute('aria-label')).toBe('Background processes, 3 running');
  });

  it('push is a translateY up; the change keyframes come from the shared change time', () => {
    expect(css).toMatch(/\.bg-rot\.is-push \.bg-rot-in\s*\{[^}]*animation:\s*bg-rot-push-in var\(--bg-rot-change\)/);
    expect(css).toMatch(/\.bg-rot\.is-push \.bg-rot-out\s*\{[^}]*animation:\s*bg-rot-push-out var\(--bg-rot-change\)/);
    expect(css).toMatch(/@keyframes bg-rot-push-in\s*\{\s*from\s*\{[^}]*translateY\(100%\)/);
    expect(css).toMatch(/@keyframes bg-rot-push-out\s*\{[\s\S]*?to\s*\{[^}]*translateY\(-100%\)/);
  });

  it('crossfades in place under prefers-reduced-motion: no translate', () => {
    vi.stubGlobal(
      'matchMedia',
      (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', media: query }) as MediaQueryList,
    );
    vi.useFakeTimers();
    render(THREE, SINCE, true);
    const rot = one('.bg-rot')!;
    expect(rot.classList.contains('is-fade')).toBe(true);
    expect(rot.classList.contains('is-push')).toBe(false);
    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS));
    expect(one('.bg-rot-out')?.textContent).toBe(NEWEST_FIRST[0]);
    expect(one('.bg-rot-in')?.textContent).toBe(NEWEST_FIRST[1]);

    expect(css).toMatch(/\.bg-rot\.is-fade \.bg-rot-in\s*\{[^}]*animation:\s*bg-rot-fade-in var\(--bg-rot-change\)/);
    expect(css).toMatch(/\.bg-rot\.is-fade \.bg-rot-out\s*\{[^}]*animation:\s*bg-rot-fade-out var\(--bg-rot-change\)/);
    for (const name of ['bg-rot-fade-in', 'bg-rot-fade-out']) {
      const body = css.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?\\}\\s*)\\}`))?.[1];
      expect(body, name).toMatch(/opacity/);
      expect(body, name).not.toMatch(/transform|translate/);
    }
    // And a stylesheet-only fallback, if the setting changes after the row was drawn.
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.bg-rot\.is-push \.bg-rot-in\s*\{\s*animation-name:\s*bg-rot-fade-in/,
    );
  });

  it('holds while the list is open, and carries on from the same name when it closes', () => {
    vi.useFakeTimers();
    render(THREE, SINCE, true);
    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS + BACKGROUND_ROW_ROTATE_CHANGE_MS));
    expect(shownName()).toBe(NEWEST_FIRST[1]);

    toggle();
    // Opened: the full name and the count; no rotating name.
    expect(one('.bg-tray-title')?.textContent).toBe('Background processes');
    expect(one('.bg-tray-count')?.textContent).toBe('3 running');
    expect(one('.bg-rot')).toBeNull();
    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS * 5));

    toggle();
    expect(shownName()).toBe(NEWEST_FIRST[1]);
    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS));
    expect(one('.bg-rot-in')?.textContent).toBe(NEWEST_FIRST[2]);
  });

  it('holds while the tab is hidden', () => {
    vi.useFakeTimers();
    render(THREE, SINCE, true);
    act(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS * 5));
    expect(shownName()).toBe(NEWEST_FIRST[0]);
    expect(one('.bg-rot-out')).toBeNull();

    act(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS + BACKGROUND_ROW_ROTATE_CHANGE_MS));
    expect(shownName()).toBe(NEWEST_FIRST[1]);
  });

  it('does not rotate a single running name', () => {
    vi.useFakeTimers();
    render([THREE[0]], SINCE, true);
    act(() => vi.advanceTimersByTime(BACKGROUND_ROW_ROTATE_PER_NAME_MS * 3));
    expect(one('.bg-rot')).toBeNull();
    expect(one('.bg-tray-name')?.textContent).toBe('web tsc + full Vitest suite');
  });
});

describe('the session it is fed', () => {
  const failedAt = '2026-11-16T02:45:00.000Z';
  const FAILED = [
    shell({ shellId: 'bgj_f', command: '', description: 'OrbitKit swift test', startedSeq: 10, status: 'failed', endedAt: failedAt }),
  ];

  const wakeEvents = (assistantAt: string): RunEvent[] => [
    ...userAt('2026-11-16T02:40:00.000Z'),
    // The control plane's wake: nothing typed, only its recorded note; the agent answers in its turn.
    {
      seq: 2,
      type: 'user',
      ts: '2026-11-16T02:46:00.000Z',
      turnId: 'turn-wake',
      payload: { text: '<background-job id="bgj_f">failed</background-job>', controlPlaneNote: '<background-job id="bgj_f">failed</background-job>' },
    },
    { seq: 3, type: 'assistant', ts: assistantAt, turnId: 'turn-wake', payload: { text: 'Fixing it' } },
  ];

  it('a wake turn is not a user message, but it is the agent\'s turn: it clears the failed item', () => {
    const events = wakeEvents('2026-11-16T02:46:05.000Z');
    expect(lastUserMessageAt(events)).toBe('2026-11-16T02:40:00.000Z');
    expect(lastAgentTurnStartedAt(events)).toBe('2026-11-16T02:46:00.000Z');
    render(FAILED, events, true);
    expect(container.innerHTML).toBe('');
  });

  it('a failed bg_run job leaves the row once a later agent turn starts', () => {
    const job = [
      shell({ shellId: 'bgj_j', kind: 'job', command: 'npm run build', description: 'Release build', startedSeq: 10, status: 'failed', endedAt: failedAt }),
    ];
    const before = userAt('2026-11-16T02:40:00.000Z');
    render(job, [...before, ...agentTurnAt('2026-11-16T02:44:00.000Z')], true);
    expect(one('.bg-tray-name')?.textContent).toBe('Release build');
    render(job, [...before, ...agentTurnAt('2026-11-16T02:44:00.000Z'), ...agentTurnAt('2026-11-16T02:50:00.000Z', 60)], true);
    expect(container.innerHTML).toBe('');
  });

  it('reads the start of the latest agent turn from the earliest event of that turn', () => {
    expect(lastAgentTurnStartedAt(userAt('2026-11-16T02:40:00.000Z'))).toBeNull();
    const events: RunEvent[] = [
      { seq: 1, type: 'assistant', ts: '2026-11-16T02:41:00.000Z', turnId: 't1', payload: {} },
      { seq: 2, type: 'assistant', ts: '2026-11-16T02:42:00.000Z', turnId: 't2', payload: {} },
      { seq: 3, type: 'tool_use', ts: '2026-11-16T02:43:00.000Z', turnId: 't2', payload: {} },
    ];
    expect(lastAgentTurnStartedAt(events)).toBe('2026-11-16T02:42:00.000Z');
  });

  it("the person's next message folds it away", () => {
    render(FAILED, [...userAt('2026-11-16T02:40:00.000Z'), ...userAt('2026-11-16T02:47:00.000Z', 2)], true);
    expect(container.innerHTML).toBe('');
  });

  it('a session that is not live drops its stale running items (sessionLive)', () => {
    render([THREE[0]], SINCE, false);
    expect(container.innerHTML).toBe('');
  });
});

describe('the opened list', () => {
  it('lists every process, bg_run jobs among them, drawn as a background command (no kind chip)', () => {
    const list = [
      shell({ shellId: 'bq1x7m', command: 'make backfill', description: 'Backfill the events', startedSeq: 5, status: 'done', endedAt: '2026-11-16T02:30:00.000Z' }),
      shell({ shellId: 'bgj_9k2', kind: 'job', command: 'npm test -w @orbit/web', description: 'web suite', startedSeq: 20, status: 'running', endedAt: null }),
      shell({ shellId: 'bgj_7aa', kind: 'job', command: 'swift test', description: '', startedSeq: 30, status: 'failed', endedAt: '2026-11-16T02:45:00.000Z' }),
    ];
    render(list, SINCE, true);
    // Folded: the running one is named, the failure not counted; the done one ended before the last message.
    expect(one('.bg-tray-name')?.textContent).toBe('web suite');
    expect(one('.bg-tray-count')?.textContent).toBe('1 running');

    toggle();
    const rows = all('.bg-shell');
    expect(rows.map((r) => r.querySelector('.bg-shell-cmd')?.textContent)).toEqual([
      'Backfill the events',
      'web suite',
      'swift test',
    ]);
    expect(rows.map((r) => r.querySelector('.bg-shell-id')?.textContent)).toEqual(['bq1x7m', 'bgj_9k2', 'bgj_7aa']);
    expect(one('.bg-shell-kind')).toBeNull();
    expect(one('.wt-expand')?.getAttribute('aria-label')).toBe('Hide background processes');
    expect(container.textContent).not.toMatch(/total/);
  });
});

// A job's row opens in place, like any row (2026-12-17, replacing R1's click-to-scroll); opened, it
// offers its Job card. R3: a running job's row can stop it.
// A failed job is no longer counted (E2, revised 2026-11-21): the person can do nothing about it.
describe('a bg_run job in the opened list', () => {
  const JOBS = [
    shell({ shellId: 'bgj_run', kind: 'job', command: 'npm test -w @orbit/web', description: 'web suite', startedSeq: 20, status: 'running', endedAt: null, stoppable: true }),
    shell({ shellId: 'bgj_bad', kind: 'job', command: 'swift test', description: 'OrbitKit swift test', startedSeq: 30, status: 'failed', endedAt: '2026-11-16T02:45:00.000Z' }),
  ];
  const rowOf = (id: string) => all('.bg-shell').find((r) => r.querySelector('.bg-shell-id')?.textContent === id)!;

  it('does not count a failed job', () => {
    render(JOBS, SINCE, true);
    expect(one('.bg-tray-count')?.textContent).toBe('1 running');
    expect(one('.bg-tray-count .ct-failed')).toBeNull();
  });

  it('opens in place when tapped, even with its Job card on the page, and Go to card scrolls there', () => {
    const cardEl = document.createElement('div');
    cardEl.dataset.bgJob = 'bgj_bad';
    const scrolled = vi.fn();
    cardEl.scrollIntoView = scrolled;
    document.body.appendChild(cardEl);
    try {
      render(JOBS, SINCE, true);
      toggle();
      act(() => rowOf('bgj_bad').querySelector<HTMLElement>('.bg-shell-head')!.click());
      expect(rowOf('bgj_bad').classList.contains('bg-shell-open')).toBe(true);
      expect(scrolled).not.toHaveBeenCalled();
      act(() => rowOf('bgj_bad').querySelector<HTMLElement>('.bg-shell-goto')!.click());
      expect(scrolled).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
      expect(one('.bg-tray-list'), 'the list folds').toBeNull();
    } finally {
      cardEl.remove();
    }
  });

  it('opens without Go to card when its card is not on the page', () => {
    render(JOBS, SINCE, true);
    toggle();
    act(() => rowOf('bgj_bad').querySelector<HTMLElement>('.bg-shell-head')!.click());
    expect(rowOf('bgj_bad').classList.contains('bg-shell-open')).toBe(true);
    expect(rowOf('bgj_bad').querySelector('.bg-shell-goto')).toBeNull();
  });

  it('closes again on a second tap', () => {
    render(JOBS, SINCE, true);
    toggle();
    const head = () => rowOf('bgj_bad').querySelector<HTMLElement>('.bg-shell-head')!;
    act(() => head().click());
    act(() => head().click());
    expect(rowOf('bgj_bad').classList.contains('bg-shell-open')).toBe(false);
  });

  // docs/mocks/web-tooltips-c ① and ③: the title's tip repeats the title, only when it is cut off, in the mono font.
  // The command is not hovered out over the page: it is in the job's details.
  const sized = (el: HTMLElement, client: number, scroll: number) => {
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: client });
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scroll });
  };

  it('opens no tip on a title that fits, and never shows the command over it', async () => {
    render(JOBS, SINCE, true);
    toggle();
    const title = rowOf('bgj_run').querySelector<HTMLElement>('.bg-shell-cmd')!;
    sized(title, 300, 300);
    expect(await hoverTooltip(title)).toBeNull();
  });

  it('shows a cut-off title in full, wide and monospace', async () => {
    render(JOBS, SINCE, true);
    toggle();
    const title = rowOf('bgj_run').querySelector<HTMLElement>('.bg-shell-cmd')!;
    sized(title, 40, 300);
    expect(await hoverTooltip(title)).toBe('web suite');
    const tip = document.querySelector('[role="tooltip"]')!;
    expect(tip.classList.contains('orbit-tooltip-wide')).toBe(true);
    expect(tip.classList.contains('orbit-tooltip-mono')).toBe(true);
  });

  it('offers Stop on a running job its runner can stop, behind a confirm that calls the stop route', async () => {
    vi.mocked(stopBackgroundJob).mockReset().mockResolvedValue({ jobId: 'bgj_run', status: 'stopping' });
    act(() => root.render(<BackgroundShellsTray sessionId="34ySession" events={SINCE} live serverShells={JOBS} />));
    toggle();
    expect(rowOf('bgj_bad').querySelector('.bg-shell-stop'), 'not on a job that ended').toBeNull();
    const stop = rowOf('bgj_run').querySelector<HTMLElement>('.bg-shell-stop button')!;
    expect(stop.textContent).toBe('Stop');
    await act(async () => stop.click());
    expect(stopBackgroundJob).not.toHaveBeenCalled();
    const popup = document.body.querySelector<HTMLElement>('.orbit-popconfirm')!;
    expect(popup.querySelector('.orbit-popconfirm-title')?.textContent).toBe('Stop this job?');
    await act(async () => [...popup.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Stop')!.click());
    expect(stopBackgroundJob).toHaveBeenCalledWith('34ySession', 'bgj_run');
    // The press did not open the row.
    expect(rowOf('bgj_run').classList.contains('bg-shell-open')).toBe(false);
  });

  it('hides Stop where the list marks the job not stoppable (an older runner)', () => {
    const older = JOBS.map((j) => ({ ...j, stoppable: false }));
    act(() => root.render(<BackgroundShellsTray sessionId="34ySession" events={SINCE} live serverShells={older} />));
    toggle();
    expect(one('.bg-shell-stop')).toBeNull();
  });

  const tailOf = (jobId: string, status: string, lines: string[], extra = {}) => ({
    jobId, status, exitCode: null, lines, truncated: false, outputBytes: 1, readAt: '2026-12-25T00:00:00.000Z', ...extra,
  });
  const read = vi.mocked(getBackgroundJobTail);
  const openRow = async (jobId: string, list: BgShell[] = JOBS) => {
    act(() => root.render(<BackgroundShellsTray sessionId="34ySession" events={SINCE} live serverShells={list} where="orbit-ws01" />));
    toggle();
    expect(read, 'nothing is read for a closed row').not.toHaveBeenCalled();
    await act(async () => rowOf(jobId).querySelector<HTMLElement>('.bg-shell-head')!.click());
  };
  const lines = () => all('.job-out-line').map((el) => el.textContent);
  const foot = () => one('.job-out-foot > span')?.textContent;
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  describe('the output of an opened row', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      read.mockReset();
    });

    it("is a running job's newest lines, read every 5 s while the row is open, its progress folded to the newest", async () => {
      const PUSH = ['pushing config...', 'pushing disk... this will take a while...'];
      read.mockResolvedValue(tailOf('bgj_run', 'running', [...PUSH, '0%', '3%', '4%', '42%']));
      await openRow('bgj_run');
      expect(read).toHaveBeenCalledWith('34ySession', 'bgj_run');
      expect(lines()).toEqual([...PUSH, '42%3 more like this ›']);
      expect(foot()).toBe('Live · checked every 5 s');

      act(() => one('.job-out-fold')!.click());
      expect(lines()).toEqual([...PUSH, '0%', '3%', '4%', '42%Fold']);

      // An opened run stays open as it grows.
      read.mockResolvedValue(tailOf('bgj_run', 'running', [...PUSH, '0%', '3%', '4%', '42%', '43%'], { outputBytes: 2 }));
      await advance(5_000);
      expect(lines()).toHaveLength(7);
      act(() => one('.job-out-fold')!.click());
      expect(lines()).toEqual([...PUSH, '43%4 more like this ›']);

      await act(async () => rowOf('bgj_run').querySelector<HTMLElement>('.bg-shell-head')!.click());
      await advance(20_000);
      expect(read, 'a closed row stops asking').toHaveBeenCalledTimes(2);
    });

    const PUSHING = ['pushing config...', 'pushing disk... this will take a while...'];

    it('keeps the context above a long progress count, and opens it on the lines the runner sent', async () => {
      // 100 percentages: the runner sent the last three and counted the 97 before them.
      read.mockResolvedValue(tailOf('bgj_run', 'running', [...PUSHING, '97%', '98%', '99%'], { lineCounts: [1, 1, 98, 1, 1] }));
      await openRow('bgj_run');
      expect(lines()).toEqual([...PUSHING, '99%99 more like this ›']);
      expect(one('.job-out-note'), 'no earlier line is missing').toBeNull();

      act(() => one('.job-out-fold')!.click());
      expect(lines()).toEqual([...PUSHING, '97%', '98%', '99%Fold']);
      expect(all('.job-out-note').map((el) => el.textContent)).toEqual(['97 earlier lines like this are not shown.']);
    });

    it('offers nothing to press on a run whose other lines were not sent, and says so', async () => {
      read.mockResolvedValue(tailOf('bgj_run', 'running', [...PUSHING, '99%'], { lineCounts: [1, 1, 100] }));
      await openRow('bgj_run');
      expect(lines()).toEqual([...PUSHING, '99%99 more like this, not shown']);
      expect(one('.job-out-fold')).toBeNull();
    });

    it("reads an ended job's output once, and says how it ended", async () => {
      read.mockResolvedValue(tailOf('bgj_bad', 'failed', ['boom'], { exitCode: 1, truncated: true }));
      await openRow('bgj_bad');
      expect(lines()).toEqual(['boom']);
      expect(one('.job-out-note')?.textContent).toBe('Earlier lines are not shown.');
      expect(foot()).toMatch(/^Ended 16 Nov, \d\d:\d\d · exit 1$/);
      await advance(60_000);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('tells a read that failed from an output that is empty', async () => {
      read.mockResolvedValue(tailOf('bgj_run', 'running', []));
      await openRow('bgj_run');
      expect(one('.job-out-say')?.textContent).toBe('No output yet.');
      read.mockRejectedValue(new ApiError('offline', 503, 'RUNNER_OFFLINE'));
      await advance(5_000);
      expect(one('.job-out-say')?.textContent).toBe("Can't reach orbit-ws01 to read the output. Trying again every 30 s.");
    });

    it('keeps the lines already read when the runner goes offline', async () => {
      read.mockResolvedValueOnce(tailOf('bgj_run', 'running', ['one']));
      read.mockRejectedValue(new ApiError('offline', 503, 'RUNNER_OFFLINE'));
      await openRow('bgj_run');
      await advance(5_000);
      expect(lines()).toEqual(['one']);
      expect(one('.job-out-foot > .is-warn')?.textContent).toMatch(/^Can't reach orbit-ws01\. Last read \d\d:\d\d\.$/);
    });

    it('says when a running job has written nothing new for a while', async () => {
      read.mockResolvedValue(tailOf('bgj_run', 'running', ['one']));
      await openRow('bgj_run');
      await advance(4 * 60_000);
      expect(foot()).toBe('Live · checked every 5 s');
      await advance(2 * 60_000);
      expect(one('.job-out-foot > .is-warn')?.textContent).toMatch(/^Live · no new output for [56]m$/);
    });

    it('shows the lines the job reported when its runner no longer keeps them', async () => {
      read.mockRejectedValue(new ApiError('gone', 404, 'BACKGROUND_JOB_OUTPUT_GONE'));
      await openRow('bgj_bad', JOBS.map((j) => ({ ...j, latestOutput: 'last words\n' })));
      expect(lines()).toEqual(['last words']);
      expect(one('.job-out-note')?.textContent).toBe(
        'The runner no longer keeps this output. These are the last lines the job reported.',
      );
    });

    it('stops following when scrolled up, and Newest goes back', async () => {
      read.mockResolvedValue(tailOf('bgj_run', 'running', ['one', 'two']));
      await openRow('bgj_run');
      const pre = one('.job-out-lines')!;
      Object.defineProperty(pre, 'scrollHeight', { configurable: true, value: 400 });
      Object.defineProperty(pre, 'clientHeight', { configurable: true, value: 140 });
      const scroll = () => act(() => { pre.dispatchEvent(new Event('scroll')); });
      pre.scrollTop = 100;
      scroll();
      await advance(5_000);
      expect(pre.scrollTop, 'a new answer leaves the reader where they are').toBe(100);
      act(() => one('.job-out-newest')!.click());
      expect(pre.scrollTop).toBe(400);
      expect(one('.job-out-newest')).toBeNull();
      await advance(5_000);
      expect(pre.scrollTop).toBe(400);
    });

    it('keeps the command to one line, with the whole of it and the id behind a click', async () => {
      read.mockResolvedValue(tailOf('bgj_run', 'running', ['one']));
      await openRow('bgj_run', JOBS.map((j) => ({ ...j, outputPath: '/runs/x.output' })));
      expect(one('.chat-job-meta')).toBeNull();
      act(() => one('.bg-shell-command')!.click());
      expect(one('.chat-pre-wrap.cmd')?.textContent).toBe('$ npm test -w @orbit/web');
      expect(one('.chat-job-meta')?.textContent).toBe('bgj_run · job · on orbit-ws01 · /runs/x.output');
      act(() => one('.bg-shell-command-less')!.click());
      expect(one('.bg-shell-command')).not.toBeNull();
    });
  });
});
