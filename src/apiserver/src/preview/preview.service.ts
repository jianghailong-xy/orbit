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
import { accountPreviewsEnabled, previewIsLive, previewView } from '../managed-runners/sandbox-preview';
import { SANDBOX_RUNTIME, type SandboxRuntime } from '../managed-runners/sandbox-worker';
import { PrismaService } from '../prisma/prisma.service';
import {
  PREVIEW_CODE_MS,
  PREVIEW_COOKIE,
  PREVIEW_COOKIE_SECONDS,
  PREVIEW_NONCE_SECONDS,
  PREVIEW_NONCE_COOKIE,
  PREVIEW_TARGET_SECONDS,
  isPreviewHtmlNavigation,
  isPreviewWebSocket,
  normalizePreviewHost,
  previewCookieMatches,
  previewCookieValues,
  previewNonceCookie,
  previewReturnPath,
  previewSessionCookie,
  readPreviewState,
  sanitizedPreviewCookie,
  signPreviewCookie,
  signPreviewState,
  signPreviewTarget,
  stoppedPreviewHtml,
  type PreviewState,
} from './preview-auth';

const ROUTE_INCLUDE = {
  sandbox: { include: { account: { select: { preferences: true } } } },
} satisfies Prisma.ManagedSandboxRouteInclude;
type RouteRow = Prisma.ManagedSandboxRouteGetPayload<{ include: typeof ROUTE_INCLUDE }>;

export interface PreviewGrantInput {
  host: string;
  /** The signed return path and nonce hash an unauthenticated navigation received. Direct clients leave it absent. */
  state?: string;
  /** Direct clients may name a path; the browser flow's signed state already carries it. */
  rt?: string;
}

export type PreviewAuthorization =
  | { kind: 'ALLOW'; target: string; cookie: string }
  | { kind: 'CHALLENGE'; location: string; cookie: string }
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
  ) {}

  /** The owner's LOGIN has already been authenticated at the controller. A foreign route is the same 404 as none. */
  async grant(userId: string, input: PreviewGrantInput): Promise<{ authorizationUrl: string }> {
    const { key } = this.environment();
    const host = normalizePreviewHost(input.host);
    if (!host) throw notFound();
    const route = await this.prisma.managedSandboxRoute.findFirst({
      where: { host, revokedAt: null, sandbox: { accountId: userId } },
      include: ROUTE_INCLUDE,
    });
    if (!route || !accountPreviewsEnabled(route.sandbox.account)) throw notFound();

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

  /** The gateway's auth_request: only a valid cookie of this route's owner reaches the live run Pod. */
  async authorize(input: {
    host: unknown;
    method: unknown;
    accept: unknown;
    cookie: unknown;
    upgrade?: unknown;
    origin?: unknown;
    rt?: unknown;
  }): Promise<PreviewAuthorization> {
    const { runtime, key } = this.environment();
    const host = normalizePreviewHost(input.host);
    if (!host) throw notFound();
    const route = await this.route(host);
    if (!route) throw notFound();
    const navigation = isPreviewHtmlNavigation(input.method, input.accept);
    const view = previewView(route, route.sandbox);
    if (view.state === 'REVOKED') throw notFound();
    if (view.state === 'STOPPED') return this.stopped(route, navigation);
    if (!previewIsLive(route, route.sandbox)) throw notReady();

    const cookies = previewCookieValues(input.cookie, PREVIEW_COOKIE);
    const authenticated = cookies.length === 1 && previewCookieMatches(key, cookies[0], {
      routeId: route.id, userId: route.sandbox.accountId, host,
    }, this.now());
    if (!authenticated) {
      if (!navigation || isPreviewWebSocket(input.upgrade)) throw authRequired();
      const nonce = generateToken(32);
      const state = signPreviewState(key, {
        v: 1, host, rt: previewReturnPath(input.rt), nonceHash: sha256(nonce),
        exp: Math.floor(this.now().getTime() / 1000) + PREVIEW_NONCE_SECONDS,
      });
      const query = new URLSearchParams({ host, state });
      return { kind: 'CHALLENGE', location: `${this.publicOrigin()}/preview/open?${query}`, cookie: previewNonceCookie(nonce) };
    }
    if (isPreviewWebSocket(input.upgrade) && input.origin !== undefined && input.origin !== `https://${host}`) {
      throw new UnauthorizedException({ code: 'PREVIEW_ORIGIN_REFUSED', message: 'This WebSocket origin cannot use the preview owner cookie.' });
    }

    if (!route.sandbox.podName) throw notReady();
    const pod = await runtime.lifecycle.kube.pods.get(route.sandbox.podName);
    const podIP = pod?.status?.podIP;
    if (!podIP || !route.peerPublicKey) throw notReady();
    const target = signPreviewTarget(key, {
      namespace: runtime.lifecycle.kube.namespace, podIP, port: route.port, peerPubKey: route.peerPublicKey,
      routeId: route.id, exp: Math.floor(this.now().getTime() / 1000) + PREVIEW_TARGET_SECONDS, auth: 'owner',
    });
    return { kind: 'ALLOW', target, cookie: sanitizedPreviewCookie(input.cookie) };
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
        include: { route: { select: { host: true, sandbox: { select: { accountId: true } } } } },
      });
      if (!row || row.host !== host || row.nonceHash !== state.nonceHash || row.route.host !== host || row.route.sandbox.accountId !== row.userId) {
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

  /** The gateway's stopped error page is resolved by Host, never by a caller-supplied session address. */
  async stoppedPage(hostInput: unknown): Promise<{ html: string; sessionUrl: string }> {
    this.environment();
    const host = normalizePreviewHost(hostInput);
    const route = host ? await this.route(host) : null;
    if (!route || previewView(route, route.sandbox).state !== 'STOPPED') throw notFound();
    return this.stopped(route, true);
  }

  private environment(): { runtime: SandboxRuntime; key: Buffer } {
    const runtime = this.runtime;
    const preview = runtime?.lifecycle.sandbox.preview;
    if (!this.gate.enabled || !runtime?.enabled || !preview || !runtime.lifecycle.previews.on) throw notFound();
    return { runtime, key: Buffer.from(preview.hmacKey, 'hex') };
  }

  private route(host: string): Promise<RouteRow | null> {
    return this.prisma.managedSandboxRoute.findUnique({ where: { host }, include: ROUTE_INCLUDE });
  }

  private stopped(route: RouteRow, navigation: boolean): { kind: 'STOPPED'; html: string; sessionUrl: string; navigation: boolean } {
    const sessionId = route.sandbox.runsForSessionId ?? route.sandbox.createdBySessionId;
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

