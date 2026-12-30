import {
  CODEX_DEFAULT_ACCOUNT_SLOT,
  CODEX_RATE_LIMIT_RESET_ENUMS,
  CODEX_RATE_LIMIT_RESET_TIMING,
  CODEX_RATE_LIMIT_RESET_WIRE,
  codexRateLimitResetOf,
  codexRateLimitResetViolations,
  codexResetCreditDetails,
  codexResetOperationViewViolations,
  codexResetRefusal,
  codexResetSnapshotFresh,
  isCodexAccountFingerprint,
  isCodexAccountSlot,
  isCodexResetUuid,
  type CodexRateLimitResetOperations,
  type CodexRateLimitResetOperationView,
  type CodexRateLimitResetRefusalCode,
  type CodexRateLimitResetResultCode,
  type CodexResetCreditDetails,
  type PlanUsage,
  type PlanUsageRateLimitReset,
  type RunnerEngineHealth,
} from '@orbit/shared';
import { ApiError } from '../api';
import { type PlainMessageKey } from '@orbit/shared';
import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The web half of Codex earned rate-limit reset (docs/codex-rate-limit-reset-contract.md §6.1, §7.3).
 *
 * Everything here is a pure reading of what the API already said: which entry the Plan usage popover
 * offers, how a confirmation is remembered across a reload, and what each operation state means to
 * the person who pressed. The browser only ever holds the clientRequestId of its own confirmation;
 * the provider idempotency key never reaches it.
 */

export const CODEX_RESET_CLIENT_TIMING = {
  /** §6.1: a page polls every 2–3 seconds while an operation is active. */
  pollMs: 2_500,
  /** A create with no answer by then is abandoned and sent again under the same clientRequestId. */
  postTimeoutMs: 15_000,
  /** Automatic re-sends of an unanswered create before the card hands Retry to the user. */
  retryDelaysMs: [2_000, 5_000] as number[],
  /** How often the "Updated N min ago" line is re-read while the card can be seen. */
  clockTickMs: 30_000,
  /** A settled result stays on the card across reloads until dismissed, but not indefinitely. */
  settledIntentTtlMs: 24 * 60 * 60_000,
};

/** The runner fields reset admission reads, as GET /runners carries them. */
export interface CodexResetRunner {
  id: string;
  name?: string;
  displayName?: string | null;
  online?: boolean;
  capabilities?: readonly string[] | null;
  heartbeatLeaseOwner?: string | null;
  heartbeatDraining?: boolean | null;
  planUsage?: PlanUsage | null;
  engines?: readonly Pick<RunnerEngineHealth, 'engine' | 'accounts'>[] | null;
}

export type CodexResetAvailability =
  | { kind: 'ready' }
  | { kind: 'in-flight' }
  | { kind: 'blocked'; code: CodexRateLimitResetRefusalCode; reason: string };

export interface CodexResetCard {
  block: PlanUsageRateLimitReset;
  accountFingerprint: string;
  details: CodexResetCreditDetails;
  availability: CodexResetAvailability;
}

/** What each refusal tells the reader, by catalog key. Codes the card never draws a button for still need words:
 *  the create route can answer with any of them. */
export const CODEX_RESET_REFUSAL_REASON: Readonly<Record<CodexRateLimitResetRefusalCode, PlainMessageKey>> = {
  REQUEST_ID_REUSED: 'sessions.composerResetUnmatched',
  ACCOUNT_OVERRIDE:
    'projects.codexResetNotOwnSignIn',
  OPERATION_IN_FLIGHT: 'sessions.composerResetInProgress',
  RUNNER_OFFLINE: 'sessions.composerResetRunnerOffline',
  CAPABILITY_MISSING: 'sessions.composerResetUpdateRunner',
  NO_ACTIVE_LEASE: 'sessions.composerResetNotCheckedIn',
  RUNNER_DRAINING: 'sessions.composerResetRestarting',
  SNAPSHOT_MISSING: 'sessions.composerResetNotReported',
  UNSUPPORTED_AUTH: 'sessions.composerResetNeedsSignIn',
  PROVIDER_UNSUPPORTED: 'sessions.composerResetCliUnsupported',
  ACCOUNT_UNIDENTIFIED: 'sessions.composerResetWhichAccount',
  ACCOUNT_MISMATCH: 'projects.codexResetAccountMismatch',
  SNAPSHOT_STALE: 'sessions.composerResetStale',
  CREDITS_UNAVAILABLE: 'sessions.composerResetNotReporting',
  NO_CREDIT_AVAILABLE: 'sessions.composerResetNone',
};

