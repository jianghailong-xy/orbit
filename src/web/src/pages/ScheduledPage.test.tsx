// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEDULE_COPY, t } from '@orbit/shared';
import { enterAccount, setAccounts } from '../lib/accounts';
import { acme, OWN } from '../test/teamAccount';
import {
  DRAFT_CARD,
  LIST_ROWS,
  SCHEDULE_NOW,
  SCHEDULE_TZ,
  WS,
  listAnswer,
  scheduleDetail,
} from '../test/scheduleFixtures';

vi.mock('../api', async (importOriginal) => {
  const api = vi.fn();
  // The session read goes through this file's api like every other read here.
  return { ...(await importOriginal<typeof import('../api')>()), api, getSession: (id: string) => api(`/sessions/${id}`) };
});
vi.mock('../lib/schedules', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/schedules')>()),
  viewerTimezone: () => 'Asia/Shanghai',
}));
// The session's conversation is the session page's own (SessionConversation and SessionComposer, via the Wiki chat's
// embedding), whose tests own it; here it is the session it was given.
vi.mock('../components/WikiChatPanel', () => ({
  SessionChat: ({ sessionId, scheduleRun, placeholder, headCard }: {
    sessionId: string; scheduleRun?: boolean; placeholder: string; headCard?: React.ReactNode;
  }) => (
    <div data-session-chat={sessionId} data-schedule-run={String(Boolean(scheduleRun))} data-placeholder={placeholder}>{headCard}</div>
  ),
  // Before the change conversation exists: its lead, and a composer whose words go through `create` (the session page's
  // composer itself is SessionChatNew's, tested in WikiChatPanel.sessionChat.test).
  SessionChatNew: ({ placeholder, lead, create, onCreated }: {
    placeholder: string; lead: React.ReactNode;
    create: (body: { content: string }) => Promise<{ sessionId: string }>;
    onCreated: (sessionId: string, message: { text: string; attachments: [] }) => void;
  }) => (
    <div data-session-chat-new="">
      {lead}
      <textarea placeholder={placeholder} />
      <button
        type="button"
        onClick={async (e) => {
          const text = (e.currentTarget.previousElementSibling as HTMLTextAreaElement).value;
          const created = await create({ content: text });
          onCreated(created.sessionId, { text, attachments: [] });
        }}
      >
        ↑
      </button>
    </div>
  ),
}));
const { api, ApiError } = await import('../api');
const { ScheduledPage } = await import('./ScheduledPage');
const apiMock = vi.mocked(api);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
};

interface Served {
  schedules?: typeof LIST_ROWS;
  drafts?: (typeof DRAFT_CARD)[];
  list?: ReturnType<typeof listAnswer>;
  /** Sessions whose read fails, as a deleted one's does. */
  goneSessions?: string[];
  /** Schedules with a change conversation open, by id (§8.2). */
  changes?: Record<string, string>;
}
const calls: Array<{ path: string; method: string; body: unknown }> = [];

function serve({ schedules = LIST_ROWS, drafts = [DRAFT_CARD], list, goneSessions = [], changes = {} }: Served = {}) {
  const open = { ...changes };
  apiMock.mockImplementation((async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    calls.push({ path, method, body: options.body });
    if (method === 'POST' && path === '/schedules/drafts') return { sessionId: 'sess-new', session: {} };
    const change = /^\/schedules\/([^/?]+)\/change$/.exec(path);
    if (change && method === 'POST') {
      open[decodeURIComponent(change[1]!)] = 'sess-change-new';
      return { sessionId: 'sess-change-new', created: true };
    }
    if (change) {
      const id = decodeURIComponent(change[1]!);
      const row = schedules.find((r) => r.id === id);
      return {
        sessionId: open[id] ?? null,
        opening: {
          scheduleId: id, title: row?.title ?? id, revision: 1, does: `${row?.title ?? id} does its check.`,
          when: 'Every day at 09:00 · Asia/Shanghai', runsIn: 'apiserver · Codex agent', may: 'Open a PR', costs: 'Up to 7 runs a week',
        },
      };
    }
    if (method !== 'GET') return {};
    if (path.startsWith('/schedules?') || path === '/schedules') return list ?? listAnswer(schedules);
    if (path === '/schedules/drafts') return { drafts };
    const detail = /^\/schedules\/([^/?]+)$/.exec(path);
    if (detail) return scheduleDetail(decodeURIComponent(detail[1]!));
    if (path === '/workspaces') return [WS.apiserver, WS.web, WS.baseline];
    if (path === '/sessions/sess-codex-watch') return { id: 'sess-codex-watch', title: 'Codex release watch' };
    const session = /^\/sessions\/([^/?]+)$/.exec(path);
    if (session && goneSessions.includes(session[1]!)) throw new ApiError('Not found', 404);
    if (session) return { id: session[1], engine: 'codex' };
    if (path.startsWith('/owner-requests')) return { requests: [] };
    throw new Error(`unserved ${method} ${path}`);
  }) as never);
}

let root: Root | null = null;
let host: HTMLElement;

function Where() {
  const loc = useLocation();
  return <output data-where="">{loc.pathname}</output>;
}

async function open(url = '/scheduled') {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/scheduled" element={<ScheduledPage />} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await flush();
}

const groups = () => [...host.querySelectorAll<HTMLElement>('.sched-group')];
const group = (key: string, title?: string) =>
  groups().find((g) => g.dataset.group === key && (!title || g.querySelector('h2')!.textContent!.startsWith(title)))!;
const rows = (g: HTMLElement) => [...g.querySelectorAll<HTMLElement>('.sched-row')];
const row = (g: HTMLElement, title: string) =>
  rows(g).find((r) => r.querySelector('.sched-row-title')!.textContent === title)!;
const describeRow = (r: HTMLElement) => ({
  circle: r.querySelector<HTMLElement>('.sched-circle')!.dataset.circle,
  title: r.querySelector('.sched-row-title')!.textContent,
  line: r.querySelector('.sched-row-line')!.textContent,
  tag: r.querySelector('.sched-tag')?.textContent ?? null,
  time: r.querySelector('.sched-row-time')!.textContent,
});
const click = async (el: Element) => {
  await act(async () => { (el as HTMLElement).click(); });
  await flush();
};
const button = (scope: ParentNode, label: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
const inspector = () => host.querySelector<HTMLElement>('.sched-inspector')!;
/** An upcoming row opens its not-started column (02-not-started ①); Schedule › there is the schedule's inspector. */
const toSchedule = () => click(button(host.querySelector('[data-schedule-inspector="not-started"]')!, 'Schedule ›'));
const block = (name: string) => inspector().querySelector<HTMLElement>(`[data-inspector-block="${name}"]`)!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(SCHEDULE_NOW));
  localStorage.clear();
  calls.length = 0;
  apiMock.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  setAccounts(null);
  enterAccount(null);
  vi.useRealTimers();
});

