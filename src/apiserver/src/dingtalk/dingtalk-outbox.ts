import { randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { startedByLine } from '../feishu/cards/feishu-cards';
import { PrismaService } from '../prisma/prisma.service';
import { orbitUrl } from '../push/feishu-transport';
import { DingTalkAppService, readableSecret } from './dingtalk-app.service';
import { approvalCard, approvalOutcome, noteCard } from './dingtalk-cards';
import { DingTalkClient, describeFailure, mayHaveArrived } from './dingtalk-client';
import { GROUP_GONE_CODES } from './dingtalk-protocol';
import { DingTalkPool } from './dingtalk-pool';
import { backoffMs, dingtalkTiming, type DingTalkTiming } from './dingtalk-timing';

/** Sends of one message that DingTalk refuses before it is given up on, and tries to draw a card as settled. */
export const DINGTALK_OUTBOX_MAX_ATTEMPTS = 12;

/** The alert_key of the notice that a group began to use the bot, before the group's id. It is sent with alerts off too: the owner was not asked. */
export const GROUP_OPENED_KEY = 'group-opened-';

/** Messages this process sends at once. */
const AT_ONCE = 20;

/** The most of a reply that is sent. DingTalk refuses a message over its limit whole, and the rest is in Orbit. */
const MAX_REPLY_BYTES = 15_000;

/** A claimed row's columns. */
const CLAIMED = Prisma.sql`o."id", o."app_id" AS "appId", o."session_id" AS "sessionId", o."conversation_id" AS "conversationId",
  o."staff_id" AS "staffId", o."title", o."url", o."alert_key" AS "alertKey", o."approval_id" AS "approvalId", o."text", o."attempts",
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
 * The outbox's worker (docs/design/dingtalk-bot.md §6, `dingtalk_outbox`, migrations 2440 and 2453), on every replica: it
 * claims due rows, a session's in order, and sends each to the owner: a reply or an alert through the send API, an
 * approval as a card. A reply to a group goes to the group, while it is connected; nothing else ever does. The id that comes back is what a quoted reply names (§5).
 *
 * DingTalk has no key that would make a send safe to repeat, so a claim marks the row SENDING before anything goes out,
 * and what then happens decides whether it may go again:
 *
 *   - refused in a way that proves nothing was delivered: FAILED, tried again after a wait that doubles, up to
 *     DINGTALK_OUTBOX_MAX_ATTEMPTS; at the next probe while the organization is over its quota, and after the ban while
 *     this server's address is refused;
 *   - no answer, or the worker died with the row in hand: UNKNOWN, never sent again, and shown in Settings;
 *   - a recipient DingTalk does not know, or an app that can no longer send: GAVE_UP, shown in Settings. So is a reply to
 *     a group that is gone or that the bot was removed from, and the group is switched off, since no event says so.
 *
 * `dingtalk_message` has it from before its send, so the router counts one still under way as posted (§5, rule 4).
 *
 * A card in the chat is drawn once more when its approval no longer waits, wherever it was answered: the worker finds that
 * in the approval itself, so nothing has to tell it. DingTalk applies one update once, so that is tried again after any
 * failure. What cannot be drawn stays as it was, and a click on it then finds the approval settled.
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
        where: { id: row.appId }, select: { ownerId: true, clientId: true, clientSecretEnc: true, robotCode: true, ownerStaffId: true, enabled: true, alertsInDingTalk: true, approvalsInDingTalk: true, showOrbit: true },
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
      if (sessionId !== null && conversationId !== null) {
        await this.prisma.dingTalkMessage.createMany({ data: [{ id: row.id, appId, conversationId, sessionId }], skipDuplicates: true });
      }
      const sender = { clientId: app.clientId, clientSecret, robotCode: app.robotCode };
      const heading = row.title ?? (session ? session.title : null) ?? '';
      const url = app.showOrbit ? row.url ?? orbitUrl({ sessionId }) : null;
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
        this.logger.log(`dingtalk app ${app.clientId}: ${what} was sent`);
        return;
      }
      const reason = describeFailure(result);
      if (mayHaveArrived(result)) {
        await this.posted(row, 'UNKNOWN', null, reason);
        this.logger.warn(`dingtalk app ${app.clientId}: whether ${what} arrived is not known, so it is not sent again (${reason})`);
        return;
      }
      const gone = row.isGroup && result.kind === 'refused' && GROUP_GONE_CODES.has(result.code);
      if (gone) await this.groupGone(appId, conversationId!, app.clientId, result.code);
      const again = !gone && row.attempts < DINGTALK_OUTBOX_MAX_ATTEMPTS && !(result.kind === 'undelivered' && result.reason === 'INVALID_RECIPIENT');
      await this.unsent(row, again ? 'FAILED' : 'GAVE_UP', reason, result.kind === 'banned' ? result.until : undefined);
      this.logger.warn(
        `dingtalk app ${app.clientId}: ${what} was refused on attempt ${row.attempts} (${reason})${again ? '' : '; it is given up on'}`,
      );
    } catch (error) {
      // The database or a bug, not DingTalk's answer. Once the call was made the row waits for its lease, and is UNKNOWN then.
      this.logger.warn(`dingtalk outbox row ${row.id} failed on attempt ${row.attempts}: ${messageOf(error)}`);
      if (!called) await this.unsent(row, row.attempts < DINGTALK_OUTBOX_MAX_ATTEMPTS ? 'FAILED' : 'GAVE_UP', messageOf(error)).catch(() => undefined);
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
