import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  EXCLUDED_SOURCES,
  STATEMENT_CLASSES,
  STATEMENT_UNITS,
  TRANSACTION_PARTICIPANTS,
  TRANSACTION_UNITS,
  TRIGGER_WRITE_SOURCES,
} from './db-write-inventory';

/**
 * What keeps `db-write-inventory.ts` from becoming a document that used to be true.
 *
 * Everything here is derived from the tree rather than remembered: the write sites are scanned out
 * of the TypeScript, the triggers are replayed out of `prisma/migrations`, and both are compared
 * to what the inventory declares. A new write, a moved method, a widened trigger column list or a
 * new cross-relation lock all fail this file until the entry that describes them moves with them.
 *
 * The scan is deliberately syntactic. A type-aware pass would be more precise and would also be a
 * second implementation of "what is a database write" that could drift from the one a reviewer
 * applies by eye; a regex over the same text a reviewer reads cannot.
 */

// Resolved against the package root, not `__dirname`: this runs from `build/common`, and the
// subject is the TypeScript a reviewer reads, not the JavaScript it compiles to.
const SRC = path.resolve(__dirname, '../../src');
const MIGRATIONS = path.resolve(__dirname, '../../prisma/migrations');
const SCRIPT = path.resolve(__dirname, '../../../../scripts/sync-db-trigger-inventory.mjs');

/** The Prisma model methods that write. `findMany`/`count`/`aggregate` are absent on purpose. */
const MODEL_WRITE =
  /\b(?:this\.prisma|prisma|tx|db|client|this\.db)\.([A-Za-z][A-Za-z0-9_]*)\.(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\b/g;
const METHOD =
  /^ {2}(?:private |protected |public |static |readonly |abstract )*(?:async )?(?:\*)?([A-Za-z0-9_$]+)\s*[(<]/;
const FUNCTION =
  /^export (?:async )?function ([A-Za-z0-9_$]+)|^(?:async )?function ([A-Za-z0-9_$]+)|^export const ([A-Za-z0-9_$]+)\s*[=:]/;
const NOT_A_METHOD = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'constructor', 'do', 'else', 'try',
]);
/** A `$queryRaw` that takes a row or advisory lock — the reads that are really writes' neighbours. */
const TAKES_LOCK = /FOR (?:NO KEY )?UPDATE|FOR (?:KEY )?SHARE|pg_(?:try_)?advisory/;
/**
 * A `$queryRaw` whose statement changes rows or schema.
 *
 * Every alternative ends on a boundary the keyword really has in SQL — the whitespace or quote that
 * has to follow it — because these run against prose and column aliases as well as statements. Without
 * the `\b`, `TRUNCATE` matches the `truncated` a read-only leaderboard selects, and a SELECT is then
 * asked to declare a retry decision for a write it does not make.
 */
const WRITES_ROWS = /\b(INSERT\s+INTO|UPDATE\s+"|DELETE\s+FROM|CREATE\s+|DROP\s+|ALTER\s+|TRUNCATE\b)/i;
/** Stored procedures whose SELECT-shaped API appends rows after validating their bound payload. */
const CALLS_WRITE_FUNCTION = /\bSELECT\s+outcome_(?:register_delivery_binding|record_delivery_attestation|record_delivery_verification)\s*\(/i;

type Shape = 'TX_RETRIED' | 'TX_BARE' | 'INHERITED' | 'AUTOCOMMIT';

interface Scanned {
  at: string;
  shape: Shape;
  /** How many write/lock sites the method contains. */
  sites: number;
}

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(full, found);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.d.ts')) {
      found.push(full);
    }
  }
  return found;
}

/**
 * Blank out comments without moving a single line.
 *
 * These files NAME their statements in prose — "`tx.task.update` below takes the same row" — and
 * counting a sentence as a write would ask the inventory to carry a retry decision for one.
 */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => (/^\s*(\/\/|\*)/.test(line) ? '' : line.replace(/\/\/.*$/, '')))
    .join('\n');
}

/**
 * The template a `$queryRaw` on this line opens, to its closing backtick; null when it opens none.
 *
 * Read from the `$queryRaw` across lines, because both ways of writing one can open their template further down: the
 * tag (`$queryRaw<Row[]>`…``) and the call (`$queryRaw<Row[]>(Prisma.sql`…`)`) each take a type argument that may
 * span lines, and the call's argument may start on the next one. A statement passed in a variable opens none here.
 */
