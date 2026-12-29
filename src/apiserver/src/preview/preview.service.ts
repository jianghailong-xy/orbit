import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';

import { generateToken, sha256 } from '../common/crypto.util';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { MANAGED_RUNNER_PREVIEW_GATE, MANAGED_RUNNER_PREVIEW_OFF, type ManagedRunnerPreviewGate } from '../managed-runners/managed-runner-preview-gate';
import { accountPreviewsEnabled, previewIsLive, previewView, publicPreviewActive, publicPreviewsEnabled } from '../managed-runners/sandbox-preview';
import { accountServicesEnabled } from '../managed-runners/managed-runner-services-gate';
import { SERVICE_RETRY_AFTER_SECONDS, type ServiceLifecycle } from '../managed-runners/service-lifecycle';
import { SERVICE_LIFECYCLE } from '../managed-runners/service-sweep';
import { SANDBOX_RUNTIME, type SandboxRuntime } from '../managed-runners/sandbox-worker';
import { PrismaService } from '../prisma/prisma.service';
import {
  PREVIEW_CODE_MS,
  PREVIEW_COOKIE,
  PREVIEW_COOKIE_SECONDS,
  PREVIEW_NONCE_SECONDS,
  PREVIEW_NONCE_COOKIE,
  PREVIEW_PUBLIC_ACK_COOKIE,
  PREVIEW_TARGET_SECONDS,
  isPreviewHtmlNavigation,
  isPreviewWebSocket,
  normalizePreviewHost,
  previewCookieMatches,
  previewCookieValues,
  previewNonceCookie,
  previewPublicAckCookie,
  previewReportHtml,
  previewReportReceivedHtml,
  previewReturnPath,
  previewSessionCookie,
  publicPreviewWarningHtml,
  readPreviewState,
  sanitizedPreviewCookie,
  signPreviewCookie,
  signPreviewState,
  signPreviewTarget,
  stoppedPreviewHtml,
  type PreviewState,
} from './preview-auth';
import { PreviewRateLimiter } from './preview-rate-limiter';

const ROUTE_INCLUDE = {
  sandbox: { include: { account: { select: { preferences: true, user: { select: { disabledAt: true, preferences: true } } } } } },
  service: { include: { account: { select: { preferences: true, user: { select: { disabledAt: true, preferences: true } } } } } },
} satisfies Prisma.ManagedSandboxRouteInclude;
type RouteRow = Prisma.ManagedSandboxRouteGetPayload<{ include: typeof ROUTE_INCLUDE }>;

type PreviewAccount = { disabledAt?: Date | null; user?: { disabledAt: Date | null } | null };

function previewAccountDisabled(account: PreviewAccount): boolean {
  return Boolean(account.disabledAt ?? account.user?.disabledAt);
}

export interface PreviewGrantInput {
  host: string;
  /** The signed return path and nonce hash an unauthenticated navigation received. Direct clients leave it absent. */
  state?: string;
  /** Direct clients may name a path; the browser flow's signed state already carries it. */
  rt?: string;
}

export type PreviewAuthorization =
  | { kind: 'RETRY'; retryAfter: number }
  /** `indexable` permits indexing; `permanent` selects the gateway's permanent-App request budgets. */
  | { kind: 'ALLOW'; target: string; cookie: string; indexable: boolean; permanent: boolean }
  | { kind: 'CHALLENGE'; location: string; cookie: string }
  | { kind: 'PUBLIC_WARNING'; html: string }
  | { kind: 'STOPPED'; html: string; sessionUrl: string; navigation: boolean };

export type PreviewRedemption =
  | { kind: 'BIND'; location: string; cookie: string }
  | { kind: 'OPEN'; location: string; cookie: string; clearNonce: string };

