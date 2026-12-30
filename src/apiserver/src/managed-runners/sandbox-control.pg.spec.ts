/**
 * The sandbox control routes (sandbox-control.ts, sandbox.controller.ts; docs/sandbox-design.md §7.1, §8 "Auth", S9,
 * S17, S18; acceptance §12.11 and §12.9's first two bullets) on the production apiserver — `build/main.js`, the whole
 * AppModule, as a child process — over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-control.pg.spec.ts
 *
 * The server's sandbox runtime is the real SandboxLifecycle over the profile fixture, with a Kubernetes client that
 * answers nothing and a worker that never starts (a preload replaces `createSandboxRuntime`): a created sandbox stays
 * RESOLVING, and a spec that needs another state writes it, as the worker would have. What is under test is the
 * routes, their rules and their rows, not the lifecycle (sandbox-lifecycle.pg.spec.ts).
 *
 * Account A owns runners R1 and R2 (self-managed) and M (managed), and sessions on them; account B has a runner of
 * its own and a session on it.
 *
 *   1. Switch off (no runtime): every route 404s, at both doors, before any credential is read.
 *   2. Credentials: no login, a personal access token (real, and forged), a terminal-prefixed token and a forged login
 *      are refused at the owner's door; a bad runner token at the runner's; a managed runner's call without its
 *      instance headers is refused, and with them is admitted.
 *   3. The mode gate (§12.11): a session in Plan, in Don't Ask, or whose actual mode is Plan or Don't Ask while its
 *      own is wider, is refused 403 SANDBOX_REFUSED_IN_MODE on create and on wake, whether the header spells the
 *      session as a public id (the CLI) or as a raw UUID (a direct call), and writes nothing; Auto is allowed.
 *   4. The session rule (S9, §7.1): a header naming a session on another runner, another account's, a deleted or a
 *      completed one, or none at all is 403 SANDBOX_SESSION_REFUSED on every route, and writes nothing.
 *   5. No header is the owner's path (S17): create is allowed and the sandbox runs for no session; with a header it
 *      runs for the session; the same at the owner's web login.
 *   6. Another account gets 404 on wake, extend, stop and delete, at both doors, and the rows stay as they were; its
 *      list never shows A's sandboxes.
 *   7. A disabled account is refused at both doors.
 *   8. Wake takes a new cpu and resizes the memory with it, refuses (400) a cpu that is no number of half cores and an
 *      older runner's memoryGiB that is not what the cpu gives, accepts one that is, and refuses what is not stopped.
 *   9. Extend adds minutes to a running sandbox up to 8 hours from the run's start, and refuses beyond it.
 *  10. List puts the calling session's sandboxes first; stop records AGENT for a session and OWNER for none; delete
 *      purges.
 *  11. The seed's routes (T16): only the session the sandbox runs for reports its seed, through its runner; progress
 *      moves SEEDING's stall deadline, the end goes RUNNING with the failure, if any, in seed_failure; the owner's
 *      door has no seed route.
 *  12. The purpose (§5): a create with no `purpose`, a blank one or one that is not a string is refused 400
 *      SANDBOX_PURPOSE_REQUIRED at both doors, in English, and writes nothing; the runner's door, for a call that
 *      sends none at all (a runner from before the field), also names the release to update to (§12.13). One over 200
 *      characters is 400 SANDBOX_PURPOSE_TOO_LONG. A given purpose is stored trimmed, on one line, and comes back in
 *      the create receipt, in both doors' lists and in the stop and delete receipts; a row from before the column
 *      lists with `purpose: null`.
 *  13. Admin → Sandboxes (`GET` and `PUT /api/admin/sandboxes`): "Largest sandbox (CPU cores)" is 16 with nothing set;
 *      an administrator lowers, raises and clears it, and the same server process holds the next create and the next
 *      wake to it, at both doors, with no restart; cleared, any cpu is admitted; an ordinary account, a personal
 *      access token, a runner and a stranger are refused both routes and nothing is written; what it may be set to
 *      is a positive number of half cores or null. An older runner's `memoryGiB` on create is accepted when it is
 *      what its cpu gives and refused 400 otherwise.
 *  14. Previews (docs/cloud-services-design.md §5.1): expose and unexpose at both doors. Plan and Don't Ask, own or
 *      actual, refuse both 403 SANDBOX_REFUSED_IN_MODE; another account's sandbox is 404 at both; a port that is out of
 *      range, a fraction or text is 400; and `visibility: public`, whatever else the body says, writes no PUBLIC route.
 *      The lists show `previews`. What a running sandbox's expose does in the cluster is sandbox-preview.pg.spec.ts.
 *
 * `src/web/src/test/sandboxAdminPayloads.json` holds case 13's answers for the web's tests of Admin → Sandboxes. With
 * SANDBOX_ADMIN_WIRE_OUT set to a file, this spec writes what the server answered there (the capture); without it,
 * it holds the committed file to the server: the same answers, value for value.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  MANAGED_RUNNER_GENERATION_HEADER,
  MANAGED_RUNNER_INSTANCE_CAPABILITY,
  MANAGED_RUNNER_POD_UID_HEADER,
  toUuid,
  uuidToBase62,
} from '@orbit/shared';
import { RunnerStatus, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { SANDBOX_PURPOSE_RELEASE } from './sandbox-exec-protocol';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** build/managed-runners → build. */
const BUILD = path.resolve(__dirname, '..');
const ADMIN_FIXTURE = path.resolve(BUILD, '../../web/src/test/sandboxAdminPayloads.json');

/**
 * Replaces the sandbox runtime a server builds: the real lifecycle, a Kubernetes client that answers nothing, no worker,
 * no readiness and no sweep. It is the switch on (`enabled`), whatever the server's environment says.
 */
const PRELOAD = String.raw`'use strict';
const Module = require('module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (/(^|[\\/])sandbox-worker(\.js)?$/.test(request) && exported && !exported.__specPatched) {
    exported.__specPatched = true;
    exported.createSandboxRuntime = (deps) => {
      const build = process.env.SPEC_BUILD_DIR;
      const { SandboxLifecycle } = require(build + '/managed-runners/sandbox-lifecycle.js');
      const { testManagedRunnerProfile } = require(build + '/test-support/managed-runner-profile.fixture.js');
      const nothing = () => new Proxy(function () {}, { get: (_t, key) => (key === 'then' ? undefined : nothing()), apply: async () => undefined });
      const kube = nothing();
      const images = { resolve: async () => { throw new Error('no registry in this spec'); } };
      const quiet = { log() {}, warn() {}, error() {} };
      const profile = testManagedRunnerProfile({ sandbox: true });
      profile.sandbox.android = require(build + '/test-support/android-sandbox-profile.fixture.js').testAndroidProfile();
      const lifecycle = new SandboxLifecycle(deps.prisma, kube, profile, images, { log: quiet, previewsEnabled: true, readiness: { refusal: async () => null, androidRefusal: async () => null } });
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`;

interface Person {
  id: string;
  email: string;
  password: string;
}

