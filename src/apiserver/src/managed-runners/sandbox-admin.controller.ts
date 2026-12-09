import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import type { SandboxAdminSettings } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { SandboxAdminSettingsService, SetSandboxAdminDto } from './sandbox-admin-setting';
import { SandboxesAvailableGuard } from './sandbox.controller';

/**
 * Admin → Sandboxes (docs/sandbox-design.md §5): "Largest sandbox (CPU cores)". A signed-in ADMIN only, and no
 * personal access token; 404 on a server without sandboxes, as the other sandbox routes are. An ordinary account is
 * refused 403 on both routes, and learns the limit only from the refusal of a create or a wake above it.
 *
 *   GET /admin/sandboxes   { largestCpu, memoryGiBPerCore, diskGiBPerCore }
 *   PUT /admin/sandboxes   { largestCpu: cores | null }, answered as GET
 */
@UseGuards(SandboxesAvailableGuard, JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/sandboxes')
export class SandboxAdminController {
  constructor(private readonly settingsService: SandboxAdminSettingsService) {}

  @Get()
  settings(): Promise<SandboxAdminSettings> {
    return this.settingsService.settings();
  }

  @Put()
  setLargest(@CurrentUser() admin: AuthUser, @Body() dto: SetSandboxAdminDto): Promise<SandboxAdminSettings> {
    return this.settingsService.setLargest(admin.userId, dto.largestCpu);
  }
}
