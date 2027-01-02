import {
  AgentProvider,
  ALL_ENGINES,
  credentialIsAnthropicBound,
  ENGINE_CLI_NAMES,
  isAccountEngine,
  PROVIDER_PRESETS,
  t as englishT,
  withEnginePlanUsage,
  type AnthropicBoundCredential,
  type createTranslator,
  type ProviderBrand,
} from '@orbit/shared';
import type {
  PlanUsage,
  RunnerAntigravityState,
  RunnerEngineHealth,
  RunnerModelCatalog,
  RunnerRegionView,
  RuntimeDefaultModels,
} from '@orbit/shared';
import type { CodexLogin } from './codexLogin';
import { CURSOR_KEY_PRESET, cursorRunnerState, cursorStateLabel, type CursorRunnerFacts } from './cursorRuntime';
import { DSH_CONNECT_HREF, DSH_PRESET_SLUG, dshRunnerState, type DshRunnerFacts } from './dshRuntime';
import { accountNameOf, accountPlanUsage, runsOnEnvKey } from './engineAccounts';
import { encodeId } from './idCodec';
import { windowName } from './modelPickerCopy';
import { webShowsEngine } from './runnerEngines';
import { bindingPlanUsageRow, currentPlanUsageRows, cursorUsageLimit, modelPlanUsage } from './planUsage';
import type { SharedPool } from './sharedPools';
import {
  defaultModelFor,
  isLoginProvider,
  modelOptionsFor,
  noModelsKey,
  ORBIT_MODELS_PROVIDER,
  providerEngines,
  type ConfiguredProvider,
} from './workspaceDefaults';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** What a key with no model says wherever a model would be named (docs/mocks/provider-key-no-models). */
export const NO_MODELS_CONFIGURED = englishT('settings.providersNoModelsConfigured');

/** Where a key gets its models: its own page in Settings, addressed by its slug — the pickers' rows
 *  carry no id (GET /providers keeps it out), and the key page reads either. */
export const keySettingsHref = (row: Pick<ConfiguredProvider, 'slug'>): string =>
  `/settings/providers/keys/${encodeURIComponent(row.slug)}`;

/**
 * What the pickers offer, engine first: the New Session hero lists the engines — the CLIs a session
 * runs on, fixed for its life — and the composer's Provider menu lists the credentials the session's
 * engine can run on (docs/provider-engine-contract.md §2.1): its own sign-in on the runner with that
 * machine's accounts, the account pools on it, and every key it runs — the same DeepSeek key under
 * Claude Code, DeepSeek Harness and OpenCode alike.
 *
 * The engines a runner signs into (LoginEngine in @orbit/shared). Antigravity's sign-in is offered
 * when the server confirms an environment key or a runner Google account. `opencode` has no sign-in
 * to offer, only its own configuration; `dsh` runs on DeepSeek keys alone.
 */
export const ENGINE_SLUGS = [
  AgentProvider.CLAUDE,
  AgentProvider.CODEX,
  AgentProvider.ANTIGRAVITY,
  AgentProvider.KIMI,
  AgentProvider.GROK,
] as const;

/** Where a credential comes from: the engine's own sign-in on the runner (`login`), OpenCode's own
 *  configuration there (`opencode`), an account pool, one of the user's keys, Orbit's
 *  own models (`orbit`), or the Team Cloud Machine's built-in engine choice (`team`). */
export type ProviderChoiceKind = 'login' | 'opencode' | 'pi' | 'pool' | 'key' | 'orbit' | 'team';

/** An account pool as the picker needs it: its slug, its name, and which providers it holds — and,
 *  when none of them can run, why (ProviderPool.unavailable) and the pool's id, whose page fixes it.
 *  `shared` marks a pool read as one of its people (sharedPoolAsProviderPool) — a shared pool of OpenAI
 *  keys, or somebody else's own Codex pool they were added to — which runs on Codex rather than Claude. */
export interface PoolChoiceSource {
  id: string;
  slug: string;
  label: string;
  /** What the pool holds; `login` says a member is one of its ChatGPT accounts rather than a key. */
  members: { slug: string; login?: CodexLogin }[];
  unavailable?: string | null;
  /** `codex` for a pool of one's own ChatGPT account (migration 0323); absent or `claude` otherwise. */
  engine?: string;
  /** Every engine a Codex pool of one's own runs on (ProviderPool.engines); absent: `engine` alone. */
  engines?: string[];
  shared?: SharedPool;
}

/**
 * One credential an engine can run on, as the Provider menu lists it under that engine. A key is a
 * choice under every engine that runs it; picking one never changes the engine.
 */
export interface ProviderChoice {
  /** What a session on it stores as its provider: the engine's name for its own sign-in, `opencode`
   *  for OpenCode's own configuration, the pool's or the key's slug. */
  slug: string;
  label: string;
  kind: ProviderChoiceKind;
  /** Which credential an engine's own sign-in is, in small type beside it: Antigravity's Google
   *  account or the machine's Gemini key, OpenCode's `opencode auth`. */
  labelDetail?: string;
  /** A sentence the menu shows with the row, for what picking it risks: a Codex pool under Claude Code
   *  (CODEX_POOL_ON_CLAUDE_NOTICE). */
  notice?: string;
  /** Brand mark for the tile: the vendor's gradient plus the glyph key to draw on it. */
  brand: ProviderBrand;
  /** Which PROVIDER_GLYPHS entry to draw, or undefined to fall back to the monogram. */
  glyphKey?: string;
  /** The model a session on this engine and credential runs with when nothing overrides it, already
   *  resolved to a human label — so "switching provider changes your model" is visible before the
   *  click. */
  modelLabel: string;
  /** A key that offers no model (keyHasNoModels): still pickable, but a session on it can't start
   *  until one is added at `href`, the key's page. */
  noModels?: { href: string };
  /** Why this row can't be picked, or absent when it can. Set for a credential the engine can't run
   *  on that machine — its CLI missing there, or its sign-in signed out: the row stays listed, and
   *  links to Infrastructure instead of picking, because that is where the install and the sign-in
   *  are. */
  unavailable?: string;
  /** Which engine row in Infrastructure answers `unavailable` — the engine the menu is for. Set
   *  whenever `unavailable` is about this runner. */
  fixEngine?: string;
  /** Where `unavailable` is fixed when it is not about this runner at all: an account pool none of
   *  whose accounts can run is fixed on the pool's own page. */
  fixHref?: string;
  /** `unavailable` is this runner's region: its Claude connection to Anthropic comes out where
   *  Anthropic doesn't offer Claude (docs/claude-region-check-contract.md §8). Nothing on the page
   *  fixes that, so the row offers no fix — the machine's Claude Code row (`fixEngine`) explains. */
  regionBlocked?: true;
  /** An account pool: how many accounts it holds, counted on its tile. */
  poolSize?: number;
  /** What `poolSize` counts when it is not accounts: a shared pool's keys. */
  poolUnit?: 'key';
  /** A key that is also an account in one of the user's pools. Still pickable on its own — pinning
   *  one account is a real need — but a session lands on the pool beside it first. */
  inPool?: boolean;
  /** The runner's own accounts of this engine, when it has signed in more than one: offered under
   *  the sign-in, so a session can start on another account than its workspace's. Codex, Claude,
   *  Antigravity and Kimi — the engines whose CLI keeps a login per directory (Session.codexAccount,
   *  Session.claudeAccount, Session.antigravityAccount, Session.kimiAccount). */
  accounts?: AccountChoice[];
}

