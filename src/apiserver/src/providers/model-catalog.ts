import { PROVIDER_PRESETS, type ProviderPreset, type ProviderPresetModel } from '@orbit/shared';

/**
 * The live model catalogue for third-party vendors, refreshed from models.dev.
 *
 * A preset's own `models` list only changes when someone edits it and ships a release, which is how
 * a vendor's new flagship ends up missing from the picker for weeks. Each third-party preset names
 * its models.dev counterpart (ProviderPreset.catalog); ModelCatalogService fetches that catalogue
 * periodically and parks the result here, and every read of a preset-backed provider goes through
 * `catalogModels` — so a model that shipped after this build reaches web, iOS and macOS without a
 * release, exactly as the runtime-CLI probe already does for Anthropic and OpenAI.
 *
 * Process-wide rather than injected: the resolvers that need it (preset-overlay, and through it the
 * dispatch path in custom-provider) are pure functions called from everywhere, and this is a cache
 * of a public document — nothing per-request, per-user or secret passes through it.
 */

/** What a refresh contributes per vendor, newest first. Enough to cover a vendor's current
 *  generation without turning the picker into its full back catalogue. */
const PER_VENDOR_LIMIT = 6;

/** The models.dev fields we read; its api.json carries much more per model. */
interface CatalogEntry {
  id?: unknown;
  name?: unknown;
  tool_call?: unknown;
  reasoning?: unknown;
  release_date?: unknown;
  modalities?: { input?: unknown; output?: unknown };
  limit?: { context?: unknown; output?: unknown };
  cost?: { input?: unknown; output?: unknown; cache_read?: unknown; cache_write?: unknown };
}

