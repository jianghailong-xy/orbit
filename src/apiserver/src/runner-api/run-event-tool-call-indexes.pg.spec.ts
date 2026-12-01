import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { Client, escapeLiteral } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const LOOKUPS_SQL = readFileSync(join(__dirname, '..', '..', '..', '..', 'scripts', 'run-event-tool-call-lookups.sql'), 'utf8');
const MIGRATION = '1943_run_event_tool_call_lookup_idx';

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Actual Rows'?: number;
  Plans?: PlanNode[];
}

function planNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(planNodes)];
}

interface Lookup { name: string; indexes: string[]; prepare: string }

/** Every `-- lookup:` block of scripts/run-event-tool-call-lookups.sql: its name, the index it names, its PREPARE. */
function lookups(): Lookup[] {
  const found = [...LOOKUPS_SQL.matchAll(
    /^-- lookup: (\w+)\n-- index: ([^\n]+)\n(?:--[^\n]*\n)*(PREPARE \1\([^)]*\) AS\n[\s\S]*?;)\n/gmu,
  )];
  return found.map((m) => ({ name: m[1], indexes: m[2].split(' or ').map((s) => s.trim()), prepare: m[3] }));
}

// Migration 1943 builds three partial indexes on run_event so that a tool call can be found without tool_call: by
// (session, tool_use id) for a tool_use and for a tool_result, and by tool_use id alone for a tool_use. The lookups
// that are meant to use them are written once, in scripts/run-event-tool-call-lookups.sql, which the production
// measurement runs as it stands; this spec runs the same PREPAREs on seeded data.
test('migration 1943 was applied by prisma migrate deploy, and its three indexes are valid as written', { skip: !URL }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  t.after(() => sql.end());
  await verifyCoordinatorPgIdentity(sql);

  // The template database of run-pg-spec.sh and of the project matrix is migrated by `prisma migrate deploy`, so a
  // finished row here means the runner applied the file: a CREATE INDEX CONCURRENTLY sent inside a transaction would
  // have failed with 25001 and left the migration failed.
  const { rows: applied } = await sql.query(
    `SELECT finished_at IS NOT NULL AS finished, rolled_back_at IS NULL AS kept, applied_steps_count
       FROM _prisma_migrations WHERE migration_name = $1`, [MIGRATION]);
  assert.equal(applied.length, 1, `${MIGRATION} is in _prisma_migrations once`);
  assert.equal(applied[0].finished, true, `${MIGRATION} finished`);
  assert.equal(applied[0].kept, true, `${MIGRATION} was not rolled back`);

  const { rows } = await sql.query<{ name: string; valid: boolean; ready: boolean; def: string }>(
    `SELECT c.relname AS name, i.indisvalid AS valid, i.indisready AS ready, pg_get_indexdef(i.indexrelid) AS def
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indrelid = 'run_event'::regclass AND c.relname LIKE 'run_event_tool_%'
      ORDER BY c.relname`);
  assert.deepEqual(rows, [
    {
      name: 'run_event_tool_result_session_call_idx', valid: true, ready: true,
      def: "CREATE INDEX run_event_tool_result_session_call_idx ON public.run_event USING btree (session_id, ((payload ->> 'toolUseId'::text))) WHERE (type = 'tool_result'::text)",
    },
    {
      name: 'run_event_tool_use_call_idx', valid: true, ready: true,
      def: "CREATE INDEX run_event_tool_use_call_idx ON public.run_event USING btree (((payload ->> 'id'::text))) WHERE (type = 'tool_use'::text)",
    },
    {
      name: 'run_event_tool_use_session_call_idx', valid: true, ready: true,
      def: "CREATE INDEX run_event_tool_use_session_call_idx ON public.run_event USING btree (session_id, ((payload ->> 'id'::text))) WHERE (type = 'tool_use'::text)",
    },
  ]);
});

