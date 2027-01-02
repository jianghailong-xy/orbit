import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Runner } from '@prisma/client';
import type { Request } from 'express';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { CurrentRunner } from '../runner-api/current-runner.decorator';
import { RunnerAuthGuard } from '../runner-api/runner-auth.guard';
import { actingSession } from '../wiki/wiki.controller';
import {
  ServiceActionApprovalDto,
  ServiceControl,
  ServiceCreateDto,
  ServiceDeployDto,
  ServiceDomainAddDto,
  ServiceDomainVariablesDto,
  ServiceEnvironmentDto,
  ServiceGrowDiskDto,
  ServicePutSecretDto,
  ServiceRestoreDto,
  ServiceSecretRequestDto,
  ServicesAvailableGuard,
  ServiceVisibilityDto,
  type ServiceCaller,
  type ServiceSecretRequestReceipt,
  type ServiceView,
} from './service-control';
import type { ServiceBackupList } from './service-backups';
import type { ServiceLogsResult } from './service-lifecycle';
import type { ServiceSecretMetadata } from './service-secret-store';

/**
 * The runner's door for Orbit Cloud hosted services (docs/cloud-services-design.md §5.2, milestone S4).
 *
 *   - `create`, `disk` (growing the disk) and `delete` ALWAYS require an owner confirmation card answered by a person;
 *   - `deploy`, `rollback`, `restart`, `stop`, and `start` require a card in Default and Accept Edits, and run directly
 *     in Auto and Bypass;
 *   - every write is refused in Plan and Don't Ask;
 *   - `list`, `get`, and `logs` are read-only;
 *   - `secret-requests` files a write-only SECRET owner card storing values in `ManagedServiceSecret`;
 *   - public visibility never writes `PUBLIC` directly on a runner route — it files the Phase 1 `PUBLIC_PREVIEW` card;
 *   - there is no `exec` or `cp` route and no route ever returns a secret value.
 */
@UseGuards(ServicesAvailableGuard, RunnerAuthGuard)
@Controller('runner/services')
@ReadsNeither()
export class RunnerServiceController {
  constructor(
    private readonly control: ServiceControl,
    private readonly modules: ModuleRef,
  ) {}

  private serviceCaller(runner: Runner, sessionHeader: string | undefined): ServiceCaller {
    return { accountId: runner.ownerId, runnerId: runner.id, sessionHeader };
  }

  @Post()
  @HttpCode(202)
  create(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Body() dto: ServiceCreateDto,
  ): Promise<ServiceView> {
    const ownerRequests = this.modules.get(OwnerRequestsService, { strict: false });
    return this.control.create(this.serviceCaller(runner, session), dto, { ownerRequests });
  }

  @Get()
  list(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
  ): Promise<ServiceView[]> {
    return this.control.list(this.serviceCaller(runner, session));
  }

  @Get(':id')
  get(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ): Promise<ServiceView> {
    return this.control.get(this.serviceCaller(runner, session), id);
  }

  @Get(':id/logs')
  logs(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Query('offset') offset?: string,
    @Query('tail') tail?: string,
    @Query('tailBytes') tailBytes?: string,
    @Query('limit') limit?: string,
    @Query('component') component?: string,
  ): Promise<ServiceLogsResult> {
    return this.control.logs(this.serviceCaller(runner, session), id, { component, offset, tail, tailBytes, limit });
  }

  @Post(':id/deploy')
  @HttpCode(202)
  deploy(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceDeployDto,
  ): Promise<ServiceView> {
    return this.control.deploy(this.serviceCaller(runner, session), id, dto);
  }

  @Post(':id/rollback')
  @HttpCode(202)
  rollback(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceActionApprovalDto,
  ): Promise<ServiceView> {
    return this.control.rollback(this.serviceCaller(runner, session), id, dto?.approvalId);
  }

  @Post(':id/restart')
  @HttpCode(202)
  restart(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceActionApprovalDto,
  ): Promise<ServiceView> {
    return this.control.restart(this.serviceCaller(runner, session), id, dto?.approvalId);
  }

  /** Grows the app's disk to `diskGiB` and restarts the app. */
  @Post(':id/disk')
  @HttpCode(202)
  growDisk(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceGrowDiskDto,
  ): Promise<ServiceView> {
    return this.control.growDisk(this.serviceCaller(runner, session), id, dto);
  }

  @Post(':id/stop')
  @HttpCode(202)
  stop(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceActionApprovalDto,
  ): Promise<ServiceView> {
    return this.control.stop(this.serviceCaller(runner, session), id, dto?.approvalId);
  }

  @Post(':id/start')
  @HttpCode(202)
  start(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceActionApprovalDto,
  ): Promise<ServiceView> {
    return this.control.start(this.serviceCaller(runner, session), id, dto?.approvalId);
  }

