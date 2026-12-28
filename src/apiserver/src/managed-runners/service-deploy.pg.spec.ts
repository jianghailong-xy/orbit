/**
 * A deploy never loses the folders an App keeps, and a failed one returns the previous release and its data together
 * (docs/cloud-services-design.md §9.7), over a real PostgreSQL migrated from empty and a fake services namespace whose
 * API server sends every Pod and exec through the real admission:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-deploy.pg.spec.ts
 *
 * The namespace's volumes hold files here: a clone copies them, and the unpack and run Pods do to them what
 * src/sandbox-init/service_volume.go does, from the arguments they are given. That file's own tests hold it to this.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import type { ManagedService, ManagedServiceState, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster, type FakeExec } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { asTheApiServerSendsIt, POSTGRES, sandboxWorld } from '../test-support/sandbox-world';
import type { PersistentVolumeClaim, Pod, SandboxKubeClient } from './kube-client';
import { reviewServiceExecAdmission, reviewServicePodAdmission } from './managed-runner-admission.controller';
import { serviceCopyPodName, servicePvcName, serviceRunPodName, serviceUnpackPodName } from './managed-service-pods';
import { ServiceControl } from './service-control';
import type { ServiceFolder } from './service-folders';
import { ServiceLifecycle, type ServiceNotice } from './service-lifecycle';
import { ServiceSweep } from './service-sweep';

const URL = process.env.COORDINATOR_PG_URL;
const GATE = { enabled: true, problem: null };
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const UPLOADS: ServiceFolder = { name: 'uploads', path: '/app/uploads' };

type Files = Record<string, string>;
/** A volume: the root of each release on it, and its data area. */
interface Volume { roots: Record<string, Files>; data: Record<string, Files> }

const under = (files: Files, path: string): Files => Object.fromEntries(
  Object.entries(files).filter(([file]) => file.startsWith(`${path}/`)).map(([file, content]) => [file.slice(path.length), content]));

function volumeArgs(command: string[]) {
  const all = (flag: string) => command.flatMap((part, i) => (part === flag ? [command[i + 1]] : []));
  return {
    root: all('--root')[0], previous: all('--previous-root')[0], drop: command.includes('--drop-previous'),
    folders: all('--folder').map((folder) => ({ name: folder.split('=')[0], path: folder.split('=')[1] })),
  };
}

/** What unpack-release and import-release do (service_volume.go, populate). */
function populate(volume: Volume, command: string[], image: Files): void {
  const { root, previous, drop, folders } = volumeArgs(command);
  for (const name of Object.keys(volume.roots)) if (name !== root && name !== previous) delete volume.roots[name];
  const fill = (from: string, last: boolean) => {
    for (const { name, path } of folders) {
      const files = under(volume.roots[from] ?? {}, path);
      if (volume.data[name] || (!last && !Object.keys(files).length)) continue;
      volume.data[name] = files;
      for (const file of Object.keys(files)) delete volume.roots[from][path + file];
    }
  };
  if (previous) fill(previous, false);
  if (previous && drop) delete volume.roots[previous];
  volume.roots[root] ??= { ...image };
  fill(root, true);
}

class Crash extends Error {}
const digestOf = (ref: string): string => `sha256:${createHash('sha256').update(ref).digest('hex')}`;

