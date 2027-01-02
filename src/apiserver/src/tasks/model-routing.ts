import { createHash } from 'node:crypto';
import {
  AgentProvider,
  ENGINE_CLI_NAMES,
  PLAN_USAGE_LONG_WINDOW_MINS,
  PermissionMode,
  antigravityBaseModel,
  antigravityModelQuota,
  RunFailureKind,
  autoAvailable,
  credentialIsAnthropicBound,
  modelLongBuckets,
  runnerCatalogRow,
  settingLink,
  type AnthropicBoundCredential,
  type OrbitModelsStopCode,
  type PlanUsage,
  type PlanUsageBucket,
  type PlanUsageLongBucket,
  type RunnerModelCatalog,
  type RunnerModelInfo,
  type RuntimeDefaultModels,
  askerNotSignedInText,
} from '@orbit/shared';
import { modelRuleKey } from '../runner-api/model-identity';
import {
  CELL_MIN_SAMPLES,
  EXPLORATION_RUNS_PER_CELL_PER_DAY,
  EXPLORATION_SHARE,
  TRIAL_MAX_SAMPLES,
  TRIAL_RUNS_PER_ROW_PER_DAY,
  acceptanceKind,
} from './model-tier-evidence';
import type { ModelTierCellStanding, ModelTierRow } from './model-tier-table';

/** Version 3: account health removes, ranks and holds (docs/routing-account-health-design.md §7). Version 4: a pin
 *  on an account health set aside holds with the pin named, or is relaxed when the owner allows it (§7.5). Version 5:
 *  a failed run is escalated from the tier it ran at, and a run goes at most one tier below the one asked, else the
 *  task waits (docs/model-routing-design.md §3.3, §3.6). Version 6: within a tier a task run ranks a cell shown worse
 *  after the others, and an escalated run does not go back to the row that just failed (docs/model-tier-adaptive-design.md
 *  §6.4, §6.10). Version 7: one eligible first run in five at an explored tier goes to that tier's exploration queue,
 *  ahead of the Agent's own engine (§6.2, §6.8, §6.9). Version 8: one eligible first run in ten at a tier a row is
 *  being tried at runs on that row, one tier below, at the effort the promotion would write, and the runs no draw can
 *  take are its control arm (§6.1 to §6.6). Version 9: a task's first run that would stay on the Agent's own engine
 *  goes instead to a subscription whose weekly or monthly quota is at least PACE_MARGIN_POINTS behind pace, so that
 *  quota is spent before it resets unused (owner, 2026-12-04; docs/model-routing-design.md §6.1). Version 10: a model
 *  pin moved to another provider (§7.5) skips a Claude account whose Opus or Fable weekly window is at the limit. */
export const MODEL_ROUTING_POLICY_VERSION = 10;
export const MODEL_ROUTING_LEVELS = ['S', 'M', 'L', 'XL'] as const;
export type ModelRoutingLevel = (typeof MODEL_ROUTING_LEVELS)[number];

export const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The highest of a model's own levels at or below `wanted`, else its lowest; null when it reports none. */
function clampEffort(wanted: string, levels: readonly string[] | undefined): string | null {
  if (!levels?.length) return null;
  const rank = (level: string) => EFFORT_ORDER.indexOf(level.toLowerCase());
  const ranked = levels.filter((level) => rank(level) >= 0).sort((a, b) => rank(a) - rank(b));
  if (ranked.length === 0) return null;
  return [...ranked].reverse().find((level) => rank(level) <= rank(wanted)) ?? ranked[0];
}

/** The row of the model tier table an id is (docs/model-tier-table-design.md §3): the one whose rule keys hold the id's
 *  (modelRuleKey: vendor prefix, Cursor variant, Harness token, case and `5.5`/`5-5` ignored). An Antigravity id
 *  drops its level suffix first (`claude-opus-5-5-high`), which only the engine tells apart from a name's own
 *  ending. Null when no row is it. */
export function modelTierRowOf(model: string, table: readonly ModelTierRow[], engine?: string | null): ModelTierRow | null {
  const key = tierKey(model, engine);
  return table.find((row) => row.ruleKeys.includes(key)) ?? null;
}

/** The key a catalogue id is matched to the table by. */
function tierKey(model: string, engine?: string | null): string {
  return modelRuleKey(engine === AgentProvider.ANTIGRAVITY ? antigravityBaseModel(model) : model);
}

/** The lowest tier a row of the table serves; null for none. */
export function lowestTier(row: ModelTierRow | null): ModelRoutingLevel | null {
  return row ? MODEL_ROUTING_LEVELS.find((level) => row.tiers[level]) ?? null : null;
}

/** The highest tier a tier → effort map serves; null for none. */
function highestTier(tiers: ModelTierRow['tiers']): ModelRoutingLevel | null {
  return [...MODEL_ROUTING_LEVELS].reverse().find((level) => tiers[level]) ?? null;
}

/**
 * The tiers a key's own model list gives a model whose row performance has moved
 * (docs/model-tier-adaptive-design.md §7.3). `listed` is the one tier the list gives it otherwise (its preset's, else
 * the row's lowest) and `base` the top of the tiers a person last set (`baseTiers`). Where the model stands at `base`
 * and the row was promoted above it, it serves every tier from there up to the row's top: that list took part in the
 * trial. Where it stands above the row's new top, it moves down to that top. Otherwise, and for a row no automatic
 * change is in effect on, `listed` alone, as before. Never asked for a tier the owner set by hand, which is not moved.
 */
export function keyListTiers(listed: ModelRoutingLevel, row: ModelTierRow | null): ModelRoutingLevel[] {
  const top = row?.baseTiers ? highestTier(row.tiers) : null;
  const base = row?.baseTiers ? highestTier(row.baseTiers) : null;
  if (!top || !base) return [listed];
  const at = (level: ModelRoutingLevel) => MODEL_ROUTING_LEVELS.indexOf(level);
  if (at(top) > at(base) && listed === base) return MODEL_ROUTING_LEVELS.slice(at(listed), at(top) + 1);
  if (at(top) < at(listed)) return [top];
  return [listed];
}

/**
 * Why routing removes every candidate a benched row would give (docs/model-tier-adaptive-design.md §4.6), with the
 * first runs the daily job last counted at the row's lowest tier when it left them; null for a row that is not benched.
 * A benched model can still be chosen by name.
 */
export function benchedReason(row: ModelTierRow | null): string | null {
  if (!row?.benchedAt) return null;
  const tier = lowestTier(row);
  const cell = tier ? row.standing?.[tier] : undefined;
  const counts = cell && cell.samples > 0 ? ` (${cell.passes} of ${cell.samples} first runs passed)` : '';
  return `Benched: below the other ${tier ? `tier ${tier} ` : ''}models${counts}`;
}

/** Own-tier first runs (an effective size) a tier needs before the presumption from a lower tier ends: the demotion
 *  test's minimum (docs/model-tier-adaptive-design.md §4.3). */
const OWN_RECORD_SAMPLES = 15;

/** Why a candidate ranks after the others of its fit for a task run (docs/model-tier-adaptive-design.md §6.10): the
 *  row, the tier at which the daily job showed it worse, and the first runs counted there. */
export interface ShownWorse {
  name: string;
  tier: ModelRoutingLevel;
  passes: number;
  samples: number;
}

/**
 * Whether a row's cell at `level` is shown worse: by its own standing there, else presumed from the nearest lower tier
 * the row holds that is, until the row has OWN_RECORD_SAMPLES first runs of its own at `level`. The presumption is
 * about order only. Null for a tier the row does not hold, and for a locked row, whose cells the job no longer writes.
 */
export function shownWorse(row: ModelTierRow | null, level: ModelRoutingLevel): ShownWorse | null {
  if (!row?.standing || row.autoLocked || !row.tiers[level]) return null;
  const own = row.standing[level];
  const tier = own?.state === 'worse' ? level
    : (own?.effectiveSamples ?? 0) >= OWN_RECORD_SAMPLES ? undefined
      : MODEL_ROUTING_LEVELS.slice(0, MODEL_ROUTING_LEVELS.indexOf(level)).reverse()
        .find((lower) => row.tiers[lower] && row.standing![lower]?.state === 'worse');
  if (!tier) return null;
  const { passes, samples } = row.standing[tier]!;
  return { name: row.name, tier, passes, samples };
}

/** The reason line that names a row ranked last at `level` (§6.10). */
function shownWorseLine(worse: ShownWorse, level: ModelRoutingLevel): string {
  const counts = worse.samples > 0 ? ` (${worse.passes} of ${worse.samples} first runs passed)` : '';
  const presumed = worse.tier === level ? ''
    : `, so it ranks last at tier ${level} too until it has ${OWN_RECORD_SAMPLES} first runs there`;
  return `${worse.name} is below the other tier ${worse.tier} models${counts}${presumed}`;
}

/** A rule key split at its version, the first run of digits joined by `-`: `gpt-6-2-sol` is `gpt-{v}-sol` at [6, 2].
 *  Null for a key with no digits. */
function versionSplit(key: string): { template: string; version: number[] } | null {
  const run = /\d+(?:-\d+)*/.exec(key);
  if (!run) return null;
  return {
    template: `${key.slice(0, run.index)}{v}${key.slice(run.index + run[0].length)}`,
    version: run[0].split('-').map(Number),
  };
}

/** Positive when version `a` is higher than `b`; a part one of them lacks is 0. */
function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const order = (a[i] ?? 0) - (b[i] ?? 0);
    if (order) return order;
  }
  return 0;
}

/** What the model tier table says of one model of a catalogue. */
export interface CatalogueMatch {
  /** The row whose tiers the model takes: its own, else the one it inherits. Null: untiered. */
  row: ModelTierRow | null;
  /** The name of `row` when the model inherits it as a later version: its tiers are unmeasured for this model. */
  inheritedFrom: string | null;
}

/** A catalogue matched to the model tier table (docs/model-tier-table-design.md §3), aligned with `models`: each
 *  takes its own row (modelTierRowOf), else inherits one as a later version. A model's predecessor is the row with
 *  the same template (versionSplit) at the highest version below the model's, and of the models of one predecessor
 *  only the highest version in this catalogue inherits it (every spelling of it). */
export function matchCatalogue(models: readonly string[], table: readonly ModelTierRow[], engine?: string | null): CatalogueMatch[] {
  const versions = table.flatMap((row) => row.ruleKeys.flatMap((key) => {
    const split = versionSplit(key);
    return split ? [{ row, ...split }] : [];
  }));
  const newest = new Map<ModelTierRow, number[]>();
  const matched = models.map((model) => {
    const own = modelTierRowOf(model, table, engine);
    const split = own ? null : versionSplit(tierKey(model, engine));
    if (!split) return { own, heir: null };
    const [predecessor] = versions
      .filter((entry) => entry.template === split.template && compareVersions(entry.version, split.version) < 0)
      .sort((a, b) => compareVersions(b.version, a.version));
    if (!predecessor) return { own, heir: null };
    const held = newest.get(predecessor.row);
    if (!held || compareVersions(split.version, held) > 0) newest.set(predecessor.row, split.version);
    return { own, heir: { row: predecessor.row, version: split.version } };
  });
  return matched.map(({ own, heir }) => {
    if (own || !heir || compareVersions(heir.version, newest.get(heir.row)!) < 0) return { row: own, inheritedFrom: null };
    return { row: heir.row, inheritedFrom: heir.row.name };
  });
}

/** A catalogue's tier rows by the model tier table: at each tier, the rows that serve it in the table's position
 *  order, each with the first model of the catalogue that inherits it and then the first it matches (matchCatalogue),
 *  at the row's effort for that tier, clamped to the model's own levels; then every other model untiered (reachable
 *  by name). Claude Code's catalogue reports no levels, so a model of it that lists none takes the row's effort as
 *  written. A benched row's rows say so (`benched`): the router removes them. A cell shown worse says so (`worse`):
 *  a task run ranks it last. */
function modelTierRows(engine: string, catalog: readonly RunnerModelInfo[], table: readonly ModelTierRow[]): SubagentModelRow[] {
  const ordered = [...table].sort((a, b) => a.position - b.position);
  const matches = matchCatalogue(catalog.map((model) => model.value), ordered, engine);
  const rows: SubagentModelRow[] = [];
  const tiered = new Set<string>();
  for (const level of MODEL_ROUTING_LEVELS) {
    for (const entry of ordered) {
      const wanted = entry.tiers[level];
      if (!wanted) continue;
      const benched = benchedReason(entry);
      // The later version first: it is placed just before its predecessor (design §7, A2).
      const worse = shownWorse(entry, level);
      for (const inheritedFrom of [entry.name, null]) {
        const model = catalog[matches.findIndex((match) => match.row === entry && match.inheritedFrom === inheritedFrom)];
        if (!model) continue;
        const unlisted = engine === AgentProvider.CLAUDE && !model.reasoningLevels?.length;
        rows.push({
          model: model.value, effort: unlisted ? wanted : clampEffort(wanted, model.reasoningLevels), level,
          ...(inheritedFrom ? { inheritedFrom } : {}),
          ...(benched ? { benched } : {}),
          ...(worse ? { worse } : {}),
        });
        tiered.add(model.value);
      }
    }
  }
  return [...rows, ...catalog.filter((row) => !tiered.has(row.value)).map((row) => ({ model: row.value, effort: null, level: null }))];
}

/** The effort each tier asks of a model the owner tiers: clamped to the model's own levels (clampEffort). */
export const OWNER_TIER_EFFORT: Record<ModelRoutingLevel, string> = { S: 'low', M: 'medium', L: 'high', XL: 'max' };

/** The owner's tiers for the models of a built-in engine's catalogue, engine → model → tier
 *  (`UserPreferences.builtinModelTiers`, docs/subagent-design.md §7). */
export type BuiltinModelTiers = Readonly<Record<string, Readonly<Record<string, ModelRoutingLevel>>>>;

/** An engine's catalogue rows with the owner's tiers applied: each model the owner tiers leaves the model tier
 *  table's rows and takes one row at the owner's tier, the tier's effort clamped to its levels.
 *  A tier for a model the catalogue does not report adds nothing. Untiered rows stay last. */
function withOwnerTiers(
  rows: SubagentModelRow[],
  catalog: readonly RunnerModelInfo[],
  owned: Readonly<Record<string, ModelRoutingLevel>> | undefined,
): SubagentModelRow[] {
  const set = owned ? catalog.filter((row) => owned[row.value]) : [];
  if (set.length === 0) return rows;
  const names = new Set(set.map((row) => row.value));
  const kept = rows.filter((row) => !names.has(row.model));
  const own = set.map((row) => ({
    model: row.value, effort: clampEffort(OWNER_TIER_EFFORT[owned![row.value]], row.reasoningLevels), level: owned![row.value],
  }));
  return [...kept.filter((row) => row.level), ...own, ...kept.filter((row) => !row.level)];
}

/** The engines a workspace's routing choice may name: the ones a run can be routed onto from another (§4.3, §6). */
export const MODEL_ROUTING_ENGINES: readonly string[] = [AgentProvider.CLAUDE, AgentProvider.CODEX];

/** At or above this share of a window used, an engine is not picked for a fresh run (§6). */
export const ENGINE_QUOTA_LIMIT = 90;

/** What account health says of an account at the moment of the route (docs/routing-account-health-design.md §7.1). */
export type RoutingHealthState = 'blocked' | 'suspect' | 'cooldown' | 'trial-due' | 'trial-running';

/** One live account-health entry, as routing input carries it: at most one for the whole account, one per model. */
export interface RoutingHealthEntry {
  state: RoutingHealthState;
  /** Null: the whole account. Otherwise the one model the entry is about. */
  model: string | null;
  /** The RunFailureKind that set it, or UNCLASSIFIED_ADMISSION for the breaker. */
  kind: string;
  /** The provider's own words. */
  said?: string;
  /** When the streak began, and when the account last refused a run (ms). */
  since: number;
  last: number;
  /** When it ends (ms): a block's or cool-down's end, a suspect period's, or a trial claim's. */
  until: number;
  trips: number;
  /** The health subject (account-health.ts subjectKey): what a dispatch claims the account's due trial by. */
  subject: string;
}

/** The states that take an account, or one model on it, out of the pool (§7.1); suspect and trial-due do not. */
const HEALTH_REMOVES: ReadonlySet<RoutingHealthState> = new Set(['blocked', 'cooldown', 'trial-running']);

/** The engine as the provider's words are attributed to it: its product name. */
const productOf = (engine: string): string => ENGINE_CLI_NAMES[engine as AgentProvider] ?? engine;

/** The Why line of an account or model health removes (§7.1): what the provider said, since when, and its end. */
export function healthLine(entry: RoutingHealthEntry, engine: string): string {
  const since = minuteOf(entry.since);
  const until = minuteOf(entry.until);
  if (entry.state === 'trial-running') return 'The account is being tried now by another run';
  const quoted = entry.said ? ` "${entry.said}"` : '';
  if (entry.model) {
    if (entry.kind === 'CAPACITY') {
      return `${entry.model} was at capacity on this account at ${minuteOf(entry.last)}; used again from ${until}`;
    }
    return `${entry.model} is not available on this account${entry.said ? `: "${entry.said}"` : ''} (tried again at ${until})`;
  }
  switch (entry.kind) {
    case 'ACCOUNT_ACTION_REQUIRED':
      return `The account needs your action${entry.said ? `: ${productOf(engine)} said${quoted}` : ''} (since ${since}; tried again at ${until})`;
    case 'CREDENTIAL_REFUSED':
      return `The provider refused the account's credential (since ${since}; tried again at ${until})`;
    case 'ACCESS_DENIED':
      return `The provider does not allow this account to run${entry.said ? `:${quoted}` : ''} (since ${since}; tried again at ${until})`;
    case 'USAGE_LIMIT':
      return `The account hit its usage limit; used again from ${until}`;
    case 'CAPACITY':
      return `The account was at capacity at ${minuteOf(entry.last)}; used again from ${until}`;
    default:
      return `The account failed to start ${Math.max(entry.trips, 1) + 1} runs in a row at no cost; tried again at ${until}`;
  }
}

/** The account-level entry that removes an account, if one does. */
function accountRemoval(health: readonly RoutingHealthEntry[] | undefined): RoutingHealthEntry | null {
  return health?.find((entry) => entry.model === null && HEALTH_REMOVES.has(entry.state)) ?? null;
}

/** The model-level entries that remove one model each, by model. */
function modelRemovals(health: readonly RoutingHealthEntry[] | undefined): Map<string, RoutingHealthEntry> {
  return new Map((health ?? [])
    .filter((entry) => entry.model !== null && HEALTH_REMOVES.has(entry.state))
    .map((entry) => [entry.model!, entry]));
}

/** What an account's health leaves of it in the pool: ranked last while suspect, and the trial it is due. */
function healthStanding(health: readonly RoutingHealthEntry[] | undefined): {
  suspect: boolean; trial: RoutingHealthEntry | null; modelHealth: Map<string, RoutingHealthEntry>;
} {
  const account = health?.find((entry) => entry.model === null);
  return {
    suspect: account?.state === 'suspect',
    trial: account?.state === 'trial-due' ? account : null,
    modelHealth: modelRemovals(health),
  };
}

/** What the target runner says of one engine, for the account a run there would use (§6). */
export interface ModelRoutingEngineState {
  signedOut?: boolean;
  /** The runner's auth probe could not confirm sign-in (auth === 'unknown'): ranked after confirmed providers. */
  authUnknown?: boolean;
  /** Claude's own sign-in on a runner whose Claude connection to Anthropic is in a region Anthropic does not offer
   *  Claude in (docs/claude-region-check-contract.md §12): ruled out as a signed-out engine is. */
  regionBlocked?: boolean;
  /** The fullest of that account's windows that cap the whole engine, not one model family. */
  quota?: { utilization: number; window: string } | null;
  /** That account is paused on the runner. */
  paused?: boolean;
  /** No quota reading for that account: `quota` null then says nothing about its headroom. Only the SubAgent
   *  router reads it (routeSubagent ranks such an account after those whose headroom is known). */
  quotaUnread?: boolean;
  /** When what that account has left goes to waste (quotaExpiresAt, ms); null when no reset is known. And whether a
   *  window is nearly spent (quotaNearLimit). Only the SubAgent router reads them: soonest expiry first. */
  expiresAt?: number | null;
  /** How long the window whose reset expiresAt is lasts, in minutes; null when no window says. A weekly or monthly
   *  quota about to reset is one about to go to waste (SUBAGENT_WASTE_WINDOW_MS); a 5-hour one always resets soon. */
  expiryWindowMins?: number | null;
  nearLimit?: boolean;
  /** That account's Opus weekly window, in percent; null when none is live. At ENGINE_QUOTA_LIMIT Opus is not routed onto. */
  opusUtilization?: number | null;
  /** That account's Fable weekly limit, in percent; null when none is live. At ENGINE_QUOTA_LIMIT Fable is not routed onto. */
  fableUtilization?: number | null;
  /** Antigravity's per-model-group quota buckets (gemini, 3p, model-own), judged per model rather than whole-account. */
  buckets?: readonly PlanUsageBucket[];
  /** What account health says of that account (docs/routing-account-health-design.md §7.1); absent: healthy. */
  health?: readonly RoutingHealthEntry[];
  /** That account's weekly and monthly quotas (longBuckets), each with its own share, reset and length, and the
   *  account they are, as account health keys it (subjectKey): what a task run's pace reads (docs/model-routing-design.md §6.1). Absent: none read. */
  paceBuckets?: readonly PlanUsageLongBucket[];
  paceSubject?: string;
  /** Where the runner's accounts of the engine disagree and the run there is not on Default: why it can run although
   *  Default is signed out, in one sentence. Absent otherwise. Only provider_list's workspace view reads it. */
  signInNote?: string;
  /** The workspace pins the engine to an account that is signed out while another of the runner's accounts is
   *  signed in: both, as the reason names them (quoted Orbit labels, never an email). */
  pinnedSignedOut?: { account: string; alternative: string };
}

