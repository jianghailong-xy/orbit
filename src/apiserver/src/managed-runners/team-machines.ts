import { ConflictException, ForbiddenException, type Logger, NotFoundException } from '@nestjs/common';
import {
  MANAGED_RUNNER_NOT_ELIGIBLE,
  MANAGED_RUNNER_SEATS_TAKEN,
  TEAM_CLOUD_MACHINE_NOT_ASSIGNABLE,
  type ManagedRunnerReason,
} from '@orbit/shared';
import { type AccountRole, type ManagedRunner, Prisma } from '@prisma/client';

import { noPlanReason, planEnded, teamTerms } from '../accounts/allowances';
import { BILLED } from '../accounts/billing';
import { recordForTeam } from '../accounts/team-audit';
import { roleCovers, teamRoleRefusal } from '../auth/team-role';
import { assertAdmin, roleIn } from '../auth/work-decisions';
import { NOBODY } from '../auth/work-visibility';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';

export { TEAM_CLOUD_MACHINE_NOT_ASSIGNABLE };

/**
 * A team's Cloud Machines (docs/team-design.md §6.1): one shared Team Cloud Machine (`teamShared = true`, `seat = 0`,
 * never assigned, outside seat counting), plus one seat machine per seat (`teamShared = false`, `seat >= 1`, assigned
 * to one member or to nobody once its member left). A person's own account has one machine, and it is theirs.
 *
 * The Team Cloud Machine is made without anybody asking when the team is created, or by the periodic pass for teams
 * that already existed (`TeamFirstMachine`, `teamsWithoutMachine`). Owners and members ask for their own seat machine
 * through `POST /managed-runner/ensure`.
 *
 * So `GET /managed-runner` still looks for one person's own machine in that account (`theirMachine`), never the Team
 * Cloud Machine; per-runner controls under `/runners/:id/managed/*` operate a specific machine by runner id under
 * `assertCanOperateMachine`.
 *
 * The browser on a seat machine keeps its member's sign-ins to web sites, and finishes their sign-ins to engines. So it
 * is theirs alone, an admin's no more than anybody's: it is offered to the sessions they asked for, they answer what an
 * agent asks about it, and it is cleared when the machine changes hands.
 */

type Tx = Prisma.TransactionClient;

/** The canonical default name of a team's shared Team Cloud Machine. */
export const TEAM_CLOUD_MACHINE_NAME = 'Team Cloud Machine';

/** What an unassigned seat machine is called until somebody names it, or when its member leaves. */
export const teamMachineName = (seat: number): string => `Cloud Machine ${seat}`;

/** What a seat machine is called when nobody gave it a custom name: "<member>'s Cloud Machine", or "Cloud Machine N". */
export function seatMachineName(seat: number, memberName: string | null | undefined): string {
  const trimmed = memberName?.trim();
  return trimmed ? `${trimmed}'s Cloud Machine` : teamMachineName(seat);
}

/** The Orbit-given default name of a team's Cloud Machine when nobody gave it a custom name (`customName === false`). */
export function teamMachineDefaultName(machine: {
  teamShared: boolean;
  seat: number;
  assignedTo?: { user?: { name?: string | null } | null } | null;
}): string {
  return machine.teamShared ? TEAM_CLOUD_MACHINE_NAME : seatMachineName(machine.seat, machine.assignedTo?.user?.name);
}

/** The Cloud Machine a person has in an account. In a team it is the seat machine assigned to them, never the Team Cloud Machine. */
export function theirMachine(ownerId: string, personId: string | null | undefined): Prisma.ManagedRunnerWhereInput {
  return { ownerId, teamShared: false, OR: [{ owner: { kind: 'PERSONAL' } }, { assignedToId: personId ?? NOBODY }] };
}

