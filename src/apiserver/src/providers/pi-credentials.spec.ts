import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { AgentProvider, PermissionMode, derivePermissionSemantics } from '@orbit/shared';
import { normalizeBuiltinPermissionMode, normalizeEffortForProvider, normalizeRuntimeProvider } from '../common/runtime-provider';
import { PI_MODELS_JSON_VAR, resolveProviderExec, type ModelProviderRow } from './custom-provider';
import { parseModelMetadata, setModelMetadata } from './model-catalog';
import { encryptSecret } from './provider-crypto';

process.env.PROVIDER_SECRET_KEY ??= 'pi-credentials-test-key';

function keyRow(over: Partial<ModelProviderRow> & { slug: string; runtime: string; baseUrl: string; secret: string }): ModelProviderRow {
  const { secret, ...rest } = over;
  return {
    apiKeyEnc: encryptSecret(secret),
    defaultModel: null,
    enabled: true,
    followsPreset: true,
    presetSlug: null,
    models: [],
    ...rest,
  };
}

test('PI engine built-in ~/.pi/agent config uses runner catalog and strips ORBIT_PI_MODELS_JSON', () => {
  const exec = resolveProviderExec({
    engine: AgentProvider.PI,
    declaredProvider: AgentProvider.PI,
    declaredProviderBuiltin: true,
    customRow: null,
    sessionModel: null,
    usesRuntimeDefaultModel: true,
    runtimeDefaultModels: { pi: 'anthropic/claude-sonnet-4-5' },
    modelCatalog: {
      pi: [
        { value: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
        { value: 'custom-local/my-model', label: 'Local Model' },
      ],
    },
    workspaceEnv: {
      KEEP_ME: '1',
      [PI_MODELS_JSON_VAR]: '{"providers":{"spoof":{}}}',
    },
  });

  assert.equal(exec.provider, AgentProvider.PI);
  assert.equal(exec.model, 'anthropic/claude-sonnet-4-5');
  assert.equal(exec.runnerModel, undefined);
  assert.deepEqual(exec.env, { KEEP_ME: '1' });
});

test('PI engine synthesizes dialect-normalized models.json across all 4 model-API dialects', () => {
  const cases = [
    {
      slug: 'ant',
      runtime: 'claude',
      presetSlug: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1/',
      model: 'claude-opus-5',
      expectedApi: 'anthropic-messages',
      expectedBaseUrl: 'https://api.anthropic.com',
      expectedContextWindow: 1_000_000,
    },
    {
      slug: 'oai',
      runtime: 'codex',
      presetSlug: 'openai',
      baseUrl: 'https://api.openai.com/v1/',
      model: 'gpt-5.1',
      expectedApi: 'openai-responses',
      expectedBaseUrl: 'https://api.openai.com/v1',
      expectedContextWindow: 400_000,
    },
    {
      slug: 'moon',
      runtime: 'kimi',
      presetSlug: 'moonshot',
      baseUrl: 'https://api.moonshot.ai/v1/',
      model: 'kimi-k2.7-code',
      expectedApi: 'openai-completions',
      expectedBaseUrl: 'https://api.moonshot.ai/v1',
      expectedContextWindow: 256_000,
    },
    {
      slug: 'gem',
      runtime: 'antigravity',
      presetSlug: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-3.8-flash',
      expectedApi: 'google-generative-ai',
      expectedBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      expectedContextWindow: 1_048_576,
    },
  ];

  for (const c of cases) {
    const row = keyRow({
      slug: c.slug,
      runtime: c.runtime,
      presetSlug: c.presetSlug,
      baseUrl: c.baseUrl,
      secret: `secret-${c.slug}`,
    });
    const exec = resolveProviderExec({
      engine: AgentProvider.PI,
      declaredProvider: c.slug,
      declaredProviderBuiltin: false,
      customRow: row,
      sessionModel: c.model,
      usesRuntimeDefaultModel: true,
    });

    assert.equal(exec.provider, AgentProvider.PI);
    assert.equal(exec.model, c.model);
    assert.equal(exec.runnerModel, `orbit-${c.slug}/${c.model}`);
    const modelsJson = JSON.parse(exec.env?.[PI_MODELS_JSON_VAR] ?? '{}');
    const provider = modelsJson.providers?.[`orbit-${c.slug}`];
    assert.ok(provider, `expected orbit-${c.slug} provider`);
    assert.equal(provider.api, c.expectedApi);
    assert.equal(provider.baseUrl, c.expectedBaseUrl);
    assert.equal(provider.apiKey, `secret-${c.slug}`);
    assert.equal(provider.models.length, 1);
    const spec = provider.models[0];
    assert.equal(spec.id, c.model);
    assert.equal(spec.contextWindow, c.expectedContextWindow);
    assert.ok(spec.maxTokens > 0 && spec.maxTokens <= spec.contextWindow);
    assert.equal(typeof spec.reasoning, 'boolean');
    assert.deepEqual(spec.input, ['text', 'image']);
    assert.equal(typeof spec.cost.input, 'number');
    assert.equal(typeof spec.cost.output, 'number');
    assert.equal(typeof spec.cost.cacheRead, 'number');
    assert.equal(typeof spec.cost.cacheWrite, 'number');
  }
});

test('PI models.json synthesis uses refreshed models.dev metadata when available', () => {
  setModelMetadata(
    parseModelMetadata({
      deepseek: {
        models: {
          'deepseek-flash': {
            id: 'deepseek-flash',
            name: 'DeepSeek Flash Live',
            reasoning: false,
            modalities: { input: ['text'], output: ['text'] },
            limit: { context: 512_000, output: 32_768 },
            cost: { input: 0.25, output: 0.6, cache_read: 0.03, cache_write: 0.3 },
          },
        },
      },
    }),
  );
  try {
    const row = keyRow({
      slug: 'deepseek',
      runtime: 'claude',
      presetSlug: 'deepseek',
      baseUrl: 'https://api.deepseek.com/anthropic',
      secret: 'ds-key-123',
    });
    const exec = resolveProviderExec({
      engine: AgentProvider.PI,
      declaredProvider: 'deepseek',
      declaredProviderBuiltin: false,
      customRow: row,
      sessionModel: 'deepseek-flash',
    });
    const parsed = JSON.parse(exec.env?.[PI_MODELS_JSON_VAR] ?? '{}');
    const spec = parsed.providers['orbit-deepseek'].models[0];
    assert.deepEqual(spec, {
      id: 'deepseek-flash',
      name: 'DeepSeek Flash Live',
      reasoning: false,
      input: ['text'],
      cost: { input: 0.25, output: 0.6, cacheRead: 0.03, cacheWrite: 0.3 },
      contextWindow: 512_000,
      maxTokens: 32_768,
    });
  } finally {
    setModelMetadata(new Map());
  }
});

test('PI rejects Cursor keys and sk-ant-oat subscription tokens', () => {
  const cursorRow = keyRow({
    slug: 'cursor-key',
    runtime: 'cursor',
    presetSlug: 'cursor-api',
    baseUrl: 'https://api2.cursor.sh',
    secret: 'key_cursor_123',
  });
  assert.throws(
    () => resolveProviderExec({ engine: AgentProvider.PI, declaredProvider: 'cursor-key', declaredProviderBuiltin: false, customRow: cursorRow }),
    /cannot run on PI/,
  );

  const subRow = keyRow({
    slug: 'claude-sub',
    runtime: 'claude',
    presetSlug: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    secret: 'sk-ant-oat01-secret',
  });
  assert.throws(
    () => resolveProviderExec({ engine: AgentProvider.PI, declaredProvider: 'claude-sub', declaredProviderBuiltin: false, customRow: subRow }),
    /cannot run on PI/,
  );
});

test('PI runtime-provider normalization and root-safe permission modes', () => {
  assert.equal(normalizeRuntimeProvider('pi'), AgentProvider.PI);
  assert.equal(normalizeEffortForProvider(AgentProvider.PI, 'medium'), 'medium');
  assert.equal(normalizeEffortForProvider(AgentProvider.PI, 'off'), 'off');
  for (const mode of Object.values(PermissionMode)) {
    // Runs cleanly even on root runners without falling into Claude's root refusal.
    assert.equal(normalizeBuiltinPermissionMode(AgentProvider.PI, 'any-model', mode, false, true), mode);
    assert.equal(derivePermissionSemantics(AgentProvider.PI, mode, 'any-model', true).honored, true);
  }
  assert.throws(
    () => normalizeBuiltinPermissionMode(AgentProvider.PI, 'any-model', 'bogus' as PermissionMode, false, true),
    /PI cannot enforce permission mode/,
  );
});
