import {
  AgentProvider,
  autoAvailable,
  CURSOR_DEFAULT_PERMISSION_MODE,
  CURSOR_PERMISSION_MODES,
  decodeCursorModel,
  DSH_PERMISSION_MODES,
  GROK_PERMISSION_MODES,
  PI_PERMISSION_MODES,
  isEngine,
  isOpenCodeFreeModelId,
  isRetiredModel,
  keyDialect,
  OPENCODE_FREE_DEFAULT_MODEL,
  OPENCODE_FREE_MODELS,
  openCodeFreeModel,
  openCodeKeyOf,
  openCodeManagedModel,
  runnerCatalogRow,
  type OpenCodeFreeModelDataPolicy,
  type PlanUsageSnapshot,
  type RunnerModelCatalog,
  type RuntimeDefaultModels,
} from '@orbit/shared';

/** What a session on Orbit's own models stores as its provider (docs/orbit-models-design.md §5.1). */
export const ORBIT_MODELS_PROVIDER = 'orbit-models';

/** One row of a model picker. `freePolicy` is there only on an OpenCode free model Orbit offers: what
 *  happens to what is sent to it, in words. `group` sorts OpenCode's own models: those its config brings (`own`),
 *  free ones that keep nothing (`safe`) and free ones that may keep or train on code (`unsafe`); Orbit's own models are `orbit`. `recommended`
 *  marks the trial's default. */
export type ModelOption = {
  value: string;
  label: string;
  freePolicy?: string;
  group?: 'own' | 'orbit' | 'safe' | 'unsafe';
  recommended?: boolean;
};

/**
 * A control-plane–configured provider (from GET /api/providers): a key — its own slug/label and
 * model list — that one or more engines run on (docs/provider-engine-contract.md §2.1). Its slug
 * lands in a session's `provider` beside the engine that runs it, as an engine's own sign-in does.
 * The account pools ride the same shape (poolsAsProviders), each running on its own engine alone.
 */
export interface ConfiguredProvider {
  slug: string;
  label: string;
  /** The protocol the key's endpoint speaks, named by the engine that speaks it natively. Which
   *  engines run the key is `engines`. */
  runtime: string;
  /** `reasoningLevels`: the efforts a self-hosted Claude-runtime model declares it accepts, which
   *  dispatch holds the session to (see declaredEffortLevels). */
  models: { value: string; label: string; contextWindow?: number; reasoningLevels?: string[] }[];
  defaultModel?: string | null;
  /** The vendor preset this provider was configured from — its brand identity, and where the
   *  New Session picker gets its logo. NULL for a self-maintained custom endpoint. Served by
   *  GET /providers (providers.service listPublic), which selects it and passes it through
   *  withPreset(). */
  presetSlug?: string | null;
  /** True when this vendor's endpoint is the runtime CLI's own (Anthropic for claude, OpenAI for
   *  codex, Gemini for antigravity), so the runner's live catalogue describes it and `models` is
   *  only a fallback. */
  modelsFromRuntime?: boolean;
  /** Subscription quota for *this row's credential*, when it has one to report (an Anthropic
   *  endpoint reached with a subscription token). Null for a metered API key or a third-party
   *  endpoint, neither of which has a 5-hour/weekly window at all. Served by GET /providers. */
  planUsage?: PlanUsageSnapshot | null;
  /** Whether an OpenCode session may spend this key too (shared `openCodeKeys`), as GET /providers
   *  decides it: absent from an older server, which reads as no. */
  runsOnOpenCode?: boolean;
  /** Every engine this key runs on, the one a session naming only the key gets first — the
   *  server's answer (docs/provider-engine-contract.md §6.3), since only the server, holding the
   *  key, can tell a Claude subscription token, which runs on Claude Code alone. Absent on a pool
   *  read as a provider, which runs on its own engine (`runtime`) and nowhere else. */
  engines?: string[];
  /** A Codex pool read as a provider (poolsAsProviders): the only models of the runner's catalogue its
   *  accounts' plans allow. Absent: the whole catalogue. */
  offeredModels?: string[];
}

/** The engines whose own sign-in on the runner is a credential: the provider slug is the engine's
 *  name, and only that engine runs it. */
const LOGIN_ENGINES: readonly string[] = [
  AgentProvider.CLAUDE,
  AgentProvider.CODEX,
  AgentProvider.KIMI,
  AgentProvider.ANTIGRAVITY,
  AgentProvider.CURSOR,
  AgentProvider.GROK,
];

/** Whether `provider` is an engine's own sign-in on the runner (its slug is the engine's name). */
export const isLoginProvider = (provider?: string | null): boolean =>
  !!provider && LOGIN_ENGINES.includes(provider);

/** The configured key (or pool) `provider` names. An engine's own sign-in and OpenCode's own config
 *  never match one: dispatch reads those slugs as built-ins first. */
const configuredRow = (
  provider?: string | null,
  configured?: ConfiguredProvider[] | null,
): ConfiguredProvider | undefined =>
  provider && !isLoginProvider(provider) && provider !== AgentProvider.OPENCODE && provider !== AgentProvider.PI
    ? (configured ?? []).find((p) => p.slug === provider)
    : undefined;

/** The engine whose own protocol a row's endpoint speaks — its model table's home. A row still on
 *  the retired `dsh` runtime holds DeepSeek's Anthropic-compatible endpoint; an unreadable runtime
 *  keeps the backend's Claude fallback. */
const nativeEngine = (runtime?: string | null): AgentProvider =>
  runtime === AgentProvider.CODEX
    ? AgentProvider.CODEX
    : runtime === AgentProvider.KIMI
      ? AgentProvider.KIMI
      : runtime === AgentProvider.ANTIGRAVITY
        ? AgentProvider.ANTIGRAVITY
        : runtime === AgentProvider.CURSOR
          ? AgentProvider.CURSOR
          : runtime === AgentProvider.GROK
            ? AgentProvider.GROK
            : AgentProvider.CLAUDE;

