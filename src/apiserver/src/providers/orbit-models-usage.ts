import type { Prisma } from '@prisma/client';
import type { OrbitModelPrice, OrbitModelsCurrency } from '@orbit/shared';

/**
 * Pure accounting and availability helpers for Orbit models (docs/orbit-models-design.md §4, §5.3, §5.5).
 * All money values and prices are whole millionths of the currency in BIGINT. No floating point.
 */

/** Lowest lowered `max_tokens` allowed before refusing the request with 402 billing_error (§5.3). */
export const ORBIT_MODELS_MIN_MAX_TOKENS = 4_000;

/** How long an unsettled hold stays reserved after a server crash (§5.3). */
export const ORBIT_MODELS_HOLD_TTL_MS = 15 * 60 * 1000;

/** How often a live streaming request extends `hold_expires_at` so only a dead server's hold expires (§5.3). */
export const ORBIT_MODELS_HOLD_RENEW_MS = 5 * 60 * 1000;

/** Maximum wall-clock duration a single streamed request may run before it is ended and settled (§5.3). */
export const ORBIT_MODELS_MAX_REQUEST_MS = 60 * 60 * 1000;

/** Concurrent requests allowed per account on free credit vs when paying from the balance (§5.5). */
export const ORBIT_MODELS_FREE_CONCURRENCY = 4;
export const ORBIT_MODELS_PAID_CONCURRENCY = 16;

/** What pays for a request (`orbit_model_usage.paid_from`): each is counted against its own alone. */
export const PAID_FROM_CREDIT = 'CREDIT';
export const PAID_FROM_BALANCE = 'BALANCE';

/** First key of the per-account transaction advisory lock taken before checking funds and inserting a hold. */
export const ORBIT_MODELS_ACCOUNT_LOCK_NS = 4002521;

export interface OrbitModelStoredPrice {
  cachedInput: bigint;
  input: bigint;
  output: bigint;
}

export function toStoredPrice(price: OrbitModelPrice): OrbitModelStoredPrice {
  return {
    cachedInput: BigInt(price.cachedInput),
    input: BigInt(price.input),
    output: BigInt(price.output),
  };
}

/**
 * Exact cost in whole millionths of the currency for `tokens` at `price` (millionths per 1,000,000 tokens).
 * Rounded up to the next millionth so holds never under-reserve and nonzero fractional charges stay exact.
 */
export function tokensCostMicros(
  tokens: { cachedInput: bigint; input: bigint; output: bigint },
  price: OrbitModelStoredPrice,
): bigint {
  const trillionths =
    tokens.cachedInput * price.cachedInput
    + tokens.input * price.input
    + tokens.output * price.output;
  return trillionths <= 0n ? 0n : (trillionths + 999_999n) / 1_000_000n;
}

/**
 * Largest integer output token count that fits inside `budget` millionths alongside `estimatedInputTokens` at the full
 * input price (no cache discount). Returns 0 when the input alone exceeds `budget`.
 */
export function maxOutputTokensThatFit(
  budget: bigint,
  estimatedInputTokens: bigint,
  price: OrbitModelStoredPrice,
  cap: number,
): number {
  const remaining = budget * 1_000_000n - estimatedInputTokens * price.input;
  if (remaining < 0n) return 0;
  if (price.output <= 0n) return cap;
  const fit = remaining / price.output;
  return fit >= BigInt(cap) ? cap : Number(fit);
}

/**
 * Chinese State Council statutory public holidays (2026 and 2027), YYYY-MM-DD.
 * Peak windows (01:00–04:00 and 06:00–10:00 UTC) correspond to 09:00–12:00 and 14:00–18:00 UTC+8 on the same date.
 */
const CHINESE_PUBLIC_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07',
  // 2027
  '2027-01-01', '2027-01-02', '2027-01-03',
  '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
  '2027-04-03', '2027-04-04', '2027-04-05',
  '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
  '2027-06-09',
  '2027-09-15',
  '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05', '2027-10-06', '2027-10-07',
]);

