/**
 * Every way a user is made leaves them one PERSONAL account with their id (docs/team-design.md §3, migration 2342),
 * against the production apiserver on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/users/personal-account.pg.spec.ts
 *
 *   (1) the first-run sign-up (POST /auth/bootstrap);
 *   (2) an administrator (POST /admin/users), with a password and without, and a password reset, which makes none;
 *   (3) a session's guest invitation: it takes registered people only, so it makes no user, and no account;
 *   (4) a sign-up whose transaction fails leaves neither the user nor the account;
 *   (5) the account follows a rename and goes with its user, and the CHECKs hold a plan and seats to their kind.
 * A Google sign-up is held to it by auth/google-account-resolution.pg.spec.ts, an Apple one by
 * account-closure-apple.pg.spec.ts, and the users that were there before by account-migration.pg.spec.ts.
 *
 * It needs the fresh database that script makes: the bootstrap is only open while there is no user.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { toUuid } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { assertOnePersonalAccountPerUser } from '../test-support/personal-accounts';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

test('every user creation path makes the PERSONAL account', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  server = await startApiserver(url, `personal-account-${RUN}`, { MODEL_CATALOG_URL: 'http://127.0.0.1:9/' });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = async (query: string, values: unknown[] = []): Promise<any[]> => (await sql.query(query, values)).rows;
  const counts = async () => (await rows(
    `SELECT (SELECT count(*)::int FROM "user") AS users, (SELECT count(*)::int FROM account) AS accounts, (SELECT count(*)::int FROM account_member) AS members`))[0];
  const all = (n: number) => ({ users: n, accounts: n, members: n });
  let bearer = '';
  let adminId = '';
  const post = async (path: string, body: unknown, status = 201) => {
    const reply = await call(server!, 'POST', `/api${path}`, bearer || undefined, body);
    assert.equal(reply.status, status, `${path} answered ${reply.status}: ${reply.text}`);
    return reply.json;
  };
  const made: Record<string, string> = {};

  await t.test('(1) the first-run sign-up', async () => {
    const first = await post('/auth/bootstrap', { email: `first-${RUN}@account.invalid`, name: 'First', password: `pw-${RUN}-first` });
    bearer = first.accessToken;
    adminId = toUuid(first.user.id);
    await assertOnePersonalAccountPerUser(sql, 'the first-run sign-up');
    assert.deepEqual(await counts(), all(1));
  });

  await t.test('(2) an administrator, with a password, without one, and resetting one', async () => {
    const guest = { email: `guest-${RUN}@account.invalid`, name: 'Guest' };
    made.guest = toUuid((await post('/admin/users', { ...guest, password: `pw-${RUN}-guest` })).id);
    await assertOnePersonalAccountPerUser(sql, 'an administrator creating a user');
    assert.deepEqual(await counts(), all(2));
    made.passwordless = toUuid((await post('/admin/users', { email: `google-${RUN}@account.invalid`, passwordless: true })).id);
    await assertOnePersonalAccountPerUser(sql, 'an administrator creating a user without a password');
    assert.deepEqual(await counts(), all(3));
    await post('/admin/users', { ...guest, force: true });
    assert.deepEqual(await counts(), all(3), 'a password reset makes nothing');
  });

  await t.test('(3) a guest invitation takes registered people only, and makes neither a user nor an account', async () => {
    const [runnerId, workspaceId, sessionId] = [randomUUID(), randomUUID(), randomUUID()];
    await db.runner.create({ data: { id: runnerId, ownerId: adminId, name: 'runner', tokenHash: `hash-${runnerId}` } });
    await db.workspace.create({ data: { id: workspaceId, ownerId: adminId, runnerId, name: 'workspace', enabled: true } });
    await db.session.create({ data: {
      id: sessionId, title: 'shared', prompt: 'shared', ownerId: adminId, creatorId: adminId, workspaceId, assignedRunnerId: runnerId, startedAt: new Date(),
    } });
    await post(`/sessions/${sessionId}/guests`, { email: `nobody-${RUN}@account.invalid` }, 404);
    assert.deepEqual(await counts(), all(3), 'an email nobody uses is refused');
    await post(`/sessions/${sessionId}/guests`, { email: `guest-${RUN}@account.invalid` });
    assert.deepEqual(await rows(`SELECT user_id FROM session_guest WHERE session_id = $1`, [sessionId]), [{ user_id: made.guest }]);
    assert.deepEqual(await counts(), all(3), 'a registered person keeps the account they have');
    await assertOnePersonalAccountPerUser(sql, 'a guest invitation');
  });

  await t.test('(4) a user and their account are one write: a sign-up that fails leaves neither', async () => {
    await assert.rejects(db.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: `failed-${RUN}@account.invalid`, name: 'Failed' } });
      assert.equal(await tx.account.count({ where: { id: user.id } }), 1, 'the account is there inside the transaction');
      throw new Error('the sign-up fails');
    }), /the sign-up fails/);
    assert.deepEqual(await counts(), all(3));
  });

  await t.test('(5) the account follows its user, and holds to its kind', async () => {
    const renamed = await call(server!, 'PATCH', '/api/users/me', bearer, { name: 'Renamed' });
    assert.equal(renamed.status, 200, renamed.text);
    assert.deepEqual(await rows(`SELECT name FROM account WHERE id = $1`, [adminId]), [{ name: 'Renamed' }]);
    await assertOnePersonalAccountPerUser(sql, 'a rename');

    const deleted = await call(server!, 'DELETE', `/api/admin/users/${made.passwordless}`, bearer);
    assert.equal(deleted.status, 200, deleted.text);
    assert.deepEqual(await counts(), all(2), 'the account and its membership go with the user');

    const team = (data: object) => db.account.create({
      data: { id: randomUUID(), kind: 'TEAM', name: 'Team', slug: randomUUID(), plan: 'TEAM', seats: 3, ...data },
    });
    for (const wrong of [{ plan: 'PRO' }, { seats: 0 }, { kind: 'PERSONAL' }, { kind: 'PERSONAL', plan: 'FREE' }] as const) {
      await assert.rejects(team(wrong), /account_plan_chk/, JSON.stringify(wrong));
    }
    // A team has an id of its own and may have several people; it is nobody's PERSONAL account.
    const { id } = await team({ members: { create: [{ userId: adminId, role: 'OWNER' }, { userId: made.guest, role: 'VIEWER', addedById: adminId }] } });
    assert.equal(await db.accountMember.count({ where: { accountId: id } }), 2);
    await assertOnePersonalAccountPerUser(sql, 'a team');
  });
});
