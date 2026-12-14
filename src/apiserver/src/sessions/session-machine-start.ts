import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  AgentProvider, PermissionMode, ROOT_FALLBACK_PERMISSION_MODE, ROOT_REFUSED_PERMISSION_MODES,
  credentialIsAnthropicBound, isAccountEngine, openCodeFreeModel, planUsageBlockedUntil,
} from '@orbit/shared';

import { runnerAccountPausedUntil } from '../common/account-pause';
import { diskBelowFloor } from '../common/runner-disk-gate';
import { resolvePermissionMode } from '../common/permission-mode';
import { cursorDefaultPermissionMode } from '../common/permission-semantics';
import { runtimeCatalogModels } from '../common/runtime-model';
import { normalizeBuiltinPermissionMode, normalizeEffortForProvider } from '../common/runtime-provider';
import { assertFreeTrialOffered, type FreeTrialRequest } from '../free-model-trial/free-model-trial';
import { demandAnswer } from '../managed-runners/managed-runner-demand';
import { assertManagedFirstSessionRuntime } from '../managed-runners/managed-runner-supply';
import type { PrismaService } from '../prisma/prisma.service';
import { ACCOUNT_CHOICE, weighedPlanUsage } from '../providers/account';
import { withAccountHealth } from '../providers/account-health-blocked';
import { withActiveSessions } from '../providers/active-sessions';
import { resolveEngineProvider, type EngineProviderDeps } from '../providers/engine-provider';
import { automaticAccount, runAccount, type AccountWorkspace } from '../providers/plan-usage-accounts';
import {
  cursorRunnerRefusal, DSH_RUNNER_UPGRADE_ERROR, dshRuntimeUnavailable, GROK_RUNNER_UPGRADE_ERROR, PI_RUNNER_UPGRADE_ERROR,
} from '../runner-api/runner-provider-support';
import { RUNNER_BEATS, runnerIsOnline } from '../runners/runner-presence';
import { claudeRegionCreateRefusal, regionCredentialOf } from '../runners/runner-region';
import { claudeRunAutoRefusal } from '../tasks/task-run-auto';
import { ownModelSpace, type PlannedTaskRunRoute } from '../tasks/task-route-decision';
import { anchoredSeed, type AnchorSeed } from '../workspaces/start-anchor';
import type { AgentProviderSeed, SeedMachine } from '../workspaces/workspace-provider';
import type { CreateSessionDto } from './dto';
import { ClaudeRegionConflict, EngineSignedOutConflict, engineSignInAction, signedOutEngineRefusal } from './engine-signin-preflight';
import {
  assessMachineReadiness, machineManualOnly, refusalDetail, selectWorkspaceMachine, workspaceMachineCandidates,
  type MachineAssessment, type MachinePlacement,
} from './machine-selection';
import { managedRunnerFailedRefusal, spawnRunnerOfflineRefusal, spawnDiskBelowFloorRefusal } from './session-recovery';
import { stringEnv } from './session-settings';

const RUNNER = {
  id: true, name: true, displayName: true, status: true, ...RUNNER_BEATS, runsAsRoot: true, engines: true,
  accountNames: true, accountPauses: true, defaultRemoved: true, planUsage: true, capabilities: true,
  capabilitiesReportedAt: true, region: true, minFreeDiskMb: true, modelCatalog: true, runtimeDefaultModels: true,
  managedRunner: { select: { id: true, managementState: true, nextAttemptAt: true, lastError: true } },
} as const satisfies Prisma.RunnerSelect;

const MACHINE = {
  id: true, runnerId: true, schedulingMode: true, position: true, createdAt: true, env: true,
  cloneState: true, workDirFreeBytes: true, workDirIsGit: true, runner: { select: RUNNER },
} as const satisfies Prisma.WorkspaceMachineSelect;
type Machine = Prisma.WorkspaceMachineGetPayload<{ select: typeof MACHINE }>;
type Runner = Machine['runner'];

export interface SessionStartInput {
  ownerId: string;
  dto: CreateSessionDto;
  workspace?: AccountWorkspace;
  anchor?: () => Promise<AnchorSeed | null>;
  accountPermissionMode?: PermissionMode;
  accountEffort?: string;
  freeTrial: FreeTrialRequest | null;
  newWorkspaceTrialSeed?: AgentProviderSeed | null;
  worktree?: 'wiki' | 'fork';
  spawn?: boolean;
  taskRoute?: (machine: SeedMachine) => Promise<PlannedTaskRunRoute | null>;
}

