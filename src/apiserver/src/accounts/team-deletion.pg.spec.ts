/**
 * An OWNER deletes a team (docs/team-design.md §4.1), against the production apiserver (`build/main.js`) on a PostgreSQL
 * that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/team-deletion.pg.spec.ts
 *
 * The team holds the tenant isolation census's whole set of objects, shared and private (auth/tenant-isolation-fixtures.ts),
 * and what that lacks: a second runner a member added, tokens of each kind, a guest, files whose bytes are in the store, a
 * Cloud Machine and a sandbox running on the in-memory clusters of test-support, and a service's backup set.
 *
 *   (1) an ADMIN, a MEMBER, a VIEWER, somebody outside, an access token and a runner are refused, as is a wrong name, and
 *       no row that names the team has changed;
 *   (2) the OWNER deletes it: every member is out at once, on open streams too; invitations, tokens, links and guests are
 *       gone; sessions, schedules, projects, tasks and watches start and run nothing more; its runners are refused, and the
 *       one a member added is that member's alone; its Cloud Machine and its sandbox are stopped;
 *   (3) it is not erased before its time;
 *   (4) the purge then leaves no column of any table naming the team, found by asking every column of the schema, but the
 *       one exception the design names (BACKUPS), and none of its bytes; the record of who deleted it stays;
 *   (5) the members' own accounts, runners and logins are as they were, and the one who was its only owner closes theirs,
 *       which they could not while the team was there.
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
import { toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { censusFixtures, headersOf, runnerTokenOf, upload, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { issueDriveMountCredential } from '../drive/drive-mount-credential';
import { LocalFileStore } from '../files/file-store';
import { FilesService } from '../files/files.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RUNNER_CALLER_HEADER } from '../runner-api/runner-link-required';
import { managedRunnerWorld } from '../test-support/managed-runner-world';
import { sandboxWorld } from '../test-support/sandbox-world';
import { type HeldStream, openStream } from '../test-support/sse-client';
import { ACCOUNT_PURGE_DAYS } from '../users/account-closure';
import { ACCOUNT_PURGE_GRACE_DAYS, ACCOUNT_PURGED_ACTIVITY, AccountPurge } from '../users/account-purge';
import { TEAM_DELETED_ACTIVITY, TEAM_NAME_MISMATCH } from './accounts.service';
import { TEAM_LAST_OWNER } from './last-team-owner';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** How soon a stream has to have ended: far inside the half minute its own recheck would take. */
const ENDS_WITHIN_MS = 8_000;
/** What may still name an erased account: the bucket's lock holds a service's copies, and this row says when they go. */
const BACKUPS = 'managed_service_backup_set.owner_id';
/** The sum of what an account stores, which a worker recomputes on a timer: that a row is there says something, what it holds does not. */
const RECOMPUTED = 'drive_usage';

type Row = Record<string, unknown>;

