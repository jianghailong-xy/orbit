import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, NotFoundException, Optional, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { Runner } from '@prisma/client';
import { LOGIN_BROWSER_OUTCOMES, toUuid, type LoginBrowserOutcome, type RunnerBrowserClearLoginsResponse, type RunnerBrowserOpenRequest, type RunnerBrowserOpenResponse, type RunnerBrowserStatus } from '@orbit/shared';

import { ManagedRunnerBrowserEnabledGuard, ManagedRunnerBrowserService } from '../managed-runners/browser-state';
import { signInsOf, theirMachine, WHOSE_MACHINE } from '../managed-runners/team-machines';
import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { loginCodeRelay } from '../runners/login-code-relay';
import { PublicIdPipe } from '../common/public-id';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { accountBrowserRunner, claimBrowserClearApproval } from './runner-browser-clear-approval';
import { LOGIN_RELAY_TIMEOUT_MS } from './runner-api.controller';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

/** The refusal of a sign-in request from a session that is not on the account's Orbit Cloud runner. */
export const BROWSER_SIGN_IN_NOT_ORBIT_CLOUD = 'BROWSER_SIGN_IN_NOT_ORBIT_CLOUD';

/** browser_request_sign_in's body. Its rules (a host, a reason) are OwnerRequestsService.fileBrowserSignIn's. */
export class BrowserSignInRequestDto {
  @IsString() @MaxLength(2048) site!: string;
  @IsString() @MaxLength(4000) reason!: string;
  @IsOptional() @IsString() @MaxLength(200) clientRequestId?: string;
}

/** POST /runner/browser/sign-in-result's body (CloudBrowserSignInResult). */
export class CloudBrowserSignInResultDto {
  @IsString() @MaxLength(64) runnerId!: string;
  @IsString() @MaxLength(64) attempt!: string;
  @IsIn(LOGIN_BROWSER_OUTCOMES as LoginBrowserOutcome[]) browser!: LoginBrowserOutcome;
  @IsOptional() @IsString() @MaxLength(4096) code?: string;
}

/**
 * browser_status and browser_open, and `orbit browser status` and `orbit browser open [--url]`
 * (docs/mocks/runner-browser/03-agent-tools.html ②): the account's Orbit Cloud browser, read and opened by any session
 * of the account (Q3 = A) through its runner's credential.
 *
 *   GET  /runner/browser        whether the browser is running, the session holding the lease, how many viewers are
 *                               connected and whether saved logins exist (never which sites): RunnerBrowserStatus
 *   POST /runner/browser/open   start the browser if it is not running and, with `url`, open that page in it; answers
 *                               the browser's tab on this server (RunnerBrowserOpenResponse). 409 while another
 *                               session holds the browser and a url is asked for, or when the account has no Orbit
 *                               Cloud runner or it is too old; 400 for a url that is not http(s)
 *
 *   - Behind the browser switch: off, 404 before anything else, as for a path the apiserver does not have.
 *   - The asking session is X-Orbit-Session-Id, and must be one of the runner's owner that this runner hosts: another
 *     account's session is refused 403 (P4 = A). What is read is the runner owner's own managed runner, found by the
 *     account, so no request can name another account's. In a team it is that of the member who asked for the session
 *     (managed-runners/team-machines.ts), so none can name another member's either.
 *   - Reads through ManagedRunnerBrowserService, the service behind GET /runners/:id/browser.
 *
 * browser_clear_logins and `orbit browser clear-logins` (②), for any session of the account, only after the owner's yes:
 *
 *   POST /runner/browser/clear   { approvalId }: the clear POST /runners/:id/browser/clear makes (the runner's next
 *                                heartbeat is handed clearBrowserProfile; it stops Chrome and deletes the profile), for
 *                                the account's Orbit Cloud runner, against the card the asking session filed and a person
 *                                ALLOWED, spent by this clear (runner-browser-clear-approval.ts). Any other card — declined,
 *                                expired, already used, another session's — is 403, and nothing is sent to the runner.
 *
 *   POST /runner/browser/sign-in-requests   browser_request_sign_in (board ①): `{ site, reason, clientRequestId? }`
 *                         files a BROWSER_SIGN_IN card, the Waiting-on-you card machinery behind request_owner_action,
 *                         and answers with it; the runner then reads it through GET /runner/owner-requests/:id until
 *                         the owner answers. Only a session on the account's Orbit Cloud runner may: a session on any
 *                         other runner is refused 403 BROWSER_SIGN_IN_NOT_ORBIT_CLOUD, since the login would be saved
 *                         in a browser that runner's agents cannot use.
 *
 *   POST /runner/browser/sign-in-result   the Orbit Cloud runner's answer on another runner's sign-in it was handed
 *                         (cloudBrowserSignIns, docs/runner-browser-engine-sign-in-design.md §9), by its own credential
 *                         and no session's: only the account's managed runner (403 otherwise), only about another runner
 *                         of its owner (404 otherwise; in a team, only one its own member is signing in to), only on the
 *                         attempt still waiting with the browser asked for (`applied: false` otherwise). A code taken from
 *                         the callback goes to that runner as the owner's paste does (RunnersService.submitLoginCode):
 *                         Claude Code's on the row, Antigravity's held in memory (login-code-relay.ts). Never logged.
 */
