import { Body, Controller, Delete, Get, Param, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { DingTalkAppService } from './dingtalk-app.service';
import { SetDingTalkAdminDto } from './dto';

/**
 * The admin area's side of DingTalk bots: Admin → Integrations → DingTalk's one switch, with how many apps accounts
 * connected, and removing an account's app from Admin → Users. A signed-in ADMIN, never an access token.
 */
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin')
export class DingTalkAdminController {
  constructor(private readonly apps: DingTalkAppService) {}

  @Get('integrations/dingtalk')
  @ReadsNeither()
  settings() {
    return this.apps.adminSettings();
  }

  /** Switch it; answered with what GET answers. */
  @Put('integrations/dingtalk')
  @Reads('actorId')
  setAllowed(@CurrentUser() admin: AuthUser, @Body() dto: SetDingTalkAdminDto) {
    return this.apps.setAllowed(admin.actorId, dto.allowed);
  }

  /** Remove an account's app. */
  @Delete('users/:id/dingtalk')
  @Reads('actorId')
  removeApp(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.apps.removeByAdmin(admin.actorId, id);
  }
}
