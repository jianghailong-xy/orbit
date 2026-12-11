import { BadRequestException, ConflictException, Inject, Optional, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { cloneRootFor, MANAGED_RUNNER_HOME, newFolderPath } from '@orbit/shared';
import { posix, win32 } from 'node:path';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { MANAGED_RUNNER_DEMAND, type ManagedRunnerDemand } from '../managed-runners/managed-runner-demand';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RUNNER_BEATS, runnerIsOnline, runnerPresentAt } from '../runners/runner-presence';
import { folderOfRepoName, isNewFolderName } from '../sessions/new-workspace';
import { AttachMachineDto, PatchMachineDto } from './dto';
import { VISIBLE_WORKSPACE, visibleWorkspaceSql } from './visible-workspace';
import { mirrorOntoWorkspace, reconcileMachineFromWorkspace } from './workspace-machine';

export const activeMachines = {
  where: { deletedAt: null },
  orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  select: {
    id: true, runnerId: true, position: true, schedulingMode: true, env: true, workDir: true,
    cloneState: true, cloneError: true, workDirFreeBytes: true, workDirTotalBytes: true,
    runner: { select: { id: true, name: true, displayName: true, status: true, capabilities: true, ...RUNNER_BEATS } },
  },
} satisfies Prisma.WorkspaceMachineFindManyArgs;

type MachineRow = Prisma.WorkspaceMachineGetPayload<{ select: typeof activeMachines.select }>;

export function machineView(machine: MachineRow) {
  const { presence, ...runner } = machine.runner;
  return { ...machine, runner: { ...runner, lastHeartbeatAt: runnerPresentAt(machine.runner), online: runnerIsOnline(machine.runner) } };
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

async function attachMachine(tx: Prisma.TransactionClient, pool: Pool, dto: AttachMachineDto) {
  if (pool.source !== 'GITHUB') conflict('WORKSPACE_SINGLE_MACHINE', 'A machine workspace has one machine.');
  if (pool.machines.some(m => m.runnerId === dto.runnerId)) conflict('MACHINE_ALREADY_ATTACHED', 'Machine already attached.');
  if (pool.machines.length) requireMultiMachine();
  const runner = await tx.runner.findFirst({ where: { ownerId: pool.ownerId, id: dto.runnerId },
    select: { reposRoot: true, capabilities: true, capabilitiesReportedAt: true, managedRunner: { select: { id: true } } } });
  if (!runner) throw new NotFoundException('Runner not found');
  const root = cloneRootFor({ ...runner, managed: !!runner.managedRunner, capabilities: runner.capabilitiesReportedAt ? runner.capabilities : [] });
  if (!root) conflict('CLONE_UNSUPPORTED', 'This runner cannot clone a repository.');
  if (dto.workDir !== undefined && dto.folder !== undefined) throw new BadRequestException('Send either workDir or folder');
  const folder = dto.folder ?? folderOfRepoName((pool.repoUrl ?? '').replace(/\.git$/, '').split('/').pop() ?? '');
  if (dto.workDir === undefined && !isNewFolderName(folder)) throw new BadRequestException('Invalid clone folder');
  return tx.workspaceMachine.create({
    data: { workspaceId: pool.id, ownerId: pool.ownerId, runnerId: dto.runnerId, position: (pool.machines.at(-1)?.position ?? -1) + 1,
      schedulingMode: dto.schedulingMode, env: machineEnv(dto.env), cloneState: 'PENDING',
      workDir: dto.workDir === undefined ? newFolderPath(root, folder!) : existingFolder(dto.workDir, runner.reposRoot ?? (runner.managedRunner ? newFolderPath(MANAGED_RUNNER_HOME, 'orbit-repos') : null)) },
    select: activeMachines.select,
  });
}

async function patchMachine(tx: Prisma.TransactionClient, pool: Pool, machineId: string, dto: PatchMachineDto) {
  const m = machineOf(pool, machineId);
  const data: Prisma.WorkspaceMachineUpdateInput = { schedulingMode: dto.schedulingMode, env: machineEnv(dto.env) };
  if (dto.workDir !== undefined && dto.workDir !== m.workDir) {
    if (m.cloneState === 'CLONING') conflict('CLONE_IN_PROGRESS', 'Wait for the clone to finish.');
    const runner = await tx.runner.findUniqueOrThrow({ where: { id: m.runnerId }, select: { reposRoot: true } });
    data.workDir = existingFolder(dto.workDir, runner.reposRoot);
    Object.assign(data, { cloneState: pool.source === 'GITHUB' ? 'PENDING' : null, cloneError: null, cloneStartedAt: null,
      cloneFinishedAt: null, cloneCredential: null, workDirIsGit: null, workDirExists: null, workDirProbedAt: null,
      workDirFreeBytes: null, workDirTotalBytes: null });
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

async function detachMachine(tx: Prisma.TransactionClient, pool: Pool, machineId: string) {
  const m = machineOf(pool, machineId);
  if (pool.source !== 'GITHUB') conflict('WORKSPACE_SINGLE_MACHINE', 'A machine workspace has one machine.');
  if (pool.machines.length === 1) conflict('CANNOT_DETACH_LAST_MACHINE', 'Cannot remove the last machine from a workspace. Delete the workspace instead.');
  await tx.workspaceMachine.update({ where: { id: machineId }, data: { deletedAt: new Date() } });
  return m;
}

async function retryMachine(tx: Prisma.TransactionClient, pool: Pool, machineId: string) {
  const m = machineOf(pool, machineId);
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

  private async mutate<T>(ownerId: string, id: string, change: (tx: Tx, pool: Pool) => Promise<T>) {
    return withTransactionRetry(this.prisma, async tx => {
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

  async attach(ownerId: string, id: string, dto: AttachMachineDto) {
    const machine = await this.mutate(ownerId, id, (tx, pool) => attachMachine(tx, pool, dto));
    await this.demand?.requested(machine.runnerId, 'owner');
    this.realtime.markRunnerChanged(machine.runnerId);
    return machineView(machine);
  }

  async patch(ownerId: string, id: string, machineId: string, dto: PatchMachineDto) {
    const machine = await this.mutate(ownerId, id, (tx, pool) => patchMachine(tx, pool, machineId, dto));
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

  async detach(ownerId: string, id: string, machineId: string) {
    const machine = await this.mutate(ownerId, id, (tx, pool) => detachMachine(tx, pool, machineId));
    this.realtime.markRunnerChanged(machine.runnerId);
    return { id: machineId };
  }

  async retry(ownerId: string, id: string, machineId: string) {
    const result = await this.mutate(ownerId, id, (tx, pool) => retryMachine(tx, pool, machineId));
    await this.demand?.requested(result.runnerId, 'owner');
    this.realtime.markRunnerChanged(result.runnerId);
    return machineView(result);
  }
}
