import { PLAN_CORE_HOURS, PRICE_LIST } from '@orbit/shared';
import type { AccountKind, AccountPlan, BillingCurrency, Prisma } from '@prisma/client';

/**
 * The periods a plan runs in (docs/account-balance-design.md §3), on the price list of @orbit/shared. Everything here is a
 * pure function of rows already read. What a team may use of its period is allowances.ts#teamTerms, what an account has used
 * of it billing-usage.ts#billedUsage; billing.service.ts writes the rows.
 */

export type PaidPlan = Exclude<AccountPlan, 'FREE'>;

/** 1000 millicores × 3,600,000 ms = 1 core-hour. */
export const MILLICORE_MS_PER_CORE_HOUR = 3_600_000_000;

export const MICROS = 1_000_000;

/** A period as limits read it. */
export const PERIOD_SELECT = {
  id: true, startsAt: true, endsAt: true, anchorDay: true, plan: true, seats: true, nextSeats: true,
  includedMillicoreMs: true, currency: true, priceMicros: true, coreHourPriceMicros: true, renews: true,
} as const satisfies Prisma.BillingPeriodSelect;

export type Period = Prisma.BillingPeriodGetPayload<{ select: typeof PERIOD_SELECT }>;

/** What counting usage reads of a period (billing-usage.ts). */
export type UsagePeriod = Pick<Period, 'startsAt' | 'endsAt' | 'includedMillicoreMs' | 'coreHourPriceMicros'>;

/** What every reader of an account's plan selects of it: its billing records with the latest period, and the one before it. */
export const BILLED = {
  billing: {
    select: { id: true, currency: true, spendCapMicros: true, periods: { orderBy: { startsAt: 'desc' }, take: 2, select: PERIOD_SELECT } },
  },
} as const satisfies Prisma.AccountSelect;

export type Billed = Prisma.AccountGetPayload<{ select: typeof BILLED }>['billing'];

const planMillicoreMs = (plan: AccountPlan, seats: number | null): bigint =>
  BigInt(PLAN_CORE_HOURS[plan]) * BigInt(seats ?? 1) * BigInt(MILLICORE_MS_PER_CORE_HOUR);

export const FREE_MILLICORE_MS = planMillicoreMs('FREE', null);

const monthOf = (at: Date): Date => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));

/** The same time of day a month on, on `anchorDay` or the month's last day where it has none: Jan 31, Feb 28, Mar 31. */
export function monthAfter(at: Date, anchorDay: number): Date {
  const next = new Date(at);
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(anchorDay, lastDay));
  return next;
}

/** A period of an administrator's plan from `startsAt`, on today's price list. */
export function periodFrom(
  terms: { plan: PaidPlan; seats: number | null; currency: BillingCurrency; anchorDay: number }, startsAt: Date,
): Omit<Period, 'id'> {
  return {
    ...terms,
    startsAt,
    endsAt: monthAfter(startsAt, terms.anchorDay),
    nextSeats: null,
    includedMillicoreMs: planMillicoreMs(terms.plan, terms.seats),
    priceMicros: PRICE_LIST[terms.currency][terms.plan],
    coreHourPriceMicros: PRICE_LIST[terms.currency].CORE_HOUR,
    renews: true,
  };
}

/**
 * A period of a person on Free who has had a balance, from `startsAt` to the end of the UTC month, on today's price list. It
 * never says that it renews: a release that knows no such period then leaves it alone once it is over. `isFollowed` says what
 * comes after it.
 */
export const freePeriodFrom = (currency: BillingCurrency, startsAt: Date, includedMillicoreMs = FREE_MILLICORE_MS): Omit<Period, 'id'> => ({
  plan: 'FREE',
  seats: null,
  nextSeats: null,
  currency,
  anchorDay: 1,
  startsAt,
  endsAt: monthAfter(monthOf(startsAt), 1),
  includedMillicoreMs,
  priceMicros: 0n,
  coreHourPriceMicros: PRICE_LIST[currency].CORE_HOUR,
  renews: false,
});

/**
 * Whether the latest period of an account is followed by another once it is over: one an administrator started, until they
 * end it, and one of Free that ran to the end of its month, which nothing cut short.
 */
export const isFollowed = ({ plan, renews, endsAt }: Pick<Period, 'plan' | 'renews' | 'endsAt'>): boolean =>
  (plan === 'FREE' ? endsAt.getTime() === monthOf(endsAt).getTime() : renews);

/** The period that follows one: the next month of Free, or of an administrator's plan with fewer seats, where they were set for it. */
export const periodAfter = (period: Omit<Period, 'id'>): Omit<Period, 'id'> => (period.plan === 'FREE'
  ? freePeriodFrom(period.currency, period.endsAt)
  : periodFrom({
    plan: period.plan, seats: period.nextSeats ?? period.seats, currency: period.currency, anchorDay: period.anchorDay,
  }, period.endsAt));

