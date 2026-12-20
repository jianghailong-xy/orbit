import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { AgentProvider } from '@orbit/shared';
import { encryptSecret } from './provider-crypto';
import { resolveProviderExec } from './custom-provider';
import { ownsNoModels } from './preset-overlay';
import { ProvidersService } from './providers.service';

process.env.PROVIDER_SECRET_KEY = 'test-master-key';

// A custom endpoint whose owner saved it before adding a model (docs/mocks/provider-key-no-models).
const EMPTY = {
  slug: 'my-endpoint',
  label: 'My endpoint',
  runtime: 'claude',
  baseUrl: 'https://llm.example.internal/v1',
  apiKeyEnc: encryptSecret('sk-local'),
  models: [],
  defaultModel: null,
  presetSlug: null,
  followsPreset: false,
  enabled: true,
};

test('a custom endpoint with no models and no default offers none', () => {
  assert.equal(ownsNoModels(EMPTY), true);
  // A row left with blank entries offers none either.
  assert.equal(ownsNoModels({ ...EMPTY, models: [{ value: '  ', label: '' }] }), true);
});

test('a model in the list, or a default model, is something to run', () => {
  assert.equal(ownsNoModels({ ...EMPTY, models: [{ value: 'qwen3.8-27b', label: 'Qwen' }] }), false);
  assert.equal(ownsNoModels({ ...EMPTY, defaultModel: 'qwen3.8-27b' }), false);
});

test('a key whose models come from the runtime CLI, or a vendor catalogue, never counts', () => {
  // Anthropic follows the Claude CLI's own catalogue; Cursor lists its own on each runner.
  assert.equal(ownsNoModels({ ...EMPTY, presetSlug: 'anthropic', followsPreset: true }), false);
  assert.equal(ownsNoModels({ ...EMPTY, runtime: AgentProvider.CURSOR }), false);
  // A DeepSeek key following its preset gets the catalogue's list.
  assert.equal(ownsNoModels({ ...EMPTY, presetSlug: 'deepseek', followsPreset: true }), false);
  // The same vendor with its list edited down to nothing is the key's own empty list.
  assert.equal(ownsNoModels({ ...EMPTY, presetSlug: 'deepseek', followsPreset: false }), true);
});

test('dispatch refuses the key instead of sending the engine default to its endpoint', () => {
  for (const engine of [AgentProvider.CLAUDE, AgentProvider.OPENCODE, AgentProvider.PI]) {
    assert.throws(
      () => resolveProviderExec({ declaredProvider: 'my-endpoint', declaredProviderBuiltin: false, customRow: EMPTY, engine, sessionModel: null }),
      /provider "my-endpoint" has no models configured/,
    );
  }
  // An explicit pin does not get past it either: the key offers nothing to pin.
  assert.throws(
    () => resolveProviderExec({ declaredProvider: 'my-endpoint', declaredProviderBuiltin: false, customRow: EMPTY, sessionModel: 'claude-opus-5' }),
    /has no models configured/,
  );
});

test('an agent is not offered the key, while the pickers still list it', async () => {
  const service = new ProvidersService(
    {
      user: { findUnique: async () => ({ role: 'MEMBER' }) },
      modelProvider: { findMany: async () => [{ ...EMPTY, id: 'row-1', ownerId: 'user-1' }] },
      providerPool: { findMany: async () => [] },
    } as never,
    {} as never,
    { snapshot: () => null } as never,
  );
  const usable = await service.listUsable('user-1');
  assert.equal(usable.some((p) => p.slug === 'my-endpoint'), false);
  const [picker] = await service.listPublic('user-1');
  assert.equal(picker.slug, 'my-endpoint');
});

test('testing a saved key uses the key it holds, keeps the key out of the answer and changes nothing', async () => {
  const row = { ...EMPTY, id: 'row-1', ownerId: 'user-1', enabled: false, models: [{ value: 'qwen3.8-27b', label: 'Qwen' }] };
  let updated = false;
  const service = new ProvidersService(
    {
      modelProvider: {
        findFirst: async (args: { where: { id: string; ownerId: string } }) =>
          args.where.id === 'row-1' && args.where.ownerId === 'user-1' ? row : null,
        update: async () => {
          updated = true;
        },
      },
    } as never,
    {} as never,
    {} as never,
  );
  let asked: { apiKey: string; model?: string; baseUrl: string } | null = null;
  (service as unknown as { testConnection: (dto: { apiKey: string; model?: string; baseUrl: string }) => Promise<unknown> }).testConnection =
    async (dto) => {
      asked = dto;
      return { ok: false, status: 401, message: 'invalid key sk-local for this endpoint' };
    };
  const answer = await service.testStored('user-1', 'row-1');
  assert.deepEqual(asked, { baseUrl: row.baseUrl, apiKey: 'sk-local', model: 'qwen3.8-27b', runtime: 'claude' });
  assert.equal(answer.ok, false);
  assert.equal(answer.message.includes('sk-local'), false);
  assert.equal(answer.enabled, false);
  assert.equal(updated, false);
  // Another owner's key is not found, and a key with no model is not sent anywhere.
  await assert.rejects(() => service.testStored('user-2', 'row-1'), /provider not found/);
  row.models = [];
  const none = await service.testStored('user-1', 'row-1');
  assert.match(none.message, /no models configured/);
});
