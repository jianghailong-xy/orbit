import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { APPLE, AppleSignInClient } from '../auth/apple-sign-in';
import { endBilling } from '../accounts/billing-ledger';
import { refuseLastTeamOwner } from '../accounts/last-team-owner';
import { PushService } from '../push/push.service';
import { handoverMemberWork } from '../auth/work-people';
import { DisabledAccounts } from '../auth/disabled-accounts';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PUSH_AS_ME_UNANSWERED } from '../github/landing-person';
import { passedOn, recordForTeam } from '../accounts/team-audit';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret } from '../providers/provider-crypto';
import { takeRunnersBack } from '../runners/added-runners.service';
import { giveBackMachine } from '../managed-runners/team-machines';
import { signOutLeaver } from '../runners/team-logins';

/** How long after closing an account its content is erased by the purge (what the apps tell the person). */
export const ACCOUNT_PURGE_DAYS = 30;

/** The Activity row of an account its owner deleted. */
export const ACCOUNT_CLOSED_ACTIVITY = 'account.closed';

/** The name a closed account reads as wherever it is still shown before the purge. */
export const CLOSED_ACCOUNT_NAME = 'Deleted account';

/** The email a closed account is left with: unique, unroutable, and saying nothing about the person. */
export function closedAccountEmail(userId: string): string {
  return `deleted+${userId}@deleted.invalid`;
}

/** When an account closed at `closedAt` is erased by at the latest. */
export const purgeByOf = (closedAt: Date): Date => new Date(closedAt.getTime() + ACCOUNT_PURGE_DAYS * 24 * 60 * 60_000);

/**
 * What an account hands out or keeps to be let in with, gone in the transaction that closes it, with the `account` row
 * held FOR UPDATE: its previews' routes revoked; its access, service and enrollment tokens, model providers' keys, secrets,
 * GitHub connection, Drive mount credentials and share links deleted. A person's and a team's alike (accounts.service.ts).
 */
export async function endAccountCredentials(tx: Prisma.TransactionClient, ownerId: string, closedAt: Date): Promise<void> {
  await tx.managedSandboxRoute.updateMany({
    where: { OR: [{ sandbox: { accountId: ownerId } }, { service: { accountId: ownerId } }], revokedAt: null },
    data: { revokedAt: closedAt, pendingPublicApproval: false },
  });
  await tx.personalAccessToken.deleteMany({ where: { ownerId } });
  await tx.serviceToken.deleteMany({ where: { ownerId } });
  await tx.enrollmentToken.deleteMany({ where: { ownerId } });
  await tx.modelProvider.deleteMany({ where: { ownerId } });
  await tx.accountSecret.deleteMany({ where: { ownerId } });
  await tx.githubConnection.deleteMany({ where: { ownerId } });
  await tx.driveMountCredential.deleteMany({ where: { ownerId } });
  await tx.shareLink.deleteMany({ where: { ownerId } });
}

const ENABLED_ADMINS = { role: 'ADMIN', disabledAt: null } as const;

/**
 * Deleting one's own account (DELETE /users/me; App Store Review Guideline 5.1.1(v)). In one
 * transaction the account is closed for good:
 *  - disabled (`disabled_at`), so every door that refuses a disabled account refuses it, and stamped
 *    `closed_at`, which nothing clears;
 *  - stripped of every credential and linked identity: refresh tokens, personal access tokens, service
 *    and enrollment tokens, device registrations, Google and Apple identities,
 *    account secrets, its own model providers' keys, GitHub connections, Drive mount credentials,
 *    share links and guest seats;
 *  - every sandbox preview route revoked;
 *  - its email, name, password, photo and preferences replaced or removed.
 * What it owns — workspaces, sessions, tasks, projects, files — is left, unreachable, for the purge
 * that erases it within ACCOUNT_PURGE_DAYS and finds it by `closed_at`. After the commit, an Apple
 * identity's refresh token is revoked at Apple, as Apple requires; a failure there is logged and the
 * closure stands. Refused for the server's last enabled administrator, who would lock everyone out, and for the last
 * owner of a team, which has to keep one (docs/team-design.md §4); they leave every other team they are in.
 */
@Injectable()
export class AccountClosure {
  private readonly log = new Logger(AccountClosure.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly disabledAccounts?: DisabledAccounts,
    @Optional() private readonly apple?: AppleSignInClient,
    /** Tells whoever their work passed to; optional for the specs. */
    @Optional() private readonly push?: PushService,
  ) {}