/** One of the runner's accounts of an engine, as a row under that engine in the picker. */
export interface AccountChoice {
  /** `default`, or the id of a slot the runner added — what the session is created with. */
  id: string;
  label: string;
  /** Its own quota's tightest window — the one closest to its limit, which is the one that stops it
   *  — compactly: "5h 100%", "Weekly 0%"; for Antigravity the bucket with the least left, by agy's
   *  name for it: "gemini-5h 4% left". Absent when the runner reports none. "env key" for
   *  Antigravity's Default on a runner that runs it on its Gemini key, which has no quota to show. */
  quota?: string;
  /** That window is at least 90% spent — where the composer's quota pill turns orange too. */
  nearLimit?: boolean;
  /** Why it can't take a session: the CLI says it is signed out. */
  unavailable?: string;
}

/** A window's name short enough for a row beside an account's: "5h", "Weekly", "Weekly Opus" — Codex's
 *  "5h limit" and Claude's "5-hour limit" and "Weekly · all models" alike. */
export const compactWindowLabel = (label: string): string =>
  label.replace(/ limit$/, '').replace(/^5-hour$/, '5h').replace(/ · all models$/, '').replace(' · ', ' ');

// A built-in engine has no ModelProvider row, so it has no preset to inherit a look from. Borrow
// the vendor preset that ships the same mark: the engine and the BYOK provider are the same
// company, and a user who sees both should see one logo.
export const ENGINE_PRESET: Record<string, string> = {
  [AgentProvider.CLAUDE]: 'anthropic',
  [AgentProvider.CODEX]: 'openai',
  [AgentProvider.KIMI]: 'moonshot',
  // Cursor CLI wears the mark of a Cursor key, Cursor's cube (the owner's choice D3).
  [AgentProvider.CURSOR]: CURSOR_KEY_PRESET,
  // The Antigravity CLI spends the same Gemini quota a Gemini key buys, so it wears Google Gemini's mark
  // on every client (the owner's choice D2, docs/mocks/gemini-antigravity board 2, 2026-12-03).
  [AgentProvider.ANTIGRAVITY]: 'gemini',
  [AgentProvider.GROK]: 'xai',
};

// An engine with no vendor preset to borrow from, but a mark of its own: Pi's, white on Pi's official
// dark (pi.dev press kit). Its glyph is PROVIDER_GLYPHS[slug]; it is no preset, so nothing offers it as
// a provider to connect.
const ENGINE_BRAND: Record<string, ProviderBrand> = {
  [AgentProvider.PI]: { mono: 'P', from: '#111111', to: '#111111' },
};

const NEUTRAL_BRAND = (label: string): ProviderBrand => ({
  mono: (label.trim()[0] ?? '?').toUpperCase(),
  from: '#9aa0a8',
  to: '#6b7178',
});

/** The brand + glyph for any provider identity: a built-in engine, a preset-backed BYOK row, or
 *  a self-maintained custom endpoint (which gets a neutral monogram). */
export function brandForProvider(
  slug: string,
  label: string,
  presetSlug?: string | null,
): { brand: ProviderBrand; glyphKey?: string } {
  if (slug === AgentProvider.DSH && !presetSlug) presetSlug = DSH_PRESET_SLUG;
  const presetOf = (key?: string | null) => (key ? PROVIDER_PRESETS.find((p) => p.slug === key) : undefined);
  // An engine named as its own preset (a tile drawn for `antigravity`) borrows its vendor's.
  const preset = presetOf(presetSlug) ?? presetOf(ENGINE_PRESET[slug]);
  // A coding plan wears its vendor's mark.
  if (preset) return { brand: preset.brand, glyphKey: preset.planOf ?? preset.slug };
  if (ENGINE_BRAND[slug]) return { brand: ENGINE_BRAND[slug], glyphKey: slug };
  return { brand: NEUTRAL_BRAND(label) };
}

/** The label to show for the model a session on `engine` with `provider` resolves to. Falls back to
 *  the raw id when the catalogue doesn't name it; an engine that picks for itself shows the option
 *  that says so — agy's fallback named for Gemini's default (OpenCode's own models always name one). */
export function defaultModelLabel(
  engine: AgentProvider,
  provider: string,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
  runtimeDefaultModels?: RuntimeDefaultModels,
  t: TranslateFn = englishT,
): string {
  if (noModelsKey(provider, configured)) return t('settings.providersNoModelsConfigured');
  const model = defaultModelFor(engine, provider, modelCatalog, configured, runtimeDefaultModels);
  const named = modelOptionsFor(engine, provider, modelCatalog, configured).find((option) => option.value === model);
  if (named) return named.label;
  return model || t('sessions.pickerManagedByProvider');
}

