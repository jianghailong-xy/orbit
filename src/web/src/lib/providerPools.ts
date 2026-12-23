import { queryOptions } from '@tanstack/react-query';
import { AgentProvider, formatUiDate, type PlanUsageSnapshot, type UiLanguage } from '@orbit/shared';
import { api } from '../api';
import { accountIsPaused, pauseResumeTime } from './accountPause';
import { withLogin, type CodexLogin } from './codexLogin';
import { routeId } from './idCodec';
import { englishTranslator, type Translator } from './locale';
import { currentPlanUsageRows, type PlanUsageDisplayRow } from './planUsage';
import type { ProviderRow } from './providerAdmin';
import { formatCapReset, type SharedPool, type SharedPoolKey } from './sharedPools';
import type { ConfiguredProvider } from './workspaceDefaults';

const resolveT = (t?: Translator['t']): Translator['t'] => (typeof t === 'function' ? t : englishTranslator.t);
const resolveLocale = (locale?: UiLanguage): UiLanguage => (locale === 'en' || locale === 'zh-Hans' ? locale : 'en');

/**
 * Account pools as GET /providers/pools serves them (ProvidersService.poolViews): several of the
 * user's own Claude subscriptions under one slug, each member with its own quota and where it
 * stands. Which member a session starting now runs on (`next`) and when a spent pool frees up
 * (`resetsAt`) are the server's answers — the claim's own selector, asked the way the claim asks
 * it — so nothing here re-derives them.
 */

/**
 * Where one member stands, in the order the claim reads a member. INVALID is a shared pool's key that
 * OpenAI refused (a 401): its contributor or an admin replaces it. SIGNED_OUT is the ChatGPT account of
 * a Codex pool of one's own that OpenAI refused: only its owner's sign-in again puts it back.
 *
 * REFUSED and USAGE_UNKNOWN are the two ways the usage endpoint turns a credential away, and they are
 * not the same thing: REFUSED is it refusing to authenticate the key (401), while USAGE_UNKNOWN is it
 * refusing to *report* on a key that works — a Claude Code setup token carrying no `user:profile`
 * scope. A USAGE_UNKNOWN member still runs; it just ranks behind every member whose quota was read.
 */
export type PoolMemberState =
  | 'REFUSED'
  | 'DISABLED'
  | 'INVALID'
  | 'SIGNED_OUT'
  | 'SPENT'
  | 'RUNNING'
  | 'AVAILABLE'
  | 'NO_QUOTA'
  | 'USAGE_UNKNOWN';

export interface PoolMember {
  id: string;
  slug: string;
  label: string;
  presetSlug: string | null;
  enabled: boolean;
  pausedUntil?: string | null;
  /** This account's own quota, read with its own credential. Null when it reports none. */
  planUsage: PlanUsageSnapshot | null;
  state: PoolMemberState;
  /** SPENT only: when this account can take work again — the latest of its spent windows. Null
   *  when a spent window named no reset. */
  resetsAt: string | null;
  /** The member a session starting now would run on. */
  next: boolean;
  /** In a shared pool a member is one of its keys: the key as the server reads it (sharedPools.ts). */
  key?: SharedPoolKey;
  /** In a Codex pool of one's own the one member is its ChatGPT account (codexLogin.ts `withLogin`). */
  login?: CodexLogin;
}

export interface ProviderPool {
  id: string;
  slug: string;
  label: string;
  /** Set only while every member that can run is spent: the EARLIEST of their resets, since one
   *  account freeing up is enough for work to continue. */
  resetsAt: string | null;
  /** Set only when no member can run at all, and no reset will change that — none in it, or each one
   *  disabled, its key refused by the endpoint, or one the pool would not admit today: why, in a few
   *  words. The server refuses to start or switch a session onto such a pool, or to pin a task to it.
   *  A member whose quota could not be READ is not one of those: the pool is offered, and runs on it. */
  unavailable?: string | null;
  members: PoolMember[];
  /** What it runs on: `claude` (the 0265 pools of one's own Claude keys) or `codex` — a pool of one's
   *  own ChatGPT account (migration 0323), or a shared pool. Absent from an older server: `claude`. */
  engine?: string;
  /** A Codex pool of one's own: every ChatGPT account it holds, oldest first — the one its sessions
   *  run on being the first of them. Absent from an older server, which names that one only. */
  logins?: CodexLogin[];
  /** Every engine a Codex pool of one's own runs on, its own first: `['codex', 'claude']` where the
   *  server runs Claude Code on it too (ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY). Absent otherwise: `engine`. */
  engines?: string[];
  /** The first of `logins` — the account the pool's sessions run on, or null before anyone signed in. */
  login?: CodexLogin | null;
  /** A shared pool (sharedPoolAsProviderPool): the whole of it as its page reads it — its people, its
   *  rules and the viewer's place in it. Absent on an account pool of the user's own. */
  shared?: SharedPool;
  /** A Codex pool's: the only models of the runner's Codex catalogue its ChatGPT accounts' plans allow,
   *  as the backend listed them per account (codex-pool-models.ts). Absent while the server does not
   *  know — and from an older server — and the pool offers the whole catalogue. */
  offeredModels?: string[];
}

