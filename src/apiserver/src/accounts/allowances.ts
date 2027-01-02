import { ConflictException } from '@nestjs/common';
import { PLAN_CORE_HOURS, PLAN_DRIVE_BYTES } from '@orbit/shared';
import type { AccountKind, AccountPlan, AccountRole, Prisma, PrismaClient } from '@prisma/client';
import { type Billed, coreHoursOf, currentPeriod, MILLICORE_MS_PER_CORE_HOUR } from './billing';
import { billingEnabled } from './billing-switch';

/**
 * Team seats and computed pooled allowances (docs/team-design.md §8.1, src/web/src/pages/HomePage.tsx).
 *
 * A seat is a live member with role MEMBER, ADMIN or OWNER; a VIEWER and a session guest take none. Allowances are
 * computed from the plan and seats, never stored:
 *   - TEAM:
 *       sandboxCoreHours = 200 × seats (per UTC calendar month)
 *       driveBytes       = 1 TiB × seats (unless overridden by an administrator's Drive quota)
 *       cloudMachines    = 1 × seats + 1 (one per seat, plus the Team Cloud Machine, once the plan has started)
 *       runningSandboxes = null once started (0 while billing is on and the plan has not started)
 *     each one pooled number for the account. Overage above `sandboxCoreHours` is unlocked by the account's spend cap
 *     (`spendCapCents`, set only by an OWNER) at $0.04 (4 cents) per extra sandbox core-hour.
 *   - PERSONAL (FREE and PRO): keep the limits they have today (no running-sandbox or monthly core-hours cap, 1 Cloud
 *     Machine, and the personal Drive quota from DriveQuotaService).
 *
 * With billing on (billing-switch.ts) a team's seats, core-hours and cap are those of its paid period, and without one
 * every number above is 0 (`teamTerms`). An administrator's own Drive quota for the team still applies.
 */

export const TEAM_SANDBOX_CORE_HOURS_PER_SEAT = PLAN_CORE_HOURS.TEAM;
export const TEAM_DRIVE_BYTES_PER_SEAT = 1024 ** 4; // 1 TiB = 1,099,511,627,776 bytes
export const TEAM_CLOUD_MACHINES_PER_SEAT = 1;

/** Overage rate on the Team plan (src/web/src/pages/HomePage.tsx): $0.04 (4 USD cents) per sandbox core-hour. */
export const SANDBOX_OVERAGE_CENTS_PER_CORE_HOUR = 4;
export { MILLICORE_MS_PER_CORE_HOUR };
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

export const TEAM_SEATS_IN_USE = 'TEAM_SEATS_IN_USE';

/** 409 when fewer seats are asked for than members take. */
export function seatsInUse(seatedMembers: number, seats: number): ConflictException {
  return new ConflictException({
    code: TEAM_SEATS_IN_USE,
    seatsUsed: seatedMembers,
    message: `This team has ${seatedMembers} member${seatedMembers === 1 ? '' : 's'} taking seats; remove or change members to viewer before setting seats to ${seats}.`,
  });
}

/** What an account's plan is read from: its own columns while billing is off, and its billing records while it is on. */
export interface PlanOf {
  seats?: number | null;
  spendCapCents?: number | null;
  billing: Billed | undefined;
}

export interface TeamTerms {
  /** False only with billing on and no paid period: the team then has nothing of the Team plan. */
  started: boolean;
  /** What every pooled allowance is computed from. */
  seats: number;
  /** The members and invitations it may have in seats, or null for no limit. Fewer from the next period already count. */
  seatLimit: number | null;
  includedMillicoreMs: number;
  /** The extra usage its spend cap allows. With billing on it is also up to what is available (billing-ledger.ts). */
  extraMillicoreMs: number;
}

/**
 * What a team may use of the Team plan as of `at`: the one rule every limit reads. With billing on it is the team's paid
 * period, and nothing at all without one, whatever seats and members it has. What it can pay for beyond its core-hours is
 * asked of billing-ledger.ts#availableBalance, which reads its usage and its balance: a cap alone allows nothing there.
 */
export function teamTerms(team: PlanOf, seatedMembers: number, at: Date = new Date()): TeamTerms {
  if (!billingEnabled()) {
    const seats = effectiveTeamSeats(team.seats, seatedMembers);
    return {
      started: true,
      seats,
      seatLimit: team.seats ?? null,
      includedMillicoreMs: TEAM_SANDBOX_CORE_HOURS_PER_SEAT * seats * MILLICORE_MS_PER_CORE_HOUR,
      extraMillicoreMs: Math.max(0, team.spendCapCents ?? 0) * MILLICORE_MS_PER_OVERAGE_CENT,
    };
  }
  const period = currentPeriod(team.billing, at);
  if (!period?.seats) return { started: false, seats: 0, seatLimit: null, includedMillicoreMs: 0, extraMillicoreMs: 0 };
  return {
    started: true,
    seats: period.seats,
    seatLimit: period.nextSeats ?? period.seats,
    includedMillicoreMs: Number(period.includedMillicoreMs),
    extraMillicoreMs: Number(((team.billing?.spendCapMicros ?? 0n) * BigInt(MILLICORE_MS_PER_CORE_HOUR)) / period.coreHourPriceMicros),
  };
}