/**
 * The engines `provider` runs on, the one a session naming only it gets first (the compatibility
 * table, docs/provider-engine-contract.md §2.1): an engine's own sign-in its engine, OpenCode's own
 * config OpenCode, a key what GET /providers says, a pool its own engine. The legacy built-in `dsh`
 * is DeepSeek Harness on the key its workspace's environment holds. Empty for a provider this
 * account does not have (removed, turned off, not loaded yet).
 */
export function providerEngines(
  provider?: string | null,
  configured?: ConfiguredProvider[] | null,
): AgentProvider[] {
  if (!provider) return [];
  if (isLoginProvider(provider)) return [provider as AgentProvider];
  if (provider === AgentProvider.OPENCODE) return [AgentProvider.OPENCODE];
  if (provider === AgentProvider.PI) return [AgentProvider.PI];
  const row = configuredRow(provider, configured);
  if (row) {
    if (row.engines) return row.engines.filter(isEngine);
    // A row from a payload that predates `engines`: its protocol's engine, and OpenCode where the
    // server said so; a protocol no engine speaks, none (contract §2.1). A pool is read this way too.
    if (!keyDialect(row.runtime)) return [];
    const native = row.runtime === AgentProvider.DSH ? AgentProvider.DSH : nativeEngine(row.runtime);
    return row.runsOnOpenCode ? [native, AgentProvider.OPENCODE] : [native];
  }
  return provider === AgentProvider.DSH ? [AgentProvider.DSH] : [];
}

/** The engine a session naming only `provider` runs on, or null when nothing here can say. */
export const defaultEngineOf = (
  provider?: string | null,
  configured?: ConfiguredProvider[] | null,
): AgentProvider | null => providerEngines(provider, configured)[0] ?? null;

/** The engine a session runs on: the one it recorded, which never changes — else, for a row an older
 *  replica wrote, the engine its provider ran on before engines were recorded (contract §1.1), and
 *  Claude Code when even that provider is gone, as dispatch used to read it. */
export const sessionEngineOf = (
  engine: string | null | undefined,
  provider?: string | null,
  configured?: ConfiguredProvider[] | null,
): AgentProvider => (isEngine(engine) ? engine : (defaultEngineOf(provider, configured) ?? AgentProvider.CLAUDE));

/**
 * A session's (engine, provider, model) with OpenCode's old encoding read the new way: a session an
 * older client started on a key under OpenCode stored `opencode` and named the key in its model,
 * `orbit-<slug>/<model>` (contract §3.3). That is the key `<slug>`, with `<model>`.
 */
export function sessionPick(
  engine: AgentProvider,
  provider: string,
  model?: string | null,
): { provider: string; model: string | null | undefined } {
  const key = engine === AgentProvider.OPENCODE && provider === AgentProvider.OPENCODE ? openCodeKeyOf(model) : null;
  return key ? { provider: key.slug, model: key.model } : { provider, model };
}

/** Whether the client can safely derive model capabilities for a persisted provider identity.
 * An engine's own sign-in and OpenCode's own config are always known; a key or pool slug is known
 * only after the provider request has completed successfully (an authoritative empty list then
 * means the key is gone). */
export const providerIdentityResolved = (
  provider?: string | null,
  configuredProvidersLoaded = false,
): boolean =>
  !provider ||
  isLoginProvider(provider) ||
  provider === AgentProvider.OPENCODE ||
  provider === AgentProvider.PI ||
  configuredProvidersLoaded;

// Model options are sourced exclusively from the runner's live model catalog (Codex:
// `codex debug models`; Claude: `claude -p "/model <alias>"`). There are no static
// fallback lists — when no runner catalog is available the picker is empty.
// Mirrors Claude Code's `/model` picker (Opus 5 default / Fable 5 / Sonnet 5 / Haiku 4.5).
// Previous models (Opus 4.8, …) stay reachable by pinning the id directly; a Claude id the
// catalogue has no row for reads as its name (claudeModelName), any other as its raw id.
// Kimi's list comes from the runner too (`kimi provider list --json`, which also carries each
// model's context window and thinking levels). Its managed default is the one static fallback,
// for a runner whose CLI predates that probe.
/** The name Claude Code gives a Claude api id: `claude-opus-5-5` -> "Opus 5.5", `claude-haiku-4-5` ->
 *  "Haiku 4.5" — the reverse of the runner's claudeModelID. For a model the runner's catalogue has no
 *  row for (a runner whose probe failed, a pin on a previous model); anything else stays as it is. */
export const claudeModelName = (id: string): string => {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(id);
  if (!m) return id;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
};

export const KIMI_MODEL_OPTIONS = [
  { value: 'kimi-code/kimi-for-coding', label: 'Kimi for Coding' },
];

export const FREE_MODEL_POLICY_LABEL: Record<OpenCodeFreeModelDataPolicy, string> = {
  NONE: "Doesn't keep or train on your code",
  MAY_TRAIN: 'May train on your code',
  RETAINED_TRAINING: 'Kept and used for training',
  TRIAL_LOGGED: 'Trial terms, logged',
  UNSTATED: 'Policy not stated',
};

/** `opencode models` lists OpenCode's own free models with the dead ones still among them, and the
 *  runner reports its list as is. A free one — `opencode/…-free`, or big-pickle — that the shared list
 *  (openCodeFreeModels.ts) does not hold is one no picker offers. */
const unofferedFreeModel = (model: string): boolean =>
  model.startsWith('opencode/') && (model.endsWith('-free') || model === 'opencode/big-pickle') && !openCodeFreeModel(model);

