import { describe, expect, it } from 'vitest';
import { AgentProvider } from '@orbit/shared';
import { defaultModelFor, keyHasNoModels, modelOptionsFor, type ConfiguredProvider } from './workspaceDefaults';
import {
  currentProviderChoice,
  defaultModelLabel,
  engineChoices,
  engineProviders,
  NO_MODELS_CONFIGURED,
} from './sessionProviderChoices';

const { CLAUDE, OPENCODE } = AgentProvider;

// A custom endpoint saved before its owner added a model (docs/mocks/provider-key-no-models).
const empty: ConfiguredProvider = {
  slug: 'my-endpoint',
  label: 'My endpoint',
  runtime: 'claude',
  models: [],
  defaultModel: null,
  presetSlug: null,
  engines: ['claude', 'opencode'],
};

describe('a key with no models configured', () => {
  it('counts only a key whose own list is empty, with no default named', () => {
    expect(keyHasNoModels(empty)).toBe(true);
    expect(keyHasNoModels({ ...empty, models: [{ value: ' ', label: '' }] })).toBe(true);
    expect(keyHasNoModels({ ...empty, defaultModel: 'qwen3.8-27b' })).toBe(false);
    expect(keyHasNoModels({ ...empty, models: [{ value: 'qwen3.8-27b', label: 'Qwen' }] })).toBe(false);
    // A vendor key, or a pool, reads its models off the runner.
    expect(keyHasNoModels({ ...empty, presetSlug: 'anthropic', modelsFromRuntime: true })).toBe(false);
  });

  it('names no model for it: not the engine default the endpoint does not serve', () => {
    expect(modelOptionsFor(CLAUDE, 'my-endpoint', null, [empty])).toEqual([]);
    expect(defaultModelFor(CLAUDE, 'my-endpoint', null, [empty])).toBe('');
    expect(defaultModelLabel(CLAUDE, 'my-endpoint', null, [empty])).toBe(NO_MODELS_CONFIGURED);
  });

  it('stays pickable under every engine that runs it, marked, with its page to fix it', () => {
    for (const engine of [CLAUDE, OPENCODE]) {
      const row = engineProviders(engine, { configured: [empty] }).find((choice) => choice.slug === 'my-endpoint');
      expect(row?.unavailable).toBeUndefined();
      expect(row?.noModels).toEqual({ href: '/settings/providers/keys/my-endpoint' });
      expect(row?.modelLabel).toBe(NO_MODELS_CONFIGURED);
    }
    expect(currentProviderChoice(CLAUDE, 'my-endpoint', [], { configured: [empty] }).noModels).toBeDefined();
  });

  it('is never landed on for anyone, but keeps a pick made of it', () => {
    const claude = engineChoices({ configured: [empty] }).find((engine) => engine.slug === CLAUDE);
    expect(claude?.provider?.slug).not.toBe('my-endpoint');
    const picked = engineChoices({ configured: [empty] }, [{ engine: CLAUDE, provider: 'my-endpoint' }]).find(
      (engine) => engine.slug === CLAUDE,
    );
    expect(picked?.provider?.slug).toBe('my-endpoint');
  });
});
