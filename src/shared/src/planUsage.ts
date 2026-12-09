import type {
  PlanUsage,
  PlanUsageBucket,
  PlanUsageSnapshot,
  PlanUsageWindow,
  RunnerEngineAccount,
  RunnerEngineHealth,
} from './dto';
import { AgentProvider } from './enums';

/** A window counts as exhausted at 100% consumed — the provider stops accepting work. */
const EXHAUSTED_UTILIZATION = 100;

/** The Codex account every runner has: the CODEX_HOME its own environment selects. Every other
 *  account is a slot the runner added, named by its id (RunnerEngineAccount.id). */
export const CODEX_DEFAULT_ACCOUNT = 'default';

/**
 * Every rate-limit window in one snapshot that can say its account is spent: the named Claude
 * windows, Kimi Code's monthly pair, the Codex primary/secondary pair, the per-bucket windows Codex
 * reports under `rateLimits`, Antigravity's buckets read as the windows they are (bucketWindow), and
 * a Cursor CLI account's usage limit met (cursorWindows) — but not Cursor's reading, which only
 * orders accounts (windowsWithLength).
 */
function windowsOf(snapshot: PlanUsageSnapshot): PlanUsageWindow[] {
  const windows = [
    snapshot.fiveHour,
    snapshot.sevenDay,
    snapshot.sevenDayOpus,
    snapshot.sevenDaySonnet,
    snapshot.month,
    snapshot.monthCode,
    snapshot.primary,
    snapshot.secondary,
    ...(snapshot.rateLimits ?? []).flatMap((bucket) => [bucket.primary, bucket.secondary]),
    ...(snapshot.buckets ?? []).map(bucketWindow),
    cursorWindows(snapshot).limit,
  ];
  return windows.filter((w): w is PlanUsageWindow => !!w);
}

/**
 * A Cursor CLI account's included usage (PlanUsageIncludedUsage) as the windows the rest of this file
 * weighs, each as long as its period when Cursor names one:
 *
 * - `limit`: a turn on the account met Cursor's usage limit this period, so it is spent until the
 *   included usage resets — or spent with no reset to go by, when the snapshot names none after that
 *   turn (docs/cursor-runtime-contract.md §11: the limit is judged by the turns that meet it). A limit
 *   met before the period began is over, and none.
 * - `reading`: the share used, which Cursor reports only above 0 to mean anything. It orders accounts —
 *   which goes to waste first, which is nearly spent, which has more room — and never says one is
 *   spent: past its included usage a paid plan can go on, on demand.
 */
function cursorWindows(snapshot: PlanUsageSnapshot): { limit?: PlanUsageWindow; reading?: PlanUsageWindow } {
  const included = snapshot.includedUsage;
  if (!included || typeof included !== 'object') return {};
  const mins = CURSOR_PERIOD_MINS[included.period ?? ''];
  const length = mins ? { windowDurationMins: mins } : {};
  const resets = Date.parse(included.resetsAt ?? '');
  const reached = Date.parse(included.limitReachedAt ?? '');
  // Dollar fields win when Cursor sent them: remaining/limit are the included allowance itself,
  // including a true 0% used (full remaining) that totalPercentUsed's "above 0 only" rule would drop.
  const allowance = included.limitCents;
  const remaining = included.remainingCents;
  const usedFromCents =
    typeof allowance === 'number' &&
    Number.isFinite(allowance) &&
    allowance > 0 &&
    typeof remaining === 'number' &&
    Number.isFinite(remaining)
      ? Math.max(0, Math.min(100, ((allowance - remaining) / allowance) * 100))
      : undefined;
  const used = usedFromCents ?? included.percentUsed;
  return {
    ...(Number.isNaN(reached) || reached < Date.parse(included.startsAt ?? '')
      ? {}
      : { limit: { utilization: EXHAUSTED_UTILIZATION, ...(resets > reached ? { resetsAt: included.resetsAt } : {}), ...length } }),
    ...(typeof used === 'number' && Number.isFinite(used) && (usedFromCents !== undefined || used > 0)
      ? { reading: { utilization: used, ...(Number.isNaN(resets) ? {} : { resetsAt: included.resetsAt }), ...length } }
      : {}),
  };
}

/** How long an Antigravity bucket's window is, from agy's own name for it: null for one it names
 *  otherwise. */
const BUCKET_WINDOW_MINS: Record<string, number> = { '5h': 5 * 60, weekly: 7 * 24 * 60 };

/**
 * One Antigravity bucket as a window: what agy says is left, turned into the share consumed every
 * other window speaks in, with its reset — the share every client's page shows too.
 */
function bucketWindow(bucket: PlanUsageBucket): PlanUsageWindow {
  return {
    utilization: (1 - bucket.remainingFraction) * 100,
    ...(bucket.resetTime ? { resetsAt: bucket.resetTime } : {}),
    ...(BUCKET_WINDOW_MINS[bucket.window] ? { windowDurationMins: BUCKET_WINDOW_MINS[bucket.window] } : {}),
  };
}

/** The group an Antigravity bucket belongs to, from its id, which agy spells `<group>-<window>`:
 *  `gemini` for `gemini-5h`, `gemini-argon-wtu` for `gemini-argon-wtu-weekly`. */
function bucketGroup(bucket: PlanUsageBucket): string {
  const id = bucket.id.toLowerCase();
  const suffix = `-${bucket.window.toLowerCase()}`;
  return id.endsWith(suffix) ? id.slice(0, -suffix.length) : id;
}

/**
 * The windows that cap a whole Cursor account, with the name a reason calls each by: the usage
 * limit a Cursor account met this period (cursorWindows). Cursor's reading is not one: past its
 * included usage a paid plan goes on, on demand. Antigravity's buckets are not whole-account caps
 * either — every Antigravity bucket belongs to a model group (`gemini`, `3p`, or a model's own
 * like `gemini-argon-wtu`), so a spent `3p-weekly` never caps a Gemini model; each Antigravity
 * model is judged on its own group ({@link antigravityModelQuota}). Empty for other engines.
 */
export function accountCapWindows(snapshot: PlanUsageSnapshot): Array<[PlanUsageWindow, string]> {
  const limit = cursorWindows(snapshot).limit;
  return limit ? [[limit, 'usage limit']] : [];
}

