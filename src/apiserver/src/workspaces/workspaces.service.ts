import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, ProjectIdentitySource, ProjectStatus } from '@prisma/client';
import { newFolderPath, MAIN_CHECKOUT_GIT_CAPABILITY, type WorkspacePermissionRuleInfo } from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import {
  resolveSessionMachineStart, resolveWorkspaceMachineStart, type SessionStartInput,
} from '../sessions/session-machine-start';
import { accountDefaultPermissionMode } from '../common/permission-mode';
import type { AccountWorkspace } from '../providers/plan-usage-accounts';
import { loginsFor, RUNNER_LOGINS } from '../providers/runner-logins';
import { viewerFrom, type WorkReader } from '../auth/work-visibility';
import { lastProviderByWorkspace, withProviderSeed } from './workspace-provider';
import { VISIBLE_WORKSPACE, visibleWorkspaceSql } from './visible-workspace';
import { lastActiveByWorkspace, workspaceSessionCount } from './workspace-usage';
import { legacyGithubMachine, mirrorOntoWorkspace, multiMachineReads, primaryAutoMachine, reconcileMachineFromWorkspace } from './workspace-machine';
import { antigravityState, hasGeminiEnvKey } from '../common/antigravity-readiness';
import { usedRunnerEngines } from '../common/runner-engines';
import {
  isBlockingRepoState,
  readRunnerRepoHealth,
  repoHealthForWorkspace,
} from '../common/runner-repo-health';
import { MODEL_ROUTING_ENGINES } from '../tasks/model-routing';
import { CreateWorkspaceDto, ResolveWorkspaceMachineDto, UpdateWorkspaceDto } from './dto';
import { movesWorkDir, repoUrlNeedsGit } from './repo-url-needs-git';
import { worktreeNeedsGit } from './worktree-needs-git';
import { cloneRootOn, isNewFolderName, newFolderWorkDirOn, readGithub, type NewWorkspaceTarget } from '../sessions/new-workspace';
import { activeMachines, machineView, requireMultiMachine } from './workspace-machines.service';
import { demandAnswer, MANAGED_RUNNER_DEMAND, type ManagedRunnerDemand } from '../managed-runners/managed-runner-demand';
import { MANAGED_RUNNER_GATE, type ManagedRunnerGate } from '../managed-runners/managed-runner-gate';
import { canEnsureOwnCloudMachine, isSeatedMember, theirMachine } from '../managed-runners/team-machines';
import { runnersIn } from '../runners/added-runner';
import { RUNNER_BEATS, runnerIsOnline } from '../runners/runner-presence';
import { workspaceLandingView } from '../projects/pull-request-landing';
import { githubConnected } from '../github/landing-person';
import { GithubInstallationGrants, installationReviewUrl, pullRequestPermissionsPending } from '../github/github-installation-grants';
import { type By, recordForTeam } from '../accounts/team-audit';

type PlacementWorkspace = AccountWorkspace & {
  id: string;
  enabled: boolean;
  runnerId: string | null;
  machines: { id: string; runnerId: string }[];
};

/** The engines a list names, each once and in the order the router weighs them. Absent stays absent:
 *  a patch that says nothing about the list leaves it as it is. */
function modelRoutingEngines(engines: string[] | undefined): string[] | undefined {
  return engines && MODEL_ROUTING_ENGINES.filter((engine) => engines.includes(engine));
}

@Injectable()
export class WorkspacesService {
  private readonly logger = new Logger(WorkspacesService.name);

  constructor(
    private readonly prisma: PrismaService,
    // Placement reads use its provider dependencies, and remove uses it to end conversations. Defaulted
    // so the specs that construct this service by hand to exercise another path do not each have to
    // stub a session service they never reach; Nest injects the real one by type, not by position.
    private readonly sessions: SessionsService = undefined as unknown as SessionsService,
    /**
     * Told when a workspace's directory or machine changes, or a clean-up of its checkout is asked for: the
     * runner's heartbeat hands both over (agentDirs, repoCleanupRequest), and over the runner link it reconciles in
     * full only when told something changed (RealtimeService.markRunnerChanged). Optional, like `sessions`, for the
     * specs that build this service by hand.
     */
    @Optional() private readonly realtime?: RealtimeService,
    /** What each installation granted, for the Landing section's "has not accepted the new permissions" notice (§10). */
    @Optional() private readonly grants?: GithubInstallationGrants,
    @Optional() @Inject(MANAGED_RUNNER_DEMAND) private readonly demand?: ManagedRunnerDemand,
    @Optional() @Inject(MANAGED_RUNNER_GATE) private readonly managedGate?: ManagedRunnerGate,
  ) {}

  /** Resolve each machine on the server so changing the chosen runner never guesses at credentials: whether a session of
   *  `person`'s would be signed in there. */
  private async withAntigravityKeys<T extends { env?: unknown }>(ownerId: string, workspaces: T[], person: string) {
    const runners = (await this.prisma.runner.findMany({
      where: runnersIn(ownerId),
      select: { id: true, engines: true, defaultRemoved: true, ...RUNNER_LOGINS },
    })).map((runner) => loginsFor(runner, { ownerId, requestedById: person }));
    // Read as the runner list reads them: a Default removed from Orbit is no credential Orbit runs on.
    const runnerKeys = runners.map(({ id, engines, defaultRemoved }) => [
      id,
      antigravityState({ engines: usedRunnerEngines({ engines, accountNames: null, defaultRemoved }) }).envKeyAvailable,
    ] as const);
    return workspaces.map((workspace) => ({
      ...workspace,
      antigravityKeyAvailableByRunner: Object.fromEntries(
        runnerKeys.map(([id, available]) => [id, hasGeminiEnvKey(workspace.env) || available]),
      ),
    }));
  }

