/**
 * What the heavy background loops cost: how long each tick takes, how much it handled, and how many failed
 * (GET /api/metrics). The first apiserver runs these beside every person's request, so a loop that grows is read here.
 *
 * THE LABEL (the registry rules of common/db-conflict-metrics.ts)
 * --------------------------------------------------------------
 * `loop` is the only label and comes from {@link BACKGROUND_LOOPS}, so the series are bounded by this file. Every loop
 * is rendered from zero, so a loop's first tick is an increase and not the birth of a series.
 *
 * WHAT A TICK IS
 * --------------
 * One run of the loop's work. A timer that fires and does nothing by rule is not one and is not recorded: a process
 * that does not hold the singleton sweeps' lock (realtime/control-plane-leader.ts), or a loop whose last tick still runs.
 *
 * A tick has failed when its work threw, or when the loop caught and logged one of the passes it is made of
 * ({@link LoopTick.failed}); it counts once however many of them did. One item that failed inside a pass that went on
 * is not a failed tick.
 *
 * NOTHING HERE IS A DECISION: a tick's result or error is handed back as it was.
 */

/** The loops measured, and what each counts as an item. */
export const BACKGROUND_LOOPS = [
  /** realtime/reaper.service.ts. Held sessions the sweep examined; for the hourly purge, also a tick, rows it deleted. */
  'reaper_sweep',
  /**
   * tasks/tasks.service.ts `reconcileTick`. Rows its scans read or claimed: runs held for a lost runner, tasks ready to
   * run, scheduled tasks come due, stalled lists and mention deliveries. The deliveries it retries after them are timed,
   * not counted.
   */
  'task_reconcile',
  /** sessions/auto-retry.service.ts. Sessions read: expired claims, held retries (on the ticks that ask them) and due retries. */
  'auto_retry',
  /** projects/landing-candidate.service.ts. Candidates its four scans read; one that two of them read counts twice. */
  'landing_candidate_reaper',
  /** projects/project-rollup-candidate.ts. Candidate rows a rebuild wrote; none on a tick that finds no rebuild due. */
  'project_rollup_rebuild',
  /** realtime/open-list-hints.ts. Hints sent, one for each stream told. */
  'open_list_hints',
  /** realtime/owner-request-hints.ts. Hints sent, one for each stream told. */
  'owner_request_hints',
  /** managed-runners/sandbox-exec.ts `settle`. Command and mount rows read that no relay holds. */
  'sandbox_exec_settle',
  /** managed-runners/managed-runner-worker.ts. Mappings reconciled; one driven twice in a pass counts twice. */
  'managed_runner_worker',
  /** managed-runners/sandbox-worker.ts. Sandboxes with a step due. */
  'sandbox_worker',
  /**
   * watches/watch-evaluator.service.ts. Watches claimed. `orbit_watch_evaluations_total` (watches/watch-metrics.ts)
   * counts what their evaluations decided, which is another question.
   */
  'watch_evaluator',
] as const;

export type BackgroundLoop = (typeof BACKGROUND_LOOPS)[number];

/** Upper bounds, in seconds: from a tick that found nothing to one that outlasts its loop's interval. */
export const LOOP_DURATION_BUCKETS_SECONDS: readonly number[] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

/** The tick in hand, given to the work it times. */
export interface LoopTick {
  /** Count `items` the tick read, claimed or sent. Counted at once, so a tick that then throws keeps them. */
  handled(items: number): void;
  /** The loop caught a failure of one of this tick's passes itself. */
  failed(): void;
}

interface LoopSeries {
  /** Per bucket, not cumulative: rendering adds them up. The last slot is past the largest bound. */
  counts: number[];
  sum: number;
  count: number;
  items: number;
  failed: number;
}

const series = new Map<BackgroundLoop, LoopSeries>();

function seriesOf(loop: BackgroundLoop): LoopSeries {
  let one = series.get(loop);
  if (!one) {
    one = { counts: new Array<number>(LOOP_DURATION_BUCKETS_SECONDS.length + 1).fill(0), sum: 0, count: 0, items: 0, failed: 0 };
    series.set(loop, one);
  }
  return one;
}

/** Run one tick of `loop`, and record it when it settles, whether or not it threw. */
export async function timeLoopTick<T>(loop: BackgroundLoop, work: (tick: LoopTick) => Promise<T>): Promise<T> {
  const one = seriesOf(loop);
  const startedAt = process.hrtime.bigint();
  let failed = false;
  try {
    return await work({
      handled: (items) => { one.items += items; },
      failed: () => { failed = true; },
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
    const at = LOOP_DURATION_BUCKETS_SECONDS.findIndex((bound) => seconds <= bound);
    one.counts[at === -1 ? LOOP_DURATION_BUCKETS_SECONDS.length : at] += 1;
    one.sum += seconds;
    one.count += 1;
    if (failed) one.failed += 1;
  }
}

/** One loop's totals, for a test that has to assert on them. */
export function loopTicks(loop: BackgroundLoop): { count: number; sum: number; items: number; failed: number } {
  const { count, sum, items, failed } = seriesOf(loop);
  return { count, sum, items, failed };
}

/** Empty the registry. For tests; nothing in the server calls it. */
export function resetBackgroundLoopMetrics(): void {
  series.clear();
}

const NAME_DURATION = 'orbit_background_loop_tick_duration_seconds';
const NAME_ITEMS = 'orbit_background_loop_items_total';
const NAME_FAILED = 'orbit_background_loop_failed_ticks_total';

/** The registry in Prometheus text exposition format. Every label value is one of ours, so there is nothing to escape. */
export function renderBackgroundLoopMetrics(): string {
  const lines = [
    `# HELP ${NAME_DURATION} Time one tick of a background loop took, failed or not.`,
    `# TYPE ${NAME_DURATION} histogram`,
  ];
  for (const loop of BACKGROUND_LOOPS) {
    const one = seriesOf(loop);
    let cumulative = 0;
    LOOP_DURATION_BUCKETS_SECONDS.forEach((bound, index) => {
      cumulative += one.counts[index];
      lines.push(`${NAME_DURATION}_bucket{loop="${loop}",le="${bound}"} ${cumulative}`);
    });
    lines.push(`${NAME_DURATION}_bucket{loop="${loop}",le="+Inf"} ${one.count}`);
    lines.push(`${NAME_DURATION}_sum{loop="${loop}"} ${one.sum}`);
    lines.push(`${NAME_DURATION}_count{loop="${loop}"} ${one.count}`);
  }
  lines.push(
    `# HELP ${NAME_ITEMS} Items the ticks of a background loop handled; what an item is differs by loop.`,
    `# TYPE ${NAME_ITEMS} counter`,
    ...BACKGROUND_LOOPS.map((loop) => `${NAME_ITEMS}{loop="${loop}"} ${seriesOf(loop).items}`),
    `# HELP ${NAME_FAILED} Ticks of a background loop that threw, or in which a pass failed and was logged.`,
    `# TYPE ${NAME_FAILED} counter`,
    ...BACKGROUND_LOOPS.map((loop) => `${NAME_FAILED}{loop="${loop}"} ${seriesOf(loop).failed}`),
  );
  return `${lines.join('\n')}\n`;
}
