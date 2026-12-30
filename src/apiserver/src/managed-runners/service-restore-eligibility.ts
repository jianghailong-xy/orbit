import type { ManagedService } from '@prisma/client';

import { TERMINAL_STATES } from './service-lifecycle';

/** The release that runs is the one that worked last, on the volume it belongs to: no deploy is under way. */
export function serviceSettled(row: ManagedService): boolean {
  return row.snapshotPvcName === null && (row.targetReleaseId ?? row.currentReleaseId) === row.currentReleaseId;
}

/** Whether `ServiceBackups.restore` would accept this row (not including caller eligibility or backup choice). */
export function restoreEligible(row: ManagedService, recovering: boolean): boolean {
  if (row.restoreId) return false;
  if ((row.state !== 'RUNNING' && !TERMINAL_STATES.includes(row.state) && !recovering) || !serviceSettled(row)) return false;
  return true;
}
