import { type AccountBillingView, type BillingEntryPage, type BillingLimitView, PRICE_LIST } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';

import { beforeBalance, billingView, coreHoursOf, currentPeriod, MICROS, MILLICORE_MS_PER_CORE_HOUR, periodAt } from './billing';
import { availableBalance } from './billing-ledger';
import { type AccountReading, BILLING_WARN_30M_MS, readAccountBilling, remainingMinutes } from './billing-running';
import { billingLimitsEnforced } from './billing-switch';
import { billedUsage } from './billing-usage';

/**
 * What Settings → Billing and the notice on Settings → Sandboxes read (docs/account-balance-design.md §6.5, §6.6). Nothing
 * is worked out here: usage, what is left and the balance are billing-running.ts's reading, which stops what runs.
 */

/** Entries of the balance on a page of them. */
const ENTRIES_PER_PAGE = 30;

const amountOf = (micros: bigint): number => Number(micros) / MICROS;

/**
 * An account's billing as of `at`. `money` is whether the reader may see amounts, which the caller has decided: without it no
 * amount is in the answer, nor how many extra core-hours are left, which would tell the balance.
 */
export async function accountBilling(db: PrismaClient, accountId: string, money: boolean, at: Date = new Date()): Promise<AccountBillingView> {
  const [reading, held, running] = await Promise.all([
    readAccountBilling(db, accountId, at),
    db.managedSandbox.groupBy({ by: ['allowanceHold'], where: { accountId, state: 'QUEUED', allowanceHold: { not: null } }, _count: true }),
    db.managedSandbox.groupBy({ by: ['kind'], where: { accountId, state: { in: ['RUNNING', 'SEEDING'] } } }),
  ]);
  const { billing, usage } = reading;
  const paid = currentPeriod(billing, at);
  const { plan, seats, nextSeats, period } = billingView(reading.kind, billing, at);
  // On Free, what the month used before there was a balance, or all of it without one: nothing beyond the included is charged.
  const own = periodAt(billing, at);
  const before = own?.plan === 'FREE' ? beforeBalance(billing, own.startsAt) : null;
  const earlier = before && await billedUsage(db, accountId, before, before.endsAt);
  const [extra, uncharged] = own ? [usage?.extra ?? 0n, earlier?.extra ?? 0n] : [0n, usage?.extra ?? 0n];
  const view: AccountBillingView = {
    plan,
    seats,
    nextSeats,
    // A person's Free period follows whatever ends. A team's paid one is followed only by another.
    renews: reading.kind === 'PERSONAL' || paid?.renews === true,
    period,
    usedCoreHours: coreHoursOf((earlier?.total ?? 0n) + (usage?.total ?? 0n)),
    extraCoreHours: coreHoursOf(extra),
    unchargedCoreHours: coreHoursOf(uncharged),
    limit: limitView(reading),
    held: held.map(({ allowanceHold, _count }) => ({ reason: allowanceHold as AccountBillingView['held'][number]['reason'], sandboxes: _count })),
    runningKinds: running.map(({ kind }) => kind).sort(),
  };
  if (!money) return view;
  if (!billing) return { ...view, money: null };
  const coreHourPriceMicros = own?.coreHourPriceMicros ?? (plan === 'FREE' ? PRICE_LIST[billing.currency].CORE_HOUR : null);
  const { availableMicros } = reading.balance ?? await availableBalance(db, accountId, at);
  return {
    ...view,
    money: {
      currency: billing.currency,
      planPrice: paid && amountOf(paid.priceMicros),
      coreHourPrice: coreHourPriceMicros === null ? null : amountOf(coreHourPriceMicros),
      extraCost: amountOf(usage?.extraCostMicros ?? 0n),
      available: amountOf(availableMicros),
      spendCap: billing.spendCapMicros === null ? null : amountOf(billing.spendCapMicros),
    },
  };
}

