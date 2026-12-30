import {
  AgentProvider,
  ORBIT_MODEL_PRICES,
  ORBIT_MODELS_CREDIT_USD,
  ORBIT_MODELS_FREE_REFUSALS,
  orbitModel,
  type createTranslator,
  type OrbitModel,
  type OrbitModelsCredit,
  type OrbitModelsEligibility,
  type OrbitModelsStopCode,
} from '@orbit/shared';
import { api } from '../api';
import { ORBIT_MODELS_PROVIDER, type ConfiguredProvider } from './workspaceDefaults';

export { ORBIT_MODELS_PROVIDER };

/** Orbit's own models on the web (docs/orbit-models-design.md §3, board docs/mocks/orbit-models/01-first-message). */

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** The person accepts the free credit. Accepting again answers the same one. */
export const acceptOrbitModelsCredit = () => api<OrbitModelsCredit>('/orbit-models/credit', { method: 'POST' });

export interface OrbitModelsStart {
  /** The model a session starts on when none is picked. */
  model: OrbitModel;
  /** The free credit is accepted, so there is nothing left to ask. */
  accepted: boolean;
  /** Orbit's models as GET /providers lists them once the credit is accepted. */
  row: ConfiguredProvider;
}

/** What a new session starts on for a person with no model of their own, or null for anyone else. */
export function orbitModelsStart(offer: OrbitModelsEligibility | undefined): OrbitModelsStart | null {
  if (!offer?.eligible) return null;
  const model = offer.models.find((row) => row.value === offer.defaultModel) ?? offer.models[0];
  if (!model) return null;
  return {
    model,
    accepted: offer.accepted,
    row: {
      slug: offer.provider,
      label: 'Orbit',
      runtime: AgentProvider.OPENCODE,
      engines: [AgentProvider.OPENCODE],
      models: offer.models,
      defaultModel: offer.defaultModel,
      runsOnOpenCode: true,
    },
  };
}

/** Whole millionths of a dollar as dollars, to the cent or as far below it as the amount goes. */
const dollars = (micros: number): string => {
  const [whole, part = ''] = String(micros / 1_000_000).split('.');
  return `$${whole}.${part.padEnd(2, '0')}`;
};

export const ORBIT_MODELS_FREE_USE = dollars(ORBIT_MODELS_CREDIT_USD);

/** A model's price for a million tokens, or null for one that has none. */
export function orbitModelPrice(model: string, t: TranslateFn): string | null {
  const price = ORBIT_MODEL_PRICES.USD[model];
  return price
    ? t('sessions.orbitModelPrice', { input: dollars(price.input), cached: dollars(price.cachedInput), output: dollars(price.output) })
    : null;
}

/** The model as the composer names it. Orbit comes first, so a narrow screen cuts the model's name and not Orbit's. */
export const orbitModelLabel = (model: string, fallback: string, t: TranslateFn): string =>
  t('sessions.orbitModelLabel', { model: orbitModel(model)?.label ?? fallback });

const STOP_CODES: ReadonlySet<unknown> = new Set(Object.values(ORBIT_MODELS_FREE_REFUSALS));

/** Whether a failure's code is Orbit's own models stopping the turn. */
export const isOrbitModelsStop = (code: unknown): code is OrbitModelsStopCode => STOP_CODES.has(code);
