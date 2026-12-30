/**
 * What deletes a user does what it did before migrations 2344 to 2353, 2382 and 2449 moved the owner keys from "user" to
 * "account" (docs/team-design.md §8.1), asked of this release's code on this tree's schema. The accounts are stood up
 * through the production apiserver, as the tenant isolation census stands its own up, in one database; in a copy of it
 * every `owner_id` key, and a sandbox's `account_id`, is put back on "user". On both:
 *
 *   (1) an administrator deletes every user (users/admin.controller.ts): refused for the same ones, and the same rows of
 *       every table are left;
 *   (2) the account with rows all over the database, closed eight days ago, is purged (users/account-purge.ts): the same
 *       is answered, and the same rows are left, none of them naming it.
 *
 * What the twelve migrations themselves leave a plain delete doing, for a row in each of the tables, is
 * owner-account-keys-migration.pg.spec.ts's.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/users/owner-account-keys-deletes.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { censusFixtures } from '../auth/tenant-isolation-fixtures';
import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { databaseContents } from '../test-support/database-contents';
import { ACCOUNT_PURGED_ACTIVITY, AccountPurge } from './account-purge';
import { AdminController } from './admin.controller';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

test('deleting a user and purging an account do what they did with the owner keys on "user"', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_!);
  const urlOf = (database: string) => Object.assign(new URL(URL_!), { pathname: `/${database}` }).toString();
  const connect = async (url: string): Promise<Client> => {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await client.connect();
    return client;
  };
  const NOW = new URL(URL_!).pathname.slice(1);
  const BEFORE = `pcc_owner_deletes_${RUN}`;
  process.env.PROVIDER_SECRET_KEY = `owner-deletes-${RUN}`;
  const filesDir = mkdtempSync(path.join(tmpdir(), 'owner-deletes-'));
  const ends: Array<() => Promise<unknown>> = [];
  const admin = await connect(urlOf('postgres'));
  t.after(async () => {
    for (const end of ends.reverse()) await end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS "${BEFORE}" WITH (FORCE)`).catch(() => undefined);
    await admin.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });

  // The accounts, through the apiserver; then nothing is connected to the database, and it is copied.
  const seeding = await connect(URL_!);
  ends.push(() => seeding.end());
  await verifyCoordinatorPgIdentity(seeding);
  const seedingDb = prismaClientFor(URL_!);
  ends.push(() => seedingDb.$disconnect());
  const jwtSecret = `owner-deletes-${randomUUID()}`;
  const server: Apiserver = await startApiserver(URL_!, jwtSecret, {
    ORBIT_WIKI: 'on', PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_DRIVE_DIR: filesDir,
  });
  ends.push(() => server.stop());
  const { account, tenant, ok } = censusFixtures({ run: RUN, db: seedingDb, sql: seeding, server, jwt: new JwtService({ secret: jwtSecret }) });
  const administrator = await account('admin', 'ADMIN');
  const full = await account('a', 'MEMBER');
  const { adminSubjectId } = await tenant(full, 'a');
  ok(await call(server, 'DELETE', '/api/users/me', full.bearer), 'closing the account');
  await seeding.query(`UPDATE "user" SET closed_at = closed_at - interval '8 days' WHERE id = $1`, [full.userId]);
  await server.stop();
  await seedingDb.$disconnect();
  await seeding.end();
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, [NOW]);
  await admin.query(`CREATE DATABASE "${BEFORE}" TEMPLATE "${NOW}"`);

  const open = async (database: string) => {
    const sql = await connect(urlOf(database));
    const db = prismaClientFor(urlOf(database));
    ends.push(() => sql.end(), () => db.$disconnect());
    return { sql, db: db as never };
  };
  const [now, before] = [await open(NOW), await open(BEFORE)];
  // The keys as they were: the same ones, made in the same order, on "user".
  const { rows: keys } = await before.sql.query<{ table: string; name: string; def: string }>(
    `SELECT conrelid::regclass::text AS "table", conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE contype = 'f' AND (pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (owner_id) REFERENCES account(id)%'
        OR conname = 'managed_sandbox_account_id_fkey') ORDER BY oid`);
  assert.ok(keys.length >= 68, `the owner keys are on "account": ${keys.length} of them`);
  for (const { table, name, def } of keys) {
    await before.sql.query(
      `ALTER TABLE ${table} DROP CONSTRAINT "${name}", ADD CONSTRAINT "${name}" ${def.replace('REFERENCES account(id)', 'REFERENCES "user"(id)')}`);
  }
  assert.deepEqual(await databaseContents(now.sql), await databaseContents(before.sql), 'the two hold the same rows');

  await t.test('(1) an administrator deleting each user is refused for the same ones, and leaves the same rows', async () => {
    const { rows: users } = await now.sql.query<{ id: string }>(`SELECT id FROM "user" WHERE id <> $1 ORDER BY created_at, id`, [administrator.userId]);
    const deleteEach = async ({ db }: { db: never }) => {
      const controller = new AdminController(db, undefined as never, undefined as never);
      const answers: Record<string, string> = {};
      for (const { id } of users) {
        answers[id] = await controller.deleteUser({ actorId: administrator.userId } as never, id).then(
          ({ deleted }) => `deleted: ${deleted}`, (error: Error) => error.message);
      }
      return answers;
    };
    const answers = await deleteEach(now);
    assert.deepEqual(answers, await deleteEach(before));
    assert.match(answers[full.userId], /still owns/);
    // Tenant a-subject sent user feedback and keeps the screenshot (3ec152a8e0); delete is refused like full's census rows.
    assert.match(answers[adminSubjectId], /still owns/);
    // The rest go, but for the one owner of the team the closed account was a member of (accounts/last-team-owner.ts).
    assert.ok(users.length > 5 && users.every(({ id }) =>
      id === full.userId || id === adminSubjectId || /^deleted: true$|only owner of Team a-joined\./.test(answers[id])), JSON.stringify(answers));
    assert.deepEqual(await databaseContents(now.sql), await databaseContents(before.sql));
  });

  await t.test('(2) the purge of the closed account answers the same and leaves the same rows, none naming it', async () => {
    const naming = (contents: Record<string, string[]>) =>
      Object.keys(contents).filter((table) => contents[table].some((row) => row.includes(full.userId)));
    const named = naming(await databaseContents(now.sql));
    assert.ok(named.length > 60, `the account is named all over the database: ${named.length} tables`);
    const purge = async ({ db, sql }: { db: never; sql: Client }) => {
      const result = await new AccountPurge(db, new FilesService(db, { dir: filesDir, storage: 'local' })).purge(full.userId);
      // Its record of the purge, whose id is its own.
      assert.equal((await sql.query('DELETE FROM activity WHERE type = $1', [ACCOUNT_PURGED_ACTIVITY])).rowCount, 1);
      return { result, left: await databaseContents(sql) };
    };
    const purged = await purge(now);
    assert.deepEqual(purged, await purge(before));
    assert.ok(purged.result, 'it was purged');
    // But for its team's own record that it left, which keeps the bare id (account-purge-team.pg.spec.ts, HISTORY).
    const { activity, ...rest } = purged.left;
    assert.deepEqual(naming(rest), []);
    const kept = activity.filter((row) => row.includes(full.userId));
    assert.ok(kept.length === 1 && kept[0].includes('team.left'), kept.join('\n'));
  });
});
