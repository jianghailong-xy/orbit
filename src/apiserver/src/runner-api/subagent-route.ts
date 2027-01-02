import { basename } from 'node:path';
import {
  AgentProvider,
  antigravityBaseModel,
  credentialEngines,
  ENGINE_CLI_NAMES,
  ORBIT_MODELS,
  type ModelQuality,
  type ModelTierEventEvidence,
  type ProviderModelTier,
  type ProviderModelTierLearned,
  type ProviderTierRow,
  type SubagentTiersResponse,
  providerPreset,
  type PlanUsageSnapshot,
  type ProviderPreset,
  type ProviderPresetModel,
  type RunnerModelCatalog,
  type SubagentCandidateTarget,
  type SubagentRunCreateRequest,
} from '@orbit/shared';
import { Prisma } from '@prisma/client';
import { viewerFrom, type WorkReader } from '../auth/work-visibility';
import { modelRoutingEnabled, optimizeForOf } from '../common/model-routing-switch';
import { ACCOUNT_ENGINES, isLoginEngine, usedRunnerEngines } from '../common/runner-engines';
import { sanitizeRuntimeDefaultModels } from '../common/runtime-model';
import type { PrismaService } from '../prisma/prisma.service';
import { keyCredential, usableProviderScope } from '../providers/custom-provider';
import { catalogModels, presetModelPrice } from '../providers/model-catalog';
import type { UsageProviderRow } from '../providers/plan-usage.service';
import { isPoolCandidate } from '../providers/pool-admission';
import { accountModels, keyCanRun, poolOfferedModels } from '../providers/codex-pool-models';
import { followsRuntimeCatalog, withPreset } from '../providers/preset-overlay';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from '../providers/orbit-models';
import { continuesOnOrbitModels, orbitModelsStanding } from '../providers/orbit-models-credit';
import { COMPATIBILITY_GUARD_SLUGS } from '../providers/providers.service';
import {
  benchedReason,
  shownWorse,
  keyListTiers,
  lowestTier,
  MODEL_ROUTING_LEVELS,
  matchCatalogue,
  type CatalogueMatch,
  type BuiltinModelTiers,
  type ModelRoutingLevel,
  quotaRanOut,
  routeSubagent,
  subagentCandidateRefusal,
  subagentEngineRows,
  type ModelRoutingEngineState,
  type ModelRoutingOptimizeFor,
  type SubagentCatalogInput,
  type SubagentEngineReport,
  type SubagentModelRow,
  type SubagentAccount,
  type SubagentPoolMember,
  type SubagentProviderEngine,
  type SubagentProvider,
  type SubagentRoutingDecision,
  type SubagentRoutingInput,
  type RoutingHealthEntry,
} from '../tasks/model-routing';
import { subjectKey } from '../providers/account-health';
import { modelTierTableOf, type ModelTierDb, type ModelTierRow } from '../tasks/model-tier-table';
import { claudeAccountStates, engineAuth, engineState, fullestWindow, quotaTiming, taskRouteReads } from '../tasks/task-route-decision';
import { readModelIdentities, modelRuleKey, type ModelSighting } from './model-identity';
import { addTally, emptyTally, qualityOf, readModelQuality, type QualityTally } from './model-quality';
import { RUNNER_BEATS, runnerIsOnline, type RunnerBeats } from '../runners/runner-presence';
import { modelLabels } from './subagent-run';
import { usablePoolScope } from '../providers/usable-pools';

/** The account-level preference listing the providers SubAgents may not run on (docs/subagent-design.md §6.2). */
export function subagentBlockedProviders(preferences: unknown): string[] {
  const list = (preferences as { subagentBlockedProviders?: unknown } | null)?.subagentBlockedProviders;
  return Array.isArray(list) ? list.filter((slug): slug is string => typeof slug === 'string') : [];
}

/** The account-level preference holding the owner's tiers for built-in engines' models, engine → model → tier
 *  (docs/subagent-design.md §7), with anything that is not a tier dropped. Written only by
 *  PATCH /providers/builtin/:engine/model-tier. */
export function builtinModelTiers(preferences: unknown): BuiltinModelTiers {
  const map = (preferences as { builtinModelTiers?: unknown } | null)?.builtinModelTiers;
  const tiers: Record<string, Record<string, ModelRoutingLevel>> = {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) return tiers;
  for (const [engine, models] of Object.entries(map)) {
    if (!models || typeof models !== 'object' || Array.isArray(models)) continue;
    for (const [model, tier] of Object.entries(models)) {
      const level = MODEL_TIERS.find((entry) => entry === tier);
      if (level) (tiers[engine] ??= {})[model] = level;
    }
  }
  return tiers;
}

/** A tier row of a key's own list, with where its tier came from (the Tier column reads it; the router ignores it). */
interface KeyModelRow extends SubagentModelRow {
  source: 'catalogue' | 'owner' | null;
  editable: boolean;
  /** Set where the model takes its tier from a table row with an automatic change in effect. */
  adjusted?: AdjustedModel;
}

/** A model whose table row performance has moved: the row, and the tiers the model would serve here had it not. */
interface AdjustedModel {
  row: ModelTierRow;
  before: readonly ModelRoutingLevel[];
}

/** The newest applied changes of each adjusted row that have not been undone, newest first. */
type TierChanges = ReadonlyMap<string, ReadonlyArray<{ kind: string; tier: string | null; evidence: unknown }>>;

/** One model of a key's own list as its tier rows: the tier its preset ships for it, else the one the owner set
 *  (model_provider.model_tiers), else the lowest tier of the model tier table row it takes (`match`,
 *  matchCatalogue: its own, or the one it inherits as a later version), and its price. One row, except where
 *  performance has moved the model's row (keyListTiers, docs/model-tier-adaptive-design.md §7.3): a learned change
 *  outranks the preset's tier and the row's lowest, never the owner's own. A model whose row is benched says so on its
 *  rows, and a tier at which its cell is shown worse on that row, unless the owner tiered it. */
