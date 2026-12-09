import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FREE_MODEL_UNAVAILABLE,
  OPENCODE_FREE_DEFAULT_MODEL,
  OPENCODE_FREE_MODEL_FAILURES,
  OPENCODE_FREE_MODELS,
  isOpenCodeFreeModelFailure,
  isOpenCodeFreeModelId,
  nextOpenCodeFreeModel,
  openCodeManagedModel,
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

describe('openCodeManagedModel', () => {
  const free = ['opencode/beam-free', 'opencode/big-pickle', 'opencode/deepseek-v4.1-flash-free', 'opencode/hy4-flash-free'];

  it('runs the default, not the dead first row or a model that trains, when the catalogue is all free', () => {
    expect(openCodeManagedModel(free)).toBe(OPENCODE_FREE_DEFAULT_MODEL);
  });

  it('takes the next model that keeps nothing when the default is not offered, and never one that trains', () => {
    expect(openCodeManagedModel(['opencode/beam-free', 'opencode/big-pickle', 'opencode/hy4-flash-free'])).toBe('opencode/hy4-flash-free');
    expect(openCodeManagedModel(['opencode/beam-free', 'opencode/big-pickle', 'opencode/iceman-free', 'opencode/mimo-v2.6-flash-free'])).toBeUndefined();
  });

  it('lets a model the owner’s OpenCode config brings a key for win, wherever the free ones sit', () => {
    expect(openCodeManagedModel([...free, 'anthropic/claude-sonnet-5-5'])).toBe('anthropic/claude-sonnet-5-5');
    expect(openCodeManagedModel(['deepseek/deepseek-chat', ...free])).toBe('deepseek/deepseek-chat');
  });

  it('leaves the choice to OpenCode with no catalogue', () => {
    expect(openCodeManagedModel(undefined)).toBeUndefined();
    expect(openCodeManagedModel([])).toBeUndefined();
  });
});

describe('isOpenCodeFreeModelFailure', () => {
  it('is what OpenCode says of a free model that cannot run, dead ones included, and only on a free model', () => {
    expect(isOpenCodeFreeModelFailure('opencode/beam-free', 'Unexpected server error. Check server logs for details.')).toBe(true);
    expect(isOpenCodeFreeModelFailure('opencode/big-pickle', 'Model big-pickle has been deprecated.')).toBe(true);
    expect(isOpenCodeFreeModelFailure('opencode/hy4-flash-free', 'Upstream request failed: Model is unavailable.')).toBe(true);
    expect(isOpenCodeFreeModelFailure('opencode/deepseek-v4.1-flash-free', 'Free usage limit reached. Subscribe to OpenCode Go to keep going.')).toBe(true);
    expect(isOpenCodeFreeModelFailure('opencode/hy4-flash-free', 'Failed to authenticate: bad key')).toBe(false);
    expect(isOpenCodeFreeModelFailure('anthropic/claude-sonnet-5-5', 'Unexpected server error. Check server logs for details.')).toBe(false);
    expect(isOpenCodeFreeModelFailure(null, 'Unexpected server error.')).toBe(false);
    expect(isOpenCodeFreeModelId('opencode/beam-free')).toBe(true);
  });
});

describe('the runner beside it', () => {
  it('says a free model failed by the same code and the same words as runner-go', () => {
    const go = readFileSync(new URL('../../runner-go/opencode_free_models.go', import.meta.url), 'utf8');
    expect(go).toContain(`freeModelUnavailableCode = "${FREE_MODEL_UNAVAILABLE}"`);
    const list = /openCodeFreeModelFailures = \[\]string\{([^}]*)\}/.exec(go)?.[1] ?? '';
    expect([...list.matchAll(/"([^"]*)"/g)].map((m) => m[1])).toEqual(OPENCODE_FREE_MODEL_FAILURES);
  });
});
