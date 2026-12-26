import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { MANAGED_RUNNER_GATE, ManagedRunnerEnabledGuard } from './managed-runner-gate';
import type { AnyManagedRunnerProfile } from './managed-runner-profile';
import { MANAGED_RUNNER_RUNTIME } from './managed-runner-runtime';
import { MANAGED_RUNNER_SIZE_ACTIVITY, ManagedRunnerSizeAdminController } from './managed-runner-size-admin.controller';
import { ManagedRunnerService } from './managed-runner.service';

/**
 * A Cloud Runner's size on PostgreSQL (migration 2282): the CHECK holds the four size columns together, and the
 * administrator's PUT and DELETE round-trip through the real table, while a refused size writes nothing.
 */

const URL = process.env.COORDINATOR_PG_URL;
const SECRET = `managed-runner-size-pg-${randomUUID()}`;

type Db = ReturnType<typeof prismaClientFor>;

async function connect(t: { after: (fn: () => Promise<void>) => void }) {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  return { sql, db };
}

/** A user, and with `cloud` a runner and its managed_runner mapping. */
async function account(db: Db, role: 'ADMIN' | 'MEMBER', cloud: boolean) {
  const id = randomUUID();
  await db.user.create({ data: { id, email: `${id}@size.invalid`, name: 'Size test', passwordHash: 'x', role } });
  if (!cloud) return { id, mappingId: null };
  const runnerId = randomUUID();
  await db.runner.create({ data: { id: runnerId, ownerId: id, name: 'Orbit Cloud', tokenHash: randomUUID() } });
  const mapping = await db.managedRunner.create({
    data: { ownerId: id, runnerId, backend: 'docker', clusterKey: `size-${randomUUID().slice(0, 8)}`, namespace: 'size', pvcName: `mr-data-${runnerId}` },
  });
  return { id, mappingId: mapping.id };
}

test('the size CHECK takes a row with no size or a whole one, and refuses a partly set or non-positive one', { skip: !URL, timeout: 60_000 }, async (t) => {
  const { sql, db } = await connect(t);
  const admin = await account(db, 'ADMIN', false);
  const owner = await account(db, 'MEMBER', true);
  const set = (columns: string, values: unknown[]) =>
    sql.query(`UPDATE managed_runner SET ${columns} WHERE id = $${values.length + 1}`, [...values, owner.mappingId]);
  const read = async () =>
    (await sql.query('SELECT size_cpu_millis, size_memory_mib, size_set_by, size_set_at FROM managed_runner WHERE id = $1', [owner.mappingId])).rows[0];

  // A new mapping has no size: all four null.
  assert.deepEqual(await read(), { size_cpu_millis: null, size_memory_mib: null, size_set_by: null, size_set_at: null });

  // A whole size is taken.
  await set('size_cpu_millis = $1, size_memory_mib = $2, size_set_by = $3, size_set_at = now()', [8000, 65536, admin.id]);
  const whole = await read();
  assert.equal(whole.size_cpu_millis, 8000);
  assert.equal(whole.size_memory_mib, 65536);
  assert.equal(whole.size_set_by, admin.id);
  assert.ok(whole.size_set_at instanceof Date);

  // And cleared again.
  await set('size_cpu_millis = NULL, size_memory_mib = NULL, size_set_by = NULL, size_set_at = NULL', []);
  assert.deepEqual(await read(), { size_cpu_millis: null, size_memory_mib: null, size_set_by: null, size_set_at: null });

  const refusedBy = async (columns: string, values: unknown[], why: string) => {
    await assert.rejects(set(columns, values), (error: { code?: string; constraint?: string }) => {
      assert.equal(error.code, '23514', `${why}: a check violation`);
      assert.equal(error.constraint, 'managed_runner_size_chk', why);
      return true;
    });
    assert.deepEqual(await read(), { size_cpu_millis: null, size_memory_mib: null, size_set_by: null, size_set_at: null }, `${why}: nothing stored`);
  };
  await refusedBy('size_cpu_millis = $1', [4000], 'CPU alone');
  await refusedBy('size_memory_mib = $1', [8192], 'memory alone');
  await refusedBy('size_cpu_millis = $1, size_memory_mib = $2', [4000, 8192], 'a size without who set it');
  await refusedBy('size_cpu_millis = $1, size_memory_mib = $2, size_set_by = $3', [4000, 8192, admin.id], 'a size without when');
  // With an amount NULL, `amount > 0` is NULL rather than false; these three passed a CHECK that compared before it
  // tested for NULL.
  await refusedBy('size_set_by = $1, size_set_at = now()', [admin.id], 'who and when without a size');
  await refusedBy('size_memory_mib = $1, size_set_by = $2, size_set_at = now()', [8192, admin.id], 'a size without CPU');
  await refusedBy('size_cpu_millis = $1, size_set_by = $2, size_set_at = now()', [4000, admin.id], 'a size without memory');
  await refusedBy('size_cpu_millis = $1, size_memory_mib = $2, size_set_by = $3, size_set_at = now()', [0, 8192, admin.id], 'no CPU');
  await refusedBy('size_cpu_millis = $1, size_memory_mib = $2, size_set_by = $3, size_set_at = now()', [4000, -1, admin.id], 'negative memory');
});

