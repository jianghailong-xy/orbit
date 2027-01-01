import { lazy, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  SessionLifecycleState,
  type ProjectIntegrationSettings,
  type ProjectSettingChangeView,
  type ProjectListIntegration,
  type ProjectListCoordinatorActivity,
  type TaskIntegrationView,
  type TaskSignInHold,
  type TaskRunReason,
  type TaskStatus,
} from '@orbit/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PlusOutlined } from '@ant-design/icons';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, api, restoreSession } from '../api';
import {
  ProjectAcceptanceCard,
  type AcceptanceCriterionItem,
} from '../components/ProjectAcceptanceCard';
import { ProjectBlockersCard, type ProjectBlockers } from '../components/ProjectBlockers';
import { CoordinatorQuestions } from '../components/CoordinatorQuestionCard';
import { WaitingOnYouTaskBadge } from '../components/OwnerRequestCard';
import { TaskSignInHoldNote } from '../components/TaskSignInHold';
import { TaskAccountHoldLine } from '../components/TaskAccountHold';
import type { TaskAccountHold } from '../lib/accountHealth';
import { LazyBoundary } from '../components/ErrorBoundary';
import { ProjectLandingsButton, ProjectLatestLanding } from '../components/ProjectLandings';
import { ProjectPromotionSlot } from '../components/ProjectMergeStrip';
import { ProjectReadyToRun } from '../components/ProjectReadyToRun';
import { ProjectChainProgress } from '../components/ProjectChainProgress';
import {
  ProjectCoordinatorCard,
  type CoordinatorAction,
  type CoordinatorCardLayout,
} from '../components/ProjectCoordinatorCard';
import { BranchMark, ProjectIntegrationLine } from '../components/ProjectIntegrationLine';
import { ProjectOpenItems, useOpenDoneRequest } from '../components/ProjectProgressStatus';
import { ProjectDoneDialog } from '../components/ProjectSettlementCard';
import { ProjectRunSettings } from '../components/ProjectRunSettings';
import { ProjectStartDialog } from '../components/StartProjectCard';
import { ProjectCrossingsCard } from '../components/ProjectCrossingsCard';
import { ProjectGoalCard } from '../components/ProjectGoalCard';
import { ProjectPageBlock } from '../components/ProjectPageBlocks';
import { ProjectShareControls } from '../components/ProjectShareControls';
import { ProjectSections } from '../components/ProjectSections';
import {
  BucketMeter,
  Glyph,
  PANORAMA_BUCKETS,
  ProjectPanoramaHeader,
  panoramaBucketValue,
  type ProjectPanoramaBuckets,
} from '../components/ProjectPanoramaHeader';
import {
  PROJECTS_PHONE_QUERY,
  ProjectsToolbar,
  type ProjectFilter,
  type OpenProjectView,
  type ProjectsTab,
} from '../components/ProjectsToolbar';
import { ProjectsBrief } from '../components/ProjectsBrief';
import { briefRestOf, type BriefRest } from '../lib/projectsBrief';
import { encodeId, routeId } from '../lib/idCodec';
import { START_PROJECT_INTENT, projectStarted } from '../lib/projectStart';
import { MD } from '../components/Transcript';
import { markdownToPlainText } from '../lib/markdownText';
import { firstOpenableWorkspace, workspaceRunnerId } from '../lib/workspaceOrder';
// The one relative-time spelling this app already exports. A row that says "3h ago" and a runner
// page that says "3h ago" should not be two functions that agree by coincidence.
import { ago } from '../lib/runnerEngines';
// The compact span the watch cards already spell — "3m", "3h 20m" — reused so a task row
// saying how long its checks have been running reads the same as every other elapsed time here.
import { formatSpan } from '../lib/watches';
import {
  attentionChipOf,
  integrationChipOf,
  projectAttentionSections,
  projectIsWorking,
  type ProjectAttentionSummary,
} from '../lib/projectAttention';
import {
  projectCoordinatorStatusQuery,
  projectsPath,
  projectsQueryKey,
  runnersQuery,
  workspacesQuery,
} from '../lib/queries';
import { useMayWork, useTeam } from '../lib/accounts';
import { useListScope } from '../lib/listScope';
import type { WorkAccess } from '../lib/teamAccount';
import { PageAccountChip } from '../components/accounts/AccountMark';
import { AnsweredBy, answersToMe, useDeciderOf, WorkAccessMenu, type WorkRef } from '../components/accounts/WorkInCharge';
import { InCharge, MineTeam, WorkLine } from '../components/accounts/WorkVisibility';
import { type TaskDependencyGraphResponse } from '../lib/taskDependencyGraph';
import { scheduledStart } from '../lib/taskSchedule';
import { ProjectTasksGraph } from '../components/ProjectTasksGraph';
import { ProjectTaskLink } from '../components/ProjectTaskLink';
import { ProjectReopenRow } from '../components/ProjectReopenCard';
import { Alert } from '../components/ui/Alert';
import { Badge, type BadgeProps } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { changeCopy } from '../lib/coordinatorWorkspace';
import {
  CoordinatorChangeDialog,
  coordinatorSessionPath,
  newCoordinatorPath,
  replaceProjectCoordinator,
  type CoordinatorResult,
} from '../components/CoordinatorChange';
import { Dialog } from '../components/ui/Dialog';
import { ReplaceCoordinatorDialog } from '../components/ReplaceCoordinatorDialog';
import { Empty } from '../components/ui/Empty';
import { type MenuItem } from '../components/ui/Menu';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import '../components/ui/List.css';
import '../components/ui/Typography.css';
import { useOpenProjectTask } from '../lib/projectTaskRoute';
import { useToast } from '../lib/toast';
import { useMediaQuery } from '../lib/useMediaQuery';
import {
  updateProjectStatus,
  doneProvenance,
  projectDoneCopy,
  type ProjectDerivedDone,
  type CriterionMovedOut,
  type ProjectDoneDocument,
} from '../lib/projectDone';
import { useProjectIntegration } from '../lib/pollOwner';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../components/ui/Tooltip';
import { useLocale } from '../lib/locale';
import { localizedAgo } from '../lib/cardAgo';
import { formatUiNumber } from '@orbit/shared';
import { t as englishT, type createTranslator, type PlainMessageKey } from '@orbit/shared';
import { useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// The panel a task opens in over this page — TaskDetailPanel, and the transcript and editors it
// draws — is needed only once a task is open, so it is not on the page's own import path: the
// arrangement the task graph already has (ProjectTasksGraph), for the same reason.
const LazyProjectTaskPanel = lazy(async () => {
  const module = await import('../components/ProjectTaskPanel');
  return { default: module.ProjectTaskPanel };
});

// Re-exported, not re-implemented: reading a stored instant on the viewer's wall clock belongs to
// lib/taskSchedule, shared with the task panel's own Start at editor. This page keeps the name it
// has always exported so the rows and the tests over them import it from one place.
export { scheduledStart };
// Declared beside the other shared reads (the sidebar asks for the same Open entry); still exported
// from here, where the page's tests and readers have always found them.
export { projectsPath, projectsQueryKey };

interface Project extends WorkAccess {
  id: string;
  title: string;
  status: 'OPEN' | 'DONE' | 'CANCELLED';
  goal?: string | null;
  createdAt: string;
  updatedAt: string;
  _count: { tasks: number };
  /** Where the project's work stands, from the endpoint's own grouped aggregate. This — not
   *  `_count.tasks`, which counts settled work alongside the rest — is what sections and orders
   *  the list; see lib/projectAttention. */
  buckets: ProjectPanoramaBuckets;
  /** The most recent write to any of its tasks, or null on a project that has none yet. */
  lastActivityAt: string | null;
  /** Open blocker ownership: the durable signal for whether a person must act next. */
  attention: ProjectAttentionSummary;
  /** Where this project's finished work lands, when anybody has decided (§7.1 V1). Absent on a
   *  server that predates the field, null on a project that has not decided and not integrated. */
  integration?: ProjectListIntegration | null;
  coordinatorActivity?: ProjectListCoordinatorActivity | null;
  doneBy?: 'OWNER' | 'DERIVED' | null;
  doneById?: string | null;
  doneAt?: string | null;
  acceptedGaps?: readonly Record<string, unknown>[] | null;
}

/** One stated criterion, plus the two facts the server offers about the work filed under it.
 *
 *  `satisfied` is ABSENT for a criterion the derivation did not answer for — an omission rather
 *  than a `false`, because "nobody answered" and "the clauses do not hold" are different states.
 *  `landing` is always present and has no third value: `UNKNOWN` means no merge receipt proves
 *  the work reached the default branch, which is the absence of evidence and never a finding that
 *  the work is absent (see the server's `project-criterion-landing`, which omits `NOT_LANDED`
 *  from its type on purpose). */
interface ProjectCriterionStanding extends AcceptanceCriterionItem {
  satisfied?: boolean;
  landing: 'LANDED' | 'UNKNOWN';
}

/** What GET /projects/:id adds to a row: the long-form fields the list deliberately omits, plus
 *  the server's grouped task tally. Statuses with no tasks are absent from `tasksByStatus`
 *  entirely (the server serves only a status it holds a count above zero for), so an empty object
 *  means "no tasks", not "counts unavailable" —
 *  the FIELD being absent is what means that, which is why the cancel question below states a
 *  number only when it is present. */
interface ProjectDetail extends Omit<Project, 'integration'> {
  instructions?: string | null;
  tasksByStatus?: Record<string, number>;
  /** How many of its tasks may be in flight at once, in How it runs. Already in the payload — the
   *  endpoint reads the project with `include`, so every scalar column comes back. A read may still
   *  carry `coordinatorEnabled` for installed clients; nothing here reads it. */
  maxConcurrentTasks: number;
  /** The revision every write of the authorization set is fenced against. A `bigint` column, and a
   *  decimal STRING on the wire (main.ts gives BigInt a `toJSON`), which is also how the DTO wants
   *  it back: `expectedConfigRevision` is compared as text, never parsed. */
  configRevision: string;
  /** When the project was started, or null for one nobody has started (`projectStarted`). */
  startedAt?: string | null;
  /** When its owner paused it, or null: while set, nothing starts or merges by itself. */
  pausedAt?: string | null;
  /** The project's stated criteria, carrying settlement and landing per criterion. The acceptance
   *  card draws its rows from this same document; the status press reads it for the evidence it
   *  puts in front of somebody about to claim the goal is met. */
  acceptanceCriteriaItems?: ProjectCriterionStanding[];
  /** Every open blocker and the latest resolved ones. Absent from a server that predates the read. */
  blockers?: ProjectBlockers;
  /** The settings half of this project's integration line, which the document already carries
   *  (§1.4's one exception to keeping the new reads out of it). What the QUEUE is doing is the
   *  separate `GET /projects/:id/integration`; this is only how the page knows which branch a
   *  criterion landed on, and whether there is a branch at all.
   *
   *  Same key as the row's `integration`, and deliberately not the same shape: the list states
   *  which line a project lands on in one object a page of sixty rows can carry (§7.1 V1), while
   *  this document states the whole setting — the check command, the lock, the escalation window.
   *  `Omit` above rather than an override, because two reads that answer different questions under
   *  one name is what the two endpoints do, and a type that picked one of them would be describing
   *  the other endpoint's payload. */
  integration?: ProjectIntegrationSettings;
  derivedDone?: ProjectDerivedDone;
  /** The criteria this project moved out to a follow-up (board 02 G). */
  criteriaMovedOut?: readonly CriterionMovedOut[];
  /** The coordinator's and the owner's landing-check history, newest first (§12.15 P-R1). */
  settingChanges?: ProjectSettingChangeView[];
}

export const STATUS_COLOR: Record<Project['status'], string> = {
  OPEN: 'blue',
  DONE: 'green',
  CANCELLED: 'default',
};

/** The status in words, as catalog keys: `t(STATUS_LABEL[status])`. */
export const STATUS_LABEL = {
  OPEN: 'common.statusOpen',
  DONE: 'common.statusCompleted',
  CANCELLED: 'common.statusCancelled',
} as const satisfies Record<Project['status'], string>;

/** The status as a list row's tag, in the wire's own spelling in English. */
const STATUS_TAG = {
  OPEN: 'projects.projectStatusTagOpen',
  DONE: 'projects.projectStatusTagDone',
  CANCELLED: 'projects.projectStatusTagCancelled',
} as const satisfies Record<Project['status'], string>;

const TASK_STATUS_TAG: Partial<Record<string, PlainMessageKey>> = {
  OPEN: 'projects.projectTaskStatusTagOpen',
  IN_PROGRESS: 'projects.projectTaskStatusTagInProgress',
  DONE: 'projects.projectTaskStatusTagDone',
  CANCELLED: 'projects.projectTaskStatusTagCancelled',
  FAILED: 'projects.projectTaskStatusTagFailed',
};

/** A task's status as its row's tag. A status this client does not know keeps its own spelling. */
export function taskStatusTag(status: string, t: TranslateFn = englishT): string {
  const key = TASK_STATUS_TAG[status];
  return key ? t(key) : status;
}

/** The tag colours above (and the work and landing tags below), as a status label's tone, here and on
 *  a public project page. The names stay the replaced tag's; `processing` is the blue the tone calls
 *  `info`. */
const TAG_TONE: Readonly<Record<string, NonNullable<BadgeProps['tone']>>> = {
  default: 'default',
  processing: 'info',
  success: 'success',
  warning: 'warning',
  error: 'error',
  blue: 'blue',
  green: 'green',
  orange: 'orange',
  red: 'red',
  gold: 'gold',
  purple: 'purple',
};
export const tagTone = (color: string) => TAG_TONE[color] ?? 'default';

// Row text, not the full field — a task's acceptance criteria runs far past what a list row should
// show. Read only by the detail page's task rows now: the projects list truncates its goal with
// the box instead (see .project-row-goal), a cut that does not depend on how wide each character
// happens to be, and so gives every row of that list the same height.
const ROW_EXCERPT_LENGTH = 180;

function excerpt(text: string | null | undefined, empty: string): string {
  const trimmed = text?.trim();
  if (!trimmed) return empty;
  return trimmed.length > ROW_EXCERPT_LENGTH ? `${trimmed.slice(0, ROW_EXCERPT_LENGTH)}…` : trimmed;
}

/** The URL owns the lifecycle view so a refresh, shared link, or trip through project detail does
 *  not silently reset terminal history to Open. Unknown values fail closed to the default view. */
export function projectFilterFromStatusParam(value: string | null): ProjectFilter {
  return value === 'DONE' || value === 'CANCELLED' ? value : 'OPEN';
}

/** The OPEN response has three client-side views. Unknown URL values fail to the inclusive one. */
export function projectOpenViewFromParam(value: string | null): OpenProjectView {
  return value === 'RUNNING' || value === 'READY' ? value : 'ALL';
}

/**
 * Whether an OPEN project belongs in one of the operational views.
 *
 * This reads execution facts, not the attention lane. A quiet run still IS running even though it
 * moves into Needs attention, and must remain findable from Running. Running wins when a project
 * also has ready tasks, keeping the two narrower views mutually exclusive.
 */
export function matchesOpenProjectView(
  project: Pick<Project, 'status' | 'buckets' | 'integration' | 'coordinatorActivity'>,
  view: OpenProjectView,
): boolean {
  if (project.status !== 'OPEN') return false;
  const working = projectIsWorking(project);
  if (view === 'RUNNING') return working;
  if (view === 'READY') return !working && project.buckets.ready > 0;
  return true;
}

/** Which view of the OPEN projects the URL asks for. The Brief is the clean default; Running and
 *  Ready are narrowings of All projects, so either one names All projects too. */
export function projectsTabFromParams(params: URLSearchParams): ProjectsTab {
  if (params.get('tab') === 'all') return 'ALL';
  return projectOpenViewFromParam(params.get('view')) === 'ALL' ? 'BRIEF' : 'ALL';
}

/** The Brief's rest-line filter on All projects. Unknown values fail to no filter. */
export function projectsRestFromParam(value: string | null): BriefRest | null {
  return value === 'moved' || value === 'quiet' ? value : null;
}

/** Browser route for one visible collection. Open's Brief is the clean default; every narrowing is
 *  explicit so refresh, shared links and a trip through project detail preserve it. */
export function projectsRoutePath(
  filter: ProjectFilter,
  openView: OpenProjectView = 'ALL',
  tab: ProjectsTab = 'BRIEF',
  rest: BriefRest | null = null,
): string {
  if (filter !== 'OPEN') return `/projects?status=${filter}`;
  if (openView !== 'ALL') return `/projects?view=${openView}`;
  if (tab === 'BRIEF') return '/projects';
  return rest ? `/projects?tab=all&rest=${rest}` : '/projects?tab=all';
}

/** Only list routes this page itself can have written are accepted from navigation state. */
export function projectsReturnPath(state: unknown): string {
  const candidate = (state as { projectsReturnTo?: unknown } | null)?.projectsReturnTo;
  const allowed = [
    projectsRoutePath('OPEN'),
    projectsRoutePath('OPEN', 'ALL', 'ALL'),
    projectsRoutePath('OPEN', 'ALL', 'ALL', 'moved'),
    projectsRoutePath('OPEN', 'ALL', 'ALL', 'quiet'),
    projectsRoutePath('OPEN', 'RUNNING'),
    projectsRoutePath('OPEN', 'READY'),
    projectsRoutePath('DONE'),
    projectsRoutePath('CANCELLED'),
  ];
  return typeof candidate === 'string' && allowed.includes(candidate)
    ? candidate
    : projectsRoutePath('OPEN');
}

/** Where the detail page's "← Back" goes back to: the page that opened it when that page said
 *  so (a workspace's project panel stamps `returnTo`), else the list route above. Only an
 *  in-app path is taken — one leading slash, so it cannot become a protocol-relative URL. */
export function projectDetailBackPath(state: unknown): string {
  const returnTo = (state as { returnTo?: unknown } | null)?.returnTo;
  return typeof returnTo === 'string' && /^\/(?![/\\])/.test(returnTo)
    ? returnTo
    : projectsReturnPath(state);
}

/**
 * Whether one project answers what was typed in the search box.
 *
 * Client-side on purpose: an owner has tens of projects, all of them already on this page, so a
 * round trip per keystroke would buy nothing. Title AND goal, because the goal is what a project
 * is actually recognised by once titles start to look alike.
 *
 * The goal is matched with its Markdown REMOVED, so what is searched is what the row displays: a
 * goal written as `**Ship** the new site` has to be found by "ship the new site", which the source
 * text does not contain. Blank search matches everything — an empty box is not a filter.
 */
export function matchesProjectSearch(
  project: Pick<Project, 'title' | 'goal'>,
  search: string,
): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  if (project.title.toLowerCase().includes(needle)) return true;
  return markdownToPlainText(project.goal).toLowerCase().includes(needle);
}

