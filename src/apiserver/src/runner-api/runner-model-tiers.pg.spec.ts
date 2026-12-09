/**
 * `model_tier_list` and `model_tier_add` over HTTP (GET and POST /runner/model-tiers,
 * docs/model-tier-table-design.md §7.1) on a real PostgreSQL: the production controller behind RunnerAuthGuard, with main.ts's pipe, interceptors and filters.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/runner-model-tiers.pg.spec.ts
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { type PrismaClient } from '@prisma/client';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminModelTiersService } from '../providers/admin-model-tiers.service';
import { RunnerAuthGuard } from './runner-auth.guard';
import { RunnerModelTiersController } from './runner-model-tiers.controller';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

test('model_tier_list reads and model_tier_add adds one row for an admin-owned session, and nothing otherwise', {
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

  const person = async (role: 'ADMIN' | 'MEMBER') => {
    const ownerId = randomUUID();
    await db.user.create({ data: { id: ownerId, email: `${ownerId}@model-tier-add.invalid`, name: role, passwordHash: 'x', role } });
    const runnerId = randomUUID();
    const token = `model-tier-add-${runnerId}`;
    await db.runner.create({
      data: {
        id: runnerId, ownerId, name: role, tokenHash: sha256(token), lastHeartbeatAt: new Date(),
        modelCatalog: {
          claude: [{ value: 'claude-opus-5-5', label: 'Opus 5.5' }],
          // fixture-2-sol has no row of its own and inherits the row this spec adds for fixture-1-sol; newthing-9
          // gets none.
          codex: [
            { value: 'fixture-1-sol', label: 'Fixture 1 Sol' }, { value: 'fixture-2-sol', label: 'Fixture 2 Sol' },
            { value: 'newthing-9', label: 'Newthing 9' },
          ],
        },
      },
    });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: role, enabled: true } });
    const session = async (scheduleRunId: string | null = null) => {
      const id = randomUUID();
      await db.session.create({
        data: {
          id, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: 'research', prompt: 'x',
          ...(scheduleRunId ? { runSource: 'SCHEDULE', scheduleRunId } : {}),
        },
      });
      return id;
    };
    return { ownerId, token, workspaceId, session };
  };
  const admin = await person('ADMIN');
  const member = await person('MEMBER');

  const scheduleId = randomUUID();
  await db.schedule.create({
    data: {
      id: scheduleId, ownerId: admin.ownerId, workspaceId: admin.workspaceId, intent: 'new models', title: 'New models',
      prompt: 'x', rule: { kind: 'DAILY', time: '07:00' }, timezone: 'Asia/Singapore', startAt: new Date(),
      accessLevel: 'CHECK_ONLY', envelopeWorkspaceId: admin.workspaceId, envelopeAccessLevel: 'CHECK_ONLY',
      envelopeRunsPerWeek: 7,
    },
  });
  const run = await db.scheduleRun.create({
    data: { scheduleId, scheduleRevision: 1, plannedAt: new Date(), trigger: 'SCHEDULED' },
  });
  const scheduled = await admin.session(run.id);
  const plain = await admin.session();
  const members = await member.session();

  @Module({
    controllers: [RunnerModelTiersController],
    providers: [AdminModelTiersService, RunnerAuthGuard, { provide: PrismaService, useValue: prisma }],
  })
  class Harness {}

  app = await NestFactory.create(Harness, { logger: ['error'], abortOnError: false });
  app.use(publicIdHeaders);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new PublicIdInterceptor());
  const httpAdapter = app.get(HttpAdapterHost).httpAdapter;
  app.useGlobalFilters(new TransientDbConflictFilter(new PublicIdExceptionFilter(httpAdapter), httpAdapter));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();

  const add = async (who: { token: string }, sessionId: string | null, body: unknown) => {
    const reply = await fetch(`${base}/api/runner/model-tiers`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${who.token}`,
        'content-type': 'application/json',
        ...(sessionId ? { 'x-orbit-session-id': uuidToBase62(sessionId) } : {}),
      },
      body: JSON.stringify(body),
    });
    const text = await reply.text();
    return { status: reply.status, text, json: (text ? JSON.parse(text) : null) as Json };
  };
  const stored = async () => (await sql.query(
    'SELECT id::text, position, name, ids, rule_keys, tiers, measured_on, added_by, added_by_id::text, source_url FROM model_tier ORDER BY position',
  )).rows;
  const list = async (who: { token: string }, sessionId: string | null) => {
    const reply = await fetch(`${base}/api/runner/model-tiers`, {
      headers: {
        authorization: `Bearer ${who.token}`,
        ...(sessionId ? { 'x-orbit-session-id': uuidToBase62(sessionId) } : {}),
      },
    });
    const text = await reply.text();
    return { status: reply.status, text, json: (text ? JSON.parse(text) : null) as Json };
  };
  // Every row version in the table: a rewrite of a row with the same values still changes its xmin.
  const versions = async () => (await sql.query('SELECT id::text, xmin::text FROM model_tier ORDER BY position')).rows;

  // This spec's own row, so that what inherits does not turn on what the migrations seed.
  await sql.query(
    `INSERT INTO model_tier (id, position, name, ids, rule_keys, tiers, added_by)
     VALUES (gen_random_uuid(), 100, 'Fixture 1 Sol', ARRAY['fixture-1-sol'], ARRAY['fixture-1-sol'], '{"S":"low"}', 'admin')`,
  );
  const before = await stored();

  // ── the read: the rows in order and what is offered now, for an admin-owned session only, writing nothing ──
  const untouched = await versions();
  for (const sessionId of [scheduled, plain]) {
    const reply = await list(admin, sessionId);
    assert.equal(reply.status, 200, reply.text);
    const { rows, onServer } = reply.json;
    assert.deepEqual(
      rows.map((row: Json) => [toUuid(row.id), row.position, row.name, row.ids, row.tiers, row.addedBy, row.sourceUrl]),
      before.map((row) => [row.id, row.position, row.name, row.ids, row.tiers, row.added_by, row.source_url]),
    );
    assert.ok(rows.every((row: Json) => 'measuredOn' in row));
    const offered = new Map<string, Json>(onServer.map((entry: Json) => [entry.model, entry]));
    const uses = (model: string) => {
      const entry = offered.get(model);
      assert.ok(entry, `${model} is not listed: ${[...offered.keys()].join(', ')}`);
      return [entry.offeredBy.map((by: Json) => by.slug), entry.row?.name ?? null, entry.inherited];
    };
    assert.deepEqual(uses('claude-opus-5-5'), [['claude'], 'Claude Opus 5.5', false]);
    assert.deepEqual(uses('fixture-2-sol'), [['codex'], 'Fixture 1 Sol', true]);
    assert.deepEqual(uses('newthing-9'), [['codex'], null, false]);
  }
  const membersList = await list(member, members);
  assert.equal(membersList.status, 403, membersList.text);
  assert.equal(membersList.json.code, 'MODEL_TIER_LIST_ADMIN_ONLY');
  assert.equal(membersList.json.rows, undefined);
  assert.equal((await list(member, plain)).status, 403);
  assert.equal((await list(admin, null)).status, 400);
  assert.deepEqual(await versions(), untouched);
  assert.deepEqual(await stored(), before);
  const model = {
    name: 'Kimi K4', ids: ['kimi-k4', 'kimi-code/k4'], tiers: { L: 'high', XL: 'max' },
    sourceUrl: 'https://moonshot.example/kimi-k4',
  };

  // ── refusals write nothing ──
  const refused = await add(member, members, model);
  assert.equal(refused.status, 403, refused.text);
  assert.equal(refused.json.code, 'MODEL_TIER_ADD_ADMIN_ONLY');
  // The member's runner naming the admin's session, and a call with no session.
  assert.equal((await add(member, plain, model)).status, 403);
  assert.equal((await add(admin, null, model)).status, 400);
  const taken = await add(admin, scheduled, { ...model, ids: ['kimi-k4', 'opencode/claude-opus-5.5'] });
  assert.equal(taken.status, 409, taken.text);
  assert.match(taken.json.message, /"opencode\/claude-opus-5\.5" is already in "Claude Opus 5\.5"/);
  for (const bad of [
    { ...model, sourceUrl: undefined }, { ...model, sourceUrl: 'a blog post' }, { ...model, ids: [] },
    { ...model, tiers: {} }, { ...model, tiers: { L: 'huge' } },
  ]) {
    const reply = await add(admin, scheduled, bad);
    assert.equal(reply.status, 400, `${JSON.stringify(bad)}: ${reply.text}`);
  }
  assert.deepEqual(await stored(), before);

  // ── a scheduled run adds one row at the end; position and measuredOn are not the caller's to say ──
  const added = await add(admin, scheduled, { ...model, position: 1, measuredOn: '2026-12-01', addedBy: 'initial' });
  assert.equal(added.status, 201, added.text);
  assert.equal(added.json.addedBy, 'schedule');
  assert.equal(added.json.sourceUrl, model.sourceUrl);
  let rows = await stored();
  assert.deepEqual(rows.slice(0, -1), before);
  assert.deepEqual(rows.at(-1), {
    id: toUuid(added.json.id), position: before.at(-1)!.position + 1, name: 'Kimi K4', ids: model.ids,
    rule_keys: ['kimi-k4', 'k4'], tiers: model.tiers, measured_on: null, added_by: 'schedule', added_by_id: scheduleId,
    source_url: model.sourceUrl,
  });

  // A session that serves no schedule is recorded by itself.
  const second = await add(admin, plain, { ...model, name: 'Kimi K5', ids: ['kimi-k5'] });
  assert.equal(second.status, 201, second.text);
  rows = await stored();
  assert.equal(rows.length, before.length + 2);
  assert.equal(rows.at(-1)!.added_by_id, plain);

  // The row just added is refused again, by name.
  const again = await add(admin, plain, model);
  assert.equal(again.status, 409, again.text);
  assert.match(again.json.message, /already in "Kimi K4"/);
});
