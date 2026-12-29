import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { ManagedSandboxKind, Runner } from '@prisma/client';
import type { Request } from 'express';
import { ModuleRef } from '@nestjs/core';

import { AgentViewer } from '../auth/agent-viewer';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { viewerOf, type WorkReader } from '../auth/work-visibility';
import { PublicIdPipe } from '../common/public-id';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { CurrentRunner } from '../runner-api/current-runner.decorator';
import { RunnerAuthGuard } from '../runner-api/runner-auth.guard';
import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { actingSession } from '../wiki/wiki.controller';
import {
  SandboxControl,
  SandboxCreateDto,
  SandboxExposeDto,
  SandboxExtendDto,
  SandboxSeedEndDto,
  SandboxUnexposeDto,
  SandboxWakeDto,
  type AccountSandboxPage,
  type AccountSandboxView,
  type RunnerSandboxPage,
  type SandboxCaller,
  type SandboxEventView,
  type SandboxView,
} from './sandbox-control';
import type { SandboxPreviewView } from './sandbox-preview';
import { isTimeZone, type SandboxUsage, type SandboxUsageByKind } from './sandbox-usage';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * Answers 404 while sandboxes are off or unavailable in this process (docs/sandbox-design.md §3), as for a path the
 * apiserver does not have, before any credential is read.
 */
@Injectable()
export class SandboxesAvailableGuard implements CanActivate {
  constructor(private readonly control: SandboxControl) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.control.available) return true;
    const req = context.switchToHttp().getRequest<{ method?: string; url?: string }>();
    throw new NotFoundException(`Cannot ${req.method ?? 'GET'} ${(req.url ?? '').split('?')[0]}`);
  }
}

/**
 * The sandbox tools' and `orbit sandbox`'s door (§7.1, §7.2): the calling runner's credential, a managed runner's
 * instance headers included (RunnerAuthGuard). `X-Orbit-Session-Id`, when present, must name a live session of the
 * account that this runner hosts; absent, the call is the owner's own terminal (S17). The rules are SandboxControl's.
 *
 *   POST   /runner/sandboxes            create: { purpose, kind?, profile?, image?, cpu?, ttlMinutes?, seed? }, 202
 *   POST   /runner/sandboxes/:id/wake   wake: { ttlMinutes?, cpu? }, 202
 *   GET    /runner/sandboxes            list (legacy unbounded array for older runners)
 *   GET    /runner/sandboxes/page       paginated, filterable list: ?query=&state=&mine=&limit=&cursor=
 *   POST   /runner/sandboxes/:id/extend extend: { minutes }
 *   POST   /runner/sandboxes/:id/expose    an HTTPS preview of a port: { port, visibility? } (sandbox-preview.ts)
 *   POST   /runner/sandboxes/:id/unexpose  take it away: { port }
 *   POST   /runner/sandboxes/:id/stop   stop, 202
 *   DELETE /runner/sandboxes/:id        delete, 202
 *   POST   /runner/sandboxes/:id/seed/progress   the seed moved a byte (T16), 204
 *   POST   /runner/sandboxes/:id/seed/end        the seed ended: { failure: string | null } (T16)
 */
@UseGuards(SandboxesAvailableGuard, RunnerAuthGuard)
@Controller('runner/sandboxes')
@ReadsNeither()
export class RunnerSandboxController {
  constructor(private readonly control: SandboxControl, private readonly modules: ModuleRef) {}

  private sandboxCaller(runner: Runner, sessionHeader: string | undefined): SandboxCaller {
    return { accountId: runner.ownerId, runnerId: runner.id, sessionHeader };
  }

  @Post()
  @HttpCode(202)
  create(@CurrentRunner() runner: Runner, @Headers('x-orbit-session-id') session: string | undefined, @Body() dto: SandboxCreateDto): Promise<SandboxView> {
    return this.control.create(this.sandboxCaller(runner, session), dto);
  }

  @Get()
  list(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
  ): Promise<SandboxView[]> {
    return this.control.list(this.sandboxCaller(runner, session), viewer);
  }

