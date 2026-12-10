/**
 * A mount's direct path on the exec route (sandbox-exec.ts, sandbox-mount-direct.ts; docs/sandbox-worktree-mount-plan.md
 * §6.13.3, §6.13.6, §6.13.7), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-mount-direct.pg.spec.ts
 *
 * The exec service of this process serves the route on a real HTTP server, as the apiserver does, with the real
 * runner authentication, the sandbox world's lifecycle and fake sandbox namespace (sandbox-world.ts), and the
 * NetworkPolicy webhook (reviewMountPeerPolicyAdmission) reading this database. A Cloud runner is a runner with a
 * Kubernetes mapping in the profile's cluster and runners' namespace, calling with its instance's headers. The run
 * Pod's `ctl mount-direct`, `ctl mount` and `ctl mount-attach` are played here; the daemon itself, its TLS and the
 * runner's side are the Go tests and the lab.
 *
 *   1. The offer: a Cloud runner's `mounted` says `direct: true`; a runner on a user's machine's does not, nor any
 *      while the switch is off. A reattach's `attached` says it as `mounted` does.
 *   2. The grant: the peer policy is written, exactly the mount's, through the webhook, before the daemon is asked;
 *      then the run Pod's address. `direct-attached` takes the row from the attach that held it at the grant and is
 *      answered `direct-held` (again for a repeat); the socket reports for the mount. The runner's fallback,
 *      `op=mount-attach`, takes the row over and the direct socket is told `superseded`.
 *   3. A claim that comes after a later attach is refused: told `superseded`, and the row stays with that attach.
 *   4. Refusals before the socket opens, none of which writes a policy or asks the daemon: another session 403, an
 *      unknown mount 404, the switch off, a runner on a user's machine, a Cloud runner of the Docker backend or of
 *      another namespace, a run Pod with no address (409 SANDBOX_MOUNT_DIRECT_OFF / _UNAVAILABLE), an ended mount 409.
 *   5. An older base image (`ctl` exits 2, not a word): 409 SANDBOX_MOUNT_DIRECT_UNSUPPORTED and 1000. A daemon that
 *      refuses in its own words: an error without a code and 1011, which the runner counts as one failed attempt.
 *   6. The webhook holds the manager to a mount's own peer policy: none for a sandbox with no running mount, none for
 *      another runner, never `sandbox-egress`; an operator's own request is not the manager's to bound.
 *   7. The settle pass deletes the peer policy of a mount that ended, keeps a live mount's, and deletes nothing while
 *      the switch is off.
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
  uuidToBase62,
} from '@orbit/shared';
import { RunnerStatus, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import type { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { FakeExec } from '../test-support/fake-kube-client';
import { sandboxWorld } from '../test-support/sandbox-world';
import { KubeApiError, type NetworkPolicy, type Pod } from './kube-client';
import { reviewMountPeerPolicyAdmission } from './managed-runner-admission.controller';
import { sandboxRunPodName } from './managed-sandbox-pods';
import { SandboxControl } from './sandbox-control';
import { SandboxExecService } from './sandbox-exec';
import { encodeFrame, KIND_CONTROL } from './sandbox-exec-protocol';
import { buildMountPeerPolicy, MOUNT_DIRECT_PORT, SANDBOX_MOUNT_DIRECT_UNSUPPORTED_MESSAGE } from './sandbox-mount-direct';
import { endMount, retakeMount, takeMount } from './sandbox-mount-records';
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
  close(code?: number): void;
  terminate(): void;
}

/** One exec socket from a runner: what it was answered, its control messages, and its close. */
interface Socket {
  /** Resolves on the upgrade: open, or the refusal's status and body. */
  opened: Promise<{ status: number; body: Record<string, unknown> }>;
  controls: Array<Record<string, unknown>>;
  closed: Promise<{ code: number; reason: string }>;
  send(control: Record<string, unknown>): void;
  until(pred: () => boolean, what: string): Promise<void>;
  close(): void;
}