/** Whether a Cursor snapshot carries any reading of its included usage: the quota was read, spent or not. */
export function cursorUsageRead(snapshot: PlanUsageSnapshot): boolean {
  const { limit, reading } = cursorWindows(snapshot);
  return Boolean(limit || reading);
}

/**
 * The Antigravity buckets that a run on `model` actually spends: a group of the model's own first
 * (`gemini-argon-wtu` for `gemini-4-argon`), else its family's (`gemini` for `gemini-*`, `3p` for
 * any other model). Empty when no bucket of that group was reported — another group's bucket (e.g.
 * `3p-weekly` for a Gemini model) is never one this model spends. Every bucket when no model is
 * named.
 */
export function antigravitySpentBuckets(
  buckets: readonly PlanUsageBucket[],
  model: string | null | undefined,
): PlanUsageBucket[] {
  const name = model?.trim().toLowerCase() ?? '';
  if (!name) return [...buckets];
  const family = name.startsWith('gemini-') ? 'gemini' : '3p';
  const words = new Set(name.split('-'));
  const own = buckets.filter((bucket) => {
    const group = bucketGroup(bucket);
    return group.startsWith(`${family}-`) && group.slice(family.length + 1).split('-').some((word) => words.has(word));
  });
  if (own.length > 0) return own;
  return buckets.filter((bucket) => bucketGroup(bucket) === family);
}

/**
 * The buckets of an Antigravity account that a run on `model` spends. agy's `/usage` groups buckets
 * by the models that share them, and the runner reports them flattened, by id alone (contract
 * §16.6). On agy 1.4.12 (2026-11-01, a Pro plan): Gemini Flash and Pro share `gemini-weekly` and
 * `gemini-5h`; Claude and GPT-OSS share `3p-weekly` and `3p-5h`; Gemini 4 Argon has its own
 * `gemini-argon-wtu-weekly` (on Ultra, agy says, Argon shares the Gemini group's). So a `gemini-` model
 * spends the `gemini` group and any other model the `3p` group, unless a group of their own names the
 * model: `argon`, of `gemini-4-argon`. Every bucket when no model is named (agy runs its own default)
 * or no group is the model's.
 */
export function antigravityModelBuckets(
  buckets: readonly PlanUsageBucket[],
  model: string | null | undefined,
): PlanUsageBucket[] {
  const matched = antigravitySpentBuckets(buckets, model);
  return matched.length > 0 ? matched : [...buckets];
}

/** Quota standing for one model on an Antigravity account, judged strictly on the bucket group that model spends. */
export interface AntigravityModelQuota {
  /** Fullest live bucket the model spends; null when none is live (past reset or no matching group). */
  quota: { utilization: number; window: string; group: string; groupName: string } | null;
  /** Whether any live bucket the model spends is nearly spent (quotaNearLimit). */
  nearLimit: boolean;
  /** When the model's longest live bucket resets (quotaExpiry); null when none is ahead. */
  expiresAt: number | null;
  expiryWindowMins: number | null;
  /** Whether the snapshot reported at least one bucket for this model's group. */
  matched: boolean;
}

/**
 * Standing of one Antigravity model against its account's reported buckets: fullness, near-limit
 * status, and reset expiry computed strictly from {@link antigravitySpentBuckets}. A spent `3p-weekly`
 * bucket never blocks or marks near-limit a `gemini-*` model, and a spent `gemini-weekly` bucket never
 * blocks a third-party model.
 */
export function antigravityModelQuota(
  buckets: readonly PlanUsageBucket[],
  model: string | null | undefined,
  now: Date,
): AntigravityModelQuota {
  const mine = antigravitySpentBuckets(buckets, model);
  if (mine.length === 0) {
    return { quota: null, nearLimit: false, expiresAt: null, expiryWindowMins: null, matched: false };
  }
  let quota: AntigravityModelQuota['quota'] = null;
  for (const bucket of mine) {
    const window = bucketWindow(bucket);
    if (Date.parse(window.resetsAt ?? '') <= now.getTime()) continue;
    const utilization = Math.round(window.utilization * 100) / 100;
    if (!quota || utilization > quota.utilization) {
      const group = bucketGroup(bucket);
      quota = {
        utilization,
        window: bucket.window === '5h' ? '5-hour' : bucket.window,
        group,
        groupName: antigravityGroupName(group),
      };
    }
  }
  const scoped: PlanUsageSnapshot = { buckets: mine };
  const { at, mins } = quotaExpiry(scoped, now);
  return {
    quota,
    nearLimit: quotaNearLimit(scoped, now),
    expiresAt: Number.isFinite(at) ? at : null,
    expiryWindowMins: Number.isFinite(at) ? mins : null,
    matched: true,
  };
}

/** The shortest window read as weekly or monthly: a week, less the 5% Codex's own window labels allow
 *  (codexWindowLabel in src/runner-go/planusage.go). A daily or a 5-hour window is shorter. */
export const PLAN_USAGE_LONG_WINDOW_MINS = Math.floor(7 * 24 * 60 * 0.95);

/**
 * One weekly or monthly quota of an account, as a task run's pace reads it (docs/model-routing-design.md §6.1):
 * not the fullest of every window (fullestWindow), which mixes a 5-hour window's share with a week's reset, but one
 * quota with its own share, reset and length, and when the runner read it.
 */
export interface PlanUsageLongBucket {
  /** Which quota it is: the snapshot's field (`sevenDay`, `sevenDayOpus`, `month`, `primary`, …), agy's bucket id
   *  (`gemini-weekly`), `fable` for Claude's Fable limit, `includedUsage` for a Cursor CLI account's. */
  id: string;
  /** What a reason line calls it after its engine: '' for the account's own quota, else its family (`Opus`,
   *  `Gemini`, `third-party`, `coding`). */
  name: string;
  /** Which of the account's models spend it: `all`; a Claude family (`opus`, `sonnet`, `fable`); an Antigravity
   *  bucket group (`gemini`, `3p`, `gemini-argon-wtu`). */
  scope: string;
  /** Percent of it consumed, 0..100. */
  utilization: number;
  /** ISO-8601 when it resets; null when the reading named none. */
  resetsAt: string | null;
  /** How long it is, in minutes: at least PLAN_USAGE_LONG_WINDOW_MINS. */
  windowMins: number;
  /** ISO-8601 when the runner read it (PlanUsageSnapshot.fetchedAt); null when it did not say. */
  observedAt: string | null;
}

