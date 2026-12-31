import { ForbiddenException, Injectable } from '@nestjs/common';
import type { ConversationTurn } from '@prisma/client';
import { classify as classifyDingTalk } from '../dingtalk/dingtalk-router';
import { DingTalkGroupService } from '../dingtalk/dingtalk-group.service';
import { readMessage } from '../dingtalk/dingtalk-protocol';
import { SESSION_MODEL_COLUMNS } from '../dingtalk/dingtalk-session-model';
import { FeishuChatRouteService } from '../feishu/feishu-chat-route.service';
import { feishuDerivedUuid } from '../feishu/feishu-derived-uuid';
import { feishuTurnKey } from '../feishu/feishu-direct.service';
import { resolveFeishuLocale } from '../feishu/feishu-locale';
import { feishuMemberOf } from '../feishu/feishu-member';
import { PrismaService } from '../prisma/prisma.service';

export const CHAT_GROUP_NOT_ASKED = 'CHAT_GROUP_NOT_ASKED';

/** What an agent's request for a group came to: the group the session has now, null when it has none, and the words for its owner. */
export interface SessionChatGroup {
  /** Whether the session has a group now. */
  ok: boolean;
  platform: 'FEISHU' | 'DINGTALK';
  /** `BOT_PENDING`: the owner still has to add the bot to it by hand (DingTalk without a template). */
  group: { name: string; state: 'READY' | 'BOT_PENDING' } | null;
  message: string;
}

type Turn = Pick<ConversationTurn, 'id' | 'clientTurnId' | 'externalSenderSource'>;

/**
 * A group for the session, made because the bot's owner asked its agent for one in their own words (docs/feishu-bot-design.md
 * §8.5, docs/design/dingtalk-bot.md §5.3). It is `/group` by another door, so it is keyed on the same thing: the message in
 * the owner's direct chat that the running turn was written from. The agent names no message and no chat; the turn's own key
 * is derived from its message, so the message is found from it, and what is found is checked to be the owner's. A turn that
 * came from anywhere else — a group, somebody else's direct message, Orbit's own clients, another session, a background
 * job — asks for nothing.
 */