/** Rich per-model metadata parsed from models.dev for engines like PI that synthesize `models.json`. */
export interface ModelSpecMetadata {
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  input?: Array<'text' | 'image'>;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/** Per-preset, per-model metadata from the last refresh. */
export type ModelMetadataMap = Map<string, Map<string, ModelSpecMetadata>>;

let liveMetadata: ModelMetadataMap = new Map();

/** Install the per-model metadata a refresh read. */
export function setModelMetadata(next: ModelMetadataMap): void {
  liveMetadata = next;
}

/** Rich metadata for `model` on `preset`, when the last models.dev refresh provided it. */
export function catalogModelMetadata(preset: ProviderPreset, model: string): ModelSpecMetadata | undefined {
  return liveMetadata.get(preset.slug)?.get(model);
}

/** Parse per-model metadata (contextWindow, maxTokens, cost, reasoning, input modalities) from models.dev
 *  for every preset backed by a `catalog` or `prices` source. */
export function parseModelMetadata(payload: unknown, presets: ProviderPreset[] = PROVIDER_PRESETS): ModelMetadataMap {
  const metadata: ModelMetadataMap = new Map();
  if (!payload || typeof payload !== 'object') return metadata;
  const vendors = payload as Record<string, { models?: Record<string, CatalogEntry> } | undefined>;
  const nonNeg = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
  const posInt = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
  for (const preset of presets) {
    const source = preset.catalog?.source ?? preset.prices?.source;
    const models = source ? vendors[source]?.models : undefined;
    if (!models || typeof models !== 'object') continue;
    const byModel = new Map<string, ModelSpecMetadata>();
    for (const m of Object.values(models)) {
      if (typeof m?.id !== 'string' || !m.id) continue;
      const contextWindow = posInt(m.limit?.context);
      const maxTokens = posInt(m.limit?.output);
      const inputCost = nonNeg(m.cost?.input);
      const outputCost = nonNeg(m.cost?.output);
      const cacheRead = nonNeg(m.cost?.cache_read);
      const cacheWrite = nonNeg(m.cost?.cache_write);
      const hasCost = inputCost !== undefined || outputCost !== undefined || cacheRead !== undefined || cacheWrite !== undefined;
      const inputMods = Array.isArray(m.modalities?.input)
        ? m.modalities!.input.filter((v): v is 'text' | 'image' => v === 'text' || v === 'image')
        : undefined;
      const spec: ModelSpecMetadata = {
        ...(typeof m.name === 'string' && m.name.trim() ? { name: m.name.trim() } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(maxTokens ? { maxTokens } : {}),
        ...(typeof m.reasoning === 'boolean' ? { reasoning: m.reasoning } : {}),
        ...(inputMods && inputMods.length > 0 ? { input: [...new Set(inputMods)] } : {}),
        ...(hasCost
          ? {
              cost: {
                input: inputCost ?? 0,
                output: outputCost ?? 0,
                cacheRead: cacheRead ?? 0,
                cacheWrite: cacheWrite ?? 0,
              },
            }
          : {}),
      };
      if (Object.keys(spec).length > 0) byModel.set(m.id, spec);
    }
    if (byModel.size > 0) metadata.set(preset.slug, byModel);
  }
  return metadata;
}

/** Resolved model lists by preset slug. A slug is absent until a refresh finds models for it. */
export type ModelCatalog = Map<string, ProviderPresetModel[]>;

let live: ModelCatalog = new Map();

/** Install the result of a refresh. */
export function setModelCatalog(next: ModelCatalog): void {
  live = next;
}

/** The models a preset offers right now: its last refresh, else the list it ships with. */
export function catalogModels(preset: ProviderPreset): ProviderPresetModel[] {
  return live.get(preset.slug) ?? preset.models;
}

/**
 * The model a provider following this preset dispatches with: the newest one the vendor offers.
 *
 * Following the catalogue means following it all the way — a vendor's new flagship becomes the
 * default the day it lands, without anyone editing a provider. A row that wants to stay on a
 * specific model takes ownership of its list (followsPreset false), which is the same escape hatch
 * that governs the models themselves.
 *
 * Only a refresh moves this. The shipped `defaultModel` is a deliberate pick (MiniMax ships M2.7 as
 * its default over the newer M3), so it stands until there is live data to prefer.
 */
export function catalogDefaultModel(preset: ProviderPreset): string {
  return live.get(preset.slug)?.[0]?.value ?? preset.defaultModel;
}

/** USD per million output tokens by model id, for each preset with a `prices` source, from the last refresh. */
export type ModelPrices = Map<string, Map<string, number>>;

let livePrices: ModelPrices = new Map();

/** Install the prices a refresh read. */
export function setModelPrices(next: ModelPrices): void {
  livePrices = next;
}

/** What one more million output tokens of `model` cost on this preset's key: the last refresh, else the shipped floor. */
export function presetModelPrice(preset: ProviderPreset, model: string): number | undefined {
  return livePrices.get(preset.slug)?.get(model) ?? preset.prices?.floor[model];
}

/** The models.dev output price of every model of each preset with a `prices` source. Malformed entries are skipped. */
export function parseModelPrices(payload: unknown, presets: ProviderPreset[] = PROVIDER_PRESETS): ModelPrices {
  const prices: ModelPrices = new Map();
  if (!payload || typeof payload !== 'object') return prices;
  const vendors = payload as Record<string, { models?: Record<string, CatalogEntry> } | undefined>;
  for (const preset of presets) {
    const models = preset.prices ? vendors[preset.prices.source]?.models : undefined;
    if (!models || typeof models !== 'object') continue;
    const byModel = new Map<string, number>();
    for (const m of Object.values(models)) {
      const price = m?.cost?.output;
      if (typeof m?.id === 'string' && typeof price === 'number' && Number.isFinite(price) && price >= 0) byModel.set(m.id, price);
    }
    if (byModel.size > 0) prices.set(preset.slug, byModel);
  }
  return prices;
}

/** What each preset offers right now, for the connect form — which is offering a vendor's models
 *  rather than resolving a saved row, and so can't get this from a provider. */
export function presetCatalog(presets: ProviderPreset[] = PROVIDER_PRESETS): Record<string, PresetCatalogEntry> {
  return Object.fromEntries(
    presets.map((p) => [p.slug, { models: catalogModels(p), defaultModel: catalogDefaultModel(p) }]),
  );
}

export interface PresetCatalogEntry {
  models: ProviderPresetModel[];
  defaultModel: string;
}

/** A value that changes exactly when the offered models do — what a refresh compares to decide
 *  whether anything is worth pushing to connected clients. */
export function catalogFingerprint(catalog: ModelCatalog): string {
  return JSON.stringify([...catalog.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Turn a models.dev api.json payload into per-preset model lists.
 *
 * Merges rather than replaces: the vendor's newest models lead, and anything the preset ships that
 * the refresh didn't surface is kept after them. That keeps a configured provider's pinned default
 * alive (it is always one of the shipped ids) and means a catalogue that renames or retires an id
 * can't empty a picker — the cost being that a genuinely withdrawn model lingers, which is where a
 * hand-maintained list already leaves us.
 *
 * Anything malformed is skipped rather than thrown on: this parses a document we don't control, and
 * the fallback for a vendor it says nothing usable about is the list we shipped.
 */
export function parseModelCatalog(payload: unknown, presets: ProviderPreset[] = PROVIDER_PRESETS): ModelCatalog {
  const catalog: ModelCatalog = new Map();
  if (!payload || typeof payload !== 'object') return catalog;
  const vendors = payload as Record<string, { models?: Record<string, CatalogEntry> } | undefined>;
  for (const preset of presets) {
    if (!preset.catalog) continue;
    const models = vendors[preset.catalog.source]?.models;
    if (!models || typeof models !== 'object') continue;
    // A shipped model's tier is Orbit's own judgement, which models.dev does not carry: kept across a
    // refresh, beside the price the refresh brings.
    const tiers = new Map(preset.models.map((m) => [m.value, m.tier]));
    const fresh = Object.values(models)
      .filter((m) => usable(m, preset.catalog!.match))
      .sort(byNewest)
      .slice(0, PER_VENDOR_LIMIT)
      .map((m) => {
        const model = toPresetModel(m);
        const tier = tiers.get(model.value);
        return tier ? { ...model, tier } : model;
      });
    // Nothing recognizable for this vendor (a renamed source, a shape we don't understand) — leave
    // the slug unset so reads keep falling back to the shipped list.
    if (fresh.length === 0) continue;
    const seen = new Set(fresh.map((m) => m.value));
    catalog.set(preset.slug, [...fresh, ...preset.models.filter((m) => !seen.has(m.value))]);
  }
  return catalog;
}

/** A model a coding workspace can actually be pointed at: this vendor's, tool-calling, text out. */
function usable(m: CatalogEntry, match: RegExp): boolean {
  if (typeof m.id !== 'string' || !match.test(m.id)) return false;
  if (m.tool_call !== true) return false;
  const output = m.modalities?.output;
  return Array.isArray(output) && output.length === 1 && output[0] === 'text';
}

// Newest first — and the head of this order is what a following provider dispatches with, so the
// tie-break matters. Dates are ISO-ish strings of varying precision ("2026-01" alongside
// "2026-01-19"), which compare correctly as text; an entry without one sorts last. A vendor ships
// its variants on the same day as the model they derive from (`gemini-3.6-flash` with
// `gemini-3.5-flash-lite`, `kimi-k2.7-code` with `kimi-k2.7-code-highspeed`), and a variant is the
// base id plus a suffix — so on a tie the shorter id is the one to lead with.
function byNewest(a: CatalogEntry, b: CatalogEntry): number {
  const da = typeof a.release_date === 'string' ? a.release_date : '';
  const db = typeof b.release_date === 'string' ? b.release_date : '';
  const ia = String(a.id);
  const ib = String(b.id);
  return db.localeCompare(da) || ia.length - ib.length || ia.localeCompare(ib);
}

function toPresetModel(m: CatalogEntry): ProviderPresetModel {
  const id = m.id as string;
  const context = m.limit?.context;
  const price = m.cost?.output;
  return {
    value: id,
    label: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id,
    ...(typeof context === 'number' && context > 0 ? { contextWindow: context } : {}),
    ...(typeof price === 'number' && Number.isFinite(price) && price >= 0 ? { outputPricePerMTok: price } : {}),
  };
}