/** The old wiki-chat refusal, both before selection and under the workspace lock at insert. */
export function chatWorktreeRequired(): ConflictException {
  return new ConflictException(
    'This workspace does not run its sessions in worktrees of their own, and a wiki chat never runs in a shared '
      + 'checkout. Turn worktrees on for it, or choose another workspace.',
  );
}

function startMode(runner: Runner | null, engine: AgentProvider, dto: CreateSessionDto, accountMode?: PermissionMode) {
  const mode = dto.permissionMode ?? accountMode;
  if (engine === AgentProvider.CURSOR) return dto.permissionMode ?? cursorDefaultPermissionMode(accountMode);
  if (engine === AgentProvider.DSH || engine === AgentProvider.GROK || engine === AgentProvider.PI || !mode ||
      !ROOT_REFUSED_PERMISSION_MODES.has(mode) || !runner?.runsAsRoot) return mode;
  if (!dto.permissionMode) return ROOT_FALLBACK_PERMISSION_MODE;
  throw new BadRequestException(
    `runner "${runner.name}" runs as root, and Claude Code refuses "${dto.permissionMode}" ` +
      'under root — the session would exit before its first turn. Use ' +
      `"${ROOT_FALLBACK_PERMISSION_MODE}", which also runs without stopping for a person.`,
  );
}

function assertRuntime(runner: Runner | null, runtime: AgentProvider, model: string | undefined, dto: CreateSessionDto, accountMode?: PermissionMode) {
  const declares = (capability: string) => runner?.capabilitiesReportedAt && runner.capabilities?.includes(capability);
  if (runtime === AgentProvider.DSH) {
    if (!declares('provider:dsh')) throw new ConflictException(DSH_RUNNER_UPGRADE_ERROR);
    normalizeBuiltinPermissionMode(runtime, model ?? '', resolvePermissionMode(dto.permissionMode ?? accountMode, null));
    const unavailable = dshRuntimeUnavailable(runner?.engines);
    if (unavailable) throw new ConflictException(unavailable);
  }
  if (runtime === AgentProvider.GROK && !declares('provider:grok')) throw new ConflictException(GROK_RUNNER_UPGRADE_ERROR);
  if (runtime === AgentProvider.PI) {
    if (!declares('provider:pi')) throw new ConflictException(PI_RUNNER_UPGRADE_ERROR);
    if (dto.permissionMode) normalizeBuiltinPermissionMode(runtime, model ?? '', dto.permissionMode as PermissionMode);
  }
  if (runtime === AgentProvider.CURSOR) {
    if (!declares('provider:cursor')) throw new ConflictException(cursorRunnerRefusal(runner));
    if (dto.permissionMode) normalizeBuiltinPermissionMode(runtime, model ?? '', dto.permissionMode as PermissionMode);
  }
}

