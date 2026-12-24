import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Inject,
  NotFoundException,
  Logger,
  Optional,
  Param,
  Patch,
  Post,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PublicIdPipe } from '../common/public-id';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { DisabledAccounts } from '../auth/disabled-accounts';
import { GoogleLoginService } from '../auth/google-login.service';
import { Impersonation, USER_IMPERSONATED_ACTIVITY } from '../auth/impersonation';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { PatService } from '../auth/pat.service';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { DriveQuotaService } from '../drive/drive-quota.service';
import { WELCOME } from '../email/email-outbox';
import { deleteAccountSandboxRows, purgeAccountSandboxes } from '../managed-runners/sandbox-account-deletion';
import { deleteAccountServiceRows, purgeAccountServices } from '../managed-runners/service-account-deletion';
import type { ServiceLifecycle } from '../managed-runners/service-lifecycle';
import { SERVICE_LIFECYCLE } from '../managed-runners/service-sweep';
import { SANDBOX_RUNTIME, type SandboxRuntime } from '../managed-runners/sandbox-worker';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from './admin-role.guard';
import { CreateUserDto, ImpersonateDto, SetDisabledDto, SetDriveQuotaDto, UpdateRoleDto } from './dto';
import { SIGN_IN_METHODS_SELECT, signInMethodsOf } from './sign-in-methods';
import { createOrResetUser } from './users.util';

/** The Activity rows of an account disabled and enabled again (docs/google-sign-in-design.md §5.5): the administrator's. */
export const USER_DISABLED_ACTIVITY = 'user.disabled';
export const USER_ENABLED_ACTIVITY = 'user.enabled';
/** The Activity row of an account's Drive quota changed by an administrator: the administrator's, with the quota before and after. */
export const USER_DRIVE_QUOTA_ACTIVITY = 'user.drive_quota';

/**
 * The administrators who can still sign in — what "the last admin" counts (§5.5): a disabled
 * administrator administers nothing.
 */
const ENABLED_ADMINS = { role: 'ADMIN', disabledAt: null } satisfies Prisma.UserWhereInput;

/** Owned runners, workspaces, sessions and tasks hold foreign keys the delete does not cascade: said, not a 500. */
const stillOwns = () => new ConflictException('user still owns runners, workspaces, or tasks — remove those first');

/**
 * When an account last used Orbit, and through what: the latest of its apps' requests — `client_version`,
 * written at most hourly per app, so it can trail by up to an hour — and its access tokens' uses. Null when it
 * has used neither. An administrator viewing Orbit as the account is neither (ClientVersionInterceptor).
 */
export function lastActiveOf(
  apps: Array<{ kind: string; lastSeenAt: Date }>,
  tokens: Array<{ lastUsedAt: Date | null }>,
): { at: Date; via: string } | null {
  let last: { at: Date; via: string } | null = null;
  for (const app of apps) if (!last || app.lastSeenAt > last.at) last = { at: app.lastSeenAt, via: app.kind };
  for (const token of tokens) if (token.lastUsedAt && (!last || token.lastUsedAt > last.at)) last = { at: token.lastUsedAt, via: 'token' };
  return last;
}

/**
 * Role-gated operator area: managing user accounts from the web UI. Every route needs
 * a signed-in ADMIN — JwtAuthGuard sets the user, AdminRoleGuard checks the role per
 * request.
 */
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin')
export class AdminController {
  private readonly log = new Logger(AdminController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pats: PatService,
    private readonly google: GoogleLoginService,
    // AuthModule provides it everywhere. Without it (a test harness) there is no set to read again.
    @Optional() private readonly disabledAccounts?: DisabledAccounts,
    // AuthModule provides it everywhere. A test harness without it never views another account.
    @Optional() private readonly impersonation?: Impersonation,
    // DriveModule provides it. A test harness without it lists no Drive quota or usage.
    @Optional() private readonly driveQuota?: DriveQuotaService,
    // ManagedRunnerModule provides it, null where this server has no sandbox runtime.
    @Optional() @Inject(SANDBOX_RUNTIME) private readonly sandboxes?: SandboxRuntime | null,
    @Optional() @Inject(SERVICE_LIFECYCLE) private readonly services?: ServiceLifecycle | null,
  ) {}