/** SNAPSHOT_STALE for a block still inside the freshness window, which only `readRequiredAfter` refuses:
 *  it was read before a reset that may have used a credit settled, and no read since has confirmed the
 *  count. "Out of date" beside "Updated 2 min ago" would explain nothing. */
export const CODEX_RESET_UNREFRESHED_SPEND_REASON =
  'projects.codexResetUnrefreshedSpend';

/** §6.1's "hide" answers: nothing about reset credits is worth drawing for these. */
export const CODEX_RESET_HIDDEN_REFUSALS: ReadonlySet<CodexRateLimitResetRefusalCode> = new Set([
  'ACCOUNT_OVERRIDE',
  'SNAPSHOT_MISSING',
  'UNSUPPORTED_AUTH',
  'PROVIDER_UNSUPPORTED',
  'ACCOUNT_UNIDENTIFIED',
]);

/**
 * The create route's `readRequiredAfter` for this account, read off its operation list
 * (CodexRateLimitResetRepository.unrefreshedSpendSettledAt): when the latest operation settled, if it is
 * this account's and may have used a credit no refresh confirmed — consumeState UNRESOLVED, or CONFIRMED
 * with refreshState FAILED. The latest is enough: one account's operations run one at a time, each was
 * admitted only on a read later than every such settlement before it, and the stored block never moves
 * back (contract §8). The page asks for one account's list (runbook §8 R3); a latest of another account
 * says nothing about this one.
 */
function unrefreshedSpendSettledAt(
  operations: CodexRateLimitResetOperations | null | undefined,
  accountFingerprint: string,
): string | null {
  const latest = operations?.latest;
  if (!latest || latest.accountFingerprint !== accountFingerprint) return null;
  const unrefreshed =
    latest.consumeState === 'UNRESOLVED' || (latest.consumeState === 'CONFIRMED' && latest.refreshState === 'FAILED');
  return unrefreshed ? latest.completedAt : null;
}

/**
 * The reset card for one account of a runner, or null when there is nothing to show: no block (an older runner),
 * a block that fails the contract, or a support answer the contract hides. The button's state is
 * `codexResetRefusal` over the same inputs the create route reads — the account override is the
 * create route's to judge, since only it knows the workspace's derived provider and env — with the
 * runner's operation list standing in for the rows it reads about earlier resets.
 */
export function codexResetCard(
  runner: CodexResetRunner,
  now: Date,
  activeOperation: boolean,
  operations?: CodexRateLimitResetOperations | null,
  accountSlot: string = CODEX_DEFAULT_ACCOUNT_SLOT,
  t: TranslateFn = englishT,
): CodexResetCard | null {
  const block = codexRateLimitResetOf(runner.planUsage, accountSlot);
  if (!block || codexRateLimitResetViolations(block).length > 0) return null;
  if (block.support !== 'SUPPORTED' && block.support !== 'CREDITS_UNAVAILABLE') return null;
  const accountFingerprint = block.accountFingerprint;
  if (!isCodexAccountFingerprint(accountFingerprint)) return null;
  const refusal = codexResetRefusal({
    now,
    accountOverride: false,
    activeOperation,
    runnerOnline: runner.online === true,
    runnerCapabilities: runner.capabilities,
    heartbeatLeaseOwner: runner.heartbeatLeaseOwner,
    runnerDraining: runner.heartbeatDraining === true,
    accountSlot,
    rateLimitReset: block,
    expectedAccountFingerprint: accountFingerprint,
    readRequiredAfter: unrefreshedSpendSettledAt(operations, accountFingerprint),
  });
  return {
    block,
    accountFingerprint,
    details: codexResetCreditDetails(block),
    availability:
      refusal === null
        ? { kind: 'ready' }
        : refusal === 'OPERATION_IN_FLIGHT'
          ? { kind: 'in-flight' }
          : {
              kind: 'blocked',
              code: refusal,
              reason:
                refusal === 'SNAPSHOT_STALE' && codexResetSnapshotFresh(block, now)
                  ? t(CODEX_RESET_UNREFRESHED_SPEND_REASON)
                  : t(CODEX_RESET_REFUSAL_REASON[refusal]),
            },
  };
}

