import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Runner } from '@prisma/client';
import { CreateModelProviderDto, TestStoredProviderDto, UpdateModelProviderDto } from '../providers/dto';
import { ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';
import { ProviderPlanUsageService } from '../providers/plan-usage.service';
import { ProvidersService } from '../providers/providers.service';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { workspaceProviderView } from './workspace-providers';
import { AgentViewer, CALLER_SESSION_HEADER, sessionHosted } from '../auth/agent-viewer';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { seesAll, viewerFrom, type WorkReader } from '../auth/work-visibility';
import { type By, personBehindAgent } from '../accounts/team-audit';

/**
 * The provider slugs an agent may pass as `provider`, read by `orbit provider list` and the
 * `provider_list` MCP tool. Tenant scope is the runner's owner, exactly as the task routes have it.
 *
 * Deliberately NOT behind the orchestration gate the agent routes use: `provider` is a field of
 * task_create and task_update, which every agent reaches, so gating discovery would leave the
 * agents that can set a provider unable to find out which ones exist. It is also a read of the
 * caller's own configuration, and a keyless one — no API key, no endpoint (ProvidersService.listUsable).
 *
 * The writes (`orbit provider create|update|delete`, provider_create/update/delete) reach the same
 * rows the web's /providers/mine doors do: the runner owner's personal providers, never a shared one.
 * They are keyed by the slug the list shows, and answer with the row as that page reads it — the key
 * only ever as `hasApiKey`. Asking the owner first is the runner's part: from inside a session each
 * of them puts a confirmation card in front of the owner before it gets here (askBeforeCreate).
 *
 * `?workspace=` (a workspace of the runner owner's, by name or id) answers instead which provider × engine
 * that workspace's runner can run, judged as SubAgent routing judges it (workspaceProviderView): what an
 * agent reads before delegating to that workspace or opening a session on it. In a team that is judged on the logins of
 * whoever asked for the calling session, and on nobody's when the call names none.
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerProvidersController {
  constructor(
    private readonly providers: ProvidersService,
    private readonly prisma?: PrismaService,
    private readonly planUsage?: ProviderPlanUsageService,
  ) {}

  @Get('providers')
  async list(
    @CurrentRunner() runner: Runner,
    @Query('workspace') workspace?: string,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
    @Headers(CALLER_SESSION_HEADER) caller?: string,
  ) {
    const { ownerId } = runner;
    if (workspace === undefined) return this.providers.listUsable(ownerId);
    const personal = seesAll(viewerFrom(viewer));
    const hosted = sessionHosted(runner.id, caller);
    const asking = hosted && await this.prisma!.session.findFirst({ where: { ...hosted, ownerId }, select: { requestedById: true, provider: true } });
    return workspaceProviderView(this.prisma!, {
      ownerId, requestedById: personal ? ownerId : asking?.requestedById ?? null, workspace, planUsage: this.planUsage ?? null,
      onOrbitModels: asking?.provider === ORBIT_MODELS_PROVIDER_SLUG,
    });
  }

  @Post('providers')
  create(@CurrentRunner() runner: Runner, @Body() dto: CreateModelProviderDto, @Headers(CALLER_SESSION_HEADER) caller?: string) {
    return this.providers.create(runner.ownerId, dto, this.allowedBy(runner, caller, 'orbit_provider_create'));
  }

  @Patch('providers/:slug')
  async update(
    @CurrentRunner() runner: Runner, @Param('slug') slug: string, @Body() dto: UpdateModelProviderDto,
    @Headers(CALLER_SESSION_HEADER) caller?: string,
  ) {
    const id = await this.providers.idOfMine(runner.ownerId, slug);
    return this.providers.update(runner.ownerId, id, dto, this.allowedBy(runner, caller, 'orbit_provider_update'));
  }

  // An agent fixing a key tests it after its change (provider_test): the owner's own key by its slug,
  // turned off or not. A read of the endpoint's answer, with the key taken out of it; it changes
  // nothing, so it asks the owner nothing (docs/mocks/provider-connect-fix-with-agent).
  @Post('providers/:slug/test')
  async test(@CurrentRunner() runner: Runner, @Param('slug') slug: string, @Body() dto: TestStoredProviderDto) {
    return this.providers.testStored(runner.ownerId, await this.providers.idOfMine(runner.ownerId, slug), dto?.model);
  }

  @Delete('providers/:slug')
  async remove(@CurrentRunner() runner: Runner, @Param('slug') slug: string, @Headers(CALLER_SESSION_HEADER) caller?: string) {
    const id = await this.providers.idOfMine(runner.ownerId, slug);
    return this.providers.remove(runner.ownerId, id, this.allowedBy(runner, caller, 'orbit_provider_delete'));
  }

  /** Whose change this is in a team's audit log: the admin's who allowed it on the card. */
  private allowedBy(runner: Runner, caller: string | undefined, toolName: string): By {
    return () => personBehindAgent(this.prisma!, runner, caller, toolName);
  }
}
