import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import type { ApprovalDecisionRequest } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { SessionsService } from './sessions.service';

/**
 * The approvals waiting on the person who asks, wherever in the account each was asked (docs/team-design.md §5, §7.3).
 * In a team a card may wait on somebody who does not see the conversation it is in: an admin for one about the team's own
 * resources, or the member in charge of what it lands in. They read it and answer it here, by its own id.
 */
@UseGuards(JwtAuthGuard)
@Controller('account/approvals')
export class WaitingApprovalsController {
  constructor(private readonly sessions: SessionsService) {}

  @PatForbidden('OWNER_INTERACTIVE')
  @Get()
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser) {
    return this.sessions.approvalsWaitingOn(user.ownerId, user.actorId);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':approvalId/decision')
  @Reads('actorId', 'ownerId')
  decide(@CurrentUser() user: AuthUser, @Param('approvalId', PublicIdPipe) approvalId: string, @Body() dto: ApprovalDecisionRequest) {
    return this.sessions.decideApprovalById(user.ownerId, approvalId, dto, user.credential, user.actorId);
  }
}
