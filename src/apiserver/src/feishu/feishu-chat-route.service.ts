import { createHash, createHmac, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { FeishuChatRoute as FeishuChatRouteRow } from '@prisma/client';
import {
  FEISHU_CHAT_BOT_REMOVED,
  FEISHU_CHAT_BOT_REMOVED_MESSAGE,
  FEISHU_CHAT_NOT_FOUND_MESSAGE,
  FEISHU_CHAT_PLACE_REQUIRED_MESSAGE,
  FEISHU_CHAT_TICKET_INVALID,
  FEISHU_CHAT_TICKET_INVALID_MESSAGE,
  FEISHU_CHAT_TICKET_TTL_MINUTES,
  FEISHU_CHAT_USES_APP_SETTINGS_MESSAGE,
  FEISHU_CONNECT_GROUP_PATH,
  FEISHU_REFUSAL_ERROR_KEYS,
  PermissionMode,
  type FeishuChatChange,
  type FeishuChatConfirm,
  type FeishuChatFollows,
  type FeishuChatDisabledReason,
  type FeishuChatRoute,
  type FeishuChatRouteSource,
  type FeishuChatRoutes,
  type UiLanguage,
} from '@orbit/shared';
import { humanErrorBody, withErrorKey } from '../common/human-error';
import { uiTranslator } from '../common/ui-language';
import { PrismaService } from '../prisma/prisma.service';
import { renderConnectGroupCard } from './cards/feishu-cards';
import { resolveFeishuLocale } from './feishu-locale';
import type { FeishuAppCredentials } from './feishu-open-platform';
import { FeishuOutbound, feishuDedupeUuid, type FeishuCreateChatResult } from './feishu-outbound';
import { feishuDerivedUuid } from './feishu-derived-uuid';
import type { FeishuGroupRoute } from './feishu-group.service';
import { SWITCH_SESSION, linkedSession } from '../sessions/switch-command';
import type { FeishuActor } from './feishu-router';
import { FEISHU_OPEN_REPLIES } from './feishu-open-limits';
import { feishuOpenIdOf, feishuViewerOf } from './feishu-member';
import { feishuOpenReplies } from './feishu-open-limits';
import { credentialsOf, type FeishuOwnerApp } from './feishu-owner.service';
import { roleCovers } from '../auth/team-role';
import { hiddenWork } from '../auth/work-visibility';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { recordForTeam } from '../accounts/team-audit';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';

/**
 * What the bot answers in a group (§8.1). Since everyone in the group reads it, never naming Orbit (§15.1) —
 * the bot's own name, which the owner gives it in Feishu, aside.
 */
export function feishuGroupReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    /** `connect` from the owner: the card went to the owner's direct chat with the bot (§15.1). */
    connectSent: t('server.feishuGroupConnectSent'),
    /** The same, in a group that follows a session (§8.5). */
    followSent: t('server.feishuGroupFollowSent'),
    /** `connect` from anyone but the owner. */
    strangerConnect: t('server.feishuGroupStrangerConnect'),
    /** `connect` from a member of a team who is not an ADMIN of it, as in Settings. */
    memberConnect: 'Only an admin of the team this bot belongs to can connect this group.',
    /** `connect` in a group with people from another organization. */
    external: t('server.feishuGroupExternal'),
    /** `connect` when Feishu would not say what the group is. */
    unreadable: t('server.feishuGroupUnreadable'),
    /** A mention in a group that was never connected, or whose connection was never confirmed (§8.1). */
    notConnected: (bot: string) => t('server.feishuGroupNotConnected', { bot }),
    /** A mention in a connected group that is switched off. */
    switchedOff: t('server.feishuGroupSwitchedOff'),
  };
}

export const FEISHU_GROUP_REPLIES = feishuGroupReplies('en');

/** What `/group` is answered in the owner's direct chat (§8.5). */
export function feishuMakeGroupReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    which: t('server.feishuMakeGroupWhich'),
    gone: t('server.feishuMakeGroupGone'),
    memberOnly: t('server.feishuMakeGroupAdminOnly'),
    has: (name: string) => t('server.feishuMakeGroupHas', { name }),
    made: (name: string) => t('server.feishuMakeGroupMade', { name }),
    /** Feishu refused; what is most often missing is the permission. */
    notMade: (reason: string) => t('server.feishuMakeGroupNotMade', { reason }),
    /** Feishu was asked and never answered. */
    unsure: t('server.feishuMakeGroupUnsure'),
    /** In the group itself, under the session's title. */
    following: t('server.feishuGroupFollowing'),
  };
}

/** What `/switch` is answered, in a group (§8.6) and in the owner's direct chat (§7.3). A group reads some, so none names Orbit (§15.1). */
export function feishuSwitchReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    usage: t('server.feishuSwitchUsage'),
    unknown: t('server.feishuSwitchUnknown'),
    /** Sent as a reply in a direct chat, where the chain it is in is another session's. */
    asReply: t('server.feishuSwitchAsReply'),
    direct: (title: string) => t('server.feishuSwitchedDirect', { title }),
    notOwner: t('server.feishuSwitchNotOwner'),
    followed: t('server.feishuSwitchFollowed'),
    /** The group already follows it. */
    already: t('server.feishuGroupFollowing'),
    group: t('server.feishuSwitchedGroup'),
  };
}

