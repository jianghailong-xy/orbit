// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stampThemeBootVersion } from '../scripts/themeBootVersion.ts';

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

  it('stamps a content-hash query onto /theme-boot.js at build time so a deploy invalidates the 24h cache', () => {
    const stampedA = stampThemeBootVersion(shellSource, 'console.log("v1");');
    const stampedB = stampThemeBootVersion(shellSource, 'console.log("v2");');
    const srcA = new DOMParser().parseFromString(stampedA, 'text/html').head.querySelector('script')?.getAttribute('src');
    const srcB = new DOMParser().parseFromString(stampedB, 'text/html').head.querySelector('script')?.getAttribute('src');
    expect(srcA).toMatch(/^\/theme-boot\.js\?v=[0-9a-f]{12}$/);
    expect(srcB).toMatch(/^\/theme-boot\.js\?v=[0-9a-f]{12}$/);
    expect(srcA).not.toBe(srcB);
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
    document.documentElement.removeAttribute('data-boot');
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
    ['zh-Hans', ['en-US'], '/workspaces/abc', true, 'zh-Hans', 'app', '正在加载工作区…'],
    ['en', ['zh-CN'], '/workspaces/abc', true, 'en', 'app', 'Loading your workspace…'],
    ['system', ['fr', 'zh-CN'], '/workspaces/abc', true, 'zh-Hans', 'app', '正在加载工作区…'],
    ['system', ['zh-TW', 'zh-CN'], '/workspaces/abc', true, 'en', 'app', 'Loading your workspace…'],
    ['zh-Hans', ['en-US'], '/settings/general', true, 'zh-Hans', 'page', '正在加载…'],
    ['en', ['zh-CN'], '/settings/general', true, 'en', 'page', 'Loading…'],
    ['zh-Hans', ['en-US'], '/workspaces/abc', false, 'zh-Hans', 'page', '正在加载…'],
    ['en', ['zh-CN'], '/workspaces/abc', false, 'en', 'page', 'Loading…'],
  ])('paints %s on %s (signedIn=%s) before the app mounts', (choice, languages, path, signedIn, lang, mode, caption) => {
    vi.stubGlobal('location', new URL(`https://orbitd.io${path}`));
    localStorage.setItem('orbit-ui-language', choice);
    if (signedIn) localStorage.setItem('orbit_token', 'token');
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
    document.body.innerHTML = '<div id="boot"><div class="boot-cap"></div></div>';
    run();
    expect(document.documentElement.lang).toBe(lang);
    expect(document.documentElement.getAttribute('data-boot')).toBe(mode);
    expect(document.querySelector('#boot .boot-cap')?.textContent).toBe(caption);
    document.body.innerHTML = '';
  });

  it('keeps first-paint splash captions in step with common.json catalogs', () => {
    const enCommon = JSON.parse(readFileSync(resolve(process.cwd(), '../shared/locales/en/common.json'), 'utf8')) as Record<string, string>;
    const zhCommon = JSON.parse(readFileSync(resolve(process.cwd(), '../shared/locales/zh-Hans/common.json'), 'utf8')) as Record<string, string>;
    const script = readFileSync(themeBoot, 'utf8');
    expect(script).toContain(JSON.stringify(enCommon.bootLoading).slice(1, -1));
    expect(script).toContain(JSON.stringify(zhCommon.bootLoading).slice(1, -1));
    expect(script).toContain(JSON.stringify(enCommon.loading).slice(1, -1));
    expect(script).toContain(JSON.stringify(zhCommon.loading).slice(1, -1));
  });

  it.each([
    ['orbitd.work', null, 'zh-Hans'],
    ['orbitd.work', 'en', 'en'],
    ['orbitd.work', 'system', 'en'],
    ['www.orbitd.work', null, 'zh-Hans'],
    ['www.orbitd.work', 'en', 'en'],
    ['sub.orbitd.work', null, 'en'],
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

  // Which pages it marks as 'app', 'page' or null: lib/bootScope.test.ts.
  it('shows the splash progress bar on both workspace (`app`) and non-workspace (`page`) gated routes', () => {
    expect(shellSource).toContain("#boot .boot-progress {\n        display: none;");
    expect(shellSource).toContain(
      "html[data-boot='app'] #boot .boot-progress,\n      html[data-boot='page'] #boot .boot-progress,\n      #boot.bar .boot-progress {\n        display: flex;",
    );
  });

  it('paints the colours the app keeps in step afterwards', () => {
    const app = readFileSync(resolve(process.cwd(), 'src/lib/theme.tsx'), 'utf8');
    expect(app).toContain("const THEME_COLOR: Record<Resolved, string> = { light: '#ffffff', dark: '#202023' };");
  });
});
