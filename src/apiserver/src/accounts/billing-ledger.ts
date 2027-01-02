import type { BillingCurrency, Prisma } from '@prisma/client';

import {
  beforeBalance, FREE_MILLICORE_MS, freePeriod, freePeriodFrom, isFollowed, MILLICORE_MS_PER_CORE_HOUR, type Period, PERIOD_SELECT, periodAfter,
} from './billing';
import { billingEnabled } from './billing-switch';
import { type BilledUsage, billedUsage } from './billing-usage';

/**
 * An account's balance (docs/account-balance-design.md §4, §6.1): the charges for its extra usage and for its use of Orbit
 * models (docs/orbit-models-design.md §6.2), and what it has available.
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

/** The requests an account's balance paid for. Use on the free credit is none of the balance's. */
const paidUse = (accountId: string) => ({ accountId, paidFrom: 'BALANCE' }) as const satisfies Prisma.OrbitModelUsageWhereInput;

/**
 * Charges an account's settled use of Orbit models through `through`: one entry for each UTC day that had any, and none for
 * the others. As with a period, an entry is all that was used through its moment less all that was charged before it, so a
 * missed day has its own entry, and a request settled after its day was charged is in the next. A request keeps the currency
 * it was held in, whatever the account's is by now. `last`: nothing is charged after this, so nothing may be left.
 */
export async function chargeModels(tx: Tx, accountId: string, through: Date, last = false): Promise<void> {
  const billing = await tx.billingAccount.findUnique({ where: { accountId }, select: { id: true } });
  if (!billing) return;
  const billingAccountId = billing.id;
  const entries = await tx.billingEntry.groupBy({
    by: ['currency'], where: { billingAccountId, kind: 'MODEL' }, _sum: { amountMicros: true }, _max: { through: true },
  });
  const days = await tx.$queryRaw<Array<{ currency: BillingCurrency; day: Date; amount: bigint }>>`
    SELECT "currency", date_trunc('day', "ended_at", 'UTC') AS "day", sum("charged_amount")::bigint AS "amount"
      FROM "orbit_model_usage"
     WHERE "account_id" = ${accountId}::uuid AND "paid_from" = 'BALANCE' AND "state" = 'SETTLED' AND ("ended_at" < ${through} OR ${last})
     GROUP BY 1, 2 ORDER BY 1, 2`;
  for (const currency of new Set(days.map((day) => day.currency))) {
    const used = days.filter((day) => day.currency === currency);
    const before = entries.find((entry) => entry.currency === currency);
    const charged = before?._max.through ?? null;
    const end = last && charged && charged >= through ? new Date(charged.getTime() + 1) : through;
    let sum = -(before?._sum.amountMicros ?? 0n);
    // Not after the end: the clock that ended a request may be a little ahead of this one.
    const startsAt = used[0].day < end ? used[0].day : new Date(end.getTime() - 1);
    for (const moment of chargeMoments({ startsAt, endsAt: end }, charged, end)) {
      const cost = used.reduce((total, { day, amount }) => (day < moment || moment === end ? total + amount : total), 0n);
      if (cost === sum) continue;
      await tx.billingEntry.create({ data: { billingAccountId, kind: 'MODEL', amountMicros: sum - cost, currency, through: moment } });
      sum = cost;
    }
  }
}

/** The end of the last UTC day the hourly job charges as of `now`. */
const chargedDayEnd = (now: Date): Date => new Date(Math.floor((now.getTime() - DAY_CHARGED_AFTER_MS) / DAY_MS) * DAY_MS);

/** Charges an account's use of Orbit models for the days that ended an hour ago or more. */
export const chargeDueModels = (tx: Tx, accountId: string, now: Date): Promise<void> => chargeModels(tx, accountId, chargedDayEnd(now));