test('an owner deletes a team: it closes at once and is erased by the purge', { skip: !URL_, concurrency: 1, timeout: 1_800_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const filesDir = mkdtempSync(path.join(tmpdir(), 'team-deletion-files-'));
  let server: Apiserver | undefined;
  const streams: HeldStream[] = [];
  t.after(async () => {
    for (const stream of streams) stream.close();
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = `team-deletion-${RUN}`;
  const jwtSecret = `team-deletion-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, {
    ORBIT_WIKI: 'on', PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_DRIVE_DIR: filesDir,
  });
  const fixtures = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });
  const { api, ok, account, team, tenant, privateSet, runner } = fixtures;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = async (query: string, values: unknown[] = []): Promise<any[]> => (await sql.query(query, values)).rows;
  const count = async (from: string, values: unknown[]): Promise<number> => (await rows(`SELECT count(*)::int AS n FROM ${from}`, values))[0].n;

  // ── The team, and what it holds ──────────────────────────────────────────────────────────────────────────────────

  await account('root', 'ADMIN'); // of the server, so that nobody below is its last
  const [olga, adam, alice, vera, zoe, gwen] = await Promise.all(
    ['olga', 'adam', 'alice', 'vera', 'zoe', 'gwen'].map((name) => account(name, 'MEMBER')));
  const teamId = await team('harbor', [[olga, 'OWNER'], [adam, 'ADMIN'], [alice, 'ADMIN'], [vera, 'VIEWER']]);
  // Another team of two of them, which nothing here may touch.
  const otherId = await team('atlas', [[adam, 'OWNER'], [olga, 'MEMBER']]);
  const NAME = 'Team harbor';
  const inTeam = (who: CensusAccount, accountId = teamId): CensusAccount => ({ ...who, accountId });
  const own = await tenant(alice, 'alice');
  const shared = await tenant(inTeam(alice), 'harbor');
  const hidden = await privateSet(inTeam(alice), 'hidden', shared);
  await tenant(inTeam(adam, otherId), 'atlas');
  // An admin while they set the team up, and a member from here on.
  await db.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: alice.userId } }, data: { role: 'MEMBER' } });
  // The census's own sandbox names no cluster there is; the one that runs is made below.
  await db.managedSandbox.deleteMany({ where: { accountId: teamId } });

  /** Bytes kept through the attachment door, as the apps upload them; answers their sha256. */
  const attach = async (who: CensusAccount, sessionId: string, content: string): Promise<string> => {
    const reply = ok(await upload(server!, 'POST', `/api/attachments?sessionId=${sessionId}`, headersOf(who), { name: 'kept.txt', type: 'text/plain', content }), 'a file');
    return (await rows('SELECT sha256 FROM attachment WHERE id = $1', [toUuid(reply.json.id)]))[0].sha256;
  };
  /** A Drive file of one chunk, through the upload doors; answers the chunk's sha256. */
  const driveFile = async (who: CensusAccount, content: string): Promise<string> => {
    const bytes = Buffer.from(content);
    const { id } = ok(await api(who, 'POST', '/api/drive/uploads', { name: `kept-${randomUUID()}.txt`, size: bytes.length }), 'a drive upload').json;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const put = await fetch(`http://127.0.0.1:${server!.port}/api/drive/uploads/${id}/chunks/0`, {
      method: 'PUT', headers: { ...headersOf(who), 'content-type': 'application/octet-stream', 'x-orbit-chunk-sha256': sha256 }, body: bytes,
    });
    assert.ok(put.ok, `a chunk answered ${put.status}`);
    ok(await api(who, 'POST', `/api/drive/uploads/${id}/complete`), 'completing the drive upload');
    return sha256;
  };
  const store = new LocalFileStore(filesDir);
  const teamBytes = [await attach(inTeam(alice), shared.sessionId, `the team's ${RUN}`), await driveFile(inTeam(olga), `the team's drive ${RUN}`)];
  const bothBytes = await attach(inTeam(alice), shared.sessionId, `both keep this ${RUN}`);
  assert.equal(await attach(alice, own.sessionId, `both keep this ${RUN}`), bothBytes);
  for (const sha256 of [...teamBytes, bothBytes]) assert.ok(await store.has(sha256));

  // Alice's own machine, added to the team and open to it, with their login on it.
  const laptop = await runner(alice.userId, 'laptop');
  await db.runner.update({ where: { id: laptop }, data: { capabilities: ['source-pin/v1', 'no-machine-login/v1'] } });
  await db.addedRunner.create({ data: { runnerId: laptop, accountId: teamId, personId: alice.userId, opened: true } });

  // The ways in the census has none of.
  const pat = ok(await api(inTeam(olga), 'POST', '/api/access-tokens', { name: 'ci', scopes: ['sessions:read'], expiresInDays: 30 }), 'a token').json.token as string;
  const ownPat = ok(await api(alice, 'POST', '/api/access-tokens', { name: 'mine', scopes: ['sessions:read'], expiresInDays: 30 }), 'a token of their own').json.token as string;
  await db.sessionGuest.create({ data: { sessionId: shared.sessionId, ownerId: teamId, userId: gwen.userId } });
  const { shareToken } = await db.shareLink.findFirstOrThrow({ where: { ownerId: teamId, taskId: { not: null } }, select: { token: true } }).then(({ token }) => ({ shareToken: token }));
  const invites = () => count('account_invite WHERE account_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL', [teamId]);
  await db.managedServiceBackupSet.create({ data: { deploymentId: RUN, serviceId: randomUUID(), ownerId: teamId, passwordEnc: 'sealed' } });

  // Both the team's shared Team Cloud Machine and Olga's seat Cloud Machine, plus a sandbox, all running.
  const cloud = managedRunnerWorld(db);
  await cloud.service.teamMade(teamId, olga.userId);
  await cloud.service.ensure(teamId, 'ensure-harbor', olga.userId);
  const driveById = async (id: string, until: Array<'READY' | 'SLEEPING'> = ['READY']) => {
    for (let i = 0; i < 40; i += 1) {
      const outcome = await cloud.primary.reconcile(id);
      if (until.includes(outcome as 'READY' | 'SLEEPING')) return outcome;
      const after = await db.managedRunner.findUniqueOrThrow({ where: { id } });
      if (after.podUid && after.managementState === 'STARTING') {
        cloud.advance(1_000);
        await cloud.heartbeat(after.runnerId);
      }
      if (after.nextAttemptAt && after.nextAttemptAt > cloud.now() && after.managementState !== 'WAITING_CAPACITY') {
        cloud.clock.ms = after.nextAttemptAt.getTime() + 1;
      }
    }
    throw new Error(`machine ${id} did not reach ${until.join('/')}`);
  };
  const machines = await db.managedRunner.findMany({ where: { ownerId: teamId }, orderBy: { seat: 'asc' } });
  assert.deepEqual(machines.map((m) => [m.seat, m.teamShared]), [[0, true], [1, false]]);
  for (const m of machines) assert.equal(await driveById(m.id), 'READY');
  const [teamMachine, machine] = await db.managedRunner.findMany({ where: { ownerId: teamId }, orderBy: { seat: 'asc' } });
  await issueDriveMountCredential(prisma, { ownerId: teamId, runnerId: machine.runnerId, generation: machine.generation });
  const sandboxes = await sandboxWorld(db);
  await sandboxes.sweepNow();
  const sandbox = await sandboxes.running(teamId, null);

  // ── How the database is read ─────────────────────────────────────────────────────────────────────────────────────

  const columns: Array<{ table: string; column: string; type: string }> = await rows(
    `SELECT c.table_name AS "table", c.column_name AS "column", c.data_type AS type FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = current_schema() AND (c.data_type IN ('uuid', 'text', 'character varying', 'jsonb', 'json') OR c.data_type = 'ARRAY')
      ORDER BY 1, 2`);
  /** Every column naming an account, in either spelling of its id, as `table.column` with how many rows and what they hold. */
  const references = async (accountId: string): Promise<Record<string, string>> => {
    const found: Record<string, string> = {};
    for (const { table, column, type } of columns) {
      const [where, values] = type === 'uuid'
        ? [`"${column}" = $1::uuid`, [accountId]]
        : [`strpos("${column}"::text, $1) > 0 OR strpos("${column}"::text, $2) > 0`, [accountId, uuidToBase62(accountId)]];
      const [{ n, digest }] = await rows(`SELECT count(*)::int AS n, md5(string_agg(t::text, '|' ORDER BY t::text)) AS digest FROM "${table}" t WHERE ${where}`, values);
      if (n > 0) found[`${table}.${column}`] = table === RECOMPUTED ? `${n}` : `${n} ${digest}`;
    }
    return found;
  };
  /** Every row `accountId` owns or is named by, whole, by its table; not RECOMPUTED. */
  const rowsOf = async (accountId: string): Promise<Map<string, Row[]>> => {
    const found = new Map<string, Row[]>();
    for (const { table, column, type } of columns) {
      if (type !== 'uuid' || table === RECOMPUTED || !(['owner_id', 'account_id'].includes(column) || (column === 'id' && ['account', 'user'].includes(table)))) continue;
      found.set(`${table}.${column}`, (await rows(`SELECT to_jsonb(t) AS row FROM "${table}" t WHERE "${column}" = $1 ORDER BY t::text`, [accountId])).map(({ row }) => row));
    }
    return found;
  };
  /** What a runner's credential is answered, asked as `orbit` on its machine asks: the daemon itself calls over the link. */
  const runnerMe = (runnerId: string) => call(server!, 'GET', '/api/runner/me', runnerTokenOf(runnerId, RUN), undefined, { [RUNNER_CALLER_HEADER]: 'cli' });
  const deleteTeam = (who: CensusAccount, name: unknown = NAME) => api(inTeam(who), 'DELETE', '/api/account', { name });
  const refusedAs = (reply: Reply, status: number, code?: string) =>
    assert.deepEqual([reply.status, ...(code ? [reply.json?.code] : [])], [status, ...(code ? [code] : [])], reply.text.slice(0, 300));

  // ── (1) ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  await t.test('(1) nobody but an owner who types its name deletes it, and nothing changes', async () => {
    refusedAs(await call(server!, 'DELETE', '/api/users/me', olga.bearer), 409, TEAM_LAST_OWNER);
    const before = await references(teamId);
    assert.ok(Object.keys(before).length > 60, `the team is named by ${Object.keys(before).length} columns`);
    for (const who of [adam, alice, vera]) refusedAs(await deleteTeam(who), 403, 'TEAM_ROLE_REQUIRED');
    refusedAs(await deleteTeam(zoe), 404, 'ACCOUNT_NOT_FOUND');
    for (const bearer of [pat, runnerTokenOf(shared.runnerId, RUN)]) {
      const { status } = await call(server!, 'DELETE', '/api/account', bearer, { name: NAME }, { 'x-orbit-account': teamId });
      assert.ok([401, 403].includes(status), `a token was answered ${status}`);
    }
    for (const wrong of ['team harbor', 'Team harbo', 'Team atlas']) refusedAs(await deleteTeam(olga, wrong), 409, TEAM_NAME_MISMATCH);
    for (const none of [null, 7]) refusedAs(await deleteTeam(olga, none), 400);
    refusedAs(await deleteTeam(olga, ''), 409, TEAM_NAME_MISMATCH);
    // A person's own account is closed by DELETE /users/me, and by nothing else.
    assert.ok((await api(alice, 'DELETE', '/api/account', { name: 'Tenant alice' })).status >= 400);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: alice.userId } })).closedAt, null);
    // Reading as a member stamps when their token was last used, and nothing of the team's.
    const after = await references(teamId);
    assert.deepEqual(Object.keys(after).filter((column) => after[column] !== before[column] && !column.startsWith('personal_access_token.')), []);
    assert.deepEqual(Object.keys(before).filter((column) => !after[column]), []);
    assert.equal(await count('activity WHERE type = $1', [TEAM_DELETED_ACTIVITY]), 0);
  });

  // ── (2) ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  // One session at work and one waiting, in the state a runner leaves them, and a task that would start by itself.
  await db.task.updateMany({ where: { ownerId: teamId, status: 'OPEN' }, data: { dispatchHold: false } });
  const theirs = await rowsOf(alice.userId);
  const atlas = await references(otherId);
  const people = [olga, adam, alice, vera];
  let purgeBy = '';

  await t.test('(2) the owner deletes it, and everybody is out at once', async () => {
    const open = async (route: string, headers: Record<string, string>) => {
      const stream = await openStream(`http://127.0.0.1:${server!.port}/api${route}`, headers);
      assert.equal(stream.status, 200, stream.body());
      streams.push(stream);
      return stream;
    };
    const ending = [
      ...await Promise.all(people.map((who) => open('/events', headersOf(inTeam(who))))),
      await open(`/sessions/${shared.sessionId}/events`, headersOf(inTeam(vera))),
      await open(`/guest-sessions/${shared.sessionId}/events`, headersOf(gwen)),
    ];
    const staying = await open('/events', headersOf(alice));
    let stayed = true;
    void staying.ended.then(() => { stayed = false; });
    assert.equal((await call(server!, 'GET', `/api/shared/${shareToken}`)).status, 200);
    assert.equal((await call(server!, 'GET', '/api/sessions', pat)).status, 200);
    assert.ok(await invites() > 0);
    ok(await runnerMe(shared.runnerId), "the team's runner");

    const sent = Date.now();
    const answer = ok(await deleteTeam(olga), 'deleting the team').json;
    assert.deepEqual([answer.id && toUuid(answer.id), answer.closed], [teamId, true]);
    purgeBy = answer.purgeBy;
    const days = (Date.parse(purgeBy) - sent) / 86_400_000;
    assert.ok(Math.abs(days - ACCOUNT_PURGE_DAYS) < 0.01, `erased within ${days} days`);

    for (const who of people) {
      refusedAs(await api(inTeam(who), 'GET', '/api/sessions'), 404, 'ACCOUNT_NOT_FOUND');
      const accounts = ok(await api(who, 'GET', '/api/accounts'), 'their accounts').json as Array<{ id: string }>;
      assert.equal(accounts.some(({ id }) => toUuid(id) === teamId), false, 'and it is in nobody’s list');
    }
    const timeout = new Promise((_, reject) => { setTimeout(() => reject(new Error('a stream is still open')), ENDS_WITHIN_MS).unref(); });
    await Promise.race([Promise.all(ending.map((stream) => stream.ended)), timeout]);
    assert.equal(stayed, true, "a member's stream of their own account goes on");
    staying.close();
    refusedAs(await deleteTeam(olga), 404, 'ACCOUNT_NOT_FOUND');
  });

  await t.test('(2) its invitations, tokens, links and guests are gone', async () => {
    assert.equal(await invites(), 0);
    refusedAs(await call(server!, 'GET', '/api/sessions', pat), 401);
    refusedAs(await call(server!, 'GET', `/api/shared/${shareToken}`), 404);
    refusedAs(await api(gwen, 'GET', `/api/guest-sessions/${shared.sessionId}`), 404);
    for (const table of ['personal_access_token', 'service_token', 'enrollment_token', 'drive_mount_credential', 'share_link', 'session_guest', 'model_provider', 'account_secret', 'github_connection']) {
      assert.equal(await count(`"${table}" WHERE owner_id = $1`, [teamId]), 0, table);
    }
  });

  await t.test('(2) its sessions, schedules and automatic starts are stopped', async () => {
    const states = await rows(`SELECT id FROM session WHERE owner_id = $1 AND finished_at IS NULL AND cancel_requested_at IS NULL AND kind <> 'LANDING'`, [teamId]);
    assert.deepEqual(states, [], 'no session goes on');
    assert.ok(await count('session WHERE owner_id = $1', [teamId]) > 5, 'and none is gone yet');
    assert.equal(await count(`schedule WHERE owner_id = $1 AND state <> 'ENDED'`, [teamId]), 0);
    assert.ok(await count('schedule WHERE owner_id = $1', [teamId]) > 0);
    assert.equal(await count(`task WHERE owner_id = $1 AND status = 'OPEN' AND NOT dispatch_hold`, [teamId]), 0);
    assert.ok(await count(`task WHERE owner_id = $1 AND status = 'OPEN'`, [teamId]) > 0);
    assert.equal(await count('project WHERE owner_id = $1 AND started_at IS NOT NULL AND paused_at IS NULL', [teamId]), 0);
    assert.equal(await count(`watch WHERE owner_id = $1 AND state IN ('ACTIVE', 'PAUSED')`, [teamId]), 0);
  });

  await t.test("(2) its runners are refused, and the one a member added is that member's alone", async () => {
    refusedAs(await runnerMe(shared.runnerId), 403, 'ACCOUNT_DISABLED');
    ok(await runnerMe(laptop), "the member's runner");
    assert.equal(await count('added_runner WHERE account_id = $1', [teamId]), 0);
    assert.equal(await count('workspace_machine WHERE runner_id = $1', [laptop]), 0);
    const teams = ok(await api(alice, 'GET', `/api/runners/${laptop}/teams`), 'the teams it could work for').json.teams as Array<{ id: string; addedAt: string | null }>;
    assert.deepEqual(teams.filter(({ id, addedAt }) => addedAt || toUuid(id) === teamId), [], 'it works for none, and this one is not offered');
  });

  await t.test('(2) its Cloud Machines (team shared and seat) and its sandbox are stopped, and keep their disks until the purge', async () => {
    const due = await cloud.primary.dueMappings(50);
    for (const m of [teamMachine, machine]) {
      assert.ok(due.includes(m.id), 'the next pass takes it up');
      await cloud.primary.reconcile(m.id);
      assert.equal((await db.managedRunner.findUniqueOrThrow({ where: { id: m.id } })).managementState, 'DRAINING');
      cloud.cluster.stopPod(m.podName!);
      await driveById(m.id, ['SLEEPING']);
      assert.ok(cloud.cluster.object('persistentvolumeclaims', m.pvcName));
    }

    await sandboxes.sweepNow();
    const stopped = await sandboxes.drive(sandbox.id, 'STOPPED');
    assert.equal(stopped.stopReason, 'ACCOUNT_DISABLED');
    assert.ok(await sandboxes.kube.persistentVolumeClaims.get(sandbox.pvcName));
  });

  // ── (3), (4) ─────────────────────────────────────────────────────────────────────────────────────────────────────

  const purge = new AccountPurge(prisma, new FilesService(prisma, { dir: filesDir, storage: 'local' }), undefined,
    { lifecycle: sandboxes.lifecycle } as never, null, cloud.runtime);

  await t.test('(3) it is not erased before its time', async () => {
    assert.equal(await purge.purge(teamId), null);
    await purge.sweep();
    assert.ok(await count('session WHERE owner_id = $1', [teamId]) > 0);
    for (const sha256 of teamBytes) assert.ok(await store.has(sha256));
  });

  await t.test('(4) the purge leaves nothing that names it', async () => {
    const days = ACCOUNT_PURGE_GRACE_DAYS + 1;
    await sql.query('UPDATE account SET closed_at = closed_at - make_interval(days => $2) WHERE id = $1', [teamId, days]);
    await sql.query('UPDATE file_blob SET last_referenced_at = last_referenced_at - make_interval(days => $2) WHERE sha256 = ANY($1)', [[...teamBytes, bothBytes], days]);
    const owned = Object.keys(await references(teamId));
    assert.equal(await purge.sweep(), 1);

    assert.deepEqual(Object.keys(await references(teamId)), [BACKUPS], `of the ${owned.length} columns that named it`);
    assert.deepEqual(await rows('SELECT password_enc FROM managed_service_backup_set WHERE owner_id = $1', [teamId]), [{ password_enc: null }], 'and nothing opens those copies');
    for (const id of [shared.sessionId, shared.taskId, shared.projectId, shared.runnerId, hidden.sessionId]) {
      assert.deepEqual(Object.keys(await references(id)).filter((column) => !column.startsWith('runner_link_revocation.')), [], 'nor what it owned');
    }
    for (const sha256 of teamBytes) assert.equal(await store.has(sha256), false, 'its bytes are gone from the store');
    assert.ok(await store.has(bothBytes), 'and what a member keeps too is not');
    assert.equal(cloud.cluster.object('persistentvolumeclaims', teamMachine.pvcName), undefined, "its Team Cloud Machine's disk is gone");
    assert.equal(cloud.cluster.object('persistentvolumeclaims', machine.pvcName), undefined, "its Cloud Machine's disk is gone");
    assert.equal(await sandboxes.kube.persistentVolumeClaims.get(sandbox.pvcName), null, "and its sandbox's");
    assert.equal(await count('activity WHERE type = $1', [ACCOUNT_PURGED_ACTIVITY]), 1);
  });

  await t.test('(4) and who deleted it can still be read', async () => {
    const record = await rows(`SELECT actor_id, payload FROM activity WHERE type = $1`, [TEAM_DELETED_ACTIVITY]);
    // The census adds a member of its own to each team it fills.
    const members = record[0]?.payload.members;
    assert.ok(members >= people.length);
    assert.deepEqual(record, [{ actor_id: olga.userId, payload: { name: NAME, members, purgeDays: ACCOUNT_PURGE_DAYS } }]);
  });

  // ── (5) ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  await t.test("(5) the members' own accounts, runners and logins are as they were", async () => {
    const now = await rowsOf(alice.userId);
    const changed: string[] = [];
    let checked = 0;
    for (const [place, before] of theirs) {
      checked += before.length;
      const after = now.get(place)!;
      if (JSON.stringify(after) === JSON.stringify(before)) continue;
      for (const row of before) {
        const same = after.find((each) => (row.id ? each.id === row.id : JSON.stringify(each) === JSON.stringify(row)));
        const columnsOf = same ? Object.keys(row).filter((column) => JSON.stringify(row[column]) !== JSON.stringify(same[column])) : ['gone'];
        changed.push(...columnsOf.map((column) => `${place.split('.')[0]}.${column}`));
      }
    }
    t.diagnostic(`${checked} rows of a member's own; changed: ${[...new Set(changed)].join(', ') || 'none'}`);
    assert.ok(checked > 100);
    assert.deepEqual([...new Set(changed)], []);
    assert.deepEqual(await references(otherId), atlas, 'nor is another team of theirs');
    assert.equal((await call(server!, 'GET', '/api/sessions', ownPat)).status, 200, 'their own token works');
    ok(await api(alice, 'GET', `/api/sessions/${own.sessionId}`), 'their own session');
    assert.equal(await count('runner WHERE id = $1 AND owner_id = $2', [laptop, alice.userId]), 1);
  });

  await t.test('(5) and the one who was its only owner closes their own account', async () => {
    const closed = ok(await call(server!, 'DELETE', '/api/users/me', olga.bearer), 'closing their account').json;
    assert.equal(closed.closed, true);
  });
});
