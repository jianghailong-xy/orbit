import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { AdminModelTiersService } from './admin-model-tiers.service';
import { CreateModelTierDto, OrderModelTiersDto, UpdateModelTierDto } from './dto';

/**
 * Admin → Model tiers (docs/model-tier-table-design.md §7.1): the server-wide table routing picks a model for each
 * size from. Gated like the user-management area.
 */
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/model-tiers')
export class AdminModelTiersController {
  constructor(private readonly tiers: AdminModelTiersService) {}

  /** The rows in order, and every model id offered to the asking admin now with the row it gets. */
  @Get()
  list(@CurrentUser() admin: AuthUser) {
    return this.tiers.list(admin.userId);
  }

  @Post()
  create(@CurrentUser() admin: AuthUser, @Body() dto: CreateModelTierDto) {
    return this.tiers.create(admin.userId, dto);
  }

  @Put('order')
  order(@Body() dto: OrderModelTiersDto) {
    return this.tiers.order(dto.ids);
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
