import { usePanelWidth } from '../lib/usePanelWidth';
import { PanelResizer } from './ui/PanelResizer';
import {
  BgColorsOutlined,
  CaretDownOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CloudOutlined,
  DatabaseOutlined,
  DesktopOutlined,
  DownloadOutlined,
  ExclamationCircleFilled,
  FolderAddOutlined,
  HolderOutlined,
  LoadingOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoonOutlined,
  MoreOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  SettingOutlined,
  SunOutlined,
  ThunderboltOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useLocation, useMatch, useNavigate, useSearchParams } from 'react-router-dom';
import type {
  PlanUsage,
  RunnerAntigravityState,
  RunnerAccountRemoveState,
  RunnerBetaHeld,
  RunnerClaudeAccountSwapState,
  RunnerMemberLogin,
  RunnerEngineHealth,
  RunnerEngineUpdateDismissals,
  RunnerAgentFix,
  RunnerInstallState,
  RunnerModelCatalog,
  RunnerRegionView,
  RunnerSelfUpdate,
  RunnerDrainWaiting,
  RunnerUpdateTurn,
  RuntimeDefaultModels,
  SlashCommandInfo,
  ManagedRunnerRow,
} from '@orbit/shared';
import { managedSetupState, type createTranslator } from '@orbit/shared';
import { api, clearToken, logoutSession } from '../api';
import { waitingMarkHint } from '../lib/queuedCapacity';
import { unregisterWebPushOnSignOut } from '../lib/webPush';
import { WebPushOffer } from './WebPushOffer';
import { useDriveEnabled } from '../lib/driveSwitch';
import { SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH } from '../lib/sidebarWidth';
import { managedFirst, managedRowOf, useManagedRunner, useManagedRunnerId } from '../lib/managedRunner';
import { machineHolder, type TeamPerson } from '../lib/teamMachines';
import { routeId, encodeId } from '../lib/idCodec';
import { setConversationProjectPage, useConversationProjectPage } from '../lib/conversationProjectPage';
import { SharedWithMeGroup } from './SharedWithMe';
import { useIsMobile } from '../lib/useMediaQuery';
import { useSidebarFolded } from '../lib/sidebarFold';
import {
  avatarQuery,
  meQuery,
  openProjectsQuery,
  projectDetailsQuery,
  sessionQuery,
  wikiSpacesQuery,
  workspaceSessionCountsQuery,
} from '../lib/queries';
import { listPollMs, streamDown, streamPoll } from '../lib/listBudget';
import { workspaceListPath } from '../lib/workspaceListFolder';
import { Badge } from './ui/Badge';
import { workspaceIsOpenable, orderWorkspaces, reorderedWorkspaceIds, workspaceRunnerId } from '../lib/workspaceOrder';
import { machineDraftPath, machineName, machinesToSetUp } from '../lib/machineSetup';
import { MachineOsIcon } from '../lib/machineOs';
import { setupTitle } from '../lib/machineSetupCopy';
import { useLocale } from '../lib/locale';
import { useThemeMode, type ThemeMode } from '../lib/theme';
import { useToast } from '../lib/toast';
import { hoveredWorkspaceDrop, registerWorkspaceDropHandler, subscribeWorkspaceDropHover, type DraggedSession } from '../lib/sessionDrag';
import { useSessionWorkspaceDrop } from './SessionMoveModal';
import {
  projectIsWorking,
  projectNeedsYouCount,
  sidebarProjects,
  type SidebarProject,
} from '../lib/projectAttention';
import { landingWorkspaceIds } from '../lib/sessionProjects';
import { wikiShown, wikiWaitingOnYou } from '../lib/wiki';
import { useScheduledNeedsCount, useScheduledRunning } from '../lib/schedules';
import { wikiWaiting, writeWikiFromWorkspace } from '../lib/wikiSpace';
import { SidebarNavIcon } from './SidebarNavIcon';
import { Avatar } from './ui/Avatar';
import { compatibleUuid } from '../lib/uuid';
import { Menu, type MenuItem } from './ui/Menu';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { HELP_PATH } from '../lib/helpDrawer';
import { useGuide } from '../lib/guide';
import { useGuideAvailable } from '../lib/guideSwitch';
import { feedbackUnreadCount, feedbackUnreadQuery } from '../lib/help/helpAsk';
import { userFeedbackListQuery } from '../lib/help/userFeedback';
import { availableResourcePages } from '../pages/settings/settingsIndex';
import { RESOURCE_ICONS } from './settings/resourceIcons';
import { useManagesAccount, useTeam } from '../lib/accounts';
import { useTeamSetup } from '../lib/teamSetup';
import { AccountMark, teamVars } from './accounts/AccountMark';
import { useAccountSwitcher } from './accounts/AccountSwitcher';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

const IS_MAC_PLATFORM =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

/** Projects is a global destination: Cmd/Ctrl + P opens it from every routed view. */
export function projectsShortcutLabel(isMac = IS_MAC_PLATFORM): string {
  return isMac ? '⌘P' : 'Ctrl P';
}

type ProjectsShortcutEvent = Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'preventDefault' | 'shiftKey'
>;

type NavActivationEvent = Pick<KeyboardEvent, 'key' | 'preventDefault'>;

/** A div-based legacy nav row still behaves like the link its ARIA role promises. */
export function handleNavActivation(
  event: NavActivationEvent,
  open: () => void,
): boolean {
  if (event.key !== 'Enter') return false;
  event.preventDefault();
  open();
  return true;
}

/** Framework-independent handler for the Projects keyboard contract. */
export function handleProjectsShortcut(
  event: ProjectsShortcutEvent,
  openProjects: () => void,
): boolean {
  if (
    !(event.metaKey || event.ctrlKey) ||
    event.altKey ||
    event.shiftKey ||
    event.key.toLowerCase() !== 'p'
  ) {
    return false;
  }
  // Take the chord from the browser's Print command before changing routes.
  event.preventDefault();
  openProjects();
  return true;
}

interface TopNavItem {
  key: string;
  icon: ReactNode;
  labelKey: 'common.navProjects' | 'common.navTasks' | 'common.navScheduled' | 'common.navWiki' | 'common.navDrive' | 'settings.teamStartNav';
  shortcut?: string;
}

const TOP: TopNavItem[] = [
  {
    key: 'projects',
    icon: <SidebarNavIcon name="projects" />,
    labelKey: 'common.navProjects',
    shortcut: projectsShortcutLabel(),
  },
  // Tasks under Projects, in the iPhone drawer's order (Projects · Tasks · Wiki). It is the way into
  // the task lists too: they are picked from the Tasks page's title, as they are on the phone.
  { key: 'tasks', icon: <SidebarNavIcon name="tasks" />, labelKey: 'common.navTasks' },
  // Scheduled tasks live here and only here: no workspace's session list carries them (owner ruling). Its count is
  // the failing and the held schedules, the page's Needs you.
  { key: 'scheduled', icon: <SidebarNavIcon name="scheduled" />, labelKey: 'common.navScheduled' },
  // The Wiki sits under Projects because it is the other thing a codebase has: Projects is the work
  // in it, and the Wiki is what the work learned. Its amber count is the proposals waiting for the
  // owner, which is the same `needs-you` pill a workspace row shows — and the same rule applies with
  // it: a row carrying an amber number shows no shortcut. Each wiki has its own row in the group under
  // the Workspaces; this one stands for them all, as Projects does: the whole count, the one way in on
  // the collapsed rail, and the way to a first wiki for an account with none to list.
  { key: 'wiki', icon: <SidebarNavIcon name="wiki" />, labelKey: 'common.navWiki' },
  // Drive, the account's drive, directly under the Wiki (docs/mocks/drive/02-web, frame 1). No count and no
  // shortcut: nothing in Files waits on the owner. Its Trash and earlier versions are reached from inside it.
  { key: 'drive', icon: <SidebarNavIcon name="files" />, labelKey: 'common.navDrive' },
];

/** Above the rest for a team's owners and admins, until the team is set up (lib/teamSetup). */
const GET_STARTED: TopNavItem = { key: 'get-started', icon: <SidebarNavIcon name="getStarted" />, labelKey: 'settings.teamStartNav' };

// Whether the user collapsed the panel to its icon rail; persisted like the width.
const SIDEBAR_COLLAPSED_KEY = 'orbit:sidebar-collapsed';

/** The first nine Workspace rows own the matching global Cmd/Ctrl + number shortcut. */
export function workspaceShortcutLabel(index: number, isMac = IS_MAC_PLATFORM): string | null {
  if (!Number.isInteger(index) || index < 0 || index >= 9) return null;
  return isMac ? `⌘${index + 1}` : `Ctrl ${index + 1}`;
}

type WorkspaceStepEvent = Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'defaultPrevented' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'
>;

/** Which way a keypress steps the open Workspace — Cmd/Ctrl + Down one row down, Cmd/Ctrl + Up one
 * row up — or null when it is not that chord, or not the sidebar's to take.
 *
 * In a text field the same chord moves the caret (to the field's start or end on a Mac, a paragraph
 * with Ctrl), so the field keeps it until the caret has nowhere further to go that way, the same wait
 * the composer's own Up recall makes for the first line. An empty field is at both ends. */
export function workspaceStepDirection(
  event: WorkspaceStepEvent,
  focused: Element | null,
): 1 | -1 | null {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return null;
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return null;
  // Already taken: the composer's slash/mention/reference menus and the search inputs move their
  // own highlight on any Up/Down, the chord included.
  if (event.defaultPrevented || event.isComposing) return null;
  const dir = event.key === 'ArrowDown' ? 1 : -1;
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) {
    const edge = dir === 1 ? focused.value.length : 0;
    // selectionStart is null on inputs without a caret (checkboxes and the like).
    if (
      focused.selectionStart !== null &&
      (focused.selectionStart !== edge || focused.selectionEnd !== edge)
    )
      return null;
  }
  return dir;
}

export type RunnerQueuedHoldReason =
  | 'runner_at_capacity'
  | 'runner_memory_low'
  | 'disk_below_floor'
  | 'runner_updating'
  | 'runner_stopping'
  | 'checkout_busy'
  | 'limit_held';

