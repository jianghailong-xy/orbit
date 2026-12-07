import { ForbiddenException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma, type User } from '@prisma/client';
import { enqueueWelcome } from '../email/email-outbox';
import { PrismaService } from '../prisma/prisma.service';
import { encryptSecret } from '../providers/provider-crypto';
import { SharedRateLimiter } from '../shared/public-surface.guard';
import { USER_NAME_MAX_CHARS } from '../users/dto';
import { AuthService } from './auth.service';
import { accountDisabled } from './disabled-accounts';
import { IDENTITY_LINKED_ACTIVITY } from './google-login.service';
import {
  APPLE,
  AppleSignInClient,
  appleIsAuthoritative,
  type AppleSignInConfig,
  type VerifiedAppleIdentity,
  verifyAppleIdentityToken,
} from './apple-sign-in';

export const APPLE_SIGN_IN_RATE_LIMIT = { max: 30, windowMs: 60_000 };

/**
 * Why a verified Apple ID has no Orbit account to sign in as — the same cases, in the same order, as
 * a Google sign-in's (docs/google-sign-in-design.md §5.2), each answered 403 with its code and a
 * sentence the person can act on.
 */
const RESOLUTION_REFUSALS = {
  SETUP_REQUIRED: 'This Orbit server has no accounts yet — create its first administrator at /setup, with an email and a password',
  APPLE_EMAIL_MISSING: "Apple didn't share an email address for this Apple ID — sign in with your password or Google instead",
  APPLE_EMAIL_AMBIGUOUS: 'More than one Orbit account uses this email address, differing only in letter case — ask an administrator to correct them',
  APPLE_ACCOUNT_MISMATCH: 'The Orbit account with this email address is connected to a different Apple ID — sign in with that one, or with your password',
  APPLE_EMAIL_NOT_AUTHORITATIVE: "Apple can't vouch that this email address is still yours — sign in with your password or Google instead",
  APPLE_ACCOUNT_NOT_FOUND: 'No Orbit account signs in with this Apple ID — ask an administrator to create one for your email address',
} as const;

const refused = (code: keyof typeof RESOLUTION_REFUSALS) => new ForbiddenException({ code, message: RESOLUTION_REFUSALS[code] });

const notConfigured = () =>
  new NotFoundException({ code: 'APPLE_NOT_CONFIGURED', message: 'Sign in with Apple is not set up on this Orbit server' });

const failed = () =>
  new UnauthorizedException({ code: 'APPLE_SIGN_IN_FAILED', message: "Apple's answer could not be verified — try signing in again" });

interface SignedInUser {
  id: string;
  email: string;
  name: string;
}

interface EmailMatch extends SignedInUser {
  linked: boolean;
  disabled: boolean;
}

export interface AppleSignInInput {
  identityToken: string;
  rawNonce: string;
  authorizationCode?: string;
  /** The name Apple gave the app, only at an Apple ID's first sign-in to it; used only to open an account. */
  name?: string;
  visitor: string;
}

/** The name of an account an Apple sign-in opens: Apple's, cut to the longest name allowed, or the email's local part. */
function signupName(name: string | undefined, email: string): string {
  const cut = Array.from(name?.trim() ?? '').slice(0, USER_NAME_MAX_CHARS).join('').trim();
  return cut || email.split('@')[0];
}

/**
 * Signing in with Apple from the apps: verify the identity token Apple signed, find the Orbit account
 * by the rules a Google sign-in follows (§5.2) — the one the Apple ID is linked to, the one its
 * authoritative email links it to now, or one opened for it when APPLE_SIGN_IN_SIGNUP is `open` —
 * and issue the session `POST /auth/login` answers. There is no flow to hold: the app talks to Apple
 * itself, and the token's nonce, signature, audience and expiry are what tie it to this sign-in.
 */
@Injectable()
export class AppleLoginService {
  private readonly log = new Logger('AppleSignIn');
  private readonly limiter = new SharedRateLimiter(APPLE_SIGN_IN_RATE_LIMIT, 'too many Apple sign-ins from this address, slow down');

  constructor(
    private readonly prisma: PrismaService,
    private readonly apple: AppleSignInClient,
    private readonly auth: AuthService,
  ) {}

