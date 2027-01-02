import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy, Optional } from '@nestjs/common';
import { type AccountKind, type BillingCurrency, Prisma } from '@prisma/client';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { DriveQuotaService } from '../drive/drive-quota.service';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { wakeAllowanceHeldSandboxes } from '../managed-runners/managed-sandbox-capacity';
import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { planEnded, SEATED_MEMBER_WHERE, seatsInUse, TEAM_PLAN_NOT_STARTED } from './allowances';
import {
  addedSeatMillicoreMs, BILLED, type Billed, billingView, type BillingView, MICROS, type PaidPlan, type Period, periodFrom,
} from './billing';
import { availableBalance, chargeDuePeriod, chargeNow, openFreePeriod, renewPeriods } from './billing-ledger';
import { billingEnabled } from './billing-switch';

type Tx = Prisma.TransactionClient;

export const PLAN_ALREADY_STARTED = 'PLAN_ALREADY_STARTED';
export const PLAN_NOT_STARTED = 'PLAN_NOT_STARTED';
export const PLAN_NOT_FOR_ACCOUNT = 'PLAN_NOT_FOR_ACCOUNT';
export const PLAN_SEATS_REQUIRED = 'PLAN_SEATS_REQUIRED';
export const BALANCE_CURRENCY = 'BALANCE_CURRENCY';
export const BALANCE_NOT_EMPTY = 'BALANCE_NOT_EMPTY';

/**
 * How often periods that ended, and days that were not charged, are looked for. A renewal that is late reads as written
 * (billing.ts#periodAt), and usage that is not charged yet is off what is available (billing-ledger.ts).
 */
const RUN_EVERY_MS = 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60 * 1000;

/** A job that was off for a month has a charge to write for each day of it. */
const CHARGE_TRANSACTION = { timeout: 60_000, maxWait: 10_000 };

/** What an administrator is answered after changing a balance, in the account's currency. */
export interface BalanceView {
  /** The entry this request wrote. */
  entryId: string;
  currency: BillingCurrency;
  balance: number;
  /** The balance less the extra usage not charged yet. */
  available: number;
}

/** An account under its lock, with its billing records brought up to now. */
interface Locked {
  id: string;
  kind: AccountKind;
  seatedMembers: number;
  billing: Billed;
  /** When it was read: under the lock, so not before what another change wrote. */
  at: Date;
  /** The paid period `at` is in, or null: one of Free is no plan. */
  period: Period | null;
}

/**
 * What an administrator does to an account's plan and balance while billing is on, the renewal of the periods they started
 * and the charges for extra usage (docs/account-balance-design.md §3, §4, §6.1; billing-ledger.ts). Every write takes the
 * account's row first (rank 12, common/lock-order.ts) and reads its period again under it, and (account, period start) is
 * unique, so two at once make one period. Each change is recorded in Activity with the administrator who made it; a renewal
 * and a charge are nobody's and are not recorded.
 */
