import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkDirectService } from './dingtalk-direct.service';
import { readInbound, readMessage } from './dingtalk-protocol';

/** The branches a message is routed to. */
export type DingTalkRoute =
  /** A direct message to the bot. */
  | 'DIRECT_MESSAGE'
  /** A message in a group that @-mentions the bot: the only group messages DingTalk delivers. */
  | 'GROUP_MESSAGE'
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
}

export function classify(payload: unknown): DingTalkRoute {
  const { overQuota, chat } = readInbound(payload);
  if (overQuota) return 'WITHOUT_TEXT';
  return chat === 'DIRECT' ? 'DIRECT_MESSAGE' : chat === 'GROUP' ? 'GROUP_MESSAGE' : 'IGNORED';
}

/**
 * Where an inbound message goes, acting as the account its app belongs to, through the services on the list in
 * dingtalk-actions.ts and no others. A direct message is DingTalkDirectService's; so is a group's, which in the first
 * release is only answered. One that came without its text, and any of an app that is switched off, goes nowhere. What is logged
 * names the message, the app, the branch and the account, never the message's text or who sent it.
 */
@Injectable()
export class DingTalkRouter {
  private readonly logger = new Logger(DingTalkRouter.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: DingTalkAppService,
    private readonly direct: DingTalkDirectService,
  ) {}

  async route(message: DingTalkInbound): Promise<DingTalkRoute | null> {
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { id: message.appId },
      select: { id: true, ownerId: true, clientId: true, enabled: true, ownerStaffId: true, defaultWorkspaceId: true },
    });
    if (!app) return null;
    const route = classify(message.payload);
    this.logger.log(`dingtalk message ${message.msgId} of app ${app.clientId} routed as ${route} for account ${app.ownerId}`);
    if ((route !== 'DIRECT_MESSAGE' && route !== 'GROUP_MESSAGE') || !app.enabled || !(await this.apps.allowed())) return route;
    const { id, msgId, receivedAt } = message;
    const read = readMessage(message.payload);
    // By this server's clock at the latest, since a session's posts are timed by it too.
    const createAt = read.createAt && read.createAt < receivedAt ? read.createAt : receivedAt;
    const credential = { kind: 'DINGTALK' as const, appId: app.id, staffId: read.staffId ?? '', messageId: msgId };
    await this.direct.handle(app, { ...read, id, msgId, createAt, credential }, route === 'DIRECT_MESSAGE' ? 'DIRECT' : 'GROUP');
    return route;
  }
}