describe('the Scheduled page: a timeline by date (board 1/2 ①)', () => {
  it('loads its 9 schedules with one schedules read, and reads a detail only when a row is opened', async () => {
    serve();
    await open();
    expect(LIST_ROWS).toHaveLength(9);
    // The earlier days' read-ahead is its own (the earlier days above Today, below).
    const reads = () => calls.filter((c) => c.method === 'GET' && /^\/schedules(?!\/runs)/.test(c.path)).map((c) => c.path);
    expect(reads().filter((p) => p !== '/schedules/drafts')).toEqual(['/schedules']);
    // Today's ended runs and findings the timeline draws came with that one read.
    expect(rows(group('TODAY')).filter((r) => r.classList.contains('is-past'))).toHaveLength(3);
    expect(reads().filter((p) => p !== '/schedules/drafts')).toEqual(['/schedules']);
    await click(row(group('TOMORROW'), 'Codex stable check'));
    expect(reads().filter((p) => p !== '/schedules/drafts').sort())
      .toEqual(['/schedules', '/schedules/sch-codex', '/schedules/sch-codex/change']);
  });

  it('has the title, the total and the tools', async () => {
    serve();
    await open();
    expect(host.querySelector('.sched-head h1')!.textContent).toBe('Scheduled');
    expect(host.querySelector('[data-schedule-total]')!.textContent).toBe(String(LIST_ROWS.length));
    expect(host.querySelector('[data-schedule-filter]')!.textContent).toBe('All workspaces ▾');
    // No Show past runs switch: today's ended runs are always listed (docs/mocks/schedule-last-run D4). The filter, then
    // the page's Chat button at the row's end (docs/scheduled-chat-design.md D1).
    expect(host.querySelector('.sched-tools [role="switch"]')).toBeNull();
    expect(host.querySelector('.sched-tools')!.textContent).toBe('All workspaces ▾');
    expect(host.querySelector('.sched-head [data-schedule-chat]')!.textContent).toBe('Agent');
  });

  it('groups Today, Tomorrow, the days of the week, then Paused, in the viewer’s zone: no group of errors', async () => {
    serve();
    await open();
    expect(SCHEDULE_TZ).toBe('Asia/Shanghai');
    expect(groups().map((g) => g.querySelector('h2')!.textContent)).toEqual([
      'TodayFri, Nov 14', 'TomorrowSat, Nov 15', 'MondayNov 17', 'Paused2',
    ]);
  });

  it('tags a failing schedule on its own row, on the day of its next run, and lists a held one under Paused', async () => {
    serve();
    await open();
    expect(describeRow(row(group('TOMORROW'), 'Nightly pg spec sweep'))).toEqual({
      circle: 'failed', title: 'Nightly pg spec sweep', line: '↻Every day at 02:00 · apiserver · Check only', tag: 'Failed 3 in a row', time: '02:00',
    });
    expect(rows(group('PAUSED')).map(describeRow)).toEqual([
      { circle: 'held', title: 'Weekly dependency audit', line: '↻Every Monday at 09:00 · web · the agent "auditor" is disabled', tag: 'Held', time: '' },
      { circle: 'paused', title: 'Gateway CSP report digest', line: '↻Every day at 08:00 · web · paused Nov 7', tag: null, time: '' },
    ]);
  });

  it('drops the Failed tag while a run of the schedule is under way (Run now, owner 2026-11-19)', async () => {
    const list = listAnswer();
    const pg = LIST_ROWS.find((s) => s.title === 'Nightly pg spec sweep')!;
    const retry = {
      id: 'run-pg-retry', scheduleId: pg.id, scheduleRevision: pg.revision, plannedAt: '2025-11-14T04:27:00.000Z',
      trigger: 'MANUAL' as const, state: 'RUNNING' as const, attempt: 1, startedAt: '2025-11-14T04:27:00.000Z', endedAt: null,
      sessionId: null, key: null, summary: null, links: [], failureReason: null, heldReason: null, newFinding: false, notified: false,
    };
    serve({ list: { ...list, runs: [...(list.runs ?? []), retry] } });
    await open();
    const retryRow = rows(group('TODAY')).find((r) => !r.classList.contains('is-past') && r.querySelector('.sched-row-title')!.textContent === 'Nightly pg spec sweep')!;
    expect(describeRow(retryRow)).toMatchObject({ circle: 'running', tag: null, time: '12:27' });
    expect(describeRow(row(group('TOMORROW'), 'Nightly pg spec sweep'))).toMatchObject({ circle: 'open', tag: null, time: '02:00' });
  });

  it('says “its agent” for a hold whose view names no agent', async () => {
    serve({ schedules: LIST_ROWS.map((s) => (s.id === 'sch-audit' ? { ...s, agentName: null } : s)) });
    await open();
    expect(describeRow(row(group('PAUSED'), 'Weekly dependency audit')).line)
      .toBe('↻Every Monday at 09:00 · web · its agent is disabled');
  });

  it('puts one-off and repeating schedules in the same column, by time', async () => {
    serve();
    await open();
    expect(rows(group('TODAY')).filter((r) => !r.classList.contains('is-past')).map(describeRow)).toEqual([
      { circle: 'running', title: 'Docs link check', line: '↻Every day at 12:00 · web · Check only · running for 21 min', tag: null, time: '12:00' },
      { circle: 'open', title: 'Release notes draft', line: '↻Every Friday at 17:00 · Orbit baseline · Open a PR', tag: null, time: '17:00' },
      { circle: 'open', title: 'Deploy health check', line: 'Once · apiserver · Check only', tag: null, time: '18:00' },
    ]);
    expect(rows(group('TOMORROW')).map((r) => [describeRow(r).title, describeRow(r).time])).toEqual([
      ['Nightly pg spec sweep', '02:00'], ['Codex stable check', '09:00'], ['Claude CLI version check', '10:30'], ['Docs link check', '12:00'],
    ]);
  });

  it('draws a draft dashed on the day of its first run, and a paused schedule faint with when it paused', async () => {
    serve();
    await open();
    const monday = group('DAY', 'Monday');
    expect(describeRow(row(monday, 'Weekday issue summary'))).toEqual({
      circle: 'draft', title: 'Weekday issue summary',
      line: '↻Weekdays at 09:00 · apiserver · Check only · draft, waiting for you', tag: null, time: '09:00',
    });
    expect(row(monday, 'Weekday issue summary').classList).toContain('is-draft');
    expect(describeRow(row(group('PAUSED'), 'Gateway CSP report digest'))).toEqual({
      circle: 'paused', title: 'Gateway CSP report digest', line: '↻Every day at 08:00 · web · paused Nov 7', tag: null, time: '',
    });
  });

  it('filters by workspace through the list door', async () => {
    serve();
    await open('/scheduled?workspace=ws-web');
    expect(calls.some((c) => c.path === '/schedules?workspaceId=ws-web')).toBe(true);
    expect(host.querySelector('[data-schedule-filter]')!.textContent).toBe('web ▾');
  });
});

