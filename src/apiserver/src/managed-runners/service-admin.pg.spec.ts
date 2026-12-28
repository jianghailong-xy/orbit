/**
 * Admin → Services, hosted-service usage, and Settings → Shared links SERVICE turn-off, over real
 * HTTP against a fully migrated PostgreSQL (docs/cloud-services-design.md §6).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-admin.pg.spec.ts
 *
 *   (1) migration 2447's table, GET/PUT /admin/services persistence and validation, and
 *       ServiceLifecycle.create honouring the stored maxServicesPerAccount / largestCpu caps;
 *   (2) GET /admin/services/routes lists PUBLIC service routes, and POST .../revoke demotes
 *       visibility to OWNER without setting revokedAt, so the owner can still open the app but not
 *       republish it until POST .../allow; a sandbox preview cannot be public until turned off;
 *   (3) GET /services/usage counts only the caller's hosted-service runs;
 *   (4) GET /share-links?kind=SERVICE, POST /share-links/turn-off and DELETE /share-links/:id
 *       demote the caller's PUBLIC SERVICE route and refuse another account's.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type IncomingHttpHeaders, request as httpRequest } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { WorkspaceAliasInterceptor } from '../common/workspace-alias.interceptor';
import { DriveContentService } from '../drive/drive-content.service';
import { DriveService } from '../drive/drive.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { ShareLinksController } from '../share-links/share-links.controller';
import { ShareLinksService } from '../share-links/share-links.service';
import { POSTGRES, sandboxWorld } from '../test-support/sandbox-world';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { ServiceAdminController } from './service-admin.controller';
import { ServiceAdminSettingsService } from './service-admin-setting';
import { ServiceControl, ServicesAvailableGuard } from './service-control';
import { ServiceLifecycle } from './service-lifecycle';
import { OwnerServiceController } from './service.controller';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const MIGRATION = readFileSync(
  path.resolve(__dirname, '../../prisma/migrations/2447_service_admin_settings/migration.sql'),
  'utf8',
);
const pub = uuidToBase62;

(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function toJSON(this: bigint) {
  return this.toString();
};

type Json = Record<string, any>;
type Answer = { status: number; headers: IncomingHttpHeaders; body: Buffer; text: string; json: Json };

function send(
  base: string,
  method: string,
  pathName: string,
  options: { as?: string; body?: unknown } = {},
): Promise<Answer> {
  const payload = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body));
  const headers: Record<string, string> = {};
  if (options.as) headers.authorization = `Bearer ${options.as}`;
  if (payload) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}${pathName}`, { method, agent: false, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        const text = body.toString('utf8');
        let json: Json = {};
        try { json = JSON.parse(text) as Json; } catch { /* empty */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function errCode(error: unknown): string | undefined {
  const response = (error as { getResponse?: () => unknown })?.getResponse?.();
  if (response && typeof response === 'object' && 'code' in response) {
    return String((response as { code?: unknown }).code);
  }
  return undefined;
}

