import { uuidToBase62 } from '@orbit/shared';
import type {
  BillingLimitState,
  ManagedSandbox,
  ManagedSandboxKind,
  ManagedService,
  ManagedServiceState,
  Prisma,
  PrismaClient,
} from '@prisma/client';

import { ACCOUNT_STATE, accountOff } from '../auth/disabled-accounts';
import { inSandboxAccount, isEphemeralSandbox } from '../managed-runners/managed-sandbox-capacity';
import { LIVE_ROUTE, SESSION_END_SELECT, sessionStopsSandbox } from '../managed-runners/sandbox-session-end';
import type { ServiceNotice } from '../managed-runners/service-lifecycle';
import { noPlanReason, planEnded, planNotStarted } from './allowances';
import { BILLED, type Billed, currentPeriod, type UsagePeriod, usagePeriod } from './billing';
import { type AvailableBalance, balanceBesideModels } from './billing-ledger';
import { limitReason, limitRemedy } from './billing-limits';
import { billingEnabled, billingLimitsEnforced } from './billing-switch';
import { type BilledUsage, billedUsage } from './billing-usage';

/**
 * Running compute against an account's plan and balance while billing is on (docs/account-balance-design.md §5):
 *   - 3 days or less left: hosted services warn the account's owners once for that crossing;
 *   - 30 minutes or less left: sandboxes warn the owners and the session once, and hosted services warn the owners once;
 *   - nothing left, or a team with no paid period: running sandboxes and hosted services stop with PLAN_LIMIT or
 *     PLAN_NOT_STARTED, and a team's Cloud Machines drain to sleep until a plan starts;
 *   - once at least 1 hour is left for all limit-stopped hosted services together (alongside anything already active),
 *     limit-stopped hosted services start again by themselves, while services stopped by an owner, an agent, settings or
 *     a crash stay stopped;
 *   - while limits are in record-only mode, the warnings and stops are recorded in `billing_limit_record` instead, and
 *     nothing is warned or stopped.
 *
 * What is left is always read from billing-usage.ts#billedUsage and billing-ledger.ts#availableBalance, under the
 * account's sandbox lock, so sweeps, starts and charges never disagree.
 */

export const BILLING_WARN_30M_MS = 30 * 60_000;
export const BILLING_WARN_3D_MS = 3 * 24 * 60 * 60_000;
export const BILLING_EMAIL_EVERY_MS = 24 * 60 * 60_000;
export const BILLING_EMAIL_MAX_WARN_STEPS = 3;
/** Minimum rise in `included + extra` (5 core-minutes) that re-arms daily emails, absorbing micro-level integer rounding. */
export const BILLING_EMAIL_REARM_EPSILON_MILLICORE_MS = 5n * 60_000n * 1000n;
export const BILLING_RESTART_SERVICE_MS = 60 * 60_000;

export type BillingStopReason = 'PLAN_LIMIT' | 'PLAN_NOT_STARTED';
export type BillingDepletionReason = 'CORE_HOURS' | 'BALANCE_EMPTY' | 'SPEND_CAP' | 'PLAN_NOT_STARTED';

export interface BillingEmailSnapshot {
  serviceNames: string[];
  linuxSandboxes: number;
  ephemeralCounts: Partial<Record<'MACOS' | 'WINDOWS' | 'ANDROID', number>>;
  /** On a stop: money held for Orbit models was still left. */
  heldForModels?: true;
}

export const LIMIT_STOPPED_SERVICE_REASONS: readonly BillingStopReason[] = ['PLAN_LIMIT', 'PLAN_NOT_STARTED'];

const SERVICE_ACTIVE_STATES: readonly ManagedServiceState[] = [
  'AWAITING_SECRETS', 'PROVISIONING', 'DEPLOYING', 'QUEUED', 'RUNNING', 'STOPPING',
];
export const SERVICE_STOPPABLE_STATES: readonly ManagedServiceState[] = ['PROVISIONING', 'DEPLOYING', 'QUEUED', 'RUNNING'];
const SANDBOX_STOPPABLE_STATES = [
  'RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'WAKING',
] as const;

type Tx = Prisma.TransactionClient;

export interface AccountReading {
  billing: Billed;
  /** Null for a team without a paid period, with `usage` and `balance`. */
  period: UsagePeriod | null;
  usage: BilledUsage | null;
  balance: AvailableBalance | null;
  unstarted: boolean;
  /** With `unstarted`, whether the team had a plan before. */
  planEnded: boolean;
  hasPeriod: boolean;
  leftMillicoreMs: bigint;
  /** The same before what is held for requests to Orbit models still running, which the daily emails do not count as spent. */
  unheldLeftMillicoreMs: bigint;
  rateCpu: number;
  serviceRateCpu: number;
  sandboxUsageLast24h: bigint | null;
  /** All it had for compute, whatever Orbit models took of it: it rises with money or hours, not when a hold ends. */
  allowanceCeilingMillicoreMs: bigint;
  /** Projected 72h demand: `serviceRateCpu * 72h + 3 * sandboxUsageLast24h`; null when `includeEmailForecast` was not asked. */
  demand72hMillicoreMs: bigint | null;
  depletionReason: BillingDepletionReason;
  stopReason: BillingStopReason;
  kind: 'PERSONAL' | 'TEAM';
  pro: boolean;
  disabled: boolean;
  servicesEnabled: boolean;
}

const EMPTY_STATE: Omit<BillingLimitState, 'accountId'> = {
  sandboxWarnedAt: null,
  sandboxWarnedCpu: null,
  sandboxStoppedAt: null,
  sandboxRecordedWarnedAt: null,
  sandboxRecordedWarnedCpu: null,
  sandboxRecordedStoppedAt: null,
  serviceWarned3dAt: null,
  serviceWarned3dCpu: null,
  serviceWarned30mAt: null,
  serviceWarned30mCpu: null,
  serviceStoppedAt: null,
  serviceRecordedWarned3dAt: null,
  serviceRecordedWarned3dCpu: null,
  serviceRecordedWarned30mAt: null,
  serviceRecordedWarned30mCpu: null,
  serviceRecordedStoppedAt: null,
  machineStoppedAt: null,
  emailCycle: 0,
  emailArmedAt: null,
  emailArmedCeiling: null,
  emailPeriodStartsAt: null,
  emailWarnedAt: null,
  emailWarnStep: null,
  emailStoppedAt: null,
};

