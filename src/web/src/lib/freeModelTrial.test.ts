import { OPENCODE_FREE_MODELS } from '@orbit/shared';
import { describe, expect, it } from 'vitest';
import { freeModelPolicyLine, freeTrialPillLabel, trialModelOf } from './freeModelTrial';

describe('the free-model card copy (board free-model-trial/01)', () => {
  it("says, for the default model, the project contract's line word for word", () => {
    expect(freeModelPolicyLine({ id: 'opencode/deepseek-v4.1-flash-free', dataPolicy: 'NONE' })).toBe(
      "Your messages and code go to OpenCode and DeepSeek. They keep nothing and don't train on it. Free models can be slower and less capable.",
    );
  });

  it('gives every offered model a line that says where the code goes and what is kept', () => {
    for (const model of OPENCODE_FREE_MODELS) {
      const line = freeModelPolicyLine(model);
      expect(line).toMatch(/^Your messages and code go to OpenCode and /);
      expect(line).toMatch(/ Free models can be slower and less capable\.$/);
    }
    expect(freeModelPolicyLine({ id: 'opencode/big-pickle', dataPolicy: 'MAY_TRAIN' })).toContain(
      "OpenCode and the model's provider. They may use it to improve the model.",
    );
  });

  it("names the pill '<label> · Free trial', falling back to the pill's own label for a model the list does not hold", () => {
    expect(freeTrialPillLabel('opencode/deepseek-v4.1-flash-free', 'deepseek-v4.1-flash-free')).toBe('DeepSeek V4.1 Flash · Free trial');
    expect(freeTrialPillLabel('opencode/gone-free', 'gone-free')).toBe('gone-free · Free trial');
  });

  it('starts the trial on the model the eligibility read names as its default', () => {
    expect(trialModelOf({ models: [...OPENCODE_FREE_MODELS], defaultModel: 'opencode/deepseek-v4.1-flash-free' })?.label).toBe('DeepSeek V4.1 Flash');
  });
});
