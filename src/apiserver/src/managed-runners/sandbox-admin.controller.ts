import { Body, Controller, Get, NotFoundException, Param, Put, UseGuards } from '@nestjs/common';
import type { SandboxAdminSettings } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { SandboxAdminSettingsService, SetSandboxAdminDto } from './sandbox-admin-setting';
import { SandboxControl } from './sandbox-control';
import { SandboxesAvailableGuard } from './sandbox.controller';
import type { SandboxUsage } from './sandbox-usage';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * Admin → Sandboxes (docs/sandbox-design.md §5): "Largest sandbox (CPU cores)". A signed-in ADMIN only, and no
 * personal access token; 404 on a server without sandboxes, as the other sandbox routes are. An ordinary account is
 * refused 403 on both routes, and learns the limit only from the refusal of a create or a wake above it.
 *
 *   GET /admin/sandboxes   { largestCpu, memoryGiBPerCore, diskGiBPerCore }
 *   PUT /admin/sandboxes   { largestCpu: cores | null }, answered as GET
 *   GET /admin/sandboxes/usage           this UTC month's core-hours of every account with any (Admin → Users)
 *   GET /admin/sandboxes/usage/:userId   one account's usage, as its own GET /sandboxes/usage answers it
 */
@UseGuards(SandboxesAvailableGuard, JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/sandboxes')
export class SandboxAdminController {
  constructor(
    private readonly settingsService: SandboxAdminSettingsService,
    private readonly control: SandboxControl,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @ReadsNeither()
  settings(): Promise<SandboxAdminSettings> {
    return this.settingsService.settings();
  }

  @Put()
  @Reads('actorId')
  setLargest(@CurrentUser() admin: AuthUser, @Body() dto: SetSandboxAdminDto): Promise<SandboxAdminSettings> {
    return this.settingsService.setLargest(admin.actorId, dto.largestCpu);
  }

  @Get('usage')
  @ReadsNeither()
  usage() {
    return this.control.monthUsageByAccount();
  }

  @Get('usage/:userId')
  @ReadsNeither()
  async accountUsage(@Param('userId', PublicIdPipe) userId: string): Promise<SandboxUsage> {
    const account = await this.prisma.account.findUnique({ where: { id: userId }, select: { id: true } });
    if (!account) throw new NotFoundException('user not found');
    return this.control.usage({ accountId: userId, runnerId: null });
  }
}
