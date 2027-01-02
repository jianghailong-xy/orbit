import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { PRICE_LIST, uuidToBase62, type UiLanguage } from '@orbit/shared';
import { beforeBalance, billingView, coreHoursOf, currentPeriod, MICROS, periodAt } from '../accounts/billing';
import { availableBalance } from '../accounts/billing-ledger';
import {
  BILLING_EMAIL_EVERY_MS,
  type BillingDepletionReason,
  readAccountBilling,
} from '../accounts/billing-running';
import { billingEnabled, billingLimitsEnforced } from '../accounts/billing-switch';
import { billedUsage } from '../accounts/billing-usage';
import { ACCOUNT_STATE, accountOff } from '../auth/disabled-accounts';
import { parseUiLanguage, resolveAccountLocaleOrNull, resolveSessionInviteLocale, serverTranslator } from '../common/server-locale';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { MANAGED_RUNNER_GATE, MANAGED_RUNNERS_OFF, type ManagedRunnerGate } from '../managed-runners/managed-runner-gate';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret } from '../providers/provider-crypto';
import { renderAccountInviteEmail } from './account-invite-email.template';
import { type BillingNoticeSnapshot, renderBillingNoticeEmail } from './billing-notice-email.template';
import { renderJoinAnswerEmail } from './join-answer-email.template';
import { EmailSettingsService, inviteQueued, publicOrigin, readEmailSettings, welcomeQueued, type EmailChannel } from './email-settings.service';
import { sendViaResend } from './resend.client';
import { ownerNameOf, renderSessionInviteEmail } from './session-invite-email.template';
import { firstNameOf, renderWelcomeEmail, type RenderedEmail, type WelcomeSignIn } from './welcome-email.template';

/**
 * The email outbox (docs/welcome-email-design.md §3.3, migration 0517).
 *
 * A WELCOME row is written in the same transaction that creates the account (`enqueueWelcome`), so an
 * account and its row exist together or not at all, and `UNIQUE (kind, user_id)` keeps it to one. The
 * worker below claims due PENDING rows one at a time with `FOR UPDATE SKIP LOCKED` and holds that row
 * lock while it renders and sends: a second worker, on this replica or another, skips the row, so no
 * two send it. A worker that dies mid-send rolls its transaction back, the row stays PENDING with the
 * same Idempotency-Key, and Resend answers the next try with the first result instead of a second email.
 *
 * A SESSION_INVITE row (migration 0618, owner decision D7 = A) is written with a session guest's new invitation
 * (`enqueueSessionInvite`); `UNIQUE NULLS NOT DISTINCT (kind, user_id, session_id, invite_id)` keeps it to one per person and
 * session, so inviting again, after a Remove too, sends nothing more.
 *
 * An ACCOUNT_INVITE row (migration 2356) is written with an invitation to a team (`enqueueAccountInvite`), one per
 * invitation. It names the invitation in place of a user, since the person invited may have no account yet.
 *
 * A JOIN_ANSWER row (migration 2540) is written with the answer to somebody who asked to join a team (`enqueueJoinAnswer`),
 * one per request.
 */

export const WELCOME = 'WELCOME';
export const SESSION_INVITE = 'SESSION_INVITE';
export const ACCOUNT_INVITE = 'ACCOUNT_INVITE';
export const JOIN_ANSWER = 'JOIN_ANSWER';
export const BILLING_NOTICE = 'BILLING_NOTICE';
export const KNOWN_EMAIL_KINDS = [WELCOME, SESSION_INVITE, ACCOUNT_INVITE, JOIN_ANSWER, BILLING_NOTICE] as const;
/** What an invitation's row SKIPPED at send time says: the invitation ended, or its session went to the Trash, first. */
export const INVITE_NO_LONGER_LIVE = 'The invitation ended before the email was sent.';
export const BILLING_NOTICE_NO_LONGER_CURRENT = 'The billing notice is no longer current.';
export const UNKNOWN_EMAIL_KIND = 'Unknown email outbox kind.';
export const EMAIL_SENT_ACTIVITY = 'EMAIL_SENT';
export const EMAIL_FAILED_ACTIVITY = 'EMAIL_FAILED';
/** After the 1st, 2nd and 3rd failure; the 4th is FAILED (decision D4). */
export const RETRY_DELAYS_MS = [60_000, 10 * 60_000, 60 * 60_000] as const;
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
export const EMAIL_OUTBOX_POLL_MS = 15_000;
/** Longest a claim may hold its row: the send's 10-second timeout and the writes around it. */
const CLAIM_TX_TIMEOUT_MS = 60_000;

