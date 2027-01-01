import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { roleCovers } from '../auth/team-role';
import { hiddenWork } from '../auth/work-visibility';
import type { UiLanguage } from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { uiTranslator } from '../common/ui-language';
import { PrismaService } from '../prisma/prisma.service';
import type { ExternalTurnSender } from '../sessions/session-message';
import { sessionTurnStateSql } from '../sessions/session-turn-state';
import { SessionNotSendable, SessionsService } from '../sessions/sessions.service';
import { FeishuAttachments } from './feishu-attachments';
import { directCommandOf, feishuDerivedUuid, feishuTurnKey, refusalWords } from './feishu-direct.service';
import { feishuGroupReplies } from './feishu-chat-route.service';
import { resolveFeishuLocale } from './feishu-locale';
import { feishuOpenReplies, openSlotStarted, releaseOpenSlot, reserveOpenSlot } from './feishu-open-limits';
import type { FeishuMessageFile } from './feishu-message-content';
import { FeishuOutbound, feishuDedupeUuid } from './feishu-outbound';
import { feishuViewerOf } from './feishu-member';
import { credentialsOf, type FeishuOwnerApp } from './feishu-owner.service';
import type { FeishuActor } from './feishu-router';

/**
 * What the bot answers in a connected group (§8.2). Since everyone in the group reads it, never naming Orbit (§15.1) —
 * the bot's own name aside.
 */
export function feishuGroupWorkReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    started: (title: string) => t('server.feishuOpenDirectStarted', { title }),
    notAllowed: t('server.feishuGroupNotAllowed'),
    empty: (bot: string) => t('server.feishuGroupEmpty', { bot }),
    /** `/help`: a group on the app's open settings (§14.2) has no `/switch`. */
    help: (bot: string, route: Pick<FeishuGroupRoute, 'followsSession' | 'openAccess'>) => [
      t(route.followsSession ? 'server.feishuGroupHelpFollowing' : 'server.feishuGroupHelpNew', { bot }),
      ...(route.openAccess ? [] : [t('server.feishuGroupHelpSwitch', { bot })]),
      t('server.feishuGroupHelpPower', { bot }),
      t('server.feishuGroupHelpEnd', { bot }),
    ].join('\n'),
    notLinked: (bot: string) =>
      t('server.feishuGroupNotLinked', { bot, example: `<${t('server.feishuGroupRequestWord')}>` }),
    notStarted: (reason: string) => t('server.feishuOpenDirectNotStarted', { reason: groupReason(reason, locale) }),
    notSent: (reason: string) => t('server.feishuOpenDirectNotSent', { reason: groupReason(reason, locale) }),
    busy: (limit: number) => t('server.feishuGroupBusy', { limit }),
    dailyLimit: (limit: number) => t('server.feishuGroupDailyLimit', { limit }),
    gone: t('server.feishuGroupGone'),
  };
}

export const FEISHU_GROUP_WORK_REPLIES = feishuGroupWorkReplies('en');

/** What a group reads in place of a server's refusal that names Orbit (§15.1). */
export const FEISHU_GROUP_NEUTRAL_REASON = "the bot's owner needs to look into it";

/** What `/off` and `/on` are answered in a group (§8.7). */
export function feishuPowerReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    off: (bot: string) => t('server.feishuGroupOff', { bot }),
    /** Something the group had running could not be stopped. */
    offUnfinished: (bot: string) => t('server.feishuGroupOffUnfinished', { bot }),
    on: t('server.feishuGroupOn'),
    followed: t('server.feishuGroupOnFollowed'),
    notOwner: t('server.feishuGroupPowerNotOwner'),
  };
}

/** A turn refused in its own transaction: the group was switched off since its message was routed. */
class GroupSwitchedOff extends Error {}

/**
 * A server's refusal as the group reads it (§15.1). Refusals are written for the account owner and may name Orbit, its
 * pages or its tools; one that does is replaced whole by a neutral reason rather than edited, so no half-sentence about
 * Orbit reaches the group. So is one of a revive that describes the account's machines, tasks or other sessions.
 * Callers translate `refusalWords(error, locale)` BEFORE passing here so the scrubber catches both English and
 * localized refusals that mention Orbit or internal runner/claim/resume details.
 */
export function groupReason(reason: string, locale: UiLanguage = 'en'): string {
  return /orbit|managed runner|execution claim|may not be resumed/i.test(reason)
    ? uiTranslator(locale).t('server.feishuGroupNeutralReason')
    : reason;
}

/**
 * `last_spoken_at` of a topic reserved for a session not made yet (§8.2, F3-4): nobody has spoken in it. The start
 * stamps it with now() once the session exists, and only the start that does so records the activity.
 */
