import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import type { ExtendLandingHoldBody, MergeFirstBody, TakeLandingHoldBody } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { TeamRole } from '../auth/team-role';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { LandingHoldService } from './landing-hold.service';

/**
 * A person's doors to a hold (docs/design/parallel-landing-queue.md §3.12.6). Starting, approving, declining and
 * extending one, and letting an item go in first, are the owner's, or in a team an ADMIN's or OWNER's: never a token's, nor a request's that acts for a
 * session. An agent has its own two doors (runner-api/runner-landing-holds.controller.ts).
 */
@UseGuards(JwtAuthGuard)
@Controller()
export class LandingHoldController {
  constructor(private readonly holds: LandingHoldService) {}

  /** Ask for a hold: in a team, whoever is in charge of the project. */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Post('projects/:id/landings/:candidateId/hold/request')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  request(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.holds.request(user, { projectId: id, candidateId, actingSessionId });
  }

  /** Hold the branch for this landing without a request, or on the one there is. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('ADMIN')
  @Post('projects/:id/landings/:candidateId/hold')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  start(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
    @Body() body?: TakeLandingHoldBody,
  ) {
    return this.holds.start(user, { projectId: id, candidateId, limitMinutes: body?.limitMinutes, actingSessionId });
  }

  /** Requests and holds, newest first. `state=REQUESTED` is what waits for the approver. */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get('landing-holds')
  @Reads('actorId', 'ownerId')
  list(
    @CurrentUser() user: AuthUser,
    @Query('projectId', PublicIdPipe) projectId?: string,
    @Query('state') state?: string,
  ) {
    return this.holds.list(user, { projectId, state });
  }

  /** One hold and everything in its line, in order. */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get('landing-holds/:id')
  @Reads('actorId', 'ownerId')
  read(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.holds.read(user, id);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('ADMIN')
  @Post('landing-holds/:id/approve')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
    @Body() body?: TakeLandingHoldBody,
  ) {
    return this.holds.approve(user, { holdId: id, limitMinutes: body?.limitMinutes, actingSessionId });
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('ADMIN')
  @Post('landing-holds/:id/decline')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  decline(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.holds.decline(user, { holdId: id, actingSessionId });
  }

  /** Add time to a hold: 30 minutes unless the body says otherwise. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('ADMIN')
  @Post('landing-holds/:id/extend')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  extend(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
    @Body() body?: ExtendLandingHoldBody,
  ) {
    return this.holds.extend(user, { holdId: id, minutes: body?.minutes, actingSessionId });
  }

  /** Merge now: let one ready item go in while the hold goes on. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('ADMIN')
  @Post('landing-holds/:id/merge-first')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  mergeFirst(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
    @Body(PublicIdPipe.forFields('id')) body?: Partial<MergeFirstBody>,
  ) {
    return this.holds.mergeFirst(user, { holdId: id, kind: body?.kind, id: body?.id, extendMinutes: body?.extendMinutes, actingSessionId });
  }

  /** Give the branch back early: an approver, or whoever is in charge of the project that holds it. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('landing-holds/:id/release')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  release(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.holds.release(user, { holdId: id, actingSessionId });
  }
}
