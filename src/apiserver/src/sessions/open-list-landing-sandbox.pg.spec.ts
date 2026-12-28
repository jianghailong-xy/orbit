import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ManagedSandboxState, type PrismaClient } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { SANDBOX_ON_ITS_WAY_STATES } from '../common/session-working';
import { SANDBOX_AT_REST } from '../managed-runners/sandbox-queue';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { LIVE_CANDIDATE_STATES } from '../projects/in-flight-job-states';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionTagsService } from '../session-tags/session-tags.service';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import { readOpenListVersion } from './open-list-version';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

/**
 * Migration 2473: the Open list's version moves when a landing candidate starts or stops waiting on the owner, and when
 * a session's sandbox enters or leaves the queue, though nothing but `project_landing_candidate` or `managed_sandbox` is
 * written. Each case makes that one write, asks PostgreSQL which tables the transaction wrote, and then reads the change
 * through the three doors that answer from the version: the plain Open list, its `since=` delta and
 * `GET /sessions/listing`. The writes that change nothing a row shows leave the version where it was.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/open-list-landing-sandbox.pg.spec.ts
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const MIGRATION = path.resolve(__dirname, '../../prisma/migrations/2473_open_list_landing_and_sandbox/migration.sql');

BigInt.prototype.toJSON = function () { return this.toString(); };

interface Harness { app: INestApplication; base: string; sql: Client; db: PrismaClient; bearers: Map<string, string>; /** List rows built so far. */ built: () => number }
let harness: Promise<Harness> | undefined;

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const db = prismaClientFor(URL!);
    const prisma = db as unknown as PrismaService;
    const bearers = new Map<string, string>();
    const sessions = new SessionsService(prisma, {} as never,
      new RealtimeService(prisma, { scheduleBadgeSync: () => undefined } as never));
    let built = 0;
    const builder = sessions as unknown as { listRows: (...args: unknown[]) => Promise<unknown[]> };
    const listRows = builder.listRows.bind(sessions);
    builder.listRows = async (...args) => {
      const rows = await listRows(...args);
      built += rows.length;
      return rows;
    };

    @Module({
      controllers: [SessionsController],
      providers: [
        { provide: SessionsService, useValue: sessions },
        { provide: PrismaService, useValue: db },
        { provide: RealtimeService, useValue: {} },
        { provide: SessionTagsService, useValue: {} },
        { provide: MergeReceiptService, useValue: {} },
        { provide: AutoRetryService, useValue: {} },
        JwtAuthGuard,
        Reflector,
        {
          provide: JwtService,
          useValue: {
            verifyAsync: async (token: string) => {
              const sub = bearers.get(token);
              if (!sub) throw new Error('not a bearer this run issued');
              return { sub, email: `${sub}@open-list-ls.invalid` };
            },
          },
        },
      ],
    })
    class OpenListModule {}

    const app = await NestFactory.create(OpenListModule, { logger: false, abortOnError: false });
    app.setGlobalPrefix('api');
    app.useGlobalInterceptors(new PublicIdInterceptor());
    await app.listen(0, '127.0.0.1');
    return { app, base: await app.getUrl(), sql, db, bearers, built: () => built };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const h = await harness;
  await h.app.close();
  await h.db.$disconnect();
  await h.sql.end();
});