const RESERVED_AT = '1970-01-01T00:00:00Z';
/** How long a reservation whose session never came (the process died mid-start) still holds a slot. */
const RESERVATION_HOLD = '10 minutes';

/**
 * The confirmed, switched-on route of the group a mention was sent in (feishu_chat_route, §8.1) — or, while the bot is
 * open, the app's settings for a group that uses them (§14.2), with `openAccess`.
 */
export interface FeishuGroupRoute {
  ownerId: string;
  chatId: string;
  workspaceId: string;
  permissionMode: string;
  /** Who may send work besides the owner; empty means everyone in the group. */
  allowedOpenIds: string[];
  /**
   * Set for a group with no confirmed connection, served with the app's settings (§14.2): its implicit route is written
   * with a request's slot, named as Feishu gave the group, and its sessions count against the open bot's limits (§14.4).
   */
  openAccess?: { chatName: string | null };
  /** The one session the group follows (§8.5): every mention is a turn of it, and none starts a session. */
  followsSession?: string;
}

/** A mention of the bot in a connected group, as this branch reads it. */
export interface FeishuGroupMention {
  eventId: string;
  chatId: string;
  messageId: string;
  openId: string;
  /** The words with the @mentions dropped; empty when there are none. */
  text: string;
  /** The images, files and video sent with them. */
  files: FeishuMessageFile[];
  /** Feishu's root_id: set when the message was sent inside a topic. */
  rootId?: string;
}

/**
 * Work sent from a connected group (docs/feishu-bot-design.md §8.2, decision 4: one topic per request). The router hands
 * here every mention of the bot in a group whose route is confirmed and switched on, other than `connect`.
 *
 *   - A sender who is neither the bot's owner (in a team, where every sender is a member, nobody is) nor on the route's allowed list (when it has one) is answered with one
 *     sentence and nothing is written.
 *   - A top-level mention opens a session through `SessionsService.create` in the route's workspace, in the route's
 *     permission mode, owned by the route's account. The bot answers in a topic on that message (`reply_in_thread`)
 *     with `Started · <title>`, and the message is the root of the session's `feishu_thread`, so every turn's reply goes
 *     back into the topic through the outbox (§7.5). A refusal before the session is written is answered in the topic.
 *   - A mention inside a topic whose root is a session's is a turn of that session through `SessionsService.createTurn`,
 *     with no intent, so the ordinary steer / queue rules apply. A topic no session owns is answered and starts nothing.
 *   - In a group that follows one session (§8.5) every mention, in a topic or not, is a turn of that session, answered as
 *     a reply to the mention.
 *   - `/help` is answered with what can be sent in the group, and starts nothing.
 *   - Either way the turn records who sent it (§8.2, migration 0502): 'FEISHU', the sender's open_id and the name Feishu
 *     gives — unless the sender is the bot's owner, whose words are the owner's. Clients draw "From Feishu · <name>",
 *     and the runner tells the agent the message is not the account owner's.
 *
 * Handled at least once (§7.1), so every write is keyed on the event, as in feishu-direct.service.ts: the session's id
 * from the app and the message, a turn's clientTurnId from the app and the event, and every reply's Feishu uuid from the
 * message answered. Each new session or turn is recorded once as an activity with credentialKind=FEISHU (§7.2).
 */
@Injectable()
export class FeishuGroupService {
  private readonly logger = new Logger(FeishuGroupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbound: FeishuOutbound,
    private readonly attachments: FeishuAttachments,
    @Inject(forwardRef(() => SessionsService)) private readonly sessions: SessionsService,
  ) {}

  async handleMention(
    app: FeishuOwnerApp & { botName: string | null },
    actor: FeishuActor,
    route: FeishuGroupRoute,
    message: FeishuGroupMention,
    locale?: UiLanguage,
  ): Promise<void> {
    const resolvedLocale = locale ?? (await resolveFeishuLocale(this.prisma, app.ownerId, app.platform));
    const replies = feishuGroupWorkReplies(resolvedLocale);
    const inTopic = message.rootId !== undefined && message.rootId !== message.messageId;
    // In a team every sender here is a member: the list alone says which of them this group takes requests from.
    const allowed = (!app.member && app.ownerOpenId !== null && message.openId === app.ownerOpenId)
      || route.allowedOpenIds.length === 0 || route.allowedOpenIds.includes(message.openId);
    if (!allowed) {
      this.logger.log(`feishu app ${app.appId}: a group request from someone the route does not allow; nothing started`);
      await this.reply(app, message.messageId, 'not-allowed', replies.notAllowed, inTopic);
      return;
    }
    const bot = app.botName ?? 'bot';
    if (message.text === '' && message.files.length === 0) {
      await this.reply(app, message.messageId, 'empty', replies.empty(bot), inTopic);
      return;
    }
    // In a topic or with a file the bare word may be meant for the session; with its slash it is not.
    if (directCommandOf(message.text) === 'help' && (message.text.trim().startsWith('/') || (!inTopic && message.files.length === 0))) {
      await this.reply(app, message.messageId, 'help', replies.help(bot, route), inTopic);
      return;
    }
    const sender = await this.senderOf(app, message.openId);
    if (route.followsSession) await this.follow(app, actor, route, message, route.followsSession, inTopic, sender, resolvedLocale);
    else if (inTopic) await this.turn(app, actor, route, message, message.rootId!, bot, sender, resolvedLocale);
    else await this.start(app, actor, route, message, sender, resolvedLocale);
  }

