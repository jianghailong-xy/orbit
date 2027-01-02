import { Prisma } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import { followedBy } from '../accounts/work-handover';

/**
 * Who a piece of work belongs to (docs/team-design.md §5): the member who asked for it, and the one who answers for it
 * now, who is the requester until it is handed over.
 *
 * A person's own request names them (`AuthUser.actorId`). Work an agent or Orbit itself makes takes its person from what
 * it was made for, which is what this file reads. In a personal account every answer is the account's one person, so a
 * reader that is given nobody falls back to the account's id, and migration 2360's trigger fills the same.
 */

/** The people of a row of session, task, project or schedule. */
export const WORK_PEOPLE = { requestedById: true, responsibleId: true } as const;

/** The one who answers for it now, or the requester once nobody does. */
export function personOf(work: { requestedById: string | null; responsibleId: string | null } | null | undefined): string | undefined {
  return work?.responsibleId ?? work?.requestedById ?? undefined;
}

/** `personOf` in SQL, for the row `alias`. */
export const personSql = (alias: string): string => `COALESCE(${alias}."responsible_id", ${alias}."requested_by_id")`;

/** What `spenderOf` reads of a session, a task or a schedule. */
export interface SpendingWork {
  ownerId: string;
  requestedById: string | null;
  responsibleId: string | null;
}

/**
 * The person whose use of a key or a pool this is: the one who answers for the work. A pool's share caps and its record
 * of who spent what name people, in a team as in a personal account.
 */
export function spenderOf(work: SpendingWork): string {
  return personOf(work) ?? work.ownerId;
}

/** `personOf` for a project named by id: the one Orbit acts for when it opens a session about it. */
export async function personOfProject(
  db: { project: Pick<Prisma.TransactionClient['project'], 'findUnique'> },
  projectId: string,
): Promise<string | undefined> {
  return personOf(await db.project.findUnique({ where: { id: projectId }, select: WORK_PEOPLE }));
}

/**
 * The turns a person sent that a session is working on now, oldest first: the message it answers and those written into
 * it while it ran. Selected beside WORK_PEOPLE on the session an agent asks from.
 */
export const RUNNING_SENDERS = {
  where: { status: 'IN_FLIGHT', sentById: { not: null } },
  orderBy: { seq: 'asc' },
  select: { sentById: true },
} as const satisfies Prisma.Session$turnsArgs;

/** What `askerOf` reads of a session. */
export const SESSION_ASKER = { ...WORK_PEOPLE, turns: RUNNING_SENDERS } as const;

/**
 * Who asked for what an agent makes in this session now (§5: "asked the agent that created it"): the member whose
 * message it is answering, and the session's own person when nobody sent the turn it is on.
 */
export function askerOf(
  session: { requestedById: string | null; responsibleId: string | null; turns: Array<{ sentById: string | null }> } | null | undefined,
): string | undefined {
  return session?.turns?.[0]?.sentById ?? personOf(session);
}

/** `askerOf` for a session named by id. */
export async function askerInSession(
  db: { session: Pick<Prisma.TransactionClient['session'], 'findUnique'> },
  sessionId: string | null | undefined,
): Promise<string | undefined> {
  if (!sessionId) return undefined;
  return askerOf(await db.session.findUnique({ where: { id: sessionId }, select: SESSION_ASKER }));
}

/** `askerOf` in SQL, for the session named. */
export const askerSql = (sessionId: string): Prisma.Sql => Prisma.sql`(
  SELECT COALESCE(
    (SELECT sender."sent_by_id" FROM "conversation_turn" sender
      WHERE sender."session_id" = asking."id" AND sender."status" = 'IN_FLIGHT' AND sender."sent_by_id" IS NOT NULL
      ORDER BY sender."seq" LIMIT 1),
    asking."responsible_id", asking."requested_by_id")
    FROM "session" asking WHERE asking."id" = ${sessionId}::uuid)`;

/**
 * The person whose preferences a piece of work runs with: its permission mode default, orchestration, model routing and
 * how many tasks it may create without a card. Each of those decides what is done without asking, so it is the choice of
 * the one who would be asked, the responsible person (§5). In a personal account that is the account's own user, which is
 * what a row with nobody named reads.
 */
export const WORK_PREFERENCES = {
  responsible: { select: { preferences: true } },
  owner: { select: { user: { select: { preferences: true } } } },
} as const;

export function preferencesHolderOf<P>(work: { responsible: P | null; owner: { user: P | null } }): P | null {
  return work.responsible ?? work.owner.user;
}

