import { Prisma } from '@prisma/client';
import { AgentProvider, OPENCODE_FREE_DEFAULT_MODEL, type LoginEngine } from '@orbit/shared';

import { ownerModels, signedInEngines, trialOnRunner, type OwnerModels } from '../free-model-trial/free-model-trial';
import { LOGIN_ENGINES } from '../common/runner-engines';
import { accountPoolRuntime, keyHasNoModelFor, usableProviderScope } from '../providers/custom-provider';
import { resolvedCredentialEngines } from '../providers/engine-provider';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from '../providers/orbit-models';
import { hasOrbitModelsCredit } from '../providers/orbit-models-credit';
import { ORBIT_MODELS_SEED, orbitModelsByDefault, orbitModelsOnRunner } from '../providers/orbit-models-offer';
import { COMPATIBILITY_GUARD_SLUGS } from '../providers/providers.service';
import { bringsOwnEnvCredential } from '../sessions/engine-signin-preflight';
import { visibleWorkspaceSql } from './visible-workspace';
import type { AgentProviderSeed, SeedMachine } from './workspace-provider';
import { usablePoolScope } from '../providers/usable-pools';

/**
 * The free-model trial's part of the workspace default (project 357kd689yOprR7VGEPNiP, "Default resolution"):
 *
 *  • an owner who has accepted the trial and still has no real model, in a workspace the trial is offered in
 *    (trialOnRunner), starts a new session on the trial: OpenCode's built-in provider, the default free model pinned;
 *  • an owner with a real model — a sign-in, a key, a pool, or a credential in the workspace's environment — never
 *    starts on a trial because the last session was one. The newest person-opened session that was none keeps its say
 *    while its credential is one of those; else the new session starts on the real credential itself.
 *
 * Orbit's own models (docs/orbit-models-design.md §3) are the default by the same two rules, for an owner who has accepted
 * their free credit, and before the trial: with no real model a new session starts on them, and with one it never does
 * because the last session was on them.
 *
 * That owner's workspace with no history of its own starts on the real credential as well, and not on the floor.
 *
 * Only a workspace of an owner who has accepted one of the two is read here: such a session cannot exist without that.
 */

/** A workspace of an owner who accepted the trial, or Orbit models' free credit. */
export interface ConsentedWorkspace {
  workspaceId: string;
  ownerId: string;
  runnerId: string | null;
  env: unknown;
  /** Its runner is a managed (Orbit Cloud) one. */
  managed: boolean;
  /** Its newest person-opened session (lastProviderByWorkspace's predicate, off the same index) is a trial. */
  lastTrial: boolean;
  /** The owner accepted the trial. */
  trial: boolean;
  /** The owner accepted Orbit models' free credit. */
  credit: boolean;
}

/** Which of these workspaces belong to an owner who accepted either, with what the two rules read. */
export async function consentedWorkspaces(db: Prisma.TransactionClient, ids: string[], machine?: SeedMachine): Promise<ConsentedWorkspace[]> {
  const runner = machine ? Prisma.sql`${machine.runnerId}::uuid` : Prisma.sql`w.runner_id`;
  const rows = await db.$queryRaw<Array<{
    workspace_id: string;
    consented_owner_id: string;
    runner_id: string | null;
    env: unknown;
    managed: boolean;
    last_trial: boolean | null;
    trial: boolean;
    credit: boolean;
  }>>(Prisma.sql`
    WITH a(id) AS (SELECT unnest(ARRAY[${Prisma.join(ids)}]::uuid[]))
    SELECT a.id AS workspace_id, w.owner_id::text AS consented_owner_id, (${runner})::text AS runner_id, w.env,
           EXISTS (SELECT 1 FROM managed_runner m WHERE m.runner_id = ${runner}) AS managed, s.free_trial AS last_trial,
           u.free_model_trial_consented_at IS NOT NULL AS trial, c.user_id IS NOT NULL AS credit
    FROM a
    JOIN workspace w ON w.id = a.id AND ${visibleWorkspaceSql('w')}
    JOIN "user" u ON u.id = w.owner_id
    LEFT JOIN orbit_model_credit c ON c.user_id = u.id
    LEFT JOIN LATERAL (
      SELECT free_trial
      FROM "session"
      WHERE workspace_id = a.id AND task_id IS NULL AND parent_session_id IS NULL
        AND kind = 'CONVERSATION' AND opened_by = 'PERSON'
      ORDER BY created_at DESC
      LIMIT 1
    ) s ON true
    WHERE u.free_model_trial_consented_at IS NOT NULL OR c.user_id IS NOT NULL
  `);
  // A row that names no owner is not one of these (a test double answering every raw read alike).
  return rows.filter((r) => !!r.consented_owner_id).map((r) => ({
    workspaceId: r.workspace_id,
    ownerId: r.consented_owner_id,
    runnerId: r.runner_id,
    env: machine ? machine.env : r.env,
    managed: r.managed,
    lastTrial: r.last_trial === true,
    trial: r.trial,
    credit: r.credit,
  }));
}