  async close(userId: string): Promise<{ closed: true; purgeBy: string }> {
    const closedAt = new Date();
    const { appleTokens, passed } = await withTransactionRetry(this.prisma, async (tx) => {
      const held = await tx.$queryRaw<Array<{ role: string; email: string; name: string; closed: boolean }>>`
        SELECT "role", "email", "name", "closed_at" IS NOT NULL AS "closed" FROM "user" WHERE "id" = ${userId}::uuid FOR UPDATE`;
      if (held.length === 0) throw new NotFoundException('user not found');
      // And its account, which the credentials below name as their owner: one being minted now commits before this and
      // goes with the others, or waits.
      // The teams they are in with it, so that no other owner leaves one while this one goes.
      await tx.$queryRaw`
        SELECT "id" FROM "account"
         WHERE "id" = ${userId}::uuid
            OR "id" IN (SELECT "account_id" FROM "account_member" WHERE "user_id" = ${userId}::uuid AND "removed_at" IS NULL)
         ORDER BY "id" FOR UPDATE`;
      // Already closed, by a request that got here first: the same answer.
      if (held[0].closed) return { appleTokens: [], passed: [] };
      if (held[0].role === 'ADMIN' && (await tx.user.count({ where: ENABLED_ADMINS })) <= 1) {
        throw new ConflictException({
          code: 'ACCOUNT_LAST_ADMIN',
          message: "You are this server's only administrator — make someone else an administrator before deleting your account",
        });
      }
      await refuseLastTeamOwner(tx, userId);
      await endBilling(tx, userId, new Date());
      const sealed = await tx.userIdentity.findMany({
        where: { userId, provider: APPLE, refreshTokenEnc: { not: null } },
        select: { refreshTokenEnc: true },
      });
      await tx.user.update({
        where: { id: userId },
        data: {
          email: closedAccountEmail(userId),
          name: CLOSED_ACCOUNT_NAME,
          passwordHash: null,
          preferences: {},
          disabledAt: closedAt,
          closedAt,
          claudeOauthTokenEnc: null,
          claudeOauthTokenSetAt: null,
        },
      });
      await endAccountCredentials(tx, userId, closedAt);
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.patDeviceLogin.deleteMany({ where: { decidedById: userId } });
      await tx.userIdentity.deleteMany({ where: { userId } });
      await tx.oAuthLoginFlow.deleteMany({ where: { linkUserId: userId } });
      await tx.deviceToken.deleteMany({ where: { userId } });
      await tx.clientVersion.deleteMany({ where: { userId } });
      await tx.userAvatar.deleteMany({ where: { userId } });
      await tx.sessionGuest.deleteMany({ where: { userId } });
      const memberOf = await tx.accountMember.findMany({
        where: { userId, accountId: { not: userId }, removedAt: null }, select: { accountId: true }, orderBy: { accountId: 'asc' },
      });
      await takeRunnersBack(tx, userId, userId, memberOf.map(({ accountId }) => accountId));
      const passed: Array<{ accountId: string; received: ReadonlyMap<string, number>; leaver: string }> = [];
      for (const { accountId } of memberOf) {
        const received = await handoverMemberWork(tx, accountId, userId);
        passed.push({ accountId, received, leaver: held[0].name });
        await recordForTeam(tx, accountId, userId, 'team.left', { closed: true, passedOn: passedOn(received) });
      }
      await tx.accountMember.updateMany({
        where: { userId, accountId: { not: userId }, removedAt: null },
        data: { removedAt: closedAt, sandboxCoreHoursCap: null, ...PUSH_AS_ME_UNANSWERED },
      });
      await giveBackMachine(tx, userId);
      await signOutLeaver(tx, userId);
      // The handover above keeps the tokens a team's running sessions spend on, as another member's.
      await tx.keyGatewayToken.deleteMany({ where: { userId } });
      await tx.orbitModelToken.deleteMany({ where: { userId } });
      // Their address, on the invitations they accepted and the ones still waiting for them.
      await tx.accountInvite.deleteMany({ where: { OR: [{ acceptedById: userId }, { email: held[0].email.toLowerCase() }] } });
      await tx.accountJoinRequest.deleteMany({ where: { userId } });
      await tx.activity.create({
        data: { actorId: userId, type: ACCOUNT_CLOSED_ACTIVITY, payload: { purgeDays: ACCOUNT_PURGE_DAYS }, credentialKind: 'LOGIN' },
      });
      return { appleTokens: sealed.map((row) => row.refreshTokenEnc!), passed };
    }, loggedRetry(this.log, 'users.closeAccount'));
    for (const each of passed) void this.push?.notifyWorkPassedOn(each);
    // This server refuses the account at once; every other within DISABLED_ACCOUNTS_WITHIN_MS.
    await this.disabledAccounts?.reload();
    await this.revokeAtApple(appleTokens);
    return { closed: true, purgeBy: purgeByOf(closedAt).toISOString() };
  }

  private async revokeAtApple(sealedTokens: string[]): Promise<void> {
    const key = this.apple?.config()?.signingKey;
    if (!this.apple || sealedTokens.length === 0) return;
    if (!key) {
      this.log.warn(`closed an account with ${sealedTokens.length} Apple token(s) and no Sign in with Apple key to revoke them`);
      return;
    }
    for (const sealed of sealedTokens) {
      try {
        const { clientId, refreshToken } = JSON.parse(decryptSecret(sealed)) as { clientId: string; refreshToken: string };
        await this.apple.revoke(refreshToken, clientId, key);
      } catch (error) {
        this.log.warn(`could not read a kept Apple token: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
