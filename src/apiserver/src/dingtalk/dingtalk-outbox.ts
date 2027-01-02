import { randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { UiLanguage } from '@orbit/shared';
import { startedByLine } from '../feishu/cards/feishu-cards';
import { feishuDerivedUuid as derivedUuid } from '../feishu/feishu-derived-uuid';
import { PrismaService } from '../prisma/prisma.service';
import { orbitUrl } from '../push/feishu-transport';
import { DingTalkAppService, readableSecret } from './dingtalk-app.service';
import { MAX_FINAL_CARD_BYTES, approvalCard, approvalOutcome, liveFallbackEnded, liveFinalCard, noteCard } from './dingtalk-cards';
import { DingTalkClient, type DingTalkCredentials, describeFailure, mayHaveArrived } from './dingtalk-client';
import { resolveDingTalkLocale } from './dingtalk-locale';
import { GROUP_GONE_CODES } from './dingtalk-protocol';
import { DingTalkPool } from './dingtalk-pool';
import { backoffMs, dingtalkTiming, type DingTalkTiming } from './dingtalk-timing';

/** Sends of one message that DingTalk refuses before it is given up on, and tries to draw a card as settled. */
export const DINGTALK_OUTBOX_MAX_ATTEMPTS = 12;

/** The alert_key of the notice that a group began to use the bot, before the group's id. It is sent with alerts off too: the owner was not asked. */
export const GROUP_OPENED_KEY = 'group-opened-';

/** Deterministic outTrackId and dingtalk_message.id of an inbound event's live progress/reply card. */
export const liveCardId = (inboundEventId: string): string => derivedUuid('dingtalk-live-card', inboundEventId);

/** How long a `CREATING` card claim may wait before another worker treats the crashed creator as `UNSURE`. */
const CARD_CREATING_LEASE_MS = 20_000;

/** Messages this process sends at once. */
const AT_ONCE = 20;

/** The most of a reply that is sent. DingTalk refuses a message over its limit whole, and the rest is in Orbit. */
const MAX_REPLY_BYTES = 15_000;

/** A claimed row's columns. */
const CLAIMED = Prisma.sql`o."id", o."app_id" AS "appId", o."session_id" AS "sessionId", o."turn_id" AS "turnId",
  o."conversation_id" AS "conversationId", o."staff_id" AS "staffId", o."title", o."url", o."alert_key" AS "alertKey",
  o."approval_id" AS "approvalId", o."text", o."attempts",
  EXISTS (
    SELECT 1 FROM "dingtalk_thread" AS g
    WHERE g."app_id" = o."app_id" AND g."conversation_id" = o."conversation_id" AND g."session_id" = o."session_id" AND g."is_group"
  ) AS "isGroup"`;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

interface ClaimedRow {
  id: string;
  appId: string;
  /** Null for an alert that is about no session. */
  sessionId: string | null;
  /** Set on a turn's reply or failure row; equal to `id` on synthetic announcements (`started`, `switched`). */
  turnId: string | null;
  /** Null when the owner's chat was not known: nothing then finds the session by a quote. */
  conversationId: string | null;
  staffId: string;
  /** An alert's own; null for a reply and a card. */
  title: string | null;
  url: string | null;
  alertKey: string | null;
  /** A card's. */
  approvalId: string | null;
  text: string;
  attempts: number;
  /** A reply for a group, not for the owner. */
  isGroup: boolean;
  /** A card in the chat whose approval no longer waits: it is drawn once more, not sent. */
  settles?: true;
}

interface InboundTurnRow {
  id: string;
  msgId: string;
  turnId: string | null;
  emotionState: string | null;
  cardState: string | null;
  cardUpdatedAt: Date | null;
  payload: Prisma.JsonValue;
}

const conversationOfPayload = (payload: Prisma.JsonValue): string | null => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const v = (payload as Record<string, unknown>).conversationId;
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
};

