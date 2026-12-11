import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { WORKSPACE_FRESH_BASE_V1 } from '@orbit/shared';
import { Prisma } from '@prisma/client';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { readOpenListVersionParts } from '../sessions/open-list-version';
import { queuedReasonSql } from '../sessions/queued-reason-sql';
import { WorkspaceMachinesService } from '../workspaces/workspace-machines.service';
import { QueueService } from './queue.service';

const URL = process.env.COORDINATOR_PG_URL;
const MiB = 1048576n;
const quiet = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;

test('machine B alone controls clone, disk, directory and environment across reorder', { skip: !URL }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  const db = prismaClientFor(URL!);
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma = db as unknown as PrismaService;
  const queue = new QueueService(prisma, quiet);
  const machines = new WorkspaceMachinesService(prisma, quiet);
  const ownerId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@machine-claim.invalid`, name: 'owner', passwordHash: 'x' } });
  const runner = (name: string, minFreeDiskMb: number) => db.runner.create({ data: {
    ownerId, name, minFreeDiskMb, tokenHash: randomUUID(), status: 'ONLINE', maxConcurrent: 4,
    lastHeartbeatAt: new Date(), capabilitiesReportedAt: new Date(),
  } });
  const a = await runner('A', 1);
  const b = await runner('B', 100);
  const workspace = await db.workspace.create({ data: {
    ownerId, runnerId: a.id, name: 'pool', enabled: true, workDir: '/srv/a',
    source: 'GITHUB', githubRepoId: 1n, cloneState: 'READY', workDirFreeBytes: 200n * MiB,
    env: { SHARED: 'workspace', WORKSPACE_ONLY: 'yes', SESSION_WINS: 'workspace' },
  } });
  const ma = await db.workspaceMachine.create({ data: {
    ownerId, workspaceId: workspace.id, runnerId: a.id, position: 0,
    workDir: '/srv/a', cloneState: 'READY', workDirFreeBytes: 200n * MiB,
    env: { SHARED: 'a', A_ONLY: 'yes' },
  } });
  const mb = await db.workspaceMachine.create({ data: {
    ownerId, workspaceId: workspace.id, runnerId: b.id, position: 1, workDir: '/srv/b',
    autoCreateWorkDir: true, autoInitGit: true, cloneState: 'PENDING', workDirFreeBytes: 50n * MiB,
    env: { SHARED: 'b', B_ONLY: 'yes', SESSION_WINS: 'b' },
  } });
  const newSession = (workspaceMachineId: string | null) => db.session.create({ data: {
    ownerId, creatorId: ownerId, workspaceId: workspace.id, assignedRunnerId: b.id, workspaceMachineId,
    branch: `orbit/machine-b-${randomUUID()}`, title: 'machine B', prompt: 'run on machine B', provider: 'claude', engine: 'claude',
    providerBuiltin: true, turnState: 'QUEUED', dispatchOrigin: 'USER', env: { SESSION_WINS: 'session' },
  } });
  const pinned = await newSession(mb.id);
  const legacy = await newSession(null);
  const reason = async (id: string) => (await db.$queryRaw<Array<{ reason: string | null }>>(Prisma.sql`
    SELECT ${queuedReasonSql()} AS reason FROM session s
    JOIN runner r ON r.id = s.assigned_runner_id WHERE s.id = ${id}::uuid
  `))[0].reason;
  const epoch = async () => (await readOpenListVersionParts(prisma, ownerId)).epochs.workspace;
  const change = (id: string, data: Prisma.WorkspaceMachineUpdateInput) => db.workspaceMachine.update({ where: { id }, data });
  const claim = () => queue.claimSessionForRunner({ id: b.id });
  const held = async (why: string) => {
    assert.equal(await reason(pinned.id), why);
    assert.equal(await reason(legacy.id), why);
    assert.equal(await claim(), null);
  };

  await held('WORKSPACE_CLONING');
  let before = await epoch();
  await change(ma.id, { cloneState: 'FAILED', workDirFreeBytes: 0n });
  assert.equal(await epoch(), before, 'changes to the other machine do not invalidate the list');
  await change(mb.id, { cloneState: 'CLONING' });
  assert.equal(await epoch(), before, 'same clone reason does not invalidate the list');
  await change(mb.id, { cloneState: 'FAILED' });
  assert.notEqual(await epoch(), before);
  await held('WORKSPACE_CLONE_FAILED');
  await change(mb.id, { cloneState: 'READY' });
  await held('disk_below_floor');
  before = await epoch();
  await change(mb.id, { workDirFreeBytes: 51n * MiB });
  assert.equal(await epoch(), before, 'same side of the disk floor does not invalidate the list');

  const flag = process.env.ORBIT_MULTI_MACHINE_ATTACH;
  process.env.ORBIT_MULTI_MACHINE_ATTACH = 'true';
  t.after(() => {
    if (flag === undefined) delete process.env.ORBIT_MULTI_MACHINE_ATTACH;
    else process.env.ORBIT_MULTI_MACHINE_ATTACH = flag;
  });
  // Keep the mirror consistent with A before exercising the production reorder path.
  await db.workspace.update({ where: { id: workspace.id }, data: { cloneState: 'FAILED', workDirFreeBytes: 0n } });
  await machines.reorder(ownerId, workspace.id, [mb.id, ma.id]);
  assert.equal((await db.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).workDir, '/srv/b');
  await held('disk_below_floor');

  before = await epoch();
  await change(mb.id, { workDirFreeBytes: 200n * MiB });
  // Reorder reconciles a stale mirror first, just like it would for a legacy writer.
  await db.workspace.update({ where: { id: workspace.id }, data: { workDirFreeBytes: 200n * MiB } });
  assert.notEqual(await epoch(), before);
  await machines.reorder(ownerId, workspace.id, [ma.id, mb.id]);
  assert.equal((await db.workspace.findUniqueOrThrow({ where: { id: workspace.id } })).workDir, '/srv/a');
  assert.equal(await reason(pinned.id), null);
  assert.equal(await reason(legacy.id), null);
  const api = new RunnerApiController(
    prisma, queue, quiet,
    new Proxy({}, { get: () => async () => undefined }) as never,
    { issue: async () => 'orchestration-credential' } as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
  );
  // Claude reclaim only returns rows that already have a runtime id.
  await db.session.update({ where: { id: legacy.id }, data: { runtimeSessionId: randomUUID() } });
  const waiting = await api.reclaim({ id: b.id, ownerId });
  assert.equal(waiting.sessions.find(job => job.sessionId === legacy.id)?.workDir, '/srv/b');
  assert.equal((await db.session.findUniqueOrThrow({ where: { id: legacy.id } })).workspaceMachineId, null);
  const oldRunnerClaim = await claim();
  assert.ok(oldRunnerClaim);
  assert.equal(Object.hasOwn(oldRunnerClaim, 'workspaceFreshBase'), false);
  await db.runner.update({ where: { id: b.id }, data: { capabilities: [WORKSPACE_FRESH_BASE_V1] } });
  const capableRunnerClaim = await claim();
  assert.equal(capableRunnerClaim?.workspaceFreshBase, true);
  const claimed = [oldRunnerClaim, capableRunnerClaim];
  assert.deepEqual(new Set(claimed.map(job => job?.sessionId)), new Set([pinned.id, legacy.id]));
  // A reattachment on the same runner must not replace the directory of a held session.
  await change(mb.id, { deletedAt: new Date() });
  await db.workspaceMachine.create({ data: {
    ownerId, workspaceId: workspace.id, runnerId: b.id, position: 1,
    workDir: '/srv/b-replacement', cloneState: 'PENDING',
  } });
  const reclaimed = await api.reclaim({ id: b.id, ownerId });
  assert.deepEqual(new Set(reclaimed.sessions.map(job => job.sessionId)), new Set([pinned.id, legacy.id]));
  for (const job of [...claimed, ...reclaimed.sessions]) {
    assert.equal(job?.workDir, '/srv/b');
    assert.equal(job?.createWorkDir, true);
    assert.equal(job?.autoInitGit, true);
    const env = job?.agent.env;
    assert.equal(env?.SHARED, 'b');
    assert.equal(env?.WORKSPACE_ONLY, 'yes');
    assert.equal(env?.B_ONLY, 'yes');
    assert.equal(env?.A_ONLY, undefined);
    assert.equal(env?.SESSION_WINS, 'session');
  }
  assert.equal((await db.session.findUniqueOrThrow({ where: { id: legacy.id } })).workspaceMachineId, mb.id);
});