/** Whether the runner reports another of the engine's accounts signed in. The engine's own `auth`
 *  is Default's sign-in; an engine that keeps accounts can run a session on one of the others while
 *  Default is signed out, so that alone is not the engine being signed out. */
function anAccountSignedIn(health?: RunnerEngineHealth): boolean {
  return !!health?.accounts?.some((account) => account.auth === 'yes');
}

/** Why an engine can't run a session on that machine, or undefined when it can. Missing outranks
 *  signed out — a CLI that isn't installed has nothing to sign into. Only the CLI's own "no"
 *  counts for auth, and only while none of its other accounts is signed in: `unknown` is an engine
 *  that wouldn't answer, which is not evidence enough to take the choice away. */
function engineBlocker(health: RunnerEngineHealth | undefined, t: TranslateFn): string | undefined {
  if (!health) return undefined;
  if (!health.installed) return t('settings.runnerEngineNotInstalled');
  if (health.auth === 'no' && !anAccountSignedIn(health)) return t('settings.poolNotSignedIn');
  return undefined;
}

/** The same question for a configured provider, which runs by borrowing an engine's CLI (a
 *  Moonshot row spawns the Kimi CLI with its key in the environment). The binary has to be there,
 *  so a missing one blocks it exactly as it blocks the engine. Sign-in doesn't apply: the pasted
 *  key is the credential, and a signed-out CLI runs this provider fine. */
function byokBlocker(health: RunnerEngineHealth | undefined, t: TranslateFn): string | undefined {
  return health && !health.installed ? t('settings.runnerEngineNotInstalled') : undefined;
}

/** Harness admission, read the way the server reads it (dshRunnerState). Its credential is the
 *  configured key itself, so there is nothing to be signed into. */
function dshBlocker(runner: DshRunnerFacts | null | undefined, t: TranslateFn): string | undefined {
  const state = dshRunnerState(runner);
  // Harness is short of the same four things Cursor CLI is, in the same words.
  return state === 'ready' ? undefined : cursorStateLabel(state, t);
}

/** Cursor CLI admission, read the way the server reads it (cursorRunnerState): the runner has to run
 *  the pinned build before any credential can — a key as much as its own sign-in — and its own sign-in
 *  has to be signed in on top. Not signed in is the CLI's own "no" for Default, as for every engine. */
function cursorBlocker(runner: CursorRunnerFacts | null | undefined, health: RunnerEngineHealth | undefined, login: boolean, t: TranslateFn): string | undefined {
  const state = cursorRunnerState(runner);
  if (state !== 'ready') return cursorStateLabel(state, t);
  return login ? engineBlocker(health, t) : undefined;
}

/** Antigravity admission uses the runner capability the server reads when dispatching. */
function antigravityBlocker(state: RunnerAntigravityState | undefined, health: RunnerEngineHealth | undefined, login: boolean, t: TranslateFn): string | undefined {
  if (state?.supported === false) return t('settings.runnerResourcesUpdate');
  if (state?.installed === false) return t('settings.runnerEngineNotInstalled');
  if (login) {
    if (health?.auth === 'no' || (state?.authSource === 'google' && !state.envKeyAvailable)) return t('settings.poolNotSignedIn');
    return engineBlocker(health, t);
  }
  return byokBlocker(health, t);
}

/** What the pickers judge an engine and its credentials by: the account's keys and pools, and the
 *  runner a session would run on. */
export interface ChoiceSources {
  teamShared?: boolean;
  /** GET /providers, with the pools read as providers too (poolsAsProviders) — where a pool's models
   *  are resolved from; `pools` says which of its entries are pools. */
  configured: ConfiguredProvider[];
  modelCatalog?: RunnerModelCatalog | null;
  runtimeDefaultModels?: RuntimeDefaultModels;
  /** The engines' health as the runner last reported it. A runner that has reported nothing claims
   *  nothing, so everything stays pickable — as does any engine missing from a partial report. */
  engineHealth?: RunnerEngineHealth[] | null;
  pools?: readonly PoolChoiceSource[];
  /** The runner's quota report, read for each of its Codex, Claude and Kimi accounts' own windows; its
   *  Antigravity accounts' travel with `engineHealth` and are read from there (withEnginePlanUsage). */
  planUsage?: PlanUsage | null;
  antigravity?: RunnerAntigravityState;
  /** Whether Antigravity's sign-in runs on the machine's Gemini key for this workspace. */
  antigravityKeyAvailable?: boolean;
  /** The runner's capabilities and engine report, as DeepSeek Harness's admission and Cursor CLI's
   *  (cursorRunnerState) read them. */
  dshRunner?: (DshRunnerFacts & CursorRunnerFacts) | null;
  /** Every runner of the account, where the page has them: whether Cursor CLI is drawn at all
   *  (webShowsEngine). Without them, the runner above decides. */
  fleet?: readonly CursorRunnerFacts[] | null;
  /** Where the runner's Claude connection last came out (`runner.region`), with the effective
   *  verdict. Blocked, its Anthropic-bound credentials can't run Claude Code there; absent or null
   *  (a runner that doesn't check), nothing is gated. */
  region?: Pick<RunnerRegionView, 'verdict'> | null;
  /** The UI language's words for the reasons and names below; English where the caller gives none. */
  t?: TranslateFn;
}

/** Why an Anthropic-bound credential can't run Claude Code on this runner, or nothing: the runner's
 *  verdict is blocked and the credential talks to Anthropic (the shared credentialIsAnthropicBound —
 *  Claude Code's own sign-in, a Claude pool, an Anthropic key). Claude only (decision ⑥), and it
 *  outranks every other reason: no install or sign-in here changes it. */
function regionBlocker(
  engine: AgentProvider,
  sources: ChoiceSources,
  credential: AnthropicBoundCredential,
): Pick<ProviderChoice, 'unavailable' | 'fixEngine' | 'regionBlocked'> | null {
  if (engine !== AgentProvider.CLAUDE || sources.region?.verdict !== 'blocked') return null;
  if (!credentialIsAnthropicBound(credential)) return null;
  return { unavailable: (sources.t ?? englishT)('settings.claudeRegionNotSupported'), fixEngine: engine, regionBlocked: true };
}

