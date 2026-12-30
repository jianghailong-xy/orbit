/**
 * The models Orbit offers on a key of its own, and what a person pays for them (docs/orbit-models-design.md §4).
 * Everybody pays one price at all hours: DeepSeek's off-peak price.
 */
export interface OrbitModel {
  /** The one name the gateway accepts, and what it asks DeepSeek for. */
  value: string;
  label: string;
  contextWindow: number;
}

export const ORBIT_MODELS: readonly OrbitModel[] = [
  { value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000 },
];

/** The model of exactly this name, or undefined: no other spelling or alias is one of Orbit's. */
export function orbitModel(value: unknown): OrbitModel | undefined {
  return ORBIT_MODELS.find((model) => model.value === value);
}

/**
 * A price for a million tokens, in whole millionths of the currency, so that what is charged is exact:
 * 150_000 is 0.15.
 */
export interface OrbitModelPrice {
  cachedInput: number;
  /** Input that did not come from the cache. */
  input: number;
  output: number;
}

/** A list for each currency an account can be billed in. The yuan prices are not set yet. */
export const ORBIT_MODEL_PRICES: { USD: Readonly<Record<string, OrbitModelPrice>>; CNY: Readonly<Record<string, OrbitModelPrice>> | null } = {
  USD: { 'deepseek-flash': { cachedInput: 3_000, input: 150_000, output: 600_000 } },
  CNY: null,
};

export type OrbitModelsCurrency = 'USD' | 'CNY';

/** One UTC day's settled Orbit models use, for administrators (docs/orbit-models-design.md §4, §5.3). */
export interface OrbitModelsAdminDay {
  /** YYYY-MM-DD in UTC. */
  day: string;
  requests: number;
  peakRequests: number;
  /** Settled charges in whole millionths per currency, serialized as decimal strings (never summed across currencies). */
  charges: Record<string, string>;
  /** DeepSeek's estimated USD cost in whole millionths, serialized as a decimal string. */
  deepseekCostUsd: string;
}

export interface OrbitModelsAdminUsage {
  days: OrbitModelsAdminDay[];
}