/** An account with one workspace holding a parked conversation, and one that coordinates a project with a repository. */
async function seed() {
  const h = await boot();
  const { db } = h;
  const ownerId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@open-list-ls.invalid`, name: 'olls', passwordHash: 'x' } });
  const bearer = `bearer-${ownerId}`;
  h.bearers.set(bearer, ownerId);
  const runnerId = randomUUID();
  await db.runner.create({
    data: { id: runnerId, ownerId, name: 'olls', tokenHash: runnerId, status: 'ONLINE', capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date() },
  });
  const workspaceId = (await db.workspace.create({ data: { ownerId, runnerId, name: `olls ${ownerId}`, enabled: true } })).id;
  const session = async (title: string, extra: { openedBy?: 'POLICY_GATE' } = {}) => (await db.session.create({
    data: { ownerId, creatorId: ownerId, workspaceId, title, prompt: 'p', turnState: null, dispatchOrigin: 'USER', ...extra },
  })).id;
  const parked = await session('parked');
  const coordinator = await session('coordinator');
  const projectId = (await db.project.create({ data: { ownerId, title: 'olls project' } })).id;
  await db.project.update({ where: { id: projectId }, data: { coordinatorSessionId: coordinator } });
  const codebaseId = (await db.projectCodebase.create({
    data: {
      ownerId, projectId, canonicalRepoUrl: `https://github.com/example/olls-${projectId}`,
      upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main', refAuthority: 'REMOTE',
    },
  })).id;
  /** A raw INSERT, so a case can put a row in any state and make the insert itself the write under test. */
  const candidateSql = (id: string, state: string, holder: 'COORDINATOR' | 'OWNER' | null = null) => `
    INSERT INTO project_landing_candidate (id, project_id, owner_id, codebase_id, landing_id, serial_key, policy_revision, upstream_ref,
      source_task_ids, state, owner_review_holder, queued_to_land_at, queued_by, gate_verdict, created_at)
    VALUES ('${id}', '${projectId}', '${ownerId}', '${codebaseId}', '${randomUUID()}', 'olls-${projectId}#refs/heads/main', 1, 'refs/heads/main',
      ARRAY['${randomUUID()}']::uuid[], '${state}', ${holder === null ? 'NULL' : `'${holder}'`}, now(), 'OWNER', 'PASS', now())`;
  const sandboxSql = (id: string, state: string, sessionId: string | null = parked) => `
    INSERT INTO managed_sandbox (id, account_id, runs_for_session_id, deployment_id, image_ref, pvc_name, cpu, memory_mib, disk_gib, state)
    VALUES ('${id}', '${ownerId}', ${sessionId === null ? 'NULL' : `'${sessionId}'`}, 'olls', 'ubuntu:24.04', 'pvc-${id}', 1, 1024, 10, '${state}')`;
  const get = async (route: string, etag?: string) => {
    const response = await fetch(`${h.base}/api${route}`, {
      headers: { authorization: `Bearer ${bearer}`, ...(etag ? { 'if-none-match': etag } : {}) },
    });
    const text = await response.text();
    assert.ok(response.status === 200 || response.status === 304, `${route}: ${response.status} ${text}`);
    return { status: response.status, etag: response.headers.get('etag') ?? undefined, body: text ? JSON.parse(text) as unknown : undefined };
  };
  return { h, db, sql: h.sql, ownerId, workspaceId, parked, coordinator, projectId, session, candidateSql, sandboxSql, get };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

const PLAIN = '/sessions?view=open';
const listing = (s: Seeded) => `/sessions/listing?workspaceId=${s.workspaceId}`;

/** What a case looks at on a row: the parts of it these two tables decide. */
interface Shown { pendingApprovals: number; items: string[]; waitingOn: string | null; sandboxQueued: boolean }
type Row = { id: string; projectId?: string | null; pendingApprovals: number; ownerItems: Array<{ title: string }>; waitingOn: string | null; sandboxQueued: boolean };

/** The session's list row, wherever an answer carries it (an array of rows, a delta's upserts, a listing's entries). */
function rowOf(answer: unknown, sessionId: string): Row | undefined {
  if (answer === null || typeof answer !== 'object') return undefined;
  if ((answer as Row).id === uuidToBase62(sessionId) && 'pendingApprovals' in answer) return answer as Row;
  for (const value of Object.values(answer)) {
    const found = rowOf(value, sessionId);
    if (found) return found;
  }
  return undefined;
}
function shown(answer: unknown, sessionId: string, label: string): Shown {
  const row = rowOf(answer, sessionId);
  assert.ok(row, `${label}: the row is not in the answer`);
  return { pendingApprovals: row.pendingApprovals, items: row.ownerItems.map((item) => item.title), waitingOn: row.waitingOn, sandboxQueued: row.sandboxQueued };
}

/** How many rows this connection's transaction wrote to each table. PostgreSQL adds the counts of the transactions
 *  before it that it has not reported yet, so a reader compares two of these. */
async function rowsWritten(sql: Client): Promise<Map<string, string>> {
  const { rows } = await sql.query<{ relname: string; n: string }>(
    'SELECT relname, (n_tup_ins + n_tup_upd + n_tup_del)::text AS n FROM pg_stat_xact_user_tables');
  return new Map(rows.map((row) => [row.relname, row.n]));
}
const grew = (before: Map<string, string>, now: Map<string, string>) =>
  [...now].filter(([table, n]) => (before.get(table) ?? '0') !== n).map(([table]) => table).sort();

