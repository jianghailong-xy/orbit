import { createHash, randomInt } from 'node:crypto';
import { BadGatewayException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AccountRole } from '@prisma/client';
import {
  FEISHU_CONNECT_CODE_LENGTH,
  FEISHU_CONNECT_CODE_TTL_MINUTES,
  FEISHU_NO_APP_MESSAGE,
  FEISHU_NO_OWNER,
  FEISHU_NO_OWNER_MESSAGE,
  FEISHU_NOT_ALLOWED,
  FEISHU_NOT_ALLOWED_MESSAGE,
  FEISHU_REFUSAL_ERROR_KEYS,
  feishuBotApplink,
  type FeishuConnectCode,
  type FeishuIntegration,
  type FeishuPlatform,
  type FeishuTestMessageResult,
  type UiLanguage,
} from '@orbit/shared';
import { humanErrorBody, withErrorKey } from '../common/human-error';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { uiTranslator } from '../common/ui-language';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret } from '../providers/provider-crypto';
import { FeishuAppService } from './feishu-app.service';
import { resolveFeishuLocale } from './feishu-locale';
import { feishuOpenIdOf, feishuRoleOf } from './feishu-member';
import type { FeishuAppCredentials } from './feishu-open-platform';
import { FeishuOutbound, feishuDedupeUuid, type FeishuSendResult } from './feishu-outbound';

/** What the bot answers in Feishu (§5), localized for `locale`. */
export function feishuOwnerReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    connected: t('server.feishuOwnerConnected'),
    expired: t('server.feishuOwnerExpired'),
    invalid: t('server.feishuOwnerInvalid'),
    /** Read in a group, so it names no Orbit (§15.1). */
    group: t('server.feishuOwnerGroup'),
    disconnected: t('server.feishuOwnerDisconnected'),
    test: t('server.feishuOwnerTest'),
    /** A direct message from someone other than the owner (§7.3). */
    stranger: t('server.feishuOwnerStranger'),
    /**
     * A direct message while nobody is the owner yet (§7.3). Anyone may send it, so it names no Orbit and says nothing of
     * how to become the owner (§15.1): the one who set the app up knows, from the settings page.
     */
    noOwner: t('server.feishuOwnerNoOwner'),
    /** The toast for a click on a card by someone other than the owner, e.g. on a forwarded card (§7.4). */
    strangerCard: t('server.feishuOwnerStrangerCard'),
    /** In a team (docs/team-design.md §8.2): the code made its sender the member who generated it. */
    memberConnected: "Your Feishu account is connected. What you send this bot is done as you, in your team's Orbit account.",
    memberDisconnected:
      'Your Feishu account is no longer connected. This bot stops sending you alerts and takes no more requests from you. To connect again, generate a new code in Orbit.',
    /** A message to a team's bot from an open_id that maps to no member. Anyone may read it, so it names no Orbit (§15.1). */
    unmapped: "This bot doesn't know who you are, so nothing was done. Ask whoever runs it how to connect your Feishu account.",
    /** The toast for a click by one, e.g. on a forwarded card. */
    unmappedCard: "Your Feishu account isn't connected to this bot, so this card was not answered.",
  };
}

export const FEISHU_OWNER_REPLIES = feishuOwnerReplies('en');

/** The characters a code is made of: no 0/O, 1/I, so it can be read off a screen and typed. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A code as it may be typed: 8 of the alphabet, at least one a digit, so no 8-letter word is ever read as one. */
const CODE_SHAPE = new RegExp(`^(?=.*[2-9])[${ALPHABET}]{${FEISHU_CONNECT_CODE_LENGTH}}$`);

