import { BadRequestException, ConflictException, Inject, Optional, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MANAGED_RUNNER_HOME, newFolderPath } from '@orbit/shared';
import { posix, win32 } from 'node:path';
import { assertAdmin } from '../auth/work-decisions';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { MANAGED_RUNNER_DEMAND, type ManagedRunnerDemand } from '../managed-runners/managed-runner-demand';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { runnerRefusal, runnersIn } from '../runners/added-runner';
import { RUNNER_BEATS, runnerIsOnline, runnerPresentAt } from '../runners/runner-presence';
import { cloneRootOn, folderOfRepoName, isNewFolderName } from '../sessions/new-workspace';
import { AttachMachineDto, PatchMachineDto } from './dto';
import { VISIBLE_WORKSPACE, visibleWorkspaceSql } from './visible-workspace';
import { mirrorOntoWorkspace, reconcileMachineFromWorkspace } from './workspace-machine';

export const activeMachines = {
  where: { deletedAt: null },
  orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  select: {
    id: true, runnerId: true, position: true, schedulingMode: true, env: true, workDir: true,
    cloneState: true, cloneError: true, workDirFreeBytes: true, workDirTotalBytes: true,
    runner: { select: { id: true, name: true, displayName: true, status: true, capabilities: true, managedRunner: { select: { teamShared: true } }, ...RUNNER_BEATS } },
    added: { select: { personId: true, opened: true, member: { select: { user: { select: { name: true } } } } } },
  },
} satisfies Prisma.WorkspaceMachineFindManyArgs;

type MachineRow = Prisma.WorkspaceMachineGetPayload<{ select: typeof activeMachines.select }>;

/** `added`: whose own runner the machine is, and whether it takes every member's work; null on one of the account's. */
export function machineView({ added, ...machine }: MachineRow) {
  const { presence, managedRunner, ...runner } = machine.runner;
  return {
    ...machine,
    runner: {
      ...runner,
      lastHeartbeatAt: runnerPresentAt(machine.runner),
      online: runnerIsOnline(machine.runner),
      ...(managedRunner?.teamShared ? { teamShared: true } : {}),
    },
    added: added ? { person: { id: added.personId, name: added.member.user.name }, opened: added.opened } : null,
  };
}

function conflict(code: string, message: string): never {
  throw new ConflictException({ code, message });
}

export function requireMultiMachine() {
  if (!['1', 'true'].includes(process.env.ORBIT_MULTI_MACHINE_ATTACH ?? '')) {
    conflict('MULTI_MACHINE_ATTACH_DISABLED', 'Multiple machines are not enabled.');
  }
}

type Pool = Prisma.WorkspaceGetPayload<{ include: { machines: typeof activeMachines } }>;
type Tx = Prisma.TransactionClient;

function machineOf(pool: Pool, id: string) {
  const machine = pool.machines.find(m => m.id === id);
  if (!machine) throw new NotFoundException('Machine not found');
  return machine;
}

function machineEnv(env: Record<string, string> | undefined) {
  if (env && Object.values(env).some(value => typeof value !== 'string')) {
    throw new BadRequestException('env must be an object of string values');
  }
  return env;
}

function existingFolder(dir: string, reposRoot: string | null) {
  const path = reposRoot && /^(?:[a-z]:|\\)/i.test(reposRoot) ? win32 : posix;
  const roots = reposRoot ? [reposRoot] : [];
  // Only the standard reported <home>/orbit-repos identifies the home directory.
  if (reposRoot && path.basename(reposRoot) === 'orbit-repos') roots.push(path.dirname(reposRoot));
  if (!dir || !path.isAbsolute(dir) || dir.split(/[\\/]/).includes('..') || dir.includes('\0') ||
      !roots.some(root => {
        const rel = path.relative(root, dir);
        return rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
      })) throw new BadRequestException('workDir must be below the runner home or reposRoot');
  return path.normalize(dir);
}

const POOL_IS_ADMINS = "Only an admin changes which machines a team's agent runs on. A member adds and removes their own runner.";

/**
 * A team's agents are its admins' to change, and a machine on a member's own runner is that member's: they attach it, change
 * it and take it out (docs/team-design.md §6.1). An admin does the same with one that is open to the team, and takes out any.
 */
async function assertMayChange(
  tx: Tx, pool: Pool, personId: string, machine: { runnerId: string; added: { personId: string } | null }, takingOut = false,
) {
  if (machine.added?.personId === personId) return;
  await assertAdmin(tx, pool.ownerId, personId, POOL_IS_ADMINS);
  const refused = machine.added && !takingOut ? await runnerRefusal(tx, machine.runnerId, pool.ownerId, personId) : null;
  if (refused) throw refused;
}

