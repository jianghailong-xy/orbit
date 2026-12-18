/**
 * A heartbeat's directory probes carry the git remotes a checkout names (`gitRemotes`), and both heartbeat paths
 * write them through the one statement they share (link-heartbeat.ts directoryProbesSql): the link's
 * writeLinkBeatReports and the HTTPS route's writeDirectoryProbes. The remotes are kept per machine, on the
 * reporting runner's `workspace_machine` row (migration 2317_source_remote_missing_and_machine_remotes); the
 * `workspace` row has no such column and keeps only its own probe columns.
 *
 * For each path, step by step: remotes reported are stored (trimmed) on this runner's machine row and on no other
 * runner's; a probe that says nothing of remotes keeps them; a directory that is no repository, or is gone, clears
 * them. The workspace row's own probe columns are written beside them in the same statement.
 *
 * scripts/run-pg-spec.sh src/apiserver/src/runner-api/heartbeat-git-remotes.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PrismaClient, RunnerStatus } from '@prisma/client';
import { Client } from 'pg';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { linkBeatDigests, writeDirectoryProbes, writeLinkBeatReports } from './link-heartbeat';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

let safety: Promise<void> | undefined;
function verifyDisposableDatabase(): Promise<void> {
  if (safety) return safety;
  safety = (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const client = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
    await client.connect();
    try {
      await verifyCoordinatorPgIdentity(client);
    } finally {
      await client.end();
    }
  })();
  return safety;
}

type T = { after: (fn: () => Promise<void> | void) => void };

interface Fixture {
  db: PrismaClient;
  prisma: PrismaService;
  runnerId: string;
  workspaceId: string;
  /** The reporting runner's machine row of the workspace. */
  machineId: string;
  /** Another runner's machine row of the same workspace, which this runner's beats must leave alone. */
  otherMachineId: string;
}

const WORK_DIR = '/srv/hgr';

async function fixture(t: T): Promise<Fixture> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  t.after(() => db.$disconnect());
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const otherRunnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `hgr-${ownerId}@heartbeat-git-remotes.invalid`, name: 'hgr', passwordHash: 'x' } });
  for (const [id, name] of [[runnerId, 'hgr-runner'], [otherRunnerId, 'hgr-other']] as const) {
    await db.runner.create({
      data: { id, ownerId, name, tokenHash: `hash-${id}`, status: RunnerStatus.ONLINE, capabilities: [], lastHeartbeatAt: new Date() },
    });
  }
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'hgr', workDir: WORK_DIR, enabled: true } });
  const machine = await db.workspaceMachine.create({ data: { workspaceId, ownerId, runnerId, workDir: WORK_DIR, position: 0 } });
  const other = await db.workspaceMachine.create({
    data: { workspaceId, ownerId, runnerId: otherRunnerId, workDir: WORK_DIR, position: 1, gitRemotes: { origin: 'https://example.invalid/other.git' } },
  });
  return { db, prisma: db as unknown as PrismaService, runnerId, workspaceId, machineId: machine.id, otherMachineId: other.id };
}

interface Probe { agentId: string; workDir: string; exists: boolean; isGitRepo?: boolean; freeBytes?: number; totalBytes?: number; gitRemotes?: Record<string, string> }

type Beat = (f: Fixture, probes: Probe[]) => Promise<unknown>;

/** The link heartbeat's report write (writeLinkBeatReports), carrying the probes. */
const linkBeat: Beat = (f, probes) => {
  const dto = { agentDirProbes: probes };
  return writeLinkBeatReports(f.prisma, {
    runnerId: f.runnerId, leaseOwner: null, dto: dto as never, reports: ['agentDirProbes'],
    digests: linkBeatDigests(dto as never, {}), storedFacts: {}, storedPlanUsage: null, now: new Date(),
  });
};

/** The HTTPS heartbeat's probe write (runner-api.controller.ts heartbeat). */
const httpsBeat: Beat = (f, probes) => writeDirectoryProbes(f.prisma, f.runnerId, probes);

