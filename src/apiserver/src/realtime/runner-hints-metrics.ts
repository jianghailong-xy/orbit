/**
 * The apiserver's NATS connection and runner-link hints counters, served at GET /api/metrics (docs/self-hosting.md,
 * "Monitoring"). Nothing is rendered unless RunnerHints is enabled for this process, so a deployment without the
 * runner link or NATS emits no series and alerts stay quiet.
 */
let enabled = false;
let connected = false;
let reconnects = 0;
let published = 0;
let dropped = 0;

export function enableRunnerHintsMetrics(isConnected: boolean): void {
  enabled = true;
  connected = isConnected;
}

export function setNatsConnected(isConnected: boolean): void {
  connected = isConnected;
}

export function countNatsReconnect(): void {
  reconnects += 1;
}

export function countNatsHintPublished(): void {
  published += 1;
}

export function countNatsHintDropped(): void {
  dropped += 1;
}

export function renderRunnerHintsMetrics(): string {
  if (!enabled) return '';
  return [
    '# HELP orbit_nats_connected 1 while this apiserver is connected to NATS.',
    '# TYPE orbit_nats_connected gauge',
    `orbit_nats_connected ${connected ? 1 : 0}`,
    '# HELP orbit_nats_reconnects_total Times this apiserver re-established its NATS connection after losing it.',
    '# TYPE orbit_nats_reconnects_total counter',
    `orbit_nats_reconnects_total ${reconnects}`,
    '# HELP orbit_nats_hints_published_total Runner link hints published to NATS by this apiserver since start.',
    '# TYPE orbit_nats_hints_published_total counter',
    `orbit_nats_hints_published_total ${published}`,
    '# HELP orbit_nats_hints_dropped_total Runner link hints dropped because NATS was down or a publish or lookup failed.',
    '# TYPE orbit_nats_hints_dropped_total counter',
    `orbit_nats_hints_dropped_total ${dropped}`,
    '',
  ].join('\n');
}

/** Reset all state. For tests. */
export function resetRunnerHintsMetrics(): void {
  enabled = false;
  connected = false;
  reconnects = 0;
  published = 0;
  dropped = 0;
}
