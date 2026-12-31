import { STRIPS_KEEP_MS } from './useStripsHeld';
import { infiniteQueryOptions, queryOptions, type QueryClient } from '@tanstack/react-query';
import type {
  EventSearchResponse,
  LinkPreviewRef,
  LinkPreviewsResponse,
  ProjectIntegrationLogPage,
  ProjectIntegrationView,
  ProjectManualReady,
  ProjectPromotionView,
  SessionCreatedTasks,
  SessionSearchResponse,
  TaskRunReason,
  TranslationLanguage,
  UiLanguagePreference,
  WatchView,
} from '@orbit/shared';
import {
  ApiError,
  api,
  fetchAvatarDataUrl,
  getSession,
  getSessionDiff,
  getSessionRequest,
  getWorktreeFile,
  listShareLinks,
  listAccessTokens,
  type SessionFolder,
  type SessionListItem,
  type WorkspacePermissionRuleInfo,
} from '../api';
import {
  sessionLifecycleStateOf,
  type SessionLifecycleView,
} from './sessionState';
import type { SessionTagRef } from './sessionGrouping';
import type { ConfiguredProvider } from './workspaceDefaults';
import type { ProviderModelRow } from './providerAdmin';
import type { ProjectDependencyGraphResponse } from './projectDependencyGraph';
import type { SidebarProject } from './projectAttention';
import type { AccountSecret, OwnerRequest, OwnerRequestListFilter } from './ownerRequests';
import type { SettingChangedBy, SettingChangedByGuide } from './settingsChange';
import type { ProjectFilter } from '../components/ProjectsToolbar';
import type { CoordinatorStatus } from '../components/ProjectCoordinatorCard';
import type { PendingDecisionQueue } from '../components/DecisionRail';
import type { OwnerConfirmationView } from '../components/OwnerConfirmationCard';
import type { PendingCriteriaDecisionQueue } from '../components/CriteriaDecisionCard';
import type { ProjectOpenItemsView } from '../components/CoordinatorQuestionCard';
import type { ProjectBlocker } from '../components/ProjectBlockers';
import type { ProjectCrossingRow, TaskAttribution } from './attribution';
import type { TaskMoveBatch } from './crossingBatches';
import type { EvidenceFileCitation, EvidenceFilePage } from './evidenceFiles';
import type {
  WikiArticleDirectory,
  WikiArticleIndex,
  WikiArticleView,
  WikiChangesetView,
  WikiDocChanges,
  WikiDocView,
  WikiDocsDirectory,
  WikiDocsIndex,
  WikiPlanState,
  WikiPlanVersion,
  WikiPlanVersionSummary,
  WikiJobsRead,
  WikiDocSearch,
  WikiSearchRow,
  WikiSpaceHealth,
  WikiSpaceWorkspaces,
  WikiSystemModelRead,
  WikiTrash,
} from '@orbit/shared';
import type {
  WikiChangeset,
  WikiEntry,
  WikiEntryDetail,
  WikiEntryKind,
  WikiSpaceRow,
  WikiSpaceWithUsage,
  WikiTimeline,
  WikiTopicView,
} from './wiki';
import { isWikiDisabled } from './wiki';
import { getWikiChatDraft, getWikiChatDrafts, getWikiChats, getWikiDocVersions } from './wikiChat';
import {
  activeTasksPath,
  labelSummaryPath,
  taskCountsPath,
  type ActiveTasks,
  type LabelSummary,
  type TaskCounts,
} from './taskPages';
import { integrationInFlight, pollWhileInFlight, streamPoll, streamStaleTime } from './listBudget';
import { currentAccount } from './accounts';
import { teamKey, type ListScope } from './listScope';
import type { Visibility } from './teamAccount';
import { readOpenList, type OpenListAnswer } from './openListDelta';
import { shareListingData, type SessionListingPage } from './sessionListingData';
import type { SessionReach, SessionReachDeclaration, TaskReachDeclaration } from './sessionReach';

export type { ConfiguredProvider };

/**
 * Single source of truth for the app's shared React Query *reads*: every query's key
 * and its fetch are defined together, here, so two call sites can never drift into
 * different keys (or URLs) for the same data. That drift is exactly what produces a
 * silent cache miss — and a deep-link reload that the BootGate splash pre-warmed flash
 * a loader anyway, because the page asked for a key the splash never filled.
 *
 * Rule of thumb: a query whose key carries parameters (a runner id, a view), or that
 * the splash must pre-warm to match a page, lives here and is referenced from BOTH
 * sides. Call sites layer their own behaviour on top by spreading the options:
 *
 *   useQuery({ ...sessionsQuery({ runnerId, view }), refetchInterval: 4000 })
 *   useQuery({ ...sessionsQuery({ runnerId, view }), enabled: gated })
 *
 * Mutations that touch a cached list should reference `.queryKey` from the same factory
 * (e.g. `sessionsQuery({ runnerId, view }).queryKey`) rather than re-typing the array,
 * so an optimistic update can't drift from the query it's patching.
 */

export const runnersQuery = () =>
  queryOptions({ queryKey: ['runners'], queryFn: () => api<any[]>('/runners') });

/** The runner release published by this Orbit instance. Deployments without the download
 *  manifest simply contribute no version; the runners' own reports still establish the latest. */
export const publishedRunnerVersionQuery = () =>
  queryOptions({
    queryKey: ['runner-published-version'] as const,
    queryFn: async (): Promise<string | null> => {
      try {
        const response = await fetch('/dl/version.json');
        if (!response.ok) return null;
        const body = (await response.json()) as { version?: unknown };
        return typeof body.version === 'string' ? body.version : null;
      } catch {
        return null;
      }
    },
    staleTime: 5 * 60_000,
  });

/** Whether the deployment has zero users — gates the signed-out boot toward /setup. */
export const setupStatusQuery = () =>
  queryOptions({
    queryKey: ['setup-status'] as const,
    queryFn: () => api<{ needsSetup: boolean }>('/auth/setup-status'),
  });

export const workspacesQuery = () =>
  queryOptions({
    queryKey: ['workspaces'],
    meta: { entities: ['workspace', 'checkout'] },
    queryFn: () => api<any[]>('/workspaces'),
  });

/** What a workspace's sessions no longer ask about: the "always allow" answers that outlived
 *  the session they were given in. Read where they can be reviewed and revoked. */
export const workspacePermissionRulesQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: ['workspace-permission-rules', workspaceId] as const,
    meta: { entities: ['workspace'] },
    queryFn: () =>
      api<WorkspacePermissionRuleInfo[]>(`/workspaces/${workspaceId}/permission-rules`),
  });

/** Control-plane–configured providers (custom slugs borrowing a built-in runtime), de-sensitized
 *  for the pickers. Merged with the built-in claude/codex in the provider/model dropdowns; any
 *  signed-in user can read it. */
export const providersQuery = () =>
  queryOptions({
    queryKey: ['providers'] as const,
    meta: { entities: ['provider'] },
    queryFn: () => api<ConfiguredProvider[]>('/providers'),
  });

/** What each vendor preset offers as the server has it *now*, by slug: the shipped catalogue with
 *  the latest third-party refresh (models.dev) folded in, and the default those models resolve to.
 *  Only the connect form needs it — a saved provider's row already comes back resolved. Nested
 *  under ['providers'] so the control plane's provider events invalidate it along with everything
 *  else that catalogue feeds. */
export interface PresetCatalogEntry {
  models: ProviderModelRow[];
  defaultModel: string;
}

export const presetModelsQuery = () =>
  queryOptions({
    queryKey: ['providers', 'presets'] as const,
    meta: { entities: ['provider'] },
    queryFn: () => api<Record<string, PresetCatalogEntry>>('/providers/presets'),
    staleTime: 5 * 60_000,
  });

/** Per-account UI preferences (theme + new-workspace defaults). Mirrors the apiserver's
 *  UpdatePreferencesDto; every key is optional and falls back to an app default. */
export interface UserPreferences {
  theme?: 'system' | 'light' | 'dark';
  /** Settings › Appearance (`uiLanguage`, docs/design/language-switching.md): UI and human-facing
   *  server copy language, completely independent of Session Translation. Absent = 'system'. */
  uiLanguage?: UiLanguagePreference;
  defaultModel?: string;
  defaultPermissionMode?: string;
  /** Account-wide default reasoning effort for a new session (last-picked-wins). '' = model
   *  default. Synced so the value carries to the iOS/macOS clients (replaces localStorage). */
  defaultEffort?: string;
  /** Whether a session settling — finished on its own, or failed for good — pushes an alert to
   *  this account's registered devices. Absent means on; only opting out is ever written. */
  notifySessionFinished?: boolean;
  /** Whether an agent may push a line of its own (the `notify` tool / `orbit notify`) to this
   *  account's devices. Absent means on; only opting out is ever written. */
  notifyAgentMessage?: boolean;
  /** Whether this account's sessions may orchestrate other sessions — one switch for every
   *  workspace, enforced by the server on each claim, spawn and call. Absent means on; only
   *  opting out is ever written. */
  enableOrchestration?: boolean;
  /** Whether agents may create and wake Orbit Cloud sandboxes for this account (Settings › Sandboxes,
   *  docs/sandbox-design.md §3). Absent means on; turning it off stops every running sandbox. */
  sandboxesEnabled?: boolean;
  /** Whether agents may expose preview URLs for this account's running Linux sandboxes
   *  (Settings › Sandboxes, docs/cloud-services-design.md §6). Absent means on. */
  previewsEnabled?: boolean;
  /** Whether agents may deploy and manage hosted services for this account
   *  (Settings › Services, docs/cloud-services-design.md §6). Absent means on. */
  servicesEnabled?: boolean;
  /** How many tasks a session creates before each create is carded; absent = 8, 0 = every one. */
  cardFreeTaskCreates?: number | null;
  /** Smart model selection for the whole account — the Suggested tiers and the Agent switch that
   *  routes task runs onto them. Absent means OFF; only turning it on has to be written. */
  modelRouting?: boolean;
  /** Optimize For, one for every Agent: how SubAgents and smart-selected task runs rank providers (board
   *  docs/mocks/routing-mode-account). Absent means Balance. */
  optimizeFor?: 'cost' | 'balance' | 'intelligence';
  /** Whether Claude sessions offer the next message you would probably type once a turn ends
   *  (lib/promptSuggestion). Each one is a request on the session's account, read when its engine
   *  starts. Absent means on; only opting out is ever written. */
  promptSuggestions?: boolean;
  /** Whether the session list shows the server's rolling recap (Session.recapText) instead of the
   *  raw last reply. Read by every client's list row; absent means on, so only opting out is ever
   *  written. */
  recaps?: boolean;
  /** Settings › Translation (@orbit/shared translation.ts): absent means OFF. */
  translationEnabled?: boolean;
  /** Absent = DEFAULT_TRANSLATION_LANGUAGE. */
  translationLanguage?: TranslationLanguage;
  /** "Agents work in". Absent = DEFAULT_AGENT_LANGUAGE (English). */
  translationAgentLanguage?: TranslationLanguage;
  /** Settings › General › Prompt optimizer (@orbit/shared prompt-optimizer.ts): the composer's
   *  ✦ Optimize button. Absent means OFF; only turning it on has to be written. */
  promptOptimizer?: boolean;
  /** Settings › General › Updates (@orbit/shared beta-updates.ts): absent means OFF; only `true` turns it on. */
  acceptBetaUpdates?: boolean;
  /** "Show both languages": absent means OFF. */
  translationBilingual?: boolean;
  /** The provider slugs no SubAgent of this account is routed onto (docs/subagent-design.md §7). Absent: none. */
  subagentBlockedProviders?: string[];
  /** Whether a task pinned to an account that can't run now may run elsewhere (docs/routing-account-health-design.md
   *  §7.5). Absent means OFF: the pinned task holds. */
  relaxBlockedPins?: boolean;
}