  @Delete(':id')
  @HttpCode(202)
  delete(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Headers('x-orbit-approval-id') approvalHeader: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceActionApprovalDto,
  ): Promise<ServiceView> {
    return this.control.delete(this.serviceCaller(runner, session), id, dto?.approvalId ?? approvalHeader);
  }

  @Post(':id/secret-requests')
  @HttpCode(201)
  requestSecrets(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceSecretRequestDto,
  ): Promise<ServiceSecretRequestReceipt> {
    const ownerRequests = this.modules.get(OwnerRequestsService, { strict: false });
    return this.control.requestSecrets(this.serviceCaller(runner, session), id, dto, ownerRequests);
  }

  /** Records a custom domain on the app (always requires an owner confirmation card, §5). */
  @Post(':id/domain')
  @HttpCode(200)
  addDomain(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceDomainAddDto,
  ): Promise<ServiceView> {
    return this.control.addDomain(this.serviceCaller(runner, session), id, dto);
  }

  /** Removes the app's custom domain (always requires an owner confirmation card, §5). */
  @Delete(':id/domain')
  @HttpCode(200)
  removeDomain(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Headers('x-orbit-approval-id') approvalHeader: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceActionApprovalDto,
  ): Promise<ServiceView> {
    return this.control.removeDomain(this.serviceCaller(runner, session), id, dto?.approvalId ?? approvalHeader);
  }

  @Post(':id/domain/check')
  @HttpCode(200)
  checkDomain(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ): Promise<ServiceView> {
    return this.control.checkDomain(this.serviceCaller(runner, session), id);
  }

  @Post(':id/domain/retry')
  @HttpCode(200)
  retryDomain(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ): Promise<ServiceView> {
    return this.control.retryDomain(this.serviceCaller(runner, session), id);
  }
}

/**
 * The account owner's door for Orbit Cloud hosted services (docs/cloud-services-design.md §5.2, §6).
 * Guarded by JwtAuthGuard and `@PatForbidden('RUNNER_CONTROL')`; public visibility and write-only secret
 * mutations require an interactive owner LOGIN credential with no acting session (`@PatForbidden('OWNER_INTERACTIVE')`).
 */
@UseGuards(ServicesAvailableGuard, JwtAuthGuard)
@PatForbidden('RUNNER_CONTROL')
@Controller('services')
export class OwnerServiceController {
  constructor(private readonly control: ServiceControl) {}

  private serviceCaller(user: AuthUser, actorId?: string): ServiceCaller {
    return { accountId: user.ownerId, runnerId: null, actorId };
  }

  private requireOwnerInteractiveLogin(user: AuthUser, req: Request, code: string, message: string): void {
    if (user.credential?.kind !== 'LOGIN' || actingSession(req.headers) !== null) {
      throw new ForbiddenException({ code, message });
    }
  }

  @Post()
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  async create(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Body() dto: ServiceCreateDto,
  ): Promise<ServiceView> {
    const ownerDirectPublic = dto.visibility === 'public';
    if (ownerDirectPublic) {
      this.requireOwnerInteractiveLogin(
        user,
        req,
        'PREVIEW_PUBLIC_OWNER_LOGIN_REQUIRED',
        'Only the account owner, signed in without an acting session, can make this hosted service public.',
      );
    }
    return this.control.create(this.serviceCaller(user, user.actorId), dto, { ownerDirectPublic });
  }

