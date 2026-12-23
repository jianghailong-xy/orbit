import {
  BadRequestException, Body, Controller, Delete, Get, Optional, Post,
  Query, Req, Res, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { generateToken, sha256 } from '../common/crypto.util';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { SharedRateLimiter, visitorAddress } from '../shared/public-surface.guard';
import { GoogleExchangeDto, GoogleLinkDto } from './dto';
import { s256 } from './google-oauth.client';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PatForbidden } from './pat-scope.decorator';
import { requireWechat, WECHAT_ORIGIN as work } from './sign-in-host';

const io = 'https://orbitd.io';
const cookie = '__Host-orbit_wechat';
const token = /^[\w-]{43}$/;
const invalid = () => new BadRequestException('WeChat authorization expired. Please try again.');

export type WechatIdentity = { subject: string; unionId: string | null };

// Only the winner of ticket redemption can invoke account resolution. Never return claims to the browser.
export abstract class WechatAccounts {
  abstract complete(identity: WechatIdentity, linkUserId: string | null): Promise<unknown>;
  abstract unlink(userId: string): Promise<unknown>;
}

function bind(res: Response, binding: string) {
  res.cookie(cookie, binding, { secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: 720_000 });
}

function bindingOf(req: Request) {
  const values = req.headers.cookie?.split(/;\s*/).filter(part => part.startsWith(cookie + '='));
  const value = values?.length === 1 && values[0].slice(cookie.length + 1);
  return value && token.test(value) ? sha256(value) : null;
}

function qrUrl(appId: string, state: string) {
  const query = new URLSearchParams({
    appid: appId, redirect_uri: work + '/api/auth/wechat/callback',
    response_type: 'code', scope: 'snsapi_login', state,
  });
  return 'https://open.weixin.qq.com/connect/qrconnect?' + query + '#wechat_redirect';
}

async function identify(code: string, appId: string, secret: string): Promise<WechatIdentity | null> {
  const params = new URLSearchParams({ appid: appId, secret, code, grant_type: 'authorization_code' });
  const response = await fetch('https://api.weixin.qq.com/sns/oauth2/access_token?' + params, {
    signal: AbortSignal.timeout(10_000), redirect: 'error',
  });
  if (!response.ok) return null;
  const data = await response.json() as Record<string, unknown>;
  if (data.errcode || typeof data.access_token !== 'string' || !data.access_token.trim() ||
      typeof data.openid !== 'string' || !data.openid.trim()) return null;
  return {
    subject: appId + ':' + data.openid,
    unionId: typeof data.unionid === 'string' && data.unionid.trim() ? data.unionid : null,
  };
}

@PatForbidden('AUTH')
@Controller('auth/wechat')
export class WechatController {
  private readonly limiter = new SharedRateLimiter({ max: 60, windowMs: 60_000 }, 'Too many WeChat requests. Try again later.');

  constructor(private readonly prisma: PrismaService, @Optional() private readonly accounts?: WechatAccounts) {}

  @Post('start')
  start(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() dto: GoogleLinkDto) {
    return this.open(req, res, dto.codeChallenge, null);
  }

  @UseGuards(JwtAuthGuard)
  @Post('link')
  link(@CurrentUser() user: AuthUser, @Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() dto: GoogleLinkDto) {
    return this.open(req, res, dto.codeChallenge, user.userId);
  }

  private async open(req: Request, res: Response, clientChallenge: string, linkUserId: string | null) {
    const { origin, appId } = requireWechat(req, !!linkUserId);
    this.limiter.take(visitorAddress(req));
    if (!token.test(clientChallenge)) throw invalid();
    if (!this.accounts) throw new ServiceUnavailableException();
    await this.prisma.oAuthLoginFlow.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    if (await this.prisma.oAuthLoginFlow.count({ where: { status: 'PENDING' } }) >= 10_000) throw new ServiceUnavailableException();
    const state = generateToken();
    res.setHeader('Cache-Control', 'no-store');
    const binding = generateToken();
    const bindingHash = sha256(binding);
    // WeChat has no provider PKCE. Its verifier slot holds the callback cookie digest,
    // distinct from the origin cookie digest for a link that started on .io.
    await this.prisma.oAuthLoginFlow.create({ data: {
      provider: 'wechat', intent: linkUserId ? 'LINK' : 'LOGIN', client: 'WEB', linkUserId,
      clientState: origin, clientChallenge, bindingHash, nonce: appId,
      stateHash: (origin === io ? 'handoff:' : '') + sha256(state),
      providerCodeVerifier: origin === io ? '' : bindingHash, expiresAt: new Date(Date.now() + 600_000),
    } });
    bind(res, binding);
    return { authorizationUrl: origin === io ? work + '/api/auth/wechat/authorize?handoff=' + state : qrUrl(appId, state) };
  }

