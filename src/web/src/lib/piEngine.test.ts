import { describe, expect, it } from 'vitest';
import { AgentProvider, ENGINE_CLI_NAMES, PI_PERMISSION_MODES, PermissionMode, derivePermissionSemantics } from '@orbit/shared';
import { ENGINE_CLI_NAME } from './runnerEngines';
import { PI_CONNECT_KEY_HREF, engineChoices, engineProviders } from './sessionProviderChoices';
import {
  clampPermissionModeForEngine,
  defaultModelFor,
  effortOptionsFor,
  modelOptionsFor,
  permissionModeSupported,
  providerEngines,
  providerIdentityResolved,
  supportsAuto,
  type ConfiguredProvider,
} from './workspaceDefaults';

const deepseekKey: ConfiguredProvider = {
  slug: 'deepseek',
  label: 'DeepSeek',
  runtime: 'claude',
  presetSlug: 'deepseek',
  models: [{ value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' }],
  defaultModel: 'deepseek-flash',
  engines: ['claude', 'opencode', 'dsh', 'pi'],
};

const cursorKey: ConfiguredProvider = {
  slug: 'cursor-key',
  label: 'Cursor',
  runtime: 'cursor',
  presetSlug: 'cursor-api',
  models: [],
  engines: ['cursor'],
};

const claudeSubKey: ConfiguredProvider = {
  slug: 'claude-sub',
  label: 'Claude Subscription',
  runtime: 'claude',
  models: [{ value: 'claude-opus-5', label: 'Claude Opus 5' }],
  engines: ['claude'],
};

describe('Pi engine in Web UI helpers', () => {
  it('exposes Pi label, built-in pi provider entry, and compatible BYOK keys only', () => {
    expect(ENGINE_CLI_NAMES[AgentProvider.PI]).toBe('Pi');
    expect(ENGINE_CLI_NAME.pi).toBe('Pi');
    expect(providerEngines(AgentProvider.PI)).toEqual([AgentProvider.PI]);
    expect(providerIdentityResolved(AgentProvider.PI, false)).toBe(true);

    const choices = engineProviders(AgentProvider.PI, {
      configured: [deepseekKey, cursorKey, claudeSubKey],
      modelCatalog: {
        pi: [{ value: 'anthropic/claude-opus-5', label: 'Claude Opus 5' }],
      },
    });
    expect(choices.map((c) => c.slug)).toEqual(['pi', 'deepseek']);
    expect(choices[0]).toMatchObject({
      slug: 'pi',
      kind: 'pi',
      label: "Pi's own config",
      labelDetail: '~/.pi/agent',
    });

    const engines = engineChoices({
      configured: [deepseekKey],
      modelCatalog: { pi: [{ value: 'anthropic/claude-opus-5', label: 'Claude Opus 5' }] },
    });
    const piEngine = engines.find((e) => e.slug === AgentProvider.PI);
    expect(piEngine).toBeDefined();
    expect(piEngine?.label).toBe('Pi');
    // Pi's own mark (providerGlyphs.ts `pi`), not the neutral letter tile.
    expect(piEngine?.glyphKey).toBe('pi');
    // Pi lands on an API key before its own config, which a runner rarely has set up.
    expect(piEngine?.provider?.slug).toBe('deepseek');

    // With no key that runs Pi, it lands on its own config.
    const keyless = engineChoices({ configured: [cursorKey], modelCatalog: {} }).find((e) => e.slug === AgentProvider.PI);
    expect(keyless?.provider?.slug).toBe('pi');
    // A pick made earlier still wins.
    const picked = engineChoices({ configured: [deepseekKey], modelCatalog: {} }, [{ engine: 'pi', provider: 'pi' }]);
    expect(picked.find((e) => e.slug === AgentProvider.PI)?.provider?.slug).toBe('pi');
  });

  it("marks Pi's own config as having no API key when the runner says so, and lands on a key instead", () => {
    const engineHealth = [{ engine: 'pi', installed: true, auth: 'unknown' as const, piNoKey: true as const }];
    const choices = engineProviders(AgentProvider.PI, { configured: [deepseekKey], engineHealth });
    expect(choices[0]).toMatchObject({ slug: 'pi', unavailable: 'No API key', fixHref: PI_CONNECT_KEY_HREF });
    expect(choices[0].fixEngine).toBeUndefined();

    const piEngine = engineChoices({ configured: [deepseekKey], engineHealth }).find((e) => e.slug === AgentProvider.PI);
    expect(piEngine?.provider?.slug).toBe('deepseek');

    // Not installed outranks it: that is the first thing to fix.
    const missing = engineProviders(AgentProvider.PI, {
      configured: [],
      engineHealth: [{ engine: 'pi', installed: false, auth: 'unknown' as const, piNoKey: true as const }],
    });
    expect(missing[0]).toMatchObject({ unavailable: 'Not installed', fixEngine: AgentProvider.PI });
  });

  it('uses runner-reported Pi catalog for built-in pi and key vendor catalog for BYOK keys', () => {
    const catalog = {
      pi: [{ value: 'custom-local/local-model', label: 'Local Model', reasoningLevels: ['off', 'medium', 'high'] }],
    };
    expect(modelOptionsFor(AgentProvider.PI, AgentProvider.PI, catalog, [deepseekKey])).toEqual([
      { value: 'custom-local/local-model', label: 'Local Model' },
    ]);
    expect(defaultModelFor(AgentProvider.PI, AgentProvider.PI, catalog, [deepseekKey])).toBe('custom-local/local-model');
    expect(defaultModelFor(AgentProvider.PI, AgentProvider.PI, undefined, [deepseekKey])).toBe('');

    expect(modelOptionsFor(AgentProvider.PI, 'deepseek', catalog, [deepseekKey])).toEqual([
      { value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' },
    ]);
    expect(defaultModelFor(AgentProvider.PI, 'deepseek', catalog, [deepseekKey])).toBe('deepseek-flash');

    expect(effortOptionsFor(AgentProvider.PI, AgentProvider.PI, 'custom-local/local-model', catalog).map((o) => o.value))
      .toEqual(['', 'off', 'medium', 'high']);
  });

  it('supports all Pi permission modes including Auto and Bypass on root runners', () => {
    for (const mode of PI_PERMISSION_MODES) {
      expect(permissionModeSupported(mode, AgentProvider.PI)).toBe(true);
      expect(clampPermissionModeForEngine(mode, AgentProvider.PI)).toBe(mode);
      expect(derivePermissionSemantics(AgentProvider.PI, mode, 'any-model', true).honored).toBe(true);
    }
    expect(permissionModeSupported('unknown', AgentProvider.PI)).toBe(false);
    expect(clampPermissionModeForEngine('unknown', AgentProvider.PI)).toBe(PermissionMode.DEFAULT);
    expect(supportsAuto('any-model', AgentProvider.PI, AgentProvider.PI)).toBe(true);
  });
});
