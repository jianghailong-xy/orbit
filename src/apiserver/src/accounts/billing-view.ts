import { NotFoundException } from '@nestjs/common';
import {
  type AccountBillingView,
  type AdminBillingAccountView,
  type AdminBillingEntryPage,
  type BillingEntryPage,
  type BillingLimitView,
  PRICE_LIST,
} from '@orbit/shared';
import type { Prisma, PrismaClient } from '@prisma/client';

import {
  beforeBalance, billingView, coreHoursOf, currentPeriod, isFollowed, MICROS, MILLICORE_MS_PER_CORE_HOUR, type Period,
  PERIOD_SELECT, periodAfter, periodAt,
} from './billing';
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
  const { entries, nextBefore } = await readBillingEntries(db, accountId, before, false);
  return { entries: entries.map(({ actor: _actor, ...entry }) => entry), nextBefore };
}

/** A page of an account's entries for Admin → Billing, with who added each grant or adjustment. */
export async function adminBillingEntries(db: PrismaClient, accountId: string, before?: string): Promise<AdminBillingEntryPage> {
  const open = await db.account.findFirst({ where: { id: accountId, ...OPEN_ACCOUNT }, select: { id: true } });
  if (!open) throw new NotFoundException('account not found');
  return readBillingEntries(db, accountId, before, true);
}

const OPEN_ACCOUNT = { closedAt: null, OR: [{ kind: 'TEAM' }, { user: { closedAt: null } }] } as const satisfies Prisma.AccountWhereInput;

