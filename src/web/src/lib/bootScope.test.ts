// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootSplashMode, isBootBypass, loadsWorkspace, type BootSplashMode } from './bootScope';

/**
 * Hold both `lib/bootScope.ts` and `public/theme-boot.js` to `App.tsx`'s route table across every route:
 * - workspace routes in `<AppShell>` get `data-boot="app"` when signed in;
 * - Settings, Admin, Settings-bound redirects, runner browser, CLI login, and signed-out setup checks get `data-boot="page"`;
 * - bypass routes and the signed-out public homepage get `null` (no progress bar, no BootGate data hold).
 */
const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const boot = new Function(readFileSync(resolve(process.cwd(), 'public/theme-boot.js'), 'utf8'));

/** Every address in App.tsx's table, and whether <AppShell> draws it. */
function routes(): Array<{ path: string; inShell: boolean }> {
  const found: Array<{ path: string; inShell: boolean }> = [];
  const open: Array<{ path: string; shell: boolean }> = [];
  for (let at = app.indexOf('<Routes>'); at < app.indexOf('</Routes>');) {
    const next = /<Route\s|<\/Route>/g;
    next.lastIndex = at;
    const tag = next.exec(app);
    if (!tag) break;
    if (tag[0] === '</Route>') {
      open.pop();
      at = next.lastIndex;
      continue;
    }
    // The tag ends at the first `>` outside its {…} attributes.
    let end = next.lastIndex;
    for (let depth = 0; depth > 0 || app[end] !== '>'; end += 1) {
      if (app[end] === '{') depth += 1;
      if (app[end] === '}') depth -= 1;
    }
    const source = app.slice(tag.index, end + 1);
    const own = /^<Route\s+(?:[^{]*?\s)?path="([^"]+)"/.exec(source)?.[1] ?? '';
    const parent = open.at(-1) ?? { path: '', shell: false };
    const path = own.startsWith('/') ? own : own ? `${parent.path}/${own}` : parent.path;
    const shell = parent.shell || source.includes('<AppShell />');
    if (source.endsWith('/>')) {
      if (own !== '*') found.push({ path: (path || '/').replace(/:\w+/g, 'x').replace('*', 'x'), inShell: shell });
    } else {
      open.push({ path, shell });
    }
    at = end + 1;
  }
  return found;
}

// Legacy routes inside <AppShell> that redirect straight into /settings/* (so pre-warming the workspace is wasted),
// and legacy routes outside <AppShell> that redirect straight into /sessions/:id (so pre-warming the workspace fits).
const SETTINGS_REDIRECTS = new Set([
  '/infrastructure',
  '/providers',
  '/providers/x',
  '/admin/providers',
  '/drive/storage',
  '/drive/storage/x/x',
  '/wiki/x/settings',
  '/runners',
  '/runners/x',
]);
const SHELL_REDIRECTS = new Set(['/workspaces/x/sessions/x', '/agents/x/sessions/x']);
const table = routes();

/** What theme-boot.js marks the page as at `path`, before the app loads. */
function marked(
  path: string,
  { token = true, homepage = false }: { token?: boolean; homepage?: boolean } = {},
): BootSplashMode {
  document.documentElement.removeAttribute('data-boot');
  if (homepage) document.documentElement.setAttribute('data-homepage', 'on');
  else document.documentElement.removeAttribute('data-homepage');
  localStorage.clear();
  if (token) localStorage.setItem('orbit_token', 'token');
  vi.stubGlobal('location', { pathname: path, hostname: 'orbit.invalid' });
  boot();
  return (document.documentElement.getAttribute('data-boot') as BootSplashMode) ?? null;
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute('data-boot');
  document.documentElement.removeAttribute('data-homepage');
});

describe('boot splash classification across the route table', () => {
  it('reads the whole route table', () => {
    const at = (path: string) => table.find((route) => route.path === path)?.inShell;
    expect(at('/')).toBe(true);
    expect(at('/sessions/x')).toBe(true);
    expect(at('/wiki/x/plan')).toBe(true);
    expect(at('/preview/open')).toBe(false);
    expect(at('/settings/general')).toBe(false);
    expect(at('/s/x')).toBe(false);
    expect(table.length).toBeGreaterThan(100);
  });

  it('pre-warms the workspace only for pages that actually open in the app shell (excluding Settings redirects)', () => {
    expect(
      table.filter(({ path, inShell }) => {
        const expected = (inShell && !SETTINGS_REDIRECTS.has(path)) || SHELL_REDIRECTS.has(path);
        return loadsWorkspace(path) !== expected;
      }),
    ).toEqual([]);
  });

  it('matches theme-boot.js across every route — signed in or out, in a team, and with the public homepage on', () => {
    for (const { path } of table) {
      const signedInExpected: BootSplashMode = isBootBypass(path)
        ? null
        : loadsWorkspace(path)
          ? 'app'
          : 'page';
      expect([path, bootSplashMode(path, { signedIn: true })]).toEqual([path, signedInExpected]);
      expect([path, marked(path, { token: true })]).toEqual([path, signedInExpected]);
      expect([path, marked(`/a/acme${path}`, { token: true })]).toEqual([path, signedInExpected]);

      const signedOutExpected: BootSplashMode = isBootBypass(path) ? null : 'page';
      expect([path, bootSplashMode(path, { signedIn: false })]).toEqual([path, signedOutExpected]);
      expect([path, marked(path, { token: false })]).toEqual([path, signedOutExpected]);
    }

    // Signed-out public homepage bypasses #boot so prerendered marketing HTML paints at once; signed-in loads the app.
    expect(bootSplashMode('/', { signedIn: false, publicHome: true })).toBeNull();
    expect(marked('/', { token: false, homepage: true })).toBeNull();
    expect(bootSplashMode('/', { signedIn: true, publicHome: true })).toBe('app');
    expect(marked('/', { token: true, homepage: true })).toBe('app');

    // Unknown addresses still show the generic gated progress bar ('page'), without pre-warming the workspace.
    expect(loadsWorkspace('/added-tomorrow')).toBe(false);
    expect(bootSplashMode('/added-tomorrow', { signedIn: true })).toBe('page');
    expect(marked('/added-tomorrow', { token: true })).toBe('page');
  });
});