async function deployWorld(t: TestContext) {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  await verifyCoordinatorPgIdentity(sql);

  const world = await sandboxWorld(db, { previews: true });
  const profile = { ...world.profile, services: testManagedRunnerProfile({ sandbox: true, services: true }).services! };
  const cluster = new FakeKubeCluster(profile.services.context.namespace);
  const kube = cluster.sandboxClient({ username: profile.services.context.username });
  cluster.admission = (req) => reviewServicePodAdmission(prisma, profile, GATE, asTheApiServerSendsIt(req));

  const volumes = new Map<string, Volume>();
  /** The images that can be deployed, and what each does to its files when it starts; `healthy` false never answers. */
  const images: Record<string, { files: Files; run?: (write: (path: string, content: string) => void) => void; healthy?: boolean }> = {};
  const claimOf = (name: string) => cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', name);
  const volumeOf = (name: string): Volume => {
    const claim = claimOf(name);
    assert.ok(claim, `no claim ${name}`);
    return volumes.get(claim.metadata.uid!)!;
  };
  const usedBy = (name: string) => cluster.all<Pod>('pods').filter((pod) =>
    (pod.spec.volumes as { persistentVolumeClaim?: { claimName: string } }[]).some((v) => v.persistentVolumeClaim?.claimName === name));
  const provision = (name: string) => {
    const claim = claimOf(name);
    if (!claim || volumes.has(claim.metadata.uid!)) return;
    const source = claim.spec.dataSource?.name;
    if (source) assert.deepEqual(usedBy(source).map((pod) => pod.metadata.name), [], 'the app is stopped before its volume is cloned');
    volumes.set(claim.metadata.uid!, source ? structuredClone(volumeOf(source)) : { roots: {}, data: {} });
  };
  const claims = kube.persistentVolumeClaims;
  const serviceKube: SandboxKubeClient = {
    ...kube,
    persistentVolumeClaims: {
      ...claims,
      create: async (claim, options) => {
        try { return await claims.create(claim, options); } finally { provision(claim.metadata.name!); }
      },
    },
    exec: async (pod, options) => {
      const review = await reviewServiceExecAdmission(prisma, profile, GATE, {
        uid: 'exec', operation: 'CONNECT', subResource: 'exec', namespace: kube.namespace, name: pod,
        userInfo: { username: profile.services.context.username },
        object: { ...options, stdout: true, stderr: true } as unknown as Pod,
      });
      assert.equal(review.allowed, true, JSON.stringify(review));
      return kube.exec(pod, options);
    },
  };

  const podVolume = (pod: Pod) => volumeOf((pod.spec.volumes as { persistentVolumeClaim?: { claimName: string } }[])
    .find((v) => v.persistentVolumeClaim)!.persistentVolumeClaim!.claimName);
  const commandOf = (pod: Pod) => (pod.spec.containers as { command: string[] }[])[0].command;
  /** The app's own view: its root with each folder over it. */
  const seen = (volume: Volume, command: string[]): Files => {
    const { root, folders } = volumeArgs(command);
    assert.ok(volume.roots[root], `${root} is on the volume`);
    const files = Object.fromEntries(Object.entries(volume.roots[root]).filter(([file]) => !folders.some(({ path }) => file.startsWith(`${path}/`))));
    for (const { name, path } of folders) {
      assert.ok(volume.data[name], `FOLDER_MISSING: ${name}`);
      for (const [file, content] of Object.entries(volume.data[name])) files[path + file] = content;
    }
    return files;
  };
  /** How the next import of a promoted sandbox ends, when not well. */
  const imports: { exitCode: number; stderr: string }[] = [];
  const importCommands: string[][] = [];
  const started = new Set<string>();
  cluster.onExec = (exec: FakeExec) => {
    if (exec.closed) return;
    const pod = cluster.object<Pod>('pods', exec.pod);
    if (!pod) return exec.lose();
    if (exec.command[1] === 'import-release') {
      if (!importCommands.includes(exec.command)) importCommands.push(exec.command);
      const end = imports.shift();
      if (end) {
        exec.stderr(end.stderr);
        return exec.exit(end.exitCode);
      }
    }
    if (exec.command[2] === 'status') {
      exec.stdout(JSON.stringify({ service: { health: 'healthy' } }));
      return exec.exit(0);
    }
    if (!exec.stdinClosed) return void setImmediate(() => cluster.onExec!(exec));
    if (exec.command[1] === 'import-release') {
      populate(podVolume(pod), exec.command, JSON.parse(Buffer.concat(exec.stdin).toString()) as Files);
      return exec.exit(0);
    }
    const volume = podVolume(pod);
    const { root, folders } = volumeArgs(commandOf(pod));
    const { command } = JSON.parse(Buffer.concat(exec.stdin).toString()) as { command: string[] };
    const image = images[command[2]];
    seen(volume, commandOf(pod));
    if (!started.has(pod.metadata.uid!)) {
      started.add(pod.metadata.uid!);
      image.run?.((path, content) => {
        const folder = folders.find((f) => path.startsWith(`${f.path}/`));
        if (folder) volume.data[folder.name][path.slice(folder.path.length)] = content;
        else volume.roots[root][path] = content;
      });
    }
    exec.stdout(JSON.stringify({
      state: image.healthy === false ? 'starting' : 'healthy', ingress: { pubKey: 'd'.repeat(64) }, roots: Object.keys(volume.roots),
    }));
    exec.exit(0);
  };

  const notices: ServiceNotice[] = [];
  /** `dieAt`: the apiserver process ends at that cluster change, before or after it is made, and writes nothing more. */
  const apiserver = (dieAt?: { change: number; when: 'before' | 'after' }) => {
    const life = { dead: false, changes: 0, execs: 0 };
    const mine = db.$extends({ query: { $allOperations: ({ args, query }) => {
      if (life.dead) throw new Crash();
      return query(args);
    } } }) as unknown as PrismaClient;
    const change = <A extends unknown[], R>(make: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
      if (life.dead) throw new Crash();
      life.changes++;
      const last = life.changes === dieAt?.change;
      if (last && dieAt.when === 'before') { life.dead = true; throw new Crash(); }
      try { return await make(...args); } finally { if (last) life.dead = true; }
    };
    const read = <A extends unknown[], R>(make: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
      if (life.dead) throw new Crash();
      return make(...args);
    };
    const wrap = <T>(resource: T): T => {
      const r = resource as Record<'get' | 'create' | 'delete', (...args: unknown[]) => Promise<unknown>>;
      return { ...r, get: read(r.get), create: change(r.create), delete: change(r.delete) } as unknown as T;
    };
    const dying: SandboxKubeClient = {
      ...serviceKube, pods: wrap(serviceKube.pods), persistentVolumeClaims: wrap(serviceKube.persistentVolumeClaims),
      networkPolicies: wrap(serviceKube.networkPolicies), 
      // A release that is never healthy is asked again and again: the first three times are enough.
      exec: (...args) => (life.execs++ < 3 ? change : read)(serviceKube.exec)(...args), listVolumeAttachments: read(serviceKube.listVolumeAttachments),
    };
    const lifecycle = new ServiceLifecycle(mine, dying, world.lifecycle.kube, profile.sandbox!, profile.environmentId, {
      resolve: async (ref) => ({ ...POSTGRES, digest: digestOf(ref) }),
    }, {
      enabled: true, now: () => world.clock.now, allowlist: new Set(['owner@example.invalid']),
      notify: async (_accountId, notice) => { notices.push(notice); },
    });
    return { life, lifecycle, sweep: new ServiceSweep(lifecycle) };
  };

  let server = apiserver();
  const owner = await db.user.create({ data: { email: 'owner@example.invalid', name: 'Owner' } });
  const caller = { accountId: owner.id };
  const read = (id: string) => db.managedService.findUniqueOrThrow({ where: { id } });
  let unpackEnds: { exitCode: number; message: string } | null = null;
  const kubelet = () => {
    for (const pod of cluster.all<Pod>('pods')) {
      const name = pod.metadata.name!;
      if (pod.status?.phase !== 'Running') continue;
      if (name.endsWith('-unpack')) {
        if (unpackEnds) {
          cluster.stopPod(name, unpackEnds.exitCode);
          const { message } = unpackEnds;
          cluster.mutate<Pod>('pods', name, (p) => { p.status!.containerStatuses![0].state!.terminated!.message = message; });
        } else {
          const digest = (pod.spec.containers as { image: string }[])[0].image.split('@')[1];
          populate(podVolume(pod), commandOf(pod), Object.entries(images).find(([ref]) => digestOf(ref) === digest)![1].files);
          cluster.stopPod(name);
        }
      } else if (!pod.status.podIP) {
        cluster.mutate<Pod>('pods', name, (p) => {
          p.status = { phase: 'Running', podIP: '10.42.0.9', conditions: [{ type: 'Ready', status: 'True' }] };
        });
      }
    }
  };
  /** What must hold after every pass, whatever failed in it. */
  const invariants = async (id: string) => {
    const row = await read(id);
    const target = await db.managedServiceRelease.findFirst({ where: { id: row.targetReleaseId ?? undefined, serviceId: id } });
    const named = new Set([row.pvcName, row.snapshotPvcName, ...row.retiredPvcNames]);
    const held = cluster.all<PersistentVolumeClaim>('persistentvolumeclaims').map((claim) => claim.metadata.name!).filter((name) => name.startsWith(servicePvcName(id)));
    assert.deepEqual(held.filter((name) => !named.has(name)), [], 'every volume of the app is known to its row');
    if (target && !target.liveAt && row.currentReleaseId && !row.snapshotReadyAt) {
      assert.equal(cluster.all<Pod>('pods').some((pod) => [serviceUnpackPodName(id), serviceCopyPodName(id)].includes(pod.metadata.name!)), false,
        'nothing is written before the clone is there');
    }
  };
  let every = 5 * SECOND;
  const pass = async (id: string, ms = every) => {
    world.clock.now = new Date(world.clock.now.getTime() + ms);
    await server.sweep.sweep();
    kubelet();
    await invariants(id);
  };
  const until = async (id: string, done: (row: ManagedService) => boolean, most = 120): Promise<ManagedService> => {
    for (let i = 0; i < most && !done(await read(id)); i++) await pass(id);
    const row = await read(id);
    assert.ok(done(row), `${row.state} ${row.failure} ${row.healthDetail}`);
    return row;
  };
  const settled = (id: string, state: ManagedServiceState = 'RUNNING') =>
    until(id, (row) => row.state === state && !row.retiredPvcNames.length && !row.returnedFromReleaseId);
  const deployed = async (name: string, image: string, folders?: ServiceFolder[]) => {
    const made = await server.lifecycle.create(caller, { from: { image }, command: image, port: 8080, name, folders });
    return settled(made.id);
  };
  const deploy = (id: string, image: string, folders?: ServiceFolder[]) =>
    server.lifecycle.deploy(caller, id, { from: { image }, command: image, folders });
  /** What the running app sees, and the only volume it has. */
  const appFiles = async (id: string): Promise<Files> => {
    const row = await read(id);
    const held = cluster.all<PersistentVolumeClaim>('persistentvolumeclaims').map((claim) => claim.metadata.name!).filter((name) => name.startsWith(servicePvcName(id)));
    assert.deepEqual(held, [row.pvcName], 'one volume is left');
    const pod = cluster.object<Pod>('pods', serviceRunPodName(id));
    assert.ok(pod, 'the app runs');
    return seen(podVolume(pod), commandOf(pod));
  };
  const write = async (id: string, path: string, content: string) => {
    const { pvcName } = await read(id);
    const folder = volumeArgs(commandOf(cluster.object<Pod>('pods', serviceRunPodName(id))!)).folders.find((f) => path.startsWith(`${f.path}/`));
    const volume = volumeOf(pvcName);
    if (folder) volume.data[folder.name][path.slice(folder.path.length)] = content;
    else volume.roots[volumeArgs(commandOf(cluster.object<Pod>('pods', serviceRunPodName(id))!)).root][path] = content;
  };
  const view = (id: string) => new ServiceControl(prisma, server.lifecycle).get({ accountId: owner.id, runnerId: null }, id);
  const drop = async (id: string) => {
    await server.lifecycle.delete(caller, id);
    await until(id, (row) => row.state === 'DELETED' && row.deletedAt !== null);
    assert.deepEqual(cluster.all<PersistentVolumeClaim>('persistentvolumeclaims').filter((c) => c.metadata.name!.startsWith(servicePvcName(id))), []);
  };
  return {
    db, world, cluster, volumes, volumeOf, images, imports, importCommands, notices, owner, caller, read, pass, until, settled, deployed, deploy, appFiles, write, view, drop,
    lifecycle: () => server.lifecycle,
    /** The next apiserver process: a new one, with a crash of its own when given. */
    restart: (dieAt?: Parameters<typeof apiserver>[0]) => { server = apiserver(dieAt); return server.life; },
    /** The time between two passes, for the cases that wait out many failed deploys. */
    passEvery: (ms: number) => { every = ms; },
    unpack: (end: typeof unpackEnds) => { unpackEnds = end; },
    told: (id: string) => notices.filter((n) => n.serviceId === id).map((n) => n.kind),
    said: (id: string) => notices.filter((n) => n.serviceId === id).map((n) => n.message),
  };
}

