/**
 * An account's billing as `GET /account/billing` answers it while the server has billing on
 * (docs/account-balance-design.md §6.5, §6.6). Everybody in the account reads the core-hours and what stops them. `money`
 * is on the answer of a team's OWNER and of a personal account's own person alone.
 */

/** Why extra usage or a start is not there now. Reasons name no amount. */
export type BillingHoldReason = 'RUNNING' | 'CORE_HOURS' | 'BALANCE_EMPTY' | 'SPEND_CAP' | 'MEMBER_CAP' | 'PLAN_NOT_STARTED';

/** The account has 30 minutes or less at its current rate, has nothing left, or is a team without a plan. */
export interface BillingLimitView {
  state: 'LOW' | 'EMPTY' | 'PLAN_NOT_STARTED';
  /** With LOW, how long what runs now can go on. */
  minutes: number | null;
  reason: BillingHoldReason;
  /** What an administrator of the server can change to help. */
  remedy: 'BALANCE' | 'CAP' | 'PLAN';
  /** With PLAN_NOT_STARTED, when the team had a plan before and it has ended. */
  planEnded?: true;
}

export interface BillingMoneyView {
  currency: 'USD' | 'CNY';
  /** A month of the plan, or of one seat of it. Null without a paid plan. */
  planPrice: number | null;
  /** An extra core-hour. Null for a team without a plan, which has none. */
  coreHourPrice: number | null;
  /** What this period's extra usage costs so far. */
  extraCost: number;
  /** The balance less the extra usage not charged yet. Below zero when more was used than paid for. */
  available: number;
  /** The most extra usage may cost in a period. Null for no cap. */
  spendCap: number | null;
}

export interface AccountBillingView {
  /** Null for a team without a plan. */
  plan: 'FREE' | 'PRO' | 'TEAM' | null;
  seats: number | null;
  /** The seats of the next period, where they are fewer. */
  nextSeats: number | null;
  /** Whether another period with core-hours follows this one: Free's always does. */
  renews: boolean;
  period: { startsAt: string; endsAt: string; includedCoreHours: number } | null;
  /** Used in the period, and the part of it beyond the included core-hours that is charged. */
  usedCoreHours: number;
  extraCoreHours: number;
  /** The part beyond them that is not: on Free, what was used before the account first had a balance. */
  unchargedCoreHours: number;
  limit: BillingLimitView | null;
  /** The sandboxes that wait on the account's plan, by why. */
  held: Array<{ reason: BillingHoldReason; sandboxes: number }>;
  /** The kinds of the sandboxes running now. */
  runningKinds: Array<'LINUX' | 'ANDROID' | 'WINDOWS' | 'MACOS'>;
  /** Absent for everybody but an owner. Null for an account that never had a plan or a balance. */
  money?: BillingMoneyView | null;
}

/** One change to the balance, as an owner reads it. */
export interface BillingEntryView {
  id: string;
  /** MODEL is a day's use of Orbit models (orbit-models-design.md §6.2). */
  kind: 'GRANT' | 'CHARGE' | 'ADJUSTMENT' | 'MODEL';
  /** The day it is for: a charge's is the day whose usage it is, not the one it was written on. */
  at: string;
  currency: 'USD' | 'CNY';
  /** Signed as it changes the balance. */
  amount: number;
  /** A charge's core-hours, below zero where it gives money back. */
  coreHours: number | null;
  /** Distinct sessions for a MODEL entry's UTC day, when known. */
  sessions?: number | null;
  /** What an administrator wrote with it. */
  reason: string | null;
}

/** One page of `GET /account/billing/entries`, newest first. */
export interface BillingEntryPage {
  entries: BillingEntryView[];
  /** The `before` of the next page, or null at the end. */
  nextBefore: string | null;
}

/** One open account's billing summary for Admin → Billing (`GET /admin/accounts/billing`). */
export interface AdminBillingAccountView {
  id: string;
  kind: 'PERSONAL' | 'TEAM';
  name: string;
  /** Email for a personal account; null for a team. */
  email: string | null;
  /** Null for a team whose plan has not started. */
  plan: 'FREE' | 'PRO' | 'TEAM' | null;
  /** Null when the account has never had billing records. */
  currency: 'USD' | 'CNY' | null;
  /** Available balance (usage not charged yet included, possibly below zero); null when the account has never had billing records. */
  available: number | null;
}

/** One balance entry as an administrator reads it (`GET /admin/accounts/:id/billing/entries`). */
export interface AdminBillingEntryView extends BillingEntryView {
  /** Name or email of the administrator who added it, if recorded. */
  actor: string | null;
}

export interface AdminBillingEntryPage {
  entries: AdminBillingEntryView[];
  nextBefore: string | null;
}
