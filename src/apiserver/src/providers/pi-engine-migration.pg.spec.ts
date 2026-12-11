import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

/**
 * 2276 against a real server: `pi` stops being a slug anybody's key, pool or retired name can hold,
 * and becomes a built-in engine (the 9th engine).
 *
 * Whatever held the slug moves to the first `pi-N` free in all three tables of the dispatch
 * namespace, and every stored reference moves with it. A compatibility row then takes the slug for
 * good, the engine checks admit `pi`, and `guard_pi_runner_acquisition` gates claims and leases.
 */

const PG_URL = process.env.COORDINATOR_PG_URL;

const MIGRATIONS = path.resolve(__dirname, '../../prisma/migrations');
const MIGRATION = readFileSync(path.join(MIGRATIONS, '2276_pi_engine', 'migration.sql'), 'utf8');
const GUARD_ID = '00000000-0000-7000-8000-000000002276';
const GUARD_CIPHERTEXT = 'orbit-pi-compatibility-guard';
const PREVIOUS_ENGINES = "'claude', 'codex', 'kimi', 'antigravity', 'opencode', 'dsh', 'cursor', 'grok'";

const pgError = (code: string, constraint?: string) => (e: unknown) => {
  const error = e as { code?: string; constraint?: string };
  assert.equal(error.code, code, String(e));
  if (constraint) assert.equal(error.constraint, constraint, String(e));
  return true;
};

async function before2276(sql: Client): Promise<void> {
  await sql.query('DROP TRIGGER IF EXISTS model_provider_builtin_pi_guard_delete ON model_provider');
  await sql.query('DROP TRIGGER IF EXISTS model_provider_builtin_pi_guard_rename ON model_provider');
  await sql.query('DROP TRIGGER IF EXISTS session_pi_runner_acquisition_guard ON session');
  await sql.query('DROP FUNCTION IF EXISTS protect_builtin_pi_provider_guard()');
  await sql.query('DROP FUNCTION IF EXISTS guard_pi_runner_acquisition()');
  await sql.query('ALTER TABLE model_provider DROP CONSTRAINT IF EXISTS model_provider_builtin_pi_guard_shape');
  await sql.query('DELETE FROM model_provider WHERE id = $1', [GUARD_ID]);
  for (const table of ['session', 'task']) {
    await sql.query(
      `ALTER TABLE "${table}" DROP CONSTRAINT "${table}_engine_check", ADD CONSTRAINT "${table}_engine_check"
         CHECK ("engine" IS NULL OR "engine" IN (${PREVIOUS_ENGINES}))`,
    );
  }
}

