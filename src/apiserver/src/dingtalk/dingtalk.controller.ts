import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { DingTalkAgentSetupService } from './dingtalk-agent-setup.service';
import { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkChatRouteService } from './dingtalk-chat-route.service';
import { DingTalkOwnerService } from './dingtalk-owner.service';
import { refuseActingSession } from './dingtalk-setup-sessions.controller';
import { ChangeDingTalkAppDto, ChangeDingTalkChatDto, ConfirmDingTalkChatDto, ConnectDingTalkAppDto } from './dto';

/**
 * Settings → Integrations → DingTalk (docs/design/dingtalk-bot.md): the account's own DingTalk app. The account itself, so no
 * access token reaches it (ACCOUNT). The Client Secret goes in and never comes back out.
 */
@UseGuards(JwtAuthGuard)
@PatForbidden('ACCOUNT')
@Controller('integrations/dingtalk')
export class DingTalkController {
  constructor(
    private readonly apps: DingTalkAppService,
    private readonly owner: DingTalkOwnerService,
    private readonly chats: DingTalkChatRouteService,
    private readonly agentSetup: DingTalkAgentSetupService,
  ) {}

  /** The administrators' switch, and the account's app (null while it has none). */
  @Get()
  async read(@CurrentUser() user: AuthUser) {
    const [integration, ready] = await Promise.all([this.apps.integration(user.userId), this.agentSetup.isReady(user.userId)]);
    return ready ? { ...integration, agentSetupReady: true } : integration;
  }

  /** "Set up with Orbit agent" (§10): a session on the account's Cloud Browser runner. */
  @Post('agent-setup')
  @PatForbidden('OWNER_INTERACTIVE')
  startAgentSetup(@CurrentUser() user: AuthUser, @Req() req: Request) {
    refuseActingSession(req);
    return this.agentSetup.start(user.userId);
  }

  /** Connect an app, or replace the one connected: saved only once DingTalk traded the credentials for a token. */
  @Put()
  connect(@CurrentUser() user: AuthUser, @Body() dto: ConnectDingTalkAppDto) {
    return this.apps.connect(user.userId, dto);
  }

  /** The app's own switch, and the workspace the owner's direct messages start sessions in. */
  @Patch()
  change(@CurrentUser() user: AuthUser, @Body() dto: ChangeDingTalkAppDto) {
    return this.apps.change(user.userId, dto);
  }

  /** Remove the app. */
  @Delete()
  remove(@CurrentUser() user: AuthUser) {
    return this.apps.remove(user.userId);
  }

  /** A one-time code; whoever sends it to the bot in a direct message becomes its owner. It is answered here alone. */
  @Post('connect-codes')
  createConnectCode(@CurrentUser() user: AuthUser) {
    return this.owner.createCode(user.userId);
  }

  /** One test message to the owner; 409 while there is none. */
  @Post('test')
  @HttpCode(200)
  sendTest(@CurrentUser() user: AuthUser) {
    return this.apps.sendTest(user.userId);
  }

  /** The connected groups; with `ticket`, also the group that ticket would connect, while it works. */
  @Get('chats')
  chatRoutes(@CurrentUser() user: AuthUser, @Query('ticket') ticket?: string) {
    return this.chats.list(user.userId, typeof ticket === 'string' && ticket !== '' ? ticket.slice(0, 128) : undefined);
  }

  /** Connect the group a ticket names with the owner's choices: once per ticket. */
  @Post('chats/confirm')
  @PatForbidden('OWNER_INTERACTIVE')
  confirmChat(@CurrentUser() user: AuthUser, @Body() dto: ConfirmDingTalkChatDto) {
    return this.chats.confirm(user.userId, dto);
  }

  /** Switch a group off or on, or change what it was confirmed with. */
  @Patch('chats/:id')
  @PatForbidden('OWNER_INTERACTIVE')
  changeChat(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: ChangeDingTalkChatDto) {
    return this.chats.change(user.userId, id, dto);
  }

  /** The group is no longer connected. */
  @Delete('chats/:id')
  @PatForbidden('OWNER_INTERACTIVE')
  removeChat(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.chats.remove(user.userId, id);
  }
}
