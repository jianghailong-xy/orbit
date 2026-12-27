import { Body, Controller, Get, HttpCode, HttpStatus, NotFoundException, Param, Post, Put, UseGuards } from '@nestjs/common';
import type { AdminPublicServiceRouteView, ServiceAdminSettings } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { ServiceAdminSettingsService, SetServiceAdminDto } from './service-admin-setting';
import { ServicesAvailableGuard } from './service-control';

/**
 * Admin → Services (docs/cloud-services-design.md §6):
 *   GET  /admin/services
 *   PUT  /admin/services
 *   GET  /admin/services/routes
 *   POST /admin/services/routes/:id/revoke
 */
@UseGuards(ServicesAvailableGuard, JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/services')
export class ServiceAdminController {
  constructor(
    private readonly settingsService: ServiceAdminSettingsService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @ReadsNeither()
  settings(): Promise<ServiceAdminSettings> {
    return this.settingsService.settings();
  }

  @Put()
  @Reads('actorId')
  set(@CurrentUser() admin: AuthUser, @Body() dto: SetServiceAdminDto): Promise<ServiceAdminSettings> {
    return this.settingsService.set(admin.actorId, dto);
  }

  @Get('routes')
  @ReadsNeither()
  async publicRoutes(): Promise<{ routes: AdminPublicServiceRouteView[] }> {
    const now = new Date();
    const routes = await this.prisma.managedSandboxRoute.findMany({
      where: {
        serviceId: { not: null },
        visibility: 'PUBLIC',
        revokedAt: null,
        OR: [{ publicUntil: null }, { publicUntil: { gt: now } }],
      },
      include: { service: { select: { name: true, accountId: true, account: { select: { name: true, user: { select: { email: true } } } } } } },
      orderBy: [{ publicUntil: 'asc' }, { id: 'asc' }],
    });
    return {
      routes: routes.filter((route) => route.service !== null).map((route) => ({
        id: route.id,
        serviceId: route.serviceId!,
        serviceName: route.service!.name,
        host: route.host,
        port: route.port,
        publicUntil: route.publicUntil ? route.publicUntil.toISOString() : null,
        userId: route.service!.accountId,
        ownerEmail: route.service!.account.user?.email ?? route.service!.account.name,
      })),
    };
  }

  @Post('routes/:id/revoke')
  @ReadsNeither()
  @HttpCode(HttpStatus.OK)
  async revokeRoute(@Param('id', PublicIdPipe) id: string) {
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: { id, serviceId: { not: null }, revokedAt: null },
      data: { visibility: 'OWNER', publicUntil: null, pendingPublicApproval: false },
    });
    if (count !== 1) throw new NotFoundException('service route not found');
    return { id, revoked: true };
  }
}
