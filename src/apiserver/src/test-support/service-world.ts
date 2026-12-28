/**
 * Hosted services over a real PostgreSQL and a fake services namespace, whose API server sends every Pod and exec through
 * the real admission. The namespace's volumes hold files here: a clone copies them, and the unpack and run Pods do to them
 * what src/sandbox-init/service_volume.go does, from the arguments they are given. That file's own tests hold it to this.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { ManagedService, ManagedServiceState, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster, type FakeExec } from './fake-kube-client';
import { testManagedRunnerProfile } from './managed-runner-profile.fixture';
import { asTheApiServerSendsIt, POSTGRES, sandboxWorld } from './sandbox-world';
import type { PersistentVolumeClaim, Pod, SandboxKubeClient } from '../managed-runners/kube-client';
import { reviewServiceExecAdmission, reviewServicePodAdmission } from '../managed-runners/managed-runner-admission.controller';
import type { ComponentInput } from '../managed-runners/service-components';
import { serviceCopyPodName, servicePvcName, serviceRunPodName, serviceUnpackPodName } from '../managed-runners/managed-service-pods';
import { ServiceControl } from '../managed-runners/service-control';
import type { ServiceFolder } from '../managed-runners/service-folders';
import { ServiceLifecycle, type ServiceNotice } from '../managed-runners/service-lifecycle';
import { ServiceSweep } from '../managed-runners/service-sweep';

const GATE = { enabled: true, problem: null };
const SECOND = 1_000;

export type Files = Record<string, string>;
/** A volume: the root of each release on it, and its data area. */
interface Volume { roots: Record<string, Files>; data: Record<string, Files> }

const under = (files: Files, path: string): Files => Object.fromEntries(
  Object.entries(files).filter(([file]) => file.startsWith(`${path}/`)).map(([file, content]) => [file.slice(path.length), content]));

export function volumeArgs(command: string[]) {
  const all = (flag: string) => command.flatMap((part, i) => (part === flag ? [command[i + 1]] : []));
  const folder = (value: string) => ({ name: value.split('=')[0], path: value.split('=')[1] });
  return {
    root: all('--root')[0], previous: all('--previous-root')[0], keep: all('--keep-root'), drop: command.includes('--drop-previous'),
    folders: all('--folder').map(folder), imageFolders: all('--image-folder').map(folder),
  };
}

/** The arguments of each component in a run Pod's command. */
function componentArgs(command: string[]): Map<string, string[]> {
  const starts = command.flatMap((part, i) => (part === '--component' ? [i] : []));
  return new Map(starts.map((at, i) => [command[at + 1], command.slice(at + 2, starts[i + 1])]));
}

/** What unpack-release and import-release do (service_volume.go, populate). `links`: paths that are symbolic links. */
function populate(volume: Volume, command: string[], image: Files, links: string[] = []): string {
  const { root, previous, keep, drop, ...args } = volumeArgs(command);
  const skipped = args.imageFolders.filter(({ name, path }) => links.includes(path) && !volume.data[name]);
  const folders = [...args.folders, ...args.imageFolders.filter((folder) => !skipped.includes(folder))];
  for (const name of Object.keys(volume.roots)) if (![root, previous, ...keep].includes(name)) delete volume.roots[name];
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
  return skipped.map(({ name, path }) => `FOLDER_SKIPPED: ${name} (${path}): ${path} is a symbolic link. List the folder it leads to`).join('\n');
}

class Crash extends Error {}
const digestOf = (ref: string): string => `sha256:${createHash('sha256').update(ref).digest('hex')}`;

/** What the lifecycle sends a run Pod's supervisor. */
export interface Configuration {
  release: string;
  public: string;
  components: {
    name: string; user?: string; command: string[]; cwd?: string; port: number; health?: string; stopSignal?: string; dependsOn: string[];
    env: string[]; environment: Record<string, string>; secrets: Record<string, string>;
  }[];
}