/** Prisma filter for a team that has no active or renewing paid period as of `at` (matching billing.ts#currentPeriod). */
export function teamWithoutPlanWhere(at: Date): Prisma.AccountWhereInput {
  return {
    kind: 'TEAM',
    NOT: {
      billing: {
        periods: {
          some: {
            seats: { gt: 0 },
            OR: [{ endsAt: { gt: at } }, { renews: true }],
          },
        },
      },
    },
  };
}

/** Every live OWNER user id of `accountId`: the user themselves for a PERSONAL account, every live OWNER member for a TEAM (§6.5). */
export async function accountOwnerUserIds(
  client: Pick<PrismaClient, 'account' | 'accountMember'>,
  accountId: string,
): Promise<string[]> {
  const account = await client.account.findUnique({ where: { id: accountId }, select: { kind: true } });
  if (!account) return [];
  if (account.kind === 'PERSONAL') return [accountId];
  const owners = await client.accountMember.findMany({
    where: { accountId, removedAt: null, role: 'OWNER' },
    orderBy: { addedAt: 'asc' },
    select: { userId: true },
  });
  return owners.map(({ userId }) => userId);
}

function accountServicesOn(account: {
  kind: 'PERSONAL' | 'TEAM';
  preferences: Prisma.JsonValue;
  user: { preferences: Prisma.JsonValue } | null;
}): boolean {
  const raw = account.kind === 'TEAM' ? account.preferences : account.user?.preferences;
  return Boolean(raw && typeof raw === 'object' && !Array.isArray(raw) && (raw as Record<string, unknown>).servicesEnabled === true);
}

/** An account's plan, usage and balance as of `at`, with what is left of them. */
export async function readAccountBilling(
  tx: Tx,
  accountId: string,
  at: Date,
  options?: { includeEmailForecast?: boolean },
): Promise<AccountReading> {
  const account = await tx.account.findUniqueOrThrow({
    where: { id: accountId },
    select: {
      ...ACCOUNT_STATE,
      kind: true,
      preferences: true,
      user: { select: { disabledAt: true, closedAt: true, preferences: true } },
      ...BILLED,
    },
  });
  const disabled = accountOff(account) || (account.kind === 'PERSONAL' && !account.user);
  const servicesEnabled = accountServicesOn(account);
  const unstarted = planNotStarted(account, at);
  const period = usagePeriod(account.kind, account.billing, at);
  const pro = currentPeriod(account.billing, at) !== null;

  const openRunWhere = { startedAt: { lte: at }, OR: [{ endedAt: null }, { endedAt: { gt: at } }] };
  const since24h = new Date(at.getTime() - BILLING_EMAIL_EVERY_MS);
  const [sandboxRuns, recentSandboxRuns, serviceRuns] = await Promise.all([
    tx.managedSandboxRun.findMany({ where: { sandbox: { accountId }, ...openRunWhere }, select: { cpu: true } }),
    options?.includeEmailForecast
      ? tx.managedSandboxRun.findMany({
          where: { sandbox: { accountId }, startedAt: { lt: at }, OR: [{ endedAt: null }, { endedAt: { gt: since24h } }] },
          select: { cpu: true, startedAt: true, endedAt: true },
        })
      : Promise.resolve([] as Array<{ cpu: number; startedAt: Date; endedAt: Date | null }>),
    tx.managedServiceRun.findMany({ where: { service: { accountId }, ...openRunWhere }, select: { cpu: true } }),
  ]);
  const serviceRateCpu = serviceRuns.reduce((sum, { cpu }) => sum + cpu, 0);
  const rateCpu = sandboxRuns.reduce((sum, { cpu }) => sum + cpu, 0) + serviceRateCpu;
  let sandboxUsageLast24h: bigint | null = null;
  let demand72hMillicoreMs: bigint | null = null;
  if (options?.includeEmailForecast) {
    let sum24h = 0n;
    for (const { cpu, startedAt, endedAt } of recentSandboxRuns) {
      const from = Math.max(startedAt.getTime(), since24h.getTime());
      const to = Math.min((endedAt ?? at).getTime(), at.getTime());
      if (to > from) sum24h += BigInt(cpu) * BigInt(to - from);
    }
    sandboxUsageLast24h = sum24h;
    demand72hMillicoreMs = BigInt(serviceRateCpu) * BigInt(BILLING_WARN_3D_MS) + 3n * sum24h;
  }

  if (!period || unstarted) {
    return {
      billing: account.billing,
      period: null,
      usage: null,
      balance: null,
      unstarted: true,
      planEnded: planEnded(account),
      hasPeriod: false,
      leftMillicoreMs: 0n,
      unheldLeftMillicoreMs: 0n,
      rateCpu,
      serviceRateCpu,
      sandboxUsageLast24h,
      allowanceCeilingMillicoreMs: 0n,
      demand72hMillicoreMs,
      depletionReason: 'PLAN_NOT_STARTED',
      stopReason: 'PLAN_NOT_STARTED',
      kind: account.kind,
      pro,
      disabled,
      servicesEnabled,
    };
  }

  const { balance, unheldMillicoreMs, unusedMillicoreMs } = await balanceBesideModels(tx, accountId, at);
  const { extraMillicoreMs, extraStopsAt } = balance;
  const usage = balance.usage ?? await billedUsage(tx, accountId, period, at);
  const allowanceCeilingMillicoreMs = period.includedMillicoreMs + unusedMillicoreMs;
  const leftMillicoreMs = period.includedMillicoreMs + extraMillicoreMs - usage.total;
  const unheldLeftMillicoreMs = period.includedMillicoreMs + unheldMillicoreMs - usage.total;
  const depletionReason: BillingDepletionReason =
    extraStopsAt === null ? 'CORE_HOURS' : extraStopsAt === 'CAP' ? 'SPEND_CAP' : 'BALANCE_EMPTY';

  return {
    billing: account.billing,
    period,
    usage,
    balance,
    unstarted: false,
    planEnded: false,
    hasPeriod: true,
    leftMillicoreMs,
    unheldLeftMillicoreMs,
    rateCpu,
    serviceRateCpu,
    sandboxUsageLast24h,
    allowanceCeilingMillicoreMs,
    demand72hMillicoreMs,
    depletionReason,
    stopReason: 'PLAN_LIMIT',
    kind: account.kind,
    pro,
    disabled,
    servicesEnabled,
  };
}

