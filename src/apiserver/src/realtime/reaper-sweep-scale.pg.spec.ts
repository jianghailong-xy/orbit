import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, SessionDispatchOrigin } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import { heldFilter } from '../common/session-release';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { QueueService } from '../queue/queue.service';
import { RunnerPresenceService } from '../runners/runner-presence';
import { SessionsService } from '../sessions/sessions.service';
import { WORD_SELECT, wordOf } from '../test-support/session-word';
import { taskBoundSession } from '../test-support/task-bound-session';
import { RUNNER_LIVENESS } from './lost-runner-work';
import type { RealtimeService } from './realtime.service';
import { RUNNER_REAP_AFTER_MS, ReaperService } from './reaper.service';

/**
 * The reaper's sweep at the size of the 2026-11-30 runner-link load test (20,000 owners, 30,000 runners, 75,000 held
 * sessions), where every sweep failed with Prisma's P2029, "The query parameter limit supported by your database is
 * exceeded", and so reaped nothing:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/realtime/reaper-sweep-scale.pg.spec.ts
 *
 * The statement that crosses the limit is the presence of the held sessions' runners (`assignedRunner: { select:
 * RUNNER_LIVENESS }`): Prisma splits the session -> task, session -> runner and runner -> managed runner loads into
 * statements of 32,766 values, but loads `runner_presence` in one statement binding every distinct assigned runner plus
 * one. So the sweep fails from 32,766 distinct runners holding a session, whatever the number of sessions: 30,001 bind
 * 30,003 values and pass, 34,001 fail. The cell here is 34,000 runners, the load test's 30,000 plus the margin that
 * crosses the line (the staging database also held the runners and sessions of earlier runs); SWEEP_SCALE_RUNNERS changes it.
 *
 * Seeded with bulk inserts, as loadgen-seed.sh seeds the load test: the runners heard from just now, 80,000 held
 * CONVERSATION sessions spread over them, 35,000 of those bound to a task of their own (more distinct tasks than one
 * statement may bind), and one runner more, silent for six minutes, whose in-flight run is on a task that does not
 * auto-run. One sweep, with the cell read for a mass disconnection as production reads it (RunnerPresenceService): it
 * completes, no statement it sends binds more than a page's worth of values, and the silent runner's run — one runner
 * of 34,001, no mass disconnection — is finalized `runner offline`.
 *
 * Before the sweep, the session read the sweep made in one statement is made again with one relation at a time, to name
 * the statement that crosses the limit (printed; not asserted, since those reads are not the sweep's any more).
 *
 * jit is off for the database, as production has it (pg-spec timings otherwise measure the JIT compiler).
 */
const URL = process.env.COORDINATOR_PG_URL;
const OWNERS = 20_000;
const RUNNERS = Number(process.env.SWEEP_SCALE_RUNNERS ?? 34_000);
const SESSIONS = 80_000;
const TASK_BOUND = 35_000;
/**
 * The most values one statement of the sweep may bind: a page of 5,000 held sessions (reaper.service.ts SWEEP_PAGE), whose
 * managed-runner load binds an owner and a runner id for each runner of it. Well under the 32,766 Prisma allows (P2029).
 */
const SWEEP_BIND_BOUND = 10_002;

