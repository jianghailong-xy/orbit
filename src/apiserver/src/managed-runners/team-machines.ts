import { ConflictException, ForbiddenException, type Logger, NotFoundException } from '@nestjs/common';
import { MANAGED_RUNNER_NOT_ELIGIBLE, MANAGED_RUNNER_SEATS_TAKEN, type ManagedRunnerReason } from '@orbit/shared';
import { type ManagedRunner, Prisma } from '@prisma/client';

import { noPlanReason, planEnded, teamTerms } from '../accounts/allowances';
import { BILLED } from '../accounts/billing';
import { recordForTeam } from '../accounts/team-audit';
import { roleCovers } from '../auth/team-role';
import { assertAdmin } from '../auth/work-decisions';
import { NOBODY } from '../auth/work-visibility';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * A team's Cloud Machines (docs/team-design.md §6.1): one for each of its seats. Each is the team's and assigned to one
 * member, whose sessions start on it. A member asks for theirs, an admin may assign it to another, and once its member has
 * left it is nobody's until an admin assigns it. A person's own account has one machine, and it is theirs.
 *
 * A team's first is made without anybody asking, and is an owner's (`TeamFirstMachine`, `teamsWithoutMachine`).
 *
 * So nothing looks for "the account's machine". It looks for one person's in that account (`theirMachine`).
 *
 * The browser on it keeps its member's sign-ins to web sites, and finishes their sign-ins to engines. So it is theirs
 * alone, an admin's no more than anybody's: it is offered to the sessions they asked for, they answer what an agent asks
 * about it, and it is cleared when the machine changes hands.
 */

type Tx = Prisma.TransactionClient;

/** The Cloud Machine a person has in an account. In a team it is the one assigned to them, and nobody has none. */
export function theirMachine(ownerId: string, personId: string | null | undefined): Prisma.ManagedRunnerWhereInput {
  return { ownerId, OR: [{ owner: { kind: 'PERSONAL' } }, { assignedToId: personId ?? NOBODY }] };
}

/** What a machine is read with to say whose it is. */
export const WHOSE_MACHINE = { ownerId: true, assignedToId: true, owner: { select: { kind: true } } } as const satisfies Prisma.ManagedRunnerSelect;

export type WhoseMachine = Prisma.ManagedRunnerGetPayload<{ select: typeof WHOSE_MACHINE }>;

/** Whose a Cloud Machine is: its member's in a team, or nobody's, and otherwise the person's whose account it is in. */
export const machinePerson = (machine: WhoseMachine): string | null =>
  (machine.owner.kind === 'TEAM' ? machine.assignedToId : machine.ownerId);

/** The member of a team each of these machines is assigned to, by its runner's id. */
export async function machinesPeople(db: Pick<Tx, 'managedRunner'>, runnerIds: string[]): Promise<Map<string, string | null>> {
  const machines = runnerIds.length === 0 ? [] : await db.managedRunner.findMany({
    where: { runnerId: { in: runnerIds } }, select: { runnerId: true, ...WHOSE_MACHINE },
  });
  return new Map(machines.map((machine) => [machine.runnerId, machinePerson(machine)]));
}

/** Why nobody but its member answers what is asked about a machine's browser. */
export const ANOTHERS_BROWSER = "This is about the browser of another member's Cloud Machine, so only they answer.";

/** The sign-ins to an engine that this machine's browser may finish: on a team's runners, the ones its member started. */
export const signInsOf = (machine: WhoseMachine): Prisma.RunnerWhereInput =>
  (machine.owner.kind === 'TEAM' ? { loginById: machine.assignedToId ?? NOBODY } : {});

/** The members who take a seat (§8.1). */
const SEATED = { removedAt: null, role: { not: 'VIEWER' } } satisfies Prisma.AccountMemberWhereInput;