/** How an account signs in (docs/google-sign-in-design.md §6): a password, and the Google account linked. */
export interface SignInMethods {
  password: boolean;
  google: { email: string } | null;
}

export interface Me {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  preferences?: UserPreferences;
  role?: 'MEMBER' | 'ADMIN';
  /** When the account's profile photo was set — the version it is fetched by. Null without one. */
  avatarUpdatedAt?: string | null;
  /** Absent from a server that predates Google sign-in, where an account has a password and nothing else. */
  signInMethods?: SignInMethods;
  /** The server holds a DeepSeek key and can translate (Settings › Translation). Absent from a
   *  server that predates translation, which reads as unable. */
  translationAvailable?: boolean;
  /** While a failing translator is skipped, the ISO-8601 instant it is tried again (MeTranslation,
   *  docs/ux/translation-failure-policy.html frame 6). Null or absent: translation is in use. */
  translationUnavailableUntil?: string | null;
  /** The server holds a DeepSeek key and can optimize a draft (Settings › General › Prompt optimizer).
   *  Absent from a server that predates it, which reads as unable. */
  promptOptimizerAvailable?: boolean;
  /** The server has Orbit Cloud sandboxes (its own switch), so Settings has a Sandboxes page. Absent from a server
   *  that predates the page, which reads as none. */
  sandboxesAvailable?: boolean;
  /** The server has sandbox preview URLs enabled (`ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED`). */
  previewsAvailable?: boolean;
  /** The server has hosted services enabled (`ORBIT_MANAGED_RUNNER_SERVICES_ENABLED`). */
  servicesAvailable?: boolean;
  /** The server has Orbit models enabled (`ORBIT_MODELS_ENABLED`). Absent while off. */
  orbitModelsAvailable?: boolean;
  /** The server has billing on (`ORBIT_BILLING_ENABLED`), so Settings has a Billing page. Absent where it is off. */
  billingAvailable?: boolean;
  /** Each setting last changed from a conversation's card, by preference key (docs/settings-from-conversation-design.md
   *  §5.3). Absent from a server that predates it. */
  changedBy?: Record<string, SettingChangedBy>;
  /** Each setting last changed from one of the guide's cards, by preference key. Absent from a server that predates it. */
  changedByGuide?: Record<string, SettingChangedByGuide>;
}

/** The signed-in user — backs the account page and the nav footer's avatar + name. */
export const meQuery = () =>
  queryOptions({
    queryKey: ['user', 'me'] as const,
    queryFn: () => api<Me>('/users/me'),
  });

/** What `GET /attachments/usage` answers: what the account keeps, where most of it is, and each week's arrivals. */
export interface StorageUsage {
  totalBytes: number;
  fileCount: number;
  projects: { projectId: string; title: string; bytes: number; fileCount: number }[];
  tasks: { taskId: string; title: string; bytes: number; fileCount: number }[];
  /** Oldest first, ending with this week; `weekStart` is that week's Monday, YYYY-MM-DD. */
  weeks: { weekStart: string; bytes: number }[];
}

export const storageUsageQuery = () =>
  queryOptions({
    queryKey: ['attachments', 'usage'] as const,
    queryFn: () => api<StorageUsage>('/attachments/usage'),
  });

/** Which of the Storage page's rows a file list is opened from: a project's or a task's id, or a week's Monday. */
export type StorageScope = { kind: 'projects' | 'tasks' | 'weeks'; id: string };

/** One content in that list, counted once however many places keep it, as the Storage page counts it. */
export interface StoredFile {
  /** The row it is shown by, which Download and Pin act on. */
  id: string;
  fileName: string | null;
  label: string | null;
  mimeType: string;
  sizeBytes: number;
  /** When the scope first kept it. */
  createdAt: string;
  taskId: string | null;
  taskTitle: string | null;
  sessionId: string | null;
  sessionTitle: string | null;
  /** `upload`: an agent's file_upload; `task-input`: attached to a task; `conversation`: sent in a session. */
  source: 'upload' | 'task-input' | 'conversation';
  /** Set when nothing keeps it any more: a week lists what arrived then, deleted or not. */
  expiredAt: string | null;
  /** What keeps it from being deleted, or null when it can be. */
  heldBy: 'EVIDENCE' | 'CONVERSATION' | null;
  /** How many other places keep the same bytes. */
  alsoIn: number;
}

export interface StoredFilesPage {
  /** The project's or task's title; a week's Monday, YYYY-MM-DD. */
  title: string;
  totalBytes: number;
  fileCount: number;
  files: StoredFile[];
  nextCursor: string | null;
}

export type StoredFilesOrder = 'size' | 'newest';

export const storedFilesKey = (scope: StorageScope) => ['attachments', 'usage', scope.kind, scope.id] as const;

