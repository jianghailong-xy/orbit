// Project rows in the session list (docs/session-list-projects-design.md §4, §6, §7).
// Session readings come from the same functions the ordinary rows use.
import {
  INTEGRATION_CLAIM_STALE_MS,
  type CoordinatorLeadKind,
  type ProjectListIntegration,
  type ProjectPromotionView,
  type ProjectSidebarTaskCounts,
  type ProjectStartSettings,
  type SessionProjectMembership,
} from '@orbit/shared';
import type { SessionFolder } from '../api';
import { JOB_PHASES, JOB_WORDS, jobPhases, jobWords, landingClockTime } from '../components/ProjectPanoramaHeader';
import { routeId } from './idCodec';
import { LANDING_PAGE_COPY } from './landingSession';
import { promotionInFlight } from './listBudget';
import { elapsedLabel, type SidebarProject } from './projectAttention';
import { promotionTimelineDetail, promotionTimelineTitle } from './projectMerge';
import { DEFAULT_MAIN_BRANCH, mainBranchName, runLineMain } from './projectStart';
import type { SessionListView } from './queries';
import { sessionFolderListing, type FolderSessionReadings, type SessionFolderRow } from './sessionFolders';
import { compareListed, sessionTimeSections, type GroupableSession } from './sessionGrouping';
import { drawnAsOpen, sessionLifecycleStateOf } from './sessionState';

export interface SessionProjectSession extends GroupableSession {
  title?: string | null;
  folderId?: string | null;
  projectMembership?: SessionProjectMembership | null;
  ownerItems?: readonly { since: string }[];
  workspace?: { id?: string | null } | null;
}

export interface SessionProjectLine {
  text: string;
  /** `warning` is a fact the row states in amber without asking anything: a landing the server
   *  judged timed out. It is deliberately not `approval`, which lights the row's needs-you dot. */
  tone: 'failed' | 'preview' | 'running' | 'approval' | 'queued' | 'background' | 'watching' | 'review' | 'warning' | 'paused';
  /** A pause glyph leads the line (§4.2 2a/2b). */
  glyph?: 'pause';
}

export interface SessionProjectRow<T> extends GroupableSession {
  projectId: string;
  title: string;
  status: SessionProjectMembership['projectStatus'];
  members: T[];
  sessionCount: number;
  coordinator: T | null;
  folderId: string | null;
  needsYou: boolean;
  running: boolean;
  indicator: 'needs-you' | 'running' | null;
  /** The coordinator was released by a failure: `retrying` with a retry armed, `failed` with none. */
  coordinatorDown: 'failed' | 'retrying' | null;
  line: SessionProjectLine;
  target: { kind: 'session' | 'project'; id: string };
  taskCounts?: ProjectSidebarTaskCounts;
  runningCount: number;
  /** Null for a project nobody has started. */
  startedAt: string | null;
  /** How the project is paused (§4.2): the daily limit wins over the owner's own pause. */
  pause: ProjectRowPause | null;
}

/** A paused project, and what Resume has to call (§4.3). */
export type ProjectRowPause = { kind: 'fuse'; episodeId: string } | { kind: 'owner' };

export type ProjectStateAction = 'pause' | 'resume' | 'complete';

/** The first swipe slot / first menu item that is about the project's state (§4.3). Null for a project
 *  nobody has started (starting spends money and stays in the conversation), and for a finished one
 *  outside the Open view. In All a finished project completes while its coordinator is still Open. */
export function projectStateAction(
  project: Pick<SessionProjectRow<unknown>, 'status' | 'startedAt' | 'pause'> & { coordinator?: unknown },
  view: SessionListView,
): ProjectStateAction | null {
  if (project.status === 'DONE' || project.status === 'CANCELLED') {
    const coordinator = project.coordinator as Parameters<typeof sessionLifecycleStateOf>[0] | null | undefined;
    return view === 'open' || (view === 'all' && !!coordinator && sessionLifecycleStateOf(coordinator) === 'OPEN')
      ? 'complete' : null;
  }
  if (project.pause) return 'resume';
  return project.startedAt ? 'pause' : null;
}

/** A project row never fires anything on a full swipe: dragging to the end stretches the row and
 *  snaps back (§4.3). */
export const PROJECT_ROW_FULL_SWIPE = false;

/** The project an ordinary row belongs to where that project has no row: a member in a workspace its
 *  coordinator does not run in (owner 2026-11-07, docs/mocks/project-rows-by-workspace, option A). */
export interface SessionProjectMark {
  projectId: string;
  title: string;
  status: SessionProjectMembership['projectStatus'];
  /** Absent for a project the sidebar does not list (a DONE one, an older server): the mark is its status. */
  taskCounts?: ProjectSidebarTaskCounts;
  runningCount: number;
}

/** Ideographs, kana and Hangul: a title that starts with one is shortened to its first two characters. */
const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x3040, 0x30ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xac00, 0xd7af], [0xf900, 0xfaff], [0x20000, 0x2ffff],
];
const isCjk = (ch: string): boolean => {
  const cp = ch.codePointAt(0) ?? 0;
  return CJK_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
};
const ABBREVIATION_SKIPS = new Set(['a', 'an', 'the', 'of', 'for', 'and']);

/** What a member's mark calls its project (owner 2026-11-29, docs/mocks/session-row-project-abbr): a title that
 *  starts with a CJK character gives its first two letters, any other the initials of its first four words, upper-cased,
 *  without a/an/the/of/for/and unless nothing else is left. Empty when the title has no letter or digit. The same rule
 *  as OrbitKit's `SessionProjectAbbreviation` and Android's `projectAbbreviation`. */
export function projectAbbreviation(title: string): string {
  const words = title.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length === 0) return '';
  const first = Array.from(words[0]);
  if (isCjk(first[0])) return first.slice(0, 2).join('');
  const kept = words.filter((w) => !ABBREVIATION_SKIPS.has(w.toLowerCase()));
  return (kept.length > 0 ? kept : words).slice(0, 4).map((w) => Array.from(w)[0].toUpperCase()).join('');
}

export type SessionProjectEntry<T> =
  | (T & { kind: 'session'; projectMark?: SessionProjectMark })
  | (SessionProjectRow<T> & { kind: 'project' });

export interface SessionProjectListing<T> {
  folders: SessionFolderRow[];
  projects: SessionProjectRow<T>[];
  sessions: T[];
  entries: SessionProjectEntry<T>[];
}

