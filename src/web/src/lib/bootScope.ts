/**
 * How the first-paint `#boot` splash behaves for each address:
 * - `'app'`: signed-in pages App.tsx draws inside `<AppShell>` (excluding pure redirects into Settings) — shows the
 *   progress bar with "Loading your workspace…" and pre-warms the workspace, runner and drawer reads.
 * - `'page'`: every other gated route (Settings, Admin, CLI login, the runner browser, Settings redirects, unknown
 *   routes, and signed-out setup-status checks) — shows the progress bar with "Loading…" and holds the splash until
 *   the page's own first reads (or the setup check) have landed, without pre-warming the workspace.
 * - `null`: bypass routes (sign-in, public share links, the help center, legal/download pages, preview handoff, and
 *   the prerendered public homepage when signed out) — no progress bar and no BootGate data hold.
 *
 * `public/theme-boot.js` runs before the bundle and keeps a copy for the first paint; `bootScope.test.ts` holds both
 * to App.tsx's route table.
 */
export type BootSplashMode = 'app' | 'page' | null;

const BYPASS_PAGES: ReadonlySet<string> = new Set([
  '/login', '/enroll', '/setup', '/team-invite', '/join', '/privacy', '/delete-account', '/delete-data', '/download', '/preview/open',
]);

const WORKSPACE_PAGES: ReadonlySet<string> = new Set([
  '', 'account', 'agents', 'documents', 'drive', 'files', 'following', 'get-started', 'guide', 'invite', 'lists', 'projects',
  'runners', 'scheduled', 'sessions', 'tasks', 'teams', 'waiting', 'welcome', 'wiki', 'workspaces',
]);

/** Strip a team's `/a/<slug>` prefix so raw `location.pathname` and router pathnames classify identically. */
export const bootRoutePathname = (pathname: string): string =>
  pathname.replace(/^\/a\/[^/]+(?=\/|$)/, '') || '/';

/** Routes that open at once without holding the `#boot` splash for data or setup-status. */
export const isBootBypass = (pathname: string): boolean => {
  const path = bootRoutePathname(pathname);
  return BYPASS_PAGES.has(path) || path.startsWith('/s/') || path === '/help' || path.startsWith('/help/');
};

/** `pathname` is the router's own (or a raw pathname): whether a signed-in load pre-warms the workspace. */
export const loadsWorkspace = (pathname: string): boolean => {
  const path = bootRoutePathname(pathname);
  return (
    WORKSPACE_PAGES.has(path.split('/')[1] ?? '') &&
    // Only /runners/register and /runners/:id/new open in the shell; /runners and /runners/:id redirect to Settings,
    // and /runners/:id/browser opens in a tab of its own outside the shell.
    (!path.startsWith('/runners') || /^\/runners\/(?:register|[^/]+\/new)\/?$/.test(path)) &&
    // Legacy storage and wiki settings addresses redirect straight to Settings.
    !/^\/(?:drive|files|documents)\/storage(?:\/|$)/.test(path) &&
    !/^\/wiki\/[^/]+\/settings\/?$/.test(path)
  );
};

export function bootSplashMode(
  pathname: string,
  { signedIn, publicHome = false }: { signedIn: boolean; publicHome?: boolean },
): BootSplashMode {
  const path = bootRoutePathname(pathname);
  if (isBootBypass(path) || (!signedIn && path === '/' && publicHome)) return null;
  return signedIn && loadsWorkspace(path) ? 'app' : 'page';
}