/** The count, from `availableCount` alone: the credit list is detail and may be null or capped. */
export function codexResetCountLabel(details: CodexResetCreditDetails, t: TranslateFn = englishT): string {
  return details.availableCount === null ? t('sessions.composerResetCountUnknown') : t('sessions.composerResetAvailable', { count: String(details.availableCount) });
}

export interface CodexResetExpiry {
  label: string;
  /** The instant the label names, for a full-precision tooltip. */
  at: string | null;
}

/**
 * What the listed credits say about expiry — and no more. With no list, a capped list, or a list
 * holding fewer available credits than the count, an unlisted credit may expire sooner or never, so
 * the label says the list is partial instead of stating a date for every credit.
 */
export function codexResetExpiry(
  block: PlanUsageRateLimitReset,
  formatDate: (iso: string) => string,
  t: TranslateFn = englishT,
): CodexResetExpiry | null {
  const summary = block.rateLimitResetCredits;
  if (!summary || summary.availableCount === 0) return null;
  if (summary.credits === null) return { label: t('sessions.composerResetExpiryUnknown'), at: null };
  const { details, nextExpiresAt } = codexResetCreditDetails(block);
  const listed = summary.credits.filter((credit) => credit.status === 'available');
  const partial = details === 'TRUNCATED' || listed.length < summary.availableCount;
  if (nextExpiresAt) {
    const date = formatDate(nextExpiresAt);
    if (partial) return { label: t('sessions.composerResetExpiresEarliest', { date }), at: nextExpiresAt };
    return { label: summary.availableCount > 1 ? t('sessions.composerResetExpiresNext', { date }) : t('sessions.composerResetExpires', { date }), at: nextExpiresAt };
  }
  if (listed.length === 0) return { label: t('sessions.composerResetExpiryUnknown'), at: null };
  return { label: partial ? t('projects.codexResetListedNeverExpire') : t('projects.codexResetNeverExpires'), at: null };
}

export interface CodexResetFreshness {
  label: string;
  stale: boolean;
}

/** How old the block is, by the read's own start time — the same fetchedAt admission judges. */
export function codexResetFreshness(block: PlanUsageRateLimitReset, now: Date, t: TranslateFn = englishT): CodexResetFreshness {
  const at = Date.parse(block.fetchedAt);
  const stale = !codexResetSnapshotFresh(block, now);
  if (at > now.getTime() + CODEX_RATE_LIMIT_RESET_TIMING.snapshotFutureSkewMs) {
    return { label: t('sessions.composerResetUpdatedAhead'), stale };
  }
  const minutes = Math.max(0, Math.floor((now.getTime() - at) / 60_000));
  const ago = minutes < 1 ? t('settings.deepseekAgoJustNow') : minutes < 60 ? t('settings.deepseekAgoMin', { count: String(minutes) }) : t('settings.deepseekAgoHour', { count: String(Math.floor(minutes / 60)) });
  return { label: stale ? t('projects.codexResetUpdatedStale', { ago }) : t('settings.deepseekUpdatedAgo', { ago }), stale };
}

export type CodexResetTone = 'progress' | 'success' | 'info' | 'warning' | 'error';

/** Whether a credit was spent, as far as the operation's checkpoints can say. */
export type CodexResetCreditSpent = 'no' | 'not-yet' | 'maybe' | 'yes';

export interface CodexResetStatusCopy {
  tone: CodexResetTone;
  title: string;
  detail: string;
  spent: CodexResetCreditSpent;
}

const RECOVERING: Partial<Record<CodexRateLimitResetResultCode, PlainMessageKey>> = {
  PROVIDER_ERROR: 'projects.codexResetProviderError',
  PROVIDER_TIMEOUT: 'projects.codexResetProviderTimeout',
  APP_SERVER_UNAVAILABLE: 'projects.codexResetServerUnavailable',
  READ_FAILED: 'projects.codexResetReadFailed',
  ACCOUNT_UNIDENTIFIED: 'projects.codexResetUnidentified',
  RUNNER_DRAINING: 'projects.codexResetDraining',
};

const ACCOUNT_FAILURES = new Set(['ACCOUNT_CHANGED', 'ACCOUNT_MISMATCH']);

/**
 * What an operation means to the person who confirmed it (§7.3). The one line that must never be
 * blurred: once the consume is CONFIRMED with `reset` or `alreadyRedeemed`, a credit was used —
 * whatever became of the refresh after it.
 */