/**
 * OpenCode's own models (its configuration, no Orbit key), every one named (board
 * docs/mocks/free-model-trial/03-opencode-picker.png): the models the machine's OpenCode config brings first
 * (`own`), then the free ones Orbit offers by its own labels, those that keep nothing (`safe`) ahead of those that
 * may keep or train on code (`unsafe`), each in the list's order. There is no "OpenCode picks" row: a session that
 * names no model runs the one dispatch resolves it to (openCodeManagedModel), and the picker ticks that one. Before
 * the runner reports a catalogue, only the trial's default is offered.
 */
const openCodeModelOptions = (modelCatalog?: RunnerModelCatalog | null): ModelOption[] => {
  const catalog = catalogOptions(AgentProvider.OPENCODE, modelCatalog);
  const listed = new Set(catalog?.map((option) => option.value));
  const own: ModelOption[] = (catalog ?? [])
    .filter((option) => !isOpenCodeFreeModelId(option.value) && !unofferedFreeModel(option.value))
    .map((option) => ({ ...option, group: 'own' }));
  const free: ModelOption[] = OPENCODE_FREE_MODELS.filter((model) => (catalog ? listed.has(model.id) : model.isDefault)).map(
    (model) => ({
      value: model.id,
      label: model.label,
      freePolicy: FREE_MODEL_POLICY_LABEL[model.dataPolicy],
      group: model.dataPolicy === 'NONE' ? 'safe' : 'unsafe',
      ...(model.isDefault ? { recommended: true } : {}),
    }),
  );
  return [...own, ...free.filter((option) => option.group === 'safe'), ...free.filter((option) => option.group === 'unsafe')];
};

/** The model an OpenCode session that names none runs, as dispatch resolves it (apiserver custom-provider.ts):
 *  the runner's reported default unless it is a free one, then openCodeManagedModel over the catalogue, and with
 *  no catalogue the trial's default, so OpenCode never falls back to its own keyless pick. */
const openCodeDefaultModel = (modelCatalog?: RunnerModelCatalog | null, runtimeDefaultModels?: RuntimeDefaultModels): string => {
  const runtimeDefault = runtimeDefaultModels?.[AgentProvider.OPENCODE];
  return (
    (runtimeDefault && !isOpenCodeFreeModelId(runtimeDefault) ? runtimeDefault : undefined) ??
    openCodeManagedModel(modelCatalog?.[AgentProvider.OPENCODE]?.map((row) => row.value.trim())) ??
    OPENCODE_FREE_DEFAULT_MODEL
  );
};

// Antigravity's models ship inside the agy binary and come from the runner (`agy models`, one row
// per model with its thinking levels). Until a runner reports them, the one choice that is true on
// every agy is passing no `--model` and letting agy pick its own. Only a fallback, unlike OpenCode's
// sentinel: once a catalogue is reported, dispatch runs a session that names no model on its first
// row, so offering '' beside it would name a choice nothing makes. The fallback names Gemini's
// preset default while preserving the empty dispatch value.
export const ANTIGRAVITY_MODEL_OPTIONS = [{ value: '', label: 'Gemini 3.8 Flash' }];

// Cursor CLI's models are its ACP catalogue on each runner (`cursor/list_available_models`, read per
// account or key: docs/cursor-runtime-contract.md §10), whichever of its credentials a session spends.
// Until a runner reports one, the one choice that is true is naming no model, which a new session runs
// as Cursor's own default, Auto — only a fallback, as Antigravity's is: once a catalogue is reported,
// Auto is its own row (`default`).
export const CURSOR_MODEL_OPTIONS = [{ value: '', label: 'Auto' }];

/** The value of Auto in a Cursor CLI catalogue, with the parameterized model picker (§10). */
const CURSOR_AUTO_MODEL = 'default';

// Last-resort context windows for the composer's gauge, for a runner too old to report one of its
// own. Not the source of truth and not maintained as if it were: the window belongs to the engine
// that runs the model, and a table keyed on a model id cannot express it — Claude Code offers
// `opus` and `opus[1m]` as one model with two windows, and the answer also moves with CLI version,
// account and gateway. The runner probes its CLIs and ships the real number with each occupancy
// reading (see the runner's model_window.go); this is what the gauge falls back to in the gap
// before it arrives. Keep in sync with Swift's knownContextWindow(for:).
export const CONTEXT_WINDOW_BY_MODEL: Record<string, number> = {
  'claude-opus-5': 1_000_000,
  'claude-fable-5': 1_000_000,
  'claude-sonnet-5': 1_000_000,
  'claude-haiku-4-5': 200_000,
  'kimi-code/kimi-for-coding': 262_144,
};
const catalogOptions = (
  engine: AgentProvider,
  modelCatalog?: RunnerModelCatalog | null,
): ModelOption[] | undefined => {
  const rows = modelCatalog?.[engine as keyof RunnerModelCatalog];
  const options = rows
    ?.filter((m) => m.value && m.label)
    .map((m) => ({ value: m.value, label: m.label }));
  return options?.length ? options : undefined;
};

/**
 * The window to divide a session's context tokens by, when the session hasn't reported one.
 *
 * A live session ships its own — the runner reads it off the CLI that produced the tokens and
 * sends the pair together, which is the only way the two halves are guaranteed to describe the
 * same model at the same moment. This resolves the rest, in order of who actually knows:
 *
 *  1. the runner's catalogue — probed from the installed CLIs, so it follows new releases;
 *  2. the row that configured *this* session's provider — control-plane data for a vendor whose
 *     endpoint the runner can't probe (a BYOK gateway serving its own models);
 *  3. the shipped table, which is a build-time guess.
 *
 * Returns undefined rather than a default when none of them knows. A gauge with no denominator
 * shows the token count; a gauge with a fabricated one shows a percentage of nothing, which is
 * how "Opus 5 at 83%" survived — every layer had an opinion and none of them had measured.
 *
 * `provider` scopes step 2 to the session's own row. Without it any configured provider could
 * define the window for a session it has nothing to do with, purely by naming the same model.
 */