export const storedFilesQuery = (scope: StorageScope, order: StoredFilesOrder) =>
  infiniteQueryOptions({
    queryKey: [...storedFilesKey(scope), order] as const,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api<StoredFilesPage>(
        `/attachments/usage/${scope.kind}/${encodeURIComponent(scope.id)}/files?order=${order}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    getNextPageParam: (page) => page.nextCursor,
  });

/** The account's profile photo as a data URL, by the version `me` names — a new photo is a new
 *  key, and nothing is fetched while there is none. */
export const avatarQuery = (version: string | null | undefined) =>
  queryOptions({
    queryKey: ['user', 'me', 'avatar', version ?? null] as const,
    queryFn: fetchAvatarDataUrl,
    enabled: !!version,
    staleTime: Infinity,
  });

/**
 * Session list, optionally scoped to a runner, a workspace, a tag, a lifecycle view and a page
 * size. The key mirrors the query string one-to-one — `['sessions', runnerId, workspaceId, view,
 * tagId, limit]` — so every scope is its own cache entry while the broad `['sessions']` prefix
 * still invalidates them all.
 */
/** All is Open and Completed together (`view=all`): the list's widest slice short of Trash. */
export type SessionListView = SessionLifecycleView | 'all';

/**
 * Rows in one page of the console's session column. The list asks for a single page on open
 * and widens the window as it's scrolled, so a machine with thousands of sessions doesn't pay
 * for all of them (nor re-pay on every list refresh) to paint the first screen. BootGate
 * pre-warms this same first page, so keep the two in step by importing the constant.
 */
export const SESSION_PAGE_SIZE = 40;

const LEGACY_SESSION_VIEW: Record<SessionLifecycleView, 'active' | 'archived' | 'deleted'> = {
  open: 'active',
  completed: 'archived',
  trash: 'deleted',
};

async function fetchSessions(
  runnerId: string | null,
  workspaceId: string | null,
  view: SessionListView | null,
  tagId: string | null,
  limit: number | null,
  scope: ListScope,
): Promise<SessionListItem[]> {
  const path = (requestedView: string | null, since?: string): string => {
    const qs = new URLSearchParams();
    if (runnerId) qs.set('runnerId', runnerId);
    if (workspaceId) qs.set('workspaceId', workspaceId);
    if (requestedView) qs.set('view', requestedView);
    if (tagId) qs.set('tagId', tagId);
    if (limit) qs.set('limit', String(limit));
    if (scope === 'team') qs.set('scope', scope);
    if (since !== undefined) qs.set('since', since);
    const suffix = qs.toString();
    return `/sessions${suffix ? `?${suffix}` : ''}`;
  };
  // A whole Open list is read as a delta against the copy this scope last read (lib/openListDelta).
  // A page is not: the delta read answers the whole scope and has no page size.
  if (view === 'open' && !limit) {
    return readOpenList(JSON.stringify([currentAccount()?.id ?? null, runnerId, workspaceId, tagId, ...teamKey(scope)]), (since) =>
      api<OpenListAnswer<SessionListItem>>(path(view, since)));
  }
  const rows = await api<SessionListItem[]>(path(view));
  // All mixes lifecycles, so no row can say the server misread it: it is read as it comes.
  if (!view || view === 'open' || view === 'all') return rows;
  const expected = view === 'completed' ? 'COMPLETED' : 'TRASH';
  // Older APIs silently interpret unknown view values as Open rather than returning 4xx.
  // A non-empty correctly scoped response proves canonical support; otherwise retry the
  // legacy alias. New APIs accept both aliases, so an actually empty list stays correct.
  if (rows.length > 0 && rows.every((row) => sessionLifecycleStateOf(row) === expected)) {
    return rows;
  }
  return api<SessionListItem[]>(path(LEGACY_SESSION_VIEW[view]));
}

export const sessionsQuery = (
  opts: {
    runnerId?: string | null;
    workspaceId?: string | null;
    view?: SessionListView | null;
    tagId?: string | null;
    limit?: number | null;
    scope?: ListScope;
  } = {},
) => {
  const runnerId = opts.runnerId ?? null;
  const workspaceId = opts.workspaceId ?? null;
  // No view is the Open list, the server's default, read as the Open list always is: so this reader never sends a
  // bare `GET /sessions`, which no client should poll (task 350wwd0BfOJPegSAOYpPY).
  const view = opts.view ?? 'open';
  const tagId = opts.tagId ?? null;
  const limit = opts.limit ?? null;
  const scope = opts.scope ?? 'mine';
  return queryOptions({
    queryKey: ['sessions', runnerId, workspaceId, view, tagId, limit, ...teamKey(scope)] as const,
    // A session's event reads this list again only when the session is in its workspace or in it (lib/sessionReach).
    meta: {
      entities: ['session', 'workspace', 'tag', 'folder', 'project'],
      sessionReach: { workspace: workspaceId } satisfies SessionReach,
    },
    queryFn: () => fetchSessions(runnerId, workspaceId, view, tagId, limit, scope),
    // The stream marks a list stale the moment an event touches it, so while it is live what was
    // just read is still good to show: the console mounting on the list the splash read moments ago
    // (BootGate) reads it once, not twice (docs/list-freshness-design.md W5).
    staleTime: streamStaleTime,
  });
};

/**
 * One workspace's session list as top-level entries, a page at a time (`GET /sessions/listing`,
 * docs/session-list-scale-design.md §3.2): the read of a list that shows folders or projects, or of a folder's
 * page (`folderId`), which used to be the whole Open list so the client could group it. Each page is
 * `SESSION_PAGE_SIZE` entries; `next` is the following page's `after`.
 *
 * Under `['sessions']`, so every write's refresh reads it, and keyed like sessionsQuery — `['sessions',
 * runnerId, workspaceId, view, 'listing', folderId]` — so an Open listing is an Open list to the stream
 * (useControlPlane isOpenList): read on a `sessions.list_changed` hint naming its workspace, or by the list
 * budget's safety read. Each page is a plain GET carrying the Open list's version ETag, so a read of pages
 * that did not move is answered 304. BootGate warms this same key, so a page load reads it once.
 *
 * An answer with `restarted: true` replaces every page read before it (latestListingPages): it is applied
 * where React Query writes the cache, so a next page, a refetch and an optimistic write all keep to it. What
 * a read did not change keeps its object, wherever it now sits (shareListingData).
 */
export const sessionListingQuery = (opts: {
  runnerId?: string | null;
  workspaceId: string | null;
  view: 'open' | 'completed' | 'all';
  folderId?: string | null;
  scope?: ListScope;
}) => {
  const runnerId = opts.runnerId ?? null;
  const workspaceId = opts.workspaceId ?? null;
  const folderId = opts.folderId ?? null;
  const scope = opts.scope ?? 'mine';
  return infiniteQueryOptions({
    queryKey: ['sessions', runnerId, workspaceId, opts.view, 'listing', folderId, ...teamKey(scope)] as readonly unknown[],
    meta: {
      entities: ['session', 'workspace', 'tag', 'folder', 'project'],
      sessionReach: { workspace: workspaceId } satisfies SessionReach,
    },
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams({ workspaceId: workspaceId ?? '', view: opts.view });
      if (folderId) qs.set('folderId', folderId);
      if (scope === 'team') qs.set('scope', scope);
      qs.set('limit', String(SESSION_PAGE_SIZE));
      if (pageParam) qs.set('after', pageParam);
      return api<SessionListingPage>(`/sessions/listing?${qs}`);
    },
    getNextPageParam: (page) => page.next,
    structuralSharing: shareListingData,
    staleTime: streamStaleTime,
  });
};

/** A single project's members across workspaces. Kept outside ['sessions'] so unrelated
 *  session events cannot re-read every project's full member list. */
export const PROJECT_SESSION_REFRESH_MS = 60_000;

/**
 * At most this many project reads are out at once, per tab. A workspace list reads every project it
 * shows (useSessionProjectData), and the reads fall due together: forty-odd at once on a large
 * account, on a page load, when the stream reopens, and on each step of the outage backoff while it
 * is down (which is also what meets a restarting server). Each read is cheap. Forty at once are a
 * queue on the server's connection pool that every other request then waits in: when one tab was
 * reloaded on 2026-10-25 at 01:01Z, 52 of the 59 project reads it made that minute took 0.5 s or more.
 */
const PROJECT_READS_AT_ONCE = 4;
let projectReadsOut = 0;
const projectReadsWaiting: Array<() => void> = [];
/**
 * `priority` is for the reads the person is waiting on — a project page's own session lists
 * (`projectSessionsQuery` with `priority: true`, at most two per page). They do not join the queue:
 * the queue can hold every project the workspace list shows — forty-odd on a large account — and a
 * project opened while it drains would otherwise ask for its own rows only after all of them, a
 * wait of seconds (up to a minute while the stream is down and the reads fall due every 4 s). Two
 * extra reads beside the four are not the queue this exists to prevent; being behind forty is.
 */
async function projectRead<T>(read: () => Promise<T>, priority = false): Promise<T> {
  if (priority) return read();
  // A finished read hands its place straight to the next one waiting, so the count never dips
  // between them and lets a newcomer in ahead of the queue.
  if (projectReadsOut < PROJECT_READS_AT_ONCE) projectReadsOut += 1;
  else await new Promise<void>((start) => projectReadsWaiting.push(start));
  try {
    return await read();
  } finally {
    const next = projectReadsWaiting.shift();
    if (next) next();
    else projectReadsOut -= 1;
  }
}

/**
 * A project's members across workspaces.
 *
 * `includeLanding` asks the server for the project's LANDING sessions beside the conversations
 * (contract §2.9 LS6; `GET /sessions?projectId=&includeLanding=1`). Only the project's sessions page
 * asks: the flat list, its counts and its search never see a landing, and no other read should pay
 * for one.
 */
export const projectSessionsQuery = (opts: {
  projectId: string;
  view: SessionListView;
  includeLanding?: boolean;
  /** The project page (or its Landings window) is waiting on this read — see projectRead. */
  priority?: boolean;
  /** In a team, `team` for a shared project's: its sessions are everybody's, not only the reader's own. */
  scope?: ListScope;
}) =>
  queryOptions({
    queryKey: ['project-sessions', opts.projectId, opts.view, opts.includeLanding === true, ...teamKey(opts.scope ?? 'mine')] as const,
    meta: { entities: ['session', 'workspace', 'tag', 'folder', 'project'] },
    queryFn: () => {
      const qs = new URLSearchParams({ projectId: opts.projectId, view: opts.view });
      if (opts.includeLanding) qs.set('includeLanding', '1');
      if (opts.scope === 'team') qs.set('scope', opts.scope);
      return projectRead(() => api<SessionListItem[]>(`/sessions?${qs}`), opts.priority === true);
    },
    staleTime: 15_000,
  });

/** One project's answer in `GET /sessions/project-placement`: what a workspace list places its row with. */
export interface ProjectPlacement {
  projectId: string;
  /** Open or Completed, wherever it runs; null for a project with none (or one in Trash). */
  coordinator: SessionListItem | null;
  /** The project's sessions in the list's view that are waiting on the owner, in any workspace. */
  waiting: SessionListItem[];
  /** How many sessions the project has in the list's view, in any workspace, its coordinator counted. */
  sessionCount: number;
}

/**
 * Where a workspace list's project rows go, for every project it shows, in one read
 * (useSessionProjectData). It used to be one or two `projectSessionsQuery` reads a project, which the
 * server builds every time: some sixty requests for thirty projects on a page load (2026-11-21). The
 * key holds the projects sorted, so the same list reads the same query whatever order it shows them in.
 *
 * Its stream reads are its own (useControlPlane schedulePlacement): an event about a session of one of
 * its projects, or about one of the projects, reads it once a coalescing window. The answer carries an
 * ETag, so the safety read is answered 304 when nothing moved.
 */
export const projectPlacementQuery = (opts: { view: 'open' | 'completed' | 'all'; projectIds: readonly string[] }) => {
  const ids = [...new Set(opts.projectIds)].sort().join(',');
  return queryOptions({
    queryKey: ['project-placement', opts.view, ids] as const,
    meta: { entities: ['session', 'workspace', 'project'] },
    queryFn: async () => (await api<{ projects: ProjectPlacement[] }>(
      `/sessions/project-placement?${new URLSearchParams({ view: opts.view, projectIds: ids })}`,
    )).projects,
    staleTime: streamStaleTime,
  });
};

/** One workspace's Open-session tallies, as returned by `GET /sessions/counts`. */
export interface WorkspaceSessionCounts {
  workspaceId: string;
  /** Sessions with work admitted or queued (RUNNING or PENDING); used for the fast poll cadence. */
  active: number;
  /** Sessions that use the Session list's blue spinner (queued sessions deliberately excluded).
   *  Optional only for rolling compatibility with a control plane from before this field existed. */
  running?: number;
  /** Sessions with a background job in flight (a `bg_run` that will end; a `service` never counts).
   *  The rail's quieter activity mark — work a workspace can be doing with nobody generating in it.
   *  Optional for the same rolling-compatibility reason as `running`. */
  jobs?: number;
  /** Sessions whose background jobs have all gone quiet: still executing, so still a row that spins. */
  stalledJobs?: number;
  /** Sessions blocked on an approval — the nav sidebar's per-workspace attention badge. A session
   *  counted here is in neither `running` nor `jobs`. */
  needsYou: number;
  /** Queued sessions Keep Free holds for low disk (queuedReason disk_below_floor): the folder's amber
   *  badge. Optional for a control plane from before this field. */
  diskHeld?: number;
  /** Queued sessions a full runner holds (queuedReason runner_at_capacity): the row's waiting clock and, of `queued`,
   *  the ones the list header's chip says wait for a free slot. Optional for a control plane from before this field. */
  capacityHeld?: number;
  /** Every queued turn in the workspace (any reason, plain Queued included): the row's clock when no capacity
   *  gate names the wait. Optional for a control plane from before this field. */
  queued?: number;
  /** Parked sessions whose sandboxes are all waiting for room (rows reading "Sandbox waiting for room"); never also in
   *  `queued`. With `queued`, the list header's chip. Optional for a control plane from before this field. */
  sandboxQueued?: number;
}

/**
 * Per-workspace Open-session tallies for the nav sidebar's badges. Its own key (not a `['sessions']`
 * scope) so the list's optimistic row edits, which patch every `['sessions']` entry, can't reach
 * these rows; the control-plane stream invalidates it alongside them.
 */
export const workspaceSessionCountsQuery = () =>
  queryOptions({
    queryKey: ['session-counts'] as const,
    // Not `session`: a session event moves a tally only when it changes what the tallies count, which the
    // stream decides from what each session last said (useControlPlane, tallyShare). `workspace` reaches it on a
    // workspace edit and on the read that aligns a reconnect.
    meta: { entities: ['workspace'] },
    queryFn: () => api<WorkspaceSessionCounts[]>('/sessions/counts'),
  });

/**
 * Cross-scope session search, backing the ⌘K palette. Keyed on the query itself so each distinct
 * search is its own cache entry — retyping a query the user just backspaced out of answers from
 * cache instead of re-hitting the server. An empty `q` is a real request, not a disabled one: the
 * server answers it with recents, which is what makes the palette a session switcher. With a
 * `folderId` the search and the recents are that folder's alone.
 */
export const sessionSearchQuery = (q: string, folderId: string | null = null) =>
  queryOptions({
    queryKey: ['session-search', q, folderId] as const,
    meta: { entities: ['session', 'workspace', 'task'] },
    queryFn: () =>
      api<SessionSearchResponse>(
        `/sessions/search?q=${encodeURIComponent(q)}&limit=20${folderId ? `&folderId=${encodeURIComponent(folderId)}` : ''}`,
      ),
    // A search result is a snapshot of a moving list; a minute of staleness is invisible inside
    // one palette session and keeps arrow-keying through results from refetching.
    staleTime: 60_000,
  });

/**
 * Find within one session, backing ⌘F. Searches the session's whole history server-side — the
 * transcript only holds the tail it has lazily loaded, and folded tool bodies aren't in the DOM
 * even when they are loaded, so the client can't answer this for itself.
 *
 * Keyed on (session, query) so backspacing through a query re-answers from cache. The 200 cap is
 * the server's own maximum; `total` still reports every match, so a capped list can say so.
 */
export const sessionEventSearchQuery = (sessionId: string, q: string) =>
  queryOptions({
    queryKey: ['session-event-search', sessionId, q] as const,
    meta: { entities: ['session'] },
    queryFn: () =>
      api<EventSearchResponse>(
        `/sessions/${sessionId}/events/search?q=${encodeURIComponent(q)}&limit=200`,
      ),
    staleTime: 60_000,
  });

/**
 * The signed-in user's session-tag library, ordered system-first by the server — the source for
 * the list's tag filter and its "Group by Tag" section headings. Rarely changes and cheap, so the
 * console holds it for filtering, grouping, and the session tag picker.
 */
export const sessionTagsQuery = () =>
  queryOptions({
    queryKey: ['session-tags'] as const,
    meta: { entities: ['tag'] },
    queryFn: () => api<SessionTagRef[]>('/session-tags'),
    staleTime: 5 * 60_000,
  });

/**
 * Every session folder the owner has, in every workspace (docs/session-folders-move-design.md §3):
 * a workspace's list is the ones whose `workspaceId` is its id. Changes arrive as `folder.changed`
 * (useControlPlane) and from this tab's own create/rename/delete, so nothing polls it.
 */
export const sessionFoldersQuery = () =>
  queryOptions({
    queryKey: ['session-folders'] as const,
    meta: { entities: ['folder'] },
    queryFn: () => api<SessionFolder[]>('/session-folders'),
    staleTime: 5 * 60_000,
  });

/**
 * One session's detail — resolves the runner/workspace behind a `/sessions/:id` deep link.
 * Shares its key with the row in the list query so the two dedupe. Disabled when there
 * is no id; call sites tighten `enabled` further as needed.
 *
 * One read serves the page: the session page (WorkspaceView) owns its poll, and every other part
 * that draws the detail — the splash, the side panel, the console, the settings drawer — reads the
 * same entry with no interval of its own. The stream marks it stale on every `session.*` event
 * about it (useControlPlane refetchSessionDetail), so while the stream is live a part mounted on
 * what was just read draws that rather than reading it again (`streamStaleTime`).
 */
export const sessionQuery = (id: string | null | undefined) =>
  queryOptions({
    queryKey: ['session', id ?? null] as const,
    meta: { entities: ['session'] },
    queryFn: () => getSession(id!),
    enabled: id != null,
    staleTime: streamStaleTime,
    gcTime: STRIPS_KEEP_MS,
  });

/**
 * One session request as it stands now (lib/sessionRequest), for the card that shows it. Under
 * `['sessions']`, so the refresh `useControlPlane` runs on every `session.*` event reaches it with no
 * entry of its own — and an outcome is always announced as one: handing it back publishes both the
 * asking and the asked session. An OPEN request is polled besides, because the deadline passing is
 * an event only once the worker has closed it, and a dropped announcement should cost latency only.
 */
export const sessionRequestQuery = (requestId: string) =>
  queryOptions({
    queryKey: ['sessions', 'request', requestId] as const,
    // The two sessions it is between are the ones whose events can move it (lib/sessionReach).
    meta: {
      entities: ['session'],
      sessionReach: ((data: unknown) => {
        const view = data as { fromSessionId?: string; toSessionId?: string } | undefined;
        return { sessions: [view?.fromSessionId ?? '', view?.toSessionId ?? ''].filter(Boolean) };
      }) satisfies SessionReachDeclaration,
    },
    queryFn: () => getSessionRequest(requestId),
    // A run's question can still move after its request closes: passed to the owner, it waits for
    // their answer (OrbitTurnCards `RunQuestionTurnCard`).
    refetchInterval: (q) => {
      const view = q.state.data;
      const moving = view?.state === 'OPEN'
        || (view?.runQuestion?.answeredBy === null && view.runQuestion.approvalStatus === 'PENDING');
      return moving ? 60_000 : false;
    },
  });

/**
 * One session's per-file diffs, for the worktree status bar's file viewer. The key nests
 * under the session's (`['session', id, 'diff']`) so invalidating `['session', id]` on a
 * turn end refreshes an open diff too. Lazy: call sites set `enabled` (e.g. only while the
 * diff drawer is open) so the patch payload is never fetched until a file is actually opened.
 */
export const sessionDiffQuery = (id: string | null | undefined) =>
  queryOptions({
    queryKey: ['session', id ?? null, 'diff'] as const,
    meta: { entities: ['session'] },
    queryFn: () => getSessionDiff(id!),
    enabled: id != null,
  });

/**
 * One changed file's current bytes from the session's worktree, for the diff drawer's preview of a
 * binary file. Nested under the session's key like its diff, so a turn end re-reads an open picture
 * the agent may have redrawn. No automatic retry: the server already waits up to 40s on the runner,
 * and the preview offers Retry. A read stays fresh for 30 s, so a picture the drawer read ahead (the
 * ‹ › neighbours) is shown without a second read; and it is dropped a minute after nothing shows it,
 * so paging through large images never holds them all.
 */
export const worktreeFileQuery = (sessionId: string, path: string) =>
  queryOptions({
    queryKey: ['session', sessionId, 'worktree-file', path] as const,
    meta: { entities: ['session'] },
    queryFn: ({ signal }) => getWorktreeFile(sessionId, path, signal),
    retry: false,
    staleTime: 30_000,
    gcTime: 60_000,
  });

/**
 * Per-label task progress for the Batches view, scoped to a list when one is open.
 *
 * One request answers for every label — the alternative is a task query per label, which is the
 * loop this endpoint exists to remove. Polled on the same cadence as an idle task list; the
 * numbers move when runs settle, not continuously.
 */
export const labelSummaryQuery = (listId?: string, projectId?: string, scope: ListScope = 'mine') =>
  queryOptions({
    // The project scope enters the key only when there is one, so every other scope keeps its key.
    queryKey: ['task-labels', listId ?? null, ...(projectId ? [{ projectId }] : []), ...teamKey(scope)] as const,
    meta: { entities: ['task'] },
    queryFn: () => api<LabelSummary>(labelSummaryPath(listId, projectId, scope)),
    staleTime: 10_000,
  });

/**
 * The active strip for the task page, scoped to a list when one is open.
 *
 * Polled faster than the list it sits above: this is the part of the page that is supposed to be
 * moving, and it is bounded, so the refresh costs a small query rather than a page of rows.
 */
export const activeTasksQuery = (listId?: string, projectId?: string, scope: ListScope = 'mine') =>
  queryOptions({
    queryKey: ['tasks', 'active', listId ?? null, ...(projectId ? [{ projectId }] : []), ...teamKey(scope)] as const,
    // Every row here is on the strip BECAUSE a session is running or queued on it, and a run
    // starting or ending writes no task row — only `session.*`. `task` alone would leave the strip
    // showing work that has already finished. A task run's events read it, no other session's (lib/sessionReach).
    meta: { entities: ['task', 'session'], sessionReach: { taskRuns: projectId ?? null } satisfies SessionReach },
    queryFn: () => api<ActiveTasks>(activeTasksPath(listId, projectId, scope)),
    // `task.*` events refresh it; this is the safety read (listBudget).
    refetchInterval: streamPoll(5_000),
  });

/**
 * The progress bar and the tab badges, keyed by the scope they describe.
 *
 * Not by the tab: the server computes these from a where-clause with no status filter and no
 * search term, so every tab sees the same numbers. Keyed this way, switching tab is a cache hit
 * and the four aggregates behind them run once per scope instead of once per tab.
 */
export const taskCountsQuery = (
  listId?: string,
  labels: string[] = [],
  creatorSessionId?: string,
  projectId?: string,
) =>
  queryOptions({
    // The session and project scopes enter the key only when there is one, so every other scope
    // keeps the key it had before those scopes existed.
    queryKey: [
      'tasks',
      'counts',
      listId ?? null,
      labels,
      ...(creatorSessionId ? [{ creatorSessionId }] : []),
      ...(projectId ? [{ projectId }] : []),
    ] as const,
    // `running` and `queued` are counted from open sessions, not from task columns: a run that
    // starts or ends moves these two numbers without writing a task row, so `task` alone would
    // leave the Running tab and the progress bar counting a run that is over. A task run's events read it, no other
    // session's (lib/sessionReach).
    meta: { entities: ['task', 'session'], sessionReach: { taskRuns: projectId ?? null } satisfies SessionReach },
    queryFn: () => api<TaskCounts>(taskCountsPath(listId, labels, creatorSessionId, projectId)),
    staleTime: 10_000,
  });

/** The tasks a created-tasks read holds: each row's own, and the one of this session's it took over. */
const createdTaskIds = (data: unknown): string[] =>
  ((data as SessionCreatedTasks | undefined)?.items ?? []).flatMap((row) => [row.id, row.replaces?.id ?? ''].filter(Boolean));

/**
 * The tasks a session's agent created, as the "Tasks created here" row above its composer draws
 * them. The session page (WorkspaceView) reads it and hands it to the strip, so one observer reads
 * it. Read on the events that can move it, and otherwise only on the list budget's safety read:
 * - a `task.changed` whose rows this session created, or that names a row it holds (`taskReach`,
 *   lib/sessionReach), or that cannot say which (a resync, a server that names no creators);
 * - this session's own `session.*` events, and those of a session running one of its rows: the rows
 *   carry `running` / `queued`, which come from the sessions carrying the tasks (`sessionReach`).
 * While a row is running or queued it is polled besides, at the safety read's minute while the
 * stream is live: a run's start is an event, but one lost on its way would leave the pill wrong.
 */
export const sessionCreatedTasksQuery = (sessionId: string) =>
  queryOptions({
    queryKey: ['tasks', 'created-by-session', sessionId] as const,
    meta: {
      entities: ['task', 'session'],
      sessionReach: ((data: unknown) => ({ session: sessionId, tasks: createdTaskIds(data) })) satisfies SessionReachDeclaration,
      taskReach: ((data: unknown) => ({ creatorSession: sessionId, tasks: createdTaskIds(data) })) satisfies TaskReachDeclaration,
    },
    queryFn: () => api<SessionCreatedTasks>(`/sessions/${sessionId}/created-tasks`),
    staleTime: streamStaleTime,
    gcTime: STRIPS_KEEP_MS,
    refetchInterval: (q) =>
      q.state.data?.items.some((row) => row.running || row.queued) ? streamPoll(15_000)(q) : false,
  });

/**
 * WHICH projects to ask for — the status filter goes on the wire, never over the loaded array.
 *
 * `?status=` has been the endpoint's own lifecycle narrowing since it was written; filtering that
 * client-side would mean fetching every project in order to hide most of them. Running and Ready
 * are task-rollup views of the one OPEN response, while terminal history remains server-scoped.
 */
export function projectsPath(filter: ProjectFilter, scope: ListScope = 'mine'): string {
  return `/projects?status=${filter}${scope === 'team' ? '&scope=team' : ''}`;
}

/** The cache entry `projectsPath(filter)` fills. The filter is PART OF THE KEY because it is part
 *  of the request: two filters are two different answers, and sharing one entry between them would
 *  show the previous filter's rows under the new filter's name. `['projects']` stays the prefix,
 *  so one invalidation after a write still refreshes every filter's entry. */
export function projectsQueryKey(filter: ProjectFilter, scope: ListScope = 'mine'): [string, ProjectFilter, 'team'?] {
  return ['projects', filter, ...teamKey(scope)];
}

/**
 * The open projects, as the sidebar's Projects group reads them — `GET /projects/sidebar`, the
 * rail's own read rather than the Projects page's Open one.
 *
 * Its own endpoint because of what the two ask: the page draws seven task lanes, integration lines
 * and the whole attention summary, while the rail draws a working dot, an amber count and an
 * order. The index answers the first by classifying every task of every project, and this query
 * runs every 15 seconds in every open tab — on 2026-09-29 that was ~5,400 calls and ~100 minutes
 * of PostgreSQL execution a day for one open browser tab. The rail's read reaches the same
 * `running` and `lastActivityAt` from the rows that can be RUNNING, at about 5% of the cost.
 *
 * Keyed UNDER `['projects']` and apart from its filters, so a project write still refreshes it
 * (one `['projects']` invalidation reaches every entry), while the page's own Open entry is no
 * longer dragged onto this cadence — it keeps its `PROJECTS_REFRESH_MS`.
 *
 * Refreshed by project changes and, debounced, when a member session moves; polled only as the
 * safety read for a missed event (listBudget).
 */
export const openProjectsQuery = () =>
  queryOptions({
    queryKey: ['projects', 'sidebar'] as const,
    meta: { entities: ['project', 'task', 'session'] },
    queryFn: () => api<SidebarProject[]>('/projects/sidebar'),
    refetchInterval: streamPoll(15_000),
    // The splash reads it to decide the Open list's shape (BootGate); the rail mounting a moment
    // later shows that read instead of making another.
    staleTime: streamStaleTime,
  });

/**
 * The owner requests in one state, newest first, at most 200. The open list is read when the server says a request
 * changed (`owner_requests.changed`, docs/realtime-control-plane-stream.md §4.9) and on the safety read; a press
 * re-reads it at once.
 */
export const ownerRequestsQuery = (filter: OwnerRequestListFilter, scope: ListScope = 'mine') =>
  filter === 'open'
    ? queryOptions({
        queryKey: ['owner-requests', filter, ...teamKey(scope)] as readonly ['owner-requests', OwnerRequestListFilter, 'team'?],
        // `ownerRequest` is named only by `owner_requests.changed`: filing, answering or expiring a request used to be
        // read off any session event, and 96% of those reads answered 304 (2026-11-21).
        meta: { entities: ['ownerRequest'] },
        queryFn: () => api<{ requests: OwnerRequest[] }>(`/owner-requests?state=${filter}${scope === 'team' ? '&scope=team' : ''}`),
        refetchInterval: streamPoll(20_000),
      })
    : queryOptions({
        queryKey: ['owner-requests', filter, ...teamKey(scope)] as readonly ['owner-requests', OwnerRequestListFilter, 'team'?],
        // The other states are the whole history (`all` was 52 kB on 2026-11-20): no event reads them; a request
        // arriving in or leaving the open list does (useControlPlane, followOpenRequests).
        meta: { entities: ['session'], sessionReach: 'none' satisfies SessionReach },
        queryFn: () => api<{ requests: OwnerRequest[] }>(`/owner-requests?state=${filter}${scope === 'team' ? '&scope=team' : ''}`),
        refetchInterval: streamPoll(20_000),
      });

/** The owner's saved account secrets, by label: what "Use saved" offers on a secret request. */
export const accountSecretsQuery = () =>
  queryOptions({
    queryKey: ['account-secrets'] as const,
    queryFn: () => api<{ secrets: AccountSecret[] }>('/account-secrets'),
  });

/** The project document also supplies title and task counts when a finished project is
 *  absent from the Open-only sidebar, and the workspace its coordinator runs in, which the Wiki opens
 *  the space of (design §12.3.4). Shares the detail page's existing cache entry. */
export const projectDetailsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId] as const,
    meta: { entities: ['project', 'task'] },
    queryFn: () =>
      api<{
        id: string;
        title: string;
        status?: string;
        tasksByStatus?: Record<string, number>;
        coordinatorWorkspaceId?: string | null;
        visibility?: Visibility;
      }>(`/projects/${encodeURIComponent(projectId)}`),
  });

/**
 * Where to read what one project waits for. In a team the server answers for the reader alone unless it is asked for
 * the team, and whoever opens a shared project is shown what it waits for, whoever answers.
 */
export async function projectOpenItemsPath(client: QueryClient, projectId: string): Promise<string> {
  const path = `/projects/${encodeURIComponent(projectId)}/open-items`;
  if (currentAccount()?.kind !== 'TEAM') return path;
  // Read again only once something said the project changed: who sees it is in the document the page already holds.
  const { visibility } = await client.fetchQuery({ ...projectDetailsQuery(projectId), staleTime: Infinity });
  return visibility === 'TEAM' ? `${path}?scope=team` : path;
}

/**
 * `GET /projects/:id/coordinator/status` — what this project's coordination IS, and what pressing
 * the button would do if it were pressed right now.
 *
 * The response type is the CARD's, imported rather than restated: the payload is frozen in
 * `docs/project-coordinator-status-contract.md` and mirrored once, in the component that reads
 * every field of it. A second declaration here would be a copy free to drift from the thing that
 * renders it, which is the drift this module exists to prevent.
 *
 * Keyed under `['project', projectId]` like the panorama below, so the invalidation a project
 * write already fires refreshes it too. Polled, because everything on it moves without this tab
 * doing anything — the coordinator answers, a turn ends, a workspace is disabled — and faster than
 * the panorama's 30s: this one carries a live conversation's state, and a stale reading of it is
 * what puts a reader in front of a button that no longer does what it says.
 */
export const projectCoordinatorStatusQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'coordinator', 'status'] as const,
    meta: { entities: ['project', 'session'] },
    queryFn: () =>
      api<CoordinatorStatus>(`/projects/${encodeURIComponent(projectId)}/coordinator/status`),
    // Project and member-session events refresh it (useControlPlane); this is the safety read.
    refetchInterval: streamPoll(15_000),
  });

/** One entry of the blocking-root leaderboard: an unfinished task and how much unfinished work
 *  sits behind it. `downstreamBlocked` is the TRANSITIVE closure — every task that waits on this
 *  one however indirectly — not the count of its direct edges, which carries no decision value. */
export interface ProjectBlockingItem {
  taskId: string;
  title: string;
  status: string;
  downstreamBlocked: number;
}

/**
 * `GET /projects/:id/panorama/blocking` — the ranking that answers "unblock which task to release
 * the most work".
 *
 * `remainingCount` is every unfinished task in the project, not the size of `items`: the card uses
 * it as the bar TRACK so a bar length means "this holds up 88% of what is left" rather than "this
 * is the biggest of the five shown". `truncated` is always present and normally null; the server
 * sets it instead of silently returning a short ranking when a project is too large to close over.
 */
export interface ProjectBlockingLeaderboard {
  remainingCount: number;
  items: ProjectBlockingItem[];
  truncated: { reason: string; maxTasks: number } | null;
}

/** Keyed UNDER `['project', projectId]`, like `projectCoordinatorStatusQuery` above, so the
 *  invalidation a project write already fires refreshes the ranking too. `limit` is in the key
 *  because it is in the URL: two cards asking for different depths are two different answers. */
export const projectPanoramaBlockingQuery = (projectId: string, limit = 5) =>
  queryOptions({
    queryKey: ['project', projectId, 'panorama', 'blocking', limit] as const,
    meta: { entities: ['task'] },
    queryFn: () =>
      api<ProjectBlockingLeaderboard>(
        `/projects/${encodeURIComponent(projectId)}/panorama/blocking?limit=${limit}`,
      ),
  });

export type ProjectReadyToRunState = 'READY' | 'QUEUED' | 'RUNNING' | 'PAUSED';

export interface ProjectReadyToRunPausedList {
  id: string;
  title: string;
  readyCount: number;
  autoRunReadyCount: number;
}

/** One project task that can start now or has an active work Session. */
export interface ProjectReadyToRunItem {
  taskId: string;
  title: string;
  status: string;
  runState: ProjectReadyToRunState;
  /** Active Session for QUEUED/RUNNING rows; null for READY/PAUSED rows. */
  sessionId: string | null;
  /**
   * Why a QUEUED/RUNNING row is active: a turn, a background job its run is waiting on, or a
   * wake-up it is waiting for. Absent from an older server.
   */
  runReason?: TaskRunReason | null;
  /** A RUNNING row whose background jobs have stopped producing output. */
  runStalled?: boolean;
  /** The list-level action needed before a PAUSED row can expose Run. */
  pausedList: ProjectReadyToRunPausedList | null;
  /** Null only when the project is too large to compute transitive impact safely. */
  downstreamBlocked: number | null;
}

export interface ProjectReadyToRun {
  /** All runnable tasks in the project, not just the limited rows returned in `items`. */
  readyCount: number;
  /** Absent on older servers; counted across the whole queue, before its item limit. */
  manualReady?: ProjectManualReady | null;
  queuedCount: number;
  runningCount: number;
  pausedCount: number;
  items: ProjectReadyToRunItem[];
  impactTruncated: { reason: string; maxTasks: number } | null;
}

/**
 * The actionable project queue. Polled because a run can start in another tab or through a
 * coordinator, neither of which invalidates this tab's `['project', id]` cache locally. Active
 * work is sampled faster so QUEUED/RUNNING rows settle promptly when their Session ends.
 */
export const projectReadyToRunQuery = (projectId: string, limit = 5) =>
  queryOptions({
    queryKey: ['project', projectId, 'panorama', 'ready', limit] as const,
    // The rows are a task queue, but a row's `runState` (QUEUED/RUNNING/PAUSED), its `sessionId`
    // and the running/queued counts are read off the sessions carrying those tasks. A run that
    // starts or ends writes no task row, so without `session` this queue would keep saying
    // Running after the run has finished.
    meta: { entities: ['task', 'session'] },
    queryFn: () =>
      api<ProjectReadyToRun>(
        `/projects/${encodeURIComponent(projectId)}/panorama/ready?limit=${limit}`,
      ),
    // Task, project and member-session events refresh it (useControlPlane); this is the safety read,
    // and the outage backoff while the stream is down, no faster than its old cadence.
    refetchInterval: (query) => {
      const data = query.state.data;
      return streamPoll((data?.queuedCount ?? 0) + (data?.runningCount ?? 0) > 0 ? 5_000 : 15_000)(query);
    },
  });

/**
 * Keyed under `['project', projectId]` like the rest, so a project write invalidates it too.
 *
 * Polled on the same cadence as the panorama header and the chain progress above it, because the
 * marks now carry live run state (`running` / `queued`) and nothing else would ever bring it in:
 * the control-plane stream refreshes `['tasks']`, `['sessions']` and `['workspaces']`, never
 * `['project', id]`, and a run started by a coordinator or another tab is not a write this tab
 * makes. Left unpolled, a reader watching the picture would see the task start only if they
 * happened to reload the page.
 */
export const projectDependencyGraphQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'dependency-graph'] as const,
    // The marks on the graph carry live run state (`running` / `queued`, and the reason a running
    // task gives), which the server reads off the work sessions. A run starting or ending writes
    // no task row — only `session.*` — so the graph needs `session` as well as `task`.
    meta: { entities: ['task', 'session'] },
    queryFn: () =>
      api<ProjectDependencyGraphResponse>(
        `/projects/${encodeURIComponent(projectId)}/dependency-graph`,
      ),
    refetchInterval: streamPoll(30_000),
  });

// ── Unit L7: the attribution boundary, and the two writes that cross it ───────────────────────

/**
 * `GET /tasks/:id/attribution` — where this work counts, who noticed it, which crossing reads
 * it, what is being asked about it and what is stopping it.
 *
 * Keyed under `['task', taskId]` so the invalidation a task write already fires refreshes it, and
 * separate from the task document because the two are fetched for different reasons: the document
 * is read on every navigation, and this joins the project, the crossings
 * table and the open blockers.
 */
export const taskAttributionQuery = (taskId: string) =>
  queryOptions({
    queryKey: ['task', taskId, 'attribution'] as const,
    meta: { entities: ['task'] },
    queryFn: () => api<TaskAttribution>(`/tasks/${encodeURIComponent(taskId)}/attribution`),
  });

/**
 * `GET /projects/:id/handoffs` — what has been asked and answered about work crossing into or out
 * of this project, both directions.
 *
 * Both, because the people on the target are the ones being asked to take work and the people on
 * the source are the ones waiting on the answer; a queue showing one direction leaves one of them
 * looking at a list that never mentions what they are blocked on.
 */
export const projectCrossingsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'crossings'] as const,
    meta: { entities: ['project', 'task'] },
    queryFn: () =>
      api<ProjectCrossingRow[]>(`/projects/${encodeURIComponent(projectId)}/handoffs`),
  });

/** The task-move batches one session draws as decision cards: those it asked for, and those into a
 *  project it coordinates — every waiting one, then the latest answered (`lib/crossingBatches.ts`). */
export const sessionTaskMovesQuery = (sessionId: string) =>
  queryOptions({
    queryKey: ['session-task-moves', sessionId] as const,
    // A move asked or answered lights both of its sessions with a session.updated (publishOwnerSignalChanged), and a
    // crossing decided moves its project.
    meta: { entities: ['session', 'project'], sessionReach: { session: sessionId } satisfies SessionReach },
    queryFn: () =>
      api<TaskMoveBatch[]>(`/sessions/${encodeURIComponent(sessionId)}/task-moves`),
  });

/**
 * What one session is being asked to decide, re-derived by the server on every read.
 *
 * Keyed by the session because that is what the answer is about: the rows are this account's
 * facts, and which of them THIS session may settle is part of the payload. Nothing is cached
 * across sessions for the same reason — the same three questions read from two sessions are two
 * different answers about who may press the button.
 */
export const pendingDecisionsQuery = (decidingSessionId: string) =>
  queryOptions({
    queryKey: ['session', decidingSessionId, 'pending-decisions'] as const,
    gcTime: STRIPS_KEEP_MS,
    meta: { entities: ['task'] },
    queryFn: () =>
      api<PendingDecisionQueue>(
        `/tasks/evidence-decisions/pending?decidingSessionId=${encodeURIComponent(decidingSessionId)}`,
      ),
  });

/** One stored revision of a task's completion evidence, as `GET /tasks/:taskId/evidence` returns it. */
export interface TaskEvidenceRevision {
  revision: string;
  /** The envelope as it was submitted: `claim`, `gaps` and the rest. */
  evidence?: Record<string, unknown>;
  /** What each cited row reads as now. The server says it of a revision that cites a file, and of no other. */
  citations?: EvidenceFileCitation[] | null;
}

/**
 * Every evidence revision a task has, oldest first — read when a decision receipt is opened, which
 * is where the web needs the evidence a decision answered after its card has gone. Its own key root,
 * not under `['task']`: a revision that was answered never changes, and every `task.*` event
 * refetches that prefix.
 */
export const taskEvidenceQuery = (taskId: string) =>
  queryOptions({
    queryKey: ['task-evidence', taskId] as const,
    meta: { entities: ['task'] },
    queryFn: () => api<TaskEvidenceRevision[]>(`/tasks/${encodeURIComponent(taskId)}/evidence`),
  });

/**
 * The files one version of evidence cites, a page at a time: read from rows, so a file reads the same
 * after it has expired. A card draws the first page, and only the page it opens asks for more.
 */
export const evidenceFilesKey = (taskId: string) => ['task-evidence', taskId, 'files'] as const;

export const evidenceFilesQuery = (taskId: string, revision: string) =>
  infiniteQueryOptions({
    queryKey: [...evidenceFilesKey(taskId), revision] as const,
    meta: { entities: ['task'] },
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<EvidenceFilePage>(
        `/tasks/${encodeURIComponent(taskId)}/evidence/${encodeURIComponent(revision)}/files${pageParam > 0 ? `?offset=${pageParam}` : ''}`,
      ),
    getNextPageParam: (page) => page.nextOffset,
  });

/**
 * What an OWNER_CONFIRMED task is waiting on, and what its owner has decided — re-derived by the
 * server on every read. Under `['task', taskId]` on purpose: every `task.*` event re-reads that
 * prefix, so a decision made in another window reaches the card, the pinned line and the task panel
 * through the one key the three of them share.
 */
export const ownerConfirmationQuery = (taskId: string) =>
  queryOptions({
    queryKey: ['task', taskId, 'owner-confirmation'] as const,
    meta: { entities: ['task'] },
    queryFn: () =>
      api<OwnerConfirmationView>(`/tasks/${encodeURIComponent(taskId)}/owner-confirmation`),
  });

/**
 * Which loosening proposals this project's owner is being asked to decide, re-derived on every read.
 *
 * Keyed by the PROJECT and not by a session, because that is what the question is about: the ruler
 * belongs to the project, and which session happens to be reading it changes nothing about the
 * answer. The card and the pinned strip both read it through this one factory, so the transcript
 * and the floor under it can never be looking at two different moments.
 *
 * The row carries the proposal's one-time `commitToken`, which is the owner's key and is on this
 * read only — the session that filed the proposal is never handed one.
 */
export const pendingCriteriaDecisionsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'pending-criteria-decisions'] as const,
    gcTime: STRIPS_KEEP_MS,
    meta: { entities: ['project', 'task'] },
    queryFn: () =>
      api<PendingCriteriaDecisionQueue>(
        `/projects/${encodeURIComponent(projectId)}/acceptance/criteria-decisions/pending`,
      ),
  });

/**
 * What this project owes somebody a decision about, re-derived on every read: the exceptions its
 * coordinator is handling, and what waits for the owner in person — including the questions the
 * coordinator has asked them (`CoordinatorQuestionCard`, contract §4.8, §5.2).
 *
 * Keyed by the PROJECT, like the criteria proposals above and for the same reason: an item belongs
 * to the project, and which session is reading it changes nothing about the answer. So the project
 * page and the coordinator's conversation, which draw the same card, share one cache entry and can
 * never be looking at two different moments.
 */
export const projectOpenItemsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'open-items'] as const,
    meta: { entities: ['project', 'task', 'session'] },
    queryFn: async ({ client }) => api<ProjectOpenItemsView>(await projectOpenItemsPath(client, projectId)),
    gcTime: STRIPS_KEEP_MS,
  });

/**
 * The project detail read (`GET /projects/:id`), typed only as far as the Projects Brief reads it:
 * its open blockers. The same key and entities as the project page's own read of that document, so
 * the two share one cache entry; typed narrowly because the endpoint's payload is not the list row's
 * (`ProjectsService.get` writes `blockers`, from `readProjectBlockers`).
 */
export const projectBlockersReadQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId] as const,
    meta: { entities: ['project', 'task'] },
    queryFn: () =>
      api<{ blockers?: { open: ProjectBlocker[] } }>(`/projects/${encodeURIComponent(projectId)}`),
  });

/**
 * The candidate this project is currently asking its owner to merge into main, or nothing
 * (contract §3.6). One row at a time by construction: the server serves the newest, and only one
 * candidate per source is ever live.
 *
 * Polled beside the open items on both hosts: the states it passes through — checked, confirmed,
 * re-checking after main moved, merged — are written by a runner reporting in, and the card is how
 * the reader watches them happen.
 */
export const projectPromotionQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'promotion'] as const,
    meta: { entities: ['project', 'task'] },
    queryFn: () =>
      api<ProjectPromotionView | null>(
        `/projects/${encodeURIComponent(projectId)}/promotions/current`,
      ),
  });

/**
 * The merges this project has already made, newest first (contract §3.6) — the record each one
 * leaves in the conversation it was made in, drawn at the moment it happened.
 *
 * ITS OWN DOOR, not the one above. `current` is the candidate on offer: it moves on to the next one
 * the branch produces, so a receipt drawn from it says a different merge every time that happens —
 * and until it does, the card sits at the bottom of the pane describing something that already
 * happened. A MERGED promotion is terminal and immutable, carrying its own `mergedSha`/`mergedAt`,
 * so what a reader draws from here is the merge it was, at the moment it was, for as long as the
 * record exists.
 *
 * Polled beside it on the same cadence: a merge is written by a runner reporting in, and this is how
 * a conversation that is open watches its own merge land.
 */
export const projectMergedPromotionsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'promotions', 'merged'] as const,
    meta: { entities: ['project', 'task'] },
    queryFn: () =>
      api<ProjectPromotionView[]>(
        `/projects/${encodeURIComponent(projectId)}/promotions/merged`,
      ),
  });

/**
 * Where this project's finished tasks land, and what the queue that lands them is doing right now
 * (contract §1.6, §7.2 V3).
 *
 * Its own endpoint rather than a widening of the project document, because the four job-derived
 * numbers cost queries the document does not otherwise make: `project-get-query-count.pg.spec.ts`
 * holds that document to a statement budget, and a page that reads the line every 30 seconds has
 * no business making the read that answers "what is this project called" more expensive.
 *
 * Keyed under `['project', projectId]`, so the invalidation a coordinator or settings write already
 * fires for the project refreshes this with it. Polled on the panorama's cadence for the same
 * reason: every number on the row moves without this tab doing anything — a job is claimed, a check
 * finishes, main is absorbed.
 */
export const projectIntegrationQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'integration'] as const,
    meta: { entities: ['project', 'task', 'session'] },
    queryFn: () =>
      api<ProjectIntegrationView>(`/projects/${encodeURIComponent(projectId)}/integration`),
    // One read serves the page: no interval here. The part of the page that owns the poll is the
    // first to mount (lib/pollOwner useProjectIntegration, PROJECT_INTEGRATION_POLL); every other
    // part reads this entry, and one mounted on what was just read draws it rather than asking again.
    staleTime: streamStaleTime,
  });

/** The integration line's poll, held by one part of a page (lib/pollOwner): a landing or a merge
 *  in flight announces nothing on the stream (LANDING sessions publish no event), so the line keeps
 *  its cadence while one is; otherwise it follows the stream. */
export const PROJECT_INTEGRATION_POLL = pollWhileInFlight(30_000, (query) => integrationInFlight(query.state.data));

/** The selectors one page of a landing's check output is read by (contract §2.2 J-T4, §2.9 LS2). */
export interface LandingLogSelectors {
  jobId: string;
  claim?: number;
  round?: number;
  check?: number;
  cursor?: string;
}

/**
 * One page of a landing session's check output (`GET /sessions/:id/landing/log`, contract §2.9
 * LS2). Read only when a log is opened: the page loads the chunk behind the `Log ›` a check's
 * timeline line carries, and continues the same narrowed read with the cursor it answers.
 */
export const landingLogQuery = (sessionId: string, selectors: LandingLogSelectors) =>
  queryOptions({
    queryKey: [
      'session', sessionId, 'landing-log',
      selectors.jobId, selectors.claim ?? null, selectors.round ?? null,
      selectors.check ?? null, selectors.cursor ?? null,
    ] as const,
    meta: { entities: ['session'] },
    queryFn: () => {
      const query = new URLSearchParams({ jobId: selectors.jobId });
      if (selectors.claim != null) query.set('claim', String(selectors.claim));
      if (selectors.round != null) query.set('round', String(selectors.round));
      if (selectors.check != null) query.set('check', String(selectors.check));
      if (selectors.cursor) query.set('cursor', selectors.cursor);
      return api<ProjectIntegrationLogPage>(
        `/sessions/${encodeURIComponent(sessionId)}/landing/log?${query.toString()}`,
      );
    },
  });

/**
 * The owner's watches, newest first, as one list, in one request. `GET /watches` alone answers with
 * the 100 newest of any state, so a long history would push a live watch, or a failure nobody has
 * seen yet, out of it; `?following=true` answers with those 100 and then every ACTIVE, PAUSED and
 * needs-attention watch (contract `attention`) they did not hold — at most 100 each — every watch
 * once (docs/watch-contract.md §3). The Following page, every watch card and the Following / Followed
 * by relations on sessions and tasks are all drawn from this one read, so a watch reads the same
 * wherever it is shown. The control-plane
 * stream nudges it on the session, approval and task events that can move a watch, and on the
 * server's own `watch.changed` for the four changes none of those accompany — a delivery, a
 * deadline, a dead letter, an agent making or releasing one (useControlPlane, docs/watch-contract.md
 * §8.1). The slow poll stays: that event is an accelerant, dropped without a word when a replica
 * restarts or a socket goes quiet, and a watch may not be read a minute late because one was lost.
 * While the stream is live what is cached stays good for that minute, so a component that mounts
 * on a fresh list reads nothing.
 */
export const watchesQuery = () =>
  queryOptions({
    queryKey: ['watches'] as const,
    meta: { entities: ['watch', 'session', 'task'] },
    queryFn: () => api<WatchView[]>('/watches?following=true'),
    refetchInterval: streamPoll(),
    staleTime: streamStaleTime,
  });

/**
 * Every public link this account has made, ended ones included (Settings → Shared links). Under
 * `['share-links']`, the prefix the Share dialog refreshes after every change it makes.
 */
export const shareLinksQuery = () =>
  queryOptions({
    queryKey: ['share-links'] as const,
    queryFn: listShareLinks,
  });

/** The account's personal access tokens (Settings → Access tokens) — never the tokens themselves. */
export const accessTokensQuery = () =>
  queryOptions({
    queryKey: ['access-tokens'] as const,
    queryFn: listAccessTokens,
  });

/**
 * One watch by id, for a link to one no list above holds — a wake card names the watch that queued
 * it, however old. Under the `['watches']` prefix, so whatever re-reads the list re-reads it too.
 */
export const watchQuery = (watchId: string) =>
  queryOptions({
    queryKey: ['watches', 'one', watchId] as const,
    meta: { entities: ['watch', 'session', 'task'] },
    queryFn: () => api<WatchView>(`/watches/${encodeURIComponent(watchId)}`),
  });

/**
 * A task as its list row reads it — the light read that names a watch's target. Its own key root,
 * not under `['task']`: every `task.*` event refetches that prefix, and a watch only needs the name.
 */
export const taskRowQuery = (taskId: string) =>
  queryOptions({
    queryKey: ['task-row', taskId] as const,
    meta: { entities: ['task'] },
    queryFn: () =>
      api<{ id: string; title?: string; status?: string; terminalReason?: string | null }>(
        `/tasks/${encodeURIComponent(taskId)}/row`,
      ),
    staleTime: 5 * 60_000,
  });

/**
 * `POST /api/link-previews` — the cards for a conversation's links, one request per batch of refs.
 *
 * Keyed by the links it carries and nothing else, so two conversations showing the same task, or the
 * same conversation re-read, cost no second request. It has no clock of its own: the view that mounts
 * it re-reads it when its own data refreshes (`OrbitLinkCardsProvider`'s `refreshKey`), which is what
 * keeps a page nobody is looking at from asking the server anything. A POST because the refs are a
 * body, not because anything is written — it answers 200, so nothing here invalidates.
 */
// ── The Wiki ────────────────────────────────────────────────────────────────────────────────────

/**
 * Orbit Wiki's reads, every one of them under the `['wiki']` key root.
 *
 * ONE PREFIX FOR THE WHOLE FEATURE, because `wiki.changed` is the only thing that announces a wiki
 * write and it names nothing but the space that moved (`contracts/wiki.contract.json`
 * `realtime.redaction`): every read here declares `meta.entities: ['wiki']`, which is what the
 * control plane selects on, so the page re-reads whatever it is showing — what decides what it may
 * see. One shared root keeps that declaration a single fact, and keeps a wiki write out of every
 * other list: a query under a foreign root would have to repeat the declaration, and would share
 * that list's read budget.
 *
 * The space is addressed by its SLUG in the URL and by its id on the wire, so the two helpers below
 * are the only places that spelling changes.
 */

/**
 * Every space this owner has, each with the count of proposals waiting — the sidebar's number.
 *
 * `null` is the server saying the wiki is not switched on for this account (404 WIKI_DISABLED, the
 * apiserver's ORBIT_WIKI). It is an answer rather than a failure, so it is kept as data — nothing
 * retries it — and it is what every entry point the wiki has reads to draw nothing (`wikiShown`).
 */
export const wikiSpacesQuery = () =>
  queryOptions({
    queryKey: ['wiki', 'spaces'] as const,
    meta: { entities: ['wiki'] },
    queryFn: async (): Promise<WikiSpaceRow[] | null> => {
      try {
        return await api<WikiSpaceRow[]>('/wiki/spaces');
      } catch (error) {
        if (isWikiDisabled(error)) return null;
        throw error;
      }
    },
    staleTime: 30_000,
  });

/**
 * One space, with the rolling usage window Activity's Agents used the wiki reads.
 *
 * `include=usage` costs four aggregates over `wiki_exposure` that no other reader of the space
 * document pays for, which is why it is asked for here and nowhere else.
 */
export const wikiSpaceQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiSpaceWithUsage>(`/wiki/spaces/${encodeURIComponent(spaceId!)}?include=usage`),
    enabled: spaceId !== null,
  });

/** Who is in a wiki and who can be added to it: Wiki settings' Workspaces card (contract `space.workspaces`). */
export const wikiSpaceWorkspacesQuery = (spaceId: string) =>
  queryOptions({
    queryKey: ['wiki', 'space-workspaces', spaceId] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiSpaceWorkspaces>(`/wiki/spaces/${encodeURIComponent(spaceId)}/workspaces`),
  });

/**
 * A space's health (`GET /api/wiki/spaces/:id/health`, contract `maintenance.health`): every active entry
 * it holds, and where its maintenance run stands — what the status line under the title says.
 *
 * Every Wiki view wears the line and the server counts the backlog afresh for each read, so moving from
 * view to view reuses a read for half a minute; a wiki write (`wiki.changed`) re-reads it at once.
 */
/**
 * The owner's wikis in Trash (contract `space.trash.list`), newest move first: the sidebar's Trash row, the line under
 * Wiki settings' last card and the first-wiki card's. Under the `wiki` root, so `wiki.changed` refreshes it with the rest.
 */
export const wikiTrashQuery = () =>
  queryOptions({
    queryKey: ['wiki', 'trash'] as const,
    meta: { entities: ['wiki'] },
    queryFn: async (): Promise<WikiTrash | null> => {
      try {
        return await api<WikiTrash>('/wiki/trash');
      } catch (error) {
        if (isWikiDisabled(error)) return null;
        throw error;
      }
    },
    staleTime: 30_000,
  });

export const wikiHealthQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'health'] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiSpaceHealth>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/health`),
    enabled: spaceId !== null,
    staleTime: 30_000,
  });

