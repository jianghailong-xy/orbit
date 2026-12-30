import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type FeishuApp } from '@prisma/client';
import {
  FEISHU_APP_TAKEN,
  FEISHU_OPEN_WORKSPACE_REQUIRED,
  FEISHU_OPEN_WORKSPACE_REQUIRED_MESSAGE,
  FEISHU_TEAM_MEMBERS_ONLY,
  FEISHU_TEAM_MEMBERS_ONLY_MESSAGE,
  type FeishuAccessChange,
  type FeishuAccessMode,
  FEISHU_APP_TAKEN_MESSAGE,
  FEISHU_NOT_ALLOWED,
  FEISHU_NOT_ALLOWED_MESSAGE,
  FEISHU_NO_APP_MESSAGE,
  FEISHU_OPEN_PLATFORM_ORIGINS,
  FEISHU_REFUSAL_ERROR_KEYS,
  type FeishuAdminSettings,
  type FeishuAppChange,
  type FeishuAppConnect,
  type FeishuAppSettings,
  type FeishuCredentialRefusal,
  type FeishuIntegration,
  type FeishuMessageDetail,
  type FeishuPlatform,
} from '@orbit/shared';
import { humanErrorBody, withErrorKey } from '../common/human-error';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../providers/provider-crypto';
import { conflictingUniqueKey } from '../tasks/task-supersession';
import { feishuOpenIdOf } from './feishu-member';
import { checkCredentials, type CredentialCheck } from './feishu-open-platform';
import { feishuTiming } from './feishu-timing';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';

/** pg_advisory_xact_lock namespace for the per-account save serializer (`save`): 4,000,000 plus the migration's number. */
const SAVE_LOCK_NAMESPACE = 4000489;

/** The unique index another account's App ID collides on (migration 0489). */
const APP_ID_KEY = 'feishu_app_app_id_key';

/**
 * Whether a saved secret still decrypts with the `PROVIDER_SECRET_KEY` in force (§4.1). Rotating that key makes it
 * unreadable, and the row alone cannot say so: try it, and answer rather than throw. Nothing about the attempt is kept.
 */
function secretIsUnreadable(stored: string): boolean {
  if (stored === '') return false;
  try {
    decryptSecret(stored);
    return false;
  } catch {
    return true;
  }
}

