import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { toUuid } from '@orbit/shared';
import { PublicIdPipe } from '../common/public-id';
import { Workspace, Runner } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { WorkspaceMachinesService } from '../workspaces/workspace-machines.service';
import { CreateWorkspaceDto, UpdateWorkspaceDto } from '../workspaces/dto';
import { RealtimeService } from '../realtime/realtime.service';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { RunnerOrchestrationAuthorizer } from './runner-orchestration-authorizer';
import { namesWorkspaceCardField, requireWorkspaceWriteApproval } from './runner-workspace-approval';
import { legacyGithubMachine } from '../workspaces/workspace-machine';
import { worktreeNeedsGit } from '../workspaces/worktree-needs-git';
import { AgentViewer } from '../auth/agent-viewer';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import type { WorkReader } from '../auth/work-visibility';
import { personBehindAgent } from '../accounts/team-audit';
import { WORKSPACE_UPDATE_APPROVAL_TOOL_NAME } from '../sessions/workspace-write-card-values';

// The exact create contract shared by the runner HTTP route, MCP agent_create and
// `orbit agent create`. Keep this as one literal: runner-go's parity test reads it and compares all
// three surfaces, so adding a field to only one door fails the suite instead of silently shipping.
// Deliberately EXCLUDES enabled, and every other field a workspace must not control about itself
// or another workspace. (Orchestration is no workspace field at all: it is the account's own
// switch, written only through the owner's preferences — a user route no runner token reaches.)
// `sanitizeWorkspaceWrite` iterates this list, so it is also the HTTP route's actual whitelist rather
// than documentation beside a different implementation.
export const ORCHESTRATOR_WORKSPACE_CREATE_FIELDS = [
  'name',
  'description',
  'systemPrompt',
  'appendSystemPrompt',
  'workDir',
  'runnerId',
  'enableWorktree',
  'env',
  'defaultMergeTarget',
] as const;

// Fields that decide what an Agent's runs cost or where they may go: the owner's, through the workspace
// and preferences APIs (docs/subagent-design.md §7). Unlike the other fields this route leaves out, these
// are refused by name rather than dropped, so an agent that tries learns it cannot instead of reading
// a 200 as done.
export const HUMAN_ONLY_WORKSPACE_FIELDS = [
  'modelRouting',
  'modelRoutingOptimizeFor',
  'modelRoutingProviders',
  'subagentsEnabled',
  'subagentsMaxRunning',
  'workflowsEnabled',
  // docs/design/protected-branch-landing.md §12: only the owner, in a client, lends a workspace their GitHub identity.
  'landingMode',
  'schedulingMode',
] as const;

export type OrchestratorWorkspaceInput = {
  name?: string;
  description?: string;
  systemPrompt?: string;
  appendSystemPrompt?: string;
  workDir?: string;
  runnerId?: string;
  enableWorktree?: boolean;
  env?: Record<string, string>;
  defaultMergeTarget?: string;
};

type OrchestratorWorkspaceRecord = Pick<
  Workspace,
  | 'id'
  | 'name'
  | 'description'
  | 'workDir'
  | 'runnerId'
  | 'enableWorktree'
  | 'defaultMergeTarget'
> & {
  /** Derived, not stored: what this project last ran on (workspaces/workspace-provider.ts). */
  lastProvider?: string;
  runner?: { id: string; name: string; displayName: string | null } | null;
};