  /**
   * `/off` and `/on` in a group (§8.7), from the bot's owner, in a team an ADMIN: the group is switched off as Settings does it
   * and what it has running is stopped, or it is switched back on as it was. In a group that uses the app's settings (§14.2)
   * too, whose route is written for it if need be.
   */
  async power(
    app: FeishuOwnerApp & { botName: string | null; accessMode: string }, actor: FeishuActor, message: Omit<FeishuGroupMention, 'files'>, sentAt: number, on: boolean, locale: UiLanguage,
  ): Promise<void> {
    const replies = feishuPowerReplies(locale);
    const bot = app.botName ?? 'bot';
    const inTopic = message.rootId !== undefined && message.rootId !== message.messageId;
    const answer = (words: string) => this.reply(app, message.messageId, 'power', words, inTopic);
    if (!app.ownerOpenId || message.openId !== app.ownerOpenId || (app.member && !roleCovers(app.member.role, 'ADMIN'))) return answer(replies.notOwner);
    // Feishu names a group only when asked; the Groups card shows the name of one written here (setPower), in an open bot's alone.
    const credentials = app.accessMode === 'AVAILABILITY_SCOPE' ? credentialsOf(app) : null;
    const unnamed = credentials && (await this.prisma.feishuChatRoute.count({ where: { appId: app.appId, chatId: message.chatId } })) === 0;
    const chatName = unnamed ? (await this.outbound.chatInfo(credentials, message.chatId))?.name ?? null : null;
    const outcome = await withTransactionRetry(this.prisma, (tx) => this.setPower(tx, app, actor, message, sentAt, on, chatName), loggedRetry(this.logger, 'feishuGroup.power'));
    this.logger.log(`feishu app ${app.appId}: ${on ? '/on' : '/off'} sent in a group by its owner (${outcome})`);
    if (outcome === 'OVERTAKEN') return;
    if (outcome === 'NOT_CONNECTED') return answer(feishuGroupReplies(locale).notConnected(bot));
    if (outcome === 'FOLLOWED') return answer(replies.followed);
    if (on) return answer(replies.on);
    const stopped = await this.sessions.stopWork(app.ownerId, await this.sessionsToStop(app, message.chatId));
    return answer(stopped ? replies.off(bot) : replies.offUnfinished(bot));
  }

