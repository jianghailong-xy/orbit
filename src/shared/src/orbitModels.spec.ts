import { describe, expect, it } from 'vitest';
import { ORBIT_MODEL_PRICES, ORBIT_MODELS, orbitModel } from './orbitModels';

describe('Orbit models', () => {
  it('are DeepSeek V4.1 Flash alone, by its exact name', () => {
    expect(ORBIT_MODELS.map((model) => model.value)).toEqual(['deepseek-flash']);
    expect(orbitModel('deepseek-flash')?.label).toBe('DeepSeek V4.1 Flash');
    for (const other of ['claude-opus-5', 'deepseek-v4-pro', 'DeepSeek-Flash', ' deepseek-flash', 'deepseek-flash[1m]', '', undefined, null, ['deepseek-flash']]) {
      expect(orbitModel(other)).toBeUndefined();
    }
  });

  it('have a dollar price each, and no yuan list yet', () => {
    expect(Object.keys(ORBIT_MODEL_PRICES.USD)).toEqual(ORBIT_MODELS.map((model) => model.value));
    const { cachedInput, input, output } = ORBIT_MODEL_PRICES.USD['deepseek-flash'];
    expect([cachedInput / 1e6, input / 1e6, output / 1e6]).toEqual([0.003, 0.15, 0.6]);
    expect(ORBIT_MODEL_PRICES.CNY).toBeNull();
  });
});
