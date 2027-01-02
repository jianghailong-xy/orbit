import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { TranslationLanguage } from '@orbit/shared';
import type { AuthCredential } from '../common/current-user.decorator';
import { isReleased } from '../common/session-release';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { feishuDerivedUuid as derivedUuid } from '../feishu/feishu-derived-uuid';
import { refusalWords } from '../feishu/feishu-direct.service';
import { groupReason } from '../feishu/feishu-group.service';
import { PrismaService } from '../prisma/prisma.service';
import { openingTurnId } from '../sessions/orbit-authored-turn';
import { ownerWordsForAgent } from '../sessions/reply-translation';
import { SessionNotSendable, SessionsService } from '../sessions/sessions.service';
import { isSlashCommand, translationLanguages } from '../sessions/turn-translation';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { DingTalkClient, describeFailure, mayHaveArrived } from './dingtalk-client';
import { DINGTALK_GROUP_REPLIES, DingTalkGroupService, NEW_GROUP, NEW_SESSION, newSessionWorkspace } from './dingtalk-group.service';
import { DingTalkImages } from './dingtalk-images';
import { POWER_COMMAND, SWITCH_SESSION, linkedSession } from '../sessions/switch-command';
import { DingTalkOwnerService, DINGTALK_OWNER_REPLIES } from './dingtalk-owner.service';
import { DingTalkOutboxService } from './dingtalk-outbox';
import { DingTalkProgress } from './dingtalk-progress';
import type { InboundMessage } from './dingtalk-protocol';
import { newSessionModelOf } from './dingtalk-session-model';

/** What the bot answers in the chat. English, as every word the bot sends (CLAUDE.md §5). */
export const DINGTALK_DIRECT_REPLIES = {
  unsupported: 'Orbit reads text and images only for now, so this one was not sent to any session.',
  newUsage: 'Write your message after /new, for example: /new Check why the build is slow.',
  /** Said by webhook, as plain text: the angle brackets and the line breaks arrive as written. */
  help: [
    'What you can send here (text and pictures only for now):',
    '- A message continues the current session, or starts a new one when there is none or it is unclear which one you mean.',
    "- Quote one of this bot's replies to continue that session.",
    '- /new <message> starts a new session.',
    '- /switch <session link> makes that session the current one. Your next message continues it.',
    '- /group [name] makes a DingTalk group for the current session, or for the one you quote.',
    '- /help shows this message.',
  ].join('\n'),
  /** `/off` and `/on`, which are a group's. */
  power: 'Nothing was changed. /off and /on work in a group: send them there, with an @mention of the bot.',
  switchUsage: 'Write the link of an Orbit session after /switch, for example: /switch https://orbit.example/sessions/… Copy it from the session in Orbit.',
  switchUnknown: "I can't find that session among yours, or it is in Trash or private to someone in your team, so nothing was switched.",
  switchFollowed: 'A DingTalk group follows that session, so nothing was switched. Mention the bot in that group to continue it.',
  /** Sent as `started` is, so a quote of it continues the session too. */
  switched: 'Switched to this session. Your next message here continues it. If another session posts here first, quote this message instead.',
  /** Rule 2: the quote names nothing Orbit sent here with an id. */
  unknownQuote:
    "I can't tell which session the quoted message belongs to, so nothing was sent. Quote one of this bot's replies, not a message of your own, or use /new followed by your message to start a new session.",
  noWorkspace: 'You have no workspace in Orbit yet. Create one in Orbit, then send your message again.',
  chooseWorkspace:
    'Choose the default workspace for new sessions in Orbit (Settings → Integrations → DingTalk), then send your message again.',
  /** Sent through the outbox, not said by webhook: a quote of it continues its session. */
  started: "Started a new session. I'll reply here when it's done.",
  notStarted: (why: string) => `The session was not started: ${why}.`,
  notSent: (why: string) => `Your message was not sent: ${why}.`,
} as const;

/** What `start` reads of the session it made. */
const STARTED = { workspaceId: true } as const;

/** A post this shortly before a message was sent may not have been seen by whoever was writing it (§5, rule 4). */
const JUST_POSTED_MS = 5_000;

