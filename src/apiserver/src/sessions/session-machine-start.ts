import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AgentProvider, PermissionMode, ROOT_FALLBACK_PERMISSION_MODE, ROOT_REFUSED_PERMISSION_MODES,
  credentialIsAnthropicBound, isAccountEngine, openCodeFreeModel, planUsageBlockedUntil,
} from '@orbit/shared';

import { runnerAccountPausedUntil } from '../common/account-pause';
import { diskBelowFloor } from '../common/runner-disk-gate';
import { runnerDiskPressureSaturatedSql } from '../common/runner-disk-pressure-gate';
import { resolvePermissionMode } from '../common/permission-mode';
import { cursorDefaultPermissionMode } from '../common/permission-semantics';
import { runModelOn, runtimeCatalogModels } from '../common/runtime-model';
import { sessionHeldSql } from '../common/session-release';
import { runnerActiveTurns, runnerBackgroundHeldSessions, runnerSubagentSlots } from '../common/session-tree-sql';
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
import { loginsFor, noLoginHere, RUNNER_LOGINS } from '../providers/runner-logins';
import { teamCloudCredentialForEngine } from '../providers/team-cloud-key';
import {
  cursorRunnerRefusal, DSH_RUNNER_UPGRADE_ERROR, dshRuntimeUnavailable, GROK_RUNNER_UPGRADE_ERROR, PI_RUNNER_UPGRADE_ERROR,
} from '../runner-api/runner-provider-support';
import { MACHINE_ADDED, machineRefusal, runnersTaking } from '../runners/added-runner';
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
  capabilitiesReportedAt: true, region: true, minFreeDiskMb: true, modelCatalog: true, runtimeDefaultModels: true, ...RUNNER_LOGINS,
  managedRunner: { select: { id: true, managementState: true, nextAttemptAt: true, lastError: true, assignedToId: true, teamShared: true } },
} as const satisfies Prisma.RunnerSelect;

const MACHINE = {
  id: true, runnerId: true, schedulingMode: true, position: true, createdAt: true, env: true,
  cloneState: true, workDir: true, workDirExists: true, workDirFreeBytes: true, workDirIsGit: true, gitRemotes: true, runner: { select: RUNNER },
  ...MACHINE_ADDED,
} as const satisfies Prisma.WorkspaceMachineSelect;
type Machine = Prisma.WorkspaceMachineGetPayload<{ select: typeof MACHINE }>;
type Runner = Machine['runner'];

