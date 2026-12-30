import { multiMachineReads, primaryAutoMachine } from '../workspaces/workspace-machine';
import { HttpException, HttpStatus } from '@nestjs/common';
import { AgentProvider, toUuid } from '@orbit/shared';
import type { Prisma } from '@prisma/client';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from '../providers/orbit-models';
import { hasOrbitModelsCredit } from '../providers/orbit-models-credit';
import { runnersIn } from '../runners/added-runner';
import { RUNNER_BEATS, runnerIsOnline } from '../runners/runner-presence';
import { subagentCandidateRefusal, subagentPairVerdicts } from '../tasks/model-routing';
import { agentProviderSeed } from '../workspaces/workspace-provider';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { subagentRouteInput, type SubagentPlanUsageReader } from './subagent-route';

/** One provider × engine as a workspace's runner stands toward it. */
export interface WorkspaceProviderPair {
  provider: string;
  engine: string;
  /** A built-in engine's own sign-in on the runner, rather than a configured key or pool. */
  builtin: boolean;
  usable: boolean;
  /** Why not, in one line; absent when usable. */
  reason?: string;
  /** The models usable there: the provider's own, else what the runner reports for the engine. Empty when not usable. */
  models: string[];
  /** Catalog models on a usable pair that are currently refused (e.g. for quota or model health), with why. */
  withheld?: Array<{ model: string; reason: string }>;
  /** On a usable built-in sign-in whose runner reports its accounts disagreeing: why it is usable, in one sentence
   *  (`The default account is signed out; "Account 4" is signed in and will be used.`). */
  note?: string;
  /** The pair the workspace's sessions start on when none is named. */
  default?: true;
}

export interface WorkspaceProviderView {
  workspace: { id: string; name: string };
  runner: { name: string; online: boolean };
  /** What the workspace's sessions start on when none is named (its seed), and whether its runner can run it. */
  default: { provider: string; engine: string | null; model: string | null; usable: boolean; reason?: string };
  pairs: WorkspaceProviderPair[];
}

function refusal(status: HttpStatus, code: string, message: string): HttpException {
  return new HttpException({ statusCode: status, code, message }, status);
}

/** The owner's workspace `named` names: by name first, as delegate's `workspace` does, else by its id. */
async function ownWorkspace(db: Prisma.TransactionClient, ownerId: string, named: string) {
  const select = { id: true, name: true, runnerId: true } as const;
  // Never the owner's Drive-chat workspace, by name or by id (visible-workspace.ts).
  const byName = await db.workspace.findFirst({
    where: { ownerId, name: named, ...VISIBLE_WORKSPACE },
    orderBy: [{ enabled: 'desc' }, { createdAt: 'asc' }],
    select,
  });
  if (byName) return byName;
  let id: string | null = null;
  try {
    id = toUuid(named);
  } catch {
    id = null;
  }
  return id ? db.workspace.findFirst({ where: { id, ownerId, ...VISIBLE_WORKSPACE }, select }) : null;
}

/**
 * provider_list with `workspace`: every provider × engine of the owner's, judged against that workspace's runner by
 * the reads and checks a remote delegate to it uses (planRemoteSubagent): subagentRouteInput read for that workspace
 * and runner, subagentPairVerdicts for each pair, and subagentCandidateRefusal for its default — so this cannot call
 * a pair usable that the delegate refuses. Each pair carries the models it lists when usable, and the workspace's
 * default is marked. Reads only. A workspace that is not the caller's, or does not exist, is refused alike.
 */
