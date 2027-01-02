import { ConflictException } from '@nestjs/common';
import { FREE_REGISTERED_RUNNER_LIMIT } from '@orbit/shared';
import { type ManagedSandboxKind, type ManagedServiceState, Prisma } from '@prisma/client';

import { noPlanReason, PLAN_NOT_STARTED_REASON, planEnded, planNotStarted, type SandboxAllowanceHold, TEAM_RUNNING_SANDBOXES_PER_SEAT, teamTerms } from './allowances';
import { BILLED, currentPeriod, MILLICORE_MS_PER_CORE_HOUR, usagePeriod } from './billing';
import { availableBalance } from './billing-ledger';
import { billingEnabled, billingLimitsEnforced } from './billing-switch';
import { billedUsage } from './billing-usage';

/**
 * The limits a sandbox or a hosted service meets when it starts, while billing is on (docs/account-balance-design.md §5).
 * Everything that starts one asks `limitOf`, with the account's sandbox lock held (managed-sandbox-capacity.ts), so what
 * starts at the same moment is counted one after the other.
 *
 * Starting needs enough left for everything the account has running or starting, the new one included. What is left is
 * worked out by billing-usage.ts and billing-ledger.ts, and by nothing here.
 */

type Tx = Prisma.TransactionClient;

/** The cores a person's plan may have running at once, sandboxes and hosted services together. A team's is by its seats. */
const PLAN_RUNNING_CORES = { FREE: 2, PRO: 32 } as const;

/** What is asked for: a sandbox by its kind, more time for a running one, or a hosted service. */
type Asked = ManagedSandboxKind | 'MORE_TIME' | 'SERVICE';

/** How many minutes of everything that runs must be left. The kinds that lose their files when they stop need more. */
const ENOUGH_MINUTES: Record<Asked, number> = { LINUX: 10, WINDOWS: 30, ANDROID: 30, MACOS: 30, MORE_TIME: 10, SERVICE: 60 };

/** A service in one of these runs, or will by itself. One in CRASH_LOOP does while it has a next try. */
const SERVICE_RUNS: ManagedServiceState[] = ['AWAITING_SECRETS', 'PROVISIONING', 'DEPLOYING', 'QUEUED', 'RUNNING', 'STOPPING'];

export interface ComputeAsk {
  accountId: string;
  asked: Asked;
  /** Its millicores. */
  cpu: number;
  /** The sandbox or the service it is: its own row is never counted beside `cpu`. */
  sandboxId?: string;
  serviceId?: string;
  /** Whose run a sandbox's is, for the cap a team may set on them. */
  runActorId?: string | null;
  at: Date;
}

export interface ComputeLimit {
  reason: SandboxAllowanceHold | 'OVER_PLAN';
  /** With PLAN_NOT_STARTED, whether the team had a plan before. */
  planEnded?: boolean;
  /** What it needed and what was left, where that decided it. */
  neededMillicoreMs?: bigint;
  leftMillicoreMs?: bigint;
  /** With OVER_PLAN, the plan and the cores it may have running. */
  plan?: { name: 'Free' | 'Pro'; cores: number };
}

