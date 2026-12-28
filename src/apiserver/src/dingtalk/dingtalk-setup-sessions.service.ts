import {
  ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException,
  type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import { Prisma, type DingTalkSetupSession } from '@prisma/client';
import {
  DINGTALK_NOT_ALLOWED,
  DINGTALK_NOT_ALLOWED_MESSAGE,
  DINGTALK_SETUP_REPLACE_CONFIRM_REQUIRED,
  type DingTalkIntegration,
  type DingTalkSetupApproveRequest,
  type DingTalkSetupExistingApp,
  type DingTalkSetupLookupResponse,
  type DingTalkSetupPollResponse,
  type DingTalkSetupStartRequest,
  type DingTalkSetupStartResponse,
  type DingTalkSetupStatus,
} from '@orbit/shared';
import { generateToken, generateUserCode, sha256 } from '../common/crypto.util';
import { windowThrottle } from '../common/window-throttle';
import { normalizeFeishuSetupCode } from '../feishu/feishu-setup-sessions.service';
import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { DingTalkAppService } from './dingtalk-app.service';

/** How long the owner has to approve or decline. */
export const DINGTALK_SETUP_APPROVAL_TTL_MS = 10 * 60_000;
/** How long the agent may poll, from the start: through the connection and the owner's code. */
export const DINGTALK_SETUP_POLL_TTL_MS = 30 * 60_000;
const POLL_INTERVAL_S = 3;
/** Requests waiting for a decision per requester IP, counted in the database, so over every replica. */
export const DINGTALK_SETUP_MAX_PENDING_PER_IP = 5;
const START_WINDOW_MS = 10 * 60_000;
const START_MAX_PER_IP = 10;
/** Lookups and decisions per person, so nobody guesses a code. */
const DECIDE_WINDOW_MS = 5 * 60_000;
const DECIDE_MAX_PER_USER = 20;
const POLL_WINDOW_MS = 60_000;
const POLL_MAX_PER_TOKEN = 40;
const PURGE_INTERVAL_MS = 15 * 60_000;
const PURGE_RETENTION_MS = 60 * 60_000;

export function publicOrigin(): string {
  return (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
}

/**
 * Agent-first DingTalk setup (docs/design/dingtalk-bot.md §10; `dingtalk_setup_session`, migration 2457), as Feishu's
 * (feishu/feishu-setup-sessions.service.ts). An agent without any Orbit credential stages a Client ID, which asks DingTalk
 * nothing, and gets a code for the owner and a token to poll with. The signed-in owner checks the code and the Client ID
 * and enters the Client Secret in Orbit, so the agent never sees it. The leader connects a saved app within seconds
 * (DingTalkLinkService), so nothing here wakes it.
 */
@Injectable()
export class DingTalkSetupSessionsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DingTalkSetupSessionsService.name);
  private readonly starts = new Map<string, number[]>();
  private readonly decisions = new Map<string, number[]>();
  private readonly polls = new Map<string, number[]>();
  private purgeTimer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: DingTalkAppService,
    private readonly leader: ControlPlaneLeader,
  ) {}

  onApplicationBootstrap(): void {
    this.purgeTimer = setInterval(() => {
      if (!this.leader.leads()) return;
      this.purgeExpired().catch((error) => this.logger.warn(`dingtalk setup session purge failed: ${(error as Error).message}`));
    }, PURGE_INTERVAL_MS);
    this.purgeTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.purgeTimer);
  }

  /** `POST /integrations/dingtalk/setup-sessions`: public. */
  async start(input: DingTalkSetupStartRequest, requesterIp: string | null): Promise<DingTalkSetupStartResponse> {
    if (!(await this.apps.allowed())) throw new ForbiddenException({ code: DINGTALK_NOT_ALLOWED, message: DINGTALK_NOT_ALLOWED_MESSAGE });
    windowThrottle(this.starts, requesterIp ?? 'unknown', START_WINDOW_MS, START_MAX_PER_IP, 'Too many DingTalk setup requests; wait a few minutes and try again.');
    const now = Date.now();
    if (requesterIp) {
      const pending = await this.prisma.dingTalkSetupSession.count({
        where: { requesterIp, status: 'PENDING', approvalExpiresAt: { gt: new Date(now) } },
      });
      if (pending >= DINGTALK_SETUP_MAX_PENDING_PER_IP) {
        throw new HttpException(
          'Too many pending DingTalk setup requests from this network; approve or wait for an existing one to expire.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    const pollToken = generateToken(32);
    const approvalExpiresAt = new Date(now + DINGTALK_SETUP_APPROVAL_TTL_MS);
    const pollExpiresAt = new Date(now + DINGTALK_SETUP_POLL_TTL_MS);
    const userCode = await this.insert({
      pollTokenHash: sha256(pollToken), clientId: input.clientId, requesterIp, approvalExpiresAt, pollExpiresAt,
    });
    return {
      userCode,
      approveUrl: `${publicOrigin()}/settings/integrations/dingtalk?setup=${userCode}`,
      pollToken,
      pollIntervalSeconds: POLL_INTERVAL_S,
      approvalExpiresAt: approvalExpiresAt.toISOString(),
      pollExpiresAt: pollExpiresAt.toISOString(),
    };
  }

  /** `POST /integrations/dingtalk/setup-sessions/poll`: the token is the credential, and reads only the app it staged. */
  async poll(pollToken: string): Promise<DingTalkSetupPollResponse> {
    const pollTokenHash = sha256(pollToken);
    windowThrottle(this.polls, pollTokenHash, POLL_WINDOW_MS, POLL_MAX_PER_TOKEN, 'Polling too frequently; wait a few seconds.');
    const row = await this.prisma.dingTalkSetupSession.findUnique({ where: { pollTokenHash } });
    if (!row) throw new NotFoundException('Unknown setup session.');
    const status = statusOf(row);
    if (status !== 'APPROVED') return { status };
    if (!row.decidedById || row.pollExpiresAt <= new Date()) return { status: 'EXPIRED' };
    const { app } = await this.apps.integration(row.accountId ?? row.decidedById);
    if (app?.clientId !== row.clientId) return { status: 'REPLACED' };
    return {
      status,
      clientId: app.clientId,
      connection: app.connection,
      lastMessageAt: app.lastMessageAt,
      ownerBound: app.ownerStaffId !== null,
      lastError: app.lastError,
      quotaExceededAt: app.quotaExceededAt,
      pollExpiresAt: row.pollExpiresAt.toISOString(),
    };
  }

  /** `GET /integrations/dingtalk/setup-sessions/:userCode`: what the owner checks before approving. */
  async lookup(ownerId: string, rawCode: string, browserIp: string | null, actorId: string): Promise<DingTalkSetupLookupResponse> {
    const row = await this.find(ownerId, rawCode, actorId);
    return {
      userCode: row.userCode,
      clientId: row.clientId,
      requesterIp: row.requesterIp,
      sameNetworkAsBrowser: row.requesterIp !== null && row.requesterIp === browserIp,
      status: statusOf(row),
      approvalExpiresAt: row.approvalExpiresAt.toISOString(),
      existingApp: await this.existingApp(ownerId, row.clientId),
    };
  }

  /**
   * `POST /integrations/dingtalk/setup-sessions/:userCode/approve`: the owner's Client Secret, saved through
   * DingTalkAppService.connect, which checks everything a save checks. When that refuses, the request stays pending, so a
   * mistyped secret can be entered again. Another app of the account's is only replaced when the owner said so.
   */
  async approve(ownerId: string, rawCode: string, input: DingTalkSetupApproveRequest, actorId: string): Promise<DingTalkIntegration> {
    const row = await this.find(ownerId, rawCode, actorId);
    this.assertPending(row);
    const existing = await this.existingApp(ownerId, row.clientId);
    if (existing && !existing.isSameApp && input.confirmReplace !== true) {
      throw new ConflictException({
        code: DINGTALK_SETUP_REPLACE_CONFIRM_REQUIRED,
        message: 'Confirm that you want to replace your current DingTalk app and remove its connected group settings.',
      });
    }
    const integration = await this.apps.connect(ownerId, { clientId: row.clientId, clientSecret: input.clientSecret });
    const { count } = await this.prisma.dingTalkSetupSession.updateMany({
      where: { id: row.id, status: 'PENDING' },
      data: { status: 'APPROVED', decidedById: actorId, accountId: ownerId, decidedAt: new Date() },
    });
    if (count === 0) throw new ConflictException('This setup request was already decided.');
    this.logger.log(`account ${ownerId} approved the DingTalk setup of ${row.clientId}`);
    return integration;
  }

  /** `POST /integrations/dingtalk/setup-sessions/:userCode/deny`. */
  async deny(ownerId: string, rawCode: string, actorId: string): Promise<{ status: 'DENIED' }> {
    const row = await this.find(ownerId, rawCode, actorId);
    if (row.status === 'DENIED') return { status: 'DENIED' };
    this.assertPending(row);
    const { count } = await this.prisma.dingTalkSetupSession.updateMany({
      where: { id: row.id, status: 'PENDING' },
      data: { status: 'DENIED', decidedById: actorId, accountId: ownerId, decidedAt: new Date() },
    });
    if (count === 0) throw new ConflictException('This setup request was already decided.');
    return { status: 'DENIED' };
  }

  /** The leader's purge of requests that ran out over an hour ago. */
  async purgeExpired(): Promise<number> {
    const { count } = await this.prisma.dingTalkSetupSession.deleteMany({
      where: { pollExpiresAt: { lt: new Date(Date.now() - PURGE_RETENTION_MS) } },
    });
    return count;
  }

  private assertPending(row: DingTalkSetupSession): void {
    const status = statusOf(row);
    if (status === 'APPROVED') throw new ConflictException('This setup request was already approved.');
    if (status === 'DENIED') throw new ConflictException('This setup request was declined.');
    if (status === 'EXPIRED') throw new ConflictException('This setup request has expired. Ask your agent to start a new one.');
  }

  /** A code another account decided is as unknown as one that never was. */
  private async find(ownerId: string, rawCode: string, actorId: string): Promise<DingTalkSetupSession> {
    windowThrottle(this.decisions, actorId, DECIDE_WINDOW_MS, DECIDE_MAX_PER_USER, 'Too many setup code attempts; wait a few minutes.');
    const userCode = normalizeFeishuSetupCode(rawCode);
    const row = userCode && (await this.prisma.dingTalkSetupSession.findUnique({ where: { userCode } }));
    if (!row || (row.decidedById && (row.accountId ?? row.decidedById) !== ownerId)) throw new NotFoundException('Setup code not found.');
    return row;
  }

  private async existingApp(ownerId: string, clientId: string): Promise<DingTalkSetupExistingApp | null> {
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { ownerId },
      select: { clientId: true, _count: { select: { chatRoutes: { where: { confirmedAt: { not: null } } } } } },
    });
    return app && { clientId: app.clientId, isSameApp: app.clientId === clientId, connectedGroupCount: app._count.chatRoutes };
  }

  /** One row, under a code no other has. */
  private async insert(data: Omit<Prisma.DingTalkSetupSessionUncheckedCreateInput, 'userCode'>): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const userCode = generateUserCode();
      try {
        await this.prisma.dingTalkSetupSession.create({ data: { ...data, userCode } });
        return userCode;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        throw error;
      }
    }
    throw new ConflictException('Could not allocate a unique setup code; try again.');
  }
}

function statusOf(row: DingTalkSetupSession): DingTalkSetupStatus {
  if (row.status === 'PENDING' && row.approvalExpiresAt <= new Date()) return 'EXPIRED';
  return row.status as DingTalkSetupStatus;
}
