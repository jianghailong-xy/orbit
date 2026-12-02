import { BadRequestException, Body, Controller, ForbiddenException, Headers, Post, UseGuards } from '@nestjs/common';
import { toUuid } from '@orbit/shared';
import type { Runner } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { AdminModelTiersService } from '../providers/admin-model-tiers.service';
import { AddModelTierDto } from '../providers/dto';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';

/**
 * The door behind a session's `model_tier_add` (docs/model-tier-table-design.md §7.1): Admin's routes take no token,
 * so the daily new-model schedule writes here. It adds one row and nothing else, and only for a session whose owner is
 * an admin, read per request as AdminRoleGuard does.
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
export class RunnerModelTiersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tiers: AdminModelTiersService,
  ) {}

  @Post('model-tiers')
  async add(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Body() dto: AddModelTierDto,
  ) {
    const session = await this.session(runner, sessionHeader);
    if (session.owner.role !== 'ADMIN') {
      throw new ForbiddenException({
        code: 'MODEL_TIER_ADD_ADMIN_ONLY',
        message: 'model_tier_add is for a session whose owner is an admin of this server: nothing was added',
      });
    }
    return this.tiers.addBySchedule(session.scheduleRun?.scheduleId ?? session.id, dto);
  }

  /** The calling session, which must be one this runner hosts for its owner. */
  private async session(runner: Pick<Runner, 'id' | 'ownerId'>, header: string | undefined) {
    const named = header?.trim();
    if (!named) {
      throw new BadRequestException('missing session context: model_tier_add is called from a session, so this door needs X-Orbit-Session-Id');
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
          select: { id: true, owner: { select: { role: true } }, scheduleRun: { select: { scheduleId: true } } },
        })
      : null;
    if (!session) throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    return session;
  }
}
