import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  FEISHU_NOT_ALLOWED,
  FEISHU_NOT_ALLOWED_MESSAGE,
  FEISHU_SDK_APP_ID_RE,
  FEISHU_SETUP_REPLACE_CONFIRM_REQUIRED,
  type FeishuIntegration,
  type FeishuPlatform,
  type FeishuSetupApproveRequest,
  type FeishuSetupLookupResponse,
  type FeishuSetupPollResponse,
  type FeishuSetupSessionStatus,
  type FeishuSetupStartRequest,
  type FeishuSetupStartResponse,
} from '@orbit/shared';
import { generateToken, generateUserCode, sha256 } from '../common/crypto.util';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { PrismaService } from '../prisma/prisma.service';
import { FeishuAppService } from './feishu-app.service';
import { FeishuLinkService } from './feishu-link.service';
import { recordForTeam } from '../accounts/team-audit';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';

/** Approval deadline: 10 minutes (matches runner device enrollment and PAT device login). */
export const FEISHU_SETUP_APPROVAL_TTL_MS = 10 * 60 * 1000;
/** Read-only poll window: 30 minutes from creation so the agent can watch long connection + owner binding. */
export const FEISHU_SETUP_POLL_TTL_MS = 30 * 60 * 1000;
/** Recommended client poll cadence in seconds. */
export const FEISHU_SETUP_POLL_INTERVAL_S = 3;
/** Multi-replica DB cap: active PENDING setup sessions per requester IP. */
export const FEISHU_SETUP_MAX_PENDING_PER_IP = 5;
/** Per-IP start rate limit: 10 requests per 10 minutes. */
const START_WINDOW_MS = 10 * 60_000;
const START_MAX_PER_IP = 10;
/** Per-user lookup/approve/deny throttle: 20 requests per 5 minutes (prevents online userCode guessing). */
const LOOKUP_WINDOW_MS = 5 * 60_000;
const LOOKUP_MAX_PER_USER = 20;
/** Per-poll-token throttle: 40 polls per minute (allows ~1.5s cadence with headroom). */
const POLL_WINDOW_MS = 60_000;
const POLL_MAX_PER_TOKEN = 40;
/** Cleanup sweep cadence and retention after expiry. */
const PURGE_INTERVAL_MS = 15 * 60_000;
const PURGE_RETENTION_MS = 60 * 60_000;

function publicOrigin(): string {
  return (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
}

/**
 * Normalize a typed or pasted user code into `XXXXX-XXXXX` (10 characters from `generateUserCode()`).
 * Accepts spaces, missing hyphens, and lowercase input. Returns null if the shape cannot be a valid code.
 */
export function normalizeFeishuSetupCode(raw: string): string | null {
  const clean = raw.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z2-9]{10}$/.test(clean)) return null;
  return `${clean.slice(0, 5)}-${clean.slice(5)}`;
}

/**
 * Secret-free Agent-First Feishu setup handoff (`feishu_setup_session`, docs/design/feishu-agent-setup.md).
 *
 * An agent (local or Orbit-hosted) stages `{ platform, appId }` with zero Orbit credentials and zero outbound
 * Feishu calls, receiving a short `userCode` (`XXXXX-XXXXX`), an `approveUrl`, and a scoped read-only `pollToken`.
 * The signed-in owner opens the link, verifies the code, origin IP, account and App ID, enters App Secret directly
 * into Orbit's masked `OWNER_INTERACTIVE` form, and clicks Approve & connect.
 */
