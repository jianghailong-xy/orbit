import { BadRequestException, Body, Controller, ForbiddenException, Headers, HttpCode, Post, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import type { Runner } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { SessionChatGroupService, type SessionChatGroup } from './session-chat-group.service';

export class MakeChatGroupDto {
  /** The group's name; the session's title without one. Cut to what the chat app takes. */
  @IsOptional() @IsString() @MaxLength(200) name?: string;
}

/**
 * `chat_group_create` and `orbit chat-group create`: a Feishu or DingTalk group that follows the asking session, as `/group`
 * makes one. The session is X-Orbit-Session-Id, one of the runner's owner that this runner hosts; whether its owner asked for
 * a group is SessionChatGroupService's to find out (403 CHAT_GROUP_NOT_ASKED).
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerChatGroupController {
  constructor(private readonly prisma: PrismaService, private readonly groups: SessionChatGroupService) {}

  @Post('chat-group')
  @HttpCode(200)
  async make(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Body() dto: MakeChatGroupDto,
  ): Promise<SessionChatGroup> {
    return this.groups.make(runner.ownerId, await this.callingSession(runner, sessionHeader), dto.name?.trim() || undefined);
  }

  private async callingSession(runner: Runner, header: string | undefined): Promise<string> {
    const named = header?.trim();
    if (!named) throw new BadRequestException('missing session context: a group is made for the session that asks, so this door needs X-Orbit-Session-Id');
    let id: string;
    try {
      id = toUuid(named);
    } catch {
      throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    }
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: runner.ownerId, assignedRunnerId: runner.id, deletedAt: null }, select: { id: true },
    });
    if (!session) throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    return session.id;
  }
}
