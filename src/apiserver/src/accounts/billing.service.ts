import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy, Optional } from '@nestjs/common';
import { type AccountKind, type BillingCurrency, Prisma } from '@prisma/client';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { DriveQuotaService } from '../drive/drive-quota.service';
import { wakeAllowanceHeldSandboxes } from '../managed-runners/managed-sandbox-capacity';
import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { SEATED_MEMBER_WHERE, seatsInUse, TEAM_PLAN_NOT_STARTED } from './allowances';
import {
  addedSeatMillicoreMs, BILLED, type Billed, billingView, type BillingView, MICROS, type PaidPlan, type Period, PERIOD_SELECT, periodAfter, periodFrom,
} from './billing';
import { billingEnabled } from './billing-switch';

type Tx = Prisma.TransactionClient;

export const PLAN_ALREADY_STARTED = 'PLAN_ALREADY_STARTED';
export const PLAN_NOT_STARTED = 'PLAN_NOT_STARTED';
export const PLAN_NOT_FOR_ACCOUNT = 'PLAN_NOT_FOR_ACCOUNT';
export const PLAN_SEATS_REQUIRED = 'PLAN_SEATS_REQUIRED';

/** How often periods that ended are looked for. A renewal that is late reads as written (billing.ts#currentPeriod). */
const RENEW_EVERY_MS = 60 * 60 * 1000;
const FIRST_RENEWAL_DELAY_MS = 60 * 1000;

/** An account under its lock, with its billing records brought up to now. */
interface Locked {
  id: string;
  kind: AccountKind;
  seatedMembers: number;
  billing: Billed;
  /** When it was read: under the lock, so not before what another change wrote. */
  at: Date;
  /** The paid period `at` is in, or null. */
  period: Period | null;
}

/**
 * What an administrator does to an account's plan while billing is on, and the renewal of the periods they started
 * (docs/account-balance-design.md §3). Every write takes the account's row first (rank 12, common/lock-order.ts) and
 * reads its period again under it, and (account, period start) is unique, so two at once make one period. Each change is
 * recorded in Activity with the administrator who made it; a renewal is nobody's and is not recorded.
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
    /** Which process renews. `@Optional()` for a spec that calls `renewDue` itself. */
    @Optional() private readonly leader?: ControlPlaneLeader,
  ) {}

  onApplicationBootstrap(): void {
    if (!billingEnabled()) return;
    this.first = setTimeout(() => this.tick(), FIRST_RENEWAL_DELAY_MS);
    this.timer = setInterval(() => this.tick(), RENEW_EVERY_MS);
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
      .catch((error) => this.log.error(`the renewal of plans stopped and is tried again in an hour: ${(error as Error)?.message}`))
      .finally(() => {
        this.running = undefined;
      });
  }

  /** Writes the next period of every plan whose period ended by `at`, but of no account that was closed. */
  async renewDue(at: Date = new Date()): Promise<void> {
    const due = await this.prisma.billingPeriod.findMany({
      where: { renews: true, endsAt: { lte: at }, billingAccount: { account: OPEN } },
      select: { billingAccount: { select: { accountId: true } } },
    });
    for (const { billingAccount } of due) {
      const accountId = billingAccount.accountId!;
      try {
        await withTransactionRetry(this.prisma, (tx) => this.lock(tx, accountId, at), loggedRetry(this.log, 'billing.renew'));
      } catch (error) {
        // Closed meanwhile, or a failure of this account's alone: the others are renewed all the same.
        if (!(error instanceof NotFoundException)) this.log.error(`account ${accountId}: its plan was not renewed: ${(error as Error).message}`);
      }
    }
  }

  startPlan(accountId: string, adminId: string, plan: PaidPlan, seats: number | null, currency: BillingCurrency): Promise<BillingView> {
    return this.change(accountId, (tx, account) => this.start(tx, account, adminId, { plan, seats, currency }));
  }

  endPlan(accountId: string, adminId: string): Promise<BillingView> {
    return this.change(accountId, (tx, account) => this.end(tx, account, adminId));
  }

  setSeats(accountId: string, adminId: string, seats: number): Promise<BillingView> {
    return this.change(accountId, (tx, account) => this.seat(tx, account, adminId, seats));
  }

  setSpendCap(accountId: string, adminId: string, spendCap: number | null): Promise<BillingView> {
    return this.change(accountId, (tx, account) => this.cap(tx, account, adminId, spendCap));
  }

  // What each writes under the account's lock. Each answers whether an allowance went up.

  /** The plan starts now. A currency other than the account's starts it over with no cap: the cap was an amount in the old one. */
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
    const { id: billingAccountId } = !account.billing
      ? await tx.billingAccount.create({ data: { accountId: account.id, currency }, select: { id: true } })
      : account.billing.currency === currency ? account.billing
        : await tx.billingAccount.update({ where: { id: account.billing.id }, data: { currency, spendCapMicros: null }, select: { id: true } });
    await tx.billingPeriod.create({
      data: { billingAccountId, ...periodFrom({ plan, seats, currency, anchorDay: account.at.getUTCDate() }, account.at) },
    });
    await this.record(tx, account, adminId, 'plan_started', { plan, seats, currency });
    return true;
  }

  /** The plan ends now: the account has what it has without one from this moment. */
  private async end(tx: Tx, account: Locked, adminId: string): Promise<boolean> {
    const period = started(account);
    await tx.billingPeriod.update({ where: { id: period.id }, data: { endsAt: account.at, renews: false, nextSeats: null } });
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

  /** The most extra usage may cost in each period, in the account's currency; null for no cap. */
  private async cap(tx: Tx, account: Locked, adminId: string, spendCap: number | null): Promise<boolean> {
    started(account);
    const before = account.billing!;
    const spendCapMicros = spendCap === null ? null : BigInt(Math.round(spendCap * 100)) * BigInt(MICROS / 100);
    if (before.spendCapMicros === spendCapMicros) return false;
    await tx.billingAccount.update({ where: { id: before.id }, data: { spendCapMicros } });
    await this.record(tx, account, adminId, 'spend_cap_changed', { spendCap, currency: before.currency });
    return (spendCapMicros ?? 0n) > (before.spendCapMicros ?? 0n);
  }

  /** One change under the account's lock. `write` answers whether an allowance went up, which wakes what waits for one. */
  private async change(accountId: string, write: (tx: Tx, account: Locked) => Promise<boolean>): Promise<BillingView> {
    const { raised, view } = await withTransactionRetry(this.prisma, async (tx) => {
      const account = await this.lock(tx, accountId);
      const raised = await write(tx, account);
      const { billing } = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: BILLED });
      return { raised, view: billingView(account.kind, billing, account.at) };
    }, loggedRetry(this.log, 'billing.change'));
    this.driveQuota?.forget(accountId);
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
    let period = account.billing?.periods[0];
    while (period?.renews && period.endsAt <= at) {
      const next = periodAfter(period);
      await tx.billingPeriod.update({ where: { id: period.id }, data: { renews: false } });
      period = await tx.billingPeriod.create({ data: { billingAccountId: account.billing!.id, ...next }, select: PERIOD_SELECT });
    }
    return {
      id: account.id, kind: account.kind, seatedMembers: account._count.members, billing: account.billing, at,
      period: period && period.endsAt > at ? period : null,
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
    ? { code: TEAM_PLAN_NOT_STARTED, message: "This team's plan has not started. Start it first." }
    : { code: PLAN_NOT_STARTED, message: 'This account has no paid plan. Start one first.' });
}