@Injectable()
export class SessionChatGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly feishu: FeishuChatRouteService,
    private readonly dingtalk: DingTalkGroupService,
  ) {}

  /** `sessionId` is one of `ownerId`'s, which the caller checked. */
  async make(ownerId: string, sessionId: string, name: string | undefined): Promise<SessionChatGroup> {
    const turns = await this.runningTurns(sessionId);
    if (!turns.some((turn) => turn.externalSenderSource !== null)) {
      for (const turn of turns) {
        const made = (await this.inFeishu(ownerId, sessionId, turn, name)) ?? (await this.inDingTalk(ownerId, sessionId, turn, name));
        if (made) return made;
      }
    }
    throw new ForbiddenException({
      code: CHAT_GROUP_NOT_ASKED,
      message:
        'No group was made: a group is made only while you answer a message the bot’s owner sent in their direct chat with the bot in Feishu, Lark or DingTalk. ' +
        'Tell them to ask for it there, by replying to one of this session’s messages.',
    });
  }

  /** The turn being answered and the messages written into it while it runs, the newest first. */
  private async runningTurns(sessionId: string): Promise<Turn[]> {
    const select = { id: true, seq: true, clientTurnId: true, externalSenderSource: true } as const;
    const running = await this.prisma.conversationTurn.findFirst({
      where: { sessionId, kind: 'message', status: 'IN_FLIGHT' }, orderBy: { seq: 'desc' }, select,
    });
    if (!running) return [];
    const steers = await this.prisma.conversationTurn.findMany({
      where: { sessionId, kind: 'steer', seq: { gt: running.seq }, status: { in: ['IN_FLIGHT', 'ANSWERED'] }, deliveryStatus: null },
      orderBy: { seq: 'desc' }, select,
    });
    return [...steers, running];
  }

  private async inFeishu(ownerId: string, sessionId: string, turn: Turn, name: string | undefined): Promise<SessionChatGroup | null> {
    const opening = turn.clientTurnId === `initial-${sessionId}`;
    if (!opening && !turn.clientTurnId.startsWith('feishu:')) return null;
    const app = await this.prisma.feishuApp.findUnique({
      where: { ownerId },
      select: { ownerId: true, appId: true, platform: true, appSecretEnc: true, ownerOpenId: true, owner: { select: { kind: true } } },
    });
    if (!app) return null;
    // The keys go one way, so the inbox's direct messages, kept for a week, are tried; none of their words are read.
    const events = await this.prisma.$queryRaw<Array<{ eventId: string; messageId: string; openId: string }>>`
      SELECT "event_id" AS "eventId", "payload"#>>'{event,message,message_id}' AS "messageId",
             "payload"#>>'{event,sender,sender_id,open_id}' AS "openId"
      FROM "feishu_inbound_event"
      WHERE "app_id" = ${app.appId} AND "event_type" = 'im.message.receive_v1' AND "payload"#>>'{event,message,chat_type}' = 'p2p'
        AND "payload"#>>'{event,message,message_id}' <> '' AND "payload"#>>'{event,sender,sender_id,open_id}' <> ''
      ORDER BY "received_at" DESC`;
    const event = events.find(({ eventId, messageId }) =>
      (opening ? feishuDerivedUuid('feishu-session', app.appId, messageId) === sessionId : feishuTurnKey(app.appId, eventId) === turn.clientTurnId));
    if (!event) return null;
    const { openId, messageId } = event;
    // Who they are now, as for a message that arrives now (FeishuRouter.route).
    const member = app.owner?.kind === 'TEAM' ? await feishuMemberOf(this.prisma, app, openId) : null;
    if (app.owner?.kind === 'TEAM' ? !member : openId !== app.ownerOpenId) return null;
    const actorId = member?.userId ?? ownerId;
    const said = await this.feishu.makeGroup(
      member ? { ...app, ownerOpenId: openId, member: { userId: member.userId, role: member.role } } : app,
      { ownerId, actorId, credential: { kind: 'FEISHU', appId: app.appId, openId, messageId } },
      messageId, sessionId, name, await resolveFeishuLocale(this.prisma, actorId, app.platform),
    );
    const route = await this.prisma.feishuChatRoute.findFirst({ where: { appId: app.appId, ownerId, sessionId, enabled: true }, select: { chatName: true } });
    return {
      ok: route !== null,
      platform: 'FEISHU',
      group: route && { name: route.chatName ?? '', state: 'READY' },
      message: said ?? 'No group was made. The saved App Secret can no longer be decrypted.',
    };
  }

  private async inDingTalk(ownerId: string, sessionId: string, turn: Turn, name: string | undefined): Promise<SessionChatGroup | null> {
    const opening = turn.clientTurnId === `initial-${sessionId}`;
    if (!opening && !turn.clientTurnId.startsWith('dingtalk:')) return null;
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { ownerId },
      select: {
        id: true, ownerId: true, clientId: true, enabled: true, ownerStaffId: true, ownerCorpId: true, ownerConversationId: true, defaultWorkspaceId: true, liveReplies: true,
        ...SESSION_MODEL_COLUMNS,
      },
    });
    if (!app?.enabled || app.ownerStaffId === null) return null;
    const event = await this.prisma.dingTalkInboundEvent.findFirst({
      where: { appId: app.id, ...(opening ? { sessionId, decision: 'START' } : { turnId: turn.id }) }, select: { id: true, msgId: true, payload: true },
    });
    if (!event || classifyDingTalk(event.payload) !== 'DIRECT_MESSAGE') return null;
    const { staffId } = readMessage(event.payload);
    if (staffId !== app.ownerStaffId) return null;
    const answered = async () => (await this.prisma.dingTalkInboundEvent.findUnique({ where: { id: event.id }, select: { answer: true } }))?.answer ?? null;
    // Asked for twice by one message: DingTalk is asked once, and what that came to is said again (DingTalkGroupService.make).
    const said = (await answered())
      ?? (await this.dingtalk.planNew(this.prisma, app, sessionId)).answer
      ?? (await this.dingtalk.make(app, { id: event.id, msgId: event.msgId, staffId }, sessionId, name))
      ?? (await answered());
    const route = await this.prisma.dingTalkChatRoute.findFirst({
      where: { appId: app.id, sessionId, OR: [{ enabled: true }, { disabledReason: 'BOT_PENDING' }] }, select: { chatName: true, enabled: true },
    });
    return {
      ok: route !== null,
      platform: 'DINGTALK',
      group: route && { name: route.chatName ?? '', state: route.enabled ? 'READY' : 'BOT_PENDING' },
      message: said ?? 'No group was made.',
    };
  }
}
