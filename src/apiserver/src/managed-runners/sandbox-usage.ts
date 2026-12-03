/**
 * Core-hours (docs/sandbox-design.md §9): CPU cores requested × hours running, summed from each run's recorded
 * interval (`managed_sandbox_run`: from RUNNING or SEEDING to the moment its stop is recorded), never sampled, so the
 * figure is the same after an apiserver restart. A run with no end is still going and counts up to `now`. A run that
 * crosses a month's end is split there: calendar months are UTC's.
 */

/** One run as its row has it: the millicores it asked for and its interval. */
export interface SandboxRunInterval {
  sandboxId: string;
  cpu: number;
  startedAt: Date;
  endedAt: Date | null;
}

export interface SandboxCoreHours {
  sandboxId: string;
  coreHours: number;
}

export interface SandboxUsage {
  asOf: string;
  /** The current month first, always there; then each earlier month with any usage, newest first. */
  months: Array<{ month: string; coreHours: number; sandboxes: SandboxCoreHours[] }>;
  /** Each sandbox's total over all its runs, the largest first. */
  sandboxes: SandboxCoreHours[];
}

/** 1000 millicores for 3,600,000 ms is one core-hour. */
const MILLICORE_MS_PER_CORE_HOUR = 3_600_000_000;

const monthOf = (at: Date) => at.toISOString().slice(0, 7);
const nextMonth = (at: Date) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
const coreHours = (millicoreMs: number) => Math.round((millicoreMs / MILLICORE_MS_PER_CORE_HOUR) * 1000) / 1000;

export function sandboxUsage(runs: readonly SandboxRunInterval[], now: Date): SandboxUsage {
  /** Millicore-milliseconds: month → sandbox → sum. Whole numbers, so nothing is lost before the last division. */
  const byMonth = new Map<string, Map<string, number>>([[monthOf(now), new Map()]]);
  const bySandbox = new Map<string, number>();
  for (const run of runs) {
    const end = run.endedAt ?? now;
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
  return {
    asOf: now.toISOString(),
    months: [...byMonth]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([month, sums]) => ({ month, coreHours: coreHours([...sums.values()].reduce((a, b) => a + b, 0)), sandboxes: listed(sums) })),
    sandboxes: listed(bySandbox),
  };
}
