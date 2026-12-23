/**
 * The purge of a closed account (users/account-purge.ts) on a real PostgreSQL that `scripts/run-pg-spec.sh`
 * migrates from empty, against the production apiserver:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/users/account-purge.pg.spec.ts
 *
 * Two accounts are stood up the way the tenant isolation census stands its own up (auth/tenant-isolation-fixtures.ts):
 * runners, workspaces, sessions with events, turns, approvals and tool calls, tasks with comments, dependencies and
 * evidence, lists, projects with their criteria, landings and integration jobs, providers and pools, watches, a wiki
 * space with its topics, entries, plans and documents, Drive folders, files, versions, trash and uploads, Feishu
 * routes, share links and guests. On top of that: attachments and a Drive file whose bytes are in the store, one blob
 * both accounts hold, a verification finding, and an approval of B's that A answered as a guest.
 *
 *   (1) both accounts are closed through DELETE /api/users/me;
 *   (2) a sweep a moment later purges neither: both were closed less than ACCOUNT_PURGE_GRACE_DAYS ago;
 *   (3) A is then aged past the grace period (closed_at, and its blobs' upload stamps, moved back eight days) and
 *       the sweep runs again: afterwards no column of any table — every uuid column, and every text and JSON
 *       column, in either spelling of the id — names A, A's `user` row is gone, the bytes only A held are gone
 *       from the store and say so, the blob B holds too is kept, and one `account.purged` row records it;
 *   (4) B, closed only a moment ago, is exactly as it was.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { censusFixtures, upload, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { LocalFileStore } from '../files/file-store';
import { FilesService } from '../files/files.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { countingPrismaClientFor } from '../test-support/counting-prisma-client';
import { ACCOUNT_PURGE_GRACE_DAYS, ACCOUNT_PURGED_ACTIVITY, AccountPurge } from './account-purge';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDER_SECRET_KEY = `account-purge-${RUN}`;

test('the purge of a closed account erases everything it owned', { skip: !URL_, concurrency: 1, timeout: 1_800_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const { prisma: db } = countingPrismaClientFor(url);
  let server: Apiserver | undefined;
  const filesDir = mkdtempSync(path.join(tmpdir(), 'account-purge-files-'));
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = PROVIDER_SECRET_KEY;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = async (query: string, values: unknown[] = []): Promise<any[]> => (await sql.query(query, values)).rows;

  const jwtSecret = `account-purge-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  server = await startApiserver(url, jwtSecret, {
    ORBIT_WIKI: 'on',
    PROVIDER_SECRET_KEY,
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
    ORBIT_DRIVE_DIR: filesDir,
  });
  const { account, tenant, ok } = censusFixtures({ run: RUN, db: db as never, sql, server, jwt });
  const store = new LocalFileStore(filesDir);
  const files = new FilesService(db as never, { dir: filesDir, storage: 'local' });
  const purge = new AccountPurge(db as never, files);

  // An administrator, so neither close is refused as the server's last.
  await account('admin', 'ADMIN');
  const userA = await account('a', 'MEMBER');
  const userB = await account('b', 'MEMBER');
  const a = await tenant(userA, 'a');
  const b = await tenant(userB, 'b');
  const A = userA.userId;

  /** Bytes kept through the attachment door, as the apps upload them; answers their sha256. */
  const attach = async (who: CensusAccount, query: string, content: string): Promise<string> => {
    const reply = await upload(server!, 'POST', `/api/attachments?${query}`, { authorization: `Bearer ${who.bearer}` }, {
      name: 'kept.txt', type: 'text/plain', content,
    });
    assert.ok(reply.status >= 200 && reply.status < 300, `an upload answered ${reply.status}: ${reply.text}`);
    const [row] = await rows(`SELECT sha256 FROM attachment WHERE id = $1`, [toUuid((reply.json as { id: string }).id)]);
    assert.ok(row?.sha256, 'the upload is kept in the store');
    return row.sha256;
  };
  /** A Drive file of one chunk, through the resumable upload doors; answers the chunk's sha256. */
  const driveFile = async (who: CensusAccount, content: string): Promise<string> => {
    const bytes = Buffer.from(content);
    const opened = ok(await call(server!, 'POST', '/api/drive/uploads', who.bearer, { name: `kept-${randomUUID()}.txt`, size: bytes.length }), 'a drive upload');
    const id = (opened.json as { id: string }).id;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const put = await fetch(`http://127.0.0.1:${server!.port}/api/drive/uploads/${id}/chunks/0`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${who.bearer}`, 'content-type': 'application/octet-stream', 'x-orbit-chunk-sha256': sha256 },
      body: bytes,
    });
    assert.ok(put.ok, `a chunk answered ${put.status}: ${await put.text()}`);
    ok(await call(server!, 'POST', `/api/drive/uploads/${id}/complete`, who.bearer), 'completing the drive upload');
    return sha256;
  };

  const onlyA = [
    await attach(userA, `sessionId=${a.sessionId}`, `a session's file ${RUN}`),
    await attach(userA, `taskId=${a.taskId}`, `a task's file ${RUN}`),
    await driveFile(userA, `a drive file ${RUN}`),
  ];
  const shared = await attach(userA, `sessionId=${a.sessionId}`, `both accounts keep this ${RUN}`);
  assert.equal(await attach(userB, `sessionId=${b.sessionId}`, `both accounts keep this ${RUN}`), shared);
  for (const sha256 of [...onlyA, shared]) assert.ok(await store.has(sha256), 'the bytes are in the store');

  // A verification finding on A's task whose effect is another of A's tasks: what 0141 made immutable, and 1951 lets
  // the purge of its own account take. It names the task's scope at the revision the task is on, as the ledger writes it.
  const [scope] = await rows(
    `INSERT INTO task_scope_revision (id, task_id, owner_id, revision, scope_hash, title, reason)
     SELECT gen_random_uuid(), t.id, t.owner_id, t.scope_revision, repeat('a', 64), t.title, 'baseline' FROM task t WHERE t.id = $1
     RETURNING revision AS scope_revision, scope_hash`,
    [a.taskId],
  );
  assert.ok(scope, "the task's scope revision");
  await sql.query(
    `INSERT INTO task_verification_finding (id, task_id, owner_id, seq, scope_revision, scope_hash, dedup_key, severity,
       violated_invariant, minimal_repro, failure_fingerprint, scope_classification, evidence, verdict, reporter,
       effective_classification, outcome, effect_kind, effect_idempotency_key, effect_task_id, required_action, owner)
     VALUES (gen_random_uuid(), $1, $2, 1, $3, $4, $5, 'P2', 'the census holds', 'run it', repeat('f', 64), 'IN_SCOPE_DEFECT',
       '{"note":"census"}', 'FAIL', 'VERIFIER', 'IN_SCOPE_DEFECT', 'CREATE_DEFECT_SUBTASK', 'DEFECT_SUBTASK', $6, $7, 'fix it', 'COORDINATOR')`,
    [a.taskId, A, scope.scope_revision, scope.scope_hash, `purge-${RUN}`, `purge-effect-${RUN}`, a.dependencyTaskId],
  );
  await assert.rejects(
    sql.query(`DELETE FROM task_verification_finding WHERE owner_id = $1`, [A]),
    /FINDING_IMMUTABLE/,
    'outside a purge a finding is as immutable as ever',
  );
  // A answered an approval in B's session, as a guest of B's: B's row, which keeps no trace of A.
  await sql.query(`UPDATE approval SET decided_by_id = $1, status = 'APPROVED', decided_at = now() WHERE id = $2`, [A, b.approvalId]);

  /**
   * Every place the database names an account: each uuid column holding its id, and each text or JSON column whose
   * text holds the id in either spelling. Answers `table.column` → rows.
   */
  const references = async (userId: string): Promise<Map<string, number>> => {
    const columns = await rows(
      `SELECT c.table_name, c.column_name, c.data_type FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = current_schema()
          AND (c.data_type IN ('uuid', 'text', 'character varying', 'jsonb', 'json') OR c.data_type = 'ARRAY')
        ORDER BY 1, 2`,
    );
    const found = new Map<string, number>();
    for (const { table_name: table, column_name: column, data_type: type } of columns) {
      const where = type === 'uuid'
        ? `"${column}" = $1::uuid`
        : `strpos("${column}"::text, $1) > 0 OR strpos("${column}"::text, $2) > 0`;
      const values = type === 'uuid' ? [userId] : [userId, uuidToBase62(userId)];
      const [{ n }] = await rows(`SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`, values);
      if (n > 0) found.set(`${table}.${column}`, n);
    }
    return found;
  };
  const coreRows = async (userId: string) => (await rows(
    `SELECT (SELECT count(*) FROM runner WHERE owner_id = $1)::int AS runners,
            (SELECT count(*) FROM workspace WHERE owner_id = $1)::int AS workspaces,
            (SELECT count(*) FROM session WHERE owner_id = $1)::int AS sessions,
            (SELECT count(*) FROM run_event e JOIN session s ON s.id = e.session_id WHERE s.owner_id = $1)::int AS events,
            (SELECT count(*) FROM task WHERE owner_id = $1)::int AS tasks,
            (SELECT count(*) FROM project WHERE owner_id = $1)::int AS projects,
            (SELECT count(*) FROM attachment WHERE owner_id = $1)::int AS attachments,
            (SELECT count(*) FROM drive_entry WHERE owner_id = $1)::int AS drive_entries,
            (SELECT count(*) FROM wiki_space WHERE owner_id = $1)::int AS wiki_spaces`,
    [userId],
  ))[0];

  await t.test('(1) both accounts are closed through DELETE /api/users/me', async () => {
    for (const who of [userA, userB]) {
      const closed = ok(await call(server!, 'DELETE', '/api/users/me', who.bearer), 'closing an account');
      assert.equal((closed.json as { closed: boolean }).closed, true);
    }
    const [{ closed }] = await rows(`SELECT count(*)::int AS closed FROM "user" WHERE id = ANY($1::uuid[]) AND closed_at IS NOT NULL`, [[A, userB.userId]]);
    assert.equal(closed, 2);
    const seeded = await coreRows(A);
    for (const [what, n] of Object.entries(seeded)) assert.ok(Number(n) > 0, `A owns at least one of ${what}: ${JSON.stringify(seeded)}`);
  });

  const bBefore = { core: await coreRows(userB.userId), references: await references(userB.userId) };

  await t.test('(2) an account closed less than the grace period ago is left untouched', async () => {
    await purge.sweep();
    assert.deepEqual(await rows(`SELECT 1 FROM "user" WHERE id = $1`, [A]), [{ '?column?': 1 }]);
    assert.ok((await coreRows(A)).sessions > 0, "A's content is still there");
    for (const sha256 of onlyA) assert.ok(await store.has(sha256), "A's bytes are still there");
    assert.deepEqual(await rows(`SELECT 1 FROM activity WHERE type = $1`, [ACCOUNT_PURGED_ACTIVITY]), []);
  });

  await t.test('(3) once the grace period has passed, nothing anywhere names the account', async () => {
    // Eight days pass for A: its close, and the uploads of its bytes (the shared blob's too).
    const days = ACCOUNT_PURGE_GRACE_DAYS + 1;
    await sql.query(`UPDATE "user" SET closed_at = closed_at - make_interval(days => $2) WHERE id = $1`, [A, days]);
    await sql.query(`UPDATE file_blob SET last_referenced_at = last_referenced_at - make_interval(days => $2) WHERE sha256 = ANY($1)`, [
      [...onlyA, shared], days,
    ]);
    assert.ok((await references(A)).size > 30, 'before the purge, A is named all over the database');

    await purge.sweep();

    assert.deepEqual(await rows(`SELECT 1 FROM "user" WHERE id = $1`, [A]), [], "A's user row is gone");
    // But for its team's own record that it left, which keeps the bare id (account-purge-team.pg.spec.ts, HISTORY).
    assert.deepEqual(Object.fromEntries(await references(A)), { 'activity.actor_id': 1 }, 'no other row of any table names A');
    assert.deepEqual(await rows(`SELECT type FROM activity WHERE actor_id = $1`, [A]), [{ type: 'team.left' }]);
    for (const sha256 of onlyA) {
      assert.equal(await store.has(sha256), false, `the bytes ${sha256} only A held are gone from the store`);
      const [blob] = await rows(`SELECT bytes_deleted_at IS NOT NULL AS deleted FROM file_blob WHERE sha256 = $1`, [sha256]);
      assert.deepEqual(blob, { deleted: true }, 'and the row says so');
    }
    assert.ok(await store.has(shared), "the bytes B also holds stay");
    const purged = await rows(`SELECT actor_id, credential_kind, payload FROM activity WHERE type = $1`, [ACCOUNT_PURGED_ACTIVITY]);
    assert.equal(purged.length, 1, 'one account.purged row');
    assert.equal(purged[0].actor_id, null);
    assert.equal(purged[0].credential_kind, null);
    assert.deepEqual(Object.keys(purged[0].payload).sort(), ['closedDaysAgo', 'graceDays', 'purgeDays']);
    // Its runners were deleted, which revokes their link credentials for the link gateway; the revocation no longer
    // names the account.
    assert.deepEqual(
      await rows(`SELECT owner_id, reason FROM runner_link_revocation WHERE runner_id = $1`, [a.runnerId]),
      [{ owner_id: null, reason: 'RUNNER_DELETED' }],
    );
    assert.deepEqual(await rows(`SELECT decided_by_id FROM approval WHERE id = $1`, [b.approvalId]), [{ decided_by_id: null }]);
  });

  await t.test('(4) the account closed a moment ago is exactly as it was', async () => {
    assert.deepEqual(await coreRows(userB.userId), bBefore.core);
    assert.deepEqual(Object.fromEntries(await references(userB.userId)), Object.fromEntries(bBefore.references));
    assert.ok(await store.has(shared));
  });
});
