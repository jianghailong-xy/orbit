import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConfigService } from '@nestjs/config';
import type { ManagedService, ManagedServiceState } from '@prisma/client';
import type { Request, Response } from 'express';
import { Client } from 'pg';

import { PreviewController } from '../preview/preview.controller';
import { PREVIEW_COOKIE, signPreviewCookie } from '../preview/preview-auth';
import { PreviewService } from '../preview/preview.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { asTheApiServerSendsIt, POSTGRES, sandboxWorld } from '../test-support/sandbox-world';
import { AdminController } from '../users/admin.controller';
import type { Pod } from './kube-client';
import { reviewServiceExecAdmission, reviewServiceExposePolicyAdmission, reviewServicePodAdmission } from './managed-runner-admission.controller';
import { SERVICE_CONFIGURE_COMMAND, SERVICE_EXPORT_COMMAND, SERVICE_STATUS_COMMAND, serviceCopyPodName, serviceRunPodName, serviceUnpackPodName } from './managed-service-pods';
import { SandboxControl } from './sandbox-control';
import type { SandboxRuntime } from './sandbox-worker';
import { ServiceLifecycle } from './service-lifecycle';
import { ServiceSweep } from './service-sweep';

const URL = process.env.COORDINATOR_PG_URL;
const SECRET = 'test-service-secret-value';
const HOUR = 3_600_000;
const GATE = { enabled: true, problem: null };

