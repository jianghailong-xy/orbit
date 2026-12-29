import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { AttachMachineDto, PatchMachineDto, ReorderMachinesDto, ResolveWorkspaceMachineDto } from './dto';
import { WorkspaceMachinesService } from './workspace-machines.service';
import { WorkspacesService } from './workspaces.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';

/** A team's agents are its admins' to change. The routes a MEMBER reaches are for a machine on their own runner, which the
 *  service holds them to (assertMayChange). */
@UseGuards(JwtAuthGuard)
@TeamRole('ADMIN')
@Controller('workspaces')
export class WorkspaceMachinesController {
  constructor(
    private readonly machines: WorkspaceMachinesService,
    private readonly workspaces: WorkspacesService,
  ) {}

  @PatScope('workspaces:read', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Post(':id/resolve-machine')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  resolveMachine(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ResolveWorkspaceMachineDto,
  ) {
    return this.workspaces.resolveMachine(user.ownerId, id, dto, user.actorId);
  }

  @PatScope('workspaces:read', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Get(':id/machines')
  @Reads('ownerId')
  list(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
  ) {
    return this.machines.list(user.ownerId, id);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/machines')
  @TeamRole('MEMBER')
  @Reads('ownerId', 'actorId')
  attach(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: AttachMachineDto,
  ) {
    return this.machines.attach(user.ownerId, id, dto, user.actorId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/machines/reorder')
  @Reads('ownerId')
  reorder(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ReorderMachinesDto,
  ) {
    return this.machines.reorder(user.ownerId, id, dto.machineIds);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Patch(':id/machines/:machineId')
  @TeamRole('MEMBER')
  @Reads('ownerId', 'actorId')
  patch(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('machineId', PublicIdPipe) machineId: string,
    @Body() dto: PatchMachineDto,
  ) {
    return this.machines.patch(user.ownerId, id, machineId, dto, user.actorId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete(':id/machines/:machineId')
  @TeamRole('MEMBER')
  @Reads('ownerId', 'actorId')
  detach(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('machineId', PublicIdPipe) machineId: string,
  ) {
    return this.machines.detach(user.ownerId, id, machineId, user.actorId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/machines/:machineId/clone/retry')
  @TeamRole('MEMBER')
  @Reads('ownerId', 'actorId')
  retry(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('machineId', PublicIdPipe) machineId: string,
  ) {
    return this.machines.retry(user.ownerId, id, machineId, user.actorId);
  }
}
