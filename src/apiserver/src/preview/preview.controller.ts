import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  RequestMethod,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { Request, Response } from 'express';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { CurrentUser, type AuthUser } from '../common/current-user.decorator';
import { visitorAddress } from '../shared/public-surface.guard';
import { actingSession } from '../wiki/wiki.controller';
import { PreviewService, type PreviewGrantInput } from './preview.service';

export class PreviewGrantDto implements PreviewGrantInput {
  @IsString() @MaxLength(253) host!: string;
  @IsOptional() @IsString() @MaxLength(4096) state?: string;
  @IsOptional() @IsString() @MaxLength(4096) rt?: string;
}

export class PreviewReportDto {
  @IsString() @MinLength(1) @MaxLength(200) reason!: string;
  @IsOptional() @IsString() @MaxLength(4_000) details?: string;
}

/** These preview-host handlers sit outside the control plane's /api prefix. */
export const PREVIEW_PREFIX_EXCLUSIONS = [
  { path: '.orbit/auth', method: RequestMethod.GET },
  { path: '.orbit/stopped', method: RequestMethod.GET },
  { path: '.orbit/public-ack', method: RequestMethod.GET },
  { path: '.orbit/public-warning', method: RequestMethod.GET },
  { path: '.orbit/report', method: RequestMethod.GET },
  { path: '.orbit/report', method: RequestMethod.POST },
];

const AUTH_REQUEST_ACTIONS: Record<number, { status: number; action: string }> = {
  [HttpStatus.UNAUTHORIZED]: { status: HttpStatus.UNAUTHORIZED, action: 'unauthorized' },
  [HttpStatus.NOT_FOUND]: { status: HttpStatus.FORBIDDEN, action: 'not-found' },
  [HttpStatus.TOO_MANY_REQUESTS]: { status: HttpStatus.FORBIDDEN, action: 'rate-limited' },
  [HttpStatus.SERVICE_UNAVAILABLE]: { status: HttpStatus.FORBIDDEN, action: 'not-ready' },
};

@Controller()
export class PreviewController {
  constructor(private readonly previews: PreviewService) {}

  @Get('preview/authorize')
  @ReadsNeither()
  async authorize(@Req() req: Request, @Res() res: Response, @Query('rt') rt?: string, @Query('authRequest') authRequest?: string): Promise<void> {
    previewResponseHeaders(res);
    let answer;
    try {
      answer = await this.previews.authorize({
        host: req.headers.host,
        method: headerValue(req.headers['x-orbit-original-method']) ?? req.method,
        accept: req.headers.accept,
        cookie: req.headers.cookie,
        upgrade: req.headers.upgrade,
        origin: req.headers.origin,
        rt: rt ?? headerValue(req.headers['x-orbit-original-uri']),
        ip: visitorAddress(req),
      });
    } catch (err) {
      const mapped = err instanceof HttpException ? AUTH_REQUEST_ACTIONS[err.getStatus()] : undefined;
      if (!mapped) throw err;
      res.setHeader('X-Orbit-Preview-Action', mapped.action);
      res.status(mapped.status).end();
      return;
    }
    if (answer.kind === 'RETRY') {
      res.setHeader('Retry-After', String(answer.retryAfter));
      res.setHeader('X-Orbit-Preview-Action', 'not-ready');
      // Nginx auth_request accepts 403 and sends the client-facing 503 itself.
      res.status(authRequest === '1' ? 403 : 503).end();
      return;
    }
    if (answer.kind === 'ALLOW') {
      res.setHeader('X-Orbit-Preview-Target', answer.target);
      res.setHeader('Cookie', answer.cookie);
      if (answer.indexable) res.setHeader('X-Orbit-Preview-Indexable', '1');
      if (answer.permanent) res.setHeader('X-Orbit-Preview-Permanent', '1');
      res.status(200).end();
      return;
    }
    if (answer.kind === 'CHALLENGE') {
      // nginx auth_request treats any non-2xx/401/403 status as 500; hand the redirect target back on 401.
      res.setHeader('Set-Cookie', answer.cookie);
      res.setHeader('X-Orbit-Preview-Action', 'challenge');
      res.setHeader('X-Orbit-Preview-Location', answer.location);
      res.status(401).end();
      return;
    }
    if (answer.kind === 'PUBLIC_WARNING') {
      res.setHeader('X-Orbit-Preview-Action', 'public-warning');
      res.status(403).end();
      return;
    }
    res.setHeader('X-Orbit-Preview-Action', answer.navigation ? 'stopped' : 'stopped-json');
    res.status(403).end();
  }

