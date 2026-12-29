import { ForbiddenException, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * How soon a disable written anywhere reaches JwtAuthGuard on every server (docs/google-sign-in-design.md
 * §5.5): "within half a minute".
 */
export const DISABLED_ACCOUNTS_WITHIN_MS = 30_000;

/**
 * How often JwtAuthGuard's view of the disabled accounts is read again: short of DISABLED_ACCOUNTS_WITHIN_MS
 * by the read's own query and the timer's lateness, so a disable written just after one read is in the
 * next within the 30 seconds promised, not 30 seconds and a query later.
 */
export const DISABLED_ACCOUNTS_RELOAD_MS = 25_000;

/** The code a disabled account is refused with, at every door but an access token's. */
export const ACCOUNT_DISABLED = 'ACCOUNT_DISABLED';

/** What a disabled account is told at those doors — the pool gateway's included, in its own error shape. */
export const ACCOUNT_DISABLED_MESSAGE = 'This Orbit account is disabled. Ask an administrator to enable it again.';

/**
 * A disabled account at a door that answers it 403 (§5.5): the password login, the Google exchange,
 * the refresh, a personal access token, a runner credential and a service token. Never a 401: a
 * client answers a 401 by refreshing and dropping the body, and the Apple clients would then tell the
 * person their password is wrong.
 */
export const accountDisabled = () =>
  new ForbiddenException({
    code: ACCOUNT_DISABLED,
    message: ACCOUNT_DISABLED_MESSAGE,
  });

/**
 * Whether an account is off, asked of the account and not of a person: its person was disabled, or closed it (which
 * disables them too), or it is a team an owner deleted (`account.closed_at`; docs/team-design.md §4.1). A team has no
 * `user` row, so `disabledAt` alone never says that of one. Read with ACCOUNT_STATE; ACCOUNT_OFF is the same as a filter.
 */
export const ACCOUNT_STATE = { closedAt: true, user: { select: { disabledAt: true } } } as const satisfies Prisma.AccountSelect;
export interface AccountState {
  closedAt?: Date | null;
  user?: { disabledAt: Date | null } | null;
}
export const accountOff = (account: AccountState | null | undefined): boolean => Boolean(account?.closedAt ?? account?.user?.disabledAt);
export const ACCOUNT_OFF = {
  OR: [{ closedAt: { not: null } }, { user: { disabledAt: { not: null } } }],
} satisfies Prisma.AccountWhereInput;

/**
 * The accounts an administrator has disabled, as JwtAuthGuard reads them on every request (§5.5), and
 * the pool gateways for a pool's owner and a pool credential's contributor (PoolGatewayService.forward):
 * held in memory and read again from the database every DISABLED_ACCOUNTS_RELOAD_MS, so a disable
 * reaches every access token and personal access token within half a minute without a query per
 * request. The administrator's own change reads them again at once, so on the server that made it,
 * it applies immediately. A deleted team is among them, for the gateways: nobody is signed in as one.
 */
@Injectable()
export class DisabledAccounts implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(DisabledAccounts.name);
  private ids: ReadonlySet<string> = new Set();
  private timer?: ReturnType<typeof setInterval>;
  /** Reads run one after another, so the last one asked for is the last one applied. */
  private reading: Promise<void> = Promise.resolve();

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.reload();
    this.timer = setInterval(() => void this.reload(), DISABLED_ACCOUNTS_RELOAD_MS);
    // Not a reason on its own to keep a process alive.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Whether `userId` was disabled when the accounts were last read. */
  has(userId: string): boolean {
    return this.ids.has(userId);
  }

  /**
   * Read the disabled accounts again. Queued behind a read already out, so a change committed before
   * this is called is in the set once it resolves. A read that fails keeps what was read before.
   */
  reload(): Promise<void> {
    this.reading = this.reading.then(async () => {
      try {
        const [people, teams] = await Promise.all([
          this.prisma.user.findMany({ where: { disabledAt: { not: null } }, select: { id: true } }),
          this.prisma.account.findMany({ where: { closedAt: { not: null } }, select: { id: true } }),
        ]);
        this.ids = new Set([...people, ...teams].map((row) => row.id));
      } catch (error) {
        this.log.warn(
          `could not read the disabled accounts; the ${this.ids.size} read before still apply: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
    return this.reading;
  }
}
