import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AgentProvider } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { encryptSecret } from './provider-crypto';
import { teamCloudCredentialForEngine } from './team-cloud-key';

process.env.PROVIDER_SECRET_KEY ??= 'team-cloud-key-unit-spec-secret';

function keyRow(overrides: {
  id: string;
  slug: string;
  runtime?: string;
  baseUrl?: string;
  apiKey?: string;
  models?: Array<{ value: string; label: string }>;
  defaultModel?: string | null;
  followsPreset?: boolean;
  presetSlug?: string | null;
}) {
  return {
    id: overrides.id,
    ownerId: 'team-1',
    slug: overrides.slug,
    label: overrides.slug,
    runtime: overrides.runtime ?? 'claude',
    baseUrl: overrides.baseUrl ?? 'https://api.anthropic.com',
    apiKeyEnc: encryptSecret(overrides.apiKey ?? 'sk-ant-api03-test-key'),
    models: overrides.models ?? [],
    defaultModel: overrides.defaultModel ?? null,
    followsPreset: overrides.followsPreset ?? false,
    presetSlug: overrides.presetSlug ?? null,
    enabled: true,
  };
}

function fakeDb(keys: ReturnType<typeof keyRow>[]) {
  return {
    modelProvider: {
      findMany: async () => keys,
    },
    providerPool: {
      findMany: async () => [],
    },
  } as unknown as PrismaService;
}

test('teamCloudCredentialForEngine prefers the first compatible key that lists the requested model and falls back to order when none does', async () => {
  const first = keyRow({
    id: 'k1',
    slug: 'first-key',
    models: [{ value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }],
    defaultModel: 'claude-sonnet-5-5',
  });
  const second = keyRow({
    id: 'k2',
    slug: 'second-key',
    models: [{ value: 'claude-opus-5-5', label: 'Opus 5.5' }],
    defaultModel: 'claude-opus-5-5',
  });
  const third = keyRow({
    id: 'k3',
    slug: 'third-key',
    models: [{ value: 'claude-opus-5-5', label: 'Opus 5.5' }],
    defaultModel: 'claude-opus-5-5',
  });
  const db = fakeDb([first, second, third]);

  const forOpus = await teamCloudCredentialForEngine(db, 'team-1', AgentProvider.CLAUDE, 'claude-opus-5-5');
  assert.equal(forOpus?.kind, 'key');
  assert.equal(forOpus?.slug, 'second-key', 'picks the first key listing the requested model');

  const forSonnet = await teamCloudCredentialForEngine(db, 'team-1', AgentProvider.CLAUDE, 'claude-sonnet-5-5');
  assert.equal(forSonnet?.kind, 'key');
  assert.equal(forSonnet?.slug, 'first-key');

  const forUnlisted = await teamCloudCredentialForEngine(db, 'team-1', AgentProvider.CLAUDE, 'claude-haiku-5-5');
  assert.equal(forUnlisted?.kind, 'key');
  assert.equal(forUnlisted?.slug, 'first-key', 'falls back to existing order when no key lists the model');

  const forUnset = await teamCloudCredentialForEngine(db, 'team-1', AgentProvider.CLAUDE, null);
  assert.equal(forUnset?.kind, 'key');
  assert.equal(forUnset?.slug, 'first-key', 'keeps existing order when no model is named');
});
