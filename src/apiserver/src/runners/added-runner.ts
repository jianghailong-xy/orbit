import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { sessionTurnStateSql } from '../sessions/session-turn-state';

/**
 * Which work a runner takes (docs/team-design.md §6.1).
 *
 * A runner takes the work of the account it belongs to. A member's own runner also takes a team's once they added it to
 * that team (`AddedRunner`): only what they asked for themselves until they open it, then any member's. Everything that
 * sends work to a machine asks here: placement, the claim, the inbox, and the features that pick a machine by themselves,
 * which ask for nobody and so are never sent to a runner that is not open. So does everything that hands a runner more of a
 * session it already holds, which it is given only while it works for that session, or until what runs there has finished.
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

/** `runnersTaking` in SQL, for one runner. `untilOpen`: what else has to hold while it is not open. */
export function runnerTakesSql(
  runnerId: Prisma.Sql, account: Prisma.Sql, person: Prisma.Sql, untilOpen: Prisma.Sql = Prisma.empty,
): Prisma.Sql {
  return Prisma.sql`(${account} = (SELECT own."owner_id" FROM "runner" own WHERE own."id" = ${runnerId}) OR EXISTS (
    SELECT 1 FROM "added_runner" added
     WHERE added."runner_id" = ${runnerId} AND added."account_id" = ${account}
       AND (added."opened" OR (added."person_id" = ${person} ${untilOpen}))))`;
}

/** `runnersTaking` in SQL, as the ids of the runners. */
export function runnersTakingSql(account: Prisma.Sql, person: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT own."id" FROM "runner" own WHERE own."owner_id" = ${account}
    UNION ALL SELECT added."runner_id" FROM "added_runner" added
     WHERE added."account_id" = ${account} AND (added."opened" OR added."person_id" = ${person}))`;
}

/** `onlyPersonOf` in SQL, for the session `s`. */
export const onlyPersonSql = (s: Prisma.Sql) => Prisma.sql`CASE
  WHEN COALESCE(${s}."responsible_id", ${s}."requested_by_id") = ${s}."requested_by_id" THEN ${s}."requested_by_id" END`;

/** Whether runner `runnerId` works for session `session`. Until it is open that is one its person asked for and still answers for. */
export function runnerWorksForSql(runnerId: Prisma.Sql, session: string): Prisma.Sql {
  const s = Prisma.raw(session);
  return runnerTakesSql(runnerId, Prisma.sql`${s}."owner_id"`, onlyPersonSql(s));
}

/** Whether it takes the session's next turn: it works for it and, until it is open, no message of somebody else's waits in it. */
export function runnerTakesSessionSql(runnerId: Prisma.Sql, session: string): Prisma.Sql {
  const s = Prisma.raw(session);
  return runnerTakesSql(runnerId, Prisma.sql`${s}."owner_id"`, onlyPersonSql(s), Prisma.sql`AND NOT EXISTS (
    SELECT 1 FROM "conversation_turn" theirs
     WHERE theirs."session_id" = ${s}."id" AND theirs."status" = 'PENDING' AND theirs."sent_by_id" <> added."person_id")`);
}

/**
 * Whether it is still given what the session needs there. It is while it works for it. Once it was closed or taken back it is
 * until what runs there has finished, the turn, a SubAgent or a workflow, and only while its person is in the team.
 */
export function runnerServesSql(runnerId: Prisma.Sql, session: string): Prisma.Sql {
  const s = Prisma.raw(session);
  return Prisma.sql`(${runnerWorksForSql(runnerId, session)} OR (
    (${s}."assigned_runner_id" = ${runnerId} AND (${sessionTurnStateSql(session)} = 'IN_FLIGHT' OR EXISTS (
        SELECT 1 FROM "subagent_workflow_run" flow WHERE flow."session_id" = ${s}."id" AND flow."status" = 'RUNNING'))
      OR EXISTS (
        SELECT 1 FROM "subagent_run" run
         WHERE run."session_id" = ${s}."id" AND run."status" = 'RUNNING'
           AND COALESCE(run."target_runner_id", ${s}."assigned_runner_id") = ${runnerId}))
    AND EXISTS (
      SELECT 1 FROM "runner" own JOIN "account_member" person ON person."user_id" = own."owner_id"
       WHERE own."id" = ${runnerId} AND person."account_id" = ${s}."owner_id" AND person."removed_at" IS NULL)))`;
}

type Raw = Pick<Prisma.TransactionClient, '$queryRaw'>;

async function sessionsWhere(db: Raw, rule: typeof runnerWorksForSql, runnerId: string, sessionIds: string[]): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT s."id" FROM "session" s
     WHERE s."id" = ANY(${sessionIds}::uuid[]) AND ${rule(Prisma.sql`${runnerId}::uuid`, 's')}`;
  return new Set(rows.map((row) => row.id));
}