test('P1 pi engine migration on PostgreSQL', { concurrency: 1, timeout: 300_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(PG_URL);
  const sql = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);

  t.after(() => sql.end().catch(() => undefined));

  const one = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await sql.query<T>(text, values)).rows[0];

  const newUser = async (preferences: unknown = {}) => {
    const id = randomUUID();
    await sql.query(
      `INSERT INTO "user" (id, email, name, password_hash, preferences) VALUES ($1, $2, 'pi', 'x', $3)`,
      [id, `pi-2276-${id}@example.invalid`, JSON.stringify(preferences)],
    );
    return id;
  };
  const newProvider = async (slug: string, ownerId: string | null) => {
    const id = randomUUID();
    await sql.query(
      `INSERT INTO model_provider (id, slug, label, runtime, base_url, api_key_enc, owner_id, updated_at)
       VALUES ($1, $2, 'PI', 'claude', 'https://api.deepseek.com/anthropic', 'iv:tag:ct', $3, now())`,
      [id, slug, ownerId],
    );
    return id;
  };
  const newPool = async (slug: string, ownerId: string) => {
    const id = randomUUID();
    await sql.query(
      `INSERT INTO provider_pool (id, slug, label, owner_id, updated_at) VALUES ($1, $2, 'Pool', $3, now())`,
      [id, slug, ownerId],
    );
    return id;
  };
  const newAlias = (slug: string, providerId: string) => sql.query(
    `INSERT INTO provider_slug_alias (slug, provider_id, engine, reason) VALUES ($1, $2, 'dsh', 'RENAMED')`,
    [slug, providerId],
  );
  const newSession = async (
    ownerId: string, provider: string, opts: { engine?: string | null; model?: string | null; status?: string } = {},
  ) => {
    const id = randomUUID();
    await sql.query(
      `INSERT INTO session (id, title, prompt, owner_id, creator_id, provider, engine, model, turn_state, updated_at)
       VALUES ($1, 'pi', 'pi', $2, $2, $3, $4, $5, (CASE ($6)::text WHEN 'PENDING' THEN 'QUEUED' WHEN 'RUNNING' THEN 'IN_FLIGHT' WHEN 'INTERRUPTED' THEN 'ABANDONED' END), now())`,
      [id, ownerId, provider, opts.engine ?? null, opts.model ?? null, opts.status ?? 'AWAITING_INPUT'],
    );
    return id;
  };
  const newTask = async (ownerId: string, provider: string | null, opts: { engine?: string | null; model?: string | null } = {}) => {
    const id = randomUUID();
    await sql.query(
      `INSERT INTO task (id, title, owner_id, creator_type, creator_id, completion_criterion, provider, engine, model, updated_at)
       VALUES ($1, 'pi', $2, 'USER', $2, 'OWNER_CONFIRMED', $3, $4, $5, now())`,
      [id, ownerId, provider, opts.engine ?? null, opts.model ?? null],
    );
    return id;
  };
  const rowOf = async (table: 'session' | 'task', id: string) =>
    one<{ provider: string | null; engine: string | null; model: string | null }>(
      `SELECT provider, engine, model FROM ${table} WHERE id = $1`, [id],
    );
  const slugsHolding = async (slug: string) => ({
    providers: (await sql.query('SELECT id FROM model_provider WHERE slug = $1', [slug])).rows.map((r) => r.id),
    pools: (await sql.query('SELECT id FROM provider_pool WHERE slug = $1', [slug])).rows.map((r) => r.id),
    aliases: (await sql.query('SELECT provider_id FROM provider_slug_alias WHERE slug = $1', [slug])).rows.map((r) => r.provider_id),
  });
  const guardHolds = async () =>
    assert.deepEqual(await slugsHolding('pi'), { providers: [GUARD_ID], pools: [], aliases: [] });

  await t.test('P1 a database every migration ran on carries the pi fence', async () => {
    const onDisk = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const applied = (await sql.query<{ name: string }>(
      'SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    )).rows.map((row) => row.name).sort();
    assert.deepEqual(applied, onDisk, 'this is not a database every migration has run on');
    assert.ok(applied.includes('2276_pi_engine'));
    assert.deepEqual(
      await one('SELECT slug, label, runtime, enabled, owner_id, api_key_enc FROM model_provider WHERE id = $1', [GUARD_ID]),
      {
        slug: 'pi',
        label: '__orbit_builtin_pi_guard__',
        runtime: 'claude',
        enabled: true,
        owner_id: null,
        api_key_enc: GUARD_CIPHERTEXT,
      },
    );
  });

  const ann = await newUser({
    theme: 'dark',
    defaultModels: {
      pi: 'deepseek-chat',
      'claude:pi': 'deepseek-reasoner',
      'opencode:pi': 'deepseek-chat',
      'opencode/pi': 'orbit-pi/deepseek-chat',
      opencode: 'orbit-pi/deepseek-reasoner',
      claude: 'claude-opus-5',
      'pi-5': 'stale-model',
    },
  });
  const ben = await newUser({
    defaultModels: {
      claude: 'claude-sonnet-5', 'codex:pi-2': 'gpt-5.6-sol', 'opencode/pi-2': 'orbit-pi-2/x',
      opencode: 'anthropic/claude-sonnet-5',
    },
  });

  await t.test('P1 a key named pi moves aside with its sessions, tasks, preferences and every other reference', async () => {
    await before2276(sql);
    const held = await newProvider('pi', ann);
    const second = await newProvider('pi-2', ann);
    await newPool('pi-3', ann);
    await newAlias('pi-4', second);

    const session = await newSession(ann, 'pi', { engine: 'claude', model: 'deepseek-chat' });
    const openCodeSession = await newSession(ann, 'opencode', { engine: 'opencode', model: 'orbit-pi/deepseek-chat' });
    const task = await newTask(ann, 'pi', { engine: 'claude', model: 'deepseek-chat' });
    const openCodeTask = await newTask(ann, 'opencode', { engine: 'opencode', model: 'orbit-pi/deepseek-chat' });
    const workspace = randomUUID();
    await sql.query(
      `INSERT INTO workspace (id, name, owner_id, provider_fallbacks, model_routing_providers)
       VALUES ($1, 'pi', $2, $3, ARRAY['codex', 'pi'])`,
      [workspace, ann, JSON.stringify([{ provider: 'pi', model: 'deepseek-chat' }, { provider: 'claude' }])],
    );
    const space = randomUUID();
    await sql.query(
      `INSERT INTO wiki_space (id, owner_id, slug, title, settings) VALUES ($1, $2, $3, 'PI', $4)`,
      [space, ann, `pi-${space.slice(0, 8)}`, JSON.stringify({ push: true, maintenance: { enabled: true, provider: 'pi' } })],
    );

    await sql.query(MIGRATION);

    const moved = 'pi-5';
    assert.deepEqual(await slugsHolding(moved), { providers: [held], pools: [], aliases: [] });
    await guardHolds();
    assert.deepEqual(await rowOf('session', session), { provider: moved, engine: 'claude', model: 'deepseek-chat' });
    assert.deepEqual(await rowOf('session', openCodeSession), {
      provider: 'opencode', engine: 'opencode', model: `orbit-${moved}/deepseek-chat`,
    });
    assert.deepEqual(await rowOf('task', task), { provider: moved, engine: 'claude', model: 'deepseek-chat' });
    assert.deepEqual(await rowOf('task', openCodeTask), {
      provider: 'opencode', engine: 'opencode', model: `orbit-${moved}/deepseek-chat`,
    });
    assert.deepEqual(
      await one('SELECT provider_fallbacks, model_routing_providers FROM workspace WHERE id = $1', [workspace]),
      {
        provider_fallbacks: [{ provider: moved, model: 'deepseek-chat' }, { provider: 'claude' }],
        model_routing_providers: ['codex', moved],
      },
    );
    assert.deepEqual((await one('SELECT preferences FROM "user" WHERE id = $1', [ann])).preferences, {
      theme: 'dark',
      defaultModels: {
        [moved]: 'deepseek-chat',
        [`claude:${moved}`]: 'deepseek-reasoner',
        [`opencode:${moved}`]: 'deepseek-chat',
        [`opencode/${moved}`]: `orbit-${moved}/deepseek-chat`,
        opencode: `orbit-${moved}/deepseek-reasoner`,
        claude: 'claude-opus-5',
      },
    });
    assert.deepEqual((await one('SELECT preferences FROM "user" WHERE id = $1', [ben])).preferences, {
      defaultModels: {
        claude: 'claude-sonnet-5', 'codex:pi-2': 'gpt-5.6-sol', 'opencode/pi-2': 'orbit-pi-2/x',
        opencode: 'anthropic/claude-sonnet-5',
      },
    });
    assert.deepEqual(
      (await one('SELECT settings FROM wiki_space WHERE id = $1', [space])).settings,
      { push: true, maintenance: { enabled: true, provider: moved } },
    );
  });

  await t.test('P1 an account pool or a retired name holding pi moves aside, and the guard row then takes it', async () => {
    await before2276(sql);
    const pool = await newPool('pi', ann);
    const pooled = await newSession(ann, 'pi', { engine: 'claude' });
    const pinned = await newTask(ann, 'pi', { engine: 'claude' });

    await sql.query(MIGRATION);

    assert.deepEqual(await slugsHolding('pi-6'), { providers: [], pools: [pool], aliases: [] });
    assert.equal((await rowOf('session', pooled)).provider, 'pi-6');
    assert.equal((await rowOf('task', pinned)).provider, 'pi-6');
    await guardHolds();

    await before2276(sql);
    const key = (await slugsHolding('pi-2')).providers[0];
    await newAlias('pi', key);
    const aliased = await newSession(ann, 'pi', { engine: 'dsh' });

    await sql.query(MIGRATION);

    assert.deepEqual(await slugsHolding('pi-7'), { providers: [], pools: [], aliases: [key] });
    assert.deepEqual(await rowOf('session', aliased), { provider: 'pi-7', engine: 'dsh', model: null });
    await guardHolds();
  });

  await t.test('P1 the reserved pi row refuses removal, renaming and disabling, and no new key, pool or name can take pi', async () => {
    await assert.rejects(sql.query('DELETE FROM model_provider WHERE id = $1', [GUARD_ID]), pgError('23514'));
    await assert.rejects(sql.query(`UPDATE model_provider SET slug = 'pi-x' WHERE id = $1`, [GUARD_ID]), pgError('23514'));
    await assert.rejects(
      sql.query('UPDATE model_provider SET enabled = false WHERE id = $1', [GUARD_ID]),
      pgError('23514', 'model_provider_builtin_pi_guard_shape'),
    );
    await assert.rejects(newProvider('pi', ann), pgError('23514', 'model_provider_builtin_pi_guard_shape'));
    await assert.rejects(newProvider('pi', null), pgError('23514', 'model_provider_builtin_pi_guard_shape'));
    await assert.rejects(newPool('pi', ann), pgError('23505', 'provider_dispatch_slug_key'));
    const key = (await slugsHolding('pi-2')).providers[0];
    await assert.rejects(newAlias('pi', key), pgError('23505', 'provider_dispatch_slug_key'));
    await guardHolds();
  });

  await t.test('P1 the engine checks accept pi on sessions and tasks and refuse an unknown engine', async () => {
    for (const engine of ['claude', 'codex', 'kimi', 'antigravity', 'opencode', 'dsh', 'cursor', 'grok', 'pi']) {
      const session = await newSession(ann, engine === 'pi' ? 'pi' : 'claude', { engine });
      assert.equal((await rowOf('session', session)).engine, engine);
      const task = await newTask(ann, null, { engine });
      assert.equal((await rowOf('task', task)).engine, engine);
    }
    const unrecorded = await newSession(ann, 'pi');
    await sql.query(`UPDATE session SET engine = 'pi' WHERE id = $1`, [unrecorded]);
    assert.equal((await rowOf('session', unrecorded)).engine, 'pi');
    for (const unknown of ['pi-cli', 'PI', 'agent']) {
      await assert.rejects(newSession(ann, 'claude', { engine: unknown }), pgError('23514', 'session_engine_check'));
      await assert.rejects(newTask(ann, null, { engine: unknown }), pgError('23514', 'task_engine_check'));
    }
    await assert.rejects(
      sql.query(`UPDATE session SET engine = 'claude' WHERE id = $1`, [unrecorded]),
      pgError('23514', 'session_engine_immutable'),
    );
  });
});
