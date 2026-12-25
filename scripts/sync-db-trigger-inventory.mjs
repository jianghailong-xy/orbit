#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrations = path.join(repo, 'src/apiserver/prisma/migrations');
const inventoryPath = path.join(repo, 'src/apiserver/src/common/db-write-inventory.ts');
const purposesPath = path.join(repo, 'src/apiserver/src/common/db-trigger-purposes.ts');

const USAGE = `node scripts/sync-db-trigger-inventory.mjs                 check that TRIGGER_WRITE_SOURCES is current
node scripts/sync-db-trigger-inventory.mjs --write         rewrite TRIGGER_WRITE_SOURCES from the migrations
node scripts/sync-db-trigger-inventory.mjs --show <table>  print the table's triggers, their purpose and current code
node scripts/sync-db-trigger-inventory.mjs --show          print the size of each write list, and the triggers per class`;

// A migration without its SQL comments, string literals kept. Prose names statements: 1422's
// "CREATE OR REPLACE FUNCTION takes no table lock" read as a function `takes` whose body ran to the
// end of the next real one, and a comment's "`FOR UPDATE` taken above" read as a lock.
// `offsets`, when given, receives the position in `body` of each character kept, so the reading mode
// can print a function as its migration wrote it, comments included.
function withoutSqlComments(body, offsets) {
  let code = '';
  const kept = (from, to) => {
    for (let at = from; offsets && at < to; at += 1) offsets.push(at);
  };
  for (let at = 0; at < body.length; at += 1) {
    if (body[at] === "'") {
      const close = body.indexOf("'", at + 1);
      const end = close < 0 ? body.length : close + 1;
      code += body.slice(at, end);
      kept(at, end);
      at = end - 1;
    } else if (body.startsWith('--', at)) {
      const newline = body.indexOf('\n', at);
      at = (newline < 0 ? body.length : newline) - 1;
    } else if (body.startsWith('/*', at)) {
      const close = body.indexOf('*/', at + 2);
      kept(at, at + 1);
      at = (close < 0 ? body.length : close + 2) - 1;
      code += ' ';
    } else {
      code += body[at];
      kept(at, at + 1);
    }
  }
  return code;
}

function migrationSql() {
  return readdirSync(migrations).sort().flatMap((dir) => {
    try {
      return [{ dir, sql: withoutSqlComments(readFileSync(path.join(migrations, dir, 'migration.sql'), 'utf8')) }];
    } catch {
      return [];
    }
  });
}

// A function as a migration names it: bare, quoted, or schema-qualified. `public.` is the default schema, so
// `public.f` and `f` are one function; a function in any other schema keeps its schema in its name.
const FUNCTION_NAME = String.raw`(?:"?([a-z_0-9]+)"?\s*\.\s*)?"?([a-z_0-9]+)"?`;
function functionName(schema, name) {
  return schema && schema.toLowerCase() !== 'public' ? `${schema}.${name}` : name;
}

// The text from an opening parenthesis to the one that closes it, string literals skipped.
function balanced(text, open) {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "'") {
      at = text.indexOf("'", at + 1);
      if (at < 0) return null;
    } else if (text[at] === '(') depth += 1;
    else if (text[at] === ')' && --depth === 0) return text.slice(open, at + 1);
  }
  return null;
}

// Every statement that adds or removes a trigger, in the order the file runs them. A DO block's
// trigger statements sit between the others, so one pass per kind would replay them out of order.
const TRIGGER_STATEMENTS = new RegExp([
  String.raw`DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?"?(?<dropTrigger>[a-z_0-9]+)"?\s+ON\s+"?(?<dropTriggerTable>[a-z_0-9]+)"?`,
  String.raw`DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?"?(?<dropTable>[a-z_0-9]+)"?(?<qualified>\s*\.)?`,
  String.raw`DROP\s+SCHEMA\s+(?:IF\s+EXISTS\s+)?"?(?<dropSchema>[a-z_0-9]+)"?\s+CASCADE`,
  String.raw`CREATE\s+(?<replace>OR\s+REPLACE\s+)?(?<constraint>CONSTRAINT\s+)?TRIGGER\s+"?(?<trigger>[a-z_0-9]+)"?\s+(?<event>(?:BEFORE|AFTER|INSTEAD\s+OF)[\s\S]*?)\s+ON\s+"?(?<table>[a-z_]+)"?(?<clauses>[\s\S]*?)EXECUTE\s+(?:PROCEDURE|FUNCTION)\s+(?:"?(?<fnSchema>[a-z_0-9]+)"?\s*\.\s*)?"?(?<fn>[a-z_0-9]+)"?`,
].join('|'), 'gi');

