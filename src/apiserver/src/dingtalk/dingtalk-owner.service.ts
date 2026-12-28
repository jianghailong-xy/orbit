import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  DINGTALK_CONNECT_CODE_TTL_MINUTES, DINGTALK_NOT_ALLOWED, DINGTALK_NOT_ALLOWED_MESSAGE, DINGTALK_NO_APP_MESSAGE,
  type DingTalkConnectCode,
} from '@orbit/shared';
import { codeIn, generateConnectCode, hashConnectCode } from '../feishu/feishu-owner.service';
import { PrismaService } from '../prisma/prisma.service';
import { DingTalkAppService } from './dingtalk-app.service';
import type { InboundMessage } from './dingtalk-protocol';

/** Where a code is made, for whoever has to make another. */
const NEW_CODE = 'Generate a new one in Orbit (Settings → Integrations → DingTalk)';

/** What the bot says about codes and owners. English, as every word the bot sends (CLAUDE.md §5). */
export const DINGTALK_OWNER_REPLIES = {
  connected: "You're connected as the owner of this Orbit bot. Send a message to start a session.",
  expired: `This code has expired. ${NEW_CODE} and send it here within ${DINGTALK_CONNECT_CODE_TTL_MINUTES} minutes.`,
  invalid: `This code isn't valid: it may have been used already, or mistyped. ${NEW_CODE}.`,
  /** DingTalk named nobody Orbit can recognise again (§1, F11). The code still works. */
  publishFirst:
    "DingTalk didn't say who you are, so nobody was connected. Publish the app in the DingTalk developer console first, then send this code again from an account in the app's organization.",
  /** The whole group reads it, so it does not say where a code is made. */
  group: 'Codes only work in a direct message with the bot. This one no longer works. Generate a new one and send it to the bot directly.',
  /** Anyone may read these two, so they say nothing of how to become the owner. */
  noOwner: "This bot isn't set up yet.",
  stranger: 'Only the owner of this bot can use it.',
} as const;

/**
 * The owner's identity (docs/design/dingtalk-bot.md §4; `dingtalk_app.owner_staff_id`, `dingtalk_connect_code`, migration 2440).
 *
 * The account makes a one-time code in Settings (`createCode`): 8 characters, 10 minutes, one use, only its SHA-256
 * stored, and one live code per app. Whoever sends it to that app's bot in a direct message becomes the owner, known by
 * `senderStaffId`; a message without one binds nobody, and the encrypted `senderId` is never read. The code goes and the
 * owner is set in the transaction that records the message's answer (DingTalkDirectService), so a message handled again
 * binds nothing again. A code is never logged, nor stored as typed.
 */
@Injectable()
export class DingTalkOwnerService {
  private readonly logger = new Logger(DingTalkOwnerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: DingTalkAppService,
  ) {}

  /** `POST /integrations/dingtalk/connect-codes`: a new code for the account's app, replacing the one it had. */
  async createCode(ownerId: string): Promise<DingTalkConnectCode> {
    if (!(await this.apps.allowed())) throw new ForbiddenException({ code: DINGTALK_NOT_ALLOWED, message: DINGTALK_NOT_ALLOWED_MESSAGE });
    const app = await this.prisma.dingTalkApp.findUnique({ where: { ownerId }, select: { id: true } });
    if (!app) throw new NotFoundException(DINGTALK_NO_APP_MESSAGE);
    const code = generateConnectCode();
    const row = {
      codeHash: hashConnectCode(code),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + DINGTALK_CONNECT_CODE_TTL_MINUTES * 60_000),
    };
    await this.prisma.dingTalkConnectCode.upsert({ where: { appId: app.id }, create: { appId: app.id, ...row }, update: row });
    this.logger.log(`account ${ownerId} generated a DingTalk connect code`);
    return { code, expiresAt: row.expiresAt.toISOString() };
  }

  /**
   * What a direct message that may be a code is answered with, in the caller's transaction; null when it is none of this
   * service's: no code by its shape, or the owner's own words that only look like one.
   */
  async handleDirect(tx: Prisma.TransactionClient, app: { id: string; ownerStaffId: string | null }, message: InboundMessage): Promise<string | null> {
    const code = message.text === null ? null : codeIn(message.text);
    if (code === null) return null;
    const codeHash = hashConnectCode(code);
    const live = await tx.dingTalkConnectCode.findFirst({ where: { appId: app.id, codeHash }, select: { expiresAt: true } });
    if (!live) return message.staffId !== null && message.staffId === app.ownerStaffId ? null : DINGTALK_OWNER_REPLIES.invalid;
    if (live.expiresAt.getTime() <= Date.now()) return DINGTALK_OWNER_REPLIES.expired;
    if (message.staffId === null) return DINGTALK_OWNER_REPLIES.publishFirst;
    // Two people can send one code at once: the row goes to one of them.
    const { count } = await tx.dingTalkConnectCode.deleteMany({ where: { appId: app.id, codeHash } });
    if (count === 0) return DINGTALK_OWNER_REPLIES.invalid;
    await tx.dingTalkApp.update({
      where: { id: app.id },
      data: { ownerStaffId: message.staffId, ownerCorpId: message.corpId, ownerName: message.nick, ownerConversationId: message.conversationId, lastError: null },
    });
    this.logger.log(`the owner of DingTalk app ${app.id} was connected with a code`);
    return DINGTALK_OWNER_REPLIES.connected;
  }

  /** A live code posted in a group, which the whole group saw: it stops working. Null for anything else. */
  async handleGroup(tx: Prisma.TransactionClient, app: { id: string }, message: InboundMessage): Promise<string | null> {
    const code = message.text === null ? null : codeIn(message.text);
    if (code === null) return null;
    const { count } = await tx.dingTalkConnectCode.deleteMany({ where: { appId: app.id, codeHash: hashConnectCode(code) } });
    return count === 0 ? null : DINGTALK_OWNER_REPLIES.group;
  }
}