export function codexResetStatusCopy(
  op: CodexRateLimitResetOperationView,
  context: { runnerOnline: boolean; accountChanged: boolean },
  t: TranslateFn = englishT,
): CodexResetStatusCopy {
  const recoveringKey = op.lastErrorCode ? RECOVERING[op.lastErrorCode] : undefined;
  const recovering = recoveringKey && t(recoveringKey);
  const already = op.consumeOutcome === 'alreadyRedeemed';
  const used = already
    ? t('projects.codexResetUsedAlready')
    : t('projects.codexResetUsedNow');
  switch (op.status) {
    case 'PENDING':
      return {
        tone: 'progress',
        spent: 'not-yet',
        title: t('projects.codexResetStarting'),
        detail: context.accountChanged
          ? t('projects.codexResetWillStop')
          : context.runnerOnline
            ? t('projects.codexResetWaitingPickup')
            : t('projects.codexResetWaitingOnline'),
      };
    case 'CONSUMING':
      return {
        tone: 'progress',
        spent: 'not-yet',
        title: t('sessions.composerResetUsing'),
        detail: context.accountChanged
          ? t('projects.codexResetAccountChangedWaiting')
          : !context.runnerOnline
            ? t('projects.codexResetOfflineRedeeming')
            : recovering
              ? t('projects.codexResetRecoveringRetry', { recovering })
              : t('projects.codexResetRedeeming'),
      };
    case 'REFRESHING':
      return {
        tone: 'progress',
        spent: 'yes',
        title: already ? t('projects.codexResetAlreadyRefreshing') : t('sessions.composerResetRefreshingAfter'),
        detail: context.accountChanged
          ? t('projects.codexResetUsedAccountChanged', { used })
          : !context.runnerOnline
            ? t('projects.codexResetUsedOffline', { used })
            : recovering
              ? t('projects.codexResetUsedRecovering', { used, recovering })
              : t('projects.codexResetUsedWaiting', { used }),
      };
    case 'SUCCEEDED':
      return {
        tone: 'success',
        spent: 'yes',
        title: t('projects.codexResetSucceeded'),
        detail: already
          ? t('projects.codexResetSucceededAlready')
          : t('projects.codexResetSucceededUsed'),
      };
    case 'REFRESH_FAILED':
      return {
        tone: 'warning',
        spent: 'yes',
        title: t('projects.codexResetNotRefreshedTitle'),
        detail: t(op.failureCode && ACCOUNT_FAILURES.has(op.failureCode) ? 'projects.codexResetUsageNotRefreshedAccount' : 'projects.codexResetUsageNotRefreshed', { used }),
      };
    case 'NOTHING_TO_RESET':
      return {
        tone: 'info',
        spent: 'no',
        title: t('sessions.composerResetNothing'),
        detail: t('projects.codexResetNothingDetail'),
      };
    case 'NO_CREDIT':
      return {
        tone: 'info',
        spent: 'no',
        title: t('projects.codexResetNoCreditTitle'),
        detail: t('projects.codexResetNoCreditDetail'),
      };
    case 'NOT_ATTEMPTED':
      if (op.failureCode && ACCOUNT_FAILURES.has(op.failureCode)) {
        return {
          tone: 'warning',
          spent: 'no',
          title: t('projects.codexResetAccountChangedTitle'),
          detail: t('projects.codexResetAccountChangedDetail'),
        };
      }
      if (op.failureCode === 'CONSUME_EXPIRED') {
        return {
          tone: 'warning',
          spent: 'no',
          title: t('projects.codexResetExpiredTitle'),
          detail: t('projects.codexResetExpiredDetail'),
        };
      }
      return {
        tone: 'warning',
        spent: 'no',
        title: t('projects.codexResetUnavailableTitle'),
        detail:
          op.failureCode === 'UNSUPPORTED_AUTH'
            ? t('projects.codexResetUnavailableAuth')
            : t('projects.codexResetUnavailableCodex'),
      };
    case 'UNRESOLVED':
      return {
        tone: 'error',
        spent: 'maybe',
        title: t('projects.codexResetUnknownTitle'),
        detail: t(op.failureCode && ACCOUNT_FAILURES.has(op.failureCode) ? 'projects.codexResetUnknownAccount' : 'projects.codexResetUnknownSilent'),
      };
  }
}

