import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { Runner } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import { PublicIdPipe } from '../common/public-id';
import { FileOwnerRequestDto, ProposeSettingsDto, WithdrawOwnerRequestDto } from '../owner-requests/dto';
import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { askerInSession } from '../auth/work-people';
import { newSessionModelOf, SESSION_MODEL_COLUMNS } from '../dingtalk/dingtalk-session-model';
import { sessionModelView, settingsView } from '../owner-requests/settings-change';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentRunner } from './current-runner.decorator';
import { assertOwnerDirectSession } from './owner-direct-session';
import { RunnerAuthGuard } from './runner-auth.guard';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * A session asking its owner to act: file a request, read it back, withdraw it.
 *
 * Any session this runner hosts may file one — not only a project's coordinator, which is what
 * sets this apart from `POST /runner/projects/:id/owner-questions`. No orchestration credential:
 * a request grants nothing and starts nothing; it puts a card in front of the owner, and the
 * owner decides. The session is X-Orbit-Session-Id, checked to be one this runner hosts.
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerOwnerRequestsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly requests: OwnerRequestsService,
  ) {}

  @Post('owner-requests')
  async file(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Body() dto: FileOwnerRequestDto,
  ) {
    const sessionId = await this.callingSession(runner, sessionHeader);
    return this.requests.file(runner.ownerId, sessionId, dto);
  }

  /**
   * A session proposes a change to its owner's Settings (docs/settings-from-conversation-design.md §5.1): a
   * SETTINGS_CHANGE card the owner approves. Writes no preference; refuses, filing nothing, what only the owner may
   * change (403 SETTING_OWNER_ONLY), what is already set (409 SETTINGS_ALREADY_SET) and what the owner declined from
   * this session (409 SETTINGS_CHANGE_DECLINED).
   */
  @Post('settings-proposals')
  async proposeSettings(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Body() dto: ProposeSettingsDto,
  ) {
    const sessionId = await this.callingSession(runner, sessionHeader);
    await assertOwnerDirectSession(this.prisma, runner.ownerId, sessionId);
    return this.requests.proposeSettings(runner.ownerId, sessionId, dto);
  }

  /**
   * The owner's preferences a session may propose a change to (docs/settings-from-conversation-design.md §7,
   * `settings_get`): each key's value in force, its tier, and the title and page of its Settings row. Reads only.
   */
  @Get('settings')
  async settings(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
  ) {
    const sessionId = await this.callingSession(runner, sessionHeader);
    await assertOwnerDirectSession(this.prisma, runner.ownerId, sessionId);
    const user = await this.prisma.user.findUnique({ where: { id: runner.ownerId }, select: { preferences: true } });
    const app = await this.prisma.dingTalkApp.findUnique({ where: { ownerId: runner.ownerId }, select: SESSION_MODEL_COLUMNS });
    const bot = app ? [sessionModelView(newSessionModelOf(app))] : [];
    if (user) return { settings: [...settingsView((user.preferences ?? {}) as Record<string, unknown>), ...bot] };
    const personId = await askerInSession(this.prisma, sessionId);
    const member = personId && await this.prisma.accountMember.findFirst({
      where: { accountId: runner.ownerId, userId: personId, removedAt: null },
      select: { newWorkVisibility: true, user: { select: { preferences: true } }, account: { select: { preferences: true } } },
    });
    if (!member) throw new ForbiddenException('This session has no member whose settings it can read');
    return { settings: [
      ...settingsView(member.user.preferences as Record<string, unknown>).filter((row) => row.scope === 'person'),
      ...settingsView(member.account.preferences as Record<string, unknown>).filter((row) => row.scope === 'account'),
      { key: 'newWorkVisibility', scope: 'person', tier: 2, value: member.newWorkVisibility, title: 'Visibility of new work', path: '/settings/team', link: null },
      ...bot,
    ] };
  }

  @Get('owner-requests/:id')
  get(@CurrentRunner() runner: Runner, @Param('id', PublicIdPipe) id: string) {
    return this.requests.get(runner.ownerId, id);
  }

  @Post('owner-requests/:id/withdraw')
  @HttpCode(HttpStatus.OK)
  async withdraw(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: WithdrawOwnerRequestDto,
  ) {
    const sessionId = await this.callingSession(runner, sessionHeader);
    return this.requests.withdraw(runner.ownerId, sessionId, id, dto.reason);
  }

  private async callingSession(runner: Pick<Runner, 'id' | 'ownerId'>, header: string | undefined): Promise<string> {
    const named = header?.trim();
    if (!named) {
      throw new BadRequestException('missing session context: an owner request or a settings proposal is filed by a session, and the settings it reads are those of its owner, so this door needs X-Orbit-Session-Id');
    }
    let id: string;
    try {
      id = toUuid(named);
    } catch {
      throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    }
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: runner.ownerId, assignedRunnerId: runner.id, deletedAt: null },
      select: { id: true },
    });
    if (!session) throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    return session.id;
  }
}
