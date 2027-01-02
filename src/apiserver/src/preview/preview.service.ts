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

import { accountOff } from '../auth/disabled-accounts';
import { storedPreviewHost } from './preview-domain';
import { generateToken, sha256 } from '../common/crypto.util';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { MANAGED_RUNNER_PREVIEW_GATE, MANAGED_RUNNER_PREVIEW_OFF, type ManagedRunnerPreviewGate } from '../managed-runners/managed-runner-preview-gate';
import {
  accountPreviewsEnabled,
  PREVIEW_SANDBOX_RELATIONS,
  previewIsLive,
  previewView,
  publicPreviewActive,
  publicPreviewsEnabled,
} from '../managed-runners/sandbox-preview';
import { accountServicesEnabled } from '../managed-runners/managed-runner-services-gate';
import { computeDomainCheckProof } from '../managed-runners/service-domain-probe';
import { domainViaToString } from '../managed-runners/service-domains';
import { SERVICE_RETRY_AFTER_SECONDS, type ServiceLifecycle } from '../managed-runners/service-lifecycle';
import { SERVICE_LIFECYCLE } from '../managed-runners/service-sweep';
import { sessionStopsSandbox } from '../managed-runners/sandbox-session-end';
import { SANDBOX_RUNTIME, type SandboxRuntime } from '../managed-runners/sandbox-worker';
import { PrismaService } from '../prisma/prisma.service';
import {
  PREVIEW_CODE_MS,
  PREVIEW_COOKIE,
  PREVIEW_COOKIE_SECONDS,
  PREVIEW_NONCE_SECONDS,
  PREVIEW_NONCE_COOKIE,
  PREVIEW_TARGET_SECONDS,
  failedPreviewHtml,
  isPreviewHtmlNavigation,
  isPreviewWebSocket,
  neutralUnavailableHtml,
  normalizePreviewHost,
  previewCookieMatches,
  previewCookieValues,
  previewNonceCookie,
  previewReportHtml,
  previewReportReceivedHtml,
  previewReturnPath,
  previewSessionCookie,
  readPreviewState,
  sanitizedPreviewCookie,
  signPreviewCookie,
  signPreviewState,
  signPreviewTarget,
  startingPreviewHtml,
  stoppedPreviewHtml,
  type PreviewState,
} from './preview-auth';
import { PreviewRateLimiter } from './preview-rate-limiter';

const ROUTE_INCLUDE = {
  sandbox: {
    include: {
      account: { select: { preferences: true, closedAt: true, user: { select: { disabledAt: true, preferences: true } } } },
      ...PREVIEW_SANDBOX_RELATIONS,
    },
  },
  service: {
    include: {
      account: { select: { preferences: true, closedAt: true, user: { select: { disabledAt: true, preferences: true } } } },
      domain: true,
    },
  },
} satisfies Prisma.ManagedSandboxRouteInclude;
type RouteRow = Prisma.ManagedSandboxRouteGetPayload<{ include: typeof ROUTE_INCLUDE }>;
type DomainRow = NonNullable<NonNullable<RouteRow['service']>['domain']>;
type ResolvedPreviewHost =
  | { kind: 'ORBIT'; route: RouteRow }
  | { kind: 'CUSTOM'; route: RouteRow; domain: DomainRow };

export interface PreviewGrantInput {
  host: string;
  /** The signed return path and nonce hash an unauthenticated navigation received. Direct clients leave it absent. */
  state?: string;
  /** Direct clients may name a path; the browser flow's signed state already carries it. */
  rt?: string;
}

export type PreviewInterstitialState = 'STOPPED' | 'STARTING' | 'FAILED' | 'UNAVAILABLE';