/**
 * Which empty this is — or null, when the list has rows to show.
 *
 * The two are different situations and must not share an action. An empty default Open inbox still
 * offers creation. A search miss needs its query cleared, an empty operational view needs a way
 * back to All, and an empty terminal-history view needs a way back to current work. Since lifecycle
 * requests are status-scoped, none of these states may claim that the account has no projects at all.
 */
export function projectsEmptyKind(
  loadedCount: number,
  visibleCount: number,
  filter: ProjectFilter,
  search: string,
): 'none' | 'no-match' | null {
  if (visibleCount > 0) return null;
  return loadedCount === 0 && filter === 'OPEN' && search.trim() === '' ? 'none' : 'no-match';
}

/** What the no-match empty says: whichever narrowing is responsible, named back to the reader. The
 *  search wins when both are on, because it is the one that was just typed. */
export function noMatchDescription(
  filter: ProjectFilter,
  search: string,
  openView: OpenProjectView = 'ALL', t: TranslateFn = englishT,
): string {
    const term = search.trim();
  if (filter === 'DONE') return term ? t('projects.projectNoMatchCompleted', { term }) : t('projects.projectNoneCompleted');
  if (filter === 'CANCELLED') return term ? t('projects.projectNoMatchCancelled', { term }) : t('projects.projectNoneCancelled');
  if (openView === 'RUNNING') return term ? t('projects.projectNoMatchRunning', { term }) : t('projects.projectNoneRunning');
  if (openView === 'READY') return term ? t('projects.projectNoMatchReady', { term }) : t('projects.projectNoneReady');
  return term ? t('projects.projectNoMatchOpen', { term }) : t('projects.projectNoneOpen');
}

/** The age display and the server facts advance together while the index stays open. */
export const PROJECTS_REFRESH_MS = 60_000;

/** Index of the signed-in user's projects. Open work is routed into next-action lanes; Completed
 *  and Cancelled are separate, flat history views ordered by latest activity. */
