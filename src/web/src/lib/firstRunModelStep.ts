import type { FreeModelTrialEligibility } from '@orbit/shared';

/**
 * First run's step 1, a model (docs/guide-in-ask-design.md §4.5, board docs/mocks/guide-in-ask/05 parts 1, 2, 4).
 *
 * The step is done by the free-model trial eligibility read's own test: the server says "not eligible" because the
 * account already has a real model (a signed-in engine, a usable key, an account pool). Any other answer leaves it open.
 */
const HAS_A_MODEL = new Set(['ENGINE_SIGNED_IN', 'MODEL_KEY', 'ACCOUNT_POOL']);

export function modelStepDone(eligibility: Pick<FreeModelTrialEligibility, 'reason'> | undefined): boolean {
  return HAS_A_MODEL.has(eligibility?.reason ?? '');
}

/**
 * The way past step 1 the person chose: Skip for now, or Use a free model for now. Kept in this browser only, per
 * account, and never sent to the server: another device, or a cleared browser, shows step 1 again.
 */
export type ModelStepChoice = 'skipped' | 'free';

const storageKey = (userId: string) => `orbit.firstRun.modelStep.${userId}`;

export function readModelStepChoice(userId: string | null | undefined): ModelStepChoice | null {
  if (!userId) return null;
  try {
    const value = localStorage.getItem(storageKey(userId));
    return value === 'skipped' || value === 'free' ? value : null;
  } catch {
    return null;
  }
}

export function saveModelStepChoice(userId: string, choice: ModelStepChoice): void {
  try {
    localStorage.setItem(storageKey(userId), choice);
  } catch {
    // Storage refused (private mode, quota): the choice lives for this page only.
  }
}

export const MODEL_STEP_TITLE = 'A model to think with';
export const MODEL_STEP_INTRO = 'Sign in with a subscription you already have, or use an API key. A sign-in stays on Orbit Cloud.';
export const MODEL_STEP_STARTING = 'Orbit Cloud is starting. Sign-ins for the engines it has appear here once it reports them.';
export const MODEL_STEP_COMING =
  'No subscription or key yet? Free models are coming to Orbit Cloud. You can create your workspace now and connect a model later.';
export const MODEL_STEP_SKIP = 'Skip for now';
export const MODEL_STEP_USE_FREE = 'Use a free model for now';
export const MODEL_STEP_SKIPPED = 'Skipped';
export const MODEL_STEP_FREE = 'Free model for now';
/** The person accepted Orbit's free credit and has no model of their own. */
export const MODEL_STEP_ORBIT = 'Orbit’s model';
export const MODEL_STEP_CONNECTED = 'Connected';
export const MODEL_STEP_AFTER_SKIP = 'OK. Your workspace will ask for a model before its first task.';
export const modelStepAfterFree = (model: string) => `OK. Your workspace’s first message will start on ${model}, the free model.`;
export const modelStepAfterOrbit = (model: string) => `OK. Your workspace’s first message will start on Orbit’s model, ${model}.`;

/** Beside it on the Orbit Cloud line while a wake is actually under way (the page asks for it when
 *  it opens, useWakeForSignIn), so a sign-in can run once it is up. */
export const MODEL_STEP_CLOUD_WAKING = 'Waking up to sign in…';
/** The wake the line offers after a refused wake or a later sleep: the machine row menu's own words. */
export const MODEL_STEP_CLOUD_WAKE = 'Wake machine';

/**
 * The first message's greeting. The guide opens for an account that has been here before as for a new
 * one (owner, 2026-12-23), and "Welcome to Orbit" is only the new one's truth.
 */
export const guideGreeting = (name: string | null | undefined): string => {
  const first = (name ?? '').trim().split(/\s+/)[0];
  return first ? `Hi ${first}` : 'Hello';
};

/** The suggested questions beside step 1 (board 05 part 1): small chips in a row. */
export const SETUP_QUESTIONS_MODEL = ['Which model should I pick?', 'Where do I get an API key?', 'Can I use my own computer?'] as const;
/** Beside step 2: the workspace question takes the model one's place. */
export const SETUP_QUESTIONS_WORKSPACE = ['I don’t have a repository yet', 'Where do I get an API key?', 'Can I use my own computer?'] as const;
