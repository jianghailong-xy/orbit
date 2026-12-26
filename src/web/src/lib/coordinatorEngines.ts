import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { poolsAsProviders, providerPoolsQuery } from './providerPools';
import { providersQuery, runnersQuery, workspacesQuery } from './queries';
import { engineChoices, type ChoiceSources, type EngineChoice } from './sessionProviderChoices';
import { sharedPoolAsProviderPool, sharedPoolsQuery } from './sharedPools';

/**
 * The engines a new coordinator could run on in this workspace: what the conversation's replace strip offers
 * (WorkspaceView's handoffEngines), built here from the same reads for pages that have no session open, such
 * as the project page. Empty until the workspace's runner is known.
 */
export function useCoordinatorEngineChoices(workspaceId: string | null | undefined): readonly EngineChoice[] {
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
    if (!workspace || !runner) return [];
    const pools = [...list(sharedPools.data).map((p) => sharedPoolAsProviderPool(p)), ...list(accountPools.data)];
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
    return engineChoices(sources);
  }, [workspaceId, workspaces.data, runners.data, providers.data, accountPools.data, sharedPools.data]);
}
