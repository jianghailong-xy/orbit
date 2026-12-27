import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { DingTalkAnswerHeldBack } from './dingtalk-direct.service';
import { DingTalkPool } from './dingtalk-pool';
import { readInbound } from './dingtalk-protocol';
import { DingTalkRouter } from './dingtalk-router';
import { dingtalkTiming, type DingTalkTiming } from './dingtalk-timing';

/** Claims of one inbox row before it is given up on: the first and four retries. */
export const DINGTALK_INBOX_MAX_ATTEMPTS = 5;

/** Rows this process routes at once. */
const AT_ONCE = 20;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

interface ClaimedRow {
  id: string;
  appId: string;
  msgId: string;
  payload: unknown;
  receivedAt: Date;
  attempts: number;
}

/**
 * The inbound inbox (docs/design/dingtalk-bot.md §3.3, `dingtalk_inbound_event`): first written, then acknowledged, then processed.
 *
 * `record` is what a connection awaits before it acknowledges a message: it inserts the message under its
 * `(app_id, data.msgId)` key. A redelivery, on this connection or on the one the next leader opened, finds the row and is
 * acknowledged without being processed again. Then a worker on any apiserver claims the row (`claim`: FOR UPDATE SKIP
 * LOCKED, a lease, the attempt counted), routes it (DingTalkRouter) and stamps `processed_at`; a failure keeps its error
 * and waits for a later claim, up to DINGTALK_INBOX_MAX_ATTEMPTS. A message stored by a leader that then died is
 * therefore processed by whoever is left.
 *
 * A chat's messages are claimed one at a time in the order they came, since where one goes depends on the one before it
 * (docs/design/dingtalk-bot.md §5). A message whose answer DingTalk refused has nothing left but to be answered, so it
 * holds up only the other answers still to be said again. Routing and the stamp are two steps: a worker that dies between
 * them leaves a row that is routed again, which repeats nothing (DingTalkDirectService).
 */
