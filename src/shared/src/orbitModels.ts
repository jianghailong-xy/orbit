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

export type OrbitModelsCurrency = 'USD' | 'CNY';

/** A list for each currency an account can be billed in: DeepSeek's own off-peak prices in it. */
export const ORBIT_MODEL_PRICES: Readonly<Record<OrbitModelsCurrency, Readonly<Record<string, OrbitModelPrice>>>> = {
  USD: { 'deepseek-flash': { cachedInput: 3_000, input: 150_000, output: 600_000 } },
  CNY: { 'deepseek-flash': { cachedInput: 20_000, input: 1_000_000, output: 4_000_000 } },
};

/** The free credit a person can accept once (docs/orbit-models-design.md §6.1), in whole millionths: $0.50 or ¥3.50. */
export const ORBIT_MODELS_CREDIT_USD = 500_000;
export const ORBIT_MODELS_CREDIT_CNY = 3_500_000;

/** The most an owner may set as what Orbit models cost a month (docs/orbit-models-design.md §4), in units of the currency. */
export const ORBIT_MODELS_MAX_MONTHLY_LIMIT: Readonly<Record<OrbitModelsCurrency, number>> = { USD: 100, CNY: 700 };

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

/** The same for a request that the balance would pay for, once an owner has turned that on. */
export const ORBIT_MODELS_BALANCE_REFUSALS = {
  /** What is available of the balance does not cover the request. */
  EMPTY: 'ORBIT_MODELS_BALANCE_EMPTY',
  /** What is left of the account's own monthly limit does not. */
  LIMIT: 'ORBIT_MODELS_MONTHLY_LIMIT',
} as const;

export type OrbitModelsStopCode =
  | (typeof ORBIT_MODELS_FREE_REFUSALS)[keyof typeof ORBIT_MODELS_FREE_REFUSALS]
  | (typeof ORBIT_MODELS_BALANCE_REFUSALS)[keyof typeof ORBIT_MODELS_BALANCE_REFUSALS];

export const ORBIT_MODELS_STOP_CODES: readonly OrbitModelsStopCode[] = [
  ...Object.values(ORBIT_MODELS_FREE_REFUSALS), ...Object.values(ORBIT_MODELS_BALANCE_REFUSALS),
];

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
  ORBIT_MODELS_BALANCE_EMPTY: 'What is available of this account\'s balance does not cover more use of Orbit models.',
  ORBIT_MODELS_MONTHLY_LIMIT: 'Orbit models have reached the most this account lets them cost in a month.',
};

/** The code of the refusal a failed turn on Orbit models ended with, read from its error, or null for any other failure. */
export function orbitModelsStopCode(error: string | null | undefined): OrbitModelsStopCode | null {
  if (!error) return null;
  if (error.includes(ORBIT_MODELS_TOO_LITTLE_LEFT)) return ORBIT_MODELS_FREE_REFUSALS.USED_UP;
  return ORBIT_MODELS_STOP_CODES.find((code) => error.includes(ORBIT_MODELS_STOP_MESSAGES[code])) ?? null;
}

/**
 * Paying for Orbit models from an account's balance, as `GET` and `PUT /api/account/orbit-models` answer it to an owner
 * (docs/orbit-models-design.md §6.2). Amounts are in the account's currency.
 */
export interface OrbitModelsBillingView {
  /** Null for an account that never had a plan or a balance, which has nothing to pay from. */
  currency: OrbitModelsCurrency | null;
  paying: boolean;
  /** The most they may cost in a period. Null until one was set. */
  monthlyLimit: number | null;
  /** Work goes on with Orbit models when the account's own quota runs out. */
  continueOnQuota: boolean;
  /** What the balance has paid for in this period, with what is held for requests still running. */
  used: number;
  /** Start of the billing period (or UTC calendar month without one). */
  periodStartsAt?: string | null;
  /** When the limit starts again: at the end of the billing period, or of the calendar month (UTC) without one. */
  periodEndsAt: string | null;
  /** Money kept aside for the next renewal of the paid plan, untouched by extra usage or Orbit models. */
  keptForRenewal?: number;
  /** What is available on the balance for Orbit models after subtracting keptForRenewal (before the monthly limit). */
  spendable?: number;
  /** The renewing paid plan name and date when keptForRenewal > 0. */
  renewalPlan?: 'PRO' | 'TEAM' | null;
  renewalEndsAt?: string | null;
  /** Distinct sessions that used Orbit models in the current period (or on the free credit). */
  sessions?: number;
  /** Free credit summary for personal accounts that accepted it. */
  freeCredit?: {
    currency: OrbitModelsCurrency;
    amount: number;
    used: number;
    endsAt: string;
  } | null;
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