/** The Idempotency-Key of one attempt (resend.client.ts says why `keyAttempt` is in it). */
export function idempotencyKey(row: { id: string; kind: string; userId: string | null; generation: number; keyAttempt: number }): string {
  if (row.kind === ACCOUNT_INVITE) return `account-invite/${row.id}/${row.generation}/${row.keyAttempt}`;
  if (row.kind === JOIN_ANSWER) return `join-answer/${row.id}/${row.generation}/${row.keyAttempt}`;
  if (row.kind === SESSION_INVITE) return `session-invite/${row.id}/${row.generation}/${row.keyAttempt}`;
  if (row.kind === BILLING_NOTICE) return `billing-notice/${row.id}/${row.generation}/${row.keyAttempt}`;
  if (row.kind === WELCOME) return `welcome/${row.userId}/${row.generation}/${row.keyAttempt}`;
  return `unknown/${row.id}/${row.generation}/${row.keyAttempt}`;
}

/**
 * Writes the new account's welcome row inside the transaction that creates the account: PENDING when
 * the channel and the welcome toggle are on, SKIPPED otherwise (never sent later on its own).
 * `createdById` is the administrator who created it, null for a Google sign-up.
 */
export async function enqueueWelcome(
  tx: Prisma.TransactionClient,
  account: { id: string; email: string },
  createdById: string | null,
  locale?: UiLanguage | null,
): Promise<void> {
  const settings = await readEmailSettings(tx);
  const resolvedLocale: UiLanguage = parseUiLanguage(locale) ?? 'en';
  await tx.emailOutbox.create({
    data: {
      kind: WELCOME,
      userId: account.id,
      toAddress: account.email,
      createdById,
      locale: resolvedLocale,
      status: welcomeQueued(settings) ? 'PENDING' : 'SKIPPED',
    },
  });
}

/**
 * Writes a session invitation's row inside the transaction that writes the guest's new live invitation: PENDING
 * when the channel is on (the welcome toggle aside), SKIPPED otherwise. ON CONFLICT DO NOTHING: a person already
 * sent (or skipped) an invitation to this session gets no second row. `ownerId` is the owner who invited them.
 * Resolves the invited guest's explicit `uiLanguage` / latest `ClientVersion.locale` first, falling back to
 * the inviter's locale.
 */
export async function enqueueSessionInvite(
  tx: Prisma.TransactionClient,
  invite: { guestId: string; toAddress: string; sessionId: string; ownerId: string; locale?: UiLanguage | null },
): Promise<void> {
  const status = inviteQueued(await readEmailSettings(tx)) ? 'PENDING' : 'SKIPPED';
  const locale = parseUiLanguage(invite.locale) ?? await resolveSessionInviteLocale(tx, invite.guestId, invite.ownerId);
  await tx.$executeRaw`
    INSERT INTO "email_outbox" ("id", "kind", "user_id", "session_id", "to_address", "created_by_id", "locale", "status")
    VALUES (gen_random_uuid(), ${SESSION_INVITE}, ${invite.guestId}::uuid, ${invite.sessionId}::uuid, ${invite.toAddress},
            ${invite.ownerId}::uuid, ${locale}, ${status})
    ON CONFLICT DO NOTHING`;
}

