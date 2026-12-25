import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseAcceptLanguage,
  parseUiLanguage,
  resolveAccountLocale,
  resolveAccountLocaleOrNull,
  resolveDevicePushLocale,
  resolveRequestLocale,
  resolveSessionInviteLocale,
  serverTranslator,
  userExplicitUiLanguage,
} from './server-locale';

test('parseUiLanguage and userExplicitUiLanguage narrow supported locales and treat system as null', () => {
  assert.equal(parseUiLanguage('en'), 'en');
  assert.equal(parseUiLanguage('zh-Hans'), 'zh-Hans');
  assert.equal(parseUiLanguage('zh-Hant'), null);
  assert.equal(parseUiLanguage('system'), null);
  assert.equal(parseUiLanguage(null), null);

  assert.equal(userExplicitUiLanguage({ uiLanguage: 'zh-Hans' }), 'zh-Hans');
  assert.equal(userExplicitUiLanguage({ uiLanguage: 'en' }), 'en');
  assert.equal(userExplicitUiLanguage({ uiLanguage: 'system' }), null);
  assert.equal(userExplicitUiLanguage({}), null);
  assert.equal(userExplicitUiLanguage(null), null);
});

test('resolveDevicePushLocale prefers explicit uiLanguage, else token.locale, else en', () => {
  assert.equal(resolveDevicePushLocale({ uiLanguage: 'zh-Hans' }, 'en'), 'zh-Hans');
  assert.equal(resolveDevicePushLocale({ uiLanguage: 'en' }, 'zh-Hans'), 'en');
  assert.equal(resolveDevicePushLocale({ uiLanguage: 'system' }, 'zh-Hans'), 'zh-Hans');
  assert.equal(resolveDevicePushLocale({ uiLanguage: 'system' }, 'en'), 'en');
  assert.equal(resolveDevicePushLocale({ uiLanguage: 'system' }, null), 'en');
  assert.equal(resolveDevicePushLocale({ uiLanguage: 'system' }, 'fr'), 'en');
  assert.equal(resolveDevicePushLocale(null, 'zh-Hans'), 'zh-Hans');
  assert.equal(resolveDevicePushLocale(null, undefined), 'en');
});

test('resolveRequestLocale prioritizes X-Orbit-Locale over Accept-Language and respects Traditional Chinese fallback', () => {
  assert.equal(resolveRequestLocale({ 'x-orbit-locale': 'zh-Hans', 'accept-language': 'en-US' }), 'zh-Hans');
  assert.equal(resolveRequestLocale({ 'x-orbit-locale': 'en', 'accept-language': 'zh-CN,zh;q=0.9' }), 'en');
  assert.equal(resolveRequestLocale({ 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' }), 'zh-Hans');
  assert.equal(resolveRequestLocale({ 'accept-language': 'en-US;q=0.5,zh-SG;q=0.9' }), 'zh-Hans');
  assert.equal(resolveRequestLocale({ 'accept-language': 'zh-TW,zh;q=0.9' }), 'en');
  assert.equal(resolveRequestLocale({ 'accept-language': 'fr-FR,de;q=0.8' }), 'en');
  assert.equal(resolveRequestLocale({}), 'en');
  assert.equal(resolveRequestLocale(undefined), 'en');
  assert.deepEqual(parseAcceptLanguage('en-US;q=0.5, zh-CN;q=0.9, *;q=0.1, fr;q=0.9'), ['zh-CN', 'fr', 'en-US']);
});

test('resolveAccountLocale resolves explicit uiLanguage, else latest ClientVersion.locale, else en', async () => {
  let cvCalls = 0;
  const db = (users: Record<string, unknown>, cv: Record<string, string | null>) => ({
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id in users ? { preferences: users[where.id] } : null,
    },
    clientVersion: {
      findFirst: async ({ where }: { where: { userId: string } }) => {
        cvCalls += 1;
        return where.userId in cv ? { locale: cv[where.userId] } : null;
      },
    },
  });

  // Explicit preference short-circuits without hitting ClientVersion.
  assert.equal(await resolveAccountLocale(db({ u1: { uiLanguage: 'zh-Hans' } }, { u1: 'en' }), 'u1'), 'zh-Hans');
  assert.equal(cvCalls, 0);

  // Explicit 'en' beats a zh-Hans ClientVersion.
  assert.equal(await resolveAccountLocale(db({ u1: { uiLanguage: 'en' } }, { u1: 'zh-Hans' }), 'u1'), 'en');
  assert.equal(cvCalls, 0);

  // 'system' reads ClientVersion.locale.
  assert.equal(await resolveAccountLocale(db({ u1: { uiLanguage: 'system' } }, { u1: 'zh-Hans' }), 'u1'), 'zh-Hans');
  assert.equal(cvCalls, 1);

  // No preference and no ClientVersion -> null for OrNull, 'en' for resolveAccountLocale.
  assert.equal(await resolveAccountLocaleOrNull(db({ u2: { uiLanguage: 'system' } }, {}), 'u2'), null);
  assert.equal(await resolveAccountLocale(db({ u2: { uiLanguage: 'system' } }, {}), 'u2'), 'en');
});

test('resolveSessionInviteLocale checks guest first (explicit then ClientVersion) before falling back to inviter', async () => {
  const db = (users: Record<string, unknown>, cv: Record<string, string | null>) => ({
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id in users ? { preferences: users[where.id] } : null,
    },
    clientVersion: {
      findFirst: async ({ where }: { where: { userId: string } }) =>
        where.userId in cv ? { locale: cv[where.userId] } : null,
    },
  });

  // Guest explicit en wins over zh-Hans inviter.
  assert.equal(
    await resolveSessionInviteLocale(db({ guest: { uiLanguage: 'en' }, owner: { uiLanguage: 'zh-Hans' } }, {}), 'guest', 'owner'),
    'en',
  );
  // Guest ClientVersion.locale wins over zh-Hans inviter.
  assert.equal(
    await resolveSessionInviteLocale(db({ guest: { uiLanguage: 'system' }, owner: { uiLanguage: 'zh-Hans' } }, { guest: 'en' }), 'guest', 'owner'),
    'en',
  );
  // Guest has neither -> falls back to inviter's explicit uiLanguage.
  assert.equal(
    await resolveSessionInviteLocale(db({ guest: { uiLanguage: 'system' }, owner: { uiLanguage: 'zh-Hans' } }, {}), 'guest', 'owner'),
    'zh-Hans',
  );
  // Guest has neither -> falls back to inviter's ClientVersion.locale.
  assert.equal(
    await resolveSessionInviteLocale(db({ guest: {}, owner: { uiLanguage: 'system' } }, { owner: 'zh-Hans' }), 'guest', 'owner'),
    'zh-Hans',
  );
  // Neither has anything -> 'en'.
  assert.equal(
    await resolveSessionInviteLocale(db({ guest: {}, owner: {} }, {}), 'guest', 'owner'),
    'en',
  );
});

test('serverTranslator returns synchronous en and zh-Hans translators', () => {
  assert.equal(serverTranslator('en').t('server.pushSettleFinished'), 'Finished');
  assert.equal(serverTranslator('zh-Hans').t('server.pushSettleFinished'), '已完成');
});
