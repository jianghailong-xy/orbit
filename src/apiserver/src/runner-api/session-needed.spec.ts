/**
 * THE CENSUS OF P (docs/design/runner-sync-at-scale.md §5.2): a takeover clears what the process it replaces left behind,
 * so every column takeoverLeases and takeoverLeasesBatch read or write is either a reason sessionNeededSql names, or is
 * listed in TAKEOVER_COLUMNS with why it is none. A new kind of process-bound state the takeover learns to clear cannot
 * ship without deciding whether it makes a session needed: a reclaim by need would leave a dormant session carrying it
 * unsupervised until its next claim.
 *
 * The columns are read off the statements the two routes really run, against a double that records them, so the SQL
 * their helpers compose (the approval reap, the SubAgent and workflow interrupts, the legacy word) is counted too.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import { RunnerApiController } from './runner-api.controller';
import { sessionNeededSql, TAKEOVER_COLUMNS } from './session-needed';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const RUNNER_ID = '22222222-2222-4222-8222-222222222222';
const OLD_OWNER = '33333333-3333-4333-8333-333333333333';
const NEW_OWNER = '44444444-4444-4444-8444-444444444444';
const GENERATION = '55555555-5555-4555-8555-555555555555';

const NOT_AN_ALIAS = new Set([
  'where', 'set', 'on', 'order', 'group', 'limit', 'for', 'join', 'left', 'inner', 'and', 'or', 'returning', 'as', 'values',
]);
const BINDING = /\b(?:FROM|UPDATE|INTO|JOIN)\s+"([a-z_]+)"(?:\s+(?:AS\s+)?([A-Za-z_][A-Za-z0-9_]*))?/gi;
const QUALIFIED = /(?:"([a-z_]+)"|\b([A-Za-z_][A-Za-z0-9_]*))\."([a-z_]+)"/g;
const QUOTED = /"([a-z_]+)"/g;
/** A bare column a comparison reads, qualified or not (`status = 'IN_FLIGHT'`, `kind IN (…)`, `s.id = w.id`). */
const BARE_COMPARED = /(?<![."\w])(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)\s*(?:=|<>|\bIN\s*\(|\bIS\s)/g;
const SQL_WORDS = new Set(['and', 'or', 'not', 'where', 'set', 'on', 'when', 'then', 'else', 'case', 'end', 'select', 'interval']);

/**
 * The `table.column` each statement names. A quoted lowercase identifier is a column (the code base quotes every
 * snake_case one; camelCase ones are result aliases), and so is a bare word a comparison reads; a qualified one belongs to the table its qualifier binds, an
 * unqualified one, or one under a qualifier the statement does not bind (EXCLUDED), to the statement's outermost table.
 */
export function columnsOf(statements: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const statement of statements) {
    let text = statement.replace(/'(?:[^']|'')*'/g, "''").replace(/\bAS\s+"[A-Za-z_]+"/g, '');
    const tables = new Map<string, string>();
    let outermost: string | undefined;
    for (const match of text.matchAll(BINDING)) {
      const [, table, alias] = match;
      tables.set(table, table);
      if (alias && !NOT_AN_ALIAS.has(alias.toLowerCase())) tables.set(alias, table);
      const before = text.slice(0, match.index);
      const depth = (before.match(/\(/g) ?? []).length - (before.match(/\)/g) ?? []).length;
      if (depth === 0 && outermost === undefined) outermost = table;
    }
    text = text.replace(BINDING, ' ');
    text = text.replace(QUALIFIED, (_all, quoted: string | undefined, bare: string | undefined, column: string) => {
      out.add(`${tables.get((quoted ?? bare)!) ?? outermost}.${column}`);
      return ' ';
    });
    for (const [, column] of text.matchAll(QUOTED)) out.add(`${outermost}.${column}`);
    // A bare one under a qualifier the statement does not bind is an unnest's or a VALUES list's, not a table's.
    for (const [, qualifier, column] of text.matchAll(BARE_COMPARED)) {
      if (SQL_WORDS.has(column)) continue;
      const table = qualifier === undefined ? outermost : tables.get(qualifier);
      if (table !== undefined) out.add(`${table}.${column}`);
    }
  }
  return out;
}