  @Get('page')
  listPage(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('query') query?: string,
    @Query('state') state?: string,
    @Query('mine') mine?: string,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
  ): Promise<RunnerSandboxPage> {
    return this.control.listPage(this.sandboxCaller(runner, session), viewer, { cursor, limit, query, state, mine });
  }

  @Post(':id/wake')
  @HttpCode(202)
  wake(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SandboxWakeDto,
  ): Promise<SandboxView> {
    return this.control.wake(this.sandboxCaller(runner, session), id, dto);
  }

  @Post(':id/extend')
  @HttpCode(200)
  extend(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SandboxExtendDto,
  ): Promise<SandboxView> {
    return this.control.extend(this.sandboxCaller(runner, session), id, dto);
  }

  @Post(':id/expose')
  @HttpCode(200)
  async expose(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SandboxExposeDto,
  ): Promise<{ preview: SandboxPreviewView }> {
    const answer = await this.control.expose(this.sandboxCaller(runner, session), id, dto);
    if (dto.visibility === 'public' && answer.preview.pendingPublicApproval) {
      const requests = this.modules.get(OwnerRequestsService, { strict: false });
      await requests.requestPublicPreview(runner.ownerId, session!, answer.preview.id, dto.publicMinutes);
    }
    return answer;
  }

  @Post(':id/unexpose')
  @HttpCode(200)
  unexpose(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SandboxUnexposeDto,
  ): Promise<{ sandboxId: string; port: number; unexposed: true }> {
    return this.control.unexpose(this.sandboxCaller(runner, session), id, dto);
  }

  @Post(':id/stop')
  @HttpCode(202)
  stop(@CurrentRunner() runner: Runner, @Headers('x-orbit-session-id') session: string | undefined, @Param('id', PublicIdPipe) id: string): Promise<SandboxView> {
    return this.control.stop(this.sandboxCaller(runner, session), id);
  }

  @Delete(':id')
  @HttpCode(202)
  delete(@CurrentRunner() runner: Runner, @Headers('x-orbit-session-id') session: string | undefined, @Param('id', PublicIdPipe) id: string): Promise<SandboxView> {
    return this.control.delete(this.sandboxCaller(runner, session), id);
  }
  /** The SEEDING step's runner (sandbox_seed.go): only the session the sandbox runs for. No owner route: no session, no seed. */
  @Post(':id/seed/progress')
  @HttpCode(204)
  async seedProgress(@CurrentRunner() runner: Runner, @Headers('x-orbit-session-id') session: string | undefined, @Param('id', PublicIdPipe) id: string): Promise<void> {
    await this.control.seedProgress(this.sandboxCaller(runner, session), id);
  }

  @Post(':id/seed/end')
  @HttpCode(200)
  seedEnd(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') session: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SandboxSeedEndDto,
  ): Promise<SandboxView> {
    return this.control.seedEnded(this.sandboxCaller(runner, session), id, dto);
  }
}

/**
 * The same routes at the owner's web login (JwtAuthGuard): the owner's own hand, so no session is named and none is
 * read. A personal access token is refused (RUNNER_CONTROL, as for every runner write); another account's sandbox is 404.
 *
 * Settings → Sandboxes reads three more (docs/sandbox-design.md §9):
 *
 *   GET /sandboxes/account       every sandbox the account has had, a deleted one included, with its session's title
 *   GET /sandboxes/account/page  cursor-paginated account sandboxes (or `?scope=active` / `?month=YYYY-MM`) with total core-hours;
 *                                `?kind=` one type's alone, in the rows, their paging and the total
 *   GET /sandboxes/usage         the account's core-hours per month, per day and per sandbox; `?tz=` the reader's IANA
 *                                time zone, whose days and months these are (UTC without it); and `kinds`, the types of
 *                                sandbox this server has turned on, and `byKind`, each type's own months and days
 *   GET /sandboxes/:id/history   one sandbox's history, oldest first
 */
@UseGuards(SandboxesAvailableGuard, JwtAuthGuard)
@PatForbidden('RUNNER_CONTROL')
@Controller('sandboxes')
export class OwnerSandboxController {
  constructor(private readonly control: SandboxControl) {}

