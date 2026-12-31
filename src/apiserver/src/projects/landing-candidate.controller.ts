import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type {
  ApproveLandingCandidateBody,
  DeclineOrCancelLandingCandidateBody,
  SubmitLandingCandidateBody,
} from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { LandingCandidateService } from './landing-candidate.service';
import { Reads } from '../auth/owner-actor-reads.decorator';

/**
 * Owner doors for Agent-First Landing candidates (docs/design/agent-first-landing.md §7.1, §7.3,
 * §9.3, §10.3).
 *
 * Separate controller from `ProjectsController` (matching `ProjectPromotionController`) so adding
 * these routes never disrupts `ProjectsController` constructor-token test harnesses.
 *
 * Every mutation door (`/approve`, `/decline`, `/clear-injection`, `/cancel`) is strictly `HUMAN_ONLY`:
 *   - `@PatForbidden('OWNER_INTERACTIVE')` refuses PATs and terminal credentials.
 *   - `X-Orbit-Session-Id` is read solely to refuse any acting agent session
 *     (`403 LANDING_CANDIDATE_OWNER_CHANNEL_ONLY`) before anything is read or written.
 */
@UseGuards(JwtAuthGuard)
@Controller('projects/:id/landings')
export class LandingCandidateController {
  constructor(private readonly candidates: LandingCandidateService) {}

  /** Observe landing candidates for a project, including read-derived `quiet`/`quietSeconds` (§7.3). */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get()
  @Reads('actorId', 'ownerId')
  list(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('candidateId', PublicIdPipe) candidateId?: string,
    @Query('state') state?: string,
    @Query('followLineage') followLineage?: string,
  ) {
    return this.candidates.listLandings({
      ownerId: user.ownerId,
      projectId: id,
      candidateId,
      state: state?.trim() || undefined,
      followLineage: followLineage === 'true' || followLineage === '1',
      personId: user.actorId,
    });
  }

  /** Submit 1 task or a batch of N staged tasks as a Landing Candidate targeting `upstreamRef` (§5.1, §10.3). */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Post('candidates')
  @HttpCode(201)
  @Reads('ownerId')
  submit(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
    @Body(PublicIdPipe.forFields('taskIds')) body: SubmitLandingCandidateBody,
  ) {
    return this.candidates.submitCandidate({
      ownerId: user.ownerId,
      projectId: id,
      caller: { kind: 'OWNER', actingSessionId: actingSessionId?.trim() },
      taskIds: body?.taskIds,
      commits: body?.commits,
      note: body?.note,
    });
  }

  /** Owner interactive approval with strict `{ candidateTreeSha, policyRevision }` CAS (M7, §9.3). */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':candidateId/approve')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
    @Body() body: ApproveLandingCandidateBody,
  ) {
    return this.candidates.approveCandidate({
      ownerId: user.ownerId,
      actorId: user.actorId,
      projectId: id,
      candidateId,
      actingSessionId,
      candidateTreeSha: body?.candidateTreeSha,
      policyRevision: body?.policyRevision,
    });
  }

  /** Owner interactive decline of an `AWAITING_OWNER` landing candidate (§9.3, §10.3). */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':candidateId/decline')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  decline(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
    @Body() body?: DeclineOrCancelLandingCandidateBody,
  ) {
    return this.candidates.declineCandidate({
      ownerId: user.ownerId,
      actorId: user.actorId,
      projectId: id,
      candidateId,
      actingSessionId,
      reason: body?.reason,
      reasonKind: body?.reasonKind,
    });
  }

  /**
   * "It's safe · let agents continue": the owner clears a flagged prompt injection on a candidate whose
   * checks did not all finish, handing it back to agents (docs/landing-agent-first-design.md §3.4, R3).
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':candidateId/clear-injection')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  clearInjection(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.candidates.clearInjection({
      ownerId: user.ownerId,
      actorId: user.actorId,
      projectId: id,
      candidateId,
      actingSessionId,
    });
  }

  /** Owner interactive cancel of a non-terminal landing candidate before the synchronous `PUSH` boundary (§7.2, §9.3). */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':candidateId/cancel')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
    @Body() body?: DeclineOrCancelLandingCandidateBody,
  ) {
    return this.candidates.cancelCandidateForOwner({
      ownerId: user.ownerId,
      actorId: user.actorId,
      projectId: id,
      candidateId,
      actingSessionId,
      reason: body?.reason,
    });
  }
}