/** The statements both takeover routes run, each handing the session over from a predecessor. */
async function takeoverStatements(): Promise<string[]> {
  const statements: string[] = [];
  const record = (args: unknown[]) => {
    const { text } = renderRawQuery(args);
    statements.push(text);
    return text;
  };
  const lockedRow = {
    id: SESSION_ID, inboxLeaseGeneration: GENERATION, inboxLeaseOwner: OLD_OWNER, status: 'AWAITING_INPUT', turnState: null,
    finishedAt: null, mergeStatus: null, mergeOperationId: null, mergeOperationOwner: null, mergeRequestedAt: null,
    commitStatus: null, commitOperationId: null, commitOperationOwner: null, commitRequestedAt: null,
  };
  const tx = {
    runner: { findUnique: async () => ({ capabilities: [] }) },
    approval: { findMany: async () => [] },
    $queryRaw: async (...args: unknown[]) => {
      const text = record(args);
      if (/UPDATE "session"/.test(text)) return [{ id: SESSION_ID }];
      if (/FOR UPDATE/.test(text)) return [lockedRow];
      return [];
    },
    $executeRaw: async (...args: unknown[]) => {
      record(args);
      return 1;
    },
  };
  const prisma = {
    $transaction: async (fn: (transaction: typeof tx) => Promise<unknown>) => fn(tx),
    session: { findMany: async () => [{ id: SESSION_ID, sessionKind: 'CONVERSATION' }] },
  } as never;
  const realtime = { notifyInbox: () => undefined, publish: () => undefined } as never;
  const controller = new RunnerApiController(
    prisma, {} as never, realtime, {} as never, {} as never, {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const runner = { id: RUNNER_ID };
  await controller.takeoverLeases(runner, SESSION_ID, { leaseOwner: NEW_OWNER, expectedLeaseOwner: OLD_OWNER });
  const single = statements.length;
  await controller.takeoverLeasesBatch(runner, {
    leaseOwner: NEW_OWNER, sessions: [{ sessionId: SESSION_ID, expectedLeaseOwner: OLD_OWNER }],
  });
  assert.ok(single > 0 && statements.length > single, 'both routes ran their statements');
  return statements;
}

/** The text of P, as one statement over the session it names. */
function pText(p: Prisma.Sql = sessionNeededSql('s')): string {
  return renderRawQuery([Prisma.sql`SELECT 1 FROM "session" s WHERE ${p}`]).text;
}

/** What is wrong with the census, given the takeover's statements and P's text: each as one line. */
function censusProblems(takeover: readonly string[], p: string): string[] {
  const problems: string[] = [];
  const touched = columnsOf(takeover);
  const named = columnsOf([p]);
  for (const column of [...touched].sort()) {
    if (!(column in TAKEOVER_COLUMNS)) {
      problems.push(`${column}: a takeover reads or writes it, and TAKEOVER_COLUMNS does not say whether it makes a session needed`);
    }
  }
  for (const [column, reading] of Object.entries(TAKEOVER_COLUMNS)) {
    if (!touched.has(column)) problems.push(`${column}: listed, but no takeover statement reads or writes it`);
    if ('inP' in reading && !named.has(column)) problems.push(`${column}: a reason of P (${reading.inP}), and P does not read it`);
  }
  return problems;
}

test('every column a takeover reads or clears is a reason P names, or says why it is none', async () => {
  assert.deepEqual(censusProblems(await takeoverStatements(), pText()), []);
});

test('the census reads the columns a takeover clears off its statements', async () => {
  const touched = columnsOf(await takeoverStatements());
  for (const column of [
    'session.running_bg_shells', 'session.running_bg_jobs', 'session.running_bg_job_activity', 'session.running_subagents',
    'session.engine_turn_active', 'conversation_turn.lease_deadline_at', 'approval.status', 'subagent_run.status',
    'subagent_workflow_run.status', 'project_landing.settled_as', 'inbox_lease_generation.retired_at',
  ]) {
    assert.ok(touched.has(column), column);
  }
  assert.equal(touched.has('session.status'), false, 'a result alias is no column');
  assert.equal(touched.has('session.session'), false, 'a table is no column');
});

test('a column missing from P, or one a takeover starts clearing unclassified, fails the census', async () => {
  const takeover = await takeoverStatements();
  const p = pText();
  // P without the cleared background jobs, and without the pending approval cards.
  const noJobs = p.replace(/OR cardinality\(s\."running_bg_jobs"\) > 0/, '');
  assert.notEqual(noJobs, p);
  assert.deepEqual(censusProblems(takeover, noJobs), [
    'session.running_bg_jobs: a reason of P (runner-hosted background work; a takeover clears it), and P does not read it',
  ]);
  const noApprovals = p.replace(/OR EXISTS \(SELECT 1 FROM "approval" a WHERE [^)]*\)/, '');
  assert.notEqual(noApprovals, p);
  assert.deepEqual(censusProblems(takeover, noApprovals), [
    'approval.status: a reason of P (a PENDING card, which a takeover collects), and P does not read it',
  ]);
  // A takeover that learns to clear a new kind of process-bound state.
  const clearsMore = takeover.map((sql) =>
    sql.replace(/"running_subagents" = '\{\}'::text\[\],/, `"running_subagents" = '{}'::text[], "running_monitors" = '{}'::text[],`));
  assert.notDeepEqual(clearsMore, takeover);
  assert.deepEqual(censusProblems(clearsMore, p), [
    'session.running_monitors: a takeover reads or writes it, and TAKEOVER_COLUMNS does not say whether it makes a session needed',
  ]);
});
