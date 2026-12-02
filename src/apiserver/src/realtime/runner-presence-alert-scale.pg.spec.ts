import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import type { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RunnerPresenceService } from '../runners/runner-presence';
import type { RealtimeService } from './realtime.service';
import { RUNNER_REAP_AFTER_MS, ReaperService } from './reaper.service';

/**
 * The reaper's runner presence alert (ReaperService.alertRunnerPresence) at the size of the 2026-12-01 GCP cell load test,
 * where with 36,000 runners all heard from recently it failed on every tick with Prisma's P2029, "The query parameter
 * limit supported by your database is exceeded", and so pushed no runner offline or back online:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/realtime/runner-presence-alert-scale.pg.spec.ts
 *
 * The read that crossed the limit was every live runner of the cell with its `presence` relation, which Prisma loads in
 * one statement binding every parent runner id; the silence was then judged in JavaScript. What this holds it to:
 *
 *   (1) on a few hundred runners, the statements alertRunnerPresence reads runners with return only the runners it acts
 *       on — the silent ones and the alerted one that is back — never the live fleet around them (EXPLAIN ANALYZE of each
 *       statement it sent, rerun with the values it bound);
 *   (2) on 40,000 runners beating now plus a handful silent past RUNNER_REAP_AFTER_MS and one alerted earlier and beating
 *       again, it completes, no statement binds more than a few values, it pushes exactly the silent runners offline,
 *       once each, and the returned one back online; a second run pushes nothing.
 *
 * Seeded with bulk inserts, as loadgen-seed.sh seeds the load test. jit is off for the database, as production has it.
 */
const URL = process.env.COORDINATOR_PG_URL;
const RUNNERS = Number(process.env.PRESENCE_ALERT_SCALE_RUNNERS ?? 40_000);
const SMALL_RUNNERS = 300;
const SILENT = 5;
/** The most values one statement of the alert may bind: a handful of instants, a page cursor and a limit. */
const ALERT_BIND_BOUND = 16;