/**
 * Writes a team invitation's row inside the transaction that writes the invitation: PENDING when the channel is on,
 * SKIPPED otherwise. Answers which.
 */
export async function enqueueAccountInvite(
  tx: Prisma.TransactionClient,
  invite: { id: string; email: string; invitedById: string },
): Promise<'PENDING' | 'SKIPPED'> {
  const status = inviteQueued(await readEmailSettings(tx)) ? 'PENDING' : 'SKIPPED';
  await tx.emailOutbox.create({
    data: { kind: ACCOUNT_INVITE, inviteId: invite.id, toAddress: invite.email, createdById: invite.invitedById, status },
  });
  return status;
}

/** Writes the row of an answer to a request to join, inside the transaction that answers it. */
export async function enqueueJoinAnswer(
  tx: Prisma.TransactionClient,
  answer: { requestId: string; userId: string; email: string; decidedById: string },
): Promise<void> {
  const status = inviteQueued(await readEmailSettings(tx)) ? 'PENDING' : 'SKIPPED';
  await tx.emailOutbox.create({
    data: { kind: JOIN_ANSWER, userId: answer.userId, joinRequestId: answer.requestId, toAddress: answer.email, createdById: answer.decidedById, status },
  });
}

const logger = new Logger('BillingNoticeEmail');

async function fanOutOneBillingNotice(
  prisma: PrismaClient,
  noticeId: string,
  owners: ReadonlyArray<{ userId: string; email: string; locale: UiLanguage }>,
  status: 'PENDING' | 'SKIPPED',
  at: Date,
): Promise<void> {
  await withTransactionRetry(
    prisma,
    async (tx) => {
      for (const owner of owners) {
        await tx.$executeRaw`
          INSERT INTO "email_outbox" ("id", "kind", "user_id", "billing_notice_id", "to_address", "locale", "status", "created_at", "next_attempt_at")
          VALUES (gen_random_uuid(), ${BILLING_NOTICE}, ${owner.userId}::uuid, ${noticeId}::uuid, ${owner.email}, ${owner.locale}, ${status}, ${at}, ${at})
          ON CONFLICT DO NOTHING`;
      }
      await tx.billingNotice.updateMany({ where: { id: noticeId, fannedOutAt: null }, data: { fannedOutAt: at } });
    },
    loggedRetry(logger, 'email.fanOutBillingNotice'),
  );
}

/**
 * Fans out unfanned `billing_notice` rows to every live OWNER of their account in a separate short transaction outside
 * `inSandboxAccount`, so the sweep never takes `user` (rank 10) after `account` (rank 12). Idempotent via `ON CONFLICT DO NOTHING`.
 */
export async function fanOutBillingNotices(prisma: PrismaClient, at: Date = new Date()): Promise<number> {
  const due = await prisma.billingNotice.findMany({
    where: { fannedOutAt: null },
    orderBy: { createdAt: 'asc' },
    take: 50,
    select: { id: true, accountId: true, createdAt: true },
  });
  if (due.length === 0) return 0;

  const status: 'PENDING' | 'SKIPPED' = inviteQueued(await readEmailSettings(prisma)) ? 'PENDING' : 'SKIPPED';
  let fanned = 0;

  for (const notice of due) {
    try {
      if (at.getTime() - notice.createdAt.getTime() > BILLING_EMAIL_EVERY_MS) {
        // Retire notices already older than 24 h so stale unfanned rows never hold the head of the batch.
        await fanOutOneBillingNotice(prisma, notice.id, [], status, at);
        fanned += 1;
        continue;
      }
      const account = await prisma.account.findUnique({
        where: { id: notice.accountId },
        select: {
          ...ACCOUNT_STATE,
          kind: true,
          user: { select: { id: true, email: true, preferences: true, closedAt: true, disabledAt: true } },
          members: {
            where: { removedAt: null, role: 'OWNER' },
            orderBy: { userId: 'asc' },
            select: { user: { select: { id: true, email: true, preferences: true, closedAt: true, disabledAt: true } } },
          },
        },
      });
      const rawUsers = !account || accountOff(account)
        ? []
        : account.kind === 'PERSONAL'
          ? (account.user ? [account.user] : [])
          : account.members.map((m) => m.user);
      const liveUsers = rawUsers
        .filter((u) => !u.closedAt && !u.disabledAt)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

      const owners: Array<{ userId: string; email: string; locale: UiLanguage }> = [];
      for (const user of liveUsers) {
        const locale = (await resolveAccountLocaleOrNull(prisma, user.id, user.preferences)) ?? 'en';
        owners.push({ userId: user.id, email: user.email, locale });
      }

      await fanOutOneBillingNotice(prisma, notice.id, owners, status, at);
      fanned += 1;
    } catch (error) {
      logger.warn(`billing notice ${notice.id}: fan-out failed and tries again next sweep: ${(error as Error).message}`);
    }
  }
  return fanned;
}