export const contextWindowFor = (
  model?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
  provider?: string | null,
): number | undefined => {
  if (!model) return undefined;
  if (modelCatalog) {
    for (const rows of Object.values(modelCatalog)) {
      const found = rows?.find((m) => m.value === model && typeof m.contextWindow === 'number');
      if (found?.contextWindow) return found.contextWindow;
    }
  }
  for (const p of configured ?? []) {
    if (provider && p.slug !== provider) continue;
    const found = p.models.find((m) => m.value === model && typeof m.contextWindow === 'number');
    if (found?.contextWindow) return found.contextWindow;
  }
  return CONTEXT_WINDOW_BY_MODEL[model];
};

export const DEFAULT_MODEL_BY_PROVIDER: Record<string, string> = {
  claude: 'claude-opus-5',
  codex: 'gpt-5.6-sol',
  kimi: 'kimi-code/kimi-for-coding',
  opencode: '',
  antigravity: '',
  // Harness's model values are opaque ACP tokens from the runner's catalogue; none is shipped.
  dsh: '',
  // Cursor CLI's are its catalogue's too; naming none runs Auto.
  cursor: '',
  grok: 'default',
  pi: '',
};

/** A key's (or pool's) own model table, the same on every engine that runs it: what the runner's CLI
 *  reports for a vendor whose endpoint is that CLI's own (`modelsFromRuntime` — read under the CLI's
 *  engine, never the slug, so an OpenAI key reads Codex's models and a Gemini key agy's), else the
 *  row's own list. An empty list stays empty rather than borrowing Claude's: the composer then shows
 *  the effective fallback as its sole row. A row on the retired `dsh` runtime has no table outside
 *  DeepSeek Harness. */
const rowModelOptions = (row: ConfiguredProvider, modelCatalog?: RunnerModelCatalog | null): ModelOption[] => {
  if (row.modelsFromRuntime && row.runtime !== AgentProvider.DSH) {
    const live = offeredOf(row, catalogOptions(nativeEngine(row.runtime), modelCatalog));
    if (live) return live;
  }
  // A list taken from an endpoint names each model by its id: a Claude id then reads as its name, a typed label stays.
  return row.models
    .filter((m) => m.value && m.label)
    .map((m) => ({
      value: m.value,
      label: m.label === m.value ? claudeModelName(m.value) : m.label,
      ...(row.slug === ORBIT_MODELS_PROVIDER ? { group: 'orbit' as const } : {}),
    }));
};

/** The runner catalogue `live` kept to what a Codex pool's accounts can run (`offeredModels`); as it is
 *  otherwise. A catalogue none of whose models the pool offers is no catalogue: the row's own list
 *  follows, as it does with no catalogue at all. */
const offeredOf = (row: ConfiguredProvider, live: ModelOption[] | null | undefined): ModelOption[] | null | undefined => {
  const offered = row.offeredModels;
  if (!offered || !live) return live;
  const kept = live.filter((option) => offered.includes(option.value));
  return kept.length > 0 ? kept : null;
};

/**
 * The models a session on `engine` with `provider` can pick: the model space is the pair's
 * (docs/provider-engine-contract.md §2.2). DeepSeek Harness takes the runner's ACP catalogue whichever
 * DeepSeek key it spends; a key brings its own table to every engine that runs it, OpenCode included
 * (stored bare — dispatch names the key for OpenCode); an engine's own sign-in, and OpenCode's own
 * config, the runner's catalogue of that CLI.
 */
export const modelOptionsFor = (
  engine: AgentProvider,
  provider?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
): ModelOption[] => {
  if (engine === AgentProvider.DSH) return catalogOptions(AgentProvider.DSH, modelCatalog) ?? [];
  // Cursor CLI's catalogue, on its own sign-in and on a Cursor key alike (§10).
  if (engine === AgentProvider.CURSOR) return catalogOptions(AgentProvider.CURSOR, modelCatalog) ?? CURSOR_MODEL_OPTIONS;
  const row = configuredRow(provider, configured);
  if (row) return rowModelOptions(row, modelCatalog);
  if (engine === AgentProvider.OPENCODE) {
    return openCodeModelOptions(modelCatalog);
  }
  // The engine's own sign-in — and a provider since removed, whose own table went with it.
  return (
    catalogOptions(engine, modelCatalog) ??
    (engine === AgentProvider.KIMI
      ? KIMI_MODEL_OPTIONS
      : engine === AgentProvider.ANTIGRAVITY
        ? ANTIGRAVITY_MODEL_OPTIONS
        : [])
  );
};

/**
 * Whether a key offers no model at all: its list is its own (no runner catalogue behind it, which a
 * pool read as a provider always has) and holds nothing, with no default model named either. The
 * server refuses to run a session on one (preset-overlay.ts ownsNoModels); the pickers list it with
 * that said, instead of showing the engine's default as if the key served it
 * (docs/mocks/provider-key-no-models).
 */
export const keyHasNoModels = (row: ConfiguredProvider): boolean =>
  !row.modelsFromRuntime &&
  row.runtime !== AgentProvider.DSH &&
  !row.defaultModel?.trim() &&
  !row.models.some((m) => m.value?.trim());

/** The configured key `provider` names, when it is one that offers no model (keyHasNoModels). */
export const noModelsKey = (
  provider?: string | null,
  configured?: ConfiguredProvider[] | null,
): ConfiguredProvider | undefined => {
  const row = configuredRow(provider, configured);
  return row && keyHasNoModels(row) ? row : undefined;
};

/** A key's (or pool's) default on any engine that runs it: what the CLI of its own endpoint reports
 *  for a vendor it speaks to natively, beating the id shipped in the preset, else the row's own. Never
 *  the Claude default for a key on Codex's protocol: a key owns its model space. */