  /**
   * Every account, oldest first, each with how it signs in, when it was disabled, null while it is
   * not (docs/google-sign-in-design.md §6), when it last used Orbit (`lastActiveOf`), and when its
   * profile photo was set — the version the list fetches it by (`users/:id/avatar`), null while it
   * has none, as on `me` — and its welcome email's status, last error and last attempt, null when it
   * has none.
   */
  @Get('users')
  async listUsers() {
    const users = await this.prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
        disabledAt: true,
        driveQuotaBytes: true,
        driveQuotaUnlimited: true,
        avatar: { select: { updatedAt: true } },
        ...SIGN_IN_METHODS_SELECT,
        clientVersions: { select: { kind: true, lastSeenAt: true } },
        personalAccessTokens: { where: { lastUsedAt: { not: null } }, orderBy: { lastUsedAt: 'desc' }, take: 1, select: { lastUsedAt: true } },
        emailOutbox: { where: { kind: WELCOME }, select: { status: true, lastError: true, lastAttemptAt: true, updatedAt: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const driveUsage = await this.driveQuota?.usageByOwner();
    return users.map(({ avatar, passwordHash, identities, clientVersions, personalAccessTokens, emailOutbox, driveQuotaBytes, driveQuotaUnlimited, ...user }) => ({
      ...user,
      // What the account's Drive keeps (versions and Trash too) and its quota (docs/mocks/drive-account-quota); absent
      // where no DriveQuotaService is provided.
      ...(this.driveQuota && driveUsage
        ? { driveUsedBytes: driveUsage.get(user.id) ?? 0, driveQuota: this.driveQuota.quotaOf({ driveQuotaBytes, driveQuotaUnlimited }) }
        : {}),
      avatarUpdatedAt: avatar?.updatedAt ?? null,
      signInMethods: signInMethodsOf({ passwordHash, identities }),
      lastActive: lastActiveOf(clientVersions, personalAccessTokens),
      // The account's welcome email (docs/welcome-email-design.md §3.5); null for one created before the outbox.
      welcomeEmail: emailOutbox[0] ?? null,
    }));
  }

  /**
   * An account's profile photo, as its bytes: what the list draws in the account's avatar, fetched by
   * the `avatarUpdatedAt` its row answers — with the administrator's token, as `users/me/avatar` is
   * with the account's own. 404 while the account has none.
   */
  @Get('users/:id/avatar')
  async userAvatar(@Param('id', PublicIdPipe) id: string): Promise<StreamableFile> {
    const photo = await this.prisma.userAvatar.findUnique({
      where: { userId: id },
      select: { mimeType: true, data: true },
    });
    if (!photo) throw new NotFoundException('no profile photo');
    return new StreamableFile(photo.data, { type: photo.mimeType, disposition: 'inline', length: photo.data.length });
  }

  /** Create a user, or reset an existing one's password (force). Returns the generated
   *  password once when none was supplied — the admin shows it to the new user. */
  @Post('users')
  createUser(@CurrentUser() admin: AuthUser, @Body() dto: CreateUserDto) {
    return createOrResetUser(this.prisma, dto, admin.userId);
  }

  @Patch('users/:id/role')
  async setRole(@Param('id', PublicIdPipe) id: string, @Body() dto: UpdateRoleDto) {
    // Never let the last admin be demoted — that would lock everyone out of this area. A disabled
    // admin is not counted: it cannot sign in to this area either.
    if (dto.role !== 'ADMIN') {
      const target = await this.prisma.user.findUnique({ where: { id }, select: { role: true, disabledAt: true } });
      if (target?.role === 'ADMIN' && target.disabledAt === null) {
        const admins = await this.prisma.user.count({ where: ENABLED_ADMINS });
        if (admins <= 1) throw new BadRequestException('cannot demote the last admin');
      }
    }
    return this.prisma.user.update({
      where: { id },
      data: { role: dto.role },
      select: { id: true, email: true, name: true, role: true, createdAt: true },
    });
  }

  /**
   * Delete an account that owns nothing but what goes with it. Its Orbit Cloud sandboxes are deleted first, their Pods
   * and volumes with them (docs/sandbox-design.md §6, ACCOUNT_DELETED), and only once the delete is known not to be
   * refused for anything else; 409 ACCOUNT_SANDBOXES_LEFT while one of them cannot be.
   */
  @Delete('users/:id')
  async deleteUser(@CurrentUser() me: AuthUser, @Param('id', PublicIdPipe) id: string) {
    if (id === me.userId) throw new BadRequestException('you cannot delete your own account');
    const target = await this.prisma.user.findUnique({ where: { id }, select: { role: true, disabledAt: true } });
    if (!target) return { id, deleted: false };
    if (target.role === 'ADMIN' && target.disabledAt === null) {
      const admins = await this.prisma.user.count({ where: ENABLED_ADMINS });
      if (admins <= 1) throw new BadRequestException('cannot delete the last admin');
    }
    const [sandboxes, services] = await Promise.all([
      this.prisma.managedSandbox.count({ where: { accountId: id } }),
      this.prisma.managedService.count({ where: { accountId: id } }),
    ]);
    if (sandboxes || services) {
      if (!(await this.deletableWithoutSandboxes(id))) throw stillOwns();
      await purgeAccountServices(this.prisma, this.services, id);
      await purgeAccountSandboxes(this.prisma, this.sandboxes, id);
    }
    try {
      await withTransactionRetry(this.prisma, async (tx) => {
        await deleteAccountServiceRows(tx, id);
        await deleteAccountSandboxRows(tx, id);
        await tx.user.delete({ where: { id } });
      }, loggedRetry(this.log, 'users.adminDeleteUser'));
    } catch {
      throw stillOwns();
    }
    return { id, deleted: true };
  }

  /**
   * Whether the account could be deleted once its sandbox rows were gone: asked by doing both and rolling back, so a
   * delete that is going to be refused costs the account no sandbox.
   */
  private async deletableWithoutSandboxes(id: string): Promise<boolean> {
    const rollBack = new Error('rolled back');
    try {
      await withTransactionRetry(this.prisma, async (tx) => {
        await tx.managedService.deleteMany({ where: { accountId: id } });
        await tx.managedSandbox.deleteMany({ where: { accountId: id } });
        await tx.user.delete({ where: { id } });
        throw rollBack;
      }, loggedRetry(this.log, 'users.adminDeleteUserProbe'));
    } catch (error) {
      return error === rollBack;
    }
    return false;
  }

  /**
   * Disable an account, or enable it again (docs/google-sign-in-design.md §5.5). Disabling revokes
   * every refresh token it holds; its personal access tokens are kept, refused while it is disabled.
   * Enabling deletes its refresh tokens instead, so a device still holding one is told the token is
   * unknown and signs in again, rather than tripping the reuse detection a revoked token would. Disabling
   * also revokes every preview route immediately; enabling does not restore it. Other account data stays as it is. Refused for the administrator's own account and for the
   * last administrator not disabled. An account already as asked is answered as it is, and nothing is
   * written. Recorded in Activity as this administrator's; this server refuses or admits the account's
   * tokens at once, every other within 30 seconds.
   */
  @Patch('users/:id/disabled')
  async setDisabled(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: SetDisabledDto) {
    if (dto.disabled && id === admin.userId) throw new BadRequestException('you cannot disable your own account');
    const target = await this.prisma.user.findUnique({ where: { id }, select: { email: true, role: true, disabledAt: true } });
    if (!target) throw new NotFoundException('user not found');
    if (dto.disabled && target.role === 'ADMIN' && target.disabledAt === null) {
      const admins = await this.prisma.user.count({ where: ENABLED_ADMINS });
      if (admins <= 1) throw new BadRequestException('cannot disable the last admin');
    }
    const user = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id, disabledAt: dto.disabled ? null : { not: null } },
        data: { disabledAt: dto.disabled ? new Date() : null },
      });
      if (count === 1) {
        if (dto.disabled) {
          await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
          await tx.managedService.updateMany({
            where: { accountId: id, deletedAt: null, OR: [{ stopReason: null }, { stopReason: { not: 'ACCOUNT_DELETED' } }] },
            data: { state: 'STOPPING', stopReason: 'ACCOUNT_DISABLED' },
          });
          await tx.managedSandboxRoute.updateMany({
            where: { OR: [{ sandbox: { accountId: id } }, { service: { accountId: id } }], revokedAt: null },
            data: { revokedAt: new Date(), pendingPublicApproval: false },
          });
        } else await tx.refreshToken.deleteMany({ where: { userId: id } });
        await tx.activity.create({
          data: {
            actorId: admin.userId,
            type: dto.disabled ? USER_DISABLED_ACTIVITY : USER_ENABLED_ACTIVITY,
            payload: { userId: id, email: target.email },
            credentialKind: 'LOGIN',
          },
        });
      }
      return tx.user.findUnique({
        where: { id },
        select: { id: true, email: true, name: true, role: true, createdAt: true, disabledAt: true },
      });
    });
    await this.disabledAccounts?.reload();
    return user;
  }

  /**
   * Set an account's Drive quota (docs/mocks/drive-account-quota): the instance default (ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES),
   * its own number of bytes, or no limit. Any account, the administrator's own included. Nothing the account keeps is
   * deleted when the quota drops below it: its Drive writes are refused until it is under. An account already as asked is
   * answered as it is and nothing is written; otherwise recorded in Activity as this administrator's, with the quota
   * before and after. Takes effect on this server's next Drive write; on another server within 10 seconds' cached usage.
   */
  @Patch('users/:id/drive-quota')
  async setDriveQuota(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: SetDriveQuotaDto) {
    if (dto.mode === 'CUSTOM' ? dto.bytes === undefined : dto.bytes !== undefined) {
      throw new BadRequestException('bytes is given exactly when mode is CUSTOM');
    }
    const quota = this.driveQuota;
    if (!quota) throw new NotFoundException('Drive quotas are not served here');
    const next = {
      driveQuotaBytes: dto.mode === 'CUSTOM' ? BigInt(dto.bytes!) : null,
      driveQuotaUnlimited: dto.mode === 'UNLIMITED',
    };
    const select = { email: true, driveQuotaBytes: true, driveQuotaUnlimited: true } as const;
    const user = await this.prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({ where: { id }, select });
      if (!before) throw new NotFoundException('user not found');
      if (before.driveQuotaBytes === next.driveQuotaBytes && before.driveQuotaUnlimited === next.driveQuotaUnlimited) return before;
      const after = await tx.user.update({ where: { id }, data: next, select });
      await tx.activity.create({
        data: {
          actorId: admin.userId,
          type: USER_DRIVE_QUOTA_ACTIVITY,
          payload: { userId: id, email: before.email, before: quota.quotaOf(before), after: quota.quotaOf(after) } as unknown as Prisma.InputJsonValue,
          credentialKind: 'LOGIN',
        },
      });
      return after;
    });
    quota.forget(id);
    const used = (await quota.usageByOwner(id)).get(id) ?? 0;
    return { id, driveQuota: quota.quotaOf(user), driveUsedBytes: used };
  }

  /**
   * View Orbit as another account, to debug what it sees (auth/impersonation.ts): an access token that
   * reads as that account and writes nothing, for IMPERSONATION_TTL_SECONDS, with no refresh token.
   * Never the administrator's own account, another administrator's or a disabled one. The reason is
   * required, and recorded in Activity with the account as this administrator's before the token is
   * answered.
   */
  @Post('users/:id/impersonate')
  async impersonate(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: ImpersonateDto) {
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('a reason is required');
    if (id === admin.userId) throw new BadRequestException('you cannot view Orbit as yourself');
    const target = await this.prisma.user.findUnique({ where: { id }, select: { id: true, email: true, name: true, role: true, disabledAt: true } });
    if (!target) throw new NotFoundException('user not found');
    if (target.role === 'ADMIN') throw new BadRequestException('you cannot view Orbit as another administrator');
    if (target.disabledAt !== null) throw new BadRequestException('this account is disabled');
    const { accessToken, expiresAt } = await this.impersonation!.issue(admin.userId, target);
    await this.prisma.activity.create({
      data: {
        actorId: admin.userId,
        type: USER_IMPERSONATED_ACTIVITY,
        payload: { userId: id, email: target.email, reason, expiresAt: expiresAt.toISOString() },
        credentialKind: 'LOGIN',
      },
    });
    return { accessToken, expiresAt, user: { id: target.id, email: target.email, name: target.name } };
  }

  /** A user's personal access tokens, as their own list shows them (§11.4). Never the token itself:
   *  it is not kept. */
  @Get('users/:id/access-tokens')
  async listAccessTokens(@Param('id', PublicIdPipe) id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!user) throw new NotFoundException('user not found');
    return { tokens: await this.pats.list(id) };
  }

  /** Revoke one of a user's tokens at once, recorded as revoked by an administrator. Idempotent. */
  @Delete('users/:id/access-tokens/:tokenId')
  revokeAccessToken(@Param('id', PublicIdPipe) id: string, @Param('tokenId', PublicIdPipe) tokenId: string) {
    return this.pats.revoke(id, tokenId, 'ADMIN');
  }

  /**
   * Unlink a user's Google account (docs/google-sign-in-design.md §5.3) — anyone's, an account without
   * a password included, which a password reset then lets back in. Recorded as this administrator's.
   * Answers the user's `signInMethods`; nothing linked is answered as it is.
   */
  @Delete('users/:id/identities/google')
  unlinkGoogle(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.google.unlinkByAdmin(admin.userId, id);
  }
}
