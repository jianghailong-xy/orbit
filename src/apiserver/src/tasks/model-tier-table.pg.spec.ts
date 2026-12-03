/**
 * `model_tier` (migrations 2143, 2181, 2191 and 2193, docs/model-tier-table-design.md §4 and §7.1) on a real PostgreSQL that
 * every migration ran on from empty: the table holds the 19 starting rows of §4, in that order, with their ids, sizes,
 * efforts, measured dates and sources, every rule key is modelRuleKey of its id, ModelTierTable reads them as routing
 * will, 2181 and 2191 leave alone a row whose ids were edited, and neither they nor 2193 put an id in two rows.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/tasks/model-tier-table.pg.spec.ts
 *
 * Writes only inside a transaction it rolls back.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { modelRuleKey } from '../runner-api/model-identity';
import { matchCatalogue, modelTierRowOf } from './model-routing';
import { ModelTierTable } from './model-tier-table';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const MIGRATIONS = join(__dirname, '..', '..', 'prisma', 'migrations');

const LH = { L: 'high', XL: 'max' };
const LM = { S: 'low', M: 'medium' };
const MEASURED = '2026-11-21';
const DEEPSEEK_ROW = '01a23745-0589-7af7-a529-7affb3094b6c';
const DEEPSEEK_IDS = ['deepseek-v41-flash-1017', 'deepseek-v4-1-flash-free', 'deepseek-flash'];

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
  ['DeepSeek V4.1 Flash', LM, ['deepseek-v41-flash-1017', 'deepseek-v4-1-flash-free', 'deepseek-flash'], MEASURED],
  ['Grok 4.7', LM, ['grok-4.7'], MEASURED],
  ['GPT-6.2 Sol', LM, ['gpt-6.2-sol'], null],
  ['GPT-6.1 Terra', LM, ['gpt-6.1-terra'], null],
  ['GPT-6 Luna', LM, ['gpt-6-luna'], null],
  ['Gemini 4 Carbon', LH, ['gemini-4-carbon'], null],
  ['Gemini 4 Hydrogen', LM, ['gemini-4-hydrogen'], null],
  ['Gemini Pro Orchestrator', LH, ['gemini-pro-orchestrator'], null],
  ['Gemini Pro Orchestrator Argon', LH, ['gemini-pro-orchestrator-argon'], null],
  ['GPT-6.2 Astra', LH, ['gpt-6.2-astra'], null],
];

const GPT_ROWS = [
  { id: '01a23745-058b-73b4-92d2-2acd9c1f61c9', position: 12, seeded: 'gpt-5.6-sol', name: 'GPT-6.2 Sol', model: 'gpt-6.2-sol', key: 'gpt-6-2-sol' },
  { id: '01a23745-058c-7c21-a1be-8e93eb32a849', position: 13, seeded: 'gpt-5.6-terra', name: 'GPT-6.1 Terra', model: 'gpt-6.1-terra', key: 'gpt-6-1-terra' },
  { id: '01a23745-058d-7b38-8ba2-ed7b3d7c1f86', position: 14, seeded: 'gpt-5.6-luna', name: 'GPT-6 Luna', model: 'gpt-6-luna', key: 'gpt-6-luna' },
];

const BLOG = 'https://blog.google/innovation-and-ai/models-and-research/gemini-models';
/** The rows 2191 adds: position, name, id, sizes → effort, the Google page they were read from. */
const GEMINI_ROWS: Array<[number, string, string, Record<string, string>, string]> = [
  [15, 'Gemini 4 Carbon', 'gemini-4-carbon', LH, `${BLOG}/introducing-gemini-4-carbon/`],
  [16, 'Gemini 4 Hydrogen', 'gemini-4-hydrogen', LM, `${BLOG}/introducing-gemini-4-hydrogen/`],
  [17, 'Gemini Pro Orchestrator', 'gemini-pro-orchestrator', LH, 'https://antigravity.google/docs/models/'],
  [18, 'Gemini Pro Orchestrator Argon', 'gemini-pro-orchestrator-argon', LH,
    'https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md'],
];

