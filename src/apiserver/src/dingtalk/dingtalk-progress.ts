import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { type NormalizedRunEvent, RunEventType } from '@orbit/shared';
import type { Subscription } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { DingTalkAppService, readableSecret } from './dingtalk-app.service';
import { type ProgressEnd, progressCard, progressEnded, progressRedrawn } from './dingtalk-cards';
import { DingTalkClient, type DingTalkCredentials, describeFailure, mayHaveArrived } from './dingtalk-client';
import { dingtalkTiming } from './dingtalk-timing';

/** The most turns one process follows at once. */
const MAX_FOLLOWED = 50;
/** The most a card is drawn again before its end: it may cost a call of the organization's quota each time. */
const MAX_REDRAWS = 20;

/** A turn that is followed. */
interface Followed {
  /** The card's outTrackId and its dingtalk_message row. */
  id: string;
  appId: string;
  conversationId: string;
  staffId: string;
  sessionId: string;
  /** What the agent wrote since it last used a tool or began again. */
  text: string;
  end: ProgressEnd | null;
  /** Settles once `end` is known. */
  over: Promise<void>;
  /** Only the first end counts. */
  finish: (end: ProgressEnd) => void;
}

/**
 * A reply in the owner's direct chat, shown on a card while the agent writes it, when "Show replies as they are written" is
 * on (docs/design/dingtalk-images-model-streaming.md §4). The card is progress only: the reply itself goes through the outbox
 * as without it, so nothing that goes wrong here can lose, delay or repeat one. Kept in this process alone: a process
 * that stops leaves its cards as they were.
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
  ) {}

  onModuleDestroy(): void {
    for (const release of this.followed) release();
  }

  /** Show what the turn writes, from its first thought or words to its end. Called once, by the handling that wrote the turn. */
  follow(app: { id: string; liveReplies: boolean }, message: { conversationId: string | null; staffId: string | null }, sessionId: string, turnId: string): void {
    const { conversationId, staffId } = message;
    if (!app.liveReplies || conversationId === null || staffId === null || this.followed.size >= MAX_FOLLOWED) return;
    let settle!: () => void;
    const reply: Followed = {
      id: randomUUID(), appId: app.id, conversationId, staffId, sessionId, text: '', end: null,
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
    /** The words so far are a whole message: the next ones begin another. */
    let whole = true;
    let shown = false;
    /** The turn was heard of. */
    let begun = false;
    const begin = () => {
      idle.refresh();
      if (shown) return;
      shown = true;
      void this.show(reply).catch((error: unknown) => {
        this.logger.warn(`session ${sessionId}: its reply is no longer shown in DingTalk while it is written: ${error instanceof Error ? error.message : String(error)}`);
      }).finally(() => reply.finish('stopped'));
    };
    const hear = (event: NormalizedRunEvent) => {
      const payload = event.payload as { text?: unknown; parentToolUseId?: unknown; subtype?: unknown; final?: unknown };
      const own = event.turnId === turnId;
      if (own && !begun) {
        begun = true;
        // A runner sends the words only of a session it knows is watched, and one that had no runner when this began could tell
        // nobody. Now it has one, so it is told again, by a stream that opens anew. Not once the words are arriving: that stream would
        // begin with those already heard.
        if (event.type !== RunEventType.TEXT_DELTA) listen();
      }
      switch (event.type) {
        // What it thinks is not shown, and a model may keep it to itself: the text can be empty.
        case RunEventType.THINKING_DELTA:
        case RunEventType.THINKING:
          if (own && !payload.parentToolUseId) begin();
          return;
        case RunEventType.TEXT_DELTA:
          if (!own || payload.parentToolUseId || typeof payload.text !== 'string' || payload.text === '') return;
          reply.text = whole ? payload.text : reply.text + payload.text;
          whole = false;
          if (reply.text.trim() !== '') begin();
          return;
        case RunEventType.ASSISTANT:
          if (own && !payload.parentToolUseId) whole = true;
          return;
        case RunEventType.SYSTEM:
          // The turn is started over.
          if (payload.subtype === 'resumed') whole = true;
          return;
        case RunEventType.TURN_END:
          if (own) reply.finish(payload.subtype === 'success' ? 'finished' : 'stopped');
          return;
        case RunEventType.INTERRUPT:
          if (own) reply.finish('stopped');
          return;
        case RunEventType.STATUS:
          // /finalize and the reaper end a session without naming its turn.
          if (payload.final && (own || !event.turnId)) reply.finish('stopped');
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
        .then((turn) => { if (turn?.status === 'ANSWERED') reply.finish(turn.outcome === 'ANSWERED' ? 'finished' : 'stopped'); })
        .catch(() => undefined);
    });
    const release = () => {
      heard?.unsubscribe();
      updates.unsubscribe();
      clearTimeout(idle);
      clearTimeout(longest);
      this.followed.delete(release);
    };
    this.followed.add(release);
    listen();
  }

  /** The card, from the first thought or words to the end. One call at a time, so an older text never replaces a newer one. */
  private async show(reply: Followed): Promise<void> {
    const pause = (ms: number) => Promise.race([sleep(ms, undefined, { ref: false }), reply.over]);
    let drawn = reply.text;
    let app = await this.post(reply);
    // The calls of that second were needed for something else.
    while (app === 'busy') {
      await pause(this.timing.progressBaseMs);
      if (reply.end) return;
      drawn = reply.text;
      app = await this.post(reply);
    }
    if (!app) return;
    for (let redraws = 0; redraws < MAX_REDRAWS && !reply.end;) {
      await pause(Math.min(this.timing.progressBaseMs * 2 ** redraws, this.timing.progressCapMs));
      if (reply.end || reply.text === drawn || reply.text.trim() === '') continue;
      redraws++;
      drawn = reply.text;
      // Not tried again when it is refused: the next one has all the words.
      const result = await this.client.redrawCard(app, reply.id, `progress-${redraws}`, progressRedrawn(drawn));
      if (result.ok) await this.prisma.dingTalkMessage.updateMany({ where: { id: reply.id }, data: { postedAt: new Date() } });
      else if (result.kind === 'quota' || result.kind === 'banned') break;
    }
    await reply.over;
    const result = await this.client.finishCard(app, reply.id, 'end', progressEnded(reply.end!, reply.text));
    if (!result.ok) this.logger.warn(`dingtalk app ${app.clientId}: the card of a reply of session ${reply.sessionId} was not drawn as ended (${describeFailure(result)})`);
  }

  /** Send the card; `busy` when it had no turn to call DingTalk, and null when there is no card, for a reason that is no trouble to the reply. */
  private async post(reply: Followed): Promise<DingTalkCredentials | 'busy' | null> {
    const { id, appId, conversationId, staffId, sessionId } = reply;
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { id: appId },
      select: { ownerId: true, clientId: true, clientSecretEnc: true, robotCode: true, enabled: true, ownerStaffId: true, quotaExceededAt: true, liveReplies: true },
    });
    const clientSecret = app && readableSecret(app.clientSecretEnc);
    if (!app || !clientSecret || !app.enabled || !app.liveReplies || app.quotaExceededAt || app.ownerStaffId !== staffId || !(await this.apps.allowed())) return null;
    const session = await this.prisma.session.findFirst({ where: { id: sessionId, ownerId: app.ownerId }, select: { title: true } });
    if (!session) return null;
    // Counted as the session's message in the chat before it is there, and never as one under way: a process that stopped
    // then would leave the chat without a current session (DingTalkDirectService.currentSession).
    await this.prisma.dingTalkMessage.create({ data: { id, appId, conversationId, sessionId, postedAt: new Date() } });
    const sender = { clientId: app.clientId, clientSecret, robotCode: app.robotCode };
    const result = await this.client.sendCard(sender, staffId, { outTrackId: id, quiet: true, ...progressCard(session.title ?? '', reply.text) });
    if (result.ok) {
      await this.prisma.dingTalkMessage.updateMany({ where: { id }, data: { messageKey: result.messageKey } });
      return sender;
    }
    if (!mayHaveArrived(result)) await this.prisma.dingTalkMessage.deleteMany({ where: { id } });
    if (result.kind === 'busy') return 'busy';
    this.logger.warn(`dingtalk app ${app.clientId}: a reply of session ${sessionId} may not be shown while it is written (${describeFailure(result)})`);
    return mayHaveArrived(result) ? sender : null;
  }
}