function keyModelRow(
  model: ProviderPresetModel,
  shipped: readonly ProviderPresetModel[],
  ownerTiers: unknown,
  match: CatalogueMatch,
): KeyModelRow[] {
  const preset = shipped.find((entry) => entry.value === model.value);
  const set = ownerTiers && typeof ownerTiers === 'object' ? (ownerTiers as Record<string, unknown>)[model.value] : undefined;
  const owner = MODEL_TIERS.find((tier) => tier === set) ?? null;
  const tabled = preset?.tier || owner ? null : lowestTier(match.row);
  const listed = preset?.tier ?? owner ?? tabled;
  const ownerSet = !preset?.tier && owner !== null;
  const levels = listed && !ownerSet ? keyListTiers(listed, match.row) : [listed];
  const benched = ownerSet ? null : benchedReason(match.row);
  // What the list would give had performance not moved the row: a tabled tier is then the lowest a person last set.
  const base = match.row?.baseTiers;
  const unadjusted = tabled && base ? MODEL_TIERS.find((tier) => base[tier]) : listed;
  const adjusted = !ownerSet && base && unadjusted ? { row: match.row!, before: [unadjusted] } : null;
  return levels.map((level) => {
    const worse = ownerSet || !level ? null : shownWorse(match.row, level);
    return {
      model: model.value,
      effort: null,
      level,
      outputPricePerMTok: model.outputPricePerMTok ?? preset?.outputPricePerMTok ?? null,
      // The model tier table's tier reads as the catalogue's, and stays the owner's to change.
      source: preset?.tier || tabled ? 'catalogue' : owner ? 'owner' : null,
      // The catalogue's word stands; a model it does not tier is the owner's to tier (docs/subagent-design.md §7).
      editable: !preset?.tier,
      ...(tabled && match.inheritedFrom ? { inheritedFrom: match.inheritedFrom } : {}),
      ...(benched ? { benched } : {}),
      ...(worse ? { worse } : {}),
      ...(adjusted ? { adjusted } : {}),
    };
  });
}

/** A key's own list as tier rows (keyModelRow), in its order, except that a model that inherits a row's tier is
 *  moved just before the listed model of that row (docs/model-tier-table-design.md §7, A2). */
export function keyModelRows(
  models: readonly ProviderPresetModel[],
  shipped: readonly ProviderPresetModel[],
  ownerTiers: unknown,
  table: readonly ModelTierRow[],
): KeyModelRow[] {
  const matches = matchCatalogue(models.map((model) => model.value), table);
  const entries = models.map((model, i) => ({ match: matches[i], rows: keyModelRow(model, shipped, ownerTiers, matches[i]) }));
  const inherits = (entry: (typeof entries)[number]) => Boolean(entry.rows[0].inheritedFrom);
  const ordered = entries.filter((entry) => !inherits(entry));
  entries.forEach((heir, i) => {
    if (!inherits(heir)) return;
    const before = ordered.findIndex((entry) => entry.match.row === heir.match.row && !entry.match.inheritedFrom);
    ordered.splice(before < 0 ? i : before, 0, heir);
  });
  return ordered.flatMap((entry) => entry.rows);
}

const MODEL_TIERS = ['S', 'M', 'L', 'XL'] as const;

/** What the reads take of ProviderPlanUsageService: a pool member's cached quota and how its last read ended. */
export interface SubagentPlanUsageReader {
  snapshot(row: UsageProviderRow): PlanUsageSnapshot | null;
  usageStanding(row: UsageProviderRow): string | null;
}

/** The models.dev price of each model a runner reports for `engine`, where the preset knows one. */
function catalogPrices(preset: ProviderPreset | undefined, catalog: RunnerModelCatalog | null, engine: string): Record<string, number> {
  const prices: Record<string, number> = {};
  for (const row of catalog?.[engine as AgentProvider] ?? []) {
    const price = preset ? presetModelPrice(preset, row.value) : undefined;
    if (price !== undefined) prices[row.value] = price;
  }
  return prices;
}

/**
 * Read what routeSubagent decides from (§4.2) and call it: the owner's providers in provider_list's order —
 * the built-in engines, then the configured keys by position — with which engines each runs, the tier rows
 * of each, and the parent's runner's report on each engine, through the same reads a task run's route uses
 * (taskRouteReads, engineState). Shared providers are read too, so one outside usableProviderScope is
 * recorded as removed rather than missing. Reads only; nothing here is written.
 */
export async function planSubagentRoute(
  db: Prisma.TransactionClient,
  args: SubagentRouteArgs,
): Promise<SubagentRoutingDecision> {
  return routeSubagent(await subagentRouteInput(db, args));
}

export interface SubagentRouteArgs {
  ownerId: string;
  /** Who asked for the session it is for, on whose logins alone it runs (providers/runner-logins.ts). */
  requestedById: string | null;
  /** The responsible person of the work it is for, whose preferences route it (auth/work-people.ts). */
  responsibleId: string | null;
  /** The workspace and runner the SubAgent runs on: the parent's, or a remote SubAgent's target (§10.3). */
  workspaceId: string | null;
  workspaceEnv?: Record<string, string>;
  runnerId: string | null;
  dto: SubagentRunCreateRequest;
  parent: { engine: string; provider: string; model: string; effort: string | null };
  /** Pool members' quota, as dispatch reads it (QueueService.accountPool); absent, every member reads unknown. */
  planUsage?: SubagentPlanUsageReader | null;
  now?: Date;
  /** Whether the work asking runs on Orbit's own models, which alone may route to them. Absent, whether its parent does;
   *  a remote SubAgent says so of its parent session, its `parent` here being the target workspace's default. */
  onOrbitModels?: boolean;
  /** routeSubagent's `runnerLabel` and `strictNamedModel`, which a remote SubAgent sets. */
  runnerLabel?: string;
  strictNamedModel?: boolean;
  /** The owner's live account health by subject key (routingHealthIndex); absent, it is read here. */
  health?: ReadonlyMap<string, RoutingHealthEntry[]>;
  /** The parent session's own Claude account and whether it was picked by hand (ACCOUNT_PINNED): a local SubAgent's
   *  caller passes it, and the built-in `claude` provider is then judged on every account of the runner, each model on
   *  the best that can run it, or on the one pinned account (claudeAccountStates, §4.2). Absent — a task run, a remote
   *  SubAgent, provider_list — it is judged on the one account a run there would use, as it always was. */
  parentClaudeAccount?: { account: string | null; pinned: boolean };
  /** The Claude account to judge in place of the workspace's choice: a resume's, which stays on its conversation's. */
  claudeAccount?: string;
}

