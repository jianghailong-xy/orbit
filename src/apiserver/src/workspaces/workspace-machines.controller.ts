import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { AttachMachineDto, PatchMachineDto, ReorderMachinesDto, ResolveWorkspaceMachineDto } from './dto';
import { WorkspaceMachinesService } from './workspace-machines.service';
import { WorkspacesService } from './workspaces.service';

@UseGuards(JwtAuthGuard)
@Controller('workspaces')
export class WorkspaceMachinesController {
  constructor(
    private readonly machines: WorkspaceMachinesService,
    private readonly workspaces: WorkspacesService,
  ) {}

  @PatScope('workspaces:read', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Post(':id/resolve-machine')
  @HttpCode(200)
  resolveMachine(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ResolveWorkspaceMachineDto,
  ) {
    return this.workspaces.resolveMachine(user.ownerId, id, dto);
  }

  @PatScope('workspaces:read', { workspaceConfinable: { params: { id: 'workspace' } } })
  @Get(':id/machines')
  list(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
  ) {
    return this.machines.list(user.ownerId, id);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/machines')
  attach(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: AttachMachineDto,
  ) {
    return this.machines.attach(user.ownerId, id, dto);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/machines/reorder')
  reorder(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ReorderMachinesDto,
  ) {
    return this.machines.reorder(user.ownerId, id, dto.machineIds);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Patch(':id/machines/:machineId')
  patch(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('machineId', PublicIdPipe) machineId: string,
    @Body() dto: PatchMachineDto,
  ) {
    return this.machines.patch(user.ownerId, id, machineId, dto);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete(':id/machines/:machineId')
  detach(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('machineId', PublicIdPipe) machineId: string,
  ) {
    return this.machines.detach(user.ownerId, id, machineId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/machines/:machineId/clone/retry')
  retry(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('machineId', PublicIdPipe) machineId: string,
  ) {
    return this.machines.retry(user.ownerId, id, machineId);
  }
}
