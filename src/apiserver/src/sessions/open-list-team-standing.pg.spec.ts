import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from 'pg';
import type { WorkViewer } from '../auth/work-visibility';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { SessionsService } from './sessions.service';

/**
 * A team's Open list read with `since=`, as a phone polls it: who sees a session and who is in charge of it is part of
 * its row, so sharing it, or putting somebody else in charge, comes back as that row and nothing else.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/open-list-team-standing.pg.spec.ts
 */
const URL = process.env.COORDINATOR_PG_URL;

test('sharing work and putting somebody else in charge of it move the rows that say so', { skip: !URL }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  t.after(() => sql.end());
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  t.after(() => db.$disconnect());

  const [team, me, mei] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [me, mei]) {
    await db.user.create({ data: { id, email: `${id}@team-standing.invalid`, name: 'member', passwordHash: 'x' } });
  }
  await sql.query(`INSERT INTO account (id, kind, plan, name, slug) VALUES ($1, 'TEAM', 'TEAM', 'Acme', $2)`, [team, `acme-${team}`]);
  const theirs = { ownerId: team, requestedById: me, responsibleId: me, visibility: 'PRIVATE' as const };
  const task = await db.task.create({ data: { ...theirs, title: 'Fix the redirect', creatorId: me, creatorType: 'USER', completionCriterion: 'EVIDENCE_JUDGMENT' } });
  const session = async (title: string, taskId?: string) => (await db.session.create({
    data: { ...theirs, creatorId: me, title, prompt: 'p', turnState: null, dispatchOrigin: 'USER', taskId },
  })).id;
  const [alone, ofTask] = [await session('Alone'), await session('Of the task', task.id)];
  await session('Untouched');

  const sessions = new SessionsService(db as unknown as PrismaService, {} as never, {} as never);
  const viewer: WorkViewer = { ownerId: team, people: [me], mine: me };
  type Row = { id: string; visibility?: string; responsibleId?: string | null };
  let cursor = '';
  const read = async () => {
    const delta = await sessions.listOpenSince(viewer, {}, cursor);
    cursor = delta.cursor;
    const rows = (delta.full ? delta.sessions : delta.upserts) as unknown as Row[];
    return { full: delta.full, rows: rows.map(({ id, visibility, responsibleId }) => ({ id, visibility, responsibleId })) };
  };

  const first = await read();
  assert.equal(first.full, true);
  assert.deepEqual(new Set(first.rows.map((row) => row.visibility)), new Set(['PRIVATE']));

  await sql.query(`UPDATE session SET visibility = 'TEAM' WHERE id = $1`, [alone]);
  assert.deepEqual(await read(), { full: false, rows: [{ id: alone, visibility: 'TEAM', responsibleId: me }] });

  await sql.query(`UPDATE task SET visibility = 'TEAM' WHERE id = $1`, [task.id]);
  assert.deepEqual(await read(), { full: false, rows: [{ id: ofTask, visibility: 'TEAM', responsibleId: me }] },
    'a session of a task goes by the task');

  await sql.query(`UPDATE session SET responsible_id = $2 WHERE id = $1`, [alone, mei]);
  assert.deepEqual(await read(), { full: false, rows: [{ id: alone, visibility: 'TEAM', responsibleId: mei }] });

  assert.deepEqual(await read(), { full: false, rows: [] });
});