/** A built-in provider's credential, as the region check reads it: the engine's own sign-in, OpenCode's own
 *  configuration, or DeepSeek Harness's default key, which is DeepSeek's. */
function builtinCredential(slug: AgentProvider): SubagentProvider['credential'] {
  if (isLoginEngine(slug)) return { kind: 'login', engine: slug };
  return slug === AgentProvider.OPENCODE ? { kind: 'opencode' } : { kind: 'key', presetSlug: null };
}

/** One account's standing as routeSubagent reads it, from what engineState says of it. */
function accountOf(state: ModelRoutingEngineState) {
  return {
    quota: state.quota ?? null, paused: state.paused === true, unreadable: state.quotaUnread === true,
    expiresAt: state.expiresAt ?? null, expiryWindowMins: state.expiryWindowMins ?? null,
    nearLimit: state.nearLimit === true,
    opusUtilization: state.opusUtilization ?? null,
    fableUtilization: state.fableUtilization ?? null,
    ...(state.buckets?.length ? { buckets: state.buckets } : {}),
    ...(state.health ? { health: state.health } : {}),
  };
}

/**
 * How many SubAgent children run on each Claude account of one runner: the RUNNING runs on the runner's own
 * sessions whose last attempt is on that account (SubagentAttempt.account). Served by subagent_run_running_owner_idx,
 * which holds only the running rows, so an owner's thousands of ended runs are not read.
 */
export async function runningSubagentsByAccount(
  db: Prisma.TransactionClient, ownerId: string, runnerId: string,
): Promise<Map<string, number>> {
  const rows = await db.$queryRaw<Array<{ account: string; running: number }>>`
    SELECT r.attempts -> -1 ->> 'account' AS account, count(*)::int AS running
    FROM subagent_run r
    JOIN session s ON s.id = r.session_id
    WHERE r.owner_id = ${ownerId}::uuid AND r.status = 'RUNNING' AND r.target_runner_id IS NULL
      AND s.assigned_runner_id = ${runnerId}::uuid
      AND r.attempts -> -1 ->> 'engine' = 'claude' AND r.attempts -> -1 ->> 'account' IS NOT NULL
    GROUP BY 1`;
  return new Map(rows.map((row) => [row.account, row.running]));
}

