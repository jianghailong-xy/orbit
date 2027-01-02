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
export const MAX_CODE_ATTEMPTS = 5;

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
    this.takeCooldown(cooldownKey);

    const channel = await readEmailChannel(this.prisma);
    if (!channel) {
      this.sendCooldown.refund(cooldownKey);
      throw signupDisabled();
    }

    await this.issueAndDeliver({
      purpose: 'SIGNUP',
      email,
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
    this.takeCooldown(cooldownKey);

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

  private takeCooldown(key: string): void {
    try {
      this.sendCooldown.take(key);
    } catch {
      throw new HttpException(
        {
          code: 'CODE_COOLDOWN',
          message: 'Please wait a minute before requesting another verification code',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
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
      this.sendCooldown.refund(input.cooldownKey);
      this.log.error(`Resend failed to send ${input.purpose} verification email: ${result.error}`);
      throw emailSendFailed();
    }
  }

  private async checkActiveCode(
    purpose: VerificationEmailPurpose,
    emailLower: string,
    code: string,
  ): Promise<{ id: string; email: string }> {
    const now = new Date();
    const row = await this.prisma.emailVerificationCode.findFirst({
      where: {
        purpose,
        emailLower,
        consumedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: MAX_CODE_ATTEMPTS },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, email: true, codeHash: true },
    });
    if (!row) throw invalidCode();

    if (!hashesMatch(row.codeHash, codeHashOf(row.id, code))) {
      await this.recordWrongAttempt(row.id, now);
      throw invalidCode();
    }
    return { id: row.id, email: row.email };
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
    await this.prisma.emailVerificationCode.deleteMany({ where: { expiresAt: { lt: new Date() } } });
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

  private async recordWrongAttempt(id: string, now: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "email_verification_code"
      SET "attempts" = "attempts" + 1,
          "consumed_at" = CASE WHEN "attempts" + 1 >= ${MAX_CODE_ATTEMPTS} THEN ${now} ELSE "consumed_at" END
      WHERE "id" = ${id}::uuid AND "consumed_at" IS NULL`;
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
            attempts: { lt: MAX_CODE_ATTEMPTS },
          },
          data: { consumedAt: now },
        });
        if (claimed.count !== 1) throw invalidCode();

        const existing = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "user" WHERE lower("email") = ${input.emailLower} LIMIT 1`;
        if (existing.length > 0) throw emailAlreadyExists();

        const created = await tx.user.create({
          data: {
            email: input.email,
            name: input.name,
            passwordHash: input.passwordHash,
            role: 'MEMBER',
          },
        });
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
            attempts: { lt: MAX_CODE_ATTEMPTS },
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
