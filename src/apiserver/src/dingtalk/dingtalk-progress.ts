import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { type NormalizedRunEvent, RunEventType, type UiLanguage } from '@orbit/shared';
import type { Subscription } from 'rxjs';
import { feishuDerivedUuid as derivedUuid } from '../feishu/feishu-derived-uuid';
import { PrismaService } from '../prisma/prisma.service';
import { orbitUrl } from '../push/feishu-transport';
import { RealtimeService } from '../realtime/realtime.service';
import { DingTalkAppService, readableSecret } from './dingtalk-app.service';
import {
  classifyToolStep, describeLiveStatus, type DingTalkStepKind, type LiveFallbackEnd, type LiveTurnStatus,
  liveFallbackEnded, liveStatusCard, liveStatusRedrawn,
} from './dingtalk-cards';
import { DingTalkClient, type DingTalkCredentials, describeFailure, mayHaveArrived } from './dingtalk-client';
import { resolveDingTalkLocale } from './dingtalk-locale';
import { DingTalkOutboxService, liveCardId } from './dingtalk-outbox';
import { GROUP_GONE_CODES } from './dingtalk-protocol';
import { dingtalkTiming } from './dingtalk-timing';

/** The most turns one process follows at once. */
const MAX_FOLLOWED = 50;
/** The most a card is drawn again before its end: it may cost a call of the organization's quota each time. */
const MAX_REDRAWS = 20;

type WatchEnd = 'outbox' | 'stopped' | 'working';

/** A turn that is followed in a direct chat or a group. */
interface Followed {
  /** The dingtalk_inbound_event row's id. */
  inboundId: string;
  /** The card's outTrackId and its dingtalk_message row, derived from `inboundId`. */
  cardId: string;
  msgId: string;
  appId: string;
  conversationId: string;
  staffId: string | null;
  isGroup: boolean;
  sessionId: string;
  turnId: string;
  startedAtMs: number;
  thinkingStartedAtMs: number | null;
  thinkingAccumulatedMs: number;
  steps: Partial<Record<DingTalkStepKind, number>>;
  lastStep: DingTalkStepKind | null;
  pendingApprovals: Set<string>;
  /** At most one quiet heartbeat redraw so a long tool call shows elapsed time without burning quota. */
  heartbeatTick: number;
  /** What the agent wrote since it last used a tool or began again. */
  text: string;
  end: WatchEnd | null;
  /** Settles once `end` is known. */
  over: Promise<void>;
  /** Only the first end counts. */
  finish: (end: WatchEnd) => void;
}

type CardApp = DingTalkCredentials & { robotCode: string | null; locale: UiLanguage; url: string | null };

/**
 * Live status and reply progression in DingTalk direct chats and groups when "Show live status and replies" is on
 * (on by default, migrations 2541 and 2552).
 *
 *   1. Attaches DingTalk's thinking reaction (`2659900`) to the inbound message right away (`emotion_state = 'SET'`).
 *   2. Posts one silent AI Card (`card_state = 'LIVE'`) and redraws it with backoff as thinking, desensitized tool
 *      step counts, approval waits, and streamed words arrive.
 *   3. When the turn produces an outbox reply or failure row, `DingTalkOutboxService` finishes that same AI Card in
 *      place (`flowStatus: 'FINISH'`) and recalls the thinking reaction — leaving a single bubble in the chat. If the
 *      turn ends without an outbox row (e.g. interrupted or empty), this watcher closes the card and recalls the
 *      reaction itself.
 */
