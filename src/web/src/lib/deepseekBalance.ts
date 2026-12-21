import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatUiNumber,
  isDeepSeekKey,
  type ProviderBalance,
  type ProviderBalanceAmount,
  type ProviderBalanceFailure,
  type UiLanguage,
} from '@orbit/shared';
import { api } from '../api';
import { englishTranslator, type Translator } from './locale';
import { PROVIDERS_BASE, PROVIDERS_LIST_KEY, type ProviderRow } from './providerAdmin';

const resolveT = (t?: Translator['t']): Translator['t'] => (typeof t === 'function' ? t : englishTranslator.t);
const resolveLocale = (locale?: UiLanguage): UiLanguage => (locale === 'en' || locale === 'zh-Hans' ? locale : 'en');

// The DeepSeek account balance behind a DeepSeek key (GET /providers/mine/:id/balance). The server
// asks DeepSeek with the stored key and answers with the balance alone; it is the whole account's
// balance, not what Orbit or a session spent — DeepSeek has no spend API to ask.

/** Where DeepSeek takes a top-up. Orbit can't top up for anyone; it only links there. */
export const DEEPSEEK_TOP_UP_URL = 'https://platform.deepseek.com/top_up';

/**
 * Whether a row has a DeepSeek account balance to show: a key the server can ask with, and a DeepSeek
 * key — the shared rule (isDeepSeekKey) the server's balance read applies too (deepseek-balance.ts),
 * which refuses any other row. Every engine the key runs on spends that one account.
 */
export function hasDeepSeekBalance(row: Pick<ProviderRow, 'presetSlug' | 'baseUrl' | 'hasApiKey'>): boolean {
  return row.hasApiKey && isDeepSeekKey(row);
}

/** Under the providers list's key, so saving or deleting a provider reads its balance again. */
export const deepseekBalanceKey = (id: string) => [...PROVIDERS_LIST_KEY, id, 'balance'];

export const deepseekBalanceQuery = (id: string) =>
  queryOptions({
    queryKey: deepseekBalanceKey(id),
    queryFn: () => api<ProviderBalance>(`${PROVIDERS_BASE}/${id}/balance`),
    // The server serves one read for 90 s; asking again sooner only gets that read back.
    staleTime: 60_000,
  });

/**
 * One provider's balance, and a refresh that asks DeepSeek again (the server lets that through at
 * most once per 10 s for a key). Providers holding the same key share the server's read, so they
 * are read again with it.
 */
export function useDeepSeekBalance(id: string) {
  const qc = useQueryClient();
  const query = useQuery(deepseekBalanceQuery(id));
  const refresh = useMutation({
    mutationFn: () => api<ProviderBalance>(`${PROVIDERS_BASE}/${id}/balance?refresh=1`),
    onSuccess: (read) => {
      qc.setQueryData(deepseekBalanceKey(id), read);
      for (const sibling of read.sharedWith) void qc.invalidateQueries({ queryKey: deepseekBalanceKey(sibling.id) });
    },
  });
  return { query, refresh };
}

/** What a failure is, in the few words a provider row has room for. */
export const BALANCE_FAILURE_LABEL: Record<ProviderBalanceFailure, string> = {
  KEY_REJECTED: englishTranslator.t('settings.deepseekFailKeyRejected'),
  NETWORK: englishTranslator.t('settings.deepseekFailNetwork'),
  UPSTREAM_ERROR: englishTranslator.t('settings.deepseekFailUpstream'),
};

export function balanceFailureLabel(reason: ProviderBalanceFailure, t?: Translator['t']): string {
  const tr = resolveT(t);
  if (reason === 'KEY_REJECTED') return tr('settings.deepseekFailKeyRejected');
  if (reason === 'NETWORK') return tr('settings.deepseekFailNetwork');
  return tr('settings.deepseekFailUpstream');
}

/**
 * What a balance read comes to on screen. There is no state in which a number stands in for an
 * answer: until one arrives it is `loading`, and a read that failed — or a request that never
 * reached the server — is `failed`, with why, and no amount at all.
 */
export type BalanceView =
  | { kind: 'loading' }
  | { kind: 'read'; balance: Extract<ProviderBalance, { ok: true }> }
  | { kind: 'failed'; reason: ProviderBalanceFailure | null; label: string; message: string; triedAt: string | null };

export function balanceView(data: ProviderBalance | undefined, error: Error | null, t?: Translator['t']): BalanceView {
  const tr = resolveT(t);
  if (data?.ok) return { kind: 'read', balance: data };
  if (data) {
    return {
      kind: 'failed',
      reason: data.reason,
      label: balanceFailureLabel(data.reason, tr),
      message: data.message,
      triedAt: data.fetchedAt,
    };
  }
  if (error) return { kind: 'failed', reason: null, label: tr('settings.deepseekFailCouldNotLoad'), message: error.message, triedAt: null };
  return { kind: 'loading' };
}

const SYMBOL: Record<string, string> = { CNY: '¥', USD: '$' };

/** An amount as DeepSeek wrote it, with two decimals and its currency's sign: "¥110.00", "$5.00",
 *  or "12.30 EUR" for a currency without one here. */
export function formatBalance(amount: string, currency: string, locale?: UiLanguage): string {
  const n = Number(amount);
  const text = Number.isFinite(n)
    ? formatUiNumber(n, resolveLocale(locale), { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : amount;
  return SYMBOL[currency] ? `${SYMBOL[currency]}${text}` : `${text} ${currency}`;
}

/** The granted and topped-up shares of one currency's bar, in percent — or null when DeepSeek's
 *  two parts add up to nothing to split. */
export function balanceSplit(balance: ProviderBalanceAmount): { granted: number; toppedUp: number } | null {
  const granted = Number(balance.grantedBalance);
  const toppedUp = Number(balance.toppedUpBalance);
  const sum = granted + toppedUp;
  if (!(sum > 0) || granted < 0 || toppedUp < 0) return null;
  return { granted: (granted / sum) * 100, toppedUp: (toppedUp / sum) * 100 };
}

/** "just now", "2 min ago", "3 h ago", "2 d ago": when the server last asked DeepSeek. */
export function balanceAgo(iso: string, now: number, t?: Translator['t']): string {
  const tr = resolveT(t);
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return tr('settings.deepseekAgoJustNow');
  if (minutes < 60) return tr('settings.deepseekAgoMin', { count: String(minutes) });
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? tr('settings.deepseekAgoHour', { count: String(hours) }) : tr('settings.deepseekAgoDay', { count: String(Math.floor(hours / 24)) });
}
