/**
 * Core-hours (docs/sandbox-design.md §9): CPU cores requested × hours running, summed from each run's recorded
 * interval (`managed_sandbox_run`: from RUNNING or SEEDING to the moment its stop is recorded, or its Pod's own end
 * for one that ended by itself), never sampled, so the
 * figure is the same after an apiserver restart. A run with no end is still going and counts up to `now`. A run that
 * crosses a month's end is split there, and each month by day, for the day chart of Settings → Sandboxes
 * (docs/mocks/sandboxes-page-rethink board 03). Days and months are the reader's own: the calendar of the IANA time
 * zone the client sends (`?tz=`), UTC's when it sends none. These figures are for display only: what an account is billed
 * for is counted by accounts/billing-usage.ts, over its billing period.
 */
import { ManagedSandboxKind } from '@prisma/client';

import { instantOfLocal, offsetAt } from '../schedules/schedule-time';

/** One run as its row has it: the millicores it asked for and its interval. */
export interface SandboxRunInterval {
  sandboxId: string;
  cpu: number;
  startedAt: Date;
  endedAt: Date | null;
}

export type ServiceRunInterval = Omit<SandboxRunInterval, 'sandboxId'> & { serviceId: string };

interface ServiceCoreHours {
  serviceId: string;
  coreHours: number;
}

export interface SandboxCoreHours {
  sandboxId: string;
  coreHours: number;
}

export interface SandboxDayUsage {
  day: string;
  coreHours: number;
  sandboxes: number;
  services?: number;
}

export interface SandboxUsage {
  asOf: string;
  /** The current month first, always there; then each earlier month with any usage, newest first. */
  months: Array<{ month: string; coreHours: number; sandboxes: SandboxCoreHours[]; services?: ServiceCoreHours[]; days: SandboxDayUsage[] }>;
  /** Each sandbox's total over all its runs, the largest first. */
  sandboxes: SandboxCoreHours[];
  services?: ServiceCoreHours[];
  /** This month's days with any usage, oldest first: the day's core-hours and how many sandboxes ran in it. */
  days: SandboxDayUsage[];
}

/** 1000 millicores for 3,600,000 ms is one core-hour. */
const MILLICORE_MS_PER_CORE_HOUR = 3_600_000_000;

const coreHours = (millicoreMs: number) => Math.round((millicoreMs / MILLICORE_MS_PER_CORE_HOUR) * 1000) / 1000;

/** The calendar of `timeZone`: an instant's local month and day, and the instant the next local day or month starts. */
function calendar(timeZone: string) {
  /** The wall clock at `at`, as if it were UTC. */
  const local = (at: Date) => new Date(at.getTime() + offsetAt(at.getTime(), timeZone));
  const startOf = (year: number, month: number, day: number) => new Date(instantOfLocal(Date.UTC(year, month, day), timeZone));
  return {
    monthOf: (at: Date) => local(at).toISOString().slice(0, 7),
    dayOf: (at: Date) => local(at).toISOString().slice(0, 10),
    nextDay: (at: Date) => {
      const l = local(at);
      return startOf(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate() + 1);
    },
    nextMonth: (at: Date) => {
      const l = local(at);
      return startOf(l.getUTCFullYear(), l.getUTCMonth() + 1, 1);
    },
  };
}