export const TRIAL_SEED: AgentProviderSeed = {
  engine: AgentProvider.OPENCODE,
  provider: AgentProvider.OPENCODE,
  providerBuiltin: true,
  model: OPENCODE_FREE_DEFAULT_MODEL,
  freeTrial: true,
};

/**
 * Rewrite the history seeds of consented owners' workspaces by the two rules above. `earlier` reads the newest
 * person-opened session that was neither a trial nor on Orbit models, for the workspaces whose newest one was.
 */
export async function applyTrialDefault(
  db: Prisma.TransactionClient,
  workspaces: ConsentedWorkspace[],
  seeds: Map<string, AgentProviderSeed>,
  earlier: (workspaceIds: string[]) => Promise<Map<string, AgentProviderSeed>>,
): Promise<void> {
  const owners = new Map<string, OwnerModels>();
  const replace: Array<{ workspace: ConsentedWorkspace; owner: OwnerModels }> = [];
  for (const workspace of workspaces) {
    let owner = owners.get(workspace.ownerId);
    if (!owner) owners.set(workspace.ownerId, owner = await ownerModels(db, workspace.ownerId));
    const runner = owner.runners.find((row) => row.id === workspace.runnerId);
    const onOrbitModels = seeds.get(workspace.workspaceId)?.provider === ORBIT_MODELS_PROVIDER_SLUG;
    if (orbitModelsEnabled() && workspace.credit && runner && orbitModelsOnRunner(owner, runner, workspace.managed, workspace).eligible) {
      seeds.set(workspace.workspaceId, ORBIT_MODELS_SEED);
    } else if (workspace.trial && runner && trialOnRunner(owner, runner, workspace.managed, workspace).eligible) {
      seeds.set(workspace.workspaceId, TRIAL_SEED);
    } else if (workspace.lastTrial || onOrbitModels || (orbitModelsEnabled() && workspace.credit && !seeds.has(workspace.workspaceId))) {
      if (owner.real || envEngine(workspace.env)) {
        replace.push({ workspace, owner });
        continue;
      }
      // No real model and no trial offered here now: the history stands, still a trial's. Orbit models switched off are
      // nothing to start on: the floor.
      const history = seeds.get(workspace.workspaceId);
      if (onOrbitModels) {
        if (!orbitModelsEnabled()) seeds.delete(workspace.workspaceId);
      } else if (history) seeds.set(workspace.workspaceId, { ...history, freeTrial: true });
    }
  }
  if (replace.length === 0) return;
  const before = await earlier(replace.map((r) => r.workspace.workspaceId));
  for (const { workspace, owner } of replace) {
    const onRunner = owner.runners.find((row) => row.id === workspace.runnerId);
    const here = onRunner ? signedInEngines(onRunner) : [];
    const kept = before.get(workspace.workspaceId);
    const seed = kept && await stillReal(db, workspace, here, kept)
      ? kept
      : await realCredentialSeed(db, workspace, owner, here);
    // A real model nothing can start (a key no engine speaks): the floor, never the trial.
    if (seed) seeds.set(workspace.workspaceId, seed);
    else seeds.delete(workspace.workspaceId);
  }
}