/** The app as every route answers it: never the secret, in either form. */
function settingsOf(row: FeishuApp, identity: { openId: string | null; name: string | null }, connectedReplicas: number): FeishuAppSettings {
  return {
    platform: row.platform as FeishuPlatform,
    appId: row.appId,
    hasSecret: row.appSecretEnc !== '',
    secretUnreadable: secretIsUnreadable(row.appSecretEnc),
    enabled: row.enabled,
    messageDetail: row.messageDetail as FeishuMessageDetail,
    approvalsInFeishu: row.approvalsInFeishu,
    showOrbit: row.showOrbit,
    alertsInFeishu: row.alertsInFeishu,
    defaultWorkspaceId: row.defaultWorkspaceId,
    ownerOpenId: identity.openId,
    ownerName: identity.name,
    botName: row.botName,
    lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
    lastEventAt: row.lastEventAt?.toISOString() ?? null,
    lastError: row.lastError,
    connectedReplicas,
    access: {
      mode: row.accessMode as FeishuAccessMode,
      workspaceId: row.openWorkspaceId,
      permissionMode: row.openPermissionMode,
      maxRunningPerPerson: row.openMaxRunningPerPerson,
      sessionsPerDayPerPerson: row.openSessionsPerDayPerPerson,
      maxRunningTotal: row.openMaxRunningTotal,
      sessionsPerDayTotal: row.openSessionsPerDayTotal,
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The 400 a save answers when Feishu would not trade the credentials, or could not be asked. Nothing was written. */
function refusal(platform: FeishuPlatform, check: Exclude<CredentialCheck, { ok: true }>): FeishuCredentialRefusal {
  const host = new URL(FEISHU_OPEN_PLATFORM_ORIGINS[platform]).host;
  if (check.code === 'FEISHU_CREDENTIALS_REJECTED') {
    const reason = check.feishuMsg || 'no reason given';
    return withErrorKey(
      {
        code: check.code,
        message: `Feishu did not accept this App ID and App Secret: ${reason} (code ${check.feishuCode}). Nothing was saved.`,
        feishuCode: check.feishuCode,
        feishuMsg: check.feishuMsg,
      },
      'server.errFeishuCredentialsRejected',
      { reason, code: String(check.feishuCode) },
    );
  }
  return withErrorKey(
    {
      code: check.code,
      message: `Orbit could not check these credentials with ${host} (${check.reason}). Nothing was saved; try again.`,
      feishuCode: null,
      feishuMsg: null,
    },
    'server.errFeishuUnreachable',
    { host, reason: check.reason },
  );
}

/**
 * Each account's own Feishu (Lark) self-built app (docs/feishu-bot-design.md §4.1, §10; `feishu_app`, migration
 * 0489), and the administrators' switch for them (`feishu_deployment_setting`).
 *
 * An app is saved only after Feishu traded its credentials for a tenant_access_token, and its App Secret only
 * encrypted (providers/provider-crypto.ts): nothing here answers or logs the secret, what is stored for it, or the
 * token. An App ID is connected to one account of this server at most, because an app's long connection has one
 * consumer (§3.2): a second account saving it is refused 409.
 */
@Injectable()
export class FeishuAppService {
  private readonly logger = new Logger(FeishuAppService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Whether accounts may connect Feishu bots. No row is on: the switch's default (§4.1). */
  async allowed(): Promise<boolean> {
    const row = await this.prisma.feishuDeploymentSetting.findUnique({ where: { id: 1 }, select: { allowed: true } });
    return row?.allowed ?? true;
  }

  /**
   * `GET /integrations/feishu`: the switch, and the account's app, null while it has none. The Feishu identity it names is
   * the app's owner's, and in a team the one `userId` connected themselves (docs/team-design.md §8.2), never another
   * member's.
   */
  async integration(ownerId: string, userId = ownerId): Promise<FeishuIntegration> {
    const [allowed, app] = await Promise.all([this.allowed(), this.prisma.feishuApp.findUnique({ where: { ownerId } })]);
    if (!app) return { allowed, app: null };
    const identity = userId === ownerId
      ? { openId: app.ownerOpenId, name: app.ownerName }
      : (await feishuOpenIdOf(this.prisma, app, userId)) ?? { openId: null, name: null };
    return { allowed, app: settingsOf(app, identity, await this.connectedReplicas(app.appId)) };
  }

  /**
   * How many apiserver replicas hold a live long connection of the app now (§4.1, §4.4): their CONNECTED feishu_link rows
   * whose heartbeat is fresh (feishu/feishu-link.service.ts).
   */
  async connectedReplicas(appId: string): Promise<number> {
    return this.prisma.feishuLink.count({
      where: { appId, state: 'CONNECTED', heartbeatAt: { gt: new Date(Date.now() - feishuTiming().staleMs) } },
    });
  }

  /**
   * `PUT /integrations/feishu`: connect an app, or replace the one connected (§4.1). Refused 403 while the
   * administrators' switch is off. The secret is encrypted first, so a server that cannot store it asks Feishu
   * nothing; then Feishu is asked for a tenant_access_token with these credentials, and anything but one is a 400
   * carrying Feishu's code and message, with nothing written. Only then is the app saved (`save`), and an App ID
   * another account holds is refused 409.
   */
  async connect(ownerId: string, input: FeishuAppConnect, userId = ownerId): Promise<FeishuIntegration> {
    if (!(await this.allowed())) {
      throw new ForbiddenException(
        withErrorKey({ code: FEISHU_NOT_ALLOWED, message: FEISHU_NOT_ALLOWED_MESSAGE }, FEISHU_REFUSAL_ERROR_KEYS[FEISHU_NOT_ALLOWED]),
      );
    }
    const platform = input.platform;
    const appId = input.appId.trim();
    const appSecret = input.appSecret.trim();
    if (appId === '' || appSecret === '') {
      throw new BadRequestException(humanErrorBody('Enter both the App ID and the App Secret.', 'server.errFeishuCredentialsEmpty'));
    }
    const appSecretEnc = encryptSecret(appSecret);
    const check = await checkCredentials({ platform, appId, appSecret });
    if (!check.ok) throw new BadRequestException(refusal(platform, check));
    try {
      await this.save(ownerId, { platform, appId, appSecretEnc });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002'
        && conflictingUniqueKey(error).includes(APP_ID_KEY)
      ) {
        throw new ConflictException(
          withErrorKey({ code: FEISHU_APP_TAKEN, message: FEISHU_APP_TAKEN_MESSAGE }, FEISHU_REFUSAL_ERROR_KEYS[FEISHU_APP_TAKEN]),
        );
      }
      throw error;
    }
    this.logger.log(`account ${ownerId} connected Feishu app ${appId} on ${platform}`);
    return this.integration(ownerId, userId);
  }

  /**
   * Write a checked app as the account's, under a per-account advisory lock, so two saves of one account run one
   * after the other and the second decides against what the first committed. The same app on the same platform
   * keeps its row and takes the new secret: the owner's identity and the status stand, and the last failure is
   * cleared. Another app replaces the row: open_ids are per app (§4.1), so the owner's identity and the status go
   * with the old one, and so will whatever later hangs off it; the account's own choices — the switch, the detail,
   * approvals in Feishu, Show Orbit in Feishu, Send alerts to Feishu, the default workspace, the settings of others' sessions — carry over. Who can use the bot does
   * not (§14.1): another app is available to other people, so it starts as Only you. An App ID another account holds
   * fails the insert on its unique key, and the old row stays.
   */
  private async save(ownerId: string, app: { platform: FeishuPlatform; appId: string; appSecretEnc: string }): Promise<void> {
    const lockKey = parseInt(createHash('sha256').update(ownerId).digest('hex').slice(0, 8), 16) & 0x7fffffff;
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SAVE_LOCK_NAMESPACE}, ${lockKey})`;
      const current = await tx.feishuApp.findUnique({ where: { ownerId } });
      if (current && current.platform === app.platform && current.appId === app.appId) {
        await tx.feishuApp.update({ where: { id: current.id }, data: { appSecretEnc: app.appSecretEnc, lastError: null } });
        return;
      }
      if (current) await tx.feishuApp.delete({ where: { id: current.id } });
      const kept = current
        ? {
            enabled: current.enabled,
            messageDetail: current.messageDetail,
            approvalsInFeishu: current.approvalsInFeishu,
            showOrbit: current.showOrbit,
            alertsInFeishu: current.alertsInFeishu,
            defaultWorkspaceId: current.defaultWorkspaceId,
            openWorkspaceId: current.openWorkspaceId,
            openPermissionMode: current.openPermissionMode,
            openMaxRunningPerPerson: current.openMaxRunningPerPerson,
            openSessionsPerDayPerPerson: current.openSessionsPerDayPerPerson,
            openMaxRunningTotal: current.openMaxRunningTotal,
            openSessionsPerDayTotal: current.openSessionsPerDayTotal,
          }
        : {};
      await tx.feishuApp.create({ data: { ownerId, ...app, ...kept } });
    }, loggedRetry(this.logger, 'feishuApp.save'));
  }

  /**
   * `PATCH /integrations/feishu`: the app's own switch, how much an alert card carries (§6.4), whether a tool approval
   * is answered on its card (§7.2), whether the owner's cards and replies carry Open in Orbit and Orbit links (§15.2),
   * and the default workspace the owner's direct messages open sessions in (§7.3). 404 while the account has no app,
   * and for a workspace that is not the account's own (another account's is answered as one that does not exist);
   * nothing asked, nothing written.
   */
  async change(ownerId: string, change: FeishuAppChange, userId = ownerId): Promise<FeishuIntegration> {
    if (change.defaultWorkspaceId) {
      // Never the owner's Drive-chat workspace, which takes no session but a Drive chat (visible-workspace.ts).
      const workspace = await this.prisma.workspace.findFirst({
        where: { id: change.defaultWorkspaceId, ownerId, ...VISIBLE_WORKSPACE },
        select: { id: true },
      });
      if (!workspace) throw new NotFoundException(humanErrorBody('workspace not found', 'server.errWorkspaceNotFound'));
    }
    const data = {
      ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
      ...(change.messageDetail !== undefined ? { messageDetail: change.messageDetail } : {}),
      ...(change.approvalsInFeishu !== undefined ? { approvalsInFeishu: change.approvalsInFeishu } : {}),
      ...(change.showOrbit !== undefined ? { showOrbit: change.showOrbit } : {}),
      ...(change.alertsInFeishu !== undefined ? { alertsInFeishu: change.alertsInFeishu } : {}),
      ...(change.defaultWorkspaceId !== undefined ? { defaultWorkspaceId: change.defaultWorkspaceId } : {}),
    };
    if (Object.keys(data).length > 0) {
      const { count } = await this.prisma.feishuApp.updateMany({ where: { ownerId }, data });
      if (count === 0) throw new NotFoundException(humanErrorBody(FEISHU_NO_APP_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.NO_APP));
      return this.integration(ownerId, userId);
    }
    const integration = await this.integration(ownerId, userId);
    if (!integration.app) throw new NotFoundException(humanErrorBody(FEISHU_NO_APP_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.NO_APP));
    return integration;
  }

  /**
   * `PUT /integrations/feishu/access` (owner channel, §14.1): who can use the bot, and the workspace, permission mode and
   * four limits of the sessions other people start. A field left out keeps what is saved. 404 while the account has no
   * app, and for a workspace that is not the account's own (another account's is answered as one that does not exist);
   * 400 FEISHU_OPEN_WORKSPACE_REQUIRED for opening the bot with no workspace given or saved, and 400
   * FEISHU_TEAM_MEMBERS_ONLY for opening a team's: its bot serves the team's members. Nothing is written then.
   */
  async saveAccess(ownerId: string, change: FeishuAccessChange, userId = ownerId): Promise<FeishuIntegration> {
    if (userId !== ownerId && change.mode === 'AVAILABILITY_SCOPE') {
      throw new BadRequestException({ code: FEISHU_TEAM_MEMBERS_ONLY, message: FEISHU_TEAM_MEMBERS_ONLY_MESSAGE });
    }
    const live = async (id: string) =>
      (await this.prisma.workspace.count({ where: { id, ownerId, ...VISIBLE_WORKSPACE } })) > 0;
    if (change.workspaceId && !(await live(change.workspaceId))) {
      throw new NotFoundException(humanErrorBody('workspace not found', 'server.errWorkspaceNotFound'));
    }
    const app = await this.prisma.feishuApp.findUnique({ where: { ownerId }, select: { id: true, openWorkspaceId: true } });
    if (!app) throw new NotFoundException(humanErrorBody(FEISHU_NO_APP_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.NO_APP));
    const workspaceId = change.workspaceId !== undefined ? change.workspaceId : app.openWorkspaceId;
    if (change.mode === 'AVAILABILITY_SCOPE' && !(workspaceId && await live(workspaceId))) {
      throw new BadRequestException(
        withErrorKey(
          { code: FEISHU_OPEN_WORKSPACE_REQUIRED, message: FEISHU_OPEN_WORKSPACE_REQUIRED_MESSAGE },
          FEISHU_REFUSAL_ERROR_KEYS[FEISHU_OPEN_WORKSPACE_REQUIRED],
        ),
      );
    }
    const { count } = await this.prisma.feishuApp.updateMany({
      where: { id: app.id, ownerId },
      data: {
        accessMode: change.mode,
        ...(change.workspaceId !== undefined ? { openWorkspaceId: change.workspaceId } : {}),
        ...(change.permissionMode !== undefined ? { openPermissionMode: change.permissionMode } : {}),
        ...(change.maxRunningPerPerson !== undefined ? { openMaxRunningPerPerson: change.maxRunningPerPerson } : {}),
        ...(change.sessionsPerDayPerPerson !== undefined ? { openSessionsPerDayPerPerson: change.sessionsPerDayPerPerson } : {}),
        ...(change.maxRunningTotal !== undefined ? { openMaxRunningTotal: change.maxRunningTotal } : {}),
        ...(change.sessionsPerDayTotal !== undefined ? { openSessionsPerDayTotal: change.sessionsPerDayTotal } : {}),
      },
    });
    if (count === 0) throw new NotFoundException(humanErrorBody(FEISHU_NO_APP_MESSAGE, FEISHU_REFUSAL_ERROR_KEYS.NO_APP));
    this.logger.log(`account ${ownerId} set who can use its Feishu bot: ${change.mode}`);
    return this.integration(ownerId, userId);
  }

  /** `DELETE /integrations/feishu`: remove the account's app (§4.1). Removing none answers the same. */
  async remove(ownerId: string, userId = ownerId): Promise<FeishuIntegration> {
    const { count } = await this.prisma.feishuApp.deleteMany({ where: { ownerId } });
    if (count > 0) this.logger.log(`account ${ownerId} removed its Feishu app`);
    return this.integration(ownerId, userId);
  }

  /** `GET /admin/integrations/feishu`: the switch, and how many apps accounts connected, how many of them on. */
  async adminSettings(): Promise<FeishuAdminSettings> {
    const [allowed, connectedApps, enabledApps] = await Promise.all([
      this.allowed(),
      this.prisma.feishuApp.count(),
      this.prisma.feishuApp.count({ where: { enabled: true } }),
    ]);
    return { allowed, connectedApps, enabledApps };
  }

  /** `PUT /admin/integrations/feishu`: switch it, as `adminId`. Asking for the state it is in writes nothing. */
  async setAllowed(adminId: string, allowed: boolean): Promise<FeishuAdminSettings> {
    if ((await this.allowed()) !== allowed) {
      await this.prisma.feishuDeploymentSetting.upsert({
        where: { id: 1 },
        create: { id: 1, allowed, updatedById: adminId },
        update: { allowed, updatedById: adminId, updatedAt: new Date() },
      });
      this.logger.log(`Feishu bots ${allowed ? 'allowed' : 'turned off'} by administrator ${adminId}`);
    }
    return this.adminSettings();
  }

  /** `DELETE /admin/users/:id/feishu`: remove an account's app (§4.1). 404 for no such account; none to remove is answered so. */
  async removeByAdmin(adminId: string, userId: string): Promise<{ removed: boolean }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException('user not found');
    const { count } = await this.prisma.feishuApp.deleteMany({ where: { ownerId: userId } });
    if (count > 0) this.logger.log(`administrator ${adminId} removed the Feishu app of account ${userId}`);
    return { removed: count > 0 };
  }
}
