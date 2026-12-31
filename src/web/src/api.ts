import { requestUiLanguage } from './lib/uiLanguage';
import type {
  GuestQueuedMessage,
  ApprovalInfo as SharedApprovalInfo,
  ApprovalTranslation,
  GuestPromptOptimizationRequest,
  GuestSessionLimits,
  BranchCommit,
  LandingPullRequestView,
  GuestQueuedTurn,
  GuestSessionSummary,
  MainCheckoutActionAnswer,
  MainCheckoutActionPost,
  MainCheckoutView,
  MergeRecovery,
  MergeRecoveryAction,
  PromptOptimization,
  PromptOptimizationRequest,
  QueuedBehindHoldAnswer,
  QueuedMergeDto,
  ReplyTranslationRetryResponse,
  SessionGuestPerson,
  SessionGuestSuggestion,
  SessionMergeHoldDto,
  SessionPermissionModeChange,
  SessionPermissionModeCorrectionRefusal,
  SessionPermissionModeChangePage,
  TranslationActionResponse,
  TurnTranslation,
  SubagentRoutingReport,
  SubagentRunUpdateResponse,
  SubagentRunView,
  TimelineMarker,
  TimelineMarkerPlacement,
  WorkflowRunView,
} from '@orbit/shared';
import type {
  AccountSandboxPage,
  AccountSandboxView,
  AdminPublicPreviewView,
  AdminPublicServiceRouteView,
  BackgroundJobStopResponse,
  SandboxEventView,
  SandboxPreviewView,
  SandboxKind,
  SandboxUsageView,
  SandboxView,
  BackgroundJobTailResponse,
  BgShell,
  ConfirmationAnswersCard,
  ConfirmationReturnCard,
  EvidenceReviewCard,
  EvidenceSendBackCard,
  RunNoticeCard,
  RunQuestionCard,
  SessionOpeningCard,
  TaskFailureCard,
  ConfirmationReviewRequestCard,
  CoordinatorDeliveryCard,
  ConversationTurnKind,
  DirProbeAnswer,
  NewWorkspaceRequest,
  OpenItemDeliveryCard,
  OwnerAnswerCard,
  ProjectStartedCard,
  SessionCapabilities,
  SessionPhase,
  SessionTurnOutcome,
  SessionWaitingOn,
  SessionLandingView,
  SessionMessageCard,
  SessionMessageFrom,
  ExternalMessageFrom,
  SessionChatPlace,
  OrbitMessageFrom,
  SessionReplyCard,
  SessionMoveTargets,
  SessionRestartResponse,
  SessionSettings,
  SessionSettingsPatch,
  SessionUsage,
  SessionRequestView,
  SessionProjectMembership,
  SessionTurnIntent,
  SessionTurnPlacement,
  TaskStartCard,
  WikiDocBlockKind,
  WikiDocFootnoteKind,
  WikiDocVerdict,
} from '@orbit/shared';
// Types only, so the public project page's payload is typed by the cards that draw it.
import type { ProjectPanoramaBuckets, ProjectPanoramaShape } from './components/ProjectPanoramaHeader';
import type { ProjectDependencyGraphResponse } from './lib/projectDependencyGraph';
import type { CodexLogin } from './lib/codexLogin';
import { ExpiredAttachmentError } from './lib/evidenceFiles';
import type { TrashHold } from './lib/trashNote';
import type { SkippedMachine } from './lib/machinePlacement';
import { userFileUrl } from './lib/userFile';
import { clearTranscriptStore, setTranscriptUser } from './lib/transcriptStore';
import type { Me } from './lib/queries';
import { compatibleUuid as uuid } from './lib/uuid';
import type { AgentToolsReport } from './lib/agentTools';
import { trackApiCall } from './lib/analytics';
import { ACCOUNT_HEADER, accountHeaders, accountQuery, noteTeamRefusal, pinnedHeaders } from './lib/accounts';
import type { WorkAccess } from './lib/teamAccount';

const TOKEN_KEY = 'orbit_token';
const REFRESH_KEY = 'orbit_refresh';
// While an administrator views Orbit as another user, their own session waits here until the look
// ends: the token for looking has no refresh token of its own (see startImpersonation).
const ADMIN_TOKEN_KEY = 'orbit_admin_token';
const ADMIN_REFRESH_KEY = 'orbit_admin_refresh';
/** The audience of the token an administrator views Orbit as another user with (apiserver auth/impersonation.ts). */
const IMPERSONATION_AUDIENCE = 'orbit-impersonation';

// Auto-refresh state (see the "Token auto-refresh" block below). Declared up here so the token
// accessors can reference the timer without a use-before-define.
let refreshInFlight: Promise<boolean> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

export const getToken = (): string | null => localStorage.getItem(TOKEN_KEY);
export const getRefreshToken = (): string | null => localStorage.getItem(REFRESH_KEY);

/** Persist a fresh login/refresh result (access + refresh) and (re)arm proactive refresh. */
export const setSession = (s: { accessToken: string; refreshToken: string }): void => {
  localStorage.setItem(TOKEN_KEY, s.accessToken);
  localStorage.setItem(REFRESH_KEY, s.refreshToken);
  // A sign-in is nobody's look at another user: no session waits to come back after it.
  localStorage.removeItem(ADMIN_TOKEN_KEY);
  localStorage.removeItem(ADMIN_REFRESH_KEY);
  scheduleProactiveRefresh();
  // Scope the persistent transcript cache to whoever this token belongs to. Done here rather than
  // from the `me` query so it is bound before the first read: the token itself names the user, so
  // no round trip is needed, and no window exists where a cache read is unscoped.
  setTranscriptUser(jwtSubject(s.accessToken));
};

/** Clear the whole session (access + refresh). Used on sign-out and on an unrecoverable 401. */
export const clearToken = (): void => {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(ADMIN_TOKEN_KEY);
  localStorage.removeItem(ADMIN_REFRESH_KEY);
  if (refreshTimer !== undefined) {
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
  }
  // Signing out has to take the stored transcripts with it — otherwise the full text of every
  // conversation stays readable on disk to the next person to use this browser.
  clearTranscriptStore();
};

// ── Token auto-refresh ──────────────────────────────────────────────────────────────────────
// The access token is short-lived; a long-lived, rotating refresh token (stored server-side) swaps
// for a fresh pair via POST /auth/refresh, so an active user is never bounced to /login. Refreshes
// are single-flighted (concurrent 401s share one call) and fire both reactively (on a 401, then the
// failed request retries once) and proactively (a timer ~1 min before the access token's `exp`). An
// already-open SSE stream was authed at connect time and keeps flowing; its next reconnect reads the
// refreshed token from localStorage, so no explicit stream re-auth is needed.

/** Swap the stored refresh token for a fresh access+refresh pair. Single-flight; resolves to whether
 *  a valid new access token is now stored. Never throws. */
export function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = doRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function doRefresh(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  try {
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Orbit-Locale': requestUiLanguage() },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) return false; // expired/revoked/reused → caller falls through to logout
    setSession((await res.json()) as { accessToken: string; refreshToken: string });
    return true;
  } catch {
    return false; // transient network error — keep the session; a later call retries
  }
}

/** Decode a JWT's payload, or null if it can't be read. The payload is base64url, so map `-_` back
 *  to `+/` before atob (which only accepts standard base64). Read unverified: the server re-verifies
 *  the token regardless, so nothing read here grants anything. */
function jwtClaims(token: string): Record<string, unknown> | null {
  try {
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims: unknown = JSON.parse(atob(b64));
    return claims && typeof claims === 'object' ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Decode a JWT's `exp` (seconds since epoch), or null if it can't be read. */
function jwtExp(token: string): number | null {
  const exp = jwtClaims(token)?.exp;
  return typeof exp === 'number' ? exp : null;
}

/** Decode a JWT's `sub` (the user id), or null if it can't be read. Only used to scope local caches. */
function jwtSubject(token: string): string | null {
  const sub = jwtClaims(token)?.sub;
  return typeof sub === 'string' ? sub : null;
}

/** Whose session this browser holds: the user the stored token names, or null signed out. */
export function tokenUserId(): string | null {
  const token = getToken();
  return token ? jwtSubject(token) : null;
}

/** The user `token` views Orbit as, when it is an administrator's token for looking at another user:
 *  their email, and when the look ends (seconds since epoch). Null for every other token. */
function lookOf(token: string | null): { email: string; expiresAt: number } | null {
  const claims = token ? jwtClaims(token) : null;
  if (claims?.aud !== IMPERSONATION_AUDIENCE || typeof claims.email !== 'string' || typeof claims.exp !== 'number') return null;
  return { email: claims.email, expiresAt: claims.exp };
}

/** The user this browser is viewing Orbit as, read-only, while an administrator's look at another user
 *  is under way: their email, and when the look ends (seconds since epoch). Null otherwise. */
export const impersonation = (): { email: string; expiresAt: number } | null => lookOf(getToken());

/**
 * Start viewing Orbit as another user, with the token POST /admin/users/:id/impersonate answered.
 * This browser's own session waits aside until stopImpersonation brings it back, and nothing refreshes
 * meanwhile: the look has no refresh token, and ends with its token. Callers load the app again
 * afterwards, so nothing read as the administrator stays on screen.
 */
export function startImpersonation(accessToken: string): void {
  const token = getToken();
  const refreshToken = getRefreshToken();
  if (token) localStorage.setItem(ADMIN_TOKEN_KEY, token);
  if (refreshToken) localStorage.setItem(ADMIN_REFRESH_KEY, refreshToken);
  localStorage.setItem(TOKEN_KEY, accessToken);
  localStorage.removeItem(REFRESH_KEY);
  scheduleProactiveRefresh();
}

/** End the look: the administrator's own session comes back. Callers load the app again afterwards. */
export function stopImpersonation(): void {
  const token = localStorage.getItem(ADMIN_TOKEN_KEY);
  const refreshToken = localStorage.getItem(ADMIN_REFRESH_KEY);
  localStorage.removeItem(ADMIN_TOKEN_KEY);
  localStorage.removeItem(ADMIN_REFRESH_KEY);
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
  else localStorage.removeItem(REFRESH_KEY);
  scheduleProactiveRefresh();
}

/** Call `onChange` when another tab starts or ends a look at another user, so this one can follow it
 *  rather than go on showing one user's data under the other's token. Returns the unsubscribe. */
export function onImpersonationChange(onChange: () => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key === TOKEN_KEY && (lookOf(event.oldValue) || lookOf(event.newValue))) onChange();
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

/** (Re)arm a timer to refresh ~1 min before the current access token expires. Called on boot, after
 *  login, and after each refresh. Safe to call repeatedly (replaces any pending timer).
 *
 *  Also the boot-time hook that binds the persistent transcript cache to the stored session: this
 *  runs from main.tsx before the first render, so a reload has its user scope set before WorkspaceView
 *  reads anything. */
export function scheduleProactiveRefresh(): void {
  if (refreshTimer !== undefined) clearTimeout(refreshTimer);
  refreshTimer = undefined;
  const token = getToken();
  // Nothing of another user's is kept on this browser's disk while an administrator looks at it, and
  // the administrator's own cache is left as it was, to come back with them.
  setTranscriptUser(token && !lookOf(token) ? jwtSubject(token) : null);
  if (!token || !getRefreshToken()) return;
  const exp = jwtExp(token);
  if (exp == null) return;
  const ms = Math.max(0, exp * 1000 - Date.now() - 60_000);
  refreshTimer = setTimeout(() => {
    void refreshSession();
  }, ms);
}

// Baked in at build time from the repo version (see vite.config.ts). Sent on every request so the
// server can answer "is anything still in the field older than X?" before a wire format changes —
// a browser tab left open for a month is exactly the client nothing else can see.
declare const __APP_VERSION__: string;

/** The pages a signed-out visitor may stay on: a dead session found under one is not sent to /login. */
export function readSignedOut(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname === '/privacy' ||
    pathname === '/team-invite' ||
    pathname === '/join' ||
    pathname.startsWith('/s/') ||
    pathname === '/help' ||
    pathname.startsWith('/help/')
  );
}

/** Fetch with the bearer token attached; on a 401, try one single-flight refresh + retry, and on an
 *  unrecoverable 401 clear the session and bounce to /login. Every token-bearing call goes through
 *  here (the JSON `api()` helper, uploads, and the attachment/artifact blob fetches). */
export async function authedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  // The account the tab is in as the call is made, on its retry too. A caller that names another in its own headers is
  // asking that one.
  const account = accountHeaders();
  const withAuth = (token: string | null): RequestInit => ({
    ...init,
    headers: {
      ...account,
      ...init.headers,
      'x-orbit-client': `web/${__APP_VERSION__}`,
      'X-Orbit-Locale': requestUiLanguage(),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  let sent = getToken();
  let res = await fetch(input, withAuth(sent));
  if (res.status === 401 && (await refreshSession())) {
    sent = getToken();
    res = await fetch(input, withAuth(sent)); // retry once with the refreshed token
  }
  if (res.status === 401 && lookOf(sent)) {
    // A look at another user that is over (it ran out, or an account was disabled): back to the
    // administrator's own session, on the page the look was started from. Another request answered
    // 401 at the same time may have brought it back already, and must not sign the administrator out.
    if (getToken() === sent) stopImpersonation();
    location.href = '/admin';
    return res;
  }
  if (res.status === 401) {
    clearToken();
    // The privacy policy, a shared link (/s/…) and the help center (/help…) are read signed out as well: a
    // stored session found dead under one (the theme's read of the account) is cleared, and the reader stays.
    if (!readSignedOut(location.pathname)) location.href = '/login';
  }
  void noteTeamRefusal(res, { ...account, ...(init.headers as Record<string, string> | undefined) }[ACCOUNT_HEADER]);
  return res;
}

/** Revoke the stored refresh token server-side (best-effort) — called on explicit sign-out. */
export async function logoutSession(): Promise<void> {
  // Signing out while looking at another user signs the administrator out, whose session waits aside.
  const refreshToken = getRefreshToken() ?? localStorage.getItem(ADMIN_REFRESH_KEY);
  if (!refreshToken) return;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Orbit-Locale': requestUiLanguage() },
      body: JSON.stringify({ refreshToken }),
    });
  } catch {
    // best-effort; clearing the local token still signs this browser out
  }
}

export async function api<T = unknown>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    /** Cancels the request (and its 401 retry). Callers that fire a read on every selection
     *  change pass one so a superseded request stops occupying a connection. */
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const res = await authedFetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...options.headers,
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
  trackApiCall(options.method ?? 'GET', path, res.status);
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({ message: res.statusText }))) as Record<
      string,
      unknown
    >;
    let message = res.statusText;
    if (typeof msg.message === 'string') message = msg.message;
    else if (Array.isArray(msg.message) && msg.message.every((item) => typeof item === 'string')) {
      message = msg.message.join('; ');
    }
    throw new ApiError(
      message,
      res.status,
      typeof msg.code === 'string' ? msg.code : undefined,
      msg,
    );
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** HTTP-aware error used only where a rolling-upgrade compatibility fallback is safe. */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    /**
     * The server's own machine code for this refusal, when the body carried one (a NestJS
     * exception thrown with an object body). Kept beside the prose because one status can mean
     * several different things — `STALE_CONFIG_REVISION`, `PROJECT_SETTLED` and
     * `COORDINATOR_DISABLED` are all 409 — and only one of them may ever be retried automatically.
     * Branching on the message instead would break the first time somebody reworded it.
     */
    public readonly code?: string,
    /**
     * The complete structured body. Advisory responses carry suggestedCriterion, reason and the
     * override field here; keeping only `message` would turn a question into an opaque error the
     * web form cannot answer. Ordinary callers may ignore it.
     */
    public readonly body?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Longest string the server keeps inside a tool call/result before clipping it to a preview and
 *  marking the event `truncated`. A folded tool card shows ~12 lines, so ~2KB is already more than
 *  it can display; the untouched payload is refetched per card from getSessionEventFull when the
 *  user expands it. Sent on both the page fetch and the SSE so a card looks the same either way. */
export const MAX_EVENT_PAYLOAD = 2048;

/** SSE URL for a session's event stream (token in query, since EventSource has no headers). */
export const sessionEventsUrl = (sessionId: string, sinceSeq?: number): string => {
  const tok = encodeURIComponent(getToken() ?? '');
  const since = sinceSeq && sinceSeq > 0 ? `&sinceSeq=${sinceSeq}` : '';
  return `/api/sessions/${sessionId}/events?access_token=${tok}${since}&maxPayload=${MAX_EVENT_PAYLOAD}${accountQuery()}`;
};

export interface EventPageEvent {
  seq: number;
  type: string;
  payload: any;
  turnId: string | null;
  ts: string;
  /** The server clipped this event's tool body to a preview — expand the card to refetch it whole. */
  truncated?: boolean;
}

/** A page of a session's persisted events, chronological (seq asc). `hasMore` = older
 *  events remain before this page. `markers` carries server-projected timeline markers
 *  for this page's time slice ("pointer-from-page, state-from-door"). */
export interface EventPage {
  events: EventPageEvent[];
  markers?: TimelineMarker[];
  hasMore: boolean;
  before?: number | null;
  after?: number | null;
}

/** Fetch a page of a session's history for tail-first lazy loading: `tail` gets the newest N
 *  (initial paint), `before`+`limit` get the N events just older than a seq (scroll-up). Lets a
 *  long transcript open at the latest message instead of replaying its whole history over SSE. */
export const getSessionEventPage = (
  id: string,
  opts: { tail?: number; before?: number; limit?: number; whole?: boolean; signal?: AbortSignal },
): Promise<EventPage> => {
  const qs = new URLSearchParams();
  if (opts.tail != null) qs.set('tail', String(opts.tail));
  if (opts.before != null) qs.set('before', String(opts.before));
  if (opts.limit != null) qs.set('limit', String(opts.limit));
  // Clipped like every page the transcript shows, unless `whole`: Download HTML reads the events
  // unclipped, since a saved file cannot fetch a card's full payload when it is opened.
  if (!opts.whole) qs.set('maxPayload', String(MAX_EVENT_PAYLOAD));
  return api<EventPage>(`/sessions/${id}/events/page?${qs.toString()}`, { signal: opts.signal });
};

