import { describe, expect, it } from 'vitest';
import { modelAfterLimit } from './quotaWindow';

const claude = [
  { value: 'default', label: 'Default' },
  { value: 'claude-fable-5-2', label: 'Fable 5.2' },
  { value: 'claude-opus-5-5', label: 'Opus 5.5' },
  { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
];

describe('modelAfterLimit', () => {
  it('offers the model listed after the spent one', () => {
    expect(modelAfterLimit('Fable', claude)?.value).toBe('claude-opus-5-5');
    expect(modelAfterLimit('Opus', claude)?.value).toBe('claude-sonnet-5-5');
  });
  it('offers nothing when the spent model is last or not listed', () => {
    expect(modelAfterLimit('Sonnet', claude)).toBeNull();
    expect(modelAfterLimit('Haiku', claude)).toBeNull();
  });
  it('skips another version of the same model', () => {
    const two = [
      { value: 'claude-fable-5-2', label: 'Fable 5.2' },
      { value: 'claude-fable-5', label: 'Fable 5' },
      { value: 'claude-opus-5-5', label: 'Opus 5.5' },
    ];
    expect(modelAfterLimit('Fable', two)?.label).toBe('Opus 5.5');
  });
});