  /**
   * A workspace may only be pinned to a runner the same owner controls. Without
   * this, a user could point their own workspace at another tenant's runner and
   * route tasks there (cross-tenant execution via the workspace-routing path).
   */
  private async assertOwnedRunner(ownerId: string, runnerId?: string): Promise<void> {
    if (!runnerId) return;
    const runner = await this.prisma.runner.findFirst({
      where: { id: runnerId, ownerId },
      select: { id: true },
    });
    if (!runner) throw new ForbiddenException('runner not found');
  }

  /** Where `newFolder` puts the workspace: under its runner's reposRoot, as POST /sessions `newWorkspace` does. */
  private async newFolderOn(ownerId: string, dto: CreateWorkspaceDto, runnerId = dto.runnerId): Promise<string> {
    if (!runnerId) throw new BadRequestException('newFolder needs runnerId: the machine it is made on');
    if (dto.workDir !== undefined) throw new BadRequestException('Send one of workDir and newFolder');
    if (!isNewFolderName(dto.newFolder)) {
      throw new BadRequestException(
        'newFolder must be one folder name of 1 to 64 letters, digits, ".", "_" or "-", other than "." and ".."',
      );
    }
    const runner = await this.prisma.runner.findFirstOrThrow({
      where: { id: runnerId, ownerId },
      select: { reposRoot: true, capabilities: true, capabilitiesReportedAt: true, managedRunner: { select: { id: true } }, status: true, ...RUNNER_BEATS },
    });
    return newFolderWorkDirOn(runner, dto.newFolder);
  }

  /** Where `github` puts the workspace and what it clones (docs/mocks/github-workspace board 04): read, and refused, as
   *  POST /sessions `newWorkspace.github` is (SessionsService.githubWorkspaceFor). */
  private async githubTargets(ownerId: string, dto: CreateWorkspaceDto, ids: string[], personId: string): Promise<NewWorkspaceTarget[]> {
    if (dto.workDir !== undefined || dto.newFolder !== undefined) {
      throw new BadRequestException('Send one of workDir, newFolder and github');
    }
    const ask = readGithub(dto.github, 'github');
    const runners = await Promise.all(ids.map(id => this.prisma.runner.findFirstOrThrow({
      where: { id, ownerId },
      select: { id: true, reposRoot: true, capabilities: true, capabilitiesReportedAt: true, managedRunner: { select: { id: true } }, status: true, ...RUNNER_BEATS },
    })));
    // Resolve the repository once under the GitHub grant of the person asking. Every checkout uses that same repo and ref.
    const first = await this.sessions.githubWorkspaceFor(ownerId, runners[0], ask, personId);
    return [first, ...runners.slice(1).map(runner => {
      const root = cloneRootOn(runner);
      return { ...first, runnerId: runner.id, workDir: newFolderPath(root, first.name) };
    })];
  }

