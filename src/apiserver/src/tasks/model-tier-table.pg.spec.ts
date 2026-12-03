/**
 * `model_tier` (migration 2143, docs/model-tier-table-design.md §4 and §7.1) on a real PostgreSQL that every migration
 * ran on from empty: the table holds the 14 starting rows of §4, in that order, with their ids, sizes, efforts and
 * measured dates, every rule key is modelRuleKey of its id, and ModelTierTable reads them as routing will.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/tasks/model-tier-table.pg.spec.ts
 *
 * Read only.
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { modelRuleKey } from '../runner-api/model-identity';
import { ModelTierTable } from './model-tier-table';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const MIGRATIONS = join(__dirname, '..', '..', 'prisma', 'migrations');

const LH = { L: 'high', XL: 'max' };
const LM = { S: 'low', M: 'medium' };
const MEASURED = '2026-11-21';

/** Design §4, row by row: name, sizes → effort, ids, measured. */
const SECTION_4: Array<[string, Record<string, string>, string[], string | null]> = [
  ['Claude Sonnet 5.5', LM, ['claude-sonnet-5-5'], null],
  ['Claude Fable 5.2', LH, ['claude-fable-5-2'], MEASURED],
  ['Claude Opus 5.5', LH, ['claude-opus-5-5'], null],
  ['Gemini 3.8 Flash', LM, ['gemini-3.8-flash'], null],
  ['Gemini 4 Neon', LH, ['gemini-4-neon'], null],
  ['Claude Haiku 5.5', { S: 'low' }, ['claude-haiku-5-5'], null],
  ['Kimi K3.1 Pro', LH, ['kimi-k3.1-pro', 'kimi-code/k3.1-pro'], null],
  ['Kimi K3', { S: 'low', M: 'high', L: 'high', XL: 'max' }, ['kimi-k3', 'kimi-code/k3'], null],
  ['Gemini Pro Orchestrator Neon', LH, ['gemini-pro-orchestrator-neon'], MEASURED],
  ['DeepSeek V4.1 Flash', LM, ['deepseek-flash'], MEASURED],
  ['Grok 4.7', LM, ['grok-4.7'], MEASURED],
  ['GPT-5.6 Sol', LM, ['gpt-5.6-sol'], MEASURED],
  ['GPT-5.6 Terra', LM, ['gpt-5.6-terra'], MEASURED],
  ['GPT-5.6 Luna', LM, ['gpt-5.6-luna'], MEASURED],
];

test('a fresh database migrates to the 14 starting rows of model_tier, in order', {
  skip, concurrency: 1, timeout: 120_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  // Every migration of this tree ran, 2143 among them: the database was migrated from empty by the whole chain.
  const dirs = readdirSync(MIGRATIONS).filter((dir) => /^\d{4}_/.test(dir)).sort();
  const applied = (await sql.query<{ migration_name: string }>(
    'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
  )).rows.map((r) => r.migration_name).sort();
  assert.deepEqual(applied, dirs);
  assert.ok(applied.includes('2143_model_tier'));

  // The rows as stored, by SQL: no client in between.
  const stored = (await sql.query<{
    position: number; name: string; ids: string[]; rule_keys: string[]; tiers: Record<string, string>;
    measured_on: string | null; added_by: string; added_by_id: string | null; source_url: string | null;
  }>(
    `SELECT position, name, ids, rule_keys, tiers, to_char(measured_on, 'YYYY-MM-DD') AS measured_on,
            added_by, added_by_id, source_url
       FROM model_tier ORDER BY position`,
  )).rows;
  assert.deepEqual(stored.map((r) => [r.position, r.name, r.tiers, r.ids, r.measured_on]),
    SECTION_4.map(([name, tiers, ids, measured], i) => [i + 1, name, tiers, ids, measured]));
  for (const r of stored) {
    assert.deepEqual(r.rule_keys, r.ids.map(modelRuleKey), `${r.name}: rule_keys are modelRuleKey of its ids`);
    assert.deepEqual([r.added_by, r.added_by_id, r.source_url], ['initial', null, null], r.name);
  }
  // No rule key names two rows.
  const keys = stored.flatMap((r) => r.rule_keys);
  assert.equal(new Set(keys).size, keys.length);

  // What the database itself holds to.
  await assert.rejects(sql.query(
    `INSERT INTO model_tier (id, position, name, ids, rule_keys, tiers, added_by)
     VALUES (gen_random_uuid(), 1, 'x', ARRAY['x'], ARRAY['x'], '{}', 'admin')`,
  ), /model_tier_position_key/);
  await assert.rejects(sql.query(
    `INSERT INTO model_tier (id, position, name, ids, rule_keys, tiers, added_by)
     VALUES (gen_random_uuid(), 100, 'x', ARRAY['x'], ARRAY['x'], '{}', 'someone')`,
  ), /model_tier_added_by_chk/);
  await assert.rejects(sql.query(
    `INSERT INTO model_tier (id, position, name, ids, rule_keys, tiers, added_by)
     VALUES (gen_random_uuid(), 100, 'x', ARRAY['x', 'y'], ARRAY['x'], '{}', 'admin')`,
  ), /model_tier_rule_keys_chk/);

  // The reader, through the Prisma client, gives routing the same table.
  const rows = await new ModelTierTable(prisma).rows();
  assert.deepEqual(rows.map((r) => [r.position, r.name, r.tiers, r.ids, r.ruleKeys, r.measuredOn, r.addedBy]),
    stored.map((r) => [r.position, r.name, r.tiers, r.ids, r.rule_keys, r.measured_on, r.added_by]));
});
