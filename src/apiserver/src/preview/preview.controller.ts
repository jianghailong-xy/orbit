import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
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
  { path: '.orbit/report', method: RequestMethod.GET },
  { path: '.orbit/report', method: RequestMethod.POST },
];

@Controller()
export class PreviewController {
  constructor(private readonly previews: PreviewService) {}

  @Get('preview/authorize')
  async authorize(@Req() req: Request, @Res() res: Response, @Query('rt') rt?: string): Promise<void> {
    const answer = await this.previews.authorize({
      host: req.headers.host, method: req.method, accept: req.headers.accept, cookie: req.headers.cookie,
      upgrade: req.headers.upgrade, origin: req.headers.origin, rt, ip: visitorAddress(req),
    });
    previewResponseHeaders(res);
    if (answer.kind === 'ALLOW') {
      res.setHeader('X-Orbit-Preview-Target', answer.target);
      res.setHeader('Cookie', answer.cookie);
      res.status(200).end();
      return;
    }
    if (answer.kind === 'CHALLENGE') {
      res.setHeader('Set-Cookie', answer.cookie);
      res.redirect(302, answer.location);
      return;
    }
    if (answer.kind === 'PUBLIC_WARNING') {
      res.status(200).type('html').send(answer.html);
      return;
    }
    if (answer.navigation) {
      res.status(503).type('html').send(answer.html);
      return;
    }
    res.status(503).json({ code: 'PREVIEW_STOPPED', message: 'This preview is stopped', sessionUrl: answer.sessionUrl });
  }

  /** A short-lived code is an owner-interactive grant, never something a token, a terminal or an impersonation can mint. */
  @Post('previews/grant')
  @UseGuards(JwtAuthGuard)
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  grant(@CurrentUser() user: AuthUser, @Req() req: Request, @Body() dto: PreviewGrantDto): Promise<{ authorizationUrl: string }> {
    if (user.credential?.kind !== 'LOGIN') {
      throw new ForbiddenException({ code: 'PREVIEW_OWNER_LOGIN_REQUIRED', message: 'Open the preview from the account owner\'s signed-in Orbit session.' });
    }
    if (actingSession(req.headers) !== null) {
      throw new ForbiddenException({ code: 'PREVIEW_OWNER_CHANNEL_ONLY', message: 'Only the account owner, signed in without an acting session, can open this preview.' });
    }
    return this.previews.grant(user.userId, dto);
  }

  @Get('.orbit/auth')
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
  async publicAck(@Req() req: Request, @Res() res: Response, @Query('rt') rt?: string): Promise<void> {
    const answer = await this.previews.publicAck(req.headers.host, rt);
    previewResponseHeaders(res);
    res.setHeader('Set-Cookie', answer.cookie);
    res.redirect(302, answer.location);
  }

  @Get('.orbit/report')
  async reportPage(@Req() req: Request, @Res() res: Response): Promise<void> {
    const answer = await this.previews.reportPage(req.headers.host);
    previewResponseHeaders(res);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.status(200).type('html').send(answer.html);
  }

  @Post('.orbit/report')
  @HttpCode(HttpStatus.ACCEPTED)
  async report(@Req() req: Request, @Res() res: Response, @Body() dto: PreviewReportDto): Promise<void> {
    const answer = await this.previews.report(req.headers.host, dto.reason, dto.details, visitorAddress(req));
    previewResponseHeaders(res);
    if (typeof req.headers.accept === 'string' && req.headers.accept.includes('text/html')) {
      res.status(202).type('html').send(this.previews.reportReceivedPage().html);
      return;
    }
    res.status(202).json(answer);
  }

  @Get('.orbit/stopped')
  async stopped(@Req() req: Request, @Res() res: Response): Promise<void> {
    const answer = await this.previews.stoppedPage(req.headers.host);
    previewResponseHeaders(res);
    res.status(503).type('html').send(answer.html);
  }
}

function previewResponseHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
}