@Injectable()
export class DingTalkProgress implements OnModuleDestroy {
  private readonly logger = new Logger(DingTalkProgress.name);
  private readonly timing = dingtalkTiming();
  /** Ends what each followed turn holds. */
  private readonly followed = new Set<() => void>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly apps: DingTalkAppService,
    private readonly client: DingTalkClient,
    private readonly outbox: DingTalkOutboxService,
  ) {}

  onModuleDestroy(): void {
    for (const release of this.followed) release();
  }

  /** Follow a turn from receipt through thinking, tools, approvals and streamed text. Called once by the worker that wrote it. */
  follow(
    app: { id: string; liveReplies: boolean },
    message: { id: string; msgId: string; conversationId: string | null; staffId: string | null },
    sessionId: string,
    turnId: string,
    chat: 'DIRECT' | 'GROUP' = 'DIRECT',
  ): void {
    const { conversationId, staffId } = message;
    const isGroup = chat === 'GROUP';
    if (!app.liveReplies || conversationId === null || (!isGroup && staffId === null) || this.followed.size >= MAX_FOLLOWED) return;
    let settle!: () => void;
    const reply: Followed = {
      inboundId: message.id,
      cardId: liveCardId(message.id),
      msgId: message.msgId,
      appId: app.id,
      conversationId,
      staffId,
      isGroup,
      sessionId,
      turnId,
      startedAtMs: Date.now(),
      thinkingStartedAtMs: null,
      thinkingAccumulatedMs: 0,
      steps: {},
      lastStep: null,
      pendingApprovals: new Set(),
      heartbeatTick: 0,
      text: '',
      end: null,
      over: new Promise((resolve) => { settle = resolve; }),
      finish: (end) => {
        if (reply.end) return;
        reply.end = end;
        release();
        settle();
      },
    };
    const idle = setTimeout(() => reply.finish('working'), this.timing.progressIdleMs).unref();
    const longest = setTimeout(() => reply.finish('working'), this.timing.progressMaxMs).unref();
    const heartbeat = setTimeout(() => {
      if (!reply.end && reply.text === '') reply.heartbeatTick = 1;
    }, this.timing.progressCapMs).unref();
    /** The words so far are a whole message: the next ones begin another. */
    let whole = true;
    /** The turn was heard of. */
    let begun = false;
    const closeThinking = () => {
      if (reply.thinkingStartedAtMs !== null) {
        reply.thinkingAccumulatedMs += Math.max(0, Date.now() - reply.thinkingStartedAtMs);
        reply.thinkingStartedAtMs = null;
      }
    };
    const hear = (event: NormalizedRunEvent) => {
      const payload = event.payload as {
        id?: unknown; name?: unknown; toolName?: unknown; text?: unknown;
        parentToolUseId?: unknown; subtype?: unknown; final?: unknown;
      };
      const own = event.turnId === turnId;
      if (own && !begun) {
        begun = true;
        // A runner sends partial text only for a session it knows is watched; re-subscribe once the turn has a runner.
        if (event.type !== RunEventType.TEXT_DELTA || payload.parentToolUseId) listen();
      }
      const active = own || (begun && !event.turnId);
      switch (event.type) {
        case RunEventType.THINKING_DELTA:
        case RunEventType.THINKING:
          if (!active || payload.parentToolUseId) return;
          if (reply.thinkingStartedAtMs === null) reply.thinkingStartedAtMs = Date.now();
          if (event.type === RunEventType.THINKING) closeThinking();
          idle.refresh();
          return;
        case RunEventType.TOOL_USE: {
          if (!own || payload.parentToolUseId) return;
          closeThinking();
          const tool = typeof payload.name === 'string' ? payload.name : typeof payload.toolName === 'string' ? payload.toolName : '';
          const kind = classifyToolStep(tool);
          reply.steps[kind] = (reply.steps[kind] ?? 0) + 1;
          reply.lastStep = kind;
          idle.refresh();
          return;
        }
        case RunEventType.TOOL_RESULT:
          if (!own || payload.parentToolUseId) return;
          idle.refresh();
          return;
        case RunEventType.APPROVAL_REQUEST:
          if (!active) return;
          closeThinking();
          if (typeof payload.id === 'string' && payload.id !== '') reply.pendingApprovals.add(payload.id);
          idle.refresh();
          return;
        case RunEventType.APPROVAL_RESOLVED:
          if (typeof payload.id === 'string') reply.pendingApprovals.delete(payload.id);
          idle.refresh();
          return;
        case RunEventType.TEXT_DELTA:
          if (!own || payload.parentToolUseId || typeof payload.text !== 'string' || payload.text === '') return;
          closeThinking();
          reply.pendingApprovals.clear();
          reply.text = whole ? payload.text : reply.text + payload.text;
          whole = false;
          idle.refresh();
          return;
        case RunEventType.ASSISTANT:
          if (own && !payload.parentToolUseId) {
            closeThinking();
            whole = true;
          }
          return;
        case RunEventType.SYSTEM:
          if (payload.subtype === 'thinking_tokens' && active) {
            if (reply.thinkingStartedAtMs === null) reply.thinkingStartedAtMs = Date.now();
            idle.refresh();
            return;
          }
          // The turn is started over.
          if (payload.subtype === 'resumed') {
            closeThinking();
            reply.thinkingAccumulatedMs = 0;
            reply.steps = {};
            reply.lastStep = null;
            reply.pendingApprovals.clear();
            reply.text = '';
            whole = true;
          }
          return;
        case RunEventType.TURN_END:
          if (own) {
            closeThinking();
            reply.finish(payload.subtype === 'success' ? 'outbox' : 'stopped');
          }
          return;
        case RunEventType.INTERRUPT:
          if (own) {
            closeThinking();
            reply.finish('stopped');
          }
          return;
        case RunEventType.STATUS:
          // /finalize and the reaper end a session without naming its turn.
          if (payload.final && (own || !event.turnId)) {
            closeThinking();
            reply.finish('stopped');
          }
      }
    };
    let heard: Subscription | undefined;
    const listen = () => {
      const before = heard;
      // Before the other closes, so that the session is watched all along.
      heard = this.realtime.streamForRun(sessionId).subscribe(hear);
      before?.unsubscribe();
    };
    // Some ends announce no more than that the session changed.
    const updates = this.realtime.sessionUpdatesForRun(sessionId).subscribe(() => {
      void this.prisma.conversationTurn.findUnique({ where: { id: turnId }, select: { status: true, outcome: true } })
        .then((turn) => { if (turn?.status === 'ANSWERED') reply.finish(turn.outcome === 'ANSWERED' ? 'outbox' : 'stopped'); })
        .catch(() => undefined);
    });
    const release = () => {
      heard?.unsubscribe();
      updates.unsubscribe();
      clearTimeout(idle);
      clearTimeout(longest);
      clearTimeout(heartbeat);
      this.followed.delete(release);
    };
    this.followed.add(release);
    listen();

    void this.attachEmotion(reply).catch((error: unknown) => {
      this.logger.warn(`session ${sessionId}: could not attach DingTalk thinking emotion: ${error instanceof Error ? error.message : String(error)}`);
    });
    void this.show(reply).catch((error: unknown) => {
      this.logger.warn(`session ${sessionId}: its live status is no longer shown in DingTalk: ${error instanceof Error ? error.message : String(error)}`);
    }).finally(() => reply.finish('stopped'));
  }

  private statusOf(reply: Followed, app: Pick<CardApp, 'locale' | 'url'>): LiveTurnStatus {
    const now = Date.now();
    const thinkingMs = reply.thinkingAccumulatedMs + (reply.thinkingStartedAtMs !== null ? Math.max(0, now - reply.thinkingStartedAtMs) : 0);
    return {
      isGroup: reply.isGroup,
      locale: app.locale,
      url: app.url,
      elapsedSeconds: Math.floor(Math.max(0, now - reply.startedAtMs) / 1_000),
      thinkingSeconds: Math.floor(thinkingMs / 1_000),
      isThinking: reply.thinkingStartedAtMs !== null,
      waitingApproval: reply.pendingApprovals.size > 0,
      steps: { ...reply.steps },
      lastStep: reply.lastStep,
      text: reply.text,
    };
  }

  private fingerprintFromStatus(status: LiveTurnStatus, heartbeatTick: number): string {
    return `${status.text}\0${describeLiveStatus(status)}\0${heartbeatTick}`;
  }

  /** Semantic snapshot so redraws fire only when visible progress or streamed text actually changed. */
  private fingerprintOf(reply: Followed, app: Pick<CardApp, 'locale' | 'url'>): string {
    return this.fingerprintFromStatus(this.statusOf(reply, app), reply.heartbeatTick);
  }

  /** Best-effort thinking reaction on the user's message; skipped if the turn already settled first. */
  private async attachEmotion(reply: Followed): Promise<void> {
    const sender = await this.readSender(reply);
    if (!sender) return;
    const claimed = await this.prisma.$executeRaw`
      UPDATE "dingtalk_inbound_event" SET "emotion_state" = 'SET'
      WHERE "id" = ${reply.inboundId}::uuid AND "emotion_state" IS NULL`;
    if (claimed === 0) return;
    const result = await this.client.replyEmotion(sender, reply.conversationId, reply.msgId);
    if (!result.ok && !mayHaveArrived(result)) {
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "emotion_state" = NULL
        WHERE "id" = ${reply.inboundId}::uuid AND "emotion_state" = 'SET'`;
    }
  }

  /** The card, from receipt through tool steps and streamed words, until Outbox (or fallback stop) finishes it. */
  private async show(reply: Followed): Promise<void> {
    const pause = (ms: number) => Promise.race([sleep(ms, undefined, { ref: false }), reply.over]);
    let posted = await this.post(reply);
    while (posted === 'busy') {
      await pause(this.timing.progressBaseMs);
      if (reply.end) return;
      posted = await this.post(reply);
    }
    if (!posted) {
      await reply.over;
      await this.settleIfNoOutbox(reply, null);
      return;
    }
    const { sender: app } = posted;
    let { drawn } = posted;
    for (let redraws = 0; redraws < MAX_REDRAWS && !reply.end;) {
      await pause(Math.min(this.timing.progressBaseMs * 2 ** redraws, this.timing.progressCapMs));
      if (reply.end) break;
      const next = this.fingerprintOf(reply, app);
      if (next === drawn) continue;
      if (!(await this.isCardLive(reply.inboundId))) break;
      redraws++;
      drawn = next;
      const result = await this.client.redrawCard(app, reply.cardId, `progress-${redraws}`, liveStatusRedrawn(this.statusOf(reply, app)));
      if (result.ok) await this.prisma.dingTalkMessage.updateMany({ where: { id: reply.cardId }, data: { postedAt: new Date() } });
      else if (result.kind === 'quota' || result.kind === 'banned') break;
    }
    await reply.over;
    this.outbox.kick();
    await this.settleIfNoOutbox(reply, app);
  }

  private async isCardLive(inboundId: string): Promise<boolean> {
    const row = await this.prisma.dingTalkInboundEvent.findUnique({ where: { id: inboundId }, select: { cardState: true } });
    return row === null || row.cardState === 'LIVE';
  }

  /**
   * When a turn settles with an outbox reply or failure row, DingTalkOutboxService finishes the card in place and recalls
   * the emotion. When no outbox row arrives (interrupted turn, empty assistant output, or watcher idle timeout), close the
   * card and recall the emotion here so nothing is left hanging.
   *
   * Note: `TURN_END` arrives on the event stream BEFORE the runner posts `turn-complete` (which writes `ANSWERED` and calls
   * `registerDingTalkReply`), so when `end === 'outbox'` we wait briefly for `conversation_turn.status` to leave `IN_FLIGHT`
   * before checking whether an outbox row was registered.
   */
  private async settleIfNoOutbox(reply: Followed, app: CardApp | null): Promise<void> {
    const end = reply.end ?? 'stopped';
    if (end !== 'working') {
      const retryTurnId = derivedUuid('dingtalk-retrying', reply.sessionId, reply.turnId);
      const hasOutbox = async () => (await this.prisma.dingTalkOutbox.count({
        where: { appId: reply.appId, turnId: { in: [reply.turnId, retryTurnId] } },
      })) > 0;
      if (end === 'outbox') {
        const waitCapMs = Math.min(15_000, Math.max(300, this.timing.progressCapMs));
        for (const deadline = Date.now() + waitCapMs; Date.now() < deadline;) {
          if (await hasOutbox()) {
            this.outbox.kick();
            return;
          }
          const turn = await this.prisma.conversationTurn.findUnique({ where: { id: reply.turnId }, select: { status: true } });
          if (turn && turn.status !== 'IN_FLIGHT' && turn.status !== 'PENDING') break;
          await sleep(Math.min(100, Math.max(15, this.timing.progressBaseMs)), undefined, { ref: false });
        }
      }
      await sleep(Math.min(250, Math.max(25, this.timing.progressBaseMs * 2)), undefined, { ref: false });
      if (await hasOutbox()) {
        this.outbox.kick();
        return;
      }
    }
    const sender = app ?? (await this.readSender(reply));
    if (!sender) return;
    if (end !== 'working') {
      const recalled = await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "emotion_state" = 'CLEARED'
        WHERE "id" = ${reply.inboundId}::uuid AND "emotion_state" = 'SET'`;
      if (recalled > 0) {
        const res = await this.client.recallEmotion(sender, reply.conversationId, reply.msgId);
        if (!res.ok) this.logger.warn(`dingtalk app ${sender.clientId}: thinking emotion on ${reply.msgId} was not recalled (${describeFailure(res)})`);
      }
    }
    if (!app) return;
    const closed = await this.prisma.$executeRaw`
      UPDATE "dingtalk_inbound_event" SET "card_state" = 'FINISHED', "card_updated_at" = now()
      WHERE "id" = ${reply.inboundId}::uuid AND "card_state" IN ('LIVE', 'UNSURE')`;
    if (closed === 0) return;
    const fallbackEnd: LiveFallbackEnd = end === 'working' ? 'working' : 'stopped';
    const result = await this.client.finishCard(app, reply.cardId, 'end', liveFallbackEnded(fallbackEnd, reply.text, app.locale));
    if (!result.ok) {
      this.logger.warn(`dingtalk app ${app.clientId}: the card of session ${reply.sessionId} was not drawn as ended (${describeFailure(result)})`);
    }
  }

  private async readSender(reply: Followed): Promise<CardApp | null> {
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { id: reply.appId },
      select: {
        ownerId: true, clientId: true, clientSecretEnc: true, robotCode: true,
        enabled: true, ownerStaffId: true, quotaExceededAt: true, liveReplies: true, showOrbit: true,
      },
    });
    const clientSecret = app && readableSecret(app.clientSecretEnc);
    if (!app || !clientSecret || !app.enabled || !app.liveReplies || app.quotaExceededAt || !(await this.apps.allowed())) return null;
    if (reply.isGroup) {
      if ((await this.prisma.dingTalkChatRoute.count({ where: { appId: reply.appId, conversationId: reply.conversationId, enabled: true } })) === 0) {
        return null;
      }
    } else if (app.ownerStaffId !== reply.staffId) {
      return null;
    }
    const locale = await resolveDingTalkLocale(this.prisma, app.ownerId);
    const url = !reply.isGroup && app.showOrbit ? orbitUrl({ sessionId: reply.sessionId }) : null;
    return { clientId: app.clientId, clientSecret, robotCode: app.robotCode, locale, url };
  }

  /** Send the initial status card; `busy` when the spare limiter was full for this second, null when no card should be made. */
  private async post(reply: Followed): Promise<{ sender: CardApp; drawn: string } | 'busy' | null> {
    const sender = await this.readSender(reply);
    if (!sender) return null;
    const session = await this.prisma.session.findFirst({ where: { id: reply.sessionId }, select: { title: true } });
    if (!session) return null;
    const claimed = await this.prisma.$executeRaw`
      UPDATE "dingtalk_inbound_event" SET "card_state" = 'CREATING', "card_updated_at" = now()
      WHERE "id" = ${reply.inboundId}::uuid AND "card_state" IS NULL`;
    if (claimed === 0) return null;

    const { cardId, appId, conversationId, sessionId } = reply;
    await this.prisma.dingTalkMessage.createMany({
      data: [{ id: cardId, appId, conversationId, sessionId, postedAt: new Date() }],
      skipDuplicates: true,
    });
    const initialStatus = this.statusOf(reply, sender);
    const drawn = this.fingerprintFromStatus(initialStatus, reply.heartbeatTick);
    const target = reply.isGroup ? { groupConversationId: conversationId } : reply.staffId!;
    const result = await this.client.sendCard(sender, target, {
      outTrackId: cardId,
      quiet: true,
      ...liveStatusCard(session.title ?? '', initialStatus),
    });
    if (result.ok) {
      await this.prisma.dingTalkMessage.updateMany({ where: { id: cardId }, data: { messageKey: result.messageKey } });
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "card_state" = 'LIVE', "card_updated_at" = now()
        WHERE "id" = ${reply.inboundId}::uuid AND "card_state" = 'CREATING'`;
      this.outbox.kick();
      return { sender, drawn };
    }
    if (mayHaveArrived(result)) {
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "card_state" = 'UNSURE', "card_updated_at" = now()
        WHERE "id" = ${reply.inboundId}::uuid AND "card_state" = 'CREATING'`;
      this.outbox.kick();
      this.logger.warn(`dingtalk app ${sender.clientId}: whether the live card of session ${sessionId} arrived is unknown (${describeFailure(result)})`);
      return { sender, drawn };
    }
    await this.prisma.dingTalkMessage.deleteMany({ where: { id: cardId } });
    if (result.kind === 'busy') {
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "card_state" = NULL, "card_updated_at" = NULL
        WHERE "id" = ${reply.inboundId}::uuid AND "card_state" = 'CREATING'`;
      return 'busy';
    }
    if (reply.isGroup && result.kind === 'refused' && GROUP_GONE_CODES.has(result.code)) {
      await this.prisma.dingTalkChatRoute.updateMany({
        where: { appId, conversationId, enabled: true },
        data: { enabled: false, disabledReason: 'BOT_REMOVED' },
      });
    }
    await this.prisma.$executeRaw`
      UPDATE "dingtalk_inbound_event" SET "card_state" = 'NONE', "card_updated_at" = now()
      WHERE "id" = ${reply.inboundId}::uuid AND "card_state" = 'CREATING'`;
    this.outbox.kick();
    this.logger.warn(`dingtalk app ${sender.clientId}: live card of session ${sessionId} was not created (${describeFailure(result)})`);
    return null;
  }
}