async function attachMachine(tx: Prisma.TransactionClient, pool: Pool, dto: AttachMachineDto, personId: string) {
  if (pool.source !== 'GITHUB') conflict('WORKSPACE_SINGLE_MACHINE', 'A machine workspace has one machine.');
  if (pool.machines.some(m => m.runnerId === dto.runnerId)) conflict('MACHINE_ALREADY_ATTACHED', 'Machine already attached.');
  const runner = await tx.runner.findFirst({ where: { id: dto.runnerId, ...runnersIn(pool.ownerId) },
    select: { reposRoot: true, capabilities: true, capabilitiesReportedAt: true, managedRunner: { select: { id: true } }, status: true, ...RUNNER_BEATS,
      addedTo: { where: { accountId: pool.ownerId }, select: { personId: true } } } });
  if (!runner) throw new NotFoundException('Runner not found');
  const [added = null] = runner.addedTo;
  // A machine on a member's own runner is read from its row alone, so it needs what a second machine needs.
  if (pool.machines.length || added) requireMultiMachine();
  await assertMayChange(tx, pool, personId, { runnerId: dto.runnerId, added });
  const root = cloneRootOn(runner);
  if (dto.workDir !== undefined && dto.folder !== undefined) throw new BadRequestException('Send either workDir or folder');
  const folder = dto.folder ?? folderOfRepoName((pool.repoUrl ?? '').replace(/\.git$/, '').split('/').pop() ?? '');
  if (dto.workDir === undefined && !isNewFolderName(folder)) throw new BadRequestException('Invalid clone folder');
  return tx.workspaceMachine.create({
    data: { workspaceId: pool.id, ownerId: pool.ownerId, runnerId: dto.runnerId, personId: added?.personId, position: (pool.machines.at(-1)?.position ?? -1) + 1,
      schedulingMode: dto.schedulingMode, env: machineEnv(dto.env), cloneState: 'PENDING',
      workDir: dto.workDir === undefined ? newFolderPath(root, folder!) : existingFolder(dto.workDir, runner.reposRoot ?? (runner.managedRunner ? newFolderPath(MANAGED_RUNNER_HOME, 'orbit-repos') : null)) },
    select: activeMachines.select,
  });
}

async function patchMachine(tx: Prisma.TransactionClient, pool: Pool, machineId: string, dto: PatchMachineDto, personId: string) {
  const m = machineOf(pool, machineId);
  await assertMayChange(tx, pool, personId, m);
  const data: Prisma.WorkspaceMachineUpdateInput = { schedulingMode: dto.schedulingMode, env: machineEnv(dto.env) };
  if (dto.workDir !== undefined && dto.workDir !== m.workDir) {
    if (m.cloneState === 'CLONING') conflict('CLONE_IN_PROGRESS', 'Wait for the clone to finish.');
    const runner = await tx.runner.findUniqueOrThrow({ where: { id: m.runnerId }, select: { reposRoot: true } });
    data.workDir = existingFolder(dto.workDir, runner.reposRoot);
    Object.assign(data, { cloneState: pool.source === 'GITHUB' ? 'PENDING' : null, cloneError: null, cloneStartedAt: null,
      cloneFinishedAt: null, cloneCredential: null, workDirIsGit: null, workDirExists: null, workDirProbedAt: null,
      workDirFreeBytes: null, workDirTotalBytes: null, gitRemotes: Prisma.DbNull });
    // The recorded address was the old folder's; the next probe records the new one's (as WorkspacesService.update).
    if (pool.source === 'MACHINE') await tx.workspace.update({ where: { id: pool.id }, data: { repoUrl: null } });
  }
  return tx.workspaceMachine.update({ where: { id: machineId }, data, select: activeMachines.select });
}

async function reorderMachines(tx: Prisma.TransactionClient, pool: Pool, ids: string[]) {
  const requested = new Set(ids);
  if (requested.size !== ids.length || ids.length !== pool.machines.length || pool.machines.some(m => !requested.has(m.id))) {
    throw new BadRequestException('List every active machine exactly once');
  }
  for (const [position, machineId] of ids.entries()) {
    await tx.workspaceMachine.update({ where: { id: machineId }, data: { position } });
  }
  return tx.workspaceMachine.findMany({ ...activeMachines, where: { workspaceId: pool.id, deletedAt: null } });
}

