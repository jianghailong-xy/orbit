/**
 * The OpenCode free models Orbit offers, for the free-model trial (project 357kd689yOprR7VGEPNiP's shared
 * contract) and for the OpenCode picker's Free tag. Each one ran an agentic probe keyless on OpenCode 1.19.6
 * (2026-12-02, docs/opencode-free-model-trial-plan.md); the owner chose to offer every working one, each with
 * its data policy. The probe found four dead, and they are left out: beam-free and inkling-2-small-free
 * ("has been deprecated"), glm-5.3-flash-free and longcat-2.5-free (server errors).
 *
 * The order is the failover order: a free model that fails offers the next one (nextOpenCodeFreeModel).
 */

/** What OpenCode Zen's docs say happens to what is sent to a free model. */
export type OpenCodeFreeModelDataPolicy =
  /** Zero retention, no training. */
  | 'NONE'
  /** May be used to improve the model. */
  | 'MAY_TRAIN'
  /** Retained and used to improve the model. */
  | 'RETAINED_TRAINING'
  /** Trial terms, logged: send nothing personal or confidential. */
  | 'TRIAL_LOGGED'
  /** The docs say nothing. */
  | 'UNSTATED';

export interface OpenCodeFreeModel {
  /** The id OpenCode runs it by, `opencode/<model>`: what a trial session pins as its model. */
  id: string;
  /** How Orbit names it: the card's "<label>, through OpenCode" and the pill's "<label> · Free trial". */
  label: string;
  dataPolicy: OpenCodeFreeModelDataPolicy;
  /** The one a trial starts on. */
  isDefault?: true;
}

/** The model a trial session starts on. OpenCode's own keyless default is big-pickle, so a trial always pins this. */
export const OPENCODE_FREE_DEFAULT_MODEL = 'opencode/deepseek-v4.1-flash-free';

export const OPENCODE_FREE_MODELS: readonly OpenCodeFreeModel[] = [
  { id: OPENCODE_FREE_DEFAULT_MODEL, label: 'DeepSeek V4.1 Flash', dataPolicy: 'NONE', isDefault: true },
  { id: 'opencode/hy4-flash-free', label: 'Hy4 Flash', dataPolicy: 'NONE' },
  { id: 'opencode/mimo-v2.6-flash-free', label: 'MiMo V2.6 Flash', dataPolicy: 'UNSTATED' },
  { id: 'opencode/big-pickle', label: 'Big Pickle', dataPolicy: 'MAY_TRAIN' },
  { id: 'opencode/iceman-free', label: 'Iceman', dataPolicy: 'RETAINED_TRAINING' },
  // Kept 30 days, by the same docs.
  { id: 'opencode/flint-40b-free', label: 'Flint 40B', dataPolicy: 'MAY_TRAIN' },
  { id: 'opencode/nemotron-3.5-lightning-free', label: 'Nemotron 3.5 Lightning', dataPolicy: 'TRIAL_LOGGED' },
  { id: 'opencode/nemotron-3.5-super-vl-free', label: 'Nemotron 3.5 Super VL', dataPolicy: 'TRIAL_LOGGED' },
];

/** The `code` on the error event of a turn a free model failed, with the id as `model`. Keep it identical to
 *  freeModelUnavailableCode in src/runner-go/opencode_free_models.go. */
export const FREE_MODEL_UNAVAILABLE = 'FREE_MODEL_UNAVAILABLE';

/** What OpenCode answers for a free model that cannot run. Keep it identical to openCodeFreeModelFailures in
 *  src/runner-go/opencode_free_models.go. */
export const OPENCODE_FREE_MODEL_FAILURES: readonly string[] = [
  'has been deprecated',
  'Model is unavailable',
  'Unexpected server error',
  'Free usage limit reached',
];

/**
 * Whether OpenCode serves `id` free: `opencode/*-free`, and big-pickle, which carries no suffix. Read from the id
 * rather than from the list, so a dead one still counts. Keep it identical to isOpenCodeFreeModel in Go.
 */
export function isOpenCodeFreeModelId(id: string | null | undefined): boolean {
  return id === 'opencode/big-pickle' || (!!id && id.startsWith('opencode/') && id.endsWith('-free'));
}

/**
 * Whether a turn's error means the free model it ran on is unavailable: what the runner marks
 * FREE_MODEL_UNAVAILABLE, and what the server marks for a runner too old to.
 */
export function isOpenCodeFreeModelFailure(model: string | null | undefined, message: string): boolean {
  return isOpenCodeFreeModelId(model) && OPENCODE_FREE_MODEL_FAILURES.some((said) => message.includes(said));
}

/**
 * The model a built-in OpenCode session that names none runs, from the runner's catalogue in its own order:
 * "Managed by OpenCode". The first model that is not one of OpenCode's free ones wins (one the owner's OpenCode
 * config brings a key for). With none, Orbit picks for the person, and only a free model it offers that keeps
 * nothing: the default first. Never a dead one, and never one that keeps or trains on code. Undefined with no
 * catalogue, or with none of those in it: OpenCode then picks for itself.
 */
export function openCodeManagedModel(catalogue: readonly string[] | null | undefined): string | undefined {
  if (!catalogue?.length) return undefined;
  const own = catalogue.find((id) => !!id && !isOpenCodeFreeModelId(id));
  if (own) return own;
  return OPENCODE_FREE_MODELS.find((model) => model.dataPolicy === 'NONE' && catalogue.includes(model.id))?.id;
}

/** The free model with this id, or null when Orbit offers none by it. */
export function openCodeFreeModel(id: string | null | undefined): OpenCodeFreeModel | null {
  return OPENCODE_FREE_MODELS.find((model) => model.id === id) ?? null;
}

/**
 * The free model after `id` in the list: what a failed one offers to retry on. Null after the last one, and
 * for an id the list does not hold, so a failover never goes round in a circle.
 */
export function nextOpenCodeFreeModel(id: string | null | undefined): OpenCodeFreeModel | null {
  const at = OPENCODE_FREE_MODELS.findIndex((model) => model.id === id);
  return at < 0 ? null : OPENCODE_FREE_MODELS[at + 1] ?? null;
}

/**
 * The model a failed `id` offers to retry on: the next in the list, or the default for a free model the list no
 * longer holds (a dead one a session still names). Null after the last one.
 */
export function openCodeFreeModelFallback(id: string | null | undefined): OpenCodeFreeModel | null {
  return openCodeFreeModel(id) ? nextOpenCodeFreeModel(id) : OPENCODE_FREE_MODELS[0];
}