export interface ModelRoutingSelection {
  /** The credential the run spends (docs/provider-engine-contract.md §4.4): the baseline's own, or —
   *  on an engine the baseline credential cannot run — that engine's own sign-in, named by the engine. */
  provider: string;
  model: string | null;
  effort: string | null;
}

export type ModelRoutingOutcome =
  'FAILED' | 'ACCEPTANCE_FAILED' | 'VERIFICATION_FAILED' | 'SENT_BACK' | 'OK';

/**
 * Why a failed run is not counted against its task (docs/routing-account-health-design.md §7.4): its failure was the
 * account's or the provider's, not the task's (common/run-not-counted.ts decides it, for routing and the failure
 * budget alike). `harness` is a failure of Orbit's own (a HARNESS failure code), `setup` a machine or workspace that
 * cannot run the task (a SETUP code: an engine not installed, a source it cannot reach), `policy-gate` a start a project
 * rule refused (a POLICY_GATE code): none of them is the task's, and none is its model's.
 */
export type ModelRoutingNotCounted =
  | 'check' | 'usage-limit' | 'capacity' | 'account' | 'transport' | 'admission' | 'harness' | 'setup' | 'policy-gate';

/** The arm a run of the draw is recorded in (task_route_decision.trial_arm). */
export type ModelRoutingTrialArm = 'trial' | 'control' | 'explore';

/** Where a routed run's tier came from (docs/model-tier-adaptive-design.md §6.6): the task's suggestion, the
 *  structural rule, the Optimize For minimum, or an earlier run's failure. */
export type ModelRoutingTierSource = 'hint' | 'rule' | 'default' | 'escalate';

export interface ModelRoutingRun {
  ordinal: number;
  status: string;
  /** Set when the run is skipped for escalation; absent, it counts. */
  notCounted?: ModelRoutingNotCounted | null;
  /** The provider the run was a refused trial of (§6.5), when it was one. */
  trialOf?: string | null;
  /** The prior decision's tier, including a shadow decision; null falls back to the actual model. */
  level?: ModelRoutingLevel | null;
  /** The tier the run ran at: its pick's own tier row, which is not `level` when nothing in the asked tier could run.
   *  Null or absent for a run recorded before decisions kept it, and for an untiered pick: `level` counts then. */
  ranLevel?: ModelRoutingLevel | null;
  /** How the draw recorded the run (docs/model-tier-adaptive-design.md §6.6, §6.12), and the model tier table row it
   *  tried or explored. Absent for a run no draw recorded. */
  trialArm?: ModelRoutingTrialArm;
  trialRowId?: string;
  model?: string | null;
  effort?: string | null;
  runtime?: string;
  /** Includes a verifier FAIL or owner SEND_BACK after this work run. */
  outcome?: ModelRoutingOutcome;
}

export interface ModelRoutingFeatures {
  completionCriterion?: string | null;
  hasAcceptanceCommand?: boolean;
  verifiesTask?: boolean;
  isForeman?: boolean;
  dependents?: number;
  promptChars?: number;
}

/** Structural inference uses only the same value snapshot recorded with the decision. */
export function inferRuleTier(features: ModelRoutingFeatures = {}): {
  level: ModelRoutingLevel | null; source: 'rule'; reasons: string[];
} {
  const validCount = (value: number | undefined): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const { completionCriterion, hasAcceptanceCommand, verifiesTask, isForeman, dependents, promptChars } = features;
  let level: ModelRoutingLevel | null = null;
  let body = 'No structural rule matched';
  if (isForeman === true || verifiesTask === true ||
      completionCriterion === 'OWNER_CONFIRMED' || completionCriterion === 'VERIFICATION') {
    level = 'L';
    body = 'Tier L: review or coordination requires a conservative starting tier';
  } else if ((validCount(dependents) && dependents >= 3) || (validCount(promptChars) && promptChars >= 8000)) {
    level = 'L';
    body = 'Tier L: broad dependency impact or a large prompt';
  } else if (completionCriterion === 'EXECUTABLE' && hasAcceptanceCommand === true) {
    level = 'M';
    body = 'Tier M: executable work with acceptance feedback';
    if (dependents === 0 && validCount(promptChars) && promptChars > 0 && promptChars <= 2000) {
      level = 'S';
      body = 'Tier S: bounded executable work with immediate acceptance feedback';
    }
  }
  return { level, source: 'rule', reasons: [`[rule] Rule inference — ${body}`] };
}

export type ModelRoutingOptimizeFor = 'cost' | 'balance' | 'intelligence';

export interface ModelRoutingInput {
  optimizeFor?: ModelRoutingOptimizeFor;
  features?: ModelRoutingFeatures;
  task: {
    /** The task's engine pin: like a provider pin, it keeps the run on its engine. */
    engine?: string | null;
    provider?: string | null;
    model?: string | null;
    modelHint?: ModelRoutingLevel | null;
    modelHintReason?: string | null;
  };
  baseline: ModelRoutingSelection & {
    /** The engine the baseline runs on; absent, `environment.runtime`. */
    engine?: string;
    /** Every engine the baseline credential can run on (the shared compatibility table). A run moved to
     *  one of them keeps that credential; absent, the credential runs on its own engine only. */
    engines?: readonly string[];
  };
  /** Work runs only, newest first. The caller supplies ordering and quota classification. */
  history: readonly ModelRoutingRun[];
  environment: {
    /** Resolved runtime of task.provider, or baseline.provider when the task has no provider pin. */
    runtime: string;
    /** Configured providers with their own model space have no runtime tier table. */
    hasOwnModelSpace?: boolean;
    modelCatalog?: RunnerModelCatalog | null;
    runtimeDefaultModels?: RuntimeDefaultModels | null;
    defaultPermissionMode?: string | null;
    planUsage?: PlanUsage | null;
  };
  engines?: {
    /** For a verification task: the engine the task it verifies last ran on, which the pick moves off when it can. */
    verifiedRunEngine?: string | null;
  };
  /** What the SubAgent router reads for the Agent's runner (runner-api/subagent-route.ts subagentRouteInput): the
   *  pool a tiered run is picked from. Absent: nothing was read, and the run keeps the agent's model. */
  pool?: SubagentRoutingInput | null;
  /** The server's Adaptive tiers switch (docs/model-tier-adaptive-design.md §7.1). Off: no standing is read and an
   *  escalated run may go back to the row that failed. Absent: on. */
  adaptive?: boolean;
  /** The owner's UserPreferences.relaxBlockedPins (docs/routing-account-health-design.md §7.5): a pin on an account
   *  health set aside may run elsewhere. Off (absent): the task holds with the pin named. */
  relaxBlockedPins?: boolean;
  /** What the draw reads beside the pool (docs/model-tier-adaptive-design.md §6.2, §6.8). Only a dispatch passes it:
   *  absent, no run is drawn. */
  draw?: {
    /** The task's id, which seeds the draw. */
    taskId: string;
    /** The server's Own-tier exploration switch (§7.1). */
    exploration: boolean;
    /** The exploration runs each cell has started in the last 24 hours, by exploreCellKey: every owner's, and the
     *  picks this batch has already made. */
    exploreRuns: ReadonlyMap<string, number>;
    /** The tier trial runs of each row on trial, by row id: every owner's, and the picks this batch has already
     *  made. Absent: the server's Tier trials switch is off, and no run is tried or counted as control. */
    trialRuns?: ReadonlyMap<string, TierTrialRuns>;
    /** The hourly cap's count (docs/model-routing-design.md §6.1), before this run, with the picks this batch has
     *  already made: the owner's first runs in the last hour that could have been sent to a subscription behind pace
     *  (`quotaPaceEligible`), and of them the ones that were, by account (QuotaPaceReading.subject). Absent: no run is. */
    paceRuns?: { eligible: number; bySubject: ReadonlyMap<string, number> };
  };
}

export interface ModelRoutingDecision extends ModelRoutingSelection {
  policyVersion: typeof MODEL_ROUTING_POLICY_VERSION;
  level: ModelRoutingLevel | null;
  /** The engine the run starts on: the baseline's, or the one the route moved it to (§6). */
  engine: string;
  reasons: string[];
  /** Nothing can run it now (docs/routing-account-health-design.md §7.5): the run is not started, and the task waits. */
  hold?: ModelRoutingHold;
  /** The pick's account is due a trial (§6.5): the dispatch claims it before the run starts. */
  trial?: { subject: string; scopeModel: string; provider: string };
  /** A pin was relaxed off an account health set aside (§7.5): the run goes where it says, tier or not. */
  relaxed?: true;
  /** The tier of the pick's own row, which is not `level` when nothing in the asked tier could run: what the next
   *  run is escalated from when this one fails. Null for an untiered pick; absent when nothing was routed. */
  pickLevel?: ModelRoutingLevel | null;
  /** The run is an own-tier exploration run (docs/model-tier-adaptive-design.md §6.12): the row explored, the part of
   *  its tier's queue that gave the run, and the draw's value. */
  explore?: { rowId: string; part: 'below' | 'share'; draw: number };
  /** The run belongs to a tier trial episode (§6.6): the row tried, whether this run tries it or is its control, and
   *  the draw's value. */
  tierTrial?: { rowId: string; arm: 'trial' | 'control'; draw: number };
  /** The run left the Agent's own engine for a subscription behind pace (docs/model-routing-design.md §6.1). */
  quotaPace?: QuotaPaceDiversion;
  /** A first run that could have been sent to a subscription behind pace, sent or not (§6.1): what the hourly cap
   *  counts its share against. Not pinned, not a verification, in neither arm of a draw. */
  quotaPaceEligible?: true;
}

/**
 * Why a task waits instead of starting a run. ACCOUNT_NEEDS_ACTION (docs/routing-account-health-design.md §7.5): each
 * account that could have run it, and when the first is tried again. MODEL_TIER_UNAVAILABLE
 * (docs/model-routing-design.md §3.6): nothing in the asked tier, above it, untiered or one tier below can run, and a
 * run is not started further down. ORBIT_MODELS_STOPPED (docs/orbit-models-design.md §7): it would run on Orbit's own
 * models, and the free credit or the day's limit answers no request now.
 */
export interface ModelRoutingHold {
  kind: 'ACCOUNT_NEEDS_ACTION' | 'MODEL_TIER_UNAVAILABLE' | 'ORBIT_MODELS_STOPPED';
  /** ORBIT_MODELS_STOPPED: which of its stops it is, as a turn that ended on it is coded. */
  code?: OrbitModelsStopCode;
  /** One sentence: "Waiting for an account: …. Next try at …", the pin named, or "Waiting for a model in tier …". */
  reason: string;
  /** The earliest end among `accounts` (ISO): the hold lifts then, and the held task takes the trial. Null for a tier
   *  hold no account's health end is known for: every dispatch routes the task again, so it starts at the first one
   *  that finds a model in reach. */
  until: string | null;
  /** The accounts health set aside, each with its line and its end; empty when none was. */
  accounts: Array<{ provider: string; engine: string | null; line: string; until: string }>;
  /** A pinned task held with relaxation off: the setting that would let it run elsewhere (§7.5), as a link. */
  setting?: string;
}

const FAILURE_WORDING = {
  FAILED: 'failed',
  ACCEPTANCE_FAILED: 'failed its acceptance command',
  VERIFICATION_FAILED: 'was failed by its verifier',
  SENT_BACK: 'was sent back by the owner',
} as const;

/** The tier a run counts as for escalation: the one it ran at (its pick's own tier row), else the one its decision
 *  asked, else the lowest tier of its model's row of the model tier table (`table`), else, on Codex, the tier its
 *  effort stands for in that table (effortLevel). */
export function priorLevel(run: ModelRoutingRun, runtime: string, table: readonly ModelTierRow[]): ModelRoutingLevel | null {
  if (run.ranLevel) return run.ranLevel;
  if (run.level) return run.level;
  const ran = run.runtime ?? runtime;
  const tier = run.model ? lowestTier(modelTierRowOf(run.model, table, ran)) : null;
  if (tier) return tier;
  return ran === AgentProvider.CODEX ? effortLevel(run.effort, table) : null;
}

/** The tier an effort stands for: the first whose rows all ask at least that much (with the starting rows low is S,
 *  medium M, high L, xhigh XL). Null for no effort, one nobody ranks, or one above every tier's. */
function effortLevel(effort: string | null | undefined, table: readonly ModelTierRow[]): ModelRoutingLevel | null {
  const ran = EFFORT_ORDER.indexOf(effort ?? '');
  if (ran < 0) return null;
  return MODEL_ROUTING_LEVELS.find((level) => {
    const asked = table.map((row) => EFFORT_ORDER.indexOf(row.tiers[level] ?? '')).filter((rank) => rank >= 0);
    return asked.length > 0 && Math.min(...asked) >= ran;
  }) ?? null;
}

/** The tier a run asks for before any earlier run raises it: the task's suggestion, else the rule's, and for a task
 *  with no suggestion at least the Optimize For minimum. */
export function startingTier(
  modelHint: ModelRoutingLevel | null | undefined,
  features: ModelRoutingFeatures | undefined,
  mode: ModelRoutingOptimizeFor,
): { level: ModelRoutingLevel | null; source: Exclude<ModelRoutingTierSource, 'escalate'> | null; reasons: string[] } {
  const rule = modelHint ? null : inferRuleTier(features);
  let level = modelHint ?? rule?.level ?? null;
  let source: Exclude<ModelRoutingTierSource, 'escalate'> | null = modelHint ? 'hint' : rule?.level ? 'rule' : null;
  const reasons: string[] = rule?.level ? [...rule.reasons] : [];
  const floor = mode === 'balance' ? 'M' : mode === 'intelligence' ? 'L' : null;
  if (!modelHint && floor && (!level || MODEL_ROUTING_LEVELS.indexOf(level) < MODEL_ROUTING_LEVELS.indexOf(floor))) {
    level = floor;
    source = 'default';
    reasons.push(`[default] Tier ${floor}: ${mode === 'balance' ? 'Balance' : 'Intelligence'} minimum for a task without a suggestion`);
  }
  return { level, source, reasons };
}

/** Where the tier `routeTaskRun` decided for `input` came from, read off the same values: `escalate` after a counted run
 *  that failed, else what the starting tier came from. Null when `level`, the decision's, is none. */
export function routedTierSource(input: ModelRoutingInput, level: ModelRoutingLevel | null): ModelRoutingTierSource | null {
  if (!level) return null;
  const last = input.history.find((run) => !run.notCounted);
  if (last?.outcome && last.outcome !== 'OK'
    && priorLevel(last, input.environment.runtime, input.pool?.modelTiers ?? [])) return 'escalate';
  return startingTier(input.task.modelHint, input.features, input.optimizeFor ?? 'cost').source;
}

