/**
 * Migration 1840 (prisma/migrations/1840_drive_sync_handled_backfill): the failures a clean sync had already fixed
 * before 1790 shipped are marked handled, with the clean sync's end; nothing else is. Seeded on a database the harness
 * migrated from empty, so the file is run again here, against rows written as they stood before 1790:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-sync-handled-backfill.pg.spec.ts
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const MIGRATION = path.resolve(__dirname, '../../prisma/migrations/1840_drive_sync_handled_backfill/migration.sql');

test('Migration 1840: failed syncs a later clean sync fixed are handled', { skip: !URL, timeout: 120_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  t.after(() => sql.end().catch(() => undefined));
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  t.after(() => db.$disconnect().catch(() => undefined));

  const account = async (name: string) =>
    (await db.user.create({ data: { email: `${name}-${RUN}@drive-sync-backfill.invalid`, name, passwordHash: 'x' } })).id;
  const alice = await account('alice');
  const bob = await account('bob');
  const runnerOf = async (ownerId: string) =>
    (await db.runner.create({ data: { ownerId, name: `laptop-${RUN}-${ownerId.slice(0, 4)}`, tokenHash: randomUUID() } })).id;
  const runners = new Map([[alice, await runnerOf(alice)], [bob, await runnerOf(bob)]]);

  const at = (minute: number) => new Date(Date.UTC(2026, 10, 26, 16, minute));
  const row = async (ownerId: string, sourceName: string, destPath: string, start: number, end: number | null,
    status: string, failedCount: number) =>
    (await db.driveSync.create({
      data: {
        ownerId, runnerId: runners.get(ownerId)!, sourceName, destPath, status, failedCount,
        startedAt: at(start), updatedAt: at(end ?? start), endedAt: end === null ? null : at(end),
      },
    })).id;

  // What production had: 4 failed, then the same sync again, clean.
  const failed = await row(alice, 'anime-stage', '/Video', 26, 51, 'DONE', 4);
  const broken = await row(alice, 'anime-stage', '/Video', 20, 25, 'FAILED', 0);
  const clean = await row(alice, 'anime-stage', '/Video', 51, 58, 'DONE', 0);
  // Left as they are: a failure after the clean sync, one elsewhere, another account's, one with only failing retries,
  // one still running when the clean one ended, and the clean one itself.
  const after = await row(alice, 'anime-stage', '/Video', 59, 59, 'DONE', 1);
  const elsewhere = await row(alice, 'anime-stage', '/Other', 0, 1, 'DONE', 2);
  const bobs = await row(bob, 'anime-stage', '/Video', 0, 1, 'DONE', 2);
  const unfixed = await row(alice, 'books-stage', '/Books', 0, 1, 'DONE', 3);
  await row(alice, 'books-stage', '/Books', 2, 3, 'DONE', 1);
  await row(alice, 'books-stage', '/Books', 4, 5, 'STOPPED', 0);
  const overlapping = await row(alice, 'covers', '/Covers', 0, 30, 'DONE', 1);
  await row(alice, 'covers', '/Covers', 10, 20, 'DONE', 0);
  const running = await row(alice, 'covers', '/Covers', 1, null, 'UPLOADING', 1);

  const migration = readFileSync(MIGRATION, 'utf8');
  await sql.query(migration);
  const handledAt = async (id: string) => (await db.driveSync.findUniqueOrThrow({ where: { id } })).handledAt;

  assert.equal((await handledAt(failed))?.toISOString(), at(58).toISOString(), "handled at the clean sync's end");
  assert.equal((await handledAt(broken))?.toISOString(), at(58).toISOString(), 'a sync that failed whole too');
  for (const [what, id] of Object.entries({ clean, after, elsewhere, bobs, unfixed, overlapping, running })) {
    assert.equal(await handledAt(id), null, `${what} is left as it is`);
  }

  const before = await sql.query('SELECT count(*) FROM "drive_sync" WHERE "handled_at" IS NOT NULL');
  await sql.query(migration);
  const again = await sql.query('SELECT count(*) FROM "drive_sync" WHERE "handled_at" IS NOT NULL');
  assert.equal(again.rows[0].count, before.rows[0].count, 'a second run changes nothing');
  assert.equal((await handledAt(failed))?.toISOString(), at(58).toISOString());
});
