/**
 * Empty Trash (`SessionsService.emptyTrash`, `DELETE /sessions/trash?workspaceId=`), on real PostgreSQL:
 * it permanently deletes exactly what that workspace's Trash lists — every trashed conversation there — and
 * leaves alone an Open or Completed session, another workspace's Trash, another owner's, and a scheduled
 * run's session (listed only in Scheduled runs, never in Trash).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/session-empty-trash.pg.spec.ts
 *
 * Not destructive: every row is made here under fresh ids.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { RunnerStatus } from '@prisma/client';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;

(URL ? test : test.skip)("Empty Trash deletes one workspace's trashed sessions and nothing else", async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  const db = prismaClientFor(URL);
  t.after(async () => { await db.$disconnect(); await client.end(); });
  await verifyCoordinatorPgIdentity(client);

  const owner = async () => {
    const ownerId = randomUUID(), runnerId = randomUUID(), workspaceId = randomUUID(), otherWorkspaceId = randomUUID();
    await db.user.create({ data: { id: ownerId, name: 'test', email: `${ownerId}@empty-trash.invalid`, passwordHash: 'test' } });
    await db.runner.create({ data: { id: runnerId, ownerId, name: 'test', tokenHash: randomUUID(), status: RunnerStatus.ONLINE } });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'a', workDir: '/a' } });
    await db.workspace.create({ data: { id: otherWorkspaceId, ownerId, runnerId, name: 'b', workDir: '/b' } });
    const session = async (ws: string, extra: Record<string, unknown> = {}) => {
      const id = randomUUID();
      await db.session.create({ data: { id, ownerId, creatorId: ownerId, workspaceId: ws, assignedRunnerId: runnerId,
        title: 'test', prompt: 'test', turnState: null, finishedAt: new Date(), ...extra } });
      return id;
    };
    return { ownerId, workspaceId, otherWorkspaceId, session };
  };
  const me = await owner();
  const someoneElse = await owner();
  const trashed = { deletedAt: new Date(), completedAt: new Date() };
  const inTrash = [await me.session(me.workspaceId, trashed), await me.session(me.workspaceId, { deletedAt: new Date() })];
  const open = await me.session(me.workspaceId);
  const completed = await me.session(me.workspaceId, { completedAt: new Date() });
  const otherWorkspace = await me.session(me.otherWorkspaceId, trashed);
  const scheduledRun = await me.session(me.workspaceId, { ...trashed, runSource: 'SCHEDULE' });
  const notMine = await someoneElse.session(someoneElse.workspaceId, trashed);

  const realtime = new RealtimeService(db as never, {} as never);
  const sessions = new SessionsService(db as never, { notifySessionQueued() {} } as never, realtime as never);
  // What the Trash list shows is what goes.
  const listed = await sessions.list(me.ownerId, { workspaceId: me.workspaceId, view: 'trash' });
  assert.equal((listed as unknown[]).length, inTrash.length);

  assert.deepEqual(await sessions.emptyTrash(me.ownerId, me.workspaceId), { purged: 2 });
  for (const id of inTrash) assert.equal(await db.session.count({ where: { id } }), 0, 'a trashed session in the workspace is gone');
  for (const id of [open, completed, otherWorkspace, scheduledRun, notMine]) {
    assert.equal(await db.session.count({ where: { id } }), 1, 'everything outside that Trash stays');
  }
  // Emptied again, there is nothing left to take.
  assert.deepEqual(await sessions.emptyTrash(me.ownerId, me.workspaceId), { purged: 0 });
  // Another owner's workspace id empties nothing of theirs.
  assert.deepEqual(await sessions.emptyTrash(me.ownerId, someoneElse.workspaceId), { purged: 0 });
  assert.equal(await db.session.count({ where: { id: notMine } }), 1);
});
