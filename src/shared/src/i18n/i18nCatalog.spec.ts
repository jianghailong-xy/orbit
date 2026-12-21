import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { matchUiLanguage, UI_LANGUAGES } from './locales';
import { HELP_LANGUAGES } from '../help';
import { t, segments } from './generated/en';
import { t as zh, segments as zhSegments } from './generated/zh-Hans';
import { formatUiDate, formatUiNumber, formatUiRelativeTime, formatUiTime } from './localeFormat';
import cases from '../i18n-match.fixture.json';
// The generator validates the same inputs that it compiles.
// @ts-expect-error The generator is an executable JS module.
import { parseMessage, messageSignature, readCatalogs } from '../../../../scripts/gen-i18n.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

describe('i18n catalog', () => {
  it('has exactly matching namespaces, key sets and non-empty messages', () => {
    const catalogs = readCatalogs();
    expect(Object.keys(catalogs.en)).toHaveLength(9);
    expect(Object.keys(catalogs.en)).toEqual(Object.keys(catalogs['zh-Hans']));
    for (const namespace of Object.keys(catalogs.en)) {
      expect(Object.keys(catalogs.en[namespace]).sort()).toEqual(Object.keys(catalogs['zh-Hans'][namespace]).sort());
    }
    expect(readdirSync(root + 'src/shared/locales').sort()).toEqual(['en', 'zh-Hans']);
    expect(readFileSync(root + 'src/shared/src/index.ts', 'utf8')).not.toMatch(/from .*generated\/zh-Hans/);
    expect(UI_LANGUAGES).toEqual([{ code: 'en', name: 'English' }, { code: 'zh-Hans', name: '简体中文' }]);
    expect(HELP_LANGUAGES).toEqual(UI_LANGUAGES);
    const manifest = JSON.parse(readFileSync(root + 'src/shared/package.json', 'utf8'));
    expect(manifest.exports['./i18n/zh-Hans']).toEqual({
      types: './src/i18n/generated/zh-Hans.ts',
      default: './dist/i18n/generated/zh-Hans.js',
    });
  });

  it('validates syntax and placeholder, plural and tag parity including within branches', () => {
    const signature = (message: string) => messageSignature(parseMessage(message));
    expect(signature('<0>Hello {name}</0>')).toEqual(signature('<0>{name}, welcome</0>'));
    expect(signature('{count, plural, =0 {None} one {{count} item} other {{count} items}}'))
      .not.toEqual(signature('{count, plural, one {{count} item} other {{count} items}}'));
    expect(signature('<0>{name}</0>')).not.toEqual(signature('<1>{name}</1>'));
    expect(signature('{name}')).not.toEqual(signature('{other}'));
    for (const invalid of ['<b>HTML</b>', '<0>unclosed', '{count, plural, one {one}}', '{name', '<0>wrong</1>']) {
      expect(() => parseMessage(invalid)).toThrow();
    }
  });

  it('keeps generated TS, Swift and Kotlin files fresh', () => {
    expect(() => execFileSync(process.execPath, ['scripts/gen-i18n.mjs', '--check'], { cwd: root })).not.toThrow();
  });

  it('matches the shared locale fixture', () => {
    for (const { candidates, expected } of cases) expect(matchUiLanguage(candidates)).toBe(expected);
  });

  it('formats variables, exact plural cases, one/other, and indexed rich text safely', () => {
    expect(t('auth.welcome', { name: '<b>Orbit</b>' })).toBe('Welcome, <b>Orbit</b>');
    expect(zh('auth.welcome', { name: 'Orbit' })).toBe('欢迎，Orbit');
    expect([0, 1, 2].map(count => t('common.selectedCount', { count }))).toEqual(['None selected', '1 selected', '2 selected']);
    expect([0, 1, 2].map(count => zh('common.selectedCount', { count }))).toEqual(['未选择', '已选择 1 项', '已选择 2 项']);
    expect(t('common.dayAgo', { count: 1 })).toBe('1 day ago');
    expect(t('common.dayAgo', { count: 2 })).toBe('2 days ago');
    expect(segments('auth.terms').filter(s => s.type === 'tag')).toEqual([
      { type: 'tag', index: 0, children: [{ type: 'text', text: 'Terms of Service' }] },
      { type: 'tag', index: 1, children: [{ type: 'text', text: 'Privacy Policy' }] },
    ]);
    expect(zhSegments('auth.terms').filter(s => s.type === 'tag').map(s => s.index)).toEqual([0, 1]);
  });

  it('formats dates, times, relative times and numbers for the requested locale', () => {
    const date = new Date('2026-12-21T12:00:00Z');
    expect(formatUiDate(date, 'en', { dateStyle: 'long', timeZone: 'UTC' })).toBe('December 21, 2026');
    expect(formatUiDate(date, 'zh-Hans', { dateStyle: 'long', timeZone: 'UTC' })).toBe('2026年12月21日');
    expect(formatUiTime(date, 'en', { timeStyle: 'short', timeZone: 'UTC' })).toBe('12:00 PM');
    expect(formatUiRelativeTime(-2, 'day', 'zh-Hans')).toBe('2天前');
    expect(formatUiNumber(1234.5, 'en')).toBe('1,234.5');
  });
});