test('sandbox control routes: auth, the session rule, the mode gate, account boundary and eligibility', {
  skip: !URL_, concurrency: 1, timeout: 900_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const servers: Apiserver[] = [];
  t.after(async () => {
    for (const server of servers) await server.stop();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const scratch = path.join(tmpdir(), `sandbox-control-${RUN}`);
  mkdirSync(scratch, { recursive: true });
  const preload = path.join(scratch, 'preload.cjs');
  writeFileSync(preload, PRELOAD);

  // ── accounts, runners, sessions ─────────────────────────────────────────────────────────────────────────────
  const account = async (name: string): Promise<Person> => {
    const user = { id: randomUUID(), email: `${name}-${RUN}@sandbox-control.invalid`, password: `pw-${name}-${RUN}` };
    await sql.query(`INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'MEMBER')`, [user.id, user.email, name, hashPassword(user.password)]);
    return user;
  };
  const a = await account('owner');
  const b = await account('stranger');
  const d = await account('disabled');
  const runner = async (owner: Person, name: string) => {
    const token = generateToken(32);
    const id = randomUUID();
    await prisma.runner.create({
      data: { id, ownerId: owner.id, name: `machine ${name} ${RUN}`, tokenHash: sha256(token), status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date() },
    });
    return { id, token };
  };
  const r1 = await runner(a, 'r1');
  const r2 = await runner(a, 'r2');
  const m = await runner(a, 'managed');
  const rb = await runner(b, 'b');
  const rd = await runner(d, 'd');
  const POD_UID = randomUUID();
  await prisma.managedRunner.create({
    data: {
      ownerId: a.id, runnerId: m.id, clusterKey: 'sandbox-control-spec', namespace: 'orbit', pvcName: `mr-data-${m.id}`,
      desiredState: 'SLEEPING', managementState: 'SLEEPING', generation: 1, podUid: POD_UID,
    },
  });
  const instance = { 'x-orbit-runner-capabilities': MANAGED_RUNNER_INSTANCE_CAPABILITY, [MANAGED_RUNNER_GENERATION_HEADER]: '1', [MANAGED_RUNNER_POD_UID_HEADER]: POD_UID };

  const session = async (owner: Person, runnerId: string, fields: { permissionMode?: string; actualPermissionMode?: string; deletedAt?: Date; completedAt?: Date } = {}) =>
    (await prisma.session.create({
      data: {
        ownerId: owner.id, creatorId: owner.id, assignedRunnerId: runnerId, provider: 'claude', engine: 'claude', model: 'claude-opus-5-5',
        title: `sandbox control ${RUN}`, prompt: 'p', turnState: null, dispatchOrigin: SessionDispatchOrigin.USER, ...fields,
      },
      select: { id: true },
    })).id;
  const sAuto = await session(a, r1.id, { permissionMode: 'auto', actualPermissionMode: 'auto' });
  const sBypass = await session(a, r1.id, { permissionMode: 'bypassPermissions', actualPermissionMode: 'bypassPermissions' });
  const sAuto2 = await session(a, r1.id, { permissionMode: 'auto', actualPermissionMode: 'auto' });
  const sPlan = await session(a, r1.id, { permissionMode: 'plan', actualPermissionMode: 'plan' });
  const sDontAsk = await session(a, r1.id, { permissionMode: 'dontAsk' });
  const sActualPlan = await session(a, r1.id, { permissionMode: 'bypassPermissions', actualPermissionMode: 'plan' });
  const sActualDontAsk = await session(a, r1.id, { permissionMode: 'auto', actualPermissionMode: 'dontAsk' });
  const sOtherRunner = await session(a, r2.id, { permissionMode: 'auto' });
  const sDeleted = await session(a, r1.id, { permissionMode: 'auto', deletedAt: new Date() });
  const sCompleted = await session(a, r1.id, { permissionMode: 'auto', completedAt: new Date() });
  const sOnManaged = await session(a, m.id, { permissionMode: 'auto' });
  const sB = await session(b, rb.id, { permissionMode: 'auto' });

  const JWT_SECRET = `sandbox-control-${randomUUID()}`;
  const on = await startApiserver(url, JWT_SECRET, { NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: BUILD });
  servers.push(on);
  const off = await startApiserver(url, JWT_SECRET);
  servers.push(off);

  const login = async (server: Apiserver, user: Person) => {
    const reply = await call(server, 'POST', '/api/auth/login', undefined, { email: user.email, password: user.password });
    assert.equal(reply.status, 201, reply.text);
    return reply.json.accessToken as string;
  };
  const ownerA = await login(on, a);
  const ownerB = await login(on, b);
  const ownerD = await login(on, d);
  const ownerAOff = await login(off, a);
  const issued = await call(on, 'POST', '/api/access-tokens', ownerA, { name: `sandbox ${RUN}`, scopes: ['tasks:read'], expiresInDays: 30 });
  assert.equal(issued.status, 201, issued.text);
  const pat: string = issued.json.token;

  const rows = async (where = 'true', args: unknown[] = []) =>
    (await sql.query(`SELECT * FROM managed_sandbox WHERE account_id IN ($1, $2, $3) AND ${where} ORDER BY created_at`, [a.id, b.id, d.id, ...args])).rows;
  const count = async () => Number((await sql.query(`SELECT count(*)::int AS n FROM managed_sandbox WHERE account_id IN ($1, $2, $3)`, [a.id, b.id, d.id])).rows[0].n);
  const spelled = (uuid: string) => uuidToBase62(uuid);
  const rcall = (server: Apiserver, r: { token: string }, method: string, route: string, session?: string, body?: unknown, more: Record<string, string> = {}): Promise<Reply> =>
    call(server, method, `/api/runner/sandboxes${route}`, r.token, body, { ...(session ? { 'x-orbit-session-id': session } : {}), ...more });
  const ocall = (server: Apiserver, token: string | undefined, method: string, route: string, body?: unknown): Promise<Reply> =>
    call(server, method, `/api/sandboxes${route}`, token, body);
  const code = (reply: Reply) => (reply.json?.code ?? reply.json?.message?.code) as string | undefined;

  /** A sandbox row as the worker would leave it, in `state`, made through the route first. */
  /** Takes a row out of the account's caps (2 running, 5 kept), as if it had ended: the caps are the lifecycle's to test. */
  const park = (id: string) => sql.query(`UPDATE managed_sandbox SET reserved_pods = 0, reserved_disk_gib = 0 WHERE id = $1`, [id]);
  /** What every create of this spec says it is for, unless the purpose is what it tests (12). */
  const PURPOSE = 'Check the sandbox control routes';
  const made = async (r: { token: string }, session: string | undefined, body: object = {}) => {
    const reply = await rcall(on, r, 'POST', '', session, { purpose: PURPOSE, ...body });
    assert.equal(reply.status, 202, reply.text);
    const id = toUuid(reply.json.id as string);
    await park(id);
    return id;
  };
  const setState = (id: string, set: string) => sql.query(`UPDATE managed_sandbox SET ${set} WHERE id = $1`, [id]);
  const stopped = (id: string) => setState(id, `state = 'STOPPED', has_run = true, reserved_disk_gib = disk_gib, reserved_pods = 0, reserved_cpu = 0, reserved_memory_mib = 0, reserved_ephemeral_mib = 0, reserved_attachments = 0, stopped_at = now(), purge_at = now() + interval '30 days'`);
  const running = (id: string, minutesIn = 10) => setState(id, `state = 'RUNNING', has_run = true, run_started_at = now() - interval '${minutesIn} minutes', stops_at = now() + interval '${120 - minutesIn} minutes', ttl_minutes = 120`);

  await t.test('Android receipts, account list and Linux-only HTTP actions', async () => {
    const body = { purpose: PURPOSE, kind: 'ANDROID', profile: 'api36-tablet' };
    const reply = await ocall(on, ownerA, 'POST', '', body);
    assert.equal(reply.status, 202, reply.text);
    const { id, kind, profile, state } = reply.json;
    assert.deepEqual([kind, profile, state], ['ANDROID', 'api36-tablet', 'STARTING']);
    const list = await ocall(on, ownerA, 'GET', '');
    assert.ok(list.text.includes('api36-tablet'));
    for (const refused of [
      await ocall(on, ownerA, 'POST', '/' + id + '/wake', {}),
      await rcall(on, r1, 'POST', '', spelled(sAuto), { ...body, seed: 'checkout' }),
      await rcall(on, r1, 'POST', '/' + id + '/seed/progress', spelled(sAuto)),
      await rcall(on, r1, 'POST', '/' + id + '/seed/end', spelled(sAuto), { failure: null }),
    ]) assert.deepEqual([refused.status, code(refused)], [400, 'SANDBOX_ANDROID_ACTION_UNSUPPORTED'], refused.text);
    const fixed = await ocall(on, ownerA, 'POST', '', { ...body, cpu: 2 });
    assert.deepEqual([fixed.status, code(fixed)], [400, 'ANDROID_PROFILE_FIXED']);
    await park(toUuid(id));
  });

  await t.test('1. switch off: every route 404s at both doors', async () => {
    const before = await count();
    for (const reply of [
      await rcall(off, r1, 'POST', '', undefined, {}),
      await rcall(off, r1, 'GET', ''),
      await rcall(off, r1, 'POST', `/${randomUUID()}/stop`),
      await ocall(off, ownerAOff, 'POST', '', {}),
      await ocall(off, ownerAOff, 'GET', ''),
      await ocall(off, undefined, 'DELETE', `/${randomUUID()}`),
    ]) assert.equal(reply.status, 404, reply.text);
    assert.equal(await count(), before);
  });

  await t.test('2. credentials: logins, tokens and the managed runner\'s instance headers', async () => {
    const before = await count();
    assert.equal((await ocall(on, undefined, 'POST', '', {})).status, 401, 'no login');
    assert.equal((await ocall(on, `${ownerA.slice(0, -4)}AAAA`, 'GET', '')).status, 401, 'a forged login');
    assert.equal((await ocall(on, pat, 'GET', '')).status, 403, 'a personal access token is refused');
    assert.equal((await ocall(on, pat, 'POST', '', {})).status, 403, 'a personal access token cannot create');
    assert.equal((await ocall(on, `orbit_pat_${randomUUID()}`, 'GET', '')).status, 401, 'a forged personal access token');
    assert.equal((await ocall(on, `orbit_term_${randomUUID()}`, 'POST', '', {})).status, 401, 'a forged terminal credential');
    assert.equal((await rcall(on, { token: 'not-a-runner-token' }, 'GET', '')).status, 401, 'a bad runner token');
    const bare = await rcall(on, m, 'POST', '', sOnManaged, {});
    assert.equal(bare.status, 403, `a managed runner without its instance headers: ${bare.text}`);
    assert.equal(await count(), before, 'nothing was written');
    const admitted = await rcall(on, m, 'POST', '', sOnManaged, { purpose: PURPOSE }, instance);
    assert.equal(admitted.status, 202, admitted.text);
    await sql.query(`DELETE FROM managed_sandbox WHERE id = $1`, [toUuid(admitted.json.id)]);
  });

  await t.test('3. Plan and Don\'t Ask are refused for create and wake, however the call arrives; Auto is allowed', async () => {
    const target = await made(r1, sAuto);
    await stopped(target);
    const before = await count();
    for (const [name, s] of [['plan', sPlan], ['dontAsk', sDontAsk], ['actual plan under a wider own mode', sActualPlan], ['actual dontAsk', sActualDontAsk]] as const) {
      // The CLI sends the public id; a direct call may send the raw UUID; the tool path is the same route.
      for (const header of [spelled(s), s]) {
        const created = await rcall(on, r1, 'POST', '', header, { seed: 'none' });
        assert.equal(created.status, 403, `${name} create: ${created.text}`);
        assert.equal(code(created), 'SANDBOX_REFUSED_IN_MODE', name);
        const woken = await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, header, {});
        assert.equal(woken.status, 403, `${name} wake: ${woken.text}`);
        assert.equal(code(woken), 'SANDBOX_REFUSED_IN_MODE', name);
      }
    }
    assert.equal(await count(), before, 'a refusal writes no sandbox');
    assert.equal((await rows('id = $4', [target]))[0].state, 'STOPPED', 'and wakes nothing');
    const allowed = await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, spelled(sAuto), {});
    assert.equal(allowed.status, 202, allowed.text);
    assert.equal((await rows('id = $4', [target]))[0].state, 'WAKING');
    await park(target);
  });

  await t.test('4. the session rule: a header must name a live session of the account that the calling runner hosts', async () => {
    const target = await made(r1, sAuto);
    const before = await count();
    const bad: Array<[string, string]> = [
      ['a session on another runner of the account', sOtherRunner],
      ['another account\'s session', sB],
      ['a deleted session', sDeleted],
      ['a completed session', sCompleted],
      ['a session that does not exist', randomUUID()],
      ['not an id', 'not-a-session'],
      ['a managed runner\'s session from another runner', sOnManaged],
    ];
    for (const [name, header] of bad) {
      const asked = [
        await rcall(on, r1, 'POST', '', header, {}),
        await rcall(on, r1, 'GET', '', header),
        await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, header, {}),
        await rcall(on, r1, 'POST', `/${spelled(target)}/extend`, header, { minutes: 5 }),
        await rcall(on, r1, 'POST', `/${spelled(target)}/stop`, header),
        await rcall(on, r1, 'DELETE', `/${spelled(target)}`, header),
        await rcall(on, r1, 'POST', `/${spelled(target)}/seed/progress`, header),
        await rcall(on, r1, 'POST', `/${spelled(target)}/seed/end`, header, { failure: null }),
      ];
      for (const reply of asked) {
        assert.equal(reply.status, 403, `${name}: ${reply.text}`);
        assert.equal(code(reply), 'SANDBOX_SESSION_REFUSED', name);
      }
    }
    // The other runner's own session is fine on that runner.
    assert.equal((await rcall(on, r2, 'GET', '', sOtherRunner)).status, 200);
    assert.equal(await count(), before);
    assert.equal((await rows('id = $4', [target]))[0].state, 'RESOLVING');
  });

  await t.test('5. no header is the owner\'s path (S17): the sandbox runs for no session; with one, for that session', async () => {
    const none = await rcall(on, r1, 'POST', '', undefined, { purpose: PURPOSE });
    assert.equal(none.status, 202, none.text);
    assert.equal(none.json.state, 'RESOLVING');
    await park(toUuid(none.json.id));
    const row = (await rows('id = $4', [toUuid(none.json.id)]))[0];
    assert.equal(row.runs_for_session_id, null);
    assert.equal(row.created_by_session_id, null);
    assert.equal(row.account_id, a.id);
    assert.equal(row.created_by_runner_id, r1.id);
    assert.equal(row.seed_requested, false);
    const mine = await rcall(on, r1, 'POST', '', spelled(sAuto), { purpose: PURPOSE, seed: 'checkout', ttlMinutes: 60 });
    assert.equal(mine.status, 202, mine.text);
    await park(toUuid(mine.json.id));
    const mineRow = (await rows('id = $4', [toUuid(mine.json.id)]))[0];
    assert.equal(mineRow.runs_for_session_id, sAuto);
    assert.equal(mineRow.created_by_session_id, sAuto);
    assert.equal(mineRow.seed_requested, true);
    assert.equal(mineRow.ttl_minutes, 60);
    const web = await ocall(on, ownerA, 'POST', '', { purpose: PURPOSE, cpu: 0.5, memoryGiB: 2, diskGiB: 5 });
    assert.equal(web.status, 202, web.text);
    await park(toUuid(web.json.id));
    const webRow = (await rows('id = $4', [toUuid(web.json.id)]))[0];
    assert.equal(webRow.runs_for_session_id, null);
    assert.equal(webRow.created_by_runner_id, null);
    assert.equal([webRow.cpu, webRow.memory_mib, webRow.disk_gib].join(','), '500,2048,5');
    const bad = await rcall(on, r1, 'POST', '', undefined, { purpose: PURPOSE, seed: 'everything' });
    assert.equal(bad.status, 400, bad.text);
    // Memory is no input: an older runner's memoryGiB that is not what its cpu gives is refused, in those words.
    const bigger = await rcall(on, r1, 'POST', '', undefined, { purpose: PURPOSE, memoryGiB: 64 });
    assert.equal(bigger.status, 400, bigger.text);
    assert.equal(code(bigger), 'SANDBOX_MEMORY_FOLLOWS_CPU');
    assert.equal(bigger.json.message, 'Memory follows CPU at 4 GiB per core; set cpu instead.');
    // Nor is disk: an older runner's diskGiB that is not what its cpu gives is refused, in those words.
    const disk = await rcall(on, r1, 'POST', '', undefined, { purpose: PURPOSE, diskGiB: 21 });
    assert.deepEqual([disk.status, code(disk), disk.json.message], [400, 'SANDBOX_DISK_FOLLOWS_CPU', 'Disk follows CPU at 10 GiB per core; set cpu instead.'], disk.text);
  });

  await t.test('6. another account gets 404 on every route, at both doors, and nothing of A\'s changes', async () => {
    const target = await made(r1, sAuto2);
    await running(target);
    const snapshot = JSON.stringify(await rows('id = $4', [target]));
    const lists = [await rcall(on, rb, 'GET', '', sB), await ocall(on, ownerB, 'GET', '')];
    // Narrowing by A's session is no way in: B's answer is the one for an id that names nothing.
    lists.push(await ocall(on, ownerB, 'GET', `?runsForSessionId=${spelled(sAuto2)}`), await ocall(on, ownerB, 'GET', `?runsForSessionId=${spelled(randomUUID())}`));
    for (const list of lists) {
      assert.equal(list.status, 200, list.text);
      assert.deepEqual(list.json, [], 'B lists none of A\'s sandboxes');
    }
    const narrowed = await ocall(on, ownerA, 'GET', `?runsForSessionId=${spelled(sAuto2)}`);
    assert.equal(narrowed.json.some((s: { id: string }) => toUuid(s.id) === target), true, 'A narrows to its session\'s own');
    const asked = [
      await rcall(on, rb, 'POST', `/${spelled(target)}/wake`, undefined, {}),
      await rcall(on, rb, 'POST', `/${spelled(target)}/extend`, sB, { minutes: 5 }),
      await rcall(on, rb, 'POST', `/${spelled(target)}/stop`, sB),
      await rcall(on, rb, 'DELETE', `/${spelled(target)}`),
      await rcall(on, rb, 'POST', `/${spelled(target)}/seed/progress`, sB),
      await rcall(on, rb, 'POST', `/${spelled(target)}/seed/end`, sB, { failure: 'x' }),
      await ocall(on, ownerB, 'POST', `/${spelled(target)}/wake`, {}),
      await ocall(on, ownerB, 'POST', `/${spelled(target)}/extend`, { minutes: 5 }),
      await ocall(on, ownerB, 'POST', `/${spelled(target)}/stop`),
      await ocall(on, ownerB, 'DELETE', `/${spelled(target)}`),
    ];
    for (const reply of asked) assert.equal(reply.status, 404, reply.text);
    // The same answer as an id that names nothing.
    const nothing = await rcall(on, rb, 'POST', `/${randomUUID()}/stop`, sB);
    assert.equal(nothing.status, 404);
    assert.equal(JSON.stringify(await rows('id = $4', [target])), snapshot, 'the row is as it was');
    // B's header on A's runner is not B's runner's session.
    assert.equal((await rcall(on, rb, 'POST', '', spelled(sAuto), {})).status, 403);
    assert.equal((await ocall(on, ownerA, 'GET', '')).json.some((s: { id: string }) => toUuid(s.id) === target), true, 'A sees it');
  });

  await t.test('7. a disabled account is refused at both doors', async () => {
    await sql.query(`UPDATE "user" SET disabled_at = now() WHERE id = $1`, [d.id]);
    const before = await count();
    const runnerReply = await rcall(on, rd, 'POST', '', undefined, {});
    assert.equal(runnerReply.status, 403, runnerReply.text);
    assert.equal(code(runnerReply), 'ACCOUNT_DISABLED');
    const webReply = await ocall(on, ownerD, 'POST', '', {});
    assert.ok([401, 403].includes(webReply.status), webReply.text);
    assert.equal(await count(), before);
  });

  await t.test('8. wake takes a new cpu and resizes memory with it, and wakes only what is stopped', async () => {
    const target = await made(r1, undefined);
    const early = await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, undefined, {});
    assert.equal(early.status, 409, early.text);
    assert.equal(code(early), 'SANDBOX_NOT_WAKEABLE');
    await stopped(target);
    // An older runner asking for more memory alone: refused, and told what to set.
    const over = await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, undefined, { memoryGiB: 16 });
    assert.deepEqual([over.status, code(over), over.json.message], [400, 'SANDBOX_MEMORY_FOLLOWS_CPU', 'Memory follows CPU at 4 GiB per core; set cpu instead.'], over.text);
    for (const cpu of [1.2, 0, -1]) {
      const step = await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, undefined, { cpu });
      assert.deepEqual([step.status, code(step), step.json.message], [400, 'SANDBOX_CPU_INVALID', `A sandbox's cpu is a positive number of cores in steps of 0.5; ${cpu} was asked for.`], step.text);
    }
    assert.deepEqual([(await rows('id = $4', [target]))[0].state, (await rows('id = $4', [target]))[0].memory_mib], ['STOPPED', 4096]);
    const bigger = await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, spelled(sAuto), { cpu: 2, ttlMinutes: 30 });
    assert.equal(bigger.status, 202, bigger.text);
    assert.deepEqual([bigger.json.state, bigger.json.cpuMillis, bigger.json.memoryMiB], ['WAKING', 2000, 8192], 'a wake with a new cpu resizes the memory with it');
    const row = (await rows('id = $4', [target]))[0];
    assert.equal([row.memory_mib, row.cpu, row.ttl_minutes].join(','), '8192,2000,30');
    assert.equal(row.runs_for_session_id, sAuto);
    const reserved = await sql.query(`SELECT reserved_memory_mib FROM managed_sandbox WHERE id = $1`, [target]);
    assert.equal(reserved.rows[0].reserved_memory_mib, 8192, 'the larger size is reserved before any Pod');
    // An older runner's wake that names the memory its cpu gives is accepted.
    await stopped(target);
    const older = await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, undefined, { cpu: 4, memoryGiB: 16 });
    assert.deepEqual([older.status, older.json.cpuMillis, older.json.memoryMiB], [202, 4000, 16_384], older.text);
    // A wake from the owner's terminal runs for no session.
    await stopped(target);
    assert.equal((await rcall(on, r1, 'POST', `/${spelled(target)}/wake`, undefined, {})).status, 202);
    assert.equal((await rows('id = $4', [target]))[0].runs_for_session_id, null);
    await park(target);
  });

  await t.test('9. extend adds time to a running sandbox, never past 8 hours from the run\'s start', async () => {
    const target = await made(r1, undefined);
    assert.equal(code(await rcall(on, r1, 'POST', `/${spelled(target)}/extend`, undefined, { minutes: 5 })), 'SANDBOX_NOT_RUNNING');
    await running(target, 10);
    const before = (await rows('id = $4', [target]))[0];
    const more = await rcall(on, r1, 'POST', `/${spelled(target)}/extend`, spelled(sAuto), { minutes: 60 });
    assert.equal(more.status, 200, more.text);
    const after = (await rows('id = $4', [target]))[0];
    assert.equal(after.stops_at.getTime() - before.stops_at.getTime(), 60 * 60_000);
    assert.equal(after.ttl_minutes, 180);
    assert.equal(more.json.stopsAt, after.stops_at.toISOString());
    const past = await rcall(on, r1, 'POST', `/${spelled(target)}/extend`, undefined, { minutes: 400 });
    assert.equal(past.status, 409, past.text);
    assert.equal(code(past), 'SANDBOX_TTL_OVER_MAX');
    assert.equal((await rows('id = $4', [target]))[0].stops_at.getTime(), after.stops_at.getTime(), 'a refusal changes nothing');
    assert.equal((await rcall(on, r1, 'POST', `/${spelled(target)}/extend`, undefined, { minutes: 0 })).status, 400);
    assert.equal((await ocall(on, ownerA, 'POST', `/${spelled(target)}/extend`, { minutes: 5 })).status, 200);
  });

  await t.test('10. list puts the session\'s sandboxes first; stop records who; delete purges', async () => {
    const mineA = await made(r1, sAuto);
    const mineB = await made(r1, sAuto2);
    const list = await rcall(on, r1, 'GET', '', spelled(sAuto2));
    assert.equal(list.status, 200, list.text);
    const ids = (list.json as Array<{ id: string; runsForSessionId: string | null }>).map((s) => toUuid(s.id));
    assert.equal(ids[0], mineB, 'the calling session\'s first');
    assert.ok(ids.includes(mineA));
    assert.equal((list.json as Array<{ runsForSessionId: string | null }>)[0].runsForSessionId !== null, true);

    await running(mineA);
    const byAgent = await rcall(on, r1, 'POST', `/${spelled(mineA)}/stop`, spelled(sAuto));
    assert.equal(byAgent.status, 202, byAgent.text);
    assert.deepEqual([byAgent.json.state, (await rows('id = $4', [mineA]))[0].stop_reason], ['STOPPING', 'AGENT']);

    await running(mineB);
    const byOwner = await ocall(on, ownerA, 'POST', `/${spelled(mineB)}/stop`);
    assert.equal(byOwner.status, 202, byOwner.text);
    assert.equal((await rows('id = $4', [mineB]))[0].stop_reason, 'OWNER');

    const deleted = await rcall(on, r1, 'DELETE', `/${spelled(mineA)}`, spelled(sAuto));
    assert.equal(deleted.status, 202, deleted.text);
    assert.equal(deleted.json.state, 'PURGED');
    assert.equal((await rows('id = $4', [mineA]))[0].purge_reason, 'AGENT');
    const gone = await rcall(on, r1, 'GET', '');
    assert.equal((gone.json as Array<{ id: string }>).some((s) => toUuid(s.id) === mineA), false, 'a purged sandbox is not listed');
    assert.equal((await ocall(on, ownerA, 'DELETE', `/${spelled(mineB)}`)).status, 202);
    assert.equal((await rows('id = $4', [mineB]))[0].purge_reason, 'OWNER');
    assert.equal((await rcall(on, r1, 'POST', `/${spelled(mineA)}/wake`, undefined, {})).status, 409, 'a purged one cannot be woken');
  });

  await t.test('11. the seed\'s routes: only the session the sandbox runs for, progress moves the stall deadline, the end records the failure', async () => {
    const seeding = (id: string) => setState(id, `state = 'SEEDING', has_run = true, run_started_at = now() - interval '1 minute', stops_at = now() + interval '119 minutes', state_deadline_at = now() + interval '10 seconds'`);
    const failing = await made(r1, sAuto, { seed: 'checkout' });
    const fine = await made(r1, sAuto, { seed: 'checkout' });
    await seeding(failing);
    await seeding(fine);
    const before = (await rows('id = $4', [failing]))[0];
    for (const [name, header] of [['another session of the account', spelled(sAuto2)], ['no session: the owner\'s path', undefined]] as const) {
      for (const reply of [
        await rcall(on, r1, 'POST', `/${spelled(failing)}/seed/progress`, header),
        await rcall(on, r1, 'POST', `/${spelled(failing)}/seed/end`, header, { failure: null }),
      ]) {
        assert.equal(reply.status, 403, `${name}: ${reply.text}`);
        assert.equal(code(reply), 'SANDBOX_SEED_REFUSED', name);
      }
    }
    assert.equal(JSON.stringify((await rows('id = $4', [failing]))[0]), JSON.stringify(before), 'a refusal changes nothing');
    assert.equal((await ocall(on, ownerA, 'POST', `/${spelled(failing)}/seed/end`, { failure: null })).status, 404, 'the owner\'s door has no seed route');

    const moved = await rcall(on, r1, 'POST', `/${spelled(failing)}/seed/progress`, spelled(sAuto));
    assert.equal(moved.status, 204, moved.text);
    const after = (await rows('id = $4', [failing]))[0];
    assert.equal(after.state, 'SEEDING');
    assert.ok(after.state_deadline_at.getTime() - Date.now() > 60_000, `progress gave the stall allowance again: ${after.state_deadline_at.toISOString()}`);

    const failure = 'the checkout is 3.1 GB as a seed, over the 4 GiB a seed copies; copy what you need with orbit sandbox cp';
    const ended = await rcall(on, r1, 'POST', `/${spelled(failing)}/seed/end`, spelled(sAuto), { failure });
    assert.equal(ended.status, 200, ended.text);
    assert.deepEqual([ended.json.state, ended.json.seedFailure], ['RUNNING', failure]);
    const endedRow = (await rows('id = $4', [failing]))[0];
    assert.deepEqual([endedRow.state, endedRow.seed_failure, endedRow.state_deadline_at], ['RUNNING', failure, null]);

    const done = await rcall(on, r1, 'POST', `/${spelled(fine)}/seed/end`, spelled(sAuto), { failure: null });
    assert.equal(done.status, 200, done.text);
    assert.deepEqual([done.json.state, done.json.seedFailure], ['RUNNING', null]);
    // Once RUNNING, a late report changes nothing.
    assert.equal((await rcall(on, r1, 'POST', `/${spelled(fine)}/seed/end`, spelled(sAuto), { failure: 'late' })).json.seedFailure, null);
    assert.equal((await rcall(on, r1, 'POST', `/${spelled(fine)}/seed/end`, spelled(sAuto), { failure: 42 })).status, 400, 'a failure is a string');
    await park(failing);
    await park(fine);
  });

  await t.test('12. a create without a purpose is refused at both doors; a given one is stored trimmed and comes back in every answer', async () => {
    const before = await count();
    const message = (reply: Reply) => String(reply.json?.message ?? '');
    const english = /^Say what this sandbox is for in `purpose`, in one short sentence, for example "Run the apiserver pg specs for the canary fix"\./;
    const release = new RegExp(` A runner whose sandbox_create takes no purpose is too old: update this runner to ${SANDBOX_PURPOSE_RELEASE.replace(/\./g, '\\.')} to create sandboxes\\.$`);
    // No purpose, a blank one and one of only white space: refused the same way through a session's call (the tool and
    // the CLI), a call naming no session (the owner's shell) and the owner's web login.
    for (const [name, body] of [['none', {}], ['empty', { purpose: '' }], ['blank', { purpose: ' \t\n ' }], ['null', { purpose: null }]] as const) {
      for (const [door, reply] of [
        ['a session through its runner', await rcall(on, r1, 'POST', '', spelled(sAuto), body)],
        ['the owner\'s shell through a runner', await rcall(on, r1, 'POST', '', undefined, body)],
        ['the owner\'s web login', await ocall(on, ownerA, 'POST', '', body)],
      ] as const) {
        assert.equal(reply.status, 400, `${name} at ${door}: ${reply.text}`);
        assert.equal(code(reply), 'SANDBOX_PURPOSE_REQUIRED', `${name} at ${door}`);
        assert.match(message(reply), english, `${name} at ${door}`);
        assert.doesNotMatch(message(reply), /[^\x20-\x7e]/, 'the refusal is plain English');
        // Only a runner that sent no purpose at all is told to update: a blank one came from a release that has the field.
        const old = door !== 'the owner\'s web login' && (name === 'none' || name === 'null');
        assert.equal(release.test(message(reply)), old, `${name} at ${door}: ${message(reply)}`);
      }
    }
    // The older runner's own body (its tool's and its CLI's: no purpose, any of the other inputs) gets the refusal, not a 500.
    const older = await rcall(on, r1, 'POST', '', spelled(sAuto), { image: 'postgres:17', cpu: 1, memoryGiB: 4, diskGiB: 10, ttlMinutes: 60, seed: 'none' });
    assert.deepEqual([older.status, code(older), release.test(message(older))], [400, 'SANDBOX_PURPOSE_REQUIRED', true], older.text);
    const number = await rcall(on, r1, 'POST', '', spelled(sAuto), { purpose: 42 });
    assert.equal(number.status, 400, number.text);
    assert.match(JSON.stringify(number.json), /purpose must be a string/);
    const long = await rcall(on, r1, 'POST', '', spelled(sAuto), { purpose: 'x'.repeat(201) });
    assert.deepEqual([long.status, code(long)], [400, 'SANDBOX_PURPOSE_TOO_LONG'], long.text);
    assert.equal(message(long), 'A sandbox\'s purpose is one short sentence of at most 200 characters; this one has 201.');
    assert.equal(await count(), before, 'a refused create writes no sandbox');

    // Given: kept trimmed and on one line, and answered by the create receipt.
    const said = 'Run the apiserver pg specs for the canary fix';
    const created = await rcall(on, r1, 'POST', '', spelled(sAuto), { purpose: `  Run the apiserver pg specs\n for the canary fix \t`, diskGiB: 10 });
    assert.equal(created.status, 202, created.text);
    assert.equal(created.json.purpose, said);
    const id = toUuid(created.json.id as string);
    await park(id);
    assert.equal((await rows('id = $4', [id]))[0].purpose, said);
    const longest = await ocall(on, ownerA, 'POST', '', { purpose: 'y'.repeat(200) });
    assert.equal(longest.status, 202, longest.text);
    assert.equal(longest.json.purpose, 'y'.repeat(200));
    await park(toUuid(longest.json.id as string));
    // A sandbox from before the column: its row has no purpose.
    const legacy = await made(r1, sAuto);
    await setState(legacy, 'purpose = NULL');

    // Create → list, at both doors.
    type Listed = { id: string; purpose: string | null };
    for (const list of [await rcall(on, r1, 'GET', '', spelled(sAuto)), await ocall(on, ownerA, 'GET', ''), await ocall(on, ownerA, 'GET', `?runsForSessionId=${spelled(sAuto)}`)]) {
      assert.equal(list.status, 200, list.text);
      const listed = (wanted: string) => (list.json as Listed[]).find((row) => toUuid(row.id) === wanted);
      assert.equal(listed(id)?.purpose, said);
      assert.deepEqual([Object.hasOwn(listed(legacy)!, 'purpose'), listed(legacy)!.purpose], [true, null]);
    }
    // The other receipts name it too.
    await running(id);
    const extended = await rcall(on, r1, 'POST', `/${spelled(id)}/extend`, spelled(sAuto), { minutes: 5 });
    assert.deepEqual([extended.status, extended.json.purpose], [200, said], extended.text);
    const stop = await ocall(on, ownerA, 'POST', `/${spelled(id)}/stop`);
    assert.deepEqual([stop.status, stop.json.purpose], [202, said], stop.text);
    await stopped(id);
    const woken = await rcall(on, r1, 'POST', `/${spelled(id)}/wake`, spelled(sAuto2), {});
    assert.deepEqual([woken.status, woken.json.purpose], [202, said], 'a wake keeps the purpose it was created with');
    await park(id);
    const removed = await rcall(on, r1, 'DELETE', `/${spelled(id)}`, spelled(sAuto));
    assert.deepEqual([removed.status, removed.json.purpose], [202, said], removed.text);
  });

  await t.test('13. Admin → Sandboxes: the largest sandbox is an administrator\'s to set, and holds at the next create and wake', async () => {
    const admin = await account('admin');
    await sql.query(`UPDATE "user" SET role = 'ADMIN' WHERE id = $1`, [admin.id]);
    const adminToken = await login(on, admin);
    const acall = (server: Apiserver, token: string | undefined, method: 'GET' | 'PUT', body?: unknown): Promise<Reply> => call(server, method, '/api/admin/sandboxes', token, body);
    const setting = async () => (await sql.query(`SELECT largest_cpu_millis, updated_by_id FROM sandbox_deployment_setting`)).rows;
    const largest = (cores: string) => `The largest sandbox here is ${cores} (set by an administrator).`;
    /** A create of `cpu` at the runner's door and at the owner's; a wake of a stopped 1-core sandbox to `cpu` at each. */
    const asked = async (cpu: number): Promise<Reply[]> => {
      const kept = [await made(r1, undefined), await made(r1, undefined)];
      for (const id of kept) await stopped(id);
      // One at a time, each taken out of the running cap before the next: the cap is not what is asked about here.
      const replies: Reply[] = [];
      for (const ask of [
        () => rcall(on, r1, 'POST', '', spelled(sAuto), { purpose: PURPOSE, cpu }),
        () => ocall(on, ownerA, 'POST', '', { purpose: PURPOSE, cpu }),
        () => rcall(on, r1, 'POST', `/${spelled(kept[0])}/wake`, spelled(sAuto), { cpu }),
        () => ocall(on, ownerA, 'POST', `/${spelled(kept[1])}/wake`, { cpu }),
      ]) {
        const reply = await ask();
        if (reply.status === 202) await park(toUuid(reply.json.id as string));
        replies.push(reply);
      }
      for (const id of kept) await park(id);
      return replies;
    };
    const admitted = async (cpu: number) => {
      for (const reply of await asked(cpu)) assert.deepEqual([reply.status, reply.json.cpuMillis, reply.json.memoryMiB], [202, cpu * 1000, cpu * 4096], reply.text);
    };
    const refused = async (cpu: number, cores: string) => {
      const before = await count();
      for (const reply of await asked(cpu)) assert.deepEqual([reply.status, code(reply), reply.json.message], [400, 'SANDBOX_OVER_LARGEST', largest(cores)], reply.text);
      assert.equal(await count(), before + 2, 'only the two sandboxes made to be woken: a refused create writes none');
    };

    // Nothing set: 16 cores, and the server's ratio beside it.
    const first = await acall(on, adminToken, 'GET');
    assert.deepEqual([first.status, first.json], [200, { largestCpu: 16, memoryGiBPerCore: 4, diskGiBPerCore: 10, publicPreviews: false }], first.text);
    assert.deepEqual(await setting(), [], 'the default is no row');
    await admitted(16);
    await refused(16.5, '16 cores');

    // Only an administrator reads or writes it; nobody else learns it but from the refusal above.
    const strangers: Array<[string, Reply]> = [
      ['an ordinary account reads', await acall(on, ownerA, 'GET')],
      ['an ordinary account writes', await acall(on, ownerA, 'PUT', { largestCpu: 64 })],
      ['an ordinary account clears', await acall(on, ownerA, 'PUT', { largestCpu: null })],
      ['another ordinary account writes', await acall(on, ownerB, 'PUT', { largestCpu: 64 })],
    ];
    for (const [who, reply] of strangers) assert.equal(reply.status, 403, `${who}: ${reply.text}`);
    for (const [who, reply] of [
      ['no login', await acall(on, undefined, 'PUT', { largestCpu: 64 })],
      ['a personal access token', await acall(on, pat, 'PUT', { largestCpu: 64 })],
      ['a runner', await acall(on, r1.token, 'PUT', { largestCpu: 64 })],
    ] as const) assert.ok([401, 403].includes(reply.status), `${who}: ${reply.status} ${reply.text}`);
    assert.deepEqual(await setting(), [], 'a refused write writes nothing');
    await refused(16.5, '16 cores');
    for (const route of ['/api/users/me', '/api/sandboxes', '/api/sandboxes/account']) {
      const read = await call(on, 'GET', route, ownerA);
      assert.equal(read.status, 200, read.text);
      assert.doesNotMatch(read.text, /largest/i, `${route} does not show the limit to an ordinary account`);
    }
    // A server without sandboxes has no such route, for an administrator either.
    assert.equal((await acall(off, await login(off, admin), 'GET')).status, 404);

    // Lowered to 4: the next create and the next wake, in the server that has been running since case 1, are held to it.
    const lowered = await acall(on, adminToken, 'PUT', { largestCpu: 4 });
    assert.deepEqual([lowered.status, lowered.json], [200, { largestCpu: 4, memoryGiBPerCore: 4, diskGiBPerCore: 10, publicPreviews: false }], lowered.text);
    assert.deepEqual(await setting(), [{ largest_cpu_millis: 4000, updated_by_id: admin.id }]);
    await admitted(4);
    await refused(4.5, '4 cores');
    await refused(16, '4 cores');
    // A kept sandbox larger than it wakes only smaller.
    const big = await made(r1, undefined);
    await stopped(big);
    await setState(big, 'cpu = 8000, memory_mib = 32768');
    const asItWas = await rcall(on, r1, 'POST', `/${spelled(big)}/wake`, undefined, {});
    assert.deepEqual([asItWas.status, code(asItWas), asItWas.json.message], [400, 'SANDBOX_OVER_LARGEST', largest('4 cores')], asItWas.text);
    const smaller = await rcall(on, r1, 'POST', `/${spelled(big)}/wake`, undefined, { cpu: 4 });
    assert.deepEqual([smaller.status, smaller.json.cpuMillis, smaller.json.memoryMiB], [202, 4000, 16_384], smaller.text);
    await park(big);
    await acall(on, adminToken, 'PUT', { largestCpu: 1 });
    await refused(1.5, '1 core');

    // Raised to 32.
    const raised = await acall(on, adminToken, 'PUT', { largestCpu: 32 });
    assert.deepEqual([raised.status, raised.json], [200, { largestCpu: 32, memoryGiBPerCore: 4, diskGiBPerCore: 10, publicPreviews: false }], raised.text);
    await admitted(32);
    await refused(32.5, '32 cores');

    // What it may be set to: a positive number of half cores, or null. Anything else is refused and changes nothing.
    const invalid: Reply[] = [];
    for (const largestCpu of [0, -4, 0.75, 2.2, '8', 2_000_000]) invalid.push(await acall(on, adminToken, 'PUT', { largestCpu }));
    invalid.push(await acall(on, adminToken, 'PUT', {}));
    for (const reply of invalid) assert.equal(reply.status, 400, reply.text);
    assert.equal(invalid[2].json.message, 'The largest sandbox is a positive number of CPU cores in steps of 0.5, or empty for no limit.');
    assert.deepEqual((await acall(on, adminToken, 'GET')).json, { largestCpu: 32, memoryGiBPerCore: 4, diskGiBPerCore: 10, publicPreviews: false });
    // Asking for what it is writes nothing: the row keeps its time.
    const [{ updated_at: writtenAt }] = (await sql.query(`SELECT updated_at FROM sandbox_deployment_setting`)).rows;
    await acall(on, adminToken, 'PUT', { largestCpu: 32 });
    assert.deepEqual((await sql.query(`SELECT updated_at FROM sandbox_deployment_setting`)).rows[0].updated_at, writtenAt);

    // Cleared: no limit of Orbit's, so any cpu is admitted (whether the cluster has room is its quota's to say).
    const cleared = await acall(on, adminToken, 'PUT', { largestCpu: null });
    assert.deepEqual([cleared.status, cleared.json], [200, { largestCpu: null, memoryGiBPerCore: 4, diskGiBPerCore: 10, publicPreviews: false }], cleared.text);
    assert.deepEqual(await setting(), [{ largest_cpu_millis: null, updated_by_id: admin.id }]);
    await admitted(64);
    await admitted(500);
    const halfStep = await acall(on, adminToken, 'PUT', { largestCpu: 2.5 });
    assert.deepEqual(halfStep.json, { largestCpu: 2.5, memoryGiBPerCore: 4, diskGiBPerCore: 10, publicPreviews: false });
    await admitted(2.5);
    await refused(3, '2.5 cores');

    // An older runner's create that still sends memoryGiB: accepted when it is what its cpu gives, refused otherwise.
    await acall(on, adminToken, 'PUT', { largestCpu: 16 });
    const follows = 'Memory follows CPU at 4 GiB per core; set cpu instead.';
    for (const [body, memoryMiB] of [[{ cpu: 2, memoryGiB: 8 }, 8192], [{ memoryGiB: 4 }, 4096], [{ cpu: 0.5, memoryGiB: 2 }, 2048], [{ cpu: 4, memoryGiB: 16 }, 16_384]] as const) {
      const reply = await rcall(on, r1, 'POST', '', spelled(sAuto), { purpose: PURPOSE, ...body });
      assert.deepEqual([reply.status, reply.json.memoryMiB], [202, memoryMiB], `${JSON.stringify(body)}: ${reply.text}`);
      await park(toUuid(reply.json.id as string));
    }
    const before = await count();
    for (const body of [{ memoryGiB: 8 }, { cpu: 2, memoryGiB: 4 }, { cpu: 1, memoryGiB: 8 }, { cpu: 4, memoryGiB: 8 }, { cpu: 2, memoryGiB: 8.5 }]) {
      for (const reply of [await rcall(on, r1, 'POST', '', spelled(sAuto), { purpose: PURPOSE, ...body }), await ocall(on, ownerA, 'POST', '', { purpose: PURPOSE, ...body })]) {
        assert.deepEqual([reply.status, code(reply), reply.json.message], [400, 'SANDBOX_MEMORY_FOLLOWS_CPU', follows], `${JSON.stringify(body)}: ${reply.text}`);
      }
    }
    assert.equal(await count(), before, 'a refused create writes no sandbox');

    // What the web's tests of Admin → Sandboxes are given: the answers above, as this server gave them.
    const overLargest = await ocall(on, ownerA, 'POST', '', { purpose: PURPOSE, cpu: 16.5 });
    const captured = {
      settings: first.json,
      lowered: lowered.json,
      cleared: cleared.json,
      invalid: { status: invalid[2].status, body: invalid[2].json },
      forbidden: { status: strangers[0][1].status, body: strangers[0][1].json },
      overLargest: { status: overLargest.status, body: overLargest.json },
    };
    const out = process.env.SANDBOX_ADMIN_WIRE_OUT;
    if (out) {
      writeFileSync(out, `${JSON.stringify(captured, null, 2)}\n`);
      return;
    }
    assert.deepEqual(JSON.parse(readFileSync(ADMIN_FIXTURE, 'utf8')), captured);
  });

  await t.test('14. previews: the mode gate, the account boundary, the port and public access, at both doors', async () => {
    const target = await made(r1, sAuto);
    await stopped(target);
    const routes = async () => (await sql.query(`SELECT port, visibility::text, pending_public_approval, created_by_session_id FROM managed_sandbox_route WHERE sandbox_id = $1 ORDER BY port`, [target])).rows;

    for (const [name, s] of [['plan', sPlan], ['dontAsk', sDontAsk], ['actual plan under a wider own mode', sActualPlan], ['actual dontAsk', sActualDontAsk]] as const) {
      for (const verb of ['expose', 'unexpose']) {
        for (const header of [spelled(s), s]) {
          const reply = await rcall(on, r1, 'POST', `/${spelled(target)}/${verb}`, header, { port: 3000 });
          assert.deepEqual([reply.status, code(reply)], [403, 'SANDBOX_REFUSED_IN_MODE'], `${name} ${verb}: ${reply.text}`);
        }
      }
    }
    for (const verb of ['expose', 'unexpose']) {
      for (const reply of [
        await rcall(on, rb, 'POST', `/${spelled(target)}/${verb}`, spelled(sB), { port: 3000 }),
        await ocall(on, ownerB, 'POST', `/${spelled(target)}/${verb}`, { port: 3000 }),
      ]) assert.deepEqual([reply.status, reply.json.message], [404, 'sandbox not found'], `another account's ${verb}: ${reply.text}`);
      const stranger = await rcall(on, r1, 'POST', `/${spelled(target)}/${verb}`, spelled(sB), { port: 3000 });
      assert.deepEqual([stranger.status, code(stranger)], [403, 'SANDBOX_SESSION_REFUSED'], stranger.text);
      assert.equal((await ocall(on, pat, 'POST', `/${spelled(target)}/${verb}`, { port: 3000 })).status, 403, 'a personal access token');
      assert.equal((await ocall(on, undefined, 'POST', `/${spelled(target)}/${verb}`, { port: 3000 })).status, 401, 'no login');
    }
    const disabled = await ocall(off, ownerAOff, 'POST', `/${spelled(target)}/expose`, { port: 3000 });
    assert.equal(disabled.status, 404, 'sandboxes off');
    for (const port of [1023, 65_536, 3000.5, 7420, 7421]) {
      for (const reply of [await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port }), await ocall(on, ownerA, 'POST', `/${spelled(target)}/expose`, { port })]) {
        assert.deepEqual([reply.status, code(reply)], [400, 'PREVIEW_PORT_INVALID'], `${port}: ${reply.text}`);
      }
    }
    assert.equal((await ocall(on, ownerA, 'POST', `/${spelled(target)}/expose`, { port: '3000' })).status, 400, 'a port that is text');
    assert.equal((await ocall(on, ownerA, 'POST', `/${spelled(target)}/expose`, { port: 3000, visibility: 'PUBLIC' })).status, 400, 'no such visibility');
    for (const reply of [
      await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port: 3000, visibility: 'public' }),
      await ocall(on, ownerA, 'POST', `/${spelled(target)}/expose`, { port: 3000, visibility: 'public' }),
    ]) assert.deepEqual([reply.status, code(reply)], [403, 'PREVIEW_PUBLIC_OFF'], reply.text);
    assert.deepEqual(await routes(), [], 'no refusal wrote a route');

    // Allowed: a stopped sandbox keeps the route, and it opens on the next run. No field of the body makes it public.
    const exposed = await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port: 3000, publicUntil: '2099-01-01T00:00:00Z', pendingPublicApproval: false });
    assert.equal(exposed.status, 200, exposed.text);
    // The response layer writes each id's public form beside it.
    const { id, publicId, sandboxPublicId, ...preview } = exposed.json.preview;
    assert.deepEqual([publicId, sandboxPublicId], [id, spelled(target)]);
    assert.equal(typeof toUuid(id), 'string');
    assert.deepEqual(preview, {
      sandboxId: spelled(target), url: `https://p-3000-${target.replace(/-/g, '')}.preview.invalid`, port: 3000,
      visibility: 'owner', state: 'STOPPED', publicUntil: null, pendingPublicApproval: false,
      command: null, cwd: null, failure: null,
    });
    const owners = await ocall(on, ownerA, 'POST', `/${spelled(target)}/expose`, { port: 8080 });
    assert.equal(owners.status, 200, owners.text);
    assert.deepEqual(await routes(), [
      { port: 3000, visibility: 'OWNER', pending_public_approval: false, created_by_session_id: sAuto },
      { port: 8080, visibility: 'OWNER', pending_public_approval: false, created_by_session_id: null },
    ]);

    // Supervised start command and cwd over HTTP: length/path validation, single-command conflict, returned in views, never logged.
    const HTTP_SECRET = 'http-preview-canary-secret-445566';
    const HTTP_CMD = `API_KEY=${HTTP_SECRET} npm run start`;
    assert.equal((await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port: 3000, command: 'x'.repeat(4097) })).status, 400);
    assert.equal((await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port: 3000, command: HTTP_CMD, cwd: 'relative' })).status, 400);
    const withCmd = await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port: 3000, command: HTTP_CMD, cwd: '/work/web' });
    assert.equal(withCmd.status, 200, withCmd.text);
    assert.deepEqual([withCmd.json.preview.command, withCmd.json.preview.cwd, withCmd.json.preview.failure], [HTTP_CMD, '/work/web', null]);
    const conflict = await ocall(on, ownerA, 'POST', `/${spelled(target)}/expose`, { port: 8080, command: 'node other.js' });
    assert.deepEqual([conflict.status, code(conflict)], [409, 'PREVIEW_COMMAND_CONFLICT'], conflict.text);
    assert.equal(on.output().includes(HTTP_SECRET), false, 'apiserver stdout/stderr never logs the preview start command');

    // The lists, at both doors and by page; another account's list has none of them.
    const portsIn = (items: Array<{ id: string; previews: Array<{ port: number }> }>) => items.find((item) => item.id === spelled(target))?.previews.map((p) => p.port);
    assert.deepEqual(portsIn((await rcall(on, r1, 'GET', '', spelled(sAuto))).json), [3000, 8080]);
    assert.deepEqual(portsIn((await rcall(on, r1, 'GET', '/page?limit=50', spelled(sAuto))).json.items), [3000, 8080]);
    assert.deepEqual(portsIn((await ocall(on, ownerA, 'GET', '')).json), [3000, 8080]);
    assert.ok(!(await ocall(on, ownerB, 'GET', '')).text.includes('p-3000-'), "B's list");

    const removed = await rcall(on, r1, 'POST', `/${spelled(target)}/unexpose`, spelled(sAuto), { port: 3000 });
    assert.deepEqual([removed.status, removed.json], [200, { sandboxId: spelled(target), sandboxPublicId: spelled(target), port: 3000, unexposed: true }], removed.text);
    const again = await ocall(on, ownerA, 'POST', `/${spelled(target)}/unexpose`, { port: 3000 });
    assert.deepEqual([again.status, code(again)], [404, 'PREVIEW_NOT_FOUND'], again.text);
    assert.equal((await ocall(on, ownerA, 'POST', `/${spelled(target)}/unexpose`, { port: 8080 })).status, 200);
    assert.deepEqual(await routes(), []);
  });

  await t.test('15. public previews always need the owner LOGIN card in Auto and Bypass', async () => {
    const admin = await account('public-preview-admin');
    await sql.query(`UPDATE "user" SET role = 'ADMIN' WHERE id = $1`, [admin.id]);
    const adminToken = await login(on, admin);
    const enabled = await call(on, 'PUT', '/api/admin/sandboxes', adminToken, { publicPreviews: true });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.json.publicPreviews, true);

    const target = await made(r1, sAuto);
    await stopped(target);
    const path = (route: string) => `/api/owner-requests/${route}`;
    const confirmPath = (id: string) => path(`${spelled(id)}/confirm-public-preview`);
    const cards = () => prisma.ownerRequest.findMany({ where: { kind: 'PUBLIC_PREVIEW' }, orderBy: { createdAt: 'asc' } });
    const cardFor = async (routeId: string) => prisma.ownerRequest.findFirstOrThrow({
      where: { kind: 'PUBLIC_PREVIEW', state: 'PENDING', payload: { path: ['routeId'], equals: routeId } },
    });
    const route = (port: number) => prisma.managedSandboxRoute.findUniqueOrThrow({ where: { sandboxId_port: { sandboxId: target, port } } });

    for (const [mode, sessionId] of [['Plan', sPlan], ["Don't Ask", sDontAsk], ['actual Plan', sActualPlan], ["actual Don't Ask", sActualDontAsk]] as const) {
      const answer = await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sessionId), { port: 3000, visibility: 'public' });
      assert.deepEqual([answer.status, code(answer)], [403, 'SANDBOX_REFUSED_IN_MODE'], `${mode}: ${answer.text}`);
    }
    assert.equal((await cards()).length, 0);
    const noSession = await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, undefined, { port: 3000, visibility: 'public' });
    assert.deepEqual([noSession.status, code(noSession)], [403, 'PREVIEW_PUBLIC_SESSION_REQUIRED'], noSession.text);
    assert.equal((await cards()).length, 0);

    const askedAt = Date.now();
    const auto = await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port: 3000, visibility: 'public', publicUntil: '2099-01-01T00:00:00Z' });
    assert.equal(auto.status, 200, auto.text);
    assert.deepEqual([auto.json.preview.visibility, auto.json.preview.pendingPublicApproval, auto.json.preview.publicUntil], ['owner', true, null]);
    const autoRoute = await route(3000);
    assert.deepEqual([autoRoute.visibility, autoRoute.pendingPublicApproval, autoRoute.publicUntil], ['OWNER', true, null]);
    const autoCard = await cardFor(autoRoute.id);
    assert.equal(autoCard.askedBySessionId, sAuto);
    assert.deepEqual((autoCard.payload as { publicMinutes: number }).publicMinutes, 1440);
    const repeated = await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port: 3000, visibility: 'public' });
    assert.equal(repeated.status, 200, repeated.text);
    assert.equal((await cards()).length, 1, 'a repeated request reuses the pending card');

    const byPat = await call(on, 'POST', confirmPath(autoCard.id), pat, {});
    assert.equal(byPat.status, 403, byPat.text);
    assert.equal(byPat.json.code, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED');
    const byActingSession = await call(on, 'POST', confirmPath(autoCard.id), ownerA, {}, { 'x-orbit-session-id': spelled(sAuto) });
    assert.deepEqual([byActingSession.status, code(byActingSession)], [403, 'PREVIEW_PUBLIC_OWNER_LOGIN_REQUIRED'], byActingSession.text);
    const genericDone = await call(on, 'POST', path(`${spelled(autoCard.id)}/done`), ownerA, { text: 'approved' });
    assert.equal(genericDone.status, 400, genericDone.text);
    assert.equal((await route(3000)).visibility, 'OWNER');

    const confirmed = await call(on, 'POST', confirmPath(autoCard.id), ownerA, {});
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.equal(confirmed.json.state, 'DONE');
    const granted = await route(3000);
    assert.deepEqual([granted.visibility, granted.pendingPublicApproval], ['PUBLIC', false]);
    assert.ok(granted.publicUntil);
    assert.ok(granted.publicUntil!.getTime() >= askedAt + 24 * 60 * 60_000);
    assert.ok(granted.publicUntil!.getTime() <= Date.now() + 24 * 60 * 60_000);
    const again = await call(on, 'POST', confirmPath(autoCard.id), ownerA, {});
    assert.equal(again.status, 409, again.text);
    assert.equal((await route(3000)).publicUntil!.getTime(), granted.publicUntil!.getTime(), 'a replay cannot extend the grant');

    const bypass = await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sBypass), { port: 3001, visibility: 'public', publicMinutes: 10080 });
    assert.equal(bypass.status, 200, bypass.text);
    assert.equal(bypass.json.preview.pendingPublicApproval, true);
    const bypassCard = await cardFor((await route(3001)).id);
    assert.equal(bypassCard.askedBySessionId, sBypass);
    const bypassConfirmed = await call(on, 'POST', confirmPath(bypassCard.id), ownerA, {});
    assert.equal(bypassConfirmed.status, 200, bypassConfirmed.text);
    const sevenDays = (await route(3001)).publicUntil!;
    assert.equal(sevenDays.getTime() - new Date(bypassConfirmed.json.resolvedAt).getTime(), 7 * 24 * 60 * 60_000);

    const beforeInvalid = (await cards()).length;
    for (const publicMinutes of [0, -1, 1.5, 10081, '1440']) {
      const invalid = await rcall(on, r1, 'POST', `/${spelled(target)}/expose`, spelled(sAuto), { port: 3002, visibility: 'public', publicMinutes });
      assert.equal(invalid.status, 400, `${JSON.stringify(publicMinutes)}: ${invalid.text}`);
    }
    assert.equal((await cards()).length, beforeInvalid);
    assert.equal(await prisma.managedSandboxRoute.count({ where: { sandboxId: target, port: 3002 } }), 0);
  });
});
