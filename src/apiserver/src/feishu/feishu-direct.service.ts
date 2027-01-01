import { HttpException, Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hiddenWork } from '../auth/work-visibility';
import { localizeErrorPayload } from '../common/human-error';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { uiTranslator } from '../common/ui-language';
import { PrismaService } from '../prisma/prisma.service';
import { ownerRequestDisplayTitle, taskMovesRowWord, type TranslationLanguage, type UiLanguage } from '@orbit/shared';
import { readOwnerDecisionsBySession } from '../projects/owner-decision-signal';
import { orbitUrl } from '../push/feishu-transport';
import { PushService } from '../push/push.service';
import { ownerWordsForAgent } from '../sessions/reply-translation';
import type { ExternalTurnSender } from '../sessions/session-message';
import { SessionNotSendable, SessionsService } from '../sessions/sessions.service';
import { POWER_COMMAND, SWITCH_SESSION, linkedSession } from '../sessions/switch-command';
import { isSlashCommand, translationLanguages } from '../sessions/turn-translation';
import {
  DEFAULT_WORKSPACE_ACTION,
  DIRECT_CARD_MAX_ENTRIES,
  renderStatusCard,
  renderWorkspaceChosenCard,
  renderWorkspacePickerCard,
  type FeishuDirectCard,
} from './cards/feishu-direct-cards';
import { FeishuAttachments } from './feishu-attachments';
import { registerBotMessage } from './feishu-bot-message';
import { feishuDerivedUuid } from './feishu-derived-uuid';
import { groupReason } from './feishu-group.service';
import { resolveFeishuLocale } from './feishu-locale';
import { alertWords, quoteOf } from './feishu-quoted-message';
import { messageContentOf, type FeishuMessageFile } from './feishu-message-content';
import { openSlotStarted, releaseOpenSlot, reserveOpenSlot, type FeishuOpenRequest } from './feishu-open-limits';
import { FeishuChatRouteService, feishuMakeGroupReplies, feishuSwitchReplies } from './feishu-chat-route.service';
import { FeishuOutbound, feishuDedupeUuid } from './feishu-outbound';
import { feishuViewerOf } from './feishu-member';
import { credentialsOf, FeishuOwnerService, type FeishuOwnerApp } from './feishu-owner.service';
import type { FeishuActor } from './feishu-router';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';

export { feishuDerivedUuid };

/** What the bot answers the owner's direct messages with (§7.3), localized for `locale`. */
export function feishuDirectReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    nonText: t('server.feishuDirectNonText'),
    unsupported: t('server.feishuDirectNonText'),
    help: t('server.feishuDirectHelp'),
    /** `/off` and `/on`, which are a group's (§8.7). */
    power: t('server.feishuDirectPower'),
    notLinked: t('server.feishuDirectNotLinked'),
    noWorkspace: t('server.feishuDirectNoWorkspace'),
    started: (title: string) => t('server.feishuDirectStarted', { title }),
    notStarted: (reason: string) => t('server.feishuDirectNotStarted', { reason }),
    notSent: (reason: string) => t('server.feishuDirectNotSent', { reason }),
    workspaceGone: t('server.feishuDirectWorkspaceGone'),
    workspaceChosen: (name: string) => t('server.feishuDirectWorkspaceChosen', { name }),
  };
}

export const FEISHU_DIRECT_REPLIES = feishuDirectReplies('en');

/**
 * What the bot answers someone other than the owner in a direct message while it is open (§14.2, task O3).
 * Since the reader is not the account's owner, never naming Orbit (§15.1): a server's refusal is passed through
 * `groupReason`, as in a group. The limits' sentences are feishuOpenReplies (feishu-open-limits.ts).
 */
export function feishuOpenDirectReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    started: (title: string) => t('server.feishuOpenDirectStarted', { title }),
    notLinked: t('server.feishuOpenDirectNotLinked'),
    notStarted: (reason: string) => t('server.feishuOpenDirectNotStarted', { reason: groupReason(reason, locale) }),
    notSent: (reason: string) => t('server.feishuOpenDirectNotSent', { reason: groupReason(reason, locale) }),
  };
}

export const FEISHU_OPEN_DIRECT_REPLIES = feishuOpenDirectReplies('en');

/** The app as the router read it, with where the owner's new sessions open. */
export interface FeishuDirectApp extends FeishuOwnerApp {
  defaultWorkspaceId: string | null;
  /** "Show Orbit in Feishu" (§15.2): off, the status card has no Open in Orbit. */
  showOrbit: boolean;
}

/** The app as the router read it, with the settings sessions other people open use (§14.1). */
export interface FeishuOpenDirectApp extends FeishuDirectApp {
  openWorkspaceId: string | null;
  openPermissionMode: string;
}

/** What `start` reads of the session it made. */
const STARTED = { id: true, title: true } as const;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** A direct message as this branch reads it from the event (§7.3). Pure; exported for its spec. */
export interface DirectMessage {
  messageId: string;
  chatId: string;
  /** Feishu's root_id and parent_id: set when the message is a reply. */
  rootId?: string;
  parentId?: string;
  /** The words, '' when only files were sent; null for a kind the bot cannot read (a sticker, a card). */
  text: string | null;
  /** The images, files, audio and video sent with them. */
  files: FeishuMessageFile[];
}

