import type { AccountKind, AccountPlan, BillingCurrency, Prisma } from '@prisma/client';

/**
 * What a plan costs and includes, and the periods it runs in (docs/account-balance-design.md §3, §3.1). Everything here is
 * a pure function of rows already read. What a team may use of its period is allowances.ts#teamTerms; billing.service.ts
 * writes the rows.
 */

export type PaidPlan = Exclude<AccountPlan, 'FREE'>;

/** The price list, in whole millionths of the currency: a month of each plan (of one seat, for TEAM) and an extra core-hour. */
export const PRICE_LIST: Record<BillingCurrency, Record<PaidPlan | 'CORE_HOUR', bigint>> = {
  USD: { PRO: 15_000_000n, TEAM: 20_000_000n, CORE_HOUR: 40_000n },
  CNY: { PRO: 99_000_000n, TEAM: 149_000_000n, CORE_HOUR: 200_000n },
};

/** The core-hours a month of each plan includes: of one seat, for TEAM. */
export const PLAN_CORE_HOURS: Record<AccountPlan, number> = { FREE: 10, PRO: 100, TEAM: 200 };

/** 1000 millicores × 3,600,000 ms = 1 core-hour. */
export const MILLICORE_MS_PER_CORE_HOUR = 3_600_000_000;

export const MICROS = 1_000_000;

/** A period as limits read it. */
export const PERIOD_SELECT = {
  id: true, startsAt: true, endsAt: true, anchorDay: true, plan: true, seats: true, nextSeats: true,
  includedMillicoreMs: true, currency: true, priceMicros: true, coreHourPriceMicros: true, renews: true,
} as const satisfies Prisma.BillingPeriodSelect;

export type Period = Prisma.BillingPeriodGetPayload<{ select: typeof PERIOD_SELECT }>;

/** What every reader of an account's plan selects of it: its billing records with the latest period. */
export const BILLED = {
  billing: {
    select: { id: true, currency: true, spendCapMicros: true, periods: { orderBy: { startsAt: 'desc' }, take: 1, select: PERIOD_SELECT } },
  },
} as const satisfies Prisma.AccountSelect;

export type Billed = Prisma.AccountGetPayload<{ select: typeof BILLED }>['billing'];

const planMillicoreMs = (plan: AccountPlan, seats: number | null): bigint =>
  BigInt(PLAN_CORE_HOURS[plan]) * BigInt(seats ?? 1) * BigInt(MILLICORE_MS_PER_CORE_HOUR);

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

/** The period that follows one an administrator started: with fewer seats, where they were set for it. */
export const periodAfter = (period: Omit<Period, 'id'>): Omit<Period, 'id'> => periodFrom({
  plan: period.plan as PaidPlan, seats: period.nextSeats ?? period.seats, currency: period.currency, anchorDay: period.anchorDay,
}, period.endsAt);

/**
 * The paid period an account is in, or null. One that is due to be renewed reads as the renewal the job has yet to write,
 * so a job that is late never takes a plan away.
 */
export function currentPeriod(billed: Billed | undefined, at: Date): Omit<Period, 'id'> | null {
  let period: Omit<Period, 'id'> | undefined = billed?.periods[0];
  while (period && period.endsAt <= at && period.renews) period = periodAfter(period);
  return period && period.endsAt > at ? period : null;
}

/** The core-hours `added` seats bring to a period with `at` in it: in proportion to what is left of it, rounded down. */
export function addedSeatMillicoreMs(period: Pick<Period, 'startsAt' | 'endsAt'>, added: number, at: Date): bigint {
  const left = BigInt(period.endsAt.getTime() - at.getTime());
  return (planMillicoreMs('TEAM', added) * left) / BigInt(period.endsAt.getTime() - period.startsAt.getTime());
}

/** The Free plan's period: the UTC calendar month, from the end of the last paid period where that was in it (§3). */
export function freePeriod(billed: Billed | undefined, at: Date): { startsAt: Date; endsAt: Date } {
  const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const paidUntil = billed?.periods[0]?.endsAt;
  return { startsAt: paidUntil && paidUntil > month && paidUntil <= at ? paidUntil : month, endsAt: monthAfter(month, 1) };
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
  const free = !paid && kind === 'PERSONAL' ? { ...freePeriod(billed, at), includedMillicoreMs: planMillicoreMs('FREE', null) } : null;
  const period = paid ?? free;
  return {
    plan: paid?.plan ?? (free ? 'FREE' : null),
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