/** The same for a session whose workspace is not written yet (made by the same request): the seed of either, or null. */
export async function newWorkspaceTrialSeed(
  db: Prisma.TransactionClient,
  ownerId: string,
  runnerId: string,
): Promise<AgentProviderSeed | null> {
  if (await orbitModelsByDefault(db, { ownerId, runnerId })) return ORBIT_MODELS_SEED;
  const account = await db.user.findUnique({ where: { id: ownerId }, select: { freeModelTrialConsentedAt: true } });
  const credit = orbitModelsEnabled() && await hasOrbitModelsCredit(db, ownerId);
  if (!account?.freeModelTrialConsentedAt && !credit) return null;
  const [owner, managed] = await Promise.all([
    ownerModels(db, ownerId),
    db.managedRunner.findUnique({ where: { runnerId }, select: { id: true } }),
  ]);
  const runner = owner.runners.find((row) => row.id === runnerId);
  if (credit && owner.real) return realCredentialSeed(db, { ownerId, env: {} }, owner, runner ? signedInEngines(runner) : []);
  return account?.freeModelTrialConsentedAt && runner && trialOnRunner(owner, runner, !!managed).eligible ? TRIAL_SEED : null;
}

/** The first login engine the workspace's environment carries a credential for. */
function envEngine(env: unknown): LoginEngine | undefined {
  return LOGIN_ENGINES.find((engine) => bringsOwnEnvCredential(engine, env));
}

/** An earlier session's credential is still a real one here: signed in or in the environment, an enabled key with a model, a pool. */
async function stillReal(
  db: Prisma.TransactionClient,
  workspace: ConsentedWorkspace,
  signedIn: LoginEngine[],
  seed: AgentProviderSeed,
): Promise<boolean> {
  if (seed.providerBuiltin) {
    const engine = LOGIN_ENGINES.find((login) => login === seed.provider);
    return !!engine && (signedIn.includes(engine) || bringsOwnEnvCredential(engine, workspace.env));
  }
  const key = await db.modelProvider.findFirst({
    where: { AND: [await usableProviderScope(db, workspace.ownerId), { slug: seed.provider, enabled: true }] },
  });
  if (key && keyHasNoModelFor(seed.engine ?? AgentProvider.CLAUDE, key)) return false;
  return !!key || !!(await accountPoolRuntime(db, workspace.ownerId, seed.provider));
}

/**
 * A new session's start on the owner's real credential: the workspace environment's, else a sign-in on its runner,
 * else an enabled key with a model (their own before a shared one, then in the order /providers lists them), else an account
 * pool, else an engine signed in on another of their runners.
 */
async function realCredentialSeed(
  db: Prisma.TransactionClient,
  workspace: Pick<ConsentedWorkspace, 'ownerId' | 'env'>,
  owner: OwnerModels,
  signedIn: LoginEngine[],
): Promise<AgentProviderSeed | null> {
  const login = (engine: LoginEngine): AgentProviderSeed =>
    ({ engine: engine as AgentProvider, provider: engine, providerBuiltin: true, model: null });
  const here = envEngine(workspace.env) ?? signedIn[0];
  if (here) return login(here);

  const { ownerId } = workspace;
  const keys = await db.modelProvider.findMany({
    where: { AND: [await usableProviderScope(db, ownerId), { enabled: true, slug: { notIn: COMPATIBILITY_GUARD_SLUGS } }] },
    orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  for (const row of [...keys.filter((k) => k.ownerId === ownerId), ...keys.filter((k) => k.ownerId !== ownerId)]) {
    const engine = resolvedCredentialEngines({ kind: 'key', row, slug: row.slug, alias: null })[0];
    if (engine && !keyHasNoModelFor(engine, row)) return { engine, provider: row.slug, providerBuiltin: false, model: null };
  }

  const pools = await db.providerPool.findMany({
    where: usablePoolScope(ownerId),
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { slug: true },
  });
  for (const { slug } of pools) {
    const engine = await accountPoolRuntime(db, ownerId, slug);
    if (engine) return { engine, provider: slug, providerBuiltin: false, model: null };
  }

  const elsewhere = owner.runners.flatMap(signedInEngines)[0];
  return elsewhere ? login(elsewhere) : null;
}