/** Under ['providers'], so every provider change — a key, a pool, a quota the server re-read, an
 *  account signed in — refreshes it along with the rest of the catalogue. */
export const PROVIDER_POOLS_KEY = ['providers', 'pools'] as const;

/** A Codex pool of one's own comes out of here with its ChatGPT account as its member (withLogin), so
 *  every reader of the list draws it as it draws any pool. */
export const providerPoolsQuery = () =>
  queryOptions({
    queryKey: PROVIDER_POOLS_KEY,
    meta: { entities: ['provider'] },
    queryFn: async () => (await api<ProviderPool[]>('/providers/pools')).map((pool) => withLogin(pool)),
  });

/** A member that can take work now — what "N of M accounts available" counts. One that reports no
 *  quota counts: the claim still picks it, just last. So does one whose quota could not be read at all
 *  (USAGE_UNKNOWN): the key is not refused, and with nothing better in the pool the run goes to it. */
export const canTakeWork = (member: PoolMember): boolean =>
  !accountIsPaused(member.pausedUntil) && (member.state === 'AVAILABLE' ||
  member.state === 'RUNNING' ||
  member.state === 'NO_QUOTA' ||
  member.state === 'USAGE_UNKNOWN');

/**
 * Why the pool would no longer admit each of the user's keys, by key id: the verdict the server puts on
 * the key's own row (`poolRefusal`, GET /providers/mine), in the words joining a pool is refused with.
 * The pool view has no state for it. A member made a metered key, or pointed off api.anthropic.com,
 * before an edit had to pass the pool's admission is no candidate — no claim picks it — but it reports
 * no quota, so the view reads it as last in line (NO_QUOTA).
 */
export type PoolRefusals = ReadonlyMap<string, string>;

export const poolRefusals = (keys: readonly ProviderRow[]): PoolRefusals =>
  new Map(
    keys.flatMap((row): [string, string][] =>
      row.poolRefusal ? [[routeId(row.id) ?? row.id, row.poolRefusal.message]] : [],
    ),
  );

/** Why the pool would no longer admit `member`, or null when it would. One its owner switched off
 *  reads as Disabled instead: that is the reason the server names first for an account that is out. */
export function memberRefusal(member: PoolMember, refusals: PoolRefusals): string | null {
  if (member.state === 'DISABLED') return null;
  return refusals.get(routeId(member.id) ?? member.id) ?? null;
}

/** The "N" of "N of M accounts available": the members a session could start on right now. */
export const availableCount = (pool: ProviderPool, refusals: PoolRefusals): number =>
  pool.members.filter((member) => canTakeWork(member) && !memberRefusal(member, refusals)).length;

/** How many of the user's keys the server would let into a pool. `poolRefusal` is its verdict,
 *  row by row; a row that carries none (an older server) is not counted. */
export const poolEligibleCount = (rows: readonly ProviderRow[]): number =>
  rows.filter((row) => row.poolRefusal === null).length;

/** Whether a pool runs Codex — a shared pool of OpenAI keys, or a pool of one's own ChatGPT account —
 *  rather than its members' Claude subscriptions. */
export const poolRunsCodex = (pool: Pick<ProviderPool, 'engine' | 'shared'>): boolean =>
  !!pool.shared || pool.engine === AgentProvider.CODEX;

/**
 * The pools as providers a session picker can offer and a composer can run: a pool runs on its
 * members' Claude subscriptions, whose models are the Claude CLI's own — the same model space an
 * Anthropic key has — and it carries no quota of its own (each member has one). A shared pool runs
 * Codex on OpenAI's own endpoint, and so does a pool of one's own ChatGPT account: their models are the
 * Codex CLI's.
 */
