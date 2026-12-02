import { describe, expect, it } from 'vitest';
import {
  OPENCODE_FREE_DEFAULT_MODEL,
  OPENCODE_FREE_MODELS,
  nextOpenCodeFreeModel,
  openCodeFreeModelFallback,
  openCodeFreeModel,
} from './openCodeFreeModels';

describe('OPENCODE_FREE_MODELS', () => {
  it('is every model that worked in the 2026-12-02 probe, in failover order, each with its data policy', () => {
    expect(OPENCODE_FREE_MODELS.map(({ id, dataPolicy }) => [id, dataPolicy])).toEqual([
      ['opencode/deepseek-v4.1-flash-free', 'NONE'],
      ['opencode/hy4-flash-free', 'NONE'],
      ['opencode/mimo-v2.6-flash-free', 'UNSTATED'],
      ['opencode/big-pickle', 'MAY_TRAIN'],
      ['opencode/iceman-free', 'RETAINED_TRAINING'],
      ['opencode/flint-40b-free', 'MAY_TRAIN'],
      ['opencode/nemotron-3.5-lightning-free', 'TRIAL_LOGGED'],
      ['opencode/nemotron-3.5-super-vl-free', 'TRIAL_LOGGED'],
    ]);
  });

  it('defaults to DeepSeek V4.1 Flash, which keeps nothing, and to it alone', () => {
    expect(OPENCODE_FREE_DEFAULT_MODEL).toBe('opencode/deepseek-v4.1-flash-free');
    expect(OPENCODE_FREE_MODELS.filter((model) => model.isDefault).map((model) => model.id)).toEqual([OPENCODE_FREE_DEFAULT_MODEL]);
    expect(openCodeFreeModel(OPENCODE_FREE_DEFAULT_MODEL)).toMatchObject({ label: 'DeepSeek V4.1 Flash', dataPolicy: 'NONE' });
  });

  it('offers none of the models the probe found dead', () => {
    for (const dead of ['beam-free', 'inkling-2-small-free', 'glm-5.3-flash-free', 'longcat-2.5-free']) {
      expect(openCodeFreeModel(`opencode/${dead}`)).toBeNull();
    }
  });

  it('names every model once, with a label', () => {
    expect(new Set(OPENCODE_FREE_MODELS.map((model) => model.id)).size).toBe(OPENCODE_FREE_MODELS.length);
    for (const model of OPENCODE_FREE_MODELS) expect(model.label.trim()).not.toBe('');
  });
});

describe('nextOpenCodeFreeModel', () => {
  it('is the model after the one given, and nothing after the last or for an id the list does not hold', () => {
    expect(nextOpenCodeFreeModel('opencode/deepseek-v4.1-flash-free')?.id).toBe('opencode/hy4-flash-free');
    expect(nextOpenCodeFreeModel('opencode/flint-40b-free')?.id).toBe('opencode/nemotron-3.5-lightning-free');
    expect(nextOpenCodeFreeModel('opencode/nemotron-3.5-super-vl-free')).toBeNull();
    expect(nextOpenCodeFreeModel('opencode/beam-free')).toBeNull();
    expect(nextOpenCodeFreeModel(null)).toBeNull();
  });
});

describe('openCodeFreeModelFallback', () => {
  it('is the next model, the default for one the list no longer holds, and nothing after the last', () => {
    expect(openCodeFreeModelFallback('opencode/deepseek-v4.1-flash-free')?.id).toBe('opencode/hy4-flash-free');
    expect(openCodeFreeModelFallback('opencode/beam-free')?.id).toBe(OPENCODE_FREE_DEFAULT_MODEL);
    expect(openCodeFreeModelFallback('opencode/nemotron-3.5-super-vl-free')).toBeNull();
  });
});