/** No I/O or writes to the task: every decision depends only on these value snapshots. */
export function routeTaskRun(input: ModelRoutingInput): ModelRoutingDecision {
  const { task, baseline, environment, history } = input;
  const { runtime } = environment;
  const own = baseline.engine ?? runtime;
  const provider = task.provider ?? baseline.provider;
  const unchanged = (reasons: string[]): ModelRoutingDecision => ({
    engine: own,
    provider,
    model: task.model ?? baseline.model,
    effort: baseline.effort,
    policyVersion: MODEL_ROUTING_POLICY_VERSION,
    level: null,
    reasons: reasons.map((reason) => reason.startsWith('[') ? reason : `[not-routed] ${reason}`),
  });
  const credential = task.provider ?? baseline.provider;
  if (task.model != null) {
    // A named model is never swapped (§7.5): it runs as pinned, or on another provider × engine that lists that same
    // model when the owner allows it, or the task waits for its account.
    const lines = [`Task pin: ${task.model}`];
    const standing = input.pool ? ownStanding(input, input.pool, own, credential) : {};
    if (!standing.removed) {
      return standing.trial
        ? { ...unchanged(lines), trial: { subject: standing.trial.subject, scopeModel: '', provider: credential } }
        : unchanged(lines);
    }
    const held = holdOf(input, [standing.removed], credential);
    const moved = input.relaxBlockedPins ? samePinnedModel(input, input.pool!, task.model, credential, own, held) : null;
    return moved ?? { ...unchanged([...lines, held.reason]), hold: held };
  }

  const skipped: string[] = [];
  let last: ModelRoutingRun | undefined;
  for (const run of history) {
    if (!run.notCounted) {
      last = run;
      break;
    }
    skipped.push(notCountedLine(run));
  }
  const mode = input.optimizeFor ?? 'cost';
  const starting = startingTier(task.modelHint, input.features, mode);
  let { level } = starting;
  const { reasons } = starting;
  const lastLevel = last ? priorLevel(last, runtime, input.pool?.modelTiers ?? []) : null;
  // How the last run ended is its outcome (task-route-decision.ts readRunHistory reads it off the release, design
  // §12.3), never its terminal status word: an end that was asked for and not honoured left the status FAILED and
  // reads OK there (W7, removal step R4).
  const failure = last?.outcome && last.outcome !== 'OK' ? last.outcome : null;
  /** The run this one is escalated after, whose row it stays off (docs/model-tier-adaptive-design.md §6.4). */
  let justFailed: ModelRoutingRun | undefined;
  if (last && lastLevel && failure) {
    const next = Math.min(MODEL_ROUTING_LEVELS.indexOf(lastLevel) + 1, 3);
    level = MODEL_ROUTING_LEVELS[Math.max(next, level ? MODEL_ROUTING_LEVELS.indexOf(level) : 0)];
    // A run that could not start in the tier it asked is counted at the tier it ran at, and the line says both. An
    // exploration run and a tier trial are named as such (docs/model-tier-adaptive-design.md §6.6, §6.12).
    const drawnRow = last.trialArm === 'explore' || last.trialArm === 'trial'
      ? input.pool?.modelTiers.find((row) => row.id === last.trialRowId)?.name ?? last.model
      : null;
    const ran = drawnRow && last.trialArm === 'explore' ? `tier ${lastLevel}, own-tier exploration of ${drawnRow}`
      : drawnRow ? `a tier trial of ${drawnRow} at ${last.level}, which ran at ${lastLevel}`
      : last.ranLevel && last.level && last.ranLevel !== last.level
        ? `asked ${last.level}, ran at ${last.ranLevel}${last.model ? ` on ${last.model}` : ''}`
        : lastLevel;
    reasons.push(
      `[escalate] Tier ${level} — ${level === lastLevel ? 'already the highest tier after' : 'raised after'} ` +
      `run ${last.ordinal} (${ran}) ${FAILURE_WORDING[failure]}`,
    );
    if (!last.level && !last.ranLevel) {
      const label = runnerCatalogRow(last.runtime ?? runtime, last.model ?? '', environment.modelCatalog)?.label
        ?? last.model ?? runtime;
      reasons.push(
        `[escalate] Run ${last.ordinal} used ${label}` +
        `${last.effort ? ` · ${last.effort}` : ''}, which counts as tier ${lastLevel}`,
      );
    }
    if (task.modelHint && MODEL_ROUTING_LEVELS.indexOf(task.modelHint) > next) {
      reasons.push(`[coordinator] Coordinator suggested tier ${task.modelHint}${task.modelHintReason ? `: ${task.modelHintReason}` : ''}`);
    }
    if (input.adaptive !== false) justFailed = last;
  } else if (task.modelHint) {
    reasons.push(`[coordinator] Tier ${level}: suggested by the coordinator${task.modelHintReason ? ` — ${task.modelHintReason}` : ''}`);
  } else if (!level) {
    reasons.push("[not-routed] No suggestion — keeps the agent's model, as today");
  }
  // Where the lines about the failed run end: the re-run rule's own line goes there.
  const escalationEnd = reasons.length;
  reasons.push(...skipped);
  if (!level) {
    reasons.push(`Engine ${own}: ${task.engine || task.provider ? 'pinned on the task' : "this agent's own engine"}`);
    // Kept on the Agent's own model, which only runs while its account can (§7.5, G7); with no tier there is nothing
    // to relax a pin at, so it waits. An account whose trial is due takes it.
    const standing = input.pool ? ownStanding(input, input.pool, own, credential) : {};
    if (standing.removed) return { ...unchanged(reasons), hold: holdOf(input, [standing.removed], credential) };
    return standing.trial
      ? { ...unchanged(reasons), trial: { subject: standing.trial.subject, scopeModel: '', provider: credential } }
      : unchanged(reasons);
  }
  if (!input.pool) return unchanged([...reasons, "No providers were read — keeps the agent's model"]);
  // The pick is the SubAgent router's (§4.2), at this tier: every provider × engine × model the owner has.
  const pool = taskRunPool(input, input.pool, level, mode);
  const route = routeSubagent(pool);
  const candidates = fallbackOrder(route);
  const eligible = candidates.filter((c) => autoEligible(c, environment));
  if (eligible.length < candidates.length || pool.modelCatalog !== input.pool.modelCatalog) {
    reasons.push('Models without Auto permission support were excluded');
  }
  const elsewhere = offFailedRow(input, justFailed, eligible);
  const { runnable } = elsewhere;
  if (elsewhere.line) reasons.splice(escalationEnd, 0, elsewhere.line);
  const verified = input.engines?.verifiedRunEngine ?? null;
  const fresh = verified ? runnable.find((c) => c.engine !== verified) : undefined;
  // The Agent's own engine and credential keep the run while they can take it at this tier (owner, 2026-11-20): the
  // router's ranking only decides where it goes when they cannot. A verification's fresh pair of eyes comes first.
  // A suspect account is not kept for being the Agent's own (§6.4): the failure the router just saw outranks it, and
  // the run goes to a healthy account when there is one.
  const ownMatch = runnable.find((c) => c.engine === own && c.provider === credential && c.level === level);
  const ownPick = ownMatch?.suspect && runnable.some((c) => !c.suspect) ? undefined : ownMatch;
  const normal = fresh ?? ownPick ?? runnable[0];
  // A drawn run goes to the row tried or to its cell ahead of the Agent's own engine, and no other run does
  // (docs/model-tier-adaptive-design.md §6.9). A verification is never drawn, so `fresh` and `drawn` never meet.
  // The two draws are two bands of one number, so a run is never both.
  const trial = normal ? trialRun(input, pool, level, own, credential, runnable, normal) : null;
  const tried = trial?.arm === 'trial' ? trial : null;
  const explore = normal ? exploreRun(input, pool, level, own, credential, runnable, normal) : null;
  const drawn = tried ?? explore;
  // Only then, and only for a first run in neither arm of a draw that would stay on the Agent's own engine: a
  // subscription well behind pace for its week or month takes it first (owner, 2026-12-04; docs/model-routing-design.md §6.1).
  const paceable = !trial && !explore && paceEligible(input);
  const diverted = paceable && ownPick && normal === ownPick
    ? paceDiversion(input, pool, level, own, runnable, ownPick)
    : null;
  const pick = drawn?.candidate ?? diverted?.candidate ?? normal;
  // The router's own words, less what only a SubAgent says: the caller that set the tier, and its refusal.
  const [ranked] = candidates;
  // The router's line on why its own first candidate is outside the tier is not said of a run that goes elsewhere
  // because that candidate is the row set aside.
  const stale = ranked && elsewhere.line && !runnable.includes(ranked) && pick?.level !== ranked.level
    ? subagentFitLine(level, { level: ranked.level ?? null, model: ranked.model, provider: ranked.provider, engine: ranked.engine })
    : null;
  const lines = route.reasons.filter((r) =>
    !r.startsWith(`Tier ${level}, set by the caller`) && !r.startsWith('No provider can run a SubAgent') && r !== stale);
  if (!pick) {
    // No longer the Agent's own model when its account cannot run (§7.5, G7): the task waits for the first that can.
    // A pin on what health set aside is relaxed, one step at a time, when the owner allows it (§7.5).
    const held = healthHold(input, route, own, credential);
    const relaxed = held && input.relaxBlockedPins && (task.provider || task.engine)
      ? relaxedPin(input, input.pool, level, mode, own, credential, held, [...reasons, ...lines], justFailed)
      : null;
    if (relaxed) return relaxed;
    if (held) return { ...unchanged([...reasons, ...lines, held.reason]), hold: held };
    // Nor a model more than one tier below the asked one (§3.6): the task waits for one in reach.
    const waits = tierHold(input, input.pool, route, level, own, credential);
    if (waits) return { ...unchanged([...reasons, ...lines, waits.reason]), hold: waits };
    return unchanged([...reasons, ...lines, "No provider can run it at this tier — keeps the agent's model"]);
  }
  if (!fresh && ownPick && pick === ownPick) {
    reasons.push(`Engine ${own}: this agent's own engine, which can take the run at tier ${level}`);
  }
  if (verified) {
    reasons.push(fresh
      ? `Engine ${pick.engine}: the task it verifies last ran on ${verified}`
      : `Engine ${pick.engine}: no other engine it may use is available; the task it verifies last ran on ${verified}`);
  }
  const runsOn = `Runs on ${pick.model}${pick.effort ? ` · ${pick.effort}` : ''} on ${pick.provider}`;
  if (drawn) {
    reasons.push(tried ? trialLine(tried, level) : exploreLine(explore!, level));
    reasons.push(...lines.filter((r) => !r.startsWith('Picked ')));
    // On a metered key the line says why; an exploration run also, that its cell is still owed runs.
    const short = explore ? `, and it is short of its ${CELL_MIN_SAMPLES} first runs at tier ${level}` : '';
    reasons.push(drawn.metered
      ? `${runsOn}, a metered key: no subscription on this runner offers it${short}`
      : `${runsOn}${pick.note ? `, ${pick.note}` : ''}`);
  } else if (diverted) {
    reasons.push(diverted.line);
    reasons.push(...lines.filter((r) => !r.startsWith('Picked ')));
    reasons.push(`${runsOn}${pick.note ? `, ${pick.note}` : ''}`);
  } else if (pick !== candidates[0]) {
    // The router's "Picked …" names the candidate it ranked first, not this one.
    reasons.push(...lines.filter((r) => !r.startsWith('Picked ')));
    reasons.push(`${runsOn}${pick.note ? `, ${pick.note}` : ''}`);
  } else {
    reasons.push(...lines);
  }
  // The candidates this pick was chosen among: what a cell shown worse would have been ahead of it in. A drawn pick
  // was chosen by its queue, not among them.
  const among = (c: SubagentFallback) => (fresh ? c.engine !== verified
    : pick === ownPick ? c.engine === own && c.provider === credential && c.level === level : true);
  if (!drawn && !diverted) reasons.push(...passedOverLines(input, pool, route, level, pick, justFailed, among));
  return {
    policyVersion: MODEL_ROUTING_POLICY_VERSION,
    level,
    engine: pick.engine,
    provider: pick.provider,
    model: pick.model,
    effort: pick.effort,
    pickLevel: pick.level ?? null,
    reasons,
    ...(pick.trial ? { trial: { subject: pick.trial.subject, scopeModel: '', provider: pick.provider } } : {}),
    ...(explore ? { explore: { rowId: explore.row.id, part: explore.part, draw: explore.draw } } : {}),
    ...(trial ? { tierTrial: { rowId: trial.row.id, arm: trial.arm, draw: trial.draw } } : {}),
    ...(diverted ? { quotaPace: diverted.marker } : {}),
    ...(paceable ? { quotaPaceEligible: true as const } : {}),
  };
}

// ───────────── The draw, tier trials and own-tier exploration (docs/model-tier-adaptive-design.md §6) ─────────────

/** The draw's seed (§6.2): its version changes when a band does. */
const TIER_DRAW_SEED = 'tier-draw-v1:';
/** A tier trial's share of the eligible first runs at a tier (§6.5): the draw's first band. */
export const TIER_TRIAL_SHARE = 0.10;
/** Where exploration's band ends: EXPLORATION_SHARE after the trial's, as the decimal the design writes (0.30). */
const EXPLORATION_BAND_END = Math.round((TIER_TRIAL_SHARE + EXPLORATION_SHARE) * 1e6) / 1e6;

/** One task's draw (§6.2): the first four bytes of sha256(seed + task id) as an unsigned integer, over 2³². The same
 *  task gets the same number however often it is dispatched, and anyone can recompute it from the decision record. */
export function tierDraw(taskId: string): number {
  return createHash('sha256').update(`${TIER_DRAW_SEED}${taskId}`).digest().readUInt32BE(0) / 2 ** 32;
}

/** The band a draw falls in: a tier trial below TIER_TRIAL_SHARE, an exploration run in the EXPLORATION_SHARE after
 *  it, the normal pick from there on. A band whose condition does not hold gives the run to the normal pick, never to
 *  the other band. */
export function drawBand(u: number): 'trial' | 'explore' | 'normal' {
  if (u < TIER_TRIAL_SHARE) return 'trial';
  return u < EXPLORATION_BAND_END ? 'explore' : 'normal';
}

/** A cell, a row at one tier, as the daily cap counts its exploration runs (§6.8). */
export function exploreCellKey(rowId: string, level: ModelRoutingLevel): string {
  return `${rowId}:${level}`;
}

/** A row's tier trial runs, as the caps of §6.5 count them. */
export interface TierTrialRuns {
  /** Started in the last 24 hours. */
  day: number;
  /** Started since its open episode began. */
  episode: number;
}

/**
 * The effort a promotion would write for `row` at `tier`, the tier above its top (§4.6): what an owner's tier asks for
 * at that size, never lower than the row's effort at its current top. A tier trial runs at exactly this, so a
 * promotion creates the configuration that was tested. Clamped per model at routing, as every effort is.
 */
export function promotionEffort(row: ModelTierRow, tier: ModelRoutingLevel): string {
  const asked = OWNER_TIER_EFFORT[tier];
  const top = highestTier(row.tiers);
  const held = top ? row.tiers[top]! : asked;
  return EFFORT_ORDER.indexOf(held) > EFFORT_ORDER.indexOf(asked) ? held : asked;
}

/**
 * The run's u when it is eligible for a draw (§6.1 tests 1 to 5, §6.8), else null: the task is accepted by a command or
 * by evidence judgment, is no verification and no foreman work, has no counted run behind it, and its normal pick is in
 * the asked tier (a named model never comes here). Nothing is drawn with Adaptive tiers off.
 */
function eligibleDraw(input: ModelRoutingInput, level: ModelRoutingLevel, normal: SubagentFallback): number | null {
  const { draw, features, history } = input;
  if (!draw || input.adaptive === false) return null;
  const accepted = acceptanceKind(features?.completionCriterion ?? '', features?.hasAcceptanceCommand === true);
  if (accepted !== 'command' && accepted !== 'evidence') return null;
  if (features?.verifiesTask || features?.isForeman) return null;
  if (history.some((run) => !run.notCounted)) return null;
  if (normal.level !== level) return null;
  return tierDraw(draw.taskId);
}

/** A run of a tier trial episode: the row tried, and for a trial run the candidate that takes it. */
type TrialRun = { row: ModelTierRow; draw: number } & (
  | { arm: 'control' }
  | { arm: 'trial'; candidate: SubagentFallback; metered: boolean; ordinal: number }
);

/**
 * What a tier trial episode makes of this task run (§6.1 to §6.5): null when the run is in neither arm.
 *
 * A row is being tried at the asked tier when the daily job opened its episode there, the row is neither locked nor
 * benched, its top tier is the one below, and its episode has not had its TRIAL_MAX_SAMPLES trial runs. The run is of
 * the eligible population when it passes tests 1 to 5 (eligibleDraw) and a candidate of that row, one tier below, can
 * take it (accountOf); the normal pick being that row's own is not, since it would be compared with itself. Of that
 * population, a run in the trial's band tries the row, unless the row has had TRIAL_RUNS_PER_ROW_PER_DAY trial runs in
 * the last 24 hours: then it runs on the normal pick and belongs to neither arm. So does a run in exploration's band.
 * The rest, which no draw can take, are the control arm.
 */
function trialRun(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  level: ModelRoutingLevel,
  own: string,
  credential: string,
  runnable: readonly SubagentFallback[],
  normal: SubagentFallback,
): TrialRun | null {
  const trialRuns = input.draw?.trialRuns;
  const below = MODEL_ROUTING_LEVELS[levelIndex(level) - 1];
  if (!trialRuns || !below) return null;
  const u = eligibleDraw(input, level, normal);
  if (u === null) return null;
  // One row per tier at a time (§6.3): the job opens one episode; were there two, the table's order decides.
  const row = [...pool.modelTiers]
    .sort((a, b) => a.position - b.position)
    .find((r) => r.trial?.tier === level && !r.autoLocked && !r.benchedAt && highestTier(r.tiers) === below);
  if (!row || modelTierRowOf(normal.model, pool.modelTiers, normal.engine) === row) return null;
  const runs = trialRuns.get(row.id) ?? { day: 0, episode: 0 };
  if (runs.episode >= TRIAL_MAX_SAMPLES) return null;
  const found = accountOf(pool, below, own, credential, runnable, row);
  if (!found) return null;
  const band = drawBand(u);
  if (band === 'normal') return { arm: 'control', row, draw: u };
  if (band === 'explore' || runs.day >= TRIAL_RUNS_PER_ROW_PER_DAY) return null;
  const candidate = { ...found.candidate, effort: trialEffort(pool, found.candidate, row, level) };
  return { arm: 'trial', row, draw: u, candidate, metered: found.metered, ordinal: runs.episode + 1 };
}

/** The effort a trial candidate runs at (§4.6, §7.3): on an engine's catalogue the promotion's, clamped to the model's
 *  levels as modelTierRows clamps; on a key's own list the candidate's, since a promotion there serves the tier above
 *  at the very same configuration. */
function trialEffort(
  pool: SubagentRoutingInput,
  candidate: SubagentFallback,
  row: ModelTierRow,
  level: ModelRoutingLevel,
): string | null {
  const spec = pool.providers.find((p) => p.slug === candidate.provider)?.engines.find((e) => e.engine === candidate.engine);
  if (!spec || spec.models) return candidate.effort;
  const levels = pool.modelCatalog?.[candidate.engine as AgentProvider]?.find((m) => m.value === candidate.model)?.reasoningLevels;
  const wanted = promotionEffort(row, level);
  return candidate.engine === AgentProvider.CLAUDE && !levels?.length ? wanted : clampEffort(wanted, levels);
}

/**
 * The reason line of a tier trial run (§6.6): which row takes the task, which run of its episode this is, and what a
 * failure costs.
 */
function trialLine(run: Extract<TrialRun, { arm: 'trial' }>, level: ModelRoutingLevel): string {
  return `[trial] Tier trial: ${run.row.name}, a tier ${highestTier(run.row.tiers)} model, takes this tier ${level} task ` +
    `(1 eligible task in ${Math.round(1 / TIER_TRIAL_SHARE)}; run ${run.ordinal} of at most ${TRIAL_MAX_SAMPLES}). ` +
    `If it fails, the task runs again at tier ${level}.`;
}

/** An exploration run: the candidate that takes it, and the cell it is for. */
interface ExploreRun {
  candidate: SubagentFallback;
  row: ModelTierRow;
  cell: ModelTierCellStanding;
  part: 'below' | 'share';
  /** The candidate spends a metered key: no subscription in the pool offers the row at the tier. */
  metered: boolean;
  /** A cell ahead of it in the queue did not take the run. */
  passedOver: boolean;
  draw: number;
}

/** The part of its tier's queue a cell stands in: as the job wrote it, else by its state, where a cell below the
 *  minimum whose open runs cover it waits with the share (§6.8). */
function queuePart(cell: ModelTierCellStanding): 'below' | 'share' {
  return cell.part ?? (cell.state === 'below' && cell.effectiveSamples + cell.open < CELL_MIN_SAMPLES ? 'below' : 'share');
}

/**
 * The exploration run this task run is, if it is one (§6.8): for an eligible first run whose draw fell in
 * exploration's band, the first cell of the asked tier's queue that can take it. Null for every other run, which
 * takes `normal`, the pick it would have had.
 *
 * Eligible: eligibleDraw (§6.1 tests 1 to 5), and the task has had no exploration run before (§6.8). A tier is
 * explored when the job wrote a queue for it. A cell can take the run when its row is not the normal pick's, a
 * candidate of it can run (exploreCandidate), and it has had fewer than
 * EXPLORATION_RUNS_PER_CELL_PER_DAY exploration runs in the last 24 hours.
 */
function exploreRun(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  level: ModelRoutingLevel,
  own: string,
  credential: string,
  runnable: readonly SubagentFallback[],
  normal: SubagentFallback,
): ExploreRun | null {
  const { draw, history } = input;
  if (!draw?.exploration || history.some((run) => run.trialArm === 'explore')) return null;
  const u = eligibleDraw(input, level, normal);
  if (u === null || drawBand(u) !== 'explore') return null;
  const table = pool.modelTiers;
  const normalRow = modelTierRowOf(normal.model, table, normal.engine);
  // Cells shown worse are not in the queue, nor are the cells of locked and benched rows.
  const queue = table
    .flatMap((row) => {
      const cell = row.standing?.[level];
      return cell && cell.queue !== null && cell.state !== 'worse' && row.tiers[level] && !row.autoLocked && !row.benchedAt
        ? [{ row, cell, part: queuePart(cell) }]
        : [];
    })
    .sort((a, b) => a.cell.queue! - b.cell.queue! || a.row.position - b.row.position);
  let passedOver = false;
  for (const { row, cell, part } of queue) {
    const found = row !== normalRow && (draw.exploreRuns.get(exploreCellKey(row.id, level)) ?? 0) < EXPLORATION_RUNS_PER_CELL_PER_DAY
      ? exploreCandidate(pool, level, own, credential, runnable, row, part)
      : null;
    if (found) return { ...found, row, cell, part, passedOver, draw: u };
    // The cell keeps its place: the run goes to the next one.
    passedOver = true;
  }
  return null;
}

/**
 * The candidate of `row` an exploration run at `level` goes to (§6.9), or null when the cell cannot take one: the
 * account rule of accountOf at exactly that tier, where a row only metered keys offer is explored only while its cell
 * is below the minimum, and never on an account near its limit (one at the limit is not in the pool).
 */
function exploreCandidate(
  pool: SubagentRoutingInput,
  level: ModelRoutingLevel,
  own: string,
  credential: string,
  runnable: readonly SubagentFallback[],
  row: ModelTierRow,
  part: 'below' | 'share',
): { candidate: SubagentFallback; metered: boolean } | null {
  return accountOf(pool, level, own, credential, runnable, row, { keys: part === 'below', room: true });
}

/**
 * The account a drawn run of `row` goes to (§6.3, §6.9), among the row's candidates at exactly `tier` in the run's
 * pool, or null when none can take it. Where a subscription offers the row, no key is considered; `keys` false refuses
 * a key even where only keys offer it. The account has to have a clean record: not suspect, not due its own trial;
 * `room` also passes over one near its limit. Among those, the Agent's own engine and credential first, else the
 * router's order.
 */
function accountOf(
  pool: SubagentRoutingInput,
  tier: ModelRoutingLevel,
  own: string,
  credential: string,
  runnable: readonly SubagentFallback[],
  row: ModelTierRow,
  { keys = true, room = false }: { keys?: boolean; room?: boolean } = {},
): { candidate: SubagentFallback; metered: boolean } | null {
  const offers = runnable.flatMap((candidate) => {
    const provider = pool.providers.find((p) => p.slug === candidate.provider);
    return provider && candidate.level === tier && modelTierRowOf(candidate.model, pool.modelTiers, candidate.engine) === row
      ? [{ candidate, provider }]
      : [];
  });
  const subscriptions = offers.filter((offer) => offer.provider.billing === 'subscription');
  const allowed = subscriptions.length > 0 ? subscriptions : keys ? offers : [];
  const usable = allowed.filter(({ candidate, provider }) => {
    const verdict = engineVerdict(pool, provider, candidate.engine);
    return !candidate.suspect && !candidate.trial && !('reason' in verdict) && !(room && verdict.nearLimit);
  });
  const found = usable.find(({ candidate }) => candidate.engine === own && candidate.provider === credential) ?? usable[0];
  return found ? { candidate: found.candidate, metered: found.provider.billing === 'key' } : null;
}

/** The reason line of an exploration run (§6.12): which cell takes the task and why, and what a failure costs. */
function exploreLine(run: ExploreRun, level: ModelRoutingLevel): string {
  const { row, cell } = run;
  const counted = Math.floor(cell.effectiveSamples + 1e-9);
  const share = `1 eligible task in ${Math.round(1 / EXPLORATION_SHARE)}`;
  const fails = level === 'XL'
    ? 'If it fails, the task runs again at tier XL, as after any failed run.'
    : 'If it fails, the task is raised a tier, as after any failed run.';
  if (run.part === 'below') {
    // Old first runs weigh less: a cell can hold 20 of them and still be owed runs.
    const has = counted < CELL_MIN_SAMPLES
      ? `with ${counted} of the ${CELL_MIN_SAMPLES} first runs it needs at tier ${level}`
      : `whose first runs at tier ${level} have aged below the ${CELL_MIN_SAMPLES} it needs`;
    return `[explore] Own-tier exploration: ${row.name}, a tier ${level} model ${has}, takes this task (${share}). ${fails}`;
  }
  const fewest = run.passedOver ? 'has the fewest first runs of the models that can take this task' : 'has the fewest first runs there';
  // A cell below the minimum that its open runs cover waits with the share: it has no record to hold yet.
  const holds = cell.state === 'share'
    ? `${row.name} holds its own at tier ${level} (${cell.passes} of ${cell.samples} first runs passed)`
    : `${row.name} has ${counted} first runs at tier ${level} and ${cell.open} more still open`;
  return `[explore] Own-tier share: ${holds} and ${fewest}; it takes this task (${share}). ${fails}`;
}

