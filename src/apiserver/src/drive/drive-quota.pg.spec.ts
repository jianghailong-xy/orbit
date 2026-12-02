/**
 * An account's Drive quota (docs/mocks/drive-account-quota; drive/drive-quota.service.ts, the owner's upload routes and
 * users/admin.controller.ts), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-quota.pg.spec.ts
 *
 *   (1) the instance default limits a Drive: an upload that would pass it is refused 507 DRIVE_STORAGE_FULL as it opens,
 *       with what is used and the limit, before any folder is made; up to the limit itself is allowed, and so is an
 *       empty file at or past it;
 *   (2) a chunk that would pass it is refused whatever size its upload declared, and nothing of it is kept; a chunk whose
 *       content the account already holds is not refused; Files → Storage is told the quota;
 *   (3) an administrator sets an account's quota — its own bytes, no limit, back to the default — on the admin list
 *       with what its Drive keeps; each change takes effect on the next write and is recorded in Activity once;
 *   (4) the route refuses a member, bytes without CUSTOM and CUSTOM without bytes, and an account that is not there;
 *   (5) another account's Drive is counted on its own.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR, NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { json } from 'express';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { GoogleLoginService } from '../auth/google-login.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatService } from '../auth/pat.service';
import { FilesService } from '../files/files.service';
import { UserFileResponseInterceptor } from '../files/user-file-response';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { AdminController, USER_DRIVE_QUOTA_ACTIVITY } from '../users/admin.controller';
import { DriveActivity } from './drive-activity';
import { DriveChunksService } from './drive-chunks.service';
import { DriveContentService } from './drive-content.service';
import { DriveDownloadLinks } from './drive-download-links';
import { DRIVE_STORAGE_FULL, DriveQuotaService } from './drive-quota.service';
import { DriveUploadsService } from './drive-uploads.service';
import { DriveController, DriveDownloadController } from './drive.controller';
import { DriveService } from './drive.service';
import { DriveSyncsService } from './drive-syncs.service';

// Drive is off unless switched on (drive-switch.ts); this harness mounts its controller, so it switches it on.
process.env.ORBIT_DRIVE_ENABLED = 'true';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const DEFAULT = 1000;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test('Drive quota per account', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const dir = mkdtempSync(path.join(tmpdir(), 'orbit-drive-quota-'));
  const files = new FilesService(db as never, { dir, storage: 'local', accountQuotaBytes: DEFAULT });
  const accountOf = async (name: string, role = 'MEMBER') => {
    const id = randomUUID();
    await db.user.create({ data: { id, email: `${name}-${RUN}@orbit-drive.invalid`, name, passwordHash: 'x', role } });
    return id;
  };
  const admin = await accountOf('quota-admin', 'ADMIN');
  const owner = await accountOf('quota-owner');
  const other = await accountOf('quota-other');
  let caller: string = owner;

  @Module({
    controllers: [DriveController, DriveDownloadController, AdminController],
    providers: [
      JwtAuthGuard,
      AdminRoleGuard,
      Reflector,
      { provide: APP_INTERCEPTOR, useClass: UserFileResponseInterceptor },
      { provide: JwtService, useValue: { verifyAsync: async () => ({ sub: caller }) } },
      { provide: PrismaService, useValue: db },
      { provide: FilesService, useValue: files },
      { provide: ConfigService, useValue: new ConfigService({ JWT_SECRET: `secret-${RUN}` }) },
      // AdminController's other routes; none is called here.
      { provide: PatService, useValue: {} },
      { provide: GoogleLoginService, useValue: {} },
      DriveService, DriveActivity, DriveChunksService, DriveUploadsService, DriveContentService, DriveDownloadLinks, DriveSyncsService, DriveQuotaService,
    ],
  })
  class QuotaHarness {}
  const app: INestApplication = await NestFactory.create(QuotaHarness, { bodyParser: false, logger: false });
  app.use(json());
  // As main.ts validates every body: the quota route's DTO is part of what this spec holds.
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
  t.after(async () => {
    await app.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });

  const call = async (who: string, method: string, route: string, init: { body?: unknown; headers?: Record<string, string>; raw?: Buffer } = {}) => {
    caller = who;
    const reply = await fetch(`${base}${route}`, {
      method,
      headers: { authorization: 'Bearer signed-in', ...(init.body !== undefined ? { 'content-type': 'application/json' } : init.raw ? { 'content-type': 'application/octet-stream' } : {}), ...init.headers },
      body: init.raw ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    });
    const text = await reply.text();
    return { status: reply.status, text, json: text ? JSON.parse(text) : null };
  };
  const open = (who: string, name: string, size: number) => call(who, 'POST', '/drive/uploads', { body: { name, size } });
  const putChunk = (who: string, id: string, idx: number, bytes: Buffer) =>
    call(who, 'PUT', `/drive/uploads/${id}/chunks/${idx}`, { raw: bytes, headers: { 'x-orbit-chunk-sha256': sha256(bytes) } });
  /** A whole file of `bytes`, uploaded in one chunk and completed. */
  const keep = async (who: string, name: string, bytes: Buffer) => {
    const opened = await open(who, name, bytes.length);
    assert.equal(opened.status, 201, opened.text);
    const put = await putChunk(who, opened.json.id, 0, bytes);
    assert.equal(put.status, 200, put.text);
    const done = await call(who, 'POST', `/drive/uploads/${opened.json.id}/complete`);
    assert.equal(done.status, 200, done.text);
  };
  const full = (reply: { status: number; json: { code?: string; usedBytes?: number; quotaBytes?: number } }, used: number, quota: number, what: string) => {
    assert.equal(reply.status, 507, `${what}: ${JSON.stringify(reply.json)}`);
    assert.equal(reply.json.code, DRIVE_STORAGE_FULL, what);
    assert.equal(reply.json.usedBytes, used, what);
    assert.equal(reply.json.quotaBytes, quota, what);
  };
  const listed = async (id: string) => {
    const list = await call(admin, 'GET', '/admin/users');
    assert.equal(list.status, 200, list.text);
    return (list.json as Array<{ id: string; driveUsedBytes: number; driveQuota: { mode: string; customBytes: number | null; limitBytes: number | null; defaultBytes: number | null } }>)
      .find((user) => user.id === id)!;
  };
  const quotaRows = () => db.activity.count({ where: { actorId: admin, type: USER_DRIVE_QUOTA_ACTIVITY } });
  const first = randomBytes(600);

  await t.test('(1) the default limits a Drive as an upload opens, before any folder is made', async () => {
    const folders = await db.driveEntry.count({ where: { ownerId: owner } });
    const over = await call(owner, 'POST', '/drive/uploads', { body: { name: 'big.bin', size: DEFAULT + 1, relativePath: 'Made/big.bin' } });
    full(over, 0, DEFAULT, 'past the default');
    assert.match(over.json.message, /^Drive is full: 0 B of 1000 B is in use, so this write of 1001 B was not kept\./);
    assert.equal(await db.driveEntry.count({ where: { ownerId: owner } }), folders, 'and no folder made');
    await keep(owner, 'first.bin', first);
    full(await open(owner, 'more.bin', 401), 600, DEFAULT, 'past it, counting what is kept');
    assert.equal((await open(owner, 'exact.bin', 400)).status, 201, 'up to the limit itself is allowed');
    assert.equal((await open(owner, 'empty.txt', 0)).status, 201, 'an empty file adds nothing');
  });

  await t.test('(2) a chunk past it is refused whatever its upload declared; content already held is not', async () => {
    const opened = await open(owner, 'liar.bin', 10);
    assert.equal(opened.status, 201, opened.text);
    const refused = await putChunk(owner, opened.json.id, 0, randomBytes(401));
    full(refused, 600, DEFAULT, 'a chunk bigger than declared');
    assert.equal(await db.driveStagingChunk.count({ where: { stagingId: opened.json.id } }), 0, 'nothing of it kept');
    assert.equal((await putChunk(owner, opened.json.id, 0, first)).status, 200, 'its own content again costs nothing');

    const usage = await call(owner, 'GET', '/drive/usage');
    assert.equal(usage.status, 200, usage.text);
    assert.equal(usage.json.driveBytes, 600);
    assert.equal(usage.json.quotaBytes, DEFAULT, 'Files → Storage is told the quota');
  });

  await t.test('(3) an administrator sets the quota; each change is the next write\'s, and recorded once', async () => {
    const before = await listed(owner);
    assert.deepEqual([before.driveUsedBytes, before.driveQuota], [600, { mode: 'DEFAULT', customBytes: null, limitBytes: DEFAULT, defaultBytes: DEFAULT }]);
    const rows = await quotaRows();

    const custom = await call(admin, 'PATCH', `/admin/users/${owner}/drive-quota`, { body: { mode: 'CUSTOM', bytes: 2000 } });
    assert.equal(custom.status, 200, custom.text);
    assert.deepEqual(custom.json.driveQuota, { mode: 'CUSTOM', customBytes: 2000, limitBytes: 2000, defaultBytes: DEFAULT });
    assert.equal(custom.json.driveUsedBytes, 600);
    assert.equal((await open(owner, 'room.bin', 1400)).status, 201, 'its own limit applies at once');
    full(await open(owner, 'over.bin', 1401), 600, 2000, 'past its own limit');
    assert.equal(await quotaRows(), rows + 1);
    const activity = await db.activity.findFirst({ where: { actorId: admin, type: USER_DRIVE_QUOTA_ACTIVITY }, orderBy: { createdAt: 'desc' } });
    assert.deepEqual((activity!.payload as { before: unknown; after: unknown }).before, { mode: 'DEFAULT', customBytes: null, limitBytes: DEFAULT, defaultBytes: DEFAULT });

    assert.equal((await call(admin, 'PATCH', `/admin/users/${owner}/drive-quota`, { body: { mode: 'CUSTOM', bytes: 2000 } })).status, 200);
    assert.equal(await quotaRows(), rows + 1, 'the same quota again writes nothing');

    const unlimited = await call(admin, 'PATCH', `/admin/users/${owner}/drive-quota`, { body: { mode: 'UNLIMITED' } });
    assert.deepEqual(unlimited.json.driveQuota, { mode: 'UNLIMITED', customBytes: null, limitBytes: null, defaultBytes: DEFAULT });
    assert.equal((await open(owner, 'huge.bin', 10 * 2 ** 40)).status, 201, 'no limit');
    assert.equal('quotaBytes' in (await call(owner, 'GET', '/drive/usage')).json, false, 'and Storage is told of none');

    const back = await call(admin, 'PATCH', `/admin/users/${owner}/drive-quota`, { body: { mode: 'DEFAULT' } });
    assert.deepEqual(back.json.driveQuota, { mode: 'DEFAULT', customBytes: null, limitBytes: DEFAULT, defaultBytes: DEFAULT });
    full(await open(owner, 'over.bin', 401), 600, DEFAULT, 'the default again');
    assert.equal(await quotaRows(), rows + 3);
    assert.deepEqual((await listed(owner)).driveQuota, { mode: 'DEFAULT', customBytes: null, limitBytes: DEFAULT, defaultBytes: DEFAULT });
  });

  await t.test('(4) the route refuses a member, a mismatched body and an account not there', async () => {
    assert.equal((await call(owner, 'PATCH', `/admin/users/${owner}/drive-quota`, { body: { mode: 'UNLIMITED' } })).status, 403);
    assert.equal((await call(admin, 'PATCH', `/admin/users/${owner}/drive-quota`, { body: { mode: 'CUSTOM' } })).status, 400);
    assert.equal((await call(admin, 'PATCH', `/admin/users/${owner}/drive-quota`, { body: { mode: 'DEFAULT', bytes: 5 } })).status, 400);
    assert.equal((await call(admin, 'PATCH', `/admin/users/${owner}/drive-quota`, { body: { mode: 'CUSTOM', bytes: 0 } })).status, 400);
    assert.equal((await call(admin, 'PATCH', `/admin/users/${randomUUID()}/drive-quota`, { body: { mode: 'UNLIMITED' } })).status, 404);
  });

  await t.test('(5) another account\'s Drive is counted on its own', async () => {
    assert.equal((await open(other, 'own.bin', DEFAULT)).status, 201);
    assert.equal((await listed(other)).driveUsedBytes, 0);
  });
});
