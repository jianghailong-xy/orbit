import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomBytes, randomUUID } from 'node:crypto';
import { generateToken, hashPassword, sha256, verifyPassword } from '../common/crypto.util';
import { MANAGED_RUNNER_SIGN_IN, type ManagedRunnerSignIn } from '../managed-runners/managed-runner-sign-in';
import { PrismaService } from '../prisma/prisma.service';
import { SharedRateLimiter } from '../shared/public-surface.guard';
import { accountDisabled } from './disabled-accounts';
import { PatService } from './pat.service';

/** Refresh-token lifetime (sliding — each rotation issues a fresh one with a new window). */
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * What the password login checks an account without a password against (docs/google-sign-in-design.md
 * §5.1): a salt and a key no password derives, so the attempt costs one scrypt and fails exactly as a
 * wrong password does — the same 401, after the same work.
 */
const NO_PASSWORD = `${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;

/**
 * How many wrong passwords the password login takes before it answers 429. Only wrong ones add up: an
 * attempt counts while its password is being checked, which is what holds a burst to the budget, and
 * is given back when the password is right, so signing in correctly does not use the budget up. An
 * address's budget is loose, as the other sign-in doors' is, because one address can be a whole
 * office; an account's is what bounds guessing that arrives from many addresses. It is a window that
 * slides, not a lock: an account somebody else keeps guessing at is refused for minutes at a time,
 * and its signed-in sessions and its Google or Apple sign-in go on working. Each apiserver process
 * counts on its own, as every limiter here does.
 */
export const PASSWORD_LOGIN_ADDRESS_LIMIT = { max: 30, windowMs: 60_000 };
export const PASSWORD_LOGIN_ACCOUNT_LIMIT = { max: 10, windowMs: 10 * 60_000 };

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly pats: PatService,
    // What a sign-in asks of managed runners; a module graph without them has nothing here.
    @Optional() @Inject(MANAGED_RUNNER_SIGN_IN) private readonly managedRunners?: ManagedRunnerSignIn,
  ) {}

  private readonly addressAttempts = new SharedRateLimiter(
    PASSWORD_LOGIN_ADDRESS_LIMIT,
    'too many failed sign-in attempts from this address, try again in a minute',
  );
  private readonly accountAttempts = new SharedRateLimiter(
    PASSWORD_LOGIN_ACCOUNT_LIMIT,
    'too many failed sign-in attempts for this account, try again in a few minutes',
  );

  async login(rawEmail: string, password: string, visitor: string, host?: string) {
    const email = rawEmail.trim();
    const accountKey = email.toLowerCase();
    // Spent before the account is read or a key derived, so attempts sent at once share one budget
    // and an attempt past it costs nothing. The account's is keyed by the lowercased address, whether
    // or not there is such an account, so mixed-case guesses share one budget and the refusal says nothing.
    this.addressAttempts.take(visitor);
    this.accountAttempts.take(accountKey);
    const user = await this.findLoginUser(email, accountKey);
    if (!user || !(await verifyPassword(password, user.passwordHash ?? NO_PASSWORD))) {
      throw new UnauthorizedException('invalid credentials');
    }
    this.addressAttempts.refund(visitor);
    this.accountAttempts.refund(accountKey);
    // Only past the password (docs/google-sign-in-design.md §5.5): that an account is disabled is said
    // to whoever holds its password, and to nobody guessing one.
    if (user.disabledAt) throw accountDisabled();
    return this.completeLogin(user, host);
  }

  private async findLoginUser(email: string, emailLower: string) {
    const exact = await this.prisma.user.findUnique({ where: { email } });
    if (exact) return exact;
    if (email !== emailLower) {
      const lowered = await this.prisma.user.findUnique({ where: { email: emailLower } });
      if (lowered) return lowered;
    }
    if (typeof this.prisma.$queryRaw !== 'function') return null;
    const matches = await this.prisma.$queryRaw<
      Array<{ id: string; email: string; name: string; passwordHash: string | null; disabledAt: Date | null }>
    >`
      SELECT "id", "email", "name", "password_hash" AS "passwordHash", "disabled_at" AS "disabledAt"
      FROM "user"
      WHERE lower("email") = ${emailLower}
      LIMIT 2`;
    return matches.length === 1 ? matches[0] : null;
  }

  /**
   * The one exit every sign-in leaves by — the password, the first-run bootstrap and a Google ticket
   * (docs/google-sign-in-design.md §9.2) — so they answer alike: the access token, the refresh token
   * and the user, whichever way the person signed in. What has to follow a sign-in, such as the managed
   * runner's provisioning intent (docs/managed-runner-design.md), goes here, after the tokens are
   * issued. A refresh is not a sign-in and does not come through here. Every sign-in starts a new
   * login session (docs/push-login-session-design.md).
   */
  async completeLogin(user: { id: string; email: string; name: string }, host?: string) {
    const issued = await this.tokenFor(user.id, user.email, user.name);
    // Only the gateway-preserved Host counts. A local or unknown host leaves the first real login eligible.
    const rawHost = host?.toLowerCase().replace(/:443$/, '');
    const signupSite = rawHost === 'www.orbitd.work' ? 'orbitd.work' : rawHost;
    if (signupSite === 'orbitd.work' || signupSite === 'orbitd.io') {
      await this.prisma.user.updateMany({ where: { id: user.id, signupSite: null }, data: { signupSite } });
    }
    // Off, it returns at once; on, it records intent and never throws, so the session above stands.
    await this.managedRunners?.signedIn(user);
    return issued;
  }

  /** Whether the deployment still has zero users — drives the web's first-run /setup flow. */
  async getSetupStatus() {
    const count = await this.prisma.user.count();
    return { needsSetup: count === 0 };
  }

  /**
   * First-run setup: create the very first user and return a session token so the
   * browser is logged straight in. Only works while the system has zero users — that
   * zero-user check is the sole gate (trust-on-first-use): the first caller to reach
   * /setup becomes the deployment's ADMIN.
   */
  async bootstrap(email: string, name: string | undefined, password: string, host?: string) {
    // Closes the door the moment an account exists; a later caller reliably hits this.
    if ((await this.prisma.user.count()) > 0) {
      throw new ConflictException('setup already completed');
    }
    const finalName = name?.trim() || email.split('@')[0];
    // The first user is the deployment's operator, so seed them as ADMIN — the fresh-install
    // counterpart to migration 0040, which promotes the earliest account on an *existing*
    // deployment. Without this, a new install's first user would default to MEMBER and be
    // locked out of the admin area (and thus unable to add anyone else).
    const user = await this.prisma.user.create({
      data: {
        email: email.trim(),
        name: finalName,
        passwordHash: hashPassword(password),
        role: 'ADMIN',
      },
    });
    return this.completeLogin(user, host);
  }

  /**
   * Personal access tokens keep working across a password change unless the person asks to revoke
   * them too (§11.3) — a script should not stop because a password changed. Answers how many tokens
   * this revoked.
   */
  async changePassword(userId: string, currentPassword: string, newPassword: string, revokeAccessTokens = false) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    // An account without a password signs in with Google only (docs/google-sign-in-design.md §5.4):
    // it has no current password to give, and is told so — a 400, for the reason below. It
    // sets its first one after confirming with Google (GoogleLoginService.setPassword), or an
    // administrator's password reset gives it one.
    if (user?.passwordHash === null) {
      throw new BadRequestException({
        code: 'PASSWORD_NOT_SET',
        message: 'This account signs in with Google and has no password to change — set one on your profile page on the web, or ask an administrator',
      });
    }
    // Wrong current password returns 400, not 401: the web client treats any 401 as an
    // expired session and force-logs-out, which must not happen while filling this form.
    if (!user?.passwordHash || !(await verifyPassword(currentPassword, user.passwordHash))) {
      throw new BadRequestException('current password is incorrect');
    }
    if (await verifyPassword(newPassword, user.passwordHash)) {
      throw new BadRequestException('new password must be different from the current password');
    }
    // The tokens before the password: a request that fails between the two has ended the tokens it
    // was asked to and left the old password, which a retry finishes — never a new password with
    // tokens still working that the person meant to end.
    const revokedAccessTokens = revokeAccessTokens ? await this.pats.revokeAll(userId, 'PASSWORD_CHANGED') : 0;
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: hashPassword(newPassword) },
    });
    return { success: true, revokedAccessTokens };
  }

  /**
   * Swap a valid refresh token for a fresh access+refresh pair (rotation). The presented token
   * is consumed atomically; replaying an already-consumed token signals theft, so the family it was
   * rotated in — its login session — is revoked and the call fails (forcing a real re-login). The new
   * pair stays in the presented token's login session; a token issued before sessions starts one.
   */
  async refresh(refreshToken: string) {
    const tokenHash = sha256(refreshToken);
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: { select: { disabledAt: true } } },
    });
    if (!row) throw new UnauthorizedException('invalid refresh token');
    // A disabled account (docs/google-sign-in-design.md §5.5) is told so whatever became of the token:
    // disabling it revoked every one, and a client presenting one is owed the reason, not a replay.
    // `user` is a required relation, so a stored token always comes with one; the optional read is
    // for stand-ins that answer with the token row alone, which the check after the claim still covers.
    if (row.user?.disabledAt) throw accountDisabled();
    if (row.revokedAt) {
      // A consumed/revoked token replayed → treat as theft of its login session: revoke every live
      // token of that session. The account's other sessions stand: revoking them is silent (their
      // access tokens work on until they run out), and each one's next refresh would then be a replay
      // that ended every other session in turn. A token from before sessions names none, so it is
      // refused and revokes nothing.
      if (row.loginSessionId) {
        await this.prisma.refreshToken.updateMany({
          where: { loginSessionId: row.loginSessionId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      throw new UnauthorizedException('refresh token reuse detected');
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('refresh token expired');
    }
    // Atomically consume the presented token; a concurrent double-submit that lost the race
    // sees count 0 and is rejected without minting a second token.
    const claimed = await this.prisma.refreshToken.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (claimed.count !== 1) throw new UnauthorizedException('invalid refresh token');
    const user = await this.prisma.user.findUnique({ where: { id: row.userId } });
    if (!user) throw new UnauthorizedException('invalid refresh token');
    // Disabled since the token was read.
    if (user.disabledAt) throw accountDisabled();
    return this.tokenFor(user.id, user.email, user.name, row.loginSessionId ?? undefined);
  }

  /** Revoke a refresh token (sign-out). Idempotent: an unknown/already-revoked token is a no-op. */
  async logout(refreshToken: string) {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { success: true };
  }

  /**
   * The access token names its login session as `sid`, so a push registration made with it is
   * tied to that session (docs/push-login-session-design.md). A new session unless one is continued.
   */
  private async tokenFor(userId: string, email: string, name: string, loginSessionId: string = randomUUID()) {
    const accessToken = await this.jwt.signAsync({ sub: userId, email, sid: loginSessionId });
    const refreshToken = await this.issueRefreshToken(userId, loginSessionId);
    return { accessToken, refreshToken, user: { id: userId, email, name } };
  }

  /** Mint a fresh opaque refresh token, persist only its hash, and return the plaintext (shown once). */
  private async issueRefreshToken(userId: string, loginSessionId: string): Promise<string> {
    const token = generateToken(32);
    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
        loginSessionId,
      },
    });
    return token;
  }
}