/** What a reason line calls an Antigravity bucket group. */
function antigravityGroupName(group: string): string {
  if (group === 'gemini') return 'Gemini';
  if (group === '3p') return 'third-party';
  return group;
}

/**
 * Every weekly or monthly quota of one account's snapshot (spentPlanUsage), with the models that spend each: Claude's
 * week and its Opus, Sonnet and Fable weeks; Kimi Code's week and its two months; Codex's primary or secondary window
 * when it is a week or longer; Antigravity's weekly buckets, by group; a Cursor CLI account's included usage when its
 * period is a week or a month. A 5-hour or daily window is none. Empty for a snapshot with none.
 */
export function longBuckets(engine: string, snapshot: PlanUsageSnapshot | null | undefined): PlanUsageLongBucket[] {
  if (!snapshot) return [];
  const observedAt = snapshot.fetchedAt ?? null;
  const out: PlanUsageLongBucket[] = [];
  const add = (window: PlanUsageWindow | undefined, id: string, scope: string, name: string, mins: number | null | undefined) => {
    const length = window?.windowDurationMins ?? mins ?? null;
    if (!window || length === null || length < PLAN_USAGE_LONG_WINDOW_MINS) return;
    out.push({ id, name, scope, utilization: window.utilization, resetsAt: window.resetsAt ?? null, windowMins: length, observedAt });
  };
  const week = 7 * 24 * 60;
  switch (engine) {
    case AgentProvider.CLAUDE: {
      add(snapshot.sevenDay, 'sevenDay', 'all', '', week);
      add(snapshot.sevenDayOpus, 'sevenDayOpus', 'opus', 'Opus', week);
      add(snapshot.sevenDaySonnet, 'sevenDaySonnet', 'sonnet', 'Sonnet', week);
      // The endpoint names Fable's weekly limit by display name only (quotaTiming reads it the same way).
      const fable = snapshot.modelLimits?.find((limit) => /^fable\b/i.test(limit.model.trim()));
      if (fable) add({ utilization: fable.utilization, resetsAt: fable.resetsAt }, 'fable', 'fable', 'Fable', week);
      break;
    }
    case AgentProvider.CODEX:
      // Only a window that says how long it is: Codex reports a Plus login's 5-hour window in the slot a Pro login's
      // weekly one takes.
      add(snapshot.primary, 'primary', 'all', '', null);
      add(snapshot.secondary, 'secondary', 'all', '', null);
      break;
    case AgentProvider.KIMI:
      add(snapshot.sevenDay, 'sevenDay', 'all', '', week);
      add(snapshot.month, 'month', 'all', '', MONTH_MINS);
      add(snapshot.monthCode, 'monthCode', 'all', 'coding', MONTH_MINS);
      break;
    case AgentProvider.ANTIGRAVITY:
      for (const bucket of snapshot.buckets ?? []) {
        const group = bucketGroup(bucket);
        add(bucketWindow(bucket), bucket.id, group, antigravityGroupName(group), null);
      }
      break;
    case AgentProvider.CURSOR:
      add(cursorWindows(snapshot).reading, 'includedUsage', 'all', 'included usage', null);
      break;
    default:
      break;
  }
  return out;
}

/**
 * The weekly or monthly quotas of `buckets` (longBuckets) that a run on `model` spends. On Claude the account's week,
 * and a family's own week when the model is of that family (`claude-opus-…` spends `opus`). On Antigravity the groups
 * antigravityModelBuckets would give the model — a group of the model's own, else its family's (`gemini` for a
 * `gemini-` model, `3p` for any other) — and none when the account reports no weekly bucket of that group: another
 * group's week is not one this model spends. Every one of them when no model is named. On every other engine, all.
 */
export function modelLongBuckets(
  engine: string,
  buckets: readonly PlanUsageLongBucket[],
  model: string | null | undefined,
): PlanUsageLongBucket[] {
  const name = model?.trim().toLowerCase() ?? '';
  if (!name) return [...buckets];
  if (engine === AgentProvider.CLAUDE) return buckets.filter((b) => b.scope === 'all' || name.includes(b.scope));
  if (engine !== AgentProvider.ANTIGRAVITY) return buckets.filter((b) => b.scope === 'all');
  const family = name.startsWith('gemini-') ? 'gemini' : '3p';
  const words = new Set(name.split('-'));
  const own = buckets.filter((b) => b.scope.startsWith(`${family}-`)
    && b.scope.slice(family.length + 1).split('-').some((word) => words.has(word)));
  return own.length > 0 ? own : buckets.filter((b) => b.scope === family);
}

/** At or over this share consumed, a window is nearly spent: an account there is used last, since a
 *  run started on it would soon meet its limit and have to move. The composer's gauge turns amber here. */
const NEAR_LIMIT_UTILIZATION = 90;

/** The same for a window of five hours or less (SHORT_WINDOW_MINS), which runs out far sooner: every
 *  session already on the account stays there and spends what is left along with the new one. On
 *  2026-10-02 eighteen sessions shared one account's 5-hour window and three hit its limit in the same
 *  minute — one started after the window passed 80% — while Default had used 1% of its own. A
 *  scheduling margin only: the gauge still turns amber at NEAR_LIMIT_UTILIZATION. A window's length
 *  decides it, never its slot: Codex reports a Pro login's weekly window as its `primary`, the slot a
 *  Plus login's 5-hour one takes. */
const SHORT_WINDOW_NEAR_LIMIT_UTILIZATION = 80;
const SHORT_WINDOW_MINS = 5 * 60;

/** How long a monthly window is, for weighing it against the others: longer than any week, which is
 *  all its length decides here (quotaExpiresAt takes the longest window, quotaNearLimit a short one). */
const MONTH_MINS = 30 * 24 * 60;

/** How long a Cursor CLI period is, from Cursor's own name for it (PlanUsageIncludedUsage.period). */
const CURSOR_PERIOD_MINS: Record<string, number> = { weekly: 7 * 24 * 60, monthly: MONTH_MINS };