/** A page read from the middle of a transcript (`around=` or `after=`), with a cursor each way:
 *  `before` is what to pass as `before=` for the page older than this one, `after` what to pass as
 *  `after=` for the page newer. Null when that direction has nothing more — an `after` of null means
 *  the page reaches the session's latest event. */
export interface TranscriptWindowPage extends EventPage {
  before: number | null;
  after: number | null;
}

/** The record or timeline target a page was read around, and where it resolved to in the transcript. */
export interface TranscriptAroundAnchor {
  kind: 'turn' | 'event' | 'tool_call' | 'marker' | 'timestamp';
  id: string;
  seq: number | null;
  afterSeq?: TimelineMarkerPlacement;
  at?: string;
}

/** The page around one record or timeline marker/timestamp, and where it resolved to. */
export interface TranscriptAroundPage extends TranscriptWindowPage {
  anchor: TranscriptAroundAnchor;
}

/** The page of a session's history around one record — a turn, an event or a tool call, named by
 *  its id in either spelling — for a link that opens the session at that record
 *  (lib/transcriptDeepLink). 404 when it is not a record of this session. */
export const getSessionEventPageAround = (
  id: string,
  recordId: string,
  opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<TranscriptAroundPage> => {
  const qs = new URLSearchParams({ around: recordId, maxPayload: String(MAX_EVENT_PAYLOAD) });
  if (opts.limit != null) qs.set('limit', String(opts.limit));
  return api<TranscriptAroundPage>(`/sessions/${id}/events/page?${qs.toString()}`, { signal: opts.signal });
};

/** The page just newer than a seq — how a window opened at a record pages back down to the latest
 *  message, the mirror of `before`. */
export const getSessionEventPageAfter = (
  id: string,
  after: number,
  opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<TranscriptWindowPage> => {
  const qs = new URLSearchParams({ after: String(after), maxPayload: String(MAX_EVENT_PAYLOAD) });
  if (opts.limit != null) qs.set('limit', String(opts.limit));
  return api<TranscriptWindowPage>(`/sessions/${id}/events/page?${qs.toString()}`, { signal: opts.signal });
};

/** The session's permission-mode changes recorded just before the one numbered `before` (its `seq`), oldest first:
 *  the page older than the newest ones its detail carries, read as the transcript pages back. */
export const getSessionPermissionModeChanges = (
  id: string,
  opts: { before?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<SessionPermissionModeChangePage> => {
  const qs = new URLSearchParams();
  if (opts.before != null) qs.set('before', String(opts.before));
  if (opts.limit != null) qs.set('limit', String(opts.limit));
  return api<SessionPermissionModeChangePage>(`/sessions/${id}/permission-mode-changes?${qs.toString()}`, { signal: opts.signal });
};

/** The untrimmed payload of one event, fetched when the user expands a card that arrived
 *  `truncated` — so a big Read/Write body costs a request only if someone actually opens it. */
export const getSessionEventFull = (id: string, seq: number): Promise<EventPageEvent> =>
  api<EventPageEvent>(`/sessions/${id}/events/${seq}/full`);

/** The directory probe relay (docs/first-workspace-contract.md §2): ask what is at a path on a machine,
 *  and read the answer the runner sends back with a later heartbeat. One question per machine. */
export const askDirProbe = (runnerId: string, path: string) =>
  api<{ path: string; status: 'pending' }>(`/runners/${runnerId}/dir-probe`, { method: 'POST', body: { path } });
export const readDirProbe = (runnerId: string, path: string, signal?: AbortSignal) =>
  api<DirProbeAnswer>(`/runners/${runnerId}/dir-probe?path=${encodeURIComponent(path)}`, { signal });

/** The authoritative, complete list of background shells the session ever launched (derived
 *  server-side over ALL persisted events, with output recovered from the workspace's Read polls).
 *  The loaded event window only holds the most recent launches, so the tray merges this with
 *  its live-derived overlay — see mergeBackgroundShells. */
export const getBackgroundShells = (id: string): Promise<BgShell[]> =>
  api<BgShell[]>(`/sessions/${id}/background`);

/** The newest lines of one bg_run job's output (GET /sessions/:id/background/jobs/:jobId/tail, at most 40). */
export const getBackgroundJobTail = (id: string, jobId: string): Promise<BackgroundJobTailResponse> =>
  api<BackgroundJobTailResponse>(`/sessions/${id}/background/jobs/${encodeURIComponent(jobId)}/tail`);

/** The owner's stop of one running bg_run job: its end arrives as the job's terminal report. */
export const stopBackgroundJob = (id: string, jobId: string): Promise<BackgroundJobStopResponse> =>
  api<BackgroundJobStopResponse>(`/sessions/${id}/background/jobs/${encodeURIComponent(jobId)}/stop`, { method: 'POST' });

/** The sandboxes that run for a session, running and stopped (docs/sandbox-design.md §9): 404 while sandboxes are off. */
export const listSandboxes = (sessionId: string): Promise<SandboxView[]> =>
  api<SandboxView[]>(`/sandboxes?runsForSessionId=${encodeURIComponent(sessionId)}`);

/** Stops a running sandbox: its storage is kept and it can be woken (§6). */
export const stopSandbox = (id: string): Promise<SandboxView> =>
  api<SandboxView>(`/sandboxes/${encodeURIComponent(id)}/stop`, { method: 'POST' });

/** Starts a stopped sandbox again, with its previews and their saved start command. */
export const wakeSandbox = (id: string): Promise<SandboxView> =>
  api<SandboxView>(`/sandboxes/${encodeURIComponent(id)}/wake`, { method: 'POST', body: {} });

/** Deletes a sandbox and its storage at once (§6). */
export const deleteSandbox = (id: string): Promise<SandboxView> =>
  api<SandboxView>(`/sandboxes/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** Exposes a port on a sandbox, or changes its visibility (`owner` / `public`). */
export const exposeSandbox = (
  id: string,
  body: { port: number; visibility?: 'owner' | 'public'; publicMinutes?: number; command?: string; cwd?: string },
): Promise<{ preview: SandboxPreviewView }> =>
  api<{ preview: SandboxPreviewView }>(`/sandboxes/${encodeURIComponent(id)}/expose`, { method: 'POST', body });

/** Removes a preview route from a sandbox. */
export const unexposeSandbox = (
  id: string,
  body: { port: number },
): Promise<{ sandboxId: string; port: number; unexposed: true }> =>
  api<{ sandboxId: string; port: number; unexposed: true }>(`/sandboxes/${encodeURIComponent(id)}/unexpose`, {
    method: 'POST',
    body,
  });

/** Mints a short-lived owner-interactive authorization URL (`https://<host>/.orbit/auth?code=...`) for a preview. */
export const grantPreview = (host: string, rt = '/'): Promise<{ authorizationUrl: string }> =>
  api<{ authorizationUrl: string }>('/previews/grant', { method: 'POST', body: { host, rt } });

/** Lists active public preview routes across all accounts (Admin → Sandboxes). */
export const listAdminPublicPreviews = (): Promise<{ previews: AdminPublicPreviewView[] }> =>
  api<{ previews: AdminPublicPreviewView[] }>('/admin/sandboxes/previews');

/** Revokes an active public preview route (Admin → Sandboxes). */
export const revokeAdminPreview = (id: string): Promise<{ id: string; revoked: true }> =>
  api<{ id: string; revoked: true }>(`/admin/sandboxes/previews/${encodeURIComponent(id)}/revoke`, {
    method: 'POST',
    body: {},
  });

export type ServiceState =
  | 'AWAITING_SECRETS'
  | 'PROVISIONING'
  | 'DEPLOYING'
  | 'RUNNING'
  | 'STOPPING'
  | 'STOPPED'
  | 'CRASH_LOOP'
  | 'QUEUED'
  | 'FAILED'
  | 'DELETED';

export interface ServiceSecretStatus {
  /** The component that gets it, and no other. */
  component: string;
  name: string;
  set: boolean;
}

export interface ServiceSecretMetadata {
  id: string;
  component: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

/** One program of an app. Its secrets are names and set or missing, never values. */
export interface ServiceComponentView {
  name: string;
  preset: 'postgres' | null;
  /** This one has the app's address. The others are reached from inside the app alone. */
  hasUrl: boolean;
  sourceKind: 'SANDBOX' | 'IMAGE';
  imageRef: string | null;
  port: number;
  environment: Record<string, string>;
  secrets: { name: string; required: boolean; set: boolean }[];
  /** Names Orbit sets itself, such as DATABASE_URL. */
  setByOrbit: string[];
  /** Paths its image declares that are not kept, each with the reason. */
  notKept: { path: string; reason: string }[];
  /** Null while the app is not up, or the component is still starting. */
  health: 'HEALTHY' | 'UNHEALTHY' | null;
  healthDetail: string | null;
}

export interface ServiceRestoreView {
  id: string;
  kind: 'RESTORE' | 'TEST';
  state: 'RUNNING' | 'DONE' | 'FAILED';
  backupId: string;
  /** The moment asked for, when it was not a copy. */
  targetAt: string | null;
  /** The copy to restore to undo this one, for 7 days. */
  undoBackupId: string | null;
  failure: string | null;
  startedAt: string;
  endedAt: string | null;
}

/** The copies outside the cluster. `OFF`: this server makes none, and then no app may be public with no end. */
export interface ServiceBackupView {
  state: 'OFF' | 'NOTHING_TO_BACK_UP' | 'WAITING' | 'OK' | 'LATE';
  lastGoodAt: string | null;
  lastFailure: { at: string; reason: string } | null;
  /** The log of the app's database, or null when it has none. Every change up to `completeUntil` is saved. */
  database: { state: 'WAITING' | 'OK' | 'LATE'; completeUntil: string | null; lastFailure: { at: string; reason: string } | null } | null;
  restore: ServiceRestoreView | null;
  /** The newest weekly test. */
  restoreTest: ServiceRestoreView | null;
}

export type RestoreUndoOffer = 'offers' | 'withholds' | 'unknown';

export interface ServiceBackupList {
  /** The stretches of time the database can be brought back to any moment of, newest first. */
  moments: { from: string; to: string }[];
  /** Newest first. */
  backups: { id: string; kind: 'HOURLY' | 'BEFORE_RESTORE'; dataAt: string; folders: { name: string; files: number; bytes: number }[] }[];
  /** Whether a restore would copy the live disk first; read with this list when the restore dialog opens. */
  restoreUndoOffer: RestoreUndoOffer;
}

export interface ServiceView {
  id: string;
  name: string;
  purpose: string | null;
  state: ServiceState;
  /** The app's programs. The fields below describe the one with the URL. */
  components: ServiceComponentView[];
  /** Variables and secrets changed since the app started, which wait for its next start. */
  pendingChanges: { component: string; kind: 'environment' | 'secret'; name: string }[];
  url: string | null;
  port: number;
  visibility: 'owner' | 'public';
  publicUntil: string | null;
  /** Public until the owner turns it off: `publicUntil` is null. */
  publicUntilTurnedOff: boolean;
  /** An administrator revoked public access: only they can allow it again. */
  publicBlocked: boolean;
  pendingPublicApproval: boolean;
  backup: ServiceBackupView;
  sourceKind: 'SANDBOX' | 'IMAGE';
  sourceSandboxId: string | null;
  imageRef: string | null;
  imageDigest: string | null;
  command: string;
  healthPath: string | null;
  cpuMillis: number;
  memoryMiB: number;
  diskGiB: number;
  /** The disk as last read while the app ran. Null before that. */
  disk: { totalBytes: number; usedBytes: number; freeBytes: number; low: boolean; largestFolder: string | null; measuredAt: string } | null;
  requiredSecrets: string[];
  secrets: ServiceSecretStatus[];
  currentReleaseId: string | null;
  /** What a deploy keeps. One not mounted was left out of a later deploy: its data stays on the disk. */
  folders: { name: string; path: string; component: string; mounted: boolean; fromImage: boolean; usedBytes: number | null }[];
  /** The version that is live, or was before the app stopped. `changed`: the components it brought new code for. */
  currentRelease: { sequence: number; liveAt: string | null; changed: string[] } | null;
  /** The version being deployed. Null at a start, a restart or a restore, which keep the version. */
  nextRelease: { sequence: number } | null;
  /** The version a person can return to: its code, over the data as it is now. */
  previousRelease: { sequence: number; imageRef: string | null; sourceSandboxId: string | null; command: string; liveAt: string | null; changed: string[] } | null;
  /** Set when the last deploy failed and the app went back to the release before it. */
  lastDeployFailure: { sequence: number; failure: string | null; at: string | null; changed: string[] } | null;
  crashCount: number;
  /** Whether the app answers its health check; null while it is not meant to be up. */
  health: 'HEALTHY' | 'UNHEALTHY' | null;
  healthDetail: string | null;
  unhealthySince: string | null;
  /** When Orbit next tries by itself to start an app that keeps failing. */
  nextRetryAt: string | null;
  /** Orbit is bringing back a release that was live, not starting one that never was. */
  recovering: boolean;
  /** Whether a restore is allowed now; matches what the restore endpoint accepts before caller checks. */
  canRestore: boolean;
  stopReason: string | null;
  /** With `stopReason` PLAN_NOT_STARTED, when the team had a plan before and it had ended. */
  planEnded?: true;
  failure: string | null;
  createdBySessionId: string | null;
  runStartedAt: string | null;
  lastHealthyAt: string | null;
  stoppedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceLogsResult {
  startOffset: number;
  nextOffset: number;
  oldestOffset: number;
  endOffset: number;
  truncated: boolean;
  hasMore: boolean;
  data: string;
}

export const listServices = (): Promise<ServiceView[]> => api<ServiceView[]>('/services');

export const getService = (id: string): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}`);

export const getServiceLogs = (
  id: string,
  params?: { component?: string; offset?: number; tail?: number; tailBytes?: number; limit?: number },
): Promise<ServiceLogsResult> => {
  const query = new URLSearchParams();
  if (params?.component !== undefined) query.set('component', params.component);
  if (params?.offset !== undefined) query.set('offset', String(params.offset));
  if (params?.tail !== undefined) query.set('tail', String(params.tail));
  if (params?.tailBytes !== undefined) query.set('tailBytes', String(params.tailBytes));
  if (params?.limit !== undefined) query.set('limit', String(params.limit));
  const qs = query.toString();
  return api<ServiceLogsResult>(`/services/${encodeURIComponent(id)}/logs${qs ? `?${qs}` : ''}`);
};

export const startService = (id: string): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}/start`, { method: 'POST', body: {} });

export const stopService = (id: string): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}/stop`, { method: 'POST', body: {} });

export const restartService = (id: string): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}/restart`, { method: 'POST', body: {} });

export const rollbackService = (id: string): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}/rollback`, { method: 'POST', body: {} });

export const deleteService = (id: string): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const listServiceBackups = (id: string): Promise<ServiceBackupList> =>
  api<ServiceBackupList>(`/services/${encodeURIComponent(id)}/backups`);

/** Replaces the app's data with a copy, or with its data at a moment. The version stays. */
export const restoreService = (id: string, to: { backupId: string } | { at: string }): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}/restore`, { method: 'POST', body: to });

/** `diskGiB` is the size the disk is to have. */
export const growServiceDisk = (id: string, diskGiB: number): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}/disk`, { method: 'POST', body: { diskGiB } });

/** Every variable of the component: one left out is removed. */
export const setServiceEnvironment = (id: string, component: string, environment: Record<string, string>): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}/components/${encodeURIComponent(component)}/environment`, {
    method: 'PUT',
    body: { environment },
  });

export const setServiceVisibility = (
  id: string,
  visibility: 'owner' | 'public',
  untilTurnedOff = false,
): Promise<ServiceView> =>
  api<ServiceView>(`/services/${encodeURIComponent(id)}/visibility`, {
    method: 'POST',
    body: untilTurnedOff ? { visibility, untilTurnedOff } : { visibility },
  });

export const listServiceSecrets = (id: string): Promise<ServiceSecretMetadata[]> =>
  api<ServiceSecretMetadata[]>(`/services/${encodeURIComponent(id)}/secrets`);

export const putServiceSecret = (id: string, component: string, name: string, value: string): Promise<ServiceSecretMetadata> =>
  api<ServiceSecretMetadata>(`/services/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}?component=${encodeURIComponent(component)}`, {
    method: 'PUT',
    body: { value },
  });

export const deleteServiceSecret = (id: string, component: string, name: string): Promise<{ deleted: boolean }> =>
  api<{ deleted: boolean }>(`/services/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}?component=${encodeURIComponent(component)}`, {
    method: 'DELETE',
  });

export const serviceUsage = (): Promise<SandboxUsageView> =>
  api<SandboxUsageView>(`/services/usage?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`);

export const listAdminServiceRoutes = (): Promise<{ routes: AdminPublicServiceRouteView[] }> =>
  api<{ routes: AdminPublicServiceRouteView[] }>('/admin/services/routes');

export const revokeAdminServiceRoute = (id: string): Promise<{ id: string; revoked: true }> =>
  api<{ id: string; revoked: true }>(`/admin/services/routes/${encodeURIComponent(id)}/revoke`, {
    method: 'POST',
    body: {},
  });

/** Lets the owner make an app public again after a revoke (Admin → Apps). */
export const allowAdminServiceRoute = (id: string): Promise<{ id: string; allowed: true }> =>
  api<{ id: string; allowed: true }>(`/admin/services/routes/${encodeURIComponent(id)}/allow`, {
    method: 'POST',
    body: {},
  });

/** Every sandbox the account has had, newest first, a deleted one included (Settings → Sandboxes, §9). */
export const listAccountSandboxes = (): Promise<AccountSandboxView[]> => api<AccountSandboxView[]>('/sandboxes/account');

