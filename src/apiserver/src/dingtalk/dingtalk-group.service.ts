import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { DINGTALK_CHAT_TICKET_TTL_MINUTES, DINGTALK_CONNECT_GROUP_PATH, PermissionMode, type DingTalkChatPerson } from '@orbit/shared';
import { everybodyIn, visibleWhere } from '../auth/work-visibility';
import { chatTicketFor, feishuGroupReplies, hashChatTicket } from '../feishu/feishu-chat-route.service';
import { feishuGroupWorkReplies } from '../feishu/feishu-group.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ExternalTurnSender } from '../sessions/session-message';
import { sessionTurnStateSql } from '../sessions/session-turn-state';
import { POWER_COMMAND, SWITCH_SESSION, linkedSession } from '../sessions/switch-command';
import { feishuDerivedUuid as derivedUuid } from '../feishu/feishu-derived-uuid';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { orbitUrl } from '../push/feishu-transport';
import { readableSecret } from './dingtalk-app.service';
import { DingTalkClient, describeFailure, mayHaveArrived } from './dingtalk-client';
import type { DingTalkDirectApp, DingTalkDirectMessage, DingTalkPlan } from './dingtalk-direct.service';
import { GROUP_OPENED_KEY, renderGroupMessage, renderMessage } from './dingtalk-outbox';
import { GROUP_NAME_MAX, TEMPLATE_GROUP_NAME_MAX } from './dingtalk-protocol';

/** `/new`, alone or with what to start the session with. */
export const NEW_SESSION = /^\/new(?:\s+([\s\S]+))?$/i;

/** `/group`, alone or with the group's name. */
export const NEW_GROUP = /^\/group(?:\s+([\s\S]+))?$/i;

const { notConnected, switchedOff, strangerConnect } = feishuGroupReplies('en');
const { notAllowed, empty, busy, dailyLimit, gone } = feishuGroupWorkReplies('en');

/** The lines of a group's `/help` that hold whether or not it follows one session. */
const HELP_EITHER_KIND = [
  "- @bot /switch <link of the work> has this group follow that work. Only the bot's owner can do this.",
  "- @bot connect lets the bot's owner choose who can give work here.",
  "- @bot /off stops the bot in this group, and the work it is doing here. @bot /on switches it back on. Only the bot's owner can do this.",
  '- @bot /help shows this message.',
];

/**
 * What the bot answers in a group. Everyone there reads it, so none of it names Orbit (docs/feishu-bot-design.md §15.1). What
 * both bots say alike is Feishu's; a message of DingTalk's does not name the bot, so it is `@bot` here.
 */
export const DINGTALK_GROUP_REPLIES = {
  /** Before the bot has an owner, and once its owner removed the group. */
  notConnected: notConnected('bot'),
  /** The first mention in a group, when there is no telling where its sessions would run. */
  noWorkspace: "This bot isn't ready to work in groups yet, so nothing was started. Its owner has to choose where new work runs first.",
  switchedOff,
  /** The owner's `/off`, once what the group had running was stopped. */
  off: 'The bot is now off in this group, and the work it was doing here was stopped. To switch it back on, send "@bot /on".',
  offUnfinished: 'The bot is now off in this group, but some of its work here is still running. To stop it, send "@bot /off" again in a moment.',
  on: 'The bot is on in this group, with the same settings as before.',
  onFollowed: 'Nothing was switched on: another group already follows the same work.',
  powerOwner: 'Only the owner of this bot can switch it off or on in this group.',
  strangerConnect,
  notAllowed,
  empty: empty('bot'),
  /** Said by webhook, as plain text: the angle brackets and the line breaks arrive as written. */
  help: [
    'What you can send in this group (text and pictures only for now):',
    '- @bot <message> starts something new.',
    "- Quote one of this bot's replies and mention the bot to continue that work.",
    '- @bot /new <message> starts something new, even under a quote.',
    ...HELP_EITHER_KIND,
  ].join('\n'),
  /** The same, in a group that follows one session. */
  helpFollowing: [
    'What you can send in this group (text and pictures only for now):',
    '- @bot <message> continues the work this group follows.',
    ...HELP_EITHER_KIND,
  ].join('\n'),
  busy,
  dailyLimit,
  gone,
  /** `connect` from an owner DingTalk did not place in the organization they were bound in. */
  outside: "This bot works only in groups inside its owner's organization.",
  connectSent: "I've sent you a link in our direct chat to finish connecting this group.",
  connectFailed: "I couldn't send you the link in our direct chat, so this group isn't connected yet. Send connect again in a few minutes.",
  unsupported: 'This bot reads text and images only for now, so nothing was started.',
  newUsage: 'Write your message after /new, for example: @bot /new Check why the build is slow.',
  unknownQuote:
    "I can't tell which work the quoted message belongs to, so nothing was sent. Quote one of this bot's replies in this group, or mention the bot without a quote to start something new.",
  /** `/new`, and a quote of another session's message, in a group that follows one session. */
  followsOne: 'This group follows one piece of work, so nothing new was started. Mention the bot with your message to continue that work.',
  followsAnother: 'The quoted message belongs to other work than this group follows, so nothing was sent.',
  switchOwner: 'Only the owner of this bot can switch what this group follows.',
  switchUsage: 'Write the link of the work after /switch. You can copy it from the page of the work.',
  switchUnknown: "I can't find the work this link is for, so nothing was switched.",
  switchFollowed: 'Another group follows that work, so nothing was switched.',
  /** Under the session's title, once the owner switched the group to it. */
  switched: 'This group now follows this work, and only the owner of this bot can give it instructions. To let others, or to start new work here again, the owner sends "@bot connect".',
  /** Under the session's title, once the group follows it. */
  following: 'This group now follows this work. Mention the bot to continue it.',
} as const;