export type PreviewAuthorization =
  | { kind: 'RETRY'; retryAfter: number }
  /**
   * `public` lets the gateway pass the app's caching headers on; without it no shared cache may keep an answer.
   * `indexable` permits indexing; `permanent` selects the gateway's permanent-App request budgets.
   */
  | { kind: 'ALLOW'; target: string; routeId: string; cookie: string; public: boolean; indexable: boolean; permanent: boolean }
  | { kind: 'CHALLENGE'; location: string; cookie: string }
  | { kind: 'STOPPED'; state?: PreviewInterstitialState; html: string; sessionUrl: string; navigation: boolean; neutral?: boolean };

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
      where: { host: storedPreviewHost(host), revokedAt: null, OR: [{ sandbox: { accountId: userId } }, { service: { accountId: userId } }] },
      include: ROUTE_INCLUDE,
    });
    const ownerAccount = route?.sandbox?.account ?? route?.service?.account ?? null;
    if (!route || !ownerAccount || accountOff(ownerAccount)) throw notFound();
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
    via?: unknown;
  }): Promise<PreviewAuthorization> {
    const { runtime, key } = this.environment();
    const host = normalizePreviewHost(input.host);
    if (!host) throw notFound();
    const resolved = await this.resolveHost(host);
    if (!resolved) throw notFound();
    const { route } = resolved;
    if (route.revokedAt) throw notFound();
    const targetRow = route.sandbox ?? route.service;
    if (!targetRow || accountOff(targetRow.account)) throw notFound();
    const now = this.now();
    const navigation = isPreviewHtmlNavigation(input.method, input.accept);

    // Enforce X-Orbit-Preview-Via (§6.5):
    // - Custom domains MUST arrive via the path allowed by their row (or pendingVia during migration), and only when LIVE.
    // - Orbit domains MUST NEVER arrive via the entry listener.
    if (resolved.kind === 'CUSTOM') {
      if (resolved.domain.state !== 'LIVE' || !this.viaMatches(resolved.domain, input.via)) throw notFound();
      if (!this.serviceRouteEnabled(route)) throw notFound();
      if (targetRow.state === 'DELETED' || route.service?.deletedAt) throw notFound();

      // §6.3: Ask whether the app is public BEFORE whether it runs!
      // A private app (running OR stopped) gives the exact same neutral page; never start a sign-in or accept an Orbit cookie.
      const isPublic = publicPreviewActive(route, now) && await publicPreviewsEnabled(this.prisma);
      if (!isPublic) {
        return { kind: 'STOPPED', state: 'UNAVAILABLE', neutral: true, html: neutralUnavailableHtml(), sessionUrl: '', navigation };
      }
      if (['STOPPED', 'FAILED', 'CRASH_LOOP', 'STOPPING', 'AWAITING_SECRETS'].includes(targetRow.state)) {
        return { kind: 'STOPPED', state: 'UNAVAILABLE', neutral: true, html: neutralUnavailableHtml(), sessionUrl: '', navigation };
      }
      if (targetRow.state !== 'RUNNING') return { kind: 'RETRY', retryAfter: SERVICE_RETRY_AFTER_SECONDS };

      this.limits.take(route.host, typeof input.ip === 'string' ? input.ip : '', route.publicUntilTurnedOff, now.getTime());
      if (isPreviewWebSocket(input.upgrade) && input.origin !== undefined && input.origin !== `https://${host}`) {
        throw new UnauthorizedException({ code: 'PREVIEW_ORIGIN_REFUSED', message: 'This WebSocket origin cannot use preview credentials.' });
      }
      const kube = this.services!.kube;
      const podIP = route.service!.podIp;
      if (!podIP || !route.peerPublicKey || route.peerRunStartedAt?.getTime() !== route.service!.runStartedAt?.getTime()) {
        return { kind: 'RETRY', retryAfter: SERVICE_RETRY_AFTER_SECONDS };
      }
      const targetSeconds = Math.floor(now.getTime() / 1000) + PREVIEW_TARGET_SECONDS;
      const exp = !route.publicUntilTurnedOff
        ? Math.min(targetSeconds, Math.floor(route.publicUntil!.getTime() / 1000))
        : targetSeconds;
      const target = signPreviewTarget(key, {
        namespace: kube.namespace, podIP, port: route.port, peerPubKey: route.peerPublicKey,
        routeId: route.id, exp, auth: 'public',
      });
      const permanent = route.publicUntilTurnedOff;
      return { kind: 'ALLOW', target, routeId: route.id, cookie: sanitizedPreviewCookie(input.cookie), public: true, indexable: permanent, permanent };
    }

    // Orbit host (`*.orbitd.app` / `*.orbitd.cn`): never reachable via the entry listener (§6.5).
    if (normalizeVia(input.via) === 'entry') throw notFound();

    if (route.sandbox) {
      const view = previewView(route, route.sandbox, now);
      if (view.state === 'REVOKED') throw notFound();
      if (view.state === 'STOPPED' || view.state === 'STARTING' || view.state === 'FAILED') {
        return this.interstitial(route, view.state, navigation, host);
      }
      if (!previewIsLive(route, route.sandbox)) throw notReady();
    } else {
      if (!this.serviceRouteEnabled(route)) throw notFound();
      if (targetRow.state === 'DELETED' || route.service?.deletedAt) throw notFound();
      if (['STOPPED', 'FAILED', 'CRASH_LOOP', 'STOPPING'].includes(targetRow.state)) {
        return this.interstitial(route, 'STOPPED', navigation, host);
      }
      if (targetRow.state !== 'RUNNING') return { kind: 'RETRY', retryAfter: SERVICE_RETRY_AFTER_SECONDS };
    }

    const isPublic = publicPreviewActive(route, now) && await publicPreviewsEnabled(this.prisma);
    if (isPublic) {
      this.limits.take(route.host, typeof input.ip === 'string' ? input.ip : '', route.publicUntilTurnedOff, now.getTime());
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
        return { kind: 'CHALLENGE', location: `${this.publicOrigin(host)}/preview/open?${query}`, cookie: previewNonceCookie(nonce) };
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
    // §4.4: The Orbit address is noindex while a custom domain is Live, and never redirects.
    const hasLiveDomain = Boolean(route.service?.domain?.verified && route.service.domain.state === 'LIVE');
    return { kind: 'ALLOW', target, routeId: route.id, cookie: sanitizedPreviewCookie(input.cookie), public: isPublic, indexable: permanent && !hasLiveDomain, permanent };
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
      if (!row || row.host !== host || row.nonceHash !== state.nonceHash || row.route.host !== storedPreviewHost(host) || routeOwnerId !== row.userId) {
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

  async reportPage(hostInput: unknown, viaInput?: unknown): Promise<{ html: string }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const resolved = host ? await this.resolveHost(host) : null;
    if (!resolved) throw notFound();
    if (resolved.kind === 'CUSTOM') {
      if (resolved.domain.state !== 'LIVE' || !this.viaMatches(resolved.domain, viaInput)) throw notFound();
    } else if (normalizeVia(viaInput) === 'entry') {
      throw notFound();
    }
    const { route } = resolved;
    if (!(route.sandbox?.account ?? route.service?.account) || accountOff((route.sandbox?.account ?? route.service?.account)!)) throw notFound();
    return { html: previewReportHtml(host!) };
  }

  async report(hostInput: unknown, reasonInput: unknown, detailsInput: unknown, ip: string, viaInput?: unknown): Promise<{ accepted: true }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const resolved = host ? await this.resolveHost(host) : null;
    if (!resolved) throw notFound();
    if (resolved.kind === 'CUSTOM') {
      if (resolved.domain.state !== 'LIVE' || !this.viaMatches(resolved.domain, viaInput)) throw notFound();
    } else if (normalizeVia(viaInput) === 'entry') {
      throw notFound();
    }
    const { route } = resolved;
    const reason = typeof reasonInput === 'string' ? reasonInput.trim() : '';
    const account = route.sandbox?.account ?? route.service?.account ?? null;
    if (!account || accountOff(account)) throw notFound();
    if (!reason || reason.length > 200) throw new BadRequestException('reason is required and may be at most 200 characters');
    const details = typeof detailsInput === 'string' ? detailsInput.trim() : '';
    if (details.length > 4_000) throw new BadRequestException('details may be at most 4000 characters');
    this.limits.report(ip);
    await this.prisma.activity.create({
      data: {
        type: 'preview.abuse_report',
        payload: {
          // §6.1: Keep the reported host (e.g. custom domain or orbitd.cn), alongside routeId.
          routeId: route.id, host: host!, reason, ...(details ? { details } : {}), reporterIpHash: sha256(ip),
        } as Prisma.InputJsonValue,
      },
    });
    return { accepted: true };
  }

  reportReceivedPage(): { html: string } {
    return { html: previewReportReceivedHtml() };
  }

  /** Proves that `https://<host>/.orbit/domain-check` reaches THIS app's route on an allowed path (§4.2). */
  async domainCheck(hostInput: unknown, viaInput?: unknown): Promise<{ ok: true; proof: string; via: 'cloudflare' | 'entry' }> {
    const { key } = this.environment();
    const host = normalizePreviewHost(hostInput);
    if (!host) throw notFound();
    const resolved = await this.resolveHost(host);
    if (!resolved || resolved.kind !== 'CUSTOM') throw notFound();
    const { domain, route } = resolved;
    if (!['PROVISIONING_CERT', 'LIVE', 'DNS_CHANGED'].includes(domain.state)) throw notFound();
    if (route.revokedAt || !this.serviceRouteEnabled(route)) throw notFound();
    const matchedVia = this.viaMatches(domain, viaInput);
    if (!matchedVia) throw notFound();
    return { ok: true, proof: computeDomainCheckProof(key, domain.serviceId, host), via: matchedVia };
  }

  /** The gateway's stopped / starting / could-not-start page is resolved by Host, never by a caller-supplied session address. */
  async stoppedPage(hostInput: unknown, viaInput?: unknown): Promise<{ state: PreviewInterstitialState; html: string; sessionUrl: string; neutral?: boolean }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const resolved = host ? await this.resolveHost(host) : null;
    if (!resolved || resolved.route.revokedAt) throw notFound();
    const { route } = resolved;
    const targetRow = route.sandbox ?? route.service;
    if (!targetRow || accountOff(targetRow.account)) throw notFound();

    if (resolved.kind === 'CUSTOM') {
      if (resolved.domain.state !== 'LIVE' || !this.viaMatches(resolved.domain, viaInput)) throw notFound();
      if (!this.serviceRouteEnabled(route)) throw notFound();
      // §6.3 & §4.6: Ask whether the app is public BEFORE whether it runs; return neutral page for private (running or stopped) or stopped/failed public.
      const isPublic = publicPreviewActive(route, this.now()) && await publicPreviewsEnabled(this.prisma);
      if (!isPublic || ['STOPPED', 'FAILED', 'CRASH_LOOP', 'STOPPING', 'AWAITING_SECRETS'].includes(route.service!.state)) {
        return { state: 'UNAVAILABLE', neutral: true, html: neutralUnavailableHtml(), sessionUrl: '' };
      }
      throw notFound();
    }

    if (normalizeVia(viaInput) === 'entry') throw notFound();
    if (route.sandbox) {
      const view = previewView(route, route.sandbox, this.now());
      if (view.state !== 'STOPPED' && view.state !== 'STARTING' && view.state !== 'FAILED') throw notFound();
      return this.interstitial(route, view.state, true, host!);
    }
    const stopped = this.serviceRouteEnabled(route) && ['STOPPED', 'FAILED', 'CRASH_LOOP', 'STOPPING'].includes(route.service!.state);
    if (!stopped) throw notFound();
    return this.interstitial(route, 'STOPPED', true, host!);
  }

  private serviceRouteEnabled(route: RouteRow): boolean {
    const service = route.service;
    return !!(this.services?.enabled && service && !service.deletedAt && !accountOff(service.account)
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

  private async resolveHost(host: string): Promise<ResolvedPreviewHost | null> {
    const route = await this.prisma.managedSandboxRoute.findUnique({ where: { host: storedPreviewHost(host) }, include: ROUTE_INCLUDE });
    if (route) {
      if (route.sandbox && !this.previewEnabled()) return null;
      if (route.service && !this.serviceRouteEnabled(route)) return null;
      return { kind: 'ORBIT', route };
    }
    // Resolve a custom domain beside storedPreviewHost (§6.4): never touch storedPreviewHost.
    const domain = await this.prisma.managedServiceDomain.findFirst({
      where: { host, verified: true },
      include: { service: { include: { routes: { include: ROUTE_INCLUDE } } } },
    });
    const customRoute = domain?.service?.routes[0] ?? null;
    if (!domain || !customRoute || customRoute.revokedAt || !this.serviceRouteEnabled(customRoute)) return null;
    return { kind: 'CUSTOM', route: customRoute, domain };
  }

  private viaMatches(domain: DomainRow, rawVia: unknown): 'cloudflare' | 'entry' | null {
    const via = normalizeVia(rawVia);
    if (!via) return null;
    const allowed = [domainViaToString(domain.via), domainViaToString(domain.pendingVia)];
    return allowed.includes(via) ? via : null;
  }

  private interstitial(
    route: RouteRow,
    state: PreviewInterstitialState,
    navigation: boolean,
    host: string,
  ): { kind: 'STOPPED'; state: PreviewInterstitialState; html: string; sessionUrl: string; navigation: boolean } {
    const sessionId = route.sandbox?.runsForSessionId ?? route.sandbox?.createdBySessionId ?? null;
    const sessionUrl = sessionId ? `${this.publicOrigin(host)}/sessions/${uuidToBase62(sessionId)}` : `${this.publicOrigin(host)}/`;
    const html = state === 'STARTING'
      ? startingPreviewHtml()
      : state === 'FAILED'
        ? failedPreviewHtml(sessionUrl)
        : stoppedPreviewHtml(sessionUrl, !!route.sandbox?.runsForSessionId, !!route.sandbox && sessionStopsSandbox({ ...route.sandbox, routes: [route] }));
    return { kind: 'STOPPED', state, html, sessionUrl, navigation };
  }

  private publicOrigin(host: string): string {
    if (storedPreviewHost(host) !== host) return 'https://orbitd.work';
    return (this.config.get<string>('PUBLIC_ORIGIN')?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
  }
}

function normalizeVia(raw: unknown): 'cloudflare' | 'entry' | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (v === 'cloudflare' || v === 'entry') return v;
  return null;
}

function previewAuthUrl(host: string, code: string, state: string): string {
  return `https://${host}/.orbit/auth?${new URLSearchParams({ code, state })}`;
}

function notReady(): ServiceUnavailableException {
  return new ServiceUnavailableException({ code: 'PREVIEW_NOT_READY', message: 'This preview is not ready yet. Try again shortly.' });
}
