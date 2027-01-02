import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { UiLanguage } from '@orbit/shared';
import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { hashPassword, sha256 } from '../common/crypto.util';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { enqueueWelcome } from '../email/email-outbox';
import { publicOrigin, readEmailChannel, type EmailChannel } from '../email/email-settings.service';
import { sendViaResend, type SendResult } from '../email/resend.client';
import { renderVerificationCodeEmail, type VerificationEmailPurpose } from '../email/verification-code-email.template';
import { PrismaService } from '../prisma/prisma.service';
import { SharedRateLimiter } from '../shared/public-surface.guard';
import { USER_NAME_MAX_CHARS } from '../users/dto';
import { AuthService } from './auth.service';
import { accountDisabled } from './disabled-accounts';
import { SignInProvidersService } from './sign-in-providers.service';

export const VERIFICATION_CODE_TTL_MS = 10 * 60_000;
export const VERIFICATION_CODE_COOLDOWN_MS = 60_000;
export const VERIFICATION_CODE_RETENTION_MS = 24 * 60 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;
export const EMAIL_CODE_HOURLY_MAX = 5;
export const EMAIL_CODE_DAILY_MAX = 15;

export const EMAIL_CODE_SEND_ADDRESS_LIMIT = { max: 10, windowMs: 10 * 60_000 };
export const EMAIL_CODE_VERIFY_ADDRESS_LIMIT = { max: 20, windowMs: 10 * 60_000 };

export const ACCOUNT_SIGNUP_ACTIVITY = 'account.signup';
export const PASSWORD_RESET_ACTIVITY = 'password.reset';

function codeHashOf(id: string, code: string): string {
  return sha256(`${id}:${code}`);
}

