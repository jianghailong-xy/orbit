import type { AccountKind, AccountPlan, AccountRole, Prisma } from '@prisma/client';

/**
 * Team seats and computed pooled allowances (docs/team-design.md §8.1, src/web/src/pages/HomePage.tsx).
 *
 * A seat is a live member with role MEMBER, ADMIN or OWNER; a VIEWER and a session guest take none. Allowances are
 * computed from the plan and seats, never stored:
 *   - TEAM:
 *       sandboxCoreHours = 200 × seats (per UTC calendar month)
 *       driveBytes       = 1 TiB × seats (unless overridden by an administrator's Drive quota)
 *       cloudMachines    = 1 × seats
 *       runningSandboxes = 2 × seats
 *     each one pooled number for the account. Overage above `sandboxCoreHours` is unlocked by the account's spend cap
 *     (`spendCapCents`, set only by an OWNER) at $0.04 (4 cents) per extra sandbox core-hour.
 *   - PERSONAL (FREE and PRO): keep the limits they have today (no running-sandbox or monthly core-hours cap, 1 Cloud
 *     Machine, and the personal Drive quota from DriveQuotaService).
 */

export const TEAM_SANDBOX_CORE_HOURS_PER_SEAT = 200;
export const TEAM_DRIVE_BYTES_PER_SEAT = 1024 ** 4; // 1 TiB = 1,099,511,627,776 bytes
export const TEAM_CLOUD_MACHINES_PER_SEAT = 1;
export const TEAM_RUNNING_SANDBOXES_PER_SEAT = 2;

/** Overage rate on the Team plan (src/web/src/pages/HomePage.tsx): $0.04 (4 USD cents) per sandbox core-hour. */
export const SANDBOX_OVERAGE_CENTS_PER_CORE_HOUR = 4;
/** 1000 millicores × 3,600,000 ms = 1 core-hour. */
export const MILLICORE_MS_PER_CORE_HOUR = 3_600_000_000;
/** 1 USD cent of spend cap = 0.25 core-hours = 900,000,000 millicore-ms (exact integer). */
export const MILLICORE_MS_PER_OVERAGE_CENT = MILLICORE_MS_PER_CORE_HOUR / SANDBOX_OVERAGE_CENTS_PER_CORE_HOUR;

/** Whether a team role takes a seat (§8.1): MEMBER, ADMIN and OWNER do; VIEWER takes none. */
export const roleTakesSeat = (role: AccountRole): boolean => role !== 'VIEWER';

/** Prisma filter for live members who take a seat in an account. */
export const SEATED_MEMBER_WHERE = {
  removedAt: null,
  role: { not: 'VIEWER' },
} as const satisfies Prisma.AccountMemberWhereInput;

/**
 * The effective seat count a team's allowances are computed from: `seats` when paid/configured, or at least 1 and as
 * many as the team's live seated members when nobody has set `Account.seats` yet (matching team-machines.ts).
 */
export function effectiveTeamSeats(seats: number | null | undefined, seatedMembers: number): number {
  return seats ?? Math.max(1, seatedMembers);
}

export interface ComputedAccountAllowances {
  /** Included monthly sandbox core-hours (200 × seats for TEAM; null for PERSONAL, which is uncapped today). */
  sandboxCoreHours: number | null;
  /** Maximum monthly sandbox core-hours including spend-cap overage (null for PERSONAL). */
  maxSandboxCoreHours: number | null;
  /** Pooled Drive storage limit in bytes (1 TiB × seats for TEAM unless admin-overridden; personal quota for PERSONAL). */
  driveBytes: number | null;
  /** Pooled Cloud Machines for the account (1 × seats for TEAM; 1 for PERSONAL). */
  cloudMachines: number;
  /** Pooled concurrently running Orbit Cloud sandboxes (2 × seats for TEAM; null for PERSONAL). */
  runningSandboxes: number | null;
}

export function computeAccountAllowances(input: {
  kind: AccountKind;
  plan?: AccountPlan;
  seats: number | null | undefined;
  seatedMembers: number;
  spendCapCents?: number | null;
  driveQuotaBytes: bigint | null;
  driveQuotaUnlimited: boolean;
  defaultPersonalDriveBytes: number | null;
}): ComputedAccountAllowances {
  if (input.kind === 'TEAM' || input.plan === 'TEAM') {
    const seats = effectiveTeamSeats(input.seats, input.seatedMembers);
    const sandboxCoreHours = TEAM_SANDBOX_CORE_HOURS_PER_SEAT * seats;
    const overageCoreHours = Math.max(0, input.spendCapCents ?? 0) / SANDBOX_OVERAGE_CENTS_PER_CORE_HOUR;
    const driveBytes = input.driveQuotaUnlimited
      ? null
      : input.driveQuotaBytes !== null
        ? Number(input.driveQuotaBytes)
        : TEAM_DRIVE_BYTES_PER_SEAT * seats;
    return {
      sandboxCoreHours,
      maxSandboxCoreHours: Math.round((sandboxCoreHours + overageCoreHours) * 1000) / 1000,
      driveBytes,
      cloudMachines: TEAM_CLOUD_MACHINES_PER_SEAT * seats,
      runningSandboxes: TEAM_RUNNING_SANDBOXES_PER_SEAT * seats,
    };
  }
  const driveBytes = input.driveQuotaUnlimited
    ? null
    : input.driveQuotaBytes !== null
      ? Number(input.driveQuotaBytes)
      : input.defaultPersonalDriveBytes;
  return {
    sandboxCoreHours: null,
    maxSandboxCoreHours: null,
    driveBytes,
    cloudMachines: 1,
    runningSandboxes: null,
  };
}