/** Runs `statement` alone in a transaction, and returns the tables it wrote besides the counters. */
async function writtenBy(s: Seeded, statement: string): Promise<string[]> {
  await s.sql.query('BEGIN');
  try {
    const before = await rowsWritten(s.sql);
    const { rowCount } = await s.sql.query(statement);
    assert.equal(rowCount, 1, `wrote ${rowCount} rows: ${statement}`);
    const tables = grew(before, await rowsWritten(s.sql)).filter((table) => table !== 'open_list_epoch');
    await s.sql.query('COMMIT');
    return tables;
  } catch (error) {
    await s.sql.query('ROLLBACK');
    throw error;
  }
}

/** Makes one write of `table` and shows it moves the version and reaches `sessionId`'s row on the next read of each door. */
async function reaches(s: Seeded, label: string, table: string, sessionId: string, statement: string, before: Partial<Shown>, now: Partial<Shown>) {
  const pick = (all: Shown, keys: Partial<Shown>) => Object.fromEntries(Object.keys(keys).map((key) => [key, all[key as keyof Shown]]));
  const plain = await s.get(PLAIN);
  const page = await s.get(listing(s));
  const { cursor } = (await s.get(`${PLAIN}&since=`)).body as { cursor: string };
  assert.deepEqual(pick(shown(plain.body, sessionId, label), before), before, `${label}: the row before the write`);
  assert.equal((await s.get(PLAIN, plain.etag)).status, 304, `${label}: an unchanged list is a 304`);
  assert.equal((await s.get(listing(s), page.etag)).status, 304, `${label}: an unchanged listing is a 304`);
  const version = await readOpenListVersion(s.db as never, s.ownerId);

  assert.deepEqual(await writtenBy(s, statement), [table], `${label}: the tables written`);

  assert.notEqual(await readOpenListVersion(s.db as never, s.ownerId), version, `${label}: the version stood still`);
  const list = await s.get(PLAIN, plain.etag);
  assert.equal(list.status, 200, `${label}: the Open list answered 304 over a changed row`);
  assert.deepEqual(pick(shown(list.body, sessionId, label), now), now, `${label}: the row in the Open list`);
  // A whole build answers with a delta too, so it is the rows built that show the read found the one that moved.
  const built = s.h.built();
  const delta = (await s.get(`${PLAIN}&since=${encodeURIComponent(cursor)}`)).body as { full: boolean; upserts: Row[]; removedIds: string[] };
  assert.equal(delta.full, false, `${label}: the since= read was a whole list`);
  assert.equal(s.h.built() - built, 1, `${label}: the rows the since= read built`);
  assert.deepEqual(delta.upserts.map((row) => row.id), [uuidToBase62(sessionId)], `${label}: the rows the since= read sent`);
  assert.deepEqual(pick(shown(delta.upserts, sessionId, label), now), now, `${label}: the row in the since= read`);
  const next = await s.get(listing(s), page.etag);
  assert.equal(next.status, 200, `${label}: the listing answered 304 over a changed row`);
  assert.deepEqual(pick(shown(next.body, sessionId, label), now), now, `${label}: the row in the listing`);
}

/** Makes one write and shows it changes neither the list nor its version. */
async function stands(s: Seeded, label: string, statement: string) {
  const list = JSON.stringify((await s.get(PLAIN)).body);
  const version = await readOpenListVersion(s.db as never, s.ownerId);
  await writtenBy(s, statement);
  assert.equal(await readOpenListVersion(s.db as never, s.ownerId), version, `${label}: moved the version`);
  assert.equal(JSON.stringify((await s.get(PLAIN)).body), list, `${label}: changed the list, so the version should have moved`);
}

const WAITING: Partial<Shown> = { pendingApprovals: 1, items: ['Approve landing into main (1 task)'], waitingOn: 'PERSON' };
const QUIET: Partial<Shown> = { pendingApprovals: 0, items: [], waitingOn: null };

