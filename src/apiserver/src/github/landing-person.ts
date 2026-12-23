import type { Prisma } from '@prisma/client';
import { answerersOf, type WorkRef } from '../push/work-recipient';

type Db = Parameters<typeof answerersOf>[0] & Pick<Prisma.TransactionClient, 'accountMember' | 'githubConnection' | 'runner'>;

/**
 * Whose landing this is: a personal account's owner, and in a team the member the work answers to (docs/team-design.md
 * §5, §8.2), whose own GitHub connection it is pushed with under Push as me and who is told what became of it. The
 * account's own id, which no connection and no device is of, once that member has left or only looks on.
 */
export async function landingPerson(db: Db, ownerId: string, work: WorkRef): Promise<string> {
  const [person] = await answerersOf(db, ownerId, [work]);
  if (!person || person === ownerId) return ownerId;
  const member = await db.accountMember.findFirst({
    where: { accountId: ownerId, userId: person, removedAt: null, role: { not: 'VIEWER' } },
    select: { userId: true },
  });
  return member?.userId ?? ownerId;
}

/** Whoever leaves a team takes their answer with them, and is asked again if they join again. */
export const PUSH_AS_ME_UNANSWERED = { pushAsMeAnswer: null, pushAsMeAnsweredAt: null } as const;

/**
 * The person whose GitHub connection Push as me may use for this landing, null when it may use nobody's: in a team the
 * member it answers to, and only once they have allowed this team to (docs/team-design.md §8.2). A person's own account
 * asks nothing. The token goes to the runner that lands: one of the team's, or that member's own, and never another
 * member's (§6.1), whose landings of this work open a pull request.
 */
export async function pushAsMePerson(db: Db, ownerId: string, work: WorkRef, runnerId: string): Promise<string | null> {
  const personId = await landingPerson(db, ownerId, work);
  if (personId === ownerId) return ownerId;
  const allowed = await db.accountMember.findFirst({
    where: { accountId: ownerId, userId: personId, removedAt: null, role: { not: 'VIEWER' }, pushAsMeAnswer: 'ALLOWED' },
    select: { userId: true },
  });
  if (!allowed) return null;
  const runner = await db.runner.findFirst({
    where: { id: runnerId, OR: [{ ownerId }, { addedTo: { some: { accountId: ownerId, personId } } }] },
    select: { id: true },
  });
  return runner ? personId : null;
}

/** Whether a hand-out may choose Push as me for this landing: whose connection it would use allows it, and is live. */
export async function canPushAsMe(db: Db, ownerId: string, work: WorkRef, runnerId: string): Promise<boolean> {
  const personId = await pushAsMePerson(db, ownerId, work, runnerId);
  return personId !== null && githubConnected(db, personId);
}

/** Whether this person's GitHub connection is one GitHub still takes (docs/design/protected-branch-landing.md §3 rule 4). */
export async function githubConnected(db: Pick<Db, 'githubConnection'>, personId: string): Promise<boolean> {
  const row = await db.githubConnection.findFirst({ where: { ownerId: personId, refreshExpiresAt: { gt: new Date() } }, select: { id: true } });
  return row !== null;
}
