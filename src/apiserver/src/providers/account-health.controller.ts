import { Controller, Get, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { AccountHealthService } from './account-health.service';
import { accountRowLine } from './account-health-copy';
import { accountSubjectNames } from './account-health-subject';
import { isTheirLogin, RUNNER_LOGINS } from './runner-logins';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { assertAdmin } from '../auth/work-decisions';

/** One blocked account as the owner surface reads it (docs/routing-account-health-design.md §8, item 2). */
export interface AccountHealthBlockView {
  /** The row's public id: what `POST /account-health/:id/check` takes, and what the push carries as `accountHealthID`. */
  id: string;
  /** `runner:<runnerId>:<engine>:<account>`, `provider:<providerId>` or `pool-login:<poolId>:<accountId>`. */
  subjectKey: string;
  /** The parts of the key; null where the subject has none. `account` is the sign-in's id on the runner (`default`). */
  runnerId: string | null;
  engine: string | null;
  account: string | null;
  providerId: string | null;
  poolId: string | null;
  /** '' for the whole account, else the one model the block is about. */
  scopeModel: string;
  /** A classified `RunFailureKind` (the provider said so), or `UNCLASSIFIED_ADMISSION` (Orbit's guess). */
  kind: string;
  /** The provider's own words; null for the breaker's guess. */
  said: string | null;
  trips: number;
  /** When the streak began, and when the account is tried again (ISO-8601). */
  since: string;
  nextTrialAt: string | null;
  /** A trial run is under way on the account now. */
  trialRunning: boolean;
  /** The sentence the row shows, without the times: `Needs action · Cursor said "…"`. */
  line: string;
}

/**
 * The owner's view of blocked accounts and the one thing they do about it (§8): read them, and press Check again.
 * Cool-downs and suspect accounts show nothing (§8, item 2), so they are not listed.
 *
 * In a team an engine's login is the business of the member who signed it in and of nobody else (docs/team-design.md §6.2),
 * and a key or a pool is the team's, which every member reads and an admin sees to.
 */
@UseGuards(JwtAuthGuard)
@TeamRole('ADMIN')
@Controller('account-health')
export class AccountHealthController {
  constructor(private readonly health: AccountHealthService, private readonly prisma: PrismaService) {}

  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get()
  @Reads('ownerId', 'actorId')
  async list(@CurrentUser() user: AuthUser): Promise<{ blocks: AccountHealthBlockView[] }> {
    const entries = (await this.health.live(user.ownerId)).filter((e) => e.state === 'BLOCKED');
    const parts = await this.parts(user.ownerId, user.actorId, entries.map((e) => e.id));
    const blocks: AccountHealthBlockView[] = [];
    for (const entry of entries) {
      const row = parts.get(entry.id);
      if (!row) continue;
      const names = await accountSubjectNames(this.prisma, user.ownerId, entry.subjectKey);
      blocks.push({
        id: entry.id,
        subjectKey: entry.subjectKey,
        runnerId: row.runnerId,
        engine: row.engine,
        account: row.account,
        providerId: row.providerId,
        poolId: row.poolId,
        scopeModel: entry.scopeModel,
        kind: entry.kind,
        said: entry.said,
        trips: entry.trips,
        since: entry.firstAt.toISOString(),
        nextTrialAt: entry.blockedUntil?.toISOString() ?? null,
        trialRunning: entry.view === 'trial-running',
        line: accountRowLine({ product: names.product, kind: entry.kind, said: entry.said, trips: entry.trips }),
      });
    }
    return { blocks };
  }

  /**
   * Check again: the owner says the account is fixed. The block is cleared and the ladder reset, so the next routed run
   * uses the account as a healthy one, and a refusal after it is trip 1 of a new streak. 404 when the row is not the
   * owner's or was already cleared (by a success, or an earlier press): the answer is the same either way.
   */
  @PatScope('workspaces:write', { workspaceConfinable: false })
  @TeamRole('MEMBER')
  @Post(':id/check')
  @Reads('ownerId', 'actorId')
  async check(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<{ cleared: number }> {
    const row = (await this.parts(user.ownerId, user.actorId, [id])).get(id);
    if (row && !row.runner) await assertAdmin(this.prisma, user.ownerId, user.actorId, "Only an admin can check one of the team's keys again");
    const cleared = row ? await this.health.checkAgain(user.ownerId, id) : 0;
    if (cleared === 0) throw new NotFoundException('That account is not blocked.');
    return { cleared };
  }

  /** The parts of these rows, of each this person may read: a login's only when it is theirs. */
  private async parts(ownerId: string, personId: string, ids: string[]) {
    const rows = ids.length === 0 ? [] : await this.prisma.accountHealth.findMany({
      where: { id: { in: ids }, ownerId },
      select: { id: true, runnerId: true, engine: true, account: true, providerId: true, poolId: true, runner: { select: RUNNER_LOGINS } },
    });
    return new Map(rows
      .filter(({ runner, engine, account }) => !runner || isTheirLogin(runner, personId, engine ?? '', account ?? ''))
      .map((row) => [row.id, row]));
  }
}
