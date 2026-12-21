/**
 * A wiki chat (`session.wiki_chat_space_id`) is in no session list, on real PostgreSQL: not in the flat list's
 * Open, Completed, All or Trash, not in `GET /sessions/listing`, not in a workspace's sidebar tally, and Empty
 * Trash leaves it alone. It is listed beside its space's wiki and still read by its id.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/session-list-wiki-chat.pg.spec.ts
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

(URL ? test : test.skip)('a wiki chat is in no session list', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  const db = prismaClientFor(URL);
  t.after(async () => { await db.$disconnect(); await client.end(); });
  await verifyCoordinatorPgIdentity(client);

  const ownerId = randomUUID(), runnerId = randomUUID(), workspaceId = randomUUID(), spaceId = randomUUID();
  await db.user.create({ data: { id: ownerId, name: 'test', email: `${ownerId}@wiki-chat-list.invalid`, passwordHash: 'test' } });
  await db.runner.create({ data: { id: runnerId, ownerId, name: 'test', tokenHash: randomUUID(), status: RunnerStatus.ONLINE } });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'a', workDir: '/a' } });
  await db.wikiSpace.create({ data: { id: spaceId, ownerId, slug: `wiki-chat-list-${spaceId}`, title: 'Wiki' } });
  const session = async (extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await db.session.create({ data: { id, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId,
      title: 'test', prompt: 'test', turnState: null, finishedAt: new Date(), ...extra } });
    return id;
  };
  const wiki = { wikiChatSpaceId: spaceId };
  const open = await session();
  const completed = await session({ completedAt: new Date() });
  const trashed = await session({ deletedAt: new Date() });
  const wikiOpen = await session({ ...wiki, turnState: 'IN_FLIGHT', finishedAt: null });
  const wikiCompleted = await session({ ...wiki, completedAt: new Date() });
  const wikiTrashed = await session({ ...wiki, deletedAt: new Date() });

  const realtime = new RealtimeService(db as never, {} as never);
  const sessions = new SessionsService(db as never, { notifySessionQueued() {} } as never, realtime as never);
  const ids = (rows: unknown) => (rows as Array<{ id: string }>).map((row) => row.id).sort();

  assert.deepEqual(ids(await sessions.list(ownerId, { workspaceId, view: 'open' })), [open]);
  assert.deepEqual(ids(await sessions.list(ownerId, { workspaceId, view: 'completed' })), [completed]);
  assert.deepEqual(ids(await sessions.list(ownerId, { workspaceId, view: 'all' })), [open, completed].sort());
  assert.deepEqual(ids(await sessions.list(ownerId, { workspaceId, view: 'trash' })), [trashed]);

  for (const view of ['open', 'completed', 'all'] as const) {
    const listing = await sessions.sessionListing(ownerId, { workspaceId, view, folderId: null, limit: 50, after: null });
    const listed = (listing as { entries: Array<{ kind: string; session?: { id: string } }> }).entries
      .flatMap((entry) => entry.session ? [entry.session.id] : []);
    for (const id of [wikiOpen, wikiCompleted]) assert.ok(!listed.includes(id), `listing ${view} leaves the wiki chat out`);
  }

  // The running wiki chat is in no sidebar tally.
  const counts = (await sessions.workspaceSessionCounts(ownerId)).find((row) => row.workspaceId === workspaceId);
  assert.equal(counts?.active ?? 0, 0);

  // Empty Trash takes what Trash lists, and nothing it does not.
  assert.deepEqual(await sessions.emptyTrash(ownerId, workspaceId), { purged: 1 });
  assert.equal(await db.session.count({ where: { id: wikiTrashed } }), 1);
  assert.equal(await db.session.count({ where: { id: trashed } }), 0);

  // Still read by its id, as the wiki's own chat list and a link card do.
  assert.deepEqual(ids(await sessions.listRowsByIds(ownerId, [wikiOpen])), [wikiOpen]);
});