// ───────────── Quota behind pace (docs/model-routing-design.md §6.1, owner 2026-12-04) ─────────────

/** What a run sent to a subscription behind pace records on its decision (task_route_decision.features.quotaPace):
 *  the account and the quota it was behind on, by how much, and the Agent's own credential's score beside it. */
export interface QuotaPaceDiversion {
  /** The account, as account health keys it (QuotaPaceReading.subject): what the hourly cap counts by. */
  subject: string;
  provider: string;
  engine: string;
  model: string;
  /** The quota (PlanUsageLongBucket.id) and the reading it was judged on. */
  bucket: string;
  utilization: number;
  /** Share of the window still to run, 0..1. */
  left: number;
  windowMins: number;
  resetsAt: string;
  observedAt: string;
  /** Points behind pace against the ENGINE_QUOTA_LIMIT ceiling (paceDeficit), and the own credential's (0 unread). */
  deficit: number;
  ownDeficit: number;
}

/** Points behind pace of one reading at `now`: (ceiling − used) − (share of the window left × ceiling), the ceiling
 *  being ENGINE_QUOTA_LIMIT, the share at which routing stops sending runs to an account. Positive: the account has
 *  used less than an even spend to the ceiling would have by now. Null when the reading names no reset ahead. */
export function paceDeficit(reading: QuotaPaceReading, now: number): number | null {
  if (reading.resetsAt === null || reading.resetsAt <= now) return null;
  const length = reading.windowMins * 60_000;
  const left = Math.min(reading.resetsAt - now, length) / length;
  return (ENGINE_QUOTA_LIMIT - reading.utilization) - left * ENGINE_QUOTA_LIMIT;
}

/**
 * A candidate's pace, when it can have one: a subscription on a sign-in (not a pool, not a key, not a subscription
 * token), whose reading names the account dispatch spends, read within PACE_READING_MAX_AGE_MS, of a weekly or monthly
 * window with a reset ahead, and the account still in the pool (engineVerdict). Null otherwise: no readable score.
 */
function paceScore(
  pool: SubagentRoutingInput,
  c: SubagentFallback,
  now: number,
): { deficit: number; reading: QuotaPaceReading; nearLimit: boolean; utilization: number } | null {
  const provider = pool.providers.find((p) => p.slug === c.provider);
  const reading = c.pace;
  if (!provider || !reading?.subject || provider.billing !== 'subscription' || provider.credential.kind !== 'login'
    || provider.pool) return null;
  if (reading.observedAt === null || now - reading.observedAt > PACE_READING_MAX_AGE_MS) return null;
  if (reading.windowMins < PLAN_USAGE_LONG_WINDOW_MINS) return null;
  const deficit = paceDeficit(reading, now);
  if (deficit === null) return null;
  const verdict = engineVerdict(pool, provider, c.engine);
  if ('reason' in verdict) return null;
  const at = rowAccount(verdict, c.engine, c.model, true, new Date(now));
  if ('reason' in at) return null;
  return { deficit, reading, nearLimit: at.figures.nearLimit, utilization: at.figures.quota?.utilization ?? 0 };
}

/** The reason line of a run sent to a subscription behind pace (docs/model-routing-design.md §6.1). */
function paceLine(d: QuotaPaceDiversion, name: string, own: string): string {
  const unit = d.windowMins >= 28 * 24 * 60 ? 'month' : 'week';
  return `Quota: ${d.provider}${name ? ` ${name}` : ''} is ${Math.round(d.deficit)} points behind pace for its ${unit} ` +
    `(${Math.round(d.utilization)}% used, ${Math.round(d.left * 100)}% of the ${unit} left), ` +
    `so ${d.model} runs before ${own}, this agent's own engine`;
}

/**
 * A run the hourly cap counts (docs/model-routing-design.md §6.1), whether it is sent to a subscription behind pace
 * or not: a dispatch's (`draw.paceRuns`), the task's first run (no run of it before: not a retry, a reopen or a
 * follow-up), with no engine, provider or model pin, and no verification. The caller also leaves out a drawn run
 * (a tier trial, its control arm, an exploration run).
 */
function paceEligible({ draw, task, features, engines, history }: ModelRoutingInput): boolean {
  return !!draw?.paceRuns && history.length === 0 && !task.engine && !task.provider && !task.model
    && !features?.verifiesTask && !engines?.verifiedRunEngine;
}

/**
 * Where a task's first run goes instead of the Agent's own engine (`ownPick`, owner 2026-11-20) when quota would
 * otherwise reset unused (owner, 2026-12-04): the candidate of the asked tier exactly whose subscription is furthest
 * behind pace, then the soonest reset, then the router's order. Null keeps the run on its own engine.
 *
 * Only for a run paceEligible lets through. The candidate: of the asked tier, its row neither benched nor shown worse
 * there, not suspect and not due a trial, behind pace (paceScore, not near its limit, below ENGINE_QUOTA_LIMIT, at
 * least PACE_MARGIN_POINTS) and further behind than the Agent's own credential, which counts 0 when it has no readable
 * score; and its account holds at most one in two of the owner's eligible first runs in the last hour, counting this
 * one (2 × the runs it was sent ≤ the eligible runs before this one). With one account behind pace, every other
 * eligible first run goes to it; with two, they take turns.
 */
function paceDiversion(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  level: ModelRoutingLevel,
  own: string,
  runnable: readonly SubagentFallback[],
  ownPick: SubagentFallback,
): { candidate: SubagentFallback; marker: QuotaPaceDiversion; line: string } | null {
  const now = pool.now;
  if (!input.draw?.paceRuns || now === undefined) return null;
  const ownDeficit = paceScore(pool, ownPick, now)?.deficit ?? 0;
  const { eligible, bySubject } = input.draw.paceRuns;
  const [best] = runnable
    .flatMap((candidate, index) => {
      if (candidate === ownPick || candidate.level !== level || candidate.suspect || candidate.trial) return [];
      const row = modelTierRowOf(candidate.model, pool.modelTiers, candidate.engine);
      if (row?.benchedAt || shownWorse(row, level)) return [];
      const score = paceScore(pool, candidate, now);
      if (!score || score.nearLimit || score.utilization >= ENGINE_QUOTA_LIMIT || score.reading.utilization >= ENGINE_QUOTA_LIMIT
        || score.deficit < PACE_MARGIN_POINTS || score.deficit <= ownDeficit) return [];
      // At most one in two of the eligible first runs: an account that has had half of the hour's already lets this
      // one stay. The first goes, the second stays, the third goes.
      if (2 * (bySubject.get(score.reading.subject!) ?? 0) > eligible) return [];
      return [{ candidate, score, index }];
    })
    .sort((a, b) => b.score.deficit - a.score.deficit || a.score.reading.resetsAt! - b.score.reading.resetsAt! || a.index - b.index);
  if (!best) return null;
  const { candidate, score: { deficit, reading } } = best;
  const length = reading.windowMins * 60_000;
  const marker: QuotaPaceDiversion = {
    subject: reading.subject!,
    provider: candidate.provider,
    engine: candidate.engine,
    model: candidate.model,
    bucket: reading.bucket,
    utilization: reading.utilization,
    left: Math.min(reading.resetsAt! - now, length) / length,
    windowMins: reading.windowMins,
    resetsAt: new Date(reading.resetsAt!).toISOString(),
    observedAt: new Date(reading.observedAt!).toISOString(),
    deficit,
    ownDeficit,
  };
  return { candidate, marker, line: paceLine(marker, reading.name, own) };
}

/**
 * The re-run rule (docs/model-tier-adaptive-design.md §6.4): a run escalated after `failed` does not go to the row
 * whose run that was, while any other candidate in reach can run. A model no row holds is kept off by its own id. The
 * line, when anything was set aside.
 */
function offFailedRow(
  input: ModelRoutingInput,
  failed: ModelRoutingRun | undefined,
  candidates: SubagentFallback[],
): { runnable: SubagentFallback[]; line?: string } {
  if (!failed?.model) return { runnable: candidates };
  const table = input.pool?.modelTiers ?? [];
  const ran = failed.runtime ?? input.environment.runtime;
  const row = modelTierRowOf(failed.model, table, ran);
  const key = tierKey(failed.model, ran);
  const others = candidates.filter((c) => (row
    ? modelTierRowOf(c.model, table, c.engine) !== row
    : tierKey(c.model, c.engine) !== key));
  if (others.length === 0 || others.length === candidates.length) return { runnable: candidates };
  const name = row?.name ?? runnerCatalogRow(ran, failed.model, input.environment.modelCatalog)?.label ?? failed.model;
  return { runnable: others, line: `Not ${name} again: run ${failed.ordinal} failed on it` };
}

/**
 * The rows that rank last for being shown worse and would otherwise have come before `pick` among the candidates it
 * was chosen from (docs/model-tier-adaptive-design.md §6.10): one line each, said beside why the pick came first.
 */
function passedOverLines(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  route: SubagentRoutingDecision,
  level: ModelRoutingLevel,
  pick: SubagentFallback,
  failed: ModelRoutingRun | undefined,
  among: (c: SubagentFallback) => boolean,
): string[] {
  if (!route.shownWorse?.length) return [];
  const same = (a: SubagentFallback) => (b: SubagentFallback) =>
    a.provider === b.provider && a.engine === b.engine && a.model === b.model && a.level === b.level;
  const unread = fallbackOrder(routeSubagent({ ...pool, readStanding: false }))
    .filter((c) => autoEligible(c, input.environment));
  const order = offFailedRow(input, failed, unread).runnable;
  const lines = order.slice(0, Math.max(order.findIndex(same(pick)), 0)).filter(among).flatMap((c) => {
    const found = route.shownWorse!.find(same(c));
    return found ? [shownWorseLine(found.worse, level)] : [];
  });
  return [...new Set(lines)];
}

/** The line a run skipped for escalation leaves (§7.4). */
function notCountedLine(run: ModelRoutingRun): string {
  const n = `Run ${run.ordinal}`;
  if (run.trialOf) return `${n} was a trial of ${run.trialOf}, which refused it — not counted`;
  switch (run.notCounted) {
    case 'check': return `${n} could not run its acceptance check — not counted`;
    case 'usage-limit': return `${n} hit a usage limit — not counted`;
    case 'capacity': return `${n} found the model at capacity — not counted`;
    case 'account': return `${n} was refused by its account before it started — not counted`;
    case 'transport': return `${n} lost its connection — not counted`;
    case 'harness': return `${n} failed on a fault of Orbit's own — not counted`;
    case 'setup': return `${n} could not run on its machine or workspace — not counted`;
    case 'policy-gate': return `${n} was refused by a project rule before it started — not counted`;
    default: return `${n} failed to start at no cost — not counted`;
  }
}

/**
 * The hold of §7.5 when nothing in the pool can run: each candidate health removed, and the earliest of their ends.
 * Only when the Agent's own engine and credential are among them (or the task is pinned to what was removed): a pool
 * that is empty for any other reason keeps the Agent's model, as it did.
 */
function healthHold(
  input: ModelRoutingInput,
  route: SubagentRoutingDecision,
  own: string,
  credential: string,
): ModelRoutingHold | null {
  const removed = route.candidates.filter((c) => c.health);
  if (removed.length === 0) return null;
  const ownRemoved = removed.some((c) => c.provider === credential && (c.engine === null || c.engine === own));
  if (!ownRemoved && !input.task.provider && !input.task.engine) return null;
  return holdOf(input, removed, credential);
}

/**
 * What account health says of the run's own provider × engine, the one a run keeps when it is not routed (§7.5, G7):
 * the removal when health sets the account aside (or, for a model pin, that model on it), else the trial its account
 * is due. Nothing for an account health has no word on, or one ruled out for another reason (that keeps today's
 * behaviour: health relaxes and holds for health only).
 */
function ownStanding(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  own: string,
  credential: string,
): { removed?: SubagentRemovedCandidate; trial?: RoutingHealthEntry } {
  const provider = pool.providers.find((p) => p.slug === credential);
  if (!provider || !provider.engines.some((spec) => spec.engine === own)) return {};
  if (providerRefusal(pool, provider)) return {};
  const verdict = engineVerdict(pool, provider, own);
  if ('reason' in verdict) {
    return verdict.health
      ? { removed: { provider: credential, engine: own, model: null, effort: null, reason: verdict.reason, health: verdict.health } }
      : {};
  }
  const model = input.task.model ?? input.baseline.model ?? null;
  const modelOut = model ? verdict.modelHealth.get(model) : undefined;
  if (model && modelOut) {
    return { removed: { provider: credential, engine: own, model, effort: null, reason: healthLine(modelOut, own), health: modelOut } };
  }
  return verdict.trial ? { trial: verdict.trial } : {};
}

/**
 * What account health means for a run that is not routed at all, the owner's smart model selection being off: the
 * run keeps its baseline (or its pins), and still does not start on an account health set aside, nor rush one whose
 * trial is due. No tier and no relaxation: both are routing (docs/routing-account-health-design.md §7.5).
 */
export function baselineHealth(input: ModelRoutingInput): {
  hold?: ModelRoutingHold;
  trial?: { subject: string; scopeModel: string; provider: string };
} {
  if (!input.pool) return {};
  const own = input.baseline.engine ?? input.environment.runtime;
  const credential = input.task.provider ?? input.baseline.provider;
  const standing = ownStanding(input, input.pool, own, credential);
  if (standing.removed) return { hold: holdOf(input, [standing.removed], credential) };
  return standing.trial ? { trial: { subject: standing.trial.subject, scopeModel: '', provider: credential } } : {};
}

/** The earliest-ending account of a hold: the one its line quotes. */
function firstHeld(hold: ModelRoutingHold): ModelRoutingHold['accounts'][number] {
  return hold.accounts.reduce((a, b) => (b.until < a.until ? b : a));
}

