// The official vendor catalogue. Connecting a provider picks one of these: the endpoint and the
// model list come from here, so the user only enters an API key. A configured provider keeps a
// link back to its preset (ModelProvider.presetSlug), and the server resolves that row's models
// and default model from this file on every read — which is what makes an entry added here reach
// providers that were configured months ago. Shared so the apiserver (the resolver) and the web
// form (the gallery) can never disagree; the native clients read the resolved rows off the API.
//
// Endpoints and model ids verified against vendor docs 2026-07; `outputPricePerMTok` read from
// models.dev 2026-11-11, which a refresh replaces. `brand`/`keyUrl` are for the web gallery only — they're here so adding a vendor stays a single-file edit.
//
// The model lists below are a floor, not the whole truth: a vendor the runtime CLI speaks to
// natively takes its list from that CLI (modelsFromRuntime), and every third-party vendor refreshes
// its own from models.dev (catalog). Both mean a model that ships after this build still reaches
// the pickers; what's written here is what a deployment falls back to.
export interface ProviderPresetModel {
  value: string;
  label: string;
  contextWindow?: number;
  /**
   * The SubAgent router's tier for this model (docs/subagent-design.md §4.2). Orbit's own judgement,
   * kept with the list: models.dev has no such field. A model without one ranks after every tiered one.
   */
  tier?: 'S' | 'M' | 'L' | 'XL';
  /** USD per million output tokens, from models.dev (`cost.output`): what Cost and the tie-breaks order keys by. */
  outputPricePerMTok?: number;
}

/**
 * Where a third-party vendor's model list refreshes itself from, so it stops going stale between
 * Orbit releases: models.dev (https://models.dev/api.json), a continuously updated third-party
 * mapping of provider → models that carries the id, display name and context window of each.
 *
 * The apiserver refreshes from it on boot and every few hours, and merges what it finds *over* the
 * preset's own `models` — which stay the floor: a shipped model is never dropped by a refresh, and
 * is all there is until one succeeds (or on a deployment that can't reach models.dev).
 */
export interface ProviderCatalogSource {
  /** This vendor's provider id in that catalogue, e.g. `moonshotai` for Kimi. */
  source: string;
  /** Which of its ids to keep — a vendor's full catalogue also carries translation, embedding and
   *  image models that a coding agent can't drive. */
  match: RegExp;
}

/** Brand mark for the vendor tile: a monogram over a two-stop gradient. */
export interface ProviderBrand {
  mono: string;
  from: string;
  to: string;
}

/**
 * One of a vendor's separate platforms. MiniMax, Z.AI/Zhipu and Moonshot each run an international
 * platform and a China one with their own accounts: a key made on one is refused (401) by the other,
 * so the form asks which one the key is from rather than leaving the endpoint to be retyped.
 */
export interface ProviderPresetRegion {
  id: 'global' | 'cn';
  /** The switch's word: "International" or "China". */
  label: string;
  /** The site its keys are made on, as people recognise it: "minimax.io", "minimaxi.com". */
  site: string;
  baseUrl: string;
  keyUrl: string;
}

