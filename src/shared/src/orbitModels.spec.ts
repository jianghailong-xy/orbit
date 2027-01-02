import { describe, expect, it } from 'vitest';
import { isRetryableApiErrorText, isUsageLimitErrorText } from './events';
import {
  ORBIT_MODEL_PRICES, ORBIT_MODELS, ORBIT_MODELS_STOP_MESSAGES, ORBIT_MODELS_TOO_LITTLE_LEFT, orbitModel, orbitModelsStopCode,
} from './orbitModels';

describe('Orbit models', () => {
  it('are DeepSeek V4.1 Flash alone, by its exact name', () => {
    expect(ORBIT_MODELS.map((model) => model.value)).toEqual(['deepseek-flash']);
    expect(orbitModel('deepseek-flash')?.label).toBe('DeepSeek V4.1 Flash');
    for (const other of ['claude-opus-5', 'deepseek-v4-pro', 'DeepSeek-Flash', ' deepseek-flash', 'deepseek-flash[1m]', '', undefined, null, ['deepseek-flash']]) {
      expect(orbitModel(other)).toBeUndefined();
    }
  });

  it('have a price each in dollars and in yuan', () => {
    expect(Object.keys(ORBIT_MODEL_PRICES.USD)).toEqual(ORBIT_MODELS.map((model) => model.value));
    const { cachedInput, input, output } = ORBIT_MODEL_PRICES.USD['deepseek-flash'];
    expect([cachedInput / 1e6, input / 1e6, output / 1e6]).toEqual([0.003, 0.15, 0.6]);
    expect(Object.keys(ORBIT_MODEL_PRICES.CNY)).toEqual(ORBIT_MODELS.map((model) => model.value));
    const yuan = ORBIT_MODEL_PRICES.CNY['deepseek-flash'];
    expect([yuan.cachedInput / 1e6, yuan.input / 1e6, yuan.output / 1e6]).toEqual([0.02, 1, 4]);
  });
});

describe('a stop of Orbit models', () => {
  it('is read back from the sentence an engine passes on, and is no text that anything retries by itself', () => {
    const said = [...Object.entries(ORBIT_MODELS_STOP_MESSAGES), ['ORBIT_MODELS_CREDIT_USED_UP', ORBIT_MODELS_TOO_LITTLE_LEFT]];
    for (const [code, message] of said) {
      expect(orbitModelsStopCode(`OpenCode: APIError: ${message}`)).toBe(code);
      expect([isUsageLimitErrorText(message), isRetryableApiErrorText(message)]).toEqual([false, false]);
    }
    expect(orbitModelsStopCode('OpenCode: APIError: Service unavailable')).toBeNull();
    expect(orbitModelsStopCode(null)).toBeNull();
  });
});