/** The accounts whose balance paid for Orbit models in those days, and was not charged for all of it: closed ones too. */
export async function accountsWithModelsDue(db: Pick<Tx, '$queryRaw'>, now: Date): Promise<string[]> {
  const due = await db.$queryRaw<Array<{ accountId: string }>>`
    WITH "used" AS (
      SELECT "account_id", "currency", sum("charged_amount") AS "amount" FROM "orbit_model_usage"
       WHERE "paid_from" = 'BALANCE' AND "state" = 'SETTLED' AND "account_id" IS NOT NULL AND "ended_at" < ${chargedDayEnd(now)}
       GROUP BY 1, 2
    ), "charged" AS (
      SELECT "account"."account_id", "entry"."currency"::text AS "currency", -sum("entry"."amount_micros") AS "amount"
        FROM "billing_entry" "entry" JOIN "billing_account" "account" ON "account"."id" = "entry"."billing_account_id"
       WHERE "entry"."kind" = 'MODEL' GROUP BY 1, 2
    )
    SELECT DISTINCT "used"."account_id" AS "accountId" FROM "used" LEFT JOIN "charged" USING ("account_id", "currency")
     WHERE "used"."amount" > COALESCE("charged"."amount", 0) ORDER BY 1`;
  return due.map(({ accountId }) => accountId);
}

/** Charges all an account owes through `at`: before its plan changes, before a refund, and before the account is closed. */
export async function chargeNow(tx: Tx, accountId: string, at: Date): Promise<void> {
  for (const period of await openPeriods(tx, accountId)) await charge(tx, accountId, period, at < period.endsAt ? at : period.endsAt);
  await chargeModels(tx, accountId, at);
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
    await charge(tx, accountId, period, now >= period.endsAt ? period.endsAt : chargedDayEnd(now));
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
  if (latest) await renewPeriods(tx, latest.billingAccountId, latest, at);
  await chargeNow(tx, accountId, at);
  if (!latest) return;
  await tx.billingPeriod.updateMany({
    where: { billingAccountId: latest.billingAccountId, endsAt: { gt: at } }, data: { endsAt: at, renews: false, nextSeats: null },
  });
}

/**
 * The account is about to be erased, its runs first: every period still open gets its last charge and is closed, its use of Orbit models is charged to the last, and its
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
    await chargeModels(tx, accountId, at, true);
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
  /** The balance less what is not charged yet, the extra usage of every period not closed and the use of Orbit models, and less
   *  what is held for requests to them that are still running. Below zero when more was used than paid for. */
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

type Reads = Pick<Tx, 'billingAccount' | 'billingEntry' | 'managedSandboxRun' | 'managedServiceRun' | 'orbitModelUsage'>;

/** What `where` of an account's paid use comes to: settled, and held for requests still running, which nothing has expired. */
async function modelUse(db: Reads, where: Prisma.OrbitModelUsageWhereInput, at: Date): Promise<{ settled: bigint; held: bigint }> {
  // In one statement: a request that settles meanwhile is then in one of the two, and never in both or neither.
  const states = await db.orbitModelUsage.groupBy({
    by: ['state'], where: { ...where, OR: [{ state: 'SETTLED' }, { state: 'HELD', holdExpiresAt: { gt: at } }] },
    _sum: { chargedAmount: true, heldAmount: true },
  });
  const of = (state: string) => states.find((each) => each.state === state)?._sum;
  return { settled: of('SETTLED')?.chargedAmount ?? 0n, held: of('HELD')?.heldAmount ?? 0n };
}

/**
 * What an account has available as of `at`, and how much extra usage that allows (docs/account-balance-design.md §6.1).
 * This is the one place it is worked out: limits and pages read it, and never the sum of the entries alone. It takes no lock.
 */
export const availableBalance = async (db: Reads, accountId: string, at: Date = new Date()): Promise<AvailableBalance> =>
  (await readBalance(db, accountId, at)).balance;

/**
 * The same, with what its `extraMillicoreMs` would be before what is held for requests to Orbit models still running, and
 * had they never been used. A hold is mostly given back, and neither it nor its end is a payment: the emails about compute
 * running out tell them apart (billing-running.ts). Both are `extraMillicoreMs` for an account that never paid for models.
 */
