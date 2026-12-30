import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { NOT_UNDER_WORK, UNDER_WORK } from './work-places';

/**
 * What work-places.ts says is under a piece of work, held to the schema: every table a request can name a row of by a
 * uuid of its own, and which names a session, a task, a project, a schedule, or a row that is under one, is placed there
 * or says why it is under none. So a table added for a session's new kind of child is not reachable by its id past the
 * private session it belongs to (docs/team-design.md §7.1).
 */

const SCHEMA = fs.readFileSync(path.resolve(__dirname, '../../prisma/schema.prisma'), 'utf8');
/** The four tables a piece of work is a row of, which work-visibility.ts asks itself. */
const WORK = new Set(['session', 'task', 'project', 'schedule']);

interface Column { name: string; uuid: boolean; key: boolean; to?: string }
interface Table { name: string; model: string; columns: Column[] }

/** The tables of the schema, their columns as the database names them, and the table each relation's first field names. */
function tables(): Table[] {
  const models = [...SCHEMA.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].map(([, model, body]) => {
    const lines = body.split('\n').map((line) => line.trim()).filter((line) => /^\w/.test(line));
    const columns = lines.flatMap((line): Array<Column & { field: string }> => {
      const [, field] = /^(\w+)\s/.exec(line) ?? [];
      if (!field || line.includes('@relation(')) return [];
      return [{ field, name: /@map\("([^"]+)"\)/.exec(line)?.[1] ?? field, uuid: line.includes('@db.Uuid'), key: /@id\b/.test(line) }];
    });
    const relations = lines.flatMap((line) => {
      const [, type, field] = /^\w+\s+(\w+)\??\s.*fields: \[(\w+)/.exec(line) ?? [];
      return type ? [{ type, field }] : [];
    });
    return { model, name: /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? model, columns, relations };
  });
  const tableOf = new Map(models.map(({ model, name }) => [model, name]));
  return models.map(({ model, name, columns, relations }) => ({
    model, name,
    columns: columns.map((column) => ({ ...column, to: tableOf.get(relations.find(({ field }) => field === column.field)?.type ?? '') })),
  }));
}

/** Whether a column names a row of `table`: a declared key to it, or, where none is, `<the end of its name>_id`. */
const names = (column: Column, table: string): boolean =>
  column.uuid && (column.to ? column.to === table : new RegExp(`(^|_)${table}_ids?$`).test(column.name)
    || [...table.matchAll(/_/g)].some(({ index }) => column.name === `${table.slice(index + 1)}_id`));

const ALL = tables();
const byName = new Map(ALL.map((table) => [table.name, table]));
const ownId = (table: Table) => table.columns.some((column) => column.name === 'id' && column.key && column.uuid);
const naming = (table: Table): string[] => table.columns
  .filter((column) => [...WORK, ...Object.keys(UNDER_WORK)].some((name) => name !== table.name && names(column, name)))
  .map((column) => column.name);

test('every table that names a piece of work, or a row under one, says whether its own rows are under it', () => {
  assert.ok(ALL.length > 200, 'the schema was read');
  const unplaced = ALL.filter((table) => !WORK.has(table.name) && ownId(table) && naming(table).length > 0)
    .filter(({ name }) => !(name in UNDER_WORK) && !(name in NOT_UNDER_WORK))
    .map((table) => `${table.name} (${naming(table).join(', ')})`);
  assert.deepEqual(unplaced, [], 'place these in UNDER_WORK, or say in NOT_UNDER_WORK why they are under no work');
});

test('what is placed is a table of the schema, once, by columns it has', () => {
  for (const name of [...Object.keys(UNDER_WORK), ...Object.keys(NOT_UNDER_WORK)]) {
    const table = byName.get(name);
    assert.ok(table, `${name} is no table of the schema`);
    assert.ok(ownId(table), `${name} has no uuid of its own to be named by`);
    assert.ok(naming(table).length > 0 || name in UNDER_WORK, `${name} names no work, so there is nothing to say of it`);
    assert.ok(!(name in UNDER_WORK && name in NOT_UNDER_WORK), `${name} is both`);
  }
  for (const [name, under] of Object.entries(UNDER_WORK)) {
    const columns = byName.get(name)!.columns.map((column) => column.name);
    const read = [...under.matchAll(/\bc\.(\w+)/g)].map(([, column]) => column);
    assert.ok(read.length > 0, `${name}: reads no column of the row`);
    for (const column of read) assert.ok(columns.includes(column), `${name} has no column ${column}`);
  }
  for (const [name, reason] of Object.entries(NOT_UNDER_WORK)) assert.ok(reason.length > 10, `${name} gives no reason`);
});

test('a table that comes to name a session is caught until it is placed', () => {
  const added: Table = { name: 'session_poll', model: 'SessionPoll', columns: [
    { name: 'id', uuid: true, key: true }, { name: 'session_id', uuid: true, key: false },
  ] };
  assert.deepEqual(naming(added), ['session_id']);
  const under: Table = { name: 'approval_note', model: 'ApprovalNote', columns: [
    { name: 'id', uuid: true, key: true }, { name: 'approval_id', uuid: true, key: false },
  ] };
  assert.deepEqual(naming(under), ['approval_id'], 'and one that names a row under a session');
});