/** One page of the account's sandboxes (or `?scope=active` / `?month=YYYY-MM`), with total count and per-row core-hours (§9). */
export const listAccountSandboxesPage = async (params?: {
  cursor?: string | null;
  limit?: number;
  scope?: 'all' | 'active';
  month?: string;
  kind?: SandboxKind;
}): Promise<AccountSandboxPage> => {
  const query = new URLSearchParams();
  if (params?.cursor) query.set('cursor', params.cursor);
  if (params?.limit !== undefined) query.set('limit', String(params.limit));
  if (params?.scope) query.set('scope', params.scope);
  if (params?.month) query.set('month', params.month);
  if (params?.kind) query.set('kind', params.kind);
  const qs = query.toString();
  const page = await api<AccountSandboxPage>(`/sandboxes/account/page${qs ? `?${qs}` : ''}`);
  // An older apiserver ignores `kind` and answers every type: never those rows, or their count, as one type's.
  if (params?.kind && page.kind !== params.kind) throw new Error('This server cannot list one type of sandbox.');
  return page;
};

/** One sandbox's history, oldest first: created, each stop and wake, a failure, its delete (§9). */
export const sandboxHistory = (id: string): Promise<SandboxEventView[]> =>
  api<SandboxEventView[]>(`/sandboxes/${encodeURIComponent(id)}/history`);

/** The account's core-hours, per calendar month, per day and per sandbox (§9): days and months in this browser's time zone. */
export const sandboxUsage = (): Promise<SandboxUsageView> =>
  api<SandboxUsageView>(`/sandboxes/usage?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`);

/** The session's SubAgent runs, oldest first: what each `delegate` block shows beside its call. */
export const getSessionSubagents = (id: string): Promise<SubagentRunView[]> =>
  api<SubagentRunView[]>(`/sessions/${id}/subagents`);

/** Stop a queued or running SubAgent run of this session. */
export const stopSubagentRun = (id: string, runId: string): Promise<SubagentRunUpdateResponse> =>
  api<SubagentRunUpdateResponse>(`/sessions/${id}/subagents/${runId}/stop`, { method: 'POST', body: {} });

/** The session's Orbit workflows, oldest first: what each `mcp__orbit__workflow` block shows beside its call. */
export const getSessionWorkflows = (id: string): Promise<WorkflowRunView[]> =>
  api<WorkflowRunView[]>(`/sessions/${id}/workflows`);

/** The routing report's SubAgents and Workflows views (docs/subagent-design.md §7): runs since `since`, of one Agent's
 *  sessions or of all of them. */
export const getSubagentRoutingReport = (opts: { since?: string; agentId?: string }): Promise<SubagentRoutingReport> => {
  const qs = new URLSearchParams();
  if (opts.since) qs.set('since', opts.since);
  if (opts.agentId) qs.set('agentId', opts.agentId);
  const query = qs.toString();
  return api<SubagentRoutingReport>(`/tasks/model-routing/report/subagents${query ? `?${query}` : ''}`);
};

/** The task runs' routing report (`GET /tasks/model-routing/report`), of which Settings → Model routing reads how many
 *  first runs went to a subscription behind pace (docs/model-routing-design.md §6.1): runs since `since`, of one Agent
 *  or of all of them. */
export const getTaskRoutingReport = (opts: { since?: string; agentId?: string }): Promise<{ quotaPaceRuns: number }> => {
  const qs = new URLSearchParams();
  if (opts.since) qs.set('since', opts.since);
  if (opts.agentId) qs.set('agentId', opts.agentId);
  const query = qs.toString();
  return api<{ quotaPaceRuns: number }>(`/tasks/model-routing/report${query ? `?${query}` : ''}`);
};

// ── Interactive sessions (Route B) ──

/** Start a long-lived interactive session. Pick a workspace (its machine + project dir
 *  is derived server-side) and/or pin a runner; the first message seeds the prompt. */
export const createInteractiveSession = (body: {
  prompt: string;
  /** In a team, who sees it: `PRIVATE` is this person alone. Omitted is their own setting there. */
  visibility?: 'PRIVATE' | 'TEAM';
  assignedRunnerId?: string;
  workspaceId?: string;
  /** The engine picked on the New Session screen — the CLI the session runs on for good: `claude`,
   *  `codex`, `kimi`, `antigravity`, `opencode` or `dsh` (docs/provider-engine-contract.md §6.1). */
  engine?: string;
  /** The credential picked for it: the engine's own sign-in (its name), `opencode` for OpenCode's
   *  own configuration, one of the caller's account pools or keys. It has to be one the engine runs
   *  (PROVIDER_ENGINE_INCOMPATIBLE otherwise). Omitting both inherits the workspace's last pair, which
   *  is the historical behaviour. */
  provider?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  /** Start the session in Claude Code's fast lane (`/fast`). Omitted → off. */
  fastMode?: boolean;
  /** Which of the runner's Codex accounts the session runs on (`default` or a slot id), picked on
   *  the New Session screen — which pins it there. Omitted is Automatic, or the workspace's account. */
  codexAccount?: string;
  /** The same for a session on the built-in Claude engine: one of the runner's Claude accounts. */
  claudeAccount?: string;
  /** The same again for the built-in Antigravity engine: one of the runner's Google accounts. */
  antigravityAccount?: string;
  /** The same again for the built-in Kimi engine: one of the runner's Kimi Code accounts. */
  kimiAccount?: string;
  /** The same again for Cursor CLI on its own sign-in: one of the runner's Cursor CLI accounts. */
  cursorAccount?: string;
  /** Ids of images uploaded unscoped on the compose page; the server scopes them to the
   *  new session and links them to its seeded first turn. */
  attachmentIds?: string[];
  /** Compose from a `!cmd` draft: the server seeds the first turn as a shell command
   *  (run on the runner, bypassing claude) instead of a normal message. */
  shell?: boolean;
  /** Composed on a folder's page: the session starts filed in that folder, which has to be one of
   *  `workspaceId`'s (docs/session-folders-move-design.md §3.2). */
  folderId?: string;
  /** Instead of `workspaceId`, on `assignedRunnerId`: the folder of a workspace this session makes, in
   *  the transaction that creates it (docs/first-workspace-contract.md §3). */
  newWorkspace?: NewWorkspaceRequest;
  /** Prompt optimizer (D2): the opening message is still exactly what Use put in the box. */
  skipTranslation?: true;
  optimizedTranslation?: string;
  /** This request's own key: a repeat with the same one answers with the session the first made (migration 1730),
   *  so the composer's Retry of a first message whose answer was lost opens no second session. */
  clientRequestId?: string;
  /** A free-model trial session (board free-model-trial/01): OpenCode's own provider on `model`, one of the free
   *  models. Refused (FreeTrialCreateRefusal) when the owner is not offered the trial. */
  freeTrial?: true;
  /** With `freeTrial`: the free-model card's press, which accepts the trial for the account. */
  freeTrialConsent?: true;
}, signal?: AbortSignal) =>
  api<{ id: string; workspaceId?: string | null; assignedRunnerId?: string | null }>('/sessions', {
    method: 'POST',
    signal,
    body: {
      ...body,
      // Shell-launched sessions get a `$ …` title so they read as a command in the list. A
      // normal session sends NO title, so the server immediately uses a prompt-derived fallback
      // and may improve it asynchronously; an explicit title would suppress that naming.
      title: body.shell ? `$ ${body.prompt.trim()}`.slice(0, 80) : undefined,
    },
  });

/** Start the server-owned repair conversation for a merge recovery. */
export const createMergeRepairSession = (sessionId: string, preparePR = false) =>
  api<MergeRepairSession>(`/sessions/${sessionId}/merge-repair`, {
    method: 'POST',
    body: preparePR ? { preparePR: true } : {},
  });

/** Import a local Claude Code transcript as a session of a workspace — the workspace-settings
 *  entry for `orbit session import`. The runner locates the transcript on its own disk, replays
 *  it into Orbit, and resumes the conversation when the next message is sent. The create answers
 *  before any of that happened, so callers poll for the replay (events) or the failure. */
export const importClaudeSession = (body: { claudeSessionId: string; workspaceId: string }) =>
  api<{ id: string; status?: string; title?: string }>('/sessions/import', {
    method: 'POST',
    body,
  });

/** One local Claude Code transcript a runner reported for a directory. */
export interface ClaudeHistoryTranscriptInfo {
  claudeSessionId: string;
  title?: string;
  lastActiveAt: string;
  messages: number;
}

/** What one runner holds under one directory: the counts the offer states, and the transcripts
 *  themselves newest first — so the first is the conversation the user is in the middle of. */
export interface ClaudeHistoryResult {
  workDir: string;
  windowDays: number;
  conversations: number;
  bytes: number;
  events: number;
  transcripts: ClaudeHistoryTranscriptInfo[];
  error?: string;
}

/** The relay's state for the path that was asked about. `result` is null until the runner answers
 *  — and stays null for a path other than the one asked about, so an answer about a directory the
 *  user has since retyped can never be read as the verdict on the one in the field now. */
export interface ClaudeHistoryState {
  workDir: string;
  status: string;
  requestedAt: string | null;
  result: ClaudeHistoryResult | null;
}

/** Ask a runner what local Claude Code conversations already sit under a directory. Only the
 *  runner can see `~/.claude/projects`, so this is a question put on its next heartbeat rather
 *  than a lookup: `getClaudeHistory` is where the answer arrives. */
export const askClaudeHistory = (runnerId: string, workDir: string) =>
  api<{ workDir: string; status: string }>(`/runners/${runnerId}/claude-history`, {
    method: 'POST',
    body: { workDir },
  });

export const getClaudeHistory = (runnerId: string, workDir: string) =>
  api<ClaudeHistoryState>(
    `/runners/${runnerId}/claude-history?workDir=${encodeURIComponent(workDir)}`,
  );

/** Import a directory's conversations into a workspace that now exists. Answers once the rows are
 *  created; the runner replays each transcript on its own, so the workspace is usable at once. */
export const importClaudeHistory = (body: {
  workspaceId: string;
  transcripts: { claudeSessionId: string; title?: string }[];
}) =>
  api<{
    imported: number;
    sessionIds: string[];
    skipped: { claudeSessionId: string; reason: string }[];
  }>('/sessions/import-batch', { method: 'POST', body });

/** How many of a workspace's sessions came in as imported transcripts, and the way to take them
 *  all back out again — the promise the import warning makes. */
export const countImportedSessions = (workspaceId: string) =>
  api<{ count: number }>(`/sessions/imported?workspaceId=${encodeURIComponent(workspaceId)}`);

export const removeImportedSessions = (workspaceId: string) =>
  api<{ removed: number; requested: number }>('/sessions/remove-imported', {
    method: 'POST',
    body: { workspaceId },
  });

/** Send the next user message to a live interactive session. The returned turnId identifies
 *  it, e.g. to withdraw it with cancelQueuedTurn. `attachmentIds` are ids of images already
 *  uploaded via uploadAttachment, sent alongside the text.
 *
 *  The response's `kind` is what the server filed it as, which is not what was asked for: a
 *  message sent while a turn is running becomes a `steer` — written into that turn instead of
 *  queued behind it — and a steer is neither withdrawable nor waiting. See lib/steerDelivery.
 *  `placement` is the server's row-locked answer to whether this specific turn was accepted as
 *  the next executable, queued behind an earlier one, or steered into the running one. New Web is deployed only after every API replica supports this required receipt;
 *  silently guessing across version skew would reintroduce the race. */
/**
 * Prompt optimizer (D2, @orbit/shared prompt-optimizer.ts): what a send of the unedited optimized text adds to
 * its body. With a reading copy (Translation on), the box holds the owner-language text and the send carries the
 * optimizer's agent-language prompt as its translation; without one, the text goes as written.
 */
export type OptimizedSend = { skipTranslation: true } | { optimizedTranslation: string };

export interface SendTurnResponse {
  turnId: string;
  seq: number;
  kind: ConversationTurnKind;
  placement: SessionTurnPlacement;
  targetTurnId?: string;
  /** Settings › Translation: TRANSLATING when the message is held to be translated first. */
  translation?: TurnTranslation;
}

export const sendTurn = (
  sessionId: string,
  content: string,
  attachmentIds?: string[],
  kind?: 'message' | 'shell',
  /** Only "queue for next turn" (⌥Enter, a held Send) names one. Left out, the server places the
   *  message: into the running turn, behind what waits, or into the turn that is starting. */
  intent?: SessionTurnIntent,
  clientTurnId: string = uuid(),
  /** Prompt optimizer (D2): the text is still exactly what Use put in the box, so the server sends it
   *  as written or with the optimizer's own translation. Absent for anything else. */
  optimized?: OptimizedSend,
  /** Ends the request: the composer gives up on an answer after SEND_ANSWER_TIMEOUT_MS. */
  signal?: AbortSignal,
  /** Page context riding beside the words (e.g. `{ wikiContext }`, `{ driveContext }`). */
  extra?: Record<string, unknown>,
) =>
  api<SendTurnResponse>(`/sessions/${encodeURIComponent(sessionId)}/turns/current-work-routing`, {
    method: 'POST',
    body: {
      clientTurnId,
      content,
      ...(intent ? { intent } : {}),
      ...(attachmentIds?.length ? { attachmentIds } : {}),
      ...(kind === 'shell' ? { kind } : {}),
      ...optimized,
      ...extra,
    },
    signal,
  });

/** Upload one image to the control plane (multipart/form-data — the shared `api` helper
 *  only does JSON). With `sessionId` the blob is scoped to that session (live/resume turns);
 *  omitted (composing a new session) it's uploaded unscoped and the create call scopes it.
 *  Returns the new attachment id; reference it via createInteractiveSession/sendTurn/resume. */
export const uploadAttachment = async (
  file: File,
  sessionId?: string,
  taskId?: string,
  headers?: Record<string, string>,
): Promise<{ id: string }> => {
  const form = new FormData();
  form.append('file', file);
  // A blob belongs to a conversation OR to the work; the server refuses both together. With
  // `taskId` it becomes one of that task's inputs — copied into every run of it — rather than
  // an image in one session's transcript.
  const qs = sessionId
    ? `?sessionId=${encodeURIComponent(sessionId)}`
    : taskId ? `?taskId=${encodeURIComponent(taskId)}` : '';
  const res = await authedFetch(`/api/attachments${qs}`, {
    method: 'POST',
    // No content-type header: the browser sets the multipart boundary itself.
    headers,
    body: form,
  });
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({ message: res.statusText }))) as { message?: string };
    throw new Error(msg.message || res.statusText);
  }
  return (await res.json()) as { id: string };
};

/**
 * The images of an Ask, kept in the person's own account whichever one the tab is in: an Ask is theirs, not the team's
 * they ask it in (docs/team-design.md §7.1).
 */
export const uploadOwnAttachment = (file: File): Promise<{ id: string }> =>
  uploadAttachment(file, undefined, undefined, pinnedHeaders(tokenUserId()));
export const fetchOwnAttachmentObjectUrl = async (id: string): Promise<string> => {
  const res = await authedFetch(`/api/attachments/${encodeURIComponent(id)}`, { headers: pinnedHeaders(tokenUserId()) });
  return userFileUrl(await attachmentBlob(res, id));
};

/** Remove one of a task's input files. Task inputs only — the server refuses a transcript's
 *  image, because a sent message is a record. Runs already dispatched keep their own copies, so
 *  this changes what future runs are given. */
