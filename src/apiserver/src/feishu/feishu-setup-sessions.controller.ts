import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { FEISHU_SETUP_OWNER_CHANNEL_ONLY } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { visitorAddress } from '../shared/public-surface.guard';
import { actingSession } from '../wiki/wiki.controller';
import { ApproveFeishuSetupDto, PollFeishuSetupDto, StartFeishuSetupDto } from './dto';
import { FeishuSetupSessionsService } from './feishu-setup-sessions.service';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';

/**
 * Secret-free Agent-First Feishu setup handoff (docs/design/feishu-agent-setup.md §4.1).
 *
 * Separate from `FeishuController` because `POST /` and `POST /poll` are unauthenticated device-flow doors
 * (matching `PatDeviceLoginController`), while `:userCode`, `:userCode/approve`, and `:userCode/deny` are
 * owner-interactive (`JwtAuthGuard`, `@PatForbidden('OWNER_INTERACTIVE')`, and acting-session refusal).
 */
@TeamRole('ADMIN')
@Controller('integrations/feishu/setup-sessions')
export class FeishuSetupSessionsController {
  constructor(private readonly setup: FeishuSetupSessionsService) {}

  /** An agent stages `{ platform, appId }` with no Orbit credential and no App Secret. */
  @Post()
  @ReadsNeither()
  start(@Body() dto: StartFeishuSetupDto, @Req() req: Request) {
    return this.setup.start(dto, visitorAddress(req) || null);
  }

  /** The staging agent polls its scoped read-only `pollToken` for approval, connection and owner-binding status. */
  @Post('poll')
  @HttpCode(200)
  @ReadsNeither()
  poll(@Body() dto: PollFeishuSetupDto) {
    return this.setup.poll(dto.pollToken);
  }

  /** Signed-in owner previews a staged setup code before approving. */
  @UseGuards(JwtAuthGuard)
  @PatForbidden('OWNER_INTERACTIVE')
  @Get(':userCode')
  @Reads('actorId', 'ownerId')
  lookup(@CurrentUser() user: AuthUser, @Param('userCode') userCode: string, @Req() req: Request) {
    refuseSetupActingSession(req);
    return this.setup.lookup(user.ownerId, userCode, visitorAddress(req) || null, user.actorId);
  }

  /** Signed-in owner supplies App Secret and approves connecting the staged Feishu app. */
  @UseGuards(JwtAuthGuard)
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':userCode/approve')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('userCode') userCode: string,
    @Body() dto: ApproveFeishuSetupDto,
    @Req() req: Request,
  ) {
    refuseSetupActingSession(req);
    return this.setup.approve(user.ownerId, userCode, dto, user.actorId);
  }

  /** Signed-in owner declines a staged Feishu setup request. */
  @UseGuards(JwtAuthGuard)
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':userCode/deny')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  deny(@CurrentUser() user: AuthUser, @Param('userCode') userCode: string, @Req() req: Request) {
    refuseSetupActingSession(req);
    return this.setup.deny(user.ownerId, userCode, user.actorId);
  }
}

export function refuseSetupActingSession(req: Request): void {
  if (actingSession(req.headers as Record<string, string | string[] | undefined>) !== null) {
    throw new ForbiddenException({
      code: FEISHU_SETUP_OWNER_CHANNEL_ONLY,
      message: 'Only the signed-in account owner can review or approve a Feishu setup request.',
    });
  }
}