export interface SessionStartInput {
  ownerId: string;
  /** Whom the session is for: a member's own runner takes nobody else's work until they open it, and it runs on their
   *  logins alone (docs/team-design.md §6.1, §6.2). */
  requestedById: string | null;
  dto: CreateSessionDto;
  workspace?: AccountWorkspace;
  anchor?: () => Promise<AnchorSeed | null>;
  accountPermissionMode?: PermissionMode;
  accountEffort?: string;
  freeTrial: FreeTrialRequest | null;
  newWorkspaceTrialSeed?: AgentProviderSeed | null;
  worktree?: 'wiki' | 'fork';
  sourceRemote?: string;
  sourceRepoUrl?: string;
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
  if (input.sourceRepoUrl && machine?.workDirExists === true && machine.workDirIsGit === false) {
    const name = machine.runner.displayName || machine.runner.name;
    throw new ConflictException({
      code: 'SOURCE_WORK_DIR_NOT_GIT',
      message: `The work folder "${machine.workDir}" on ${name} is not a git checkout of the project's repository (${input.sourceRepoUrl}). `
        + 'Clone the project repository into the work folder, point the workspace at a clone, or remove the project’s codebase binding.',
      workDir: machine.workDir, repoUrl: input.sourceRepoUrl,
    });
  }
  if (input.sourceRemote && machine?.workDirIsGit !== false && machine?.gitRemotes && typeof machine.gitRemotes === 'object' && !Array.isArray(machine.gitRemotes)) {
    const remotes = machine.gitRemotes as Record<string, unknown>;
    if (!(input.sourceRemote in remotes)) {
      const name = machine.runner.displayName || machine.runner.name;
      throw new ConflictException({
        code: 'SOURCE_REMOTE_MISSING',
        message: `This project's code comes from \`${input.sourceRemote}\`, but the checkout on ${name} has no \`${input.sourceRemote}\` remote. Add it there, choose another machine, or mark the task as not needing code.`,
      });
    }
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
  let { engine, provider, providerBuiltin, credential } = resolved;
  const model = resolved.model ?? trialSeed?.model ?? undefined;
  const onFreeTrial = !!freeTrial || (!!trialSeed && provider === AgentProvider.OPENCODE && !!openCodeFreeModel(model ?? ''));
  const recordTrialConsent = freeTrial && (await assertFreeTrialOffered(db, ownerId, runnerId, workspace && { env }, freeTrial)).recordConsent;
  const row = machine?.runner
    ?? await db.runner.findFirst({ where: { id: runnerId, ...runnersTaking(ownerId, input.requestedById) }, select: RUNNER });
  const runner = row && loginsFor(row, input);
  const teamShared = row?.managedRunner?.teamShared === true;
  const permissionMode = startMode(runner, engine, dto, input.accountPermissionMode);
  assertRuntime(runner, engine, model, dto, input.accountPermissionMode);

  let bringsOwnCredentials = credential.kind === 'key' || credential.kind === 'pool' || credential.kind === 'orbit-models';
  // On the Team Cloud Machine, a built-in engine request runs on the team's key or pool for that engine when one exists.
  let noLogin = bringsOwnCredentials ? null : noLoginHere(engine, runner, { env, model });
  if (teamShared && !bringsOwnCredentials && noLogin) {
    const teamCred = await teamCloudCredentialForEngine(db, ownerId, engine, model, input.requestedById, now);
    if (teamCred) {
      provider = teamCred.slug;
      providerBuiltin = false;
      credential = teamCred.kind === 'key'
        ? { kind: 'key', row: teamCred.row, slug: teamCred.slug, alias: null }
        : { kind: 'pool', slug: teamCred.slug, engine: teamCred.engine };
      bringsOwnCredentials = true;
      noLogin = null;
    }
  }
  // A session spends at most one runner-local account. Persist only its engine's pick, just as dispatch reads it.
  const login = credential.kind === 'login' && isAccountEngine(credential.engine) ? credential.engine : null;
  const column = login && ACCOUNT_CHOICE[login];
  const pinned = column ? dto[column] : undefined;
  let account = pinned ?? null;
  let accountDeferred = false;
  if (login && runner && column) {
    const healthy = pinned == null ? await withAccountHealth(db, ownerId, runnerId, runner, now) : runner;
    const runModel = runModelOn(engine, model, runner);
    if (pinned == null && automaticAccount(login, workspace, healthy, now, runModel)) {
      account = automaticAccount(login, workspace, await withActiveSessions(db, runnerId, healthy, now), now, runModel);
    }
    const spent = runAccount(login, env, { ...workspace, [column]: account ?? workspace?.[column] }, healthy, now);
    accountDeferred = !!runnerAccountPausedUntil(healthy.accountPauses, login, spent, now)
      || !!planUsageBlockedUntil(weighedPlanUsage(healthy.planUsage, healthy.engines), login, now, spent, runModel);
  }
  // With no login of its requester's there (or no team key on the Team Cloud Machine) it is made all the same, and waits (queue.service.ts pausedPendingSessions).
  if (runner && engine === AgentProvider.CLAUDE && credentialIsAnthropicBound(regionCredentialOf(credential))) {
    const region = claudeRegionCreateRefusal(runner, runnerId, now);
    if (region) throw new ClaudeRegionConflict(region);
  }
  if (runner && !noLogin) {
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
    noLogin, accountDeferred: accountDeferred || !!route?.hold, modelMissing: !!catalog && !catalog.some(row => row.value === model),
  });
  return {
    runnerId, machineId: machine?.id, ...readiness, recordTrialConsent, seedMachine, route,
    teamShared,
    noTeamKey: teamShared ? noLogin : null,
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

type Start = Awaited<ReturnType<typeof resolveSessionMachineStart>>;

const NO_FREE_SLOT = 'All of its slots are busy.';
const DISK_BUSY = 'Its disk is overloaded.';
const OTHER_MODEL = 'It would run a different model than the first machine.';
const STILL_SILENT = 'The run this one replaces was lost on it, and it is still not answering.';
const ASLEEP = 'It is asleep and would have to wake up first.';

/** A runner's slots as a new session finds them: busy with turns, background jobs and SubAgents, and sessions
 *  already queued ahead of it. Turns plus holders is the claim's own count (queue.service.ts); the queued ones are
 *  ahead of a new session in the claim's order. */
export interface SlotUse { busy: number; waiting: number; total: number }

interface MachineLoad extends SlotUse { diskSaturated: boolean }

async function slotUse(db: PrismaService, runnerId: string): Promise<MachineLoad> {
  const id = Prisma.sql`${runnerId}::uuid`;
  const [row] = await db.$queryRaw<MachineLoad[]>`
    SELECT (${runnerActiveTurns(id)} + ${runnerBackgroundHeldSessions(id)} + ${runnerSubagentSlots(id)})::int AS busy, (
      SELECT count(*) FROM "session" queued
      WHERE queued."assigned_runner_id" = ${id} AND ${sessionHeldSql('queued')} AND queued."turn_state" = 'QUEUED'
    )::int AS waiting, (SELECT r."max_concurrent" FROM "runner" r WHERE r.id = ${id}) AS total,
      ${runnerDiskPressureSaturatedSql(id)} AS "diskSaturated"
  `;
  return row ?? { busy: 0, waiting: 0, total: 0, diskSaturated: false };
}

/** One machine a new session did not start on, and why, as the session records it (`session.skipped_machines`). */
// A type, not an interface, so it stays assignable to the JSON column (an interface has no index signature).
export type SkippedMachineRecord = {
  machineId: string;
  runnerId: string;
  name: string;
  reason: string;
  /** On the machine whose slots were all busy: how many it has. */
  fullSlots?: number;
};

const hasFreeSlot = ({ busy, waiting, total }: SlotUse) => busy + waiting < total;

/** The model a session runs on this runner: its own, else the runner's default for its engine. Unknown is undefined. */
function effectiveModel(start: Start, runner: Runner): string | undefined {
  return runModelOn(start.columns.engine, start.columns.model, runner);
}

/**
 * A new session placed automatically does not wait behind a full machine while a later one could start it now. When
 * the chosen machine is online and every slot is taken, take the first later AUTO machine that is online, ready, has a
 * free slot and would run the same engine, provider and model (`start`). Otherwise `start` is null and the session
 * waits on the chosen machine; `reasons` then says why each later machine could not take it.
 * Placement only: a session never moves once it is created, so its prompt cache stays where it started.
 */
async function behindFullMachine(
  db: PrismaService, candidates: readonly Machine[], assessed: MachineAssessment<Start>[],
  assess: (machine: Machine) => Promise<MachineAssessment<Start>>, selected: Start,
): Promise<{ start: Start | null; reasons: Map<string, string>; full: SlotUse | null; later: Machine[] } | null> {
  const chosen = candidates.find(machine => machine.id === selected.machineId);
  const now = Date.now();
  if (!chosen || selected.pass !== 1 || !runnerIsOnline(chosen.runner, now)) return null;
  const chosenLoad = await slotUse(db, chosen.runnerId);
  const slotsFull = !hasFreeSlot(chosenLoad);
  const chosenDiskBusy = chosenLoad.diskSaturated && chosenLoad.busy > 0;
  if (!slotsFull && !chosenDiskBusy) return null;
  const full: SlotUse | null = slotsFull
    ? { busy: chosenLoad.busy, waiting: chosenLoad.waiting, total: chosenLoad.total }
    : null;
  const reasons = new Map([[chosen.id, slotsFull ? NO_FREE_SLOT : DISK_BUSY]]);
  const model = effectiveModel(selected, chosen.runner);
  const later = model ? candidates.slice(candidates.indexOf(chosen) + 1) : [];
  for (const machine of later) {
    const entry = assessed.find(row => row.machine.id === machine.id) ?? await assess(machine);
    if ('refusal' in entry || entry.pass !== 1) continue;
    const { columns } = entry.start;
    if (!runnerIsOnline(machine.runner, now)) {
      reasons.set(machine.id, ASLEEP);
    } else if (columns.engine !== selected.columns.engine || columns.provider !== selected.columns.provider
      || effectiveModel(entry.start, machine.runner) !== model) {
      reasons.set(machine.id, OTHER_MODEL);
    } else {
      const candidateLoad = await slotUse(db, machine.runnerId);
      if (!hasFreeSlot(candidateLoad)) {
        reasons.set(machine.id, NO_FREE_SLOT);
      } else if (candidateLoad.diskSaturated) {
        reasons.set(machine.id, DISK_BUSY);
      } else {
        return { start: entry.start, reasons, full, later };
      }
    }
  }
  return { start: null, reasons, full, later };
}

export async function resolveWorkspaceMachineStart(
  db: PrismaService, deps: EngineProviderDeps, input: SessionStartInput, placement: MachinePlacement, explain = false,
) {
  const workspaceId = input.dto.workspaceId;
  if (!workspaceId) throw new BadRequestException('machine selection requires workspaceId');
  const attached = await db.workspaceMachine.findMany({
    where: { workspaceId, ownerId: input.ownerId, deletedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], select: MACHINE,
  });
  // A member's sessions start on the team's Cloud Machine that is theirs (docs/team-design.md §6.1), and then as the agent
  // has its machines.
  const theirs = ({ runner }: Machine) => !!input.requestedById && runner.managedRunner?.assignedToId === input.requestedById;
  const active = [...attached.filter(theirs), ...attached.filter((machine) => !theirs(machine))]
    .map((machine, position) => ({ ...machine, position }));
  // The machines this session may not start on, each with why.
  const excluded: Array<{ machine: Machine; refusal: HttpException }> = active.flatMap(machine => {
    const refusal = machineRefusal(machine, input.requestedById);
    return refusal ? [{ machine, refusal }] : [];
  });
  const candidates = workspaceMachineCandidates(active, placement, excluded);
  const assessed: MachineAssessment<Start>[] = [];
  const assess = async (machine: Machine) => {
    try {
      const start = await resolveSessionMachineStart(db, deps, input, machine.runnerId, machine);
      assessed.push({ machine, start, pass: start.pass });
    } catch (error) {
      if (!(error instanceof HttpException) || ![400, 409].includes(error.getStatus())) throw error;
      assessed.push({ machine, refusal: error });
    }
    return assessed[assessed.length - 1];
  };
  for (const machine of candidates) {
    const entry = await assess(machine);
    if ('pass' in entry && entry.pass === 1 && !explain) break;
  }
  const automatic = !(placement.machineId || placement.assignedRunnerId || placement.forkRunnerId || placement.subjectRunner);
  if (automatic) {
    excluded.push(...active.filter(m => m.schedulingMode === 'MANUAL' && !excluded.some(row => row.machine === m))
      .map(machine => ({ machine, refusal: machineManualOnly(machine.runner.displayName || machine.runner.name) })));
  }
  const selected = selectWorkspaceMachine(assessed, automatic ? excluded : []);
  const behind = automatic ? await behindFullMachine(db, candidates, assessed, assess, selected) : null;
  const start = behind?.start ?? selected;
  // Only automatic placement passes over higher-priority attachments. Explicit and fork picks
  // have no fallback. Persist the reasons from this decision, before health or priority can change.
  const higherPriority = automatic ? active.slice(0, active.findIndex(machine => machine.id === start.machineId)) : [];
  const describe = (machine: Machine) => {
    const exclusion = excluded.find(row => row.machine === machine);
    if (exclusion) return refusalDetail(exclusion);
    if (machine.runnerId === placement.silentRunnerId) {
      return { machineId: machine.id, runnerId: machine.runnerId, name: machine.runner.displayName || machine.runner.name,
        pass: 3, reason: STILL_SILENT };
    }
    const entry = assessed.find(row => row.machine.id === machine.id);
    if (!entry) return null;
    if ('refusal' in entry) return refusalDetail(entry);
    return {
      machineId: machine.id, runnerId: machine.runnerId, name: machine.runner.displayName || machine.runner.name,
      pass: entry.pass, reason: behind?.reasons.get(machine.id) ?? entry.start.reason,
    };
  };
  // A session that waits behind a full machine records why no other machine took it: that machine first, then each
  // other one in priority order. One that moved records the machines passed over, the full one among them.
  const chosen = active.find(machine => machine.id === selected.machineId);
  const passedOver = behind && !behind.start && chosen && behind.later.length
    ? [chosen, ...higherPriority, ...behind.later]
    : higherPriority;
  const skippedMachines: SkippedMachineRecord[] = passedOver.map(machine => ({ machine, row: describe(machine) }))
    .filter(({ row }) => row !== null)
    .map(({ machine, row }) => ({
      machineId: row!.machineId, runnerId: row!.runnerId, name: row!.name,
      reason: typeof row!.reason === 'string' ? row!.reason : 'This machine could not start the session.',
      ...(behind?.full && machine === chosen ? { fullSlots: behind.full.total } : {}),
    }));
  const full = behind && !behind.start ? behind.full : null;
  return {
    ...start, machines: explain ? active.map(describe).filter(row => row !== null) : [], skippedMachines, full,
  };
}
