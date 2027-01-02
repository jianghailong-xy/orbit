/**
 * What Orbit's plans cost and include (docs/account-balance-design.md §3.1, src/web/src/pages/HomePage.tsx): the one
 * price and plan-limit list, for the homepage and for what an account is held to or charged. Each currency's prices are
 * set on their own, never converted from the other's.
 */

/** Whole millionths of the currency: a month of each plan (of one seat, for TEAM), Pro's and Team's first month, an extra core-hour. */
export const PRICE_LIST = {
  USD: { PRO: 15_000_000n, PRO_FIRST_MONTH: 1_000_000n, TEAM: 20_000_000n, TEAM_FIRST_MONTH: 1_000_000n, CORE_HOUR: 40_000n },
  CNY: { PRO: 99_000_000n, PRO_FIRST_MONTH: 1_000_000n, TEAM: 149_000_000n, TEAM_FIRST_MONTH: 1_000_000n, CORE_HOUR: 200_000n },
} as const;

/** At most this many Team first-month trials may be claimed per user account. */
export const TEAM_TRIAL_LIMIT_PER_ACCOUNT = 1;

/** The core-hours a month of each plan includes: of one seat, for TEAM. */
export const PLAN_CORE_HOURS = { FREE: 10, PRO: 100, TEAM: 200 } as const;

/** The most self-managed machines a Free account may have registered; Pro and Team have no limit. */
export const FREE_REGISTERED_RUNNER_LIMIT = 2;

/** Default Orbit Drive quota in bytes for personal plans while billing is on; Team is 1 TiB per seat. */
export const PLAN_DRIVE_BYTES = { FREE: 50 * 1024 ** 3, PRO: 500 * 1024 ** 3 } as const;

/** Default Cloud Machine sizes (CPU millicores and memory MiB; disk follows CPU at 128 GiB/core: 256 GiB, 512 GiB, 1 TiB). */
export const PLAN_CLOUD_MACHINE_SIZES = {
  FREE: { cpuMillis: 2000, memoryMiB: 4096 },
  PRO: { cpuMillis: 4000, memoryMiB: 8192 },
  TEAM_SEAT: { cpuMillis: 4000, memoryMiB: 8192 },
  TEAM_SHARED: { cpuMillis: 8000, memoryMiB: 16384 },
} as const;