/**
 * The deployment's System model and who executes this account's wiki (`GET /api/wiki/system-model`, contracts
 * `systemModel.read` and `jobs.executor.read`): what the wiki settings page reads to draw the System model. `null` is
 * a control plane from before the read (a 404 that is not the wiki being off): the page then draws no System model.
 */
export const wikiSystemModelQuery = () =>
  queryOptions({
    queryKey: ['wiki', 'system-model'] as const,
    meta: { entities: ['wiki'] },
    queryFn: async (): Promise<WikiSystemModelRead | null> => {
      try {
        return await api<WikiSystemModelRead>('/wiki/system-model');
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && !isWikiDisabled(error)) return null;
        throw error;
      }
    },
    staleTime: 15_000,
  });

/**
 * A space's server runs and their calls (`GET /api/wiki/spaces/:id/jobs`, contract `jobs.read`): what Activity's
 * Runs card and its call logs draw. Read again every few seconds while a run is on its way, since the worker moves
 * it on without a wiki write to announce it. `null` is a control plane from before the read.
 */
export const wikiJobsQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'jobs'] as const,
    meta: { entities: ['wiki'] },
    queryFn: async (): Promise<WikiJobsRead | null> => {
      try {
        return await api<WikiJobsRead>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/jobs`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && !isWikiDisabled(error)) return null;
        throw error;
      }
    },
    enabled: spaceId !== null,
    staleTime: 5_000,
    refetchInterval: (query) =>
      (query.state.data?.jobs ?? []).some((job) => job.state === 'queued' || job.state === 'running' || job.state === 'waiting')
        ? 5_000
        : false,
  });

/** A space's newest entries of every kind, newest record first: what Activity and the status line read. */
export const wikiEntriesQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'entries'] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiEntry[]>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/entries?limit=200`),
    enabled: spaceId !== null,
  });