export async function serviceWorld(t: TestContext) {
  const URL = process.env.COORDINATOR_PG_URL;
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
  const images: Record<string, { files: Files; env?: string[]; user?: string; workingDir?: string; volumes?: string[]; links?: string[]; run?: (write: (path: string, content: string) => void) => void; healthy?: boolean }> = {};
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
    const gib = (name: string) => Number.parseInt(claimOf(name)!.spec.resources!.requests!.storage!, 10);
    if (source) assert.ok(gib(name) >= gib(source), 'a clone is never smaller than its source, which the storage refuses');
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

  const claimNameOf = (pod: Pod) => (pod.spec.volumes as { persistentVolumeClaim?: { claimName: string } }[])
    .find((v) => v.persistentVolumeClaim)!.persistentVolumeClaim!.claimName;
  const claimFor = (pod: Pod) => claimOf(claimNameOf(pod))!;
  const podVolume = (pod: Pod) => volumeOf(claimNameOf(pod));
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
  const configured: (Configuration & { podUid: string })[] = [];
  /** What the supervisor says of each component, when not that it is well. */
  const unwell = new Map<string, string>();
  /** What it says of the disk, when it says anything: the part that is used, and by which folders. */
  const disk: { used: number | null; folders?: Record<string, number> } = { used: null };
  const logCommands: string[][] = [];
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
      const components = [...componentArgs(commandOf(pod)).keys()].map((name) => ({
        name, health: unwell.has(name) ? 'unhealthy' : 'healthy', healthDetail: unwell.get(name) ?? '',
      }));
      const ill = components.find(({ health }) => health === 'unhealthy');
      const totalBytes = Number.parseInt(claimFor(pod).spec.resources!.requests!.storage!, 10) * 2 ** 30;
      const usage = disk.used === null ? {} : {
        disk: { totalBytes, usedBytes: Math.round(totalBytes * disk.used) },
        ...(disk.folders ? { folders: Object.entries(disk.folders).map(([name, bytes]) => ({ name, bytes })) } : {}),
      };
      exec.stdout(JSON.stringify({ ...usage, service: { health: ill ? 'unhealthy' : 'healthy', healthDetail: ill && `${ill.name}: ${ill.healthDetail}`, components } }));
      return exec.exit(0);
    }
    if (exec.command[2] === 'service-logs') {
      // A program that writes everything it has been given.
      logCommands.push(exec.command);
      exec.stdout(JSON.stringify({ data: JSON.stringify(configured.at(-1)) }));
      return exec.exit(0);
    }
    if (!exec.stdinClosed) return void setImmediate(() => cluster.onExec!(exec));
    if (exec.command[1] === 'import-release') {
      populate(podVolume(pod), exec.command, JSON.parse(Buffer.concat(exec.stdin).toString()) as Files);
      return exec.exit(0);
    }
    const volume = podVolume(pod);
    const configuration = JSON.parse(Buffer.concat(exec.stdin).toString()) as Configuration;
    const parts = componentArgs(commandOf(pod));
    assert.deepEqual(configuration.components.map(({ name }) => name).sort(), [...parts.keys()].sort(), 'the Pod has the files of every component');
    const first = !started.has(pod.metadata.uid!);
    if (first) {
      started.add(pod.metadata.uid!);
      configured.push({ ...configuration, podUid: pod.metadata.uid! });
    }
    let healthy = true;
    for (const { name, command } of configuration.components) {
      const { root, folders } = volumeArgs(parts.get(name)!);
      // A preset's own script stands for its image.
      const image = images[command[2]] ?? images[name];
      seen(volume, parts.get(name)!);
      if (image.healthy === false) healthy = false;
      if (!first) continue;
      image.run?.((path, content) => {
        const folder = folders.find((f) => path.startsWith(`${f.path}/`));
        if (folder) volume.data[folder.name][path.slice(folder.path.length)] = content;
        else volume.roots[root][path] = content;
      });
    }
    exec.stdout(JSON.stringify({
      state: healthy ? 'healthy' : 'starting', ...(configuration.public ? { ingress: { pubKey: 'd'.repeat(64) } } : {}), roots: Object.keys(volume.roots),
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
      networkPolicies: wrap(serviceKube.networkPolicies), growPersistentVolumeClaim: change(serviceKube.growPersistentVolumeClaim),
      // A release that is never healthy is asked again and again: the first three times are enough.
      exec: (...args) => (life.execs++ < 3 ? change : read)(serviceKube.exec)(...args), listVolumeAttachments: read(serviceKube.listVolumeAttachments),
    };
    const lifecycle = new ServiceLifecycle(mine, dying, world.lifecycle.kube, profile.sandbox!, profile.environmentId, {
      resolve: async (ref) => {
        const { env, workingDir, user, volumes } = images[ref] ?? {};
        return { ...POSTGRES, digest: digestOf(ref), env: env ?? POSTGRES.env, workingDir: workingDir ?? POSTGRES.workingDir, user: user ?? null, volumes };
      },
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
          const image = Object.entries(images).find(([ref]) => digestOf(ref) === digest)![1];
          const message = populate(podVolume(pod), commandOf(pod), image.files, image.links);
          cluster.stopPod(name);
          if (message) cluster.mutate<Pod>('pods', name, (p) => { p.status!.containerStatuses![0].state!.terminated!.message = message; });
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
  const deployedApp = async (name: string, components: ComponentInput[], requires = false) => {
    const made = await server.lifecycle.create(caller, { components, name });
    return requires ? made : settled(made.id);
  };
  const deploy = (id: string, image: string, folders?: ServiceFolder[]) =>
    server.lifecycle.deploy(caller, id, { from: { image }, command: image, folders });
  const partOf = (id: string, component: string) => componentArgs(commandOf(cluster.object<Pod>('pods', serviceRunPodName(id))!)).get(component)!;
  /** What a component of the running app sees, and the only volume the app has. */
  const appFiles = async (id: string, component = 'web'): Promise<Files> => {
    const row = await read(id);
    const held = cluster.all<PersistentVolumeClaim>('persistentvolumeclaims').map((claim) => claim.metadata.name!).filter((name) => name.startsWith(servicePvcName(id)));
    assert.deepEqual(held, [row.pvcName], 'one volume is left');
    const pod = cluster.object<Pod>('pods', serviceRunPodName(id));
    assert.ok(pod, 'the app runs');
    return seen(podVolume(pod), partOf(id, component));
  };
  const write = async (id: string, path: string, content: string, component = 'web') => {
    const { root, folders } = volumeArgs(partOf(id, component));
    const folder = folders.find((f) => path.startsWith(`${f.path}/`));
    const volume = volumeOf((await read(id)).pvcName);
    if (folder) volume.data[folder.name][path.slice(folder.path.length)] = content;
    else volume.roots[root][path] = content;
  };
  const view = (id: string) => new ServiceControl(prisma, server.lifecycle).get({ accountId: owner.id, runnerId: null }, id);
  const drop = async (id: string) => {
    await server.lifecycle.delete(caller, id);
    await until(id, (row) => row.state === 'DELETED' && row.deletedAt !== null);
    assert.deepEqual(cluster.all<PersistentVolumeClaim>('persistentvolumeclaims').filter((c) => c.metadata.name!.startsWith(servicePvcName(id))), []);
  };
  return {
    db, world, cluster, volumes, volumeOf, images, imports, importCommands, notices, owner, caller, read, pass, until, settled, deployed, deployedApp, deploy, configured, unwell, disk, logCommands, partOf, prisma, appFiles, write, view, drop,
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
