import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { ForbiddenException, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { MANAGED_RUNNER_SLEEP_CAPABILITY, toUuid, uuidToBase62 } from '@orbit/shared';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { MANAGED_RUNNER_GATE, ManagedRunnerEnabledGuard } from './managed-runner-gate';
import type { AnyManagedRunnerProfile } from './managed-runner-profile';
import { MANAGED_RUNNER_RUNTIME } from './managed-runner-runtime';
import { checkManagedRunnerSize, MANAGED_RUNNER_UNSCHEDULABLE, profileDefaultSize, profileMinimumSize, unschedulableMessage } from './managed-runner-size';
import { MANAGED_RUNNER_SIZE_ACTIVITY, ManagedRunnerSizeAdminController } from './managed-runner-size-admin.controller';
import { ManagedRunnerService } from './managed-runner.service';

/**
 * Admin → Users sets one account's Cloud Runner size: `GET|PUT|DELETE /admin/users/:id/cloud-runner-size`. Over real
 * HTTP, so the guards, the id pipe and the body pipe are the ones a client meets. The profile's runner requests 0.5
 * cores and 2 GiB and is limited to 2 cores and 4 GiB, so the least size is 0.5 cores / 2 GiB and the default 2 / 4 GiB.
 *
 * `src/web/src/test/cloudRunnerSizePayloads.json` holds the last case's requests and answers for the web's tests of
 * Admin → Users. With CLOUD_RUNNER_SIZE_WIRE_OUT set to a file, this spec writes what the server answered there (the
 * capture); without it, it holds the committed file to the server: the same answers, value for value, but for the
 * ids and the time, which differ on every run.
 */

const SECRET = `managed-runner-size-${randomUUID()}`;

interface UserRow {
  id: string;
  email: string;
  role: 'MEMBER' | 'ADMIN';
}

const admin: UserRow = { id: randomUUID(), email: 'admin@example.test', role: 'ADMIN' };
const member: UserRow = { id: randomUUID(), email: 'member@example.test', role: 'MEMBER' };
const unmapped: UserRow = { id: randomUUID(), email: 'unmapped@example.test', role: 'MEMBER' };
/** An account whose 8-core / 64 GiB runner's Pod no node has room for: STARTING, waiting for capacity. */
const RESIZING_RUNNER = randomUUID();
const queued: UserRow = { id: randomUUID(), email: 'queued@example.test', role: 'MEMBER' };
/** An account whose running runner was built at the profile's 2 cores / 4 GiB and is now sized 4 cores / 8 GiB, and
 *  which reports no turn and two background jobs: its resize waits for them. */
const resizing: UserRow = { id: randomUUID(), email: 'resizing@example.test', role: 'MEMBER' };
const users = [admin, member, unmapped, queued, resizing];
/** What its owner's status says, which the administrator's answer carries. */
const RESIZE_NOTICE = 'Restarting at 4 cores / 8 GiB after 2 background jobs finish.';
/** The notice its owner reads, which the administrator's answer carries. */
const QUEUED_NOTICE = unschedulableMessage({ cpuMillis: 8000, memoryMiB: 65536 });

const kubernetesProfile = {
  runner: {
    resources: {
      runner: { requests: { cpu: '500m', memory: '2Gi' }, limits: { cpu: '2', memory: '4Gi' } },
      init: { requests: { cpu: '100m', memory: '64Mi' }, limits: { cpu: '100m', memory: '64Mi' } },
    },
  },
  lifecycle: { heartbeatFreshSeconds: 90 },
} as unknown as AnyManagedRunnerProfile;

interface MappingRow {
  id: string;
  ownerId: string;
  deletedAt: Date | null;
  revision: number;
  sizeCpuMillis: number | null;
  sizeMemoryMiB: number | null;
  sizeSetBy: string | null;
  sizeSetAt: Date | null;
  managementState: string;
  lastError: unknown;
  desiredState?: string;
  imageRollTo?: string | null;
  reservation?: unknown;
  runnerId?: string;
  generation?: number;
  podUid?: string | null;
}

/** An in-memory managed_runner and activity, holding every write made to them. */
function store() {
  const mappings: MappingRow[] = [
    { id: randomUUID(), ownerId: member.id, deletedAt: null, revision: 7, sizeCpuMillis: null, sizeMemoryMiB: null, sizeSetBy: null, sizeSetAt: null, managementState: 'READY', lastError: null },
    {
      id: randomUUID(), ownerId: queued.id, deletedAt: null, revision: 3, sizeCpuMillis: 8000, sizeMemoryMiB: 65536, sizeSetBy: admin.id, sizeSetAt: new Date(),
      managementState: 'STARTING',
      lastError: { code: MANAGED_RUNNER_UNSCHEDULABLE, message: QUEUED_NOTICE, retryable: true, detail: '0/3 nodes are available: 3 Insufficient cpu.' },
    },
    {
      id: randomUUID(), ownerId: resizing.id, deletedAt: null, revision: 5, sizeCpuMillis: 4000, sizeMemoryMiB: 8192, sizeSetBy: admin.id, sizeSetAt: new Date(),
      managementState: 'READY', lastError: null, desiredState: 'RUNNING', imageRollTo: null,
      // Its compute held for the profile's size: a share from before sizes records none.
      reservation: { version: 1, pool: 'p', storage: null, compute: { cpuMillis: 500, memoryBytes: 2 * 2 ** 30, ephemeralBytes: 0, pods: 1, attachments: 1, activeUsers: 1, reservedAt: new Date().toISOString(), generation: 1 } },
      runnerId: RESIZING_RUNNER, generation: 1, podUid: 'pod-resizing',
    },
  ];
  /** The resizing runner's row: beating now, its fresh report no turn and two background jobs. */
  const runner = () => ({
    capabilities: [MANAGED_RUNNER_SLEEP_CAPABILITY],
    lastHeartbeatAt: new Date(),
    presence: null,
    managedWorkload: {
      activeTurns: 0, backgroundJobs: 2, operations: 0, unflushedEvents: 0, idleSeconds: 0,
      generation: 1, podUid: 'pod-resizing', receivedAt: new Date().toISOString(), draining: false,
    },
  });
  const writes: Array<Record<string, unknown>> = [];
  const activities: Array<Record<string, unknown>> = [];
  const pick = (row: MappingRow, select: Record<string, boolean>) =>
    Object.fromEntries(Object.keys(select).map((key) => [key, row[key as keyof MappingRow]]));
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => users.find((user) => user.id === where.id) ?? null,
    },
    managedRunner: {
      findUnique: async ({ where }: { where: { ownerId: string } }) => {
        const row = mappings.find((mapping) => mapping.ownerId === where.ownerId);
        return row ? { id: row.id } : null;
      },
      findFirst: async ({ where, select }: { where: { ownerId: string; deletedAt: null }; select: Record<string, boolean> }) => {
        const row = mappings.find((mapping) => mapping.ownerId === where.ownerId && mapping.deletedAt === null);
        return row ? pick(row, select) : null;
      },
      updateMany: async ({ where, data }: { where: { id: string; deletedAt: null }; data: Record<string, unknown> }) => {
        writes.push(data);
        const row = mappings.find((mapping) => mapping.id === where.id && mapping.deletedAt === null);
        if (!row) return { count: 0 };
        const { revision, ...columns } = data as { revision: { increment: number } };
        Object.assign(row, columns, { revision: row.revision + revision.increment });
        return { count: 1 };
      },
    },
    runner: {
      findUnique: async ({ where }: { where: { id: string } }) => (where.id === RESIZING_RUNNER ? runner() : null),
    },
    // No session of its runner in the records: what holds it is its own report.
    session: {
      count: async () => 0,
      findMany: async () => [],
    },
    $queryRaw: async () => [{}],
    activity: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        activities.push(data);
        return data;
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(prisma),
  };
  return { prisma, mappings, writes, activities };
}

