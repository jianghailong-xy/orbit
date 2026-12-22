import { Injectable } from '@nestjs/common';
import { concatMap, filter, interval, merge, NEVER, type Observable, of, Subject, take, throttleTime } from 'rxjs';
import type { AuthUser } from '../common/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { ACCOUNT_MEMBERSHIPS_RELOAD_MS, AccountMemberships } from './account-memberships';
import { hiddenWork, seesAll, viewerOf, type WorkViewer } from './work-visibility';

/** Where PostgreSQL announces the id of a team whose work changed who may see it (migration 2362), at the change's commit. */
export const WORK_VISIBILITY_CHANNEL = 'orbit_work_visibility';

/**
 * Tells an open stream when what it streams is no longer its reader's to see (docs/team-design.md §7.1): the work was
 * made private, or handed to other people, or moved under a private project. RealtimeService's LISTEN connection says
 * that something of the team's changed, and the rule is asked again. A stream is asked again every
 * ACCOUNT_MEMBERSHIPS_RELOAD_MS as well, for the announcement that was lost with the connection.
 */
@Injectable()
export class WorkVisibilityWatch {
  /** The team whose work changed, or null when any team's may have. */
  private readonly changes = new Subject<string | null>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly memberships: AccountMemberships,
  ) {}

  /** Who may see some work of `accountId` changed, and has committed. */
  changed(accountId: string): void {
    this.changes.next(accountId);
  }

  /** The listener hears WORK_VISIBILITY_CHANNEL from here on. What was announced before it did, nobody here heard. */
  listenerUp(): void {
    this.changes.next(null);
  }

  /**
   * Emits once `user` does not see one of `ids`, the work a stream is of: at once when they do not now. A read that
   * fails counts as hidden, so the stream ends and its client opens it again. Each change is followed by a read that
   * began after it: reads queue, and none is dropped for a newer one.
   */
  hidden(user: AuthUser, ids: readonly string[]): Observable<unknown> {
    if (ids.length === 0 || seesAll(viewerOf(user))) return NEVER;
    return merge(
      of(null),
      this.changes.pipe(
        filter((account) => account === null || account === user.ownerId),
        throttleTime(200, undefined, { leading: true, trailing: true }),
      ),
      interval(ACCOUNT_MEMBERSHIPS_RELOAD_MS),
    ).pipe(
      concatMap(() => this.anyHidden(user, ids).catch(() => true)),
      filter((hidden) => hidden),
      take(1),
    );
  }

  /** What `user` sees now: a member made a VIEWER keeps the stream they have open, and sees less through it. */
  async viewerNow(user: AuthUser): Promise<WorkViewer> {
    const role = (await this.memberships.role(user.actorId, user.ownerId)) ?? 'VIEWER';
    return viewerOf({ ownerId: user.ownerId, actorId: user.actorId, role });
  }

  private async anyHidden(user: AuthUser, ids: readonly string[]): Promise<boolean> {
    return (await hiddenWork(this.prisma, await this.viewerNow(user), ids)).size > 0;
  }
}
