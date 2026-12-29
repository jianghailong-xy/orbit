import { Body, Controller, Delete, Get, Param, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { AddedRunnersService } from './added-runners.service';
import { AddedRunnerDto } from './dto';

/**
 * A member's own runner, added to a team (added-runners.service.ts). What the person does with theirs goes by the person,
 * whichever account their client acts in, and only by them: an agent and a token reach none of it.
 */
@UseGuards(JwtAuthGuard)
@Controller('runners')
export class AddedRunnersController {
  constructor(private readonly added: AddedRunnersService) {}

  /** The runners members added to this team, for everybody in it. */
  @PatScope('runners:read', { workspaceConfinable: false })
  @Get('added')
  @Reads('ownerId')
  list(@CurrentUser() user: AuthUser) {
    return this.added.inTeam(user.ownerId);
  }

  /** What one's own runner does for each team one is in, with what the card says before it is added. */
  @PatForbidden('RUNNER_CONTROL')
  @Get(':id/teams')
  @Reads('actorId')
  teams(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.added.teams(user.actorId, id);
  }

  @PatForbidden('RUNNER_CONTROL')
  @Put(':id/teams/:teamId')
  @Reads('actorId')
  put(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('teamId', PublicIdPipe) teamId: string,
    @Body() dto: AddedRunnerDto,
  ) {
    return this.added.put(user.actorId, id, teamId, dto.opened);
  }

  @PatForbidden('RUNNER_CONTROL')
  @Delete(':id/teams/:teamId')
  @Reads('actorId')
  takeBack(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('teamId', PublicIdPipe) teamId: string,
  ) {
    return this.added.takeBack(user.actorId, id, teamId);
  }
}