export function directMessageOf(payload: unknown): DirectMessage | null {
  const message = obj(obj(obj(payload).event).message);
  const messageId = str(message.message_id);
  const chatId = str(message.chat_id);
  if (!messageId || !chatId) return null;
  const content = messageContentOf(payload);
  return { messageId, chatId, rootId: str(message.root_id), parentId: str(message.parent_id), text: content?.text ?? null, files: content?.files ?? [] };
}

/** `help` or `status`, with or without a slash, matched as the whole message (§7.3); null for anything else. Exported for its spec. */
export function directCommandOf(text: string): 'help' | 'status' | null {
  const word = text.trim().toLowerCase().replace(/^\//, '');
  return word === 'help' || word === 'status' ? word : null;
}

/** `/group`, alone or with the group's name (§8.5). */
const NEW_GROUP = /^\/group(?:\s+([\s\S]+))?$/i;

/**
 * The clientTurnId of a turn a Feishu event writes: derived from the app and the event, so the event handled twice
 * names the same turn. Prefixed, never a bare derived UUID: that is the key of a turn Orbit wrote itself
 * (`isOrbitAuthoredTurn`), and these are a person's words — the owner's own in a direct chat, a group member's in a
 * group — which the row, the composer and a withdrawal treat as somebody's, not the platform's.
 */
export function feishuTurnKey(appId: string, eventId: string): string {
  return `feishu:${feishuDerivedUuid('feishu-turn', appId, eventId)}`;
}

/**
 * What a refusal says, as one clause: the words a client would show for it, localized for `locale`
 * when the thrown `HttpException` carries `{ errorKey, errorParams }`. Translated BEFORE `groupReason`
 * so the `/orbit/i` privacy scrubber runs on the translated text as well.
 */
export function refusalWords(error: HttpException, locale: UiLanguage = 'en'): string {
  const body = error.getResponse();
  const localized = locale !== 'en' ? localizeErrorPayload(body, locale) : null;
  const said = localized ?? (typeof body === 'string' ? body : obj(body).message);
  const words = Array.isArray(said) ? said.join('; ') : typeof said === 'string' ? said : error.message;
  return words.trim().replace(/[.。\s]+$/, '');
}

/**
 * The owner's direct messages (docs/feishu-bot-design.md §7.3; `feishu_thread`, migration 0499). The router hands
 * here only what the owner sent in a direct message, once FeishuOwnerService found it was not an owner code or
 * `disconnect`; and the owner's clicks on the default-workspace picker.
 *
 *   - A reply (the event carries root_id / parent_id) to a message that belongs to session S — an alert card in
 *     `feishu_message`, or a chain in `feishu_thread` — is a turn of S through `SessionsService.createTurn`, exactly as
 *     the iOS banner's Reply sends one: the words alone, no intent. A thread started on the bot's own receipt or answer
 *     is such a chain too (feishu-bot-message.ts). Whatever that refuses (S ended, S in Trash) is
 *     what the App would be told, and the bot answers it. The chain is registered for S, and spoken in now.
 *   - A new message opens a session in the app's default workspace through `SessionsService.create`, with no
 *     permission mode, so the account's default applies (as for a PAT, docs/personal-access-token-design.md §5.1).
 *     The bot answers the message with `Started · <title>`, and the message's chain is S's. Without a
 *     default workspace it answers with a card to choose one, and the click writes `defaultWorkspaceId` and puts the
 *     message back in the inbox, which then starts it as any new message. A refusal
 *     before the session is written (no runner, a disabled workspace, a signed-out engine) is answered and nothing is
 *     made.
 *   - `/group [name]`, sent as such a reply, makes a group that follows S (§8.5, FeishuChatRouteService.makeGroup).
 *   - `/switch <link>`, as a new message, makes its chain the session's the link opens: a reply to it is a turn of that one.
 *   - `help` and `status` answer, with or without a slash; as a reply only `/help` does. A kind of message the bot
 *     cannot read (a sticker, a card) is answered `FEISHU_DIRECT_REPLIES.unsupported`.
 *   - The images, files, audio and video of a message go with its words as attachments (FeishuAttachments). One that
 *     cannot be downloaded refuses the message, and the bot answers why.
 *
 * Handled at least once (§7.1), so every write is keyed on the event: a turn's clientTurnId and a session's id are
 * derived from the app and the message, so a second handling finds what the first wrote; and every reply carries a
 * Feishu uuid derived from the message answered, so the owner gets one. Each new turn or session is recorded as an
 * activity row with credentialKind=FEISHU, the open_id and the message_id (§7.2), once.
 */
@Injectable()
export class FeishuDirectService {
  private readonly logger = new Logger(FeishuDirectService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly owner: FeishuOwnerService,
    private readonly outbound: FeishuOutbound,
    private readonly attachments: FeishuAttachments,
    @Inject(forwardRef(() => SessionsService)) private readonly sessions: SessionsService,
    @Inject(forwardRef(() => PushService)) private readonly push: PushService,
    private readonly chats: FeishuChatRouteService,
  ) {}

  /** One direct message from the owner, not an owner code or `disconnect`. */
  async handleMessage(app: FeishuDirectApp, actor: FeishuActor, eventId: string, payload: unknown, locale?: UiLanguage): Promise<void> {
    const message = directMessageOf(payload);
    if (!message) return;
    const resolvedLocale = locale ?? (await resolveFeishuLocale(this.prisma, app.ownerId, app.platform));
    const replies = feishuDirectReplies(resolvedLocale);
    if (message.text === null) {
      await this.owner.replyTo(app, message.messageId, replies.nonText);
      return;
    }
    const group = NEW_GROUP.exec(message.text);
    if (group) {
      await this.group(app, actor, message, group[1], resolvedLocale);
      return;
    }
    const target = SWITCH_SESSION.exec(message.text.trim());
    if (target) {
      await this.switchTo(app, actor, message, target[1] ?? '', resolvedLocale);
      return;
    }
    const command = directCommandOf(message.text);
    const isReply = !!(message.rootId || message.parentId);
    // In a reply the bare word may be meant for the session; with its slash it is not.
    if (command === 'help' && (!isReply || message.text.trim().startsWith('/'))) {
      await this.owner.replyTo(app, message.messageId, replies.help);
      return;
    }
    if (POWER_COMMAND.test(message.text.trim())) {
      await this.owner.replyTo(app, message.messageId, replies.power);
      return;
    }
    if (isReply) {
      await this.reply(app, actor, eventId, message, message.text, resolvedLocale);
      return;
    }
    if (command === 'status') {
      await this.status(app, actor, message, resolvedLocale);
      return;
    }
    await this.start(app, actor, eventId, message, message.text, resolvedLocale);
  }

  /**
   * One direct message from someone other than the owner, in the app's availability scope, while the app is open
   * (§14.2, task O3). False when the app is not open after all — switched back to OWNER_ONLY, or its open workspace
   * gone — and nothing was written: the router answers as it does for a closed bot.
   *
   *   - A top-level message opens a session in `open_workspace_id`, in `open_permission_mode`, owned by the account,
   *     whose first turn records the sender (Feishu, the open_id, the name Feishu gives). Before it is made, a slot of
   *     the open bot is held (reserveOpenSlot, §14.4): the message's chain in feishu_thread, with the sender as
   *     `open_access_open_id`. Over a limit nothing is made, and the sender is answered with the limit's sentence. The
   *     bot answers the message with `Started · <title>`, and every turn's last words come back to the chain through the
   *     outbox, as words alone (feishu-outbox.ts).
   *   - A reply in a chain the sender opened is a turn of its session, recording the sender. A reply anywhere else is
   *     answered `notLinked`; nobody else's chain, and no alert card, is reachable from here.
   *   - A kind of message the bot cannot read is answered as the owner's is. `help`, `status` and `disconnect` are the owner's
   *     commands, and here they are an ordinary message.
   *
   * Keyed on the event as the owner's path is: the session id is derived from the app and the message, a turn's
   * clientTurnId from the app and the event, every reply's Feishu uuid from the message answered. Each new session or
   * turn, and each request refused for a limit, is recorded once as an activity with credentialKind=FEISHU.
   */
  async handleOpenMessage(app: FeishuOpenDirectApp, actor: FeishuActor, eventId: string, payload: unknown, locale?: UiLanguage): Promise<boolean> {
    const message = directMessageOf(payload);
    if (!message) return false;
    const workspace = app.openWorkspaceId
      ? await this.prisma.workspace.findFirst({ where: { id: app.openWorkspaceId, ownerId: app.ownerId, ...VISIBLE_WORKSPACE }, select: { id: true } })
      : null;
    if (!workspace) return false;
    const resolvedLocale = locale ?? (await resolveFeishuLocale(this.prisma, app.ownerId, app.platform));
    if (message.text === null) {
      await this.replyText(app, message.messageId, 'non-text', feishuDirectReplies(resolvedLocale).nonText);
      return true;
    }
    if (message.rootId || message.parentId) {
      await this.openReply(app, actor, eventId, message, message.text, resolvedLocale);
      return true;
    }
    return this.openStart(app, actor, message, message.text, workspace.id, resolvedLocale);
  }

  /** A top-level message from someone else: a session in the open settings, within the limits (§14.2, §14.4). */
  private async openStart(
    app: FeishuOpenDirectApp,
    actor: FeishuActor,
    message: DirectMessage,
    text: string,
    workspaceId: string,
    locale: UiLanguage,
  ): Promise<boolean> {
    const replies = feishuOpenDirectReplies(locale);
    const openId = actor.credential.openId;
    const sessionId = feishuDerivedUuid('feishu-open-session', app.appId, message.messageId);
    const slot: Omit<FeishuOpenRequest, 'ownerId' | 'openId'> = { appId: app.appId, chatId: message.chatId, rootMessageId: message.messageId, sessionId };
    const find = () => this.prisma.session.findFirst({ where: { id: sessionId, ownerId: app.ownerId }, select: { id: true, title: true } });
    let session = await find();
    if (!session) {
      const held = await withTransactionRetry(this.prisma, async (tx) => {
        const answer = await reserveOpenSlot(tx, { ...slot, ownerId: app.ownerId, openId }, locale);
        if (!answer.ok && answer.limit !== 'NOT_OPEN') {
          await this.recordActivityOnce(tx, actor, 'feishu.open.refused', { chatId: message.chatId, limit: answer.limit, max: answer.max });
        }
        return answer;
      }, loggedRetry(this.logger, 'feishuDirect.openStart'));
      if (!held.ok) {
        if (held.limit === 'NOT_OPEN') return false;
        this.logger.log(`feishu app ${app.appId}: a direct message from someone else started nothing (${held.limit})`);
        await this.replyText(app, message.messageId, 'over-limit', held.words);
        return true;
      }
      const sender: ExternalTurnSender = { source: 'FEISHU', id: openId, name: await this.userName(app, openId) };
      try {
        const attachmentIds = await this.attachments.keep(app, message, null);
        const made = await this.sessions.create(
          app.ownerId,
          { workspaceId, prompt: text, attachmentIds, permissionMode: app.openPermissionMode },
          { id: sessionId, credential: actor.credential, openedBy: 'FEISHU', externalSender: sender, openingSenderClient: { client: 'feishu' } },
        );
        session = { id: made.id, title: made.title };
      } catch (error) {
        // Written by another worker handling the same event: its key is taken, or its files are already the session's.
        if (error instanceof HttpException || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) session = await find();
        if (!session) {
          // Anything but a refusal fails the inbox attempt, and the next one finds the reservation and uses it.
          if (!(error instanceof HttpException)) throw error;
          await releaseOpenSlot(this.prisma, slot);
          await this.attachments.discard(app, message, null);
          this.logger.log(`feishu app ${app.appId}: a session for someone else was not started (${error.getStatus()})`);
          await this.replyText(app, message.messageId, 'not-started', replies.notStarted(refusalWords(error, locale)));
          return true;
        }
      }
    }
    const opened = session;
    await withTransactionRetry(this.prisma, async (tx) => {
      if (await openSlotStarted(tx, slot)) {
        await this.recordActivity(tx, actor, 'feishu.open.session.created', { sessionId: opened.id, workspaceId, chatId: message.chatId });
      }
    }, loggedRetry(this.logger, 'feishuDirect.openStarted'));
    this.logger.log(`feishu app ${app.appId}: session ${opened.id} started from someone else's direct message`);
    await this.receipt(app, message, replies.started(opened.title));
    return true;
  }

  /** A reply from someone else: a turn of the session whose chain they opened, recording them. */
  private async openReply(
    app: FeishuOpenDirectApp,
    actor: FeishuActor,
    eventId: string,
    message: DirectMessage,
    text: string,
    locale: UiLanguage,
  ): Promise<void> {
    const replies = feishuOpenDirectReplies(locale);
    const openId = actor.credential.openId;
    const roots = [message.rootId, message.parentId].filter((id): id is string => id !== undefined);
    // Only a chain this sender opened in this chat: never the owner's chains, nor an alert card.
    const threads = await this.prisma.feishuThread.findMany({
      where: { appId: app.appId, ownerId: app.ownerId, chatId: message.chatId, rootMessageId: { in: roots }, openAccessOpenId: openId },
      select: { sessionId: true, rootMessageId: true, messageText: true },
    });
    // The chain's root before the message replied to, which may be the bot's own and have a row too.
    const thread = threads.find((t) => t.rootMessageId === message.rootId) ?? threads[0];
    if (!thread) {
      await this.replyText(app, message.messageId, 'not-linked', replies.notLinked);
      return;
    }
    const { sessionId, rootMessageId } = thread;
    const repliedTo = message.parentId ?? message.rootId;
    const quotedMessage = threads.find((t) => t.rootMessageId === repliedTo && t.sessionId === sessionId)?.messageText;
    const sender: ExternalTurnSender = { source: 'FEISHU', id: openId, name: await this.userName(app, openId) };
    try {
      const attachmentIds = await this.attachments.keep(app, message, sessionId);
      await this.sendOrRevive(app.ownerId, sessionId, { clientTurnId: feishuTurnKey(app.appId, eventId), content: text, attachmentIds }, {
        senderClient: { client: 'feishu' },
        // A person's message, as at the owner's own doors: the row moves to the top of the list.
        listed: true,
        externalSender: sender,
        ...(quotedMessage ? { quotedMessage } : {}),
        // Written with the turn, so a replay of this clientTurnId records nothing again. The chain is the one the slot
        // was held on, stamped as spoken in; no other chain is written for the session.
        onTurnWritten: async (tx, turn) => {
          await this.registerChain(tx, app, message.chatId, rootMessageId, sessionId);
          await this.recordActivity(tx, actor, 'feishu.open.session.turn', { sessionId, turnId: turn.id, chatId: message.chatId });
        },
      });
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      await this.attachments.discard(app, message, sessionId);
      this.logger.log(`feishu app ${app.appId}: someone else's reply was not sent to session ${sessionId} (${error.getStatus()})`);
      await this.replyText(app, message.messageId, 'not-sent', replies.notSent(refusalWords(error, locale)));
      return;
    }
    this.logger.log(`feishu app ${app.appId}: someone else's reply went to session ${sessionId} as a turn`);
  }

  /** A turn of the session, which revives it when it has ended, as a message from the App does. One in Trash is refused. */
  private async sendOrRevive(
    ownerId: string, sessionId: string, turn: { clientTurnId: string; content: string; attachmentIds: string[] },
    opts: NonNullable<Parameters<SessionsService['resume']>[3]>,
  ): Promise<void> {
    try {
      await this.sessions.createTurn(ownerId, sessionId, turn, opts);
    } catch (error) {
      if (!(error instanceof SessionNotSendable)) throw error;
      await this.sessions.resume(ownerId, sessionId, turn, opts);
    }
  }

  /** The name Feishu gives for `openId`, read each handling; a replay's turn keeps the one it was written with. */
  private async userName(app: FeishuOwnerApp, openId: string): Promise<string | null> {
    const credentials = credentialsOf(app);
    return credentials ? this.outbound.userName(credentials, openId) : null;
  }

  /**
   * The owner's click on a card this branch sent: a default-workspace button, the app's default or, in a team, the member's own. The answer Feishu shows at once; null
   * for a click that is not this branch's.
   */
  async handleCardAction(app: FeishuDirectApp, payload: unknown, locale?: UiLanguage): Promise<unknown | null> {
    const value = obj(obj(obj(obj(payload).event).action).value);
    if (value.kind !== DEFAULT_WORKSPACE_ACTION) return null;
    const resolvedLocale = locale ?? (await resolveFeishuLocale(this.prisma, app.ownerId, app.platform));
    const replies = feishuDirectReplies(resolvedLocale);
    const workspaceId = str(value.workspaceId);
    // Only a workspace of the app's own account: any other id is answered as one that is gone, and nothing is written.
    const workspace = workspaceId && /^[0-9a-f-]{36}$/i.test(workspaceId)
      ? await this.prisma.workspace.findFirst({ where: { id: workspaceId, ownerId: app.ownerId, ...VISIBLE_WORKSPACE }, select: { id: true, name: true } })
      : null;
    if (!workspace) return { toast: { type: 'error', content: replies.workspaceGone } };
    if (app.member) {
      await this.prisma.feishuMember.updateMany({ where: { appId: app.appId, userId: app.member.userId }, data: { defaultWorkspaceId: workspace.id } });
    } else {
      await this.prisma.feishuApp.updateMany({ where: { appId: app.appId, ownerId: app.ownerId }, data: { defaultWorkspaceId: workspace.id } });
    }
    // The message the picker answered goes back to the inbox, whose next poll routes it afresh, now with a default. Not
    // started here: the click is due an answer within 3 seconds. Its session's id is derived from the message, so two
    // clicks start one session. A card sent before buttons named their event, or a purged event, has nothing to start.
    // Nor has a card another member of the team forwarded: its message is theirs, not the clicker's.
    const eventId = str(value.eventId);
    const requeued = eventId
      ? await this.prisma.feishuInboundEvent.updateMany({
        where: {
          appId: app.appId, eventId, eventType: 'im.message.receive_v1', processedAt: { not: null },
          payload: { path: ['event', 'sender', 'sender_id', 'open_id'], equals: app.ownerOpenId! },
        },
        data: { processedAt: null, processedBy: null, leaseUntil: null, attempts: 0 },
      })
      : { count: 0 };
    this.logger.log(`the owner of Feishu app ${app.appId} chose workspace ${workspace.id} as the default`);
    return {
      toast: { type: 'success', content: replies.workspaceChosen(workspace.name) },
      card: { type: 'raw', data: renderWorkspaceChosenCard(workspace.name, resolvedLocale, requeued.count > 0) },
    };
  }

  /** `/group`: a group for the session the message replies to, which has to be one the sender sees. */
  private async group(app: FeishuDirectApp, actor: FeishuActor, message: DirectMessage, name: string | undefined, locale: UiLanguage): Promise<void> {
    const sessionId = await this.sessionOfChain(app, message);
    const answer = !sessionId || (await hiddenWork(this.prisma, feishuViewerOf(actor), [sessionId])).has(sessionId)
      ? feishuMakeGroupReplies(locale).which
      : await this.chats.makeGroup(app, actor, message.messageId, sessionId, name, locale);
    if (answer) await this.owner.replyTo(app, message.messageId, answer);
  }

  /**
   * `/switch <link>`: the message's chain is made the session's, as if it had started it, so a reply to it or to the
   * answer is a turn of that session and what the session says next comes here. As a reply it is refused: that chain is
   * another session's, and a chain is one session's.
   */
  private async switchTo(app: FeishuDirectApp, actor: FeishuActor, message: DirectMessage, words: string, locale: UiLanguage): Promise<void> {
    const replies = feishuSwitchReplies(locale);
    const answer = async (text: string) => {
      await this.owner.replyTo(app, message.messageId, text);
    };
    if (message.rootId || message.parentId) return answer(replies.asReply);
    const sessionId = linkedSession(words);
    if (!sessionId) return answer(replies.usage);
    const session = await this.chats.switchTarget(actor, sessionId);
    if (!session) return answer(replies.unknown);
    await withTransactionRetry(this.prisma, async (tx) => {
      if (await this.registerChain(tx, app, message.chatId, message.messageId, sessionId)) {
        await this.recordActivity(tx, actor, 'feishu.session.switched', { sessionId });
      }
    }, loggedRetry(this.logger, 'feishuDirect.switchTo'));
    this.logger.log(`feishu app ${app.appId}: a direct message switched to session ${sessionId}`);
    await this.receipt(app, message, replies.direct(session.title));
  }

  /** A reply: a turn of the session its chain belongs to (§7.3, 1). */
  private async reply(
    app: FeishuDirectApp,
    actor: FeishuActor,
    eventId: string,
    message: DirectMessage,
    text: string,
    locale: UiLanguage,
  ): Promise<void> {
    const replies = feishuDirectReplies(locale);
    const root = message.rootId ?? message.parentId!;
    const sessionId = await this.sessionOfChain(app, message);
    // In a team a chain may be of a session another member keeps to themselves: that one is not there for the sender.
    if (!sessionId || (await hiddenWork(this.prisma, feishuViewerOf(actor), [sessionId])).has(sessionId)) {
      await this.owner.replyTo(app, message.messageId, replies.notLinked);
      return;
    }
    try {
      const translated = await this.translated(actor, text);
      const quotedMessage = await this.quotedMessage(app, message, sessionId);
      const attachmentIds = await this.attachments.keep(app, message, sessionId);
      const turn = { clientTurnId: feishuTurnKey(app.appId, eventId), content: text, attachmentIds };
      await this.sendOrRevive(app.ownerId, sessionId, turn, {
        ...(quotedMessage ? { quotedMessage } : {}),
        ...translated,
        sentById: actor.actorId,
        senderClient: { client: 'feishu' },
        // A person's message, as at the owner's own doors: the row moves to the top of the list.
        listed: true,
        // Written with the turn, so a second handling — a replay of this clientTurnId — records nothing again.
        onTurnWritten: async (tx, turn) => {
          await this.registerChain(tx, app, message.chatId, root, sessionId);
          await this.recordActivity(tx, actor, 'feishu.session.turn', { sessionId, turnId: turn.id });
        },
      });
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      await this.attachments.discard(app, message, sessionId);
      this.logger.log(`feishu app ${app.appId}: a reply was not sent to session ${sessionId} (${error.getStatus()})`);
      await this.owner.replyTo(app, message.messageId, replies.notSent(refusalWords(error, locale)));
      return;
    }
    this.logger.log(`feishu app ${app.appId}: a reply went to session ${sessionId} as a turn`);
  }

  /**
   * Settings › Translation, for the owner's opening message and reply alike: the words in the agent language, or nothing
   * when they go as written. Words that cannot be translated are refused (422 TRANSLATION_FAILED, answered in the chat
   * by the caller), before anything is written.
   */
  private async translated(actor: FeishuActor, text: string): Promise<{ translated?: { content: string; from: TranslationLanguage } }> {
    const langs = await translationLanguages(this.prisma, actor.actorId);
    const translation = text === '' || isSlashCommand(text) ? null : await ownerWordsForAgent(text, langs);
    return translation && langs ? { translated: { content: translation.text, from: langs.owner } } : {};
  }

  /**
   * The session a reply's chain belongs to: the chain's root first, then the message replied to — a chain in
   * feishu_thread, or an alert card in feishu_message — always of this app's own account, and in a team a card sent to
   * this very member.
   */
  private async sessionOfChain(app: FeishuDirectApp, message: DirectMessage): Promise<string | null> {
    for (const id of [message.rootId, message.parentId]) {
      if (!id) continue;
      const thread = await this.prisma.feishuThread.findFirst({
        where: { appId: app.appId, ownerId: app.ownerId, chatId: message.chatId, rootMessageId: id },
        select: { sessionId: true },
      });
      if (thread) return thread.sessionId;
      const card = await this.prisma.feishuMessage.findFirst({
        where: { appId: app.appId, ownerId: app.ownerId, messageId: id, sessionId: { not: null }, ...(app.member ? { receiveId: app.ownerOpenId! } : {}) },
        select: { sessionId: true },
      });
      if (card?.sessionId) return card.sessionId;
    }
    return null;
  }

  /**
   * The start of the message of session `sessionId` a reply was made to — in a thread, the one it was started on: an
   * answer of the session, or an alert card's words. Null for a message that has none kept, such as a receipt.
   */
  private async quotedMessage(app: FeishuDirectApp, message: DirectMessage, sessionId: string): Promise<string | null> {
    const id = message.parentId ?? message.rootId!;
    const own = await this.prisma.feishuThread.findFirst({
      where: { appId: app.appId, ownerId: app.ownerId, chatId: message.chatId, rootMessageId: id, sessionId, messageText: { not: null } },
      select: { messageText: true },
    });
    if (own) return own.messageText;
    const card = await this.prisma.feishuMessage.findFirst({
      where: { appId: app.appId, ownerId: app.ownerId, messageId: id, sessionId },
      select: { alert: true },
    });
    return quoteOf(alertWords(card?.alert));
  }

  /** A new message: a session in the default workspace, and the receipt (§7.3, 2). */
  private async start(app: FeishuDirectApp, actor: FeishuActor, eventId: string, message: DirectMessage, text: string, locale: UiLanguage): Promise<void> {
    const replies = feishuDirectReplies(locale);
    const workspace = app.defaultWorkspaceId
      ? await this.prisma.workspace.findFirst({ where: { id: app.defaultWorkspaceId, ownerId: app.ownerId, ...VISIBLE_WORKSPACE }, select: { id: true } })
      : null;
    if (!workspace) {
      await this.offerWorkspaces(app, eventId, message, locale);
      return;
    }
    // Derived from the message, so the same event handled again finds the session the first handling made.
    const sessionId = feishuDerivedUuid('feishu-session', app.appId, message.messageId);
    let session = await this.prisma.session.findFirst({ where: { id: sessionId, ownerId: app.ownerId }, select: STARTED });
    if (!session) {
      try {
        const translated = await this.translated(actor, text);
        // No permissionMode: the account's default applies (§7.2).
        const attachmentIds = await this.attachments.keep(app, message, null);
        const made = await this.sessions.create(app.ownerId, { workspaceId: workspace.id, prompt: text, attachmentIds }, { id: sessionId, requestedById: actor.actorId, credential: actor.credential, openedBy: 'FEISHU', openingSenderClient: { client: 'feishu' }, ...translated });
        session = await this.prisma.session.findUniqueOrThrow({ where: { id: made.id }, select: STARTED });
      } catch (error) {
        // Written by another worker handling the same event: its key is taken, or its files are already the session's.
        if (error instanceof HttpException || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) {
          session = await this.prisma.session.findFirst({ where: { id: sessionId, ownerId: app.ownerId }, select: STARTED });
        }
        if (!session) {
          if (!(error instanceof HttpException)) throw error;
          await this.attachments.discard(app, message, null);
          this.logger.log(`feishu app ${app.appId}: a session was not started (${error.getStatus()})`);
          await this.owner.replyTo(app, message.messageId, replies.notStarted(refusalWords(error, locale)));
          return;
        }
      }
    }
    const opened = session;
    await withTransactionRetry(this.prisma, async (tx) => {
      if (await this.registerChain(tx, app, message.chatId, message.messageId, opened.id)) {
        await this.recordActivity(tx, actor, 'feishu.session.created', { sessionId: opened.id, workspaceId: workspace.id });
      }
    }, loggedRetry(this.logger, 'feishuDirect.start'));
    this.logger.log(`feishu app ${app.appId}: session ${opened.id} started from a direct message`);
    // Keyed on the message alone, not the words: the title may have been renamed before a second handling.
    await this.receipt(app, message, replies.started(opened.title));
  }

  /** No default workspace: a card to choose one, or how to make one. */
  private async offerWorkspaces(app: FeishuDirectApp, eventId: string, message: DirectMessage, locale: UiLanguage): Promise<void> {
    const workspaces = await this.prisma.workspace.findMany({
      where: { ownerId: app.ownerId, ...VISIBLE_WORKSPACE, enabled: true },
      // The order the workspace list shows them in (workspaces.service.ts).
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
      take: DIRECT_CARD_MAX_ENTRIES,
      select: { id: true, name: true },
    });
    if (workspaces.length === 0) {
      await this.owner.replyTo(app, message.messageId, feishuDirectReplies(locale).noWorkspace);
      return;
    }
    await this.replyCard(app, message.messageId, 'workspace-picker', renderWorkspacePickerCard(workspaces, locale, eventId));
  }

  /**
   * `status`: the sessions waiting on the owner, or in a team on the member asking, the owner items in them, each with
   * Open in Orbit. A card that member answers in a session hidden from them is listed by itself, as its alert names it,
   * and opens Orbit rather than the session.
   */
  private async status(app: FeishuDirectApp, actor: FeishuActor, message: DirectMessage, locale: UiLanguage): Promise<void> {
    const viewer = feishuViewerOf(actor);
    const ids = await this.push.needsYouSessions(viewer);
    const [sessions, decisions] = await Promise.all([
      this.prisma.session.findMany({ where: { id: { in: ids }, ownerId: app.ownerId }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], select: { id: true, title: true } }),
      readOwnerDecisionsBySession(this.prisma, viewer, { sessionIds: ids }),
    ]);
    const requestIds = [...new Set(sessions.flatMap((s) => (decisions.get(s.id)?.ownerRequests ?? []).map((r) => r.ownerRequestId)))];
    const requestDetails = requestIds.length > 0
      ? new Map(
          (await this.prisma.ownerRequest.findMany({
            where: { id: { in: requestIds }, ownerId: app.ownerId },
            select: { id: true, kind: true, title: true, payload: true, browserSite: true, repoUrlNorm: true },
          })).map((r) => [r.id, r]),
        )
      : new Map();
    const listed = new Set(sessions.map((s) => s.id));
    const unseen = await this.push.unseenCards(app.ownerId, actor.actorId, ids.filter((id) => !listed.has(id)), locale);
    const { t } = uiTranslator(locale);
    const entries = sessions.map((s) => ({
      title: s.title,
      ownerItems: [
        ...(decisions.get(s.id)?.ownerItems ?? []).map((item) => item.title),
        ...(decisions.get(s.id)?.ownerRequests ?? []).map((request) => {
          const detail = requestDetails.get(request.ownerRequestId);
          return ownerRequestDisplayTitle(detail ?? { kind: request.kind, title: request.title }, t);
        }),
        ...(decisions.get(s.id)?.taskMoves ?? []).map((group) => `${taskMovesRowWord(group.count)}: ${group.title}`),
      ],
      url: orbitUrl({ sessionId: s.id }),
    }));
    entries.push(...unseen.map(({ title, body }) => ({ title, ownerItems: [body], url: orbitUrl() })));
    await this.replyCard(app, message.messageId, 'status', renderStatusCard(entries, app.showOrbit, locale));
  }

  /**
   * Make the chain `(chatId, root)` session S's, spoken in now. True when this wrote the chain; a chain already S's is
   * only stamped. A chain is one session's: one another session holds is left as it is.
   */
  private async registerChain(tx: Prisma.TransactionClient, app: FeishuDirectApp, chatId: string, root: string, sessionId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ inserted: boolean }>>`
      INSERT INTO "feishu_thread" ("id", "owner_id", "app_id", "chat_id", "root_message_id", "session_id")
      VALUES (${feishuDerivedUuid('feishu-thread', app.appId, chatId, root)}::uuid, ${app.ownerId}::uuid, ${app.appId}, ${chatId}, ${root}, ${sessionId}::uuid)
      ON CONFLICT ("app_id", "chat_id", "root_message_id") DO UPDATE
        SET "last_spoken_at" = now(), "updated_at" = now()
        WHERE "feishu_thread"."session_id" = EXCLUDED."session_id"
      RETURNING (xmax = 0) AS "inserted"`;
    return rows[0]?.inserted === true;
  }

  /** The record that this was done from Feishu, by whom, on which message (§7.2). */
  private async recordActivity(tx: Prisma.TransactionClient, actor: FeishuActor, type: string, payload: Json): Promise<void> {
    const { appId, openId, messageId } = actor.credential;
    await tx.activity.create({
      data: { actorId: actor.actorId, type, payload: { ...payload, appId, openId, messageId: messageId ?? null } as Prisma.InputJsonValue, credentialKind: 'FEISHU' },
    });
  }

  /**
   * The same record for an act that leaves nothing else behind (a request refused for a limit): its id is derived from
   * the app and the message, so the same event handled again records it once.
   */
  private async recordActivityOnce(tx: Prisma.TransactionClient, actor: FeishuActor, type: string, payload: Json): Promise<void> {
    const { appId, openId, messageId } = actor.credential;
    await tx.activity.createMany({
      data: [{
        id: feishuDerivedUuid('feishu-activity', type, appId, messageId ?? ''),
        actorId: actor.actorId, type, payload: { ...payload, appId, openId, messageId: messageId ?? null } as Prisma.InputJsonValue, credentialKind: 'FEISHU',
      }],
      skipDuplicates: true,
    });
  }

  /** The receipt of a session started from, or switched to by, `message`: a thread started on it is the session's too. */
  private async receipt(app: FeishuDirectApp, message: DirectMessage, words: string): Promise<void> {
    const receiptId = await this.replyText(app, message.messageId, 'started', words);
    if (receiptId) await registerBotMessage(this.prisma, { appId: app.appId, chatId: message.chatId, rootMessageId: message.messageId }, receiptId);
  }

  /** Answers with the id of the message sent; null when Feishu did not take it. */
  private async replyText(app: FeishuDirectApp, messageId: string, purpose: string, words: string): Promise<string | null> {
    const credentials = credentialsOf(app);
    if (!credentials) return null;
    const result = await this.outbound.reply(credentials, messageId, { msgType: 'text', content: { text: words } }, {
      uuid: feishuDedupeUuid('direct-reply', app.appId, messageId, purpose),
    });
    if (!result.ok) {
      this.logger.warn(`feishu app ${app.appId}: a reply was not delivered (code ${result.feishuCode ?? result.status})`);
      return null;
    }
    return result.messageId;
  }

  private async replyCard(app: FeishuDirectApp, messageId: string, purpose: string, card: FeishuDirectCard): Promise<void> {
    const credentials = credentialsOf(app);
    if (!credentials) return;
    const result = await this.outbound.reply(credentials, messageId, { msgType: 'interactive', content: card }, {
      uuid: feishuDedupeUuid('direct-card', app.appId, messageId, purpose),
    });
    if (!result.ok) this.logger.warn(`feishu app ${app.appId}: a card reply was not delivered (code ${result.feishuCode ?? result.status})`);
  }
}
