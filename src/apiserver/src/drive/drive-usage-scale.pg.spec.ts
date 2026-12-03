/**
 * Files → Storage on a large account (docs/drive-usage-snapshot-change-plan.md §A.6), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-usage-scale.pg.spec.ts
 *
 * One account with 200,000 version chunks, 10,000 staging chunks and 20,000 attachments. The old statement asked
 * `sha256 NOT IN (SELECT sha256 FROM held)` for every attachment; past work_mem that is a scan of every held content per
 * attachment, and production's largest account did not answer in 300 s. Here the account's first read, which computes
 * its figures, must answer the right ones within 5 s: a ceiling for CI, not the target. DriveUsageWorker's pass() over
 * the same account (§B1.8) settles its stored figure, its time logged, within the same ceiling. Once stored, GET
 * /drive/usage reads the row and counts the attachments (§B2.3): the row within 50 ms, each time logged apart.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { DriveChunksService } from './drive-chunks.service';
import { DriveQuotaService } from './drive-quota.service';
import { DriveUsageStore, DriveUsageWorker } from './drive-usage.service';
import { DriveController } from './drive.controller';
import { DriveService } from './drive.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const VERSION_CHUNKS = 200_000;
const STAGING_CHUNKS = 10_000;
const ATTACHMENTS = 20_000;
const CHUNK = 1000;
const ATTACHMENT = 500;

test('Drive usage: a large account answers within 5 s', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const dir = mkdtempSync(path.join(tmpdir(), 'orbit-drive-usage-scale-'));
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });
  const files = new FilesService(db as never, { dir, storage: 'local' });
  const chunks = new DriveChunksService(db as never, files);
  const drive = new DriveService(db as never);
  const store = new DriveUsageStore(db as never);

  const owner = randomUUID();
  await db.user.create({ data: { id: owner, email: `usage-scale-${RUN}@orbit-drive.invalid`, name: 'usage-scale', passwordHash: 'x' } });
  // One file made as a writer makes it, whose version the seeded chunks join.
  const first = Buffer.from(`first-${RUN}`);
  const sha = createHash('sha256').update(first).digest('hex');
  const handleId = randomUUID();
  const entry = await drive.createFile(owner, { name: 'big.bin', handleId, writer: { kind: 'AGENT' } });
  const staging = await chunks.openStaging(owner, { source: 'TOOL' });
  await chunks.putChunk(owner, staging.id, 0, sha, Readable.from([first]));
  await drive.commit(owner, {
    commitId: randomUUID(), entryId: entry.id, handleId, mode: 'CONTINUE', baseVersionId: entry.currentVersionId,
    chunks: [{ idx: 0, sha256: sha, size: first.length }], stagingId: staging.id, writer: { kind: 'AGENT' },
  });
  const { rows: [{ version_id: versionId }] } = await sql.query<{ version_id: string }>(
    'SELECT current_version_id AS version_id FROM drive_entry WHERE id = $1', [entry.id]);
  const open = await chunks.openStaging(owner, { source: 'TOOL' });

  const hex = (label: string) => `encode(sha256(convert_to('${label}-${RUN}-' || g, 'UTF8')), 'hex')`;
  await sql.query(`
    INSERT INTO file_blob (sha256, size_bytes, storage)
    SELECT ${hex('v')}, ${CHUNK}, 'local' FROM generate_series(1, ${VERSION_CHUNKS}) g
    UNION ALL SELECT ${hex('s')}, ${CHUNK}, 'local' FROM generate_series(1, ${STAGING_CHUNKS}) g
    UNION ALL SELECT ${hex('a')}, ${ATTACHMENT}, 'local' FROM generate_series(1, ${ATTACHMENTS / 2}) g`);
  await sql.query(`
    INSERT INTO drive_version_chunk (version_id, idx, owner_id, "offset", size_bytes, sha256)
    SELECT $1::uuid, g, $2::uuid, ${first.length} + (g - 1)::bigint * ${CHUNK}, ${CHUNK}, ${hex('v')}
      FROM generate_series(1, ${VERSION_CHUNKS}) g`, [versionId, owner]);
  await sql.query(`
    INSERT INTO drive_staging_chunk (staging_id, idx, owner_id, sha256, size_bytes)
    SELECT $1::uuid, g, $2::uuid, ${hex('s')}, ${CHUNK} FROM generate_series(1, ${STAGING_CHUNKS}) g`, [open.id, owner]);
  // Half the attachments hold bytes of their own, half bytes the drive already holds.
  await sql.query(`
    INSERT INTO attachment (id, owner_id, mime_type, size_bytes, file_name, sha256)
    SELECT gen_random_uuid(), $1::uuid, 'application/octet-stream', ${ATTACHMENT}, 'a.bin', ${hex('a')}
      FROM generate_series(1, ${ATTACHMENTS / 2}) g
    UNION ALL
    SELECT gen_random_uuid(), $1::uuid, 'application/octet-stream', ${CHUNK}, 'v.bin', ${hex('v')}
      FROM generate_series(1, ${ATTACHMENTS / 2}) g`, [owner]);
  await sql.query('ANALYZE file_blob, drive_version_chunk, drive_staging_chunk, attachment');

  const driveBytes = first.length + (VERSION_CHUNKS + STAGING_CHUNKS) * CHUNK;

  const otherBytes = (ATTACHMENTS / 2) * ATTACHMENT;

  await t.test('the first read computes the right figures within 5 s', async () => {
    // The writers above flagged the account's row and nothing has computed it: this read does.
    const started = Date.now();
    const { asOf, stale, ...figures } = await files.driveUsage(owner, await store.stored(owner));
    const ms = Date.now() - started;
    t.diagnostic(`driveUsage, computing: ${ms} ms`);
    assert.deepEqual(figures, { totalBytes: driveBytes + otherBytes, driveBytes, trashBytes: 0, otherBytes });
    assert.ok(asOf && stale, 'computed now, and still flagged for the worker');
    assert.ok(ms < 5_000, `driveUsage took ${ms} ms`);
  });

  await t.test('the quota\'s count agrees, within 5 s', async () => {
    const started = Date.now();
    const used = (await new DriveQuotaService(db as never, files, store).usageByOwner(owner)).get(owner);
    const ms = Date.now() - started;
    t.diagnostic(`usageByOwner: ${ms} ms`);
    assert.equal(used, driveBytes);
    assert.ok(ms < 5_000, `usageByOwner took ${ms} ms`);
  });

  await t.test('one pass() of the stored-usage worker settles the account, within 5 s', async () => {
    await sql.query('UPDATE drive_usage SET stale = true WHERE owner_id = $1', [owner]);
    const started = Date.now();
    await new DriveUsageWorker(db as never, { loop: false }).pass();
    const ms = Date.now() - started;
    t.diagnostic(`pass: ${ms} ms over ${VERSION_CHUNKS + STAGING_CHUNKS + 1} chunk rows`);
    const { rows: [row] } = await sql.query<{ drive_bytes: string; trash_bytes: string; stale: boolean }>(
      'SELECT drive_bytes::text, trash_bytes::text, stale FROM drive_usage WHERE owner_id = $1', [owner]);
    assert.deepEqual(row, { drive_bytes: String(driveBytes), trash_bytes: '0', stale: false });
    assert.ok(ms < 5_000, `pass took ${ms} ms`);
  });

  await t.test('GET /drive/usage reads the stored row within 50 ms', async () => {
    const route = new DriveController(null!, null!, null!, null!, null!, files, null!, null!, store);
    const timed = async <T>(read: () => Promise<T>): Promise<[T, number]> => {
      const started = performance.now();
      const answer = await read();
      return [answer, performance.now() - started];
    };
    // Once each first, so no time below is a connection opening or a statement's first plan.
    await route.usage({ userId: owner } as never);
    // The row is one read by its key: the best of five, so a busy host's scheduling is not what is measured.
    let [stored, storedMs] = await timed(() => store.stored(owner));
    for (let again = 0; again < 4; again += 1) {
      const [answer, ms] = await timed(() => store.stored(owner));
      if (ms < storedMs) [stored, storedMs] = [answer, ms];
    }
    const [other, otherMs] = await timed(() => files.otherBytes(owner));
    const [usage, usageMs] = await timed(() => route.usage({ userId: owner } as never));
    t.diagnostic(`stored row: ${storedMs.toFixed(1)} ms; the attachments' share, counted now: ${otherMs.toFixed(1)} ms; GET /drive/usage: ${usageMs.toFixed(1)} ms`);
    assert.deepEqual(usage, { totalBytes: driveBytes + otherBytes, driveBytes, trashBytes: 0, otherBytes, asOf: stored.asOf, stale: false });
    assert.equal(other, otherBytes);
    assert.ok(storedMs < 50, `the stored row took ${storedMs.toFixed(1)} ms`);
  });
});