/** Why `ask` does not fit now, or null when it does. It writes nothing, and reads the clock from `ask` alone. */
export async function computeLimit(tx: Tx, ask: ComputeAsk): Promise<ComputeLimit | null> {
  const { accountId, at } = ask;
  const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { kind: true, ...BILLED } });
  const period = usagePeriod(account.kind, account.billing, at);
  if (!period || planNotStarted(account, at)) return { reason: 'PLAN_NOT_STARTED', planEnded: planEnded(account) };

  const team = account.kind === 'TEAM';
  const pro = currentPeriod(account.billing, at) !== null;
  const plan = team ? undefined : { name: pro ? 'Pro' as const : 'Free' as const, cores: PLAN_RUNNING_CORES[pro ? 'PRO' : 'FREE'] };
  const starts = ask.asked !== 'MORE_TIME';
  if (starts && plan && ask.cpu > plan.cores * 1000) return { reason: 'OVER_PLAN', plan };

  // A run row is written only once a sandbox is ready, so those still starting are counted from their own rows.
  const sandboxes = await tx.managedSandbox.findMany({
    where: { accountId, reservedPods: { gt: 0 }, allowanceHold: null, ...(ask.sandboxId ? { id: { not: ask.sandboxId } } : {}) },
    select: { cpu: true, runActorId: true },
  });
  const services = await tx.managedService.findMany({
    where: {
      accountId, deletedAt: null, ...(ask.serviceId ? { id: { not: ask.serviceId } } : {}),
      OR: [{ state: { in: SERVICE_RUNS } }, { state: 'CRASH_LOOP', nextRetryAt: { not: null } }],
    },
    select: { cpu: true },
  });
  const coresWith = (rows: { cpu: number }[]) => rows.reduce((sum, { cpu }) => sum + cpu, ask.cpu);
  const needs = (cores: number) => BigInt(cores) * BigInt(ENOUGH_MINUTES[ask.asked] * 60_000);
  const together = coresWith([...sandboxes, ...services]);

  if (team && ask.runActorId) {
    const left = await memberLeft(tx, accountId, ask.runActorId, at);
    const needed = needs(coresWith(sandboxes.filter(({ runActorId }) => runActorId === ask.runActorId)));
    if (left !== null && left < needed) return { reason: 'MEMBER_CAP', neededMillicoreMs: needed, leftMillicoreMs: left };
  }

  const { usage, extraMillicoreMs, extraStopsAt } = await availableBalance(tx, accountId, at);
  const { total } = usage ?? await billedUsage(tx, accountId, period, at);
  const left = period.includedMillicoreMs + extraMillicoreMs - total;
  const needed = needs(together);
  if (left < needed) {
    const reason = extraStopsAt === null ? 'CORE_HOURS' : extraStopsAt === 'CAP' ? 'SPEND_CAP' : 'BALANCE_EMPTY';
    return { reason, neededMillicoreMs: needed, leftMillicoreMs: left };
  }

  if (!starts) return null;
  if (plan) return together > plan.cores * 1000 ? { reason: 'RUNNING' } : null;
  const most = TEAM_RUNNING_SANDBOXES_PER_SEAT * teamTerms(account, 0, at).seats;
  return ask.asked !== 'SERVICE' && sandboxes.length >= most ? { reason: 'RUNNING' } : null;
}

/** What a member has left of the sandbox core-hours their team allows them in a UTC month, or null for no such cap. */
async function memberLeft(tx: Tx, accountId: string, userId: string, at: Date): Promise<bigint | null> {
  const member = await tx.accountMember.findUnique({
    where: { accountId_userId: { accountId, userId } }, select: { removedAt: true, sandboxCoreHoursCap: true },
  });
  if (!member || member.removedAt !== null || member.sandboxCoreHoursCap === null) return null;
  const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const runs = await tx.managedSandboxRun.findMany({
    where: { sandbox: { accountId }, actorId: userId, startedAt: { lt: at }, OR: [{ endedAt: null }, { endedAt: { gt: month } }] },
    select: { cpu: true, startedAt: true, endedAt: true },
  });
  const used = runs.reduce((sum, { cpu, startedAt, endedAt }) =>
    sum + BigInt(cpu) * BigInt(Math.max(0, Math.min((endedAt ?? at).getTime(), at.getTime()) - Math.max(startedAt.getTime(), month.getTime()))), 0n);
  return BigInt(member.sandboxCoreHoursCap) * BigInt(MILLICORE_MS_PER_CORE_HOUR) - used;
}

/**
 * What the caller must hold or refuse `ask` for, or null to go on. While limits are only recorded that is a team without a
 * plan alone: anything else leaves its record here, in the caller's transaction, and goes on. `recorded`: this request was
 * decided before, when it was asked for, so nothing is recorded again.
 */
export async function limitOf(tx: Tx, ask: ComputeAsk, recorded = false): Promise<ComputeLimit | null> {
  const limit = await computeLimit(tx, ask);
  if (!limit || limit.reason === 'PLAN_NOT_STARTED' || billingLimitsEnforced()) return limit;
  if (!recorded) {
    const service = ask.asked === 'SERVICE';
    const refused = service || ask.asked === 'MORE_TIME' || limit.reason === 'OVER_PLAN';
    await tx.billingLimitRecord.create({ data: {
      accountId: ask.accountId, asked: service || ask.asked === 'MORE_TIME' ? ask.asked : 'SANDBOX',
      sandboxId: ask.sandboxId, serviceId: ask.serviceId, outcome: refused ? 'REFUSED' : 'HELD', reason: limit.reason, cpu: ask.cpu,
      neededMillicoreMs: limit.neededMillicoreMs, leftMillicoreMs: limit.leftMillicoreMs,
    } });
  }
  return null;
}

// ---- words: why, and what an owner can do. An agent reads them too, so they name no amount (§2). ---------------------------------

const ADMINISTRATOR = 'an administrator of this Orbit server';

const WHY: Record<SandboxAllowanceHold, string> = {
  PLAN_NOT_STARTED: PLAN_NOT_STARTED_REASON,
  CORE_HOURS: "too little is left of the core-hours this account's plan includes",
  BALANCE_EMPTY: "too little is left of the core-hours this account's plan includes, and its balance is empty or too low to pay for more",
  SPEND_CAP: "too little is left of the core-hours this account's plan includes, and its extra usage is at its spend cap or too near it",
  MEMBER_CAP: 'too little is left of the sandbox core-hours this team allows the member it runs for in a month',
  RUNNING: 'with what this account runs already, it is more than its plan allows at once',
};