describe('today’s ended runs and each schedule’s last run (docs/mocks/schedule-last-run)', () => {
  it('lists today’s ended runs under Today, ticked off, with no switch', async () => {
    serve();
    await open();
    const past = () => rows(group('TODAY')).filter((r) => r.classList.contains('is-past')).map(describeRow);
    expect(past()).toEqual([
      { circle: 'failed', title: 'Nightly pg spec sweep', line: 'Ended without a report', tag: 'Failed', time: '02:00' },
      { circle: 'new', title: 'Codex stable check', line: 'Known 0.49.0, linked PR #831 · not notified', tag: 'Known', time: '10:00' },
      { circle: 'new', title: 'Claude CLI version check', line: '2.1.310 is out · you were notified', tag: 'New', time: '10:30' },
    ]);
  });

  it('a reported failure’s line says what the run reported', async () => {
    const answer = listAnswer();
    serve({
      list: {
        ...answer,
        runs: answer.runs.map((r) => (r.id === 'run-pg-nov14'
          ? { ...r, failureReason: 'REPORTED_FAILED', summary: 'psql could not reach 127.0.0.1:55490.' }
          : r)),
      },
    });
    await open();
    expect(describeRow(rows(group('TODAY')).find((r) => r.classList.contains('is-past'))!)).toEqual({
      circle: 'failed', title: 'Nightly pg spec sweep', line: 'Reported a failure: psql could not reach 127.0.0.1:55490', tag: 'Failed', time: '02:00',
    });
  });

  it('gives a schedule’s row its last run, unless Today already lists it or it never ran', async () => {
    const codex = LIST_ROWS.find((s) => s.title === 'Codex stable check')!;
    const yesterday = {
      ...codex.lastRun!, id: 'run-codex-nov13', plannedAt: '2025-11-13T02:00:00.000Z', state: 'NO_CHANGE' as const,
      summary: 'Still 0.48.0', endedAt: '2025-11-13T02:03:00.000Z',
    };
    serve({ schedules: LIST_ROWS.map((s) => (s.id === codex.id ? { ...s, lastRun: yesterday } : s)) });
    await open();
    const last = (title: string) => row(group('TOMORROW'), title).querySelector<HTMLElement>('[data-last-run]');
    expect(last('Codex stable check')!.dataset.tone).toBe('new');
    expect(last('Codex stable check')!.textContent).toBe('Last run yesterday 10:00 · Passed · Still 0.48.0');
    expect(last('Codex stable check')!.querySelector('b')!.textContent).toBe('Passed');
    // The pg sweep's last run is today's, listed under Today, so its row does not repeat it (D6).
    expect(last('Nightly pg spec sweep')).toBeNull();
    // Never run: no line (D3).
    expect(row(group('TODAY'), 'Release notes draft').querySelector('[data-last-run]')).toBeNull();
  });
});

describe('an upcoming row opens its not-started column (docs/mocks/schedule-run-session/02-not-started)', () => {
  const column = () => host.querySelector<HTMLElement>('[data-schedule-inspector="not-started"]');
  const card = () => column()!.querySelector<HTMLElement>('[data-not-started-card]')!;
  const codex = () => row(group('TOMORROW'), 'Codex stable check');
  const changeWrites = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/change'));

  it('① leads with the card of the schedule as it is now, and a composer whose words change it', async () => {
    serve();
    await open();
    await click(codex());
    expect(column()!.querySelector('.sched-inspector-title')!.textContent).toBe('Codex stable check');
    expect(column()!.querySelector('[data-run-meta]')!.textContent).toBe('Tomorrow 09:00 · Not started · apiserver · Codex');
    expect(card().querySelector('.sched-run-title')!.textContent).toBe('Not started · next run tomorrow 09:00, in 20 h 30 min');
    expect([...card().querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['Does', 'When', 'Runs in', 'May', 'Notes', 'Last']);
    expect([...card().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Open run ›', 'Run now', 'Pause']);
    // No conversation yet: nothing opens it but the first words, so no Open ↗.
    expect(button(column()!, 'Open ↗')).toBeUndefined();
    expect(column()!.querySelector('[data-session-chat]')).toBeNull();
    expect(column()!.querySelector('textarea')!.placeholder).toBe('Say what to change…');
    expect(changeWrites()).toEqual([]);
  });

  it.each([['MEMBER', true], ['ADMIN', true], ['OWNER', true], ['VIEWER', false]] as const)('offers a %s of the team Pause and Resume: %s', async (role, offered) => {
    setAccounts([OWN, acme(role)]);
    enterAccount(acme(role));
    serve();
    await open();
    await click(codex());
    expect(button(card(), 'Pause') !== undefined).toBe(offered);
    await click(row(group('PAUSED'), 'Gateway CSP report digest'));
    expect(card().querySelector('.sched-run-title')!.textContent, 'it still says it is paused').toMatch(/paused/i);
    expect(button(card(), 'Resume') !== undefined).toBe(offered);
  });

  it('② the first message opens the change conversation, which the column then draws, the card still first', async () => {
    serve();
    await open();
    await click(codex());
    const field = column()!.querySelector('textarea')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(field, 'Run it at 10:00');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(column()!, '↑'));
    expect(changeWrites().map((c) => [c.path, c.body])).toEqual([['/schedules/sch-codex/change', { text: 'Run it at 10:00' }]]);
    const chat = column()!.querySelector<HTMLElement>('[data-session-chat]')!;
    expect(chat.dataset.sessionChat).toBe('sess-change-new');
    expect(chat.dataset.placeholder).toBe('Say what to change…');
    expect(chat.dataset.scheduleRun).toBe('true');
    expect(chat.querySelector('[data-not-started-card]')).not.toBeNull();
    expect(button(column()!, 'Open ↗')).toBeDefined();
  });

  it('③ an open change conversation is drawn at once, led by the card', async () => {
    serve({ changes: { 'sch-codex': 'sess-codex-change' } });
    await open();
    await click(codex());
    const chat = column()!.querySelector<HTMLElement>('[data-session-chat]')!;
    expect(chat.dataset.sessionChat).toBe('sess-codex-change');
    expect(chat.firstElementChild!.hasAttribute('data-not-started-card')).toBe(true);
    await click(button(column()!, 'Open ↗'));
    expect(host.querySelector('[data-where]')!.textContent).toBe('/sessions/sess-codex-change');
  });

  it('⑤ Run now on the card starts a run and the column becomes its session', async () => {
    serve();
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, options: { method?: string } = {}) => {
      if (options.method === 'POST' && path === '/schedules/sch-codex/run') {
        calls.push({ path, method: 'POST', body: undefined });
        return { run: { id: 'run-codex-nov14' } };
      }
      return served(path, options as never);
    }) as never);
    await open();
    await click(codex());
    await click(button(card(), 'Run now'));
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/schedules/sch-codex/run']);
    expect(host.querySelector<HTMLElement>('[data-schedule-inspector="run"] [data-session-chat]')!.dataset.sessionChat)
      .toBe('sess-codex-run-nov14');
  });

  it('Schedule › opens the whole inspector, and the row again brings the column back', async () => {
    serve();
    await open();
    await click(codex());
    await toSchedule();
    expect(inspector().dataset.scheduleInspector).toBe('schedule');
    expect(codex().classList).toContain('is-selected');
    await click(codex());
    expect(column()).not.toBeNull();
  });

  it('a row’s menu still opens the inspector, which does what was picked', async () => {
    serve();
    await open();
    await act(async () => {
      codex().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }));
    });
    await flush();
    await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent === 'Rename…')!);
    expect(inspector().dataset.scheduleInspector).toBe('schedule');
    expect(inspector().querySelector('input')).not.toBeNull();
  });
});