/** Every window of one snapshot with its length in minutes: Claude's and Kimi Code's named windows by
 *  their names, Codex's as they report it (null when one does not), and a Cursor CLI account's usage
 *  limit met and its reading, as long as its period (cursorWindows). */
function windowsWithLength(snapshot: PlanUsageSnapshot): Array<{ window: PlanUsageWindow; mins: number | null }> {
  const named: Array<[PlanUsageWindow | undefined, number]> = [
    [snapshot.fiveHour, 5 * 60],
    [snapshot.sevenDay, 7 * 24 * 60],
    [snapshot.sevenDayOpus, 7 * 24 * 60],
    [snapshot.sevenDaySonnet, 7 * 24 * 60],
    [snapshot.month, MONTH_MINS],
    [snapshot.monthCode, MONTH_MINS],
  ];
  const cursor = cursorWindows(snapshot);
  const reported = [
    snapshot.primary,
    snapshot.secondary,
    ...(snapshot.rateLimits ?? []).flatMap((bucket) => [bucket.primary, bucket.secondary]),
    ...(snapshot.buckets ?? []).map(bucketWindow),
    cursor.limit,
    cursor.reading,
  ];
  return [
    ...named.flatMap(([window, mins]) => (window ? [{ window, mins: window.windowDurationMins ?? mins }] : [])),
    ...reported.flatMap((window) => (window ? [{ window, mins: window.windowDurationMins ?? null }] : [])),
  ];
}

/**
 * When what an account has left of its quota goes to waste: the reset of its longest window — a
 * weekly one where it has one — which gives back a full window whatever was left of the old one. A
 * shorter window's reset loses nothing the longer one does not cap anyway. When no window says how
 * long it is, the latest reset. Infinity when no window names a reset ahead of `now`: nothing is known
 * to expire.
 */
export function quotaExpiresAt(snapshot: PlanUsageSnapshot | null | undefined, now: Date): number {
  return quotaExpiry(snapshot, now).at;
}

/** quotaExpiresAt's moment, with the length in minutes of the window whose reset it is: null when no window
 *  ahead says how long it is (or none is ahead). What tells a weekly quota about to go to waste from a 5-hour
 *  window that always resets within hours. */
export function quotaExpiry(snapshot: PlanUsageSnapshot | null | undefined, now: Date): { at: number; mins: number | null } {
  const ahead = (snapshot ? windowsWithLength(snapshot) : []).filter(
    ({ window }) => Date.parse(window.resetsAt ?? '') > now.getTime(),
  );
  if (ahead.length === 0) return { at: Number.POSITIVE_INFINITY, mins: null };
  const longest = Math.max(...ahead.map(({ mins }) => mins ?? -1));
  const pick = longest >= 0 ? ahead.filter(({ mins }) => (mins ?? -1) === longest) : ahead;
  return { at: Math.max(...pick.map(({ window }) => Date.parse(window.resetsAt!))), mins: longest >= 0 ? longest : null };
}

/** Whether any window of `snapshot` is nearly spent — SHORT_WINDOW_NEAR_LIMIT_UTILIZATION for one of
 *  five hours or less, NEAR_LIMIT_UTILIZATION for a longer one or one of unknown length — and not past
 *  its reset. */
export function quotaNearLimit(snapshot: PlanUsageSnapshot | null | undefined, now: Date): boolean {
  return (snapshot ? windowsWithLength(snapshot) : []).some(
    ({ window: w, mins }) =>
      w.utilization >= (mins !== null && mins <= SHORT_WINDOW_MINS ? SHORT_WINDOW_NEAR_LIMIT_UTILIZATION : NEAR_LIMIT_UTILIZATION)
      && !(Date.parse(w.resetsAt ?? '') <= now.getTime()),
  );
}

/**
 * The snapshot describing `provider`'s quota, or undefined when this runner reports none
 * for it. Newer runners nest one snapshot per runtime; older ones report a single flat
 * snapshot that names its own provider. A snapshot is never assumed to cover a provider it
 * does not name — an agent on a BYOK/custom provider slug (which borrows a built-in runtime
 * but bills its own key) must not inherit that runtime's subscription quota.
 */
function snapshotFor(usage: PlanUsage, provider: string): PlanUsageSnapshot | undefined {
  const nested = (usage as Record<string, unknown>)[provider];
  if (nested && typeof nested === 'object') return nested as PlanUsageSnapshot;
  return usage.provider === provider ? usage : undefined;
}

/**
 * One Codex account's own part of a runner's Codex snapshot. Default's is the snapshot's own windows,
 * and is undefined when the snapshot holds nothing of Default's, only other accounts (the runner has
 * not read Default); every other account's is its entry under `accounts`.
 */
export function codexAccountSnapshot(
  snapshot: PlanUsageSnapshot,
  account: string,
): PlanUsageSnapshot | undefined {
  if (account !== CODEX_DEFAULT_ACCOUNT) {
    const others = snapshot.accounts;
    const entry =
      others && typeof others === 'object' && Object.prototype.hasOwnProperty.call(others, account)
        ? others[account]
        : undefined;
    return entry && typeof entry === 'object' ? entry : undefined;
  }
  if (snapshot.accounts === undefined) return snapshot;
  const { accounts: _others, ...own } = snapshot;
  return Object.keys(own).some((key) => key !== 'provider') ? own : undefined;
}

/**
 * The snapshot of `provider`'s quota a run spends. For an engine whose CLI keeps a login per
 * directory — Codex, Claude, Antigravity, Kimi Code, Cursor CLI — that is one account's: `account`
 * names it (accountOfEnv) and defaults to Default, the only account there was before accounts; null is
 * a run that spends no account's subscription, which no snapshot describes. Their runners all report
 * their other accounts the same way, under the snapshot's `accounts` (codexAccountSnapshot).
 */
function spentSnapshot(
  usage: PlanUsage,
  provider: string,
  account: string | null | undefined,
): PlanUsageSnapshot | undefined {
  const snapshot = snapshotFor(usage, provider);
  if (!snapshot || !isAccountEngine(provider)) return snapshot;
  return account === null ? undefined : codexAccountSnapshot(snapshot, account ?? CODEX_DEFAULT_ACCOUNT);
}

/**
 * The snapshot of `provider`'s quota a run on `account` spends — the one {@link planUsageBlockedUntil}
 * and {@link planUsageReported} judge — for a reader that weighs its windows itself. Undefined when
 * this runner reports none for it.
 */
