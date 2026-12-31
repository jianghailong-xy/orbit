import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { FEISHU_SETUP_OWNER_CHANNEL_ONLY } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { actingSession } from '../wiki/wiki.controller';
import { ChangeFeishuAppDto, ChangeFeishuChatDto, ConfirmFeishuChatDto, ConnectFeishuAppDto, SaveFeishuAccessDto } from './dto';
import { FeishuAgentSetupService } from './feishu-agent-setup.service';
import { FeishuAppService } from './feishu-app.service';
import { FeishuChatRouteService } from './feishu-chat-route.service';
import { FeishuOwnerService } from './feishu-owner.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';

/**
 * Settings → Integrations → Feishu (docs/feishu-bot-design.md §4.1, §10): the account's own Feishu (Lark) app.
 * The account itself, so no access token reaches it (ACCOUNT). The App Secret goes in and never comes back out:
 * every answer says only whether one is saved and whether it can still be decrypted.
 *
 * The group routes (§8.1): reading them is the account's (ACCOUNT); connecting a group, changing and removing one are
 * the owner channel's (OWNER_INTERACTIVE, auth/pat-owner-channel-routes.ts), since they let people in a group start
 * agents on the account's machines. So is who can use the bot (§14.1), for the same reason.
 *
 * In a team the app is the ADMINs' to connect and change, and each member connects and disconnects their own Feishu
 * account (docs/team-design.md §8.2).
 */
@UseGuards(JwtAuthGuard)
@PatForbidden('ACCOUNT')
@TeamRole('ADMIN')
@Controller('integrations/feishu')
export class FeishuController {
  constructor(
    private readonly apps: FeishuAppService,
    private readonly owner: FeishuOwnerService,
    private readonly chats: FeishuChatRouteService,
    private readonly agentSetup: FeishuAgentSetupService,
  ) {}

  /** The administrators' switch, and the account's app (null while it has none). */
  @Get()
  @Reads('ownerId', 'actorId')
  async read(@CurrentUser() user: AuthUser) {
    const [integration, ready] = await Promise.all([
      this.apps.integration(user.ownerId, user.actorId),
      this.agentSetup.isReady(user.ownerId, user.actorId),
    ]);
    return ready ? { ...integration, agentSetupReady: true } : integration;
  }

  /** One-click "Set up with Orbit agent" (docs/design/feishu-agent-setup.md D1): owner channel only. */
  @Post('agent-setup')
  @PatForbidden('OWNER_INTERACTIVE')
  @Reads('ownerId', 'actorId')
  agentSetupStart(@CurrentUser() user: AuthUser, @Req() req: Request) {
    if (actingSession(req.headers as Record<string, string | string[] | undefined>) !== null) {
      throw new ForbiddenException({
        code: FEISHU_SETUP_OWNER_CHANNEL_ONLY,
        message: 'Only the signed-in account owner can start an Orbit Feishu setup session.',
      });
    }
    return this.agentSetup.start(user.ownerId, user.actorId);
  }

  /** Connect an app, or replace the one connected: saved only once Feishu traded the credentials for a token. */
  @Put()
  @Reads('ownerId', 'actorId')
  connect(@CurrentUser() user: AuthUser, @Body() dto: ConnectFeishuAppDto) {
    return this.apps.connect(user.ownerId, dto, user.actorId);
  }

  /** The app's own switch, how much its alert cards carry, and the default workspace of its direct messages. */
  @Patch()
  @Reads('ownerId', 'actorId')
  change(@CurrentUser() user: AuthUser, @Body() dto: ChangeFeishuAppDto) {
    return this.apps.change(user.ownerId, dto, user.actorId);
  }

  /** Who can use the bot, and what the sessions other people start run with (§14.1). */
  @Put('access')
  @PatForbidden('OWNER_INTERACTIVE')
  @Reads('ownerId', 'actorId')
  saveAccess(@CurrentUser() user: AuthUser, @Body() dto: SaveFeishuAccessDto) {
    return this.apps.saveAccess(user.ownerId, dto, user.actorId);
  }

  /** Remove the app. */
  @Delete()
  @Reads('ownerId', 'actorId')
  remove(@CurrentUser() user: AuthUser) {
    return this.apps.remove(user.ownerId, user.actorId);
  }

  /** A one-time code that makes whoever sends it to the bot in a direct message the app's owner (§5.1). */
  @Post('connect-codes')
  @TeamRole('MEMBER')
  @Reads('ownerId', 'actorId')
  connectCode(@CurrentUser() user: AuthUser) {
    return this.owner.createCode(user.ownerId, user.actorId);
  }

  /** Nobody is the owner any more: alerts stop, and the app stays connected (§5.2). */
  @Delete('owner')
  @TeamRole('MEMBER')
  @Reads('ownerId', 'actorId')
  disconnectOwner(@CurrentUser() user: AuthUser) {
    return this.owner.disconnect(user.ownerId, user.actorId);
  }

  /** One test message to the owner; 409 while there is none. */
  @Post('test')
  @TeamRole('MEMBER')
  @HttpCode(200)
  @Reads('ownerId', 'actorId')
  sendTest(@CurrentUser() user: AuthUser) {
    return this.owner.sendTest(user.ownerId, user.actorId);
  }

  /**
   * The connected groups and those using the settings above (§14.2); with `ticket`, also the group that ticket would
   * connect, while it works (§8.1).
   */
  @Get('chats')
  @Reads('ownerId', 'actorId')
  chatRoutes(@CurrentUser() user: AuthUser, @Query('ticket') ticket?: string) {
    return this.chats.list(user.ownerId, typeof ticket === 'string' && ticket !== '' ? ticket.slice(0, 128) : undefined, user.actorId);
  }

  /** Connect the group a ticket names with the owner's choices: once per ticket. */
  @Post('chats/confirm')
  @PatForbidden('OWNER_INTERACTIVE')
  @Reads('ownerId', 'actorId')
  confirmChat(@CurrentUser() user: AuthUser, @Body() dto: ConfirmFeishuChatDto) {
    return this.chats.confirm(user.ownerId, dto, user.actorId);
  }

  /** Switch a group off or on, or change what a connected one was confirmed with. */
  @Patch('chats/:id')
  @PatForbidden('OWNER_INTERACTIVE')
  @Reads('ownerId', 'actorId')
  changeChat(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: ChangeFeishuChatDto) {
    return this.chats.change(user.ownerId, id, dto, user.actorId);
  }

  /** The group is no longer connected. */
  @Delete('chats/:id')
  @PatForbidden('OWNER_INTERACTIVE')
  @Reads('ownerId')
  removeChat(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.chats.remove(user.ownerId, id);
  }
}
