// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The page's Content-Security-Policy (src/web/nginx.conf) runs no inline script, so the shell may carry
 * none: one would silently stop running on every page, in every browser, the day it was added.
 */

const shellSource = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const shell = new DOMParser().parseFromString(shellSource, 'text/html');
const themeBoot = resolve(process.cwd(), 'public/theme-boot.js');

describe('the SPA shell', () => {
  it('has no inline script', () => {
    const scripts = [...shell.querySelectorAll('script')];
    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts.filter((script) => !script.src).map((script) => script.textContent)).toEqual([]);
  });

  it('has no event handler attribute', () => {
    const handlers = [...shell.querySelectorAll('*')].flatMap((element) =>
      [...element.attributes].map((attribute) => attribute.name).filter((name) => name.startsWith('on')),
    );
    expect(handlers).toEqual([]);
  });

  it('holds first paint for the theme: a classic script ahead of the body, from a file the build copies as it is', () => {
    const inHead = [...shell.head.querySelectorAll('script')];
    expect(inHead.map((script) => script.getAttribute('src'))).toEqual(['/theme-boot.js']);
    expect(inHead[0].type).toBe('');
    expect(inHead[0].async || inHead[0].defer).toBe(false);
    expect(existsSync(themeBoot)).toBe(true);
    // It reads theme-color, so that has to be parsed by the time it runs.
    expect(shellSource.indexOf('id="theme-color"')).toBeLessThan(shellSource.indexOf('/theme-boot.js'));
  });

});

describe('public/theme-boot.js', () => {
  const run = new Function(readFileSync(themeBoot, 'utf8'));
  const prefersDark = (dark: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: dark }));
  const painted = () => [
    document.documentElement.getAttribute('data-theme'),
    document.getElementById('theme-color')?.getAttribute('content'),
  ];

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.head.innerHTML = '<meta id="theme-color" name="theme-color" content="#ffffff" />';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ['dark', false, 'dark', '#202023'],
    ['dark', true, 'dark', '#202023'],
    ['light', true, 'light', '#ffffff'],
    ['system', true, 'dark', '#202023'],
    ['system', false, 'light', '#ffffff'],
    [null, true, 'dark', '#202023'],
    [null, false, 'light', '#ffffff'],
  ])('with %s chosen and a dark OS %s, paints %s', (choice, osDark, theme, color) => {
    if (choice) localStorage.setItem('orbit-theme', choice);
    prefersDark(osDark);
    run();
    expect(painted()).toEqual([theme, color]);
  });

  it('leaves the page to the app when storage is refused', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(() => run()).not.toThrow();
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it.each([
    ['orbitd.io', '/', null, true],
    ['orbitd.io', '/', 'token', false],
    ['self-hosted.example', '/', null, false],
    ['orbitd.io', '/workspaces/abc', null, false],
    ['orbitd.io', '/sessions/abc', 'token', false],
    ['self-hosted.example', '/login', null, true],
    ['self-hosted.example', '/enroll', null, true],
    ['self-hosted.example', '/setup', null, true],
    ['orbitd.io', '/privacy', 'token', true],
    ['orbitd.io', '/download', null, true],
    ['orbitd.io', '/help', null, true],
    ['orbitd.io', '/help/start/welcome', 'token', true],
    ['orbitd.io', '/s/tok123', null, true],
    ['orbitd.io', '/settings', null, false],
  ])('on %s%s with token %s, marks a public page %s', (host, path, token, marked) => {
    vi.stubGlobal('location', { hostname: host, pathname: path });
    document.documentElement.removeAttribute('data-boot');
    if (token) localStorage.setItem('orbit_token', token);
    prefersDark(false);
    run();
    expect(document.documentElement.getAttribute('data-boot') === 'public').toBe(marked);
  });

  it('marks the same routes BootGate lets through', () => {
    const gate = readFileSync(resolve(process.cwd(), 'src/components/BootGate.tsx'), 'utf8');
    expect(gate).toContain("const BYPASS = ['/login', '/enroll', '/setup', '/privacy', '/download'];");
    expect(gate).toContain("pathname.startsWith('/s/') || pathname === '/help' || pathname.startsWith('/help/')");
    expect(readFileSync(themeBoot, 'utf8')).toContain("['/login', '/enroll', '/setup', '/privacy', '/download']");
  });

  it('hides only the splash bar on a public page', () => {
    expect(shellSource).toContain("html[data-boot='public'] #boot .boot-progress {\n        display: none;");
  });

  it('paints the colours the app keeps in step afterwards', () => {
    const app = readFileSync(resolve(process.cwd(), 'src/lib/theme.tsx'), 'utf8');
    expect(app).toContain("const THEME_COLOR: Record<Resolved, string> = { light: '#ffffff', dark: '#202023' };");
  });
});
