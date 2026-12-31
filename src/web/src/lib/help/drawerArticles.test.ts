import { describe, expect, it } from 'vitest';
import { createTranslator, type HelpArticleMeta, type UiLanguage } from '@orbit/shared';
import { messages as chineseMessages } from '@orbit/shared/i18n/zh-Hans';
import { englishTranslator } from '../localeState';
import { forThisPage, getStartedArticles, highlightPieces, routeLabel, routeMatches } from './drawerArticles';

const meta = (slug: string, over: Partial<HelpArticleMeta> = {}): HelpArticleMeta => ({
  slug,
  title: slug,
  summary: '',
  category: 'machines-and-engines',
  routes: [],
  errors: [],
  platforms: ['web'],
  common: false,
  updated: '2026-11-14',
  ...over,
});

describe('routeMatches', () => {
  it('reads :name and * as one segment, ** as any number, the rest literally', () => {
    expect(routeMatches('/settings/machines/:id', '/settings/machines/r1')).toBe(true);
    expect(routeMatches('/settings/machines/*', '/settings/machines/r1')).toBe(true);
    expect(routeMatches('/settings/machines/:id', '/settings/machines')).toBe(false);
    expect(routeMatches('/settings/machines/:id', '/settings/machines/r1/extra')).toBe(false);
    expect(routeMatches('/settings/**', '/settings')).toBe(true);
    expect(routeMatches('/settings/**', '/settings/machines/r1')).toBe(true);
    expect(routeMatches('/', '/')).toBe(true);
    expect(routeMatches('/', '/tasks')).toBe(false);
    expect(routeMatches('/settings/machines/new', '/settings/machines/r1')).toBe(false);
    expect(routeMatches('/tasks', '/tasks/?view=board')).toBe(true);
  });
});

describe('forThisPage', () => {
  const machine = ['a', 'b', 'c', 'd', 'e'].map((s) => meta(s, { routes: ['/settings/machines/:id'] }));
  const offline = meta('machine-offline', { routes: ['/infrastructure'], errors: ['runner.offline'] });
  const library = [...machine, offline, meta('ws', { routes: ['/settings/workspaces/:id'] })];

  it('lists the route’s articles in library order, at most 4', () => {
    expect(forThisPage(library, '/settings/machines/r1', []).map((r) => r.article.slug)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('is empty when no article’s routes match', () => {
    expect(forThisPage(library, '/tasks', [])).toEqual([]);
  });

  it('puts the article for a visible error first, pinned, still within 4', () => {
    const rows = forThisPage(library, '/settings/machines/r1', ['runner.offline']);
    expect(rows.map((r) => [r.article.slug, r.pinned])).toEqual([
      ['machine-offline', true],
      ['a', false],
      ['b', false],
      ['c', false],
    ]);
    // Pinned even where its routes do not match.
    expect(forThisPage(library, '/tasks', ['runner.offline']).map((r) => r.article.slug)).toEqual(['machine-offline']);
  });

  it('of two articles on the same error, puts the one about this page first', () => {
    const elsewhere = meta('sessions-that-pause', { routes: ['/sessions/:id'], errors: ['runner.offline'] });
    const here = meta('machine-offline', { routes: ['/settings/machines/:id'], errors: ['runner.offline'] });
    expect(forThisPage([elsewhere, here], '/settings/machines/r1', ['runner.offline']).map((r) => [r.article.slug, r.pinned])).toEqual([
      ['machine-offline', true],
      ['sessions-that-pause', true],
    ]);
  });

  it('Get started is the get-started category', () => {
    expect(getStartedArticles([...library, meta('five', { category: 'get-started' })]).map((a) => a.slug)).toEqual(['five']);
  });
});

describe('highlightPieces', () => {
  it('cuts a text into plain and marked pieces', () => {
    expect(highlightPieces('A machine shows Offline', [{ start: 16, length: 7 }])).toEqual([
      { text: 'A machine shows ', mark: false },
      { text: 'Offline', mark: true },
    ]);
    expect(highlightPieces('no hits', [])).toEqual([{ text: 'no hits', mark: false }]);
  });
});

describe('routeLabel', () => {
  const english = { resolved: 'en' as UiLanguage, t: englishTranslator.t };
  const chinese = { resolved: 'zh-Hans' as UiLanguage, t: createTranslator('zh-Hans', chineseMessages).t };

  it.each([
    ['/', 'Home', '首页'],
    ['/workspaces', 'Workspaces', '工作区'],
    ['/workspaces/34Ab/sessions/35Cd', 'Workspaces', '工作区'],
    ['/tasks', 'Tasks', '任务'],
    ['/settings/general', 'Settings → General', '设置 → 通用'],
    ['/settings/machines/0196f000', 'Settings → Machines', '设置 → 机器'],
    ['/settings/access-tokens', 'Settings → Access tokens', '设置 → 访问令牌'],
    ['/admin/sign-in', 'Admin → Sign in', '管理 → 登录'],
  ])('names %s in the person’s language', (pathname, en, zh) => {
    expect(routeLabel(pathname, english)).toBe(en);
    expect(routeLabel(pathname, chinese)).toBe(zh);
  });

  it('keeps the address’s own word where no title is known', () => {
    for (const locale of [english, chinese]) expect(routeLabel('/infrastructure', locale)).toBe('Infrastructure');
    expect(routeLabel('/constructor', chinese)).toBe('Constructor');
    expect(routeLabel('/settings/team/members', chinese)).toBe('设置 → Team');
  });
});
