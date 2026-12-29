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