/** An engine and a provider of it — a draft's pick, or what a workspace last ran on. */
export interface EnginePick {
  engine: string | null | undefined;
  provider: string | null | undefined;
}

/** The engine an account pool runs on: Codex for a shared pool and for one of one's own ChatGPT
 *  accounts, Claude Code otherwise. */
const poolEngine = (pool: PoolChoiceSource): AgentProvider =>
  pool.shared || pool.engine === AgentProvider.CODEX ? AgentProvider.CODEX : AgentProvider.CLAUDE;

/** Whether `engine` runs on the pool: the engines the server lists for a pool of one's own, else the
 *  one it was made on. A shared pool runs on Codex alone, whatever it lists. */
const poolRunsOn = (pool: PoolChoiceSource, engine: AgentProvider): boolean =>
  !pool.shared && pool.engines ? pool.engines.includes(engine) : poolEngine(pool) === engine;

/** Said with a Codex pool of one's own listed under Claude Code, which runs on its ChatGPT account
 *  through Orbit's gateway rather than the Codex CLI. */
export const CODEX_POOL_ON_CLAUDE_NOTICE = englishT('sessions.pickerCodexPoolNotice');

/** OpenCode has no sign-in to judge, only whether it is there: Orbit installs it, so a machine without
 *  it lists it with the reason. A runner that has reported nothing claims nothing. */
const openCodeMissing = (engineHealth?: RunnerEngineHealth[] | null): boolean =>
  !!engineHealth && engineHealth.find((e) => e.engine === AgentProvider.OPENCODE)?.installed !== true;

/** PI has no Orbit-driven login, only whether the CLI is installed on the runner. */
const piMissing = (engineHealth?: RunnerEngineHealth[] | null): boolean =>
  !!engineHealth && engineHealth.find((e) => e.engine === AgentProvider.PI)?.installed !== true;

/** The runner says its own Pi configuration holds no credential (`piNoKey`): Pi would refuse every
 *  prompt of a session on it, so the row is fixed by connecting a key Pi runs on instead. */
const piNoKey = (engineHealth?: RunnerEngineHealth[] | null): boolean =>
  engineHealth?.find((e) => e.engine === AgentProvider.PI)?.piNoKey === true;

/** Where "Pi's own config — No API key" is fixed: connecting an API key, which Pi then runs on. */
export const PI_CONNECT_KEY_HREF = '/settings/providers/new';

/** What an account's sign-in is called in the menu: the one account the runner reports by its own
 *  name, else Default — the account dispatch resolves a session on the sign-in to. */
const signInLabel = (health: RunnerEngineHealth | undefined, t: TranslateFn): string =>
  health?.accounts?.length === 1 ? accountNameOf(health.accounts[0], t) : t('sessions.pickerEffortDefault');

/** The runner's accounts of an engine, when it has signed in more than one: each with its own
 *  quota's tightest window, as the composer's quota pill reads it. An account signed out on this
 *  runner is not one it can run, so it gets no row. On Antigravity the windows weighed are those a
 *  session on `model` spends (modelPlanUsage); every one when no model is named. */
export function accountChoices(
  engine: AgentProvider,
  health: RunnerEngineHealth | undefined,
  usage: PlanUsage | null | undefined,
  t: TranslateFn,
  model?: string | null,
): AccountChoice[] | undefined {
  if (!isAccountEngine(engine) || (health?.accounts?.length ?? 0) < 2) return undefined;
  return health!.accounts!.filter((account) => account.auth !== 'no' || runsOnEnvKey(health, account)).map((account): AccountChoice => {
    // Antigravity's Default on the runner's Gemini key: it runs, on the key, with no quota.
    if (runsOnEnvKey(health, account)) return { id: account.id, label: accountNameOf(account, t), quota: t('settings.accountCopyEnvKey') };
    const snapshot = accountPlanUsage(usage, engine, account.id);
    // A Cursor CLI account is spent once a turn on it met Cursor's limit, which no reading says.
    if (engine === AgentProvider.CURSOR && account.auth === 'yes' && cursorUsageLimit(snapshot)) {
      return { id: account.id, label: accountNameOf(account, t), quota: t('settings.poolStatusSpent'), nearLimit: true };
    }
    // The window that stops it: a Claude login's 5-hour window can read 0% while its weekly one is
    // spent, and the first window alone would say it has room.
    const quota = account.auth === 'yes' && snapshot ? bindingPlanUsageRow(currentPlanUsageRows(modelPlanUsage(snapshot, model))) : undefined;
    return {
      id: account.id,
      label: accountNameOf(account, t),
      ...(quota
        ? {
            // Antigravity's buckets go by agy's own names for them (gemini-5h).
            quota: quota.remaining
              ? t('sessions.pickerQuotaLeft', { window: quota.groupLabel ?? windowName(quota.label, t), percent: String(quota.percent) })
              : `${engine === AgentProvider.ANTIGRAVITY ? (quota.groupLabel ?? windowName(quota.label, t)) : windowName(compactWindowLabel(quota.label), t)} ${quota.percent}%`,
            ...(quota.nearLimit ? { nearLimit: true } : {}),
          }
        : {}),
    };
  });
}

/**
 * The credentials `engine` can run on, in the Provider menu's order: the engine's own sign-in on the
 * runner — or OpenCode's own configuration — then the account pools that run on it, then every key it
 * runs (shared providerEngines.ts, read off GET /providers' `engines`) in the order the API returned
 * them. DeepSeek Harness has no sign-in: its credentials are the user's DeepSeek keys, every one of
 * them.
 *
 * Each carries the health the runner last reported, because a choice is a claim about someone else's
 * machine. The engine's CLI not installed there, or its sign-in signed out → listed with the reason,
 * pointing at Infrastructure, where that machine gets its install or its sign-in (see `unavailable`).
 * Hiding the row instead would leave a user who pays for Kimi with no way to find out why it isn't
 * offered. A key or a pool brings its own credential, so only the CLI has to be there; a pool also
 * needs one of its accounts able to run, which the server says (`PoolChoiceSource.unavailable`).
 */
