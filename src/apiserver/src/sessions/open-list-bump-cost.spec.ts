import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { OPEN_LIST_INGEST_DRAWN_SESSION_COLUMNS, OPEN_LIST_UNDRAWN_SESSION_COLUMNS } from './open-list-version';

/**
 * Migration 1930: `open_list_bump_session` compares the drawn columns the event ingest writes before it turns a row
 * into jsonb. That is only a shortcut while each of them is a column the jsonb compare counts, and one that differs as
 * jsonb exactly when it differs as itself. This keeps the function, the list and the schema saying the same thing.
 */
const apiserver = path.resolve(__dirname, '../..');

/** The last body a migration gave this function: the one the database runs today. */
function lastFunctionBody(name: string): string {
  const dir = path.join(apiserver, 'prisma/migrations');
  const created = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+"?${name}"?\\s*\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, 'gi');
  let body = '';
  for (const migration of readdirSync(dir).sort()) {
    const file = path.join(dir, migration, 'migration.sql');
    if (!existsSync(file)) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(created)) body = match[1];
  }
  return body;
}

test('the ingest columns compared first are drawn columns', () => {
  const undrawn = new Set<string>(OPEN_LIST_UNDRAWN_SESSION_COLUMNS);
  for (const column of OPEN_LIST_INGEST_DRAWN_SESSION_COLUMNS) {
    assert.equal(undrawn.has(column), false, `${column} is undrawn: a change in it alone must not bump`);
  }
});

test('open_list_bump_session compares exactly those columns, then the whole row less the undrawn ones', () => {
  const body = lastFunctionBody('open_list_bump_session');
  const listed = OPEN_LIST_INGEST_DRAWN_SESSION_COLUMNS.join(', ');
  const side = (alias: string) => `(${OPEN_LIST_INGEST_DRAWN_SESSION_COLUMNS.map((c) => `${alias}.${c}`).join(', ')})`;
  const shape = (text: string) => text.replace(/\s+/g, ' ');
  assert.ok(
    shape(body).includes(`WHERE ${side('n')} IS DISTINCT FROM ${side('d')} OR (to_jsonb(n) - undrawn) IS DISTINCT FROM (to_jsonb(d) - undrawn)`),
    `the UPDATE path no longer compares (${listed}) first and the jsonb of the rest after it`,
  );
  const array = /undrawn CONSTANT text\[\] := ARRAY\[([\s\S]*?)\]::text\[\]/.exec(body)?.[1] ?? '';
  assert.deepEqual([...array.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]), [...OPEN_LIST_UNDRAWN_SESSION_COLUMNS],
    'the function and OPEN_LIST_UNDRAWN_SESSION_COLUMNS name different undrawn columns');
});

test('each column compared first is text, boolean or timestamp', () => {
  const schema = readFileSync(path.join(apiserver, 'prisma/schema.prisma'), 'utf8');
  const model = /^model Session \{([\s\S]*?)^\}/m.exec(schema)?.[1] ?? '';
  for (const column of OPEN_LIST_INGEST_DRAWN_SESSION_COLUMNS) {
    const field = model.split('\n').find((line) => line.includes(`@map("${column}")`))
      ?? model.split('\n').find((line) => new RegExp(`^\\s+${column}\\s`).test(line));
    assert.ok(field, `Session has no field for ${column}`);
    assert.match(field, /^\s+\w+\s+(String|Boolean|DateTime)\??(\s|$)/, `${column} is not text, boolean or timestamp: ${field.trim()}`);
  }
});