/** DeepSeek charges double during 01:00–04:00 and 06:00–10:00 UTC, Monday to Friday, excluding Chinese holidays (§4). */
export function isDeepSeekPeakHour(at: Date): boolean {
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  if (CHINESE_PUBLIC_HOLIDAYS.has(at.toISOString().slice(0, 10))) return false;
  const hour = at.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

/** Per §11.2, count a request at peak cost if it was sent or ended during peak hours. */
export function isDeepSeekPeakRequest(sentAt: Date, endedAt: Date): boolean {
  return isDeepSeekPeakHour(sentAt) || isDeepSeekPeakHour(endedAt);
}

export interface OrbitModelsFunds {
  currency: OrbitModelsCurrency;
  /** Gross credit or balance before subtracting this account's settled and held Orbit models usage, in whole millionths. */
  gross: bigint;
  /** True when paying from the prepaid balance (16 at once); false on the free credit (4 at once). */
  paying: boolean;
  /** The balance's own figures (accounts/billing-ledger.ts#availableForModels), which already count this account's use. */
  left?: { available: bigint; unheld: bigint };
  /** Optional custom 402 billing_error message when funds cannot cover the request. */
  refusalMessage?: string;
  /** Orbit's code for that refusal. */
  refusalCode?: string;
}

export type OrbitModelsFundsReader = (
  tx: Prisma.TransactionClient,
  caller: { accountId: string; userId: string; sessionId: string },
  now: Date,
) => Promise<OrbitModelsFunds>;

export interface OrbitModelsAvailability {
  currency: OrbitModelsCurrency;
  /** Funds left after subtracting settled usage AND active holds paid from the same source, clamped at 0n. */
  available: bigint;
  /** Funds left after subtracting settled usage only (may be negative after an input-estimate overrun). */
  unheld: bigint;
  /** Number of unexpired HELD requests for this account. */
  activeHolds: number;
  paying: boolean;
  refusalMessage?: string;
  refusalCode?: string;
}

/**
 * The one function that computes how much is available for Orbit models for `caller` inside the account's lock.
 * Use is subtracted only from what paid for it, so use paid from the balance never uses up the free credit.
 */
export async function availableForOrbitModels(
  tx: Prisma.TransactionClient,
  caller: { accountId: string; userId: string; sessionId: string },
  now: Date,
  funds: OrbitModelsFundsReader,
): Promise<OrbitModelsAvailability> {
  return availabilityOf(tx, caller, now, await funds(tx, caller, now));
}

/** The same for funds already read. */
export async function availabilityOf(
  tx: Prisma.TransactionClient, caller: { accountId: string }, now: Date, fund: OrbitModelsFunds,
): Promise<OrbitModelsAvailability> {
  const paidFrom = fund.paying ? PAID_FROM_BALANCE : PAID_FROM_CREDIT;
  const [activeAgg, heldAgg, settledAgg] = await Promise.all([
    tx.orbitModelUsage.aggregate({
      where: { accountId: caller.accountId, state: 'HELD', holdExpiresAt: { gt: now } },
      _count: { _all: true },
    }),
    tx.orbitModelUsage.aggregate({
      where: { accountId: caller.accountId, state: 'HELD', holdExpiresAt: { gt: now }, currency: fund.currency, paidFrom },
      _sum: { heldAmount: true },
    }),
    tx.orbitModelUsage.aggregate({
      where: { accountId: caller.accountId, state: 'SETTLED', currency: fund.currency, paidFrom },
      _sum: { chargedAmount: true },
    }),
  ]);
  const activeHolds = activeAgg._count._all;
  const held = heldAgg._sum.heldAmount ?? 0n;
  const settled = settledAgg._sum.chargedAmount ?? 0n;
  const unheld = fund.left?.unheld ?? fund.gross - settled;
  const left = fund.left?.available ?? unheld - held;
  const available = left > 0n ? left : 0n;
  return {
    currency: fund.currency,
    available,
    unheld,
    activeHolds,
    paying: fund.paying,
    ...(fund.refusalMessage ? { refusalMessage: fund.refusalMessage } : {}),
    ...(fund.refusalCode ? { refusalCode: fund.refusalCode } : {}),
  };
}
