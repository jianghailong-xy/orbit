/**
 * What Orbit's plans cost and include (docs/account-balance-design.md §3.1): the one price list, for the homepage and for
 * what an account is charged. Each currency's prices are set on their own, never converted from the other's.
 */

/** Whole millionths of the currency: a month of each plan (of one seat, for TEAM), Pro's first month, an extra core-hour. */
export const PRICE_LIST = {
  USD: { PRO: 15_000_000n, PRO_FIRST_MONTH: 1_000_000n, TEAM: 20_000_000n, CORE_HOUR: 40_000n },
  CNY: { PRO: 99_000_000n, PRO_FIRST_MONTH: 1_000_000n, TEAM: 149_000_000n, CORE_HOUR: 200_000n },
} as const;

/** The core-hours a month of each plan includes: of one seat, for TEAM. */
export const PLAN_CORE_HOURS = { FREE: 10, PRO: 100, TEAM: 200 } as const;
