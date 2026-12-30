import { formatUiDate, type UiLanguage } from '@orbit/shared';
import type { AccessToken, AccessTokenLifetime } from '../api';
import { englishTranslator, type Translator } from './locale';

/**
 * What a personal access token can be granted, resource by resource, in the order the new-token
 * dialog lists them: the server's PAT_SCOPES (docs/personal-access-token-design.md §4). A scope the
 * server does not know is refused when the token is issued, so a stale list here shows as an error,
 * never as a token holding more than it says.
 */
export const SCOPE_GROUPS: readonly {
  resource: string;
  resourceKey:
    | 'settings.accessTokensResourceTasks'
    | 'settings.accessTokensResourceProjects'
    | 'settings.accessTokensResourceSessions'
    | 'settings.accessTokensResourceWorkspaces'
    | 'settings.accessTokensResourceRunners'
    | 'settings.accessTokensResourceWiki'
    | 'settings.accessTokensResourceEvents';
  read: string;
  write?: string;
}[] = [
  { resource: 'Tasks', resourceKey: 'settings.accessTokensResourceTasks', read: 'tasks:read', write: 'tasks:write' },
  { resource: 'Projects', resourceKey: 'settings.accessTokensResourceProjects', read: 'projects:read', write: 'projects:write' },
  { resource: 'Sessions', resourceKey: 'settings.accessTokensResourceSessions', read: 'sessions:read', write: 'sessions:write' },
  { resource: 'Workspaces', resourceKey: 'settings.accessTokensResourceWorkspaces', read: 'workspaces:read', write: 'workspaces:write' },
  { resource: 'Runners', resourceKey: 'settings.accessTokensResourceRunners', read: 'runners:read' },
  { resource: 'Wiki', resourceKey: 'settings.accessTokensResourceWiki', read: 'wiki:read', write: 'wiki:write' },
  { resource: 'Events', resourceKey: 'settings.accessTokensResourceEvents', read: 'events:read' },
];

/**
 * The one scope that is not read/write by resource: Files (the Drive) is a single grant that
 * reads and changes it, so the Read-only preset leaves it out and Read & write includes it.
 */
export const FILES_SCOPE = 'drive';
const FILES_GROUP = {
  resource: 'Drive',
  resourceKey: 'settings.accessTokensResourceDrive' as const,
  read: FILES_SCOPE,
  write: FILES_SCOPE,
};

/**
 * Notifications (POST /api/notify): sends a push to your own Orbit apps and reaches nothing else, the one grant a
 * monitoring system such as Grafana needs. Not a read, so Read-only leaves it out and Read & write includes it.
 */
export const NOTIFY_SCOPE = 'notify';

export const READ_SCOPES: readonly string[] = SCOPE_GROUPS.map((group) => group.read);
export const ALL_SCOPES: readonly string[] = [
  ...SCOPE_GROUPS.flatMap((group) => (group.write ? [group.read, group.write] : [group.read])),
  FILES_SCOPE,
  NOTIFY_SCOPE,
];

export type ScopePreset = 'read' | 'readWrite' | 'custom';

/** The dialog's three presets (§4): every read scope, every scope, or a pick. */
export const SCOPE_PRESETS: readonly {
  value: ScopePreset;
  label: string;
  labelKey: 'settings.accessTokensPresetRead' | 'settings.accessTokensPresetReadWrite' | 'settings.accessTokensPresetCustom';
}[] = [
  { value: 'read', label: 'Read-only', labelKey: 'settings.accessTokensPresetRead' },
  { value: 'readWrite', label: 'Read & write', labelKey: 'settings.accessTokensPresetReadWrite' },
  { value: 'custom', label: 'Custom', labelKey: 'settings.accessTokensPresetCustom' },
];

export const scopesOfPreset = (preset: Exclude<ScopePreset, 'custom'>): string[] =>
  [...(preset === 'read' ? READ_SCOPES : ALL_SCOPES)];

const sameSet = (scopes: readonly string[], of: readonly string[]) =>
  scopes.length === of.length && of.every((scope) => scopes.includes(scope));