const REMEDY: Record<SandboxAllowanceHold, string> = {
  PLAN_NOT_STARTED: '',
  CORE_HOURS: `More come with its next period. Before then its owner can ask ${ADMINISTRATOR} for a larger plan, or for extra usage, which its balance pays for.`,
  BALANCE_EMPTY: `Its owner can ask ${ADMINISTRATOR} to add to the balance. More core-hours come with its next period.`,
  SPEND_CAP: `Its owner can ask ${ADMINISTRATOR} to raise the cap. More core-hours come with its next period.`,
  MEMBER_CAP: 'An owner of the team can raise that limit. It starts again with the next calendar month.',
  RUNNING: 'Free runs 2 cores in all and Pro 32, hosted services included, and a team 2 sandboxes for each seat. Stop one that is no longer '
    + `needed, or its owner can ask ${ADMINISTRATOR} for a larger plan or more seats.`,
};

/** Why something waits or was refused, as the middle of a sentence. `ended`: the plan that is missing had started once. */
export const limitReason = (reason: string, ended = false): string =>
  (reason === 'PLAN_NOT_STARTED' ? noPlanReason(ended) : WHY[reason as SandboxAllowanceHold]);

/** What an owner can do about it, in whole sentences. */
export const limitRemedy = (reason: string): string => REMEDY[reason as SandboxAllowanceHold];

/** The code of a refusal for a limit. Its `reason` says which. */
export const PLAN_LIMIT = 'PLAN_LIMIT';

/** `what` was refused for `limit`: "The sandbox was not started". `then` ends the answer. */
export function limitRefusal(limit: ComputeLimit, what: string, then = ''): ConflictException {
  const why = limit.plan
    ? `the ${limit.plan.name} plan never runs more than ${limit.plan.cores} cores at once. Ask for less cpu, or its owner can ask ${ADMINISTRATOR} for a larger plan.`
    : [`${limitReason(limit.reason, limit.planEnded)}.`, limitRemedy(limit.reason)].filter(Boolean).join(' ');
  return new ConflictException({ code: PLAN_LIMIT, reason: limit.reason, message: `${what}: ${why}${then && ` ${then}`}` });
}

/**
 * Serializes self-managed runner registrations of `ownerId` at rank 12 (`account`) while billing is on, so two
 * registrations racing for the 2nd slot on Free cannot both pass.
 */
export async function lockRegisteredRunnerAccount(tx: Tx, ownerId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${ownerId}::uuid FOR NO KEY UPDATE`;
}

/**
 * Checks whether a new self-managed runner (`!existing`) fits `ownerId`'s plan while billing is on. Pro and Team have no
 * limit; Free allows up to `FREE_REGISTERED_RUNNER_LIMIT` (2) registered self-managed machines. With `ORBIT_BILLING_LIMITS=enforce`,
 * throws `409 PLAN_LIMIT` (`reason: 'OVER_PLAN'`); with `record`, returns `true` so the caller records the decision in
 * `billing_limit_record` after creating the runner.
 */
export async function checkRegisteredRunnerLimit(tx: Tx, ownerId: string, at: Date = new Date()): Promise<boolean> {
  if (!billingEnabled()) return false;
  const account = await tx.account.findUniqueOrThrow({ where: { id: ownerId }, select: { kind: true, ...BILLED } });
  if (account.kind !== 'PERSONAL' || currentPeriod(account.billing, at) !== null) return false;
  const registered = await tx.runner.count({ where: { ownerId, managedRunner: { is: null } } });
  if (registered < FREE_REGISTERED_RUNNER_LIMIT) return false;
  if (billingLimitsEnforced()) {
    throw new ConflictException({
      code: PLAN_LIMIT,
      reason: 'OVER_PLAN',
      message: `The Free plan allows up to ${FREE_REGISTERED_RUNNER_LIMIT} registered machines. Remove one you no longer use, or ask ${ADMINISTRATOR} for the Pro plan.`,
    });
  }
  return true;
}

/** Records a 3rd+ self-managed machine registration on Free while limits are only recorded (`ORBIT_BILLING_LIMITS=record`). */
export async function recordRegisteredRunnerLimit(tx: Tx, accountId: string, runnerId: string): Promise<void> {
  await tx.billingLimitRecord.create({
    data: { accountId, asked: 'REGISTERED_RUNNER', runnerId, outcome: 'REFUSED', reason: 'OVER_PLAN', cpu: 0 },
  });
}