export function engineProviders(engine: AgentProvider, sources: ChoiceSources): ProviderChoice[] {
  const { configured, modelCatalog, runtimeDefaultModels, engineHealth, antigravity, dshRunner } = sources;
  const pools = sources.pools ?? [];
  const t = sources.t ?? englishT;
  const antigravityKeyAvailable = sources.antigravityKeyAvailable ?? antigravity?.envKeyAvailable ?? false;
  const health = engineHealth?.find((e) => e.engine === engine);
  const modelLabel = (provider: string) =>
    defaultModelLabel(engine, provider, modelCatalog, configured, runtimeDefaultModels, t);
  // What a credential that brings its own key needs from this runner: the engine's CLI, and for
  // Harness and agy what the server admits them on.
  const carried =
    engine === AgentProvider.DSH
      ? dshBlocker(dshRunner, t)
      : engine === AgentProvider.ANTIGRAVITY
        ? antigravityBlocker(antigravity, health, false, t)
        : engine === AgentProvider.CURSOR
          ? cursorBlocker(dshRunner, health, false, t)
          : engine === AgentProvider.OPENCODE
            ? openCodeMissing(engineHealth)
              ? t('settings.runnerEngineNotInstalled')
              : undefined
            : engine === AgentProvider.PI
              ? piMissing(engineHealth)
                ? t('settings.runnerEngineNotInstalled')
                : undefined
              : byokBlocker(health, t);

  const own: ProviderChoice[] = [];
  if (sources.teamShared) {
    // An engine request lets the server choose a team credential or queue the session until one is added.
    own.push({
      slug: engine,
      label: t('sessions.pickerAutomatic'),
      kind: 'team',
      ...brandForProvider(engine, ENGINE_CLI_NAMES[engine]),
      modelLabel: modelLabel(engine),
      ...(carried ? { unavailable: carried, fixEngine: engine } : {}),
    });
  }
  if (!sources.teamShared && isLoginProvider(engine) && (engine !== AgentProvider.ANTIGRAVITY || antigravityKeyAvailable || antigravity?.authSource === 'google')) {
    const usesGoogleAccount =
      antigravity?.authSource === 'google' && !(antigravityKeyAvailable && !antigravity.envKeyAvailable);
    const blocker =
      engine === AgentProvider.ANTIGRAVITY
        ? antigravityBlocker(antigravity, health, !antigravityKeyAvailable || usesGoogleAccount, t)
        : engine === AgentProvider.CURSOR
          ? cursorBlocker(dshRunner, health, true, t)
          : engineBlocker(health, t);
    const region = regionBlocker(engine, sources, { kind: 'login', engine });
    const accounts = blocker || region ? undefined : accountChoices(engine, health, withEnginePlanUsage(sources.planUsage, engineHealth), t);
    own.push({
      slug: engine,
      label: signInLabel(health, t),
      kind: 'login',
      ...(engine === AgentProvider.ANTIGRAVITY ? { labelDetail: t(usesGoogleAccount ? 'sessions.pickerGoogleAccount' : 'settings.accountCopyEnvKey') } : {}),
      ...brandForProvider(engine, ENGINE_CLI_NAMES[engine]),
      modelLabel: modelLabel(engine),
      ...(region ?? (blocker ? { unavailable: blocker, fixEngine: engine } : {})),
      ...(accounts ? { accounts } : {}),
    });
  }
  if (!sources.teamShared && engine === AgentProvider.OPENCODE) own.push(openCodeOwnChoice(sources));
  if (!sources.teamShared && engine === AgentProvider.PI) own.push(piOwnChoice(sources));

  // Somebody a pool's owner added runs on the pool's ChatGPT accounts first and on its keys when none
  // can (pool-credential-select.ts, 2026-10-03), so what the pool holds is what they can run on, and
  // the pool's own answer (`unavailable`, built the same way for them as for its owner) is the reason.
  const poolChoices: ProviderChoice[] = pools
    .filter((pool) => poolRunsOn(pool, engine))
    .map((pool) => ({
      slug: pool.slug,
      label: pool.label,
      kind: 'pool' as const,
      ...(engine === AgentProvider.CLAUDE && poolEngine(pool) === AgentProvider.CODEX
        ? { notice: t('sessions.pickerCodexPoolNotice') }
        : {}),
      ...brandForProvider(pool.slug, pool.label, ENGINE_PRESET[poolEngine(pool)]),
      modelLabel: modelLabel(pool.slug),
      poolSize: pool.members.length,
      // 'N keys' only where the pool really is nothing but keys; a pool holding ChatGPT accounts counts
      // accounts (the viewer's own words — AccountPools' memberNoun).
      ...(pool.shared && !pool.members.some((member) => member.login) ? { poolUnit: 'key' as const } : {}),
      ...(regionBlocker(engine, sources, { kind: 'pool', engine: poolEngine(pool) }) ??
        (carried
          ? { unavailable: carried, fixEngine: engine }
          : pool.unavailable
            ? { unavailable: pool.unavailable, fixHref: `/settings/providers/pools/${encodeId(pool.id)}` }
            : {})),
    }));

  const poolSlugs = new Set(pools.map((pool) => pool.slug));
  const pooled = new Set(pools.flatMap((pool) => pool.members.map((member) => member.slug)));
  // A configured row that shadows a built-in slug would give the menu two rows that dispatch the
  // same identity; the engine's own sign-in above already covers it.
  const keys: ProviderChoice[] = configured
    .filter(
      (p) =>
        !poolSlugs.has(p.slug) &&
        !isLoginProvider(p.slug) &&
        p.slug !== AgentProvider.OPENCODE &&
        p.slug !== AgentProvider.PI &&
        providerEngines(p.slug, configured).includes(engine),
    )
    .map((p) => ({
      slug: p.slug,
      label: p.label,
      kind: p.slug === ORBIT_MODELS_PROVIDER ? ('orbit' as const) : ('key' as const),
      ...brandForProvider(p.slug, p.label, p.presetSlug),
      modelLabel: modelLabel(p.slug),
      // A picker row knows a key's preset, not its endpoint (GET /providers leaves the URL out).
      ...(regionBlocker(engine, sources, { kind: 'key', presetSlug: p.presetSlug ?? null }) ??
        (carried ? { unavailable: carried, fixEngine: engine } : {})),
      ...(pooled.has(p.slug) ? { inPool: true } : {}),
      ...(noModelsKey(p.slug, configured) ? { noModels: { href: keySettingsHref(p) } } : {}),
    }));

  return [...own, ...poolChoices, ...keys];
}

