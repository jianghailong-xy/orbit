/**
 * What the purge of a closed account (users/account-purge.ts) leaves of a team its person was in: everything the team owns
 * (docs/team-design.md §5, §7.4), and nothing that says who they were. On a real PostgreSQL that `scripts/run-pg-spec.sh`
 * migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/users/account-purge-team.pg.spec.ts
 *
 *   (1) the least of it: a member's session, task, project and schedule in a team are there after the purge, and an owner
 *       answers for them;
 *   (2) all of it: P makes the tenant isolation census's whole set of objects in a team, shared and private
 *       (auth/tenant-isolation-fixtures.ts), and a set in their own account, and is named wherever a person can be. Every
 *       row of the database is read before and after the purge. No row of the team's is gone but the ones that are P's
 *       access to it (THEIRS), no column of one that stays has changed but the ones that named P through a foreign key
 *       (CLEARED), P's name and address are nowhere, and the owner reads the work through the production apiserver.
 *
 * P's id stays in the history columns that have no foreign key (HISTORY below names them): who decided, wrote or was
 * handed something. Once the `user` row is gone, it names nobody.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { censusFixtures, headersOf, upload, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { readSessionTurns } from '../sessions/session-turns';
import { privateWorkTeam } from '../test-support/private-work-team';
import { AccountClosure } from './account-closure';
import { AccountPurge } from './account-purge';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const EIGHT_DAYS_AGO = `UPDATE "user" SET closed_at = closed_at - interval '8 days' WHERE id = $1`;

test("a member's session, task, project and schedule outlive their account", { skip: !URL_, concurrency: 1, timeout: 180_000 }, async (t) => {
  const { db, prisma, sql, o, ownerId, member, workspaceId, by, session, task, project } = await privateWorkTeam(t, URL_);
  const owner = await member('OWNER');
  const made = {
    session: await session(o, 'session'),
    task: await task(o, 'task'),
    project: await project(o, 'project'),
    schedule: (await db.schedule.create({ data: {
      ...by(o, 'schedule'), intent: 'x', prompt: 'x', workspaceId, rule: {}, timezone: 'UTC', startAt: new Date(), accessLevel: 'CHECK_ONLY',
      envelopeWorkspaceId: workspaceId, envelopeAccessLevel: 'CHECK_ONLY', envelopeRunsPerWeek: 1, state: 'PAUSED',
    } })).id,
  };
  await db.conversationTurn.create({ data: { sessionId: made.session, seq: 1, clientTurnId: randomUUID(), content: 'what they said', sentById: o } });
  // One that ran on a machine of their own, which they had added to the team (§6.1).
  const { id: theirRunner } = await db.runner.create({ data: { ownerId: o, name: 'their machine', tokenHash: randomUUID(), status: 'OFFLINE' } });
  await db.addedRunner.create({ data: { runnerId: theirRunner, accountId: ownerId, personId: o } });
  const there = await session(o, 'session there', { assignedRunnerId: theirRunner });

  await new AccountClosure(prisma).close(o);
  await sql.query(EIGHT_DAYS_AGO, [o]);
  assert.ok(await new AccountPurge(prisma, new FilesService(prisma, { dir: '/nonexistent', storage: 'local' })).purge(o), 'the account is purged');

  assert.equal(await db.user.count({ where: { id: o } }), 0);
  for (const [kind, id] of Object.entries(made)) {
    const { rows } = await sql.query(`SELECT owner_id, requested_by_id, responsible_id, handed_over_to_owners FROM "${kind}" WHERE id = $1`, [id]);
    assert.deepEqual(rows, [{ owner_id: ownerId, requested_by_id: null, responsible_id: owner, handed_over_to_owners: true }], `the team's ${kind}`);
  }
  assert.deepEqual(
    (await sql.query('SELECT content, sent_by_id FROM conversation_turn WHERE session_id = $1', [made.session])).rows,
    [{ content: 'what they said', sent_by_id: null }],
  );
  assert.equal(await db.runner.count({ where: { id: theirRunner } }), 0);
  assert.deepEqual((await sql.query('SELECT owner_id, assigned_runner_id FROM session WHERE id = $1', [there])).rows,
    [{ owner_id: ownerId, assigned_runner_id: null }], 'their machine is gone, the session on it is not');
});

/** What goes of the rows that name the team: the person's place in it, their ways in, and the sign-ins they answered. */
const THEIRS = ['account_member', 'device_enrollment', 'dingtalk_setup_session', 'feishu_member', 'feishu_setup_session', 'personal_access_token', 'session_guest'];