/** Resolve once for this runner. All the reads here precede recording demand, trial consent, or a session. */
export async function resolveSessionMachineStart(
  db: PrismaService, deps: EngineProviderDeps, input: SessionStartInput, runnerId: string, machine?: Machine,
) {
  const { ownerId, freeTrial } = input;
  let { dto } = input;
  const now = new Date();
  const seedMachine = machine && {
    runnerId, env: { ...stringEnv(input.workspace?.env), ...stringEnv(machine.env) },
  };
  const workspace = seedMachine ? { ...input.workspace, env: seedMachine.env } : input.workspace;
  const env = workspace?.env;
  const managed = machine?.runner.managedRunner && demandAnswer(machine.runner.managedRunner);
  if (managed && !managed.comingBack) {
    throw managedRunnerFailedRefusal(runnerId, { type: 'WORKSPACE', id: dto.workspaceId! }, managed);
  }
  if (input.spawn && machine) {
    if (!managed && !runnerIsOnline(machine.runner, now.getTime())) throw spawnRunnerOfflineRefusal(machine.runner, dto.workspaceId!);
    if (diskBelowFloor(machine.workDirFreeBytes, machine.runner.minFreeDiskMb)) throw spawnDiskBelowFloorRefusal(machine.runner, dto.workspaceId!);
  }
  if (input.worktree && machine?.workDirIsGit === false) {
    if (input.worktree === 'wiki') throw chatWorktreeRequired();
    throw new ConflictException({ code: 'WORKTREE_REQUIRED', message: 'A forked session needs a Git checkout on this machine.' });
  }

  // Interactive starts resolve their requested pair or anchor directly. For a fresh task run the planner
  // evaluates its pins and smart route on *this* runner. Applying a frozen run already names its route.
  const route = seedMachine && await input.taskRoute?.(seedMachine);
  if (route && !route.notRouted && route.applied) {
    dto = { ...dto, engine: route.engine ?? undefined, provider: route.provider ?? undefined,
      model: route.model ?? undefined, effort: route.effort ?? dto.effort };
  }
  const seed = anchoredSeed(db, input.anchor, dto.workspaceId, seedMachine);
  let trialSeed = input.newWorkspaceTrialSeed;
  const resolved = await resolveEngineProvider(deps, {
    ownerId, engine: dto.engine, provider: dto.provider, model: dto.model, door: 'session',
    seed: seed && (async () => {
      const read = await seed();
      trialSeed = read?.freeTrial ? read : null;
      return read;
    }),
  });
  const { engine, provider, providerBuiltin, credential } = resolved;
  const model = resolved.model ?? trialSeed?.model ?? undefined;
  const onFreeTrial = !!freeTrial || (!!trialSeed && provider === AgentProvider.OPENCODE && !!openCodeFreeModel(model ?? ''));
  const recordTrialConsent = freeTrial && (await assertFreeTrialOffered(db, ownerId, runnerId, workspace && { env }, freeTrial)).recordConsent;
  const runner = machine?.runner ?? await db.runner.findFirst({ where: { id: runnerId, ownerId }, select: RUNNER });
  const permissionMode = startMode(runner, engine, dto, input.accountPermissionMode);
  assertRuntime(runner, engine, model, dto, input.accountPermissionMode);

  // A session spends at most one runner-local account. Persist only its engine's pick, just as dispatch reads it.
  const login = credential.kind === 'login' && isAccountEngine(credential.engine) ? credential.engine : null;
  const column = login && ACCOUNT_CHOICE[login];
  const pinned = column ? dto[column] : undefined;
  let account = pinned ?? null;
  let accountDeferred = false;
  if (login && runner && column) {
    const healthy = pinned == null ? await withAccountHealth(db, ownerId, runnerId, runner, now) : runner;
    if (pinned == null && automaticAccount(login, workspace, healthy, now)) {
      account = automaticAccount(login, workspace, await withActiveSessions(db, runnerId, healthy, now), now);
    }
    const spent = runAccount(login, env, { ...workspace, [column]: account ?? workspace?.[column] }, healthy, now);
    accountDeferred = !!runnerAccountPausedUntil(healthy.accountPauses, login, spent, now)
      || !!planUsageBlockedUntil(weighedPlanUsage(healthy.planUsage, healthy.engines), login, now, spent, model);
  }
  const bringsOwnCredentials = credential.kind === 'key' || credential.kind === 'pool';
  if (runner && engine === AgentProvider.CLAUDE && credentialIsAnthropicBound(regionCredentialOf(credential))) {
    const region = claudeRegionCreateRefusal(runner, runnerId, now);
    if (region) throw new ClaudeRegionConflict(region);
  }
  if (runner) {
    const refusal = signedOutEngineRefusal({
      runtime: engine, bringsOwnCredentials, workspaceEnv: env, runner, nowMs: now.getTime(),
      accounts: { ...workspace, ...(column && account ? { [column]: account } : {}) },
    });
    if (refusal) throw new EngineSignedOutConflict(engine, refusal, runnerId, engineSignInAction(engine, runner));
    if (runner.managedRunner) {
      await assertManagedFirstSessionRuntime(db, { runnerId, runtime: engine, bringsOwnCredentials, freeTrial: onFreeTrial, workspaceEnv: env, runner });
    }
  }
  if (input.taskRoute && runner && engine === AgentProvider.CLAUDE && login === AgentProvider.CLAUDE) {
    const refusal = claudeRunAutoRefusal({ model: dto.model ?? null, runner: { ...runner, name: runner.displayName || runner.name } },
      'start', { taskId: dto.taskId });
    if (refusal) throw new BadRequestException(refusal);
  }
  const online = runnerIsOnline(runner, now.getTime());
  const catalog = model && online && !ownModelSpace(credential, engine) ? runtimeCatalogModels(runner?.modelCatalog, engine) : undefined;
  const readiness = assessMachineReadiness({
    online, wakeable: managed?.comingBack === true, cloneState: machine?.cloneState ?? null,
    workDirFreeBytes: machine?.workDirFreeBytes ?? null, minFreeDiskMb: runner?.minFreeDiskMb ?? null,
    accountDeferred: accountDeferred || !!route?.hold, modelMissing: !!catalog && !catalog.some(row => row.value === model),
  });
  return {
    runnerId, machineId: machine?.id, ...readiness, recordTrialConsent, seedMachine, route,
    diskShort: diskBelowFloor(machine?.workDirFreeBytes, runner?.minFreeDiskMb),
    columns: {
      engine, provider, providerBuiltin, model, permissionMode,
      effort: normalizeEffortForProvider(engine, dto.effort ?? input.accountEffort),
      ...(onFreeTrial ? { freeTrial: true } : {}),
      codexAccount: login === 'codex' ? account : null, codexAccountPinned: login === 'codex' && pinned != null,
      claudeAccount: login === 'claude' ? account : null, claudeAccountPinned: login === 'claude' && pinned != null,
      antigravityAccount: login === 'antigravity' ? account : null, antigravityAccountPinned: login === 'antigravity' && pinned != null,
      kimiAccount: login === 'kimi' ? account : null, kimiAccountPinned: login === 'kimi' && pinned != null,
      cursorAccount: login === 'cursor' ? account : null, cursorAccountPinned: login === 'cursor' && pinned != null,
    },
  };
}

