import {
  ArrowRightOutlined,
  CaretDownOutlined,
  CaretUpOutlined,
  CloseOutlined,
  DeleteOutlined,
  LockOutlined,
  PlayCircleOutlined,
  ProjectOutlined,
  ReloadOutlined,
  SearchOutlined,
  StopOutlined,
  UserOutlined,
} from '@ant-design/icons';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { t as englishT, type createTranslator } from '@orbit/shared';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useMatch, useNavigate, useSearchParams } from 'react-router-dom';
import { api, openTaskListConsole } from '../api';
import { encodeId, routeId } from '../lib/idCodec';
import { TaskDetailPanel } from '../components/TaskDetailPanel';
import { WaitingOnYouTaskBadge } from '../components/OwnerRequestCard';
import { TaskSignInHoldNote } from '../components/TaskSignInHold';
import { TaskAccountHoldLine } from '../components/TaskAccountHold';
import { reportTaskRunConflict } from '../components/TaskRunHandoffNotice';
import { taskRunEntry } from '../lib/taskRunHandoff';
import { TaskStatusPill } from '../components/TaskStatusPill';
import { deleteTask, deleteTasks } from '../lib/taskDeletion';
import { newRunRequestToken, runRequestResend } from '../lib/runRequestToken';
import {
  refreshManyTaskScheduleViews,
  refreshTaskScheduleViews,
  scheduledStart,
  type TaskRefreshTarget,
} from '../lib/taskSchedule';
import {
  canDispatchTask,
  canStartTask,
  DEFAULT_TASK_FILTER,
  initialTaskFilter,
  rememberTaskFilter,
  matchesTaskFilter,
} from '../lib/taskFilters';
import { useMayWork, useTeam } from '../lib/accounts';
import { useListScope } from '../lib/listScope';
import { type WorkAccess } from '../lib/teamAccount';
import { PageAccountChip } from '../components/accounts/AccountMark';
import { ConfirmationWaits } from '../components/accounts/WorkInCharge';
import { InCharge, MineTeam, WorkLine, WorkMark } from '../components/accounts/WorkVisibility';
import { activeTasksQuery, labelSummaryQuery, sessionQuery, taskCountsQuery } from '../lib/queries';
import { listPollMs, streamDown } from '../lib/listBudget';
import type { LabelSummaryRow } from '../lib/taskPages';
import { taskPagePath, type TaskCounts, type TaskPage } from '../lib/taskPages';
import {
  anchorAt,
  dropAnchor,
  EMPTY_SELECTION,
  extendTo,
  selectAll,
  toggleOne,
} from '../lib/taskSelection';
import {
  compareTasksBy,
  DEFAULT_TASK_SORT_DIRECTION,
  DEFAULT_TASK_SORT_FIELD,
  readTaskSort,
  type TaskSortDirection,
  type TaskSortField,
  writeTaskSort,
} from '../lib/taskSorting';
import { useToast } from '../lib/toast';
import { renderSegments, useLocale } from '../lib/locale';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { Combobox } from '../components/ui/Combobox';
import { Dialog } from '../components/ui/Dialog';
import { Input } from '../components/ui/Input';
import { Menu, type MenuItem } from '../components/ui/Menu';
import { MultiSelect } from '../components/ui/MultiSelect';
import { NumberInput } from '../components/ui/NumberInput';
import { Popconfirm } from '../components/ui/Popconfirm';
import { Segmented } from '../components/ui/Segmented';
import { Spinner } from '../components/ui/Spinner';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../components/ui/Tooltip';
import type { SessionReach } from '../lib/sessionReach';
import '../components/ui/Badge.css';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// A checkbox is focusable but is not text entry, and clicking a row's checkbox leaves the
// focus sitting on it — so treating every <input> as "typing" would silence the whole list
// the moment the user checks their first row.
const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'file', 'color',
]);

// The list's keyboard shortcuts are bound on window, so they have to stand down whenever
// the user is actually typing somewhere.
const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return true;
  return target instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(target.type);
};

/**
 * Row geometry, in sync with `.task-row` in index.css.
 *
 * Fixed height is what makes windowing arithmetic rather than measurement: the first visible row
 * is `scrollTop / TASK_ROW_HEIGHT`, with no per-row observation and no layout thrash. If the row
 * height changes in CSS it has to change here too — the alternative is measuring every row, which
 * costs more than the whole optimisation saves.
 */
const TASK_ROW_HEIGHT = 44;

/**
 * Rows rendered beyond each edge of the viewport.
 *
 * Covers the gap between a scroll event and the re-render that answers it, so fast scrolling
 * shows rows rather than blank space. Eight rows is ~350px, which a trackpad flick clears easily
 * — but it only has to survive one frame, not the whole gesture.
 */
const TASK_ROW_OVERSCAN = 8;

// What the header shows before the first page (which carries the scope-wide tallies) arrives.
const EMPTY_TASK_COUNTS: TaskCounts = {
  total: 0,
  open: 0,
  inProgress: 0,
  done: 0,
  failed: 0,
  cancelled: 0,
  running: 0,
  queued: 0,
  runnable: 0,
};