  /**
   * The switch itself, under the route's lock. Feishu's events are handled in no fixed order, and one that failed later than those
   * after it, so each command leaves an activity row under an id derived from its message with when it was sent: one that was
   * sent before another already carried out changes nothing, and one handled again neither.
   */
  private async setPower(
    tx: Prisma.TransactionClient, app: FeishuOwnerApp & { accessMode: string }, actor: FeishuActor, message: Omit<FeishuGroupMention, 'files'>, sentAt: number, on: boolean, chatName: string | null,
  ): Promise<'DONE' | 'OVERTAKEN' | 'NOT_CONNECTED' | 'FOLLOWED'> {
    const { appId, ownerId } = app;
    const { chatId, messageId, openId } = message;
    const [route] = await tx.$queryRaw<Array<{ id: string; enabled: boolean; reason: string | null; usable: boolean; sessionId: string | null }>>`
      SELECT "id", "enabled", "disabled_reason" AS "reason", ("confirmed_at" IS NOT NULL OR "source" = 'OPEN_ACCESS') AS "usable", "session_id" AS "sessionId"
      FROM "feishu_chat_route" WHERE "app_id" = ${appId} AND "chat_id" = ${chatId} AND "owner_id" = ${ownerId}::uuid FOR UPDATE`;
    const idOf = (sent: string) => feishuDerivedUuid('feishu-group-power', appId, sent);
    if (await tx.activity.count({ where: { id: idOf(messageId) } })) return route?.enabled === on ? 'DONE' : 'OVERTAKEN';
    const later = await tx.$queryRaw<Array<{ messageId: string }>>`
      SELECT "payload" #>> '{event,message,message_id}' AS "messageId" FROM "feishu_inbound_event"
      WHERE "app_id" = ${appId} AND "event_type" = 'im.message.receive_v1' AND "payload" #>> '{event,message,chat_id}' = ${chatId}
        AND "payload" #>> '{event,message,content}' ~* '/(on|off)' AND ("payload" #>> '{header,create_time}')::numeric > ${sentAt}`;
    if (later.length > 0 && (await tx.activity.count({ where: { id: { in: later.map((sent) => idOf(sent.messageId)) } } })) > 0) return 'OVERTAKEN';

    if (!route?.usable) {
      const open = !app.member && app.accessMode === 'AVAILABILITY_SCOPE'
        && (await tx.feishuApp.count({ where: { appId, ownerId, openWorkspace: { is: { ownerId, deletedAt: null } } } })) > 0;
      if (!open) return 'NOT_CONNECTED';
      // A `connect` that was not confirmed keeps its ticket, and confirming it is the owner's to do.
      const off = { source: 'OPEN_ACCESS', enabled: false, disabledReason: 'OWNER' };
      if (!on) await tx.feishuChatRoute.upsert({ where: { appId_chatId: { appId, chatId } }, create: { ownerId, appId, chatId, chatName, ...off }, update: off });
    } else if (!on) {
      if (route.enabled) await tx.feishuChatRoute.update({ where: { id: route.id }, data: { enabled: false, disabledReason: 'OWNER' } });
    } else if (!route.enabled) {
      if (route.reason === 'BOT_REMOVED') return 'NOT_CONNECTED';
      // Another group may have been switched to its session while it was off.
      if (route.sessionId !== null && (await tx.feishuChatRoute.count({ where: { appId, ownerId, sessionId: route.sessionId, enabled: true } })) > 0) return 'FOLLOWED';
      await tx.feishuChatRoute.update({ where: { id: route.id }, data: { enabled: true, disabledReason: null } });
    }
    await tx.activity.create({
      data: { id: idOf(messageId), actorId: actor.actorId, type: on ? 'feishu.group.on' : 'feishu.group.off', credentialKind: 'FEISHU', payload: { chatId, appId, openId, messageId } },
    });
    return 'DONE';
  }

  /** The sessions the group started, whose topics are not marked as a following group's, and the one it follows. Not one it followed before. */
  private async sessionsToStop(app: FeishuOwnerApp, chatId: string): Promise<string[]> {
    const where = { appId: app.appId, ownerId: app.ownerId, chatId };
    const [started, route] = await Promise.all([
      this.prisma.feishuThread.findMany({ where: { ...where, isGroup: false }, select: { sessionId: true }, distinct: ['sessionId'] }),
      this.prisma.feishuChatRoute.findFirst({ where, select: { sessionId: true } }),
    ]);
    return [...new Set([...started.map(({ sessionId }) => sessionId), ...(route?.sessionId ? [route.sessionId] : [])])];
  }

  /** The group is off. Locked against `/off`, which so finds what the caller's transaction writes, or is found by it. */
  private async switchedOff(db: Pick<Prisma.TransactionClient, '$queryRaw'>, app: FeishuOwnerApp, chatId: string): Promise<boolean> {
    const [route] = await db.$queryRaw<Array<{ enabled: boolean }>>`
      SELECT "enabled" FROM "feishu_chat_route" WHERE "app_id" = ${app.appId} AND "chat_id" = ${chatId} AND "owner_id" = ${app.ownerId}::uuid FOR SHARE`;
    return route?.enabled === false;
  }

  /**
   * Who the turn is from when it is not the account owner (§8.2, sender attribution): a group member, by open_id and
   * the name Feishu gives for them. The bot's owner speaking in a group is the owner, and is no outside sender. The
   * name is read each handling, and a replay's turn keeps the one it was written with.
   */
  private async senderOf(app: FeishuOwnerApp, openId: string): Promise<ExternalTurnSender | undefined> {
    if (app.ownerOpenId !== null && openId === app.ownerOpenId) return undefined;
    const credentials = credentialsOf(app);
    const name = credentials ? await this.outbound.userName(credentials, openId) : null;
    return { source: 'FEISHU', id: openId, name };
  }