const ASTRA_SOURCE = 'https://openai.com/index/introducing-gpt-6-2-astra-sol/';

test('a fresh database migrates to the 19 starting rows of model_tier, in order', {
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
  assert.ok(applied.includes('2181_model_tier_deepseek_v41_flash'));
  assert.ok(applied.includes('2191_model_tier_gpt6_gemini4'));
  assert.ok(applied.includes('2193_model_tier_gpt62_astra'));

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
    assert.deepEqual([r.added_by, r.added_by_id, r.source_url],
      ['initial', null, r.name === 'GPT-6.2 Astra' ? ASTRA_SOURCE : GEMINI_ROWS.find(([, name]) => name === r.name)?.[4] ?? null],
      r.name);
  }
  // No rule key and no id names two rows.
  const keys = stored.flatMap((r) => r.rule_keys);
  assert.equal(new Set(keys).size, keys.length);
  const ids = stored.flatMap((r) => r.ids);
  assert.equal(new Set(ids).size, ids.length);
  // No GPT-5.6 id is left anywhere.
  assert.deepEqual([...ids, ...keys].filter((id) => /^gpt-5[.-]6/.test(id)), []);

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

  // DeepSeek V4.1 Flash is the seeded row at position 10, and each of its three spellings is that row.
  const deepseek = rows.find((r) => r.id === DEEPSEEK_ROW)!;
  assert.deepEqual([deepseek.position, deepseek.name, deepseek.tiers, deepseek.ids],
    [10, 'DeepSeek V4.1 Flash', LM, DEEPSEEK_IDS]);
  for (const id of DEEPSEEK_IDS) assert.equal(modelTierRowOf(id, rows)?.id, DEEPSEEK_ROW, id);

  // The GPT rows are the seeded ones, now 6.x: each id takes its own row, and inherits nothing.
  for (const gpt of GPT_ROWS) {
    const row = rows.find((r) => r.id === gpt.id)!;
    assert.deepEqual([row.position, row.name, row.ids, row.ruleKeys, row.tiers, row.measuredOn, row.sourceUrl],
      [gpt.position, gpt.name, [gpt.model], [gpt.key], LM, null, null]);
  }
  // So are the new Gemini rows, unmeasured, each with its source.
  assert.deepEqual(
    rows.filter((r) => r.position > 14 && r.position <= 18).map((r) => [r.position, r.name, r.ids, r.ruleKeys, r.tiers, r.measuredOn, r.addedBy, r.sourceUrl]),
    GEMINI_ROWS.map(([position, name, id, tiers, source]) => [position, name, [id], [id], tiers, null, 'initial', source]),
  );
  const offered = [...GPT_ROWS.map((gpt) => gpt.model), ...GEMINI_ROWS.map(([, , id]) => id)];
  assert.deepEqual(matchCatalogue(offered, rows).map((match) => [match.row?.name, match.inheritedFrom]),
    [...GPT_ROWS.map((gpt) => gpt.name), ...GEMINI_ROWS.map(([, name]) => name)].map((name) => [name, null]));
  // GPT-6.2 Astra is the row 2193 adds: the flagship's sizes, unmeasured, with OpenAI's page, and the id takes it itself.
  const astra = modelTierRowOf('gpt-6.2-astra', rows)!;
  assert.deepEqual([astra.position, astra.name, astra.ids, astra.ruleKeys, astra.tiers, astra.measuredOn, astra.addedBy, astra.sourceUrl],
    [19, 'GPT-6.2 Astra', ['gpt-6.2-astra'], ['gpt-6-2-astra'], LH, null, 'initial', ASTRA_SOURCE]);
  assert.deepEqual(matchCatalogue(['gpt-6.2-astra'], rows), [{ row: astra, inheritedFrom: null }]);
  // The older Sol versions have no tier.
  assert.deepEqual(matchCatalogue(['gpt-6.1-sol', 'gpt-6-sol'], rows).map((match) => match.row), [null, null]);
});