export async function balanceBesideModels(db: Reads, accountId: string, at: Date) {
  const { balance, unheldMillicoreMs, unusedMillicoreMs } = await readBalance(db, accountId, at);
  return { balance, unheldMillicoreMs, unusedMillicoreMs };
}

async function readBalance(db: Reads, accountId: string, at: Date) {
  const billing = await db.billingAccount.findUnique({
    where: { accountId },
    select: {
      id: true, currency: true, spendCapMicros: true, modelsPaid: true, modelsLimitMicros: true, modelsContinue: true, modelsRaisedAt: true,
      periods: { where: { closedAt: null }, orderBy: { startsAt: 'asc' }, select: PERIOD_SELECT },
    },
  });
  const nothing = { usage: null, extraMillicoreMs: 0n, extraStopsAt: null };
  const none = { unheldMillicoreMs: 0n, unusedMillicoreMs: 0n };
  if (!billing) return { balance: { currency: null, balanceMicros: 0n, availableMicros: 0n, ...nothing }, billing, period: null, heldMicros: 0n, ...none };
  const { id: billingAccountId, currency, spendCapMicros } = billing;

  // In one statement, after the periods: a charge written meanwhile is then in the balance and off what is not charged, or in neither.
  const entries = await db.billingEntry.groupBy({ by: ['periodId', 'kind'], where: { billingAccountId, currency }, _sum: { amountMicros: true } });
  const sumOf = (rows: typeof entries): bigint => rows.reduce((sum, { _sum }) => sum + (_sum.amountMicros ?? 0n), 0n);
  const balanceMicros = sumOf(entries);

  // With the periods the job has yet to write (billing.ts#periodAt), which have no id and no charge.
  const periods: Array<Omit<Period, 'id'> & { id?: string }> = [...billing.periods];
  for (let last = periods.at(-1); last && isFollowed(last) && last.endsAt <= at; last = periods.at(-1)) periods.push(periodAfter(last));

  const models = await modelUse(db, { ...paidUse(accountId), currency }, at);
  let availableMicros = balanceMicros - models.held - models.settled - sumOf(entries.filter(({ kind }) => kind === 'MODEL'));
  let current: { period: Omit<Period, 'id'>; usage: BilledUsage } | null = null;
  for (const period of periods) {
    // A plan in another currency before this one: its charges are in that currency's entries.
    if (period.currency !== currency) continue;
    const usage = await billedUsage(db, accountId, period, at);
    availableMicros -= usage.extraCostMicros + sumOf(entries.filter(({ periodId }) => periodId !== null && periodId === period.id));
    if (period.endsAt > at) current = { period, usage };
  }
  if (!current) return { balance: { currency, balanceMicros, availableMicros, ...nothing }, billing, period: null, heldMicros: models.held, ...none };

  const { period, usage } = current;
  const underCap = spendCapMicros === null ? availableMicros : spendCapMicros - usage.extraCostMicros;
  const extraWith = (micros: bigint): bigint => {
    const payable = spendCapMicros !== null && underCap < micros ? underCap : micros;
    return usage.extra + (payable > 0n ? (payable * BigInt(MILLICORE_MS_PER_CORE_HOUR)) / period.coreHourPriceMicros : 0n);
  };
  const granted = entries.some(({ kind }) => kind === 'GRANT' || kind === 'ADJUSTMENT');
  const extraStopsAt = spendCapMicros === 0n || !granted ? null : underCap < availableMicros ? 'CAP' as const : 'BALANCE' as const;
  return {
    balance: { currency, balanceMicros, availableMicros, usage, extraMillicoreMs: extraWith(availableMicros), extraStopsAt },
    billing, period, heldMicros: models.held,
    unheldMillicoreMs: extraWith(availableMicros + models.held),
    unusedMillicoreMs: extraWith(availableMicros + models.held + models.settled),
  };
}