/** Why a member of a team cannot have a machine made for them, or null when they can. Nothing is read in their own account. */
export async function noMachineReason(
  db: Pick<Tx, 'account'>, accountId: string, personId: string,
): Promise<ManagedRunnerReason | null> {
  if (accountId === personId) return null;
  const { members, _count, ...team } = await db.account.findUniqueOrThrow({
    where: { id: accountId },
    select: {
      seats: true, ...BILLED, members: { where: { ...SEATED, userId: personId }, select: { userId: true } },
      _count: { select: { members: { where: SEATED }, managedRunners: true } },
    },
  });
  if (members.length === 0) {
    return { code: MANAGED_RUNNER_NOT_ELIGIBLE, message: 'A viewer has no Cloud Machine in this team.', retryable: false };
  }
  // Where nobody has set a team's seats it has as many as it has members who take one.
  const { started, seats } = teamTerms(team, _count.members);
  if (_count.managedRunners < seats) return null;
  // The code every client shows the server's sentence for.
  if (!started) {
    return { code: MANAGED_RUNNER_SEATS_TAKEN, message: `This team has no Cloud Machines ${planEnded(team) ? 'now' : 'yet'}: ${noPlanReason(planEnded(team))}.`, retryable: false };
  }
  return {
    code: MANAGED_RUNNER_SEATS_TAKEN,
    message: 'Every seat of this team has its Cloud Machine already. An admin can assign one of them to you.',
    retryable: false,
  };
}

/** What a team that was just made asks of managed runners. ManagedRunnerService provides it. */
export interface TeamFirstMachine {
  /** Records the team's first Cloud Machine, assigned to the owner who made the team, when the switch is on and the team
   *  has a seat for it. Never throws and never waits for the machine to run. */
  teamMade(accountId: string, ownerId: string): Promise<void>;
}

/** The DI token AccountsService injects it by. */
export const TEAM_FIRST_MACHINE = Symbol('TEAM_FIRST_MACHINE');

/**
 * One page of the teams that never had a Cloud Machine, by id after `after`, each with the owner its first is for: the one
 * who has been in it longest. A machine that was deleted keeps its row, so its team is not given another.
 */
export async function teamsWithoutMachine(
  db: Pick<Tx, 'account'>, after: string | null, take: number,
): Promise<Array<{ accountId: string; ownerId: string }>> {
  const owner = { role: 'OWNER', removedAt: null, user: { disabledAt: null } } satisfies Prisma.AccountMemberWhereInput;
  const teams = await db.account.findMany({
    where: { kind: 'TEAM', closedAt: null, managedRunners: { none: {} }, members: { some: owner }, ...(after ? { id: { gt: after } } : {}) },
    select: { id: true, members: { where: owner, orderBy: [{ addedAt: 'asc' }, { userId: 'asc' }], take: 1, select: { userId: true } } },
    orderBy: { id: 'asc' },
    take,
  });
  return teams.map(({ id, members }) => ({ accountId: id, ownerId: members[0].userId }));
}

/** The people a write names (rank 10, common/lock-order.ts), then the team (12), whose members and machines change under it. */
async function lockTeam(tx: Tx, accountId: string, people: string[]): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ANY(${people}::uuid[]) ORDER BY "id" FOR KEY SHARE`;
  await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${accountId}::uuid FOR NO KEY UPDATE`;
}

/** The seat a new machine of a member takes, or the machine they have. Two who ask at once do not both get the last one. */
export async function takeSeat(
  tx: Tx, accountId: string, personId: string,
): Promise<{ theirs: ManagedRunner } | { theirs: null; seat: number; assignedToId: string }> {
  await lockTeam(tx, accountId, [personId]);
  const theirs = await tx.managedRunner.findFirst({ where: theirMachine(accountId, personId) });
  if (theirs) return { theirs };
  const reason = await noMachineReason(tx, accountId, personId);
  if (reason) throw reason.code === MANAGED_RUNNER_SEATS_TAKEN ? new ConflictException(reason) : new ForbiddenException(reason);
  const made = await tx.managedRunner.findMany({ where: { ownerId: accountId }, select: { seat: true } });
  let seat = 1;
  while (made.some((machine) => machine.seat === seat)) seat += 1;
  return { theirs: null, seat, assignedToId: personId };
}