/**
 * Workspace management for in-session orchestrators, reached by the `orbit mcp` server with the
 * machine's runner token. Tenant scope is the runner's owner. Gated on the CALLING session
 * (X-Orbit-Session-Id) being allowed to orchestrate — the same guard as session_create — so an
 * account with Session orchestration off, or a direct token call without an orchestrating session,
 * is refused. What decides a workspace's next session is written only against the account owner's
 * card (runner-workspace-approval.ts).
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerAgentsController {
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly orchestration: RunnerOrchestrationAuthorizer,
    private readonly realtime: RealtimeService,
    private readonly prisma: PrismaService,
    private readonly machines: WorkspaceMachinesService = new WorkspaceMachinesService(prisma, realtime),
  ) {}

  // Both paths are live on purpose: `workspaces` is the name, `agents` is what every already-
  // shipped client (web build, TestFlight iOS/macOS, field runners) still calls. The alias goes
  // away once those have all rolled over; until then removing it is a hard break, not a cleanup.
  @Get(['workspaces', 'agents'])
  async listWorkspaces(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
  ) {
    await this.orchestration.assert(runner, sessionId, orchestrationToken);
    const workspaces = await this.workspaces.list(viewer);
    // Each workspace's session folders, so a caller can name one to session_move, empty ones included.
    const folders = await this.prisma.sessionFolder.findMany({
      where: { ownerId: runner.ownerId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, workspaceId: true, name: true },
    });
    return workspaces.map((workspace) => ({
      ...this.toOrchestrationView(workspace),
      folders: folders
        .filter((folder) => folder.workspaceId === workspace.id)
        .map(({ id, name }) => ({ id, name })),
    }));
  }

  @Post(['workspaces', 'agents'])
  async createWorkspace(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Body(PublicIdPipe.forFields('runnerId')) body: unknown,
  ) {
    const scope = await this.orchestration.assert(runner, sessionId, orchestrationToken);
    const sanitized = sanitizeWorkspaceWrite(body);
    if (!sanitized.name) throw new BadRequestException('name is required');
    await requireWorkspaceWriteApproval(this.prisma, scope, null, sanitized);
    // Bind to the calling runner by default so the new workspace can actually run sessions.
    const workspace = await this.workspaces.create(
      runner.ownerId,
      { ...sanitized, runnerId: sanitized.runnerId ?? runner.id } as CreateWorkspaceDto,
    );
    // Push it to the owner's control-plane stream so their workspace list shows it live instead of
    // only after a manual reload — the workspace-side mirror of TasksService's publishTaskChanged.
    // Scoped via the calling session, which assertOrchestrator returned as this owner's.
    // A brand-new workspace cannot yet be referenced by an existing Task row.
    this.realtime.publishWorkspaceChanged(scope, workspace.id, false);
    return this.toOrchestrationView(workspace);
  }

  @Patch(['workspaces/:id', 'agents/:id'])
  async updateWorkspace(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('runnerId')) body: unknown,
  ) {
    const scope = await this.orchestration.assert(runner, sessionId, orchestrationToken);
    const sanitized = sanitizeWorkspaceWrite(body);
    if (namesWorkspaceCardField(sanitized)) {
      // Another account's workspace is not found, card or no card, before anything is said about one.
      const current = await this.workspaces.editable(runner.ownerId, id);
      // Refused before the owner is asked to approve a write that would be refused anyway.
      await legacyGithubMachine(this.prisma, current, sanitized);
      const needsGit = worktreeNeedsGit(current, sanitized);
      if (needsGit) throw needsGit;
      await requireWorkspaceWriteApproval(this.prisma, scope, id, sanitized);
    }
    const workspace = await this.workspaces.update(runner.ownerId, id, sanitized as UpdateWorkspaceDto, { legacyRunnerDoor: true }, undefined,
      () => personBehindAgent(this.prisma, runner, scope, WORKSPACE_UPDATE_APPROVAL_TOOL_NAME));
    // Name/model/runner changes are rendered through Task.assignee, so existing rows may move.
    this.realtime.publishWorkspaceChanged(scope, id, true);
    return this.toOrchestrationView(workspace);
  }

  @Get('workspaces/:id/machines')
  async listMachines(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') token: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    await this.orchestration.assert(runner, sessionId, token);
    return (await this.machines.list(runner.ownerId, id)).map(withoutMachineEnv);
  }

  @Post('workspaces/:id/machines')
  async attachMachine(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') token: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('runnerId')) body: unknown,
  ) {
    const scope = await this.orchestration.assert(runner, sessionId, token);
    const write = sanitizeMachineWrite('attach', body);
    await this.workspaces.editable(runner.ownerId, id);
    await requireWorkspaceWriteApproval(this.prisma, scope, id, write);
    return withoutMachineEnv(await this.machines.attach(runner.ownerId, id, write));
  }

  @Patch('workspaces/:id/machines/:machineId')
  async updateMachine(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') token: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('machineId', PublicIdPipe) machineId: string,
    @Body(PublicIdPipe.forFields()) body: unknown,
  ) {
    const scope = await this.orchestration.assert(runner, sessionId, token);
    const write = sanitizeMachineWrite('update', body, machineId);
    await this.workspaces.editable(runner.ownerId, id);
    await requireWorkspaceWriteApproval(this.prisma, scope, id, write);
    return withoutMachineEnv(await this.machines.patch(runner.ownerId, id, machineId, write));
  }

  @Delete('workspaces/:id/machines/:machineId')
  async detachMachine(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') token: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('machineId', PublicIdPipe) machineId: string,
    @Body(PublicIdPipe.forFields()) body: unknown,
  ) {
    const scope = await this.orchestration.assert(runner, sessionId, token);
    const write = sanitizeMachineWrite('detach', body, machineId);
    await this.workspaces.editable(runner.ownerId, id);
    await requireWorkspaceWriteApproval(this.prisma, scope, id, write);
    return this.machines.detach(runner.ownerId, id, machineId);
  }

  @Post('workspaces/:id/machines/reorder')
  async reorderMachines(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') token: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('machineIds')) body: unknown,
  ) {
    await this.orchestration.assert(runner, sessionId, token);
    const input = workspaceBody(body);
    refuseHumanOnlyFields(input);
    if (!Array.isArray(input.machineIds) || input.machineIds.some(value => typeof value !== 'string' || !value.trim())) {
      throw new BadRequestException('machineIds must be an array of machine ids');
    }
    return (await this.machines.reorder(runner.ownerId, id, input.machineIds.map(value => machinePublicId(value, 'machineIds')))).map(withoutMachineEnv);
  }

  /** Never expose engine credentials or policy prompts to the model invoking MCP. */
  private toOrchestrationView(workspace: OrchestratorWorkspaceRecord) {
    return {
      id: workspace.id,
      name: workspace.name,
      description: workspace.description,
      lastProvider: workspace.lastProvider,
      workDir: workspace.workDir,
      runnerId: workspace.runnerId,
      enableWorktree: workspace.enableWorktree,
      defaultMergeTarget: workspace.defaultMergeTarget,
      ...(workspace.runner
        ? {
            runner: {
              id: workspace.runner.id,
              name: workspace.runner.name,
              displayName: workspace.runner.displayName,
            },
          }
        : {}),
    };
  }
}

