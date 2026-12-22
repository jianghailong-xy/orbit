#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrations = path.join(repo, 'src/apiserver/prisma/migrations');
const inventoryPath = path.join(repo, 'src/apiserver/src/common/db-write-inventory.ts');

// A migration without its SQL comments, string literals kept. Prose names statements: 1422's
// "CREATE OR REPLACE FUNCTION takes no table lock" read as a function `takes` whose body ran to the
// end of the next real one, and a comment's "`FOR UPDATE` taken above" read as a lock.
function withoutSqlComments(body) {
  let code = '';
  for (let at = 0; at < body.length; at += 1) {
    if (body[at] === "'") {
      const close = body.indexOf("'", at + 1);
      const end = close < 0 ? body.length : close + 1;
      code += body.slice(at, end);
      at = end - 1;
    } else if (body.startsWith('--', at)) {
      const newline = body.indexOf('\n', at);
      at = (newline < 0 ? body.length : newline) - 1;
    } else if (body.startsWith('/*', at)) {
      const close = body.indexOf('*/', at + 2);
      at = (close < 0 ? body.length : close + 2) - 1;
      code += ' ';
    } else code += body[at];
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
    for (const { groups: g } of sql.matchAll(TRIGGER_STATEMENTS)) {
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
        });
      }
    }
  }
  return live;
}

// The last body each function was given. A body is dollar-quoted with any tag (`$$`, `$function$`,
// `$q$`), and it ends only at the same tag: reading `$$` alone skipped every body restated under
// another tag and kept the superseded one.
function functionBodies(files) {
  const bodies = new Map();
  for (const { sql } of files) {
    for (const match of sql.matchAll(new RegExp(
      String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${FUNCTION_NAME}[\s\S]*?\$([a-z_]*)\$([\s\S]*?)\$\3\$`, 'gi',
    ))) bodies.set(functionName(match[1], match[2]), match[4]);
  }
  return bodies;
}

// A call in any form a body writes one: `PERFORM f(`, `x := f(`, `IF f(` or any other expression,
// `FROM f(`, quoted or schema-qualified. A name followed by `(` is also a built-in, a cast, a table in
// `INSERT INTO t (` or a CTE, so only a name the migrations define as a function is followed
// (functionEffects finds no body for the rest), never one right after INTO, TABLE or REFERENCES, and
// never a CTE. A function is known by its name alone: of the names defined with more than one argument
// list, the last body written under the name is the one followed. Dynamic SQL (`EXECUTE format(...)`,
// as the open_list_bump_* functions run) is read only as far as its text spells a name: a function or
// table chosen at run time (`%I`, TG_ARGV, a variable) cannot be followed by reading text.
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

const source = readFileSync(inventoryPath, 'utf8');
const startMarker = 'export const TRIGGER_WRITE_SOURCES: readonly TriggerWriteSource[] = [';
const start = source.indexOf(startMarker);
assert.notEqual(start, -1, 'trigger inventory start marker is missing');
const bodyStart = start + startMarker.length;
const end = source.indexOf('\n];', bodyStart);
assert.notEqual(end, -1, 'trigger inventory end marker is missing');
const expected = `\n${render(derive())}`;

if (process.argv.includes('--write')) {
  writeFileSync(inventoryPath, `${source.slice(0, bodyStart)}${expected}${source.slice(end)}`);
  console.log(`updated ${path.relative(repo, inventoryPath)}`);
} else {
  assert.equal(source.slice(bodyStart, end), expected,
    'db trigger inventory is stale; run node scripts/sync-db-trigger-inventory.mjs --write');
  console.log('db trigger inventory is current');
}
