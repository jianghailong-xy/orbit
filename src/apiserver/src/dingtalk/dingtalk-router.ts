import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { readInbound } from './dingtalk-protocol';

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
  /** The dingtalk_app row's id. */
  appId: string;
  msgId: string;
  payload: unknown;
}

export function classify(payload: unknown): DingTalkRoute {
  const { overQuota, chat } = readInbound(payload);
  if (overQuota) return 'WITHOUT_TEXT';
  return chat === 'DIRECT' ? 'DIRECT_MESSAGE' : chat === 'GROUP' ? 'GROUP_MESSAGE' : 'IGNORED';
}

/**
 * Where an inbound message goes, acting as the account its app belongs to. Step S1 only says which branch a message
 * belongs to; binding the owner and sessions come in S2 (docs/design/dingtalk-bot.md §7) and take their branches here. What is
 * logged names the message, the app, the branch and the account, never the message's text or who sent it.
 */
@Injectable()
export class DingTalkRouter {
  private readonly logger = new Logger(DingTalkRouter.name);

  constructor(private readonly prisma: PrismaService) {}

  async route(message: DingTalkInbound): Promise<DingTalkRoute | null> {
    const app = await this.prisma.dingTalkApp.findUnique({ where: { id: message.appId }, select: { ownerId: true, clientId: true } });
    if (!app) return null;
    const route = classify(message.payload);
    this.logger.log(`dingtalk message ${message.msgId} of app ${app.clientId} routed as ${route} for account ${app.ownerId}`);
    return route;
  }
}
