/**
 * The sweep of run_event's stored progress pings (realtime/run-event-ping-sweep.ts, migration 2377), against a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/realtime/run-event-ping-sweep.pg.spec.ts
 *
 *   (1) it deletes the stored pings and nothing else: over every event type and session state the surviving rows are
 *       exactly the expected ones, no session's max(seq) moves, and the replayable read and the claim's and the
 *       reclaim's counters answer as before; a second start scans nothing;
 *   (2) the same over `system` payloads that are scalars or JSON null. run_event_renderable_idx keeps those out of the
 *       table (its predicate raises on them, as the replayable read does), so this case drops that index; every other
 *       case keeps the indexes production has;
 *   (3) a batch is planned as a TID Range Scan and reads the table sequentially nowhere;
 *   (4) stopped halfway, it goes on from the saved page, covers every page once and stops at the size the table had;
 *   (5) switched off it reads and writes nothing;
 *   (6) without the singleton lock it deletes nothing, and it starts once it has the lock and stops when it loses it;
 *   (7) a ping another transaction has locked is skipped without waiting;
 *   (8) a batch that fails is logged and run again: no range is passed over;
 *   (9) the WAL it counts is held to the pace;
 *  (10) nothing references run_event, and its one trigger fires on INSERT and UPDATE only.
 *
 * The sweep is started as the apiserver starts it, by `onApplicationBootstrap`, with a faster pace.
 *
 * Destructive: every case truncates run_event. Only for the disposable database the script creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { Prisma, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { isNoiseSystemEvent, replayableEventSql } from '../common/system-noise';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { ControlPlaneLeader, SINGLETON_SWEEPS_LOCK } from './control-plane-leader';
import { batchSettingsSql, deletePingsSql, RunEventPingSweep, type RunEventPingSweepPace } from './run-event-ping-sweep';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

/** As fast as it goes, a page at a time. */
const FAST: RunEventPingSweepPace = { pagesPerBatch: 1, walBytesPerHour: 1e15, minPauseMs: 1, tickMs: 20 };

type Shape = [type: string, payload: unknown];

/** Bare progress pings: these go, unless one is its session's last row. */
const PINGS: Shape[] = [
  ['system', { model: null, subtype: 'thinking_tokens', sessionId: 'runtime' }],
  ['system', { subtype: 'step_start', sessionId: 'runtime' }],
  ['system', { subtype: 'compact_boundary' }],
  ['system', { model: null, sessionId: 'runtime' }],
  ['system', { subtype: 7 }],
  ['system', { subtype: null }],
  ['system', {}],
];

/** Everything that stays, whatever else is in its session. */
const KEPT: Shape[] = [
  ['system', { model: null, subtype: 'init', sessionId: 'runtime' }],
  ['system', { subtype: 'resumed' }],
  ['system', { subtype: 'compact_boundary', provider: 'codex' }],
  ['system', { subtype: 'context', contextTokens: 128_400 }],
  ['system', { stderr: 'No conversation found with session ID' }],
  // Not a JSON object.
  ['system', 'thinking_tokens'],
  ['system', 7],
  ['system', true],
  ['system', null],
  ['system', []],
  ['system', ['model', 'subtype']],
  ['system', [{ subtype: 'status' }]],
  // A ping's payload under another type.
  ['assistant', { subtype: 'thinking_tokens', sessionId: 'runtime' }],
  ['user', {}],
  ['turn_end', { model: null }],
  ['error', { subtype: 'status' }],
  ['background_output', { subtype: 'status' }],
  ['task_progress', { subtype: 'task_progress' }],
  ['text_delta', {}],
  ['tombstone', {}],
];

interface Row { id: string; sessionId: string; seq: number; type: string; payload: unknown; ping: boolean }

