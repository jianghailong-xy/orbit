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
 * written in Orbit. A session opened anywhere else can only be continued from its owner's own direct chat, so it is not
 * read for. `answersTo` picks the chat as registerFeishuReply and registerDingTalkReply do for a turn no chat sent, and
 * is null where the outbox would give the reply up; the two have to change together.
 */
export async function sessionChatPlaces(db: Db, ownerId: string, session: { id: string; openedBy: string }): Promise<SessionChatPlaces> {
  if (session.openedBy === 'FEISHU') return feishuPlaces(db, ownerId, session.id);
  if (session.openedBy === 'DINGTALK') return dingtalkPlaces(db, ownerId, session.id);
  return NONE;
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
  const where = { sessionId, app: { ownerId } };
  const select = { appId: true, conversationId: true, isGroup: true, app: { select: { enabled: true } } } as const;
  const [first, last, setting] = await Promise.all([
    db.dingTalkThread.findFirst({ where, orderBy: [{ createdAt: 'asc' }, { conversationId: 'asc' }], select }),
    db.dingTalkThread.findFirst({ where, orderBy: [{ lastSpokenAt: { sort: 'desc', nulls: 'last' } }, { conversationId: 'asc' }], select }),
    db.dingTalkDeploymentSetting.findUnique({ where: { id: 1 }, select: { allowed: true } }),
  ]);
  if (!first || !last) return NONE;
  // Only a group is read by anyone else: a DingTalk bot answers no direct chat but its owner's.
  const read = async (chat: typeof first): Promise<{ place: SessionChatPlace | null; on: boolean }> => {
    if (!chat.isGroup) return { place: null, on: true };
    const route = await db.dingTalkChatRoute.findUnique({
      where: { appId_conversationId: { appId: chat.appId, conversationId: chat.conversationId } }, select: { chatName: true, enabled: true },
    });
    return { place: { source: 'DINGTALK', kind: 'GROUP', name: route?.chatName ?? null }, on: route?.enabled ?? false };
  };
  const [started, next] = await Promise.all([read(first), read(last)]);
  const sends = last.app.enabled && (setting?.allowed ?? false) && next.on;
  return { chatPlace: started.place, answersTo: sends ? next.place : null };
}
