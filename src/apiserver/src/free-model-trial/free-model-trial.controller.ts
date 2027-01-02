import { BadRequestException, Controller, Get, NotFoundException, Query, UseGuards } from '@nestjs/common';
import { OPENCODE_FREE_DEFAULT_MODEL, OPENCODE_FREE_MODELS, type FreeModelTrialEligibility } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { machineIdFor, primaryAutoMachine } from '../workspaces/workspace-machine';
import { orbitModelsEligibility } from '../providers/orbit-models-offer';
import { freeModelTrialEligibility } from './free-model-trial';
import { Reads } from '../auth/owner-actor-reads.decorator';

/**
 * GET /api/free-model-trial?runnerId=…[&workspaceId=…]: whether a first message the owner sends on that runner, in
 * that workspace when one is named, may be offered the OpenCode free-model card (freeModelTrialEligibility), with the
 * models on offer and whether the account has accepted the trial already (then a trial session starts without the
 * card). With only a workspace, use its primary AUTO machine. If both are named, the runner must have an active
 * attachment to the workspace. A runner or workspace that is not the caller's answers 404. On a server with Orbit's own
 * models on, `orbitModels` says whether those are offered there, which comes first.
 */
@UseGuards(JwtAuthGuard)
@Controller('free-model-trial')
export class FreeModelTrialController {
  constructor(private readonly prisma: PrismaService) {}

  @PatScope('runners:read', { workspaceConfinable: false })
  @Get()
  @Reads('ownerId')
  async eligibility(
    @CurrentUser() user: AuthUser,
    @Query('runnerId', PublicIdPipe) runnerId?: string,
    @Query('workspaceId', PublicIdPipe) workspaceId?: string,
  ): Promise<FreeModelTrialEligibility> {
    const workspace = workspaceId
      ? await this.prisma.workspace.findFirst({
          where: { id: workspaceId, ownerId: user.ownerId, ...VISIBLE_WORKSPACE },
          select: { id: true, env: true },
        })
      : null;
    if (workspaceId && !workspace) throw new NotFoundException('workspace not found');
    if (workspace && runnerId && !(await machineIdFor(this.prisma, workspace.id, runnerId))) {
      throw new BadRequestException('the workspace is not on that runner');
    }
    const on = runnerId ?? (workspace ? (await primaryAutoMachine(this.prisma, workspace.id))?.runnerId : undefined);
    if (!on) throw new BadRequestException(workspace ? 'the workspace is bound to no runner' : 'runnerId is required');
    const [answer, account, orbitModels] = await Promise.all([
      freeModelTrialEligibility(this.prisma, user.ownerId, on, workspace ?? undefined),
      this.prisma.user.findUnique({ where: { id: user.ownerId }, select: { freeModelTrialConsentedAt: true } }),
      orbitModelsEligibility(this.prisma, user.ownerId, on, workspace ?? undefined),
    ]);
    if (!answer) throw new NotFoundException('runner not found');
    return {
      ...answer,
      consented: account?.freeModelTrialConsentedAt != null,
      models: OPENCODE_FREE_MODELS.map((model) => ({ ...model })),
      defaultModel: OPENCODE_FREE_DEFAULT_MODEL,
      ...(orbitModels ? { orbitModels } : {}),
    };
  }
}