function aboveThreshold(leftMillicoreMs: bigint, rateCpu: number, warnedCpu: number | null, windowMs: number): boolean {
  const effectiveCpu = rateCpu > 0 ? rateCpu : warnedCpu !== null && warnedCpu > 0 ? warnedCpu : 0;
  if (effectiveCpu <= 0) return false;
  return leftMillicoreMs > BigInt(effectiveCpu) * BigInt(windowMs);
}

/**
 * Whether the last stop email was sent while money held for Orbit models was still left, less than a day ago. That money
 * given back is no more balance, so the emails start again a day after it, or at once when money is added or a period begins.
 */
async function emailWaitsAfterStop(
  tx: Tx, accountId: string, { emailCycle, emailStoppedAt }: Pick<BillingLimitState, 'emailCycle' | 'emailStoppedAt'>, at: Date,
): Promise<boolean> {
  if (emailStoppedAt === null || at.getTime() - emailStoppedAt.getTime() >= BILLING_EMAIL_EVERY_MS) return false;
  const stop = await tx.billingNotice.findFirst({ where: { accountId, cycle: emailCycle, step: 0 }, select: { snapshot: true } });
  return (stop?.snapshot as BillingEmailSnapshot | undefined)?.heldForModels === true;
}

function resetCrossings(
  prev: Omit<BillingLimitState, 'accountId'>,
  reading: AccountReading,
  waitsAfterStop: boolean,
): Omit<BillingLimitState, 'accountId'> {
  if (reading.unstarted || reading.leftMillicoreMs <= 0n) return { ...prev };
  const next = {
    ...prev,
    sandboxStoppedAt: null,
    sandboxRecordedStoppedAt: null,
    serviceStoppedAt: null,
    serviceRecordedStoppedAt: null,
    machineStoppedAt: null,
  };
  if (next.sandboxWarnedAt && aboveThreshold(reading.leftMillicoreMs, reading.rateCpu, next.sandboxWarnedCpu, BILLING_WARN_30M_MS)) {
    next.sandboxWarnedAt = null;
    next.sandboxWarnedCpu = null;
  }
  if (
    next.sandboxRecordedWarnedAt
    && aboveThreshold(reading.leftMillicoreMs, reading.rateCpu, next.sandboxRecordedWarnedCpu, BILLING_WARN_30M_MS)
  ) {
    next.sandboxRecordedWarnedAt = null;
    next.sandboxRecordedWarnedCpu = null;
  }
  if (next.serviceWarned30mAt && aboveThreshold(reading.leftMillicoreMs, reading.rateCpu, next.serviceWarned30mCpu, BILLING_WARN_30M_MS)) {
    next.serviceWarned30mAt = null;
    next.serviceWarned30mCpu = null;
  }
  if (
    next.serviceRecordedWarned30mAt
    && aboveThreshold(reading.leftMillicoreMs, reading.rateCpu, next.serviceRecordedWarned30mCpu, BILLING_WARN_30M_MS)
  ) {
    next.serviceRecordedWarned30mAt = null;
    next.serviceRecordedWarned30mCpu = null;
  }
  if (next.serviceWarned3dAt && aboveThreshold(reading.leftMillicoreMs, reading.rateCpu, next.serviceWarned3dCpu, BILLING_WARN_3D_MS)) {
    next.serviceWarned3dAt = null;
    next.serviceWarned3dCpu = null;
  }
  if (
    next.serviceRecordedWarned3dAt
    && aboveThreshold(reading.leftMillicoreMs, reading.rateCpu, next.serviceRecordedWarned3dCpu, BILLING_WARN_3D_MS)
  ) {
    next.serviceRecordedWarned3dAt = null;
    next.serviceRecordedWarned3dCpu = null;
  }
  if (next.emailArmedAt !== null) {
    const newPeriod = reading.period !== null && (
      next.emailPeriodStartsAt === null
      || reading.period.startsAt.getTime() > next.emailPeriodStartsAt.getTime()
    );
    const recoveredFromStop = prev.emailStoppedAt !== null
      && !waitsAfterStop
      && reading.leftMillicoreMs > BILLING_EMAIL_REARM_EPSILON_MILLICORE_MS;
    const ceilingRose = reading.period !== null
      && next.emailArmedCeiling !== null
      && reading.allowanceCeilingMillicoreMs > next.emailArmedCeiling + BILLING_EMAIL_REARM_EPSILON_MILLICORE_MS;
    if (newPeriod || recoveredFromStop || ceilingRose) {
      const clearCooldown = newPeriod || prev.emailStoppedAt !== null;
      next.emailArmedAt = null;
      next.emailArmedCeiling = null;
      next.emailPeriodStartsAt = null;
      if (clearCooldown) next.emailWarnedAt = null;
      next.emailWarnStep = null;
      next.emailStoppedAt = null;
    }
  }
  return next;
}

function statesEqual(a: Omit<BillingLimitState, 'accountId'>, b: Omit<BillingLimitState, 'accountId'>): boolean {
  return a.sandboxWarnedAt?.getTime() === b.sandboxWarnedAt?.getTime()
    && a.sandboxWarnedCpu === b.sandboxWarnedCpu
    && a.sandboxStoppedAt?.getTime() === b.sandboxStoppedAt?.getTime()
    && a.sandboxRecordedWarnedAt?.getTime() === b.sandboxRecordedWarnedAt?.getTime()
    && a.sandboxRecordedWarnedCpu === b.sandboxRecordedWarnedCpu
    && a.sandboxRecordedStoppedAt?.getTime() === b.sandboxRecordedStoppedAt?.getTime()
    && a.serviceWarned3dAt?.getTime() === b.serviceWarned3dAt?.getTime()
    && a.serviceWarned3dCpu === b.serviceWarned3dCpu
    && a.serviceWarned30mAt?.getTime() === b.serviceWarned30mAt?.getTime()
    && a.serviceWarned30mCpu === b.serviceWarned30mCpu
    && a.serviceStoppedAt?.getTime() === b.serviceStoppedAt?.getTime()
    && a.serviceRecordedWarned3dAt?.getTime() === b.serviceRecordedWarned3dAt?.getTime()
    && a.serviceRecordedWarned3dCpu === b.serviceRecordedWarned3dCpu
    && a.serviceRecordedWarned30mAt?.getTime() === b.serviceRecordedWarned30mAt?.getTime()
    && a.serviceRecordedWarned30mCpu === b.serviceRecordedWarned30mCpu
    && a.serviceRecordedStoppedAt?.getTime() === b.serviceRecordedStoppedAt?.getTime()
    && a.machineStoppedAt?.getTime() === b.machineStoppedAt?.getTime()
    && a.emailCycle === b.emailCycle
    && a.emailArmedAt?.getTime() === b.emailArmedAt?.getTime()
    && a.emailArmedCeiling === b.emailArmedCeiling
    && a.emailPeriodStartsAt?.getTime() === b.emailPeriodStartsAt?.getTime()
    && a.emailWarnedAt?.getTime() === b.emailWarnedAt?.getTime()
    && a.emailWarnStep === b.emailWarnStep
    && a.emailStoppedAt?.getTime() === b.emailStoppedAt?.getTime();
}

