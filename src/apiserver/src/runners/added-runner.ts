import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * Which work a runner takes (docs/team-design.md §6.1).
 *
 * A runner takes the work of the account it belongs to. A member's own runner also takes a team's once they added it to
 * that team (`AddedRunner`): only what they asked for themselves until they open it, then any member's. Everything that
 * sends work to a machine asks here: placement, the claim, the inbox, and the features that pick a machine by themselves,
 * which ask for nobody and so are never sent to a runner that is not open.
 */

/** The runners that take work of `accountId` that `person` asked for, or nobody did. */
export function runnersTaking(accountId: string, person?: string | null): Prisma.RunnerWhereInput {
  return {
    OR: [
      { ownerId: accountId },
      { addedTo: { some: { accountId, OR: [{ opened: true }, ...(person ? [{ personId: person }] : [])] } } },
    ],
  };
}

/**
 * Whose runner takes this work before it is open: the member who asked for it, while they also answer for it. Work handed
 * over is somebody else's to decide on, so it is nobody's here.
 */
export function onlyPersonOf(work: { requestedById: string | null; responsibleId: string | null }): string | null {
  return !work.responsibleId || work.responsibleId === work.requestedById ? work.requestedById : null;
}

/** Every runner that works for an account, its own and those added to it, open or not: for reading the one a row names. */
export function runnersIn(accountId: string): Prisma.RunnerWhereInput {
  return { OR: [{ ownerId: accountId }, { addedTo: { some: { accountId } } }] };
}

/** The accounts whose work a runner may do: its own, and the teams it is added to. What it takes of theirs is above. */
export async function accountsOfRunner(
  db: Pick<Prisma.TransactionClient, 'addedRunner'>, runner: { id: string; ownerId: string },
): Promise<string[]> {
  const added = await db.addedRunner.findMany({ where: { runnerId: runner.id }, select: { accountId: true } });
  return [runner.ownerId, ...added.map((row) => row.accountId)];
}

/** The runners added to an account that do not take what `person` asks for. */
export async function runnersNotTaking(
  db: Pick<Prisma.TransactionClient, 'addedRunner'>, accountId: string, person: string | null,
): Promise<Set<string>> {
  const closed = await db.addedRunner.findMany({
    where: { accountId, opened: false, ...(person ? { personId: { not: person } } : {}) }, select: { runnerId: true },
  });
  return new Set(closed.map((row) => row.runnerId));
}

/** `accountsOfRunner` as a set in SQL. */
export function runnerAccountsSql(runnerId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT own."owner_id" FROM "runner" own WHERE own."id" = ${runnerId}
    UNION ALL SELECT added."account_id" FROM "added_runner" added WHERE added."runner_id" = ${runnerId})`;
}

/** `runnersTaking` over a workspace's machines: one is on the account's own runner or on one added to it, so no account is asked. */
export function machinesTaking(person?: string | null): Prisma.WorkspaceMachineWhereInput {
  return { OR: [{ personId: null }, { added: { opened: true } }, ...(person ? [{ personId: person }] : [])] };
}

/** `machinesTaking` in SQL, for the machine row `machine`. */
export function machineTakesSql(machine: string, person: Prisma.Sql = Prisma.sql`NULL::uuid`): Prisma.Sql {
  const m = Prisma.raw(machine);
  return Prisma.sql`(${m}."person_id" IS NULL OR ${m}."person_id" = ${person} OR EXISTS (
    SELECT 1 FROM "added_runner" added
     WHERE added."runner_id" = ${m}."runner_id" AND added."account_id" = ${m}."owner_id" AND added."opened"))`;
}

/**
 * Whether runner `runnerId` takes session `session`'s next turn. Until it is open that is a session its person asked for
 * and still answers for, with no message of somebody else's waiting in it.
 */
export function runnerTakesSessionSql(runnerId: Prisma.Sql, session: string): Prisma.Sql {
  const s = Prisma.raw(session);
  return Prisma.sql`(${s}."owner_id" = (SELECT own."owner_id" FROM "runner" own WHERE own."id" = ${runnerId}) OR EXISTS (
    SELECT 1 FROM "added_runner" added
     WHERE added."runner_id" = ${runnerId} AND added."account_id" = ${s}."owner_id"
       AND (added."opened" OR (added."person_id" = ${s}."requested_by_id"
         AND added."person_id" = COALESCE(${s}."responsible_id", ${s}."requested_by_id")
         AND NOT EXISTS (
           SELECT 1 FROM "conversation_turn" theirs
            WHERE theirs."session_id" = ${s}."id" AND theirs."status" = 'PENDING' AND theirs."sent_by_id" <> added."person_id")))))`;
}

/** Which of these sessions runner `runnerId` takes now: a merge or a commit somebody pressed is handed over only for one. */
export async function sessionsTaken(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>, runnerId: string, sessionIds: string[],
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT s."id" FROM "session" s
     WHERE s."id" = ANY(${sessionIds}::uuid[]) AND ${runnerTakesSessionSql(Prisma.sql`${runnerId}::uuid`, 's')}`;
  return new Set(rows.map((row) => row.id));
}

