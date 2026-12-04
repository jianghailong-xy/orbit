/**
 * The sandbox routes' answers as the web session panel reads them (docs/sandbox-design.md §9, T17): `GET /sandboxes`
 * with a sandbox running for a session, one stopped for it, one running for the owner's own terminal and one running
 * for another session, narrowed with `?runsForSessionId=` as the panel reads it (and the whole account's, which the
 * runner's door still answers an agent), then the owner's Delete and Stop, on the production apiserver over real
 * PostgreSQL (the setup of sandbox-control.pg.spec.ts). The deleted sandbox stays in the scoped list with its deletion time.
 * Each sandbox is created through the route with its purpose and its image as a caller gives them: the default image
 * (the profile's `<registry>/orbit-sandbox@sha256:…`), `postgres:17`, `ubuntu:24.04` and one from another registry.
 * The stopped one then has its purpose cleared, as a row from before migration 2199 has none:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-wire.pg.spec.ts
 *
 * `src/web/src/test/sandboxPayloads.json` holds these answers. With SANDBOX_WIRE_OUT set to a file, this spec writes
 * what the server answered there (the capture); without it, it holds the committed file to the server: every row of
 * every list and reply has the same keys, of the same kinds, as the committed one, and the same purpose and image.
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
  const newSession = async (sessionTitle: string) => (await prisma.session.create({
    data: {
      ownerId: user.id, creatorId: user.id, assignedRunnerId: runnerId, provider: 'claude', engine: 'claude', model: 'claude-opus-5-5',
      title: sessionTitle, prompt: 'p', turnState: null, dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: 'auto', actualPermissionMode: 'auto',
    },
    select: { id: true },
  })).id;
  const sessionId = await newSession(title);
  const otherTitle = 'Build the web client in a sandbox';
  const otherSessionId = await newSession(otherTitle);
  const idleTitle = 'A session with no sandbox';
  const idleSessionId = await newSession(idleTitle);

  const on = await startApiserver(url, `sandbox-wire-${randomUUID()}`, { NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: BUILD });
  servers.push(on);
  const login = await call(on, 'POST', '/api/auth/login', undefined, { email: user.email, password: user.password });
  assert.equal(login.status, 201, login.text);
  const owner = login.json.accessToken as string;

  const park = (id: string) => sql.query(`UPDATE managed_sandbox SET reserved_pods = 0, reserved_disk_gib = 0 WHERE id = $1`, [id]);
  const set = (id: string, assignments: string, args: unknown[] = []) => sql.query(`UPDATE managed_sandbox SET ${assignments} WHERE id = $1`, [id, ...args]);
  const digest = (n: string) => `sha256:${n.repeat(64)}`;
  const make = async (viaSession: string | null, body: object) => {
    const reply = viaSession
      ? await call(on, 'POST', '/api/runner/sandboxes', token, body, { 'x-orbit-session-id': uuidToBase62(viaSession) })
      : await call(on, 'POST', '/api/sandboxes', owner, body);
    assert.equal(reply.status, 202, reply.text);
    const id = toUuid(reply.json.id as string);
    await park(id);
    return id;
  };

  // A: running for the session, 10 minutes in, on the default image; B: running for the owner's terminal; C: stopped
  // by idle, and from before the purpose (cleared below); D: running for another session. The image is the caller's
  // own words, kept as given; the digest is what RESOLVING would have read from the registry.
  const a = await make(sessionId, { purpose: '  Run the apiserver pg specs for the canary fix ', diskGiB: 10, ttlMinutes: 120 });
  await set(a, `state = 'RUNNING', has_run = true, run_started_at = now() - interval '10 minutes', stops_at = now() + interval '110 minutes', image_digest = $2, disk_used_bytes = $3`, [digest('e'), '1288490189']);
  const b = await make(null, { purpose: 'Try the release build on Ubuntu 24.04', image: 'ubuntu:24.04', diskGiB: 5, ttlMinutes: 60 });
  await set(b, `state = 'RUNNING', has_run = true, run_started_at = now() - interval '5 minutes', stops_at = now() + interval '55 minutes', image_digest = $2, disk_used_bytes = $3`, [digest('b'), '52428800']);
  const c = await make(sessionId, { purpose: 'Load the fixture database', image: 'postgres:17', diskGiB: 20 });
  await set(c, `purpose = NULL, state = 'STOPPED', has_run = true, stop_reason = 'IDLE', stopped_at = now() - interval '2 days', purge_at = now() + interval '28 days', image_digest = $2, disk_used_bytes = $3`, [`sha256:e711be2c7ff6${'c'.repeat(52)}`, '4294967296']);

  const d = await make(otherSessionId, { purpose: 'Build the web client', image: 'ghcr.io/acme/web-builder:2', diskGiB: 15 });
  await set(d, `state = 'RUNNING', has_run = true, run_started_at = now() - interval '2 minutes', stops_at = now() + interval '118 minutes', image_digest = $2, disk_used_bytes = $3`, [digest('d'), '104857600']);

  type Row = { id: string; state: string; runsForSessionId: string | null; purgedAt?: string | null };
  const read = async (path_: string, bearer: string, headers?: Record<string, string>) => {
    const reply = await call(on, 'GET', path_, bearer, undefined, headers);
    assert.equal(reply.status, 200, reply.text);
    return reply.json as Row[];
  };
  const ids = (rows: unknown) => (rows as Row[]).map((row) => toUuid(row.id)).sort();
  const listFor = (publicId: string) => read(`/api/sandboxes?runsForSessionId=${publicId}`, owner);
  const [shown, other, idle] = [sessionId, otherSessionId, idleSessionId].map((id) => uuidToBase62(id));
  const shownList = await listFor(shown);
  const otherList = await listFor(other);
  const captured: Record<string, unknown> = { sessions: { [shown]: title, [other]: otherTitle, [idle]: idleTitle } };
  captured.accountList = await read('/api/sandboxes', owner);
  captured.list = shownList;
  captured.idleList = await listFor(idle);
  assert.deepEqual(ids(captured.accountList), [a, b, c, d].sort());
  assert.deepEqual(ids(shownList), [a, c].sort());
  assert.deepEqual(ids(otherList), [d]);
  // The strip compares this field directly to the public ID from the URL.
  assert.deepEqual(shownList.map((row) => row.runsForSessionId), [shown, shown]);
  assert.deepEqual(otherList.map((row) => row.runsForSessionId), [other]);
  assert.deepEqual(captured.idleList, []);
  // The purpose round-trips create → list, trimmed; the row from before the column answers null.
  type Said = Row & { purpose: string | null; imageRef: string };
  const said = (rows: unknown) => Object.fromEntries((rows as Said[]).map((row) => [toUuid(row.id), [row.purpose, row.imageRef]]));
  assert.deepEqual(said(captured.accountList), {
    [a]: ['Run the apiserver pg specs for the canary fix', `registry.invalid/orbit-sandbox@${digest('e')}`],
    [b]: ['Try the release build on Ubuntu 24.04', 'ubuntu:24.04'],
    [c]: [null, 'postgres:17'],
    [d]: ['Build the web client', 'ghcr.io/acme/web-builder:2'],
  });
  // What an agent's sandbox_list reads is unchanged: the whole account, its own first, whatever the query says.
  for (const query of ['', `?runsForSessionId=${other}`]) {
    const agents = await read(`/api/runner/sandboxes${query}`, token, { 'x-orbit-session-id': shown });
    assert.deepEqual(ids(agents), [a, b, c, d].sort());
    assert.deepEqual(agents.slice(0, 2).map((row) => toUuid(row.id)).sort(), [a, c].sort());
  }
  const deletePath = `/api/sandboxes/${uuidToBase62(c)}`;
  const del = await call(on, 'DELETE', deletePath, owner);
  assert.equal(del.status, 202, del.text);
  assert.equal(del.json.state, 'PURGED');
  captured.deleteReply = del.json;
  const request = `/api/sandboxes?runsForSessionId=${shown}`;
  const afterDelete = await read(request, owner);
  captured.listAfterDelete = afterDelete;
  assert.deepEqual(ids(afterDelete), [a, c].sort());
  assert.deepEqual(afterDelete.map((row) => row.runsForSessionId), [shown, shown]);
  assert.deepEqual(afterDelete.map((row) => row.state).sort(), ['PURGED', 'RUNNING']);
  const deleted = afterDelete.find((row) => row.state === 'PURGED')!;
  assert.equal(toUuid(deleted.id), c);
  assert.ok(deleted.purgedAt && Number.isFinite(Date.parse(deleted.purgedAt)));
  const settings = await read('/api/sandboxes/account', owner);
  assert.equal(settings.find((row) => row.id === deleted.id)?.purgedAt, deleted.purgedAt);
  const kept = (captured.accountList as Row[]).filter((row) => toUuid(row.id) !== c);
  assert.deepEqual(await read('/api/sandboxes', owner), kept);
  assert.deepEqual(ids(await read('/api/runner/sandboxes', token, { 'x-orbit-session-id': shown })), [a, b, d].sort());
  if (process.env.SANDBOX_WIRE_OUT) console.log(`GET ${request} → 200\n${JSON.stringify(afterDelete, null, 2)}`);

  const stop = await call(on, 'POST', `/api/sandboxes/${uuidToBase62(a)}/stop`, owner);
  assert.equal(stop.status, 202, stop.text);
  captured.stopReply = stop.json;
  assert.equal(stop.json.state, 'STOPPING');
  assert.equal((await sql.query(`SELECT stop_reason FROM managed_sandbox WHERE id = $1`, [a])).rows[0].stop_reason, 'OWNER');
  // The worker finishes the stop: the disk is kept and the purge date is 30 days out.
  await set(a, `state = 'STOPPED', stopped_at = now(), purge_at = now() + interval '30 days'`);
  captured.listAfterStop = await listFor(shown);

  const out = process.env.SANDBOX_WIRE_OUT;
  if (out) {
    writeFileSync(out, `${JSON.stringify(captured, null, 2)}\n`);
    return;
  }
  const committed = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
  for (const key of ['stopReply', 'deleteReply']) assert.deepEqual(kinds(committed[key]), kinds(captured[key]), key);
  assert.deepEqual(committed.idleList, captured.idleList);
  // Every row of every list: which of them has a purpose, and which a null one, is part of the shape.
  const words = (rows: unknown) => (rows as Said[]).map((row) => [row.purpose, row.imageRef, (row as unknown as { imageDigest: string }).imageDigest]);
  for (const key of ['accountList', 'list', 'listAfterStop', 'listAfterDelete']) {
    assert.deepEqual(kinds(committed[key]), kinds(captured[key]), key);
    assert.deepEqual(words(committed[key]), words(captured[key]), key);
  }
});