/** What an account is told of its limit. While limits are only recorded nothing is held or stopped but for want of a plan. */
function limitView(reading: AccountReading): BillingLimitView | null {
  const { leftMillicoreMs: left, rateCpu, depletionReason: reason } = reading;
  if (reading.unstarted) return { state: 'PLAN_NOT_STARTED', minutes: null, reason, remedy: 'PLAN', ...(reading.planEnded ? { planEnded: true as const } : {}) };
  if (!billingLimitsEnforced()) return null;
  const low = rateCpu > 0 && left <= BigInt(rateCpu) * BigInt(BILLING_WARN_30M_MS);
  if (left > 0n && !low) return null;
  // A cap of 0 lets a balance pay for nothing.
  const capped = reason === 'SPEND_CAP' || reading.billing?.spendCapMicros === 0n;
  const remedy = capped ? 'CAP' : 'BALANCE';
  return left <= 0n
    ? { state: 'EMPTY', minutes: null, reason, remedy }
    : { state: 'LOW', minutes: remainingMinutes(left, rateCpu), reason, remedy };
}

/** A page of an account's entries, newest first. A day that cost nothing has an entry of 0, which is left out. */
export async function billingEntries(db: PrismaClient, accountId: string, before?: string): Promise<BillingEntryPage> {
  const rows = await db.billingEntry.findMany({
    where: { billingAccount: { accountId }, amountMicros: { not: 0n }, ...(before ? { id: { lt: before } } : {}) },
    orderBy: { id: 'desc' },
    take: ENTRIES_PER_PAGE + 1,
    select: { id: true, kind: true, amountMicros: true, currency: true, periodId: true, through: true, reason: true, createdAt: true },
  });
  const page = rows.slice(0, ENTRIES_PER_PAGE);
  const periods = await db.billingPeriod.findMany({
    where: { id: { in: [...new Set(page.flatMap(({ periodId }) => periodId ?? []))] } }, select: { id: true, coreHourPriceMicros: true },
  });
  const prices = new Map(periods.map(({ id, coreHourPriceMicros }) => [id, coreHourPriceMicros]));
  const modelDays = page.filter((row) => row.kind === 'MODEL' && row.through !== null);
  const modelSessions = new Map<string, number>();
  if (modelDays.length > 0) {
    const dayStarts = modelDays.map((row) => new Date(row.through!.getTime() - 1).toISOString().slice(0, 10));
    const minDay = `${[...dayStarts].sort()[0]}T00:00:00.000Z`;
    const maxDay = new Date(Date.parse(`${[...dayStarts].sort().at(-1)!}T00:00:00.000Z`) + 24 * 60 * 60 * 1000).toISOString();
    const rows = await db.$queryRaw<Array<{ day: string; sessions: number }>>`
      SELECT to_char(date_trunc('day', sent_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
             COUNT(DISTINCT session_id)::int AS sessions
      FROM orbit_model_usage
      WHERE account_id = ${accountId}::uuid
        AND paid_from = 'BALANCE'
        AND state = 'SETTLED'
        AND session_id IS NOT NULL
        AND sent_at >= ${new Date(minDay)}
        AND sent_at < ${new Date(maxDay)}
      GROUP BY 1`;
    for (const row of rows) modelSessions.set(row.day, row.sessions);
  }
  return {
    entries: page.map(({ id, kind, amountMicros, currency, periodId, through, reason, createdAt }) => {
      const price = periodId ? prices.get(periodId) : undefined;
      const at = (through ? new Date(through.getTime() - 1) : createdAt).toISOString();
      return {
        id, kind, currency, reason,
        // A day is charged through its end, which is the first moment of the next.
        at,
        amount: amountOf(amountMicros),
        coreHours: price ? coreHoursOf((-amountMicros * BigInt(MILLICORE_MS_PER_CORE_HOUR)) / price) : null,
        ...(kind === 'MODEL' ? { sessions: modelSessions.get(at.slice(0, 10)) ?? 0 } : {}),
      };
    }),
    nextBefore: rows.length > ENTRIES_PER_PAGE ? page.at(-1)!.id : null,
  };
}