  /** A top-level mention: a session in the route's workspace and mode, answered in a topic. */
  private async start(
    app: FeishuOwnerApp & { botName: string | null },
    actor: FeishuActor,
    route: FeishuGroupRoute,
    message: FeishuGroupMention,
    sender: ExternalTurnSender | undefined,
    locale: UiLanguage,
  ): Promise<void> {
    const replies = feishuGroupWorkReplies(locale);
    const sessionId = feishuDerivedUuid('feishu-group-session', app.appId, message.messageId);
    const open = route.openAccess;
    if (open && !sender) {
      // The app's settings are for other people (§14.2): the owner connects the group to send work from it.
      this.logger.log(`feishu app ${app.appId}: the owner mentioned the bot in a group that is not connected; nothing started`);
      await this.reply(app, message.messageId, 'not-connected', feishuGroupReplies(locale).notConnected(app.botName ?? 'bot'), false);
      return;
    }
    const slot = { appId: app.appId, chatId: message.chatId, rootMessageId: message.messageId, sessionId };
    const find = () => this.prisma.session.findFirst({ where: { id: sessionId, ownerId: route.ownerId }, select: { id: true, title: true } });
    let session = await find();
    if (!session) {
      const refusal = await withTransactionRetry(this.prisma, (tx) => open
        ? this.reserveOpen(tx, app, route, message, sessionId, open, sender!, locale)
        : this.reserve(tx, app, route, message.chatId, message.messageId, sessionId, locale),
      loggedRetry(this.logger, 'feishuGroup.reserve'));
      if (refusal) {
        this.logger.log(`feishu app ${app.appId}: a group session was not started (over the route's limits)`);
        await this.reply(app, message.messageId, 'over-limit', refusal, true);
        return;
      }
      try {
        const attachmentIds = await this.attachments.keep(app, message, null);
        const made = await this.sessions.create(
          route.ownerId,
          { workspaceId: route.workspaceId, prompt: message.text, attachmentIds, permissionMode: route.permissionMode },
          { id: sessionId, credential: actor.credential, openedBy: 'FEISHU', requestedById: actor.actorId, ...(sender ? { externalSender: sender } : {}), openingSenderClient: { client: 'feishu' } },
        );
        session = { id: made.id, title: made.title };
      } catch (error) {
        // Written by another worker handling the same event: its key is taken, or its files are already the session's.
        if (error instanceof HttpException || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) session = await find();
        if (!session) {
          // Anything but a refusal fails the inbox attempt, and the next one finds the reservation and uses it.
          if (!(error instanceof HttpException)) throw error;
          if (open) await releaseOpenSlot(this.prisma, slot);
          else await this.release(app, message.chatId, message.messageId, sessionId);
          await this.attachments.discard(app, message, null);
          this.logger.log(`feishu app ${app.appId}: a group session was not started (${error.getStatus()})`);
          await this.reply(app, message.messageId, 'not-started', replies.notStarted(refusalWords(error, locale)), true);
          return;
        }
      }
    }
    const opened = session;
    // Switched off while it was being made: `/off` may have looked for what to stop before it was there.
    if (await this.switchedOff(this.prisma, app, message.chatId)) {
      await this.sessions.stopWork(route.ownerId, [opened.id]);
      await this.reply(app, message.messageId, 'switched-off', feishuGroupReplies(locale).switchedOff, true);
      return;
    }
    await withTransactionRetry(this.prisma, async (tx) => {
      if ((open ? await openSlotStarted(tx, slot) : await this.openReserved(tx, app, message.chatId, message.messageId, opened.id))
        || await this.registerTopic(tx, app, route, message.chatId, message.messageId, opened.id)) {
        await this.recordActivity(tx, actor, 'feishu.group.session.created', {
          sessionId: opened.id, workspaceId: route.workspaceId, chatId: message.chatId,
        });
      }
    }, loggedRetry(this.logger, 'feishuGroup.start'));
    this.logger.log(`feishu app ${app.appId}: session ${opened.id} started from a group`);
    // Keyed on the message alone, not the words: the title may have been renamed before a second handling.
    await this.reply(app, message.messageId, 'started', replies.started(opened.title), true);
  }

  /** A mention inside a topic: a turn of the topic's session. */
  private async turn(
    app: FeishuOwnerApp,
    actor: FeishuActor,
    route: FeishuGroupRoute,
    message: FeishuGroupMention,
    root: string,
    bot: string,
    sender: ExternalTurnSender | undefined,
    locale: UiLanguage,
  ): Promise<void> {
    const thread = await this.prisma.feishuThread.findFirst({
      where: { appId: app.appId, ownerId: route.ownerId, chatId: message.chatId, rootMessageId: root },
      select: { sessionId: true },
    });
    // In a team, a topic whose session another member keeps to themselves is not there for the sender.
    if (!thread || (await hiddenWork(this.prisma, feishuViewerOf(actor), [thread.sessionId])).has(thread.sessionId)) {
      await this.reply(app, message.messageId, 'not-linked', feishuGroupWorkReplies(locale).notLinked(bot), true);
      return;
    }
    await this.sendTurn(app, actor, route, message, { root, sessionId: thread.sessionId, inTopic: true }, sender, locale);
  }