/** OpenCode's own configuration on the runner — whatever `opencode auth login` set up there. */
function openCodeOwnChoice(sources: ChoiceSources): ProviderChoice {
  const t = sources.t ?? englishT;
  return {
    slug: AgentProvider.OPENCODE,
    label: t('sessions.pickerOpenCodeSignIn'),
    kind: 'opencode',
    labelDetail: 'opencode auth',
    ...brandForProvider(AgentProvider.OPENCODE, ENGINE_CLI_NAMES[AgentProvider.OPENCODE]),
    modelLabel: defaultModelLabel(
      AgentProvider.OPENCODE,
      AgentProvider.OPENCODE,
      sources.modelCatalog,
      sources.configured,
      sources.runtimeDefaultModels,
      t,
    ),
    ...(openCodeMissing(sources.engineHealth) ? { unavailable: t('settings.runnerEngineNotInstalled'), fixEngine: AgentProvider.OPENCODE } : {}),
  };
}

/** PI's own runner-local configuration (`~/.pi/agent` auth.json / models.json). */
function piOwnChoice(sources: ChoiceSources): ProviderChoice {
  const t = sources.t ?? englishT;
  return {
    slug: AgentProvider.PI,
    label: t('sessions.pickerPiConfig'),
    kind: 'pi',
    labelDetail: '~/.pi/agent',
    ...brandForProvider(AgentProvider.PI, ENGINE_CLI_NAMES[AgentProvider.PI]),
    modelLabel: defaultModelLabel(
      AgentProvider.PI,
      AgentProvider.PI,
      sources.modelCatalog,
      sources.configured,
      sources.runtimeDefaultModels,
      t,
    ),
    ...(piMissing(sources.engineHealth)
      ? { unavailable: t('settings.runnerEngineNotInstalled'), fixEngine: AgentProvider.PI }
      : piNoKey(sources.engineHealth)
        ? { unavailable: t('sessions.pickerNoApiKey'), fixHref: PI_CONNECT_KEY_HREF }
        : {}),
  };
}

/** A vendor's name, as its keys are called in a sentence (board 8): one key runs on several engines,
 *  so it is never named after one. */
const KEY_VENDORS: Readonly<Record<string, string>> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  deepseek: 'DeepSeek',
  [DSH_PRESET_SLUG]: 'DeepSeek',
  moonshot: 'Moonshot',
  xai: 'xAI',
  [CURSOR_KEY_PRESET]: 'Cursor',
  glm: 'Z.AI',
  minimax: 'MiniMax',
  qwen: 'Qwen',
  'qwen-coding-plan': 'Qwen',
};

/** A key as a sentence names it, lowercase for the middle of one: `the DeepSeek key “DeepSeek 2”` —
 *  its vendor and the name its owner gave it, never its slug. A custom endpoint is DeepSeek's when
 *  DeepSeek Harness runs it (`engines`, which only the server can tell). */
export function keyName(row: Pick<ConfiguredProvider, 'label' | 'presetSlug' | 'engines'>, t: TranslateFn = englishT): string {
  const vendor = row.presetSlug
    ? KEY_VENDORS[row.presetSlug]
    : row.engines?.includes(AgentProvider.DSH)
      ? KEY_VENDORS.deepseek
      : undefined;
  return vendor
    ? t('sessions.pickerVendorKeyNamed', { vendor, label: row.label })
    : t('sessions.pickerKeyNamed', { label: row.label });
}

/** What a session runs on, engine and credential in one phrase, as a workspace's settings say it
 *  (board 7): `Claude Code` on the engine's own sign-in — or OpenCode's own configuration, the legacy
 *  built-in `dsh` — and `Claude Code via DeepSeek` on a key or a pool, by its own name. */
export function engineVia(
  engine: AgentProvider,
  provider: string,
  configured?: readonly ConfiguredProvider[] | null,
  t: TranslateFn = englishT,
): string {
  const name = ENGINE_CLI_NAMES[engine];
  if (provider === engine) return name;
  return t('sessions.pickerEngineVia', { engine: name, provider: configured?.find((p) => p.slug === provider)?.label ?? provider });
}

/** What names a credential where its engine is not beside it: an engine's own sign-in by the
 *  engine's CLI, anything else by its own label. */
export const providerNameOn = (engine: AgentProvider, choice: Pick<ProviderChoice, 'kind' | 'label'>): string =>
  choice.kind === 'login' ? ENGINE_CLI_NAMES[engine] : choice.label;

/**
 * The choice to show as a session's (or a draft's) current provider when the menu does not list it:
 * a key this account no longer has on offer — removed, turned off — or one that has not loaded yet,
 * the legacy built-in `dsh` (DeepSeek Harness on a key in its workspace's environment), or
 * Antigravity's sign-in on a runner that offers it neither a Google account nor a Gemini key. Each
 * still renders something truthful rather than silently reading as another credential, and never
 * changes the engine.
 */