/** `timeZone` is an IANA zone the runtime knows (`isTimeZone`). */
export function sandboxUsage(
  runs: readonly SandboxRunInterval[], now: Date, timeZone = 'UTC', serviceRuns: readonly ServiceRunInterval[] = [],
): SandboxUsage {
  const servicePrefix = 'service/';
  const intervals = [...runs, ...serviceRuns.map(({ serviceId, ...run }) => ({ ...run, sandboxId: servicePrefix + serviceId }))];
  const { monthOf, dayOf, nextDay, nextMonth } = calendar(timeZone);
  const currentMonth = monthOf(now);
  /** Millicore-milliseconds: month → sandbox → sum. Whole numbers, so nothing is lost before the last division. */
  const byMonth = new Map<string, Map<string, number>>([[currentMonth, new Map()]]);
  const bySandbox = new Map<string, number>();
  /** Millicore-milliseconds by month → day, and the sandboxes that ran in each. */
  const byMonthDays = new Map<string, Map<string, { used: number; sandboxes: Set<string> }>>([[currentMonth, new Map()]]);
  for (const run of intervals) {
    const end = run.endedAt ?? now;
    for (let from = run.startedAt; from < end; ) {
      const to = new Date(Math.min(end.getTime(), nextDay(from).getTime()));
      const mKey = monthOf(from);
      const dKey = dayOf(from);
      const daysMap = byMonthDays.get(mKey) ?? new Map<string, { used: number; sandboxes: Set<string> }>();
      byMonthDays.set(mKey, daysMap);
      const day = daysMap.get(dKey) ?? { used: 0, sandboxes: new Set<string>() };
      day.used += run.cpu * (to.getTime() - from.getTime());
      day.sandboxes.add(run.sandboxId);
      daysMap.set(dKey, day);
      from = to;
    }
    for (let from = run.startedAt; from < end; ) {
      const to = new Date(Math.min(end.getTime(), nextMonth(from).getTime()));
      const used = run.cpu * (to.getTime() - from.getTime());
      const month = byMonth.get(monthOf(from)) ?? new Map<string, number>();
      byMonth.set(monthOf(from), month);
      month.set(run.sandboxId, (month.get(run.sandboxId) ?? 0) + used);
      bySandbox.set(run.sandboxId, (bySandbox.get(run.sandboxId) ?? 0) + used);
      from = to;
    }
  }
  const listed = (sums: Map<string, number>): SandboxCoreHours[] =>
    [...sums].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([sandboxId, used]) => ({ sandboxId, coreHours: coreHours(used) }));
  const listedDays = (daysMap: Map<string, { used: number; sandboxes: Set<string> }> | undefined): SandboxDayUsage[] =>
    [...(daysMap ?? [])]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([day, { used, sandboxes }]) => {
        const services = [...sandboxes].filter((id) => id.startsWith(servicePrefix)).length;
        return { day, coreHours: coreHours(used), sandboxes: sandboxes.size - services, ...(services ? { services } : {}) };
      });
  const shares = (sums: Map<string, number>) => {
    const sorted = listed(sums);
    const services = sorted.filter(({ sandboxId }) => sandboxId.startsWith(servicePrefix))
      .map(({ sandboxId, coreHours }) => ({ serviceId: sandboxId.slice(servicePrefix.length), coreHours }));
    return {
      sandboxes: sorted.filter(({ sandboxId }) => !sandboxId.startsWith(servicePrefix)),
      ...(services.length ? { services } : {}),
    };
  };
  return {
    asOf: now.toISOString(),
    months: [...byMonth]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([month, sums]) => ({
        month,
        coreHours: coreHours([...sums.values()].reduce((a, b) => a + b, 0)),
        ...shares(sums),
        days: listedDays(byMonthDays.get(month)),
      })),
    ...shares(bySandbox),
    days: listedDays(byMonthDays.get(currentMonth)),
  };
}

/** One type of sandbox's core-hours in a month, with that month's days. */
export type SandboxKindMonth = Pick<SandboxUsage['months'][number], 'month' | 'coreHours' | 'days'>;

export type SandboxUsageByKind = Record<ManagedSandboxKind, SandboxKindMonth[]>;

/**
 * The same core-hours told apart by the sandboxes' type, for the filter of Settings → Sandboxes (docs/sandbox-design.md
 * S39): every type, on here or not, its months as `sandboxUsage` lists them. The types add up to what the account's
 * sandboxes used. A hosted service is no sandbox and has no type: its core-hours are in the account's figure alone.
 */
export function sandboxUsageByKind(
  runs: readonly (SandboxRunInterval & { kind: ManagedSandboxKind })[], now: Date, timeZone = 'UTC',
): SandboxUsageByKind {
  const monthsOf = (kind: ManagedSandboxKind) =>
    sandboxUsage(runs.filter((run) => run.kind === kind), now, timeZone).months.map(({ month, coreHours, days }) => ({ month, coreHours, days }));
  return Object.fromEntries(Object.values(ManagedSandboxKind).map((kind) => [kind, monthsOf(kind)])) as SandboxUsageByKind;
}

/** One account's core-hours in the current UTC month. */
export interface SandboxAccountCoreHours {
  userId: string;
  coreHours: number;
}

/**
 * Admin → Users' Sandbox column: each account's core-hours in the current UTC month, the largest first. Only accounts
 * with a run in the month are listed; every other account used none this month.
 */
export function sandboxMonthUsageByAccount(
  runs: readonly (Omit<SandboxRunInterval, 'sandboxId'> & { accountId: string; sandboxId?: string; serviceId?: string })[],
  now: Date,
): { asOf: string; month: string; accounts: SandboxAccountCoreHours[] } {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const used = new Map<string, number>();
  for (const run of runs) {
    const from = Math.max(run.startedAt.getTime(), monthStart.getTime());
    const to = Math.min((run.endedAt ?? now).getTime(), now.getTime());
    if (to <= from) continue;
    used.set(run.accountId, (used.get(run.accountId) ?? 0) + run.cpu * (to - from));
  }
  return {
    asOf: now.toISOString(),
    month: calendar('UTC').monthOf(now),
    accounts: [...used]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([userId, sum]) => ({ userId, coreHours: coreHours(sum) })),
  };
}

/** Whether the runtime knows `timeZone` as an IANA zone. */
export function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}
