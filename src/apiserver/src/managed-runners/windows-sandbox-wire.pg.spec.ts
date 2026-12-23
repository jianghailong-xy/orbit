/**
 * Windows sandboxes as the web client reads them (docs/windows-sandbox-design.md §D6, Web), over a real PostgreSQL:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/windows-sandbox-wire.pg.spec.ts
 *
 * Every row is written and moved by the real lifecycle (W5): created through admission, its run Pod admitted by the
 * real webhook, RUNNING with its run once ready, QUEUED by the quota or behind an earlier request, reset in place
 * (STOPPING with a null stop reason), stopped and purged. The production apiserver then answers the session panel's
 * list, Settings → Sandboxes' two pages and usage.
 *
 * `src/web/src/test/sandboxWindowsPayloads.json` holds those answers for the web's tests. With SANDBOX_WINDOWS_WIRE_OUT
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
import { sandboxWorld } from '../test-support/sandbox-world';
import { testWindowsProfile } from '../test-support/windows-sandbox-profile.fixture';
import { SandboxLifecycle } from './sandbox-lifecycle';

const URL = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;

test('Windows sandboxes on the wire for the web client', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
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

  const w = await sandboxWorld(db);
  // Runs in this month, ended before the apiserver's own clock reads them.
  w.clock.now = new Date(Date.now() - 90 * MINUTE);
  const accountId = await w.account();
  const sessionId = await w.session(accountId);

  // Windows on, its supervisor played: ready at once, and a reset that restores. The rest stays the world's.
  w.sandbox.windows = testWindowsProfile();
  const linuxExec = w.cluster.onExec!;
  w.cluster.onExec = (exec) => {
    if (exec.command[0] !== '/.orbit/orbit-win-init') return linuxExec(exec);
    if (exec.command[2] === 'status') exec.stdout(JSON.stringify({ phase: 'ready', ready: true, profile: 'win11-dev' }));
    exec.exit(0);
  };
  const quiet = { log: () => undefined, warn: () => undefined, error: () => undefined };
  const lifecycle = new SandboxLifecycle(db, w.kube, w.profile, { resolve: async () => assert.fail('no registry call') }, {
    now: () => w.clock.now, log: quiet, readiness: { refusal: async () => null, windowsRefusal: async () => null },
  });
  const drive = async (id: string, state: string) => {
    for (let i = 0; i < 8 && (await db.managedSandbox.findUniqueOrThrow({ where: { id } })).state !== state; i += 1) await lifecycle.advance(id);
    const row = await db.managedSandbox.findUniqueOrThrow({ where: { id } });
    assert.equal(row.state, state, `${row.state} ${row.failure ?? ''}`);
    return row;
  };
  /** A Windows create, as the routes make one: win11-dev by default, for the session. */
  const windows = async (purpose: string, owner = accountId) => {
    const forSession = owner === accountId ? sessionId : null;
    return lifecycle.create({ kind: 'WINDOWS', accountId: owner, createdBySessionId: forSession, runsForSessionId: forSession, createdByRunnerId: null, purpose });
  };

  // Discarded at its TTL: PURGED with its stop reason, no purge date.
  const expired = await windows('Build the installer on Windows');
  await drive(expired.id, 'RUNNING');
  w.later(30 * MINUTE);
  await lifecycle.stop(accountId, expired.id, 'TTL');
  await drive(expired.id, 'PURGED');
  // Discarded by its owner's stop.
  const owned = await windows('Check the Edge WebView2 login page');
  await drive(owned.id, 'RUNNING');
  w.later(15 * MINUTE);
  await lifecycle.stop(accountId, owned.id, 'OWNER');
  await drive(owned.id, 'PURGED');
  for (const [row, reason] of [[expired, 'TTL'], [owned, 'OWNER']] as const) {
    const gone = await db.managedSandbox.findUniqueOrThrow({ where: { id: row.id } });
    assert.deepEqual([gone.state, gone.stopReason, gone.purgeAt, gone.pvcName], ['PURGED', reason, null, null]);
  }

  // The live states come in two scenes. Scene A: one running, and one queued behind another account's request that the
  // quota refused (position 2).
  const live = await windows('Run the runner-go tests on Windows');
  await drive(live.id, 'RUNNING');
  w.later(MINUTE);
  w.cluster.resourceQuota = { name: 'sandbox', hard: { pods: 0 } };
  const earlier = await windows('Another account', await w.account());
  await drive(earlier.id, 'QUEUED');
  w.later(20 * MINUTE);
  const queued = await windows('Reproduce the installer crash on Windows 11');
  assert.deepEqual([queued.state, queued.queueCause], ['QUEUED', 'BEHIND']);
  // Scene B, minutes on: room again, so the queued one runs and is reset in place; the first is stopping at an
  // agent's word.
  const sceneB = async () => {
    w.later(5 * MINUTE);
    w.cluster.resourceQuota = undefined;
    await lifecycle.queuePass();
    await drive(queued.id, 'RUNNING');
    w.later(10 * MINUTE);
    await lifecycle.beginReset(accountId, queued.id, sessionId, 'a'.repeat(32));
    await lifecycle.stop(accountId, live.id, 'AGENT');
  };

  // The production apiserver, the real lifecycle behind its routes, on the same deployment; no worker, no Kubernetes.
  const scratch = mkdtempSync(path.join(tmpdir(), 'sandbox-windows-wire-'));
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
  const capture = async () => ({
    session: await read(`?runsForSessionId=${uuidToBase62(sessionId)}`),
    active: await read('/account/page?scope=active'),
    all: await read('/account/page?limit=50'),
    usage: await read('/usage'),
  });
  const purged = [
    ['WINDOWS', 'win11-dev', 'PURGED', 'OWNER', 0, null, null],
    ['WINDOWS', 'win11-dev', 'PURGED', 'TTL', 0, null, null],
  ];
  const a = await capture();
  assert.deepEqual(said(a.session), [
    ...purged,
    ['WINDOWS', 'win11-dev', 'QUEUED', null, 0, null, 2],
    ['WINDOWS', 'win11-dev', 'RUNNING', null, 0, null, null],
  ]);
  await sceneB();
  const b = await capture();
  assert.deepEqual(said(b.session), [
    ...purged,
    ['WINDOWS', 'win11-dev', 'STOPPING', null, 0, null, null],
    ['WINDOWS', 'win11-dev', 'STOPPING', 'AGENT', 0, null, null],
  ]);
  // All sandboxes is history: the queued one has not run yet in scene A, so it and its count wait for scene B.
  assert.deepEqual([said(a.all.items as Row[]), a.all.total], [[...purged, ['WINDOWS', 'win11-dev', 'RUNNING', null, 0, null, null]], 3]);
  assert.deepEqual([(a.active.items as Row[]).length, a.active.total], [2, 3]);
  assert.deepEqual([(b.all.items as Row[]).length, b.all.total], [4, 4]);
  for (const scene of [a, b]) {
    assert.deepEqual(scene.usage.kinds, ['LINUX'], 'this process has neither Windows nor Android turned on');
    assert.ok((scene.usage.sandboxes as Array<{ coreHours: number }>).length >= 3, 'every machine that ran is metered');
  }
  // Regenerate the committed web fixture with SANDBOX_WINDOWS_WIRE_OUT=/absolute/path/sandboxWindowsPayloads.json.
  const out = process.env.SANDBOX_WINDOWS_WIRE_OUT;
  if (out) writeFileSync(out, `${JSON.stringify({ sessionId: uuidToBase62(sessionId), runningAndQueued: a, resettingAndStopping: b }, null, 2)}\n`);
});
