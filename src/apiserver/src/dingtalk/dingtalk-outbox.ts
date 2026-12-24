import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { orbitUrl } from '../push/feishu-transport';
import { DingTalkAppService, readableSecret } from './dingtalk-app.service';
import { DingTalkClient, describeFailure, mayHaveArrived } from './dingtalk-client';
import { backoffMs, dingtalkTiming, type DingTalkTiming } from './dingtalk-timing';

/** Sends of one reply that DingTalk refuses before it is given up on. */
export const DINGTALK_OUTBOX_MAX_ATTEMPTS = 12;

/** Rows one claim takes. */
const CLAIM_BATCH = 20;

/** The most of a reply that is sent. DingTalk refuses a message over its limit whole, and the rest is in Orbit. */
const MAX_REPLY_BYTES = 15_000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

interface ClaimedRow {
  id: string;
  appId: string;
  sessionId: string;
  conversationId: string;
  staffId: string;
  text: string;
  attempts: number;
}

/** A reply as DingTalk shows it: whose it is, since sessions share the chat; the words; and the way to it in Orbit. */
export function renderReply(sessionTitle: string, text: string, url: string): { msgKey: string; msgParam: Record<string, unknown> } {
  const title = sessionTitle.replace(/[\s*#`]+/g, ' ').trim() || 'Orbit';
  let words = text.trim();
  if (Buffer.byteLength(words) > MAX_REPLY_BYTES) {
    // Cut between characters: a cut inside one decodes to the replacement character, which goes.
    words = `${Buffer.from(words).subarray(0, MAX_REPLY_BYTES).toString('utf8').replace(/\uFFFD$/, '')}\n\n… (cut short: the rest is in Orbit)`;
  }
  return { msgKey: 'sampleMarkdown', msgParam: { title, text: `**${title}**\n\n${words}\n\n[Open in Orbit](${url})` } };
}

/**
 * The outbox's worker (docs/design/dingtalk-bot.md §6, `dingtalk_outbox`, migration 2440), on every replica: it claims due rows,
 * a session's in order, and sends each to the owner through the send API, whose processQueryKey is what a quoted reply
 * names (§5).
 *
 * DingTalk has no key that would make a send safe to repeat, so a claim marks the row SENDING before anything goes out,
 * and what then happens decides whether it may go again:
 *
 *   - refused in a way that proves nothing was delivered: FAILED, tried again after a wait that doubles, up to
 *     DINGTALK_OUTBOX_MAX_ATTEMPTS; at the next probe while the organization is over its quota, and after the ban while
 *     this server's address is refused;
 *   - no answer, or the worker died with the row in hand: UNKNOWN, never sent again, and shown in Settings;
 *   - a recipient DingTalk does not know, or an app that can no longer send: GAVE_UP, shown in Settings.
 *
 * `dingtalk_message` has the reply from before its send, so the router counts one still under way as posted (§5, rule 4).
 */
@Injectable()
export class DingTalkOutboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DingTalkOutboxService.name);
  private readonly timing: DingTalkTiming = dingtalkTiming();
  private pollTimer?: ReturnType<typeof setInterval>;
  private draining?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: DingTalkAppService,
    private readonly client: DingTalkClient,
  ) {}

  onApplicationBootstrap(): void {
    this.pollTimer = setInterval(() => this.kick(), this.timing.outboxPollMs);
    this.pollTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearInterval(this.pollTimer);
    await this.draining;
  }

  /** Drain now, unless a drain is in flight; the next poll picks up whatever came after it. */
  private kick(): void {
    if (this.stopped || this.draining) return;
    this.draining = (async () => {
      try {
        await this.settleAbandoned();
        while (!this.stopped && (await this.drain()) > 0);
      } catch (error) {
        this.logger.warn(`the outbox worker failed and tries again: ${messageOf(error)}`);
      }
    })().finally(() => {
      this.draining = undefined;
    });
  }

  /** Rows a worker died with: the request may have gone out, so they are not sent again. */
  private async settleAbandoned(): Promise<void> {
    const count = await this.prisma.$executeRaw`
      WITH abandoned AS (
        UPDATE "dingtalk_outbox"
        SET "status" = 'UNKNOWN', "last_error" = 'Orbit stopped while it was sending this reply', "updated_at" = now()
        WHERE "status" = 'SENDING' AND "due_at" <= now()
        RETURNING "id"
      )
      UPDATE "dingtalk_message" AS m SET "posted_at" = now() FROM abandoned WHERE m."id" = abandoned."id" AND m."posted_at" IS NULL`;
    if (count > 0) this.logger.warn(`${count} DingTalk replies were being sent when a worker stopped; whether they arrived is not known`);
  }

  /** Claim up to a batch of due rows and send them, each of another session. Returns how many it claimed. */
  private async drain(): Promise<number> {
    const claimed = await this.prisma.$queryRaw<ClaimedRow[]>`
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
        LIMIT ${CLAIM_BATCH}
        FOR UPDATE OF d SKIP LOCKED
      ) AS due
      WHERE o."id" = due."id"
      RETURNING o."id", o."app_id" AS "appId", o."session_id" AS "sessionId", o."conversation_id" AS "conversationId",
                o."staff_id" AS "staffId", o."text", o."attempts"`;
    await Promise.all(claimed.map((row) => this.send(row)));
    return claimed.length;
  }

  private async send(row: ClaimedRow): Promise<void> {
    let called = false;
    try {
      const app = await this.prisma.dingTalkApp.findUnique({
        where: { id: row.appId }, select: { ownerId: true, clientId: true, clientSecretEnc: true, robotCode: true, ownerStaffId: true, enabled: true },
      });
      if (!app) return;
      const clientSecret = readableSecret(app.clientSecretEnc);
      if (clientSecret === null || !app.enabled || !(await this.apps.allowed())) {
        await this.unsent(row, 'GAVE_UP', clientSecret === null ? 'The saved Client Secret can no longer be decrypted' : 'The DingTalk app is switched off');
        return;
      }
      // The chat of whoever was the owner then: another person's now.
      if (row.staffId !== app.ownerStaffId) {
        await this.unsent(row, 'GAVE_UP', 'Someone else is the owner of the bot now');
        return;
      }
      const session = await this.prisma.session.findFirst({ where: { id: row.sessionId, ownerId: app.ownerId }, select: { title: true } });
      const { appId, conversationId, sessionId } = row;
      await this.prisma.dingTalkMessage.createMany({ data: [{ id: row.id, appId, conversationId, sessionId }], skipDuplicates: true });
      called = true;
      const result = await this.client.sendToUser(
        { clientId: app.clientId, clientSecret, robotCode: app.robotCode }, row.staffId,
        renderReply(session?.title ?? '', row.text, orbitUrl({ sessionId })),
      );
      if (result.ok) {
        await this.posted(row, 'SENT', result.processQueryKey, null);
        this.logger.log(`dingtalk app ${app.clientId}: a reply of session ${sessionId} was sent`);
        return;
      }
      const reason = describeFailure(result);
      if (mayHaveArrived(result)) {
        await this.posted(row, 'UNKNOWN', null, reason);
        this.logger.warn(`dingtalk app ${app.clientId}: whether a reply of session ${sessionId} arrived is not known, so it is not sent again (${reason})`);
        return;
      }
      const again = row.attempts < DINGTALK_OUTBOX_MAX_ATTEMPTS && !(result.kind === 'undelivered' && result.reason === 'INVALID_RECIPIENT');
      await this.unsent(row, again ? 'FAILED' : 'GAVE_UP', reason, result.kind === 'banned' ? result.until : undefined);
      this.logger.warn(
        `dingtalk app ${app.clientId}: a reply of session ${sessionId} was refused on attempt ${row.attempts} (${reason})${again ? '' : '; it is given up on'}`,
      );
    } catch (error) {
      // The database or a bug, not DingTalk's answer. Once the call was made the row waits for its lease, and is UNKNOWN then.
      this.logger.warn(`dingtalk outbox row ${row.id} failed on attempt ${row.attempts}: ${messageOf(error)}`);
      if (!called) await this.unsent(row, row.attempts < DINGTALK_OUTBOX_MAX_ATTEMPTS ? 'FAILED' : 'GAVE_UP', messageOf(error)).catch(() => undefined);
    }
  }

  /** The reply is in the chat, or may be. An answer that came after the lease ran out still says more than UNKNOWN does. */
  private async posted(row: ClaimedRow, status: 'SENT' | 'UNKNOWN', messageKey: string | null, error: string | null): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.$executeRaw`
        UPDATE "dingtalk_message" SET "message_key" = ${messageKey}, "posted_at" = COALESCE("posted_at", now()) WHERE "id" = ${row.id}::uuid`,
      this.settling(row, status, error, new Date()),
    ]);
  }

  /** The reply is not in the chat: the router must not count it as posted. */
  private async unsent(row: ClaimedRow, status: 'FAILED' | 'GAVE_UP', error: string, until?: Date): Promise<void> {
    const dueAt = until ?? new Date(Date.now() + backoffMs(row.attempts, this.timing.outboxRetryCapMs, this.timing));
    await this.prisma.$transaction([
      this.prisma.dingTalkMessage.deleteMany({ where: { id: row.id } }),
      this.settling(row, status, error, dueAt),
    ]);
  }

  private settling(row: ClaimedRow, status: string, error: string | null, dueAt: Date): Prisma.PrismaPromise<number> {
    return this.prisma.$executeRaw`
      UPDATE "dingtalk_outbox" SET "status" = ${status}, "last_error" = ${error}, "due_at" = ${dueAt}, "updated_at" = now()
      WHERE "id" = ${row.id}::uuid AND "status" IN ('SENDING', 'UNKNOWN')`;
  }

  /** Delete rows settled longer ago than the inbox keeps its own. The leader runs it (DingTalkLinkService). */
  async purge(now: Date = new Date()): Promise<number> {
    const before = new Date(now.getTime() - this.timing.inboxRetentionMs);
    return this.prisma.$executeRaw`
      DELETE FROM "dingtalk_outbox" WHERE "status" IN ('SENT', 'UNKNOWN', 'GAVE_UP') AND "updated_at" < ${before}`;
  }
}