export const deleteAttachment = async (id: string): Promise<void> => {
  const res = await authedFetch(`/api/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({ message: res.statusText }))) as { message?: string };
    throw new Error(msg.message || res.statusText);
  }
};

/** The bytes a read of attachment `id` came back with, as a blob. */
async function attachmentBlob(res: Response, id: string): Promise<Blob> {
  if (res.status === 410) {
    const body = (await res.json().catch(() => null)) as { expiredAt?: unknown } | null;
    throw new ExpiredAttachmentError(typeof body?.expiredAt === 'string' ? body.expiredAt : null);
  }
  if (!res.ok) throw new Error(`attachment ${id}: ${res.status}`);
  return res.blob();
}

/** An attachment's bytes along with the Content-Type and filename headers the server sent. */
export interface FetchedAttachment {
  blob: Blob;
  /** Bare media type from Content-Type (before inertObjectUrl replaces non-inline types with octet-stream). */
  mime: string;
  /** File name from Content-Disposition when the server sent one, else null (e.g. inline images/PDFs). */
  fileName: string | null;
}

/** Parse `filename*=UTF-8''…` or `filename="…"` from a Content-Disposition header. */
export function contentDispositionFileName(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*utf-8''([^;\s]+)/i.exec(header);
  if (star?.[1]) {
    try {
      const decoded = decodeURIComponent(star[1].trim());
      if (decoded) return decoded;
    } catch {
      // Malformed percent-encoding: fall back to the ASCII filename parameter.
    }
  }
  const plain = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(header);
  const raw = (plain?.[1] ?? plain?.[2] ?? '').trim();
  return raw || null;
}

/** Fetch an attachment's bytes and response metadata (MIME type and filename) in one request. */
export const fetchAttachment = async (id: string): Promise<FetchedAttachment> => {
  const res = await authedFetch(`/api/attachments/${encodeURIComponent(id)}`);
  const mime = (res.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
  const fileName = contentDispositionFileName(res.headers.get('content-disposition'));
  const blob = await attachmentBlob(res, id);
  return { blob, mime: mime || blob.type.split(';', 1)[0].trim().toLowerCase(), fileName };
};

/** Fetch an attachment's bytes as a blob object URL, for rendering a past turn's image in
 *  the transcript after reload. The download endpoint is bearer-guarded, so an `<img src>`
 *  pointing straight at it would 401 — fetch with the token, then hand back an object URL
 *  the caller must revoke (lib/userFile.ts says what kind: an SVG's is a data: URL). */
export const fetchAttachmentObjectUrl = async (id: string): Promise<string> => {
  const res = await authedFetch(`/api/attachments/${encodeURIComponent(id)}`);
  return userFileUrl(await attachmentBlob(res, id));
};

/** One screenshot of a report in Admin → User feedback, as `fetchAttachmentObjectUrl` hands one back. */
export const fetchUserFeedbackImageUrl = async (feedbackId: string, id: string): Promise<string> => {
  const res = await authedFetch(`/api/admin/user-feedback/${encodeURIComponent(feedbackId)}/images/${encodeURIComponent(id)}`);
  return userFileUrl(await attachmentBlob(res, id));
};

/** A copy of a report's screenshot among the administrator's own files, to go with a new session's first message. */
export const copyUserFeedbackImage = async (feedbackId: string, id: string, name: string): Promise<{ id: string; mime: string; name: string }> => {
  const res = await authedFetch(`/api/admin/user-feedback/${encodeURIComponent(feedbackId)}/images/${encodeURIComponent(id)}`);
  const blob = await attachmentBlob(res, id);
  const file = new File([blob], `${name}.${blob.type.split('/')[1] ?? 'png'}`, { type: blob.type });
  return { ...(await uploadAttachment(file)), mime: file.type, name: file.name };
};

/** A folder bundle a link opens (`GET /attachments/:id/folder`): its files by path, ids public. */
export interface AttachmentFolder {
  id: string;
  name: string | null;
  label: string | null;
  files: { id: string; path: string; mimeType: string; sizeBytes: number; expiredAt: string | null }[];
}

/** The folder a link to `id` opens, or null when it is one file. */
export const fetchAttachmentFolder = async (id: string): Promise<AttachmentFolder | null> =>
  (await api<{ folder: AttachmentFolder | null }>(`/attachments/${encodeURIComponent(id)}/folder`)).folder;

/** Delete a file everywhere this account keeps it, from Settings → Storage. 409 while evidence or a session holds it. */
export const deleteAttachmentEverywhere = (id: string): Promise<void> =>
  api<void>(`/attachments/${encodeURIComponent(id)}/everywhere`, { method: 'DELETE' });

export const fetchSessionArtifactObjectUrl = async (sessionId: string, artifactPath: string): Promise<string> => {
  const res = await authedFetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/artifacts?path=${encodeURIComponent(artifactPath)}`,
  );
  if (!res.ok) throw new Error(`artifact ${artifactPath}: ${res.status}`);
  return userFileUrl(await res.blob());
};

/** Fetch an attachment's bytes as a base64 data URL — used by the HTML export, where the
 *  bytes must be embedded inline (an object URL dies with the page, and the endpoint is
 *  bearer-guarded so a plain `<img src>` in the saved file would 401). */
