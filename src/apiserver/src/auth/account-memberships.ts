import { Injectable } from '@nestjs/common';
import { type MonoTypeOperatorFunction, NEVER, type Observable, Subject, filter, identity, interval, merge, of, switchMap, take, takeUntil, tap } from 'rxjs';
import type { AuthUser } from '../common/current-user.decorator';
import type { AccountRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Where PostgreSQL announces the id of a person whose memberships changed (migration 2357), at the change's commit. */
export const ACCOUNT_MEMBER_CHANNEL = 'orbit_account_member';

/**
 * How long a person's memberships are used without being read again, and how often an open stream's are. The
 * announcement is what ends them, in milliseconds; this bounds the one case it cannot reach, a listener connection
 * that died without saying so, to the half minute DisabledAccounts promises.
 */
export const ACCOUNT_MEMBERSHIPS_RELOAD_MS = 25_000;

/**
 * The accounts each person is a member of, and their role in each, as JwtAuthGuard reads them on a request that names one other than their own
 * (docs/team-design.md §3.1), and as an open stream rechecks them (§8.2). A person is always in their own PERSONAL
 * account, whose id is theirs, so a person in no team costs no read here.
 *
 * Held per person and dropped when one of their memberships changes. The announcement arrives on the LISTEN
 * connection RealtimeService keeps, so nothing is held while that connection is down, or in a process that has none:
 * every request reads the database then.
 */
@Injectable()
export class AccountMemberships {
  private readonly held = new Map<string, { accounts: Promise<ReadonlyMap<string, AccountRole>>; readAt: number }>();
  /** The person whose memberships changed, or null when anybody's may have. */
  private readonly changes = new Subject<string | null>();
  private listening = false;

  constructor(private readonly prisma: PrismaService) {}

  /** Whether `userId` is in `accountId` now. Rejects when that cannot be read. */
  async has(userId: string, accountId: string): Promise<boolean> {
    return (await this.role(userId, accountId)) !== undefined;
  }

  /** The role of `userId` in `accountId` now, undefined when they are not in it. Rejects when that cannot be read. */
  async role(userId: string, accountId: string): Promise<AccountRole | undefined> {
    return accountId === userId ? 'OWNER' : (await this.accountsOf(userId)).get(accountId);
  }

  /** A membership of `userId` was added, changed or ended, and has committed. */
  changed(userId: string): void {
    this.held.delete(userId);
    this.changes.next(userId);
  }

  /** The listener hears ACCOUNT_MEMBER_CHANNEL from here on. What was announced before it did, nobody here heard. */
  listenerUp(): void {
    this.held.clear();
    this.listening = true;
    this.changes.next(null);
  }

  listenerDown(): void {
    this.listening = false;
    this.held.clear();
  }

  /**
   * Emits once `userId` is not in `accountId`: at once when they are not now, and otherwise when the membership ends.
   * A membership that cannot be read counts as ended, so a stream ends and its client opens it again.
   */
  ended(userId: string, accountId: string): Observable<unknown> {
    if (accountId === userId) return NEVER;
    return merge(
      this.changes.pipe(filter((who) => who === null || who === userId)),
      interval(ACCOUNT_MEMBERSHIPS_RELOAD_MS).pipe(tap(() => this.held.delete(userId))),
      of(null),
    ).pipe(
      switchMap(() => this.has(userId, accountId).catch(() => false)),
      filter((member) => !member),
      take(1),
    );
  }

  /**
   * The promise is held, not its answer: a change that commits while the read is out drops it, so no later request is
   * answered from a read that may have missed the change.
   */
  private accountsOf(userId: string): Promise<ReadonlyMap<string, AccountRole>> {
    const held = this.held.get(userId);
    if (held && Date.now() - held.readAt < ACCOUNT_MEMBERSHIPS_RELOAD_MS) return held.accounts;
    const accounts = this.read(userId);
    if (this.listening) {
      const entry = { accounts, readAt: Date.now() };
      this.held.set(userId, entry);
      accounts.catch(() => {
        if (this.held.get(userId) === entry) this.held.delete(userId);
      });
    }
    return accounts;
  }

  private async read(userId: string): Promise<ReadonlyMap<string, AccountRole>> {
    const rows = await this.prisma.accountMember.findMany({ where: { userId, removedAt: null }, select: { accountId: true, role: true } });
    return new Map(rows.map((row) => [row.accountId, row.role]));
  }
}

/** Ends a stream of `user`'s account when their membership of it ends (docs/team-design.md §8.2). */
export function untilMembershipEnds<T>(memberships: AccountMemberships | undefined, user: AuthUser): MonoTypeOperatorFunction<T> {
  return memberships ? takeUntil(memberships.ended(user.actorId, user.ownerId)) : identity;
}
