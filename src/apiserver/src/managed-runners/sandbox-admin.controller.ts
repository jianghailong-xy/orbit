import { Body, Controller, Get, HttpCode, HttpStatus, NotFoundException, Param, Post, Put, UseGuards } from '@nestjs/common';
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
 *   GET /admin/sandboxes   { largestCpu, memoryGiBPerCore, diskGiBPerCore, publicPreviews }
 *   PUT /admin/sandboxes   { largestCpu?: cores | null, publicPreviews?: boolean }, answered as GET
 *   GET /admin/sandboxes/previews               active public routes
 *   POST /admin/sandboxes/previews/:id/revoke   revoke one route
 *   POST /admin/sandboxes/accounts/:userId/previews/revoke   revoke an account's routes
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
  set(@CurrentUser() admin: AuthUser, @Body() dto: SetSandboxAdminDto): Promise<SandboxAdminSettings> {
    return this.settingsService.set(admin.actorId, dto);
  }

  @Get('previews')
  @ReadsNeither()
  async publicPreviews() {
    const now = new Date();
    const routes = await this.prisma.managedSandboxRoute.findMany({
      where: { sandboxId: { not: null }, visibility: 'PUBLIC', publicUntil: { gt: now }, revokedAt: null },
      include: { sandbox: { select: { accountId: true, account: { select: { user: { select: { email: true } } } } } } },
      orderBy: [{ publicUntil: 'asc' }, { id: 'asc' }],
    });
    return {
      previews: routes.filter((route) => route.sandbox !== null).map((route) => ({
        id: route.id, sandboxId: route.sandboxId, host: route.host, port: route.port,
        publicUntil: route.publicUntil, userId: route.sandbox!.accountId, ownerEmail: route.sandbox!.account.user?.email ?? null,
      })),
    };
  }

  @Post('previews/:id/revoke')
  @ReadsNeither()
  @HttpCode(HttpStatus.OK)
  async revokePreview(@Param('id', PublicIdPipe) id: string) {
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: { id }, data: { revokedAt: new Date(), pendingPublicApproval: false },
    });
    if (count !== 1) throw new NotFoundException('preview not found');
    return { id, revoked: true };
  }

  @Post('accounts/:userId/previews/revoke')
  @ReadsNeither()
  @HttpCode(HttpStatus.OK)
  async revokeAccountPreviews(@Param('userId', PublicIdPipe) userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException('user not found');
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: { sandbox: { accountId: userId }, revokedAt: null },
      data: { revokedAt: new Date(), pendingPublicApproval: false },
    });
    return { userId, revoked: count };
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
