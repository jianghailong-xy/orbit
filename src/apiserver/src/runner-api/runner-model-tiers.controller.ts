import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, Post, UseGuards } from '@nestjs/common';
import { toUuid } from '@orbit/shared';
import type { Runner } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { AdminModelTiersService } from '../providers/admin-model-tiers.service';
import { AddModelTierDto } from '../providers/dto';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * The doors behind a session's `model_tier_list` and `model_tier_add` (docs/model-tier-table-design.md §7.1): Admin's
 * routes take no token, so the daily new-model schedule reads and writes here. It reads what Admin → Model tiers
 * shows and adds one row, nothing else, and only for a session whose owner is an admin, read per request as
 * AdminRoleGuard does.
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerModelTiersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tiers: AdminModelTiersService,
  ) {}

  /** What GET /admin/model-tiers answers the session's owner: which models already have or inherit a row. */
  @Get('model-tiers')
  async list(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
  ) {
    await this.adminSession(runner, sessionHeader, {
      code: 'MODEL_TIER_LIST_ADMIN_ONLY',
      message: 'model_tier_list is for a session whose owner is an admin of this server',
    });
    return this.tiers.list(runner.ownerId);
  }

  @Post('model-tiers')
  async add(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Body() dto: AddModelTierDto,
  ) {
    const session = await this.adminSession(runner, sessionHeader, {
      code: 'MODEL_TIER_ADD_ADMIN_ONLY',
      message: 'model_tier_add is for a session whose owner is an admin of this server: nothing was added',
    });
    return this.tiers.addBySchedule(session.scheduleRun?.scheduleId ?? session.id, dto);
  }

  /** The calling session, which must be one this runner hosts for its owner, an admin. */
  private async adminSession(
    runner: Pick<Runner, 'id' | 'ownerId'>,
    header: string | undefined,
    refusal: { code: string; message: string },
  ) {
    const named = header?.trim();
    if (!named) {
      throw new BadRequestException('missing session context: the model tier tools are called from a session, so this door needs X-Orbit-Session-Id');
    }
    let id: string | undefined;
    try {
      id = toUuid(named);
    } catch {
      id = undefined;
    }
    const session = id
      ? await this.prisma.session.findFirst({
          where: { id, ownerId: runner.ownerId, assignedRunnerId: runner.id, deletedAt: null },
          select: { id: true, owner: { select: { user: { select: { role: true } } } }, scheduleRun: { select: { scheduleId: true } } },
        })
      : null;
    if (!session) throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    if (session.owner.user?.role !== 'ADMIN') throw new ForbiddenException(refusal);
    return session;
  }
}