function holdOf(input: ModelRoutingInput, removed: readonly SubagentRemovedCandidate[], credential: string): ModelRoutingHold {
  // One line per account: a model's removal and its account's say the same account twice.
  const seen = new Set<string>();
  const accounts = removed
    .filter((c) => {
      const key = `${c.provider}\u0000${c.engine ?? ''}\u0000${c.health!.model ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((c) => ({ provider: c.provider, engine: c.engine, line: c.reason, until: new Date(c.health!.until).toISOString() }));
  const first = accounts.reduce((a, b) => (b.until < a.until ? b : a));
  const at = minuteOf(Date.parse(first.until));
  const { task } = input;
  const pin = task.model ? `${task.model} on ${credential}` : task.provider ?? task.engine;
  const reason = pin
    ? `Pinned to ${pin}, which can't run now (${first.line}). Next try at ${at}.`
    : `Waiting for an account: ${first.line}. Next try at ${at}.`;
  // With relaxation off a pin holds, and the hold links the setting that lets it run elsewhere (§7.5).
  const setting = pin && !input.relaxBlockedPins ? { setting: settingLink('relaxBlockedPins') ?? undefined } : {};
  return { kind: 'ACCOUNT_NEEDS_ACTION', reason, until: first.until, accounts, ...setting };
}

/** The tiers a run asked at `level` may start in when nothing above it can: the asked one and the one below it. */
function tiersInReach(level: ModelRoutingLevel): string {
  const below = MODEL_ROUTING_LEVELS[levelIndex(level) - 1];
  return below ? `tier ${level} or ${below}` : `tier ${level}`;
}

/**
 * The Agent's own model as a run that keeps it would start it, the baseline's or else the runner's default for the
 * engine, and the highest tier its rows reach on the run's own provider × engine. Null when no model is known or it
 * has no tier there: nothing says how far down it is.
 */
function ownModelTier(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  own: string,
  credential: string,
): { model: string; level: ModelRoutingLevel } | null {
  const model = input.baseline.model ?? input.environment.runtimeDefaultModels?.[own as AgentProvider] ?? null;
  const spec = pool.providers.find((p) => p.slug === credential)?.engines.find((e) => e.engine === own);
  if (!model || !spec) return null;
  const levels = subagentEngineRows(spec, pool).flatMap((row) => (row.model === model && row.level ? [row.level] : []));
  if (levels.length === 0) return null;
  return { model, level: levels.reduce((a, b) => (levelIndex(b) > levelIndex(a) ? b : a)) };
}

/**
 * The hold of the one-tier floor (docs/model-routing-design.md §3.6) when nothing in the pool can run: a run is not
 * started more than one tier below the tier it asked. That is a candidate the router removed for being that far down
 * (`below`), or the Agent's own model, which a run with no candidate would otherwise keep. Null when neither is: the
 * run keeps the Agent's model, as it did.
 *
 * Its end is the earliest end among the accounts health set aside, when any was: one of them may bring a model in
 * reach back. With none there is no end to name, since a quota's or a pause's removal carries no time, and none is
 * needed: an automatic start that stands down is released, so every later dispatch routes the task again and starts it
 * as soon as a model in reach can run. No account is listed: the task waits for a tier, not for one account.
 */
function tierHold(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  route: SubagentRoutingDecision,
  level: ModelRoutingLevel,
  own: string,
  credential: string,
): ModelRoutingHold | null {
  const nearest = nearestBelow(route.candidates);
  const kept = nearest ? null : ownModelTier(input, pool, own, credential);
  const keptBelow = kept && levelIndex(kept.level) < levelIndex(level) - 1 ? kept : null;
  if (!nearest && !keptBelow) return null;
  const what = nearest
    ? `the nearest that can run now is tier ${nearest.below} (${nearest.model} on ${nearest.provider}), more than one tier below`
    : `no provider can run it now, and this agent's own model ${keptBelow!.model} is tier ${keptBelow!.level}, more than one tier below`;
  const ends = route.candidates.flatMap((c) => (c.health ? [c.health.until] : []));
  const until = ends.length > 0 ? Math.min(...ends) : null;
  return {
    kind: 'MODEL_TIER_UNAVAILABLE',
    reason: `Waiting for a model in ${tiersInReach(level)}: ${what}.${until === null ? '' : ` Next try at ${minuteOf(until)}.`}`,
    until: until === null ? null : new Date(until).toISOString(),
    accounts: [],
  };
}

/**
 * §7.5 with the switch on, for a provider or engine pin whose account health set aside: the pool is widened one step
 * at a time and the first step with a runnable candidate wins. Step 1 keeps the engine and drops the provider (only
 * when a provider is pinned); step 2 drops both. The tier is kept: the ordinary fit order applies inside the widened
 * pool. The owner's blocked providers and a shared provider out of scope stay out, as routeSubagent's own filters keep
 * them. Null when no step can run it: the task holds.
 */
function relaxedPin(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  level: ModelRoutingLevel,
  mode: ModelRoutingOptimizeFor,
  own: string,
  credential: string,
  held: ModelRoutingHold,
  reasons: readonly string[],
  failed: ModelRoutingRun | undefined,
): ModelRoutingDecision | null {
  const line = firstHeld(held).line;
  const engine = input.task.engine ?? own;
  const steps: Array<{ engine: string | null; why: (pick: SubagentFallback) => string }> = [];
  if (input.task.provider) {
    steps.push({
      engine,
      why: (pick) => `Pinned to ${credential}, which can't run now (${line}); runs on ${pick.provider} instead, on the same engine, at tier ${level}`,
    });
  }
  steps.push({
    engine: null,
    why: (pick) => `Pinned to ${credential} on ${engine}, where no account can run now (${line}); runs on ${pick.model} on ${pick.provider} instead, at tier ${level}`,
  });
  for (const step of steps) {
    const widened = { ...input, task: { ...input.task, provider: null, engine: step.engine } };
    const stepPool = taskRunPool(widened, pool, level, mode);
    const route = routeSubagent(stepPool);
    const elsewhere = offFailedRow(input, failed, fallbackOrder(route).filter((c) => autoEligible(c, input.environment)));
    const [pick] = elsewhere.runnable;
    if (!pick) continue;
    return {
      policyVersion: MODEL_ROUTING_POLICY_VERSION,
      level,
      engine: pick.engine,
      provider: pick.provider,
      model: pick.model,
      effort: pick.effort,
      pickLevel: pick.level ?? null,
      relaxed: true,
      reasons: [
        ...reasons,
        ...(elsewhere.line ? [elsewhere.line] : []),
        step.why(pick),
        ...passedOverLines(input, stepPool, route, level, pick, failed, () => true),
      ],
      ...(pick.trial ? { trial: { subject: pick.trial.subject, scopeModel: '', provider: pick.provider } } : {}),
    };
  }
  return null;
}

/**
 * §7.5 with the switch on, for a model pin whose account health set aside: the same model id on another provider ×
 * engine that lists it and passes the §4.2 filters, in the owner's provider order, at its engine's default effort.
 * Never another model: null when nobody else lists it, and the task holds.
 */
function samePinnedModel(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  model: string,
  credential: string,
  own: string,
  held: ModelRoutingHold,
): ModelRoutingDecision | null {
  const unpinned = { ...input, task: { ...input.task, provider: null, engine: null } };
  const named = routeSubagent({
    ...taskRunPool(unpinned, pool, 'M', input.optimizeFor ?? 'cost'),
    caller: { model },
    strictNamedModel: true,
  });
  const pick = fallbackOrder(named).find((c) =>
    c.model === model && !(c.provider === credential && c.engine === own) && autoEligible(c, input.environment));
  if (!pick) return null;
  return {
    policyVersion: MODEL_ROUTING_POLICY_VERSION,
    level: null,
    engine: pick.engine,
    provider: pick.provider,
    model,
    effort: pick.effort,
    relaxed: true,
    reasons: [
      `[not-routed] Task pin: ${model}`,
      `Pinned to ${model} on ${credential}, which can't run now (${firstHeld(held).line}); runs the same model on ${pick.provider}`,
    ],
    ...(pick.trial ? { trial: { subject: pick.trial.subject, scopeModel: '', provider: pick.provider } } : {}),
  };
}

/** The SubAgent router's input for one task run at `level`: the owner's providers as read for the Agent's runner,
 *  less what the task's engine or provider pin rules out, and in Auto mode less the runner's Claude models that
 *  cannot use Auto, so a tier's model is picked among the ones that can. */
function taskRunPool(
  input: ModelRoutingInput,
  pool: SubagentRoutingInput,
  level: ModelRoutingLevel,
  mode: ModelRoutingOptimizeFor,
): SubagentRoutingInput {
  const { engine, provider } = input.task;
  const providers = pool.providers
    .filter((p) => !provider || p.slug === provider)
    .map((p) => (engine ? { ...p, engines: p.engines.filter((spec) => spec.engine === engine) } : p))
    .filter((p) => p.engines.length > 0);
  const claude = pool.modelCatalog?.[AgentProvider.CLAUDE];
  const auto = claude?.filter((row) => autoEligible(
    { engine: AgentProvider.CLAUDE, provider: '', model: row.value, effort: null }, input.environment));
  const modelCatalog = claude && auto && auto.length < claude.length
    ? { ...pool.modelCatalog, [AgentProvider.CLAUDE]: auto }
    : pool.modelCatalog;
  return {
    ...pool,
    modelCatalog,
    type: 'task',
    definitionName: 'the task',
    caller: { size: level },
    definition: {},
    optimizeFor: mode,
    providers,
    smartSelection: true,
    strictNamedModel: false,
    // A task run keeps the order it had before SubAgents chose the model first (§4.2): in Balance, the default, the
    // two steps would change which model a task run gets whenever the Agent's own engine cannot take it, and that
    // change was not asked for (owner, 2026-11-22).
    rankTogether: true,
    readStanding: input.adaptive !== false,
    readPace: true,
    runnerLabel: "this agent's runner",
  };
}

/** The pick and then its fallbacks, in the router's order. */
function fallbackOrder(route: SubagentRoutingDecision): SubagentFallback[] {
  const first = route.engine && route.provider && route.model
    ? [{
      engine: route.engine, provider: route.provider, model: route.model, effort: route.effort, level: route.pickLevel ?? null,
      ...(route.note ? { note: route.note } : {}),
      ...(route.trial ? { trial: route.trial } : {}), ...(route.suspect ? { suspect: true } : {}),
      ...(route.pace ? { pace: route.pace } : {}),
    }]
    : [];
  return [...first, ...route.fallbacks];
}

/** A Claude model a run in Auto permission mode can use: Auto has to be available for it. */
function autoEligible(c: SubagentFallback, environment: ModelRoutingInput['environment']): boolean {
  return c.engine !== AgentProvider.CLAUDE
    || environment.defaultPermissionMode !== PermissionMode.AUTO
    || autoAvailable(c.engine, c.model, false, environment.modelCatalog);
}

// ─────────────────────────── SubAgent routing (docs/subagent-design.md §4.1, §4.2) ───────────────────────────

/** What a recorded SubAgent decision was made under: bump when a rule below changes what it picks. */
export const SUBAGENT_ROUTING_POLICY_VERSION = 'p11-account-per-model-1';

/** Which row of §4.1 set the tier — or, for the first two, the model; `not-routed`: smart model selection is off. */
export type SubagentTierSource =
  'not-routed' | 'named-model' | 'definition-model' | 'size' | 'definition-size' | 'type-default';

/** One row of the tier table: a model on one engine at one effort, its tier and its price (§4.2). */
export interface SubagentModelRow {
  model: string;
  effort: string | null;
  /** Null: the model has no tier; an engine with no tiers at all routes its default model, after every tiered one. */
  level: ModelRoutingLevel | null;
  /** USD per million output tokens, for a metered key; null when nobody knows it. */
  outputPricePerMTok?: number | null;
  /** On a provider's own model space: where the row's tier came from, the owner or the catalogue (a preset's tier or
   *  the model tier table's row). Step 1 of the two-step order prefers the owner's tier (§4.2). */
  source?: 'catalogue' | 'owner' | null;
  /** The model tier table row this model takes its tier from as a later version (matchCatalogue), by name: the
   *  tier is unmeasured for this model. Absent on every other row. */
  inheritedFrom?: string;
  /** The model tier table row this model takes its tier from is benched (benchedReason): the router removes the row
   *  with this reason, and the model is reachable by name only. Absent on every other row. */
  benched?: string;
  /** Its cell is shown worse (shownWorse): a task run ranks it after the others of its fit. */
  worse?: ShownWorse;
}

/** One engine a provider runs on, as the parent's runner sees it. */
export interface SubagentProviderEngine {
  engine: string;
  /** The rows of a model space of the provider's own. Absent: the engine's runner-reported catalogue,
   *  which the model tier table describes. */
  models?: readonly SubagentModelRow[];
  /** For a key on that catalogue: USD per million output tokens by model id (models.dev). */
  prices?: Readonly<Record<string, number>>;
  /** The model it runs when none is named (the provider's own default): what an engine with no tiers routes onto. */
  defaultModel?: string | null;
  /** On the runner-reported catalogue (no `models`): the only models of it the provider can run — a Codex pool's
   *  accounts' plans (codex-pool-models.ts). Absent: the whole catalogue. */
  offered?: readonly string[];
}

/** The runner-reported catalogue of a provider's engine, kept to what the provider can run (`offered`). */
function engineCatalog(input: SubagentCatalogInput, engine: SubagentProviderEngine): readonly RunnerModelInfo[] {
  const catalog = input.modelCatalog?.[engine.engine as AgentProvider] ?? [];
  const offered = engine.offered;
  return offered ? catalog.filter((entry) => offered.includes(entry.value)) : catalog;
}

/** One account of an account pool, as its quota and pause stand. */
export interface SubagentPoolMember {
  label: string;
  /** Its fullest live window; null when every window it reported has room again. */
  quota?: ModelRoutingEngineState['quota'];
  paused?: boolean;
  /** The endpoint refused its credential: no run can go to it. */
  refused?: boolean;
  /** Its quota could not be read: nothing was reported, or the endpoint will not report on it. */
  unreadable?: boolean;
  /** When its quota goes to waste (ms), null when unknown, and how long that window is; and whether a window is
   *  nearly spent. */
  expiresAt?: number | null;
  expiryWindowMins?: number | null;
  nearLimit?: boolean;
  /** Its Opus weekly window, in percent; null when none is live. */
  opusUtilization?: number | null;
  /** Its Fable weekly limit, in percent; null when none is live. */
  fableUtilization?: number | null;
  /** What account health says of it (docs/routing-account-health-design.md §7.1); absent: healthy. */
  health?: readonly RoutingHealthEntry[];
  /** Models this account's plan includes (codex-pool-models.ts accountModels); absent: all models. */
  offeredModels?: readonly string[];
}

/** One provider the owner has, in the owner's order (provider_list). */
export interface SubagentProvider {
  slug: string;
  /** A sign-in that spends a subscription's quota, or a key that is billed per token. */
  billing: 'subscription' | 'key';
  /** Inside usableProviderScope: a shared provider is for admins only. */
  inScope: boolean;
  engines: readonly SubagentProviderEngine[];
  /** The credential it spends, as far as the Claude region check asks (credentialIsAnthropicBound, contract §8). */
  credential: AnthropicBoundCredential;
  /** A subscription's account on the parent's runner: its fullest window, and whether it is paused. On a metered key
   *  only `health` is read: what the runs sent to that key have shown (§7.1, G8). */
  account?: {
    quota?: ModelRoutingEngineState['quota']; paused?: boolean; refused?: boolean; unreadable?: boolean;
    expiresAt?: number | null; expiryWindowMins?: number | null; nearLimit?: boolean; opusUtilization?: number | null;
    fableUtilization?: number | null; buckets?: readonly PlanUsageBucket[]; health?: readonly RoutingHealthEntry[];
    /** A sign-in's weekly and monthly quotas (engineState's paceBuckets) and the account they are (paceSubject). */
    paceBuckets?: readonly PlanUsageLongBucket[]; subject?: string;
  } | null;
  /** An account pool: a subscription on its members' own credentials, whose headroom is its best member's. */
  pool?: { members: readonly SubagentPoolMember[] };
  /** A SubAgent's built-in Claude sign-in on a runner with several accounts whose workspace and session leave the
   *  account to Orbit (claudeAccountStates): every account the runner reports. Each model row runs on one of them
   *  (rowAccount), and the provider stays one (§4.2). Absent: `account` is the one account judged. */
  accounts?: readonly SubagentAccount[];
}

/** One of the runner's Claude accounts, as a SubAgent's route judges it (§4.2). */
export interface SubagentAccount extends SubagentPoolMember {
  /** The runner's slot id: what the child's exec is built on (SubagentFallback.account). */
  id: string;
  /** The account the route judged before there were several: Automatic's pick. Each model runs on it while it can. */
  primary?: boolean;
  /** The runner reports it signed out. */
  signedOut?: boolean;
  /** The runner's auth probe could not confirm sign-in (auth === 'unknown'). */
  authUnknown?: boolean;
  /** How many SubAgent children are running on it now: ranks accounts that are otherwise equal (accountsVerdict). */
  load?: number;
}

/** The parent's runner's word on one engine. An engine absent from `SubagentRoutingInput.engines` was not reported. */
export interface SubagentEngineReport extends ModelRoutingEngineState {
  installed: boolean;
  /** Signed out because no login of it there is the requester's (AccountRunner.noLoginFor). */
  noneOfTheirs?: boolean;
}

export interface SubagentRoutingInput {
  /** `explore`, `general` or a definition's name. */
  type: string;
  /** What reasons call the definition: its file name, or the built-in type. */
  definitionName: string;
  caller: { model?: string | null; size?: ModelRoutingLevel | null; sizeReason?: string | null };
  /** The definition's `model` (an id, `inherit` or `auto`) and its `size`. */
  definition: { model?: string | null; size?: ModelRoutingLevel | null };
  optimizeFor: ModelRoutingOptimizeFor;
  /** The parent session's own engine, credential, model and effort. */
  parent: { engine: string; provider: string; model: string; effort: string | null };
  providers: readonly SubagentProvider[];
  /** `UserPreferences.subagentBlockedProviders`. */
  blockedProviders: readonly string[];
  /** The parent's runner's report, by engine; null when that runner has reported none. */
  engines: Readonly<Record<string, SubagentEngineReport>> | null;
  modelCatalog?: RunnerModelCatalog | null;
  runtimeDefaultModels?: RuntimeDefaultModels | null;
  /** The model tier table (`model_tier`, model-tier-table.ts), as read for this route: what tiers every engine's
   *  catalogue (modelTierRows). */
  modelTiers: readonly ModelTierRow[];
  /** The runner `engines` reports on, as the reasons name it; `the parent's runner` when absent. A remote SubAgent
   *  is routed on its target workspace's runner (§10.3). */
  runnerLabel?: string;
  /** A named model only runs where a usable provider offers it (§10.3): every provider × engine that offers it and
   *  passes the §4.2 filters is a candidate, the rest are removed with their reason, and none left is no pick at
   *  all — never the parent's model. Absent: the first provider in the owner's order that lists it, else the parent's. */
  strictNamedModel?: boolean;
  /** The owner's tiers for built-in engines' catalogue models (`UserPreferences.builtinModelTiers`): each overrides
   *  the model tier table for that model on that engine. Absent: none set. */
  builtinModelTiers?: BuiltinModelTiers;
  /** The account's smart model selection switch (common/model-routing-switch.ts). False: no tier is routed —
   *  a named model is still used, anything else runs on the parent's. Absent: on. */
  smartSelection?: boolean;
  /** When the route is made (ms): what tells a quota about to go to waste in Balance (§4.2). Absent: none is. */
  now?: number;
  /** Rank every candidate together, by quota, in every mode: the order before the two steps (policy p6), which a
   *  task run keeps (routeTaskRun, §4.2). Absent: Intelligence and Balance choose the model, then the account. */
  rankTogether?: boolean;
  /** A task run's: ranked together, a cell shown worse comes after the others of its fit
   *  (docs/model-tier-adaptive-design.md §6.10). Absent: no standing is read, as for every SubAgent. */
  readStanding?: boolean;
  /** A task run's: each candidate carries the reading of the weekly or monthly quota its model spends (`pace`), which
   *  routeTaskRun reads pace from (docs/model-routing-design.md §6.1). Absent: none is carried, as for every SubAgent. */
  readPace?: boolean;
}

/** A candidate taken out of the pool, and why. Null model: the whole provider or engine went. */
export interface SubagentRemovedCandidate {
  provider: string;
  engine: string | null;
  model: string | null;
  effort: string | null;
  reason: string;
  /** Account health removed it (§7.1): the entry, so a hold can name it and say when it is tried again. */
  health?: RoutingHealthEntry;
  /** Removed only for being more than one tier below the asked tier (§4.2): its own tier, which a refusal or a hold
   *  names as the nearest that can run. */
  below?: ModelRoutingLevel;
}

export interface SubagentRoutingDecision {
  level: ModelRoutingLevel | null;
  tierSource: SubagentTierSource;
  optimizeFor: ModelRoutingOptimizeFor;
  /** Null when the pool was empty in the tier: a routed delegate would be refused NO_SUBAGENT_PROVIDER. */
  engine: string | null;
  provider: string | null;
  model: string | null;
  effort: string | null;
  reasons: string[];
  candidates: SubagentRemovedCandidate[];
  /** The rest of the pool after the pick, every tier, in the order it was ranked: where a SubAgent whose account
   *  hit its limit moves next (§4.3). Empty when the model was named rather than routed. */
  fallbacks: SubagentFallback[];
  /** SUBAGENT_ROUTING_POLICY_VERSION. */
  policyVersion: string;
  /** Where the tier or model came from, in a few words: the Why line's first clause. */
  tierNote: string;
  /** Why the pick, in a few words (its billing and headroom); absent for a model that was named. */
  note?: string;
  /** The pick's own tier, which may differ from `level` when none in that tier could run; null when untiered.
   *  Absent for a model that was named or not routed. */
  pickLevel?: ModelRoutingLevel | null;
  /** The pick's account is due its trial (§6.5). */
  trial?: RoutingHealthEntry;
  /** The pick's account failed its last run at no cost: every other candidate was suspect too (§7.2). */
  suspect?: boolean;
  /** The pick's sign-in status was unknown on the runner: every other candidate was unconfirmed too. */
  authUnknown?: boolean;
  /** With `readStanding`: the candidates of the pool ranked as shown worse. */
  shownWorse?: Array<SubagentFallback & { worse: ShownWorse }>;
  /** With `readPace`: the pick's quota reading, as its fallbacks carry theirs. */
  pace?: QuotaPaceReading;
  /** The Claude account the pick runs on, when the provider has several (SubagentProvider.accounts). */
  account?: string;
}

/** One candidate a SubAgent may move to after a usage-limit or capacity failure (§4.3). */
export interface SubagentFallback {
  engine: string;
  provider: string;
  model: string;
  effort: string | null;
  /** The Claude account it runs on, when its provider has several (SubagentProvider.accounts). */
  account?: string;
  /** Its billing and headroom in a few words, as the Why line says it once it runs there. */
  note?: string;
  /** Its own tier, null for an untiered default model: what says so when it runs instead of the asked tier. */
  level?: ModelRoutingLevel | null;
  /** Its account's trial is due (§6.5): a run that goes there claims it first. */
  trial?: RoutingHealthEntry;
  /** Its account failed its last run at no cost (§7.2). */
  suspect?: boolean;
  /** Its sign-in status was unknown on the runner (auth === 'unknown'). */
  authUnknown?: boolean;
  /** With `readPace`: the weekly or monthly quota its model spends on its account (paceReadingOf). */
  pace?: QuotaPaceReading;
}

const levelIndex = (level: ModelRoutingLevel): number => MODEL_ROUTING_LEVELS.indexOf(level);
const OPTIMIZE_LABEL = { cost: 'Cost', balance: 'Balance', intelligence: 'Intelligence' } as const;

/**
 * The tier rows for an engine's runner-reported catalogue: every engine's is tiered by the model tier table
 * (modelTierRows), and a model that neither matches a row nor inherits one (matchCatalogue) has no tier. On every
 * engine a model the owner tiers (builtinModelTiers) takes the owner's tier instead (withOwnerTiers).
 */
export type SubagentCatalogInput = Pick<SubagentRoutingInput, 'modelCatalog' | 'builtinModelTiers' | 'modelTiers'>;

function builtinTierRows(
  engine: string,
  input: SubagentCatalogInput,
  prices?: Readonly<Record<string, number>>,
): SubagentModelRow[] {
  return builtinRows(engine, input).map((row) => (prices ? { ...row, outputPricePerMTok: prices[row.model] ?? null } : row));
}

function builtinRows(engine: string, input: SubagentCatalogInput): SubagentModelRow[] {
  const catalog = input.modelCatalog?.[engine as AgentProvider] ?? [];
  return withOwnerTiers(modelTierRows(engine, catalog, input.modelTiers), catalog, input.builtinModelTiers?.[engine]);
}

/**
 * The tier rows routeSubagent reads for one engine of a provider: the provider's own model space, else the
 * engine's runner-reported catalogue through the model tier table. What the Providers page's Tier column
 * shows (GET /providers/subagent-tiers), so it cannot say a model is routed when the router would skip it.
 */
export function subagentEngineRows(engine: SubagentProviderEngine, input: SubagentCatalogInput): SubagentModelRow[] {
  if (engine.models) return [...engine.models];
  const rows = builtinTierRows(engine.engine, input, engine.prices);
  const offered = engine.offered;
  return offered ? rows.filter((row) => offered.includes(row.model)) : rows;
}

interface SubagentCandidate extends SubagentModelRow {
  provider: SubagentProvider;
  providerIndex: number;
  engine: string;
  engineIndex: number;
  /** Its row's place in the engine's tier rows: the table's own order within a tier. */
  rowIndex: number;
  /** Where its tier came from, for step 1 (§4.2): the owner's tier, or a rule (a row of the model tier table, measured
   *  or not, or a preset's catalogue). */
  origin: SubagentTierOrigin;
  /** The highest tier any row of this model reaches on this provider and engine; the asked tier for an untiered one. */
  ceiling: ModelRoutingLevel;
  /** For a pool: the quota of its account with the most left, which is its headroom. */
  quota?: ModelRoutingEngineState['quota'];
  /** A subscription whose quota was not read: ranked after those whose headroom is known. */
  quotaUnknown: boolean;
  /** A subscription's: when what it has left goes to waste (null: no reset known), how long that window is, and
   *  whether it is nearly spent. */
  expiresAt: number | null;
  expiryWindowMins: number | null;
  nearLimit: boolean;
  poolMember?: string;
  /** The Claude account it runs on, of several (rowAccount): its id and what the Why line calls it. */
  account?: RowAccount;
  /** How it fits the asked tier (§4.2): the tier itself, a higher one, an untiered default model, a lower one. */
  fit: SubagentFit;
  /** For a higher or lower tier: how many tiers away. */
  distance: number;
  /** Its account failed its last run at no cost (the breaker's first strike): ranked after every healthy one (§7.2). */
  suspect: boolean;
  /** Its sign-in status was unknown on the runner (auth === 'unknown'): ranked after every confirmed provider. */
  authUnknown: boolean;
  /** Its account's trial is due: ranked as healthy, so that a trial happens (§7.2). */
  trial: RoutingHealthEntry | null;
  /** With `readPace`: the reading of the quota its model spends (paceReadingOf). */
  pace?: QuotaPaceReading;
}

/** The order the fits are tried in, best first. A lower tier is one tier below, never further (SUBAGENT_BELOW_REASON). */
const SUBAGENT_FITS = ['exact', 'higher', 'untiered', 'lower'] as const;
type SubagentFit = (typeof SUBAGENT_FITS)[number];

/** Where a model's tier came from, most preferred first (owner, 2026-11-22): the owner's own tier, then a row of the
 *  model tier table (measured or not) or a preset's catalogue. */
const SUBAGENT_TIER_ORIGINS = ['owner', 'rule'] as const;
type SubagentTierOrigin = (typeof SUBAGENT_TIER_ORIGINS)[number];

/**
 * How soon a weekly or monthly quota's reset has to be for Balance to call what is left of it about to go to waste
 * (§4.2): a day. Long enough for the runs of that day to spend what is left; short enough that the preferred model
 * keeps the rest of the week (six days in seven of a weekly window). Only a window longer than this counts: a
 * 5-hour one always resets within it, and gives its quota back every few hours anyway.
 */
export const SUBAGENT_WASTE_WINDOW_MS = 24 * 3_600_000;

/**
 * How far behind pace a subscription's weekly or monthly quota has to be for a task's first run to leave the Agent's
 * own engine for it (docs/model-routing-design.md §6.1, owner 2026-12-04): in points of the ENGINE_QUOTA_LIMIT ceiling.
 * Unlike SUBAGENT_WASTE_WINDOW_MS, which only sees the last day of a window, pace is read across the whole window: a
 * quota 20 points behind an even spend to the ceiling is one that would otherwise reset unused.
 */
export const PACE_MARGIN_POINTS = 20;
/** How old a quota reading may be for a pace to be read from it: older, it says nothing of the account now. */
export const PACE_READING_MAX_AGE_MS = 30 * 60_000;

/** The reading of the one weekly or monthly quota a candidate's model spends (modelLongBuckets), times in ms: of the
 *  ones it spends, the least behind pace, since that is the one that runs out first. What a task run's pace reads. */
export interface QuotaPaceReading {
  bucket: string;
  /** What a reason line calls it after the provider ('' for the account's own). */
  name: string;
  utilization: number;
  resetsAt: number | null;
  windowMins: number;
  observedAt: number | null;
  /** The account the reading is of, the one dispatch spends (subjectKey); null when none was named. */
  subject: string | null;
}

/** The reading a candidate's model spends on its account, when the route reads pace: of the quotas the model spends,
 *  the one with the smallest deficit at `now` (one with no reset ahead first, since its pace is unknown). */
function paceReadingOf(
  account: NonNullable<SubagentProvider['account']>,
  engine: string,
  model: string,
  now: number | undefined,
): QuotaPaceReading | null {
  const readings = modelLongBuckets(engine, account.paceBuckets ?? [], model).map((b): QuotaPaceReading => {
    const resets = Date.parse(b.resetsAt ?? '');
    const observed = Date.parse(b.observedAt ?? '');
    return {
      bucket: b.id, name: b.name, utilization: b.utilization, resetsAt: Number.isNaN(resets) ? null : resets,
      windowMins: b.windowMins, observedAt: Number.isNaN(observed) ? null : observed, subject: account.subject ?? null,
    };
  });
  if (readings.length === 0) return null;
  const score = (r: QuotaPaceReading) => (now === undefined ? 0 : paceDeficit(r, now) ?? -Infinity);
  return readings.reduce((a, b) => (score(b) < score(a) ? b : a));
}

const quotaLeft = (utilization: number | undefined): number => Math.round((100 - (utilization ?? 0)) * 100) / 100;

/** Quota left on a subscription's account, in percent; a key has no quota to run out of. */
const headroom = (c: SubagentCandidate): number =>
  c.provider.billing === 'subscription' ? quotaLeft(c.quota?.utilization) : 100;
/** What one more run costs at the margin: nothing on a subscription, the key's price otherwise. */
const marginalPrice = (c: SubagentCandidate): number =>
  c.provider.billing === 'subscription' ? 0 : c.outputPricePerMTok ?? Infinity;

/**
 * Quota that goes to waste first is spent first (owner, 2026-11-19), as account selection does (rankAccounts in
 * planUsage.ts): one nearly spent last, then the soonest expiry. A key, and a subscription with no reset known,
 * expire never.
 */
function expiryOrder(a: SubagentCandidate, b: SubagentCandidate): number {
  const near = Number(a.nearLimit) - Number(b.nearLimit);
  if (near) return near;
  const x = a.expiresAt ?? Infinity;
  const y = b.expiresAt ?? Infinity;
  return x === y ? 0 : x < y ? -1 : 1;
}

const fitOrder = (a: SubagentCandidate, b: SubagentCandidate): number =>
  SUBAGENT_FITS.indexOf(a.fit) - SUBAGENT_FITS.indexOf(b.fit) || a.distance - b.distance;

const belowPeers = (c: SubagentCandidate): number => (c.worse ? 1 : 0);

/**
 * The accounts that can run one model, best first (step 2 of §4.2), and Cost's whole order within a fit: every usable
 * subscription before any metered key (owner, 2026-11-19: free quota is spent before money); among subscriptions those
 * whose quota was read, then the quota that goes to waste first, then the most left; among keys the cheapest; then the
 * owner's provider order. With `standing`, one whose cell is shown worse comes after those that are not, behind
 * health and the money rule and ahead of everything else (docs/model-tier-adaptive-design.md §6.10).
 */
function compareAccounts(a: SubagentCandidate, b: SubagentCandidate, standing = false): number {
  const subscription = (c: SubagentCandidate) => (c.provider.billing === 'subscription' ? 0 : 1);
  const unknown = (c: SubagentCandidate) => (c.quotaUnknown ? 1 : 0);
  // Healthy before suspect, and confirmed sign-in before unknown auth, for subscriptions and keys alike:
  // an unconfirmed subscription never outranks a confirmed subscription or a working API key.
  const order = Number(a.suspect) - Number(b.suspect)
    || Number(a.authUnknown) - Number(b.authUnknown)
    || subscription(a) - subscription(b)
    || (standing ? belowPeers(a) - belowPeers(b) : 0)
    || (subscription(a) === 0
      ? unknown(a) - unknown(b) || expiryOrder(a, b) || headroom(b) - headroom(a)
      : marginalPrice(a) - marginalPrice(b));
  // NaN only from Infinity - Infinity: two keys nobody knows the price of, which tie.
  return (Number.isNaN(order) ? 0 : order) || a.providerIndex - b.providerIndex || a.engineIndex - b.engineIndex;
}

/**
 * Every candidate ranked together within its fit (the order before the two steps): Cost's order in every mode but
 * Intelligence, which ranks the model whose tier reaches highest first, then by quota and price. What Cost routes by,
 * and what a task run keeps in every mode (rankTogether). With `standing`, which a task run reads, a cell shown worse
 * ranks after the others of its fit: behind health and, outside Intelligence, behind the money rule.
 */
function compareTogether(mode: ModelRoutingOptimizeFor, a: SubagentCandidate, b: SubagentCandidate, standing = false): number {
  const fit = fitOrder(a, b);
  if (fit) return fit;
  if (mode !== 'intelligence') return compareAccounts(a, b, standing);
  const unknown = (c: SubagentCandidate) => (c.quotaUnknown ? 1 : 0);
  const order = Number(a.suspect) - Number(b.suspect)
    || Number(a.authUnknown) - Number(b.authUnknown)
    || (standing ? belowPeers(a) - belowPeers(b) : 0) || levelIndex(b.ceiling) - levelIndex(a.ceiling) || unknown(a) - unknown(b) || expiryOrder(a, b)
    || marginalPrice(a) - marginalPrice(b);
  return (Number.isNaN(order) ? 0 : order) || a.providerIndex - b.providerIndex || a.engineIndex - b.engineIndex;
}

/** One model in one fit (a tier, or the untiered models), with every account that can run it, best first. */
interface SubagentModelChoice {
  model: string;
  accounts: SubagentCandidate[];
  /** The highest tier any of its rows reaches. */
  ceiling: ModelRoutingLevel;
  /** Step 1's preference (§4.2): its first account's place in the owner's provider order, then where its tier came
   *  from, then its row's place in the table. */
  preference: number[];
}

/** How step 1 settled on the model that runs, for the Why line. */
type SubagentModelReason =
  | { kind: 'only' }
  | { kind: 'preferred' }
  | { kind: 'strongest' }
  | { kind: 'near-limit'; preferred: string; keysOnly: boolean }
  | { kind: 'waste'; preferred: string; account: SubagentCandidate };

const preferenceOf = (c: SubagentCandidate): number[] =>
  [c.providerIndex, c.engineIndex, SUBAGENT_TIER_ORIGINS.indexOf(c.origin), c.rowIndex];
const comparePreference = (x: readonly number[], y: readonly number[]): number => {
  for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

/** A model with a confirmed subscription that is not nearly spent: Balance keeps the preferred model while it has one. */
const hasRoom = (m: SubagentModelChoice): boolean =>
  m.accounts.some((c) => c.provider.billing === 'subscription' && !c.nearLimit && !c.authUnknown);

/** A subscription whose weekly or monthly quota resets within SUBAGENT_WASTE_WINDOW_MS with room left. */
function wastesSoon(c: SubagentCandidate, now: number | undefined): boolean {
  return now !== undefined && c.provider.billing === 'subscription' && !c.nearLimit && !c.authUnknown && c.expiresAt !== null
    && (c.expiryWindowMins ?? 0) * 60_000 > SUBAGENT_WASTE_WINDOW_MS
    && c.expiresAt > now && c.expiresAt - now <= SUBAGENT_WASTE_WINDOW_MS;
}

/**
 * The two steps (§4.2, owner 2026-11-22), within each fit (exact, then higher, untiered, lower, as before): choose the
 * model, then the account. Each model's accounts are ranked by compareAccounts; the models by step 1's preference,
 * Intelligence first by how high a model's tier reaches. Intelligence moves to the next model only when no account of
 * the chosen one can run (it is then not in the pool). Balance lets another model of the same tier take over in two
 * cases: when another model's weekly or monthly quota is about to go to waste (wastesSoon) and none of the preferred
 * model's is, the one whose quota resets first; else when no subscription of the preferred model has room (all near
 * their limit, or only metered keys), the next model that has one. The rest keep their order. The result is the pick
 * and its fallbacks, in order: every account of the chosen model, then the next model's, then the next fit's.
 */
function modelFirstOrder(
  mode: 'balance' | 'intelligence',
  pool: readonly SubagentCandidate[],
  now: number | undefined,
): { ordered: SubagentCandidate[]; models: SubagentModelChoice[]; reason: SubagentModelReason } {
  const fits = new Map<string, SubagentCandidate[]>();
  for (const c of [...pool].sort(fitOrder)) {
    const key = `${c.fit}:${c.distance}`;
    fits.set(key, [...(fits.get(key) ?? []), c]);
  }
  const ordered: SubagentCandidate[] = [];
  let first: { models: SubagentModelChoice[]; reason: SubagentModelReason } | null = null;
  for (const candidates of fits.values()) {
    const byModel = new Map<string, SubagentCandidate[]>();
    for (const c of candidates) byModel.set(c.model, [...(byModel.get(c.model) ?? []), c]);
    const models: SubagentModelChoice[] = [...byModel.entries()].map(([model, accounts]) => ({
      model,
      accounts: [...accounts].sort(compareAccounts),
      ceiling: accounts.map((c) => c.ceiling).reduce((x, y) => (levelIndex(y) > levelIndex(x) ? y : x)),
      preference: accounts.map(preferenceOf).sort(comparePreference)[0],
    }));
    const allAuthUnknown = (m: SubagentModelChoice) => Number(m.accounts.every((c) => c.authUnknown));
    models.sort((a, b) => allAuthUnknown(a) - allAuthUnknown(b)
      || (mode === 'intelligence' ? levelIndex(b.ceiling) - levelIndex(a.ceiling) : 0)
      || comparePreference(a.preference, b.preference));
    let reason: SubagentModelReason = models.length === 1 ? { kind: 'only' }
      : mode === 'intelligence' && models[0].ceiling !== models[1].ceiling ? { kind: 'strongest' } : { kind: 'preferred' };
    if (mode === 'balance' && models.length > 1) {
      const [preferred] = models;
      // The other model whose quota goes to waste first, if any does and none of the preferred model's does.
      let wasting: { index: number; account: SubagentCandidate } | null = null;
      if (!preferred.accounts.some((c) => wastesSoon(c, now))) {
        models.forEach((m, index) => {
          const account = m.accounts.find((c) => wastesSoon(c, now));
          if (index > 0 && account && (!wasting || account.expiresAt! < wasting.account.expiresAt!)) wasting = { index, account };
        });
      }
      const found = wasting as { index: number; account: SubagentCandidate } | null;
      let takeover = -1;
      if (found) {
        takeover = found.index;
        reason = { kind: 'waste', preferred: preferred.model, account: found.account };
      } else if (!hasRoom(preferred)) {
        takeover = models.findIndex(hasRoom);
        if (takeover > 0) {
          reason = { kind: 'near-limit', preferred: preferred.model, keysOnly: preferred.accounts.every((c) => c.provider.billing === 'key') };
        }
      }
      if (takeover > 0) models.unshift(...models.splice(takeover, 1));
    }
    first ??= { models, reason };
    for (const m of models) ordered.push(...m.accounts);
  }
  return { ordered, ...first! };
}

/** A candidate's billing and headroom, in the few words the Why line gives it. */
function candidateNote(c: SubagentCandidate): string {
  if (c.account) return accountNote(c.account.label, c);
  if (c.poolMember) return `subscription pool, ${c.poolMember} with ${c.quotaUnknown ? 'quota unknown' : `${headroom(c)}% quota left`}`;
  if (c.provider.billing === 'subscription') return c.quotaUnknown ? 'subscription, quota unknown' : `subscription with ${headroom(c)}% quota left`;
  return c.outputPricePerMTok != null ? `key at $${c.outputPricePerMTok}/M output tokens` : 'key, price unknown';
}

/** One of several Claude accounts in the Why line's few words: which, and its headroom. */
function accountNote(label: string, figures: { quota?: AccountFigures['quota']; quotaUnknown: boolean }): string {
  return figures.quotaUnknown ? `subscription account ${label}, quota unknown`
    : `subscription account ${label} with ${quotaLeft(figures.quota?.utilization)}% quota left`;
}

const minuteOf = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16)}Z`;

/** The pick as the Why line names it: its model and effort, the provider once, the engine only when it is another name,
 *  and the account when the provider has several. */
const pickWhat = (c: SubagentCandidate): string =>
  `${c.model}${c.effort ? ` · ${c.effort}` : ''} on ${c.provider.slug}${c.engine === c.provider.slug ? '' : ` (${c.engine})`}` +
  (c.account ? ` account ${c.account.label}` : '');

/** A candidate's account in a clause: its billing, and a subscription's headroom and reset. */
function accountWhy(c: SubagentCandidate): string {
  const price = c.outputPricePerMTok != null ? `$${c.outputPricePerMTok} per million output tokens` : 'an unknown price';
  const resets = c.expiresAt !== null ? ` until ${minuteOf(c.expiresAt)}` : '';
  return c.poolMember
    ? `a subscription pool whose account ${c.poolMember} ${c.quotaUnknown ? 'has no quota reading' : `has ${headroom(c)}% of its quota left${resets}`}`
    : c.provider.billing === 'subscription'
      ? (c.quotaUnknown ? 'a subscription whose quota was not read' : `a subscription with ${headroom(c)}% of its quota left${resets}`)
      : `a metered key at ${price}`;
}

/** The pick's Why line when every candidate was ranked together (Cost, and a task run in every mode). */
function pickLine(mode: ModelRoutingOptimizeFor, c: SubagentCandidate): string {
  const why = accountWhy(c);
  const among = c.level ? `tier ${c.level}` : 'the untiered models';
  const lead = mode === 'intelligence' ? `the strongest model in ${among}${c.level ? ` (reaches ${c.ceiling})` : ''}, ${why}`
    : c.provider.billing === 'subscription' ? `${why}, used before any metered key`
      : `the cheapest in ${among}: ${why}`;
  return `Picked ${pickWhat(c)} (${OPTIMIZE_LABEL[mode]}): ${lead}`;
}

/** Which step-2 key put the pick ahead of the next account that can run the same model. */
function accountStep(best: SubagentCandidate, next: SubagentCandidate | undefined): string {
  if (!next) return 'the only account that can run it';
  if (best.suspect !== next.suspect) return `${next.provider.slug} failed to start its last run`;
  if (best.authUnknown !== next.authUnknown) return `${next.provider.slug}'s sign-in status is unknown`;
  if (best.provider.billing !== next.provider.billing) return 'a subscription, used before any metered key';
  if (best.provider.billing === 'key') {
    return marginalPrice(best) < marginalPrice(next) ? 'the cheapest key that runs it' : "first in the owner's provider order";
  }
  if (best.quotaUnknown !== next.quotaUnknown) return `its quota was read, ${next.provider.slug}'s was not`;
  if (best.nearLimit !== next.nearLimit) return `${next.provider.slug} is near its limit`;
  if (expiryOrder(best, next) < 0) return 'its quota resets first';
  if (headroom(best) > headroom(next)) return 'the most quota left';
  return "first in the owner's provider order";
}

