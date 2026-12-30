import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, type User } from '@prisma/client';
import type { UiLanguage } from '@orbit/shared';
import { timingSafeEqual } from 'node:crypto';
import { generateToken, sha256 } from '../common/crypto.util';
import { enqueueWelcome } from '../email/email-outbox';
import { PrismaService } from '../prisma/prisma.service';
import { encryptSecret } from '../providers/provider-crypto';
import { SharedRateLimiter } from '../shared/public-surface.guard';
import { USER_NAME_MAX_CHARS } from '../users/dto';
import { AuthService } from './auth.service';
import { accountDisabled } from './disabled-accounts';
import { IDENTITY_LINKED_ACTIVITY } from './google-login.service';
import { s256 } from './google-oauth.client';
import {
  APPLE,
  AppleSignInClient,
  appleAuthorizationUrl,
  appleIsAuthoritative,
  appleNonceHash,
  appleRedirectUri,
  parseAppleCallbackName,
  type AppleSignInConfig,
  type VerifiedAppleIdentity,
  verifyAppleIdentityToken,
} from './apple-sign-in';

export const APPLE_SIGN_IN_RATE_LIMIT = { max: 30, windowMs: 60_000 };
/** How long a started web Apple sign-in may take to come back from Apple. */
export const APPLE_FLOW_TTL_MS = 10 * 60_000;
/** How long the callback's one-time ticket may wait for its exchange. */
export const APPLE_TICKET_TTL_MS = 2 * 60_000;
/** Pending flows across the deployment before /start refuses with APPLE_SIGN_IN_BUSY. */
export const APPLE_PENDING_FLOW_CAP = 10_000;

/** A PKCE S256 challenge: 43 base64url characters, the unpadded sha256 (RFC 7636 §4.2). */
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** A PKCE code verifier (RFC 7636 §4.1). */
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export type AppleStartRefusal = 'APPLE_NOT_CONFIGURED' | 'APPLE_BAD_REQUEST' | 'APPLE_RATE_LIMITED' | 'APPLE_SIGN_IN_BUSY';

export type AppleCallbackError =
  | 'APPLE_FLOW_EXPIRED'
  | 'APPLE_CANCELLED'
  | 'APPLE_SIGN_IN_FAILED'
  | 'APPLE_NOT_CONFIGURED';

export type AppleCallbackOutcome = { ticket: string } | { error: AppleCallbackError };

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

const flowMismatch = () =>
  new BadRequestException({
    code: 'APPLE_FLOW_MISMATCH',
    message: 'This Sign in with Apple has expired, was already used, or was started elsewhere — sign in again',
  });

interface SignedInUser {
  id: string;
  email: string;
  name: string;
}

interface EmailMatch extends SignedInUser {
  linked: boolean;
  disabled: boolean;
}

interface RedeemedAppleFlow {
  intent: string;
  clientChallenge: string;
  ticketExpiresAt: Date | null;
  claims: unknown;
}

interface StoredAppleFlowClaims {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  isPrivateEmail: boolean;
  clientId: string;
  name: string | null;
  authorizationCode: string | null;
}

export interface AppleSignInInput {
  host?: string;
  identityToken: string;
  rawNonce: string;
  authorizationCode?: string;
  /** The name Apple gave the app, only at an Apple ID's first sign-in to it; used only to open an account. */
  name?: string;
  visitor: string;
  locale?: UiLanguage;
}