test('a landing candidate starting to wait on the owner, and stopping, moves the version and reaches its row', { skip }, async () => {
  const s = await seed();
  const table = 'project_landing_candidate';
  const id = randomUUID();
  await s.sql.query(s.candidateSql(id, 'QUEUED_TO_LAND'));
  // What promoteQueueHead writes when the authority a queued candidate lands on no longer holds.
  await reaches(s, 'promotion hands it to the owner', table, s.coordinator,
    `UPDATE ${table} SET state = 'AWAITING_OWNER', queued_by = NULL WHERE id = '${id}'`, QUIET, WAITING);
  // What approve writes while another landing holds the line.
  await reaches(s, 'approved behind another landing', table, s.coordinator,
    `UPDATE ${table} SET state = 'QUEUED_TO_LAND', queued_to_land_at = now(), queued_by = 'OWNER', approved_at = now() WHERE id = '${id}'`, WAITING, QUIET);
  await s.sql.query(`UPDATE ${table} SET state = 'AWAITING_OWNER', owner_review_holder = 'COORDINATOR' WHERE id = '${id}'`);
  // What surfaceOwnerReviewsDue writes when a coordinator-held review becomes the owner's.
  await reaches(s, 'the coordinator\'s hold ends', table, s.coordinator,
    `UPDATE ${table} SET owner_review_holder = 'OWNER', owner_review_escalate_at = NULL WHERE id = '${id}'`, QUIET, WAITING);
  await reaches(s, 'declined', table, s.coordinator,
    `UPDATE ${table} SET state = 'DECLINED', settled_at = now() WHERE id = '${id}'`, WAITING, QUIET);
  const second = randomUUID();
  await reaches(s, 'inserted waiting', table, s.coordinator, s.candidateSql(second, 'AWAITING_OWNER'), QUIET, WAITING);
  await reaches(s, 'deleted', table, s.coordinator, `DELETE FROM ${table} WHERE id = '${second}'`, WAITING, QUIET);
});

test('a session\'s sandbox entering and leaving the queue moves the version and reaches its row', { skip }, async () => {
  const s = await seed();
  const table = 'managed_sandbox';
  const id = randomUUID();
  const move = (to: string, of = id) => `UPDATE ${table} SET state = '${to}' WHERE id = '${of}'`;
  await s.sql.query(s.sandboxSql(id, 'PROVISIONING'));
  await reaches(s, 'refused for room', table, s.parked,
    `UPDATE ${table} SET state = 'QUEUED', queued_from = 'PROVISIONING', queued_at = now(), queue_cause = 'BEHIND' WHERE id = '${id}'`,
    { sandboxQueued: false, waitingOn: 'WAKE' }, { sandboxQueued: true, waitingOn: 'WAKE' });
  await reaches(s, 'given room', table, s.parked, move('PROVISIONING'), { sandboxQueued: true }, { sandboxQueued: false });
  // The row also reads a sandbox that has not started yet as what will wake it (SANDBOX_ON_ITS_WAY).
  await reaches(s, 'started', table, s.parked, move('RUNNING'), { waitingOn: 'WAKE' }, { waitingOn: null });
  const second = randomUUID();
  await s.sql.query(s.sandboxSql(second, 'QUEUED'));
  await reaches(s, 'the running one stopped, the queued one is all it has', table, s.parked, move('STOPPED'),
    { sandboxQueued: false }, { sandboxQueued: true });
  await reaches(s, 'cancelled in the queue', table, s.parked, move('CANCELLED', second),
    { sandboxQueued: true, waitingOn: 'WAKE' }, { sandboxQueued: false, waitingOn: null });
  const third = randomUUID();
  await reaches(s, 'created queued', table, s.parked, s.sandboxSql(third, 'QUEUED'),
    { sandboxQueued: false, waitingOn: null }, { sandboxQueued: true, waitingOn: 'WAKE' });
  await reaches(s, 'deleted', table, s.parked, `DELETE FROM ${table} WHERE id = '${third}'`,
    { sandboxQueued: true, waitingOn: 'WAKE' }, { sandboxQueued: false, waitingOn: null });
});

test('writes of a landing candidate that no row shows leave the version alone', { skip }, async () => {
  const s = await seed();
  const id = randomUUID();
  const set = (what: string) => `UPDATE project_landing_candidate SET ${what} WHERE id = '${id}'`;
  await s.sql.query(s.candidateSql(id, 'PREPARING'));
  await stands(s, 'prepared', set(`state = 'PLANNING', candidate_commit_sha = repeat('c', 40), candidate_tree_sha = repeat('d', 40)`));
  // A Policy Gate's own session is in no list the version answers for.
  const gate = await s.session('policy gate', { openedBy: 'POLICY_GATE' });
  await stands(s, 'its Policy Gate opened', set(`policy_session_id = '${gate}'`));
  await stands(s, 'verifying', set(`state = 'VERIFYING', plan_amend_count = 1, policy_retry_count = 1`));
  await stands(s, 'judging', set(`state = 'JUDGING', catch_up_attempt = 1, non_clean_catch_up_count = 1`));
  await stands(s, 'held by the coordinator', set(`state = 'AWAITING_OWNER', owner_review_holder = 'COORDINATOR', gate_verdict = 'NEEDS_OWNER'`));
  await stands(s, 'the coordinator\'s window renewed', set(`owner_review_escalate_at = now() + interval '1 hour'`));
  await stands(s, 'queued', set(`state = 'QUEUED_TO_LAND', owner_review_holder = NULL, gate_verdict = 'PASS'`));
  await stands(s, 'landing', set(`state = 'LANDING'`));
  await s.sql.query(set(`state = 'AWAITING_OWNER'`));
  await stands(s, 'while the owner is asked', set(`gate_summary = 'words', owner_brief = 'more words', policy_retry_count = 2`));
});

