/**
 * What a sandbox remembers of its preview's files (kept-mount.ts, sandbox-mount-records.ts, sandbox-exec.ts;
 * docs/sandbox-worktree-mount-plan.md §6.14, migration 2490), over a real PostgreSQL that `scripts/run-pg-spec.sh`
 * migrates from empty, the production SandboxExecService on a real HTTP server, and the lifecycle, sweep and fake
 * sandbox namespace of test-support/sandbox-world:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-kept-mount.pg.spec.ts
 *
 * Every case runs twice: once with the mount on the relay, where its reports come on the socket of `op=mount`, and once
 * on the direct path, where they come on the control socket of `op=mount-direct` once that holds the row.
 *
 *   1. A standing read-only mount of a Cloud runner sets the wish: CONNECTED, by that mount. A per-command mount, a
 *      report without the new fields and one with a field of the wrong type set nothing. Made standing later, it counts.
 *   2. A standing read-write mount clears it; a per-command one does not.
 *   3. An unmount that names no mount clears it; so does one on a stopped sandbox, on a waking one, and with nothing
 *      mounted, each still refused in today's words.
 *   4. A report that crosses such an unmount does not bring it back.
 *   5. A wake, the owner's or an agent's, makes it WAITING, as a new and later wait, also when it is queued for room.
 *   6. The mount ends in another way while the sandbox runs (the runner's own unmount, its daemon gone, found gone by
 *      the settle pass, the sweep): WAITING. The end of a per-command mount, and a stop, leave it alone.
 *   7. The answer to a wait makes it CONNECTED. An answer to an older wait, or to one an unmount ended, is ignored: its
 *      mount is ended, and its runner told `unmounted`.
 *   8. A runner on a user's own machine sets nothing, whatever it reports (relay only: it has no direct path).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import {
  MANAGED_RUNNER_GENERATION_HEADER,
  MANAGED_RUNNER_INSTANCE_CAPABILITY,
  MANAGED_RUNNER_POD_UID_HEADER,
  PREVIEW_MOUNT_V1,
  uuidToBase62,
} from '@orbit/shared';
import { RunnerStatus, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { FakeExec } from '../test-support/fake-kube-client';
import { sandboxWorld } from '../test-support/sandbox-world';
import type { Pod } from './kube-client';
import { reviewMountPeerPolicyAdmission } from './managed-runner-admission.controller';
import { sandboxRunPodName } from './managed-sandbox-pods';
import { SandboxControl } from './sandbox-control';
import { SandboxExecService } from './sandbox-exec';
import { encodeFrame, KIND_CONTROL } from './sandbox-exec-protocol';
import { MOUNT_DIRECT_PORT } from './sandbox-mount-direct';
import type { SandboxRuntime } from './sandbox-worker';

const URL_ = process.env.COORDINATOR_PG_URL;
const mountId = () => randomUUID().replace(/-/g, '');

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WS = require('ws') as { new (url: string, o?: { headers?: Record<string, string> }): Ws };
interface Ws {
  on(e: 'message', l: (d: Buffer) => void): Ws;
  on(e: 'open', l: () => void): Ws;
  on(e: 'close', l: (code: number, reason: Buffer) => void): Ws;
  on(e: 'error', l: (e: Error) => void): Ws;
  on(e: 'unexpected-response', l: (req: unknown, res: IncomingMessage) => void): Ws;
  send(d: Buffer): void;
  terminate(): void;
}
interface Socket {
  opened: Promise<{ status: number; body: Record<string, unknown> }>;
  controls: Array<Record<string, unknown>>;
  closed: Promise<number>;
  send(control: Record<string, unknown>): void;
  close(): void;
}

test("a sandbox's memory of its preview's files, on the relay and on the direct path", { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const sockets: Socket[] = [];
  let service: SandboxExecService | null = null;
  const server = http.createServer();
  t.after(async () => {
    for (const s of sockets) s.close();
    await service?.onModuleDestroy();
    server.closeAllConnections();
    server.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const w = await sandboxWorld(db, { previews: true });
  await w.sweepNow();
  assert.equal(await w.readiness?.refusal(), null, 'ready');
  w.sandbox.mountDirect = true;
  w.cluster.policyAdmission = async (request) => {
    const decision = await reviewMountPeerPolicyAdmission(db as unknown as PrismaService, w.profile, request);
    return decision.allowed ? { allowed: true } : { allowed: false, message: `${decision.code}: ${decision.message}` };
  };

  // The run Pod's side: a daemon per mount, whose stream is told `unmounted` when `ctl unmount` takes it out. A held
  // unmount waits, with the mount still up, until the case lets it go.
  const streams = new Map<string, FakeExec>();
  let heldUnmount: Promise<void> | null = null;
  const played = w.cluster.onExec!;
  const control = (v: unknown) => encodeFrame(KIND_CONTROL, Buffer.from(JSON.stringify(v)));
  w.cluster.onExec = (exec: FakeExec) => {
    const [, , sub, id] = exec.command;
    if (sub === 'mount-direct') {
      exec.stdout(control({ direct: { port: MOUNT_DIRECT_PORT } }));
      return exec.exit(0);
    }
    if (sub === 'mount') {
      const pod = w.supervisors.get(exec.pod) ?? {};
      w.supervisors.set(exec.pod, { ...pod, mounts: [...(pod.mounts ?? []), { id, state: 'live' }] });
      streams.set(id, exec);
      return exec.stdout(control({ mounted: {} }));
    }
    if (sub !== 'unmount') return played(exec);
    void (async () => {
      await heldUnmount;
      const stream = streams.get(id);
      if (stream && !stream.closed) {
        stream.stdout(control({ end: { reason: 'unmounted' } }));
        stream.exit(0);
      }
      played(exec);
    })();
  };

  /** The runners asked for a beat at once (SandboxLifecycle.onPreviewMounts). */
  const asked: string[] = [];
  w.lifecycle.onPreviewMounts = (runnerId) => void asked.push(runnerId);
  const runtime = { enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep } as unknown as SandboxRuntime;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  service = new SandboxExecService(
    { httpAdapter: { getHttpServer: () => server } } as never,
    db as unknown as PrismaService,
    null as never,
    new SandboxControl(db as unknown as PrismaService, runtime),
    runtime,
  );
  service.onApplicationBootstrap();
  const base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;

  function open(sandboxId: string, query: Record<string, string>, headers: Record<string, string>): Socket {
    const u = new URL(`${base}/api/sandboxes/${uuidToBase62(sandboxId)}/exec`);
    u.searchParams.set('v', '1');
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    const ws = new WS(u.toString(), { headers });
    const controls: Socket['controls'] = [];
    ws.on('message', (d) => {
      if (d[0] === KIND_CONTROL) controls.push(JSON.parse(d.subarray(1).toString('utf8')));
    });
    ws.on('error', () => undefined);
    const socket: Socket = {
      opened: new Promise((resolve) => {
        ws.on('open', () => resolve({ status: 101, body: {} }));
        ws.on('unexpected-response', (_req, res) => {
          let text = '';
          res.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text || '{}') }));
        });
      }),
      controls,
      closed: new Promise((resolve) => ws.on('close', (code) => resolve(code))),
      send: (v) => ws.send(Buffer.concat([Buffer.from([KIND_CONTROL]), Buffer.from(JSON.stringify(v))])),
      close: () => ws.terminate(),
    };
    sockets.push(socket);
    return socket;
  }
  const until = async (pred: () => boolean | Promise<boolean>, what: string) => {
    const deadline = Date.now() + 15_000;
    while (!(await pred())) {
      if (Date.now() > deadline) assert.fail(`${what}: waited 15 s`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  // ── the callers ──────────────────────────────────────────────────────────────────────────────────────────────────
  const accountId = await w.account();
  const cloudRunner = randomUUID();
  const cloudToken = `kept-${randomUUID()}`;
  const podUid = randomUUID();
  await db.runner.create({
    data: { id: cloudRunner, ownerId: accountId, name: 'cloud', tokenHash: sha256(cloudToken), status: RunnerStatus.ONLINE, maxConcurrent: 4, capabilities: [PREVIEW_MOUNT_V1] },
  });
  await db.managedRunner.create({
    data: {
      ownerId: accountId, runnerId: cloudRunner, clusterKey: w.profile.clusterKey, namespace: w.profile.kubernetes.namespace,
      pvcName: `mr-data-${cloudRunner}`, desiredState: 'RUNNING', managementState: 'READY', generation: 1, podUid,
    },
  });
  const cloud = (sessionId: string) => ({
    authorization: `Bearer ${cloudToken}`,
    'x-orbit-session-id': uuidToBase62(sessionId),
    'x-orbit-runner-capabilities': `${MANAGED_RUNNER_INSTANCE_CAPABILITY},${PREVIEW_MOUNT_V1}`,
    [MANAGED_RUNNER_GENERATION_HEADER]: '1',
    [MANAGED_RUNNER_POD_UID_HEADER]: podUid,
  });

  const wish = async (sandboxId: string) => {
    const r = await db.managedSandbox.findUniqueOrThrow({ where: { id: sandboxId } });
    return { session: r.keptMountSessionId, mount: r.keptMountId, state: r.keptMountState, since: r.keptMountSince?.toISOString() ?? null, reason: r.keptMountReason };
  };
  const NONE = { session: null, mount: null, state: null, since: null, reason: null };
  const mountRow = (sandboxId: string, id: string) => db.managedSandboxExec.findFirstOrThrow({ where: { sandboxId, commandId: id } });
  /** A session on the Cloud runner, its sandbox RUNNING with a live-edit preview, its run Pod on the pod network. */
  const previewed = async () => {
    const sessionId = await w.session(accountId, cloudRunner);
    const sandbox = await w.running(accountId, sessionId);
    await db.managedSandboxRoute.create({ data: { sandboxId: sandbox.id, port: 3000, host: `${randomUUID()}.preview.invalid`, startCommand: 'npm run dev', startCwd: '/mnt/worktree/app' } });
    onNetwork(sandbox.id);
    return { sessionId, sandboxId: sandbox.id };
  };
  const onNetwork = (sandboxId: string) => w.cluster.mutate<Pod>('pods', sandboxRunPodName(sandboxId), (p) => void (p.status = { ...p.status, podIP: '10.42.0.17' }));
  const stop = async (sandboxId: string) => {
    await w.lifecycle.stop(accountId, sandboxId, 'OWNER');
    await w.drive(sandboxId, 'STOPPED');
  };
  const unmount = async (sandboxId: string, sessionId: string, id?: string) => {
    const s = open(sandboxId, { op: 'unmount', ...(id ? { id } : {}) }, cloud(sessionId));
    const { status, body } = await s.opened;
    if (status !== 101) return { status, code: body.code };
    await s.closed;
    assert.equal(s.controls[0]?.type, 'unmounted', JSON.stringify(s.controls));
    return { status, code: 'unmounted' };
  };

  for (const path of ['relay', 'direct'] as const) {
    /** A mount up on this path: `reports` is the socket its runner's reports go on. */
    const mounted = async (sandboxId: string, sessionId: string, mode: 'read-only' | 'read-write' = 'read-only') => {
      const id = mountId();
      const relay = open(sandboxId, { op: 'mount', id, mode }, cloud(sessionId));
      const { status, body } = await relay.opened;
      assert.equal(status, 101, JSON.stringify(body));
      await until(() => relay.controls.some((c) => c.type === 'mounted'), 'mounted');
      if (path === 'relay') return { id, reports: relay };
      const direct = open(sandboxId, { op: 'mount-direct', id }, cloud(sessionId));
      await until(() => direct.controls.some((c) => c.type === 'direct'), 'the grant');
      direct.send({ type: 'direct-attached' });
      await until(() => direct.controls.some((c) => c.type === 'direct-held'), 'direct-held');
      return { id, reports: direct };
    };
    let count = 0;
    /** Sends a report, and waits until the server has read it: its `unwatched` is on the mount's row. */
    const report = async (sandboxId: string, m: { id: string; reports: Socket }, more: Record<string, unknown>) => {
      const unwatched = ++count;
      m.reports.send({ type: 'mount-report', unwatched, ...more });
      await until(async () => (await mountRow(sandboxId, m.id)).mountUnwatched === unwatched, `report ${unwatched}`);
    };
    const connected = async (sandboxId: string, sessionId: string, waitSince?: string) => {
      const m = await mounted(sandboxId, sessionId);
      await report(sandboxId, m, { standing: true, filesForMs: 5, ...(waitSince ? { waitSince } : {}) });
      await until(async () => (await wish(sandboxId)).mount === m.id && (await wish(sandboxId)).state === 'CONNECTED', 'CONNECTED');
      return m;
    };
    const waits = (sandboxId: string) => until(async () => (await wish(sandboxId)).state === 'WAITING', 'WAITING');
    const settled = () => new Promise((r) => setTimeout(r, 150));

    await t.test(`${path} 1. a standing read-only mount sets the wish, and nothing less does`, async () => {
      const { sessionId, sandboxId } = await previewed();
      const m = await mounted(sandboxId, sessionId);
      await report(sandboxId, m, {});
      await report(sandboxId, m, { standing: false, filesForMs: 10 });
      m.reports.send({ type: 'mount-report', unwatched: 77_001, standing: 'yes' });
      m.reports.send({ type: 'mount-report', unwatched: 77_002, standing: true, filesForMs: '5' });
      m.reports.send({ type: 'mount-report', unwatched: 77_003, standing: true, waitSince: 5 });
      await report(sandboxId, m, { standing: false });
      await settled();
      assert.deepEqual(await wish(sandboxId), NONE, 'an older report, a per-command mount and a malformed report set nothing');
      asked.length = 0;
      await report(sandboxId, m, { standing: true, filesForMs: 900 });
      await until(async () => (await wish(sandboxId)).state !== null, 'made standing');
      assert.deepEqual(await wish(sandboxId), { ...NONE, session: sessionId, mount: m.id, state: 'CONNECTED' });
      await until(() => asked.length > 0, 'the runner is asked for a beat: its preview is listed now');
      assert.deepEqual(asked, [cloudRunner]);
    });

    await t.test(`${path} 2. a standing read-write mount clears it, a per-command one does not`, async () => {
      const { sessionId, sandboxId } = await previewed();
      const first = await connected(sandboxId, sessionId);
      await unmount(sandboxId, sessionId, first.id);
      await waits(sandboxId);
      const kept = await wish(sandboxId);
      const m = await mounted(sandboxId, sessionId, 'read-write');
      await report(sandboxId, m, { standing: false });
      await settled();
      assert.deepEqual(await wish(sandboxId), kept);
      await report(sandboxId, m, { standing: true, filesForMs: 1 });
      await until(async () => (await wish(sandboxId)).state === null, 'cleared');
      assert.deepEqual(await wish(sandboxId), NONE);
    });

    await t.test(`${path} 3. an unmount somebody asked for clears it, in every state of the sandbox`, async () => {
      const { sessionId, sandboxId } = await previewed();
      const m = await connected(sandboxId, sessionId);
      assert.deepEqual(await unmount(sandboxId, sessionId), { status: 101, code: 'unmounted' });
      await until(async () => (await mountRow(sandboxId, m.id)).state === 'EXITED', 'the row ends');
      await settled();
      assert.deepEqual(await wish(sandboxId), NONE, 'unmounted');

      const again = await connected(sandboxId, sessionId);
      await unmount(sandboxId, sessionId, again.id);
      await waits(sandboxId);
      assert.deepEqual(await unmount(sandboxId, sessionId), { status: 409, code: 'SANDBOX_NOT_MOUNTED' });
      assert.deepEqual(await wish(sandboxId), NONE, 'with nothing mounted');

      await connected(sandboxId, sessionId);
      await stop(sandboxId);
      assert.equal((await wish(sandboxId)).state, 'CONNECTED', 'a stop alone leaves it');
      assert.deepEqual(await unmount(sandboxId, sessionId), { status: 409, code: 'SANDBOX_NOT_RUNNING' });
      assert.deepEqual(await wish(sandboxId), NONE, 'on a stopped sandbox');
      await w.lifecycle.wake({ accountId, sandboxId, runsForSessionId: null });
      assert.deepEqual(await wish(sandboxId), NONE, 'and a wake brings nothing back');

      await w.drive(sandboxId, 'RUNNING');
      onNetwork(sandboxId);
      await connected(sandboxId, sessionId);
      await stop(sandboxId);
      await w.lifecycle.wake({ accountId, sandboxId, runsForSessionId: null });
      assert.equal((await wish(sandboxId)).state, 'WAITING');
      assert.deepEqual(await unmount(sandboxId, sessionId), { status: 409, code: 'SANDBOX_NOT_RUNNING' });
      assert.deepEqual(await wish(sandboxId), NONE, 'on a waking one');
    });

    await t.test(`${path} 4. a report that crosses an unmount does not bring it back`, async () => {
      const { sessionId, sandboxId } = await previewed();
      const m = await connected(sandboxId, sessionId);
      let release!: () => void;
      heldUnmount = new Promise((resolve) => (release = resolve));
      const unmounting = unmount(sandboxId, sessionId);
      await until(async () => (await wish(sandboxId)).state === null, 'cleared before the mount has ended');
      await report(sandboxId, m, { standing: true, filesForMs: 50 });
      await until(async () => (await wish(sandboxId)).state === 'CONNECTED', 'the crossing report is of a mount that is still up');
      release();
      heldUnmount = null;
      assert.equal((await unmounting).code, 'unmounted');
      await until(async () => (await wish(sandboxId)).state === null, 'cleared once more when it has ended');
      await settled();
      assert.deepEqual(await wish(sandboxId), NONE);
    });

    await t.test(`${path} 5. a wake makes it wait, and each wait begins later than the last`, async () => {
      const { sessionId, sandboxId } = await previewed();
      const m = await connected(sandboxId, sessionId);
      await stop(sandboxId);
      asked.length = 0;
      await w.lifecycle.wake({ accountId, sandboxId, runsForSessionId: null });
      const first = await wish(sandboxId);
      assert.deepEqual([first.session, first.mount, first.state, first.reason], [sessionId, m.id, 'WAITING', null], 'woken by the owner');
      await until(() => asked.includes(cloudRunner), 'the runner is asked for a beat');
      await w.drive(sandboxId, 'RUNNING');
      onNetwork(sandboxId);
      assert.deepEqual(await wish(sandboxId), first, 'reaching RUNNING is not a new wait');
      await stop(sandboxId);
      // The clock has not moved since the first wake: the wait is a later one all the same.
      await w.lifecycle.wake({ accountId, sandboxId, runsForSessionId: await w.session(accountId, cloudRunner) });
      const second = await wish(sandboxId);
      assert.deepEqual([second.session, second.state], [sessionId, 'WAITING'], 'woken by another session: the wish still names whose files they are');
      assert.ok(second.since! > first.since!, `${second.since} is later than ${first.since}`);
      await w.drive(sandboxId, 'RUNNING');
      await stop(sandboxId);
      await db.managedSandbox.update({ where: { id: sandboxId }, data: { keptMountState: 'REFUSED', keptMountReason: 'NO_SETTINGS' } });
      await w.lifecycle.wake({ accountId, sandboxId, runsForSessionId: null });
      const third = await wish(sandboxId);
      assert.deepEqual([third.state, third.reason, third.since! > second.since!], ['WAITING', null, true], 'a refused one waits anew');
      await w.lifecycle.stop(accountId, sandboxId, 'OWNER');
    });

    await t.test(`${path} 6. the mount ends in another way: the files are waited for`, async () => {
      const { sessionId, sandboxId } = await previewed();
      const own = await connected(sandboxId, sessionId);
      asked.length = 0;
      await unmount(sandboxId, sessionId, own.id);
      await waits(sandboxId);
      const first = await wish(sandboxId);
      assert.deepEqual([first.session, first.mount, first.state], [sessionId, own.id, 'WAITING'], "the runner's own unmount, which names its mount");
      assert.ok(first.since);
      await until(() => asked.includes(cloudRunner), 'the runner is asked for a beat');

      // A per-command mount comes and goes in the meantime.
      const passing = await mounted(sandboxId, sessionId);
      await report(sandboxId, passing, { standing: false });
      await unmount(sandboxId, sessionId, passing.id);
      await until(async () => (await mountRow(sandboxId, passing.id)).state === 'EXITED', 'ended');
      await settled();
      assert.deepEqual(await wish(sandboxId), first, "a per-command mount's end is no new wait");

      // Its daemon is gone: the supervisor says so on the relay, and the settle pass finds it on either path.
      const lost = await connected(sandboxId, sessionId, first.since!);
      const pod = sandboxRunPodName(sandboxId);
      w.supervisors.set(pod, { ...w.supervisors.get(pod), mounts: [] });
      if (path === 'relay') streams.get(lost.id)!.stdout(control({ end: { reason: 'lost', message: 'the daemon was killed' } }));
      else {
        lost.reports.close();
        await until(async () => (await mountRow(sandboxId, lost.id)).attachedCount === 0, 'let go');
        await service!.settle();
      }
      await waits(sandboxId);
      assert.equal((await mountRow(sandboxId, lost.id)).state, 'LOST');
      const second = await wish(sandboxId);
      assert.ok(second.since! > first.since!);

      // The sweep unmounts it: its session is in Trash, and nothing is listed (preview-mounts.ts).
      const swept = await connected(sandboxId, sessionId, second.since!);
      const other = await w.session(accountId, cloudRunner);
      await db.managedSandbox.update({ where: { id: sandboxId }, data: { runsForSessionId: other } });
      await db.session.update({ where: { id: sessionId }, data: { deletedAt: new Date() } });
      await w.sweepNow();
      assert.equal((await mountRow(sandboxId, swept.id)).state, 'EXITED');
      const third = await wish(sandboxId);
      assert.deepEqual([third.state, third.since! > second.since!], ['WAITING', true]);
    });

    await t.test(`${path} 7. an answer counts for its own wait only`, async () => {
      const { sessionId, sandboxId } = await previewed();
      await connected(sandboxId, sessionId);
      await stop(sandboxId);
      await w.lifecycle.wake({ accountId, sandboxId, runsForSessionId: null });
      const old = (await wish(sandboxId)).since!;
      await w.drive(sandboxId, 'RUNNING');
      await stop(sandboxId);
      await w.lifecycle.wake({ accountId, sandboxId, runsForSessionId: null });
      await w.drive(sandboxId, 'RUNNING');
      onNetwork(sandboxId);
      const present = await wish(sandboxId);
      assert.notEqual(present.since, old);

      const late = await mounted(sandboxId, sessionId);
      late.reports.send({ type: 'mount-report', unwatched: 0, standing: true, filesForMs: 1, waitSince: old });
      assert.equal(await late.reports.closed, 1000);
      assert.deepEqual(late.reports.controls.at(-1), { type: 'end', reason: 'unmounted' }, 'its runner is told');
      await until(async () => (await mountRow(sandboxId, late.id)).state === 'EXITED', 'the mount made for an older wait is ended');
      await settled();
      assert.deepEqual(await wish(sandboxId), present, 'and the present wait goes on');

      const m = await connected(sandboxId, sessionId, present.since!);
      assert.deepEqual(await wish(sandboxId), { ...present, mount: m.id, state: 'CONNECTED' }, 'its own answer ends it, and it keeps its start');
      await report(sandboxId, m, { standing: true, filesForMs: 400, waitSince: present.since! });
      await settled();
      assert.equal((await wish(sandboxId)).state, 'CONNECTED', 'said again after a reconnect, it changes nothing');
      assert.equal((await mountRow(sandboxId, m.id)).state, 'RUNNING');

      // Somebody unmounted while the files were being connected.
      await unmount(sandboxId, sessionId, m.id);
      await waits(sandboxId);
      const { since } = await wish(sandboxId);
      const coming = await mounted(sandboxId, sessionId);
      await db.managedSandboxExec.updateMany({ where: { sandboxId, commandId: coming.id }, data: { state: 'EXITED' } });
      assert.equal((await unmount(sandboxId, sessionId)).code, 'SANDBOX_NOT_MOUNTED', 'the unmount came before its mount');
      await db.managedSandboxExec.updateMany({ where: { sandboxId, commandId: coming.id }, data: { state: 'RUNNING' } });
      coming.reports.send({ type: 'mount-report', unwatched: 0, standing: true, filesForMs: 1, waitSince: since });
      assert.equal(await coming.reports.closed, 1000);
      await until(async () => (await mountRow(sandboxId, coming.id)).state === 'EXITED', 'ended');
      await settled();
      assert.deepEqual(await wish(sandboxId), NONE);
    });
  }

  await t.test("8. a runner on a user's own machine sets nothing", async () => {
    const sessionId = await w.session(accountId);
    const { assignedRunnerId } = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { assignedRunnerId: true } });
    const sandbox = await w.running(accountId, sessionId);
    const id = mountId();
    const relay = open(sandbox.id, { op: 'mount', id, mode: 'read-only' }, { authorization: `Bearer r-${assignedRunnerId}`, 'x-orbit-session-id': uuidToBase62(sessionId), 'x-orbit-runner-capabilities': PREVIEW_MOUNT_V1 });
    await until(() => relay.controls.some((c) => c.type === 'mounted'), 'mounted');
    relay.send({ type: 'mount-report', unwatched: 4, standing: true, filesForMs: 1 });
    await until(async () => (await mountRow(sandbox.id, id)).mountUnwatched === 4, 'read');
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(await wish(sandbox.id), NONE);
  });
});