/** The pick's Why line in Intelligence and Balance: which model step 1 chose and why, then which account step 2 did. */
function modelFirstLine(mode: ModelRoutingOptimizeFor, models: readonly SubagentModelChoice[], reason: SubagentModelReason): string {
  const [chosen] = models;
  const best = chosen.accounts[0];
  const among = best.level ? `tier ${best.level}` : 'the untiered models';
  const model = {
    only: `the only model in ${among} that can run`,
    preferred: `preferred in ${among}`,
    strongest: `the strongest model in ${among} (reaches ${chosen.ceiling})`,
  } as Record<string, string>;
  const why = reason.kind === 'near-limit'
    ? `takes over ${among} from the preferred ${reason.preferred}, which has ${reason.keysOnly ? 'only metered keys' : 'every account near its limit'}`
    : reason.kind === 'waste'
      ? `takes over ${among} from the preferred ${reason.preferred}: its quota on ${reason.account.provider.slug} resets at ` +
        `${minuteOf(reason.account.expiresAt!)}, within a day, and would otherwise go to waste`
      : model[reason.kind];
  return `Picked ${pickWhat(best)} (${OPTIMIZE_LABEL[mode]}): model ${chosen.model}, ${why}; ` +
    `account ${best.account ? `${best.account.label} on ${best.provider.slug}` : best.provider.slug}: ${accountStep(best, chosen.accounts[1])}, ${accountWhy(best)}`;
}

/**
 * Why what runs is not in the asked tier, when it is not: for the router's pick, and for a candidate further down
 * that runs because the ones before it could not start (appliedDecision).
 */
export function subagentFitLine(
  asked: ModelRoutingLevel,
  c: { level: ModelRoutingLevel | null; model: string; provider: string; engine: string },
): string | null {
  if (c.level === null) {
    return `Nothing in tier ${asked} or above can run: ${c.model} is the default model of ${c.provider} (${c.engine}), which has no tiers`;
  }
  const away = levelIndex(c.level) - levelIndex(asked);
  if (away > 0) return `Nothing in tier ${asked} can run: the nearest tier above that can is ${c.level}`;
  if (away < 0) return `Nothing in tier ${asked} or above, and no untiered model, can run: the nearest tier below is ${c.level}`;
  return null;
}

/** Why a row more than one tier below the asked tier is not a candidate (§4.2, owner 2026-12-03). */
export const SUBAGENT_BELOW_REASON = 'More than one tier below the asked tier';

/** Of the candidates removed for being too far below the asked tier, the one in the highest tier. */
function nearestBelow<T extends { below?: ModelRoutingLevel }>(candidates: readonly T[]): T | null {
  return candidates.reduce<T | null>(
    (best, c) => (c.below && (!best || levelIndex(c.below) > levelIndex(best.below!)) ? c : best), null);
}

/**
 * What a refusal says when the only models that can run are more than one tier below the asked tier: the tier asked
 * and the nearest tier that can run. Null when no candidate was removed for that.
 */
export function subagentBelowLine(
  asked: ModelRoutingLevel,
  candidates: ReadonlyArray<{ below?: ModelRoutingLevel }>,
): string | null {
  const nearest = nearestBelow(candidates);
  return nearest
    ? `Nothing in tier ${asked} or above, no untiered model and nothing one tier below can run: ` +
      `the nearest tier that can is ${nearest.below}, more than one tier below ${asked}`
    : null;
}

/**
 * The account an account pool would run on: of the members that can run — not refused, not paused, under
 * ENGINE_QUOTA_LIMIT — the one with the most quota left, else one whose quota was not read. Otherwise why the
 * pool can't run, in words that name its accounts.
 */