/** Which of these sessions the runner works for now: a merge, a commit or a file somebody asked for is handed over only for one. */
export const sessionsWorkedFor = (db: Raw, runnerId: string, sessionIds: string[]) =>
  sessionsWhere(db, runnerWorksForSql, runnerId, sessionIds);

/** Which of these it is still given what they need of (`runnerServesSql`). */
export const sessionsServed = (db: Raw, runnerId: string, sessionIds: string[]) =>
  sessionsWhere(db, runnerServesSql, runnerId, sessionIds);

/** Refuses what a runner asks for a session it is given nothing of any more, with why. */
export async function assertSessionServed(
  db: Raw & Pick<Prisma.TransactionClient, 'runner'>, runnerId: string,
  session: { id: string; ownerId: string; requestedById: string | null; responsibleId: string | null },
): Promise<void> {
  if ((await sessionsServed(db, runnerId, [session.id])).has(session.id)) return;
  const refusal = await runnerRefusal(db, runnerId, session.ownerId, onlyPersonOf(session));
  throw new ForbiddenException(refusal?.getResponse() ?? 'session does not belong to this runner');
}

/** A merge or a commit nobody will do there any more. */
const NOT_DONE_THERE = "The runner this ran on is a member's own and stopped taking this session's work before it could do this.";

/** Ends the merges and commits that wait for the runner to pick them up in sessions it does not work for: each says so. */
export async function endUnclaimed(tx: Prisma.TransactionClient, runnerId: string): Promise<string[]> {
  const waiting = await tx.$queryRaw<Array<{ id: string; merge: boolean; commit: boolean }>>`
    SELECT s."id", s."merge_status" = 'pending' AND s."merge_operation_owner" IS NULL AS "merge",
           s."commit_status" = 'pending' AND s."commit_operation_owner" IS NULL AS "commit"
      FROM "session" s
     WHERE s."assigned_runner_id" = ${runnerId}::uuid
       AND ((s."merge_status" = 'pending' AND s."merge_operation_owner" IS NULL)
         OR (s."commit_status" = 'pending' AND s."commit_operation_owner" IS NULL))
       AND NOT ${runnerWorksForSql(Prisma.sql`${runnerId}::uuid`, 's')}
     ORDER BY s."id" FOR UPDATE`;
  for (const { id, merge, commit } of waiting) {
    await tx.session.update({
      where: { id },
      data: {
        ...(merge ? { mergeStatus: 'error', mergeError: NOT_DONE_THERE } : {}),
        ...(commit ? { commitStatus: 'error', commitError: NOT_DONE_THERE } : {}),
      },
    });
  }
  return waiting.map(({ id }) => id);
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

/** What a machine is read with to say whose work it takes. */
export const MACHINE_ADDED = {
  personId: true, added: { select: { opened: true, member: { select: { user: { select: { name: true } } } } } },
} as const satisfies Prisma.WorkspaceMachineSelect;
export type MachineAdded = Prisma.WorkspaceMachineGetPayload<{ select: typeof MACHINE_ADDED }> & {
  runner: { name: string; displayName: string | null };
};

/** `machinesTaking` of one machine that was read: why it does not take what `person` asks for, or null when it does. */
export function machineRefusal({ added, personId, runner }: MachineAdded, person: string | null | undefined): ConflictException | null {
  return !added || added.opened || personId === person ? null : runnerNotOpened(runner.displayName || runner.name, added.member.user.name);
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
  owner: { select: { kind: true, name: true } },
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
