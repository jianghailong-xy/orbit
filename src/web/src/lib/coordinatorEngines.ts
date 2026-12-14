import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { poolsAsProviders, providerPoolsQuery } from './providerPools';
import { providersQuery, runnersQuery, workspacesQuery } from './queries';
import { engineChoices, type ChoiceSources, type EngineChoice } from './sessionProviderChoices';
import { sharedPoolAsProviderPool, sharedPoolsQuery } from './sharedPools';
import { effortOptionsFor, modelOptionsFor } from './workspaceDefaults';
import type { SuccessorCatalog } from '../components/CoordinatorHandoff';

/**
 * The engines a new coordinator could run on in this workspace: what the conversation's replace strip offers
 * (WorkspaceView's handoffEngines), built here from the same reads for pages that have no session open, such
 * as the project page. Empty until the workspace's runner is known.
 */
export interface CoordinatorEngineChoices {
  engines: readonly EngineChoice[];
  /** The runner they are on, for the links that fix one that can't run. */
  runnerId: string;
  /** The models and efforts of an engine on one of its credentials, from that runner's catalogue. */
  catalog: SuccessorCatalog;
}

export function useCoordinatorEngineChoices(workspaceId: string | null | undefined): CoordinatorEngineChoices {
  const runners = useQuery(runnersQuery());
  const workspaces = useQuery(workspacesQuery());
  const providers = useQuery(providersQuery());
  const accountPools = useQuery(providerPoolsQuery());
  const sharedPools = useQuery(sharedPoolsQuery());
  return useMemo(() => {
    // Lists only: a read that answered anything else (an old server, a test's catch-all) offers no engines.
    const list = <T,>(data: T[] | undefined): T[] => (Array.isArray(data) ? data : []);
    const workspace = list(workspaces.data).find((row) => row.id === workspaceId);
    const runner = workspace ? list(runners.data).find((row) => row.id === workspace.runnerId) : undefined;
    if (!workspace || !runner) return { engines: [], runnerId: '', catalog: { models: () => [], efforts: () => [] } };
    const pools = [...list(sharedPools.data).map(sharedPoolAsProviderPool), ...list(accountPools.data)];
    const sources: ChoiceSources = {
      configured: [...list(providers.data), ...poolsAsProviders(pools)],
      modelCatalog: runner.modelCatalog,
      runtimeDefaultModels: runner.runtimeDefaultModels,
      engineHealth: runner.engines,
      pools,
      planUsage: runner.planUsage,
      antigravity: runner.antigravity,
      antigravityKeyAvailable: workspace.antigravityKeyAvailableByRunner?.[runner.id] === true,
      dshRunner: runner,
      fleet: list(runners.data),
      region: runner.region,
    };
    return {
      engines: engineChoices(sources),
      runnerId: runner.id,
      catalog: {
        models: (engine, provider) => modelOptionsFor(engine, provider, runner.modelCatalog, sources.configured),
        efforts: (engine, provider, model) => effortOptionsFor(engine, provider, model, runner.modelCatalog, sources.configured),
      },
    };
  }, [workspaceId, workspaces.data, runners.data, providers.data, accountPools.data, sharedPools.data]);
}
