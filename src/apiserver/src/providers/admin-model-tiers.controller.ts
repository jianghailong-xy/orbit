import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { AdminModelTiersService } from './admin-model-tiers.service';
import { CreateModelTierDto, OrderModelTiersDto, UpdateModelTierAdaptiveDto, UpdateModelTierDto } from './dto';

/**
 * Admin → Model tiers (docs/model-tier-table-design.md §7.1): the server-wide table routing picks a model for each
 * size from. Gated like the user-management area. With the adaptive tiers (docs/model-tier-adaptive-design.md §7.4,
 * §7.6) it also undoes a row's newest automatic change, locks and unlocks a row, puts a benched row back, reads a
 * row's history and sets the three switches.
 */
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/model-tiers')
export class AdminModelTiersController {
  constructor(private readonly tiers: AdminModelTiersService) {}

  /** The rows in order, and every model id offered to the asking admin now with the row it gets. */
  @Get()
  list(@CurrentUser() admin: AuthUser) {
    return this.tiers.list(admin.ownerId);
  }

  @Post()
  create(@CurrentUser() admin: AuthUser, @Body() dto: CreateModelTierDto) {
    return this.tiers.create(admin.actorId, dto);
  }

  @Put('order')
  order(@Body() dto: OrderModelTiersDto) {
    return this.tiers.order(dto.ids);
  }

  /** The three switches; one left out stays as it is. */
  @Patch('adaptive')
  setAdaptive(@CurrentUser() admin: AuthUser, @Body() dto: UpdateModelTierAdaptiveDto) {
    return this.tiers.setAdaptive(admin.actorId, dto);
  }

  @Get(':id/history')
  history(@Param('id', PublicIdPipe) id: string) {
    return this.tiers.history(id);
  }

  // The four actions on a row answer the row as it then stands, 200: nothing is created at an address of its own.
  @Post(':id/undo')
  @HttpCode(200)
  undo(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.tiers.undo(admin.actorId, id);
  }

  @Post(':id/lock')
  @HttpCode(200)
  lock(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.tiers.lock(admin.actorId, id);
  }

  @Post(':id/unlock')
  @HttpCode(200)
  unlock(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.tiers.unlock(admin.actorId, id);
  }

  @Post(':id/put-back')
  @HttpCode(200)
  putBack(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.tiers.putBack(admin.actorId, id);
  }

  @Patch(':id')
  update(@Param('id', PublicIdPipe) id: string, @Body() dto: UpdateModelTierDto) {
    return this.tiers.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', PublicIdPipe) id: string) {
    return this.tiers.remove(id);
  }
}
