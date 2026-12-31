import { Controller, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import type { Runner } from '@prisma/client';

import { AgentViewer } from '../auth/agent-viewer';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import type { WorkViewer } from '../auth/work-visibility';
import { PublicIdPipe } from '../common/public-id';
import { LandingHoldService } from '../projects/landing-hold.service';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';

/**
 * The two things a project's coordinator may do about a hold (docs/landing-hold-design.md §5): ask the owner for one
 * (MCP `landing_hold_request`) and give its own back (MCP `landing_hold_release`). There is no door here that starts,
 * approves or extends one.
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerLandingHoldsController {
  constructor(private readonly holds: LandingHoldService) {}

  @Post('projects/:id/landings/:candidateId/hold/request')
  @HttpCode(200)
  request(
    @CurrentRunner() runner: Runner,
    @AgentViewer() viewer: WorkViewer,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
  ) {
    return this.holds.requestAsAgent({ ownerId: runner.ownerId, sessionId, viewer }, { projectId: id, candidateId });
  }

  @Post('landing-holds/:id/release')
  @HttpCode(200)
  release(
    @CurrentRunner() runner: Runner,
    @AgentViewer() viewer: WorkViewer,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    return this.holds.releaseAsAgent({ ownerId: runner.ownerId, sessionId, viewer }, id);
  }
}