  @Get()
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser): Promise<ServiceView[]> {
    return this.control.list(this.serviceCaller(user, user.actorId));
  }

  @Get('usage')
  @Reads('ownerId')
  usage(@CurrentUser() user: AuthUser, @Query('tz') tz?: string) {
    return this.control.usage(this.serviceCaller(user), new Date(), tz || 'UTC');
  }

  @Get(':id')
  @Reads('actorId', 'ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ServiceView> {
    return this.control.get(this.serviceCaller(user, user.actorId), id);
  }

  @Get(':id/logs')
  @Reads('ownerId')
  logs(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('offset') offset?: string,
    @Query('tail') tail?: string,
    @Query('tailBytes') tailBytes?: string,
    @Query('limit') limit?: string,
    @Query('component') component?: string,
  ): Promise<ServiceLogsResult> {
    return this.control.logs(this.serviceCaller(user), id, { component, offset, tail, tailBytes, limit });
  }

  @Post(':id/deploy')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  deploy(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceDeployDto,
  ): Promise<ServiceView> {
    return this.control.deploy(this.serviceCaller(user, user.actorId), id, dto);
  }

  /** Changes one component's variables. They take effect at the next start. */
  @Put(':id/components/:component/environment')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  setEnvironment(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('component') component: string,
    @Body() dto: ServiceEnvironmentDto,
  ): Promise<ServiceView> {
    return this.control.setEnvironment(this.serviceCaller(user, user.actorId), id, component, dto);
  }

  /** Changes the code and its variables: the data stays as it is now, and so does every secret. */
  @Post(':id/rollback')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  rollback(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ServiceView> {
    return this.control.rollback(this.serviceCaller(user, user.actorId), id);
  }

  @Get(':id/backups')
  @Reads('ownerId')
  listBackups(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ServiceBackupList> {
    return this.control.listBackups(this.serviceCaller(user), id);
  }

  /** Changes the data only: the code stays as it is now. */
  @Post(':id/restore')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  restore(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: ServiceRestoreDto): Promise<ServiceView> {
    return this.control.restore(this.serviceCaller(user, user.actorId), id, dto);
  }

  @Post(':id/restart')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  restart(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ServiceView> {
    return this.control.restart(this.serviceCaller(user, user.actorId), id);
  }

  /** Grows the app's disk to `diskGiB` and restarts the app. */
  @Post(':id/disk')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  growDisk(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: ServiceGrowDiskDto): Promise<ServiceView> {
    return this.control.growDisk(this.serviceCaller(user, user.actorId), id, dto);
  }

  @Post(':id/stop')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  stop(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ServiceView> {
    return this.control.stop(this.serviceCaller(user, user.actorId), id);
  }

  @Post(':id/start')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  start(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ServiceView> {
    return this.control.start(this.serviceCaller(user, user.actorId), id);
  }

  @Delete(':id')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  delete(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ServiceView> {
    return this.control.delete(this.serviceCaller(user, user.actorId), id);
  }

  @Post(':id/visibility')
  @TeamRole('ADMIN')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  async setVisibility(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceVisibilityDto,
  ): Promise<ServiceView> {
    this.requireOwnerInteractiveLogin(
      user,
      req,
      'PREVIEW_PUBLIC_OWNER_LOGIN_REQUIRED',
      'Only the account owner, signed in without an acting session, can change hosted service visibility.',
    );
    return this.control.setVisibility(this.serviceCaller(user, user.actorId), id, dto);
  }

  @Get(':id/secrets')
  @Reads('ownerId')
  listSecrets(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ServiceSecretMetadata[]> {
    return this.control.listSecrets(this.serviceCaller(user), id);
  }

  @Put(':id/secrets/:name')
  @TeamRole('ADMIN')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(200)
  @Reads('ownerId')
  async putSecret(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', PublicIdPipe) id: string,
    @Param('name') name: string,
    @Body() dto: ServicePutSecretDto,
    @Query('component') component?: string,
  ): Promise<ServiceSecretMetadata> {
    this.requireOwnerInteractiveLogin(
      user,
      req,
      'SECRET_OWNER_CHANNEL_ONLY',
      'Only the account owner, signed in without an acting session, can store hosted service secrets.',
    );
    return this.control.putSecret(this.serviceCaller(user), id, component, name, dto.value);
  }

  @Delete(':id/secrets/:name')
  @TeamRole('ADMIN')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(200)
  @Reads('ownerId')
  async deleteSecret(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', PublicIdPipe) id: string,
    @Param('name') name: string,
    @Query('component') component?: string,
  ): Promise<{ deleted: boolean }> {
    this.requireOwnerInteractiveLogin(
      user,
      req,
      'SECRET_OWNER_CHANNEL_ONLY',
      'Only the account owner, signed in without an acting session, can delete hosted service secrets.',
    );
    return this.control.deleteSecret(this.serviceCaller(user), id, component, name);
  }

  /** Adds a custom domain to this app (docs/app-domains-design.md §4.1, §7). */
  @Post(':id/domain')
  @TeamRole('ADMIN')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  addDomain(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceDomainAddDto,
  ): Promise<ServiceView> {
    return this.control.addDomain(this.serviceCaller(user, user.actorId), id, dto);
  }

  /** Removes the custom domain from this app (§4.7). */
  @Delete(':id/domain')
  @TeamRole('ADMIN')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  removeDomain(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
  ): Promise<ServiceView> {
    return this.control.removeDomain(this.serviceCaller(user, user.actorId), id);
  }

  /** Triggers an immediate DNS and certificate check ("Check now", §4.2). */
  @Post(':id/domain/check')
  @TeamRole('ADMIN')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  checkDomain(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
  ): Promise<ServiceView> {
    return this.control.checkDomain(this.serviceCaller(user, user.actorId), id);
  }

  /** Resumes checking on a paused custom domain ("Try again", §4.2). */
  @Post(':id/domain/retry')
  @TeamRole('ADMIN')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  retryDomain(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
  ): Promise<ServiceView> {
    return this.control.retryDomain(this.serviceCaller(user, user.actorId), id);
  }

  /** Updates variables holding another address of this app and restarts, or puts the old values back (§4.4). */
  @Post(':id/domain/variables')
  @TeamRole('ADMIN')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  updateDomainVariables(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ServiceDomainVariablesDto,
  ): Promise<ServiceView> {
    return this.control.updateDomainVariables(this.serviceCaller(user, user.actorId), id, dto);
  }
}
