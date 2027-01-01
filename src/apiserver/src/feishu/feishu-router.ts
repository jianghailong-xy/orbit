import { Injectable, Logger } from '@nestjs/common';
import type { UiLanguage } from '@orbit/shared';
import type { AuthCredential } from '../common/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { POWER_COMMAND } from '../sessions/switch-command';
import { FeishuChatRouteService } from './feishu-chat-route.service';
import { directMessageOf, FeishuDirectService } from './feishu-direct.service';
import { FeishuGroupService } from './feishu-group.service';
import { resolveFeishuLocale } from './feishu-locale';
import { feishuOpenReplies } from './feishu-open-limits';
import { messageContentOf } from './feishu-message-content';
import { FeishuOutbound } from './feishu-outbound';
import { feishuMemberOf } from './feishu-member';
import { credentialsOf, FEISHU_OWNER_REPLIES, feishuOwnerReplies, FeishuOwnerService, type FeishuTextMessage } from './feishu-owner.service';

/**
 * Who a Feishu event acts as (docs/feishu-bot-design.md §7.2): in the account its app belongs to. Its `ownerId` and
 * `actorId` are AuthUser's (docs/team-design.md §3.1): both are a personal account's, and in a team the actor is the
 * member the event's `openId` maps to (§8.2).
 */
export interface FeishuActor {
  ownerId: string;
  actorId: string;
  credential: Extract<AuthCredential, { kind: 'FEISHU' }>;
}

/** The branches an event is routed to. */
export type FeishuRoute =
  /** A message in a direct chat with the bot (§7.3). */
  | 'DIRECT_MESSAGE'
  /** A message in a group that @-mentions the bot: the only group messages the app's permissions deliver (§4.2, §8.2). */
  | 'GROUP_MENTION'
  /** A click on a card the bot sent (§7.4). */
  | 'CARD_ACTION'
  /** The bot was removed from a group (§8.1). */
  | 'BOT_REMOVED_FROM_CHAT'
  /** Anything else the app is subscribed to: acknowledged and recorded, never acted on. */
  | 'IGNORED';

/**
 * What answers the owner's clicks on cards (feishu/feishu-card-actions.ts). It registers itself when its module starts,
 * since it lives beside the services it calls rather than in this module (feishu-actions.module.ts says why); while
 * none is registered, a click that passes the owner check is recorded and answered with nothing.
 */
export interface FeishuCardActionHandler {
  answer(event: InboundEvent, actor: FeishuActor, locale?: UiLanguage): Promise<unknown>;
  deliverLate(event: InboundEvent, answer: unknown, clickedAt: number): Promise<void>;
}

/** An inbox row as the router reads it. */
export interface InboundEvent {
  appId: string;
  eventId: string;
  eventType: string;
  payload: unknown;
}