// Collapse a batch's per-task skip reasons into one countable summary
// ("Already running or queued ×2, No assignee ×1") for the result toast.
const tallyReasons = (skipped: { reason: string }[]): string => {
  const counts = new Map<string, number>();
  for (const s of skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  return [...counts].map(([reason, n]) => (n > 1 ? `${reason} ×${n}` : reason)).join(', ');
};

/** The toast calls the two Run actions make — narrow, so a test can hand over three spies. */
type RunToast = Pick<ReturnType<typeof useToast>, 'success' | 'warning' | 'error' | 'sessionNotice'>;

/** What `POST /tasks/batch-execute` answers: a count of what it started, never a list of it. */
interface BatchRunResult {
  dispatched: number;
  failed: unknown[];
  skipped: { reason: string }[];
}

/** A single row's Run: the row itself, plus the name of the press that submitted it. */
export interface RunRowVars extends TaskRefreshTarget {
  /** Drawn at the click — see `newRunRequestToken`. Carried as a variable so every resend below
   *  this point is the same request, and every new click is a different one. */
  triggerId: string;
}

/** The bulk Run's variables: the rows themselves, not just their ids, and the press's own name. */
interface BatchRunVars {
  tasks: readonly TaskRefreshTarget[];
  maxConcurrent: number;
  /** As on `RunRowVars`: one press, one name, drawn where the press happens. */
  triggerId: string;
}

/**
 * A single row's Run/Retry, as options a `useMutation` — or a test's `MutationObserver` — can be
 * handed directly. Same request the detail panel's Run now sends; the backend validates assignee
 * and runner and dedups an in-flight run, so a stray double-click cannot double-trigger.
 *
 * Takes the ROW, not just its id, because an accepted run CONSUMES that task's one-shot `runAt`
 * and starts a session — so a Project page cached in another tab goes on advertising a start that
 * has already been spent, and a status that has already moved, unless this says which project to
 * refresh. The row is carried through the mutation's own variables rather than read back out of
 * the component's selection state, which a poll can have changed by the time the server answers.
 *
 * Built as a function rather than written inline for the same reason `runNowMutationOptions` is:
 * everything here happens after the server answers, behind a button no static render can press.
 */
export function runRowMutationOptions(qc: QueryClient, message: RunToast, t: TranslateFn = englishT) {
  return {
    // A press whose ANSWER was lost is resent under the same name — see `runRequestResend`. Safe
    // here and nowhere else, because this request carries one.
    ...runRequestResend,
    mutationFn: ({ id, triggerId }: RunRowVars) =>
      api(`/tasks/${id}/execute`, { method: 'POST', body: { triggerId } }),
    onSuccess: (_res: unknown, { id, projectId }: RunRowVars) => {
      message.success(t('projects.listRunStarted'));
      // Returned, never fired and forgotten: the mutation stays pending until those views have
      // actually refetched, rather than re-enabling the button over the row it just spent.
      return refreshTaskScheduleViews(qc, id, projectId);
    },
    // A press over a stale row — this copy still says FAILED, the platform re-dispatched the task
    // seconds ago — is the one the reported failure came through. The refusal names the run that
    // has it, so the answer is where to go rather than a sentence about execution claims.
    onError: (e: Error) => reportTaskRunConflict(message, e, t),
  };
}

/**
 * The bulk Run behind the "Run tasks" modal, on the same terms — `dismiss` closes that modal and
 * drops the selection. It runs on every ANSWER the server gives, including one that dispatched
 * nothing: the request was read, and each row it refused comes back with a reason the toast
 * reports. A REJECTED request is the other case, and leaves both alone — the modal stays open
 * over the selection that produced it, which is what lets the reader read the error and retry.
 *
 * The endpoint takes ids and nothing else, so the project each row belongs to stays on this side
 * of the wire: it is local knowledge about what the run makes stale, not an argument the server
 * has any use for.
 *
 * What comes back is a TALLY — dispatched, failed, skipped — and never the ids that actually
 * started, so the whole submitted set is refreshed. That refetches a few rows the server skipped,
 * which costs a request; the alternative, guessing which rows ran, leaves a consumed schedule and
 * a stale status on screen when the guess is wrong. Every submitted task's own detail is refreshed;
 * only what those rows SHARE collapses — one `['tasks']` for the batch, and each project once
 * however many of its rows were in it. See `refreshManyTaskScheduleViews`.
 *
 * A batch that dispatched NOTHING refreshes nothing: no `runAt` was spent and no task started, so
 * every refetch it could trigger would redraw precisely what is already on screen.
 */
export function batchRunMutationOptions(
  qc: QueryClient,
  message: RunToast,
  dismiss: () => void,
  t: TranslateFn = englishT,
) {
  return {
    // As on the single door: one press, one name, resent only when no answer came back.
    ...runRequestResend,
    mutationFn: ({ tasks, maxConcurrent, triggerId }: BatchRunVars) =>
      api<BatchRunResult>('/tasks/batch-execute', {
        method: 'POST',
        body: { taskIds: tasks.map((task) => task.id), maxConcurrent, triggerId },
      }),
    onSuccess: (res: BatchRunResult, { tasks }: BatchRunVars) => {
      dismiss();
      const parts = [t('projects.listTriggered', { count: String(res.dispatched) })];
      if (res.failed.length) parts.push(t('projects.listTriggerFailed', { count: String(res.failed.length) }));
      // A bare skip count leaves the user with no idea why nothing ran — the endpoint
      // reports a reason per task, so surface them tallied instead of dropping them.
      if (res.skipped.length) parts.push(t('projects.listTriggerSkipped', { count: String(res.skipped.length), reasons: tallyReasons(res.skipped) }));
      message[res.dispatched ? 'success' : 'warning'](parts.join(', '));
      if (!res.dispatched) return undefined;
      return refreshManyTaskScheduleViews(qc, tasks);
    },
    onError: (e: Error) => message.error(t('projects.listStartFailed'), e.message),
  };
}

// The task-list view: the task table (all tasks, or a single user list) plus its detail
// panel and batch-action modals. The task-list routes ("/tasks", "/lists/:key")
// render it, so all of its state is scoped to this component.

/**
 * Per-label progress: one row per batch, newest work included, all of it from a single
 * aggregate request.
 *
 * A table rather than a chart because 110 labels is far past the ~7 classes any colour scheme can
 * keep apart — past that the honest form is rows you can read and sort. Each row's meter is the
 * same one the page header already draws, so a batch and the whole scope are read the same way.
 */
function BatchesTable({
  rows,
  truncated,
  labelTotal,
  loading,
  onPick,
}: {
  rows: LabelSummaryRow[];
  truncated: boolean;
  labelTotal: number;
  loading: boolean;
  onPick: (label: string) => void;
}) {
  const { t } = useLocale();
  // Label order, not size order: these read as a progress table, and one whose rows reorder as
  // the work moves is one nobody can follow across two refreshes. For `CC-MAIN-yyyy-ww` it is
  // also chronological for free.
  const [sort, setSort] = useState<'label' | 'done' | 'remaining'>('label');
  const sorted = useMemo(() => {
    const copy = [...rows];
    if (sort === 'done') copy.sort((a, b) => b.done / b.total - a.done / a.total || a.label.localeCompare(b.label));
    else if (sort === 'remaining') copy.sort((a, b) => (b.total - b.done) - (a.total - a.done) || a.label.localeCompare(b.label));
    else copy.sort((a, b) => a.label.localeCompare(b.label));
    return copy;
  }, [rows, sort]);

  if (loading) {
    return (
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spinner aria-busy="true" />
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div style={{ padding: '24px 16px', color: 'var(--text-3)', fontSize: 13 }}>
        {t('projects.listNoLabels')}
      </div>
    );
  }

  const head = (key: typeof sort, text: string, className: string) => (
    <div
      className={`col-head ${className}${sort === key ? ' sorted' : ''}`}
      onClick={() => setSort(key)}
      role="button"
    >
      {text}
      {sort === key && <span className="batch-sort-caret">↓</span>}
    </div>
  );

  return (
    <div className="orbit-batchlist">
      <div className="col-head-row">
        {head('label', t('projects.listLabelColumn'), 'batch-name')}
        <div className="col-head batch-meter">{t('projects.listProgress')}</div>
        {head('done', t('common.statusDone'), 'batch-num')}
        <div className="col-head batch-num">{t('settings.deepseekTotal')}</div>
        {head('remaining', t('projects.taskCommitsLeft'), 'batch-num')}
      </div>
      {sorted.map((row) => {
        const donePct = (row.done / row.total) * 100;
        const runPct = (row.inProgress / row.total) * 100;
        return (
          <Tooltip key={row.label} content={t('projects.listLabelHint', { count: row.total.toLocaleString(), label: row.label })} align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
            <div
              className="batch-row clickable"
              onClick={() => onPick(row.label)}
            >
              <div className="batch-name">{row.label}</div>
              <div className="batch-meter">
                <div className="task-progress-track">
                  {/* A zero-width segment renders nothing at all — no sliver, and no gap either. */}
                  {donePct > 0 && (
                    <span className="task-progress-seg done" style={{ width: `${donePct}%` }} />
                  )}
                  {runPct > 0 && (
                    <span
                      className="task-progress-seg ongoing"
                      style={{ width: `${runPct}%`, marginLeft: donePct > 0 ? 2 : 0 }}
                    />
                  )}
                </div>
              </div>
              <div className="batch-num strong">{row.done.toLocaleString()}</div>
              <div className="batch-num">{row.total.toLocaleString()}</div>
              <div className="batch-num muted">{(row.total - row.done).toLocaleString()}</div>
            </div>
          </Tooltip>
        );
      })}
      {truncated && (
        <div className="batch-truncated">
          {t('projects.listLabelsTruncated', { shown: rows.length.toLocaleString(), total: labelTotal.toLocaleString() })}
        </div>
      )}
    </div>
  );
}

/** One row of `GET /task-lists`, as the Tasks page's title reads it. */
export interface TaskListRow {
  id: string;
  title: string;
  _count?: { tasks: number };
  /** Tasks of the list executing right now; above zero the list's dot breathes blue. */
  runningTasks?: number;
  /** Every task DONE; the dot turns green once nothing is running either. */
  completed?: boolean;
  /** How many of its tasks are filed under no project. A list with tasks and none of them outside a
   *  project is that project's list: it is reached from the project's page, not offered here. */
  tasksOutsideProjects?: number;
}

/** A list whose every task belongs to a project — reached from that project's page, not from Tasks. */
export function isProjectOnlyList(list: { _count?: { tasks: number }; tasksOutsideProjects?: number }): boolean {
  // An older server that does not report the split lists everything, as it always did.
  if (list.tasksOutsideProjects === undefined) return false;
  return (list._count?.tasks ?? 0) > 0 && list.tasksOutsideProjects === 0;
}

/**
 * What the Tasks page's title offers: all tasks, the tasks in no list, then the lists — the groups
 * the sidebar held before its foot became the open projects, with the same dots and counts, the way
 * the iPhone's Tasks page offers them under `List:`. Each key is the address it opens, the one on
 * screen is marked selected, and picking one hands its address to `onPick`.
 *
 * `unlisted` is undefined until counted; No list is offered meanwhile, and left out only once the
 * count says there is nothing in it (unless it is the page on screen).
 */
export function taskScopeMenuItems(
  lists: readonly TaskListRow[],
  unlisted: number | undefined,
  current: string,
  onPick?: (path: string) => void,
  t: TranslateFn = englishT,
): MenuItem[] {
  const row = (title: string, count?: number, dot?: string) => (
    <span className="tasks-scope-row">
      {dot !== undefined && <span className={`tp-list-dot ${dot}`} />}
      <span className="tasks-scope-title">{title}</span>
      {count !== undefined && <span className="tasks-scope-count">{count}</span>}
    </span>
  );
  const scope = (key: string, title: string, count?: number, dot?: string): MenuItem => ({
    key,
    label: row(title, count, dot),
    textValue: title,
    selected: key === current,
    onSelect: onPick && (() => onPick(key)),
  });
  const listItem = (list: TaskListRow) => {
    const running = (list.runningTasks ?? 0) > 0;
    return scope(`/lists/${encodeId(list.id)}`, list.title, list._count?.tasks, running ? 'running' : list.completed ? 'done' : '');
  };
  // The tasks outside projects, like the page itself: a project's list is on the project's page.
  const own = lists.filter((list) => !isProjectOnlyList(list));
  // A list lands in Completed only once every task is DONE and nothing is still running.
  const finished = (list: TaskListRow) => !!list.completed && (list.runningTasks ?? 0) === 0;
  const active = own.filter((list) => !finished(list));
  const done = own.filter(finished);
  const showUnlisted = unlisted === undefined || unlisted > 0 || current === '/lists/none';
  return [
    scope('/tasks', t('projects.listAllTasks')),
    ...(showUnlisted ? [scope('/lists/none', t('projects.taskNoList'), unlisted)] : []),
    ...(active.length || done.length ? [{ type: 'separator' as const, key: 'rule' }] : []),
    ...(active.length
      ? [{ type: 'group' as const, key: 'lists', label: t('projects.listGroupLists', { count: String(active.length) }), children: active.map(listItem) }]
      : []),
    ...(done.length
      ? [{ type: 'group' as const, key: 'completed', label: t('projects.listGroupCompleted', { count: String(done.length) }), children: done.map(listItem) }]
      : []),
  ];
}

export function TaskListView() {
  const { t, segments, resolved } = useLocale();
  const loc = useLocation();
  const navigate = useNavigate();
  const message = useToast();
  const qc = useQueryClient();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  // Multi-select for batch actions, keyed by task id, scoped to the visible rows. Carries
  // the anchor a Shift range is drawn from; see lib/taskSelection for the range semantics.
  const [selection, setSelection] = useState(EMPTY_SELECTION);
  const selectedIds = selection.ids;
  const [batchOpen, setBatchOpen] = useState(false);
  const [concurrency, setConcurrency] = useState(3);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignWorkspaceId, setAssignWorkspaceId] = useState<string | null>(null);
  // Filter and sort live in the URL (?filter=…&sort=…&dir=…) so they survive a page
  // refresh and are shareable. A param is dropped when it equals its default, keeping
  // the URL clean for the initial view.
  const [searchParams, setSearchParams] = useSearchParams();
  // N12 shipped notification links on the task route. Request identity already pins the exact
  // evidence revision, so turn that legacy-compatible landing directly into the review surface.
  const setParam = (key: string, value: string, def: string) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === def) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  // The URL still owns the filter — it is what makes a view shareable — but with nothing in it
  // the last tab the user picked is what they get, not a fixed default.
  const filter = initialTaskFilter(searchParams.get('filter'));
  const setFilter = (v: string) => {
    rememberTaskFilter(v);
    // Compared against the static default, never against what was just stored: the stored value
    // is `v` by this point, so that comparison is always true and would strip `filter` from
    // every URL — leaving a shared link to resolve against whatever tab the *recipient* last
    // used. Any non-default tab stays spelled out in the URL and travels with it.
    setParam('filter', v, DEFAULT_TASK_FILTER);
  };
  // Which of the page's two views is showing. Tasks is the rows; Batches is the same scope
  // grouped by label. In the URL like every other bit of view state, so a batch table is
  // shareable and survives a refresh.
  const view = searchParams.get('view') === 'batches' ? 'batches' : 'tasks';
  const setView = (v: string) => setParam('view', v, 'tasks');
  // Labels are a scope, not a text match: they narrow the rows, the header bar and the tab
  // badges alike, because the server applies them before it counts. Comma-joined in the URL for
  // readability; sent as repeated params so a label containing a comma still round-trips.
  const labels = useMemo(() => {
    const raw = searchParams.get('labels') ?? '';
    return raw.split(',').map((l) => l.trim()).filter(Boolean);
  }, [searchParams]);
  const setLabels = (next: string[]) => setParam('labels', next.join(','), '');
  // Free-text filter over the visible rows' titles; lives in the URL (?q=…) like the rest
  // of the view state so it survives a refresh and is shareable.
  const query = searchParams.get('q') ?? '';
  const setQuery = (v: string) => setParam('q', v, '');
  // Client-side sort over the visible rows; status ascending is the default so live Running
  // tasks stay at the top. Column headers drive it: click cycles asc → desc → cleared (back
  // to the default status order). Field + direction are written in
  // one update so the two URL params never clobber each other.
  const { field: sortField, direction: sortDir } = readTaskSort(searchParams);
  const setSort = (field: TaskSortField, dir: TaskSortDirection) =>
    setSearchParams(
      (prev) => writeTaskSort(prev, field, dir),
      { replace: true },
    );
  const cycleSort = (field: TaskSortField) => {
    if (sortField !== field) setSort(field, 'asc');
    else if (sortDir === 'asc') setSort(field, 'desc');
    else setSort(DEFAULT_TASK_SORT_FIELD, DEFAULT_TASK_SORT_DIRECTION);
  };

  // /lists/<base62> renders a single user list instead of all tasks. routeId normalizes the
  // param to the public id the rest of the app holds; the server takes either spelling.
  // "/lists/none" is the virtual "未分组" view — tasks with no list. It isn't a real
  // list id, so skip decoding and scope the query with the server's own `none` sentinel.
  //
  // A task's own address carries the list it was opened from in `?list=<key>`, and that param
  // scopes the page exactly as the path does: the panel is what opened, so the list it opened
  // over is still the background behind it rather than a jump to every task.
  const listMatch = useMatch('/lists/:key');
  const listKey = listMatch?.params.key ?? searchParams.get('list');
  const isUnlisted = listKey === 'none';
  const listId = listKey && !isUnlisted ? routeId(listKey) : null;
  const isListView = !!listId;
  const scopeListId = isUnlisted ? 'none' : (listId ?? undefined);
  // `?createdIn=<session>`: only the tasks one conversation created — where "View all in Tasks ›"
  // under a session's "Tasks created here" row lands. A scope like the list's, so the server narrows
  // the rows and the tallies alike; the chip in the toolbar names it and takes it off.
  const createdIn = routeId(searchParams.get('createdIn')) ?? undefined;
  // The browsing views — every task, and the tasks in no list — are the owner's own work: the tasks
  // filed under no project. A project's tasks are on that project's page, where the project decides
  // whether they run. A list the reader opened, or one conversation's tasks, is a scope somebody
  // picked, so it shows its members whoever filed them.
  const scopeProjectId = isListView || createdIn ? undefined : 'none';
  const createdInSession = useQuery(sessionQuery(createdIn));
  const createdInTitle = createdInSession.data?.title?.trim() || t('projects.listThisSession');
  // In a team: the reader's own tasks, or what its members shared.
  const team = useTeam();
  const mayWork = useMayWork();
  const [whose, setWhose] = useListScope('tasks');

  // Every view — all tasks, one user list, the unlisted bucket — pages through the same cursor
  // endpoint, which executes the status/title/list filters server-side, so even an owner with
  // tens of thousands of tasks downloads at most 200 rows per request. A single list used to be
  // fetched whole instead (GET /task-lists/:id embeds its tasks), which meant opening a 19k-task
  // list blocked the first paint on ~13MB of rows and then rendered every one of them. Poll only
  // the pages the user has actually loaded.
  const tasks = useInfiniteQuery({
    // `labels` only enters the key when there are any: react-query hashes the key with
    // JSON.stringify, which drops undefined-valued properties, so the unfiltered view keeps the
    // exact key it had before labels existed. Anything holding that key — a seeded cache, a
    // targeted invalidation — keeps matching it.
    queryKey: [
      'tasks',
      'page',
      {
        filter,
        query,
        listId: scopeListId ?? null,
        ...(scopeProjectId ? { projectId: scopeProjectId } : {}),
        labels: labels.length ? labels : undefined,
        creatorSessionId: createdIn,
        ...(whose === 'team' ? { scope: whose } : {}),
      },
    ],
    // A row's pill is `running` / `queued` from the session carrying the task, and page one's
    // `counts` counts those same session-derived states — neither moves when only the task row is
    // written, and both move on every run that starts or ends: a task run's events read it, no other session's
    // (lib/sessionReach).
    meta: { entities: ['task', 'session'], sessionReach: { taskRuns: scopeProjectId ?? null } satisfies SessionReach },
    queryFn: ({ pageParam }) =>
      api<TaskPage>(
        taskPagePath({
          cursor: pageParam,
          limit: 200,
          status: filter,
          listId: scopeListId,
          projectId: scopeProjectId,
          labels,
          q: query,
          creatorSessionId: createdIn,
          // Never the scope-wide block: that is its own request now, keyed by scope, so a tab
          // change is a cache hit rather than four aggregates over the whole task table. Page 1
          // still asks for `total`, which is the filtered count and does move with the tab and
          // the search box; later pages need neither.
          counts: pageParam ? 'none' : 'total',
          scope: whose,
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    // Polling refetches *every* page that has been loaded, so its cost grows with how far the
    // reader has scrolled — and with the window in place they can now scroll to 137 pages, which
    // would be 137 requests and ~31MB every interval. Past a handful of pages the list stops
    // polling itself: by then it is being read as history, and the part that has to stay live is
    // the pinned strip above it, which is bounded and refetches on its own. `task.*` events re-read
    // both (useControlPlane), so the poll is the list budget's safety read while the stream is live,
    // and its shared backoff while it is down, never faster than the cadence here (listBudget).
    refetchInterval: (q) => {
      const pages = q.state.data?.pages ?? [];
      if (pages.length > 5) return false;
      return listPollMs(
        !streamDown(),
        q,
        pages.some((page) => page.items.some((row: any) => row.running || row.queued)) ? 5_000 : 15_000,
      );
    },
  });
  const taskData = useMemo(
    () => (tasks.data?.pages ?? []).flatMap((page) => page.items),
    [tasks.data],
  );
  // The tallies have their own request, keyed by the scope they describe rather than by the tab.
  // They survive a tab change because nothing about them changed — no carrying, no cache trick,
  // just a query whose key says what it depends on.
  const taskCounts = useQuery(taskCountsQuery(scopeListId, labels, createdIn, scopeProjectId));
  const taskPageCounts = taskCounts.data;
  // Mine's own number is in the tallies above, which count nothing else; the team's is asked for beside them.
  const sharedCount = useQuery({
    queryKey: ['tasks', 'shared-count', scopeListId ?? null, scopeProjectId ?? null, labels, createdIn ?? null],
    meta: { entities: ['task'] },
    queryFn: () => api<TaskPage>(taskPagePath({
      limit: 1, listId: scopeListId, projectId: scopeProjectId, labels, creatorSessionId: createdIn, counts: 'total', scope: 'team',
    })),
    enabled: !!team,
  });
  const workspaces = useQuery({
    queryKey: ['workspaces'],
    meta: { entities: ['workspace', 'checkout'] },
    queryFn: () => api<any[]>('/workspaces'),
  });
  // Feeds both the Batches table and the picker's options, so opening the picker costs no
  // request of its own and its entries can show what they would narrow to.
  // The work that is happening, fetched outside the paged list because it can never be in it:
  // tasks run oldest-first while the list is served newest-first, so the active ones sit at the
  // far end of the pagination — 550 pages down on this deployment. Only on the unfiltered tab;
  // Running and Failed already answer for themselves, and pinning a row above the tab that
  // exists to show it is just showing it twice. Nor in one session's scope: `/tasks/active` cannot
  // be narrowed to it, so it would pin other conversations' work over this one's — and the tasks a
  // session created are few enough to all be on the first page anyway.
  // Nor under a label filter, for the same reason: the strip is not narrowed by label, so it would
  // pin every live task in scope over a page that shows one batch.
  const pinStrip = view === 'tasks' && filter === 'ALL' && !createdIn && labels.length === 0;
  const activeTasks = useQuery({
    ...activeTasksQuery(scopeListId, scopeProjectId, whose),
    enabled: pinStrip,
  });
  // Ranked by live state here, which is the one place that ranking is honest: the strip is the
  // complete set in scope (capped at 50 and reporting when it capped), not a page of it, so
  // "running first" is a statement about all of it rather than about what happened to load.
  const activeRows = useMemo(() => {
    // Checked here as well as in `enabled`: a disabled query still hands back what it cached.
    if (!pinStrip) return [];
    const items = activeTasks.data?.items ?? [];
    return [...items].sort((a: any, b: any) => compareTasksBy(a, b, 'status'));
  }, [activeTasks.data, pinStrip]);
  const labelSummary = useQuery(labelSummaryQuery(scopeListId, scopeProjectId, whose));
  const labelRows = labelSummary.data?.items ?? [];
  const hasLabels = labelRows.length > 0 || labels.length > 0;

  // The open list's own row, for the page title. Read off the lists index the title's menu offers
  // the lists from — one read for both — rather than the list detail, whose whole payload is the
  // tasks this view now pages through.
  const taskLists = useQuery({
    queryKey: ['task-lists'],
    meta: { entities: ['task'] },
    queryFn: () => api<TaskListRow[]>('/task-lists'),
  });
  // The title is also where every other scope is picked (`taskScopeMenuItems`). The tasks in no
  // list are counted only once that menu is open: nothing else on the page reads the number, and a
  // page scoped to one conversation asks for nothing outside that scope.
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const unlistedCount = useQuery({
    queryKey: ['tasks', 'unlisted-count'],
    meta: { entities: ['task'] },
    // Over the tasks outside projects, the scope the No list page lists.
    queryFn: () => api<TaskPage>(taskPagePath({ limit: 1, listId: 'none', projectId: 'none' })),
    enabled: scopeMenuOpen,
  });
  const scopePath = isListView ? `/lists/${listId}` : isUnlisted ? '/lists/none' : '/tasks';
  const listRow = (taskLists.data ?? []).find((l) => l.id === listId);
  // An index with no such row means the list is gone — but only once it has been refetched for
  // *this* page view. A copy cached on an earlier visit can be stale, and calling a list that was
  // created a second ago (over MCP, say, and deep-linked straight into) missing would be wrong.
  const listMissing = isListView && taskLists.isFetchedAfterMount && !listRow;
  // A /tasks/:id deep link (e.g. a session header's "回到任务") opens that task's detail
  // panel; routeId normalizes it to the public id TaskDetailPanel fetches by.
  const taskMatch = useMatch('/tasks/:id');
  const deepTaskId = taskMatch ? routeId(taskMatch.params.id) : null;
  // Switching lists/sections closes any open panel; a deep link opens its task instead.
  useEffect(() => setSelectedTaskId(deepTaskId), [listId, loc.pathname, deepTaskId]);
  // Opening a task writes its own address, which is the whole point: a task URL can be copied,
  // bookmarked and pasted into a chat, and it reopens over the same background. `replace` and
  // never `push` — the list and the panel above it are one place, and arrowing down a long list
  // would otherwise leave one history entry per row for Back to walk through. A session scope
  // rides along in `?createdIn=` as the list does in `?list=`, so a task opened over one
  // conversation's tasks still has those behind it.
  const openTask = useCallback(
    (id: string) => {
      // One spelling everywhere — the row's id, the address and the panel all hold the base62
      // public id — so the effect above cannot flip the panel between two spellings of one task.
      const publicId = encodeId(id);
      setSelectedTaskId(publicId);
      const scope = new URLSearchParams();
      if (listKey) scope.set('list', listKey);
      if (createdIn) scope.set('createdIn', createdIn);
      const search = scope.toString();
      navigate(`/tasks/${publicId}${search ? `?${search}` : ''}`, { replace: true });
    },
    [listKey, createdIn, navigate],
  );
  // Closing puts the address back where it was before the panel opened — the list it came from,
  // or every task when there was none. Same replace, so Back still leaves the page rather than
  // undoing one panel per press.
  const closeTask = useCallback(() => {
    setSelectedTaskId(null);
    const scope = createdIn ? `?${new URLSearchParams({ createdIn })}` : '';
    navigate(`${listKey ? `/lists/${listKey}` : '/tasks'}${scope}`, { replace: true });
  }, [listKey, createdIn, navigate]);
  // The selection is scoped to what's currently visible; reset it whenever that set
  // changes (different list/section, or a different status filter) to avoid running
  // tasks the user can no longer see. Deliberately not keyed on the pathname: the panel opening
  // does not change which rows are behind it, and neither a click nor an arrow key — which
  // re-anchors the selection as it moves — may drop a multi-selection the user just built.
  useEffect(() => setSelection(EMPTY_SELECTION), [scopeListId, filter, createdIn, whose]);
  // Re-sorting or re-searching keeps the selection — the rows are still there — but voids
  // the anchor: a range is defined by two rows' positions, which just moved under it.
  useEffect(() => setSelection(dropAnchor), [sortField, sortDir, query]);
  const pageTitle = isListView ? (listRow?.title ?? '') : isUnlisted ? t('projects.taskNoList') : t('projects.listAllTasks');

  // ── The list's console ────────────────────────────────────────────────────────────────────
  //
  // One durable conversation per list, resolved or created server-side: going back to a list
  // goes back to the same conversation, with the reasoning behind every earlier policy change
  // still in it. Only offered on an actual list — "Active" and "No list" are views over tasks,
  // not campaigns with a policy to steer.
  const [openingConsole, setOpeningConsole] = useState(false);
  const openConsole = async () => {
    if (!listId || openingConsole) return;
    setOpeningConsole(true);
    try {
      const { sessionId } = await openTaskListConsole(listId);
      navigate(`/sessions/${encodeId(sessionId)}`);
    } catch (e) {
      // The common cause is a list with no foreman and no workspace to fall back on, which the
      // server explains; surfacing its message beats a generic failure the user cannot act on.
      message.error(t('projects.listConsoleFailed'), e instanceof Error ? e.message : undefined);
      setOpeningConsole(false);
    }
  };

  const invalidate = () => qc.invalidateQueries({ queryKey: ['tasks'] });
  // A deletion changes every task collection: the paged views (all, unlisted, one list) and
  // the sidebar's per-list counts.
  const invalidateAfterDelete = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['tasks'] }),
      // Deleting a prerequisite removes dependency edges from other task details.
      qc.invalidateQueries({ queryKey: ['task'] }),
      qc.invalidateQueries({ queryKey: ['task-lists'] }),
    ]);

  const remove = useMutation({
    mutationFn: deleteTask,
    onSuccess: async (_res, id) => {
      // A row can be both checked and open in the detail panel. Do not leave either bit of
      // local UI state pointing at an entity which no longer exists.
      setSelection((prev) => {
        if (!prev.ids.has(id)) return prev;
        const ids = new Set(prev.ids);
        ids.delete(id);
        // The deleted row may have been the anchor; a range measured from it is meaningless.
        return { ids, anchor: null, base: null };
      });
      setSelectedTaskId((current) => (current === id ? null : current));
      // The panel owns the address now, so deleting the task it is showing closes it the way the
      // close button does — back to the list, not a task URL for something that no longer exists.
      if (selectedTaskId === id) closeTask();
      qc.removeQueries({ queryKey: ['task', id], exact: true });
      message.success(t('projects.listTaskDeleted'));
      await invalidateAfterDelete();
    },
    onError: (e: Error) => message.error(t('projects.listTaskDeleteFailed'), e.message),
  });
  // Single-task run/retry from the row's hover actions, and the bulk Run behind the modal. Both
  // are built above, where what they refresh can be asserted against a seeded cache.
  const runOne = useMutation(runRowMutationOptions(qc, message, t));
  const batchRun = useMutation(
    batchRunMutationOptions(qc, message, () => {
      setBatchOpen(false);
      setSelection(EMPTY_SELECTION);
    }, t),
  );
  const batchStop = useMutation({
    mutationFn: (body: { taskIds: string[] }) =>
      api<{ stopped: number; failed: unknown[]; tasks: number }>('/tasks/batch-stop', {
        method: 'POST',
        body,
      }),
    onSuccess: (res) => {
      setSelection(EMPTY_SELECTION);
      message[res.stopped ? 'success' : 'info'](
        res.stopped ? t('projects.listStoppedRuns', { count: String(res.stopped) }) : t('projects.listNothingToStop'),
      );
      invalidate();
    },
    onError: (e: Error) => message.error(t('projects.listStopFailed'), e.message),
  });
  const batchAssign = useMutation({
    mutationFn: (body: { taskIds: string[]; assigneeId: string | null }) =>
      api<{ updated: number }>('/tasks/batch-assign', { method: 'POST', body }),
    onSuccess: (res) => {
      setAssignOpen(false);
      setSelection(EMPTY_SELECTION);
      message.success(t('projects.listAssigneeSet', { count: String(res.updated) }));
      invalidate();
    },
    onError: (e: Error) => message.error(t('projects.listAssigneeFailed'), e.message),
  });
  const batchDelete = useMutation({
    mutationFn: deleteTasks,
    onSuccess: async (res, ids) => {
      const deletedIds = new Set(ids);
      setSelection(EMPTY_SELECTION);
      setSelectedTaskId((current) => (current && deletedIds.has(current) ? null : current));
      // …and the address the panel owns goes back to the list with it.
      if (selectedTaskId && deletedIds.has(selectedTaskId)) closeTask();
      for (const id of ids) qc.removeQueries({ queryKey: ['task', id], exact: true });
      message.success(t('projects.listDeleted', { count: res.deleted }));
      await invalidateAfterDelete();
    },
    // Keep the selection intact on failure so the user can inspect the error and retry.
    onError: (e: Error) => message.error(t('projects.listDeleteFailed'), e.message),
  });

  // The rows currently shown, ordered by the selected sort field/direction. The server has
  // already narrowed the scope and the status filter; re-applying the filter here keeps a row
  // whose status changed under a poll from lingering in a tab it no longer belongs to.
  const visibleRows = useMemo(
    () => taskData.filter((row: any) => matchesTaskFilter(row, filter)),
    [taskData, filter],
  );
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const searched = q
      ? visibleRows.filter((r: any) => (r.title ?? '').toLowerCase().includes(q))
      : visibleRows;
    // Anything pinned above is removed here. On this deployment the two sets never overlap —
    // the active tasks sit 550 pages down — but that is a property of the data, not a guarantee,
    // and the same row twice reads as two tasks.
    const pinned = new Set(activeRows.map((r: any) => r.id));
    const filtered = pinned.size ? searched.filter((r: any) => !pinned.has(r.id)) : searched;
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a: any, b: any) => dir * compareTasksBy(a, b, sortField));
  }, [visibleRows, query, sortField, sortDir, activeRows]);

  // Pull the next page when the end of the list comes into view, so a long list is read by
  // scrolling rather than by finding a button 200 rows down and clicking it 137 times.
  //
  // Rooted on .tasks-body because that is the element that scrolls — the viewport never moves,
  // so a document-rooted observer would never fire. The margin starts the fetch before the
  // sentinel is actually on screen, which is what makes continuous scrolling feel continuous
  // instead of stopping at every page boundary.
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || !tasks.hasNextPage || tasks.isFetchingNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void tasks.fetchNextPage();
      },
      { root: sentinel.closest('.tasks-body'), rootMargin: '600px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
    // Re-armed after each page: the effect tears the observer down while a fetch is in flight
    // and sets it up again once the new rows have landed, so one page is requested at a time
    // even though the sentinel stays in view throughout.
  }, [tasks.hasNextPage, tasks.isFetchingNextPage, tasks.fetchNextPage, filter, query, view]);

  // The progress bar and the tab badges describe the whole scope, not the pages loaded so far,
  // so they can only come from the server. Page 1 always carries them (`counts=none` is sent
  // from page 2 on); until it lands — or if it fails — there is nothing to report.
  const counts = taskPageCounts ?? EMPTY_TASK_COUNTS;

  // When every visible task shares one assignee, the column is pure repetition: drop it and
  // surface the assignee once. `name` is null when all are unassigned (nothing to surface).
  const uniformAssignee = useMemo(() => {
    const names = new Set(taskData.map((row: any) => row.assignee?.name ?? null));
    return names.size === 1 ? { name: [...names][0] as string | null } : null;
  }, [taskData]);

  // The detail panel is a flex sibling that squeezes the list; with it open, drop the
  // assignee column too so the title keeps its width. Either condition hides the column.
  const panelOpen = selectedTaskId !== null;
  const showAssigneeCol = !uniformAssignee && !panelOpen;
  const filterOptions = useMemo(() => {
    const seg = (label: string, n: number, danger = false) => (
      <span className={`seg-opt${danger && whose === 'mine' ? ' seg-opt--danger' : ''}`}>
        {label}
        {/* The tallies count the reader's own tasks, which are not what Team lists. */}
        {whose === 'mine' && <span className="seg-count">{n}</span>}
      </span>
    );
    // Ordered as work moves through the system: everything, then what is waiting, then what
    // could start, then what is running, then how it ended. Each tab after the first is a
    // narrowing of the one before it (Ready is the unblocked part of Open, Running the part of
    // that which is in flight), so the row reads left to right as a pipeline rather than as an
    // arbitrary list.
    //
    // All leads because it is both the default and the superset. It used to sit second, behind
    // Ready — a leftover from when Ready was the default — which left the selected tab looking
    // like something the reader had picked rather than where the page opens.
    const opts = [
      { value: 'ALL', label: seg(t('sessions.listAll'), counts.total) },
      { value: 'ONGOING', label: seg(t('common.statusOpen'), counts.open + counts.inProgress) },
      { value: 'RUNNABLE', label: seg(t('projects.listTabReady'), counts.runnable) },
      { value: 'RUNNING', label: seg(t('common.running'), counts.running) },
      { value: 'FAILED', label: seg(t('common.statusFailed'), counts.failed, counts.failed > 0) },
      { value: 'DONE', label: seg(t('common.statusDone'), counts.done) },
    ];
    // Cancelled is rare — only surface the tab once something's been cancelled (or while
    // it's the active filter, so a deep-linked CANCELLED view can still navigate away).
    if (counts.cancelled > 0 || filter === 'CANCELLED') {
      opts.push({ value: 'CANCELLED', label: seg(t('common.statusCancelled'), counts.cancelled) });
    }
    return opts;
  }, [counts, filter, whose, t]);

  // ── Multi-select / batch-run derived state ──
  // The rows the batch actions operate on. This — not selection.ids — is what the bulk bar
  // counts: a polling refresh can drop a selected task out of the visible set (deleted, or
  // filtered away by a status change), and a count that includes those ghosts disagrees
  // with what Run/Delete would actually touch.
  const selectedRows = useMemo(
    () => rows.filter((r: any) => selectedIds.has(r.id)),
    [rows, selectedIds],
  );
  const rowIds = useMemo(() => rows.map((r: any) => r.id as string), [rows]);
  const allSelected = rows.length > 0 && rows.every((r: any) => selectedIds.has(r.id));
  const someSelected = rows.some((r: any) => selectedIds.has(r.id));
  // What the batch will actually dispatch. This mirrors the endpoint's own skip rules
  // (see canDispatchTask) rather than only checking the assignee, so the modal's "will
  // run N" can't promise runs the backend is about to skip.
  const runnableRows = useMemo(() => selectedRows.filter(canDispatchTask), [selectedRows]);

  // Check/uncheck one row (it becomes the anchor), or — with Shift — draw the range from
  // the anchor to this row in the current sort order.
  const pickRow = (id: string, shift: boolean) =>
    mayWork && setSelection((prev) => (shift ? extendTo(prev, id, rowIds) : toggleOne(prev, id)));
  const toggleAll = () => setSelection(allSelected ? EMPTY_SELECTION : selectAll(rowIds));
  const clearSelection = () => setSelection(EMPTY_SELECTION);

  const openBatch = () => {
    if (runnableRows.length === 0) {
      message.warning(
        t('projects.listNoneReady'),
      );
      return;
    }
    // Batch concurrency is its own knob (it doesn't touch any runner's cap); default to
    // a sane few, never more than the number of tasks we're about to run.
    setConcurrency(Math.min(runnableRows.length, 3) || 1);
    setBatchOpen(true);
  };

  const openAssign = () => {
    // Pre-select the shared assignee when the whole selection already agrees, else blank.
    const ids = [...new Set(selectedRows.map((r: any) => r.assignee?.id ?? null))];
    setAssignWorkspaceId(ids.length === 1 ? ids[0] : null);
    setAssignOpen(true);
  };

  // Whether the list took the Space being pressed (see the keyup below).
  const spaceTaken = useRef(false);
  // Keyboard driving of the list. Up/Down step the cursor, opening each task like tabs —
  // the same selection and the same address a click drives; Shift+Up/Down extend the
  // multi-selection as the cursor moves; Space checks the cursor row; Cmd/Ctrl+A checks
  // everything visible. All skipped while typing, so the detail panel's comment box keeps
  // its own keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === ' ') spaceTaken.current = false;
      if (e.altKey || isTypingTarget(e.target)) return;
      if (rows.length === 0) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        setSelection(selectAll(rowIds));
        return;
      }
      if (e.key === ' ') {
        if (mod || e.shiftKey || !selectedTaskId) return;
        // Space scrolls the detail panel when the focus is inside it; don't steal that.
        if (document.activeElement?.closest('.task-detail-panel')) return;
        e.preventDefault();
        spaceTaken.current = true;
        pickRow(selectedTaskId, false);
        return;
      }
      if (mod) return;
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const cur = rows.findIndex((r: any) => r.id === selectedTaskId);
      let next: number;
      if (cur === -1) next = e.key === 'ArrowDown' ? 0 : rows.length - 1;
      else {
        next = cur + (e.key === 'ArrowDown' ? 1 : -1);
        if (next < 0 || next >= rows.length) return; // stop at the ends
      }
      e.preventDefault();
      const from = rows[cur === -1 ? next : cur].id;
      setSelection((prev) =>
        e.shiftKey
          ? // Grow from where the cursor already sits when no anchor has been set yet.
            extendTo(prev.anchor ? prev : anchorAt(prev, from), rows[next].id, rowIds)
          : // A plain move re-anchors, so a Shift-extend afterwards starts from here.
            anchorAt(prev, rows[next].id),
      );
      openTask(rows[next].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rows, rowIds, selectedTaskId, openTask]);

  // A Space the list took (it checked the cursor row) must not also press the control that has focus. A native
  // checkbox or button never acts on a Space whose keydown was prevented, but a row's checkbox is drawn as a span
  // that acts on the keyup, so that keyup is prevented too — in the capture phase, before the checkbox reads it.
  useEffect(() => {
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key !== ' ' || !spaceTaken.current) return;
      spaceTaken.current = false;
      e.preventDefault();
    };
    window.addEventListener('keyup', onKeyUp, true);
    return () => window.removeEventListener('keyup', onKeyUp, true);
  }, []);

  // Esc clears a multi-selection first, and only falls through to the detail panel's own
  // Esc (a window listener too, but in the bubble phase) once there is none left.
  useEffect(() => {
    if (selectedRows.length === 0) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || isTypingTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      clearSelection();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [selectedRows.length]);

  // Only the rows on screen are in the DOM. Everything below is arithmetic on a fixed row
  // height: the list holds its full length open with a spacer above and below the window, so the
  // scrollbar still describes the whole list while the node count stays flat. Measured before
  // this: 2,000 rows were 48.7k nodes and ~510MB of heap, and the list runs to 27,468.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const rowsStartRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0, rowsTop: 0 });
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => {
      const start = rowsStartRef.current;
      // Where the rows begin inside the scroll container. Not a constant: the pinned strip and
      // the sticky header sit above them and both change height. Taken from the live geometry so
      // no layout number has to be duplicated in JS.
      const rowsTop = start
        ? start.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop
        : 0;
      setViewport({ scrollTop: body.scrollTop, height: body.clientHeight, rowsTop });
    };
    measure();
    body.addEventListener('scroll', measure, { passive: true });
    // Catches window resizes and the pinned strip growing or shrinking under the rows.
    const resize = new ResizeObserver(measure);
    resize.observe(body);
    return () => {
      body.removeEventListener('scroll', measure);
      resize.disconnect();
    };
  }, [view, filter]);

  // The toolbar is as tall as the bulk bar, the bar's own scrollbar included. WebKit settles an
  // overflow:auto box's scrollbars only after the page column's flex layout around it, and then
  // lays out that box alone: where a scrollbar takes room (the 8px ::-webkit-scrollbar), a bar too
  // narrow for its buttons grows by its scrollbar while the toolbar keeps the height it was laid
  // out at, so the list starts 8px too high (8px too low once the bar loses it) until something
  // else lays the toolbar out again. So the toolbar takes the bar's height as its minimum. On a
  // commit that can turn the bar's scrollbar on or off (the bar appearing, its count, the panel
  // opening or closing, the view), reading the bar's height here settles the scrollbar before the
  // first paint. When only the room around it changes (the window, the panel's width), the bar's
  // ResizeObserver catches it and the toolbar follows on the next frame: following inside the
  // callback would resize the list body after the viewport observer above was told about it, which
  // the browser reports as an undelivered ResizeObserver notification.
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const bulkbarRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    const bar = bulkbarRef.current;
    if (!toolbar || !bar) return;
    const fit = () => {
      toolbar.style.minHeight = `${bar.getBoundingClientRect().height}px`;
    };
    fit();
    let frame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    resize.observe(bar, { box: 'border-box' });
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      toolbar.style.minHeight = '';
    };
  }, [selectedRows.length, selectedTaskId, view]);

  const windowed = useMemo(() => {
    const total = rows.length;
    if (total === 0) return { start: 0, end: 0, padTop: 0, padBottom: 0, rows: [] as any[] };
    // Before the first measurement the height is 0; render a screenful rather than nothing so
    // the first paint is never empty.
    const height = viewport.height || 900;
    const scrolledIn = Math.max(0, viewport.scrollTop - viewport.rowsTop);
    const start = Math.max(0, Math.floor(scrolledIn / TASK_ROW_HEIGHT) - TASK_ROW_OVERSCAN);
    const visible = Math.ceil(height / TASK_ROW_HEIGHT) + TASK_ROW_OVERSCAN * 2;
    const end = Math.min(total, start + visible);
    return {
      start,
      end,
      padTop: start * TASK_ROW_HEIGHT,
      padBottom: (total - end) * TASK_ROW_HEIGHT,
      rows: rows.slice(start, end),
    };
  }, [rows, viewport]);

  // Keep the highlighted row in view when arrowing through a long list. The row may not be in
  // the DOM at all now, so this scrolls by index instead of asking the element to scroll itself.
  useEffect(() => {
    if (!selectedTaskId) return;
    const body = bodyRef.current;
    if (!body) return;
    const index = rows.findIndex((r: any) => r.id === selectedTaskId);
    if (index < 0) return;
    const top = viewport.rowsTop + index * TASK_ROW_HEIGHT;
    const bottom = top + TASK_ROW_HEIGHT;
    // `block: 'nearest'` semantics: only move if the row is outside the viewport, and only far
    // enough to bring it in — arrowing down a list should not recentre it on every keystroke.
    if (top < body.scrollTop) body.scrollTop = top;
    else if (bottom > body.scrollTop + body.clientHeight) {
      body.scrollTop = bottom - body.clientHeight;
    }
    // Deliberately not re-running on scroll: this reacts to the selection moving, and viewport
    // is read for its geometry only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTaskId, rows]);

  // A clickable column header that drives the sort. Active header shows a caret for the
  // direction; clicking cycles asc → desc → cleared (handled by cycleSort).
  const sortHead = (field: TaskSortField, label: string) => {
    const active = sortField === field;
    return (
      <div
        className={`col-head sortable${active ? ' active' : ''}`}
        onClick={() => cycleSort(field)}
      >
        {label}
        {active &&
          (sortDir === 'asc' ? (
            <CaretUpOutlined className="col-sort-caret" />
          ) : (
            <CaretDownOutlined className="col-sort-caret" />
          ))}
      </div>
    );
  };

  const renderRow = (r: any) => {
    // The workspace assigned to run the task (GET /tasks and the list view both include it).
    const assigneeName = r.assignee?.name ?? null;
    const selected = selectedTaskId === r.id;
    // Row-level run/retry: offered only for an actionable, runnable task that isn't busy,
    // blocked, or already done. FAILED reframes the same action as "Retry".
    const canRunRow = canStartTask(r);
    // …and a row whose task is ALREADY going offers the run instead of a press that can only be
    // refused. Read off the live flags rather than `status`, which lags: the reported failure is a
    // task that failed, was re-dispatched two seconds later, and still reads FAILED here. The row
    // carries no session id, so it opens the task, where the run is named — and if this copy is
    // stale enough to draw Retry anyway, the refusal it meets carries the run and points at it.
    const entry = taskRunEntry(r, t);
    const isRetry = entry.kind === 'RETRY';
    // When the server will start this task by itself, read on the viewer's own wall clock. Null
    // for the ordinary unscheduled row and for an unreadable value alike, so neither renders a
    // marker — and neither renders the words "Invalid Date". `scheduledStart` owns that rule;
    // the project page's rows read the same one, so the two cannot drift.
    const starts = scheduledStart(r.runAt, resolved);
    const onAccountHold = !!r.accountHold && !r.hold && !r.running && !r.queued;
    const access: WorkAccess = r;
    // One quiet line fits under the title: why it is held comes first, and the lock then stands beside the title.
    const lineBelow = onAccountHold || !!access.visibility;
    return (
      <div
        className={`task-row clickable${selected ? ' selected' : ''}${
          selectedIds.has(r.id) ? ' checked' : ''
        }`}
        key={r.id}
        // Shift/Cmd-clicking the row body drives the multi-selection, the way a file list
        // does; a plain click still opens the task in the detail panel.
        onMouseDown={(e) => {
          // Shift-clicking would otherwise drag a native text selection across the list.
          if (e.shiftKey) e.preventDefault();
        }}
        onClick={(e) => {
          if (e.shiftKey || e.metaKey || e.ctrlKey) pickRow(r.id, e.shiftKey);
          else openTask(r.id);
        }}
      >
        <div
          className="task-check"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => {
            if (e.shiftKey) e.preventDefault();
          }}
        >
          <Checkbox
            checked={selectedIds.has(r.id)}
            disabled={!mayWork}
            onCheckedChange={(_, event) => pickRow(r.id, (event as MouseEvent).shiftKey === true)}
          />
        </div>
        <div className="task-status-cell">
          <TaskStatusPill status={r.status} running={r.running} queued={r.queued} queuedOnHold={r.queuedOnHold} runReason={r.runReason} />
        </div>
        <div className={`task-title-cell${lineBelow ? ' has-hold' : ''}`}>
          <Tooltip content={r.title} truncatedOnly>
            <span className="task-title">
              {r.title ?? ''}
            </span>
          </Tooltip>
          <WaitingOnYouTaskBadge taskId={r.id} />
          {onAccountHold && r.awaitingOwnerConfirmation && <ConfirmationWaits work={access} />}
          {onAccountHold && access.visibility === 'PRIVATE' && <WorkMark work={access} />}
          {/* The sweep holds it for a sign-in (the server's `hold`): Held, why, and Sign in. */}
          {r.hold && !r.running && !r.queued ? <TaskSignInHoldNote hold={r.hold} /> : null}
          {/* No account that could run it can run now (the server's `accountHold`): the provider's words and the next try. */}
          {onAccountHold ? <TaskAccountHoldLine hold={r.accountHold} workspaceId={r.assignee?.id} /> : null}
          {r.blocked ? (
            <Tooltip
              content={r.dependencyState === 'BLOCKED_FAILED' ? t('projects.listPrerequisiteCancelled') : t('projects.taskHintWaiting')}
            >
              <LockOutlined
                style={{
                  fontSize: 12,
                  color: r.dependencyState === 'BLOCKED_FAILED' ? 'var(--error-solid)' : 'var(--text-3)',
                }}
              />
            </Tooltip>
          ) : null}
          {/* Beside the title rather than in a column of its own: a scheduled start is a property
              of the few rows that have one, and a column of its own would spend width on every
              row that does not. "Starts", never "Due" — this is the moment the server acts on, and
              the row shows no `dueDate` at all, so the word has one meaning here.

              The row has to say three things and can only show two, so the third is text that is
              clipped rather than absent:
                - the VISIBLE text is the reader's own wall clock, to the minute, which is what
                  makes "is this soon?" answerable at a glance;
                - `dateTime` is that same instant in canonical UTC, for anything parsing the page;
                - the clipped suffix completes the sentence a screen reader reads out. It is real
                  text content, not `aria-label`: `<time>` maps to the `generic` role, and ARIA
                  prohibits naming `generic`, so a label there is not a name a browser is obliged
                  to expose — the same objection that rules out leaning on `title`, which plenty
                  of setups never announce and a touch device has no way to reach at all. Text
                  content has no such caveat. Name-from-content concatenates the element's text in
                  order, so the suffix only adds what is missing — that it fires ONCE, and whose
                  clock the time is written on — instead of repeating the words above it.
              The tooltip stays for a sighted reader hovering, where it can also afford the exact
              instant a to-the-minute local rendering rounds off. */}
          {starts ? (
            <Tooltip content={t('projects.listStartsOnce', { time: starts.local, iso: starts.iso })} delay={TEXT_TOOLTIP_DELAY_MS}>
              <time
                className="task-run-at"
                dateTime={starts.iso}
              >
                {t('projects.taskStartsAt', { time: starts.local })}
                <span className="task-run-at-note">{t('projects.listStartsOnceNote')}</span>
              </time>
            </Tooltip>
          ) : null}
          {/* The row is one height, so what it waits for leads that line rather than taking one of its own. */}
          {!onAccountHold && access.visibility && (
            <span className="task-access-line">
              {r.awaitingOwnerConfirmation && <ConfirmationWaits work={access} />}
              <WorkLine work={access} scope={whose} />
            </span>
          )}
        </div>
        {showAssigneeCol && (
          <div className="task-creator">
            {assigneeName ? (
              <>
                <Avatar
                  size={22}
                  style={{ background: 'var(--brand-tint-hover)', color: 'var(--brand)', fontSize: 11, flex: 'none' }}
                >
                  {assigneeName.trim().charAt(0).toUpperCase()}
                </Avatar>
                <span className="task-cell">{assigneeName}</span>
              </>
            ) : (
              <span className="task-cell">{t('sessions.orbitLinkUnassigned')}</span>
            )}
          </div>
        )}
        {team && <InCharge work={access} />}
        {mayWork && <div className="row-actions">
          {entry.kind === 'OPEN_RUN' ? (
            <Tooltip content={entry.hint}>
              <Button
                size="small"
                variant="text"
                aria-label={entry.label}
                icon={<ArrowRightOutlined />}
                onClick={(e) => {
                  e.stopPropagation();
                  openTask(r.id);
                }}
              />
            </Tooltip>
          ) : (
            canRunRow && (
              <Tooltip content={entry.hint}>
                <Button
                  size="small"
                  variant="text"
                  aria-label={entry.label}
                  icon={isRetry ? <ReloadOutlined /> : <PlayCircleOutlined />}
                  onClick={(e) => {
                    e.stopPropagation();
                    // The gesture: this click draws the name its request carries, and the next
                    // click draws another — including a click over an error this one leaves behind.
                    runOne.mutate({ id: r.id, projectId: r.projectId, triggerId: newRunRequestToken() });
                  }}
                />
              </Tooltip>
            )
          )}
          <Popconfirm
            title={t('projects.taskDeleteTitle')}
            // A run in flight is stopped, not detached: with the task gone it has no way left to
            // finish, so leaving it would park it forever. Worth saying before the click.
            description={t('projects.taskDeleteBody')}
            confirmText={t('common.delete')}
            cancelText={t('common.cancel')}
            danger
            confirmLoading={remove.isPending && remove.variables === r.id}
            onConfirm={() => remove.mutate(r.id)}
            trigger={
              <Button
                size="small"
                variant="text"
                danger
                icon={<DeleteOutlined />}
                aria-label={t('projects.listDeleteNamed', { title: r.title })}
                loading={remove.isPending && remove.variables === r.id}
                disabled={remove.isPending && remove.variables !== r.id}
                onClick={(e) => e.stopPropagation()}
              />
            }
          />
        </div>}
      </div>
    );
  };

  return (
    <>
      <main className="app-main">
        <div className="app-view app-view--doc app-view--tasks panel">
          {/* Title · progress · filters stay put; only the rows below them scroll. */}
          <div className="tasks-header">
            {/* Title and console share one line: `.page-title` is a block-level h1, so the
                button needs the row or it drops beneath the heading. */}
            <div className="tasks-title-row">
              <h1 className="page-title">
                <Menu
                  open={scopeMenuOpen}
                  onOpenChange={setScopeMenuOpen}
                  // The title keeps focus after a pick, and ↑/↓ step through the tasks (see the keys above).
                  openOnArrowKeys={false}
                  popupClassName="tasks-scope-menu"
                  items={taskScopeMenuItems(
                    taskLists.data ?? [],
                    unlistedCount.data?.counts?.total,
                    scopePath,
                    (path) => navigate(path),
                    t,
                  )}
                  tooltip={t('projects.listChooseScope')}
                  trigger={
                    <button type="button" className="tasks-scope-trigger">
                      {pageTitle}
                      <CaretDownOutlined className="tasks-scope-caret" />
                    </button>
                  }
                />
              </h1>
              <PageAccountChip />
              <MineTeam scope={whose} onChange={setWhose} mine={taskPageCounts?.total} team={sharedCount.data?.total} />
              {isListView && (
                <Tooltip content={t('projects.listConsoleHint')} side="bottom" align="end">
                  <Button
                    size="small"
                    onClick={openConsole}
                    loading={openingConsole}
                  >
                    {t('projects.listConsole')}
                  </Button>
                </Tooltip>
              )}
            </div>

            {hasLabels && (
              <Segmented
                className="tasks-viewswitch"
                size="small"
                value={view}
                onValueChange={setView}
                options={[
                  { label: t('sessions.transcriptTasks'), value: 'tasks' },
                  { label: t('projects.listBatches'), value: 'batches' },
                ]}
              />
            )}

            {whose === 'mine' && counts.total > 0 && (
              <div className="task-progress">
                <div className="task-progress-track">
                  <span
                    className="task-progress-seg done"
                    style={{ width: `${(counts.done / counts.total) * 100}%` }}
                  />
                  <span
                    className="task-progress-seg ongoing"
                    style={{ width: `${(counts.running / counts.total) * 100}%` }}
                  />
                </div>
                <div className="task-progress-text">
                  {renderSegments(segments('projects.listDoneOf', { done: String(counts.done), total: String(counts.total) }), {
                    0: (children) => <b>{children}</b>,
                  })}
                  <span className="sep">·</span>{t('projects.listOpenCount', { count: String(counts.open + counts.inProgress) })}
                  {counts.running > 0 && (
                    <>
                      <span className="sep">·</span>{t('projects.listRunningCount', { count: String(counts.running) })}
                    </>
                  )}
                  {counts.queued > 0 && (
                    <>
                      <span className="sep">·</span>{t('projects.listQueuedCount', { count: String(counts.queued) })}
                    </>
                  )}
                  {counts.failed > 0 && (
                    <>
                      <span className="sep">·</span>{t('projects.listFailedCount', { count: String(counts.failed) })}
                    </>
                  )}
                </div>
              </div>
            )}

            {whose === 'mine' && scopeProjectId && (counts.inProjects?.tasks ?? 0) > 0 && (
              <div className="tasks-scope-note">
                <ProjectOutlined />
                <span>
                  {renderSegments(
                    segments('projects.listOutsideProjects', {
                      tasks: counts.inProjects!.tasks.toLocaleString(),
                      projects: counts.inProjects!.projects.toLocaleString(),
                    }),
                    { 0: (children) => <b>{children}</b> },
                  )}
                </span>
                <a onClick={() => navigate('/projects')}>{t('projects.listProjectsLink')}</a>
              </div>
            )}

            {/* The filter row belongs to the rows it filters. In Batches nothing below it is a
                task — a status tab there highlights a filter that changes nothing, and a label
                picker duplicates the table itself. */}
            <div className="tasks-toolbar" hidden={view === 'batches'} ref={toolbarRef}>
              {selectedRows.length > 0 ? (
                // Selection mode: the batch-action bar takes over the whole toolbar row so it
                // never has to share width with the filters (which made it wrap to a 2nd line).
                // Clear restores the filter toolbar.
                <div className="tasks-bulkbar" ref={bulkbarRef}>
                  <span className="tasks-bulkbar-count">{t('projects.listSelected', { count: String(selectedRows.length) })}</span>
                  <Button
                    variant="primary"
                    size="small"
                    icon={<PlayCircleOutlined />}
                    onClick={openBatch}
                  >
                    {t('projects.taskRunRun')}
                  </Button>
                  <Popconfirm
                    title={t('projects.listStopTitle')}
                    description={t('projects.listStopBody')}
                    confirmText={t('sessions.transcriptStop')}
                    danger
                    onConfirm={() => batchStop.mutate({ taskIds: selectedRows.map((r: any) => r.id) })}
                    trigger={
                      <Button size="small" danger icon={<StopOutlined />} loading={batchStop.isPending}>
                        {t('sessions.transcriptStop')}
                      </Button>
                    }
                  />
                  <Button size="small" icon={<UserOutlined />} onClick={openAssign}>
                    {t('projects.listSetAssignee')}
                  </Button>
                  <Popconfirm
                    title={t('projects.listDeleteTitle', { count: selectedRows.length })}
                    description={t('projects.listDeleteBody')}
                    confirmText={t('common.delete')}
                    cancelText={t('common.cancel')}
                    danger
                    confirmLoading={batchDelete.isPending}
                    onConfirm={() => batchDelete.mutate(selectedRows.map((r: any) => r.id))}
                    trigger={
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        loading={batchDelete.isPending}
                      >
                        {t('common.delete')}
                      </Button>
                    }
                  />
                  <Button variant="text" size="small" onClick={clearSelection}>
                    {t('common.clear')}
                  </Button>
                </div>
              ) : (
                <>
                  <Segmented
                    options={filterOptions}
                    value={filter}
                    onValueChange={setFilter}
                  />
                  <Input
                    className="tasks-search"
                    size="small"
                    allowClear
                    onClear={() => setQuery('')}
                    prefix={<SearchOutlined style={{ color: 'var(--text-3)' }} />}
                    placeholder={t('projects.listSearch')}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {hasLabels && (
                    <MultiSelect
                      className="tasks-labelfilter"
                      size="small"
                      clearable
                      // A picker, not a wall of chips: this deployment has 110 labels, and every
                      // one of them as a toggle would be wallpaper rather than a control.
                      maxTagCount={2}
                      placeholder={t('sessions.consoleSettingsLabels')}
                      value={labels}
                      onValueChange={setLabels}
                      options={labelRows.map((row) => ({
                        value: row.label,
                        label: row.label,
                        // The count is why one label is worth picking over another; showing it
                        // here saves a round trip through the table to find that out.
                        title: t('projects.listLabelDone', { done: String(row.done), total: String(row.total) }),
                      }))}
                      renderOption={(option) => {
                        const row = labelRows.find((r) => r.label === option.value);
                        return (
                          <span className="tasks-labelopt">
                            <span className="tasks-labelopt-name">{option.label}</span>
                            {row && <span className="tasks-labelopt-count">{row.total}</span>}
                          </span>
                        );
                      }}
                    />
                  )}
                  {createdIn && (
                    // The replaced closable tag: the chip, its text cut to fit, and its close mark,
                    // itself the button.
                    <Tooltip content={t('projects.listCreatedIn', { title: createdInTitle })} truncatedOnly>
                      <span className="orbit-badge orbit-badge-default tasks-createdin">
                        <span className="tasks-createdin-text">
                          {t('projects.listCreatedIn', { title: createdInTitle })}
                        </span>
                        <CloseOutlined
                          role="button"
                          tabIndex={0}
                          aria-label={t('projects.listRemoveFilter')}
                          className="tasks-createdin-close"
                          onClick={() => setParam('createdIn', '', '')}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter' && e.key !== ' ') return;
                            e.preventDefault();
                            if (!e.repeat) e.currentTarget.click();
                          }}
                        />
                      </span>
                    </Tooltip>
                  )}
                  {uniformAssignee?.name && (
                    <span className="task-assignee-chip" style={{ marginLeft: 'auto' }}>
                      <Avatar
                        size={18}
                        style={{ background: 'var(--brand-tint-hover)', color: 'var(--brand)', fontSize: 10, flex: 'none' }}
                      >
                        {uniformAssignee.name.trim().charAt(0).toUpperCase()}
                      </Avatar>
                      {uniformAssignee.name}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="tasks-body" ref={bodyRef}>
            {tasks.isLoading ? (
              <div style={{ padding: 48, textAlign: 'center' }}>
                <Spinner aria-busy="true" />
              </div>
            ) : listMissing ? (
              <div style={{ padding: '24px 16px', color: 'var(--text-3)', fontSize: 13 }}>
                {t('projects.listLoadFailed')}
              </div>
            ) : tasks.isError ? (
              <div style={{ padding: '24px 16px', color: 'var(--text-3)', fontSize: 13 }}>
                {t('projects.listTasksLoadFailed')}
              </div>
            ) : view === 'batches' ? (
              <BatchesTable
                rows={labelRows}
                truncated={labelSummary.data?.truncated ?? false}
                labelTotal={labelSummary.data?.labelTotal ?? 0}
                loading={labelSummary.isLoading}
                onPick={(label) => {
                  setLabels([label]);
                  setView('tasks');
                }}
              />
            ) : (
              <div className={`orbit-tasklist${showAssigneeCol ? '' : ' no-assignee'}${team ? ' in-team' : ''}`}>
                <div className="col-head-row">
                  <div className="col-head task-check">
                    <Checkbox
                      checked={allSelected}
                      indeterminate={someSelected && !allSelected}
                      onCheckedChange={toggleAll}
                      disabled={rows.length === 0 || !mayWork}
                    />
                  </div>
                  {sortHead('status', t('sessions.approvalMergeStatus'))}
                  {sortHead('title', t('sessions.ownerRequestTask'))}
                  {showAssigneeCol && sortHead('assignee', t('projects.taskAssignee'))}
                </div>

                {activeRows.length > 0 && (
                  <div className="task-active-strip">
                    <div className="task-active-head">
                      <span className="task-active-title">{t('projects.listHappeningNow')}</span>
                      <span className="task-active-hint">
                        {activeTasks.data?.truncated
                          ? t('projects.listActiveTruncated', { shown: String(activeRows.length), total: (activeTasks.data?.total ?? 0).toLocaleString() })
                          : t('projects.listActiveHint')}
                      </span>
                    </div>
                    {activeRows.map(renderRow)}
                  </div>
                )}

                {/* Marks where the rows start, so the window knows how much sits above them. */}
                <div ref={rowsStartRef} />
                {rows.length === 0 ? (
                  <div style={{ padding: '24px 16px', color: 'var(--text-3)', fontSize: 13 }}>
                    {query.trim()
                      ? t('projects.listNoMatch', { query: query.trim() })
                      : filter === 'RUNNABLE'
                        ? t('projects.listEmptyReady')
                        : filter === 'RUNNING'
                          ? t('projects.listEmptyRunning')
                        : activeRows.length > 0
                          ? t('projects.listEmptyOther')
                        : whose === 'team'
                        ? `Nobody has shared a task in ${team?.name} yet.`
                        : isListView
                        ? t('projects.listEmptyList')
                        : isUnlisted
                          ? t('projects.listEmptyUnlisted')
                          : t('projects.listEmpty')}
                  </div>
                ) : (
                  <>
                    {/* The rows that are not rendered are still occupying their height, so the
                        scrollbar measures the list rather than the window onto it. */}
                    <div style={{ height: windowed.padTop }} aria-hidden />
                    {windowed.rows.map((r: any) => renderRow(r))}
                    <div style={{ height: windowed.padBottom }} aria-hidden />
                  </>
                )}
                {tasks.hasNextPage && (
                  // Also the scroll sentinel. The button stays because auto-loading is invisible
                  // when it works and unrecoverable when it doesn't: it shows how far in you are,
                  // and still loads the next page on click if the observer never fires.
                  <div className="tasks-loadmore" ref={loadMoreRef}>
                    <Button
                      loading={tasks.isFetchingNextPage}
                      onClick={() => tasks.fetchNextPage()}
                    >
                      {t(tasks.isFetchingNextPage ? 'projects.listLoadingMore' : 'projects.listLoadMore', {
                        loaded: String(taskData.length),
                        total: String(tasks.data?.pages[0]?.total ?? taskData.length),
                      })}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>

      {selectedTaskId && (
        <TaskDetailPanel
          taskId={selectedTaskId}
          summary={rows.find((r: any) => r.id === selectedTaskId)}
          onOpenTask={openTask}
          onClose={closeTask}
          onDelete={() => remove.mutate(selectedTaskId)}
          deleting={remove.isPending && remove.variables === selectedTaskId}
        />
      )}

      <Dialog
        className="tasks-batch-dialog"
        title={t('projects.listRunTasks')}
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        footer={
          <>
            <Button onClick={() => setBatchOpen(false)}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={batchRun.isPending}
              disabled={runnableRows.length === 0}
              onClick={() =>
                batchRun.mutate({
                  // The rows, so the refresh afterwards knows which projects they came from; only
                  // the ids reach the request body.
                  tasks: selectedRows.map((r: any) => ({ id: r.id as string, projectId: r.projectId })),
                  maxConcurrent: concurrency,
                  // One press of Run, named where it is pressed.
                  triggerId: newRunRequestToken(),
                })
              }
            >
              {t('projects.taskRunRun')}
            </Button>
          </>
        }
      >
        <p style={{ marginTop: 0 }}>
          {renderSegments(
            selectedRows.length > runnableRows.length
              ? segments('projects.listWillRunSkipping', {
                  count: String(runnableRows.length),
                  skipped: String(selectedRows.length - runnableRows.length),
                })
              : segments('projects.listWillRun', { count: String(runnableRows.length) }),
            { 0: (children) => <b>{children}</b> },
          )}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>{t('projects.listConcurrency')}</span>
          <NumberInput
            min={1}
            max={64}
            value={concurrency}
            onValueChange={(v) => setConcurrency(v ?? 1)}
            style={{ width: 96 }}
          />
          <span style={{ color: 'var(--text-3)' }}>{t('projects.listConcurrencyUnit')}</span>
        </div>
        <p style={{ marginTop: 10, marginBottom: 0, color: 'var(--text-3)', fontSize: 12 }}>
          {t('projects.listConcurrencyHint')}
        </p>
      </Dialog>

      <Dialog
        className="tasks-batch-dialog"
        title={t('projects.listSetAssignee')}
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        footer={
          <>
            <Button onClick={() => setAssignOpen(false)}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={batchAssign.isPending}
              onClick={() =>
                batchAssign.mutate({
                  taskIds: selectedRows.map((r: any) => r.id),
                  assigneeId: assignWorkspaceId,
                })
              }
            >
              {t('common.ok')}
            </Button>
          </>
        }
      >
        <p style={{ marginTop: 0 }}>
          {renderSegments(segments('projects.listAssignBody', { count: String(selectedRows.length) }), {
            0: (children) => <b>{children}</b>,
          })}
        </p>
        <Combobox
          clearable
          style={{ width: '100%' }}
          placeholder={t('projects.listAssignPlaceholder')}
          value={assignWorkspaceId}
          onValueChange={setAssignWorkspaceId}
          options={(workspaces.data ?? []).map((a) => ({ value: a.id, label: a.name }))}
        />
      </Dialog>
    </>
  );
}
