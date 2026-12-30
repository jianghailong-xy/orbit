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

/**
 * The free credit a person can accept once (docs/orbit-models-design.md §6.1), in whole millionths: $0.50. ¥3.50 joins it
 * with the yuan prices.
 */
export const ORBIT_MODELS_CREDIT_USD = 500_000;

/** How long the free credit lasts from its acceptance. */
export const ORBIT_MODELS_CREDIT_DAYS = 30;

/** A person's free credit, as POST /api/orbit-models/credit answers it. */
export interface OrbitModelsCredit {
  currency: OrbitModelsCurrency;
  /** What was given, in whole millionths of the currency, serialized as a decimal string. */
  amount: string;
  acceptedAt: string;
  endsAt: string;
}

/**
 * Why the gateway refuses a request on the free credit, as `error.code` beside `billing_error`. Every one is a 402, which
 * ends the turn at once.
 */
export const ORBIT_MODELS_FREE_REFUSALS = {
  /** The account has no free credit: nobody accepted it, or it is a team's. */
  NONE: 'ORBIT_MODELS_CREDIT_NONE',
  USED_UP: 'ORBIT_MODELS_CREDIT_USED_UP',
  /** Its 30 days are over. */
  ENDED: 'ORBIT_MODELS_CREDIT_ENDED',
  /** What is left is held for the account's requests that are still running. */
  HELD: 'ORBIT_MODELS_CREDIT_HELD',
  /** All free use of the server has reached its limit for this UTC day. */
  DAILY_LIMIT: 'ORBIT_MODELS_FREE_DAILY_LIMIT',
} as const;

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