export function spentPlanUsage(
  usage: PlanUsage | null | undefined,
  provider: string,
  account?: string | null,
): PlanUsageSnapshot | undefined {
  return usage ? spentSnapshot(usage, provider, account) : undefined;
}

/** `path` with `.`, `..`, repeated and trailing separators resolved away; null unless absolute. */
function cleanAbsolutePath(path: string): string | null {
  if (!path.startsWith('/')) return null;
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return '/' + parts.join('/');
}

/** The directory one account lives in, under whichever name its report carries it (home, or the
 *  codex-named field an older runner sends). */
export function accountDir(account: RunnerEngineAccount): string {
  return account.home ?? account.codexHome ?? '';
}

/** The variables that mean a run brings a credential of its own rather than spending a login the
 *  machine holds, per engine. Read where the run is judged: such a run spends no account's
 *  subscription, so no account's quota holds it back. Any one of them set is enough, except for an
 *  engine in OWN_CREDENTIAL_NEEDS_ALL. */
const OWN_CREDENTIAL_KEYS: Partial<Record<string, readonly string[]>> = {
  codex: ['CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL'],
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN'],
  antigravity: ['GEMINI_API_KEY'],
  kimi: ['KIMI_MODEL_NAME', 'KIMI_MODEL_API_KEY'],
  // A key or token in the environment signs Cursor CLI in by itself (docs/cursor-runtime-contract.md
  // §2.3): no account's login is spent — unless the run names an added account, whose login the runner
  // hands the CLI in their place (accountOfEnv).
  cursor: ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'],
};

/** The engines whose variables above count only all together. Kimi Code runs on a model of the
 *  session's own only when the session names both the model and its key (src/runner-go
 *  kimiUsesEnvModel, which hasInjectedCredentials reads): either one alone still runs on the
 *  account's login. */
const OWN_CREDENTIAL_NEEDS_ALL: ReadonlySet<string> = new Set(['kimi']);

/** The directory an engine's own login lives in when the run names none: what its CLI resolves
 *  (CODEX_HOME else ~/.codex; CLAUDE_CONFIG_DIR else ~/.claude; KIMI_CODE_HOME else ~/.kimi-code).
 *  Antigravity's Default is the runner's own Google sign-in, which no variable or HOME moves: a run
 *  that names no directory is on it. So is Cursor CLI's, a directory the runner keeps under its own
 *  home (docs/cursor-runtime-contract.md §16.2). */
const ENGINE_DEFAULT_DIR: Partial<Record<string, (home: string | undefined) => string | undefined>> = {
  codex: (home) => (home === undefined ? undefined : `${home}/.codex`),
  claude: (home) => (home === undefined ? undefined : `${home}/.claude`),
  antigravity: () => undefined,
  kimi: (home) => (home === undefined ? undefined : `${home}/.kimi-code`),
  cursor: () => undefined,
};

/** The variable that hands one account's directory to each engine that keeps accounts: the CLI's own
 *  for Codex, Claude Code and Kimi Code; for Antigravity, whose agy takes a flag instead, the runner's
 *  (it picks the sign-in a session's copy is made from, src/runner-go/antigravity_account_slot.go); and
 *  for Cursor CLI the runner's too: it reads it to pick the account a session's CLI signs in with, and
 *  keeps it out of the CLI's environment (docs/cursor-runtime-contract.md §16.2). */
export const ACCOUNT_DIR_VAR: Readonly<Record<AccountEngine, string>> = {
  codex: 'CODEX_HOME',
  claude: 'CLAUDE_CONFIG_DIR',
  antigravity: 'ORBIT_ANTIGRAVITY_GOOGLE_DIR',
  kimi: 'KIMI_CODE_HOME',
  cursor: 'ORBIT_CURSOR_ACCOUNT_DIR',
};

/** The engines that keep a login per directory, so that one runner holds several accounts of them. */
export const ACCOUNT_ENGINES: readonly AccountEngine[] = ['claude', 'codex', 'antigravity', 'kimi', 'cursor'];

export function isAccountEngine(engine: string | null | undefined): engine is AccountEngine {
  return !!engine && (ACCOUNT_ENGINES as readonly string[]).includes(engine);
}

/**
 * Which of a runner's accounts a session spends, from the env it runs with (the workspace env
 * dispatch hands the runner) and the accounts that runner reports — resolved the way the runner
 * resolves it: no config-directory variable is Default, and one that is set (or moved by HOME) is
 * the account living there. Engines that keep no login per directory have no account to name, and
 * answer null.
 *
 * null means the session spends no account's subscription this runner reports: a credential of its
 * own (OWN_CREDENTIAL_KEYS — what the runner's hasInjectedCredentials reads), or a directory none
 * of its accounts lives in.
 *
 * Cursor CLI is the one engine where an account the session names outranks a credential in its
 * environment: the runner hands the CLI that account's login in place of a CURSOR_API_KEY or
 * CURSOR_AUTH_TOKEN the workspace set (docs/cursor-runtime-contract.md §16.3; src/runner-go
 * cursorLaunchCredential), so the run spends that account. Default named counts as none named: the
 * runner reads Default's login only for a run whose environment brings no credential.
 */
export function accountOfEnv(
  provider: string | null | undefined,
  env: Readonly<Record<string, unknown>> | null | undefined,
  accounts: readonly RunnerEngineAccount[] | null | undefined,
): string | null {
  const vars = env ?? {};
  const set = (key: string) => {
    const value = vars[key];
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
  };
  const own = OWN_CREDENTIAL_KEYS[provider ?? ''];
  const defaultDir = ENGINE_DEFAULT_DIR[provider ?? ''];
  if (!own || !defaultDir || !isAccountEngine(provider)) return null;
  const accountAt = (dir: string) => {
    const where = cleanAbsolutePath(dir);
    if (where === null) return null;
    return (accounts ?? []).find((account) => cleanAbsolutePath(accountDir(account)) === where)?.id ?? null;
  };
  const named = set(ACCOUNT_DIR_VAR[provider]);
  if (provider === AgentProvider.CURSOR && named !== undefined) {
    const account = accountAt(named);
    if (account !== CODEX_DEFAULT_ACCOUNT) return account;
  }
  const ownCredential = OWN_CREDENTIAL_NEEDS_ALL.has(provider)
    ? own.every((key) => set(key))
    : Object.keys(vars).some((key) => own.includes(key) && set(key));
  if (ownCredential) return null;
  const dir = named ?? defaultDir(set('HOME'));
  if (dir === undefined) return CODEX_DEFAULT_ACCOUNT;
  return accountAt(dir);
}

