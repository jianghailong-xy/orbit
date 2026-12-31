import type { PrismaClient } from '@prisma/client';
import { feishuDerivedUuid } from './feishu-derived-uuid';

export interface FeishuAnsweredChain {
  appId: string;
  chatId: string;
  rootMessageId: string;
  platform: string;
  /** A direct chat of the account's own person: not a group, nor somebody else's while the bot was open (§14.2). */
  own: boolean;
}

/**
 * The chain a session's words go back to, the one spoken in last as registerFeishuReply picks it, and who reads it; null
 * without one. For the words of turn `turnId`, a group made for the session while that turn ran comes after the others.
 */
export async function feishuAnsweredChain(
  db: Pick<PrismaClient, 'feishuThread' | 'feishuChatRoute' | 'conversationTurn'>, ownerId: string, sessionId: string, turnId?: string,
): Promise<FeishuAnsweredChain | null> {
  const ran = turnId === undefined ? null : await db.conversationTurn.findUnique({ where: { id: turnId }, select: { deliveredAt: true } });
  const madeSince = ran?.deliveredAt
    ? await db.feishuChatRoute.findMany({ where: { ownerId, sessionId, createdAt: { gt: ran.deliveredAt } }, select: { chatId: true } })
    : [];
  const last = (where: { chatId?: { notIn: string[] } }) => db.feishuThread.findFirst({
    where: { sessionId, ownerId, ...where }, orderBy: [{ lastSpokenAt: 'desc' }, { id: 'desc' }],
    select: { appId: true, chatId: true, rootMessageId: true, openAccessOpenId: true, isGroup: true, app: { select: { platform: true } } },
  });
  const chain = (madeSince.length > 0 ? await last({ chatId: { notIn: madeSince.map((route) => route.chatId) } }) : null) ?? (await last({}));
  if (!chain) return null;
  const { appId, chatId, rootMessageId } = chain;
  // A group's topic is known by its root too, after its route was removed (feishu-outbox.ts).
  const group = chain.isGroup || sessionId === feishuDerivedUuid('feishu-group-session', appId, rootMessageId)
    || (await db.feishuChatRoute.count({ where: { appId, chatId } })) > 0;
  return { appId, chatId, rootMessageId, platform: chain.app.platform, own: !group && chain.openAccessOpenId === null };
}