/**
 * A space's entries of one kind, newest record first, at most `limit` (the server stops at 200) — the
 * home's Principles and Activity's Recent decisions.
 *
 * READ BY KIND, NOT PICKED OUT OF `wikiEntriesQuery`: that read is the 200 newest entries of every kind,
 * and a space holds thousands, so a principle recorded before the 200th newest entry was not in it and
 * the home said the space had nothing recorded.
 */
export const wikiEntriesOfKindQuery = (spaceId: string | null, kind: WikiEntryKind, limit: number) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'entries', kind, limit] as const,
    meta: { entities: ['wiki'] },
    queryFn: () =>
      api<WikiEntry[]>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/entries?kind=${kind}&limit=${limit}`),
    enabled: spaceId !== null,
  });

/** One topic's page: the entries carrying its slug, and the name the space has for it. */
export const wikiTopicQuery = (spaceId: string | null, slug: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'topic', slug] as const,
    meta: { entities: ['wiki'] },
    queryFn: () =>
      api<WikiTopicView>(
        `/wiki/spaces/${encodeURIComponent(spaceId!)}/topics/${encodeURIComponent(slug!)}`,
      ),
    enabled: spaceId !== null && slug !== null,
  });

/**
 * A space's category directory (contract `articles.reads.directory`): categories → topics → each
 * topic's article and its subtopic parts. The column left of every reading page, and the phone's
 * Contents drawer.
 */
export const wikiArticlesQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'articles'] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiArticleDirectory>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/articles`),
    enabled: spaceId !== null,
    staleTime: 30_000,
  });