/** The app as a message is routed with. */
export interface DingTalkDirectApp {
  /** The dingtalk_app row's id. */
  id: string;
  ownerId: string;
  clientId: string;
  ownerStaffId: string | null;
  ownerCorpId: string | null;
  ownerConversationId: string | null;
  defaultWorkspaceId: string | null;
  /** What its sessions run on (`newSessionModelOf`). */
  defaultEngine: string | null;
  defaultProvider: string | null;
  defaultModel: string | null;
  /** "Show replies as they are written" (DingTalkProgress). */
  liveReplies: boolean;
}

/** A message of the inbox, read. */
export interface DingTalkDirectMessage extends InboundMessage {
  /** By this server's clock at the latest (DingTalkRouter). */
  createAt: Date;
  /** The inbox row's id. */
  id: string;
  msgId: string;
  /** Whether the inbox gives the message up when this handling of it fails. */
  lastAttempt: boolean;
  /** Who acts, and through which app: what every action records. */
  credential: Extract<AuthCredential, { kind: 'DINGTALK' }>;
}

/** What a message comes to, as the inbox row keeps it (`decision`, `session_id`, `answer`; migration 2440). */
export interface DingTalkPlan {
  decision: 'START' | 'CURRENT' | 'QUOTED' | 'GROUP' | 'CONNECT' | 'ANSWER' | 'NONE';
  sessionId: string | null;
  answer: string | null;
}
type Plan = DingTalkPlan;
type Chat = 'DIRECT' | 'GROUP';

const answerWith = (answer: string): Plan => ({ decision: 'ANSWER', sessionId: null, answer });
/** Why a message was refused, as its chat may read it: a group is told nothing of Orbit. */
const whyNot = (error: HttpException, chat: Chat): string => (chat === 'GROUP' ? groupReason(refusalWords(error)) : refusalWords(error));

/** An answer a ban on this server's address held back: all that is left of its message, and nothing can say it before `until`. */
export class DingTalkAnswerHeldBack extends Error {
  constructor(reason: string, readonly until: Date) {
    super(reason);
  }
}

/** The id of the session a message starts, derived so that the same message names the same one. */
export function dingtalkSessionId(appId: string, msgId: string): string {
  return derivedUuid('dingtalk-session', appId, msgId);
}

/** The clientTurnId of the turn a message writes. Prefixed for the reason feishuTurnKey's is: these are a person's words. */
export function dingtalkTurnKey(appId: string, msgId: string): string {
  return `dingtalk:${derivedUuid('dingtalk-turn', appId, msgId)}`;
}

/**
 * The owner's direct messages (docs/design/dingtalk-bot.md §4, §5), and a group's, whose decision is DingTalkGroupService's.
 *
 * A worker can die anywhere between claiming an inbox row and stamping it processed, and the row is then handled again,
 * so a message is handled in two steps:
 *
 *   1. `decide` settles what it comes to and writes that on its inbox row, in one transaction with whatever the decision
 *      itself changes (the owner bound, a code spent). Handled again, the row's decision stands, although what it was
 *      decided from has changed since: this very message made its session the current one.
 *   2. `carryOut` does it, each effect under a key derived from the message: the session's id, the turn's clientTurnId,
 *      the activity's id. An answer in the chat has no key at DingTalk, so its state is claimed on the row before the
 *      request goes out, and one that may have arrived is never sent again.
 *
 * The inbox gives out a chat's messages one at a time, in the order they came (dingtalk-inbox.service.ts), so a decision is
 * never made before the previous message's was carried out. Only a refused answer still to be said again is passed over.
 */
@Injectable()
export class DingTalkDirectService {
  private readonly logger = new Logger(DingTalkDirectService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly owner: DingTalkOwnerService,
    private readonly sessions: SessionsService,
    private readonly client: DingTalkClient,
    private readonly groups: DingTalkGroupService,
    private readonly images: DingTalkImages,
    private readonly progress: DingTalkProgress,
    private readonly outbox: DingTalkOutboxService,
  ) {}