test('the routine writes of a sandbox leave the version alone', { skip }, async () => {
  const s = await seed();
  const id = randomUUID();
  const set = (what: string) => `UPDATE managed_sandbox SET ${what} WHERE id = '${id}'`;
  await s.sql.query(s.sandboxSql(id, 'RESOLVING'));
  for (const state of ['PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'WAKING']) {
    await stands(s, `on its way: ${state}`, set(`state = '${state}', state_deadline_at = clock_timestamp()`));
  }
  await s.sql.query(set(`state = 'RUNNING'`));
  // Every 30 s while a client is attached or a mount is held (sandbox-exec-records.ts, sandbox-mount-records.ts).
  await stands(s, 'an exec or mount beat', set(`last_exec_at = clock_timestamp()`));
  // Once a minute from the sweep (sandbox-sweep.ts, through SandboxLifecycle.note).
  await stands(s, 'the sweep\'s note', set(`last_active_at = clock_timestamp(), disk_used_bytes = 123456, disk_measured_at = clock_timestamp()`));
  await stands(s, 'the network probe', set(`network_breach_at = clock_timestamp(), failure = 'words'`));
  await stands(s, 'its time extended', set(`stops_at = clock_timestamp() + interval '1 hour', ttl_minutes = 180`));
  await stands(s, 'stopping', set(`state = 'STOPPING', stop_reason = 'IDLE'`));
  await s.sql.query(set(`state = 'STOPPED'`));
  await stands(s, 'its reservation released', set(`reserved_cpu = 0, reserved_pods = 0, reserved_disk_gib = 0`));
  await stands(s, 'purged', set(`state = 'PURGED', purged_at = clock_timestamp()`));
  await s.sql.query(set(`state = 'QUEUED'`));
  // Each refused try of a queue pass, every 30 s or sooner (sandbox-lifecycle.ts).
  await stands(s, 'refused again', set(`queue_cause = 'BEHIND', queue_empty_refused_at = clock_timestamp(), queued_ms = 30000`));
  const own = randomUUID();
  await stands(s, 'a sandbox for the owner\'s own terminal', s.sandboxSql(own, 'QUEUED', null));
  await stands(s, 'and its leaving the queue', `UPDATE managed_sandbox SET state = 'RUNNING' WHERE id = '${own}'`);
});

/** The account's counters added up, on the case's own connection. */
async function total(s: Seeded): Promise<number> {
  const { rows } = await s.sql.query<{ n: number }>(`SELECT COALESCE(sum(epoch), 0)::int AS n FROM open_list_epoch WHERE owner_id = $1`, [s.ownerId]);
  return rows[0].n;
}

/**
 * The functions spell the states out, which SQL cannot import: every move between two of them bumps exactly when the
 * sets the readers use tell the two apart. A state added to one side and not the other is red here.
 */
test('the states the triggers tell apart are the ones the readers do', { skip }, async () => {
  const s = await seed();
  const sandboxClass = (state: string) => (SANDBOX_AT_REST as string[]).includes(state) ? 'rest'
    : state === 'QUEUED' ? 'queued' : (SANDBOX_ON_ITS_WAY_STATES as readonly string[]).includes(state) ? 'coming' : 'up';
  const candidateClass = ([state, holder]: readonly [string, 'COORDINATOR' | null]) => !(LIVE_CANDIDATE_STATES as readonly string[]).includes(state) ? 'settled'
    : state === 'AWAITING_OWNER' && holder !== 'COORDINATOR' ? 'owner' : 'live';
  const wrong: string[] = [];
  await s.sql.query('BEGIN');
  try {
    const pair = async (label: string, insert: string, update: string, expected: boolean) => {
      await s.sql.query('SAVEPOINT pair');
      await s.sql.query(insert);
      const before = await total(s);
      await s.sql.query(update);
      const by = await total(s) - before;
      if (by !== (expected ? 1 : 0)) wrong.push(`${label}: moved by ${by}`);
      await s.sql.query('ROLLBACK TO SAVEPOINT pair');
    };
    const states = Object.values(ManagedSandboxState);
    for (const from of states) for (const to of states) {
      const id = randomUUID();
      await pair(`sandbox ${from} -> ${to}`, s.sandboxSql(id, from), `UPDATE managed_sandbox SET state = '${to}' WHERE id = '${id}'`,
        sandboxClass(from) !== sandboxClass(to));
    }
    const { rows } = await s.sql.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'project_landing_candidate_state_chk'`);
    const all = [...rows[0].def.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]);
    assert.ok(all.length > LIVE_CANDIDATE_STATES.length && LIVE_CANDIDATE_STATES.every((state) => all.includes(state)), 'the states of a candidate');
    const held = all.flatMap((state) => [[state, null], [state, 'COORDINATOR']] as const);
    // A settled candidate is never written again (project_landing_candidate_terminal_guard).
    for (const from of held.filter(([state]) => (LIVE_CANDIDATE_STATES as readonly string[]).includes(state))) for (const to of held) {
      const id = randomUUID();
      await pair(`candidate ${from} -> ${to}`, s.candidateSql(id, from[0], from[1]),
        `UPDATE project_landing_candidate SET state = '${to[0]}', owner_review_holder = ${to[1] === null ? 'NULL' : `'${to[1]}'`} WHERE id = '${id}'`,
        candidateClass(from) !== candidateClass(to));
    }
  } finally {
    await s.sql.query('ROLLBACK');
  }
  assert.deepEqual(wrong, []);
});

/** Everything of the schema but functions and triggers, as one text. */
const SCHEMA = `
  SELECT md5(string_agg(line, E'\\n' ORDER BY line)) AS schema FROM (
    SELECT c.relname || '/' || c.relkind::text || '/' || a.attname || '/' || format_type(a.atttypid, a.atttypmod) || a.attnotnull AS line
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT conrelid::regclass || '/' || conname || '/' || pg_get_constraintdef(oid) FROM pg_constraint
    UNION ALL SELECT enumtypid::regtype || '/' || enumlabel FROM pg_enum) lines`;
const OBJECTS = `
  SELECT 'function ' || p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
  UNION ALL SELECT 'trigger ' || tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1`;

test('the migration only adds its triggers and functions, and writes no row', { skip }, async () => {
  const s = await seed();
  await s.sql.query(s.candidateSql(randomUUID(), 'AWAITING_OWNER'));
  await s.sql.query(s.sandboxSql(randomUUID(), 'QUEUED'));
  const migration = readFileSync(MIGRATION, 'utf8');
  const triggers = [...migration.matchAll(/CREATE TRIGGER "?(\w+)"? AFTER \w+ ON "?(\w+)"?/g)].map(([, name, on]) => ({ name, on }));
  const functions = [...migration.matchAll(/CREATE FUNCTION (\w+)\(/g)].map(([, name]) => name);
  assert.deepEqual([triggers.length, functions.length], [6, 3]);
  const read = async (sql: string) => (await s.sql.query<Record<string, string>>(sql)).rows;
  await s.sql.query('BEGIN');
  try {
    // The database as the migration before this one left it, as far as this one's objects go.
    for (const { name, on } of triggers) await s.sql.query(`DROP TRIGGER ${name} ON ${on}`);
    for (const name of [...functions].reverse()) await s.sql.query(`DROP FUNCTION ${name}`);
    const [schema, objects] = [await read(SCHEMA), (await read(OBJECTS)).map((row) => row.name)];
    const written = await rowsWritten(s.sql);
    await s.sql.query(migration);
    assert.deepEqual(grew(written, await rowsWritten(s.sql)), [], 'rows written');
    assert.deepEqual(await read(SCHEMA), schema, 'a table, column, constraint or enum changed');
    const added = (await read(OBJECTS)).map((row) => row.name).filter((name) => !objects.includes(name));
    assert.deepEqual(added.sort(), [...functions.map((name) => `function ${name}`), ...triggers.map(({ name }) => `trigger ${name}`)].sort());
  } finally {
    await s.sql.query('ROLLBACK');
  }
});
