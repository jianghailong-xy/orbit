/**
 * What callers see of the no-room queue (docs/sandbox-design.md §16.5, acceptance §12.15 and §16.10), over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-wire.pg.spec.ts
 *
 *   (1) on the production apiserver (the setup of sandbox-wire.pg.spec.ts: the real lifecycle behind the real routes),
 *       a create and a wake at the runner's door and at the owner's: queued at the call, the receipt says QUEUED with
 *       queuePosition, queuedAt, queueEndsAt and the message, the same fields at both doors; not queued, it says
 *       RESOLVING or WAKING with those fields null and no message; the agent's list and both of the owner's give a
 *       queued sandbox its state and the three fields; the cap's refusal counts the queued ones, in the design's words;
 *   (2) the notices to the session a sandbox runs for, with the real lifecycle and sweep and a quota that refuses by
 *       size: queued after the call, running after a wait, a create and a wake at the limit, and cannot fit in both
 *       frames, each in the design's words and each sent once; a receipt that already said QUEUED gets no queued notice;
 *   (3) no figure of the quota is in any body, failure or notice.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { toUuid, uuidToBase62 } from '@orbit/shared';
import { RunnerStatus, SessionDispatchOrigin, type ManagedSandbox, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { QUEUE_LIMIT_MS, QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** build/managed-runners → build. */
const BUILD = path.resolve(__dirname, '..');

