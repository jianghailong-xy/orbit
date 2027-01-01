import type { BillingCurrency, Prisma } from '@prisma/client';

import {
  beforeBalance, FREE_MILLICORE_MS, freePeriodFrom, isFollowed, MILLICORE_MS_PER_CORE_HOUR, type Period, PERIOD_SELECT, periodAfter,
} from './billing';
import { billingEnabled } from './billing-switch';
import { type BilledUsage, billedUsage } from './billing-usage';

/**
 * An account's balance (docs/account-balance-design.md §4, §6.1): the charges for its extra usage, and what it has available.
 * Amounts are whole millionths of the account's currency, and nothing here adds two currencies up.
 *
 * Whoever writes here holds the `account` row (rank 12, common/lock-order.ts), so two charges of a period cannot both start
 * from the same entries. No charge is written while billing is off.
 */

type Tx = Prisma.TransactionClient;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How long after a UTC day ends it is charged, so that what stopped at its end has said so. */
const DAY_CHARGED_AFTER_MS = HOUR_MS;

/** How long after a period ends its last charge is written: an end recorded later than that corrects nothing. */
export const PERIOD_CLOSES_AFTER_MS = 72 * HOUR_MS;

/** What charging reads of a period: PERIOD_SELECT's columns. */
type Charged = Period & { billingAccountId: string };
const CHARGED_SELECT = { ...PERIOD_SELECT, billingAccountId: true } as const satisfies Prisma.BillingPeriodSelect;

const openPeriods = (tx: Tx, accountId: string): Promise<Charged[]> =>
  tx.billingPeriod.findMany({ where: { closedAt: null, billingAccount: { accountId } }, orderBy: { startsAt: 'asc' }, select: CHARGED_SELECT });

/**
 * The moments a period charged through `last` (null: never) is still to be charged through to be up to `through`, oldest
 * first: the end of every UTC day in between, the period's own end, and `through` itself.
 */
export function chargeMoments(period: Pick<Period, 'startsAt' | 'endsAt'>, last: Date | null, through: Date): Date[] {
  const from = (last ?? period.startsAt).getTime();
  const stop = Math.min(through.getTime(), period.endsAt.getTime());
  const moments: number[] = [];
  for (let day = (Math.floor(from / DAY_MS) + 1) * DAY_MS; day < stop; day += DAY_MS) moments.push(day);
  moments.push(stop);
  if (through.getTime() > stop) moments.push(through.getTime());
  return moments.filter((moment) => moment > from).map((moment) => new Date(moment));
}

/** The core-hours Free's month still includes at `openedAt`, when a period of it opens: what was used before it takes from them. */
async function freeLeftAt(tx: Tx, accountId: string, billingAccountId: string, openedAt: Date): Promise<bigint> {
  const periods = await tx.billingPeriod.findMany({
    where: { billingAccountId, startsAt: { lte: openedAt } }, orderBy: { startsAt: 'desc' }, take: 2, select: PERIOD_SELECT,
  });
  const before = beforeBalance({ periods }, openedAt);
  return before ? FREE_MILLICORE_MS - (await billedUsage(tx, accountId, before, openedAt)).included : FREE_MILLICORE_MS;
}

/** Whether the account's balance was ever above zero, in the currency it has now. */
async function hadBalance(tx: Tx, billingAccountId: string, currency: BillingCurrency): Promise<boolean> {
  const [{ had }] = await tx.$queryRaw<[{ had: boolean }]>`
    SELECT EXISTS (SELECT 1 FROM (
      SELECT sum("amount_micros") OVER (ORDER BY "id") AS "balance" FROM "billing_entry"
       WHERE "billing_account_id" = ${billingAccountId}::uuid AND "currency" = ${currency}::"billing_currency"
    ) e WHERE e."balance" > 0) AS "had"`;
  return had;
}

/**
 * Opens Free's period at `at` for a person in no period whose balance was ever above zero, so that what they use from then on
 * beyond the included core-hours is charged. Nothing before `at` is in it. The months after it follow by themselves.
 */
export async function openFreePeriod(tx: Tx, accountId: string, at: Date): Promise<void> {
  const billing = await tx.billingAccount.findFirst({
    where: { accountId, account: { kind: 'PERSONAL' }, periods: { none: { endsAt: { gt: at } } } }, select: { id: true, currency: true },
  });
  if (!billing || !(await hadBalance(tx, billing.id, billing.currency))) return;
  const included = await freeLeftAt(tx, accountId, billing.id, at);
  await tx.billingPeriod.create({ data: { billingAccountId: billing.id, ...freePeriodFrom(billing.currency, at, included) } });
}