/** The row a claim locks. */
interface ClaimedRow {
  id: string;
  kind: string;
  /** Null for an ACCOUNT_INVITE row, which names its invitation instead. */
  userId: string | null;
  sessionId: string | null;
  inviteId: string | null;
  joinRequestId: string | null;
  billingNoticeId: string | null;
  toAddress: string;
  createdById: string | null;
  locale: string | null;
  attempts: number;
  generation: number;
  keyAttempt: number;
}

export interface EmailOutboxOptions {
  pollMs?: number;
  /** False: no loop; a spec calls `drain` itself. */
  loop?: boolean;
}
export const EMAIL_OUTBOX_OPTIONS = Symbol('EMAIL_OUTBOX_OPTIONS');

/** One loop per replica, sending what the outbox holds. */
@Injectable()
export class EmailOutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('EmailOutbox');
  private readonly options: EmailOutboxOptions;
  private readonly managedRunners: ManagedRunnerGate;
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private pass?: Promise<unknown>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: EmailSettingsService,
    @Optional() @Inject(EMAIL_OUTBOX_OPTIONS) options?: EmailOutboxOptions,
    @Optional() @Inject(MANAGED_RUNNER_GATE) managedRunners?: ManagedRunnerGate,
  ) {
    this.options = options ?? {};
    this.managedRunners = managedRunners ?? MANAGED_RUNNERS_OFF;
  }

  onModuleInit(): void {
    if (this.options.loop === false) return;
    this.running = true;
    this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    await this.pass;
  }

  private tick(): void {
    if (!this.running || this.pass) return;
    this.pass = this.drain()
      .catch((error) => this.log.error(`email outbox pass failed: ${(error as Error)?.message ?? String(error)}`))
      .finally(() => {
        this.pass = undefined;
        if (!this.running) return;
        this.timer = setTimeout(() => this.tick(), this.options.pollMs ?? EMAIL_OUTBOX_POLL_MS);
        this.timer.unref();
      });
  }

  /**
   * One pass: while the channel is on, send every due row, one claim at a time. While it is off — not
   * switched on, incomplete, or its key unreadable — rows wait as they are, spending no attempt. The
   * settings are read once per pass, so a save takes effect on the next one. Answers how many rows it
   * settled (sent, retried or failed).
   */
  async drain(now: () => Date = () => new Date()): Promise<number> {
    let channel: EmailChannel | null;
    try {
      channel = await this.settings.channel();
    } catch (error) {
      this.log.warn(`email channel unreadable: ${(error as Error).message}`);
      return 0;
    }
    if (!channel) return 0;
    let settled = 0;
    while (await this.sendOne(channel, now())) settled += 1;
    return settled;
  }

  /** Claims one due row, sends it, records what came of it. False when nothing was due. */
  async sendOne(channel: EmailChannel, now: Date): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<ClaimedRow[]>`
          SELECT "id", "kind", "user_id" AS "userId", "session_id" AS "sessionId", "invite_id" AS "inviteId", "join_request_id" AS "joinRequestId",
                 "billing_notice_id" AS "billingNoticeId", "to_address" AS "toAddress", "created_by_id" AS "createdById",
                 "locale", "attempts", "generation", "key_attempt" AS "keyAttempt"
          FROM "email_outbox"
          WHERE "status" = 'PENDING'
            AND "kind" IN ('WELCOME', 'SESSION_INVITE', 'ACCOUNT_INVITE', 'JOIN_ANSWER', 'BILLING_NOTICE')
            AND "next_attempt_at" <= ${now}
          ORDER BY "next_attempt_at"
          LIMIT 1
          FOR UPDATE SKIP LOCKED`;
        if (!row) return false;

        let mail: RenderedEmail | null = null;
        let skipReason = INVITE_NO_LONGER_LIVE;
        if (row.kind === SESSION_INVITE) {
          mail = await this.renderInvite(tx, row);
        } else if (row.kind === ACCOUNT_INVITE) {
          mail = await this.renderAccountInvite(tx, row, now);
        } else if (row.kind === JOIN_ANSWER) {
          mail = await this.renderJoinAnswer(tx, row);
        } else if (row.kind === BILLING_NOTICE) {
          mail = await this.renderBillingNotice(tx, row, now);
          skipReason = BILLING_NOTICE_NO_LONGER_CURRENT;
        } else if (row.kind === WELCOME) {
          mail = await this.renderWelcome(tx, row);
        } else {
          skipReason = UNKNOWN_EMAIL_KIND;
        }
        if (!mail) {
          await tx.emailOutbox.update({
            where: { id: row.id },
            data: { status: 'SKIPPED', lastError: skipReason, lastAttemptAt: now },
          });
          return true;
        }

        const result = await sendViaResend(
          channel.apiKey,
          { from: channel.from, to: row.toAddress, replyTo: channel.replyTo, ...mail },
          { idempotencyKey: idempotencyKey(row) },
        );

        if (result.outcome === 'SENT') {
          await tx.emailOutbox.update({
            where: { id: row.id },
            data: { status: 'SENT', sentAt: now, lastAttemptAt: now, lastError: null, providerMessageId: result.id || null },
          });
          await tx.activity.create({
            data: { actorId: null, type: EMAIL_SENT_ACTIVITY, payload: { kind: row.kind, userId: row.userId, ...subjectOf(row), to: row.toAddress, providerMessageId: result.id } },
          });
          return true;
        }

        const attempts = row.attempts + 1;
        const final = result.outcome === 'FAILED' || attempts >= MAX_ATTEMPTS;
        if (result.outcome === 'RETRY' && (result.status === 401 || result.status === 403)) {
          const what = row.kind === SESSION_INVITE
            ? 'session invitation email'
            : row.kind === ACCOUNT_INVITE
              ? 'team invitation email'
              : row.kind === JOIN_ANSWER
                ? 'answer to a request to join'
                : row.kind === BILLING_NOTICE
                  ? 'billing notice email'
                  : 'welcome email';
          this.log.error(`Resend refused the ${what} ${row.inviteId ? `of invitation ${row.inviteId}` : `to user ${row.userId}`}: ${result.error} — check the API key and the From domain on Admin → Email`);
        }
        await tx.emailOutbox.update({
          where: { id: row.id },
          data: {
            attempts,
            status: final ? 'FAILED' : 'PENDING',
            lastError: result.error,
            lastAttemptAt: now,
            nextAttemptAt: final ? now : new Date(now.getTime() + RETRY_DELAYS_MS[attempts - 1]),
            // An answered failure sent nothing, so the next try may use a new key; an unanswered one keeps it.
            keyAttempt: result.outcome === 'RETRY' && !result.answered ? row.keyAttempt : row.keyAttempt + 1,
          },
        });
        if (final) {
          await tx.activity.create({
            data: { actorId: null, type: EMAIL_FAILED_ACTIVITY, payload: { kind: row.kind, userId: row.userId, ...subjectOf(row), to: row.toAddress, attempts, error: result.error } },
          });
        }
        return true;
      },
      { timeout: CLAIM_TX_TIMEOUT_MS, maxWait: 10_000 },
    );
  }

  /** The welcome email of the row's account, as it reads now. */
  private async renderWelcome(tx: Prisma.TransactionClient, row: ClaimedRow): Promise<RenderedEmail> {
    const locale: UiLanguage = parseUiLanguage(row.locale) ?? 'en';
    const user = await tx.user.findUnique({ where: { id: row.userId! }, select: { name: true, passwordHash: true } });
    const admin = row.createdById
      ? await tx.user.findUnique({ where: { id: row.createdById }, select: { name: true, email: true } })
      : null;
    const adminName = admin ? admin.name?.trim() || admin.email : serverTranslator(locale).t('server.emailAdminDefaultName');
    const signIn: WelcomeSignIn = !row.createdById
      ? user?.passwordHash
        ? { kind: 'EMAIL_SIGNUP' }
        : { kind: 'GOOGLE_SIGNUP' }
      : user?.passwordHash
        ? { kind: 'ADMIN_PASSWORD', admin: adminName }
        : { kind: 'ADMIN_PASSWORDLESS', admin: adminName };
    return renderWelcomeEmail({
      firstName: firstNameOf(user?.name, row.toAddress),
      email: row.toAddress,
      origin: publicOrigin(),
      signIn,
      managedRunner: this.managedRunners.enabled,
      locale,
    });
  }

  /**
   * The invitation email, with the session's title and its owner's name as they read now; null when the person's
   * invitation is no longer live or the session is in the Trash, so nothing is sent.
   */
  private async renderInvite(tx: Prisma.TransactionClient, row: ClaimedRow): Promise<RenderedEmail | null> {
    const invitation = await tx.sessionGuest.findFirst({
      where: { sessionId: row.sessionId!, userId: row.userId!, removedAt: null, session: { deletedAt: null } },
      select: { session: { select: { title: true, owner: { select: { name: true, user: { select: { email: true } } } } } } },
    });
    if (!invitation) return null;
    const { owner } = invitation.session;
    const locale: UiLanguage = parseUiLanguage(row.locale)
      ?? await resolveSessionInviteLocale(tx, row.userId!, row.createdById);
    return renderSessionInviteEmail({
      // A team's account has a name and no email of its own.
      ownerName: ownerNameOf({ name: owner.name, email: owner.user?.email ?? owner.name }),
      sessionTitle: invitation.session.title,
      guestEmail: row.toAddress,
      origin: publicOrigin(),
      sessionPublicId: uuidToBase62(row.sessionId!),
      locale,
    });
  }

  /**
   * The team invitation email, with the team's and the inviter's names as they read now; null once the invitation was
   * accepted, revoked or ran out, so nothing is sent.
   */
  private async renderAccountInvite(tx: Prisma.TransactionClient, row: ClaimedRow, now: Date): Promise<RenderedEmail | null> {
    const invite = await tx.accountInvite.findFirst({
      where: { id: row.inviteId!, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
      select: {
        role: true, tokenEnc: true, expiresAt: true,
        account: { select: { name: true } },
        invitedBy: { select: { name: true, email: true } },
      },
    });
    if (!invite?.invitedBy) return null;
    return renderAccountInviteEmail({
      inviterName: ownerNameOf(invite.invitedBy),
      teamName: invite.account.name,
      role: invite.role,
      email: row.toAddress,
      expiresAt: invite.expiresAt,
      origin: publicOrigin(),
      token: decryptSecret(invite.tokenEnc),
    });
  }

  /** What came of a request to join; null once the team is deleted, or the person let in is out of it again. */
  private async renderJoinAnswer(tx: Prisma.TransactionClient, row: ClaimedRow): Promise<RenderedEmail | null> {
    const request = await tx.accountJoinRequest.findUnique({
      where: { id: row.joinRequestId! },
      select: {
        state: true,
        account: { select: { name: true, slug: true, closedAt: true, members: { where: { userId: row.userId!, removedAt: null }, select: { role: true } } } },
      },
    });
    if (!request || request.account.closedAt) return null;
    const { name, slug, members } = request.account;
    if (request.state === 'APPROVED' && members.length === 0) return null;
    return renderJoinAnswerEmail({ teamName: name, slug, joined: request.state === 'APPROVED', email: row.toAddress, origin: publicOrigin() });
  }

  /**
   * The 3-day daily billing forecast or stop email; null when billing or enforcement is off, the notice is more than 24 h
   * old (e.g. email was off for days), a warning was superseded by a later warning or stop in the same arming, the account
   * was closed, or the recipient is no longer an active OWNER of the account.
   */
  private async renderBillingNotice(tx: Prisma.TransactionClient, row: ClaimedRow, now: Date): Promise<RenderedEmail | null> {
    if (!billingEnabled() || !billingLimitsEnforced() || !row.billingNoticeId || !row.userId) return null;
    const notice = await tx.billingNotice.findUnique({
      where: { id: row.billingNoticeId },
      select: {
        id: true,
        accountId: true,
        kind: true,
        cycle: true,
        armedAt: true,
        step: true,
        depletionReason: true,
        planEnded: true,
        forecastMs: true,
        snapshot: true,
        createdAt: true,
        account: {
          select: {
            ...ACCOUNT_STATE,
            kind: true,
            name: true,
            slug: true,
            user: { select: { id: true, closedAt: true, disabledAt: true } },
            members: {
              where: { userId: row.userId, removedAt: null, role: 'OWNER' },
              select: { userId: true, user: { select: { closedAt: true, disabledAt: true } } },
            },
          },
        },
      },
    });
    if (!notice || accountOff(notice.account)) return null;
    if (now.getTime() - notice.createdAt.getTime() > BILLING_EMAIL_EVERY_MS) return null;

    if (notice.account.kind === 'PERSONAL') {
      if (notice.accountId !== row.userId || !notice.account.user || notice.account.user.closedAt || notice.account.user.disabledAt) {
        return null;
      }
    } else {
      const ownerMember = notice.account.members[0];
      if (!ownerMember || ownerMember.user.closedAt || ownerMember.user.disabledAt) return null;
    }

    if (notice.kind === 'WARN') {
      const newer = await tx.billingNotice.findFirst({
        where: {
          accountId: notice.accountId,
          OR: [
            { cycle: { gt: notice.cycle } },
            { cycle: notice.cycle, kind: 'STOP' },
            { cycle: notice.cycle, kind: 'WARN', step: { gt: notice.step } },
          ],
        },
        select: { id: true },
      });
      if (newer) return null;
    }

    const reading = await readAccountBilling(tx, notice.accountId, now, { includeEmailForecast: true });
    if (reading.disabled) return null;
    // Skip a pending warning if the account is already empty/unstarted or has topped up / entered a fresh period above 3 days.
    if (
      notice.kind === 'WARN'
      && (
        reading.unstarted
        || reading.unheldLeftMillicoreMs <= 0n
        || (reading.demand72hMillicoreMs !== null && reading.unheldLeftMillicoreMs > reading.demand72hMillicoreMs)
      )
    ) {
      return null;
    }

    const { billing, usage } = reading;
    const paid = currentPeriod(billing, now);
    const view = billingView(reading.kind, billing, now);
    const own = periodAt(billing, now);
    const before = own?.plan === 'FREE' ? beforeBalance(billing, own.startsAt) : null;
    const earlier = before && await billedUsage(tx, notice.accountId, before, before.endsAt);
    const usedCoreHours = coreHoursOf((earlier?.total ?? 0n) + (usage?.total ?? 0n));

    let money: {
      currency: 'USD' | 'CNY';
      available: number;
      coreHourPrice: number | null;
      extraCost: number;
      spendCap: number | null;
    } | null = null;
    if (billing) {
      const coreHourPriceMicros = own?.coreHourPriceMicros ?? (view.plan === 'FREE' ? PRICE_LIST[billing.currency].CORE_HOUR : null);
      const { availableMicros } = reading.balance ?? await availableBalance(tx, notice.accountId, now);
      const amountOf = (micros: bigint) => Number(micros) / MICROS;
      money = {
        currency: billing.currency,
        available: amountOf(availableMicros),
        coreHourPrice: coreHourPriceMicros === null ? null : amountOf(coreHourPriceMicros),
        extraCost: amountOf(usage?.extraCostMicros ?? 0n),
        spendCap: billing.spendCapMicros === null ? null : amountOf(billing.spendCapMicros),
      };
    }

    const rawSnap = (notice.snapshot && typeof notice.snapshot === 'object' && !Array.isArray(notice.snapshot)
      ? notice.snapshot
      : {}) as Partial<BillingNoticeSnapshot>;
    const snapshot: BillingNoticeSnapshot = {
      serviceNames: Array.isArray(rawSnap.serviceNames) ? rawSnap.serviceNames.filter((s): s is string => typeof s === 'string') : [],
      linuxSandboxes: typeof rawSnap.linuxSandboxes === 'number' ? rawSnap.linuxSandboxes : 0,
      ephemeralCounts: rawSnap.ephemeralCounts && typeof rawSnap.ephemeralCounts === 'object' ? rawSnap.ephemeralCounts : {},
    };
    const locale: UiLanguage = parseUiLanguage(row.locale) ?? 'en';

    return renderBillingNoticeEmail({
      kind: notice.kind === 'STOP' ? 'STOP' : 'WARN',
      accountKind: notice.account.kind,
      teamName: notice.account.kind === 'TEAM' ? notice.account.name : null,
      teamSlug: notice.account.kind === 'TEAM' ? notice.account.slug : null,
      recipientEmail: row.toAddress,
      origin: publicOrigin(),
      locale,
      depletionReason: notice.depletionReason as BillingDepletionReason,
      planEnded: notice.planEnded,
      forecastMs: notice.forecastMs,
      plan: view.plan,
      seats: view.seats,
      renews: reading.kind === 'PERSONAL' || paid?.renews === true,
      period: view.period
        ? {
          startsAt: new Date(view.period.startsAt),
          endsAt: new Date(view.period.endsAt),
          includedCoreHours: view.period.includedCoreHours,
        }
        : null,
      usedCoreHours,
      money,
      snapshot,
    });
  }
}

