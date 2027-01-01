import { usePanelWidth } from '../lib/usePanelWidth';
import { SidePanel } from '../components/ui/SidePanel';
import { PANEL_BREAKPOINT, useSideFit } from '../lib/panelLayout';
import { useMediaQuery } from '../lib/useMediaQuery';
import { usePastPull } from '../lib/usePastPull';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type JSX, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ENGINE_CLI_NAMES,
  SCHEDULE_CONDITION_COPY,
  SCHEDULE_COPY,
  SCHEDULE_SEPARATOR,
  scheduleAllowedText,
  scheduleCircle,
  scheduleDateText,
  scheduleLastRunLine,
  scheduleHistoryWho,
  scheduleRecordText,
  scheduleRenamedText,
  scheduleRowCircle,
  scheduleRowLine,
  scheduleRuleRepeats,
  scheduleRuleText,
  scheduleCollapseMissed,
  scheduleEndText,
  scheduleHeldClause,
  scheduleLeftText,
  scheduleMayWords,
  scheduleReasonWords,
  scheduleRunsInWords,
  scheduleWhenWords,
  scheduleMissedText,
  schedulePastDays,
  scheduleRunCircle,
  scheduleRunLine,
  scheduleRunRowLine,
  scheduleRefusedText,
  scheduleRunOfText,
  scheduleTimeline,
  scheduleTodayStart,
  scheduleUsageText,
  scheduleWhenText,
  type ConditionEventView,
  type ScheduleChangeRecord,
  type ScheduleChangeOpening,
  type ScheduleDetailResponse,
  type ScheduleCircleView,
  type ScheduleCreateCard,
  type ScheduleLastRunLine,
  type ScheduleDraftAnswer,
  type ScheduleListRow,
  type ScheduleRunView,
  type ScheduleTimelineGroup,
  type ScheduleTimelineItem,
  type ScheduleView,
  type AgentProvider,
  type createTranslator,
} from '@orbit/shared';
import { api } from '../api';
import {
  openScheduleChange,
  scheduleChangePath,
  scheduleChangeQuery,
  scheduleClock,
  scheduleDetailQuery,
  awaitDraftFrom,
  putRenameAnswer,
  renameSchedule,
  scheduleDraftsQuery,
  schedulePastRunsQuery,
  scheduleRecordUndoable,
  scheduleRunSessionPath,
  schedulesQuery,
  undoScheduleRecord,
  viewerTimezone,
} from '../lib/schedules';
import type { SessionReach } from '../lib/sessionReach';
import { ownerRequestsQuery } from '../lib/queries';
import { useLocale } from '../lib/locale';
import { useMayWork, useTeam } from '../lib/accounts';
import { useListScope } from '../lib/listScope';
import type { WorkAccess } from '../lib/teamAccount';
import { PageAccountChip } from '../components/accounts/AccountMark';
import { WorkAccessMenu } from '../components/accounts/WorkInCharge';
import { MineTeam, WorkMark } from '../components/accounts/WorkVisibility';
import { sameResourceId } from '../lib/watches';
import { isTypingTarget } from '../lib/helpDrawer';
import { OwnerRequestCard } from '../components/OwnerRequestCard';
import { isScheduleWaitingKind } from '../components/ScheduleWaitingCard';
import { isConditionWaitingKind } from '../components/ConditionWaitingCard';
import {
  CONDITION_COPY,
  conditionCantRead,
  conditionEveryText,
  conditionEventText,
  conditionFiringLines,
  conditionGauge,
  conditionQuery,
  conditionRowReading,
  conditionScheduleLine,
  conditionTaskLine,
  readingAgeText,
  readingText,
  type ConditionScheduleList,
  type ScheduleWaitingTask,
} from '../lib/conditions';
import { GaugeIcon, runFindingFacts, scheduleErrorText, ScheduleCreateCardView } from '../components/ScheduleCards';
import { ArrowDownOutlined } from '@ant-design/icons';
import { Button } from '../components/ui/Button';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { RenameField } from '../components/RenameField';
import { Menu } from '../components/ui/Menu';
import { Tooltip } from '../components/ui/Tooltip';
import { PageChatButton } from '../components/PageChatButton';
import { useScheduledChatPanel } from '../components/ScheduledChatPanel';
import { SessionChat, SessionChatNew, type ChatOpening } from '../components/WikiChatPanel';
import { sessionQuery } from '../lib/queries';
import '../components/Scheduled.css';
import { useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

const C = SCHEDULE_COPY;
const K = CONDITION_COPY;
const REPEAT = '↻';
const LAST_WORKSPACE_KEY = 'orbit:scheduled-quick-add-workspace';

interface WorkspaceRow {
  id: string;
  name: string;
}

/** A sentence sent from the quick-add line whose card has not come back yet: drawn as a draft at once. */
interface PendingDraft {
  sessionId: string;
  text: string;
  workspaceId: string;
}

type Selection =
  /**
   * `run`: a run's row was clicked; it shows as selected, and the column beside the list is that run's session
   * (docs/mocks/schedule-run-session ①), or the schedule's inspector once `schedule` is set by its Schedule ›.
   */
  | { kind: 'schedule'; id: string; run?: string; schedule?: boolean }
  | { kind: 'draft'; id: string }
  | { kind: 'pending'; sessionId: string }
  | null;

/** A pick from a row's menu, which the inspector it opens carries out. */
type RowAsk = { id: string; action: 'run' | 'pause' | 'resume' | 'rename' | 'delete' };

/** The address with one schedule selected, as `select` writes it. */
function withSelection(search: string, id: string): string {
  const p = new URLSearchParams(search);
  p.delete('draft');
  p.delete('pending');
  p.delete('run');
  p.delete('view');
  p.set('id', id);
  return p.toString();
}

function selectionOf(params: URLSearchParams): Selection {
  const id = params.get('id');
  if (id) return { kind: 'schedule', id, run: params.get('run') ?? undefined, schedule: params.get('view') === 'schedule' };
  const draft = params.get('draft');
  if (draft) return { kind: 'draft', id: draft };
  const pending = params.get('pending');
  return pending ? { kind: 'pending', sessionId: pending } : null;
}

/** The circle at the left of a row. */
function Circle({ view }: { view: ScheduleCircleView }): JSX.Element {
  return (
    <span className="sched-circle" data-circle={view.circle} aria-hidden="true">
      {view.mark === 'check' ? '✓' : view.mark === 'alert' ? '!' : view.mark === 'clock' ? (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 2.5V6l2.3 1.4" />
        </svg>
      ) : null}
    </span>
  );
}

function RowLine({ repeats, text, end }: { repeats: boolean; text: string; end?: string | null }): JSX.Element {
  return (
    <>
      <div className="sched-row-line">
        {repeats ? <span className="sched-repeat" aria-hidden="true">{REPEAT}</span> : null}
        {text}
      </div>
      {end ? <div className="sched-row-line sched-row-end">{end}</div> : null}
    </>
  );
}

/** "● Last run yesterday 10:00 · Changed · Bumped claude-code to 2.1.310": the dot and the result in the run's tone. */
function LastRunLine({ line }: { line: ScheduleLastRunLine }): JSX.Element {
  return (
    <div className="sched-row-line sched-row-last" data-tone={line.tone} data-last-run="">
      <i aria-hidden="true" />
      <span>
        {line.when}{SCHEDULE_SEPARATOR}<b>{line.state}</b>{line.detail ? `${SCHEDULE_SEPARATOR}${line.detail}` : null}
      </span>
    </div>
  );
}

interface RowView {
  key: string;
  circle: ScheduleCircleView;
  title: string;
  line: string;
  /** The planned end, on its own line so it is never the part that is cut off. */
  end?: string | null;
  /** How the schedule's last run went (docs/mocks/schedule-last-run ②); absent on a run's own row. */
  last?: ScheduleLastRunLine | null;
  repeats: boolean;
  time: string;
  cls: string;
  selected: boolean;
  /** The chat just changed this schedule: the row flashes once. */
  flash?: boolean;
  onSelect: () => void;
  /** A row that never shows as selected (a past run, a task that opens elsewhere): Up/Down step over it. */
  noCursor?: true;
  /** The schedule a right-click on the row opens the menu of; absent on a draft's row and a task's. */
  schedule?: ScheduleListRow;
  /** A condition's row: the gauge in place of the circle, and the newest reading and its age in place of a time. */
  gauge?: 'waiting' | 'cant-read';
  reading?: { value: string | null; age: string };
}

function Row({ row, onMenu }: { row: RowView; onMenu?: (event: ReactMouseEvent, schedule: ScheduleListRow) => void }): JSX.Element {
  return (
    <button
      type="button"
      className={`sched-row${row.cls}${row.selected ? ' is-selected' : ''}${row.flash ? ' is-flash' : ''}`}
      data-row-focus=""
      aria-pressed={row.selected}
      data-row={row.key}
      onClick={row.onSelect}
      onContextMenu={onMenu && row.schedule ? (event) => onMenu(event, row.schedule!) : undefined}
    >
      {row.gauge ? (
        <span className="sched-gauge" data-gauge={row.gauge}><GaugeIcon /></span>
      ) : <Circle view={row.circle} />}
      <span className="sched-row-body">
        <span className="sched-row-text">
          <span className="sched-row-title">{row.title}{row.schedule && <WorkMark work={row.schedule as WorkAccess} />}</span>
          <RowLine repeats={row.repeats} text={row.line} end={row.end} />
          {row.last ? <LastRunLine line={row.last} /> : null}
        </span>
        {row.circle.tag ? <span className="sched-tag" data-tone={row.circle.tag.tone}>{row.circle.tag.text}</span> : null}
        {row.reading ? (
          <span className="sched-row-time sched-row-reading" data-reading="">
            {row.reading.value ? <b>{row.reading.value}</b> : null}
            {row.reading.value ? SCHEDULE_SEPARATOR : null}
            {row.reading.age}
          </span>
        ) : <span className="sched-row-time">{row.time}</span>}
      </span>
    </button>
  );
}

/** A schedule's planned end for its row's own line: "until Nov 25", "3 runs left"; null without an end. */
function endOf(schedule: Pick<ScheduleListRow, 'endAt' | 'maxRuns' | 'runsLeft'>, now: Date, timezone: string, t: TranslateFn): string | null {
  return scheduleEndText(schedule, now, timezone, t);
}

const OPEN_CIRCLE: ScheduleCircleView = { circle: 'open', mark: null, tag: null };

/** A group as the page draws it: the timeline's, or the conditions' own. */
interface Section {
  key: string;
  title: string;
  subtitle: string | null;
  rows: RowView[];
}

export function ScheduledPage(): JSX.Element {
  const { t } = useLocale();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const timezone = viewerTimezone();
  const workspaceFilter = params.get('workspace');
  const selection = selectionOf(params);
  const team = useTeam();
  const [whose, setWhose] = useListScope('scheduled');
  const mayWork = useMayWork();

  const list = useQuery(schedulesQuery(workspaceFilter, undefined, whose));
  const drafts = useQuery(scheduleDraftsQuery(whose));
  const workspaces = useQuery({
    queryKey: ['workspaces'],
    meta: { entities: ['workspace', 'checkout'] },
    queryFn: () => api<WorkspaceRow[]>('/workspaces'),
  });
  // One read draws the whole timeline: the rows, the runs of the shown window and their findings (the list's
  // timeline part). A schedule's detail is read only when it is opened in the inspector.
  const schedules = useMemo(() => list.data?.schedules ?? [], [list.data]);
  // The tasks that start when their condition holds (condition-triggers ④), listed beside the WHEN schedules.
  const waitingTasks = useMemo(() => (list.data as ConditionScheduleList | undefined)?.waitingTasks ?? [], [list.data]);

  const [pending, setPending] = useState<PendingDraft[]>([]);
  const draftCards = useMemo(
    () => (drafts.data?.drafts ?? []).filter((card) =>
      !workspaceFilter || sameResourceId(card.runsIn.workspaceId, workspaceFilter)),
    [drafts.data, workspaceFilter],
  );
  // A sentence's draft row stands until the agent's card for it comes back.
  const pendingRows = pending.filter((p) =>
    !(drafts.data?.drafts ?? []).some((card) => card.askedBySessionId && sameResourceId(card.askedBySessionId, p.sessionId)));

  // A scheduled task's items (failed, held, a run's approval, a run's wider envelope) and a condition's (it cannot be
  // read, or a task's has not held in 30 days) are drawn whole here, newest first, each a card with its own doors
  // (board docs/mocks/scheduled-tasks/web/02-board.png ④). There is no Waiting on you page
  // (docs/mocks/waiting-on-you-removal); the run's session draws the same card where it was filed.
  const openRequests = useQuery(ownerRequestsQuery('open'));
  const scheduleItems = (openRequests.data?.requests ?? [])
    .filter((request) => (isScheduleWaitingKind(request.kind) || isConditionWaitingKind(request.kind)) && request.state === 'PENDING')
    .filter((request) => !workspaceFilter
      || schedules.some((schedule) => request.scheduleId && sameResourceId(schedule.id, request.scheduleId))
      || (isConditionWaitingKind(request.kind) && !!request.workspaceId && sameResourceId(request.workspaceId, workspaceFilter)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const now = new Date();
  const runs = list.data?.runs ?? [];
  // The days above Today (the inspector's history is one schedule's; this is every schedule's). The page reads ahead of
  // what it shows, so the next day is normally here before it is asked for, and the hint can name it.
  const todayStart = scheduleTodayStart(now, timezone).toISOString();
  const past = useInfiniteQuery(schedulePastRunsQuery(workspaceFilter, todayStart));
  const pastPages = past.data?.pages ?? [];
  const pastRuns = pastPages.flatMap((page) => page.runs);
  // A schedule that is listed is drawn as it is now; an ended one only its runs name.
  const pastSchedules = new Map<string, ScheduleListRow>(
    [...pastPages.flatMap((page) => page.schedules.map((s) => ({ ...s, lastRun: null }))), ...schedules].map((s) => [s.id, s]),
  );
  // How many days are shown, and whether one more was asked for and is on its way. Another filter's days are other days.
  const pastKey = `${workspaceFilter ?? ''}:${todayStart}`;
  const [pastState, setPastState] = useState({ key: pastKey, shown: 0, wanted: false });
  const { shown: pastShown, wanted: pastWanted } = pastState.key === pastKey ? pastState : { shown: 0, wanted: false };
  const readDays = schedulePastDays({ schedules: [...pastSchedules.values()], runs: pastRuns, now, timezone }, t);
  // The oldest day read may go on in the next page: it is not a day to show until that is known.
  const wholeDays = past.hasNextPage ? readDays.slice(1) : readDays;
  const pastDays = wholeDays.slice(Math.max(0, wholeDays.length - pastShown));
  const nextDay = wholeDays[wholeDays.length - 1 - pastShown] ?? null;
  const pastNext = nextDay ? 'ready' : past.isError ? 'failed' : past.isPending || past.hasNextPage ? 'loading' : 'end';
  const readAhead = !nextDay && past.hasNextPage && !past.isFetching && !past.isError;
  const { fetchNextPage } = past;
  useEffect(() => { if (readAhead) void fetchNextPage(); }, [readAhead, fetchNextPage]);
  const showDay = () => setPastState({ key: pastKey, shown: pastShown + 1, wanted: false });
  useEffect(() => {
    if (pastWanted && nextDay) showDay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pastWanted, nextDay === null]);
  const askDay = (): boolean => {
    if (nextDay) {
      showDay();
      return true;
    }
    setPastState({ key: pastKey, shown: pastShown, wanted: true });
    if (pastNext === 'failed') void (past.data ? past.fetchNextPage() : past.refetch());
    return pastNext !== 'end';
  };
  const pull = usePastPull({
    shown: pastDays.length,
    ask: askDay,
    onFold: () => setPastState({ key: pastKey, shown: 0, wanted: false }),
  });
  const placed = new Map([...pastRuns, ...runs].map((run) => [run.id, run]));
  const groups = scheduleTimeline({ schedules, runs, drafts: draftCards, now, timezone }, t);

  // The page's chat, read by `select` (the chat is set up further down, with the list it needs).
  const chatOpenRef = useRef(false);
  const closeChatRef = useRef<(edit: (search: string) => string) => void>(() => {});
  const select = (next: Selection) => {
    const p = new URLSearchParams(params);
    p.delete('id');
    p.delete('draft');
    p.delete('pending');
    p.delete('run');
    p.delete('view');
    if (next?.kind === 'schedule') p.set('id', next.id);
    if (next?.kind === 'schedule' && next.run) p.set('run', next.run);
    if (next?.kind === 'schedule' && next.schedule) p.set('view', 'schedule');
    if (next?.kind === 'draft') p.set('draft', next.id);
    if (next?.kind === 'pending') p.set('pending', next.sessionId);
    // The page has one right-hand column: a row picked while the chat holds it closes the chat, and the row's own
    // column comes back in its place.
    if (next && chatOpenRef.current) closeChatRef.current(() => p.toString());
    else setParams(p, { replace: true });
  };
  const setParam = (key: string, value: string | null) => {
    const p = new URLSearchParams(params);
    if (value) p.set(key, value);
    else p.delete(key);
    setParams(p, { replace: true });
  };

  const rowOf = (group: ScheduleTimelineGroup, item: ReturnType<typeof scheduleCollapseMissed>[number]): RowView => {
    if (item.kind === 'MISSED') {
      const first = item.runs[0]!;
      return {
        key: `missed:${first.id}`,
        schedule: item.schedule,
        circle: scheduleRunCircle(first, { newFinding: false }, t),
        title: item.schedule.title,
        line: scheduleMissedText(item.runs, timezone, t),
        repeats: false,
        time: scheduleClock(item.at, timezone),
        cls: ' is-past',
        selected: selection?.kind === 'schedule' && selection.run === first.id,
        onSelect: () => select({ kind: 'schedule', id: item.schedule.id, run: first.id }),
      };
    }
    if (item.kind === 'DRAFT') {
      const card = item.card;
      return {
        key: `draft:${card.id}`,
        circle: scheduleCircle({ state: 'ACTIVE', consecutiveFailures: 0 }, { draft: true }, t),
        title: card.title,
        line: scheduleRowLine(
          { rule: card.when.rule, workspaceName: card.runsIn.workspaceName, accessLevel: card.may.accessLevel, state: 'ACTIVE', heldReason: null },
          { draft: true },
          t,
        ),
        repeats: scheduleRuleRepeats(card.when.rule),
        time: scheduleClock(item.at, timezone),
        cls: ' is-draft',
        selected: selection?.kind === 'draft' && selection.id === card.id,
        onSelect: () => select({ kind: 'draft', id: card.id }),
      };
    }
    const schedule = item.schedule;
    const selected = selection?.kind === 'schedule' && !selection.run && sameResourceId(selection.id, schedule.id);
    const onSelect = () => select({ kind: 'schedule', id: schedule.id });
    if (item.kind === 'RUN') {
      const run = item.run;
      const underWay = run.state === 'QUEUED' || run.state === 'RUNNING' || run.state === 'AWAITING_APPROVAL';
      const facts = { newFinding: placed.get(run.id)?.newFinding ?? false, notified: placed.get(run.id)?.notified ?? false };
      const minutes = run.state === 'RUNNING' && run.startedAt
        ? Math.max(0, Math.floor((now.getTime() - Date.parse(run.startedAt)) / 60_000))
        : null;
      return {
        key: `run:${run.id}`,
        schedule,
        circle: scheduleRunCircle(run, { newFinding: facts.newFinding, behind: !!item.ahead }, t),
        title: schedule.title,
        line: scheduleRunRowLine(schedule, run, {
          timezone, agentName: schedule.agentName, runningMinutes: minutes, ahead: item.ahead, notified: facts.notified,
        }, t),
        end: underWay ? endOf(schedule, now, timezone, t) : null,
        repeats: underWay && run.trigger !== 'MANUAL' && scheduleRuleRepeats(schedule.rule),
        time: scheduleClock(run.plannedAt, timezone),
        cls: underWay ? '' : ' is-past',
        selected: selection?.kind === 'schedule' && selection.run === run.id,
        onSelect: () => {
          // Where the inspector stacks under the list, a transcript there doesn't read: the session opens as its page.
          const path = scheduleRunSessionPath(run);
          if (path && window.matchMedia?.(NARROW).matches) navigate(path);
          else select({ kind: 'schedule', id: schedule.id, run: run.id });
        },
      };
    }
    const inPaused = group.key === 'PAUSED';
    return {
      key: `${group.key}:${schedule.id}`,
      schedule,
      circle: scheduleRowCircle(schedule, runs, t),
      title: schedule.title,
      line: scheduleRowLine(schedule, {
        agentName: schedule.agentName,
        pausedAt: schedule.pausedAt ? new Date(schedule.pausedAt) : null,
        timezone,
      }, t),
      end: endOf(schedule, now, timezone, t),
      last: scheduleLastRunLine(schedule, { now, timezone }, t),
      repeats: scheduleRuleRepeats(schedule.rule),
      time: item.at && !inPaused ? scheduleClock(item.at, timezone) : '',
      cls: inPaused ? ' is-paused' : '',
      selected,
      onSelect,
    };
  };

  // A WHEN schedule that is on and fine waits for its condition: it has no time, so the timeline places it nowhere,
  // and it gets a group of its own above Today. One that cannot be read is there too, tagged Can't read.
  const nowMs = now.getTime();
  const conditionScheduleRow = (schedule: ScheduleListRow, cantRead: boolean): RowView => ({
    key: `CONDITION:${schedule.id}`,
    schedule,
    circle: cantRead ? { circle: 'open', mark: null, tag: { tone: 'held', text: t(K.cantRead) } } : scheduleRowCircle(schedule, runs, t),
    title: schedule.title,
    line: conditionScheduleLine(schedule, t),
    last: scheduleLastRunLine(schedule, { now, timezone }, t),
    repeats: true,
    time: '',
    cls: '',
    selected: selection?.kind === 'schedule' && !selection.run && sameResourceId(selection.id, schedule.id),
    onSelect: () => select({ kind: 'schedule', id: schedule.id }),
    gauge: cantRead ? 'cant-read' : 'waiting',
    reading: !cantRead && schedule.condition ? conditionRowReading(schedule.condition, nowMs, t) : undefined,
  });
  const conditionTaskRow = (task: ScheduleWaitingTask, cantRead: boolean): RowView => ({
    key: `CONDITION:task:${task.id}`,
    circle: cantRead ? { circle: 'open', mark: null, tag: { tone: 'held', text: t(K.cantRead) } } : OPEN_CIRCLE,
    title: task.title,
    line: conditionTaskLine(task, t),
    repeats: false,
    time: '',
    cls: '',
    selected: false,
    onSelect: () => navigate(`/tasks/${encodeURIComponent(task.id)}`),
    noCursor: true,
    gauge: cantRead ? 'cant-read' : 'waiting',
    reading: cantRead ? undefined : conditionRowReading(task.condition, nowMs, t),
  });
  const waitingWhen = schedules.filter((s) => s.rule.kind === 'WHEN' && s.state === 'ACTIVE');
  // Can't read first: the rows that need the owner lead the group.
  const waitingRows = [
    ...waitingWhen.filter((s) => conditionCantRead(s.condition)).map((s) => conditionScheduleRow(s, true)),
    ...waitingTasks.filter((task) => conditionCantRead(task.condition)).map((task) => conditionTaskRow(task, true)),
    ...waitingWhen.filter((s) => !conditionCantRead(s.condition)).map((s) => conditionScheduleRow(s, false)),
    ...waitingTasks.filter((task) => !conditionCantRead(task.condition)).map((task) => conditionTaskRow(task, false)),
  ];
  const sectionOf = (group: ScheduleTimelineGroup): Section => ({
    key: group.key,
    title: group.title,
    subtitle: group.subtitle,
    rows: scheduleCollapseMissed(group.items).map((item) => rowOf(group, item)),
  });
  const sections = groups.map(sectionOf);
  const pastSections = pastDays.map((day) => ({ ...sectionOf(day), gap: day.gap }));
  if (waitingRows.length) {
    sections.unshift({
      key: 'CONDITION', title: t(K.group), subtitle: String(waitingRows.length), rows: waitingRows,
    });
  }

  const workspaceName = (id: string | null) =>
    workspaces.data?.find((w) => sameResourceId(w.id, id ?? ''))?.name ?? null;
  const pendingRowViews: RowView[] = pendingRows.map((p) => ({
    key: `pending:${p.sessionId}`,
    circle: scheduleCircle({ state: 'ACTIVE', consecutiveFailures: 0 }, { draft: true }, t),
    title: p.text,
    line: [workspaceName(p.workspaceId), t(C.row.draft)].filter(Boolean).join(SCHEDULE_SEPARATOR),
    repeats: false,
    time: '',
    cls: ' is-draft',
    selected: selection?.kind === 'pending' && selection.sessionId === p.sessionId,
    onSelect: () => select({ kind: 'pending', sessionId: p.sessionId }),
  }));
  // The rows Up/Down step through, top to bottom as drawn.
  const pastRows = pastSections.flatMap((section) => section.rows);
  const cursorRows = [...pastRows, ...sections.flatMap((section) => section.rows), ...pendingRowViews].filter((row) => !row.noCursor);

  // Up/Down move the selection to the row above or below, as a click on it would, and stop at the ends. Skipped
  // while typing, while a menu or dialog is open, and when something else already took the key.
  const cursorRef = useRef(cursorRows);
  cursorRef.current = cursorRows;
  // A selected run whose row is no longer drawn: Up/Down step on from its schedule's row.
  const cursorAtRef = useRef(-1);
  // With nothing selected Down starts at today's first row, below the earlier days.
  const cursorStartRef = useRef(0);
  cursorStartRef.current = pastRows.length < cursorRows.length ? pastRows.length : 0;
  const selectedAt = cursorRows.findIndex((row) => row.selected);
  cursorAtRef.current = selectedAt === -1 && selection?.kind === 'schedule' && selection.run
    ? cursorRows.findIndex((row, i) => i >= pastRows.length && !!row.schedule && sameResourceId(row.schedule.id, selection.id))
    : selectedAt;
  // Up on the first row, and Page Up with the list at its top, bring the day before; a held key is one press.
  const dayKeysRef = useRef({ ask: askDay, atTop: pull.atTop });
  dayKeysRef.current = { ask: askDay, atTop: pull.atTop };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'PageUp') return;
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || isTypingTarget(e.target)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      if (e.key === 'PageUp') {
        if (e.repeat || !dayKeysRef.current.atTop() || !(e.target === document.body || (e.target as Element).closest?.('.sched-list'))) return;
        e.preventDefault();
        dayKeysRef.current.ask();
        return;
      }
      const rows = cursorRef.current;
      if (rows.length === 0) return;
      const down = e.key === 'ArrowDown';
      const cur = cursorAtRef.current;
      const next = cur === -1 ? (down ? cursorStartRef.current : rows.length - 1) : cur + (down ? 1 : -1);
      if (next < 0) {
        e.preventDefault();
        if (!e.repeat) dayKeysRef.current.ask();
        return;
      }
      if (next >= rows.length) return;
      e.preventDefault();
      const row = rows[next]!;
      row.onSelect();
      const el = document.querySelector<HTMLElement>(`.sched-row[data-row="${CSS.escape(row.key)}"]`);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: 'nearest' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const filterLabel = workspaceFilter ? (workspaceName(workspaceFilter) ?? t(C.page.allWorkspaces)) : t(C.page.allWorkspaces);
  const empty = list.isSuccess && schedules.length === 0 && waitingTasks.length === 0 && draftCards.length === 0
    && pendingRows.length === 0;

  const selectedSchedule = selection?.kind === 'schedule'
    ? [...pastSchedules.values()].find((s) => sameResourceId(s.id, selection.id)) ?? null
    : null;
  // The run whose session the column shows: one of the timeline's or of an earlier day's, or a schedule's last run opened from its inspector.
  // A run that never had a session (slots missed with no try) opens its schedule, whose history says what happened.
  const pickedRun = selection?.kind === 'schedule' && selection.run && !selection.schedule && selectedSchedule
    ? placed.get(selection.run) ?? (selectedSchedule.lastRun?.id === selection.run ? selectedSchedule.lastRun : null)
    : null;
  // An ended schedule has nothing left to change: any run of it opens as the run.
  const selectedRun = pickedRun?.sessionId || selectedSchedule?.state === 'ENDED' ? pickedRun : null;
  const selectedDraft = selection?.kind === 'draft'
    ? (drafts.data?.drafts ?? []).find((card) => card.id === selection.id) ?? null
    : null;
  const selectedPending = selection?.kind === 'pending'
    ? pending.find((p) => p.sessionId === selection.sessionId) ?? null
    : null;
  // The card for a sentence came back: its draft row takes over the selection.
  useEffect(() => {
    if (selection?.kind !== 'pending') return;
    const card = (drafts.data?.drafts ?? []).find((c) =>
      c.askedBySessionId && sameResourceId(c.askedBySessionId, selection.sessionId));
    if (card) select({ kind: 'draft', id: card.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts.data, selection?.kind === 'pending' ? selection.sessionId : null]);

  // A right-click on a schedule's row: its menu, where the pointer is. A pick opens the schedule in the inspector,
  // which does what was picked.
  const [rowMenu, setRowMenu] = useState<{ schedule: ScheduleListRow; x: number; y: number } | null>(null);
  const [ask, setAsk] = useState<RowAsk | null>(null);
  const openRowMenu = (event: ReactMouseEvent, schedule: ScheduleListRow) => {
    event.preventDefault();
    setRowMenu({ schedule, x: event.clientX, y: event.clientY });
  };
  const pick = (schedule: ScheduleListRow, action: RowAsk['action']) => {
    setRowMenu(null);
    select({ kind: 'schedule', id: schedule.id, schedule: true });
    // On the next task: the menu's point is gone with it, so nothing comes back to take focus from Rename…'s field.
    window.setTimeout(() => setAsk({ id: schedule.id, action }), 0);
  };

  const [quickText, setQuickText] = useState('');
  const measureInspector = (handle: HTMLDivElement | null) => handle?.nextElementSibling?.getBoundingClientRect().width;
  const inspectorPanel = usePanelWidth({
    key: INSPECTOR_WIDTH_KEY, initial: 400, ...INSPECTOR_WIDTH, edge: 'left', measure: measureInspector,
    keepBeside: handle => {
      const inspectorWidth = measureInspector(handle);
      const listWidth = handle?.previousElementSibling?.getBoundingClientRect().width;
      if (!inspectorWidth || !listWidth) return INSPECTOR_WIDTH.max;
      return inspectorWidth + Math.max(0, listWidth - INSPECTOR_WIDTH.listMin);
    },
  });
  // The page's chat (docs/scheduled-chat-design.md §2, §3): docked on the right, opened by the tools row's Chat button.
  // A change the chat made flashes its row once (board scheduled-chat 01 ①); a name or Open in a change line selects the
  // row and opens it in the chat's place, at every width.
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null);
  const onChanged = useCallback((id: string) => setFlash((cur) => ({ id, n: (cur?.n ?? 0) + 1 })), []);
  useEffect(() => {
    if (!flash) return undefined;
    const timer = window.setTimeout(() => setFlash(null), 1800);
    return () => window.clearTimeout(timer);
  }, [flash]);
  const chatHost = useMemo(
    () => ({
      find: (id: string) => {
        const row = schedules.find((s) => sameResourceId(s.id, id));
        return row ? { id: row.id, title: row.title, state: row.state } : null;
      },
      // The schedule opens in the page's one right-hand column, in the chat's place: the same address change selects
      // the row and closes the chat.
      openSchedule: (id: string) => closeChatRef.current((search) => withSelection(search, id)),
    }),
    [schedules],
  );
  const chat = useScheduledChatPanel({
    workspaceFilter,
    selected: selectedSchedule ? { id: selectedSchedule.id, title: selectedSchedule.title } : null,
    host: chatHost,
    onChanged,
  });
  closeChatRef.current = chat.close;
  chatOpenRef.current = chat.open;
  const chatButton = (
    <PageChatButton
      open={chat.open}
      onToggle={chat.toggle}
      working={chat.working}
      needsYouCount={chat.needsYouCount}
      countLabel={t('projects.scheduleWaitingCount', { count: String(chat.needsYouCount) })}
      data-schedule-chat=""
    />
  );
  const quickAdd = mayWork && (
    <QuickAdd
      text={quickText}
      onText={setQuickText}
      workspaces={workspaces.data ?? []}
      initialWorkspaceId={workspaceFilter}
      into={chat.open ? chat.sendIntoChat : undefined}
      onSent={(draft) => {
        setPending((rows) => [...rows, draft]);
        awaitDraftFrom(draft.sessionId);
        void qc.invalidateQueries({ queryKey: ['schedules', 'drafts'] });
        select({ kind: 'pending', sessionId: draft.sessionId });
      }}
    />
  );

  const row = useRef<HTMLDivElement>(null);
  const fit = useSideFit(row, { width: inspectorPanel.width, keepMain: INSPECTOR_WIDTH.listMin });
  const stacked = useMediaQuery(NARROW);
  const inspectorKind = selectedSchedule
    ? selectedRun ? 'run' : selection?.kind === 'schedule' && !selection.schedule ? 'not-started' : 'schedule'
    : selectedDraft ? 'draft' : selectedPending ? 'pending' : null;
  const handleProps = { ...inspectorPanel.handleProps, 'aria-label': t('projects.scheduleInspectorResize'), className: 'sched-resizer', 'data-schedule-resizer': '' };
  return chat.render(
    <div
      ref={row}
      className={`sched-page panel-row${inspectorPanel.resizing ? ' is-resizing' : ''}`}
      style={inspectorPanel.customized ? ({ '--sched-inspector-width': `${inspectorPanel.width}px` } as CSSProperties) : undefined}
    >
      <div
        className="sched-list panel"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || pastShown === 0 || isTypingTarget(event.target)) return;
          event.preventDefault();
          pull.fold();
        }}
      >
        <div className="sched-list-top">
          <header className="sched-head">
            <div className="sched-head-title">
              <h1>{t(C.page.title)}</h1>
              <PageAccountChip />
              <span className="sched-total" data-schedule-total="">{schedules.length + waitingTasks.length}</span>
            </div>
            {chatButton}
          </header>
          {(!empty || workspaceFilter || team) && (
            <div className="sched-tools">
              <MineTeam scope={whose} onChange={(next) => { select(null); setWhose(next); }} />
              <Menu
                trigger={<button type="button" className="sched-chip" data-schedule-filter="">{`${filterLabel} ▾`}</button>}
                items={[
                  { key: 'all', label: t(C.page.allWorkspaces), selected: !workspaceFilter, onSelect: () => setParam('workspace', null) },
                  ...(workspaces.data ?? []).map((w) => ({
                    key: w.id,
                    label: w.name,
                    selected: workspaceFilter === w.id,
                    onSelect: () => setParam('workspace', w.id),
                  })),
                ]}
              />
            </div>
          )}
        </div>
        <div className="sched-list-body" ref={pull.pane}>
          {empty && whose === 'team' ? (
            <p className="sched-lead">{`Nobody has shared a scheduled task in ${team?.name} yet.`}</p>
          ) : empty && !workspaceFilter ? (
            <>
              <p className="sched-lead">{t(C.empty.lead)}</p>
              {quickAdd}
              <ul className="sched-examples" data-schedule-examples="">
                {C.empty.examples.map((key) => t(key)).map((example) => (
                  <li key={example}>
                    <button type="button" onClick={() => setQuickText(example)}>
                      {example}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <div className="sched-slide" ref={pull.slide}>
              <button
                type="button"
                className="sched-past-edge"
                data-past-next={pastNext}
                data-asked={pastWanted || (pastNext === 'end' && pastShown > 0) ? '' : undefined}
                onClick={askDay}
              >
                {nextDay ? (
                  <>
                    <span aria-hidden="true">↑ </span><b>{nextDay.name}</b>{`${SCHEDULE_SEPARATOR}${nextDay.runs}`}
                    {nextDay.failed ? <>{SCHEDULE_SEPARATOR}<span className="sched-past-failed">{nextDay.failed}</span></> : null}
                  </>
                ) : pastNext === 'failed' ? t(C.page.earlierFailed) : pastNext === 'end' ? t(C.page.noEarlier)
                  : pastWanted ? t(C.page.loadingEarlier) : <><span aria-hidden="true">↑ </span>{t(C.page.earlierDays)}</>}
              </button>
              <span className="sr-only" role="status">
                {pastDays[0] ? t(C.page.showingDay, { day: pastDays[0].name, runs: pastDays[0].runs }) : ''}
              </span>
              <div ref={pull.past} data-schedule-past="">
                {pastSections.map((section) => (
                  <div key={`${section.title}:${section.subtitle}`} className="sched-past-day">
                    <section className="sched-group" data-group={section.key}>
                      <h2>{section.title}{section.subtitle ? <small>{section.subtitle}</small> : null}</h2>
                      {section.rows.map((row) => (
                        <Row key={row.key} row={row} onMenu={row.schedule?.state === 'ENDED' || !mayWork ? undefined : openRowMenu} />
                      ))}
                    </section>
                    {section.gap ? <p className="sched-past-gap">{section.gap}</p> : null}
                  </div>
                ))}
              </div>
              <div ref={pull.now}>
              {whose === 'mine' && scheduleItems.length > 0 ? (
                <div className="sched-waiting-list" data-schedule-waiting="">
                  {scheduleItems.map((request) => <OwnerRequestCard key={request.id} request={request} now={now.getTime()} />)}
                </div>
              ) : null}
              {sections.map((section) => (
                <section key={`${section.key}:${section.title}`} className="sched-group" data-group={section.key}>
                  <h2>{section.title}{section.subtitle ? <small>{section.subtitle}</small> : null}</h2>
                  {section.rows.map((row) => (
                    <Row
                      key={row.key}
                      row={flash && row.schedule && sameResourceId(row.schedule.id, flash.id) ? { ...row, flash: true } : row}
                      onMenu={mayWork ? openRowMenu : undefined}
                    />
                  ))}
                </section>
              ))}
              {pendingRowViews.map((row) => <Row key={row.key} row={row} />)}
              {quickAdd}
              </div>
            </div>
          )}
        </div>
        {pull.away ? (
          <button type="button" className="scroll-to-bottom sched-back-today" aria-label={t(C.page.backToToday)} onClick={pull.fold}>
            <ArrowDownOutlined />
          </button>
        ) : null}
      </div>
      {/* One right-hand column: while the chat holds it the selected row rides in its composer as a chip instead. */}
      {inspectorKind && !chat.open && <SidePanel
        mode={stacked ? 'phone' : fit}
        label={t('projects.scheduleInspectorLabel')}
        className={`sched-inspector${inspectorKind === 'run' || inspectorKind === 'not-started' ? ' sched-run-pane' : ''}`}
        data-schedule-inspector={inspectorKind}
        resize={{ handleProps }}
        onClose={() => select(null)}
      >
        {selectedSchedule && selectedRun ? (
          <RunPane
            key={selectedRun.id}
            schedule={selectedSchedule}
            run={selectedRun}
            onSchedule={selectedSchedule.state === 'ENDED' ? undefined
              : () => select({ kind: 'schedule', id: selectedSchedule.id, run: selectedRun.id, schedule: true })}
          />
        ) : selectedSchedule && selection?.kind === 'schedule' && !selection.schedule ? (
          <NotStartedPane
            key={selectedSchedule.id}
            schedule={selectedSchedule}
            run={pickedRun}
            onSchedule={() => select({ kind: 'schedule', id: selectedSchedule.id, run: pickedRun?.id, schedule: true })}
            onOpenRun={(runId) => select({ kind: 'schedule', id: selectedSchedule.id, run: runId })}
            onRan={(runId) => select({ kind: 'schedule', id: selectedSchedule.id, run: runId })}
          />
        ) : selectedSchedule ? (
          <ScheduleInspector
            key={selectedSchedule.id}
            schedule={selectedSchedule}
            ask={ask && sameResourceId(ask.id, selectedSchedule.id) ? ask : null}
            onAsked={() => setAsk(null)}
            onOpenRun={(runId) => select({ kind: 'schedule', id: selectedSchedule.id, run: runId })}
          />
        ) : selectedDraft ? (
          <DraftInspector
            card={selectedDraft}
            onOpenConversation={() => selectedDraft.askedBySessionId && navigate(`/sessions/${encodeURIComponent(selectedDraft.askedBySessionId)}`)}
          />
        ) : selectedPending ? (
          <>
            <div className="sched-block sched-card-sub">{`“${selectedPending.text}”`}</div>
            <div className="sched-buttons">
              <Button onClick={() => navigate(`/sessions/${encodeURIComponent(selectedPending.sessionId)}`)}>
                {t(C.actions.openConversation)}
              </Button>
            </div>
          </>
        ) : null}
      </SidePanel>}
      {rowMenu ? (
        <Menu
          open
          nativeButton={false}
          onOpenChange={(open) => { if (!open) setRowMenu(null); }}
          trigger={<span className="sched-menu-point" style={{ left: rowMenu.x, top: rowMenu.y }} />}
          items={[
            { key: 'run', label: t(C.actions.runNow), onSelect: () => pick(rowMenu.schedule, 'run') },
            rowMenu.schedule.state === 'PAUSED' || rowMenu.schedule.state === 'HELD'
              ? { key: 'resume', label: t(C.actions.resume), onSelect: () => pick(rowMenu.schedule, 'resume') }
              : { key: 'pause', label: t(C.actions.pause), onSelect: () => pick(rowMenu.schedule, 'pause') },
            { key: 'rename', label: t(C.actions.rename), onSelect: () => pick(rowMenu.schedule, 'rename') },
            {
              key: 'change',
              label: t(C.actions.change),
              onSelect: () => navigate(scheduleChangePath(rowMenu.schedule.id)),
            },
            { type: 'separator', key: 'separator' },
            { key: 'delete', label: t(C.actions.delete), danger: true, onSelect: () => pick(rowMenu.schedule, 'delete') },
          ]}
        />
      ) : null}
    </div>,
  );
}

// The inspector's width is dragged by its left edge and kept in this browser; null until the first drag (CSS default).
const INSPECTOR_WIDTH_KEY = 'orbit.scheduleInspectorWidth';
const INSPECTOR_WIDTH = { min: 320, max: 1400, listMin: 360 } as const;

/** The line at the end of the list: one sentence and the workspace it goes to (board 1/2 ③ ⑤). Not a form. */
function QuickAdd({ text, onText: setText, workspaces, initialWorkspaceId, into, onSent }: {
  text: string;
  onText: (text: string) => void;
  workspaces: WorkspaceRow[];
  initialWorkspaceId: string | null;
  /** While the page's chat is open the sentence goes into it, and no draft card is asked for. */
  into?: (text: string) => Promise<void>;
  onSent: (draft: PendingDraft) => void;
}): JSX.Element {
  const { t } = useLocale();
  const [chosen, setChosen] = useState<string | null>(() => initialWorkspaceId ?? localStorage.getItem(LAST_WORKSPACE_KEY));
  const workspace = workspaces.find((w) => sameResourceId(w.id, chosen ?? '')) ?? workspaces[0] ?? null;
  const send = useMutation({
    mutationFn: async (body: { workspaceId: string; text: string }) => {
      if (into) {
        await into(body.text);
        return null;
      }
      return api<ScheduleDraftAnswer>('/schedules/drafts', { method: 'POST', body });
    },
    onSuccess: (answer, body) => {
      setText('');
      if (!answer) return;
      localStorage.setItem(LAST_WORKSPACE_KEY, body.workspaceId);
      onSent({ sessionId: answer.sessionId, text: body.text, workspaceId: body.workspaceId });
    },
  });
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const sentence = text.trim();
    if (!sentence || (!workspace && !into) || send.isPending) return;
    send.mutate({ workspaceId: workspace?.id ?? '', text: sentence });
  };
  const error = scheduleErrorText(send.error);
  return (
    <>
      <div className={`sched-add${text ? ' is-typing' : ''}`} data-schedule-add="">
        <span className="sched-add-plus" aria-hidden="true">+</span>
        <input
          className="sched-add-input"
          value={text}
          placeholder={t(C.quickAdd.placeholder)}
          aria-label={t(C.quickAdd.placeholder)}
          disabled={send.isPending}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {workspaces.length > 0 ? (
          <Menu
            trigger={<button type="button" className="sched-chip" data-schedule-add-workspace="">{`${workspace?.name ?? ''} ▾`}</button>}
            items={workspaces.map((w) => ({
              key: w.id,
              label: w.name,
              selected: workspace?.id === w.id,
              onSelect: () => setChosen(w.id),
            }))}
          />
        ) : null}
        {text ? <span className="sched-add-hint">{t(C.quickAdd.hint)}</span> : null}
      </div>
      {error ? <div className="sched-error" role="alert">{error}</div> : null}
    </>
  );
}

/** A draft's inspector (board 1/2 ④): what was typed, the create card, and its conversation. */
function DraftInspector({ card, onOpenConversation }: { card: ScheduleCreateCard; onOpenConversation: () => void }): JSX.Element {
  const { t } = useLocale();
  return (
    <>
      <h2 className="sched-inspector-title is-draft">{card.title}</h2>
      <div className="sched-inspector-meta">
        {t(C.inspector.draftMeta, { workspace: card.runsIn.workspaceName ?? card.runsIn.text })}
      </div>
      <div className="sched-block sched-card-sub">{`“${card.intent}”`}</div>
      <ScheduleCreateCardView card={card} layout="panel" onOpenConversation={card.askedBySessionId ? onOpenConversation : undefined} />
    </>
  );
}

type HistoryEntry =
  | { kind: 'run'; at: string; run: ScheduleRunView }
  | { kind: 'record'; at: string; record: ScheduleChangeRecord }
  | { kind: 'condition'; at: string; event: ConditionEventView; run: ScheduleRunView | null }
  | { kind: 'missed'; at: string; runs: ScheduleRunView[] };

/** The condition's events the history shows (§9): each firing, with the run it started, and each re-arm. */
const HISTORY_EVENTS: ReadonlySet<string> = new Set(['FIRED', 'READY_AGAIN']);

/**
 * A WHEN schedule's Condition and How it checks blocks (condition-triggers ⑥): the newest reading, its age and where it
 * stands against the firing and re-arm lines; then the interval, the runner, the command and when it was approved.
 */
function ConditionBlocks({ schedule, condition, now, timezone }: {
  schedule: ScheduleView;
  condition: ReturnType<typeof useConditionRead>;
  now: Date;
  timezone: string;
}): JSX.Element | null {
  const { t } = useLocale();
  if (schedule.rule.kind !== 'WHEN') return null;
  const rule = schedule.rule.condition;
  const unit = condition?.unit ?? rule.unit;
  const lastValue = condition?.lastValue ?? schedule.condition?.lastValue ?? null;
  const lastAt = condition?.lastReadAt ?? condition?.lastSampleAt ?? schedule.condition?.lastSampleAt ?? null;
  const compare = condition?.compare ?? { op: rule.compare.op, value: rule.compare.value };
  const rearm = condition ? condition.rearm : rule.rearm;
  const gauge = conditionGauge({ compare, rearm, unit, lastValue });
  const lines = conditionFiringLines({
    compare,
    holdSeconds: condition?.holdSeconds ?? rule.holdSeconds,
    rearm,
    unit,
    repeatSeconds: condition ? condition.repeatSeconds : rule.repeatSeconds,
  }, t);
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  // The approval keeps nobody's name: a team says a member gave it.
  const approver = useDecidedBy()(null);
  return (
    <>
      <div className="sched-section">{t(K.sections.condition)}</div>
      <div className="sched-block" data-inspector-block="condition">
        <div className="cond-reading">
          <span className="sched-big">{lastValue === null ? '—' : readingText(lastValue, unit)}</span>
          <span className="sched-label">{t(K.checked, { age: readingAgeText(lastAt, now.getTime(), t) })}</span>
        </div>
        {gauge ? (
          <div className="cond-bar" data-condition-bar="">
            <span className="cond-bar-track">
              {gauge.value !== null ? <span className="cond-bar-fill" style={{ width: pct(gauge.value) }} /> : null}
              {gauge.rearm !== null ? <span className="cond-bar-mark is-rearm" style={{ left: pct(gauge.rearm) }} /> : null}
              {gauge.fire !== null ? <span className="cond-bar-mark is-fire" style={{ left: pct(gauge.fire) }} /> : null}
            </span>
            <span className="cond-bar-labels">
              {gauge.rearm !== null && rearm?.value != null ? (
                <span className="is-rearm" style={{ left: pct(gauge.rearm) }}>{readingText(rearm.value, unit)}</span>
              ) : null}
              {gauge.fire !== null && compare.value != null ? (
                <span className="is-fire" style={{ left: pct(gauge.fire) }}>{readingText(compare.value, unit)}</span>
              ) : null}
            </span>
          </div>
        ) : null}
        <div className="sched-label" data-condition-firing="">{lines.firing}</div>
        {lines.repeat ? <div className="sched-label" data-condition-repeat="">{lines.repeat}</div> : null}
      </div>
      <div className="sched-section">{t(K.sections.howItChecks)}</div>
      <div className="sched-block" data-inspector-block="checks">
        <div>{conditionEveryText(condition?.intervalSeconds ?? rule.intervalSeconds, condition?.runnerName, t)}</div>
        <code className="sched-command">{condition?.probe.command ?? rule.command}</code>
        {condition ? (
          <div className="sched-label">{approver
            ? t('projects.conditionApprovedByMember', { name: approver, date: scheduleDateText(new Date(condition.approvedAt), timezone, t) })
            : t(K.approved, { date: scheduleDateText(new Date(condition.approvedAt), timezone, t) })}</div>
        ) : null}
        {condition?.keepsWorkspaceAwake ? <div className="sched-label" data-condition-awake="">{t(SCHEDULE_CONDITION_COPY.keepsAwake)}</div> : null}
      </div>
    </>
  );
}

/** A WHEN schedule's condition, read whole: its samples and events. */
function useConditionRead(schedule: Pick<ScheduleView, 'rule' | 'condition'>) {
  const id = schedule.rule.kind === 'WHEN' ? (schedule.rule.conditionId ?? schedule.condition?.id ?? null) : null;
  return useQuery({ ...conditionQuery(id ?? ''), enabled: Boolean(id) }).data ?? null;
}

function capitalFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const LATE_MS = 15 * 60_000;

/** Scheduled.css's width under which the inspector stacks under the list. */
const NARROW = `(max-width: ${PANEL_BREAKPOINT.scheduledColumn - 1}px)`;

/**
 * A run's session in the inspector's column (docs/mocks/schedule-run-session ①–④, owner 2026-12-03): a title bar with
 * the run's facts, Schedule › back to the schedule's inspector and Open ↗ to the session page, then the session as the
 * session page draws it, composer and all. The column's width is the inspector's, dragged and kept as one.
 */
function RunPane({ schedule, run, onSchedule }: {
  schedule: ScheduleListRow;
  run: ScheduleRunView;
  /** Absent for an ended schedule, whose inspector is all doors it no longer has. */
  onSchedule?: () => void;
}): JSX.Element {
  const { t } = useLocale();
  const navigate = useNavigate();
  const timezone = viewerTimezone();
  const now = new Date();
  const detail = useQuery(scheduleDetailQuery(schedule.id)).data;
  const sessionId = run.sessionId ?? null;
  const session = useQuery({ ...sessionQuery(sessionId), enabled: Boolean(sessionId) });
  const path = scheduleRunSessionPath(run);
  const underWay = run.state === 'QUEUED' || run.state === 'RUNNING' || run.state === 'AWAITING_APPROVAL';
  const view = scheduleRunCircle(run, { newFinding: runFindingFacts(detail, run).newFinding }, t);
  const minutes = (from: string, to: number) => Math.max(0, Math.round((to - Date.parse(from)) / 60_000));
  // Whole minutes gone by, as the timeline's row counts them.
  const state = run.state === 'RUNNING' && run.startedAt
    ? capitalFirst(t(C.row.runningFor, { minutes: String(Math.max(0, Math.floor((now.getTime() - Date.parse(run.startedAt)) / 60_000))) }))
    : view.tag?.text ?? t(C.runStates[run.state]);
  const took = !underWay && run.startedAt && run.endedAt
    ? t(C.runPane.took, { minutes: String(minutes(run.startedAt, Date.parse(run.endedAt))) })
    : null;
  const engineId = ((session.data as { engine?: string | null } | undefined)?.engine ?? schedule.engine) as AgentProvider;
  const engine = ENGINE_CLI_NAMES[engineId] ?? engineId;
  const gone = Boolean(sessionId) && (session.isError || Boolean((session.data as { deletedAt?: string | null } | undefined)?.deletedAt));
  return (
    <>
      <div className="sched-run-pane-head">
        <div className="sched-run-pane-top">
          <h2 className="sched-inspector-title">{schedule.title}</h2>
          {onSchedule ? <button type="button" className="sched-link" onClick={onSchedule}>{t(C.runPane.schedule)}</button> : null}
          {path && !gone ? (
            <button type="button" className="sched-link" onClick={() => navigate(path)}>{t(C.runPane.openSession)}</button>
          ) : null}
        </div>
        <div className="sched-inspector-meta" data-run-meta="">
          {scheduleWhenText(new Date(run.startedAt ?? run.plannedAt), now, timezone, t)}
          {SCHEDULE_SEPARATOR}
          <b data-tone={underWay ? 'run' : view.tag?.tone}>{state}</b>
          {[took, schedule.workspaceName, engine].filter(Boolean).map((part) => `${SCHEDULE_SEPARATOR}${part}`).join('')}
        </div>
      </div>
      {sessionId && !gone ? (
        <SessionChat sessionId={sessionId} placeholder={t(C.runPane.placeholder)} scheduleRun endedText={t(C.runPane.ended)} />
      ) : (
        <div className="sched-run-pane-empty" data-run-pane-empty="">
          {gone ? <div className="sched-label">{t(C.runPane.sessionGone)}</div> : null}
          <div>{scheduleRunLine(run, {}, t)}</div>
        </div>
      )}
    </>
  );
}

const N = C.notStarted;

/**
 * A schedule's column before a run (docs/mocks/schedule-run-session/02-not-started, owner 2026-12-03): the same title bar
 * and composer as a run's, over the schedule's change conversation, the one Change… opens. Its card leads, drawn from
 * the schedule as it is now. Nothing is created until the first message, which opens the conversation as Change… does.
 * `run` is a run that never had a session (skipped, missed, or queued and not yet started): the card says what it was.
 */
function NotStartedPane({ schedule, run, onSchedule, onOpenRun, onRan }: {
  schedule: ScheduleListRow;
  run: ScheduleRunView | null;
  onSchedule: () => void;
  onOpenRun: (runId: string) => void;
  onRan: (runId: string) => void;
}): JSX.Element {
  const { t } = useLocale();
  const navigate = useNavigate();
  const timezone = viewerTimezone();
  const now = new Date();
  const detail = useQuery(scheduleDetailQuery(schedule.id)).data;
  const s = detail?.schedule ?? schedule;
  const qc = useQueryClient();
  const change = useQuery(scheduleChangeQuery(schedule.id));
  // The first message, drawn at once in the conversation it opened while the server's copy is on its way.
  const [opened, setOpened] = useState<{ sessionId: string; message: ChatOpening } | null>(null);
  const sessionId = change.data?.sessionId ?? null;
  const session = useQuery({ ...sessionQuery(sessionId), enabled: Boolean(sessionId) });
  const engineId = ((session.data as { engine?: string | null } | undefined)?.engine ?? schedule.engine) as AgentProvider;
  const engine = ENGINE_CLI_NAMES[engineId] ?? engineId;
  const isWhen = s.rule.kind === 'WHEN';
  const at = run ? run.plannedAt : !isWhen ? s.nextDueAt : null;
  const state = run ? t(C.runStates[run.state]) : isWhen ? t(N.waiting) : t(N.state);
  const tone = run ? scheduleRunCircle(run, {}, t).tag?.tone : isWhen ? 'held' : undefined;
  const card = (
    <NotStartedCard
      schedule={schedule}
      detail={detail}
      opening={change.data?.opening}
      run={run}
      onOpenRun={onOpenRun}
      onRan={onRan}
    />
  );
  return (
    <>
      <div className="sched-run-pane-head">
        <div className="sched-run-pane-top">
          <h2 className="sched-inspector-title">{s.title}</h2>
          <button type="button" className="sched-link" onClick={onSchedule}>{t(C.runPane.schedule)}</button>
          {sessionId ? (
            <button type="button" className="sched-link" onClick={() => navigate(`/sessions/${encodeURIComponent(sessionId)}`)}>
              {t(C.runPane.openSession)}
            </button>
          ) : null}
        </div>
        <div className="sched-inspector-meta" data-run-meta="">
          {at ? `${scheduleWhenText(new Date(at), now, timezone, t)}${SCHEDULE_SEPARATOR}` : null}
          <b data-tone={tone}>{state}</b>
          {[s.workspaceName, engine].filter(Boolean).map((part) => `${SCHEDULE_SEPARATOR}${part}`).join('')}
        </div>
        <WorkAccessMenu work={{ ...(s as WorkAccess), kind: 'schedule', id: s.id, title: s.title }} />
      </div>
      {sessionId ? (
        <SessionChat
          sessionId={sessionId}
          placeholder={t(C.changeConversation.placeholder)}
          scheduleRun
          headCard={card}
          opening={opened?.sessionId === sessionId ? opened.message : null}
        />
      ) : change.data ? (
        <ChangeStart
          schedule={s}
          card={card}
          onOpened={(id, message) => {
            setOpened({ sessionId: id, message });
            void qc.invalidateQueries({ queryKey: scheduleChangeQuery(schedule.id).queryKey });
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Before the change conversation exists: the card and what can change, over the session page's whole composer (owner
 * 2026-12-04: the real composer, not a box of its own). Its first message, with the model, mode and files picked, opens
 * the conversation, which the column then draws in place.
 */
function ChangeStart({ schedule, card, onOpened }: {
  schedule: ScheduleListRow | ScheduleView;
  card: JSX.Element;
  onOpened: (sessionId: string, message: ChatOpening) => void;
}): JSX.Element {
  const { t } = useLocale();
  const workspace = useMemo(
    () => ({ id: schedule.workspaceId, name: schedule.workspaceName ?? '', runner: null, online: true }),
    [schedule.workspaceId, schedule.workspaceName],
  );
  const create = useCallback(
    ({ content, ...picks }: { content: string } & Parameters<typeof openScheduleChange>[2]) =>
      openScheduleChange(schedule.id, content, picks),
    [schedule.id],
  );
  return (
    <SessionChatNew
      workspace={workspace}
      placeholder={t(C.changeConversation.placeholder)}
      lead={(
        <div className="sched-not-started-body" data-change-start="">
          {card}
          <p className="sched-not-started-tail">{t(C.changeConversation.tail)}</p>
        </div>
      )}
      create={create}
      onCreated={onOpened}
    />
  );
}

/**
 * The card at the head of a schedule's column (02-not-started ①–④): what comes next, or what it waits for, and the
 * schedule as it is now, with Run now and Pause. What was asked, this month and the history stay behind Schedule ›.
 */
function NotStartedCard({ schedule: row, detail, opening, run, onOpenRun, onRan }: {
  schedule: ScheduleListRow;
  detail: ScheduleDetailResponse | undefined;
  opening: ScheduleChangeOpening | undefined;
  run: ScheduleRunView | null;
  onOpenRun: (runId: string) => void;
  onRan: (runId: string) => void;
}): JSX.Element {
  const { t } = useLocale();
  const mayWork = useMayWork();
  const qc = useQueryClient();
  const timezone = viewerTimezone();
  const now = new Date();
  const s = detail?.schedule ?? row;
  const lastRun = detail?.lastRun ?? row.lastRun ?? null;
  const reading = row.condition ?? null;
  const condition = s.rule.kind === 'WHEN' ? s.rule.condition : null;
  const control = useMutation({
    mutationFn: (door: 'run' | 'pause' | 'resume') =>
      api<{ run?: ScheduleRunView }>(`/schedules/${encodeURIComponent(s.id)}/${door}`, { method: 'POST' }),
    onSuccess: (answer, door) => {
      if (door === 'run' && answer?.run) onRan(answer.run.id);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['schedules'] }),
  });
  const title = run
    ? t(N.skipped, { state: t(C.runStates[run.state]), when: scheduleWhenText(new Date(run.plannedAt), now, timezone, t) })
    : s.state === 'PAUSED' ? t(N.paused)
    : s.state === 'HELD' ? t(N.held, { clause: scheduleHeldClause(s.heldReason, { workspace: s.workspaceName }, t)?.clause ?? t(C.runStates.HELD) })
    : condition ? t(N.waitingFor, { condition: condition.text.charAt(0).toLowerCase() + condition.text.slice(1) })
    : s.nextDueAt ? t(N.next, {
      when: scheduleWhenText(new Date(s.nextDueAt), now, timezone, t).replace(/^\w/, (c) => c.toLowerCase()),
      left: scheduleLeftText(Date.parse(s.nextDueAt) - now.getTime(), t),
    })
    : t(N.noNext);
  const why = run ? scheduleRunLine(run, {}, t) : null;
  const rowReading = !run && reading ? conditionRowReading(reading, now.getTime(), t) : null;
  const end = condition && !run ? scheduleEndText(s, now, timezone, t) : null;
  const lastFacts = lastRun ? runFindingFacts(detail, lastRun) : null;
  const lastView = lastRun ? scheduleRunCircle(lastRun, { newFinding: lastFacts?.newFinding }, t) : null;
  const rows: Array<{ label: string; text: ReactNode; clip?: boolean }> = [
    { label: t(C.changeConversation.does), text: detail?.readBack ?? opening?.does ?? s.intent, clip: true },
    ...(opening && !condition ? [{ label: t(C.changeConversation.when), text: scheduleWhenWords(opening.when, t) }] : []),
    ...(opening ? [{ label: t(C.changeConversation.runsIn), text: scheduleRunsInWords(opening.runsIn, t) }, { label: t(C.changeConversation.may), text: scheduleMayWords(opening.may, t) }] : []),
    ...(s.note ? [{ label: t(N.notes), text: s.note, clip: true }] : []),
    ...(lastRun && lastView && lastRun.id !== run?.id ? [{
      label: t(N.last),
      text: (
        <>
          {scheduleWhenText(new Date(lastRun.startedAt ?? lastRun.plannedAt), now, timezone, t)}
          {SCHEDULE_SEPARATOR}
          <span data-tone={lastView.tag?.tone}>{lastView.tag?.text ?? t(C.runStates[lastRun.state])}</span>
          {lastRun.sessionId ? (
            <>
              {' '}
              <button type="button" className="sched-link" onClick={() => onOpenRun(lastRun.id)}>{t(C.inspector.openRun)}</button>
            </>
          ) : null}
        </>
      ),
    }] : []),
  ];
  const shown = rows.filter((r) => r.text !== '' && r.text !== null && r.text !== undefined);
  const error = scheduleErrorText(control.error);
  return (
    <div className="sched-run-card sched-not-started-card" data-not-started-card="">
      <div className="sched-run-title"><span className="sched-run-dot" data-tone={condition && !run ? 'waiting' : undefined} />{title}</div>
      {why && why !== t(C.runStates[run!.state]) ? <div className="sched-run-body">{why}</div> : null}
      {rowReading || end ? (
        <div className="sched-run-chips">
          {rowReading?.value ? <span className="sched-run-chip">{t(N.reading, { value: rowReading.value })}</span> : null}
          {rowReading ? <span className="sched-run-chip">{t(N.checked, { age: rowReading.age })}</span> : null}
          {end ? <span className="sched-run-chip">{end}</span> : null}
        </div>
      ) : null}
      <dl className="sched-not-started-rows">
        {shown.map((row) => (
          <div key={row.label}><dt>{row.label}</dt><dd className={row.clip ? 'is-clip' : undefined}>{row.text}</dd></div>
        ))}
      </dl>
      <div className="sched-run-doors">
        <Button size="small" variant="primary" className="sched-run-door" disabled={control.isPending} onClick={() => control.mutate('run')}>
          {t(C.actions.runNow)}
        </Button>
        {!mayWork ? null : s.state === 'PAUSED' || s.state === 'HELD' ? (
          <Button size="small" className="sched-run-door" disabled={control.isPending} onClick={() => control.mutate('resume')}>{t(C.actions.resume)}</Button>
        ) : (
          <Button size="small" className="sched-run-door" disabled={control.isPending} onClick={() => control.mutate('pause')}>{t(C.actions.pause)}</Button>
        )}
      </div>
      {error ? <div className="sched-error" role="alert">{error}</div> : null}
    </div>
  );
}

/** A schedule's inspector (board 1/2 ②): read-back, next and last run, its doors, and what it has done. */
function ScheduleInspector({ schedule, ask, onAsked, onOpenRun }: {
  schedule: ScheduleListRow;
  ask: RowAsk | null;
  onAsked: () => void;
  /** The Last line's Open run ›: that run's session in this column (docs/mocks/schedule-run-session ⑤). */
  onOpenRun: (runId: string) => void;
}): JSX.Element {
  const { t } = useLocale();
  const decidedBy = useDecidedBy();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const timezone = viewerTimezone();
  const now = new Date();
  const mayWork = useMayWork();
  const detailQ = useQuery(scheduleDetailQuery(schedule.id));
  const detail = detailQ.data;
  const s = detail?.schedule ?? schedule;
  const lastRun = detail?.lastRun ?? schedule.lastRun;
  const condition = useConditionRead(s);
  const isWhen = s.rule.kind === 'WHEN';
  // The conversation the words were said in, by its title. Its own key: the session detail's read goes through the
  // same door, but this needs the title alone.
  const asked = useQuery({
    queryKey: ['schedules', 'asked-in', s.createdFromSessionId] as const,
    meta: { entities: ['session'], sessionReach: { session: s.createdFromSessionId ?? '' } satisfies SessionReach },
    queryFn: () => api<{ title?: string | null }>(`/sessions/${encodeURIComponent(s.createdFromSessionId!)}`),
    enabled: Boolean(s.createdFromSessionId),
    staleTime: 300_000,
  });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ['schedules'] });
  const control = useMutation({
    mutationFn: (door: 'run' | 'pause' | 'resume' | 'delete') =>
      door === 'delete'
        ? api(`/schedules/${encodeURIComponent(s.id)}`, { method: 'DELETE' })
        : api(`/schedules/${encodeURIComponent(s.id)}/${door}`, { method: 'POST' }),
    onSettled: invalidate,
  });
  const undo = useMutation({ mutationFn: undoScheduleRecord, onSettled: invalidate });
  // Delete asks first. The menu closes on its press; the dialog is drawn here, outside the menu's popover.
  const [confirm, confirmation] = useConfirm();
  const askDelete = () => void confirm({
    title: t(C.deleteConfirm.title, { title: s.title }),
    description: t(C.deleteConfirm.body),
    confirmText: t(C.deleteConfirm.confirm),
    cancelText: t(C.deleteConfirm.cancel),
    danger: true,
    onConfirm: () => control.mutateAsync('delete'),
  });
  // Rename… (§8.4): the title is a field in place while it is being named. This holds the name the field opened with:
  // leaving it as it was saves nothing, even if the schedule was renamed elsewhere meanwhile.
  const [renaming, setRenaming] = useState<string | null>(null);
  const startRename = () => setRenaming(s.title);
  const rename = useMutation({
    mutationFn: (title: string) => renameSchedule(s.id, title),
    onSuccess: (answer) => putRenameAnswer(qc, answer),
    onSettled: invalidate,
  });
  // The ⋯ opens the field once its menu has handed focus back to the button: opened any sooner, that focus return
  // blurs, and so closes, the field.
  const moreButton = useRef<HTMLButtonElement>(null);
  const renameFromMore = () => {
    const button = moreButton.current;
    if (!button) return startRename();
    if (document.activeElement === button) button.blur();
    button.addEventListener('focus', startRename, { once: true });
  };
  // What a row's menu picked, once: the ref holds it against the effect running twice (StrictMode).
  const handled = useRef<RowAsk | null>(null);
  useEffect(() => {
    if (!ask || handled.current === ask) return;
    handled.current = ask;
    if (ask.action === 'rename') startRename();
    else if (ask.action === 'delete') void askDelete();
    else control.mutate(ask.action);
    onAsked();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask]);
  const error = scheduleErrorText(control.error) ?? scheduleErrorText(undo.error) ?? scheduleErrorText(rename.error);

  const lastFacts = lastRun ? runFindingFacts(detail, lastRun) : { newFinding: false, notified: false };
  const meta = [
    scheduleRuleText(s.rule, 'long', t),
    s.timezone,
    s.workspaceName,
    t(C.access[s.accessLevel].label),
  ].filter(Boolean).join(SCHEDULE_SEPARATOR);

  // A firing names the run it started: that run is drawn on the Fired line, not again on a line of its own.
  const events = (condition?.events ?? []).filter((event) => HISTORY_EVENTS.has(event.kind));
  const runOf = (event: ConditionEventView) => (event.runId
    ? (detail?.recentRuns ?? []).find((run) => sameResourceId(run.id, event.runId!)) ?? null
    : null);
  const folded = events.map(runOf).filter((run): run is ScheduleRunView => run !== null);
  const history: HistoryEntry[] = [
    ...(detail?.recentRuns ?? [])
      .filter((run) => !folded.includes(run))
      .map((run) => ({ kind: 'run' as const, at: run.startedAt ?? run.plannedAt, run })),
    ...(detail?.history ?? []).map((record) => ({ kind: 'record' as const, at: record.createdAt, record })),
    ...events.map((event) => ({ kind: 'condition' as const, at: event.at, event, run: runOf(event) })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    // Consecutive missed slots, with nothing else between them, read as one line.
    .reduce<HistoryEntry[]>((out, entry) => {
      const last = out[out.length - 1];
      if (entry.kind === 'run' && entry.run.state === 'MISSED') {
        if (last?.kind === 'missed') last.runs.push(entry.run);
        else if (last?.kind === 'run' && last.run.state === 'MISSED') out[out.length - 1] = { kind: 'missed', at: last.at, runs: [last.run, entry.run] };
        else out.push(entry);
      } else out.push(entry);
      return out;
    }, []);

  // Change… (§8.2): the schedule's change conversation — the open one, or Orbit's opening for a new one.
  const change = () => navigate(scheduleChangePath(s.id));

  const endLine = scheduleEndText(s, now, timezone, t);
  // The end is the agent's to change, like every other part of a schedule: the composer opens with the ask.
  const askChange = (template: typeof C.end.extendAsk | typeof C.end.removeAsk) => navigate(`/workspaces/${encodeURIComponent(s.workspaceId)}/new`, {
    state: { composerText: t(template, { title: s.title }) },
  });

  return (
    <>
      {renaming !== null ? (
        <RenameField
          label={t(C.history.fields.title)}
          title={renaming}
          onDone={(title) => {
            setRenaming(null);
            if (title && title !== renaming.trim()) rename.mutate(title);
          }}
        />
      ) : (
        <h2 className="sched-inspector-title">
          <Tooltip content={t(C.actions.rename)} side="bottom" align="start">
            <button type="button" className="sched-title" onClick={startRename}>
              {s.title}
            </button>
          </Tooltip>
        </h2>
      )}
      <div className="sched-inspector-meta">
        {scheduleRuleRepeats(s.rule) ? <span className="sched-repeat" aria-hidden="true">{REPEAT}</span> : null}
        {meta}
      </div>
      <WorkAccessMenu work={{ ...(s as WorkAccess), kind: 'schedule', id: s.id, title: s.title }} />
      {endLine ? (
        <div className="sched-block" data-inspector-block="end">
          <span className="sched-label">{t(C.end.endLabel)}</span>
          {SCHEDULE_SEPARATOR}
          {endLine}
          {' '}
          <button type="button" className="sched-link" onClick={() => askChange(C.end.extendAsk)}>
            {t(C.end.extend)}
          </button>
          {' '}
          <button type="button" className="sched-link" onClick={() => askChange(C.end.removeAsk)}>
            {t(C.end.remove)}
          </button>
        </div>
      ) : null}
      {isWhen ? <ConditionBlocks schedule={s} condition={condition} now={now} timezone={timezone} /> : null}
      <div className="sched-block" data-inspector-block="next" hidden={isWhen}>
        <div className="sched-label">{t(C.inspector.nextRun)}</div>
        <div className="sched-big">{s.nextDueAt ? scheduleWhenText(new Date(s.nextDueAt), now, timezone, t) : '—'}</div>
        {lastRun ? (
          <div data-inspector-block="last">
            <span className="sched-label">{t(C.inspector.last)}</span>
            {SCHEDULE_SEPARATOR}
            {scheduleWhenText(new Date(lastRun.startedAt ?? lastRun.plannedAt), now, timezone, t)}
            {SCHEDULE_SEPARATOR}
            {scheduleRunLine(lastRun, { notified: lastFacts.notified }, t)}
            {lastRun.sessionId ? (
              <>
                {' '}
                <button type="button" className="sched-link" onClick={() => onOpenRun(lastRun.id)}>{t(C.inspector.openRun)}</button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      {mayWork && <div className="sched-buttons" data-inspector-block="doors">
        <Button size="small" variant="primary" disabled={control.isPending} onClick={() => control.mutate('run')}>
          {t(C.actions.runNow)}
        </Button>
        {s.state === 'PAUSED' || s.state === 'HELD' ? (
          <Button size="small" disabled={control.isPending} onClick={() => control.mutate('resume')}>{t(C.actions.resume)}</Button>
        ) : (
          <Button size="small" disabled={control.isPending} onClick={() => control.mutate('pause')}>{t(C.actions.pause)}</Button>
        )}
        <Button size="small" onClick={change}>{t(C.actions.change)}</Button>
        <Menu
          align="end"
          trigger={<Button ref={moreButton} size="small" className="sched-more" aria-label={t(C.actions.delete)}>{'⋯'}</Button>}
          items={[
            { key: 'rename', label: t(C.actions.rename), onSelect: renameFromMore },
            { type: 'separator', key: 'separator' },
            { key: 'delete', label: t(C.actions.delete), danger: true, onSelect: askDelete },
          ]}
        />
      </div>}
      {confirmation}
      {error ? <div className="sched-error" role="alert">{error}</div> : null}

      <div className="sched-section">{t(C.inspector.whatItDoes)}</div>
      <div className="sched-block" data-inspector-block="does">{detail?.readBack ?? s.intent}</div>

      <div className="sched-section">{t(C.inspector.whatWasAsked)}</div>
      <div className="sched-block" data-inspector-block="asked">
        {s.intent}
        {s.createdFromSessionId ? (
          <div className="sched-label">
            {(() => {
              const sentence = t(C.inspector.yourWordsIn, {
                session: '\u0000',
                date: scheduleDateText(new Date(s.createdAt), timezone, t),
              });
              const [before, after] = sentence.split('\u0000');
              return (
                <>
                  {before}
                  <button
                    type="button"
                    className="sched-link"
                    onClick={() => navigate(`/sessions/${encodeURIComponent(s.createdFromSessionId!)}`)}
                  >
                    {asked.data?.title ?? t(C.inspector.session)}
                  </button>
                  {after}
                </>
              );
            })()}
          </div>
        ) : null}
      </div>

      {s.note ? (
        <>
          <div className="sched-section">{t(C.inspector.notesForNextRun)}</div>
          <div className="sched-block" data-inspector-block="note">
            {s.note}
            {lastRun ? (
              <div className="sched-label">
                {t(C.inspector.leftByRunOf, { date: scheduleDateText(new Date(lastRun.plannedAt), timezone, t) })}
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      <div className="sched-section">{t(C.inspector.thisMonth)}</div>
      <div className="sched-block" data-inspector-block="month">
        <b>{detail ? scheduleUsageText(detail.usage, t) : ''}</b>
        <div className="sched-label">{scheduleAllowedText(s.envelope ?? s, t)}</div>
      </div>

      <div className="sched-section">{t(C.inspector.history)}</div>
      <div className="sched-block sched-history" data-inspector-block="history">
        {history.map((entry) => {
          if (entry.kind === 'missed') {
            return (
              <div key={`missed:${entry.runs[0]!.id}`} className="sched-history-row" data-history="missed">
                <span className="sched-history-when">{scheduleWhenText(new Date(entry.at), now, timezone, t)}</span>
                <span className="sched-history-what" data-tone="failed">{scheduleMissedText(entry.runs, timezone, t)}</span>
              </div>
            );
          }
          if (entry.kind === 'condition') {
            const { event, run } = entry;
            const path = run ? scheduleRunSessionPath(run) : null;
            const ruleCondition = s.rule.kind === 'WHEN' ? s.rule.condition : null;
            return (
              <div key={`condition:${event.kind}:${event.at}`} className="sched-history-row" data-history="condition">
                <span className="sched-history-when">{scheduleWhenText(new Date(entry.at), now, timezone, t)}</span>
                <span className="sched-history-what">
                  {conditionEventText(event, {
                    unit: condition?.unit ?? ruleCondition?.unit ?? null,
                    holdSeconds: condition?.holdSeconds ?? ruleCondition?.holdSeconds ?? 0,
                  }, t)}
                  {run ? (
                    <>
                      {SCHEDULE_SEPARATOR}
                      {path ? (
                        <button type="button" className="sched-link" onClick={() => navigate(path)}>
                          {capitalFirst(scheduleRunOfText(run, timezone, t))}
                        </button>
                      ) : capitalFirst(scheduleRunOfText(run, timezone, t))}
                    </>
                  ) : null}
                </span>
                <span className="sched-who" data-who={run ? 'RUN' : 'CONDITION'}>{run ? t(K.history.run) : t(K.history.condition)}</span>
              </div>
            );
          }
          if (entry.kind === 'run') {
            const { run } = entry;
            const facts = runFindingFacts(detail, run);
            const view = scheduleRunCircle(run, { newFinding: facts.newFinding }, t);
            const late = run.startedAt && Date.parse(run.startedAt) - Date.parse(run.plannedAt) > LATE_MS;
            const failed = run.state === 'FAILED' || run.state === 'MISSED' || run.state === 'HELD';
            const what = failed
              ? scheduleRunLine(run, {}, t)
              : run.state === 'SKIPPED' && run.reasonText
                ? [t(C.runStates.SKIPPED), scheduleReasonWords(run.reasonText, t)].join(SCHEDULE_SEPARATOR)
                : [view.tag?.text ?? t(C.runStates[run.state]), run.key].filter(Boolean).join(' ');
            const path = scheduleRunSessionPath(run);
            return (
              <div key={`run:${run.id}`} className="sched-history-row" data-history="run">
                <span className="sched-history-when">{scheduleWhenText(new Date(entry.at), now, timezone, t)}</span>
                <span className="sched-history-what" data-tone={view.tag?.tone}>
                  {what}
                  {late ? `${SCHEDULE_SEPARATOR}${t(C.inspector.late)}` : ''}
                  {scheduleRefusedText(run, t) ? <span className="sched-card-sub" data-run-refused="">{` ${scheduleRefusedText(run, t)}`}</span> : null}
                  {path ? (
                    <>
                      {SCHEDULE_SEPARATOR}
                      <button type="button" className="sched-link" onClick={() => navigate(path)}>{t(C.inspector.session)}</button>
                    </>
                  ) : null}
                </span>
              </div>
            );
          }
          const { record } = entry;
          const who = scheduleHistoryWho(record, t, decidedBy);
          return (
            <div key={`rev:${record.revision}`} className="sched-history-row" data-history="revision">
              <span className="sched-history-when">{scheduleWhenText(new Date(entry.at), now, timezone, t)}</span>
              <span className="sched-history-what">
                {scheduleRenamedText(record, t) ?? scheduleRecordText(record, {}, t)}
                {record.askedText ? (
                  // Asked in the schedule's change conversation (§8.2): the person's words, and the way back to them.
                  <span className="sched-history-asked">
                    “{record.askedText}”
                    {record.sessionId ? (
                      <>
                        {SCHEDULE_SEPARATOR}
                        <button type="button" className="sched-link" onClick={() => navigate(`/sessions/${encodeURIComponent(record.sessionId!)}`)}>
                          {t(C.changeConversation.conversation)}
                        </button>
                      </>
                    ) : null}
                  </span>
                ) : null}
              </span>
              <span className="sched-who" data-who={who.who}>{who.text}</span>
              {scheduleRecordUndoable(record) ? (
                <button type="button" className="sched-link" disabled={undo.isPending} onClick={() => undo.mutate(record)}>
                  {t(C.actions.undo)}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}