/** The longest group name asked for, as Feishu advises. */
const GROUP_NAME_MAX = 60;
/** Times Feishu is asked for the same group while it does not answer. */
const MAKE_GROUP_TRIES = 3;

/** The app as the router read it, with the bot's name for the replies. */
export type FeishuChatApp = FeishuOwnerApp & { botName: string | null };

/** A message in a group that @-mentions the bot. `text` is empty for anything but text. */
export interface FeishuGroupMessage {
  eventId: string;
  chatId: string;
  messageId: string;
  openId: string;
  text: string;
}

/** The SHA-256 a ticket is stored as. */
export const hashChatTicket = (ticket: string): string => createHash('sha256').update(ticket).digest('hex');

/**
 * The ticket an event issues: derived from the app, the event and this server's PROVIDER_SECRET_KEY, so the same event
 * processed again issues the same ticket — and the same card — while nobody without the key can derive one.
 */
export function chatTicketFor(appId: string, eventId: string): string {
  const key = createHash('sha256').update(`feishu-chat-ticket:${process.env.PROVIDER_SECRET_KEY ?? ''}`).digest();
  return createHmac('sha256', key).update(`${appId}\n${eventId}`).digest('base64url').slice(0, 43);
}

/** Where the card's button goes: Orbit's confirm page, with the ticket. */
function confirmUrl(ticket: string): string {
  const origin = (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
  return `${origin}${FEISHU_CONNECT_GROUP_PATH}?ticket=${encodeURIComponent(ticket)}`;
}

/** Rows the Groups card lists: the connected groups, and those using the app's settings (§14.2). */
const LISTED = (ownerId: string) => ({ ownerId, OR: [{ confirmedAt: { not: null } }, { source: 'OPEN_ACCESS' }] });

function present(row: FeishuChatRouteRow, sessionsToday: number, follows: ReadonlyMap<string, FeishuChatFollows>): FeishuChatRoute {
  return {
    id: row.id,
    chatId: row.chatId,
    chatName: row.chatName,
    source: row.source as FeishuChatRouteSource,
    firstUsedByOpenId: row.firstUsedByOpenId,
    firstUsedByName: row.firstUsedByName,
    firstUsedAt: row.firstUsedAt?.toISOString() ?? null,
    sessionsToday,
    workspaceId: row.workspaceId ?? '',
    permissionMode: row.permissionMode ?? '',
    followsSession: row.sessionId === null ? null : follows.get(row.sessionId) ?? { id: row.sessionId, title: null },
    allowedOpenIds: row.allowedOpenIds,
    maxConcurrentSessions: row.maxConcurrentSessions,
    sessionsPerDay: row.sessionsPerDay,
    enabled: row.enabled,
    disabledReason: (row.disabledReason as FeishuChatDisabledReason | null) ?? null,
    confirmedAt: (row.confirmedAt ?? row.createdAt).toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Group chats connected to Orbit (docs/feishu-bot-design.md §8.1, §8.3; `feishu_chat_route`, migration 0496).
 *
 * The owner sends `@<bot> connect` in a group (`handleGroupMessage`). From anyone else it is refused with one sentence and
 * writes nothing; a group with members from another organization, or one Feishu will not describe, likewise. Otherwise the
 * group's row is made, or found, holding a one-time ticket bound to the owner's open_id and the group; the bot sends the
 * owner, in their direct chat with it, a card whose button opens Orbit's confirm page, and answers the group with one
 * sentence saying so (§15.1). The ticket is derived from the event (`chatTicketFor`), and the row
 * is not touched again by the event that already issued its ticket, so the same event processed twice issues one ticket,
 * one card and one sentence (Feishu's uuid), and never reopens a ticket that was used.
 *
 * Confirming (`confirm`, an owner-channel route: a personal access token is refused) writes the workspace, the permission
 * mode, the allowed senders and the limits, switches the route on and clears the ticket, in one conditional UPDATE: a
 * ticket works once, within FEISHU_CHAT_TICKET_TTL_MINUTES, and only while the open_id it was issued to is still the app's
 * owner. Until then, and while a confirmed route is off, a mention in the group starts nothing and is answered with one
 * sentence. A group that follows one session (`makeGroup`, §8.5) keeps it when it is connected again: only who may instruct it
 * is chosen. `/switch <link>` in a connected group (`switchGroup`, §8.6) has it follow another. The bot removed from the group (`botRemoved`) switches its route off.
 */
@Injectable()
export class FeishuChatRouteService {
  private readonly logger = new Logger(FeishuChatRouteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbound: FeishuOutbound,
  ) {}

  /**
   * A group message that @-mentions the bot: `connect`, `/switch` in a connected group, or anything else in a group that
   * cannot run it — answered here.
   * In a group whose route is confirmed and on, the route is returned, and the request is FeishuGroupService's (§8.2);
   * while the bot is open, so is one of a group that uses the app's settings (§14.2, `openGroup`).
   */
  async handleGroupMessage(app: FeishuChatApp, actor: FeishuActor, message: FeishuGroupMessage, locale?: UiLanguage): Promise<FeishuGroupRoute | null> {
    const resolvedLocale = locale ?? (await resolveFeishuLocale(this.prisma, app.ownerId, app.platform));
    if (message.text.trim().toLowerCase() === 'connect') {
      await this.connect(app, message, resolvedLocale);
      return null;
    }
    const route = await this.prisma.feishuChatRoute.findUnique({
      where: { appId_chatId: { appId: app.appId, chatId: message.chatId } },
      select: {
        ownerId: true, chatId: true, chatName: true, workspaceId: true, permissionMode: true, allowedOpenIds: true, confirmedAt: true,
        enabled: true, source: true, sessionId: true,
      },
    });
    if (!route?.confirmedAt) return this.openGroup(app, message, route, resolvedLocale);
    if (!route.enabled) {
      this.logger.log(`feishu app ${app.appId}: a mention in a group whose connection is off; nothing started`);
      await this.replyText(app, message.messageId, feishuGroupReplies(resolvedLocale).switchedOff);
      return null;
    }
    // A confirmed route always holds both (the confirm writes them together).
    if (!route.workspaceId || !route.permissionMode) return null;
    const target = SWITCH_SESSION.exec(message.text.trim());
    if (target) {
      await this.switchGroup(app, actor, message, route.sessionId, target[1] ?? '', resolvedLocale);
      return null;
    }
    this.logger.log(`feishu app ${app.appId}: a mention in a connected group`);
    return { ownerId: route.ownerId, chatId: route.chatId, workspaceId: route.workspaceId, permissionMode: route.permissionMode, allowedOpenIds: route.allowedOpenIds,
      ...(route.sessionId === null ? {} : { followsSession: route.sessionId }) };
  }

  /**
   * A mention in a group with no confirmed connection (§14.2). While the bot is open (AVAILABILITY_SCOPE with a live
   * workspace), an implicit route's group, or an internal group never connected — or whose connect was never confirmed —
   * is served with the app's settings: the route returned carries `openAccess`, and FeishuGroupService writes the
   * implicit route with the session's slot. An implicit route the owner switched off, or the bot was removed from, is
   * answered with one sentence; a group with people from another organization, or one Feishu will not describe, too.
   * Not open, the group is not connected, as before. Nothing here writes.
   */
  private async openGroup(
    app: FeishuChatApp,
    message: FeishuGroupMessage,
    route: { ownerId: string; chatId: string; chatName: string | null; enabled: boolean; source: string } | null,
    locale: UiLanguage,
  ): Promise<FeishuGroupRoute | null> {
    const replies = feishuGroupReplies(locale);
    const open = app.member ? null : await this.openSettings(app);
    if (!open) {
      this.logger.log(`feishu app ${app.appId}: a mention in a group that is not connected; nothing started`);
      await this.replyText(app, message.messageId, replies.notConnected(app.botName ?? 'bot'));
      return null;
    }
    const implicit = route?.source === 'OPEN_ACCESS';
    if (implicit && !route.enabled) {
      this.logger.log(`feishu app ${app.appId}: a mention in a group using the app's settings that is switched off; nothing started`);
      await this.replyText(app, message.messageId, feishuOpenReplies(locale).switchedOff);
      return null;
    }
    let chatName = route?.chatName ?? null;
    if (!implicit) {
      // The first request from a group: it must be one inside the organization (§14.2), as for connect (§8.1).
      const credentials = credentialsOf(app);
      const chat = credentials ? await this.outbound.chatInfo(credentials, message.chatId) : null;
      if (!chat) {
        await this.replyText(app, message.messageId, replies.unreadable);
        return null;
      }
      if (chat.external) {
        this.logger.log(`feishu app ${app.appId}: a mention in an external group, refused`);
        await this.replyText(app, message.messageId, replies.external);
        return null;
      }
      chatName = chat.name ?? chatName;
    }
    this.logger.log(`feishu app ${app.appId}: a mention in a group using the app's settings`);
    return {
      ownerId: app.ownerId, chatId: message.chatId, workspaceId: open.workspaceId, permissionMode: open.permissionMode, allowedOpenIds: [],
      openAccess: { chatName },
    };
  }

  /** Where and how other people's sessions run while the bot is open (§14.1); null when it is not (or its workspace is gone). */
  private async openSettings(app: FeishuChatApp): Promise<{ workspaceId: string; permissionMode: string } | null> {
    const row = await this.prisma.feishuApp.findFirst({
      where: { appId: app.appId, ownerId: app.ownerId, accessMode: 'AVAILABILITY_SCOPE', openWorkspace: { is: { ownerId: app.ownerId, deletedAt: null } } },
      select: { openWorkspaceId: true, openPermissionMode: true },
    });
    return row?.openWorkspaceId ? { workspaceId: row.openWorkspaceId, permissionMode: row.openPermissionMode } : null;
  }

  private async connect(app: FeishuChatApp, message: FeishuGroupMessage, locale: UiLanguage): Promise<void> {
    const replies = feishuGroupReplies(locale);
    if (!app.ownerOpenId || message.openId !== app.ownerOpenId) {
      this.logger.log(`feishu app ${app.appId}: connect sent in a group by someone other than the owner, refused`);
      await this.replyText(app, message.messageId, replies.strangerConnect);
      return;
    }
    if (app.member && !roleCovers(app.member.role, 'ADMIN')) {
      this.logger.log(`feishu app ${app.appId}: connect sent in a group by a member below ADMIN, refused`);
      await this.replyText(app, message.messageId, FEISHU_GROUP_REPLIES.memberConnect);
      return;
    }
    const credentials = credentialsOf(app);
    if (!credentials) return;
    const chat = await this.outbound.chatInfo(credentials, message.chatId);
    if (!chat) {
      await this.replyText(app, message.messageId, replies.unreadable);
      return;
    }
    if (chat.external) {
      this.logger.log(`feishu app ${app.appId}: connect sent in an external group, refused`);
      await this.replyText(app, message.messageId, replies.external);
      return;
    }
    const ticket = chatTicketFor(app.appId, message.eventId);
    const expiresAt = new Date(Date.now() + FEISHU_CHAT_TICKET_TTL_MINUTES * 60_000);
    // One statement: the group's row made or given this ticket — unless this very event already gave it one, which
    // may since have been used.
    await this.prisma.$executeRaw`
      INSERT INTO "feishu_chat_route"
        ("id", "owner_id", "app_id", "chat_id", "chat_name", "ticket_hash", "ticket_open_id", "ticket_event_id", "ticket_expires_at", "updated_at")
      VALUES (${randomUUID()}::uuid, ${app.ownerId}::uuid, ${app.appId}, ${message.chatId}, ${chat.name}, ${hashChatTicket(ticket)},
              ${message.openId}, ${message.eventId}, ${expiresAt}::timestamptz, now())
      ON CONFLICT ("app_id", "chat_id") DO UPDATE SET
        "chat_name" = COALESCE(EXCLUDED."chat_name", "feishu_chat_route"."chat_name"),
        "ticket_hash" = EXCLUDED."ticket_hash",
        "ticket_open_id" = EXCLUDED."ticket_open_id",
        "ticket_event_id" = EXCLUDED."ticket_event_id",
        "ticket_expires_at" = EXCLUDED."ticket_expires_at",
        "updated_at" = now()
      WHERE "feishu_chat_route"."ticket_event_id" IS DISTINCT FROM EXCLUDED."ticket_event_id"`;
    const route = await this.prisma.feishuChatRoute.findUnique({
      where: { appId_chatId: { appId: app.appId, chatId: message.chatId } }, select: { sessionId: true },
    });
    // The card goes to the owner's direct chat with the bot, never into the group (§15.1): only the owner can use its
    // link, and the group reads one sentence saying so.
    const card = renderConnectGroupCard(chat.name, confirmUrl(ticket), FEISHU_CHAT_TICKET_TTL_MINUTES, locale, Boolean(route?.sessionId));
    const sent = await this.outbound.send(credentials, { receiveIdType: 'open_id', receiveId: message.openId }, { msgType: 'interactive', content: card }, {
      uuid: feishuDedupeUuid('connect-card', app.appId, message.messageId),
    });
    if (!sent.ok) {
      this.logger.warn(`feishu app ${app.appId}: the connect card was not delivered to the owner (code ${sent.feishuCode ?? sent.status})`);
      return;
    }
    this.logger.log(`feishu app ${app.appId} of account ${app.ownerId}: the owner asked to connect a group; card sent to the owner`);
    await this.replyText(app, message.messageId, route?.sessionId ? replies.followSent : replies.connectSent);
  }

  /**
   * `/group [name]` in the owner's direct chat, or its agent asked for one there (§8.5): make a private group for session
   * `sessionId`, which the caller found the sender sees, and have it follow that session. Answers what the owner is told; null when the app has no readable secret.
   *
   * Keyed on the message: the group is asked for with a `uuid` derived from it and its route has an id derived from it, so
   * the event handled again finds both and says the same. The group follows from the moment its route is written; the bot
   * then says so there, and that message is the chain the session's next answers go back to.
   */
  async makeGroup(
    app: FeishuOwnerApp, actor: FeishuActor, messageId: string, sessionId: string, asked: string | undefined, locale: UiLanguage,
  ): Promise<string | null> {
    const replies = feishuMakeGroupReplies(locale);
    const credentials = credentialsOf(app);
    if (!credentials) return null;
    // A group is one of the team's settings, as in `connect`.
    if (app.member && !roleCovers(app.member.role, 'ADMIN')) return replies.memberOnly;
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId: app.ownerId, deletedAt: null, workspace: { is: VISIBLE_WORKSPACE } },
      select: { title: true, workspaceId: true, permissionMode: true },
    });
    if (!session?.workspaceId) return replies.gone;
    const { workspaceId, permissionMode } = session;
    const id = feishuDerivedUuid('feishu-made-group', app.appId, messageId);
    const had = await this.prisma.feishuChatRoute.findFirst({
      where: { appId: app.appId, ownerId: app.ownerId, sessionId, OR: [{ id }, { enabled: true }] }, select: { id: true, chatId: true, chatName: true },
    });
    if (had && had.id !== id) return replies.has(had.chatName ?? '');
    const words = (asked ?? session.title).replace(/\s+/g, ' ').trim() || session.title;
    const name = had?.chatName ?? [...words].slice(0, GROUP_NAME_MAX).join('').trim();
    let chatId = had?.chatId;
    if (chatId === undefined) {
      const made = await this.askForGroup(app.appId, credentials, { name, ownerOpenId: actor.credential.openId, uuid: feishuDedupeUuid('make-group', app.appId, messageId) });
      if (!made.ok && made.feishuCode !== null && (made.status ?? 500) < 500) {
        return replies.notMade(`${made.feishuMsg || 'Feishu gave no reason'} (${made.feishuCode})`);
      }
      if (!made.ok || made.chatId === null) return replies.unsure;
      chatId = made.chatId;
      const route = {
        id, ownerId: app.ownerId, appId: app.appId, chatId, chatName: name, sessionId, workspaceId,
        permissionMode: permissionMode ?? PermissionMode.DEFAULT, allowedOpenIds: [actor.credential.openId], enabled: true, confirmedAt: new Date(),
      };
      await withTransactionRetry(this.prisma, async (tx) => {
        const { count } = await tx.feishuChatRoute.createMany({ data: [route], skipDuplicates: true });
        if (count === 0) return;
        await tx.activity.create({
          data: {
            actorId: actor.actorId, type: 'feishu.group.made', credentialKind: 'FEISHU',
            payload: { sessionId, chatId: route.chatId, appId: app.appId, openId: actor.credential.openId, messageId },
          },
        });
      }, loggedRetry(this.logger, 'feishuChatRoute.makeGroup'));
      this.logger.log(`feishu app ${app.appId}: made a group for session ${sessionId}`);
    }
    await this.announce(app, credentials, chatId, sessionId, `${session.title}\n\n${replies.following}`, messageId);
    return replies.made(name);
  }

  /**
   * `/switch <link>` in a connected group (§8.6): have it follow the session the link opens, in place of what it did. Only
   * the bot's owner may, in a team an ADMIN, for a session they see; as in `makeGroup`, only they may instruct it then, and
   * one session has one group.
   *
   * Keyed on the message: the activity row, written with the route under an id derived from it, says the switch was made,
   * so the event handled again changes nothing and says the same.
   */
  private async switchGroup(
    app: FeishuChatApp, actor: FeishuActor, message: FeishuGroupMessage, follows: string | null, words: string, locale: UiLanguage,
  ): Promise<void> {
    const replies = feishuSwitchReplies(locale);
    const answer = (text: string) => this.replyText(app, message.messageId, text);
    const credentials = credentialsOf(app);
    if (!credentials) return;
    if (!app.ownerOpenId || message.openId !== app.ownerOpenId || (app.member && !roleCovers(app.member.role, 'ADMIN'))) {
      this.logger.log(`feishu app ${app.appId}: /switch sent in a group by someone who may not, refused`);
      return answer(replies.notOwner);
    }
    const sessionId = linkedSession(words);
    if (!sessionId) return answer(replies.usage);
    const session = await this.switchTarget(actor, sessionId);
    if (!session) return answer(replies.unknown);
    const { appId } = app;
    const { chatId, messageId, openId } = message;
    const id = feishuDerivedUuid('feishu-group-switched', appId, messageId);
    if (!(await this.prisma.activity.findUnique({ where: { id }, select: { id: true } }))) {
      if (follows === sessionId) return answer(replies.already);
      if (await this.prisma.feishuChatRoute.count({ where: { appId, ownerId: app.ownerId, sessionId, enabled: true } })) return answer(replies.followed);
      await withTransactionRetry(this.prisma, async (tx) => {
        const { count } = await tx.activity.createMany({
          data: [{ id, actorId: actor.actorId, type: 'feishu.group.switched', credentialKind: 'FEISHU', payload: { sessionId, chatId, appId, openId, messageId } }],
          skipDuplicates: true,
        });
        if (count === 0) return;
        await tx.feishuChatRoute.updateMany({
          where: { appId, chatId, ownerId: app.ownerId },
          data: { sessionId, workspaceId: session.workspaceId, permissionMode: session.permissionMode ?? PermissionMode.DEFAULT, allowedOpenIds: [openId] },
        });
      }, loggedRetry(this.logger, 'feishuChatRoute.switchGroup'));
      this.logger.log(`feishu app ${appId}: a group was switched to session ${sessionId}`);
    }
    await this.announce(app, credentials, chatId, sessionId, `${session.title}\n\n${replies.group}`, messageId);
  }

  /** The session a `/switch` link names, when it is the account's, not in Trash, and one the sender sees; else null. */
  async switchTarget(actor: FeishuActor, sessionId: string): Promise<{ title: string; workspaceId: string | null; permissionMode: string | null } | null> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId: actor.ownerId, deletedAt: null, workspace: { is: VISIBLE_WORKSPACE } },
      select: { title: true, workspaceId: true, permissionMode: true },
    });
    return session && !(await hiddenWork(this.prisma, feishuViewerOf(actor), [sessionId])).has(sessionId) ? session : null;
  }

  /** Ask Feishu for a group, and again under the same `uuid` while it does not answer or fails on its side. */
  private async askForGroup(
    appId: string, credentials: FeishuAppCredentials, group: Parameters<FeishuOutbound['createChat']>[1],
  ): Promise<FeishuCreateChatResult> {
    for (let attempt = 1; ; attempt++) {
      const made = await this.outbound.createChat(credentials, group);
      if (made.ok) return made;
      this.logger.warn(`feishu app ${appId}: a group was not made on attempt ${attempt} (code ${made.feishuCode ?? made.status ?? 'none'})`);
      if ((made.status !== null && made.status < 500) || attempt === MAKE_GROUP_TRIES) return made;
      await this.outbound.wait(this.outbound.timing.rateLimitDefaultMs);
    }
  }

  /** Say in the group which session it follows, and make that message a chain of the session. One that does not arrive is logged only. */
  private async announce(app: FeishuOwnerApp, credentials: FeishuAppCredentials, chatId: string, sessionId: string, text: string, messageId: string): Promise<void> {
    const sent = await this.outbound.send(credentials, { receiveIdType: 'chat_id', receiveId: chatId }, { msgType: 'text', content: { text } }, {
      uuid: feishuDedupeUuid('group-follows', app.appId, messageId),
    });
    if (!sent.ok || !sent.messageId) {
      this.logger.warn(`feishu app ${app.appId}: a group was not told which session it follows (code ${sent.ok ? 'none' : sent.feishuCode ?? sent.status})`);
      return;
    }
    await this.prisma.feishuThread.createMany({
      data: [{
        id: feishuDerivedUuid('feishu-thread', app.appId, chatId, sent.messageId), ownerId: app.ownerId, appId: app.appId, chatId,
        rootMessageId: sent.messageId, sessionId, isGroup: true,
      }],
      skipDuplicates: true,
    });
  }

  /** `im.chat.member.bot.deleted_v1` (§8.1): the group's route is switched off, and any live ticket stops working. */
  async botRemoved(appId: string, chatId: string): Promise<void> {
    if (!chatId) return;
    const changed = await this.prisma.$executeRaw`
      UPDATE "feishu_chat_route"
      SET "enabled" = false,
          "disabled_reason" = CASE WHEN "confirmed_at" IS NULL AND "source" <> 'OPEN_ACCESS' THEN NULL ELSE 'BOT_REMOVED' END,
          "ticket_hash" = NULL, "ticket_open_id" = NULL, "ticket_expires_at" = NULL,
          "updated_at" = now()
      WHERE "app_id" = ${appId} AND "chat_id" = ${chatId}
        AND ("enabled" OR "ticket_hash" IS NOT NULL
             OR (("confirmed_at" IS NOT NULL OR "source" = 'OPEN_ACCESS') AND "disabled_reason" IS DISTINCT FROM 'BOT_REMOVED'))`;
    if (changed > 0) this.logger.log(`feishu app ${appId}: the bot was removed from a group; its route is off`);
  }

  /**
   * `GET /integrations/feishu/chats`: the confirmed groups, then those using the app's settings (§14.2), each with the
   * sessions started from it since midnight UTC; and the group a live ticket names, when given one.
   */
  async list(ownerId: string, ticket?: string, userId = ownerId): Promise<FeishuChatRoutes> {
    const rows = await this.prisma.feishuChatRoute.findMany({
      where: LISTED(ownerId),
      orderBy: [{ confirmedAt: { sort: 'desc', nulls: 'last' } }, { firstUsedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    });
    const today = await this.sessionsToday(ownerId);
    const follows = await this.followed({ ownerId, actorId: userId }, rows);
    let pending: FeishuChatRoutes['pending'] = null;
    if (ticket) {
      const row = await this.prisma.feishuChatRoute.findFirst({
        where: { ownerId, ticketHash: hashChatTicket(ticket), ticketExpiresAt: { gt: new Date() } },
        include: { app: { select: { platform: true, appId: true, appSecretEnc: true, ownerOpenId: true } } },
      });
      if (row?.ticketExpiresAt) {
        // Who is in the group, read from Feishu now, for the allowed-senders picker; the owner is always allowed. In a
        // team nobody is, so everyone is offered.
        const credentials = credentialsOf(row.app);
        const members = credentials ? await this.outbound.chatMembers(credentials, row.chatId) : null;
        const followed = row.sessionId === null ? null : (await this.followed({ ownerId, actorId: userId }, [row])).get(row.sessionId);
        pending = {
          chatId: row.chatId,
          chatName: row.chatName,
          expiresAt: row.ticketExpiresAt.toISOString(),
          connected: row.confirmedAt !== null,
          follows: row.sessionId === null ? null : {
            session: followed ?? { id: row.sessionId, title: null }, workspaceId: row.workspaceId ?? '', permissionMode: row.permissionMode ?? '',
          },
          askedBy: row.ticketOpenId ?? '',
          members: members?.filter((m) => userId !== ownerId || m.openId !== row.app.ownerOpenId) ?? null,
        };
      }
    }
    return { routes: rows.map((row) => present(row, today.get(`${row.appId}\n${row.chatId}`) ?? 0, follows)), pending };
  }

  /** The sessions `rows`' groups follow, with their titles: none for one that is gone, or that the reader does not see in a team. */
  private async followed(reader: { ownerId: string; actorId: string }, rows: readonly FeishuChatRouteRow[]): Promise<Map<string, FeishuChatFollows>> {
    const ids = rows.flatMap((row) => row.sessionId ?? []);
    if (ids.length === 0) return new Map();
    const [sessions, hidden] = await Promise.all([
      this.prisma.session.findMany({ where: { id: { in: ids }, ownerId: reader.ownerId, deletedAt: null }, select: { id: true, title: true } }),
      hiddenWork(this.prisma, feishuViewerOf(reader), ids),
    ]);
    return new Map(sessions.filter(({ id }) => !hidden.has(id)).map((session) => [session.id, session]));
  }

  /** Sessions started from each of the account's groups since midnight UTC: their topics whose session exists. */
  private async sessionsToday(ownerId: string): Promise<Map<string, number>> {
    const rows = await this.prisma.$queryRaw<Array<{ appId: string; chatId: string; sessions: number }>>`
      SELECT t."app_id" AS "appId", t."chat_id" AS "chatId", count(*)::int AS "sessions"
      FROM "feishu_thread" t
      JOIN "feishu_chat_route" r ON r."app_id" = t."app_id" AND r."chat_id" = t."chat_id" AND r."owner_id" = t."owner_id"
      WHERE t."owner_id" = ${ownerId}::uuid
        AND t."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        AND EXISTS (SELECT 1 FROM "session" s WHERE s."id" = t."session_id" AND s."owner_id" = t."owner_id")
      GROUP BY t."app_id", t."chat_id"`;
    return new Map(rows.map((row) => [`${row.appId}\n${row.chatId}`, row.sessions]));
  }

  /**
   * `POST /integrations/feishu/chats/confirm` (owner channel): connect the ticket's group with the owner's choices. A group
   * that follows a session takes only who may instruct it, and 400 answers any other group without the rest. 404
   * for a workspace that is not the account's; 409 FEISHU_CHAT_TICKET_INVALID for a ticket that is unknown, used,
   * expired, another account's, or issued to an open_id that is no longer the app's owner — in a team, not the caller's.
   */
  async confirm(ownerId: string, dto: FeishuChatConfirm, userId = ownerId): Promise<FeishuChatRoute> {
    const workspace = dto.workspaceId === undefined ? null : await this.prisma.workspace.findFirst({ where: { id: dto.workspaceId, ownerId, ...VISIBLE_WORKSPACE }, select: { id: true, name: true } });
    if (dto.workspaceId !== undefined && !workspace) throw new NotFoundException(humanErrorBody('No such workspace.', 'server.errWorkspaceNotFound'));
    const app = await this.prisma.feishuApp.findUnique({ where: { ownerId }, select: { appId: true, ownerOpenId: true } });
    const ticketHash = hashChatTicket(dto.ticket);
    const openId = !app || userId === ownerId
      ? app?.ownerOpenId
      : (await feishuOpenIdOf(this.prisma, { appId: app.appId, ownerId }, userId))?.openId;
    const live = app && openId
      ? { ownerId, appId: app.appId, ticketHash, ticketOpenId: openId, ticketExpiresAt: { gt: new Date() } }
      : null;
    const target = live ? await this.prisma.feishuChatRoute.findFirst({ where: live, select: { id: true, sessionId: true, workspace: { select: { id: true, name: true } } } }) : null;
    const { permissionMode, maxConcurrentSessions, sessionsPerDay } = dto;
    const starts = workspace && permissionMode !== undefined && maxConcurrentSessions !== undefined && sessionsPerDay !== undefined
      ? { workspaceId: workspace.id, permissionMode, maxConcurrentSessions, sessionsPerDay }
      : null;
    if (target && target.sessionId === null && !starts) {
      throw new BadRequestException(humanErrorBody(FEISHU_CHAT_PLACE_REQUIRED_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.CHAT_PLACE_REQUIRED));
    }
    const place = target?.sessionId === null ? workspace : target?.workspace;
    // The UPDATE is the claim: of two confirms with one ticket, one matches and the other is answered as a used ticket.
    const confirmed = target && live
      ? await withTransactionRetry(this.prisma, async (tx) => {
        const claimed = await tx.feishuChatRoute.updateMany({
          where: { id: target.id, ...live },
          data: {
            ...(target.sessionId === null ? starts : {}),
            allowedOpenIds: [...new Set(dto.allowedOpenIds)],
            enabled: true,
            disabledReason: null,
            confirmedAt: new Date(),
            // A group that used the app's settings has its own from now on (§14.2).
            source: 'CONNECT',
            ticketHash: null,
            ticketOpenId: null,
            ticketExpiresAt: null,
          },
        });
        if (claimed.count > 0) {
          await recordForTeam(tx, ownerId, userId, 'team.card_allowed', { card: 'FEISHU_CHAT', cardId: target.id, name: place?.name ?? '' });
        }
        return claimed;
      }, loggedRetry(this.logger, 'feishuChatRoute.confirm'))
      : { count: 0 };
    if (!target || confirmed.count === 0) {
      throw new ConflictException(
        withErrorKey(
          { code: FEISHU_CHAT_TICKET_INVALID, message: FEISHU_CHAT_TICKET_INVALID_MESSAGE },
          FEISHU_REFUSAL_ERROR_KEYS[FEISHU_CHAT_TICKET_INVALID],
        ),
      );
    }
    const row = await this.prisma.feishuChatRoute.findUniqueOrThrow({ where: { id: target.id } });
    this.logger.log(`account ${ownerId} connected a Feishu group to ${row.sessionId === null ? `workspace ${row.workspaceId} (${row.permissionMode})` : `session ${row.sessionId}`}`);
    return this.presentOne(row, userId);
  }

  /**
   * `PATCH /integrations/feishu/chats/:id` (owner channel). Switching on a route whose bot left the group is a 409. A group
   * using the app's settings (§14.2) is only switched off or on: anything else is a 400, and connecting it gives it its own.
   */
  async change(ownerId: string, id: string, dto: FeishuChatChange, userId = ownerId): Promise<FeishuChatRoute> {
    const row = await this.prisma.feishuChatRoute.findFirst({ where: { id, ...LISTED(ownerId) } });
    if (!row) throw new NotFoundException(humanErrorBody(FEISHU_CHAT_NOT_FOUND_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.CHAT_NOT_FOUND));
    if (row.source === 'OPEN_ACCESS'
      && (dto.permissionMode !== undefined || dto.allowedOpenIds !== undefined
        || dto.maxConcurrentSessions !== undefined || dto.sessionsPerDay !== undefined)) {
      throw new BadRequestException(
        humanErrorBody(FEISHU_CHAT_USES_APP_SETTINGS_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.CHAT_USES_APP_SETTINGS),
      );
    }
    if (dto.enabled === true && !row.enabled && row.disabledReason === 'BOT_REMOVED') {
      throw new ConflictException(
        withErrorKey(
          { code: FEISHU_CHAT_BOT_REMOVED, message: FEISHU_CHAT_BOT_REMOVED_MESSAGE },
          FEISHU_REFUSAL_ERROR_KEYS[FEISHU_CHAT_BOT_REMOVED],
        ),
      );
    }
    const switching = dto.enabled === undefined || dto.enabled === row.enabled ? {} : dto.enabled
      ? { enabled: true, disabledReason: null }
      : { enabled: false, disabledReason: 'OWNER' };
    const { count } = await this.prisma.feishuChatRoute.updateMany({
      where: { id, ...LISTED(ownerId) },
      data: {
        ...switching,
        ...(dto.permissionMode !== undefined ? { permissionMode: dto.permissionMode } : {}),
        ...(dto.allowedOpenIds !== undefined ? { allowedOpenIds: [...new Set(dto.allowedOpenIds)] } : {}),
        ...(dto.maxConcurrentSessions !== undefined ? { maxConcurrentSessions: dto.maxConcurrentSessions } : {}),
        ...(dto.sessionsPerDay !== undefined ? { sessionsPerDay: dto.sessionsPerDay } : {}),
      },
    });
    if (count === 0) throw new NotFoundException(humanErrorBody(FEISHU_CHAT_NOT_FOUND_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.CHAT_NOT_FOUND));
    this.logger.log(`account ${ownerId} changed Feishu group route ${id}`);
    return this.presentOne(await this.prisma.feishuChatRoute.findUniqueOrThrow({ where: { id } }), userId);
  }

  private async presentOne(row: FeishuChatRouteRow, userId: string): Promise<FeishuChatRoute> {
    return present(row, (await this.sessionsToday(row.ownerId)).get(`${row.appId}\n${row.chatId}`) ?? 0, await this.followed({ ownerId: row.ownerId, actorId: userId }, [row]));
  }

  /** `DELETE /integrations/feishu/chats/:id` (owner channel): the group is no longer connected. */
  async remove(ownerId: string, id: string): Promise<{ removed: true }> {
    const { count } = await this.prisma.feishuChatRoute.deleteMany({ where: { id, ownerId } });
    if (count === 0) throw new NotFoundException(humanErrorBody(FEISHU_CHAT_NOT_FOUND_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.CHAT_NOT_FOUND));
    this.logger.log(`account ${ownerId} removed Feishu group route ${id}`);
    return { removed: true };
  }

  private async replyText(app: FeishuChatApp, messageId: string, words: string): Promise<void> {
    const credentials = credentialsOf(app);
    if (!credentials) return;
    const result = await this.outbound.reply(credentials, messageId, { msgType: 'text', content: { text: words } }, {
      uuid: feishuDedupeUuid('group-reply', app.appId, messageId, words),
    });
    if (!result.ok) this.logger.warn(`feishu app ${app.appId}: a reply was not delivered (code ${result.feishuCode ?? result.status})`);
  }
}