export const listShowsProjects = (view: SessionListView, byTag: boolean, searching = false): boolean =>
  view !== 'trash' && !byTag && !searching;

export const SESSION_PROJECT_COPY = {
  progress: (done: number, total: number) => `${done}/${total}`,
  progressHint: (sessions: number, running: number) => `${sessions} sessions · ${running} running`,
  /** The progress mark on a member's own row, where its project has no row (owner 2026-11-07). */
  markHint: (title: string) => `${title} · open its sessions`,
  /** The same, for a project the sidebar lists: its progress, which the mark itself no longer draws. */
  markProgressHint: (title: string, done: number, total: number) => `${title} · ${done}/${total} done · open its sessions`,
  waitingSession: (text: string, title: string) => `${text} · ${title}`,
  noCoordinator: 'No coordinator',
  /** A coordinator that is down, and a project paused because its coordinator ended
   *  (docs/mocks/coordinator-down-project-row). */
  coordinatorFailed: 'Coordinator failed',
  coordinatorRetrying: 'Coordinator retrying',
  pausedCoordinatorEnded: 'Coordinator ended',
  /** A project row whose title nothing the list read names: a project with no coordinator, no sidebar row and
   *  no member the list holds (a list read a page at a time). */
  untitled: 'Project',
  openSession: 'Open Session',
  complete: 'Complete',
  openCoordinator: 'Open Coordinator',
  sessions: 'Sessions',
  openProject: 'Open Project',
  pin: 'Pin',
  unpin: 'Unpin',
  move: 'Move…',
  pause: 'Pause',
  resume: 'Resume',
  pausedAtLimit: (observed: number | null, limit: number | null) =>
    observed != null && limit != null ? `Paused at the daily limit · ${observed}/${limit} today` : 'Paused at the daily limit',
  pausedRuns: (n: number) => `Paused · ${n} ${n === 1 ? 'run' : 'runs'} finishing`,
  pausedAgo: (ago: string | null) => ago ? `Paused · ${ago}` : 'Paused',
  pausedTitle: 'Project paused',
  pausedStill: (n: number) => n > 0
    ? `${n} ${n === 1 ? 'run' : 'runs'} still going · nothing new starts or merges`
    : 'Nothing new starts or merges',
  undo: 'Undo',
  resumedTitle: 'Resumed',
  resumedLimitNote: 'The daily limit was not raised · Change on the project page',
  refusedTitle: (door: 'pause' | 'resume') => `Couldn't ${door} the project`,
  refusedReason: (door: 'pause' | 'resume', status: number | undefined, code: string | undefined, fallback: string) =>
    status === 403 ? `Only the project's owner can ${door} it`
      : code === 'PROJECT_NOT_STARTED' ? 'The project hasn\'t started yet'
        : fallback,
  pageSubtitle: (sessions: number) => `Project · ${sessions} sessions`,
  /** The page's subtitle before its members have been read: no count it cannot vouch for yet. */
  pageSubtitleLoading: 'Project',
  /** The progress line of a project whose task counts no read has given: its status. */
  pageStatus: (status: string) => ({ OPEN: 'Open', DONE: 'Done', CANCELLED: 'Cancelled' } as Record<string, string>)[status] ?? status,
  pageEmpty: 'No sessions',
  pageUnread: 'Couldn’t load sessions',
  retry: 'Retry',
  coordinatorSection: 'Coordinator',
  pageProgress: (done: number, total: number, running: number) => `${done}/${total} done · ${running} running`,
  // A project nobody has started, and its start row (docs/mocks/project-start-sessions-page).
  pageNotStarted: (tasks: number) => `Not started · ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`,
  startAsked: (ago: string) => `asked ${ago}`,
  /** Directly into the main branch the start opens with (`startMainBranch`), or the suggestion's own
   *  where no integration read is at hand. */
  startSuggestion: (
    settings: Pick<ProjectStartSettings, 'line' | 'maxConcurrentTasks' | 'upstreamRef'>,
    main: string = mainBranchName(settings.upstreamRef),
  ) =>
    `${settings.line === 'MAIN' ? runLineMain(main) : 'Project branch'} · ${settings.maxConcurrentTasks} at a time`,
  startReview: 'Review and start',
  startNotAsked: 'The coordinator hasn’t asked yet',
  startHint: 'Opens the start card: the criteria, the plan and how it runs.',
} as const;

// Capitalized COORDINATOR_LEAD_COPY; literals also let OrbitKit read the shared wording. Work not seen on
// its line (§10.7) is in its final words, settled by R29-10 for the native clients to copy.
export const SESSION_PROJECT_COORDINATOR_COPY: Record<CoordinatorLeadKind, string> = {
  INTEGRATION_CONFLICT: 'Resolving a merge conflict',
  INTEGRATION_CHECK_FAILED: 'Checks failed',
  INTEGRATION_ERROR: 'Handling an integration error',
  TASK_FAILED: 'Handling a failed task',
  DELIVERY_REVIEW: 'Reviewing a delivery',
  LANDING_UNOBSERVED: 'Handling work not on the line yet',
};

/** A runner that has stopped reporting, in this row's own scale: "no report for 11m", or
 *  "no report yet" for a claim nothing has come back from. The same fact the project page's row
 *  states as `LANDING_NO_REPORT`, and never a verdict about the work — a timeout is the job's own,
 *  and the server words it in the landing's `blockingReason`. OrbitKit: `SessionProjectCopy.landingSilentWord`. */
export function landingSilentWord(minutes: number | null): string {
  return minutes === null ? 'no report yet' : `no report for ${minutes}m`;
}

/**
 * The derived landing label a source work session carries at its bottom (owner 2026-10-19, board v4
 * 06 e): what the platform did with the work this conversation produced — `Landing · checking ›`,
 * `On project/x ✓ ›`, `Landing · checks failed ›`. The words are the integration line's, never the
 * session-merge vocabulary (a code session's own merge bar says something else), and the label opens
 * the landing session the generation belongs to.
 */
export const SESSION_SOURCE_LANDING_COPY = {
  LANDING: 'Landing',
  ON: 'On',
  NOTHING_TO_LAND: 'Nothing to land',
  CHECKS_FAILED: 'checks failed',
  CONFLICT: 'conflict',
  ERROR: 'error',
  QUEUED: 'queued',
  RUNNING: 'running',
} as const;