test('an administrator\'s PUT and DELETE round-trip through managed_runner, and a refused size writes nothing', { skip: !URL, timeout: 60_000 }, async (t) => {
  const { db } = await connect(t);
  const admin = await account(db, 'ADMIN', false);
  const owner = await account(db, 'MEMBER', true);
  const jwt = new JwtService({ secret: SECRET, signOptions: { expiresIn: '1h' } });
  const profile = {
    runner: { resources: { runner: { requests: { cpu: '500m', memory: '2Gi' }, limits: { cpu: '2', memory: '4Gi' } } } },
  } as unknown as AnyManagedRunnerProfile;

  @Module({
    controllers: [ManagedRunnerSizeAdminController],
    providers: [
      JwtAuthGuard,
      AdminRoleGuard,
      ManagedRunnerEnabledGuard,
      Reflector,
      { provide: JwtService, useValue: jwt },
      { provide: PrismaService, useValue: db },
      { provide: MANAGED_RUNNER_GATE, useValue: { enabled: true, problem: null } },
      { provide: MANAGED_RUNNER_RUNTIME, useValue: { available: true, profile, worker: { kick: () => undefined } } },
      // Only the VM shape route asks it anything, and no request here reaches that route.
      { provide: ManagedRunnerService, useValue: {} },
    ],
  })
  class SizeModule {}
  const app = await NestFactory.create(SizeModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new PublicIdInterceptor());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  t.after(() => app.close());
  const bearer = await jwt.signAsync({ sub: admin.id, email: `${admin.id}@size.invalid` });
  const call = async (method: string, body?: unknown) => {
    const response = await fetch(`${base}/api/admin/users/${uuidToBase62(owner.id)}/cloud-runner-size`, {
      method,
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const row = () => db.managedRunner.findUniqueOrThrow({ where: { id: owner.mappingId! } });
  const activities = () => db.activity.count({ where: { actorId: admin.id, type: MANAGED_RUNNER_SIZE_ACTIVITY } });

  const before = await row();
  const set = await call('PUT', { cpu: '8', memory: '64Gi' });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const stored = await row();
  assert.equal(stored.sizeCpuMillis, 8000);
  assert.equal(stored.sizeMemoryMiB, 65536);
  assert.equal(stored.sizeSetBy, admin.id);
  assert.ok(stored.sizeSetAt);
  assert.equal(stored.revision, before.revision + 1);
  assert.equal(await activities(), 1);
  assert.equal((await call('GET')).body.size.memoryMiB, 65536);

  for (const [body, message] of [
    [{ cpu: '8.5', memory: '8Gi' }, 'A Cloud Runner can have at most 8 cores; 8.5 cores was asked for.'],
    [{ cpu: '4', memory: '65Gi' }, 'A Cloud Runner can have at most 64 GiB of memory; 65 GiB was asked for.'],
    [{ cpu: '250m', memory: '4Gi' }, 'A Cloud Runner needs at least 0.5 cores to run; 0.25 cores was asked for.'],
  ] as const) {
    const refused = await call('PUT', body);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.message, message);
    assert.deepEqual(await row(), stored, `${message}: the row is as it was`);
    assert.equal(await activities(), 1, `${message}: no Activity row`);
  }

  const cleared = await call('DELETE');
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.size, null);
  const after = await row();
  assert.deepEqual([after.sizeCpuMillis, after.sizeMemoryMiB, after.sizeSetBy, after.sizeSetAt], [null, null, null, null]);
  assert.equal(after.revision, stored.revision + 1);
  assert.equal(await activities(), 2);
  assert.equal((await call('GET')).body.size, null);
});