export const poolsAsProviders = (pools: readonly ProviderPool[]): ConfiguredProvider[] =>
  pools.map((pool) => ({
    slug: pool.slug,
    label: pool.label,
    runtime: poolRunsCodex(pool) ? AgentProvider.CODEX : AgentProvider.CLAUDE,
    models: [],
    defaultModel: null,
    presetSlug: poolRunsCodex(pool) ? 'openai' : 'anthropic',
    modelsFromRuntime: true,
    planUsage: null,
    ...(pool.engines && !pool.shared ? { engines: pool.engines } : {}),
    ...(pool.offeredModels ? { offeredModels: pool.offeredModels } : {}),
  }));

/**
 * The account a session on `pool` is on: the member its last claim chose (`current`), or — before
 * its first claim, as for a draft — the member the next claim picks. Null when the recorded member
 * has since left the pool (the next claim chooses again) or no member can run.
 */
export function sessionPoolAccount(
  pool: ProviderPool,
  memberId: string | null | undefined,
): { member: PoolMember; current: boolean } | null {
  if (memberId) {
    const id = routeId(memberId);
    const member = pool.members.find((m) => routeId(m.id) === id);
    return member ? { member, current: true } : null;
  }
  const next = pool.members.find((m) => m.next && !accountIsPaused(m.pausedUntil));
  return next ? { member: next, current: false } : null;
}

/** What the account beside the quota says about itself when asked (a tooltip on web): the claim's
 *  pick says it is running, the next claim's pick says a session would start on it — a shared pool's
 *  member is one of its keys, which is what the second sentence ends by saying. */
export function poolAccountHelp(
  pool: Pick<ProviderPool, 'label' | 'shared'>,
  account: { member: Pick<PoolMember, 'label'>; current: boolean },
  t?: Translator['t'],
): string {
  const tr = resolveT(t);
  if (account.current) {
    return tr('settings.poolAccountHelpRunning', { pool: pool.label, member: account.member.label });
  }
  return tr(pool.shared ? 'settings.poolAccountHelpStartsKey' : 'settings.poolAccountHelpStartsAccount', {
    pool: pool.label,
    member: account.member.label,
  });
}

/** The gauge a member row shows: the window that stopped a spent member, else the one closest to its
 *  limit — a 5-hour window at 6% says nothing of a weekly one at 97%, which stops the account first.
 *  A tie goes to the first of them, the 5-hour window. A window past its reset at `now` reads fresh
 *  (currentPlanUsageRows). */
export function memberQuota(member: PoolMember, now: number = Date.now()): PlanUsageDisplayRow | null {
  if (!member.planUsage) return null;
  const rows = currentPlanUsageRows(member.planUsage, now);
  const binding = member.state === 'SPENT' ? rows.find((row) => row.window.utilization >= 100) : undefined;
  return (
    binding ??
    rows.reduce<PlanUsageDisplayRow | null>(
      (tightest, row) => (!tightest || row.window.utilization > tightest.window.utilization ? row : tightest),
      null,
    )
  );
}

/** When a window resets, on the phones' clock (RunnerPageFormat.resetsWhen on Apple, RunnerPage.resetsWhen
 *  on Android): `11:59 PM` today, `Thu, Dec 3 at 12:59 AM` on any other day — a weekly limit usually lands
 *  days out, and even tomorrow's bare time would read as today's, already past. */
export function formatResetTime(
  iso: string,
  now: number = Date.now(),
  locale?: UiLanguage,
  t?: Translator['t'],
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const time = `${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, '0')} ${at.getHours() < 12 ? 'AM' : 'PM'}`;
  const today = new Date(now);
  if (
    at.getFullYear() === today.getFullYear() &&
    at.getMonth() === today.getMonth() &&
    at.getDate() === today.getDate()
  ) {
    return time;
  }
  const date = formatUiDate(at, resolveLocale(locale), { weekday: 'short', month: 'short', day: 'numeric' });
  return resolveT(t)('settings.poolResetDateAtTime', { date, time });
}

/** A member's status tag: its words and its colour. `refusal` is why the pool would no longer admit it
 *  (memberRefusal), which outranks whatever the view says. */
