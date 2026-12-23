import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { readInbound } from './dingtalk-protocol';
import { DingTalkRouter } from './dingtalk-router';
import { dingtalkTiming, type DingTalkTiming } from './dingtalk-timing';

/** Claims of one inbox row before it is given up on: the first and four retries. */
export const DINGTALK_INBOX_MAX_ATTEMPTS = 5;

/** Rows one claim takes. */
const CLAIM_BATCH = 20;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

interface ClaimedRow {
  id: string;
  appId: string;
  msgId: string;
  payload: unknown;
  attempts: number;
}

/**
 * The inbound inbox (docs/design/dingtalk-bot.md §3.3, `dingtalk_inbound_event`): first written, then acknowledged, then processed.
 *
 * `record` is what a connection awaits before it acknowledges a message: it inserts the message under its
 * `(app_id, data.msgId)` key. A redelivery, on this connection or on the one the next leader opened, finds the row and is
 * acknowledged without being processed again. Then a worker on any apiserver claims the row (`drain`: FOR UPDATE SKIP
 * LOCKED, a lease, the attempt counted), routes it (DingTalkRouter) and stamps `processed_at`; a failure keeps its error
 * and waits for a later claim, up to DINGTALK_INBOX_MAX_ATTEMPTS. A message stored by a leader that then died is
 * therefore processed by whoever is left.
 */
@Injectable()
export class DingTalkInboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DingTalkInboxService.name);
  private readonly timing: DingTalkTiming = dingtalkTiming();
  private readonly processId: string;
  private pollTimer?: ReturnType<typeof setInterval>;
  private draining?: Promise<void>;
  private again = false;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly router: DingTalkRouter,
    @Optional() leader?: ControlPlaneLeader,
  ) {
    this.processId = leader?.processId ?? randomUUID();
  }

  onApplicationBootstrap(): void {
    this.pollTimer = setInterval(() => this.kick(), this.timing.inboxPollMs);
    this.pollTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearInterval(this.pollTimer);
    await this.draining;
  }

  /**
   * One delivered message. Resolves once its row is committed, which is when it may be acknowledged; throws when it could
   * not be written. What the message says of the app — that messages arrive, the bot's robotCode, whether the
   * organization is over its quota — is kept on the app.
   */
  async record(app: { id: string; clientId: string }, data: unknown): Promise<void> {
    const { msgId, robotCode, overQuota } = readInbound(data);
    const inserted = msgId === null ? 0 : await this.prisma.$executeRaw`
      INSERT INTO "dingtalk_inbound_event" ("id", "app_id", "msg_id", "payload", "received_by")
      VALUES (${randomUUID()}::uuid, ${app.id}::uuid, ${msgId}, ${JSON.stringify(data)}::jsonb, ${this.processId})
      ON CONFLICT ("app_id", "msg_id") DO NOTHING`;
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
    if (inserted > 0) this.kick();
  }

  /** Wake the worker: drain now, or once more right after the drain in flight. */
  kick(): void {
    if (this.stopped) return;
    if (this.draining) {
      this.again = true;
      return;
    }
    this.draining = this.drainLoop().finally(() => {
      this.draining = undefined;
    });
  }

  private async drainLoop(): Promise<void> {
    do {
      this.again = false;
      try {
        while (!this.stopped && (await this.drain()) > 0);
      } catch (error) {
        this.logger.warn(`the inbox worker failed and tries again: ${messageOf(error)}`);
      }
    } while (this.again && !this.stopped);
  }

  /** Claim up to a batch of due rows (unprocessed, attempts left, no live lease) and process them; how many it claimed. */
  async drain(): Promise<number> {
    const claimed = await this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE "dingtalk_inbound_event" AS e
      SET "attempts" = e."attempts" + 1,
          "lease_until" = now() + ${this.timing.inboxLeaseMs}::int * interval '1 millisecond'
      FROM (
        SELECT "id" FROM "dingtalk_inbound_event"
        WHERE "processed_at" IS NULL AND "attempts" < ${DINGTALK_INBOX_MAX_ATTEMPTS}
          AND ("lease_until" IS NULL OR "lease_until" <= now())
        ORDER BY "received_at", "id"
        LIMIT ${CLAIM_BATCH}
        FOR UPDATE SKIP LOCKED
      ) AS due
      WHERE e."id" = due."id"
      RETURNING e."id", e."app_id" AS "appId", e."msg_id" AS "msgId", e."payload", e."attempts"`;
    for (const row of claimed) await this.process(row);
    return claimed.length;
  }

  /** Route one claimed row and settle it: processed, or failed with its error and a wait before the next claim. */
  private async process(row: ClaimedRow): Promise<void> {
    try {
      await this.router.route({ appId: row.appId, msgId: row.msgId, payload: row.payload });
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event"
        SET "processed_at" = now(), "processed_by" = ${this.processId}, "lease_until" = NULL, "error" = NULL
        WHERE "id" = ${row.id}::uuid AND "processed_at" IS NULL`;
    } catch (error) {
      const reason = messageOf(error);
      const last = row.attempts >= DINGTALK_INBOX_MAX_ATTEMPTS;
      // The next claim waits 1, 2, 4, then 8 polls.
      const waitMs = this.timing.inboxPollMs * 2 ** (row.attempts - 1);
      await this.prisma.$executeRaw`
        UPDATE "dingtalk_inbound_event"
        SET "error" = ${reason}, "lease_until" = now() + ${waitMs}::int * interval '1 millisecond'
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