export const fetchAttachmentDataUrl = async (id: string): Promise<string> => {
  const res = await authedFetch(`/api/attachments/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`attachment ${id}: ${res.status}`);
  const blob = await res.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
};

/** Set the signed-in account's profile photo (`PUT /users/me/avatar`): a square JPEG the page has
 *  already cut and scaled (`squareJpeg` in lib/avatar). Multipart, like `uploadAttachment`.
 *  Answers with the account, whose `avatarUpdatedAt` is then the new photo's version. */
export const setAvatar = async (photo: Blob): Promise<Me> => {
  const form = new FormData();
  form.append('file', photo, 'avatar.jpg');
  const res = await authedFetch('/api/users/me/avatar', { method: 'PUT', body: form });
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({ message: res.statusText }))) as { message?: string };
    throw new Error(msg.message || res.statusText);
  }
  return (await res.json()) as Me;
};

/** A profile photo as a data URL. The endpoints are bearer-guarded, so an `<img src>` pointing at
 *  one would 401; a data URL, unlike an object URL, needs no revoking when it changes. */
const fetchPhotoDataUrl = async (path: string): Promise<string> => {
  const res = await authedFetch(path);
  if (!res.ok) throw new Error(`profile photo: ${res.status}`);
  const blob = await res.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
};

/** The account's profile photo as a data URL. */
export const fetchAvatarDataUrl = (): Promise<string> => fetchPhotoDataUrl('/api/users/me/avatar');

/** Another account's profile photo as a data URL, for Admin → Users (`GET /admin/users/:id/avatar`). */
export const fetchUserAvatarDataUrl = (userId: string): Promise<string> =>
  fetchPhotoDataUrl(`/api/admin/users/${encodeURIComponent(userId)}/avatar`);

/** Withdraw a still-queued message (only works before the runner picks it up). */
export const cancelQueuedTurn = (sessionId: string, turnId: string) =>
  api(`/sessions/${sessionId}/turns/${turnId}`, { method: 'DELETE' });

export const runQueuedSessionNow = (sessionId: string) =>
  api<{ ok: true; turnId: string; alreadyPassed: boolean }>(`/sessions/${sessionId}/run-now`, { method: 'POST' });

/** Start a session Keep Free holds (queuedReason disk_below_floor) although its runner's disk is below the floor. */
export const startSessionAnyway = (sessionId: string) =>
  api<{ ok: true; alreadyWaived: boolean }>(`/sessions/${sessionId}/start-anyway`, { method: 'POST' });

/** Send a message queued for the next turn into the one running now (the tray's Steer). It becomes
 *  the steer it would have been had it been sent that way; with no turn to join, or an engine or
 *  runner that cannot take one, it stays queued and the refusal is CURRENT_WORK_UNAVAILABLE. */
export const steerQueuedTurn = (sessionId: string, turnId: string) =>
  api<{ turnId: string; seq: number; kind: ConversationTurnKind; placement: SessionTurnPlacement; targetTurnId?: string }>(
    `/sessions/${sessionId}/turns/${turnId}/steer`,
    { method: 'POST' },
  );

/** The cards a user turn is drawn as, under the names the runner's echo stores them by (apiserver
 *  `TurnCards`, sessions/turn-cards.ts): a queued row carries the same fields its echo will, each
 *  absent on every turn that is not that card. */
export interface TurnCards {
  /** An exception item's delivery carries the item's own fields beside its words (`OpenItemDeliveryCard`),
   *  read by the same function the runner's echo is read by. Absent on every turn a person typed. */
  openItemDelivery?: OpenItemDeliveryCard;
  /** The owner's answer handed to the coordinator (`OwnerAnswerCard`): which item, and when this
   *  conversation was told. Its words are written for the agent. Absent on every turn a person typed. */
  ownerAnswer?: OwnerAnswerCard;
  /** A fact told to this session — a coordinator told of a committed fact, or a session the answer to
   *  its criteria proposal (`CoordinatorDeliveryCard`): what the line says and when it was sent. Its
   *  words are written for the agent. Absent on every turn a person typed. */
  coordinatorDelivery?: CoordinatorDeliveryCard;
  /** The same for the turn that hands a task's run its brief (`TaskStartCard`): a resumed run's — a
   *  run's opening turn is never listed here. */
  taskStart?: TaskStartCard;
  /** The same for the message telling a coordinator its project was started (`ProjectStartedCard`). */
  projectStarted?: ProjectStartedCard;
  /** A confirmation request handed to this conversation to review, and a reviewer's return handed to
   *  the run (docs/owner-confirmation-review-contract.md §2 D7, §8 B3). Orbit's turns. */
  confirmationReviewRequest?: ConfirmationReviewRequestCard;
  confirmationReturn?: ConfirmationReturnCard;
  /** The owner's answers handed to the reviewer once they confirmed (§7 Q5). Orbit's turn. */
  confirmationAnswers?: ConfirmationAnswersCard;
  /** Five more of Orbit's own turns (docs/mocks/orbit-turn-cards/): Orbit's, never the reader's words. */
  evidenceReview?: EvidenceReviewCard;
  evidenceSendBack?: EvidenceSendBackCard;
  runQuestion?: RunQuestionCard;
  runNotice?: RunNoticeCard;
  taskFailure?: TaskFailureCard;
  /** Another Orbit session's message (`SessionMessageCard`): who sent it, as the runner's echo will
   *  carry it. Its words are that session's, not the reader's. Absent on every turn nobody's session
   *  sent. */
  sessionMessage?: SessionMessageCard;
  /** The outcomes of this session's own requests a reply turn hands back (`SessionReplyCard`), as
   *  the runner's echo will carry them. Absent on every other turn. */
  sessionReplies?: SessionReplyCard[];
  /** The start of the message a Feishu reply was made to: quoted over the words, which stay the sender's bubble. */
  repliedTo?: string;
}

export interface ActiveSessionTurn extends TurnCards {
  turnId: string;
  kind: ConversationTurnKind;
  placement: SessionTurnPlacement;
  content: string;
  createdAt: string;
  targetTurnId?: string;
  delivery?: 'failed' | 'unconfirmed';
  deliveryCode?: string;
  deliveryReason?: string;
  attachments?: { id: string; mimeType: string; name?: string }[];
  /** The control plane wrote this turn itself — an acceptance round, a task's brief, a wake, a
   *  delivery — so nobody typed its words. Absent on every turn somebody sent. */
  authoredByOrbit?: true;
  /** Settings › Translation: the owner's message as typed, and how far its translation got. While
   *  TRANSLATING or FAILED the turn is held and not delivered; `content` is then what they typed. */
  translation?: TurnTranslation;
  /** The session's opening prompt, listed until the runner echoes it: the same message a tab that
   *  created the session drew itself (`initial:<session>`). */
  opening?: true;
}

/** Settings › Translation, a held message whose translation failed (1A): translate it again. */
export const retryTurnTranslation = (sessionId: string, turnId: string) =>
  api<TranslationActionResponse>(`/sessions/${sessionId}/turns/${turnId}/translation/retry`, { method: 'POST' });

/** Settings › Translation, a held message whose translation failed (1A): deliver it untranslated. */
export const sendTurnAsWritten = (sessionId: string, turnId: string) =>
  api<TranslationActionResponse>(`/sessions/${sessionId}/turns/${turnId}/translation/send-as-written`, {
    method: 'POST',
  });

/** Settings › Translation, an agent reply whose translation failed (2A): translate it again. The
 *  result arrives on the stream as a `translation` event for `seq`. */
export const retryReplyTranslation = (sessionId: string, seq: number) =>
  api<ReplyTranslationRetryResponse>(`/sessions/${sessionId}/events/${seq}/translation/retry`, { method: 'POST' });

/** Prompt optimizer (docs/prompt-optimizer-design.md): DeepSeek improves a composer draft. The answer is
 *  a suggestion the composer draws as a card (board frame 4); the box keeps the draft until the owner presses Use.
 *  Refusals: 409 PROMPT_OPTIMIZER_OFF, 404, 400, and 422 PROMPT_OPTIMIZATION_FAILED (frame 6). */
export const optimizePrompt = (body: PromptOptimizationRequest, signal?: AbortSignal) =>
  api<PromptOptimization>('/prompt-optimizations', { method: 'POST', body, signal });

/** Opt into active PENDING/IN_FLIGHT turns not represented by the transcript yet — restores
 *  bubbles on reopen and bridges the dequeue-to-first-event gap. The unqualified endpoint keeps
 *  its PENDING-only response for older native clients. Placement distinguishes the accepted head,
 *  queued successors and steers. Placement is the server-owned fact. */
export const listQueuedTurns = (sessionId: string) =>
  api<ActiveSessionTurn[]>(`/sessions/${sessionId}/turns?view=active`);

/** Revive an ended session with a new message: the runner --resumes claude's
 *  existing context. Requires the session's runner to be online. `config` re-applies
 *  mode/model/effort changes made while ended (omitted fields keep the prior value).
 *  `kind: 'shell'` revives via a `!cmd` shell turn (run on the runner, output buffered
 *  for the next message) instead of a normal prompt — claude still --resumes and idles.
 *  A true terminal revive is accepted; if the session became live before the request landed,
 *  kind/placement carry sendTurn's required row-locked decision. */
export const resumeSession = (
  sessionId: string,
  content: string,
  config?: {
    model?: string;
    permissionMode?: string;
    effort?: string;
    fastMode?: boolean;
    provider?: string;
    /** As updateSessionConfig's: the account of the engine `provider` moves the session onto. */
    account?: string;
  },
  attachmentIds?: string[],
  kind?: 'message' | 'shell',
  clientTurnId: string = uuid(),
  /** The run this send AUTHORISES STOPPING, named by its public id — never sent unprompted.
   *  Only `TASK_RUN_PROVIDER_SWITCH_CONFIRMATION_REQUIRED` asks for one, and only the person
   *  answering that question supplies it (see `lib/taskRunHandoff.ts#stopSessionIdFor`). */
  stopSessionId?: string,
  /** As sendTurn's: the text is still exactly what the optimizer's Use put in the box (D2). */
  optimized?: OptimizedSend,
  /** As sendTurn's. */
  signal?: AbortSignal,
) =>
  api<{
    turnId: string;
    seq: number;
    kind: ConversationTurnKind;
    placement: SessionTurnPlacement;
    /** Present when the message did NOT land in `sessionId`: this task had moved on to another
     *  run, and the server delivered it there instead of refusing it. Its absence is the
     *  ordinary resume, so an older server reads exactly as it always did. See
     *  `docs/session-message-routing-contract.md` §2.1. */
    routedToSessionId?: string;
    /** Settings › Translation: TRANSLATING when the message is held to be translated first. */
    translation?: TurnTranslation;
  }>(`/sessions/${sessionId}/resume`, {
    method: 'POST',
    body: {
      clientTurnId,
      content,
      ...config,
      ...(attachmentIds?.length ? { attachmentIds } : {}),
      ...(kind === 'shell' ? { kind } : {}),
      ...(stopSessionId ? { stopSessionId } : {}),
      ...optimized,
    },
    signal,
  });

export interface ApprovalInfo extends Pick<SharedApprovalInfo, 'createdProject' | 'childSession' | 'decider' | 'sessionTitle' | 'requestedById'> {
  id: string;
  sessionId: string;
  toolName: string;
  input: unknown;
  toolUseId?: string;
  /** The runner-hosted job reading this card, when the ask came from one rather than from the turn
   *  it names (`shared/dto.ts`): the reader that outlives the turn, and what the local
   *  "is this still a question" predicate below reads against `Session.runningBgShells`. */
  backgroundJobId?: string;
  /** The SubAgent run that asked this under the session (`shared/dto.ts`); its `toolUseId` is then the child's
   *  call as the transcript writes it. */
  subagentRunId?: string;
  status: 'PENDING' | 'ALLOWED' | 'DENIED';
  message?: string;
  createdAt: string;
  decidedAt?: string;
  /** Settings › Translation (3A): what the card shows, in the owner's language. Absent until the
   *  server has translated it, and whenever translation is off. */
  translation?: ApprovalTranslation;
}

/** Pending (default) tool-permission approvals awaiting a human allow/deny. */
export const listApprovals = (sessionId: string, status = 'PENDING', toolName?: string) =>
  api<ApprovalInfo[]>(`/sessions/${sessionId}/approvals?status=${status}${toolName ? `&toolName=${encodeURIComponent(toolName)}` : ''}`);

/** Every AskUserQuestion card of the session, decided or not: an answered question's record shows
 *  the questions as its card did, in the owner's language (`translation`). */
export const listQuestionApprovals = (sessionId: string) =>
  api<ApprovalInfo[]>(`/sessions/${sessionId}/approvals?toolName=AskUserQuestion`);

/** A claude permission rule so future "same kind" calls are auto-allowed
 *  (mirrors PermissionRule in @orbit/shared). */
export interface PermissionRule {
  toolName: string;
  ruleContent?: string;
}

/** A standing "always allow" grant on a workspace — one of these rules, kept, so every
 *  session of that workspace starts with it instead of asking again. */
export interface WorkspacePermissionRuleInfo {
  id: string;
  toolName: string;
  /** '' = every call to that tool. */
  ruleContent: string;
  createdAt: string;
}

/** Revoke a standing grant. The workspace's sessions ask about that call again from their
 *  next dispatch on; a session already running keeps what its runtime was started with. */
export const revokeWorkspacePermissionRule = (workspaceId: string, ruleId: string) =>
  api(`/workspaces/${workspaceId}/permission-rules/${ruleId}`, { method: 'DELETE' });

/** Allow or deny a pending tool-permission approval; the runner's long-poll
 *  delivers the decision back to claude's --permission-prompt-tool. For an
 *  AskUserQuestion, `answers` (question text → picked labels) rides along an allow.
 *  `rememberRules` (on an allow) auto-allows the same kinds of call for the session.
 *  `startAfterCreate` is the single-task card's Create and start, sent only when chosen, so
 *  every other answer's body is what it always was. `sendAsWritten` is Settings › Translation's
 *  "Send as written" after a 422 TRANSLATION_FAILED, sent the same way. */
export const decideApproval = (
  sessionId: string,
  approvalId: string,
  behavior: 'allow' | 'deny',
  message?: string,
  answers?: Record<string, string[]>,
  rememberRules?: PermissionRule[],
  startAfterCreate?: boolean,
  sendAsWritten?: boolean,
  /** The hooks trust card's Use Bypass for this session: a deny that also moves the session to Bypass. */
  useBypass?: boolean,
) =>
  api<ApprovalInfo>(`/sessions/${sessionId}/approvals/${approvalId}/decision`, {
    method: 'POST',
    body: {
      behavior,
      message,
      answers,
      rememberRules,
      ...(startAfterCreate ? { startAfterCreate: true } : {}),
      ...(sendAsWritten ? { sendAsWritten: true } : {}),
      ...(useBypass ? { useBypass: true } : {}),
    },
  });

/** The same by the approval's own id, for one listed as waiting on this person (`GET /account/approvals`): its
 *  conversation may be one they do not see. */
export const decideWaitingApproval = (
  approvalId: string,
  decision: {
    behavior: 'allow' | 'deny';
    message?: string;
    answers?: Record<string, string[]>;
    rememberRules?: PermissionRule[];
    startAfterCreate?: boolean;
    sendAsWritten?: boolean;
  },
) => api<ApprovalInfo>(`/account/approvals/${encodeURIComponent(approvalId)}/decision`, { method: 'POST', body: decision });

/** Change a live session's model, permission mode, effort, fast mode and/or provider — mid-turn
 *  included. Model, permission mode and effort are handed to the running engine over its control
 *  channel and take effect where the turn stands; a provider is spawn-only (it IS the process's
 *  environment) and so is fast mode (the engine reads it once, from the settings file its process
 *  was built with), so for those the runner re-spawns with --resume once the turn ends and the
 *  change takes effect on the next one (only the claude runtime has the control channel). */
export const updateSessionConfig = (
  sessionId: string,
  config: {
    model?: string;
    permissionMode?: string;
    effort?: string;
    fastMode?: boolean;
    provider?: string;
    /** With `provider` naming the built-in Codex or Claude engine: which of the runner's accounts
     *  of it — `automatic`, `default` or a slot id (SessionConfigDto.account). */
    account?: string;
  },
) => api(`/sessions/${sessionId}/config`, { method: 'PATCH', body: config });

/** Move a session on the built-in Codex, Claude, Antigravity or Kimi engine to another of its runner's
 *  accounts — which pins it there — or back onto `automatic`. Spawn-only, like a provider: a live
 *  session's engine re-spawns on the new account once no turn is in flight, and an ended one takes it
 *  on its next resume. */
export const switchSessionAccount = (sessionId: string, account: string) =>
  api(`/sessions/${sessionId}/account`, { method: 'PATCH', body: { account } });

/** Settings drawer: write the session's own variables (the whole map) or its notification choices. */
export const patchSessionSettings = (sessionId: string, patch: SessionSettingsPatch) =>
  api<SessionSettings>(`/sessions/${sessionId}/settings`, { method: 'PATCH', body: patch });

/** Settings drawer: reload the live engine with the session's env, after the running turn if there is one. */
export const restartSession = (sessionId: string) =>
  api<SessionRestartResponse>(`/sessions/${sessionId}/restart`, { method: 'POST' });

/** Rename a session's display title. Works on any session (live or ended) and never
 *  touches the runner — purely a metadata update. */
export const renameSession = (sessionId: string, title: string) =>
  api(`/sessions/${sessionId}`, { method: 'PATCH', body: { title } });

/**
 * Stop the turn the session is running. With `followUp`, what to do instead is queued in
 * the SAME request — one transaction server-side, not a stop followed by a send.
 *
 * The two cannot be two requests: interrupting drops the follow-ups queued behind the
 * running turn, so a send that arrives just before the interrupt is deleted by it, and one
 * that arrives just after is filed as a steer — written into the very turn being stopped.
 * Which of those happened would come down to network ordering. Sent together, the message
 * is filed after the drop and delivered as the next turn.
 *
 * `options.stopBackgroundWork` is the composer's Stop, and only that: it also ends the
 * background work the session left running (the runner's jobs, the engine's own shells and
 * Monitors, its background Workflows). Omitted, this is a plain interrupt — nothing is
 * killed, and the engine's process, conversation and stdin survive, which is the whole
 * difference between stopping a turn and ending a session. It rides this request rather
 * than a second one for the same reason the follow-up does: one press is one decision.
 */
export const interruptSession = (
  sessionId: string,
  followUp?: { content: string; attachmentIds?: string[] },
  options?: { stopBackgroundWork?: boolean; signal?: AbortSignal },
) =>
  api<{ ok: true; turnId?: string; seq?: number }>(`/sessions/${sessionId}/interrupt`, {
    method: 'POST',
    signal: options?.signal,
    ...(followUp || options?.stopBackgroundWork
      ? {
          body: {
            ...(followUp
              ? {
                  clientTurnId: uuid(),
                  content: followUp.content,
                  ...(followUp.attachmentIds?.length
                    ? { attachmentIds: followUp.attachmentIds }
                    : {}),
                }
              : {}),
            ...(options?.stopBackgroundWork ? { stopBackgroundWork: true } : {}),
          },
        }
      : {}),
  });

export const endSession = (sessionId: string) => api(`/sessions/${sessionId}/end`, { method: 'POST' });

/** Ask the runner that ran this session to merge its worktree branch into `targetBranch`
 *  (omitted → the default: the runner auto-detects main, else master). Async: the outcome
 *  lands on SessionDetail.mergeStatus within a heartbeat (~30s). While a landing holds the branch
 *  the answer is `QUEUED_BEHIND_HOLD` and the merge waits in line as SessionDetail.queuedMerge. */
export const mergeSessionToMain = (sessionId: string, targetBranch?: string, recoveryAction?: MergeRecoveryAction, previewId?: string) =>
  api<QueuedBehindHoldAnswer | Record<string, unknown>>(`/sessions/${sessionId}/merge`, {
    method: 'POST',
    body: { targetBranch, recoveryAction, previewId },
  });

/** Ask the runner to commit a live session's uncommitted worktree changes onto its branch.
 *  Async: the outcome lands on SessionDetail.commitStatus / worktreeDirty within a heartbeat. */
export const commitSession = (sessionId: string) =>
  api(`/sessions/${sessionId}/commit`, { method: 'POST' });

/** Adopt the worktree's actual HEAD branch (after an in-worktree `git checkout -b`) as the
 *  session's tracked branch, so Merge/diff act on the real work instead of a stale "In main".
 *  Pure server-side re-point; the change reflects on the next detail fetch. */
export const adoptSessionBranch = (sessionId: string) =>
  api<{ ok: true; branch: string }>(`/sessions/${sessionId}/adopt-branch`, { method: 'POST' });

/** Close a failed merge's strip (its ✕): the server clears the stored conflict or error, so the bar
 *  goes back to Merge, or to "✓ In main". Nothing in git changes. */
export const dismissMergeFailure = (sessionId: string) =>
  api<{ ok: true; dismissed: boolean }>(`/sessions/${sessionId}/merge-failure/dismiss`, { method: 'POST' });

// Lifecycle actions for sessions. Complete moves a session into Completed; delete
// moves it to Trash. Both keep all data; restore brings either back to Open. Purge is
// the only hard delete: it permanently removes a trashed session and all its data.
/** `withdrawPendingQuestions`: the owner confirmed that the questions the session still asks them end unanswered, so it
 *  stays in Completed; without it, a waiting question brings the session straight back to Open. */
export const completeSession = async (sessionId: string, opts: { withdrawPendingQuestions?: boolean } = {}) => {
  try {
    return await api(`/sessions/${sessionId}/complete`, {
      method: 'POST',
      ...(opts.withdrawPendingQuestions ? { body: { withdrawPendingQuestions: true } } : {}),
    });
  } catch (error) {
    // A new browser bundle may briefly overlap an older API replica. Fall back only when
    // the canonical route is absent; authorization/conflict/server errors must not replay.
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    return api(`/sessions/${sessionId}/archive`, { method: 'POST' });
  }
};

/** Complete on a DONE or CANCELLED project's row (docs/session-list-projects-design.md §3.6): its
 *  coordinator and its members still in Open, in every workspace, move to Completed together.
 *  Answers how many moved; an OPEN project is refused 409 PROJECT_STILL_OPEN. */
export const completeProjectSessions = (projectId: string) =>
  api<{ completed: number }>(`/projects/${encodeURIComponent(projectId)}/sessions/complete`, { method: 'POST' });

export const deleteSession = (sessionId: string) =>
  api(`/sessions/${sessionId}`, { method: 'DELETE' });

export const restoreSession = (sessionId: string) =>
  api(`/sessions/${sessionId}/restore`, { method: 'POST' });

/** Permanently delete a trashed session and all its data (irreversible; no restore). */
export const purgeSession = (sessionId: string) =>
  api(`/sessions/${sessionId}/purge`, { method: 'DELETE' });

/** Empty Trash: permanently delete every session one workspace's Trash lists (irreversible). */
export const emptySessionTrash = (workspaceId: string) =>
  api<{ purged: number }>(`/sessions/trash?workspaceId=${encodeURIComponent(workspaceId)}`, { method: 'DELETE' });

// ── Session folders (docs/session-folders-move-design.md §3) ──

/** A folder the owner files sessions in. It belongs to one workspace, a session is in at most one,
 *  and it is filing only: nothing that runs a session reads it. */
export interface SessionFolder {
  id: string;
  workspaceId: string;
  name: string;
  pinnedAt?: string | null;
}

/** The server trims the name and holds it to 1–60 characters; a name the workspace already has is
 *  a 409. */
export const createSessionFolder = (body: { workspaceId: string; name: string }) =>
  api<SessionFolder>('/session-folders', { method: 'POST', body });

export const renameSessionFolder = (id: string, name: string) =>
  api<SessionFolder>(`/session-folders/${id}`, { method: 'PATCH', body: { name } });

export const setSessionFolderPinned = (id: string, pinned: boolean) =>
  api<SessionFolder>(`/session-folders/${id}`, { method: 'PATCH', body: { pinned } });

/** Deletes the folder only: the sessions in it go back to their workspace's list. */
export const deleteSessionFolder = (id: string) =>
  api(`/session-folders/${id}`, { method: 'DELETE' });

/** File a session in one of its workspace's folders, or in none (`folderId: null`); with a
 *  `workspaceId`, move an ended session to that workspace (and folder). A move the server refuses
 *  is a 409 whose message is the reason, in English, shown as it is. */
export const moveSession = (sessionId: string, body: { folderId: string | null; workspaceId?: string }) =>
  api<{ id: string; workspaceId: string | null; folderId: string | null }>(`/sessions/${sessionId}/move`, {
    method: 'POST',
    // An explicit null rather than an omitted key: "in no folder" is what the request asks for.
    body: { folderId: body.folderId, ...(body.workspaceId ? { workspaceId: body.workspaceId } : {}) },
  });

/** Switch machines within the session's workspace, keeping its folder. */
export const moveSessionMachine = (sessionId: string, machineId: string) =>
  api<{ id: string; workspaceId: string | null; folderId: string | null }>(`/sessions/${sessionId}/move`, {
    method: 'POST',
    body: { machineId },
  });

/** What the Move dialog's Move to Another Workspace group and its confirmation need. */
export const getSessionMoveTargets = (sessionId: string) =>
  api<SessionMoveTargets>(`/sessions/${sessionId}/move-targets`);

// Pin/unpin a session to the top of the session list (personal ordering; ordering only).
export const pinSession = (sessionId: string) =>
  api(`/sessions/${sessionId}/pin`, { method: 'POST' });

export const unpinSession = (sessionId: string) =>
  api(`/sessions/${sessionId}/pin`, { method: 'DELETE' });

// What this session's Retry button would re-send, chosen by the same code the automatic retry
// re-sends with. Asked only when the loaded transcript window cannot answer: a run's message sits
// at seq 1 behind thousands of tool events, far outside the tail this page paints, and deciding
// from that window alone is how the button went missing on exactly the runs an outage kills.
// `sessionMessage` is the card the words' echo carries when they are another Orbit session's: the
// Retry then asks the server to re-send them (`resendSessionRetryMessage`).
// `nothingToResend` says there is not even a turn of the failure's own kind for the sweep to
// re-send, so a re-send is not what this session is waiting on: the card swaps its verb for
// Continue (`CONTINUE_MESSAGE`, @orbit/shared) instead of offering a Retry that has nothing to
// carry. Empty `text` without it means the sweep re-sends a reply or confirmation turn itself.
export interface SessionRetryAttachment {
  id: string;
  mime?: string;
  name?: string;
}

export interface SessionRetryMessage {
  text: string;
  /** The words as they were written, and the turn they went out on: null for an opening message no turn
   *  was made for. Both absent from an older control plane. */
  displayPrompt?: string;
  turnId?: string | null;
  attachments?: SessionRetryAttachment[];
  sessionMessage?: SessionMessageCard;
  /** The message these words answer, when they are a Feishu reply: only the server's re-send keeps it. */
  repliedTo?: string;
  /** Who outside Orbit wrote these words: only the server's re-send keeps them that person's. */
  externalSender?: ExternalMessageFrom;
  nothingToResend?: boolean;
}

export const getSessionRetryMessage = (sessionId: string) =>
  api<SessionRetryMessage>(`/sessions/${sessionId}/retry-message`);

// Re-send another session's message from the failure card (docs/session-request-reply-contract.md
// §2.1): the server re-sends it as the automatic retry would — signed by that session, with the
// request it was — instead of this page sending the words again in the owner's own name. It names no
// key: the server derives one from the failed message, so a double tap or a response lost and clicked
// again is the turn already queued rather than a second re-send (§2.1, §8 criterion 19).
// `identity` is the composer's pending pick, when Retry was pressed after choosing one. The re-send
// is a resume, and what the person chose has to travel with it — without it, choosing a provider and
// pressing Retry ran on the provider the session was already on. Omitted (or empty), the re-send
// goes where the session is, which is what a Retry pressed with nothing chosen must do.
export const resendSessionRetryMessage = (
  sessionId: string,
  identity: { provider?: string; account?: string; model?: string } = {},
) =>
  api<{ turnId: string; placement?: string }>(`/sessions/${sessionId}/retry-message`, {
    method: 'POST',
    // The object, not `JSON.stringify` of it: `api` serializes the body itself, and handing it a
    // string puts a JSON STRING on the wire (`"{\"provider\":…}"`), which express's strict body
    // parser refuses with 400 `Unexpected token '"'` before any handler sees the request — every
    // press of the failure card's Retry failed that way (seen on orbitd.io, 2026-10-07).
    body: identity,
  });

// Turn off / put back the retry armed on this session by a spent quota or a transient provider
// error. Arming is automatic when one of those kills a turn; `armAutoRetry` exists so the card's
// switch can be flipped both ways, and carries the instant because the server dropped its copy
// when the retry was cancelled (the caller re-derives it with `parseQuotaResetAt`).
export const cancelAutoRetry = (sessionId: string) =>
  api(`/sessions/${sessionId}/auto-retry`, { method: 'DELETE' });

export const armAutoRetry = (sessionId: string, retryAt: Date) =>
  api<{ retryAt: string }>(`/sessions/${sessionId}/auto-retry`, {
    method: 'POST',
    body: { retryAt: retryAt.toISOString() },
  });

// ── Public read-only sharing ──
// A public link is a `share_link` row of its own: one root (a session, a task, a project or a wiki
// space), the layers it includes, an expiry, how often it was opened (docs/share-links-design.md
// §4–§5, §10). The public address is `/s/<token>`. The open link's token also rides on
// SessionDetail.shareToken.

export type ShareRootKind = 'SESSION' | 'TASK' | 'PROJECT' | 'WIKI' | 'ASK';
export type ShareLinkKind = ShareRootKind | 'PREVIEW' | 'SERVICE';
/** Every kind of root this client draws — what it asks Settings → Shared links for by name. */
export const SHARE_ROOT_KINDS: readonly ShareRootKind[] = ['SESSION', 'TASK', 'PROJECT', 'WIKI', 'ASK'];
/** Every kind Settings → Shared links queries, including public sandbox previews and hosted services. */
export const SHARE_LIST_KINDS: readonly ShareLinkKind[] = [...SHARE_ROOT_KINDS, 'PREVIEW', 'SERVICE'];
/** The layers a link can turn on or off; which of them a link has depends on its root. Overview is
 *  not one of them: it is always included. */
export type ShareLayer = 'taskPages' | 'commentsAndFiles' | 'conversations' | 'toolOutput' | 'footnotes';
export type ShareInclude = Partial<Record<ShareLayer, boolean>>;
/** ACTIVE opens; PAUSED is a session in the Trash (it opens again once restored); ENDED is turned
 *  off or expired, for good. */
export type ShareLinkState = 'ACTIVE' | 'PAUSED' | 'ENDED';

export interface ShareLink {
  id: string;
  kind: ShareLinkKind;
  token: string;
  include: ShareInclude;
  expiresAt: string | null;
  revokedAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  state: ShareLinkState;
  stateReason: 'TURNED_OFF' | 'EXPIRED' | 'IN_TRASH' | null;
  /** The root, named and placed: a session root also says where it is filed and when it completed.
   *  A wiki space has no status; its `slug` is the owner's address for it (`/wiki/<slug>`).
   *  A public preview carries its `port` and HTTPS `url`. */
  root: {
    id: string;
    title: string;
    status?: string;
    lifecycleState?: string;
    completedAt?: string | null;
    slug?: string;
    port?: number;
    url?: string;
  };
}

/** How much a session link's layers hold, counted over the whole transcript. */
export interface SessionShareCounts {
  messages: number;
  toolCalls: number;
}

/** How much a task link's layers hold: its comments and input files, and its runs' transcripts. */
export interface TaskShareCounts {
  comments: number;
  files: number;
  transcripts: number;
}

/** How much a project link's layers hold: its tasks, their comments and input files, and the
 *  transcripts — its tasks' runs, and its coordinator's conversation when it has one. */
export interface ProjectShareCounts {
  tasks: number;
  comments: number;
  files: number;
  runs: number;
  transcripts: number;
}

/** How much a wiki link's layers hold: its written documents, and the footnotes their pages carry. */
export interface WikiShareCounts {
  documents: number;
  footnotes: number;
}

/** A root's layer counts, whichever kind of root it is. */
export type ShareCounts = Partial<SessionShareCounts & TaskShareCounts & ProjectShareCounts & WikiShareCounts>;

const SHARE_ROOT_PATH: Record<ShareRootKind, string> = {
  SESSION: 'sessions',
  TASK: 'tasks',
  PROJECT: 'projects',
  WIKI: 'wiki/spaces',
  ASK: 'help/ask',
};

/** A root's link that has not ended (null when it has none), with its layers' counts. */
export const getShareLink = (kind: ShareRootKind, id: string) =>
  api<{ link: ShareLink | null; counts?: ShareCounts }>(`/${SHARE_ROOT_PATH[kind]}/${id}/share`);

/** Open the root's link, or change the open one: a field left out is left as it is, and
 *  `expiresAt: null` is Never. Idempotent. */
export const putShareLink = (
  kind: ShareRootKind,
  id: string,
  body: { include?: ShareInclude; expiresAt?: string | null },
) => api<ShareLink>(`/${SHARE_ROOT_PATH[kind]}/${id}/share`, { method: 'PUT', body });

/** Access → Only you. Its token stops opening at once; opening again makes a new one. */
export const turnOffShareLink = (kind: ShareRootKind, id: string) =>
  api(`/${SHARE_ROOT_PATH[kind]}/${id}/share`, { method: 'DELETE' });

/** Every link this account has made, ended ones included, newest first (Settings → Shared links) —
 *  of every kind this client draws. A server lists only the kinds a client names, so an app that
 *  predates a kind is never handed one it cannot decode. */
export const listShareLinks = () => api<{ links: ShareLink[] }>(`/share-links?kind=${SHARE_LIST_KINDS.join(',')}`);

/** Turn off these links in one request; `count` is how many were still open. */
export const turnOffShareLinks = (shareLinkIds: string[]) =>
  api<{ count: number }>('/share-links/turn-off', { method: 'POST', body: { shareLinkIds } });

// ── Personal access tokens ──
// A token a person issues so a script or the `orbit` CLI can call the API as them, with the scopes
// and workspaces they choose (docs/personal-access-token-design.md §6.5, §9). The server keeps only
// a hash: the token itself is in the answer that issues it, and nowhere else.

/** ACTIVE works; EXPIRED ran past its expiry; REVOKED was ended by someone (`revokedReason`). */
export type AccessTokenState = 'ACTIVE' | 'EXPIRED' | 'REVOKED';

export interface AccessToken {
  id: string;
  name: string;
  /** The token's last four characters, so it can be told apart from the others. */
  tokenHint: string;
  scopes: string[];
  /** Empty: not confined to any workspace. */
  workspaceIds: string[];
  /** Those workspaces, named; one deleted since is missing. */
  workspaces: { id: string; name: string }[];
  /** Null: never expires. */
  expiresAt: string | null;
  createdVia: 'WEB' | 'CLI_DEVICE';
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  lastUsedUserAgent: string | null;
  revokedAt: string | null;
  revokedReason: 'USER' | 'EXPIRED' | 'PASSWORD_CHANGED' | 'USER_DELETED' | 'ADMIN' | null;
  createdAt: string;
  state: AccessTokenState;
}

/** The answer that issues a token — the one place the token ever appears. */
export interface IssuedAccessToken {
  id: string;
  token: string;
  name: string;
  tokenHint: string;
  scopes: string[];
  workspaceIds: string[];
  expiresAt: string | null;
  createdVia: 'WEB' | 'CLI_DEVICE';
  createdAt: string;
}

/** 30, 90 or 365 days, or null for a token that never expires. */
export type AccessTokenLifetime = 30 | 90 | 365 | null;

/** Every token the account has issued, newest first, revoked and expired ones included. */
export const listAccessTokens = () => api<{ tokens: AccessToken[] }>('/access-tokens');

export const issueAccessToken = (body: {
  name: string;
  scopes: string[];
  workspaceIds?: string[];
  expiresInDays: AccessTokenLifetime;
}) => api<IssuedAccessToken>('/access-tokens', { method: 'POST', body });

/** Revoke one of the account's tokens at once. Idempotent. */
export const revokeAccessToken = (id: string) =>
  api<{ id: string; revokedAt: string; revokedReason: string }>(`/access-tokens/${id}`, { method: 'DELETE' });

/**
 * An `orbit login` waiting at /cli-login?code=… (docs/personal-access-token-design.md §7.3): the
 * token a terminal asks for. Approving issues nothing yet — the terminal collects the token, issued to
 * whoever approved, the next time it asks — and denying tells it no.
 */
export interface CliLoginRequest {
  userCode: string;
  name: string;
  scopes: string[];
  /** Null: the token never expires. */
  expiresInDays: AccessTokenLifetime;
  /** The host the terminal says it runs on. */
  hostname: string | null;
  /** DELIVERED: approved, and the terminal has collected its token. */
  status: 'PENDING' | 'APPROVED' | 'DENIED' | 'DELIVERED';
  createdAt: string;
  expiresAt: string;
  /** One of your live tokens already has this name, so approving would be refused. */
  nameInUse: boolean;
}

const cliLoginPath = (userCode: string) => `/access-tokens/device/${encodeURIComponent(userCode)}`;

export const getCliLoginRequest = (userCode: string) => api<CliLoginRequest>(cliLoginPath(userCode));

export const approveCliLogin = (userCode: string) =>
  api<{ status: 'APPROVED'; name: string }>(`${cliLoginPath(userCode)}/approve`, { method: 'POST' });

export const denyCliLogin = (userCode: string) =>
  api<{ status: 'DENIED'; name: string }>(`${cliLoginPath(userCode)}/deny`, { method: 'POST' });

/**
 * An `orbit register` waiting at /enroll?code=…: the machine a terminal asks to add as a runner.
 * Approving mints the runner — the terminal collects its credential the next time it asks — and
 * denying tells it no.
 */
export interface DeviceEnrollment {
  userCode: string;
  /** The runner name the terminal asked for; the hostname unless `--name` chose another. */
  name: string;
  hostname: string | null;
  labels: string[];
  maxConcurrent: number;
  status: 'PENDING' | 'APPROVED' | 'DENIED';
  /** The address `orbit register` ran from, as the server reads it behind its proxies; null if not recorded. */
  requesterIp: string | null;
  /** This page was read from that same address, and it is a public one. */
  sameNetwork: boolean;
  /** A runner of this name is already on the account, so approving re-issues its credential. */
  nameConflict: boolean;
  /** When that runner was last heard from; null without one, or before its first heartbeat. */
  existingLastSeenAt: string | null;
  /** The runner an approval minted; null until approved. */
  runnerId: string | null;
  createdAt: string;
  expiresAt: string;
}

const enrollmentPath = (userCode: string) => `/runners/device/${encodeURIComponent(userCode)}`;

export const getDeviceEnrollment = (userCode: string) => api<DeviceEnrollment>(enrollmentPath(userCode));

export const approveDeviceEnrollment = (userCode: string) =>
  api<{ ok: true; name: string; replaced: boolean; runnerId: string | null }>(`${enrollmentPath(userCode)}/approve`, {
    method: 'POST',
  });

export const denyDeviceEnrollment = (userCode: string) =>
  api<{ ok: true; name: string }>(`${enrollmentPath(userCode)}/deny`, { method: 'POST' });

/** Administrators: a user's tokens, as that user's own list shows them. */
export const listUserAccessTokens = (userId: string) =>
  api<{ tokens: AccessToken[] }>(`/admin/users/${userId}/access-tokens`);

/** Administrators: revoke one of a user's tokens, recorded as revoked by an administrator. */
export const revokeUserAccessToken = (userId: string, tokenId: string) =>
  api<{ id: string; revokedAt: string; revokedReason: string }>(`/admin/users/${userId}/access-tokens/${tokenId}`, {
    method: 'DELETE',
  });

/** One event in a public shared transcript (mirrors the owner SSE payload, sans live state). */
export interface SharedEvent {
  seq: number;
  type: string;
  payload: any;
  turnId: string | null;
  ts: string;
  /** Clipped to a preview, as the owner's pages are (MAX_EVENT_PAYLOAD): expanding the card
   *  refetches it whole with getSharedEventFull. */
  truncated?: boolean;
}

/** A session's sanitized, read-only transcript as served to a public share-link viewer. */
export interface SharedSession {
  title: string;
  workspaceName: string | null;
  runState?: string;
  lifecycleState?: string;
  /** Legacy API name retained during rolling upgrades. */
  filingState?: string;
  sessionState?: string;
  runStatus?: string;
  status: string;
  /** What the session is doing beyond its status (SessionActivity); absent from an older server. */
  activity?: string | null;
  createdAt: string;
  /** The transcript's newest page, not all of it. */
  events: SharedEvent[];
  /** Sanitized, read-only timeline marker summaries for this page (never commitTokens or owner controls). */
  markers?: TimelineMarker[];
  /** Older events remain before `events` (getSharedEventPage). Absent from a server that still
   *  sends the whole transcript at once. */
  hasMore?: boolean;
  /** What the link is — `SESSION` here; a task link's root page is a SharedTaskPage instead. */
  kind?: ShareRootKind;
  /** A conversation opened under a task or project link (`/s/<token>/c/<id>`): the task it is a run
   *  of, and the task's runs the link opens — the page's breadcrumb and the links it may follow.
   *  Null for a project's coordinator. */
  task?: { id: string; title: string; runs: { sessionId: string }[] } | null;
  /** Under a project link: the project, for the breadcrumb, and what the link opens. */
  project?: { title: string };
  scope?: SharedScope;
}

/** A shared conversation's header as it stands now, and the events it has added since a seq the
 *  page holds (getSharedEventsAfter). */
export type SharedSessionNow = Omit<SharedSession, 'hasMore' | 'kind' | 'task' | 'project' | 'scope'> & {
  /** Where the events after these start; null once these reach the newest. */
  after: number | null;
};

/** What a project link opens besides its root page — its tasks with Task pages, its conversations
 *  (its tasks' runs and its coordinator) with Conversations — for the page's links to go to. */
export interface SharedScope {
  /** The project itself: the link's root page. */
  projectId: string;
  tasks: { id: string }[];
  conversations: { id: string }[];
}

/** A task the project page names: which, and how it stands. */
export interface SharedTaskRef {
  id: string;
  title: string;
  status: string;
}

/** One stated criterion, as a project link shows it: its words and how it is checked, whether its
 *  work has met it (null: the read did not answer), where that work is — on main, on the project
 *  branch and so not on main yet, or no receipt either way — and what holds an unmet one. */
export interface SharedProjectCriterion {
  ordinal: number;
  text: string;
  verificationMethod: string | null;
  satisfied: boolean | null;
  landing: 'ON_MAIN' | 'NOT_ON_MAIN_YET' | 'NO_MERGE_RECEIPT';
  heldUpBy: SharedTaskRef[];
}

/** One row of a shared project's Tasks block: what the app's banding and row read. */
export interface SharedProjectTaskRow {
  id: string;
  title: string;
  status: string;
  workState: string;
  /** Between done and on main: the platform has it in hand, it is on the project branch, or on main. */
  landing: 'INTEGRATING' | 'ON_PROJECT_BRANCH' | 'ON_MAIN' | null;
  dependencyState: string;
  landingWaitCount: number;
  topoLevel: number;
  unmetCount: number;
  blocksCount: number;
  childCount: number;
}

/** A project as its public link shows it: the seven blocks of the app's project page
 *  (docs/share-links-design.md §7). `coordinator` only with Conversations. */
export interface SharedProject {
  id: string;
  title: string;
  status: 'OPEN' | 'DONE' | 'CANCELLED';
  createdAt: string;
  lastActivityAt: string | null;
  taskCount: number;
  overview: {
    buckets: ProjectPanoramaBuckets;
    shape: ProjectPanoramaShape;
    integrationLine: 'MAIN' | 'PROJECT_BRANCH' | null;
  };
  coordinator?: { sessionId: string };
  goal: string | null;
  graph: ProjectDependencyGraphResponse;
  chain: { current: SharedTaskRef | null; next: SharedTaskRef | null } | null;
  criteria: SharedProjectCriterion[];
  tasks: { items: SharedProjectTaskRow[]; hasMore: boolean };
}

/** A task as its public link shows it (docs/share-links-design.md §1, §7). Comments and input files
 *  only with Comments & files; a run's `sessionId` only with Conversations. */
export interface SharedTask {
  id: string;
  title: string;
  status: string;
  /** `status`, with a replaced attempt and a dropped one told apart. */
  outcome: string;
  /** What replaced it, by title — and by id only when the link shares it. */
  supersededBy: { id?: string; title: string } | null;
  completionCriterion: string;
  createdAt: string;
  project: { title: string } | null;
  description: string | null;
  acceptanceCriteria: string | null;
  acceptanceCommand: string | null;
  acceptanceExpectedExitCode: number | null;
  dependencies: {
    prerequisites: SharedTaskEdge[];
    dependents: SharedTaskEdge[];
    prerequisitesInOtherProjects: number;
    dependentsInOtherProjects: number;
  };
  runs: SharedTaskRun[];
  comments?: { author: string; body: string; createdAt: string }[];
  inputs?: { id: string; fileName: string | null; mimeType: string; sizeBytes: number; createdAt: string }[];
}

export interface SharedTaskEdge {
  id: string;
  title: string;
  status: string;
}

export interface SharedTaskRun {
  state: string;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  sessionId?: string;
}

/** What `/s/<token>` opens: a session link's transcript page, or another root's page. */
/** One written document as a wiki link's home lists it. */
export interface SharedWikiDocRow {
  slug: string;
  /** `<category>.<place>`: `3.1`. */
  number: string;
  title: string;
  /** Its first sentences; null while it has none. */
  lead: string | null;
}

/** A wiki link's root page: the space's written documents by category (docs/share-links-design.md
 *  §10). A category with nothing written, and every document not written yet, is left out. */
export interface SharedWiki {
  /** The space's name: its repository's last part, else its title. */
  name: string;
  documents: number;
  categories: { key: string; number: number; title: string; docs: SharedWikiDocRow[] }[];
}

/** One footnote of a shared document, with Footnotes on: the words it quotes and where they are — a
 *  repository file's path and lines, or a record's kind, number and time. Nothing that leads back. */
export interface SharedWikiFootnote {
  n: number;
  kind: WikiDocFootnoteKind;
  verdict: WikiDocVerdict;
  quote: string | null;
  path: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  section: string | null;
  symbol: string | null;
  excerpt: string | null;
  seq: number | null;
  at: string | null;
  label: string | null;
  notePath: string | null;
}

/** One written document as a wiki link shows it: sections written, sentences not withdrawn, their
 *  footnote numbers and `footnotes` only with Footnotes. A «Not covered» target's `slug` is set only
 *  when the link opens it. */
export interface SharedWikiDoc {
  slug: string;
  number: string;
  title: string;
  question: string;
  audience: string[];
  scopeIn: string[];
  scopeOut: { text: string; docs: { slug: string | null; number: string | null; title: string | null }[] }[];
  category: { key: string; number: number; title: string };
  updatedAt: string | null;
  sections: {
    key: string;
    number: number;
    title: string;
    blocks: { kind: WikiDocBlockKind; text: string | null; sentences: { text: string; notes: number[] }[] }[];
  }[];
  footnotes?: SharedWikiFootnote[];
}

/** `/s/<token>/d/<slug>`: one of a wiki link's documents, with the link's layers and the wiki's name. */
export interface SharedWikiDocPage {
  include: ShareInclude;
  wiki: { name: string };
  doc: SharedWikiDoc;
}

export type SharedRoot =
  | (SharedSession & { kind?: 'SESSION' })
  | { kind: 'TASK'; include: ShareInclude; sharedAt: string; root: SharedTask }
  | { kind: 'PROJECT'; include: ShareInclude; sharedAt: string; root: SharedProject; scope: SharedScope }
  | { kind: 'WIKI'; include: ShareInclude; sharedAt: string; root: SharedWiki }
  | { kind: 'DRIVE_FILE'; include: ShareInclude; sharedAt: string; root: SharedDriveFile }
  | { kind: 'ASK'; include: ShareInclude; sharedAt: string; root: SharedAsk };

/** A conversation with the Orbit Assistant as a link shares it: `failed` marks an answer that never came. */
export interface SharedAsk {
  title: string;
  /** The last question is still being answered. */
  working: boolean;
  messages: { role: 'user' | 'assistant'; text: string; at: string; failed?: true; attachmentIds?: string[] }[];
}

/** A Drive file a link shares, pinned to the version shared: its bytes are at `sharedDriveFileUrl`.
 *  `preview` says the browser can show it as it is (a PDF or a picture); `video`, that it is a video the page plays.
 *  A server from before videos played leaves `video` out. */
export interface SharedDriveFile {
  name: string;
  sizeBytes: number;
  mimeType: string;
  preview: boolean;
  video?: boolean;
}

/** Where a file link's bytes are served (with `Range`), no login needed. */
export const sharedDriveFileUrl = (token: string): string => `/api/shared/${encodeURIComponent(token)}/content`;

/** One of a project link's tasks (`/s/<token>/t/<id>`): the task as a task link shows its task,
 *  with the link's layers and what it opens. */
export interface SharedProjectTaskPage {
  include: ShareInclude;
  root: SharedTask;
  scope: SharedScope;
}

/** GET a public share route. No auth — the token is the capability; a revoked/unknown token
 *  404s. Bypasses the bearer `api()` helper so a logged-out viewer isn't bounced to /login. */
const sharedGet = async <T>(token: string, path: string): Promise<T> => {
  const res = await fetch(`/api/shared/${encodeURIComponent(token)}${path}`);
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({ message: res.statusText }))) as { message?: string };
    throw new ApiError(msg.message || res.statusText, res.status);
  }
  return (await res.json()) as T;
};