/** The columns of the team's rows that name the person through a foreign key, and are NULL afterwards. */
const CLEARED = [
  'account_invite.invited_by_id', 'account_join_link.created_by_id', 'account_member.added_by_id', 'conversation_turn.sent_by_id', 'project.requested_by_id',
  'schedule.requested_by_id', 'session.creator_id', 'session.requested_by_id', 'task.requested_by_id',
];

/** Some of the columns with no foreign key that keep the id: a decision, a file, a comment, a rule, a confirmed merge. */
const HISTORY = [
  'activity.actor_id', 'approval.decided_by_id', 'attachment.uploaded_by_guest_id', 'project_promotion.confirmed_by_user_id',
  'task.creator_id', 'task_comment.author_id', 'task_legacy_evidence_import.imported_by_id', 'workspace_permission_rule.created_by_id',
];

test("the purge leaves a team's rows and nothing that says who the person was", { skip: !URL_, concurrency: 1, timeout: 900_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_!);
  const sql = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db = prismaClientFor(URL_!);
  const filesDir = mkdtempSync(path.join(tmpdir(), 'account-purge-team-'));
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = `purge-team-${RUN}`;
  const jwtSecret = `purge-team-${randomUUID()}`;
  server = await startApiserver(URL_!, jwtSecret, {
    ORBIT_WIKI: 'on', PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_DRIVE_DIR: filesDir,
  });
  const { api, ok, account, team, tenant, privateSet } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = async (query: string, values: unknown[] = []): Promise<any[]> => (await sql.query(query, values)).rows;

  // An administrator of the server, so that P is not its last. P sets the team up as an owner, and is a MEMBER when they leave.
  await account('admin', 'ADMIN');
  const [userO, userP] = [await account('o', 'MEMBER'), await account('p', 'MEMBER')];
  const P = userP.userId;
  const NAME = 'Quillon Farthingale';
  await sql.query(`UPDATE "user" SET name = $2 WHERE id = $1`, [P, NAME]);
  const teamId = await team('t', [[userO, 'OWNER'], [userP, 'OWNER']]);
  const [oInTeam, pInTeam]: CensusAccount[] = [{ ...userO, accountId: teamId }, { ...userP, accountId: teamId }];
  const own = await tenant(userP, 'own');
  const shared = await tenant(pInTeam, 't');
  const hidden = await privateSet(pInTeam, 'h', shared);

  // P wherever else a person is named: what they sent, uploaded, decided, allowed, confirmed, imported and connected.
  const uploaded = ok(await upload(server, 'POST', `/api/attachments?sessionId=${shared.sessionId}`, headersOf(pInTeam), {
    name: 'kept.txt', type: 'text/plain', content: `the team's file ${RUN}`,
  }), 'a file');
  const fileId = toUuid((uploaded.json as { id: string }).id);
  await sql.query('UPDATE attachment SET uploaded_by_guest_id = $2 WHERE id = $1', [fileId, P]);
  await sql.query('UPDATE conversation_turn SET sent_by_id = $2 WHERE id = $1', [shared.turnId, P]);
  await sql.query(`UPDATE approval SET decided_by_id = $2, status = 'ALLOWED', decided_at = now() WHERE id = $1`, [shared.approvalId, P]);
  await sql.query('UPDATE workspace_permission_rule SET created_by_id = $2 WHERE workspace_id = $1', [shared.workspaceId, P]);
  await sql.query(
    `UPDATE project_promotion SET state = 'MERGED', confirmed_by_user_id = $2, confirmed_at = now(), merged_at = now(), merged_sha = source_sha WHERE id = $1`,
    [shared.promotionId, P]);
  const [evidence] = await rows('SELECT id FROM task_completion_evidence WHERE task_id = $1', [shared.evidenceTaskId]);
  await sql.query(
    `INSERT INTO task_legacy_evidence_import (id, task_id, owner_id, evidence_id, source_comment_id, source_session_id, source_author_type,
       source_author_id, source_created_at, source_digest, structured_evidence_digest, imported_by_id, idempotency_key, review_note, device_policy)
     SELECT gen_random_uuid(), c.task_id, $1, $2, c.id, $3, 'USER', c.author_id, c.created_at, repeat('a', 64), repeat('b', 64), $4, 'purge', 'read it', 'IN_APP_ONLY'
       FROM task_comment c WHERE c.id = $5`,
    [teamId, evidence.id, shared.evidenceSessionId, P, shared.evidenceCommentId]);
  const { appId } = await db.feishuApp.findUniqueOrThrow({ where: { ownerId: teamId } });
  await db.feishuMember.create({ data: { appId, openId: `ou_${RUN}`, userId: P, name: NAME } });
  await db.githubConnection.create({ data: {
    ownerId: P, githubUserId: Date.now(), login: `quillon-${RUN}`, accessTokenEnc: 'x', refreshTokenEnc: 'x', accessExpiresAt: new Date(), refreshExpiresAt: new Date(),
  } });
  await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: userO.userId } }, data: { addedById: P } });
  ok(await api(pInTeam, 'PATCH', '/api/account', { name: `Team ${RUN}` }), 'renaming the team');
  // The invitation P came by, whose email the outbox recorded with the address it went to.
  const { id: inviteId } = await db.accountInvite.create({ data: {
    accountId: teamId, email: userP.email.toLowerCase(), role: 'MEMBER', invitedById: userO.userId, acceptedById: P, acceptedAt: new Date(),
    tokenHash: createHash('sha256').update(`p-${RUN}`).digest('hex'), tokenEnc: 'x', expiresAt: new Date(Date.now() + 86_400_000),
  } });
  await db.activity.create({ data: { type: 'EMAIL_SENT', payload: { kind: 'ACCOUNT_INVITE', userId: null, inviteId, to: userP.email } } });
  await sql.query(`UPDATE account_member SET role = 'MEMBER' WHERE account_id = $1 AND user_id = $2`, [teamId, P]);

  ok(await call(server, 'DELETE', '/api/users/me', userP.bearer), 'closing the account');
  await sql.query(EIGHT_DAYS_AGO, [P]);

  const tables: Array<{ name: string; key: string[] }> = await rows(
    `SELECT c.relname AS name, array_agg(a.attname::text ORDER BY a.attnum) AS key
       FROM pg_class c JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> '_prisma_migrations'
      GROUP BY 1 ORDER BY 1`);
  type Row = Record<string, unknown>;
  /** Every row there is, by its table and primary key. */
  const everything = async (): Promise<Map<string, { table: string; row: Row }>> => {
    const found = new Map<string, { table: string; row: Row }>();
    for (const { name: table, key } of tables) {
      for (const { row } of await rows(`SELECT to_jsonb(t) AS row FROM "${table}" t`)) found.set(`${table} ${key.map((column) => row[column]).join(' ')}`, { table, row });
    }
    return found;
  };
  /** The columns holding `text`, as `table.column`. */
  const columnsWith = (all: Map<string, { table: string; row: Row }>, text: string): string[] => [...new Set([...all.values()].flatMap(({ table, row }) =>
    Object.entries(row).filter(([, value]) => JSON.stringify(value)?.toLowerCase().includes(text.toLowerCase())).map(([column]) => `${table}.${column}`)))].sort();

  // Nothing but the purge writes between the two reads: the apiserver, whose workers would, is stopped.
  await server.stop();
  const before = await everything();
  const files = new FilesService(db as never, { dir: filesDir, storage: 'local' });
  assert.ok(await new AccountPurge(db as never, files).purge(P), 'the account is purged');
  const after = await everything();

  // The team's: a row that names it, one that names such a row by its id, and so on from those that do.
  const ids = new Set([teamId]);
  const teams = new Set<string>();
  for (let grown = true; grown;) {
    grown = false;
    for (const [key, { table, row }] of before) {
      // P's own account, and what is the server's or a person's, is not the team's for naming something of it.
      if (teams.has(key) || row.owner_id === P || row.id === P || ['account', 'user', 'open_list_epoch', 'activity'].includes(table)) continue;
      if (!Object.values(row).some((value) => typeof value === 'string' && ids.has(value))) continue;
      teams.add(key);
      grown = true;
      if (typeof row.id === 'string' && (row.owner_id === teamId || row.account_id === teamId)) ids.add(row.id);
    }
  }

  await t.test('no row of the team is gone but what was their access to it', () => {
    const count = (table: string) => [...teams].filter((key) => key.startsWith(`${table} `)).length;
    for (const table of ['session', 'conversation_turn', 'run_event', 'task', 'task_comment', 'project', 'schedule', 'attachment', 'drive_entry', 'approval', 'wiki_space']) {
      assert.ok(count(table) > 0, `the team has rows of ${table}`);
    }
    t.diagnostic(`${teams.size} rows of the team's, in ${new Set([...teams].map((key) => key.split(' ')[0])).size} tables`);
    const gone = [...teams].filter((key) => !after.has(key));
    assert.deepEqual(gone.filter((key) => !THEIRS.includes(key.split(' ')[0])), []);
    for (const key of gone) assert.ok(JSON.stringify(before.get(key)!.row).includes(P), `${key} was P's`);
    assert.ok(gone.some((key) => key.startsWith('account_member ')), 'the membership among them');
    assert.ok(after.has(`account ${teamId}`));
  });

  await t.test('and what stays is as it was, but for the columns that named them through a foreign key', () => {
    const changed = new Set<string>();
    for (const [key, { table, row }] of before) {
      const now = after.get(key)?.row;
      if (!now || row.owner_id === P || table === 'open_list_epoch') continue;
      for (const column of Object.keys(row)) {
        if (JSON.stringify(row[column]) === JSON.stringify(now[column])) continue;
        assert.deepEqual([row[column], now[column]], [P, null], `${table}.${column}`);
        changed.add(`${table}.${column}`);
      }
    }
    assert.deepEqual([...changed].sort(), CLEARED);
  });

  await t.test('who they were is nowhere, and their id is only in history', async () => {
    assert.ok(columnsWith(before, P).length > HISTORY.length);
    assert.equal(after.has(`user ${P}`), false);
    for (const said of [NAME, userP.email, `quillon-${RUN}`]) assert.deepEqual(columnsWith(after, said), [], said);
    for (const table of ['device_token', 'refresh_token', 'personal_access_token', 'github_connection', 'account_member', 'feishu_member', 'user_identity', 'user_avatar']) {
      assert.deepEqual([...after.values()].filter((each) => each.table === table && JSON.stringify(each.row).includes(P)), [], table);
    }
    const kept = columnsWith(after, P);
    t.diagnostic(`the id is kept in ${kept.join(', ')}`);
    assert.deepEqual(HISTORY.filter((column) => !kept.includes(column)), []);
    const foreign: Array<{ column: string }> = await rows(
      `SELECT c.conrelid::regclass::text || '.' || a.attname AS column FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f' AND c.confrelid IN ('"user"'::regclass, 'account'::regclass)`);
    assert.deepEqual(kept.filter((column) => foreign.some((each) => each.column === column)), []);
  });

  await t.test("P's own account is gone", () => {
    for (const [table, id] of [['session', own.sessionId], ['task', own.taskId], ['project', own.projectId], ['schedule', own.scheduleId], ['attachment', own.attachmentId]]) {
      assert.ok(before.has(`${table} ${id}`) && !after.has(`${table} ${id}`), table);
    }
    assert.deepEqual([...after].filter(([, { row }]) => row.owner_id === P || row.account_id === P).map(([key]) => key), []);
  });

  await t.test("the owner reads the work, shared and private, with its turns, comments and files", async () => {
    server = await startApiserver(URL_!, jwtSecret, {
      ORBIT_WIKI: 'on', PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY!, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_DRIVE_DIR: filesDir,
    });
    const reading = server;
    const read = async (at: string) => ok(await call(reading, 'GET', `/api${at}`, undefined, undefined, headersOf(oInTeam)), at);
    for (const set of [shared, hidden]) {
      for (const at of [`/sessions/${set.sessionId}`, `/projects/${set.projectId}`, `/schedules/${set.scheduleId}`]) await read(at);
      assert.match((await read(`/tasks/${set.taskId}`)).text, / comment"/, 'the comment is with the task');
      const answers = await rows(
        `SELECT responsible_id, handed_over_to_owners FROM session WHERE id = $1 UNION ALL SELECT responsible_id, handed_over_to_owners FROM task WHERE id = $2
         UNION ALL SELECT responsible_id, handed_over_to_owners FROM project WHERE id = $3 UNION ALL SELECT responsible_id, handed_over_to_owners FROM schedule WHERE id = $4`,
        [set.sessionId, set.taskId, set.projectId, set.scheduleId]);
      assert.deepEqual(answers, Array(4).fill({ responsible_id: userO.userId, handed_over_to_owners: true }));
    }
    // The conversation: `GET /sessions/:id/turns` is only what waits to be sent.
    const { turns } = await readSessionTurns(db, teamId, shared.sessionId, {});
    assert.deepEqual(turns.filter(({ id }) => toUuid(id) === shared.turnId).map(({ text }) => text), ['t queued']);
    const file = await fetch(`http://127.0.0.1:${reading.port}/api/attachments/${fileId}`, { headers: headersOf(oInTeam) });
    assert.deepEqual([file.status, await file.text()], [200, `the team's file ${RUN}`]);
  });
});