/** Where DingTalk has it (`dingstart/add-robot-to-group`). */
const ADD_BY_HAND = 'Add this bot yourself: in the group, open Group Settings → Group Management → Robots → Add Robot and choose it from your organization’s robots';

/** What `/group` is answered in the owner's direct chat. */
export const DINGTALK_MAKE_GROUP_REPLIES = {
  which: "I can't tell which session the group is for, so no group was made. Quote one of this bot's replies and send /group again.",
  gone: 'No group was made: this session is no longer in Orbit.',
  has: (name: string) => `This session already has the group “${name}”. To make another, first remove that one in Orbit (Settings → Integrations → DingTalk).`,
  waiting: (name: string) =>
    `This session already has the group “${name}”, but I'm not in it yet. ${ADD_BY_HAND}, then mention it there. To make another group instead, first remove that one in Orbit (Settings → Integrations → DingTalk).`,
  made: (name: string) =>
    `I made the group “${name}” for this session. Mention the bot there to continue. Only you can give it work; to let others, send "@bot connect" in the group.`,
  madeWithoutBot: (name: string) =>
    `I made the group “${name}” for this session, but DingTalk does not let me join it on my own. ${ADD_BY_HAND}, then mention it there to continue. Until then I answer here.`,
  notMade: (why: string) => `No group was made. ${why}.`,
  /** After it, when DingTalk refused: what is most often missing. */
  permission: 'Check that the app has the permission qyapi_chat_manage and that a version with it is published.',
  /** Kept on the message before DingTalk is asked, and all that is said when what became of it is not known. */
  unsure: 'The group may or may not have been made, so I did not try again. If you see it in DingTalk, add this bot to it and send "@bot connect" there; if not, send /group again.',
} as const;

/** What the owner reads in their direct chat when a group began to use the bot without being asked about. */
export const DINGTALK_GROUP_OPENED = {
  title: 'A group can use your bot now',
  text: (group: string | null, workspace: string) =>
    `The bot was mentioned in ${group ? `the group “${group}”` : 'a group'}. Everyone there from your organization can start sessions in the workspace “${workspace}”, in Plan mode: agents read and plan, and change nothing. To change this, send "@bot connect" in the group. To stop it, switch the group off in Orbit (Settings → Integrations → DingTalk).`,
} as const;

/** How long a slot is held for a session that never came: the process died while it was being started. */
const RESERVATION_HOLD = '10 minutes';

/** `allowed_senders` as it is stored. */
export function allowedSendersOf(stored: Prisma.JsonValue | null): DingTalkChatPerson[] | null {
  return Array.isArray(stored) ? (stored as unknown as DingTalkChatPerson[]) : null;
}

/** DingTalk places the sender in the organization the owner was bound in. It gives people outside it no staff id (§1, F11). */
const inside = (app: DingTalkDirectApp, message: DingTalkDirectMessage): boolean =>
  message.staffId !== null && message.corpId !== null && message.corpId === app.ownerCorpId;
const isOwner = (app: DingTalkDirectApp, message: DingTalkDirectMessage): boolean =>
  inside(app, message) && message.staffId === app.ownerStaffId;