/** Whitelist the caller's fields (drops `enabled` etc. a workspace must not control). The write
 *  and the owner's card about it both read a body through this, so they cannot read it two ways.
 *  This body is a plain type, not a DTO class, so the global ValidationPipe has no metatype
 *  to check — the free-form fields are validated here instead.
 *
 *  `runnerId` arrives already decoded: for that same reason `@IsPublicId` cannot reach it, so
 *  both routes bind `@Body(PublicIdPipe.forFields('runnerId'))`. The CLI and MCP hand back the
 *  base62 id this API gave them (`PublicIdInterceptor` — this controller is agent-facing, not
 *  machine protocol), and unconverted that string reached `prisma.runner.findFirst` as a bare
 *  P2023 500. */
export function sanitizeWorkspaceWrite(body: unknown): OrchestratorWorkspaceInput {
  const input = workspaceBody(body);
  refuseHumanOnlyFields(input);
  const sanitized: Record<string, unknown> = {};
  for (const field of ORCHESTRATOR_WORKSPACE_CREATE_FIELDS) {
    if (field === 'enableWorktree') {
      if (input[field] !== undefined && typeof input[field] !== 'boolean') {
        throw new BadRequestException(`${field} must be a boolean`);
      }
      if (input[field] !== undefined) sanitized[field] = input[field];
      continue;
    }
    if (field === 'env') {
      const env = normalizeEnv(input[field]);
      if (env !== undefined) sanitized[field] = env;
      continue;
    }
    const value = optionalString(input, field);
    if (field === 'name' && value !== undefined && value.length === 0) {
      throw new BadRequestException('name cannot be empty');
    }
    // The pipe above only decodes ids that are PRESENT — `""` and `"   "` fail its trim test,
    // so it skips them and they arrive here verbatim. Neither is a spelling of an id.
    if (field === 'runnerId' && value !== undefined && value.trim() === '') {
      throw new BadRequestException('invalid runnerId');
    }
    if (value !== undefined) sanitized[field] = value;
  }
  return sanitized as OrchestratorWorkspaceInput;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BadRequestException(`${key} must be a string`);
  return value;
}