/**
 * Which of a runner's Codex accounts a session spends (accountOfEnv). The runner resolves it the
 * same way (codexSessionAccountSlot, src/runner-go/codex_state.go).
 */
export function codexAccountOfEnv(
  env: Readonly<Record<string, unknown>> | null | undefined,
  accounts: readonly RunnerEngineAccount[] | null | undefined,
): string | null {
  return accountOfEnv('codex', env, accounts);
}

/**
 * Does this runner report `provider`'s quota at all? This is the question
 * {@link planUsageBlockedUntil} cannot answer, because it collapses two very different
 * situations into the same `null`: "the quota is reported and demonstrably fine" and "there
 * is no quota data here to judge by".
 *
 * That distinction matters to anything holding work back after a usage-limit failure. With a
 * readable snapshot, a null verdict is positive knowledge — the window has reset, so work
 * should resume at once. With no snapshot the caller is blind, and resuming immediately is
 * what turns a multi-day quota outage into a once-a-minute respawn loop.
 *
 * For Codex and Claude the question is about one account, `account`: the one the run spends
 * (accountOfEnv), Default when omitted, and null for a run spending no account's subscription —
 * about which this runner reports nothing.
 *
 * A Cursor CLI account is reported only once its snapshot says when its included usage resets
 * (PlanUsageIncludedUsage.resetsAt). Cursor's dashboard never says an account cannot run — only a
 * turn that meets its limit does — so that reset is what there is to judge by: without it, a limit
 * met holds nothing back and names no moment to try again.
 */
export function planUsageReported(
  usage: PlanUsage | null | undefined,
  provider: string,
  account?: string | null,
): boolean {
  if (!usage) return false;
  const snapshot = spentSnapshot(usage, provider, account);
  if (provider === AgentProvider.CURSOR) return !Number.isNaN(Date.parse(snapshot?.includedUsage?.resetsAt ?? ''));
  return snapshot !== undefined;
}

/**
 * When a run on `account` that has just met `provider`'s usage limit can run again, by this runner's
 * snapshot: {@link planUsageBlockedUntil}'s answer — and for Cursor CLI, whose snapshot says an
 * account is spent only once the runner has seen a turn on it meet the limit (the turn that just
 * ended is reported on its own, ahead of the snapshot that counts it), the reset of the account's
 * included usage (PlanUsageIncludedUsage.resetsAt): when Cursor gives the account its usage back.
 * Null when neither names a moment after `now`.
 */
export function usageLimitResetsAt(
  usage: PlanUsage | null | undefined,
  provider: string,
  now: Date,
  account?: string | null,
  model?: string | null,
): Date | null {
  const blocked = planUsageBlockedUntil(usage, provider, now, account, model);
  if (blocked || provider !== AgentProvider.CURSOR || !usage) return blocked;
  const resets = Date.parse(spentSnapshot(usage, provider, account)?.includedUsage?.resetsAt ?? '');
  return resets > now.getTime() ? new Date(resets) : null;
}

/**
 * When does `provider`'s quota on this runner free up again, if it is exhausted right now?
 * Returns the latest reset among the exhausted windows (all of them must clear before work
 * can resume), or null when nothing is exhausted, the provider isn't covered by this
 * snapshot, or no reset time was reported.
 *
 * Callers use this to avoid starting work that is certain to fail: a run dispatched against
 * an exhausted quota dies immediately with the provider's "usage limit" error, so retrying
 * before `resetsAt` only burns sessions. Requiring a *reported* reset time is deliberate —
 * without one there is no defensible moment to resume, so the caller's normal failure
 * backoff should handle it rather than this returning an indefinite block.
 *
 * The runner refreshes its snapshot shortly after a reset passes, so a stale-but-future
 * `resetsAt` is self-correcting; a past one is simply ignored here.
 *
 * A runner can hold several Codex or Claude accounts, each with its own quota, so what is judged is
 * the account the run will spend (`account`, as for {@link planUsageReported}): Default's exhausted
 * windows hold back a run on Default, never one on another account. For Antigravity, when `model` is
 * given, only the buckets that model spends ({@link antigravitySpentBuckets}) are checked so a spent
 * `3p-weekly` bucket never holds back a Gemini model.
 */
export function planUsageBlockedUntil(
  usage: PlanUsage | null | undefined,
  provider: string,
  now: Date,
  account?: string | null,
  model?: string | null,
): Date | null {
  if (!usage) return null;
  const snapshot = spentSnapshot(usage, provider, account);
  if (!snapshot) return null;
  const scoped = provider === AgentProvider.ANTIGRAVITY && model?.trim() && snapshot.buckets
    ? { ...snapshot, buckets: antigravitySpentBuckets(snapshot.buckets, model) }
    : snapshot;
  let latest: number | null = null;
  for (const window of windowsOf(scoped)) {
    if (window.utilization < EXHAUSTED_UTILIZATION) continue;
    if (!window.resetsAt) continue;
    const resetsAt = Date.parse(window.resetsAt);
    if (Number.isNaN(resetsAt) || resetsAt <= now.getTime()) continue;
    if (latest === null || resetsAt > latest) latest = resetsAt;
  }
  return latest === null ? null : new Date(latest);
}

/** The engines whose CLI keeps a login per directory — a CODEX_HOME, a CLAUDE_CONFIG_DIR, an
 *  Antigravity Google sign-in's Gemini directory, a KIMI_CODE_HOME, a Cursor CLI account's directory —
 *  so that a runner can hold several accounts of them, each with its own quota. */
export type AccountEngine = 'codex' | 'claude' | 'antigravity' | 'kimi' | 'cursor';

/**
 * `usage` (a runner's heartbeat planUsage) with Antigravity's quota folded in from the engine health it
 * travels with (RunnerEngineHealth.planUsage, Default's buckets and every other account's under
 * `accounts`), so that one reader weighs every engine's accounts the same way: snapshotFor, the
 * account ranking and the quota gates find it under `antigravity`. The same object when there is none.
 */
