import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { COMPATIBILITY_GUARD_SLUGS } from './providers.service';
import { pickFreeSlug } from './provider-slug';

/**
 * Migration 2523 replayed on the migrated schema with its guard taken away and a key holding `orbit-models`
 * (docs/orbit-models-design.md §5.1): the holder and every stored reference move aside, the guard takes the name, and a
 * second run changes nothing. It runs inside a transaction that is rolled back.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/orbit-models-provider-migration.pg.spec.ts
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = URL ? false : 'set COORDINATOR_PG_URL to run';
const MIGRATION = readFileSync(
  path.resolve(__dirname, '../../prisma/migrations/2523_orbit_models_provider/migration.sql'), 'utf8',
);
const GUARD = '00000000-0000-7000-8000-000000002523';
const OWNER = '00000000-0000-7000-8000-0000000a2523';
const KEY = '00000000-0000-7000-8000-0000000b2523';
const TAKEN = '00000000-0000-7000-8000-0000000c2523';

test('nothing a person connects is given the slug', () => {
  assert.equal(pickFreeSlug('orbit-models', []), 'orbit-models-2');
  assert.ok(COMPATIBILITY_GUARD_SLUGS.includes('orbit-models'));
});

test('2523 moves a holder of orbit-models aside with every reference, and runs twice', { skip, timeout: 60_000 }, async () => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  await client.connect();
  const one = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows[0];
  try {
    await verifyCoordinatorPgIdentity(client);
    await client.query('BEGIN');
    // As a database stood before the migration.
    await client.query('DROP TRIGGER model_provider_builtin_orbit_models_guard_delete ON model_provider');
    await client.query('DROP TRIGGER model_provider_builtin_orbit_models_guard_rename ON model_provider');
    await client.query('ALTER TABLE model_provider DROP CONSTRAINT model_provider_builtin_orbit_models_guard_shape');
    await client.query('DELETE FROM model_provider WHERE id = $1', [GUARD]);

    await client.query(`INSERT INTO "user" (id, email, name, preferences) VALUES ($1, 'orbit-models-2523@example.invalid', 'x', $2)`,
      [OWNER, {
        defaultModels: { 'orbit-models': 'm', 'claude:orbit-models': 'n', 'opencode/orbit-models': 'o', opencode: 'orbit-orbit-models/p', codex: 'q' },
        subagentBlockedProviders: ['claude', 'orbit-models'],
      }]);
    for (const [id, slug] of [[KEY, 'orbit-models'], [TAKEN, 'orbit-models-2']]) {
      await client.query(`INSERT INTO model_provider (id, slug, label, runtime, base_url, api_key_enc, owner_id, updated_at)
        VALUES ($1, $2, 'Orbit models', 'claude', 'https://api.invalid', 'iv:tag:ct', $3, now())`, [id, slug, OWNER]);
    }
    const [current, legacy] = [
      await one(`INSERT INTO session (id, owner_id, prompt, title, provider, provider_builtin, updated_at)
        VALUES (gen_random_uuid(), $1, 'x', 'x', 'orbit-models', false, now()) RETURNING id`, [OWNER]),
      await one(`INSERT INTO session (id, owner_id, prompt, title, provider, model, updated_at)
        VALUES (gen_random_uuid(), $1, 'x', 'x', 'opencode', 'orbit-orbit-models/m', now()) RETURNING id`, [OWNER]),
    ];

    await client.query(MIGRATION);

    const check = async () => {
      assert.equal((await one('SELECT slug FROM model_provider WHERE id = $1', [KEY])).slug, 'orbit-models-3');
      assert.equal((await one('SELECT provider FROM session WHERE id = $1', [current.id])).provider, 'orbit-models-3');
      assert.equal((await one('SELECT model FROM session WHERE id = $1', [legacy.id])).model, 'orbit-orbit-models-3/m');
      assert.deepEqual((await one('SELECT preferences FROM "user" WHERE id = $1', [OWNER])).preferences, {
        defaultModels: {
          'orbit-models-3': 'm', 'claude:orbit-models-3': 'n', 'opencode/orbit-models-3': 'o', opencode: 'orbit-orbit-models-3/p', codex: 'q',
        },
        subagentBlockedProviders: ['claude', 'orbit-models-3'],
      });
      assert.equal((await one(`SELECT id FROM model_provider WHERE slug = 'orbit-models'`)).id, GUARD);
    };
    await check();

    // A session on Orbit's own models from here on is no key's, so the second run leaves it.
    const ours = await one(`INSERT INTO session (id, owner_id, prompt, title, provider, updated_at)
      VALUES (gen_random_uuid(), $1, 'x', 'x', 'orbit-models', now()) RETURNING id`, [OWNER]);
    await client.query(MIGRATION);
    await check();
    assert.equal((await one('SELECT provider FROM session WHERE id = $1', [ours.id])).provider, 'orbit-models');

    for (const sql of [
      `DELETE FROM model_provider WHERE slug = 'orbit-models'`,
      `UPDATE model_provider SET slug = 'elsewhere' WHERE slug = 'orbit-models'`,
      `UPDATE model_provider SET api_key_enc = 'k' WHERE slug = 'orbit-models'`,
    ]) {
      await client.query('SAVEPOINT s');
      await assert.rejects(client.query(sql), /reserved for the platform|orbit_models_guard_shape/);
      await client.query('ROLLBACK TO SAVEPOINT s');
    }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
});
