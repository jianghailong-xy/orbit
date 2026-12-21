import { queryOptions } from '@tanstack/react-query';
import { formatUiDate, type UiLanguage } from '@orbit/shared';
import { api } from '../api';
import { streamPoll } from './listBudget';
import { englishTranslator, type Translator } from './locale';

/**
 * Settings → Secrets (project "Secrets management page"): every copy of a secret on a machine, and the saved
 * secrets "Use saved" offers. Labels, places, states and dates only: no route returns a value, and nothing here
 * asks for one back.
 */

export type GrantState = 'PENDING_DELIVERY' | 'ACTIVE' | 'REMOVING' | 'REMOVED';
export type GrantEndReason =
  | 'TASK_ENDED' | 'SESSION_ENDED' | 'EXPIRED' | 'WITHDRAWN' | 'REVOKED' | 'MOVED' | 'RUNNER_DELETED'
  | 'KEY_UNREADABLE' | 'DELIVERY_FAILED';

/** One copy of a secret on a machine (GET /account-secrets/grants). */
export interface SecretGrant {
  id: string;
  requestId: string;
  label: string;
  exposure: 'ENV' | 'FILE';
  envName: string | null;
  filePath: string | null;
  /** `id` is null once the runner is deleted; `name` is then the one recorded on the copy. */
  runner: { id: string | null; name: string | null; online: boolean; lastHeartbeatAt: string | null };
  sessionId: string;
  sessionTitle: string | null;
  taskId: string | null;
  taskTitle: string | null;
  taskScoped: boolean;
  state: GrantState;
  endReason: GrantEndReason | null;
  removalNote: string | null;
  createdAt: string;
  fetchedAt: string | null;
  deliveredAt: string | null;
  expiresAt: string;
  removedAt: string | null;
  savedSecretId: string | null;
  deliveryHint: { reason: 'RUNNER_OFFLINE' | 'FETCHED_NOT_ACKED' | 'NOT_FETCHED'; since: string } | null;
}

/** One saved secret as the Secrets page lists it (GET /account-secrets). */
export interface SavedSecret {
  id: string;
  label: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  liveCopies: { count: number; runnerNames: string[] };
}

/** Refreshed on the same realtime events, and at the same floor, as the owner-request card (ownerRequestsQuery). */
const LIKE_OWNER_REQUESTS = { meta: { entities: ['session'] }, refetchInterval: streamPoll(20_000) } as const;

/** The saved secrets, with their dates and live copies. Shares accountSecretsQuery's key, so a write refreshes both. */
export const savedSecretsQuery = () =>
  queryOptions({
    queryKey: ['account-secrets'] as const,
    queryFn: () => api<{ secrets: SavedSecret[] }>('/account-secrets'),
    ...LIKE_OWNER_REQUESTS,
  });

/** Every copy on a machine: live, and removed in the last 30 days (the page hides those until asked). */
export const secretGrantsQuery = () =>
  queryOptions({
    queryKey: ['account-secrets', 'grants'] as const,
    queryFn: () => api<{ grants: SecretGrant[] }>('/account-secrets/grants?removed=30d'),
    ...LIKE_OWNER_REQUESTS,
  });

