import assert from 'node:assert/strict';
import test from 'node:test';

import { Client } from 'pg';

import { TRIGGER_WRITE_SOURCES, type TriggerWriteSource } from './db-write-inventory';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';

/**
 * TRIGGER_WRITE_SOURCES against the catalog of a database that ran every migration.
 *
 * `db-write-inventory.spec.ts` binds the list to a replay of the migration text, and the replay is
 * a regex reading SQL. This binds the same list to what PostgreSQL installed: every trigger of
 * every table in the public schema, internal (foreign-key) triggers excluded, by table, name, kind,
 * event, level, WHEN condition and function. A trigger the replay misses, one it keeps after a
 * migration removed it, a column list or condition it misreads, or a function it attributes wrongly
 * fails here, and the catalog is the side that is right.
 *
 * The migration writes `BEFORE UPDATE OF "status"` and `NEW."x" IS NOT NULL`; `pg_get_triggerdef`
 * prints `BEFORE UPDATE OF status` and `(new.x IS NOT NULL)`. Rather than a hand-written rewrite of
 * one into the other, which would be a third parser, each entry's event and WHEN are given to
 * PostgreSQL itself: a probe trigger is created from the entry on the same table, in a transaction
 * that is rolled back, and its definition is printed by the same `pg_get_triggerdef`. Both sides
 * are then PostgreSQL's own text for the same declaration, or they are different declarations.
 */

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

interface Declared {
  table: string;
  trigger: string;
  kind: 'ROW/STATEMENT' | 'CONSTRAINT';
  event: string;
  level: 'ROW' | 'STATEMENT';
  when: string | null;
  function: string;
}

async function connectSql(): Promise<Client> {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  await verifyCoordinatorPgIdentity(client);
  return client;
}

/** `CREATE [CONSTRAINT] TRIGGER name <event> ON <table> ... [WHEN (<when>)] EXECUTE FUNCTION ...`, read apart. */
function definitionParts(definition: string): { event: string; when: string | null } {
  const head = /^CREATE (?:CONSTRAINT )?TRIGGER \S+ ((?:BEFORE|AFTER|INSTEAD OF) .*?) ON \S+ /.exec(definition);
  assert.ok(head, `unreadable trigger definition: ${definition}`);
  const when = / WHEN \((.*)\) EXECUTE (?:FUNCTION|PROCEDURE) /.exec(definition);
  return { event: head[1], when: when ? when[1] : null };
}

function quoted(identifier: string): string {
  return identifier.split('.').map((part) => `"${part.replace(/"/g, '""')}"`).join('.');
}

function sorted(rows: Declared[]): Declared[] {
  return [...rows].sort((left, right) => (
    `${left.table}|${left.trigger}` < `${right.table}|${right.trigger}` ? -1 : 1));
}

/** Every non-internal trigger of the public schema, as the catalog has it. */
async function installed(sql: Client): Promise<Declared[]> {
  const rows = (await sql.query<{
    table: string; trigger: string; constraint: boolean; row: boolean; fn: string; schema: string; definition: string;
  }>(`
    SELECT c.relname AS "table", t.tgname AS "trigger", t.tgconstraint <> 0 AS "constraint",
           (t.tgtype & 1) = 1 AS "row", p.proname AS fn, pn.nspname AS schema,
           pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
     WHERE NOT t.tgisinternal AND n.nspname = 'public'
  `)).rows;
  return sorted(rows.map((row) => ({
    table: row.table,
    trigger: row.trigger,
    kind: row.constraint ? 'CONSTRAINT' : 'ROW/STATEMENT',
    ...definitionParts(row.definition),
    level: row.row ? 'ROW' : 'STATEMENT',
    function: row.schema === 'public' ? row.fn : `${row.schema}.${row.fn}`,
  })));
}

/**
 * The list as PostgreSQL reads it: each entry's event and WHEN printed back from a probe trigger
 * built out of the entry. Run inside the caller's transaction, which must roll back. An entry
 * PostgreSQL refuses (a table or function that does not exist, a condition that does not parse)
 * is kept with the refusal in its event, so the comparison names it instead of stopping at it.
 */
async function declared(sql: Client, list: readonly TriggerWriteSource[]): Promise<Declared[]> {
  const out: Declared[] = [];
  for (const [index, entry] of list.entries()) {
    const probe = `inventory_probe_${index}`;
    let parts: { event: string; when: string | null };
    await sql.query('SAVEPOINT probe');
    try {
      await sql.query(
        `CREATE TRIGGER ${quoted(probe)} ${entry.event} ON public.${quoted(entry.table)} FOR EACH ${entry.level}`
        + `${entry.when === null ? '' : ` WHEN (${entry.when})`} EXECUTE FUNCTION ${quoted(entry.function)}()`);
      const definition = (await sql.query<{ definition: string }>(`
        SELECT pg_get_triggerdef(t.oid) AS definition
          FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = $1 AND t.tgname = $2`, [entry.table, probe])).rows[0].definition;
      parts = definitionParts(definition);
      await sql.query('RELEASE SAVEPOINT probe');
    } catch (error) {
      await sql.query('ROLLBACK TO SAVEPOINT probe');
      parts = { event: `refused by PostgreSQL: ${(error as Error).message}`, when: entry.when };
    }
    out.push({
      table: entry.table,
      trigger: entry.trigger,
      kind: entry.kind,
      ...parts,
      level: entry.level,
      function: entry.function,
    });
  }
  return sorted(out);
}

suite('every installed trigger of the public schema is the one TRIGGER_WRITE_SOURCES describes', async (t) => {
  const sql = await connectSql();
  t.after(async () => { await sql.end(); });

  const catalog = await installed(sql);
  await sql.query('BEGIN');
  try {
    const list = await declared(sql, TRIGGER_WRITE_SOURCES);
    // The whole set, both ways, every field: a missing entry, an extra one and a misdescribed one
    // all fail the same deepEqual.
    assert.deepEqual(list, catalog,
      'TRIGGER_WRITE_SOURCES and the migrated catalog disagree — the catalog is right: fix the replay in '
      + 'scripts/sync-db-trigger-inventory.mjs and db-write-inventory.spec.ts, then run it with --write');

    // The negative control: the same comparison over the list with one entry taken out must fail,
    // so a comparison that had stopped looking cannot pass above.
    const shortened = await declared(sql, TRIGGER_WRITE_SOURCES.slice(1));
    assert.throws(() => assert.deepEqual(shortened, catalog), assert.AssertionError);
  } finally {
    await sql.query('ROLLBACK');
  }

  const tables = new Set(catalog.map((row) => row.table));
  const everyTable = (await sql.query<{ count: number }>(`
    SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'f')`)).rows[0].count;
  // Stated in the log so a reader can tell a comparison of the whole schema from one of a few rows.
  console.log(`compared ${catalog.length} triggers on ${tables.size} of ${everyTable} public tables`
    + ` (${catalog.filter((row) => row.when !== null).length} with WHEN,`
    + ` ${catalog.filter((row) => row.level === 'ROW').length} per row,`
    + ` ${new Set(catalog.map((row) => row.function)).size} functions)`);
  assert.ok(catalog.length > 0, 'the migrated database has no triggers at all: it is not the migrated database');
  assert.equal(catalog.length, TRIGGER_WRITE_SOURCES.length);
});