/** Two digests in one encoding — sha256 hex, or an S256 challenge — compared in constant time. */
function sameDigest(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The name of an account an Apple sign-in opens: Apple's, cut to the longest name allowed, or the email's local part. */
function signupName(name: string | undefined, email: string): string {
  const cut = Array.from(name?.trim() ?? '').slice(0, USER_NAME_MAX_CHARS).join('').trim();
  return cut || email.split('@')[0];
}

function storedClaimsOf(claims: unknown): {
  identity: VerifiedAppleIdentity;
  name: string | undefined;
  authorizationCode: string | undefined;
} | null {
  if (claims === null || typeof claims !== 'object') return null;
  const value = claims as Partial<StoredAppleFlowClaims>;
  if (
    typeof value.sub !== 'string' || value.sub === ''
    || typeof value.clientId !== 'string' || value.clientId === ''
    || typeof value.emailVerified !== 'boolean'
    || typeof value.isPrivateEmail !== 'boolean'
    || (value.email !== null && typeof value.email !== 'string')
  ) {
    return null;
  }
  return {
    identity: {
      sub: value.sub,
      email: value.email,
      emailVerified: value.emailVerified,
      isPrivateEmail: value.isPrivateEmail,
      clientId: value.clientId,
    },
    name: typeof value.name === 'string' && value.name !== '' ? value.name : undefined,
    authorizationCode: typeof value.authorizationCode === 'string' && value.authorizationCode !== ''
      ? value.authorizationCode
      : undefined,
  };
}

/**
 * Signing in with Apple from both the native Apple apps and the web login page:
 *  - Native (`signIn`): verify the identity token Apple signed, resolve the Orbit account by §5.2's
 *    rules, keep a refresh token when a signing key is configured, and issue the session.
 *  - Web (`startWeb`, `callback`, `exchange`): store a short-lived `oauth_login_flow` row with
 *    `provider = 'apple'`, verify Apple's `form_post` identity token in `callback`, issue a 2-minute
 *    one-time ticket, and in `exchange` redeem the ticket with the browser tab's PKCE verifier and
 *    resolve the Orbit account through the exact same `resolve` path as iPhone.
 */
@Injectable()
export class AppleLoginService {
  private readonly log = new Logger('AppleSignIn');
  private readonly limiter = new SharedRateLimiter(APPLE_SIGN_IN_RATE_LIMIT, 'too many Apple sign-ins from this address, slow down');
  private readonly startLimiter = new SharedRateLimiter(
    APPLE_SIGN_IN_RATE_LIMIT,
    'too many Apple sign-ins started from this address, slow down',
  );
  private readonly exchangeLimiter = new SharedRateLimiter(
    APPLE_SIGN_IN_RATE_LIMIT,
    'too many Apple sign-in tickets presented from this address, slow down',
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly apple: AppleSignInClient,
    private readonly auth: AuthService,
  ) {}

  async signIn(input: AppleSignInInput) {
    const config = this.apple.config();
    if (!config || config.clientIds.length === 0) throw notConfigured();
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
    const user = await this.resolveWithRetry(identity, config.signup, input.name, input.locale);
    if (input.authorizationCode) await this.keepRefreshToken(config, identity, user.id, input.authorizationCode);
    return this.auth.completeLogin(user, input.host);
  }

  /** Start a web Sign in with Apple flow; returns Apple's authorize URL + binding cookie or a refusal code. */
  async startWeb(input: {
    codeChallenge?: unknown;
    visitor: string;
  }): Promise<{ authorizationUrl: string; binding: string } | { refused: AppleStartRefusal }> {
    const config = this.apple.config();
    if (!config?.webClientId) return { refused: 'APPLE_NOT_CONFIGURED' };
    if (typeof input.codeChallenge !== 'string' || !S256_CHALLENGE.test(input.codeChallenge)) {
      return { refused: 'APPLE_BAD_REQUEST' };
    }
    try {
      this.startLimiter.take(input.visitor);
    } catch (error: unknown) {
      if (error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS) {
        return { refused: 'APPLE_RATE_LIMITED' };
      }
      throw error;
    }
    const pending = await this.prisma.oAuthLoginFlow.count({ where: { status: 'PENDING', expiresAt: { gt: new Date() } } });
    if (pending >= APPLE_PENDING_FLOW_CAP) return { refused: 'APPLE_SIGN_IN_BUSY' };
    await this.sweep();
    const state = generateToken(32);
    const rawNonce = generateToken(32);
    const binding = generateToken(32);
    await this.openFlow({
      stateHash: sha256(state),
      bindingHash: sha256(binding),
      nonce: rawNonce,
      clientChallenge: input.codeChallenge,
      expiresAt: new Date(Date.now() + APPLE_FLOW_TTL_MS),
    });
    const authorizationUrl = appleAuthorizationUrl({
      clientId: config.webClientId,
      redirectUri: appleRedirectUri(),
      state,
      nonceHash: appleNonceHash(rawNonce),
    });
    return { authorizationUrl, binding };
  }

  /** Handle Apple's `form_post` callback: verify state, binding cookie and identity token, then issue a one-time ticket. */
  async callback(
    body: { state?: unknown; code?: unknown; idToken?: unknown; user?: unknown; error?: unknown },
    bindings: readonly string[],
  ): Promise<AppleCallbackOutcome> {
    const flow = typeof body.state === 'string' && body.state !== ''
      ? await this.prisma.oAuthLoginFlow.findUnique({ where: { stateHash: sha256(body.state) } })
      : null;
    if (!flow || flow.provider !== APPLE || flow.status !== 'PENDING') return { error: 'APPLE_FLOW_EXPIRED' };
    const refuse = async (error: AppleCallbackError): Promise<AppleCallbackOutcome> => {
      await this.burn(flow.id);
      return { error };
    };
    if (flow.expiresAt.getTime() <= Date.now()) return refuse('APPLE_FLOW_EXPIRED');
    if (!bindings.some((binding) => sameDigest(sha256(binding), flow.bindingHash))) return refuse('APPLE_FLOW_EXPIRED');
    if (body.error !== undefined && body.error !== '') return refuse('APPLE_CANCELLED');
    const config = this.apple.config();
    if (!config?.webClientId) return refuse('APPLE_NOT_CONFIGURED');
    if (typeof body.idToken !== 'string' || body.idToken === '') return refuse('APPLE_SIGN_IN_FAILED');
    const verdict = await verifyAppleIdentityToken(body.idToken, {
      clientIds: [config.webClientId],
      rawNonce: flow.nonce,
      now: Date.now(),
      keyFor: (kid) => this.apple.keyFor(kid),
    });
    if (!verdict.ok) {
      this.log.warn(`web identity token refused: ${verdict.reason}`);
      return refuse('APPLE_SIGN_IN_FAILED');
    }
    const name = parseAppleCallbackName(body.user) ?? null;
    const authorizationCode = typeof body.code === 'string' && body.code !== '' ? body.code : null;
    const claims: StoredAppleFlowClaims = { ...verdict.identity, name, authorizationCode };
    const ticket = generateToken(32);
    if (!(await this.authenticate(flow.id, claims, sha256(ticket)))) {
      return { error: 'APPLE_FLOW_EXPIRED' };
    }
    return { ticket };
  }

  /** Exchange the callback's one-time ticket + PKCE verifier for an Orbit session. */
  async exchange(input: { host?: string; ticket: string; codeVerifier: string; visitor: string; locale?: UiLanguage }) {
    const config = this.apple.config();
    if (!config?.webClientId) throw notConfigured();
    this.exchangeLimiter.take(input.visitor);
    const flow = await this.redeem(sha256(input.ticket));
    if (
      !flow
      || flow.ticketExpiresAt === null || flow.ticketExpiresAt.getTime() <= Date.now()
      || !CODE_VERIFIER.test(input.codeVerifier) || !sameDigest(s256(input.codeVerifier), flow.clientChallenge)
      || flow.intent !== 'LOGIN'
    ) {
      throw flowMismatch();
    }
    const stored = storedClaimsOf(flow.claims);
    if (!stored) throw flowMismatch();
    const user = await this.resolveWithRetry(stored.identity, config.signup, stored.name, input.locale);
    if (stored.authorizationCode) {
      await this.keepRefreshToken(config, stored.identity, user.id, stored.authorizationCode, appleRedirectUri());
    }
    return this.auth.completeLogin(user, input.host);
  }

  private resolveWithRetry(
    identity: VerifiedAppleIdentity,
    signup: boolean,
    name: string | undefined,
    locale?: UiLanguage,
  ): Promise<SignedInUser> {
    return this.resolve(identity, signup, name, locale).catch((error: unknown) => {
      // Two first sign-ins of one Apple ID at once: the unique keys let one link or open the account
      // and fail the other's write, which then reads again and finds it linked.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      return this.resolve(identity, signup, name, locale);
    });
  }

  /** §5.2's order, for an Apple ID. */
  private async resolve(
    identity: VerifiedAppleIdentity,
    signup: boolean,
    name: string | undefined,
    locale?: UiLanguage,
  ): Promise<SignedInUser> {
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
      return this.link(identity, identity.email, match, name, locale);
    }
    if (!signup) throw refused('APPLE_ACCOUNT_NOT_FOUND');
    return this.link(identity, identity.email, null, name, locale);
  }

  private async openFlow(flow: {
    stateHash: string;
    bindingHash: string;
    nonce: string;
    clientChallenge: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.prisma.oAuthLoginFlow.create({
      data: {
        provider: APPLE,
        intent: 'LOGIN',
        client: 'WEB',
        stateHash: flow.stateHash,
        bindingHash: flow.bindingHash,
        nonce: flow.nonce,
        providerCodeVerifier: '',
        clientChallenge: flow.clientChallenge,
        clientState: null,
        linkUserId: null,
        expiresAt: flow.expiresAt,
      },
    });
  }

  private async sweep(): Promise<void> {
    await this.prisma.oAuthLoginFlow.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  }

  private async burn(id: string): Promise<void> {
    await this.prisma.oAuthLoginFlow.deleteMany({ where: { id, status: 'PENDING' } });
  }

  private async authenticate(id: string, claims: StoredAppleFlowClaims, ticketHash: string): Promise<boolean> {
    const ticketExpiresAt = new Date(Date.now() + APPLE_TICKET_TTL_MS);
    const { count } = await this.prisma.oAuthLoginFlow.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'AUTHENTICATED', claims: { ...claims }, ticketHash, ticketExpiresAt, expiresAt: ticketExpiresAt },
    });
    return count === 1;
  }

  private async redeem(ticketHash: string): Promise<RedeemedAppleFlow | null> {
    const rows = await this.prisma.$queryRaw<RedeemedAppleFlow[]>`
      DELETE FROM "oauth_login_flow" WHERE "ticket_hash" = ${ticketHash} AND "provider" = ${APPLE} AND "status" = 'AUTHENTICATED'
      RETURNING "intent", "client_challenge" AS "clientChallenge", "ticket_expires_at" AS "ticketExpiresAt", "claims"`;
    return rows[0] ?? null;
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
  private link(
    identity: VerifiedAppleIdentity,
    email: string,
    user: SignedInUser | null,
    name: string | undefined,
    locale?: UiLanguage,
  ): Promise<SignedInUser> {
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
      if (!user) await enqueueWelcome(tx, account, null, locale);
      return { id: account.id, email: account.email, name: account.name };
    });
  }

  /**
   * With a Sign in with Apple key, trade the authorization code for Apple's refresh token and keep it,
   * encrypted, on the identity — the only use is revoking it when the account is deleted. A failure
   * is logged and the sign-in stands.
   */
  private async keepRefreshToken(
    config: AppleSignInConfig,
    identity: VerifiedAppleIdentity,
    userId: string,
    code: string,
    redirectUri?: string,
  ): Promise<void> {
    if (!config.signingKey) return;
    const refreshToken = await this.apple.refreshTokenFor(code, identity.clientId, config.signingKey, redirectUri);
    if (!refreshToken) return;
    const sealed = encryptSecret(JSON.stringify({ clientId: identity.clientId, refreshToken }));
    await this.prisma.userIdentity.updateMany({
      where: { provider: APPLE, subject: identity.sub, userId },
      data: { refreshTokenEnc: sealed },
    });
  }
}