  /** A mention in a group that follows session `sessionId`: a turn of it, whose answer is a reply to this message. */
  private async follow(
    app: FeishuOwnerApp,
    actor: FeishuActor,
    route: FeishuGroupRoute,
    message: FeishuGroupMention,
    sessionId: string,
    inTopic: boolean,
    sender: ExternalTurnSender | undefined,
    locale: UiLanguage,
  ): Promise<void> {
    // In a team, a session its member keeps to themselves takes nothing from the others.
    if ((await hiddenWork(this.prisma, feishuViewerOf(actor), [sessionId])).has(sessionId)) {
      await this.reply(app, message.messageId, 'not-allowed', feishuGroupWorkReplies(locale).notAllowed, inTopic);
      return;
    }
    await this.sendTurn(app, actor, route, message, { root: message.messageId, sessionId, inTopic }, sender, locale);
  }

  /** The mention as a turn of the session, whose answer goes back to the chain `root` starts. */
  private async sendTurn(
    app: FeishuOwnerApp,
    actor: FeishuActor,
    route: FeishuGroupRoute,
    message: FeishuGroupMention,
    { root, sessionId, inTopic }: { root: string; sessionId: string; inTopic: boolean },
    sender: ExternalTurnSender | undefined,
    locale: UiLanguage,
  ): Promise<void> {
    try {
      const attachmentIds = await this.attachments.keep(app, message, sessionId);
      const turn = { clientTurnId: feishuTurnKey(app.appId, message.eventId), content: message.text, attachmentIds };
      const opts: Parameters<SessionsService['resume']>[3] = {
        senderClient: { client: 'feishu' },
        // A group member's message is a person's: the row moves to the top of the list.
        listed: true,
        ...(sender ? { externalSender: sender } : { sentById: actor.actorId }),
        // Written with the turn, so a replay of this clientTurnId records nothing again.
        onTurnWritten: async (tx, turn) => {
          if (await this.switchedOff(tx, app, message.chatId)) throw new GroupSwitchedOff();
          await this.registerTopic(tx, app, route, message.chatId, root, sessionId);
          await this.recordActivity(tx, actor, 'feishu.group.session.turn', { sessionId, turnId: turn.id, chatId: message.chatId });
        },
      };
      try {
        await this.sessions.createTurn(route.ownerId, sessionId, turn, opts);
      } catch (error) {
        // An ended session is revived, as a message from the App does. One in Trash is refused by resume too.
        if (!(error instanceof SessionNotSendable)) throw error;
        await this.sessions.resume(route.ownerId, sessionId, turn, opts);
      }
    } catch (error) {
      if (error instanceof GroupSwitchedOff) {
        await this.attachments.discard(app, message, sessionId);
        await this.reply(app, message.messageId, 'switched-off', feishuGroupReplies(locale).switchedOff, inTopic);
        return;
      }
      if (!(error instanceof HttpException)) throw error;
      await this.attachments.discard(app, message, sessionId);
      this.logger.log(`feishu app ${app.appId}: a group message was not sent to session ${sessionId} (${error.getStatus()})`);
      await this.reply(app, message.messageId, 'not-sent', feishuGroupWorkReplies(locale).notSent(refusalWords(error, locale)), inTopic);
      return;
    }
    this.logger.log(`feishu app ${app.appId}: a group message went to session ${sessionId} as a turn`);
  }

