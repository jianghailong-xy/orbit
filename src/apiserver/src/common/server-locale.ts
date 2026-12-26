import {
  matchUiLanguage,
  segments as enSegments,
  t as enT,
  UI_LANGUAGES,
  type UiLanguage,
} from '@orbit/shared';
import {
  segments as zhHansSegments,
  t as zhHansT,
} from '@orbit/shared/i18n/zh-Hans';

const SUPPORTED_LOCALES = new Set<string>(UI_LANGUAGES.map((l) => l.code));

/** Narrow an unknown stored/header value to a supported `UiLanguage` (`'en'` | `'zh-Hans'`), or null. */
export function parseUiLanguage(value: unknown): UiLanguage | null {
  return typeof value === 'string' && SUPPORTED_LOCALES.has(value) ? (value as UiLanguage) : null;
}

/**
 * The account's explicit `uiLanguage` preference (`'en'` | `'zh-Hans'`), or null when set to `'system'`
 * or absent.
 */
export function userExplicitUiLanguage(preferences: unknown): UiLanguage | null {
  const raw = (preferences as { uiLanguage?: unknown } | null | undefined)?.uiLanguage;
  if (raw === 'system') return null;
  return parseUiLanguage(raw);
}

/**
 * Per-device push notification locale (docs/design/language-switching.md §2):
 * `user.preferences.uiLanguage !== 'system' ? user.preferences.uiLanguage : (token.locale ?? 'en')`.
 */
export function resolveDevicePushLocale(
  preferences: unknown,
  tokenLocale: string | null | undefined,
): UiLanguage {
  const explicit = userExplicitUiLanguage(preferences);
  if (explicit) return explicit;
  return parseUiLanguage(tokenLocale) ?? 'en';
}

/**
 * Parse an HTTP `Accept-Language` header into language tags ordered by descending `q` weight
 * (preserving header order on ties, ignoring wildcard `*`).
 */
export function parseAcceptLanguage(header: string): string[] {
  return header
    .split(',')
    .map((entry, index) => {
      const [rawTag, ...params] = entry.trim().split(';');
      const tag = rawTag?.trim() ?? '';
      let q = 1;
      for (const param of params) {
        const [k, v] = param.trim().split('=');
        if (k?.trim().toLowerCase() === 'q' && v !== undefined) {
          const parsed = Number.parseFloat(v.trim());
          if (Number.isFinite(parsed)) q = parsed;
        }
      }
      return { tag, q, index };
    })
    .filter((item) => item.tag.length > 0 && item.tag !== '*' && item.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index))
    .map((item) => item.tag);
}

/**
 * Resolve a signup/public HTTP request's locale from `X-Orbit-Locale` first, falling back to
 * `Accept-Language` via `matchUiLanguage`, else `'en'`.
 */
export function resolveRequestLocale(headers: Record<string, unknown> | undefined): UiLanguage {
  const rawOrbitLocale = headers?.['x-orbit-locale'];
  if (typeof rawOrbitLocale === 'string' && rawOrbitLocale.trim().length > 0) {
    const trimmed = rawOrbitLocale.trim();
    const direct = parseUiLanguage(trimmed);
    if (direct) return direct;
    return matchUiLanguage([trimmed]);
  }
  const rawAccept = headers?.['accept-language'];
  if (typeof rawAccept === 'string' && rawAccept.trim().length > 0) {
    return matchUiLanguage(parseAcceptLanguage(rawAccept));
  }
  return 'en';
}

/** Minimal Prisma shape needed for account-level locale resolution (read-only; never mutates `User`). */
export interface AccountLocaleDb {
  user?: {
    findUnique(args: {
      where: { id: string };
      select: { preferences: true };
    }): Promise<{ preferences: unknown } | null>;
  };
  clientVersion?: {
    findFirst(args: {
      where: { userId: string; locale: { not: null } };
      orderBy: Array<{ lastSeenAt?: 'desc' | 'asc'; kind?: 'desc' | 'asc' }>;
      select: { locale: true };
    }): Promise<{ locale: string | null } | null>;
  };
}

/**
 * Resolve an account's locale without applying the final `'en'` fallback:
 * 1. Explicit `user.preferences.uiLanguage` (`'en'` | `'zh-Hans'`).
 * 2. Most recently updated `ClientVersion.locale` for `userId`.
 * 3. `null` when the account has neither (allowing callers like `SESSION_INVITE` to fall back to the inviter).
 */
export async function resolveAccountLocaleOrNull(
  db: AccountLocaleDb,
  userId: string,
  knownPreferences?: unknown,
): Promise<UiLanguage | null> {
  const prefs = knownPreferences !== undefined
    ? knownPreferences
    : (db.user ? (await db.user.findUnique({ where: { id: userId }, select: { preferences: true } }))?.preferences : null);
  const explicit = userExplicitUiLanguage(prefs);
  if (explicit) return explicit;
  if (!db.clientVersion) return null;
  const latest = await db.clientVersion.findFirst({
    where: { userId, locale: { not: null } },
    orderBy: [{ lastSeenAt: 'desc' }, { kind: 'asc' }],
    select: { locale: true },
  });
  return parseUiLanguage(latest?.locale);
}

/**
 * Account-level locale for emails and channel-less alerts:
 * explicit `user.preferences.uiLanguage`, else most recently updated `ClientVersion.locale`, else `'en'`.
 */
export async function resolveAccountLocale(
  db: AccountLocaleDb,
  userId: string,
  knownPreferences?: unknown,
): Promise<UiLanguage> {
  return (await resolveAccountLocaleOrNull(db, userId, knownPreferences)) ?? 'en';
}

/**
 * Resolve a `SESSION_INVITE` email's locale: invited guest's explicit `uiLanguage` or latest
 * `ClientVersion.locale` first, falling back to the inviter's resolved account locale, else `'en'`.
 */
export async function resolveSessionInviteLocale(
  db: AccountLocaleDb,
  guestId: string,
  inviterId: string | null,
): Promise<UiLanguage> {
  const guestLocale = await resolveAccountLocaleOrNull(db, guestId);
  if (guestLocale) return guestLocale;
  if (inviterId) return resolveAccountLocale(db, inviterId);
  return 'en';
}

export interface ServerTranslator {
  t: typeof enT;
  segments: typeof enSegments;
}

const TRANSLATORS: Readonly<Record<UiLanguage, ServerTranslator>> = {
  en: { t: enT, segments: enSegments },
  'zh-Hans': { t: zhHansT, segments: zhHansSegments },
};

/** Synchronous server-side translator for the requested `UiLanguage`. */
export function serverTranslator(locale: UiLanguage = 'en'): ServerTranslator {
  return TRANSLATORS[locale] ?? TRANSLATORS.en;
}
