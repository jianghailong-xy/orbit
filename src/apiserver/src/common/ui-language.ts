import { createTranslator, englishMessages, UI_LANGUAGES, type UiLanguage } from '@orbit/shared';
import { messages as chineseMessages } from '@orbit/shared/i18n/zh-Hans';

const SUPPORTED_UI_LANGUAGES = new Set<string>(UI_LANGUAGES.map((l) => l.code));

export function isSupportedUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === 'string' && SUPPORTED_UI_LANGUAGES.has(value);
}

/** Human-facing server builders receive a resolved locale. Both catalogs are loaded at startup. */
export function uiTranslator(language: UiLanguage) {
  return createTranslator(language, language === 'zh-Hans' ? chineseMessages : englishMessages);
}

export interface UiLanguageReader {
  user?: {
    findUnique(args: { where: { id: string }; select: { preferences: true } }): Promise<{ preferences: unknown } | null>;
  };
  clientVersion?: {
    findFirst(args: {
      where: { userId: string; locale: { not: null } };
      orderBy: { lastSeenAt: 'desc' };
      select: { locale: true };
    }): Promise<{ locale: string | null } | null>;
  };
}

/**
 * Lock-safe read-only resolution of a user's UI language:
 *   1. explicit `user.preferences.uiLanguage` (`'en'` | `'zh-Hans'`);
 *   2. most recently seen non-null `ClientVersion.locale` (`X-Orbit-Locale`);
 *   3. caller-provided fallback (e.g. `'en'` for Help Ask, or `FeishuApp.platform` for Feishu).
 *
 * Never writes to `User` or any other table.
 */
export async function resolveUserUiLanguage(
  prisma: UiLanguageReader | null | undefined,
  userId: string,
  fallback: UiLanguage = 'en',
): Promise<UiLanguage> {
  const user = await prisma?.user?.findUnique({ where: { id: userId }, select: { preferences: true } }).catch(() => null);
  const prefs = user?.preferences && typeof user.preferences === 'object' && !Array.isArray(user.preferences)
    ? (user.preferences as Record<string, unknown>)
    : null;
  if (isSupportedUiLanguage(prefs?.uiLanguage)) return prefs.uiLanguage;

  const client = await prisma?.clientVersion?.findFirst({
    where: { userId, locale: { not: null } },
    orderBy: { lastSeenAt: 'desc' },
    select: { locale: true },
  }).catch(() => null);
  if (isSupportedUiLanguage(client?.locale)) return client.locale;

  return fallback;
}
