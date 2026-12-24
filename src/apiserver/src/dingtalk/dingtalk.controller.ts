import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkOwnerService } from './dingtalk-owner.service';
import { ChangeDingTalkAppDto, ConnectDingTalkAppDto } from './dto';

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
  ) {}

  /** The administrators' switch, and the account's app (null while it has none). */
  @Get()
  read(@CurrentUser() user: AuthUser) {
    return this.apps.integration(user.userId);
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
}
