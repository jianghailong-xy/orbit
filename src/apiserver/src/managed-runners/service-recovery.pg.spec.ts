/**
 * How a hosted service comes back by itself and what its owner is told (docs/cloud-services-design.md §9.1, Recovery),
 * over a real PostgreSQL migrated from empty and a fake services namespace whose API server sends every Pod, exec and
 * policy through the real admission:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-recovery.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { ConfigService } from '@nestjs/config';
import type { ManagedService, ManagedServiceState } from '@prisma/client';
import { Client } from 'pg';

import { PREVIEW_COOKIE, signPreviewCookie } from '../preview/preview-auth';
import { PreviewService } from '../preview/preview.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster, type FakeKubeOp } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { asTheApiServerSendsIt, POSTGRES, sandboxWorld } from '../test-support/sandbox-world';
import { AdminController } from '../users/admin.controller';
import type { Pod } from './kube-client';
import { reviewServiceExecAdmission, reviewServiceExposePolicyAdmission, reviewServicePodAdmission } from './managed-runner-admission.controller';
import { serviceRunPodName } from './managed-service-pods';
import type { SandboxRuntime } from './sandbox-worker';
import type { ServiceBackups } from './service-backups';
import { ServiceAdminController } from './service-admin.controller';
import { ServiceControl } from './service-control';
import { ServiceLifecycle, type ServiceNotice } from './service-lifecycle';
import { ServiceSweep } from './service-sweep';

const URL = process.env.COORDINATOR_PG_URL;
const GATE = { enabled: true, problem: null };
const ADMIN = { ownerId: '00000000-0000-4000-8000-000000000001', actorId: '00000000-0000-4000-8000-000000000001', email: 'admin@example.invalid' };
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const EVERY_OP: FakeKubeOp[] = ['get', 'create', 'delete', 'patch', 'list', 'listVolumeAttachments', 'exec'];

type Supervisor = { health: 'healthy' | 'unhealthy'; healthDetail?: string; healthySince?: string };

async function serviceWorld(t: TestContext) {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  await verifyCoordinatorPgIdentity(sql);
  const previousKey = process.env.PROVIDER_SECRET_KEY;
  process.env.PROVIDER_SECRET_KEY = '33'.repeat(32);
  t.after(() => {
    if (previousKey === undefined) delete process.env.PROVIDER_SECRET_KEY;
    else process.env.PROVIDER_SECRET_KEY = previousKey;
  });

  const world = await sandboxWorld(db, { previews: true });
  const profile = { ...world.profile, services: testManagedRunnerProfile({ sandbox: true, services: true }).services! };
  const cluster = new FakeKubeCluster(profile.services.context.namespace);
  const kube = cluster.sandboxClient({ username: profile.services.context.username });
  cluster.admission = (req) => reviewServicePodAdmission(prisma, profile, GATE, asTheApiServerSendsIt(req));
  cluster.policyAdmission = (req) => reviewServiceExposePolicyAdmission(prisma, profile, GATE, req);
  const serviceKube = {
    ...kube,
    exec: async (pod: string, options: Parameters<typeof kube.exec>[1]) => {
      const review = await reviewServiceExecAdmission(prisma, profile, GATE, {
        uid: 'exec', operation: 'CONNECT', subResource: 'exec', namespace: kube.namespace, name: pod,
        userInfo: { username: profile.services.context.username },
        object: { ...options, stdout: true, stderr: true } as unknown as Pod,
      });
      assert.equal(review.allowed, true, JSON.stringify(review));
      return kube.exec(pod, options);
    },
  };

  /** What the process in every run Pod does: `ctl status` reports it, and configure-service answers healthy only with it. */
  const app: { current: Supervisor } = { current: { health: 'healthy' } };
  cluster.onExec = (exec) => {
    if (exec.closed) return;
    if (exec.command[2] === 'status') {
      exec.stdout(JSON.stringify({ state: 'confined', service: { configured: true, state: 'running', ...app.current } }));
      exec.exit(0);
      return;
    }
    if (!exec.stdinClosed) {
      setImmediate(() => cluster.onExec!(exec));
      return;
    }
    exec.stdout(JSON.stringify({ state: app.current.health === 'healthy' ? 'healthy' : 'starting', ingress: { pubKey: 'c'.repeat(64) } }));
    exec.exit(0);
  };

  const notices: (ServiceNotice & { accountId: string })[] = [];
  const lifecycleOf = (over: { enabled?: boolean } = {}) => new ServiceLifecycle(db, serviceKube, world.lifecycle.kube, profile.sandbox!, profile.environmentId, {
    resolve: async () => POSTGRES,
  }, {
    enabled: over.enabled ?? true, now: () => world.clock.now,
    notify: async (accountId, notice) => { notices.push({ accountId, ...notice }); },
  });
  const lifecycle = lifecycleOf();
  const sweep = new ServiceSweep(lifecycle);
  const runtime = { enabled: true, lifecycle: world.lifecycle } as SandboxRuntime;
  const preview = new PreviewService(prisma, new ConfigService(), runtime, GATE, undefined, lifecycle);
  preview.now = () => world.clock.now;
  const owner = await db.user.create({ data: { email: 'owner@example.invalid', name: 'Owner' } });
  const caller = { accountId: owner.id };

  let nodeUp = true;
  let nextIp = 10;
  const read = (id: string) => db.managedService.findUniqueOrThrow({ where: { id } });
  /** The kubelet: a new run Pod becomes ready with an address of its own, and an unpack Pod ends well. */
  const kubelet = async () => {
    if (!nodeUp) return;
    for (const pod of await cluster.client().pods.list().catch(() => [])) {
      const name = pod.metadata.name!;
      if (name.endsWith('-unpack') && pod.status?.phase === 'Running') cluster.stopPod(name);
      if (name.endsWith('-run') && !pod.status?.podIP) {
        cluster.mutate<Pod>('pods', name, (p) => {
          p.status = { phase: 'Running', podIP: `10.42.0.${nextIp++}`, conditions: [{ type: 'Ready', status: 'True' }] };
        });
      }
    }
  };
  const pass = async (ms = 5 * SECOND) => {
    world.clock.now = new Date(world.clock.now.getTime() + ms);
    await sweep.sweep();
    await kubelet();
  };
  const passFor = async (ms: number, each = 5 * SECOND, check?: () => Promise<void>) => {
    for (let at = 0; at < ms; at += each) {
      await pass(each);
      await check?.();
    }
  };
  const until = async (id: string, state: ManagedServiceState, most = 40): Promise<ManagedService> => {
    for (let i = 0; i < most && (await read(id)).state !== state; i++) await pass();
    const row = await read(id);
    assert.equal(row.state, state, `${row.failure} / ${row.healthDetail}`);
    return row;
  };
  const running = async (name: string, over: { requiredSecrets?: string[] } = {}) => {
    const made = await lifecycle.create(caller, { from: { image: 'postgres:17' }, command: 'serve', port: 8080, healthPath: '/health', name, ...over });
    for (const secret of over.requiredSecrets ?? []) {
      await lifecycle.secrets.putSecret({ serviceId: made.id, ownerId: owner.id, component: 'web', name: secret, plaintext: 'secret-value' });
    }
    return until(made.id, 'RUNNING');
  };
  const told = (id: string) => notices.filter((n) => n.serviceId === id).map((n) => n.kind);
  const said = (id: string) => notices.filter((n) => n.serviceId === id).map((n) => n.message);
  const cookieFor = async (id: string) => {
    const route = await db.managedSandboxRoute.findUniqueOrThrow({ where: { serviceId: id } });
    return {
      route, host: route.host,
      cookie: `${PREVIEW_COOKIE}=${signPreviewCookie(Buffer.from(profile.sandbox!.preview!.hmacKey, 'hex'), {
        v: 1, routeId: route.id, userId: owner.id, host: route.host, exp: Math.floor(world.clock.now.getTime() / 1000) + 30 * 24 * 3600,
      })}`,
    };
  };
  const authorize = async (id: string, cookie?: string) => {
    const own = await cookieFor(id);
    return preview.authorize({ host: own.host, cookie: cookie ?? own.cookie, method: 'GET', accept: '*/*' });
  };
  const targetIp = (answer: Awaited<ReturnType<typeof authorize>>): string => {
    assert.equal(answer.kind, 'ALLOW');
    return JSON.parse(Buffer.from((answer as { target: string }).target.split('.')[0], 'base64url').toString()).podIP;
  };
  const apiDown = () => { for (const op of EVERY_OP) cluster.inject({ op, mode: 'unreachable', times: Infinity }); };
  const drop = async (id: string) => { await lifecycle.delete(caller, id); };
  return {
    db, prisma, world, cluster, kube, app, notices, lifecycle, lifecycleOf, sweep, runtime, preview, owner, caller,
    read, pass, passFor, until, running, told, said, cookieFor, authorize, targetIp, apiDown, drop,
    node: (up: boolean) => { nodeUp = up; },
  };
}

