import { Body, ConflictException, Controller, ForbiddenException, Headers, HttpCode, HttpStatus, Optional, Post, UseGuards } from '@nestjs/common';
import { Runner } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { MachineProtocol } from '../common/machine-protocol';
import { GithubWorkspaceService } from '../github/github-workspace.service';
import { PushAsMeService } from '../github/push-as-me.service';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentRunner } from './current-runner.decorator';
import { isRestrictedLandingOpenedBy } from './landing-mcp-allowlist.guard';
import { RunnerAuthGuard } from './runner-auth.guard';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

export const LANDING_SESSION_GIT_WRITE_FORBIDDEN = 'LANDING_SESSION_GIT_WRITE_FORBIDDEN';

/** POST /runner/git-credential (docs/github-workspace-design.md §5.4). */
export class RunnerGitCredentialDto {
  @IsUUID()
  workspaceId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  host!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(400)
  path!: string;

  /** docs/design/protected-branch-landing.md §5.2: the owner's own token, for one landing's target push. */
  @IsOptional() @IsIn(['PUSH_AS_ME'])
  purpose?: 'PUSH_AS_ME';

  @IsOptional() @IsUUID()
  jobId?: string;

  @IsOptional() @IsString() @Matches(/^[0-9]{1,18}$/)
  claimGeneration?: string;

  @IsOptional() @IsString() @MaxLength(64)
  leaseOwner?: string;

  @IsOptional() @IsUUID()
  sessionId?: string;

  /** Requested git credential scope (Agent-First Landing §9.2): write/push refused for POLICY_GATE and LANDING_VERIFIER. */
  @IsOptional() @IsIn(['READ', 'WRITE', 'PUSH'])
  scope?: 'READ' | 'WRITE' | 'PUSH';

  @IsOptional() @IsUUID()
  mergeOperationId?: string;
}

/**
 * The credential helper on the runner's own git commands asking for a GitHub workspace's token (§5.4, §7). Only the
 * runner the workspace is on is answered, for that workspace's repository on github.com, and the answer is never
 * logged: the token lives in GithubWorkspaceService's memory and in this response, and nowhere else. With
 * `purpose: 'PUSH_AS_ME'`, the owner's own token for one landing's push, under PushAsMeService's rules
 * (docs/design/protected-branch-landing.md §5.2); without it, unchanged.
 */
@UseGuards(RunnerAuthGuard)
// The runner's own protocol: the workspace id is the UUID the clone request named, and nothing here reaches an agent.
@MachineProtocol()
@Controller('runner/git-credential')
@ReadsNeither()
export class RunnerGitCredentialController {
  constructor(
    private readonly github: GithubWorkspaceService,
    @Optional() private readonly pushAsMe?: PushAsMeService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async credential(
    @CurrentRunner() runner: Runner,
    @Body() dto: RunnerGitCredentialDto,
    @Headers('x-orbit-session-id') sessionHeader?: string,
  ) {
    await this.refuseRestrictedLandingWriteCredential(runner, dto, sessionHeader);
    if (dto.purpose === 'PUSH_AS_ME') {
      if (!this.pushAsMe) throw new ConflictException({ code: 'PUSH_AS_ME_REFUSED', message: 'This Orbit cannot answer your GitHub token.' });
      return this.pushAsMe.ownerCredential(runner, dto);
    }
    return this.github.gitCredential(runner, { workspaceId: dto.workspaceId, host: dto.host, path: dto.path });
  }

  /**
   * Agent-First Landing §9.2: `POLICY_GATE` and `LANDING_VERIFIER` sessions are strictly read-only
   * and must never receive write/push or `PUSH_AS_ME` git credentials. Scoped to the runner's own sessions, a team's
   * on a runner added to it included, so another account's session id never leaks its `openedBy` role.
   */
  private async refuseRestrictedLandingWriteCredential(
    runner: Pick<Runner, 'id'>,
    dto: RunnerGitCredentialDto,
    sessionHeader: string | undefined,
  ): Promise<void> {
    if (!this.prisma) return;
    const rawSessionId = dto.sessionId?.trim() || sessionHeader?.trim();
    if (!rawSessionId) return;
    let sessionId: string;
    try {
      sessionId = toUuid(rawSessionId);
    } catch {
      return;
    }
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, assignedRunnerId: runner.id, deletedAt: null },
      select: { openedBy: true },
    });
    if (!session || !isRestrictedLandingOpenedBy(session.openedBy)) return;
    const isReadOnly =
      dto.scope === 'READ'
      && dto.purpose === undefined
      && dto.mergeOperationId === undefined;
    if (!isReadOnly) {
      throw new ForbiddenException({
        code: LANDING_SESSION_GIT_WRITE_FORBIDDEN,
        openedBy: session.openedBy,
        message: `${session.openedBy} sessions are read-only and may not request write or push git credentials.`,
      });
    }
  }
}