export interface Runner {
  id: string;
  name: string;
  displayName?: string | null;
  online?: boolean;
  maxConcurrent?: number;
  // The most maxConcurrent may be set to: a managed runner's memory ceiling. null/absent = no ceiling.
  maxConcurrentCeiling?: number | null;
  // Persisted order of Infrastructure's machine cards; null until assigned by migration or a reorder.
  position?: number | null;
  // Live sessions currently occupying this runner's slots (of maxConcurrent).
  activeSessions?: number;
  // Queued sessions waiting on this runner (including LANDING_VERIFIER + online queuedSubagentRunIds).
  queuedSessions?: number;
  // Why queued sessions are waiting when activeSessions < maxConcurrent (or runner_at_capacity transiently).
  queuedHoldReason?: RunnerQueuedHoldReason | null;
  // Relay pool for landing/integration jobs on this runner.
  integrationJobs?: { running: number; queued: number; maxConcurrent: number } | null;
  // Whether this runner has any active or queued sessions or landing jobs.
  hasActiveWork?: boolean;
  // Extra fields returned by GET /runners, shown read-only on the runner detail page.
  hostname?: string | null;
  labels?: string[];
  version?: string | null;
  status?: string;
  lastHeartbeatAt?: string | null;
  enrolledAt?: string | null;
  // Slash commands / skills the runner reported, for the composer's `/` autocomplete.
  commands?: SlashCommandInfo[];
  skills?: SlashCommandInfo[];
  // Provider quota for the account(s) this runner uses.
  planUsage?: PlanUsage | null;
  // What Codex reset-credit admission reads about this machine: its declared capabilities and the
  // last heartbeat's lease owner and draining flag. Absent from control planes that predate it.
  capabilities?: string[];
  heartbeatLeaseOwner?: string | null;
  heartbeatDraining?: boolean | null;
  // Runtime model catalog reported by the runner.
  modelCatalog?: RunnerModelCatalog | null;
  // Effective default model reported by each built-in runtime on this runner.
  runtimeDefaultModels?: RuntimeDefaultModels;
  // Whether this runner's process is root, which costs it one permission mode: claude refuses
  // Bypass under root and exits before its first message. undefined/null = a runner too old to
  // report it, which stays unrestricted.
  runsAsRoot?: boolean | null;
  // Where this runner's updates of itself stand, as it last reported: why it is or isn't on the
  // latest release, and the last update it installed. undefined/null = a runner too old to report
  // it, which runnerAttention judges by runsAsRoot as it always has.
  selfUpdate?: RunnerSelfUpdate | null;
  // Only on a runner draining for its self-update: the reader's turns the drain waits for (board 4).
  updateTurns?: RunnerUpdateTurn[];
  // Only while it drains and something of the reader's waits on it: the workspace banner (D3).
  drainWaiting?: RunnerDrainWaiting | null;
  // Present on a self-managed runner when Beta updates is off and the server holds it back from a newer beta.
  betaHeld?: RunnerBetaHeld;
  // Free-space floor in MB (PATCH minFreeDiskMb): below it this machine takes no new task runs.
  // null = no floor.
  minFreeDiskMb?: number | null;
  // Where this machine clones repositories, as it reported. null = a runner too old to say.
  reposRoot?: string | null;
  // The directory `orbit register` ran in: a suggestion for its first workspace, to be checked on the
  // machine before it is offered (docs/first-workspace-contract.md §1). null = nothing registered one.
  registerDir?: string | null;
  // The account's managed runner, labelled Orbit Cloud (RunnerRowIdentity). Absent from an older server,
  // where the managed status's runnerId says which runner it is.
  managed?: boolean;
  // Per-engine health this runner reported (installed / version / signed in). null when it has
  // never reported — which is not the same as "nothing installed", so the two stay distinct.
  engines?: RunnerEngineHealth[] | null;
  // The engine update warnings dismissed on this runner, by engine: the update.latest each was
  // dismissed against. Absent from an older server, which dismisses nothing.
  engineUpdateDismissals?: RunnerEngineUpdateDismissals | null;
  // Fix with an agent: where a press would start its session here, or why it can't, and the agents
  // already at work on this runner's warnings. Absent from an older server, which draws no button.
  agentFix?: RunnerAgentFix | null;
  /** Server-computed capability and CLI readiness for Gemini sessions. */
  antigravity?: RunnerAntigravityState;
  // The engine install this runner has in flight, if any.
  install?: RunnerInstallState | null;
  // The Codex account removal this runner has in flight, if any: which slot is going, and what the
  // machine said when it would not.
  /** The account removal in flight on this runner: which engine's store, which slot, and — when the
   *  machine refused — what it said. */
  accountRemove?: RunnerAccountRemoveState | null;
  /** The Set as default this runner has in flight or last finished (Claude Code only): which added
   *  account is becoming the Default, what it waits on, and — when it failed — why. */
  claudeAccountSwap?: RunnerClaudeAccountSwapState | null;
  /** Where Claude's connection to Anthropic last came out, with the effective verdict
   *  (docs/claude-region-check-contract.md §6). null/undefined for a runner that does not check, one
   *  no check has decided yet, or an older control plane: never gated, drawn as before. */
  region?: RunnerRegionView | null;
  /** What the runner's page says where other members' agents run on the machine too; null where only its person's do.
   *  Absent from an older server. */
  sharedNotice?: string | null;
  /** The member a team's Cloud Machine is assigned to, null while it is nobody's. Absent on every other runner. */
  assignedTo?: TeamPerson | null;
  /** The sign-ins members have on a team's runner, for its owners and admins alone. */
  memberLogins?: RunnerMemberLogin[];
}

interface Workspace {
  source?: string;
  recommendedMachineId?: string | null;
  machines?: { runnerId: string; runner?: { id?: string; name?: string; displayName?: string | null; online?: boolean }; schedulingMode?: string; cloneState?: string | null }[];
  id: string;
  name: string;
  // ISO-8601 creation timestamp; the sidebar falls back to it (oldest-first) for
  // workspaces that have never been dragged into a custom slot.
  createdAt: string;
  // Drag-to-reorder slot (0-based). null until the user reorders, so it sorts last.
  position?: number | null;
  // The machine this workspace belongs to (null for config-only workspaces); a workspace
  // with no runner has no console to open. GET /workspaces embeds the runner's name/
  // displayName so the sidebar can paint the inline runner metadata before its second query lands.
  runnerId?: string | null;
  runner?: { id: string; name?: string; displayName?: string | null } | null;
}

/** A GitHub workspace's machines by name, in priority order (`runnerLabels`: runner id → name). */
function workspaceMachineNames(workspace: Workspace, runnerLabels: Map<string, string>, managedRunnerId: string | null | undefined, t: TranslateFn) {
  if (workspace.source !== 'GITHUB') return [];
  return (workspace.machines ?? [])
    .map((m) => runnerLabels.get(m.runnerId) ?? (m.runner ? machineName(m.runner, managedRunnerId, t) : ''))
    .filter(Boolean);
}

function machineBadge(workspace: Workspace, wakeableRunnerId: string | null | undefined, t: TranslateFn) {
  if (workspace.source !== 'GITHUB' || !workspace.machines) return null;
  const count = workspace.machines.length;
  const viable = workspace.machines.some(m => m.schedulingMode !== 'MANUAL' && m.cloneState !== 'FAILED' &&
    (m.runner?.online !== false || m.runnerId === wakeableRunnerId));
  const warning = !count ? t('projects.listNoMachines') : !viable || workspace.recommendedMachineId === null
    ? t('projects.listNoAutoMachine') : undefined;
  // Only a warning is drawn in the row: one machine is said by its name, several by a tooltip naming them.
  if (!warning) return null;
  return { label: t('projects.listMachineCount', { count }), warning };
}

export function workspaceCountsPollInterval(
  counts: readonly { active: number; running?: number; jobs?: number }[],
): number {
  // A job in flight counts as live here too: its whole point is that it can start and end while
  // nobody is generating, and at the slow cadence the pulse would arrive up to fifteen seconds
  // after the work did — long enough to read as a stale mark rather than as activity.
  return counts.some(
    (count) => count.active > 0 || (count.running ?? 0) > 0 || (count.jobs ?? 0) > 0,
  )
    ? 5_000
    : 15_000;
}

/** Show Offline only from an authoritative Runner snapshot. `undefined` means the runner query is
 * still loading (or an older payload omitted the flag), while a null id is a config-only Workspace;
 * neither should flash a false disconnection warning. */
export function workspaceRunnerIsOffline(
  runnerId: string | null,
  runnerOnline: boolean | undefined,
): boolean {
  return runnerId !== null && runnerOnline === false;
}

async function logout() {
  await unregisterWebPushOnSignOut(); // this browser's notifications, while the token still signs the request
  await logoutSession(); // revoke the refresh token server-side (best-effort) before clearing
  clearToken();
  location.href = '/login';
}