  /**
   * Hold a slot of the route for the session `sessionId` about to be made from message `root`, or say why not (§8.1 the
   * limits, F3-4). Under the route row's lock, so two requests arriving together are counted one after the other: the
   * topic row is written here, before the session, and counts as the session from then on.
   *
   *   - at a time: the route's topics whose session is PENDING or RUNNING (a turn queued or being worked; a session
   *     waiting for its next message, ended or in Trash holds none), and those reserved for a session still being made;
   *   - a day: the route's topics opened since midnight UTC whose session exists or is still being made.
   *
   * A reservation of this very request (the same event handled again) passes as it is. Null when the slot is held.
   */
  private async reserve(
    tx: Prisma.TransactionClient,
    app: FeishuOwnerApp,
    route: FeishuGroupRoute,
    chatId: string,
    root: string,
    sessionId: string,
    locale: UiLanguage,
  ): Promise<string | null> {
    const replies = feishuGroupWorkReplies(locale);
    const [limits] = await tx.$queryRaw<Array<{ max: number; perDay: number }>>`
      SELECT "max_concurrent_sessions" AS "max", "sessions_per_day" AS "perDay" FROM "feishu_chat_route"
      WHERE "app_id" = ${app.appId} AND "chat_id" = ${chatId} AND "owner_id" = ${route.ownerId}::uuid
        AND "enabled" AND "confirmed_at" IS NOT NULL
      FOR UPDATE`;
    if (!limits) return replies.gone;
    const [mine] = await tx.$queryRaw<Array<{ one: number }>>`
      SELECT 1 AS "one" FROM "feishu_thread"
      WHERE "app_id" = ${app.appId} AND "chat_id" = ${chatId} AND "root_message_id" = ${root} AND "session_id" = ${sessionId}::uuid`;
    if (mine) return null;
    const [held] = await tx.$queryRaw<Array<{ running: number; today: number }>>`
      SELECT
        count(*) FILTER (WHERE (s."id" IS NULL AND t."created_at" > now() - ${RESERVATION_HOLD}::interval)
                            OR (${sessionTurnStateSql('s')} IN ('QUEUED', 'IN_FLIGHT') AND s."deleted_at" IS NULL))::int AS "running",
        count(*) FILTER (WHERE t."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                           AND (s."id" IS NOT NULL OR t."created_at" > now() - ${RESERVATION_HOLD}::interval))::int AS "today"
      FROM "feishu_thread" t
      LEFT JOIN "session" s ON s."id" = t."session_id" AND s."owner_id" = t."owner_id"
      WHERE t."app_id" = ${app.appId} AND t."chat_id" = ${chatId} AND t."owner_id" = ${route.ownerId}::uuid`;
    if (held!.running >= limits.max) return replies.busy(limits.max);
    if (held!.today >= limits.perDay) return replies.dailyLimit(limits.perDay);
    await tx.$executeRaw`
      INSERT INTO "feishu_thread" ("id", "owner_id", "app_id", "chat_id", "root_message_id", "session_id", "last_spoken_at")
      VALUES (${feishuDerivedUuid('feishu-thread', app.appId, chatId, root)}::uuid, ${route.ownerId}::uuid, ${app.appId}, ${chatId}, ${root},
              ${sessionId}::uuid, ${RESERVED_AT}::timestamptz)
      ON CONFLICT ("app_id", "chat_id", "root_message_id") DO NOTHING`;
    return null;
  }

  /**
   * Hold a slot of the open bot (§14.4) for the session `sessionId` about to be made from a group using the app's
   * settings, and write the group's implicit route with it (§14.2), or say why not. In one transaction, so a request
   * over a limit writes nothing at all; and the route exists before anything reads the session's topic (the cards'
   * `Started by <name> in <group>`, O5).
   *
   *   - The group's route row, when there is one, is locked first: a route the owner switched off meanwhile, or the bot
   *     left, is answered as such.
   *   - `reserveOpenSlot` counts under the app row's lock and writes the topic's row; not open any more, the group is
   *     not connected.
   *   - Then the implicit route: inserted with who used it first (source OPEN_ACCESS, on, unconfirmed), or made one from
   *     a connect that was never confirmed — whose ticket still works, and confirming it gives the group its own
   *     settings. A row already an implicit route, or confirmed, is left as it is, so a replay writes nothing more.
   */
  private async reserveOpen(
    tx: Prisma.TransactionClient,
    app: FeishuOwnerApp & { botName: string | null },
    route: FeishuGroupRoute,
    message: FeishuGroupMention,
    sessionId: string,
    open: NonNullable<FeishuGroupRoute['openAccess']>,
    sender: ExternalTurnSender,
    locale: UiLanguage,
  ): Promise<string | null> {
    const [row] = await tx.$queryRaw<Array<{ enabled: boolean; source: string; confirmed: boolean }>>`
      SELECT "enabled", "source", "confirmed_at" IS NOT NULL AS "confirmed" FROM "feishu_chat_route"
      WHERE "app_id" = ${app.appId} AND "chat_id" = ${message.chatId} AND "owner_id" = ${route.ownerId}::uuid
      FOR UPDATE`;
    if (row && row.source === 'OPEN_ACCESS' && !row.enabled && !row.confirmed) return feishuOpenReplies(locale).switchedOff;
    const slot = await reserveOpenSlot(
      tx,
      { appId: app.appId, ownerId: route.ownerId, chatId: message.chatId, rootMessageId: message.messageId, sessionId, openId: message.openId },
      locale,
    );
    if (!slot.ok) return slot.limit === 'NOT_OPEN' ? feishuGroupReplies(locale).notConnected(app.botName ?? 'bot') : slot.words;
    await tx.$executeRaw`
      INSERT INTO "feishu_chat_route"
        ("id", "owner_id", "app_id", "chat_id", "chat_name", "source", "enabled", "first_used_by_open_id", "first_used_by_name", "first_used_at", "updated_at")
      VALUES (${randomUUID()}::uuid, ${route.ownerId}::uuid, ${app.appId}, ${message.chatId}, ${open.chatName}, 'OPEN_ACCESS', true,
              ${message.openId}, ${sender.name}, now(), now())
      ON CONFLICT ("app_id", "chat_id") DO UPDATE SET
        "source" = 'OPEN_ACCESS', "enabled" = true, "disabled_reason" = NULL,
        "chat_name" = COALESCE(EXCLUDED."chat_name", "feishu_chat_route"."chat_name"),
        "first_used_by_open_id" = EXCLUDED."first_used_by_open_id", "first_used_by_name" = EXCLUDED."first_used_by_name",
        "first_used_at" = EXCLUDED."first_used_at", "updated_at" = now()
      WHERE "feishu_chat_route"."source" = 'CONNECT' AND "feishu_chat_route"."confirmed_at" IS NULL`;
    return null;
  }