export function codexResetOperationActive(op: Pick<CodexRateLimitResetOperationView, 'status'>): boolean {
  return CODEX_RATE_LIMIT_RESET_ENUMS.activeOperationStatus.includes(op.status);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const VIEW_FIELDS = Object.keys(CODEX_RATE_LIMIT_RESET_WIRE.CodexRateLimitResetOperationView);

/**
 * An operation as the user API sends it, or null when it is not one. The API adds public-id twins
 * (`publicId`, `runnerPublicId`) and a newer server may add fields, so only the contract's own fields
 * are kept — and those are held to the contract, status derivation included.
 */
export function decodeCodexResetOperation(value: unknown): CodexRateLimitResetOperationView | null {
  if (!isObject(value)) return null;
  const view = Object.fromEntries(VIEW_FIELDS.filter((key) => key in value).map((key) => [key, value[key]]));
  return codexResetOperationViewViolations(view).length === 0
    ? (view as unknown as CodexRateLimitResetOperationView)
    : null;
}

export function decodeCodexResetOperations(value: unknown): CodexRateLimitResetOperations | null {
  if (!isObject(value) || !('active' in value) || !('latest' in value)) return null;
  const active = value.active === null ? null : decodeCodexResetOperation(value.active);
  const latest = value.latest === null ? null : decodeCodexResetOperation(value.latest);
  if ((value.active !== null && active === null) || (value.latest !== null && latest === null)) return null;
  return { active, latest };
}

export type CodexResetCreateFailure =
  | { kind: 'refused'; code: CodexRateLimitResetRefusalCode; operationId?: string }
  | { kind: 'rejected'; status: number }
  | { kind: 'unanswered' };

/**
 * What a failed create proves. A 409 refusal and any other 4xx are the server declining before it
 * wrote anything, so this confirmation created nothing. Everything else — no response, a timeout, a
 * 5xx, 408 or 429 — may or may not have landed, and is answered only by sending the same request again.
 */
export function codexResetCreateFailure(error: unknown): CodexResetCreateFailure {
  if (!(error instanceof ApiError)) return { kind: 'unanswered' };
  const code = error.code as CodexRateLimitResetRefusalCode | undefined;
  if (error.status === 409 && code !== undefined && CODEX_RATE_LIMIT_RESET_ENUMS.refusalCode.includes(code)) {
    const operationId = error.body?.operationId;
    return typeof operationId === 'string' && operationId.length > 0
      ? { kind: 'refused', code, operationId }
      : { kind: 'refused', code };
  }
  if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
    return { kind: 'rejected', status: error.status };
  }
  return { kind: 'unanswered' };
}

/**
 * One confirmation, as this browser remembers it until its result has been seen. It carries the
 * clientRequestId minted when the user confirmed — reused by every retry, including one made after
 * a reload — and, once the API has answered, the operation it became. An entry with no
 * clientRequestId follows an operation some other confirmation started.
 */
export interface CodexResetIntent {
  v: 1;
  runnerId: string;
  accountFingerprint: string;
  /** The slot whose card it was confirmed on; absent means Default. */
  accountSlot?: string;
  confirmedAt: string;
  clientRequestId?: string;
  workspaceId?: string;
  operationId?: string;
  settledAt?: string;
}

const INTENT_KEY_PREFIX = 'orbit.codexReset:';

function intentStore(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const isInstant = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const isNonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** One confirmation is remembered per runner and account. */
const intentKey = (runnerId: string, accountFingerprint: string) =>
  `${INTENT_KEY_PREFIX}${runnerId}:${accountFingerprint}`;

function parseIntent(raw: string | null, runnerId: string): CodexResetIntent | null {
  let value: unknown = null;
  try {
    value = JSON.parse(raw ?? 'null');
  } catch {
    return null;
  }
  const intent = (isObject(value) ? value : {}) as Partial<Record<keyof CodexResetIntent, unknown>>;
  const valid =
    intent.v === 1 &&
    intent.runnerId === runnerId &&
    isCodexAccountFingerprint(intent.accountFingerprint) &&
    (intent.accountSlot === undefined || isCodexAccountSlot(intent.accountSlot)) &&
    isInstant(intent.confirmedAt) &&
    (intent.clientRequestId === undefined || isCodexResetUuid(intent.clientRequestId)) &&
    (intent.operationId === undefined || isNonEmpty(intent.operationId)) &&
    (intent.clientRequestId !== undefined || intent.operationId !== undefined) &&
    (intent.workspaceId === undefined || isNonEmpty(intent.workspaceId)) &&
    (intent.settledAt === undefined || (isInstant(intent.settledAt) && intent.operationId !== undefined));
  return valid ? (intent as CodexResetIntent) : null;
}

/**
 * Every confirmation this browser remembers for a runner, one per account. An entry that does not parse
 * is removed. One stored under the runner alone, by a page that knew only Default, moves to its
 * account's key.
 */
export function readCodexResetIntents(runnerId: string): CodexResetIntent[] {
  const store = intentStore();
  if (!store) return [];
  const legacy = INTENT_KEY_PREFIX + runnerId;
  const keys: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key === legacy || key?.startsWith(`${legacy}:`)) keys.push(key);
  }
  const intents: CodexResetIntent[] = [];
  for (const key of keys) {
    const intent = parseIntent(store.getItem(key), runnerId);
    if (intent && key === intentKey(runnerId, intent.accountFingerprint)) {
      intents.push(intent);
      continue;
    }
    removeItem(key);
    if (intent && key === legacy && store.getItem(intentKey(runnerId, intent.accountFingerprint)) === null) {
      writeCodexResetIntent(intent);
      intents.push(intent);
    }
  }
  return intents;
}