export function withEnginePlanUsage(
  usage: PlanUsage | null | undefined,
  engines: readonly RunnerEngineHealth[] | null | undefined,
): PlanUsage | null {
  const reported = engines?.find((engine) => engine.engine === 'antigravity')?.planUsage;
  if (!reported) return usage ?? null;
  const antigravity: PlanUsageSnapshot = { ...reported, provider: AgentProvider.ANTIGRAVITY };
  // Alone it is the payload itself, naming its provider, as an older runner's lone Codex snapshot is:
  // a payload with no provider at all would read as a Claude snapshot to a reader that takes one so.
  return usage ? { ...usage, antigravity } : antigravity;
}

/**
 * Which of a runner's accounts of `engine` a new session starts on when neither it nor its workspace
 * picked one: the one whose quota would otherwise go to waste first. Quota comes back in windows, and
 * whatever an account has left when its window resets is lost — so it is spent first-expiring-first:
 * the account whose quota resets soonest takes the work, and one that resets later is kept for when
 * that one runs out. The server makes this choice when the session is created and stores it; the New
 * Session screen asks the same question to say where a session would start.
 *
 * - Only an account the CLI does not say is signed out is a candidate.
 * - One with a spent window — at 100% and not past its reset, or with no reset time to go by — is
 *   passed over while another can run.
 * - One with a window nearly spent (80% of a 5-hour one, 90% of a longer one — quotaNearLimit) comes
 *   after the rest: a run started there would soon meet its limit and have to move.
 * - Then soonest-expiring first: the reset of each account's longest window (quotaExpiresAt).
 *   Different plans hold very different amounts, so how much is left is not compared across accounts
 *   — only when it expires. An account with nothing reported has nothing known to expire, and comes
 *   after every one that has.
 * - Equal expiry: the one with more room, by its tightest window.
 * - Every candidate spent: the one that frees up first, where the session's run then waits.
 * - Ties go to Default, then to the lower id, so the answer never depends on the order of the report.
 *
 * Where the sessions were counted (RunnerEngineAccount.activeSessions), the first of those order that
 * can run, is not nearly spent and has less than its share ({@link accountShare}) is taken instead.
 * With none, the order above stands: a new session has no conversation to lose, so it may go over.
 *
 * Null when there is nothing to choose between — fewer than two accounts reported, or none signed in —
 * and the session runs where it always did.
 *
 * With `defaultRemoved` — the owner removed this engine's Default from Orbit, and the runner reports
 * another account — there is no such place: Default is no candidate, and the choice is among the
 * accounts that remain, the only one of them included. With every one of them signed out it is the
 * first of them, whose sign-in the session then waits on. Null only when none remains.
 */
export function accountToStartOn(
  engine: AccountEngine,
  accounts: readonly RunnerEngineAccount[] | null | undefined,
  usage: PlanUsage | null | undefined,
  now: Date,
  options: { defaultRemoved?: boolean; model?: string | null } = {},
): string | null {
  const removed = options.defaultRemoved === true;
  const pool = removed ? accounts?.filter((account) => account.id !== CODEX_DEFAULT_ACCOUNT) : accounts;
  if (!pool || pool.length < (removed ? 1 : 2)) return null;
  const candidates = rankAccounts(engine, pool, usage, now, options.model);
  const usable = candidates.filter((c) => c.spentUntil === null);
  const share = accountShare(candidates, now, 1);
  const within = usable.find((c) => !c.nearLimit && withinShare(c, share));
  if (share !== null && within) return within.id;
  if (usable.length > 0) return usable[0].id;
  const first = [...candidates].sort((a, b) => (a.spentUntil ?? 0) - (b.spentUntil ?? 0) || byAccountId(a, b))[0];
  if (first) return first.id;
  return removed ? [...pool].sort(byAccountId)[0].id : null;
}

/** {@link accountToStartOn} for Codex. */
export function codexAccountToStartOn(
  accounts: readonly RunnerEngineAccount[] | null | undefined,
  usage: PlanUsage | null | undefined,
  now: Date,
): string | null {
  return accountToStartOn('codex', accounts, usage, now);
}

/**
 * Which of a runner's accounts of `engine` a session whose own account (`from`) just hit its usage
 * limit can move to, between turns: another account that can run now — not signed out, no spent
 * window — ranked as {@link accountToStartOn} ranks. Never a spent one: when no other account has
 * room, moving gains nothing, and the session waits for the first account to free up, its own or
 * another ({@link accountToMoveToAt}). Null then, and for a runner with no second account.
 *
 * Where the sessions were counted (RunnerEngineAccount.activeSessions), only an account below its share
 * ({@link accountShare}) takes one. With none, the session stays and waits, as it does with no room
 * anywhere, unless `beyondShare` says somebody is waiting on this move: then any account with room
 * will do, the ones below their share first.
 */
export function accountToMoveTo(
  engine: AccountEngine,
  accounts: readonly RunnerEngineAccount[] | null | undefined,
  usage: PlanUsage | null | undefined,
  now: Date,
  from: string,
  options: { beyondShare?: boolean; model?: string | null } = {},
): string | null {
  if (!accounts || accounts.length < 2) return null;
  const ranked = rankAccounts(engine, accounts, usage, now, options.model);
  const share = accountShare(ranked, now, 0);
  const room = ranked.filter((c) => c.id !== from && c.spentUntil === null);
  return (room.find((c) => withinShare(c, share)) ?? (options.beyondShare ? room[0] : undefined))?.id ?? null;
}

/** {@link accountToMoveTo} for Codex. */
export function codexAccountToMoveTo(
  accounts: readonly RunnerEngineAccount[] | null | undefined,
  usage: PlanUsage | null | undefined,
  now: Date,
  from: string,
): string | null {
  return accountToMoveTo('codex', accounts, usage, now, from);
}

/**
 * When a session whose own account (`from`) is spent can go again on another of a runner's accounts
 * of `engine`, for what holds its retry rather than choosing where it goes ({@link accountToMoveTo}):
 * `now` while one has room, else the first moment another frees up — the reset of its spent windows,
 * or the end of its pause. Null when no other account names such a moment: a runner with no second
 * account, every other one signed out, or spent with no reset to go by. An account at its share
 * ({@link accountShare}) is not counted among them, as it does not take the session.
 */