export const revokeGrant = (id: string) =>
  api<void>(`/account-secrets/grants/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
export const createSavedSecret = (label: string, value: string) =>
  api<SavedSecret>('/account-secrets', { method: 'POST', body: { label, value } });
export const replaceSavedSecret = (id: string, value: string) =>
  api<void>(`/account-secrets/${encodeURIComponent(id)}`, { method: 'PUT', body: { value } });
export const deleteSavedSecret = (id: string, revokeCopies: boolean) =>
  api<void>(`/account-secrets/${encodeURIComponent(id)}${revokeCopies ? '?revokeCopies=true' : ''}`, { method: 'DELETE' });

// ─── Words ────────────────────────────────────────────────────────────────────────────────────

/** How a row reads: the state chip, its tone, and whether it needs the owner's attention. */
export type GrantView = 'ACTIVE' | 'WAITING' | 'REMOVING' | 'UNCONFIRMED' | 'REMOVED';

const GRANT_CHIP_KEY: Record<GrantView, { key: Parameters<Translator['t']>[0]; tone: 'green' | 'orange' | 'blue' | 'red' | 'default' }> = {
  ACTIVE: { key: 'settings.secretsChipActive', tone: 'green' },
  WAITING: { key: 'settings.secretsChipWaiting', tone: 'orange' },
  REMOVING: { key: 'settings.secretsChipRemoving', tone: 'blue' },
  UNCONFIRMED: { key: 'settings.secretsChipUnconfirmed', tone: 'red' },
  REMOVED: { key: 'settings.secretsChipRemoved', tone: 'default' },
};

export const GRANT_CHIP: Record<GrantView, { text: string; tone: 'green' | 'orange' | 'blue' | 'red' | 'default' }> = {
  ACTIVE: { text: englishTranslator.t(GRANT_CHIP_KEY.ACTIVE.key), tone: 'green' },
  WAITING: { text: englishTranslator.t(GRANT_CHIP_KEY.WAITING.key), tone: 'orange' },
  REMOVING: { text: englishTranslator.t(GRANT_CHIP_KEY.REMOVING.key), tone: 'blue' },
  UNCONFIRMED: { text: englishTranslator.t(GRANT_CHIP_KEY.UNCONFIRMED.key), tone: 'red' },
  REMOVED: { text: englishTranslator.t(GRANT_CHIP_KEY.REMOVED.key), tone: 'default' },
};

export const grantChip = (view: GrantView, t: Translator['t'] = englishTranslator.t) => ({
  text: t(GRANT_CHIP_KEY[view].key),
  tone: GRANT_CHIP_KEY[view].tone,
});

/**
 * "Removal unconfirmed" is not a state of its own: it is REMOVED with endReason RUNNER_DELETED, the one case where a
 * copy may still be on a machine. A live copy whose scope has ended reads as Removing: the sweep is about to end it.
 */
export function grantView(grant: SecretGrant): GrantView {
  if (grant.state === 'REMOVED') return grant.endReason === 'RUNNER_DELETED' ? 'UNCONFIRMED' : 'REMOVED';
  if (grant.state === 'REMOVING' || grant.endReason) return 'REMOVING';
  return grant.state === 'PENDING_DELIVERY' ? 'WAITING' : 'ACTIVE';
}

/** Still (possibly) on a machine: counted as live, and Revoke/Cancel apply. */
export const isLive = (grant: SecretGrant) => grant.state !== 'REMOVED';

const END_REASON_KEY: Record<GrantEndReason, Parameters<Translator['t']>[0]> = {
  TASK_ENDED: 'settings.secretsEndTaskEnded',
  SESSION_ENDED: 'settings.secretsEndSessionEnded',
  EXPIRED: 'settings.secretsEndExpired',
  WITHDRAWN: 'settings.secretsEndWithdrawn',
  REVOKED: 'settings.secretsEndRevoked',
  MOVED: 'settings.secretsEndMoved',
  RUNNER_DELETED: 'settings.secretsEndRunnerDeleted',
  KEY_UNREADABLE: 'settings.secretsEndKeyUnreadable',
  DELIVERY_FAILED: 'settings.secretsEndDeliveryFailed',
};

export const END_REASON: Record<GrantEndReason, string> = {
  TASK_ENDED: englishTranslator.t(END_REASON_KEY.TASK_ENDED),
  SESSION_ENDED: englishTranslator.t(END_REASON_KEY.SESSION_ENDED),
  EXPIRED: englishTranslator.t(END_REASON_KEY.EXPIRED),
  WITHDRAWN: englishTranslator.t(END_REASON_KEY.WITHDRAWN),
  REVOKED: englishTranslator.t(END_REASON_KEY.REVOKED),
  MOVED: englishTranslator.t(END_REASON_KEY.MOVED),
  RUNNER_DELETED: englishTranslator.t(END_REASON_KEY.RUNNER_DELETED),
  KEY_UNREADABLE: englishTranslator.t(END_REASON_KEY.KEY_UNREADABLE),
  DELIVERY_FAILED: englishTranslator.t(END_REASON_KEY.DELIVERY_FAILED),
};

export const endReasonLabel = (reason: GrantEndReason, t: Translator['t'] = englishTranslator.t) =>
  t(END_REASON_KEY[reason]);

export const machineName = (grant: SecretGrant, tArg?: Translator['t']) =>
  grant.runner.name ?? (typeof tArg === 'function' ? tArg : englishTranslator.t)('settings.secretsUnknownMachine');

/** How long since `iso`, as the mockup words it: "20 s", "6 min", "3 h", "2 d". */
export function span(iso: string, now: number, t: Translator['t'] = englishTranslator.t): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return t('settings.secretsSpanSec', { count: s });
  if (s < 3600) return t('settings.secretsSpanMin', { count: Math.floor(s / 60) });
  if (s < 86_400) return t('settings.secretsSpanHour', { count: Math.floor(s / 3600) });
  return t('settings.secretsSpanDay', { count: Math.floor(s / 86_400) });
}

const ago = (iso: string, now: number, t: Translator['t']) =>
  t('settings.secretsSpanAgo', { span: span(iso, now, t) });

/** Why a copy waiting for delivery has not arrived, and since when: one line, or two with the last heartbeat. */
export function deliveryLines(grant: SecretGrant, now: number, t: Translator['t'] = englishTranslator.t): string[] {
  const hint = grant.deliveryHint;
  const machine = machineName(grant, t);
  if (!hint) return [];
  if (hint.reason === 'RUNNER_OFFLINE') {
    return [
      t('settings.secretsOffline', { machine }),
      t('settings.secretsLastHeartbeat', { ago: ago(hint.since, now, t) }),
    ];
  }
  const beat = grant.runner.lastHeartbeatAt
    ? [t('settings.secretsLastHeartbeat', { ago: ago(grant.runner.lastHeartbeatAt, now, t) })]
    : [];
  if (hint.reason === 'FETCHED_NOT_ACKED') {
    return [t('settings.secretsFetchedNotAcked', { machine, ago: ago(hint.since, now, t) }), ...beat];
  }
  return [t('settings.secretsNotFetchedFor', { machine, span: span(hint.since, now, t) }), ...beat];
}

const formatTime24 = (at: Date, locale: UiLanguage): string =>
  new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

const formatShortDay = (at: Date, locale: UiLanguage): string =>
  formatUiDate(at, locale, { month: 'short', day: 'numeric' });

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "01:28" today, "Nov 12" before. */
export function shortWhen(iso: string, now: number, locale: UiLanguage = 'en'): string {
  const at = new Date(iso);
  return sameDay(at, new Date(now)) ? formatTime24(at, locale) : formatShortDay(at, locale);
}

/** "Today, 01:28" today, "Nov 2" before. */
export function lastUsedWhen(
  iso: string | null,
  now: number,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  if (!iso) return t('settings.accessTokensExpiryNever');
  const at = new Date(iso);
  return sameDay(at, new Date(now))
    ? t('settings.secretsTodayTime', { time: formatTime24(at, locale) })
    : formatShortDay(at, locale);
}

/** "Nov 9". */
export const dayOf = (iso: string, locale: UiLanguage = 'en') => formatShortDay(new Date(iso), locale);

/** "Nov 17, 01:28". */
export const dayAndTime = (iso: string, locale: UiLanguage = 'en') =>
  `${dayOf(iso, locale)}, ${formatTime24(new Date(iso), locale)}`;

/** What the copy is called on the machine: the env name or the file path. */
export const exposedName = (grant: SecretGrant) => grant.envName ?? grant.filePath ?? '';

export const copies = (n: number, t: Translator['t'] = englishTranslator.t) =>
  t('settings.secretsLiveCopiesCount', { count: n });
