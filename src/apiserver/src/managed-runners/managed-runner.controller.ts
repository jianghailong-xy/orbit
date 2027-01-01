import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import type { ManagedRunnerStatus } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { ManagedRunnerUpdateNowDto, ManagedRunnerWriteDto } from './dto';
import { ManagedRunnerEnabledGuard } from './managed-runner-gate';
import { ManagedRunnerService } from './managed-runner.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';

/**
 * The authenticated owner's managed runner (docs/managed-runner-design.md, "Server and three client
 * interfaces"). In a team it is the one assigned to the caller (team-machines.ts), so a member needs
 * no admin for it. The read is open whatever the switch says and reports `enabled`; every write is
 * behind JwtAuthGuard first and ManagedRunnerEnabledGuard second, so with the feature off it is
 * 401 to a stranger and 404 MANAGED_RUNNER_DISABLED to a signed-in owner, before anything is read
 * from its body or written. Accepted writes answer 202 with the mapping's status.
 */
@UseGuards(JwtAuthGuard)
@TeamRole('MEMBER')
@Controller('managed-runner')
export class ManagedRunnerController {
  constructor(private readonly managed: ManagedRunnerService) {}

  @PatScope('runners:read', { workspaceConfinable: false })
  @Get()
  @Reads('actorId', 'ownerId')
  status(@CurrentUser() user: AuthUser): Promise<ManagedRunnerStatus> {
    return this.managed.status(user.ownerId, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('ensure')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  ensure(@CurrentUser() user: AuthUser, @Body() dto: ManagedRunnerWriteDto): Promise<ManagedRunnerStatus> {
    return this.managed.ensure(user.ownerId, dto.idempotencyKey, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('retry')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  retry(@CurrentUser() user: AuthUser, @Body() dto: ManagedRunnerWriteDto): Promise<ManagedRunnerStatus> {
    return this.managed.retry(user.ownerId, dto.idempotencyKey, dto.revision, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('wake')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  wake(@CurrentUser() user: AuthUser, @Body() dto: ManagedRunnerWriteDto): Promise<ManagedRunnerStatus> {
    return this.managed.wake(user.ownerId, dto.idempotencyKey, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('sleep')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  sleep(@CurrentUser() user: AuthUser, @Body() dto: ManagedRunnerWriteDto): Promise<ManagedRunnerStatus> {
    return this.managed.sleep(user.ownerId, dto.idempotencyKey, dto.revision, user.actorId);
  }

  /** The owner's Update Now: the runner is moved onto the current image — an idle one at once, a busy one only with
   *  `interruptTurns: true`, which interrupts its running turns (ManagedRunnerService.updateNow). */
  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('update-now')
  @HttpCode(202)
  @Reads('ownerId', 'actorId')
  updateNow(@CurrentUser() user: AuthUser, @Body() dto: ManagedRunnerUpdateNowDto): Promise<ManagedRunnerStatus> {
    return this.managed.updateNow(user.ownerId, dto.interruptTurns === true, user.actorId);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('delete')
  @TeamRole('ADMIN')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  delete(@CurrentUser() user: AuthUser, @Body() _dto: ManagedRunnerWriteDto): Promise<never> {
    return this.managed.refuseUnsupported(user.ownerId, 'delete', user.actorId);
  }
}

/**
 * Status and lifecycle controls for a team's shared Team Cloud Machine by its runner id (docs/team-design.md §6.1).
 * `GET /managed-runner` and `POST /managed-runner/*` keep meaning the caller's own machine; these routes answer for
 * the Team Cloud Machine alone (seat machines — anybody's or nobody's — answer 404 without changing anything).
 * A MEMBER may wake it by hand; sleep, retry, Update Now and delete require an ADMIN.
 */
@UseGuards(JwtAuthGuard)
@TeamRole('ADMIN')
@Controller('runners/:id/managed')
export class RunnerManagedController {
  constructor(private readonly managed: ManagedRunnerService) {}

  @PatScope('runners:read', { workspaceConfinable: false })
  @Get()
  @Reads('actorId', 'ownerId')
  status(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<ManagedRunnerStatus> {
    return this.managed.status(user.ownerId, user.actorId, id);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @TeamRole('MEMBER')
  @Post('wake')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  wake(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ManagedRunnerWriteDto,
  ): Promise<ManagedRunnerStatus> {
    return this.managed.wake(user.ownerId, dto.idempotencyKey, user.actorId, id);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('sleep')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  sleep(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ManagedRunnerWriteDto,
  ): Promise<ManagedRunnerStatus> {
    return this.managed.sleep(user.ownerId, dto.idempotencyKey, dto.revision, user.actorId, id);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('retry')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  retry(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ManagedRunnerWriteDto,
  ): Promise<ManagedRunnerStatus> {
    return this.managed.retry(user.ownerId, dto.idempotencyKey, dto.revision, user.actorId, id);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('update-now')
  @HttpCode(202)
  @Reads('ownerId', 'actorId')
  updateNow(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ManagedRunnerUpdateNowDto,
  ): Promise<ManagedRunnerStatus> {
    return this.managed.updateNow(user.ownerId, dto.interruptTurns === true, user.actorId, id);
  }

  @PatForbidden('RUNNER_CONTROL')
  @UseGuards(ManagedRunnerEnabledGuard)
  @Post('delete')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  delete(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() _dto: ManagedRunnerWriteDto,
  ): Promise<never> {
    return this.managed.refuseUnsupported(user.ownerId, 'delete', user.actorId, id);
  }
}
