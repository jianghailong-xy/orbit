import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { CreateModelProviderDto, UpdateModelProviderDto } from './dto';
import { ProvidersService } from './providers.service';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * Admin-only management of the SHARED model providers (ownerId null — in admins' pickers, and
 * dispatchable for admins' sessions, only: usableProviderScope). Personal (BYOK) providers are each
 * user's own, managed via /providers/mine; they never appear here. Gated like the user-management area.
 */
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/providers')
@ReadsNeither()
export class AdminProvidersController {
  constructor(private readonly providers: ProvidersService) {}

  @Get()
  list() {
    return this.providers.listShared();
  }

  @Post()
  create(@Body() dto: CreateModelProviderDto) {
    return this.providers.create(null, dto);
  }

  @Patch(':id')
  update(@Param('id', PublicIdPipe) id: string, @Body() dto: UpdateModelProviderDto) {
    return this.providers.update(null, id, dto);
  }

  @Delete(':id')
  remove(@Param('id', PublicIdPipe) id: string) {
    return this.providers.remove(null, id);
  }
}
