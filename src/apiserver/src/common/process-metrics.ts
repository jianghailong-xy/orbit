import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

/**
 * Whether this process's main thread is busy (docs/self-hosting.md, "Monitoring"). Every apiserver answers its own
 * scrape, so Prometheus's `instance` label keeps the processes apart and no series here names one.
 *
 *  - `orbit_event_loop_delay_p50_seconds`, `orbit_event_loop_delay_p99_seconds`, `orbit_event_loop_delay_max_seconds`
 *    (gauges): how late the event loop ran a timer due every {@link RESOLUTION_MS} ms, over the last 30 to 60 seconds.
 *    Three names rather than a `quantile` label, which Prometheus keeps for summaries.
 *  - `orbit_event_loop_seconds_total{state="active"|"idle"}` (counter): how long the event loop has run code, and how
 *    long it has waited for something to do. Utilization over any range is `rate(active)` over the sum of both rates.
 *  - `orbit_process_cpu_seconds_total{mode="user"|"system"}` (counter): CPU time of the whole process, its garbage
 *    collector and thread pool included, so it can pass one second per second while the event loop cannot.
 *
 * HOW THE DELAY RESETS
 * --------------------
 * By the clock, never by a scrape: with a reset per scrape, a second scraper, or an operator's `curl`, would take a
 * stall out of the window Prometheus was about to read. Two histograms record at once, and every {@link WINDOW_MS} the
 * older one is emptied and becomes the newer. A scrape reads the older, which holds at least the last WINDOW_MS (once
 * the process has run that long) and at most twice that. So every scraper reads the same figures, and one that comes at
 * least every WINDOW_MS, as Prometheus does every 15 s, sees every stall. Percentiles cannot be added up across
 * windows, so a counter was not an option for them.
 */

const RESOLUTION_MS = 10;
const WINDOW_MS = 30_000;

type IntervalHistogram = ReturnType<typeof monitorEventLoopDelay>;

/** The two delay histograms, the older first; null until {@link startProcessMetrics}. */
let delays: [IntervalHistogram, IntervalHistogram] | null = null;

function delayHistogram(): IntervalHistogram {
  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
  histogram.enable();
  return histogram;
}

/** Start measuring the event loop's delay, once per process. Neither the histograms nor the timer keep it alive. */
export function startProcessMetrics(): void {
  if (delays) return;
  delays = [delayHistogram(), delayHistogram()];
  setInterval(rotateDelayWindows, WINDOW_MS).unref();
}

/** Empty the older window and make it the newer. The timer calls it; exported for a test that cannot wait for that. */
export function rotateDelayWindows(): void {
  if (!delays) return;
  delays[0].reset();
  delays = [delays[1], delays[0]];
}

/** Node records the whole interval between two timer runs, in nanoseconds; the delay is what it has over the timer's period. */
function delaySeconds(intervalNanoseconds: number): number {
  return Math.max(0, intervalNanoseconds / 1e9 - RESOLUTION_MS / 1e3);
}

function gauge(name: string, help: string, value: number): string[] {
  return [`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, `${name} ${value}`];
}

/** The series above in Prometheus text exposition format. */
export function renderProcessMetrics(): string {
  startProcessMetrics();
  const delay = delays![0];
  const loop = performance.eventLoopUtilization();
  const cpu = process.cpuUsage();
  return `${[
    ...gauge('orbit_event_loop_delay_p50_seconds', 'Median event-loop delay over the last 30 to 60 seconds.', delaySeconds(delay.percentile(50))),
    ...gauge('orbit_event_loop_delay_p99_seconds', '99th percentile of the event-loop delay over the last 30 to 60 seconds.', delaySeconds(delay.percentile(99))),
    ...gauge('orbit_event_loop_delay_max_seconds', 'Longest event-loop delay over the last 30 to 60 seconds.', delaySeconds(delay.max)),
    '# HELP orbit_event_loop_seconds_total Time the event loop has spent running code (active) and waiting for events (idle).',
    '# TYPE orbit_event_loop_seconds_total counter',
    `orbit_event_loop_seconds_total{state="active"} ${loop.active / 1e3}`,
    `orbit_event_loop_seconds_total{state="idle"} ${loop.idle / 1e3}`,
    '# HELP orbit_process_cpu_seconds_total CPU time of the process, all threads, in user and system mode.',
    '# TYPE orbit_process_cpu_seconds_total counter',
    `orbit_process_cpu_seconds_total{mode="user"} ${cpu.user / 1e6}`,
    `orbit_process_cpu_seconds_total{mode="system"} ${cpu.system / 1e6}`,
  ].join('\n')}\n`;
}