/**
 * One of a topic's articles, its footnotes resolved to the entries they name — part 0, or a subtopic.
 *
 * `null` is the server saying the topic has no such article (404): a topic before its first article,
 * or one no maintenance run has filed anything under. That is an answer, not a failure — the topic's
 * page then draws its entries alone — so it is kept as data rather than retried.
 */
export const wikiArticleQuery = (spaceId: string | null, slug: string | null, part: number) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'article', slug, part] as const,
    meta: { entities: ['wiki'] },
    queryFn: async (): Promise<WikiArticleView | null> => {
      const path = `/wiki/spaces/${encodeURIComponent(spaceId!)}/articles/${encodeURIComponent(slug!)}`;
      try {
        return await api<WikiArticleView>(part > 0 ? `${path}/${part}` : path);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && !isWikiDisabled(error)) return null;
        throw error;
      }
    },
    enabled: spaceId !== null && slug !== null,
  });

/** Every article of a space, A to Z by title (contract `articles.reads.index`). */
export const wikiArticleIndexQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'article-index'] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiArticleIndex>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/article-index`),
    enabled: spaceId !== null,
  });

/** What changed in this space lately — Activity's Recently changed. */
export const wikiTimelineQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'timeline'] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiTimeline>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/timeline`),
    enabled: spaceId !== null,
  });