// ---- words: agent-safe (no currency amounts, §2) and explicit about ephemeral file loss -------------------------------

export const remainingMinutes = (leftMillicoreMs: bigint, rateCpu: number): number =>
  Math.max(1, Math.ceil(Number(leftMillicoreMs) / (Math.max(1, rateCpu) * 60_000)));

export function spokenRemainingMinutes(leftMillicoreMs: bigint, rateCpu: number): string {
  const minutes = remainingMinutes(leftMillicoreMs, rateCpu);
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

function spokenRemainingSpan(leftMillicoreMs: bigint, rateCpu: number): string {
  const hours = Math.max(1, Math.round(Number(leftMillicoreMs) / (Math.max(1, rateCpu) * 3_600_000)));
  if (hours >= 48) {
    const days = Math.round(hours / 24);
    return days === 1 ? '1 day' : `${days} days`;
  }
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

/** Stored on `managed_sandbox.failure` right before a billing stop so `stoppedNotice` and `sandbox_list` tell the agent why. */
export function sandboxBillingStopDetail(reason: BillingDepletionReason, ended = false): string {
  if (reason === 'PLAN_NOT_STARTED') {
    return `T${noPlanReason(ended).slice(1)}.`;
  }
  if (reason === 'BALANCE_EMPTY') {
    return `Nothing is left of the core-hours this account's plan includes, and its balance cannot pay for more. ${limitRemedy('BALANCE_EMPTY')}`;
  }
  if (reason === 'SPEND_CAP') {
    return `Nothing is left of the core-hours this account's plan includes, and its extra usage has reached its spend cap. ${limitRemedy('SPEND_CAP')}`;
  }
  return `Nothing is left of the core-hours this account's plan includes. ${limitRemedy('CORE_HOURS')}`;
}

/** Session notice at <= 30 minutes left. For macOS, Windows and Android, explicitly states that its files will be lost. */
export function sandboxBillingWarningForSession(
  row: Pick<ManagedSandbox, 'id' | 'kind'>,
  leftMillicoreMs: bigint,
  rateCpu: number,
  reason: Exclude<BillingDepletionReason, 'PLAN_NOT_STARTED'>,
): string {
  const label = row.kind === 'ANDROID' ? 'Android sandbox'
    : row.kind === 'WINDOWS' ? 'Windows sandbox'
      : row.kind === 'MACOS' ? 'macOS sandbox'
        : 'Sandbox';
  const retention = isEphemeralSandbox(row.kind)
    ? 'When it stops at zero, its files will be lost.'
    : 'When it stops at zero, its files are kept and sandbox_wake can start it again once more hours are available.';
  return `${label} ${uuidToBase62(row.id)} has about ${spokenRemainingMinutes(leftMillicoreMs, rateCpu)} left at this account's current rate: `
    + `${limitReason(reason)}. ${retention} ${limitRemedy(reason)}`.trim();
}

/** Owner push notice at <= 30 minutes left for running sandboxes. */
export function sandboxBillingWarningForOwners(
  sandboxes: ReadonlyArray<Pick<ManagedSandbox, 'kind'>>,
  leftMillicoreMs: bigint,
  rateCpu: number,
  reason: Exclude<BillingDepletionReason, 'PLAN_NOT_STARTED'>,
): { title: string; message: string } {
  const mins = spokenRemainingMinutes(leftMillicoreMs, rateCpu);
  const hasEphemeral = sandboxes.some((s) => isEphemeralSandbox(s.kind));
  const hasLinux = sandboxes.some((s) => !isEphemeralSandbox(s.kind));
  const retention = hasEphemeral && hasLinux
    ? 'At zero, running sandboxes stop: Linux sandboxes keep their files, while macOS, Windows and Android sandboxes are discarded and their files will be lost.'
    : hasEphemeral
      ? 'At zero, it stops and its files will be lost.'
      : 'At zero, running sandboxes stop with their files kept.';
  return {
    title: 'Sandbox core-hours running low',
    message: `About ${mins} of compute are left at this account's current rate (${limitReason(reason)}). ${retention}`,
  };
}

/** Owner push notice when running sandboxes stop at zero or because the team has no plan. */
export function sandboxBillingStoppedForOwners(
  sandboxes: ReadonlyArray<Pick<ManagedSandbox, 'kind'>>,
  stopReason: BillingStopReason,
  depletionReason: BillingDepletionReason,
  ended = false,
): { title: string; message: string } {
  const hasEphemeral = sandboxes.some((s) => isEphemeralSandbox(s.kind));
  const hasLinux = sandboxes.some((s) => !isEphemeralSandbox(s.kind));
  const retention = hasEphemeral && hasLinux
    ? 'Linux sandboxes kept their files; macOS, Windows and Android sandboxes were discarded.'
    : hasEphemeral
      ? 'Its files were discarded on stop.'
      : 'Their files are kept for 30 days.';
  if (stopReason === 'PLAN_NOT_STARTED') {
    return {
      title: ended ? 'Sandboxes stopped: plan ended' : 'Sandboxes stopped: plan not started',
      message: `Running sandboxes stopped because ${noPlanReason(ended)}. ${retention}`,
    };
  }
  return {
    title: 'Sandboxes stopped: no core-hours left',
    message: `${sandboxBillingStopDetail(depletionReason)} ${retention}`,
  };
}

export function serviceBillingWarningNotice(
  services: ReadonlyArray<Pick<ManagedService, 'id' | 'name'>>,
  kind: 'USAGE_LOW' | 'USAGE_FORECAST',
  leftMillicoreMs: bigint,
  rateCpu: number,
  reason: Exclude<BillingDepletionReason, 'PLAN_NOT_STARTED'>,
): ServiceNotice {
  const lead = services.length === 1 ? services[0].name : `${services[0].name} and ${services.length - 1} more`;
  if (kind === 'USAGE_LOW') {
    const mins = spokenRemainingMinutes(leftMillicoreMs, rateCpu);
    return {
      serviceId: services[0].id,
      kind,
      title: `${lead}: 30 minutes or less left`,
      message: `About ${mins} of compute are left at this account's current rate (${limitReason(reason)}). At zero, hosted apps stop with their files kept and start again once an hour is available.`,
    };
  }
  const span = spokenRemainingSpan(leftMillicoreMs, rateCpu);
  return {
    serviceId: services[0].id,
    kind,
    title: `${lead}: core-hours run out within 3 days`,
    message: `At this account's current rate, core-hours are forecast to run out in about ${span} (${limitReason(reason)}). At zero, hosted apps stop with their files kept and start again once an hour is available.`,
  };
}

async function readAccountBillingEmailSnapshotInTx(
  tx: Tx,
  accountId: string,
  mode: 'WARN' | 'STOP',
): Promise<{ snapshot: BillingEmailSnapshot; hasTargets: boolean }> {
  const [sandboxRows, serviceRows] = await Promise.all([
    tx.managedSandbox.findMany({
      where: {
        accountId,
        OR: mode === 'STOP'
          ? [
              { state: { in: [...SANDBOX_STOPPABLE_STATES] } },
              { kind: { in: ['ANDROID', 'WINDOWS', 'MACOS'] }, state: 'STOPPING', stopReason: null },
            ]
          : [
              { state: { in: ['RUNNING', 'SEEDING'] } },
              { kind: { in: ['ANDROID', 'WINDOWS', 'MACOS'] }, state: 'STOPPING', stopReason: null },
            ],
      },
      include: {
        routes: LIVE_ROUTE,
        runsForSession: { select: SESSION_END_SELECT },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    tx.managedService.findMany({
      where: {
        accountId,
        deletedAt: null,
        state: mode === 'STOP' ? { in: [...SERVICE_STOPPABLE_STATES] } : 'RUNNING',
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { name: true },
    }),
  ]);
  const liveSandboxes = sandboxRows.filter((row) => !sessionStopsSandbox(row));
  let linuxSandboxes = 0;
  const ephemeralCounts: BillingEmailSnapshot['ephemeralCounts'] = {};
  for (const row of liveSandboxes) {
    if (row.kind === 'MACOS' || row.kind === 'WINDOWS' || row.kind === 'ANDROID') {
      ephemeralCounts[row.kind] = (ephemeralCounts[row.kind] ?? 0) + 1;
    } else {
      linuxSandboxes += 1;
    }
  }
  const serviceNames = serviceRows.map((s) => s.name);
  return {
    snapshot: { serviceNames, linuxSandboxes, ephemeralCounts },
    hasTargets: liveSandboxes.length > 0 || serviceNames.length > 0,
  };
}

/**
 * Decides and records an account-level 3-day daily warning (`kind = 'WARN'`, up to 3 steps 24h apart) or depletion stop
 * (`kind = 'STOP'`, step 0) row in `billing_notice` while enforced billing is on. Writes only `billing_notice` (FK to
 * `account`, rank 12) so the sweep transaction never touches `user` (rank 10); per-owner `email_outbox` fan-out runs in a
 * separate short transaction after commit.
 */
async function applyAccountBillingEmailInTx(
  tx: Tx,
  accountId: string,
  reading: AccountReading,
  next: Omit<BillingLimitState, 'accountId'>,
  at: Date,
): Promise<void> {
  if (!billingEnabled() || !billingLimitsEnforced() || reading.disabled) return;

  if (reading.unstarted || reading.leftMillicoreMs <= 0n) {
    if (next.emailStoppedAt !== null) return;
    const { snapshot, hasTargets } = await readAccountBillingEmailSnapshotInTx(tx, accountId, 'STOP');
    if (!hasTargets) return;
    let cycle = next.emailCycle;
    let armedAt = next.emailArmedAt;
    if (armedAt === null) {
      cycle += 1;
      armedAt = at;
      next.emailCycle = cycle;
      next.emailArmedAt = armedAt;
      next.emailArmedCeiling = reading.allowanceCeilingMillicoreMs;
      next.emailPeriodStartsAt = reading.period?.startsAt ?? null;
    }
    next.emailStoppedAt = at;
    await tx.billingNotice.create({
      data: {
        accountId,
        kind: 'STOP',
        cycle,
        armedAt,
        step: 0,
        depletionReason: reading.depletionReason,
        planEnded: reading.planEnded,
        forecastMs: null,
        snapshot: { ...snapshot, ...(reading.unheldLeftMillicoreMs > 0n && { heldForModels: true }) } as unknown as Prisma.InputJsonObject,
        createdAt: at,
      },
    });
    return;
  }

  const demand72h = reading.demand72hMillicoreMs;
  if (demand72h === null || demand72h <= 0n || reading.unheldLeftMillicoreMs > demand72h) return;
  if (next.emailStoppedAt !== null) return;
  const step = (next.emailWarnStep ?? 0) + 1;
  if (step > BILLING_EMAIL_MAX_WARN_STEPS) return;
  if (next.emailWarnedAt !== null && at.getTime() - next.emailWarnedAt.getTime() < BILLING_EMAIL_EVERY_MS) return;

  const { snapshot } = await readAccountBillingEmailSnapshotInTx(tx, accountId, 'WARN');
  const rawForecastMs = (reading.unheldLeftMillicoreMs * BigInt(BILLING_WARN_3D_MS)) / demand72h;
  const forecastMs = rawForecastMs > 0n ? rawForecastMs : 1n;
  let cycle = next.emailCycle;
  let armedAt = next.emailArmedAt;
  if (armedAt === null) {
    cycle += 1;
    armedAt = at;
    next.emailCycle = cycle;
    next.emailArmedAt = armedAt;
    next.emailArmedCeiling = reading.allowanceCeilingMillicoreMs;
    next.emailPeriodStartsAt = reading.period?.startsAt ?? null;
  }
  next.emailWarnedAt = at;
  next.emailWarnStep = step;
  await tx.billingNotice.create({
    data: {
      accountId,
      kind: 'WARN',
      cycle,
      armedAt,
      step,
      depletionReason: reading.depletionReason,
      planEnded: false,
      forecastMs,
      snapshot: snapshot as unknown as Prisma.InputJsonObject,
      createdAt: at,
    },
  });
}

// ---- sandbox sweep decision -------------------------------------------------------------------------------------------

export type SandboxSweepTarget = Pick<
  ManagedSandbox,
  'id' | 'accountId' | 'kind' | 'state' | 'cpu' | 'runsForSessionId' | 'createdBySessionId' | 'runStartedAt'
>;

export type SandboxBillingDecision =
  | {
      action: 'none';
      /** The enforced crossing the account is still in: what an earlier sweep could not tell of it still holds. */
      still?: 'warn' | 'stop';
      /** With `still: 'warn'`: its sandboxes that run, or are being reset in place. */
      sandboxes?: SandboxSweepTarget[];
    }
  | {
      action: 'warn';
      warnedAt: Date;
      sandboxes: SandboxSweepTarget[];
      leftMillicoreMs: bigint;
      rateCpu: number;
      depletionReason: Exclude<BillingDepletionReason, 'PLAN_NOT_STARTED'>;
    }
  | {
      action: 'stop';
      notifyOwners: boolean;
      sandboxes: SandboxSweepTarget[];
      stopReason: BillingStopReason;
      depletionReason: BillingDepletionReason;
      planEnded: boolean;
      failureDetail: string;
    };

async function applySandboxBillingInTx(
  tx: Tx,
  deploymentId: string,
  accountId: string,
  at: Date,
): Promise<SandboxBillingDecision> {
  const reading = await readAccountBilling(tx, accountId, at, { includeEmailForecast: true });
  if (reading.disabled) return { action: 'none' };

  const stored = await tx.billingLimitState.findUnique({ where: { accountId } });
  const before = stored ? { ...EMPTY_STATE, ...stored } : { ...EMPTY_STATE };
  const next = resetCrossings(before, reading, await emailWaitsAfterStop(tx, accountId, before, at));

  const candidates = await tx.managedSandbox.findMany({
    where: {
      accountId,
      deploymentId,
      OR: [
        { state: { in: [...SANDBOX_STOPPABLE_STATES] } },
        { kind: { in: ['ANDROID', 'WINDOWS', 'MACOS'] }, state: 'STOPPING', stopReason: null },
      ],
    },
    include: {
      routes: LIVE_ROUTE,
      runsForSession: { select: SESSION_END_SELECT },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const live = candidates.filter((row) => !sessionStopsSandbox(row));
  const running = live.filter((row) => row.state === 'RUNNING' || row.state === 'SEEDING' || row.state === 'STOPPING');

  let decision: SandboxBillingDecision = { action: 'none' };

  if (reading.unstarted || reading.leftMillicoreMs <= 0n) {
    if (live.length > 0) {
      if (billingLimitsEnforced()) {
        const firstStop = next.sandboxStoppedAt === null;
        next.sandboxStoppedAt = next.sandboxStoppedAt ?? at;
        next.sandboxRecordedStoppedAt = next.sandboxRecordedStoppedAt ?? at;
        decision = {
          action: 'stop',
          notifyOwners: firstStop,
          sandboxes: live,
          stopReason: reading.stopReason,
          depletionReason: reading.depletionReason,
          planEnded: reading.planEnded,
          failureDetail: sandboxBillingStopDetail(reading.depletionReason, reading.planEnded),
        };
      } else if (next.sandboxRecordedStoppedAt === null && next.sandboxStoppedAt === null) {
        next.sandboxRecordedStoppedAt = at;
        await tx.billingLimitRecord.createMany({
          data: live.map((row) => ({
            accountId,
            asked: 'SANDBOX',
            sandboxId: row.id,
            outcome: 'STOPPED',
            reason: reading.depletionReason,
            cpu: row.cpu,
            leftMillicoreMs: reading.unstarted ? null : reading.leftMillicoreMs,
          })),
        });
      }
    }
  } else if (
    running.length > 0
    && reading.rateCpu > 0
    && reading.leftMillicoreMs <= BigInt(reading.rateCpu) * BigInt(BILLING_WARN_30M_MS)
  ) {
    const depletionReason = reading.depletionReason as Exclude<BillingDepletionReason, 'PLAN_NOT_STARTED'>;
    const needed = BigInt(reading.rateCpu) * BigInt(BILLING_WARN_30M_MS);
    if (billingLimitsEnforced() && next.sandboxWarnedAt === null) {
      next.sandboxWarnedAt = at;
      next.sandboxWarnedCpu = reading.rateCpu;
      next.sandboxRecordedWarnedAt = next.sandboxRecordedWarnedAt ?? at;
      next.sandboxRecordedWarnedCpu = next.sandboxRecordedWarnedCpu ?? reading.rateCpu;
      decision = {
        action: 'warn',
        warnedAt: at,
        sandboxes: running,
        leftMillicoreMs: reading.leftMillicoreMs,
        rateCpu: reading.rateCpu,
        depletionReason,
      };
    } else if (!billingLimitsEnforced() && next.sandboxRecordedWarnedAt === null && next.sandboxWarnedAt === null) {
      next.sandboxRecordedWarnedAt = at;
      next.sandboxRecordedWarnedCpu = reading.rateCpu;
      await tx.billingLimitRecord.createMany({
        data: running.map((row) => ({
          accountId,
          asked: 'SANDBOX',
          sandboxId: row.id,
          outcome: 'WARNED',
          reason: depletionReason,
          cpu: row.cpu,
          neededMillicoreMs: needed,
          leftMillicoreMs: reading.leftMillicoreMs,
        })),
      });
    }
  }

  if (decision.action === 'none' && billingLimitsEnforced()) {
    if (reading.unstarted || reading.leftMillicoreMs <= 0n) {
      if (next.sandboxStoppedAt) decision = { action: 'none', still: 'stop' };
    } else if (next.sandboxWarnedAt) {
      // A reset takes a machine through the states of a start; a Linux sandbox in one of those had stopped.
      const sandboxes = live.filter((row) => isEphemeralSandbox(row.kind) || running.includes(row));
      if (sandboxes.length > 0) decision = { action: 'none', still: 'warn', sandboxes };
    }
  }

  await applyAccountBillingEmailInTx(tx, accountId, reading, next, at);

  if (!statesEqual(before, next)) {
    await tx.billingLimitState.upsert({
      where: { accountId },
      create: { accountId, ...next },
      update: next,
    });
  }
  return decision;
}

export function decideSandboxBilling(
  prisma: PrismaClient,
  deploymentId: string,
  accountId: string,
  at: Date,
): Promise<SandboxBillingDecision> {
  return inSandboxAccount(prisma, accountId, (tx) => applySandboxBillingInTx(tx, deploymentId, accountId, at));
}

async function clearSandboxBillingStoppedInTx(tx: Tx, accountId: string): Promise<void> {
  await tx.billingLimitState.updateMany({ where: { accountId }, data: { sandboxStoppedAt: null } });
}

/** Re-arms the owner stop notice if every sandbox stop in a pass threw before completing. */
export function clearSandboxBillingStoppedMark(prisma: PrismaClient, accountId: string): Promise<void> {
  return inSandboxAccount(prisma, accountId, (tx) => clearSandboxBillingStoppedInTx(tx, accountId));
}

// ---- hosted service sweep & auto-restart decisions --------------------------------------------------------------------

export type ServiceSweepTarget = Pick<ManagedService, 'id' | 'name' | 'cpu' | 'state'>;

export type ServiceBillingDecision =
  | { action: 'none' }
  | { action: 'stop'; serviceIds: string[]; stopReason: BillingStopReason }
  | {
      action: 'warn';
      kind: 'USAGE_LOW' | 'USAGE_FORECAST';
      services: ServiceSweepTarget[];
      leftMillicoreMs: bigint;
      rateCpu: number;
      depletionReason: Exclude<BillingDepletionReason, 'PLAN_NOT_STARTED'>;
    }
  | { action: 'restart'; serviceIds: string[] };

/**
 * Whether `accountId` currently has enough left (at least 1 hour for all of its limit-stopped hosted services and active
 * sandboxes/services together, within its plan's concurrent core ceiling) to automatically restart limit-stopped services.
 * Caller holds `lockSandboxAccount(tx, accountId)`.
 */
export async function canRestartLimitStoppedServicesInTx(
  tx: Tx,
  accountId: string,
  at: Date,
): Promise<boolean> {
  const reading = await readAccountBilling(tx, accountId, at);
  if (reading.disabled || !reading.servicesEnabled || reading.unstarted || !reading.hasPeriod || reading.leftMillicoreMs <= 0n) {
    return false;
  }
  const [activeSandboxes, activeServices, limitStoppedServices] = await Promise.all([
    tx.managedSandbox.findMany({
      where: { accountId, reservedPods: { gt: 0 }, allowanceHold: null },
      select: { cpu: true },
    }),
    tx.managedService.findMany({
      where: {
        accountId,
        deletedAt: null,
        OR: [
          { state: { in: [...SERVICE_ACTIVE_STATES] } },
          { state: 'CRASH_LOOP', nextRetryAt: { not: null } },
        ],
      },
      select: { cpu: true },
    }),
    tx.managedService.findMany({
      where: {
        accountId,
        deletedAt: null,
        state: 'STOPPED',
        stopReason: { in: [...LIMIT_STOPPED_SERVICE_REASONS] },
      },
      select: { cpu: true },
    }),
  ]);
  if (limitStoppedServices.length === 0) return false;
  const togetherCpu = [...activeSandboxes, ...activeServices, ...limitStoppedServices].reduce((sum, { cpu }) => sum + cpu, 0);
  return reading.leftMillicoreMs >= BigInt(togetherCpu) * BigInt(BILLING_RESTART_SERVICE_MS);
}

/** Forgets the crossings of `accountId` that are about its hosted services, so that billing on again meets them as new ones. */
export async function clearServiceBillingMarksInTx(tx: Tx, accountId: string): Promise<void> {
  await tx.billingLimitState.updateMany({
    where: { accountId },
    data: {
      serviceWarned3dAt: null, serviceWarned3dCpu: null, serviceWarned30mAt: null, serviceWarned30mCpu: null, serviceStoppedAt: null,
      serviceRecordedWarned3dAt: null, serviceRecordedWarned3dCpu: null, serviceRecordedWarned30mAt: null, serviceRecordedWarned30mCpu: null,
      serviceRecordedStoppedAt: null,
      emailArmedAt: null, emailArmedCeiling: null, emailPeriodStartsAt: null, emailWarnedAt: null, emailWarnStep: null, emailStoppedAt: null,
    },
  });
}

async function applyServiceBillingInTx(
  tx: Tx,
  deploymentId: string,
  accountId: string,
  servicesEnabledOnDeployment: boolean,
  at: Date,
): Promise<ServiceBillingDecision> {
  const reading = await readAccountBilling(tx, accountId, at, { includeEmailForecast: true });
  if (reading.disabled) return { action: 'none' };

  const stored = await tx.billingLimitState.findUnique({ where: { accountId } });
  const before = stored ? { ...EMPTY_STATE, ...stored } : { ...EMPTY_STATE };
  const next = resetCrossings(before, reading, await emailWaitsAfterStop(tx, accountId, before, at));

  const services = await tx.managedService.findMany({
    where: {
      accountId,
      deploymentId,
      deletedAt: null,
      OR: [
        { state: { in: [...SERVICE_STOPPABLE_STATES] } },
        { state: 'STOPPED', stopReason: { in: [...LIMIT_STOPPED_SERVICE_REASONS] } },
      ],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, cpu: true, state: true, stopReason: true },
  });
  const stoppable = services.filter((s) => SERVICE_STOPPABLE_STATES.includes(s.state));
  const running = stoppable.filter((s) => s.state === 'RUNNING');
  const limitStopped = services.filter((s) => s.state === 'STOPPED');

  let decision: ServiceBillingDecision = { action: 'none' };

  if (reading.unstarted || reading.leftMillicoreMs <= 0n) {
    if (stoppable.length > 0) {
      if (billingLimitsEnforced()) {
        next.serviceStoppedAt = next.serviceStoppedAt ?? at;
        next.serviceRecordedStoppedAt = next.serviceRecordedStoppedAt ?? at;
        decision = {
          action: 'stop',
          serviceIds: stoppable.map((s) => s.id),
          stopReason: reading.stopReason,
        };
      } else if (next.serviceRecordedStoppedAt === null && next.serviceStoppedAt === null) {
        next.serviceRecordedStoppedAt = at;
        await tx.billingLimitRecord.createMany({
          data: stoppable.map((s) => ({
            accountId,
            asked: 'SERVICE',
            serviceId: s.id,
            outcome: 'STOPPED',
            reason: reading.depletionReason,
            cpu: s.cpu,
            leftMillicoreMs: reading.unstarted ? null : reading.leftMillicoreMs,
          })),
        });
      }
    }
  } else {
    const depletionReason = reading.depletionReason as Exclude<BillingDepletionReason, 'PLAN_NOT_STARTED'>;
    const threshold30m = BigInt(reading.rateCpu) * BigInt(BILLING_WARN_30M_MS);
    const threshold3d = BigInt(reading.rateCpu) * BigInt(BILLING_WARN_3D_MS);

    if (running.length > 0 && reading.rateCpu > 0 && reading.leftMillicoreMs <= threshold30m) {
      if (billingLimitsEnforced() && next.serviceWarned30mAt === null) {
        next.serviceWarned30mAt = at;
        next.serviceWarned30mCpu = reading.rateCpu;
        next.serviceWarned3dAt = next.serviceWarned3dAt ?? at;
        next.serviceWarned3dCpu = next.serviceWarned3dCpu ?? reading.rateCpu;
        next.serviceRecordedWarned30mAt = next.serviceRecordedWarned30mAt ?? at;
        next.serviceRecordedWarned30mCpu = next.serviceRecordedWarned30mCpu ?? reading.rateCpu;
        next.serviceRecordedWarned3dAt = next.serviceRecordedWarned3dAt ?? at;
        next.serviceRecordedWarned3dCpu = next.serviceRecordedWarned3dCpu ?? reading.rateCpu;
        decision = {
          action: 'warn',
          kind: 'USAGE_LOW',
          services: running,
          leftMillicoreMs: reading.leftMillicoreMs,
          rateCpu: reading.rateCpu,
          depletionReason,
        };
      } else if (
        !billingLimitsEnforced()
        && next.serviceRecordedWarned30mAt === null
        && next.serviceWarned30mAt === null
      ) {
        next.serviceRecordedWarned30mAt = at;
        next.serviceRecordedWarned30mCpu = reading.rateCpu;
        next.serviceRecordedWarned3dAt = next.serviceRecordedWarned3dAt ?? at;
        next.serviceRecordedWarned3dCpu = next.serviceRecordedWarned3dCpu ?? reading.rateCpu;
        await tx.billingLimitRecord.createMany({
          data: running.map((s) => ({
            accountId,
            asked: 'SERVICE',
            serviceId: s.id,
            outcome: 'WARNED',
            reason: depletionReason,
            cpu: s.cpu,
            neededMillicoreMs: threshold30m,
            leftMillicoreMs: reading.leftMillicoreMs,
          })),
        });
      }
    } else if (
      running.length > 0
      && reading.rateCpu > 0
      && reading.leftMillicoreMs > threshold30m
      && reading.leftMillicoreMs <= threshold3d
    ) {
      if (billingLimitsEnforced() && next.serviceWarned3dAt === null) {
        next.serviceWarned3dAt = at;
        next.serviceWarned3dCpu = reading.rateCpu;
        next.serviceRecordedWarned3dAt = next.serviceRecordedWarned3dAt ?? at;
        next.serviceRecordedWarned3dCpu = next.serviceRecordedWarned3dCpu ?? reading.rateCpu;
        decision = {
          action: 'warn',
          kind: 'USAGE_FORECAST',
          services: running,
          leftMillicoreMs: reading.leftMillicoreMs,
          rateCpu: reading.rateCpu,
          depletionReason,
        };
      } else if (
        !billingLimitsEnforced()
        && next.serviceRecordedWarned3dAt === null
        && next.serviceWarned3dAt === null
      ) {
        next.serviceRecordedWarned3dAt = at;
        next.serviceRecordedWarned3dCpu = reading.rateCpu;
        await tx.billingLimitRecord.createMany({
          data: running.map((s) => ({
            accountId,
            asked: 'SERVICE',
            serviceId: s.id,
            outcome: 'WARNED_3D',
            reason: depletionReason,
            cpu: s.cpu,
            neededMillicoreMs: threshold3d,
            leftMillicoreMs: reading.leftMillicoreMs,
          })),
        });
      }
    } else if (
      servicesEnabledOnDeployment
      && limitStopped.length > 0
      && await canRestartLimitStoppedServicesInTx(tx, accountId, at)
    ) {
      decision = { action: 'restart', serviceIds: limitStopped.map((s) => s.id) };
    }
  }

  await applyAccountBillingEmailInTx(tx, accountId, reading, next, at);

  if (!statesEqual(before, next)) {
    await tx.billingLimitState.upsert({
      where: { accountId },
      create: { accountId, ...next },
      update: next,
    });
  }
  return decision;
}

export function decideServiceBilling(
  prisma: PrismaClient,
  deploymentId: string,
  accountId: string,
  servicesEnabledOnDeployment: boolean,
  at: Date,
): Promise<ServiceBillingDecision> {
  return inSandboxAccount(prisma, accountId, (tx) =>
    applyServiceBillingInTx(tx, deploymentId, accountId, servicesEnabledOnDeployment, at));
}

// ---- Cloud Machine record-only stop decision (teams without a paid period) --------------------------------------------

async function applyCloudMachineRecordInTx(
  tx: Tx,
  accountId: string,
  runnerId: string,
  cpu: number,
  at: Date,
): Promise<void> {
  const account = await tx.account.findUnique({ where: { id: accountId }, select: { kind: true, ...BILLED } });
  if (!account || account.kind !== 'TEAM') return;
  const unstarted = planNotStarted(account, at);
  const stored = await tx.billingLimitState.findUnique({ where: { accountId } });
  if (!unstarted) {
    if (stored?.machineStoppedAt) {
      await tx.billingLimitState.update({ where: { accountId }, data: { machineStoppedAt: null } });
    }
    return;
  }
  if (stored?.machineStoppedAt) return;
  await tx.billingLimitState.upsert({
    where: { accountId },
    create: { accountId, ...EMPTY_STATE, machineStoppedAt: at },
    update: { machineStoppedAt: at },
  });
  await tx.billingLimitRecord.create({
    data: {
      accountId,
      asked: 'CLOUD_MACHINE',
      runnerId,
      outcome: 'STOPPED',
      reason: 'PLAN_NOT_STARTED',
      cpu,
    },
  });
}

export function syncCloudMachineRecordOnly(
  prisma: PrismaClient,
  accountId: string,
  runnerId: string,
  cpu: number,
  at: Date,
): Promise<void> {
  return inSandboxAccount(prisma, accountId, (tx) => applyCloudMachineRecordInTx(tx, accountId, runnerId, cpu, at));
}