/** What planSubagentRoute hands routeSubagent, read the same way: for a remote SubAgent's own checks (§10.3). */
export async function subagentRouteInput(
  db: Prisma.TransactionClient,
  args: SubagentRouteArgs,
): Promise<SubagentRoutingInput> {
  const { ownerId, dto } = args;
  const reads = taskRouteReads(db as unknown as PrismaService, ownerId, args.now ?? new Date());
  const owner = await reads.owner(args.responsibleId);
  const read = args.workspaceId ? await reads.workspace(args.workspaceId) : null;
  const agent = read && {
    ...read,
    ...(args.workspaceEnv && { env: args.workspaceEnv }),
    ...(args.claudeAccount && { claudeAccount: args.claudeAccount }),
  };
  const runner = args.runnerId ? await reads.runner(args.runnerId, args.requestedById) : null;
  // What account health learned of every account the owner has, read once (docs/routing-account-health-design.md §7.1).
  const healthIndex = args.health ?? await reads.health();

  // The runner's word on each engine, as Orbit uses it (without a Default its owner removed); for every engine that
  // keeps accounts, the account a run there would use, as a task run reads it: its sign-in and its quota.
  const health = runner ? usedRunnerEngines(runner) : null;
  const states: Record<string, ModelRoutingEngineState> = {};
  // A SubAgent's Claude accounts (§4.2): the pinned one alone, else every one the runner reports.
  let claudeAccounts: SubagentAccount[] | null = null;
  if (agent && runner) {
    for (const engine of ACCOUNT_ENGINES) {
      states[engine] = engineState(engine, agent, runner, reads.now, healthIndex);
    }
    const judged = args.parentClaudeAccount
      ? claudeAccountStates(agent, runner, reads.now, healthIndex, args.parentClaudeAccount)
      : null;
    if (judged && 'pinned' in judged) states[AgentProvider.CLAUDE] = judged.pinned;
    if (judged && 'accounts' in judged) {
      const load = judged.accounts.length > 1 && args.runnerId
        ? await runningSubagentsByAccount(db, ownerId, args.runnerId)
        : new Map<string, number>();
      claudeAccounts = judged.accounts.map(({ id, label, primary, state }) => ({
        id, label, ...(primary ? { primary } : {}), ...(state.signedOut ? { signedOut: true } : {}),
        ...(state.authUnknown ? { authUnknown: true } : {}),
        ...(load.get(id) ? { load: load.get(id) } : {}),
        ...accountOf(state),
      }));
    }
  }
  const engines: Record<string, SubagentEngineReport> | null = health
    ? Object.fromEntries(health.map((entry) => {
      const state = states[entry.engine];
      // The sign-in a run there would use (engineAuth): the routed account's for an engine that keeps accounts, the
      // one login's for one that does not. Only with no workspace to judge it for is it the runner's top-level word,
      // which is Default's: never in place of the routed account's, which may be signed in while Default is not.
      const auth = state ? (state.signedOut ? 'no' : state.authUnknown ? 'unknown' : 'yes')
        : agent && runner ? engineAuth(entry.engine, agent.env, agent, runner, reads.now)
          : entry.auth;
      const signedOut = auth === 'no';
      const authUnknown = isLoginEngine(entry.engine) && auth === 'unknown';
      return [entry.engine, {
        installed: entry.installed,
        signedOut,
        ...(signedOut && runner?.noLoginFor?.[entry.engine] ? { noneOfTheirs: true } : {}),
        ...(authUnknown ? { authUnknown: true } : {}),
        ...(state?.regionBlocked ? { regionBlocked: true } : {}),
        // Why the runner's accounts read as they do, where they disagree (engineState): provider_list's note on a usable
        // pair, and the reason a workspace pinned to a signed-out account is refused.
        ...(state?.signInNote && !signedOut ? { signInNote: state.signInNote } : {}),
        ...(state?.pinnedSignedOut && signedOut ? { pinnedSignedOut: state.pinnedSignedOut } : {}),
      }];
    }))
    : null;

  const builtins: SubagentProvider[] = Object.values(AgentProvider).map((slug) => ({
    slug,
    // A sign-in spends its subscription; OpenCode's own config and DeepSeek Harness's default key are billed per token.
    billing: isLoginEngine(slug) ? 'subscription' : 'key',
    inScope: true,
    credential: builtinCredential(slug),
    engines: [{ engine: slug }],
    ...(states[slug] ? {
      account: {
        ...accountOf(states[slug]),
        // The account's weekly and monthly quotas and who it is, for a task run's pace (docs/model-routing-design.md §6.1).
        ...(states[slug].paceBuckets ? { paceBuckets: states[slug].paceBuckets, subject: states[slug].paceSubject } : {}),
      },
    } : {}),
    ...(slug === AgentProvider.CLAUDE && claudeAccounts ? { accounts: claudeAccounts } : {}),
  }));

  const catalog = (runner?.modelCatalog ?? null) as RunnerModelCatalog | null;
  const modelTiers = await modelTierTableOf(db as unknown as ModelTierDb).rows();
  const configured = await readConfiguredProviders(db, ownerId, {
    catalog, modelTiers, planUsage: args.planUsage ?? null, now: reads.now, health: healthIndex,
  });

  const optimizeFor: ModelRoutingOptimizeFor = optimizeForOf(owner);
  const ownerTiers = builtinModelTiers(owner?.preferences);
  const level = (value: unknown) => (['S', 'M', 'L', 'XL'] as const).find((entry) => entry === value) ?? null;
  return {
    type: dto.type,
    definitionName: dto.definitionSource === 'builtin' ? dto.type : basename(dto.definitionSource),
    caller: { model: dto.model ?? null, size: level(dto.size), sizeReason: dto.sizeReason ?? null },
    definition: { model: dto.definitionModel ?? null, size: level(dto.definitionSize) },
    optimizeFor,
    parent: args.parent,
    providers: [...builtins, ...configured.map((entry) => entry.provider), ...orbitModelsProvider(args.onOrbitModels ?? args.parent.provider === ORBIT_MODELS_PROVIDER_SLUG, modelTiers)],
    blockedProviders: subagentBlockedProviders(owner?.preferences),
    smartSelection: modelRoutingEnabled(owner),
    engines,
    modelCatalog: catalog,
    runtimeDefaultModels: sanitizeRuntimeDefaultModels(runner?.runtimeDefaultModels),
    modelTiers,
    now: reads.now.getTime(),
    ...(Object.keys(ownerTiers).length > 0 ? { builtinModelTiers: ownerTiers } : {}),
    ...(args.runnerLabel ? { runnerLabel: args.runnerLabel } : {}),
    ...(args.strictNamedModel ? { strictNamedModel: true } : {}),
  };
}

/**
 * Orbit's own models as routing reads them: only for work that already runs on them (docs/orbit-models-design.md §5.4),
 * so from anywhere else they are not a candidate, even by name. Tiered as the same model is on a key of DeepSeek's.
 */
function orbitModelsProvider(onThem: boolean, modelTiers: readonly ModelTierRow[]): SubagentProvider[] {
  if (!onThem || !orbitModelsEnabled()) return [];
  const shipped = catalogModels(providerPreset('deepseek')!);
  return [{
    slug: ORBIT_MODELS_PROVIDER_SLUG,
    billing: 'key',
    inScope: true,
    credential: { kind: 'opencode' },
    engines: [{
      engine: AgentProvider.OPENCODE,
      models: keyModelRows(ORBIT_MODELS.map((model) => ({ ...model })), shipped, null, modelTiers),
      defaultModel: ORBIT_MODELS[0].value,
    }],
  }];
}

/** Why such work is on Orbit models, as its reasons say it. */
export const CONTINUED_ON_ORBIT_MODELS = "Continues on Orbit models: the account's own quota ran out";

/**
 * Orbit's own models for a SubAgent that nothing of the account's own can run (docs/orbit-models-design.md §7), or null. Only
 * where an owner has turned "continue on Orbit models" on, only after a quota or capacity error (`failed`: the SubAgent just had
 * one; else one is what keeps the account's providers out), and only while they answer a request. Whatever tier it asked: this
 * is the last there is.
 */
