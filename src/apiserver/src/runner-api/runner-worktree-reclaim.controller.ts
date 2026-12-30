import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Query, UseGuards } from '@nestjs/common';
import type { Runner } from '@prisma/client';
import type { WorktreeReclaimAnswer } from '@orbit/shared';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PublicIdPipe } from '../common/public-id';
import { RunnersService } from '../runners/runners.service';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { RunnerOrchestrationAuthorizer } from './runner-orchestration-authorizer';

/** The owner-approved session door to the same runner-mediated reclaim as the person's route. */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerWorktreeReclaimController {
  constructor(
    private readonly runners: RunnersService,
    private readonly orchestration: RunnerOrchestrationAuthorizer,
  ) {}

  @Post('runners/:id/worktree-reclaim')
  async request(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: { includeIdle?: boolean },
  ): Promise<WorktreeReclaimAnswer> {
    await this.orchestration.assert(runner, sessionId, orchestrationToken);
    if (dto?.includeIdle !== undefined && typeof dto.includeIdle !== 'boolean') {
      throw new BadRequestException('includeIdle must be a boolean');
    }
    return this.runners.requestWorktreeReclaim(runner.ownerId, id, dto?.includeIdle === true);
  }

  @Get('runners/:id/worktree-reclaim')
  async read(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Query('operationId') operationId?: string,
  ): Promise<WorktreeReclaimAnswer> {
    await this.orchestration.assert(runner, sessionId, orchestrationToken);
    return this.runners.getWorktreeReclaim(runner.ownerId, id, operationId);
  }
}