/**
 * The confirmation one account's card picks back up: the one of the account its slot is signed in to,
 * else the newest confirmed on this slot for an account no card holds any more — the slot changed
 * accounts, and the card still says what became of that reset.
 */
export function findCodexResetIntent(runner: CodexResetRunner, accountSlot: string): CodexResetIntent | null {
  const intents = readCodexResetIntents(runner.id);
  const fingerprintOf = (slot: string) => codexRateLimitResetOf(runner.planUsage, slot)?.accountFingerprint;
  const own = intents.find((intent) => intent.accountFingerprint === fingerprintOf(accountSlot));
  if (own) return own;
  const reported = runner.engines?.find((entry) => entry.engine === 'codex')?.accounts ?? [];
  const held = new Set([CODEX_DEFAULT_ACCOUNT_SLOT, ...reported.map((account) => account.id)].map(fingerprintOf));
  return (
    intents
      .filter((intent) => (intent.accountSlot ?? CODEX_DEFAULT_ACCOUNT_SLOT) === accountSlot && !held.has(intent.accountFingerprint))
      .sort((a, b) => Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt))[0] ?? null
  );
}

export function writeCodexResetIntent(intent: CodexResetIntent): void {
  try {
    intentStore()?.setItem(intentKey(intent.runnerId, intent.accountFingerprint), JSON.stringify(intent));
  } catch {
    // Private mode or a full quota: the confirmation still runs, it just can't outlive the page.
  }
}

export function clearCodexResetIntent(runnerId: string, accountFingerprint: string): void {
  removeItem(intentKey(runnerId, accountFingerprint));
}

function removeItem(key: string): void {
  try {
    intentStore()?.removeItem(key);
  } catch {
    // Nothing stored to lose.
  }
}

export type CodexResetResume = 'follow-operation' | 'send-again' | 'look-up' | 'forget';

/**
 * What a page that finds a remembered confirmation does with it. Within the consume deadline an
 * unanswered create is sent again under its own clientRequestId: the API replays it if it landed and
 * creates it exactly once if it did not. Past the deadline, a create that never landed would start a
 * reset nobody is waiting on any more, so the page only looks for the one that may have landed.
 */
export function codexResetResume(intent: CodexResetIntent, now: Date): CodexResetResume {
  const age = (instant: string) => now.getTime() - Date.parse(instant);
  if (intent.settledAt) {
    return age(intent.settledAt) > CODEX_RESET_CLIENT_TIMING.settledIntentTtlMs ? 'forget' : 'follow-operation';
  }
  if (intent.operationId) return 'follow-operation';
  if (!intent.clientRequestId) return 'forget';
  return age(intent.confirmedAt) <= CODEX_RATE_LIMIT_RESET_TIMING.consumeDeadlineMs ? 'send-again' : 'look-up';
}

/** The operation a remembered, unanswered confirmation became, if the runner's list still shows it. */
export function codexResetLookUp(
  intent: CodexResetIntent,
  operations: CodexRateLimitResetOperations,
): CodexRateLimitResetOperationView | null {
  for (const op of [operations.active, operations.latest]) {
    if (op && intent.clientRequestId && op.clientRequestId === intent.clientRequestId) return op;
  }
  return null;
}