const logger = new Logger('PreviewService');
const notFound = () => new NotFoundException('preview not found');
const authRequired = () => new UnauthorizedException({ code: 'PREVIEW_AUTH_REQUIRED', message: 'This preview is available only to its owner.' });
const invalidHandshake = () => new UnauthorizedException({ code: 'PREVIEW_HANDSHAKE_INVALID', message: 'This preview sign-in is invalid, expired, or was started in another browser.' });

@Injectable()
export class PreviewService {
  /** A spec can move the handshake clock without moving PostgreSQL's. */
  now: () => Date = () => new Date();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() @Inject(SANDBOX_RUNTIME) private readonly runtime: SandboxRuntime | null,
    @Optional() @Inject(MANAGED_RUNNER_PREVIEW_GATE) private readonly gate: ManagedRunnerPreviewGate = MANAGED_RUNNER_PREVIEW_OFF,
    @Optional() private readonly limits: PreviewRateLimiter = new PreviewRateLimiter(),
    @Optional() @Inject(SERVICE_LIFECYCLE) private readonly services: ServiceLifecycle | null = null,
  ) {}

  /** The owner's LOGIN has already been authenticated at the controller. A foreign route is the same 404 as none. */
  async grant(userId: string, input: PreviewGrantInput): Promise<{ authorizationUrl: string }> {
    const { key } = this.environment();
    const host = normalizePreviewHost(input.host);
    if (!host) throw notFound();
    const route = await this.prisma.managedSandboxRoute.findFirst({
      where: { host, revokedAt: null, OR: [{ sandbox: { accountId: userId } }, { service: { accountId: userId } }] },
      include: ROUTE_INCLUDE,
    });
    const ownerAccount = route?.sandbox?.account ?? route?.service?.account ?? null;
    if (!route || !ownerAccount || previewAccountDisabled(ownerAccount)) throw notFound();
    if (route.service && !this.serviceRouteEnabled(route)) throw notFound();
    if (route.sandbox && (!this.previewEnabled() || !accountPreviewsEnabled(ownerAccount))) throw notFound();

    const now = this.now();
    let state: PreviewState | null;
    if (input.state === undefined) {
      const nonce = generateToken(32);
      state = {
        v: 1, host, rt: previewReturnPath(input.rt), nonce, nonceHash: sha256(nonce),
        exp: Math.floor(now.getTime() / 1000) + PREVIEW_NONCE_SECONDS,
      };
    } else {
      state = readPreviewState(key, input.state, host, now);
    }
    if (!state) throw new BadRequestException({ code: 'PREVIEW_STATE_INVALID', message: 'Open the preview again to start a new sign-in.' });

    const code = generateToken(32);
    const signedState = signPreviewState(key, state);
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.managedSandboxRouteAuthCode.deleteMany({ where: { expiresAt: { lte: now } } });
      await tx.managedSandboxRouteAuthCode.create({
        data: {
          codeHash: sha256(code), routeId: route.id, userId, host, nonceHash: state.nonceHash,
          expiresAt: new Date(now.getTime() + PREVIEW_CODE_MS),
        },
      });
    }, loggedRetry(logger, 'preview.grant'));
    return { authorizationUrl: previewAuthUrl(host, code, signedState) };
  }

  /** The gateway's auth_request: a live public grant or the route owner's cookie may reach the run Pod. */
  async authorize(input: {
    host: unknown;
    method: unknown;
    accept: unknown;
    cookie: unknown;
    upgrade?: unknown;
    origin?: unknown;
    rt?: unknown;
    ip?: unknown;
  }): Promise<PreviewAuthorization> {
    const { runtime, key } = this.environment();
    const host = normalizePreviewHost(input.host);
    if (!host) throw notFound();
    const route = await this.route(host);
    if (!route || route.revokedAt) throw notFound();
    const targetRow = route.sandbox ?? route.service;
    if (!targetRow || previewAccountDisabled(targetRow.account)) throw notFound();
    const now = this.now();
    const navigation = isPreviewHtmlNavigation(input.method, input.accept);
    if (route.sandbox) {
      const view = previewView(route, route.sandbox, now);
      if (view.state === 'REVOKED') throw notFound();
      if (view.state === 'STOPPED') return this.stopped(route, navigation);
      if (!previewIsLive(route, route.sandbox)) throw notReady();
    } else {
      if (!this.serviceRouteEnabled(route)) throw notFound();
      if (targetRow.state === 'DELETED' || route.service?.deletedAt) throw notFound();
      if (['STOPPED', 'FAILED', 'CRASH_LOOP', 'STOPPING'].includes(targetRow.state)) return this.stopped(route, navigation);
      if (targetRow.state !== 'RUNNING') return { kind: 'RETRY', retryAfter: SERVICE_RETRY_AFTER_SECONDS };
    }

    const isPublic = publicPreviewActive(route, now) && await publicPreviewsEnabled(this.prisma);
    if (isPublic) {
      this.limits.take(host, typeof input.ip === 'string' ? input.ip : '', route.publicUntilTurnedOff, now.getTime());
      const acknowledged = previewCookieValues(input.cookie, PREVIEW_PUBLIC_ACK_COOKIE);
      if (navigation && (acknowledged.length !== 1 || acknowledged[0] !== '1')) {
        return { kind: 'PUBLIC_WARNING', html: publicPreviewWarningHtml(previewReturnPath(input.rt)) };
      }
    } else {
      const cookies = previewCookieValues(input.cookie, PREVIEW_COOKIE);
      const authenticated = cookies.length === 1 && previewCookieMatches(key, cookies[0], {
        routeId: route.id, userId: targetRow.accountId, host,
      }, now);
      if (!authenticated) {
        if (!navigation || isPreviewWebSocket(input.upgrade)) throw authRequired();
        const nonce = generateToken(32);
        const state = signPreviewState(key, {
          v: 1, host, rt: previewReturnPath(input.rt), nonceHash: sha256(nonce),
          exp: Math.floor(now.getTime() / 1000) + PREVIEW_NONCE_SECONDS,
        });
        const query = new URLSearchParams({ host, state });
        return { kind: 'CHALLENGE', location: `${this.publicOrigin()}/preview/open?${query}`, cookie: previewNonceCookie(nonce) };
      }
    }
    if (isPreviewWebSocket(input.upgrade) && input.origin !== undefined && input.origin !== `https://${host}`) {
      throw new UnauthorizedException({ code: 'PREVIEW_ORIGIN_REFUSED', message: 'This WebSocket origin cannot use preview credentials.' });
    }

    const kube = route.service ? this.services!.kube : runtime.lifecycle.kube;
    let podIP: string | null | undefined;
    if (route.service) {
      // PostgreSQL alone, so a Kubernetes API outage does not take running apps down. The row changes before a Pod is
      // replaced, and the edge pins the run's own key, so an address another Pod got in the meantime is refused there.
      podIP = route.service.podIp;
      if (!podIP || !route.peerPublicKey || route.peerRunStartedAt?.getTime() !== route.service.runStartedAt?.getTime()) {
        return { kind: 'RETRY', retryAfter: SERVICE_RETRY_AFTER_SECONDS };
      }
    } else {
      podIP = targetRow.podName ? (await kube.pods.get(targetRow.podName))?.status?.podIP : null;
    }
    if (!podIP || !route.peerPublicKey) throw notReady();
    const targetSeconds = Math.floor(now.getTime() / 1000) + PREVIEW_TARGET_SECONDS;
    const exp = isPublic && !route.publicUntilTurnedOff ? Math.min(targetSeconds, Math.floor(route.publicUntil!.getTime() / 1000)) : targetSeconds;
    const target = signPreviewTarget(key, {
      namespace: kube.namespace, podIP, port: route.port, peerPubKey: route.peerPublicKey,
      routeId: route.id, exp, auth: isPublic ? 'public' : 'owner',
    });
    const permanent = isPublic && route.publicUntilTurnedOff;
    return { kind: 'ALLOW', target, cookie: sanitizedPreviewCookie(input.cookie), indexable: permanent, permanent };
  }

  /** Consume only once, after the browser proves the nonce bound into the code. */
  async redeem(hostInput: unknown, code: unknown, stateInput: unknown, cookieHeader: unknown): Promise<PreviewRedemption> {
    const { key } = this.environment();
    const host = normalizePreviewHost(hostInput);
    if (!host) throw notFound();
    const state = readPreviewState(key, stateInput, host, this.now());
    if (!state || typeof code !== 'string' || code === '') throw invalidHandshake();
    const nonces = previewCookieValues(cookieHeader, PREVIEW_NONCE_COOKIE);
    if (nonces.length === 0 && state.nonce !== undefined) {
      if (sha256(state.nonce) !== state.nonceHash) throw invalidHandshake();
      // A one-click client has no preview-origin cookie yet. Bind it here, then redeem on the next request with that cookie.
      return { kind: 'BIND', location: previewAuthUrl(host, code, stateInput as string), cookie: previewNonceCookie(state.nonce) };
    }
    if (nonces.length !== 1 || sha256(nonces[0]) !== state.nonceHash) throw invalidHandshake();

    const now = this.now();
    const redeemed = await withTransactionRetry(this.prisma, async (tx) => {
      const row = await tx.managedSandboxRouteAuthCode.findUnique({
        where: { codeHash: sha256(code) },
        include: { route: { select: { host: true, sandbox: { select: { accountId: true } }, service: { select: { accountId: true } } } } },
      });
      const routeOwnerId = row?.route.sandbox?.accountId ?? row?.route.service?.accountId;
      if (!row || row.host !== host || row.nonceHash !== state.nonceHash || row.route.host !== host || routeOwnerId !== row.userId) {
        throw invalidHandshake();
      }
      const { count } = await tx.managedSandboxRouteAuthCode.updateMany({
        where: { id: row.id, host, nonceHash: state.nonceHash, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      if (count !== 1) throw invalidHandshake();
      return row;
    }, loggedRetry(logger, 'preview.redeem'));
    const cookie = signPreviewCookie(key, {
      v: 1, routeId: redeemed.routeId, userId: redeemed.userId, host,
      exp: Math.floor(now.getTime() / 1000) + PREVIEW_COOKIE_SECONDS,
    });
    return { kind: 'OPEN', location: state.rt, cookie: previewSessionCookie(cookie), clearNonce: previewNonceCookie(null) };
  }

  async publicAck(hostInput: unknown, rt: unknown): Promise<{ location: string; cookie: string }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const route = host ? await this.route(host) : null;
    if (!route || !(route.sandbox ? !previewAccountDisabled(route.sandbox.account) : this.serviceRouteEnabled(route)) || !publicPreviewActive(route, this.now())
      || !(await publicPreviewsEnabled(this.prisma))) throw notFound();
    return { location: previewReturnPath(rt), cookie: previewPublicAckCookie(route.publicUntilTurnedOff) };
  }

  async reportPage(hostInput: unknown): Promise<{ html: string }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const route = host ? await this.route(host) : null;
    if (!route || !(route.sandbox?.account ?? route.service?.account) || previewAccountDisabled((route.sandbox?.account ?? route.service?.account)!)) throw notFound();
    return { html: previewReportHtml(host!) };
  }

  async report(hostInput: unknown, reasonInput: unknown, detailsInput: unknown, ip: string): Promise<{ accepted: true }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const route = host ? await this.route(host) : null;
    const reason = typeof reasonInput === 'string' ? reasonInput.trim() : '';
    const account = route?.sandbox?.account ?? route?.service?.account ?? null;
    if (!route || !account || previewAccountDisabled(account)) throw notFound();
    if (!reason || reason.length > 200) throw new BadRequestException('reason is required and may be at most 200 characters');
    const details = typeof detailsInput === 'string' ? detailsInput.trim() : '';
    if (details.length > 4_000) throw new BadRequestException('details may be at most 4000 characters');
    this.limits.report(ip);
    await this.prisma.activity.create({
      data: {
        type: 'preview.abuse_report',
        payload: {
          routeId: route.id, host: route.host, reason, ...(details ? { details } : {}), reporterIpHash: sha256(ip),
        } as Prisma.InputJsonValue,
      },
    });
    return { accepted: true };
  }

  reportReceivedPage(): { html: string } {
    return { html: previewReportReceivedHtml() };
  }

  /** The gateway's stopped error page is resolved by Host, never by a caller-supplied session address. */
  async stoppedPage(hostInput: unknown): Promise<{ html: string; sessionUrl: string }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const route = host ? await this.route(host) : null;
    if (!route || route.revokedAt) throw notFound();
    const stopped = route.sandbox ? previewView(route, route.sandbox).state === 'STOPPED'
      : this.serviceRouteEnabled(route) && ['STOPPED', 'FAILED', 'CRASH_LOOP', 'STOPPING'].includes(route.service!.state);
    if (!stopped) throw notFound();
    return this.stopped(route, true);
  }

  /** The gateway's first-visit public warning page is resolved by Host and validated return path. */
  async publicWarningPage(hostInput: unknown, rt: unknown): Promise<{ html: string }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const route = host ? await this.route(host) : null;
    if (!route || !(route.sandbox ? !previewAccountDisabled(route.sandbox.account) : this.serviceRouteEnabled(route)) || !publicPreviewActive(route, this.now())
      || !(await publicPreviewsEnabled(this.prisma))) throw notFound();
    return { html: publicPreviewWarningHtml(previewReturnPath(rt)) };
  }

  private serviceRouteEnabled(route: RouteRow): boolean {
    const service = route.service;
    return !!(this.services?.enabled && service && !service.deletedAt && !previewAccountDisabled(service.account)
      && service.deploymentId === this.services.deploymentId && accountServicesEnabled(service.account));
  }

  private environment(): { runtime: SandboxRuntime; key: Buffer } {
    const runtime = this.runtime;
    const preview = runtime?.lifecycle.sandbox.preview;
    if (!runtime?.enabled || !preview || (!this.previewEnabled() && !this.services?.enabled)) throw notFound();
    return { runtime, key: Buffer.from(preview.hmacKey, 'hex') };
  }

  private previewEnabled(): boolean {
    return this.gate.enabled && !!this.runtime?.lifecycle.previews.on;
  }

  private async route(host: string): Promise<RouteRow | null> {
    const route = await this.prisma.managedSandboxRoute.findUnique({ where: { host }, include: ROUTE_INCLUDE });
    if (route?.sandbox && !this.previewEnabled()) return null;
    if (route?.service && !this.serviceRouteEnabled(route)) return null;
    return route;
  }

  private stopped(route: RouteRow, navigation: boolean): { kind: 'STOPPED'; html: string; sessionUrl: string; navigation: boolean } {
    const sessionId = route.sandbox?.runsForSessionId ?? route.sandbox?.createdBySessionId ?? null;
    const sessionUrl = sessionId ? `${this.publicOrigin()}/sessions/${uuidToBase62(sessionId)}` : `${this.publicOrigin()}/`;
    return { kind: 'STOPPED', html: stoppedPreviewHtml(sessionUrl), sessionUrl, navigation };
  }

  private publicOrigin(): string {
    return (this.config.get<string>('PUBLIC_ORIGIN')?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
  }
}

function previewAuthUrl(host: string, code: string, state: string): string {
  return `https://${host}/.orbit/auth?${new URLSearchParams({ code, state })}`;
}

function notReady(): ServiceUnavailableException {
  return new ServiceUnavailableException({ code: 'PREVIEW_NOT_READY', message: 'This preview is not ready yet. Try again shortly.' });
}