/**
 * Charges `period` through every moment up to `through` that it was not charged through yet. Each charge is what the extra
 * usage costs through that moment less all that was charged before it, so whatever was missed or corrected since is in it,
 * and it gives money back where the cost went down. So it does where a run from before Free's period opened is corrected, which
 * leaves more of the month's included core-hours to it.
 */
async function charge(tx: Tx, accountId: string, period: Charged, through: Date): Promise<void> {
  const { id: periodId, billingAccountId, currency } = period;
  if (period.plan === 'FREE') {
    const includedMillicoreMs = await freeLeftAt(tx, accountId, billingAccountId, period.startsAt);
    if (includedMillicoreMs !== period.includedMillicoreMs) {
      await tx.billingPeriod.update({ where: { id: periodId }, data: { includedMillicoreMs } });
      period = { ...period, includedMillicoreMs };
    }
  }
  const before = await tx.billingEntry.aggregate({ where: { billingAccountId, periodId }, _sum: { amountMicros: true }, _max: { through: true } });
  let charged = -(before._sum.amountMicros ?? 0n);
  for (const moment of chargeMoments(period, before._max.through, through)) {
    const { extraCostMicros } = await billedUsage(tx, accountId, period, moment);
    await tx.billingEntry.create({ data: { billingAccountId, kind: 'CHARGE', amountMicros: charged - extraCostMicros, currency, periodId, through: moment } });
    charged = extraCostMicros;
  }
}

/** Charges every open period of an account through `at`: before its plan changes, and before the account is closed. */
export async function chargeNow(tx: Tx, accountId: string, at: Date): Promise<void> {
  for (const period of await openPeriods(tx, accountId)) await charge(tx, accountId, period, at < period.endsAt ? at : period.endsAt);
}

/**
 * What the hourly job owes one period as of `now`: the days that ended an hour ago or more; its end, once it has ended; and
 * 72 hours after that the last charge, which closes it. A period whose renewal is still to be written is not closed.
 */
export async function chargeDuePeriod(tx: Tx, accountId: string, periodId: string, now: Date): Promise<void> {
  const period = (await openPeriods(tx, accountId)).find(({ id }) => id === periodId);
  if (!period) return;
  const closes = new Date(period.endsAt.getTime() + PERIOD_CLOSES_AFTER_MS);
  if (now >= closes && !period.renews) {
    await charge(tx, accountId, period, closes);
    await tx.billingPeriod.update({ where: { id: periodId }, data: { closedAt: now } });
  } else {
    const dayEnd = new Date(Math.floor((now.getTime() - DAY_CHARGED_AFTER_MS) / DAY_MS) * DAY_MS);
    await charge(tx, accountId, period, now >= period.endsAt ? period.endsAt : dayEnd);
  }
}

/** Writes the periods that follow `latest` until one is not over at `at`, and answers the last of them. */
export async function renewPeriods(tx: Tx, billingAccountId: string, latest: Period | undefined, at: Date): Promise<Period | undefined> {
  let period = latest;
  while (period && isFollowed(period) && period.endsAt <= at) {
    const next = periodAfter(period);
    if (period.renews) await tx.billingPeriod.update({ where: { id: period.id }, data: { renews: false } });
    period = await tx.billingPeriod.create({ data: { billingAccountId, ...next }, select: PERIOD_SELECT });
  }
  return period;
}

/**
 * The account is being closed at `at`: its usage is charged up to then and its plan ends. What stops a little later is not
 * charged, and a run that turns out to have ended earlier is corrected when the period closes, before the account is erased.
 */
export async function endBilling(tx: Tx, accountId: string, at: Date): Promise<void> {
  if (!billingEnabled()) return;
  const latest = await tx.billingPeriod.findFirst({
    where: { billingAccount: { accountId } }, orderBy: { startsAt: 'desc' }, select: CHARGED_SELECT,
  });
  if (!latest) return;
  await renewPeriods(tx, latest.billingAccountId, latest, at);
  await chargeNow(tx, accountId, at);
  await tx.billingPeriod.updateMany({
    where: { billingAccountId: latest.billingAccountId, endsAt: { gt: at } }, data: { endsAt: at, renews: false, nextSeats: null },
  });
}

/**
 * The account is about to be erased, its runs first: every period still open gets its last charge and is closed, and its
 * entries stay without the people who acted and what they wrote, which may name somebody. Answers the entries cleared. The
 * delete of the account then clears its id from `billing_account` (2500).
 */