@Injectable()
export class BillingService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(BillingService.name);
  private first?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<unknown>;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly driveQuota?: DriveQuotaService,
    /** Which process renews and charges. `@Optional()` for a spec that calls `renewDue` and `chargeDue` itself. */
    @Optional() private readonly leader?: ControlPlaneLeader,
    @Optional() @Inject(MANAGED_RUNNER_RUNTIME) private readonly managedRuntime?: ManagedRunnerRuntime | null,
  ) {}

  onApplicationBootstrap(): void {
    if (!billingEnabled()) return;
    this.first = setTimeout(() => this.tick(), FIRST_RUN_DELAY_MS);
    this.timer = setInterval(() => this.tick(), RUN_EVERY_MS);
    this.first.unref();
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearTimeout(this.first);
    clearInterval(this.timer);
    await this.running;
  }

  private tick(): void {
    if ((this.leader && !this.leader.leads()) || this.running) return;
    this.running = this.renewDue()
      .then(() => this.chargeDue())
      .catch((error) => this.log.error(`the renewal of plans and the charges stopped and are tried again in an hour: ${(error as Error)?.message}`))
      .finally(() => {
        this.running = undefined;
      });
  }

  /**
   * Writes the next period of every plan whose period ended by `at`, and of every person on Free who has had a balance, but of
   * no account that was closed. Somebody on Free with a balance and no period yet, which a release before 2027 gave them, is in
   * one from `at` on.
   */
  async renewDue(at: Date = new Date()): Promise<void> {
    const due = await this.prisma.billingAccount.findMany({
      where: {
        OR: [
          { account: OPEN, periods: { some: { renews: true, endsAt: { lte: at } } } },
          { account: { ...OPEN, kind: 'PERSONAL' }, periods: { none: { endsAt: { gt: at } } }, entries: { some: { amountMicros: { gt: 0n } } } },
        ],
      },
      select: { accountId: true },
    });
    for (const { accountId: id } of due) {
      const accountId = id!;
      try {
        await withTransactionRetry(this.prisma, async (tx) => {
          await this.lock(tx, accountId, at);
          await openFreePeriod(tx, accountId, at);
        }, loggedRetry(this.log, 'billing.renew'));
      } catch (error) {
        // Closed meanwhile, or a failure of this account's alone: the others are renewed all the same.
        if (!(error instanceof NotFoundException)) this.log.error(`account ${accountId}: its plan was not renewed: ${(error as Error).message}`);
      }
    }
  }

  /**
   * Charges every period not closed for what is due at `at` (billing-ledger.ts#chargeDuePeriod), the oldest first and a closed
   * account's too: its runs are there until it is erased.
   */
  async chargeDue(at: Date = new Date()): Promise<void> {
    if (!billingEnabled()) return;
    const open = await this.prisma.billingPeriod.findMany({
      where: { closedAt: null, startsAt: { lt: at }, billingAccount: { accountId: { not: null } } },
      orderBy: { startsAt: 'asc' },
      select: { id: true, billingAccount: { select: { accountId: true } } },
    });
    for (const { id, billingAccount } of open) {
      const accountId = billingAccount.accountId!;
      try {
        await withTransactionRetry(this.prisma, async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${accountId}::uuid FOR NO KEY UPDATE`;
          await chargeDuePeriod(tx, accountId, id, at);
        }, { ...loggedRetry(this.log, 'billing.charge'), transaction: CHARGE_TRANSACTION });
      } catch (error) {
        // This period's alone: the others are charged all the same.
        this.log.error(`account ${accountId}: its extra usage was not charged and is tried again in an hour: ${(error as Error).message}`);
      }
    }
  }

  startPlan(accountId: string, adminId: string, plan: PaidPlan, seats: number | null, currency: BillingCurrency): Promise<BillingView> {
    return this.changePlan(accountId, (tx, account) => this.start(tx, account, adminId, { plan, seats, currency }));
  }

  endPlan(accountId: string, adminId: string): Promise<BillingView> {
    return this.changePlan(accountId, (tx, account) => this.end(tx, account, adminId));
  }

  setSeats(accountId: string, adminId: string, seats: number): Promise<BillingView> {
    return this.changePlan(accountId, (tx, account) => this.seat(tx, account, adminId, seats));
  }

  setSpendCap(accountId: string, adminId: string, spendCap: number | null): Promise<BillingView> {
    return this.changePlan(accountId, (tx, account) => this.cap(tx, account, adminId, spendCap));
  }

  /** Gives an account a free amount. */
  grant(accountId: string, adminId: string, amount: number, currency: BillingCurrency, reason: string): Promise<BalanceView> {
    return this.change(accountId, (tx, account) => this.enter(tx, account, adminId, { kind: 'GRANT', amount, currency, reason }));
  }

  /** Corrects a balance, up or down. */
  adjust(accountId: string, adminId: string, amount: number, currency: BillingCurrency, reason: string): Promise<BalanceView> {
    return this.change(accountId, (tx, account) => this.enter(tx, account, adminId, { kind: 'ADJUSTMENT', amount, currency, reason }));
  }

  // What each writes under the account's lock. Each answers whether an allowance went up.

  /**
   * The plan starts now, and Free's period ends, charged up to now at its own terms. A currency other than the account's starts
   * it over with no cap: the cap was an amount in the old one. So was the balance, which an administrator therefore brings to 0
   * first (§3.1).
   */
  private async start(
    tx: Tx, account: Locked, adminId: string, { plan, seats, currency }: { plan: PaidPlan; seats: number | null; currency: BillingCurrency },
  ): Promise<boolean> {
    if ((plan === 'TEAM') !== (account.kind === 'TEAM')) {
      throw new ConflictException({
        code: PLAN_NOT_FOR_ACCOUNT, message: plan === 'TEAM' ? 'The Team plan is for a team, not a personal account.' : 'The Pro plan is for a personal account, not a team.',
      });
    }
    if ((plan === 'TEAM') !== (seats !== null)) {
      throw new BadRequestException({ code: PLAN_SEATS_REQUIRED, message: 'The Team plan is started with a number of seats, and the Pro plan with none.' });
    }
    if (account.period) throw new ConflictException({ code: PLAN_ALREADY_STARTED, message: "This account's plan has already started. Change its seats, or end it first." });
    if (seats !== null && seats < account.seatedMembers) throw seatsInUse(account.seatedMembers, seats);
    await chargeNow(tx, account.id, account.at);
    if (account.billing && account.billing.currency !== currency) {
      const { balanceMicros, availableMicros } = await availableBalance(tx, account.id, account.at);
      if (balanceMicros !== 0n || availableMicros !== 0n) {
        throw new ConflictException({
          code: BALANCE_NOT_EMPTY,
          message: balanceMicros === 0n
            ? `A run of this account's last plan was corrected, and what that changes is charged 72 hours after the plan ended. Start a plan in ${currency} after that.`
            : `This account's balance is ${Number(balanceMicros) / MICROS} ${account.billing.currency}. Adjust it to 0 before starting a plan in ${currency}.`,
        });
      }
    }
    const { id: billingAccountId } = !account.billing
      ? await tx.billingAccount.create({ data: { accountId: account.id, currency }, select: { id: true } })
      : account.billing.currency === currency ? account.billing
        : await tx.billingAccount.update({ where: { id: account.billing.id }, data: { currency, spendCapMicros: null }, select: { id: true } });
    // No paid period is under way, so this is Free's, where there is one.
    await tx.billingPeriod.updateMany({ where: { billingAccountId, endsAt: { gt: account.at } }, data: { endsAt: account.at } });
    await tx.billingPeriod.create({
      data: { billingAccountId, ...periodFrom({ plan, seats, currency, anchorDay: account.at.getUTCDate() }, account.at) },
    });
    await this.record(tx, account, adminId, 'plan_started', { plan, seats, currency });
    return true;
  }

  /** The plan ends now: the account has what it has without one from this moment, and a person's balance goes on paying on Free. */
  private async end(tx: Tx, account: Locked, adminId: string): Promise<boolean> {
    const period = started(account);
    await chargeNow(tx, account.id, account.at);
    await tx.billingPeriod.update({ where: { id: period.id }, data: { endsAt: account.at, renews: false, nextSeats: null } });
    await openFreePeriod(tx, account.id, account.at);
    await this.record(tx, account, adminId, 'plan_ended', { plan: period.plan });
    return false;
  }

  /** A team's seats: more at once, with core-hours for what is left of the period, and fewer from the next one. */
  private async seat(tx: Tx, account: Locked, adminId: string, seats: number): Promise<boolean> {
    if (account.kind !== 'TEAM') throw notFound();
    const period = started(account);
    const now = period.seats!;
    if (seats < account.seatedMembers) throw seatsInUse(account.seatedMembers, seats);
    const nextSeats = seats < now ? seats : null;
    if (seats <= now && nextSeats === period.nextSeats) return false;
    await chargeNow(tx, account.id, account.at);
    await tx.billingPeriod.update({
      where: { id: period.id },
      data: {
        nextSeats,
        ...(seats > now ? { seats, includedMillicoreMs: period.includedMillicoreMs + addedSeatMillicoreMs(period, seats - now, account.at) } : {}),
      },
    });
    await this.record(tx, account, adminId, 'seats_changed', {
      previousSeats: seats > now ? now : period.nextSeats ?? now, seats, ...(nextSeats === null ? {} : { fromNextPeriod: true }),
    });
    return seats > now;
  }

  /**
   * The most extra usage may cost in each period, in the account's currency; null for no cap, up to what is available. A team
   * needs a plan for one, and a person only the currency that a plan or a first amount gave them.
   */
  private async cap(tx: Tx, account: Locked, adminId: string, spendCap: number | null): Promise<boolean> {
    if (account.kind === 'TEAM') started(account);
    else if (!account.billing) {
      throw new ConflictException({ code: PLAN_NOT_STARTED, message: 'This account has no plan and never had a balance, so its cap has no currency. Grant it an amount or start a plan first.' });
    }
    const before = account.billing!;
    const spendCapMicros = spendCap === null ? null : BigInt(Math.round(spendCap * 100)) * BigInt(MICROS / 100);
    if (before.spendCapMicros === spendCapMicros) return false;
    await tx.billingAccount.update({ where: { id: before.id }, data: { spendCapMicros } });
    await this.record(tx, account, adminId, 'spend_cap_changed', { spendCap, currency: before.currency });
    return before.spendCapMicros !== null && (spendCapMicros === null || spendCapMicros > before.spendCapMicros);
  }

  /**
   * One entry of the balance by an administrator, who names the currency they mean: another than the account's is refused. An
   * account that never had a plan is billed in it from now on. A person's first balance opens Free's period, which it pays for.
   */
  private async enter(
    tx: Tx, account: Locked, actorId: string,
    { kind, amount, currency, reason }: { kind: 'GRANT' | 'ADJUSTMENT'; amount: number; currency: BillingCurrency; reason: string },
  ): Promise<{ raised: boolean; view: BalanceView }> {
    const amountMicros = BigInt(Math.round(amount * MICROS));
    if (account.billing && account.billing.currency !== currency) {
      throw new ConflictException({ code: BALANCE_CURRENCY, message: `This account's balance is in ${account.billing.currency}, not ${currency}.` });
    }
    const { id: billingAccountId } = account.billing
      ?? await tx.billingAccount.create({ data: { accountId: account.id, currency }, select: { id: true } });
    const { id: entryId } = await tx.billingEntry.create({
      data: { billingAccountId, kind, amountMicros, currency, reason, actorId }, select: { id: true },
    });
    await openFreePeriod(tx, account.id, account.at);
    await this.record(tx, account, actorId, kind === 'GRANT' ? 'balance_granted' : 'balance_adjusted', { entryId, amount, currency, reason });
    const { balanceMicros, availableMicros } = await availableBalance(tx, account.id, account.at);
    return {
      raised: amountMicros > 0n,
      view: { entryId, currency, balance: Number(balanceMicros) / MICROS, available: Number(availableMicros) / MICROS },
    };
  }

  private changePlan(accountId: string, write: (tx: Tx, account: Locked) => Promise<boolean>): Promise<BillingView> {
    return this.change(accountId, async (tx, account) => {
      const raised = await write(tx, account);
      const { billing } = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: BILLED });
      return { raised, view: billingView(account.kind, billing, account.at) };
    });
  }

  /** One change under the account's lock. `write` says whether an allowance went up, which wakes what waits for one. */
  private async change<View>(accountId: string, write: (tx: Tx, account: Locked) => Promise<{ raised: boolean; view: View }>): Promise<View> {
    const { raised, view } = await withTransactionRetry(this.prisma, async (tx) => write(tx, await this.lock(tx, accountId)),
      { ...loggedRetry(this.log, 'billing.change'), transaction: CHARGE_TRANSACTION });
    this.driveQuota?.forget(accountId);
    if (this.managedRuntime?.available) this.managedRuntime.worker.kick();
    if (raised) await wakeAllowanceHeldSandboxes(this.prisma, accountId);
    return view;
  }

  /** The account, locked, with every period that is due written. 404 for one that is gone or closed. */
  private async lock(tx: Tx, accountId: string, asOf?: Date): Promise<Locked> {
    await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${accountId}::uuid FOR NO KEY UPDATE`;
    const at = asOf ?? new Date();
    const account = await tx.account.findFirst({
      where: { id: accountId, ...OPEN },
      select: { id: true, kind: true, ...BILLED, _count: { select: { members: { where: SEATED_MEMBER_WHERE } } } },
    });
    if (!account) throw notFound();
    const period = account.billing ? await renewPeriods(tx, account.billing.id, account.billing.periods[0], at) : undefined;
    return {
      id: account.id, kind: account.kind, seatedMembers: account._count.members, billing: account.billing, at,
      period: period && period.plan !== 'FREE' && period.endsAt > at ? period : null,
    };
  }

  /** A team's change is in its audit log (team-audit.ts), a person's in Activity under `user.`. */
  private async record(tx: Tx, account: Locked, actorId: string, change: string, payload: Prisma.InputJsonObject): Promise<void> {
    const team = account.kind === 'TEAM';
    await tx.activity.create({
      data: {
        actorId,
        type: `${team ? 'team' : 'user'}.${change}`,
        payload: { [team ? 'accountId' : 'userId']: account.id, ...payload },
        credentialKind: 'LOGIN',
      },
    });
  }
}

/** An account that is not closed: a team says it on its own row, a person on theirs. */
const OPEN = { closedAt: null, OR: [{ kind: 'TEAM' }, { user: { closedAt: null } }] } as const satisfies Prisma.AccountWhereInput;

const notFound = () => new NotFoundException('account not found');

function started(account: Locked): Period {
  if (account.period) return account.period;
  throw new ConflictException(account.kind === 'TEAM'
    ? { code: TEAM_PLAN_NOT_STARTED, message: planEnded(account) ? "This team's plan has ended. Start a new one first." : "This team's plan has not started. Start it first." }
    : { code: PLAN_NOT_STARTED, message: 'This account has no paid plan. Start one first.' });
}
