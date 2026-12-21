/**
 * The stored Drive usage (docs/drive-usage-snapshot-change-plan.md §B1.8, §B2.3): drive_usage, the writers' flag,
 * DriveUsageWorker and DriveUsageStore, over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-usage-stored.pg.spec.ts
 *
 *   T-B1.1 each kind of write leaves the account's row stale; one pass() settles it to the figure computed live, and
 *          clears stale;
 *   T-B1.2 a write committed between the claim and the settle leaves the row stale with the old figure; the next pass()
 *          settles the live one;
 *   T-B1.3 a flag against a claim's held row lock waits, then sets stale (D6);
 *   T-B1.4 an account's first flag makes its row, stale and never computed; pass() computes it;
 *   T-B1.5 a flag for an account already purged writes nothing and throws nothing; a purge takes the account's row;
 *   T-B1.6 two pass() calls at once compute each flagged account once, and settle every account right;
 *   T-B1.7 a computation that throws leaves the row stale;
 *   T-B1.8 a row computed more than 6 hours ago, not stale, is claimed; one computed 5 hours ago is not;
 *   T-B2.1 GET /drive/usage answers the stored figures with asOf and stale, whatever was written since: a Drive
 *          write and an attachment are both counted by the next pass(), not before;
 *   T-B2.2 an account with no row is computed once and gets a row; so does one whose Drive holds nothing;
 *   T-B2.3 a write committed during that first computation leaves the row stale, and the answer says so;
 *   T-B2.4 a computation the worker settled past does not overwrite the worker's figure;
 *   T-B2b.1 an attachment uploaded flags the row, and the next pass() counts it;
 *   T-B2b.2 an attachment the retention sweep expires flags the row, and the next pass() stops counting it;
 *   T-B2b.3 migration 2197, run on the table as 2196 left it: it adds other_bytes, flags every row and fills its share,
 *           and makes a flagged row for an account that has unexpired attachments and none.
 *
 * Every worker here is built with loop: false and driven by pass(). Not destructive: every row belongs to users this
 * run creates (a pass also settles any other due row it finds, as production's does).
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { FILE_UPLOAD_RETENTION } from '../files/file-retention';
import { FileRetentionSweep } from '../files/file-retention-sweep';
import { uploadTempDir, writeHashedTempFile } from '../files/file-store';
import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { DriveChunksService } from './drive-chunks.service';
import { DriveUploadsService } from './drive-uploads.service';
import { flagDriveUsage, usageFiguresSql } from './drive-usage-sql';
import { DriveUsageStore, DriveUsageWorker, type DriveUsageWorkerOptions } from './drive-usage.service';
import { DriveController } from './drive.controller';
import { DRIVE_TRASH_BATCH, DriveService } from './drive.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const AGENT = { kind: 'AGENT' } as const;

interface Row {
  drive_bytes: string;
  trash_bytes: string;
  computed_at: Date | null;
  stale: boolean;
}

test('Drive usage: the stored figure, flagged by every writer and kept by the worker', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const dir = mkdtempSync(path.join(tmpdir(), 'orbit-drive-usage-stored-'));
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });
  const files = new FilesService(db as never, { dir, storage: 'local' });
  const chunks = new DriveChunksService(db as never, files);
  const drive = new DriveService(db as never);
  const uploads = new DriveUploadsService(db as never, drive, chunks);
  const sweep = new FileRetentionSweep(db as never, files);
  const workerWith = (options: Omit<DriveUsageWorkerOptions, 'loop'> = {}) => new DriveUsageWorker(db as never, { loop: false, ...options });
  const worker = workerWith();

  const account = async (name: string) => {
    const id = randomUUID();
    await db.user.create({ data: { id, email: `${name}-${RUN}@orbit-drive.invalid`, name, passwordHash: 'x' } });
    return id;
  };
  let made = 0;
  const bytesOf = (label: string, size = 100) => Buffer.from(`${label}-${RUN}-${(made += 1)}-`.padEnd(size, 'x'));
  const rowOf = async (owner: string): Promise<Row | undefined> =>
    (await sql.query<Row>('SELECT drive_bytes::text, trash_bytes::text, computed_at, stale FROM drive_usage WHERE owner_id = $1', [owner])).rows[0];
  /** The account's stored attachments' share, as its row has it. */
  const otherOf = async (owner: string) =>
    Number((await sql.query<{ other: string }>('SELECT other_bytes::text AS other FROM drive_usage WHERE owner_id = $1', [owner])).rows[0]?.other);
  /** The account's Drive, Trash and attachment bytes computed now, whatever its row says. */
  const liveOf = async (owner: string) => {
    const [live] = await db.$queryRaw<Array<{ drive: bigint; trash: bigint; other: bigint }>>(usageFiguresSql(owner));
    return { driveBytes: Number(live.drive), trashBytes: Number(live.trash), otherBytes: Number(live.other) };
  };
  /** The row as the worker settles it, against the live figure. */
  const assertSettled = async (owner: string, label: string) => {
    const row = await rowOf(owner);
    const live = await liveOf(owner);
    assert.ok(row, `${label}: no row`);
    assert.deepEqual(
      { drive: Number(row.drive_bytes), trash: Number(row.trash_bytes), other: await otherOf(owner), stale: row.stale, computed: row.computed_at !== null },
      { drive: live.driveBytes, trash: live.trashBytes, other: live.otherBytes, stale: false, computed: true },
      `${label}: the stored figure is the live one`,
    );
  };

  /** Bytes put into a new staging of the account, as a writer sends them. */
  const staged = async (owner: string, parts: Buffer[]) => {
    const staging = await chunks.openStaging(owner, { source: 'TOOL' });
    for (const [idx, part] of parts.entries()) await chunks.putChunk(owner, staging.id, idx, sha256(part), Readable.from([part]));
    return staging.id;
  };
  /** A file with these bytes, as a writer makes it. */
  const fileWith = async (owner: string, name: string, parts: Buffer[], parentId?: string) => {
    const handleId = randomUUID();
    const entry = await drive.createFile(owner, { name, handleId, parentId, writer: AGENT });
    const stagingId = await staged(owner, parts);
    await drive.commit(owner, {
      commitId: randomUUID(), entryId: entry.id, handleId, mode: 'CONTINUE', baseVersionId: entry.currentVersionId,
      chunks: parts.map((part, idx) => ({ idx, sha256: sha256(part), size: part.length })), stagingId, writer: AGENT,
    });
    return entry.id;
  };
  const overwrite = async (owner: string, entryId: string, part: Buffer) => {
    const stagingId = await staged(owner, [part]);
    return drive.commit(owner, {
      commitId: randomUUID(), entryId, mode: 'OVERWRITE', chunks: [{ idx: 0, sha256: sha256(part), size: part.length }], stagingId, writer: AGENT,
    });
  };

  // ── T-B1.1 ────────────────────────────────────────────────────────────────────────────────
  const owner = await account('stored-owner');
  /**
   * One kind of write: what it needs made first (and settled), then the write alone, which must leave the row stale;
   * then one pass, which must settle it to the live figure.
   */
  const kind = async <T>(label: string, prepare: () => Promise<T>, write: (prepared: T) => Promise<unknown>, who = owner) => {
    await t.test(`T-B1.1 ${label}: the row is stale, and one pass() settles it`, async () => {
      const prepared = await prepare();
      await worker.pass();
      await assertSettled(who, `${label}, before`);
      await write(prepared);
      assert.equal((await rowOf(who))?.stale, true, `${label}: the write flagged the row`);
      await worker.pass();
      await assertSettled(who, `${label}, after`);
    });
  };

  let fileId = '';
  await kind('commit of a new file', async () => {
    const handleId = randomUUID();
    const entry = await drive.createFile(owner, { name: 'new.bin', handleId, writer: AGENT });
    const part = bytesOf('new');
    return { entry, handleId, part, stagingId: await staged(owner, [part]) };
  }, async ({ entry, handleId, part, stagingId }) => {
    fileId = entry.id;
    await drive.commit(owner, {
      commitId: randomUUID(), entryId: entry.id, handleId, mode: 'CONTINUE', baseVersionId: entry.currentVersionId,
      chunks: [{ idx: 0, sha256: sha256(part), size: part.length }], stagingId, writer: AGENT,
    });
  });

  let replacedVersionId = '';
  await kind('commit OVERWRITE', async () => {
    const part = bytesOf('overwrite');
    return { part, stagingId: await staged(owner, [part]) };
  }, async ({ part, stagingId }) => {
    const result = await drive.commit(owner, {
      commitId: randomUUID(), entryId: fileId, mode: 'OVERWRITE', chunks: [{ idx: 0, sha256: sha256(part), size: part.length }], stagingId, writer: AGENT,
    });
    replacedVersionId = result.replacedVersionId!;
    assert.ok(replacedVersionId, 'the overwrite replaced a version');
  });

  await kind('commit APPEND with replaceTail', async () => {
    const current = (await db.driveEntry.findUniqueOrThrow({ where: { id: fileId } })).currentVersionId!;
    const tail = await db.driveVersionChunk.findFirstOrThrow({ where: { versionId: current }, orderBy: { idx: 'desc' } });
    const part = bytesOf('append', 150);
    return { current, tail, part, stagingId: await staged(owner, [part]) };
  }, async ({ current, tail, part, stagingId }) => {
    await drive.commit(owner, {
      commitId: randomUUID(), entryId: fileId, mode: 'APPEND', baseVersionId: current,
      replaceTail: { idx: tail.idx, oldSha256: tail.sha256 }, chunks: [{ idx: tail.idx, sha256: sha256(part), size: part.length }],
      stagingId, writer: AGENT,
    });
  });

  await kind('a replacing rename (renameOnto)', async () => ({
    source: await fileWith(owner, 'source.bin', [bytesOf('source')]),
    target: await fileWith(owner, 'target.bin', [bytesOf('target')]),
  }), async ({ source }) => {
    await drive.rename(owner, source, { name: 'target.bin', replace: true });
  });

  let fileGroupId = '';
  await kind('a file to Trash', async () => fileWith(owner, 'trashed.bin', [bytesOf('trashed')]), async (id) => {
    fileGroupId = (await drive.moveToTrash(owner, id)).trashGroupId;
  });

  await kind(`a folder of more than ${DRIVE_TRASH_BATCH} entries to Trash`, async () => {
    const folder = await drive.createFolder(owner, { name: 'big' });
    const blob = bytesOf('big-folder', 64);
    await sql.query(`INSERT INTO file_blob (sha256, size_bytes, storage) VALUES ($1, $2, 'local') ON CONFLICT DO NOTHING`, [sha256(blob), blob.length]);
    await sql.query('BEGIN');
    await sql.query(
      `INSERT INTO drive_entry (id, owner_id, parent_id, kind, name, current_version_id, size_bytes, last_writer_kind)
       SELECT gen_random_uuid(), $1, $2, 'FILE', 'f' || i || '.bin', gen_random_uuid(), $3, 'OWNER' FROM generate_series(1, $4) i`,
      [owner, folder.id, blob.length, DRIVE_TRASH_BATCH + 50],
    );
    await sql.query(
      `INSERT INTO drive_version (id, owner_id, entry_id, size_bytes, chunk_count, writer_kind)
       SELECT current_version_id, owner_id, id, size_bytes, 1, 'OWNER' FROM drive_entry WHERE owner_id = $1 AND parent_id = $2`,
      [owner, folder.id],
    );
    await sql.query(
      `INSERT INTO drive_version_chunk (version_id, idx, owner_id, "offset", size_bytes, sha256)
       SELECT current_version_id, 0, owner_id, 0, size_bytes, $3 FROM drive_entry WHERE owner_id = $1 AND parent_id = $2`,
      [owner, folder.id, sha256(blob)],
    );
    await sql.query('COMMIT');
    // Seeded rows flag nothing: a writer's flag is what this asks of the trash.
    await flagDriveUsage(db as never, [owner]);
    return folder.id;
  }, async (folderId) => {
    await drive.moveToTrash(owner, folderId);
    const left = await db.driveEntry.count({ where: { ownerId: owner, parentId: folderId, trashedAt: null } });
    assert.equal(left, 0, 'the whole folder went to Trash, past one batch');
  });

  await kind('restore of a group', async () => fileGroupId, async (groupId) => {
    await drive.restoreGroup(owner, groupId);
  });

  await kind('restore of one item', async () => {
    const folder = await drive.createFolder(owner, { name: 'two' });
    const one = await fileWith(owner, 'one.bin', [bytesOf('one')], folder.id);
    await fileWith(owner, 'other.bin', [bytesOf('other')], folder.id);
    const { trashGroupId } = await drive.moveToTrash(owner, folder.id);
    return { trashGroupId, one };
  }, async ({ trashGroupId, one }) => {
    await drive.restoreItem(owner, trashGroupId, one);
  });

  await kind('restore of a version as CURRENT', async () => replacedVersionId, async (versionId) => {
    await drive.restoreVersion(owner, versionId, 'CURRENT');
  });

  await kind('restore of a version as COPY', async () => {
    const id = await fileWith(owner, 'copied.bin', [bytesOf('copied-1')]);
    return (await overwrite(owner, id, bytesOf('copied-2'))).replacedVersionId!;
  }, async (versionId) => {
    await drive.restoreVersion(owner, versionId, 'COPY');
  });

  await kind('delete of a version', async () => {
    const id = await fileWith(owner, 'versioned.bin', [bytesOf('versioned-1')]);
    return (await overwrite(owner, id, bytesOf('versioned-2'))).replacedVersionId!;
  }, async (versionId) => {
    await drive.deleteVersion(owner, versionId);
  });

  await kind('delete of a group', async () => (await drive.moveToTrash(owner, await fileWith(owner, 'gone.bin', [bytesOf('gone')]))).trashGroupId,
    async (groupId) => {
      await drive.deleteGroup(owner, groupId);
    });

  await kind('Empty Trash', async () => {
    await drive.moveToTrash(owner, await fileWith(owner, 'emptied.bin', [bytesOf('emptied')]));
  }, async () => {
    await drive.emptyTrash(owner);
    assert.equal((await liveOf(owner)).trashBytes, 0, 'Trash is empty');
  });

  await kind('a chunk put', async () => chunks.openStaging(owner, { source: 'TOOL' }), async (staging) => {
    const part = bytesOf('chunk');
    await chunks.putChunk(owner, staging.id, 0, sha256(part), Readable.from([part]));
  });

  await kind('an upload abandoned', async () => {
    const part = bytesOf('abandoned');
    const upload = await uploads.open(owner, { name: 'abandoned.bin', size: part.length });
    await chunks.putChunk(owner, upload.id, 0, sha256(part), Readable.from([part]));
    return upload.id;
  }, async (id) => {
    await uploads.abandon(owner, id);
  });

  await kind('the retention sweep removing an idle staging', async () => {
    const stagingId = await staged(owner, [bytesOf('idle')]);
    await sql.query(`UPDATE drive_staging SET touched_at = now() - interval '8 days' WHERE id = $1`, [stagingId]);
    return stagingId;
  }, async (stagingId) => {
    const done = await sweep.sweep();
    assert.ok(done.stagingsRemoved >= 1, `removed ${done.stagingsRemoved}`);
    assert.equal(await db.driveStaging.count({ where: { id: stagingId } }), 0);
  });

  await t.test('T-B1.1 a plain rename moves no byte and flags nothing', async () => {
    const id = await fileWith(owner, 'plain.bin', [bytesOf('plain')]);
    await worker.pass();
    await drive.rename(owner, id, { name: 'plainer.bin' });
    assert.equal((await rowOf(owner))?.stale, false);
  });

  // ── T-B1.2 ────────────────────────────────────────────────────────────────────────────────
  await t.test('T-B1.2 a write committed during a recompute leaves the row stale; the next pass() settles it', async () => {
    const who = await account('stored-during');
    await fileWith(who, 'first.bin', [bytesOf('during-first')]);
    const before = await liveOf(who);
    let wrote = false;
    const held = workerWith({
      afterCompute: async (ownerId) => {
        if (ownerId !== who || wrote) return;
        wrote = true;
        await fileWith(who, 'second.bin', [bytesOf('during-second', 300)]);
      },
    });
    await held.pass();
    assert.ok(wrote, 'the write ran between the computation and the settle');
    const row = await rowOf(who);
    assert.deepEqual(
      { drive: Number(row?.drive_bytes), trash: Number(row?.trash_bytes), stale: row?.stale },
      { drive: before.driveBytes, trash: before.trashBytes, stale: true },
      'the old snapshot\'s figure, flagged',
    );
    await worker.pass();
    await assertSettled(who, 'after the next pass');
    assert.equal(Number((await rowOf(who))?.drive_bytes), before.driveBytes + 300);
  });

  // ── T-B1.3 ────────────────────────────────────────────────────────────────────────────────
  await t.test('T-B1.3 a flag against a claim\'s held row lock waits, then sets stale', async () => {
    const who = await account('stored-held');
    await fileWith(who, 'held.bin', [bytesOf('held')]);
    await worker.pass();
    await flagDriveUsage(db as never, [who]);
    assert.equal((await rowOf(who))?.stale, true);
    const claim = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await claim.connect();
    try {
      // The claim's own statement, held open: the row locked and stale cleared, not yet committed.
      await claim.query('BEGIN');
      const claimed = await claim.query(
        `WITH due AS (SELECT owner_id FROM drive_usage WHERE owner_id = $1 AND stale FOR UPDATE SKIP LOCKED)
         UPDATE drive_usage u SET stale = false FROM due WHERE u.owner_id = due.owner_id RETURNING u.owner_id`,
        [who],
      );
      assert.equal(claimed.rowCount, 1);
      let settled = false;
      const flag = flagDriveUsage(db as never, [who]).then(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(settled, false, 'the flag waits on the claim\'s row lock');
      const waiting = await sql.query(
        `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%INSERT INTO "drive_usage"%'`,
      );
      assert.equal(waiting.rowCount, 1, 'the flag is waiting for a lock');
      await claim.query('COMMIT');
      await flag;
      assert.equal((await rowOf(who))?.stale, true, 'it re-checked the row after the claim committed, and set stale');
    } finally {
      await claim.query('ROLLBACK').catch(() => undefined);
      await claim.end();
    }
  });

  // ── T-B1.4 ────────────────────────────────────────────────────────────────────────────────
  await t.test('T-B1.4 an account\'s first flag makes its row, stale and never computed; pass() computes it', async () => {
    const who = await account('stored-first');
    assert.equal(await rowOf(who), undefined);
    await fileWith(who, 'first.bin', [bytesOf('first', 250)]);
    const row = await rowOf(who);
    assert.ok(row, 'the first write made the row');
    await sql.query('UPDATE drive_usage SET stale = true, computed_at = NULL, drive_bytes = 0 WHERE owner_id = $1', [who]);
    const fresh = await account('stored-first-flag');
    await flagDriveUsage(db as never, [fresh]);
    assert.deepEqual(
      { ...(await rowOf(fresh)) },
      { drive_bytes: '0', trash_bytes: '0', computed_at: null, stale: true },
    );
    await worker.pass();
    await assertSettled(who, 'a row never computed');
    await assertSettled(fresh, 'an account with an empty Drive');
    assert.equal(Number((await rowOf(who))?.drive_bytes), 250);
  });

  // ── T-B1.5 ────────────────────────────────────────────────────────────────────────────────
  await t.test('T-B1.5 a flag for a purged account writes nothing and throws nothing; a purge takes the row', async () => {
    const gone = randomUUID();
    await flagDriveUsage(db as never, [gone]);
    assert.equal(await rowOf(gone), undefined);
    const who = await account('stored-purged');
    await fileWith(who, 'purged.bin', [bytesOf('purged')]);
    await worker.pass();
    assert.ok(await rowOf(who));
    await sql.query('DELETE FROM "user" WHERE id = $1', [who]);
    assert.equal(await rowOf(who), undefined, 'the row went with its account');
    await flagDriveUsage(db as never, [who]);
    assert.equal(await rowOf(who), undefined);
  });

  // ── T-B1.6 ────────────────────────────────────────────────────────────────────────────────
  await t.test('T-B1.6 two passes at once compute each flagged account once', async () => {
    const accounts: string[] = [];
    for (let i = 0; i < 45; i += 1) {
      const who = await account(`stored-two-${i}`);
      await fileWith(who, 'two.bin', [bytesOf(`two-${i}`)]);
      accounts.push(who);
    }
    await worker.pass();
    for (const who of accounts) await fileWith(who, 'more.bin', [bytesOf('more')]);
    const computed = new Map<string, number>();
    const counting = () => workerWith({
      afterCompute: async (ownerId) => {
        computed.set(ownerId, (computed.get(ownerId) ?? 0) + 1);
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
    });
    const [first, second] = await Promise.all([counting().pass(), counting().pass()]);
    t.diagnostic(`settled ${first} and ${second}`);
    assert.ok(first > 0 && second > 0, 'both passes took a share');
    assert.deepEqual(accounts.filter((who) => computed.get(who) !== 1), [], 'each flagged account computed exactly once');
    for (const who of accounts) await assertSettled(who, 'after two passes');

    // Rows never computed are still due after a claim, so both may take one; whichever settles second flags it, and
    // every figure ends right.
    for (const who of accounts) await sql.query('UPDATE drive_usage SET stale = true, computed_at = NULL, drive_bytes = 0 WHERE owner_id = $1', [who]);
    await Promise.all([workerWith().pass(), workerWith().pass()]);
    await worker.pass();
    for (const who of accounts) await assertSettled(who, 'never computed, after two passes and one more');
  });

  // ── T-B1.7 ────────────────────────────────────────────────────────────────────────────────
  await t.test('T-B1.7 a computation that throws leaves the row stale', async () => {
    const who = await account('stored-failed');
    await fileWith(who, 'failed.bin', [bytesOf('failed')]);
    await worker.pass();
    await fileWith(who, 'failed-2.bin', [bytesOf('failed-2')]);
    const failing = workerWith({
      afterCompute: async (ownerId) => {
        if (ownerId === who) throw new Error('the computation failed');
      },
    });
    await failing.pass();
    assert.equal((await rowOf(who))?.stale, true, 'flagged again');
    await worker.pass();
    await assertSettled(who, 'after a pass that does not fail');
  });

  // ── T-B1.8 ────────────────────────────────────────────────────────────────────────────────
  await t.test('T-B1.8 a row computed more than 6 hours ago is claimed, and one computed 5 hours ago is not', async () => {
    const old = await account('stored-old');
    const recent = await account('stored-recent');
    await fileWith(old, 'old.bin', [bytesOf('old')]);
    await fileWith(recent, 'recent.bin', [bytesOf('recent')]);
    await worker.pass();
    await sql.query(`UPDATE drive_usage SET computed_at = now() - interval '7 hours', drive_bytes = 1 WHERE owner_id = $1`, [old]);
    await sql.query(`UPDATE drive_usage SET computed_at = now() - interval '5 hours', drive_bytes = 1 WHERE owner_id = $1`, [recent]);
    await worker.pass();
    await assertSettled(old, 'refreshed');
    const row = await rowOf(recent);
    assert.equal(Number(row?.drive_bytes), 1, 'not due yet');
    assert.ok(row?.computed_at && Date.now() - row.computed_at.getTime() > 4 * 60 * 60 * 1000);
  });

  // ── Stage B2: the reads ─────────────────────────────────────────────────────────────────────
  /** A store whose computation a case holds: `held` runs after the figures are computed and before they are settled. */
  class HeldStore extends DriveUsageStore {
    computed = 0;
    held?: () => Promise<void>;
    protected override async compute(ownerId: string) {
      const figures = await super.compute(ownerId);
      this.computed += 1;
      await this.held?.();
      return figures;
    }
  }
  const store = new HeldStore(db as never);
  /** GET /drive/usage as the route answers it; this harness has no quota, so none is read. */
  const usageRoute = (who: string) =>
    new DriveController(null!, null!, null!, null!, null!, files, null!, null!, store).usage({ userId: who, ownerId: who, actorId: who } as never);
  /** An attachment row naming these bytes. */
  const attachment = async (who: string, bytes: Buffer) => {
    await db.fileBlob.upsert({ where: { sha256: sha256(bytes) }, create: { sha256: sha256(bytes), sizeBytes: bytes.length, storage: 'local' }, update: {} });
    await db.attachment.create({ data: { ownerId: who, mimeType: 'application/octet-stream', sizeBytes: bytes.length, fileName: 'a.bin', sha256: sha256(bytes) } });
  };

  await t.test('T-B2.1 GET /drive/usage answers the stored figures with asOf and stale, the attachments\' share with them', async () => {
    const who = await account('read-stored');
    await drive.moveToTrash(who, await fileWith(who, 'trashed.bin', [bytesOf('read-trashed', 120)]));
    await fileWith(who, 'kept.bin', [bytesOf('read-kept', 200)]);
    await worker.pass();
    const settled = await rowOf(who);
    assert.deepEqual(await usageRoute(who), {
      totalBytes: 320, driveBytes: 320, trashBytes: 120, otherBytes: 0, asOf: settled!.computed_at!.toISOString(), stale: false,
    });

    // A Drive write and an attachment, and no pass(): both shares are still the stored ones, marked.
    await fileWith(who, 'later.bin', [bytesOf('read-later', 300)]);
    await attachment(who, bytesOf('read-attachment', 70));
    assert.deepEqual(await usageRoute(who), {
      totalBytes: 320, driveBytes: 320, trashBytes: 120, otherBytes: 0, asOf: settled!.computed_at!.toISOString(), stale: true,
    });
    assert.equal(store.computed, 0, 'a stored figure is answered, not computed');

    await worker.pass();
    const next = await usageRoute(who);
    assert.deepEqual(
      { ...next, asOf: undefined },
      { totalBytes: 690, driveBytes: 620, trashBytes: 120, otherBytes: 70, asOf: undefined, stale: false },
    );
    assert.ok(next.asOf! > settled!.computed_at!.toISOString(), 'asOf moved with the worker\'s round');
  });

  await t.test('T-B2.2 an account with no row is computed once and gets a row', async () => {
    const who = await account('read-first');
    await fileWith(who, 'first.bin', [bytesOf('read-first', 250)]);
    await drive.moveToTrash(who, await fileWith(who, 'gone.bin', [bytesOf('read-gone', 50)]));
    // As for an account whose writes predate the flags: content in its Drive, and no row.
    await sql.query('DELETE FROM drive_usage WHERE owner_id = $1', [who]);
    const computed = store.computed;
    const first = await usageRoute(who);
    const row = await rowOf(who);
    assert.deepEqual({ ...row }, { drive_bytes: '300', trash_bytes: '50', computed_at: row?.computed_at, stale: false });
    assert.deepEqual(first, { totalBytes: 300, driveBytes: 300, trashBytes: 50, otherBytes: 0, asOf: row!.computed_at!.toISOString(), stale: false });
    assert.deepEqual(await usageRoute(who), first, 'the second read is the stored row');
    assert.equal(store.computed, computed + 1, 'computed once');

    // A row flagged and never computed reads the same way.
    await sql.query('UPDATE drive_usage SET stale = true, computed_at = NULL, drive_bytes = 0, trash_bytes = 0 WHERE owner_id = $1', [who]);
    assert.deepEqual({ ...(await usageRoute(who)), asOf: undefined }, { ...first, asOf: undefined, stale: true });
    assert.equal(store.computed, computed + 2);
    assert.equal((await rowOf(who))?.stale, true, 'a computation here never clears the flag');

    const empty = await account('read-empty');
    const nothing = await usageRoute(empty);
    assert.deepEqual({ ...nothing, asOf: undefined }, { totalBytes: 0, driveBytes: 0, trashBytes: 0, otherBytes: 0, asOf: undefined, stale: false });
    assert.equal((await rowOf(empty))?.computed_at?.toISOString(), nothing.asOf, 'an empty Drive has a row too');

    // An account that is not there gets no row, and an answer of nothing.
    const gone = randomUUID();
    assert.deepEqual({ ...(await store.stored(gone)), asOf: undefined }, { driveBytes: 0, trashBytes: 0, otherBytes: 0, asOf: undefined, stale: false });
    assert.equal(await rowOf(gone), undefined);
  });

  await t.test('T-B2.3 a write committed during that first computation leaves the row stale', async () => {
    const who = await account('read-during');
    await fileWith(who, 'first.bin', [bytesOf('read-during-first', 100)]);
    await sql.query('DELETE FROM drive_usage WHERE owner_id = $1', [who]);
    store.held = async () => {
      store.held = undefined;
      assert.deepEqual({ ...(await rowOf(who)) }, { drive_bytes: '0', trash_bytes: '0', computed_at: null, stale: false }, 'the row is made before the computation');
      await fileWith(who, 'second.bin', [bytesOf('read-during-second', 300)]);
    };
    const answered = await usageRoute(who);
    const row = await rowOf(who);
    assert.deepEqual(
      { drive: Number(row?.drive_bytes), stale: row?.stale, computed: row?.computed_at?.toISOString() },
      { drive: 100, stale: true, computed: answered.asOf },
      'the older snapshot\'s figure, flagged by the write',
    );
    assert.deepEqual([answered.driveBytes, answered.stale], [100, true], 'and the answer says a change is not counted yet');
    await worker.pass();
    await assertSettled(who, 'after the next pass');
    assert.equal((await usageRoute(who)).driveBytes, 400);
  });

  await t.test('T-B2.4 a computation the worker settled past does not overwrite the worker\'s figure', async () => {
    const who = await account('read-raced');
    await fileWith(who, 'first.bin', [bytesOf('read-raced-first', 100)]);
    await worker.pass();
    // The computation sees 100; before it settles, a write commits and the worker counts it.
    store.held = async () => {
      store.held = undefined;
      await fileWith(who, 'second.bin', [bytesOf('read-raced-second', 300)]);
      await worker.pass();
    };
    const computed = await store.recompute(who);
    assert.equal(computed.driveBytes, 100, 'it answers what it computed');
    await assertSettled(who, 'the worker\'s newer figure stands');
    assert.equal(Number((await rowOf(who))?.drive_bytes), 400);
  });

  // ── T-B2b ─────────────────────────────────────────────────────────────────────────────────
  /** A file kept through the upload door every route ends in (FilesService.createAttachment), as an agent's `file_upload`. */
  const upload = async (who: string, bytes: Buffer) => {
    const temp = await writeHashedTempFile(Readable.from([bytes]), uploadTempDir(dir));
    return files.createAttachment(
      { ...temp, fieldname: 'file', originalname: 'upload.bin', mimetype: 'application/octet-stream' },
      { ownerId: who, retention: FILE_UPLOAD_RETENTION },
    );
  };

  await t.test('T-B2b.1 an attachment uploaded flags the row, and the next pass() counts it', async () => {
    const who = await account('other-added');
    await fileWith(who, 'kept.bin', [bytesOf('other-kept', 200)]);
    await worker.pass();
    await assertSettled(who, 'before the upload');
    const settled = await rowOf(who);

    await upload(who, bytesOf('other-upload', 70));
    assert.equal((await rowOf(who))?.stale, true, 'the upload flagged the row');
    assert.equal(await otherOf(who), 0, 'and nothing counted it yet');
    assert.deepEqual(await usageRoute(who), {
      totalBytes: 200, driveBytes: 200, trashBytes: 0, otherBytes: 0, asOf: settled!.computed_at!.toISOString(), stale: true,
    }, 'the route answers the stored share, marked');

    await worker.pass();
    await assertSettled(who, 'after the upload');
    assert.deepEqual(
      { ...(await usageRoute(who)), asOf: undefined },
      { totalBytes: 270, driveBytes: 200, trashBytes: 0, otherBytes: 70, asOf: undefined, stale: false },
    );

    // An account that has never used its Drive: its first upload makes the row, and the pass computes it.
    const fresh = await account('other-first');
    await upload(fresh, bytesOf('other-first-upload', 90));
    assert.deepEqual({ ...(await rowOf(fresh)) }, { drive_bytes: '0', trash_bytes: '0', computed_at: null, stale: true });
    await worker.pass();
    await assertSettled(fresh, 'an account with attachments and no Drive');
    assert.equal(await otherOf(fresh), 90);
  });

  await t.test('T-B2b.2 an attachment the retention sweep expires flags the row, and the next pass() stops counting it', async () => {
    const who = await account('other-expired');
    const kept = await upload(who, bytesOf('other-stays', 40));
    const due = await upload(who, bytesOf('other-expires', 110));
    await worker.pass();
    await assertSettled(who, 'before the expiry');
    assert.equal(await otherOf(who), 150);

    await sql.query(`UPDATE attachment SET expires_at = now() - interval '1 day' WHERE id = $1`, [due.id]);
    const done = await sweep.sweep();
    assert.ok(done.tombstoned >= 1, `tombstoned ${done.tombstoned}`);
    assert.ok((await db.attachment.findUniqueOrThrow({ where: { id: due.id } })).expiredAt, 'the due file has its tombstone');
    assert.equal((await db.attachment.findUniqueOrThrow({ where: { id: kept.id } })).expiredAt, null);
    assert.equal((await rowOf(who))?.stale, true, 'the expiry flagged the row');
    assert.equal(await otherOf(who), 150, 'and nothing counted it yet');
    assert.deepEqual([(await usageRoute(who)).otherBytes, (await usageRoute(who)).stale], [150, true]);

    await worker.pass();
    await assertSettled(who, 'after the expiry');
    assert.deepEqual(
      { ...(await usageRoute(who)), asOf: undefined },
      { totalBytes: 40, driveBytes: 0, trashBytes: 0, otherBytes: 40, asOf: undefined, stale: false },
    );
  });

  // The last case: it takes the column away and runs the migration again, over every row the cases above left.
  await t.test('T-B2b.3 migration 2197 adds other_bytes, flags every row and makes one for an account with attachments only', async () => {
    // An account with a Drive and attachments, one of them of bytes its Drive already holds; one with a Drive alone.
    const both = await account('migrated-both');
    const shared = bytesOf('migrated-shared', 300);
    await fileWith(both, 'shared.bin', [shared]);
    await attachment(both, shared);
    await attachment(both, bytesOf('migrated-own', 60));
    const driveOnly = await account('migrated-drive');
    await fileWith(driveOnly, 'only.bin', [bytesOf('migrated-only', 80)]);
    await worker.pass();
    const before = { both: await rowOf(both), driveOnly: await rowOf(driveOnly) };
    assert.deepEqual([before.both?.stale, before.driveOnly?.stale], [false, false]);
    // As before this release, when no attachment writer flagged: attachments, and no row; an expired file alone, and no row.
    const attachmentsOnly = await account('migrated-attachments');
    await attachment(attachmentsOnly, bytesOf('migrated-kept', 45));
    await attachment(attachmentsOnly, bytesOf('migrated-kept-too', 55));
    const expiredOnly = await account('migrated-expired');
    await attachment(expiredOnly, bytesOf('migrated-expired', 70));
    await sql.query('UPDATE attachment SET expired_at = now() WHERE owner_id = $1', [expiredOnly]);

    await sql.query('ALTER TABLE drive_usage DROP COLUMN other_bytes');
    await sql.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/2197_drive_usage_other_bytes/migration.sql'), 'utf8'));

    const { rows: [column] } = await sql.query<{ data_type: string; is_nullable: string; column_default: string }>(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'drive_usage' AND column_name = 'other_bytes'`);
    assert.deepEqual({ ...column }, { data_type: 'bigint', is_nullable: 'NO', column_default: '0' });
    const { rows: [flags] } = await sql.query<{ rows: string; flagged: string }>(
      `SELECT count(*)::text AS rows, count(*) FILTER (WHERE stale)::text AS flagged FROM drive_usage`);
    assert.ok(Number(flags.rows) > 4, `${flags.rows} rows`);
    assert.equal(flags.flagged, flags.rows, 'every existing row is flagged');

    // A row it found keeps its Drive figure and when that was computed, and has its attachments' share already.
    assert.deepEqual({ ...(await rowOf(both)) }, { ...before.both, stale: true });
    assert.equal(await otherOf(both), 60, 'the bytes its Drive holds are not counted again');
    assert.deepEqual({ ...(await rowOf(driveOnly)) }, { ...before.driveOnly, stale: true });
    assert.equal(await otherOf(driveOnly), 0);
    // An account with unexpired attachments and no row gets one, flagged and never computed; one with none does not.
    assert.deepEqual({ ...(await rowOf(attachmentsOnly)) }, { drive_bytes: '0', trash_bytes: '0', computed_at: null, stale: true });
    assert.equal(await otherOf(attachmentsOnly), 100);
    assert.equal(await rowOf(expiredOnly), undefined);

    await worker.pass();
    for (const who of [both, driveOnly, attachmentsOnly]) await assertSettled(who, 'after the migration, one pass');
    assert.deepEqual([await otherOf(both), await otherOf(driveOnly), await otherOf(attachmentsOnly)], [60, 0, 100]);
  });
});
