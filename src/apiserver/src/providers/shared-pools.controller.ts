import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import {
  AddPoolKeyDto,
  AddSharedPoolPersonDto,
  CreateSharedPoolDto,
  ReplacePoolKeyDto,
  UpdatePoolKeyDto,
  UpdateSharedPoolDto,
  UpdateSharedPoolPersonDto,
} from './dto';
import { SharedPoolsService } from './shared-pools.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { auditActor } from '../accounts/team-audit';

/**
 * Shared Codex pools (migration 0321): the pool page's doors — and, since migration 0358, the doors through
 * which the owner of a Codex pool of their own (the one their ChatGPT accounts are in) adds people and API
 * keys to it. Scoped by who is IN a pool rather than by who owns it — a pool the caller is not in answers
 * 404 from every route here, the same as one that does not exist — and what each person may do there is
 * SharedPoolsService's table. Acting in a team, they reach that team's pools and no other (migration 2401). No body any route here answers with carries a key: a key goes in through
 * POST keys and PUT keys/:keyId/secret and never comes back out, `sk-…` and its last four characters being
 * all anyone is shown.
 */
@UseGuards(JwtAuthGuard)
@Controller('providers/shared-pools')
export class SharedPoolsController {
  constructor(private readonly pools: SharedPoolsService) {}

  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get()
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser) {
    return this.pools.list(user.actorId, user.ownerId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post()
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSharedPoolDto) {
    return this.pools.create(user.actorId, dto, user.ownerId, auditActor(user));
  }

  @PatScope('workspaces:read', { workspaceConfinable: false })
  @Get(':id')
  @Reads('actorId', 'ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.pools.get(user.actorId, id, user.ownerId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Patch(':id')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  update(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateSharedPoolDto) {
    return this.pools.update(user.actorId, id, dto, user.ownerId, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete(':id')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  remove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.pools.remove(user.actorId, id, user.ownerId, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/leave')
  @Reads('actorId', 'ownerId')
  leave(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.pools.leave(user.actorId, id, user.ownerId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/people')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  addPerson(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: AddSharedPoolPersonDto) {
    return this.pools.addPerson(user.actorId, id, dto, user.ownerId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Patch(':id/people/:userId')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  setRole(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('userId', PublicIdPipe) personId: string,
    @Body() dto: UpdateSharedPoolPersonDto,
  ) {
    return this.pools.setRole(user.actorId, id, personId, dto, user.ownerId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete(':id/people/:userId')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  removePerson(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('userId', PublicIdPipe) personId: string,
  ) {
    return this.pools.removePerson(user.actorId, id, personId, user.ownerId);
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Post(':id/keys')
  @Reads('actorId', 'ownerId')
  addKey(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: AddPoolKeyDto) {
    return this.pools.addKey(user.actorId, id, dto, user.ownerId, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Patch(':id/keys/:keyId')
  @Reads('actorId', 'ownerId')
  updateKey(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('keyId', PublicIdPipe) keyId: string,
    @Body() dto: UpdatePoolKeyDto,
  ) {
    return this.pools.updateKey(user.actorId, id, keyId, dto, user.ownerId, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Put(':id/keys/:keyId/secret')
  @Reads('actorId', 'ownerId')
  replaceKey(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('keyId', PublicIdPipe) keyId: string,
    @Body() dto: ReplacePoolKeyDto,
  ) {
    return this.pools.replaceKey(user.actorId, id, keyId, dto, user.ownerId, auditActor(user));
  }

  @PatScope('workspaces:write', { workspaceConfinable: false })
  @Delete(':id/keys/:keyId')
  @Reads('actorId', 'ownerId')
  removeKey(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('keyId', PublicIdPipe) keyId: string,
  ) {
    return this.pools.removeKey(user.actorId, id, keyId, user.ownerId, auditActor(user));
  }
}
