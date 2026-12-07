/**
 * The integrity probe of direct chunk transfer (drive-direct.service.ts), as numbers an operator can alert on: whether
 * this apiserver's last probe passed, when it ran, and how many have failed since the process started. Nothing is
 * rendered until a probe has run, so a deployment without ORBIT_DRIVE_S3_DIRECT_ENDPOINT shows none of it.
 */
let last: { passed: boolean; at: number } | undefined;
let failures = 0;

export function noteDriveDirectProbe(passed: boolean, at: Date = new Date()): void {
  last = { passed, at: at.getTime() };
  if (!passed) failures += 1;
}

export function renderDriveDirectMetrics(): string {
  if (!last) return '';
  return [
    '# HELP orbit_drive_direct_probe_passed Whether the last integrity probe of the direct S3 endpoint passed (1) or failed (0). Chunks go directly between runners and the bucket only while it is 1.',
    '# TYPE orbit_drive_direct_probe_passed gauge',
    `orbit_drive_direct_probe_passed ${last.passed ? 1 : 0}`,
    '# HELP orbit_drive_direct_probe_timestamp_seconds When the last integrity probe of the direct S3 endpoint finished.',
    '# TYPE orbit_drive_direct_probe_timestamp_seconds gauge',
    `orbit_drive_direct_probe_timestamp_seconds ${Math.floor(last.at / 1000)}`,
    '# HELP orbit_drive_direct_probe_failures_total Integrity probes of the direct S3 endpoint that failed since this process started.',
    '# TYPE orbit_drive_direct_probe_failures_total counter',
    `orbit_drive_direct_probe_failures_total ${failures}`,
    '',
  ].join('\n');
}

/** For tests: as a process that has probed nothing. */
export function resetDriveDirectMetrics(): void {
  last = undefined;
  failures = 0;
}