  async handle(app: DingTalkDirectApp, message: DingTalkDirectMessage, chat: Chat): Promise<void> {
    const plan = await this.decide(app, message, chat);
    if (!plan) return;
    if (chat === 'GROUP' && plan.answer === DINGTALK_GROUP_REPLIES.off) return this.stopGroup(app, message);
    // An answer beside a session is that session's refusal, already found out: only saying it is left.
    const words = plan.answer ?? (await this.carryOut(app, message, plan, chat));
    if (words === null) return;
    if (plan.answer === null) {
      await this.prisma.$executeRaw`UPDATE "dingtalk_inbound_event" SET "answer" = ${words} WHERE "id" = ${message.id}::uuid AND "answer" IS NULL`;
    }
    await this.say(app, message, words);
  }

  /** The rest of `/off`: what the group has running is stopped, and then the group is told. Handled again once the group is on again, it does neither. */
  private async stopGroup(app: DingTalkDirectApp, message: DingTalkDirectMessage): Promise<void> {
    const ids = await this.groups.sessionsToStop(app, message.conversationId!);
    if (ids === null) return;
    const stopped = await this.sessions.stopWork(app.ownerId, ids);
    await this.outbox.settleStoppedGroup(app.id, message.conversationId!, ids);
    this.logger.log(`dingtalk app ${app.clientId}: the owner switched a group off${stopped ? '' : '; some of its work is still running'}`);
    await this.say(app, message, stopped ? DINGTALK_GROUP_REPLIES.off : DINGTALK_GROUP_REPLIES.offUnfinished);
  }