/** What routing one event decided: the branch, and who it acts as; null when its app is gone. */
export interface RouteDecision {
  route: FeishuRoute;
  /** Null for an event of a team's app that maps to no member: it acts as nobody. */
  actor: FeishuActor | null;
  /** The synchronous answer to a card callback (a toast or a card), returned within Feishu's 3 seconds. */
  answer?: unknown;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** The branch, the actor's open_id and the message an event names, from Feishu's envelope. Pure; exported for its spec. */
export function classify(eventType: string, payload: unknown): { route: FeishuRoute; openId: string; messageId?: string } {
  const event = obj(obj(payload).event);
  switch (eventType) {
    case 'im.message.receive_v1': {
      const message = obj(event.message);
      const openId = str(obj(obj(event.sender).sender_id).open_id) ?? '';
      const messageId = str(message.message_id);
      const chatType = str(message.chat_type);
      if (chatType === 'p2p') return { route: 'DIRECT_MESSAGE', openId, messageId };
      if (chatType === 'group') return { route: 'GROUP_MENTION', openId, messageId };
      return { route: 'IGNORED', openId, messageId };
    }
    case 'card.action.trigger':
      return {
        route: 'CARD_ACTION',
        openId: str(obj(event.operator).open_id) ?? '',
        messageId: str(obj(event.context).open_message_id),
      };
    case 'im.chat.member.bot.deleted_v1':
      return { route: 'BOT_REMOVED_FROM_CHAT', openId: str(obj(event.operator_id).open_id) ?? '' };
    default:
      return { route: 'IGNORED', openId: '' };
  }
}

/** The chat a message event was sent in, or the bot was removed from: `event.message.chat_id` or `event.chat_id`. */
export function chatIdOf(payload: unknown): string | undefined {
  const event = obj(obj(payload).event);
  return str(obj(event.message).chat_id) ?? str(event.chat_id);
}

/** When Feishu made the event, in milliseconds; 0 when it does not say. */
const sentAtOf = (payload: unknown): number => Number(str(obj(obj(payload).header).create_time)) || 0;

/**
 * The text of a message event, with where it was sent and by whom; null for anything that is not a text message. In a
 * group, the @mention placeholders (`@_user_1`) are dropped. Pure; exported for its spec.
 */
export function textMessageOf(payload: unknown): FeishuTextMessage | null {
  const event = obj(obj(payload).event);
  const message = obj(event.message);
  const chatType = str(message.chat_type);
  const openId = str(obj(obj(event.sender).sender_id).open_id);
  const messageId = str(message.message_id);
  if ((chatType !== 'p2p' && chatType !== 'group') || !openId || !messageId || str(message.message_type) !== 'text') return null;
  let text: unknown;
  try {
    text = obj(JSON.parse(str(message.content) ?? '')).text;
  } catch {
    return null;
  }
  if (typeof text !== 'string') return null;
  return { chatType, openId, messageId, text: chatType === 'group' ? text.replace(/@_user_\d+/g, ' ').trim() : text.trim() };
}

/**
 * FeishuRouter (docs/feishu-bot-design.md §3, §7): sends each inbound event to its branch, acting as the account the app
 * belongs to — read from feishu_app as the event is routed, so an event of an app that is gone acts nowhere. A text
 * message that is an owner code, or the owner's `disconnect`, goes to FeishuOwnerService (§5).
 *
 * Under AVAILABILITY_SCOPE (§14.3), a direct message or group mention from anyone but the owner is first checked with
 * Feishu (FeishuOutbound.availability): outside the app's availability scope, or when Feishu cannot say, it is answered
 * `FEISHU_OPEN_REPLIES.notAvailable` and writes nothing; inside it, it goes on as below.
 *
 * Under AVAILABILITY_SCOPE, a direct message from someone in the scope, once the bot has an owner, goes to
 * FeishuDirectService.handleOpenMessage (§14.2, task O3): a session in the open settings' workspace and mode, owned by
 * the account, within the limits of §14.4.
 *
 * In a team's app the event's open_id is mapped to a member first of all (docs/team-design.md §8.2; feishu-member.ts).
 * One that maps to nobody — never connected, removed from the team, a VIEWER — is refused with one sentence or a toast
 * and writes nothing, except that a member's own code is taken from it (§5.1): that is how it comes to map. A mapped one
 * is served as the owner of a personal app is, acting as that member. AVAILABILITY_SCOPE is not offered in a team: whom
 * the bot serves is who is in the team.
 *
 * Otherwise only the owner is served (§7.3, §7.4). Any other direct message is answered with one English sentence — that the bot
 * takes direct messages only from its owner, or, while nobody is the owner, how to become it — and writes nothing. A
 * card click is checked first of all: a clicker whose open_id is not the app's ownerOpenId (a forwarded card) is
 * answered with a toast and writes nothing. Every later card action goes through that same check. The owner's own
 * direct messages, and their clicks on its cards, go to FeishuDirectService (§7.3); a click it does not take (anything
 * but its default-workspace card) goes to the registered FeishuCardActionHandler (feishu-card-actions.ts, task F2-1),
 * which answers Allow once and Deny on approval cards. Every other branch
 * records the event and does nothing more yet; later tasks fill them in, each calling only service methods on the §7.2 allowlist
 * (feishu/feishu-actions.ts). What is logged names the event, the app, the branch and the account,
 * never the message's text.
 */
@Injectable()
export class FeishuRouter {
  private readonly logger = new Logger(FeishuRouter.name);
  private cardActions?: FeishuCardActionHandler;