async function remotesOf(f: Fixture, machineId: string): Promise<unknown> {
  return (await f.db.workspaceMachine.findUniqueOrThrow({ where: { id: machineId } })).gitRemotes;
}

test('0. git_remotes is a column of workspace_machine and not of workspace', { skip }, async (t) => {
  const f = await fixture(t);
  const rows = await f.db.$queryRaw<Array<{ table: string }>>`
    SELECT table_name AS "table" FROM information_schema.columns
     WHERE table_schema = current_schema() AND column_name = 'git_remotes' ORDER BY table_name`;
  assert.deepEqual(rows.map((r) => r.table), ['workspace_machine']);
});

for (const [path, beat] of [['link', linkBeat], ['https', httpsBeat]] as const) {
  test(`1. ${path}: a probe's git remotes land on the reporting machine's row`, { skip, timeout: 60_000 }, async (t) => {
    const f = await fixture(t);
    const probe = (extra: Partial<Probe> = {}): Probe => ({
      agentId: f.workspaceId, workDir: WORK_DIR, exists: true, isGitRepo: true, freeBytes: 5e9, totalBytes: 1e10, ...extra,
    });

    await beat(f, [probe({ gitRemotes: { origin: '  git@example.invalid:app.git ', upstream: 'https://example.invalid/up.git' } })]);
    assert.deepEqual(await remotesOf(f, f.machineId),
      { origin: 'git@example.invalid:app.git', upstream: 'https://example.invalid/up.git' }, 'the remotes were not stored on the machine row');
    assert.deepEqual(await remotesOf(f, f.otherMachineId), { origin: 'https://example.invalid/other.git' },
      'another runner\'s machine row was written');
    const machine = await f.db.workspaceMachine.findUniqueOrThrow({ where: { id: f.machineId } });
    assert.equal(machine.workDirExists, true);
    assert.equal(machine.workDirIsGit, true);
    assert.equal(machine.workDirFreeBytes, 5_000_000_000n);
    const workspace = await f.db.workspace.findUniqueOrThrow({ where: { id: f.workspaceId } });
    assert.equal(workspace.workDirExists, true, 'the workspace row\'s probe columns were not written');
    assert.equal(workspace.workDirIsGit, true);
    assert.equal(workspace.workDirFreeBytes, 5_000_000_000n);
    assert.equal(workspace.workDirTotalBytes, 10_000_000_000n);
    assert.ok(workspace.workDirProbedAt, 'the workspace row has no probe time');

    await beat(f, [probe({ freeBytes: 4e9 })]);
    assert.deepEqual(await remotesOf(f, f.machineId),
      { origin: 'git@example.invalid:app.git', upstream: 'https://example.invalid/up.git' }, 'a probe without remotes dropped them');
    assert.equal((await f.db.workspace.findUniqueOrThrow({ where: { id: f.workspaceId } })).workDirFreeBytes, 4_000_000_000n);

    await beat(f, [probe({ gitRemotes: {} })]);
    assert.deepEqual(await remotesOf(f, f.machineId), {}, 'a checkout with no remotes is not recorded as having none');

    await beat(f, [probe({ gitRemotes: { origin: 'https://example.invalid/app.git' } })]);
    await beat(f, [probe({ isGitRepo: false })]);
    assert.equal(await remotesOf(f, f.machineId), null, 'a directory that is no repository kept its remotes');

    await beat(f, [probe({ gitRemotes: { origin: 'https://example.invalid/app.git' } })]);
    await beat(f, [probe({ exists: false, isGitRepo: undefined, freeBytes: undefined, totalBytes: undefined })]);
    assert.equal(await remotesOf(f, f.machineId), null, 'a directory that is gone kept its remotes');
    assert.equal((await f.db.workspace.findUniqueOrThrow({ where: { id: f.workspaceId } })).workDirExists, false);
    assert.deepEqual(await remotesOf(f, f.otherMachineId), { origin: 'https://example.invalid/other.git' });
  });
}