test('each tool-call lookup of scripts/run-event-tool-call-lookups.sql reaches run_event through the index it names',
  { skip: !URL, timeout: 300_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL });
    await sql.connect();
    t.after(() => sql.end());
    await verifyCoordinatorPgIdentity(sql);

    const all = lookups();
    assert.deepEqual(all.map((l) => l.name), [
      'tool_use_in_session', 'tool_result_in_session', 'tool_use_in_sessions', 'tool_result_in_sessions',
      'tool_use_of_task', 'tool_use_of_owner', 'tool_use_count',
    ], 'the lookups the file holds');
    for (const l of all) {
      assert.match(LOOKUPS_SQL, new RegExp(`^EXPLAIN \\(ANALYZE, BUFFERS\\) EXECUTE ${l.name}\\(`, 'mu'),
        `the production run explains ${l.name}`);
    }

    // Two owners. Mine: a task with one session, and 80 other sessions. Theirs: one session that reuses my call's
    // tool_use id, which neither lookup by owner may return. Each session holds 60 calls, each with its result, among
    // 200 events of other types, as production's mix is about 8% tool_use, 8% tool_result and 71% system.
    const me = randomUUID();
    const them = randomUUID();
    const task = randomUUID();
    for (const owner of [me, them]) {
      await sql.query(`INSERT INTO "user" ("id", "email", "name") VALUES ($1, $2, 'run_event indexes')`,
        [owner, `run-event-idx-${owner}@example.invalid`]);
    }
    await sql.query(`INSERT INTO "task" ("id", "title", "owner_id", "creator_type", "creator_id", "updated_at", "completion_criterion")
                     VALUES ($1, 'run_event indexes', $2, 'USER', $2, now(), 'EVIDENCE_JUDGMENT')`, [task, me]);
    const session = async (owner: string, taskId: string | null): Promise<string> => {
      const id = randomUUID();
      await sql.query(`INSERT INTO "session" ("id", "owner_id", "creator_id", "title", "prompt", "provider", "provider_builtin",
                                              "dispatch_origin", "updated_at", "task_id")
                       VALUES ($1, $2, $2, 'run_event indexes', 'Work', 'claude', true, 'USER', now(), $3)`,
        [id, owner, taskId]);
      return id;
    };
    const taskSession = await session(me, task);
    const others: string[] = [];
    for (let i = 0; i < 80; i += 1) others.push(await session(me, null));
    const theirs = await session(them, null);
    const sessions = [taskSession, ...others, theirs];
    // On production one owner holds most sessions (about 10k of 16k), so a lookup across an owner's sessions has to
    // start from the tool_use id, not walk the owner's sessions. 2,000 more of mine, without events, make that so here.
    await sql.query(`INSERT INTO "session" ("id", "owner_id", "creator_id", "title", "prompt", "provider", "provider_builtin",
                                            "dispatch_origin", "updated_at")
                     SELECT gen_random_uuid(), $1, $1, 'run_event indexes', 'Work', 'claude', true, 'USER', now()
                       FROM generate_series(1, 2000)`, [me]);
    // Per session: seq 1..320. Every fourth event of the first 240 is a call and the one after it its result; the rest
    // are system pings. A call's id is `toolu_<session>_<n>`, so each is unique, except the one shared below.
    await sql.query(`
      INSERT INTO "run_event" ("id", "session_id", "seq", "type", "payload")
      SELECT gen_random_uuid(), s.id, g,
             CASE WHEN g <= 240 AND g % 4 = 1 THEN 'tool_use'
                  WHEN g <= 240 AND g % 4 = 2 THEN 'tool_result'
                  ELSE 'system' END,
             CASE WHEN g <= 240 AND g % 4 = 1
                    THEN jsonb_build_object('id', 'toolu_' || replace(s.id::text, '-', '') || '_' || g, 'name', 'Bash',
                                            'input', jsonb_build_object('command', 'true'))
                  WHEN g <= 240 AND g % 4 = 2
                    THEN jsonb_build_object('toolUseId', 'toolu_' || replace(s.id::text, '-', '') || '_' || (g - 1),
                                            'content', 'ok', 'isError', false)
                  ELSE jsonb_build_object('subtype', 'status', 'text', repeat('x', 40)) END
        FROM unnest($1::uuid[]) AS s(id), generate_series(1, 320) g`, [sessions]);
    const call = `toolu_${taskSession.replaceAll('-', '')}_41`;
    // Their session holds a call with my id, and a second result of my call arrives later (ingest keeps the later one).
    await sql.query(`INSERT INTO "run_event" ("id", "session_id", "seq", "type", "payload")
                     VALUES (gen_random_uuid(), $1, 400, 'tool_use', jsonb_build_object('id', $2::text, 'name', 'Bash', 'input', '{}'::jsonb)),
                            (gen_random_uuid(), $3, 400, 'tool_result', jsonb_build_object('toolUseId', $2::text, 'content', 'again', 'isError', true))`,
      [theirs, call, taskSession]);
    await sql.query('ANALYZE "run_event"');
    await sql.query('ANALYZE "session"');

    const lit = (value: string) => escapeLiteral(value);
    const args: Record<string, string> = {
      tool_use_in_session: `${lit(taskSession)}, ARRAY[${lit(call)}]`,
      tool_result_in_session: `${lit(taskSession)}, ARRAY[${lit(call)}]`,
      tool_use_in_sessions: `ARRAY[${lit(taskSession)}, ${lit(others[0])}]::uuid[], ARRAY[${lit(call)}, ${lit(`toolu_${others[0].replaceAll('-', '')}_5`)}]`,
      tool_result_in_sessions: `ARRAY[${lit(taskSession)}, ${lit(others[0])}]::uuid[], ARRAY[${lit(call)}, ${lit(`toolu_${others[0].replaceAll('-', '')}_5`)}]`,
      tool_use_of_task: `${lit(call)}, ${lit(me)}, ${lit(task)}`,
      tool_use_of_owner: `${lit(call)}, ${lit(me)}`,
      tool_use_count: lit(taskSession),
    };
    // What each lookup answers, so the SQL is checked as well as its plan.
    const answers: Record<string, (rows: Record<string, unknown>[]) => void> = {
      tool_use_in_session: (rows) => assert.deepEqual(rows.map((r) => [r.seq, r.toolUseId, r.name]), [[41, call, 'Bash']]),
      tool_result_in_session: (rows) => assert.deepEqual(rows.map((r) => [r.seq, r.isError]), [[42, false], [400, true]]),
      tool_use_in_sessions: (rows) => assert.deepEqual(rows.map((r) => [r.session_id, r.seq]).sort(),
        [[taskSession, 41], [others[0], 5]].sort()),
      tool_result_in_sessions: (rows) => assert.deepEqual(rows.map((r) => [r.session_id, r.seq]).sort(),
        [[taskSession, 42], [taskSession, 400], [others[0], 6]].sort()),
      tool_use_of_task: (rows) => assert.deepEqual(rows.map((r) => r.session_id), [taskSession]),
      tool_use_of_owner: (rows) => assert.deepEqual(rows.map((r) => r.session_id), [taskSession]),
      tool_use_count: (rows) => assert.deepEqual(rows, [{ toolCalls: 60 }]),
    };

    for (const lookup of all) {
      await sql.query('BEGIN');
      try {
        await sql.query('SET LOCAL jit = off');
        await sql.query(lookup.prepare);
        const execute = `EXECUTE ${lookup.name}(${args[lookup.name]})`;
        answers[lookup.name]((await sql.query(execute)).rows);
        const { rows } = await sql.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${execute}`);
        const plan = planNodes(rows[0]['QUERY PLAN'][0].Plan as PlanNode);
        const onRunEvent = plan.filter((node) => node['Relation Name'] === 'run_event' || (node['Index Name'] ?? '').startsWith('run_event'));
        const shown = JSON.stringify(onRunEvent.map((node) => [node['Node Type'], node['Index Name'] ?? null]));
        assert.deepEqual(onRunEvent.filter((node) => node['Node Type'] === 'Seq Scan'), [],
          `${lookup.name}: no sequential scan of run_event (${shown})`);
        const scans = onRunEvent.filter((node) => ['Index Scan', 'Index Only Scan', 'Bitmap Index Scan'].includes(node['Node Type']));
        assert.ok(scans.length > 0, `${lookup.name}: run_event is read through an index (${shown})`);
        assert.deepEqual(scans.filter((node) => !lookup.indexes.includes(node['Index Name'] ?? '')), [],
          `${lookup.name}: every index scan of run_event is on ${lookup.indexes.join(' or ')} (${shown})`);
      } finally {
        await sql.query('ROLLBACK');
        await sql.query(`DEALLOCATE ${lookup.name}`);
      }
    }
  });