describe('a run’s row opens its session beside the list (docs/mocks/schedule-run-session)', () => {
  const pastCodex = () => rows(group('TODAY')).find((r) => r.classList.contains('is-past')
    && r.querySelector('.sched-row-title')!.textContent === 'Codex stable check')!;
  const pane = () => host.querySelector<HTMLElement>('[data-schedule-inspector="run"]');
  const where = () => host.querySelector('[data-where]')?.textContent ?? null;

  it('shows the run’s session, as the session page draws it, under a title bar with the run’s facts', async () => {
    serve();
    await open();
    await click(pastCodex());
    expect(pastCodex().classList).toContain('is-selected');
    expect(host.querySelector('[data-schedule-inspector="schedule"]')).toBeNull();
    expect(pane()!.classList).toContain('sched-inspector');
    expect(pane()!.querySelector('.sched-inspector-title')!.textContent).toBe('Codex stable check');
    const meta = pane()!.querySelector<HTMLElement>('[data-run-meta]')!;
    expect(meta.textContent).toMatch(/^Today 10:0\d · Known · ran \d+ min · apiserver · Codex$/);
    expect(meta.querySelector('b')!.dataset.tone).toBe('mute');
    const chat = pane()!.querySelector<HTMLElement>('[data-session-chat]')!;
    expect(chat.dataset.sessionChat).toBe('sess-codex-run-nov14');
    expect(chat.dataset.scheduleRun).toBe('true');
    expect(chat.dataset.placeholder).toBe('Ask about this run…');
  });

  it('shares the inspector’s one width, dragged by the same edge and kept in this browser', async () => {
    localStorage.setItem('orbit.scheduleInspectorWidth', '560');
    serve();
    await open();
    await click(pastCodex());
    const page = document.querySelector<HTMLElement>('.sched-page')!;
    expect(page.style.getPropertyValue('--sched-inspector-width')).toBe('560px');
    expect(document.querySelector('[data-schedule-resizer]')!.nextElementSibling).toBe(pane());
  });

  it('Schedule › shows the schedule’s inspector with the run still selected; Open ↗ opens the session page', async () => {
    serve();
    await open();
    await click(pastCodex());
    await click(button(pane()!, 'Schedule ›'));
    expect(pane()).toBeNull();
    expect(inspector().dataset.scheduleInspector).toBe('schedule');
    expect(pastCodex().classList).toContain('is-selected');
    await click(pastCodex());
    expect(pane()).not.toBeNull();
    await click(button(pane()!, 'Open ↗'));
    expect(where()).toBe('/sessions/sess-codex-run-nov14');
  });

  it('opens from a link too: ?id=…&run=… draws the run, and view=schedule its schedule', async () => {
    serve();
    await open('/scheduled?id=sch-codex&run=run-codex-nov14');
    expect(pane()!.querySelector<HTMLElement>('[data-session-chat]')!.dataset.sessionChat).toBe('sess-codex-run-nov14');
    act(() => root?.unmount());
    host.remove();
    await open('/scheduled?id=sch-codex&run=run-codex-nov14&view=schedule');
    expect(pane()).toBeNull();
    expect(inspector().dataset.scheduleInspector).toBe('schedule');
  });

  it('the inspector’s Last line opens that run’s session', async () => {
    serve();
    await open();
    await click(row(group('TOMORROW'), 'Codex stable check'));
    await toSchedule();
    await click(button(block('next'), 'Open run ›'));
    expect(pane()!.querySelector<HTMLElement>('[data-session-chat]')!.dataset.sessionChat).toBe('sess-codex-run-nov14');
  });

  it('says so when the run’s session was deleted, with what the run reported, and no Open ↗', async () => {
    serve({ goneSessions: ['sess-codex-run-nov14'] });
    await open();
    await click(pastCodex());
    expect(pane()!.querySelector('[data-session-chat]')).toBeNull();
    expect(pane()!.querySelector('[data-run-pane-empty]')!.textContent)
      .toBe('This run’s session was deleted.Known 0.49.0, linked PR #831 · not notified');
    expect(button(pane()!, 'Open ↗')).toBeUndefined();
  });

  it('where the inspector stacks under the list, opens the session as its own page', async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === '(max-width: 900px)', addEventListener() {}, removeEventListener() {} })) as typeof window.matchMedia;
    try {
      serve();
      await open();
      await click(pastCodex());
      expect(where()).toBe('/sessions/sess-codex-run-nov14');
    } finally {
      window.matchMedia = matchMedia;
    }
  });
});

describe('the line at the end of the list (board 1/2 ③)', () => {
  it('sends one sentence to the chosen workspace and draws a draft row at once', async () => {
    serve();
    await open();
    const input = host.querySelector<HTMLInputElement>('.sched-add-input')!;
    expect(input.placeholder).toBe('Describe a scheduled task…');
    expect(host.querySelector('[data-schedule-add-workspace]')!.textContent).toBe('apiserver ▾');
    const sentence = 'every weekday at 9, summarise new GitHub issues in orbit and tell me only if there are any';
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, sentence);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelector('.sched-add-hint')!.textContent).toBe('↵ to ask');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    expect(calls.find((c) => c.method === 'POST')).toEqual({
      path: '/schedules/drafts', method: 'POST', body: { workspaceId: 'ws-apiserver', text: sentence },
    });
    const draft = [...host.querySelectorAll<HTMLElement>('.sched-row')].find((r) => r.dataset.row === 'pending:sess-new')!;
    expect(describeRow(draft)).toMatchObject({ circle: 'draft', title: sentence, line: 'apiserver · draft, waiting for you' });
    expect(inspector().dataset.scheduleInspector).toBe('pending');
    expect(button(inspector(), 'Open conversation')).toBeTruthy();
    expect(input.value).toBe('');
  });
});