export function currentProviderChoice(
  engine: AgentProvider,
  provider: string,
  providers: readonly ProviderChoice[],
  sources: ChoiceSources,
): ProviderChoice {
  const found = providers.find((choice) => choice.slug === provider);
  if (found) return found;
  if (sources.teamShared && provider === engine) return engineProviders(engine, sources)[0];
  const { configured, modelCatalog, runtimeDefaultModels, antigravity } = sources;
  const t = sources.t ?? englishT;
  const modelLabel = defaultModelLabel(engine, provider, modelCatalog, configured, runtimeDefaultModels, t);
  if (provider === AgentProvider.OPENCODE) return openCodeOwnChoice(sources);
  if (provider === AgentProvider.PI) return piOwnChoice(sources);
  if (isLoginProvider(provider)) {
    const google = antigravity?.authSource === 'google';
    const blocker =
      provider === AgentProvider.ANTIGRAVITY ? antigravityBlocker(antigravity, undefined, !antigravity?.envKeyAvailable, t) : undefined;
    return {
      slug: provider,
      label: t('sessions.pickerEffortDefault'),
      kind: 'login',
      ...(provider === AgentProvider.ANTIGRAVITY ? { labelDetail: t(google ? 'sessions.pickerGoogleAccount' : 'settings.accountCopyEnvKey') } : {}),
      ...brandForProvider(provider, ENGINE_CLI_NAMES[provider as AgentProvider]),
      modelLabel,
      ...(blocker ? { unavailable: blocker, fixEngine: provider } : {}),
    };
  }
  if (provider === AgentProvider.DSH && !configured.some((p) => p.slug === provider)) {
    return {
      slug: provider,
      label: t('sessions.pickerWorkspaceKey'),
      kind: 'key',
      labelDetail: 'ORBIT_DSH_API_KEY',
      ...brandForProvider(provider, ENGINE_CLI_NAMES[AgentProvider.DSH]),
      modelLabel,
    };
  }
  const row = configured.find((p) => p.slug === provider);
  return {
    slug: provider,
    label: row?.label ?? provider,
    kind: provider === ORBIT_MODELS_PROVIDER ? 'orbit' : 'key',
    ...brandForProvider(provider, row?.label ?? provider, row?.presetSlug),
    modelLabel,
    ...(row && noModelsKey(provider, configured) ? { noModels: { href: keySettingsHref(row) } } : {}),
  };
}

/** An engine — the CLI a session runs on, fixed for its life — as the New Session hero lists it, with
 *  the credentials it can run on here. Which of them a session spends is the composer's Provider
 *  menu's question; a row here names the engine and the credential a pick of it lands on. */
export interface EngineChoice {
  slug: AgentProvider;
  /** The CLI's own product name (ENGINE_CLI_NAMES). */
  label: string;
  brand: ProviderBrand;
  glyphKey?: string;
  /** Every credential on this runner the engine can run on (engineProviders). */
  providers: ProviderChoice[];
  /** Where picking the engine lands (engineChoices) — or nothing, for DeepSeek Harness before a
   *  DeepSeek key is connected. */
  provider: ProviderChoice | null;
  /** Why the engine can't take a session here, and where that is fixed: the landing's own reason when
   *  none of its credentials can run, or the DeepSeek key there is none of. */
  unavailable?: string;
  fixEngine?: string;
  fixHref?: string;
  /** `unavailable` is the runner's region (ProviderChoice.regionBlocked): explained, not fixed. */
  regionBlocked?: true;
}

/** The engine's name and mark, over no credential yet. */
const engineHead = (engine: AgentProvider) => ({
  slug: engine,
  label: ENGINE_CLI_NAMES[engine],
  ...brandForProvider(engine, ENGINE_CLI_NAMES[engine]),
});

/** `engine` landing on `provider`, carrying its reason when it cannot run. */
function engineLanding(engine: AgentProvider, providers: ProviderChoice[], provider: ProviderChoice): EngineChoice {
  return {
    ...engineHead(engine),
    providers,
    provider,
    ...(provider.unavailable
      ? {
          unavailable: provider.unavailable,
          ...(provider.fixEngine ? { fixEngine: provider.fixEngine } : {}),
          ...(provider.fixHref ? { fixHref: provider.fixHref } : {}),
          ...(provider.regionBlocked ? { regionBlocked: true as const } : {}),
        }
      : {}),
  };
}

/** Where a pick of `engine` lands: the first of `preferred` it holds that can run (the draft's pick,
 *  then what the workspace last ran there), else its own sign-in (OpenCode's own configuration), else
 *  the first of its credentials that can run — one in a pool last, since the pool beside it is the
 *  usual answer. DeepSeek Harness, with no sign-in, lands on the first DeepSeek key, and Pi on its first
 *  API key before its own config. An engine none of
 *  whose credentials can run lands on its own sign-in (or its first) and carries that reason. */
function landingOf(engine: AgentProvider, providers: ProviderChoice[], preferred: readonly EnginePick[]): ProviderChoice {
  const ready = providers.filter((choice) => !choice.unavailable);
  // A key with no model stays where somebody picked it, and is never landed on for them.
  const offered = ready.filter((choice) => !choice.noModels);
  const own = (choice: ProviderChoice) => choice.kind === 'login' || choice.kind === 'opencode' || choice.kind === 'pi' || choice.kind === 'team';
  return (
    preferred
      .filter((pick) => pick.engine === engine)
      .map((pick) => ready.find((choice) => choice.slug === pick.provider))
      .find((choice): choice is ProviderChoice => !!choice) ??
    // Pi's own config (~/.pi/agent) is rarely set up on a runner, so Pi lands on an Orbit API key first.
    (engine === AgentProvider.PI ? offered.find((choice) => choice.kind === 'key' && !choice.inPool) : undefined) ??
    offered.find(own) ??
    offered.find((choice) => !choice.inPool) ??
    offered[0] ??
    providers.find(own) ??
    providers[0]
  );
}

/**
 * The New Session hero's engines, in ALL_ENGINES order (Claude Code, Codex, Kimi Code, Antigravity CLI,
 * OpenCode, DeepSeek Harness, Cursor CLI), each with its credentials and the one a pick of it lands on.
 * An engine with nothing to run on here is left out — except DeepSeek Harness on a runner that could
 * run it: with no DeepSeek key yet it offers the connection instead (a turned-off key does not count,
 * since GET /providers lists none), or "Update runner" on a runner too old for it, so "where is
 * DeepSeek Harness?" has an answer in the picker itself.
 * Cursor CLI always has its own sign-in to list, so a runner that can't run it lists it greyed with why;
 * and it is drawn at all only once a runner of the account knows it (webShowsEngine).
 */