  constructor(
    private readonly prisma: PrismaService,
    private readonly owner: FeishuOwnerService,
    private readonly chats: FeishuChatRouteService,
    private readonly direct: FeishuDirectService,
    private readonly group: FeishuGroupService,
    private readonly outbound: FeishuOutbound,
  ) {}

  /** Who answers the owner's card clicks from now on. */
  useCardActions(handler: FeishuCardActionHandler): void {
    this.cardActions = handler;
  }

  /**
   * A card click's answer that was ready only after the inbox had answered Feishu `Working…` (§7.1): what it carries for
   * the card goes through the callback's update token. Never throws.
   */
  async lateAnswer(event: InboundEvent, answer: unknown, clickedAt: number): Promise<void> {
    if (!this.cardActions || event.eventType !== 'card.action.trigger') return;
    try {
      await this.cardActions.deliverLate(event, answer, clickedAt);
    } catch (error) {
      this.logger.warn(`feishu event ${event.eventId} of app ${event.appId}: the late card answer failed: ${(error as Error).message}`);
    }
  }

  async route(event: InboundEvent): Promise<RouteDecision | null> {
    const row = await this.prisma.feishuApp.findUnique({
      where: { appId: event.appId },
      select: {
        ownerId: true, appId: true, platform: true, appSecretEnc: true, ownerOpenId: true, botName: true, defaultWorkspaceId: true, accessMode: true,
        showOrbit: true, openWorkspaceId: true, openPermissionMode: true, owner: { select: { kind: true } },
      },
    });
    if (!row) {
      this.logger.log(`feishu event ${event.eventId} of app ${event.appId} dropped: the app is no longer connected`);
      return null;
    }
    const { route, openId, messageId } = classify(event.eventType, event.payload);
    this.logger.log(`feishu event ${event.eventId} of app ${event.appId} routed as ${route} for account ${row.ownerId}`);
    const team = row.owner?.kind === 'TEAM';
    const member = team ? await feishuMemberOf(this.prisma, row, openId) : null;
    if (team && !member) return this.refuseUnmapped(event, route, row, messageId);
    // What the branches below ask of the app — who its owner is, where their sessions open — is the member's in a team.
    const app = member
      ? {
        ...row, ownerOpenId: openId, accessMode: 'OWNER_ONLY', defaultWorkspaceId: member.defaultWorkspaceId ?? row.defaultWorkspaceId,
        member: { userId: member.userId, role: member.role },
      }
      : row;
    const locale = await resolveFeishuLocale(this.prisma, member?.userId ?? app.ownerId, app.platform);
    const ownerReplies = feishuOwnerReplies(locale);
    const actor: FeishuActor = {
      ownerId: app.ownerId,
      actorId: member?.userId ?? app.ownerId,
      credential: { kind: 'FEISHU', appId: event.appId, openId, ...(messageId ? { messageId } : {}) },
    };
    if (route === 'CARD_ACTION') {
      if (!app.ownerOpenId || openId !== app.ownerOpenId) {
        this.logger.log(`feishu event ${event.eventId} of app ${event.appId}: a card click by someone other than the owner, refused`);
        return { route, actor, answer: { toast: { type: 'error', content: ownerReplies.strangerCard } } };
      }
      const answer = await this.direct.handleCardAction(app, event.payload, locale);
      if (answer) return { route, actor, answer };
      if (this.cardActions) return { route, actor, answer: await this.cardActions.answer(event, actor, locale) };
      return { route, actor };
    }
    if (route === 'DIRECT_MESSAGE' || route === 'GROUP_MENTION') {
      // Open to the app's availability scope (§14.3): a message from anyone but the owner is checked with Feishu first,
      // every time, before anything else reads or writes for it. Outside the scope, or when Feishu cannot say, it is
      // answered one sentence and nothing is written. Under OWNER_ONLY nothing is asked.
      if (app.accessMode === 'AVAILABILITY_SCOPE' && messageId && (!app.ownerOpenId || openId !== app.ownerOpenId)) {
        const credentials = credentialsOf(app);
        const availability = credentials ? await this.outbound.availability(credentials, openId) : 'UNKNOWN';
        if (availability !== 'IN_SCOPE') {
          this.logger.log(`feishu event ${event.eventId} of app ${event.appId}: the sender is not in the app's availability (${availability}), refused`);
          await this.owner.replyTo(app, messageId, feishuOpenReplies(locale).notAvailable);
          return { route, actor };
        }
      }
      const message = textMessageOf(event.payload);
      // An owner code is taken from anyone (§5.1): it is how someone becomes the owner.
      if (message && (await this.owner.handleMessage(app, message, locale))) return { route, actor };
      if (route === 'DIRECT_MESSAGE' && messageId && (!app.ownerOpenId || openId !== app.ownerOpenId)) {
        // Open to the app's availability scope (§14.2, O3): someone in it, once the bot has an owner, is served by
        // FeishuDirectService; it answers false when the app is not open after all, and today's sentence follows.
        const served = app.accessMode === 'AVAILABILITY_SCOPE' && app.ownerOpenId !== null
          && (await this.direct.handleOpenMessage(app, actor, event.eventId, event.payload, locale));
        if (!served) {
          this.logger.log(`feishu event ${event.eventId} of app ${event.appId}: a direct message from someone other than the owner, refused`);
          await this.owner.replyTo(app, messageId, app.ownerOpenId ? ownerReplies.stranger : ownerReplies.noOwner);
        }
      } else if (route === 'DIRECT_MESSAGE') {
        await this.direct.handleMessage(app, actor, event.eventId, event.payload, locale);
      }
      // A group: `connect`, or a mention in a group that cannot run it (§8.1); in a connected group, a request (§8.2).
      const chatId = chatIdOf(event.payload);
      if (route === 'GROUP_MENTION' && messageId && openId && chatId) {
        const content = messageContentOf(event.payload);
        const mention = { eventId: event.eventId, chatId, messageId, openId, text: content?.text ?? '' };
        const rootId = directMessageOf(event.payload)?.rootId;
        // Before the group's route is looked at: `/on` has to reach one that is off (§8.7).
        const power = POWER_COMMAND.exec(mention.text.trim());
        if (power) {
          await this.group.power(app, actor, { ...mention, rootId }, sentAtOf(event.payload), power[1]!.toLowerCase() === 'on', locale);
          return { route, actor };
        }
        const connected = await this.chats.handleGroupMessage(app, actor, mention, locale);
        if (connected) await this.group.handleMention(app, actor, connected, { ...mention, files: content?.files ?? [], rootId }, locale);
      }
    }
    if (route === 'BOT_REMOVED_FROM_CHAT') await this.chats.botRemoved(event.appId, chatIdOf(event.payload) ?? '');
    return { route, actor };
  }

