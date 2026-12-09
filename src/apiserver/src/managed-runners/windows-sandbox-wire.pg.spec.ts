/**
 * Windows sandboxes as the web client reads them (docs/windows-sandbox-design.md §D6, Web), over a real PostgreSQL:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/windows-sandbox-wire.pg.spec.ts
 *
 * Rows of both profiles are written by admission (`createSandbox`, as a Windows create writes them) and moved by the
 * real lifecycle where it already moves Windows rows (stop, delete, purge). Until the Windows Pod builder lands (W5),
 * the steps it will own are written as the lifecycle writes them for Android, whose state machine Windows shares:
 * RUNNING with its run, QUEUED by the quota, and a reset as STOPPING with a null stop reason. The production apiserver
 * then answers the session panel's list, Settings → Sandboxes' two pages and usage.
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
import { createSandbox } from './managed-sandbox-capacity';
import { sandboxRunPodName } from './managed-sandbox-pods';
import { sandboxSizes } from './sandbox-sizes';

const URL = process.env.COORDINATOR_PG_URL;
const IMAGE = 'registry.example/orbit/windows@sha256:' + 'c'.repeat(64);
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

  /** A Windows row as admission writes it, for the session. Admission holds one machine's compute per call. */
  const windows = async (profile: 'win2025-dev' | 'win11-dev', purpose: string, owner = accountId) => {
    const id = randomUUID();
    const forSession = owner === accountId ? sessionId : null;
    const { created } = await createSandbox(db, {
      id, accountId: owner, createdBySessionId: forSession, runsForSessionId: forSession, createdByRunnerId: null, deploymentId: w.lifecycle.deploymentId,
      purpose, imageRef: IMAGE, kind: 'WINDOWS', windowsProfile: profile, imageDigest: IMAGE.split('@')[1],
      podName: sandboxRunPodName(id), pvcName: null, stateDeadlineAt: null, seedRequested: false, ttlMinutes: 120, at: w.clock.now,
    }, sandboxSizes(w.sandbox));
    return created;
  };
  /** As the lifecycle leaves one that became ready: RUNNING, its TTL from now, and its run metered. */
  const run = async (id: string) => {
    await db.managedSandbox.update({
      where: { id }, data: { state: 'RUNNING', hasRun: true, runStartedAt: w.clock.now, stopsAt: new Date(w.clock.now.getTime() + 120 * MINUTE), stateDeadlineAt: null },
    });
    await db.managedSandboxRun.create({ data: { sandboxId: id, cpu: 2000, startedAt: w.clock.now } });
  };

  // Discarded at its TTL: PURGED with its stop reason, no purge date.
  const expired = await windows('win2025-dev', 'Build the installer on Windows');
  await run(expired.id);
  w.later(30 * MINUTE);
  await w.lifecycle.stop(accountId, expired.id, 'TTL');
  await w.lifecycle.advance(expired.id);
  // Discarded by its owner's stop.
  const owned = await windows('win11-dev', 'Check the Edge WebView2 login page');
  await run(owned.id);
  w.later(15 * MINUTE);
  await w.lifecycle.stop(accountId, owned.id, 'OWNER');
  await w.lifecycle.advance(owned.id);
  for (const [row, reason] of [[expired, 'TTL'], [owned, 'OWNER']] as const) {
    const gone = await db.managedSandbox.findUniqueOrThrow({ where: { id: row.id } });
    assert.deepEqual([gone.state, gone.stopReason, gone.purgeAt, gone.pvcName], ['PURGED', reason, null, null]);
  }

  // An account holds at most two machines' compute at once, so the live states come in two scenes. Scene A: one
  // running, and one queued by the quota behind another account's request (position 2).
  const earlierAccount = await w.account();
  const earlier = await windows('win2025-dev', 'Another account', earlierAccount);
  const queueUp = (id: string) => sql.query(
    `UPDATE managed_sandbox SET state = 'QUEUED', queued_from = 'STARTING', queued_at = $2, queue_cause = 'QUOTA', state_deadline_at = NULL WHERE id = $1`,
    [id, w.clock.now]);
  await queueUp(earlier.id);
  w.later(MINUTE);
  const live = await windows('win2025-dev', 'Run the runner-go tests on Windows');
  await run(live.id);
  w.later(20 * MINUTE);
  const queued = await windows('win11-dev', 'Reproduce the installer crash on Windows 11');
  await queueUp(queued.id);
  // Scene B, minutes on: the first is stopping at an agent's word; the queued one ran and is resetting, as
  // beginAndroidReset writes a reset: STOPPING with a null stop reason, its TTL kept.
  const sceneB = async () => {
    w.later(5 * MINUTE);
    await run(queued.id);
    w.later(10 * MINUTE);
    await db.managedSandbox.update({ where: { id: queued.id }, data: { state: 'STOPPING', stopReason: null, stateDeadlineAt: new Date(w.clock.now.getTime() + 3 * MINUTE) } });
    await w.lifecycle.stop(accountId, live.id, 'AGENT');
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
    ['WINDOWS', 'win2025-dev', 'PURGED', 'TTL', 0, null, null],
  ];
  const a = await capture();
  assert.deepEqual(said(a.session), [
    ...purged.slice(0, 1),
    ['WINDOWS', 'win11-dev', 'QUEUED', null, 0, null, 2],
    ...purged.slice(1),
    ['WINDOWS', 'win2025-dev', 'RUNNING', null, 0, null, null],
  ]);
  await sceneB();
  const b = await capture();
  assert.deepEqual(said(b.session), [
    ...purged.slice(0, 1),
    ['WINDOWS', 'win11-dev', 'STOPPING', null, 0, null, null],
    ...purged.slice(1),
    ['WINDOWS', 'win2025-dev', 'STOPPING', 'AGENT', 0, null, null],
  ]);
  for (const scene of [a, b]) {
    assert.equal((scene.all.items as Row[]).length, 4);
    assert.ok((scene.usage.sandboxes as Array<{ coreHours: number }>).length >= 3, 'every machine that ran is metered');
  }
  // Regenerate the committed web fixture with SANDBOX_WINDOWS_WIRE_OUT=/absolute/path/sandboxWindowsPayloads.json.
  const out = process.env.SANDBOX_WINDOWS_WIRE_OUT;
  if (out) writeFileSync(out, `${JSON.stringify({ sessionId: uuidToBase62(sessionId), runningAndQueued: a, resettingAndStopping: b }, null, 2)}\n`);
});
