/**
 * Each account's own DingTalk app (docs/design/dingtalk-bot.md §3.3, §6; migration 2412), against a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, the production apiserver (`build/main.js`), and the fake DingTalk it is
 * pointed at (test-support/fake-dingtalk.ts). What it is held to:
 *
 *   (1) 2412 made the tables it describes and wrote no row; the switch is off with none, and a save is then refused
 *       403 before DingTalk is asked;
 *   (2) credentials DingTalk will not trade are refused 400 with DingTalk's own code and message and save nothing; so is
 *       a DingTalk that cannot be asked; what Orbit can refuse by itself asks DingTalk nothing;
 *   (3) good credentials are saved, the Client Secret encrypted, and answered field by field without it;
 *   (4) the same Client ID on a second account is refused 409 and the first account's row is untouched;
 *   (5) the same app saved again keeps its row and what belongs to it; another one replaces the row and frees the Client ID;
 *   (6) PATCH, DELETE, the test message, an access token (refused everywhere), and a secret that cannot be decrypted;
 *   (7) the administrators' switch and removal are an ADMIN's alone;
 *   (8) no answer, log line or stored row carries a Client Secret or an access token.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/dingtalk/dingtalk-app.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import {
  DINGTALK_APP_TAKEN, DINGTALK_APP_TAKEN_MESSAGE, DINGTALK_NOT_ALLOWED, DINGTALK_NOT_ALLOWED_MESSAGE, DINGTALK_NO_OWNER,
} from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { decryptSecret, encryptSecret } from '../providers/provider-crypto';
import { DINGTALK_TEST_MESSAGE } from './dingtalk-app.service';
import { DINGTALK_TEST_API_ENV, SEND_TO_USERS_PATH, TOKEN_PATH } from './dingtalk-protocol';
import { FAKE_BAD_CREDENTIALS, FakeDingTalk } from './test-support/fake-dingtalk';

const URL = process.env.COORDINATOR_PG_URL;
// The apiserver child and this process encrypt and decrypt with the same key.
process.env.PROVIDER_SECRET_KEY = `dingtalk-app-${randomUUID()}`;
const RUN = randomUUID().slice(0, 8);
const MIGRATION = readFileSync(path.resolve(__dirname, '../../prisma/migrations/2412_dingtalk_app/migration.sql'), 'utf8');
const TABLES = [
  'dingtalk_app', 'dingtalk_call_limit', 'dingtalk_chat_route', 'dingtalk_connect_code', 'dingtalk_deployment_setting', 'dingtalk_inbound_event', 'dingtalk_link',
  // 2440's, with dingtalk_connect_code.
  'dingtalk_message', 'dingtalk_outbox',
  // 2457's.
  'dingtalk_setup_session',
  'dingtalk_thread',
];
const ROUTE = '/api/integrations/dingtalk';

const X = { clientId: `ding-x-${RUN}`, clientSecret: `secret-x-${randomUUID()}` };
const Y = { clientId: `ding-y-${RUN}`, clientSecret: `secret-y-${randomUUID()}` };
const X_ROTATED = `${X.clientSecret}-rotated`;
const WRONG = `wrong-secret-${randomUUID()}`;
const SECRETS = [X.clientSecret, X_ROTATED, Y.clientSecret, WRONG];

const APP_KEYS = [
  'alertsInDingTalk', 'approvalsInDingTalk', 'clientId', 'connection', 'createdAt', 'defaultWorkspaceId', 'defaultWorkspacePublicId', 'enabled', 'groupTemplateId', 'hasSecret', 'lastConnectedAt', 'lastError', 'lastMessageAt', 'liveReplies', 'newSessionModel', 'nextAttemptAt',
  'ownerName', 'ownerStaffId', 'quotaExceededAt', 'secretUnreadable', 'showOrbit', 'undelivered', 'updatedAt',
];

test('DingTalk apps: saved only once DingTalk trades the credentials, one account per Client ID, the secret never answered', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const fake = new FakeDingTalk();
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await fake.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  for (const app of [X, Y]) fake.addApp(app.clientId, app.clientSecret);
  const fakeUrl = await fake.start();
  const jwtSecret = `dingtalk-app-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });

  const answers: Reply[] = [];
  const ask = async (method: string, route: string, bearer?: string, body?: unknown) => {
    const reply = await call(server!, method, route, bearer, body);
    answers.push(reply);
    return reply;
  };
  /** Every value `client_secret_enc` held in this run, for (8). */
  const stored = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const appRows = async (): Promise<any[]> => {
    const rows = (await sql.query('SELECT * FROM dingtalk_app ORDER BY created_at, id')).rows;
    for (const row of rows) stored.add(row.client_secret_enc);
    return rows;
  };
  const trades = () => fake.requestsTo(TOKEN_PATH).length;
  async function account(name: string, role: 'ADMIN' | 'MEMBER' = 'MEMBER') {
    const id = randomUUID();
    const email = `dingtalk-${name}-${RUN}@dingtalk.invalid`;
    await db.user.create({ data: { id, email, name: `DingTalk ${name}`, passwordHash: hashPassword(`password-${RUN}`), role } });
    return { id, bearer: await jwt.signAsync({ sub: id, email }) };
  }
  const assertApp = (reply: Reply, expected: Record<string, unknown>, what: string) => {
    assert.equal(reply.status, 200, `${what} answered ${reply.status}: ${reply.text}`);
    assert.deepEqual(Object.keys(reply.json).sort(), ['allowed', 'app', 'pausedUntil'], what);
    assert.deepEqual(Object.keys(reply.json.app).sort(), APP_KEYS, what);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(reply.json.app[key], value, `${what}: ${key}`);
  };

  const [admin, a, b, c] = [await account('admin', 'ADMIN'), await account('a'), await account('b'), await account('c')];

  await t.test('(1) 2412 made its tables, wrote no row and runs again; off with no row, so a save asks DingTalk nothing', async () => {
    const applied = await sql.query(`SELECT finished_at IS NOT NULL AS done FROM _prisma_migrations WHERE migration_name = '2412_dingtalk_app'`);
    assert.deepEqual(applied.rows, [{ done: true }]);
    const tables = async () =>
      (await sql.query(`SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'dingtalk%' ORDER BY 1`)).rows.map((r) => r.table_name);
    assert.deepEqual(await tables(), TABLES);
    await sql.query(MIGRATION);
    assert.deepEqual(await tables(), TABLES);
    for (const table of TABLES) assert.equal((await sql.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
    const unique = await sql.query(
      `SELECT indexname FROM pg_indexes WHERE tablename LIKE 'dingtalk%' AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexname NOT LIKE '%_pkey' ORDER BY 1`,
    );
    assert.deepEqual(unique.rows.map((r) => r.indexname), [
      'dingtalk_app_client_id_key', 'dingtalk_app_owner_id_key', 'dingtalk_chat_route_app_id_conversation_id_key',
      'dingtalk_chat_route_ticket_hash_key', 'dingtalk_inbound_event_app_id_msg_id_key',
      'dingtalk_message_app_id_message_key_key', 'dingtalk_outbox_app_id_alert_key_key', 'dingtalk_outbox_app_id_approval_id_key',
      'dingtalk_outbox_turn_id_key', 'dingtalk_setup_session_poll_token_hash_key', 'dingtalk_setup_session_user_code_key',
    ]);

    server = await startApiserver(url, jwtSecret, { [DINGTALK_TEST_API_ENV]: fakeUrl, NODE_ENV: 'test' });
    assert.deepEqual((await ask('GET', ROUTE, a.bearer)).json, { allowed: false, pausedUntil: null, app: null });
    const refused = await ask('PUT', ROUTE, a.bearer, X);
    assert.equal(refused.status, 403, refused.text);
    assert.equal(refused.json.code, DINGTALK_NOT_ALLOWED);
    assert.equal(refused.json.message, DINGTALK_NOT_ALLOWED_MESSAGE);
    assert.equal(fake.requests.length, 0);
    const on = await ask('PUT', '/api/admin/integrations/dingtalk', admin.bearer, { allowed: true });
    assert.equal(on.status, 200, on.text);
    assert.deepEqual(on.json, { allowed: true, connectedApps: 0, enabledApps: 0 });
  });

  await t.test("(2) credentials DingTalk will not trade: 400 with DingTalk's own reason, and nothing saved", async () => {
    const refused = async (body: unknown, what: string) => {
      const before = trades();
      const reply = await ask('PUT', ROUTE, a.bearer, body);
      assert.equal(reply.status, 400, `${what} answered ${reply.status}: ${reply.text}`);
      assert.deepEqual(await appRows(), [], `${what}: nothing saved`);
      return { reply, asked: trades() - before };
    };
    for (const [body, what] of [
      [{ ...X, clientSecret: WRONG }, 'a wrong secret'],
      [{ ...X, clientId: `ding-nobody-${RUN}` }, 'a Client ID DingTalk does not know'],
    ] as const) {
      const { reply, asked } = await refused(body, what);
      assert.equal(asked, 1, what);
      assert.equal(reply.json.code, 'DINGTALK_CREDENTIALS_REJECTED');
      assert.equal(reply.json.dingtalkCode, FAKE_BAD_CREDENTIALS.code);
      assert.equal(reply.json.dingtalkMsg, FAKE_BAD_CREDENTIALS.message);
      assert.equal(
        reply.json.message,
        `DingTalk did not accept this Client ID and Client Secret: ${FAKE_BAD_CREDENTIALS.message} (code ${FAKE_BAD_CREDENTIALS.code}). Nothing was saved.`,
      );
    }
    fake.everything = { status: 502, contentType: 'text/plain', body: 'bad gateway' };
    const down = await refused(X, 'a DingTalk that gives no usable answer');
    fake.everything = null;
    assert.equal(down.reply.json.code, 'DINGTALK_UNREACHABLE');
    assert.equal(down.reply.json.dingtalkCode, null);
    for (const [body, what] of [
      [{ clientId: X.clientId }, 'no secret'],
      [{ clientId: '   ', clientSecret: X.clientSecret }, 'a blank Client ID'],
      [{ clientId: X.clientId, clientSecret: 'x'.repeat(257) }, 'a secret longer than any'],
    ] as const) assert.equal((await refused(body, what)).asked, 0, `${what}: DingTalk was asked`);
  });

  await t.test('(3) good credentials: the secret stored encrypted, and no secret in PUT or GET', async () => {
    const saved = await ask('PUT', ROUTE, a.bearer, { clientId: ` ${X.clientId} `, clientSecret: `${X.clientSecret}\n` });
    assertApp(saved, {
      clientId: X.clientId, hasSecret: true, secretUnreadable: false, enabled: true, ownerStaffId: null, ownerName: null,
      lastMessageAt: null, lastError: null, quotaExceededAt: null,
    }, 'the save');
    assert.deepEqual(fake.requestsTo(TOKEN_PATH).at(-1)!.body, { appKey: X.clientId, appSecret: X.clientSecret }, 'the trimmed pair');
    const [row, ...others] = await appRows();
    assert.equal(others.length, 0);
    assert.equal(row.owner_id, a.id);
    assert.ok(!row.client_secret_enc.includes(X.clientSecret));
    assert.equal(decryptSecret(row.client_secret_enc), X.clientSecret);
    assertApp(await ask('GET', ROUTE, a.bearer), { clientId: X.clientId, hasSecret: true }, 'the read');
    assert.deepEqual((await ask('GET', ROUTE, b.bearer)).json.app, null, "another account does not see it");
  });

  await t.test('(4) the same Client ID on a second account: 409, and the first keeps its row', async () => {
    const before = await appRows();
    const taken = await ask('PUT', ROUTE, b.bearer, X);
    assert.equal(taken.status, 409, taken.text);
    assert.equal(taken.json.code, DINGTALK_APP_TAKEN);
    assert.equal(taken.json.message, DINGTALK_APP_TAKEN_MESSAGE);
    // With a wrong secret it is DingTalk's refusal: whether a Client ID is taken is told only to who holds its secret.
    assert.equal((await ask('PUT', ROUTE, b.bearer, { ...X, clientSecret: WRONG })).json.code, 'DINGTALK_CREDENTIALS_REJECTED');
    const strip = ({ last_connected_at: _a, ...row }: Record<string, unknown>) => row;
    assert.deepEqual((await appRows()).map(strip), before.map(strip));
  });

  await t.test('(5) the same app again keeps its row and owner; another app replaces it and frees the Client ID', async () => {
    await sql.query(`UPDATE dingtalk_app SET owner_staff_id = 'staff-1', owner_name = 'Someone', last_error = 'old' WHERE owner_id = $1`, [a.id]);
    const [row] = await appRows();
    fake.addApp(X.clientId, X_ROTATED);
    assertApp(await ask('PUT', ROUTE, a.bearer, { ...X, clientSecret: X_ROTATED }), { ownerStaffId: 'staff-1', lastError: null }, 'the same app');
    const [kept] = await appRows();
    assert.equal(kept.id, row.id);
    assert.equal(decryptSecret(kept.client_secret_enc), X_ROTATED);

    assertApp(await ask('PATCH', ROUTE, a.bearer, { enabled: false }), { enabled: false }, 'switched off');
    assertApp(await ask('GET', ROUTE, a.bearer), { showOrbit: true, liveReplies: false }, 'Orbit is shown until it is switched off, and replies come whole until that is switched on');
    const both = { alertsInDingTalk: true, approvalsInDingTalk: true, showOrbit: false, liveReplies: true };
    assertApp(await ask('PATCH', ROUTE, a.bearer, both), both, 'alerts and approvals on, Orbit hidden');
    // DingTalk's id can look like one of Orbit's, and is answered as it was given.
    const groupTemplateId = randomUUID();
    assertApp(await ask('PATCH', ROUTE, a.bearer, { groupTemplateId: ` ${groupTemplateId} ` }), { groupTemplateId, ...both }, 'a group template');
    assertApp(await ask('PATCH', ROUTE, a.bearer, { enabled: false }), { groupTemplateId }, 'left as it is');
    await sql.query(`UPDATE dingtalk_app SET default_engine = 'claude', default_provider = 'a-key', default_model = 'm' WHERE owner_id = $1`, [a.id]);
    const newSessionModel = { engine: 'claude', provider: 'a-key', model: 'm' };
    assertApp(await ask('PUT', ROUTE, a.bearer, Y), { newSessionModel, clientId: Y.clientId, ownerStaffId: null, ownerName: null, groupTemplateId: null, enabled: false, ...both }, 'another app');
    assert.notEqual((await appRows())[0].id, row.id);
    assertApp(await ask('PUT', ROUTE, b.bearer, { ...X, clientSecret: X_ROTATED }), { clientId: X.clientId, enabled: true }, "the old Client ID, now B's");
    assertApp(await ask('PATCH', ROUTE, a.bearer, { enabled: true }), { enabled: true }, 'switched on');
  });

  await t.test('(6) the test message, PATCH, DELETE, an access token, and a secret that cannot be decrypted', async () => {
    assert.equal((await ask('POST', `${ROUTE}/test`, c.bearer)).status, 404, 'no app');
    const nobody = await ask('POST', `${ROUTE}/test`, a.bearer);
    assert.equal(nobody.status, 409, nobody.text);
    assert.equal(nobody.json.code, DINGTALK_NO_OWNER);
    assert.equal(fake.requestsTo(SEND_TO_USERS_PATH).length, 0);
    await sql.query(`UPDATE dingtalk_app SET owner_staff_id = 'staff-2' WHERE owner_id = $1`, [a.id]);
    const sent = await ask('POST', `${ROUTE}/test`, a.bearer);
    assert.equal(sent.status, 200, sent.text);
    assert.deepEqual(sent.json, { sent: true });
    assert.deepEqual(fake.requestsTo(SEND_TO_USERS_PATH).at(-1)!.body, {
      robotCode: Y.clientId, userIds: ['staff-2'], msgKey: 'sampleText', msgParam: JSON.stringify({ content: DINGTALK_TEST_MESSAGE }),
    });
    fake.sendLists = { invalidStaffIdList: ['staff-2'] };
    const undelivered = await ask('POST', `${ROUTE}/test`, a.bearer);
    fake.sendLists = {};
    assert.equal(undelivered.status, 502, undelivered.text);
    assertApp(await ask('GET', ROUTE, a.bearer), { lastError: 'DingTalk does not know this recipient in the app’s organization' }, 'after it');

    assert.equal((await ask('PATCH', ROUTE, c.bearer, { enabled: false })).status, 404);
    assert.equal((await ask('PATCH', ROUTE, a.bearer, { enabled: 'yes' })).status, 400);
    assert.equal((await ask('PATCH', ROUTE, a.bearer, { approvalsInDingTalk: 'yes' })).status, 400);
    for (const groupTemplateId of [1, 'x'.repeat(201)]) assert.equal((await ask('PATCH', ROUTE, a.bearer, { groupTemplateId })).status, 400);

    const pats = new PatService(db as unknown as PrismaService);
    const token = (await pats.issue(a.id, { name: `every scope ${RUN}`, scopes: [...PAT_SCOPES], expiresInDays: 90, createdVia: 'WEB' })).token;
    for (const [method, route, body] of [
      ['GET', ROUTE], ['PUT', ROUTE, Y], ['PATCH', ROUTE, { enabled: false }], ['DELETE', ROUTE], ['POST', `${ROUTE}/test`],
    ] as const) {
      const reply = await ask(method, route, token, body);
      assert.equal(reply.status, 403, `${method} ${route}: ${reply.text}`);
      assert.equal(reply.json.code, 'PAT_FORBIDDEN');
    }

    const inForce = process.env.PROVIDER_SECRET_KEY;
    process.env.PROVIDER_SECRET_KEY = `${inForce}-before-the-rotation`;
    const unreadable = encryptSecret(Y.clientSecret);
    process.env.PROVIDER_SECRET_KEY = inForce;
    await sql.query('UPDATE dingtalk_app SET client_secret_enc = $1 WHERE owner_id = $2', [unreadable, a.id]);
    await appRows();
    assertApp(await ask('GET', ROUTE, a.bearer), { hasSecret: true, secretUnreadable: true }, 'after a rotation');
    assert.equal((await ask('POST', `${ROUTE}/test`, a.bearer)).status, 409);
    assertApp(await ask('PUT', ROUTE, a.bearer, Y), { secretUnreadable: false }, 'entered again');

    for (const what of ['removed', 'removed again']) {
      const removed = await ask('DELETE', ROUTE, a.bearer);
      assert.equal(removed.status, 200, removed.text);
      assert.deepEqual(removed.json, { allowed: true, pausedUntil: null, app: null }, what);
    }
    assert.deepEqual((await appRows()).map((r) => r.owner_id), [b.id]);
  });

  await t.test("(7) the administrators' switch and removal are an ADMIN's alone; off, the apps stay", async () => {
    const remove = `/api/admin/users/${b.id}/dingtalk`;
    for (const [method, route, body] of [
      ['GET', '/api/admin/integrations/dingtalk'], ['PUT', '/api/admin/integrations/dingtalk', { allowed: false }], ['DELETE', remove],
    ] as const) assert.equal((await ask(method, route, a.bearer, body)).status, 403, `a member's ${method} ${route}`);

    const off = await ask('PUT', '/api/admin/integrations/dingtalk', admin.bearer, { allowed: false });
    assert.deepEqual(off.json, { allowed: false, connectedApps: 1, enabledApps: 1 });
    const [setting] = (await sql.query('SELECT * FROM dingtalk_deployment_setting')).rows;
    assert.equal(setting.allowed, false);
    assert.equal(setting.updated_by_id, admin.id);
    assert.equal((await ask('GET', ROUTE, b.bearer)).json.app.clientId, X.clientId, 'the account still sees its app');

    assert.deepEqual((await ask('DELETE', remove, admin.bearer)).json, { removed: true });
    assert.deepEqual((await ask('DELETE', remove, admin.bearer)).json, { removed: false });
    assert.equal((await ask('DELETE', `/api/admin/users/${randomUUID()}/dingtalk`, admin.bearer)).status, 404);
    assert.deepEqual(await appRows(), []);
  });

  await t.test('(8) no answer, log line or row carries a Client Secret, what is stored for one, or an access token', async () => {
    assert.ok(fake.credentials.length > 0 && stored.size >= 4 && server!.output().length < 400_000);
    const said = answers.map((r) => r.text + JSON.stringify(r.headers)).join('\n');
    const kept = JSON.stringify((await sql.query('SELECT * FROM dingtalk_call_limit')).rows);
    for (const secret of [...SECRETS, ...stored, ...fake.credentials]) {
      assert.ok(!said.includes(secret), 'in an answer');
      assert.ok(!server!.output().includes(secret), 'in the log');
      assert.ok(!kept.includes(secret), 'in a row');
    }
  });
});
