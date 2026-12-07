import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentProvider } from '@orbit/shared';
import { resolveProviderExec } from './custom-provider';
import { encryptSecret } from './provider-crypto';

test('Grok dispatch uses the selected xAI key and endpoint, or the runner sign-in', () => {
  process.env.PROVIDER_SECRET_KEY = 'grok-dispatch-test';
  const engine = AgentProvider.GROK;
  const row = {
    slug: 'xai', runtime: 'grok', baseUrl: 'https://api.x.ai/v1', presetSlug: 'xai',
    apiKeyEnc: encryptSecret('test-key'), defaultModel: 'grok-4.6', enabled: true, models: [],
  };
  const key = resolveProviderExec({ engine, declaredProvider: row.slug, declaredProviderBuiltin: false, customRow: row });
  assert.equal(key.provider, engine);
  assert.equal(key.env?.XAI_API_KEY, 'test-key');
  assert.equal(key.env?.ORBIT_GROK_BASE_URL, row.baseUrl);
  const login = resolveProviderExec({ engine, declaredProvider: 'grok', customRow: null });
  assert.equal(login.provider, engine);
  assert.equal(login.env?.XAI_API_KEY, undefined);
});
