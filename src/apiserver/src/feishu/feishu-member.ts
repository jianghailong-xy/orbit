import type { AccountRole, Prisma, PrismaClient } from '@prisma/client';
import { roleCovers } from '../auth/team-role';
import type { WorkViewer } from '../auth/work-visibility';

/** The member of a team an event of the team's app acts as (docs/team-design.md §8.2). */
export interface FeishuMemberActor {
  userId: string;
  role: AccountRole;
  /** Where the sessions they start in a direct message open; null is the app's own default. */
  defaultWorkspaceId: string | null;
}

/**
 * What the sender of a Feishu event sees of the account's work (docs/team-design.md §7.1). An event does not pass the
 * door a request's own is asked at, so whatever one names is asked of this. In a personal account it is all of it.
 */
export const feishuViewerOf = (actor: { ownerId: string; actorId: string }): WorkViewer => ({ ownerId: actor.ownerId, people: [actor.actorId] });

/**
 * Who `openId` is in the team whose app `app` is, or null when it is nobody who may act there: an open_id no member
 * connected, one whose member has left or whose sign-in is disabled, and a VIEWER, who writes nothing in a team. Read
 * for each event, so a member removed from the team is refused from their next message on.
 */
export async function feishuMemberOf(
  db: PrismaClient | Prisma.TransactionClient, app: { appId: string; ownerId: string }, openId: string,
): Promise<FeishuMemberActor | null> {
  if (!openId) return null;
  const row = await db.feishuMember.findUnique({
    where: { appId_openId: { appId: app.appId, openId } },
    select: { userId: true, defaultWorkspaceId: true },
  });
  const role = row ? await feishuRoleOf(db, app.ownerId, row.userId) : null;
  return row && role ? { ...row, role } : null;
}

/** The role `userId` acts with through the team's Feishu app, null when they may not act there. */
export async function feishuRoleOf(
  db: PrismaClient | Prisma.TransactionClient, accountId: string, userId: string,
): Promise<AccountRole | null> {
  const member = await db.accountMember.findFirst({
    where: { accountId, userId, removedAt: null, user: { disabledAt: null } },
    select: { role: true },
  });
  return member && roleCovers(member.role, 'MEMBER') ? member.role : null;
}

/** The open_id of `userId` in the team's app while they may act there: where their alerts go. Null when nowhere. */
export async function feishuOpenIdOf(
  db: PrismaClient | Prisma.TransactionClient, app: { appId: string; ownerId: string }, userId: string,
): Promise<{ openId: string; name: string | null } | null> {
  const row = await db.feishuMember.findUnique({
    where: { appId_userId: { appId: app.appId, userId } },
    select: { openId: true, name: true },
  });
  return row && (await feishuRoleOf(db, app.ownerId, userId)) ? row : null;
}