  /** A short-lived code is an owner-interactive grant, never something a token, a terminal or an impersonation can mint. */
  @Post('previews/grant')
  @TeamRole('ADMIN')
  @UseGuards(JwtAuthGuard)
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  grant(@CurrentUser() user: AuthUser, @Req() req: Request, @Body() dto: PreviewGrantDto): Promise<{ authorizationUrl: string }> {
    if (user.credential?.kind !== 'LOGIN') {
      throw new ForbiddenException({ code: 'PREVIEW_OWNER_LOGIN_REQUIRED', message: 'Open the preview from the account owner\'s signed-in Orbit session.' });
    }
    if (actingSession(req.headers) !== null) {
      throw new ForbiddenException({ code: 'PREVIEW_OWNER_CHANNEL_ONLY', message: 'Only the account owner, signed in without an acting session, can open this preview.' });
    }
    return this.previews.grant(user.ownerId, dto);
  }

  @Get('.orbit/auth')
  @ReadsNeither()
  async auth(
    @Req() req: Request,
    @Res() res: Response,
    @Query('code') code?: string,
    @Query('state') state?: string,
  ): Promise<void> {
    const answer = await this.previews.redeem(req.headers.host, code, state, req.headers.cookie);
    previewResponseHeaders(res);
    if (answer.kind === 'BIND') {
      res.setHeader('Set-Cookie', answer.cookie);
      res.redirect(302, answer.location);
      return;
    }
    res.setHeader('Set-Cookie', [answer.clearNonce, answer.cookie]);
    res.redirect(302, answer.location);
  }

  @Get('.orbit/public-ack')
  @ReadsNeither()
  async publicAck(@Req() req: Request, @Res() res: Response, @Query('rt') rt?: string): Promise<void> {
    const answer = await this.previews.publicAck(req.headers.host, rt);
    previewResponseHeaders(res);
    res.setHeader('Set-Cookie', answer.cookie);
    res.redirect(302, answer.location);
  }

  @Get('.orbit/report')
  @ReadsNeither()
  async reportPage(@Req() req: Request, @Res() res: Response): Promise<void> {
    const answer = await this.previews.reportPage(req.headers.host);
    previewResponseHeaders(res);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.status(200).type('html').send(answer.html);
  }

  @Post('.orbit/report')
  @HttpCode(HttpStatus.ACCEPTED)
  @ReadsNeither()
  async report(@Req() req: Request, @Res() res: Response, @Body() dto: PreviewReportDto): Promise<void> {
    const answer = await this.previews.report(req.headers.host, dto.reason, dto.details, visitorAddress(req));
    previewResponseHeaders(res);
    if (typeof req.headers.accept === 'string' && req.headers.accept.includes('text/html')) {
      res.status(202).type('html').send(this.previews.reportReceivedPage().html);
      return;
    }
    res.status(202).json(answer);
  }

  @Get('.orbit/public-warning')
  @ReadsNeither()
  async publicWarning(@Req() req: Request, @Res() res: Response, @Query('rt') rt?: string): Promise<void> {
    const answer = await this.previews.publicWarningPage(req.headers.host, rt ?? headerValue(req.headers['x-orbit-original-uri']));
    previewResponseHeaders(res);
    res.status(200).type('html').send(answer.html);
  }

  @Get('.orbit/stopped')
  @ReadsNeither()
  async stopped(@Req() req: Request, @Res() res: Response, @Query('format') format?: string): Promise<void> {
    const answer = await this.previews.stoppedPage(req.headers.host);
    previewResponseHeaders(res);
    if (format === 'json') {
      res.status(503).json({ code: 'PREVIEW_STOPPED', message: 'This preview is stopped', sessionUrl: answer.sessionUrl });
      return;
    }
    res.status(503).type('html').send(answer.html);
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined;
}

function previewResponseHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
}