/** The claim's and the reclaim's reads of max(seq), as queue.service.ts and runner-api.controller.ts spell them. */
const CLAIM_READ = 'SELECT coalesce(max("seq"), 0) AS "max" FROM "run_event" WHERE "session_id" = ${session.id}::uuid';
const RECLAIM_READ = '(SELECT coalesce(max(e."seq"), 0) FROM "run_event" e WHERE e."session_id" = ids."id") AS "max"';

test('the sweep of stored progress pings', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const started: RunEventPingSweep[] = [];
  t.after(async () => {
    await Promise.all(started.map((sweep) => sweep.onModuleDestroy()));
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  delete process.env.ORBIT_RUN_EVENT_PING_SWEEP;

  const ownerId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `pings-${RUN}@ping-sweep.test`, name: 'pings', passwordHash: 'x' } });
  const session = async (state: 'open' | 'completed' | 'trashed') => {
    const id = randomUUID();
    await db.session.create({
      data: {
        id, ownerId, creatorId: ownerId, title: state, prompt: state, provider: 'claude', providerBuiltin: true,
        dispatchOrigin: 'USER',
        ...(state === 'open' ? {} : { completedAt: new Date() }),
        ...(state === 'trashed' ? { deletedAt: new Date() } : {}),
      },
    });
    return id;
  };

  // Every state has a session ending on each of these; seq is the order of the array.
  const ENDINGS: Shape[] = [PINGS[0], ['assistant', { text: 'done' }], ['background_output', { text: 'late' }], ['system', 'text']];
  const rows: Row[] = [];
  const events = (sessionId: string, shapes: Shape[]) =>
    shapes.map(([type, payload], index): Row => ({ id: randomUUID(), sessionId, seq: index + 1, type, payload, ping: PINGS.some((ping) => ping[0] === type && ping[1] === payload) }));
  const transcripts: Row[][] = [];
  for (const state of ['open', 'completed', 'trashed'] as const) {
    for (const ending of ENDINGS) {
      const said = Array.from({ length: 30 }, (_, i): Shape[] => [PINGS[i % PINGS.length], ['assistant', { text: `${i} ${'said '.repeat(80)}` }]]);
      transcripts.push(events(await session(state), [...PINGS, ...KEPT, ...said.flat(), ending]));
    }
    transcripts.push(events(await session(state), [PINGS[0]]));
    transcripts.push(events(await session(state), [PINGS[0], PINGS[1], PINGS[6]]));
    // Stored newest first: the row that keeps its session's number is in front of the ones that go.
    transcripts.push(events(await session(state), [...PINGS, ...KEPT, PINGS[3]]).reverse());
  }
  // Every session's rows spread over the heap, as concurrent sessions store them.
  for (let i = 0; transcripts.some((transcript) => i < transcript.length); i += 1) {
    for (const transcript of transcripts) if (i < transcript.length) rows.push(transcript[i]);
  }
  /** What the sweep has to leave of `all`. */
  const expecting = (all: Row[]) => {
    const lastSeq = new Map<string, number>();
    for (const row of all) lastSeq.set(row.sessionId, Math.max(lastSeq.get(row.sessionId) ?? 0, row.seq));
    const going = all.filter((row) => row.ping && row.seq < lastSeq.get(row.sessionId)!);
    const survivors = all.filter((row) => !going.includes(row)).map((row) => row.id).sort();
    return { all, lastSeq, going, survivors };
  };
  const everyShape = expecting(rows);
  const { all, going, survivors } = expecting(rows.filter(
    (row) => row.type !== 'system' || (typeof row.payload === 'object' && row.payload !== null),
  ));

  const store = (batch: Row[]) => sql.query(
    `INSERT INTO run_event (id, session_id, seq, type, payload)
     SELECT (r->>'id')::uuid, (r->>'sessionId')::uuid, (r->>'seq')::int, r->>'type', r->'payload'
       FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS a(r, n) ORDER BY n`,
    [JSON.stringify(batch)],
  );
  const seed = async (batch = all) => {
    await sql.query('TRUNCATE run_event, run_event_ping_sweep, ping_sweep_log');
    await store(batch);
  };
  const stored = async () => (await sql.query<{ id: string }>('SELECT id::text AS id FROM run_event ORDER BY id')).rows.map((row) => row.id);
  const state = async () => (await sql.query(
    `SELECT next_page::int AS next, end_page::int AS "end", rows_deleted::int AS deleted, wal_bytes::float8 AS wal, started_at, completed_at
       FROM run_event_ping_sweep`,
  )).rows[0] as { next: number; end: number; deleted: number; wal: number; started_at: Date; completed_at: Date | null } | undefined;
  const pages = async () => (await sql.query<{ n: number }>(
    "SELECT (pg_relation_size('run_event') / current_setting('block_size')::int)::int AS n",
  )).rows[0].n;

  // Every write of the sweep's row, in order, at the database's clock.
  await sql.query(`
    CREATE TABLE ping_sweep_log (n bigserial, next_page int, wal_bytes float8, at timestamptz DEFAULT clock_timestamp());
    CREATE FUNCTION ping_sweep_log() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO ping_sweep_log (next_page, wal_bytes) VALUES (NEW.next_page, NEW.wal_bytes); RETURN NULL; END $$;
    CREATE TRIGGER ping_sweep_log AFTER UPDATE ON run_event_ping_sweep FOR EACH ROW EXECUTE FUNCTION ping_sweep_log()`);
  /** The page each batch ended on, in order. */
  const positions = async () => (await sql.query<{ next_page: number }>('SELECT next_page FROM ping_sweep_log ORDER BY n')).rows
    .map((row) => row.next_page).filter((page, i, all) => page !== all[i - 1]);
  const upTo = (end: number) => Array.from({ length: end }, (_, i) => i + 1);

  const until = async (what: string, met: () => Promise<boolean> | boolean, ms = 90_000) => {
    const deadline = Date.now() + ms;
    while (!(await met())) {
      assert.ok(Date.now() < deadline, `never happened: ${what}`);
      await sleep(5);
    }
  };
  const completed = () => until('the sweep completes', async () => Boolean((await state())?.completed_at));
  /** A sweep started as the apiserver starts it, its log kept. */
  const start = (pace: Partial<RunEventPingSweepPace> = {}, leader: Pick<ControlPlaneLeader, 'leads'> = { leads: () => true }) => {
    const log: string[] = [];
    const sweep = new RunEventPingSweep(db as unknown as PrismaService, leader as ControlPlaneLeader, { ...FAST, ...pace });
    const say = (message: string) => { log.push(message); };
    (sweep as unknown as { logger: unknown }).logger = { log: say, warn: (message: string) => say(`WARN ${message}`) };
    started.push(sweep);
    sweep.onApplicationBootstrap();
    return { log, stop: () => sweep.onModuleDestroy() };
  };

  const ids = [...everyShape.lastSeq.keys()];
  /** What a claim and a reclaim answer for every session. */
  const counters = async () => ({
    claim: await Promise.all(ids.map(async (id) =>
      (await sql.query<{ max: number }>(CLAIM_READ.replace('${session.id}', '$1'), [id])).rows[0].max)),
    reclaim: (await sql.query<{ session_id: string; max: number }>(
      `SELECT ids."id"::text AS "session_id", ${RECLAIM_READ} FROM unnest($1::uuid[]) AS ids("id") ORDER BY 1`, [ids],
    )).rows,
  });
  /** What a transcript read answers, session by session. */
  const replayable = () => db.$queryRaw<unknown[]>(Prisma.sql`
    SELECT session_id::text AS "session", seq, type, payload FROM run_event
     WHERE session_id = ANY (${ids}::uuid[]) AND ${replayableEventSql} ORDER BY session_id, seq`);

  await t.test('(1) deletes the stored pings and nothing else, and scans once', async () => {
    const source = (file: string) => readFileSync(path.resolve(__dirname, '../../src', file), 'utf8');
    assert.ok(source('queue/queue.service.ts').includes(CLAIM_READ), 'the claim still reads max(seq) as this spec does');
    assert.ok(source('runner-api/runner-api.controller.ts').includes(RECLAIM_READ), 'and so does the reclaim');
    for (const [type, payload] of PINGS) assert.equal(isNoiseSystemEvent({ type, payload }), true, JSON.stringify(payload));
    for (const [type, payload] of KEPT) {
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        assert.equal(isNoiseSystemEvent({ type, payload }), false, `${type} ${JSON.stringify(payload)}`);
      }
    }
    await seed();
    const before = await counters();
    const transcripts = await replayable();
    assert.ok(transcripts.length > 0);
    const heap = await pages();
    assert.ok(heap >= 20, `the fixture spans many batches (${heap} pages)`);

    const sweep = start();
    await completed();
    await until('it says so', () => sweep.log.length === 2);
    assert.deepEqual(await stored(), survivors);
    assert.deepEqual(await counters(), before);
    assert.deepEqual(await replayable(), transcripts);
    const done = (await state())!;
    assert.deepEqual([done.next, done.end, done.deleted], [heap, heap, going.length]);
    assert.deepEqual(await positions(), upTo(heap));
    assert.ok(done.wal > 0, 'its WAL is counted');
    assert.match(sweep.log[0], /^on: not started yet/);
    assert.match(sweep.log[1], new RegExp(`^complete since \\S+Z: ${heap} page\\(s\\) scanned, ${going.length} row\\(s\\) deleted, [\\d.]+ MB of WAL$`));
    await sweep.stop();

    // A ping it would delete, if it still looked.
    const late = { ...going[0], id: randomUUID(), seq: -1 };
    await store([late]);
    const again = start();
    await sleep(300);
    assert.deepEqual(await state(), done);
    assert.deepEqual(await stored(), [...survivors, late.id].sort());
    assert.deepEqual(again.log, [sweep.log[1]]);
    await again.stop();
  });

  await t.test('(2) leaves a payload that is not a JSON object, and is not stopped by one', async () => {
    const { rows: [{ index }] } = await sql.query<{ index: string }>("SELECT pg_get_indexdef('run_event_renderable_idx'::regclass) AS index");
    await assert.rejects(seed(everyShape.all), /cannot delete from scalar/, 'the index keeps these payloads out');
    await sql.query('DROP INDEX run_event_renderable_idx');
    try {
      await seed(everyShape.all);
      const before = await counters();
      const sweep = start();
      await until('it completes, or a batch fails', async () =>
        Boolean((await state())?.completed_at) || sweep.log.some((line) => line.startsWith('WARN')));
      await sweep.stop();
      assert.deepEqual(sweep.log.filter((line) => line.startsWith('WARN')), []);
      assert.deepEqual(await stored(), everyShape.survivors);
      assert.deepEqual(await counters(), before);
      assert.deepEqual(before.reclaim.map((row) => [row.session_id, Number(row.max)]), [...everyShape.lastSeq].sort());
      assert.equal((await state())!.deleted, everyShape.going.length);
    } finally {
      await sql.query('TRUNCATE run_event');
      await sql.query(index);
    }
  });

  await t.test('(3) a batch is a TID Range Scan, and no part of it a sequential scan', async () => {
    await seed();
    const plan = () => db.$transaction(async (tx) => {
      await tx.$executeRaw(batchSettingsSql);
      const lines = await tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>(Prisma.sql`EXPLAIN ${deletePingsSql(3, 5)}`);
      return lines.map((line) => line['QUERY PLAN']).join('\n');
    });
    // With no statistics, as after a restore, and with them.
    for (const analyzed of [false, true]) {
      if (analyzed) await sql.query('ANALYZE run_event');
      const text = await plan();
      assert.match(text, /Tid Range Scan on run_event e /, text);
      assert.match(text, /TID Cond: \(\(ctid >= '\(3,0\)'::tid\) AND \(ctid < '\(5,0\)'::tid\)\)/, text);
      assert.match(text, /Index (Only )?Scan using run_event_session_id_seq_key on run_event later/, text);
      assert.match(text, /Tid Scan on run_event /, text);
      assert.doesNotMatch(text, /Seq Scan|Hash|Merge/, text);
    }
  });

  await t.test('(4) stopped halfway, it goes on from the saved page', async () => {
    await seed();
    const heap = await pages();
    const first = start({ minPauseMs: 20 });
    await until('it is halfway', async () => ((await state())?.next ?? 0) >= heap / 2);
    await first.stop();
    const half = (await state())!;
    assert.ok(half.next < heap && half.completed_at === null, `stopped at page ${half.next} of ${heap}`);
    assert.ok(half.deleted > 0 && half.deleted < going.length);
    assert.equal((await stored()).length, all.length - half.deleted);
    await sleep(100);
    assert.deepEqual(await state(), half, 'a stopped sweep does nothing more');

    // Stored after it started, until one lands on a page the table did not have then: not its to look at.
    const late: Array<{ id: string; page: number }> = [];
    while (!late.some((row) => row.page >= heap)) {
      const id = randomUUID();
      await store([{ ...going[0], id, seq: -1 - late.length }]);
      const { rows: [at] } = await sql.query<{ page: number }>(
        "SELECT split_part(ltrim(ctid::text, '('), ',', 1)::int AS page FROM run_event WHERE id = $1", [id]);
      late.push({ id, page: at.page });
    }
    const ahead = late.filter((row) => row.page >= half.next && row.page < heap);

    const second = start();
    await completed();
    await until('it says so', () => second.log.length === 2);
    await second.stop();
    assert.match(second.log[0], new RegExp(`^resuming at page ${half.next} of ${heap} \\(${half.deleted} row\\(s\\) deleted, `));
    const done = (await state())!;
    assert.deepEqual([done.next, done.end, done.deleted], [heap, heap, going.length + ahead.length]);
    assert.deepEqual(await positions(), upTo(heap), 'each page once, over both passes');
    assert.deepEqual(await stored(), [...survivors, ...late.filter((row) => !ahead.includes(row)).map((row) => row.id)].sort());
  });

  await t.test('(5) switched off, it reads and writes nothing', async () => {
    await seed();
    for (const value of ['off', ' OFF ']) {
      process.env.ORBIT_RUN_EVENT_PING_SWEEP = value;
      try {
        const sweep = start();
        await sleep(300);
        await sweep.stop();
        assert.deepEqual(sweep.log, ['off (ORBIT_RUN_EVENT_PING_SWEEP=off): stored progress pings stay in run_event']);
      } finally {
        delete process.env.ORBIT_RUN_EVENT_PING_SWEEP;
      }
    }
    for (const value of ['false', '0', 'no', 'disabled', '"off"', 'of']) {
      process.env.ORBIT_RUN_EVENT_PING_SWEEP = value;
      try {
        const sweep = start();
        await sleep(300);
        await sweep.stop();
        assert.deepEqual(sweep.log, [
          `WARN ORBIT_RUN_EVENT_PING_SWEEP=${JSON.stringify(value)} is none of on, off: the sweep is off`,
          'off: stored progress pings stay in run_event',
        ]);
      } finally {
        delete process.env.ORBIT_RUN_EVENT_PING_SWEEP;
      }
    }
    assert.equal(await state(), undefined);
    assert.equal((await stored()).length, all.length);
  });

  await t.test('(6) only the process that holds the singleton lock sweeps', async () => {
    await seed();
    const other = new Client({ connectionString: url });
    await other.connect();
    const leader = new ControlPlaneLeader({ databaseUrl: url, pollMs: 20 });
    try {
      await other.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [SINGLETON_SWEEPS_LOCK]);
      leader.onModuleInit();
      const waiting = start({}, leader);
      await sleep(500);
      assert.equal(leader.leads(), false);
      assert.equal(await state(), undefined);
      assert.equal((await stored()).length, all.length);
      await other.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [SINGLETON_SWEEPS_LOCK]);
      await completed();
      assert.deepEqual(await stored(), survivors);
      await waiting.stop();
    } finally {
      await leader.onModuleDestroy();
      await other.end();
    }

    // The lock lost between two batches.
    await seed();
    let leads = true;
    const losing = start({ minPauseMs: 20 }, { leads: () => leads });
    await until('it is under way', async () => ((await state())?.next ?? 0) >= 3);
    leads = false;
    await sleep(200);
    const left = (await state())!;
    assert.equal(left.completed_at, null);
    await sleep(200);
    assert.deepEqual(await state(), left);
    await losing.stop();
  });

  await t.test('(7) a ping another transaction holds is skipped without waiting', async () => {
    await seed();
    const held = going[5].id;
    const holder = new Client({ connectionString: url });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM run_event WHERE id = $1 FOR UPDATE', [held]);
      const sweep = start();
      await completed(); // while the row is still held
      await sweep.stop();
      assert.deepEqual(sweep.log.filter((line) => line.startsWith('WARN')), [], 'no batch met a timeout');
      assert.deepEqual(await stored(), [...survivors, held].sort());
      assert.equal((await state())!.deleted, going.length - 1);
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }
  });

  await t.test('(8) a batch that fails is logged and run again', async () => {
    await seed();
    const holder = new Client({ connectionString: url });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE run_event IN SHARE MODE'); // no delete gets past it
      const sweep = start();
      await until('the batch gives up its lock wait', () => sweep.log.some((line) => line.startsWith('WARN')));
      assert.match(sweep.log.find((line) => line.startsWith('WARN'))!, /failed, and the next try goes on from the saved page:.*lock timeout/s);
      assert.equal((await state())!.next, 0);
      await holder.query('COMMIT');
      await completed();
      await sweep.stop();
      assert.deepEqual(await stored(), survivors);
      assert.deepEqual(await positions(), upTo((await state())!.end));
    } finally {
      await holder.end();
    }
  });

  await t.test('(9) the WAL counted is held to the pace', async () => {
    await seed();
    const seconds = 3;
    const fast = start();
    await completed();
    await until('it says so', () => fast.log.length === 2);
    await fast.stop();
    const walBytesPerHour = ((await state())!.wal / seconds) * 3600;

    await seed();
    const paced = start({ walBytesPerHour });
    await completed();
    await paced.stop();
    const { rows: log } = await sql.query<{ next_page: number; wal_bytes: number; ms: number }>(
      `SELECT l.next_page, l.wal_bytes, (extract(epoch FROM l.at - s.started_at) * 1000)::float8 AS ms
         FROM ping_sweep_log l, run_event_ping_sweep s ORDER BY l.n`,
    );
    let counted = 0;
    for (const entry of log) {
      const due = (counted / walBytesPerHour) * 3_600_000;
      assert.ok(entry.ms >= due - 50, `page ${entry.next_page} was done at ${entry.ms} ms, with ${counted} bytes due at ${due} ms`);
      // The batch's own WAL is counted after it, and the next batch waits for it.
      counted = entry.wal_bytes;
    }
    assert.ok(log.at(-1)!.ms > (seconds * 1000) / 2, `the paced run took ${log.at(-1)!.ms} ms`);
  });

  await t.test('(10) nothing references run_event, and its trigger leaves a DELETE alone', async () => {
    const { rows: references } = await sql.query(
      "SELECT conrelid::regclass::text AS t FROM pg_constraint WHERE contype = 'f' AND confrelid = 'run_event'::regclass",
    );
    assert.deepEqual(references, []);
    const { rows: triggers } = await sql.query<{ name: string; on_delete: boolean }>(
      "SELECT tgname AS name, (tgtype & 8) <> 0 AS on_delete FROM pg_trigger WHERE tgrelid = 'run_event'::regclass AND NOT tgisinternal",
    );
    assert.deepEqual(triggers, [{ name: 'run_event_ingestion_provenance_guard', on_delete: false }]);
  });
});