/** The runner decodes `env` into a map[string]string, so a nested/non-string value would
 *  break every subsequent claim for that workspace. Reject it at the write instead. */
function normalizeEnv(env: unknown): Record<string, string> | undefined {
  if (env === undefined || env === null) return undefined;
  if (typeof env !== 'object' || Array.isArray(env)) {
    throw new BadRequestException('env must be an object of string values');
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env as Record<string, unknown>)) {
    if (typeof v !== 'string') throw new BadRequestException(`env.${k} must be a string`);
    out[k] = v;
  }
  return out;
}

type MachinePatch = Pick<OrchestratorWorkspaceInput, 'workDir' | 'env'>;
export type MachineWrite =
  | ({ machineAction: 'attach'; runnerId: string; folder?: string } & MachinePatch)
  | ({ machineAction: 'update'; machineId: string } & MachinePatch)
  | { machineAction: 'detach'; machineId: string };

export function sanitizeMachineWrite(action: 'attach', body: unknown): Extract<MachineWrite, { machineAction: 'attach' }>;
export function sanitizeMachineWrite(action: 'update', body: unknown, machineId: unknown): Extract<MachineWrite, { machineAction: 'update' }>;
export function sanitizeMachineWrite(action: 'detach', body: unknown, machineId: unknown): Extract<MachineWrite, { machineAction: 'detach' }>;
export function sanitizeMachineWrite(action: unknown, body: unknown, machineId: unknown): MachineWrite;
export function sanitizeMachineWrite(action: unknown, body: unknown, machineId?: unknown): MachineWrite {
  const input = workspaceBody(body === undefined ? {} : body);
  refuseHumanOnlyFields(input);
  if (action === 'detach') return { machineAction: action, machineId: machinePublicId(machineId, 'machineId') };
  const workDir = optionalString(input, 'workDir');
  const env = normalizeEnv(input.env);
  const fields = { ...(workDir === undefined ? {} : { workDir }), ...(env === undefined ? {} : { env }) };
  if (action === 'attach') {
    const folder = optionalString(input, 'folder');
    return { machineAction: action, runnerId: machinePublicId(input.runnerId, 'runnerId'), ...fields,
      ...(folder === undefined ? {} : { folder }) };
  }
  if (action === 'update') {
    if (workDir === undefined && env === undefined) throw new BadRequestException('Send workDir or env to update a machine');
    return { machineAction: action, machineId: machinePublicId(machineId, 'machineId'), ...fields };
  }
  throw new BadRequestException('Unknown machine action');
}

function machinePublicId(value: unknown, field: string): string {
  if (typeof value === 'string' && value.trim()) {
    try { return toUuid(value.trim()); } catch { /* report the field below */ }
  }
  throw new BadRequestException(`Invalid ${field}`);
}

function withoutMachineEnv<T extends { env: unknown }>({ env: _env, ...view }: T): Omit<T, 'env'> {
  return view;
}

function workspaceBody(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('workspace body must be an object');
  }
  return body as Record<string, unknown>;
}

function refuseHumanOnlyFields(input: Record<string, unknown>) {
  const humanOnly = HUMAN_ONLY_WORKSPACE_FIELDS.filter((field) => input[field] !== undefined);
  if (humanOnly.length > 0) {
    throw new BadRequestException({
      code: 'HUMAN_ONLY_WORKSPACE_FIELD',
      message: `${humanOnly.join(', ')} can only be set by the owner, in the Agent's settings`,
      fields: humanOnly,
    });
  }
}
