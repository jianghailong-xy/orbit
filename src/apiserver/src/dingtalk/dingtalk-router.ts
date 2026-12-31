import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkCardActions } from './dingtalk-card-actions';
import { DingTalkDirectService } from './dingtalk-direct.service';
import { readClick, readInbound, readMessage } from './dingtalk-protocol';
import { SESSION_MODEL_COLUMNS } from './dingtalk-session-model';

/** The branches a message is routed to. */
export type DingTalkRoute =
  /** A direct message to the bot. */
  | 'DIRECT_MESSAGE'
  /** A message in a group that @-mentions the bot: the only group messages DingTalk delivers. */
  | 'GROUP_MESSAGE'
  /** A click on a card of the bot. */
  | 'CARD_CLICK'
  /** It came without its text, because the organization is over its quota (docs/design/dingtalk-bot.md §1, F2). */
  | 'WITHOUT_TEXT'
  /** Any other kind of chat. */
  | 'IGNORED';

/** An inbox row as the router reads it. */
export interface DingTalkInbound {
  id: string;
  /** The dingtalk_app row's id. */
  appId: string;
  msgId: string;
  payload: unknown;
  receivedAt: Date;
  /** Whether the inbox gives the message up when this handling of it fails. */
  lastAttempt: boolean;
}

/** What a click delivered, which the inbox stores as `{ click }` (DingTalkInboxService.recordClick). */
const clickOf = (payload: unknown): unknown => (payload as { click?: unknown } | null)?.click;

export function classify(payload: unknown): DingTalkRoute {
  if (clickOf(payload) !== undefined) return 'CARD_CLICK';
  const { overQuota, chat } = readInbound(payload);
  if (overQuota) return 'WITHOUT_TEXT';
  return chat === 'DIRECT' ? 'DIRECT_MESSAGE' : chat === 'GROUP' ? 'GROUP_MESSAGE' : 'IGNORED';
}

/**
 * Where an inbound message goes, acting as the account its app belongs to, through the services on the list in
 * dingtalk-actions.ts and no others. A direct message is DingTalkDirectService's; so is a group's. A click on a card is DingTalkCardActions'. One that came without its text, and any of an app that is switched off, goes nowhere. What is logged
 * names the message, the app, the branch and the account, never the message's text or who sent it.
 */
@Injectable()
export class DingTalkRouter {
  private readonly logger = new Logger(DingTalkRouter.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: DingTalkAppService,
    private readonly direct: DingTalkDirectService,
    private readonly cards: DingTalkCardActions,
  ) {}

  async route(message: DingTalkInbound): Promise<DingTalkRoute | null> {
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { id: message.appId },
      select: {
        id: true, ownerId: true, clientId: true, enabled: true, ownerStaffId: true, ownerCorpId: true, ownerConversationId: true,
        defaultWorkspaceId: true, ...SESSION_MODEL_COLUMNS, alertsInDingTalk: true, approvalsInDingTalk: true, liveReplies: true,
      },
    });
    if (!app) return null;
    const route = classify(message.payload);
    this.logger.log(`dingtalk message ${message.msgId} of app ${app.clientId} routed as ${route} for account ${app.ownerId}`);
    if (route === 'WITHOUT_TEXT' || route === 'IGNORED' || !app.enabled || !(await this.apps.allowed())) return route;
    if (route === 'CARD_CLICK') {
      await this.cards.decide(app, readClick(clickOf(message.payload)));
      return route;
    }
    const { id, msgId, receivedAt, lastAttempt } = message;
    const read = readMessage(message.payload);
    // By this server's clock at the latest, since a session's posts are timed by it too.
    const createAt = read.createAt && read.createAt < receivedAt ? read.createAt : receivedAt;
    const credential = { kind: 'DINGTALK' as const, appId: app.id, staffId: read.staffId ?? '', messageId: msgId };
    await this.direct.handle(app, { ...read, id, msgId, lastAttempt, createAt, credential }, route === 'DIRECT_MESSAGE' ? 'DIRECT' : 'GROUP');
    return route;
  }
}