/** A fresh code: uniformly random, with a digit in it (CODE_SHAPE). */
export function generateConnectCode(): string {
  for (;;) {
    let code = '';
    for (let i = 0; i < FEISHU_CONNECT_CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
    if (CODE_SHAPE.test(code)) return code;
  }
}

/** The code a message's text is, if it is one: spaces and a hyphen dropped, upper-cased. Exported for its spec. */
export function codeIn(text: string): string | null {
  const code = text.replace(/[\s-]+/g, '').toUpperCase();
  return CODE_SHAPE.test(code) ? code : null;
}

/** What is stored for a code: its SHA-256, hex. */
export function hashConnectCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

/** A message as the owner branch reads it: where it was sent, by whom, and its text. */
export interface FeishuTextMessage {
  chatType: 'p2p' | 'group';
  openId: string;
  messageId: string;
  text: string;
}

/** The app as the router read it when the event was routed. */
export interface FeishuOwnerApp {
  ownerId: string;
  appId: string;
  platform: string;
  appSecretEnc: string;
  ownerOpenId: string | null;
  /** In a team, the member the event acts as (docs/team-design.md §8.2); `ownerOpenId` is then their own open_id. */
  member?: { userId: string; role: AccountRole };
}

/**
 * The owner's identity (docs/feishu-bot-design.md §5; `feishu_app.owner_open_id`, `feishu_connect_code`, migration 0494).
 *
 * The account generates a one-time code in Settings → Feishu (`createCode`): 8 characters, 10 minutes, one use, only its
 * SHA-256 stored, and any earlier code of the account dropped. Whoever sends it to the account's own bot in a direct
 * message becomes the app's owner (`handleMessage`): the code row is deleted and owner_open_id set in one transaction,
 * so the same event processed twice binds once and the second time is answered as the first was. A code sent in a group
 * binds nobody and stops working, since the group saw it. The owner leaves with Disconnect in Settings (`disconnect`) or
 * by sending `disconnect` to the bot; either clears the identity and the app stays connected.
 *
 * In a team (docs/team-design.md §8.2) the code belongs to the member who generated it, and whoever sends it becomes that
 * member: a `feishu_member` row rather than the app's owner_open_id, one per member and per open_id. Each member connects
 * and disconnects only themselves. Every method takes the person acting as `userId`; in a personal account that is the
 * account's own id.
 *
 * A code is never logged or stored as typed, and is answered only by the route that generated it.
 */
@Injectable()
export class FeishuOwnerService {
  private readonly logger = new Logger(FeishuOwnerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: FeishuAppService,
    private readonly outbound: FeishuOutbound,
  ) {}

  /** `POST /integrations/feishu/connect-codes`: a new code of this person for the account's app, replacing any they had. */
  async createCode(ownerId: string, userId = ownerId): Promise<FeishuConnectCode> {
    if (!(await this.apps.allowed())) {
      throw new ForbiddenException(
        withErrorKey({ code: FEISHU_NOT_ALLOWED, message: FEISHU_NOT_ALLOWED_MESSAGE }, FEISHU_REFUSAL_ERROR_KEYS[FEISHU_NOT_ALLOWED]),
      );
    }
    const app = await this.prisma.feishuApp.findUnique({ where: { ownerId }, select: { platform: true, appId: true } });
    if (!app) throw new NotFoundException(humanErrorBody(FEISHU_NO_APP_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.NO_APP));
    const code = generateConnectCode();
    const expiresAt = new Date(Date.now() + FEISHU_CONNECT_CODE_TTL_MINUTES * 60_000);
    const codeHash = hashConnectCode(code);
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.feishuConnectCode.deleteMany({ where: { OR: [{ ownerId, OR: [{ userId }, { userId: null }] }, { expiresAt: { lte: new Date() } }] } });
      await tx.feishuConnectCode.create({ data: { ownerId, userId, codeHash, expiresAt } });
    }, loggedRetry(this.logger, 'feishuOwner.createCode'));
    this.logger.log(`account ${ownerId} generated a Feishu owner code`);
    return { code, expiresAt: expiresAt.toISOString(), applink: feishuBotApplink(app.platform as FeishuPlatform, app.appId) };
  }

  /** `DELETE /integrations/feishu/owner`: nobody is the owner any more, or this member is not connected; the app stays. */
  async disconnect(ownerId: string, userId = ownerId): Promise<FeishuIntegration> {
    if (userId !== ownerId) {
      const app = await this.prisma.feishuApp.findUnique({ where: { ownerId }, select: { appId: true } });
      if (!app) throw new NotFoundException(FEISHU_NO_APP_MESSAGE);
      await this.prisma.feishuMember.deleteMany({ where: { appId: app.appId, userId } });
      this.logger.log(`a member of account ${ownerId} disconnected from its Feishu app`);
      return this.apps.integration(ownerId, userId);
    }
    const { count } = await this.prisma.feishuApp.updateMany({ where: { ownerId }, data: { ownerOpenId: null, ownerName: null } });
    if (count === 0) throw new NotFoundException(humanErrorBody(FEISHU_NO_APP_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.NO_APP));
    this.logger.log(`account ${ownerId} disconnected the owner of its Feishu app`);
    return this.apps.integration(ownerId);
  }

  /**
   * `POST /integrations/feishu/test`: one text message to the owner, or in a team to the member asking. 409 while they are not connected, or Orbit cannot act
   * as the app; 502 with Feishu's code and message when Feishu refused it, which is kept as the app's last error.
   */
  async sendTest(ownerId: string, userId = ownerId): Promise<FeishuTestMessageResult> {
    const app = await this.prisma.feishuApp.findUnique({ where: { ownerId } });
    if (!app) throw new NotFoundException(humanErrorBody(FEISHU_NO_APP_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.NO_APP));
    const openId = userId === ownerId ? app.ownerOpenId : (await feishuOpenIdOf(this.prisma, app, userId))?.openId;
    if (!openId) {
      throw new ConflictException(
        withErrorKey({ code: FEISHU_NO_OWNER, message: FEISHU_NO_OWNER_MESSAGE }, FEISHU_REFUSAL_ERROR_KEYS[FEISHU_NO_OWNER]),
      );
    }
    if (!app.enabled) {
      throw new ConflictException(
        withErrorKey(
          { code: 'FEISHU_APP_OFF', message: 'This Feishu app is switched off. Switch it on to send a test message.' },
          'server.errFeishuAppOff',
        ),
      );
    }
    const credentials = credentialsOf(app);
    if (!credentials) {
      throw new ConflictException(
        withErrorKey(
          {
            code: 'FEISHU_SECRET_UNREADABLE',
            message: 'The saved App Secret can no longer be decrypted. Enter the App Secret again to send a test message.',
          },
          'server.errFeishuSecretUnreadable',
        ),
      );
    }
    const locale = await resolveFeishuLocale(this.prisma, userId, app.platform);
    const sent = await this.outbound.send(
      credentials,
      { receiveIdType: 'open_id', receiveId: openId },
      text(feishuOwnerReplies(locale).test),
    );
    if (!sent.ok) {
      const lastError = `Feishu error ${sent.feishuCode ?? sent.status ?? 'unknown'}: ${sent.feishuMsg || 'no reason given'}`;
      await this.prisma.feishuApp.updateMany({ where: { id: app.id }, data: { lastError } });
      throw new BadGatewayException(
        withErrorKey(
          { code: 'FEISHU_SEND_FAILED', message: `Feishu did not deliver the test message (${lastError}).` },
          'server.errFeishuSendFailed',
          { reason: lastError },
        ),
      );
    }
    this.logger.log(`account ${ownerId} sent a Feishu test message to its owner`);
    return { sent: true };
  }

  /**
   * A text message to the bot (§5.1, §5.2, §7.3): an owner code, or the owner's `disconnect`. Answers whether it was one
   * of them; anything else is left to the rest of the router.
   */
  async handleMessage(app: FeishuOwnerApp, message: FeishuTextMessage, locale?: UiLanguage): Promise<boolean> {
    const code = codeIn(message.text);
    const resolveReplies = async () => feishuOwnerReplies(locale ?? (await resolveFeishuLocale(this.prisma, app.ownerId, app.platform)));
    if (!code) {
      if (message.chatType === 'p2p' && message.text.trim().toLowerCase() === 'disconnect' && app.ownerOpenId && app.ownerOpenId === message.openId) {
        if (app.member) {
          await this.prisma.feishuMember.deleteMany({ where: { appId: app.appId, openId: message.openId, userId: app.member.userId } });
          this.logger.log(`a member disconnected from Feishu app ${app.appId} in Feishu`);
          await this.reply(app, message, FEISHU_OWNER_REPLIES.memberDisconnected);
          return true;
        }
        await this.prisma.feishuApp.updateMany({
          where: { appId: app.appId, ownerOpenId: message.openId },
          data: { ownerOpenId: null, ownerName: null },
        });
        this.logger.log(`the owner of Feishu app ${app.appId} disconnected from Feishu`);
        await this.reply(app, message, (await resolveReplies()).disconnected);
        return true;
      }
      return false;
    }
    const replies = await resolveReplies();
    const codeHash = hashConnectCode(code);
    if (message.chatType === 'group') {
      // The group saw it: nobody may use it now.
      await this.prisma.feishuConnectCode.deleteMany({ where: { codeHash, ownerId: app.ownerId } });
      this.logger.log(`an owner code was sent to Feishu app ${app.appId} in a group; not accepted, and dropped`);
      await this.reply(app, message, replies.group);
      return true;
    }
    const outcome = await this.claimCode(app, codeHash, message.openId);
    if (outcome === 'MEMBER') {
      this.logger.log(`a member of account ${app.ownerId} connected to its Feishu app ${app.appId}`);
      const credentials = credentialsOf(app);
      const name = credentials ? await this.outbound.userName(credentials, message.openId) : null;
      if (name) await this.prisma.feishuMember.updateMany({ where: { appId: app.appId, openId: message.openId }, data: { name } });
      await this.reply(app, message, FEISHU_OWNER_REPLIES.memberConnected);
    } else if (outcome === 'BOUND') {
      this.logger.log(`Feishu app ${app.appId} of account ${app.ownerId} has a new owner`);
      const credentials = credentialsOf(app);
      const name = credentials ? await this.outbound.userName(credentials, message.openId) : null;
      if (name) {
        await this.prisma.feishuApp.updateMany({ where: { appId: app.appId, ownerOpenId: message.openId }, data: { ownerName: name } });
      }
      await this.reply(app, message, replies.connected);
    } else if (outcome === 'INVALID' && app.ownerOpenId === message.openId) {
      // The same event processed again, or the owner sending their used code once more: they are the owner.
      await this.reply(app, message, app.member ? FEISHU_OWNER_REPLIES.memberConnected : replies.connected);
    } else {
      this.logger.log(`an owner code sent to Feishu app ${app.appId} was ${outcome === 'EXPIRED' ? 'expired' : 'not valid'}`);
      await this.reply(app, message, outcome === 'EXPIRED' ? replies.expired : replies.invalid);
    }
    return true;
  }

  /**
   * Use a code sent in a direct message: delete its row and make the sender the owner, in one transaction, so a code
   * binds once however often its event is processed. BOUND, or why not: EXPIRED (the row goes too) or INVALID (no such
   * code of this account — never generated, mistyped, used, or replaced by a newer one). MEMBER is a code of a team's
   * member (its `user_id` is not the account): the sender becomes them, in place of whoever either was before, while
   * they may still act in the team.
   */
  private claimCode(app: FeishuOwnerApp, codeHash: string, openId: string): Promise<'BOUND' | 'MEMBER' | 'EXPIRED' | 'INVALID'> {
    return withTransactionRetry(this.prisma, async (tx) => {
      const code = await tx.feishuConnectCode.findUnique({ where: { codeHash }, select: { userId: true } });
      const used = await tx.feishuConnectCode.deleteMany({ where: { codeHash, ownerId: app.ownerId, expiresAt: { gt: new Date() } } });
      if (used.count === 0) {
        const expired = await tx.feishuConnectCode.deleteMany({ where: { codeHash, ownerId: app.ownerId } });
        return expired.count > 0 ? 'EXPIRED' : 'INVALID';
      }
      if (code?.userId && code.userId !== app.ownerId) {
        const { appId, ownerId } = app;
        if (!(await feishuRoleOf(tx, ownerId, code.userId)) || (await tx.feishuApp.count({ where: { appId, ownerId } })) === 0) return 'INVALID';
        await tx.feishuMember.deleteMany({ where: { appId, OR: [{ openId }, { userId: code.userId }] } });
        await tx.feishuMember.create({ data: { appId, openId, userId: code.userId } });
        return 'MEMBER';
      }
      const bound = await tx.feishuApp.updateMany({
        where: { appId: app.appId, ownerId: app.ownerId },
        data: { ownerOpenId: openId, ownerName: null },
      });
      return bound.count > 0 ? 'BOUND' : 'INVALID';
    }, loggedRetry(this.logger, 'feishuOwner.claimCode'));
  }

  private reply(app: FeishuOwnerApp, message: FeishuTextMessage, words: string): Promise<FeishuSendResult | null> {
    return this.replyTo(app, message.messageId, words);
  }

  /**
   * A text reply to one message, as the app; null when its secret no longer decrypts. Writes nothing. Its Feishu uuid is
   * the message and the words, so the same event handled twice is delivered once.
   */
  async replyTo(app: FeishuOwnerApp, messageId: string, words: string): Promise<FeishuSendResult | null> {
    const credentials = credentialsOf(app);
    if (!credentials) return null;
    // Keyed on the app, the message answered and what the answer says: the same event processed again, or a retry whose
    // request got through, is one reply to Feishu (project instruction 15).
    const result = await this.outbound.reply(credentials, messageId, text(words), {
      uuid: feishuDedupeUuid('owner-reply', app.appId, messageId, words),
    });
    if (!result.ok) this.logger.warn(`feishu app ${app.appId}: a reply was not delivered (code ${result.feishuCode ?? result.status})`);
    return result;
  }
}

const text = (words: string) => ({ msgType: 'text', content: { text: words } });

/** The app's credentials, or null when its secret no longer decrypts (§4.1). */
export function credentialsOf(app: { platform: string; appId: string; appSecretEnc: string }): FeishuAppCredentials | null {
  try {
    return { platform: app.platform as FeishuPlatform, appId: app.appId, appSecret: decryptSecret(app.appSecretEnc) };
  } catch {
    return null;
  }
}
