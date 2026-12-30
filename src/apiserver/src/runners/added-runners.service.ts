import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AddedRunnerView, RunnerTeamsAnswer, RunnerTeamView } from '@orbit/shared';
import { ACCOUNT_NOT_FOUND } from '../auth/jwt-auth.guard';
import { roleCovers, teamRoleRefusal } from '../auth/team-role';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { repointWorkspace } from '../workspaces/workspace-machine';
import { endUnclaimed } from './added-runner';
import { RUNNER_BEATS, runnerIsOnline } from './runner-presence';

type Tx = Prisma.TransactionClient;

/** A Cloud Machine works for the account it was made for: a team has its own, one a seat (docs/team-design.md §6.1). */
export const RUNNER_IS_CLOUD_MACHINE = 'RUNNER_IS_CLOUD_MACHINE';

/** The runner honours `ClaimedSession.noMachineLogin` and `noMachineSetup`: for somebody else's session it uses nothing of the
 *  machine's own logins, neither in what it writes itself nor in an engine it starts. */
export const NO_MACHINE_LOGIN_V1 = 'no-machine-login/v1';
/** Opening a runner from before that, which its person's own login would then serve others on (docs/team-design.md §6.2). */
export const RUNNER_TOO_OLD = 'RUNNER_TOO_OLD';

/** What the card says before a runner is added, the same on every client. */
export const RUNNER_TEAM_CARD: RunnerTeamsAnswer['card'] = {
  files: "The team's agents will run on this machine with the files and logins of the account its runner uses.",
  own: 'The runner takes only the work you ask for.',
  open: 'Open it to the rest of the team',
  openHint: "It then takes every member's work, on the team's keys and never on your own engine sign-ins. Their agents get the same "
    + 'files and logins, and can read and act on your own team sessions that run here.',
  takeBack: 'You can take the runner back at any time. No new team work starts here then, and what is already running finishes.',
};

/**
 * A member's own runner, added to a team (docs/team-design.md §6.1). Its person decides: they add it, open it to the rest of
 * the team, close it and take it back, each for one team, and each is recorded in Activity. Which work it takes is
 * added-runner.ts.
 */
@Injectable()
export class AddedRunnersService {
  private readonly log = new Logger(AddedRunnersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly realtime: RealtimeService,
  ) {}

  /** What the person's own runner does for each team they are in, with the words of the card. */
  async teams(personId: string, runnerId: string): Promise<RunnerTeamsAnswer> {
    const runner = await this.theirs(this.prisma, personId, runnerId);
    // Nothing to offer on a Cloud Machine, which cannot be added.
    const members = runner.managedRunner ? [] : await this.prisma.accountMember.findMany({
      where: { userId: personId, removedAt: null, account: { kind: 'TEAM' } },
      select: { ...TEAM, addedRunners: { where: { runnerId }, select: ADDED } },
      orderBy: [{ account: { name: 'asc' } }, { accountId: 'asc' }],
    });
    return {
      card: RUNNER_TEAM_CARD,
      teams: members
        .filter((member) => member.addedRunners.length > 0 || roleCovers(member.role, 'MEMBER'))
        .map((member) => teamView(member.account, member.addedRunners[0])),
    };
  }

  /** The runners members added to this team. */
  async inTeam(accountId: string): Promise<AddedRunnerView[]> {
    const rows = await this.prisma.addedRunner.findMany({
      where: { accountId },
      select: {
        ...ADDED, personId: true,
        runner: { select: { id: true, name: true, displayName: true, status: true, ...RUNNER_BEATS } },
        member: { select: { user: { select: { name: true } } } },
      },
      orderBy: [{ addedAt: 'asc' }, { runnerId: 'asc' }],
    });
    return rows.map(({ runner, member, personId, opened, addedAt }) => ({
      id: runner.id, name: runner.displayName || runner.name, online: runnerIsOnline(runner),
      person: { id: personId, name: member.user.name }, opened, addedAt: addedAt.toISOString(),
    }));
  }