function hashesMatch(leftHex: string, rightHex: string): boolean {
  const left = Buffer.from(leftHex, 'utf8');
  const right = Buffer.from(rightHex, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function signupName(rawName: string | undefined, email: string): string {
  const cut = Array.from(rawName?.trim() ?? '').slice(0, USER_NAME_MAX_CHARS).join('').trim();
  return cut || email.split('@')[0];
}

function generateSixDigitCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

const invalidCode = () =>
  new BadRequestException({
    code: 'INVALID_VERIFICATION_CODE',
    message: 'Invalid or expired verification code — check the 6-digit code or request a new one',
  });

const emailAlreadyExists = () =>
  new ConflictException({
    code: 'EMAIL_ALREADY_EXISTS',
    message: 'An account with this email address already exists — sign in instead, or reset your password',
  });

const signupDisabled = () =>
  new ForbiddenException({
    code: 'EMAIL_SIGNUP_DISABLED',
    message: 'Email sign-up is not enabled on this server',
  });

const passwordResetDisabled = () =>
  new ForbiddenException({
    code: 'PASSWORD_RESET_DISABLED',
    message: 'Password reset by email is not available on this server',
  });

const setupRequired = () =>
  new ForbiddenException({
    code: 'SETUP_REQUIRED',
    message: 'This Orbit server has no accounts yet — create its first administrator at /setup, with an email and a password',
  });

const emailSendFailed = () =>
  new ServiceUnavailableException({
    code: 'EMAIL_SEND_FAILED',
    message: "Couldn't send the verification email right now — try again in a moment, or ask an administrator to check Admin → Email",
  });

const codeCooldown = () =>
  new HttpException(
    {
      code: 'CODE_COOLDOWN',
      message: 'Please wait a minute before requesting another verification code',
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );

const codeRateLimited = () =>
  new HttpException(
    {
      code: 'CODE_RATE_LIMITED',
      message: 'Too many verification codes requested for this email address — try again later',
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );

interface MatchedUser {
  id: string;
  email: string;
  name: string;
  disabled: boolean;
  closed: boolean;
}

@Injectable()
export class EmailAuthService {
  private readonly log = new Logger('EmailAuth');

  private readonly sendByAddress = new SharedRateLimiter(
    EMAIL_CODE_SEND_ADDRESS_LIMIT,
    'too many verification code requests from this address, try again in a few minutes',
  );
  private readonly sendCooldown = new SharedRateLimiter(
    { max: 1, windowMs: VERIFICATION_CODE_COOLDOWN_MS },
    'please wait a minute before requesting another code',
  );
  private readonly sendHourlyByEmail = new SharedRateLimiter(
    { max: EMAIL_CODE_HOURLY_MAX, windowMs: 60 * 60_000 },
    'too many verification codes requested for this email address, try again later',
  );
  private readonly verifyByAddress = new SharedRateLimiter(
    EMAIL_CODE_VERIFY_ADDRESS_LIMIT,
    'too many verification attempts from this address, try again in a few minutes',
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly signIn: SignInProvidersService,
  ) {}

  async sendSignupCode(input: { email: string; visitor: string; locale?: UiLanguage }): Promise<{ sent: true }> {
    const email = input.email.trim();
    const emailLower = email.toLowerCase();
    const methods = await this.signIn.methods();
    if (!methods.emailSignup) throw signupDisabled();
    if ((await this.prisma.user.count()) === 0) throw setupRequired();

    this.sendByAddress.take(input.visitor);
    const existing = await this.usersByEmail(emailLower);
    if (existing.length > 0) throw emailAlreadyExists();

    const cooldownKey = `SIGNUP:${emailLower}`;
    this.takeEmailSendBudget(cooldownKey);

    const channel = await readEmailChannel(this.prisma);
    if (!channel) {
      this.refundEmailSendBudget(cooldownKey);
      throw signupDisabled();
    }

    await this.issueAndDeliver({
      purpose: 'SIGNUP',
      email: emailLower,
      emailLower,
      channel,
      cooldownKey,
      locale: input.locale,
    });
    return { sent: true };
  }

  async verifySignup(input: {
    email: string;
    code: string;
    password: string;
    name?: string;
    visitor: string;
    host?: string;
    locale?: UiLanguage;
  }) {
    const email = input.email.trim();
    const emailLower = email.toLowerCase();
    const code = input.code.trim();
    const methods = await this.signIn.methods();
    if (!methods.emailSignup) throw signupDisabled();
    if ((await this.prisma.user.count()) === 0) throw setupRequired();

    this.verifyByAddress.take(input.visitor);
    if (!/^\d{6}$/.test(code)) throw invalidCode();

    const active = await this.checkActiveCode('SIGNUP', emailLower, code);
    const created = await this.createAccount({
      codeRowId: active.id,
      email: active.email,
      emailLower,
      name: signupName(input.name, active.email),
      passwordHash: hashPassword(input.password),
      locale: input.locale,
    });
    this.verifyByAddress.refund(input.visitor);
    return this.auth.completeLogin(created, input.host);
  }

  async sendPasswordResetCode(input: { email: string; visitor: string; locale?: UiLanguage }): Promise<{ sent: true }> {
    const email = input.email.trim();
    const emailLower = email.toLowerCase();
    const channel = await readEmailChannel(this.prisma);
    if (!channel) throw passwordResetDisabled();

    this.sendByAddress.take(input.visitor);
    const cooldownKey = `PASSWORD_RESET:${emailLower}`;
    this.takeEmailSendBudget(cooldownKey);

    // Anti-enumeration: non-existent, ambiguous-case, disabled and closed accounts return { sent: true }
    // without sending mail or disclosing whether an account matched.
    const matches = await this.usersByEmail(emailLower);
    if (matches.length !== 1 || matches[0].disabled || matches[0].closed) {
      return { sent: true };
    }

    await this.issueAndDeliver({
      purpose: 'PASSWORD_RESET',
      email: matches[0].email,
      emailLower,
      channel,
      cooldownKey,
      locale: input.locale,
    });
    return { sent: true };
  }

  async verifyPasswordReset(input: {
    email: string;
    code: string;
    newPassword: string;
    visitor: string;
    host?: string;
  }) {
    const email = input.email.trim();
    const emailLower = email.toLowerCase();
    const code = input.code.trim();
    const channel = await readEmailChannel(this.prisma);
    if (!channel) throw passwordResetDisabled();

    this.verifyByAddress.take(input.visitor);
    if (!/^\d{6}$/.test(code)) throw invalidCode();

    const active = await this.checkActiveCode('PASSWORD_RESET', emailLower, code);
    const updated = await this.applyPasswordReset({
      codeRowId: active.id,
      emailLower,
      passwordHash: hashPassword(input.newPassword),
    });
    this.verifyByAddress.refund(input.visitor);
    return this.auth.completeLogin(updated, input.host);
  }

  private takeEmailSendBudget(key: string): void {
    try {
      this.sendCooldown.take(key);
    } catch {
      throw codeCooldown();
    }
    try {
      this.sendHourlyByEmail.take(key);
    } catch {
      this.sendCooldown.refund(key);
      throw codeRateLimited();
    }
  }

  private refundEmailSendBudget(key: string): void {
    this.sendCooldown.refund(key);
    this.sendHourlyByEmail.refund(key);
  }

  private async issueAndDeliver(input: {
    purpose: VerificationEmailPurpose;
    email: string;
    emailLower: string;
    channel: EmailChannel;
    cooldownKey: string;
    locale?: UiLanguage;
  }): Promise<void> {
    await this.sweep();
    const id = randomUUID();
    const code = generateSixDigitCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + VERIFICATION_CODE_TTL_MS);
    await this.storeCode({
      id,
      purpose: input.purpose,
      emailLower: input.emailLower,
      email: input.email,
      codeHash: codeHashOf(id, code),
      now,
      expiresAt,
    });

    const rendered = renderVerificationCodeEmail({
      purpose: input.purpose,
      code,
      email: input.email,
      origin: publicOrigin(),
      locale: input.locale,
    });
    const result: SendResult = await sendViaResend(
      input.channel.apiKey,
      {
        from: input.channel.from,
        to: input.email,
        replyTo: input.channel.replyTo,
        ...rendered,
      },
      { idempotencyKey: `verify-${input.purpose.toLowerCase()}/${id}` },
    );

    if (result.outcome !== 'SENT') {
      await this.discardCode(id);
      this.refundEmailSendBudget(input.cooldownKey);
      this.log.error(`Resend failed to send ${input.purpose} verification email: ${result.error}`);
      throw emailSendFailed();
    }
  }

  private async checkActiveCode(
    purpose: VerificationEmailPurpose,
    emailLower: string,
    code: string,
  ): Promise<{ id: string; email: string }> {
    const claimed = await this.claimCodeAttempt(purpose, emailLower, new Date());
    if (!claimed || !hashesMatch(claimed.codeHash, codeHashOf(claimed.id, code))) {
      throw invalidCode();
    }
    return { id: claimed.id, email: claimed.email };
  }

  private async claimCodeAttempt(
    purpose: VerificationEmailPurpose,
    emailLower: string,
    now: Date,
  ): Promise<{ id: string; email: string; codeHash: string } | null> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string; email: string; codeHash: string }>>`
      UPDATE "email_verification_code"
      SET "attempts" = "attempts" + 1
      WHERE "id" = (
        SELECT "id"
        FROM "email_verification_code"
        WHERE "purpose" = ${purpose}
          AND "email_lower" = ${emailLower}
          AND "consumed_at" IS NULL
          AND "expires_at" > ${now}
          AND "attempts" < ${MAX_CODE_ATTEMPTS}
        ORDER BY "created_at" DESC
        LIMIT 1
        FOR UPDATE
      )
      RETURNING "id", "email", "code_hash" AS "codeHash"`;
    return rows[0] ?? null;
  }

  private usersByEmail(emailLower: string): Promise<MatchedUser[]> {
    return this.prisma.$queryRaw<MatchedUser[]>`
      SELECT u."id", u."email", u."name",
        u."disabled_at" IS NOT NULL AS "disabled",
        u."closed_at" IS NOT NULL AS "closed"
      FROM "user" u
      WHERE lower(u."email") = ${emailLower}
      LIMIT 2`;
  }

  private async sweep(): Promise<void> {
    await this.prisma.emailVerificationCode.deleteMany({
      where: { expiresAt: { lt: new Date(Date.now() - VERIFICATION_CODE_RETENTION_MS) } },
    });
  }

  private async storeCode(input: {
    id: string;
    purpose: VerificationEmailPurpose;
    emailLower: string;
    email: string;
    codeHash: string;
    now: Date;
    expiresAt: Date;
  }): Promise<void> {
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const dayAgo = new Date(input.now.getTime() - VERIFICATION_CODE_RETENTION_MS);
        const recent = await tx.emailVerificationCode.findMany({
          where: {
            purpose: input.purpose,
            emailLower: input.emailLower,
            createdAt: { gt: dayAgo },
          },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        });
        if (recent.length > 0 && input.now.getTime() - recent[0].createdAt.getTime() < VERIFICATION_CODE_COOLDOWN_MS) {
          throw codeCooldown();
        }
        const hourAgoMs = input.now.getTime() - 60 * 60_000;
        const inLastHour = recent.filter((r) => r.createdAt.getTime() > hourAgoMs).length;
        if (inLastHour >= EMAIL_CODE_HOURLY_MAX || recent.length >= EMAIL_CODE_DAILY_MAX) {
          throw codeRateLimited();
        }

        await tx.emailVerificationCode.updateMany({
          where: { purpose: input.purpose, emailLower: input.emailLower, consumedAt: null },
          data: { consumedAt: input.now },
        });
        await tx.emailVerificationCode.create({
          data: {
            id: input.id,
            purpose: input.purpose,
            emailLower: input.emailLower,
            email: input.email,
            codeHash: input.codeHash,
            expiresAt: input.expiresAt,
          },
        });
      },
      loggedRetry(this.log, 'emailAuth.storeCode'),
    );
  }

  private async discardCode(id: string): Promise<void> {
    await this.prisma.emailVerificationCode.deleteMany({ where: { id } });
  }

  private async createAccount(input: {
    codeRowId: string;
    email: string;
    emailLower: string;
    name: string;
    passwordHash: string;
    locale?: UiLanguage;
  }): Promise<{ id: string; email: string; name: string }> {
    return withTransactionRetry(
      this.prisma,
      async (tx) => {
        const now = new Date();
        const claimed = await tx.emailVerificationCode.updateMany({
          where: {
            id: input.codeRowId,
            consumedAt: null,
            expiresAt: { gt: now },
            attempts: { lte: MAX_CODE_ATTEMPTS },
          },
          data: { consumedAt: now },
        });
        if (claimed.count !== 1) throw invalidCode();

        const existing = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "user" WHERE lower("email") = ${input.emailLower} LIMIT 1`;
        if (existing.length > 0) throw emailAlreadyExists();

        let created: { id: string; email: string; name: string };
        try {
          created = await tx.user.create({
            data: {
              email: input.emailLower,
              name: input.name,
              passwordHash: input.passwordHash,
              role: 'MEMBER',
            },
          });
        } catch (err) {
          if ((err as { code?: string })?.code === 'P2002') throw emailAlreadyExists();
          throw err;
        }
        await tx.activity.create({
          data: {
            actorId: created.id,
            type: ACCOUNT_SIGNUP_ACTIVITY,
            payload: { method: 'EMAIL', email: created.email },
            credentialKind: 'LOGIN',
          },
        });
        await enqueueWelcome(tx, created, null, input.locale);
        return { id: created.id, email: created.email, name: created.name };
      },
      loggedRetry(this.log, 'emailAuth.createAccount'),
    );
  }

  private async applyPasswordReset(input: {
    codeRowId: string;
    emailLower: string;
    passwordHash: string;
  }): Promise<{ id: string; email: string; name: string }> {
    return withTransactionRetry(
      this.prisma,
      async (tx) => {
        const now = new Date();
        const claimed = await tx.emailVerificationCode.updateMany({
          where: {
            id: input.codeRowId,
            consumedAt: null,
            expiresAt: { gt: now },
            attempts: { lte: MAX_CODE_ATTEMPTS },
          },
          data: { consumedAt: now },
        });
        if (claimed.count !== 1) throw invalidCode();

        const matches = await tx.$queryRaw<MatchedUser[]>`
          SELECT u."id", u."email", u."name",
            u."disabled_at" IS NOT NULL AS "disabled",
            u."closed_at" IS NOT NULL AS "closed"
          FROM "user" u
          WHERE lower(u."email") = ${input.emailLower}
          LIMIT 2`;
        if (matches.length !== 1 || matches[0].closed) throw invalidCode();
        if (matches[0].disabled) throw accountDisabled();

        const target = matches[0];
        await tx.user.update({
          where: { id: target.id },
          data: { passwordHash: input.passwordHash },
        });
        await tx.refreshToken.updateMany({
          where: { userId: target.id, revokedAt: null },
          data: { revokedAt: now },
        });
        await tx.activity.create({
          data: {
            actorId: target.id,
            type: PASSWORD_RESET_ACTIVITY,
            payload: { method: 'EMAIL' },
            credentialKind: 'LOGIN',
          },
        });
        return { id: target.id, email: target.email, name: target.name };
      },
      loggedRetry(this.log, 'emailAuth.applyPasswordReset'),
    );
  }
}