export interface SourceLandingLabel {
  text: string;
  /** Blue while it moves, green once it landed, red where it stopped — the same three inks the
   *  project page's landing rows wear. */
  tone: 'run' | 'landed' | 'failed' | 'quiet';
}

/**
 * The label for a session's `sourceLanding` (§2.9 LS1's derived field), or null when this
 * conversation produced no landing work. A settled subject says where the work went; an open one
 * says what the platform is doing — the attempt's own step where the server names it (`checking`,
 * `rebasing`), else its state.
 */
export function sourceLandingLabel(
  landing: {
    subject: 'TASK' | 'PROMOTION';
    state: string;
    phase?: string | null;
    settledAs: string | null;
    targetRef: string;
  } | null | undefined,
  main: string = DEFAULT_MAIN_BRANCH,
): SourceLandingLabel | null {
  if (!landing) return null;
  const branch = branchOf(landing.targetRef) || branchOf(main);
  switch (landing.settledAs) {
    case 'LANDED':
    case 'ALREADY_LANDED':
      return { text: `${SESSION_SOURCE_LANDING_COPY.ON} ${branch} ✓`, tone: 'landed' };
    case 'MERGED':
      return { text: `${SESSION_SOURCE_LANDING_COPY.ON} ${mainBranchName(main)} ✓`, tone: 'landed' };
    case 'NOTHING_TO_LAND':
      return { text: SESSION_SOURCE_LANDING_COPY.NOTHING_TO_LAND, tone: 'quiet' };
    case 'HANDLED':
    case 'DECLINED':
    case 'CANCELLED':
    case 'DELETED':
      return { text: `${SESSION_SOURCE_LANDING_COPY.LANDING} · ${landing.settledAs.toLowerCase()}`, tone: 'quiet' };
    default:
      break;
  }
  const stopped = landing.state === 'CHECK_FAILED'
    ? SESSION_SOURCE_LANDING_COPY.CHECKS_FAILED
    : landing.state === 'CONFLICT' ? SESSION_SOURCE_LANDING_COPY.CONFLICT
      : landing.state === 'ERROR' ? SESSION_SOURCE_LANDING_COPY.ERROR
        : null;
  if (stopped) return { text: `${SESSION_SOURCE_LANDING_COPY.LANDING} · ${stopped}`, tone: 'failed' };
  const step = landing.state === 'RUNNING'
    ? (landing.phase ? jobPhases(main)[landing.phase as keyof typeof JOB_PHASES] : null)
      ?? SESSION_SOURCE_LANDING_COPY.RUNNING
    : landing.state === 'QUEUED' ? SESSION_SOURCE_LANDING_COPY.QUEUED
      : landing.state.toLowerCase();
  return { text: `${SESSION_SOURCE_LANDING_COPY.LANDING} · ${step}`, tone: 'run' };
}