/** Whether `personId` is the personal owner or a live non-viewer member of team `accountId` (viewers start nothing). */
export async function isSeatedMember(
  db: Pick<Tx, 'accountMember'>, accountId: string, personId: string | null | undefined,
): Promise<boolean> {
  if (!personId) return false;
  if (accountId === personId) return true;
  const member = await db.accountMember.findFirst({
    where: { accountId, userId: personId, ...SEATED },
    select: { userId: true },
  });
  return !!member;
}

/**
 * The default Cloud Machine for a person's new work in `ownerId` (docs/team-design.md §6.1): their own seat/personal
 * machine when they have one, else the team's live shared Team Cloud Machine when they are a member (never a viewer).
 * Browser endpoints and `GET /managed-runner` still use `theirMachine` alone.
 */
export async function defaultCloudMachine(
  db: Pick<Tx, 'managedRunner' | 'accountMember'>, ownerId: string, personId: string | null | undefined,
): Promise<ManagedRunner | null> {
  const own = await db.managedRunner.findFirst({ where: theirMachine(ownerId, personId) });
  if (own) return own;
  if (!personId || ownerId === personId) return null;
  if (!(await isSeatedMember(db, ownerId, personId))) return null;
  return db.managedRunner.findFirst({
    where: { ownerId, teamShared: true, desiredState: { not: 'DELETED' }, managementState: { notIn: ['DELETING', 'DELETED'] } },
  });
}

/**
 * Whether `personId` can still set up a seat Cloud Machine of their own in team `ownerId` (docs/team-design.md §6.1,
 * board 14 frame 75): true when managed runners are on, the account is a team, the member has no seat machine yet, and
 * `noMachineReason` finds no bar (not a viewer, plan started, seat available).
 */
export async function canEnsureOwnCloudMachine(
  db: Pick<Tx, 'managedRunner' | 'account'>, ownerId: string, personId: string | null | undefined, gateEnabled: boolean,
): Promise<boolean> {
  if (!gateEnabled || !personId || ownerId === personId) return false;
  const own = await db.managedRunner.findFirst({ where: theirMachine(ownerId, personId), select: { id: true } });
  if (own) return false;
  return (await noMachineReason(db, ownerId, personId)) === null;
}

/** What a machine is read with to say whose it is. */
export const WHOSE_MACHINE = { ownerId: true, assignedToId: true, teamShared: true, owner: { select: { kind: true } } } as const satisfies Prisma.ManagedRunnerSelect;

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

