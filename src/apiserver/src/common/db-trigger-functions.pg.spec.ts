import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { Client } from 'pg';

import { TRIGGER_WRITE_SOURCES } from './db-write-inventory';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';

/**
 * The code `scripts/sync-db-trigger-inventory.mjs --show <table>` prints, against the catalog of a
 * database that ran every migration.
 *
 * The script reads function bodies out of the migration text, and both what it prints and the effects
 * TRIGGER_WRITE_SOURCES records come from them. Here each body, for every trigger function and every
 * function one reaches, is compared with `pg_proc.prosrc`. Where they differ the catalog is right.
 *
 * AN OVERLOADED NAME is compared signature by signature: the replay and the catalog must hold the same
 * argument lists for the name, each with the same body, so neither a dropped overload the replay kept
 * nor a live one it lost can hide behind the other. PostgreSQL reads the replay's argument list itself:
 * a probe function is created with it, in a transaction that is rolled back, and its `proargtypes` is
 * the signature.
 */

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

// Resolved against the package root, not `__dirname`: this runs from `build/common`.
const SCRIPT = path.resolve(__dirname, '../../../../scripts/sync-db-trigger-inventory.mjs');

interface ReachedFunction {
  name: string;
  /** The parenthesised argument list as the migration wrote it. */
  args: string;
  dir: string;
  source: string;
  runsAsTrigger: boolean;
}

interface Script {
  reachedFunctions(): ReachedFunction[];
  knownTables(): Set<string>;
  showTable(table: string): string;
}

async function connectSql(): Promise<Client> {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  await verifyCoordinatorPgIdentity(client);
  return client;
}

/** `name(argument type oids)` -> body, for each function the replay holds. */
async function replayed(sql: Client, functions: readonly ReachedFunction[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await sql.query('BEGIN');
  try {
    for (const [index, fn] of functions.entries()) {
      const probe = `trigger_function_probe_${index}`;
      await sql.query(`CREATE FUNCTION public.${probe}${fn.args} RETURNS void LANGUAGE sql AS ''`);
      const { rows } = await sql.query<{ types: string }>(
        'SELECT proargtypes::text AS types FROM pg_proc WHERE proname = $1', [probe]);
      const signature = `${fn.name}(${rows[0].types})`;
      assert.ok(!out.has(signature), `the replay holds ${signature} twice`);
      out.set(signature, fn.source);
    }
  } finally {
    await sql.query('ROLLBACK');
  }
  return out;
}

/** The same map from the catalog: every signature of every name asked for. */
async function installed(sql: Client, names: readonly string[]): Promise<Map<string, string>> {
  const { rows } = await sql.query<{ name: string; types: string; source: string }>(`
    SELECT CASE WHEN n.nspname = 'public' THEN p.proname ELSE n.nspname || '.' || p.proname END AS name,
           p.proargtypes::text AS types, p.prosrc AS source
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE CASE WHEN n.nspname = 'public' THEN p.proname ELSE n.nspname || '.' || p.proname END = ANY($1)`, [names]);
  return new Map(rows.map((row) => [`${row.name}(${row.types})`, row.source]));
}

/** The signatures the two sides disagree on, by name, so a failure does not print every body. */
function differences(replay: Map<string, string>, catalog: Map<string, string>): string[] {
  return [...new Set([...replay.keys(), ...catalog.keys()])].sort().flatMap((signature) => {
    if (!catalog.has(signature)) return [`${signature}: in the replay, not in the database`];
    if (!replay.has(signature)) return [`${signature}: in the database, not in the replay`];
    return replay.get(signature) === catalog.get(signature) ? [] : [`${signature}: the bodies differ`];
  });
}

suite('every function a trigger reaches has the body the replay holds, and --show prints it', async (t) => {
  const sql = await connectSql();
  t.after(async () => { await sql.end(); });
  const script = await import(SCRIPT) as Script;

  const functions = script.reachedFunctions();
  const triggerFunctions = new Set(functions.filter((fn) => fn.runsAsTrigger).map((fn) => fn.name));
  assert.deepEqual([...triggerFunctions].sort(), [...new Set(TRIGGER_WRITE_SOURCES.map((entry) => entry.function))].sort());

  const names = [...new Set(functions.map((fn) => fn.name))];
  const replay = await replayed(sql, functions);
  const catalog = await installed(sql, names);
  assert.deepEqual(differences(replay, catalog), [],
    'the migration replay and the migrated catalog disagree — the catalog is right: fix the replay in '
    + 'scripts/sync-db-trigger-inventory.mjs and its twin in db-write-inventory.spec.ts');

  // The negative control: one body changed by one character must fail the same comparison.
  const [signature, source] = [...replay][0];
  assert.deepEqual(differences(new Map([...replay, [signature, `${source} `]]), catalog), [`${signature}: the bodies differ`]);

  // What the command prints is that text: each table's output holds every trigger function's body.
  const bodyOf = new Map([...catalog].filter(([key]) => key.endsWith('()')).map(([key, body]) => [key.slice(0, -2), body]));
  for (const table of new Set(TRIGGER_WRITE_SOURCES.map((entry) => entry.table))) {
    const output = script.showTable(table);
    const entries = TRIGGER_WRITE_SOURCES.filter((entry) => entry.table === table);
    assert.deepEqual([...output.matchAll(/^=== trigger (\S+)$/gm)].map((match) => match[1]).sort(),
      entries.map((entry) => entry.trigger).sort());
    for (const entry of entries) {
      assert.ok(output.includes(bodyOf.get(entry.function)!), `--show ${table} does not print the body of ${entry.function}`);
    }
  }

  // Stated in the log so a reader can tell a comparison of every function from one of a few.
  console.log(`compared ${replay.size} function bodies with pg_proc.prosrc: ${triggerFunctions.size} trigger functions`
    + ` and ${replay.size - triggerFunctions.size} bodies of the ${names.length - triggerFunctions.size} functions they reach`
    + ` (${names.filter((name) => functions.filter((fn) => fn.name === name).length > 1).join(', ') || 'none'} overloaded)`);
});

suite('--show knows every table of the public schema, and no other', async (t) => {
  const sql = await connectSql();
  t.after(async () => { await sql.end(); });
  const script = await import(SCRIPT) as Script;
  const { rows } = await sql.query<{ name: string }>(`
    SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
       AND c.relname <> '_prisma_migrations'`);
  assert.deepEqual([...script.knownTables()].sort(), rows.map((row) => row.name).sort());
});