describe('the inspector (board 1/2 ②)', () => {
  async function openCodex() {
    serve();
    await open();
    await click(row(group('TOMORROW'), 'Codex stable check'));
    expect(row(group('TOMORROW'), 'Codex stable check').classList).toContain('is-selected');
    await toSchedule();
  }

  it('opens beside the list, with the rule, next run and last result', async () => {
    await openCodex();
    expect(inspector().querySelector('.sched-inspector-title')!.textContent).toBe('Codex stable check');
    expect(inspector().querySelector('.sched-inspector-meta')!.textContent)
      .toBe('↻Every day at 09:00 · Asia/Shanghai · apiserver · Open a PR');
    expect(block('next').textContent).toBe('Next runTomorrow 09:00Last · Today 10:00 · Known 0.49.0, linked PR #831 · not notified Open run ›');
  });

  it('widens by dragging its left edge, within the list’s room, and keeps the width in this browser', async () => {
    await openCodex();
    const page = document.querySelector<HTMLElement>('.sched-page')!;
    const handle = document.querySelector<HTMLElement>('[data-schedule-resizer]')!;
    expect(handle.nextElementSibling).toBe(inspector());
    expect(page.style.getPropertyValue('--sched-inspector-width')).toBe('');
    vi.spyOn(inspector(), 'getBoundingClientRect').mockReturnValue({ width: 400 } as DOMRect);
    vi.spyOn(handle.previousElementSibling!, 'getBoundingClientRect').mockReturnValue({ width: 700 } as DOMRect);
    const pointer = (type: string, clientX: number) =>
      act(() => { handle.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX })); });
    pointer('pointerdown', 1000);
    pointer('pointermove', 850);
    expect(page.style.getPropertyValue('--sched-inspector-width')).toBe('550px');
    pointer('pointermove', 0);
    expect(page.style.getPropertyValue('--sched-inspector-width')).toBe('740px');
    pointer('pointerup', 0);
    expect(localStorage.getItem('orbit.scheduleInspectorWidth')).toBe('740');
  });

  it('in a wide window widens up to 1400 px, past the old 900', async () => {
    await openCodex();
    const page = document.querySelector<HTMLElement>('.sched-page')!;
    const handle = document.querySelector<HTMLElement>('[data-schedule-resizer]')!;
    vi.spyOn(inspector(), 'getBoundingClientRect').mockReturnValue({ width: 400 } as DOMRect);
    vi.spyOn(handle.previousElementSibling!, 'getBoundingClientRect').mockReturnValue({ width: 2000 } as DOMRect);
    const pointer = (type: string, clientX: number) =>
      act(() => { handle.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX })); });
    pointer('pointerdown', 2400);
    pointer('pointermove', 1400);
    expect(page.style.getPropertyValue('--sched-inspector-width')).toBe('1400px');
    pointer('pointermove', 0);
    expect(page.style.getPropertyValue('--sched-inspector-width')).toBe('1400px');
    pointer('pointerup', 0);
    expect(localStorage.getItem('orbit.scheduleInspectorWidth')).toBe('1400');
  });

  it('has Run now, Pause, Change… and ⋯', async () => {
    await openCodex();
    expect([...block('doors').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Run now', 'Pause', 'Change…', '⋯']);
    await click(button(block('doors'), 'Run now'));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/schedules/sch-codex/run')).toBe(true);
    await click(button(block('doors'), 'Pause'));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/schedules/sch-codex/pause')).toBe(true);
  });

  it('shows a refused Run now in the server’s words', async () => {
    await openCodex();
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, options: { method?: string } = {}) => {
      if (options.method === 'POST' && path.endsWith('/run')) {
        throw new ApiError('Over what you allowed this week.', 409, 'SCHEDULE_OVER_BUDGET', { message: 'This week already had 7 runs, all it is allowed.' });
      }
      return served(path, options as never);
    }) as never);
    await click(button(block('doors'), 'Run now'));
    expect(inspector().querySelector('[role="alert"]')!.textContent).toBe('This week already had 7 runs, all it is allowed.');
  });

  it('Change… opens the schedule’s change conversation, not a form (§8.2)', async () => {
    await openCodex();
    await click(button(block('doors'), 'Change…'));
    expect(host.querySelector('[data-where]')!.textContent).toMatch(/^\/scheduled\/[^/]+\/change$/);
    expect(document.querySelector('form')).toBeNull();
  });

  it('reads back What it does, What was asked and the notes for the next run', async () => {
    await openCodex();
    const sections = [...inspector().querySelectorAll('.sched-section')].map((s) => s.textContent);
    expect(sections).toEqual(['What it does', 'What was asked', 'Notes for the next run', 'This month', 'History']);
    expect(block('does').textContent).toBe(scheduleDetail('sch-codex').readBack);
    expect(block('asked').textContent).toBe(`${scheduleDetail('sch-codex').schedule.intent}Your words in Codex release watch, Nov 3`);
    expect(block('note').textContent).toBe('Release notes moved to github.com/openai/codex/releases. The old changelog URL is 404.Left by the run of Nov 14');
    expect(block('month').textContent).toBe('14 runs · 41 minAllowed: up to 7 runs a week');
  });

  it('lists runs and revisions together, newest first, with who and Undo', async () => {
    await openCodex();
    const history = [...block('history').querySelectorAll<HTMLElement>('.sched-history-row')].map((r) => ({
      kind: r.dataset.history,
      when: r.querySelector('.sched-history-when')!.textContent,
      what: r.querySelector('.sched-history-what')!.textContent,
      who: r.querySelector('.sched-who')?.textContent ?? null,
      undo: [...r.querySelectorAll('button')].some((b) => b.textContent === 'Undo'),
    }));
    expect(history).toEqual([
      { kind: 'revision', when: 'Today 12:19', what: 'Time 10:00 → 09:00', who: 'Session', undo: true },
      { kind: 'revision', when: 'Today 12:19', what: 'Access → Open a PR', who: 'You allowed', undo: false },
      { kind: 'run', when: 'Today 10:00', what: 'Known 0.49.0 · session', who: null, undo: false },
      { kind: 'run', when: 'Nov 13 10:01', what: 'New 0.49.0 · session', who: null, undo: false },
      { kind: 'revision', when: 'Nov 12 13:50', what: 'Prompt: check the releases page, not the changelog', who: 'Run', undo: true },
      { kind: 'run', when: 'Nov 12 13:47', what: 'Passed · late · session', who: null, undo: false },
      { kind: 'revision', when: 'Nov 3 10:12', what: 'Created · Check only · up to 7 runs a week', who: 'You', undo: false },
    ]);
    await click(button(block('history'), 'Undo'));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/schedules/sch-codex/undo')!.body).toEqual({ revision: 4 });
  });

  it('opens a run’s session from its history row, naming the schedule and run', async () => {
    await openCodex();
    const nov13 = [...block('history').querySelectorAll<HTMLElement>('.sched-history-row')][3]!;
    await click(button(nov13, 'session'));
    expect(host.querySelector('[data-where]')!.textContent).toBe('/sessions/sess-codex-run-nov13');
  });

  async function chooseDelete() {
    await click(button(block('doors'), '⋯'));
    const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent === 'Delete')!;
    await click(remove);
  }
  const deletes = () => calls.filter((c) => c.method === 'DELETE');
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');

  it('asks before deleting from ⋯: the dialog names the schedule and says what is lost, and sends nothing', async () => {
    await openCodex();
    await chooseDelete();
    expect(deletes()).toEqual([]);
    const shown = dialog()!;
    expect(shown.textContent).toContain(t(SCHEDULE_COPY.deleteConfirm.title, { title: 'Codex stable check' }));
    expect(shown.textContent).toContain(t(SCHEDULE_COPY.deleteConfirm.body));
    expect([...shown.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel', 'Delete']);
    // The menu closed first: the dialog is not inside a popover.
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('Cancel deletes nothing', async () => {
    await openCodex();
    await chooseDelete();
    await click(button(dialog()!, 'Cancel'));
    expect(dialog()).toBeNull();
    expect(deletes()).toEqual([]);
  });

  it('Delete in the dialog sends exactly one DELETE', async () => {
    await openCodex();
    await chooseDelete();
    await click(button(dialog()!, 'Delete'));
    expect(deletes()).toEqual([{ path: '/schedules/sch-codex', method: 'DELETE', body: undefined }]);
    expect(dialog()).toBeNull();
  });
});

describe('a draft’s inspector (board 1/2 ④)', () => {
  it('is the create card with Open conversation', async () => {
    serve();
    await open();
    await click(row(group('DAY', 'Monday'), 'Weekday issue summary'));
    const panel = inspector();
    expect(panel.dataset.scheduleInspector).toBe('draft');
    expect(panel.querySelector('.sched-inspector-meta')!.textContent).toBe('Draft · set up by the agent in apiserver from what you typed');
    const card = panel.querySelector<HTMLElement>('[data-schedule-card="create"]')!;
    expect(card.querySelector('.sched-card-head')!.textContent).toBe('Create scheduled task?');
    expect([...card.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['When', 'Runs in', 'May', 'Costs', 'Today']);
    expect([...card.querySelectorAll('dd')].map((d) => d.textContent)).toEqual([
      'Weekdays at 09:00 · Asia/ShanghaiFirst run Monday',
      'apiserver · Claude agent',
      'Check only · reads and reports, edits nothing',
      'Up to 5 runs a week',
      '12 issues are open now. The first run reports what comes after.',
    ]);
    expect([...card.querySelectorAll('.sched-card-foot button')].map((b) => b.textContent)).toEqual(['Open conversation', 'Not now', 'Create']);
    await click(button(card, 'Create'));
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/schedule-requests/req-weekday/allow' });
    await click(button(card, 'Open conversation'));
    expect(host.querySelector('[data-where]')!.textContent).toBe('/sessions/sess-weekday-issues');
  });
});

describe('the empty page (board 1/2 ⑤)', () => {
  it('has only the line and three examples; an example fills the line', async () => {
    serve({ schedules: [], drafts: [] });
    await open();
    expect(host.querySelector('[data-schedule-total]')!.textContent).toBe('0');
    expect(host.querySelector('.sched-lead')!.textContent)
      .toBe('Nothing scheduled. Say what should happen and when; an agent sets it up and asks you once.');
    expect(groups()).toEqual([]);
    const examples = [...host.querySelectorAll<HTMLButtonElement>('[data-schedule-examples] button')];
    expect(examples.map((b) => b.textContent)).toEqual([
      'Every day at 10:00, check the Codex stable release against our pinned version',
      'Every Monday at 9, list dependencies with known vulnerabilities',
      'At 18:00 today, check that the deploy is healthy and tell me',
    ]);
    await click(examples[2]!);
    expect(host.querySelector<HTMLInputElement>('.sched-add-input')!.value).toBe('At 18:00 today, check that the deploy is healthy and tell me');
    expect(document.querySelector('form')).toBeNull();
  });
});

describe('the keyboard', () => {
  const press = async (key: string, target: EventTarget = document.body) => {
    await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
    await flush();
  };
  // A waiting task's row opens the task instead of selecting, so the cursor steps over it; a run's row is a stop.
  const all = () => [...host.querySelectorAll<HTMLElement>('.sched-row')]
    .filter((r) => !/^CONDITION:task:/.test(r.dataset.row!));
  beforeEach(() => { Element.prototype.scrollIntoView = () => {}; });
  const selectedTitle = () => host.querySelector('.sched-row.is-selected .sched-row-title')?.textContent ?? null;

  it('Down and Up move the selection through the rows as drawn, open its inspector, and stop at the ends', async () => {
    serve();
    await open();
    const titles = all().map((r) => r.querySelector('.sched-row-title')!.textContent);
    expect(host.querySelector('.sched-row[data-row^="run:"]')).not.toBeNull();
    await press('ArrowDown');
    expect(selectedTitle()).toBe(titles[0]);
    expect(document.activeElement).toBe(all()[0]);
    await press('ArrowDown');
    expect(selectedTitle()).toBe(titles[1]);
    expect(inspector().querySelector('.sched-inspector-title')!.textContent).toBe(titles[1]);
    await press('ArrowUp');
    expect(selectedTitle()).toBe(titles[0]);
    await press('ArrowUp');
    expect(selectedTitle()).toBe(titles[0]);
    for (let i = 0; i < titles.length + 2; i += 1) await press('ArrowDown');
    expect(selectedTitle()).toBe(titles[titles.length - 1]);
  });

  it('a click on a past run selects that run’s row, not its schedule’s, opens the schedule, and Up/Down step from that row', async () => {
    serve();
    await open();
    const pastRun = () => rows(group('TODAY')).find((r) => r.classList.contains('is-past')
      && r.querySelector('.sched-row-title')!.textContent === 'Codex stable check')!;
    await click(pastRun());
    expect(pastRun().classList).toContain('is-selected');
    expect(host.querySelectorAll('.sched-row.is-selected')).toHaveLength(1);
    expect(row(group('TOMORROW'), 'Codex stable check').classList).not.toContain('is-selected');
    expect(inspector().querySelector('.sched-inspector-title')!.textContent).toBe('Codex stable check');
    const titles = all().map((r) => r.dataset.row);
    const at = titles.findIndex((key) => key === pastRun().dataset.row);
    expect(at).toBeGreaterThanOrEqual(0);
    await press('ArrowDown');
    expect(host.querySelector<HTMLElement>('.sched-row.is-selected')!.dataset.row).toBe(titles[at + 1]);
    await press('ArrowUp');
    expect(pastRun().classList).toContain('is-selected');
    await click(row(group('TOMORROW'), 'Codex stable check'));
    expect(row(group('TOMORROW'), 'Codex stable check').classList).toContain('is-selected');
    expect(pastRun().classList).not.toContain('is-selected');
  });

  it('leaves the keys alone while typing in the line at the end', async () => {
    serve();
    await open();
    const input = host.querySelector<HTMLElement>('input, textarea')!;
    await press('ArrowDown', input);
    expect(selectedTitle()).toBeNull();
  });
});

describe('Rename… (§8.4 Rename; board docs/mocks/schedule-rename)', () => {
  const field = () => inspector()?.querySelector<HTMLInputElement>('input[aria-label="Name"]') ?? null;
  const renames = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/rename'));
  const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const menuItem = (label: string) => menuItems().find((m) => m.textContent === label)!;
  const title = () => inspector().querySelector('.sched-inspector-title')!.textContent;
  const codexRow = () => row(group('TOMORROW'), 'Codex stable check');
  const type = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), text);
      field()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const press = async (key: 'Enter' | 'Escape') => {
    await act(async () => { field()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
    await flush();
  };
  const rightClick = async (el: Element) => {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }));
    });
    await flush();
  };
  async function openCodex() {
    serve();
    await open();
    await click(codexRow());
    await toSchedule();
  }
  async function openField() {
    await openCodex();
    await click(inspector().querySelector('.sched-title')!);
    expect(field()).not.toBeNull();
  }

  it('the ⋯ menu has Rename…, which turns the title into the field with the name selected', async () => {
    await openCodex();
    await click(button(block('doors'), '⋯'));
    expect(menuItems().map((m) => m.textContent)).toEqual(['Rename…', 'Delete']);
    await click(menuItem('Rename…'));
    expect(field()!.value).toBe('Codex stable check');
    expect(field()!.maxLength).toBe(200);
    expect(document.activeElement).toBe(field());
    expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, 'Codex stable check'.length]);
    expect(inspector().querySelector('.sched-inspector-title')).toBeNull();
    expect(renames()).toEqual([]);
  });

  it('a right-click on a row offers Rename…, which opens the schedule with the field', async () => {
    serve();
    await open();
    expect(host.querySelector('.sched-inspector')).toBeNull();
    await rightClick(codexRow());
    expect(menuItems().map((m) => m.textContent)).toEqual(['Run now', 'Pause', 'Rename…', 'Change…', 'Delete']);
    await click(menuItem('Rename…'));
    expect(codexRow().classList).toContain('is-selected');
    expect(field()!.value).toBe('Codex stable check');
    expect(document.activeElement).toBe(field());
  });

  it('a paused schedule’s row menu has Resume, and a draft’s row has no menu', async () => {
    serve();
    await open();
    await rightClick(row(group('PAUSED'), 'Gateway CSP report digest'));
    expect(menuItems().map((m) => m.textContent)).toEqual(['Run now', 'Resume', 'Rename…', 'Change…', 'Delete']);
    act(() => root?.unmount());
    host.remove();
    await open();
    await rightClick(host.querySelector('.sched-row.is-draft')!);
    expect(menuItems()).toEqual([]);
  });

  it('the row menu’s other picks go through the inspector’s doors: Pause once, Delete asks first', async () => {
    serve();
    await open();
    await rightClick(codexRow());
    await click(menuItem('Pause'));
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/schedules/sch-codex/pause']);
    await rightClick(codexRow());
    await click(menuItem('Delete'));
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')!.textContent)
      .toContain(t(SCHEDULE_COPY.deleteConfirm.title, { title: 'Codex stable check' }));
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
  });

  it('Return saves the trimmed text in one request, and the list, the title and History update from the answer', async () => {
    await openField();
    const detail = scheduleDetail('sch-codex');
    const served = apiMock.getMockImplementation()!;
    let renamed = false;
    apiMock.mockImplementation((async (path: string, options: { method?: string; body?: unknown } = {}) => {
      if (options.method === 'POST' && path === '/schedules/sch-codex/rename') {
        renamed = true;
        calls.push({ path, method: 'POST', body: options.body });
        const schedule = { ...detail.schedule, title: 'Codex releases', revision: 9 };
        const record = {
          scheduleId: 'sch-codex', title: 'Codex releases', revision: 9, changedBy: 'USER', sessionId: null,
          createdAt: SCHEDULE_NOW, askedText: null, changed: ['title'],
          before: { title: 'Codex stable check' }, after: { title: 'Codex releases' }, undoOfRevision: null,
          undoneByRevision: null, undo: { method: 'POST', path: '/api/schedules/sch-codex/undo', body: { revision: 9 } },
        };
        return { outcome: 'APPLIED', changed: true, note: '', schedule, record };
      }
      // No read comes back after the rename: what the page shows is the answer's.
      if (renamed && !options.method) return new Promise(() => {});
      return served(path, options as never);
    }) as never);
    await type('  Codex releases  ');
    await press('Enter');
    expect(renames()).toEqual([{ path: '/schedules/sch-codex/rename', method: 'POST', body: { title: 'Codex releases' } }]);
    expect(field()).toBeNull();
    expect(title()).toBe('Codex releases');
    expect(row(group('TOMORROW'), 'Codex releases')).toBeDefined();
    const first = block('history').querySelector<HTMLElement>('.sched-history-row')!;
    expect(first.querySelector('.sched-history-what')!.textContent).toBe('Renamed from “Codex stable check”');
    expect(first.querySelector('.sched-who')!.textContent).toBe('You');
    await click(button(first, 'Undo'));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/schedules/sch-codex/undo')!.body).toEqual({ revision: 9 });
  });

  it('leaving the field saves too', async () => {
    await openField();
    await type('Codex releases');
    await act(async () => { field()!.blur(); });
    await flush();
    expect(renames().map((c) => c.body)).toEqual([{ title: 'Codex releases' }]);
  });

  it.each([
    ['Esc', 'Codex releases', 'Escape'],
    ['an emptied field', '', 'Enter'],
    ['only spaces', '   ', 'Enter'],
    ['unchanged text', 'Codex stable check', 'Enter'],
    ['unchanged text after trimming', '  Codex stable check ', 'Enter'],
  ] as const)('%s sends nothing and puts the title back', async (_name, text, key) => {
    await openField();
    await type(text);
    await press(key);
    expect(field()).toBeNull();
    expect(title()).toBe('Codex stable check');
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('shows a refused rename in the server’s words', async () => {
    await openField();
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, options: { method?: string } = {}) => {
      if (options.method === 'POST' && path.endsWith('/rename')) {
        throw new ApiError('The schedule has ended.', 409, 'SCHEDULE_ENDED', { message: 'The schedule has ended.' });
      }
      return served(path, options as never);
    }) as never);
    await type('Codex releases');
    await press('Enter');
    expect(inspector().querySelector('[role="alert"]')!.textContent).toBe('The schedule has ended.');
    expect(title()).toBe('Codex stable check');
  });
});

