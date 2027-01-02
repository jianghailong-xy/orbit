import { ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import {
  AgentProvider,
  type AgentExecConfig,
  PermissionMode,
  RunEventType,
  type RemoteSubagentEvent,
  SUBAGENT_REMOTE_IN_PLACE_V1,
  type SubagentAttempt,
  type SubagentCandidateTarget,
  type SubagentDecision,
  type SubagentRunCreateRequest,
  type SubagentWorkspaceChoice,
  uuidToBase62,
} from '@orbit/shared';
import { Prisma } from '@prisma/client';
import {
  ALWAYS_ALLOWED_TOOLS,
  isWiderThanParent,
  runningPermissionMode,
  subagentChildMode,
} from '../common/permission-mode';
import { dispatchAllowedTools } from '../common/permission-rules';
import { normalizeEffortForRuntimeModel } from '../common/runtime-provider';
import { accountOnRunner, DEFAULT_ACCOUNT } from '../providers/account';
import { claimTrialByKey } from '../providers/account-health.service';
import { claimPermissionMode } from '../queue/claim-permission-mode';
import { isBuiltinProvider, resolveProviderExec } from '../providers/custom-provider';
import { dispatchKeyRow } from '../providers/engine-provider';
import { withKeyGatewayToken } from '../providers/key-gateway';
import { ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';
import { continuesOnOrbitModels } from '../providers/orbit-models-credit';
import { accountLabel } from '../providers/plan-usage-accounts';
import { loginsFor, machineLoginClaimFields, RUNNER_LOGINS } from '../providers/runner-logins';
import {
  conditionRunAllowedTools, conditionRunRunnerRefusal, runAccessLevel, runTrigger, scheduleRunAgentFields, scheduleRunDisallowedTools,
} from '../schedules/schedule-access';
import type { PrismaService } from '../prisma/prisma.service';
import { onlyPersonOf, RUNNER_NOT_OPENED, runnersIn, runnersNotTaking, sessionsServed } from '../runners/added-runner';
import { RUNNER_PRESENCE, runnerIsOnline, runnerOfflineSql } from '../runners/runner-presence';
import {
  routeSubagent,
  subagentCandidateRefusal,
  subagentRunnableModels,
  type SubagentFallback,
  type SubagentProvider,
  type SubagentRoutingDecision,
} from '../tasks/model-routing';
import { engineState, routedAccount, taskRouteReads } from '../tasks/task-route-decision';
import { normalizeRepoUrl } from '../wiki/wiki.service';
import { agentProviderSeed, type AgentProviderSeed } from '../workspaces/workspace-provider';
import { stripNul } from './strip-nul';
import { appliedDecision, attemptsOf, fallbackCandidates, noProviderMessage, TRIAL_HELD_REASON, trialSubject } from './subagent-run';
import { CONTINUED_ON_ORBIT_MODELS, continuedOnOrbitModels, subagentRouteInput, type SubagentPlanUsageReader, type SubagentRouteArgs } from './subagent-route';
import { preferencesHolderOf, SESSION_ASKER, WORK_PEOPLE, WORK_PREFERENCES } from '../auth/work-people';
import { sessionReleasedSql } from '../common/session-release';
import { assertEngineSession } from '../sessions/engine-session';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';

/**
 * Cross-workspace SubAgents (docs/subagent-design.md §10): a delegate call that runs on another workspace of the
 * owner's account, on that workspace's own runner, and returns text only.
 *
 *   - Which workspace (§10.1): the one the call names, or, for `needs`, the owner's enabled workspaces of the
 *     parent's repository whose runner is online and reports every needed capability, the one with the most quota
 *     headroom first, then the Agents list's order; otherwise the parent's own machine.
 *   - What it runs on (§10.3, planRemoteSubagent): judged on the target runner's engines, logins and quota — a named
 *     model as named or refused, else the target workspace's default engine while it is usable (a default billed per
 *     token only after that runner's subscriptions), else routed there.
 *   - The hand-over (§10.2): the run is written with `target_runner_id`, that runner's heartbeat lists it, and the
 *     runner claims it for the candidate the run was opened on, in the shape a session claim has.
 *   - The events (§10.3): only the target runner may relay them. They are stored rewritten — nested under the
 *     delegate call, child tool ids prefixed with the run id — and the parent's runner emits them into the parent's
 *     stream, which only it numbers.
 */

/** Why a workspace can or cannot take a SubAgent, as the refusals and the decision's reason say it. */
interface WorkspaceCandidate {
  id: string;
  name: string;
  runnerId: string | null;
  workDir: string | null;
  inPlace: boolean;
  /** What it lacks, English; empty when it can run the SubAgent. */
  lacks: string[];
  /** Quota headroom of its default engine's account, in percent left; null when unknown. */
  headroom: number | null;
}

export type SubagentWorkspacePick =
  | { kind: 'local'; reason: string | null }
  | {
    kind: 'remote';
    /** inPlace: its work dir is not a git repository, so the read-only run goes in the work dir itself (§10.2). */
    workspace: { id: string; name: string; runnerId: string; workDir: string | null; inPlace: boolean; machineId?: string };
    reason: string;
  };

const CANDIDATE_SELECT = {
  id: true,
  name: true,
  enabled: true,
  repoUrl: true,
  workDir: true,
  workDirIsGit: true,
  subagentsEnabled: true,
  runnerId: true,
  runner: { select: { id: true, status: true, capabilities: true, lastHeartbeatAt: true, presence: { select: RUNNER_PRESENCE } } },
} satisfies Prisma.WorkspaceSelect;
type CandidateRow = Prisma.WorkspaceGetPayload<{ select: typeof CANDIDATE_SELECT }>;

function refusal(status: HttpStatus, code: string, message: string): HttpException {
  return new HttpException({ statusCode: status, code, message }, status);
}

/** The repository a workspace works on, as one codebase is compared with another; null when it names none. */
function repoOf(url: string | null | undefined): string | null {
  const trimmed = (url ?? '').trim();
  return trimmed ? normalizeRepoUrl(trimmed) : null;
}

/** The needed capabilities, trimmed, without blanks or repeats. */
export function neededCapabilities(needs: readonly string[] | undefined): string[] {
  return [...new Set((needs ?? []).map((need) => need.trim()).filter(Boolean))];
}

/**
 * The refusal for a SubAgent that may change files, handed to a workspace whose work dir is not a git repository
 * (§10.2). It names the ways that leave that directory as it is, and warns off the one that does not: `git init` and a
 * first commit would change it, and commit whatever it holds, its secrets included.
 */
export function notGitRefusal(name: string): HttpException {
  return refusal(
    HttpStatus.CONFLICT,
    'SUBAGENT_WORKSPACE_NOT_GIT',
    `${name}'s work directory is not a git repository. A SubAgent that may change files runs in a worktree of its own, ` +
      `so it cannot run there; a read-only one (type "explore", or a definition with readonly: true) runs in the work ` +
      `directory itself. Delegate the work as read-only, or open a session on ${name}. Do not make that directory a git ` +
      'repository to get round this: git init and a first commit change it, and commit whatever it holds, secrets included.',
  );
}

/** Why a target runner cannot run a read-only SubAgent in a work dir that is not a git repository; null when it can. */
function inPlaceLack(row: Pick<CandidateRow, 'runner'>): string | null {
  return row.runner?.capabilities?.includes(SUBAGENT_REMOTE_IN_PLACE_V1)
    ? null
    : 'its work directory is not a git repository, and its runner is too old to run a read-only SubAgent in it';
}

/** What a member's own runner lacks for somebody else's SubAgent until they open it (docs/team-design.md §6.1). */
export const NOT_TAKING = "its runner is another member's own and is not open to the team";

/**
 * Whom a SubAgent of this session is for on a member's own runner that is not open: the one the session is for
 * (onlyPersonOf), unless a message of somebody else's is being worked on.
 */
/** Whether a session runs on Orbit's own models, which alone may send a SubAgent to them (docs/orbit-models-design.md §7). */
export async function sessionOnOrbitModels(db: Pick<Prisma.TransactionClient, 'session'>, sessionId: string): Promise<boolean> {
  return (await db.session.findUnique({ where: { id: sessionId }, select: { provider: true } }))?.provider === ORBIT_MODELS_PROVIDER_SLUG;
}

export async function subagentPerson(db: Pick<Prisma.TransactionClient, 'session'>, sessionId: string): Promise<string | null> {
  const session = await db.session.findUnique({ where: { id: sessionId }, select: SESSION_ASKER });
  const person = session && onlyPersonOf(session);
  return session?.turns.every((turn) => turn.sentById === person) ? person : null;
}

/** What one workspace lacks for this SubAgent, English, in the order a person would fix them. */
function lacksOf(row: CandidateRow, needs: readonly string[], readonly: boolean, now: number): string[] {
  const lacks: string[] = [];
  if (row.workDirIsGit === false && !readonly) lacks.push('its work directory is not a git repository, and the SubAgent may change files');
  if (!row.subagentsEnabled) lacks.push('SubAgents are turned off for it');
  if (!row.runner || !runnerIsOnline(row.runner, now)) lacks.push('its runner is offline');
  else {
    const reported = new Set(row.runner.capabilities ?? []);
    const missing = needs.filter((need) => !reported.has(need));
    if (missing.length) lacks.push(`its runner does not report ${missing.join(', ')}`);
    const inPlace = row.workDirIsGit === false && readonly ? inPlaceLack(row) : null;
    if (inPlace) lacks.push(inPlace);
  }
  return lacks;
}

/** Percent left on the account the workspace's default engine would run on for that person; null when that is not known. */
async function headroomOf(
  db: Prisma.TransactionClient, ownerId: string, requestedById: string | null, workspaceId: string, now: Date,
): Promise<number | null> {
  const reads = taskRouteReads(db as unknown as PrismaService, ownerId, now);
  const [agent, seed] = await Promise.all([reads.workspace(workspaceId), reads.seed(workspaceId)]);
  if (!agent?.runnerId) return null;
  const runner = await reads.runner(agent.runnerId, requestedById);
  if (!runner) return null;
  const engine = seed.engine;
  if (engine !== AgentProvider.CLAUDE && engine !== AgentProvider.CODEX) return null;
  const quota = engineState(engine, agent, runner, now).quota;
  return quota ? Math.max(0, 100 - quota.utilization) : null;
}

/**
 * Choose where a delegate call runs (docs/subagent-design.md §10.1). Throws the refusal, in English, when the named
 * workspace cannot take it or no workspace matches `needs`; answers `local` for the parent's own machine.
 */
export async function chooseSubagentWorkspace(
  db: Prisma.TransactionClient,
  args: {
    ownerId: string;
    /** Who asked for the parent session, on whose logins it runs (`SubagentRouteArgs.requestedById`). */
    requestedById: string | null;
    /** Whom the SubAgent is for, which decides whose own runner may take it before it is open (subagentPerson). */
    person?: string | null;
    parentWorkspaceId: string | null;
    parentRunnerId?: string;
    workspace?: string;
    machine?: string;
    routeOnMachine?: (pick: Extract<SubagentWorkspacePick, { kind: 'remote' }>) => Promise<void>;
    needs?: readonly string[];
    /** A read-only SubAgent may run in a work dir that is not a git repository, in that directory itself (§10.2). */
    readonly?: boolean;
    now?: Date;
  },
): Promise<SubagentWorkspacePick> {
  const readonly = args.readonly === true;
  const named = args.workspace?.trim() ?? '';
  const needs = neededCapabilities(args.needs);
  const machine = args.machine?.trim();
  if (args.machine !== undefined && (args.workspace !== undefined || args.needs !== undefined || !machine)) {
    throw refusal(HttpStatus.BAD_REQUEST, 'SUBAGENT_MACHINE_PLACEMENT', 'Specify a machine name or id without workspace or needs.');
  }
  if (!machine && !named && needs.length === 0) return { kind: 'local', reason: null };
  const now = args.now ?? new Date();
  const needText = needs.join(', ');
  const notTaking = await runnersNotTaking(db, args.ownerId, args.person ?? null);

  if (named) {
    // A name the owner gave: never the Drive-chat workspace's (visible-workspace.ts).
    const row = await db.workspace.findFirst({
      where: { ownerId: args.ownerId, name: named, ...VISIBLE_WORKSPACE },
      orderBy: [{ enabled: 'desc' }, { createdAt: 'asc' }],
      select: CANDIDATE_SELECT,
    });
    if (!row) {
      throw refusal(HttpStatus.NOT_FOUND, 'SUBAGENT_WORKSPACE_NOT_FOUND', `No workspace named "${named}" in this account.`);
    }
    if (row.id === args.parentWorkspaceId) {
      return { kind: 'local', reason: null };
    }
    if (row.workDirIsGit === false && !readonly) throw notGitRefusal(row.name);
    if (!row.subagentsEnabled) {
      throw refusal(
        HttpStatus.FORBIDDEN,
        'SUBAGENTS_DISABLED_ON_TARGET',
        `SubAgents are turned off for ${row.name}. Turn them on in its agent settings, or do the work in this session.`,
      );
    }
    if (!row.enabled) {
      throw refusal(HttpStatus.CONFLICT, 'SUBAGENT_WORKSPACE_DISABLED', `${row.name} is disabled.`);
    }
    if (!row.runner || !row.runnerId || !runnerIsOnline(row.runner, now.getTime())) {
      throw refusal(HttpStatus.CONFLICT, 'SUBAGENT_WORKSPACE_OFFLINE', `${row.name}'s runner is offline.`);
    }
    if (notTaking.has(row.runnerId)) throw refusal(HttpStatus.CONFLICT, RUNNER_NOT_OPENED, `${row.name} cannot run this SubAgent: ${NOT_TAKING}.`);
    const lacks = lacksOf(row, needs, readonly, now.getTime());
    if (lacks.length) {
      throw refusal(HttpStatus.CONFLICT, 'SUBAGENT_WORKSPACE_LACKS_NEEDS', `${row.name} cannot run this SubAgent: ${lacks.join('; ')}.`);
    }
    return {
      kind: 'remote',
      workspace: { id: row.id, name: row.name, runnerId: row.runnerId, workDir: row.workDir, inPlace: row.workDirIsGit === false },
      reason: `Named by the delegate call: ${row.name}` + (needs.length ? `, whose runner reports ${needText}` : '') +
        (row.workDirIsGit === false ? ', read-only in its work directory, which is not a git repository' : ''),
    };
  }

  const parent = args.parentWorkspaceId
    ? await db.workspace.findFirst({
      where: { id: args.parentWorkspaceId, ownerId: args.ownerId, ...VISIBLE_WORKSPACE },
      select: {
        id: true, repoUrl: true, name: true, source: true,
        machines: {
          where: { deletedAt: null },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
          select: {
            id: true, runnerId: true, schedulingMode: true, cloneState: true, workDir: true,
            runner: { select: { ...CANDIDATE_SELECT.runner.select, name: true, displayName: true } },
          },
        },
      },
    })
    : null;
  if (machine && parent?.source !== 'GITHUB') {
    throw refusal(HttpStatus.CONFLICT, 'WORKSPACE_SINGLE_MACHINE',
      'Local-folder workspaces run on one machine. Create a workspace from GitHub to schedule across machines.');
  }
  if (parent?.source === 'GITHUB') {
    const attached = machine
      ? [parent.machines.find((m) => [m.id, m.runnerId, uuidToBase62(m.id), uuidToBase62(m.runnerId)].includes(machine))
        ?? parent.machines.find((m) => m.runner.name === machine || m.runner.displayName === machine)].filter((m) => m != null)
      : parent.machines;
    if (machine && attached.length === 0) {
      throw refusal(HttpStatus.CONFLICT, 'NO_MATCHING_MACHINE', `No active machine named "${machine}" is attached to ${parent.name}.`);
    }
    if (!machine && args.parentRunnerId) {
      const runner = await db.runner.findFirst({
        where: { id: args.parentRunnerId, ...runnersIn(args.ownerId) }, select: { capabilities: true },
      });
      if (runner && needs.every((need) => runner.capabilities.includes(need))) return { kind: 'local', reason: null };
    }
    const lacked: string[] = [];
    for (const m of attached) {
      const label = m.runner.displayName || m.runner.name;
      if (machine && m.runnerId === args.parentRunnerId) return { kind: 'local', reason: null };
      if (m.schedulingMode === 'MANUAL' && machine) {
        throw refusal(HttpStatus.CONFLICT, 'MACHINE_MANUAL_ONLY',
          `${label} is set to manual-only and cannot be scheduled by an agent.`);
      }
      const lacks: string[] = [];
      if (m.runnerId === args.parentRunnerId) lacks.push('its runner is already hosting the parent but does not meet its needs');
      if (m.schedulingMode === 'MANUAL') lacks.push('it is manual-only');
      if (notTaking.has(m.runnerId)) lacks.push(NOT_TAKING);
      if (!runnerIsOnline(m.runner, now.getTime())) lacks.push('its runner is offline');
      if (m.cloneState !== 'READY') lacks.push('its clone is not ready');
      const missing = needs.filter((need) => !m.runner.capabilities.includes(need));
      if (missing.length) lacks.push(`its runner does not report ${missing.join(', ')}`);
      if (!lacks.length) {
        const pick = {
          kind: 'remote' as const,
          workspace: { id: parent.id, name: parent.name, runnerId: m.runnerId, workDir: m.workDir, inPlace: false, machineId: m.id },
          reason: machine ? `Named by the delegate call: ${label}` : `${label} reports ${needText}`,
        };
        try {
          if (!machine) await args.routeOnMachine?.(pick);
          return pick;
        } catch (error) {
          if (!(error instanceof HttpException) || error.getStatus() !== HttpStatus.CONFLICT) throw error;
          lacks.push((error.getResponse() as { message?: string }).message ?? error.message);
        }
      }
      lacked.push(`${label}: ${lacks.join('; ')}`);
    }
    if (machine || parent.machines.length !== 1) {
      throw refusal(HttpStatus.CONFLICT, 'NO_MATCHING_MACHINE',
        `No attached machine in ${parent.name} can run this SubAgent.` +
          (lacked.length ? ` What each lacked: ${lacked.join(' / ')}.` : ' No machine is attached.'));
    }
  }
  const parentRepo = repoOf(parent?.repoUrl);

  // By capability: the owner's enabled workspaces in the Agents list's order (position, then creation).
  const rows = await db.workspace.findMany({
    // Never the owner's Drive-chat workspace, which takes no session but a Drive chat (visible-workspace.ts).
    where: { ownerId: args.ownerId, enabled: true, ...VISIBLE_WORKSPACE },
    orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
    select: CANDIDATE_SELECT,
  });
  const candidates: WorkspaceCandidate[] = [];
  for (const row of rows) {
    // N5 searches legacy duplicates, not the parent workspace's compatibility runner pointer.
    if (parent?.source === 'GITHUB' && row.id === parent.id) continue;
    const lacks = lacksOf(row, needs, readonly, now.getTime());
    if (row.runnerId && notTaking.has(row.runnerId)) lacks.push(NOT_TAKING);
    const repo = repoOf(row.repoUrl);
    if (!parentRepo || !repo) lacks.unshift(repo ? "this session's workspace has no repository URL" : 'it has no repository URL');
    else if (repo !== parentRepo) lacks.unshift(`it works on another repository (${repo})`);
    candidates.push({
      id: row.id,
      name: row.name,
      runnerId: row.runnerId,
      workDir: row.workDir,
      inPlace: row.workDirIsGit === false,
      lacks,
      headroom: lacks.length ? null : await headroomOf(db, args.ownerId, args.requestedById, row.id, now),
    });
  }
  const able = candidates.filter((c) => c.lacks.length === 0);
  if (able.length === 0) {
    const lines = candidates.map((c) => `${c.name}: ${c.lacks.join('; ')}`);
    throw refusal(
      HttpStatus.CONFLICT,
      'SUBAGENT_NO_WORKSPACE_MATCHES',
      `No workspace of this repository can run a SubAgent that needs ${needText}.` +
        (lines.length ? ` What each lacked:\n- ${lines.join('\n- ')}` : ' This account has no enabled workspace.'),
    );
  }
  // The most headroom first; a workspace whose quota is unknown after every known one; ties keep the list's order.
  const ranked = able
    .map((c, index) => ({ c, index }))
    .sort((a, b) => {
      const ha = a.c.headroom ?? -1;
      const hb = b.c.headroom ?? -1;
      return hb - ha || a.index - b.index;
    })
    .map(({ c }) => c);
  const pick = ranked[0];
  const reason = able.length === 1
    ? `Needs ${needText}: ${pick.name} is the only workspace of this repository whose runner reports it`
    : pick.headroom !== null
      ? `Needs ${needText}: ${pick.name} has the most quota headroom (${Math.round(pick.headroom)}% left) of the ` +
        `${able.length} workspaces of this repository whose runners report it`
      : `Needs ${needText}: ${pick.name} comes first in the Agents list of the ${able.length} workspaces of this ` +
        'repository whose runners report it, none of whose quota is known';
  if (pick.id === args.parentWorkspaceId) return { kind: 'local', reason };
  return {
    kind: 'remote',
    workspace: { id: pick.id, name: pick.name, runnerId: pick.runnerId!, workDir: pick.workDir, inPlace: pick.inPlace },
    reason,
  };
}

/** What a remote run keeps of the delegate call that the target runner needs (`subagent_run.remote`). */
export interface SubagentRemoteFacts {
  prompt: string;
  readonly?: boolean;
  permissionMode?: string;
  needs?: string[];
  /** The earlier remote run whose conversation this one continues (§10.2). */
  resumeOf?: string;
  /** Read-only, in the target's work dir itself, which is not a git repository (§10.2). */
  inPlace?: boolean;
}

export function remoteFactsOf(value: unknown): SubagentRemoteFacts {
  const facts = (value ?? {}) as Partial<SubagentRemoteFacts>;
  return {
    prompt: typeof facts.prompt === 'string' ? facts.prompt : '',
    ...(facts.readonly === true ? { readonly: true } : {}),
    ...(typeof facts.permissionMode === 'string' ? { permissionMode: facts.permissionMode } : {}),
    ...(Array.isArray(facts.needs) ? { needs: facts.needs.filter((n): n is string => typeof n === 'string') } : {}),
    ...(typeof facts.resumeOf === 'string' ? { resumeOf: facts.resumeOf } : {}),
    ...(facts.inPlace === true ? { inPlace: true } : {}),
  };
}

/** What remoteSubagentExec answers: the claim-shaped config and what it resolved to, or why it cannot be built. */
export interface RemoteSubagentExec {
  exec?: AgentExecConfig;
  workDir?: string;
  engine?: string;
  provider?: string;
  model?: string;
  effort?: string | null;
  /** The Claude account the child launches on, when running on built-in Claude. */
  account?: string;
  /** The parent session's mode, which a read-only child's requests are answered by on the target runner. */
  parentMode?: PermissionMode;
  /** What a claim says of the target machine's own logins (machineLoginClaimFields). */
  machineLogin?: ReturnType<typeof machineLoginClaimFields>;
  /** When `exec.permissionMode` is not the mode the child asked for: what it asked for, and why (claimPermissionMode). */
  permissionModeSubstitution?: NonNullable<SubagentAttempt['permissionModeSubstitution']>;
  refusal?: string;
}

/**
 * How the target runner runs a remote SubAgent (§10.2): by default the target workspace's own default engine and
 * credential — the provider its last session ran on — on the runtime's default model; with `target`, the candidate
 * planRemoteSubagent chose on that runner instead (§10.3). A built-in Claude run is launched on `account`, the one
 * routing judged, or refused when the runner no longer reports it; absent, on the workspace's pick. Its effort and
 * tool rules, in the permission mode the parent's allows. The shape a session claim hands the runner. `refusal` when
 * nothing can run it there.
 */
export async function remoteSubagentExec(
  tx: Prisma.TransactionClient,
  args: {
    workspaceId: string;
    runnerId?: string;
    machineId?: string | null;
    parentSessionId: string;
    facts: Pick<SubagentRemoteFacts, 'readonly' | 'permissionMode'>;
    target?: SubagentCandidateTarget;
    account?: string;
  },
): Promise<RemoteSubagentExec> {
  const runnerSelect = {
    runtimeDefaultModels: true, modelCatalog: true, engines: true, defaultRemoved: true, accountPauses: true,
    planUsage: true, runsAsRoot: true, capabilities: true, ...RUNNER_LOGINS,
  } satisfies Prisma.RunnerSelect;
  const row = await tx.workspace.findUnique({
    where: { id: args.workspaceId },
    select: {
      id: true, name: true, ownerId: true, model: true, env: true, effort: true, permissionRules: true, disallowedTools: true,
      codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true,
      runnerId: true, runner: { select: runnerSelect },
    },
  });
  const machine = row && args.machineId ? await tx.workspaceMachine.findFirst({
    where: { id: args.machineId, workspaceId: row.id, ownerId: row.ownerId, runnerId: args.runnerId, deletedAt: null },
    select: { runner: { select: runnerSelect }, workDir: true, env: true, cloneState: true },
  }) : null;
  if (args.machineId && !machine) return { refusal: 'the target machine is no longer attached to the workspace' };
  if (machine && machine.cloneState !== 'READY') return { refusal: 'the target machine clone is not ready' };
  if (!row || (!machine && args.runnerId && row.runnerId !== args.runnerId)) {
    return { refusal: 'the workspace is no longer on the target runner' };
  }
  const runner = machine?.runner ?? row.runner;
  if (!runner) return { refusal: 'the target workspace has no runner' };
  const parent = await tx.session.findUnique({
    where: { id: args.parentSessionId },
    select: {
      id: true, ownerId: true, ...WORK_PEOPLE,
      engine: true, provider: true, permissionMode: true, actualPermissionMode: true, ...WORK_PREFERENCES,
      scheduleRun: { select: { accessLevel: true, trigger: true, schedule: { select: { accessLevel: true } } } },
    },
  });
  if (!parent) return { refusal: 'the parent session is gone' };
  // The logins there of the one who asked for the parent session (runner-logins.ts).
  const workspace = {
    ...row, runner: loginsFor(runner, { ownerId: row.ownerId, requestedById: parent.requestedById }), env: machine?.env ? {
      ...(row.env as Record<string, string> | null), ...(machine.env as Record<string, string>),
    } : row.env,
  };
  const target = args.target;
  const seed: AgentProviderSeed = target
    ? {
      engine: target.engine as AgentProvider,
      provider: target.provider,
      providerBuiltin: (Object.values(AgentProvider) as string[]).includes(target.provider),
    }
    : await agentProviderSeed(tx, workspace.id);
  const whose = target ? `${workspace.name}'s` : `${workspace.name}'s default`;
  if (!seed.engine) return { refusal: `${whose} provider ${seed.provider} is gone` };
  const builtin = isBuiltinProvider(seed.provider, seed.providerBuiltin);
  let keyRow = await dispatchKeyRow(tx, { ownerId: workspace.ownerId, provider: seed.provider, providerBuiltin: seed.providerBuiltin }, workspace.env);
  if (!builtin && !keyRow) {
    return { refusal: `${whose} provider ${seed.provider} is an account pool, which a remote SubAgent cannot run on yet` };
  }
  if (seed.provider === ORBIT_MODELS_PROVIDER_SLUG) {
    // Orbit models are spent by a session on them (docs/orbit-models-design.md §5.4), on a token of that session's, or by one an
    // owner lets go on there once the account's own quota has run out (§7): never by the workspace's default alone.
    if (parent.provider !== ORBIT_MODELS_PROVIDER_SLUG && !(target && await continuesOnOrbitModels(tx, parent.ownerId))) return { refusal: `${whose} provider is Orbit models, which this session does not run on` };
    keyRow = await withKeyGatewayToken(tx, parent, seed.engine, keyRow);
  }
  let resolved: ReturnType<typeof resolveProviderExec>;
  try {
    resolved = resolveProviderExec({
      engine: seed.engine,
      declaredProvider: seed.provider,
      declaredProviderBuiltin: seed.providerBuiltin,
      customRow: keyRow,
      // A trial seed (trial-default.ts) pins its free model: OpenCode's own keyless default is another one.
      sessionModel: target?.model ?? (seed.freeTrial ? seed.model ?? null : null),
      usesRuntimeDefaultModel: !target && !seed.freeTrial,
      runtimeDefaultModels: workspace.runner.runtimeDefaultModels,
      workspaceModel: workspace.model,
      modelCatalog: workspace.runner.modelCatalog,
      workspaceEnv: workspace.env as Record<string, string> | null,
      codexAccount: workspace.codexAccount,
      claudeAccount: args.account ?? workspace.claudeAccount,
      antigravityAccount: workspace.antigravityAccount,
      kimiAccount: workspace.kimiAccount,
      cursorAccount: workspace.cursorAccount,
      runner: workspace.runner,
    });
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const said = error.getResponse() as { message?: string } | string;
    return { refusal: typeof said === 'string' ? said : said.message ?? error.message };
  }
  // An account this runner does not report would run on Default, which is not the one judged.
  let launchedAccount: string | undefined;
  if (builtin && seed.provider === AgentProvider.CLAUDE) {
    launchedAccount = accountOnRunner(AgentProvider.CLAUDE, args.account ?? workspace.claudeAccount, workspace.runner, workspace.env)?.id ?? DEFAULT_ACCOUNT;
    if (args.account && launchedAccount !== args.account) {
      return { refusal: `its account ${args.account} is not signed in on its runner` };
    }
  }
  const provider = resolved.provider;
  const runnerModel = resolved.runnerModel ?? resolved.model;
  const catalog = workspace.runner.modelCatalog;
  // R3: the mode the parent is actually running in.
  const parentMode = runningPermissionMode(parent, preferencesHolderOf(parent));
  const parentEngine = parent.engine ?? parent.provider ?? provider;
  // Never wider than the parent's mode (§5.3), judged on the engine the child runs on.
  const asked = !args.facts.readonly && args.facts.permissionMode
    && !isWiderThanParent({ mode: parentMode, engine: parentEngine }, args.facts.permissionMode, provider)
    ? args.facts.permissionMode
    : null;
  // The parent's mode on every engine, read-only or not: the runner keeps a read-only child read-only (§5.3).
  const childMode = subagentChildMode(parentMode, { readonly: args.facts.readonly, asked }, provider);
  const effort = normalizeEffortForRuntimeModel(
    provider, (target ? target.effort : null) ?? workspace.effort ?? undefined, runnerModel, catalog, resolved.reasoningLevels,
  );
  // A scheduled run's SubAgent is held to the run's level, as the run is: Auto on Claude Code, the level's denials on
  // every engine (schedule-access.ts). It never waits on a card nobody is there to answer. A condition run's is held
  // as that run is: Default on Claude Code, none of the workspace's Always-allow rules, no settings files.
  const level = runAccessLevel(parent.scheduleRun);
  const trigger = runTrigger(parent.scheduleRun);
  const unheld = conditionRunRunnerRefusal(trigger, provider, workspace.runner.capabilities);
  if (unheld) return { refusal: unheld };
  // The child's mode as a claim hands a session's (claim-permission-mode.ts): Auto stays Auto on a model whose catalogue
  // row lists none; only a scheduled run, Bypass on a root runner and DeepSeek Harness's and Cursor's refusals remain.
  const handed = claimPermissionMode(provider, childMode, level, workspace.runner.runsAsRoot, trigger);
  return {
    workDir: machine?.workDir,
    exec: {
      provider,
      model: runnerModel,
      allowedTools: conditionRunAllowedTools(
        dispatchAllowedTools(provider, ALWAYS_ALLOWED_TOOLS, workspace.permissionRules ?? []), trigger, provider,
      ),
      disallowedTools: scheduleRunDisallowedTools((workspace.disallowedTools as string[] | null) ?? [], level, provider),
      permissionMode: handed.mode,
      effort,
      env: resolved.env,
      ...(scheduleRunAgentFields(null, trigger)),
    },
    engine: seed.engine,
    provider: seed.provider,
    model: resolved.model,
    effort: effort ?? null,
    ...(launchedAccount ? { account: launchedAccount } : {}),
    parentMode,
    machineLogin: machineLoginClaimFields(workspace.runner),
    ...(handed.substitution ? { permissionModeSubstitution: { ...handed.substitution, mode: handed.mode } } : {}),
  };
}

function describeTarget(c: { provider: string; engine: string | null }): string {
  return `${c.provider}${c.engine && c.engine !== c.provider ? ` (${c.engine})` : ''}`;
}

/**
 * The routed candidates a default billed per token gives way to (§10.3; owner, 2026-12-03: subscription first, then
 * API key): the ones on a subscription, in the order routing ranked them. One whose account failed to start its last
 * run or whose sign-in status is unknown on the runner is left out, as routing itself ranks a healthy key before it
 * (compareAccounts; routing-account-health-design §7.2).
 */
export function subscriptionCandidates(
  route: Pick<SubagentRoutingDecision, 'engine' | 'provider' | 'model' | 'effort' | 'fallbacks' | 'note' | 'suspect' | 'authUnknown'>,
  providers: readonly Pick<SubagentProvider, 'slug' | 'billing'>[],
): SubagentCandidateTarget[] {
  const onSubscription = (slug: string) => providers.find((entry) => entry.slug === slug)?.billing === 'subscription';
  const picked = route.engine && route.provider && route.model ? 1 : 0;
  return fallbackCandidates(route).filter((c, at) => {
    const candidate = at < picked ? route : (c as SubagentFallback);
    return onSubscription(c.provider) && !candidate.suspect && !candidate.authUnknown;
  });
}

/**
 * Where a remote SubAgent runs on its target workspace (docs/subagent-design.md §10.3), judged on the TARGET runner's
 * report — its engines, logins and quota — and the owner's SubAgent block list (§4.2):
 *
 *   - A named model (§4.1 row 1) runs as named, on the first provider × engine of the target that offers it and can
 *     start; none is 409 SUBAGENT_TARGET_CANNOT_RUN, naming why each offer is out and what the workspace can run.
 *     Never another model.
 *   - Otherwise the workspace's own default engine and model, while that engine passes the filters and can start.
 *     A default billed per token (an API key) first gives way to a subscription: the run is routed on the target
 *     runner and goes to the first routed candidate on a subscription that can start (subscriptionCandidates), the
 *     reason in the decision; with none, or with Route by tier off, the default runs. When the default cannot run,
 *     the run goes where routeSubagent would send it on the target runner, the default skipped with its reason in
 *     the decision; nothing usable is 409 NO_SUBAGENT_PROVIDER with each provider's reason. Never the parent's model.
 *
 * A built-in Claude run stays on one account, with no account moves: the one judged here — the workspace's pick or
 * Automatic's, and on a resume the one the conversation ran on (409 SUBAGENT_RESUME_CANNOT_START when it cannot) — is
 * the one the exec is built for and the one answered as `account`.
 *
 * Reads only. Throws the refusal; answers the decision, the candidate and its claim-shaped config.
 */
export async function planRemoteSubagent(
  tx: Prisma.TransactionClient,
  args: {
    ownerId: string;
    /** `SubagentRouteArgs.requestedById` and `responsibleId`, of the parent session. */
    requestedById: string | null;
    responsibleId: string | null;
    sessionId: string;
    /** The run id being opened, used to claim any due account-health trial (§6.5). */
    runId?: string;
    dto: SubagentRunCreateRequest;
    facts: SubagentRemoteFacts;
    pick: Extract<SubagentWorkspacePick, { kind: 'remote' }>;
    planUsage?: SubagentPlanUsageReader | null;
  },
): Promise<{ decision: SubagentDecision; target: SubagentCandidateTarget; built: RemoteSubagentExec; account?: string; trialOf?: string }> {
  const { pick, facts } = args;
  const ws = pick.workspace;
  const now = new Date();
  const reads = taskRouteReads(tx as unknown as PrismaService, args.ownerId, now);
  const [agent, runner, health] = await Promise.all([reads.workspace(ws.id), reads.runner(ws.runnerId, args.requestedById), reads.health()]);
  const original = facts.resumeOf
    ? await tx.subagentRun.findFirst({ where: { id: facts.resumeOf, sessionId: args.sessionId }, select: { attempts: true } })
    : null;
  /** The account the conversation this run continues is on. */
  const recorded = original ? attemptsOf(original.attempts).at(-1)?.account : undefined;
  // A run from before accounts were recorded ran on the workspace's own pick, never on Automatic's.
  const held = original ? recorded ?? agent?.claudeAccount ?? DEFAULT_ACCOUNT : undefined;
  const account = agent && runner
    ? routedAccount(AgentProvider.CLAUDE, held ? { ...agent, claudeAccount: held } : agent, runner, now, health).account ?? undefined
    : undefined;
  const cannotResume = (why: string) => refusal(
    HttpStatus.CONFLICT,
    'SUBAGENT_RESUME_CANNOT_START',
    `SubAgent run ${facts.resumeOf} cannot be continued on ${ws.name}, on the Claude account it ran on (${recorded}): ${why}.`,
  );
  if (recorded && account !== recorded) throw cannotResume('that account is not signed in on its runner');
  const seed = await agentProviderSeed(tx, ws.id);
  const named = args.dto.model?.trim() || null;
  const routeArgs: SubagentRouteArgs = {
    ownerId: args.ownerId,
    requestedById: args.requestedById,
    responsibleId: args.responsibleId,
    workspaceId: ws.id,
    runnerId: ws.runnerId,
    // The definition's model is read on the parent's machine; the target routes on the caller's word alone.
    dto: { ...args.dto, model: named ?? undefined, definitionModel: undefined },
    // Never run on: a named model is strict, and no other row of §4.1 picks the parent's model.
    parent: { engine: seed.engine ?? seed.provider, provider: seed.provider, model: '', effort: null },
    onOrbitModels: await sessionOnOrbitModels(tx, args.sessionId),
    planUsage: args.planUsage ?? null,
    runnerLabel: `${ws.name}'s runner`,
    strictNamedModel: true,
    now,
    health,
    ...(held ? { claudeAccount: held } : {}),
  };
  const input = await subagentRouteInput(tx, routeArgs);
  const build = (target?: SubagentCandidateTarget) => remoteSubagentExec(tx, {
    workspaceId: ws.id, runnerId: ws.runnerId, machineId: ws.machineId, parentSessionId: args.sessionId, facts,
    ...(target ? { target } : {}), ...(account ? { account } : {}),
  });
  /** The plan as answered: a built-in Claude run with the account it runs on, named when it is not Default. */
  const planned = (plan: { decision: SubagentDecision; target: SubagentCandidateTarget; built: RemoteSubagentExec; trialOf?: string }) => {
    if (plan.target.provider !== AgentProvider.CLAUDE || !account || !runner) return plan;
    if (account === DEFAULT_ACCOUNT) return { ...plan, account };
    const line = `Runs on the Claude account ${accountLabel(AgentProvider.CLAUDE, account, runner)} of ${ws.name}'s runner`;
    return { ...plan, account, decision: { ...plan.decision, reasons: [...plan.decision.reasons, line] } };
  };
  const placed = {
    workspace: workspaceChoice(ws, pick.reason),
    ...(args.dto.readonly ? { readonly: true } : {}),
  };
  /** The first candidate that can start on the target and claim any due trial (§6.5), and the ones passed over with why. */
  const firstThatStarts = async (candidates: SubagentCandidateTarget[], route?: SubagentRoutingDecision) => {
    const passedOver: Array<{ target: SubagentCandidateTarget; reason: string }> = [];
    for (const target of candidates) {
      const built = await build(target);
      if (!built.exec) {
        passedOver.push({ target, reason: built.refusal ?? 'it cannot be started there' });
        continue;
      }
      const isRoutePick = route && route.engine === target.engine && route.provider === target.provider
        && route.model === target.model && route.account === target.account;
      const trial = trialSubject(isRoutePick ? route : target);
      const claim = trial && args.runId ? await claimTrialByKey(tx, args.ownerId, trial, '', args.runId) : 'NOT_DUE';
      if (claim === 'HELD') {
        passedOver.push({ target, reason: TRIAL_HELD_REASON });
        continue;
      }
      return { chosen: { target, built, ...(claim === 'CLAIMED' && trial ? { trialOf: trial } : {}) }, passedOver };
    }
    return { chosen: null, passedOver };
  };
  const passedLine = (p: { target: SubagentCandidateTarget; reason: string }) =>
    `${describeTarget(p.target)}, ${p.target.model}: ${p.reason}`;

  if (named) {
    const route = routeSubagent(input);
    // A conversation on an added account is in that account's directory, which only the built-in login opens.
    const { chosen, passedOver } = await firstThatStarts(fallbackCandidates(route)
      .filter((c) => !recorded || recorded === DEFAULT_ACCOUNT || c.provider === AgentProvider.CLAUDE), route);
    if (!chosen) {
      const why = [
        ...route.candidates.map((c) => `${describeTarget(c)}: ${c.reason}`),
        ...passedOver.map(passedLine),
      ];
      if (recorded) throw cannotResume(why.join('; ') || `its Claude login does not offer ${named}`);
      const runnable = subagentRunnableModels(input).map((r) => `${describeTarget(r)}: ${r.models.join(', ')}`);
      throw refusal(
        HttpStatus.CONFLICT,
        'SUBAGENT_TARGET_CANNOT_RUN',
        `${ws.name} cannot run ${named}, the model this delegate call named` +
          (why.length ? `: ${why.join('; ')}.` : ': no usable provider there offers it.') +
          (runnable.length
            ? ` What ${ws.name} can run:\n- ${runnable.join('\n- ')}`
            : ` ${ws.name} has no usable provider to run anything on.`),
      );
    }
    const decision = appliedDecision(route, chosen.target, passedOver);
    return planned({
      decision: { ...decision, reasons: [pick.reason, ...decision.reasons], ...placed },
      target: chosen.target,
      built: chosen.built,
      ...(chosen.trialOf ? { trialOf: chosen.trialOf } : {}),
    });
  }

  const route = routeSubagent(input);
  const defaultName = `${ws.name}'s default ${describeTarget({ provider: seed.provider, engine: seed.engine })}`;
  // The workspace's own default, while its engine passes the filters on its runner and can start there.
  let skipped = seed.engine ? subagentCandidateRefusal(input, seed.provider, seed.engine, seed.model) : null;
  if (!skipped) {
    // A default billed per token runs only after the subscriptions of this runner (owner, 2026-12-03). Route by tier
    // off routes nothing, here as on the parent's own machine.
    const billing = (slug: string) => input.providers.find((entry) => entry.slug === slug)?.billing;
    const keyDefault = input.smartSelection !== false && billing(seed.provider) === 'key';
    const subscriptions = keyDefault ? await firstThatStarts(subscriptionCandidates(route, input.providers), route) : null;
    if (subscriptions?.chosen) {
      const { chosen, passedOver } = subscriptions;
      const decision = appliedDecision(route, chosen.target, passedOver);
      return planned({
        decision: {
          ...decision,
          reasons: [pick.reason, `${defaultName} is an API key: routed, subscriptions first`, ...decision.reasons],
          ...placed,
        },
        target: chosen.target,
        built: chosen.built,
        ...(chosen.trialOf ? { trialOf: chosen.trialOf } : {}),
      });
    }
    const built = await build();
    if (built.exec) {
      // If the default provider's account has a due trial, claim it so concurrent runs do not pile onto it (§6.5).
      const defaultProvider = input.providers.find((entry) => entry.slug === seed.provider);
      const defaultTrial = defaultProvider?.account?.health?.find((entry) => entry.model === null && entry.state === 'trial-due')?.subject ?? null;
      const defaultClaim = defaultTrial && args.runId
        ? await claimTrialByKey(tx, args.ownerId, defaultTrial, '', args.runId)
        : 'NOT_DUE';
      if (defaultClaim === 'HELD') {
        skipped = TRIAL_HELD_REASON;
      } else {
        const target = { engine: built.engine!, provider: built.provider!, model: built.model!, effort: built.effort ?? null };
        // Why no subscription took it: each one routing removed whole, and each that could not be started.
        const without = subscriptions
          ? [
            ...route.candidates.filter((c) => c.model === null && billing(c.provider) === 'subscription'),
            ...subscriptions.passedOver.map(({ target: t, reason }) => (
              { provider: t.provider, engine: t.engine, model: t.model, effort: t.effort, reason })),
          ]
          : [];
        return planned({
          decision: {
            level: null,
            tierSource: 'not-routed',
            optimizeFor: null,
            ...target,
            reasons: [
              pick.reason,
              `Runs on ${ws.name}'s own default engine and model, ${target.model}`,
              ...(subscriptions ? [`${defaultName} is an API key, and no subscription on ${ws.name}'s runner can run this SubAgent`] : []),
            ],
            candidates: without,
            policyVersion: SUBAGENT_REMOTE_POLICY_VERSION,
            applied: true,
            ...placed,
          },
          target,
          built,
          ...(defaultClaim === 'CLAIMED' && defaultTrial ? { trialOf: defaultTrial } : {}),
        });
      }
    } else {
      skipped = built.refusal ?? 'it cannot be started there';
    }
  }
  // Routed on the target runner, past the default it just judged.
  const isDefault = (c: { provider: string; engine: string | null }) => c.provider === seed.provider && c.engine === seed.engine;
  const defaultLine = `${defaultName}: ${skipped}`;
  let { chosen, passedOver } = await firstThatStarts(fallbackCandidates(route).filter((c) => !isDefault(c)), route);
  const continued = chosen || facts.resumeOf ? null : await continuedOnOrbitModels(tx, routeArgs);
  if (continued) {
    const last = await firstThatStarts([continued]);
    ({ chosen } = last);
    passedOver = [...passedOver, ...last.passedOver];
  }
  if (!chosen) {
    throw refusal(
      HttpStatus.CONFLICT,
      'NO_SUBAGENT_PROVIDER',
      `On ${ws.name}: ` + noProviderMessage(route, [], [defaultLine, ...passedOver.map(passedLine)]),
    );
  }
  const decision = appliedDecision(continued ? { ...route, fallbacks: [] } : route, chosen.target, passedOver);
  const listed = decision.candidates.some((c) => isDefault(c) && c.model === null);
  return planned({
    decision: {
      ...decision,
      reasons: [pick.reason, `Skipped ${defaultLine}`, ...decision.reasons, ...(continued ? [CONTINUED_ON_ORBIT_MODELS] : [])],
      candidates: listed
        ? decision.candidates
        : [{ provider: seed.provider, engine: seed.engine ?? null, model: null, effort: null, reason: `${ws.name}'s default: ${skipped}` },
          ...decision.candidates],
      ...placed,
    },
    target: chosen.target,
    built: chosen.built,
    ...(chosen.trialOf ? { trialOf: chosen.trialOf } : {}),
  });
}

/** What a remote decision that ran on the target workspace's own default was made under (§10.3). v3: a default
 *  billed per token runs only when no subscription of the target runner can, and the decision says so. */
export const WORKSPACE_MACHINE_SYNC_V1 = 'workspace-machine-sync/v1';

export const SUBAGENT_REMOTE_POLICY_VERSION = 'subagent-remote-v3';

/** The child events the parent's stream carries; the rest (deltas, system frames, background lifecycle) are dropped. */
const RELAYED_EVENT_TYPES = new Set<string>([
  RunEventType.ASSISTANT, RunEventType.THINKING, RunEventType.TOOL_USE, RunEventType.TOOL_RESULT, RunEventType.TOOL_OUTPUT,
  RunEventType.ERROR,
]);

/** The one system event relayed: the runner's notice that a checkout's `.agents` configuration refused the child
 *  (runner-go antigravity_refusal_notice.go). */
const SUBAGENT_REFUSED_NOTICE_KIND = 'antigravity-subagent-refused';

/** A child's tool id as the parent's session knows it: prefixed with the run id (runner-go subagent.go subagentToolID). */
export function subagentToolId(runId: string, id: string): string {
  return id ? `${runId}:${id}` : '';
}

/**
 * A child event as the parent's stream carries it, or null for one it must not (runner-go subagent.go
 * rewriteSubagentEvent, done here for a remote run so the target runner cannot place an event elsewhere): nested
 * under the delegate call, every child tool id prefixed with the run id, marked with the run. The refusal notice is a
 * line of the parent's own, so it is not nested.
 */
export function rewriteRemoteSubagentEvent(
  runId: string,
  delegateToolUseId: string,
  type: string,
  payload: Record<string, unknown>,
): Record<string, unknown> | null {
  if (type === RunEventType.SYSTEM && payload.noticeKind === SUBAGENT_REFUSED_NOTICE_KIND && typeof payload.notice === 'string') {
    return { noticeKind: SUBAGENT_REFUSED_NOTICE_KIND, notice: payload.notice, subagentRunId: runId };
  }
  if (!RELAYED_EVENT_TYPES.has(type)) return null;
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const out: Record<string, unknown> = { ...payload };
  const inner = text(payload.parentToolUseId);
  out.parentToolUseId = inner ? subagentToolId(runId, inner) : delegateToolUseId;
  if (type === RunEventType.TOOL_USE) out.id = subagentToolId(runId, text(payload.id));
  const toolUseId = text(payload.toolUseId);
  if (toolUseId) out.toolUseId = subagentToolId(runId, toolUseId);
  out.subagentRunId = runId;
  return out;
}

/** The most events one relay batch may carry, and one read of them returns. */
export const SUBAGENT_RELAY_BATCH_MAX = 500;

/** The batch's events, checked: a whole positive seq, a type, an object payload. Throws 400 on anything else. */
export function readRelayBatch(events: unknown): RemoteSubagentEvent[] {
  if (!Array.isArray(events)) throw refusal(HttpStatus.BAD_REQUEST, 'SUBAGENT_RELAY_BATCH_INVALID', 'events must be an array');
  if (events.length > SUBAGENT_RELAY_BATCH_MAX) {
    throw refusal(HttpStatus.BAD_REQUEST, 'SUBAGENT_RELAY_BATCH_INVALID', `at most ${SUBAGENT_RELAY_BATCH_MAX} events per batch`);
  }
  return events.map((raw, index) => {
    const event = (raw ?? {}) as Partial<RemoteSubagentEvent>;
    if (!Number.isInteger(event.seq) || (event.seq as number) < 1 || (event.seq as number) > 2_147_483_647
      || typeof event.type !== 'string' || !event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) {
      throw refusal(HttpStatus.BAD_REQUEST, 'SUBAGENT_RELAY_BATCH_INVALID',
        `event ${index} needs a whole seq from 1, a type and an object payload`);
    }
    return stripNul({ seq: event.seq as number, type: event.type, payload: event.payload as Record<string, unknown> });
  });
}

/** The run a target runner names, checked: another account's or a missing one is 404, another runner's 403. A team's run
 * may be handed to a member's own runner they added to it, and is then that runner's as any other. */
export async function runOfTarget(
  db: Prisma.TransactionClient,
  runId: string,
  runner: { id: string; ownerId: string },
) {
  const run = await db.subagentRun.findUnique({ where: { id: runId } });
  if (!run?.targetRunnerId || (run.targetRunnerId !== runner.id && run.ownerId !== runner.ownerId)) throw new NotFoundException('SubAgent run not found');
  if (run.targetRunnerId !== runner.id) {
    throw new ForbiddenException({
      code: 'SUBAGENT_RUN_NOT_TARGET',
      message: 'This SubAgent run was handed to another runner; only that runner may claim it, relay its events or report its end.',
    });
  }
  return run;
}

/**
 * The parent session a remote SubAgent keeps a file under (§10.2): its `file_upload` acts for the parent's session, which
 * the run's target runner does not host. Only while the run is RUNNING, of this session, and handed to this runner, which
 * is still given what the session needs (runners/added-runner.ts); null otherwise, and the caller's own door then decides as
 * for any session.
 */
export async function sessionOfRemoteSubagent(
  db: Prisma.TransactionClient,
  runner: { id: string },
  sessionId: string,
  subagentRunId: string | undefined,
) {
  if (!subagentRunId) return null;
  const run = await db.subagentRun.findFirst({
    where: { id: subagentRunId, sessionId, targetRunnerId: runner.id, status: 'RUNNING' },
    select: { ownerId: true },
  });
  if (!run || !(await sessionsServed(db, runner.id, [sessionId])).has(sessionId)) return null;
  const session = await db.session.findFirst({ where: { id: sessionId, ownerId: run.ownerId, deletedAt: null } });
  if (session) assertEngineSession(session);
  return session;
}

/** A run whose parent stopped it or ended: the target is to stop it. */
const PARENT_GONE = Prisma.sql`(r."stop_requested_at" IS NOT NULL OR ${sessionReleasedSql('s')} OR s."cancel_requested_at" IS NOT NULL)`;

/**
 * What a runner's heartbeat says of the remote SubAgent runs it is the target of (§10.2, §10.3): the ones to claim,
 * and the ones to stop because their parent stopped them or ended. Reads only.
 */
export async function remoteSubagentHeartbeat(
  db: Prisma.TransactionClient,
  runnerId: string,
): Promise<{ remoteSubagentRuns: string[]; stopSubagentRunIds: string[] }> {
  const rows = await db.$queryRaw<Array<{ id: string; claimed: boolean; ready: boolean; stop: boolean; local: boolean }>>`
    SELECT r."id",
           r."claimed_at" IS NOT NULL AS "claimed",
           (r."target_workspace_machine_id" IS NULL OR
             (r."sync_ref" IS NOT NULL AND r."sync_base_sha" IS NOT NULL)) AS "ready",
           CASE
             WHEN r."target_runner_id" IS NULL THEN r."stop_requested_at" IS NOT NULL
             ELSE ${PARENT_GONE}
           END AS "stop",
           r."target_runner_id" IS NULL AS "local"
    FROM "subagent_run" r JOIN "session" s ON s."id" = r."session_id"
    WHERE r."status" = 'RUNNING'
      AND (
        r."target_runner_id" = ${runnerId}::uuid
        OR (r."target_runner_id" IS NULL AND s."assigned_runner_id" = ${runnerId}::uuid AND r."stop_requested_at" IS NOT NULL)
      )
    ORDER BY r."created_at" ASC
  `;
  return {
    remoteSubagentRuns: rows.filter((r) => !r.local && r.ready && !r.claimed && !r.stop).map((r) => r.id),
    // An unclaimed remote one too, whose parent ended, plus any owner-stopped local run on this runner.
    stopSubagentRunIds: rows.filter((r) => r.stop).map((r) => r.id),
  };
}

/** What a remote run whose target runner went offline says. */
export const TARGET_OFFLINE_SUBAGENT_RESULT =
  "The SubAgent was interrupted: the runner of the workspace it ran on went offline before it reported an end. " +
  'Nothing it changed there comes back.';

/** What a remote run stopped before its target runner claimed it says. */
export const STOPPED_BEFORE_CLAIM_RESULT = 'The SubAgent was stopped before the runner it was handed to took it up.';

/**
 * End every RUNNING remote run whose target runner is offline (or gone) as INTERRUPTED (§10.3). The sweep wakes
 * the parent for standalone runs. Returns the runs, with their parents, so the caller can reap their cards.
 */
export async function interruptRunsOfOfflineTargets(db: Prisma.TransactionClient): Promise<Array<{ id: string; sessionId: string }>> {
  return db.$queryRaw<Array<{ id: string; sessionId: string }>>`
    UPDATE "subagent_run" r
    SET "status" = 'INTERRUPTED',
        "result_summary" = ${TARGET_OFFLINE_SUBAGENT_RESULT},
        "ended_at" = now(),
        "wake_owed" = (r."workflow_run_id" IS NULL)
    WHERE r."status" = 'RUNNING' AND r."target_runner_id" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM "runner" ru WHERE ru."id" = r."target_runner_id" AND NOT ${runnerOfflineSql('ru')}
      )
    RETURNING r."id", r."session_id" AS "sessionId"
  `;
}

/** The refusal for a parent's end report on a run another runner hosts. */
export function remoteRunEndRefusal(): ConflictException {
  return new ConflictException({
    code: 'SUBAGENT_RUN_IS_REMOTE',
    message: 'This SubAgent runs on another workspace; its runner reports its end. Stop it with POST …/stop.',
  });
}

/** The choice as the decision records it. */
export function workspaceChoice(workspace: { id: string; name: string }, reason: string): SubagentWorkspaceChoice {
  return { id: workspace.id, name: workspace.name, reason };
}