export async function continuedOnOrbitModels(
  db: Prisma.TransactionClient, args: SubagentRouteArgs, failed = false,
): Promise<SubagentCandidateTarget | null> {
  if (!await continuesOnOrbitModels(db, args.ownerId)) return null;
  const input = await subagentRouteInput(db, { ...args, onOrbitModels: true });
  if (!failed && !quotaRanOut(input)) return null;
  if (subagentCandidateRefusal(input, ORBIT_MODELS_PROVIDER_SLUG, AgentProvider.OPENCODE)) return null;
  if (await orbitModelsStanding(db, args.ownerId, args.now ?? new Date())) return null;
  return { engine: AgentProvider.OPENCODE, provider: ORBIT_MODELS_PROVIDER_SLUG, model: ORBIT_MODELS[0].value, effort: null };
}

/** A configured provider (a key or an account pool) as routing reads it, with what the Tier column shows of it. */
interface ConfiguredProvider {
  provider: SubagentProvider;
  label: string;
  kind: 'key' | 'pool';
  /** A key of the owner's own, which the tier write takes; null for a shared key or a pool. */
  providerId: string | null;
}

/**
 * The owner's keys and account pools in provider_list's order, as routeSubagent reads them: with which
 * engines each runs and the tier rows of each. Shared providers are read too, so one outside
 * usableProviderScope is recorded as removed rather than missing. Reads only.
 */