function bestPoolMember(members: readonly SubagentPoolMember[]): { member: SubagentPoolMember; ordered: SubagentPoolMember[] } | { reason: string; health?: RoutingHealthEntry } {
  if (members.length === 0) return { reason: 'The pool has no account that can run' };
  // A member health removes is out with the refused and paused ones (§7.1); a suspect one ranks after the rest.
  const live = members.filter((m) => !m.refused && !m.paused && !accountRemoval(m.health));
  const expires = (m: SubagentPoolMember) => m.expiresAt ?? Infinity;
  const suspect = (m: SubagentPoolMember) => Number(healthStanding(m.health).suspect);
  const eligible = live
    .filter((m) => !m.unreadable && (m.quota?.utilization ?? 0) < ENGINE_QUOTA_LIMIT)
    .sort((a, b) => suspect(a) - suspect(b)
      || Number(a.nearLimit === true) - Number(b.nearLimit === true)
      || (expires(a) === expires(b) ? 0 : expires(a) < expires(b) ? -1 : 1)
      || (a.quota?.utilization ?? 0) - (b.quota?.utilization ?? 0));
  // `ordered` is every member that can run, best first: each model row takes the first whose own window allows it.
  const unread = [...live].sort((a, b) => suspect(a) - suspect(b)).filter((m) => m.unreadable);
  const ordered = [...eligible, ...unread];
  if (eligible.length > 0) return { member: eligible[0], ordered };
  if (unread.length > 0) return { member: unread[0], ordered };
  const each = members.map((m) => `${m.label} ${m.refused ? 'refused its key' : m.paused ? 'paused'
    : accountRemoval(m.health) ? 'needs action'
      : `at ${m.quota!.utilization}% of its ${m.quota!.window} quota`}`);
  // Every member out, and health the reason for some: the earliest of their ends is when the pool can run again.
  const removals = members.map((m) => accountRemoval(m.health)).filter((h): h is RoutingHealthEntry => h !== null);
  const health = members.every((m) => m.refused || m.paused || accountRemoval(m.health)) && removals.length > 0
    ? removals.reduce((a, b) => (b.until < a.until ? b : a))
    : undefined;
  return { reason: `No account in the pool can run: ${each.join('; ')}`, ...(health ? { health } : {}) };
}

/** Why a provider is out of every pool (§4.2 filters 1 and 2), or null. */
function providerRefusal(input: SubagentRoutingInput, provider: SubagentProvider): string | null {
  if (input.blockedProviders.includes(provider.slug)) return 'Blocked in the SubAgents settings';
  if (!provider.inScope) return 'A shared provider, which only admins may use';
  return null;
}

/**
 * One engine of a provider against §4.2 filters 3 and 4 on the runner `engines` reports: why it cannot run there,
 * or the quota (and, for a pool, the account) a run there would spend.
 */
type AccountFigures = {
  quota: ModelRoutingEngineState['quota']; quotaUnknown: boolean; expiresAt: number | null; expiryWindowMins: number | null;
  nearLimit: boolean; opusUtilization: number | null; fableUtilization: number | null;
  /** Antigravity's per-model-group buckets, judged per model in rowAccount. */
  buckets?: readonly PlanUsageBucket[];
  /** What account health leaves of the account (§7.1, §7.2). */
  suspect: boolean; trial: RoutingHealthEntry | null; modelHealth: Map<string, RoutingHealthEntry>;
  /** Sign-in status was unknown on the runner (auth === 'unknown'). */
  authUnknown: boolean;
  /** Models this pool member's plan includes (Codex login pool); absent: unfiltered. */
  offeredModels?: readonly string[];
};
/** One of a provider's several accounts that can run (accountsVerdict), with what the Why line calls it. */
type AccountVerdict = AccountFigures & { id: string; label: string; primary: boolean; load?: number };
type EngineVerdict = { reason: string; health?: RoutingHealthEntry } | (AccountFigures & {
  poolMember?: string;
  /** Of a provider with several accounts: those that can run, in the order each model takes them (accountsVerdict),
   *  and why each of the rest cannot. The figures above are the first's. */
  accounts?: AccountVerdict[];
  passedOver?: string[];
});

const compareNumbers = (x: number, y: number): number => (x === y ? 0 : x < y ? -1 : 1);

/**
 * A provider's several Claude accounts against §4.2 filter 4, each on its own (owner, 2026-12-04): out when it is
 * signed out, at ENGINE_QUOTA_LIMIT, paused or taken out by health. Those left are in the order each model takes them
 * (rowAccount): one whose last run failed at no cost last, then one whose quota was not read; ahead of the rest, the
 * account the route judged before there were several (Automatic's pick), so that a model it can run is judged as it
 * was and adding accounts does not change which model runs; then the soonest reset with room, the most quota left, and
 * the runner's order. None left: why, naming each account, and when health is the reason for every one, its earliest end.
 */
function accountsVerdict(accounts: readonly SubagentAccount[], engine: string, where: string): EngineVerdict {
  const eligible: AccountVerdict[] = [];
  const passedOver: string[] = [];
  const removals: RoutingHealthEntry[] = [];
  for (const a of accounts) {
    const removal = accountRemoval(a.health);
    if (removal && !a.signedOut && !a.paused) removals.push(removal);
    const reason = a.signedOut ? 'signed out'
      : a.quota && a.quota.utilization >= ENGINE_QUOTA_LIMIT ? `at ${a.quota.utilization}% of its ${a.quota.window} quota`
        : a.paused ? 'paused'
          : removal ? healthLine(removal, engine) : null;
    if (reason) {
      passedOver.push(`${a.label}: ${reason}`);
      continue;
    }
    eligible.push({
      id: a.id, label: a.label, primary: a.primary === true, load: a.load ?? 0,
      quota: a.quota ?? null, quotaUnknown: a.unreadable === true,
      expiresAt: a.expiresAt ?? null, expiryWindowMins: a.expiryWindowMins ?? null, nearLimit: a.nearLimit === true,
      opusUtilization: a.opusUtilization ?? null, fableUtilization: a.fableUtilization ?? null,
      authUnknown: a.authUnknown === true,
      ...healthStanding(a.health),
    });
  }
  if (eligible.length === 0) {
    const health = removals.length === accounts.length ? removals.reduce((x, y) => (y.until < x.until ? y : x)) : undefined;
    return { reason: `No Claude account on ${where} can run: ${passedOver.join('; ')}`, ...(health ? { health } : {}) };
  }
  // Of accounts equal in everything the quota and the expiry say, the one with fewer SubAgent children running takes
  // the next; the primary keeps its place unless another account equal to it carries fewer.
  const equalTo = (a: AccountVerdict, b: AccountVerdict) =>
    a.suspect === b.suspect && a.authUnknown === b.authUnknown && a.quotaUnknown === b.quotaUnknown && a.nearLimit === b.nearLimit
    && (a.expiresAt ?? Infinity) === (b.expiresAt ?? Infinity) && (a.quota?.utilization ?? 0) === (b.quota?.utilization ?? 0);
  const leads = (a: AccountVerdict) => a.primary && !eligible.some((b) => b !== a && equalTo(a, b) && (b.load ?? 0) < (a.load ?? 0));
  const order = eligible.map((a, index) => ({ a, index, lead: leads(a) })).sort(({ a, index: i, lead: x }, { a: b, index: j, lead: y }) =>
    Number(a.suspect) - Number(b.suspect)
    || Number(a.authUnknown) - Number(b.authUnknown)
    || Number(a.quotaUnknown) - Number(b.quotaUnknown)
    || Number(y) - Number(x)
    || Number(a.nearLimit) - Number(b.nearLimit)
    || compareNumbers(a.expiresAt ?? Infinity, b.expiresAt ?? Infinity)
    || (a.quota?.utilization ?? 0) - (b.quota?.utilization ?? 0)
    || (a.load ?? 0) - (b.load ?? 0)
    || i - j).map(({ a }) => a);
  const { id: _id, label: _label, primary: _primary, load: _load, ...first } = order[0];
  return { ...first, accounts: order, passedOver };
}

/** The Claude account a row runs on, of a provider's several (§4.2): its id and label, the accounts ahead of it that
 *  cannot run the model (`skipped`), and the ones that cannot run at all (`passedOver`). */
interface RowAccount {
  id: string;
  label: string;
  skipped: string[];
  passedOver: string[];
}

/** What a refusal line calls an Antigravity bucket group. */
function antigravityGroupLabel(group: string, groupName: string): string {
  if (group === '3p') return "Third-party models'";
  return `${groupName}'s`;
}

/**
 * Scope an Antigravity account's figures to the bucket group `model` actually spends (`gemini`, `3p`,
 * or a model-specific group such as `gemini-argon-wtu`). A spent `3p-weekly` bucket refuses third-party
 * models only and never blocks or marks near-limit a `gemini-*` model.
 */
function antigravityModelFigures(
  figures: AccountFigures,
  model: string,
  now: Date,
): { figures: AccountFigures } | { reason: string } {
  const buckets = figures.buckets;
  if (!buckets?.length) return { figures };
  const reading = antigravityModelQuota(buckets, model, now);
  if (reading.quota && reading.quota.utilization >= ENGINE_QUOTA_LIMIT) {
    const owner = antigravityGroupLabel(reading.quota.group, reading.quota.groupName);
    return { reason: `${owner} ${reading.quota.window} quota is at ${reading.quota.utilization}% on this account` };
  }
  return {
    figures: {
      ...figures,
      quota: reading.quota ? { utilization: reading.quota.utilization, window: reading.quota.window } : null,
      quotaUnknown: !reading.matched,
      nearLimit: reading.nearLimit,
      expiresAt: reading.expiresAt,
      expiryWindowMins: reading.expiryWindowMins,
    },
  };
}

/**
 * When no model is named (e.g. an empty catalog or unset default on Antigravity), refuse the account
 * only if every bucket group it reports is at ENGINE_QUOTA_LIMIT; if any group still has room, keep it.
 */
function antigravityAllGroupsRefusal(buckets: readonly PlanUsageBucket[], now: Date): string | null {
  const groups = new Map<string, PlanUsageBucket[]>();
  for (const bucket of buckets) {
    const id = bucket.id.toLowerCase();
    const suffix = `-${bucket.window.toLowerCase()}`;
    const group = id.endsWith(suffix) ? id.slice(0, -suffix.length) : id;
    const list = groups.get(group);
    if (list) list.push(bucket);
    else groups.set(group, [bucket]);
  }
  if (groups.size === 0) return null;
  const reasons: string[] = [];
  for (const list of groups.values()) {
    const reading = antigravityModelQuota(list, null, now);
    if (!reading.quota || reading.quota.utilization < ENGINE_QUOTA_LIMIT) return null;
    const owner = antigravityGroupLabel(reading.quota.group, reading.quota.groupName);
    reasons.push(`${owner} ${reading.quota.window} quota is at ${reading.quota.utilization}% on this account`);
  }
  return [...new Set(reasons)].join('; ');
}

/**
 * Whether `model` runs on what `verdict` judged, and on which account's figures: on one account, unless its own
 * window (modelWindowRefusal; `windows` false skips Claude's Opus/Fable window as an untiered default model always
 * has — Antigravity's model-group buckets always apply), or its health rules the model out; of several, the first in
 * accountsVerdict's order that neither rules out, so that Fable spent on one account runs on the next. Otherwise why,
 * naming each account, with the health entry when that alone is why.
 */
function rowAccount(
  verdict: Exclude<EngineVerdict, { reason: string }>,
  engine: string,
  model: string,
  windows = true,
  now: Date = new Date(),
): { figures: AccountFigures; account?: RowAccount } | { reason: string; health?: RoutingHealthEntry } {
  const resolve = (figures: AccountFigures): { figures: AccountFigures } | { reason: string; health?: RoutingHealthEntry } => {
    if (figures.offeredModels && !figures.offeredModels.includes(model)) {
      return { reason: 'The account plan does not include this model' };
    }
    const windowOut = windows ? modelWindowRefusal(figures, engine, model) : null;
    if (windowOut) return { reason: windowOut };
    const scoped = engine === AgentProvider.ANTIGRAVITY && figures.buckets?.length
      ? antigravityModelFigures(figures, model, now)
      : { figures };
    if ('reason' in scoped) return scoped;
    const out = scoped.figures.modelHealth.get(model);
    return out ? { reason: healthLine(out, engine), health: out } : scoped;
  };
  if (!verdict.accounts) return resolve(verdict);
  const skipped: string[] = [];
  const healthOuts: RoutingHealthEntry[] = [];
  for (const a of verdict.accounts) {
    const res = resolve(a);
    if (!('reason' in res)) return { figures: res.figures, account: { id: a.id, label: a.label, skipped, passedOver: verdict.passedOver ?? [] } };
    skipped.push(`${a.label}: ${res.reason}`);
    if (res.health) healthOuts.push(res.health);
  }
  const health = healthOuts.length === verdict.accounts.length ? healthOuts.reduce((x, y) => (y.until < x.until ? y : x)) : undefined;
  return { reason: skipped.join('; '), ...(health ? { health } : {}) };
}

/** What the reasons say of a row's account when it runs on one of several: which, and why not the ones ahead of it. */
function accountLines(account: RowAccount): string[] {
  return [
    `Runs on Claude account ${account.label}${account.skipped.length ? `, not ${account.skipped.join('; ')}` : ''}`,
    ...(account.passedOver.length ? [`Claude accounts passed over: ${account.passedOver.join('; ')}`] : []),
  ];
}

/**
 * The Claude accounts a SubAgent whose `model` failed on one account may move to, best first (§4.3): the provider's
 * accounts that can run now (accountsVerdict) and can run this model (rowAccount), less the ones already tried. The
 * tried ones are named by the caller from the run's attempts, since health for the attempt that just failed is only
 * written after the move. Empty for a provider with one account or a pinned one (its route lists no accounts), and
 * for any engine but Claude's own sign-in. `trial` is the account's due trial, which the move claims before it runs.
 */
export function nextSubagentAccounts(
  input: SubagentRoutingInput,
  on: { provider: string; engine: string; model: string },
  tried: readonly string[],
): Array<{ id: string; label: string; trial: RoutingHealthEntry | null }> {
  const provider = input.providers.find((p) => p.slug === on.provider);
  if (!provider?.accounts?.length || provider.credential.kind !== 'login') return [];
  const verdict = accountsVerdict(provider.accounts, on.engine, input.runnerLabel ?? "the parent's runner");
  if ('reason' in verdict || !verdict.accounts) return [];
  const left = { ...verdict, accounts: verdict.accounts.filter((a) => !tried.includes(a.id)) };
  if (left.accounts.length === 0) return [];
  const next: Array<{ id: string; label: string; trial: RoutingHealthEntry | null }> = [];
  const now = new Date(input.now ?? Date.now());
  for (;;) {
    const row = rowAccount(left, on.engine, on.model, true, now);
    if ('reason' in row || !row.account) break;
    const { id, label } = row.account;
    next.push({ id, label, trial: row.figures.trial });
    left.accounts = left.accounts.filter((a) => a.id !== id);
    if (left.accounts.length === 0) break;
  }
  return next;
}

function engineVerdict(input: SubagentRoutingInput, provider: SubagentProvider, engine: string): EngineVerdict {
  const where = input.runnerLabel ?? "the parent's runner";
  const report = input.engines?.[engine];
  // A runner that reported nothing is not judged on it; one that reported others lacks this one.
  if (input.engines && !report?.installed) return { reason: `${engine} is not installed on ${where}` };
  // Only Claude Code is gated, and only on a credential that talks to Anthropic: a sign-in, a pool or a key (§8, ⑥).
  if (engine === AgentProvider.CLAUDE && report?.regionBlocked && credentialIsAnthropicBound(provider.credential)) {
    return { reason: `${engine} can’t use Anthropic on ${where}` };
  }
  // Several accounts of Claude's own sign-in: each judged on its own, the runner's word on the one it would use aside.
  if (provider.accounts?.length && provider.credential.kind === 'login') return accountsVerdict(provider.accounts, engine, where);
  if (provider.pool) {
    // A pool runs on its members' own credentials, not the runner's sign-in: its best member decides.
    const best = bestPoolMember(provider.pool.members);
    if ('reason' in best) {
      return best.health ? { reason: best.reason, health: best.health } : { reason: best.reason };
    }
    const figures = (m: SubagentPoolMember): AccountFigures => ({
      quota: m.quota, quotaUnknown: m.unreadable === true,
      expiresAt: m.expiresAt ?? null, expiryWindowMins: m.expiryWindowMins ?? null, nearLimit: m.nearLimit === true,
      opusUtilization: m.opusUtilization ?? null, fableUtilization: m.fableUtilization ?? null,
      authUnknown: false,
      ...(m.offeredModels ? { offeredModels: m.offeredModels } : {}),
      ...healthStanding(m.health),
    });
    // Each model row takes the first member, best first, whose own Fable or Opus window allows it (rowAccount); a
    // member's label is its id, and the pool's row names it as poolMember rather than as a Claude account.
    const accounts = best.ordered.map((m): AccountVerdict => ({ ...figures(m), id: m.label, label: m.label, primary: false }));
    return { ...figures(best.member), poolMember: best.member.label, accounts, passedOver: [] };
  }
  const quota = provider.account?.quota;
  // What account health says of the account, after the owner's pause and the endpoint's refusal (§7.1): on a
  // subscription and, closing G8, on a metered key.
  const removal = accountRemoval(provider.account?.health);
  const healthOut = removal ? { reason: healthLine(removal, engine), health: removal } : null;
  const standing = healthStanding(provider.account?.health);
  if (provider.billing === 'subscription') {
    // The runner reports on its own sign-in: a subscription key runs on its own token, whatever that says.
    if (report?.signedOut && provider.credential.kind === 'login') {
      // A workspace pinned to a signed-out account is refused, never moved: it names the account that would run.
      const pin = report.pinnedSignedOut;
      return pin
        ? { reason: `This workspace is pinned to ${pin.account}, which is signed out on ${where}. ${pin.alternative} is signed in there; choose it for the workspace.` }
        : { reason: report.noneOfTheirs
          ? askerNotSignedInText(engine, where)
          : `${engine} is signed out on ${where}` };
    }
    if (quota && quota.utilization >= ENGINE_QUOTA_LIMIT) {
      return { reason: `The account is at ${quota.utilization}% of its ${quota.window} quota` };
    }
    if (provider.account?.paused) return { reason: 'The account is paused' };
    if (provider.account?.refused) return { reason: "The endpoint refused the account's key" };
    if (healthOut) return healthOut;
    // No reading of its quota (nothing reported for it, or none read at all): it runs, after those whose headroom is known.
    return {
      quota, quotaUnknown: !provider.account || provider.account.unreadable === true,
      expiresAt: provider.account?.expiresAt ?? null, expiryWindowMins: provider.account?.expiryWindowMins ?? null,
      nearLimit: provider.account?.nearLimit === true,
      opusUtilization: provider.account?.opusUtilization ?? null,
      fableUtilization: provider.account?.fableUtilization ?? null,
      ...(provider.account?.buckets?.length ? { buckets: provider.account.buckets } : {}),
      authUnknown: provider.credential.kind === 'login' && report?.authUnknown === true,
      ...standing,
    };
  }
  if (healthOut) return healthOut;
  return {
    quota, quotaUnknown: false, expiresAt: null, expiryWindowMins: null, nearLimit: false, opusUtilization: null,
    fableUtilization: null, authUnknown: false, ...standing,
  };
}

/**
 * Why `model` cannot run on the account `verdict` judged, by the weekly window Opus and Fable each have of their own
 * on a Claude account: at the limit that model is not run there, and the rest still are. Null when it can.
 */
export function modelWindowRefusal(
  verdict: { opusUtilization: number | null; fableUtilization: number | null }, engine: string, model: string,
): string | null {
  if (engine !== AgentProvider.CLAUDE) return null;
  for (const [prefix, name, utilization] of [
    ['claude-opus-', 'Opus', verdict.opusUtilization], ['claude-fable-', 'Fable', verdict.fableUtilization],
  ] as const) {
    if (model.startsWith(prefix) && utilization !== null && utilization >= ENGINE_QUOTA_LIMIT) {
      return `${name}'s weekly quota is at ${utilization}% on this account`;
    }
  }
  return null;
}

/**
 * Why a provider on one engine cannot run a SubAgent on the runner `engines` reports (§4.2 filters 1 to 4), or null
 * when it can — or when the owner has no such provider, which only building its run can tell. What a remote
 * SubAgent asks of its target workspace's default engine before running on it (§10.3).
 */
export function subagentCandidateRefusal(
  input: SubagentRoutingInput,
  providerSlug: string,
  engine: string,
  model?: string | null,
): string | null {
  const provider = input.providers.find((entry) => entry.slug === providerSlug);
  if (!provider) return null;
  const refused = providerRefusal(input, provider);
  if (refused) return refused;
  const verdict = engineVerdict(input, provider, engine);
  if ('reason' in verdict) return verdict.reason;
  if (engine === AgentProvider.ANTIGRAVITY && verdict.buckets?.length) {
    const now = new Date(input.now ?? Date.now());
    const target = model?.trim() || input.runtimeDefaultModels?.[AgentProvider.ANTIGRAVITY] || null;
    if (target) {
      const at = rowAccount(verdict, engine, target, true, now);
      return 'reason' in at ? at.reason : null;
    }
    return antigravityAllGroupsRefusal(verdict.buckets, now);
  }
  return null;
}

/** The kinds of failure account health keeps for an account, or a model on it, that is out of quota or at capacity. */
const QUOTA_KINDS: ReadonlySet<string> = new Set([RunFailureKind.USAGE_LIMIT, RunFailureKind.CAPACITY]);

/**
 * Whether a quota or a model's capacity is what keeps the account's own providers from running: the one thing on which work
 * may go on on Orbit models, where an owner allows it (docs/orbit-models-design.md §7). Of any of them, for any model, at the
 * share of a window at which the router passes an account over; or, with `run`, of the one a run with no route would start on,
 * which takes every account it could run on and a window that is spent, since such a run starts on it until then. A model
 * that is not known (null) has no window of its own there.
 */
