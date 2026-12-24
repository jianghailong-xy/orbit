/**
 * The adaptive tiers' adjustment state and its Admin API (docs/model-tier-adaptive-design.md §7.2 to §7.4, §7.6, §8)
 * on a real PostgreSQL: what migration 2198 leaves, and the production controller behind JwtAuthGuard, AdminRoleGuard
 * and PatForbidden undoing, locking, unlocking and putting back rows, reading their history and setting the three
 * switches, in the process that also routes. The daily job does not move a tier yet, so each automatic change is written
 * here by SQL exactly as the job will write it (the row and its event), from "another process".
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/admin-model-tiers-adaptive.pg.spec.ts
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { type PrismaClient } from '@prisma/client';
import {
  type ModelTierAdaptiveState, type ModelTierEvent, type ModelTiersResponse, type ModelTierTableRow, toUuid, uuidToBase62,
} from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { sha256 } from '../common/crypto.util';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { planSubagentRoute, subagentTierView } from '../runner-api/subagent-route';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { AdminModelTiersController } from './admin-model-tiers.controller';
import { AdminModelTiersService } from './admin-model-tiers.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const MIGRATION = path.resolve(__dirname, '../../prisma/migrations/2198_model_tier_adjustment_state/migration.sql');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

test('migration 2198 adds the adjustment state: the columns, the history and the switches, all on', {
  skip, concurrency: 1, timeout: 120_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  t.after(() => sql.end().catch(() => undefined));

  const shape = async (table: string) => (await sql.query<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
    `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`, [table],
  )).rows.map((c) => [c.column_name, c.data_type, c.is_nullable, c.column_default]);
  const constraints = async (table: string) => (await sql.query<{ conname: string; convalidated: boolean }>(
    `SELECT conname, convalidated FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY conname`, [table],
  )).rows;
  const indexes = async (table: string) => (await sql.query<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = $1 ORDER BY indexname`, [table],
  )).rows.map((r) => r.indexdef);
  const everything = async () => ({
    tier: await shape('model_tier'), tierChecks: await constraints('model_tier'),
    event: await shape('model_tier_event'), eventChecks: await constraints('model_tier_event'), eventIndexes: await indexes('model_tier_event'),
    state: await shape('model_tier_adaptive_state'), stateChecks: await constraints('model_tier_adaptive_state'),
    switches: (await sql.query('SELECT * FROM model_tier_adaptive_state')).rows,
    rows: (await sql.query('SELECT * FROM model_tier ORDER BY position')).rows,
  });

  const stamp = 'timestamp with time zone';
  const before = await everything();
  // The eight new columns, after the eleven of 2143: one constant default, the rest nullable with none.
  assert.deepEqual(before.tier.slice(11), [
    ['auto_locked', 'boolean', 'NO', 'false'],
    ['base_tiers', 'jsonb', 'YES', null],
    ['adjustment_event_id', 'uuid', 'YES', null],
    ['benched_at', stamp, 'YES', null],
    ['evidence_since', stamp, 'YES', null],
    ['trial_tier', 'text', 'YES', null],
    ['trial_started_at', stamp, 'YES', null],
    ['standing', 'jsonb', 'YES', null],
  ]);
  // Every CHECK is valid, the three new ones among them; no foreign key anywhere.
  assert.deepEqual(before.tierChecks.map((c) => [c.conname, c.convalidated]), [
    ['model_tier_added_by_chk', true], ['model_tier_base_tiers_chk', true], ['model_tier_pkey', true],
    ['model_tier_rule_keys_chk', true], ['model_tier_standing_chk', true], ['model_tier_tiers_chk', true],
    ['model_tier_trial_chk', true],
  ]);
  assert.deepEqual(before.event, [
    ['id', 'uuid', 'NO', null],
    ['row_id', 'uuid', 'NO', null],
    ['row_name', 'text', 'NO', null],
    ['kind', 'text', 'NO', null],
    ['tier', 'text', 'YES', null],
    ['tiers_before', 'jsonb', 'NO', null],
    ['tiers_after', 'jsonb', 'NO', null],
    ['evidence', 'jsonb', 'YES', null],
    ['actor_id', 'uuid', 'YES', null],
    ['undone_at', stamp, 'YES', null],
    ['undone_by_id', 'uuid', 'YES', null],
    ['created_at', stamp, 'NO', 'CURRENT_TIMESTAMP'],
  ]);
  assert.deepEqual(before.eventChecks.map((c) => c.conname), [
    'model_tier_event_kind_chk', 'model_tier_event_pkey', 'model_tier_event_tier_chk', 'model_tier_event_tiers_chk',
  ]);
  assert.equal(before.eventIndexes.length, 2);
  assert.match(before.eventIndexes[1], /model_tier_event_row_id_created_at_idx ON .*model_tier_event USING btree \(row_id, created_at\)/);
  assert.deepEqual(before.state, [
    ['id', 'smallint', 'NO', '1'],
    ['enabled', 'boolean', 'NO', 'true'],
    ['tier_trials', 'boolean', 'NO', 'true'],
    ['exploration', 'boolean', 'NO', 'true'],
    ['last_evaluated_at', stamp, 'YES', null],
    ['rule_version', 'integer', 'YES', null],
    ['eligible_first_runs', 'jsonb', 'YES', null],
    ['updated_by_id', 'uuid', 'YES', null],
    ['updated_at', stamp, 'NO', 'CURRENT_TIMESTAMP'],
  ]);
  assert.deepEqual(before.stateChecks.map((c) => c.conname), ['model_tier_adaptive_state_one_row_chk', 'model_tier_adaptive_state_pkey']);

  // The three switches are ON from the migration: no observe phase (§2 e).
  assert.equal(before.switches.length, 1);
  const [state] = before.switches;
  assert.deepEqual(
    [state.id, state.enabled, state.tier_trials, state.exploration, state.last_evaluated_at, state.rule_version, state.eligible_first_runs, state.updated_by_id],
    [1, true, true, true, null, null, null, null]);
  // No seeded row is rewritten into a state: nothing is locked, adjusted, benched or on trial.
  assert.equal(before.rows.length, 19);
  for (const row of before.rows) {
    assert.deepEqual(
      [row.auto_locked, row.base_tiers, row.adjustment_event_id, row.benched_at, row.evidence_since, row.trial_tier, row.trial_started_at, row.standing],
      [false, null, null, null, null, null, null, null], row.name);
  }

  // What the database itself holds to.
  const first = before.rows[0].id;
  const event = (fields: string, values: string) => sql.query(
    `INSERT INTO model_tier_event (id, row_id, row_name, tiers_before, tiers_after, ${fields})
     VALUES (gen_random_uuid(), '${first}', 'x', '{}', '{}', ${values})`);
  await assert.rejects(event('kind', `'RETIRE'`), /model_tier_event_kind_chk/);
  await assert.rejects(event('kind, tier', `'PROMOTE', 'XXL'`), /model_tier_event_tier_chk/);
  await assert.rejects(sql.query(
    `INSERT INTO model_tier_event (id, row_id, row_name, kind, tiers_before, tiers_after)
     VALUES (gen_random_uuid(), '${first}', 'x', 'LOCK', '[]', '{}')`), /model_tier_event_tiers_chk/);
  await assert.rejects(sql.query(`INSERT INTO model_tier_adaptive_state (id) VALUES (2)`), /model_tier_adaptive_state_one_row_chk/);
  await assert.rejects(sql.query(`UPDATE model_tier SET trial_tier = 'L' WHERE id = '${first}'`), /model_tier_trial_chk/);
  await assert.rejects(sql.query(`UPDATE model_tier SET trial_tier = 'XXL', trial_started_at = now() WHERE id = '${first}'`), /model_tier_trial_chk/);
  await assert.rejects(sql.query(`UPDATE model_tier SET base_tiers = '[]' WHERE id = '${first}'`), /model_tier_base_tiers_chk/);
  await assert.rejects(sql.query(`UPDATE model_tier SET standing = '"worse"' WHERE id = '${first}'`), /model_tier_standing_chk/);
  // A history entry needs no row of the table: it outlives one.
  await sql.query(
    `INSERT INTO model_tier_event (id, row_id, row_name, kind, tiers_before, tiers_after)
     VALUES (gen_random_uuid(), gen_random_uuid(), 'A row since deleted', 'LOCK', '{"S": "low"}', '{"S": "low"}')`);

  // A second run changes nothing: not the shape, not a switch someone turned off, not a row.
  await sql.query(`UPDATE model_tier_adaptive_state SET tier_trials = false`);
  await sql.query(`UPDATE model_tier SET auto_locked = true WHERE id = '${first}'`);
  const held = await everything();
  await sql.query(readFileSync(MIGRATION, 'utf8'));
  assert.deepEqual(await everything(), held);
  assert.equal(held.switches[0].tier_trials, false);
});

test('admins undo, lock, unlock and put back rows, read their history and set the switches; others are refused', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  let app: INestApplication | undefined;
  t.after(async () => {
    await app?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  // The first test left its marks on this database: start from the seeded state.
  await sql.query(`UPDATE model_tier SET auto_locked = false`);
  await sql.query(`UPDATE model_tier_adaptive_state SET tier_trials = true`);
  await sql.query(`DELETE FROM model_tier_event`);

  // ── an admin with a runner, a workspace and a key of their own; and a member ─────────────────
  const person = async (role: 'ADMIN' | 'MEMBER', name: string) => {
    const id = randomUUID();
    const email = `${role.toLowerCase()}-${id}@model-tiers.invalid`;
    await db.user.create({ data: { id, email, name, passwordHash: 'x', role } });
    return { id, email };
  };
  const admin = await person('ADMIN', 'Alex');
  const member = await person('MEMBER', 'Sam');
  const runnerId = randomUUID();
  await db.runner.create({
    data: {
      id: runnerId, ownerId: admin.id, name: 'the admin machine', tokenHash: sha256(`model-tiers-${runnerId}`),
      status: 'ONLINE', lastHeartbeatAt: new Date(),
      engines: [{ engine: 'antigravity', installed: true, auth: 'yes' }, { engine: 'claude', installed: true, auth: 'yes' }],
      // Antigravity's catalogue is tiered by the model tier table: what the routing checks below decide on.
      modelCatalog: { antigravity: [{ value: 'fixture-s', label: 'Fixture S' }] },
    },
  });
  const workspaceId = randomUUID();
  await db.workspace.create({ data: { id: workspaceId, ownerId: admin.id, runnerId, name: 'tiers', enabled: true } });
  // A metered key with a model list of its own, which runs on Claude Code.
  await db.modelProvider.create({
    data: {
      slug: 'house-key', label: 'House key', runtime: 'claude', baseUrl: 'https://llm.house.invalid', apiKeyEnc: 'x',
      models: [{ value: 'fixture-key', label: 'Fixture Key' }],
      ownerId: admin.id, position: 1,
    },
  });
  // Only Antigravity's sign-in and the key can be routed onto.
  await db.user.update({
    where: { id: admin.id },
    data: { preferences: { subagentBlockedProviders: ['claude', 'codex', 'kimi', 'opencode', 'dsh', 'cursor'] } },
  });

  const jwt = new JwtService({ secret: `model-tiers-${randomUUID()}` });
  const pats = new PatService(prisma);
  const adminLogin = await jwt.signAsync({ sub: admin.id, email: admin.email });
  const memberLogin = await jwt.signAsync({ sub: member.id, email: member.email });
  const adminPat = (await pats.issue(admin.id, { name: 'every scope', scopes: [...PAT_SCOPES], expiresInDays: 90, createdVia: 'WEB' })).token;

  @Module({
    controllers: [AdminModelTiersController],
    providers: [
      AdminModelTiersService,
      AdminRoleGuard,
      JwtAuthGuard,
      Reflector,
      { provide: PrismaService, useValue: prisma },
      { provide: JwtService, useValue: jwt },
      { provide: PatService, useValue: pats },
    ],
  })
  class ModelTiersHarness {}

  app = await NestFactory.create(ModelTiersHarness, { logger: ['error'], abortOnError: false });
  app.use(publicIdHeaders);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new PublicIdInterceptor());
  const httpAdapter = app.get(HttpAdapterHost).httpAdapter;
  app.useGlobalFilters(new TransientDbConflictFilter(new PublicIdExceptionFilter(httpAdapter), httpAdapter));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();

  const call = async (bearer: string, method: string, path = '', body?: unknown) => {
    const reply = await fetch(`${base}/api/admin/model-tiers${path}`, {
      method,
      headers: { authorization: `Bearer ${bearer}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await reply.text();
    return { status: reply.status, text, json: (text ? JSON.parse(text) : null) as Json };
  };
  const asAdmin = (method: string, path = '', body?: unknown) => call(adminLogin, method, path, body);
  /** GET, which also reads this process's copy of the table again: what a write by "another process" needs here. */
  const listed = async (): Promise<ModelTiersResponse> => {
    const reply = await asAdmin('GET');
    assert.equal(reply.status, 200, reply.text);
    return reply.json;
  };
  const rowOf = async (id: string): Promise<ModelTierTableRow> => (await listed()).rows.find((row) => toUuid(row.id) === id)!;
  const stored = async (id: string) => (await sql.query('SELECT * FROM model_tier WHERE id = $1', [id])).rows[0];
  const events = async (id: string) => (await sql.query('SELECT * FROM model_tier_event WHERE row_id = $1 ORDER BY created_at, id', [id])).rows;
  const history = async (id: string): Promise<ModelTierEvent[]> => {
    const reply = await asAdmin('GET', `/${uuidToBase62(id)}/history`);
    assert.equal(reply.status, 200, reply.text);
    return reply.json;
  };
  const act = (id: string, action: 'undo' | 'lock' | 'unlock' | 'put-back', bearer = adminLogin) =>
    call(bearer, 'POST', `/${uuidToBase62(id)}/${action}`);
  /** A row of this spec's own, added through the API. */
  const add = async (name: string, model: string, tiers: Record<string, string>) => {
    const reply = await asAdmin('POST', '', { name, ids: [model], tiers });
    assert.equal(reply.status, 201, reply.text);
    return toUuid(reply.json.id as string);
  };
  /** An automatic change as the daily job will write it, in one transaction: the event, then the row. */
  const jobWrites = async (
    id: string, kind: 'PROMOTE' | 'DEMOTE' | 'BENCH', tier: string, after: Record<string, string>,
    evidence: Record<string, unknown> = { passes: 27, samples: 32 },
  ) => {
    const eventId = randomUUID();
    const row = await stored(id);
    await sql.query('BEGIN');
    await sql.query(
      `INSERT INTO model_tier_event (id, row_id, row_name, kind, tier, tiers_before, tiers_after, evidence)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [eventId, id, row.name, kind, tier, row.tiers, after, evidence]);
    await sql.query(
      `UPDATE model_tier SET tiers = $2, base_tiers = COALESCE(base_tiers, $3), adjustment_event_id = $4,
              benched_at = CASE WHEN $5 THEN now() ELSE benched_at END
        WHERE id = $1`,
      [id, after, row.tiers, eventId, kind === 'BENCH']);
    await sql.query('COMMIT');
    return eventId;
  };
  /** How a SubAgent of the admin's Antigravity session asking tier `size` is routed now, decided in this process. */
  const routed = async (size: 'S' | 'M' | 'L' | 'XL') => planSubagentRoute(prisma as never, {
    ownerId: admin.id, requestedById: admin.id, responsibleId: null, workspaceId, runnerId,
    parent: { engine: 'antigravity', provider: 'antigravity', model: 'fixture-s', effort: 'high' },
    dto: { toolUseId: `toolu_${randomUUID()}`, type: 'general', definitionSource: 'builtin', size },
  });

  // Rows of this spec's own, so that nothing turns on what the migrations seed: one that serves S only on the
  // sign-in's catalogue, one on the key's list, and one nobody offers, for the changes that are stacked.
  const small = await add('Fixture S', 'fixture-s', { S: 'low' });
  const keyed = await add('Fixture Key', 'fixture-key', { S: 'low', M: 'medium' });
  const stacked = await add('Fixture Top', 'fixture-top', { S: 'low', M: 'medium', L: 'high' });

  await t.test('GET answers each row\'s state, none set, and the three switches, all on', async () => {
    const { rows, adaptive } = await listed();
    assert.equal(rows.length, 22);
    for (const row of rows) {
      assert.deepEqual(
        [row.autoLocked, row.lock, row.baseTiers, row.adjustedBy, row.adjustment, row.canUndo, row.benchedAt, row.evidenceSince, row.trial, row.standing],
        [false, null, null, null, null, false, null, null, null, null], row.name);
    }
    assert.deepEqual(adaptive, {
      enabled: true, tierTrials: true, exploration: true, lastEvaluatedAt: null, ruleVersion: null, eligibleFirstRuns: null, exploredFromRunsADay: 2,
    } satisfies ModelTierAdaptiveState);
  });

  await t.test('a member and the admin\'s own access token are refused on every new route, and nothing is written', async () => {
    const before = await stored(small);
    const id = uuidToBase62(small);
    const doors: Array<[string, string, unknown?]> = [
      ['GET', `/${id}/history`],
      ['POST', `/${id}/undo`], ['POST', `/${id}/lock`], ['POST', `/${id}/unlock`], ['POST', `/${id}/put-back`],
      ['PATCH', '/adaptive', { enabled: false }],
    ];
    for (const [method, path, body] of doors) {
      const byMember = await call(memberLogin, method, path, body);
      assert.equal(byMember.status, 403, `${method} ${path} by a member: ${byMember.text}`);
      assert.equal(byMember.json.message, 'admin only');
      const byPat = await call(adminPat, method, path, body);
      assert.equal(byPat.status, 403, `${method} ${path} by a token: ${byPat.text}`);
      assert.deepEqual([byPat.json.code, byPat.json.reason], ['PAT_FORBIDDEN', 'ADMIN']);
    }
    assert.deepEqual(await stored(small), before);
    assert.deepEqual(await events(small), []);
    assert.equal((await sql.query('SELECT enabled FROM model_tier_adaptive_state')).rows[0].enabled, true);
    // A row that does not exist is a 404 for an admin, on each action.
    for (const action of ['undo', 'lock', 'unlock', 'put-back'] as const) {
      assert.equal((await act(randomUUID(), action)).status, 404, action);
    }
  });

  await t.test('lock sets the lock and ends an open tier trial; unlock lifts it; each writes one history entry', async () => {
    // The job had opened a trial of the row at M.
    const started = new Date('2026-12-01T00:00:00.000Z');
    await sql.query(`UPDATE model_tier SET trial_tier = 'M', trial_started_at = $2, evidence_since = $2 WHERE id = $1`, [small, started]);
    assert.deepEqual((await rowOf(small)).trial, { tier: 'M', startedAt: started.toISOString() });

    const locked = await act(small, 'lock');
    assert.equal(locked.status, 200, locked.text);
    const row: ModelTierTableRow = locked.json;
    assert.deepEqual([row.autoLocked, row.trial, row.lock?.kind, row.lock?.actorName, toUuid(row.lock!.actorId!)], [true, null, 'LOCK', 'Alex', admin.id]);
    const written = await stored(small);
    assert.deepEqual([written.auto_locked, written.trial_tier, written.trial_started_at], [true, null, null]);
    assert.equal(written.evidence_since.toISOString(), started.toISOString(), 'a lock does not restart the evidence');
    let entries = await events(small);
    assert.deepEqual(entries.map((e) => [e.kind, e.tier, e.actor_id, e.tiers_before, e.tiers_after, e.evidence]), [
      ['LOCK', null, admin.id, { S: 'low' }, { S: 'low' }, { endedTrial: { tier: 'M', startedAt: started.toISOString() } }],
    ]);
    // Locking a locked row changes nothing.
    assert.equal((await act(small, 'lock')).status, 200);
    assert.equal((await events(small)).length, 1);

    const unlocked = await act(small, 'unlock');
    assert.equal(unlocked.status, 200, unlocked.text);
    assert.deepEqual([unlocked.json.autoLocked, unlocked.json.lock], [false, null]);
    assert.equal((await stored(small)).evidence_since.toISOString(), started.toISOString(), 'it resumes with the evidence gathered meanwhile');
    assert.equal((await act(small, 'unlock')).status, 200);
    entries = await events(small);
    assert.deepEqual(entries.map((e) => [e.kind, e.actor_id, e.evidence]), [['LOCK', admin.id, entries[0].evidence], ['UNLOCK', admin.id, null]]);

    // The history, newest first, with the admin by name.
    assert.deepEqual((await history(small)).map((e) => [e.kind, e.rowName, e.actorName, toUuid(e.tierRowId), e.undoneAt]), [
      ['UNLOCK', 'Fixture S', 'Alex', small, null], ['LOCK', 'Fixture S', 'Alex', small, null],
    ]);
    await sql.query(`UPDATE model_tier SET evidence_since = NULL WHERE id = $1`, [small]);
  });

  await t.test('routing honours the bench: no candidate, with the reason; put back routes it again', async () => {
    assert.equal((await routed('S')).model, 'fixture-s');
    assert.equal((await act(small, 'put-back')).status, 409, 'a row that is not benched has nothing to put back');
    assert.deepEqual((await events(small)).map((e) => e.kind), ['LOCK', 'UNLOCK']);

    // The job benches the row (its only tier is S), leaving the cell's standing.
    const bench = await jobWrites(small, 'BENCH', 'S', { S: 'low' }, { passes: 6, samples: 21 });
    await sql.query(
      `UPDATE model_tier SET standing = $2 WHERE id = $1`,
      [small, { S: { state: 'worse', since: '2026-12-03T04:00:00.000Z', queue: null, passes: 6, samples: 21, effectivePasses: 5.6, effectiveSamples: 20.2, open: 0 } }]);
    const benched = await rowOf(small);
    assert.ok(benched.benchedAt);
    assert.deepEqual(
      [benched.adjustedBy, benched.canUndo, benched.adjustment?.kind, benched.adjustment?.actorName, benched.standing?.S?.state, benched.baseTiers],
      ['performance', true, 'BENCH', null, 'worse', { S: 'low' }]);

    const out = await routed('S');
    assert.notEqual(out.model, 'fixture-s');
    assert.deepEqual(
      out.candidates.filter((c) => c.model === 'fixture-s').map((c) => [c.provider, c.reason]),
      [['antigravity', 'Benched: below the other tier S models (6 of 21 first runs passed)']]);
    // It can still be chosen by name.
    const named = await planSubagentRoute(prisma as never, {
      ownerId: admin.id, requestedById: admin.id, responsibleId: null, workspaceId, runnerId,
      parent: { engine: 'antigravity', provider: 'antigravity', model: 'fixture-s', effort: 'high' },
      dto: { toolUseId: `toolu_${randomUUID()}`, type: 'general', definitionSource: 'builtin', model: 'fixture-s' },
    });
    assert.deepEqual([named.model, named.provider], ['fixture-s', 'antigravity']);

    const back = await act(small, 'put-back');
    assert.equal(back.status, 200, back.text);
    assert.deepEqual(
      [back.json.benchedAt, back.json.adjustedBy, back.json.adjustment, back.json.canUndo, back.json.baseTiers, back.json.tiers],
      [null, null, null, false, null, { S: 'low' }]);
    assert.ok(back.json.evidenceSince, 'the wait starts, with fresh evidence');
    const entries = await events(small);
    assert.deepEqual(entries.map((e) => [e.kind, e.actor_id, e.undone_by_id]).slice(2), [
      ['BENCH', null, admin.id], ['PUT_BACK', admin.id, null],
    ]);
    assert.ok(entries[2].undone_at);
    assert.equal(entries[2].id, bench);
    assert.equal((await routed('S')).model, 'fixture-s');
    assert.equal((await act(small, 'put-back')).status, 409);
    assert.equal((await act(small, 'undo')).status, 409, 'and nothing is left to undo');
  });

  await t.test('a bench that outlived a person\'s edit is lifted by put back, and the tiers stay theirs', async () => {
    const bench = await jobWrites(small, 'BENCH', 'S', { S: 'low' }, { passes: 5, samples: 20 });
    await listed();
    const edited = await asAdmin('PATCH', `/${uuidToBase62(small)}`, { tiers: { S: 'medium' } });
    assert.equal(edited.status, 200, edited.text);
    // The edit makes the tiers theirs: no mark and no Undo. The bench stays until an admin puts the row back.
    assert.deepEqual([edited.json.adjustedBy, edited.json.adjustment, edited.json.canUndo, edited.json.baseTiers], [null, null, false, null]);
    assert.ok(edited.json.benchedAt);
    assert.equal((await act(small, 'undo')).status, 409);
    assert.notEqual((await routed('S')).model, 'fixture-s');

    const back = await act(small, 'put-back');
    assert.equal(back.status, 200, back.text);
    assert.deepEqual([back.json.benchedAt, back.json.tiers], [null, { S: 'medium' }]);
    const entries = (await events(small)).slice(-2);
    assert.deepEqual(entries.map((e) => [e.id === bench, e.kind, Boolean(e.undone_at), e.tiers_after]), [
      [true, 'BENCH', true, { S: 'low' }], [false, 'PUT_BACK', false, { S: 'medium' }],
    ]);
    assert.equal((await routed('S')).model, 'fixture-s');
  });

  await t.test('undo restores the tiers a change replaced, once, and routing on a key\'s own list follows both ways', async () => {
    // Asked tier L. The key's model stands at its row's lowest tier, S: two tiers below, so not a candidate.
    const reason = async () => (await routed('L')).candidates.filter((c) => c.model === 'fixture-key').map((c) => c.reason);
    assert.deepEqual(await reason(), ['More than one tier below the asked tier']);
    // Asked tier M, it is one tier below, as the sign-in's model is, and the sign-in is used first.
    assert.deepEqual([(await routed('M')).model, (await routed('M')).pickLevel], ['fixture-s', 'S']);

    // The job promotes the row S, M to S, M, L. The key's list stands at S, below the base's top: nothing changes there.
    const promote = await jobWrites(keyed, 'PROMOTE', 'L', { S: 'low', M: 'medium', L: 'high' });
    let row = await rowOf(keyed);
    assert.deepEqual(
      [row.tiers, row.baseTiers, row.adjustedBy, row.canUndo, row.adjustment?.kind, row.adjustment?.tier, row.adjustment?.evidence],
      [{ S: 'low', M: 'medium', L: 'high' }, { S: 'low', M: 'medium' }, 'performance', true, 'PROMOTE', 'L', { passes: 27, samples: 32 }]);
    assert.equal(toUuid(row.adjustment!.id), promote);
    assert.deepEqual(await reason(), ['More than one tier below the asked tier']);

    // The owner had no say on the model; with the list at the base's top (a row whose base is S alone), it serves up to
    // the row's new top. Written as the job would have: base S, promoted to S, M.
    await sql.query(`UPDATE model_tier SET tiers = '{"S": "low", "M": "medium"}', base_tiers = '{"S": "low"}' WHERE id = $1`, [keyed]);
    await sql.query(`UPDATE model_tier_event SET tiers_before = '{"S": "low"}', tiers_after = '{"S": "low", "M": "medium"}', tier = 'M' WHERE id = $1`, [promote]);
    await listed();
    const atM = await routed('M');
    assert.deepEqual([atM.model, atM.provider, atM.pickLevel], ['fixture-key', 'house-key', 'M']);

    const undone = await act(keyed, 'undo');
    assert.equal(undone.status, 200, undone.text);
    row = undone.json;
    assert.deepEqual(
      [row.tiers, row.baseTiers, row.adjustedBy, row.adjustment, row.canUndo, row.trial],
      [{ S: 'low' }, null, null, null, false, null]);
    assert.ok(row.evidenceSince);
    const written = await stored(keyed);
    assert.deepEqual([written.tiers, written.base_tiers, written.adjustment_event_id], [{ S: 'low' }, null, null]);
    assert.deepEqual((await events(keyed)).map((e) => [e.kind, e.tier, e.actor_id, e.undone_by_id, e.tiers_before, e.tiers_after]), [
      ['PROMOTE', 'M', null, admin.id, { S: 'low' }, { S: 'low', M: 'medium' }],
      ['UNDO', 'M', admin.id, null, { S: 'low', M: 'medium' }, { S: 'low' }],
    ]);
    // Routing in this process follows at once: the key's model is at S again, one tier below M like the sign-in's,
    // which is used before any metered key.
    const after = await routed('M');
    assert.deepEqual([after.model, after.provider, after.pickLevel], ['fixture-s', 'antigravity', 'S']);
    assert.deepEqual(after.fallbacks.map((c) => [c.model, c.provider, c.level]), [['fixture-key', 'house-key', 'S']]);
    // One click undoes one change, once.
    const again = await act(keyed, 'undo');
    assert.equal(again.status, 409, again.text);
    assert.equal(again.json.message, '"Fixture Key" has no automatic change to undo: its tiers are as a person set them');
    assert.equal((await events(keyed)).length, 2);
    assert.deepEqual((await history(keyed)).map((e) => [e.kind, e.actorName, Boolean(e.undoneAt)]), [['UNDO', 'Alex', false], ['PROMOTE', null, true]]);
  });

  await t.test('with two changes in effect, undo reverses the newest and the earlier one stays the row\'s mark', async () => {
    // Base S, M, L. The job removes L, and three days later M.
    const first = await jobWrites(stacked, 'DEMOTE', 'L', { S: 'low', M: 'medium' }, { passes: 7, samples: 16 });
    await sql.query(`UPDATE model_tier_event SET created_at = created_at - interval '3 days' WHERE id = $1`, [first]);
    const second = await jobWrites(stacked, 'DEMOTE', 'M', { S: 'low' }, { passes: 8, samples: 17 });
    let row = await rowOf(stacked);
    assert.deepEqual([row.tiers, row.baseTiers, toUuid(row.adjustment!.id), row.canUndo], [
      { S: 'low' }, { S: 'low', M: 'medium', L: 'high' }, second, true,
    ]);

    row = (await act(stacked, 'undo')).json;
    assert.deepEqual([row.tiers, row.baseTiers, row.adjustedBy, toUuid(row.adjustment!.id), row.canUndo], [
      { S: 'low', M: 'medium' }, { S: 'low', M: 'medium', L: 'high' }, 'performance', first, true,
    ]);
    row = (await act(stacked, 'undo')).json;
    assert.deepEqual([row.tiers, row.baseTiers, row.adjustedBy, row.adjustment, row.canUndo], [
      { S: 'low', M: 'medium', L: 'high' }, null, null, null, false,
    ]);
    assert.deepEqual((await events(stacked)).map((e) => [e.kind, e.tier, Boolean(e.undone_at)]), [
      ['DEMOTE', 'L', true], ['DEMOTE', 'M', true], ['UNDO', 'M', false], ['UNDO', 'L', false],
    ]);
  });

  await t.test('a person\'s edit of the tiers or ids makes them the base; a save that changes neither does not', async () => {
    const change = await jobWrites(stacked, 'DEMOTE', 'L', { S: 'low', M: 'medium' });
    const started = new Date('2026-12-02T00:00:00.000Z');
    await sql.query(`UPDATE model_tier SET trial_tier = 'L', trial_started_at = $2, evidence_since = NULL WHERE id = $1`, [stacked, started]);
    await listed();
    const id = uuidToBase62(stacked);

    // The page saves every field of its form: a rename with the same tiers and ids is not a change of them.
    const renamed = await asAdmin('PATCH', `/${id}`, { name: 'Fixture Top 2', ids: ['fixture-top'], tiers: { M: 'medium', S: 'low' }, measuredOn: '2026-12-01' });
    assert.equal(renamed.status, 200, renamed.text);
    assert.deepEqual(
      [renamed.json.name, renamed.json.adjustedBy, renamed.json.canUndo, renamed.json.baseTiers, renamed.json.trial, renamed.json.evidenceSince],
      ['Fixture Top 2', 'performance', true, { S: 'low', M: 'medium', L: 'high' }, { tier: 'L', startedAt: started.toISOString() }, null]);

    const before = Date.now();
    const edited = await asAdmin('PATCH', `/${id}`, { tiers: { S: 'low', M: 'high' } });
    assert.equal(edited.status, 200, edited.text);
    assert.deepEqual(
      [edited.json.tiers, edited.json.adjustedBy, edited.json.adjustment, edited.json.canUndo, edited.json.baseTiers, edited.json.trial],
      [{ S: 'low', M: 'high' }, null, null, false, null, null]);
    assert.ok(Date.parse(edited.json.evidenceSince) >= before - 1000, 'the wait starts now');
    const written = await stored(stacked);
    assert.deepEqual([written.base_tiers, written.adjustment_event_id, written.trial_tier, written.trial_started_at], [null, null, null, null]);
    // The history keeps the entry, not undone; Undo is gone.
    const undo = await act(stacked, 'undo');
    assert.equal(undo.status, 409, undo.text);
    assert.deepEqual((await events(stacked)).filter((e) => e.id === change).map((e) => e.undone_at), [null]);

    // The same for the ids.
    await jobWrites(stacked, 'DEMOTE', 'M', { S: 'low' });
    await listed();
    const reided = await asAdmin('PATCH', `/${id}`, { ids: ['fixture-top', 'vendor/fixture-top'] });
    assert.equal(reided.status, 200, reided.text);
    assert.deepEqual([reided.json.adjustedBy, reided.json.baseTiers, reided.json.tiers], [null, null, { S: 'low' }]);
  });

  await t.test('undo is refused once the row\'s tiers are no longer what the change left', async () => {
    // The job's change, and then tiers written past it without the marks being cleared (no door does this).
    await jobWrites(keyed, 'PROMOTE', 'M', { S: 'low', M: 'medium' });
    await sql.query(`UPDATE model_tier SET tiers = '{"S": "low", "M": "high"}' WHERE id = $1`, [keyed]);
    const row = await rowOf(keyed);
    assert.deepEqual([row.adjustedBy, row.canUndo], ['performance', false]);
    const before = await stored(keyed);
    assert.equal((await act(keyed, 'undo')).status, 409);
    assert.deepEqual(await stored(keyed), before);
  });

  await t.test('the owner\'s Model tiers view marks a tier performance set, from the changes still standing', async () => {
    const learned = async () => {
      await listed();
      const { providers } = await subagentTierView(prisma as never, admin.id);
      const model = providers.find((provider) => provider.slug === 'house-key')!.models[0];
      return [model.levels, model.learned ?? null];
    };
    // The earlier subtests left marks: start from a row a person set, which the key's list stands at the top of.
    await sql.query(`UPDATE model_tier SET tiers = '{"S": "low"}', base_tiers = NULL, adjustment_event_id = NULL WHERE id = $1`, [keyed]);
    await sql.query(`DELETE FROM model_tier_event WHERE row_id = $1`, [keyed]);
    assert.deepEqual(await learned(), [['S'], null]);
    await jobWrites(keyed, 'PROMOTE', 'M', { S: 'low', M: 'medium' }, { rowRuns: 32, rowPasses: 27 });
    assert.deepEqual(await learned(), [['S', 'M'], [{ tier: 'M', runs: 32 }]]);
    assert.equal((await act(keyed, 'undo')).status, 200);
    assert.deepEqual(await learned(), [['S'], null]);
  });

  await t.test('a row\'s history outlives the row', async () => {
    const before = await history(small);
    assert.ok(before.length >= 6);
    assert.equal((await asAdmin('DELETE', `/${uuidToBase62(small)}`)).status, 200);
    assert.deepEqual(await history(small), before);
    assert.deepEqual(await history(randomUUID()), []);
  });

  await t.test('PATCH adaptive sets the switches named and leaves the others; GET answers them', async () => {
    const off = await asAdmin('PATCH', '/adaptive', { tierTrials: false });
    assert.equal(off.status, 200, off.text);
    assert.deepEqual(off.json, { enabled: true, tierTrials: false, exploration: true, lastEvaluatedAt: null, ruleVersion: null, eligibleFirstRuns: null, exploredFromRunsADay: 2 });
    const main = await asAdmin('PATCH', '/adaptive', { enabled: false, exploration: false });
    assert.deepEqual([main.json.enabled, main.json.tierTrials, main.json.exploration], [false, false, false]);
    const state = (await sql.query('SELECT * FROM model_tier_adaptive_state')).rows;
    assert.deepEqual(state.map((s) => [s.id, s.enabled, s.tier_trials, s.exploration, s.updated_by_id]), [[1, false, false, false, admin.id]]);

    // What the job wrote at its last evaluation is answered beside them.
    const at = new Date('2026-12-03T05:00:00.000Z');
    await sql.query(
      `UPDATE model_tier_adaptive_state SET last_evaluated_at = $1, rule_version = 1, eligible_first_runs = $2`,
      [at, { S: 8.3, M: 30.8, L: 26.9, XL: 1.2 }]);
    const on = await asAdmin('PATCH', '/adaptive', { enabled: true });
    assert.deepEqual(on.json, {
      enabled: true, tierTrials: false, exploration: false, lastEvaluatedAt: at.toISOString(), ruleVersion: 1,
      eligibleFirstRuns: { S: 8.3, M: 30.8, L: 26.9, XL: 1.2 }, exploredFromRunsADay: 2,
    });
    assert.deepEqual((await listed()).adaptive, on.json);

    // No switch named, or a value that is not a boolean: refused, nothing written.
    for (const body of [{}, { enabled: 'yes' }, { tierTrials: 1 }, { exploration: null, other: true }]) {
      const refused = await asAdmin('PATCH', '/adaptive', body);
      assert.equal(refused.status, 400, `${JSON.stringify(body)}: ${refused.text}`);
    }
    assert.deepEqual((await listed()).adaptive, on.json);

    // Without its row (a database the migration's seed was removed from) every switch reads on, and a save writes it.
    await sql.query('DELETE FROM model_tier_adaptive_state');
    assert.deepEqual((await listed()).adaptive, {
      enabled: true, tierTrials: true, exploration: true, lastEvaluatedAt: null, ruleVersion: null, eligibleFirstRuns: null, exploredFromRunsADay: 2,
    });
    assert.equal((await asAdmin('PATCH', '/adaptive', { exploration: false })).json.exploration, false);
    assert.equal((await sql.query('SELECT count(*)::int AS n FROM model_tier_adaptive_state')).rows[0].n, 1);
  });
});