async function readConfiguredProviders(
  db: Prisma.TransactionClient,
  ownerId: string,
  { catalog, modelTiers, planUsage, now, health }: {
    catalog: RunnerModelCatalog | null; modelTiers: readonly ModelTierRow[]; planUsage: SubagentPlanUsageReader | null; now: Date;
    /** Live account health by subject key; absent, every account reads healthy (the Tier column's view). */
    health?: ReadonlyMap<string, RoutingHealthEntry[]>;
  },
): Promise<ConfiguredProvider[]> {
  const healthOf = (key: string) => {
    const entries = health?.get(key);
    return entries?.length ? { health: entries } : {};
  };
  const rows = await db.modelProvider.findMany({
    where: { enabled: true, slug: { notIn: COMPATIBILITY_GUARD_SLUGS }, OR: [{ ownerId }, { ownerId: null }] },
    orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const usable = new Set((await db.modelProvider.findMany({
    where: { id: { in: rows.map((row) => row.id) }, ...(await usableProviderScope(db, ownerId)) },
    select: { id: true },
  })).map((row) => row.id));
  const keys = rows.map((row): ConfiguredProvider => {
    const credential = keyCredential(row);
    const runsOn = credentialEngines(credential);
    const shipped = providerPreset(row.presetSlug);
    const overlaid = withPreset(row);
    const own = overlaid.models as unknown as ProviderPresetModel[];
    const presetModels = shipped ? catalogModels(shipped) : [];
    const subscription = credential.kind === 'key' && credential.subscriptionToken;
    // A subscription token's quota is the credential's own, read through the same cache as a pool member's.
    const usage = subscription ? planUsage?.snapshot(row) ?? null : null;
    const standing = subscription ? planUsage?.usageStanding(row) ?? null : null;
    // A key's health is one row for the owner (§6.1): `provider:<id>`, on a subscription token and a metered key alike.
    const keyHealth = healthOf(subjectKey({ type: 'provider', providerId: row.id }));
    const provider: SubagentProvider = {
      slug: row.slug,
      billing: subscription ? 'subscription' : 'key',
      ...(subscription ? {
        account: {
          quota: fullestWindow(usage, now),
          ...quotaTiming(usage, now),
          refused: standing === 'KEY_REFUSED',
          unreadable: usage === null || standing === 'USAGE_UNKNOWN',
          ...keyHealth,
        },
      } : 'health' in keyHealth ? { account: keyHealth } : {}),
      inScope: usable.has(row.id),
      credential,
      engines: runsOn.map((engine, index) => (
        // On its native engine a vendor that IS that engine's endpoint has the engine's own catalogue (ownModelSpace).
        // Priced from models.dev like every other preset (an Anthropic key on Claude Code, an OpenAI key on Codex).
        index === 0 && row.runtime !== AgentProvider.DSH && followsRuntimeCatalog(row)
          ? { engine, prices: catalogPrices(shipped, catalog, engine) }
          : {
            engine,
            models: keyModelRows(Array.isArray(own) ? own : [], presetModels, row.modelTiers, modelTiers),
            defaultModel: overlaid.defaultModel,
          }
      )),
    };
    return { provider, label: row.label, kind: 'key', providerId: row.ownerId === ownerId ? row.id : null };
  });

  // Account pools (provider_list lists them after the keys). A Claude pool spends its members' subscription
  // keys, read through the same cache dispatch chooses a member by; a Codex pool of one's own its ChatGPT
  // logins, whose readings the pool gateway stores; a shared Codex pool runs on OpenAI API keys, billed per token.
  const pools = await db.providerPool.findMany({
    where: usablePoolScope(ownerId),
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, slug: true, label: true, shared: true, engine: true,
      members: { where: { ownerId }, orderBy: { provider: { slug: 'asc' } }, select: { provider: true, pausedUntil: true } },
    },
  });
  const logins = await db.poolCodexLogin.findMany({
    where: { poolId: { in: pools.filter((pool) => !pool.shared).map((pool) => pool.id) }, state: 'ACTIVE' },
    orderBy: { accountId: 'asc' },
  });
  // A Codex pool's API keys, as far as whether one can run: with one, the pool runs the whole catalogue.
  const codexPoolIds = pools.filter((pool) => !pool.shared && pool.engine === AgentProvider.CODEX).map((pool) => pool.id);
  const poolKeys = codexPoolIds.length
    ? await db.poolApiKey.findMany({ where: { poolId: { in: codexPoolIds } }, select: { poolId: true, enabled: true, state: true } })
    : [];
  const later = (at: Date | null) => at !== null && at > now;
  const openai = providerPreset('openai');
  const poolProviders = pools.map((pool): ConfiguredProvider => {
    if (pool.shared) {
      return { label: pool.label, kind: 'pool', providerId: null, provider: { slug: pool.slug, billing: 'key', inScope: true,
        credential: { kind: 'pool', engine: pool.engine },
        engines: [{ engine: AgentProvider.CODEX, prices: catalogPrices(openai, catalog, AgentProvider.CODEX) }] } };
    }
    const poolHasKey = pool.engine === AgentProvider.CODEX && keyCanRun(poolKeys.filter((key) => key.poolId === pool.id));
    const members: SubagentPoolMember[] = pool.engine === AgentProvider.CODEX
      ? logins.filter((login) => login.poolId === pool.id).map((login) => {
        const usage = login.usage as PlanUsageSnapshot | null;
        const spent = later(login.spentUntil);
        const memberOffered = poolHasKey ? null : accountModels(login);
        return {
          label: login.email ?? login.accountId,
          quota: spent ? { utilization: 100, window: 'usage limit' } : fullestWindow(usage, now),
          ...quotaTiming(usage, now),
          paused: later(login.pausedUntil) || later(login.throttledUntil),
          unreadable: !spent && !usage,
          ...(memberOffered ? { offeredModels: memberOffered } : {}),
          ...healthOf(subjectKey({ type: 'pool-login', poolId: pool.id, accountId: login.accountId })),
        };
      })
      : pool.members
        .map((member) => ({ ...member.provider, pausedUntil: member.pausedUntil }))
        .filter(isPoolCandidate)
        .map((row) => {
          const standing = planUsage?.usageStanding(row) ?? null;
          const usage = planUsage?.snapshot(row) ?? null;
          return {
            label: row.label,
            quota: fullestWindow(usage, now),
            ...quotaTiming(usage, now),
            paused: later(row.pausedUntil),
            refused: standing === 'KEY_REFUSED',
            unreadable: standing === 'USAGE_UNKNOWN' || usage === null,
            ...healthOf(subjectKey({ type: 'provider', providerId: row.id })),
          };
        });
    // A Codex pool offers what its accounts' plans allow, once that is known (codex-pool-models.ts).
    const offered = pool.engine === AgentProvider.CODEX
      ? poolOfferedModels(
        logins.filter((login) => login.poolId === pool.id),
        keyCanRun(poolKeys.filter((key) => key.poolId === pool.id)),
      )
      : null;
    return { label: pool.label, kind: 'pool', providerId: null,
      provider: { slug: pool.slug, billing: 'subscription', inScope: true, credential: { kind: 'pool', engine: pool.engine },
        engines: [{ engine: pool.engine, ...(offered ? { offered } : {}) }], pool: { members } } };
  });
  return [...keys, ...poolProviders];
}

/** The models of a catalogue engine that take their tiers from a row performance has moved, and not from the owner. */
function adjustedCatalogue(engine: string, input: SubagentCatalogInput): Map<string, AdjustedModel> {
  const catalog = (input.modelCatalog?.[engine as AgentProvider] ?? []).map((model) => model.value);
  const owned = input.builtinModelTiers?.[engine];
  return new Map(matchCatalogue(catalog, input.modelTiers, engine).flatMap(({ row }, index): Array<[string, AdjustedModel]> => {
    const base = row?.baseTiers;
    if (!base || owned?.[catalog[index]]) return [];
    return [[catalog[index], { row, before: MODEL_ROUTING_LEVELS.filter((level) => base[level]) }]];
  }));
}

/**
 * What the Tier column marks of a model performance moved (docs/model-tier-adaptive-design.md §7.6): the tiers it now
 * serves and would not, each with the first runs of the change that added it, or the newest demotion's for a model
 * moved down to it (§7.3); with none added, the tiers it no longer serves. A change with no count is not marked.
 */
function learnedTiers(
  row: ModelTierRow,
  before: ReadonlySet<ModelRoutingLevel>,
  after: readonly ModelRoutingLevel[],
  changes: TierChanges,
): ProviderModelTierLearned[] {
  const added = after.filter((level) => !before.has(level));
  const removed = MODEL_ROUTING_LEVELS.filter((level) => before.has(level) && !after.includes(level));
  const history = changes.get(row.id) ?? [];
  return (added.length > 0 ? added : removed).flatMap((tier) => {
    const change = added.length === 0
      ? history.find((entry) => entry.kind === 'DEMOTE' && entry.tier === tier)
      : history.find((entry) => entry.kind === 'PROMOTE' && entry.tier === tier)
        ?? history.find((entry) => entry.kind === 'DEMOTE');
    const runs = (change?.evidence as ModelTierEventEvidence | null | undefined)?.rowRuns;
    return typeof runs === 'number' && runs > 0 ? [{ tier, ...(added.length > 0 ? {} : { removed: true }), runs }] : [];
  });
}

/** The applied changes still standing on every row performance has moved: what the Tier column's marks count from. */
async function readTierChanges(db: Prisma.TransactionClient, table: readonly ModelTierRow[]): Promise<TierChanges> {
  const moved = table.filter((row) => row.baseTiers).map((row) => row.id);
  const changes = new Map<string, Array<{ kind: string; tier: string | null; evidence: unknown }>>();
  if (moved.length === 0) return changes;
  for (const event of await db.modelTierEvent.findMany({
    where: { tierRowId: { in: moved }, kind: { in: ['PROMOTE', 'DEMOTE'] }, undoneAt: null },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { tierRowId: true, kind: true, tier: true, evidence: true },
  })) {
    const list = changes.get(event.tierRowId);
    if (list) list.push(event);
    else changes.set(event.tierRowId, [event]);
  }
  return changes;
}

/** One provider's models for the Tier column, from its engines' tier rows: each model once, with every tier it fills
 *  (lowest first) and the model tier table row it inherits them from (`inheritedFrom`, design §6). A built-in engine
 *  lists its whole catalogue, the models no row tiers as Not set, after its tiered ones; a key on that catalogue lists
 *  only its tiered rows, since the tier is the engine's to set, not the key's. */
export function providerTierModels(
  engines: readonly SubagentProviderEngine[],
  builtin: boolean,
  providerId: string | null,
  catalogInput: SubagentCatalogInput,
  ownerTiers: BuiltinModelTiers,
  quality: () => ModelQuality,
  changes: TierChanges = new Map(),
): ProviderModelTier[] {
  const models = new Map<string, ProviderModelTier>();
  // The models performance moved on some engine, and the tiers each would serve across its engines had it not.
  const moved = new Map<string, ModelTierRow>();
  const unmoved = new Map<string, Set<ModelRoutingLevel>>();
  for (const engine of engines) {
    const rows = subagentEngineRows(engine, catalogInput) as Array<SubagentModelRow & Partial<KeyModelRow>>;
    const listed: Array<SubagentModelRow & Partial<KeyModelRow>> = builtin
      ? [...rows, ...(catalogInput.modelCatalog?.[engine.engine as AgentProvider] ?? [])
        .filter((model) => !rows.some((row) => row.model === model.value))
        .map((model): SubagentModelRow => ({ model: model.value, effort: null, level: null }))]
      : engine.models ? rows : rows.filter((row) => row.level);
    const owned = engine.models ? undefined : ownerTiers[engine.engine];
    const catalogued = engine.models ? null : adjustedCatalogue(engine.engine, catalogInput);
    for (const row of listed) {
      const adjusted = catalogued ? catalogued.get(row.model) : row.adjusted;
      if (adjusted) moved.set(row.model, adjusted.row);
      const had = unmoved.get(row.model) ?? new Set<ModelRoutingLevel>();
      for (const level of adjusted ? adjusted.before : row.level ? [row.level] : []) had.add(level);
      unmoved.set(row.model, had);
      const seen = models.get(row.model) ?? {
        model: row.model,
        levels: [],
        source: null,
        editable: false,
        outputPricePerMTok: null,
        // Pooled by identity by the caller, once every row is known.
        quality: quality(),
      };
      if (row.level && !seen.levels.includes(row.level)) seen.levels.push(row.level);
      seen.source = seen.source ?? row.source ?? (owned?.[row.model] ? 'owner' : row.level ? 'catalogue' : null);
      seen.editable = seen.editable || builtin || (row.editable === true && providerId !== null);
      seen.outputPricePerMTok = seen.outputPricePerMTok ?? row.outputPricePerMTok ?? null;
      if (row.inheritedFrom && !seen.inheritedFrom) seen.inheritedFrom = row.inheritedFrom;
      models.set(row.model, seen);
    }
  }
  for (const model of models.values()) {
    model.levels.sort((a, b) => MODEL_ROUTING_LEVELS.indexOf(a) - MODEL_ROUTING_LEVELS.indexOf(b));
    const row = moved.get(model.model);
    const learned = row && model.source !== 'owner' ? learnedTiers(row, unmoved.get(model.model)!, model.levels, changes) : [];
    if (learned.length > 0) model.learned = learned;
  }
  const ordered = [...models.values()];
  if (builtin) ordered.sort((a, b) => Number(a.levels.length === 0) - Number(b.levels.length === 0));
  return ordered;
}

/** The model ids one provider offers on one engine now. */
export interface OfferedCatalogue {
  slug: string;
  label: string;
  /** The engine whose runner catalogue this is, as matchCatalogue takes it; null for a key's own model list, which
   *  routing matches by id alone (keyModelRows). */
  engine: string | null;
  models: string[];
}

/**
 * What the owner can be offered now, catalogue by catalogue: each built-in engine's on the owner's most recently
 * heard-from runner that reported one, and each usable key's and account pool's, whether that is its own model list
 * or that runner's catalogue of the engine. Reads only.
 */
export async function offeredCatalogues(
  db: Prisma.TransactionClient,
  ownerId: string,
  modelTiers: readonly ModelTierRow[],
  now = new Date(),
): Promise<OfferedCatalogue[]> {
  const catalog = ((await newestCatalogRunner(db, ownerId))?.modelCatalog ?? null) as RunnerModelCatalog | null;
  const reported = (engine: string) => (catalog?.[engine as AgentProvider] ?? []).map((model) => model.value);
  const configured = await readConfiguredProviders(db, ownerId, { catalog, modelTiers, planUsage: null, now });
  return [
    ...Object.values(AgentProvider).map((slug): OfferedCatalogue => (
      { slug, label: ENGINE_CLI_NAMES[slug], engine: slug, models: reported(slug) })),
    ...configured.filter(({ provider }) => provider.inScope).flatMap(({ provider, label }) => provider.engines.map(
      (engine): OfferedCatalogue => ({
        slug: provider.slug,
        label,
        engine: engine.models ? null : engine.engine,
        models: engine.models ? engine.models.map((model) => model.model) : reported(engine.engine),
      }))),
  ];
}

/** The owner's most recently heard-from runner that reported a model catalogue. */
function newestCatalogRunner(db: Prisma.TransactionClient, ownerId: string) {
  return db.runner.findFirst({
    where: { ownerId, modelCatalog: { not: Prisma.DbNull } },
    orderBy: [{ lastHeartbeatAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    select: { modelCatalog: true },
  });
}

/** A runner row the catalogue union is merged from: its beats and the catalogue its heartbeat reported. */
export interface RunnerCatalogueRow extends RunnerBeats {
  status: string;
  modelCatalog: unknown;
}

/** The owner's runners that reported a model catalogue, newest first. */
function catalogRunners(db: Prisma.TransactionClient, ownerId: string) {
  return db.runner.findMany({
    where: { ownerId, modelCatalog: { not: Prisma.DbNull } },
    orderBy: [{ lastHeartbeatAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    select: { status: true, ...RUNNER_BEATS, modelCatalog: true },
  });
}

/**
 * The union of the model catalogues of every runner heard from within the dispatch window (runnerIsOnline:
 * present within RUNNER_OFFLINE_AFTER_MS — the window the router considers a runner in), per engine, each id once
 * de-duplicated by its rule key (modelRuleKey, as the router matches them), the newest runner's rows first. A
 * runner outside the window contributes nothing, and so does one that never reported a catalogue. Null when no
 * recent runner has.
 */
export function recentRunnerCatalogue(runners: readonly RunnerCatalogueRow[], now: Date): RunnerModelCatalog | null {
  const merged: RunnerModelCatalog = {};
  const seen = new Map<AgentProvider, Set<string>>();
  let any = false;
  for (const runner of runners) {
    if (!runnerIsOnline(runner, now.getTime())) continue;
    const catalog = runner.modelCatalog as RunnerModelCatalog | null;
    for (const engine of Object.values(AgentProvider)) {
      const keys = seen.get(engine) ?? seen.set(engine, new Set()).get(engine)!;
      for (const model of catalog?.[engine] ?? []) {
        const key = modelRuleKey(model.value);
        if (keys.has(key)) continue;
        keys.add(key);
        (merged[engine] ??= []).push(model);
        any = true;
      }
    }
  }
  return any ? merged : null;
}

/**
 * The Providers page's Tier column and the SubAgents settings' provider list (docs/subagent-design.md §7): every
 * provider routeSubagent considers, in its order, each with the tiers the router reads for its models. The runner
 * catalogue is the union (recentRunnerCatalogue) of every runner of the owner's heard from within the dispatch
 * window, so the built-in table's rows name the models a SubAgent would get on any of them. A built-in engine
 * lists every model of that catalogue, each the owner's to tier (PATCH /providers/builtin/:engine/model-tier);
 * a key lists its own models. Reads only.
 *
 * A model's Quality is pooled over every provider and engine it ran on, by its identity (model-identity.ts), so
 * `claude-sonnet-5-5` reads the same on Claude Code and on Antigravity. `learn` is handed every model id the view
 * saw, for the ids nobody has decided to be asked about off the request (learnModelIdentities).
 */
export async function subagentTierView(
  db: Prisma.TransactionClient,
  reader: WorkReader,
  now = new Date(),
  learn?: (sightings: ModelSighting[]) => void,
): Promise<SubagentTiersResponse> {
  const { ownerId } = viewerFrom(reader);
  const owner = await db.user.findUnique({ where: { id: ownerId }, select: { preferences: true } });
  const ownerTiers = builtinModelTiers(owner?.preferences);
  const catalogInput = {
    modelCatalog: recentRunnerCatalogue(await catalogRunners(db, ownerId), now),
    builtinModelTiers: ownerTiers,
    modelTiers: await modelTierTableOf(db as unknown as ModelTierDb).rows(),
  };
  const configured = await readConfiguredProviders(db, ownerId, {
    catalog: catalogInput.modelCatalog, modelTiers: catalogInput.modelTiers, planUsage: null, now,
  });
  const changes = await readTierChanges(db, catalogInput.modelTiers);
  // Display only (docs/subagent-design.md §7.1): read beside the tiers, never handed to routeSubagent.
  const tallies = await readModelQuality(db, reader, now);
  const labels = modelLabels([], catalogInput.modelCatalog);
  const builtins: ConfiguredProvider[] = Object.values(AgentProvider).map((slug) => ({
    label: ENGINE_CLI_NAMES[slug],
    kind: 'key',
    providerId: null,
    provider: {
      slug, billing: isLoginEngine(slug) ? 'subscription' : 'key', inScope: true, credential: builtinCredential(slug), engines: [{ engine: slug }],
    },
  }));
  const label = (model: string) => labels.get(model) ?? model;
  const providers = [...builtins, ...configured]
      .filter(({ provider }) => provider.inScope)
      .map((entry, index): ProviderTierRow => {
        const builtin = index < builtins.length;
        const ordered = providerTierModels(entry.provider.engines, builtin, entry.providerId, catalogInput, ownerTiers,
          () => qualityOf(emptyTally(), label), changes);
        return {
          slug: entry.provider.slug,
          label: entry.label,
          kind: builtin ? 'builtin' : entry.kind,
          providerId: entry.providerId,
          billing: entry.provider.billing,
          models: ordered,
        };
      });

  const listed = providers.flatMap((provider) => provider.models.map((model) => ({ provider: provider.slug, model })));
  const ran = [...tallies].map(([key, tally]) => {
    const [provider, engine, model] = key.split('\u0000');
    // Antigravity's ids may carry their level (`claude-opus-5-5-high`): the same model as its base row. Only here, where
    // the engine is known: elsewhere a trailing `-max` is part of the name (`qwen3.7-max`).
    return { provider, model: engine === AgentProvider.ANTIGRAVITY ? antigravityBaseModel(model) : model, tally };
  });
  const identities = await readModelIdentities(db, [...listed.map(({ model }) => model.model), ...ran.map(({ model }) => model)]);
  const pooled = new Map<string, QualityTally>();
  for (const { model, tally } of ran) {
    const key = identities.get(model)!.key;
    const sum = pooled.get(key) ?? emptyTally();
    addTally(sum, tally);
    pooled.set(key, sum);
  }
  for (const { model } of listed) {
    model.identity = identities.get(model.model)!;
    model.quality = qualityOf(pooled.get(model.identity.key) ?? emptyTally(), label);
  }
  learn?.([
    ...listed.map(({ provider, model }) => ({ model: model.model, label: labels.get(model.model) ?? null, provider })),
    ...ran.map(({ provider, model }) => ({ model, provider })),
  ]);
  return { providers };
}