  private sandboxCaller(user: AuthUser, actorId?: string): SandboxCaller {
    return { accountId: user.ownerId, runnerId: null, actorId };
  }

  @Post()
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  create(@CurrentUser() user: AuthUser, @Body() dto: SandboxCreateDto): Promise<SandboxView> {
    return this.control.create({ ...this.sandboxCaller(user), actorId: user.actorId }, dto);
  }

  /** `?runsForSessionId=` narrows to the sandboxes that run for that session: the web session panel's read (§9). */
  @Get()
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser, @Query('runsForSessionId', PublicIdPipe) runsForSessionId?: string): Promise<SandboxView[]> {
    return this.control.list(this.sandboxCaller(user, user.actorId), viewerOf(user), runsForSessionId);
  }

  @Get('account')
  @Reads('actorId', 'ownerId')
  accountList(@CurrentUser() user: AuthUser): Promise<AccountSandboxView[]> {
    return this.control.accountList(this.sandboxCaller(user), viewerOf(user));
  }

  @Get('account/page')
  @Reads('actorId', 'ownerId')
  accountPage(
    @CurrentUser() user: AuthUser,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('scope') scope?: string,
    @Query('month') month?: string,
    @Query('kind') kind?: string,
  ): Promise<AccountSandboxPage> {
    return this.control.accountPage(this.sandboxCaller(user, user.actorId), viewerOf(user), { cursor, limit, scope, month, kind });
  }

  /** The team's allowance, which its members share, so all of it: core-hours by sandbox id, and no word of what each is for. */
  @Get('usage')
  @Reads('ownerId')
  async usage(@CurrentUser() user: AuthUser, @Query('tz') tz?: string): Promise<SandboxUsage & { kinds: ManagedSandboxKind[]; byKind: SandboxUsageByKind }> {
    if (tz !== undefined && tz !== '' && !isTimeZone(tz)) throw new BadRequestException('invalid tz');
    return this.control.ownerUsage(this.sandboxCaller(user), new Date(), tz || 'UTC');
  }

  @Get(':id/history')
  @Reads('ownerId')
  history(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<SandboxEventView[]> {
    return this.control.history(this.sandboxCaller(user), id);
  }

  @Post(':id/wake')
  @HttpCode(202)
  @Reads('actorId', 'ownerId')
  wake(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: SandboxWakeDto): Promise<SandboxView> {
    return this.control.wake({ ...this.sandboxCaller(user), actorId: user.actorId }, id, dto);
  }

  @Post(':id/extend')
  @HttpCode(200)
  @Reads('ownerId')
  extend(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: SandboxExtendDto): Promise<SandboxView> {
    return this.control.extend(this.sandboxCaller(user), id, dto);
  }

  @Post(':id/expose')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  expose(@CurrentUser() user: AuthUser, @Req() req: Request, @Param('id', PublicIdPipe) id: string, @Body() dto: SandboxExposeDto): Promise<{ preview: SandboxPreviewView }> {
    const ownerDirectPublic = dto.visibility === 'public';
    if (ownerDirectPublic && (user.credential?.kind !== 'LOGIN' || actingSession(req.headers) !== null)) {
      throw new ForbiddenException({
        code: 'PREVIEW_PUBLIC_OWNER_LOGIN_REQUIRED',
        message: 'Only the account owner, signed in without an acting session, can make this preview public.',
      });
    }
    return this.control.expose(this.sandboxCaller(user, user.actorId), id, dto, ownerDirectPublic);
  }

  @Post(':id/unexpose')
  @HttpCode(200)
  @Reads('ownerId')
  unexpose(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: SandboxUnexposeDto): Promise<{ sandboxId: string; port: number; unexposed: true }> {
    return this.control.unexpose(this.sandboxCaller(user), id, dto);
  }

  @Post(':id/stop')
  @HttpCode(202)
  @Reads('ownerId')
  stop(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<SandboxView> {
    return this.control.stop(this.sandboxCaller(user), id);
  }

  @Delete(':id')
  @HttpCode(202)
  @Reads('ownerId')
  delete(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<SandboxView> {
    return this.control.delete(this.sandboxCaller(user), id);
  }
}
