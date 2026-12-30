import { ACCOUNT_DISABLED, MANAGED_RUNNER_NOT_ELIGIBLE, type ManagedRunnerReason } from '@orbit/shared';
import type { Prisma } from '@prisma/client';

import { planNotStarted, TEAM_PLAN_NOT_STARTED } from '../accounts/allowances';
import { BILLED } from '../accounts/billing';
import { billingEnabled } from '../accounts/billing-switch';
import { ACCOUNT_STATE, accountOff } from '../auth/disabled-accounts';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Who is given a managed runner: the one server-side decision both allocation entry points ask — a
 * sign-in (ManagedRunnerService.signedIn) and an explicit ensure — and that the status read reports
 * (docs/managed-runner-design.md, "Resource admission model supply and isolation").
 *
 * Asked only while the switch is on. Every account is eligible, which is what switching the feature
 * on means: the account owner decided on 2026-10-17 that a new deployment gives every account one,
 * those created by open sign-up included, accepting that a container shares the host's kernel
 * (docs/self-hosting.md, "Isolation and its limits"). A narrower rule would go here: a change to
 * `EVERY_ACCOUNT`, or another implementation provided under the token, and nowhere else. It reads
 * no configuration of its own.
 *
 * Whatever the rule says, an account an administrator has disabled is not eligible: the service asks
 * the rule through `enabledAccountsOnly`, and only about an account that is not disabled.
 */
export interface ManagedRunnerEligibility {
  eligible(ownerId: string): Promise<boolean>;
}

/** The DI token of the rule. Unprovided, ManagedRunnerService asks `EVERY_ACCOUNT`. */
export const MANAGED_RUNNER_ELIGIBILITY = Symbol('MANAGED_RUNNER_ELIGIBILITY');

/** The current rule: with the switch on, every account. */
export const EVERY_ACCOUNT: ManagedRunnerEligibility = { eligible: async () => true };

/**
 * Whether the account is off (`accountOff`): an administrator disabled it (docs/google-sign-in-design.md §5.5), its
 * person closed it, or it is a team that was deleted. Its runner is refused at every door then, so its managed runner is not given, started, woken
 * or kept running (docs/managed-runner-design.md, "Implementation record: disabled accounts"). One
 * read by the primary key; an account that is not there is not a disabled one.
 */
export async function ownerAccountDisabled(prisma: Pick<PrismaService, 'account'>, ownerId: string): Promise<boolean> {
  return accountOff(await prisma.account.findUnique({ where: { id: ownerId }, select: ACCOUNT_STATE }));
}

/**
 * The decision ManagedRunnerService asks: `rule`, about an account that is not disabled. A disabled
 * account is not eligible whatever the rule says, and the rule is not asked about it. `rule` is read
 * at each call, so a rule changed in place applies at once.
 */
export function enabledAccountsOnly(rule: ManagedRunnerEligibility, prisma: Pick<PrismaService, 'account'>): ManagedRunnerEligibility {
  return {
    eligible: async (ownerId) => {
      if (await ownerAccountDisabled(prisma, ownerId)) return false;
      return rule.eligible(ownerId);
    },
  };
}

export function managedRunnerNotEligibleReason(): ManagedRunnerReason {
  return {
    code: MANAGED_RUNNER_NOT_ELIGIBLE,
    message: 'This Orbit server does not give your account a managed runner. Your own runners are unaffected.',
    retryable: false,
  };
}

/** What a disabled owner's status says, and what each of its managed runner writes is refused with (403). */
export function managedRunnerAccountDisabledReason(): ManagedRunnerReason {
  return {
    code: ACCOUNT_DISABLED,
    message: 'This Orbit account is disabled, so its managed runner is not started or woken, and a running one is put to sleep with its data kept. An administrator can enable the account again.',
    retryable: false,
  };
}

/** Whether `ownerId` is a team that currently has no paid period while billing is on. */
export async function ownerPlanNotStarted(
  prisma: Pick<PrismaService, 'account'> | Pick<Prisma.TransactionClient, 'account'>,
  ownerId: string,
  at: Date = new Date(),
): Promise<boolean> {
  if (!billingEnabled()) return false;
  const account = await prisma.account.findUnique({ where: { id: ownerId }, select: { kind: true, ...BILLED } });
  return account !== null && planNotStarted(account, at);
}

/** What a team without a paid period reads on its existing Cloud Machine, and what wakes/actions are refused with (403). */
export function managedRunnerPlanNotStartedReason(ended = false): ManagedRunnerReason {
  return {
    code: TEAM_PLAN_NOT_STARTED,
    message: `This team's plan has ${ended ? 'ended' : 'not started'}, so its Cloud Machine is put to sleep with its disk and files kept and does not wake until an administrator starts a ${ended ? 'new ' : ''}plan. The team's own runners are unaffected.`,
    retryable: false,
  };
}