/** A name as it can stand in the owner's Markdown: whoever gave the group its name chose these words. */
const plainName = (name: string | null): string => name?.replace(/[\\[\]()<>*_`#~|!\s]+/g, ' ').trim() ?? '';

/** Where the bot's new sessions start: the workspace chosen in Settings, or the account's only one; or how many there are to choose from. */
export async function newSessionWorkspace(
  db: Prisma.TransactionClient, app: DingTalkDirectApp,
): Promise<{ id: string; name: string } | { none: 'NO_WORKSPACE' | 'NOT_CHOSEN' }> {
  const select = { id: true, name: true } as const;
  const chosen = app.defaultWorkspaceId === null
    ? null
    : await db.workspace.findFirst({ where: { id: app.defaultWorkspaceId, ownerId: app.ownerId, ...VISIBLE_WORKSPACE }, select });
  if (chosen) return chosen;
  const all = await db.workspace.findMany({ where: { ownerId: app.ownerId, enabled: true, ...VISIBLE_WORKSPACE }, take: 2, select });
  return all.length === 1 ? all[0] : { none: all.length === 0 ? 'NO_WORKSPACE' : 'NOT_CHOSEN' };
}

/**
 * What a message in a group comes to (docs/design/dingtalk-bot.md §5). DingTalk delivers only those that mention the bot.
 * DingTalkDirectService carries it out, as it does a direct message, and what is decided here is decided once per message.
 *
 *   - The first mention in a group, by anyone of the owner's organization, opens it (`openNew`): no one has to connect it.
 *   - `connect` from the owner makes a one-time link for the group and sends it to the owner alone.
 *   - In a connected group, a mention from the owner or someone the owner allowed starts a session in the group's workspace and
 *     permission mode, within its limits; one that quotes a message of the bot's continues that message's session. Only
 *     the quoted message's id is used, never its text.
 *   - In a group that follows one session, a mention from any of them continues that session, whatever it quotes but another
 *     session's message, and starts nothing.
 *   - `/switch` with a session's link, from the owner alone, has a connected group of either kind follow that session.
 *   - `/off` from the owner alone switches the group off and stops what it has running; `/on` switches it back on as it was.
 *   - `/help` is answered with what can be sent in the group, and starts nothing.
 *   - Everything else is answered with one line and starts nothing.
 */
@Injectable()
export class DingTalkGroupService {
  private readonly logger = new Logger(DingTalkGroupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: DingTalkClient,
  ) {}

  /** The decision, in the transaction that writes it on the message's row. `sessionId` is the one the message would start. */
  async plan(tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, sessionId: string): Promise<DingTalkPlan> {
    const { conversationId, text } = message;
    const answer = (words: string): DingTalkPlan => ({ decision: 'ANSWER', sessionId: null, answer: words });
    if (conversationId === null) return { decision: 'NONE', sessionId: null, answer: null };
    if (text?.toLowerCase() === 'connect' && !message.quote) {
      if (message.staffId === null || message.staffId !== app.ownerStaffId) return answer(DINGTALK_GROUP_REPLIES.strangerConnect);
      if (!inside(app, message)) return answer(DINGTALK_GROUP_REPLIES.outside);
      await this.issueTicket(tx, app, message, conversationId, message.staffId);
      return { decision: 'CONNECT', sessionId: null, answer: null };
    }

    // Locked, so that two requests are held to the group's limits one after the other.
    await tx.$queryRaw`SELECT 1 FROM "dingtalk_chat_route" WHERE "app_id" = ${app.id}::uuid AND "conversation_id" = ${conversationId} FOR UPDATE`;
    const read = () => tx.dingTalkChatRoute.findUnique({ where: { appId_conversationId: { appId: app.id, conversationId } } });
    let route = await read();
    const power = text === null ? null : POWER_COMMAND.exec(text);
    // Before all that a group which is off is refused, or the owner could not switch it back on.
    if (power) return answer(await this.planPower(tx, app, message, conversationId, route, power[1].toLowerCase() === 'on'));
    // One its owner removed stays closed, though the bot may still be there: only the owner connects it again.
    if (!route?.confirmedAt && route?.disabledReason !== 'OWNER' && app.ownerStaffId !== null) {
      if (!inside(app, message)) return answer(DINGTALK_GROUP_REPLIES.notAllowed);
      if (!(await this.openNew(tx, app, message, conversationId))) return answer(DINGTALK_GROUP_REPLIES.noWorkspace);
      route = await read();
    }
    if (!route?.confirmedAt) return answer(DINGTALK_GROUP_REPLIES.notConnected);
    // The bot was still to be added, or DingTalk said it was gone: this message shows that it is there.
    const pending = route.disabledReason === 'BOT_PENDING' || route.disabledReason === 'BOT_REMOVED';
    if (!route.enabled && !pending) return answer(DINGTALK_GROUP_REPLIES.switchedOff);
    const allowed = allowedSendersOf(route.allowedSenders);
    if (!isOwner(app, message) && !(inside(app, message) && (allowed === null || allowed.some((person) => person.staffId === message.staffId)))) {
      return answer(DINGTALK_GROUP_REPLIES.notAllowed);
    }
    if (pending) await this.open(tx, app, conversationId, route.sessionId);
    if (text === null) return answer(DINGTALK_GROUP_REPLIES.unsupported);
    const pictured = message.images.length > 0;
    if (text === '' && !pictured) return answer(DINGTALK_GROUP_REPLIES.empty);

    // The whole message only. Under a quote or with a picture the bare word may be meant for the session; with its slash it is not.
    const word = text.toLowerCase();
    if (word === '/help' || (word === 'help' && !message.quote && !pictured)) {
      return answer(route.sessionId === null ? DINGTALK_GROUP_REPLIES.help : DINGTALK_GROUP_REPLIES.helpFollowing);
    }

    const target = SWITCH_SESSION.exec(text);
    if (target) return this.planSwitch(tx, app, message, route, target[1] ?? '');

    const fresh = NEW_SESSION.exec(text);
    if (route.sessionId !== null) {
      if (fresh) return answer(DINGTALK_GROUP_REPLIES.followsOne);
      const quoted = await this.quotedSession(tx, app, message, conversationId);
      return quoted !== null && quoted !== route.sessionId
        ? answer(DINGTALK_GROUP_REPLIES.followsAnother)
        : { decision: 'CURRENT', sessionId: route.sessionId, answer: null };
    }
    if (fresh && !fresh[1]?.trim() && !pictured) return answer(DINGTALK_GROUP_REPLIES.newUsage);
    if (message.quote && !fresh) {
      const quoted = await this.quotedSession(tx, app, message, conversationId);
      return quoted ? { decision: 'QUOTED', sessionId: quoted, answer: null } : answer(DINGTALK_GROUP_REPLIES.unknownQuote);
    }

    const held = await this.slotsHeld(tx, app, conversationId);
    if (held.running >= route.maxConcurrentSessions) return answer(DINGTALK_GROUP_REPLIES.busy(route.maxConcurrentSessions));
    if (held.today >= route.sessionsPerDay) return answer(DINGTALK_GROUP_REPLIES.dailyLimit(route.sessionsPerDay));
    // The slot. It is given back when the session is refused (DingTalkDirectService.start).
    await tx.dingTalkThread.createMany({ data: [{ appId: app.id, conversationId, sessionId, staffId: message.staffId!, isGroup: true }], skipDuplicates: true });
    return { decision: 'START', sessionId, answer: null };
  }

  /**
   * The owner's `/off` and `/on`, for this group alone. Off is as Settings switches it off, and DingTalkDirectService.stopGroup
   * then stops what it has running; on changes nothing else of it, and does not bring back a group its owner removed.
   */
  private async planPower(
    tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, conversationId: string,
    route: { id: string; confirmedAt: Date | null; disabledReason: string | null; enabled: boolean; sessionId: string | null } | null, on: boolean,
  ): Promise<string> {
    if (!isOwner(app, message)) return DINGTALK_GROUP_REPLIES.powerOwner;
    if (!route?.confirmedAt) {
      if (route?.disabledReason === 'OWNER') return DINGTALK_GROUP_REPLIES.notConnected;
      if (!(await this.openNew(tx, app, message, conversationId, on))) return DINGTALK_GROUP_REPLIES.noWorkspace;
      return on ? DINGTALK_GROUP_REPLIES.on : DINGTALK_GROUP_REPLIES.off;
    }
    // This message shows that the bot is there, if that was not known.
    if (!route.enabled && route.disabledReason !== 'OWNER') await this.open(tx, app, conversationId, route.sessionId);
    if (!on) {
      await tx.dingTalkChatRoute.update({ where: { id: route.id }, data: { enabled: false, disabledReason: 'OWNER' } });
      return DINGTALK_GROUP_REPLIES.off;
    }
    if (route.enabled) return DINGTALK_GROUP_REPLIES.on;
    // Another group may have been switched to its session while it was off.
    if (route.sessionId !== null && (await tx.dingTalkChatRoute.count({ where: { appId: app.id, sessionId: route.sessionId, enabled: true, id: { not: route.id } } })) > 0) {
      return DINGTALK_GROUP_REPLIES.onFollowed;
    }
    await tx.dingTalkChatRoute.update({ where: { id: route.id }, data: { enabled: true, disabledReason: null } });
    return DINGTALK_GROUP_REPLIES.on;
  }

  /**
   * The sessions a group that is off may have running: those it started, whose thread is older than they are, and the one it follows.
   * Not one it followed before, which is its owner's other work. Null when the group is on again.
   */
  async sessionsToStop(app: DingTalkDirectApp, conversationId: string): Promise<string[] | null> {
    const route = await this.prisma.dingTalkChatRoute.findUnique({ where: { appId_conversationId: { appId: app.id, conversationId } }, select: { enabled: true, sessionId: true } });
    if (route?.enabled) return null;
    const started = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s."id" FROM "dingtalk_thread" AS t JOIN "session" AS s ON s."id" = t."session_id" AND s."owner_id" = ${app.ownerId}::uuid
      WHERE t."app_id" = ${app.id}::uuid AND t."conversation_id" = ${conversationId} AND t."is_group" AND t."created_at" <= s."created_at" AT TIME ZONE 'UTC'`;
    return [...new Set([...started.map(({ id }) => id), ...(route?.sessionId ? [route.sessionId] : [])])];
  }

  /**
   * Open a group the bot was added to, which nobody was asked about: everyone there from the owner's organization may start sessions,
   * in the bot's workspace for new ones and in Plan mode, within the default limits. The owner is told in their direct chat. False when
   * there is no telling which workspace. The UPDATE decides between two first messages: the second waits for it, and matches nothing.
   * With `on` false it is set up the same and left switched off: the owner's `/off` came first, and there is nothing to tell them.
   */
  private async openNew(tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, conversationId: string, on = true): Promise<boolean> {
    const workspace = await newSessionWorkspace(tx, app);
    if ('none' in workspace) return false;
    await tx.dingTalkChatRoute.createMany({ data: [{ appId: app.id, conversationId, chatName: message.chatName }], skipDuplicates: true });
    const { count } = await tx.dingTalkChatRoute.updateMany({
      where: { appId: app.id, conversationId, confirmedAt: null, disabledReason: null },
      data: { workspaceId: workspace.id, permissionMode: PermissionMode.PLAN, confirmedAt: new Date(), enabled: on, disabledReason: on ? null : 'OWNER' },
    });
    if (count === 0 || !on) return true;
    await tx.dingTalkOutbox.createMany({
      data: [{
        appId: app.id, conversationId: app.ownerConversationId, staffId: app.ownerStaffId!, alertKey: `${GROUP_OPENED_KEY}${conversationId}`,
        title: DINGTALK_GROUP_OPENED.title, url: `${orbitUrl()}settings/integrations/dingtalk`,
        text: DINGTALK_GROUP_OPENED.text(plainName(message.chatName), plainName(workspace.name)),
      }],
      skipDuplicates: true,
    });
    this.logger.log(`dingtalk app ${app.clientId}: a group was opened by its first message`);
    return true;
  }

  /**
   * `/switch` in a connected group: it follows the linked session from now on (§5.2), which gets no turn. Whom the owner allowed was
   * for the work before, so nobody but the owner instructs this one until they allow others again.
   */
  private async planSwitch(
    tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, route: { id: string; sessionId: string | null }, words: string,
  ): Promise<DingTalkPlan> {
    const answer = (said: string): DingTalkPlan => ({ decision: 'ANSWER', sessionId: null, answer: said });
    if (!isOwner(app, message)) return answer(DINGTALK_GROUP_REPLIES.switchOwner);
    const sessionId = linkedSession(words);
    if (sessionId === null) return answer(DINGTALK_GROUP_REPLIES.switchUsage);
    const session = await this.switchable(tx, app, message, sessionId);
    if (!session) return answer(DINGTALK_GROUP_REPLIES.switchUnknown);
    if (sessionId === route.sessionId) return answer(DINGTALK_GROUP_REPLIES.following);
    const elsewhere = await tx.dingTalkChatRoute.count({ where: { appId: app.id, sessionId, enabled: true } });
    if (elsewhere > 0) return answer(DINGTALK_GROUP_REPLIES.switchFollowed);
    const { conversationId, staffId } = message;
    await tx.dingTalkChatRoute.update({
      where: { id: route.id },
      data: { sessionId, workspaceId: session.workspaceId!, permissionMode: session.permissionMode ?? PermissionMode.DEFAULT, allowedSenders: [] },
    });
    await tx.dingTalkThread.createMany({ data: [{ appId: app.id, conversationId: conversationId!, sessionId, staffId: staffId!, isGroup: true }], skipDuplicates: true });
    // Through the outbox, under the session's title.
    const id = derivedUuid('dingtalk-switched', app.id, message.msgId);
    await tx.dingTalkOutbox.createMany({
      data: [{ id, appId: app.id, sessionId, turnId: id, conversationId: conversationId!, staffId: staffId!, text: DINGTALK_GROUP_REPLIES.switched }], skipDuplicates: true,
    });
    return { decision: 'NONE', sessionId: null, answer: null };
  }

  /**
   * The session of a link, when the bot's owner may have it in a chat; null otherwise. The bot knows its owner as someone in DingTalk and
   * not as a member of a team, so in a team that is what the whole team sees, and what this chat or their direct one has already.
   */
  async switchable(
    tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, sessionId: string,
  ): Promise<{ workspaceId: string | null; permissionMode: string | null } | null> {
    const chats = [message.conversationId, app.ownerConversationId].filter((id) => id !== null);
    const known = await tx.dingTalkThread.count({ where: { appId: app.id, sessionId, conversationId: { in: chats } } });
    return tx.session.findFirst({
      where: {
        id: sessionId, ownerId: app.ownerId, deletedAt: null, workspace: { is: VISIBLE_WORKSPACE },
        ...(known > 0 ? {} : { AND: [visibleWhere(await everybodyIn(tx, app.ownerId), 'session')] }),
      },
      select: { workspaceId: true, permissionMode: true },
    });
  }

  /** The session whose message in this group the message quotes; null when it quotes none that Orbit knows. */
  private async quotedSession(
    tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, conversationId: string,
  ): Promise<string | null> {
    if (!message.quote?.key) return null;
    const quoted = await tx.dingTalkMessage.findFirst({
      where: { appId: app.id, conversationId, messageKey: message.quote.key }, select: { sessionId: true },
    });
    return quoted?.sessionId ?? null;
  }

  /**
   * The group's sessions that are queued or working now, and those started since midnight UTC. One still being started counts as
   * both; one that waits for its next message, ended or is in Trash runs nothing.
   */
  private async slotsHeld(tx: Prisma.TransactionClient, app: DingTalkDirectApp, conversationId: string): Promise<{ running: number; today: number }> {
    const [held] = await tx.$queryRaw<Array<{ running: number; today: number }>>`
      SELECT
        count(*) FILTER (WHERE (s."id" IS NULL AND t."created_at" > now() - ${RESERVATION_HOLD}::interval)
                            OR (${sessionTurnStateSql('s')} IN ('QUEUED', 'IN_FLIGHT') AND s."deleted_at" IS NULL))::int AS "running",
        count(*) FILTER (WHERE t."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                           AND (s."id" IS NOT NULL OR t."created_at" > now() - ${RESERVATION_HOLD}::interval))::int AS "today"
      FROM "dingtalk_thread" AS t LEFT JOIN "session" AS s ON s."id" = t."session_id" AND s."owner_id" = ${app.ownerId}::uuid
      WHERE t."app_id" = ${app.id}::uuid AND t."conversation_id" = ${conversationId} AND t."is_group"`;
    return held!;
  }

  /** Where the group's sessions run, and in which permission mode; its refusal when the group was switched off meanwhile. */
  async placeOf(app: DingTalkDirectApp, message: DingTalkDirectMessage): Promise<{ id: string; permissionMode: string } | { refusal: string }> {
    const route = await this.prisma.dingTalkChatRoute.findFirst({
      where: { appId: app.id, conversationId: message.conversationId!, enabled: true }, select: { workspaceId: true, permissionMode: true },
    });
    return route?.workspaceId && route.permissionMode
      ? { id: route.workspaceId, permissionMode: route.permissionMode }
      : { refusal: DINGTALK_GROUP_REPLIES.gone };
  }

  /** Who the turn is from when it is not the account's owner. */
  senderOf(app: DingTalkDirectApp, message: DingTalkDirectMessage): { externalSender?: ExternalTurnSender } {
    return isOwner(app, message) ? {} : { externalSender: { source: 'DINGTALK', id: message.staffId!, name: message.nick } };
  }

  /** The group's row, made or found, holding this message's ticket in place of any earlier one. */
  private async issueTicket(
    tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, conversationId: string, staffId: string,
  ): Promise<void> {
    const ticket = {
      ticketHash: hashChatTicket(chatTicketFor(app.id, message.msgId)),
      ticketStaffId: staffId,
      ticketExpiresAt: new Date(Date.now() + DINGTALK_CHAT_TICKET_TTL_MINUTES * 60_000),
    };
    await tx.dingTalkChatRoute.upsert({
      where: { appId_conversationId: { appId: app.id, conversationId } },
      create: { appId: app.id, conversationId, chatName: message.chatName, ...ticket },
      update: { ...ticket, ...(message.chatName === null ? {} : { chatName: message.chatName }) },
    });
  }

  /** What `/group` in the owner's direct chat comes to, for the session it names. */
  async planNew(tx: Prisma.TransactionClient, app: DingTalkDirectApp, sessionId: string | null): Promise<DingTalkPlan> {
    const answer = (words: string): DingTalkPlan => ({ decision: 'ANSWER', sessionId: null, answer: words });
    if (sessionId === null) return answer(DINGTALK_MAKE_GROUP_REPLIES.which);
    const route = await tx.dingTalkChatRoute.findFirst({
      where: { appId: app.id, sessionId, OR: [{ enabled: true }, { disabledReason: 'BOT_PENDING' }] }, select: { chatName: true, enabled: true },
    });
    if (!route) return { decision: 'GROUP', sessionId, answer: null };
    return answer(DINGTALK_MAKE_GROUP_REPLIES[route.enabled ? 'has' : 'waiting'](route.chatName ?? 'unnamed'));
  }

  /**
   * Make the group and answer what became of it. DingTalk makes a second one when asked twice, so the message is first given
   * the answer that nobody knows: handled again after this process died, it says that and asks for nothing. The group is off
   * until the bot is known to be in it, which a line it takes shows, or else the first message from there (`plan`).
   * `message` is the owner's `/group`, or the one whose turn's agent asks for the group (runner-api/session-chat-group.service.ts).
   */
  async make(
    app: DingTalkDirectApp, message: Pick<DingTalkDirectMessage, 'id' | 'msgId' | 'staffId'>, sessionId: string, asked: string | undefined,
  ): Promise<string | null> {
    const { made, gone, madeWithoutBot, notMade, permission, unsure } = DINGTALK_MAKE_GROUP_REPLIES;
    const [session, row] = await Promise.all([
      this.prisma.session.findFirst({
        where: { id: sessionId, ownerId: app.ownerId, deletedAt: null, workspace: { is: VISIBLE_WORKSPACE } }, select: { title: true, workspaceId: true, permissionMode: true },
      }),
      this.prisma.dingTalkApp.findUnique({ where: { id: app.id }, select: { clientSecretEnc: true, groupTemplateId: true } }),
    ]);
    if (!session) return gone;
    const clientSecret = row && readableSecret(row.clientSecretEnc);
    if (!row || !clientSecret) return notMade('The saved Client Secret can no longer be decrypted');
    const words = (asked ?? session.title).replace(/\s+/g, ' ').trim() || 'Follow-up';
    const name = [...words].slice(0, row.groupTemplateId === null ? GROUP_NAME_MAX : TEMPLATE_GROUP_NAME_MAX).join('').trim();

    const claimed = await this.prisma.$executeRaw`
      UPDATE "dingtalk_inbound_event" SET "answer" = ${unsure} WHERE "id" = ${message.id}::uuid AND "answer" IS NULL`;
    if (claimed === 0) return null;
    const settled = async (answer: string): Promise<string> => {
      await this.prisma.$executeRaw`UPDATE "dingtalk_inbound_event" SET "answer" = ${answer} WHERE "id" = ${message.id}::uuid`;
      return answer;
    };
    const group = await this.client.createGroup(
      { clientId: app.clientId, clientSecret }, { name, staffId: message.staffId!, templateId: row.groupTemplateId, uuid: derivedUuid('dingtalk-group', app.id, message.msgId) },
    );
    if (!group.ok) {
      this.logger.warn(`dingtalk app ${app.clientId}: a group was not made (${describeFailure(group)})`);
      if (mayHaveArrived(group)) return unsure;
      return settled(group.kind === 'refused' ? `${notMade(describeFailure(group))} ${permission}` : notMade(describeFailure(group)));
    }
    const { conversationId } = group;
    await this.prisma.dingTalkChatRoute.create({
      data: {
        appId: app.id, conversationId, chatName: name, sessionId, workspaceId: session.workspaceId!, permissionMode: session.permissionMode ?? PermissionMode.DEFAULT,
        allowedSenders: [], confirmedAt: new Date(), enabled: false, disabledReason: 'BOT_PENDING',
      },
    });
    // A template's bots are in it already. Else the owner adds this one: DingTalk has no call for it that this app may use (§5.3).
    const joined = await this.announce(app.id, conversationId, session.title);
    if (joined) await this.open(this.prisma, app, conversationId, sessionId);
    this.logger.log(`dingtalk app ${app.clientId}: made a group for session ${sessionId}${joined ? '' : '; the bot is still to be added to it'}`);
    return settled(joined ? made(name) : madeWithoutBot(name));
  }

  /** The bot is in the group, which it made or was added back to: the group is on as it was set up, and a session it follows is its own. */
  private async open(tx: Prisma.TransactionClient, app: DingTalkDirectApp, conversationId: string, sessionId: string | null): Promise<void> {
    await tx.dingTalkChatRoute.updateMany({
      where: { appId: app.id, conversationId, disabledReason: { in: ['BOT_PENDING', 'BOT_REMOVED'] } }, data: { enabled: true, disabledReason: null },
    });
    if (sessionId === null) return;
    await tx.dingTalkThread.createMany({ data: [{ appId: app.id, conversationId, sessionId, staffId: app.ownerStaffId!, isGroup: true }], skipDuplicates: true });
  }

  /** Tell a group which session it follows from now on, and answer whether it took it. One that does not arrive is logged and not sent again. */
  async announce(appId: string, conversationId: string, title: string): Promise<boolean> {
    const app = await this.prisma.dingTalkApp.findUnique({ where: { id: appId }, select: { clientId: true, clientSecretEnc: true, robotCode: true } });
    const clientSecret = app && readableSecret(app.clientSecretEnc);
    if (!app || !clientSecret) return false;
    const result = await this.client.sendToGroup(
      { clientId: app.clientId, clientSecret, robotCode: app.robotCode }, conversationId, renderGroupMessage(title, DINGTALK_GROUP_REPLIES.following),
    );
    if (!result.ok) this.logger.warn(`dingtalk app ${app.clientId}: a group was not told which session it follows (${describeFailure(result)})`);
    return result.ok;
  }

  /**
   * Send the owner the link the message's ticket opens, in their direct chat with the bot, and answer what the group is told.
   * Not through the outbox: the ticket is in the link, and only its hash is stored. Sent again, it is the same link.
   */
  async sendLink(app: DingTalkDirectApp, message: DingTalkDirectMessage): Promise<string> {
    const row = await this.prisma.dingTalkApp.findUnique({ where: { id: app.id }, select: { clientSecretEnc: true, robotCode: true } });
    const clientSecret = row && readableSecret(row.clientSecretEnc);
    if (!row || !clientSecret) return DINGTALK_GROUP_REPLIES.connectFailed;
    const origin = (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
    const name = plainName(message.chatName);
    const result = await this.client.sendToUser(
      { clientId: app.clientId, clientSecret, robotCode: row.robotCode },
      message.staffId!,
      renderMessage(
        'Connect a group',
        `Choose what ${name ? `the group “${name}”` : 'the group'} may start, and who may start it. This link works once, for ${DINGTALK_CHAT_TICKET_TTL_MINUTES} minutes.`,
        `${origin}${DINGTALK_CONNECT_GROUP_PATH}?ticket=${encodeURIComponent(chatTicketFor(app.id, message.msgId))}`,
      ),
    );
    if (result.ok || mayHaveArrived(result)) {
      this.logger.log(`dingtalk app ${app.clientId}: the owner asked to connect a group; the link was sent to them`);
      return DINGTALK_GROUP_REPLIES.connectSent;
    }
    this.logger.warn(`dingtalk app ${app.clientId}: the link to connect a group was not delivered (${describeFailure(result)})`);
    return DINGTALK_GROUP_REPLIES.connectFailed;
  }
}