test('a sweep over 80,000 held sessions on 34,000 runners completes and reaps the run of the one runner gone silent',
  { skip: !URL, timeout: 540_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL });
    await sql.connect();
    t.after(() => sql.end());
    await verifyCoordinatorPgIdentity(sql);
    await sql.query(`DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET jit = off', current_database()); END $$`);

    const db = new PrismaClient({ adapter: new PrismaPg(URL!), log: [{ emit: 'event', level: 'query' }] });
    t.after(() => db.$disconnect());
    let statements: Array<{ query: string; binds: number; distinct: number; ms: number }> | null = null;
    db.$on('query', (event) => {
      const values = JSON.parse(event.params) as unknown[];
      statements?.push({ query: event.query, binds: values.length, distinct: new Set(values.map(String)).size, ms: event.duration });
    });
    const prisma = db as unknown as PrismaService;

    // ── the cell, as loadgen-seed.sh seeds it ─────────────────────────────────────────────────────────────────────────
    const seededAt = Date.now();
    const RUN = randomUUID().slice(0, 8);
    await sql.query('BEGIN');
    await sql.query(`
      CREATE TEMP TABLE scale_owner ON COMMIT DROP AS
        SELECT n, gen_random_uuid() AS id FROM generate_series(0, $1::int - 1) n`, [OWNERS]);
    await sql.query(`
      INSERT INTO "user" (id, email, name)
        SELECT id, format('sweep-scale-%s-%s@sweep-scale.invalid', $1::text, n), format('Sweep scale owner %s', n) FROM scale_owner`,
    [RUN]);
    await sql.query(`
      CREATE TEMP TABLE scale_runner ON COMMIT DROP AS
        SELECT n, gen_random_uuid() AS id, gen_random_uuid() AS workspace_id, n % $2::int AS owner_n
          FROM generate_series(0, $1::int - 1) n`, [RUNNERS, OWNERS]);
    await sql.query(`
      INSERT INTO runner (id, name, owner_id, token_hash, status, max_concurrent, last_heartbeat_at)
        SELECT r.id, format('sweep-scale-%s', r.n), o.id, md5(r.id::text), 'ONLINE', 2, now()
          FROM scale_runner r JOIN scale_owner o ON o.n = r.owner_n`);
    await sql.query(`
      INSERT INTO workspace (id, name, owner_id, runner_id, work_dir)
        SELECT r.workspace_id, format('sweep scale %s', r.n), o.id, r.id, '/repo'
          FROM scale_runner r JOIN scale_owner o ON o.n = r.owner_n`);
    // Session k on runner k % RUNNERS (so every runner has two or three), the first TASK_BOUND each on a task of its own.
    await sql.query(`
      CREATE TEMP TABLE scale_session ON COMMIT DROP AS
        SELECT k, gen_random_uuid() AS id, CASE WHEN k < $3::int THEN gen_random_uuid() END AS task_id, k % $2::int AS runner_n
          FROM generate_series(0, $1::int - 1) k`, [SESSIONS, RUNNERS, TASK_BOUND]);
    await sql.query(`
      INSERT INTO task (id, owner_id, title, creator_type, creator_id, completion_criterion, status, provider, updated_at)
        SELECT s.task_id, o.id, 'Sweep scale task', 'USER', o.id, 'OWNER_CONFIRMED', 'IN_PROGRESS', 'claude', now()
          FROM scale_session s JOIN scale_runner r ON r.n = s.runner_n JOIN scale_owner o ON o.n = r.owner_n
         WHERE s.task_id IS NOT NULL`);
    // Held and idle: parked, as the load test's open sessions are.
    await sql.query(`
      INSERT INTO session (id, title, prompt, owner_id, creator_id, updated_at, workspace_id, assigned_runner_id, engine,
                           provider, runtime_session_id, last_turn_at, turn_state, task_id, starts_task_work)
        SELECT s.id, 'Sweep scale session', 'sweep scale', o.id, o.id, now(), r.workspace_id, r.id, 'claude',
               'claude', gen_random_uuid()::text, now(), NULL, s.task_id, s.task_id IS NOT NULL
          FROM scale_session s JOIN scale_runner r ON r.n = s.runner_n JOIN scale_owner o ON o.n = r.owner_n`);
    await sql.query('COMMIT');

    // The one runner gone silent: last heard six minutes ago, past the five-minute reap line, its run in flight on a task
    // that does not auto-run (so the reap finalizes it and arms its retry, rather than keeping it through the silence).
    const ownerId = randomUUID();
    await db.user.create({ data: { id: ownerId, email: `sweep-scale-silent-${RUN}@sweep-scale.invalid`, name: 'silent' } });
    const silentRunner = await db.runner.create({
      data: {
        ownerId, name: 'silent', tokenHash: `silent-${randomUUID()}`, status: 'ONLINE', maxConcurrent: 2,
        lastHeartbeatAt: new Date(Date.now() - RUNNER_REAP_AFTER_MS - 60_000),
      },
    });
    const workspace = await db.workspace.create({ data: { ownerId, runnerId: silentRunner.id, name: 'silent', enabled: true } });
    const silent = await db.session.create({
      data: {
        ownerId, creatorId: ownerId, workspaceId: workspace.id, assignedRunnerId: silentRunner.id, title: 'silent run',
        prompt: 'work', provider: 'claude', providerBuiltin: true, engine: 'claude', turnState: 'IN_FLIGHT',
        runtimeSessionId: randomUUID(), dispatchOrigin: SessionDispatchOrigin.USER,
        startedAt: new Date(Date.now() - 20 * 60_000), runClaimedAt: new Date(Date.now() - 20 * 60_000),
        lastTurnAt: new Date(Date.now() - 20 * 60_000),
        ...(await taskBoundSession(db, ownerId, 'a run whose runner went silent')),
      },
      select: { id: true },
    });
    await sql.query('ANALYZE "user"; ANALYZE runner; ANALYZE workspace; ANALYZE task; ANALYZE session');
    const held = await db.session.count({ where: { ...heldFilter(), sessionKind: 'CONVERSATION' } });
    assert.ok(held >= SESSIONS + 1, `${held} held sessions`);
    t.diagnostic(`seeded ${OWNERS} owners, ${RUNNERS + 1} runners, ${held} held sessions (${TASK_BOUND + 1} on a task) in ${Date.now() - seededAt} ms`);

    // ── which statement of the old single read crosses the limit ─────────────────────────────────────────────────────
    const where = { ...heldFilter(), sessionKind: 'CONVERSATION' };
    const reads = {
      'sessions alone': { id: true },
      'sessions + task': { id: true, task: { select: { status: true, autoRunWhenReady: true } } },
      'sessions + assignedRunner (its own columns)': { id: true, assignedRunner: { select: { status: true, lastHeartbeatAt: true } } },
      'sessions + assignedRunner (RUNNER_LIVENESS: presence, managedRunner)': { id: true, assignedRunner: { select: RUNNER_LIVENESS } },
    } as const;
    for (const [name, select] of Object.entries(reads)) {
      statements = [];
      let outcome = 'read';
      try {
        await db.session.findMany({ where, select });
      } catch (e) {
        outcome = `FAILED: ${(e as { code?: string }).code ?? ''} ${(e as Error).message.split('\n').pop()}`;
      }
      const sent = statements.map((s) => `${s.binds} binds (${s.distinct} distinct): ${s.query.slice(0, 220)}`).join('\n    ');
      t.diagnostic(`${name}: ${outcome}\n    ${sent}`);
    }
    statements = null;

    // ── the sweep ────────────────────────────────────────────────────────────────────────────────────────────────────
    // Every runner but the silent one beats again now: seeding took a while, and a fleet that fell silent while it did
    // would read as a mass disconnection, which holds the very reap this spec looks for.
    await sql.query(`UPDATE runner SET last_heartbeat_at = now() WHERE id <> $1`, [silentRunner.id]);
    const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
    const sessions = new SessionsService(prisma, { notifySessionQueued: () => undefined } as unknown as QueueService, realtime);
    const reaper = new ReaperService(
      prisma, realtime, undefined, new RunnerPresenceService(prisma), undefined, undefined, { get: () => sessions } as never,
    );
    const said: string[] = [];
    const log = (reaper as unknown as { log: Record<string, (m: string) => void> }).log;
    for (const level of ['log', 'warn', 'error'] as const) {
      const original = log[level]!.bind(log);
      log[level] = (m: string) => { said.push(`${level}: ${m}`); original(m); };
    }
    statements = [];
    const startedAt = Date.now();
    await (reaper as unknown as { sweep(): Promise<void> }).sweep();
    const tookMs = Date.now() - startedAt;
    const sent = statements;
    statements = null;
    const widest = sent.reduce((most, s) => (s.binds > most.binds ? s : most), { query: '', binds: 0, distinct: 0, ms: 0 });
    t.diagnostic(`the sweep took ${tookMs} ms over ${sent.length} statements; the widest bound ${widest.binds} values: ${widest.query.slice(0, 160)}`);
    const byKind = new Map<string, { n: number; binds: number; ms: number }>();
    for (const s of sent) {
      const kind = s.query.replace(/\$\d+(,\$\d+)*/g, '$n').slice(0, 120);
      const k = byKind.get(kind) ?? { n: 0, binds: 0, ms: 0 };
      byKind.set(kind, { n: k.n + 1, binds: k.binds + s.binds, ms: k.ms + s.ms });
    }
    t.diagnostic(`the sweep's statements, by kind (count, values bound, ms in the database):\n${[...byKind]
      .sort(([, a], [, b]) => b.ms - a.ms).map(([kind, k]) => `${k.n}x ${k.binds} binds ${k.ms} ms: ${kind}`).join('\n')}`);
    t.diagnostic(`the reaper said:\n${said.join('\n')}`);

    assert.ok(widest.binds <= SWEEP_BIND_BOUND, `no statement binds more than ${SWEEP_BIND_BOUND} values: ${widest.binds}`);
    assert.deepEqual(said.filter((line) => line.startsWith('error:')), [], 'nothing in the sweep failed');
    assert.ok(!said.some((line) => line.includes('mass disconnection') || line.includes('not reaping')),
      'one runner silent among 34,001 is no mass disconnection, and nothing held the reap');

    const reaped = await db.session.findUniqueOrThrow({ where: { id: silent.id }, select: { ...WORD_SELECT, error: true, retryAt: true } });
    assert.deepEqual({ status: wordOf(reaped), error: reaped.error }, { status: RunStatus.FAILED, error: 'runner offline' },
      'the silent runner\'s run is finalized runner offline');
    assert.ok(reaped.retryAt, 'its retry is armed, as for a task that does not auto-run');
    assert.equal(await db.session.count({ where: { ...heldFilter(), sessionKind: 'CONVERSATION' } }), held - 1,
      'nothing else was released');
  });