export function ProjectsPage() {
  const { t, resolved } = useLocale();
  const decidedBy = useDecidedBy();
  // Both lifecycle and the OPEN operational view are navigation state: either selection must
  // survive refresh and a visit to one of its project details. Open/All stays the clean URL.
  const [statusParams, setStatusParams] = useSearchParams();
  const filter = projectFilterFromStatusParam(statusParams.get('status'));
  const openView = filter === 'OPEN'
    ? projectOpenViewFromParam(statusParams.get('view'))
    : 'ALL';
  // Brief or All projects, for the OPEN scope only; History is always a list.
  const tab = projectsTabFromParams(statusParams);
  const brief = filter === 'OPEN' && tab === 'BRIEF';
  // The Brief's rest line opens All projects narrowed to one half of it.
  const rest = filter === 'OPEN' && tab === 'ALL' && openView === 'ALL'
    ? projectsRestFromParam(statusParams.get('rest'))
    : null;
  const setFilter = (nextFilter: ProjectFilter) => {
    setStatusParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('view');
        next.delete('tab');
        next.delete('rest');
        if (nextFilter === 'OPEN') next.delete('status');
        else next.set('status', nextFilter);
        return next;
      },
      { replace: true },
    );
  };
  const setOpenView = (nextView: OpenProjectView) => {
    setStatusParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('status');
        next.delete('rest');
        if (nextView === 'ALL') {
          next.delete('view');
          next.set('tab', 'all');
        } else {
          next.set('view', nextView);
          next.delete('tab');
        }
        return next;
      },
      { replace: true },
    );
  };
  const setTab = (nextTab: ProjectsTab) => {
    setStatusParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('status');
        next.delete('view');
        next.delete('rest');
        if (nextTab === 'ALL') next.set('tab', 'all');
        else next.delete('tab');
        return next;
      },
      { replace: true },
    );
  };
  const [search, setSearch] = useState('');
  const [whose, setWhose] = useListScope('projects');
  const team = useTeam();
  const mayWork = useMayWork();
  const navigate = useNavigate();
  const workspaces = useQuery(workspacesQuery());
  const runners = useQuery(runnersQuery());
  const projects = useQuery({
    queryKey: projectsQueryKey(filter, whose),
    meta: { entities: ['project', 'task', 'session'] },
    queryFn: () => api<Project[]>(projectsPath(filter, whose)),
    // Task writes and blocker ownership are server facts. Advancing only the local clock would
    // eventually label a still-active project quiet, so refresh the evidence at the same cadence.
    refetchInterval: PROJECTS_REFRESH_MS,
  });
  const matches = useMemo(
    () => (projects.data ?? []).filter((p) => matchesProjectSearch(p, search)),
    [projects.data, search],
  );
  // Stable scope tallies, independent of the search box and current tab. These are PROJECT
  // counts, never task-bucket sums. The same raw predicate drives the tabs and the rows, so a
  // project cannot advertise itself under a tab that will not show it.
  const runningCount = useMemo(
    () => (projects.data ?? []).filter((p) => matchesOpenProjectView(p, 'RUNNING')).length,
    [projects.data],
  );
  const readyCount = useMemo(
    () => (projects.data ?? []).filter((p) => matchesOpenProjectView(p, 'READY')).length,
    [projects.data],
  );
  // Search first, then the operational scope, then attention routing. A quiet running project is
  // still selected by Running, but projectAttentionSections can correctly put it under Needs
  // attention inside that result instead of making its execution fact disappear.
  // ONE instant for the whole render, rather than one clock read per row: badges and lane
  // classification cannot disagree at a day boundary. Advance it only AFTER a successful
  // projects refresh, so a network failure freezes the age instead of turning stale evidence
  // into a false quiet-work alert.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (projects.dataUpdatedAt > 0) setNow(Date.now());
  }, [projects.dataUpdatedAt]);
  const visibleMatches = useMemo(
    () => filter === 'OPEN'
      ? matches.filter((project) =>
          matchesOpenProjectView(project, openView)
          && (rest === null || briefRestOf(project, now) === rest))
      : matches,
    [filter, matches, openView, rest, now],
  );
  // Classification and badges share the same instant. The lanes are deliberately recomputed on
  // every render: crossing the one-day quiet threshold changes not just a chip but WHERE the row
  // belongs, and memoising only on the payload would leave those two surfaces disagreeing.
  const sections = projectAttentionSections(visibleMatches, now, t);
  // Open is an attention router and keeps its five next-action lanes. Terminal filters already
  // name their lifecycle state in the toolbar, so they reuse the completed comparator but render
  // as one flat history list — no second "Completed" heading or fold beneath the selected tab.
  const displayedSections = filter === 'OPEN'
    ? sections.filter((section) => section.key !== 'completed')
    : sections
        .filter((section) => section.key === 'completed')
        .map((section) => ({
          ...section,
          // Distinct keys prevent one terminal view from inheriting any local section state from
          // the other. The title is invisible chrome but remains the section's accessible name.
          key: filter === 'DONE' ? 'completed' : 'cancelled',
          title: filter === 'DONE' ? t('projects.projectSectionCompletedProjects') : t('projects.projectSectionCancelledProjects'),
          defaultCollapsed: false,
          hideHeader: true,
        }));
  // Read once for the whole list rather than per row: every row asks the same question of the
  // same viewport. False under `renderToStaticMarkup`, which is the desktop answer — see
  // useMediaQuery.
  const phone = useMediaQuery(PROJECTS_PHONE_QUERY);
  const empty = projectsEmptyKind(
    projects.data?.length ?? 0,
    visibleMatches.length,
    filter,
    search,
  );
  const toast = useToast();
  // A Brief row's coordinator door: the same resolve-or-create POST every other door sends.
  const openCoordinatorFromBrief = (projectId: string, intent: string | null) => {
    openProjectCoordinator(projectId).then(
      (result) => navigate(
        intent
          ? coordinatorIntentPath(result.sessionId, intent)
          : coordinatorSessionPath(result.sessionId),
      ),
      (error: unknown) => toast.error(
        t('projects.projectCoordinatorOpenFailed'),
        error instanceof Error ? error.message : undefined,
      ),
    );
  };
  const onNewProject = () => {
    // BootGate normally leaves both lists warm. If a direct render reaches this page before they
    // settle, hand the decision back to DefaultLanding, which waits and follows this same chain.
    if (!workspaces.isFetched || !runners.isFetched) {
      navigate('/');
      return;
    }

    const runnerList = runners.data ?? [];
    // A workspace attached to an offline runner can still render its shell, but it cannot start
    // the coordinator conversation this entry promises. Treat it like no openable workspace and
    // send the reader to the existing runner guidance instead of a compose whose Send button is
    // disabled. This is intentionally narrower than DefaultLanding: ordinary browsing may open
    // an offline workspace, while starting a project requires a live conversation now.
    const onlineRunnerIds = new Set(
      runnerList.filter((runner) => runner.online === true).map((runner) => runner.id),
    );
    const first = workspaces.isSuccess
      ? firstOpenableWorkspace(
          workspaces.data.filter((workspace) => {
            const runnerId = workspaceRunnerId(workspace);
            return runnerId !== null && onlineRunnerIds.has(runnerId);
          }),
        )
      : undefined;
    if (first) {
      navigate(`/workspaces/${encodeId(first.id)}/new?intent=project`);
      return;
    }

    // Keep the no-workspace route identical to DefaultLanding: registration for a new account,
    // otherwise the first machine's Settings page.
    if (runnerList.length === 0) navigate('/runners/register');
    else navigate(`/settings/machines/${encodeId(runnerList[0].id)}`);
  };

  return (
    <div style={{ maxWidth: 900, margin: '0 auto' }}>
      {/* Above the loading/error branches, not inside the loaded one: the search box and the
          filter are how a slow or failed read is retried differently, and a toolbar that appears
          only once rows do would take the controls away exactly when they are needed. */}
      <ProjectsToolbar
        search={search}
        onSearchChange={setSearch}
        filter={filter}
        onFilterChange={setFilter}
        openView={openView}
        onOpenViewChange={setOpenView}
        runningCount={projects.data === undefined ? undefined : runningCount}
        readyCount={projects.data === undefined ? undefined : readyCount}
        onNewProject={mayWork ? onNewProject : undefined}
        tab={tab}
        onTabChange={setTab}
        openCount={filter === 'OPEN' ? projects.data?.length : undefined}
        whose={<MineTeam scope={whose} onChange={setWhose} />}
      />

      {brief && projects.data !== undefined ? (
        <ProjectsBrief
          projects={projects.data}
          matchingProjectIds={search.trim() ? new Set(matches.map((p) => p.id)) : undefined}
          checkedAt={projects.dataUpdatedAt}
          refreshFailed={projects.isError}
          onRetry={() => projects.refetch()}
          phone={phone}
          refreshMs={PROJECTS_REFRESH_MS}
          restPath={(half) => projectsRoutePath('OPEN', 'ALL', 'ALL', half)}
          onOpenCoordinator={openCoordinatorFromBrief}
        />
      ) : projects.isLoading ? (
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spinner aria-busy="true" />
        </div>
      ) : projects.isError ? (
        <Alert
          type="error"
          title={t('projects.projectListLoadFailed')}
          description={projects.error instanceof Error ? projects.error.message : undefined}
          action={
            <Button size="small" danger onClick={() => projects.refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : empty === 'none' ? (
        // An OPEN-scoped read cannot distinguish a new account from one whose whole history is
        // closed. Say only what this response proves, and keep the useful next action beside it.
        <Empty description={whose === 'team' ? `Nobody has shared an open project in ${team?.name} yet` : t('projects.projectNoneOpen')} style={{ marginTop: 48 }}>
          {mayWork && <Button variant="primary" icon={<PlusOutlined />} onClick={onNewProject}>
            {t('projects.projectNew')}
          </Button>}
        </Empty>
      ) : empty === 'no-match' ? (
        // The projects exist; this view is hiding them. No create CTA here — a project is not what
        // this reader is missing — just the sentence naming what narrowed the list, and the way
        // back out of it.
        <Empty description={noMatchDescription(filter, search, openView, t)} style={{ marginTop: 48 }}>
          <Button
            onClick={() => {
              if (search.trim()) {
                setSearch('');
                return;
              }
              // Both name the list of open projects, which is All projects, not the Brief.
              setOpenView('ALL');
            }}
          >
            {search.trim()
              ? t('projects.projectClearSearch')
              : filter === 'OPEN'
                ? t('projects.projectShowAllOpen')
                : t('projects.projectShowOpen')}
          </Button>
        </Empty>
      ) : (
        <>
        {rest ? (
          <div className="projects-rest-filter">
            <span>
              {rest === 'moved'
                ? t('projects.briefRestMovedBanner')
                : t('projects.briefRestQuietBanner')}
            </span>
            <Button size="small" variant="text" onClick={() => setOpenView('ALL')}>
              {t('projects.projectShowAllOpen')}
            </Button>
          </div>
        ) : null}
        <ProjectSections
          sections={displayedSections}
          renderProject={(p) => {
            // The same field the detail page renders as Markdown, degraded to the line it reads
            // as — a row that shows `## 现状缺口` or `**一个依赖字段都没有**` is showing source,
            // not a goal. Not sliced to a character count: how many rendered lines 180 characters
            // occupy depends on how much of them is CJK, which is what had these rows jumping
            // between one and three lines. The box truncates instead (see .project-row-goal).
            const goal = markdownToPlainText(p.goal) || t('projects.projectNoGoal');
            // What is WRONG with this row, past which section it landed in — how long it has been
            // quiet, or that it is finished and still open. Null on most rows, which is the point
            // (see attentionChipOf).
            const chip = attentionChipOf(p, now, t);
            // And where its finished work lands, when anybody has decided (see integrationChipOf).
            // A fact rather than a signal, so it sits after the reason and before the status.
            const line = integrationChipOf(p);
            return (
              <li
                className="orbit-list-item project-row"
                style={{ padding: '11px 10px' }}
              >
                {/* One link spanning the whole row — meta and count alike — so the entire row is a
                    single click and a single tab stop, rather than a title-sized target with dead
                    space either side. The short public id, never the raw UUID: the same spelling
                    every other link in the app is built with (see encodeId). */}
                <Link
                  to={`/projects/${encodeURIComponent(encodeId(p.id))}`}
                  state={{ projectsReturnTo: projectsRoutePath(filter, openView, 'ALL', rest) }}
                  className="project-row-link"
                >
                  <div className="project-row-main">
                    <div className="project-row-head">
                      <span className="project-row-title">{p.title}</span>
                      {chip ? (
                        <span className={`project-row-chip project-row-chip-${chip.tone}`}>
                          {chip.text}
                        </span>
                      ) : null}
                      {line ? (
                        <span className="project-row-line">
                          {line.branch ? <BranchMark /> : null}
                          {line.text}
                        </span>
                      ) : null}
                      {/* The selected terminal filter already says Completed or Cancelled, and an
                          Open phone gets the same answer from its lane. Keep the OPEN tag only on
                          desktop, where it is useful context and does not squeeze the title. */}
                      {filter === 'OPEN' && !phone ? (
                        <Badge tone={tagTone(STATUS_COLOR[p.status])}>{t(STATUS_TAG[p.status])}</Badge>
                      ) : null}
                      {p.status === 'DONE' ? (
                        <span className="project-row-done-provenance">{doneProvenance(p, t, decidedBy)}</span>
                      ) : null}
                    </div>
                    <div className="project-row-goal">{goal}</div>
                    <WorkLine work={p} scope={whose} />
                  </div>
                  <ProjectRowMeter buckets={p.buckets} />
                  {/* Furthest right, and the smaller of the two: when the project last moved is
                      what orders a list by attention, and how many tasks it holds is scale — kept
                      because a 6-blocked project and a 6,118-blocked one are not the same project,
                      and demoted because it was never the number to act on. */}
                  <div className="project-row-when">
                    <span className="project-row-activity">
                      {p.lastActivityAt ? localizedAgo(ago(p.lastActivityAt, now), t) : t('projects.projectNoActivity')}
                    </span>
                    <span className="project-row-count">
                      {t('projects.projectTaskTally', { count: p._count.tasks, n: formatUiNumber(p._count.tasks, resolved) })}
                    </span>
                  </div>
                  <InCharge work={p} />
                </Link>
              </li>
            );
          }}
        />
        </>
      )}
    </div>
  );
}

/**
 * Where one project's work stands, as a 6px bar and the exhaustive figures behind it.
 *
 * Everything about the buckets — which lanes, in what order, which shape and which token — comes
 * from `PANORAMA_BUCKETS`, the table the project page's own header is drawn from. Not copied:
 * imported, so a bucket that is amber there cannot be anything else here, and the meter is that
 * page's `BucketMeter` at a row's height rather than a second bar that agrees for now.
 *
 * COLOUR IS NOT CARRYING ANY OF THIS ALONE. Amber `--warning-solid` and neutral `--text-3` sit at
 * 2.32:1 and 2.94:1 against the row's background — below the 3:1 a non-text channel needs — so
 * each bucket brings its shape and its number too, and the bar, which has room for neither, spells
 * every lane into its `aria-label`.
 *
 * A bucket at zero draws no segment and prints no figure: this list is read to find the project
 * that is stuck, and a zero drawn as a hairline of colour is the value hardest to un-see.
 */
function ProjectRowMeter({ buckets }: { buckets: ProjectPanoramaBuckets }) {
  const { t, resolved } = useLocale();
  return (
    <div className="project-row-meter">
      <BucketMeter buckets={buckets} height={6} />
      {/* `aria-hidden` because the bar directly above already reads out every lane, named:
          this line is the same fact for the eye, and a screen reader should hear it once. The
          shape is what tells a reader which bucket a figure belongs to, and `title` names it for
          a pointer. */}
      <div className="project-row-buckets" aria-hidden="true">
        {PANORAMA_BUCKETS.filter((bucket) => panoramaBucketValue(buckets, bucket.key) > 0).map((bucket) => (
          <Tooltip key={bucket.key} content={t(bucket.label)} delay={TEXT_TOOLTIP_DELAY_MS}>
            <span>
              <Glyph shape={bucket.glyph} color={bucket.color} size={8} />
              <b>{formatUiNumber(panoramaBucketValue(buckets, bucket.key), resolved)}</b>
            </span>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}

/** One long-form field. Shown in full and with the author's own line breaks preserved. */
function Field({ label, text, empty }: { label: string; text?: string | null; empty: string }) {
  const body = text?.trim();
  return (
    <div style={{ marginBottom: 24 }}>
      <h5 className="orbit-typography">{label}</h5>
      {/* Instructions are written the way task descriptions are — headings, lists, fenced
          commands, and uploaded files/images — and are handed to a coordinator as a prompt, so
          render them with MD (with `breaks` to preserve hand-laid-out lines). */}
      {body ? (
        <MD breaks>{body}</MD>
      ) : (
        <div className="orbit-typography orbit-typography-secondary" style={{ marginBottom: 0 }}>
          {empty}
        </div>
      )}
    </div>
  );
}


/**
 * Delete one project, from the page that shows what is about to go.
 *
 * The server refuses this while anything still points at the project — its own tasks, or a session
 * a coordinator dispatched from one of its actions — and answers 409 with the sentence naming
 * which. That prose is the only thing the reader can act on, so the caller shows it verbatim
 * rather than deciding for itself what the refusal was about.
 */
export function deleteProject(projectId: string): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>(`/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
}

/** The three status writes this page offers, and the only writes to `project.status` a person has
 *  ever had short of the API or the CLI. */
type ProjectStatusPress = 'DONE' | 'CANCELLED' | 'OPEN';

/**
 * Write one project's own status.
 *
 * NOT a status picker, and the difference is the whole unit: since migration 0229 removed the
 * project acceptance judgment, nothing derives `DONE` and nothing refuses it, so this call records
 * a CLAIM the person is making rather than a fact the server checked. The confirmation each press
 * goes through is where that claim is put beside whatever evidence the server can actually offer;
 * a dropdown would read as filing a status the system already knew.
 */
export { updateProjectStatus } from '../lib/projectDone';

/** The two task statuses that END a task. FAILED is deliberately not one of them: it is a run's
 *  own conservative self-report that it stopped short, so the work under it is still outstanding —
 *  which is exactly what somebody abandoning the goal above it is being told. */
const SETTLED_TASK_STATUSES: ReadonlyArray<string> = ['DONE', 'CANCELLED'];

/** How much work is still outstanding under a project, from the tally the document already
 *  carries. Not `_count.tasks`, which counts finished work alongside the rest. */
function unfinishedTasks(byStatus: Record<string, number>): number {
  return Object.entries(byStatus)
    .filter(([status]) => !SETTLED_TASK_STATUSES.includes(status))
    .reduce((total, [, count]) => total + count, 0);
}

/** What the server can say about ONE criterion, in the order the two facts have to be read: what
 *  settled, then whether anything proves it landed. The landing half is never phrased as a finding
 *  about the work — there is no receipt, and that is all it says. */
function criterionFacts(criterion: ProjectCriterionStanding, t: TranslateFn = englishT): string {
  const settlement =
    criterion.satisfied === true
      ? t('projects.projectCriterionSettled')
      : criterion.satisfied === false
        ? t('projects.projectCriterionNotSettled')
        : t('projects.projectCriterionNoAnswer');
  const landing = criterion.landing === 'LANDED' ? t('projects.projectCriterionLandedReceipt') : t('projects.projectCriterionNoReceipt');
  return `${settlement} · ${landing}`;
}

/**
 * The evidence behind a "this goal is met" claim, per stated criterion and as a tally.
 *
 * BOTH facts, never just the first. `satisfied` is derived from work settling in each task's own
 * worktree and says nothing about the default branch, so a criterion can read settled while the
 * code implementing it is on nobody's `main` — which is exactly what happened to project
 * 34IUpy9PJxnqgJ6TGHP24 on 2026-09-05. Showing settlement alone would hand the reader the same
 * false green in a confirmation dialog, at the one moment they are deciding on it.
 *
 * The tally counts, and does not gate: a criterion with no receipt does not disable anything
 * below. The press is a claim a person is entitled to make on incomplete evidence; what they are
 * owed is the count, not a locked button.
 */
function CriteriaEvidence({ criteria }: { criteria: ProjectCriterionStanding[] }) {
  const { t } = useLocale();
  const settled = criteria.filter((c) => c.satisfied === true).length;
  const noReceipt = criteria.filter((c) => c.landing === 'UNKNOWN').length;
  return (
    <div className="project-status-evidence">
      <p className="project-status-evidence-tally">
        {t('projects.projectCriteriaEvidence', { count: criteria.length, settled: String(settled), noReceipt: String(noReceipt) })}
      </p>
      <ul>
        {criteria.map((c) => (
          <li key={c.id}>
            <span className="project-status-evidence-no">{c.ordinal}</span>
            <span className="project-status-evidence-text">
              {excerpt(markdownToPlainText(c.text), t('projects.projectNoCriterionText'))}
            </span>
            <span className="project-status-evidence-facts">{criterionFacts(c, t)}</span>
          </li>
        ))}
      </ul>
      <p className="project-status-evidence-note">
        {t('projects.projectCriteriaEvidenceNote')}
      </p>
    </div>
  );
}

/** Title and confirm label per press. Held together so the question a press asks and the verb it
 *  is answered with cannot drift apart. “Record” rather than “Mark”: `mark` reads as filing a
 *  status the system already knows, and everywhere else in this product a DONE is derived — this
 *  one place it is not, which is precisely why it has to say it is a record being made. */
const STATUS_PRESS = {
  DONE: {
    entry: 'projects.projectPressDoneEntry',
    ok: 'projects.projectPressDone',
    title: 'projects.projectPressDoneTitle',
    recorded: 'projects.projectPressDoneRecorded',
  },
  CANCELLED: {
    entry: 'projects.projectPressCancelEntry',
    ok: 'projects.projectPressCancel',
    title: 'projects.projectPressCancelTitle',
    recorded: 'projects.projectPressCancelRecorded',
  },
  OPEN: {
    entry: 'projects.projectPressReopenEntry',
    ok: 'projects.projectPressReopen',
    title: 'projects.projectPressReopenTitle',
    recorded: 'projects.projectPressReopenRecorded',
  },
} as const satisfies Record<ProjectStatusPress, Record<string, string>>;

/**
 * The account owner's own door onto `project.status`.
 *
 * It exists because the product reserves this write to the person and then shipped no way for them
 * to make it: a project whose every criterion was met sat OPEN for a day and was finally written
 * by an agent, which is the provenance the ledger now carries. Nothing here is offered to a
 * coordinator — a session is told this is not its call, and this button is on the screen the owner
 * is looking at.
 *
 * Three presses, and deliberately three different questions. DONE is the claim, so it is asked
 * with the evidence beside it. CANCELLED is a decision to stop pursuing the goal, which is not a
 * statement about whether it was met, so criteria have no place in it — what the reader needs is
 * how much unfinished work is filed under what they are abandoning. OPEN is the way back from
 * either, so it is asked once and asked plainly: friction on the correction path only strands
 * whoever pressed the wrong thing.
 */
function ProjectStatusActions({
  projectId,
  project,
  press,
  onClose,
}: {
  projectId: string;
  project: ProjectDetail;
  /** The press being asked about, from the header's ⋯ menu (`projectMenuItems`); null while none is. */
  press: ProjectStatusPress | null;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  // Every card on this page reads under `['project', id]` — the document, the panorama, the
  // acceptance criteria — so one invalidation without `exact` refreshes the status tag beside this
  // button and everything drawn from the same read. The list entries go too: a project that just
  // became DONE belongs in a different section of it.
  const write = useMutation({
    mutationFn: (status: ProjectStatusPress) => updateProjectStatus(projectId, status),
    onSuccess: async (_result, status) => {
      onClose();
      await qc.invalidateQueries({ queryKey: ['project', projectId] });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      toast.success(t(STATUS_PRESS[status].recorded));
    },
  });
  const criteria = project.acceptanceCriteriaItems ?? [];
  // Null, not 0, when the document carried no tally at all: "no unfinished work" is a claim of its
  // own, and a project being abandoned is the last place to invent one.
  const unfinished = project.tasksByStatus ? unfinishedTasks(project.tasksByStatus) : null;

  return (
    <>
      <Dialog
        className="project-status-dialog"
        open={press !== null}
        title={press ? t(STATUS_PRESS[press].title, { project: project.title }) : ''}
        onClose={() => {
          write.reset();
          onClose();
        }}
        footer={
          <>
            <Button
              onClick={() => {
                write.reset();
                onClose();
              }}
            >
              {t('common.back')}
            </Button>
            {/* Never disabled by the evidence above it, however incomplete that evidence is. A
                missing receipt is something the reader has to know, not something that takes the
                decision off them — they are the only one entitled to make it. */}
            <Button
              variant="primary"
              danger={press === 'CANCELLED'}
              loading={write.isPending}
              onClick={() => press && write.mutate(press)}
            >
              {press ? t(STATUS_PRESS[press].ok) : ''}
            </Button>
          </>
        }
      >
        {press === 'DONE' ? (
          <>
            <div className="orbit-typography orbit-typography-secondary">
              {t('projects.projectPressDoneBody')}
            </div>
            {criteria.length > 0 ? (
              <CriteriaEvidence criteria={criteria} />
            ) : (
              <div className="orbit-typography orbit-typography-secondary">
                {t('projects.projectPressDoneNoCriteria')}
              </div>
            )}
          </>
        ) : press === 'CANCELLED' ? (
          <>
            <div className="orbit-typography orbit-typography-secondary">
              {t('projects.projectPressCancelBody')}
            </div>
            {unfinished === null ? null : (
              <div className="orbit-typography">
                <strong>
                  {t('projects.projectPressCancelUnfinished', { count: unfinished })}
                </strong>
              </div>
            )}
          </>
        ) : press === 'OPEN' ? (
          <>
            <div className="orbit-typography orbit-typography-secondary">
              {t('projects.projectPressReopenBody')}
            </div>
          </>
        ) : null}

        {/* The server's own sentence, where the press earned one. Kept inside the question rather
            than behind it: the reader is still deciding, and a refusal is part of what they are
            deciding with. */}
        {write.error ? (
          <Alert
            type="error"
            title={t('projects.projectStatusNotChanged')}
            description={write.error.message}
          />
        ) : null}
      </Dialog>
    </>
  );
}

/**
 * The project's own actions, listed in the header's ⋯ menu under the share items. Each is listed
 * only while the server would accept it: Start before the project has started (the owner's start
 * needs no plan, unlike the coordinator's request), Record as done and cancelled while it is open,
 * Reopen once it is not, and Delete only while nothing is filed under it — the server refuses to
 * delete a project that has tasks.
 */
export function projectMenuItems(
  project: Pick<ProjectDetail, 'status' | 'title' | 'derivedDone'> & { _count: { tasks: number } },
  started: boolean | null | undefined,
  on: {
    start: () => void;
    press: (press: ProjectStatusPress) => void;
    recordDone?: () => void;
    remove: () => void;
  }, t: TranslateFn = englishT,
): MenuItem[] {
  const items: MenuItem[] = [];
  // Current servers expose the unified derivedDone read; the old PATCH dialog stays only for
  // pre-DONE_REQUEST payloads so an older deployment remains usable during a rolling upgrade.
  const hasDoneGate = project.derivedDone != null && 'counts' in project.derivedDone;
  if (project.status === 'OPEN') {
    if (started === false) items.push({ key: 'start', label: t('projects.projectMenuStart'), onSelect: on.start });
    items.push({
      key: 'done',
      label: t(STATUS_PRESS.DONE.entry),
      onSelect: hasDoneGate && on.recordDone ? on.recordDone : () => on.press('DONE'),
    });
    items.push({ key: 'cancelled', label: t(STATUS_PRESS.CANCELLED.entry), onSelect: () => on.press('CANCELLED') });
  } else {
    // From a status already written, the only move offered is back to OPEN.
    items.push({ key: 'reopen', label: t(STATUS_PRESS.OPEN.entry), onSelect: () => on.press('OPEN') });
  }
  if (project._count.tasks === 0) {
    items.push({ type: 'separator', key: 'delete-separator' });
    items.push({ key: 'delete', label: t('projects.projectMenuDelete'), danger: true, onSelect: on.remove });
  }
  return items;
}

/**
 * Scroll to the card a link's `#fragment` names once it is drawn (the Brief's rows link to
 * `#blocker-<id>`, `#question-<id>`, `#promotion`, …): the router does not scroll to a fragment, and
 * the card usually arrives after the page's reads. Gives up after ten seconds.
 */
function useRevealAnchor(hash: string, key: string): void {
  useEffect(() => {
    let anchor: string;
    try {
      anchor = decodeURIComponent(hash.slice(1));
    } catch {
      return;
    }
    if (!anchor) return;
    const reveal = (): boolean => {
      const el = document.getElementById(anchor);
      el?.scrollIntoView?.({ block: 'center' });
      return el != null;
    };
    if (reveal()) return;
    const observer = new MutationObserver(() => {
      if (reveal()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const giveUp = setTimeout(() => observer.disconnect(), 10_000);
    return () => {
      observer.disconnect();
      clearTimeout(giveUp);
    };
  }, [hash, key]);
}

/** Whether the page's large title has scrolled wholly behind the pinned bar, which then shows it small. */
function useTitleBehindBar(title: HTMLElement | null): boolean {
  const [behind, setBehind] = useState(false);
  useEffect(() => {
    if (!title || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setBehind(!entries[entries.length - 1]!.isIntersecting),
      // The bar's height (`.project-detail-topbar`), off the top of the page's own scroller.
      { root: title.closest('.app-view--doc'), rootMargin: '-46px 0px 0px 0px' },
    );
    observer.observe(title);
    return () => {
      observer.disconnect();
      setBehind(false);
    };
  }, [title]);
  return behind;
}

/** Detail for one project: what it's for, how anyone would know it got there, and where its tasks
 *  stand — down to a row per top-level task, and from there down to whichever levels the reader
 *  opens. Every row stays read-only; the writes on the page are the project's own — its status,
 *  which is the account owner's alone to record, and deleting it. */
export function ProjectDetailPage() {
  const { t } = useLocale();
  const decidedBy = useDecidedBy();
  const params = useParams();
  const location = useLocation();
  // The route param can still arrive as a raw UUID (an old bookmark, a pasted link), so normalize
  // before it reaches either the cache key or the URL — otherwise the same project caches twice.
  // Stays nullable: an id we don't have is a different state from one we do, and collapsing it to
  // '' would send a request to `/projects/` — a URL for no project, answered by the list route.
  const id = routeId(params.id);
  // One of this project's tasks open over the page (`/projects/:id/tasks/:taskId`), if any.
  const openTaskId = routeId(params.taskId);
  const project = useQuery({
    queryKey: ['project', id],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<ProjectDetail>(`/projects/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
  });
  const p = project.data;
  const [titleEl, setTitleEl] = useState<HTMLHeadingElement | null>(null);
  const titleBehindBar = useTitleBehindBar(titleEl);
  // The header's Ready to close is the coordinator's live DONE_REQUEST, read off the open-items
  // entry the Open items card polls — not the unified done read every OPEN project carries.
  const doneRequest = useOpenDoneRequest(id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  // The project is gone from under this route the moment this succeeds, so it takes its own cache
  // entry with it and leaves for the list — every filter's entry shares the `['projects']` prefix,
  // so the row cannot survive the project. A refusal is NOT navigated away from: the server's
  // sentence is what says which downstream reference is holding the project, and it is rendered
  // beside the button that was refused.
  const remove = useMutation({
    mutationFn: () => deleteProject(id!),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: ['project', id], exact: true });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      toast.success(t('projects.projectDeleted'));
      navigate(projectsReturnPath(location.state), { replace: true });
    },
  });
  // Whether anybody has started this project: an unstarted one is "Not started", asks its start in
  // Open items, and has no How it runs yet — the start card sets what that block would change.
  const started = p ? projectStarted(p) : null;
  // "Review" on the coordinator's request to start: into the coordinator conversation, where the
  // card is — resolved first, like every other way into it, because the pointer can be stale — and
  // onto the card itself (`START_PROJECT_INTENT`).
  const reviewStart = useMutation({
    mutationFn: () => openProjectCoordinator(id!),
    onSuccess: (result) => navigate(coordinatorIntentPath(result.sessionId, START_PROJECT_INTENT)),
    onError: (error) => toast.error(t('projects.projectCoordinatorOpenFailed'), error.message),
  });
  // "Start…" while nobody has asked: the same card, over this page.
  const [starting, setStarting] = useState(false);
  const [doneDialogOpen, setDoneDialogOpen] = useState(false);
  const [statusPress, setStatusPress] = useState<ProjectStatusPress | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Whether "Review" on the done request opens the dialog here (the Open items row's own condition).
  const doneReviewable = Boolean(p && p.status === 'OPEN' && p.derivedDone && 'counts' in p.derivedDone);
  useRevealAnchor(location.hash, location.key);
  // A Brief DONE row lands on `#done-request` (contract §13.5): the same dialog the row's Review opens.
  const doneAnchorOpenedFor = useRef<string | null>(null);
  useEffect(() => {
    if (location.hash !== '#done-request' || !doneReviewable) return;
    if (doneAnchorOpenedFor.current === location.key) return;
    doneAnchorOpenedFor.current = location.key;
    setDoneDialogOpen(true);
  }, [location.hash, location.key, doneReviewable]);
  // In a team the project's own person starts, pauses, judges and closes it; everybody else reads it.
  const work = useMemo<WorkRef | null>(() => (p ? { ...p, kind: 'project' } : null), [p]);
  const decider = useDeciderOf(work);

  return (
    <AnsweredBy decider={decider} work={work}>
    {/* 1040 rather than the list page's 900: the panorama's middle row is two cards side by side,
        and the ranking bars in the left one stop being readable at half of 900. */}
    <div style={{ maxWidth: 1040, margin: '0 auto' }}>
      <div className="project-detail-topbar">
        <Link to={projectDetailBackPath(location.state)}>{t('projects.projectBack')}</Link>
        {/* The heading below is the one a screen reader reads; this repeats it for the eye only. */}
        {p ? (
          <span className={`project-detail-topbar-title${titleBehindBar ? ' is-shown' : ''}`} aria-hidden="true">
            {p.title}
          </span>
        ) : null}
      </div>

      {!id ? (
        // Nothing was asked for, so there is nothing to retry — only a way back. A malformed but
        // present id is NOT this case: it goes to the server and comes back a 404, below.
        <Alert
          style={{ marginTop: 24 }}
          type="error"
          title={t('projects.projectLoadFailed')}
          description={t('projects.projectLinkMissingId')}
        />
      ) : project.isLoading ? (
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spinner aria-busy="true" />
        </div>
      ) : project.isError ? (
        <Alert
          style={{ marginTop: 24 }}
          type="error"
          title={t('projects.projectLoadFailed')}
          description={project.error instanceof Error ? project.error.message : undefined}
          action={
            <Button size="small" danger onClick={() => project.refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : p ? (
        <>
          {/* Project identity gets one quiet row of its own. The old head put a tall Coordinator
              card beside two lines of title metadata, creating a large dead rectangle under the
              title. A balanced command centre now leads with changing work state and the way to
              act on it, followed by the stable goal they are working toward. */}
          {p.status === 'DONE' || p.status === 'CANCELLED' ? <ProjectReopenRow projectId={id!} /> : null}
          <header className="project-detail-identity" data-project-block="header">
            <h2 ref={setTitleEl} className="page-title orbit-typography">
              {p.title}
            </h2>
            <PageAccountChip />
            {work && <WorkAccessMenu work={work} />}
            <div className="project-detail-meta">
              {/* An open project nobody has started says so rather than reading like one that runs. */}
              {p.status === 'OPEN' && started === false ? (
                <Badge>{t('projects.startNotStarted')}</Badge>
              ) : (
                <Badge tone={tagTone(STATUS_COLOR[p.status])}>{t(STATUS_LABEL[p.status])}</Badge>
              )}
              {p.status === 'OPEN' && doneRequest ? (
                <Badge tone="gold">{projectDoneCopy(t).readyToClose}</Badge>
              ) : null}
              {p.status === 'DONE' ? (
                <span className="project-done-provenance">{doneProvenance(p, t, decidedBy)}</span>
              ) : null}
              {/* Sharing and the project's own actions share one ⋯ menu at the end of the row: the
                  owner's status records, a start that needs no plan, and Delete — each listed only
                  while the server would accept it (projectMenuItems). */}
              <span style={{ marginInlineStart: 'auto', display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                <ProjectShareControls
                  projectId={id!}
                  project={p}
                  moreItems={!answersToMe({ decider }) ? [] : projectMenuItems(p, started, {
                    start: () => setStarting(true),
                    press: setStatusPress,
                    recordDone: () => setDoneDialogOpen(true),
                    remove: () => setConfirmDelete(true),
                  }, t)}
              />
              </span>
              <ProjectStatusActions projectId={id!} project={p} press={statusPress} onClose={() => setStatusPress(null)} />
              {/* The one press on this page nothing undoes, so the project is NAMED in the question:
                  this is the only place a reader can tell which project they are about to lose. */}
              <ConfirmDialog
                open={confirmDelete}
                title={t('projects.projectDeleteTitle', { title: p.title })}
                description={t('projects.projectDeleteBody')}
                confirmText={t('common.delete')}
                cancelText={t('common.cancel')}
                danger
                onConfirm={() => remove.mutateAsync()}
                onClose={() => setConfirmDelete(false)}
              />
            </div>
          </header>

         {/* The goal the owner handed over leads, folded to two lines: every block below reports on
              it, so the owner's definition of success comes before the work measured against it. */}
          <ProjectPageBlock name="goal">
            <ProjectGoalCard goal={p.goal} folded />
          </ProjectPageBlock>

          {/* Where the work stands, then who coordinates it: the status line and the coordinator
              row, directly under the goal they report on. */}
          <div className="project-command-center">
            <ProjectPanoramaHeader
              projectId={id}
              projectStatus={p.status}
              integrationLine={p.integration?.line ?? null}
              started={started}
              paused={p.pausedAt != null}
            />
            {/* The right rail holds the coordinator only. How it runs follows the command centre at
                full width so the settings never make the overview's column look empty. */}
            <div className="project-command-rail">
              {/* A grouped tally omits zero-valued statuses. Preserve "payload absent" as unknown,
                  but turn a present map with no OPEN row into the honest zero the card can say. */}
              <ProjectCoordinatorSection
                projectId={id}
                layout="row"
                openTaskCount={p.tasksByStatus ? (p.tasksByStatus.OPEN ?? 0) : undefined}
                projectTitle={p.title}
              />
            </div>
          </div>

          {/* A refused delete, in the server's own words. 409 here is a downstream reference — the
              project's tasks, or a session dispatched from one of its actions — and which one it is
              decides what the reader has to go and do first, so the sentence is shown rather than
              flattened into "could not delete". */}
          {remove.error ? (
            <Alert
              style={{ marginBottom: 14 }}
              type="error"
              title={t('projects.projectDeleteFailed')}
              description={remove.error.message}
            />
          ) : null}

          {/* Everything this project still owes somebody, in the two groups that say who is
              expected to act (mock 2 ②): what waits for the reader in person, and what its
              coordinator is handling — each with how long it has waited and when it stops being
              the coordinator's. The same question the blockers answer — what is standing in the
              way — answered from the exceptions rather than from the platform's own guards. A
              project nobody has started leads it with the start (mock board3 ②); otherwise it
              draws nothing while nothing is open. */}
          <ProjectPageBlock name="open-items">
            <ProjectOpenItems
              projectId={id}
              started={p.status === 'OPEN' ? started : null}
              onReviewStart={() => reviewStart.mutate()}
              reviewingStart={reviewStart.isPending}
              onReviewDone={doneReviewable ? () => setDoneDialogOpen(true) : undefined}
              sayWhenEmpty
              anchor={location.hash.slice(1)}
            />
          </ProjectPageBlock>
          {doneDialogOpen ? (
            <ProjectDoneDialog
              projectId={id!}
              open
              onClose={() => setDoneDialogOpen(false)}
              project={p as unknown as ProjectDoneDocument}
            />
          ) : null}
          <ProjectStartDialog
            projectId={id!}
            open={starting && started === false}
            onClose={() => setStarting(false)}
            onViewTasks={() => {
              setStarting(false);
              // The anchor, not the block after it: a block is `display: contents`, with no box to scroll to.
              document.getElementById('project-tasks')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
            }}
          />

          {/* The one merge nobody but the reader may make (mock 4): what it would put on main, what
              the checks came to on the combined tree, and the two presses that answer it. Here
              rather than inside the row above for the reason the questions are: the row is the way
              in, and the card is where it is decided. It draws nothing while no candidate is
              asking or telling anything. */}
          <ProjectPageBlock name="promotion">
            <ProjectPromotionSlot projectId={id} />
          </ProjectPageBlock>

          {/* What the newest landing put on main, for an owner who comes back after it finished: the
              card above leaves the page as soon as its candidate settles. */}
          <ProjectPageBlock name="latest-landing">
            <ProjectLatestLanding projectId={id!} />
          </ProjectPageBlock>

          {/* The questions among those items, as the cards that answer them (mock 5). The rows
              above link here rather than drawing a second copy: one question, answered in one
              place, whichever of the two the reader came through. */}
          <ProjectPageBlock name="coordinator-questions">
            <CoordinatorQuestions projectId={id} />
          </ProjectPageBlock>

          {/* What is standing in this project's way, directly above what can be started: each
              open blocker's kind, what it asks for and its files, and the press that resolves it.
              Drawn from this same document, and not at all while nothing is open. It sits with
              the queue rather than leading the page because the two are the reader's own work in
              order — what has to be answered before what can be run. */}
          <ProjectPageBlock name="blockers">
            <ProjectBlockersCard projectId={id!} blockers={p.blockers} />
          </ProjectPageBlock>

          {/* Unit L7. A sibling of everything above, on the same terms: a crossings queue that
              500s costs the reader that card and leaves the page standing. Below the coordinator
              because it is a thing a PERSON answers, and §7 RB2 is explicit that it is the
              person's alone — no coordinator signs a crossing for another goal. */}
          <ProjectPageBlock name="crossings">
            <ProjectCrossingsCard projectId={id} />
          </ProjectPageBlock>

          <div id="project-plan" className="project-details-anchor" />
          {/* The plan, ahead of the criteria it serves: the picture the status line above
              counts, before the details. Every project gets one, at any size: the section draws
              whatever the graph endpoint serves and says so when the server truncates. */}
          <ProjectPageBlock name="task-graph">
            <ProjectTasksGraph projectId={id} />
          </ProjectPageBlock>

          {/* Draws nothing at all unless this project is a chain: it reads the same shape the
              header above does and returns null for a mesh, so the strip is not something this
              page decides to show — it is something a chain-shaped project has. */}
          <ProjectPageBlock name="chain-progress">
            <ProjectChainProgress projectId={id} />
          </ProjectPageBlock>

          {/* The criteria live HERE and nowhere else on this page: right after the plan they
              measure, and above the task list rather than buried under it. */}
          <ProjectPageBlock name="acceptance-criteria">
            <ProjectAcceptanceCard projectId={id} />
          </ProjectPageBlock>

          {/* After the graph, its chain-specific reading and the blockers standing in front of
              it, this queue turns that context into action. Full width, with active work retained
              above the remaining runnable tasks so a Run press changes the row's state instead of
              making it disappear. */}
          <ProjectPageBlock name="run-queue">
            <ProjectReadyToRun projectId={id} />
          </ProjectPageBlock>

          {/* Everything below is detail the owner opens when they need it: each block stays drawn
              where links into it land (a task, How it runs), and these jump to them. */}
          <nav className="project-details-nav" aria-label={t('projects.projectDetailsNav')}>
            <span className="project-details-title">{t('projects.projectDetails')}</span>
            <a href="#project-tasks">{t('projects.projectTasks')}</a>
            <ProjectLandingsButton projectId={id!} />
            {started !== false ? <a href="#project-how-it-runs">{t('projects.projectHowItRuns')}</a> : null}
            <a href="#project-instructions">{t('projects.projectInstructions')}</a>
          </nav>


          {/* Where this project's finished work goes, directly under the title that names it: the
              branch, how far ahead of main it is, when main last came in, what the queue has in
              flight, and whether the tip is green (§7.2 V3). The settings that decide it are How
              it runs', below. A project nobody has started says the start decides the line; a
              started one with no line draws nothing here at all. */}
          <ProjectPageBlock name="integration-line">
            <ProjectIntegrationLine projectId={id!} started={started} />
          </ProjectPageBlock>

          <div id="project-how-it-runs" className="project-details-anchor" />
          {started !== false ? (
            <ProjectPageBlock name="run-settings">
              <ProjectRunSettings projectId={id} project={p} />
            </ProjectPageBlock>
          ) : null}

          <div id="project-instructions" className="project-details-anchor" />
          <ProjectPageBlock name="instructions">
            <Field label={t('projects.projectInstructions')} text={p.instructions} empty={t('projects.projectNoInstructions')} />
          </ProjectPageBlock>

          <div id="project-tasks" className="project-details-anchor" />
          {/* The same tasks the graph above draws, as an indented topological plan — and the only
              one of the two that is exact at any size. Inside this branch on purpose: the tasks
              page is only asked for once the project it belongs to came back, so a project that
              404s never puts a second doomed request on the wire. `id` is the normalized route id
              — the same spelling the project query above is keyed and fetched with. */}
          <ProjectPageBlock name="tasks">
            <ProjectTasks projectId={id} />
          </ProjectPageBlock>
        </>
      ) : null}
      {id && openTaskId ? (
        <LazyBoundary fallback={null}>
          <LazyProjectTaskPanel projectId={id} taskId={openTaskId} />
        </LazyBoundary>
      ) : null}
    </div>
    </AnsweredBy>
  );
}

// What POST /projects/:id/coordinator answers with, where its conversation is read, and the
// replace door: shared with the coordinator's Change (components/CoordinatorChange).
export { coordinatorSessionPath, replaceProjectCoordinator, type CoordinatorResult };

/**
 * Why a reader is arriving, when a door opened a coordinator ON THEIR BEHALF — the one piece of
 * transient framing this page hands a conversation it resolves.
 *
 * In the URL rather than in component state or a prop, which is the shape the Projects list
 * already gives a new-session compose (`/workspaces/:id/new?intent=project`): the conversation the
 * reader lands in can read it, a refresh or a Back keeps the same reading, and dismissing it is a
 * navigation that returns to the ordinary conversation byte for byte instead of a second screen.
 *
 * `new-task` rather than the bare noun: a session route already means "the session RUNNING task X"
 * when one is bound to a task, so `?intent=task` would read as a statement about the conversation
 * rather than about what the reader came to do.
 */
export const NEW_TASK_INTENT = 'new-task';

/** Where a press that means "add work to this project" lands: this project's coordinator, carrying
 *  the intent above. Composed here rather than at the door so the spelling the conversation reads
 *  has one author. */
export const coordinatorIntentPath = (sessionId: string, intent: string): string =>
  `${coordinatorSessionPath(sessionId)}?intent=${encodeURIComponent(intent)}`;

/**
 * Resolve-or-create this project's one coordinator session.
 *
 * A POST every time, including from a project whose status read already names a coordinator. The
 * pointer it carries can be stale — the session behind it may since have gone to Trash — and the
 * server is what notices and replaces it, handing back the live conversation. Following
 * `coordination.sessionId` straight to a route would skip that repair and land the reader inside
 * Trash.
 *
 * `workspaceId` picks where a FIRST coordinator opens, and it is sent only when the reader named
 * one: an empty body lets the server borrow the workspace this project's work already runs in, down
 * to its 400 when no task has an assignee to borrow from. A reader who is told that answers it by
 * naming a workspace, and the name travels WITH the open — one statement binds the landing and the
 * conversation, where recording the landing first would leave the project naming a workspace no
 * coordinator has ever opened in.
 */
export function openProjectCoordinator(
  projectId: string,
  workspaceId?: string,
): Promise<CoordinatorResult> {
  return api<CoordinatorResult>(`/projects/${encodeURIComponent(projectId)}/coordinator`, { method: 'POST', body: workspaceId ? { workspaceId } : {} });
}

/**
 * The press that opens this project's coordinator, from whichever door was pressed.
 *
 * One hook rather than one mutation per door, because the three things it does are three things no
 * door may get wrong on its own: it asks the SERVER (a pointer already on screen can be stale, and
 * the conversation behind it may since have gone to Trash), it follows the id the SERVER answered
 * with rather than the pointer the status read was drawn from, and it says so when what it opened
 * is a REPLACEMENT for a conversation that was there.
 *
 * `created` alone cannot tell a project's FIRST coordinator from a replacement for a trashed one,
 * and only the second costs the reader a conversation — so the status read is taken BEFORE the
 * press and the pair (`bound` from that read, `created` from the answer) is what tells them apart.
 *
 * `intent` is what the door means beyond "open the coordinator", and it rides in the URL of the
 * conversation and in nothing else: the request is the one every other link sends.
 */
function useOpenProjectCoordinator(projectId: string, intent?: string) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const toast = useToast();
  const status = useQuery(projectCoordinatorStatusQuery(projectId));

  const open = useMutation({
    mutationKey: ['project', projectId, 'coordinator'],
    mutationFn: async (workspaceId: string | undefined) => {
      const bound = status.data?.coordination.sessionId != null;
      return { ...(await openProjectCoordinator(projectId, workspaceId)), bound };
    },
    onSuccess: (result) => {
      navigate(
        intent
          ? coordinatorIntentPath(result.sessionId, intent)
          : coordinatorSessionPath(result.sessionId),
      );
      if (result.bound && result.created) {
        // The one case where following a door lands somewhere other than where the reader was
        // going. Said on the way in rather than left to be discovered from an empty transcript.
        toast.warning(
          t('projects.projectNewCoordinatorWarning'),
        );
      }
    },
  });

  return { open, status };
}

/**
 * The Coordinator, as the project header's right-hand column.
 *
 * Self-contained on the same terms as every other card on this page: it runs its own read, draws
 * its own loading and failure, and a status endpoint that 500s costs the reader the coordinator
 * and nothing else. Exported because a static render cannot press a button — mounting this
 * directly is the only way to assert what each press does.
 *
 * WHAT IT ADDS to the card it wraps is the three things a presentational component cannot do: the
 * POST, the navigation, and the one sentence the POST's answer can force. Everything about which
 * of the four states is on screen is the card's, and everything about what a press COSTS is here.
 */
export function ProjectCoordinatorSection({
  projectId,
  layout,
  openTaskCount,
  projectTitle: titled,
}: {
  projectId: string;
  layout: CoordinatorCardLayout;
  /** Open tasks in this project — the card says what the conversation is FOR, and the status
   *  payload deliberately carries no task tally. */
  openTaskCount?: number;
  /** The project's name, for the sentences that say what moves with a new coordinator. */
  projectTitle?: string;
}) {
  const { t } = useLocale();
  const projectTitle = titled ?? t('projects.projectThisProject');
  const navigate = useNavigate();
  const qc = useQueryClient();
  // Start a new coordinator: what it does and what the new one runs on (ReplaceCoordinatorDialog).
  const [replacing, setReplacing] = useState(false);
  // Change (docs/mocks/coordinator-move-workspace/04-change): where this project is coordinated
  // from — the conversation moves along, or a new one opens there.
  const [changing, setChanging] = useState(false);
  const [choosingLanding, setChoosingLanding] = useState(false);
  // The workspace the reader named for a coordinator that has never opened. Kept rather than sent
  // and forgotten, because every later press has to carry the same choice — a Retry that fell back
  // to the borrow would ask for the refusal the reader just answered.
  const [landing, setLanding] = useState<string | undefined>(undefined);
  // The card's own press carries no intent: opening a coordinator to read it and opening one to
  // add work to the project are two different arrivals, and only the second says so in the URL.
  const { open, status } = useOpenProjectCoordinator(projectId);

  const replaced = (result: CoordinatorResult): void => {
    setReplacing(false);
    // The card is read from the project document, and the pointer it draws just moved.
    qc.invalidateQueries({ queryKey: ['project', projectId] });
    // No warning toast, unlike the open above: landing in an empty conversation is what this
    // press asked for, and the dialog said so before it was pressed.
    navigate(coordinatorSessionPath(result.sessionId));
  };

  const failure = open.error;
  const unavailable = isCoordinatorUnavailable(failure);
  // Where the reader is sent to repair a landing. The BOUND workspace, not the landing the status
  // proposed: `COORDINATOR_UNAVAILABLE` is a refusal ABOUT the workspace this project is tied to,
  // and on `WORKSPACE_FORGOTTEN` there is no id left to send anyone to.
  const boundWorkspaceId = status.data?.coordination.workspaceId ?? null;

  const restore = useMutation({
    mutationFn: async () => {
      const sessionId = status.data?.coordination.sessionId;
      if (!sessionId) throw new Error(t('projects.projectNoConversationToRestore'));
      return restoreSession(sessionId);
    },
    // The project's own document names the pointer this just brought back, so both entries under
    // `['project', id]` are refreshed by the one invalidation.
    onSuccess: () => qc.invalidateQueries({ queryKey: ['project', projectId] }),
  });

  const act = (action: CoordinatorAction): void => {
    switch (action) {
      case 'open':
      case 'start':
        open.mutate(landing);
        return;
      // Not `open` with a flag: the conversation this card is drawn from is still reachable, so the
      // resolve-or-create press would hand it straight back rather than replace it.
      //
      // Both a finished and an OPEN conversation get the dialog now: it asks what the new one runs on.
      // For an OPEN one it also says, in the words of what it does rather than "are you sure", that
      // the server completes it on the way, so the press ENDS a conversation that may be mid-turn.
      case 'replace':
        // The New Session page, as this project's next coordinator: every choice a new session has, and
        // nothing ends until its Send. The dialog stays for a project with no workspace to land in.
        if (boundWorkspaceId) navigate(newCoordinatorPath(boundWorkspaceId, projectId));
        else setReplacing(true);
        return;
      // Where the project is coordinated from. It also stands in for rebinding: a project whose
      // workspace broke starts its next coordinator somewhere that works, in one step.
      case 'change-coordinator-workspace':
        setChanging(true);
        return;
      // Two different things, and only the second is a write of its own. Naming the landing of a
      // coordinator that has never opened records nothing: the name rides along with the open that
      // same press performs, so the landing and the conversation are bound together. Rebinding
      // instead would write the landing alone, and a project that names a workspace no coordinator
      // has opened in reads back as `TRASHED` — a conversation it never had and cannot restore.
      // Moving one that DOES have a home is the other case, and there the write is the point.
      case 'change-workspace':
        setChoosingLanding(true);
        return;
      // The workspace itself is what is broken; it is repaired where it is configured.
      case 'enable-workspace':
      case 'restore-workspace':
      case 'bind-workspace':
        if (boundWorkspaceId) navigate(`/workspaces/${encodeURIComponent(encodeId(boundWorkspaceId))}`);
        return;
      case 'restore-session':
        restore.mutate();
    }
  };

  return (
    <div
      className="project-command-coordinator"
      data-project-block="coordinator"
      style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}
    >
      {status.isPending ? (
        <div
          aria-label={t('projects.projectCoordinator')}
          style={{
            boxSizing: 'border-box',
            width: '100%',
            height: '100%',
            minHeight: 220,
            padding: 32,
            textAlign: 'center',
            background: 'var(--bg-raised)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 10,
          }}
        >
          <Spinner aria-busy="true" />
        </div>
      ) : status.isError ? (
        // A READ that failed, which is the one thing here Retry is the right answer to.
        <Alert
          type="error"
          title={t('projects.projectCoordinatorUnreadable')}
          description={status.error instanceof Error ? status.error.message : undefined}
          action={
            <Button size="small" danger onClick={() => status.refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : (
        <>
          <ProjectCoordinatorCard
            status={status.data}
            layout={layout}
            openTaskCount={openTaskCount}
            onAction={act}
          />
          {/* A press that was refused. `COORDINATOR_UNAVAILABLE` is a property of committed rows,
              so the same press returns the same 409 forever — it gets the two writes that can
              actually change the answer instead of a Retry that cannot. */}
          {failure ? (
            <Alert
              type="error"
              title={
                unavailable
                  ? t('projects.projectCoordinatorCannotOpen')
                  : t('projects.projectCoordinatorNotOpened')
              }
              description={failure.message}
              action={
                unavailable ? (
                  <Button size="small" onClick={() => setChanging(true)}>
                    {changeCopy(t).button}
                  </Button>
                ) : (
                  // Retries the press that FAILED, not the other one: a replacement that lost a race
                  // ("the coordinator changed while one was being opened — try again") is retryable,
                  // and re-pressing it must not quietly become an open. The confirm is not asked
                  // again — this is the same decision, made once.
                  <Button
                    size="small"
                    danger
                    onClick={() => open.mutate(landing)}
                  >
                    {t('common.retry')}
                  </Button>
                )
              }
            />
          ) : null}
          {restore.error ? (
            <Alert type="error" title={t('projects.projectRestoreFailed')} description={restore.error.message} />
          ) : null}
        </>
      )}

      {changing && status.data ? (
        <CoordinatorChangeDialog
          projectId={projectId}
          projectTitle={projectTitle}
          coordinator={{
            sessionId:
              status.data.coordination.session && !status.data.coordination.session.deletedAt
                ? status.data.coordination.session.id
                : null,
            outgoing:
              !status.data.coordination.session || status.data.coordination.session.deletedAt
                ? 'none'
                : status.data.coordination.session.lifecycleState === SessionLifecycleState.COMPLETED
                  ? 'completed'
                  : 'open',
            workspaceId: boundWorkspaceId,
            workspaceName: status.data.coordination.workspaceName ?? null,
          }}
          onClose={() => setChanging(false)}
        />
      ) : null}

      {choosingLanding ? (
        <CoordinatorLandingDialog
          proposed={status.data?.openability.landing.workspaceId ?? null}
          onPick={(workspaceId) => {
            setLanding(workspaceId);
            setChoosingLanding(false);
            open.mutate(workspaceId);
          }}
          onClose={() => setChoosingLanding(false)}
        />
      ) : null}
      {replacing && status.data ? (
        <ReplaceCoordinatorDialog
          projectId={projectId}
          workspaceId={boundWorkspaceId}
          sessionId={
            status.data.coordination.session && !status.data.coordination.session.deletedAt
              ? status.data.coordination.session.id
              : null
          }
          outgoingOpen={status.data.coordination.session?.lifecycleState !== SessionLifecycleState.COMPLETED}
          onClose={() => setReplacing(false)}
          onReplaced={replaced}
        />
      ) : null}
    </div>
  );
}

/** The refusal this page answers with a repair instead of a Retry. Read off the machine `code`
 *  the server sent, never the prose: 409 is several different refusals and only this one is
 *  fixed by moving the project's coordination workspace. */
export const COORDINATOR_UNAVAILABLE = 'COORDINATOR_UNAVAILABLE';

export function isCoordinatorUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === COORDINATOR_UNAVAILABLE;
}

/**
 * Where a coordinator that has never opened will open — chosen by the reader, not borrowed.
 *
 * The card's own answer to `NO_LANDING_WORKSPACE`: a project whose tasks have no assignee has no
 * workspace to borrow, and until this existed the only way out of that was to leave the project,
 * assign a task, and come back. The whole of the refusal is that nobody had said where, so the
 * fix is to say where.
 *
 * It WRITES NOTHING. The pick is handed back and travels with `POST :id/coordinator`, which binds
 * the landing and the conversation in one statement. `coordinator/rebind` — the other door onto
 * the same column — deliberately is not used here: it records a landing on its own, and a project
 * that names a workspace no coordinator has opened in is read back as `TRASHED`, a conversation
 * this project never had and cannot restore.
 */
function CoordinatorLandingDialog({
  proposed,
  onPick,
  onClose,
}: {
  /** The landing the status read proposed, preselected so that confirming is the same decision the
   *  card's own button would have made. Null when there was none to propose — the case this dialog
   *  exists for. */
  proposed: string | null;
  onPick: (workspaceId: string) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const workspaces = useQuery(workspacesQuery());
  const [picked, setPicked] = useState<string | null>(proposed);

  return (
    <Dialog
      className="project-coordinator-dialog"
      open
      title={t('projects.projectChooseCoordinationWorkspace')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!picked} onClick={() => picked && onPick(picked)}>
            {t('projects.projectStartCoordinatorHere')}
          </Button>
        </>
      }
    >
      <div className="orbit-typography orbit-typography-secondary">
        {t('projects.projectCoordinatorOpensHere')}
      </div>
      <Select
        style={{ width: '100%' }}
        placeholder={t('common.workspace')}
        loading={workspaces.isPending}
        value={picked}
        onValueChange={setPicked}
        options={(workspaces.data ?? []).map((w: { id: string; name: string }) => ({
          value: w.id,
          label: w.name,
        }))}
      />
    </Dialog>
  );
}

/** One page of a project's task tree. `nextCursor` is non-null only when a further page really
 *  exists — the server reads one row past the limit rather than counting the remainder. */
interface ProjectTaskPage {
  items: ProjectTask[];
  nextCursor: string | null;
}

export interface ProjectTask {
  id: string;
  title: string;
  /** Why the auto-run sweep holds this task although it reads Ready (server-computed); null or absent otherwise. */
  hold?: TaskSignInHold | null;
  /** Why its next automatic start stands down: no account that could run it can run now (§7.5); null or absent otherwise. */
  accountHold?: TaskAccountHold | null;
  // Keep this tied to the server's enum. A hand-written subset once omitted FAILED, so a failed
  // task reached the status-mark lookup at runtime even though TypeScript claimed it could not.
  status: TaskStatus;
  parentTaskId: string | null;
  acceptanceCriteria?: string | null;
  createdAt: string;
  updatedAt: string;
  dueDate?: string | null;
  /** When this task starts on its own, once. Deliberately NOT `dueDate`, which sits right above
   *  it: that is a deadline nothing dispatches on, this is the trigger the server acts on. Absent
   *  — or null — on every task that has never been scheduled, which is most of them. */
  runAt?: string | null;
  assignee?: { id: string; name: string } | null;
  childCount: number;
  /** Prerequisites that are neither DONE nor CANCELLED — what this task is still waiting on. */
  unmetCount: number;
  /** Tasks that name this one as a prerequisite: what finishing it would release. */
  blocksCount: number;
  /** Longest prerequisite path to this task INSIDE this project. A source sits at 0, and tasks
   *  sharing a level share the property this list is sorted to show: they can run in parallel. */
  topoLevel: number;
  /** The same three words the task list uses, with `NONE` collapsed onto `READY` by the endpoint —
   *  a task nothing holds back and a task with no prerequisites at all read identically here. */
  dependencyState: 'READY' | 'BLOCKED' | 'BLOCKED_FAILED';
  completionCriterion?: 'EXECUTABLE' | 'VERIFICATION' | 'EVIDENCE_JUDGMENT' | 'OWNER_CONFIRMED';
  completionPolicy?: 'MANUAL' | 'ALL_CHILDREN_DONE' | 'ANY_CHILD_DONE' | 'VERIFICATION_PASSED';
  verifiesTaskId?: string | null;
  /** Canonical task-start/completion lane supplied by the shared server classifier. */
  workState?:
    | 'RUNNING'
    | 'READY'
    | 'BLOCKED'
    | 'AWAITING_VERIFICATION'
    | 'DONE'
    | 'FAILED'
    | 'CANCELLED';
  verificationState?: 'PENDING' | 'BLOCKED' | 'RUNNING' | 'PASSED' | 'FAILED' | 'MISSING' | null;
  autoRunWhenReady?: boolean;
  /** Why a RUNNING row runs, and whether its background jobs went quiet (`runningLabel`). */
  runReason?: TaskRunReason | null;
  runStalled?: boolean;
  /** Where this task sits between "done" and "on main" (contract §2.7, §7.3 V10). Optional because
   *  a server from before the integration line answers without it, and a row that read an absent
   *  field as NOT_APPLICABLE would be claiming to know something it was never told. */
  integration?: TaskIntegrationView;
  /** Prerequisites that are FINISHED and not yet landed on the project's integration line — the
   *  count behind "Waits for N task(s) to land". A subset of what `unmetCount` used to hide: those
   *  are prerequisites somebody still has to do, this is work that is done and on its way. */
  landingWaitCount?: number;
}

/** A task has a status a project does not (IN_PROGRESS), so it gets its own map rather than a
 *  widened shared one — a project can never be IN_PROGRESS, and the types should keep saying so. */
export const TASK_STATUS_COLOR: Record<ProjectTask['status'], string> = {
  OPEN: 'blue',
  IN_PROGRESS: 'gold',
  DONE: 'green',
  CANCELLED: 'default',
  FAILED: 'red',
};

/**
 * The same status, carried by a SHAPE rather than by colour alone.
 *
 * Five shapes for five statuses. The first four reuse the panorama header's vocabulary — disc,
 * triangle, square, check — and FAILED adds the conventional cross. Blocked-ness deliberately gets
 * no sixth shape: it is already said in words by the `waits N` badge, and a mark that meant two
 * things at once would say neither.
 */
type TaskStatusGlyph = 'disc' | 'triangle' | 'square' | 'check' | 'cross' | 'ring';

const TASK_STATUS_MARK: Record<ProjectTask['status'], { glyph: TaskStatusGlyph; color: string }> = {
  IN_PROGRESS: { glyph: 'disc', color: 'var(--brand)' },
  OPEN: { glyph: 'triangle', color: 'var(--warning-solid)' },
  DONE: { glyph: 'check', color: 'var(--success)' },
  CANCELLED: { glyph: 'square', color: 'var(--text-3)' },
  FAILED: { glyph: 'cross', color: 'var(--error)' },
};

// API payloads outlive any one web bundle. If the server grows another status before a cached
// client refreshes, keep the row renderable with a neutral mark instead of taking down the page.
const UNKNOWN_TASK_STATUS_MARK = { glyph: 'ring', color: 'var(--text-3)' } as const;

/** The server's canonical work lane, translated once for every desktop/phone task row. */
export function projectTaskWorkLabel(task: ProjectTask, t: TranslateFn = englishT): { text: string; color: string } | null {
  const workState = projectTaskWorkStateOf(task);
  // Held for a person to start (G5): said on the row in the Project started card's words, not only
  // on that card. `false`, not falsy — an older server sends no flag, and that is no claim.
  if (task.autoRunWhenReady === false && (workState === 'READY' || (workState === 'BLOCKED' && !taskWaitsForLanding(task)))) {
    return {
      text: workState === 'READY' ? t('projects.projectWorkReadyByHand') : t('projects.projectWorkBlockedByHand'),
      color: workState === 'READY' ? 'gold' : 'default',
    };
  }
  switch (workState) {
    case 'READY':
      return {
        text: task.autoRunWhenReady ? t('projects.projectWorkReadyAutomatic') : t('projects.projectWorkReadyNow'),
        color: 'gold',
      };
    case 'RUNNING':
      // A stalled run (G4) says so here as well as in the task graph and the run queue.
      return task.runStalled
        ? { text: t('projects.projectWorkRunningStalled'), color: 'gold' }
        : { text: t('common.running'), color: 'processing' };
    case 'BLOCKED':
      // A row held by nothing but a landing says WHAT it is waiting for instead (§7.3 V10). One
      // tag, not two: "Blocked" beside "Waits for 1 task to land" reads as two different holds,
      // and only the second is true — nobody has to do anything about this one, it starts itself.
      return taskWaitsForLanding(task) ? null : { text: t('projects.projectWorkBlocked'), color: 'default' };
    case 'AWAITING_VERIFICATION': {
      const text = task.verificationState === 'FAILED'
        ? t('projects.projectVerificationFailed')
        : task.verificationState === 'MISSING'
          ? t('projects.projectVerifierMissing')
          : task.verificationState === 'RUNNING'
            ? t('projects.projectAwaitingVerifierRunning')
            : task.verificationState === 'BLOCKED'
              ? t('projects.projectAwaitingVerifierBlocked')
              : task.verificationState === 'PASSED'
                ? t('projects.projectAwaitingApplyingResult')
                : t('projects.projectAwaitingVerification');
      return { text, color: task.verificationState === 'FAILED' ? 'red' : 'purple' };
    }
    case 'FAILED':
      return { text: t('common.statusFailed'), color: 'red' };
    case 'DONE':
    case 'CANCELLED':
    default:
      return null;
  }
}

/**
 * Consume the server lane without recreating readiness in the browser.
 *
 * The fallback exists only for a rolling deployment with an older API. It is deliberately
 * fail-closed: lifecycle terminals stay recognizable and a gate row (`VERIFICATION_PASSED` with no
 * verifier of its own — the policy, not the criterion, since a task that declares VERIFICATION can
 * still have work of its own) stays Awaiting verification, but an OPEN row is never promoted to
 * READY from dependency/topology fields. Only the canonical server classifier is allowed to make
 * the "can start now" claim.
 */
export function projectTaskWorkStateOf(task: ProjectTask): NonNullable<ProjectTask['workState']> {
  if (task.workState) return task.workState;
  if (task.completionPolicy === 'VERIFICATION_PASSED' && task.verifiesTaskId == null) {
    return 'AWAITING_VERIFICATION';
  }
  if (task.status === 'DONE' || task.status === 'CANCELLED' || task.status === 'FAILED') {
    return task.status;
  }
  if (task.status === 'IN_PROGRESS') return 'RUNNING';
  return 'BLOCKED';
}

/** `aria-hidden` on purpose: the row's own status Tag already spells the status out, so a second
 *  reading of it is noise. The shape is here for the eye — the text is what the screen reader
 *  gets. `data-glyph` is what makes the marks tellable apart without reading their colour. */
export function TaskStatusMark({ status }: { status: ProjectTask['status'] }) {
  const { glyph, color } = TASK_STATUS_MARK[status] ?? UNKNOWN_TASK_STATUS_MARK;
  return (
    <svg
      data-glyph={glyph}
      width={12}
      height={12}
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      style={{ color, flex: 'none' }}
    >
      {glyph === 'disc' ? (
        <circle cx="6" cy="6" r="5" fill="currentColor" />
      ) : glyph === 'triangle' ? (
        <polygon points="2.5,1 11,6 2.5,11" fill="currentColor" />
      ) : glyph === 'square' ? (
        <rect
          x="1.5"
          y="1.5"
          width="9"
          height="9"
          rx="1.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
      ) : glyph === 'cross' ? (
        <path
          d="M2.2 2.2 L9.8 9.8 M9.8 2.2 L2.2 9.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      ) : glyph === 'ring' ? (
        <circle
          cx="6"
          cy="6"
          r="4.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
      ) : (
        <path
          d="M1.5 6.4 L4.6 9.5 L10.5 2.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** One band of the list: the tasks sharing a topological level, or the trailing bucket of finished
 *  work. `level` is null only on that bucket, which is what the render dims. */
/**
 * §7.3 V10: the two stages a task passes through after DONE, as one predicate each.
 *
 * `integrating` is deliberately every non-terminal integration state AND the three failures: a
 * conflict is not a fourth lane on this page, it is integration stopped — and a row filed under
 * "Landed" or "Done" because its checks went red would be the exact false green the lane exists to
 * prevent. `landed` is the two states a merge receipt proves. An AGENT_PUSH task waiting to be seen
 * on its line (§10.9) has no receipt yet either, so it waits in the same lane.
 */
const INTEGRATING_STATES: ReadonlySet<TaskIntegrationView['state']> = new Set([
  'QUEUED', 'RUNNING', 'CONFLICT', 'CHECK_FAILED', 'ERROR', 'FIXING', 'AWAITING_OWNER', 'AWAITING_OBSERVATION',
]);
const LANDED_STATES: ReadonlySet<TaskIntegrationView['state']> = new Set([
  'ON_INTEGRATION_LINE', 'ON_UPSTREAM',
]);

export function taskIntegrationStage(task: ProjectTask): 'integrating' | 'landed' | null {
  if (projectTaskWorkStateOf(task) !== 'DONE') return null;
  const state = task.integration?.state;
  if (!state) return null;
  if (INTEGRATING_STATES.has(state)) return 'integrating';
  return LANDED_STATES.has(state) ? 'landed' : null;
}

/**
 * A task held up by NOTHING but a landing: its prerequisites are finished, and at least one of them
 * has not reached the integration line yet (§2.5 J9).
 *
 * The difference this draws is the whole point of the lane. "Blocked" used to cover both "somebody
 * still has to do the work this waits on" and "that work is done and the platform is landing it" —
 * and only the first is anything a reader can act on. The second starts by itself.
 */
export function taskWaitsForLanding(task: ProjectTask): boolean {
  return task.dependencyState !== 'READY' && (task.landingWaitCount ?? 0) > 0;
}

/** Which branches this project's rows name. Two spellings rather than one because "on the project
 *  branch" and "on main" are different claims, and only the second means shipped. */
export interface TaskLandingBranches {
  ref: string | null;
  upstreamRef: string | null;
}

/**
 * §10.9's second segment for an AGENT_PUSH task its line has not been seen to carry yet: "Waiting to
 * be seen on main · 9f1c2ab" — the delivered commit, short, as the other commit tags on these pages
 * shorten it. The words alone while the identity is not frozen (`deliveredSha` null: the work is
 * still moving, or the commit could not be named). Once seen, the row reads `On <branch>`.
 */
export function waitingToBeSeenOn(branch: string, deliveredSha: string | null | undefined, t: TranslateFn = englishT): string {
  const words = t('projects.projectWaitingToBeSeen', { branch });
  return deliveredSha ? `${words} · ${deliveredSha.slice(0, 7)}` : words;
}

/**
 * One row's integration state as the tag it wears (§7.3 V10's third column).
 *
 * Every failure names WHO has it, because the difference decides what the reader does next: an item
 * with the coordinator is being worked on, and the same item handed to the owner is waiting for
 * them. A state this build does not recognise prints as nothing rather than as a guess — a browser
 * held open across a deploy must under-report rather than mislabel.
 */
export function projectTaskIntegrationTag(
  task: ProjectTask,
  branches: TaskLandingBranches, t: TranslateFn = englishT,
): { text: string; color: string } | null {
  if (taskWaitsForLanding(task)) {
    const n = task.landingWaitCount ?? 0;
    return { text: t('projects.projectWaitsToLand', { count: n }), color: 'default' };
  }
  const integration = task.integration;
  if (!integration) return null;
  const owner = integration.handler === 'OWNER';
  switch (integration.state) {
    case 'QUEUED':
      return { text: t('projects.projectLandingQueued'), color: 'default' };
    case 'RUNNING':
      return {
        text: integration.checksRunningForMs === null
          ? t('projects.projectLandingIntegrating')
          : t('projects.projectLandingChecking'),
        color: 'processing',
      };
    case 'CONFLICT':
      return { text: owner ? t('projects.projectLandingConflictYou') : t('projects.projectLandingConflictCoordinator'), color: 'red' };
    case 'CHECK_FAILED':
      return { text: owner ? t('projects.projectLandingChecksFailedYou') : t('projects.projectLandingChecksFailedCoordinator'), color: 'red' };
    case 'FIXING':
      // Revision 42 (§12.7, web e ②): the task's own session is fixing its failed landing; the tag opens that session.
      return { text: t('projects.projectLandingFixing'), color: 'purple' };
    case 'ERROR':
      return { text: owner ? t('projects.projectLandingErrorYou') : t('projects.projectLandingErrorCoordinator'), color: 'red' };
    case 'AWAITING_OWNER':
      return { text: t('projects.projectLandingAwaitingApproval'), color: 'gold' };
    case 'AWAITING_OBSERVATION':
      // §10.9: the agent pushes, and Orbit records the landing once an observation sees the commit
      // there — so the row names the commit it waits to see, while the identity is frozen.
      return { text: waitingToBeSeenOn(branches.upstreamRef ?? 'main', integration.deliveredSha, t), color: 'default' };
    case 'ON_INTEGRATION_LINE':
      return { text: branches.ref ? t('projects.projectLandedOn', { branch: branches.ref }) : t('projects.projectLandedOnProjectBranch'), color: 'green' };
    case 'ON_UPSTREAM':
      return { text: t('projects.projectLandedOn', { branch: branches.upstreamRef ?? 'main' }), color: 'success' };
    default:
      return null;
  }
}

export interface ProjectTaskGroup {
  key: string;
  level: number | null;
  heading: string;
  tasks: ProjectTask[];
}

/**
 * One page of tasks, banded by topological level.
 *
 * The bands are the whole point and they say exactly one thing: everything inside a band can run
 * at the same time. Level 0 is what is not waiting on anything in this project; level N is what
 * cannot start until level N-1 has landed. Creation order — the axis this list used to be sorted
 * on — says nothing a reader can act on, and a parent/child tree says something else entirely
 * (what a task is PART OF, not when it can run), which is why neither is the axis any more.
 *
 * Order inside a band is the server's, untouched: this function only partitions, it never sorts
 * rows, so whatever the page decided is what a reader sees.
 *
 * DONE tasks leave their level and collect at the end. A finished task's level is a fact about a
 * graph that has already moved past it, and leaving it in a band would pad "what can run now" with
 * work that already ran.
 */
export function projectTaskGroups(items: ProjectTask[], t: TranslateFn = englishT): ProjectTaskGroup[] {
  const byLevel = new Map<number, ProjectTask[]>();
  const running: ProjectTask[] = [];
  const integrating: ProjectTask[] = [];
  const ready: ProjectTask[] = [];
  const awaitingVerification: ProjectTask[] = [];
  const failed: ProjectTask[] = [];
  const waitingForLanding: ProjectTask[] = [];
  const landed: ProjectTask[] = [];
  const settled: ProjectTask[] = [];
  for (const task of items) {
    // The integration stage is read BEFORE the work lane, and that order is the unit: a DONE task
    // the platform is still landing has settled by one reading and has not by the one this page
    // is for, and filing it under "Done / Cancelled" is what used to make a project look finished
    // while none of its work was on main.
    const stage = taskIntegrationStage(task);
    const workState = projectTaskWorkStateOf(task);
    if (workState === 'RUNNING') running.push(task);
    else if (stage === 'integrating') integrating.push(task);
    else if (stage === 'landed') landed.push(task);
    else if (workState === 'READY') ready.push(task);
    else if (workState === 'AWAITING_VERIFICATION') awaitingVerification.push(task);
    else if (workState === 'FAILED') failed.push(task);
    else if (workState === 'DONE' || workState === 'CANCELLED') settled.push(task);
    else if (taskWaitsForLanding(task)) waitingForLanding.push(task);
    else {
      const band = byLevel.get(task.topoLevel);
      if (band) band.push(task);
      else byLevel.set(task.topoLevel, [task]);
    }
  }

  const groups: ProjectTaskGroup[] = [];
  if (running.length > 0) {
    groups.push({ key: 'running', level: 0, heading: t('common.running'), tasks: running });
  }
  if (integrating.length > 0) {
    groups.push({
      key: 'integrating',
      level: 0,
      heading: t('projects.projectGroupPendingLanding'),
      tasks: integrating,
    });
  }
  if (ready.length > 0) {
    groups.push({ key: 'ready', level: 0, heading: t('projects.projectWorkReadyNow'), tasks: ready });
  }
  if (awaitingVerification.length > 0) {
    groups.push({
      key: 'awaiting-verification',
      level: 0,
      heading: t('projects.projectGroupAwaitingVerification'),
      tasks: awaitingVerification,
    });
  }
  if (failed.length > 0) {
    groups.push({
      key: 'failed',
      level: 0,
      heading: t('projects.projectGroupFailed'),
      tasks: failed,
    });
  }
  if (waitingForLanding.length > 0) {
    groups.push({
      key: 'waiting-for-landing',
      level: 0,
      heading: t('projects.projectGroupWaitingForLanding'),
      tasks: waitingForLanding,
    });
  }
  groups.push(...[...byLevel.entries()]
    .sort(([a], [b]) => a - b)
    .map(([level, tasks]) => ({
      key: `level-${level}`,
      level,
      heading: level === 0 ? t('projects.projectGroupBlocked') : t('projects.projectGroupBlockedLevel', { level: String(level) }),
      tasks,
    })));
  if (landed.length > 0) {
    // Level 0, not null: the dimmed band is "Done / Cancelled", and this one is not it. A task on
    // the project branch is work somebody may still have to merge, and fading the whole group
    // would say the opposite. The ROW on main fades, by itself (mock 3 ③).
    groups.push({ key: 'landed', level: 0, heading: t('projects.projectGroupLanded'), tasks: landed });
  }
  if (settled.length > 0) {
    groups.push({ key: 'settled', level: null, heading: t('projects.projectGroupSettled'), tasks: settled });
  }
  return groups;
}

/**
 * The project's top-level tasks: the first page of them, each of which opens its task over this
 * page and can be expanded onto its own direct children.
 *
 * Its own query rather than a field on the project, because the tree is paged and the project
 * document is not — folding one into the other would make every project read pay for a page of
 * tasks. Sending no `parentId` is what asks for the root level specifically, so the key names that
 * level too: the subtask pages hanging off these rows are the same endpoint with a `parentId`,
 * and they must not land on this entry.
 *
 * Only this level is fetched here. A row's own children are read by that row, and only once it is
 * opened — so a project with a deep tree still costs exactly one request until the reader asks for
 * more.
 *
 * Exported for tests, on the same terms as ProjectTaskLevel: mounting the section on its own is
 * what lets a page of tasks be handed in directly, without a project document standing in front
 * of it deciding whether the section renders at all.
 */
export function ProjectTasks({ projectId }: { projectId: string }) {
  const { t } = useLocale();
  // Adding work to this project is a press that opens its coordinator, not a form: filing tasks is
  // what that conversation is for, it has already read this project's goal, criteria, instructions
  // and existing tasks, and the server files new work only into the project a session coordinates —
  // so a form here would be a screen whose submit ends in a 403.
  const { open } = useOpenProjectCoordinator(projectId, NEW_TASK_INTENT);
  const tasks = useQuery({
    queryKey: ['project', projectId, 'tasks', 'root'],
    // A row's work lane — Running above all — is read off the session carrying the task
    // (`workState`), and a run starting or ending writes no task row: only `session.*` announces
    // it. `task` alone would leave a row saying Running after its run had ended.
    //
    // Also the key ProjectBlockers reads (`RefusedTaskList`): the two are one cache entry, and
    // react-query keeps one `meta` on it, taken from whichever observer set its options last, so
    // every site on this key must declare the same entities or the declaration is a coin toss.
    meta: { entities: ['task', 'session'] },
    queryFn: () =>
      api<ProjectTaskPage>(`/projects/${encodeURIComponent(projectId)}/tasks/page?limit=100`),
  });
  // The same entry the integration row above already holds, under the same key: a landed row has
  // to NAME the branch it landed on, and reading it here costs nothing — two `useQuery` calls on
  // one key are one request and one cache entry.
  const integration = useProjectIntegration(projectId);
  const branches: TaskLandingBranches = {
    ref: integration.data?.ref ?? null,
    upstreamRef: integration.data?.upstreamRef ?? null,
  };

  return (
    <div style={{ marginBottom: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h4 className="orbit-typography">{t('projects.projectTasks')}</h4>
        {/* Beside the heading rather than inside the list: it is still offered on a project whose
            page of tasks is empty, still loading, or failed to load — none of which says anything
            about whether more work can be added. */}
        <Button variant="primary" onClick={() => open.mutate(undefined)}>
          {t('projects.projectNewTask')}
        </Button>
      </div>

      {/* A press that was refused, in the server's own words. The 400 a project with nowhere to
          open a coordinator answers with is the one this exists for: it says what to do about it
          ("Assign a task, or pass workspaceId"), and a door that swallowed it would be a button
          that does nothing. */}
      {open.error ? (
        <Alert
          type="error"
          title={t('projects.projectNewTaskFailed')}
          description={open.error.message}
        />
      ) : null}

      {tasks.isLoading ? (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <Spinner aria-busy="true" />
        </div>
      ) : tasks.isError ? (
        <Alert
          type="error"
          title={t('projects.projectTasksLoadFailed')}
          description={tasks.error instanceof Error ? tasks.error.message : undefined}
          action={
            <Button size="small" danger onClick={() => tasks.refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : tasks.data && tasks.data.items.length > 0 ? (
        <ProjectTaskGroupsList
          items={tasks.data.items}
          hasMore={Boolean(tasks.data.nextCursor)}
          renderRows={(rows) => (
            <div className="orbit-list orbit-list-split">
              <ul className="orbit-list-items">
                {rows.map((t) => <ProjectTaskRow key={t.id} projectId={projectId} task={t} branches={branches} />)}
              </ul>
            </div>
          )}
        />
      ) : (
        <Empty description={t('projects.projectNoTopLevelTasks')} />
      )}
    </div>
  );
}

/**
 * One page of tasks in its bands (projectTaskGroups), each band's heading and count over its rows,
 * each band's rows drawn by `renderRows` — the project page's own list here, a public project
 * page's there, under the same bands.
 */
export function ProjectTaskGroupsList({
  items,
  hasMore,
  renderRows,
}: {
  items: ProjectTask[];
  hasMore: boolean;
  renderRows: (tasks: ProjectTask[]) => ReactNode;
}) {
  const { t } = useLocale();
  return (
    <>
      {projectTaskGroups(items, t).map((group) => (
        // The finished band is dimmed rather than dropped: it is still the answer to "did that
        // land?", just not to "what can run now", which is what the levels above it answer.
        <div key={group.key} style={group.level === null ? { opacity: 0.55 } : undefined}>
          <div
            data-topo-group={group.key}
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: 16,
              marginTop: 16,
            }}
          >
            <span className="orbit-typography orbit-typography-secondary">
              {group.level !== null ? <strong>{group.heading}</strong> : group.heading}
            </span>
            <span className="orbit-typography orbit-typography-secondary">
              {t('projects.projectTaskCount', { count: group.tasks.length })}
            </span>
          </div>
          {renderRows(group.tasks)}
        </div>
      ))}
      {/* Said outright rather than shown as a button: this unit reads one page and sends no
          cursor, so a silent stop here would read as "that is all of them". */}
      {hasMore ? (
        <span className="orbit-typography orbit-typography-secondary">
          {t('projects.projectMoreTopLevel')}
        </span>
      ) : null}
    </>
  );
}

/**
 * One task row, plus — once the reader asks — the level directly beneath it.
 *
 * The row opens its task over this page (lib/projectTaskRoute): the whole row, the way a row of the
 * Tasks page opens its panel, since a phone has no hover to find a smaller target by. The title is
 * also a real link, so ⌘/middle-click opens the task in a tab of its own. What sits inside the row
 * keeps its own press — Show subtasks opens a level, not the task.
 *
 * `expanded` lives here, per row, rather than in a set held by the page: keeping it local is what
 * makes the child page lazy, because a closed row renders no level component at all, so no child
 * query is even registered, let alone sent. Closing the row unmounts it again.
 *
 * The same component renders those children, so a subtask that has subtasks of its own gets the
 * same control and opens the same way — one level per press, never a whole subtree at once.
 */
function ProjectTaskRow({
  projectId,
  task,
  branches,
}: {
  projectId: string;
  task: ProjectTask;
  branches: TaskLandingBranches;
}) {
  const { t, resolved } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const starts = scheduledStart(task.runAt, resolved);
  const workLabel = projectTaskWorkLabel(task, t);
  const integrationTag = projectTaskIntegrationTag(task, branches, t);
  const openTask = useOpenProjectTask(projectId);
  const { taskId: openTaskParam } = useParams();
  // The task open over the page, drawn as the Tasks page draws its open row.
  const isOpen = routeId(openTaskParam) === routeId(task.id);

  return (
    <li
      className={`orbit-list-item project-task-row is-openable${isOpen ? ' is-open' : ''}`}
      data-work-state={projectTaskWorkStateOf(task)}
      data-integration-state={task.integration?.state}
      // Work already on main recedes — it is the answer to "did that ship?" and to nothing a
      // reader has to act on. Work on the project branch does not: somebody still has to merge it.
      style={{ display: 'block', ...(task.integration?.state === 'ON_UPSTREAM' ? { opacity: 0.55 } : {}) }}
      onClick={(e) => {
        // A subtask's row sits inside the row that opened it: this press is its own, not its parent's.
        e.stopPropagation();
        // A press that ended a drag across the words selected them; opening would throw that away.
        if (window.getSelection()?.toString()) return;
        openTask(task.id);
      }}
    >
      <div className="project-task-row-layout">
        {/* Own this flex item rather than asking the title-and-description block to negotiate
            directly with the two fixed controls beside it. The wrapper supplies the missing
            min-width:0 boundary; on a phone it also gives the task copy a full line before the count
            and disclosure. */}
        <div className="project-task-row-copy">
          <div className="orbit-list-item-meta project-task-row-meta">
            <div className="orbit-list-item-meta-content">
              {/* Title in full: a task's title is its identity, and a half-read one names a
                  different task. The long-form field underneath is what gets cut instead. */}
              <h4 className="orbit-list-item-meta-title">
                <span className="project-task-row-title">
                  <TaskStatusMark status={task.status} />{' '}
                  {/* Its own navigation, by the same rule as the row's; the row must not open it a
                      second time, and a ⌘/middle-click is the browser's, for a tab of its own. */}
                  <ProjectTaskLink
                    className="project-task-row-link"
                    projectId={projectId}
                    taskId={task.id}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {task.title}
                  </ProjectTaskLink>{' '}
                  <Badge tone={tagTone(TASK_STATUS_COLOR[task.status] ?? 'default')}>{taskStatusTag(task.status, t)}</Badge>
                  <WaitingOnYouTaskBadge taskId={task.id} />
                  {/* Held for a sign-in replaces "Ready · automatic dispatch": that would say it starts
                      by itself, and it will not until somebody signs in (the server's `hold`). */}
                  {task.hold ? (
                    <TaskSignInHoldNote hold={task.hold} />
                  ) : workLabel ? (
                    <Badge data-testid="project-task-work-state" tone={tagTone(workLabel.color)}>
                      {workLabel.text}
                    </Badge>
                  ) : null}
                  {/* Where this one is between done and on main, or what it is waiting to land
                      behind (§7.3 V10). Beside the work lane rather than replacing it: "DONE" is
                      still true of a task whose checks are running, and the two tags together are
                      the sentence — finished, not there yet. */}
                  {integrationTag && task.integration?.state === 'FIXING' && task.integration.workSessionId ? (
                    // Pressed, it goes into the task's own session, which is fixing its landing (web e ②).
                    <Link className="project-task-integration-press" to={`/sessions/${encodeURIComponent(encodeId(task.integration.workSessionId))}`}
                      onClick={(e) => e.stopPropagation()}>
                      <Badge data-testid="project-task-integration" tone={tagTone(integrationTag.color)}>
                        {integrationTag.text}
                      </Badge>
                    </Link>
                  ) : integrationTag ? (
                    <Badge data-testid="project-task-integration" tone={tagTone(integrationTag.color)}>
                      {integrationTag.text}
                    </Badge>
                  ) : null}
                  {/* Both badges are omitted at zero rather than shown as `waits 0`. Most rows in a
                      real project have nothing on either side, and a list where every row carries two
                      zeroes is a list where the rows that do carry a number stop standing out. */}
                  {task.unmetCount > 0 ? <Badge tone="gold">{t('projects.projectRowWaits', { count: String(task.unmetCount) })}</Badge> : null}
                  {task.blocksCount > 0 ? <Badge tone="blue">{t('projects.projectRowBlocks', { count: String(task.blocksCount) })}</Badge> : null}
                  {/* The one thing a tree could never say. `waits 3` names a count; WHICH three is
                      what a reader has to know to go unblock them, and on a hand-drawn graph it is
                      exactly where the escape lines get drawn. Only for two or more: at one, the
                      prerequisite is a click away and a second request per row is not worth it. */}
                  {task.unmetCount >= 2 ? <ProjectTaskPrerequisites task={task} /> : null}
                  {/* Only on a task that actually has one — an unscheduled task is the normal case,
                      and a "not scheduled" chip on every row would drown the few that are. Said as
                      "Starts", never "Due": this is the trigger the server acts on, and the row
                      deliberately shows no `dueDate` at all, so the word has only one meaning here.
                      The <time> is what carries the precise instant for anything not reading the
                      screen — `dateTime` in canonical UTC for machines, the same in `title` for a
                      reader who needs the exact moment behind a to-the-minute local rendering. */}
                  {starts ? (
                    <Badge>
                      <Tooltip content={starts.iso} delay={TEXT_TOOLTIP_DELAY_MS}>
                        <time dateTime={starts.iso}>
                          {t('projects.projectRowStarts', { time: starts.local })}
                        </time>
                      </Tooltip>
                    </Badge>
                  ) : null}
                </span>
              </h4>
              {/* No account that could run it can run now (§7.5): one quiet line under the title, never a chip in it. */}
              {task.accountHold && !task.hold ? <TaskAccountHoldLine hold={task.accountHold} workspaceId={task.assignee?.id} /> : null}
              <div className="orbit-list-item-meta-description">
                <span className="project-task-row-description">
                  {excerpt(task.acceptanceCriteria, t('projects.projectNoTaskCriteria'))}
                </span>
              </div>
            </div>
          </div>
        </div>
        <div className="project-task-row-count">
          {t('projects.projectSubtaskCount', { count: task.childCount })}
        </div>
        {/* Only where there is a level to open: on a leaf, a control would promise one that does
            not exist. `aria-expanded` is what makes it a disclosure rather than a plain button —
            it tells a reader who cannot see the indent which way this row currently sits. */}
        {task.childCount > 0 ? (
          <Button
            className="project-task-row-disclosure"
            size="small"
            aria-expanded={expanded}
            // The visible text alone is the same three words on every expandable row, so a reader
            // moving between controls hears "Show subtasks" over and over with nothing to tell
            // them apart. The label names the row; the visible text stays its literal prefix, so
            // voice control still reaches it by what is on screen.
            aria-label={
              expanded ? t('projects.projectHideSubtasksFor', { title: task.title }) : t('projects.projectShowSubtasksFor', { title: task.title })
            }
            onClick={(e) => {
              // Opens a level, not the task: the row around it must not see this press.
              e.stopPropagation();
              setExpanded((open) => !open);
            }}
          >
            {expanded ? t('projects.projectHideSubtasks') : t('projects.projectShowSubtasks')}
          </Button>
        ) : null}
      </div>

      {expanded ? (
        <div className="project-task-children">
          <ProjectTaskLevel projectId={projectId} parentTaskId={task.id} branches={branches} />
        </div>
      ) : null}
    </li>
  );
}

/**
 * WHICH prerequisites a multi-prerequisite row is still waiting on, named inline.
 *
 * Mounted only by a row with two or more unmet prerequisites, and that placement is the budget:
 * a query registers when the component renders, so the rows that need nothing extra cost nothing
 * extra — no `enabled: false` entry sitting in the cache for the ~82% of tasks that wait on one
 * prerequisite or none.
 *
 * One level up, and only one: `maxDepth=1` asks for the direct prerequisites, which is what
 * "waiting on" means here. Anything further is the dependency graph's job, not a row's.
 *
 * Every state but "answered" renders nothing at all. The `waits N` badge beside this has already
 * told the reader the count; a spinner or an error strip inside a list row would be a second thing
 * to read for information the row is not really missing.
 */
function ProjectTaskPrerequisites({ task }: { task: ProjectTask }) {
  const { t } = useLocale();
  const graph = useQuery({
    queryKey: ['task', task.id, 'prerequisites'],
    meta: { entities: ['task'] },
    queryFn: () =>
      api<TaskDependencyGraphResponse>(
        `/tasks/${encodeURIComponent(encodeId(task.id))}/dependency-graph?direction=upstream&maxDepth=1`,
      ),
  });

  // Read off the EDGES, not off `depth` or `isDirect`: an edge is the relationship itself, so
  // "source of an edge whose target is the focus" cannot mean anything but a direct prerequisite.
  // The focus is taken from the response rather than from `task.id` so the two ids being compared
  // always came from the same payload, whichever spelling of them the server is handing out.
  const waitingOn = useMemo(() => {
    if (!graph.data) return [];
    const byId = new Map(graph.data.nodes.map((node) => [node.id, node]));
    return graph.data.edges
      .filter((edge) => edge.targetTaskId === graph.data.focusTaskId)
      .map((edge) => byId.get(edge.sourceTaskId))
      .filter((node) => node && node.status !== 'DONE' && node.status !== 'CANCELLED')
      .map((node) => node!.title);
  }, [graph.data]);

  if (waitingOn.length === 0) return null;
  // The count comes from the page payload and the titles from the graph, so they can disagree —
  // a server that collapsed a branch, or a graph read a moment later than the page. Saying how
  // many are unaccounted for is the honest version; silently listing four of six is not.
  const missing = task.unmetCount - waitingOn.length;
  return (
    <span className="orbit-typography orbit-typography-secondary">
      {' → '}
      {waitingOn.join(t('projects.projectListSeparator'))}
      {missing > 0 ? t('projects.projectPrerequisitesMore', { count: String(missing) }) : ''}
    </span>
  );
}

/**
 * One task's direct children — the same endpoint the root list reads, with a `parentId`.
 *
 * The id goes on the wire through `encodeId`, like every link in the app: what a payload calls
 * `task.id` is a moving target across the public-id migration, and the server names a parent by
 * its short public id. It is idempotent, so an id that already arrived in that spelling is sent
 * unchanged. The cache key keeps the spelling it was handed instead — every row in one render
 * comes from one payload, and normalizing there would throw on an id `encodeId` cannot read.
 *
 * Keyed by project AND parent task, so neither two levels of one project nor the same-looking
 * level of two projects can share an entry. Every state it can be in is rendered in place, inside
 * the row that opened it: a level that fails takes down its own contents and nothing else, leaving
 * the parent row, its siblings and the root list exactly where they were.
 *
 * Exported for tests: a static render cannot press the row's button, so mounting this directly is
 * the only way to assert what an opened level shows.
 */
export function ProjectTaskLevel({
  projectId,
  parentTaskId,
  branches = { ref: null, upstreamRef: null },
}: {
  projectId: string;
  parentTaskId: string;
  /** The line's two branch names, handed down from the level above rather than read again: a
   *  subtask that landed names the same branch its parent's siblings do. */
  branches?: TaskLandingBranches;
}) {
  const { t } = useLocale();
  const children = useQuery({
    queryKey: ['project', projectId, 'tasks', 'children', parentTaskId],
    // The same project task page as the root level, row for row: a subtask's Running mark is its
    // work session's, and a run starting or ending writes no task row.
    meta: { entities: ['task', 'session'] },
    queryFn: () =>
      api<ProjectTaskPage>(
        `/projects/${encodeURIComponent(projectId)}/tasks/page?parentId=${encodeURIComponent(encodeId(parentTaskId))}&limit=100`,
      ),
  });

  return children.isLoading ? (
    <div style={{ padding: 12, textAlign: 'center' }}>
      <Spinner size="small" aria-busy="true" />
    </div>
  ) : children.isError ? (
    <Alert
      type="error"
      title={t('projects.projectSubtasksLoadFailed')}
      description={children.error instanceof Error ? children.error.message : undefined}
      action={
        <Button size="small" danger onClick={() => children.refetch()}>
          {t('common.retry')}
        </Button>
      }
    />
  ) : children.data && children.data.items.length > 0 ? (
    <>
      <div className="orbit-list orbit-list-split orbit-list-sm">
        <ul className="orbit-list-items">
          {children.data.items.map((child) => (
            <ProjectTaskRow key={child.id} projectId={projectId} task={child} branches={branches} />
          ))}
        </ul>
      </div>
      {/* Same reason as the root list: one page, no cursor sent, so stopping silently would read
          as "that is all of them". */}
      {children.data.nextCursor ? (
        <span className="orbit-typography orbit-typography-secondary">
          {t('projects.projectMoreSubtasks')}
        </span>
      ) : null}
    </>
  ) : (
    // The only way to reach this level is a row that claimed at least one child, so an empty page
    // is not "a leaf" — it is a count that has since moved on.
    <Empty
      image="simple"
      description={t('projects.projectSubtasksStale')}
    />
  );
}
