/**
 * A real PostgreSQL migrated from empty, and a fake services namespace whose API server sends every Pod and exec through
 * the real admission, for the specs of the copies an App has outside the cluster.
 *
 * The backup Pod here speaks the supervisor's own protocol (src/sandbox-init/service_backup.go, service_wal.go) with a
 * repository that is one object for each folder. The bucket refuses to delete or overwrite an object for 15 days, as the
 * real one does.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { ManagedService } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster, type FakeExec } from './fake-kube-client';
import { testManagedRunnerProfile } from './managed-runner-profile.fixture';
import { asTheApiServerSendsIt, POSTGRES, sandboxWorld } from './sandbox-world';
import type { PersistentVolumeClaim, Pod, SandboxKubeClient } from '../managed-runners/kube-client';
import { reviewServiceExecAdmission, reviewServicePodAdmission } from '../managed-runners/managed-runner-admission.controller';
import { serviceBackupPodName, servicePvcName, serviceRunPodName } from '../managed-runners/managed-service-pods';
import type { ServiceBackupBucket } from '../managed-runners/service-backup-bucket';
import { ServiceBackups } from '../managed-runners/service-backups';
import { ServiceControl } from '../managed-runners/service-control';
import type { ServiceFolder } from '../managed-runners/service-folders';
import { ServiceLifecycle, type ServiceNotice } from '../managed-runners/service-lifecycle';
import { ServiceSweep } from '../managed-runners/service-sweep';

export const URL = process.env.COORDINATOR_PG_URL;
const GATE = { enabled: true, problem: null };
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const UPLOADS: ServiceFolder = { name: 'uploads', path: '/app/uploads', component: 'web' };
export const RECORDS: ServiceFolder = { name: 'records', path: '/app/records', component: 'web' };

type Files = Record<string, string>;
/** A database writes to its folder, and to a log. `/.next` is the number of the segment it is in. */
interface Change { at: number; file: string; value: string | null }
interface Volume { roots: Record<string, Files>; data: Record<string, Files>; open: Change[]; finished: { name: string; at: number; body: string }[] }
export const DATABASE = 'db-data';
const segmentName = (n: number) => `0000000100000000${n.toString(16).toUpperCase().padStart(8, '0')}`;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
interface LogJob { op: string; folder?: string; keep?: boolean; segments?: string[]; target?: string }
type Ask = (request: Record<string, unknown>) => Promise<{ url?: string; error?: string }>;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function backupWorld(t: TestContext, email: string) {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const previousKey = process.env.PROVIDER_SECRET_KEY;
  process.env.PROVIDER_SECRET_KEY = '33'.repeat(32);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  t.after(async () => {
    if (previousKey === undefined) delete process.env.PROVIDER_SECRET_KEY;
    else process.env.PROVIDER_SECRET_KEY = previousKey;
    await db.$disconnect();
  });
  await verifyCoordinatorPgIdentity(sql);
  await sql.end();

  const world = await sandboxWorld(db, { previews: true });
  const now = () => world.clock.now;
  const profile = { ...world.profile, services: testManagedRunnerProfile({ sandbox: true, services: true }).services! };
  const cluster = new FakeKubeCluster(profile.services.context.namespace);
  const kube = cluster.sandboxClient({ username: profile.services.context.username });
  cluster.admission = (req) => reviewServicePodAdmission(prisma, profile, GATE, asTheApiServerSendsIt(req));

  // ---- The bucket ----
  const objects = new Map<string, { body: string; at: Date }>();
  const storage = {
    /** What an upload is answered instead. */ refuses: null as string | null, corrupt: false, uploads: 0,
    /** The one access key that signs for it. */ key: 'key-1',
    /** Whether a version that is started becomes healthy. */ starts: true,
    /** What the visits to a database's log are told of the disk. */ free: 0.9,
    /** Called at each upload, for what happens in the middle of a copy. */ onUpload: null as null | (() => Promise<void>),
  };
  const bucket: ServiceBackupBucket = {
    signPut: (key) => ({ url: `put:${storage.key}:${key}`, headers: {} }),
    signGet: (method, key) => ({ url: `${method.toLowerCase()}:${storage.key}:${key}`, headers: {} }),
    list: async (prefix) => [...objects].filter(([key]) => key.startsWith(prefix)).map(([key, { body }]) => ({ key, size: body.length })),
    remove: async (key) => {
      if (now().getTime() - objects.get(key)!.at.getTime() < 15 * DAY) return false;
      return objects.delete(key);
    },
  };

  // ---- The volumes ----
  const volumes = new Map<string, Volume>();
  const claimOf = (name: string) => cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', name);
  const volumeOf = (name: string): Volume => volumes.get(claimOf(name)!.metadata.uid!)!;
  const claims = kube.persistentVolumeClaims;
  const serviceKube: SandboxKubeClient = {
    ...kube,
    persistentVolumeClaims: {
      ...claims,
      create: async (claim, options) => {
        const made = await claims.create(claim, options);
        const source = claim.spec.dataSource?.name;
        if (!options?.dryRun) volumes.set(made.metadata.uid!, source ? structuredClone(volumeOf(source)) : { roots: {}, data: {}, open: [], finished: [] });
        return made;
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
  const mountOf = (pod: Pod) => {
    const { claimName } = (pod.spec.volumes as { persistentVolumeClaim?: { claimName: string } }[]).find((v) => v.persistentVolumeClaim)!.persistentVolumeClaim!;
    const readOnly = (pod.spec.containers as { volumeMounts: { readOnly?: boolean }[] }[])[0].volumeMounts[0].readOnly === true;
    return { claimName, readOnly };
  };

  // ---- The database ----
  const apply = (files: Files, { file, value }: Change) => { if (value === null) delete files[file]; else files[file] = value; };
  /** As archive_timeout does: a segment is finished a minute after its first change. */
  const finish = (volume: Volume) => {
    if (!volume.open.length || now().getTime() - volume.open[0].at < MINUTE) return;
    const n = Number(volume.data[DATABASE]['/.next'] ?? 1);
    volume.finished.push({ name: segmentName(n), at: now().getTime(), body: JSON.stringify(volume.open) });
    volume.data[DATABASE]['/.next'] = String(n + 1);
    volume.open = [];
  };
  const write = async (id: string, file: string, value: string | null) => {
    const volume = volumeOf((await db.managedService.findUniqueOrThrow({ where: { id } })).pvcName);
    const change = { at: now().getTime(), file, value };
    apply(volume.data[DATABASE], change);
    volume.open.push(change);
  };
  /** src/sandbox-init/service_wal.go, in the run Pod and in the backup Pod. */
  const logJob = async (exec: FakeExec, volume: Volume, job: LogJob, ask: Ask) => {
    assert.equal(job.folder, DATABASE);
    if (job.op === 'wal') {
      finish(volume);
      const shipped: string[] = [];
      let failure: string | undefined;
      for (const { name, body } of [...volume.finished]) {
        const { url } = await ask({ op: 'put', type: 'wal', name, size: body.length, sha256: sha256(body) });
        const key = url!.slice(`put:${storage.key}:`.length);
        if (storage.refuses) failure = `PUT wal answered ${storage.refuses}`;
        else if (objects.has(key) && objects.get(key)!.body !== body) failure = 'PUT wal: the storage has another segment of this name';
        if (failure) break;
        if (!objects.has(key)) objects.set(key, { body, at: now() });
        shipped.push(name);
        if (!job.keep) volume.finished = volume.finished.filter((segment) => segment.name !== name);
      }
      const waiting = volume.finished.filter(({ name }) => !shipped.includes(name));
      assert.equal((await ask({ op: 'get', type: 'wal', name: segmentName(1) })).error, 'refused', 'the app’s Pod reads nothing back');
      return {
        shipped, waiting: waiting.length, oldestAgeMs: waiting.length ? now().getTime() - waiting[0].at : 0,
        freeBytes: storage.free * 1000, totalBytes: 1000, failure,
      };
    }
    const files = volume.data[DATABASE];
    let next = Number(files['/.next'] ?? 1);
    let segments = 0;
    let last: number | undefined;
    let past = false;
    for (; !past && job.segments!.includes(segmentName(next)); next++, segments++) {
      const { url } = await ask({ op: 'get', type: 'wal', name: segmentName(next) });
      for (const change of JSON.parse(objects.get(url!.slice(`get:${storage.key}:`.length))!.body) as Change[]) {
        past ||= job.target !== undefined && change.at > Date.parse(job.target);
        if (!past) { apply(files, change); last = change.at; }
      }
    }
    if (!past && job.segments!.some((name) => name > segmentName(next))) throw new Error('a part of the database\'s log is missing');
    files['/.next'] = String(next);
    volume.open = [];
    volume.finished = [];
    return { segments, ...(last ? { recoveredTo: new Date(last).toISOString() } : {}) };
  };

  // ---- The Pods ----
  const jobs: { op: string; claim: string; checksums: boolean }[] = [];
  const backupPod = async (exec: FakeExec) => {
    let read = 0;
    const line = async () => {
      for (;;) {
        const lines = Buffer.concat(exec.stdin).toString().split('\n');
        if (lines.length - 1 > read) return JSON.parse(lines[read++]);
        if (exec.closed) throw new Error('closed');
        await tick();
      }
    };
    const job = await line() as LogJob & { op: string; password: string; roots?: string[]; checksums?: boolean; snapshot?: string; folders?: string[]; listed?: string[] };
    const { claimName, readOnly } = mountOf(cluster.object<Pod>('pods', exec.pod)!);
    jobs.push({ op: job.op, claim: claimName, checksums: job.checksums ?? false });
    const volume = volumeOf(claimName);
    let id = 0;
    const ask = async (request: Record<string, unknown>) => {
      exec.stdout(`${JSON.stringify({ id: ++id, ...request })}\n`);
      const answer = await line() as { id: number; url?: string; error?: string; objects?: { name: string }[] };
      assert.equal(answer.id, id);
      return answer;
    };
    const put = async (type: string, body: string) => {
      const name = sha256(body);
      const { url } = await ask({ op: 'put', type, name, size: body.length, sha256: name });
      await storage.onUpload?.();
      if (!cluster.object('pods', exec.pod)) exec.lose();
      if (exec.closed || !cluster.object('pods', exec.pod)) throw new Error('the Pod is gone');
      if (storage.refuses) throw new Error(`backup: restic failed with exit code 1; storage: PUT ${type} answered ${storage.refuses}`);
      const key = url!.slice(`put:${storage.key}:`.length);
      storage.uploads++;
      if (!objects.has(key)) objects.set(key, { body, at: now() });
      return name;
    };
    const get = async (type: string, name: string) => {
      const { url } = await ask({ op: 'get', type, name });
      return objects.get(url!.slice(`get:${storage.key}:`.length))!.body;
    };
    const seal = (value: unknown) => JSON.stringify({ key: sha256(job.password), value });
    const open = (body: string) => {
      const { key, value } = JSON.parse(body) as { key: string; value: unknown };
      if (key !== sha256(job.password)) throw new Error('wrong password');
      return value;
    };
    const folder = (name: string) => {
      const files = volume.data[name];
      return {
        name, files: Object.keys(files).length, bytes: Object.values(files).join('').length,
        ...(job.checksums ? { sha256: sha256(JSON.stringify(Object.entries(files).sort())) } : {}),
      };
    };
    // Whatever the job, nothing gets a URL for another set, for a delete, or for another kind of object.
    for (const bad of [{ op: 'get', type: 'data', name: '../x' }, { op: 'delete', type: 'config' }, { op: 'list', type: 'locks' }]) {
      assert.equal((await ask(bad)).error, 'refused', JSON.stringify(bad));
    }
    let result: Record<string, unknown>;
    if (job.op === 'wal' || job.op === 'recover') {
      assert.equal(job.op === 'recover' || job.keep === true, exec.command[1] === 'service-backup');
      result = await logJob(exec, volume, job, ask);
    } else if (job.op === 'backup') {
      assert.ok(readOnly, 'a copy cannot write to what it copies');
      const names = Object.keys(volume.data).sort();
      const tree: Record<string, string> = {};
      for (const name of names) tree[`data/${name}`] = await put('data', seal(volume.data[name]));
      for (const root of job.roots!) tree[root] = await put('data', seal(volume.roots[root]));
      result = { snapshot: await put('snapshots', seal(tree)), addedBytes: 1, folders: names.map(folder) };
    } else {
      assert.equal((await ask({ op: 'put', type: 'data', name: 'a'.repeat(64), size: 1, sha256: 'a'.repeat(64) })).error, 'refused', 'a restore writes nothing');
      const tree = open(await get('snapshots', job.snapshot!)) as Record<string, string>;
      for (const root of job.roots ?? []) volume.roots[root] = open(await get('data', tree[root])) as Files;
      for (const name of job.folders ?? []) {
        volume.data[name] = open(await get('data', tree[`data/${name}`])) as Files;
        if (storage.corrupt) for (const file of Object.keys(volume.data[name])) volume.data[name][file] = volume.data[name][file].toUpperCase();
      }
      result = { addedBytes: 0, folders: (job.folders ?? []).map(folder) };
      for (const name of job.listed ?? []) volume.data[name] ??= {};
    }
    exec.stdout(`${JSON.stringify({ result })}\n`);
    exec.exit(0);
  };
  const running = new Set<FakeExec>();
  cluster.onExec = (exec) => {
    if (exec.closed) return;
    if (exec.command[1] === 'service-backup' || exec.command[1] === 'service-wal') {
      if (running.has(exec)) return;
      running.add(exec);
      void backupPod(exec).catch((error: Error) => {
        if (exec.closed || !cluster.object('pods', exec.pod)) return;
        exec.stdout(`${JSON.stringify({ failure: error.message })}\n`);
        exec.exit(1);
      });
      return;
    }
    if (exec.command[2] === 'status') {
      exec.stdout(JSON.stringify({ service: { health: 'healthy' } }));
      return exec.exit(0);
    }
    if (!exec.stdinClosed) return void setImmediate(() => cluster.onExec!(exec));
    const pod = cluster.object<Pod>('pods', exec.pod);
    if (!pod) return exec.lose();
    const volume = volumeOf(mountOf(pod).claimName);
    const command = (pod.spec.containers as { command: string[] }[])[0].command;
    command.forEach((part, i) => { if (part === '--root') assert.ok(volume.roots[command[i + 1]], 'the version that runs is on the volume'); });
    command.forEach((part, i) => {
      if (part === '--folder') assert.ok(volume.data[command[i + 1].split('=')[0]], `FOLDER_MISSING: ${command[i + 1]}`);
    });
    exec.stdout(JSON.stringify({ state: storage.starts ? 'healthy' : 'starting', ingress: { pubKey: 'd'.repeat(64) }, roots: Object.keys(volume.roots) }));
    exec.exit(0);
  };
  const kubelet = () => {
    for (const pod of cluster.all<Pod>('pods')) {
      const name = pod.metadata.name!;
      if (pod.status?.phase !== 'Running') continue;
      if (name.endsWith('-unpack')) {
        const command = (pod.spec.containers as { command: string[] }[])[0].command;
        const volume = volumeOf(mountOf(pod).claimName);
        const root = command[command.indexOf('--root') + 1];
        volume.roots[root] = { '/app/main': (pod.spec.containers as { image: string }[])[0].image };
        command.forEach((part, i) => { if (part === '--folder' || part === '--image-folder') volume.data[command[i + 1].split('=')[0]] ??= {}; });
        cluster.stopPod(name);
      } else if (!pod.status.podIP) {
        cluster.mutate<Pod>('pods', name, (p) => {
          p.status = { phase: 'Running', podIP: '10.42.0.9', conditions: [{ type: 'Ready', status: 'True' }] };
        });
      }
    }
  };
  const containers = setInterval(kubelet, 5);
  t.after(() => clearInterval(containers));

  const notices: ServiceNotice[] = [];
  const apiserver = () => {
    const lifecycle = new ServiceLifecycle(db, serviceKube, world.lifecycle.kube, profile.sandbox!, profile.environmentId, {
      // `app:declares` has a VOLUME.
      resolve: async (ref) => ({ ...POSTGRES, digest: `sha256:${sha256(ref)}`, volumes: ref === 'app:declares' ? ['/var/lib/app'] : [] }),
    }, {
      enabled: true, backups: true, now, allowlist: new Set([email]),
      notify: async (_accountId, notice) => { notices.push(notice); },
    });
    const backups = new ServiceBackups(lifecycle, bucket, 1);
    return { lifecycle, backups, sweep: new ServiceSweep(lifecycle), control: new ServiceControl(prisma, lifecycle, backups) };
  };
  let server = apiserver();
  t.after(() => server.backups.close());
  const owner = await db.user.create({ data: { email, name: 'Owner' } });
  const caller = { accountId: owner.id, runnerId: null };

  const read = (id: string) => db.managedService.findUniqueOrThrow({ where: { id } });
  const pass = async (ms = 5_000) => {
    world.clock.now = new Date(now().getTime() + ms);
    await server.sweep.sweep();
    kubelet();
    await server.backups.sweep();
    await server.backups.idle();
  };
  const until = async (id: string, done: (row: ManagedService) => boolean | Promise<boolean>, most = 60): Promise<ManagedService> => {
    for (let i = 0; i < most && !(await done(await read(id))); i++) await pass();
    const row = await read(id);
    assert.ok(await done(row), `${row.state} ${row.failure} ${row.healthDetail}`);
    return row;
  };
  const calm = (id: string) => until(id, (row) => row.state === 'RUNNING' && !row.retiredPvcNames.length && !row.backupClaims.length && !row.backupLeaseId);
  /** The only app: an account has at most three. */
  const app = async (name: string, folders: ServiceFolder[], image = 'app:1', database = false) => {
    for (const { id } of await db.managedService.findMany({ where: { accountId: owner.id, deletedAt: null } })) {
      await server.lifecycle.delete(caller, id);
      await until(id, (row) => row.deletedAt !== null);
      assert.deepEqual(held(id), [], 'a deleted app leaves no volume');
    }
    const web = { from: { image }, command: image, port: 8080, folders: folders.map(({ name, path }) => ({ name, path })) };
    return calm((await server.lifecycle.create(caller, database
      ? { name, components: [{ name: 'web', user: '1000', ...web }, { name: 'db', preset: 'postgres' }] } : { ...web, name, folders })).id);
  };
  const data = async (id: string) => volumeOf((await read(id)).pvcName).data;
  const copies = (id: string) => db.managedServiceBackup.findMany({ where: { serviceId: id }, orderBy: { startedAt: 'asc' }, include: { set: true } });
  const held = (id: string) => cluster.all<PersistentVolumeClaim>('persistentvolumeclaims').map((c) => c.metadata.name!).filter((n) => n.startsWith(servicePvcName(id)));
  return {
    write, db, world, cluster, objects, storage, jobs, notices, owner, caller, read, pass, until, calm, app, data, copies, held, volumeOf, volumes, bucket,
    server: () => server,
    /** The next apiserver process. The one before it writes nothing more. */
    restart: async () => { const old = server; server = apiserver(); await old.backups.close(); },
    view: (id: string) => server.control.get(caller, id),
    told: (id: string, from = 0) => notices.slice(from).filter((n) => n.serviceId === id).map((n) => n.kind),
    /** Goes through time in steps the sweep makes copies in. */
    live: async (ms: number, step = 15 * MINUTE) => { for (let left = ms; left > 0; left -= step) await pass(Math.min(step, left)); },
    /**
     * The end of the server that has Orbit's database, and a new one with a copy of it: other files, and other connections.
     * What `since` does happens after the copy was taken, so the new server does not know of it.
     */
    replaceHost: async (since: () => Promise<void>) => {
      const admin = async (...statements: string[]) => {
        await db.$disconnect();
        const client = new Client({ connectionString: Object.assign(new global.URL(URL!), { pathname: '/postgres' }).href });
        await client.connect();
        for (const statement of statements) await client.query(statement);
        await client.end();
      };
      const name = process.env.COORDINATOR_PG_EXPECTED_DATABASE!;
      await server.backups.close();
      await admin(`CREATE DATABASE "${name}_archive" TEMPLATE "${name}"`);
      server = apiserver();
      await since();
      await server.backups.close();
      await admin(`DROP DATABASE "${name}"`, `ALTER DATABASE "${name}_archive" RENAME TO "${name}"`);
      server = apiserver();
    },
    destroy: async (id: string) => {
      const { pvcName } = await read(id);
      cluster.remove('pods', serviceRunPodName(id));
      cluster.remove('persistentvolumeclaims', pvcName);
    },
  };
}