/** `refs/heads/project/x` as a branch is spoken of. */
function branchOf(ref: string | null | undefined): string {
  return (ref ?? '').replace(/^refs\/heads\//, '');
}

/** §7.2 V6 in the row's own scale: the server judged the claim timed out — "timed out · no report
 *  for 23m", in amber words and with no needs-you dot, because a stopped landing is a fact, not a
 *  question. OrbitKit: `SessionProjectCopy.landingTimedOut`. */
export const SESSION_PROJECT_TIMED_OUT = 'timed out';
/** The server's SILENT claim in the row's scale: "no word from runner · 4m" — inside the lease,
 *  so not a timeout. OrbitKit: `SessionProjectCopy.landingNoWordFromRunner`. */
export const SESSION_PROJECT_NO_WORD = 'no word from runner';

/** The project page's landing line, shortened for a row that is not redrawn every second:
 *  "Merge to main · queued · 13m", "Landing · checking · 4m · <task>". Null when nothing is in
 *  flight; a server that sends only the count gets "Landing · N jobs".
 *
 *  A job whose runner has stopped reporting says so in the state slot — "no report for 11m", or
 *  "no report yet" for one that has never reported (`LANDING_NO_REPORT`, the same claim lease the
 *  project page's row reads it with). That is a fact about the REPORTS: this line never calls a
 *  silent job a timed-out one, because a timeout is the job's own verdict and lives in the server's
 *  `blockingReason` (`LandTaskStatus` prints it as it is). OrbitKit's `SessionProjectCopy.landingLine`
 *  is this line's other half. A merge and a sync name `main`, the project's main branch. */
export function sessionProjectLandingLine(
  integration: ProjectListIntegration | null | undefined,
  now: number,
  main: string = DEFAULT_MAIN_BRANCH,
): SessionProjectLine | null {
  const count = integration?.activeJobCount ?? 0;
  const job = integration?.inFlight;
  if (!job) return count > 0 ? { text: `Landing · ${count} ${count === 1 ? 'job' : 'jobs'}`, tone: 'queued' } : null;
  const heartbeat = Date.parse(job.heartbeatAt ?? '');
  const reported = Number.isFinite(heartbeat);
  const word = (job.kind && jobWords(main)[job.kind as keyof typeof JOB_WORDS]) || 'Integration';
  const head = count > 1 ? `${word} ${count} jobs` : word;
  const since = Number.isFinite(heartbeat) ? heartbeat : Date.parse(job.startedAt);
  const minutes = Number.isFinite(since) ? Math.max(0, Math.floor((now - since) / 60_000)) : 0;
  // §7.2 V6: a server that derives the claim's liveness hands this row the fact, so it no longer
  // reads the heartbeat against the claim lease by itself. A timeout is the server's verdict and
  // is said in amber words — not the needs-you ink, and not its dot: nothing here is a question.
  const liveness = job.liveness;
  if (liveness && job.state === 'RUNNING') {
    if (liveness === 'LEASE_EXPIRED') {
      return { text: [head, SESSION_PROJECT_TIMED_OUT, landingSilentWord(minutes)].join(' · '), tone: 'warning' };
    }
    if (liveness === 'SILENT') {
      return { text: [head, `${SESSION_PROJECT_NO_WORD} · ${minutes}m`].join(' · '), tone: 'queued' };
    }
    // LIVE, QUIET and LEGACY: the runner is reporting (or reports only between steps, so its
    // quiet is not silence). A healthy long check stays "checking".
    return {
      text: [head, (job.phase && jobPhases(main)[job.phase]) || 'running', elapsedLabel(job.startedAt, now),
        count > 1 ? null : job.taskTitle].filter(Boolean).join(' · '),
      tone: 'running',
    };
  }
  // An older server: the runner has gone quiet — the same claim lease the project page's landing
  // row reads the same fact with (`LANDING_NO_REPORT`): how long it has been silent, never a
  // verdict about the work.
  const silent = job.state === 'RUNNING' && (!reported || now - heartbeat > INTEGRATION_CLAIM_STALE_MS);
  const running = job.state === 'RUNNING' && !silent;
  const state = job.state !== 'RUNNING' ? 'queued'
    : silent ? landingSilentWord(reported ? Math.max(0, Math.floor((now - heartbeat) / 60_000)) : null)
      : (job.phase && jobPhases(main)[job.phase as keyof typeof JOB_PHASES]) || 'running';
  return {
    text: [head, state, elapsedLabel(job.startedAt, now),
      count > 1 ? null : job.taskTitle].filter(Boolean).join(' · '),
    tone: running ? 'running' : 'queued',
  };
}

/** The Landings row on a project's sessions page and the project's Landings window (owner
 *  2026-10-27, docs/mocks/landings-one-window; contract §2.9 LS6, revision 28): the row's count
 *  sentence, the window's last group and its read-only footer. */
export const SESSION_LANDINGS_COPY = {
  TITLE: 'Landings',
  WAITING: 'waiting for a decision',
  IN_FLIGHT: 'in flight',
  LANDED: 'landed',
  MERGED_INTO: 'merged into',
  TODAY: 'today',
  NOTHING_LANDED_TODAY: 'Nothing landed today',
  NO_LANDINGS_YET: 'No landings yet',
  NOW: 'Now',
  ORBIT_RUNS_THESE_LANDINGS: 'Orbit runs these landings — nothing to type here.',
} as const;

/**
 * What a LANDING session row says about its subject, as `GET /sessions?projectId=&includeLanding=1`
 * carries it (contract §2.9 LS6). Absent from a conversation's row, and from a server that predates
 * the field.
 */
export interface LandingSessionSummary {
  subject: 'TASK' | 'PROMOTION' | 'CANDIDATE';
  /** FIXING (revision 42, §12.7): a failure of it is in its task's own session's hands. */
  state: 'IN_FLIGHT' | 'AWAITING_DECISION' | 'FIXING' | 'SETTLED';
  settledAs: string | null;
  settledAt: string | null;
}

/** The part of a session row the window reads. */
export interface LandingSessionRow {
  id: string;
  title?: string | null;
  createdAt?: string | null;
  lastTurnAt?: string | null;
  landing?: LandingSessionSummary | null;
}

/** One settled landing in the window, drawn with the merged line's head: the mark that says how it
 *  ended, the task's name, the moment it settled, and one line under them. */
export interface LandingsWindowRow {
  /** The row's own key: the landing session's id, or `merge:<promotionId>` for a merge into main
   *  that has no landing session (it predates them). */
  key: string;
  /** The LANDING session the row opens in place; null for a merge that has none, whose receipt is
   *  all there is to open. */
  sessionId: string | null;
  subject: 'TASK' | 'PROMOTION' | 'CANDIDATE';
  title: string;
  detail: string;
  /** ✓ landed, ⇢ merged into main, ◌ nothing to land and every other quiet ending. */
  tone: 'ok' | 'merge' | 'quiet';
  /** The clock time it settled at, `17:42`. */
  time: string;
  at: number;
  /** The round's merged record (`promotions/merged`), joined by `landingSessionId`; null on a task's
   *  row and on a round older than the read's 20 records. */
  promotion: ProjectPromotionView | null;
}

/** One landing that has not settled: a card at the bottom of the window. */
export interface LandingsWindowCard {
  sessionId: string;
  subject: 'TASK' | 'PROMOTION' | 'CANDIDATE';
  state: 'IN_FLIGHT' | 'AWAITING_DECISION' | 'FIXING';
  /** The task's name (a round's own title), the line the card adds under its head. */
  title: string;
  at: number;
}

export interface LandingsWindow {
  /** The settled landings by the session list's own day sections, oldest first and oldest row first:
   *  the window reads like a conversation, the newest at the bottom. */
  days: Array<{ title: string; rows: LandingsWindowRow[] }>;
  /** The landings still in hand, in the order they started — the window's last group. */
  now: LandingsWindowCard[];
}

/** How a settled subject ended, in the row's own words. */
function settledWord(settledAs: string | null): { text: string; tone: LandingsWindowRow['tone'] } {
  switch (settledAs) {
    case 'LANDED': return { text: LANDING_PAGE_COPY.LANDED, tone: 'ok' };
    case 'ALREADY_LANDED': return { text: LANDING_PAGE_COPY.ALREADY_LANDED, tone: 'ok' };
    case 'NOTHING_TO_LAND': return { text: LANDING_PAGE_COPY.NOTHING_TO_LAND, tone: 'quiet' };
    case 'HANDLED': return { text: LANDING_PAGE_COPY.HANDLED, tone: 'quiet' };
    case 'DECLINED': return { text: LANDING_PAGE_COPY.DECLINED, tone: 'quiet' };
    case 'CANCELLED': return { text: LANDING_PAGE_COPY.CANCELLED, tone: 'quiet' };
    case 'DELETED': return { text: LANDING_PAGE_COPY.DELETED, tone: 'quiet' };
    default: return { text: settledAs ?? 'Settled', tone: 'quiet' };
  }
}

/** A task segment's title is the server's `Land · <task>`: the window names the task alone. */
export function landingTaskName(title: string | null | undefined): string {
  const name = title ?? '';
  const prefix = `${LANDING_PAGE_COPY.LAND} · `;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/**
 * The project's Landings window (owner 2026-10-27, docs/mocks/landings-one-window; contract §2.9
 * LS6 and §3.6, revision 28): every landing the project has had, from the two reads its sessions
 * page already makes — the LANDING sessions (`includeLanding=1`, open and completed) and the merges
 * into main (`promotions/merged`).
 *
 * A settled landing is one row in the day it settled, in the session list's own day sections, all of
 * them kept. A round of merging that merged is one row with its record, joined by
 * `landingSessionId`; a merge older than landing sessions has a row of its own that opens to its
 * receipt alone, and a round past the read's last 20 records keeps its session's row. A landing still
 * in hand — in flight, or waiting for a decision — is a card under `Now`, in the order it started.
 */
export function landingsWindow(
  rows: readonly LandingSessionRow[],
  merges: readonly ProjectPromotionView[],
  opts: { now?: Date } = {},
): LandingsWindow {
  const records = merges.filter((promotion) => promotion.merged != null);
  // A record's `landingSessionId` is not a field the server's id codec rewrites, so it arrives as a
  // UUID while every session row's `id` is the base62 public id: both are read in the app's own
  // spelling before they meet, or no round would ever find its session and each merge drew twice.
  const sessionKey = (id: string): string => routeId(id) ?? id;
  const bySession = new Map<string, ProjectPromotionView>();
  for (const record of records) {
    const sessionId = record.landingSessionId ? sessionKey(record.landingSessionId) : null;
    if (sessionId && !bySession.has(sessionId)) bySession.set(sessionId, record);
  }
  const joined = new Set<string>();
  const settled: Array<LandingsWindowRow & GroupableSession> = [];
  const now: LandingsWindowCard[] = [];
  const add = (row: LandingsWindowRow, at: string | null | undefined) =>
    settled.push({ ...row, id: row.key, lastTurnAt: at ?? null, listedAt: at ?? null });
  for (const row of rows) {
    const landing = row.landing;
    if (!landing) continue;
    const name = landing.subject === 'TASK' ? landingTaskName(row.title) : (row.title ?? '');
    if (landing.state !== 'SETTLED') {
      now.push({ sessionId: row.id, subject: landing.subject, state: landing.state, title: name, at: instant(row.createdAt) });
      continue;
    }
    if (landing.subject === 'PROMOTION' && landing.settledAs === 'MERGED') {
      const record = bySession.get(sessionKey(row.id)) ?? null;
      if (record) joined.add(record.promotionId);
      const at = record?.merged?.at ?? landing.settledAt;
      add({
        key: row.id,
        sessionId: row.id,
        subject: 'PROMOTION',
        title: record ? promotionTimelineTitle(record) : `${LANDING_PAGE_COPY.MERGED_INTO} ${DEFAULT_MAIN_BRANCH}`,
        detail: record ? promotionTimelineDetail(record) : name,
        tone: 'merge',
        time: at ? landingClockTime(at) : '',
        at: instant(at),
        promotion: record,
      }, at);
      continue;
    }
    const word = settledWord(landing.settledAs);
    add({
      key: row.id,
      sessionId: row.id,
      subject: landing.subject,
      title: name,
      detail: word.text,
      tone: word.tone,
      time: landing.settledAt ? landingClockTime(landing.settledAt) : '',
      at: instant(landing.settledAt),
      promotion: null,
    }, landing.settledAt);
  }
  // A merge whose round has no session in the read: older than landing sessions, or a session the
  // read did not list. It is still a merge into main, at its own instant.
  for (const record of records) {
    if (joined.has(record.promotionId)) continue;
    const at = record.merged?.at ?? null;
    const sessionId = record.landingSessionId ? sessionKey(record.landingSessionId) : null;
    add({
      key: sessionId ?? `merge:${record.promotionId}`,
      sessionId,
      subject: 'PROMOTION',
      title: promotionTimelineTitle(record),
      detail: promotionTimelineDetail(record),
      tone: 'merge',
      time: at ? landingClockTime(at) : '',
      at: instant(at),
      promotion: record,
    }, at);
  }
  // Newest first into the session list's grouper (which buckets by the local calendar day and keeps
  // the order it is given), then each section and the sections themselves turned over.
  settled.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
  const days = sessionTimeSections(settled, { pinnedFirst: false, now: opts.now })
    .map((section) => ({
      title: section.title,
      rows: section.sessions.map(({ id: _id, lastTurnAt: _at, listedAt: _listed, ...row }) => row).reverse(),
    }))
    .reverse();
  now.sort((a, b) => a.at - b.at || a.sessionId.localeCompare(b.sessionId));
  return { days, now };
}

/** How far apart two settled landings may be and still read as one group of messages: ten minutes
 *  (OrbitKit's `SessionProjectLandings.groupGap`). */
export const LANDINGS_GROUP_GAP_MS = 10 * 60 * 1000;

/**
 * A day's rows, oldest first, as the runs Orbit reported close together (owner 2026-11-02,
 * docs/mocks/landings-chat-bubbles): the window draws each run as one group of messages, Orbit's
 * avatar once beside the first, so a task's landing and the merge into main that carried it read as
 * one exchange. A row joins the group of the one before it when it settled at most
 * `LANDINGS_GROUP_GAP_MS` after it, and starts a group of its own when it came later or either
 * instant is unknown. The day sections already split at midnight.
 */
export function landingsWindowGroups(rows: readonly LandingsWindowRow[]): LandingsWindowRow[][] {
  const runs: LandingsWindowRow[][] = [];
  for (const row of rows) {
    const last = runs.at(-1)?.at(-1);
    if (last && Number.isFinite(last.at) && Number.isFinite(row.at) && row.at - last.at <= LANDINGS_GROUP_GAP_MS) {
      runs[runs.length - 1].push(row);
    } else {
      runs.push([row]);
    }
  }
  return runs;
}

/**
 * Whether the title bar's Project sessions button spins (owner 2026-11-17,
 * docs/mocks/project-sessions-button-running, option C; iOS `AppModel.projectActive`): anything the
 * page it opens shows as active — a member or LANDING session with the spinner or the breathing
 * terminal (`motion`), a landing job running or queued, or a merge into main being checked or landing.
 */
export function projectSessionsButtonActive(
  sessions: readonly unknown[],
  motion: (session: any) => 'spinner' | 'pulse' | null,
  integration: { inFlight?: unknown; integratingCount?: number; queuedCount?: number; inFlightJobs?: readonly unknown[] } | null | undefined,
  promotion: unknown,
): boolean {
  if (integration && (integration.inFlight != null || (integration.integratingCount ?? 0) + (integration.queuedCount ?? 0) > 0
    || (integration.inFlightJobs?.length ?? 0) > 0)) return true;
  if (promotionInFlight(promotion)) return true;
  return sessions.some((session) => motion(session) !== null);
}

/** The Landings row's three facts: the mark of the most urgent landing, how long it has waited (or
 *  how long ago the last one settled), and the counts under them. */
export interface LandingsRowSummary {
  /** ✕ something waits for a decision, the blue ring something is in flight, ✓ all settled. */
  mark: 'fail' | 'running' | 'ok';
  time: string;
  line: string;
}

/**
 * `1 waiting for a decision · 1 in flight · 3 landed · 1 merged into main today` — a count of 0 is
 * left out, today's two share one `today` at the end, and with all four at 0 the line is
 * `Nothing landed today`.
 */
export function landingsCountLine(
  counts: { waiting: number; inFlight: number; landed: number; merged: number },
  main: string = DEFAULT_MAIN_BRANCH,
): string {
  const today = [
    counts.landed > 0 ? `${counts.landed} ${SESSION_LANDINGS_COPY.LANDED}` : null,
    counts.merged > 0 ? `${counts.merged} ${SESSION_LANDINGS_COPY.MERGED_INTO} ${main}` : null,
  ].filter(Boolean).join(' · ');
  const parts = [
    counts.waiting > 0 ? `${counts.waiting} ${SESSION_LANDINGS_COPY.WAITING}` : null,
    counts.inFlight > 0 ? `${counts.inFlight} ${SESSION_LANDINGS_COPY.IN_FLIGHT}` : null,
    today ? `${today} ${SESSION_LANDINGS_COPY.TODAY}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : SESSION_LANDINGS_COPY.NOTHING_LANDED_TODAY;
}

/**
 * The project sessions page's one Landings row (owner 2026-10-27, board 01 b), in the place the
 * Landings group had: under the coordinator, above the page's own timeline. It opens the project's
 * Landings window. Null for a project that has never had a landing, which draws no row at all.
 *
 * The mark follows the most urgent landing: one waiting for a decision is the red ✕ and the right
 * slot says how long the longest of them has waited; else one in flight is the blue ring; else ✓.
 * Without a waiting one the right slot says how long ago the last one settled. Today's counts are the
 * window's own `Today` section, so the row and the window never disagree about a day.
 */
export function landingsRowSummary(
  rows: readonly LandingSessionRow[],
  merges: readonly ProjectPromotionView[],
  opts: { now?: number; main?: string } = {},
): LandingsRowSummary | null {
  const landings = rows.filter((row) => row.landing);
  if (landings.length === 0 && !merges.some((promotion) => promotion.merged != null)) return null;
  const now = opts.now ?? Date.now();
  const window = landingsWindow(landings, merges, { now: new Date(now) });
  const waiting = window.now.filter((card) => card.state === 'AWAITING_DECISION');
  // A landing its own task's session is fixing waits on nobody (revision 42, §12.7): it is in hand, as one in flight.
  const inFlight = window.now.filter((card) => card.state === 'IN_FLIGHT' || card.state === 'FIXING');
  const today = window.days.find((day) => day.title === 'Today')?.rows ?? [];
  const settledAt = Math.max(...window.days.flatMap((day) => day.rows.map((row) => row.at)));
  const time = waiting.length > 0
    ? elapsedLabel(new Date(Math.min(...waiting.map((card) => card.at))).toISOString(), now)
    : Number.isFinite(settledAt) ? elapsedLabel(new Date(settledAt).toISOString(), now) : null;
  return {
    mark: waiting.length > 0 ? 'fail' : inFlight.length > 0 ? 'running' : 'ok',
    time: time ?? '',
    line: landingsCountLine({
      waiting: waiting.length,
      inFlight: inFlight.length,
      landed: today.filter((row) => row.tone === 'ok').length,
      merged: today.filter((row) => row.tone === 'merge').length,
    }, opts.main),
  };
}

const instant = (at: string | null | undefined): number => {
  const ms = Date.parse(at ?? '');
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
};

/** The owner item's own wait is authoritative; old summaries only have last activity. */
const waitingInstant = (session: SessionProjectSession): number => {
  const items = (session.ownerItems ?? []).map((item) => instant(item.since)).filter(Number.isFinite);
  return items.length ? Math.min(...items) : instant(session.lastTurnAt ?? session.createdAt);
};

/** Split one view of one workspace. Supplemental coordinators affect placement and wording only:
 *  a coordinator from another workspace/view never inflates this view's activity or folder count.
 *
 *  A project is a row only in the workspace its coordinator runs in. Anywhere else its members are
 *  that workspace's own rows, filed by their own folders and each marked with the project (owner
 *  2026-11-07, docs/mocks/project-rows-by-workspace, option A). A project with no coordinator is a
 *  row wherever it has members, as before. */
export function sessionProjectListing<T extends SessionProjectSession>(
  sessions: readonly T[],
  folders: readonly SessionFolder[],
  projects: readonly SidebarProject[],
  opts: {
    view: SessionListView;
    byTag: boolean;
    searching?: boolean;
    folderId?: string | null;
    runnerOffline?: boolean;
    now?: number;
    coordinators?: readonly T[];
    /** The workspace this list is; without one, every project with members here is a row. */
    workspaceId?: string | null;
    /** Same-view sessions across workspaces, used for the waiting line and tooltip count. */
    contentSessions?: readonly T[];
    /** Each project's same-view session count across workspaces, as the server counted it; the tooltip
     *  says at least this many. */
    sessionCounts?: ReadonlyMap<string, number>;
    line: (session: T) => SessionProjectLine;
  } & FolderSessionReadings<T>,
): SessionProjectListing<T> {
  if (!listShowsProjects(opts.view, opts.byTag, opts.searching)) {
    return { folders: [], projects: [], sessions: [...sessions], entries: sessions.map((session) => ({ ...session, kind: 'session' })) };
  }

  const groups = new Map<string, T[]>();
  const coordinators = new Map<string, T>();
  for (const session of [...(opts.coordinators ?? []), ...sessions]) {
    if (session.projectMembership?.role === 'COORDINATOR') {
      coordinators.set(session.projectMembership.projectId, session);
    }
  }
  // The project whose row holds this session here: none for a session in no project, or for a member
  // whose coordinator runs in another workspace.
  const heldBy = (session: T): string | null => {
    const id = session.projectMembership?.projectId;
    if (!id) return null;
    const home = coordinators.get(id)?.workspace?.id;
    return opts.workspaceId && home && home !== opts.workspaceId ? null : id;
  };
  for (const session of sessions) {
    const id = heldBy(session);
    if (!id) continue;
    const members = groups.get(id);
    if (members) members.push(session);
    else groups.set(id, [session]);
  }
  const assigned = sessions.map((session) => {
    const id = heldBy(session);
    return id ? { ...session, folderId: coordinators.get(id)?.folderId ?? null } : session;
  });
  const grouped = sessionFolderListing(assigned, folders, opts);
  // A folder's count is the rows its page lists: a project is one row, however many members it holds.
  const rowsByFolder = new Map<string, Set<string>>();
  for (const session of assigned) {
    if (!session.folderId) continue;
    const rows = rowsByFolder.get(session.folderId) ?? new Set<string>();
    const projectId = heldBy(session);
    rows.add(projectId ? `project:${projectId}` : session.id);
    rowsByFolder.set(session.folderId, rows);
  }
  const folderListing = {
    ...grouped,
    folders: grouped.folders.map((row) => ({ ...row, sessionCount: rowsByFolder.get(row.folder.id)?.size ?? 0 })),
  };
  const knownFolders = new Set(folders.map((folder) => folder.id));
  const inScope = (folderId: string | null | undefined) => opts.folderId
    ? folderId === opts.folderId
    : !folderId || !knownFolders.has(folderId);
  const loose = sessions.filter((session) => !heldBy(session) && inScope(session.folderId));
  const summaries = new Map(projects.map((project) => [project.id, project]));
  const looseEntries = loose.map((session) => sessionEntry(session, summaries));
  if (!groups.size) {
    return { folders: opts.folderId ? [] : folderListing.folders, projects: [], sessions: loose, entries: looseEntries };
  }

  const rows: SessionProjectRow<T>[] = [];
  for (const [projectId, members] of groups) {
    const coordinator = coordinators.get(projectId) ?? null;
    const folderId = coordinator?.folderId ?? null;
    if (!inScope(folderId)) continue;
    rows.push(sessionProjectRow(projectId, members, coordinator, summaries.get(projectId), opts));
  }
  const entries: SessionProjectEntry<T>[] = [
    ...looseEntries,
    ...rows.map((project) => ({ ...project, kind: 'project' as const })),
  ];
  entries.sort((a, b) => {
    if (drawnAsOpen(opts.view) && !!a.pinnedAt !== !!b.pinnedAt) return a.pinnedAt ? -1 : 1;
    // Completed, at the same place, puts a session before a project, as GET /sessions/listing pages it
    // (contracts/session-listing.fixtures.json).
    if (opts.view === 'completed' && a.kind !== b.kind &&
      instant(a.listedAt ?? a.createdAt) === instant(b.listedAt ?? b.createdAt)) return a.kind === 'session' ? -1 : 1;
    return compareListed(a, b);
  });
  return { folders: opts.folderId ? [] : folderListing.folders, projects: rows, sessions: loose, entries };
}

/** The entry last made of each session object. */
const sessionEntries = new WeakMap<object, SessionProjectEntry<SessionProjectSession>>();

const sameMark = (a: SessionProjectMark | undefined, b: SessionProjectMark | undefined): boolean =>
  a?.projectId === b?.projectId && a?.title === b?.title && a?.status === b?.status &&
  a?.taskCounts === b?.taskCounts && a?.runningCount === b?.runningCount;

/** A session's own entry in the list: a member of a project that has no row here carries the project's mark.
 *  The same session object reading the same mark is the same entry object, so a list worked out again — a
 *  re-read, a new page — does not redraw the rows it did not change. */
export function sessionEntry<T extends SessionProjectSession>(
  session: T,
  summaries: ReadonlyMap<string, SidebarProject>,
): SessionProjectEntry<T> {
  const membership = session.projectMembership;
  const summary = membership && summaries.get(membership.projectId);
  const projectMark: SessionProjectMark | undefined = membership ? {
    projectId: membership.projectId,
    title: summary?.title ?? membership.projectTitle,
    status: summary?.status ?? membership.projectStatus,
    taskCounts: summary?.taskCounts,
    runningCount: summary?.buckets.running ?? 0,
  } : undefined;
  const before = sessionEntries.get(session) as (T & { kind: 'session'; projectMark?: SessionProjectMark }) | undefined;
  if (before && sameMark(before.projectMark, projectMark)) return before;
  const entry: SessionProjectEntry<T> = projectMark
    ? { ...session, kind: 'session', projectMark }
    : { ...session, kind: 'session' };
  sessionEntries.set(session, entry);
  return entry;
}

/** What a project row is worked out with: `sessionProjectListing`'s options, as far as one row reads them. */
export type SessionProjectRowOptions<T> = {
  now?: number;
  runnerOffline?: boolean;
  contentSessions?: readonly T[];
  sessionCounts?: ReadonlyMap<string, number>;
  line: (session: T) => SessionProjectLine;
} & FolderSessionReadings<T>;

/** Where `GET /sessions/listing` placed a project's entry (docs/session-list-scale-design.md §3.2): a list
 *  read a page at a time holds none of the members the entry stands for, so the server says where it goes,
 *  when it last spoke and how many it holds. */
export interface SessionProjectPlacement {
  placedAt: string;
  spokeAt: string;
  memberCount: number;
  /** Whether a member it holds runs / has a background job moving, which the list holds no row to read off. */
  running?: boolean;
  jobs?: boolean;
}

/**
 * One project's row: `members` are the sessions it holds here as far as the list has them. A list that
 * holds them all (`sessionProjectListing`) places the row by them; a list read a page at a time passes
 * the server's `placed` instead, and the members it knows of — the coordinator and the members waiting on
 * you here — say what the row reads.
 */
export function sessionProjectRow<T extends SessionProjectSession>(
  projectId: string,
  members: readonly T[],
  coordinator: T | null,
  summary: SidebarProject | undefined,
  opts: SessionProjectRowOptions<T>,
  placed?: SessionProjectPlacement,
): SessionProjectRow<T> {
  const content = opts.contentSessions ? [...new Map([
    ...opts.contentSessions.filter((session) => session.projectMembership?.projectId === projectId),
    ...members,
  ].map((session) => [session.id, session])).values()] : [...members];
  const membership = [...members, ...(coordinator ? [coordinator] : []), ...content]
    .find((session) => session.projectMembership?.projectId === projectId)?.projectMembership ?? null;
  const lines = new Map(content.map((session) => [session.id, opts.line(session)]));
  const coordinatorLine = coordinator ? (lines.get(coordinator.id) ?? opts.line(coordinator)) : null;
  const waiting = content.filter((session) => lines.get(session.id)?.tone === 'approval');
  waiting.sort((a, b) => {
    const left = waitingInstant(a);
    const right = waitingInstant(b);
    if (left !== right) {
      if (!Number.isFinite(left)) return 1;
      if (!Number.isFinite(right)) return -1;
      return left - right;
    }
    return a.id.localeCompare(b.id);
  });
  const now = opts.now ?? Date.now();
  const fuse = summary?.fuse;
  const pause: ProjectRowPause | null = fuse?.paused && fuse.episodeId ? { kind: 'fuse', episodeId: fuse.episodeId }
    : summary?.pausedAt ? { kind: 'owner' } : null;
  const runningNow = summary?.buckets.running ?? 0;
  const coordinatorEnded = !!summary?.pausedAt && summary.pausedReason === 'COORDINATOR_ENDED';
  // Read off `retryAt`, never `waitingOn`: a failed coordinator with only a scheduled wake-up is failed. A
  // server that sends no session facts marks nothing.
  const coordinatorDown = !coordinatorEnded && coordinator?.released === true && !coordinator.endReason
    && coordinator.lastTurnOutcome === 'FAILED'
    ? (coordinator.retryAt ? 'retrying' as const : 'failed' as const) : null;
  const pausedLine: SessionProjectLine | null = fuse?.paused
    ? { text: SESSION_PROJECT_COPY.pausedAtLimit(fuse.observed, fuse.limit), tone: 'warning', glyph: 'pause' }
    : coordinatorEnded
      ? { text: SESSION_PROJECT_COPY.pausedCoordinatorEnded, tone: 'warning', glyph: 'pause' }
    : summary?.pausedAt
      ? { text: runningNow > 0 ? SESSION_PROJECT_COPY.pausedRuns(runningNow) : SESSION_PROJECT_COPY.pausedAgo(elapsedLabel(summary.pausedAt, now)), tone: 'paused', glyph: 'pause' }
      : null;
  const landing = sessionProjectLandingLine(
    summary?.integration, opts.now ?? Date.now(), mainBranchName(summary?.mainBranch));
  let line: SessionProjectLine;
  let target: SessionProjectRow<T>['target'];
  if (coordinatorLine?.tone === 'approval') {
    line = coordinatorLine;
    target = { kind: 'session', id: coordinator!.id };
  } else if (waiting.length) {
    const lead = waiting[0];
    line = { text: SESSION_PROJECT_COPY.waitingSession(lines.get(lead.id)!.text, lead.title ?? ''), tone: 'approval' };
    target = { kind: 'session', id: lead.id };
  } else if (pausedLine) {
    line = pausedLine;
    target = coordinator ? { kind: 'session', id: coordinator.id } : { kind: 'project', id: projectId };
  } else if (coordinatorDown) {
    line = coordinatorDown === 'failed'
      ? { text: SESSION_PROJECT_COPY.coordinatorFailed, tone: 'failed' }
      : { text: SESSION_PROJECT_COPY.coordinatorRetrying, tone: 'preview' };
    target = { kind: 'session', id: coordinator!.id };
  } else if (coordinator && summary?.attention?.coordinatorItems) {
    const held = summary.attention.coordinatorItems;
    const copy = SESSION_PROJECT_COORDINATOR_COPY[held.leadKind];
    line = { text: [copy, elapsedLabel(held.oldestWaitingSince, opts.now ?? Date.now())].filter(Boolean).join(' · '), tone: 'running' };
    target = { kind: 'session', id: coordinator.id };
  } else if (coordinator && coordinatorLine && !opts.runnerOffline && opts.motion(coordinator) === 'spinner') {
    line = coordinatorLine;
    target = { kind: 'session', id: coordinator.id };
  } else if (landing) {
    line = landing;
    target = coordinator ? { kind: 'session', id: coordinator.id } : { kind: 'project', id: projectId };
  } else if (coordinatorLine) {
    line = coordinatorLine;
    target = { kind: 'session', id: coordinator!.id };
  } else {
    line = { text: SESSION_PROJECT_COPY.noCoordinator, tone: 'preview' };
    target = { kind: 'project', id: projectId };
  }
  const latest = members.length
    ? members.reduce((newest, session) => instant(session.listedAt ?? session.createdAt) > instant(newest.listedAt ?? newest.createdAt) ? session : newest)
    : null;
  // `latest` places and dates the row (contracts/session-list-order.fixtures.json); the member that spoke last is
  // carried as its liveness clock, which nothing orders or dates by.
  const spoke = members.length
    ? members.reduce((newest, session) => instant(session.lastTurnAt ?? session.createdAt) > instant(newest.lastTurnAt ?? newest.createdAt) ? session : newest)
    : null;
  const motions = opts.runnerOffline ? [] : members.map(opts.motion);
  const needsYou = members.some((session) => lines.get(session.id)?.tone === 'approval')
    || coordinatorDown === 'failed'
    || coordinatorEnded;
  // A member with a background job in flight runs here too (the server's `jobs`, an older server's breathing row).
  const running = motions.some((motion) => motion !== null) || (!opts.runnerOffline && !!(placed?.running || placed?.jobs));
  const listedAt = placed?.placedAt ?? latest?.listedAt ?? latest?.createdAt ?? null;
  return {
    id: projectId,
    projectId,
    title: summary?.title ?? membership?.projectTitle ?? SESSION_PROJECT_COPY.untitled,
    status: summary?.status ?? membership?.projectStatus ?? 'OPEN',
    members: [...members],
    sessionCount: Math.max(
      new Set([...content.map((session) => session.id), ...(coordinator ? [coordinator.id] : [])]).size,
      opts.sessionCounts?.get(projectId) ?? 0,
      placed?.memberCount ?? 0,
    ),
    coordinator,
    folderId: coordinator?.folderId ?? null,
    pinnedAt: coordinator?.pinnedAt ?? null,
    lastTurnAt: placed?.spokeAt ?? spoke?.lastTurnAt ?? spoke?.createdAt ?? null,
    listedAt,
    createdAt: coordinator?.createdAt ?? latest?.createdAt ?? listedAt,
    needsYou,
    running,
    indicator: needsYou ? 'needs-you' : running ? 'running' : null,
    coordinatorDown,
    line,
    target,
    taskCounts: summary?.taskCounts,
    runningCount: summary?.buckets.running ?? motions.filter((motion) => motion === 'spinner').length,
    startedAt: summary?.startedAt ?? null,
    pause,
  };
}