  /** Give back the slot of a session that was refused before it was written: its reservation, never a made session's topic. */
  private async release(app: FeishuOwnerApp, chatId: string, root: string, sessionId: string): Promise<void> {
    await this.prisma.$executeRaw`
      DELETE FROM "feishu_thread" t
      WHERE t."app_id" = ${app.appId} AND t."chat_id" = ${chatId} AND t."root_message_id" = ${root} AND t."session_id" = ${sessionId}::uuid
        AND t."last_spoken_at" = ${RESERVED_AT}::timestamptz
        AND NOT EXISTS (SELECT 1 FROM "session" s WHERE s."id" = t."session_id")`;
  }

  /** Stamp the reserved topic of a session now made as spoken in; true for the one start that does. */
  private async openReserved(tx: Prisma.TransactionClient, app: FeishuOwnerApp, chatId: string, root: string, sessionId: string): Promise<boolean> {
    const stamped = await tx.$executeRaw`
      UPDATE "feishu_thread" SET "last_spoken_at" = now(), "updated_at" = now()
      WHERE "app_id" = ${app.appId} AND "chat_id" = ${chatId} AND "root_message_id" = ${root} AND "session_id" = ${sessionId}::uuid
        AND "last_spoken_at" = ${RESERVED_AT}::timestamptz`;
    return stamped > 0;
  }

  /** Make the topic `(chatId, root)` session S's, spoken in now; true when this wrote it. A topic is one session's. */
  private async registerTopic(
    tx: Prisma.TransactionClient, app: FeishuOwnerApp, route: FeishuGroupRoute, chatId: string, root: string, sessionId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ inserted: boolean }>>`
      INSERT INTO "feishu_thread" ("id", "owner_id", "app_id", "chat_id", "root_message_id", "session_id", "is_group")
      VALUES (${feishuDerivedUuid('feishu-thread', app.appId, chatId, root)}::uuid, ${route.ownerId}::uuid, ${app.appId}, ${chatId}, ${root}, ${sessionId}::uuid,
              ${route.followsSession !== undefined})
      ON CONFLICT ("app_id", "chat_id", "root_message_id") DO UPDATE
        SET "last_spoken_at" = now(), "updated_at" = now()
        WHERE "feishu_thread"."session_id" = EXCLUDED."session_id"
      RETURNING (xmax = 0) AS "inserted"`;
    return rows[0]?.inserted === true;
  }

  /** The record that this was done from Feishu, by whom, on which message (§7.2). */
  private async recordActivity(tx: Prisma.TransactionClient, actor: FeishuActor, type: string, payload: Record<string, unknown>): Promise<void> {
    const { appId, openId, messageId } = actor.credential;
    await tx.activity.create({
      data: { actorId: actor.actorId, type, payload: { ...payload, appId, openId, messageId: messageId ?? null } as Prisma.InputJsonValue, credentialKind: 'FEISHU' },
    });
  }

  private async reply(app: FeishuOwnerApp, messageId: string, purpose: string, words: string, inTopic: boolean): Promise<void> {
    const credentials = credentialsOf(app);
    if (!credentials) return;
    const result = await this.outbound.reply(credentials, messageId, { msgType: 'text', content: { text: words } }, {
      replyInThread: inTopic,
      uuid: feishuDedupeUuid('group-work-reply', app.appId, messageId, purpose),
    });
    if (!result.ok) this.logger.warn(`feishu app ${app.appId}: a group reply was not delivered (code ${result.feishuCode ?? result.status})`);
  }
}