test('S5a admin services, usage, revoke, and SERVICE share-link turn-off', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  let app: INestApplication | undefined;
  t.after(async () => {
    await app?.close().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const world = await sandboxWorld(db, { previews: true });
  const ownerEmail = `owner-${RUN}@service-admin.invalid`;
  const otherEmail = `other-${RUN}@service-admin.invalid`;
  const adminEmail = `admin-${RUN}@service-admin.invalid`;
  const lifecycle = new ServiceLifecycle(
    db,
    world.lifecycle.kube,
    world.lifecycle.kube,
    world.profile.sandbox!,
    world.profile.environmentId,
    { resolve: async () => POSTGRES },
    { enabled: true, now: () => world.clock.now, allowlist: new Set([ownerEmail, otherEmail, adminEmail]) },
  );
  const control = new ServiceControl(prisma, lifecycle);
  const settingsService = new ServiceAdminSettingsService(prisma);

  await db.sandboxDeploymentSetting.upsert({
    where: { id: 1 },
    create: { id: 1, publicPreviews: true },
    update: { publicPreviews: true },
  });

  const admin = await db.user.create({
    data: { email: adminEmail, name: 'Admin', role: 'ADMIN', passwordHash: 'x' },
  });
  const owner = await db.user.create({
    data: { email: ownerEmail, name: 'Owner', role: 'MEMBER', passwordHash: 'x' },
  });
  const other = await db.user.create({
    data: { email: otherEmail, name: 'Other', role: 'MEMBER', passwordHash: 'x' },
  });

  const tokens: Record<string, string> = {
    admin: admin.id,
    owner: owner.id,
    other: other.id,
  };

  @Module({
    controllers: [ServiceAdminController, OwnerServiceController, ShareLinksController],
    providers: [
      { provide: PrismaService, useValue: prisma },
      { provide: ServiceAdminSettingsService, useValue: settingsService },
      { provide: ServiceControl, useValue: control },
      { provide: ShareLinksService, useValue: new ShareLinksService(prisma) },
      { provide: DriveService, useValue: {} },
      { provide: DriveContentService, useValue: {} },
      ServicesAvailableGuard,
      JwtAuthGuard,
      AdminRoleGuard,
      Reflector,
      {
        provide: JwtService,
        useValue: {
          verifyAsync: async (token: string) => {
            const userId = tokens[token];
            if (!userId) throw new Error('invalid token');
            const email = token === 'admin' ? adminEmail : token === 'other' ? otherEmail : ownerEmail;
            return { sub: userId, email };
          },
        },
      },
    ],
  })
  class ServiceAdminHarness {}

  app = await NestFactory.create(ServiceAdminHarness, { logger: ['error'], abortOnError: false });
  app.use(publicIdHeaders);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new WorkspaceAliasInterceptor(), new PublicIdInterceptor());
  const httpAdapter = app.get(HttpAdapterHost).httpAdapter;
  app.useGlobalFilters(new TransientDbConflictFilter(new PublicIdExceptionFilter(httpAdapter), httpAdapter));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const as = (who: string, method: string, p: string, body?: unknown) =>
    send(base, method, `/api${p}`, { as: who, body });

  const serviceData = (accountId: string, over: Record<string, unknown> = {}) => {
    const id = (over.id as string | undefined) ?? randomUUID();
    return {
      id,
      accountId,
      deploymentId: world.profile.environmentId,
      name: `svc-${id.slice(0, 8)}`,
      pvcName: `svc-${id}`,
      sourceKind: 'IMAGE' as const,
      imageRef: 'postgres:17',
      command: 'serve --port 8080',
      port: 8080,
      cpu: 250,
      memoryMiB: 1024,
      diskGiB: 4,
      ...over,
    };
  };

  const publicService = async (accountId: string, name: string) => {
    const service = await db.managedService.create({ data: {
      ...serviceData(accountId, { name }), releases: { create: { sequence: 1, sourceKind: 'IMAGE', command: 'node .', port: 8080 } },
    } });
    const route = await db.managedSandboxRoute.create({
      data: {
        serviceId: service.id,
        port: 8080,
        host: `${name}--${service.id.slice(0, 8)}.preview.invalid`,
        visibility: 'PUBLIC',
        publicUntil: new Date(Date.now() + 60 * 60_000),
        pendingPublicApproval: false,
      },
    });
    return { service, route };
  };

  const createInput = (name: string, cpuMillis = 250) => ({
    name,
    from: { image: 'postgres:17' },
    command: 'serve --port 8080',
    port: 8080,
    cpuMillis,
  });

  await t.test('(1) migration 2447, GET/PUT /admin/services, and create caps', async () => {
    const columns = (await sql.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'service_deployment_setting'`,
    )).rows.map((row) => row.column_name).sort();
    assert.deepEqual(columns, [
      'id', 'largest_cpu_millis', 'largest_disk_gib', 'max_services_per_account', 'updated_at', 'updated_by_id',
    ]);
    await sql.query(MIGRATION);

    assert.equal((await send(base, 'GET', '/api/admin/services')).status, 401);
    assert.equal((await as('owner', 'GET', '/admin/services')).status, 403);

    const defaults = await as('admin', 'GET', '/admin/services');
    assert.equal(defaults.status, 200, defaults.text);
    assert.equal(defaults.json.largestCpu, 2);
    assert.equal(defaults.json.maxServicesPerAccount, 3);
    assert.equal(defaults.json.largestDiskGiB, 32);
    assert.equal(defaults.json.memoryGiBPerCore, 4);
    assert.equal(defaults.json.diskGiBPerCore, 16);
    assert.equal(defaults.json.publicPreviews, true);

    assert.equal((await as('admin', 'PUT', '/admin/services', {})).status, 400);
    assert.equal((await as('admin', 'PUT', '/admin/services', { largestCpu: 0.1 })).status, 400);
    assert.equal((await as('admin', 'PUT', '/admin/services', { maxServicesPerAccount: 0 })).status, 400);
    for (const largestDiskGiB of [3, 4.5]) assert.equal((await as('admin', 'PUT', '/admin/services', { largestDiskGiB })).status, 400);
    assert.equal((await as('owner', 'PUT', '/admin/services', { largestCpu: 1 })).status, 403);

    const saved = await as('admin', 'PUT', '/admin/services', { largestCpu: 0.5, maxServicesPerAccount: 1 });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.json.largestCpu, 0.5);
    assert.equal(saved.json.maxServicesPerAccount, 1);
    const stored = await db.serviceDeploymentSetting.findUniqueOrThrow({ where: { id: 1 } });
    assert.equal(stored.largestCpuMillis, 500);
    assert.equal(stored.maxServicesPerAccount, 1);
    assert.equal(stored.updatedById, admin.id);
    const again = await as('admin', 'GET', '/admin/services');
    assert.equal(again.json.largestCpu, 0.5);
    assert.equal(again.json.maxServicesPerAccount, 1);

    await assert.rejects(
      lifecycle.create({ accountId: owner.id }, createInput('too-big', 750)),
      /between 0.25 and 0.5 cores/,
    );
    const first = await lifecycle.create({ accountId: owner.id }, createInput('cap-one', 500));
    assert.equal(first.cpu, 500);
    await assert.rejects(
      lifecycle.create({ accountId: owner.id }, createInput('cap-two', 250)),
      (error) => errCode(error) === 'SERVICE_ACCOUNT_CAP',
    );

    // One setting at a time leaves the others as they are.
    const disk = await as('admin', 'PUT', '/admin/services', { largestDiskGiB: 6 });
    assert.deepEqual([disk.json.largestDiskGiB, disk.json.largestCpu, disk.json.maxServicesPerAccount], [6, 0.5, 1]);

    const unlimited = await as('admin', 'PUT', '/admin/services', {
      largestCpu: null, maxServicesPerAccount: null, largestDiskGiB: null,
    });
    assert.equal(unlimited.status, 200, unlimited.text);
    assert.equal(unlimited.json.largestCpu, null);
    assert.equal(unlimited.json.largestDiskGiB, null);
    assert.equal(unlimited.json.maxServicesPerAccount, null);
    const overDefault = await lifecycle.create({ accountId: owner.id }, createInput('no-cpu-cap', 2250));
    assert.equal(overDefault.cpu, 2250);
  });

  await t.test('(2) list public service routes and revoke by demoting to OWNER', async () => {
    const mine = await publicService(owner.id, 'webhook-relay');
    const theirs = await publicService(other.id, 'other-relay');
    const sandbox = await db.managedSandbox.create({
      data: {
        accountId: owner.id, deploymentId: world.profile.environmentId, imageRef: 'orbit-sandbox:latest',
        pvcName: `sb-${randomUUID()}`, cpu: 1000, memoryMiB: 4096, diskGiB: 10,
      },
    });
    await db.managedSandboxRoute.create({
      data: {
        sandboxId: sandbox.id, port: 8080, host: `preview--${sandbox.id.slice(0, 8)}.preview.invalid`,
        visibility: 'PUBLIC', publicUntil: new Date(Date.now() + 60 * 60_000),
      },
    });

    assert.equal((await as('owner', 'GET', '/admin/services/routes')).status, 403);
    const listed = await as('admin', 'GET', '/admin/services/routes');
    assert.equal(listed.status, 200, listed.text);
    const ids = (listed.json.routes as Json[]).map((row) => row.id).sort();
    assert.deepEqual(ids, [pub(mine.route.id), pub(theirs.route.id)].sort());
    const mineView = (listed.json.routes as Json[]).find((row) => row.id === pub(mine.route.id))!;
    assert.equal(mineView.serviceName, 'webhook-relay');
    assert.equal(mineView.ownerEmail, ownerEmail);
    assert.equal(mineView.host, mine.route.host);

    assert.equal((await as('owner', 'POST', `/admin/services/routes/${pub(mine.route.id)}/revoke`)).status, 403);
    const revoked = await as('admin', 'POST', `/admin/services/routes/${pub(mine.route.id)}/revoke`);
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal(revoked.json.id, pub(mine.route.id));
    assert.equal(revoked.json.revoked, true);

    const after = await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: mine.route.id } });
    assert.equal(after.visibility, 'OWNER');
    assert.equal(after.publicUntil, null);
    assert.equal(after.pendingPublicApproval, false);
    assert.equal(after.revokedAt, null, 'admin revoke must not brick owner access');

    const remaining = await as('admin', 'GET', '/admin/services/routes');
    const blockedOf = (json: Json) => Object.fromEntries((json.routes as Json[]).map((row) => [row.id, row.blockedAt !== null]));
    assert.deepEqual(blockedOf(remaining.json), { [pub(mine.route.id)]: true, [pub(theirs.route.id)]: false });

    const ownerView = await control.get({ accountId: owner.id, runnerId: null }, mine.service.id);
    assert.equal(ownerView.visibility, 'owner');
    const republish = () => control.setVisibility(
      { accountId: owner.id, runnerId: null },
      mine.service.id,
      { visibility: 'public', publicMinutes: 30 },
    );
    await assert.rejects(republish(), (error) => errCode(error) === 'PUBLIC_ACCESS_BLOCKED');
    assert.equal((await as('owner', 'POST', `/admin/services/routes/${pub(mine.route.id)}/allow`)).status, 403);
    const allowed = await as('admin', 'POST', `/admin/services/routes/${pub(mine.route.id)}/allow`);
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal((await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: mine.route.id } })).visibility, 'OWNER');
    assert.equal((await republish()).visibility, 'public');
    await assert.rejects(
      db.managedSandboxRoute.updateMany({ where: { sandboxId: sandbox.id }, data: { publicUntilTurnedOff: true } }),
      /managed_sandbox_route_until_turned_off_chk/,
    );
    const ownerRoute = await db.managedSandboxRoute.findFirst({
      where: {
        host: mine.route.host,
        revokedAt: null,
        OR: [{ sandbox: { accountId: owner.id } }, { service: { accountId: owner.id } }],
      },
    });
    assert.ok(ownerRoute, 'owner grant lookup still finds the route after admin revoke');

    assert.equal((await as('admin', 'POST', `/admin/services/routes/${pub(sandbox.id)}/revoke`)).status, 404);
    await db.managedSandboxRoute.update({
      where: { id: theirs.route.id },
      data: { revokedAt: new Date() },
    });
    assert.equal((await as('admin', 'POST', `/admin/services/routes/${pub(theirs.route.id)}/revoke`)).status, 404);
  });

  await t.test('(3) GET /services/usage counts only the caller\'s hosted-service runs', async () => {
    const owned = await db.managedService.findFirstOrThrow({ where: { accountId: owner.id, name: 'cap-one' } });
    const foreign = await db.managedService.findFirstOrThrow({ where: { accountId: other.id } });
    const started = new Date();
    started.setUTCMinutes(0, 0, 0);
    const ended = new Date(started.getTime() + 60 * 60_000);
    await db.managedServiceRun.create({
      data: { serviceId: owned.id, cpu: 250, startedAt: started, endedAt: ended },
    });
    await db.managedServiceRun.create({
      data: { serviceId: foreign.id, cpu: 1000, startedAt: started, endedAt: ended },
    });

    assert.equal((await send(base, 'GET', '/api/services/usage')).status, 401);
    const usage = await as('owner', 'GET', '/services/usage?tz=UTC');
    assert.equal(usage.status, 200, usage.text);
    const services = (usage.json.services ?? []) as Json[];
    assert.equal(services.some((row) => row.serviceId === pub(owned.id) && row.coreHours === 0.25), true, usage.text);
    assert.equal(services.some((row) => row.serviceId === pub(foreign.id)), false, 'another account\'s run leaked');

    const theirs = await as('other', 'GET', '/services/usage?tz=UTC');
    assert.equal(theirs.status, 200, theirs.text);
    const otherServices = (theirs.json.services ?? []) as Json[];
    assert.equal(otherServices.some((row) => row.serviceId === pub(foreign.id) && row.coreHours === 1), true, theirs.text);
    assert.equal(otherServices.some((row) => row.serviceId === pub(owned.id)), false);
  });

  await t.test('(4) Shared links lists and turns off the caller\'s PUBLIC SERVICE routes', async () => {
    const mine = await publicService(owner.id, 'share-mine');
    const batch = await publicService(owner.id, 'share-batch');
    await db.managedSandboxRoute.update({ where: { id: mine.route.id }, data: { publicUntil: null, publicUntilTurnedOff: true } });
    const unmarked = await publicService(owner.id, 'share-null');
    await db.managedSandboxRoute.update({ where: { id: unmarked.route.id }, data: { publicUntil: null } });
    const theirs = await publicService(other.id, 'share-theirs');

    const hidden = await as('owner', 'GET', '/share-links');
    assert.equal(hidden.status, 200, hidden.text);
    assert.equal((hidden.json.links as Json[]).some((link) => link.kind === 'SERVICE'), false);

    const listed = await as('owner', 'GET', '/share-links?kind=SERVICE');
    assert.equal(listed.status, 200, listed.text);
    const listedIds = (listed.json.links as Json[]).filter((link) => link.kind === 'SERVICE').map((link) => link.id);
    assert.equal(listedIds.includes(pub(mine.route.id)), true, listed.text);
    assert.equal(listedIds.includes(pub(batch.route.id)), true, listed.text);
    assert.equal(listedIds.includes(pub(theirs.route.id)), false);
    assert.equal(listedIds.includes(pub(unmarked.route.id)), false, 'a null publicUntil alone is not public');

    assert.equal((await as('other', 'DELETE', `/share-links/${pub(mine.route.id)}`)).status, 404);
    const refused = await as('other', 'POST', '/share-links/turn-off', { shareLinkIds: [pub(mine.route.id)] });
    assert.equal(refused.status, 200, refused.text);
    assert.deepEqual(refused.json, { count: 0 });
    assert.equal((await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: mine.route.id } })).visibility, 'PUBLIC');

    assert.equal((await as('owner', 'DELETE', `/share-links/${pub(mine.route.id)}`)).status, 200);
    const turnedOff = await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: mine.route.id } });
    assert.equal(turnedOff.visibility, 'OWNER');
    assert.equal(turnedOff.publicUntil, null);
    assert.equal(turnedOff.publicUntilTurnedOff, false);
    assert.equal(turnedOff.revokedAt, null);
    assert.equal((await as('owner', 'DELETE', `/share-links/${pub(mine.route.id)}`)).status, 404);

    const many = await as('owner', 'POST', '/share-links/turn-off', {
      shareLinkIds: [pub(batch.route.id), pub(theirs.route.id)],
    });
    assert.equal(many.status, 200, many.text);
    assert.deepEqual(many.json, { count: 1 });
    assert.equal((await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: batch.route.id } })).visibility, 'OWNER');
    assert.equal((await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: theirs.route.id } })).visibility, 'PUBLIC');

    const after = await as('owner', 'GET', '/share-links?kind=SERVICE');
    const remaining = (after.json.links as Json[]).filter((link) => link.kind === 'SERVICE').map((link) => link.id);
    assert.equal(remaining.includes(pub(mine.route.id)), false);
    assert.equal(remaining.includes(pub(batch.route.id)), false);
  });
});