const plainTitle = (heading: string): string => heading.replace(/[\s*#`]+/g, ' ').trim();
/** Cut between characters: a cut inside one decodes to the replacement character, which goes. */
const cutTo = (words: string, bytes: number, note: string): string =>
  `${Buffer.from(words).subarray(0, bytes).toString('utf8').replace(/\uFFFD$/, '')}${note}`;

/** A reply or an alert as DingTalk shows it: whose it is, since sessions share the chat; the words; and the way to it in Orbit, unless `url` is null. */
export function renderMessage(heading: string, text: string, url: string | null): { msgKey: string; msgParam: Record<string, unknown> } {
  const title = plainTitle(heading) || 'Orbit';
  let words = text.trim();
  if (Buffer.byteLength(words) > MAX_REPLY_BYTES) words = cutTo(words, MAX_REPLY_BYTES, '\n\n… (cut short: the rest is in Orbit)');
  return { msgKey: 'sampleMarkdown', msgParam: { title, text: `**${title}**\n\n${words}${url === null ? '' : `\n\n[Open in Orbit](${url})`}` } };
}

/** The most a group message takes, title and Markdown together (`development/the-robot-sends-a-group-message`). */
const MAX_GROUP_PARAM_BYTES = 15_000;
const CUT_SHORT = '\n\n… (cut short)';

/** A reply as a group sees it: with no link, which would open for the owner alone, and without a word of Orbit. */
export function renderGroupMessage(heading: string, text: string): { msgKey: string; msgParam: Record<string, unknown> } {
  const title = plainTitle(heading) || 'Reply';
  const paramOf = (words: string) => ({ title, text: `**${title}**\n\n${words}` });
  let param = paramOf(text.trim());
  // Measured as JSON, where a quote or a line break takes two bytes.
  for (let bytes = MAX_GROUP_PARAM_BYTES; Buffer.byteLength(JSON.stringify(param)) > MAX_GROUP_PARAM_BYTES; bytes = Math.floor(bytes * 0.9)) {
    param = paramOf(cutTo(text.trim(), bytes, CUT_SHORT));
  }
  return { msgKey: 'sampleMarkdown', msgParam: param };
}

/**
 * The outbox's worker (docs/design/dingtalk-bot.md §6, `dingtalk_outbox`, migrations 2440, 2453 and 2552), on every replica:
 * it claims due rows, a session's in order, and delivers each:
 *
 *   - When an inbound DingTalk turn already has a live AI Card (`card_state` LIVE or UNSURE on `dingtalk_inbound_event`),
 *     draws the finished reply (or failure notice) directly onto that card (`finishCard`, idempotent by `outUpdateId`) and
 *     recalls any thinking reaction (`emotion/recall`) — leaving a single bubble in the chat. If the reply exceeds
 *     `MAX_FINAL_CARD_BYTES` or DingTalk refuses the card update permanently (e.g. `cardNotExist`), closes/clears the card
 *     and falls back seamlessly to a plain send.
 *   - Otherwise sends a plain message (`sendToUser` / `sendToGroup`), or an approval card, and recalls any thinking reaction.
 */
@Injectable()
export class DingTalkOutboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DingTalkOutboxService.name);
  private readonly timing: DingTalkTiming = dingtalkTiming();
  private pollTimer?: ReturnType<typeof setInterval>;
  private readonly pool = new DingTalkPool<ClaimedRow>(
    AT_ONCE, (limit) => this.claim(limit), (row) => this.send(row),
    (error) => this.logger.warn(`the outbox worker failed and tries again: ${messageOf(error)}`),
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: DingTalkAppService,
    private readonly client: DingTalkClient,
  ) {}

  onApplicationBootstrap(): void {
    this.pollTimer = setInterval(() => this.pool.kick(), this.timing.outboxPollMs);
    this.pollTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.pollTimer);
    await this.pool.stop();
  }

  /** There may be something to do now. */
  kick(): void {
    this.pool.kick();
  }

  /**
   * When `@bot /off` stops a group's running sessions, recall any active thinking emotions and mark any live progress cards
   * in that group as stopped so nothing stays hanging after the group is switched off.
   */
  async settleStoppedGroup(appId: string, conversationId: string, sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { id: appId },
      select: { ownerId: true, clientId: true, clientSecretEnc: true, robotCode: true },
    });
    const clientSecret = app && readableSecret(app.clientSecretEnc);
    if (!app || !clientSecret) return;
    const sender = { clientId: app.clientId, clientSecret, robotCode: app.robotCode };
    const locale = await resolveDingTalkLocale(this.prisma, app.ownerId);
    const events = await this.prisma.dingTalkInboundEvent.findMany({
      where: {
        appId,
        sessionId: { in: sessionIds },
        OR: [{ emotionState: 'SET' }, { cardState: { in: ['LIVE', 'UNSURE'] } }],
      },
      select: { id: true, msgId: true, emotionState: true, cardState: true, payload: true },
    });
    for (const ev of events) {
      if (conversationOfPayload(ev.payload) !== conversationId) continue;
      await this.recallOneEmotion(sender, ev.id, conversationId, ev.msgId);
      if (ev.cardState === 'LIVE' || ev.cardState === 'UNSURE') {
        const closed = await this.prisma.$executeRaw`
          UPDATE "dingtalk_inbound_event" SET "card_state" = 'FINISHED', "card_updated_at" = now()
          WHERE "id" = ${ev.id}::uuid AND "card_state" IN ('LIVE', 'UNSURE')`;
        if (closed > 0) {
          await this.client.finishCard(sender, liveCardId(ev.id), 'stopped', liveFallbackEnded('stopped', '', locale));
        }
      }
    }
  }

  /**
   * When a session reaches a final settlement without producing an outbox reply or failure row (e.g. interrupted after a
   * server restart lost its in-memory watcher), close any open live card and recall any active thinking emotion.
   */
  async settleFinalizedSession(sessionId: string): Promise<void> {
    const events = await this.prisma.dingTalkInboundEvent.findMany({
      where: {
        sessionId,
        OR: [{ emotionState: 'SET' }, { cardState: { in: ['LIVE', 'UNSURE'] } }],
      },
      select: { id: true, appId: true, msgId: true, turnId: true, emotionState: true, cardState: true, payload: true },
    });
    for (const ev of events) {
      if (ev.turnId !== null) {
        const retryTurnId = derivedUuid('dingtalk-retrying', sessionId, ev.turnId);
        const queued = await this.prisma.dingTalkOutbox.count({
          where: { appId: ev.appId, turnId: { in: [ev.turnId, retryTurnId] } },
        });
        if (queued > 0) continue;
      }
      const app = await this.prisma.dingTalkApp.findUnique({
        where: { id: ev.appId },
        select: { ownerId: true, clientId: true, clientSecretEnc: true, robotCode: true },
      });
      const clientSecret = app && readableSecret(app.clientSecretEnc);
      if (!app || !clientSecret) continue;
      const sender = { clientId: app.clientId, clientSecret, robotCode: app.robotCode };
      const chat = conversationOfPayload(ev.payload);
      await this.recallOneEmotion(sender, ev.id, chat, ev.msgId);
      if (ev.cardState === 'LIVE' || ev.cardState === 'UNSURE') {
        const closed = await this.prisma.$executeRaw`
          UPDATE "dingtalk_inbound_event" SET "card_state" = 'FINISHED', "card_updated_at" = now()
          WHERE "id" = ${ev.id}::uuid AND "card_state" IN ('LIVE', 'UNSURE')`;
        if (closed > 0) {
          const locale = await resolveDingTalkLocale(this.prisma, app.ownerId);
          await this.client.finishCard(sender, liveCardId(ev.id), 'stopped', liveFallbackEnded('stopped', '', locale));
        }
      }
    }
  }

  /** Rows a worker died with: the request may have gone out, so they are not sent again. */
  private async settleAbandoned(): Promise<void> {
    const count = await this.prisma.$executeRaw`
      WITH abandoned AS (
        UPDATE "dingtalk_outbox"
        SET "status" = 'UNKNOWN', "last_error" = 'Orbit stopped while it was sending this', "updated_at" = now()
        WHERE "status" = 'SENDING' AND "due_at" <= now()
        RETURNING "id"
      )
      UPDATE "dingtalk_message" AS m SET "posted_at" = now() FROM abandoned WHERE m."id" = abandoned."id" AND m."posted_at" IS NULL`;
    if (count > 0) this.logger.warn(`${count} DingTalk messages were being sent when a worker stopped; whether they arrived is not known`);
  }

  private async claim(limit: number): Promise<ClaimedRow[]> {
    await this.settleAbandoned();
    const due = await this.claimDue(limit);
    const settled = due.length < limit ? await this.claimSettled(limit - due.length) : [];
    return [...due, ...settled.map((row) => ({ ...row, settles: true as const }))];
  }

  /** Claim up to `limit` cards in the chat whose approval no longer waits. The claim is their next try's time: drawing one twice is drawing it once. */
  private async claimSettled(limit: number): Promise<ClaimedRow[]> {
    return this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE "dingtalk_outbox" AS o
      SET "attempts" = o."attempts" + 1, "due_at" = now() + ${this.timing.outboxLeaseMs}::int * interval '1 millisecond'
      FROM (
        SELECT d."id" FROM "dingtalk_outbox" AS d JOIN "dingtalk_app" AS a ON a."id" = d."app_id"
        WHERE d."approval_id" IS NOT NULL AND d."closed_at" IS NULL AND d."status" IN ('SENT', 'UNKNOWN') AND d."due_at" <= now()
          AND (a."quota_exceeded_at" IS NULL OR a."quota_exceeded_at" <= now() - ${this.timing.quotaProbeMs}::int * interval '1 millisecond')
          AND NOT EXISTS (SELECT 1 FROM "approval" AS x WHERE x."id" = d."approval_id" AND x."status" = 'PENDING')
        ORDER BY d."due_at", d."id"
        LIMIT ${limit}
        FOR UPDATE OF d SKIP LOCKED
      ) AS due
      WHERE o."id" = due."id"
      RETURNING ${CLAIMED}`;
  }

  /** Claim up to `limit` due rows, each the first of its session's still to go. */
  private async claimDue(limit: number): Promise<ClaimedRow[]> {
    return this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE "dingtalk_outbox" AS o
      SET "status" = 'SENDING',
          "attempts" = o."attempts" + 1,
          "due_at" = now() + ${this.timing.outboxLeaseMs}::int * interval '1 millisecond',
          "updated_at" = now()
      FROM (
        SELECT d."id" FROM "dingtalk_outbox" AS d JOIN "dingtalk_app" AS a ON a."id" = d."app_id"
        WHERE d."status" IN ('PENDING', 'FAILED') AND d."due_at" <= now()
          AND (a."quota_exceeded_at" IS NULL OR a."quota_exceeded_at" <= now() - ${this.timing.quotaProbeMs}::int * interval '1 millisecond')
          AND NOT EXISTS (
            SELECT 1 FROM "dingtalk_outbox" AS p
            WHERE p."session_id" = d."session_id" AND p."status" IN ('PENDING', 'FAILED', 'SENDING')
              AND (p."created_at", p."id") < (d."created_at", d."id")
          )
        ORDER BY d."due_at", d."id"
        LIMIT ${limit}
        FOR UPDATE OF d SKIP LOCKED
      ) AS due
      WHERE o."id" = due."id"
      RETURNING ${CLAIMED}`;
  }

  private async send(row: ClaimedRow): Promise<void> {
    if (row.settles) return this.settle(row);
    const what = row.approvalId !== null ? `the card of approval ${row.approvalId}` : row.title !== null ? 'an alert' : `a reply of session ${row.sessionId}`;
    let called = false;
    try {
      const app = await this.prisma.dingTalkApp.findUnique({
        where: { id: row.appId },
        select: { ownerId: true, clientId: true, clientSecretEnc: true, robotCode: true, ownerStaffId: true, enabled: true, alertsInDingTalk: true, approvalsInDingTalk: true, showOrbit: true },
      });
      if (!app) return;
      const clientSecret = readableSecret(app.clientSecretEnc);
      if (clientSecret === null || !app.enabled || !(await this.apps.allowed())) {
        await this.unsent(row, 'GAVE_UP', clientSecret === null ? 'The saved Client Secret can no longer be decrypted' : 'The DingTalk app is switched off');
        return;
      }
      const { appId, conversationId, sessionId } = row;
      if (row.isGroup) {
        if ((await this.prisma.dingTalkChatRoute.count({ where: { appId, conversationId: conversationId!, enabled: true } })) === 0) {
          await this.unsent(row, 'GAVE_UP', 'The group is switched off or no longer connected');
          return;
        }
      } else if (row.staffId !== app.ownerStaffId) {
        // The chat of whoever was the owner then: another person's now.
        await this.unsent(row, 'GAVE_UP', 'Someone else is the owner of the bot now');
        return;
      }
      const approval = row.approvalId === null ? null : await this.prisma.approval.findFirst({
        where: { id: row.approvalId, status: 'PENDING', session: { ownerId: app.ownerId } }, select: { toolName: true, input: true },
      });
      // Answered, or alerts turned off, before it went out: there is nothing left to say.
      if ((row.approvalId !== null && !approval) || ((approval || row.title !== null) && !app.alertsInDingTalk && !row.alertKey?.startsWith(GROUP_OPENED_KEY))) {
        await this.prisma.dingTalkOutbox.deleteMany({ where: { id: row.id } });
        return;
      }
      const session = sessionId && (await this.prisma.session.findFirst({ where: { id: sessionId, ownerId: app.ownerId }, select: { title: true } }));
      const sender = { clientId: app.clientId, clientSecret, robotCode: app.robotCode };
      const heading = row.title ?? (session ? session.title : null) ?? '';
      const url = app.showOrbit ? row.url ?? orbitUrl({ sessionId }) : null;

      // For a turn's reply or failure row (not a synthetic `started` / `switched` notice where turnId === id), finish its
      // live AI Card in place when one was created, and recall any thinking emotions attached to the turn's messages.
      const isTurnReply = row.turnId !== null && row.turnId !== row.id && row.approvalId === null && row.title === null;
      const inbounds = isTurnReply ? await this.inboundEventsForTurn(row) : [];
      if (inbounds.length > 0) {
        const locale = await resolveDingTalkLocale(this.prisma, app.ownerId);
        const cardResult = await this.tryDeliverOnLiveCard(row, inbounds, sender, heading, url, locale);
        if (cardResult === 'deferred' || cardResult === 'handled') return;
      }

      if (sessionId !== null && conversationId !== null) {
        await this.prisma.dingTalkMessage.createMany({ data: [{ id: row.id, appId, conversationId, sessionId }], skipDuplicates: true });
      }
      const startedBy = approval && sessionId ? await this.startedBy(appId, app.ownerId, sessionId) : null;
      called = true;
      const result = row.isGroup
        ? await this.client.sendToGroup(sender, conversationId!, renderGroupMessage(heading, row.text))
        : approval
        ? await this.client.sendCard(sender, row.staffId, {
          outTrackId: row.id, ...approvalCard({ sessionTitle: heading, startedBy, ...approval }, app.approvalsInDingTalk, url),
        })
        : await this.client.sendToUser(sender, row.staffId, renderMessage(heading, row.text, url));
      if (result.ok) {
        await this.posted(row, 'SENT', result.messageKey, null);
        if (inbounds.length > 0) await this.recallTurnEmotions(sender, inbounds, conversationId);
        this.logger.log(`dingtalk app ${app.clientId}: ${what} was sent`);
        return;
      }
      const reason = describeFailure(result);
      if (mayHaveArrived(result)) {
        await this.posted(row, 'UNKNOWN', null, reason);
        if (inbounds.length > 0) await this.recallTurnEmotions(sender, inbounds, conversationId);
        this.logger.warn(`dingtalk app ${app.clientId}: whether ${what} arrived is not known, so it is not sent again (${reason})`);
        return;
      }
      const gone = row.isGroup && result.kind === 'refused' && GROUP_GONE_CODES.has(result.code);
      if (gone) await this.groupGone(appId, conversationId!, app.clientId, result.code);
      const again = !gone && row.attempts < DINGTALK_OUTBOX_MAX_ATTEMPTS && !(result.kind === 'undelivered' && result.reason === 'INVALID_RECIPIENT');
      await this.unsent(row, again ? 'FAILED' : 'GAVE_UP', reason, result.kind === 'banned' ? result.until : undefined);
      if (!again && inbounds.length > 0) await this.recallTurnEmotions(sender, inbounds, conversationId);
      this.logger.warn(
        `dingtalk app ${app.clientId}: ${what} was refused on attempt ${row.attempts} (${reason})${again ? '' : '; it is given up on'}`,
      );
    } catch (error) {
      // The database or a bug, not DingTalk's answer. Once the call was made the row waits for its lease, and is UNKNOWN then.
      this.logger.warn(`dingtalk outbox row ${row.id} failed on attempt ${row.attempts}: ${messageOf(error)}`);
      if (!called) await this.unsent(row, row.attempts < DINGTALK_OUTBOX_MAX_ATTEMPTS ? 'FAILED' : 'GAVE_UP', messageOf(error)).catch(() => undefined);
    }
  }

  /**
   * Inbound message rows belonging to `row.turnId` (including an armed auto-retry notice whose outbox `turnId` is
   * `derivedUuid('dingtalk-retrying', sessionId, turnId)`).
   */
  private async inboundEventsForTurn(row: ClaimedRow): Promise<InboundTurnRow[]> {
    const select = { id: true, msgId: true, turnId: true, emotionState: true, cardState: true, cardUpdatedAt: true, payload: true } as const;
    const direct = await this.prisma.dingTalkInboundEvent.findMany({
      where: { appId: row.appId, turnId: row.turnId! },
      orderBy: { receivedAt: 'asc' },
      select,
    });
    if (direct.length > 0 || row.sessionId === null) return direct;
    const candidates = await this.prisma.dingTalkInboundEvent.findMany({
      where: {
        appId: row.appId,
        sessionId: row.sessionId,
        turnId: { not: null },
        OR: [{ emotionState: 'SET' }, { cardState: { in: ['CREATING', 'LIVE', 'UNSURE'] } }],
      },
      orderBy: { receivedAt: 'desc' },
      take: 5,
      select,
    });
    return candidates.filter((c) => c.turnId !== null && derivedUuid('dingtalk-retrying', row.sessionId!, c.turnId) === row.turnId);
  }

  /**
   * Coordinate with `DingTalkProgress` on the turn's live AI Card:
   *   - `CREATING` (fresh): defer this outbox row briefly until `createAndDeliver` settles.
   *   - `NULL`: atomically stamp `NONE` so no late card is created, and fall through to a plain message.
   *   - `LIVE` / `UNSURE`: draw the finished reply onto the card via idempotent `finishCard`, or close/fall back when
   *     the reply is over `MAX_FINAL_CARD_BYTES` or DingTalk reports no such card.
   */
  private async tryDeliverOnLiveCard(
    row: ClaimedRow,
    inbounds: InboundTurnRow[],
    sender: DingTalkCredentials & { robotCode: string | null },
    heading: string,
    url: string | null,
    locale: UiLanguage,
  ): Promise<'deferred' | 'handled' | 'plain'> {
    for (const ev of inbounds) {
      if (ev.cardState === 'CREATING') {
        const ageMs = ev.cardUpdatedAt ? Date.now() - ev.cardUpdatedAt.getTime() : CARD_CREATING_LEASE_MS;
        if (ageMs < CARD_CREATING_LEASE_MS) {
          const waitMs = Math.min(250, Math.max(25, Math.floor(this.timing.outboxPollMs / 4)));
          const dueAt = new Date(Date.now() + waitMs);
          await this.prisma.$executeRaw`
            UPDATE "dingtalk_outbox"
            SET "status" = 'PENDING', "attempts" = GREATEST("attempts" - 1, 0), "due_at" = ${dueAt}::timestamptz, "updated_at" = now()
            WHERE "id" = ${row.id}::uuid AND "status" = 'SENDING'`;
          return 'deferred';
        }
        await this.prisma.$executeRaw`
          UPDATE "dingtalk_inbound_event" SET "card_state" = 'UNSURE', "card_updated_at" = now()
          WHERE "id" = ${ev.id}::uuid AND "card_state" = 'CREATING'`;
        ev.cardState = 'UNSURE';
      } else if (ev.cardState === null) {
        const lockedOut = await this.prisma.$executeRaw`
          UPDATE "dingtalk_inbound_event" SET "card_state" = 'NONE', "card_updated_at" = now()
          WHERE "id" = ${ev.id}::uuid AND "card_state" IS NULL`;
        if (lockedOut === 0) {
          const fresh = await this.prisma.dingTalkInboundEvent.findUnique({
            where: { id: ev.id }, select: { cardState: true, cardUpdatedAt: true },
          });
          if (fresh) {
            ev.cardState = fresh.cardState;
            ev.cardUpdatedAt = fresh.cardUpdatedAt;
            if (ev.cardState === 'CREATING') return this.tryDeliverOnLiveCard(row, inbounds, sender, heading, url, locale);
          }
        } else {
          ev.cardState = 'NONE';
        }
      }
    }

    const holder = inbounds.find((ev) => ev.cardState === 'LIVE' || ev.cardState === 'UNSURE');
    if (!holder) return 'plain';

    const cardId = liveCardId(holder.id);
    const words = row.text.trim();
    if (Buffer.byteLength(words) > MAX_FINAL_CARD_BYTES) {
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "card_state" = 'FINISHED', "card_updated_at" = now()
        WHERE "id" = ${holder.id}::uuid AND "card_state" IN ('LIVE', 'UNSURE')`;
      await this.client.finishCard(sender, cardId, 'overflow', liveFallbackEnded('overflow', '', locale));
      return 'plain';
    }

    const result = await this.client.finishCard(
      sender,
      cardId,
      'final',
      liveFinalCard(heading, words, { isGroup: row.isGroup, url: row.isGroup ? null : url, locale }),
    );
    if (result.ok) {
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "card_state" = 'FINISHED', "card_updated_at" = now()
        WHERE "id" = ${holder.id}::uuid`;
      await this.prisma.dingTalkMessage.updateMany({ where: { id: cardId }, data: { postedAt: new Date() } });
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_outbox" SET "status" = 'SENT', "last_error" = NULL, "due_at" = now(), "updated_at" = now()
        WHERE "id" = ${row.id}::uuid AND "status" IN ('SENDING', 'UNKNOWN')`;
      await this.recallTurnEmotions(sender, inbounds, row.conversationId);
      this.logger.log(`dingtalk app ${sender.clientId}: a reply of session ${row.sessionId} was finished on its live card`);
      return 'handled';
    }

    // Permanent refusal on the card (e.g. `param.cardNotExist` when an `UNSURE` create never arrived, or `param.invalid`):
    // drop any unconfirmed card placeholder and deliver as a plain message so the reply is never lost.
    if (result.kind === 'refused' && !result.transient) {
      if (row.isGroup && GROUP_GONE_CODES.has(result.code)) {
        await this.groupGone(row.appId, row.conversationId!, sender.clientId, result.code);
        await this.unsent(row, 'GAVE_UP', describeFailure(result));
        await this.recallTurnEmotions(sender, inbounds, row.conversationId);
        return 'handled';
      }
      await this.prisma.dingTalkMessage.deleteMany({ where: { id: cardId, messageKey: null } });
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event" SET "card_state" = 'NONE', "card_updated_at" = now()
        WHERE "id" = ${holder.id}::uuid`;
      this.logger.warn(`dingtalk app ${sender.clientId}: finishing live card ${cardId} was refused (${describeFailure(result)}); sending as a message instead`);
      return 'plain';
    }

    // Transient / quota / ban / network failure: `finishCard` is idempotent by `outUpdateId`, so retrying never duplicates.
    const reason = describeFailure(result);
    const again = row.attempts < DINGTALK_OUTBOX_MAX_ATTEMPTS;
    await this.unsent(row, again ? 'FAILED' : 'GAVE_UP', reason, result.kind === 'banned' ? result.until : undefined);
    if (!again) await this.recallTurnEmotions(sender, inbounds, row.conversationId);
    this.logger.warn(
      `dingtalk app ${sender.clientId}: finishing live card ${cardId} failed on attempt ${row.attempts} (${reason})${again ? '' : '; it is given up on'}`,
    );
    return 'handled';
  }

  private async recallTurnEmotions(
    sender: DingTalkCredentials & { robotCode: string | null },
    inbounds: InboundTurnRow[],
    fallbackConversationId: string | null,
  ): Promise<void> {
    for (const ev of inbounds) {
      const chat = conversationOfPayload(ev.payload) ?? fallbackConversationId;
      await this.recallOneEmotion(sender, ev.id, chat, ev.msgId);
    }
  }

  private async recallOneEmotion(
    sender: DingTalkCredentials & { robotCode: string | null },
    inboundId: string,
    conversationId: string | null,
    msgId: string,
  ): Promise<void> {
    // Prevent a late async attachEmotion from running after the turn settled.
    await this.prisma.$executeRaw`
      UPDATE "dingtalk_inbound_event" SET "emotion_state" = 'CLEARED'
      WHERE "id" = ${inboundId}::uuid AND "emotion_state" IS NULL`;
    const had = await this.prisma.$executeRaw`
      UPDATE "dingtalk_inbound_event" SET "emotion_state" = 'CLEARED'
      WHERE "id" = ${inboundId}::uuid AND "emotion_state" = 'SET'`;
    if (had === 0 || conversationId === null) return;
    const result = await this.client.recallEmotion(sender, conversationId, msgId);
    if (!result.ok) {
      this.logger.warn(`dingtalk app ${sender.clientId}: thinking emotion on message ${msgId} was not recalled (${describeFailure(result)})`);
    }
  }

  /** DingTalk says the bot or the group is gone: the group starts nothing more until the bot is mentioned there again, or its owner connects it. */
  private async groupGone(appId: string, conversationId: string, clientId: string, code: string): Promise<void> {
    const { count } = await this.prisma.dingTalkChatRoute.updateMany({
      where: { appId, conversationId, enabled: true }, data: { enabled: false, disabledReason: 'BOT_REMOVED' },
    });
    if (count > 0) this.logger.warn(`dingtalk app ${clientId}: the bot can no longer send to a group (${code}), so the group is switched off`);
  }

  /** Who started a session, and in which group, for its approval's card; null for the owner's own. */
  private async startedBy(appId: string, ownerId: string, sessionId: string): Promise<string | null> {
    const first = await this.prisma.conversationTurn.findFirst({
      where: { sessionId, session: { ownerId } }, orderBy: { seq: 'asc' }, select: { externalSenderSource: true, externalSenderName: true },
    });
    if (first?.externalSenderSource !== 'DINGTALK') return null;
    const thread = await this.prisma.dingTalkThread.findFirst({ where: { appId, sessionId, isGroup: true }, select: { conversationId: true } });
    const route = thread && (await this.prisma.dingTalkChatRoute.findFirst({ where: { appId, conversationId: thread.conversationId }, select: { chatName: true } }));
    return startedByLine(first.externalSenderName ?? 'a DingTalk user', { group: route?.chatName ?? null });
  }

  /** Draw a card as its approval ended. A card that never arrived is not DingTalk's either, and is refused for good. */
  private async settle(row: ClaimedRow): Promise<void> {
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { id: row.appId }, select: { ownerId: true, clientId: true, clientSecretEnc: true, enabled: true },
    });
    if (!app) return;
    let reason: string | null = 'The DingTalk app cannot be used now';
    let again = true;
    const clientSecret = readableSecret(app.clientSecretEnc);
    if (clientSecret !== null && app.enabled && (await this.apps.allowed())) {
      const approval = await this.prisma.approval.findFirst({
        where: { id: row.approvalId!, session: { ownerId: app.ownerId } },
        select: { toolName: true, status: true, decidedAt: true, decidedCredentialKind: true },
      });
      const result = await this.client.finishCard({ clientId: app.clientId, clientSecret }, row.id, 'settled', noteCard(approvalOutcome(approval)));
      reason = result.ok ? null : describeFailure(result);
      again = !result.ok && !(result.kind === 'refused' && !result.transient);
    }
    const closed = !again || row.attempts >= DINGTALK_OUTBOX_MAX_ATTEMPTS;
    if (reason !== null) {
      this.logger.warn(`dingtalk app ${app.clientId}: the card of approval ${row.approvalId} was not drawn as settled (${reason})${closed ? '; it is left as it is' : ''}`);
    }
    const dueAt = new Date(Date.now() + backoffMs(row.attempts, this.timing.outboxRetryCapMs, this.timing));
    await this.prisma.$executeRaw`
      UPDATE "dingtalk_outbox"
      SET "closed_at" = CASE WHEN ${closed}::boolean THEN now() END, "due_at" = ${dueAt}::timestamptz, "updated_at" = now()
      WHERE "id" = ${row.id}::uuid AND "closed_at" IS NULL`;
  }

  /** Draw a line in place of a card's buttons while its approval still waits. Once, and no matter if it fails: the next click asks again. */
  async drawNote(cardId: string, note: string): Promise<void> {
    const row = await this.prisma.dingTalkOutbox.findUnique({
      where: { id: cardId }, select: { app: { select: { clientId: true, clientSecretEnc: true } } },
    });
    const clientSecret = row && readableSecret(row.app.clientSecretEnc);
    if (!row || !clientSecret) return;
    const result = await this.client.finishCard({ clientId: row.app.clientId, clientSecret }, cardId, `note-${randomUUID()}`, noteCard(note));
    if (!result.ok) this.logger.warn(`dingtalk app ${row.app.clientId}: card ${cardId} was not drawn again (${describeFailure(result)})`);
  }

  /** The message is in the chat, or may be. An answer that came after the lease ran out still says more than UNKNOWN does. */
  private async posted(row: ClaimedRow, status: 'SENT' | 'UNKNOWN', messageKey: string | null, error: string | null): Promise<void> {
    await this.prisma.$executeRaw`
      WITH message AS (
        UPDATE "dingtalk_message" SET "message_key" = ${messageKey}, "posted_at" = COALESCE("posted_at", now()) WHERE "id" = ${row.id}::uuid
      )
      UPDATE "dingtalk_outbox" SET "status" = ${status}, "last_error" = ${error}, "attempts" = CASE WHEN "approval_id" IS NULL THEN "attempts" ELSE 0 END,
                                   "due_at" = now(), "updated_at" = now()
      WHERE "id" = ${row.id}::uuid AND "status" IN ('SENDING', 'UNKNOWN')`;
  }

  /** The message is not in the chat, so the router must not count it as posted. */
  private async unsent(row: ClaimedRow, status: 'FAILED' | 'GAVE_UP', error: string, until?: Date): Promise<void> {
    const dueAt = until ?? new Date(Date.now() + backoffMs(row.attempts, this.timing.outboxRetryCapMs, this.timing));
    await this.prisma.$executeRaw`
      WITH message AS (DELETE FROM "dingtalk_message" WHERE "id" = ${row.id}::uuid)
      UPDATE "dingtalk_outbox" SET "status" = ${status}, "last_error" = ${error}, "due_at" = ${dueAt}::timestamptz, "updated_at" = now()
      WHERE "id" = ${row.id}::uuid AND "status" IN ('SENDING', 'UNKNOWN')`;
  }

  /** Delete rows settled longer ago than the inbox keeps its own, but no card that can still be answered. The leader runs it (DingTalkLinkService). */
  async purge(now: Date = new Date()): Promise<number> {
    const before = new Date(now.getTime() - this.timing.inboxRetentionMs);
    return this.prisma.$executeRaw`
      DELETE FROM "dingtalk_outbox"
      WHERE "status" IN ('SENT', 'UNKNOWN', 'GAVE_UP') AND "updated_at" < ${before}
        AND ("approval_id" IS NULL OR "closed_at" IS NOT NULL OR "status" = 'GAVE_UP')`;
  }
}