/** The code and the words of a refusal, or a wait, because a team has no paid period. */
export const TEAM_PLAN_NOT_STARTED = 'TEAM_PLAN_NOT_STARTED';
export const PLAN_NOT_STARTED_REASON = "this team's plan has not started, and an administrator of this Orbit server must start it";
export const PLAN_ENDED_REASON = "this team's plan has ended, and an administrator of this Orbit server must start a new one";

/** Why a team without a plan waits or is refused, as the middle of a sentence. The code is the same for both. */
export const noPlanReason = (ended: boolean): string => (ended ? PLAN_ENDED_REASON : PLAN_NOT_STARTED_REASON);

/** Whether an account without a plan now had one before, from the billing records already read. */
export const planEnded = ({ billing }: Pick<PlanOf, 'billing'>): boolean => (billing?.periods.length ?? 0) > 0;

/**
 * The same as of `at`, for something held or stopped for `reason`: a team that had a plan before then had lost it. Nothing
 * is read for another reason.
 */
export async function planEndedFor(
  db: Pick<PrismaClient, 'billingPeriod'> | Pick<Prisma.TransactionClient, 'billingPeriod'>, accountId: string, reason: string | null, at: Date = new Date(),
): Promise<boolean> {
  if (reason !== 'PLAN_NOT_STARTED') return false;
  return await db.billingPeriod.findFirst({ where: { billingAccount: { accountId }, startsAt: { lt: at } }, select: { id: true } }) !== null;
}

/** Why a sandbox waits on its account's or member's allowance rather than cluster room (§8.1, migrations 2433, 2500, 2502). */
export type SandboxAllowanceHold = 'RUNNING' | 'CORE_HOURS' | 'BALANCE_EMPTY' | 'SPEND_CAP' | 'MEMBER_CAP' | 'PLAN_NOT_STARTED';

/** Whether `account` is a team that has nothing of the Team plan now. */
export const planNotStarted = (account: PlanOf & { kind: AccountKind }, at?: Date): boolean =>
  account.kind === 'TEAM' && !teamTerms(account, 0, at).started;

export interface ComputedAccountAllowances {
  /** Included monthly sandbox core-hours (200 × seats for TEAM; null for PERSONAL, which is uncapped today). */
  sandboxCoreHours: number | null;
  /** Maximum monthly sandbox core-hours including spend-cap overage (null for PERSONAL). */
  maxSandboxCoreHours: number | null;
  /** Pooled Drive storage limit in bytes (1 TiB × seats for TEAM unless admin-overridden; personal quota for PERSONAL). */
  driveBytes: number | null;
  /** Pooled Cloud Machines for the account (seats + 1 for TEAM once started, 0 before; 1 for PERSONAL). */
  cloudMachines: number;
  /** Pooled concurrently running Orbit Cloud sandboxes (null once started: uncapped; 0 for a team with no started plan). */
  runningSandboxes: number | null;
}

export function computeAccountAllowances(input: {
  kind: AccountKind;
  plan?: AccountPlan;
  seats: number | null | undefined;
  seatedMembers: number;
  spendCapCents?: number | null;
  billing: Billed | undefined;
  /** With billing on, billing-ledger.ts#extraAllowed: the most extra usage its period may come to. */
  extraAllowed?: bigint;
  driveQuotaBytes: bigint | null;
  driveQuotaUnlimited: boolean;
  defaultPersonalDriveBytes: number | null;
}): ComputedAccountAllowances {
  if (input.kind === 'TEAM' || input.plan === 'TEAM') {
    const { started, seats, includedMillicoreMs, extraMillicoreMs } = teamTerms(input, input.seatedMembers);
    const driveBytes = input.driveQuotaUnlimited
      ? null
      : input.driveQuotaBytes !== null
        ? Number(input.driveQuotaBytes)
        : TEAM_DRIVE_BYTES_PER_SEAT * seats;
    return {
      sandboxCoreHours: coreHoursOf(includedMillicoreMs),
      maxSandboxCoreHours: coreHoursOf(includedMillicoreMs + Number(input.extraAllowed ?? extraMillicoreMs)),
      driveBytes,
      cloudMachines: started ? TEAM_CLOUD_MACHINES_PER_SEAT * seats + 1 : 0,
      runningSandboxes: started ? null : 0,
    };
  }
  const personalDefault = billingEnabled()
    ? (currentPeriod(input.billing, new Date())?.plan === 'PRO' ? PLAN_DRIVE_BYTES.PRO : PLAN_DRIVE_BYTES.FREE)
    : input.defaultPersonalDriveBytes;
  const driveBytes = input.driveQuotaUnlimited
    ? null
    : input.driveQuotaBytes !== null
      ? Number(input.driveQuotaBytes)
      : personalDefault;
  return {
    sandboxCoreHours: null,
    maxSandboxCoreHours: null,
    driveBytes,
    cloudMachines: 1,
    runningSandboxes: null,
  };
}