/**
 * One run as its page reads it (`GET /api/wiki/changesets/:id`, contract `reviewModes.run`): its ops,
 * the entries they name, what it did counted, and whether Revert run… would take anything back —
 * whether or not anything of it still waits in Review. Recently changed reads it for each run it folds.
 */
export const wikiChangesetQuery = (changesetId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'changeset', changesetId] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiChangesetView>(`/wiki/changesets/${encodeURIComponent(changesetId!)}`),
    enabled: changesetId !== null,
  });

/** One entry with everything the drawer draws: its sources, its history and who was shown it. */
export const wikiEntryQuery = (entryId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'entry', entryId] as const,
    meta: { entities: ['wiki'] },
    queryFn: () =>
      api<WikiEntryDetail>(`/wiki/entries/${encodeURIComponent(entryId!)}?include=sources,history,exposure`),
    enabled: entryId !== null,
  });

/**
 * The wiki's own search, for the ⌘K palette's Wiki group: entries only, each saying which legs found
 * it (design §6).
 *
 * A SEPARATE KEY AND A SEPARATE ENDPOINT from the session search, and that is the whole reason the
 * route exists: a wiki hit is not a session and must not be decoded as one (an old client reading a
 * `SessionSearchHit` would fail on the whole answer), and every session hit's click goes to
 * `/sessions/:id`, which is not where an entry lives.
 *
 * `spaceId` narrows it to one wiki; null searches every wiki this owner has.
 *
 * `include=space,topics` because this caller OPENS what it finds: an entry's page is
 * `/wiki/<space>/e/<id>`, a space AND an id (`WikiSearchRowAdditions`). The last anchor check its row
 * marks comes on every hit. `docs` adds the documents' sections (absent from a server a release behind).
 */