async function detachMachine(tx: Prisma.TransactionClient, pool: Pool, machineId: string, personId: string) {
  const m = machineOf(pool, machineId);
  await assertMayChange(tx, pool, personId, m, true);
  if (pool.source !== 'GITHUB') conflict('WORKSPACE_SINGLE_MACHINE', 'A machine workspace has one machine.');
  if (pool.machines.length === 1) conflict('CANNOT_DETACH_LAST_MACHINE', 'Cannot remove the last machine from a workspace. Delete the workspace instead.');
  await tx.workspaceMachine.update({ where: { id: machineId }, data: { deletedAt: new Date() } });
  return m;
}

async function retryMachine(tx: Prisma.TransactionClient, pool: Pool, machineId: string, personId: string) {
  const m = machineOf(pool, machineId);
  await assertMayChange(tx, pool, personId, m);
  if (m.cloneState !== 'FAILED') conflict('CLONE_NOT_FAILED', 'Only a failed clone can be retried.');
  return tx.workspaceMachine.update({ where: { id: m.id }, data: {
    cloneState: 'PENDING', cloneError: null, cloneStartedAt: null, cloneFinishedAt: null,
  }, select: activeMachines.select });
}

@Injectable()
export class WorkspaceMachinesService {
  private readonly logger = new Logger(WorkspaceMachinesService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    @Optional() @Inject(MANAGED_RUNNER_DEMAND) private readonly demand?: ManagedRunnerDemand,
  ) {}

  async list(ownerId: string, id: string) {
    const pool = await this.prisma.workspace.findFirst({
      where: { id, ownerId, ...VISIBLE_WORKSPACE }, select: { machines: activeMachines },
    });
    if (!pool) throw new NotFoundException('Workspace not found');
    return pool.machines.map(machineView);
  }

  /** `runnerId`: a runner the change adds. */
  private async mutate<T>(ownerId: string, id: string, change: (tx: Tx, pool: Pool) => Promise<T>, runnerId?: string) {
    return withTransactionRetry(this.prisma, async tx => {
      // The row the key of a machine on a member's runner names (rank 13, common/lock-order.ts), before the workspace.
      if (runnerId) await tx.$queryRaw`SELECT person_id FROM added_runner WHERE runner_id = ${runnerId}::uuid AND account_id = ${ownerId}::uuid FOR KEY SHARE`;
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT w.id FROM workspace w
        WHERE w.id = ${id}::uuid AND w.owner_id = ${ownerId}::uuid AND ${visibleWorkspaceSql('w')} FOR UPDATE`;
      if (!rows.length) throw new NotFoundException('Workspace not found');
      await reconcileMachineFromWorkspace(tx, id);
      const pool = await tx.workspace.findUniqueOrThrow({ where: { id }, include: { machines: activeMachines } });
      const result = await change(tx, pool);
      await mirrorOntoWorkspace(tx, id);
      return result;
    }, loggedRetry(this.logger, 'workspaceMachines.mutate'));
  }

  async attach(ownerId: string, id: string, dto: AttachMachineDto, personId = ownerId) {
    const machine = await this.mutate(ownerId, id, (tx, pool) => attachMachine(tx, pool, dto, personId), dto.runnerId);
    await this.demand?.requested(machine.runnerId, 'owner');
    this.realtime.markRunnerChanged(machine.runnerId);
    return machineView(machine);
  }

  async patch(ownerId: string, id: string, machineId: string, dto: PatchMachineDto, personId = ownerId) {
    const machine = await this.mutate(ownerId, id, (tx, pool) => patchMachine(tx, pool, machineId, dto, personId));
    this.realtime.markRunnerChanged(machine.runnerId);
    return machineView(machine);
  }

  async reorder(ownerId: string, id: string, ids: string[]) {
    const machines = await this.mutate(ownerId, id, (tx, pool) => {
      requireMultiMachine();
      return reorderMachines(tx, pool, ids);
    });
    return machines.map(machineView);
  }

  async detach(ownerId: string, id: string, machineId: string, personId = ownerId) {
    const machine = await this.mutate(ownerId, id, (tx, pool) => detachMachine(tx, pool, machineId, personId));
    this.realtime.markRunnerChanged(machine.runnerId);
    return { id: machineId };
  }

  async retry(ownerId: string, id: string, machineId: string, personId = ownerId) {
    const result = await this.mutate(ownerId, id, (tx, pool) => retryMachine(tx, pool, machineId, personId));
    await this.demand?.requested(result.runnerId, 'owner');
    this.realtime.markRunnerChanged(result.runnerId);
    return machineView(result);
  }
}
