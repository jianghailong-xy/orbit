import type { ManagedRunner, Prisma } from '@prisma/client';
import { AgentProvider, ORBIT_MODELS, type OrbitModelsEligibility } from '@orbit/shared';

import { ownerModels, trialOnRunner, type OwnerModels } from '../free-model-trial/free-model-trial';
import type { AgentProviderSeed } from '../workspaces/workspace-provider';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from './orbit-models';
import { hasOrbitModelsCredit } from './orbit-models-credit';

/**
 * Who Orbit's own models are for (docs/orbit-models-design.md §2, §3): a person with no model of their own. They are offered
 * them until they accept the free credit, and then start on them by default for as long as that stays so.
 */

/** What a new session starts on for such a person: OpenCode, on Orbit's models. */
export const ORBIT_MODELS_SEED: AgentProviderSeed = {
  engine: AgentProvider.OPENCODE,
  provider: ORBIT_MODELS_PROVIDER_SLUG,
  providerBuiltin: true,
  model: ORBIT_MODELS[0].value,
};

/** The free-model trial's rule, with an Orbit Cloud runner always among those it holds on. */
export function orbitModelsOnRunner(
  owner: OwnerModels,
  runner: OwnerModels['runners'][number],
  managed: boolean,
  workspace?: { env: unknown },
): ReturnType<typeof trialOnRunner> {
  return trialOnRunner(owner, runner, managed, workspace, true);
}

type OfferDb = Pick<Prisma.TransactionClient, 'runner' | 'modelProvider' | 'providerPool' | 'user' | 'managedRunner' | 'orbitModelCredit'>;

/** GET /api/free-model-trial's `orbitModels`: undefined while Orbit models are off, null when the runner is not the account's. */
export async function orbitModelsEligibility(
  db: OfferDb,
  ownerId: string,
  runnerId: string,
  workspace?: { env: unknown },
): Promise<OrbitModelsEligibility | null | undefined> {
  if (!orbitModelsEnabled()) return undefined;
  const [owner, managed, person, accepted] = await Promise.all([
    ownerModels(db, ownerId),
    db.managedRunner.findUnique({ where: { runnerId }, select: { id: true } }),
    // A personal account's id is its person's; no person has a team's.
    db.user.findUnique({ where: { id: ownerId }, select: { id: true } }),
    hasOrbitModelsCredit(db, ownerId),
  ]);
  const runner = owner.runners.find((row) => row.id === runnerId);
  if (!runner) return null;
  return {
    ...(person ? orbitModelsOnRunner(owner, runner, !!managed, workspace) : { eligible: false, reason: 'TEAM_ACCOUNT' as const }),
    accepted,
    provider: ORBIT_MODELS_PROVIDER_SLUG,
    models: ORBIT_MODELS.map((model) => ({ ...model })),
    defaultModel: ORBIT_MODELS[0].value,
  };
}

/** Whether a new session on this runner starts on Orbit models by default, asked without a workspace. */
export async function orbitModelsByDefault(
  db: OfferDb,
  { ownerId, runnerId }: Pick<ManagedRunner, 'ownerId' | 'runnerId'>,
): Promise<boolean> {
  if (!orbitModelsEnabled() || !(await hasOrbitModelsCredit(db, ownerId))) return false;
  return (await orbitModelsEligibility(db, ownerId, runnerId))?.eligible === true;
}
