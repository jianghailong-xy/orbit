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

export type OrbitModelsStopCode = (typeof ORBIT_MODELS_FREE_REFUSALS)[keyof typeof ORBIT_MODELS_FREE_REFUSALS];

/** The refusal of a request that is too big for what is left, coded `USED_UP` as well. */
export const ORBIT_MODELS_TOO_LITTLE_LEFT =
  'Not enough Orbit models credit or balance remains for this request (at least 4,000 output tokens must fit).';

/** What the gateway says with each code. An engine passes the sentence on and drops the code, so the server reads it back. */
export const ORBIT_MODELS_STOP_MESSAGES: Readonly<Record<OrbitModelsStopCode, string>> = {
  ORBIT_MODELS_CREDIT_NONE: 'This account has no free credit for Orbit models.',
  ORBIT_MODELS_CREDIT_USED_UP: 'Your free use is finished.',
  ORBIT_MODELS_CREDIT_ENDED: `Your free use has ended: it lasts ${ORBIT_MODELS_CREDIT_DAYS} days.`,
  ORBIT_MODELS_CREDIT_HELD: 'What is left for Orbit models is held for your requests that are still running. Try again when they finish.',
  ORBIT_MODELS_FREE_DAILY_LIMIT: 'Free use of Orbit models has reached its limit for today. It opens again at 00:00 UTC.',
};

/** The code of the refusal a failed turn on Orbit models ended with, read from its error, or null for any other failure. */
export function orbitModelsStopCode(error: string | null | undefined): OrbitModelsStopCode | null {
  if (!error) return null;
  if (error.includes(ORBIT_MODELS_TOO_LITTLE_LEFT)) return ORBIT_MODELS_FREE_REFUSALS.USED_UP;
  return Object.values(ORBIT_MODELS_FREE_REFUSALS).find((code) => error.includes(ORBIT_MODELS_STOP_MESSAGES[code])) ?? null;
}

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
