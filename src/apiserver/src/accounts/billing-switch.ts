import { CanActivate, Injectable, Logger, NotFoundException } from '@nestjs/common';

/**
 * The billing switch: whether what an account may use follows the plan an administrator started for it
 * (docs/account-balance-design.md §9 step 1). Off by default: a self-hosted server has no billing. Read from the
 * environment, so a change takes effect when the apiserver restarts. Shaped after drive/drive-switch.ts.
 *
 *   ORBIT_BILLING_ENABLED absent, empty or `false`    off
 *   ORBIT_BILLING_ENABLED=true                         on
 *   anything else, `1`, `yes` and `on` included        off, and one warning in the log
 *
 * Off, seats and the spend cap are `Account.seats` and `Account.spendCapCents`, no billing row is written or counts, and the
 * routes that start and end a plan answer 404 BILLING_DISABLED. On, seats, plan and cap are those of the account's billing
 * records (billing.ts), and only an administrator sets them. Nothing is deleted when it is turned off or on.
 */
export const BILLING_ENABLED_ENV = 'ORBIT_BILLING_ENABLED';

/** The refusal code of an administrator's plan request while the switch is off (404). */
export const BILLING_DISABLED = 'BILLING_DISABLED';

export interface BillingSwitch {
  readonly enabled: boolean;
  /** What the environment said that could not be taken as written, or null. */
  readonly problem: string | null;
}

/** The table above, as a pure function of the variable's value. */
export function readBillingSwitch(value: string | undefined): BillingSwitch {
  const said = (value ?? '').trim().toLowerCase();
  if (said === 'true') return { enabled: true, problem: null };
  if (said === '' || said === 'false') return { enabled: false, problem: null };
  return { enabled: false, problem: `${BILLING_ENABLED_ENV}=${JSON.stringify(value)} is neither true nor false: billing is off` };
}

const log = new Logger('Billing');
let announced: string | undefined;

/** Whether this process bills, from its environment; a problem with the value is logged once. */
export function billingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const read = readBillingSwitch(env[BILLING_ENABLED_ENV]);
  if (read.problem && read.problem !== announced) {
    announced = read.problem;
    log.warn(read.problem);
  }
  return read.enabled;
}

/**
 * What the limits do while billing is on (docs/account-balance-design.md §5, billing-limits.ts). Read from the environment too.
 *
 *   ORBIT_BILLING_LIMITS absent, empty or `record`     each request that would be held or refused leaves a record, and goes on
 *   ORBIT_BILLING_LIMITS=enforce                       it is held or refused
 *   anything else                                      as `record`, and one warning in the log
 *
 * A team without a plan gets nothing under either. While billing is off this says nothing.
 */
export const BILLING_LIMITS_ENV = 'ORBIT_BILLING_LIMITS';

/** The table above, as a pure function of the variable's value. */
export function readBillingLimits(value: string | undefined): { enforced: boolean; problem: string | null } {
  const said = (value ?? '').trim().toLowerCase();
  if (said === 'enforce') return { enforced: true, problem: null };
  if (said === '' || said === 'record') return { enforced: false, problem: null };
  return { enforced: false, problem: `${BILLING_LIMITS_ENV}=${JSON.stringify(value)} is neither record nor enforce: limits are only recorded` };
}

let limitsAnnounced: string | undefined;

/** Whether this process holds and refuses what is over a limit, from its environment; a problem with the value is logged once. */
export function billingLimitsEnforced(env: NodeJS.ProcessEnv = process.env): boolean {
  const read = readBillingLimits(env[BILLING_LIMITS_ENV]);
  if (read.problem && read.problem !== limitsAnnounced) {
    limitsAnnounced = read.problem;
    log.warn(read.problem);
  }
  return read.enforced;
}

/** The administrator's plan routes, closed while the switch is off. Listed after the guards of the caller. */
@Injectable()
export class BillingEnabledGuard implements CanActivate {
  canActivate(): boolean {
    if (billingEnabled()) return true;
    throw new NotFoundException({
      code: BILLING_DISABLED,
      message: `Billing is not enabled on this Orbit server (${BILLING_ENABLED_ENV}), so nothing was changed.`,
    });
  }
}
