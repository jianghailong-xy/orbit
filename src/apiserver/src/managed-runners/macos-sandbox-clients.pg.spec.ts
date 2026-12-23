/**
 * macOS sandboxes as the clients read them (docs/macos-sandbox-plan.md §4, docs/mocks/macos-sandbox), over a real
 * PostgreSQL and a fake Mac channel spoken to over real HTTP (test-support/fake-mac-channel.ts):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/macos-sandbox-clients.pg.spec.ts
 *
 * Every row is written and moved by the real lifecycle: created through the owner's gate, given a Mac's slot, RUNNING
 * once its machine is ready, QUEUED while the Mac has no slot, reset in place (STOPPING with a null stop reason), FAILED
 * when the Mac cannot make its machine, stopped and purged. The production apiserver then answers the session panel's
 * list, Settings → Sandboxes' two pages and usage.
 *
 * `src/web/src/test/sandboxMacosPayloads.json` holds those answers for the clients' tests. With SANDBOX_MACOS_WIRE_OUT
 * set to a file, this spec writes what the server answered there.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeMacChannel } from '../test-support/fake-mac-channel';
import { testMacosProfile } from '../test-support/macos-sandbox-profile.fixture';
import { sandboxWorld } from '../test-support/sandbox-world';
import { MACOS_LOCKED } from './mac-sandbox-readiness';

const URL = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;

test('macOS sandboxes on the wire for the clients', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const mac = await FakeMacChannel.start();
  t.after(() => mac.stop());
  const accountId = (await db.user.create({ data: { email: `macos-owner-${randomUUID()}@example.invalid`, name: 'macos-owner' } })).id;
  const macos = testMacosProfile(accountId, [mac.host]);
  const w = await sandboxWorld(db, { macos });
  // Runs in this month, ended before the apiserver's own clock reads them.
  w.clock.now = new Date(Date.now() - 135 * MINUTE);
  const sessionId = await w.session(accountId);
  await w.readiness!.macos.refresh();
  assert.deepEqual(await w.readiness!.macos.proven(), ['mac-1'], JSON.stringify(w.logs));

  const drive = async (id: string, state: string) => {
    for (let i = 0; i < 10 && (await db.managedSandbox.findUniqueOrThrow({ where: { id } })).state !== state; i += 1) await w.lifecycle.advance(id);
    const row = await db.managedSandbox.findUniqueOrThrow({ where: { id } });
    assert.equal(row.state, state, `${row.state} ${row.failure ?? ''}`);
    return row;
  };
  /** A macOS create, as the routes make one: macos26-dev by default, for the session. */
  const create = async (purpose: string, owner = accountId) => {
    const forSession = owner === accountId ? sessionId : null;
    return w.lifecycle.create({ kind: 'MACOS', accountId: owner, createdBySessionId: forSession, runsForSessionId: forSession, createdByRunnerId: null, purpose });
  };
  /** One that ran for `minutes` and was discarded. */
  const discarded = async (purpose: string, minutes: number, reason: 'TTL' | 'OWNER') => {
    const made = await create(purpose);
    await drive(made.id, 'RUNNING');
    w.later(minutes * MINUTE);
    await w.lifecycle.stop(accountId, made.id, reason);
    const gone = await drive(made.id, 'PURGED');
    assert.deepEqual([gone.stopReason, gone.purgeAt, gone.pvcName], [reason, null, null]);
    return gone;
  };

  // Discarded two hours ago, with no stop reason kept (the board's "Stopped · Files deleted"): the lifecycle records one
  // for every stop, so this one's is taken away.
  const unsaid = await discarded('Try the pkg postinstall script', 15, 'OWNER');
  await db.managedSandbox.update({ where: { id: unsaid.id }, data: { stopReason: null } });
  w.later(30 * MINUTE);
  await discarded('Run the runner-go tests on macOS', 30, 'TTL');
  await discarded('Check the Safari login page', 15, 'OWNER');

  // Scene A: one running on the Mac's only slot, and one queued behind another request (position 2). Only the account
  // the profile names may create one, so the earlier request was made while the profile named another.
  const live = await create('Build OrbitKit on macOS 26');
  await drive(live.id, 'RUNNING');
  w.later(MINUTE);
  const before = await w.account();
  const section = w.sandbox.macos as { ownerAccountId: string };
  section.ownerAccountId = before;
  const earlier = await create('Another account', before);
  await drive(earlier.id, 'QUEUED');
  section.ownerAccountId = accountId;
  w.later(20 * MINUTE);
  const purpose = 'Reproduce the launchd restart loop on macOS 26';
  const queued = await create(purpose);
  assert.deepEqual([queued.state, queued.queueCause], ['QUEUED', 'BEHIND']);

  // The production apiserver, the real lifecycle behind its routes, on the same deployment; no worker, no Kubernetes.
  const scratch = mkdtempSync(path.join(tmpdir(), 'sandbox-macos-clients-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const preload = path.join(scratch, 'sandbox.cjs');
  writeFileSync(preload, String.raw`const Module = require('node:module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (request.endsWith('/sandbox-worker') && exported.createSandboxRuntime) {
    exported.createSandboxRuntime = (deps) => {
      const { SandboxLifecycle } = require(process.env.SPEC_BUILD_DIR + '/managed-runners/sandbox-lifecycle.js');
      const { testManagedRunnerProfile } = require(process.env.SPEC_BUILD_DIR + '/test-support/managed-runner-profile.fixture.js');
      const profile = testManagedRunnerProfile({ sandbox: true });
      profile.environmentId = process.env.SPEC_ENVIRONMENT_ID;
      profile.sandbox.macos = JSON.parse(process.env.SPEC_MACOS);
      const lifecycle = new SandboxLifecycle(deps.prisma, {}, profile, {});
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`);
  const password = randomUUID();
  const { email } = await db.user.update({ where: { id: accountId }, data: { passwordHash: hashPassword(password) } });
  const api = await startApiserver(url, randomUUID(), {
    NODE_OPTIONS: `--require ${preload}`,
    SPEC_BUILD_DIR: path.resolve(__dirname, '..'),
    SPEC_ENVIRONMENT_ID: w.lifecycle.deploymentId,
    SPEC_MACOS: JSON.stringify(macos),
  });
  t.after(() => api.stop());
  const login = await call(api, 'POST', '/api/auth/login', undefined, { email, password });
  assert.equal(login.status, 201, login.text);
  const read = async (route: string) => {
    const response = await call(api, 'GET', `/api/sandboxes${route}`, login.json.accessToken);
    assert.equal(response.status, 200, response.text);
    return response.json;
  };

  type Row = { kind: string; profile: string | null; state: string; stopReason: string | null; diskGiB: number; purgeAt: string | null; queuePosition: number | null };
  const said = (rows: Row[]) => rows.map((row) => [row.kind, row.profile, row.state, row.stopReason, row.diskGiB, row.purgeAt, row.queuePosition]).sort();
  const mine = (state: string, stopReason: string | null = null, position: number | null = null) => ['MACOS', 'macos26-dev', state, stopReason, 0, null, position];
  const capture = async () => ({
    session: await read(`?runsForSessionId=${uuidToBase62(sessionId)}`),
    active: await read('/account/page?scope=active'),
    all: await read('/account/page?limit=50'),
    usage: await read('/usage'),
  });
  const purged = [mine('PURGED'), mine('PURGED', 'OWNER'), mine('PURGED', 'TTL')];
  const a = await capture();
  assert.deepEqual(said(a.session), [...purged, mine('QUEUED', null, 2), mine('RUNNING')]);

  // The second scene: a slot frees for the queued one, and the Mac cannot make its machine. A Mac that says
  // CONSOLE_LOCKED sends it back to the queue (macos-sandbox-lifecycle.pg.spec.ts, 4), so here it gives the locked
  // sentence (vm-init macvm/host.go) under a code that fails the sandbox.
  mac.maxMachines = 2;
  mac.createFails = { status: 502, code: 'RESTORE_FAILED', message: MACOS_LOCKED };
  w.later(MINUTE);
  await w.lifecycle.queuePass();
  await drive(earlier.id, 'FAILED');
  w.later(MINUTE);
  await w.lifecycle.queuePass();
  const failed = await drive(queued.id, 'FAILED');
  assert.equal(failed.failure, `STARTING: RESTORE_FAILED: ${MACOS_LOCKED}`);
  const c = await capture();
  assert.deepEqual(said(c.session), [mine('FAILED'), ...purged, mine('RUNNING')]);

  // The third, the failed one gone: the same request again runs and is reset in place, and the first is stopping at an
  // agent's word.
  mac.createFails = null;
  await db.managedSandbox.delete({ where: { id: queued.id } });
  const again = await create(purpose);
  await drive(again.id, 'RUNNING');
  w.later(10 * MINUTE);
  await w.lifecycle.beginReset(accountId, again.id, sessionId, 'a'.repeat(32));
  await w.lifecycle.stop(accountId, live.id, 'AGENT');
  const b = await capture();
  assert.deepEqual(said(b.session), [...purged, mine('STOPPING'), mine('STOPPING', 'AGENT')]);

  for (const scene of [a, b, c]) assert.deepEqual(scene.usage.kinds, ['LINUX', 'MACOS'], 'the owner may create macOS ones');
  // Regenerate the committed fixture with SANDBOX_MACOS_WIRE_OUT=/absolute/path/sandboxMacosPayloads.json.
  const out = process.env.SANDBOX_MACOS_WIRE_OUT;
  if (out) writeFileSync(out, `${JSON.stringify({ sessionId: uuidToBase62(sessionId), runningAndQueued: a, resettingAndStopping: b, locked: c }, null, 2)}\n`);
});