/** Where one conversation of a link is served: the link's own session at its root, or a session the
 *  link opens besides it (a task link's run) under `/sessions/<id>`. */
const sharedConversation = (sessionId?: string): string =>
  sessionId ? `/sessions/${encodeURIComponent(sessionId)}` : '';

/** A shared session by its public token: its header fields and the newest `limit` events,
 *  clipped the way the owner's pages are. `sessionId` names a conversation the link opens besides
 *  its root; `preview` is the owner's Preview, which the link does not count as a view. */
export const getSharedSession = (
  token: string,
  opts: { limit: number; sessionId?: string; preview?: boolean },
): Promise<SharedSession> =>
  sharedGet<SharedSession>(
    token,
    `${sharedConversation(opts.sessionId)}?limit=${opts.limit}&maxPayload=${MAX_EVENT_PAYLOAD}${opts.preview ? '&preview=1' : ''}`,
  );

/** One task of a project link, by its public id — only with Task pages and only the project's own;
 *  anything else is the dead link's 404. Not counted as a view. */
export const getSharedProjectTask = (token: string, taskId: string): Promise<SharedProjectTaskPage> =>
  sharedGet<SharedProjectTaskPage>(token, `/tasks/${encodeURIComponent(taskId)}`);

/** One written document of a wiki link, by its slug — anything the link does not open is the dead
 *  link's 404. Not counted as a view. */
