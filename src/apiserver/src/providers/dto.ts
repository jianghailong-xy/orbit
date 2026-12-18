import { CURSOR_KEY_CHECK_STATES } from '@orbit/shared';
import {
  ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, MaxLength, Min, MinLength,
} from 'class-validator';
import { IsPublicId } from '../common/public-id';

// Custom providers borrow one of the configurable runtimes: `claude` for Anthropic-compatible endpoints,
// `codex` for endpoints that serve the OpenAI Responses API (OpenAI itself; codex dropped Chat
// Completions in February 2026, so a Chat Completions-only endpoint cannot run on it), `kimi` for
// Moonshot's own API, `antigravity` for Google's Gemini API. The runner translates a codex provider's
// OPENAI_BASE_URL into codex `-c model_providers.*` overrides (wire_api="responses"), a kimi
// provider's key into the CLI's KIMI_MODEL_* provider, and hands an antigravity provider's key and
// endpoint to agy as GEMINI_API_KEY / GOOGLE_GEMINI_BASE_URL. `dsh` uses the dedicated Harness
// API-key provider through ORBIT_DSH_API_KEY / ORBIT_DSH_BASE_URL and ACP model options. `cursor` is
// a Cursor User API Key, which only Cursor CLI spends: the runner hands it over as CURSOR_API_KEY
// (docs/cursor-runtime-contract.md §16.3), and nothing on this side ever calls an endpoint with it.
// This is the runtime a row *borrows*; `kimi`, `antigravity` and `cursor` remain reserved as provider
// SLUGS (provider-slug.ts), so a configured row can run on their CLIs without claiming the built-in
// engine's identity.
const RUNTIMES = ['claude', 'codex', 'kimi', 'antigravity', 'dsh', 'cursor', 'grok'];