/**
 * The period of its billing records an account is in, a paid one or Free's, or null. One that is due to be followed reads as
 * the next, which the job has yet to write, so a job that is late never takes a plan or a balance away.
 */
export function periodAt(billed: Billed | undefined, at: Date): Omit<Period, 'id'> | null {
  let period: Omit<Period, 'id'> | undefined = billed?.periods[0];
  while (period && period.endsAt <= at && isFollowed(period)) period = periodAfter(period);
  return period && period.endsAt > at ? period : null;
}

/** The paid period an account is in, or null: a period of Free is no plan. */
export function currentPeriod(billed: Billed | undefined, at: Date): Omit<Period, 'id'> | null {
  const period = periodAt(billed, at);
  return period && period.plan !== 'FREE' ? period : null;
}

/** The core-hours `added` seats bring to a period with `at` in it: in proportion to what is left of it, rounded down. */
export function addedSeatMillicoreMs(period: Pick<Period, 'startsAt' | 'endsAt'>, added: number, at: Date): bigint {
  const left = BigInt(period.endsAt.getTime() - at.getTime());
  return (planMillicoreMs('TEAM', added) * left) / BigInt(period.endsAt.getTime() - period.startsAt.getTime());
}

/** The Free plan's month: the UTC calendar month, from the end of the last paid period where that was in it (§3). */
export function freePeriod(billed: Pick<NonNullable<Billed>, 'periods'> | null | undefined, at: Date): { startsAt: Date; endsAt: Date } {
  const month = monthOf(at);
  const paidUntil = billed?.periods.find(({ plan }) => plan !== 'FREE')?.endsAt;
  return { startsAt: paidUntil && paidUntil > month && paidUntil <= at ? paidUntil : month, endsAt: monthAfter(month, 1) };
}

/** Free's terms for somebody who has had no balance: no usage costs anything, however much it is. */
const unchargedFree = (span: { startsAt: Date; endsAt: Date }): UsagePeriod =>
  ({ ...span, includedMillicoreMs: FREE_MILLICORE_MS, coreHourPriceMicros: 0n });

/**
 * The part of Free's month before `openedAt`, when its period opened because the account first had a balance: its usage takes
 * from the month's included core-hours and is never charged. Null where the period opened with the month. `billed` has the
 * periods up to that one, the latest first.
 */
export function beforeBalance(billed: Pick<NonNullable<Billed>, 'periods'> | null | undefined, openedAt: Date): UsagePeriod | null {
  const { startsAt } = freePeriod(billed, openedAt);
  return startsAt < openedAt ? unchargedFree({ startsAt, endsAt: openedAt }) : null;
}

/**
 * The period an account's usage counts against as of `at`: that of its billing records, or Free's month for a person without
 * one, who has had no balance. Null for a team without one, which has nothing.
 */
export function usagePeriod(kind: AccountKind, billed: Billed | undefined, at: Date): UsagePeriod | null {
  const period = periodAt(billed, at);
  return period || kind !== 'PERSONAL' ? period : unchargedFree(freePeriod(billed, at));
}

/** 403 when an OWNER asks for what only an administrator sets while billing is on. */
export const BILLING_ADMIN_ONLY = 'BILLING_ADMIN_ONLY';

/** An account's plan as an administrator and its owner see it while billing is on. Amounts are in the account's currency. */
export interface BillingView {
  plan: AccountPlan | null;
  currency: BillingCurrency | null;
  spendCap: number | null;
  /** Null for a team without a paid period, which has nothing. */
  period: { startsAt: string; endsAt: string; includedCoreHours: number } | null;
  seats: number | null;
  /** The seats of the next period, where they are fewer. */
  nextSeats: number | null;
}

export function billingView(kind: AccountKind, billed: Billed | undefined, at: Date = new Date()): BillingView {
  const paid = currentPeriod(billed, at);
  const period = paid ?? (kind === 'PERSONAL' ? unchargedFree(freePeriod(billed, at)) : null);
  return {
    plan: paid?.plan ?? (period ? 'FREE' : null),
    currency: billed?.currency ?? null,
    spendCap: billed && billed.spendCapMicros !== null ? Number(billed.spendCapMicros) / MICROS : null,
    period: period && {
      startsAt: period.startsAt.toISOString(),
      endsAt: period.endsAt.toISOString(),
      includedCoreHours: coreHoursOf(period.includedMillicoreMs),
    },
    seats: paid?.seats ?? null,
    nextSeats: paid?.nextSeats ?? null,
  };
}

/** Core-hours to three decimals, as every page shows them. */
export const coreHoursOf = (millicoreMs: number | bigint): number =>
  Math.round((Number(millicoreMs) / MILLICORE_MS_PER_CORE_HOUR) * 1000) / 1000;
