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

  it.each([
    ['zh-Hans', ['en-US'], 'zh-Hans', '正在加载工作区…'],
    ['en', ['zh-CN'], 'en', 'Loading your workspace…'],
    ['system', ['fr', 'zh-CN'], 'zh-Hans', '正在加载工作区…'],
    ['system', ['zh-TW', 'zh-CN'], 'en', 'Loading your workspace…'],
  ])('paints %s before the app mounts', (choice, languages, lang, caption) => {
    localStorage.setItem('orbit-ui-language', choice);
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
    document.body.innerHTML = '<div id="boot"><div class="boot-cap"></div></div>';
    run();
    expect(document.documentElement.lang).toBe(lang);
    expect(document.querySelector('#boot .boot-cap')?.textContent).toBe(caption);
    document.body.innerHTML = '';
  });

  it.each([
    ['orbitd.work', null, 'zh-Hans'],
    ['orbitd.work', 'en', 'en'],
    ['orbitd.work', 'system', 'en'],
    ['www.orbitd.work', null, 'en'],
  ])('paints %s with language preference %s', (host, choice, expected) => {
    vi.stubGlobal('location', new URL(`https://${host}/login`));
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    if (choice) localStorage.setItem('orbit-ui-language', choice);
    run();
    expect(document.documentElement.lang).toBe(expected);
  });

  it('leaves the page to the app when storage is refused', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(() => run()).not.toThrow();
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it.each([
    ['on', '/', null, 'public'],
    ['on', '/', 'token', 'app'],
    [null, '/', null, null],
    ['on', '/workspaces/abc', null, null],
    ['on', '/sessions/abc', 'token', null],
    [null, '/login', null, 'public'],
    [null, '/enroll', null, 'public'],
    [null, '/setup', null, 'public'],
    ['on', '/privacy', 'token', 'public'],
    ['on', '/download', null, 'public'],
    ['on', '/help', null, 'public'],
    ['on', '/help/start/welcome', 'token', 'public'],
    ['on', '/s/tok123', null, 'public'],
    ['on', '/team-invite', null, 'public'],
    ['on', '/preview/open', 'token', 'public'],
    ['on', '/settings', null, null],
  ])('with data-homepage=%s, %s with token %s sets data-boot=%s', (homepage, path, token, expected) => {
    vi.stubGlobal('location', { pathname: path });
    document.documentElement.removeAttribute('data-boot');
    document.documentElement.removeAttribute('data-homepage');
    if (homepage) document.documentElement.setAttribute('data-homepage', homepage);
    if (token) localStorage.setItem('orbit_token', token);
    prefersDark(false);
    run();
    expect(document.documentElement.getAttribute('data-boot')).toBe(expected);
  });

  it('marks the same routes BootGate lets through', () => {
    const gate = readFileSync(resolve(process.cwd(), 'src/components/BootGate.tsx'), 'utf8');
    expect(gate).toContain("const BYPASS = ['/login', '/enroll', '/setup', '/team-invite', '/privacy', '/delete-account', '/delete-data', '/download', '/preview/open'];");
    expect(gate).toContain("pathname.startsWith('/s/') || pathname === '/help' || pathname.startsWith('/help/')");
    expect(readFileSync(themeBoot, 'utf8')).toContain("['/login', '/enroll', '/setup', '/team-invite', '/privacy', '/delete-account', '/delete-data', '/download', '/preview/open']");
  });

  it('hides only the splash bar on a public page', () => {
    expect(shellSource).toContain("html[data-boot='public'] #boot .boot-progress {\n        display: none;");
  });

  it('paints the colours the app keeps in step afterwards', () => {
    const app = readFileSync(resolve(process.cwd(), 'src/lib/theme.tsx'), 'utf8');
    expect(app).toContain("const THEME_COLOR: Record<Resolved, string> = { light: '#ffffff', dark: '#202023' };");
  });
});
