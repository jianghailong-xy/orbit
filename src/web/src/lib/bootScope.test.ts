// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadsWorkspace } from './bootScope';

/**
 * Pages outside the app shell kept opening behind "Loading your workspace…" because each had to be listed as an
 * exception. Now the workspace's pages are the ones listed, and App.tsx's route table says whether the list is right.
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

// Old addresses that only send the visitor on to another page, so what they load first does not matter.
const REDIRECTS = ['/admin/providers', '/workspaces/x/sessions/x', '/agents/x/sessions/x'];
const table = routes().filter(({ path }) => !REDIRECTS.includes(path));

/** What theme-boot.js marks the page as at `path`, before the app loads. */
function marked(path: string, token = true): string | null {
  document.documentElement.removeAttribute('data-boot');
  localStorage.clear();
  if (token) localStorage.setItem('orbit_token', 'token');
  vi.stubGlobal('location', { pathname: path, hostname: 'orbit.invalid' });
  boot();
  return document.documentElement.getAttribute('data-boot');
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute('data-boot');
});

describe('which pages load the workspace', () => {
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

  it('is exactly the pages App.tsx draws in the app shell', () => {
    expect(table.filter(({ path, inShell }) => loadsWorkspace(path) !== inShell)).toEqual([]);
  });

  it('is what theme-boot.js paints first, in a team too', () => {
    for (const { path, inShell } of table) {
      expect([path, marked(path)]).toEqual([path, inShell ? 'app' : null]);
      expect([path, marked(`/a/acme${path}`)]).toEqual([path, inShell ? 'app' : null]);
    }
  });

  it('is no page for a signed-out visitor, nor an address nobody listed', () => {
    expect(marked('/sessions/x', false)).toBeNull();
    expect(marked('/added-tomorrow')).toBeNull();
    expect(loadsWorkspace('/added-tomorrow')).toBe(false);
  });
});