/** The doors a person opens a conversation at with their own words (`Session.openedBy`). */
const OPENED_WITH_A_PERSONS_WORDS: readonly string[] = ['PERSON', 'WIKI_CHAT', 'DRIVE_CHAT'];

/**
 * The sender of a session's opening turn (docs/team-design.md §5.1): its requester, when the opening is their own words.
 * A task's prompt, another session's and one Orbit wrote are nobody's here. A Feishu message is its sender's in a team,
 * where everyone the bot serves is a member (§8.2); in a personal account it may be somebody else's, whom the turn names
 * by itself (`externalSender`), so it is nobody's here.
 */
export function openingSenderOf(session: {
  ownerId: string;
  requestedById: string | null;
  openedBy: string;
  promptByOrbit: boolean;
  parentSessionId: string | null;
  taskId: string | null;
}): { sentById?: string } {
  const own = (OPENED_WITH_A_PERSONS_WORDS.includes(session.openedBy)
      || (session.openedBy === 'FEISHU' && session.requestedById !== session.ownerId))
    && !session.promptByOrbit && !session.parentSessionId && !session.taskId;
  return own && session.requestedById ? { sentById: session.requestedById } : {};
}

/**
 * Called under the team's account lock before ending a membership, including when a person closes their account. What they
 * were in charge of for another member goes back to that member, unless they left too or only view the team now; the rest
 * passes to the owners (docs/team-design.md §5, §7.4). An engine still running holds a gateway token that names the one
 * who leaves, and ending their membership ends their tokens: it goes on as the session's new person.
 *
 * Answers how many pieces of work passed to each person, for PushService.notifyWorkPassedOn to tell them once this has
 * committed. What moved to them together with what it is under, as a project's tasks do, is one piece with it.
 */
export async function handoverMemberWork(tx: Prisma.TransactionClient, accountId: string, userId: string): Promise<ReadonlyMap<string, number>> {
  const next = await tx.accountMember.findFirst({
    where: { accountId, userId: { not: userId }, removedAt: null, role: 'OWNER' },
    orderBy: { userId: 'asc' },
    select: { userId: true },
  });
  if (!next) throw new ConflictException('The team needs an owner before a member leaves');
  const theirs = Prisma.sql`w.owner_id = ${accountId}::uuid AND w.responsible_id = ${userId}::uuid`;
  const under = { session: Prisma.sql`ARRAY(${followedBy('w')})`, project: Prisma.sql`ARRAY[]::uuid[]`, task: Prisma.sql`ARRAY[w.project_id]`, schedule: Prisma.sql`ARRAY[]::uuid[]` };
  const moved: Array<{ id: string; to: string; under: Array<string | null> }> = [];
  for (const kind of ['session', 'project', 'task', 'schedule'] as const) {
    const returning = Prisma.sql`RETURNING w.id, w.responsible_id AS "to", ${under[kind]} AS under`;
    moved.push(...await tx.$queryRaw<typeof moved>(Prisma.sql`
      UPDATE "${Prisma.raw(kind)}" w SET responsible_id = w.requested_by_id, handed_over_to_owners = FALSE
      WHERE ${theirs} AND w.requested_by_id IN (
        SELECT user_id FROM account_member
        WHERE account_id = ${accountId}::uuid AND user_id <> ${userId}::uuid AND removed_at IS NULL AND role <> 'VIEWER')
      ${returning}`));
    moved.push(...await tx.$queryRaw<typeof moved>(Prisma.sql`
      UPDATE "${Prisma.raw(kind)}" w SET responsible_id = ${next.userId}::uuid, handed_over_to_owners = TRUE
      WHERE ${theirs}
      ${returning}`));
  }
  for (const token of ['key_gateway_token', 'orbit_model_token', 'pool_gateway_token']) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE ${Prisma.raw(token)} token SET user_id = session.responsible_id
        FROM session, account_member member
       WHERE session.id = token.session_id AND session.owner_id = ${accountId}::uuid AND token.user_id = ${userId}::uuid
         AND member.account_id = session.owner_id AND member.user_id = session.responsible_id
         AND member.user_id <> ${userId}::uuid AND member.removed_at IS NULL`);
  }
  const to = new Map(moved.map((work) => [work.id, work.to]));
  const received = new Map<string, number>();
  for (const work of moved) {
    if (work.under.some((id) => id !== null && to.get(id) === work.to)) continue;
    received.set(work.to, (received.get(work.to) ?? 0) + 1);
  }
  return received;
}