/** What a team's machine is called until somebody names it: each has its number, so that its members can tell them apart. */
export const teamMachineName = (seat: number): string => `Cloud Machine ${seat}`;

/** Its next member finds nothing signed in to in its browser (managed-runners/browser-state.ts): only its member uses that. */
async function clearBrowser(tx: Tx, runnerIds: string[]): Promise<string[]> {
  if (runnerIds.length > 0) await tx.runner.updateMany({ where: { id: { in: runnerIds } }, data: { browserClearRequestedAt: new Date() } });
  return runnerIds;
}

/**
 * Takes a person's machine of a team from them, of every team without `accountId`, once they left it or only view it. The
 * machine and its disk stay the team's. Called with the team locked. Answers the runners, to be woken for the clear.
 */
export async function giveBackMachine(tx: Tx, userId: string, accountId?: string): Promise<string[]> {
  const given = await tx.managedRunner.updateManyAndReturn({
    where: { assignedToId: userId, ownerId: accountId }, data: { assignedToId: null }, select: { runnerId: true },
  });
  return clearBrowser(tx, given.map(({ runnerId }) => runnerId));
}

/** 409: a member has one Cloud Machine in a team. */
export const MEMBER_HAS_MACHINE = 'MEMBER_HAS_MACHINE';

/** Whose a team's Cloud Machine is from here on: a member's who has none, or nobody's. */
export async function assignMachine(
  prisma: PrismaService, logger: Logger, accountId: string, actorId: string, runnerId: string, userId: string | null,
): Promise<{ assignedTo: { id: string; name: string } | null; wake: string[] }> {
  return withTransactionRetry(prisma, async (tx) => {
    await lockTeam(tx, accountId, userId ? [actorId, userId] : [actorId]);
    await assertAdmin(tx, accountId, actorId, "Only an admin can assign a team's Cloud Machine");
    const machine = await tx.managedRunner.findFirst({
      where: { runnerId, ownerId: accountId, owner: { kind: 'TEAM' } },
      select: { id: true, assignedToId: true, runner: { select: { name: true, displayName: true } } },
    });
    if (!machine) throw new NotFoundException('This team has no Cloud Machine with this id');
    const member = userId === null ? null : await tx.accountMember.findFirst({
      where: { accountId, userId, removedAt: null },
      select: { role: true, user: { select: { id: true, name: true } }, cloudMachine: { select: { runner: { select: { name: true, displayName: true } } } } },
    });
    if (userId !== null && !member) throw new NotFoundException('nobody with that id is in this team');
    const assignedTo = member?.user ?? null;
    if (machine.assignedToId === userId) return { assignedTo, wake: [] };
    if (member && !roleCovers(member.role, 'MEMBER')) {
      throw new ConflictException({ code: MANAGED_RUNNER_NOT_ELIGIBLE, message: 'A viewer has no Cloud Machine. Give them the member role first.' });
    }
    if (member?.cloudMachine) {
      const { name, displayName } = member.cloudMachine.runner;
      throw new ConflictException({
        code: MEMBER_HAS_MACHINE, message: `${member.user.name} has ${displayName || name} already, and a member has one Cloud Machine.`,
      });
    }
    await tx.managedRunner.update({ where: { id: machine.id }, data: { assignedToId: userId } });
    const wake = machine.assignedToId ? await clearBrowser(tx, [runnerId]) : [];
    await recordForTeam(tx, accountId, actorId, 'team.machine_assigned', {
      runnerId, name: machine.runner.displayName || machine.runner.name, userId, personId: machine.assignedToId,
    });
    return { assignedTo, wake };
  }, loggedRetry(logger, 'teamMachines.assign'));
}
