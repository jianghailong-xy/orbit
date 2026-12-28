import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DINGTALK_SETUP_OWNER_CHANNEL_ONLY } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { visitorAddress } from '../shared/public-surface.guard';
import { actingSession } from '../wiki/wiki.controller';
import { DingTalkSetupSessionsService } from './dingtalk-setup-sessions.service';
import { ApproveDingTalkSetupDto, PollDingTalkSetupDto, StartDingTalkSetupDto } from './dto';

/**
 * Agent-first DingTalk setup (docs/design/dingtalk-bot.md §10). An agent stages and polls without signing in; looking a
 * code up, approving and declining it are the signed-in owner's alone (OWNER_INTERACTIVE, and no acting session).
 */
@Controller('integrations/dingtalk/setup-sessions')
export class DingTalkSetupSessionsController {
  constructor(private readonly setup: DingTalkSetupSessionsService) {}

  /** An agent stages a Client ID, with no Orbit credential and no Client Secret. */
  @Post()
  start(@Body() dto: StartDingTalkSetupDto, @Req() req: Request) {
    return this.setup.start(dto, visitorAddress(req) || null);
  }

  /** Whether it was approved, and then how the connection and the owner's code are going. */
  @Post('poll')
  @HttpCode(200)
  poll(@Body() dto: PollDingTalkSetupDto) {
    return this.setup.poll(dto.pollToken);
  }

  /** What a code stands for, for the owner to check. */
  @UseGuards(JwtAuthGuard)
  @PatForbidden('OWNER_INTERACTIVE')
  @Get(':userCode')
  lookup(@CurrentUser() user: AuthUser, @Param('userCode') userCode: string, @Req() req: Request) {
    refuseActingSession(req);
    return this.setup.lookup(user.userId, userCode, visitorAddress(req) || null);
  }

  /** Connect the staged app with the Client Secret the owner enters. */
  @UseGuards(JwtAuthGuard)
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':userCode/approve')
  @HttpCode(200)
  approve(@CurrentUser() user: AuthUser, @Param('userCode') userCode: string, @Body() dto: ApproveDingTalkSetupDto, @Req() req: Request) {
    refuseActingSession(req);
    return this.setup.approve(user.userId, userCode, dto);
  }

  /** Decline the staged app. */
  @UseGuards(JwtAuthGuard)
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':userCode/deny')
  @HttpCode(200)
  deny(@CurrentUser() user: AuthUser, @Param('userCode') userCode: string, @Req() req: Request) {
    refuseActingSession(req);
    return this.setup.deny(user.userId, userCode);
  }
}

export function refuseActingSession(req: Request): void {
  if (actingSession(req.headers as Record<string, string | string[] | undefined>) !== null) {
    throw new ForbiddenException({
      code: DINGTALK_SETUP_OWNER_CHANNEL_ONLY,
      message: 'Only the signed-in account owner can start, review or approve a DingTalk setup.',
    });
  }
}
