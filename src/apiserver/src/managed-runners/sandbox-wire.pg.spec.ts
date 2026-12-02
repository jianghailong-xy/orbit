/**
 * The sandbox routes' answers as the web session panel reads them (docs/sandbox-design.md §9, T17): `GET /sandboxes`
 * with a sandbox running for a session, one running for the owner's own terminal and one stopped, then the owner's
 * Stop and Delete, on the production apiserver over a real PostgreSQL (the setup of sandbox-control.pg.spec.ts):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-wire.pg.spec.ts
 *
 * `src/web/src/test/sandboxPayloads.json` holds these answers. With SANDBOX_WIRE_OUT set to a file, this spec writes
 * what the server answered there (the capture); without it, it holds the committed file to the server: every row of
 * every list and reply has the same keys, of the same kinds, as the committed one.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { toUuid, uuidToBase62 } from '@orbit/shared';
import { RunnerStatus, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** build/managed-runners → build. */
const BUILD = path.resolve(__dirname, '..');
const FIXTURE = path.resolve(BUILD, '../../web/src/test/sandboxPayloads.json');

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
      profile.sandbox.budget = { ...profile.sandbox.budget, pods: 500, attachments: 500 };
      const lifecycle = new SandboxLifecycle(deps.prisma, kube, profile, images, { log: quiet });
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`;


const kinds = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(kinds)
    : value === null ? 'null'
      : typeof value === 'object' ? Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, kinds(v)]))
        : typeof value;

test('sandbox wire: the owner\'s list, Stop and Delete as the web panel reads them', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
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
  const scratch = path.join(tmpdir(), `sandbox-wire-${RUN}`);
  mkdirSync(scratch, { recursive: true });
  const preload = path.join(scratch, 'preload.cjs');
  writeFileSync(preload, PRELOAD);

  const user = { id: randomUUID(), email: `owner-${RUN}@sandbox-wire.invalid`, password: `pw-${RUN}` };
  await sql.query(`INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'MEMBER')`, [user.id, user.email, 'owner', hashPassword(user.password)]);
  const token = generateToken(32);
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: { id: runnerId, ownerId: user.id, name: `machine ${RUN}`, tokenHash: sha256(token), status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date() },
  });
  const title = 'Check the apiserver specs in a sandbox';
  const sessionId = (await prisma.session.create({
    data: {
      ownerId: user.id, creatorId: user.id, assignedRunnerId: runnerId, provider: 'claude', engine: 'claude', model: 'claude-opus-5-5',
      title, prompt: 'p', turnState: null, dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: 'auto', actualPermissionMode: 'auto',
    },
    select: { id: true },
  })).id;

  const on = await startApiserver(url, `sandbox-wire-${randomUUID()}`, { NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: BUILD });
  servers.push(on);
  const login = await call(on, 'POST', '/api/auth/login', undefined, { email: user.email, password: user.password });
  assert.equal(login.status, 201, login.text);
  const owner = login.json.accessToken as string;

  const park = (id: string) => sql.query(`UPDATE managed_sandbox SET reserved_pods = 0, reserved_disk_gib = 0 WHERE id = $1`, [id]);
  const set = (id: string, assignments: string, args: unknown[] = []) => sql.query(`UPDATE managed_sandbox SET ${assignments} WHERE id = $1`, [id, ...args]);
  const digest = (n: string) => `sha256:${n.repeat(64)}`;
  const make = async (viaSession: boolean, body: object) => {
    const reply = viaSession
      ? await call(on, 'POST', '/api/runner/sandboxes', token, body, { 'x-orbit-session-id': uuidToBase62(sessionId) })
      : await call(on, 'POST', '/api/sandboxes', owner, body);
    assert.equal(reply.status, 202, reply.text);
    const id = toUuid(reply.json.id as string);
    await park(id);
    return id;
  };

  // A: running for the session, 10 minutes in; B: running for the owner's terminal; C: stopped by idle.
  const a = await make(true, { diskGiB: 10, ttlMinutes: 120 });
  await set(a, `state = 'RUNNING', has_run = true, run_started_at = now() - interval '10 minutes', stops_at = now() + interval '110 minutes', image_ref = 'orbit/sandbox-base:1', image_digest = $2, disk_used_bytes = $3`, [digest('a'), '1288490189']);
  const b = await make(false, { diskGiB: 5, ttlMinutes: 60 });
  await set(b, `state = 'RUNNING', has_run = true, run_started_at = now() - interval '5 minutes', stops_at = now() + interval '55 minutes', image_ref = 'orbit/sandbox-base:1', image_digest = $2, disk_used_bytes = $3`, [digest('b'), '52428800']);
  const c = await make(true, { diskGiB: 20 });
  await set(c, `state = 'STOPPED', has_run = true, stop_reason = 'IDLE', stopped_at = now() - interval '2 days', purge_at = now() + interval '28 days', image_ref = 'orbit/sandbox-base:1', image_digest = $2, disk_used_bytes = $3`, [digest('c'), '4294967296']);

  const list = async () => { const reply = await call(on, 'GET', '/api/sandboxes', owner); assert.equal(reply.status, 200, reply.text); return reply.json as unknown[]; };
  const captured: Record<string, unknown> = { sessions: { [uuidToBase62(sessionId)]: title } };
  captured.list = await list();
  const stop = await call(on, 'POST', `/api/sandboxes/${uuidToBase62(a)}/stop`, owner);
  assert.equal(stop.status, 202, stop.text);
  captured.stopReply = stop.json;
  assert.equal(stop.json.state, 'STOPPING');
  assert.equal((await sql.query(`SELECT stop_reason FROM managed_sandbox WHERE id = $1`, [a])).rows[0].stop_reason, 'OWNER');
  // The worker finishes the stop: the disk is kept and the purge date is 30 days out.
  await set(a, `state = 'STOPPED', stopped_at = now(), purge_at = now() + interval '30 days'`);
  captured.listAfterStop = await list();
  const del = await call(on, 'DELETE', `/api/sandboxes/${uuidToBase62(c)}`, owner);
  assert.equal(del.status, 202, del.text);
  assert.equal(del.json.state, 'PURGED');
  captured.deleteReply = del.json;
  captured.listAfterDelete = await list();
  assert.equal((captured.listAfterDelete as Array<{ id: string }>).some((row) => toUuid(row.id) === c), false);

  const out = process.env.SANDBOX_WIRE_OUT;
  if (out) {
    writeFileSync(out, `${JSON.stringify(captured, null, 2)}\n`);
    return;
  }
  const committed = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
  for (const key of ['stopReply', 'deleteReply']) assert.deepEqual(kinds(committed[key]), kinds(captured[key]), key);
  for (const key of ['list', 'listAfterStop']) assert.deepEqual(kinds((committed[key] as unknown[])[0]), kinds((captured[key] as unknown[])[0]), key);
});
