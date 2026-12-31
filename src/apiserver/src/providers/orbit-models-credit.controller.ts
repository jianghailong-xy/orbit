import { Controller, ForbiddenException, HttpCode, HttpStatus, NotFoundException, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { OrbitModelsCredit } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { withErrorKey } from '../common/human-error';
import { PrismaService } from '../prisma/prisma.service';
import { actingSession } from '../wiki/wiki.controller';
import { orbitModelsEnabled } from './orbit-models';
import { acceptOrbitModelsCredit } from './orbit-models-credit';

/** The free credit was asked for on a session's behalf. */
export const ORBIT_MODELS_OWNER_CHANNEL_ONLY = 'ORBIT_MODELS_OWNER_CHANNEL_ONLY';
/** The free credit was asked for in a team's account. */
export const ORBIT_MODELS_CREDIT_PERSONAL_ONLY = 'ORBIT_MODELS_CREDIT_PERSONAL_ONLY';

/**
 * What only an owner does about Orbit models, signed in: 403 for a session acting for them, and 404, like a route that does
 * not exist, with ORBIT_MODELS_ENABLED off.
 */
export function orbitModelsOwnerOnly(req: Request): void {
  if (!orbitModelsEnabled()) throw new NotFoundException(`Cannot ${req.method} ${req.originalUrl ?? req.url}`);
  if (actingSession(req.headers) !== null) {
    throw new ForbiddenException(withErrorKey({
      code: ORBIT_MODELS_OWNER_CHANNEL_ONLY,
      message: 'Only the account owner, signed in, can do this; a request on a session\'s behalf cannot.',
    }, 'server.errGuideOwnerChannel'));
  }
}

/**
 * POST /api/orbit-models/credit: the signed-in person accepts the free credit for Orbit models, once
 * (docs/orbit-models-design.md §6.1). Accepting again answers the same credit. It is the person's own act: no access token
 * (OWNER_INTERACTIVE) and no session acting for them. With ORBIT_MODELS_ENABLED off, answers 404 like a route that does
 * not exist.
 */
@UseGuards(JwtAuthGuard)
@Controller('orbit-models')
export class OrbitModelsCreditController {
  constructor(private readonly prisma: PrismaService) {}

  @PatForbidden('OWNER_INTERACTIVE')
  @Post('credit')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  async accept(@CurrentUser() user: AuthUser, @Req() req: Request): Promise<OrbitModelsCredit> {
    orbitModelsOwnerOnly(req);
    if (user.ownerId !== user.actorId) {
      throw new ForbiddenException({
        code: ORBIT_MODELS_CREDIT_PERSONAL_ONLY,
        message: 'The free credit is for a person\'s own account. A team gets none.',
      });
    }
    return acceptOrbitModelsCredit(this.prisma, user.actorId, new Date());
  }
}
