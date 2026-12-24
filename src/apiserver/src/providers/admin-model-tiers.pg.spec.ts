/**
 * Admin → Model tiers over HTTP (docs/model-tier-table-design.md §7.1) on a real PostgreSQL: the production controller
 * behind JwtAuthGuard, AdminRoleGuard and PatForbidden, with main.ts's pipe, interceptors and filters, in the process
 * that also routes — so a routing decision taken after a write reads what that write left.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/admin-model-tiers.pg.spec.ts
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { type PrismaClient } from '@prisma/client';
import { type ModelTierOffered, type ModelTierTableRow, toUuid, uuidToBase62 } from '@orbit/shared';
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
import { planSubagentRoute } from '../runner-api/subagent-route';
import { type ModelTierDb, ModelTierTable, REREAD_MS } from '../tasks/model-tier-table';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { AdminModelTiersController } from './admin-model-tiers.controller';
import { AdminModelTiersService } from './admin-model-tiers.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

test('admins list, add, edit, delete and reorder the model tier table; others are refused', {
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

  // ── an admin with a runner, a workspace and a key of their own; and a member ─────────────────
  const person = async (role: 'ADMIN' | 'MEMBER') => {
    const id = randomUUID();
    const email = `${role.toLowerCase()}-${id}@model-tiers.invalid`;
    await db.user.create({ data: { id, email, name: role, passwordHash: 'x', role } });
    return { id, email };
  };
  const admin = await person('ADMIN');
  const member = await person('MEMBER');
  const runnerId = randomUUID();
  await db.runner.create({
    data: {
      id: runnerId, ownerId: admin.id, name: 'the admin machine', tokenHash: sha256(`model-tiers-${runnerId}`),
      lastHeartbeatAt: new Date(),
      engines: [{ engine: 'antigravity', installed: true, auth: 'yes' }],
      modelCatalog: {
        claude: [{ value: 'claude-opus-5-5', label: 'Opus 5.5' }],
        // fixture-1-sol is the row the GET check adds for itself, and fixture-2-sol its later version.
        codex: [
          { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
          { value: 'fixture-1-sol', label: 'Fixture 1 Sol' }, { value: 'fixture-2-sol', label: 'Fixture 2 Sol' },
        ],
        // Antigravity's catalogue is tiered by the model tier table: what the routing checks below decide on.
        antigravity: [
          { value: 'gemini-4-argon', label: 'Gemini 4 Argon' },
          { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
          { value: 'newthing-9', label: 'Newthing 9' },
        ],
      },
    },
  });
  // A runner heard from longer ago: its catalogue is not what is offered now.
  const staleId = randomUUID();
  await db.runner.create({
    data: {
      id: staleId, ownerId: admin.id, name: 'an old machine', tokenHash: sha256(`model-tiers-${staleId}`),
      lastHeartbeatAt: new Date(Date.now() - 86_400_000),
      modelCatalog: { claude: [{ value: 'claude-of-yesterday', label: 'Yesterday' }] },
    },
  });
  const workspaceId = randomUUID();
  await db.workspace.create({ data: { id: workspaceId, ownerId: admin.id, runnerId, name: 'tiers', enabled: true } });
  await db.modelProvider.create({
    data: {
      slug: 'house-key', label: 'House key', runtime: 'claude', baseUrl: 'https://llm.house.invalid', apiKeyEnc: 'x',
      models: [{ value: 'kimi-code/k3', label: 'K3' }, { value: 'qwen-coder', label: 'Qwen Coder' }],
      ownerId: admin.id, position: 1,
    },
  });

  const jwt = new JwtService({ secret: `model-tiers-${randomUUID()}` });
  const pats = new PatService(prisma);
  const adminLogin = await jwt.signAsync({ sub: admin.id, email: admin.email });
  const memberLogin = await jwt.signAsync({ sub: member.id, email: member.email });
  // The admin's own token with every scope: still not a browser login.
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
  const listed = async (): Promise<{ rows: ModelTierTableRow[]; onServer: ModelTierOffered[] }> => {
    const reply = await asAdmin('GET');
    assert.equal(reply.status, 200, reply.text);
    return reply.json;
  };
  const stored = async () => (await sql.query('SELECT * FROM model_tier ORDER BY position')).rows;
  /** The model a size-S SubAgent of the admin's Antigravity session runs on now, decided in this process. */
  const routedS = async () => (await planSubagentRoute(prisma as never, {
    ownerId: admin.id, requestedById: admin.id, responsibleId: null, workspaceId, runnerId,
    parent: { engine: 'antigravity', provider: 'antigravity', model: 'gemini-4-argon', effort: 'high' },
    dto: { toolUseId: `toolu_${randomUUID()}`, type: 'general', definitionSource: 'builtin', size: 'S' },
  })).model;
  // Only Antigravity's own sign-in can be routed onto, so what a route picks is what the table says of its catalogue.
  await db.user.update({
    where: { id: admin.id },
    data: { preferences: { subagentBlockedProviders: ['house-key', 'claude', 'codex', 'kimi', 'opencode', 'dsh', 'cursor'] } },
  });

  await t.test('GET answers the rows in order and every id offered now, with who offers it and its row', async () => {
    const seeded = await listed();
    assert.deepEqual(seeded.rows.map((row) => row.position), Array.from({ length: 19 }, (_, i) => i + 1));
    // This check's own row, so that what inherits does not turn on what the migrations seed.
    const fixture = await asAdmin('POST', '', { name: 'Fixture 1 Sol', ids: ['fixture-1-sol'], tiers: { S: 'low' } });
    assert.equal(fixture.status, 201, fixture.text);
    const { rows, onServer } = await listed();
    assert.deepEqual([rows[0].name, rows[0].ids, rows[0].tiers, rows[0].addedBy], [
      'Claude Sonnet 5.5', ['claude-sonnet-5-5'], { S: 'low', M: 'medium' }, 'initial',
    ]);
    const offered = new Map(onServer.map((entry) => [entry.model, entry]));
    const uses = (model: string) => {
      const entry = offered.get(model);
      assert.ok(entry, `${model} is not listed: ${[...offered.keys()].join(', ')}`);
      return [entry.offeredBy.map((by) => by.slug), entry.row?.name ?? null, entry.inherited];
    };
    assert.deepEqual(uses('claude-opus-5-5'), [['claude'], 'Claude Opus 5.5', false]);
    assert.deepEqual(uses('newthing-9'), [['antigravity'], null, false]);
    assert.deepEqual(uses('gpt-6.2-sol'), [['codex'], 'GPT-6.2 Sol', false]);
    assert.deepEqual(uses('fixture-1-sol'), [['codex'], 'Fixture 1 Sol', false]);
    assert.deepEqual(uses('fixture-2-sol'), [['codex'], 'Fixture 1 Sol', true], 'a newer version inherits, and says from which row');
    assert.deepEqual(uses('gemini-4-argon'), [['antigravity'], null, false]);
    // The key's own list, matched as routing matches: the vendor prefix is not part of the model.
    assert.deepEqual(uses('kimi-code/k3'), [['house-key'], 'Kimi K3', false]);
    assert.deepEqual(uses('qwen-coder'), [['house-key'], null, false]);
    assert.equal(offered.has('claude-of-yesterday'), false, 'only the most recently heard-from runner');
    assert.equal(offered.get('gpt-6.2-sol')!.row!.id, rows.find((row) => row.name === 'GPT-6.2 Sol')!.id);
    assert.equal((await asAdmin('DELETE', `/${fixture.json.id}`)).status, 200);
  });

  await t.test('a member and the admin\'s own access token are refused on every route, and nothing is written', async () => {
    const before = await stored();
    const first = uuidToBase62(before[0].id);
    const every = before.map((row) => uuidToBase62(row.id)).reverse();
    const doors: Array<[string, string, unknown?]> = [
      ['GET', ''],
      ['POST', '', { name: 'Theirs', ids: ['theirs-1'], tiers: { S: 'low' } }],
      ['PATCH', `/${first}`, { name: 'Theirs' }],
      ['DELETE', `/${first}`],
      ['PUT', '/order', { ids: every }],
      ['GET', `/${first}/history`],
      ['POST', `/${first}/undo`], ['POST', `/${first}/lock`], ['POST', `/${first}/unlock`], ['POST', `/${first}/put-back`],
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
    assert.deepEqual(await stored(), before);
  });

  let newId = '';
  await t.test('POST appends a row added by the admin, and the next routing decision here uses it', async () => {
    assert.notEqual(await routedS(), 'newthing-9', 'no row tiers it yet (and the copy is now warm)');
    const reply = await asAdmin('POST', '', {
      name: ' Newthing 9 ', ids: ['newthing-9', 'vendor/newthing-9'], tiers: { S: 'low' }, measuredOn: '2026-12-01',
    });
    assert.equal(reply.status, 201, reply.text);
    const row: ModelTierTableRow = reply.json;
    newId = row.id;
    assert.deepEqual(
      [row.name, row.position, row.ids, row.tiers, row.measuredOn, row.addedBy, toUuid(row.addedById!), row.sourceUrl],
      ['Newthing 9', 20, ['newthing-9', 'vendor/newthing-9'], { S: 'low' }, '2026-12-01', 'admin', admin.id, null],
    );
    const written = (await stored()).at(-1);
    assert.deepEqual([written.rule_keys, written.added_by, written.added_by_id], [
      ['newthing-9', 'newthing-9'], 'admin', admin.id,
    ]);
    assert.equal(await routedS(), 'newthing-9');
  });

  await t.test('an id another row holds is refused naming that row, on POST and PATCH', async () => {
    const before = await stored();
    // Another spelling of the same rule key.
    const posted = await asAdmin('POST', '', { name: 'Again', ids: ['fresh-1', 'opencode/GPT-6-2-Sol'], tiers: { S: 'low' } });
    assert.equal(posted.status, 409, posted.text);
    assert.equal(posted.json.message, '"opencode/GPT-6-2-Sol" is already in "GPT-6.2 Sol"');
    const patched = await asAdmin('PATCH', `/${newId}`, { ids: ['claude-opus-5.5'] });
    assert.equal(patched.status, 409, patched.text);
    assert.equal(patched.json.message, '"claude-opus-5.5" is already in "Claude Opus 5.5"');
    assert.deepEqual(await stored(), before);
  });

  await t.test('a row without a name, an id, a tier, a known effort or a real date is refused', async () => {
    const before = await stored();
    const good = { name: 'Good', ids: ['good-1'], tiers: { S: 'low' } };
    const bad: Array<Record<string, unknown>> = [
      { name: '  ' }, { name: undefined }, { ids: [] }, { ids: ['  '] }, { tiers: {} }, { tiers: { XXL: 'max' } },
      { tiers: { S: 'ultra' } }, { measuredOn: '2026-02-30' }, { measuredOn: 'yesterday' },
    ];
    for (const fields of bad) {
      const posted = await asAdmin('POST', '', { ...good, ...fields });
      assert.equal(posted.status, 400, `POST ${JSON.stringify(fields)}: ${posted.text}`);
    }
    for (const fields of [{ name: null }, { ids: null }, { tiers: null }, { ids: [] }, { tiers: {} }]) {
      const patched = await asAdmin('PATCH', `/${newId}`, fields);
      assert.equal(patched.status, 400, `PATCH ${JSON.stringify(fields)}: ${patched.text}`);
    }
    assert.deepEqual(await stored(), before);
  });

  await t.test('PATCH changes only what it names, and routing here follows', async () => {
    const reply = await asAdmin('PATCH', `/${newId}`, { tiers: { M: 'medium' }, measuredOn: null });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual([reply.json.name, reply.json.ids, reply.json.tiers, reply.json.measuredOn], [
      'Newthing 9', ['newthing-9', 'vendor/newthing-9'], { M: 'medium' }, null,
    ]);
    // Under another id it is no longer the offered model's row.
    const renamed = await asAdmin('PATCH', `/${newId}`, { ids: ['elsewhere-1'], tiers: { S: 'low' } });
    assert.equal(renamed.status, 200, renamed.text);
    assert.notEqual(await routedS(), 'newthing-9');
    // Its own ids are not "another row's".
    for (let again = 0; again < 2; again += 1) {
      const same = await asAdmin('PATCH', `/${newId}`, { ids: ['newthing-9'] });
      assert.equal(same.status, 200, same.text);
    }
    assert.equal(await routedS(), 'newthing-9');
    assert.equal((await asAdmin('PATCH', `/${uuidToBase62(randomUUID())}`, { name: 'x' })).status, 404);
  });

  await t.test('PUT order numbers the rows as named, and routing here follows', async () => {
    // Gemini 4 Neon serves S too now, and is above the new row.
    const neon = (await listed()).rows.find((row) => row.name === 'Gemini 4 Neon')!;
    assert.equal((await asAdmin('PATCH', `/${neon.id}`, { tiers: { S: 'low' } })).status, 200);
    assert.equal(await routedS(), 'gemini-4-neon');

    const ids = (await listed()).rows.map((row) => row.id);
    const moved = [newId, ...ids.filter((id) => id !== newId)];
    const reply = await asAdmin('PUT', '/order', { ids: moved });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.json.map((row: ModelTierTableRow) => [row.id, row.position]), moved.map((id, i) => [id, i + 1]));
    assert.deepEqual((await stored()).map((row) => uuidToBase62(row.id)), moved);
    assert.equal(await routedS(), 'newthing-9');

    const before = await stored();
    for (const wrong of [ids.slice(1), [...ids, ids[0]], [...ids.slice(1), ids[1]], [...ids.slice(1), uuidToBase62(randomUUID())]]) {
      const refused = await asAdmin('PUT', '/order', { ids: wrong });
      assert.equal(refused.status, 400, refused.text);
    }
    assert.deepEqual(await stored(), before);
  });

  await t.test('DELETE removes the row, routing here stops using it, and another process sees it within REREAD_MS', async () => {
    // Another apiserver process: its own client, its own copy, a clock this test turns.
    const other = prismaClientFor(url);
    t.after(() => other.$disconnect());
    let now = Date.now();
    const theirs = new ModelTierTable(other as unknown as ModelTierDb, () => now);
    const names = async () => (await theirs.rows()).map((row) => row.name);
    assert.ok((await names()).includes('Newthing 9'));

    const reply = await asAdmin('DELETE', `/${newId}`);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.json, { ok: true });
    assert.equal((await stored()).length, 19);
    assert.equal(await routedS(), 'gemini-4-neon');
    assert.equal((await asAdmin('DELETE', `/${newId}`)).status, 404);

    now += REREAD_MS - 1;
    assert.ok((await names()).includes('Newthing 9'), 'its copy, still young');
    now += 1;
    assert.equal((await names()).includes('Newthing 9'), false);
    // A row added after the last one deleted goes after the highest position left.
    const added = await asAdmin('POST', '', { name: 'After', ids: ['after-1'], tiers: { XL: 'max' } });
    assert.equal(added.status, 201, added.text);
    assert.equal(added.json.position, Math.max(...(await stored()).map((row) => row.position)));
  });
});