export async function resolveWorkspaceMachineStart(
  db: PrismaService, deps: EngineProviderDeps, input: SessionStartInput, placement: MachinePlacement, explain = false,
) {
  const workspaceId = input.dto.workspaceId;
  if (!workspaceId) throw new BadRequestException('machine selection requires workspaceId');
  const active = await db.workspaceMachine.findMany({
    where: { workspaceId, ownerId: input.ownerId, deletedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], select: MACHINE,
  });
  const candidates = workspaceMachineCandidates(active, placement);
  const assessed: MachineAssessment<Awaited<ReturnType<typeof resolveSessionMachineStart>>>[] = [];
  for (const machine of candidates) {
    try {
      const start = await resolveSessionMachineStart(db, deps, input, machine.runnerId, machine);
      assessed.push({ machine, start, pass: start.pass });
      if (start.pass === 1 && !explain) break;
    } catch (error) {
      if (!(error instanceof HttpException) || ![400, 409].includes(error.getStatus())) throw error;
      assessed.push({ machine, refusal: error });
    }
  }
  const excludedManual = placement.machineId || placement.assignedRunnerId || placement.forkRunnerId
    ? [] : active.filter(m => m.schedulingMode === 'MANUAL');
  const start = selectWorkspaceMachine(assessed, excludedManual);
  // Only automatic placement passes over higher-priority attachments. Explicit and fork picks
  // have no fallback. Persist the reasons from this decision, before health or priority can change.
  const higherPriority = placement.machineId || placement.assignedRunnerId || placement.forkRunnerId
    ? [] : active.slice(0, active.findIndex(machine => machine.id === start.machineId));
  const describe = (machine: Machine) => {
    const entry = assessed.find(row => row.machine.id === machine.id);
    if (!entry) return excludedManual.includes(machine)
      ? refusalDetail({ machine, refusal: machineManualOnly(machine.runner.displayName || machine.runner.name) })
      : null;
    if ('refusal' in entry) return refusalDetail(entry);
    return {
      machineId: machine.id, runnerId: machine.runnerId, name: machine.runner.displayName || machine.runner.name,
      pass: entry.pass, reason: entry.start.reason,
    };
  };
  const skippedMachines = higherPriority.map(describe).filter(row => row !== null)
    .map(({ machineId, runnerId, name, reason }) => ({
      machineId, runnerId, name,
      reason: typeof reason === 'string' ? reason : 'This machine could not start the session.',
    }));
  return { ...start, machines: explain ? active.map(describe).filter(row => row !== null) : [], skippedMachines };
}