  /** Adds the runner to the team, or opens it to the rest of the team or closes it again. */
  async put(personId: string, runnerId: string, accountId: string, opened: boolean): Promise<RunnerTeamView> {
    const { view, ended = [] } = await withTransactionRetry(this.prisma, async (tx) => {
      const { role, account } = await this.member(tx, personId, accountId);
      const runner = await this.theirs(tx, personId, runnerId);
      const [before] = await tx.$queryRaw<Array<{ opened: boolean; addedAt: Date }>>`
        SELECT "opened", "added_at" AS "addedAt" FROM "added_runner"
         WHERE "runner_id" = ${runnerId}::uuid AND "account_id" = ${accountId}::uuid FOR UPDATE`;
      // Somebody who only views the team lends it nothing. What they lent before they may still close.
      if (!roleCovers(role, 'MEMBER') && !(before && !opened)) throw teamRoleRefusal(role, 'MEMBER');
      if (before?.opened === opened) return { view: teamView(account, before) };
      if (!before && runner.managedRunner) {
        throw new ConflictException({
          code: RUNNER_IS_CLOUD_MACHINE,
          message: 'A Cloud Machine works only for the account it was made for. A team has its own.',
        });
      }
      if (opened && !runner.capabilities.includes(NO_MACHINE_LOGIN_V1)) {
        throw new ConflictException({
          code: RUNNER_TOO_OLD,
          message: "Update this runner before you open it to the team. This version can write other members' commit messages on your own Claude sign-in.",
        });
      }
      const row = before
        ? await tx.addedRunner.update({ where: { runnerId_accountId: { runnerId, accountId } }, data: { opened }, select: ADDED })
        : await tx.addedRunner.create({ data: { runnerId, accountId, personId, opened }, select: ADDED });
      const ended = before && !opened ? await endUnclaimed(tx, runnerId) : [];
      await record(tx, personId, before ? (opened ? 'team.runner_opened' : 'team.runner_closed') : 'team.runner_added', {
        accountId, runnerId, name: runner.displayName || runner.name, ...(before ? {} : { opened }),
      });
      return { view: teamView(account, row), ended };
    }, loggedRetry(this.log, 'addedRunners.put'));
    // What waited here may start now, or says why it waits.
    this.queue.notifySessionQueued(runnerId);
    for (const id of ended) this.realtime.publishSessionUpdated(id);
    return view;
  }

  /** Takes the runner back from the team. Nothing to do where it is not added. */
  async takeBack(personId: string, runnerId: string, accountId: string): Promise<RunnerTeamView> {
    const { view, ended } = await withTransactionRetry(this.prisma, async (tx) => {
      const { account } = await this.member(tx, personId, accountId);
      await this.theirs(tx, personId, runnerId);
      const { ended } = await takeRunnersBack(tx, personId, personId, [accountId], runnerId);
      return { view: teamView(account), ended };
    }, loggedRetry(this.log, 'addedRunners.takeBack'));
    this.realtime.markRunnerChanged(runnerId);
    this.queue.notifySessionQueued(runnerId);
    for (const id of ended) this.realtime.publishSessionUpdated(id);
    return view;
  }

  /** The runner, which has to be the person's own: anyone else's, a team's included, is one they are told nothing of. */
  private async theirs(db: Pick<Tx, 'runner'>, personId: string, runnerId: string) {
    const runner = await db.runner.findFirst({
      where: { id: runnerId, ownerId: personId },
      select: { name: true, displayName: true, capabilities: true, managedRunner: { select: { id: true } } },
    });
    if (!runner) throw new NotFoundException('runner not found');
    return runner;
  }