export async function eraseBilling(tx: Tx, accountId: string, at: Date): Promise<number> {
  if (billingEnabled()) {
    for (const open of await openPeriods(tx, accountId)) {
      const period = open.endsAt > at ? { ...open, endsAt: at } : open;
      await charge(tx, accountId, period, at);
      await tx.billingPeriod.update({ where: { id: period.id }, data: { endsAt: period.endsAt, renews: false, nextSeats: null, closedAt: at } });
    }
  }
  const { count } = await tx.billingEntry.updateMany({
    where: { billingAccount: { accountId }, OR: [{ actorId: { not: null } }, { reason: { not: null } }] }, data: { actorId: null, reason: null },
  });
  return count;
}

/** What an account has, as of a moment. Every amount is in `currency`. */
export interface AvailableBalance {
  /** Null for an account with no billing records, which has nothing. */
  currency: BillingCurrency | null;
  /** The sum of its entries. */
  balanceMicros: bigint;
  /** The balance less the extra usage not charged yet, of every period not closed. Below zero when more was used than paid for. */
  availableMicros: bigint;
  /** What it has used of its period: a paid one, or Free's once it has had a balance. Null without one. */
  usage: BilledUsage | null;
  /**
   * The most extra usage that period may come to: what it has already, and what can still be paid for with what is
   * available, within the cap where one is set. Nothing without a period, so none on Free before there was a balance.
   */
  extraMillicoreMs: bigint;
  /** What stops extra usage there: its cap, or what is available. Null where there is none to stop: without a period, with
   *  a cap of 0, and before any amount was granted. */
  extraStopsAt: 'CAP' | 'BALANCE' | null;
}

/**
 * What an account has available as of `at`, and how much extra usage that allows (docs/account-balance-design.md §6.1).
 * This is the one place it is worked out: limits and pages read it, and never the sum of the entries alone. It takes no lock.
 */
export async function availableBalance(
  db: Pick<Tx, 'billingAccount' | 'billingEntry' | 'managedSandboxRun' | 'managedServiceRun'>, accountId: string, at: Date = new Date(),
): Promise<AvailableBalance> {
  const billing = await db.billingAccount.findUnique({
    where: { accountId },
    select: { id: true, currency: true, spendCapMicros: true, periods: { where: { closedAt: null }, orderBy: { startsAt: 'asc' }, select: PERIOD_SELECT } },
  });
  if (!billing) return { currency: null, balanceMicros: 0n, availableMicros: 0n, usage: null, extraMillicoreMs: 0n, extraStopsAt: null };
  const { id: billingAccountId, currency, spendCapMicros } = billing;

  // In one statement, after the periods: a charge written meanwhile is then in the balance and off what is not charged, or in neither.
  const entries = await db.billingEntry.groupBy({ by: ['periodId'], where: { billingAccountId, currency }, _sum: { amountMicros: true } });
  const sums = new Map(entries.map(({ periodId, _sum }) => [periodId, _sum.amountMicros ?? 0n]));
  const balanceMicros = [...sums.values()].reduce((sum, each) => sum + each, 0n);

  // With the periods the job has yet to write (billing.ts#periodAt), which have no id and no charge.
  const periods: Array<Omit<Period, 'id'> & { id?: string }> = [...billing.periods];
  for (let last = periods.at(-1); last && isFollowed(last) && last.endsAt <= at; last = periods.at(-1)) periods.push(periodAfter(last));

  let availableMicros = balanceMicros;
  let current: { period: Omit<Period, 'id'>; usage: BilledUsage } | null = null;
  for (const period of periods) {
    // A plan in another currency before this one: its charges are in that currency's entries.
    if (period.currency !== currency) continue;
    const usage = await billedUsage(db, accountId, period, at);
    availableMicros -= usage.extraCostMicros + (period.id ? sums.get(period.id) ?? 0n : 0n);
    if (period.endsAt > at) current = { period, usage };
  }
  if (!current) return { currency, balanceMicros, availableMicros, usage: null, extraMillicoreMs: 0n, extraStopsAt: null };

  const { period, usage } = current;
  const underCap = spendCapMicros === null ? availableMicros : spendCapMicros - usage.extraCostMicros;
  const payable = underCap < availableMicros ? underCap : availableMicros;
  const more = payable > 0n ? (payable * BigInt(MILLICORE_MS_PER_CORE_HOUR)) / period.coreHourPriceMicros : 0n;
  const extraStopsAt = spendCapMicros === 0n || !sums.has(null) ? null : underCap < availableMicros ? 'CAP' : 'BALANCE';
  return { currency, balanceMicros, availableMicros, usage, extraMillicoreMs: usage.extra + more, extraStopsAt };
}

/** availableBalance's `extraMillicoreMs`, for what shows an account's allowances. Undefined while billing is off. */
export const extraAllowed = async (db: Parameters<typeof availableBalance>[0], accountId: string): Promise<bigint | undefined> =>
  (billingEnabled() ? (await availableBalance(db, accountId)).extraMillicoreMs : undefined);
