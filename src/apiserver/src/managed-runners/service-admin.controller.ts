import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Logger, NotFoundException, Optional, Param, Post, Put, UseGuards } from '@nestjs/common';
import type { AdminPublicServiceRouteView, AdminServiceDomainView, ServiceAdminSettings } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { NOT_PUBLIC, publicRouteWhere } from './sandbox-preview';
import { ServiceAdminSettingsService, SetServiceAdminDto } from './service-admin-setting';
import { ServicesAvailableGuard } from './service-control';
import { domainViaToString, SERVICE_DOMAINS, SERVICE_DOMAINS_OFF, type ServiceDomains } from './service-domains';
import type { ServiceLifecycle } from './service-lifecycle';
import { SERVICE_LIFECYCLE } from './service-sweep';

/**
 * Admin → Services (docs/cloud-services-design.md §6):
 *   GET  /admin/services
 *   PUT  /admin/services
 *   GET  /admin/services/routes
 *   POST /admin/services/routes/:id/revoke
 *   POST /admin/services/routes/:id/allow
 */
@UseGuards(ServicesAvailableGuard, JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/services')
export class ServiceAdminController {
  private readonly logger = new Logger(ServiceAdminController.name);

  constructor(
    private readonly settingsService: ServiceAdminSettingsService,
    private readonly prisma: PrismaService,
    @Optional() @Inject(SERVICE_LIFECYCLE) private readonly lifecycle: ServiceLifecycle | null = null,
    @Optional() @Inject(SERVICE_DOMAINS) private readonly domains: ServiceDomains | null = null,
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

  /** The apps that are public now, and those an administrator revoked, with what visitors reported. */
  @Get('routes')
  @ReadsNeither()
  async publicRoutes(): Promise<{ routes: AdminPublicServiceRouteView[] }> {
    const routes = await this.prisma.managedSandboxRoute.findMany({
      where: { serviceId: { not: null }, revokedAt: null, OR: [publicRouteWhere(new Date()), { publicBlockedAt: { not: null } }] },
      include: {
        service: {
          select: {
            name: true,
            accountId: true,
            account: { select: { name: true, user: { select: { email: true } } } },
            domain: { select: { host: true, state: true, via: true } },
          },
        },
      },
      orderBy: [{ publicUntil: 'asc' }, { id: 'asc' }],
    });
    const reports = await this.reports(routes.map(({ id }) => id));
    return {
      routes: routes.filter((route) => route.service !== null).map((route) => ({
        id: route.id,
        serviceId: route.serviceId!,
        serviceName: route.service!.name,
        host: route.host,
        port: route.port,
        publicUntil: route.publicUntil ? route.publicUntil.toISOString() : null,
        untilTurnedOff: route.publicUntilTurnedOff,
        blockedAt: route.publicBlockedAt?.toISOString() ?? null,
        reportCount: reports.find(({ routeId }) => routeId === route.id)?.total ?? 0,
        latestReports: reports.filter(({ routeId }) => routeId === route.id)
          .map(({ at, reason, details }) => ({ at: at.toISOString(), reason, details })),
        domain: route.service!.domain?.host
          ? {
            host: route.service!.domain.host,
            state: route.service!.domain.state,
            via: domainViaToString(route.service!.domain.via),
          }
          : null,
        userId: route.service!.accountId,
        ownerEmail: route.service!.account.user?.email ?? route.service!.account.name,
      })),
    };
  }

  /** Every active custom domain on this server, for Admin → Apps (§7). */
  @Get('domains')
  @ReadsNeither()
  async listDomains(): Promise<{ domains: AdminServiceDomainView[] }> {
    if (!this.domains) {
      throw new NotFoundException({ code: SERVICE_DOMAINS_OFF, message: 'Custom app domains are not enabled on this Orbit server.' });
    }
    const rows = await this.prisma.managedServiceDomain.findMany({
      where: {
        host: { not: null },
        state: { not: 'REMOVED' },
        service: { deletedAt: null, state: { not: 'DELETED' } },
      },
      include: {
        service: {
          select: {
            id: true,
            name: true,
            accountId: true,
            account: { select: { name: true, user: { select: { email: true } } } },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return {
      domains: rows.map((row) => ({
        id: row.id,
        serviceId: row.serviceId,
        serviceName: row.service.name,
        host: row.host!,
        state: row.state,
        via: domainViaToString(row.via),
        liveAt: row.liveAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        userId: row.service.accountId,
        ownerEmail: row.service.account.user?.email ?? row.service.account.name,
      })),
    };
  }

  /** Removes a custom domain from any app on this server (§7). */
  @Delete(':id/domain')
  @Reads('actorId')
  @HttpCode(HttpStatus.OK)
  async removeDomain(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    if (!this.domains) {
      throw new NotFoundException({ code: SERVICE_DOMAINS_OFF, message: 'Custom app domains are not enabled on this Orbit server.' });
    }
    await this.domains.remove(id, { byAdmin: true, adminId: admin.actorId });
    return { serviceId: id, removed: true };
  }

  /** Holds until an administrator allows it again: the owner cannot make the app public meanwhile. */
  @Post('routes/:id/revoke')
  @Reads('actorId')
  @HttpCode(HttpStatus.OK)
  async revokeRoute(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    const service = await this.serviceOf(id);
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: { id, publicBlockedAt: null },
      data: { ...NOT_PUBLIC, publicBlockedAt: new Date() },
    });
    if (count === 1) {
      this.logger.log(`administrator ${admin.actorId} revoked public access to hosted service ${service.id}`);
      await this.lifecycle?.notify(service.accountId, {
        serviceId: service.id, kind: 'PUBLIC_REVOKED', title: `${service.name} is no longer public`,
        message: 'An administrator of this Orbit server revoked its public access. You can still open it, but you cannot make it public until an administrator allows it again.',
      });
    }
    return { id, revoked: true };
  }

  /** Gives the choice back to the owner. The app stays private until they make it public. */
  @Post('routes/:id/allow')
  @Reads('actorId')
  @HttpCode(HttpStatus.OK)
  async allowRoute(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) id: string) {
    const service = await this.serviceOf(id);
    const { count } = await this.prisma.managedSandboxRoute.updateMany({
      where: { id, publicBlockedAt: { not: null } },
      data: { publicBlockedAt: null },
    });
    if (count === 1) {
      this.logger.log(`administrator ${admin.actorId} allowed public access to hosted service ${service.id} again`);
      await this.lifecycle?.notify(service.accountId, {
        serviceId: service.id, kind: 'PUBLIC_ALLOWED', title: `${service.name} may be public again`,
        message: 'An administrator of this Orbit server allowed it. The app stays private until you make it public in Settings → Apps.',
      });
    }
    return { id, allowed: true };
  }

  private async serviceOf(routeId: string) {
    const route = await this.prisma.managedSandboxRoute.findFirst({
      where: { id: routeId, serviceId: { not: null }, revokedAt: null },
      select: { service: { select: { id: true, name: true, accountId: true } } },
    });
    if (!route?.service) throw new NotFoundException('service route not found');
    return route.service;
  }

  /** The five newest reports of each route, and how many it has. */
  private reports(routeIds: string[]): Promise<{ routeId: string; at: Date; reason: string; details: string | null; total: number }[]> {
    return this.prisma.$queryRaw`
      SELECT "routeId", "at", "reason", "details", "total" FROM (
        SELECT "payload" ->> 'routeId' AS "routeId", "created_at" AS "at", "payload" ->> 'reason' AS "reason",
               "payload" ->> 'details' AS "details",
               count(*) OVER (PARTITION BY "payload" ->> 'routeId')::int AS "total",
               row_number() OVER (PARTITION BY "payload" ->> 'routeId' ORDER BY "created_at" DESC, "id" DESC) AS "n"
          FROM "activity"
         WHERE "type" = 'preview.abuse_report' AND "payload" ->> 'routeId' = ANY(${routeIds})
      ) AS "report" WHERE "n" <= 5 ORDER BY "at" DESC`;
  }
}