const rowDefaultModel = (
  row: ConfiguredProvider,
  modelCatalog?: RunnerModelCatalog | null,
  runtimeDefaultModels?: RuntimeDefaultModels,
): string => {
  // A row on the retired `dsh` runtime names no model outside DeepSeek Harness; the runtime picks.
  if (row.runtime === AgentProvider.DSH) return '';
  // A key with no model has no default either: not the engine's, which its endpoint does not serve.
  if (keyHasNoModels(row)) return '';
  const native = nativeEngine(row.runtime);
  if (row.modelsFromRuntime) {
    const runtimeDefault = runtimeDefaultModels?.[native];
    const offered = row.offeredModels;
    const live = (runtimeDefault && (!offered || offered.includes(runtimeDefault)) ? runtimeDefault : '') ||
      offeredOf(row, catalogOptions(native, modelCatalog))?.[0]?.value;
    if (live) return live;
  }
  return (
    row.defaultModel ||
    row.models.find((model) => model.value && model.label)?.value ||
    DEFAULT_MODEL_BY_PROVIDER[native] ||
    DEFAULT_MODEL
  );
};

/** The model a session on `engine` with `provider` runs when nothing names one — the same pair-wise
 *  model space as `modelOptionsFor`. */
export const defaultModelFor = (
  engine: AgentProvider,
  provider?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
  runtimeDefaultModels?: RuntimeDefaultModels,
): string => {
  // Harness has no static model space: until a runner reports its catalogue the runtime picks.
  if (engine === AgentProvider.DSH) {
    return runtimeDefaultModels?.[AgentProvider.DSH] || catalogOptions(AgentProvider.DSH, modelCatalog)?.[0]?.value || '';
  }
  // Cursor CLI starts a session on Auto (§10, §16.3): its catalogue's Auto row where it has one, else
  // no model at all, which runs as Auto.
  if (engine === AgentProvider.CURSOR) {
    const catalog = catalogOptions(AgentProvider.CURSOR, modelCatalog);
    return (
      runtimeDefaultModels?.[AgentProvider.CURSOR] ||
      catalog?.find((option) => option.value === CURSOR_AUTO_MODEL)?.value ||
      catalog?.[0]?.value ||
      ''
    );
  }
  const row = configuredRow(provider, configured);
  if (row) return rowDefaultModel(row, modelCatalog, runtimeDefaultModels);
  if (engine === AgentProvider.OPENCODE) return openCodeDefaultModel(modelCatalog, runtimeDefaultModels);
  if (engine === AgentProvider.PI) {
    return (
      runtimeDefaultModels?.[AgentProvider.PI] ||
      catalogOptions(AgentProvider.PI, modelCatalog)?.[0]?.value ||
      ''
    );
  }
  // Antigravity resolves like the other engines — the runner's reported default, then its
  // catalogue's first row — except that with neither the answer is agy's own pick (''), which is
  // what dispatch sends too. The generic chain below would read '' as missing and land on Claude.
  if (engine === AgentProvider.ANTIGRAVITY) {
    return (
      runtimeDefaultModels?.[AgentProvider.ANTIGRAVITY] ||
      catalogOptions(AgentProvider.ANTIGRAVITY, modelCatalog)?.[0]?.value ||
      ''
    );
  }
  return (
    runtimeDefaultModels?.[engine] ||
    modelOptionsFor(engine, engine, modelCatalog)[0]?.value ||
    DEFAULT_MODEL_BY_PROVIDER[engine] ||
    DEFAULT_MODEL
  );
};

/**
 * A stored model the pair still offers, or undefined once the runtime has retired it — the picker
 * then falls through to the current default instead of rendering a dead id nobody can select back.
 * Mirrors the server's `livePin` (apiserver providers/custom-provider.ts) so what the pill shows is
 * what dispatch runs, including which pins are left alone: OpenCode owns its own selection, a
 * third-party key's list is a document rather than a live probe, and an id the Runtime itself
 * reports (`opus`, `opusplan`, a gateway id) is current by definition. Judged against the catalogue
 * of the engine that runs it — DeepSeek Harness's own, whichever key it spends. A Cursor CLI variant
 * (`claude-opus-5-5[context=1m]`, shared cursorModels.ts) is offered when its model is.
 */
export const livePinnedModel = (
  model: string | null | undefined,
  engine: AgentProvider,
  provider?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
  runtimeDefaultModels?: RuntimeDefaultModels,
): string | null | undefined => {
  const row = configuredRow(provider, configured);
  // OpenCode's own models: a session saved with no model shows the one dispatch runs it on, which the picker names.
  if (engine === AgentProvider.OPENCODE || (engine === AgentProvider.PI && !row)) return !row && !model ? undefined : model;
  // Antigravity's '' is the stand-in for a catalogue not reported yet, not a pick that outlives
  // one: dispatch runs a model-less session on the reported default, so that is what to show.
  if (!model) return !row && engine === AgentProvider.ANTIGRAVITY ? undefined : model;
  if (engine !== AgentProvider.DSH && row && !row.modelsFromRuntime) return model;
  const judge = engine === AgentProvider.DSH || !row ? engine : nativeEngine(row.runtime);
  const retired = (id: string) => isRetiredModel(id, catalogOptions(judge, modelCatalog), runtimeDefaultModels?.[judge]);
  return retired(model) && (judge !== AgentProvider.CURSOR || retired(decodeCursorModel(model).model)) ? undefined : model;
};

/**
 * The model a new session drafted on `engine` and `provider` starts with: the workspace's `lastModel` —
 * the model of the session a person last opened there (apiserver workspaces/workspace-provider.ts) —
 * when the draft runs on that same engine and provider, else the runner's or the key's default. A
 * retired `lastModel` drops out to the default, as a retired pin does at dispatch, and so does an
 * OpenCode free model that is no longer offered. The account-wide
 * `preferences.defaultModels` memory is retired: nothing reads or writes it
 * (docs/workspace-default-model-design.md).
 */