/** As sandbox-wire.pg.spec.ts: the real lifecycle behind the routes, a Kubernetes client that answers nothing, no worker. */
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
      const lifecycle = new SandboxLifecycle(deps.prisma, kube, profile, images, { log: quiet });
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`;

/** Words of Kubernetes' quota refusal, and of a quota: none belongs in anything a caller reads. */
const QUOTA_WORDS = /exceeded quota|requests\.(cpu|memory|storage)|limited:|used:|ResourceQuota|sandbox-budget/;
const ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const toSecond = (iso: string) => iso.replace(/\.\d{3}Z$/, 'Z');

test('the sandbox queue on the wire: receipts at both doors, the lists, the cap and the notices', { skip: !URL_, concurrency: 1, timeout: 900_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL_!);
  /** Everything a caller was given in this spec, held to (3) at the end. */
  const read: string[] = [];

  await t.test('(1) the routes: a receipt queued at the call and one that is not, at both doors; the lists; the cap', async (s) => {
    const sql = new Client({ connectionString: URL_!, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    const servers: Apiserver[] = [];
    s.after(async () => {
      for (const server of servers) await server.stop();
      await sql.end().catch(() => undefined);
    });
    const scratch = path.join(tmpdir(), `sandbox-queue-wire-${RUN}`);
    mkdirSync(scratch, { recursive: true });
    const preload = path.join(scratch, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    const on = await startApiserver(URL_!, `sandbox-queue-wire-${randomUUID()}`, { NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: BUILD });
    servers.push(on);

    const person = async (label: string) => {
      const user = { id: randomUUID(), email: `${label}-${RUN}@sandbox-queue-wire.invalid`, password: `pw-${RUN}` };
      await sql.query(`INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'MEMBER')`, [user.id, user.email, label, hashPassword(user.password)]);
      const login = await call(on, 'POST', '/api/auth/login', undefined, { email: user.email, password: user.password });
      assert.equal(login.status, 201, login.text);
      return { ...user, bearer: login.json.accessToken as string };
    };
    const earlier = await person('earlier');
    const owner = await person('owner');
    const token = generateToken(32);
    const runnerId = randomUUID();
    await db.runner.create({ data: { id: runnerId, ownerId: owner.id, name: `machine ${RUN}`, tokenHash: sha256(token), status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date() } });
    const sessionId = (await db.session.create({
      data: {
        ownerId: owner.id, creatorId: owner.id, assignedRunnerId: runnerId, provider: 'claude', engine: 'claude', model: 'claude-opus-5-5',
        title: 'Check the apiserver specs in a sandbox', prompt: 'p', turnState: null, dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: 'auto', actualPermissionMode: 'auto',
      },
      select: { id: true },
    })).id;
    const session = { 'x-orbit-session-id': uuidToBase62(sessionId) };
    type View = { id: string; state: string; stopsAt: string | null; queuePosition: number | null; queuedAt: string | null; queueEndsAt: string | null; message?: string };
    /** The two doors: the runner's, for a session, and the owner's own. */
    const doors = {
      runner: (method: string, route: string, body?: object) => call(on, method, `/api/runner/sandboxes${route}`, token, body, session),
      owner: (method: string, route: string, body?: object) => call(on, method, `/api/sandboxes${route}`, owner.bearer, body),
    };
    const sent = async (door: keyof typeof doors, method: string, route: string, body: object | undefined, status: number) => {
      const reply = await doors[door](method, route, body);
      assert.equal(reply.status, status, `${door} ${method} ${route}: ${reply.text}`);
      read.push(reply.text);
      return reply.json;
    };

    // Another account's request is queued: refused its Pod a moment ago, as the worker would have left it.
    const first = await call(on, 'POST', '/api/sandboxes', earlier.bearer, { purpose: 'Run the earlier request' });
    assert.equal(first.status, 202, first.text);
    assert.deepEqual([first.json.state, first.json.queuePosition, first.json.queuedAt, first.json.queueEndsAt, 'message' in first.json], ['RESOLVING', null, null, null, false]);
    await sql.query(
      `UPDATE managed_sandbox SET state = 'QUEUED', queued_from = 'UNPACKING', queued_at = now(), state_deadline_at = now() + interval '30 minutes' WHERE id = $1`,
      [toUuid(first.json.id as string)]);

    // Queued at the call, at each door: the same fields, and the message with its position and the time it stops waiting.
    const queued: Record<string, View> = {};
    for (const [door, position] of [['runner', 2], ['owner', 3]] as const) {
      const receipt = await sent(door, 'POST', '', { purpose: `Queued at the ${door}'s door` }, 202) as View;
      queued[door] = receipt;
      assert.deepEqual([receipt.state, receipt.queuePosition, receipt.stopsAt], ['QUEUED', position, null], door);
      assert.ok(receipt.queuedAt && receipt.queueEndsAt, door);
      assert.equal(Date.parse(receipt.queueEndsAt!) - Date.parse(receipt.queuedAt!), QUEUE_LIMIT_MS, 'it stops waiting 30 minutes on');
      assert.match(toSecond(receipt.queueEndsAt!), ISO_SECOND);
      assert.equal(receipt.message,
        `Orbit Cloud has no room for this sandbox right now, so it is queued: position ${position}. It starts when room frees, and this session is told. `
        + `If there is still no room at ${toSecond(receipt.queueEndsAt!)}, it ends with SANDBOX_NO_CAPACITY. Nothing is stopped to make room.`, door);
    }
    assert.deepEqual(Object.keys(queued.runner).sort(), Object.keys(queued.owner).sort(), 'the routes\' bodies carry the same fields at both doors');

    // The lists: the agent's, the owner's and Settings', each with the queued sandboxes' state and three fields.
    const lists = {
      agent: await sent('runner', 'GET', '', undefined, 200) as View[],
      owner: await sent('owner', 'GET', '', undefined, 200) as View[],
      settings: await sent('owner', 'GET', '/account', undefined, 200) as View[],
    };
    for (const [name, rows] of Object.entries(lists)) {
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const receipt of Object.values(queued)) {
        const row = byId.get(receipt.id);
        assert.deepEqual([row?.state, row?.queuePosition, row?.queuedAt, row?.queueEndsAt], ['QUEUED', receipt.queuePosition, receipt.queuedAt, receipt.queueEndsAt], `${name} list`);
        assert.equal(row && 'message' in row, false, `${name} list: the message is the receipt's`);
      }
    }

    // The cap counts queued sandboxes: with two queued, a third create is refused at once at both doors.
    for (const door of ['runner', 'owner'] as const) {
      const refused = await sent(door, 'POST', '', { purpose: 'A third' }, 409) as { code: string; message: string; sandboxes: Array<{ id: string; state: string }> };
      assert.equal(refused.code, 'SANDBOX_RUNNING_LIMIT');
      assert.equal(refused.message, 'An account runs at most 2 sandboxes at once, and 2 are running or queued. Stop one first.');
      assert.deepEqual(refused.sandboxes.map((sandbox) => sandbox.state), ['QUEUED', 'QUEUED'], 'both are listed with their states');
    }

    // Deleted, they leave the queue; a request smaller than the one queued is not held behind it: the usual receipt.
    for (const receipt of Object.values(queued)) await sent('owner', 'DELETE', `/${receipt.id}`, undefined, 202);
    const small: Record<string, View> = {};
    for (const door of ['runner', 'owner'] as const) {
      const receipt = await sent(door, 'POST', '', { purpose: `Half a core at the ${door}'s door`, cpu: 0.5 }, 202) as View;
      small[door] = receipt;
      assert.deepEqual([receipt.state, receipt.queuePosition, receipt.queuedAt, receipt.queueEndsAt, 'message' in receipt], ['RESOLVING', null, null, null, false], `${door}: not queued`);
    }

    // A wake, at each door: as it was (half a core) it is not queued; asked for a whole core it is, at the call.
    const stopped = (id: string) => sql.query(
      `UPDATE managed_sandbox SET state = 'STOPPED', has_run = true, stop_reason = 'AGENT', stopped_at = now(), purge_at = now() + interval '30 days',
              reserved_pods = 0, reserved_cpu = 0, reserved_memory_mib = 0, reserved_ephemeral_mib = 0, reserved_attachments = 0, pod_name = NULL, state_deadline_at = NULL
        WHERE id = $1`, [toUuid(id)]);
    for (const [door, position] of [['runner', 2], ['owner', 3]] as const) {
      await stopped(small[door].id);
      const waking = await sent(door, 'POST', `/${small[door].id}/wake`, {}, 202) as View;
      assert.deepEqual([waking.state, waking.queuePosition, waking.queuedAt, waking.queueEndsAt, 'message' in waking], ['WAKING', null, null, null, false], `${door}: a wake that is not queued`);
      await stopped(small[door].id);
      const receipt = await sent(door, 'POST', `/${small[door].id}/wake`, { cpu: 1 }, 202) as View;
      assert.deepEqual([receipt.state, receipt.queuePosition], ['QUEUED', position], `${door}: a wake queued at the call`);
      assert.equal(receipt.message,
        `Orbit Cloud has no room for this sandbox right now, so it is queued: position ${position}. It starts when room frees, and this session is told. `
        + `If there is still no room at ${toSecond(receipt.queueEndsAt!)}, it ends with SANDBOX_NO_CAPACITY. Nothing is stopped to make room.`, door);
    }
    const history = await sent('owner', 'GET', `/${small.owner.id}/history`, undefined, 200) as Array<{ kind: string; queueOutcome?: string | null }>;
    assert.ok(history.some((line) => line.kind === 'QUEUED'), `the history names the queue: ${JSON.stringify(history.map((line) => line.kind))}`);
  });

  /** What the session was told, once every notice on its way has landed. */
  const toldTo = async (w: QueueWorld, sessionId: string, count: number): Promise<string[]> => {
    for (let i = 0; i < 100 && w.told.filter((notice) => notice.sessionId === sessionId).length < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const notices = w.told.filter((notice) => notice.sessionId === sessionId);
    read.push(...notices.map((notice) => notice.text));
    assert.equal(new Set(notices.map((notice) => notice.key)).size, notices.length, 'each notice has a key of its own');
    return notices.map((notice) => notice.text);
  };
  const iso = (w: QueueWorld, ms = 0) => toSecond(new Date(w.clock.now.getTime() + ms).toISOString());
  const forSession = (sessionId: string) => ({ createdBySessionId: sessionId, runsForSessionId: sessionId });
  const failures = async (w: QueueWorld, ...rows: ManagedSandbox[]) => {
    for (const row of rows) read.push((await w.row(row.id)).failure ?? '');
  };

  await t.test('(2) the notices: queued after the call, running after a wait, a create and a wake at the limit, each once', async () => {
    const w = await queueWorld(db);
    const [x, a, b, k] = [await w.account(), await w.account(), await w.account(), await w.account()];
    const [sa, sb, sk] = [await w.session(a), await w.session(b), await w.session(k)];
    const asleep = await w.stopped(k, (await w.made(k, forSession(sk))).id);
    const before = (await toldTo(w, sk, 1)).length;
    w.quota({ 'requests.cpu': '1' });
    const holder = await w.made(x);

    // The receipt said RESOLVING; a few steps on the quota refuses its Pod, and its session is told it is queued.
    const asked = await w.ask(a, forSession(sa));
    assert.equal(asked.state, 'RESOLVING');
    const queued = await w.settle(asked.id);
    assert.equal(queued.state, 'QUEUED');
    assert.deepEqual(await toldTo(w, sa, 1), [
      `Sandbox ${queued.id} is queued: Orbit Cloud has no room for it right now. Position 1. It starts when room frees, and you are told. `
      + `If there is still no room at ${iso(w, QUEUE_LIMIT_MS)}, it ends with SANDBOX_NO_CAPACITY. Nothing was stopped to make room.`,
    ]);

    // Two more, queued at the call: their receipts said so, and no notice repeats it.
    w.later(SECOND);
    const second = await w.ask(b, forSession(sb));
    w.later(SECOND);
    const waking = await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: sk });
    assert.deepEqual([second.state, waking.state], ['QUEUED', 'QUEUED']);
    assert.deepEqual([(await toldTo(w, sb, 0)).length, (await toldTo(w, sk, before)).length], [0, before]);

    // Twelve minutes after it joined, room: it runs, and the running notice says how long it waited.
    w.later(12 * MINUTE - 5 * SECOND);
    await w.stopped(x, holder.id);
    w.later(3 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [queued.id, second.id]);
    const live = await w.settle(queued.id);
    assert.deepEqual([live.state, live.queuedMs], ['RUNNING', 12 * MINUTE]);
    const [, running] = await toldTo(w, sa, 2);
    assert.equal(running, `Sandbox ${live.id} is running, postgres:17 (${live.imageDigest}), until ${live.stopsAt!.toISOString()}. It waited 12 min for room.`);

    // The second asks in its turn, is refused, and is queued again: its receipt told it once, and nothing more is sent.
    assert.deepEqual([(await w.settle(second.id)).state, (await w.row(second.id)).queuedFrom], ['QUEUED', 'UNPACKING']);
    assert.equal((await toldTo(w, sb, 0)).length, 0);

    // Each at its own limit: the create FAILED, the wake still stopped.
    const poll = async () => {
      for (const id of await w.lifecycle.due(100)) await w.lifecycle.advance(id);
    };
    w.later(second.stateDeadlineAt!.getTime() - w.clock.now.getTime());
    await poll();
    const failed = await w.row(second.id);
    assert.equal(failed.failure, 'SANDBOX_NO_CAPACITY: Orbit Cloud had no room for this sandbox for 30 minutes. Nothing was stopped to make room.');
    assert.deepEqual(await toldTo(w, sb, 1), [
      `Sandbox ${failed.id} failed: SANDBOX_NO_CAPACITY: Orbit Cloud had no room for this sandbox for 30 minutes. Nothing was stopped to make room. Create it again later, or ask for less cpu.`,
    ]);
    w.later(SECOND);
    await poll();
    assert.deepEqual([(await w.row(asleep.id)).state, (await w.row(asleep.id)).stopReason], ['STOPPED', 'NO_CAPACITY']);
    assert.deepEqual((await toldTo(w, sk, before + 1)).slice(before), [
      `Sandbox ${asleep.id} was not woken: Orbit Cloud had no room for it for 30 minutes, and nothing was stopped to make room. `
      + 'It is still stopped with its files kept; wake it again later, or with less cpu.',
    ]);

    // Sent once: the same events again tell no session a second time.
    for (const [id, event] of [[live.id, 'RUNNING'], [failed.id, 'FAILED'], [asleep.id, 'NO_CAPACITY']] as const) w.lifecycle.onEvent(await w.row(id), event);
    assert.deepEqual([(await toldTo(w, sa, 2)).length, (await toldTo(w, sb, 1)).length, (await toldTo(w, sk, before + 1)).length], [2, 1, before + 1]);
    await failures(w, failed, asleep);
  });

  await t.test('(2b) cannot fit, in both frames: a create failed, a wake not woken', async () => {
    const w = await queueWorld(db);
    const [a, k] = [await w.account(), await w.account()];
    const [sa, sk] = [await w.session(a), await w.session(k)];
    const asleep = await w.stopped(k, (await w.made(k, forSession(sk))).id);
    const before = (await toldTo(w, sk, 1)).length;
    w.quota({ 'requests.cpu': '2' });

    const large = await w.made(a, { cpuMillis: 4000, ...forSession(sa) });
    assert.equal(large.state, 'QUEUED');
    w.later(30 * SECOND);
    await w.lifecycle.queuePass();
    assert.equal((await w.row(large.id)).state, 'FAILED');
    const told = await toldTo(w, sa, 2);
    assert.match(told[0], new RegExp(`^Sandbox ${large.id} is queued: Orbit Cloud has no room for it right now\\. Position 1\\.`));
    assert.equal(told[1], `Sandbox ${large.id} failed: SANDBOX_NO_CAPACITY: Orbit Cloud has no room for a sandbox of this size, even with nothing else running. Ask for less cpu.`);

    const waking = await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: sk, cpuMillis: 4000 });
    assert.equal(waking.state, 'WAKING', 'the receipt says WAKING');
    assert.equal((await w.settle(asleep.id)).state, 'QUEUED');
    w.later(30 * SECOND);
    await w.lifecycle.queuePass();
    assert.deepEqual([(await w.row(asleep.id)).state, (await w.row(asleep.id)).stopReason], ['STOPPED', 'NO_CAPACITY']);
    const wake = (await toldTo(w, sk, before + 2)).slice(before);
    assert.equal(wake[0],
      `Sandbox ${asleep.id} is queued: Orbit Cloud has no room for it right now. Position 1. It starts when room frees, and you are told. `
      + `If there is still no room at ${iso(w, QUEUE_LIMIT_MS - 30 * SECOND)}, it ends with SANDBOX_NO_CAPACITY. Nothing was stopped to make room.`);
    assert.equal(wake[1], `Sandbox ${asleep.id} was not woken: SANDBOX_NO_CAPACITY: Orbit Cloud has no room for a sandbox of this size, even with nothing else running. Ask for less cpu.`);
    await failures(w, large, asleep);
  });

  await t.test('(3) no figure of the quota is in any body, failure or notice', () => {
    assert.ok(read.length > 20, `what callers were given: ${read.length} bodies, failures and notices`);
    for (const text of read) assert.doesNotMatch(text, QUOTA_WORDS, text);
  });
});