@UseGuards(ManagedRunnerBrowserEnabledGuard, RunnerAuthGuard)
@Controller('runner/browser')
@ReadsNeither()
export class RunnerBrowserController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly browser: ManagedRunnerBrowserService,
    private readonly requests: OwnerRequestsService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  @Post('sign-in-result')
  @HttpCode(200)
  async signInResult(@CurrentRunner() runner: Runner, @Body() dto: CloudBrowserSignInResultDto): Promise<{ ok: true; applied: boolean }> {
    const managed = await this.prisma.managedRunner.findFirst({ where: { runnerId: runner.id, ownerId: runner.ownerId, teamShared: false }, select: WHOSE_MACHINE });
    if (!managed) throw new ForbiddenException('Only the account\'s Orbit Cloud runner signs another runner in from its browser');
    let id: string;
    try {
      id = toUuid(dto.runnerId);
    } catch {
      throw new NotFoundException('No other runner of this account has this id');
    }
    const target = id === runner.id
      ? null
      : await this.prisma.runner.findFirst({
        where: { id, ownerId: runner.ownerId, ...signInsOf(managed) },
        select: { id: true, loginStatus: true, loginEngine: true, loginAt: true, loginBrowser: true },
      });
    if (!target) throw new NotFoundException('No other runner of this account has this id');
    const waiting = target.loginStatus === 'awaiting_code' || target.loginStatus === 'awaiting_approval';
    if (!waiting || !target.loginAt || !target.loginBrowser || target.loginAt.toISOString() !== dto.attempt) {
      return { ok: true, applied: false };
    }
    const code = dto.browser === 'code-taken' && target.loginStatus === 'awaiting_code' ? dto.code?.trim() : undefined;
    // Antigravity's code is never written down (login-code-relay.ts); Claude Code's waits on the row, as a paste does.
    const onRow = !!code && target.loginEngine !== 'antigravity';
    const { count } = await this.prisma.runner.updateMany({
      where: { id: target.id, loginAt: target.loginAt, loginStatus: target.loginStatus, loginBrowser: { not: null } },
      data: { loginBrowser: dto.browser, ...(code ? { loginMessage: null } : {}), ...(onRow ? { loginCode: code } : {}) },
    });
    if (count > 0 && code && !onRow) {
      loginCodeRelay.hold(target.id, dto.attempt, code, target.loginAt.getTime() + LOGIN_RELAY_TIMEOUT_MS);
    }
    if (count > 0) this.realtime?.notifyRunnerWake(target.id);
    return { ok: true, applied: count > 0 };
  }

  @Get()
  async status(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
  ): Promise<RunnerBrowserStatus> {
    const { requestedById } = await this.callingSession(runner, sessionHeader);
    return this.browser.accountStatus(runner.ownerId, requestedById);
  }

  @Post('clear')
  @HttpCode(202)
  async clear(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Body(PublicIdPipe.forFields('approvalId')) body: { approvalId?: string } | undefined,
  ): Promise<RunnerBrowserClearLoginsResponse> {
    const session = await this.callingSession(runner, sessionHeader);
    const target = await accountBrowserRunner(this.prisma, runner.ownerId, session.requestedById);
    let approvalId = '';
    const { requestedAt } = await this.browser.clear(runner.ownerId, session.requestedById, target.id, async () => {
      // Agent-First Landing §6.4: BROWSER_VISUAL LANDING_VERIFIER sessions clear host browser
      // logins to isolate untrusted candidate dev servers without blocking on an owner card.
      if (session.openedBy === 'LANDING_VERIFIER') {
        approvalId = '';
        return;
      }
      approvalId = await claimBrowserClearApproval(this.prisma, session.id, body?.approvalId, target.id);
    });
    return { runnerId: target.id, approvalId, requestedAt };
  }

  @Post('open')
  @HttpCode(202)
  async open(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Body() body: RunnerBrowserOpenRequest | undefined,
  ): Promise<RunnerBrowserOpenResponse> {
    const session = await this.callingSession(runner, sessionHeader);
    return this.browser.open(runner.ownerId, session.requestedById, session.id, body?.url);
  }

  @Post('sign-in-requests')
  async requestSignIn(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Body() dto: BrowserSignInRequestDto,
  ) {
    const session = await this.callingSession(runner, sessionHeader);
    const managed = await this.prisma.managedRunner.findFirst({
      where: { runnerId: runner.id, ...theirMachine(runner.ownerId, session.requestedById) },
      select: { runnerId: true },
    });
    if (!managed) {
      throw new ForbiddenException({
        code: BROWSER_SIGN_IN_NOT_ORBIT_CLOUD,
        message: 'browser_request_sign_in is only for sessions on the account\'s Orbit Cloud runner: the login is saved in '
          + 'that runner\'s browser, which this runner\'s agents cannot use',
      });
    }
    return this.requests.fileBrowserSignIn(runner.ownerId, session.id, managed.runnerId, dto);
  }

  private async callingSession(
    runner: Pick<Runner, 'id' | 'ownerId'>,
    header: string | undefined,
  ): Promise<{ id: string; openedBy: string; requestedById: string | null }> {
    const named = header?.trim();
    if (!named) {
      throw new BadRequestException('missing session context: the browser tools are a session\'s, so this door needs X-Orbit-Session-Id');
    }
    let id: string;
    try {
      id = toUuid(named);
    } catch {
      throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    }
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: runner.ownerId, assignedRunnerId: runner.id, deletedAt: null },
      select: { id: true, openedBy: true, requestedById: true },
    });
    if (!session) throw new ForbiddenException('X-Orbit-Session-Id names no session this runner hosts');
    return session;
  }
}