  /**
   * An event of a team's app from an open_id that maps to no member: only a member's code is taken from it, and anything
   * else that asks for something is refused. The bot's removal from a group is Feishu's news, whoever did it.
   */
  private async refuseUnmapped(
    event: InboundEvent, route: FeishuRoute, app: Parameters<FeishuOwnerService['handleMessage']>[0], messageId: string | undefined,
  ): Promise<RouteDecision> {
    if (route === 'BOT_REMOVED_FROM_CHAT') await this.chats.botRemoved(event.appId, chatIdOf(event.payload) ?? '');
    if (route === 'CARD_ACTION') {
      this.logger.log(`feishu event ${event.eventId} of app ${event.appId}: a card click by nobody in the team, refused`);
      return { route, actor: null, answer: { toast: { type: 'error', content: FEISHU_OWNER_REPLIES.unmappedCard } } };
    }
    if ((route === 'DIRECT_MESSAGE' || route === 'GROUP_MENTION') && messageId) {
      const unmapped = { ...app, ownerOpenId: null };
      const message = textMessageOf(event.payload);
      if (!message || !(await this.owner.handleMessage(unmapped, message))) {
        this.logger.log(`feishu event ${event.eventId} of app ${event.appId}: a message from nobody in the team, refused`);
        await this.owner.replyTo(unmapped, messageId, FEISHU_OWNER_REPLIES.unmapped);
      }
    }
    return { route, actor: null };
  }
}