test('hosted services reconcile across cutover, Pod loss and account deletion', { skip: !URL, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  await verifyCoordinatorPgIdentity(sql);
  const previousKey = process.env.PROVIDER_SECRET_KEY;
  process.env.PROVIDER_SECRET_KEY = '11'.repeat(32);
  t.after(() => {
    if (previousKey === undefined) delete process.env.PROVIDER_SECRET_KEY;
    else process.env.PROVIDER_SECRET_KEY = previousKey;
  });

  const world = await sandboxWorld(db, { previews: true });
  const profile = { ...world.profile, services: testManagedRunnerProfile({ sandbox: true, services: true }).services! };
  const cluster = new FakeKubeCluster(profile.services.context.namespace);
  const kube = cluster.sandboxClient({ username: profile.services.context.username });
  const notices: string[] = [];
  let healthy = true;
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
  cluster.onExec = (exec) => {
    if (exec.closed) return;
    if (exec.command[2] === 'status') {
      assert.deepEqual(exec.command, SERVICE_STATUS_COMMAND);
      exec.stdout(JSON.stringify({ service: { health: 'healthy' } }));
      exec.exit(0);
      return;
    }
    if (!exec.stdinClosed) {
      setImmediate(() => cluster.onExec!(exec));
      return;
    }
    if (exec.command[1] === 'import-release') {
      assert.deepEqual(exec.command.slice(2, 3), ['--root']);
      assert.equal(Buffer.concat(exec.stdin).toString(), 'sandbox rootfs archive');
    } else {
      assert.deepEqual(exec.command, SERVICE_CONFIGURE_COMMAND);
      exec.stdout(JSON.stringify({ state: healthy ? 'healthy' : 'starting', ingress: { pubKey: 'a'.repeat(64) } }));
    }
    exec.exit(0);
  };
  const lifecycleOf = () => new ServiceLifecycle(db, serviceKube, world.lifecycle.kube, profile.sandbox!, profile.environmentId, {
    resolve: async () => POSTGRES,
  }, {
    enabled: true, now: () => world.clock.now,
    notify: async (_accountId, notice) => { if (notice.kind === 'STOPPED') notices.push(notice.serviceId); },
  });
  let lifecycle = lifecycleOf();
  let sweep = new ServiceSweep(lifecycle);
  const sandboxRuntime = { enabled: true, lifecycle: world.lifecycle } as SandboxRuntime;
  const previewFor = (lifecycle: ServiceLifecycle) => {
    const preview = new PreviewService(prisma, new ConfigService(), sandboxRuntime, GATE, undefined, lifecycle);
    preview.now = () => world.clock.now;
    return preview;
  };
  let preview = previewFor(lifecycle);
  const owner = await db.user.create({ data: { email: 'allowed@example.invalid', name: 'Owner' } });
  const caller = { accountId: owner.id };
  const outsider = await world.account();
  const request = { from: { image: 'postgres:17' }, command: 'serve', port: 8080, healthPath: '/health' };
  const read = (id: string) => db.managedService.findUniqueOrThrow({ where: { id } });

  const ready = (cluster: FakeKubeCluster, name: string) => cluster.mutate<Pod>('pods', name, (pod) => {
    pod.status = { phase: 'Running', podIP: '10.42.0.7', conditions: [{ type: 'Ready', status: 'True' }] };
  });
  const step = async (id: string) => {
    await lifecycle.advance(id);
    for (const name of [serviceCopyPodName(id), serviceRunPodName(id)]) {
      if (await kube.pods.get(name)) ready(cluster, name);
    }
    if ((await kube.pods.get(serviceUnpackPodName(id)))?.status?.phase === 'Running') cluster.stopPod(serviceUnpackPodName(id));
  };
  const until = async (id: string, state: ManagedServiceState): Promise<ManagedService> => {
    for (let i = 0; i < 8 && (await read(id)).state !== state; i++) await step(id);
    const row = await read(id);
    assert.equal(row.state, state, row.failure ?? undefined);
    return row;
  };

  let image!: ManagedService;
  let claimUid: string | undefined;
  let host: string;
  let cookie: string;
  let promotedId: string;

  await t.test('image creation waits for required secrets and sends them only on configure-service stdin', async () => {
    image = await lifecycle.create(caller, { ...request, name: 'Image', requiredSecrets: ['PASSWORD'] });
    await sweep.sweep();
    assert.equal((await read(image.id)).state, 'AWAITING_SECRETS');
    assert.equal(await kube.persistentVolumeClaims.get(image.pvcName), null);
    await lifecycle.secrets.putSecret({ serviceId: image.id, ownerId: owner.id, component: 'web', name: 'PASSWORD', plaintext: SECRET });
    await step(image.id);
    const unpack = await kube.pods.get(serviceUnpackPodName(image.id));
    const containers = unpack?.spec.containers as { image: string }[];
    assert.match(containers[0].image, new RegExp(`@${POSTGRES.digest}$`));
    assert.equal(JSON.stringify(unpack).includes(SECRET), false);
    image = await until(image.id, 'RUNNING');
    const pod = await kube.pods.get(serviceRunPodName(image.id));
    assert.equal(pod?.spec.runtimeClassName, 'gvisor');
    assert.equal(JSON.stringify(pod).includes(SECRET), false);
    assert.deepEqual(JSON.parse(Buffer.concat(cluster.execs.at(-1)!.stdin).toString()).components[0].secrets, { PASSWORD: SECRET });
    assert.equal((await kube.networkPolicies.get(`expose-${image.id}`))?.metadata.ownerReferences?.[0].uid, image.podUid);
    claimUid = (await kube.persistentVolumeClaims.get(image.pvcName))?.metadata.uid;
    const route = await db.managedSandboxRoute.findUniqueOrThrow({ where: { serviceId: image.id } });
    host = route.host;
    const key = Buffer.from(profile.sandbox!.preview!.hmacKey, 'hex');
    cookie = `${PREVIEW_COOKIE}=${signPreviewCookie(key, {
      v: 1, routeId: route.id, userId: owner.id, host,
      exp: Math.floor(world.clock.now.getTime() / 1000) + 24 * 3600,
    })}`;
    assert.equal((await preview.authorize({ host, cookie, method: 'GET', accept: '*/*' })).kind, 'ALLOW');
  });

  await t.test('deploy removes the old Pod, waits out its attachment, clones its PVC, keeps using it and answers 503 with Retry-After until healthy', async () => {
    const assertRetry = async (authRequest?: string) => {
      const headers = new Map<string, string>();
      let status: number | undefined;
      const res = {
        setHeader: (key: string, value: string) => headers.set(key, value),
        status: (code: number) => { status = code; return res; },
        end: () => undefined,
      };
      await new PreviewController(preview).authorize(
        { headers: { host, cookie }, method: 'GET', ip: '127.0.0.1' } as Request,
        res as unknown as Response, undefined, authRequest,
      );
      assert.equal(status, authRequest ? 403 : 503);
      assert.equal(headers.get('Retry-After'), '5');
    };
    world.clock.now = new Date(world.clock.now.getTime() + HOUR);
    const volume = (await kube.persistentVolumeClaims.get(image.pvcName))!.spec.volumeName!;
    cluster.autoDetach = false;
    const oldUid = image.podUid;
    await lifecycle.deploy(caller, image.id, { from: { image: 'postgres:18' }, command: 'serve-new' });
    await assertRetry();
    await step(image.id);
    assert.equal(await kube.pods.get(serviceRunPodName(image.id)), null);
    assert.equal(await kube.pods.get(serviceUnpackPodName(image.id)), null, 'the old VolumeAttachment blocks all replacement work');
    await assertRetry('1');
    cluster.detach(volume);
    cluster.autoDetach = true;

    healthy = false;
    for (let i = 0; i < 4; i++) await step(image.id);
    assert.notEqual((await kube.pods.get(serviceRunPodName(image.id)))?.metadata.uid, oldUid);
    assert.equal((await read(image.id)).state, 'DEPLOYING');
    await assertRetry();
    healthy = true;
    world.clock.now = new Date(world.clock.now.getTime() + 60_000);
    image = await until(image.id, 'RUNNING');
    assert.equal((await kube.persistentVolumeClaims.get(image.pvcName))?.metadata.uid, claimUid);
    assert.deepEqual(cluster.calls.filter((call) => call.op === 'create' && call.kind === 'persistentvolumeclaims').map(({ name }) => name),
      [image.pvcName, `${image.pvcName}-r2`]);
    assert.equal((await preview.authorize({ host, cookie, method: 'GET', accept: '*/*' })).kind, 'ALLOW');
    assert.deepEqual((await db.managedServiceRelease.findMany({
      where: { serviceId: image.id }, orderBy: { sequence: 'asc' }, select: { state: true },
    })).map(({ state }) => state), ['SUPERSEDED', 'LIVE']);
  });

  await t.test('a restarted manager meters both runs, recovers Pod loss, and stops after five failures with one owner notice', async () => {
    lifecycle = lifecycleOf();
    preview = previewFor(lifecycle);
    sweep = new ServiceSweep(lifecycle);
    world.clock.now = new Date(world.clock.now.getTime() + HOUR);
    const usage = await new SandboxControl(prisma, sandboxRuntime).usage({ accountId: owner.id, runnerId: null }, world.clock.now);
    assert.equal(usage.months[0].coreHours, 0.5, 'two 0.25-core hours with the cutover gap excluded');
    assert.deepEqual(usage.services, [{ serviceId: image.id, coreHours: 0.5 }]);

    for (let i = 1; i <= 5; i++) {
      const name = serviceRunPodName(image.id);
      const old = (await read(image.id)).podUid;
      if (i === 1) cluster.stopPod(name, 137, 'OOMKilled', world.clock.now);
      else cluster.remove('pods', name);
      await sweep.sweep();
      if (i < 5) {
        const recovered = await until(image.id, 'RUNNING');
        assert.notEqual(recovered.podUid, old);
        assert.equal(recovered.crashCount, i);
      }
      world.clock.now = new Date(world.clock.now.getTime() + 60_000);
    }
    await sweep.sweep();
    await new ServiceSweep(lifecycleOf()).sweep();
    assert.equal((await read(image.id)).state, 'CRASH_LOOP');
    assert.equal(await kube.pods.get(serviceRunPodName(image.id)), null);
    assert.equal(await kube.networkPolicies.get(`expose-${image.id}`), null);
    assert.deepEqual(notices, [image.id]);
    assert.equal(await db.managedServiceRun.count({ where: { serviceId: image.id, endedAt: null } }), 0);
    assert.equal((await kube.persistentVolumeClaims.get(image.pvcName))?.metadata.uid, claimUid);
  });

  await t.test('promote a running Linux sandbox through the copier and refuse a fourth service or an oversized request', async () => {
    await world.sweepNow();
    const source = await world.running(owner.id, null);
    ready(world.cluster, source.podName!);
    const previous = world.cluster.onExec;
    world.cluster.onExec = (exec) => {
      if (exec.command[1] !== 'service-export') return previous?.(exec);
      assert.deepEqual(exec.command, SERVICE_EXPORT_COMMAND);
      exec.stdout('sandbox rootfs archive');
      exec.exit(0);
    };
    // Any account may have one, an ordinary member's included, unless it turned hosted apps off in Settings.
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: outsider } })).role, 'MEMBER');
    await db.user.update({ where: { id: outsider }, data: { preferences: { servicesEnabled: false } } });
    await assert.rejects(lifecycle.create({ accountId: outsider }, { ...request, name: 'Turned off' }), /unavailable/);
    await db.user.update({ where: { id: outsider }, data: { preferences: {} } });
    const members = await lifecycle.create({ accountId: outsider }, { ...request, name: 'Member' });
    await until(members.id, 'RUNNING');
    await lifecycle.delete({ accountId: outsider }, members.id);
    await until(members.id, 'DELETED');
    const promoted = await lifecycle.create(caller, { ...request, name: 'Promoted', from: { sandboxId: source.id } });
    promotedId = promoted.id;
    await until(promoted.id, 'RUNNING');
    assert.equal(await kube.pods.get(serviceCopyPodName(promoted.id)), null);
    assert.ok(cluster.calls.some(({ op, name }) => op === 'create' && name === serviceCopyPodName(promoted.id)));
    assert.equal(cluster.calls.some(({ op, name }) => op === 'create' && name === serviceUnpackPodName(promoted.id)), false);
    await assert.rejects(lifecycle.create(caller, { ...request, name: 'Oversized', cpuMillis: 2250 }), /between 0.25 and 2/);
    const attempts = await Promise.allSettled(['Third', 'Fourth'].map((name) => lifecycle.create(caller, { ...request, name })));
    assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1);
    const refused = attempts.find((attempt) => attempt.status === 'rejected');
    assert.ok(refused?.status === 'rejected');
    assert.match(String(refused.reason), /three hosted services/);

    cluster.resourceQuota = { name: 'service-budget', hard: { persistentvolumeclaims: 2 } };
    const third = await db.managedService.findFirstOrThrow({ where: { accountId: owner.id, state: 'PROVISIONING' } });
    await step(third.id);
    assert.equal((await read(third.id)).state, 'QUEUED');
    cluster.resourceQuota = undefined;
    world.clock.now = new Date(world.clock.now.getTime() + 30_000);
    await until(third.id, 'RUNNING');
  });

  await t.test('admin account deletion purges service resources and rows', async () => {
    const admin = new AdminController(prisma, undefined as never, undefined as never, undefined, undefined, undefined, { ...sandboxRuntime, lifecycle: world.lifecycle }, lifecycle);
    assert.deepEqual(await admin.deleteUser({ ownerId: outsider, actorId: outsider, email: 'admin@example.invalid' }, owner.id), { id: owner.id, deleted: true });
    assert.equal(await db.managedService.count({ where: { accountId: owner.id } }), 0);
    assert.equal(await db.managedSandboxRoute.count({ where: { serviceId: promotedId } }), 0);
    assert.equal(await db.managedServiceSecret.count({ where: { serviceId: image.id } }), 0);
    assert.deepEqual(await kube.pods.list(), []);
    assert.deepEqual(await kube.persistentVolumeClaims.list(), []);
    assert.deepEqual(await kube.networkPolicies.list(), []);
  });

  await t.test('account disable records durable purge intent even if the account is re-enabled before the next sweep', async () => {
    const user = await db.user.create({ data: { email: 'disabled@example.invalid', name: 'Disable test' } });
    const service = await lifecycle.create({ accountId: user.id }, { ...request, name: 'Disable test' });
    await until(service.id, 'RUNNING');
    const admin = new AdminController(prisma, undefined as never, undefined as never);
    const actor = { ownerId: outsider, actorId: outsider, email: 'admin@example.invalid' };
    await admin.setDisabled(actor, user.id, { disabled: true });
    assert.equal((await read(service.id)).stopReason, 'ACCOUNT_DISABLED');
    await admin.setDisabled(actor, user.id, { disabled: false });
    await sweep.sweep();
    assert.equal((await read(service.id)).state, 'DELETED');
    assert.equal(await kube.persistentVolumeClaims.get(service.pvcName), null);
    assert.equal(await kube.pods.get(serviceRunPodName(service.id)), null);
  });
});