async function readBillingEntries(
  db: PrismaClient, accountId: string, before: string | undefined, includeActor: boolean,
): Promise<AdminBillingEntryPage> {
  const rows = await db.billingEntry.findMany({
    where: { billingAccount: { accountId }, amountMicros: { not: 0n }, ...(before ? { id: { lt: before } } : {}) },
    orderBy: { id: 'desc' },
    take: ENTRIES_PER_PAGE + 1,
    select: {
      id: true, kind: true, amountMicros: true, currency: true, periodId: true, through: true, reason: true, createdAt: true,
      ...(includeActor ? { actor: { select: { name: true, email: true } } } : {}),
    },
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
    entries: page.map(({ id, kind, amountMicros, currency, periodId, through, reason, createdAt, actor }) => {
      const price = periodId ? prices.get(periodId) : undefined;
      const at = (through ? new Date(through.getTime() - 1) : createdAt).toISOString();
      return {
        id, kind, currency, reason,
        // A day is charged through its end, which is the first moment of the next.
        at,
        amount: amountOf(amountMicros),
        coreHours: price ? coreHoursOf((-amountMicros * BigInt(MILLICORE_MS_PER_CORE_HOUR)) / price) : null,
        ...(kind === 'MODEL' ? { sessions: modelSessions.get(at.slice(0, 10)) ?? 0 } : {}),
        actor: actor ? (actor.name || actor.email) : null,
      };
    }),
    nextBefore: rows.length > ENTRIES_PER_PAGE ? page.at(-1)!.id : null,
  };
}

/**
 * Every open account's plan, currency and available balance for Admin → Billing, in a bounded number of queries (5 at most)
 * so the list does not run one balance calculation per account. Matches `accountBilling` and `availableBalance`.
 */
export async function adminBillingAccounts(db: PrismaClient, at: Date = new Date()): Promise<AdminBillingAccountView[]> {
  const accounts = await db.account.findMany({
    where: OPEN_ACCOUNT,
    orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      kind: true,
      name: true,
      user: { select: { name: true, email: true } },
      billing: {
        select: {
          id: true,
          currency: true,
          spendCapMicros: true,
          periods: { where: { closedAt: null }, orderBy: { startsAt: 'asc' }, select: PERIOD_SELECT },
        },
      },
    },
  });

  const billingIds = accounts.flatMap(({ billing }) => (billing ? [billing.id] : []));
  const entrySums = billingIds.length > 0
    ? await db.billingEntry.groupBy({
        by: ['billingAccountId', 'periodId', 'currency', 'kind'],
        where: { billingAccountId: { in: billingIds } },
        _sum: { amountMicros: true },
      })
    : [];
  const sumsByBilling = new Map<string, typeof entrySums>();
  for (const row of entrySums) {
    const list = sumsByBilling.get(row.billingAccountId);
    if (list) list.push(row);
    else sumsByBilling.set(row.billingAccountId, [row]);
  }

  // After the entries, as billing-ledger.ts#readBalance: the use of Orbit models settled and held, less what is charged of it below.
  const modelUse = billingIds.length > 0
    ? await db.orbitModelUsage.groupBy({
        by: ['accountId', 'currency', 'state'],
        where: {
          accountId: { in: accounts.flatMap(({ id, billing }) => (billing ? [id] : [])) }, paidFrom: 'BALANCE',
          OR: [{ state: 'SETTLED' }, { state: 'HELD', holdExpiresAt: { gt: at } }],
        },
        _sum: { chargedAmount: true, heldAmount: true },
      })
    : [];

  type OpenPeriod = Omit<Period, 'id'> & { id?: string };
  const periodsByAccount = new Map<string, OpenPeriod[]>();
  let minStart: Date | null = null;
  let maxEnd: Date | null = null;

  for (const { id, billing } of accounts) {
    if (!billing) continue;
    const all: OpenPeriod[] = [...billing.periods];
    for (let last = all.at(-1); last && isFollowed(last) && last.endsAt <= at; last = all.at(-1)) all.push(periodAfter(last));
    const active = all.filter((period) => period.currency === billing.currency && period.startsAt < at);
    if (active.length === 0) continue;
    periodsByAccount.set(id, active);
    for (const period of active) {
      const end = at < period.endsAt ? at : period.endsAt;
      if (!minStart || period.startsAt < minStart) minStart = period.startsAt;
      if (!maxEnd || end > maxEnd) maxEnd = end;
    }
  }

  const runsByAccount = new Map<string, Array<{ cpu: number; startedAt: Date; endedAt: Date | null }>>();
  if (periodsByAccount.size > 0 && minStart && maxEnd) {
    const accountIds = [...periodsByAccount.keys()];
    const overlaps = { startedAt: { lt: maxEnd }, OR: [{ endedAt: null }, { endedAt: { gt: minStart } }] };
    const [sandboxRuns, serviceRuns] = await Promise.all([
      db.managedSandboxRun.findMany({
        where: { sandbox: { accountId: { in: accountIds } }, ...overlaps },
        select: { cpu: true, startedAt: true, endedAt: true, sandbox: { select: { accountId: true } } },
      }),
      db.managedServiceRun.findMany({
        where: { service: { accountId: { in: accountIds } }, ...overlaps },
        select: { cpu: true, startedAt: true, endedAt: true, service: { select: { accountId: true } } },
      }),
    ]);
    for (const { cpu, startedAt, endedAt, sandbox } of sandboxRuns) {
      const list = runsByAccount.get(sandbox.accountId);
      const item = { cpu, startedAt, endedAt };
      if (list) list.push(item);
      else runsByAccount.set(sandbox.accountId, [item]);
    }
    for (const { cpu, startedAt, endedAt, service } of serviceRuns) {
      const list = runsByAccount.get(service.accountId);
      const item = { cpu, startedAt, endedAt };
      if (list) list.push(item);
      else runsByAccount.set(service.accountId, [item]);
    }
  }

  return accounts.map(({ id, kind, name, user, billing }) => {
    const billed = billing ? { ...billing, periods: [...billing.periods].reverse() } : undefined;
    const { plan } = billingView(kind, billed, at);
    if (!billing) {
      return {
        id,
        kind,
        name: kind === 'PERSONAL' ? (user?.name ?? name) : name,
        email: kind === 'PERSONAL' ? (user?.email ?? null) : null,
        plan,
        currency: null,
        available: null,
      };
    }

    const sums = new Map<string | null, bigint>();
    let balanceMicros = 0n;
    let modelMicros = 0n;
    for (const row of sumsByBilling.get(billing.id) ?? []) {
      if (row.currency !== billing.currency) continue;
      const sum = row._sum.amountMicros ?? 0n;
      sums.set(row.periodId, (sums.get(row.periodId) ?? 0n) + sum);
      balanceMicros += sum;
      if (row.kind === 'MODEL') modelMicros += sum;
    }
    for (const use of modelUse) {
      if (use.accountId !== id || use.currency !== billing.currency) continue;
      modelMicros += (use.state === 'HELD' ? use._sum.heldAmount : use._sum.chargedAmount) ?? 0n;
    }

    let availableMicros = balanceMicros - modelMicros;
    const runs = runsByAccount.get(id) ?? [];
    for (const period of periodsByAccount.get(id) ?? []) {
      const until = at < period.endsAt ? at : period.endsAt;
      let total = 0n;
      for (const { cpu, startedAt, endedAt } of runs) {
        if (startedAt >= until) continue;
        if (endedAt !== null && endedAt <= period.startsAt) continue;
        const from = Math.max(startedAt.getTime(), period.startsAt.getTime());
        const to = Math.min((endedAt ?? until).getTime(), until.getTime());
        if (to > from) total += BigInt(cpu) * BigInt(to - from);
      }
      const included = total < period.includedMillicoreMs ? total : period.includedMillicoreMs;
      const extra = total - included;
      const extraCostMicros = (extra * period.coreHourPriceMicros) / BigInt(MILLICORE_MS_PER_CORE_HOUR);
      availableMicros -= extraCostMicros + (period.id ? sums.get(period.id) ?? 0n : 0n);
    }

    return {
      id,
      kind,
      name: kind === 'PERSONAL' ? (user?.name ?? name) : name,
      email: kind === 'PERSONAL' ? (user?.email ?? null) : null,
      plan,
      currency: billing.currency,
      available: amountOf(availableMicros),
    };
  });
}
