import type { Prisma } from '@prisma/client';
import { answerersOf, type WorkRef } from '../push/work-recipient';

type Db = Parameters<typeof answerersOf>[0] & Pick<Prisma.TransactionClient, 'accountMember' | 'githubConnection'>;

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

/** Whether this person's GitHub connection is one GitHub still takes (docs/design/protected-branch-landing.md §3 rule 4). */
export async function githubConnected(db: Pick<Db, 'githubConnection'>, personId: string): Promise<boolean> {
  const row = await db.githubConnection.findFirst({ where: { ownerId: personId, refreshExpiresAt: { gt: new Date() } }, select: { id: true } });
  return row !== null;
}
