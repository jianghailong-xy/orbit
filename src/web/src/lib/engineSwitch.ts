import {
  AgentProvider,
  ENGINE_CLI_NAMES,
  accountToStartOn,
  isAccountEngine,
  type AccountEngine,
  type PlanUsage,
  type PlanUsageSnapshot,
  type RunnerEngineHealth,
  type RunnerModelCatalog,
  type RuntimeDefaultModels,
} from '@orbit/shared';
import { accountPlanUsage } from './engineAccounts';
import { bindingPlanUsageRow, currentPlanUsageRows, cursorUsageLimit, modelPlanUsage, planUsageRowSpent, sessionPlanUsage } from './planUsage';
import type { EngineChoice, ProviderChoice } from './sessionProviderChoices';
import { defaultModelFor, type ConfiguredProvider } from './workspaceDefaults';

/** Another engine a stopped session can continue on (docs/limit-engine-switch-design.md), and the credential there. */
export interface EngineSwitchTarget {
  engine: AgentProvider;
  provider: string;
  /** The engine's account to name in the request; absent where Orbit picks it. */
  account?: string;
  /** The model it starts on; empty when the engine picks. */
  model: string;
  modelLabel: string;
  /** Who receives the session's history. */
  vendor: string;
  /** What is left of the tightest window, when the runner reports one. */
  percentLeft?: number;
  /** Nothing is left, until `resetsAt` when that is known: listed, not pickable. */
  spent?: { resetsAt?: string };
}

const SIGN_IN_VENDORS: Partial<Record<AgentProvider, string>> = {
  [AgentProvider.CLAUDE]: 'Anthropic',
  [AgentProvider.CODEX]: 'OpenAI',
  [AgentProvider.ANTIGRAVITY]: 'Google',
  [AgentProvider.KIMI]: 'Moonshot',
  [AgentProvider.GROK]: 'xAI',
  [AgentProvider.CURSOR]: 'Cursor',
};

export interface EngineSwitchSources {
  configured: ConfiguredProvider[];
  modelCatalog?: RunnerModelCatalog | null;
  runtimeDefaultModels?: RuntimeDefaultModels;
  engineHealth?: RunnerEngineHealth[] | null;
  /** The runner's quota report with its engines' own folded in (withEnginePlanUsage). */
  planUsage: PlanUsage | null;
  /** Whether the session's workspace leaves this engine's account to Orbit. */
  automaticOn: (engine: AccountEngine) => boolean;
}

/** What the tightest window of `usage` says for a run on `model`. */
function quotaOf(usage: PlanUsageSnapshot | null, model: string): Pick<EngineSwitchTarget, 'percentLeft' | 'spent'> {
  if (!usage) return {};
  if (usage.provider === AgentProvider.CURSOR && cursorUsageLimit(usage)) return { spent: {} };
  const row = bindingPlanUsageRow(currentPlanUsageRows(modelPlanUsage(usage, model)));
  if (!row) return {};
  if (planUsageRowSpent(row)) return { spent: row.window.resetsAt ? { resetsAt: row.window.resetsAt } : {} };
  return { percentLeft: Math.max(0, Math.round(100 - row.window.utilization)) };
}

function targetOn(engine: AgentProvider, choice: ProviderChoice, sources: EngineSwitchSources): EngineSwitchTarget {
  const model = defaultModelFor(engine, choice.slug, sources.modelCatalog, sources.configured, sources.runtimeDefaultModels);
  const accounts = sources.engineHealth?.find((entry) => entry.engine === engine)?.accounts;
  const account =
    choice.kind === 'login' && isAccountEngine(engine)
      ? accountToStartOn(engine, accounts, sources.planUsage, new Date(), { model })
      : null;
  return {
    engine,
    provider: choice.slug,
    ...(account && isAccountEngine(engine) && !sources.automaticOn(engine) ? { account } : {}),
    model,
    modelLabel: choice.modelLabel,
    vendor: choice.kind === 'login' ? (SIGN_IN_VENDORS[engine] ?? ENGINE_CLI_NAMES[engine]) : choice.label,
    ...quotaOf(
      account && isAccountEngine(engine)
        ? accountPlanUsage(sources.planUsage, engine, account)
        : sessionPlanUsage(engine, choice.slug, sources.planUsage, sources.configured),
      model,
    ),
  };
}

/**
 * One row per engine other than `current` that can take a session on this runner: on the credential a new session
 * there lands on, or, when that one is spent, on the first of its others with quota left.
 */
export function engineSwitchTargets(
  engines: readonly EngineChoice[],
  current: AgentProvider,
  sources: EngineSwitchSources,
): EngineSwitchTarget[] {
  return engines.flatMap((engine) => {
    if (engine.slug === current || !engine.provider) return [];
    // A runner that says nothing of an engine claims nothing, which is not enough to send a session there.
    if (!sources.engineHealth?.some((entry) => entry.engine === engine.slug && entry.installed)) return [];
    const usable = [engine.provider, ...engine.providers.filter((choice) => choice.slug !== engine.provider!.slug)]
      // Nothing moves to Orbit's models from here (docs/orbit-models-design.md §7); the server refuses it too.
      .filter((choice) => choice.kind !== 'orbit' && !choice.unavailable && !choice.noModels)
      .map((choice) => targetOn(engine.slug, choice, sources));
    const target = usable.find((candidate) => !candidate.spent) ?? usable[0];
    return target ? [target] : [];
  });
}
