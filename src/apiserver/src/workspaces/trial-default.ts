import { Prisma } from '@prisma/client';
import { AgentProvider, OPENCODE_FREE_DEFAULT_MODEL, type LoginEngine } from '@orbit/shared';

import { ownerModels, signedInEngines, trialOnRunner, type OwnerModels } from '../free-model-trial/free-model-trial';
import { LOGIN_ENGINES } from '../common/runner-engines';
import { accountPoolRuntime, usableProviderScope } from '../providers/custom-provider';
import { resolvedCredentialEngines } from '../providers/engine-provider';
import { LANDING_PROVIDER_SLUG } from '../providers/provider-slug';
import { bringsOwnEnvCredential } from '../sessions/engine-signin-preflight';
import type { AgentProviderSeed } from './workspace-provider';

/**
 * The free-model trial's part of the workspace default (project 357kd689yOprR7VGEPNiP, "Default resolution"):
 *
 *  • an owner who has accepted the trial and still has no real model, in a workspace the trial is offered in
 *    (trialOnRunner), starts a new session on the trial: OpenCode's built-in provider, the default free model pinned;
 *  • an owner with a real model — a sign-in, a key, a pool, or a credential in the workspace's environment — never
 *    starts on a trial because the last session was one. The newest person-opened session that was none keeps its say
 *    while its credential is one of those; else the new session starts on the real credential itself.
 *
 * Only a workspace of an owner who has accepted the trial is read here: a trial session cannot exist without that.
 */

/** A workspace of an owner who accepted the trial, as lastProviderByWorkspace's query reads it. */
export interface ConsentedWorkspace {
  workspaceId: string;
  ownerId: string;
  runnerId: string | null;
  env: unknown;
  /** Its runner is a managed (Orbit Cloud) one. */
  managed: boolean;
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
 * person-opened session that was no trial, for the workspaces whose newest one was.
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
    if (runner && trialOnRunner(owner, runner, workspace.managed, workspace).eligible) {
      seeds.set(workspace.workspaceId, TRIAL_SEED);
    } else if (seeds.get(workspace.workspaceId)?.freeTrial && (owner.real || envEngine(workspace.env))) {
      replace.push({ workspace, owner });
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

/** The trial seed for a session whose workspace is not written yet (made by the same request), or null. */
export async function newWorkspaceTrialSeed(
  db: Prisma.TransactionClient,
  ownerId: string,
  runnerId: string,
): Promise<AgentProviderSeed | null> {
  const account = await db.user.findUnique({ where: { id: ownerId }, select: { freeModelTrialConsentedAt: true } });
  if (!account?.freeModelTrialConsentedAt) return null;
  const [owner, managed] = await Promise.all([
    ownerModels(db, ownerId),
    db.managedRunner.findUnique({ where: { runnerId }, select: { id: true } }),
  ]);
  const runner = owner.runners.find((row) => row.id === runnerId);
  return runner && trialOnRunner(owner, runner, !!managed).eligible ? TRIAL_SEED : null;
}

/** The first login engine the workspace's environment carries a credential for. */
function envEngine(env: unknown): LoginEngine | undefined {
  return LOGIN_ENGINES.find((engine) => bringsOwnEnvCredential(engine, env));
}

/** An earlier session's credential is still a real one here: signed in or in the environment, an enabled key, a pool. */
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
    select: { id: true },
  });
  return !!key || !!(await accountPoolRuntime(db, workspace.ownerId, seed.provider));
}

/**
 * A new session's start on the owner's real credential: the workspace environment's, else a sign-in on its runner,
 * else an enabled key (their own before a shared one, then in the order /providers lists them), else an account
 * pool, else an engine signed in on another of their runners.
 */
async function realCredentialSeed(
  db: Prisma.TransactionClient,
  workspace: ConsentedWorkspace,
  owner: OwnerModels,
  signedIn: LoginEngine[],
): Promise<AgentProviderSeed | null> {
  const login = (engine: LoginEngine): AgentProviderSeed =>
    ({ engine: engine as AgentProvider, provider: engine, providerBuiltin: true, model: null });
  const here = envEngine(workspace.env) ?? signedIn[0];
  if (here) return login(here);

  const { ownerId } = workspace;
  const keys = await db.modelProvider.findMany({
    where: { AND: [await usableProviderScope(db, ownerId), { enabled: true, slug: { not: LANDING_PROVIDER_SLUG } }] },
    orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  for (const row of [...keys.filter((k) => k.ownerId === ownerId), ...keys.filter((k) => k.ownerId !== ownerId)]) {
    const engine = resolvedCredentialEngines({ kind: 'key', row, slug: row.slug, alias: null })[0];
    if (engine) return { engine, provider: row.slug, providerBuiltin: false, model: null };
  }

  const pools = await db.providerPool.findMany({
    where: { OR: [{ ownerId }, { people: { some: { userId: ownerId } } }] },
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
