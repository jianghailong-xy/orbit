/**
 * Usage analytics through Google Analytics 4 (gtag.js).
 *
 * Off unless the build was given a measurement ID (GA_MEASUREMENT_ID, baked in as
 * __GA_MEASUREMENT_ID__), so a self-hosted deployment sends nothing to Google. The web image widens its
 * Content-Security-Policy for Google's hosts only in that case (src/web/Dockerfile).
 *
 * Nothing a person wrote reaches Google: a page is reported as its route pattern (`/sessions/:id`,
 * never a session's id, a share link's token or a wiki topic's name), the page title is that pattern
 * too, and an API call is reported by its scrubbed endpoint and status, never its body or message.
 */

declare const __GA_MEASUREMENT_ID__: string;

type Params = Record<string, string | number | boolean>;

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

const measurementId = (): string =>
  typeof __GA_MEASUREMENT_ID__ === 'string' ? __GA_MEASUREMENT_ID__ : '';

let started = false;

/** gtag's own shim: it reads `arguments` objects off dataLayer, so this cannot be an arrow function. */
function gtag(..._args: unknown[]): void {
  // eslint-disable-next-line prefer-rest-params
  (window.dataLayer ??= []).push(arguments);
}

/** Loads gtag.js once, when a measurement ID was built in. Page views are sent by trackPageView. */
export function initAnalytics(id: string = measurementId()): void {
  if (!id || started) return;
  started = true;
  gtag('js', new Date());
  gtag('config', id, {
    send_page_view: false,
    // The first hit would otherwise carry the raw address, whose path may hold a share link's token.
    page_location: location.origin + routePattern(location.pathname),
    page_title: routePattern(location.pathname),
    page_referrer: scrubReferrer(document.referrer),
  });
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(script);
}

export const analyticsEnabled = (): boolean => started;

/** Sends one event. A no-op while analytics is off. */
export function track(event: string, params: Params = {}): void {
  if (!started) return;
  gtag('event', event, params);
}

let lastPage = '';

export function trackPageView(pathname: string): void {
  const page = routePattern(pathname);
  if (!started || page === lastPage) return;
  const referrer = lastPage ? location.origin + lastPage : scrubReferrer(document.referrer);
  lastPage = page;
  gtag('event', 'page_view', {
    page_location: location.origin + page,
    page_title: page,
    page_referrer: referrer,
  });
}

/**
 * Every static word the app's routes use (App.tsx `path="..."`). A path segment in this set is kept;
 * anything else — an id, a token, a slug somebody typed — becomes `:id`. analytics.test.ts fails when
 * App.tsx gains a route word this set lacks.
 */
export const ROUTE_WORDS: ReadonlySet<string> = new Set([
  'a', 'access-tokens', 'account', 'activity', 'admin', 'agents', 'appearance', 'apps', 'audit-log', 'az', 'billing', 'browse', 'browser', 'c',
  'change', 'cli-login', 'connect-group', 'd', 'delete-account', 'delete-data', 'dingtalk', 'documents', 'download', 'drive', 'e', 'email', 'enroll',
  'feishu', 'files', 'following', 'g', 'general', 'get-started', 'github', 'guide', 'help', 'help-feedback', 'infrastructure',
  'integrations', 'invite', 'join', 'keys', 'lists', 'login', 'machines', 'managed', 'members', 'model-tiers', 'new', 'notifications', 'open', 'orbit-models',
  'plan', 'pools', 'preview', 'privacy', 'profile', 'projects', 'providers', 'questions', 'register', 'review',
  'routing', 'routing-report', 'run', 'runners', 's', 'sandboxes', 'scheduled', 'secrets', 'sessions',
  'settings', 'setup', 'shared-links', 'sign-in', 'storage', 't', 'tasks', 'team', 'team-invite', 'teams', 'tiers', 'trash', 'usage', 'user-feedback', 'visibility', 'waiting',
  'welcome', 'whats-new', 'wiki', 'wikis', 'workspaces',
]);

/** `/s/AbC123/c/XyZ` -> `/s/:id/c/:id`. */
export function routePattern(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean);
  return '/' + segments.map((s) => (ROUTE_WORDS.has(s) ? s : ':id')).join('/');
}

function scrubReferrer(referrer: string): string {
  if (!referrer) return '';
  try {
    const url = new URL(referrer);
    // Another site's address is the referral GA is for; one of ours is scrubbed like any page.
    return url.origin === location.origin ? url.origin + routePattern(url.pathname) : url.origin;
  } catch {
    return '';
  }
}

/**
 * An API endpoint with its ids taken out: `/sessions/AbC123XyZ/turns/current-work-routing` ->
 * `/sessions/:id/turns/current-work-routing`. A segment stays when it reads as a lowercase word
 * (`execute`, `batch-delete`, an engine's name); a base62 id, a UUID or an encoded name does not. What
 * follows `articles`, `docs` or `topics` is a slug somebody wrote, lowercase or not, and goes too.
 */
export function endpointPattern(path: string): string {
  const bare = path.split('?')[0] ?? '';
  const segments = bare.split('/').filter(Boolean);
  return '/' + segments
    .map((s, i) => (/^[a-z]+(-[a-z]+)*$/.test(s) && !SLUG_PARENTS.has(segments[i - 1] ?? '') ? s : ':id'))
    .join('/');
}

const SLUG_PARENTS: ReadonlySet<string> = new Set(['articles', 'docs', 'topics']);

/** The writes worth a name of their own; every other write is `api_write` with its endpoint. */
const CORE_EVENTS: Record<string, string> = {
  'POST /sessions': 'session_create',
  'POST /sessions/:id/turns/current-work-routing': 'message_send',
  'POST /sessions/:id/turns': 'message_send',
  'POST /sessions/:id/resume': 'message_send',
  'POST /guest-sessions/:id/turns': 'message_send',
  'POST /sessions/:id/end': 'session_end',
  'POST /sessions/:id/archive': 'session_archive',
  'POST /tasks': 'task_create',
  'POST /tasks/:id/execute': 'task_start',
  'POST /tasks/:id/comments': 'task_comment',
  'POST /projects': 'project_create',
  'POST /schedules/drafts': 'schedule_create',
  'POST /share-links': 'share_link_create',
  'POST /runners/:id/install': 'engine_install',
  'POST /auth/login': 'login',
  'POST /auth/google/exchange': 'login',
};

/** Called by api() for every request it makes. Reads are not reported; writes and failures are. */
export function trackApiCall(method: string, path: string, status: number): void {
  if (!started) return;
  const endpoint = endpointPattern(path);
  if (status >= 400) {
    track('api_error', { method, endpoint, status });
    return;
  }
  if (method === 'GET' || method === 'HEAD') return;
  const key = `${method} ${endpoint}`;
  const named = CORE_EVENTS[key];
  if (named === 'login') track('login', { method: endpoint.includes('google') ? 'google' : 'password' });
  else if (named) track(named);
  else track('api_write', { method, endpoint });
}

/** Test seam: forget that analytics was started. */
export function resetAnalyticsForTest(): void {
  started = false;
  lastPage = '';
  window.dataLayer = [];
}