export function engineChoices(sources: ChoiceSources, preferred: readonly EnginePick[] = []): EngineChoice[] {
  const t = sources.t ?? englishT;
  const fleet = sources.fleet ?? (sources.dshRunner ? [sources.dshRunner] : null);
  return ALL_ENGINES.flatMap((engine): EngineChoice[] => {
    if (!webShowsEngine(engine, fleet)) return [];
    const providers = engineProviders(engine, sources);
    if (providers.length > 0) return [engineLanding(engine, providers, landingOf(engine, providers, preferred))];
    if (engine === AgentProvider.DSH && sources.dshRunner) {
      // A runner too old for Harness says so first: a key connected now still couldn't run on it.
      if (dshRunnerState(sources.dshRunner) === 'updateRunner') {
        return [{ ...engineHead(engine), providers: [], provider: null, unavailable: cursorStateLabel('updateRunner', t), fixEngine: engine }];
      }
      return [{ ...engineHead(engine), providers: [], provider: null, unavailable: t('sessions.pickerConnectDeepSeek'), fixHref: DSH_CONNECT_HREF }];
    }
    return [];
  });
}

/**
 * The engines with one pair taken out of play for a reason of its own, as the hero lists an engine that can't run:
 * a new coordinator's draft does not open on the model the one before it just failed on (a quota, a sign-in). The
 * engine keeps its other credentials, and lands on one of them; with none left it carries the reason.
 */
export function blockEngineChoices(
  engines: EngineChoice[],
  blocked: { engine: string; provider?: string | null; reason: string } | null,
): EngineChoice[] {
  if (!blocked) return engines;
  const mark = (choice: ProviderChoice): ProviderChoice =>
    !blocked.provider || choice.slug === blocked.provider ? { ...choice, unavailable: blocked.reason } : choice;
  return engines.map((engine) => {
    if (engine.slug !== blocked.engine) return engine;
    const providers = engine.providers.map(mark);
    const current = engine.provider ? mark(engine.provider) : null;
    const ready = (current && !current.unavailable ? current : null) ?? providers.find((choice) => !choice.unavailable);
    if (ready) return { ...engine, providers, provider: ready };
    return { ...engine, providers, provider: current, unavailable: blocked.reason };
  });
}

/** The hero's current engine: `engine` landing on `provider` — the draft's pick, or what the workspace
 *  last ran on — even where that provider is not one of the credentials listed for it (a key since
 *  removed), which is then drawn as it is rather than silently replaced. */
export function currentEngineChoice(
  engine: AgentProvider,
  provider: string,
  engines: readonly EngineChoice[],
  sources: ChoiceSources,
): EngineChoice {
  const providers = engines.find((choice) => choice.slug === engine)?.providers ?? [];
  return engineLanding(engine, providers, currentProviderChoice(engine, provider, providers, sources));
}

/** Where a new session goes when nobody picked in this draft and what the workspace last ran on
 *  (`remembered`, from currentEngineChoice) can't run on this machine (board
 *  docs/mocks/new-session-usable-default): that engine's own landing, when one of its credentials
 *  can run (landingOf's order), else the first of the hero's engines that has one. Null while the
 *  remembered pick can run, and when nothing here can: the hero then says why and the send is held.
 *  Only a known reason moves it: a credential nobody has checked yet counts as one that runs. Moving
 *  to another engine, the bigger move, also takes the runner's word that it has that engine's CLI. */
export function draftFallback(
  remembered: EngineChoice,
  engines: readonly EngineChoice[],
  engineHealth?: readonly RunnerEngineHealth[] | null,
): { engine: AgentProvider; provider: string } | null {
  if (!remembered.unavailable) return null;
  const openCodeSignedIn = !!engineHealth?.some((health) => health.engine === AgentProvider.OPENCODE && health.auth === 'yes');
  const piConfigured = !!engineHealth?.some((health) => health.engine === AgentProvider.PI && health.auth === 'yes');
  const ownReady = (choice: ProviderChoice) =>
    // Nothing moves to Orbit's models silently (docs/orbit-models-design.md §2).
    choice.kind !== 'orbit' && (choice.kind !== 'opencode' || openCodeSignedIn) && (choice.kind !== 'pi' || piConfigured);
  // OpenCode's and PI's own runner-local configs are always listed when installed, so never fall back
  // onto them silently without explicit auth confirmation (`auth: 'yes'`); a configured key still runs.
  const usableProvider = (choice: EngineChoice | undefined): ProviderChoice | null => {
    if (!choice) return null;
    if (choice.provider && !choice.unavailable && ownReady(choice.provider)) {
      return choice.provider;
    }
    const ready = choice.providers.filter((p) => !p.unavailable && !p.noModels && ownReady(p));
    return ready.find((p) => !p.inPool) ?? ready[0] ?? null;
  };
  const installed = (choice: EngineChoice) =>
    !!engineHealth?.some((health) => health.engine === choice.slug && health.installed);
  const same = engines.find((choice) => choice.slug === remembered.slug);
  const sameProvider = usableProvider(same);
  if (same && sameProvider) return { engine: same.slug, provider: sameProvider.slug };
  for (const choice of engines) {
    if (choice.slug === remembered.slug || !installed(choice)) continue;
    const provider = usableProvider(choice);
    if (provider) return { engine: choice.slug, provider: provider.slug };
  }
  return null;
}

/** The engine a session runs on, as the composer's model menu titles itself: the CLI's own product
 *  name (`Claude Code`, not `Claude`, because a session on a DeepSeek key writes DeepSeek's models
 *  while Claude Code executes them) over that engine's brand mark. Read off the session's own engine,
 *  which no pick in the menu changes — a session's engine is fixed for its life (contract §3.5). */
export function engineTitleFor(engine: AgentProvider): {
  slug: AgentProvider;
  name: string;
  brand: ProviderBrand;
  glyphKey?: string;
} {
  const { slug, label, ...brand } = engineHead(engine);
  return { slug, name: label, ...brand };
}
