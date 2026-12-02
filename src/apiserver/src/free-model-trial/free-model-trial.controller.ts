import { BadRequestException, Controller, Get, NotFoundException, Query, UseGuards } from '@nestjs/common';
import { OPENCODE_FREE_DEFAULT_MODEL, OPENCODE_FREE_MODELS, type FreeModelTrialEligibility } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { freeModelTrialEligibility } from './free-model-trial';

/**
 * GET /api/free-model-trial?runnerId=…: whether a first message the owner sends on that runner may be offered
 * the OpenCode free-model card (freeModelTrialEligibility), with the models on offer. A runner that is not the
 * caller's answers 404, as one that names nothing does.
 */
@UseGuards(JwtAuthGuard)
@Controller('free-model-trial')
export class FreeModelTrialController {
  constructor(private readonly prisma: PrismaService) {}

  @PatScope('runners:read', { workspaceConfinable: false })
  @Get()
  async eligibility(
    @CurrentUser() user: AuthUser,
    @Query('runnerId', PublicIdPipe) runnerId?: string,
  ): Promise<FreeModelTrialEligibility> {
    if (!runnerId) throw new BadRequestException('runnerId is required');
    const answer = await freeModelTrialEligibility(this.prisma, user.userId, runnerId);
    if (!answer) throw new NotFoundException('runner not found');
    return {
      ...answer,
      // Consent is recorded once per account by the trial session-create task, which reads it here.
      consented: false,
      models: OPENCODE_FREE_MODELS.map((model) => ({ ...model })),
      defaultModel: OPENCODE_FREE_DEFAULT_MODEL,
    };
  }
}