function liveTriggers(files) {
  // Keyed by table and name: a trigger's name is unique on its table, not in the schema.
  const live = new Map();
  for (const { dir, sql } of files) {
    for (const match of sql.matchAll(TRIGGER_STATEMENTS)) {
      const g = match.groups;
      if (g.dropTrigger) {
        live.delete(`${g.dropTriggerTable}.${g.dropTrigger}`);
      } else if (g.dropTable) {
        // Dropping a table drops its triggers. This must stay identical to the same loop in
        // db-write-inventory.spec.ts: this script WRITES the list that spec checks, so a generator
        // blind to the cascade would reinstate triggers no database has the next time it runs.
        // A schema-qualified drop names one table but captures its schema, so it is refused.
        if (g.qualified) continue;
        for (const [key, meta] of live) {
          if (meta.table === g.dropTable) live.delete(key);
        }
      } else if (g.dropSchema) {
        // DROP SCHEMA ... CASCADE is the third way a trigger disappears. The CREATE scan files a
        // schema-qualified trigger under its schema name, so the schema is exactly the key to match.
        for (const [key, meta] of live) {
          if (meta.table === g.dropSchema) live.delete(key);
        }
      } else {
        // CREATE OR REPLACE TRIGGER restates a live trigger in place (its column list, its function): the trigger is
        // the one installed before, so it keeps that migration as its `since`, and takes the new event and function.
        const key = `${g.table}.${g.trigger}`;
        const restated = g.replace ? live.get(key) : undefined;
        const when = /\bWHEN\s*\(/i.exec(g.clauses);
        live.set(key, {
          table: g.table,
          trigger: g.trigger,
          event: g.event.split(/\s+/).join(' '),
          kind: g.constraint ? 'CONSTRAINT' : 'ROW/STATEMENT',
          // A trigger without FOR EACH fires once per statement; a constraint trigger is always per row.
          level: /\bFOR\s+(?:EACH\s+)?ROW\b/i.test(g.clauses) ? 'ROW' : 'STATEMENT',
          when: when ? balanced(g.clauses, when.index + when[0].length - 1).slice(1, -1).trim().split(/\s+/).join(' ') : null,
          since: restated?.since ?? dir,
          fn: functionName(g.fnSchema, g.fn),
          clauses: g.clauses,
          // For the reading mode only: the list does not record what a trigger passes to its function.
          args: balanced(sql, sql.indexOf('(', match.index + match[0].length)).slice(1, -1).trim(),
        });
      }
    }
  }
  return live;
}

// Every statement that defines, removes or renames a function, in the order the file runs them. A body is
// dollar-quoted with any tag (`$$`, `$function$`, `$q$`), and it ends only at the same tag: reading `$$`
// alone skipped every body restated under another tag and kept the superseded one.
const FUNCTION_STATEMENTS = new RegExp([
  String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${FUNCTION_NAME}[\s\S]*?\$([a-z_]*)\$([\s\S]*?)\$\3\$`,
  String.raw`(DROP|ALTER)\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?${FUNCTION_NAME}`,
].join('|'), 'gi');

// How many arguments a parenthesised list has.
function argumentCount(list) {
  const inner = list.slice(1, -1);
  if (!inner.trim()) return 0;
  let count = 1;
  for (let at = 0; at < inner.length; at += 1) {
    if (inner[at] === '(') at += balanced(inner, at).length - 1;
    else if (inner[at] === "'") at = inner.indexOf("'", at + 1);
    else if (inner[at] === ',') count += 1;
  }
  return count;
}

// The live functions: name -> argument count -> its last definition, the latest one last. The count tells
// the overloads of a name apart, because DROP FUNCTION names a signature: 1711 dropped the nine-argument
// session_legacy_status, and a replay by name alone kept that body in place of the live eight-argument one.
// Two overloads with equally many arguments would read as one function; no name a trigger reaches has them
// (db-trigger-functions.pg.spec.ts compares every body a trigger reaches with the catalog).
function functionDefinitions(files) {
  const live = new Map();
  for (const { dir, sql } of files) {
    for (const match of sql.matchAll(FUNCTION_STATEMENTS)) {
      const statement = match[5]?.toUpperCase();
      const name = statement ? functionName(match[6], match[7]) : functionName(match[1], match[2]);
      const rest = statement ? match.index + match[0].length : sql.indexOf('(', match.index);
      const args = /^\s*\(/.test(sql.slice(rest, rest + 100)) ? balanced(sql, sql.indexOf('(', rest)) : null;
      const overloads = live.get(name) ?? new Map();
      // Without a list, DROP and ALTER name the only function of that name.
      const count = args === null ? [...overloads.keys()].at(-1) : argumentCount(args);
      if (!statement) {
        const end = match.index + match[0].length - match[3].length - 2;
        overloads.delete(count);
        overloads.set(count, { name, args, dir, body: match[4], start: end - match[4].length, end });
        live.set(name, overloads);
        continue;
      }
      const target = statement === 'ALTER'
        ? /^\s*RENAME\s+TO\s+"?([a-z_0-9]+)"?/i.exec(sql.slice(args === null ? rest : sql.indexOf('(', rest) + args.length))
        : null;
      if (statement === 'ALTER' && !target) continue;
      const definition = overloads.get(count);
      overloads.delete(count);
      if (overloads.size === 0) live.delete(name);
      if (target && definition) {
        const renamed = functionName(match[6], target[1]);
        live.set(renamed, (live.get(renamed) ?? new Map()).set(count, { ...definition, name: renamed }));
      }
    }
  }
  return live;
}

// The body followed for each name: of a name with several live overloads, the last one written.
function functionBodies(files) {
  return new Map([...functionDefinitions(files)].map(([name, overloads]) => [name, [...overloads.values()].at(-1).body]));
}

// A call in any form a body writes one: `PERFORM f(`, `x := f(`, `IF f(` or any other expression,
// `FROM f(`, quoted or schema-qualified. A name followed by `(` is also a built-in, a cast, a table in
// `INSERT INTO t (` or a CTE, so only a name the migrations define as a function is followed
// (functionEffects finds no body for the rest), never one right after INTO, TABLE or REFERENCES, and
// never a CTE. A function is known by its name alone: of the names defined with more than one argument
// list, the last body written under the name is the one followed. Dynamic SQL (`EXECUTE` of a string) is
// read only as far as its text spells a name: a function or table chosen at run time (`%I`, TG_ARGV, a
// variable) cannot be followed by reading text. No migration today meets the rule's other limits. Not
// followed: a call in another letter case than its CREATE FUNCTION, a three-part name, `CALL` on a
// procedure, a body that is not dollar-quoted. Read as a call when a function shares the name:
// `CREATE TABLE IF NOT EXISTS name (`, `ON name (`, `AS name (a, b)`, `WITH name (a) AS MATERIALIZED (`.
const FUNCTION_CALL = new RegExp(String.raw`(?<![a-z_0-9."$])(?<!\b(?:INTO|TABLE|REFERENCES)\s+)${FUNCTION_NAME}\s*\(`, 'gi');

// What a trigger function does beyond its own row, following the functions it calls: the rows of
// OTHER relations it locks or writes, the channels it notifies, and the advisory locks it takes.
function functionEffects(fn, table, bodies, seen = new Set()) {
  const effects = { takes: new Set(), notifies: new Set(), advisoryLocks: new Set() };
  const body = bodies.get(fn);
  if (!body || seen.has(fn)) return effects;
  seen.add(fn);
  for (const match of body.matchAll(/FOR\s+(?:NO\s+KEY\s+)?UPDATE|FOR\s+(?:KEY\s+)?SHARE/gi)) {
    const before = body.slice(Math.max(0, match.index - 320), match.index);
    const from = [...before.matchAll(/FROM\s+"?([a-z_]+)"?/g)].map((candidate) => candidate[1]);
    const target = from[from.length - 1];
    if (target && target !== table) effects.takes.add(`${target} LOCK`);
  }
  // `UPDATE "t" r SET`: the alias between the table and SET is optional, and SET is never one.
  for (const match of body.matchAll(
    /INSERT\s+INTO\s+"?([a-z_]+)|UPDATE\s+"?([a-z_]+)"?(?:\s+(?:AS\s+)?(?!SET\b)"?[a-z_]+"?)?\s+SET|DELETE\s+FROM\s+"?([a-z_]+)/gi,
  )) {
    const target = match[1] ?? match[2] ?? match[3];
    if (target && target !== table) effects.takes.add(`${target} WRITE`);
  }
  for (const match of body.matchAll(/\bpg_notify\s*\(\s*'([^']*)'|\bNOTIFY\s+"?([a-z_0-9]+)"?/gi)) {
    effects.notifies.add(match[1] ?? match[2]);
  }
  for (const match of body.matchAll(/\bpg_(?:try_)?advisory_(?:xact_)?lock(?:_shared)?\s*\(/gi)) {
    const call = balanced(body, match.index + match[0].length - 1);
    effects.advisoryLocks.add(`${match[0].replace(/\s*\($/, '')}${call ?? '('}`.split(/\s+/).join(' '));
  }
  for (const match of body.matchAll(FUNCTION_CALL)) {
    // A CTE with a column list, `WITH f (a, b) AS (`, is a name and parentheses, not a call.
    const args = balanced(body, match.index + match[0].length - 1);
    if (args && /^\s*AS\s*\(/i.test(body.slice(match.index + match[0].length - 1 + args.length))) continue;
    const nested = functionEffects(functionName(match[1], match[2]), table, bodies, seen);
    for (const field of Object.keys(effects)) for (const effect of nested[field]) effects[field].add(effect);
  }
  return effects;
}

function derive() {
  const files = migrationSql();
  const bodies = functionBodies(files);
  return [...liveTriggers(files).values()].map((meta) => {
    const effects = functionEffects(meta.fn, meta.table, bodies);
    return {
      table: meta.table,
      trigger: meta.trigger,
      event: meta.event,
      kind: meta.kind,
      since: meta.since,
      level: meta.level,
      when: meta.when,
      function: meta.fn,
      takes: [...effects.takes].sort(),
      notifies: [...effects.notifies].sort(),
      advisoryLocks: [...effects.advisoryLocks].sort(),
    };
  }).sort((left, right) => left.table === right.table
    ? left.trigger.localeCompare(right.trigger)
    : left.table.localeCompare(right.table));
}

function render(entries) {
  return entries.map((entry) => `  ${JSON.stringify(entry)},`).join('\n');
}

// --- The reading and summary modes ---------------------------------------------------------------
// Only these load the hand-written lists. Check mode and --write need the migrations and the inventory
// alone: db-write-inventory-judgment-removal.spec.ts runs them in a directory that has nothing else.

// A function's body as its migration wrote it, comments included: what pg_proc.prosrc holds.
function sourceOf({ dir, start, end }) {
  const raw = readFileSync(path.join(migrations, dir, 'migration.sql'), 'utf8');
  const offsets = [];
  withoutSqlComments(raw, offsets);
  // From just after the opening quote, so a comment that opens the body is kept.
  return raw.slice(offsets[start - 1] + 1, offsets[end]);
}

// Every trigger function and every function one reaches: each live overload, with its source.
export function reachedFunctions(files = migrationSql()) {
  const definitions = functionDefinitions(files);
  const bodies = functionBodies(files);
  const triggers = [...liveTriggers(files).values()];
  const reached = new Set();
  for (const { fn, table } of triggers) functionEffects(fn, table, bodies, reached);
  return [...reached].flatMap((name) => [...definitions.get(name).values()].map((definition) => ({
    name,
    args: definition.args,
    dir: definition.dir,
    source: sourceOf(definition),
    runsAsTrigger: triggers.some((trigger) => trigger.fn === name),
  })));
}

// Every table the migrations leave in the public schema. Not Prisma's models: a table only raw SQL uses
// (terminal_login) has none.
const TABLE_STATEMENTS = new RegExp([
  String.raw`CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(?<created>[a-z_0-9]+)"?(?=\s*\()`,
  String.raw`DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?<dropped>"?[a-z_0-9]+"?(?:\s*,\s*"?[a-z_0-9]+"?)*)(?!\s*\.)`,
  String.raw`ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?"?(?<from>[a-z_0-9]+)"?\s+RENAME\s+TO\s+"?(?<to>[a-z_0-9]+)"?`,
].join('|'), 'gi');

export function knownTables(files = migrationSql()) {
  const tables = new Set();
  for (const { sql } of files) {
    for (const { groups: g } of sql.matchAll(TABLE_STATEMENTS)) {
      if (g.created) tables.add(g.created);
      else if (g.dropped) for (const name of g.dropped.split(',')) tables.delete(name.replace(/["\s]/g, ''));
      else if (tables.delete(g.from)) tables.add(g.to);
    }
  }
  return tables;
}

function triggerPurposes() {
  return createRequire(import.meta.url)(purposesPath).TRIGGER_PURPOSES;
}

// The transition tables a trigger declares: the names its function's body reads the changed rows from.
const TRANSITION_TABLES = /\bREFERENCING(?:\s+(?:OLD|NEW)\s+TABLE\s+(?:AS\s+)?"?[a-z_0-9]+"?)+/i;

// When a constraint trigger runs, with PostgreSQL's defaults spelled out: a bare DEFERRABLE is INITIALLY
// IMMEDIATE, INITIALLY DEFERRED alone implies DEFERRABLE, and neither means NOT DEFERRABLE.
function deferral(clauses) {
  if (/\bINITIALLY\s+DEFERRED\b/i.test(clauses)) return 'DEFERRABLE INITIALLY DEFERRED: runs at COMMIT unless SET CONSTRAINTS makes it immediate';
  if (/(?<!\bNOT\s+)\bDEFERRABLE\b/i.test(clauses)) return 'DEFERRABLE INITIALLY IMMEDIATE: runs at the end of the statement unless SET CONSTRAINTS defers it';
  return 'NOT DEFERRABLE: runs at the end of the statement';
}

export function showTable(table) {
  const files = migrationSql();
  if (!knownTables(files).has(table)) {
    throw new Error(`unknown table "${table}": give a table's name in the database, such as task or session`);
  }
  const triggers = derive().filter((entry) => entry.table === table);
  if (triggers.length === 0) return `${table}: no triggers\n`;

  const purposes = triggerPurposes();
  const live = liveTriggers(files);
  const definitions = functionDefinitions(files);
  const bodies = functionBodies(files);
  const functions = [...new Set(triggers.map((entry) => entry.function))];
  const printed = new Set();
  const lines = [`${table}: ${triggers.length} trigger(s), ${functions.length} function(s)`];
  const field = (name, value) => lines.push(`  ${name.padEnd(11)} ${value}`);
  const printFunction = (name, calledBy) => {
    const overloads = [...definitions.get(name).values()];
    if (printed.has(name)) {
      lines.push('', `--- function ${name}, called by ${calledBy}: printed above`);
      return;
    }
    printed.add(name);
    for (const definition of overloads) {
      lines.push('', `--- function ${name}${definition.args.split(/\s+/).join(' ')}`
        + `${calledBy ? `, called by ${calledBy}` : ''}, last restated in ${definition.dir}`
        + `${overloads.length > 1 ? ` (one of ${overloads.length} overloads: the call's arguments choose)` : ''}`,
      sourceOf(definition));
    }
  };

  // Triggers that share a function are printed together, above one copy of its body.
  for (const fn of functions) {
    for (const entry of triggers.filter((candidate) => candidate.function === fn)) {
      const { args, clauses } = live.get(`${table}.${entry.trigger}`);
      const purpose = purposes[fn];
      lines.push('', `=== trigger ${entry.trigger}`);
      field('class', purpose?.class ?? 'MISSING: add the function to db-trigger-purposes.ts');
      field('purpose', purpose?.purpose ?? 'MISSING');
      if (purpose?.removalCondition) field('remove when', purpose.removalCondition);
      field('fires', `${entry.event}${entry.kind === 'CONSTRAINT' ? ` (constraint trigger, ${deferral(clauses)})` : ''}`);
      const transition = TRANSITION_TABLES.exec(clauses);
      if (transition) field('transition', transition[0].split(/\s+/).join(' '));
      field('level', entry.level);
      field('when', entry.when ?? 'always');
      field('function', `${fn}(${args}), last restated in ${[...definitions.get(fn).values()].at(-1).dir}`);
      field('elsewhere', entry.takes.join(', ') || 'no lock or write of another table recorded');
      if (entry.notifies.length) field('notifies', entry.notifies.join(', '));
      if (entry.advisoryLocks.length) field('advisory', entry.advisoryLocks.join('; '));
    }
    const reached = new Set();
    functionEffects(fn, table, bodies, reached);
    printFunction(fn);
    for (const called of reached) if (called !== fn) printFunction(called, fn);
  }
  return `${lines.join('\n')}\n`;
}

function showSummary() {
  const lists = createRequire(import.meta.url)(inventoryPath);
  const purposes = triggerPurposes();
  const lines = [];
  const row = (name, count, note = '') => lines.push(`${name.padEnd(26)} ${String(count).padStart(4)}${note && `  ${note}`}`);
  row('TRANSACTION_UNITS', lists.TRANSACTION_UNITS.length, 'own a transaction');
  row('TRANSACTION_PARTICIPANTS', lists.TRANSACTION_PARTICIPANTS.length, 'write through a transaction their caller owns');
  row('STATEMENT_UNITS', lists.STATEMENT_UNITS.length, 'run outside any transaction');
  const triggers = derive();
  row('TRIGGER_WRITE_SOURCES', triggers.length,
    `live triggers, running ${new Set(triggers.map((entry) => entry.function)).size} functions on ${new Set(triggers.map((entry) => entry.table)).size} tables`);
  const classes = Map.groupBy(triggers, (entry) => purposes[entry.function]?.class ?? 'no purpose entry');
  for (const [name, entries] of [...classes].sort((left, right) => right[1].length - left[1].length)) {
    row(`  ${name}`, entries.length);
  }
  return `${lines.join('\n')}\n`;
}

// --- Check mode and --write ----------------------------------------------------------------------

function checkOrWrite(write) {
  const source = readFileSync(inventoryPath, 'utf8');
  const startMarker = 'export const TRIGGER_WRITE_SOURCES: readonly TriggerWriteSource[] = [';
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, 'trigger inventory start marker is missing');
  const bodyStart = start + startMarker.length;
  const end = source.indexOf('\n];', bodyStart);
  assert.notEqual(end, -1, 'trigger inventory end marker is missing');
  const expected = `\n${render(derive())}`;

  if (write) {
    writeFileSync(inventoryPath, `${source.slice(0, bodyStart)}${expected}${source.slice(end)}`);
    console.log(`updated ${path.relative(repo, inventoryPath)}`);
  } else {
    assert.equal(source.slice(bodyStart, end), expected,
      'db trigger inventory is stale; run node scripts/sync-db-trigger-inventory.mjs --write');
    console.log('db trigger inventory is current');
  }
}

if (import.meta.main) {
  const [mode, table, ...rest] = process.argv.slice(2);
  // A reader such as `head` may close the pipe before everything is written. That is not a failure.
  process.stdout.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error;
  });
  try {
    if (mode === '--show' && rest.length === 0) process.stdout.write(table === undefined ? showSummary() : showTable(table));
    else if ((mode === undefined || mode === '--write') && table === undefined) checkOrWrite(mode === '--write');
    else throw new Error(`usage:\n${USAGE}`);
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