test('the runner presence alert over 40,000 live runners reads only the silent ones and pushes exactly them',
  { skip: !URL, timeout: 540_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL });
    await sql.connect();
    t.after(() => sql.end());
    await verifyCoordinatorPgIdentity(sql);
    await sql.query(`DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET jit = off', current_database()); END $$`);

    const db = new PrismaClient({ adapter: new PrismaPg(URL!), log: [{ emit: 'event', level: 'query' }] });
    t.after(() => db.$disconnect());
    let statements: Array<{ query: string; params: unknown[] }> | null = null;
    db.$on('query', (event) => statements?.push({ query: event.query, params: JSON.parse(event.params) as unknown[] }));
    const prisma = db as unknown as PrismaService;

    const sent: string[] = [];
    const push = {
      notifyRunnerPresence: async (runnerId: string, presence: string) => { sent.push(`${presence}:${runnerId}`); },
    } as unknown as PushService;
    const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
    const reaperOf = () => new ReaperService(prisma, realtime, undefined, new RunnerPresenceService(prisma), undefined, push);

    const RUN = randomUUID().slice(0, 8);
    const ownerId = randomUUID();
    await sql.query(`INSERT INTO "user" (id, email, name) VALUES ($1, $2, 'presence alert scale')`,
      [ownerId, `presence-alert-scale-${RUN}@presence-alert.invalid`]);
    let seeded = 0;
    /** `count` more runners of the owner, beating `agoMs` ago in both records, alerted at `alertedAt` if given. */
    async function runners(count: number, agoMs: number, alertedAt: Date | null = null): Promise<string[]> {
      const from = seeded;
      seeded += count;
      const { rows } = await sql.query<{ id: string }>(`
        WITH made AS (
          INSERT INTO runner (id, name, owner_id, token_hash, status, max_concurrent, last_heartbeat_at, offline_alerted_at)
            SELECT gen_random_uuid(), format('presence-alert-scale-%s-%s', $1::text, n), $2::uuid, md5(random()::text), 'ONLINE', 2,
                   (now() AT TIME ZONE 'UTC') - $3::int * interval '1 millisecond', $4::timestamp
              FROM generate_series($5::int, $6::int - 1) n
          RETURNING id, last_heartbeat_at
        ), beat AS (
          INSERT INTO runner_presence (runner_id, last_beat_at, link_state) SELECT id, last_heartbeat_at, 'LINK' FROM made
        )
        SELECT id FROM made`, [RUN, ownerId, agoMs, alertedAt?.toISOString() ?? null, from, from + count]);
      return rows.map((r) => r.id);
    }
    const SILENT_AGO = RUNNER_REAP_AFTER_MS + 60_000;
    const alertedLongAgo = new Date(Date.now() - 30 * 60_000);

    // ── (1) a few hundred runners: what the reads return ─────────────────────────────────────────────────────────────
    await t.test('(1) the reads return the silent runners and the one back, not the live fleet', async () => {
      await runners(SMALL_RUNNERS, 0);
      const silent = await runners(3, SILENT_AGO);
      const [back] = await runners(1, 0, alertedLongAgo);
      await sql.query('ANALYZE runner; ANALYZE runner_presence');

      statements = [];
      await reaperOf().alertRunnerPresence();
      const reads = statements.filter((s) => /^\s*SELECT/i.test(s.query) && s.query.includes('offline_alerted_at'));
      statements = null;
      assert.deepEqual(new Set(sent), new Set([...silent.map((id) => `offline:${id}`), `online:${back}`]));
      assert.ok(reads.length > 0, 'alertRunnerPresence read the runners');
      // Read again as they stood before the alert wrote: the silent ones not alerted, the one back still alerted.
      await sql.query(`UPDATE runner SET offline_alerted_at = NULL WHERE id = ANY($1::uuid[])`, [silent]);
      await sql.query(`UPDATE runner SET offline_alerted_at = $2::timestamp WHERE id = $1::uuid`, [back, alertedLongAgo.toISOString()]);
      let returned = 0;
      for (const read of reads) {
        const { rows } = await sql.query<{ 'QUERY PLAN': Array<{ Plan: { 'Actual Rows': number } }> }>(
          `EXPLAIN (ANALYZE, FORMAT JSON) ${read.query}`, read.params);
        const plan = rows[0]!['QUERY PLAN'][0]!.Plan;
        t.diagnostic(`${plan['Actual Rows']} rows: ${read.query.replace(/\s+/g, ' ').slice(0, 240)}`);
        returned += plan['Actual Rows'];
      }
      assert.equal(returned, silent.length + 1,
        `the reads return the ${silent.length} silent runners and the one back, of ${SMALL_RUNNERS + silent.length + 1}: never the live fleet`);
      await reaperOf().alertRunnerPresence();
      sent.length = 0;
    });

    // ── (2) the load test's cell ─────────────────────────────────────────────────────────────────────────────────────
    await t.test(`(2) ${RUNNERS} runners beating, ${SILENT} silent, one back: completes and pushes exactly those`, async () => {
      const seededAt = Date.now();
      await runners(RUNNERS - seeded, 0);
      const silent = await runners(SILENT, SILENT_AGO);
      const [back] = await runners(1, 0, alertedLongAgo);
      await sql.query('ANALYZE runner; ANALYZE runner_presence');
      // Every live runner beats again now: seeding took a while.
      await sql.query(`
        UPDATE runner_presence p SET last_beat_at = now() AT TIME ZONE 'UTC'
          FROM runner r WHERE r.id = p.runner_id AND r.owner_id = $1 AND p.last_beat_at > (now() AT TIME ZONE 'UTC') - interval '5 minutes'`,
      [ownerId]);
      const { rows: [live] } = await sql.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM runner_presence p JOIN runner r ON r.id = p.runner_id
          WHERE r.owner_id = $1 AND p.last_beat_at > (now() AT TIME ZONE 'UTC') - interval '1 minute'`, [ownerId]);
      assert.ok(live!.n >= RUNNERS, `${live!.n} runners heard from in the last minute`);
      t.diagnostic(`seeded ${seeded} runners (${live!.n} beating now) in ${Date.now() - seededAt} ms`);

      statements = [];
      const startedAt = Date.now();
      await reaperOf().alertRunnerPresence();
      const tookMs = Date.now() - startedAt;
      const widest = statements.reduce((most, s) => Math.max(most, s.params.length), 0);
      t.diagnostic(`alertRunnerPresence took ${tookMs} ms over ${statements.length} statements, the widest binding ${widest} values`);
      statements = null;

      assert.ok(widest <= ALERT_BIND_BOUND, `no statement binds more than ${ALERT_BIND_BOUND} values: ${widest}`);
      assert.deepEqual([...sent].sort(), [...silent.map((id) => `offline:${id}`), `online:${back}`].sort(),
        'exactly the silent runners pushed offline, once each, and the one back pushed online');
      const alerted = await db.runner.findMany({ where: { ownerId, offlineAlertedAt: { not: null } }, select: { id: true } });
      // The three of (1) stay alerted: still silent.
      assert.equal(alerted.length, SILENT + 3, 'offline_alerted_at records the silent ones and nobody else');
      assert.ok(silent.every((id) => alerted.some((r) => r.id === id)));

      sent.length = 0;
      await reaperOf().alertRunnerPresence();
      assert.deepEqual(sent, [], 'a second run pushes nothing');
    });
  });
