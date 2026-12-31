/**
 * Sandbox preview routes against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty
 * (sandbox-preview.ts; docs/cloud-services-design.md §2.3, §3.3, §4.1):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-preview.pg.spec.ts
 *
 * The sandbox world's lifecycle and sweep over the fake sandbox namespace, whose NetworkPolicy webhook is the real
 * review reading this database, with the deployment's real `sandbox-egress` installed in it. The run Pod's `ctl expose`,
 * `ctl unexpose` and `ctl status` are played (sandbox-world.ts); the forwarder itself is Go's (src/sandbox-init).
 *
 *   1. Expose on a running sandbox: the port let through the supervisor, the policy exactly the builder's, the run's
 *      key on the row. Asked again it is the same route.
 *   2. Refusals, none of which writes a route or a policy: another account 404 for expose and unexpose, a port out of
 *      bounds, an Android device, public access while it is off, either switch off, a base image without `ctl expose`.
 *   3. Public access is only ever asked for: no call writes PUBLIC.
 *   4. The webhook, as the manager's identity: a forged or an unbacked expose policy, an update, and any touch of
 *      `sandbox-egress` are refused.
 *   5. A stop and a wake: the same URL, the new run's key, the policy written for the new run Pod; one the supervisor
 *      refused at the wake is opened by the next sweep; after a seed, as after a start.
 *   6. The settle pass: a policy no live route backs goes, a missing one comes back, a port no route names is closed.
 *      The account's switch turned off closes everything.
 *   7. Unexpose: the port and its route go, the policy with the last one; a revoked route stays revoked.
 *   8. A delete, an expiry and a recycle take the routes with the sandbox.
 *   9. Idle (S12): the owner's visit holds the sandbox, up to its TTL; a public visitor's does not.
 *  10. Isolation: through all of that `sandbox-egress` is as it was, no policy but `expose-<id>` was written, and the
 *      run Pod is the same Pod it is without a preview.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { PREVIEW_MOUNT_V1, PREVIEW_MOUNT_WAIT_MS } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { POSTGRES, sandboxWorld, type SandboxWorld } from '../test-support/sandbox-world';
import type { NetworkPolicy } from './kube-client';
import { reviewPolicyAdmission } from './managed-runner-admission.controller';
import { sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { takePreviewMountRefusals } from './preview-mounts';
import { SandboxControl } from './sandbox-control';
import type { PolicyAdmissionRequest } from './sandbox-mount-direct';
import { endMount, reportMount, takeMount, unmountAsked } from './sandbox-mount-records';
import { buildExposePolicy, PREVIEW_COMMAND_MAX, PREVIEW_CWD_MAX, previewHost } from './sandbox-preview';
import type { SandboxRuntime } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;
const DAY = 86_400_000;
const EGRESS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../..', 'deploy/managed-runner/sandbox/network-policy.template.json'), 'utf8')) as NetworkPolicy;

async function refused(work: Promise<unknown>, status: number, code: string | null, says?: RegExp): Promise<void> {
  await assert.rejects(work, (error: { getStatus?: () => number; getResponse?: () => unknown }) => {
    const body = error.getResponse?.() as { code?: string; message?: string };
    assert.deepEqual([error.getStatus?.(), body?.code ?? null], [status, code], String(error));
    if (says) assert.match(body.message ?? '', says);
    return true;
  });
}

test('sandbox preview routes', { skip: !URL, concurrency: 1, timeout: 900_000 }, async (t) => {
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

  const world = async (options: Parameters<typeof sandboxWorld>[1] = {}) => {
    const w = await sandboxWorld(db, { previews: true, ...options });
    // The operator's, not the manager's: the webhook is sent only the manager's requests.
    await w.cluster.sandboxClient({ username: 'kubernetes-admin' }).networkPolicies.create(structuredClone(EGRESS));
    await w.sweepNow();
    assert.equal(await w.readiness?.refusal(), null, 'ready');
    return w;
  };
  const expose = (w: SandboxWorld, accountId: string, sandboxId: string, port: number, visibility?: 'owner' | 'public', sessionId: string | null = null) =>
    w.lifecycle.previews.expose({ accountId, sandboxId, sessionId, port, visibility });
  const unexpose = (w: SandboxWorld, accountId: string, sandboxId: string, port: number) => w.lifecycle.previews.unexpose({ accountId, sandboxId, port });
  const routes = (sandboxId: string) => db.managedSandboxRoute.findMany({ where: { sandboxId }, orderBy: { port: 'asc' } });
  const policy = (w: SandboxWorld, id: string) => w.cluster.object<NetworkPolicy>('networkpolicies', `expose-${id}`);
  const openPorts = (w: SandboxWorld, id: string) => [...w.forwarderOf(sandboxRunPodName(id)).ports].sort((a, b) => a - b);
  /** The path is open for exactly `ports`: at the supervisor, and in one policy, exactly the builder's for this run Pod. */
  const openFor = async (w: SandboxWorld, id: string, ports: number[]) => {
    assert.deepEqual(openPorts(w, id), ports, 'the supervisor lets through');
    const found = policy(w, id);
    if (ports.length === 0) return assert.equal(found, undefined, 'no policy');
    const expected = buildExposePolicy({ namespace: w.kube.namespace, deploymentId: w.lifecycle.deploymentId, sandboxId: id, runPodUid: w.runPodOf(id)!.metadata.uid!, edgeNamespace: w.sandbox.preview!.edgeNamespace });
    assert.ok(found, 'its policy');
    const { name, namespace, labels, ownerReferences } = found.metadata;
    assert.deepEqual({ apiVersion: found.apiVersion, kind: found.kind, metadata: { name, namespace, labels, ownerReferences }, spec: found.spec }, expected);
    const row = await w.row(id);
    for (const route of (await routes(id)).filter((r) => ports.includes(r.port))) {
      assert.equal(route.peerPublicKey, w.forwarderOf(sandboxRunPodName(id)).pubKey, "this run's key");
      assert.equal(route.peerRunStartedAt?.getTime(), row.runStartedAt!.getTime());
    }
  };
  const viewOf = async (w: SandboxWorld, id: string) => (await w.lifecycle.previews.viewsOf([await w.row(id)])).get(id) ?? [];
  const stop = async (w: SandboxWorld, accountId: string, id: string) => {
    await w.lifecycle.stop(accountId, id, 'OWNER');
    return w.drive(id, 'STOPPED');
  };
  const wake = async (w: SandboxWorld, accountId: string, id: string) => {
    await w.lifecycle.wake({ accountId, sandboxId: id, runsForSessionId: null });
    return w.drive(id, 'RUNNING');
  };

  await t.test("(1) expose on a running sandbox: the port, the builder's policy and the run's key", async () => {
    const w = await world();
    const accountId = await w.account();
    const { id } = await w.running(accountId, null);
    const first = await expose(w, accountId, id, 5173);
    assert.deepEqual(first, {
      id: (await routes(id))[0].id, sandboxId: id, url: `https://${previewHost(id, 5173, 'preview.invalid')}`, port: 5173,
      visibility: 'owner', state: 'LIVE', publicUntil: null, pendingPublicApproval: false,
      command: null, cwd: null, failure: null,
    });
    await openFor(w, id, [5173]);
    const uid = policy(w, id)!.metadata.uid;
    assert.deepEqual(await expose(w, accountId, id, 5173), first, 'the same route');
    await expose(w, accountId, id, 8080);
    await openFor(w, id, [5173, 8080]);
    assert.equal(policy(w, id)!.metadata.uid, uid, 'one policy a sandbox, kept as it is');
    assert.deepEqual((await viewOf(w, id)).map((p) => [p.port, p.state]), [[5173, 'LIVE'], [8080, 'LIVE']]);
  });

  await t.test('(2) refusals write no route and no policy', async () => {
    const w = await world({ kvm: true });
    const accountId = await w.account();
    const stranger = await w.account();
    const { id } = await w.running(accountId, null);
    const clean = async (what: string) => {
      assert.deepEqual(await routes(id), [], what);
      await openFor(w, id, []);
    };
    await refused(expose(w, stranger, id, 3000), 404, null, /sandbox not found/);
    await refused(expose(w, accountId, '0196a3c4-1b2d-7e3f-8a4b-000000000000', 3000), 404, null, /sandbox not found/);
    for (const port of [0, 80, 1023, 65_536, 3000.5, Number.NaN, 7420, 7421]) await refused(expose(w, accountId, id, port), 400, 'PREVIEW_PORT_INVALID');
    await refused(expose(w, accountId, id, 3000, 'public'), 403, 'PREVIEW_PUBLIC_OFF');
    await clean('refused before anything');

    const device = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, kind: 'ANDROID' });
    await refused(expose(w, accountId, device.id, 3000), 400, 'SANDBOX_ANDROID_ACTION_UNSUPPORTED');
    assert.deepEqual(await routes(device.id), []);

    await db.user.update({ where: { id: accountId }, data: { preferences: { previewsEnabled: false } } });
    await refused(expose(w, accountId, id, 3000), 403, 'SANDBOX_PREVIEWS_OFF', /turned off for this account in Settings/);
    await db.user.update({ where: { id: accountId }, data: { preferences: {} } });
    const off = await sandboxWorld(db, { sameDeploymentAs: w });
    await refused(expose(off, accountId, id, 3000), 404, 'SANDBOX_PREVIEWS_OFF');
    await clean('a switch off');

    const pod = sandboxRunPodName(id);
    w.supervisors.set(pod, { exposeRefusal: { exitCode: 2, stderr: 'usage: orbit-sandbox-init ctl status|...' } });
    await refused(expose(w, accountId, id, 3000), 409, 'PREVIEW_BASE_IMAGE_TOO_OLD', /Stop and wake it/);
    await clean('an older base image');
    w.supervisors.set(pod, { exposeRefusal: { exitCode: 125, stderr: 'orbit-sandbox-init: too many ports are exposed' } });
    await refused(expose(w, accountId, id, 3000), 409, 'PREVIEW_EXPOSE_FAILED', /did not expose port 3000: too many ports are exposed\./);
    w.supervisors.delete(pod);
    // The cluster refuses the policy: the port the supervisor had opened is closed again.
    const admission = w.cluster.policyAdmission;
    w.cluster.policyAdmission = async () => ({ allowed: false, message: 'refused in this spec' });
    await refused(expose(w, accountId, id, 3000), 503, 'PREVIEW_EXPOSE_FAILED');
    w.cluster.policyAdmission = admission;
    await clean('a policy the cluster refused');

    await expose(w, accountId, id, 3000);
    await refused(unexpose(w, stranger, id, 3000), 404, null, /sandbox not found/);
    await openFor(w, id, [3000]);
  });

  await t.test('(3) public access is asked for, never written', async () => {
    const w = await world();
    const accountId = await w.account();
    const { id } = await w.running(accountId, null);
    const sessionId = await w.session(accountId);
    w.lifecycle.previews.publicPreviews = async () => true;
    const row = async () => (await routes(id)).map((r) => [r.visibility, r.pendingPublicApproval, r.publicUntil]);
    await refused(expose(w, accountId, id, 3000, 'public'), 403, 'PREVIEW_PUBLIC_SESSION_REQUIRED');
    assert.deepEqual(await routes(id), [], 'a terminal request has no session card to file');
    const asked = await expose(w, accountId, id, 3000, 'public', sessionId);
    assert.deepEqual([asked.visibility, asked.pendingPublicApproval, asked.state], ['owner', true, 'LIVE']);
    assert.deepEqual(await row(), [['OWNER', true, null]], 'a new route');
    await expose(w, accountId, id, 3000, undefined, sessionId);
    assert.deepEqual(await row(), [['OWNER', true, null]], 'the question stays');
    await expose(w, accountId, id, 3000, 'owner', sessionId);
    assert.deepEqual(await row(), [['OWNER', false, null]], 'taken back');
    await expose(w, accountId, id, 3000, 'public', sessionId);
    assert.deepEqual(await row(), [['OWNER', true, null]], 'a route that was there');

    await db.managedSandboxRoute.update({
      where: { id: asked.id },
      data: { visibility: 'PUBLIC', publicUntil: new Date(w.clock.now.getTime() - 1_000), pendingPublicApproval: false },
    });
    const renewed = await expose(w, accountId, id, 3000, 'public', sessionId);
    assert.deepEqual([renewed.visibility, renewed.pendingPublicApproval, renewed.publicUntil], ['owner', true, null], 'an expired grant asks for a fresh card');
  });

  await t.test('(4) the webhook refuses a forged or unbacked expose policy, an update, and any touch of sandbox-egress', async () => {
    const w = await world();
    const accountId = await w.account();
    const { id } = await w.running(accountId, null);
    const manager = w.kube.networkPolicies;
    const build = (over: object = {}) => buildExposePolicy({ namespace: w.kube.namespace, deploymentId: w.lifecycle.deploymentId, sandboxId: id, runPodUid: w.runPodOf(id)!.metadata.uid!, edgeNamespace: w.sandbox.preview!.edgeNamespace, ...over });
    await assert.rejects(manager.create(build()), /NO_LIVE_PREVIEW/, 'no route backs it');
    await expose(w, accountId, id, 3000);
    await manager.delete(`expose-${id}`);
    const wide = build();
    wide.spec.ingress = [{}];
    await assert.rejects(manager.create(wide), /NOT_THE_EXPOSE_POLICY/, 'open to anyone');
    const egress = build();
    egress.spec.policyTypes = ['Ingress', 'Egress'];
    egress.spec.egress = [{}];
    await assert.rejects(manager.create(egress), /NOT_THE_EXPOSE_POLICY/, 'an egress rule');
    await assert.rejects(manager.create(build({ edgeNamespace: 'orbit-cloud' })), /NOT_THE_EXPOSE_POLICY/, 'another peer');
    await assert.rejects(manager.create(build({ sandboxId: accountId })), /NO_RUNNING_SANDBOX/, 'no such sandbox');
    await assert.rejects(manager.delete('sandbox-egress'), /NOT_A_MOUNT_PEER_POLICY/, 'its delete');
    await assert.rejects(manager.create(structuredClone(EGRESS)), /NOT_A_MOUNT_PEER_POLICY/, 'its create');
    const review = (operation: string, object: NetworkPolicy) =>
      reviewPolicyAdmission(db as unknown as PrismaService, w.profile, { enabled: true }, {
        uid: 'u', operation, namespace: w.kube.namespace, name: object.metadata.name, userInfo: { username: w.sandbox.context.username }, object, oldObject: object,
        resource: { group: 'networking.k8s.io', version: 'v1', resource: 'networkpolicies' },
      } as PolicyAdmissionRequest);
    for (const object of [build(), EGRESS]) assert.equal((await review('UPDATE', object)).allowed, false, `an update of ${object.metadata.name}`);
    assert.deepEqual(w.cluster.object<NetworkPolicy>('networkpolicies', 'sandbox-egress')!.spec, EGRESS.spec);
    await manager.create(build());

    await db.managedSandboxRoute.updateMany({ where: { sandboxId: id }, data: { revokedAt: new Date() } });
    await manager.delete(`expose-${id}`);
    await assert.rejects(manager.create(build()), /NO_LIVE_PREVIEW/, 'a revoked route backs nothing');
  });

  await t.test("(5) a wake opens the routes again, with the new run's key and a policy for the new run Pod", async () => {
    const w = await world();
    const accountId = await w.account();
    const { id } = await w.running(accountId, null);
    const { url: before } = await expose(w, accountId, id, 5173);
    const [{ peerPublicKey: firstKey }] = await routes(id);
    const firstPod = w.runPodOf(id)!.metadata.uid;

    await stop(w, accountId, id);
    assert.deepEqual((await viewOf(w, id)).map((p) => [p.url, p.state]), [[before, 'STOPPED']], 'the route is kept, and closed');
    // Asked for while it is stopped: kept, and opened with the others on the wake.
    assert.equal((await expose(w, accountId, id, 8080)).state, 'STOPPED');
    // The fake cluster collects no garbage, so the first run's policy is still there: the wake replaces it.
    assert.equal(policy(w, id)!.metadata.ownerReferences![0].uid, firstPod);
    w.later(MINUTE);
    await wake(w, accountId, id);
    assert.notEqual(w.runPodOf(id)!.metadata.uid, firstPod);
    await openFor(w, id, [5173, 8080]);
    assert.notEqual((await routes(id))[0].peerPublicKey, firstKey);
    assert.deepEqual((await viewOf(w, id)).map((p) => [p.port, p.state]), [[5173, 'LIVE'], [8080, 'LIVE']]);
    assert.equal((await viewOf(w, id))[0].url, before, 'the same URL');

    // The supervisor refuses at the wake: the sandbox runs all the same, the route is not called open, and a sweep opens it.
    await stop(w, accountId, id);
    await w.sweepNow();
    assert.equal(policy(w, id), undefined, 'the settle pass took the stopped sandbox\'s policy');
    w.supervisors.set(sandboxRunPodName(id), { exposeRefusal: { exitCode: 125, stderr: 'orbit-sandbox-init: not yet' } });
    w.later(MINUTE);
    await wake(w, accountId, id);
    assert.deepEqual((await viewOf(w, id)).map((p) => p.state), ['STARTING', 'STARTING']);
    w.supervisors.delete(sandboxRunPodName(id));
    await w.sweepNow();
    await openFor(w, id, [5173, 8080]);

    // A sandbox that seeds is RUNNING when its seed ends: a port asked for before that opens then.
    const sessionId = await w.session(accountId);
    const seeded = await w.lifecycle.create({ accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null, imageRef: 'postgres:17', seed: true });
    assert.equal((await expose(w, accountId, seeded.id, 3000)).state, 'STARTING');
    await w.drive(seeded.id, 'UNPACKING');
    await w.lifecycle.advance(seeded.id);
    w.cluster.stopPod(sandboxUnpackPodName(seeded.id), 0);
    await w.drive(seeded.id, 'SEEDING');
    await openFor(w, seeded.id, []);
    await w.lifecycle.seedEnded(accountId, seeded.id, null);
    await openFor(w, seeded.id, [3000]);
  });

  await t.test('(6) the settle pass brings ports and policies to what the live routes say', async () => {
    const w = await world();
    const accountId = await w.account();
    const { id } = await w.running(accountId, null);
    const { id: gone } = await w.running(accountId, null);
    await expose(w, accountId, id, 3000);
    await expose(w, accountId, gone, 3000);
    await stop(w, accountId, gone);
    assert.ok(policy(w, gone), 'left behind');
    // A policy someone deleted, a port no route names, and a route the supervisor forgot.
    await w.kube.networkPolicies.delete(`expose-${id}`);
    const { ports } = w.forwarderOf(sandboxRunPodName(id));
    ports.delete(3000);
    ports.add(9999);
    await w.sweepNow();
    await openFor(w, id, [3000]);
    assert.equal(policy(w, gone), undefined, 'no RUNNING sandbox backs it');
    assert.equal((await routes(gone)).length, 1, 'its route is kept');

    await db.managedSandboxRoute.updateMany({ where: { sandboxId: id }, data: { revokedAt: w.clock.now } });
    await w.sweepNow();
    await openFor(w, id, []);
    await db.managedSandboxRoute.updateMany({ where: { sandboxId: id }, data: { revokedAt: null } });
    await w.sweepNow();
    await openFor(w, id, [3000]);

    await db.user.update({ where: { id: accountId }, data: { preferences: { previewsEnabled: false } } });
    await w.sweepNow();
    await openFor(w, id, []);
    await db.user.update({ where: { id: accountId }, data: { preferences: {} } });
    await w.sweepNow();
    await openFor(w, id, [3000]);
    // The deployment's switch, turned off with a restart: the next process's sweep closes everything too.
    const off = await sandboxWorld(db, { sameDeploymentAs: w });
    await off.lifecycle.previews.reconcile(id, openPorts(w, id));
    await off.lifecycle.previews.settle();
    await openFor(w, id, []);
    assert.equal(w.logs.filter((l) => l.level === 'error').length, 0);
  });

  await t.test('(7) unexpose closes the port and its route, and the policy with the last one', async () => {
    const w = await world();
    const accountId = await w.account();
    const { id } = await w.running(accountId, null);
    await expose(w, accountId, id, 3000);
    await expose(w, accountId, id, 8080);
    assert.deepEqual(await unexpose(w, accountId, id, 3000), { sandboxId: id, port: 3000, unexposed: true });
    await openFor(w, id, [8080]);
    assert.deepEqual((await routes(id)).map((r) => r.port), [8080]);
    await refused(unexpose(w, accountId, id, 3000), 404, 'PREVIEW_NOT_FOUND');
    // Closing is not refused by a switch that is off.
    await db.user.update({ where: { id: accountId }, data: { preferences: { previewsEnabled: false } } });
    await unexpose(w, accountId, id, 8080);
    await openFor(w, id, []);
    await db.user.update({ where: { id: accountId }, data: { preferences: {} } });

    await expose(w, accountId, id, 8080);
    await db.managedSandboxRoute.updateMany({ where: { sandboxId: id }, data: { revokedAt: w.clock.now } });
    await refused(expose(w, accountId, id, 8080), 403, 'PREVIEW_REVOKED');
    await unexpose(w, accountId, id, 8080);
    await openFor(w, id, []);
    assert.equal((await viewOf(w, id))[0].state, 'REVOKED', 'the revoke is not taken off by taking the route away');
    await refused(expose(w, accountId, id, 8080), 403, 'PREVIEW_REVOKED');
  });

  await t.test('(8) a delete, an expiry and a recycle take the routes with the sandbox', async () => {
    const w = await world();
    const accountId = await w.account();
    const { id: deleted } = await w.running(accountId, null);
    await expose(w, accountId, deleted, 3000);
    await w.lifecycle.delete(accountId, deleted, 'OWNER');
    assert.equal((await w.row(deleted)).state, 'PURGED');
    assert.deepEqual(await routes(deleted), []);
    await refused(expose(w, accountId, deleted, 3000), 404, null);
    await w.sweepNow();
    assert.equal(policy(w, deleted), undefined);

    const { id: recycled } = await w.running(accountId, null);
    await expose(w, accountId, recycled, 3000);
    await stop(w, accountId, recycled);
    const { SandboxLifecycle } = await import('./sandbox-lifecycle.js');
    const atLimit = new SandboxLifecycle(db, w.kube, w.profile, { resolve: async () => { throw new Error('unused'); } }, { now: () => w.clock.now, keptLimit: 1, log: { log() {}, warn() {}, error() {} } });
    await atLimit.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null });
    assert.deepEqual([(await w.row(recycled)).purgeReason, await routes(recycled)], ['RECYCLED', []]);

    const other = await w.account();
    const { id: expired } = await w.running(other, null);
    await expose(w, other, expired, 3000);
    await stop(w, other, expired);
    assert.equal((await routes(expired)).length, 1, 'kept while the sandbox is');
    w.later(31 * DAY);
    await w.lifecycle.purgeExpired();
    assert.deepEqual([(await w.row(expired)).purgeReason, await routes(expired)], ['EXPIRED', []]);
  });

  await t.test("(9) idle: the owner's visit holds the sandbox up to its TTL, a public visitor's does not", async () => {
    const w = await world();
    const accountId = await w.account();
    const { id: visited, stopsAt } = await w.running(accountId, null, { ttlMinutes: 60 });
    const { id: publicOnly } = await w.running(accountId, null, { ttlMinutes: 60 });
    const at = (ms: number) => new Date(w.clock.now.getTime() + ms).toISOString();
    for (const id of [visited, publicOnly]) await expose(w, accountId, id, 3000);
    w.later(14 * MINUTE);
    w.supervisors.set(sandboxRunPodName(visited), { lastIngressAt: { owner: at(-MINUTE) } });
    w.supervisors.set(sandboxRunPodName(publicOnly), { lastIngressAt: { public: at(0) } });
    w.later(MINUTE);
    // Both have run 15 minutes with no command: only the owner's visit counts.
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: publicOnly, reason: 'IDLE' }]);
    assert.equal((await w.row(visited)).lastActiveAt?.toISOString(), at(-2 * MINUTE), "active at the owner's last byte, not now");
    // From that byte 15 minutes on, and not a minute more.
    w.later(12 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, []);
    // A visit that goes on, and a supervisor's clock ahead of ours: active now, and never later than now.
    w.supervisors.set(sandboxRunPodName(visited), { lastIngressAt: { owner: at(DAY) } });
    await w.sweepNow();
    assert.equal((await w.row(visited)).lastActiveAt?.toISOString(), w.clock.now.toISOString());
    while (w.clock.now.getTime() + 5 * MINUTE < stopsAt!.getTime()) {
      w.later(5 * MINUTE);
      assert.deepEqual((await w.sweepNow()).stopped, []);
    }
    assert.equal((await w.row(visited)).stopsAt?.getTime(), stopsAt!.getTime(), 'no visit moves its stop time');
    w.later(5 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: visited, reason: 'TTL' }]);
  });

  await t.test('(10) isolation is unchanged: sandbox-egress, the run Pod, and every policy the manager wrote', async () => {
    const w = await world();
    const accountId = await w.account();
    const { id } = await w.running(accountId, null);
    const pod = structuredClone(w.runPodOf(id));
    const egress = structuredClone(w.cluster.object<NetworkPolicy>('networkpolicies', 'sandbox-egress'));
    const from = w.cluster.calls.length;
    await expose(w, accountId, id, 3000);
    assert.deepEqual(w.runPodOf(id), pod, 'the run Pod is not touched');
    await w.sweepNow();
    await stop(w, accountId, id);
    w.later(MINUTE);
    await wake(w, accountId, id);
    await openFor(w, id, [3000]);
    // The Pod a wake makes with a preview is the Pod it makes without one, but for what the cluster says of each.
    assert.deepEqual(w.runPodOf(id)!.spec, pod!.spec);
    const { uid: _uid, resourceVersion: _version, creationTimestamp: _created, ...meta } = pod!.metadata as unknown as Record<string, unknown>;
    const { uid: _uid2, resourceVersion: _version2, creationTimestamp: _created2, ...wokenMeta } = w.runPodOf(id)!.metadata as unknown as Record<string, unknown>;
    assert.deepEqual(wokenMeta, meta);
    await unexpose(w, accountId, id, 3000);
    await openFor(w, id, []);
    assert.deepEqual(w.cluster.object('networkpolicies', 'sandbox-egress'), egress, 'not written, not replaced');
    const written = w.cluster.calls.slice(from).filter((call) => 'kind' in call && call.kind === 'networkpolicies' && (call.op === 'create' || call.op === 'delete' || call.op === 'patch'));
    assert.ok(written.length > 0);
    assert.deepEqual([...new Set(written.map((call) => call.name))], [`expose-${id}`]);
  });

  await t.test('(11) expose with a supervised start command: live start, wake restart, single-command rule, start failures, and no command in logs', async () => {
    const w = await world();
    w.lifecycle.previews.startTimeoutMs = 40;
    w.lifecycle.previews.startPollMs = 10;
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const { id } = await w.running(accountId, null);

    const SECRET_A = 'preview-canary-secret-9f8e7d6c5b4a';
    const SECRET_B = 'preview-canary-secret-1a2b3c4d5e6f';
    const FAIL_SECRET = 'preview-canary-secret-fail-778899';
    const CMD_A = `TOKEN=${SECRET_A} node server.js --port 3000`;
    const CMD_B = `TOKEN=${SECRET_B} python3 -m http.server 3000`;
    const FAIL_CMD = `TOKEN=${FAIL_SECRET} ./broken-server --port 4000`;

    // Validation bounds on command and cwd.
    await refused(w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command: '   ' }), 400, 'PREVIEW_COMMAND_INVALID');
    await refused(w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command: 'node\0app.js' }), 400, 'PREVIEW_COMMAND_INVALID');
    await refused(w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command: 'x'.repeat(PREVIEW_COMMAND_MAX + 1) }), 400, 'PREVIEW_COMMAND_INVALID');
    await refused(w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command: CMD_A, cwd: 'relative/path' }), 400, 'PREVIEW_CWD_INVALID');
    await refused(w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command: CMD_A, cwd: '/' + 'a'.repeat(PREVIEW_CWD_MAX) }), 400, 'PREVIEW_CWD_INVALID');
    await refused(w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, cwd: '/work/app' }), 400, 'PREVIEW_CWD_INVALID');
    assert.deepEqual(await routes(id), []);

    // Healthy start with explicit cwd: yields LIVE preview with command and cwd, passes image env over stdin.
    const started = await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command: CMD_A, cwd: '/work/app' });
    assert.deepEqual(started, {
      id: (await routes(id))[0].id,
      sandboxId: id,
      url: `https://${previewHost(id, 3000, 'preview.invalid')}`,
      port: 3000,
      visibility: 'owner',
      state: 'LIVE',
      publicUntil: null,
      pendingPublicApproval: false,
      command: CMD_A,
      cwd: '/work/app',
      failure: null,
    });
    await openFor(w, id, [3000]);
    const svc1 = w.forwarderOf(sandboxRunPodName(id)).service;
    assert.ok(svc1);
    assert.equal(svc1.port, 3000);
    assert.deepEqual([svc1.cwd, svc1.command.at(-2)], ['/', '/work/app'], 'the start script enters the directory');
    assert.deepEqual(svc1.env, POSTGRES.env);
    assert.equal(svc1.command.at(-1), CMD_A);

    // Re-expose same port without command (e.g. asking for public access) preserves saved command without restarting.
    w.lifecycle.previews.publicPreviews = async () => true;
    const visibilityAsked = await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId, port: 3000, visibility: 'public' });
    assert.deepEqual([visibilityAsked.state, visibilityAsked.command, visibilityAsked.cwd, visibilityAsked.pendingPublicApproval], ['LIVE', CMD_A, '/work/app', true]);
    assert.equal(w.forwarderOf(sandboxRunPodName(id)).service?.release, svc1.release, 'live app was not restarted');

    // Second expose on a different port WITH a command is refused 409 PREVIEW_COMMAND_CONFLICT; without command is allowed.
    await refused(
      w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 8080, command: 'node second.js' }),
      409,
      'PREVIEW_COMMAND_CONFLICT',
      /already supervises a preview command on port 3000/,
    );
    const plainSecond = await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 8080 });
    assert.deepEqual([plainSecond.state, plainSecond.command], ['LIVE', null]);
    await openFor(w, id, [3000, 8080]);

    // Re-expose same port WITH a new command (omitting cwd resets to default /work) replaces and restarts.
    const replaced = await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command: CMD_B });
    assert.deepEqual([replaced.state, replaced.command, replaced.cwd], ['LIVE', CMD_B, null]);
    const svc2 = w.forwarderOf(sandboxRunPodName(id)).service;
    assert.ok(svc2);
    assert.notEqual(svc2.release, svc1.release, 'reconfigured with a fresh release');
    assert.equal(svc2.cwd, '/');
    assert.match(svc2.command[2], /; mkdir -p \/work && cd \/work \|\| exit;/);
    assert.equal(svc2.command.at(-1), CMD_B);

    // Stop then wake restarts the saved command on the new run Pod and serves the same URL.
    const firstPodUid = w.runPodOf(id)!.metadata.uid;
    await stop(w, accountId, id);
    assert.deepEqual((await viewOf(w, id)).map((p) => [p.port, p.state, p.command]), [
      [3000, 'STOPPED', CMD_B],
      [8080, 'STOPPED', null],
    ]);
    w.later(MINUTE);
    await wake(w, accountId, id);
    assert.notEqual(w.runPodOf(id)!.metadata.uid, firstPodUid);
    await openFor(w, id, [3000, 8080]);
    const wokenSvc = w.forwarderOf(sandboxRunPodName(id)).service;
    assert.ok(wokenSvc, 'restarted on the woken run Pod');
    assert.equal(wokenSvc.command.at(-1), CMD_B);
    const wokenViews = await viewOf(w, id);
    assert.deepEqual(wokenViews.map((p) => [p.port, p.state, p.url]), [
      [3000, 'LIVE', started.url],
      [8080, 'LIVE', plainSecond.url],
    ]);

    // Unexpose stops the supervised service and frees the sandbox to supervise a command on another port.
    await unexpose(w, accountId, id, 3000);
    assert.equal(w.forwarderOf(sandboxRunPodName(id)).service, null);
    await openFor(w, id, [8080]);
    const movedPort = await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 4000, command: CMD_A });
    assert.deepEqual([movedPort.state, movedPort.port, movedPort.command], ['LIVE', 4000, CMD_A]);
    await openFor(w, id, [4000, 8080]);

    // Seeded sandbox: expose with command before RUNNING starts the command once seedEnded moves to RUNNING.
    const seeded = await w.lifecycle.create({ accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null, imageRef: 'postgres:17', seed: true });
    const preSeed = await w.lifecycle.previews.expose({ accountId, sandboxId: seeded.id, sessionId, port: 3000, command: CMD_A });
    assert.deepEqual([preSeed.state, preSeed.command], ['STARTING', CMD_A]);
    await w.drive(seeded.id, 'UNPACKING');
    await w.lifecycle.advance(seeded.id);
    w.cluster.stopPod(sandboxUnpackPodName(seeded.id), 0);
    await w.drive(seeded.id, 'SEEDING');
    await openFor(w, seeded.id, []);
    await w.lifecycle.seedEnded(accountId, seeded.id, null);
    await openFor(w, seeded.id, [3000]);
    assert.equal(w.forwarderOf(sandboxRunPodName(seeded.id)).service?.command.at(-1), CMD_A);

    // Command that fails to start (non-zero exit and timeout): reported 409 PREVIEW_START_FAILED, shown as FAILED, never LIVE.
    const { id: broken } = await w.running(accountId, null);
    const brokenPod = sandboxRunPodName(broken);
    w.supervisors.set(brokenPod, {
      previewStartFailure: { exitCode: 1, logs: `sh: 1: ${FAIL_CMD}: EADDRINUSE\nError: address in use` },
    });
    await refused(
      w.lifecycle.previews.expose({ accountId, sandboxId: broken, sessionId: null, port: 4000, command: FAIL_CMD }),
      409,
      'PREVIEW_START_FAILED',
      /exited with code 1 before listening: sh: 1: \[command\]: EADDRINUSE — Error: address in use/,
    );
    await openFor(w, broken, []);
    const [brokenView] = await viewOf(w, broken);
    assert.equal(brokenView.state, 'FAILED');
    assert.equal(brokenView.command, FAIL_CMD);
    assert.ok(brokenView.failure && !brokenView.failure.includes(FAIL_SECRET), 'command scrubbed from failure detail');

    // Timeout before listening is also reported 409 PREVIEW_START_FAILED and never shown as LIVE.
    w.supervisors.set(brokenPod, { previewStartFailure: { neverListens: true } });
    await refused(
      w.lifecycle.previews.expose({ accountId, sandboxId: broken, sessionId: null, port: 4000, command: FAIL_CMD }),
      409,
      'PREVIEW_START_FAILED',
      /did not listen on port 4000/,
    );
    await openFor(w, broken, []);
    assert.equal((await viewOf(w, broken))[0].state, 'FAILED');

    // Fixing the app and calling expose again recovers the preview from FAILED to LIVE.
    w.supervisors.delete(brokenPod);
    const recovered = await w.lifecycle.previews.expose({ accountId, sandboxId: broken, sessionId: null, port: 4000 });
    assert.deepEqual([recovered.state, recovered.failure, recovered.command], ['LIVE', null, FAIL_CMD]);
    await openFor(w, broken, [4000]);

    // Start failure on wake: wake completes, route is marked FAILED (not LIVE), policy is not opened, command is not logged.
    await stop(w, accountId, broken);
    w.supervisors.set(brokenPod, { previewStartFailure: { exitCode: 127, logs: `${FAIL_CMD}: not found` } });
    w.later(MINUTE);
    await wake(w, accountId, broken);
    await openFor(w, broken, []);
    const [wokenBroken] = await viewOf(w, broken);
    assert.equal(wokenBroken.state, 'FAILED');
    assert.match(wokenBroken.failure ?? '', /exited with code 127 before listening/);
    assert.ok(!wokenBroken.failure!.includes(FAIL_SECRET));

    // Secret-safety: no log line and no pods/exec command argv ever contains any preview start command or canary secret.
    for (const secret of [SECRET_A, SECRET_B, FAIL_SECRET, CMD_A, CMD_B, FAIL_CMD]) {
      for (const entry of w.logs) {
        assert.equal(entry.message.includes(secret), false, `log leaked command/secret: ${entry.message}`);
      }
      for (const exec of w.cluster.execs) {
        for (const arg of exec.command) {
          assert.equal(arg.includes(secret), false, `pods/exec argv leaked command/secret: ${arg}`);
        }
      }
    }
  });

  /** A start deadline no run of this spec reaches (its own limit is 15 minutes), for a start that ends when the test says so. */
  const PAST_THIS_SPEC = 60 * MINUTE;
  /** The app on `pod`, held `starting`, is healthy at the next status poll, and one started after it is too. */
  const letItListen = (w: SandboxWorld, pod: string) => {
    w.supervisors.set(pod, { ...w.supervisors.get(pod), previewStartPolls: 1 });
    w.forwarderOf(pod).pollsLeft = 1;
  };
  /**
   * The next app started on `pod` stays `starting` until the reconciles `make` returns, begun at its second status poll,
   * have ended: they are in the middle of the start however slow the host is. Answers the app's health when they ended.
   */
  const reconcileMidStart = (w: SandboxWorld, pod: string, make: () => Array<Promise<void>>): (() => Promise<string | undefined>) => {
    let during: Promise<string | undefined> | null = null;
    w.supervisors.set(pod, {
      previewStartPolls: Infinity,
      onServiceStatusPoll: (poll) => {
        if (poll !== 2 || during) return;
        during = Promise.all(make()).then(() => {
          const health = w.forwarderOf(pod).service?.health;
          letItListen(w, pod);
          return health;
        });
      },
    });
    return async () => during ?? assert.fail('the start was never polled twice');
  };

  await t.test('(12) slow startup concurrency: reconcile during expose, reconcile during wake restore, superseded command replacement, and non-blocking sweep', async () => {
    // (a) reconcile() during an expose (across a second apiserver process): the app is started once, and the preview ends LIVE.
    {
      const w = await world();
      const replica = await sandboxWorld(db, { previews: true, sameDeploymentAs: w });
      for (const { lifecycle } of [w, replica]) Object.assign(lifecycle.previews, { startTimeoutMs: PAST_THIS_SPEC, startPollMs: 20 });
      const accountId = await w.account();
      const { id } = await w.running(accountId, null);
      const pod = sandboxRunPodName(id);
      const reconciled = reconcileMidStart(w, pod, () => [
        w.lifecycle.previews.reconcile(id, [3000]),
        replica.lifecycle.previews.reconcile(id, [3000]),
      ]);
      const preview = await w.lifecycle.previews.expose({
        accountId,
        sandboxId: id,
        sessionId: null,
        port: 3000,
        command: 'npx vite preview --host 127.0.0.1 --port 3000',
      });
      assert.equal(await reconciled(), 'starting', 'both reconciles ended while the app was still starting');
      await w.lifecycle.previews.waitForBackgroundStarts();
      await replica.lifecycle.previews.waitForBackgroundStarts();
      assert.equal(preview.state, 'LIVE');
      assert.equal(w.forwarderOf(pod).serviceStarts, 1, 'app started exactly once despite mid-start reconcile');
      await openFor(w, id, [3000]);
    }

    // (b) reconcile() during restore() after a wake (across a second apiserver process): started once, ends LIVE.
    {
      const w = await world();
      const replica = await sandboxWorld(db, { previews: true, sameDeploymentAs: w });
      for (const { lifecycle } of [w, replica]) Object.assign(lifecycle.previews, { startTimeoutMs: PAST_THIS_SPEC, startPollMs: 20 });
      const accountId = await w.account();
      const { id } = await w.running(accountId, null);
      const pod = sandboxRunPodName(id);
      const initial = await w.lifecycle.previews.expose({
        accountId,
        sandboxId: id,
        sessionId: null,
        port: 5173,
        command: 'npx vite --host 127.0.0.1 --port 5173',
      });
      assert.equal(initial.state, 'LIVE');
      await stop(w, accountId, id);
      w.later(MINUTE);

      const reconciled = reconcileMidStart(w, pod, () => [
        w.lifecycle.previews.reconcile(id, [5173]),
        replica.lifecycle.previews.reconcile(id, []),
      ]);
      await wake(w, accountId, id);
      assert.equal(await reconciled(), 'starting', 'both reconciles ended while the app was still starting');
      await w.lifecycle.previews.waitForBackgroundStarts();
      await replica.lifecycle.previews.waitForBackgroundStarts();
      assert.equal(w.forwarderOf(pod).serviceStarts, 1, 'woken app started exactly once despite mid-restore reconcile');
      await openFor(w, id, [5173]);
      const [wokenView] = await viewOf(w, id);
      assert.deepEqual([wokenView.state, wokenView.url], ['LIVE', initial.url]);
    }

    // (c) A start replaced by a newer command: the older caller neither stops the newer app nor marks it FAILED;
    //     and two concurrent expose calls with the same command share the single start.
    {
      const w = await world();
      w.lifecycle.previews.startTimeoutMs = PAST_THIS_SPEC;
      w.lifecycle.previews.startPollMs = 15;
      const accountId = await w.account();
      const { id } = await w.running(accountId, null);
      const pod = sandboxRunPodName(id);
      const exposeWith = (command: string) => w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command });

      // v1 never listens. At its second poll, a second caller replaces it with v2, which is healthy after 2 polls.
      let secondExpose!: ReturnType<typeof exposeWith>;
      const replaced = new Promise<void>((resolve) => {
        w.supervisors.set(pod, {
          previewStartPolls: Infinity,
          onServiceStatusPoll: (poll) => {
            if (poll !== 2) return;
            w.supervisors.set(pod, { previewStartPolls: 2 });
            secondExpose = exposeWith('node healthy-v2.js');
            resolve();
          },
        });
      });
      const firstExpose = exposeWith('node slow-never-listens-v1.js');

      await refused(firstExpose, 409, 'PREVIEW_EXPOSE_FAILED', /reconfigured by a newer expose request/);
      await replaced;
      // Both calls have ended, v1's own cleanup with them.
      const secondResult = await secondExpose;
      assert.deepEqual([secondResult.state, secondResult.command, secondResult.failure], ['LIVE', 'node healthy-v2.js', null]);
      assert.equal(w.forwarderOf(pod).service?.command.at(-1), 'node healthy-v2.js', 'newer service stays running');
      await openFor(w, id, [3000]);
      const [afterView] = await viewOf(w, id);
      assert.deepEqual([afterView.state, afterView.command, afterView.failure], ['LIVE', 'node healthy-v2.js', null]);

      // Two concurrent expose calls with the SAME command share one start (`serviceStarts` increments by 1, not 2).
      await unexpose(w, accountId, id, 3000);
      const startsBefore = w.forwarderOf(pod).serviceStarts;
      // The app listens once the second call has joined the first one's start, or has wrongly made one of its own.
      const previews = w.lifecycle.previews as unknown as { awaitJoinedStart: (...args: unknown[]) => Promise<unknown> };
      const join = previews.awaitJoinedStart.bind(previews);
      previews.awaitJoinedStart = (...args) => {
        letItListen(w, pod);
        return join(...args);
      };
      let sameB!: ReturnType<typeof exposeWith>;
      let configured = 0;
      w.supervisors.set(pod, {
        previewStartPolls: Infinity,
        onConfigureService: () => {
          configured += 1;
          if (configured > 1) letItListen(w, pod);
        },
        onServiceStatusPoll: (poll) => {
          if (poll === 2) sameB ??= exposeWith('node shared-v3.js');
        },
      });
      const sameA = await exposeWith('node shared-v3.js');
      assert.equal(sameA.state, 'LIVE');
      assert.equal((await sameB).state, 'LIVE');
      assert.equal(w.forwarderOf(pod).serviceStarts - startsBefore, 1, 'identical concurrent expose joins the in-flight start');
    }

    // (d) One slow preview start in SandboxSweep does not hold up the sweep of other sandboxes.
    {
      const w = await world();
      w.lifecycle.previews.startTimeoutMs = PAST_THIS_SPEC;
      w.lifecycle.previews.startPollMs = 50;
      const accountId = await w.account();
      const { id: slowSandbox } = await w.running(accountId, null, { ttlMinutes: 60 });
      const { id: idleSandbox } = await w.running(accountId, null, { ttlMinutes: 60 });
      // Insert an unopened command route on slowSandbox (e.g. restore failed transiently earlier, so sweep starts it).
      await db.managedSandboxRoute.create({
        data: {
          sandboxId: slowSandbox,
          port: 3000,
          host: previewHost(slowSandbox, 3000, 'preview.invalid'),
          startCommand: 'npx vite --port 3000',
        },
      });
      // Keep slowSandbox active (`commandsRunning: 1`), its preview starting until the sweep has returned.
      w.supervisors.set(sandboxRunPodName(slowSandbox), { commandsRunning: 1, previewStartPolls: Infinity });
      w.later(15 * MINUTE);

      const report = await w.sweepNow();
      assert.notEqual((await viewOf(w, slowSandbox))[0].state, 'LIVE', 'the sweep returned without waiting on the slow start');
      assert.deepEqual(report.stopped, [{ id: idleSandbox, reason: 'IDLE' }], 'other sandboxes were swept without delay');
      letItListen(w, sandboxRunPodName(slowSandbox));
      await w.lifecycle.previews.waitForBackgroundStarts();
      await openFor(w, slowSandbox, [3000]);
      assert.equal((await viewOf(w, slowSandbox))[0].state, 'LIVE');
    }
  });

  await t.test('(13) transaction-free supervisor execs: >5s configure-service replacement, infra-error claim release, and out-of-order configure-service', async () => {
    // (a) configure-service taking longer than 5 s while replacing a running app ends LIVE with one start of the new
    //     command, and another sandbox call of the same account completes meanwhile without waiting on the account lock.
    {
      const w = await world();
      const accountId = await w.account();
      const { id } = await w.running(accountId, null);
      const pod = sandboxRunPodName(id);

      const first = await w.lifecycle.previews.expose({
        accountId,
        sandboxId: id,
        sessionId: null,
        port: 3000,
        command: 'node sigterm-ignoring-v1.js',
      });
      assert.equal(first.state, 'LIVE');
      const startsBefore = w.forwarderOf(pod).serviceStarts;

      let enteredConfigure!: () => void;
      const configureStarted = new Promise<void>((resolve) => {
        enteredConfigure = resolve;
      });
      w.supervisors.set(pod, {
        configureDelayMs: 5_400,
        onConfigureService: () => {
          enteredConfigure();
        },
      });

      const replacePromise = w.lifecycle.previews.expose({
        accountId,
        sandboxId: id,
        sessionId: null,
        port: 3000,
        command: 'node replaced-v2.js',
      });

      await configureStarted;
      const siblingStart = Date.now();
      const sibling = await w.lifecycle.create({
        accountId,
        createdBySessionId: null,
        runsForSessionId: null,
        createdByRunnerId: null,
        imageRef: 'postgres:17',
        purpose: 'sibling create during >5s preview configure-service',
      });
      const siblingElapsedMs = Date.now() - siblingStart;
      assert.ok(sibling.id, 'sibling sandbox created');
      assert.ok(siblingElapsedMs < 2_000, `same-account sandbox call completed in ${siblingElapsedMs}ms (< 2000ms) while configure-service took >5s`);

      const replaced = await replacePromise;
      assert.deepEqual([replaced.state, replaced.command, replaced.failure], ['LIVE', 'node replaced-v2.js', null]);
      assert.equal(w.forwarderOf(pod).serviceStarts - startsBefore, 1, 'new command started exactly once');
      assert.equal(w.forwarderOf(pod).service?.command.at(-1), 'node replaced-v2.js');
      await openFor(w, id, [3000]);
    }

    // (b) After an infrastructure error, the start releases its own claim (and only its own), so an immediate expose
    //     of the same command starts it right away instead of joining a dead claim — for both new and existing routes.
    {
      const w = await world();
      w.lifecycle.previews.startTimeoutMs = 1_500;
      w.lifecycle.previews.startPollMs = 20;
      const accountId = await w.account();
      const { id } = await w.running(accountId, null);
      const pod = sandboxRunPodName(id);

      // Brand-new route hits a cluster policy infrastructure refusal (503), then immediate retry with the same command succeeds.
      const admission = w.cluster.policyAdmission;
      w.cluster.policyAdmission = async () => ({ allowed: false, message: 'transient webhook outage' });
      await refused(
        w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command: 'node app-retry.js' }),
        503,
        'PREVIEW_EXPOSE_FAILED',
      );
      w.cluster.policyAdmission = admission;
      const afterNewInfra = await w.lifecycle.previews.expose({
        accountId,
        sandboxId: id,
        sessionId: null,
        port: 3000,
        command: 'node app-retry.js',
      });
      assert.deepEqual([afterNewInfra.state, afterNewInfra.command], ['LIVE', 'node app-retry.js']);
      await openFor(w, id, [3000]);

      // Existing route (after stop + wake where restore hit a transient exec error, and on a re-expose infra error):
      // immediate expose of the SAME command starts fresh in milliseconds instead of joining a dead 75 s lease.
      await stop(w, accountId, id);
      w.later(MINUTE);
      let failNextExec = true;
      const realExec = w.kube.exec;
      w.kube.exec = async (targetPod, options) => {
        if (failNextExec && targetPod === pod && options.command[2] === 'configure-service') {
          failNextExec = false;
          throw new Error('apiserver-to-kubelet stream reset');
        }
        return realExec(targetPod, options);
      };
      await wake(w, accountId, id);
      const startsBeforeRetry = w.forwarderOf(pod).serviceStarts;
      const retryT0 = Date.now();
      const afterExistingInfra = await w.lifecycle.previews.expose({
        accountId,
        sandboxId: id,
        sessionId: null,
        port: 3000,
        command: 'node app-retry.js',
      });
      assert.ok(Date.now() - retryT0 < 1_000, 'immediate retry started right away without waiting on a dead claim');
      assert.deepEqual([afterExistingInfra.state, afterExistingInfra.command], ['LIVE', 'node app-retry.js']);
      assert.equal(w.forwarderOf(pod).serviceStarts - startsBeforeRetry, 1, 'retry started the command fresh');
      w.kube.exec = realExec;
      await openFor(w, id, [3000]);
    }

    // (c) An older caller's configure-service arriving after the newer one still ends with the newer command running and LIVE.
    {
      const w = await world();
      w.lifecycle.previews.startTimeoutMs = 1_500;
      w.lifecycle.previews.startPollMs = 20;
      const accountId = await w.account();
      const { id } = await w.running(accountId, null);
      const pod = sandboxRunPodName(id);

      let releaseOldConfigure!: () => void;
      let oldArrived!: () => void;
      const oldConfigurePaused = new Promise<void>((resolve) => {
        oldArrived = resolve;
      });
      const allowOldToProceed = new Promise<void>((resolve) => {
        releaseOldConfigure = resolve;
      });

      w.supervisors.set(pod, {
        previewStartPolls: 2,
        onConfigureService: async ({ command }) => {
          if (command === 'node stale-v1.js') {
            oldArrived();
            await allowOldToProceed;
          }
        },
      });

      const olderExpose = w.lifecycle.previews.expose({
        accountId,
        sandboxId: id,
        sessionId: null,
        port: 3000,
        command: 'node stale-v1.js',
      });
      await oldConfigurePaused;

      // Newer expose commits its claim, runs configure-service FIRST, and becomes LIVE before older configure-service lands.
      const newerExpose = await w.lifecycle.previews.expose({
        accountId,
        sandboxId: id,
        sessionId: null,
        port: 3000,
        command: 'node winning-v2.js',
      });
      assert.deepEqual([newerExpose.state, newerExpose.command], ['LIVE', 'node winning-v2.js']);

      // Now let the older caller's delayed configure-service arrive at the supervisor after the newer one finished.
      releaseOldConfigure();
      await refused(olderExpose, 409, 'PREVIEW_EXPOSE_FAILED', /reconfigured by a newer expose request/);

      assert.equal(w.forwarderOf(pod).service?.command.at(-1), 'node winning-v2.js', 'newer command stays running');
      await openFor(w, id, [3000]);
      const [finalView] = await viewOf(w, id);
      assert.deepEqual([finalView.state, finalView.command, finalView.failure], ['LIVE', 'node winning-v2.js', null]);

      // Pre-`preview-app-v1` base image (`ctl status` omits `service.release`, `unexpose --release` exits 2):
      // single-start DB leasing and safe `ctl unexpose` fallback still work for both failing and healthy starts.
      const { id: legacyId } = await w.running(accountId, null);
      const legacyPod = sandboxRunPodName(legacyId);
      w.supervisors.set(legacyPod, { legacyPreviewSupervisor: true, previewStartFailure: { exitCode: 1, logs: 'bad port' } });
      await refused(
        w.lifecycle.previews.expose({ accountId, sandboxId: legacyId, sessionId: null, port: 4000, command: 'node legacy-bad.js' }),
        409,
        'PREVIEW_START_FAILED',
      );
      await openFor(w, legacyId, []);
      w.supervisors.set(legacyPod, { legacyPreviewSupervisor: true, previewStartPolls: 2 });
      const legacyLive = await w.lifecycle.previews.expose({
        accountId,
        sandboxId: legacyId,
        sessionId: null,
        port: 4000,
        command: 'node legacy-ok.js',
      });
      assert.deepEqual([legacyLive.state, legacyLive.command], ['LIVE', 'node legacy-ok.js']);
      await openFor(w, legacyId, [4000]);
    }
  });

  await t.test("(14) an administrator's revoke during a new route's first start holds, however that start ends", async () => {
    const w = await world();
    const accountId = await w.account();
    const realExec = w.kube.exec;
    const admission = w.cluster.policyAdmission;
    const revoke = (id: string) => db.managedSandboxRoute.updateMany({ where: { sandboxId: id }, data: { revokedAt: w.clock.now, pendingPublicApproval: false } });
    for (const [ends, command, arrange] of [
      ['the exec to its supervisor breaks', 'node app.js', (id: string) => {
        w.kube.exec = async (pod, options) => {
          if (options.command[2] !== 'configure-service') return realExec(pod, options);
          await revoke(id);
          throw new Error('apiserver-to-kubelet stream reset');
        };
      }],
      ['the app is up, and the key comes too late', 'node app.js', (id: string) => {
        w.cluster.policyAdmission = async (...args) => {
          await revoke(id);
          return admission!(...args);
        };
      }],
      ['a route without a command', undefined, (id: string) => {
        w.cluster.policyAdmission = async (...args) => {
          await revoke(id);
          return admission!(...args);
        };
      }],
    ] as const) {
      const { id } = await w.running(accountId, null);
      arrange(id);
      await assert.rejects(w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command }), ends);
      w.kube.exec = realExec;
      w.cluster.policyAdmission = admission;
      assert.deepEqual((await viewOf(w, id)).map((v) => v.state), ['REVOKED'], `${ends}: the revoked route stays`);
      await refused(w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 3000, command }), 403, 'PREVIEW_REVOKED');
      await w.sweepNow();
      await openFor(w, id, []);
      assert.equal(w.forwarderOf(sandboxRunPodName(id)).service ?? null, null, `${ends}: its app does not run`);
      // Nor does a wake start it.
      await stop(w, accountId, id);
      w.later(MINUTE);
      await wake(w, accountId, id);
      await openFor(w, id, []);
      assert.equal(w.forwarderOf(sandboxRunPodName(id)).service ?? null, null, `${ends}: nor after a wake`);
      await stop(w, accountId, id);
    }
  });

  await t.test('(15) live-edit preview ordering: wait for files, mount report, server crash recovery, 3-minute limit, refusals, other mount guard, restarts, Try again, no capability, and row/list fields', async () => {
    const w = await world();
    w.lifecycle.previews.startTimeoutMs = 60;
    w.lifecycle.previews.startPollMs = 10;
    const runtime = { enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep } as unknown as SandboxRuntime;
    const control = new SandboxControl(db as unknown as PrismaService, runtime);

    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const { assignedRunnerId } = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { assignedRunnerId: true } });
    const runnerId = assignedRunnerId!;
    await db.runner.update({ where: { id: runnerId }, data: { capabilities: [PREVIEW_MOUNT_V1] } });
    const mr = await db.managedRunner.create({
      data: {
        ownerId: accountId,
        runnerId,
        clusterKey: w.profile.clusterKey,
        namespace: w.profile.kubernetes.namespace,
        pvcName: `mr-data-${runnerId}`,
        desiredState: 'RUNNING',
        managementState: 'READY',
        generation: 1,
        podUid: randomUUID(),
      },
    });

    const mountCounter = () => randomUUID().replace(/-/g, '');
    const attachStandingMount = async (sandboxId: string, opts: { waitSince?: string; filesForMs?: number; crashBeforeStart?: boolean } = {}) => {
      const mId = mountCounter();
      const at = await takeMount(db, { accountId, sandboxId, sessionId, mountId: mId, mode: 'READ_ONLY' }, w.clock.now);
      const pod = sandboxRunPodName(sandboxId);
      w.supervisors.set(pod, { ...(w.supervisors.get(pod) ?? {}), mounts: [{ id: mId, state: 'live' }] });
      const heard = await reportMount(
        db,
        at,
        { unwatched: 0, standing: true, filesForMs: opts.filesForMs ?? 5, ...(opts.waitSince ? { waitSince: opts.waitSince } : {}) },
        runnerId,
        w.clock.now,
        w.lifecycle.previewMounts.on,
      );
      assert.equal(heard, 'heard');
      if (!opts.crashBeforeStart) {
        await w.lifecycle.previewMountReported(sandboxId);
        await w.lifecycle.previews.waitForBackgroundStarts();
      }
      return { mId, at };
    };

    // 1. Agent mounts standing read-only and exposes `/mnt/worktree/app`: starts once, wish is CONNECTED.
    const { id } = await w.running(accountId, sessionId);
    const pod = sandboxRunPodName(id);
    const firstMount = await attachStandingMount(id);
    const initial = await w.lifecycle.previews.expose({
      accountId,
      sandboxId: id,
      sessionId,
      fromRunner: true,
      port: 5173,
      command: 'npx vite --host 127.0.0.1 --port 5173',
      cwd: '/mnt/worktree/app',
    });
    assert.deepEqual([initial.state, initial.filesStep, initial.filesReason], ['LIVE', undefined, undefined]);
    assert.equal(w.forwarderOf(pod).serviceStarts, 1);

    // 2. Stop with sleeping managed runner: session row and sandbox_list report `runnerSleeping: true`;
    //    on wake, start waits for the files (runner waking -> waiting capacity -> connecting files) and runs once mount reports in.
    await stop(w, accountId, id);
    await w.sweepNow();
    await db.managedRunner.update({ where: { id: mr.id }, data: { desiredState: 'SLEEPING', managementState: 'SLEEPING' } });
    const [stoppedSessionRow] = await control.list({ accountId, runnerId: null }, accountId, sessionId);
    assert.equal(stoppedSessionRow.previews?.[0].state, 'STOPPED');
    assert.equal(stoppedSessionRow.previews?.[0].runnerSleeping, true, 'session row reports sleeping runner');
    const runnerPage = await control.listPage({ accountId, runnerId }, accountId, {});
    assert.equal(runnerPage.items.find((i) => i.id === id)?.previews?.[0].runnerSleeping, true, 'sandbox_list reports sleeping runner');

    w.later(MINUTE);
    await wake(w, accountId, id);
    assert.equal(w.forwarderOf(pod).serviceStarts, 0, 'start held back while WAITING for files');
    await openFor(w, id, []);

    await db.managedRunner.update({ where: { id: mr.id }, data: { desiredState: 'RUNNING', managementState: 'STARTING' } });
    assert.equal((await viewOf(w, id))[0].filesStep, 'WAKING_RUNNER');
    await db.managedRunner.update({ where: { id: mr.id }, data: { managementState: 'WAITING_CAPACITY' } });
    assert.equal((await viewOf(w, id))[0].filesStep, 'RUNNER_WAITING_CAPACITY');
    await db.managedRunner.update({ where: { id: mr.id }, data: { managementState: 'READY' } });
    assert.equal((await viewOf(w, id))[0].filesStep, 'CONNECTING_FILES');
    await w.sweepNow();
    assert.equal(w.forwarderOf(pod).serviceStarts, 0, 'sweep also waits within the 3-minute window');

    const waitSince1 = (await w.row(id)).keptMountSince!.toISOString();
    const secondMount = await attachStandingMount(id, { waitSince: waitSince1 });
    assert.equal(w.forwarderOf(pod).serviceStarts, 1, 'app started once mount reported in');
    await openFor(w, id, [5173]);
    assert.deepEqual([(await viewOf(w, id))[0].state, (await viewOf(w, id))[0].filesStep], ['LIVE', undefined]);
    assert.equal(firstMount.mId !== secondMount.mId, true);

    // 3. Reconnect of the same mount restarts nothing; a new mount restarts the app once.
    await reportMount(db, secondMount.at, { unwatched: 1, standing: true, filesForMs: 1_000 }, runnerId, w.clock.now, true);
    await w.lifecycle.previewMountReported(id);
    await w.lifecycle.previews.waitForBackgroundStarts();
    assert.equal(w.forwarderOf(pod).serviceStarts, 1, 'reconnect of the same mount restarts nothing');

    await endMount(db, secondMount.at.execId, 'LOST', 'connection dropped', w.clock.now);
    w.supervisors.set(pod, { mounts: [] });
    assert.deepEqual([(await viewOf(w, id))[0].state, (await viewOf(w, id))[0].filesStep], ['LIVE', 'RECONNECTING_FILES']);
    w.later(1_000);
    const waitSince2 = (await w.row(id)).keptMountSince!.toISOString();
    const thirdMount = await attachStandingMount(id, { waitSince: waitSince2, filesForMs: 5 });
    assert.equal(w.forwarderOf(pod).serviceStarts, 2, 'new mount restarted the app once');

    // 4. Server dies between reportMount's transaction and startReady: route is Starting + CONNECTED, and next sweep starts it.
    await endMount(db, thirdMount.at.execId, 'LOST', 'runner restarted', w.clock.now);
    w.supervisors.set(pod, { mounts: [] });
    w.later(1_000);
    const waitSince3 = (await w.row(id)).keptMountSince!.toISOString();
    const crashMount = await attachStandingMount(id, { waitSince: waitSince3, filesForMs: 5, crashBeforeStart: true });
    assert.equal((await w.row(id)).keptMountState, 'CONNECTED');
    assert.equal((await viewOf(w, id))[0].state, 'STARTING', 'set to Starting in the report transaction');
    assert.equal(w.forwarderOf(pod).serviceStarts, 2, 'died before starting');
    await w.sweepNow();
    await w.lifecycle.previews.waitForBackgroundStarts();
    assert.equal(w.forwarderOf(pod).serviceStarts, 3, 'next sweep started the app');
    await openFor(w, id, [5173]);

    // 5. An app already up is left alone when a wait goes overdue (and on a refusal), and a late runner still connects and restarts once.
    await endMount(db, crashMount.at.execId, 'LOST', 'runner went offline', w.clock.now);
    w.supervisors.set(pod, { mounts: [] });
    w.later(PREVIEW_MOUNT_WAIT_MS + 1_000);
    await w.sweepNow();
    await w.lifecycle.previews.waitForBackgroundStarts();
    assert.equal(w.forwarderOf(pod).serviceStarts, 3, 'already-up app is left alone when wait is overdue');
    assert.deepEqual([(await viewOf(w, id))[0].state, (await viewOf(w, id))[0].filesReason], ['LIVE', 'RUNNER_NO_ANSWER']);
    await db.managedRunner.update({ where: { id: mr.id }, data: { managementState: 'WAITING_CAPACITY' } });
    assert.equal((await viewOf(w, id))[0].filesReason, 'RUNNER_NO_CAPACITY');
    await db.managedRunner.update({ where: { id: mr.id }, data: { managementState: 'READY' } });

    const lateWait = (await w.row(id)).keptMountSince!.toISOString();
    w.later(1_000);
    const lateMount = await attachStandingMount(id, { waitSince: lateWait, filesForMs: 5 });
    assert.equal(w.forwarderOf(pod).serviceStarts, 4, 'late runner still connects and restarts once');
    assert.deepEqual([(await viewOf(w, id))[0].state, (await viewOf(w, id))[0].filesReason], ['LIVE', undefined]);
    await endMount(db, lateMount.at.execId, 'EXITED', null, w.clock.now);

    // 6. Files present before the app's latest start: per-command mount up first, agent exposes, then mount reports standing -> no restart.
    await unmountAsked(db, accountId, id);
    w.supervisors.set(pod, { mounts: [] });
    const preMountId = mountCounter();
    const preAt = await takeMount(db, { accountId, sandboxId: id, sessionId, mountId: preMountId, mode: 'READ_ONLY' }, w.clock.now);
    w.supervisors.set(pod, { mounts: [{ id: preMountId, state: 'live' }] });
    w.later(2_000);
    await w.lifecycle.previews.expose({
      accountId,
      sandboxId: id,
      sessionId,
      fromRunner: true,
      port: 5173,
      command: 'npx vite --host 127.0.0.1 --port 5173',
      cwd: '/mnt/worktree/app',
    });
    assert.equal(w.forwarderOf(pod).serviceStarts, 5);
    w.later(1_000);
    // Files have been there for 3_000 ms (1_000 ms before the expose start at +2_000 ms).
    await reportMount(db, preAt, { unwatched: 0, standing: true, filesForMs: 3_000 }, runnerId, w.clock.now, true);
    await w.lifecycle.previewMountReported(id);
    await w.lifecycle.previews.waitForBackgroundStarts();
    assert.equal((await w.row(id)).keptMountState, 'CONNECTED');
    assert.equal(w.forwarderOf(pod).serviceStarts, 5, 'files present before latest start restart nothing');

    // 7. Unstarted app starts after 3 minutes (counted from runStartedAt when later than keptMountSince), and on a refusal.
    await stop(w, accountId, id);
    w.later(MINUTE);
    await w.lifecycle.wake({ accountId, sandboxId: id, runsForSessionId: null });
    // Delay 2 minutes before the sandbox reaches RUNNING so runStartedAt is 2 minutes after keptMountSince.
    w.later(2 * MINUTE);
    await w.drive(id, 'RUNNING');
    w.later(2 * MINUTE); // 4 min after keptMountSince, but only 2 min after runStartedAt!
    await w.sweepNow();
    assert.equal(w.forwarderOf(pod).serviceStarts, 0, 'not overdue yet at runStartedAt + 2 min');
    w.later(MINUTE); // now 3 min after runStartedAt!
    await w.sweepNow();
    await w.lifecycle.previews.waitForBackgroundStarts();
    assert.equal(w.forwarderOf(pod).serviceStarts, 1, 'unstarted app starts without files 3 minutes after sandbox ran');
    assert.equal((await viewOf(w, id))[0].filesReason, 'RUNNER_NO_ANSWER');

    // Refusal starts an unstarted app immediately (and records CHECKOUT_GONE).
    await stop(w, accountId, id);
    w.later(MINUTE);
    await wake(w, accountId, id);
    assert.equal(w.forwarderOf(pod).serviceStarts, 0, 'waiting after wake');
    const refusalWait = (await w.row(id)).keptMountSince!.toISOString();
    w.supervisors.set(pod, { previewStartFailure: { exitCode: 1, logs: 'missing /mnt/worktree/app' } });
    const ended = await takePreviewMountRefusals(db, { id: runnerId, ownerId: accountId }, [
      { sandboxId: id, waitSince: refusalWait, reason: 'CHECKOUT_GONE' },
    ]);
    assert.equal(ended.length, 1);
    await w.lifecycle.previews.startReady(id, { awaitStarts: true });
    assert.equal(w.forwarderOf(pod).serviceStarts, 1, 'unstarted app tried starting as soon as runner refused');
    const [refusedView] = await viewOf(w, id);
    assert.deepEqual([refusedView.state, refusedView.filesReason], ['FAILED', 'CHECKOUT_GONE']);
    assert.equal(refusedView.failure, null, 'only the files are named, not what the app said without them');
    w.supervisors.delete(pod);

    // 8. Try again: two presses when files are not connected answer at once, share one wait, and give one start.
    const [press1, press2] = await Promise.all([
      w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 5173 }),
      w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 5173 }),
    ]);
    assert.equal(press1.state, 'STARTING');
    assert.equal(press2.state, 'STARTING');
    assert.equal(w.forwarderOf(pod).serviceStarts, 1, 'Try again answers at once without starting before files');
    const afterPresses = await w.row(id);
    assert.equal(afterPresses.keptMountState, 'WAITING');
    assert.notEqual(afterPresses.keptMountSince!.toISOString(), refusalWait, 'first press began a new wait');
    w.later(500);
    const press3 = await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 5173 });
    assert.equal(press3.state, 'STARTING');
    assert.equal((await w.row(id)).keptMountSince!.getTime(), afterPresses.keptMountSince!.getTime(), 'second press joined the wait that just begun');
    const tryAgainMount = await attachStandingMount(id, { waitSince: afterPresses.keptMountSince!.toISOString() });
    assert.equal(w.forwarderOf(pod).serviceStarts, 2, 'two presses give one start');
    assert.equal((await viewOf(w, id))[0].state, 'LIVE');
    await endMount(db, tryAgainMount.at.execId, 'EXITED', null, w.clock.now);

    // 9. Another mount is live: blocks refusal start, overdue start, and owner Try again; agent's own sandbox_expose and no-wish previews stay as today.
    await stop(w, accountId, id);
    w.later(MINUTE);
    await wake(w, accountId, id);
    const otherSession = await w.session(accountId);
    const otherMountId = mountCounter();
    const otherAt = await takeMount(db, { accountId, sandboxId: id, sessionId: otherSession, mountId: otherMountId, mode: 'READ_ONLY' }, w.clock.now);
    w.supervisors.set(pod, { mounts: [{ id: otherMountId, state: 'live' }] });
    const otherWait = (await w.row(id)).keptMountSince!.toISOString();
    await takePreviewMountRefusals(db, { id: runnerId, ownerId: accountId }, [
      { sandboxId: id, waitSince: otherWait, reason: 'OTHER_MOUNT' },
    ]);
    await w.lifecycle.previews.startReady(id, { awaitStarts: true });
    w.later(PREVIEW_MOUNT_WAIT_MS + 1_000);
    await w.sweepNow();
    await w.lifecycle.previews.waitForBackgroundStarts();
    assert.equal(w.forwarderOf(pod).serviceStarts, 0, 'app is NOT started while another mount is live');
    assert.deepEqual([(await viewOf(w, id))[0].state, (await viewOf(w, id))[0].filesReason, (await viewOf(w, id))[0].failure], ['FAILED', 'OTHER_MOUNT', null]);

    // Owner's Try again also does not start on the other mount: starts a new wait, then on refusal stays held back.
    const tryOnOther = await w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 5173 });
    assert.equal(tryOnOther.state, 'STARTING');
    assert.equal(w.forwarderOf(pod).serviceStarts, 0);
    await takePreviewMountRefusals(db, { id: runnerId, ownerId: accountId }, [
      { sandboxId: id, waitSince: (await w.row(id)).keptMountSince!.toISOString(), reason: 'OTHER_MOUNT' },
    ]);
    await w.lifecycle.previews.startReady(id, { awaitStarts: true });
    assert.equal(w.forwarderOf(pod).serviceStarts, 0);

    // Agent's own sandbox_expose stays as today even with another mount live.
    const agentExposed = await w.lifecycle.previews.expose({
      accountId,
      sandboxId: id,
      sessionId,
      fromRunner: true,
      port: 5173,
      command: 'npx vite --host 127.0.0.1 --port 5173',
      cwd: '/mnt/worktree/app',
    });
    assert.equal(agentExposed.state, 'LIVE');
    assert.equal(w.forwarderOf(pod).serviceStarts, 1);
    await endMount(db, otherAt.execId, 'EXITED', null, w.clock.now);
    w.supervisors.set(pod, { mounts: [] });

    // 10. Without the capability (`preview-mount/v1` removed, as on a rolled-back runner), nothing waits.
    await db.runner.update({ where: { id: runnerId }, data: { capabilities: [] } });
    await stop(w, accountId, id);
    w.later(MINUTE);
    await wake(w, accountId, id);
    assert.equal((await w.row(id)).keptMountState, 'WAITING', 'wish stays on the row');
    assert.equal(w.forwarderOf(pod).serviceStarts, 1, 'without the capability, start runs immediately on wake');
    assert.deepEqual([(await viewOf(w, id))[0].state, (await viewOf(w, id))[0].filesReason], ['LIVE', 'ASK_AGENT']);
  });

  await t.test('(16) a slow start goes on while its app is up, for up to 180 s, with one claim and one process', async (t16) => {
    // The start's limits are read from `Date.now()`; the claim's from the world's clock. Each is moved by hand.
    const realNow = Date.now;
    let ahead = 0;
    Date.now = () => realNow() + ahead;
    t16.after(() => {
      Date.now = realNow;
    });
    /** `ahead` moves on by `steps[n]` seconds at status poll `n`; `then` runs at the poll after the last one. */
    const slowly = (w: SandboxWorld, pod: string, steps: Record<number, number>, then: () => void) => {
      const last = Math.max(...Object.keys(steps).map(Number));
      w.supervisors.set(pod, {
        ...w.supervisors.get(pod),
        previewStartPolls: Infinity,
        onServiceStatusPoll: (poll) => {
          ahead += (steps[poll] ?? 0) * 1_000;
          if (poll === last + 1) then();
        },
      });
    };
    const exits = (w: SandboxWorld, pod: string, code: number) => {
      Object.assign(w.forwarderOf(pod).service!, { state: 'backoff', health: 'unhealthy', consecutiveFailures: 1, lastExit: { code } });
    };
    const w = await world();
    const replica = await sandboxWorld(db, { previews: true, sameDeploymentAs: w });
    for (const { lifecycle } of [w, replica]) lifecycle.previews.startPollMs = 10;
    const accountId = await w.account();
    const { id } = await w.running(accountId, null);
    const pod = sandboxRunPodName(id);
    const start = (command: string) => w.lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 5173, command });

    await t16.test('an app that listens after 170 s becomes live', async () => {
      slowly(w, pod, { 2: 50, 4: 60, 6: 60 }, () => letItListen(w, pod));
      assert.equal((await start('node slow.js')).state, 'LIVE');
      await openFor(w, id, [5173]);
    });

    await t16.test('an app that exits fails then, whether at once or after 100 s', async () => {
      const from = ahead;
      w.supervisors.set(pod, { previewStartFailure: { exitCode: 1, logs: 'no config' } });
      const began = realNow();
      await refused(start('node broken.js'), 409, 'PREVIEW_START_FAILED', /^The preview app on port 5173 exited with code 1 before listening: no config$/);
      assert.ok(realNow() - began < 10_000, 'no wait for the limit');
      w.supervisors.delete(pod);
      slowly(w, pod, { 2: 100 }, () => exits(w, pod, 1));
      await refused(start('node breaks-late.js'), 409, 'PREVIEW_START_FAILED', /exited with code 1 before listening/);
      assert.equal(ahead - from, 100_000, 'not past the limit');
      assert.equal((await viewOf(w, id))[0].state, 'FAILED');
    });

    await t16.test('an app that never listens fails at 180 s, with no line of an earlier start', async () => {
      w.supervisors.set(pod, { previewLogs: 'ready in 900 ms\npage reload src/marker.js' });
      assert.equal((await start('node app.js')).state, 'LIVE');
      await stop(w, accountId, id);
      w.later(MINUTE);
      w.supervisors.set(pod, {});
      let reached170 = false;
      slowly(w, pod, { 2: 170, 4: 11 }, () => undefined);
      const { onServiceStatusPoll } = w.supervisors.get(pod)!;
      w.supervisors.get(pod)!.onServiceStatusPoll = (poll, release) => {
        reached170 ||= poll === 4;
        onServiceStatusPoll!(poll, release);
      };
      await wake(w, accountId, id);
      assert.ok(reached170, 'still starting after 170 s');
      const [silent] = await viewOf(w, id);
      assert.deepEqual([silent.state, silent.failure], ['FAILED', 'The preview app did not listen on port 5173 within 180s.']);
      // Its own lines are quoted.
      w.supervisors.set(pod, { previewStartFailure: { neverListens: true, logs: 'resolving\nbundling' } });
      w.lifecycle.previews.startTimeoutMs = 1_000;
      await refused(start('node app.js'), 409, 'PREVIEW_START_FAILED', /did not listen on port 5173 within 1s: resolving — bundling$/);
      w.lifecycle.previews.startTimeoutMs = replica.lifecycle.previews.startTimeoutMs;
      w.supervisors.delete(pod);
    });

    await t16.test('a long start: its caller is answered Starting, and more presses, sweeps and another server start nothing', async () => {
      for (const { lifecycle } of [w, replica]) Object.assign(lifecycle.previews, { exposeAnswerMs: 150, startRenewMs: 10 });
      const startsBefore = w.forwarderOf(pod).serviceStarts;
      slowly(w, pod, { 2: 50 }, () => undefined);
      const asked = await start('node long.js');
      assert.deepEqual([asked.state, asked.failure], ['STARTING', null], 'answered while its app still starts');
      const route = async () => (await routes(id))[0];
      const claim = (await route()).startClaimId;
      for (let minute = 1; minute <= 3; minute += 1) {
        w.later(MINUTE);
        // The holder's next poll moves the claim's end on from the clock's new time.
        while ((await route()).startClaimUntil!.getTime() < w.clock.now.getTime() + MINUTE) await new Promise((resolve) => setTimeout(resolve, 10));
        await replica.lifecycle.previews.reconcile(id, [5173]);
        await w.lifecycle.previews.reconcile(id, [5173]);
        const presses = await Promise.all([w, replica].map(({ lifecycle }) => lifecycle.previews.expose({ accountId, sandboxId: id, sessionId: null, port: 5173 })));
        assert.deepEqual(presses.map((p) => p.state), ['STARTING', 'STARTING'], `pressed again in minute ${minute}`);
        assert.equal((await route()).startClaimId, claim, 'the same claim');
      }
      assert.equal(w.forwarderOf(pod).serviceStarts - startsBefore, 1, 'one app process');
      letItListen(w, pod);
      await w.lifecycle.previews.waitForBackgroundStarts();
      await replica.lifecycle.previews.waitForBackgroundStarts();
      assert.equal((await viewOf(w, id))[0].state, 'LIVE');
      assert.equal(w.forwarderOf(pod).serviceStarts - startsBefore, 1);
      await openFor(w, id, [5173]);
    });

    await t16.test('a wake does not wait for a long start either, and one that then fails says so on its row', async () => {
      await stop(w, accountId, id);
      w.later(MINUTE);
      slowly(w, pod, { 2: 50 }, () => undefined);
      await wake(w, accountId, id);
      assert.equal((await viewOf(w, id))[0].state, 'STARTING');
      exits(w, pod, 7);
      await w.lifecycle.previews.waitForBackgroundStarts();
      const [failed] = await viewOf(w, id);
      assert.deepEqual([failed.state, failed.failure], ['FAILED', 'The preview app on port 5173 exited with code 7 before listening.']);
      assert.equal(w.forwarderOf(pod).serviceStarts, 1);
    });

    await t16.test('files unmounted during the start: the failure names them and nothing else', async () => {
      const sessionId = await w.session(accountId);
      const { id: mounted } = await w.running(accountId, sessionId);
      const mountedPod = sandboxRunPodName(mounted);
      const { execId } = await takeMount(db, { accountId, sandboxId: mounted, sessionId, mountId: randomUUID().replace(/-/g, ''), mode: 'READ_ONLY' }, w.clock.now);
      w.lifecycle.previews.exposeAnswerMs = MINUTE;
      let unmounted: Promise<unknown> | null = null;
      w.supervisors.set(mountedPod, {
        previewStartPolls: Infinity,
        previewLogs: "orbit-preview: 1: cd: can't cd to /mnt/worktree/app",
        onServiceStatusPoll: (poll) => {
          if (poll === 2) unmounted = endMount(db, execId, 'EXITED', null, w.clock.now).then(() => exits(w, mountedPod, 126));
        },
      });
      await refused(
        w.lifecycle.previews.expose({ accountId, sandboxId: mounted, sessionId, fromRunner: true, port: 5173, command: 'npx vite --port 5173', cwd: '/mnt/worktree/app' }),
        409, 'PREVIEW_START_FAILED', /^The preview app on port 5173 did not start: its files at \/mnt\/worktree are not connected to this sandbox\.$/,
      );
      await unmounted;
      const [view] = await viewOf(w, mounted);
      assert.deepEqual([view.state, view.filesReason, view.failure], ['FAILED', 'ASK_AGENT', null]);
    });
  });
});