export function quotaRanOut(input: SubagentRoutingInput, run?: { provider: string; model: string | null }): boolean {
  const limit = run ? 100 : ENGINE_QUOTA_LIMIT;
  const model = run?.model ?? null;
  const of = (mine: (model: string) => boolean) => !run || (model !== null && mine(model));
  const now = new Date(input.now ?? Date.now());
  const spent = (a: NonNullable<SubagentProvider['account']>): boolean => [
    a.quota?.utilization,
    of((m) => m.startsWith('claude-opus-')) ? a.opusUtilization : null,
    of((m) => m.startsWith('claude-fable-')) ? a.fableUtilization : null,
    a.buckets?.length && of(() => true) ? antigravityModelQuota(a.buckets, model, now).quota?.utilization : null,
  ].some((utilization) => utilization != null && utilization >= limit)
    || (a.health ?? []).some((entry) => HEALTH_REMOVES.has(entry.state) && QUOTA_KINDS.has(entry.kind)
      && (!entry.model || of((m) => m === entry.model)));
  return input.providers.some((provider) => {
    if (run ? provider.slug !== run.provider : providerRefusal(input, provider)) return false;
    // A sign-in that is not there ran out of nothing, whatever its last reading says.
    if (provider.credential.kind === 'login' && !provider.engines.some(({ engine }) => {
      const report = input.engines?.[engine];
      return !input.engines || (report?.installed && !report.signedOut && !report.regionBlocked);
    })) return false;
    const accounts = provider.accounts ?? provider.pool?.members ?? (provider.account ? [provider.account] : []);
    const out = accounts.filter(spent);
    return out.length > 0 && (!run || accounts.every((a) => out.includes(a) || a.paused || a.refused || accountRemoval(a.health) !== null
      || ('signedOut' in a && a.signedOut === true)));
  });
}

/** Whether a provider's engine lists a model: its own model space, else the runner-reported catalogue. */
function offersModel(input: SubagentRoutingInput, engine: SubagentProviderEngine, model: string): boolean {
  return engine.models
    ? engine.models.some((entry) => entry.model === model)
    : engineCatalog(input, engine).some((entry) => entry.value === model);
}

/** One provider × engine as the runner `engines` reports on stands toward it (§4.2 filters 1 to 4). */
export interface SubagentPairVerdict {
  provider: string;
  engine: string;
  /** Why it cannot run there; absent when it can. */
  reason?: string;
  /** Every model it lists, tier or no tier: its own model space, else the runner-reported catalogue. */
  models: string[];
  /** Catalog models on a usable pair that are currently refused (e.g. for quota or model health). */
  withheld?: Array<{ model: string; reason: string }>;
}

/**
 * Every provider × engine of `input`, in the owner's order, with why it cannot run on the runner `engines` reports
 * (§4.2 filters 1 to 4, through providerRefusal and engineVerdict) and the models it lists. What
 * subagentRunnableModels keeps the usable ones of, and what provider_list's workspace view shows whole.
 */
export function subagentPairVerdicts(input: SubagentRoutingInput): SubagentPairVerdict[] {
  const out: SubagentPairVerdict[] = [];
  const now = new Date(input.now ?? Date.now());
  for (const provider of input.providers) {
    const refused = providerRefusal(input, provider);
    for (const engine of provider.engines) {
      const verdict = refused ? { reason: refused } : engineVerdict(input, provider, engine.engine);
      const models = [...new Set(engine.models
        ? engine.models.map((entry) => entry.model)
        : engineCatalog(input, engine).map((entry) => entry.value))];
      if ('reason' in verdict) {
        out.push({ provider: provider.slug, engine: engine.engine, reason: verdict.reason, models });
        continue;
      }
      // Antigravity quotas are per model group (gemini vs 3p vs model-own): keep models whose group
      // still has room, surface withheld models with their reason, and refuse the pair only when every
      // listed model (or every group) is at the limit.
      if (engine.engine === AgentProvider.ANTIGRAVITY && verdict.buckets?.length) {
        if (models.length > 0) {
          const usable: string[] = [];
          const withheld: Array<{ model: string; reason: string }> = [];
          for (const model of models) {
            const at = rowAccount(verdict, engine.engine, model, true, now);
            if ('reason' in at) withheld.push({ model, reason: at.reason });
            else usable.push(model);
          }
          if (usable.length === 0) {
            const reasons = withheld.map((entry) => entry.reason);
            out.push({ provider: provider.slug, engine: engine.engine, reason: [...new Set(reasons)].join('; '), models });
          } else {
            out.push({
              provider: provider.slug,
              engine: engine.engine,
              models: usable,
              ...(withheld.length > 0 ? { withheld } : {}),
            });
          }
          continue;
        }
        const allOut = antigravityAllGroupsRefusal(verdict.buckets, now);
        if (allOut) {
          out.push({ provider: provider.slug, engine: engine.engine, reason: allOut, models });
          continue;
        }
      }
      out.push({ provider: provider.slug, engine: engine.engine, models });
    }
  }
  return out;
}

/**
 * What the runner `engines` reports on can run, by provider and engine: every model each usable provider × engine
 * lists (§4.2 filters 1 to 4; tiers do not matter, since a named model needs none). What a refused named model on
 * a remote SubAgent lists (§10.3).
 */
export function subagentRunnableModels(input: SubagentRoutingInput): Array<{ provider: string; engine: string; models: string[] }> {
  return subagentPairVerdicts(input)
    .filter((pair) => pair.reason === undefined && pair.models.length > 0)
    .map(({ provider, engine, models }) => ({ provider, engine, models }));
}

/**
 * Route one SubAgent (docs/subagent-design.md §4.1, §4.2). Pure: no I/O, every decision depends only on
 * the snapshot passed in. The tier is the first of: the caller's model, the definition's model or
 * `inherit` (neither routed), the caller's size, the definition's size, the type's default — which alone
 * Optimize For raises. The pool is every provider × engine × tier row, less what the owner blocked, what is
 * out of scope, engines the parent's runner lacks or cannot sign in to, accounts at ENGINE_QUOTA_LIMIT or
 * paused, and models without a tier; each removal is recorded with its reason.
 */
export function routeSubagent(input: SubagentRoutingInput): SubagentRoutingDecision {
  const mode = input.optimizeFor;
  const base = {
    optimizeFor: mode, candidates: [] as SubagentRemovedCandidate[], fallbacks: [] as SubagentFallback[],
    policyVersion: SUBAGENT_ROUTING_POLICY_VERSION,
  };
  const parentPick = { engine: input.parent.engine, provider: input.parent.provider, model: input.parent.model, effort: input.parent.effort };

  const now = new Date(input.now ?? Date.now());
  // Rows 1 and 2: a named model is used as named, at its engine's default effort, on every provider × engine that
  // lists it and can run on this runner (§4.2 filters 1 to 4), in the owner's order: the first is the pick, the
  // rest its fallbacks; never another model.
  const offersOf = (model: string) => {
    const removed: SubagentRemovedCandidate[] = [];
    const offers: SubagentFallback[] = [];
    // What the reasons say of each offer's account, when it runs on one of several (accountLines).
    const accountNotes: string[][] = [];
    for (const provider of input.providers) {
      const listing = provider.engines.filter((engine) => offersModel(input, engine, model));
      if (listing.length === 0) continue;
      const refused = providerRefusal(input, provider);
      if (refused) {
        removed.push({ provider: provider.slug, engine: null, model, effort: null, reason: refused });
        continue;
      }
      for (const engine of listing) {
        const verdict = engineVerdict(input, provider, engine.engine);
        // Its own Opus or Fable window, Antigravity's model-group bucket, and its health of the model, on the account
        // it runs on: of several, the first that can run it (rowAccount).
        const at = 'reason' in verdict ? verdict : rowAccount(verdict, engine.engine, model, true, now);
        if ('reason' in at) {
          removed.push({ provider: provider.slug, engine: engine.engine, model, effort: null, reason: at.reason,
            ...(at.health ? { health: at.health } : {}) });
        } else {
          const { figures, account } = at;
          offers.push({
            engine: engine.engine, provider: provider.slug, model, effort: null,
            ...(account ? { ...(provider.pool ? {} : { account: account.id }), note: accountNote(account.label, figures) } : {}),
            ...(figures.trial ? { trial: figures.trial } : {}),
          });
          accountNotes.push(account ? accountLines(account) : []);
        }
      }
    }
    return { removed, offers, accountNotes };
  };
  const { caller, definition } = input;
  if (caller.model) {
    const model = caller.model;
    const { removed, offers, accountNotes } = offersOf(model);
    const [pick, ...rest] = offers;
    const where = input.runnerLabel ?? "the parent's runner";
    // Nobody lists it at all: off the remote path, the parent's own provider runs it as named, as it always has.
    if (!pick && removed.length === 0 && !input.strictNamedModel) {
      return {
        ...base, level: null, tierSource: 'named-model', tierNote: 'Model named by the caller', ...parentPick, model,
        reasons: [`Model named by the caller: ${model}`,
          `No enabled provider lists ${model} — kept on the parent's ${input.parent.provider} (${input.parent.engine})`],
      };
    }
    return {
      ...base, level: null, tierSource: 'named-model', tierNote: 'Model named by the caller', candidates: removed,
      ...(pick ?? { engine: null, provider: null, model: null, effort: null }),
      fallbacks: rest,
      reasons: [
        `Model named by the caller: ${model}`,
        ...(pick ? accountNotes[0] : [`No usable provider on ${where} offers ${model}`]),
      ],
    };
  }
  const definitionModel = definition.model?.trim() || null;
  const autoNotes: string[] = [];
  if (definitionModel === 'inherit') {
    return { ...base, level: null, tierSource: 'definition-model', tierNote: `Model set by ${input.definitionName}: inherit`, ...parentPick,
      reasons: [`Model set by ${input.definitionName}: inherit, the parent's ${input.parent.model}`] };
  }
  if (definitionModel && definitionModel !== 'auto') {
    const { removed, offers, accountNotes } = offersOf(definitionModel);
    const [found, ...rest] = offers;
    if (found) {
      return { ...base, level: null, tierSource: 'definition-model', tierNote: `Model set by ${input.definitionName}`, ...found,
        candidates: removed, fallbacks: rest, reasons: [`Model set by ${input.definitionName}: ${definitionModel}`, ...accountNotes[0]] };
    }
    autoNotes.push(removed.length > 0
      ? `${input.definitionName} names ${definitionModel}, which no usable provider can run — routed as auto`
      : `${input.definitionName} names ${definitionModel}, which no enabled provider lists — routed as auto`);
  }
  if (input.smartSelection === false) {
    return { ...base, level: null, tierSource: 'not-routed', tierNote: 'Route by tier is off', ...parentPick,
      reasons: [...autoNotes, `Route by tier is off: runs on the parent's ${input.parent.model}`] };
  }

  // Rows 3 to 5: the tier.
  let level: ModelRoutingLevel;
  let tierSource: SubagentTierSource;
  let tierNote: string;
  const reasons: string[] = [...autoNotes];
  if (caller.size) {
    level = caller.size;
    tierSource = 'size';
    tierNote = `Tier ${level}, set by the caller`;
    reasons.push(`${tierNote}${caller.sizeReason ? `: ${caller.sizeReason}` : ''}`);
  } else if (definition.size) {
    level = definition.size;
    tierSource = 'definition-size';
    tierNote = `Tier ${level}, set by ${input.definitionName}`;
    reasons.push(tierNote);
  } else {
    level = input.type === 'explore' ? 'S' : 'M';
    tierSource = 'type-default';
    tierNote = `Tier ${level}: default for ${input.type}`;
    reasons.push(tierNote);
    const floor = mode === 'balance' ? 'M' : mode === 'intelligence' ? 'L' : null;
    if (floor && levelIndex(level) < levelIndex(floor)) {
      level = floor;
      tierNote = `Tier ${floor}: ${OPTIMIZE_LABEL[mode]} minimum`;
      reasons.push(`Tier ${floor}: ${OPTIMIZE_LABEL[mode]} minimum for a SubAgent without a size`);
    }
  }

  // The pool (§4.2): every provider × engine that can run, each removal with its reason. The asked tier comes first,
  // then the tiers above it, then each untiered engine's default model, then the tier one below; a row further down
  // is removed.
  const removed: SubagentRemovedCandidate[] = [];
  const drop = (provider: string, engine: string | null, model: string | null, effort: string | null, reason: string,
    health?: RoutingHealthEntry, below?: ModelRoutingLevel) =>
    removed.push({ provider, engine, model, effort, reason, ...(health ? { health } : {}), ...(below ? { below } : {}) });
  const pool: SubagentCandidate[] = [];
  input.providers.forEach((provider, providerIndex) => {
    const slug = provider.slug;
    const refused = providerRefusal(input, provider);
    if (refused) return drop(slug, null, null, null, refused);
    provider.engines.forEach((spec, engineIndex) => {
      const { engine } = spec;
      const verdict = engineVerdict(input, provider, engine);
      if ('reason' in verdict) return drop(slug, engine, null, null, verdict.reason, verdict.health);
      const { poolMember } = verdict;
      // The account each row runs on, and whether it can: Fable at its limit is not run there, and Opus takes its tier
      // — unless another of several accounts can run it (rowAccount).
      const standing = (row: SubagentModelRow, windows = true) => rowAccount(verdict, engine, row.model, windows, now);
      // A benched row gives no candidate (docs/model-tier-adaptive-design.md §4.6). Its rows go first, so that the
      // model does not come back as the untiered default of an engine it was the only tiered model of.
      const every = subagentEngineRows(spec, input);
      for (const row of every) if (row.benched) drop(slug, engine, row.model, row.effort, row.benched);
      const rows = every.filter((row) => !row.benched);
      // Where a row's tier came from (step 1, §4.2): the owner's, or a rule's or a preset's.
      const origin = (row: SubagentModelRow): SubagentTierOrigin => {
        if (spec.models) return row.source === 'owner' ? 'owner' : 'rule';
        return row.level && input.builtinModelTiers?.[engine]?.[row.model] === row.level ? 'owner' : 'rule';
      };
      // A sign-in's account, not a pool's member nor a key's: the one account dispatch would spend (docs/model-routing-design.md §6.1).
      const paceAccount = input.readPace && !provider.pool && provider.credential.kind === 'login' ? provider.account : null;
      const join = (
        row: SubagentModelRow, ceiling: ModelRoutingLevel, fit: SubagentFit, distance: number,
        { figures, account }: { figures: AccountFigures; account?: RowAccount },
      ) => {
        const pace = paceAccount ? paceReadingOf(paceAccount, engine, row.model, input.now) : null;
        const { quota, quotaUnknown, expiresAt, expiryWindowMins, nearLimit, suspect, authUnknown, trial } = figures;
        // A pool's row runs on the member rowAccount chose, which the Why line names as the pool's account.
        const member = provider.pool && account ? account.label : poolMember;
        pool.push({
          ...row, provider, providerIndex, engine, engineIndex, rowIndex: Math.max(rows.indexOf(row), 0), origin: origin(row),
          ceiling, quota, quotaUnknown, expiresAt, expiryWindowMins, nearLimit, ...(member ? { poolMember: member } : {}),
          ...(account && !provider.pool ? { account } : {}), fit, distance, suspect, authUnknown, trial, ...(pace ? { pace } : {}),
        });
      };
      // A model's own health entry removes that model's rows only, as the Opus window does; the rest of the account
      // stays (§7.1). For a model whose row serves several tiers, that is each of them.
      if (!rows.some((row) => row.level)) {
        // No tiers at all: its default model runs, untiered; the rest of what it lists is reachable by name.
        // A list of the provider's own is its model space, even empty; only an engine on its catalogue reads the runner's.
        const listed = every.length > 0 || spec.models ? rows : engineCatalog(input, spec)
          .map((row) => ({ model: row.value, effort: null, level: null, outputPricePerMTok: spec.prices?.[row.value] ?? null }));
        if (listed.length === 0) {
          // Nothing listed at all; when every listed model is benched, each has its own line already.
          if (every.length === 0) drop(slug, engine, null, null, `No models listed for ${engine}`);
          return;
        }
        // The runner's default for the engine, else the provider's own, each only if it is listed; else the first listed.
        const listedAs = (model: string | null | undefined) => (model ? listed.find((row) => row.model === model) : undefined);
        const chosen = listedAs(input.runtimeDefaultModels?.[engine as AgentProvider]) ?? listedAs(spec.defaultModel) ?? listed[0];
        const at = standing(chosen, false);
        if ('reason' in at) drop(slug, engine, chosen.model, chosen.effort, at.reason, at.health);
        else join(chosen, level, 'untiered', 0, at);
        for (const row of listed) if (row !== chosen) drop(slug, engine, row.model, row.effort, `The model has no tier; ${slug} runs ${chosen.model}`);
        return;
      }
      const ceilings = new Map<string, ModelRoutingLevel>();
      for (const row of rows) {
        if (!row.level) continue;
        const prior = ceilings.get(row.model);
        if (!prior || levelIndex(row.level) > levelIndex(prior)) ceilings.set(row.model, row.level);
      }
      for (const row of rows) {
        if (!row.level) {
          drop(slug, engine, row.model, row.effort, 'The model has no tier');
          continue;
        }
        const away = levelIndex(row.level) - levelIndex(level);
        const at = standing(row);
        if (away < -1) {
          // Its tier is recorded when nothing else rules the row out: the nearest tier that can run.
          drop(slug, engine, row.model, row.effort, SUBAGENT_BELOW_REASON, undefined, 'reason' in at ? undefined : row.level);
          continue;
        }
        if ('reason' in at) {
          drop(slug, engine, row.model, row.effort, at.reason, at.health);
          continue;
        }
        join(row, ceilings.get(row.model)!, away === 0 ? 'exact' : away > 0 ? 'higher' : 'lower', Math.abs(away), at);
      }
    });
  });

  const decision = { ...base, level, tierSource, tierNote, candidates: removed };
  if (pool.length === 0) {
    const below = subagentBelowLine(level, removed);
    return { ...decision, engine: null, provider: null, model: null, effort: null,
      reasons: [...reasons, ...(below ? [below] : []), 'No provider can run a SubAgent: the SubAgent is refused with NO_SUBAGENT_PROVIDER'] };
  }
  // Cost, and a task run in every mode, rank every candidate together; Intelligence and Balance choose the model, then
  // the account (§4.2, owner 2026-11-22).
  const together = mode === 'cost' || input.rankTogether === true;
  const twoStep = together ? null : modelFirstOrder(mode as 'balance' | 'intelligence', pool, input.now);
  const [best, ...rest] = twoStep ? twoStep.ordered : [...pool].sort((a, b) => compareTogether(mode, a, b, input.readStanding));
  const away = subagentFitLine(level, { level: best.level, model: best.model, provider: best.provider.slug, engine: best.engine });
  if (away) reasons.push(away);
  reasons.push(twoStep ? modelFirstLine(mode, twoStep.models, twoStep.reason) : pickLine(mode, best));
  if (best.account) reasons.push(...accountLines(best.account));
  // An account whose block ran out ranks as healthy so that its trial happens (§7.2): the run says it is that trial.
  if (best.trial) reasons.push(`Trying ${best.provider.slug} again: it last refused a run at ${minuteOf(best.trial.last)}`);
  const priceless = new Set(pool
    .filter((c) => best.provider.billing === 'key' && c.fit === best.fit && c.provider.billing === 'key' && c.outputPricePerMTok == null)
    .map((c) => `No price known for ${c.model} on ${c.provider.slug}; ordered after priced keys`));
  reasons.push(...priceless);
  const exact = pool.filter((c) => c.fit === 'exact').length;
  if (pool.length > 1) {
    const others = pool.length - exact;
    reasons.push(`${exact} candidate${exact === 1 ? '' : 's'} in tier ${level}${others ? `, ${others} more in other tiers or untiered` : ''}; ties go by the owner's provider order`);
  }
  if (removed.length > 0) reasons.push(`${removed.length} candidate${removed.length === 1 ? '' : 's'} removed, each with its reason`);
  const fallbacks = rest.map((c) => ({
    engine: c.engine, provider: c.provider.slug, model: c.model, effort: c.effort, ...(c.account ? { account: c.account.id } : {}),
    note: candidateNote(c), level: c.level,
    ...(c.trial ? { trial: c.trial } : {}), ...(c.suspect ? { suspect: true } : {}),
    ...(c.authUnknown ? { authUnknown: true } : {}), ...(c.pace ? { pace: c.pace } : {}),
  }));
  const shownWorse = input.readStanding ? pool.flatMap((c) => (c.worse
    ? [{ engine: c.engine, provider: c.provider.slug, model: c.model, effort: c.effort, level: c.level, worse: c.worse }]
    : [])) : [];
  return {
    ...decision, engine: best.engine, provider: best.provider.slug, model: best.model, effort: best.effort,
    ...(best.account ? { account: best.account.id } : {}),
    note: candidateNote(best), pickLevel: best.level, reasons, fallbacks,
    ...(shownWorse.length ? { shownWorse } : {}),
    ...(best.trial ? { trial: best.trial } : {}), ...(best.suspect ? { suspect: true } : {}),
    ...(best.authUnknown ? { authUnknown: true } : {}),
    ...(best.pace ? { pace: best.pace } : {}),
  };
}