export const wikiSearchQuery = (q: string, spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'search', q, spaceId] as const,
    meta: { entities: ['wiki'] },
    queryFn: () =>
      api<{ q: string; semantic: boolean; hits: WikiSearchRow[]; docs?: WikiDocSearch }>(
        `/wiki/search?q=${encodeURIComponent(q)}${spaceId ? `&space=${encodeURIComponent(spaceId)}` : ''}&include=space,topics,docs`,
      ),
    // The same minute the session search keeps: a result set is a snapshot of a corpus that moves
    // when somebody writes, and one palette session is not a reason to re-read it per keystroke.
    staleTime: 60_000,
  });

/**
 * What waits for the owner, newest first, across every space or one of them.
 *
 * The key carries the space so switching spaces is a cache hit rather than a refetch, and `null`
 * stays a key of its own — Review's own page asks across every space, which is not the same question
 * as asking about the one whose page happens to be open.
 */
export const WIKI_REVIEW_PAGE_SIZE = 100;

/**
 * Fetch every pending changeset in Review, following `cursor` pagination until the queue ends so
 * badge counts (`pendingOps`) and Review items always match without silent 100-changeset truncation.
 * `handled` asks for the challenges that are maintenance's instead, which the list without it leaves out.
 */
export async function fetchWikiReview(
  spaceId?: string | null,
  pageSize = WIKI_REVIEW_PAGE_SIZE,
  handled = false,
): Promise<WikiChangeset[]> {
  const items: WikiChangeset[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const params = new URLSearchParams();
    if (spaceId) params.set('space', spaceId);
    if (handled) params.set('handled', 'true');
    if (pageSize !== WIKI_REVIEW_PAGE_SIZE) params.set('limit', String(pageSize));
    if (cursor) params.set('cursor', cursor);
    const qs = params.toString();
    const page = await api<WikiChangeset[]>(qs ? `/wiki/review?${qs}` : '/wiki/review');
    let added = 0;
    for (const row of page) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        items.push(row);
        added += 1;
      }
    }
    if (page.length < pageSize || added === 0) break;
    cursor = page[page.length - 1]!.id;
  }
  return items;
}

export const wikiReviewQuery = (spaceId?: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'review', spaceId ?? null] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => fetchWikiReview(spaceId),
  });

/** The open challenges that are maintenance's, of every space or one: read when the owner opens them in Review. */
export const wikiHandledChallengesQuery = (spaceId?: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'review', spaceId ?? null, 'handled'] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => fetchWikiReview(spaceId, WIKI_REVIEW_PAGE_SIZE, true),
  });

/**
 * A space's documents, by the plan its owner confirmed (contract `docs.reads.directory`): categories →
 * documents → sections, each saying whether it is written yet, and a written document's lead. `plan: null`
 * while no plan is confirmed — the directory and the home then list the topic articles instead (`wikiReadsByDocs`).
 */
export const wikiDocsQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'docs'] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiDocsDirectory>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/docs`),
    enabled: spaceId !== null,
    staleTime: 30_000,
  });

/**
 * One document, its sentences' marks and its footnotes resolved (contract `docs.reads.doc`). `null` is the
 * server saying the confirmed plan has no such document (404): an answer, kept as data rather than retried.
 */
export const wikiDocQuery = (spaceId: string | null, slug: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'doc', slug] as const,
    meta: { entities: ['wiki'] },
    queryFn: async (): Promise<WikiDocView | null> => {
      try {
        return await api<WikiDocView>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/docs/${encodeURIComponent(slug!)}`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && !isWikiDisabled(error)) return null;
        throw error;
      }
    },
    enabled: spaceId !== null && slug !== null,
  });

/**
 * A space's chats (contract `chat.list`): the round button's three counts, the workspace they run in, the ones
 * that qualify, and the panel's history. `null` from a server with no chats yet, which leaves the button at rest.
 * A wiki write re-reads it (`wiki.changed`); while something is working it is read again besides, because a
 * chat's turn ending is a session's event, which says nothing to this key.
 */
/**
 * The panel's history (board 45 ④): the chats whose title holds `q`, one page of rules.chatsListed at a time
 * (contract `chat.list.page`). Under the chats read's key, so whatever re-reads that reads this again.
 */
export const wikiChatHistoryQuery = (spaceId: string, q: string) =>
  infiniteQueryOptions({
    queryKey: ['wiki', 'chats', spaceId, 'history', q] as const,
    meta: { entities: ['wiki'] },
    initialPageParam: 0,
    queryFn: ({ pageParam }) => getWikiChats(spaceId, { q, offset: pageParam }),
    getNextPageParam: (page, pages) => (page?.more ? pages.reduce((n, one) => n + (one?.chats.length ?? 0), 0) : undefined),
    staleTime: 15_000,
  });

export const wikiChatsQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'chats', spaceId] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => getWikiChats(spaceId!),
    enabled: spaceId !== null,
    staleTime: 15_000,
    refetchInterval: (query) => (query.state.data?.fab.working ? 10_000 : false),
  });

/**
 * One card of a wiki chat (contract `chat.drafts.read`), drawn from the draftId its drafting call answered: its state is
 * the server's, never read off the conversation. A wiki write re-reads it (`wiki.changed` names the space when a card is
 * made, pressed, or its rewrite moves); while its rewrite is under way it is read again besides.
 */
export const wikiChatDraftQuery = (draftId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'chat-draft', draftId] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => getWikiChatDraft(draftId!),
    enabled: draftId !== null,
    staleTime: 5_000,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      const result = state === 'applied' || state === 'rewritten' ? query.state.data?.rewrite?.result : undefined;
      return result === 'rewriting' || result === 'waiting' ? 15_000 : false;
    },
  });

/** Every card of one chat, oldest first: what the page beside the panel marks (Draft would rewrite this section). */
export const wikiChatDraftsQuery = (chatId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'chat-drafts', chatId] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => getWikiChatDrafts(chatId!),
    enabled: chatId !== null,
    staleTime: 15_000,
  });

/** A section's kept versions, newest first, each compared with what replaced it (contract `docs.versions.reads.versions`). */
export const wikiDocVersionsQuery = (spaceId: string | null, slug: string | null, key: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'doc-versions', slug, key] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => getWikiDocVersions(spaceId!, slug!, key!),
    enabled: spaceId !== null && slug !== null && key !== null,
    staleTime: 30_000,
  });

/**
 * Activity's Docs rows (contract `docs.versions.reads.changes`): the space's sections written again, and the follow jobs
 * that left sections for maintenance, newest first. `null` from a server older than the versions, which has none to say.
 */
export const wikiDocChangesQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'doc-changes'] as const,
    meta: { entities: ['wiki'] },
    queryFn: async (): Promise<WikiDocChanges | null> => {
      try {
        return await api<WikiDocChanges>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/doc-changes`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && !isWikiDisabled(error)) return null;
        throw error;
      }
    },
    enabled: spaceId !== null,
  });

/** Every document of the plan and every section title no other document shares, A to Z (contract `docs.reads.index`). */
export const wikiDocIndexQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'doc-index'] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiDocsIndex>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/doc-index`),
    enabled: spaceId !== null,
  });

/**
 * The plan (contract `plan.routes.state`): the version in force, the draft waiting, the proposals and the
 * space's plan job. The owner's door only — a request with a session header is refused, and this app sends
 * none. Read again while a job is on its way, since a job's run reports on the runner door, not here.
 */
export const wikiPlanQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'plan'] as const,
    meta: { entities: ['wiki'] },
    queryFn: async (): Promise<WikiPlanState | null> => {
      try {
        return wikiPlanStateOf(await api<unknown>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/plan`));
      } catch (error) {
        // A server from before the plan (no such route) has none to show: an answer, not a failure.
        if (error instanceof ApiError && error.status === 404 && !isWikiDisabled(error)) return null;
        throw error;
      }
    },
    enabled: spaceId !== null,
    staleTime: 15_000,
    refetchInterval: (query) => {
      const state = query.state.data?.job?.state;
      return state === 'queued' || state === 'running' ? 30_000 : false;
    },
  });

/**
 * The plan's read as the pages use it, or null for an answer that is not one (a server from before the
 * plan, a stub): the lists and the job filled in when a field is left out, so no page reads a hole.
 */
export function wikiPlanStateOf(raw: unknown): WikiPlanState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const read = raw as Partial<WikiPlanState>;
  if (typeof read.spaceId !== 'string') return null;
  return {
    spaceId: read.spaceId,
    confirmed: read.confirmed ?? null,
    draft: read.draft ?? null,
    proposals: Array.isArray(read.proposals) ? read.proposals : [],
    job: read.job ?? null,
  };
}

/** Every version of the plan, newest first: the version menu. */
export const wikiPlanVersionsQuery = (spaceId: string | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'plan', 'versions'] as const,
    meta: { entities: ['wiki'] },
    queryFn: async () =>
      (await api<{ spaceId: string; versions: WikiPlanVersionSummary[] }>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/plan/versions`)).versions,
    enabled: spaceId !== null,
  });

/** One version, whole, whatever its status: what the page shows when the menu picks an older one. */
export const wikiPlanVersionQuery = (spaceId: string | null, version: number | null) =>
  queryOptions({
    queryKey: ['wiki', 'space', spaceId, 'plan', 'version', version] as const,
    meta: { entities: ['wiki'] },
    queryFn: () => api<WikiPlanVersion>(`/wiki/spaces/${encodeURIComponent(spaceId!)}/plan/versions/${version}`),
    enabled: spaceId !== null && version !== null,
  });

export const linkPreviewsQuery = (refs: readonly LinkPreviewRef[]) =>
  queryOptions({
    queryKey: [
      'link-previews',
      refs.map((ref) => `${ref.kind}:${ref.id}`).sort(),
    ] as const,
    queryFn: () =>
      api<LinkPreviewsResponse>('/link-previews', { method: 'POST', body: { refs: [...refs] } }),
    enabled: refs.length > 0,
  });

/** What `GET /drive/usage` answers: the account's total split into the drive's share (Trash included) and the rest, each byte once. */
export interface DriveUsage {
  totalBytes: number;
  driveBytes: number;
  trashBytes: number;
  otherBytes: number;
  storeUsedBytes?: number;
  storeQuotaBytes?: number;
  nearQuota?: boolean;
  /** The account's Drive quota, which `driveBytes` counts against; absent when it has none. */
  quotaBytes?: number;
  /** When the server computed the stored figures; absent from a server that computes them as it is asked. */
  asOf?: string;
  /** A change may not be counted yet: the server is recomputing the figures. */
  stale?: boolean;
}

export const driveUsageQuery = () =>
  queryOptions({
    queryKey: ['drive', 'usage'] as const,
    queryFn: () => api<DriveUsage>('/drive/usage'),
    // Read again while the server says the figure is behind, until it says otherwise.
    refetchInterval: (query) => (query.state.data?.stale ? 15_000 : false),
  });