  // .io cannot set a host-only cookie on .work. Trade the one-time handoff for a
  // fresh state here, before navigating to WeChat. Neither value works in the other's place.
  @Get('authorize')
  async authorize(@Req() req: Request, @Res() res: Response, @Query('handoff') handoff?: string) {
    const { appId } = requireWechat(req);
    this.limiter.take(visitorAddress(req));
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (typeof handoff !== 'string' || !token.test(handoff)) throw invalid();
    const state = generateToken();
    const binding = generateToken();
    const { count } = await this.prisma.oAuthLoginFlow.updateMany({
      where: {
        provider: 'wechat', nonce: appId, status: 'PENDING', intent: 'LINK', clientState: io,
        stateHash: 'handoff:' + sha256(handoff), expiresAt: { gt: new Date() },
      },
      data: { stateHash: sha256(state), providerCodeVerifier: sha256(binding) },
    });
    if (!count) throw invalid();
    bind(res, binding);
    return res.redirect(qrUrl(appId, state));
  }

  @Get('callback')
  async callback(@Req() req: Request, @Res() res: Response, @Query('state') state?: string, @Query('code') code?: string) {
    const { appId, secret } = requireWechat(req);
    this.limiter.take(visitorAddress(req));
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const expired = '/login?wechat_error=expired';
    const binding = bindingOf(req);
    if (!binding || typeof state !== 'string' || !token.test(state)) return res.redirect(expired);
    // Retire the state before contacting WeChat, including for cancellation. Concurrent
    // callbacks must never send the same code twice or cancel a successful exchange.
    const [flow] = await this.prisma.oAuthLoginFlow.updateManyAndReturn({
      where: {
        provider: 'wechat', nonce: appId, status: 'PENDING', stateHash: sha256(state),
        providerCodeVerifier: binding,
      },
      data: { stateHash: 'spent:' + sha256(state) },
    });
    if (!flow) return res.redirect(expired);
    const target = flow.intent === 'LINK' ? (flow.clientState === io ? io : work) + '/settings/profile' : '/login';
    if (flow.expiresAt <= new Date()) {
      await this.prisma.oAuthLoginFlow.deleteMany({ where: { id: flow.id } });
      return res.redirect(target + '?wechat_error=expired');
    }
    const cancelled = req.query.error !== undefined || typeof code !== 'string' || !code.trim() || code === 'authdeny';
    const identity = cancelled ? null : await identify(code, appId, secret).catch(() => null);
    if (!identity) {
      await this.prisma.oAuthLoginFlow.deleteMany({ where: { id: flow.id } });
      return res.redirect(target + (cancelled ? '?wechat_error=cancelled' : '?wechat_error=failed'));
    }
    const ticket = generateToken();
    const expiresAt = new Date(Date.now() + 120_000);
    const { count } = await this.prisma.oAuthLoginFlow.updateMany({
      where: { id: flow.id, status: 'PENDING', expiresAt: { gt: new Date() } },
      data: { status: 'AUTHENTICATED', claims: identity, ticketHash: sha256(ticket), expiresAt, ticketExpiresAt: expiresAt },
    });
    return res.redirect(target + (count ? '?wechat_ticket=' + ticket : '?wechat_error=expired'));
  }

  @Post('exchange')
  exchange(@Req() req: Request, @Body() dto: GoogleExchangeDto) {
    return this.finish(req, dto, null);
  }

  @UseGuards(JwtAuthGuard)
  @Post('link/confirm')
  confirm(@CurrentUser() user: AuthUser, @Req() req: Request, @Body() dto: GoogleExchangeDto) {
    return this.finish(req, dto, user.userId);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('link')
  unlink(@CurrentUser() user: AuthUser, @Req() req: Request) {
    requireWechat(req, true);
    if (!this.accounts) throw new ServiceUnavailableException();
    return this.accounts.unlink(user.userId);
  }

  private async finish(req: Request, dto: GoogleExchangeDto, userId: string | null) {
    const { origin, appId } = requireWechat(req, !!userId);
    this.limiter.take(visitorAddress(req));
    const binding = bindingOf(req);
    if (!binding || !token.test(dto.ticket) || !token.test(dto.codeVerifier)) throw invalid();
    if (!this.accounts) throw new ServiceUnavailableException();
    const [row] = await this.prisma.$queryRaw<{ claims: WechatIdentity }[]>`
      DELETE FROM "oauth_login_flow"
      WHERE "provider" = 'wechat' AND "status" = 'AUTHENTICATED' AND "ticket_hash" = ${sha256(dto.ticket)}
        AND "ticket_expires_at" > now() AND "expires_at" > now() AND "client_challenge" = ${s256(dto.codeVerifier)}
        AND "binding_hash" = ${binding} AND "client_state" = ${origin} AND "nonce" = ${appId}
        AND "intent" = ${userId ? 'LINK' : 'LOGIN'} AND "link_user_id" IS NOT DISTINCT FROM ${userId}::uuid
      RETURNING "claims"`;
    if (!row) throw invalid();
    return this.accounts.complete(row.claims, userId);
  }
}
