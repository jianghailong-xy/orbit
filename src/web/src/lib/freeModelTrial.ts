import { queryOptions } from '@tanstack/react-query';
import { openCodeFreeModel, type FreeModelTrialEligibility, type OpenCodeFreeModel } from '@orbit/shared';
import { api } from '../api';

/**
 * The free-model trial on the web (project 357kd689yOprR7VGEPNiP, board docs/mocks/free-model-trial/01-one-tap-card):
 * a first message from an owner with no model connected is held, and a card in the conversation offers an OpenCode
 * free model. These are the parts of that which are not React: the eligibility read and the card's words.
 */

/** GET /api/free-model-trial: whether a first message on this runner (in this workspace, once there is one) is
 *  offered the card. Asked again when the window comes back, so a key added in another tab is seen. */
export const freeModelTrialQuery = (runnerId: string, workspaceId: string | null | undefined) =>
  queryOptions({
    queryKey: ['free-model-trial', runnerId, workspaceId ?? null] as const,
    meta: { entities: ['provider', 'workspace'] },
    queryFn: () => {
      const qs = new URLSearchParams({ runnerId });
      if (workspaceId) qs.set('workspaceId', workspaceId);
      return api<FreeModelTrialEligibility>(`/free-model-trial?${qs}`);
    },
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });

/** The model a trial starts on, as the eligibility read names it. */
export function trialModelOf(eligibility: Pick<FreeModelTrialEligibility, 'models' | 'defaultModel'>): OpenCodeFreeModel | null {
  return eligibility.models.find((model) => model.id === eligibility.defaultModel) ?? openCodeFreeModel(eligibility.defaultModel);
}

export const FREE_TRIAL_CARD_TITLE = 'No model is connected yet';
export const FREE_TRIAL_USE = 'Use the free model';
export const FREE_TRIAL_CONNECT = 'Connect your own';
export const FREE_TRIAL_CONNECT_TITLE = 'Connect a model';
export const FREE_TRIAL_BACK = 'Back to the free model';
export const FREE_TRIAL_ADD_KEY = 'Add an API key';
export const FREE_TRIAL_ADD_KEY_META = 'any vendor';
export const FREE_TRIAL_SIGN_IN_META = 'subscription';
/** Under a held first message: it is waiting for the card, not lost. */
export const FREE_TRIAL_NOT_SENT_YET = 'Not sent yet';
export const freeTrialSignIn = (engine: string) => `Sign in ${engine}`;

/** Who besides OpenCode a free model's messages reach, where the model's maker is known. */
const VENDOR_BY_PREFIX: [string, string][] = [
  ['opencode/deepseek-', 'DeepSeek'],
  ['opencode/mimo-', 'Xiaomi'],
  ['opencode/nemotron-', 'NVIDIA'],
];
export function freeModelVendor(id: string): string | null {
  return VENDOR_BY_PREFIX.find(([prefix]) => id.startsWith(prefix))?.[1] ?? null;
}

/** The card's line on where the code goes and what is kept, from the model's data policy. */
export function freeModelPolicyLine(model: Pick<OpenCodeFreeModel, 'id' | 'dataPolicy'>): string {
  const vendor = freeModelVendor(model.id);
  const where = vendor ? `Your messages and code go to OpenCode and ${vendor}.` : "Your messages and code go to OpenCode and the model's provider.";
  const kept = {
    NONE: "They keep nothing and don't train on it.",
    MAY_TRAIN: 'They may use it to improve the model.',
    RETAINED_TRAINING: 'They keep it and use it to improve the model.',
    TRIAL_LOGGED: "It is logged under trial terms: don't send anything personal or confidential.",
    UNSTATED: "They don't say what they keep.",
  }[model.dataPolicy];
  return `${where} ${kept} Free models can be slower and less capable.`;
}

/** A free-trial session's model pill, while it runs a free model: moved to the owner's own, it is no trial. */
export function freeTrialPillLabel(modelId: string | null | undefined, fallback: string): string {
  return `${openCodeFreeModel(modelId)?.label ?? fallback} · Free trial`;
}