/** What an account's balance has for Orbit models, as of a moment, and what its owner set. Every amount is in `currency`. */
export interface AvailableForModels {
  currency: BillingCurrency;
  /** What the owner set: whether the balance pays, the most of it in a period, and going on when their own quota runs out. */
  paying: boolean;
  limitMicros: bigint | null;
  continues: boolean;
  /** When paying was last turned on or its limit raised. */
  raisedAt: Date | null;
  /** What requests sent in this period cost so far, those still running at what is held for them. */
  usedMicros: bigint;
  /** What is held for every request still running, of an earlier period too. */
  heldMicros: bigint;
  /** When the limit starts again: with the paid period, or the calendar month for an account without one. */
  periodStartsAt: Date;
  periodEndsAt: Date;
  /** Money kept aside for the next renewal of the paid plan. */
  keptMicros: bigint;
  /** What the balance has for Orbit models after keeping renewal money (before monthly limit). */
  spendableMicros: bigint;
  /** The renewing paid plan and when it renews, when keptMicros > 0. */
  renewalPlan: 'PRO' | 'TEAM' | null;
  renewalEndsAt: Date | null;
  /** What a request may cost now: nothing unless paying is on. Below zero when more was used than there was. */
  availableMicros: bigint;
  /** The same before what is held for requests still running: what there is once they have cost nothing. */
  unheldMicros: bigint;
  /** Which of the two runs out first. */
  stopsAt: 'LIMIT' | 'BALANCE';
}

/**
 * What an account has available for Orbit models as of `at` (docs/orbit-models-design.md §6.2), or null for one without a
 * balance: what availableBalance has, less the money kept for the renewal of its plan, and no more than what is left of the
 * monthly limit. It takes no lock; the gateway holds the account's (providers/orbit-models-gateway.service.ts).
 */
export async function availableForModels(db: Reads & Pick<Tx, 'billingPeriod'>, accountId: string, at: Date): Promise<AvailableForModels | null> {
  const { balance, billing, period, heldMicros } = await readBalance(db, accountId, at);
  if (!billing) return null;
  const { currency, modelsLimitMicros } = billing;
  const paid = period && period.plan !== 'FREE' ? period : null;
  // The limit's month is the paid period, and where there is none Free's, for a team too.
  const latest = paid ? [] : await db.billingPeriod.findMany({
    where: { billingAccountId: billing.id }, orderBy: { startsAt: 'desc' }, take: 2, select: PERIOD_SELECT,
  });
  const { startsAt, endsAt } = paid ?? freePeriod({ ...billing, periods: latest }, at);
  const inPeriod = await modelUse(db, { ...paidUse(accountId), currency, sentAt: { gte: startsAt, lt: endsAt } }, at);
  const renewal = paid?.renews ? periodAfter(paid) : null;
  const kept = renewal ? renewal.priceMicros * BigInt(renewal.seats ?? 1) : 0n;
  const least = (a: bigint, b: bigint) => (a < b ? a : b);
  const limit = billing.modelsPaid ? modelsLimitMicros ?? 0n : 0n;
  // Before what is held for requests still running.
  const ofBalance = balance.availableMicros + heldMicros - kept;
  const ofLimit = limit - inPeriod.settled;
  return {
    currency, paying: billing.modelsPaid, limitMicros: modelsLimitMicros, continues: billing.modelsContinue, raisedAt: billing.modelsRaisedAt,
    usedMicros: inPeriod.settled + inPeriod.held, heldMicros, periodStartsAt: startsAt, periodEndsAt: endsAt,
    keptMicros: kept,
    spendableMicros: ofBalance - heldMicros,
    renewalPlan: renewal ? (paid!.plan as 'PRO' | 'TEAM') : null,
    renewalEndsAt: renewal ? paid!.endsAt : null,
    availableMicros: least(ofBalance - heldMicros, ofLimit - inPeriod.held),
    unheldMicros: least(ofBalance, ofLimit),
    stopsAt: ofLimit < ofBalance ? 'LIMIT' : 'BALANCE',
  };
}

/** availableBalance's `extraMillicoreMs`, for what shows an account's allowances. Undefined while billing is off. */
export const extraAllowed = async (db: Parameters<typeof availableBalance>[0], accountId: string): Promise<bigint | undefined> =>
  (billingEnabled() ? (await availableBalance(db, accountId)).extraMillicoreMs : undefined);