export const getSharedWikiDoc = (token: string, slug: string): Promise<SharedWikiDocPage> =>
  sharedGet<SharedWikiDocPage>(token, `/docs/${encodeURIComponent(slug)}`);

/** A page of a shared transcript: the `limit` events just older than `before` (or the newest
 *  when it is absent), clipped like the rest. */
export const getSharedEventPage = (
  token: string,
  opts: { before?: number; limit: number; sessionId?: string },
): Promise<{ events: SharedEvent[]; markers?: TimelineMarker[]; hasMore: boolean }> => {
  const qs = new URLSearchParams();
  if (opts.before != null) qs.set('before', String(opts.before));
  qs.set('limit', String(opts.limit));
  qs.set('maxPayload', String(MAX_EVENT_PAYLOAD));
  return sharedGet(token, `${sharedConversation(opts.sessionId)}/events?${qs.toString()}`);
};

/** What a shared conversation has added since `after`, the newest seq the page holds — at most
 *  `limit` events, oldest first, clipped like the rest — and its header as it stands now. What a
 *  page following a live conversation asks every few seconds. */
export const getSharedEventsAfter = (
  token: string,
  opts: { after: number; limit: number; sessionId?: string },
): Promise<SharedSessionNow> =>
  sharedGet<SharedSessionNow>(
    token,
    `${sharedConversation(opts.sessionId)}/events?after=${opts.after}&limit=${opts.limit}&maxPayload=${MAX_EVENT_PAYLOAD}`,
  );

/** The shared conversation's stream (docs/session-viewer-stream-design.md §3): what it adds after
 *  `sinceSeq`, clipped like the rest, then the reply as it is written and its header as it changes. */
export const sharedStreamUrl = (token: string, opts: { sinceSeq: number; sessionId?: string }): string => {
  const since = opts.sinceSeq > 0 ? `sinceSeq=${opts.sinceSeq}&` : '';
  return `/api/shared/${encodeURIComponent(token)}${sharedConversation(opts.sessionId)}/stream?${since}maxPayload=${MAX_EVENT_PAYLOAD}`;
};

/** One shared event's untrimmed payload, for a card that arrived `truncated` and was opened. */
export const getSharedEventFull = (token: string, seq: number, sessionId?: string): Promise<SharedEvent> =>
  sharedGet<SharedEvent>(token, `${sharedConversation(sessionId)}/events/${seq}`);

// ── Session guests (docs/session-guests-design.md §3–§7) ──

/** The people who can reply in one of the owner's sessions. */
export const getSessionGuests = (sessionId: string) =>
  api<{ guests: SessionGuestPerson[] }>(`/sessions/${sessionId}/guests`);
/** Invite the account that signs in with `email`: answers the list as it stands after, or 404
 *  `No Orbit account uses this email.` */
export const inviteSessionGuest = (sessionId: string, email: string) =>
  api<{ guests: SessionGuestPerson[] }>(`/sessions/${sessionId}/guests`, { method: 'POST', body: { email } });
/** People the owner invited before, to any session, who can't yet reply in this one: newest first, up to 50. */
export const getSessionGuestSuggestions = (sessionId: string) =>
  api<{ people: SessionGuestSuggestion[] }>(`/sessions/${sessionId}/guests/suggestions`);
export const removeSessionGuest = (sessionId: string, userId: string) =>
  api<{ guests: SessionGuestPerson[] }>(`/sessions/${sessionId}/guests/${userId}`, { method: 'DELETE' });

/** Shared with me: the sessions the caller is a guest of. */
export const listGuestSessions = () => api<{ sessions: GuestSessionSummary[] }>('/guest-sessions');
/** Leave a session shared with you: it leaves Shared with me, and its guest door answers 404 after. */
export const leaveGuestSession = (id: string) =>
  api<{ ok: true }>(`/guest-sessions/${encodeURIComponent(id)}/leave`, { method: 'POST' });

/** What the guest door adds to the public page's reads: who shared it, whether its agent waits on them, and the
 *  messages still waiting to be delivered (`queued`; absent from an older server). */
export interface GuestSession extends SharedSession, GuestSessionLimits {
  ownerName: string;
  waitingOnOwner?: boolean;
  queued?: GuestQueuedMessage[];
}
export type GuestSessionNow = SharedSessionNow & GuestSessionLimits & { waitingOnOwner?: boolean; queued?: GuestQueuedMessage[] };

const guestPath = (id: string) => `/guest-sessions/${encodeURIComponent(id)}`;
/** The guest page's root: the header and the newest `limit` events, as a session link's page reads them. */
export const getGuestSession = (id: string, limit: number) =>
  api<GuestSession>(`${guestPath(id)}?limit=${limit}&maxPayload=${MAX_EVENT_PAYLOAD}`);
export const getGuestEventPage = (id: string, opts: { before: number; limit: number }) =>
  api<{ events: SharedEvent[]; markers?: TimelineMarker[]; hasMore: boolean }>(
    `${guestPath(id)}/events?before=${opts.before}&limit=${opts.limit}&maxPayload=${MAX_EVENT_PAYLOAD}`,
  );
export const getGuestEventsAfter = (id: string, opts: { after: number; limit: number }) =>
  api<GuestSessionNow>(`${guestPath(id)}/events?after=${opts.after}&limit=${opts.limit}&maxPayload=${MAX_EVENT_PAYLOAD}`);
export const getGuestEventFull = (id: string, seq: number) => api<SharedEvent>(`${guestPath(id)}/events/${seq}`);
/** The guest page's stream (docs/session-viewer-stream-design.md §3): the sign-in rides `access_token`, as on the
 *  owner's stream, since EventSource sends no header; `sinceSeq` replays only what came after it. */
export const guestStreamUrl = (id: string, sinceSeq?: number): string => {
  const tok = encodeURIComponent(getToken() ?? '');
  const since = sinceSeq && sinceSeq > 0 ? `&sinceSeq=${sinceSeq}` : '';
  return `/api${guestPath(id)}/stream?access_token=${tok}${since}&maxPayload=${MAX_EVENT_PAYLOAD}`;
};
/** Object URL for an inline image in the guest page's transcript, read through the guest door (the owner's
 *  `/attachments/:id` is theirs alone). Caller revokes it. */
export const fetchGuestAttachmentObjectUrl = async (id: string, attachmentId: string): Promise<string> => {
  const res = await authedFetch(`/api${guestPath(id)}/attachments/${encodeURIComponent(attachmentId)}`);
  return userFileUrl(await attachmentBlob(res, attachmentId));
};
/** A guest's image for their next message, through the guest door (multipart, as `uploadAttachment`): a PNG, JPEG,
 *  WebP or GIF of at most 5MB, the owner composer's images. Returns the id `sendGuestTurn` names it by. */
export const uploadGuestAttachment = async (id: string, file: File): Promise<{ id: string }> => {
  const form = new FormData();
  form.append('file', file);
  const res = await authedFetch(`/api${guestPath(id)}/attachments`, { method: 'POST', body: form });
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({ message: res.statusText }))) as { message?: string };
    throw new ApiError(msg.message || res.statusText, res.status);
  }
  return (await res.json()) as { id: string };
};
/** A guest's message: words and the images they uploaded here, a turn of the owner's session (resumed when it has
 *  ended). Accepts `intent: 'NEXT_TURN'` and `skipTranslation`/`optimizedTranslation` like the owner's send. */
export const sendGuestTurn = (
  id: string,
  body: {
    clientTurnId: string;
    content: string;
    intent?: 'NEXT_TURN';
    attachmentIds?: string[];
    skipTranslation?: true;
    optimizedTranslation?: string;
  },
) =>
  api<{ turnId: string; revived: boolean; placement?: SessionTurnPlacement }>(`${guestPath(id)}/turns`, {
    method: 'POST',
    body,
  });
/** The guest's own messages not delivered yet, queued or held for their translation, oldest first. */
export const getGuestTurns = (id: string) => api<GuestQueuedTurn[]>(`${guestPath(id)}/turns`);
/** A guest's own message held because its translation failed: translate it again. */
export const retryGuestTurnTranslation = (id: string, turnId: string) =>
  api<TranslationActionResponse>(`${guestPath(id)}/turns/${encodeURIComponent(turnId)}/translation/retry`, {
    method: 'POST',
  });
/** A guest's own message held because its translation failed: deliver it untranslated. */
export const sendGuestTurnAsWritten = (id: string, turnId: string) =>
  api<TranslationActionResponse>(`${guestPath(id)}/turns/${encodeURIComponent(turnId)}/translation/send-as-written`, {
    method: 'POST',
  });
/** Withdraw one of the guest's own messages still waiting in the queue (only before the runner picks it up). */
export const cancelGuestTurn = (id: string, turnId: string) =>
  api(`${guestPath(id)}/turns/${encodeURIComponent(turnId)}`, { method: 'DELETE' });
/** Send one of the guest's own queued messages into the turn running now. */
export const steerGuestTurn = (id: string, turnId: string) =>
  api<{ turnId: string; seq: number; kind: ConversationTurnKind; placement: SessionTurnPlacement; targetTurnId?: string }>(
    `${guestPath(id)}/turns/${encodeURIComponent(turnId)}/steer`,
    { method: 'POST' },
  );
/** A guest's ✦ Optimize (`POST /guest-sessions/:id/prompt-optimizations`): reads only the shared transcript turns.
 *  Refusals: 404 (no live invitation), 409 PROMPT_OPTIMIZER_OFF, 400, 429 PROMPT_OPTIMIZER_DAILY_LIMIT, 422. */
export const optimizeGuestPrompt = (id: string, body: GuestPromptOptimizationRequest, signal?: AbortSignal) =>
  api<PromptOptimization>(`${guestPath(id)}/prompt-optimizations`, { method: 'POST', body, signal });

/** The public attachment route: no bearer, so a browser can be sent straight to it. */
export const sharedAttachmentUrl = (token: string, id: string): string =>
  `/api/shared/${encodeURIComponent(token)}/attachments/${encodeURIComponent(id)}`;

/** Object URL for an inline image in a shared transcript, via the public attachment route
 *  (no bearer). Caller revokes it. Mirrors fetchAttachmentObjectUrl for the shared page. */
export const fetchSharedAttachmentObjectUrl = async (token: string, id: string): Promise<string> => {
  const res = await fetch(sharedAttachmentUrl(token, id));
  return userFileUrl(await attachmentBlob(res, id));
};

export const fetchSharedArtifactObjectUrl = async (token: string, artifactPath: string): Promise<string> => {
  const res = await fetch(
    `/api/shared/${encodeURIComponent(token)}/artifacts?path=${encodeURIComponent(artifactPath)}`,
  );
  if (!res.ok) throw new Error(`artifact ${artifactPath}: ${res.status}`);
  return userFileUrl(await res.blob());
};

/** One file a worktree-isolated session changed (git diff baseSha..branch); additions/
 *  deletions are -1 for binary files. Mirrors @orbit/shared ChangedFile. */
export interface SessionChangedFile {
  path: string;
  additions: number;
  deletions: number;
  status: string;
}

/** Compact row returned by GET /sessions. The API evolves independently of this console, so the
 * existing row fields remain open. */
export type SessionListItem = Record<string, any> & {
  id: string;
  /** The list's order key: moves only when the session changes for its owner. Absent from older servers (createdAt then). */
  listedAt?: string | null;
  /** The engine the session runs on, recorded at its creation and never changed (null only when an
   *  older replica wrote it and nobody can tell). `provider` is the credential it spends. */
  engine?: string | null;
  /** The folder of its workspace it is filed in; null (or absent, from an older server) for none. */
  folderId?: string | null;
  runState?: string | null;
  lifecycleState?: string | null;
  filingState?: string | null;
  sessionState?: string | null;
  runStatus?: string | null;
  status?: string | null;
  /** The rolling recap and when the server wrote it (0418), the list's preferred line: shown in
   *  place of lastAssistantText while it is set. Null (or absent, from an older server) on a
   *  session no pass has recapped yet. */
  recapText?: string | null;
  recapAt?: string | null;
  /** Who sent the unanswered message the row previews (`lastUserText`), when another Orbit session
   *  did: the row names that session instead of saying "You" (docs/session-list-projects-design.md
   *  §3.5). Null for the owner's own words; absent from an older server, where every message reads as
   *  the owner's, as it always did. */
  lastUserFrom?: SessionMessageFrom | null;
  /** That the unanswered message is Orbit's own (a coordinator's notification, a watch's wake, the
   *  owner's answer handed on…), with the notification card its line is written from: the row says
   *  `Orbit: …` (docs/session-list-projects-design.md §3.5). Null for anybody else's words; absent
   *  from an older server. */
  lastUserFromOrbit?: OrbitMessageFrom | null;
  /** Who sent it when somebody outside Orbit did — a Feishu group's member (docs/feishu-bot-design.md
   *  §8.2): the row says `From Feishu · <name>` instead of "You". Null for anybody else; absent from an
   *  older server. */
  lastUserFromExternal?: ExternalMessageFrom | null;
};

/** The repair conversation attached to a merge recovery on its parent session. */
export interface MergeRepairSession {
  id: string;
  title?: string | null;
  runState?: string | null;
  runStatus?: string | null;
  status?: string | null;
  lifecycleState?: string | null;
  sessionState?: string | null;
  error?: string | null;
  completedAt?: string | null;
  /** When its turn last ended (it moves with activity during a turn) and when it finished. Absent from older servers. */
  lastTurnAt?: string | null;
  finishedAt?: string | null;
  /** What it last said — for a repair waiting on the owner, what it asked — clipped to 200 characters. */
  lastAssistantText?: string | null;
}

/** The tiers a task can be suggested at (`task.modelHint`, docs/model-routing-design.md §3.1). */
export type ModelHintLevel = 'S' | 'M' | 'L' | 'XL';

/** One tier of a task's Suggested picker, resolved by the server for the task's engine on its
 *  Agent's runner (`modelHintOptions`, §7.5). model, label and effort are null where the engine has
 *  no tier table or no runner has reported its models. */
export interface ModelHintOption {
  level: ModelHintLevel;
  /** The engine the model runs on. Absent from older servers. */
  engine?: string | null;
  provider: string | null;
  model: string | null;
  label: string | null;
  effort: string | null;
}

/** The routing decision a task run was planned with (§7.5), as the task detail's runs and the
 *  session detail carry it. `level` null = not routed; `applied` false = shadow, what smart
 *  selection would have picked while the run used the Agent's own model. */
export interface TaskRunRoute {
  level: ModelHintLevel | null;
  provider: string;
  model: string | null;
  effort: string | null;
  applied: boolean;
  /** One tier above the previous run, because that run failed. */
  escalated: boolean;
  /** The router's own sentences, shown as they are. */
  reasons: string[];
  /** The §7.5 sentence when the run went elsewhere because its pin could not run; else null. */
  relaxedRun?: string | null;
  policyVersion: number;
  decidedAt: string;
}

/** A single session's detail, as returned by GET /sessions/:id. Only the fields the web
 *  reads are typed; `branch`/`baseSha`/`changedFiles`/`isolationStatus` carry the
 *  per-session git worktree result (null until the runner reports completion). */
