import { Injectable, Logger } from '@nestjs/common';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { messageOf } from '../files/file-store';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import { SessionsService } from '../sessions/sessions.service';
import { WatchesService } from '../watches/watches.service';

/**
 * Stops what a deleted team has running or due (docs/team-design.md §4.1): its schedules, its tasks' and projects'
 * automatic starts, its watches, then every session still open. Each goes through the door a person would use, so what
 * hangs on it goes as it would then. The team's runners are refused from the moment it closed, so nothing here is what
 * keeps them out; this is what leaves nothing waiting, and tells a member's own runner to stop a session of the team's.
 *
 * Asked right after the closing commits, and by every sweep of the account purge until the team is erased: whatever a
 * process that died, or a start that raced the closing, left behind is stopped then. Nothing left to stop writes nothing.
 */
@Injectable()
export class ClosedTeamWork {
  private readonly log = new Logger(ClosedTeamWork.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly schedules: SchedulesService,
    private readonly watches: WatchesService,
  ) {}

  /** Never throws: one that cannot be stopped is logged and left to the next sweep, and the others go on. */
  async stop(accountId: string): Promise<void> {
    const each = async (what: string, rows: Promise<Array<{ id: string }>>, stop: (id: string) => Promise<unknown>) => {
      for (const { id } of await rows) {
        await stop(id).catch((error: unknown) => this.log.warn(`a ${what} of a deleted team is not stopped yet: ${messageOf(error)}`));
      }
    };
    const select = { id: true } as const;
    const ownerId = accountId;
    try {
      await each('schedule', this.prisma.schedule.findMany({ where: { ownerId, state: { not: 'ENDED' } }, select }),
        (id) => this.schedules.remove({ kind: 'OWNER', ownerId }, id));
      await this.holdStarts(accountId);
      await each('watch', this.prisma.watch.findMany({ where: { ownerId, state: { in: ['ACTIVE', 'PAUSED'] } }, select }),
        (id) => this.watches.cancel(ownerId, id));
      // A LANDING session is the platform's record of a landing: its job is on a runner that is refused now.
      await each('session', this.prisma.session.findMany({
        where: { ownerId, finishedAt: null, cancelRequestedAt: null, sessionKind: { not: 'LANDING' } }, select,
      }), (id) => this.sessions.cancel(ownerId, id));
    } catch (error) {
      this.log.warn(`the work of a deleted team is not stopped yet: ${messageOf(error)}`);
    }
  }

  /** The two vetoes every automatic start asks: a project that is paused, and a task that is held. */
  private holdStarts(accountId: string): Promise<void> {
    return withTransactionRetry(this.prisma, async (tx) => {
      await tx.$executeRaw`
        UPDATE "project" SET "paused_at" = now(), "paused_reason" = 'OWNER'
         WHERE "id" IN (SELECT "id" FROM "project"
                         WHERE "owner_id" = ${accountId}::uuid AND "started_at" IS NOT NULL AND "paused_at" IS NULL
                         ORDER BY "id" FOR UPDATE)`;
      await tx.$executeRaw`
        UPDATE "task" SET "dispatch_hold" = true
         WHERE "id" IN (SELECT "id" FROM "task"
                         WHERE "owner_id" = ${accountId}::uuid AND "status" = 'OPEN' AND NOT "dispatch_hold"
                         ORDER BY "id" FOR UPDATE)`;
    }, loggedRetry(this.log, 'closedTeamWork.holdStarts'));
  }
}
