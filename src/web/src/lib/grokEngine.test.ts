import { describe, expect, it } from 'vitest';
import { AgentProvider, GROK_PERMISSION_MODES } from '@orbit/shared';
import { ENGINE_CLI_NAME, webShowsEngine } from './runnerEngines';
import { PROVIDER_GLYPHS } from './providerGlyphs';
import { engineChoices, engineProviders, keyName } from './sessionProviderChoices';
import { slashAssetMatchesEngine, supportsRunnerSlashAssets } from './slashCommands';
import {
  defaultModelFor,
  effortOptionsFor,
  normalizeEffortFor,
  permissionModeSupported,
  type ConfiguredProvider,
} from './workspaceDefaults';

const xaiKey: ConfiguredProvider = {
  slug: 'xai-prod',
  label: 'xAI Prod',
  runtime: 'grok',
  presetSlug: 'xai',
  models: [
    { value: 'grok-4.6', label: 'Grok 4.6' },
    { value: 'grok-4.5', label: 'Grok 4.5' },
  ],
  defaultModel: 'grok-4.6',
  modelsFromRuntime: true,
  engines: ['grok', 'opencode'],
};

describe('Grok Build (grok) web support', () => {
  it('registers Grok Build in ENGINE_CLI_NAME and webShowsEngine', () => {
    expect(ENGINE_CLI_NAME.grok).toBe('Grok Build');
    expect(webShowsEngine(AgentProvider.GROK, null)).toBe(true);
    expect(webShowsEngine(AgentProvider.GROK, [])).toBe(true);
  });

  it('surfaces Grok Build in engineChoices with xAI branding and xAI keys', () => {
    const engines = engineChoices({
      configured: [xaiKey],
      engineHealth: [{ engine: 'grok', installed: true, auth: 'yes' }],
    });
    const grok = engines.find((e) => e.slug === AgentProvider.GROK);
    expect(grok).toBeDefined();
    expect(grok!.label).toBe('Grok Build');
    expect(grok!.glyphKey).toBe('xai');
    expect(PROVIDER_GLYPHS[grok!.glyphKey!]).toBeTruthy();
    expect(grok!.provider).toMatchObject({ slug: 'grok', kind: 'login' });
    expect(grok!.providers.map((p) => p.slug)).toEqual(['grok', 'xai-prod']);
    expect(keyName(xaiKey)).toBe('the xAI key “xAI Prod”');

    const opencodeProviders = engineProviders(AgentProvider.OPENCODE, { configured: [xaiKey] });
    expect(opencodeProviders.map((p) => p.slug)).toContain('xai-prod');
  });

  it('resolves defaultModelFor, effortOptionsFor, and permissionModeSupported for grok', () => {
    expect(defaultModelFor(AgentProvider.GROK, 'grok')).toBe('default');
    expect(
      defaultModelFor(AgentProvider.GROK, 'grok', {
        grok: [{ value: 'grok-4.6', label: 'Grok 4.6', reasoningLevels: ['low', 'high'] }],
      }),
    ).toBe('grok-4.6');

    expect(effortOptionsFor(AgentProvider.GROK, 'grok', 'grok-4.6')).toEqual([{ value: '', label: 'Default' }]);
    const catalog = {
      grok: [{ value: 'grok-4.6', label: 'Grok 4.6', reasoningLevels: ['low', 'high'] }],
    };
    expect(effortOptionsFor(AgentProvider.GROK, 'grok', 'grok-4.6', catalog)).toEqual([
      { value: '', label: 'Default' },
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
    ]);
    expect(normalizeEffortFor(AgentProvider.GROK, 'grok', 'high', 'grok-4.6', catalog)).toBe('high');
    expect(normalizeEffortFor(AgentProvider.GROK, 'grok', 'medium', 'grok-4.6', catalog)).toBe('');

    for (const mode of GROK_PERMISSION_MODES) {
      expect(permissionModeSupported(mode, AgentProvider.GROK)).toBe(true);
    }
    expect(permissionModeSupported('unknown', AgentProvider.GROK)).toBe(false);
  });

  it('does not match runner slash assets for grok', () => {
    expect(supportsRunnerSlashAssets('grok')).toBe(false);
    expect(slashAssetMatchesEngine(undefined, 'grok')).toBe(false);
    expect(slashAssetMatchesEngine('claude', 'grok')).toBe(false);
  });
});