function templateFrom(lines: readonly string[], index: number): string | null {
  const code = lines.slice(index).join('\n');
  const opening = /\$queryRaw(?:Unsafe)?\s*(?:<[^`()]*?>)?\s*(?:\(\s*(?:Prisma\.sql\s*)?)?`/y;
  let tag: RegExpExecArray | null = null;
  for (const call of lines[index].matchAll(/\$queryRaw/g)) {
    opening.lastIndex = call.index;
    tag = opening.exec(code);
    if (tag) break;
  }
  if (!tag) return null;
  let depth = 0;
  for (let at = tag.index + tag[0].length; at < code.length; at += 1) {
    if (code[at] === '{' && (depth > 0 || code[at - 1] === '$')) depth += 1;
    else if (code[at] === '}' && depth > 0) depth -= 1;
    else if (code[at] === '`' && depth === 0) return code.slice(0, at + 1);
  }
  return null;
}

/** Every method in the tree that writes, with how it reaches the database. */
function scan(): Scanned[] {
  const units = new Map<string, { kinds: Set<string>; sites: number; inherits: boolean }>();
  for (const file of sources(SRC).sort()) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (EXCLUDED_SOURCES.some((excluded) => rel === excluded.path || rel.startsWith(excluded.path))) {
      continue;
    }
    const raw = readFileSync(file, 'utf8');
    const code = withoutComments(raw);
    const lines = code.split('\n');
    const rawLines = raw.split('\n');
    let method = '(module)';
    let declaredAt = 0;
    lines.forEach((line, index) => {
      const declaration = rawLines[index];
      const asMethod = METHOD.exec(declaration);
      if (asMethod && !NOT_A_METHOD.has(asMethod[1])) {
        method = asMethod[1];
        declaredAt = index;
      } else {
        const asFunction = FUNCTION.exec(declaration);
        if (asFunction) {
          method = asFunction[1] ?? asFunction[2] ?? asFunction[3];
          declaredAt = index;
        }
      }
      const key = `${rel}#${method}`;
      const add = (kind: string): void => {
        let unit = units.get(key);
        if (!unit) {
          // A method that takes a transaction client is a participant: its boundary is its
          // caller's. Read off the signature, so a helper that started opening its own
          // transaction cannot change category quietly.
          const signature = lines.slice(declaredAt, declaredAt + 14).join('\n');
          const head = signature.slice(0, signature.indexOf('{') >= 0 ? signature.indexOf('{') : signature.length);
          unit = { kinds: new Set(), sites: 0, inherits: /TransactionClient|\btx\s*[:?]|\bdb\s*[:?]/.test(head) };
          units.set(key, unit);
        }
        unit.kinds.add(kind);
        unit.sites += 1;
      };
      let hit: RegExpExecArray | null;
      MODEL_WRITE.lastIndex = 0;
      while ((hit = MODEL_WRITE.exec(line))) add('STATEMENT');
      if (/withTransactionRetry\(/.test(line)) add('TX_RETRIED');
      else if (/\$transaction\(/.test(line)) add('TX_BARE');
      if (/\$executeRaw/.test(line)) add('RAW_WRITE');
      if (/\$queryRaw/.test(line)) {
        // A tagged template spans lines; take the window up to its terminator. A template this line opens is read to
        // its end however long it is: a claim's write comes after its WITHs, and a claim is no less a write for that.
        const window = lines.slice(index, index + 16).join('\n');
        const end = window.indexOf('`;');
        // Without its SQL comments, for the reason `withoutComments` gives: read to its end, a recursive SELECT's
        // `-- refuses to create the cycle` is a CREATE to WRITES_ROWS.
        const statement = (templateFrom(lines, index) ?? (end >= 0 ? window.slice(0, end + 2) : window))
          .replace(/--[^\n]*/g, '');
        if (TAKES_LOCK.test(statement)) add('LOCK');
        else if (WRITES_ROWS.test(statement) || CALLS_WRITE_FUNCTION.test(statement)) add('RAW_WRITE');
      }
    });
  }
  return [...units]
    .map(([at, unit]) => {
      const shape: Shape = unit.kinds.has('TX_RETRIED')
        ? 'TX_RETRIED'
        : unit.kinds.has('TX_BARE')
          ? 'TX_BARE'
          : unit.inherits
            ? 'INHERITED'
            : 'AUTOCOMMIT';
      return { at, shape, sites: unit.sites };
    })
    .sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
}

const SCANNED = scan();

test('every database write in the tree is in the inventory, and nothing else is', () => {
  const declared = new Map<string, Shape>([
    ...TRANSACTION_UNITS.map((unit) => [unit.at, unit.shape] as const),
    ...TRANSACTION_PARTICIPANTS.map((unit) => [unit.at, 'INHERITED'] as const),
    ...STATEMENT_UNITS.map((unit) => [unit.at, 'AUTOCOMMIT'] as const),
  ]);
  const scanned = new Map(SCANNED.map((unit) => [unit.at, unit.shape]));

  const unregistered = [...scanned].filter(([at]) => !declared.has(at)).map(([at, shape]) => `${at} (${shape})`);
  assert.deepEqual(
    unregistered,
    [],
    'a database write appeared with no inventory entry — add it to db-write-inventory.ts with its ' +
      'lock order, its identity, its replay argument and what answers a conflict it cannot absorb',
  );

  const stale = [...declared]
    .filter(([at]) => !scanned.has(at))
    // Participants inside an excluded source are declared so the exclusion is of the boundary
    // only; the scan never sees them, which is the point.
    .filter(([at]) => !EXCLUDED_SOURCES.some((excluded) => at.startsWith(excluded.path)))
    .map(([at]) => at);
  assert.deepEqual(stale, [], 'an inventory entry no longer describes anything — remove it');

  const miscategorised = [...scanned]
    .filter(([at, shape]) => declared.get(at) !== shape)
    .map(([at, shape]) => `${at}: inventory says ${declared.get(at)}, source says ${shape}`);
  assert.deepEqual(
    miscategorised,
    [],
    'a write changed how it reaches the database — its retry decision has to be restated, not moved',
  );
});

test('every transaction unit matches its declared retry shape, and every statement has a class', () => {
  const files = new Map<string, string>();
  const read = (rel: string): string => {
    let source = files.get(rel);
    if (!source) {
      source = readFileSync(path.join(SRC, rel), 'utf8');
      files.set(rel, source);
    }
    return source;
  };
  for (const unit of TRANSACTION_UNITS) {
    const [rel] = unit.at.split('#');
    if (unit.shape === 'TX_RETRIED') {
      assert.match(
        read(rel),
        /withTransactionRetry\(/,
        `${unit.at} is declared TX_RETRIED and ${rel} does not call withTransactionRetry`,
      );
    } else {
      assert.match(
        read(rel),
        /\$transaction\(/,
        `${unit.at} is declared TX_BARE and ${rel} does not open a bare transaction`,
      );
      assert.equal(unit.attempts, 1, `${unit.at} is TX_BARE but declares more than one attempt`);
    }
  }
  for (const unit of STATEMENT_UNITS) {
    assert.ok(
      STATEMENT_CLASSES[unit.class],
      `${unit.at} names a statement class that does not exist`,
    );
    assert.ok(unit.statements >= 1, `${unit.at} claims ${unit.statements} statements`);
  }
});

/**
 * Every retry says which operation it is.
 *
 * An unlabelled retry absorbs a conflict and leaves no record that it did, which is the one
 * failure mode a retry loop can have that looks exactly like health. The label is also what the
 * metrics and the runbook aggregate on, so it has to exist at the call site rather than be
 * recovered from a stack.
 */
test('every retry names the operation it is retrying', () => {
  // A module-level singleton (`const logger = new Logger(...)`) is the same named operation as a
  // class's `this.logger`; `projects/landing-session.ts` is written as functions because the
  // enqueue paths call it from inside their own transactions.
  const LABEL = /loggedRetry\((?:this\.(?:log|logger)|logger),|this\.transientWriteRetry\('/g;
  const mismatched: string[] = [];
  for (const file of sources(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === 'common/transaction-retry.ts') continue;
    if (EXCLUDED_SOURCES.some((excluded) => rel === excluded.path || rel.startsWith(excluded.path))) continue;
    const code = withoutComments(readFileSync(file, 'utf8'));
    const calls = code.match(/withTransactionRetry\(/g)?.length ?? 0;
    if (calls === 0) continue;
    // `tasks.service.ts` has one more label expression than calls: the private helper that
    // forwards to `loggedRetry` is itself one.
    const labels = (code.match(LABEL)?.length ?? 0) - (/private transientWriteRetry\(/.test(code) ? 1 : 0);
    if (labels !== calls) mismatched.push(`${rel}: ${calls} retries, ${labels} labels`);
  }
  assert.deepEqual(
    mismatched,
    [],
    'a retry was added without an operation name — it would absorb conflicts silently and appear ' +
      'in no metric',
  );
});

/**
 * Nobody else answers the question the classifier answers.
 *
 * The failure this prevents is not a duplicated constant — it is two places deciding what
 * "transient" means and disagreeing, which is how a conflict ends up retried by one layer and
 * answered 500 by another. So the SQLSTATEs and Prisma's code for them may appear in exactly one
 * module, plus the tests and fixtures that deliberately produce them.
 */
test('40P01, 40001 and P2034 are decided in one place', () => {
  const offenders: string[] = [];
  for (const file of sources(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === 'common/transaction-retry.ts' || rel.startsWith('deadlock/')) continue;
    const code = withoutComments(readFileSync(file, 'utf8'));
    if (/40P01|40001|P2034/.test(code)) offenders.push(rel);
  }
  assert.deepEqual(
    offenders,
    [],
    'a private copy of the transient-conflict verdict appeared — call classifyTransactionError ' +
      'instead, so the retry loop and the error boundary cannot disagree',
  );
});

/**
 * The lines of one transaction closure: from its `=> {` to the `}` that matches it.
 *
 * Braces, not parentheses. A parenthesis count runs on past the closure into the `.catch(…)` that
 * often follows — and that catch runs AFTER the rollback, which is where two of these services
 * deliberately read with the unmanaged client. Scanning it would report the one shape that is
 * definitely correct.
 */
function closureBody(lines: readonly string[], start: number): { from: number; to: number } | null {
  let opened = -1;
  for (let cursor = start; cursor < Math.min(start + 6, lines.length); cursor += 1) {
    if (/=>\s*\{/.test(lines[cursor].replace(/\/\/.*$/, ''))) {
      opened = cursor;
      break;
    }
  }
  if (opened < 0) return null;
  let depth = 0;
  let seen = false;
  for (let cursor = opened; cursor < lines.length; cursor += 1) {
    const code = lines[cursor].replace(/\/\/.*$/, '');
    for (const character of code) {
      if (character === '{') {
        depth += 1;
        seen = true;
      } else if (character === '}') {
        depth -= 1;
        // Char-precise, because the closure's own `}` and the `{` of a `.catch(async (e) => {`
        // chained onto it routinely share a line. Stopping at end-of-line would swallow the catch,
        // which runs AFTER the rollback and is exactly where the unmanaged client belongs.
        if (seen && depth <= 0) return { from: opened, to: cursor };
      }
    }
  }
  return null;
}

/**
 * A closure handed over by name — `withTransactionRetry(this.prisma, ingest, …)` — read where it is defined: the
 * nearest `const ingest = async (tx…) => {` above the call. Without this a unit whose closure is written once and run
 * in two ways (RunnerApiController.ingestEvents: its own transaction, or a merged link call's) would leave both checks
 * below with nothing to read.
 */
function namedClosureBody(lines: readonly string[], index: number): { from: number; to: number } | null {
  const name = /(?:withTransactionRetry|\$transaction)\(\s*(?:[\w$.]+\s*,\s*)?([A-Za-z_$][\w$]*)\s*[,)]/.exec(lines[index])?.[1];
  if (!name) return null;
  const definition = new RegExp(`\\bconst ${name.replace(/\$/g, '\\$')}\\s*=\\s*async\\b`);
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (definition.test(lines[cursor])) return closureBody(lines, cursor);
  }
  return null;
}

/** Every transaction closure in a source file that is not a comment. */
function closures(source: string): Array<{ from: number; to: number; retried: boolean }> {
  const lines = source.split('\n');
  const found: Array<{ from: number; to: number; retried: boolean }> = [];
  lines.forEach((line, index) => {
    if (!/\$transaction\(|withTransactionRetry\(/.test(line)) return;
    if (/^\s*(\/\/|\*)/.test(line)) return;
    const body = closureBody(lines, index) ?? namedClosureBody(lines, index);
    if (body) found.push({ ...body, retried: /withTransactionRetry\(/.test(line) });
  });
  return found;
}

/**
 * Nothing inside a transaction may reach the database through the UNMANAGED client.
 *
 * `this.prisma.x.update(...)` inside a `tx` closure is a write in its own transaction: it commits
 * whether or not the surrounding one does, it is not rolled back with a victim, and a retry issues
 * it once per attempt. It is also invisible — the code reads exactly like the transactional
 * statement beside it. Nothing in the tree does this today; this is what keeps it that way.
 */
test('a transaction writes through its own client and no other', () => {
  const offenders: string[] = [];
  for (const file of sources(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (EXCLUDED_SOURCES.some((excluded) => rel === excluded.path || rel.startsWith(excluded.path))) continue;
    const source = readFileSync(file, 'utf8');
    const lines = source.split('\n');
    for (const { from, to } of closures(source)) {
      for (let cursor = from + 1; cursor < to; cursor += 1) {
        const body = lines[cursor];
        if (/^\s*(\/\/|\*)/.test(body)) continue;
        if (/this\.prisma\./.test(body.replace(/\/\/.*$/, ''))) {
          offenders.push(`${rel}:${cursor + 1}: ${body.trim()}`);
        }
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'a statement inside a transaction went through the unmanaged client — it commits on its own, ' +
      'survives the rollback of the transaction around it, and runs once per retry attempt. Use tx.',
  );
});

/**
 * No external action inside a retried closure.
 *
 * This is the one property a retry can break that nothing else in the system would notice: an
 * email, a push, a realtime publish or an HTTP call inside the closure happens once per ATTEMPT,
 * so a deadlock the loop absorbs silently becomes two notifications. Every retried unit keeps
 * them after commit; explicitly inventoried TX_BARE units are not automatically replayed.
 */
test('nothing outside the database happens inside a retried transaction', () => {
  const EXTERNAL =
    /this\.realtime\.|this\.push\.|publishForUser|publishSessionUpdated|publishTaskChanged|publishRunEvent|sendMail|mailer|\bfetch\(|nodemailer|\.emit\(/;
  const offenders: string[] = [];
  for (const file of sources(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (EXCLUDED_SOURCES.some((excluded) => rel === excluded.path || rel.startsWith(excluded.path))) continue;
    const source = readFileSync(file, 'utf8');
    const lines = source.split('\n');
    for (const { from, to, retried } of closures(source)) {
      if (!retried) continue;
      for (let cursor = from; cursor <= to; cursor += 1) {
        const body = lines[cursor];
        if (/^\s*(\/\/|\*)/.test(body)) continue;
        if (EXTERNAL.test(body)) offenders.push(`${rel}:${cursor + 1}: ${body.trim()}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'an external action moved inside a transaction — a retried closure would perform it once per ' +
      'attempt. Move it after the commit.',
  );
});

interface LiveTrigger {
  table: string;
  trigger: string;
  event: string;
  kind: 'ROW/STATEMENT' | 'CONSTRAINT';
  level: 'ROW' | 'STATEMENT';
  when: string | null;
  since: string;
  fn: string;
  /** The statement's text between its table and EXECUTE: REFERENCING, the deferral, FOR EACH and WHEN. */
  clauses: string;
}

/**
 * A migration without its SQL comments, string literals kept. Prose names statements: 1422's
 * "CREATE OR REPLACE FUNCTION takes no table lock" read as a function `takes` whose body ran to the
 * end of the next real one, and a comment's "`FOR UPDATE` taken above" read as a lock.
 */
function withoutSqlComments(body: string): string {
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

/** Every migration's text, in the order they run. */
function migrationSql(): Array<{ dir: string; sql: string }> {
  return readdirSync(MIGRATIONS).sort().flatMap((dir) => {
    try {
      return [{ dir, sql: withoutSqlComments(readFileSync(path.join(MIGRATIONS, dir, 'migration.sql'), 'utf8')) }];
    } catch {
      return [];
    }
  });
}

/**
 * A function as a migration names it: bare, quoted, or schema-qualified. `public.` is the default
 * schema, so `public.f` and `f` are one function — reading `public` as the name filed 19 restated
 * bodies under a function that does not exist. A function in any other schema keeps its schema.
 */
const FUNCTION_NAME = String.raw`(?:"?([a-z_0-9]+)"?\s*\.\s*)?"?([a-z_0-9]+)"?`;
function functionName(schema: string | undefined, name: string): string {
  return schema && schema.toLowerCase() !== 'public' ? `${schema}.${name}` : name;
}

/** The text from an opening parenthesis to the one that closes it, string literals skipped. */
function balanced(text: string, open: number): string | null {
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

/**
 * Every statement that adds or removes a trigger, in the order the file runs them. A DO block's
 * trigger statements sit between the others, so one pass per kind would replay them out of order.
 */
const TRIGGER_STATEMENTS = new RegExp([
  String.raw`DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?"?(?<dropTrigger>[a-z_0-9]+)"?\s+ON\s+"?(?<dropTriggerTable>[a-z_0-9]+)"?`,
  String.raw`DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?"?(?<dropTable>[a-z_0-9]+)"?(?<qualified>\s*\.)?`,
  String.raw`DROP\s+SCHEMA\s+(?:IF\s+EXISTS\s+)?"?(?<dropSchema>[a-z_0-9]+)"?\s+CASCADE`,
  String.raw`CREATE\s+(?<replace>OR\s+REPLACE\s+)?(?<constraint>CONSTRAINT\s+)?TRIGGER\s+"?(?<trigger>[a-z_0-9]+)"?\s+(?<event>(?:BEFORE|AFTER|INSTEAD\s+OF)[\s\S]*?)\s+ON\s+"?(?<table>[a-z_]+)"?(?<clauses>[\s\S]*?)EXECUTE\s+(?:PROCEDURE|FUNCTION)\s+(?:"?(?<fnSchema>[a-z_0-9]+)"?\s*\.\s*)?"?(?<fn>[a-z_0-9]+)"?`,
].join('|'), 'gi');

/** Replaying the migrations is the only honest way to know which triggers are installed. */
function liveTriggers(files: ReadonlyArray<{ dir: string; sql: string }>): Map<string, LiveTrigger> {
  // Keyed by table and name: a trigger's name is unique on its table, not in the schema.
  const live = new Map<string, LiveTrigger>();
  for (const { dir, sql } of files) {
    for (const { groups } of sql.matchAll(TRIGGER_STATEMENTS)) {
      const g = groups!;
      if (g.dropTrigger) {
        live.delete(`${g.dropTriggerTable}.${g.dropTrigger}`);
      } else if (g.dropTable) {
        // Dropping a table drops every trigger on it, so a replay that only reads DROP TRIGGER
        // reports triggers no database has. It stayed invisible because the inventory was hand-edited
        // to match reality while this function still derived the pre-drop set: two errors that agreed.
        // Modelling the cascade is what makes "the installed triggers" mean the installed ones.
        // A schema-qualified drop names ONE table, but the capture above is its schema — and the
        // CREATE scan records a qualified trigger under that same schema name. Cascading on it
        // would retire every trigger in the schema. No migration drops one; refuse to guess.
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
          when: when
            ? balanced(g.clauses, when.index + when[0].length - 1)!.slice(1, -1).trim().split(/\s+/).join(' ')
            : null,
          since: restated?.since ?? dir,
          fn: functionName(g.fnSchema, g.fn),
          clauses: g.clauses,
        });
      }
    }
  }
  return live;
}

/**
 * Every statement that defines, removes or renames a function, in the order the file runs them. A body
 * is dollar-quoted with any tag (`$$`, `$function$`, `$q$`) and ends only at the same tag: reading
 * `$$` alone skipped every body restated under another tag and kept the superseded one.
 */
const FUNCTION_STATEMENTS = new RegExp([
  String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${FUNCTION_NAME}[\s\S]*?\$([a-z_]*)\$([\s\S]*?)\$\3\$`,
  String.raw`(DROP|ALTER)\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?${FUNCTION_NAME}`,
].join('|'), 'gi');

/** How many arguments a parenthesised list has. */
function argumentCount(list: string): number {
  const inner = list.slice(1, -1);
  if (!inner.trim()) return 0;
  let count = 1;
  for (let at = 0; at < inner.length; at += 1) {
    if (inner[at] === '(') at += balanced(inner, at)!.length - 1;
    else if (inner[at] === "'") at = inner.indexOf("'", at + 1);
    else if (inner[at] === ',') count += 1;
  }
  return count;
}

/**
 * The body followed for each live function name, so the effects describe what runs today: of a name
 * with several live overloads, the last one written. The argument count tells the overloads apart,
 * because DROP FUNCTION names a signature: 1711 dropped the nine-argument session_legacy_status, and
 * a replay by name alone kept that body in place of the live eight-argument one.
 */
function functionBodies(files: ReadonlyArray<{ dir: string; sql: string }>): Map<string, string> {
  const live = new Map<string, Map<number, string>>();
  for (const { sql } of files) {
    for (const match of sql.matchAll(FUNCTION_STATEMENTS)) {
      const statement = match[5]?.toUpperCase();
      const name = statement ? functionName(match[6], match[7]) : functionName(match[1], match[2]);
      const rest = statement ? match.index! + match[0].length : sql.indexOf('(', match.index!);
      const args = /^\s*\(/.test(sql.slice(rest, rest + 100)) ? balanced(sql, sql.indexOf('(', rest)) : null;
      const overloads = live.get(name) ?? new Map<number, string>();
      // Without a list, DROP and ALTER name the only function of that name.
      const count = args === null ? [...overloads.keys()].at(-1)! : argumentCount(args);
      if (!statement) {
        overloads.delete(count);
        overloads.set(count, match[4]);
        live.set(name, overloads);
        continue;
      }
      const target = statement === 'ALTER'
        ? /^\s*RENAME\s+TO\s+"?([a-z_0-9]+)"?/i.exec(sql.slice(args === null ? rest : sql.indexOf('(', rest) + args.length))
        : null;
      if (statement === 'ALTER' && !target) continue;
      const body = overloads.get(count);
      overloads.delete(count);
      if (overloads.size === 0) live.delete(name);
      if (target && body !== undefined) {
        const renamed = functionName(match[6], target[1]);
        live.set(renamed, (live.get(renamed) ?? new Map<number, string>()).set(count, body));
      }
    }
  }
  return new Map([...live].map(([name, overloads]) => [name, [...overloads.values()].at(-1)!]));
}

interface Effects {
  takes: Set<string>;
  notifies: Set<string>;
  advisoryLocks: Set<string>;
}

/**
 * A call in any form a body writes one: `PERFORM f(`, `x := f(`, `IF f(` or any other expression,
 * `FROM f(`, quoted or schema-qualified. A name followed by `(` is also a built-in, a cast, a table in
 * `INSERT INTO t (` or a CTE, so only a name the migrations define as a function is followed
 * (functionEffects finds no body for the rest), never one right after INTO, TABLE or REFERENCES, and
 * never a CTE. A function is known by its name alone: of the names defined with more than one argument
 * list, the last body written under the name is the one followed. Dynamic SQL (`EXECUTE` of a string) is
 * read only as far as its text spells a name: a function or table chosen at run time (`%I`, TG_ARGV, a
 * variable) cannot be followed by reading text. No migration today meets the rule's other limits. Not
 * followed: a call in another letter case than its CREATE FUNCTION, a three-part name, `CALL` on a
 * procedure, a body that is not dollar-quoted. Read as a call when a function shares the name:
 * `CREATE TABLE IF NOT EXISTS name (`, `ON name (`, `AS name (a, b)`, `WITH name (a) AS MATERIALIZED (`.
 */
const FUNCTION_CALL = new RegExp(String.raw`(?<![a-z_0-9."$])(?<!\b(?:INTO|TABLE|REFERENCES)\s+)${FUNCTION_NAME}\s*\(`, 'gi');

/**
 * What a trigger function does beyond its own row, following the functions it calls: the rows of
 * OTHER relations it locks or writes, the channels it notifies, and the advisory locks it takes.
 */
function functionEffects(
  fn: string,
  table: string,
  bodies: Map<string, string>,
  seen = new Set<string>(),
): Effects {
  const effects: Effects = { takes: new Set(), notifies: new Set(), advisoryLocks: new Set() };
  const body = bodies.get(fn);
  if (!body || seen.has(fn)) return effects;
  seen.add(fn);
  for (const match of body.matchAll(/FOR\s+(?:NO\s+KEY\s+)?UPDATE|FOR\s+(?:KEY\s+)?SHARE/gi)) {
    const before = body.slice(Math.max(0, match.index! - 320), match.index!);
    // Case-sensitive on purpose: every statement in these migrations spells its keywords in
    // upper case, and matching `from` as well picks the next word out of an English sentence.
    const from = [...before.matchAll(/FROM\s+"?([a-z_]+)"?/g)].map((m) => m[1]);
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
    const call = balanced(body, match.index! + match[0].length - 1);
    effects.advisoryLocks.add(`${match[0].replace(/\s*\($/, '')}${call ?? '('}`.split(/\s+/).join(' '));
  }
  for (const match of body.matchAll(FUNCTION_CALL)) {
    // A CTE with a column list, `WITH f (a, b) AS (`, is a name and parentheses, not a call.
    const args = balanced(body, match.index! + match[0].length - 1);
    if (args && /^\s*AS\s*\(/i.test(body.slice(match.index! + match[0].length - 1 + args.length))) continue;
    const nested = functionEffects(functionName(match[1], match[2]), table, bodies, seen);
    for (const field of ['takes', 'notifies', 'advisoryLocks'] as const) {
      for (const effect of nested[field]) effects[field].add(effect);
    }
  }
  return effects;
}

test('the installed triggers are the ones the inventory describes', () => {
  const files = migrationSql();
  const bodies = functionBodies(files);
  const derived = [...liveTriggers(files).values()]
    .map((meta) => {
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
    })
    .sort((left, right) =>
      left.table === right.table
        ? left.trigger < right.trigger
          ? -1
          : 1
        : left.table < right.table
          ? -1
          : 1,
    );
  assert.deepEqual(
    derived,
    TRIGGER_WRITE_SOURCES.map((entry) => ({
      ...entry,
      takes: [...entry.takes],
      notifies: [...entry.notifies],
      advisoryLocks: [...entry.advisoryLocks],
    })),
    'a migration changed which triggers are installed, what columns one fires on, or what one ' +
      'reaches for in another relation — update TRIGGER_WRITE_SOURCES, and check whether the ' +
      'canonical lock order (docs/postgres-lock-order.md) still holds',
  );
});

/** One entry of the list, by table and trigger; a missing one fails the case that asked for it. */
function entry(table: string, trigger: string): (typeof TRIGGER_WRITE_SOURCES)[number] {
  const found = TRIGGER_WRITE_SOURCES.find((candidate) => candidate.table === table && candidate.trigger === trigger);
  assert.ok(found, `${table}.${trigger} is not in TRIGGER_WRITE_SOURCES`);
  return found;
}

test('an alias between the table and SET still counts as a write: project_coordinator_identity_window_repair', () => {
  // `UPDATE "project_runtime" r SET ...` (0115). The write pattern once required SET right after
  // the table, and this trigger read as touching nothing but its own row.
  assert.deepEqual(entry('project', 'project_coordinator_identity_window_repair').takes, ['project_runtime WRITE']);
  assert.ok(entry('task', 'task_dispatch_epoch_update').takes.includes('task_dispatch_epoch WRITE'),
    '`UPDATE "task_dispatch_epoch" e SET` (0137) is a write');
});

test('no entry lists scope_before LOCK: comments and superseded bodies are not read', () => {
  // `scope_before` is a variable of session_admission_lock_order, read as a locked table: 1422's
  // `$function$` body went unread twice over (a `$$`-only body pattern, and a comment's "CREATE OR
  // REPLACE FUNCTION takes ..." that swallowed it), leaving 0134's, where a comment's `FOR UPDATE`
  // looked back to `IS DISTINCT FROM scope_before`.
  assert.deepEqual(
    TRIGGER_WRITE_SOURCES.flatMap((source) =>
      source.takes.filter((take) => take.startsWith('scope_before')).map((take) => `${source.trigger}: ${take}`)),
    [],
  );
  for (const trigger of ['session_admission_lock_order_insert_delete', 'session_admission_lock_order_update']) {
    assert.deepEqual(entry('session', trigger).takes, ['project LOCK', 'task LOCK'], trigger);
    assert.equal(entry('session', trigger).function, 'session_admission_lock_order', trigger);
  }
});

test('condition_probe_changed records the runner wake it notifies', () => {
  assert.deepEqual(entry('condition', 'condition_probe_changed').notifies, ['orbit_runner_wake']);
});

test('the four advisory-lock triggers record their locks', () => {
  const slug = `pg_advisory_xact_lock(hashtextextended('provider-dispatch-slug:' || NEW."slug", 0))`;
  assert.deepEqual(entry('model_provider', 'model_provider_dispatch_slug_guard').advisoryLocks, [slug]);
  assert.deepEqual(entry('provider_pool', 'provider_pool_dispatch_slug_guard').advisoryLocks, [slug]);
  assert.deepEqual(entry('provider_slug_alias', 'provider_slug_alias_dispatch_slug_guard').advisoryLocks, [slug]);
  assert.deepEqual(entry('executable_dead_man_event', 'executable_dead_man_expectation_guard').advisoryLocks, [
    "pg_advisory_xact_lock(hashtextextended( concat('runtime-expectation-observation:v1:', NEW.expectation_generation::text), 0 ))",
  ]);
});

test('a helper reached through an assignment or a condition is followed, and only defined functions are', () => {
  // No function a trigger reaches today calls a writing helper outside `PERFORM f(` or `SELECT f(`, so
  // this text is its own. The trigger reaches one helper through `x := public.f(...)` and another through
  // `IF "g"(...) THEN`; each writes a relation of its own. `INSERT INTO probe_log (` names a table
  // that is also a function, and `coalesce(` is a built-in: neither is a call to follow.
  const sql = withoutSqlComments(`
    CREATE FUNCTION probe_assigned(p uuid) RETURNS uuid LANGUAGE plpgsql AS $f$
    BEGIN UPDATE "probe_assigned_target" SET "seen" = true WHERE "id" = p; RETURN p; END $f$;
    CREATE FUNCTION "probe_condition"(p uuid) RETURNS boolean LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO "probe_condition_target" ("id") VALUES (p); RETURN true; END $$;
    CREATE FUNCTION probe_log() RETURNS void LANGUAGE plpgsql AS $$
    BEGIN DELETE FROM "probe_log_only_if_called"; END $$;
    CREATE FUNCTION probe_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE x uuid;
    BEGIN
      x := public.probe_assigned(NEW."id");
      IF "probe_condition"(coalesce(x, NEW."id")) THEN
        INSERT INTO probe_log ("id") VALUES (x);
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER "probe_fires" AFTER INSERT ON "probe" FOR EACH ROW EXECUTE FUNCTION probe_trigger();
  `);
  const files = [{ dir: '9999_probe', sql }];
  const [probe] = [...liveTriggers(files).values()];
  assert.equal(probe.fn, 'probe_trigger');
  assert.deepEqual([...functionEffects(probe.fn, probe.table, functionBodies(files)).takes].sort(), [
    'probe_assigned_target WRITE',
    'probe_condition_target WRITE',
    'probe_log WRITE',
  ]);
});

test('each entry records its function, level and WHEN condition', () => {
  const unrecorded = TRIGGER_WRITE_SOURCES.flatMap((source) => [
    ...(/^[a-z_0-9.]+$/.test(source.function) ? [] : [`${source.trigger}: function ${JSON.stringify(source.function)}`]),
    ...(source.level === 'ROW' || source.level === 'STATEMENT' ? [] : [`${source.trigger}: level ${source.level}`]),
    ...(source.when === null || source.when.length > 0 ? [] : [`${source.trigger}: empty WHEN`]),
  ]);
  assert.deepEqual(unrecorded, []);
  const project = entry('project', 'project_coordinator_identity_window_repair');
  assert.equal(project.level, 'ROW');
  assert.equal(project.when, 'OLD."coordinator_workspace_id" IS DISTINCT FROM NEW."coordinator_workspace_id"');
});

test('--show prints the transition tables and the deferral each CREATE TRIGGER declares', async () => {
  const { showTable } = await import(SCRIPT) as { showTable(table: string): string };
  const all = [...liveTriggers(migrationSql()).values()];
  // `task` and every table with a constraint trigger: each showTable replays the ledger, so all of them take half a minute.
  const tables = new Set(['task', ...all.filter((entry) => entry.kind === 'CONSTRAINT').map((entry) => entry.table)]);
  const live = all.filter((entry) => tables.has(entry.table));
  const declared = new Map<string, unknown>();
  const printed = new Map<string, unknown>();
  // `OLD TABLE AS "old_tasks" NEW TABLE AS new_tasks` -> ['OLD old_tasks', 'NEW new_tasks'].
  const names = (text: string) => [...text.matchAll(/\b(OLD|NEW)\s+TABLE\s+(?:AS\s+)?"?([a-z_0-9]+)/gi)]
    .map((match) => `${match[1].toUpperCase()} ${match[2]}`);

  for (const { table, trigger, kind, clauses } of live) {
    const words = clauses.toUpperCase().split(/\s+/).join(' ');
    declared.set(`${table}.${trigger}`, {
      tables: names(clauses),
      deferral: kind !== 'CONSTRAINT' ? null
        : words.includes('INITIALLY DEFERRED') ? 'DEFERRABLE INITIALLY DEFERRED'
          : words.includes('DEFERRABLE') && !words.includes('NOT DEFERRABLE') ? 'DEFERRABLE INITIALLY IMMEDIATE'
            : 'NOT DEFERRABLE',
    });
  }
  for (const table of tables) {
    // Each trigger's fields, up to the blank line that ends them: a function body is not searched.
    for (const [, trigger, fields] of showTable(table).matchAll(/^=== trigger (\S+)\n((?:.+\n)+)/gm)) {
      printed.set(`${table}.${trigger}`, {
        tables: names(/^ {2}transition +REFERENCING (.+)$/m.exec(fields)?.[1] ?? ''),
        deferral: /^ {2}fires .*\(constraint trigger, ([A-Z ]+):/m.exec(fields)?.[1] ?? null,
      });
    }
  }
  assert.deepEqual(Object.fromEntries([...printed].sort()), Object.fromEntries([...declared].sort()));

  // Known answers, so two readings that both find nothing cannot agree.
  assert.deepEqual(declared.get('session.session_dispatch_dependency_check'),
    { tables: [], deferral: 'DEFERRABLE INITIALLY DEFERRED' });
  assert.ok(live.some((entry) => entry.table === 'task' && names(entry.clauses).includes('NEW inserted_tasks')));
});

test('--show ends quietly when the reader closes the pipe', () => {
  const result = spawnSync('bash', ['-o', 'pipefail', '-c', 'node "$0" --show task | head -3', SCRIPT], { encoding: 'utf8' });
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0);
  assert.equal(result.stdout.split('\n').length, 4, 'three lines, each ended');
});

test('task-list writes are absent from the live acceptance-trigger inventory', () => {
  const retired = new Set([
    'project_acceptance_task_fact',
    'project_acceptance_task_fact_update',
    'task_acceptance_fact_lock_order_insert_delete',
    'task_acceptance_fact_lock_order_update',
  ]);
  assert.deepEqual(
    TRIGGER_WRITE_SOURCES.filter((entry) => retired.has(entry.trigger)),
    [],
    'task state has re-entered project acceptance through a database trigger',
  );
});

test('every excluded source still exists and every class is still used', () => {
  for (const excluded of EXCLUDED_SOURCES) {
    const full = path.join(SRC, excluded.path);
    assert.doesNotThrow(() => readdirSync(excluded.path.endsWith('/') ? full : path.dirname(full)),
      `${excluded.path} is excluded and no longer exists`);
    assert.ok(excluded.why.length > 40, `${excluded.path} is excluded without an argument`);
  }
  const used = new Set(STATEMENT_UNITS.map((unit) => unit.class));
  for (const name of Object.keys(STATEMENT_CLASSES)) {
    assert.ok(used.has(name as never), `statement class ${name} describes nothing — remove it`);
  }
});