const jwt = new JwtService({ secret: SECRET, signOptions: { expiresIn: '1h' } });

/** What ManagedRunnerService.createVmMapping is asked here, and answers: by default a new VM-shaped mapping. */
interface VmMappingStub {
  asked: string[];
  answer: (ownerId: string) => Promise<{ id: string; vmShape: boolean }>;
}

async function boot(t: { after: (fn: () => Promise<void>) => void }, profile: AnyManagedRunnerProfile = kubernetesProfile) {
  const db = store();
  const vmMappings: VmMappingStub = { asked: [], answer: async () => ({ id: randomUUID(), vmShape: true }) };
  const managedRunners = {
    createVmMapping: async (ownerId: string) => {
      vmMappings.asked.push(ownerId);
      return vmMappings.answer(ownerId);
    },
  };
  @Module({
    controllers: [ManagedRunnerSizeAdminController],
    providers: [
      JwtAuthGuard,
      AdminRoleGuard,
      ManagedRunnerEnabledGuard,
      Reflector,
      { provide: JwtService, useValue: jwt },
      { provide: PrismaService, useValue: db.prisma },
      { provide: MANAGED_RUNNER_GATE, useValue: { enabled: true, problem: null } },
      { provide: MANAGED_RUNNER_RUNTIME, useValue: { available: true, profile, worker: { kick: () => undefined } } },
      { provide: ManagedRunnerService, useValue: managedRunners },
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
  const call = async (method: string, owner: UserRow, caller?: UserRow, body?: unknown, route = 'cloud-runner-size') => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (caller) headers.authorization = `Bearer ${await jwt.signAsync({ sub: caller.id, email: caller.email })}`;
    const response = await fetch(`${base}/api/admin/users/${uuidToBase62(owner.id)}/${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return { ...db, call, vmMappings };
}

test('an administrator sets the most a Cloud Runner can have, 8 cores and 64 GiB, and reads it back', async (t) => {
  const { call, mappings, activities } = await boot(t);

  const before = await call('GET', member, admin);
  assert.equal(before.status, 200);
  assert.equal(before.body.hasCloudRunner, true);
  assert.equal(before.body.size, null, 'nothing set: the profile\'s size');
  assert.deepEqual(before.body.default, { cpuMillis: 2000, memoryMiB: 4096 });
  assert.deepEqual(before.body.minimum, { cpuMillis: 500, memoryMiB: 2048 });
  assert.deepEqual(before.body.maximum, { cpuMillis: 8000, memoryMiB: 65536 });

  const set = await call('PUT', member, admin, { cpu: '8', memory: '64Gi' });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.size.cpuMillis, 8000);
  assert.equal(set.body.size.memoryMiB, 65536);
  assert.equal(toUuid(set.body.size.sizeSetBy), admin.id, 'the answer names who set it');
  const [row] = mappings;
  assert.equal(row.sizeCpuMillis, 8000);
  assert.equal(row.sizeMemoryMiB, 65536);
  assert.equal(row.sizeSetBy, admin.id, 'who set it');
  assert.ok(row.sizeSetAt instanceof Date, 'and when');
  assert.equal(row.revision, 8, 'the mapping\'s revision moves');
  assert.equal(activities.length, 1);
  assert.equal(activities[0].type, MANAGED_RUNNER_SIZE_ACTIVITY);
  assert.equal(activities[0].actorId, admin.id);
  assert.deepEqual((activities[0].payload as Record<string, unknown>).after, { cpuMillis: 8000, memoryMiB: 65536 });

  const after = await call('GET', member, admin);
  assert.equal(after.body.size.cpuMillis, 8000);
  assert.equal(after.body.size.memoryMiB, 65536);

  // The same amounts in millicores and as plain numbers (cores; bytes) are the same size.
  assert.equal((await call('PUT', member, admin, { cpu: '8000m', memory: 64 * 2 ** 30 })).status, 200);
  assert.equal((await call('PUT', member, admin, { cpu: 8, memory: '65536Mi' })).status, 200);
  assert.equal(row.sizeCpuMillis, 8000);
  assert.equal(row.sizeMemoryMiB, 65536);
});

/** A refusal: 400 with exactly this English, and nothing written. */
async function refused(
  db: Awaited<ReturnType<typeof boot>>,
  body: unknown,
  message: string,
) {
  const snapshot = JSON.stringify(db.mappings);
  const writes = db.writes.length;
  const activities = db.activities.length;
  const answer = await db.call('PUT', member, admin, body);
  assert.equal(answer.status, 400, JSON.stringify(answer.body));
  assert.equal(answer.body.message, message);
  assert.equal(db.writes.length, writes, 'no managed_runner write was made');
  assert.equal(db.activities.length, activities, 'no Activity row was written');
  assert.equal(JSON.stringify(db.mappings), snapshot, 'the mapping is as it was');
}

test('more than 8 cores or 64 GiB is refused in English, and nothing is stored', async (t) => {
  const db = await boot(t);
  await refused(db, { cpu: '8.5', memory: '8Gi' }, 'A Cloud Runner can have at most 8 cores; 8.5 cores was asked for.');
  await refused(db, { cpu: '8001m', memory: '8Gi' }, 'A Cloud Runner can have at most 8 cores; 8.001 cores was asked for.');
  await refused(db, { cpu: '4', memory: '65Gi' }, 'A Cloud Runner can have at most 64 GiB of memory; 65 GiB was asked for.');
  await refused(
    db,
    { cpu: '8.5', memory: '65Gi' },
    'A Cloud Runner can have at most 8 cores; 8.5 cores was asked for. A Cloud Runner can have at most 64 GiB of memory; 65 GiB was asked for.',
  );
  assert.equal(db.mappings[0].sizeCpuMillis, null);
  assert.equal(db.mappings[0].sizeMemoryMiB, null);
});

test('less than the runner needs to run is refused in English, and nothing is stored', async (t) => {
  const db = await boot(t);
  await refused(db, { cpu: '250m', memory: '4Gi' }, 'A Cloud Runner needs at least 0.5 cores to run; 0.25 cores was asked for.');
  await refused(db, { cpu: '2', memory: '1Gi' }, 'A Cloud Runner needs at least 2 GiB of memory to run; 1 GiB was asked for.');
  await refused(db, { cpu: '2', memory: '512Mi' }, 'A Cloud Runner needs at least 2 GiB of memory to run; 512 MiB was asked for.');
  await refused(db, { cpu: '0', memory: '4Gi' }, 'A Cloud Runner needs at least 0.5 cores to run; 0 cores was asked for.');
});

test('a CPU that is not whole millicores, and amounts that are not quantities, are refused', async (t) => {
  const db = await boot(t);
  await refused(db, { cpu: '1.0005', memory: '4Gi' }, 'CPU must be a whole number of millicores; 1.0005 is not.');
  await refused(db, { cpu: '2', memory: '4.0001Gi' }, 'Memory must be a whole number of MiB; 4.0001Gi is not.');
  await refused(db, { cpu: 'two', memory: '4Gi' }, 'CPU must be a number of cores, such as 2 or 0.5, or of millicores, such as 500m.');
  await refused(db, { cpu: '2' }, 'Memory must be an amount such as 8Gi or 512Mi.');
  await refused(db, { cpu: -1, memory: '4Gi' }, 'CPU must be a number of cores, such as 2 or 0.5, or of millicores, such as 500m.');
});

test('clearing the size puts the account back on the profile\'s default', async (t) => {
  const { call, mappings, activities } = await boot(t);
  assert.equal((await call('PUT', member, admin, { cpu: '4', memory: '8Gi' })).status, 200);
  assert.equal(mappings[0].sizeCpuMillis, 4000);

  const cleared = await call('DELETE', member, admin);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.size, null);
  assert.deepEqual(cleared.body.default, { cpuMillis: 2000, memoryMiB: 4096 });
  const [row] = mappings;
  assert.deepEqual([row.sizeCpuMillis, row.sizeMemoryMiB, row.sizeSetBy, row.sizeSetAt], [null, null, null, null]);
  assert.equal(activities.length, 2);
  assert.deepEqual((activities[1].payload as Record<string, unknown>).before, { cpuMillis: 4000, memoryMiB: 8192 });
  assert.equal((activities[1].payload as Record<string, unknown>).after, null);
  assert.equal((await call('GET', member, admin)).body.size, null);
});

test('a member is refused 403 on every route, and nobody signed out gets past 401; nothing is written', async (t) => {
  const { call, writes, activities, mappings } = await boot(t);
  for (const [method, body] of [['GET'], ['PUT', { cpu: '8', memory: '64Gi' }], ['DELETE']] as const) {
    const asMember = await call(method, member, member, body);
    assert.equal(asMember.status, 403, `${method} as a member`);
    assert.equal(asMember.body.message, 'admin only');
    assert.equal((await call(method, member, undefined, body)).status, 401, `${method} signed out`);
  }
  assert.equal(writes.length, 0);
  assert.equal(activities.length, 0);
  assert.equal(mappings[0].sizeCpuMillis, null);
});

test('an account without a Cloud Runner has no size to set', async (t) => {
  const { call, writes } = await boot(t);
  const read = await call('GET', unmapped, admin);
  assert.equal(read.status, 200);
  assert.equal(read.body.hasCloudRunner, false);
  assert.equal(read.body.size, null);
  const set = await call('PUT', unmapped, admin, { cpu: '4', memory: '8Gi' });
  assert.equal(set.status, 409);
  assert.equal(set.body.message, 'This account has no Cloud Runner yet, so it has no size to set. It gets one when it first uses Orbit Cloud.');
  assert.equal(writes.length, 0);
  assert.equal((await call('GET', { id: randomUUID(), email: 'nobody@example.test', role: 'MEMBER' }, admin)).status, 404);
});

test('a Docker profile has no requests: its least size is 1 GiB and a hundredth of a core, its default its limits', () => {
  const docker = { backend: 'docker', runner: { resources: { cpu: '2', memory: '4Gi', pids: 4096 } } } as unknown as AnyManagedRunnerProfile;
  assert.deepEqual(profileDefaultSize(docker), { cpuMillis: 2000, memoryMiB: 4096 });
  const minimum = profileMinimumSize(docker);
  assert.deepEqual(minimum, { cpuMillis: 10, memoryMiB: 1024 });
  assert.deepEqual(checkManagedRunnerSize({ cpu: '0.01', memory: '1Gi' }, minimum), { size: { cpuMillis: 10, memoryMiB: 1024 } });
  assert.deepEqual(checkManagedRunnerSize({ cpu: '1', memory: '1023Mi' }, minimum), {
    problems: ['A Cloud Runner needs at least 1 GiB of memory to run; 1023 MiB was asked for.'],
  });
  // A Kubernetes profile asking less than 1 GiB still holds a Cloud Runner to 1 GiB.
  const small = { runner: { resources: { runner: { requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '1', memory: '2Gi' } } } } } as unknown as AnyManagedRunnerProfile;
  assert.deepEqual(profileMinimumSize(small), { cpuMillis: 100, memoryMiB: 1024 });
});

/** build/managed-runners → src/web/src/test. */
const WEB_FIXTURE = path.resolve(__dirname, '../../../web/src/test/cloudRunnerSizePayloads.json');

test('the answers Admin → Users reads: the default, set, changed, refused, cleared, and an account without a Cloud Runner', async (t) => {
  const { call } = await boot(t);
  const exchange = async (method: string, owner: UserRow, body?: unknown) => {
    const answer = await call(method, owner, admin, body);
    return { request: { method, body: body ?? null }, status: answer.status, body: answer.body };
  };
  // The bodies are what the web sends: cores as a decimal string, memory in whole or decimal GiB.
  const captured = {
    profileDefault: await exchange('GET', member),
    set: await exchange('PUT', member, { cpu: '4', memory: '8Gi' }),
    changed: await exchange('PUT', member, { cpu: '2.5', memory: '12Gi' }),
    refused: await exchange('PUT', member, { cpu: '4', memory: '65Gi' }),
    cleared: await exchange('DELETE', member),
    noCloudRunner: await exchange('GET', unmapped),
    noCloudRunnerSet: await exchange('PUT', unmapped, { cpu: '4', memory: '8Gi' }),
    waitingForCapacity: await exchange('GET', queued),
    resizing: await exchange('GET', resizing),
  };
  assert.deepEqual(
    Object.fromEntries(Object.entries(captured).map(([key, value]) => [key, value.status])),
    { profileDefault: 200, set: 200, changed: 200, refused: 400, cleared: 200, noCloudRunner: 200, noCloudRunnerSet: 409, waitingForCapacity: 200, resizing: 200 },
  );
  // Waiting to be recreated at its new size: what holds the drain, in the owner's sentence; nothing otherwise.
  assert.deepEqual(captured.resizing.body.resize, {
    size: { cpuMillis: 4000, memoryMiB: 8192 }, phase: 'waiting', runningSessions: 0, queuedSessions: 0, backgroundJobs: 2, message: RESIZE_NOTICE,
  });
  for (const key of ['profileDefault', 'set', 'changed', 'cleared', 'noCloudRunner', 'waitingForCapacity'] as const) assert.equal(captured[key].body.resize, null, key);
  // Waiting for room: the owner's notice, never the scheduler's words; nothing while it is not waiting.
  assert.deepEqual(captured.waitingForCapacity.body.waitingForCapacity, { code: 'INSTANCE_UNSCHEDULABLE', message: QUEUED_NOTICE, retryable: true });
  assert.equal(
    QUEUED_NOTICE,
    "No machine in the cluster has room for this runner's size (8 cores / 64 GiB) right now, so it is queued. It starts by itself once room frees up; nothing was removed or resized to make room.",
  );
  for (const key of ['profileDefault', 'set', 'changed', 'cleared', 'noCloudRunner'] as const) assert.equal(captured[key].body.waitingForCapacity, null, key);
  assert.deepEqual(captured.changed.body.size && [captured.changed.body.size.cpuMillis, captured.changed.body.size.memoryMiB], [2500, 12288]);
  assert.equal(captured.cleared.body.size, null);

  const out = process.env.CLOUD_RUNNER_SIZE_WIRE_OUT;
  if (out) {
    writeFileSync(out, `${JSON.stringify(captured, null, 2)}\n`);
    return;
  }
  // The ids are this run's and the time is now: each is held to its kind, then left out of the comparison.
  const stable = (value: unknown): unknown => JSON.parse(JSON.stringify(value), (key, v) => {
    if (key === 'userId' || key === 'userPublicId' || key === 'sizeSetBy') return typeof v === 'string' && /^[0-9A-Za-z]{1,22}$/.test(v) ? '<id>' : v;
    if (key === 'sizeSetAt') return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? '<time>' : v;
    return v;
  });
  assert.deepEqual(stable(JSON.parse(readFileSync(WEB_FIXTURE, 'utf8'))), stable(captured));
});

test('VM selection requires an administrator, a boolean body and an enabled VM profile', async t => {
  const { call, mappings, writes, activities } = await boot(t);
  const before = structuredClone(mappings);
  const select = (caller: UserRow | undefined, body: unknown) => call('PUT', member, caller, body, 'cloud-runner-vm-shape');
  assert.equal((await select(undefined, { enabled: true })).status, 401);
  assert.equal((await select(member, { enabled: true })).status, 403);
  assert.equal((await select(admin, { enabled: 'true' })).status, 400);
  assert.equal((await select(admin, {})).status, 400);
  assert.equal((await select(admin, { enabled: true })).status, 409);
  assert.deepEqual(mappings, before);
  assert.deepEqual(writes, []);
  assert.deepEqual(activities, []);
});

/** The Kubernetes profile with VM runners on. */
const vmProfile = { ...kubernetesProfile, runner: { ...(kubernetesProfile as { runner: object }).runner, vm: { enabled: true } } } as unknown as AnyManagedRunnerProfile;

test('an account with no Cloud Runner yet gets one made in the VM shape, so its first start is a VM start', async t => {
  const { call, vmMappings, activities, writes } = await boot(t, vmProfile);
  const answer = await call('PUT', unmapped, admin, { enabled: true }, 'cloud-runner-vm-shape');
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, { vmShape: true });
  assert.deepEqual(vmMappings.asked, [unmapped.id], 'the runner is made through the service, as a sign-in makes one');
  assert.equal(activities.length, 1);
  assert.equal(activities[0].type, 'managed_runner.vm_shape');
  assert.equal(activities[0].actorId, admin.id);
  assert.deepEqual(
    { ...(activities[0].payload as Record<string, unknown>), mappingId: undefined },
    { userId: unmapped.id, email: unmapped.email, mappingId: undefined, before: null, after: true },
  );
  assert.deepEqual(writes, [], 'no existing mapping was written');
});

test('an account the eligibility rule refuses gets no VM runner, and nothing is recorded', async t => {
  const { call, vmMappings, activities } = await boot(t, vmProfile);
  vmMappings.answer = async () => { throw new ForbiddenException('not eligible'); };
  const answer = await call('PUT', unmapped, admin, { enabled: true }, 'cloud-runner-vm-shape');
  assert.equal(answer.status, 403);
  assert.deepEqual(activities, []);
});

test('VM shape off for an account with no Cloud Runner makes none; VM runners off in the profile make none either', async t => {
  const on = await boot(t, vmProfile);
  const off = await on.call('PUT', unmapped, admin, { enabled: false }, 'cloud-runner-vm-shape');
  assert.equal(off.status, 409);
  assert.equal(off.body.message, 'This account has no Cloud Runner in this environment.');
  assert.deepEqual(on.vmMappings.asked, []);

  const disabled = await boot(t);
  const refused = await disabled.call('PUT', unmapped, admin, { enabled: true }, 'cloud-runner-vm-shape');
  assert.equal(refused.status, 409);
  assert.equal(refused.body.message, 'VM runners are disabled in this environment.');
  assert.deepEqual(disabled.vmMappings.asked, []);
});

test('an account that already has a Cloud Runner is switched, not given a second one', async t => {
  const { call, vmMappings } = await boot(t, vmProfile);
  // member's runner is READY; the switch's own capacity path is the store's to answer, and is not this test's.
  await call('PUT', member, admin, { enabled: true }, 'cloud-runner-vm-shape');
  assert.deepEqual(vmMappings.asked, []);
});

test('a runc runner a sign-in made first is not reported as a VM one: it goes to the switch', async t => {
  const { call, vmMappings, activities } = await boot(t, vmProfile);
  vmMappings.answer = async () => ({ id: randomUUID(), vmShape: false });
  // The store has no mapping for the switch to find, so the switch refuses; what matters is that no VM row was claimed.
  const answer = await call('PUT', unmapped, admin, { enabled: true }, 'cloud-runner-vm-shape');
  assert.equal(answer.status, 409);
  assert.deepEqual(vmMappings.asked, [unmapped.id]);
  assert.deepEqual(activities, []);
});