export interface SessionDetail extends WorkAccess {
  id: string;
  /** A free-model trial session (POST /sessions `freeTrial`, migration 2144): its model pill says "Free trial"
   *  while it runs a free model. Optional, because an older server does not send it. */
  freeTrial?: boolean;
  /** What drives the session (contract §2.9 LS6): `LANDING` is platform work with no engine.
   *  Optional, because a server that predates the column does not send it. */
  sessionKind?: 'CONVERSATION' | 'LANDING';
  /** A LANDING session's subject view (§2.9 LS1/LS6): its attempt, phase, checks, liveness,
   *  timeline and todos. Present on a landing and on the pre-generated id before its row exists. */
  landing?: SessionLandingView | null;
  /** What keeps this session in Trash past its 30 days, when it is there. Optional, because an older server does not send it. */
  trashHold?: TrashHold | null;
  /** Latest run outcome and sidebar lifecycle location are independent product dimensions. */
  runState?: string;
  lifecycleState?: string;
  /** Legacy API name retained during rolling upgrades. */
  filingState?: string;
  capabilities?: SessionCapabilities;
  /** Legacy mixed product lifecycle retained during migration. */
  sessionState?: string;
  /** Explicit runner/process state. `status` is its legacy alias. */
  runStatus?: string;
  status?: string;
  /** The three-state field and the facts beside it (contracts/session-state.contract.json). Absent from an
   *  older control plane; read through lib/sessionState (sessionPhaseOf, sessionReleasedOf). */
  phase?: SessionPhase;
  released?: boolean;
  lastTurnOutcome?: SessionTurnOutcome | null;
  waitingOn?: SessionWaitingOn | null;
  title?: string;
  /** The Project this Session coordinates. Null for ordinary Sessions. */
  projectId?: string | null;
  projectTitle?: string | null;
  projectMembership?: SessionProjectMembership | null;
  /** The project's integration line, exposed for the existing worktree-bar display. */
  projectIntegrationRef?: string | null;
  prompt?: string | null;
  createdAt?: string;
  lastTurnAt?: string | null;
  /** The rolling recap and when the server wrote it (0418) — the same line the list row carries.
   *  Null on a session no pass has recapped yet. */
  recapText?: string | null;
  recapAt?: string | null;
  /** Who sent the unanswered message, as the list row carries it (`SessionListItem.lastUserFrom`). */
  lastUserFrom?: SessionMessageFrom | null;
  /** That Orbit wrote it, as the list row carries it (`SessionListItem.lastUserFromOrbit`). */
  lastUserFromOrbit?: OrbitMessageFrom | null;
  /** Which chat door opened it (`SessionChatOrigin`); null, or absent from an older server, for any other session. */
  chatOrigin?: string | null;
  /** Where a session opened from Feishu or DingTalk was started, and who else is sent the next answer. Null, or absent from
   *  an older server, when only the owner reads there. */
  chatPlace?: SessionChatPlace | null;
  answersTo?: SessionChatPlace | null;
  /** And when somebody outside Orbit sent it (`SessionListItem.lastUserFromExternal`). */
  lastUserFromExternal?: ExternalMessageFrom | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  error?: string | null;
  endReason?: string | null;
  source?: string | null;
  assignedRunnerId: string | null;
  /** The workspace machine it was placed on, and the ones it did not start on and why (lib/machinePlacement.ts). */
  workspaceMachineId?: string | null;
  skippedMachines?: SkippedMachine[] | null;
  /** The engine the session runs on, fixed for its life; `provider` is the credential it spends,
   *  which can move to another one the engine runs (docs/provider-engine-contract.md §6.1). */
  engine?: string | null;
  provider?: string | null;
  /** The owner's intent: the stored mode, which normalization never rewrites (SessionPermissionModeFacts). */
  permissionMode?: string | null;
  /** The mode the session's engine is actually running in, and when it was recorded: null until a claim records
   *  one; optional, because an older server does not send it. */
  actualPermissionMode?: string | null;
  actualPermissionModeAt?: string | null;
  /** How the mode running came to be: the newest changes, oldest first, each with what made it. */
  permissionModeChanges?: SessionPermissionModeChange[];
  /** Whether older changes than those are recorded (getSessionPermissionModeChanges); absent from an older server. */
  permissionModeChangesHasMore?: boolean;
  /** The newest correction to Auto Claude refused, while it still answers the newest change; null once a later change
   *  supersedes it. Its event may have paged out of the conversation loaded. Absent from an older server. */
  permissionModeCorrectionRefusal?: SessionPermissionModeCorrectionRefusal | null;
  /** The session's Agent Tools report (lib/agentTools): what its engine was given from Orbit and took, in the
   *  engine's own words. Null until the runner sends one; optional, because an older server does not send it. */
  agentTools?: AgentToolsReport | null;
  /** The routing decision this task run was planned with; null on any other session. */
  route?: TaskRunRoute | null;
  // The run's SOURCE, as the session row carries it (project-source-contract §6.1). `REFUSED` is a
  // baseline the runner would not start from — the run never became one — and `sourceRefusalCode`
  // with `sourceRefusalDetail` is why (the code, the ref and the machine's own words). UNBOUND on
  // every Legacy session, and the only state an ordinary session ever has.
  sourceState?: string | null;
  sourceRef?: string | null;
  sourceRefusalCode?: string | null;
  sourceRefusalDetail?: Record<string, unknown> | null;
  /** The SOURCE line of the task this session runs when that task was forked from a session
   *  (docs/task-fork-from-session-design.md §2.3), as the server words it; null otherwise.
   *  Optional, because an older server does not send it. */
  forkSource?: string | null;
  /** How the session was started; `SCHEDULE` is a scheduled task's run (docs/scheduled-tasks-design.md §6.3), and
   *  `scheduleRunId` names the run. Optional, because an older server does not send them. */
  runSource?: string | null;
  scheduleRunId?: string | null;
  /** The folder of its workspace it is filed in; null (or absent, from an older server) for none. */
  folderId?: string | null;
  /** On an account pool: the member its last claim dispatched on (null before the first). */
  poolMemberProviderId?: string | null;
  /** On a shared pool: the key its last claim chose (null before the first, or when none could run). */
  poolKeyId?: string | null;
  /** On a Codex pool of one's own ChatGPT accounts: the account this session runs on, as the masked
   *  view every response names one by (email + `…AB12`, never its id). Null until a claim records
   *  one, or on a session of any other kind. */
  poolCodexLogin?: CodexLogin | null;
  /** The Codex account picked for this session on the New Session screen; null follows the
   *  workspace's (`workspace.codexAccount`). */
  codexAccount?: string | null;
  /** That account was picked by hand, and the session stays on it: its usage limit waits for the
   *  reset. False is Automatic — Orbit moves the session to an account with room when it hits one. */
  codexAccountPinned?: boolean;
  /** The Claude account picked or chosen for this session; null follows the workspace's. */
  claudeAccount?: string | null;
  /** See codexAccountPinned. */
  claudeAccountPinned?: boolean;
  /** The Antigravity Google account picked or chosen for this session; null follows the workspace's. */
  antigravityAccount?: string | null;
  /** See codexAccountPinned. */
  antigravityAccountPinned?: boolean;
  /** The Kimi Code account picked or chosen for this session; null follows the workspace's. */
  kimiAccount?: string | null;
  /** See codexAccountPinned. */
  kimiAccountPinned?: boolean;
  /** The Cursor CLI account picked or chosen for this session; null follows the workspace's. */
  cursorAccount?: string | null;
  /** See codexAccountPinned. */
  cursorAccountPinned?: boolean;
  // When the armed auto-retry fires (null = nothing armed), and how many attempts this run of
  // failures has already spent. Drives the transcript's quota / provider-error card.
  retryAt?: string | null;
  retryAttempts?: number;
  // `defaultMergeTarget` is the branch this workspace's sessions merge into by default,
  // remembered from the last target the user switched to in the merge dropdown (null = the
  // runner's auto-detected default). Workspace-scoped, so it sticks across the workspace's sessions.
  // No `permissionMode` here on purpose: the posture belongs to the run, defaulted from the
  // account (UserPreferences.defaultPermissionMode).
  workspace: {
    id: string;
    name?: string;
    workDir?: string | null;
    deletedAt?: string | null;
    provider?: string | null;
    model?: string | null;
    effort?: string | null;
    defaultMergeTarget?: string | null;
    /** The Codex account this workspace's sessions run on; null is Default. */
    codexAccount?: string | null;
    /** The Claude account this workspace's sessions run on; null is Default. */
    claudeAccount?: string | null;
    /** The Antigravity Google account this workspace's sessions run on; null is Default. */
    antigravityAccount?: string | null;
    /** The Kimi Code account this workspace's sessions run on; null is Default. */
    kimiAccount?: string | null;
    /** The Cursor CLI account this workspace's sessions run on; null is Default. */
    cursorAccount?: string | null;
    /** A workspace cloned from GitHub (docs/github-workspace-design.md §4): its repository, and where the clone
     *  stands. All null for one that is not. */
    repoUrl?: string | null;
    githubRepoId?: string | null;
    cloneRef?: string | null;
    cloneState?: string | null;
    cloneError?: string | null;
  } | null;
  /** This session made its workspace (docs/first-workspace-contract.md §3.3): the conversation opens
   *  by saying so. Only the detail carries it. */
  createdWorkspace?: boolean;
  branch?: string | null;
  baseSha?: string | null;
  changedFiles?: SessionChangedFile[] | null;
  /** The branch's commits, base to tip, newest first, as the runner last read them. Null/absent from a
   *  runner too old to report them: the bar then counts files, as it did before. */
  branchCommits?: BranchCommit[] | null;
  isolationStatus?: string | null;
  // "Merge to main" outcome (see mergeSessionToMain): 'pending' while the runner works,
  // then 'merged' (mergedAt set) | 'conflict' | 'error' (mergeError carries why). Null
  // until the user clicks merge. 'pull_request': GitHub refused the push to the target
  // because of its rules, so the runner pushed a landing branch and the merge waits on the
  // pull request `mergePullRequest` describes (docs/design/protected-branch-landing.md §4.6).
  mergeStatus?: 'pending' | 'merged' | 'conflict' | 'error' | 'pull_request' | null;
  mergeError?: string | null;
  /** The pull request this session's Merge waits on or landed through; null for a direct push. */
  mergePullRequest?: LandingPullRequestView | null;
  /** This session's merge, waiting in line for a held branch. */
  queuedMerge?: QueuedMergeDto | null;
  /** A landing holds the branch: a merge pressed now would wait. */
  mergeHold?: SessionMergeHoldDto | null;
  mergeRecovery?: MergeRecovery | null;
  mergeRepairSession?: MergeRepairSession | null;
  mergeRecoveryAction?: MergeRecoveryAction | null;
  /** Non-null while a check a repair turn left owed waits for this session's own turn to end; the server then runs it. */
  mergeRepairTurnEndedAt?: string | null;
  mergeRecoverySupported?: boolean;
  /** When the merge operation now pending was requested. */
  mergeRequestedAt?: string | null;
  /** The runner this session runs on, as far as the merge slot names it. */
  assignedRunner?: { name?: string | null; displayName?: string | null; lastHeartbeatAt?: string | null } | null;
  mergedAt?: string | null;
  // The server-resolved merge target: an explicit choice, a project integration line, or the
  // workspace/runner default. Shown on the merged ✓ chip and used by Retry merge.
  mergeTarget?: string | null;
  // Candidate merge-target branches the runner reported for this session's repo (local
  // branches minus orbit/*), populating the dropdown. Empty for older runners → no dropdown.
  mergeTargets?: string[] | null;
  // Whether the branch already landed in the default target (main, else master) — the runner's
  // `git merge-base --is-ancestor` result. True → the bar shows a "✓ In main" chip instead of a
  // redundant Merge button (the work merged out-of-band, e.g. a command-line push). Null = not
  // reported (older runner / not recomputed since) → the bar keeps its mergeStatus behavior.
  branchMerged?: boolean | null;
  // The worktree's ACTUAL current HEAD branch, as last reported by the runner. Normally equals
  // `branch`; it differs when the workspace ran `git checkout -b` inside the worktree, moving the work
  // onto a branch Orbit isn't tracking. When it differs, the bar flags the divergence ("On <branch>
  // — not tracked") instead of a stale "✓ In main" and offers Adopt (re-points `branch` here).
  worktreeBranch?: string | null;
  // Live-worktree commit state (see commitSession). worktreeDirty drives the bar's primary
  // action — true → Commit, false → Merge — when the runner reports it (null = not reported,
  // so the bar falls back to the session lifecycle). commitStatus is 'pending' while the
  // runner commits, then 'committed' | 'nochange' | 'error' (commitError carries why).
  worktreeDirty?: boolean | null;
  commitStatus?: 'pending' | 'committed' | 'nochange' | 'discarded' | 'error' | null;
  commitError?: string | null;
  /** What the runner said alongside a terminal commit status. For a commit that went through:
   *  which background jobs were live in the checkout while it committed, and what it did about them
   *  (an abandoned index.lock it cleared, say). For 'error': its plain sentence about why and what to
   *  do, while git's own words stay in commitError. Null/absent when it said nothing (older runners,
   *  or nothing worth saying), which reads as "no detail line". */
  commitResultMessage?: string | null;
  // Public read-only sharing: the token behind the `/s/<token>` link that opens this session now,
  // or null when none does (never shared, turned off, or past its expiry). Drives the header's
  // "Shared · Live" and the menu's "Live link"; the Share dialog reads the link itself (getShareLink).
  shareToken?: string | null;
  sharedAt?: string | null;
  /** The Settings drawer's own fields (docs/mocks/session-settings). Optional: an older server sends none. */
  settings?: SessionSettings;
  usage?: SessionUsage;
  engineVersion?: string | null;
  /** The engine's own id for the conversation (Claude's session id, Codex's thread id). */
  runtimeSessionId?: string | null;
  completedAt?: string | null;
  /** Legacy API timestamp retained during rolling upgrades. */
  archivedAt?: string | null;
  deletedAt?: string | null;
  runningBgShells?: string[] | null;
}

/** Fetch one session by id (accepts a base62 public id or a raw UUID). Used to
 *  resolve the runner behind a `/sessions/:id` deep link and show its worktree output. */
export const getSession = (idOrPublicId: string, signal?: AbortSignal) =>
  api<SessionDetail>(`/sessions/${idOrPublicId}`, { signal });

/** One session request as it stands now — the state a request card shows (lib/sessionRequest). */
export const getSessionRequest = (requestId: string) =>
  api<SessionRequestView>(`/session-requests/${encodeURIComponent(requestId)}`);

/**
 * Open (or return) the conversation a task list is steered from.
 *
 * `created` distinguishes the two: the caller can drop the user straight into an existing
 * conversation, or say "opened a new one" when there wasn't one to return to. Calling it twice
 * yields the same session rather than a second one.
 */
export const openTaskListConsole = (idOrPublicId: string, workspaceId?: string) =>
  api<{ sessionId: string; created: boolean }>(`/task-lists/${idOrPublicId}/console`, {
    method: 'POST',
    body: workspaceId ? { workspaceId } : {},
  });

/** One changed file's full unified-diff text (git diff vs base). `patch` is absent for a
 *  binary file (shown via the stat instead) or one dropped for size; `truncated` marks the
 *  latter. Mirrors @orbit/shared FilePatch. Fetched lazily, only when a file's diff opens. */
export interface SessionFilePatch {
  path: string;
  patch?: string;
  truncated?: boolean;
  /** A picture's blur-up placeholder: a tiny JPEG data URL the runner made when it reported the diff,
   *  drawn blurred at the picture's size while its own bytes load. Absent for anything else, and from
   *  runners that predate it. */
  preview?: string;
  /** The picture's pixel size, sent with `preview`. */
  width?: number;
  height?: number;
}

/** The session's per-file diffs, kept off the session payload and fetched on demand when a
 *  file in the worktree status bar is opened (GET /sessions/:id/diff). */
export const getSessionDiff = (idOrPublicId: string) =>
  api<{ patches: SessionFilePatch[] }>(`/sessions/${idOrPublicId}/diff`);

/** Ask the live runner to recompute the worktree diff now (fixes a file listed but with no
 *  stored patch — "No diff to preview" — when the snapshot lagged the live worktree). The fresh
 *  diff lands asynchronously via the runner, so the caller refetches getSessionDiff after. */
export const refreshSessionDiff = (idOrPublicId: string) =>
  api<void>(`/sessions/${idOrPublicId}/diff/refresh`, { method: 'POST' });

/** A changed file's bytes as they are in the session's worktree now, for the diff drawer's preview
 *  of a binary file (GET /sessions/:id/worktree-file). The control plane has the session's runner
 *  read the file on every call, so a failure is the runner's: 404 gone from the checkout, 413 over
 *  the upload limit, 503 runner offline, 504 no answer in time — an ApiError carrying that status.
 *  Bearer-guarded like the attachment route, so callers draw the blob, never an `<img src>` here. */
export const getWorktreeFile = async (idOrPublicId: string, path: string, signal?: AbortSignal): Promise<Blob> => {
  const res = await authedFetch(
    `/api/sessions/${encodeURIComponent(idOrPublicId)}/worktree-file?path=${encodeURIComponent(path)}`,
    { signal, cache: 'no-store' },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
    throw new ApiError(typeof body?.message === 'string' ? body.message : res.statusText, res.status);
  }
  return res.blob();
};

/** Enable per-session worktree isolation for a workspace whose workDir isn't a git repo:
 *  flips `autoInitGit` so the runner `git init`s the dir (default .gitignore + baseline
 *  commit) on the workspace's next run, after which sessions isolate on their own branch. */
export const enableWorkspaceIsolation = (workspaceId: string) =>
  api(`/workspaces/${workspaceId}`, { method: 'PATCH', body: { autoInitGit: true } });

/** Turn a workspace's worktree isolation on or off: the no-branch notice's ✕ keeps a folder that is
 *  not a repository as it is (off), and its Undo puts the setting back (on). */
export const setWorkspaceWorktree = (workspaceId: string, enableWorktree: boolean) =>
  api(`/workspaces/${workspaceId}`, { method: 'PATCH', body: { enableWorktree } });

/** Ask this workspace's runner to clean up the shared checkout it works in: the runner saves whatever
 *  the checkout is holding onto an `orbit/rescue-*` branch, then returns it to HEAD. Queued for
 *  the runner's next heartbeat; the outcome arrives on the workspace's `repoCleanup`. */
export const cleanUpWorkspaceRepo = (workspaceId: string) =>
  api<{ repoCleanup?: { status: string; branch?: string | null; message?: string | null } | null }>(
    `/workspaces/${workspaceId}/repo-cleanup`,
    { method: 'POST' },
  );

/** The main checkout as the workspace's runner sees it now, with the patches of `diffPaths` — taken from `commit`
 *  (the full sha of one the snapshot lists) when given (docs/main-checkout-git-contract.md §10.4). */
export const getMainCheckout = (
  workspaceId: string,
  diffPaths: readonly string[] = [],
  signal?: AbortSignal,
  commit?: string,
) => {
  const params = diffPaths.map((p) => `diff=${encodeURIComponent(p)}`);
  if (commit) params.push(`commit=${encodeURIComponent(commit)}`);
  const q = params.join('&');
  return api<MainCheckoutView>(`/workspaces/${workspaceId}/main-checkout${q ? `?${q}` : ''}`, { signal });
};

/** Move, commit, push or rescue the main checkout. Repeating a requestId answers with the first request's state. */
export const postMainCheckoutAction = (workspaceId: string, body: MainCheckoutActionPost) =>
  api<MainCheckoutActionAnswer>(`/workspaces/${workspaceId}/main-checkout/actions`, { method: 'POST', body });

/** Cancel an action its runner has not been handed yet. */
export const cancelMainCheckoutAction = (workspaceId: string, requestId: string) =>
  api<MainCheckoutActionAnswer>(
    `/workspaces/${workspaceId}/main-checkout/actions/${encodeURIComponent(requestId)}/cancel`,
    { method: 'POST' },
  );