test('a hosted service recovers by itself, and its owner hears of every spell and stop', { skip: !URL, timeout: 240_000 }, async (t) => {
  const w = await serviceWorld(t);
  const { db, read, pass, passFor, until, running, told, said, authorize, targetIp, cluster, app } = w;

  await t.test('a live release returns after an outage longer than 5 minutes, with no manual start', async () => {
    const live = await running('Outage');
    const before = targetIp(await authorize(live.id));

    // The Kubernetes API is gone for 7 minutes. The app still runs, and requests are still authorized.
    w.apiDown();
    await assert.rejects(w.kube.pods.get(serviceRunPodName(live.id)), /never reached/);
    await passFor(7 * MINUTE, 30 * SECOND, async () => {
      assert.equal((await read(live.id)).state, 'RUNNING');
      assert.equal(targetIp(await authorize(live.id)), before);
    });
    assert.deepEqual(told(live.id), [], 'an unreadable health says nothing about the app');

    // The API is back, the Pod is gone, and no Pod can be created for 12 more minutes.
    cluster.clearFaults();
    cluster.remove('pods', serviceRunPodName(live.id));
    cluster.inject({ op: 'create', kind: 'pods', mode: 'status', status: 500, times: Infinity });
    const creates = () => cluster.calls.filter((c) => c.op === 'create' && c.kind === 'pods' && c.name === serviceRunPodName(live.id)).length;
    const createsBefore = creates();
    await passFor(12 * MINUTE, 5 * SECOND, async () => {
      const row = await read(live.id);
      assert.equal(row.state, 'DEPLOYING');
      assert.equal(row.failure, null);
      assert.equal((await authorize(live.id)).kind, 'RETRY', 'the address of the lost Pod is not used');
    });
    const tries = creates() - createsBefore;
    assert.ok(tries >= 8 && tries <= 14, `${tries} tries in 144 sweeps: 5 s doubling to 2 min`);
    const view = await new ServiceControl(w.prisma, w.lifecycle).get({ accountId: w.owner.id, runnerId: null }, live.id);
    assert.equal(view.health, 'UNHEALTHY');
    assert.ok(view.unhealthySince && view.nextRetryAt);
    assert.deepEqual(told(live.id), ['UNHEALTHY']);

    cluster.clearFaults();
    const back = await until(live.id, 'RUNNING');
    assert.notEqual(back.podUid, live.podUid);
    assert.equal(back.currentReleaseId, live.currentReleaseId);
    assert.notEqual(targetIp(await authorize(live.id)), before, 'requests go to the new Pod');
    await passFor(2 * MINUTE);
    assert.deepEqual(told(live.id), ['UNHEALTHY', 'RECOVERED']);
    assert.equal((await read(live.id)).retryAttempt, 0);
    await w.drop(live.id);
  });

  await t.test('a live release whose new Pod never starts gets another one, for as long as the node is down', async () => {
    const live = await running('Node');
    w.node(false);
    cluster.podPhase = 'Pending';
    cluster.remove('pods', serviceRunPodName(live.id));
    const uids = new Set<string>();
    await passFor(17 * MINUTE, 10 * SECOND, async () => {
      const row = await read(live.id);
      assert.equal(row.state, 'DEPLOYING');
      if (row.podUid) uids.add(row.podUid);
    });
    assert.ok(uids.size >= 3, `${uids.size} Pods tried`);
    cluster.podPhase = 'Running';
    w.node(true);
    await until(live.id, 'RUNNING');
    await w.drop(live.id);
  });

  await t.test('a ready Pod whose live release takes longer than 5 minutes to answer is not replaced', async () => {
    const live = await running('Slow');
    app.current = { health: 'unhealthy', healthDetail: 'http 503' };
    cluster.remove('pods', serviceRunPodName(live.id));
    await passFor(MINUTE);
    const uid = (await read(live.id)).podUid;
    await passFor(11 * MINUTE);
    assert.ok(uid);
    assert.equal((await read(live.id)).podUid, uid);
    app.current = { health: 'healthy' };
    assert.equal((await until(live.id, 'RUNNING')).podUid, uid);
    await w.drop(live.id);
  });

  await t.test('a first release that never gets healthy fails, a later one gives way to the release before it, and the owner is told', async () => {
    app.current = { health: 'unhealthy' };
    const fresh = await w.lifecycle.create(w.caller, { from: { image: 'postgres:17' }, command: 'serve', port: 8080, name: 'Fresh' });
    await passFor(7 * MINUTE);
    assert.equal((await read(fresh.id)).state, 'FAILED');
    assert.deepEqual(told(fresh.id), ['STOPPED']);
    await w.drop(fresh.id);

    // A deploy over a release that was live returns to it, for as long as that takes.
    app.current = { health: 'healthy' };
    const live = await running('Replaced');
    app.current = { health: 'unhealthy' };
    await w.lifecycle.deploy(w.caller, live.id, { from: { image: 'postgres:18' } });
    await passFor(5 * MINUTE);
    assert.notEqual((await read(live.id)).targetReleaseId, live.currentReleaseId);
    await passFor(2 * MINUTE);
    assert.equal((await read(live.id)).targetReleaseId, live.currentReleaseId);
    app.current = { health: 'healthy' };
    assert.equal((await until(live.id, 'RUNNING')).currentReleaseId, live.currentReleaseId);
    await passFor(5 * MINUTE);
    assert.deepEqual(told(live.id), ['RETURNED']);
    assert.match(said(live.id)[0], /did not become healthy in time\. The previous version runs again, with the data from before the deploy/);
    await w.drop(live.id);
  });

  await t.test('an unhealthy process in a live Pod is shown, told once after the grace time, and so is its recovery', async () => {
    const live = await running('Process');
    const bad = { health: 'unhealthy' as const, healthDetail: 'tcp probe failed: connection refused' };
    const good = (): Supervisor => ({ health: 'healthy', healthySince: w.world.clock.now.toISOString() });

    app.current = bad;
    await passFor(MINUTE);
    const shown = await new ServiceControl(w.prisma, w.lifecycle).get({ accountId: w.owner.id, runnerId: null }, live.id);
    assert.deepEqual([shown.state, shown.health, shown.healthDetail], ['RUNNING', 'UNHEALTHY', bad.healthDetail]);
    app.current = good();
    await passFor(2 * MINUTE);
    assert.deepEqual(told(live.id), [], 'a spell shorter than the grace time is not told');

    // Two apiservers sweep it at once: still one notice each way.
    const other = new ServiceSweep(w.lifecycleOf());
    app.current = bad;
    await passFor(10 * MINUTE, 5 * SECOND, async () => { await Promise.all([other.sweep(), w.sweep.sweep()]); });
    assert.deepEqual(told(live.id), ['UNHEALTHY']);
    assert.match(said(live.id)[0], /^It has not been healthy for 2 minutes\. tcp probe failed/);
    assert.equal((await read(live.id)).podUid, live.podUid, 'the Pod is left alone');

    // Up for 30 seconds at a time is the same spell.
    for (let i = 0; i < 4; i++) {
      app.current = good();
      await passFor(30 * SECOND);
      app.current = bad;
      await passFor(30 * SECOND);
    }
    assert.deepEqual(told(live.id), ['UNHEALTHY']);
    app.current = good();
    await passFor(2 * MINUTE, 5 * SECOND, async () => { await other.sweep(); });
    assert.deepEqual(told(live.id), ['UNHEALTHY', 'RECOVERED']);

    // A Pod that stopped answering altogether is unhealthy too, without an exec into it.
    cluster.mutate<Pod>('pods', serviceRunPodName(live.id), (pod) => { pod.status!.conditions = [{ type: 'Ready', status: 'False' }]; });
    await passFor(3 * MINUTE);
    assert.deepEqual(told(live.id), ['UNHEALTHY', 'RECOVERED', 'UNHEALTHY']);
    app.current = { health: 'healthy' };
    await w.drop(live.id);
  });

  await t.test('a crash loop is told, retried slowly, told again with a longer wait, and its end is told', async () => {
    const live = await running('Loop');
    const loop = async () => {
      for (let i = 0; i < 5; i++) {
        await until(live.id, 'RUNNING');
        cluster.remove('pods', serviceRunPodName(live.id));
        await pass();
      }
      return until(live.id, 'CRASH_LOOP');
    };
    const first = await loop();
    assert.deepEqual(told(live.id), ['STOPPED']);
    assert.match(said(live.id)[0], /failed five times in ten minutes\. Orbit tries again in 10 minutes/);
    assert.equal((await authorize(live.id)).kind, 'STOPPED');
    await passFor(8 * MINUTE, 30 * SECOND);
    assert.equal((await read(live.id)).state, 'CRASH_LOOP');
    assert.ok(first.nextRetryAt);
    await passFor(3 * MINUTE, 30 * SECOND);
    await loop();
    assert.deepEqual(told(live.id), ['STOPPED', 'STOPPED']);
    assert.match(said(live.id)[1], /again in 20 minutes/);
    await passFor(21 * MINUTE, 30 * SECOND);
    await until(live.id, 'RUNNING');
    await passFor(12 * MINUTE, 30 * SECOND);
    assert.deepEqual(told(live.id), ['STOPPED', 'STOPPED', 'RECOVERED']);
    assert.equal((await read(live.id)).crashLoops, 0, 'ten healthy minutes start the waits over');
    await w.drop(live.id);
  });

  await t.test('an app being brought back takes a deploy or a restart at once', async () => {
    const live = await running('Fix');
    app.current = { health: 'unhealthy' };
    cluster.remove('pods', serviceRunPodName(live.id));
    await passFor(6 * MINUTE);
    assert.equal((await read(live.id)).state, 'DEPLOYING');
    app.current = { health: 'healthy' };
    await w.lifecycle.deploy(w.caller, live.id, { from: { image: 'postgres:18' } });
    const fixed = await until(live.id, 'RUNNING');
    assert.notEqual(fixed.currentReleaseId, live.currentReleaseId);
    await passFor(2 * MINUTE);
    assert.deepEqual(told(live.id), ['UNHEALTHY', 'RECOVERED']);
    await w.drop(live.id);
  });

  await t.test('every stop its owner did not ask for is told once, and one they asked for is not', async () => {
    const stops: { name: string; stop: (id: string) => Promise<unknown>; message: RegExp | null; undo?: () => Promise<unknown> }[] = [
      { name: 'owner', stop: (id) => w.lifecycle.stop(w.caller, id, 'OWNER'), message: null },
      { name: 'agent with a card', stop: (id) => w.lifecycle.stop(w.caller, id, 'AGENT', true), message: null },
      { name: 'agent alone', stop: (id) => w.lifecycle.stop(w.caller, id, 'AGENT', false), message: /An agent stopped it/ },
      { name: 'administrator', stop: (id) => w.lifecycle.stop(w.caller, id, 'ADMIN'), message: /administrator stopped it/ },
      {
        name: 'removed secret', message: /A secret it needs was removed/,
        stop: (id) => w.lifecycle.secrets.deleteSecret({ serviceId: id, ownerId: w.owner.id, component: 'web', name: 'TOKEN' }),
      },
      {
        name: 'settings', message: /turned off in Settings/,
        stop: () => db.user.update({ where: { id: w.owner.id }, data: { preferences: { servicesEnabled: false } } }),
        undo: () => db.user.update({ where: { id: w.owner.id }, data: { preferences: {} } }),
      },
    ];
    for (const { name, stop, message, undo } of stops) {
      const live = await running(name, { requiredSecrets: ['TOKEN'] });
      await stop(live.id);
      await passFor(3 * MINUTE, 30 * SECOND);
      assert.equal((await read(live.id)).state, name === 'removed secret' ? 'AWAITING_SECRETS' : 'STOPPED', name);
      assert.deepEqual(told(live.id), message ? ['STOPPED'] : [], name);
      if (message) assert.match(said(live.id)[0], message, name);
      await undo?.();
      await w.drop(live.id);
    }

    // The whole deployment's switch, and it is told while the Pod cannot even be removed.
    const switched = await running('Switched');
    w.apiDown();
    const off = new ServiceSweep(w.lifecycleOf({ enabled: false }));
    await off.sweep();
    await off.sweep();
    assert.deepEqual(told(switched.id), ['STOPPED']);
    cluster.clearFaults();
    await off.sweep();
    assert.equal((await read(switched.id)).state, 'STOPPED');
    assert.deepEqual(told(switched.id), ['STOPPED']);
    await w.drop(switched.id);
  });

  await t.test('a request is authorized while the Kubernetes client throws, and refused right after a revoke', async () => {
    const live = await running('Public');
    await db.sandboxDeploymentSetting.upsert({ where: { id: 1 }, create: { id: 1, publicPreviews: true }, update: { publicPreviews: true } });
    const control = new ServiceControl(w.prisma, w.lifecycle);
    const owner = { accountId: w.owner.id, runnerId: null };
    const visitor = '';
    const kubeCalls = () => cluster.calls.length;

    w.apiDown();
    const calls = kubeCalls();
    await assert.rejects(authorize(live.id, visitor), /available only to its owner/);
    // The administrators' Public previews switch governs an ordinary member's app: off refuses, and closes one already public.
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: w.owner.id } })).role, 'MEMBER');
    const publicPreviews = (on: boolean) => db.sandboxDeploymentSetting.update({ where: { id: 1 }, data: { publicPreviews: on } });
    await publicPreviews(false);
    await assert.rejects(control.setVisibility(owner, live.id, { visibility: 'public' }), /Public previews and services are off/);
    await publicPreviews(true);
    await control.setVisibility(owner, live.id, { visibility: 'public' });
    assert.equal((await authorize(live.id, visitor)).kind, 'ALLOW');
    await publicPreviews(false);
    await assert.rejects(authorize(live.id, visitor), /available only to its owner/);
    await publicPreviews(true);
    assert.equal((await authorize(live.id, visitor)).kind, 'ALLOW');
    await control.setVisibility(owner, live.id, { visibility: 'owner' });
    await assert.rejects(authorize(live.id, visitor), /available only to its owner/);

    await control.setVisibility(owner, live.id, { visibility: 'public' });
    assert.equal((await authorize(live.id, visitor)).kind, 'ALLOW');
    const { route } = await w.cookieFor(live.id);
    await new ServiceAdminController(undefined as never, w.prisma).revokeRoute(ADMIN, route.id);
    await assert.rejects(authorize(live.id, visitor), /available only to its owner/);
    const owned = await authorize(live.id);
    assert.equal(owned.kind === 'ALLOW' && owned.public, false, 'its owner still reaches it, and no shared cache may keep an answer');

    await db.managedSandboxRoute.update({ where: { id: route.id }, data: { revokedAt: w.world.clock.now } });
    await assert.rejects(authorize(live.id), /not found/);
    await db.managedSandboxRoute.update({ where: { id: route.id }, data: { revokedAt: null } });
    assert.equal((await authorize(live.id)).kind, 'ALLOW');
    assert.equal(kubeCalls(), calls, 'not one Kubernetes call in all of it');

    await assert.rejects(w.lifecycle.stop(w.caller, live.id), /never reached/);
    assert.equal((await authorize(live.id)).kind, 'STOPPED', 'a stop closes it even while its Pod cannot be removed');
    cluster.clearFaults();
    await until(live.id, 'STOPPED');
    await w.drop(live.id);
  });

  await t.test('an app is public until its owner turns it off, and an administrator’s revoke holds', async () => {
    const live = await running('Permanent');
    const { route } = await w.cookieFor(live.id);
    const owner = { accountId: w.owner.id, runnerId: null };
    const control = new ServiceControl(w.prisma, w.lifecycle, {} as ServiceBackups);
    const admin = new ServiceAdminController(undefined as never, w.prisma, w.lifecycle);
    const visitor = '';
    const refused = () => assert.rejects(authorize(live.id, visitor), /available only to its owner/);
    const indexable = async () => {
      const answer = await authorize(live.id, visitor);
      assert.equal(answer.kind, 'ALLOW');
      return (answer as { indexable: boolean }).indexable;
    };
    const DAY = 24 * 60 * MINUTE;
    const later = (ms: number) => { w.world.clock.now = new Date(w.world.clock.now.getTime() + ms); };

    // A null publicUntil is not public, and no administrator is shown it as public.
    await db.managedSandboxRoute.update({ where: { id: route.id }, data: { visibility: 'PUBLIC', publicUntil: null } });
    await refused();
    assert.equal((await control.get(owner, live.id)).visibility, 'owner');
    assert.deepEqual((await admin.publicRoutes()).routes, []);
    await control.setVisibility(owner, live.id, { visibility: 'owner' });

    // Only for a service, only with backups, and never with an end as well.
    await assert.rejects(new ServiceControl(w.prisma, w.lifecycle).setVisibility(owner, live.id, { visibility: 'public', untilTurnedOff: true }), /makes no backups/);
    await assert.rejects(control.setVisibility(owner, live.id, { visibility: 'public', untilTurnedOff: true, publicMinutes: 60 }), /either publicMinutes or untilTurnedOff/);
    await refused();

    // With an end, it ends within 7 days and is not for search engines.
    await control.setVisibility(owner, live.id, { visibility: 'public', publicMinutes: 7 * 24 * 60 });
    assert.equal(await indexable(), false);
    const timed = await authorize(live.id, visitor);
    assert.equal(timed.kind === 'ALLOW' && timed.public, true, 'the gateway is told it is public');
    later(7 * DAY + SECOND);
    await refused();

    const shown = await control.setVisibility(owner, live.id, { visibility: 'public', untilTurnedOff: true });
    assert.deepEqual([shown.visibility, shown.publicUntil, shown.publicUntilTurnedOff], ['public', null, true]);
    assert.equal(await indexable(), true);
    later(8 * DAY);
    await until(live.id, 'RUNNING');
    assert.equal(await indexable(), true, 'still public after 8 days');
    later(400 * DAY);
    await until(live.id, 'RUNNING');
    assert.equal(await indexable(), true, 'and after more than a year');
    await w.lifecycle.restart(w.caller, live.id);
    await until(live.id, 'RUNNING');
    assert.equal(await indexable(), true, 'a restart does not change it');

    // The owner turns it off: the next request is refused, with no time passing.
    const off = await control.setVisibility(owner, live.id, { visibility: 'owner' });
    assert.deepEqual([off.visibility, off.publicUntilTurnedOff], ['owner', false]);
    await refused();
    assert.equal((await authorize(live.id)).kind, 'ALLOW', 'its owner still reaches it');

    // A visitor reports it; an administrator reads that and revokes it. The owner hears of it once, and cannot undo it.
    await control.setVisibility(owner, live.id, { visibility: 'public', untilTurnedOff: true });
    await w.preview.report(route.host, 'phishing', 'asks for a password', '203.0.113.7');
    const [listed] = (await admin.publicRoutes()).routes;
    assert.deepEqual([listed.id, listed.untilTurnedOff, listed.publicUntil, listed.blockedAt, listed.reportCount], [route.id, true, null, null, 1]);
    assert.deepEqual(listed.latestReports.map(({ reason, details }) => [reason, details]), [['phishing', 'asks for a password']]);
    await admin.revokeRoute(ADMIN, route.id);
    await admin.revokeRoute(ADMIN, route.id);
    await refused();
    assert.deepEqual(told(live.id), ['PUBLIC_REVOKED']);
    for (const dto of [{ untilTurnedOff: true }, { publicMinutes: 5 }, {}]) {
      await assert.rejects(control.setVisibility(owner, live.id, { visibility: 'public', ...dto }), (error: { getResponse: () => { code?: string } }) => {
        assert.equal(error.getResponse().code, 'PUBLIC_ACCESS_BLOCKED');
        return true;
      });
    }
    await control.setVisibility(owner, live.id, { visibility: 'owner' });
    await w.lifecycle.restart(w.caller, live.id);
    await until(live.id, 'RUNNING');
    await assert.rejects(control.setVisibility(owner, live.id, { visibility: 'public', untilTurnedOff: true }), /revoked public access/);
    await refused();
    assert.equal((await control.get(owner, live.id)).publicBlocked, true);
    assert.ok((await admin.publicRoutes()).routes[0].blockedAt, 'it stays in the administrators’ list');

    // Only an administrator gives the choice back, and that alone publishes nothing.
    await admin.allowRoute(ADMIN, route.id);
    await refused();
    assert.deepEqual((await admin.publicRoutes()).routes, []);
    assert.deepEqual(told(live.id), ['PUBLIC_REVOKED', 'PUBLIC_ALLOWED']);
    await control.setVisibility(owner, live.id, { visibility: 'public', untilTurnedOff: true });
    assert.equal(await indexable(), true);
    await w.drop(live.id);
  });

  await t.test('a changed or missing address is put right by the next sweep', async () => {
    const live = await running('Address');
    cluster.mutate<Pod>('pods', serviceRunPodName(live.id), (pod) => { pod.status!.podIP = '10.42.9.9'; });
    await pass();
    assert.equal(targetIp(await authorize(live.id)), '10.42.9.9');
    // A service that was already running when this version was installed has no address yet.
    await db.managedService.update({ where: { id: live.id }, data: { podIp: null } });
    assert.equal((await authorize(live.id)).kind, 'RETRY');
    await pass();
    assert.equal(targetIp(await authorize(live.id)), '10.42.9.9');
    await w.drop(live.id);
  });

  await t.test('disabling the account is told before the app is deleted', async () => {
    const live = await running('Disabled');
    const admin = await db.user.create({ data: { email: 'admin@example.invalid', name: 'Admin', role: 'ADMIN' } });
    await new AdminController(w.prisma, undefined as never, undefined as never)
      .setDisabled({ ownerId: admin.id, actorId: admin.id, email: admin.email }, w.owner.id, { disabled: true });
    await assert.rejects(authorize(live.id), /not found/);
    await passFor(MINUTE);
    assert.equal((await read(live.id)).state, 'DELETED');
    assert.deepEqual(told(live.id), ['STOPPED']);
    assert.match(said(live.id)[0], /disabled your account/);
  });

  assert.ok(w.notices.every((n) => n.accountId === w.owner.id && n.title && n.message));
});