// Every row is a destination, as on the iPhone drawer (OrbitKit `DrawerDestination`): a section, a
// workspace's session list, a wiki, or a project's sessions page. A row is lit while the screen belongs
// to it, a click on the lit row goes nowhere, and any other click lands on its destination's root.
// `onNavigate` is told of every click, so the narrow layout's drawer closes even when the click
// changed nothing, or only the query (a project's page is a `?project=` on the console).
export function TasksSidePanel({ open = false, onNavigate }: { open?: boolean; onNavigate?: () => void }) {
  const { t } = useLocale();
  const loc = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // The signed-in user, for the footer avatar + name. Shares its key with the account
  // page (and the BootGate pre-warm) so it reads straight from cache.
  const me = useQuery(meQuery());
  // The account's photo, when it has one — nothing is fetched until `me` names a version.
  const avatar = useQuery(avatarQuery(me.data?.avatarUpdatedAt));
  const { mode, setMode } = useThemeMode();
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  // The reports nobody has answered yet and those with a new reply, as Admin's own User feedback row counts them: the
  // avatar's blue dot, and the number on the menu's Admin row. An event announces a reply but not a new report, so it is
  // polled, and read as the menu opens.
  const isAdmin = me.data?.role === 'ADMIN';
  const feedbackReports = useInfiniteQuery({
    ...userFeedbackListQuery('new'),
    enabled: isAdmin,
    refetchInterval: 5 * 60_000,
  });
  const unansweredFeedback = feedbackReports.data?.pages[0].waiting;
  // The Wiki's amber count: what waits on the owner across every space — the proposals in Review and
  // what each plan waits for (design §12.3.3) — the number the Wiki head's Activity badge shows, from the
  // same function. Its own key root, so the control plane's `wiki.changed` refresh reaches it and nothing
  // else has to.
  const wikiSpaces = useQuery({ ...wikiSpacesQuery(), enabled: !!me.data });
  const wikiWaitingCount = wikiWaiting(wikiSpaces.data ?? []);
  // No Wiki row at all for an account the server has not switched the wiki on for (WIKI_DISABLED):
  // an entry that led to a refusal would be worse than none.
  // Nor a Files row on a server without Drive (ORBIT_DRIVE_ENABLED), nor while that is still being read.
  const drive = useDriveEnabled();
  const teamUnfinished = useTeamSetup()?.unfinished === true;
  const topItems = [
    ...(teamUnfinished ? [GET_STARTED] : []),
    ...TOP.filter((t) => (t.key !== 'wiki' || wikiShown(wikiSpaces)) && (t.key !== 'drive' || drive.enabled)),
  ];
  const resourcePages = availableResourcePages({
    drive: drive.enabled,
    sandboxes: me.data?.sandboxesAvailable === true,
    services: me.data?.servicesAvailable === true,
    billing: me.data?.billingAvailable === true,
  });

  // The open workspace comes from /workspaces/<id>; behind a /sessions/<id> link, resolve
  // it from that session so its row highlights there too. The session query reuses
  // the console's cache (same key via sessionQuery), so it adds no extra request.
  // Splat (`/*`) so a sub-route like /workspaces/<id>/new still resolves the workspace;
  // a bare `/workspaces/:id` matches exactly and would miss /new, falling back to the
  // "Runners" highlight. params.id stays the workspace id under the splat.
  // `agents` is the pre-rename URL people still have bookmarked.
  const workspacesMatch = useMatch('/workspaces/:id/*');
  const agentsMatch = useMatch('/agents/:id/*');
  const openWorkspaceId = routeId((workspacesMatch ?? agentsMatch)?.params.id);
  const settingUpRunnerId = routeId(useMatch('/runners/:id/new')?.params.id);
  const sessionId = routeId(useMatch('/sessions/:id')?.params.id);
  const narrow = useIsMobile();
  const team = useTeam();
  const manages = useManagesAccount();
  const switcher = useAccountSwitcher(onNavigate);
  const sessionQ = useQuery({
    ...sessionQuery(sessionId),
    // Keep the previous session's data while the next one loads so activeWorkspaceId
    // never blips to null between sessions — otherwise the active Workspace row briefly goes
    // dark on each ArrowUp/ArrowDown.
    placeholderData: keepPreviousData,
  });
  // Only resolve the workspace from session data while we're actually on a session
  // route. keepPreviousData (above) keeps the last session's data around to avoid
  // flicker between sessions, but that stale data would otherwise keep a workspace
  // row highlighted after navigating away to a list or top-nav route.
  //
  // Nor is the placeholder's workspace read: a workspace switch lands on one of the new
  // workspace's sessions, so the placeholder is a session of the workspace just left, and the row
  // would jump back there until the new detail arrived (and Cmd/Ctrl + Up/Down step from there).
  // While the placeholder stands, the row already active holds.
  const [heldWorkspaceId, setHeldWorkspaceId] = useState<string | null>(null);
  // A scheduled task's run is a session of its workspace like any other (owner 2026-11-19): it lights that workspace's
  // row, whose list holds it in the Scheduled runs folder.
  const activeWorkspaceId =
    openWorkspaceId ??
    (sessionId
      ? sessionQ.isPlaceholderData
        ? heldWorkspaceId
        : (sessionQ.data?.workspace?.id ?? null)
      : null);
  useEffect(() => setHeldWorkspaceId(activeWorkspaceId), [activeWorkspaceId]);

  // The open projects, which close the rail the way they close the iPhone drawer (below).
  const projects = useQuery(openProjectsQuery());
  const scheduledNeeds = useScheduledNeedsCount();
  // A scheduled run running now: the workspaces' running dot on Scheduled's icon, beside any needs-you count.
  const scheduledRunning = useScheduledRunning();
  const openProjects = useMemo(() => sidebarProjects(projects.data ?? []), [projects.data]);
  // A project's own page lights its row in that group rather than the Projects entry, which stands
  // for the index — the drawer's rule. A project the group does not list (a closed one) keeps the
  // entry lit instead, so the rail still says where you are.
  const openProjectId = routeId(useMatch('/projects/:id/*')?.params.id);
  const projectRowKey =
    openProjectId && openProjects.some((p) => encodeId(p.id) === openProjectId)
      ? `project:${openProjectId}`
      : null;
  // A project's sessions page — the console with `?project=` — is that project's row's, over
  // whichever workspace or member session it shows, and the workspace's row is not lit there. On a
  // phone that is every project page. Wider, it is the page a project row opened (owner 2026-12-16,
  // docs/mocks/project-row-opens-coordinator): the session list is gone and the project's row is lit;
  // a column opened any other way stays beside the workspace's list, whose row stays lit.
  // A conversation's address names no project page (owner 2026-11-25): beside one it is the console's.
  const onConsole = !!(workspacesMatch ?? agentsMatch) || !!sessionId;
  const conversationProjectPage = useConversationProjectPage();
  const projectPageId = !onConsole ? null
    : routeId(sessionId ? conversationProjectPage?.project : searchParams.get('project'));
  const fromProjectRow = !!conversationProjectPage?.drawer && conversationProjectPage.project === projectPageId;
  const projectPageKey =
    (narrow || fromProjectRow) && projectPageId && openProjects.some((p) => encodeId(p.id) === projectPageId)
      ? `project:${projectPageId}`
      : null;
  const litWorkspaceId = projectPageKey ? null : activeWorkspaceId;

  // Where this tab is, for the space `/wiki` opens (design §12.3.4): the active workspace, or on a
  // project's page or its sessions page the workspace the project's coordinator runs in. A page that
  // is neither — the Projects or Tasks list — is nowhere, and the Wiki's own pages keep what the page
  // before them said.
  const projectInViewId = openProjectId ?? projectPageId;
  const projectInView = useQuery({ ...projectDetailsQuery(projectInViewId ?? ''), enabled: !!projectInViewId });
  const hereWorkspaceId = projectInViewId ? routeId(projectInView.data?.coordinatorWorkspaceId) : activeWorkspaceId;
  const onWiki = loc.pathname === '/wiki' || loc.pathname.startsWith('/wiki/');
  useEffect(() => {
    if (!onWiki) writeWikiFromWorkspace(hereWorkspaceId);
  }, [onWiki, hereWorkspaceId]);
  // Workspace/session routes have no proxy parent in TOP: a resolved Workspace highlights its own
  // row, while an unresolved deep link briefly leaves the fixed nav unselected. Machines & models and
  // the pages under it (a machine's, a key's, a pool's) light nothing, as Settings lights nothing.
  const routeKey = projectPageKey
    ? projectPageKey
    : activeWorkspaceId
    ? '' // scoped to one workspace — its row highlights below, no top item
    : loc.pathname.startsWith('/workspaces/') ||
        loc.pathname.startsWith('/sessions/') ||
        loc.pathname.startsWith('/agents/')
      ? ''
      : loc.pathname.startsWith('/projects/')
          ? (projectRowKey ?? 'projects')
          : onWiki
            ? 'wiki'
            // The Drive page and its Trash are Drive.
            : loc.pathname === '/drive' || loc.pathname.startsWith('/drive/')
              ? 'drive'
            // Every task route — all tasks, one task, a list, the tasks in none — is the Tasks
            // page, whose title picks among them.
            : loc.pathname.startsWith('/tasks/') || loc.pathname.startsWith('/lists/')
              ? 'tasks'
              : loc.pathname.slice(1);
  const [sel, setSel] = useState(routeKey);
  useEffect(() => setSel(routeKey), [routeKey]);

  const [projectsOpen, setProjectsOpen] = useState(true);
  // The Workspaces group folds like the Projects group. Rows with a runner drag directly to reorder.
  const [workspacesOpen, setWorkspacesOpen] = useState(true);

  // Under the fixed entries, the groups scroll as one, each group's head held at the top while its
  // rows pass under it (docs/mocks/sidebar-projects-scroll, 03).
  const listsRef = useRef<HTMLDivElement>(null);

  const { width: sidebarWidth, resizing, handleProps } = usePanelWidth({
    key: SIDEBAR_WIDTH_KEY, initial: DEFAULT_SIDEBAR_WIDTH, min: MIN_SIDEBAR_WIDTH, max: MAX_SIDEBAR_WIDTH, edge: 'right',
  });

  // Collapse the whole panel to a slim icon rail (desktop) — hands the content
  // region the full width back. Persisted so the choice survives a refresh.
  const [kept, setCollapsed] = useState<boolean>(
    () => localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1',
  );
  // A page may ask for the icon rail while it needs the width (the Wiki's chat column, `useSidebarFolded`): shown
  // collapsed then, and the toggle opens it back for that while without changing the choice kept above.
  const folded = useSidebarFolded();
  const [unfolded, setUnfolded] = useState(false);
  useEffect(() => {
    if (!folded) setUnfolded(false);
  }, [folded]);
  const collapsed = kept || (folded && !unfolded);
  // The guide's panel (lib/guide): its ✦ entrance sits in the footer below, beside the avatar.
  const { open: guideOpen, toggleGuide } = useGuide();
  const guideAvailable = useGuideAvailable();
  const guideUnread = feedbackUnreadCount(useQuery({ ...feedbackUnreadQuery(), enabled: guideAvailable }).data);
  const guideLabel = guideUnread > 0 ? t('common.guideTitleUnread', { count: guideUnread }) : t('common.guideTitle');
  const toggleCollapsed = useCallback(() => {
    if (folded && !kept) {
      setUnfolded((u) => !u);
      return;
    }
    setCollapsed((c) => {
      const next = !c;
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      return next;
    });
  }, [folded, kept]);
  // Cmd/Ctrl + Backslash toggles the sidebar — the VS Code / Linear / Notion convention.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        toggleCollapsed();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleCollapsed]);

  // Runners carry the computed `online` flag and the names the rows show. A runner going on or off
  // line is not on the control-plane stream, so this is read on the list budget's safety read while
  // the stream is live, and on its shared backoff while it is down (listBudget).
  const runners = useQuery({
    queryKey: ['runners'],
    queryFn: () => api<Runner[]>('/runners'),
    refetchInterval: streamPoll(15_000),
  });
  // The account's managed runner is never Offline here: asleep is Asleep, coming up is Waking up…
  // (docs/managed-runner-existing-account-entry-design.md, D4). Nothing is read with the feature off.
  const { managed: accountManaged } = useManagedRunner();
  // Which runner is Orbit Cloud: its row's `managed`, else the status's runnerId (an older server).
  const managedRunnerId = useManagedRunnerId();
  const wakeableRunnerId = managedSetupState(managedRunnerId, accountManaged?.status) ? managedRunnerId : null;
  const runnerOnlineById = useMemo(
    () => new Map((runners.data ?? []).map((runner) => [runner.id, runner.online])),
    [runners.data],
  );
  // Runner id → display name (displayName || name), matching how the rest of the app labels a
  // machine. Reuses the already-loaded ['runners'] cache, so the group headers cost no extra request.
  const runnerLabels = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of runners.data ?? []) m.set(r.id, machineName(r, managedRunnerId, t));
    return m;
  }, [runners.data, managedRunnerId, t]);

  // The account menu's Machines row: every machine, Orbit Cloud first, and how many of them are online.
  const machineList = managedFirst(runners.data ?? [], managedRunnerId);
  const onlineMachines = machineList.filter((runner) => runner.online).length;

  // The "Workspaces" list is the user's workspace definitions (model + tools).
  const workspaces = useQuery({
    queryKey: ['workspaces'],
    meta: { entities: ['workspace', 'checkout'] },
    queryFn: () => api<Workspace[]>('/workspaces'),
  });
  const openNewWorkspace = () => {
    onNavigate?.();
    navigate('/settings/workspaces/new');
  };
  // One order, the user's: the rows below, ⌘1‒9 and ⌘↑/↓ all read it (lib/workspaceOrder). The
  // runner is metadata on each row, not a sort key.
  const orderedWorkspaces = useMemo(() => orderWorkspaces(workspaces.data ?? []), [workspaces.data]);
  // The online machines no workspace is on yet, each a row after the workspaces that opens its new
  // session page, where its setup card is (board rule 9). Not before the list is known: every machine
  // would read as bare until it lands. In a team, only for who may make a workspace: its owners and admins.
  const bareMachines = useMemo(
    () => (manages && workspaces.isSuccess ? machinesToSetUp(runners.data ?? [], workspaces.data, accountManaged?.status) : []),
    [manages, runners.data, workspaces.data, workspaces.isSuccess, accountManaged],
  );

  // Each drop is saved at once, the machine cards' way: the rows (and their ⌘N) move immediately,
  // the server's list settles it, and a refusal puts them back.
  const qc = useQueryClient();
  const message = useToast();
  // A session row dropped on another workspace's row: Move… to that workspace (lib/sessionDrag).
  const [dropOnWorkspace, workspaceDropConfirmation] = useSessionWorkspaceDrop();
  const dropSessionOn = (target: Workspace) => (session: DraggedSession): void => {
    const from = workspaces.data?.find((w) => w.id === session.workspaceId)?.name ?? t('projects.listItsWorkspace');
    void dropOnWorkspace(session, { id: target.id, name: target.name }, from);
  };
  const reorderWorkspaces = useMutation({
    mutationFn: (ids: string[]) =>
      api<Workspace[]>('/workspaces/reorder', { method: 'POST', body: { ids } }),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['workspaces'] });
      const previous = qc.getQueryData<Workspace[]>(['workspaces']);
      if (previous) {
        const rank = new Map(ids.map((id, position) => [id, position]));
        qc.setQueryData<Workspace[]>(
          ['workspaces'],
          previous.map((a) => ({ ...a, position: rank.get(a.id) ?? a.position })),
        );
      }
      return { previous };
    },
    onError: (e: Error, _ids, context) => {
      if (context?.previous) qc.setQueryData(['workspaces'], context.previous);
      message.error(t('projects.listReorderFailed'), e.message);
    },
    onSuccess: (data) => qc.setQueryData(['workspaces'], data),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['workspaces'] }),
  });
  // A row's own actions (its ⋯, or a right-click; board docs/mocks/workspace-row-menu): things you
  // do with the workspace, then Settings last. Deleting and disabling live on the Settings page.
  const wakeManaged = useMutation({
    mutationFn: () =>
      api('/managed-runner/wake', { method: 'POST', body: { idempotencyKey: compatibleUuid() } }),
    onError: (e: Error) => message.error(t('projects.listWakeFailed'), e.message),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['managed-runner'] }),
  });
  const workspaceMenu = (a: Workspace): MenuItem[] => {
    const runnerId = workspaceRunnerId(a);
    const asleep =
      !!managedRowOf(accountManaged, runnerId)?.asleep && !!accountManaged?.status.actions.canWake && !wakeManaged.isPending;
    const github = a.source === 'GITHUB';
    const hasMachine = github ? (a.machines?.length ?? 0) > 0 : runnerId !== null;
    const settings = `/settings/workspaces/${encodeId(a.id)}`;
    const go = (path: string) => () => {
      onNavigate?.();
      navigate(path);
    };
    const addMachine: MenuItem = {
      key: 'add-machine',
      icon: <DesktopOutlined />,
      label: t('common.addMachineAction'),
      onSelect: go(`${settings}?addMachine=1`),
    };
    return [
      ...(asleep
        ? [{ key: 'wake', icon: <ThunderboltOutlined />, label: t('common.wakeMachineAction'), onSelect: () => wakeManaged.mutate() }]
        : []),
      ...(github && !hasMachine ? [addMachine] : []),
      ...(hasMachine
        ? [{ key: 'new-session', icon: <PlusOutlined />, label: t('common.newSession'), onSelect: go(`/workspaces/${encodeId(a.id)}/new`) }]
        : []),
      ...(asleep || hasMachine || github ? [{ type: 'separator' as const, key: 'divider' }] : []),
      ...(github && hasMachine ? [addMachine] : []),
      { key: 'settings', icon: <SettingOutlined />, label: t('sessions.listSettings'), onSelect: go(settings) },
    ];
  };
  const hasWorkspaceRows = orderedWorkspaces.length > 0 || bareMachines.length > 0;
  const hasProjects = openProjects.length > 0;

  const workspaceSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  // While a row is held, every row's ⌘N is the one it will have if the row is dropped here.
  const [dragPreviewIds, setDragPreviewIds] = useState<string[] | null>(null);
  // While any row is held, needs-you counts step aside so every row shows its ⌘N
  // (board docs/mocks/workspace-reorder, Web ③).
  const [workspaceDragging, setWorkspaceDragging] = useState(false);
  const onWorkspaceDragOver = ({ active, over }: DragOverEvent) =>
    setDragPreviewIds(
      over ? reorderedWorkspaceIds(orderedWorkspaces, String(active.id), String(over.id)) : null,
    );
  const onWorkspaceDragEnd = ({ active, over }: DragEndEvent) => {
    setDragPreviewIds(null);
    setWorkspaceDragging(false);
    if (!over || reorderWorkspaces.isPending) return;
    const ids = reorderedWorkspaceIds(orderedWorkspaces, String(active.id), String(over.id));
    if (ids) reorderWorkspaces.mutate(ids);
  };

  // Per-workspace Open-session tallies, counted server-side. Polls faster while anything is live.
  // This used to fetch every open session and tally them here, which on an account with
  // thousands of sessions was the app's heaviest request — and it ran on a 5–15s loop for two
  // badges per workspace. Sessions with no workspace still belong to no row, as before.
  const sessionCounts = useQuery({
    ...workspaceSessionCountsQuery(),
    // Every session event re-reads it (useControlPlane). The engineTurnActive/runningSubagents
    // transitions behind `running` are finer than those events, and wait for the list budget's
    // safety read while the stream is live (docs/list-freshness-design.md W4); while it is down,
    // the shared backoff, never faster than the cadence below.
    refetchInterval: (q) => listPollMs(!streamDown(), q, workspaceCountsPollInterval(q.state.data ?? [])),
  });
  // The "needs you" signal per workspace: how many of its Open sessions are blocked on an approval.
  // Lets a workspace row show its own attention count so you can jump straight to the workspace
  // that needs you.
  const workspaceNeedsYou = useMemo(
    () => new Map((sessionCounts.data ?? []).map((c) => [c.workspaceId, c.needsYou])),
    [sessionCounts.data],
  );
  // Every session whose row spins in the Session list (`phase` RUNNING): generating, or a background job in flight,
  // quiet or not. Unlike `active`, queued sessions are left out, so a queued-only workspace keeps the empty slot.
  const workspaceRunning = useMemo(
    () => new Map((sessionCounts.data ?? []).map((c) => [c.workspaceId, (c.running ?? 0) + (c.jobs ?? 0) + (c.stalledJobs ?? 0)])),
    [sessionCounts.data],
  );
  // A landing is no session, so the tally does not count one: the workspace of a landing project runs with it, as the
  // folder the project is filed in does (lib/sessionProjects).
  const landingWorkspaces = landingWorkspaceIds(projects.data ?? []);
  // Workspaces with a session Keep Free holds for low disk: the folder's amber badge (board
  // docs/mocks/workspace-disk-low-mark, B). Absent from a server before the field, so no badge there.
  // How many of each workspace's sessions a full runner holds: the folder's grey clock while nothing there runs
  // (board docs/mocks/queue-on-folder-and-workspace). Absent from a server before the field, so no clock there.
  const workspaceCapacityHeld = useMemo(
    () => new Map((sessionCounts.data ?? []).map((c) => [c.workspaceId, c.capacityHeld ?? 0])),
    [sessionCounts.data],
  );
  // Every queued turn in each workspace: the same grey clock when plain Queued is what waits.
  const workspaceQueued = useMemo(
    () => new Map((sessionCounts.data ?? []).map((c) => [c.workspaceId, c.queued ?? 0])),
    [sessionCounts.data],
  );
  const workspaceDiskHeld = useMemo(
    () => new Set((sessionCounts.data ?? []).filter((c) => (c.diskHeld ?? 0) > 0).map((c) => c.workspaceId)),
    [sessionCounts.data],
  );

  // Open a workspace's console — the same destination the runner detail page uses — on the folder
  // page its list was left on (lib/workspaceListFolder).
  // Config-only workspaces (no runner) have no console to open.
  // The lit workspace's row goes nowhere: its list is already showing.
  const openWorkspace = useCallback(
    (a: Workspace) => {
      onNavigate?.();
      if (!workspaceIsOpenable(a) || a.id === litWorkspaceId) return;
      navigate(workspaceListPath(a.id));
    },
    [navigate, onNavigate, litWorkspaceId],
  );

  const openTopNav = useCallback(
    (key: string, lit: string = sel) => {
      onNavigate?.();
      if (key === lit && loc.pathname === `/${key}`) return;
      navigate(`/${key}`);
    },
    [navigate, onNavigate, sel, loc.pathname],
  );

  // Cmd/Ctrl + P opens Projects from every route. Like the other modifier shortcuts, it remains
  // active while an input is focused; preventDefault in the handler suppresses browser Print.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      handleProjectsShortcut(event, () => openTopNav('projects'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openTopNav]);

  // ⌘/Ctrl + 1‒9 opens the matching workspace in the list. The modifier chord never
  // produces text input, so it fires even while a text field is focused;
  // preventDefault stops the browser's own tab-switch on the same chord.
  useEffect(() => {
    const list = orderedWorkspaces;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > 9 || n > list.length) return;
      e.preventDefault();
      openWorkspace(list[n - 1]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [orderedWorkspaces, openWorkspace]);

  // ⌘/Ctrl + Up/Down steps to the Workspace above/below the open one in the list's order — the
  // session list's own Up/Down, one level up, stopping at the ends the same way. With no Workspace
  // open there is nothing to step from, so the chord stays the browser's: a long page's jump to its
  // top or bottom.
  useEffect(() => {
    if (!activeWorkspaceId) return;
    const onKey = (e: KeyboardEvent) => {
      const dir = workspaceStepDirection(e, document.activeElement);
      if (dir === null) return;
      // Taken even at the first or last row: the browser's own use of the chord would jump the
      // conversation to its top or bottom, which is not what "the Workspace above" asked for.
      e.preventDefault();
      const from = orderedWorkspaces.findIndex((a) => a.id === activeWorkspaceId);
      const next = from === -1 ? undefined : orderedWorkspaces[from + dir];
      // Config-only rows follow all workspaces whose console can open.
      if (next) openWorkspace(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeWorkspaceId, orderedWorkspaces, openWorkspace]);

  // A Workspace reached by ⌘↑/↓ or ⌘1‒9, while its row is scrolled
  // out of the shared list scrolls into view there, or nothing lit would say where you are. Only the
  // list moves: scrollIntoView would also move the off-canvas drawer's ancestors.
  useEffect(() => {
    const lists = listsRef.current;
    const row = lists?.querySelector<HTMLElement>('.tp-group-workspaces .tp-item.active');
    if (!lists || !row) return;
    const list = lists.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    // Its group's head stays at the top while the rows pass under it, so a row is in view below it.
    const head = row.closest('.tp-group')?.querySelector('.tp-group-head')?.getBoundingClientRect().height ?? 0;
    if (box.top < list.top + head) lists.scrollTop -= list.top + head - box.top;
    else if (box.bottom > list.bottom) lists.scrollTop += box.bottom - list.bottom;
  }, [litWorkspaceId, sel]);

  // A project's row opens its coordinator conversation as that row's root (owner 2026-12-16,
  // docs/mocks/project-row-opens-coordinator): the page is marked `drawer`, so a phone shows ☰
  // instead of ← and a wider window drops the workspace's session list and lights the project's row.
  // Beside an open conversation it switches the project column (which opens that project's
  // coordinator); elsewhere it navigates with `projectDrawer: true` so the workspace view lands on the
  // coordinator, or on the project's own page when the project has no sessions or there is no
  // workspace. A session shared with you is drawn as the guest view, which has no project column (its
  // owner's read fails for you), so from there the page opens too.
  const openProject = (project: SidebarProject) => {
    onNavigate?.();
    const key = encodeId(project.id);
    const besideConversation = !!sessionId && !narrow && !sessionQ.isError;
    const membership = sessionQ.data?.projectMembership;
    const onCoordinator = membership?.role === 'COORDINATOR' && membership.projectId === project.id;
    if (sel === `project:${key}` && (!besideConversation || onCoordinator)) return;
    setSel(`project:${key}`);
    // Beside another project's conversation (or none's) switching the column opens this one's
    // coordinator; beside its coordinator it only drops the list. From one of the project's other
    // sessions the address goes through the project's page, which lands on the coordinator.
    if (besideConversation && (projectPageId !== key || onCoordinator)) {
      setConversationProjectPage({ project: key, completed: false, drawer: true });
      return;
    }
    const over = activeWorkspaceId ?? orderedWorkspaces.find(workspaceIsOpenable)?.id;
    if (over) {
      setConversationProjectPage({ project: key, completed: false, drawer: true });
      navigate(`/workspaces/${encodeId(over)}?project=${key}`, { state: { projectDrawer: true } });
      return;
    }
    navigate(`/projects/${key}`);
  };

  return (
    <aside
      className={`app-nav${open ? ' open' : ''}${collapsed ? ' collapsed' : ''}${resizing ? ' resizing' : ''}`}
      data-team={team ? '' : undefined}
      style={{ ...teamVars(team), width: collapsed ? undefined : sidebarWidth }}
    >
      <div className="tp-brand">
        <span className="tp-brand-logo">
          <svg width={22} height={22} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="og-nav" x1="14" y1="12" x2="50" y2="54" gradientUnits="userSpaceOnUse">
                <stop stopColor="#5b8bff" />
                <stop offset="1" stopColor="#3370ff" />
              </linearGradient>
            </defs>
            <g transform="rotate(-26 32 32)">
              <ellipse cx="32" cy="32" rx="28" ry="12.5" stroke="url(#og-nav)" strokeWidth="3.4" opacity="0.6" />
              <circle cx="56" cy="25.6" r="5.4" fill="url(#og-nav)" />
            </g>
            <rect x="19" y="20" width="26" height="24" rx="6" fill="url(#og-nav)" />
            <path d="M25 27.5 L30 32 L25 36.5" stroke="#fff" strokeWidth="2.9" strokeLinecap="round" strokeLinejoin="round" />
            <line x1="33" y1="35.8" x2="39.5" y2="35.8" stroke="#fff" strokeWidth="2.9" strokeLinecap="round" />
          </svg>
        </span>
        <span className="tp-brand-name">Orbit</span>
        <Tooltip side="bottom" content={collapsed ? t('common.expandSidebar') : t('common.collapseSidebar')}>
          <button
            type="button"
            className="tp-collapse-btn"
            onClick={toggleCollapsed}
            aria-label={collapsed ? t('common.expandSidebar') : t('common.collapseSidebar')}
          >
            {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          </button>
        </Tooltip>
      </div>

      {/* Collapsed-only icon rail: the fixed top-nav as icons. The dynamic lists (workspaces,
          wikis, projects) have no icon form, so they fold away — expand to bring them back. The
          workspaces themselves stay as monogram avatars below. Shown only when collapsed, on desktop. */}
      <div className="tp-rail">
        {topItems.map((item) => {
          const itemLabel = t(item.labelKey);
          return (
          <Tooltip key={item.key} content={`${itemLabel}${item.shortcut ? `  ${item.shortcut}` : ''}`} side="right">
            <div
              className={`tp-rail-item ${sel === item.key ? 'active' : ''}`}
              onClick={() => openTopNav(item.key)}
              onKeyDown={(event) => handleNavActivation(event, () => openTopNav(item.key))}
              role="link"
              tabIndex={0}
              aria-current={sel === item.key ? 'page' : undefined}
              aria-label={(item.key === 'scheduled' && scheduledNeeds > 0) || (item.key === 'wiki' && wikiWaitingCount > 0) ? undefined : `${itemLabel}${item.shortcut ? `  ${item.shortcut}` : ''}`}
            >
              <span className="tp-ico">{item.icon}</span>
              {item.key === 'scheduled' && scheduledRunning && (
                <span className="tp-rail-scheduled-running" role="img" aria-label={t('common.scheduledRunRunning')} />
              )}
              {item.key === 'scheduled' && scheduledNeeds > 0 && (
                <span className="tp-rail-badge needs-you" data-scheduled-count="">
                  {scheduledNeeds}
                </span>
              )}
              {item.key === 'wiki' && wikiWaitingCount > 0 && (
                <Tooltip content={wikiWaitingOnYou(wikiWaitingCount)} delay={TEXT_TOOLTIP_DELAY_MS}>
                  <span
                    className="tp-rail-badge needs-you"
                    aria-label={wikiWaitingOnYou(wikiWaitingCount)}
                  >
                    {wikiWaitingCount}
                  </span>
                </Tooltip>
              )}
            </div>
          </Tooltip>
          );
        })}
        {/* The user's workspaces, kept reachable when collapsed: a monogram avatar each
            (workspaces have identity + exceptional/activity state + ⌘1‒9, so unlike the
            text-titled projects they read fine as icons). Same order, same shortcuts. */}
        {orderedWorkspaces.length > 0 && <div className="tp-rail-divider" />}
        {orderedWorkspaces.map((a, i) => {
          const runnerId = workspaceRunnerId(a);
          const shortcutLabel = workspaceShortcutLabel(i);
          const badge = machineBadge(a, wakeableRunnerId, t);
          const machineNames = workspaceMachineNames(a, runnerLabels, managedRunnerId, t);
          const runnerLabel =
            (runnerId ? runnerLabels.get(runnerId) : null) ??
            (a.runner ? machineName(a.runner, managedRunnerId, t) || null : null) ??
            t('sessions.listShared');
          return (
            <Tooltip key={a.id} content={`${a.name} · ${badge?.label ?? (machineNames.length > 1 ? machineNames.join(', ') : runnerLabel)}${badge?.warning ? ' · ' + badge.warning : ''}${shortcutLabel ? `  ${shortcutLabel}` : ''}`} side="right">
              <div
                className={`tp-rail-item ${a.id === litWorkspaceId ? 'active' : ''}`}
                onClick={() => openWorkspace(a)}
              >
                <span className="tp-rail-avatar">{(a.name.trim()[0] ?? '?').toUpperCase()}</span>
                <WorkspaceStateMark
                  compact
                  managed={managedRowOf(accountManaged, runnerId, t)}
                  offline={
                    !managedRowOf(accountManaged, runnerId) &&
                    workspaceRunnerIsOffline(runnerId, runnerId ? runnerOnlineById.get(runnerId) : undefined)
                  }
                  running={(workspaceRunning.get(a.id) ?? 0) > 0 || landingWorkspaces.has(a.id)}
                  diskHeld={workspaceDiskHeld.has(a.id)}
                  needsYou={workspaceNeedsYou.get(a.id) ?? 0}
                  runnerLabel={runnerLabel}
                />
              </div>
            </Tooltip>
          );
        })}
      </div>

      <div className="tp-scroll">
        <div className="tp-section">
          {topItems.map((item) => {
            const itemLabel = t(item.labelKey);
            return (
            <div
              key={item.key}
              className={`tp-item ${sel === item.key ? 'active' : ''}`}
              onClick={() => openTopNav(item.key)}
              onKeyDown={(event) => handleNavActivation(event, () => openTopNav(item.key))}
              role="link"
              tabIndex={0}
              aria-current={sel === item.key ? 'page' : undefined}
            >
              {item.key === 'scheduled' ? (
                <span className="tp-ico tp-workspace-icon">
                  {item.icon}
                  {scheduledRunning && (
                    <Tooltip content={t('common.running')} delay={TEXT_TOOLTIP_DELAY_MS}>
                      <span
                        className="tp-workspace-icon-running"
                        role="img"
                        aria-label={t('common.scheduledRunRunning')}
                        data-scheduled-running=""
                      />
                    </Tooltip>
                  )}
                </span>
              ) : (
                <span className="tp-ico">{item.icon}</span>
              )}
              <span className="tp-label">{itemLabel}</span>
              {item.key === 'scheduled' && scheduledNeeds > 0 ? (
                <span className="tp-count needs-you" data-scheduled-count="">
                  {scheduledNeeds}
                </span>
              ) : item.key === 'wiki' && wikiWaitingCount > 0 ? (
                <Tooltip content={wikiWaitingOnYou(wikiWaitingCount)} delay={TEXT_TOOLTIP_DELAY_MS}>
                  <span
                    className="tp-count needs-you"
                    aria-label={wikiWaitingOnYou(wikiWaitingCount)}
                  >
                    {wikiWaitingCount}
                  </span>
                </Tooltip>
              ) : (
                item.shortcut && (
                  <Tooltip content={t('common.openItemShortcut', { label: itemLabel, shortcut: item.shortcut })} delay={TEXT_TOOLTIP_DELAY_MS}>
                    <kbd
                      className="tp-count tp-nav-shortcut"
                    >
                      {item.shortcut}
                    </kbd>
                  </Tooltip>
                )
              )}
            </div>
            );
          })}
        </div>

        <div className="tp-divider" />

        <div
          ref={listsRef}
          className="tp-lists autohide-scrollbar"
        >
          <div className="tp-group tp-group-workspaces">
            {hasWorkspaceRows && (
              <WorkspacesHead
                count={orderedWorkspaces.length}
                open={workspacesOpen}
                onToggle={() => setWorkspacesOpen((o) => !o)}
                onNewWorkspace={runners.data?.length ? openNewWorkspace : undefined}
              />
            )}
            {/* Rows with a runner drag directly to reorder; a config-only row with no runner stays
                out of the sortable context because it sorts last whatever it is given. */}
            <DndContext
              sensors={workspaceSensors}
              collisionDetection={closestCenter}
              onDragStart={() => setWorkspaceDragging(true)}
              onDragOver={onWorkspaceDragOver}
              onDragEnd={onWorkspaceDragEnd}
              onDragCancel={() => {
                setDragPreviewIds(null);
                setWorkspaceDragging(false);
              }}
            >
              <SortableContext
                items={orderedWorkspaces.filter(workspaceIsOpenable).map((a) => a.id)}
                strategy={verticalListSortingStrategy}
              >
                {workspacesOpen &&
                  orderedWorkspaces.map((a, index) => {
                    const runnerId = workspaceRunnerId(a);
                    const runnerLabel =
                      (runnerId ? runnerLabels.get(runnerId) : null) ??
                      (a.runner ? machineName(a.runner, managedRunnerId, t) || null : null) ??
                      t('sessions.listShared');
                    // Orbit Cloud is hosted, apart from your own machines' tools and keys: its workspaces wear its
                    // cloud, and every other workspace keeps the folder (docs/mocks/workspace-machine-icon, B).
                    const onCloud = !!runnerId && !!managedRunnerId && routeId(runnerId) === routeId(managedRunnerId);
                    const row = (
                      <WorkspaceRow
                        key={a.id}
                        workspace={a}
                        wakeableRunnerId={wakeableRunnerId}
                        runnerLabel={runnerLabel}
                        machineNames={workspaceMachineNames(a, runnerLabels, managedRunnerId, t)}
                        cloud={onCloud}
                        active={a.id === litWorkspaceId}
                        managed={managedRowOf(accountManaged, runnerId, t)}
                        offline={
                          !managedRowOf(accountManaged, runnerId) &&
                          workspaceRunnerIsOffline(runnerId, runnerId ? runnerOnlineById.get(runnerId) : undefined)
                        }
                        running={(workspaceRunning.get(a.id) ?? 0) > 0 || landingWorkspaces.has(a.id)}
                        diskHeld={workspaceDiskHeld.has(a.id)}
                        waiting={workspaceCapacityHeld.get(a.id) ?? 0}
                        queued={workspaceQueued.get(a.id) ?? 0}
                        needsYou={workspaceDragging ? 0 : (workspaceNeedsYou.get(a.id) ?? 0)}
                        shortcutLabel={workspaceShortcutLabel(dragPreviewIds?.indexOf(a.id) ?? index)}
                        onOpen={openWorkspace}
                        menu={workspaceMenu(a)}
                        onSessionDrop={dropSessionOn(a)}
                      />
                    );
                    return workspaceIsOpenable(a) ? (
                      <SortableWorkspaceRow
                        key={a.id}
                        workspace={a}
                        disabled={reorderWorkspaces.isPending}
                      >
                        {row}
                      </SortableWorkspaceRow>
                    ) : (
                      row
                    );
                  })}
              </SortableContext>
            </DndContext>
            {workspacesOpen &&
              bareMachines.map((runner) => (
                <div
                  key={runner.id}
                  className={`tp-item tp-setup${runner.id === settingUpRunnerId ? ' active' : ''}`}
                  onClick={() => {
                    onNavigate?.();
                    navigate(machineDraftPath(runner.id));
                  }}
                >
                  <span className="tp-ico tp-workspace-icon">
                    <FolderAddOutlined aria-hidden="true" />
                  </span>
                  <span className="tp-label tp-workspace-label">
                    <span className="tp-workspace-name">{setupTitle(machineName(runner, managedRunnerId, t))}</span>
                  </span>
                </div>
              ))}
          </div>

          {hasWorkspaceRows && hasProjects && <div className="tp-divider" />}

          {/* The open projects close the rail, as they close the iPhone drawer: the ones waiting on
              you first, then by the newest activity (lib/projectAttention `sidebarProjects`). The
              task lists that stood here are picked from the Tasks page's title now, as the phone
              picks them from its Tasks page. Closed projects are the Projects page's to list. */}
          {openProjects.length > 0 && (
            <div className="tp-group tp-group-projects">
              <div className="tp-group-head" onClick={() => setProjectsOpen((o) => !o)}>
                <span className="tp-group-name">{t('common.navProjects')}</span>
                <span className="tp-count">{openProjects.length}</span>
                <CaretDownOutlined className={`tp-caret ${projectsOpen ? '' : 'collapsed'}`} />
              </div>
              {projectsOpen &&
                openProjects.map((project) => (
                  <ProjectRow
                    key={project.id}
                    project={project}
                    active={sel === `project:${encodeId(project.id)}`}
                    onOpen={openProject}
                  />
                ))}
            </div>
          )}

          {/* Sessions other people invited you to reply in: the rail's last group (session guests §4). */}
          <SharedWithMeGroup
            onOpen={(path) => {
              onNavigate?.();
              navigate(path);
            }}
          />
        </div>
      </div>

      <WebPushOffer placement="rail" />
      <div className="tp-user">
        <Menu
          side="top"
          align="start"
          open={accountMenuOpen}
          onOpenChange={(next) => {
            setAccountMenuOpen(next);
            if (next && isAdmin) void feedbackReports.refetch();
          }}
          popupClassName="tp-account-menu"
          items={[
            {
              key: 'profile',
              className: 'tp-account-profile',
              label: (
                <span className="tp-account-profile-content">
                  <Avatar
                    size={36}
                    src={avatar.data}
                    icon={<UserOutlined />}
                    style={{ background: 'var(--brand)', flex: 'none' }}
                  />
                  <span className="tp-account-identity">
                    <span className="tp-account-name">
                      {me.data?.name || me.data?.email || t('settings.groupProfile')}
                    </span>
                    <span className="tp-account-detail">
                      {me.data?.name && me.data.name !== me.data.email ? me.data.email : t('common.viewProfile')}
                    </span>
                  </span>
                </span>
              ),
              onSelect: () => navigate('/settings/profile'),
            },
            { type: 'separator', key: 'identity' },
            ...switcher.items,
            {
              key: 'appearance',
              icon: <BgColorsOutlined />,
              label: (
                <span className="tp-account-appearance-label">
                  <span>{t('settings.appearance')}</span>
                  <span className="tp-account-current-theme">
                    {mode === 'system' ? t('settings.system') : mode === 'light' ? t('settings.light') : t('settings.dark')}
                  </span>
                </span>
              ),
              children: (
                // Each with its mark before it, as the Machines level draws its rows (docs/mocks/machine-menu-icons/03-appearance-icons, A).
                [
                  { key: 'system', label: t('settings.system'), mark: <DesktopOutlined aria-hidden /> },
                  { key: 'light', label: t('settings.light'), mark: <SunOutlined aria-hidden /> },
                  { key: 'dark', label: t('settings.dark'), mark: <MoonOutlined aria-hidden /> },
                ] as { key: ThemeMode; label: string; mark: ReactNode }[]
              ).map((it) => ({
                key: `theme-${it.key}`,
                textValue: it.label,
                label: (
                  <span className="tp-account-machine-os">
                    {it.mark}
                    {it.label}
                  </span>
                ),
                icon:
                  mode === it.key ? (
                    <CheckOutlined />
                  ) : (
                    <span style={{ display: 'inline-block', width: 14 }} />
                  ),
                onSelect: () => {
                  if (mode !== it.key) setMode(it.key);
                },
              })),
              popupClassName: 'tp-account-submenu',
            },
            // Every machine, a level down with its state, as Settings lists them: there is no one Machines page to
            // open, so the row picks one. With none yet it is the way to add the
            // first, for whoever may add one.
            ...(machineList.length > 0
              ? [{
                  key: 'machines',
                  icon: <DesktopOutlined />,
                  label: (
                    <span className="tp-account-appearance-label">
                      <span>{t('settings.groupMachines')}</span>
                      <span className="tp-account-current-theme">
                        {onlineMachines === machineList.length
                          ? t('common.allOnline')
                          : t('common.onlineOfTotal', { online: String(onlineMachines), total: String(machineList.length) })}
                      </span>
                    </span>
                  ),
                  children: [
                    ...machineList.map((runner, index) => {
                      // The managed runner's own state stands for Online/Offline; Ready says no more than its green dot.
                      const managedRow = managedRowOf(accountManaged, runner.id, t);
                      const ready = managedRow ? managedRow.tone === 'ready' : runner.online;
                      // Orbit Cloud, pinned first with its blue cloud icon, no divider before your own machines.
                      const cloud = index === 0 && !!managedRunnerId && routeId(runner.id) === routeId(managedRunnerId);
                      const holder = machineHolder(runner);
                      return {
                        key: `machine-${runner.id}`,
                        textValue: machineName(runner, managedRunnerId, t),
                        icon: (
                          <span
                            className="tp-account-machine-dot"
                            data-online={ready}
                          />
                        ),
                        label: (
                          <span className="tp-account-appearance-label">
                            {cloud ? (
                              <span className="tp-account-machine-cloud">
                                <CloudOutlined aria-hidden />
                                {machineName(runner, managedRunnerId, t)}
                              </span>
                            ) : (
                              // Every other machine by the OS it reported (docs/mocks/machine-menu-icons, A).
                              <span className="tp-account-machine-os">
                                <MachineOsIcon runner={runner} />
                                {machineName(runner, managedRunnerId, t)}
                              </span>
                            )}
                            {(!ready || holder) && (
                              <span className="tp-account-current-theme">
                                {holder ? [holder, ready ? null : managedRow?.label ?? t('common.offline')].filter(Boolean).join(' · ') : managedRow?.label ?? t('common.offline')}
                              </span>
                            )}
                          </span>
                        ),
                        onSelect: () => navigate(`/settings/machines/${encodeId(runner.id)}`),
                      };
                    }),
                    ...(manages ? [
                      { type: 'separator' as const, key: 'machines-add-separator' },
                      {
                        key: 'machines-add',
                        // Its + leads, in the machines' icon column, so the words start where their names do; the end column
                        // is the machines' state alone (docs/mocks/machine-menu-icons/02-add-machine-align, A).
                        textValue: t('settings.addMachine'),
                        label: (
                          <span className="tp-account-machine-os">
                            <PlusOutlined aria-hidden />
                            {t('settings.addMachine')}
                          </span>
                        ),
                        onSelect: () => navigate('/settings/machines/new'),
                      },
                    ] : []),
                  ],
                  popupClassName: 'tp-account-submenu',
                }]
              : manages ? [{
                  key: 'machines',
                  icon: <DesktopOutlined />,
                  label: (
                    <span className="tp-account-appearance-label">
                      <span>{t('settings.groupMachines')}</span>
                      <span className="tp-account-current-theme">{t('common.none')}</span>
                    </span>
                  ),
                  onSelect: () => navigate('/settings/machines/new'),
                }] : []),
            // Settings' Resources pages, a level down (docs/mocks/account-menu-resources, A). No row where the server has none.
            ...(resourcePages.length > 0
              ? [
                  {
                    key: 'resources',
                    icon: <DatabaseOutlined />,
                    label: t('settings.groupResources'),
                    children: resourcePages.map((page) => ({
                      key: page.path,
                      textValue: t(page.labelKey),
                      label: (
                        <span className="tp-account-machine-os">
                          {RESOURCE_ICONS[page.path]}
                          {t(page.labelKey)}
                        </span>
                      ),
                      onSelect: () => navigate(page.path),
                    })),
                    popupClassName: 'tp-account-submenu',
                  },
                ]
              : []),
            // Native client downloads (Mac, iPhone/iPad, Android), one click from the account menu.
            {
              key: 'download-apps',
              icon: <DownloadOutlined />,
              label: t('common.navDownloadApps'),
              onSelect: () => navigate('/download'),
            },
            // The full help center (board help-center 01 ⓪②), where a reader who looks in the account menu finds it.
            {
              key: 'help',
              icon: <QuestionCircleOutlined />,
              label: t('common.navHelpCenter'),
              onSelect: () => navigate(HELP_PATH),
            },
            {
              key: 'settings',
              icon: <SettingOutlined />,
              label: t('settings.title'),
              onSelect: () => navigate('/settings'),
            },
            // User management, for admins only. It opens a settings page as the row above does, so
            // it sits in that row's group. The menu opens from the collapsed rail's avatar too, so
            // Admin stays reachable with the panel collapsed.
            ...(isAdmin
              ? [
                  {
                    key: 'admin',
                    icon: <TeamOutlined />,
                    textValue: t('common.navAdmin'),
                    label: (
                      <span className="tp-account-appearance-label">
                        <span>{t('common.navAdmin')}</span>
                        {unansweredFeedback ? <span className="settings-nav-count">{unansweredFeedback}</span> : null}
                      </span>
                    ),
                    onSelect: () => navigate('/admin'),
                  },
                ]
              : []),
            { type: 'separator', key: 'session' },
            {
              key: 'logout',
              icon: <LogoutOutlined />,
              label: t('common.logOut'),
              danger: true,
              onSelect: () => void logout(),
            },
          ]}
          trigger={
            <button
              type="button"
              className={`tp-user-trigger ${accountMenuOpen ? 'open' : ''}`}
              aria-label={`${t('common.accountMenu', { name: team?.name || me.data?.name || me.data?.email || t('settings.groupProfile') })}${switcher.waitingElsewhere ? '. Something is waiting on you in another account' : switcher.waitingHere ? '. Something is waiting on you' : ''}${unansweredFeedback ? `. ${t('admin.navUserFeedback')}: ${unansweredFeedback}` : ''}`}
            >
              {/* Whose account this is: the person in their own, the team while in one (docs/mocks/team-accounts 1). */}
              <span className="tp-user-mark">
                {team ? (
                  <AccountMark account={team} size={32} />
                ) : (
                  <Avatar
                    size={32}
                    src={avatar.data}
                    icon={<UserOutlined />}
                    style={{ background: 'var(--brand)', flex: 'none' }}
                  />
                )}
                {unansweredFeedback ? <span className="tp-user-feedback-dot" aria-hidden /> : null}
              </span>
              {(team || me.data) && (
                <span className="tp-user-name">{team?.name || me.data?.name || me.data?.email}</span>
              )}
              {(switcher.waitingElsewhere || switcher.waitingHere) && <span className="account-dot" data-elsewhere="" aria-hidden />}
            </button>
          }
        />
        {/* The guide's entrance (board docs/mocks/guide-in-ask/04 B): its ✦ mark beside the avatar, opening and
            closing the guide's own panel. On the collapsed rail it stacks above the avatar. Not drawn on a server
            with no guide (no DeepSeek key, lib/guideSwitch). */}
        {guideAvailable && <Tooltip content={guideLabel}>
          <button
            type="button"
            className={`tp-guide${guideOpen ? ' active' : ''}`}
            aria-label={guideLabel}
            aria-pressed={guideOpen}
            onClick={() => {
              toggleGuide();
              onNavigate?.();
            }}
          >
            <span aria-hidden>✦</span>
            {guideUnread > 0 && <span className="tp-guide-unread" aria-hidden />}
          </button>
        </Tooltip>}
      </div>

      <PanelResizer className="tp-resizer" aria-label={t('common.resizeNavigation')} {...handleProps} />
      {workspaceDropConfirmation}
    </aside>
  );
}

/**
 * One open project in the rail's Projects group. The same two facts the iPhone drawer marks a
 * project row with (OrbitKit `drawerMark`), each in the slot this rail already gives it: work in
 * flight is the breathing dot in the icon column, where a Workspace draws its folder and its
 * activity, so the title lines up with the Workspace names rather than indenting past them; the
 * items waiting on you are the amber count at the far end, the pill a Workspace counts its waiting
 * sessions with. Both can show at once — they answer different questions.
 */
export function ProjectRow({
  project,
  active,
  onOpen,
}: {
  project: SidebarProject;
  active: boolean;
  onOpen: (project: SidebarProject) => void;
}) {
  const { t } = useLocale();
  const working = projectIsWorking(project);
  const needsYou = projectNeedsYouCount(project);
  const waiting = t('common.waitingOnYou', { count: String(needsYou) });
  return (
    <div className={`tp-item tp-project ${active ? 'active' : ''}`} onClick={() => onOpen(project)}>
      <span className="tp-ico tp-project-mark">
        <Tooltip content={working ? t('common.workInFlight') : undefined} delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className={`tp-list-dot ${working ? 'running' : ''}`} aria-label={working ? t('common.workInFlight') : undefined} />
        </Tooltip>
      </span>
      <span className="tp-label">{project.title}</span>
      {needsYou > 0 && (
        <Tooltip content={waiting} delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="tp-count needs-you" aria-label={waiting}>
            {needsYou}
          </span>
        </Tooltip>
      )}
    </div>
  );
}

/** The trailing status slot shared by the expanded row and collapsed rail.
 *
 * In the expanded list — the desktop sidebar and the <=960px drawer alike — this slot is the
 * needs-you count's alone: activity and Runner availability live on the leading folder, so every
 * row's marks line up in one column whether or not a count sits at the row's far end. The compact
 * rail pins the count to the avatar's top corner and activity to its bottom one: beside it rather
 * than replaced by it, because the two answer different questions and the server leaves the
 * sessions waiting on you out of `running`. The rail keeps its existing Disconnect overlay
 * in that bottom corner because its avatar is a separate surface, and a count still outranks it.
 */
export function WorkspaceStateMark({
  offline,
  managed = null,
  running,
  diskHeld = false,
  needsYou,
  runnerLabel,
  compact = false,
}: {
  offline: boolean;
  /** The account's managed runner, when it is this workspace's: its shared state instead of Offline. */
  managed?: ManagedRunnerRow | null;
  running: boolean;
  /** Keep Free holds one of its sessions for low disk: the amber mark, in the corner activity would take. */
  diskHeld?: boolean;
  needsYou: number;
  runnerLabel?: string;
  compact?: boolean;
}) {
  const { t } = useLocale();
  let badge: ReactNode = null;
  if (needsYou > 0) {
    const title = t('common.sessionsNeedReply', { count: needsYou });
    badge = (
      <Tooltip content={title} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span
          className={compact ? 'tp-rail-badge needs-you' : 'tp-count needs-you'}
          aria-label={title}
        >
          {needsYou}
        </span>
      </Tooltip>
    );
  }
  if (!compact) return badge;
  if (managedRest(managed) && !running) {
    if (badge) return badge;
    return <ManagedRunnerMark row={managed!} className="tp-rail-managed" />;
  }
  if (offline) {
    if (badge) return badge;
    const title = runnerLabel ? t('common.runnerIsOffline', { name: runnerLabel }) : t('common.runnerOffline');
    return (
      <Tooltip content={title}>
        <span
          className="tp-rail-offline"
          role="img"
          aria-label={title}
          style={{ display: 'flex', color: 'var(--text-3)', fontSize: 16 }}
        >
          <SidebarNavIcon name="offline" />
        </span>
      </Tooltip>
    );
  }
  if (diskHeld) {
    return (
      <>
        <LowDiskMark className="tp-rail-disk" />
        {badge}
      </>
    );
  }
  if (running) {
    return (
      <>
        <Tooltip content={t('common.running')}>
          <LoadingOutlined
            className="tp-rail-running"
            spin
            aria-label={t('common.sessionRunning')}
            style={{ color: 'var(--brand)', fontSize: 16 }}
          />
        </Tooltip>
        {badge}
      </>
    );
  }
  return badge;
}

/** The amber mark on a workspace while Keep Free holds one of its sessions for low disk (board
 *  docs/mocks/workspace-disk-low-mark, B): only the owner can free the space. */
function LowDiskMark({ className }: { className: string }) {
  const { t } = useLocale();
  return (
    <Tooltip content={t('projects.runnerDiskLow')}>
      <ExclamationCircleFilled className={className} role="img" aria-label={t('projects.runnerDiskLow')} />
    </Tooltip>
  );
}

/** A managed runner not simply ready: the sidebar marks it, quietly, where Offline would have been. */
function managedRest(row: ManagedRunnerRow | null | undefined): boolean {
  return !!row && row.kind !== 'available';
}

/** The managed runner's state on a workspace: a grey dot (asleep, waking) or an orange one, its words on hover. */
export function ManagedRunnerMark({ row, className }: { row: ManagedRunnerRow; className: string }) {
  const title = row.detail ? `${row.label} · ${row.detail}` : row.label;
  return (
    <Tooltip content={title}>
      <span
        className={`${className} managed-mark managed-mark--${row.tone}`}
        role="img"
        aria-label={title}
        data-kind={row.kind}
      />
    </Tooltip>
  );
}

// A compact, permanently visible workspace row. Its folder (Orbit Cloud's cloud, for a workspace there)
// occupies the same icon column as the fixed first-level destinations above, so Workspace names share their
// label alignment. Runner is descriptive metadata on the same line, not a disclosure parent the user has to remember.
export function WorkspaceRow({
  workspace,
  wakeableRunnerId,
  runnerLabel,
  machineNames = [],
  cloud = false,
  active,
  offline,
  managed = null,
  running,
  diskHeld = false,
  waiting = 0,
  queued = 0,
  needsYou,
  shortcutLabel,
  onOpen,
  menu = [],
  onSessionDrop,
}: {
  workspace: Workspace;
  wakeableRunnerId?: string | null;
  runnerLabel: string;
  /** A GitHub workspace's machines by name: with more than one, the row names none and a tooltip at its right lists them. */
  machineNames?: string[];
  /** On Orbit Cloud: its cloud stands in the folder's place. */
  cloud?: boolean;
  active: boolean;
  offline: boolean;
  /** The account's managed runner, when it is this workspace's: Asleep or Waking up…, never Offline. */
  managed?: ManagedRunnerRow | null;
  running: boolean;
  /** Keep Free holds one of its sessions for low disk: the folder's amber badge. */
  diskHeld?: boolean;
  /** How many of its sessions a full runner holds: the folder's grey clock while nothing runs there. */
  waiting?: number;
  /** How many of its sessions have a queued turn (any reason): the same clock when no capacity gate names the wait. */
  queued?: number;
  needsYou: number;
  shortcutLabel?: string | null;
  onOpen: (a: Workspace) => void;
  /** The row's ⋯ menu, also opened by a right-click on the row. */
  menu?: MenuItem[];
  /** A session row from another workspace dropped here (lib/sessionDrag): Move… to this workspace. */
  onSessionDrop?: (session: DraggedSession) => void;
}) {
  const { t } = useLocale();
  const badge = machineBadge(workspace, wakeableRunnerId, t);
  // Several machines: the row names none, and a tooltip past the row's right edge lists them.
  const machinesTip = !badge && machineNames.length > 1 ? machineNames.join('\n') : null;
  const label = machinesTip ? (
    <span className="tp-label tp-workspace-label">
      <span className="tp-workspace-name">{workspace.name}</span>
    </span>
  ) : (
    <span className="tp-label tp-workspace-label">
      <span className="tp-workspace-name">{workspace.name}</span>
      <span className="tp-workspace-separator" aria-hidden="true">
        ·
      </span>
      {badge ? <Badge tone={badge.warning ? 'warning' : 'default'} title={badge.warning}>
        {badge.label}
      </Badge> : <Tooltip content={runnerLabel} truncatedOnly>
        <span className="tp-workspace-runner">
          {runnerLabel}
        </span>
      </Tooltip>}
    </span>
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const shortcut = shortcutLabel && (
    <Tooltip content={t('common.openWorkspaceShortcut', { shortcut: shortcutLabel })} delay={TEXT_TOOLTIP_DELAY_MS}>
      <kbd
        className="tp-count tp-workspace-shortcut"
      >
        {shortcutLabel}
      </kbd>
    </Tooltip>
  );
  const offlineTitle = runnerLabel ? t('common.runnerIsOffline', { name: runnerLabel }) : t('common.runnerOffline');
  // Disconnection remains higher priority than background activity. A needs-you count does not
  // hide it: the count sits at the row's other end, and the server leaves the sessions waiting on
  // you out of `running`, so a dot beside it is other work still moving. The desktop
  // sidebar and the drawer draw this same quiet mark.
  // The low-disk badge asks the owner for something, so it takes the corner from the running dot; an
  // offline or resting runner's own mark still wins (board docs/mocks/workspace-disk-low-mark, B).
  const showDiskBadge = diskHeld && !offline && !managedRest(managed);
  const showRunningDot = running && !offline && !showDiskBadge;
  // Last in line (board docs/mocks/queue-on-folder-and-workspace): sessions waiting for a free slot, or any queued
  // turn, with nothing here running. Any other mark says more, and a running workspace is not stuck.
  const showWaiting = (waiting > 0 || queued > 0) && !running && !offline && !showDiskBadge && !managedRest(managed);
  const waitingTitle = waiting > 0 ? waitingMarkHint(waiting, runnerLabel, t) : t('settings.runnerUpdatingQueued');
  const [dropHover, setDropHover] = useState(() => hoveredWorkspaceDrop() === workspace.id);
  const sessionDropRef = useRef(onSessionDrop);
  sessionDropRef.current = onSessionDrop;
  const canDropSession = !!onSessionDrop;
  useEffect(() => {
    if (!canDropSession) {
      setDropHover(false);
      return;
    }
    setDropHover(hoveredWorkspaceDrop() === workspace.id);
    const unsubHover = subscribeWorkspaceDropHover((id) => setDropHover(id === workspace.id));
    const unsubDrop = registerWorkspaceDropHandler(workspace.id, (session) => sessionDropRef.current?.(session));
    return () => {
      unsubHover();
      unsubDrop();
    };
  }, [canDropSession, workspace.id]);
  const row = (
    <div
      data-workspace-drop-id={canDropSession ? workspace.id : undefined}
      className={`tp-item ${active ? 'active' : ''}${menuOpen ? ' menu-open' : ''}${dropHover ? ' drop-target' : ''}`}
      onClick={() => onOpen(workspace)}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen(true);
      }}
    >
      <span
        className="tp-ico tp-workspace-icon"
        role={offline ? 'img' : undefined}
        aria-label={offline ? offlineTitle : undefined}
      >
        {cloud ? <CloudOutlined aria-hidden="true" data-machine="cloud" /> : <SidebarNavIcon name="files" />}
        {showDiskBadge && <LowDiskMark className="tp-workspace-icon-disk" />}
        {managedRest(managed) && !showRunningDot && (
          <ManagedRunnerMark row={managed!} className="tp-workspace-icon-managed" />
        )}
        {offline && (
          <Tooltip content={offlineTitle}>
            <span className="tp-workspace-icon-offline" aria-hidden="true">
              <SidebarNavIcon name="offline" />
            </span>
          </Tooltip>
        )}
        {showWaiting && (
          <Tooltip content={waitingTitle} delay={TEXT_TOOLTIP_DELAY_MS}>
            <span className="tp-workspace-icon-waiting" role="img" aria-label={waitingTitle}>
              <ClockCircleOutlined aria-hidden="true" />
            </span>
          </Tooltip>
        )}
        {showRunningDot && (
          <Tooltip content={t('common.running')} delay={TEXT_TOOLTIP_DELAY_MS}>
            <span
              className="tp-workspace-icon-running"
              role="img"
              aria-label={t('common.workspaceHasRunningSession')}
            />
          </Tooltip>
        )}
      </span>
      {label}
      {needsYou === 0 && shortcut}
      <WorkspaceStateMark
        offline={offline}
        managed={managed}
        running={running}
        needsYou={needsYou}
        runnerLabel={runnerLabel}
      />
      <span className="tp-workspace-actions" onClick={(e) => e.stopPropagation()}>
        <Menu
          side="bottom"
          align="end"
          items={menu}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          tooltip={t('common.actions')}
          trigger={
            <button type="button" className="tp-workspace-more" aria-label={t('common.itemActions', { name: workspace.name })}>
              <MoreOutlined />
            </button>
          }
        />
      </span>
    </div>
  );
  return machinesTip ? <Tooltip content={machinesTip} side="right">{row}</Tooltip> : row;
}

/** A Workspace row dragged directly with a pointer, or by its grip with touch or the keyboard
 *  (matching Settings' Machines rows in SettingsLayout). Swallows the trailing click after a drag
 *  so dropping a workspace does not switch to it. */
function SortableWorkspaceRow({
  workspace,
  disabled,
  children,
}: {
  workspace: Workspace;
  disabled: boolean;
  children: ReactNode;
}) {
  const { t } = useLocale();
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: workspace.id, disabled });
  const node = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!isDragging) return;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const remove = () => {
      clearTimeout(giveUp);
      window.removeEventListener('click', swallow, true);
    };
    const swallow = (event: MouseEvent) => {
      remove();
      if (node.current?.contains(event.target as Node)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('click', swallow, true);
    return () => {
      giveUp = setTimeout(remove, 1000);
    };
  }, [isDragging]);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // A finger on the row scrolls the drawer; only the grip drags by touch.
    if (event.pointerType === 'touch' && !(event.target as Element).closest('.tp-workspace-handle')) return;
    // Clicking the row's ⋯ menu button opens the menu instead of dragging.
    if ((event.target as Element).closest('.tp-workspace-actions')) return;
    listeners?.onPointerDown?.(event);
  };
  return (
    <div
      ref={(element) => {
        node.current = element;
        setNodeRef(element);
      }}
      className={`tp-workspace-sortable${isDragging ? ' dragging' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onPointerDown={onPointerDown}
    >
      {children}
      <Tooltip content={t('common.dragToReorder')} disabled={isDragging}>
        <button
          ref={setActivatorNodeRef}
          type="button"
          className="tp-workspace-handle"
          aria-label={t('common.reorderItem', { name: workspace.name })}
          disabled={disabled}
          {...attributes}
          onKeyDown={(event) => listeners?.onKeyDown?.(event)}
        >
          <HolderOutlined />
        </button>
      </Tooltip>
    </div>
  );
}

export function WorkspacesHead({
  count,
  open,
  onToggle,
  onNewWorkspace,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
  onNewWorkspace?: () => void;
}) {
  const { t } = useLocale();
  const addButton =
    onNewWorkspace ? (
      <Tooltip content={t('settings.newWorkspace')} side="bottom" align="end">
        <button
          type="button"
          className="tp-group-add"
          aria-label={t('settings.newWorkspace')}
          onClick={(event) => {
            event.stopPropagation();
            onNewWorkspace();
          }}
        >
          <PlusOutlined aria-hidden="true" />
        </button>
      </Tooltip>
    ) : null;
  return (
    <div className="tp-group-head" onClick={onToggle}>
      <span className="tp-group-name">{t('common.navWorkspaces')}</span>
      {/* None yet: the head stands over machines to set up, which count nothing. */}
      {count > 0 && <span className="tp-count">{count}</span>}
      <CaretDownOutlined className={`tp-caret ${open ? '' : 'collapsed'}`} />
      {addButton}
    </div>
  );
}
