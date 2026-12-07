import { expect, it } from 'vitest';
import { AgentProvider, GROK_PERMISSION_MODES, PermissionMode } from './enums';
import { credentialEngines, defaultEngineOf, ENGINE_CLI_NAMES } from './providerEngines';
import { PROVIDER_TRANSPORTS, supportsMidTurnSteer } from './providerTransport';
import { PROVIDER_PRESETS } from './providerPresets';
import { derivePermissionSemantics } from './permissionSemantics';
import { DEFAULT_MODEL_BY_PROVIDER } from './models';

it('routes a Grok sign-in and an xAI Responses key to Grok Build', () => {
  const engine = AgentProvider.GROK;
  expect(engine).toBe('grok');
  expect(ENGINE_CLI_NAMES[engine]).toBe('Grok Build');
  expect(credentialEngines({ kind: 'login', engine })).toEqual([engine]);
  expect(defaultEngineOf({
    kind: 'key', runtime: engine, presetSlug: 'xai', baseUrl: 'https://api.x.ai/v1', subscriptionToken: false,
  })).toBe(engine);
  expect(PROVIDER_TRANSPORTS[engine]).toBe('json-rpc');
  expect(supportsMidTurnSteer(engine)).toBe(false);
  expect(DEFAULT_MODEL_BY_PROVIDER[engine]).toBe('default');
  expect(PROVIDER_PRESETS.find((preset) => preset.slug === 'xai')).toMatchObject({
    runtime: engine, baseUrl: 'https://api.x.ai/v1', defaultModel: 'grok-4.6',
  });
  for (const mode of GROK_PERMISSION_MODES) expect(derivePermissionSemantics(engine, mode).honored).toBe(true);
  expect(derivePermissionSemantics(engine, 'unknown').honored).toBe(false);
});