export const newSessionModelFor = (
  engine: AgentProvider,
  provider: string,
  last?: { engine: AgentProvider; provider: string; model?: string | null } | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
  runtimeDefaultModels?: RuntimeDefaultModels,
): string => {
  const remembered = last && last.engine === engine && last.provider === provider ? (last.model ?? undefined) : undefined;
  // A free model no picker offers is not one a new session starts on either; nor is one a Codex pool's
  // accounts' plans no longer allow (offeredModels), which the server would refuse.
  const poolOffers = configuredRow(provider, configured)?.offeredModels;
  const offered = (engine === AgentProvider.OPENCODE && remembered && unofferedFreeModel(remembered)) ||
    (remembered && poolOffers && !poolOffers.includes(remembered))
    ? undefined
    : remembered;
  return (
    livePinnedModel(offered, engine, provider, modelCatalog, configured, runtimeDefaultModels) ??
    defaultModelFor(engine, provider, modelCatalog, configured, runtimeDefaultModels)
  );
};

/** Match the server's session dispatch precedence without treating OpenCode's empty sentinel as
 * missing: a session override wins, then its owning workspace, then the pair's default. A retired
 * pin on either drops out, exactly as it does at dispatch. */
export const effectiveSessionModel = (
  engine: AgentProvider,
  provider: string,
  sessionModel?: string | null,
  workspaceModel?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
  runtimeDefaultModels?: RuntimeDefaultModels,
): string => {
  const live = (model?: string | null) =>
    livePinnedModel(model, engine, provider, modelCatalog, configured, runtimeDefaultModels);
  // An OpenCode session saved with no model runs the one dispatch resolves it to, not its workspace's.
  const openCodeBlank = engine === AgentProvider.OPENCODE && sessionModel === '' && !configuredRow(provider, configured);
  return (
    live(sessionModel) ??
    (openCodeBlank ? undefined : live(workspaceModel)) ??
    defaultModelFor(engine, provider, modelCatalog, configured, runtimeDefaultModels)
  );
};

/** Match the server's session dispatch precedence for reasoning effort. Empty is explicit. */
export const effectiveSessionEffort = (
  sessionEffort?: string | null,
  workspaceEffort?: string | null,
): string => sessionEffort ?? workspaceEffort ?? '';

// Reasoning effort is provider- and model-specific. Codex's live runner catalog is authoritative;
// these lists are the fallback when the selected model has not been reported yet.
// Claude's Ultra is Claude Code's ultracode: xhigh plus standing workflow orchestration.
export const CLAUDE_EFFORT_OPTIONS = [
  { value: '', label: 'Default' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'xHigh' },
  { value: 'max', label: 'Max' },
  { value: 'ultra', label: 'Ultra' },
];

export const CODEX_EFFORT_OPTIONS = [
  { value: '', label: 'Default' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'xHigh' },
  { value: 'max', label: 'Max' },
  { value: 'ultra', label: 'Ultra' },
];

// Kimi's vocabulary is closed, but which of these levels a model accepts is declared per model
// (`supportEfforts`): K2.7 Coding declares none and rejects every level, while K3 takes low/high/
// max. The runner catalog carries each model's own list, so this is only the fallback for a model
// it does not report — an env-injected KIMI_MODEL_* alias, or a runner too old to probe its CLI.
export const KIMI_EFFORT_OPTIONS = [
  { value: '', label: 'Default' },
  { value: 'low', label: 'Low' },
  { value: 'high', label: 'High' },
  { value: 'max', label: 'Max' },
];