test('2181 changes the DeepSeek row only from its seeded ids, and never puts an id in two rows', {
  skip, concurrency: 1, timeout: 60_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  t.after(async () => {
    await sql.query('ROLLBACK').catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const migration = readFileSync(join(MIGRATIONS, '2181_model_tier_deepseek_v41_flash', 'migration.sql'), 'utf8');
  const row = async () => (await sql.query<{ name: string; ids: string[]; rule_keys: string[] }>(
    'SELECT name, ids, rule_keys FROM model_tier WHERE id = $1', [DEEPSEEK_ROW],
  )).rows[0];
  const hold = (ids: string[]) => sql.query(
    "UPDATE model_tier SET name = 'before', ids = $2, rule_keys = $2 WHERE id = $1", [DEEPSEEK_ROW, ids],
  );

  await sql.query('BEGIN');
  await hold(['deepseek-flash']);
  await sql.query(migration);
  assert.deepEqual(await row(), { name: 'DeepSeek V4.1 Flash', ids: DEEPSEEK_IDS, rule_keys: DEEPSEEK_IDS });

  // An admin's own ids stand.
  const edited = ['deepseek-flash', 'deepseek-mine'];
  await hold(edited);
  await sql.query(migration);
  assert.deepEqual(await row(), { name: 'before', ids: edited, rule_keys: edited });

  // Another row already holding one of the new ids: nothing changes.
  await hold(['deepseek-flash']);
  await sql.query(
    `INSERT INTO model_tier (id, position, name, ids, rule_keys, tiers, added_by)
     VALUES (gen_random_uuid(), 100, 'x', ARRAY['deepseek-v41-flash-1017'], ARRAY['deepseek-v41-flash-1017'], '{}', 'admin')`,
  );
  await sql.query(migration);
  assert.deepEqual(await row(), { name: 'before', ids: ['deepseek-flash'], rule_keys: ['deepseek-flash'] });
});

test('2191 changes a GPT row only from its seeded id, adds no model a row holds, and never puts an id in two rows', {
  skip, concurrency: 1, timeout: 60_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  t.after(async () => {
    await sql.query('ROLLBACK').catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const migration = readFileSync(join(MIGRATIONS, '2191_model_tier_gpt6_gemini4', 'migration.sql'), 'utf8');
  type Row = { position: number; name: string; ids: string[]; rule_keys: string[]; measured_on: string | null };
  const table = async () => (await sql.query<Row>(
    `SELECT position, name, ids, rule_keys, to_char(measured_on, 'YYYY-MM-DD') AS measured_on
       FROM model_tier ORDER BY position`,
  )).rows;
  const at = async (position: number) => (await table()).find((r) => r.position === position)!;
  const hold = (id: string, ids: string[]) => sql.query(
    "UPDATE model_tier SET name = 'before', ids = $2, rule_keys = $2, measured_on = '2026-11-21' WHERE id = $1", [id, ids],
  );
  const add = (position: number, model: string, key = model) => sql.query(
    `INSERT INTO model_tier (id, position, name, ids, rule_keys, tiers, added_by)
     VALUES (gen_random_uuid(), $1, 'theirs', ARRAY[$2], ARRAY[$3], '{}', 'admin')`, [position, model, key],
  );
  /** The table as it was before 2191: the GPT rows seeded, no Gemini row of its own. */
  const before = async () => {
    await sql.query('ROLLBACK');
    await sql.query('BEGIN');
    await sql.query('DELETE FROM model_tier WHERE position > 14');
    for (const gpt of GPT_ROWS) await hold(gpt.id, [gpt.seeded]);
    // The seeded rule keys are the ids with the dot a dash.
    await sql.query("UPDATE model_tier SET rule_keys = ARRAY[replace(ids[1], '.', '-')] WHERE position BETWEEN 12 AND 14");
  };
  await sql.query('BEGIN');

  // From the seeded table: the rows of a fresh database, and running it again changes nothing.
  await before();
  await sql.query(migration);
  const migrated = await table();
  assert.deepEqual(migrated.map((r) => [r.position, r.ids]), SECTION_4.slice(0, 18).map(([, , ids], i) => [i + 1, ids]));
  assert.deepEqual(migrated.slice(11, 14).map((r) => [r.name, r.measured_on]), GPT_ROWS.map((gpt) => [gpt.name, null]));
  await sql.query(migration);
  assert.deepEqual(await table(), migrated);

  // An admin's own ids stand, on one row; the others still change.
  await before();
  const edited = ['gpt-5.6-sol', 'gpt-mine'];
  await hold(GPT_ROWS[0].id, edited);
  await sql.query(migration);
  assert.deepEqual([(await at(12)).name, (await at(12)).ids, (await at(12)).measured_on], ['before', edited, '2026-11-21']);
  assert.deepEqual([(await at(13)).ids, (await at(14)).ids], [['gpt-6.1-terra'], ['gpt-6-luna']]);

  // Rows an admin added: one holds a new GPT id under another spelling, one a Gemini id. Neither id gets a second row,
  // and the rows 2191 adds go after the admin's, with no gap.
  await before();
  await add(15, 'cursor/GPT-6.1-Terra', 'gpt-6-1-terra');
  await add(16, 'gemini-4-hydrogen');
  await sql.query(migration);
  const after = await table();
  assert.deepEqual([(await at(13)).name, (await at(13)).ids], ['before', ['gpt-5.6-terra']]);
  assert.deepEqual(after.slice(14).map((r) => [r.position, r.name]), [
    [15, 'theirs'], [16, 'theirs'], [17, 'Gemini 4 Carbon'], [18, 'Gemini Pro Orchestrator'],
    [19, 'Gemini Pro Orchestrator Argon'],
  ]);
  const keys = after.flatMap((r) => r.rule_keys);
  assert.equal(new Set(keys).size, keys.length);
  const ids = after.flatMap((r) => r.ids);
  assert.equal(new Set(ids).size, ids.length);
});

test('2193 adds GPT-6.2 Astra after the last row, once, and not when a row already holds the model', {
  skip, concurrency: 1, timeout: 60_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  t.after(async () => {
    await sql.query('ROLLBACK').catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const migration = readFileSync(join(MIGRATIONS, '2193_model_tier_gpt62_astra', 'migration.sql'), 'utf8');
  const added = async () => (await sql.query<{ position: number; name: string }>(
    'SELECT position, name FROM model_tier WHERE position > 18 ORDER BY position',
  )).rows.map((r) => [r.position, r.name]);
  const add = (position: number, id: string, key: string) => sql.query(
    `INSERT INTO model_tier (id, position, name, ids, rule_keys, tiers, added_by)
     VALUES (gen_random_uuid(), $1, 'theirs', ARRAY[$2], ARRAY[$3], '{}', 'admin')`, [position, id, key],
  );
  /** The table as it was before 2193. */
  const before = async () => {
    await sql.query('ROLLBACK');
    await sql.query('BEGIN');
    await sql.query('DELETE FROM model_tier WHERE position > 18');
  };
  await sql.query('BEGIN');

  // From the table before it: row 19, and running it again adds nothing.
  await before();
  await sql.query(migration);
  assert.deepEqual(await added(), [[19, 'GPT-6.2 Astra']]);
  await sql.query(migration);
  assert.deepEqual(await added(), [[19, 'GPT-6.2 Astra']]);

  // An admin's row holds the id itself, or another spelling with its rule key: no second row.
  for (const [id, key] of [['gpt-6.2-astra', 'gpt-6-2-astra'], ['cursor/GPT-6.2-Astra', 'gpt-6-2-astra']]) {
    assert.equal(modelRuleKey(id), key);
    await before();
    await add(19, id, key);
    await sql.query(migration);
    assert.deepEqual(await added(), [[19, 'theirs']], id);
  }

  // An admin's row for another model: Astra goes after it.
  await before();
  await add(19, 'gpt-mine', 'gpt-mine');
  await sql.query(migration);
  assert.deepEqual(await added(), [[19, 'theirs'], [20, 'GPT-6.2 Astra']]);
});