test("a mount's direct path: offer, grant, claim, refusals, the webhook and the settle pass", { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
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

  const w = await sandboxWorld(db);
  await w.sweepNow();
  assert.equal(await w.readiness?.refusal(), null, 'ready');
  w.sandbox.mountDirect = true;
  const admitted: Array<{ operation: string; name: string | undefined; allowed: boolean }> = [];
  w.cluster.policyAdmission = async (request) => {
    const decision = await reviewMountPeerPolicyAdmission(db as unknown as PrismaService, w.profile, request);
    admitted.push({ operation: request.operation, name: request.name, allowed: decision.allowed });
    return decision.allowed ? { allowed: true } : { allowed: false, message: `${decision.code}: ${decision.message}` };
  };

  // The run Pod's side: `ctl mount-direct` as the daemon answers it (or an older image, or a refusal), `ctl mount` and
  // `ctl mount-attach` as a daemon that took the stream; the status and unmounts as the world plays them.
  const daemon = { answer: 'listen' as 'listen' | 'old-image' | 'refuse', asked: [] as Array<{ pod: string; id: string; policy: boolean }> };
  const played = w.cluster.onExec!;
  const control = (v: unknown) => encodeFrame(KIND_CONTROL, Buffer.from(JSON.stringify(v)));
  w.cluster.onExec = (exec: FakeExec) => {
    const [, , sub, id] = exec.command;
    if (sub === 'mount-direct') {
      const sandboxId = exec.pod.replace(/^sandbox-/, '').replace(/-run$/, '');
      daemon.asked.push({ pod: exec.pod, id, policy: w.cluster.object('networkpolicies', `mount-peer-${sandboxId}`) !== undefined });
      if (daemon.answer === 'old-image') {
        exec.stderr('orbit-sandbox-init: unknown ctl command "mount-direct"\n');
        return exec.exit(2);
      }
      if (daemon.answer === 'refuse') {
        exec.stdout(control({ error: 'port 7420 is taken' }));
        return exec.exit(125);
      }
      exec.stdout(control({ direct: { port: MOUNT_DIRECT_PORT } }));
      return exec.exit(0);
    }
    if (sub === 'mount') return exec.stdout(control({ mounted: {} }));
    if (sub === 'mount-attach') return exec.stdout(control({ attached: {} }));
    return played(exec);
  };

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
    const opened = new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
      ws.on('open', () => resolve({ status: 101, body: {} }));
      ws.on('unexpected-response', (_req, res) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text || '{}') }));
      });
    });
    const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    const socket: Socket = {
      opened,
      controls,
      closed,
      send: (v) => ws.send(Buffer.concat([Buffer.from([KIND_CONTROL]), Buffer.from(JSON.stringify(v))])),
      until: async (pred, what) => {
        const deadline = Date.now() + 15_000;
        while (!pred()) {
          if (Date.now() > deadline) assert.fail(`${what}: waited 15 s; got ${JSON.stringify(controls)}`);
          await new Promise((r) => setTimeout(r, 5));
        }
      },
      close: () => ws.terminate(),
    };
    sockets.push(socket);
    return socket;
  }

  // ── the callers ──────────────────────────────────────────────────────────────────────────────────────────────────
  const accountId = await w.account();
  const cloudRunner = randomUUID();
  const cloudToken = `direct-${randomUUID()}`;
  const podUid = randomUUID();
  await db.runner.create({ data: { id: cloudRunner, ownerId: accountId, name: 'cloud', tokenHash: sha256(cloudToken), status: RunnerStatus.ONLINE, maxConcurrent: 4 } });
  const mapping = await db.managedRunner.create({
    data: {
      ownerId: accountId, runnerId: cloudRunner, clusterKey: w.profile.clusterKey, namespace: w.profile.kubernetes.namespace,
      pvcName: `mr-data-${cloudRunner}`, desiredState: 'RUNNING', managementState: 'READY', generation: 1, podUid,
    },
  });
  const cloud = (sessionId: string) => ({
    authorization: `Bearer ${cloudToken}`,
    'x-orbit-session-id': uuidToBase62(sessionId),
    'x-orbit-runner-capabilities': MANAGED_RUNNER_INSTANCE_CAPABILITY,
    [MANAGED_RUNNER_GENERATION_HEADER]: '1',
    [MANAGED_RUNNER_POD_UID_HEADER]: podUid,
  });
  /** A session on a runner of the user's own: the world makes the runner, whose token is `r-<id>`. */
  const machine = async () => {
    const sessionId = await w.session(accountId);
    const { assignedRunnerId } = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { assignedRunnerId: true } });
    return { sessionId, headers: { authorization: `Bearer r-${assignedRunnerId}`, 'x-orbit-session-id': uuidToBase62(sessionId) } };
  };
  const ADDRESS = '10.42.0.17';
  /** A RUNNING sandbox of `sessionId`, its run Pod on the pod network, and a mount of that session held by a relay. */
  const mounted = async (sessionId: string, address: string | null = ADDRESS) => {
    const sandbox = await w.running(accountId, sessionId);
    if (address) w.cluster.mutate<Pod>('pods', sandboxRunPodName(sandbox.id), (p) => void (p.status = { ...p.status, podIP: address }));
    const id = mountId();
    const at = await takeMount(db, { accountId, sandboxId: sandbox.id, sessionId, mountId: id, mode: 'READ_WRITE' }, new Date());
    return { sandbox, id, at };
  };
  const row = (execId: string) => db.managedSandboxExec.findUniqueOrThrow({ where: { id: execId } });
  const eventually = async (pred: () => Promise<boolean>, what: string) => {
    const deadline = Date.now() + 15_000;
    while (!(await pred())) {
      if (Date.now() > deadline) assert.fail(`${what}: waited 15 s`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const policyOf = (sandboxId: string) => w.cluster.object<NetworkPolicy>('networkpolicies', `mount-peer-${sandboxId}`);

  await t.test("1. a Cloud runner's mounted offers the path; a user's machine's does not, nor any with the switch off", async () => {
    const sessionId = await w.session(accountId, cloudRunner);
    const sandbox = await w.running(accountId, sessionId);
    const offered = open(sandbox.id, { op: 'mount', id: mountId() }, cloud(sessionId));
    assert.equal((await offered.opened).status, 101);
    await offered.until(() => offered.controls.some((c) => c.type === 'mounted'), 'mounted');
    assert.deepEqual(offered.controls, [{ type: 'mounted', direct: true }]);
    offered.close();

    const own = await machine();
    const other = await w.running(accountId, own.sessionId);
    const plainId = mountId();
    const plain = open(other.id, { op: 'mount', id: plainId }, own.headers);
    await plain.until(() => plain.controls.some((c) => c.type === 'mounted'), 'mounted');
    assert.deepEqual(plain.controls, [{ type: 'mounted' }], "a runner on a user's machine is never offered the path");
    const again = open(other.id, { op: 'mount-attach', id: plainId }, own.headers);
    await again.until(() => again.controls.some((c) => c.type === 'attached'), 'attached');
    assert.deepEqual(again.controls, [{ type: 'attached' }], 'nor when it reattaches');
    again.close();
    plain.close();

    w.sandbox.mountDirect = false;
    try {
      const later = await w.session(accountId, cloudRunner);
      const third = await w.running(accountId, later);
      const off = open(third.id, { op: 'mount', id: mountId() }, cloud(later));
      await off.until(() => off.controls.some((c) => c.type === 'mounted'), 'mounted');
      assert.deepEqual(off.controls, [{ type: 'mounted' }], 'the switch off: every mount stays on the relay');
      off.close();
    } finally {
      w.sandbox.mountDirect = true;
    }
  });

  await t.test('2. the grant writes the peer policy before the daemon listens; the claim takes the row; the fallback takes it back', async () => {
    const sessionId = await w.session(accountId, cloudRunner);
    const { sandbox, id, at } = await mounted(sessionId);
    const pod = w.runPodOf(sandbox.id)!;
    const asked = daemon.asked.length;
    const grant = open(sandbox.id, { op: 'mount-direct', id }, cloud(sessionId));
    assert.equal((await grant.opened).status, 101);
    await grant.until(() => grant.controls.length > 0, 'the answer');
    assert.deepEqual(grant.controls, [{ type: 'direct', address: ADDRESS, port: MOUNT_DIRECT_PORT }]);
    assert.deepEqual(daemon.asked.slice(asked), [{ pod: pod.metadata.name, id, policy: true }], 'asked once, with the policy already in place');
    const policy = policyOf(sandbox.id)!;
    const expected = buildMountPeerPolicy({
      namespace: w.sandbox.context.namespace, deploymentId: w.lifecycle.deploymentId, sandboxId: sandbox.id,
      runPodUid: pod.metadata.uid!, runnerId: cloudRunner, runnerNamespace: w.profile.kubernetes.namespace,
    });
    assert.deepEqual([policy.metadata.labels, policy.metadata.ownerReferences, policy.spec], [expected.metadata.labels, expected.metadata.ownerReferences, expected.spec]);
    assert.ok(admitted.some((a) => a.operation === 'CREATE' && a.name === `mount-peer-${sandbox.id}` && a.allowed), 'through the webhook');
    assert.equal((await row(at.execId)).mountHolder, 1, 'the grant alone takes nothing: the relay still holds the mount');

    grant.send({ type: 'direct-attached' });
    await grant.until(() => grant.controls.some((c) => c.type === 'direct-held'), 'direct-held');
    let held = await row(at.execId);
    assert.deepEqual([held.mountHolder, held.attachedCount, held.state], [2, 1, 'RUNNING'], 'taken over as a reattach takes it');
    grant.send({ type: 'direct-attached' });
    await grant.until(() => grant.controls.filter((c) => c.type === 'direct-held').length === 2, 'a second direct-held');
    assert.equal((await row(at.execId)).mountHolder, 2, 'a repeated claim takes nothing more');
    grant.send({ type: 'mount-report', unwatched: 3 });
    await eventually(async () => (await row(at.execId)).mountUnwatched === 3, 'the socket reports for the mount while it holds the row');

    // The direct connection is lost: the runner falls back through the relay, which takes the row from the socket.
    const fallback = open(sandbox.id, { op: 'mount-attach', id }, cloud(sessionId));
    assert.equal((await fallback.opened).status, 101);
    assert.equal((await grant.closed).code, 1000);
    assert.deepEqual(grant.controls.at(-1), { type: 'end', reason: 'superseded', message: 'A newer attach took this mount over.' });
    held = await row(at.execId);
    assert.deepEqual([held.mountHolder, held.attachedCount], [3, 1], 'the relay holds it; the closed socket let nothing go');
    await fallback.until(() => fallback.controls.some((c) => c.type === 'attached'), 'attached');
    assert.deepEqual(fallback.controls, [{ type: 'attached', direct: true }], 'the reattach is offered the path again');
    fallback.close();
  });

  await t.test('3. a claim after a later attach is refused, and the row stays with that attach', async () => {
    const sessionId = await w.session(accountId, cloudRunner);
    const { sandbox, id, at } = await mounted(sessionId);
    const grant = open(sandbox.id, { op: 'mount-direct', id }, cloud(sessionId));
    await grant.until(() => grant.controls.length > 0, 'the answer');
    assert.equal(grant.controls[0].type, 'direct');
    // Another apiserver's relay reattached meanwhile (the runner fell back before its claim reached this one).
    const later = await retakeMount(db, { accountId, sandboxId: sandbox.id, sessionId, mountId: id }, new Date());
    grant.send({ type: 'direct-attached' });
    assert.equal((await grant.closed).code, 1000);
    assert.deepEqual(grant.controls.slice(1), [{ type: 'end', reason: 'superseded', message: 'A newer attach took this mount over.' }]);
    const after = await row(at.execId);
    assert.deepEqual([after.mountHolder, after.attachedCount], [later.holder, 1], 'the late claim took nothing');
  });

  await t.test('4. refusals before the socket opens: no policy written, the daemon never asked', async () => {
    const sessionId = await w.session(accountId, cloudRunner);
    const { sandbox, id } = await mounted(sessionId);
    const asked = daemon.asked.length;
    const refused = async (label: string, sandboxId: string, mount: string, headers: Record<string, string>, status: number, code: string) => {
      const s = open(sandboxId, { op: 'mount-direct', id: mount }, headers);
      const answer = await s.opened;
      assert.deepEqual([answer.status, answer.body.code], [status, code], `${label}: ${JSON.stringify(answer.body)}`);
    };
    await refused('another session of the account', sandbox.id, id, cloud(await w.session(accountId, cloudRunner)), 403, 'SANDBOX_MOUNT_NOT_YOURS');
    await refused('an unknown mount', sandbox.id, mountId(), cloud(sessionId), 404, 'SANDBOX_MOUNT_UNKNOWN');
    w.sandbox.mountDirect = false;
    await refused('the switch off', sandbox.id, id, cloud(sessionId), 409, 'SANDBOX_MOUNT_DIRECT_OFF');
    w.sandbox.mountDirect = true;
    await db.managedRunner.update({ where: { id: mapping.id }, data: { backend: 'docker' } });
    await refused('a Cloud runner of the Docker backend', sandbox.id, id, cloud(sessionId), 409, 'SANDBOX_MOUNT_DIRECT_UNAVAILABLE');
    await db.managedRunner.update({ where: { id: mapping.id }, data: { backend: 'kubernetes', namespace: 'elsewhere' } });
    await refused("a Cloud runner of another namespace", sandbox.id, id, cloud(sessionId), 409, 'SANDBOX_MOUNT_DIRECT_UNAVAILABLE');
    await db.managedRunner.update({ where: { id: mapping.id }, data: { namespace: w.profile.kubernetes.namespace } });
    const own = await machine();
    const theirs = await mounted(own.sessionId);
    await refused("a runner on a user's machine", theirs.sandbox.id, theirs.id, own.headers, 409, 'SANDBOX_MOUNT_DIRECT_UNAVAILABLE');
    const unaddressedSession = await w.session(accountId, cloudRunner);
    const unaddressed = await mounted(unaddressedSession, null);
    await refused('a run Pod with no address', unaddressed.sandbox.id, unaddressed.id, cloud(unaddressedSession), 409, 'SANDBOX_MOUNT_DIRECT_UNAVAILABLE');
    const endedSession = await w.session(accountId, cloudRunner);
    const ended = await mounted(endedSession);
    await endMount(db, ended.at.execId, 'EXITED', null, new Date());
    await refused('an ended mount', ended.sandbox.id, ended.id, cloud(endedSession), 409, 'SANDBOX_MOUNT_ENDED');
    for (const s of [sandbox.id, theirs.sandbox.id, unaddressed.sandbox.id, ended.sandbox.id]) assert.equal(policyOf(s), undefined, `no policy for ${s}`);
    assert.equal(daemon.asked.length, asked, 'the daemon was never asked');
    // The grant that works afterwards: the switch, the mapping and the mount are as before.
    const grant = open(sandbox.id, { op: 'mount-direct', id }, cloud(sessionId));
    await grant.until(() => grant.controls.length > 0, 'the answer');
    assert.equal(grant.controls[0].type, 'direct');
    grant.close();
  });

  await t.test("5. an older image's ctl, and a daemon that refuses in its own words", async () => {
    const sessionId = await w.session(accountId, cloudRunner);
    const { sandbox, id, at } = await mounted(sessionId);
    try {
      daemon.answer = 'old-image';
      const old = open(sandbox.id, { op: 'mount-direct', id }, cloud(sessionId));
      assert.equal((await old.closed).code, 1000, 'no later attempt changes it');
      assert.deepEqual(old.controls, [{ type: 'error', code: 'SANDBOX_MOUNT_DIRECT_UNSUPPORTED', status: 409, message: SANDBOX_MOUNT_DIRECT_UNSUPPORTED_MESSAGE }]);
      daemon.answer = 'refuse';
      const refusing = open(sandbox.id, { op: 'mount-direct', id }, cloud(sessionId));
      assert.equal((await refusing.closed).code, 1011, 'the runner may ask again');
      assert.deepEqual(refusing.controls, [{ type: 'error', message: "The mount's daemon did not open its direct listener: port 7420 is taken" }], 'no code: one failed attempt, not a final refusal');
    } finally {
      daemon.answer = 'listen';
    }
    assert.equal((await row(at.execId)).mountHolder, 1, 'the relay kept the mount throughout');
  });

  await t.test("6. the webhook holds the manager to a mount's own peer policy", async () => {
    const sessionId = await w.session(accountId, cloudRunner);
    const { sandbox } = await mounted(sessionId);
    const idle = await w.running(accountId, await w.session(accountId, cloudRunner));
    const pod = (id: string) => w.runPodOf(id)!.metadata.uid!;
    const peer = (sandboxId: string, runnerId: string) => buildMountPeerPolicy({
      namespace: w.sandbox.context.namespace, deploymentId: w.lifecycle.deploymentId, sandboxId, runPodUid: pod(sandboxId), runnerId,
      runnerNamespace: w.profile.kubernetes.namespace,
    });
    const refusedFor = async (label: string, write: () => Promise<unknown>, code: string) => {
      await assert.rejects(write, (e: unknown) => e instanceof KubeApiError && e.status === 403 && e.message.includes(code), label);
    };
    await refusedFor('a sandbox with no running mount', () => w.kube.networkPolicies.create(peer(idle.id, cloudRunner)), 'NO_RUNNING_MOUNT');
    await refusedFor('another runner', () => w.kube.networkPolicies.create(peer(sandbox.id, randomUUID())), 'NOT_THE_MOUNT_PEER_POLICY');
    const operator = w.cluster.sandboxClient({ username: 'kubernetes-admin' });
    await operator.networkPolicies.create({
      apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name: 'sandbox-egress', namespace: w.sandbox.context.namespace },
      spec: { podSelector: {}, policyTypes: ['Ingress', 'Egress'], ingress: [] },
    });
    await refusedFor('sandbox-egress deleted by the manager', () => w.kube.networkPolicies.delete('sandbox-egress'), 'NOT_A_MOUNT_PEER_POLICY');
    assert.ok(w.cluster.object('networkpolicies', 'sandbox-egress'), 'still there');
    await w.kube.networkPolicies.create(peer(sandbox.id, cloudRunner));
    await w.kube.networkPolicies.delete(`mount-peer-${sandbox.id}`);
    assert.equal(policyOf(sandbox.id), undefined);
  });

  await t.test('7. the settle pass deletes the peer policy of a mount that ended, and nothing while the switch is off', async () => {
    const live = await mounted(await w.session(accountId, cloudRunner));
    const ending = await mounted(await w.session(accountId, cloudRunner));
    for (const m of [live, ending]) {
      const grant = open(m.sandbox.id, { op: 'mount-direct', id: m.id }, cloud((await row(m.at.execId)).sessionId!));
      await grant.until(() => grant.controls.length > 0, 'the answer');
      grant.close();
      assert.ok(policyOf(m.sandbox.id));
    }
    await endMount(db, ending.at.execId, 'EXITED', null, new Date());
    w.sandbox.mountDirect = false;
    await service!.settle();
    assert.ok(policyOf(ending.sandbox.id), 'the switch off: the settle pass touches no policy');
    w.sandbox.mountDirect = true;
    await service!.settle();
    assert.equal(policyOf(ending.sandbox.id), undefined, "the ended mount's policy is gone");
    assert.ok(policyOf(live.sandbox.id), "the live mount's stays");
    assert.ok(admitted.some((a) => a.operation === 'DELETE' && a.name === `mount-peer-${ending.sandbox.id}` && a.allowed), 'deleted through the webhook');
  });
});
