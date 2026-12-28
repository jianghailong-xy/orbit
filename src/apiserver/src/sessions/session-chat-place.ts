import type { PrismaClient } from '@prisma/client';
import type { SessionChatPlace } from '@orbit/shared';
import { feishuDerivedUuid } from '../feishu/feishu-derived-uuid';

type Db = Pick<PrismaClient, 'feishuThread' | 'feishuChatRoute' | 'feishuDeploymentSetting' | 'conversationTurn'
  | 'dingTalkThread' | 'dingTalkChatRoute' | 'dingTalkDeploymentSetting'>;

/** What a session's detail says of its chat (@orbit/shared SessionChatPlace): each null when only the owner reads there. */
export interface SessionChatPlaces {
  chatPlace: SessionChatPlace | null;
  answersTo: SessionChatPlace | null;
}

const NONE: SessionChatPlaces = { chatPlace: null, answersTo: null };

/**
 * Where a session opened from Feishu or DingTalk was started, and who besides the owner is sent the answer to a message
 * written in Orbit. A DingTalk group can follow a session opened anywhere (docs/design/dingtalk-bot.md §5.2), so DingTalk
 * is read for every session; Feishu only for its own, as another is continued there from its owner's direct chat alone.
 * `answersTo` picks the chat as registerFeishuReply and registerDingTalkReply do for a turn no chat sent, and is null
 * where the outbox would give the reply up; the two have to change together. A Feishu session that a DingTalk group
 * follows too is answered in both, and names the Feishu chat.
 */
export async function sessionChatPlaces(db: Db, ownerId: string, session: { id: string; openedBy: string }): Promise<SessionChatPlaces> {
  const [feishu, dingtalk] = await Promise.all([
    session.openedBy === 'FEISHU' ? feishuPlaces(db, ownerId, session.id) : NONE,
    dingtalkPlaces(db, ownerId, session.id),
  ]);
  return {
    chatPlace: session.openedBy === 'DINGTALK' ? dingtalk.chatPlace : feishu.chatPlace,
    answersTo: feishu.answersTo ?? dingtalk.answersTo,
  };
}

async function feishuPlaces(db: Db, ownerId: string, sessionId: string): Promise<SessionChatPlaces> {
  const select = {
    appId: true, chatId: true, rootMessageId: true, openAccessOpenId: true, app: { select: { enabled: true } },
  } as const;
  const [first, last, setting] = await Promise.all([
    db.feishuThread.findFirst({ where: { sessionId, ownerId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select }),
    db.feishuThread.findFirst({ where: { sessionId, ownerId }, orderBy: [{ lastSpokenAt: 'desc' }, { id: 'desc' }], select }),
    db.feishuDeploymentSetting.findUnique({ where: { id: 1 }, select: { allowed: true } }),
  ]);
  if (!first || !last) return NONE;
  const read = async (chain: typeof first): Promise<{ place: SessionChatPlace | null; gone: boolean }> => {
    const route = await db.feishuChatRoute.findUnique({
      where: { appId_chatId: { appId: chain.appId, chatId: chain.chatId } }, select: { chatName: true, disabledReason: true },
    });
    // A group's topic is known by its root too, after its route was removed (feishu-outbox.ts).
    if (route || sessionId === feishuDerivedUuid('feishu-group-session', chain.appId, chain.rootMessageId)) {
      return { place: { source: 'FEISHU', kind: 'GROUP', name: route?.chatName ?? null }, gone: route?.disabledReason === 'BOT_REMOVED' };
    }
    if (chain.openAccessOpenId === null) return { place: null, gone: false };
    const said = await db.conversationTurn.findFirst({
      where: { sessionId, externalSenderSource: 'FEISHU', externalSenderId: chain.openAccessOpenId, externalSenderName: { not: null } },
      select: { externalSenderName: true },
    });
    return { place: { source: 'FEISHU', kind: 'PERSON', name: said?.externalSenderName ?? null }, gone: false };
  };
  const [started, next] = await Promise.all([read(first), read(last)]);
  const sends = last.app.enabled && (setting?.allowed ?? true) && !next.gone;
  return { chatPlace: started.place, answersTo: sends ? next.place : null };
}

async function dingtalkPlaces(db: Db, ownerId: string, sessionId: string): Promise<SessionChatPlaces> {
  const chats = await db.dingTalkThread.findMany({
    where: { sessionId, app: { ownerId } }, orderBy: [{ createdAt: 'asc' }, { conversationId: 'asc' }],
    select: { appId: true, conversationId: true, isGroup: true, lastSpokenAt: true, app: { select: { enabled: true } } },
  });
  // Only a group is read by anyone else: a DingTalk bot answers no direct chat but its owner's.
  const groups = chats.filter((chat) => chat.isGroup);
  if (groups.length === 0) return NONE;
  const [routes, setting] = await Promise.all([
    db.dingTalkChatRoute.findMany({
      where: { OR: groups.map(({ appId, conversationId }) => ({ appId, conversationId })) },
      select: { appId: true, conversationId: true, chatName: true, enabled: true, sessionId: true },
    }),
    db.dingTalkDeploymentSetting.findUnique({ where: { id: 1 }, select: { allowed: true } }),
  ]);
  const routeOf = (chat: (typeof chats)[number]) => routes.find((r) => r.appId === chat.appId && r.conversationId === chat.conversationId);
  const placeOf = (chat: (typeof chats)[number]): SessionChatPlace | null =>
    chat.isGroup ? { source: 'DINGTALK', kind: 'GROUP', name: routeOf(chat)?.chatName ?? null } : null;
  // A group that follows another session reads none of this one's answers; one that follows this session comes first.
  const follows = (chat: (typeof chats)[number]) => Number(routeOf(chat)?.sessionId === sessionId && routeOf(chat)?.enabled === true);
  const [next] = chats
    .filter((chat) => (routeOf(chat)?.sessionId ?? sessionId) === sessionId)
    .sort((a, b) => follows(b) - follows(a) || (b.lastSpokenAt?.getTime() ?? 0) - (a.lastSpokenAt?.getTime() ?? 0)
      || (a.conversationId < b.conversationId ? -1 : 1));
  const sends = next && next.app.enabled && (setting?.allowed ?? false) && routeOf(next)?.enabled === true;
  return { chatPlace: placeOf(chats[0]!), answersTo: sends ? placeOf(next) : null };
}