export function memberStatus(
  member: PoolMember,
  now?: number,
  refusal?: string | null,
  t?: Translator['t'],
  locale?: UiLanguage,
): { label: string; color: string } {
  const tr = resolveT(t);
  const loc = resolveLocale(locale);
  // Out, however the view reads it. The refusal's own words go on a line of the row's: they run
  // longer than a status has room for.
  if (accountIsPaused(member.pausedUntil, now)) {
    return { label: tr('settings.poolStatusPausedUntil', { when: pauseResumeTime(member.pausedUntil!, now) }), color: 'orange' };
  }
  if (refusal) return { label: tr('common.unavailable'), color: 'red' };
  switch (member.state) {
    case 'RUNNING':
      return { label: tr('settings.poolStatusRunningNow'), color: 'processing' };
    case 'AVAILABLE':
      return { label: tr('settings.poolStatusAvailable'), color: 'green' };
    case 'SPENT':
      // A key is not spent but capped: what ran out is what its contributor lets the others spend on
      // it this month, and that comes back on the first of the next one. One OpenAI itself put out of
      // budget comes back at its own mark instead — a date of its own, said the same way.
      if (member.key) {
        if (member.key.spentUntil) {
          return {
            label: tr('settings.poolStatusOutOfBudgetResets', { when: formatCapReset(member.key.spentUntil, loc) }),
            color: 'orange',
          };
        }
        return {
          label: member.resetsAt
            ? tr('settings.poolStatusAtCapResets', { when: formatCapReset(member.resetsAt, loc) })
            : tr('settings.poolStatusAtCap'),
          color: 'orange',
        };
      }
      return {
        label: member.resetsAt
          ? tr('settings.poolStatusSpentResets', { when: formatResetTime(member.resetsAt, now, loc, tr) })
          : tr('settings.poolStatusSpent'),
        color: 'orange',
      };
    case 'INVALID':
      // Why is a line of the row's own: "Rejected by OpenAI — …" runs past the status column.
      return { label: tr('settings.poolStatusInvalid'), color: 'red' };
    case 'SIGNED_OUT':
      // Its line says what brings it back: its owner's sign-in again.
      return { label: tr('settings.poolStatusSignedOut'), color: 'red' };
    case 'REFUSED':
      return { label: tr('settings.poolStatusKeyRefused'), color: 'red' };
    case 'USAGE_UNKNOWN':
      // Not the refused key's words, and not its red: the endpoint would not report this credential's
      // quota, which says nothing about the credential. The account still runs — last in line.
      return { label: tr('settings.poolStatusUsageUnreadable'), color: 'default' };
    case 'DISABLED':
      return { label: tr('settings.providersDisabled'), color: 'default' };
    default:
      // Last in line, which is not the same as idle: nothing says how much of it is left.
      return { label: tr('settings.poolNoQuotaReported'), color: 'default' };
  }
}

/**
 * What a pool's head says beside "N of M accounts available": the gauge of the member the next
 * session runs on — never an average, which would read 50% for one spent account beside one
 * untouched — or, with none to run on, when the first one frees up, or, with none that can run at
 * all, why.
 */
export type PoolHeadline =
  | { kind: 'next'; member: PoolMember; quota: PlanUsageDisplayRow | null }
  | { kind: 'spent'; resetsAt: string | null }
  | { kind: 'none'; reason: string };

export function poolHeadline(pool: ProviderPool, t?: Translator['t']): PoolHeadline {
  const tr = resolveT(t);
  const next = pool.members.find((m) => m.next && !accountIsPaused(m.pausedUntil));
  if (next) return { kind: 'next', member: next, quota: memberQuota(next) };
  // The server's word before any reading of the members: no reset will help this pool, even one a
  // member it no longer admits still reports a spent window for.
  const paused = pool.members.filter((member) => accountIsPaused(member.pausedUntil));
  if (paused.length === pool.members.length && paused.length > 0) {
    const until = paused.map((member) => member.pausedUntil!).sort()[0];
    return { kind: 'none', reason: tr('settings.poolStatusPausedUntil', { when: pauseResumeTime(until) }) };
  }
  if (pool.unavailable) return { kind: 'none', reason: pool.unavailable };
  if (pool.members.some((m) => m.state === 'SPENT')) return { kind: 'spent', resetsAt: pool.resetsAt };
  // A pool holding ChatGPT accounts is spent rather than capped: the accounts come back by the hour,
  // where keys spent to their caps come back with the month (AccountPools' PoolGauge reads the same).
  const keysOnly = !!pool.shared && !pool.members.some((member) => member.login);
  return { kind: 'none', reason: tr(keysOnly ? 'settings.poolNoKeyCanRun' : 'settings.poolNoAccountCanRun') };
}