/** A token's scopes in a few words: a preset's name, or what it can do resource by resource. */
export function scopeSummary(scopes: readonly string[], t: Translator['t'] = englishTranslator.t): string {
  if (sameSet(scopes, ALL_SCOPES)) return t('settings.accessTokensScopeAll');
  if (sameSet(scopes, READ_SCOPES)) return t('settings.accessTokensScopeReadAll');
  // Files is one grant that reads and writes, so it reads as a group whose read and write are the same scope.
  return [...SCOPE_GROUPS, FILES_GROUP]
    .flatMap((group) => {
      const read = scopes.includes(group.read);
      const write = !!group.write && scopes.includes(group.write);
      const resource = t(group.resourceKey);
      if (read && write) return [t('settings.accessTokensScopeReadWrite', { resource })];
      if (read) return [t('settings.accessTokensScopeRead', { resource })];
      if (write) return [t('settings.accessTokensScopeWrite', { resource })];
      return [];
    })
    .concat(scopes.includes(NOTIFY_SCOPE) ? [t('settings.accessTokensScopeNotify')] : [])
    .join(' · ');
}

/** The lifetimes a token is issued with (§11.1); 90 days unless another is chosen. */
export const EXPIRY_OPTIONS: readonly {
  value: string;
  label: string;
  labelKey:
    | 'settings.accessTokensExpiry30'
    | 'settings.accessTokensExpiry90'
    | 'settings.accessTokensExpiry365'
    | 'settings.accessTokensExpiryNever';
  days: AccessTokenLifetime;
}[] = [
  { value: '30', label: '30 days', labelKey: 'settings.accessTokensExpiry30', days: 30 },
  { value: '90', label: '90 days', labelKey: 'settings.accessTokensExpiry90', days: 90 },
  { value: '365', label: '1 year', labelKey: 'settings.accessTokensExpiry365', days: 365 },
  { value: 'never', label: 'Never', labelKey: 'settings.accessTokensExpiryNever', days: null },
];
export const DEFAULT_EXPIRY = '90';

/** What choosing Never means, said where it is chosen (§9). */
export const NEVER_EXPIRES_WARNING = englishTranslator.t('settings.accessTokensNeverWarning');

/** The mark a token that never expires carries in the list (§9). */
export const NEVER_EXPIRES = englishTranslator.t('settings.accessTokensNeverExpires');

export const fullDate = (iso: string, locale: UiLanguage = 'en'): string =>
  formatUiDate(new Date(iso), locale, { month: 'short', day: 'numeric', year: 'numeric' });

/** How far off an expiry still ahead is: "in 89 days", "in 5 hours". */
export function untilLine(iso: string, now: number, t: Translator['t'] = englishTranslator.t): string {
  const left = Date.parse(iso) - now;
  const hours = Math.round(left / 3_600_000);
  if (hours < 1) return t('settings.accessTokensInLessThanHour');
  if (hours < 24) return t('settings.accessTokensInHours', { count: hours });
  const days = Math.round(hours / 24);
  return t('settings.accessTokensInDays', { count: days });
}

/** Where a token was issued: in Settings, or by `orbit login` (§7.3). */
export const CREATED_VIA: Record<AccessToken['createdVia'], string> = {
  WEB: englishTranslator.t('settings.accessTokensCreatedWeb'),
  CLI_DEVICE: englishTranslator.t('settings.accessTokensCreatedCli'),
};

export function createdViaLabel(via: AccessToken['createdVia'], t: Translator['t'] = englishTranslator.t): string {
  return via === 'CLI_DEVICE' ? t('settings.accessTokensCreatedCli') : t('settings.accessTokensCreatedWeb');
}

/** Why a token that no longer works stopped, in the list's words. */
export function endedLine(
  token: Pick<AccessToken, 'state' | 'revokedAt' | 'revokedReason' | 'expiresAt'>,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  if (token.state === 'EXPIRED') {
    const at = token.expiresAt ?? token.revokedAt;
    return at ? t('settings.accessTokensExpiredAt', { date: fullDate(at, locale) }) : t('settings.accessTokensExpired');
  }
  const date = token.revokedAt ? fullDate(token.revokedAt, locale) : null;
  if (token.revokedReason === 'ADMIN') {
    return date ? t('settings.accessTokensRevokedAdminAt', { date }) : t('settings.accessTokensRevokedAdmin');
  }
  if (token.revokedReason === 'PASSWORD_CHANGED') {
    return date ? t('settings.accessTokensRevokedPwdAt', { date }) : t('settings.accessTokensRevokedPwd');
  }
  return date ? t('settings.accessTokensRevokedAt', { date }) : t('settings.accessTokensRevokedLabel');
}
