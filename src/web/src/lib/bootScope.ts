/**
 * Which addresses open the workspace, and so load it behind the splash ("Loading your workspace…"): the pages
 * App.tsx draws inside <AppShell>, by the first word of their address, and the root. Everything else — Settings,
 * a handoff, a page added tomorrow — gets the logo alone and reads only what it draws, so a page nobody listed
 * here is never held behind a workspace it does not use.
 *
 * public/theme-boot.js runs before the bundle and keeps a copy for the first paint. bootScope.test.ts holds both to
 * App.tsx's own routes.
 */
const WORKSPACE_PAGES: ReadonlySet<string> = new Set([
  '', 'account', 'agents', 'documents', 'drive', 'files', 'following', 'get-started', 'guide', 'infrastructure', 'invite', 'lists', 'projects',
  'providers', 'runners', 'scheduled', 'sessions', 'tasks', 'teams', 'waiting', 'welcome', 'wiki', 'workspaces',
]);

/** `pathname` is the router's own: without a team's `/a/<slug>` in front. */
export const loadsWorkspace = (pathname: string): boolean =>
  WORKSPACE_PAGES.has(pathname.split('/')[1] ?? '') &&
  // The runner's browser, in a tab of its own outside the shell.
  !/^\/runners\/[^/]+\/browser\/?$/.test(pathname);