/** Why a member of a team cannot have a seat machine made for them, or null when they can. The Team Cloud Machine takes no seat. */
export async function noMachineReason(
  db: Pick<Tx, 'account'>, accountId: string, personId: string,
): Promise<ManagedRunnerReason | null> {
  if (accountId === personId) return null;
  const { members, _count, ...team } = await db.account.findUniqueOrThrow({
    where: { id: accountId },
    select: {
      seats: true, ...BILLED, members: { where: { ...SEATED, userId: personId }, select: { userId: true } },
      _count: { select: { members: { where: SEATED }, managedRunners: { where: { teamShared: false } } } },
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

/** Whether a team is open and its plan has started, so it may have its Team Cloud Machine made. */
export async function teamPlanStarted(db: Pick<Tx, 'account'>, accountId: string): Promise<boolean> {
  const team = await db.account.findFirst({
    where: { id: accountId, kind: 'TEAM', closedAt: null },
    select: { seats: true, ...BILLED, _count: { select: { members: { where: SEATED } } } },
  });
  return !!team && teamTerms(team, team._count.members).started;
}

/** What a team that was just made asks of managed runners. ManagedRunnerService provides it. */
export interface TeamFirstMachine {
  /** Records the team's shared Team Cloud Machine when the switch is on and the team's plan has started.
   *  Never throws and never waits for the machine to run. */
  teamMade(accountId: string, ownerId: string): Promise<void>;
}

/** The DI token AccountsService injects it by. */
export const TEAM_FIRST_MACHINE = Symbol('TEAM_FIRST_MACHINE');

/**
 * One page of the teams that never had a Team Cloud Machine (`teamShared = true`), by id after `after`, each with the
 * owner longest in it (for the registration audit entry). Teams that already have seat machines are included; a Team
 * Cloud Machine that was deleted keeps its row, so its team is not given another.
 */
export async function teamsWithoutMachine(
  db: Pick<Tx, 'account'>, after: string | null, take: number,
): Promise<Array<{ accountId: string; ownerId: string }>> {
  const owner = { role: 'OWNER', removedAt: null, user: { disabledAt: null } } satisfies Prisma.AccountMemberWhereInput;
  const teams = await db.account.findMany({
    where: { kind: 'TEAM', closedAt: null, managedRunners: { none: { teamShared: true } }, members: { some: owner }, ...(after ? { id: { gt: after } } : {}) },
    select: { id: true, members: { where: owner, orderBy: [{ addedAt: 'asc' }, { userId: 'asc' }], take: 1, select: { userId: true } } },
    orderBy: { id: 'asc' },
    take,
  });
  return teams.map(({ id, members }) => ({ accountId: id, ownerId: members[0].userId }));
}

/** The people a write names (rank 10, common/lock-order.ts), then the team (12), whose members and machines change under it. */
async function lockTeam(tx: Tx, accountId: string, people: string[]): Promise<void> {
  if (people.length > 0) {
    await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ANY(${people}::uuid[]) ORDER BY "id" FOR KEY SHARE`;
  }
  await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${accountId}::uuid FOR NO KEY UPDATE`;
}

/** The seat a new machine of a member takes, or the machine they have. Two who ask at once do not both get the last one. */
export async function takeSeat(
  tx: Tx, accountId: string, personId: string,
): Promise<{ theirs: ManagedRunner } | { theirs: null; seat: number; assignedToId: string; memberName: string | null }> {
  await lockTeam(tx, accountId, [personId]);
  const theirs = await tx.managedRunner.findFirst({ where: theirMachine(accountId, personId) });
  if (theirs) return { theirs };
  const reason = await noMachineReason(tx, accountId, personId);
  if (reason) throw reason.code === MANAGED_RUNNER_SEATS_TAKEN ? new ConflictException(reason) : new ForbiddenException(reason);
  const [made, person] = await Promise.all([
    tx.managedRunner.findMany({ where: { ownerId: accountId, teamShared: false }, select: { seat: true } }),
    tx.user.findUnique({ where: { id: personId }, select: { name: true } }),
  ]);
  let seat = 1;
  while (made.some((machine) => machine.seat === seat)) seat += 1;
  return { theirs: null, seat, assignedToId: personId, memberName: person?.name ?? null };
}

/** Locks the team to claim its one Team Cloud Machine slot (`teamShared = true`, `seat = 0`). */
export async function takeTeamMachine(
  tx: Tx, accountId: string, actorId: string,
): Promise<{ existing: ManagedRunner } | { existing: null; allowed: boolean }> {
  await lockTeam(tx, accountId, [actorId]);
  const existing = await tx.managedRunner.findFirst({ where: { ownerId: accountId, teamShared: true } });
  if (existing) return { existing };
  if (!(await teamPlanStarted(tx, accountId))) return { existing: null, allowed: false };
  return { existing: null, allowed: true };
}

/**
 * Takes a person's seat machine of a team from them, of every team without `accountId`, once they left it or only view
 * it. The machine and its disk stay the team's, its browser is cleared, and unless somebody gave it a custom name its
 * display name returns to "Cloud Machine N". Called with the team locked. Answers the runners, to be woken for the clear.
 */
export async function giveBackMachine(tx: Tx, userId: string, accountId?: string): Promise<string[]> {
  const given = await tx.managedRunner.updateManyAndReturn({
    where: { assignedToId: userId, ownerId: accountId },
    data: { assignedToId: null },
    select: { runnerId: true, seat: true, customName: true },
  });
  given.sort((a, b) => a.runnerId.localeCompare(b.runnerId));
  const now = new Date();
  for (const { runnerId, seat, customName } of given) {
    await tx.runner.update({
      where: { id: runnerId },
      data: {
        browserClearRequestedAt: now,
        ...(!customName ? { displayName: teamMachineName(seat) } : {}),
      },
    });
  }
  return given.map(({ runnerId }) => runnerId);
}

/** Who may wake or manage (`sleep`/`retry`/`update-now`/`delete`) the Team Cloud Machine. */
export async function assertCanOperateTeamMachine(
  db: Pick<Tx, 'accountMember'>,
  ownerId: string,
  actorId: string,
  action: 'wake' | 'manage',
): Promise<void> {
  if (ownerId === actorId) return;
  if (action === 'manage') {
    await assertAdmin(db, ownerId, actorId, 'Only an admin can manage the Team Cloud Machine');
    return;
  }
  const role = (await roleIn(db, ownerId, actorId)) ?? 'VIEWER';
  if (!roleCovers(role, 'MEMBER')) {
    throw teamRoleRefusal(role, 'MEMBER', 'A viewer cannot wake the Team Cloud Machine');
  }
}

/** Action flags a reader has on the Team Cloud Machine, for `GET /runners/:id/managed`. */
export function teamMachineActionPermissions(
  role: AccountRole | undefined,
): { canWake: boolean; canManage: boolean } {
  if (!role) return { canWake: false, canManage: false };
  return { canWake: roleCovers(role, 'MEMBER'), canManage: roleCovers(role, 'ADMIN') };
}

/** 409: a member has one Cloud Machine in a team. */
export const MEMBER_HAS_MACHINE = 'MEMBER_HAS_MACHINE';

/** Whose a team's seat Cloud Machine is from here on: a member's who has none, or nobody's. Refuses 409 on the Team Cloud Machine. */
export async function assignMachine(
  prisma: PrismaService, logger: Logger, accountId: string, actorId: string, runnerId: string, userId: string | null,
): Promise<{ assignedTo: { id: string; name: string } | null; wake: string[] }> {
  return withTransactionRetry(prisma, async (tx) => {
    await lockTeam(tx, accountId, userId ? [actorId, userId] : [actorId]);
    await assertAdmin(tx, accountId, actorId, "Only an admin can assign a team's Cloud Machine");
    const machine = await tx.managedRunner.findFirst({
      where: { runnerId, ownerId: accountId, owner: { kind: 'TEAM' } },
      select: { id: true, seat: true, teamShared: true, customName: true, assignedToId: true, runner: { select: { name: true, displayName: true } } },
    });
    if (!machine) throw new NotFoundException('This team has no Cloud Machine with this id');
    if (machine.teamShared) {
      throw new ConflictException({
        code: TEAM_CLOUD_MACHINE_NOT_ASSIGNABLE,
        message: 'The Team Cloud Machine is shared by the team and cannot be assigned to a member.',
      });
    }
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
    const nextName = machine.customName ? undefined : seatMachineName(machine.seat, member?.user.name ?? null);
    const clearedBrowser = machine.assignedToId !== null;
    if (nextName !== undefined || clearedBrowser) {
      await tx.runner.update({
        where: { id: runnerId },
        data: {
          ...(nextName !== undefined ? { displayName: nextName } : {}),
          ...(clearedBrowser ? { browserClearRequestedAt: new Date() } : {}),
        },
      });
    }
    const wake = clearedBrowser ? [runnerId] : [];
    await recordForTeam(tx, accountId, actorId, 'team.machine_assigned', {
      runnerId, name: machine.runner.displayName || machine.runner.name, userId, personId: machine.assignedToId,
    });
    return { assignedTo, wake };
  }, loggedRetry(logger, 'teamMachines.assign'));
}
