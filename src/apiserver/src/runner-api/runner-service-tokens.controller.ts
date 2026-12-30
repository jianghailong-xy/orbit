import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { PublicIdPipe } from '../common/public-id';
import { Runner } from '@prisma/client';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { ServiceTokenAuthorizer } from './service-token.authorizer';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * `orbit token mint | list | revoke` — the narrow credentials a headless process runs on.
 *
 * Guarded by RunnerAuthGuard, so minting takes the MACHINE's credential and a service token can
 * never mint another: a leaked bridge token cannot renew itself past its TTL or widen its scope,
 * and revoking one never means re-registering the machine.
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner/service-tokens')
@ReadsNeither()
export class RunnerServiceTokensController {
  constructor(private readonly serviceTokens: ServiceTokenAuthorizer) {}

  @Post()
  mint(
    @CurrentRunner() runner: Runner,
    @Body(PublicIdPipe.forFields('workspaceId', 'agentId'))
    dto: {
      scopes?: string[];
      workspaceId?: string;
      /** @deprecated Pre-rename name, still sent by `orbit token mint --agent-id` on every shipped runner. */
      agentId?: string;
      label?: string;
      ttlSeconds?: number;
    },
  ) {
    const body = dto ?? {};
    return this.serviceTokens.mint(runner, { ...body, workspaceId: body.workspaceId ?? body.agentId });
  }

  @Get()
  list(@CurrentRunner() runner: Runner) {
    return this.serviceTokens.list(runner);
  }

  @Delete(':id')
  revoke(@CurrentRunner() runner: Runner, @Param('id', PublicIdPipe) id: string) {
    return this.serviceTokens.revoke(runner, id);
  }
}