export function accountToMoveToAt(
  engine: AccountEngine,
  accounts: readonly RunnerEngineAccount[] | null | undefined,
  usage: PlanUsage | null | undefined,
  now: Date,
  from: string,
  model?: string | null,
): Date | null {
  if (!accounts || accounts.length < 2) return null;
  const ranked = rankAccounts(engine, accounts, usage, now, model);
  const share = accountShare(ranked, now, 0);
  const others = ranked.filter((c) => c.id !== from && withinShare(c, share));
  if (others.some((c) => c.spentUntil === null)) return now;
  const first = Math.min(...others.map((c) => c.spentUntil ?? Number.POSITIVE_INFINITY));
  return Number.isFinite(first) ? new Date(first) : null;
}

/**
 * The sessions an account can have before a share counts against it: below this, work stays on the
 * account whose quota expires first, as it always has.
 */
const ACCOUNT_SHARE_FLOOR = 3;

/** How soon a spent or paused account has to be back to keep its place in the split: within a 5-hour
 *  window. One out for longer, on a weekly limit, leaves its work to the others. */
const ACCOUNT_SHARE_HORIZON_MS = 5 * 60 * 60_000;

/**
 * How many active sessions each of a runner's accounts takes before it stops taking more: an even split
 * of the sessions over the accounts that can run within {@link ACCOUNT_SHARE_HORIZON_MS}, and never
 * below {@link ACCOUNT_SHARE_FLOOR}. `adding` is the session being placed when it is not among those
 * counted, as a new one is not and one moving between accounts is. Null when nothing was counted: an
 * older server, or a question that does not need the answer, and no account is held back.
 *
 * Moving a session is not free: the account it moves to has never cached its conversation, so its next
 * call writes all of it again. Measured on 319 moves from 2026-10-06 to 2026-10-26: a median of 509k
 * tokens in that one call, against 1.6k for an ordinary one. And the moves came in herds: every session
 * started on the account expiring first, and when that ran out all of them moved to the same next one, up
 * to 22% of whose window went on those writes alone. That account then ran out a median of 84 minutes later,
 * though it had used 15% when they arrived, and they all moved again. On 2026-10-09 this came to 14.6% of
 * everything spent. Held to an even split, each account lasts most of its window, and few sessions ever
 * have to move.
 */
function accountShare(
  ranked: ReadonlyArray<{ spentUntil: number | null; activeSessions?: number }>,
  now: Date,
  adding: number,
): number | null {
  if (ranked.every((c) => c.activeSessions === undefined)) return null;
  const total = ranked.reduce((sum, c) => sum + (c.activeSessions ?? 0), adding);
  const horizon = now.getTime() + ACCOUNT_SHARE_HORIZON_MS;
  const sharing = ranked.filter((c) => c.spentUntil === null || c.spentUntil <= horizon).length;
  return Math.max(ACCOUNT_SHARE_FLOOR, Math.ceil(total / Math.max(sharing, 1)));
}

const withinShare = (candidate: { activeSessions?: number }, share: number | null) =>
  share === null || (candidate.activeSessions ?? 0) < share;

/** Ties go to Default, then to the lower id, so no answer depends on the order of the report. */
const byAccountId = (a: { id: string }, b: { id: string }) =>
  Number(b.id === CODEX_DEFAULT_ACCOUNT) - Number(a.id === CODEX_DEFAULT_ACCOUNT) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The accounts that are candidates at all — the CLI does not say they are signed out — in the order
 * {@link accountToStartOn} takes them: none nearly spent before one that is, then soonest-expiring
 * quota first, then the most room by the tightest window, unread after read. `spentUntil` is set for
 * one with a spent window (100% and not past its reset, or with no reset to go by): the latest of
 * those resets, Infinity when one named none.
 */
function rankAccounts(
  engine: AccountEngine,
  accounts: readonly RunnerEngineAccount[],
  usage: PlanUsage | null | undefined,
  now: Date,
  model?: string | null,
): Array<{ id: string; spentUntil: number | null; nearLimit: boolean; activeSessions?: number }> {
  const reported = usage ? snapshotFor(usage, engine) : undefined;
  return accounts
    .filter((account) => account.auth !== 'no')
    .map((account) => {
      const rawSnapshot = reported ? codexAccountSnapshot(reported, account.id) : undefined;
      const snapshot =
        rawSnapshot && engine === AgentProvider.ANTIGRAVITY && model?.trim() && rawSnapshot.buckets
          ? { ...rawSnapshot, buckets: antigravitySpentBuckets(rawSnapshot.buckets, model) }
          : rawSnapshot;
      const windows = snapshot ? windowsOf(snapshot) : [];
      const spent = windows.filter(
        (w) => w.utilization >= EXHAUSTED_UTILIZATION && !(Date.parse(w.resetsAt ?? '') <= now.getTime()),
      );
      const resets = spent.map((w) => Date.parse(w.resetsAt ?? ''));
      const pause = Date.parse(account.pausedUntil ?? '');
      const spentUntil = spent.length === 0 ? null : resets.some(Number.isNaN) ? Number.POSITIVE_INFINITY : Math.max(...resets);
      // Room is weighed on every window, a Cursor CLI reading among them (windowsWithLength).
      const weighed = snapshot ? windowsWithLength(snapshot).map(({ window }) => window.utilization) : [];
      return {
        id: account.id,
        nearLimit: quotaNearLimit(snapshot, now),
        expiresAt: quotaExpiresAt(snapshot, now),
        tightest: weighed.length > 0 ? Math.max(...weighed) : Number.POSITIVE_INFINITY,
        spentUntil: pause > now.getTime() ? Math.max(pause, spentUntil ?? 0) : spentUntil,
        activeSessions: account.activeSessions,
      };
    })
    // Two accounts expiring at Infinity, or unread, subtract to NaN, which falls through to the next
    // key like any other tie.
    .sort(
      (a, b) =>
        Number(a.nearLimit) - Number(b.nearLimit) ||
        a.expiresAt - b.expiresAt ||
        a.tightest - b.tightest ||
        byAccountId(a, b),
    );
}
