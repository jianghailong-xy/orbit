import type { Prisma } from '@prisma/client';

import { MILLICORE_MS_PER_CORE_HOUR, type UsagePeriod } from './billing';

/** What an account used in a period, in whole millicore-milliseconds. `total` is `included` + `extra`. */
export interface BilledUsage {
  total: bigint;
  /** The part of `total` its plan covers: all of it, up to the period's included hours. */
  included: bigint;
  /** The part beyond them. */
  extra: bigint;
  /** What `extra` costs, in whole millionths of the period's currency, rounded down once. */
  extraCostMicros: bigint;
}

/**
 * How much compute `accountId` used in `period` through `through` (docs/account-balance-design.md §3). This is the one count
 * of billed usage: limits, charges and pages all read it, so they cannot disagree. Nothing else may work it out.
 *
 * Sandbox and hosted service runs count, across every deployment. Each is clipped to the period and to `through`, and one
 * with no end is still going, so it counts up to `through`. It is always counted again from the run rows, so an end
 * recorded late and dated back lowers what an earlier call answered.
 */
export async function billedUsage(
  db: Pick<Prisma.TransactionClient, 'managedSandboxRun' | 'managedServiceRun'>, accountId: string, period: UsagePeriod, through: Date,
): Promise<BilledUsage> {
  const until = through < period.endsAt ? through : period.endsAt;
  const overlaps = { startedAt: { lt: until }, OR: [{ endedAt: null }, { endedAt: { gt: period.startsAt } }] };
  const select = { cpu: true, startedAt: true, endedAt: true } as const;
  const sandboxRuns = await db.managedSandboxRun.findMany({ where: { sandbox: { accountId }, ...overlaps }, select });
  const serviceRuns = await db.managedServiceRun.findMany({ where: { service: { accountId }, ...overlaps }, select });

  let total = 0n;
  for (const { cpu, startedAt, endedAt } of [...sandboxRuns, ...serviceRuns]) {
    const from = Math.max(startedAt.getTime(), period.startsAt.getTime());
    const to = Math.min((endedAt ?? until).getTime(), until.getTime());
    if (to > from) total += BigInt(cpu) * BigInt(to - from);
  }
  const included = total < period.includedMillicoreMs ? total : period.includedMillicoreMs;
  const extra = total - included;
  return { total, included, extra, extraCostMicros: (extra * period.coreHourPriceMicros) / BigInt(MILLICORE_MS_PER_CORE_HOUR) };
}