// agy's thinking levels (`--effort`, contract §9.2). Which of them a model has is per model — Gemini
// 3.1 Pro has Low and High only — and the runner catalog carries each model's own list, so this is
// the fallback for a model it does not report.
export const ANTIGRAVITY_EFFORT_OPTIONS = [
  { value: '', label: 'Default' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

// OpenCode variants are model-defined, so its picker follows the runner catalog. This generic
// list is only the fallback for a model the runner-wide catalog does not report.
export const OPENCODE_EFFORT_OPTIONS = [
  { value: '', label: 'Default' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'xHigh' },
  { value: 'max', label: 'Max' },
];

// PI's thinking levels (docs/pi-runtime-contract.md §6.1 get_available_thinking_levels).
export const PI_EFFORT_OPTIONS = [
  { value: '', label: 'Default' },
  { value: 'off', label: 'Off' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

const effortLabel = (level: string): string =>
  level === 'xhigh' ? 'xHigh' : level.charAt(0).toUpperCase() + level.slice(1);

/** The runner catalog row for an engine whose reasoning levels are model-defined (call sites gate
 *  on that), or undefined when the runner-wide catalog does not report the model. "No row" means
 *  "unknown", never "unsupported": an OpenCode model may be project-scoped — or a key's, which
 *  OpenCode's own catalogue never lists — and an older runner reports no Kimi models at all. */
const modelDefinedEffortRow = (
  engine: AgentProvider,
  model?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
) => modelCatalog?.[engine as keyof RunnerModelCatalog]?.find((entry) => entry.value === model);

// Kimi has no `minimal`/`medium` and calls Codex's top level `max`, so a value carried in from
// another runtime maps onto its vocabulary before the model's own list is consulted.
const KIMI_EFFORT_ALIASES: Record<string, string> = {
  minimal: 'low',
  medium: 'high',
  xhigh: 'max',
};

// agy tops out at `high` and starts at `low`, so the levels above and below its range collapse
// onto its ends. Mirrors normalizeEffortForProvider in apiserver common/runtime-provider.ts.
const ANTIGRAVITY_EFFORT_ALIASES: Record<string, string> = {
  none: 'low',
  minimal: 'low',
  xhigh: 'high',
  max: 'high',
  ultra: 'high',
};

// Claude Code's effort levels, lowest first: the scale a declared list is read against. Mirrors
// CLAUDE_EFFORT_ORDER in apiserver common/runtime-provider.ts.
const CLAUDE_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

/** The efforts a key's model declares it accepts on Claude Code (`reasoningLevels` on its row),
 *  lowest first, or undefined when it declares nothing. Dispatch holds the session to exactly this
 *  list (apiserver declaredReasoningLevels) — a self-hosted model refuses the rest — so the picker
 *  offers this list rather than Claude's. Only Claude Code honours a declaration: on any other engine
 *  the same key's model is that engine's to describe (contract §2.3). */
const declaredEffortLevels = (
  engine: AgentProvider,
  provider?: string | null,
  model?: string | null,
  configured?: ConfiguredProvider[] | null,
): string[] | undefined => {
  const row = configuredRow(provider, configured);
  if (!row || engine !== AgentProvider.CLAUDE) return undefined;
  const levels = row.models.find((entry) => entry.value === model)?.reasoningLevels;
  return Array.isArray(levels) ? CLAUDE_EFFORT_ORDER.filter((level) => levels.includes(level)) : undefined;
};

/** The level dispatch runs `effort` at on a model that declares `levels`: the nearest one, the
 *  higher of two equally near, with Ultra (ultracode, which runs at xhigh) kept wherever xhigh is.
 *  Mirrors effortWithinDeclaredLevels (apiserver common/runtime-provider.ts), except that Default
 *  stays Default: the picker offers it, and dispatch resolves it. */
const effortWithinDeclaredLevels = (effort: string, levels: string[]): string => {
  if (!effort || levels.length === 0) return '';
  const asked = effort === 'ultra' ? 'xhigh' : effort;
  if (levels.includes(asked)) return effort;
  const rank = CLAUDE_EFFORT_ORDER.indexOf(asked);
  const distance = (level: string) => Math.abs(CLAUDE_EFFORT_ORDER.indexOf(level) - rank);
  // `levels` runs lowest first, so `<=` leaves the higher of two equally near levels standing.
  return levels.reduce((nearest, level) => (distance(level) <= distance(nearest) ? level : nearest));
};

/** Harness's thinking levels are its catalogue row's `reasoningLevels` (ACP `reasoning_effort`),
 *  opaque like its model values. A model the runner hasn't reported offers Default only: there is
 *  no static list to fall back on, and a guessed level would be refused at dispatch. Cursor CLI's
 *  are read the same way: each model's own effort parameter, by its own values (§10), and Auto has
 *  none — a variant's are its model's. */
const dshEffortOptions = (
  model?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  engine: AgentProvider.DSH | AgentProvider.CURSOR | AgentProvider.GROK = AgentProvider.DSH,
) => {
  const row =
    engine === AgentProvider.CURSOR
      ? runnerCatalogRow(engine, model ?? '', modelCatalog)
      : modelCatalog?.[engine]?.find((entry) => entry.value === model);
  const levels = [...new Set((row?.reasoningLevels ?? []).filter(Boolean))];
  return [{ value: '', label: 'Default' }, ...levels.map((level) => ({ value: level, label: effortLabel(level) }))];
};

/** The efforts a session on `engine` can pick for `model`. The engine decides the vocabulary, never
 *  the provider's slug: a key on Codex's protocol offers Codex's levels, a key under OpenCode
 *  OpenCode's variants (contract §2.3). `provider` matters only for a key's declared levels on Claude
 *  Code. */
export const effortOptionsFor = (
  engine: AgentProvider,
  provider?: string | null,
  model?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
) => {
  if (engine === AgentProvider.DSH || engine === AgentProvider.CURSOR || engine === AgentProvider.GROK) {
    return dshEffortOptions(model, modelCatalog, engine);
  }
  const declared = declaredEffortLevels(engine, provider, model, configured);
  if (declared) {
    return CLAUDE_EFFORT_OPTIONS.filter(
      ({ value }) =>
        value === '' || declared.includes(value) || (value === 'ultra' && declared.includes('xhigh')),
    );
  }
  if (engine === AgentProvider.CLAUDE) return CLAUDE_EFFORT_OPTIONS;

  const exactModel = modelDefinedEffortRow(engine, model, modelCatalog);
  // A model the runner-wide catalog does not report keeps the generic fallback. An exact row with
  // no levels is authoritative: that model supports Default only.
  if (!exactModel) {
    if (engine === AgentProvider.CODEX) return CODEX_EFFORT_OPTIONS;
    if (engine === AgentProvider.ANTIGRAVITY) return ANTIGRAVITY_EFFORT_OPTIONS;
    if (engine === AgentProvider.PI) return PI_EFFORT_OPTIONS;
    return engine === AgentProvider.KIMI ? KIMI_EFFORT_OPTIONS : OPENCODE_EFFORT_OPTIONS;
  }
  const unique = [...new Set((exactModel.reasoningLevels ?? []).filter(Boolean))];
  return [
    { value: '', label: 'Default' },
    ...unique.map((level) => ({ value: level, label: effortLabel(level) })),
  ];
};

/** The level a session on `engine` actually runs `effort` at, as dispatch normalizes it by the same
 *  engine — so the pill never names a level the session would not get. */
export const normalizeEffortFor = (
  engine: AgentProvider,
  provider: string | null | undefined,
  effort: string,
  model?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
): string => {
  if (engine === AgentProvider.DSH || engine === AgentProvider.CURSOR || engine === AgentProvider.GROK) {
    return dshEffortOptions(model, modelCatalog, engine).some((option) => option.value === effort) ? effort : '';
  }
  // A level the declaring model lacks is not dropped but moved, exactly as dispatch moves it, so
  // the pill names the level the session actually runs at.
  const declared = declaredEffortLevels(engine, provider, model, configured);
  if (declared) {
    const claudeEffort = CLAUDE_EFFORT_OPTIONS.some((option) => option.value === effort) ? effort : '';
    return effortWithinDeclaredLevels(claudeEffort, declared);
  }
  if (engine === AgentProvider.CLAUDE) {
    return CLAUDE_EFFORT_OPTIONS.some((option) => option.value === effort) ? effort : '';
  }
  // Kimi's and Antigravity's closed vocabularies map first; the model's own list below has the
  // last word.
  const normalized =
    engine === AgentProvider.KIMI
      ? (KIMI_EFFORT_ALIASES[effort] ?? effort)
      : engine === AgentProvider.ANTIGRAVITY
        ? (ANTIGRAVITY_EFFORT_ALIASES[effort] ?? effort)
        : effort;
  const exactModel = modelDefinedEffortRow(engine, model, modelCatalog);
  // The heartbeat catalog is deliberately global, so a project-only model may be absent. Preserve
  // its variant only in that case; an exact row (including one with an empty variants object) is
  // authoritative.
  if (!exactModel) {
    if (engine === AgentProvider.ANTIGRAVITY) {
      return ANTIGRAVITY_EFFORT_OPTIONS.some((option) => option.value === normalized) ? normalized : '';
    }
    if (engine !== AgentProvider.CODEX) return normalized;
    return CODEX_EFFORT_OPTIONS.some((option) => option.value === normalized) ? normalized : '';
  }
  const levels = exactModel.reasoningLevels ?? [];
  return normalized === '' || levels.includes(normalized) ? normalized : '';
};

/** Resolve the effort shown by an interactive new-session composer.
 *
 * Picking an effort in any session writes the account preference as a last-picked default. Some
 * older workspaces still carry the per-workspace default that predated that preference; keep it as
 * a compatibility fallback only. Letting that stale value win would make a freshly picked effort
 * appear to revert the next time the composer opens. An explicit account Default ('') still wins. */
export const newSessionEffortFor = (
  engine: AgentProvider,
  provider: string | null | undefined,
  accountEffort?: string | null,
  workspaceEffort?: string | null,
  model?: string | null,
  modelCatalog?: RunnerModelCatalog | null,
  configured?: ConfiguredProvider[] | null,
): string =>
  normalizeEffortFor(engine, provider, accountEffort ?? workspaceEffort ?? '', model, modelCatalog, configured);

// The permission mode a new session of the workspace starts in.
export const MODE_OPTIONS = [
  { value: 'default', label: 'Default' },
  { value: 'plan', label: 'Plan' },
  { value: 'acceptEdits', label: 'Accept Edits' },
  { value: 'auto', label: 'Auto' },
  { value: 'dontAsk', label: "Don't Ask" },
  { value: 'bypassPermissions', label: 'Bypass' },
];

/** Whether Auto exists for `model` on `engine`. Defers to the same shared answer the server
 *  normalizes with, so the picker and dispatch cannot disagree about which sessions can have it; a
 *  key (or pool) on Claude Code owns its model space, which Claude's allow-list cannot speak for.
 *
 *  `modelCatalog` is the ASSIGNED runner's, and is where the answer now comes from: Claude gates
 *  Auto per model, and which models have it is a property of the CLI installed on that machine.
 *  Pass it wherever the runner is in view — exactly as the model list, the context window and the
 *  effort levels already do. Omitting it falls back to a list in the repo, which is how Opus 5.5
 *  came to be offered Default-only on runners whose CLI would have honored Auto. */
export const supportsAuto = (
  model: string,
  engine: AgentProvider,
  provider?: string | null,
  configured?: ConfiguredProvider[] | null,
  modelCatalog?: RunnerModelCatalog | null,
): boolean => autoAvailable(engine, model, !!configuredRow(provider, configured), modelCatalog);

/** Whether `engine` accepts this permission mode at all. DeepSeek Harness and Cursor CLI refuse modes
 *  outright (DSH_PERMISSION_MODES, CURSOR_PERMISSION_MODES — Cursor CLI's Default, which can't ask
 *  before an edit: the owner's choice D6), which the server enforces at admission: those are not
 *  offered rather than caveated, since the session would be rejected. */
export const permissionModeSupported = (mode: string, engine: AgentProvider): boolean =>
  engine === AgentProvider.DSH
    ? (DSH_PERMISSION_MODES as readonly string[]).includes(mode)
    : engine === AgentProvider.CURSOR
      ? (CURSOR_PERMISSION_MODES as readonly string[]).includes(mode)
      : engine === AgentProvider.PI
        ? (PI_PERMISSION_MODES as readonly string[]).includes(mode)
        : engine !== AgentProvider.GROK || (GROK_PERMISSION_MODES as readonly string[]).includes(mode);

/** The mode a session falls back to when its own can't run on `engine`: Default, except on Cursor CLI,
 *  which has none and starts a session in Accept Edits (CURSOR_DEFAULT_PERMISSION_MODE, as the server
 *  starts one nobody named a mode for). */
export const fallbackPermissionMode = (engine: AgentProvider): string =>
  engine === AgentProvider.CURSOR ? CURSOR_DEFAULT_PERMISSION_MODE : 'default';

/** The mode a composer may send on `engine`: the intent itself, unless the engine refuses it outright at
 *  admission (permissionModeSupported). Auto on a model with no Auto is not refused but run as Default by the
 *  server, which keeps the intent (docs/mocks/permission-mode-actual), so it is sent as picked. */
export const clampPermissionModeForEngine = (mode: string, engine: AgentProvider): string =>
  permissionModeSupported(mode, engine) ? mode : fallbackPermissionMode(engine);

// App defaults used when the user has set no preference of their own.
export const DEFAULT_MODEL = 'claude-opus-5';
export const DEFAULT_PERMISSION_MODE = 'auto';