  /** The person in the team, which stays as it is until this commits: its members change under this lock (AccountsService). */
  private async member(tx: Tx, personId: string, accountId: string) {
    await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ${personId}::uuid FOR KEY SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${accountId}::uuid FOR NO KEY UPDATE`;
    const member = await tx.accountMember.findFirst({
      where: { accountId, userId: personId, removedAt: null, account: { kind: 'TEAM' } }, select: TEAM,
    });
    if (!member) throw new NotFoundException({ code: ACCOUNT_NOT_FOUND, message: 'account not found' });
    return member;
  }
}

const ADDED = { opened: true, addedAt: true } satisfies Prisma.AddedRunnerSelect;
const TEAM = { role: true, account: { select: { id: true, name: true } } } satisfies Prisma.AccountMemberSelect;

function teamView(account: { id: string; name: string }, added?: { opened: boolean; addedAt: Date }): RunnerTeamView {
  return {
    ...account, opened: added?.opened ?? false, addedAt: added?.addedAt.toISOString() ?? null,
    line: !added ? 'Not added. None of its work runs here.' : added.opened ? 'Open to the whole team' : 'Takes only the work you ask for',
  };
}

/**
 * Takes a person's runners back from the teams named, or the one runner named: with the press on the card, and when they
 * leave the team, are removed from it or close their account. Everybody's, with no person named, when the team is deleted. The team's machines there go with it. A session keeps the
 * runner its files are on and waits there, which it says (runnerHoldSql); a turn that is running finishes. Answers which
 * runners those were, and the sessions whose merge or commit ended with it, for the caller to say so after its commit
 * (RealtimeService.markRunnerChanged, publishSessionUpdated).
 *
 * Called with the teams' `account` rows locked and before anything of a session, in the order of common/lock-order.ts.
 */
export async function takeRunnersBack(
  tx: Tx, personId: string | null, actorId: string, accountIds: string[], runnerId?: string,
): Promise<{ runners: string[]; ended: string[] }> {
  if (accountIds.length === 0) return { runners: [], ended: [] };
  const added = await tx.$queryRaw<Array<{ runnerId: string; accountId: string; personId: string }>>`
    SELECT "runner_id" AS "runnerId", "account_id" AS "accountId", "person_id" AS "personId" FROM "added_runner"
     WHERE "account_id" = ANY(${accountIds}::uuid[])
       ${personId ? Prisma.sql`AND "person_id" = ${personId}::uuid` : Prisma.empty}
       ${runnerId ? Prisma.sql`AND "runner_id" = ${runnerId}::uuid` : Prisma.empty}
     ORDER BY "runner_id", "account_id" FOR UPDATE`;
  if (added.length === 0) return { runners: [], ended: [] };
  const there = await tx.workspaceMachine.findMany({
    where: { OR: added.map((row) => ({ runnerId: row.runnerId, ownerId: row.accountId })) }, select: { workspaceId: true },
  });
  const workspaces = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "workspace" WHERE "id" = ANY(${there.map((row) => row.workspaceId)}::uuid[]) ORDER BY "id" FOR UPDATE`;
  await tx.$queryRaw`
    SELECT "id" FROM "workspace_machine" WHERE "workspace_id" = ANY(${workspaces.map((row) => row.id)}::uuid[]) ORDER BY "id" FOR UPDATE`;
  // Its machines go with the row (workspace_machine_added_runner_fkey).
  await tx.addedRunner.deleteMany({ where: { OR: added } });
  for (const { id } of workspaces) await repointWorkspace(tx, id);
  const runners = [...new Set(added.map((row) => row.runnerId))];
  const ended: string[] = [];
  for (const id of runners) ended.push(...await endUnclaimed(tx, id));
  await recordTakenBack(tx, actorId, added);
  return { runners, ended };
}

/** One row for each team a member's own runner went from. A runner that removed itself is its person's to answer for. */
export async function recordTakenBack(tx: Tx, actorId: string | null, rows: Array<{ runnerId: string; accountId: string; personId: string }>, byItself = false) {
  const runners = await tx.runner.findMany({
    where: { id: { in: rows.map((row) => row.runnerId) } }, select: { id: true, name: true, displayName: true },
  });
  const names = new Map(runners.map((runner) => [runner.id, runner.displayName || runner.name]));
  for (const row of rows) {
    const name = names.get(row.runnerId) ?? null;
    await record(tx, byItself ? row.personId : actorId, 'team.runner_taken_back', { ...row, name, ...(byItself ? { machine: name } : {}) });
  }
}

function record(tx: Tx, actorId: string | null, type: string, payload: Prisma.InputJsonObject) {
  return tx.activity.create({ data: { actorId, type, payload, credentialKind: actorId === null || payload.machine ? null : 'LOGIN' } });
}