export class CreateModelProviderDto {
  /** Preferred dispatch identifier. Normally omitted: the server derives one from the preset or
   *  the label and suffixes it until it's free, since nothing outside the DB refers to it. */
  @IsOptional() @IsString() slug?: string;
  @IsString() @MinLength(1) label!: string;
  @IsOptional() @IsIn(RUNTIMES) runtime?: string;
  @IsString() @MinLength(1) baseUrl!: string;
  /** Plaintext provider API key; stored AES-GCM encrypted, never returned to the browser. */
  @IsString() @MinLength(1) apiKey!: string;
  /** Picker model list: [{ value, label, contextWindow? }]. Ignored when following a preset.
   *  dsh requires an empty list because its ACP catalogue supplies opaque model selections. */
  @IsOptional() @IsArray() models?: { value: string; label: string; contextWindow?: number }[];
  @IsOptional() @IsString() defaultModel?: string;
  /** The vendor preset (@orbit/shared PROVIDER_PRESETS) this provider is being created from: its
   *  identity for life. */
  @IsOptional() @IsString() presetSlug?: string;
  /** Whether that preset also owns the model list — the default when a preset is named. Pass false
   *  to start out maintaining it yourself. */
  @IsOptional() @IsBoolean() followsPreset?: boolean;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

// A runner's answer about the Cursor key a session of its own runs on (POST
// /runner/sessions/:id/cursor-key-check): what `agent models` said, and which key it asked with, by
// fingerprint — never the key.
export class CursorKeyCheckDto {
  @IsIn([...CURSOR_KEY_CHECK_STATES]) state!: string;
  @IsString() @Matches(/^[0-9a-f]{16}$/) keyFingerprint!: string;
}

// A runner's answer about a Cursor key it was handed on a heartbeat to check (POST
// /runner/cursor-key-check-result): the check it answers, what `agent models` said, and the key it asked
// with, by fingerprint — never the key.
export class CursorKeyCheckResultDto {
  @IsString() @Matches(/^[0-9a-f]{32}$/) checkId!: string;
  @IsIn([...CURSOR_KEY_CHECK_STATES]) state!: string;
  @IsString() @Matches(/^[0-9a-f]{16}$/) keyFingerprint!: string;
}

// Validate an endpoint + freshly-typed key before saving. Stateless: nothing is persisted.
export class TestModelProviderDto {
  @IsString() @MinLength(1) baseUrl!: string;
  @IsString() @MinLength(1) apiKey!: string;
  /** Model to probe with; the picker sends the default (or the first) model. */
  @IsOptional() @IsString() model?: string;
  /** Which dialect to probe: claude → Anthropic Messages, codex → OpenAI Responses, kimi → OpenAI
   *  Chat Completions, antigravity → Gemini generateContent — the endpoint that runtime's CLI will
   *  actually call. */
  @IsOptional() @IsIn(RUNTIMES) runtime?: string;
}

/** Testing a saved key (POST /providers/mine/:id/test, POST /runner/providers/:slug/test): the key and
 *  endpoint are the row's own; only the model to ask with may be named. */
export class TestStoredProviderDto {
  @IsOptional() @IsString() model?: string;
}

export class UpdateModelProviderDto {
  @IsOptional() @IsString() @MinLength(1) label?: string;
  @IsOptional() @IsIn(RUNTIMES) runtime?: string;
  @IsOptional() @IsString() @MinLength(1) baseUrl?: string;
  /** Omit to keep the stored key; provide to rotate it. */
  @IsOptional() @IsString() @MinLength(1) apiKey?: string;
  @IsOptional() @IsArray() models?: { value: string; label: string; contextWindow?: number }[];
  @IsOptional() @IsString() defaultModel?: string;
  /** Hand the model list back to the row (false) or to its preset (true); omit to leave ownership
   *  as it is. The vendor identity itself is fixed at creation. */
  @IsOptional() @IsBoolean() followsPreset?: boolean;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

/** PATCH /providers/mine/:id/model-tier (docs/subagent-design.md §7): the owner's SubAgent tier for one model of
 *  the key, or null to clear it. Human-only: no runner door takes it. */
export class UpdateProviderModelTierDto {
  @IsString() @MinLength(1) @MaxLength(200) model!: string;
  @IsOptional() @IsIn(['S', 'M', 'L', 'XL']) tier!: 'S' | 'M' | 'L' | 'XL' | null;
}

// An account pool: several of the caller's own subscription providers, dispatched under one slug of
// the pool's own, which the server derives from the label the way it derives a provider's.
export class CreateProviderPoolDto {
  @IsString() @MinLength(1) label!: string;
  /** The providers it starts with. Each must pass the admission a later add does; one that fails
   *  refuses the whole create. */
  @IsOptional() @IsArray() @IsPublicId({ each: true }) providerIds?: string[];
  /** What the pool runs on: `claude` (the default) is the 0265 pool of the caller's own Claude
   *  subscription providers; `codex` (migration 0323) is a pool of the caller's own that holds one
   *  ChatGPT login this server signs in and keeps, and so starts with no members at all. */
  @IsOptional() @IsIn(['claude', 'codex']) engine?: string;
}

export class AddProviderPoolMemberDto {
  @IsPublicId() providerId!: string;
}

// A shared pool (migration 0321): organization/project OpenAI keys several people run Codex on, through
// the pool gateway. Its slug is derived from the label the way an account pool's is.
export class CreateSharedPoolDto {
  @IsString() @MinLength(1) label!: string;
}

// What an admin may change of the pool itself: its name and its two rules. Omitted fields stay.
export class UpdateSharedPoolDto {
  @IsOptional() @IsString() @MinLength(1) label?: string;
  @IsOptional() @IsBoolean() membersCanAdd?: boolean;
  // Migration 0371: whether a member may sign a ChatGPT account of their own in. Its own rule, beside the
  // keys' — an admin of the pool always may.
  @IsOptional() @IsBoolean() membersCanAddAccounts?: boolean;
  @IsOptional() @IsBoolean() ownKeyFirst?: boolean;
}

const POOL_ROLES = ['ADMIN', 'MEMBER'];

// A person an admin adds, by the email of their Orbit account.
export class AddSharedPoolPersonDto {
  @IsString() @MinLength(3) email!: string;
  @IsOptional() @IsIn(POOL_ROLES) role?: string;
}

export class UpdateSharedPoolPersonDto {
  @IsIn(POOL_ROLES) role!: string;
}

// A key put in by the caller, who is its contributor. `apiKey` is plaintext here and nowhere after: it is
// stored encrypted and no response carries it (SharedPoolsService.addKey).
export class AddPoolKeyDto {
  @IsString() @MinLength(1) label!: string;
  @IsString() @MinLength(1) apiKey!: string;
  /** Whole US dollars a calendar month everyone else may spend on it; omit or null for no cap. */
  @IsOptional() @IsInt() @Min(0) shareCap?: number | null;
}

// What the contributor may change of their key. Omitted fields stay; `shareCap: null` removes the cap.
export class UpdatePoolKeyDto {
  @IsOptional() @IsString() @MinLength(1) label?: string;
  @IsOptional() @IsInt() @Min(0) shareCap?: number | null;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

// A new secret for a key — what an INVALID key needs, from its contributor or an admin.
export class ReplacePoolKeyDto {
  @IsString() @MinLength(1) apiKey!: string;
}

// Admin → Model tiers (docs/model-tier-table-design.md §7.1). The shapes are checked here; which sizes and efforts
// exist, a real date and an id already in another row are AdminModelTiersService's.
export class CreateModelTierDto {
  @IsString() @MinLength(1) name!: string;
  /** The model's spellings, at least one. */
  @IsArray() @ArrayNotEmpty() @IsString({ each: true }) ids!: string[];
  /** Size (`S`, `M`, `L`, `XL`) → effort, at least one. */
  @IsObject() tiers!: Record<string, string>;
  /** `YYYY-MM-DD`; null or absent: not measured. */
  @IsOptional() @IsString() measuredOn?: string | null;
}

/** POST /runner/model-tiers (`model_tier_add`): no measuredOn and no position, which this door never sets. */
export class AddModelTierDto {
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(200, { each: true }) ids!: string[];
  @IsObject() tiers!: Record<string, string>;
  @IsString() @MinLength(1) @MaxLength(2000) sourceUrl!: string;
}

export class UpdateModelTierDto {
  @IsOptional() @IsString() @MinLength(1) name?: string;
  @IsOptional() @IsArray() @ArrayNotEmpty() @IsString({ each: true }) ids?: string[];
  @IsOptional() @IsObject() tiers?: Record<string, string>;
  /** Null clears it. */
  @IsOptional() @IsString() measuredOn?: string | null;
}

/** PATCH /admin/model-tiers/adaptive (docs/model-tier-adaptive-design.md §7.1): the switches to set, at least one. */
export class UpdateModelTierAdaptiveDto {
  /** Adaptive tiers, the main switch. */
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() tierTrials?: boolean;
  /** Own-tier exploration. */
  @IsOptional() @IsBoolean() exploration?: boolean;
}

export class OrderModelTiersDto {
  /** Every row's id, in the new order. */
  @IsArray() @IsPublicId({ each: true }) ids!: string[];
}