@Injectable()
export class FeishuSetupSessionsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FeishuSetupSessionsService.name);
  private readonly startBuckets = new Map<string, number[]>();
  private readonly lookupBuckets = new Map<string, number[]>();
  private readonly pollBuckets = new Map<string, number[]>();
  private purgeTimer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: FeishuAppService,
    private readonly links: FeishuLinkService,
    @Optional() private readonly leader?: ControlPlaneLeader,
  ) {}

  onApplicationBootstrap(): void {
    this.purgeTimer = setInterval(() => {
      if (this.leader && !this.leader.leads()) return;
      this.purgeExpired().catch((err) => this.logger.warn(`feishu setup session purge failed: ${(err as Error).message}`));
    }, PURGE_INTERVAL_MS);
    this.purgeTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.purgeTimer);
  }

  /** `POST /integrations/feishu/setup-sessions`: public, secret-free, zero outbound Feishu network I/O. */
  async start(input: FeishuSetupStartRequest, requesterIp: string | null): Promise<FeishuSetupStartResponse> {
    if (!(await this.apps.allowed())) {
      throw new ForbiddenException({ code: FEISHU_NOT_ALLOWED, message: FEISHU_NOT_ALLOWED_MESSAGE });
    }
    const appId = input.appId.trim();
    if (!FEISHU_SDK_APP_ID_RE.test(appId)) {
      throw new BadRequestException('App ID must match cli_ followed by 16 hex digits.');
    }
    const ipKey = requesterIp?.trim() || 'unknown';
    this.throttle(this.startBuckets, ipKey, START_WINDOW_MS, START_MAX_PER_IP, 'Too many Feishu setup requests; wait a few minutes and try again.');

    const now = new Date();
    if (requesterIp) {
      const pendingFromIp = await this.prisma.feishuSetupSession.count({
        where: { requesterIp, status: 'PENDING', approvalExpiresAt: { gt: now } },
      });
      if (pendingFromIp >= FEISHU_SETUP_MAX_PENDING_PER_IP) {
        throw new HttpException(
          'Too many pending Feishu setup requests from this network; approve or wait for an existing one to expire.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const pollToken = generateToken(32);
    const pollTokenHash = sha256(pollToken);
    const approvalExpiresAt = new Date(now.getTime() + FEISHU_SETUP_APPROVAL_TTL_MS);
    const pollExpiresAt = new Date(now.getTime() + FEISHU_SETUP_POLL_TTL_MS);
    const userCode = await this.insertWithUniqueUserCode({
      pollTokenHash,
      platform: input.platform,
      appId,
      requesterIp: requesterIp || null,
      approvalExpiresAt,
      pollExpiresAt,
    });

    const approveUrl = `${publicOrigin()}/settings/integrations/feishu?setup=${encodeURIComponent(userCode)}`;
    return {
      userCode,
      approveUrl,
      pollToken,
      pollIntervalSeconds: FEISHU_SETUP_POLL_INTERVAL_S,
      approvalExpiresAt: approvalExpiresAt.toISOString(),
      pollExpiresAt: pollExpiresAt.toISOString(),
    };
  }

  /** `POST /integrations/feishu/setup-sessions/poll`: scoped read-only status for the staging agent. */
  async poll(pollToken: string): Promise<FeishuSetupPollResponse> {
    const hash = sha256(pollToken);
    this.throttle(this.pollBuckets, hash, POLL_WINDOW_MS, POLL_MAX_PER_TOKEN, 'Polling too frequently; wait a few seconds.');
    const row = await this.prisma.feishuSetupSession.findUnique({ where: { pollTokenHash: hash } });
    if (!row) throw new NotFoundException('Unknown setup session.');

    const now = new Date();
    if (row.status === 'PENDING') {
      if (row.approvalExpiresAt <= now) return { status: 'EXPIRED' };
      return { status: 'PENDING' };
    }
    if (row.status === 'DENIED') return { status: 'DENIED' };
    if (row.status === 'EXPIRED' || row.pollExpiresAt <= now) return { status: 'EXPIRED' };

    // APPROVED and within pollExpiresAt: read ONLY the app row matching (the account it was approved in, appId).
    if (!row.decidedById) return { status: 'EXPIRED' };
    const app = await this.prisma.feishuApp.findFirst({
      where: { ownerId: row.accountId ?? row.decidedById, appId: row.appId },
      select: {
        platform: true,
        appId: true,
        botName: true,
        lastEventAt: true,
        ownerOpenId: true,
        ownerName: true,
        lastError: true,
      },
    });
    if (!app) return { status: 'REPLACED' };

    const connectedReplicas = await this.apps.connectedReplicas(app.appId);
    return {
      status: 'APPROVED',
      platform: app.platform as FeishuPlatform,
      appId: app.appId,
      botName: app.botName,
      connectedReplicas,
      lastEventAt: app.lastEventAt?.toISOString() ?? null,
      ownerBound: app.ownerOpenId !== null,
      ownerNameReadable: app.ownerOpenId !== null && app.ownerName !== null && app.ownerName.trim() !== '',
      lastError: app.lastError,
      pollExpiresAt: row.pollExpiresAt.toISOString(),
    };
  }

  /** `GET /integrations/feishu/setup-sessions/:userCode`: signed-in owner preview before approval. */
  async lookup(ownerId: string, rawCode: string, browserIp: string | null, actorId = ownerId): Promise<FeishuSetupLookupResponse> {
    this.throttle(this.lookupBuckets, actorId, LOOKUP_WINDOW_MS, LOOKUP_MAX_PER_USER, 'Too many setup code lookups; wait a few minutes.');
    const row = await this.findByCode(ownerId, rawCode);
    const status = effectiveStatus(row);

    const existing = await this.prisma.feishuApp.findUnique({
      where: { ownerId },
      select: { platform: true, appId: true, botName: true, _count: { select: { chatRoutes: true } } },
    });

    return {
      userCode: row.userCode,
      platform: row.platform as FeishuPlatform,
      appId: row.appId,
      requesterIp: row.requesterIp,
      sameNetworkAsBrowser: Boolean(row.requesterIp && browserIp && row.requesterIp === browserIp),
      status,
      approvalExpiresAt: row.approvalExpiresAt.toISOString(),
      existingApp: existing
        ? {
            platform: existing.platform as FeishuPlatform,
            appId: existing.appId,
            botName: existing.botName,
            isSameApp: existing.platform === row.platform && existing.appId === row.appId,
            connectedGroupCount: existing._count.chatRoutes,
          }
        : null,
    };
  }

  /**
   * `POST /integrations/feishu/setup-sessions/:userCode/approve`: owner enters App Secret and confirms.
   * Calls `FeishuAppService.connect` so admin switch, credential check, advisory lock and `FEISHU_APP_TAKEN`
   * all run through the one authoritative path. If credentials are rejected, the setup session stays `PENDING`
   * so the owner can correct a mistyped App Secret without restarting.
   */
  async approve(ownerId: string, rawCode: string, input: FeishuSetupApproveRequest, actorId = ownerId): Promise<FeishuIntegration> {
    this.throttle(this.lookupBuckets, actorId, LOOKUP_WINDOW_MS, LOOKUP_MAX_PER_USER, 'Too many setup approval attempts; wait a few minutes.');
    const row = await this.findByCode(ownerId, rawCode);
    const now = new Date();
    if (row.status === 'DENIED') throw new ConflictException('This setup request was declined.');
    if (row.status === 'APPROVED') throw new ConflictException('This setup request was already approved.');
    if (row.status !== 'PENDING' || row.approvalExpiresAt <= now) {
      throw new ConflictException('This setup request has expired. Ask your agent to start a new one.');
    }

    const existing = await this.prisma.feishuApp.findUnique({
      where: { ownerId },
      select: { platform: true, appId: true, botName: true, _count: { select: { chatRoutes: true } } },
    });
    const isReplacingDifferentApp = Boolean(existing && (existing.platform !== row.platform || existing.appId !== row.appId));
    if (isReplacingDifferentApp && input.confirmReplace !== true) {
      throw new ConflictException({
        code: FEISHU_SETUP_REPLACE_CONFIRM_REQUIRED,
        message: 'Confirm that you want to replace your current Feishu app and remove its connected group settings.',
      });
    }

    const integration = await this.apps.connect(ownerId, {
      platform: row.platform as FeishuPlatform,
      appId: row.appId,
      appSecret: input.appSecret,
    }, actorId);

    const decided = await withTransactionRetry(this.prisma, async (tx) => {
      const approved = await tx.feishuSetupSession.updateMany({
        where: { id: row.id, status: 'PENDING', approvalExpiresAt: { gt: now } },
        data: { status: 'APPROVED', decidedById: actorId, accountId: ownerId, decidedAt: new Date() },
      });
      if (approved.count > 0) await recordForTeam(tx, ownerId, actorId, 'team.card_allowed', { card: 'FEISHU_SETUP', cardId: row.id });
      return approved;
    }, loggedRetry(this.logger, 'feishuSetupSessions.approve'));
    if (decided.count === 0) {
      throw new ConflictException('This setup request was already decided or expired.');
    }

    this.links.wake();
    this.logger.log(`account ${ownerId} approved Feishu setup session for ${row.appId} (${row.platform})`);
    return integration;
  }

  /** `POST /integrations/feishu/setup-sessions/:userCode/deny`: owner declines the staged setup. */
  async deny(ownerId: string, rawCode: string, actorId = ownerId): Promise<{ status: 'DENIED' }> {
    this.throttle(this.lookupBuckets, actorId, LOOKUP_WINDOW_MS, LOOKUP_MAX_PER_USER, 'Too many setup attempts; wait a few minutes.');
    const row = await this.findByCode(ownerId, rawCode);
    if (row.status === 'DENIED') return { status: 'DENIED' };
    if (row.status === 'APPROVED') throw new ConflictException('This setup request was already approved.');
    const now = new Date();
    if (row.status !== 'PENDING' || row.approvalExpiresAt <= now) {
      throw new ConflictException('This setup request has expired.');
    }
    await this.prisma.feishuSetupSession.updateMany({
      where: { id: row.id, status: 'PENDING' },
      data: { status: 'DENIED', decidedById: actorId, accountId: ownerId, decidedAt: now },
    });
    return { status: 'DENIED' };
  }

  /** Delete stale setup rows older than 1 hour past their relevant deadline (leader-gated in production). */
  async purgeExpired(): Promise<number> {
    const cutoff = new Date(Date.now() - PURGE_RETENTION_MS);
    const { count } = await this.prisma.feishuSetupSession.deleteMany({
      where: {
        OR: [
          { pollExpiresAt: { lt: cutoff } },
          { status: { in: ['PENDING', 'DENIED', 'EXPIRED'] }, approvalExpiresAt: { lt: cutoff } },
        ],
      },
    });
    return count;
  }

  private async findByCode(ownerId: string, rawCode: string) {
    const userCode = normalizeFeishuSetupCode(rawCode);
    if (!userCode) throw new NotFoundException('Setup code not found.');
    const row = await this.prisma.feishuSetupSession.findUnique({ where: { userCode } });
    if (!row) throw new NotFoundException('Setup code not found.');
    // Once a code is decided, only the account it was decided in reads it (before 2390, its person's own).
    if (row.decidedById && (row.accountId ?? row.decidedById) !== ownerId) throw new NotFoundException('Setup code not found.');
    return row;
  }

  private async insertWithUniqueUserCode(data: {
    pollTokenHash: string;
    platform: FeishuPlatform;
    appId: string;
    requesterIp: string | null;
    approvalExpiresAt: Date;
    pollExpiresAt: Date;
  }): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const userCode = generateUserCode();
      try {
        await this.prisma.feishuSetupSession.create({
          data: {
            userCode,
            pollTokenHash: data.pollTokenHash,
            platform: data.platform,
            appId: data.appId,
            requesterIp: data.requesterIp,
            approvalExpiresAt: data.approvalExpiresAt,
            pollExpiresAt: data.pollExpiresAt,
          },
        });
        return userCode;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        throw error;
      }
    }
    throw new ConflictException('Could not allocate a unique setup code; try again.');
  }

  private throttle(buckets: Map<string, number[]>, key: string, windowMs: number, max: number, message: string): void {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= max) {
      buckets.set(key, recent);
      throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    buckets.set(key, recent);
    // Keep in-memory maps bounded.
    if (buckets.size > 5000) {
      for (const [k, times] of buckets) {
        if (times.every((t) => t <= cutoff)) buckets.delete(k);
      }
    }
  }
}

function effectiveStatus(row: { status: string; approvalExpiresAt: Date }): FeishuSetupSessionStatus {
  if (row.status === 'PENDING' && row.approvalExpiresAt <= new Date()) return 'EXPIRED';
  return row.status as FeishuSetupSessionStatus;
}