describe('the earlier days above Today', () => {
  const run = (id: string, scheduleId: string, plannedAt: string, state = 'NO_CHANGE') => ({
    id, scheduleId, scheduleRevision: 1, plannedAt, trigger: 'SCHEDULED', state, attempt: 1, startedAt: plannedAt,
    endedAt: plannedAt, sessionId: `sess-${id}`, key: null, summary: `Summary ${id}`, links: [], failureReason: null,
    heldReason: null, newFinding: false, notified: false,
  });
  const ended = { ...LIST_ROWS.find((s) => s.id === 'sch-codex')!, id: 'sch-ended', title: 'One-off cleanup', state: 'ENDED' };
  let pages: Array<() => unknown>;
  const read = () => calls.filter((c) => c.path.startsWith('/schedules/runs?')).map((c) => new URLSearchParams(c.path.split('?')[1]));
  const pastGroups = () => [...host.querySelectorAll<HTMLElement>('[data-schedule-past] .sched-group')].map((g) => g.querySelector('h2')!.textContent);
  const body = () => host.querySelector<HTMLElement>('.sched-list-body')!;
  const edge = () => host.querySelector<HTMLElement>('.sched-past-edge')!;
  /** The suite's clock stands still, and jsdom stamps an event with it. */
  const turn = (deltaY: number) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY });
    Object.defineProperty(event, 'timeStamp', { value: performance.now() });
    body().dispatchEvent(event);
  };
  const wheel = async (deltaY: number) => {
    await act(async () => turn(deltaY));
    await flush();
  };
  /** Long enough for the next event to be a new gesture, and for a reveal to be over. */
  const rest = (ms = 400) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  const key = async (name: string, init: KeyboardEventInit = {}, on: Element = document.body) => {
    await act(async () => { on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })); });
    await flush();
  };

  beforeEach(async () => {
    pages = [
      () => ({
        schedules: [ended, LIST_ROWS.find((s) => s.id === 'sch-codex')!],
        runs: [run('p1', 'sch-codex', '2025-11-13T02:00:00.000Z'), run('p2', 'sch-ended', '2025-11-12T02:00:00.000Z', 'FAILED')],
        nextBefore: '2025-11-12T02:00:00.000Z',
      }),
      () => ({ schedules: [LIST_ROWS.find((s) => s.id === 'sch-codex')!], runs: [run('p3', 'sch-codex', '2025-11-05T02:00:00.000Z')], nextBefore: null }),
    ];
    serve();
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, options: never) => {
      if (!path.startsWith('/schedules/runs?')) return served(path, options);
      calls.push({ path, method: 'GET', body: undefined });
      return pages[path.includes(encodeURIComponent('2025-11-12T02')) ? 1 : 0]!();
    }) as never);
    await open();
  });

  it('at rest shows no earlier day and asks nobody to look; the next one is read ahead from today’s midnight', () => {
    expect(pastGroups()).toEqual([]);
    expect(edge().textContent).toBe('↑ Yesterday, Thu, Nov 13 · 1 run');
    expect(edge().dataset.asked).toBeUndefined();
    expect(body().dataset.hint).toBeUndefined();
    expect(read()[0]!.get('before')).toBe('2025-11-13T16:00:00.000Z');
  });

  it('one gesture up at the top brings one day, however many events it is', async () => {
    for (let i = 0; i < 6; i += 1) {
      await act(async () => turn(-100));
    }
    await flush();
    expect(pastGroups()).toEqual(['YesterdayThu, Nov 13']);
    await rest();
    await wheel(-100);
    expect(pastGroups()).toEqual(['WednesdayNov 12', 'YesterdayThu, Nov 13']);
    await rest();
    await wheel(-100);
    expect(pastGroups()).toEqual(['Wed, Nov 5', 'WednesdayNov 12', 'YesterdayThu, Nov 13']);
    expect(host.querySelector('.sched-past-gap')!.textContent).toBe('No runs Nov 6 to Nov 11');
    await rest();
    await wheel(-100);
    expect(pastGroups()).toHaveLength(3);
    expect(edge().textContent).toBe('No earlier runs');
    expect(read()).toHaveLength(2);
  });

  it('a nudge brings none but shows the hint; slow clicks of a Mac wheel add up to a day', async () => {
    await wheel(-4);
    expect(pastGroups()).toEqual([]);
    expect(body().dataset.hint).toBe('');
    await rest(250);
    await wheel(-4);
    expect(pastGroups()).toEqual([]);
    await rest(250);
    await wheel(-4);
    expect(pastGroups()).toEqual(['YesterdayThu, Nov 13']);
  });

  it('a flick that ran up the list into its top brings none', async () => {
    Object.defineProperties(body(), { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } });
    body().style.overflowY = 'auto';
    body().scrollTop = 300;
    await wheel(-100);
    body().scrollTop = 0;
    await wheel(-100);
    expect(pastGroups()).toEqual([]);
  });

  it('Up on the first row and Page Up bring a day, once for a held key; Escape folds them away', async () => {
    await key('ArrowDown');
    await key('ArrowUp');
    expect(pastGroups()).toEqual(['YesterdayThu, Nov 13']);
    await key('PageUp', { repeat: true });
    expect(pastGroups()).toHaveLength(1);
    await key('PageUp');
    expect(pastGroups()).toHaveLength(2);
    await key('Escape', {}, body());
    expect(pastGroups()).toEqual([]);
  });

  it('a past row opens that run; an ended schedule’s has no Schedule ›', async () => {
    await click(edge());
    await click(edge());
    const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-row="run:${id}"]`)!;
    await click(rowOf('p1'));
    const pane = () => host.querySelector<HTMLElement>('[data-schedule-inspector="run"]')!;
    expect(pane().querySelector<HTMLElement>('[data-session-chat]')!.dataset.sessionChat).toBe('sess-p1');
    expect(rowOf('p1').classList).toContain('is-selected');
    expect(pane().textContent).toContain('Schedule ›');
    await click(rowOf('p2'));
    expect(pane().querySelector('.sched-inspector-title')!.textContent).toBe('One-off cleanup');
    expect(pane().textContent).not.toContain('Schedule ›');
  });

  it('Down with nothing selected starts at today, below the earlier days', async () => {
    await click(edge());
    await key('ArrowDown');
    expect(host.querySelector('.sched-row.is-selected')!.closest('[data-schedule-past]')).toBeNull();
  });
});

describe('the earlier days when they cannot be read', () => {
  it('says nothing until a day is asked for, then says so and brings the day once it can', async () => {
    let failing = true;
    serve();
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, options: never) => {
      if (!path.startsWith('/schedules/runs?')) return served(path, options);
      if (failing) throw new ApiError('no', 500);
      return {
        schedules: [], nextBefore: null,
        runs: [{ id: 'p1', scheduleId: 'sch-codex', plannedAt: '2025-11-13T02:00:00.000Z', state: 'NO_CHANGE', trigger: 'SCHEDULED', startedAt: null, endedAt: null, sessionId: null, key: null, summary: null, failureReason: null }],
      };
    }) as never);
    await open();
    const edge = () => host.querySelector<HTMLElement>('.sched-past-edge')!;
    expect(edge().dataset.asked).toBeUndefined();
    await click(edge());
    expect(edge().textContent).toBe('The day before could not be loaded. Try again');
    expect(edge().dataset.asked).toBe('');
    failing = false;
    await click(edge());
    expect(host.querySelector('[data-schedule-past] h2')!.textContent).toBe('YesterdayThu, Nov 13');
  });

  it('asked for while it is still being read, a day waits and comes once, however often it was asked', async () => {
    let answer!: (value: unknown) => void;
    serve();
    const served = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, options: never) => (
      path.startsWith('/schedules/runs?') ? new Promise((done) => { answer = done; }) : served(path, options)
    )) as never);
    await open();
    const edge = () => host.querySelector<HTMLElement>('.sched-past-edge')!;
    const run = (id: string, plannedAt: string) => ({
      id, scheduleId: 'sch-codex', plannedAt, state: 'NO_CHANGE', trigger: 'SCHEDULED', startedAt: null, endedAt: null,
      sessionId: null, key: null, summary: null, failureReason: null,
    });
    await click(edge());
    await click(edge());
    expect(edge().textContent).toBe('Loading the day before…');
    expect(host.querySelector('[data-schedule-past] h2')).toBeNull();
    await act(async () => answer({ schedules: [], nextBefore: null, runs: [run('p1', '2025-11-13T02:00:00.000Z'), run('p2', '2025-11-12T02:00:00.000Z')] }));
    await flush();
    expect([...host.querySelectorAll('[data-schedule-past] h2')].map((h) => h.textContent)).toEqual(['YesterdayThu, Nov 13']);
  });
});