/** The session, invitation or billing notice an activity row names, for a row that has one. */
function subjectOf(row: ClaimedRow): { sessionId?: string; inviteId?: string; billingNoticeId?: string } {
  return {
    ...(row.sessionId && { sessionId: row.sessionId }),
    ...(row.inviteId && { inviteId: row.inviteId }),
    ...(row.billingNoticeId && { billingNoticeId: row.billingNoticeId }),
  };
}

/**
 * An administrator's Send welcome email (§3.5): a FAILED or SKIPPED row back to PENDING, due now, with
 * its attempts cleared and a new generation, so it is sent under a new Idempotency-Key. A SENT or PENDING
 * row, and an account with no row (it existed before the outbox), are answered unchanged.
 */
export async function resendWelcome(prisma: PrismaService, userId: string): Promise<{ status: string } | null> {
  const { count } = await prisma.emailOutbox.updateMany({
    where: { kind: WELCOME, userId, status: { in: ['FAILED', 'SKIPPED'] } },
    data: {
      status: 'PENDING',
      attempts: 0,
      generation: { increment: 1 },
      keyAttempt: 0,
      nextAttemptAt: new Date(),
      lastError: null,
    },
  });
  const row = await prisma.emailOutbox.findFirst({ where: { kind: WELCOME, userId }, select: { status: true } });
  if (!row) return null;
  return { status: count === 1 ? 'PENDING' : row.status };
}
