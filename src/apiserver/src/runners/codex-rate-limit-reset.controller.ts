import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type {
  CodexRateLimitResetOperations,
  CodexRateLimitResetOperationView,
  CreateCodexRateLimitResetResponse,
} from '@orbit/shared';
import type { Response } from 'express';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { CodexRateLimitResetService } from './codex-rate-limit-reset.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';

/**
 * Codex earned rate-limit reset, as the account owner's clients reach it
 * (docs/codex-rate-limit-reset-contract.md §6.1). Owner-scoped like every other `runners/:id` route:
 * a runner or an operation that is not the caller's is a 404. On a team's runner the credits are those of
 * the member whose login it is, so each member reads and spends their own (docs/team-design.md §6.2).
 *
 * No body leaving here carries the provider idempotency key. Every operation is rendered by
 * `codexResetOperationView`, which has no field for it, and a refusal names only a code and an id.
 */
@UseGuards(JwtAuthGuard)
@TeamRole('ADMIN')
@Controller('runners')
export class CodexRateLimitResetController {
  constructor(private readonly resets: CodexRateLimitResetService) {}

  /** 201 with the operation this confirmation created, 200 with the one it had already created. */
  @PatForbidden('RUNNER_CONTROL')
  @TeamRole('MEMBER')
  @Post(':id/codex-rate-limit-reset')
  @Reads('ownerId', 'actorId')
  async create(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('workspaceId')) body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CreateCodexRateLimitResetResponse> {
    // The pipe hands a blank id through untouched, and the contract's validator asks only for a
    // non-empty string — so "   " would otherwise reach the uuid column as a 500 rather than a 400.
    const workspaceId = (body as { workspaceId?: unknown } | null)?.workspaceId;
    if (typeof workspaceId === 'string' && workspaceId.trim() === '') {
      throw new BadRequestException('body.workspaceId must be a non-empty id');
    }
    const created = await this.resets.create(user.ownerId, id, body, user.actorId);
    if (created.replayed) res.status(HttpStatus.OK);
    return created;
  }

  @PatScope('runners:read', { workspaceConfinable: false })
  @Get(':id/codex-rate-limit-reset')
  @Reads('ownerId', 'actorId')
  list(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('accountFingerprint') accountFingerprint?: string,
  ): Promise<CodexRateLimitResetOperations> {
    return this.resets.operationsFor(user.ownerId, id, user.actorId, accountFingerprint);
  }

  // Either spelling of the operation id: a view names it by public id, a refusal by the stored UUID.
  @PatScope('runners:read', { workspaceConfinable: false })
  @Get(':id/codex-rate-limit-reset/:operationId')
  @Reads('ownerId', 'actorId')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('operationId', PublicIdPipe) operationId: string,
  ): Promise<CodexRateLimitResetOperationView> {
    return this.resets.operation(user.ownerId, id, operationId, user.actorId);
  }
}