@Injectable()
export class DingTalkInboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DingTalkInboxService.name);
  private readonly timing: DingTalkTiming = dingtalkTiming();
  private readonly processId: string;
  private pollTimer?: ReturnType<typeof setInterval>;
  private readonly pool = new DingTalkPool<ClaimedRow>(
    AT_ONCE, (limit) => this.claim(limit), (row) => this.process(row),
    (error) => this.logger.warn(`the inbox worker failed and tries again: ${messageOf(error)}`),
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly router: DingTalkRouter,
    @Optional() leader?: ControlPlaneLeader,
  ) {
    this.processId = leader?.processId ?? randomUUID();
  }

  onApplicationBootstrap(): void {
    this.pollTimer = setInterval(() => this.pool.kick(), this.timing.inboxPollMs);
    this.pollTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.pollTimer);
    await this.pool.stop();
  }

  /**
   * One delivered message. Resolves once its row is committed, which is when it may be acknowledged; throws when it could
   * not be written. What the message says of the app — that messages arrive, the bot's robotCode, whether the
   * organization is over its quota — is kept on the app.
   */
  async record(app: { id: string; clientId: string }, data: unknown): Promise<void> {
    const { msgId, robotCode, overQuota } = readInbound(data);
    const inserted = msgId === null ? 0 : await this.store(app, msgId, data);
    if (msgId === null) {
      this.logger.warn(`dingtalk app ${app.clientId} delivered a message without a msgId; acknowledged and dropped`);
    } else if (inserted === 0) {
      this.logger.log(`dingtalk message ${msgId} of app ${app.clientId} was delivered again; acknowledged, not processed again`);
      return;
    }
    await this.prisma.$executeRaw`
      UPDATE "dingtalk_app"
      SET "last_message_at" = now(),
          "robot_code" = COALESCE(${robotCode}::text, "robot_code"),
          "quota_exceeded_at" = CASE WHEN ${overQuota}::boolean THEN now() END
      WHERE "id" = ${app.id}::uuid`;
    if (inserted > 0) this.pool.kick();
  }

  /**
   * One delivered click on a card, stored for the router as `{ click }`, which no message is. It has no id DingTalk
   * documents, so its key is what it carries, the undocumented `eventId` and the click's own time among it: that is the same
   * when it is pushed again. Safety does not rest on it, since a decision applies only to an approval that still waits.
   */
  async recordClick(app: { id: string; clientId: string }, data: unknown): Promise<void> {
    const key = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    if ((await this.store(app, `click:${key}`, { click: data })) > 0) this.pool.kick();
  }

  /** The number of rows it wrote: none when the row is there already. */
  private store(app: { id: string }, msgId: string, payload: unknown): Promise<number> {
    return this.prisma.$executeRaw`
      INSERT INTO "dingtalk_inbound_event" ("id", "app_id", "msg_id", "payload", "received_by")
      VALUES (${randomUUID()}::uuid, ${app.id}::uuid, ${msgId}, ${JSON.stringify(payload)}::jsonb, ${this.processId})
      ON CONFLICT ("app_id", "msg_id") DO NOTHING`;
  }

  /** Claim up to `limit` due rows: unprocessed, attempts left, no live lease, and first of their chat, refused answers apart. */
  private async claim(limit: number): Promise<ClaimedRow[]> {
    return this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE "dingtalk_inbound_event" AS e
      SET "attempts" = e."attempts" + 1,
          "lease_until" = now() + ${this.timing.inboxLeaseMs}::int * interval '1 millisecond'
      FROM (
        SELECT d."id" FROM "dingtalk_inbound_event" AS d
        WHERE d."processed_at" IS NULL AND d."attempts" < ${DINGTALK_INBOX_MAX_ATTEMPTS}
          AND (d."lease_until" IS NULL OR d."lease_until" <= now())
          AND NOT EXISTS (
            SELECT 1 FROM "dingtalk_inbound_event" AS p
            WHERE p."processed_at" IS NULL AND p."app_id" = d."app_id"
              AND p."payload"->>'conversationId' = d."payload"->>'conversationId'
              AND (p."attempts" < ${DINGTALK_INBOX_MAX_ATTEMPTS} OR p."lease_until" > now())
              AND (p."answer_state" IS DISTINCT FROM 'FAILED' OR d."answer_state" = 'FAILED')
              AND (p."received_at", p."id") < (d."received_at", d."id")
          )
        ORDER BY d."received_at", d."id"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      ) AS due
      WHERE e."id" = due."id"
      RETURNING e."id", e."app_id" AS "appId", e."msg_id" AS "msgId", e."payload",
        e."received_at" AS "receivedAt", e."attempts"`;
  }

  /** Route one claimed row and settle it: processed, or failed with its error and a wait before the next claim. */
  private async process(row: ClaimedRow): Promise<void> {
    const last = row.attempts >= DINGTALK_INBOX_MAX_ATTEMPTS;
    try {
      await this.router.route({ ...row, lastAttempt: last });
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event"
        SET "processed_at" = now(), "processed_by" = ${this.processId}, "lease_until" = NULL, "error" = NULL
        WHERE "id" = ${row.id}::uuid AND "processed_at" IS NULL`;
    } catch (error) {
      const reason = messageOf(error);
      // The next claim waits 1, 2, 4, then 8 polls, or for the end of the ban that held the answer back.
      const heldUntil = error instanceof DingTalkAnswerHeldBack ? error.until : null;
      const waitMs = this.timing.inboxPollMs * 2 ** (row.attempts - 1);
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event"
        SET "error" = ${reason}, "lease_until" = COALESCE(${heldUntil}::timestamptz, now() + ${waitMs}::int * interval '1 millisecond')
        WHERE "id" = ${row.id}::uuid AND "processed_at" IS NULL`
        .catch(() => undefined);
      this.logger.warn(
        `dingtalk message ${row.msgId} failed on attempt ${row.attempts}${last ? ', the last one; it is given up on' : ''}: ${reason}`,
      );
    }
  }

  /** Delete rows processed, or given up on, longer ago than the retention. The leader runs it (DingTalkLinkService). */
  async purge(now: Date = new Date()): Promise<number> {
    const before = new Date(now.getTime() - this.timing.inboxRetentionMs);
    return this.prisma.$executeRaw`
      DELETE FROM "dingtalk_inbound_event"
      WHERE "processed_at" < ${before}
         OR ("processed_at" IS NULL AND "attempts" >= ${DINGTALK_INBOX_MAX_ATTEMPTS} AND "received_at" < ${before})`;
  }
}
