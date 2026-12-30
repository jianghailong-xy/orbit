import { createHash } from 'node:crypto';
import {
  BadGatewayException, BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { Prisma, type DingTalkApp, type DingTalkLink } from '@prisma/client';
import {
  AgentProvider,
  DINGTALK_APP_TAKEN,
  DINGTALK_APP_TAKEN_MESSAGE,
  DINGTALK_NOT_ALLOWED,
  DINGTALK_NOT_ALLOWED_MESSAGE,
  DINGTALK_NO_APP_MESSAGE,
  DINGTALK_NO_OWNER,
  DINGTALK_NO_OWNER_MESSAGE,
  type DingTalkAdminSettings,
  type DingTalkAppChange,
  type DingTalkAppConnect,
  type DingTalkAppSettings,
  type DingTalkConnectionState,
  type DingTalkCredentialRefusal,
  type DingTalkIntegration,
  type DingTalkSessionModel,
  type DingTalkTestMessageResult,
  type DingTalkUndelivered,
  type DingTalkUndeliveredState,
} from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { ownsModel } from '../providers/preset-overlay';
import { decryptSecret, encryptSecret } from '../providers/provider-crypto';
import { SessionsService } from '../sessions/sessions.service';
import { conflictingUniqueKey } from '../tasks/task-supersession';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { DingTalkClient, describeFailure, mayHaveArrived, type DingTalkFailure } from './dingtalk-client';
import { DingTalkLimiter } from './dingtalk-limiter';
import { dingtalkTiming } from './dingtalk-timing';

/** pg_advisory_xact_lock namespace for the per-account save serializer (`save`): 4,000,000 plus the migration's number. */
const SAVE_LOCK_NAMESPACE = 4002412;

/** The unique index another account's Client ID collides on (migration 2412). */
const CLIENT_ID_KEY = 'dingtalk_app_client_id_key';

/** What the test message says. English, as every word the bot sends (CLAUDE.md §5). */
export const DINGTALK_TEST_MESSAGE = 'This is a test message from Orbit.';

/** What a save reads of the app it replaces: all but the ids stay the account's choice. */
const SAVED = {
  id: true, clientId: true, enabled: true, defaultWorkspaceId: true, defaultEngine: true, defaultProvider: true, defaultModel: true,
  alertsInDingTalk: true, approvalsInDingTalk: true,
} as const;

/** How many undelivered messages the settings show. */
const UNDELIVERED_SHOWN = 10;

/** The saved secret; null when the `PROVIDER_SECRET_KEY` in force cannot decrypt it. */
export function readableSecret(stored: string): string | null {
  try {
    return decryptSecret(stored);
  } catch {
    return null;
  }
}

/** What the app's sessions run on, as chosen in Settings; null follows the workspace. */
export function newSessionModelOf(row: Pick<DingTalkApp, 'defaultEngine' | 'defaultProvider' | 'defaultModel'>): DingTalkSessionModel | null {
  return row.defaultEngine && row.defaultProvider
    ? { engine: row.defaultEngine, provider: row.defaultProvider, model: row.defaultModel }
    : null;
}

/** The app as every route answers it: never the secret, in either form. */
function settingsOf(row: DingTalkApp & { link: DingTalkLink | null }, undelivered: DingTalkUndelivered[]): DingTalkAppSettings {
  const link = row.link && row.link.heartbeatAt.getTime() > Date.now() - dingtalkTiming().staleMs ? row.link : null;
  return {
    clientId: row.clientId,
    hasSecret: true,
    secretUnreadable: readableSecret(row.clientSecretEnc) === null,
    enabled: row.enabled,
    ownerStaffId: row.ownerStaffId,
    ownerName: row.ownerName,
    defaultWorkspaceId: row.defaultWorkspaceId,
    newSessionModel: newSessionModelOf(row),
    groupTemplateId: row.groupTemplateId,
    alertsInDingTalk: row.alertsInDingTalk,
    approvalsInDingTalk: row.approvalsInDingTalk,
    connection: (link?.state as DingTalkConnectionState | undefined) ?? 'DISCONNECTED',
    nextAttemptAt: link?.nextAttemptAt?.toISOString() ?? null,
    lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
    lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
    lastError: row.lastError,
    quotaExceededAt: row.quotaExceededAt?.toISOString() ?? null,
    undelivered,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The 400 a save answers when DingTalk would not trade the credentials, or could not be asked. Nothing was written. */
function refusal(failure: DingTalkFailure): DingTalkCredentialRefusal {
  if (failure.kind === 'refused') {
    return {
      code: 'DINGTALK_CREDENTIALS_REJECTED',
      message: `DingTalk did not accept this Client ID and Client Secret: ${failure.message || 'no reason given'} (code ${failure.code}). Nothing was saved.`,
      dingtalkCode: failure.code,
      dingtalkMsg: failure.message,
    };
  }
  return {
    code: 'DINGTALK_UNREACHABLE',
    message: `Orbit could not check these credentials. ${describeFailure(failure)}. Nothing was saved; try again later.`,
    dingtalkCode: null,
    dingtalkMsg: null,
  };
}

/**
 * Each account's own DingTalk internal app (docs/design/dingtalk-bot.md §3.3, §6; `dingtalk_app`, migration 2412), and the
 * administrators' switch for them (`dingtalk_deployment_setting`), which is off until one turns it on.
 *
 * An app is saved only after DingTalk traded its credentials for an access token, and its Client Secret only encrypted
 * (providers/provider-crypto.ts): nothing here answers or logs the secret or what is stored for it. A Client ID is
 * connected to one account of this server at most, because DingTalk serves one Stream service per Client ID (F4).
 */
@Injectable()
export class DingTalkAppService {
  private readonly logger = new Logger(DingTalkAppService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: DingTalkClient,
    private readonly limiter: DingTalkLimiter,
    private readonly sessions: SessionsService,
  ) {}

  /** Whether accounts may connect DingTalk bots. No row is off. */
  async allowed(): Promise<boolean> {
    const row = await this.prisma.dingTalkDeploymentSetting.findUnique({ where: { id: 1 }, select: { allowed: true } });
    return row?.allowed ?? false;
  }

  /** `GET /integrations/dingtalk`: the switch, the breaker, and the account's app, null while it has none. */
  async integration(ownerId: string): Promise<DingTalkIntegration> {
    const [allowed, pausedUntil, app] = await Promise.all([
      this.allowed(),
      this.limiter.pausedUntil(),
      this.prisma.dingTalkApp.findUnique({ where: { ownerId }, include: { link: true } }),
    ]);
    return { allowed, pausedUntil: pausedUntil?.toISOString() ?? null, app: app ? settingsOf(app, await this.undelivered(app)) : null };
  }

  /** The app's latest messages that DingTalk refused for good or never answered (dingtalk-outbox.ts). */
  private async undelivered(app: { id: string; ownerId: string }): Promise<DingTalkUndelivered[]> {
    const rows = await this.prisma.dingTalkOutbox.findMany({
      where: { appId: app.id, status: { in: ['UNKNOWN', 'GAVE_UP'] } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: UNDELIVERED_SHOWN,
      select: { sessionId: true, title: true, status: true, lastError: true, updatedAt: true },
    });
    const sessions = rows.length === 0 ? [] : await this.prisma.session.findMany({
      where: { id: { in: rows.flatMap((row) => row.sessionId ?? []) }, ownerId: app.ownerId }, select: { id: true, title: true },
    });
    const titles = new Map(sessions.map((s) => [s.id, s.title]));
    return rows.map((row) => ({
      sessionId: row.sessionId,
      title: row.title ?? titles.get(row.sessionId ?? '') ?? null,
      state: row.status as DingTalkUndeliveredState,
      error: row.lastError,
      at: row.updatedAt.toISOString(),
    }));
  }

  /**
   * `PUT /integrations/dingtalk`: connect an app, or replace the one connected. Refused 403 while the administrators'
   * switch is off. DingTalk is asked for an access token with these credentials first, and anything but one is a 400 with
   * nothing written: its own code and message when it refused them. A Client ID another account holds is refused 409.
   */
  async connect(ownerId: string, input: DingTalkAppConnect): Promise<DingTalkIntegration> {
    if (!(await this.allowed())) throw new ForbiddenException({ code: DINGTALK_NOT_ALLOWED, message: DINGTALK_NOT_ALLOWED_MESSAGE });
    const clientId = input.clientId.trim();
    const clientSecret = input.clientSecret.trim();
    if (clientId === '' || clientSecret === '') throw new BadRequestException('Enter both the Client ID and the Client Secret.');
    // First, so a server that cannot store a secret asks DingTalk nothing.
    const clientSecretEnc = encryptSecret(clientSecret);
    const check = await this.client.checkCredentials({ clientId, clientSecret });
    if (!check.ok) throw new BadRequestException(refusal(check));
    try {
      await this.save(ownerId, { clientId, clientSecretEnc });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002'
        && conflictingUniqueKey(error).includes(CLIENT_ID_KEY)
      ) {
        throw new ConflictException({ code: DINGTALK_APP_TAKEN, message: DINGTALK_APP_TAKEN_MESSAGE });
      }
      throw error;
    }
    this.logger.log(`account ${ownerId} connected DingTalk app ${clientId}`);
    return this.integration(ownerId);
  }

  /**
   * Write a checked app as the account's, under a per-account advisory lock, so two saves of one account run one after
   * the other. The same Client ID keeps its row and takes the new secret. Another one replaces the row, since a person's
   * userId, the group template, the inbox and the status belong to the old app; only the switches, the default workspace and the
   * model for new sessions carry over.
   */
  private async save(ownerId: string, app: { clientId: string; clientSecretEnc: string }): Promise<void> {
    const lockKey = parseInt(createHash('sha256').update(ownerId).digest('hex').slice(0, 8), 16) & 0x7fffffff;
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SAVE_LOCK_NAMESPACE}, ${lockKey})`;
      const current = await tx.dingTalkApp.findUnique({ where: { ownerId }, select: SAVED });
      if (current?.clientId === app.clientId) {
        await tx.dingTalkApp.update({ where: { id: current.id }, data: { clientSecretEnc: app.clientSecretEnc, lastError: null } });
        return;
      }
      const { id, clientId: _replaced, ...kept } = current ?? {};
      if (id) await tx.dingTalkApp.delete({ where: { id } });
      await tx.dingTalkApp.create({ data: { ownerId, ...app, ...kept } });
    }, loggedRetry(this.logger, 'dingtalkApp.save'));
  }

  /**
   * `PATCH /integrations/dingtalk`: the app's own switch, the default workspace, the model for new sessions, the group template, and the switches for alerts and approvals. 404 while the account has no app, and
   * for a workspace that is not the account's own; 400 for a model its sessions could not start on.
   */
  async change(ownerId: string, change: DingTalkAppChange): Promise<DingTalkIntegration> {
    if (change.defaultWorkspaceId) {
      const workspace = await this.prisma.workspace.findFirst({
        where: { id: change.defaultWorkspaceId, ownerId, ...VISIBLE_WORKSPACE }, select: { id: true },
      });
      if (!workspace) throw new NotFoundException('workspace not found');
    }
    const chosen = change.newSessionModel && (await this.checkedModel(ownerId, change.newSessionModel));
    const model = chosen === undefined ? {} : {
      defaultEngine: chosen?.engine ?? null, defaultProvider: chosen?.provider ?? null, defaultModel: chosen?.model ?? null,
    };
    const { enabled, defaultWorkspaceId, alertsInDingTalk, approvalsInDingTalk } = change;
    const groupTemplateId = change.groupTemplateId === undefined ? undefined : change.groupTemplateId?.trim() || null;
    const { count } = await this.prisma.dingTalkApp.updateMany({ where: { ownerId }, data: { enabled, defaultWorkspaceId, ...model, groupTemplateId, alertsInDingTalk, approvalsInDingTalk } });
    if (count === 0) throw new NotFoundException(DINGTALK_NO_APP_MESSAGE);
    return this.integration(ownerId);
  }

  /**
   * The choice as sessions store it, once a session could start on it now. An engine's own sign-in is refused, since a group
   * may run on another machine than the direct chat. A key's model has to be one it offers; a pool's was checked with the
   * start. DeepSeek Harness's models are the machine's own, so one of those is taken as chosen.
   */
  private async checkedModel(ownerId: string, choice: DingTalkSessionModel): Promise<DingTalkSessionModel> {
    const { engine, provider, credential } = await this.sessions.assertStartResolves(ownerId, choice);
    if (credential.kind !== 'key' && credential.kind !== 'pool') throw new BadRequestException('Choose an API key or an account pool.');
    const { model } = choice;
    if (model !== null && credential.kind === 'key' && engine !== AgentProvider.DSH
      && credential.row.defaultModel !== model && !ownsModel(credential.row, model)) {
      throw new BadRequestException(`${credential.row.label} does not offer the model ${model}.`);
    }
    return { engine, provider, model };
  }

  /** `DELETE /integrations/dingtalk`: remove the account's app. Removing none answers the same. */
  async remove(ownerId: string): Promise<DingTalkIntegration> {
    const { count } = await this.prisma.dingTalkApp.deleteMany({ where: { ownerId } });
    if (count > 0) this.logger.log(`account ${ownerId} removed its DingTalk app`);
    return this.integration(ownerId);
  }

  /**
   * `POST /integrations/dingtalk/test`: one message to the owner. 409 while nobody is bound as the owner
   * (dingtalk-owner.service.ts), or while Orbit cannot act as the app; 502 with the reason when DingTalk did not deliver it.
   */
  async sendTest(ownerId: string): Promise<DingTalkTestMessageResult> {
    const app = await this.prisma.dingTalkApp.findUnique({ where: { ownerId } });
    if (!app) throw new NotFoundException(DINGTALK_NO_APP_MESSAGE);
    if (!app.ownerStaffId) throw new ConflictException({ code: DINGTALK_NO_OWNER, message: DINGTALK_NO_OWNER_MESSAGE });
    const clientSecret = readableSecret(app.clientSecretEnc);
    if (!app.enabled || clientSecret === null || !(await this.allowed())) {
      throw new ConflictException('Orbit is not using this DingTalk app now, so it cannot send through it.');
    }
    const sent = await this.client.sendToUser(
      { clientId: app.clientId, clientSecret, robotCode: app.robotCode },
      app.ownerStaffId,
      { msgKey: 'sampleText', msgParam: { content: DINGTALK_TEST_MESSAGE } },
    );
    if (sent.ok) return { sent: true };
    const reason = describeFailure(sent);
    await this.prisma.dingTalkApp.updateMany({ where: { id: app.id }, data: { lastError: reason } });
    throw new BadGatewayException(
      mayHaveArrived(sent) ? `${reason}. The test message may or may not have arrived.` : `The test message was not sent. ${reason}.`,
    );
  }

  /** `GET /admin/integrations/dingtalk`: the switch, and how many apps accounts connected, how many of them on. */
  async adminSettings(): Promise<DingTalkAdminSettings> {
    const [allowed, connectedApps, enabledApps] = await Promise.all([
      this.allowed(),
      this.prisma.dingTalkApp.count(),
      this.prisma.dingTalkApp.count({ where: { enabled: true } }),
    ]);
    return { allowed, connectedApps, enabledApps };
  }

  /** `PUT /admin/integrations/dingtalk`: switch it, as `adminId`. Asking for the state it is in writes nothing. */
  async setAllowed(adminId: string, allowed: boolean): Promise<DingTalkAdminSettings> {
    if ((await this.allowed()) !== allowed) {
      await this.prisma.dingTalkDeploymentSetting.upsert({
        where: { id: 1 },
        create: { id: 1, allowed, updatedById: adminId },
        update: { allowed, updatedById: adminId, updatedAt: new Date() },
      });
      this.logger.log(`DingTalk bots ${allowed ? 'allowed' : 'turned off'} by administrator ${adminId}`);
    }
    return this.adminSettings();
  }

  /** `DELETE /admin/users/:id/dingtalk`: remove an account's app. 404 for no such account; none to remove is answered so. */
  async removeByAdmin(adminId: string, userId: string): Promise<{ removed: boolean }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException('user not found');
    const { count } = await this.prisma.dingTalkApp.deleteMany({ where: { ownerId: userId } });
    if (count > 0) this.logger.log(`administrator ${adminId} removed the DingTalk app of account ${userId}`);
    return { removed: count > 0 };
  }
}