  /** The decision on the message's row, made now if there is none; null when the row is gone. */
  private async decide(app: DingTalkDirectApp, message: DingTalkDirectMessage, chat: Chat): Promise<Plan | null> {
    return withTransactionRetry(this.prisma, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ decision: Plan['decision'] | null; sessionId: string | null; answer: string | null }>>`
        SELECT "decision", "session_id" AS "sessionId", "answer" FROM "dingtalk_inbound_event"
        WHERE "id" = ${message.id}::uuid FOR UPDATE`;
      if (!row) return null;
      if (row.decision !== null) return { decision: row.decision, sessionId: row.sessionId, answer: row.answer };
      const plan = chat === 'GROUP' ? await this.planGroup(tx, app, message) : await this.planDirect(tx, app, message);
      await tx.$executeRaw`
        UPDATE "dingtalk_inbound_event"
        SET "decision" = ${plan.decision}, "session_id" = ${plan.sessionId}::uuid, "answer" = ${plan.answer}
        WHERE "id" = ${message.id}::uuid`;
      return plan;
    }, loggedRetry(this.logger, 'dingtalkDirect.decide'));
  }

  private async planGroup(tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage): Promise<Plan> {
    const aboutCode = await this.owner.handleGroup(tx, app, message);
    return aboutCode === null ? this.groups.plan(tx, app, message, dingtalkSessionId(app.id, message.msgId)) : answerWith(aboutCode);
  }

  private async planDirect(tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage): Promise<Plan> {
    const { conversationId, staffId, text } = message;
    const aboutCode = await this.owner.handleDirect(tx, app, message);
    if (aboutCode !== null) return answerWith(aboutCode);
    if (app.ownerStaffId === null) return answerWith(DINGTALK_OWNER_REPLIES.noOwner);
    if (staffId === null || staffId !== app.ownerStaffId) return answerWith(DINGTALK_OWNER_REPLIES.stranger);
    if (conversationId === null) return { decision: 'NONE', sessionId: null, answer: null };
    // For an owner bound before alerts were (migration 2453), or a chat DingTalk names differently since.
    if (conversationId !== app.ownerConversationId) await tx.dingTalkApp.updateMany({ where: { id: app.id }, data: { ownerConversationId: conversationId } });
    if (text === null || (text === '' && message.images.length === 0)) return answerWith(DINGTALK_DIRECT_REPLIES.unsupported);

    // The whole message only. Under a quote or with a picture the bare word may be meant for the session; with its slash it is not.
    const word = text.toLowerCase();
    if (word === '/help' || (word === 'help' && !message.quote && message.images.length === 0)) return answerWith(DINGTALK_DIRECT_REPLIES.help);
    if (POWER_COMMAND.test(text)) return answerWith(DINGTALK_DIRECT_REPLIES.power);

    // Rule 3, before the quote's: /new says what it wants whatever it is written under.
    const fresh = NEW_SESSION.exec(text);
    if (fresh) return fresh[1]?.trim() || message.images.length > 0 ? this.planStart(tx, app, message, conversationId, staffId) : answerWith(DINGTALK_DIRECT_REPLIES.newUsage);

    const target = SWITCH_SESSION.exec(text);
    if (target) return this.planSwitch(tx, app, message, target[1] ?? '');

    const group = NEW_GROUP.test(text);
    // Rules 1 and 2.
    if (message.quote) {
      const quoted = message.quote.key === null ? null : await tx.dingTalkMessage.findFirst({
        where: { appId: app.id, conversationId, messageKey: message.quote.key }, select: { sessionId: true },
      });
      if (group) return this.groups.planNew(tx, app, quoted?.sessionId ?? null);
      return quoted
        ? { decision: 'QUOTED', sessionId: quoted.sessionId, answer: null }
        : answerWith(DINGTALK_DIRECT_REPLIES.unknownQuote);
    }

    // Rules 4 and 5.
    const current = await this.currentSession(tx, app, message, conversationId);
    if (group) return this.groups.planNew(tx, app, current?.id ?? null);
    // One that a group follows is spoken to there: here only a quote reaches it.
    if (current !== null && !(await this.followed(tx, app, current.id))) {
      // One that had ended when the owner switched to it is revived, as a quote revives one.
      return { decision: current.ended ? 'QUOTED' : 'CURRENT', sessionId: current.id, answer: null };
    }
    // No session it is surely for: a new one, never a guess among those there are.
    return this.planStart(tx, app, message, conversationId, staffId);
  }

  /** A group that is on follows the session. */
  private async followed(tx: Prisma.TransactionClient, app: DingTalkDirectApp, sessionId: string): Promise<boolean> {
    return (await tx.dingTalkChatRoute.count({ where: { appId: app.id, sessionId, enabled: true } })) > 0;
  }

  /** `/switch`: the linked session is the chat's current one from now on, as if the owner had just spoken to it. It gets no turn. */
  private async planSwitch(tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, words: string): Promise<Plan> {
    const sessionId = linkedSession(words);
    if (sessionId === null) return answerWith(DINGTALK_DIRECT_REPLIES.switchUsage);
    if (!(await this.groups.switchable(tx, app, message, sessionId))) return answerWith(DINGTALK_DIRECT_REPLIES.switchUnknown);
    if (await this.followed(tx, app, sessionId)) return answerWith(DINGTALK_DIRECT_REPLIES.switchFollowed);
    await this.spokeTo(tx, app, message, sessionId, 'DIRECT');
    await this.announce(tx, app, message, sessionId, DINGTALK_DIRECT_REPLIES.switched);
    return { decision: 'NONE', sessionId: null, answer: null };
  }

  /** The chat's current session, the one the owner spoke to last; null when it ended since, or another has posted since, so that the message may be for that one. */
  private async currentSession(
    tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, conversationId: string,
  ): Promise<{ id: string; ended: boolean } | null> {
    const current = await tx.dingTalkThread.findFirst({
      where: { appId: app.id, conversationId, lastSpokenAt: { not: null } },
      orderBy: [{ lastSpokenAt: 'desc' }, { createdAt: 'desc' }],
      select: { sessionId: true, lastSpokenAt: true },
    });
    const session = current && (await tx.session.findFirst({
      where: { id: current.sessionId, ownerId: app.ownerId, deletedAt: null }, select: { finishedAt: true },
    }));
    const spokenAt = current?.lastSpokenAt ?? null;
    const sentAt = message.createAt;
    // Ended before the owner was last heard: a message would have revived it, so they switched to it as it was.
    const ended = !!session && isReleased(session);
    if (current && spokenAt && session && (!ended || session.finishedAt! < spokenAt)) {
      // A message sent before the one the owner was last heard with was written about something older.
      const since = new Date(Math.min(spokenAt.getTime(), sentAt.getTime() - JUST_POSTED_MS));
      const others = await tx.dingTalkMessage.count({
        where: { appId: app.id, conversationId, sessionId: { not: current.sessionId }, OR: [{ postedAt: null }, { postedAt: { gt: since } }] },
      });
      if (others === 0 && sentAt >= spokenAt) return { id: current.sessionId, ended };
    }
    return null;
  }

  /** A session to start. It belongs to the chat from now on, so a turn that ends before `start` returns is still answered here. */
  private async planStart(
    tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, conversationId: string, staffId: string,
  ): Promise<Plan> {
    const sessionId = dingtalkSessionId(app.id, message.msgId);
    await tx.dingTalkThread.createMany({ data: [{ appId: app.id, conversationId, sessionId, staffId }], skipDuplicates: true });
    return { decision: 'START', sessionId, answer: null };
  }

  /** Do what was decided. Null once it is done; else what is left to say: the words of the refusal, when it cannot be. */
  private async carryOut(app: DingTalkDirectApp, message: DingTalkDirectMessage, plan: Plan, chat: Chat): Promise<string | null> {
    if (plan.decision === 'CONNECT') return this.groups.sendLink(app, message);
    if (plan.sessionId === null) return null;
    if (plan.decision === 'GROUP') return this.groups.make(app, message, plan.sessionId, NEW_GROUP.exec(message.text!)?.[1]);
    return plan.decision === 'START'
      ? this.start(app, message, plan.sessionId, chat)
      : this.continue(app, message, plan.sessionId, plan.decision === 'QUOTED' || chat === 'GROUP', chat);
  }

  private async start(app: DingTalkDirectApp, message: DingTalkDirectMessage, sessionId: string, chat: Chat): Promise<string | null> {
    const find = () => this.prisma.session.findFirst({ where: { id: sessionId, ownerId: app.ownerId }, select: STARTED });
    let session = await find();
    let createdHere = false;
    if (!session) {
      const refuse = async (words: string): Promise<string> => {
        await this.prisma.dingTalkThread.deleteMany({ where: { appId: app.id, sessionId, lastSpokenAt: null } });
        return words;
      };
      const workspace = chat === 'GROUP' ? await this.groups.placeOf(app, message) : await this.workspaceFor(app);
      if ('refusal' in workspace) return refuse(workspace.refusal);
      const text = message.text!;
      const fresh = NEW_SESSION.exec(text);
      const prompt = fresh ? (fresh[1]?.trim() ?? '') : text;
      const runsOn = newSessionModelOf(app);
      try {
        const said = await this.asSaid(app, message, prompt, chat);
        const attachmentIds = await this.images.keep(app, message, null);
        // No permissionMode in a direct chat: the account's default applies, as it does to a Feishu direct message.
        await this.sessions.create(
          app.ownerId,
          {
            workspaceId: workspace.id, prompt, attachmentIds,
            ...(workspace.permissionMode === undefined ? {} : { permissionMode: workspace.permissionMode }),
            ...(runsOn ? { engine: runsOn.engine, provider: runsOn.provider, model: runsOn.model ?? undefined } : {}),
          },
          {
            id: sessionId, credential: message.credential, openedBy: 'DINGTALK', openingSenderClient: { client: 'dingtalk' },
            ...said,
          },
        );
        createdHere = true;
        session = await find();
        if (!session) return null;
      } catch (error) {
        // Another worker handling the same message made it: its id is taken.
        if (error instanceof HttpException || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) session = await find();
        if (!session) {
          if (!(error instanceof HttpException)) throw error;
          await this.images.discard(app, message, null);
          this.logger.log(`dingtalk app ${app.clientId}: a session was not started (${error.getStatus()})`);
          return refuse(DINGTALK_DIRECT_REPLIES.notStarted(whyNot(error, chat)));
        }
      }
    }
    const { workspaceId } = session;
    const turnId = openingTurnId(sessionId);
    await withTransactionRetry(this.prisma, async (tx) => {
      await this.spokeTo(tx, app, message, sessionId, chat);
      await this.keepTurn(tx, message, turnId);
      // With live status cards on, the card itself announces the new session and evolves into its reply.
      if (!app.liveReplies) await this.announce(tx, app, message, sessionId, DINGTALK_DIRECT_REPLIES.started);
      await this.recordActivity(tx, app, message, 'dingtalk.session.created', { sessionId, workspaceId });
    }, loggedRetry(this.logger, 'dingtalkDirect.start'));
    if (createdHere) this.progress.follow(app, message, sessionId, turnId, chat);
    this.logger.log(`dingtalk app ${app.clientId}: session ${sessionId} started from a ${chat === 'GROUP' ? 'group' : 'direct'} message`);
    return null;
  }

  /** How the words are handed on: a group's as they were written and with who sent them, as Feishu's are; the owner's own translated. */
  private async asSaid(app: DingTalkDirectApp, message: DingTalkDirectMessage, words: string, chat: Chat) {
    return chat === 'GROUP' ? this.groups.senderOf(app, message) : this.translated(app, words);
  }

  /**
   * Settings › Translation, for an opening and a later message alike: the words as the agent is to read them, or nothing
   * when they go as written. Throws the refusal when they cannot be translated, before anything is written: a message
   * held as the App's is shows its hold and its Retry only in Orbit, and whoever wrote it is in DingTalk.
   */
  private async translated(app: DingTalkDirectApp, words: string): Promise<{ translated?: { content: string; from: TranslationLanguage } }> {
    const langs = await translationLanguages(this.prisma, app.ownerId);
    const translation = isSlashCommand(words) ? null : await ownerWordsForAgent(words, langs);
    return translation && langs ? { translated: { content: translation.text, from: langs.owner } } : {};
  }

  /** Where a new session starts: the workspace chosen in Settings, or the account's only one. */
  private async workspaceFor(app: DingTalkDirectApp): Promise<{ id: string; permissionMode?: undefined } | { refusal: string }> {
    const workspace = await newSessionWorkspace(this.prisma, app);
    if (!('none' in workspace)) return { id: workspace.id };
    return { refusal: workspace.none === 'NO_WORKSPACE' ? DINGTALK_DIRECT_REPLIES.noWorkspace : DINGTALK_DIRECT_REPLIES.chooseWorkspace };
  }

  /** A turn of the session. A quote, or a group that follows it, revives one that has ended, as a message from the App does (`revive`); one in Trash is refused. */
  private async continue(app: DingTalkDirectApp, message: DingTalkDirectMessage, sessionId: string, revive: boolean, chat: Chat): Promise<string | null> {
    const content = message.text!;
    const clientTurnId = dingtalkTurnKey(app.id, message.msgId);
    // Written by an earlier handling, with everything onTurnWritten adds. Looked for before the words are translated again.
    if ((await this.prisma.conversationTurn.count({ where: { sessionId, clientTurnId } })) > 0) return null;
    let turnId: string | null = null;
    try {
      const said = await this.asSaid(app, message, content, chat);
      const turn = { clientTurnId, content, attachmentIds: await this.images.keep(app, message, sessionId) };
      const opts: NonNullable<Parameters<SessionsService['resume']>[3]> = {
        ...said,
        senderClient: { client: 'dingtalk' },
        // A person's message, as at the owner's own doors: the row moves to the top of the list.
        listed: true,
        // Written with the turn, so handled again it writes nothing more.
        onTurnWritten: async (tx, written) => {
          await this.spokeTo(tx, app, message, sessionId, chat);
          await this.keepTurn(tx, message, written.id);
          await this.recordActivity(tx, app, message, 'dingtalk.session.turn', { sessionId, turnId: written.id });
          // One that joins a running turn has no reply of its own.
          turnId = written.kind === 'steer' ? null : written.id;
        },
      };
      try {
        await this.sessions.createTurn(app.ownerId, sessionId, turn, opts);
      } catch (error) {
        if (!revive || !(error instanceof SessionNotSendable)) throw error;
        await this.sessions.resume(app.ownerId, sessionId, turn, opts);
      }
      if (turnId !== null) this.progress.follow(app, message, sessionId, turnId, chat);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      await this.images.discard(app, message, sessionId);
      this.logger.log(`dingtalk app ${app.clientId}: a message was not sent to session ${sessionId} (${error.getStatus()})`);
      return DINGTALK_DIRECT_REPLIES.notSent(whyNot(error, chat));
    }
    this.logger.log(`dingtalk app ${app.clientId}: a message went to session ${sessionId} as a turn`);
    return null;
  }

  /** The session was spoken to in this chat, which makes it a direct chat's current one. Never moved back by an older message. */
  private async spokeTo(tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, sessionId: string, chat: Chat): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO "dingtalk_thread" AS t ("app_id", "conversation_id", "session_id", "staff_id", "is_group", "last_spoken_at")
      VALUES (${app.id}::uuid, ${message.conversationId}, ${sessionId}::uuid, ${message.staffId}, ${chat === 'GROUP'}::boolean, ${message.createAt}::timestamptz)
      ON CONFLICT ("app_id", "conversation_id", "session_id") DO UPDATE
        SET "last_spoken_at" = GREATEST(t."last_spoken_at", EXCLUDED."last_spoken_at"), "staff_id" = EXCLUDED."staff_id"`;
  }

  /** Tell the chat at once that its session started, or that it switched to one. Its keys are the message's, so it is said once. */
  private async announce(tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, sessionId: string, text: string): Promise<void> {
    const id = derivedUuid('dingtalk-started', app.id, message.msgId);
    await tx.dingTalkOutbox.createMany({
      data: [{ id, appId: app.id, sessionId, turnId: id, conversationId: message.conversationId!, staffId: message.staffId!, text }],
      skipDuplicates: true,
    });
  }

  /** The turn the message wrote: its answer goes to this chat, whoever speaks to the session elsewhere meanwhile (registerDingTalkReply). */
  private async keepTurn(tx: Prisma.TransactionClient, message: DingTalkDirectMessage, turnId: string): Promise<void> {
    await tx.dingTalkInboundEvent.updateMany({ where: { id: message.id }, data: { turnId } });
  }

  /** The record that this was done from DingTalk, by whom, with which message. Its id is the message's, so there is one. */
  private async recordActivity(
    tx: Prisma.TransactionClient, app: DingTalkDirectApp, message: DingTalkDirectMessage, type: string, payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.activity.createMany({
      data: [{
        id: derivedUuid('dingtalk-activity', type, app.id, message.msgId),
        actorId: app.ownerId,
        type,
        payload: { ...payload, clientId: app.clientId, staffId: message.staffId, messageId: message.msgId } as Prisma.InputJsonValue,
        credentialKind: 'DINGTALK',
      }],
      skipDuplicates: true,
    });
  }

  /**
   * One line back into the chat, through the message's sessionWebhook: it belongs to no session, so nobody needs to quote
   * it. Throws when DingTalk proved it did not take it, so the inbox tries again: after the ban, when that is why
   * (DingTalkAnswerHeldBack). Any other failure, and one the inbox does not try again, is recorded on the row, and for the
   * owner's own messages on the app, where they can see it.
   */
  private async say(app: DingTalkDirectApp, message: DingTalkDirectMessage, words: string): Promise<void> {
    const settle = async (state: 'SENT' | 'UNKNOWN' | 'FAILED') => {
      await this.prisma.$executeRaw`UPDATE "dingtalk_inbound_event" SET "answer_state" = ${state} WHERE "id" = ${message.id}::uuid`;
    };
    const tell = async (reason: string) => {
      this.logger.warn(`dingtalk app ${app.clientId}: the answer to message ${message.msgId} was not delivered for certain: ${reason}`);
      if (message.staffId === null || message.staffId !== app.ownerStaffId) return;
      await this.prisma.dingTalkApp.updateMany({ where: { id: app.id }, data: { lastError: `An answer to your message may not have arrived. ${reason}` } });
    };
    const mine = await this.prisma.$executeRaw`
      UPDATE "dingtalk_inbound_event" SET "answer_state" = 'SENDING'
      WHERE "id" = ${message.id}::uuid AND ("answer_state" IS NULL OR "answer_state" = 'FAILED')`;
    if (mine === 0) {
      // Sent, or a worker died while it was going out: whether it arrived cannot be known.
      const lost = await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "answer_state" = 'UNKNOWN' WHERE "id" = ${message.id}::uuid AND "answer_state" = 'SENDING'`;
      if (lost > 0) await tell('Orbit stopped while it was sending it.');
      return;
    }
    if (message.webhook === null) {
      await settle('FAILED');
      await tell('DingTalk gave no address to answer it at, or that address has expired.');
      return;
    }
    const result = await this.client.answerByWebhook(app.clientId, message.webhook, words);
    if (result.ok) {
      await settle('SENT');
      return;
    }
    if (mayHaveArrived(result)) {
      await settle('UNKNOWN');
      await tell(describeFailure(result));
      return;
    }
    await settle('FAILED');
    const reason = describeFailure(result);
    if (message.lastAttempt) await tell(reason);
    throw result.kind === 'banned' ? new DingTalkAnswerHeldBack(reason, result.until) : new Error(reason);
  }
}