test('a deploy keeps the listed folders, and a failed one returns the previous release and its data', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await deployWorld(t);
  const { images, read, deployed, deploy, settled, appFiles, write, view, cluster, told } = w;
  images['app:1'] = { files: { '/app/main': 'one', '/app/uploads/seed': 'seed 1', '/app/cache/x': 'image 1' } };
  images['app:2'] = { files: { '/app/main': 'two', '/app/uploads/seed': 'seed 2', '/app/cache/x': 'image 2' } };
  // It migrates the data the way the release before it cannot read, and never becomes healthy.
  images['app:bad'] = {
    healthy: false, files: { '/app/main': 'bad' },
    run: (put) => { put('/app/uploads/photo', 'CHANGED'); put('/app/uploads/new', 'left by the failed release'); },
  };

  await t.test('files in a listed folder survive a deploy, everything else is replaced, and the clone is deleted', async () => {
    const app = await deployed('Kept', 'app:1', [UPLOADS]);
    assert.deepEqual(await appFiles(app.id), { '/app/main': 'one', '/app/cache/x': 'image 1', '/app/uploads/seed': 'seed 1' });
    await write(app.id, '/app/uploads/photo', 'a photo');
    await write(app.id, '/app/cache/x', 'not in a listed folder');
    await deploy(app.id, 'app:2');
    await settled(app.id);
    assert.deepEqual(await appFiles(app.id), {
      '/app/main': 'two', '/app/cache/x': 'image 2', '/app/uploads/seed': 'seed 1', '/app/uploads/photo': 'a photo',
    });
    assert.equal((await read(app.id)).pvcName, app.pvcName, 'a deploy that works stays on its volume');
    assert.deepEqual((await view(app.id)).previousRelease?.sequence, 1);
    assert.deepEqual(told(app.id), []);
    await w.drop(app.id);
  });

  await t.test('a failed deploy brings back the previous release with the data from before it, once told', async () => {
    const app = await deployed('Returned', 'app:1', [UPLOADS]);
    await write(app.id, '/app/uploads/photo', 'a photo');
    const before = await appFiles(app.id);
    await deploy(app.id, 'app:bad', [UPLOADS, { name: 'more', path: '/app/more' }]);
    const back = await settled(app.id);
    assert.deepEqual(await appFiles(app.id), before);
    assert.equal(back.currentReleaseId, app.currentReleaseId);
    assert.equal(back.pvcName, `${app.pvcName}-r2`, 'the clone is the volume now');
    assert.equal(back.command, 'app:1');
    const seenView = await view(app.id);
    assert.deepEqual(seenView.folders, [{ ...UPLOADS, mounted: true }], 'the folder of the failed release is not kept');
    assert.equal(seenView.lastDeployFailure?.sequence, 2);
    assert.match(seenView.lastDeployFailure?.failure ?? '', /did not become healthy in time/);
    assert.deepEqual(told(app.id), ['RETURNED']);

    // From the clone the same works again, both ways, and there is still one volume.
    await deploy(app.id, 'app:bad');
    assert.equal((await settled(app.id)).pvcName, `${app.pvcName}-r3`);
    assert.deepEqual(await appFiles(app.id), before);
    await deploy(app.id, 'app:2');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/uploads/photo'], 'a photo');
    assert.equal((await view(app.id)).lastDeployFailure, null);
    assert.deepEqual(told(app.id), ['RETURNED', 'RETURNED']);
    await w.drop(app.id);
  });

  await t.test('a folder listed for the first time takes the running release’s files once, and one left out keeps its data', async () => {
    const app = await deployed('Folders', 'app:1');
    await write(app.id, '/app/uploads/photo', 'before any folder was listed');
    await deploy(app.id, 'app:2', [UPLOADS]);
    await settled(app.id);
    const filled = { '/app/uploads/seed': 'seed 1', '/app/uploads/photo': 'before any folder was listed' };
    assert.deepEqual(await appFiles(app.id), { '/app/main': 'two', '/app/cache/x': 'image 2', ...filled });

    await deploy(app.id, 'app:1', []);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/uploads/photo'], undefined);
    assert.deepEqual((await view(app.id)).folders, [{ ...UPLOADS, mounted: false }]);

    await deploy(app.id, 'app:2', [{ name: 'uploads', path: '/srv/uploads' }]);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/srv/uploads/photo'], 'before any folder was listed', 'the same data, at another path');
    assert.equal((await appFiles(app.id))['/app/uploads/seed'], 'seed 2');
    await assert.rejects(deploy(app.id, 'app:1', [{ name: 'files', path: '/srv/uploads' }]), /Use the name uploads/);
    assert.equal((await read(app.id)).state, 'RUNNING');
    await w.drop(app.id);
  });

  await t.test('a service from before this layout still deploys and returns, with nothing moved', async () => {
    const app = await deployed('Legacy', 'app:1');
    // As migration 2452 leaves it: one release, at rootfs/.
    const volume = w.volumeOf(app.pvcName);
    volume.roots = { rootfs: Object.values(volume.roots)[0] };
    await w.db.managedServiceRelease.updateMany({ where: { serviceId: app.id }, data: { rootDir: 'rootfs' } });
    await w.lifecycle().restart(w.caller, app.id);
    await settled(app.id);
    await write(app.id, '/app/main', 'changed in place');
    await deploy(app.id, 'app:bad');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/main'], 'changed in place');
    await deploy(app.id, 'app:2');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/main'], 'two');
    const { pvcName } = await read(app.id);
    assert.equal(w.volumeOf(pvcName).roots.rootfs['/app/main'], 'changed in place', 'it is still where it was');
    assert.deepEqual(Object.keys(w.volumeOf(pvcName).data), []);
    await w.drop(app.id);
  });

  await t.test('a return to the previous version changes the code only, and can itself fail', async () => {
    const app = await deployed('Manual', 'app:1', [UPLOADS]);
    await assert.rejects(w.lifecycle().rollback(w.caller, app.id), /no previous version/);
    await deploy(app.id, 'app:2');
    await settled(app.id);
    await write(app.id, '/app/uploads/photo', 'written on version 2');
    await w.lifecycle().rollback(w.caller, app.id);
    const back = await settled(app.id);
    const files = await appFiles(app.id);
    assert.equal(files['/app/main'], 'one');
    assert.equal(files['/app/uploads/photo'], 'written on version 2');
    assert.equal(back.pvcName, app.pvcName);
    const seenView = await view(app.id);
    assert.equal(seenView.previousRelease?.sequence, 2);
    assert.equal(seenView.lastDeployFailure, null);

    images['app:2'].healthy = false;
    await w.lifecycle().rollback(w.caller, app.id);
    await settled(app.id);
    images['app:2'].healthy = true;
    assert.deepEqual(await appFiles(app.id), files);
    assert.equal((await view(app.id)).previousRelease?.sequence, 2, 'the clone has the previous release too');
    await w.lifecycle().rollback(w.caller, app.id);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/main'], 'two');
    await w.drop(app.id);
  });

  await t.test('with no room for the clone nothing is changed, and one that is not made in time stops the deploy', async () => {
    const app = await deployed('Room', 'app:1', [UPLOADS]);
    const uid = (await read(app.id)).podUid;
    cluster.resourceQuota = { name: 'service-budget', hard: { persistentvolumeclaims: 1 } };
    await assert.rejects(deploy(app.id, 'app:2'), (error: { response?: { code?: string } }) => error.response?.code === 'SERVICE_NO_ROOM');
    const same = await read(app.id);
    assert.deepEqual([same.state, same.podUid, same.targetReleaseId], ['RUNNING', uid, app.targetReleaseId]);

    // The room goes between the check and the clone.
    cluster.resourceQuota = undefined;
    await deploy(app.id, 'app:2');
    cluster.resourceQuota = { name: 'service-budget', hard: { persistentvolumeclaims: 1 } };
    await settled(app.id);
    cluster.resourceQuota = undefined;
    assert.equal((await appFiles(app.id))['/app/main'], 'one');
    assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', /no room to copy/);

    // The clone is never provisioned: it is deleted, and the app is back on its own volume.
    cluster.autoBind = false;
    await deploy(app.id, 'app:2');
    await settled(app.id);
    cluster.autoBind = true;
    assert.equal((await read(app.id)).pvcName, app.pvcName);
    assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', /could not be copied in time/);
    await w.drop(app.id);
  });

  await t.test('a refused folder, a release that does not fit and a crashing one each return, with the reason', async () => {
    const app = await deployed('Reasons', 'app:1', [UPLOADS]);
    const reasons: [string, () => void, RegExp][] = [
      ['link', () => w.unpack({ exitCode: 4, message: 'FOLDER_REFUSED: uploads (/app/uploads): /app is a symbolic link. List the folder it leads to\n' }),
        /^A folder cannot be kept: uploads \(\/app\/uploads\): \/app is a symbolic link\. List the folder it leads to\.$/],
      ['size', () => w.unpack({ exitCode: 3, message: 'IMAGE_TOO_LARGE: 9 GiB\n' }), /does not fit on the app’s disk/],
      ['other', () => w.unpack({ exitCode: 1, message: 'UNPACK_FAILED: secret detail\n' }), /could not be prepared\.$/],
    ];
    for (const [name, arrange, why] of reasons) {
      arrange();
      await deploy(app.id, 'app:2');
      await w.until(app.id, (row) => row.returnedFromReleaseId !== null);
      w.unpack(null);
      await settled(app.id);
      assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', why, name);
      assert.equal((await appFiles(app.id))['/app/main'], 'one', name);
    }
    await deploy(app.id, 'app:bad');
    for (let lost = 0; lost < 5;) {
      await w.pass(app.id);
      if ((await read(app.id)).podUid) { cluster.remove('pods', serviceRunPodName(app.id)); lost++; await w.pass(app.id); }
    }
    await settled(app.id);
    assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', /failed five times/);
    assert.equal((await appFiles(app.id))['/app/uploads/new'], undefined);
    await w.drop(app.id);
  });

  await t.test('stopped or deleted in the middle of a deploy', async () => {
    const app = await deployed('Stopped', 'app:1', [UPLOADS]);
    await write(app.id, '/app/uploads/photo', 'a photo');
    const before = await appFiles(app.id);
    for (const passes of [0, 1, 2, 4, 8]) {
      await deploy(app.id, 'app:bad');
      for (let i = 0; i < passes; i++) await w.pass(app.id);
      await w.lifecycle().stop(w.caller, app.id);
      const stopped = await settled(app.id, 'STOPPED');
      assert.equal(stopped.targetReleaseId, app.currentReleaseId, `after ${passes} passes`);
      await w.lifecycle().startService(w.caller, app.id);
      await settled(app.id);
      assert.deepEqual(await appFiles(app.id), before, `after ${passes} passes`);
    }
    await deploy(app.id, 'app:bad');
    for (let i = 0; i < 5; i++) await w.pass(app.id);
    assert.ok((await read(app.id)).snapshotPvcName);
    await w.drop(app.id);
  });

  await t.test('a volume no longer used is deleted once it is free, however often that fails, and for a stopped app too', async () => {
    const app = await deployed('Cleanup', 'app:1', [UPLOADS]);
    cluster.inject({ op: 'delete', kind: 'persistentvolumeclaims', mode: 'status', status: 500, times: 3 });
    await deploy(app.id, 'app:2');
    await w.until(app.id, (row) => row.state === 'RUNNING');
    await w.pass(app.id);
    assert.deepEqual((await read(app.id)).retiredPvcNames, [`${app.pvcName}-r2`]);
    await settled(app.id);
    await appFiles(app.id);

    // After a return the old volume is still attached to a node: it is left until it is free.
    await deploy(app.id, 'app:bad');
    const old = cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', app.pvcName)!.spec.volumeName!;
    await w.until(app.id, (row) => row.returnedFromReleaseId !== null);
    cluster.autoDetach = false;
    await w.until(app.id, (row) => row.state === 'RUNNING');
    for (let i = 0; i < 3; i++) await w.pass(app.id);
    const attached = [...cluster.volumeAttachments.values()].some((a) => a.spec.source.persistentVolumeName === old);
    assert.equal((await read(app.id)).retiredPvcNames.includes(app.pvcName), attached);
    cluster.autoDetach = true;
    cluster.detach(old);
    await settled(app.id);

    cluster.inject({ op: 'delete', kind: 'persistentvolumeclaims', mode: 'status', status: 500, times: 1 });
    await deploy(app.id, 'app:1');
    await w.until(app.id, (row) => row.state === 'RUNNING');
    await w.lifecycle().stop(w.caller, app.id);
    await settled(app.id, 'STOPPED');
    await w.drop(app.id);
  });

  await t.test('a promoted sandbox: the previous release gives way when both do not fit, and a refused folder is told', async () => {
    await w.world.sweepNow();
    const source = await w.world.running(w.owner.id, null);
    w.world.cluster.mutate<Pod>('pods', source.podName!, (pod) => {
      pod.status = { ...pod.status, phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] };
    });
    w.world.cluster.onExec = (exec) => {
      exec.stdout(JSON.stringify({ '/app/main': 'promoted', '/app/uploads/seed': 'from the sandbox' }));
      exec.exit(0);
    };
    images.serve = { files: {} };
    const app = await deployed('Promoted', 'app:1', [UPLOADS]);
    w.imports.push({ exitCode: 3, stderr: 'IMAGE_TOO_LARGE' });
    await w.lifecycle().deploy(w.caller, app.id, { from: { sandboxId: source.id }, command: 'serve' });
    await settled(app.id);
    assert.deepEqual(w.importCommands.map((command) => command.includes('--drop-previous')), [false, true]);
    assert.deepEqual(await appFiles(app.id), { '/app/main': 'promoted', '/app/uploads/seed': 'seed 1' });
    assert.equal((await view(app.id)).previousRelease, null, 'its files are gone, so nothing offers it');
    await assert.rejects(w.lifecycle().rollback(w.caller, app.id), /no previous version/);

    w.imports.push({ exitCode: 4, stderr: 'orbit-sandbox-init: FOLDER_REFUSED: uploads (/app/uploads): /app/uploads is not a folder\n' });
    await w.lifecycle().deploy(w.caller, app.id, { from: { sandboxId: source.id }, command: 'serve' });
    await settled(app.id);
    assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', /^A folder cannot be kept: uploads .* is not a folder\.$/);
    await w.drop(app.id);
  });

  await t.test('an apiserver that dies at any point of a deploy leaves nothing the next one cannot finish', async (t2) => {
    let points = 0;
    w.passEvery(20 * SECOND);
    for (const [image, outcome] of [['app:2', 'two'], ['app:bad', 'one']] as const) {
      const app = await deployed(`Crash ${image}`, 'app:1', [UPLOADS]);
      await write(app.id, '/app/uploads/photo', 'a photo');
      for (const when of ['before', 'after'] as const) {
        for (let change = 1; ; change++) {
          assert.ok(change < 80, 'a deploy ends');
          await deploy(app.id, image);
          const life = w.restart({ change, when });
          for (let i = 0; i < 110 && !life.dead; i++) {
            await w.pass(app.id);
            const row = await read(app.id);
            if (row.state === 'RUNNING' && !row.retiredPvcNames.length) break;
          }
          const died = life.dead;
          w.restart();
          await settled(app.id);
          const files = await appFiles(app.id);
          assert.equal(files['/app/main'], outcome, `${image}: died ${when} change ${change}`);
          assert.equal(files['/app/uploads/photo'], 'a photo', `${image}: died ${when} change ${change}`);
          assert.equal(files['/app/uploads/new'], undefined);
          if (!died) break;
          points++;
        }
      }
      await w.drop(app.id);
    }
    t2.diagnostic(`${points} points at which an apiserver died`);
    assert.ok(points >= 40, `${points} points`);
  });

  await t.test('a cluster that fails at each change of a deploy, once made and once not, ends the same', async () => {
    w.passEvery(20 * SECOND);
    for (const [image, outcome] of [['app:2', 'two'], ['app:bad', 'one']] as const) {
      const app = await deployed(`Fault ${image}`, 'app:1', [UPLOADS]);
      await write(app.id, '/app/uploads/photo', 'a photo');
      for (const op of ['create', 'delete', 'get', 'exec', 'listVolumeAttachments'] as const) {
        for (const mode of op === 'create' || op === 'delete' ? ['commit-then-timeout', 'status', 'unreachable'] as const : ['status', 'unreachable'] as const) {
          for (const skip of [0, 1, 2, 5, 9]) {
            await deploy(app.id, image);
            for (let i = 0; i < skip; i++) await w.pass(app.id);
            cluster.inject({ op, mode, ...(mode === 'status' ? { status: 500 } : {}), times: 2 });
            await settled(app.id);
            cluster.clearFaults();
            const files = await appFiles(app.id);
            assert.deepEqual([files['/app/main'], files['/app/uploads/photo']], [outcome, 'a photo'], `${image}: ${op} ${mode} after ${skip} passes`);
          }
        }
      }
      await w.drop(app.id);
    }
  });

});