  /** `personId`: who is asking, whose GitHub connection a repository is picked with. */
  async create(ownerId: string, dto: CreateWorkspaceDto, personId = ownerId) {
    await this.assertOwnedRunner(ownerId, dto.targetRunnerId);
    if (dto.source && (dto.source === 'GITHUB') !== (dto.github !== undefined)) throw new BadRequestException('source and github disagree');
    if (dto.source === 'MACHINE' && !dto.runnerId) throw new BadRequestException('Machine workspaces need a runnerId');
    if (dto.runnerIds && (!dto.github || !dto.runnerIds.length || dto.runnerId)) throw new BadRequestException('Use runnerIds only for GitHub, in place of runnerId');
    if (dto.runnerIds && new Set(dto.runnerIds).size !== dto.runnerIds.length) {
      throw new ConflictException({ code: 'MACHINE_ALREADY_ATTACHED', message: 'Each runner may be selected once.' });
    }
    if ((dto.runnerIds?.length ?? 0) > 1) requireMultiMachine();
    let ids = dto.runnerIds ?? (dto.runnerId ? [dto.runnerId] : []);
    if ((dto.github || dto.newFolder !== undefined) && !ids.length) {
      // Of a team's Cloud Machines: the asker's own first, else the shared Team Cloud Machine (never for a viewer).
      const allowTeamShared = ownerId !== personId && await isSeatedMember(this.prisma, ownerId, personId);
      const runners = await this.prisma.runner.findMany({
        where: {
          ownerId,
          OR: [
            ...(dto.github ? [{ managedRunner: null }] : []),
            { managedRunner: theirMachine(ownerId, personId) },
            ...(allowTeamShared ? [{ managedRunner: { ownerId, teamShared: true } }] : []),
          ],
        },
        orderBy: { id: 'asc' },
        select: { id: true, status: true, managedRunner: true, ...RUNNER_BEATS },
      });
      const selected =
        runners.find(r => r.managedRunner && !r.managedRunner.teamShared && demandAnswer(r.managedRunner).comingBack)
        ?? runners.find(r => r.managedRunner && r.managedRunner.teamShared && demandAnswer(r.managedRunner).comingBack)
        ?? (dto.github ? runners.find(r => !r.managedRunner && runnerIsOnline(r)) : undefined);
      if (selected) ids = [selected.id];
      else if (dto.github) throw new BadRequestException('github needs runnerId: no available machine');
    }
    for (const id of ids) await this.assertOwnedRunner(ownerId, id);
    const clones = dto.github ? await this.githubTargets(ownerId, dto, ids, personId) : [];
    const cloned = clones[0];
    const name = dto.name ?? cloned?.clone?.repoUrl.split('/').pop()?.replace(/\.git$/, '');
    if (!name) throw new BadRequestException('Workspace name is required');
    const workDir = cloned ? cloned.workDir : dto.newFolder === undefined ? dto.workDir : await this.newFolderOn(ownerId, dto, ids[0]);
    // The workspace and its first machine row, which the legacy runner/workDir/clone columns mirror (§3.3), in one
    // transaction.
    const workspace = await withTransactionRetry(this.prisma, async (tx) => {
      const made = await tx.workspace.create({
        data: {
          ownerId,
          name,
          description: dto.description,
          // Runtime defaults are reported through the bound Runner. Keep the nullable column only for
          // old-client reads of workspaces created before migration 0079; never seed it from dto.model.
          model: null,
          appendSystemPrompt: dto.appendSystemPrompt,
          systemPrompt: dto.systemPrompt,
          disallowedTools: (dto.disallowedTools ?? []) as Prisma.InputJsonValue,
          providerFallbacks: (dto.providerFallbacks ?? []) as unknown as Prisma.InputJsonValue,
          canCreateTasks: dto.canCreateTasks ?? false,
          canDelegate: dto.canDelegate ?? false,
          maxConcurrentTasks: dto.maxConcurrentTasks,
          effort: dto.effort,
          targetRunnerId: dto.targetRunnerId,
          targetLabels: dto.targetLabels ?? [],
          runnerId: ids[0],
          workDir,
          autoCreateWorkDir: dto.newFolder !== undefined,
          // Stored exactly as stated. The one reader — `project-integration-line.ts` — normalizes it
          // itself (canonicalRepoUrl), so nothing here has to agree with that function's shape.
          repoUrl: dto.repoUrl,
          env: (dto.env ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          // Stored as stated, `default` included: NULL is Automatic — a new session starts on the runner's
          // account whose quota resets soonest (automaticAccount) — and `default` pins its sessions to Default.
          codexAccount: dto.codexAccount ?? null,
          claudeAccount: dto.claudeAccount ?? null,
          antigravityAccount: dto.antigravityAccount ?? null,
          kimiAccount: dto.kimiAccount ?? null,
          cursorAccount: dto.cursorAccount ?? null,
          enabled: dto.enabled ?? true,
          autoInitGit: dto.autoInitGit ?? false,
          // A clone from GitHub runs each session on its own branch, which landing back to the repository needs, as
          // POST /sessions makes one.
          enableWorktree: dto.enableWorktree ?? !!cloned,
          defaultMergeTarget: dto.defaultMergeTarget,
          modelRouting: dto.modelRouting ?? false,
          modelRoutingOptimizeFor: dto.modelRoutingOptimizeFor ?? 'cost',
          modelRoutingProviders: modelRoutingEngines(dto.modelRoutingProviders) ?? [],
          subagentsEnabled: dto.subagentsEnabled ?? true,
          workflowsEnabled: dto.workflowsEnabled ?? true,
          // A clone (§5.3): its repository and PENDING, which the runner's next reconcile asks it to clone, and which
          // holds the workspace's sessions until it is READY.
          ...(cloned?.clone ? { ...cloned.clone, source: 'GITHUB' as const, cloneState: 'PENDING' as const } : {}),
        },
      });
      await reconcileMachineFromWorkspace(tx, made.id);
      for (const [index, target] of clones.slice(1).entries()) {
        await tx.workspaceMachine.create({ data: { workspaceId: made.id, ownerId, runnerId: target.runnerId,
          position: index + 1, workDir: target.workDir, cloneState: 'PENDING' } });
      }
      return made;
    }, loggedRetry(this.logger, 'workspaces.create'));
    for (const target of clones) await this.demand?.requested(target.runnerId, 'owner');
    for (const target of clones.slice(1)) this.realtime?.markRunnerChanged(target.runnerId);
    if (workspace.workDir && workspace.runnerId) this.realtime?.markRunnerChanged(workspace.runnerId);
    // Brand-new: no sessions yet, so the seed is the floor. Shaped like every other read.
    return (await this.withAntigravityKeys(ownerId, withProviderSeed([workspace], new Map()), personId))[0];
  }

  /** What the read paths include about a workspace's machine: identity for grouping/routing, plus
   *  the checkout-health snapshot its heartbeat carries (resolved per workspace by withRepoHealth). */
  private static readonly RUNNER_INCLUDE = {
    machines: activeMachines,
    runner: {
      select: {
        id: true,
        name: true,
        displayName: true,
        repoHealth: true,
        repoCleanupStatus: true,
        repoCleanupBranch: true,
        repoCleanupMessage: true,
        capabilities: true,
        managedRunner: { select: { teamShared: true } },
      },
    },
  } as const;

  /**
   * Attach the state of the shared checkout this workspace's sessions run in.
   *
   * The runner reports every checkout on the machine; a workspace only cares about its own, so this
   * resolves the one entry and drops the rest rather than shipping the whole column with each
   * workspace. Null when the runner is older than the report, has no runner, or the workDir isn't a
   * git repo — all of which the UI reads as "unknown", never as "clean".
   */
  private withRepoHealth<T extends { id: string; machines: Parameters<typeof machineView>[0][]; runner?: { repoHealth?: unknown } | null }>(
    workspace: T,
  ) {
    const machines = workspace.machines?.map(machineView) ?? [];
    if (!workspace.runner) return { ...workspace, machines, repoHealth: null, repoCleanup: null, mainCheckoutActions: false };
    const {
      repoHealth: reported,
      repoCleanupStatus,
      repoCleanupBranch,
      repoCleanupMessage,
      capabilities,
      managedRunner,
      ...runner
    } = workspace.runner as Record<string, unknown> & { repoHealth?: unknown; managedRunner?: { teamShared?: boolean } | null };
    return {
      ...workspace,
      machines,
      runner: { ...runner, ...(managedRunner?.teamShared ? { teamShared: true } : {}) },
      // The entry carries the main checkout counts and fingerprint a runner with main-checkout-git/v1 reports
      // (head, upstream, ahead, behind, fileCount, truncated, fingerprint), for Shared and Worktree workspaces alike:
      // both work in or fork from this one checkout.
      repoHealth: repoHealthForWorkspace(readRunnerRepoHealth(reported), workspace.id),
      // Whether its runner can move, commit, push and rescue the main checkout: without it clients show no buttons.
      mainCheckoutActions: Array.isArray(capabilities) && capabilities.includes(MAIN_CHECKOUT_GIT_CAPABILITY),
      // The repair relay's last word, so the UI can hold "Cleaning up…" and then name the rescue
      // branch instead of silently dropping the warning.
      repoCleanup: repoCleanupStatus
        ? {
            status: repoCleanupStatus as string,
            branch: (repoCleanupBranch as string | null) ?? null,
            message: (repoCleanupMessage as string | null) ?? null,
          }
        : null,
    };
  }

  /** `actorId`: the member who would start the session, whose permission mode it would open in. */
  async resolveMachine(ownerId: string, id: string, dto: ResolveWorkspaceMachineDto, actorId = ownerId) {
    const workspace = await this.prisma.workspace.findFirst({
      where: { id, ownerId, ...VISIBLE_WORKSPACE },
      include: { machines: activeMachines },
    });
    if (!workspace) throw new NotFoundException('workspace not found');
    return this.machinePlacement(ownerId, workspace, dto, true, actorId);
  }

  private async machinePlacement(
    ownerId: string, workspace: PlacementWorkspace, dto: ResolveWorkspaceMachineDto, explain: boolean, actorId = ownerId,
  ) {
    if (!workspace.enabled) throw new ForbiddenException('workspace is disabled');
    const person = await this.prisma.user.findUnique({ where: { id: actorId }, select: { preferences: true } });
    const input: SessionStartInput = {
      ownerId, requestedById: actorId, workspace,
      dto: { engine: dto.engine, provider: dto.provider, model: dto.model, workspaceId: workspace.id, prompt: '' },
      freeTrial: null, accountPermissionMode: accountDefaultPermissionMode(person),
    };
    const deps = this.sessions.engineProviderDeps();
    const canEnsureOwn = async () => (explain && ownerId !== actorId
      ? canEnsureOwnCloudMachine(this.prisma, ownerId, actorId, this.managedGate?.enabled ?? true)
      : false);
    if (multiMachineReads()) {
      const { machineId, runnerId, reason, machines, full, teamShared } = await resolveWorkspaceMachineStart(this.prisma, deps, input, { ownerPick: false }, explain);
      return {
        machineId: machineId ?? null,
        runnerId,
        reason,
        machines,
        full,
        teamShared,
        ...(explain ? { canEnsureOwnMachine: await canEnsureOwn() } : {}),
      };
    }
    // Until the rollout flag flips, session creation still places on the legacy workspace runner.
    if (!workspace.runnerId) throw new BadRequestException('pick a workspace bound to a runner, or pass assignedRunnerId');
    const start = await resolveSessionMachineStart(this.prisma, deps, input, workspace.runnerId);
    const machineId = workspace.machines.find(machine => machine.runnerId === start.runnerId)?.id ?? null;
    const { reason, teamShared } = start;
    return {
      machineId,
      runnerId: start.runnerId,
      reason,
      teamShared,
      ...(explain ? { canEnsureOwnMachine: await canEnsureOwn() } : {}),
      machines: explain && machineId
        ? [{ machineId, runnerId: start.runnerId, pass: start.pass, reason }] : [],
    };
  }

  private async recommendedMachineId(ownerId: string, workspace: PlacementWorkspace, actorId = ownerId) {
    if (!workspace.enabled || !workspace.machines?.length) return null;
    try {
      return (await this.machinePlacement(ownerId, workspace, {}, false, actorId)).machineId;
    } catch (error) {
      // A workspace with no eligible start still belongs in both workspace reads.
      if (error instanceof HttpException && [400, 409].includes(error.getStatus())) return null;
      throw error;
    }
  }

  /** `only`: the workspaces a token confined to them may see (`workspaceConfinement`). */
  async list(reader: WorkReader, only?: readonly string[]) {
    const { ownerId, people } = viewerFrom(reader);
    const workspaces = await this.prisma.workspace.findMany({
      // Never the owner's Drive-chat workspace (visible-workspace.ts): it is no workspace a person picks.
      where: { ownerId, ...VISIBLE_WORKSPACE, ...(only ? { id: { in: [...only] } } : {}) },
      // Custom drag order first; never-reordered workspaces (position NULL) sort last by
      // creation time, so newly added workspaces append below the arranged ones.
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      // Expose the machine a workspace belongs to so the UI can group/route by runner.
      include: WorkspacesService.RUNNER_INCLUDE,
    });
    // One indexed query for the whole list — the provider each project last ran on.
    const ids = workspaces.map((a) => a.id);
    const seeded = withProviderSeed(workspaces, await lastProviderByWorkspace(this.prisma, ids));
    const lastActive = await lastActiveByWorkspace(this.prisma, reader, ids);
    return this.withAntigravityKeys(
      ownerId,
      await Promise.all(seeded.map(async (workspace) => ({
        ...this.withRepoHealth(workspace),
        lastActiveAt: lastActive.get(workspace.id) ?? null,
        recommendedMachineId: await this.recommendedMachineId(ownerId, workspace, people[0]),
      }))),
      people[0]!,
    );
  }

  /**
   * Persist the sidebar order. `ids` is the full workspace list in the desired order;
   * each workspace's `position` is set to its index. Ids the caller doesn't own are
   * dropped, so a stale or hostile client can't stamp positions onto another
   * tenant's workspaces.
   */
  async reorder(reader: WorkReader, ids: string[]) {
    const { ownerId } = viewerFrom(reader);
    const owned = await this.prisma.workspace.findMany({
      // The Drive-chat workspace is dropped as an id the caller does not own is: it takes no position.
      where: { id: { in: ids }, ownerId, ...VISIBLE_WORKSPACE },
      select: { id: true },
    });
    const ownedIds = new Set(owned.map((a) => a.id));
    const ordered = ids.filter((id) => ownedIds.has(id));
    // The position a workspace ends up with is its index in the order the CALLER sent. The order
    // the rows are LOCKED in is by id, and the two are deliberately different things.
    //
    // Writing in the caller's order was a deadlock waiting for two people to drag the same
    // sidebar — or one person on two devices. A drag that moves A above B and a drag that moves B
    // above A send exactly reversed arrays, so the two transactions took the same `workspace`
    // rows in opposite orders and PostgreSQL had to shoot one of them (40P01), which surfaced as
    // an unexplained 500 on a sidebar drag. Nothing about the request was wrong.
    //
    // Sorting the STATEMENTS fixes it without changing a single stored position: each row still
    // gets the index the caller asked for, and every concurrent reorder now takes the rows in one
    // agreed order, which is the same trick `RunnersService.reorderRunners` has always used and
    // the general rule `orderedIds` states (common/lock-order.ts). Two reorders that overlap
    // now queue behind each other and both commit, last writer winning per row — which is what a
    // sidebar order means anyway.
    // De-duplicated in the order the caller sent — a client that repeats an id must not hand two
    // positions to one row — and then sorted by id, which is the same two steps
    // `RunnersService.reorderRunners` takes.
    const ranked = [...new Set(ordered)]
      .map((id, position) => ({ id, position }))
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    if (ranked.length === 0) return this.list(reader);
    // Retried whole. The ordering above removes the reorder-versus-reorder cycle, but a
    // `workspace` row is also touched by other writers, so the residual conflict is answered
    // rather than assumed away — and it is safe to answer this way because every attempt writes
    // the same positions from the same `ranked` array, computed once, outside the closure.
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        for (const { id, position } of ranked) {
          await tx.workspace.update({ where: { id }, data: { position } });
        }
      },
      loggedRetry(this.logger, 'workspaces.reorder'),
    );
    return this.list(reader);
  }

  /**
   * One workspace by id. Read (`GET /workspaces/:id`) it finds the owner's Drive-chat workspace too, the workspace a
   * Drive chat's session page names; every door that changes a workspace reads it with VISIBLE_WORKSPACE
   * (`editable`), which answers that one as it answers a workspace that is not there.
   */
  async get(ownerId: string, id: string, scope: Prisma.WorkspaceWhereInput = { deletedAt: null }, personId = ownerId) {
    const workspace = await this.prisma.workspace.findFirst({
      where: { id, ownerId, ...scope },
      include: WorkspacesService.RUNNER_INCLUDE,
    });
    if (!workspace) throw new NotFoundException('workspace not found');
    const seeded = withProviderSeed([workspace], await lastProviderByWorkspace(this.prisma, [workspace.id]))[0];
    return (await this.withAntigravityKeys(ownerId, [this.withRepoHealth(seeded)], personId))[0];
  }

  /**
   * GET /workspaces/:id: the workspace with when it was last used and how many conversations it holds,
   * which its Settings page's header says. Apart from `get`, which update and remove read back
   * through, so a per-row save never pays for the count. With its `landing` block
   * (docs/design/protected-branch-landing.md §8): the landing setting, whether Push as me can be chosen, and the
   * last refusal GitHub gave it.
   */
  async getWithUsage(reader: WorkReader, id: string) {
    const { ownerId, people } = viewerFrom(reader);
    const workspace = await this.get(ownerId, id, undefined, people[0]);
    const [lastActive, sessionCount, connected, recommendedMachineId] = await Promise.all([
      lastActiveByWorkspace(this.prisma, reader, [workspace.id]),
      workspaceSessionCount(this.prisma, reader, workspace.id),
      // The reader's own connection: in a team each member pushes as themselves (docs/team-design.md §8.2).
      githubConnected(this.prisma, people[0]!),
      this.recommendedMachineId(ownerId, workspace, people[0]),
    ]);
    return {
      ...workspace,
      lastActiveAt: lastActive.get(workspace.id) ?? null,
      sessionCount,
      recommendedMachineId,
      landing: { ...workspaceLandingView(workspace, connected), ...(await this.permissionsPending(workspace)) },
    };
  }

  /** §10: the installation has not accepted the pull request permissions; nothing when it has, or cannot be asked. */
  private async permissionsPending(
    workspace: { githubRepoId: bigint | null; githubInstallationId: bigint | null },
  ): Promise<{ permissionsPending?: { account: string; reviewUrl: string } }> {
    if (!this.grants || workspace.githubRepoId == null || workspace.githubInstallationId == null) return {};
    const grant = await this.grants.grant(workspace.githubInstallationId.toString()).catch(() => null);
    if (!grant || pullRequestPermissionsPending(grant.permissions).length === 0) return {};
    return { permissionsPending: { account: grant.account, reviewUrl: installationReviewUrl(grant) } };
  }

  /** §8: PUSH_AS_ME needs a workspace cloned from GitHub and a live GitHub connection of whoever chooses it; PULL_REQUEST, the former. */
  private async assertLandingMode(
    personId: string,
    current: { githubRepoId: bigint | null },
    mode: 'PULL_REQUEST' | 'PUSH_AS_ME',
  ): Promise<void> {
    if (current.githubRepoId == null) {
      throw new ConflictException({
        code: 'WORKSPACE_NOT_FROM_GITHUB',
        message: "This workspace was not cloned from GitHub: its landings push with this machine's Git credential.",
      });
    }
    if (mode === 'PUSH_AS_ME' && !(await githubConnected(this.prisma, personId))) {
      throw new ConflictException({ code: 'GITHUB_NOT_CONNECTED', message: 'Connect GitHub to push as yourself.' });
    }
  }

  /**
   * Queue "clean up the checkout this workspace works in" for its runner's next heartbeat.
   *
   * Only offered for a checkout the runner itself reported as wedged: the repair rewrites a
   * directory shared by every session on that machine, so the trigger is a state we observed, not
   * a path a client asked for. Re-clicking while one is pending is a no-op rather than a second
   * repair — the first is already redelivered until the runner answers.
   */
  async requestRepoCleanup(ownerId: string, id: string, personId = ownerId) {
    const workspace = await this.editable(ownerId, id);
    const machine = multiMachineReads() ? await primaryAutoMachine(this.prisma, id) : null;
    const runnerId = multiMachineReads() ? machine?.runnerId : workspace.runnerId;
    const health = multiMachineReads()
      ? repoHealthForWorkspace(readRunnerRepoHealth((runnerId ? await this.prisma.runner.findFirst({
        where: { id: runnerId, ...runnersIn(ownerId) },
        select: { repoHealth: true },
      }) : null)?.repoHealth), id)
      : workspace.repoHealth;
    if (!health) throw new BadRequestException('this workspace has no reported checkout');
    if (!isBlockingRepoState(health.state)) {
      throw new BadRequestException(`${health.root} is not stuck (${health.state}) — nothing to clean up`);
    }
    if (!runnerId) throw new BadRequestException('this workspace is not bound to a runner');
    await this.prisma.runner.updateMany({
      // Owner-scoped even though `get` already proved the workspace is ours: the runner is a separate
      // row, and a write keyed only by id would be a cross-tenant write if the two ever disagreed.
      where: {
        id: runnerId,
        AND: runnersIn(ownerId),
        // Null-safe on purpose. `NOT (status = 'pending')` evaluates to NULL — not true — for a
        // runner that has never been asked, which is every runner's initial state, so the plain
        // NOT matched no rows and the very first repair on a machine silently did nothing while
        // this endpoint still answered 200 and the UI sat on "Cleaning up…" forever.
        OR: [{ repoCleanupStatus: null }, { repoCleanupStatus: { not: 'pending' } }],
      },
      data: {
        repoCleanupStatus: 'pending',
        repoCleanupRoot: health.root,
        repoCleanupBranch: null,
        repoCleanupMessage: null,
        repoCleanupAt: new Date(),
      },
    });
    this.realtime?.markRunnerChanged(runnerId);
    return this.get(ownerId, id, undefined, personId);
  }

  /** `get` for a door that changes the workspace: the owner's Drive-chat workspace is not found (visible-workspace.ts). */
  editable(ownerId: string, id: string) {
    return this.get(ownerId, id, VISIBLE_WORKSPACE);
  }

  async update(ownerId: string, id: string, dto: UpdateWorkspaceDto, options?: { legacyRunnerDoor: boolean }, personId = ownerId, by: By = personId) {
    const current = await this.editable(ownerId, id);
    const needsGit = worktreeNeedsGit(current, dto);
    if (needsGit) throw needsGit;
    const urlNeedsGit = repoUrlNeedsGit(current, dto);
    if (urlNeedsGit) throw urlNeedsGit;
    await this.assertOwnedRunner(ownerId, dto.targetRunnerId);
    await this.assertOwnedRunner(ownerId, dto.runnerId);
    if (dto.landingMode !== undefined) await this.assertLandingMode(personId, current, dto.landingMode);
    const data: Prisma.WorkspaceUpdateInput = {
      name: dto.name,
      description: dto.description,
      appendSystemPrompt: dto.appendSystemPrompt,
      systemPrompt: dto.systemPrompt,
      effort: dto.effort,
      workDir: dto.workDir,
      // `undefined` (a patch that says nothing about the remote) leaves the column as it stands:
      // every other PATCH of this workspace must not quietly drop the one value the integration
      // line is bootstrapped from. Another directory is another checkout, though: the address of the old one goes, and
      // the runner's next probe records the new one's origin.
      repoUrl: dto.repoUrl ?? (current.source === 'MACHINE' && movesWorkDir(current, dto) ? null : undefined),
      targetRunnerId: dto.targetRunnerId,
      enabled: dto.enabled,
      autoInitGit: dto.autoInitGit,
      enableWorktree: dto.enableWorktree,
      canCreateTasks: dto.canCreateTasks,
      canDelegate: dto.canDelegate,
      maxConcurrentTasks: dto.maxConcurrentTasks,
      defaultMergeTarget: dto.defaultMergeTarget,
      codexAccount: dto.codexAccount,
      claudeAccount: dto.claudeAccount,
      antigravityAccount: dto.antigravityAccount,
      kimiAccount: dto.kimiAccount,
      cursorAccount: dto.cursorAccount,
      modelRouting: dto.modelRouting,
      modelRoutingOptimizeFor: dto.modelRoutingOptimizeFor,
      modelRoutingProviders: modelRoutingEngines(dto.modelRoutingProviders),
      subagentsEnabled: dto.subagentsEnabled,
      workflowsEnabled: dto.workflowsEnabled,
      landingMode: dto.landingMode,
    };
    if (dto.disallowedTools) data.disallowedTools = dto.disallowedTools as Prisma.InputJsonValue;
    if (dto.providerFallbacks) {
      data.providerFallbacks = dto.providerFallbacks as unknown as Prisma.InputJsonValue;
    }
    if (dto.env) data.env = dto.env as Prisma.InputJsonValue;
    if (dto.targetLabels) data.targetLabels = dto.targetLabels;
    // runnerId is a relation FK: connect to (re)bind, disconnect to detach.
    if (dto.runnerId !== undefined) {
      data.runner = dto.runnerId ? { connect: { id: dto.runnerId } } : { disconnect: true };
    }
    // Another folder, or another machine, is one nobody has looked at: what the last probe found is not true of it.
    // reconcileMachineFromWorkspace takes this to the machine row, with the remotes only that row keeps.
    if (current.source === 'MACHINE' && (movesWorkDir(current, dto) || (dto.runnerId !== undefined && dto.runnerId !== current.runnerId))) {
      Object.assign(data, { workDirExists: null, workDirIsGit: null, workDirProbedAt: null, workDirFreeBytes: null, workDirTotalBytes: null });
    }
    // A change of runner, directory or git-init moves the mirror machine row with it (§3.3), in the same transaction.
    const workspace = await withTransactionRetry(this.prisma, async (tx) => {
      if (dto.landingMode !== undefined && dto.landingMode !== current.landingMode) {
        await recordForTeam(tx, ownerId, by, 'team.landing_rules_changed', { workspaceId: id, name: dto.name ?? current.name });
      }
      if (options?.legacyRunnerDoor && current.source === 'GITHUB' && (dto.runnerId !== undefined || dto.workDir !== undefined)) {
        const locked = await tx.$queryRaw<{ id: string }[]>`SELECT w.id FROM workspace w
          WHERE w.id = ${id}::uuid AND w.owner_id = ${ownerId}::uuid AND ${visibleWorkspaceSql('w')} FOR UPDATE`;
        if (!locked.length) throw new NotFoundException('Workspace not found');
        await legacyGithubMachine(tx, current, dto);
        await reconcileMachineFromWorkspace(tx, id);
        const machine = await legacyGithubMachine(tx, current, dto);
        if (machine) {
          if (machine.runnerId !== (dto.runnerId ?? machine.runnerId) || machine.workDir !== (dto.workDir ?? machine.workDir)) {
            await tx.workspaceMachine.update({ where: { id: machine.id }, data: {
              // The runner named is the account's own (assertOwnedRunner), so no member's any more.
              runnerId: dto.runnerId, personId: dto.runnerId ? null : undefined, workDir: dto.workDir, cloneState: 'PENDING',
              cloneError: null, cloneStartedAt: null, cloneFinishedAt: null, cloneCredential: null,
              workDirIsGit: null, workDirExists: null, workDirProbedAt: null, workDirFreeBytes: null, workDirTotalBytes: null,
              gitRemotes: Prisma.DbNull,
            } });
            await mirrorOntoWorkspace(tx, id);
          }
          return tx.workspace.update({ where: { id }, data: { ...data, runner: undefined, workDir: undefined } });
        }
      }
      const written = await tx.workspace.update({ where: { id }, data });
      await reconcileMachineFromWorkspace(tx, id);
      return written;
    }, loggedRetry(this.logger, 'workspaces.update'));
    // The runner whose heartbeat lists this directory, before and after: both lists changed.
    if (workspace.workDir !== current.workDir || workspace.runnerId !== current.runnerId) {
      this.realtime?.markRunnerChanged([current.runnerId, workspace.runnerId].filter((runner): runner is string => !!runner));
    }
    return (await this.withAntigravityKeys(ownerId, withProviderSeed([workspace], await lastProviderByWorkspace(this.prisma, [id])), personId))[0];
  }

  /**
   * Delete an agent — unless an OPEN project is coordinated by it, or a project whose owner chose it
   * as the coordinator.
   *
   * The refusal is the soft-delete half of the `project_member` foreign key's RESTRICT, which
   * cannot fire here: this is an UPDATE, and the row it points at goes on existing. Without it, an
   * agent a project coordinates with can be deleted and the project keeps naming it — the identity
   * behind its coordinator is a deleted agent, and every later read has to decide what that means.
   *
   * A settled project (DONE, CANCELLED) no longer holds its coordinator back, so a workspace that once
   * coordinated a finished project can be deleted. Such a project can still come back — a reopened
   * criterion task, an edited criterion, its owner — and then finds its coordinator gone: the
   * conversation that coordinated it from here is ended below (`endCoordinatorsIn`), so it reads as
   * unavailable and its owner rebinds it (`COORDINATOR_UNAVAILABLE`), the route a deleted landing
   * already takes. A DERIVED seat follows the landing it is rebound to (migration 0114). An EXPLICIT
   * seat does not: 0114 fails closed (ORB01) on a deleted one, so an owner's choice holds the agent
   * back whatever the project's status, and the owner changes the choice first.
   *
   * The lock is what makes the answer independent of timing. `FOR UPDATE` conflicts with the
   * `FOR SHARE` that `ProjectsService.writeCoordinatorAgent` takes on this same row, so a delete
   * and a "make this agent the coordinator" are two orderings and never an interleaving: whichever
   * takes the row first, the other sees the outcome and is refused. Taking it BEFORE counting is
   * the whole of it — counting first would read a number that another transaction is already
   * making wrong. This path never locks a project row, which is why it cannot deadlock against
   * that one (project first, then agent).
   */
  async remove(ownerId: string, id: string) {
    const removed = await this.editable(ownerId, id);
    // Soft delete: stamp `deletedAt` rather than dropping the row. The workspace's sessions and
    // tasks stay linked (no FK SET NULL orphaning) and it stays restorable; every user-facing
    // listing filters on `deletedAt: null`, while runtime lookups by a live session's workspaceId
    // deliberately don't — so in-flight sessions keep resolving their workspace's config.
    // Retried whole: the row is re-read under its own lock inside the closure, and a delete that
    // already happened is the same answer on any attempt.
    await withTransactionRetry(this.prisma, async (tx) => {
      const held = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "workspace"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid AND "deleted_at" IS NULL
        FOR UPDATE`;
      // Already deleted, by a request that got here first. Deleting is idempotent — the caller
      // asked for a state this row is already in.
      if (held.length === 0) return;
      const coordinating = await tx.projectMember.count({
        where: {
          agentId: id,
          project: {
            OR: [
              { status: ProjectStatus.OPEN },
              { runtime: { is: { coordinatorIdentitySource: ProjectIdentitySource.EXPLICIT } } },
            ],
          },
        },
      });
      if (coordinating > 0) {
        throw new ConflictException(
          `This agent still coordinates ${coordinating} project(s) and cannot be deleted — ` +
            'point those projects at another coordinator first',
        );
      }
      await tx.workspace.update({ where: { id }, data: { deletedAt: new Date() } });
    }, loggedRetry(this.logger, 'workspaces.remove'));
    if (removed.workDir && removed.runnerId) this.realtime?.markRunnerChanged(removed.runnerId);
    await this.endCoordinatorsIn(ownerId, id);
    return { ok: true };
  }

  /**
   * End every project's coordinator conversation that runs in this deleted workspace. From there it
   * can no longer act — the runner refuses orchestration to a deleted workspace's sessions — so left
   * open it would go on being woken (a reopen, settled-but-unmerged work) and do nothing. Ended, the
   * project reads its coordinator as unavailable and its owner rebinds it.
   *
   * Every project, not only the settled ones `remove` let through: a project that reopened between
   * that count and this read is the same case, and an open project's coordinator can run here while
   * its chosen identity is another workspace. After the commit and one at a time, by the Complete
   * button's own method; a failure is logged and the delete stands, and that conversation is left for
   * its Complete button.
   */
  private async endCoordinatorsIn(ownerId: string, id: string) {
    const projects = await this.prisma.project.findMany({
      where: { ownerId, coordinatorSession: { workspaceId: id, deletedAt: null, completedAt: null } },
      select: { id: true, coordinatorSessionId: true },
    });
    for (const project of projects) {
      if (!project.coordinatorSessionId) continue;
      try {
        await this.sessions.complete(ownerId, project.coordinatorSessionId);
      } catch (error) {
        this.logger.warn(
          `workspace ${id} deleted, but project ${project.id}'s coordinator ${project.coordinatorSessionId} did not end: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * The standing "always allow" grants on this workspace — what its sessions no longer ask
   * about, because someone already answered once with "always allow".
   *
   * Listing them is not a nicety: a grant that cannot be seen cannot be judged, and one that
   * outlives the session that created it has to be revocable, or "always" is a decision the
   * user can never take back.
   */
  async listPermissionRules(ownerId: string, id: string): Promise<WorkspacePermissionRuleInfo[]> {
    await this.editable(ownerId, id);
    const rules = await this.prisma.workspacePermissionRule.findMany({
      where: { workspaceId: id },
      orderBy: { createdAt: 'asc' },
      select: { id: true, toolName: true, ruleContent: true, createdAt: true },
    });
    return rules.map((rule) => ({ ...rule, createdAt: rule.createdAt.toISOString() }));
  }

  /** Revoke one standing grant. Its workspace's sessions ask about that call again from their
   *  next dispatch on — a session already running keeps whatever its runtime was started with,
   *  since the allowlist is a process argument. */
  async removePermissionRule(ownerId: string, id: string, ruleId: string) {
    await this.editable(ownerId, id);
    const res = await this.prisma.workspacePermissionRule.deleteMany({
      where: { id: ruleId, workspaceId: id },
    });
    if (res.count === 0) throw new NotFoundException('permission rule not found');
    return { ok: true };
  }
}