export async function workspaceProviderView(
  db: Prisma.TransactionClient,
  args: {
    ownerId: string;
    /** Whose session asks: what it delegates there runs on that person's login (providers/runner-logins.ts). */
    requestedById: string | null;
    workspace: string;
    /** Whether that session runs on Orbit's own models, which alone may delegate to them. */
    onOrbitModels?: boolean;
    planUsage?: SubagentPlanUsageReader | null;
    now?: Date;
  },
): Promise<WorkspaceProviderView> {
  const named = args.workspace.trim();
  const workspace = named ? await ownWorkspace(db, args.ownerId, named) : null;
  if (!workspace) {
    throw refusal(HttpStatus.NOT_FOUND, 'WORKSPACE_NOT_FOUND', `No workspace named or with id "${named}" in this account.`);
  }
  const runnerId = multiMachineReads() ? (await primaryAutoMachine(db, workspace.id))?.runnerId : workspace.runnerId;
  const runner = runnerId
    ? await db.runner.findFirst({
      where: { id: runnerId, ...runnersIn(args.ownerId) },
      select: { name: true, displayName: true, status: true, ...RUNNER_BEATS },
    })
    : null;
  if (!runnerId || !runner) {
    throw refusal(HttpStatus.CONFLICT, 'WORKSPACE_HAS_NO_RUNNER', `${workspace.name} has no runner, so nothing can run there.`);
  }
  const runnerName = runner.displayName || runner.name;
  const seed = await agentProviderSeed(db, workspace.id);
  const input = await subagentRouteInput(db, {
    ownerId: args.ownerId,
    requestedById: args.requestedById,
    responsibleId: null,
    workspaceId: workspace.id,
    runnerId,
    // Nothing is routed here: only the reads and the pair checks of the input are used.
    dto: { toolUseId: '', type: 'general', definitionSource: 'builtin' },
    parent: { engine: seed.engine ?? seed.provider, provider: seed.provider, model: '', effort: null },
    onOrbitModels: args.onOrbitModels === true,
    planUsage: args.planUsage ?? null,
    now: args.now,
    runnerLabel: runnerName,
  });

  // subagentPairVerdicts walks input.providers in order, each engine in turn; the built-in sign-ins come first.
  const builtinCount = Object.values(AgentProvider).length;
  const verdicts = subagentPairVerdicts(input);
  const pairs: WorkspaceProviderPair[] = [];
  let cursor = 0;
  input.providers.forEach((provider, index) => {
    const own = verdicts.slice(cursor, cursor + provider.engines.length);
    cursor += provider.engines.length;
    // provider_list names only what is in scope: a shared provider outside it is not one this caller can pass.
    if (!provider.inScope) return;
    for (const verdict of own) {
      // A built-in engine's own sign-in, usable on another account than Default's: say so, so that a signed-out Default
      // on the machine is not read as the engine being signed out.
      const note = verdict.reason === undefined && provider.credential.kind === 'login'
        ? input.engines?.[verdict.engine]?.signInNote : undefined;
      pairs.push({
        provider: verdict.provider,
        engine: verdict.engine,
        builtin: index < builtinCount,
        ...(verdict.reason !== undefined
          ? { usable: false, reason: verdict.reason, models: [] }
          : {
            usable: true, models: verdict.models,
            ...(verdict.withheld?.length ? { withheld: verdict.withheld } : {}),
            ...(note ? { note } : {}),
          }),
      });
    }
  });
  // Orbit's own models, named where the account has them, to a session that may not delegate to them too.
  if (!args.onOrbitModels && orbitModelsEnabled() && await hasOrbitModelsCredit(db, args.ownerId)) {
    pairs.push({
      provider: ORBIT_MODELS_PROVIDER_SLUG, engine: AgentProvider.OPENCODE, builtin: false, usable: false,
      reason: 'A SubAgent runs on Orbit models only from a session that is already on them', models: [],
    });
  }
  // The default as a remote delegate judges it: the first provider of that slug, on the seed's engine.
  const start = seed.engine ? pairs.find((pair) => pair.provider === seed.provider && pair.engine === seed.engine) : undefined;
  if (start) start.default = true;
  const defaultRefusal = seed.engine ? subagentCandidateRefusal(input, seed.provider, seed.engine, seed.model) : null;
  const missing = start ? null : `${seed.provider} is not a provider this account can run${seed.engine ? ` on ${seed.engine}` : ''}`;
  const reason = defaultRefusal ?? missing;

  return {
    workspace: { id: workspace.id, name: workspace.name },
    runner: { name: runnerName, online: runnerIsOnline(runner, (args.now ?? new Date()).getTime()) },
    default: {
      provider: seed.provider,
      engine: seed.engine,
      model: seed.model ?? null,
      usable: reason === null,
      ...(reason !== null ? { reason } : {}),
    },
    pairs,
  };
}