  async signIn(input: AppleSignInInput) {
    const config = this.apple.config();
    if (!config) throw notConfigured();
    this.limiter.take(input.visitor);
    const verdict = await verifyAppleIdentityToken(input.identityToken, {
      clientIds: config.clientIds,
      rawNonce: input.rawNonce,
      now: Date.now(),
      keyFor: (kid) => this.apple.keyFor(kid),
    });
    if (!verdict.ok) {
      this.log.warn(`identity token refused: ${verdict.reason}`);
      throw failed();
    }
    const identity = verdict.identity;
    const user = await this.resolve(identity, config.signup, input.name).catch((error: unknown) => {
      // Two first sign-ins of one Apple ID at once: the unique keys let one link or open the account
      // and fail the other's write, which then reads again and finds it linked.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      return this.resolve(identity, config.signup, input.name);
    });
    if (input.authorizationCode) await this.keepRefreshToken(config, identity, user.id, input.authorizationCode);
    return this.auth.completeLogin(user);
  }

  /** §5.2's order, for an Apple ID. */
  private async resolve(identity: VerifiedAppleIdentity, signup: boolean, name: string | undefined): Promise<SignedInUser> {
    const linked = await this.signInLinked(identity);
    if (linked) return linked;
    if ((await this.prisma.user.count()) === 0) throw refused('SETUP_REQUIRED');
    if (!identity.email) throw refused('APPLE_EMAIL_MISSING');
    const matches = await this.usersByEmail(identity.email);
    if (matches.length > 1) throw refused('APPLE_EMAIL_AMBIGUOUS');
    if (matches.length === 1) {
      const [match] = matches;
      if (match.disabled) throw accountDisabled();
      if (match.linked) throw refused('APPLE_ACCOUNT_MISMATCH');
      if (!appleIsAuthoritative(identity)) throw refused('APPLE_EMAIL_NOT_AUTHORITATIVE');
      return this.link(identity, identity.email, match, name);
    }
    if (!signup) throw refused('APPLE_ACCOUNT_NOT_FOUND');
    return this.link(identity, identity.email, null, name);
  }

  /** The account this Apple ID is linked to, its identity brought up to date; null when none. */
  private async signInLinked(identity: VerifiedAppleIdentity): Promise<User | null> {
    const linked = await this.prisma.userIdentity.findUnique({
      where: { provider_subject: { provider: APPLE, subject: identity.sub } },
      include: { user: true },
    });
    if (!linked) return null;
    if (linked.user.disabledAt) throw accountDisabled();
    await this.prisma.userIdentity.update({
      where: { id: linked.id },
      data: { ...(identity.email ? { email: identity.email } : {}), lastSignInAt: new Date() },
    });
    return linked.user;
  }

  private usersByEmail(email: string): Promise<EmailMatch[]> {
    return this.prisma.$queryRaw<EmailMatch[]>`
      SELECT u."id", u."email", u."name",
        EXISTS (SELECT 1 FROM "user_identity" i WHERE i."user_id" = u."id" AND i."provider" = ${APPLE}) AS "linked",
        u."disabled_at" IS NOT NULL AS "disabled"
      FROM "user" u WHERE lower(u."email") = lower(${email})
      LIMIT 2`;
  }

  /**
   * Link the Apple ID to `user` (AUTO), or to an account opened for it now (SIGNUP) with no password,
   * and record it in Activity — in one transaction, as a Google link is.
   */
  private link(identity: VerifiedAppleIdentity, email: string, user: SignedInUser | null, name: string | undefined): Promise<SignedInUser> {
    return this.prisma.$transaction(async (tx) => {
      const account = user ?? await tx.user.create({
        data: { email, name: signupName(name, email), role: 'MEMBER', passwordHash: null },
      });
      await tx.userIdentity.create({
        data: { userId: account.id, provider: APPLE, subject: identity.sub, email, lastSignInAt: new Date() },
      });
      await tx.activity.create({
        data: {
          actorId: account.id,
          type: IDENTITY_LINKED_ACTIVITY,
          payload: { provider: APPLE, email, method: user ? 'AUTO' : 'SIGNUP' },
          credentialKind: 'LOGIN',
        },
      });
      if (!user) await enqueueWelcome(tx, account, null);
      return { id: account.id, email: account.email, name: account.name };
    });
  }

  /**
   * With a Sign in with Apple key, trade the authorization code for Apple's refresh token and keep it,
   * encrypted, on the identity — the only use is revoking it when the account is deleted. A failure
   * is logged and the sign-in stands.
   */
  private async keepRefreshToken(config: AppleSignInConfig, identity: VerifiedAppleIdentity, userId: string, code: string): Promise<void> {
    if (!config.signingKey) return;
    const refreshToken = await this.apple.refreshTokenFor(code, identity.clientId, config.signingKey);
    if (!refreshToken) return;
    const sealed = encryptSecret(JSON.stringify({ clientId: identity.clientId, refreshToken }));
    await this.prisma.userIdentity.updateMany({
      where: { provider: APPLE, subject: identity.sub, userId },
      data: { refreshTokenEnc: sealed },
    });
  }
}