export interface ProviderPreset {
  slug: string;
  label: string;
  baseUrl: string;
  models: ProviderPresetModel[];
  defaultModel: string;
  /**
   * The protocol the vendor's endpoint speaks, named by the engine that speaks it natively (the
   * key's `runtime` column, openCodeKeys.ts keyDialect): `claude` for Anthropic-compatible endpoints
   * (default), `codex` for endpoints that serve the OpenAI Responses API (OpenAI itself) — codex has
   * no other dialect since it dropped Chat Completions in February 2026 — `kimi` for Moonshot's own
   * API, and `antigravity` for Google's Gemini API. Which engines a key then runs on is the
   * compatibility table's (providerEngines.ts): that native one, OpenCode, and — for a DeepSeek
   * key — DeepSeek Harness. `cursor` is a Cursor User API Key, which Cursor CLI alone spends. `dsh` is
   * only the retired `deepseek-harness` preset's, kept until every deployment has folded those rows
   * into DeepSeek keys.
   */
  runtime?: 'claude' | 'codex' | 'kimi' | 'antigravity' | 'dsh' | 'cursor';
  /**
   * True when this vendor's endpoint IS the runtime CLI's own — Anthropic for `claude`, OpenAI
   * for `codex`, Gemini for `antigravity`. The runner probes those CLIs for their live model list
   * (see the runner's claude_models.go / codex_models.go / antigravity_models.go), so the picker
   * follows the installed CLI and nobody has to maintain a list that goes stale the day a model
   * ships. `models` below stays as the fallback for a runner whose probe hasn't landed yet, but it
   * is not editable in the UI. (DeepSeek Harness, the engine, reads its opaque ACP model values and
   * unknown context windows from its own runtime catalogue, whatever DeepSeek key it runs on.)
   *
   * A third-party Anthropic-compatible endpoint (DeepSeek, Moonshot, GLM…) is NOT this: the
   * runner's probe reports what its own CLI offers, which says nothing about what that vendor
   * serves. Those keep a maintained list.
   */
  modelsFromRuntime?: boolean;
  /**
   * Keeps a maintained list current on its own: the vendor's entry in the models.dev catalogue.
   * Set on every third-party vendor — they are exactly the ones the runner's CLI probe can say
   * nothing about, so without this their list only changes when somebody edits this file.
   */
  catalog?: ProviderCatalogSource;
  /**
   * Where this vendor's prices come from when its model list does not (modelsFromRuntime): its
   * models.dev provider id, and the USD per million output tokens of its current models as read there,
   * which a refresh replaces. The SubAgent router orders a key on its native engine by these
   * (docs/subagent-design.md §4.2); nothing else reads them.
   */
  prices?: { source: string; floor: Readonly<Record<string, number>> };
  /** Caveat shown under the Base URL (e.g. regional endpoint variants). */
  note?: string;
  /** Logo tile shown in the provider gallery and rows. */
  brand: ProviderBrand;
  /** Vendor console where the user mints an API key (rendered as a "Get your API key" link). */
  keyUrl?: string;
  /**
   * The vendor's platforms, when it runs more than one with separate keys, International first as
   * the switch shows them. One of them is what `baseUrl` and `keyUrl` above name; a provider's
   * region is read off its own base URL.
   */
  regions?: ProviderPresetRegion[];
  /**
   * The vendor's subscription for coding tools, which takes keys of its own: offered on this preset's
   * connect page as a second key type. `preset` is the preset its keys are connected with; `signIn` is
   * an engine whose own sign-in on a machine is the only way in (Kimi Code's chat API serves only the
   * coding agents it lists, which Kimi CLI is and Orbit's server is not; a Google account is spent only
   * by the Antigravity CLI it signs in to). `keyLabel` names the switch's other side, a plain key,
   * when "Pay as you go" would not say it.
   */
  codingPlan?: { label: string; preset: string } | { label: string; signIn: 'kimi' | 'antigravity'; keyLabel?: string };
  /** Set on a coding plan's preset: the pay-as-you-go preset it is the plan of, which it is grouped and offered with. */
  planOf?: string;
  /** The vendor's own rule for these keys, shown under the key field. */
  terms?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    slug: 'anthropic',
    label: 'Anthropic (Claude)',
    runtime: 'claude',
    baseUrl: 'https://api.anthropic.com',
    // Fallback only (modelsFromRuntime below): the runner's probe of the installed CLI leads.
    // It still has to name the current generation — this is what a runner with no catalogue yet
    // dispatches with, and DEFAULT_MODEL_BY_PROVIDER already puts the built-in engine on Opus 5.
    // The windows are not fallback-only, though: the context gauge reads a configured provider's
    // row ahead of its own table, so a wrong number here is what every Claude session displays.
    // Keep in sync with web's CONTEXT_WINDOW_BY_MODEL and Swift's knownContextWindow(for:).
    models: [
      { value: 'claude-opus-5', label: 'Claude Opus 5', contextWindow: 1_000_000 },
      { value: 'claude-sonnet-5', label: 'Claude Sonnet 5', contextWindow: 1_000_000 },
      { value: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', contextWindow: 200_000 },
    ],
    defaultModel: 'claude-opus-5',
    modelsFromRuntime: true,
    // models.dev, read 2026-11-11.
    prices: {
      source: 'anthropic',
      floor: {
        'claude-fable-5-2': 40, 'claude-opus-5-5': 20, 'claude-sonnet-5-5': 10, 'claude-haiku-5-5': 0.5,
        'claude-opus-5': 25, 'claude-sonnet-5': 10, 'claude-haiku-4-5-20251001': 5,
      },
    },
    brand: { mono: 'A', from: '#d97757', to: '#c15f3c' },
    keyUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    slug: 'openai',
    // Named for the CLI that drives it, matching "Anthropic (Claude)": what a user picks here is
    // which coding agent runs, and Codex is the one this vendor speaks to. The vendor keeps the
    // lead because the key, the billing and the console are all OpenAI's.
    label: 'OpenAI (Codex)',
    runtime: 'codex',
    baseUrl: 'https://api.openai.com/v1',
    // Without this the generic hint reads "OpenAI (Codex)'s OpenAI-compatible endpoint."
    note: "OpenAI's own API — the endpoint the Codex CLI talks to by default.",
    // The windows are OpenAI's (400k each). Codex reads its own; Claude Code on this key, through Orbit's gateway,
    // is told them as CLAUDE_CODE_MAX_CONTEXT_TOKENS, or it would assume 200k (design §4.5).
    models: [
      { value: 'gpt-5.1', label: 'GPT-5.1', contextWindow: 400_000 },
      { value: 'gpt-5.1-mini', label: 'GPT-5.1 mini', contextWindow: 400_000 },
    ],
    defaultModel: 'gpt-5.1',
    modelsFromRuntime: true,
    // models.dev, read 2026-11-11.
    prices: {
      source: 'openai',
      floor: { 'gpt-5.6': 20, 'gpt-5.6-sol': 20, 'gpt-5.6-terra': 12, 'gpt-5.6-luna': 1.2, 'gpt-5.5': 30, 'gpt-5.1': 10 },
    },
    brand: { mono: 'O', from: '#4b5158', to: '#1f2226' },
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    // `antigravity` is the built-in engine's slug, which this borrows: picking Gemini runs the
    // Antigravity CLI (agy) either way, on this key instead of one set on the runner. agy is given
    // the key and this endpoint as GEMINI_API_KEY / GOOGLE_GEMINI_BASE_URL and appends the
    // /v1beta/models/… path itself, so the base URL is the bare host.
    slug: 'gemini',
    label: 'Gemini',
    runtime: 'antigravity',
    baseUrl: 'https://generativelanguage.googleapis.com',
    // Fallback only (modelsFromRuntime below): the runner reports what `agy models` lists, one row
    // per model with its thinking levels folded out of the slug (`gemini-3.8-flash-high`), and
    // these are those rows as agy 1.2.16 lists them. agy refuses a model it doesn't list, so a
    // Gemini API id that agy doesn't know (gemini-2.5-pro) can't be offered here, and no models.dev
    // refresh is either. The default is the catalogue's first row, which is what a model-less
    // session runs once a runner has reported.
    models: [
      { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', contextWindow: 1_048_576 },
      { value: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash', contextWindow: 1_048_576 },
      { value: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', contextWindow: 1_048_576 },
      { value: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', contextWindow: 1_048_576 },
    ],
    defaultModel: 'gemini-3.8-flash',
    modelsFromRuntime: true,
    brand: { mono: 'G', from: '#4285f4', to: '#9b72cb' },
    keyUrl: 'https://aistudio.google.com/apikey',
    // The same Gemini quota is reached by signing in to the Antigravity CLI with Google on a machine:
    // offered beside the key so the two ways in are found in one place (docs/mocks/gemini-antigravity, board 2).
    codingPlan: { label: 'Google account', signIn: 'antigravity', keyLabel: 'API key' },
  },
  {
    slug: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/anthropic',
    models: [
      // DeepSeek's id for V4.1 Flash.
      { value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000, tier: 'M', outputPricePerMTok: 0.6 },
      { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', contextWindow: 1_000_000, tier: 'L', outputPricePerMTok: 1.98 },
      { value: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', contextWindow: 1_000_000, tier: 'M', outputPricePerMTok: 0.6 },
    ],
    defaultModel: 'deepseek-flash',
    catalog: { source: 'deepseek', match: /^deepseek-/ },
    brand: { mono: 'D', from: '#5b7cff', to: '#3a57e8' },
    keyUrl: 'https://platform.deepseek.com',
  },
  {
    // Retired: DeepSeek Harness is an engine, and runs on a DeepSeek key (`deepseek` above). Kept so a
    // row made from it before the split still reads as a DeepSeek key, until every deployment has
    // folded those rows in (docs/provider-engine-contract.md §1.4); a new one is stored as `deepseek`.
    slug: 'deepseek-harness',
    label: 'DeepSeek Harness',
    runtime: 'dsh',
    // The official API Key adapter speaks Messages, not Chat Completions (P0 contract §2).
    baseUrl: 'https://api.deepseek.com/anthropic',
    models: [],
    defaultModel: '',
    modelsFromRuntime: true,
    brand: { mono: 'D', from: '#5b7cff', to: '#3a57e8' },
    keyUrl: 'https://platform.deepseek.com',
  },
  {
    // `kimi` is reserved for the first-class Kimi runtime, which is what this borrows: picking
    // Kimi runs the Kimi CLI either way, on this key instead of the runner's own sign-in. The
    // CLI's env-backed provider (KIMI_MODEL_*) takes Moonshot's native API, not the
    // Anthropic-compatible shim other CLIs use, so this endpoint is the platform's own /v1.
    slug: 'moonshot',
    label: 'Kimi (Moonshot)',
    runtime: 'kimi',
    baseUrl: 'https://api.moonshot.ai/v1',
    models: [
      { value: 'kimi-k2.7-code', label: 'Kimi K2.7 Code', contextWindow: 256_000, tier: 'L', outputPricePerMTok: 4 },
      { value: 'kimi-k2.7-code-highspeed', label: 'Kimi K2.7 Code Highspeed', contextWindow: 256_000, tier: 'L', outputPricePerMTok: 8 },
      { value: 'kimi-k2.6', label: 'Kimi K2.6', contextWindow: 256_000, tier: 'M', outputPricePerMTok: 4 },
    ],
    defaultModel: 'kimi-k2.7-code',
    catalog: { source: 'moonshotai', match: /^kimi-/ },
    brand: { mono: 'K', from: '#3a3a3a', to: '#111111' },
    keyUrl: 'https://platform.moonshot.ai',
    codingPlan: { label: 'Kimi Code', signIn: 'kimi' },
    regions: [
      { id: 'global', label: 'International', site: 'moonshot.ai', baseUrl: 'https://api.moonshot.ai/v1', keyUrl: 'https://platform.moonshot.ai' },
      { id: 'cn', label: 'China', site: 'moonshot.cn', baseUrl: 'https://api.moonshot.cn/v1', keyUrl: 'https://platform.moonshot.cn' },
    ],
  },
  {
    // A Cursor User API Key, which Cursor CLI alone runs on (docs/cursor-runtime-contract.md §9): the
    // runner hands it to the CLI as CURSOR_API_KEY, which trades it for a token at this endpoint
    // itself. Not `cursor`, the engine's name, which no key may take. The models are Cursor CLI's ACP
    // catalogue on each runner — opaque variant values, read per key or account (contract §10) — so
    // none is listed here.
    slug: 'cursor-api',
    label: 'Cursor',
    runtime: 'cursor',
    baseUrl: 'https://api2.cursor.sh',
    models: [],
    defaultModel: '',
    modelsFromRuntime: true,
    brand: { mono: 'C', from: '#2b2b2b', to: '#000000' },
    keyUrl: 'https://cursor.com/dashboard',
  },
  {
    slug: 'glm',
    label: 'Z.AI (GLM)',
    baseUrl: 'https://api.z.ai/api/anthropic',
    models: [
      { value: 'glm-5.2', label: 'GLM-5.2', tier: 'L', outputPricePerMTok: 4.4 },
      { value: 'glm-4.7', label: 'GLM-4.7', tier: 'M', outputPricePerMTok: 2.2 },
    ],
    defaultModel: 'glm-5.2',
    // Z.AI ships as `zai` there; `zhipuai` is the CN sibling platform, on a different endpoint.
    catalog: { source: 'zai', match: /^glm-/ },
    brand: { mono: 'Z', from: '#33b6b0', to: '#1e8e8e' },
    keyUrl: 'https://z.ai',
    regions: [
      { id: 'global', label: 'International', site: 'z.ai', baseUrl: 'https://api.z.ai/api/anthropic', keyUrl: 'https://z.ai' },
      { id: 'cn', label: 'China', site: 'bigmodel.cn', baseUrl: 'https://open.bigmodel.cn/api/anthropic', keyUrl: 'https://open.bigmodel.cn' },
    ],
  },
  {
    slug: 'minimax',
    label: 'MiniMax',
    baseUrl: 'https://api.minimax.io/anthropic',
    models: [
      { value: 'MiniMax-M3', label: 'MiniMax-M3', contextWindow: 1_000_000, tier: 'L', outputPricePerMTok: 1.2 },
      { value: 'MiniMax-M2.7', label: 'MiniMax-M2.7', contextWindow: 204_800, tier: 'M', outputPricePerMTok: 1.2 },
      { value: 'MiniMax-M2.7-highspeed', label: 'MiniMax-M2.7 Highspeed', contextWindow: 204_800, tier: 'M', outputPricePerMTok: 2.4 },
    ],
    defaultModel: 'MiniMax-M2.7',
    catalog: { source: 'minimax', match: /^MiniMax-/ },
    brand: { mono: 'M', from: '#ff5b76', to: '#e11d48' },
    keyUrl: 'https://www.minimax.io',
    regions: [
      { id: 'global', label: 'International', site: 'minimax.io', baseUrl: 'https://api.minimax.io/anthropic', keyUrl: 'https://www.minimax.io' },
      { id: 'cn', label: 'China', site: 'minimaxi.com', baseUrl: 'https://api.minimaxi.com/anthropic', keyUrl: 'https://platform.minimaxi.com' },
    ],
  },
  {
    slug: 'qwen',
    label: 'Qwen (Model Studio)',
    baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic',
    models: [
      { value: 'qwen3.7-max', label: 'Qwen3.7 Max', tier: 'L', outputPricePerMTok: 7.5 },
      { value: 'qwen3.7-plus', label: 'Qwen3.7 Plus', tier: 'M', outputPricePerMTok: 1.6 },
      { value: 'qwen3.6-flash', label: 'Qwen3.6 Flash', tier: 'S', outputPricePerMTok: 1.5 },
    ],
    defaultModel: 'qwen3.7-max',
    catalog: { source: 'alibaba', match: /^qwen\d/ },
    brand: { mono: 'Q', from: '#7a72ff', to: '#4f46e5' },
    keyUrl: 'https://bailian.console.aliyun.com',
    codingPlan: { label: 'Coding Plan', preset: 'qwen-coding-plan' },
    // Model Studio's Beijing and Singapore regions issue separate keys; the preset's own is Beijing's.
    regions: [
      { id: 'global', label: 'International', site: 'alibabacloud.com', baseUrl: 'https://dashscope-intl.aliyuncs.com/apps/anthropic', keyUrl: 'https://modelstudio.console.alibabacloud.com' },
      { id: 'cn', label: 'China', site: 'aliyun.com', baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic', keyUrl: 'https://bailian.console.aliyun.com' },
    ],
  },
  {
    // Model Studio's Coding Plan: a subscription whose keys work only on its own endpoints, and only
    // for the models it lists (verified against Alibaba's Coding Plan docs 2026-11). The list is the
    // plan's, not the vendor's catalogue, which would offer models the plan refuses — so it has none.
    slug: 'qwen-coding-plan',
    label: 'Qwen Coding Plan',
    planOf: 'qwen',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    models: [
      { value: 'qwen3.7-plus', label: 'Qwen3.7 Plus', tier: 'L' },
      { value: 'qwen3.6-plus', label: 'Qwen3.6 Plus', tier: 'M' },
      { value: 'qwen3.5-plus', label: 'Qwen3.5 Plus', tier: 'M' },
      { value: 'kimi-k2.5', label: 'Kimi K2.5', tier: 'L' },
      { value: 'glm-5', label: 'GLM-5', tier: 'L' },
      { value: 'MiniMax-M2.5', label: 'MiniMax-M2.5', tier: 'M' },
    ],
    defaultModel: 'qwen3.7-plus',
    terms: 'Alibaba allows Coding Plan keys in interactive coding tools only, not in automated scripts or app backends.',
    brand: { mono: 'Q', from: '#7a72ff', to: '#4f46e5' },
    keyUrl: 'https://bailian.console.aliyun.com',
    regions: [
      { id: 'global', label: 'International', site: 'alibabacloud.com', baseUrl: 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic', keyUrl: 'https://modelstudio.console.alibabacloud.com' },
      { id: 'cn', label: 'China', site: 'aliyun.com', baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic', keyUrl: 'https://bailian.console.aliyun.com' },
    ],
  },
];

/** The preset a configured provider follows, or undefined for a self-maintained one. */
export function providerPreset(presetSlug?: string | null): ProviderPreset | undefined {
  return presetSlug ? PROVIDER_PRESETS.find((p) => p.slug === presetSlug) : undefined;
}

const sameUrl = (a: string, b: string) => a.trim().replace(/\/+$/, '').toLowerCase() === b.trim().replace(/\/+$/, '').toLowerCase();

/** Which of the preset's platforms a base URL is, or undefined for a vendor with one, or a URL typed by hand. */
export function presetRegionOf(preset: ProviderPreset | undefined, baseUrl: string): ProviderPresetRegion | undefined {
  return preset?.regions?.find((r) => sameUrl(r.baseUrl, baseUrl));
}

/**
 * The vendor platform a base URL belongs to and its other ones, found by the URL alone: what the
 * connection test tries a refused key on, since the request names only the endpoint.
 */
export function regionSiblings(baseUrl: string): { preset: ProviderPreset; region: ProviderPresetRegion; others: ProviderPresetRegion[] } | undefined {
  for (const preset of PROVIDER_PRESETS) {
    const region = presetRegionOf(preset, baseUrl);
    if (region) return { preset, region, others: preset.regions!.filter((r) => r !== region) };
  }
  return undefined;
}