/** What a queued session waits with on a runner that does not take it (queue/hold-notice.ts). */
export const RUNNER_NOT_OPENED_ERROR = "This runner is a member's own and takes only the work they asked for. "
  + 'It starts here once they open the runner to the team.';
export const RUNNER_NOT_ADDED_ERROR = "This runner is a member's own and is not added to the team any more. "
  + 'It starts here once they add the runner again.';

/** Which of the two a session on `runnerId` waits with; NULL while the runner takes it. */
export function runnerHoldSql(runnerId: Prisma.Sql, session: string): Prisma.Sql {
  return Prisma.sql`CASE
    WHEN ${runnerTakesSessionSql(runnerId, session)} THEN NULL
    WHEN EXISTS (SELECT 1 FROM "added_runner" added
                  WHERE added."runner_id" = ${runnerId} AND added."account_id" = ${Prisma.raw(session)}."owner_id")
      THEN ${RUNNER_NOT_OPENED_ERROR}::text
    ELSE ${RUNNER_NOT_ADDED_ERROR}::text END`;
}

/** The request named a runner that does not take this person's work. */
export const RUNNER_NOT_OPENED = 'RUNNER_NOT_OPENED';
export const RUNNER_NOT_ADDED = 'RUNNER_NOT_ADDED';

export function runnerNotOpened(name: string, person: string): ConflictException {
  return new ConflictException({
    code: RUNNER_NOT_OPENED,
    message: `${name} is ${person}'s own runner and takes only the work they asked for. They can open it to the team on the runner's page.`,
  });
}

export function runnerNotAdded(name: string): ConflictException {
  return new ConflictException({
    code: RUNNER_NOT_ADDED,
    message: `${name} is a member's own runner and is not added to this team any more. Start on another machine, or ask its person to add it again.`,
  });
}

/**
 * Why `runnerId` does not take work of `accountId` that `person` asks for, or null when it does. Somebody asking in their own
 * account has only its own runners, so nothing is read for them.
 */
export async function runnerRefusal(
  db: Pick<Prisma.TransactionClient, 'runner'>, runnerId: string, accountId: string, person: string | null | undefined,
): Promise<ConflictException | null> {
  if (person === accountId) return null;
  const runner = await db.runner.findUnique({
    where: { id: runnerId },
    select: {
      ownerId: true, name: true, displayName: true,
      addedTo: { where: { accountId }, select: { opened: true, personId: true, member: { select: { user: { select: { name: true } } } } } },
    },
  });
  if (!runner || runner.ownerId === accountId) return null;
  const name = runner.displayName || runner.name;
  const [added] = runner.addedTo;
  if (!added) return runnerNotAdded(name);
  return added.opened || added.personId === person ? null : runnerNotOpened(name, added.member.user.name);
}

/** What the notice below reads of a runner. */
export const SHARED_RUNNER = {
  owner: { select: { kind: true } },
  addedTo: {
    where: { opened: true }, orderBy: { accountId: 'asc' }, select: { member: { select: { account: { select: { name: true } } } } },
  },
} satisfies Prisma.RunnerSelect;

/**
 * What a runner's page says where other members' agents run on the machine too: a team's own runner, or a member's that is
 * open to a team. A private session is private in Orbit, not on that disk (docs/team-design.md §7.3).
 */
export function sharedRunnerNotice(
  runner: Partial<Prisma.RunnerGetPayload<{ select: typeof SHARED_RUNNER }>>,
): string | null {
  const teams = (runner.addedTo ?? []).map(({ member }) => member.account.name);
  if (runner.owner?.kind !== 'TEAM' && teams.length === 0) return null;
  const who = teams.length === 0
    ? "Other members' agents also run on this machine"
    : `This runner is open to ${teams.join(' and ')}, so other members' agents also run on this machine`;
  return `${who}, as the same machine account. A private session leaves its worktree and the engine's memory here: `
    + 'an agent of another member can read them, and can act on that session. Orbit does not keep them apart on one machine. '
    + 'Run work that must stay private on a runner only you use.';
}
