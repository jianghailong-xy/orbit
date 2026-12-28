/**
 * Copies of the folders an App keeps, outside the cluster, and their restore (docs/cloud-services-design.md §9.8), over a
 * real PostgreSQL migrated from empty and a fake services namespace whose API server sends every Pod and exec through the
 * real admission:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-backups.pg.spec.ts
 *
 * The backup Pod here speaks the supervisor's own protocol (src/sandbox-init/service_backup.go) with a repository that is
 * one object for each folder. The bucket refuses to delete or overwrite an object for 15 days, as the real one does.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import type { ManagedService } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster, type FakeExec } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { asTheApiServerSendsIt, POSTGRES, sandboxWorld } from '../test-support/sandbox-world';
import type { PersistentVolumeClaim, Pod, SandboxKubeClient } from './kube-client';
import { reviewServiceExecAdmission, reviewServicePodAdmission } from './managed-runner-admission.controller';
import { serviceBackupPodName, servicePvcName, serviceRunPodName } from './managed-service-pods';
import { deleteAccountServiceRows } from './service-account-deletion';
import type { ServiceBackupBucket } from './service-backup-bucket';
import { ServiceBackups } from './service-backups';
import { ServiceControl } from './service-control';
import type { ServiceFolder } from './service-folders';
import { ServiceLifecycle, type ServiceNotice } from './service-lifecycle';
import { ServiceSweep } from './service-sweep';

const URL = process.env.COORDINATOR_PG_URL;
const GATE = { enabled: true, problem: null };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const UPLOADS: ServiceFolder = { name: 'uploads', path: '/app/uploads', component: 'web' };
const RECORDS: ServiceFolder = { name: 'records', path: '/app/records', component: 'web' };

type Files = Record<string, string>;
interface Volume { roots: Record<string, Files>; data: Record<string, Files> }
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function backupWorld(t: TestContext, email: string) {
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
        if (!options?.dryRun) volumes.set(made.metadata.uid!, source ? structuredClone(volumeOf(source)) : { roots: {}, data: {} });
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
    const job = await line() as { op: string; password: string; roots?: string[]; checksums?: boolean; snapshot?: string; folders?: string[]; listed?: string[] };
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
    if (job.op === 'backup') {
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
    if (exec.command[1] === 'service-backup') {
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
    exec.stdout(JSON.stringify({ state: 'healthy', ingress: { pubKey: 'd'.repeat(64) }, roots: Object.keys(volume.roots) }));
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
  const app = async (name: string, folders: ServiceFolder[], image = 'app:1') => {
    for (const { id } of await db.managedService.findMany({ where: { accountId: owner.id, deletedAt: null } })) {
      await server.lifecycle.delete(caller, id);
      await until(id, (row) => row.deletedAt !== null);
      assert.deepEqual(held(id), [], 'a deleted app leaves no volume');
    }
    return calm((await server.lifecycle.create(caller, { from: { image }, command: image, port: 8080, name, folders })).id);
  };
  const data = async (id: string) => volumeOf((await read(id)).pvcName).data;
  const copies = (id: string) => db.managedServiceBackup.findMany({ where: { serviceId: id }, orderBy: { startedAt: 'asc' }, include: { set: true } });
  const held = (id: string) => cluster.all<PersistentVolumeClaim>('persistentvolumeclaims').map((c) => c.metadata.name!).filter((n) => n.startsWith(servicePvcName(id)));
  return {
    db, world, cluster, objects, storage, jobs, notices, owner, caller, read, pass, until, calm, app, data, copies, held, volumeOf, volumes, bucket,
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

test('an app’s folders are copied outside the cluster, and come back from there', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await backupWorld(t, 'owner-1@example.invalid');
  const { read, pass, until, calm, app, data, copies, held, view, told, live, storage, objects } = w;
  const restore = (id: string, backupId: string, withoutUndo?: boolean) => w.server().control.restore(w.caller, id, { backupId, withoutUndo });
  const list = (id: string) => w.server().control.listBackups(w.caller, id);

  await t.test('a copy is made at once and then within every hour, of a clone, while the app runs', async () => {
    const { id } = await app('Hourly', [UPLOADS, RECORDS]);
    (await data(id)).uploads['/a'] = 'one';
    const before = w.jobs.length;
    await live(6 * HOUR, 5 * MINUTE);
    const made = await copies(id);
    assert.ok(made.length >= 8 && made.every(({ state, kind }) => state === 'DONE' && kind === 'HOURLY'), JSON.stringify(made.map((m) => m.failure)));
    for (let i = 1; i < made.length; i++) assert.ok(made[i].dataAt.getTime() - made[i - 1].dataAt.getTime() <= HOUR, 'no copy is more than an hour after the last');
    const { pvcName, state } = await read(id);
    assert.equal(state, 'RUNNING');
    assert.ok(w.jobs.slice(before).every(({ claim }) => claim !== pvcName), 'the app’s own volume is never mounted');
    assert.deepEqual(held(id), [pvcName], 'no clone is left');
    const { backup } = await view(id);
    assert.equal(backup.state, 'OK');
    assert.ok(backup.lastGoodAgeSeconds! <= 3600);
    assert.ok([...objects.keys()].every((key) => !key.includes(id)), 'the bucket does not name the app');
    assert.equal(new Set(made.map(({ setId }) => setId)).size, 1);
  });

  await t.test('an app that keeps no folder has nothing to back up, and no one is alerted', async () => {
    const { id } = await app('Stateless', []);
    await live(8 * HOUR, HOUR);
    assert.deepEqual(await copies(id), []);
    const { backup } = await view(id);
    assert.equal(backup.state, 'NOTHING_TO_BACK_UP');
    assert.equal(backup.lastGoodAt, null);
    assert.deepEqual(told(id), []);
  });

  await t.test('a folder a later deploy left out is still copied', async () => {
    const { id } = await app('Dropped', [UPLOADS, RECORDS]);
    (await data(id)).records['/old'] = 'kept';
    await w.server().lifecycle.deploy(w.caller, id, { from: { image: 'app:2' }, command: 'app:2', folders: [UPLOADS] });
    const { currentReleaseId } = await calm(id);
    const newest = (await copies(id)).at(-1)!;
    assert.equal(newest.releaseId, currentReleaseId, 'a new version is copied at once');
    assert.deepEqual((newest.folders as { name: string }[]).map(({ name }) => name), ['records', 'uploads']);
  });

  await t.test('an upload that fails is recorded and tried again, and the owner is told once when copies stop and once when they are back', async () => {
    const { id } = await app('Refused', [UPLOADS]);
    const from = w.notices.length;
    const good = (await copies(id)).length;
    storage.refuses = '403 AccessDenied';
    await live(2 * HOUR);
    assert.deepEqual(told(id, from), [], 'not told of one that fails for a while');
    await live(4 * HOUR);
    assert.deepEqual(told(id, from), ['BACKUPS_STOPPED']);
    const { message } = w.notices.slice(from).find((n) => n.serviceId === id)!;
    assert.match(message, /The last good copy is 3 hours old\. The data could not be copied: .*PUT data answered 403 AccessDenied/);
    const late = await view(id);
    assert.equal(late.backup.state, 'LATE');
    assert.match(late.backup.lastFailure!.reason, /403 AccessDenied/);
    assert.equal((await read(id)).state, 'RUNNING', 'the app is not affected');
    assert.equal((await copies(id)).filter(({ state }) => state === 'DONE').length, good);
    assert.deepEqual(held(id), [(await read(id)).pvcName], 'no failed try leaves a volume');
    storage.refuses = null;
    await live(30 * MINUTE);
    assert.deepEqual(told(id, from), ['BACKUPS_STOPPED', 'BACKUPS_BACK']);
    assert.equal((await view(id)).backup.state, 'OK');
    assert.equal((await view(id)).backup.lastFailure, null);
  });

  await t.test('a copy has the folder an image declares beside the listed one, and a grown disk is copied and restored at its new size', async () => {
    const { id } = await app('Declares', [UPLOADS], 'app:declares');
    const size = async () => {
      const claim = w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', (await read(id)).pvcName)!;
      return claim.spec.resources!.requests!.storage;
    };
    Object.assign(await data(id), { uploads: { '/photo': 'v1' }, 'var-lib-app': { '/rows': '1' } });
    await w.server().lifecycle.growDisk(w.caller, id, 10);
    await calm(id);
    await live(HOUR);
    const newest = (await copies(id)).at(-1)!;
    assert.deepEqual([newest.state, (newest.folders as { name: string }[]).map(({ name }) => name)], ['DONE', ['uploads', 'var-lib-app']]);
    Object.assign(await data(id), { uploads: {}, 'var-lib-app': { '/rows': 'spoilt' } });
    const before = (await read(id)).pvcName;
    await restore(id, newest.id);
    await assert.rejects(w.server().lifecycle.growDisk(w.caller, id, 12), /being restored/);
    await calm(id);
    assert.notEqual((await read(id)).pvcName, before);
    assert.deepEqual(await data(id), { uploads: { '/photo': 'v1' }, 'var-lib-app': { '/rows': '1' } });
    assert.equal(await size(), '10Gi');
  });

  await t.test('a restore brings a chosen copy back, and saves the current data so that it can be undone', async () => {
    const { id } = await app('Undo', [UPLOADS, RECORDS]);
    const from = w.notices.length;
    Object.assign(await data(id), { uploads: { '/photo': 'v1' }, records: { '/r': '1' } });
    await live(HOUR);
    const [first] = (await list(id)).backups;
    Object.assign(await data(id), { uploads: { '/photo': 'v2', '/new': 'later' }, records: { '/r': '2' } });
    const { pvcName: before, currentReleaseId } = await read(id);

    const asked = await restore(id, first.id);
    assert.equal(asked.state, 'DEPLOYING');
    assert.equal(asked.backup.restore!.state, 'RUNNING');
    await assert.rejects(() => w.server().lifecycle.restart(w.caller, id), /being restored/);
    await assert.rejects(() => w.server().lifecycle.deploy(w.caller, id, { from: { image: 'app:2' } }), /being restored/);
    await assert.rejects(() => restore(id, first.id), /being restored/);
    const row = await calm(id);
    assert.deepEqual(await data(id), { uploads: { '/photo': 'v1' }, records: { '/r': '1' } });
    assert.notEqual(row.pvcName, before);
    assert.equal(row.currentReleaseId, currentReleaseId, 'the code is as it was');
    assert.deepEqual(held(id), [row.pvcName], 'the volume from before is deleted: its data is in the copies');
    assert.ok(told(id, from).includes('RESTORED'));

    // Six days later it can still be undone.
    await live(6 * DAY, 6 * HOUR);
    const { backup } = await view(id);
    const undo = (await list(id)).backups.find((b) => b.id === backup.restore!.undoBackupId)!;
    assert.equal(undo.kind, 'BEFORE_RESTORE');
    await restore(id, undo.id);
    await calm(id);
    assert.deepEqual(await data(id), { uploads: { '/photo': 'v2', '/new': 'later' }, records: { '/r': '2' } });
  });

  await t.test('another account, and another app’s copy, are not found', async () => {
    const { id } = await w.db.managedService.findFirstOrThrow({ where: { name: 'Undo' } });
    const [copy] = (await list(id)).backups;
    const stranger = { accountId: (await w.db.user.create({ data: { email: 'stranger@example.invalid', name: 'S' } })).id, runnerId: null };
    const control = w.server().control;
    await assert.rejects(() => control.listBackups(stranger, id), { status: 404 });
    // Not one of the accounts hosted services are for, which is said first.
    await assert.rejects(() => control.restore(stranger, id, { backupId: copy.id }), { status: 403 });
    const other = await w.db.managedServiceBackup.findFirstOrThrow({ where: { serviceId: { not: id }, state: 'DONE' } });
    await assert.rejects(() => restore(id, other.id), { status: 404 });
    await assert.rejects(() => restore(id, 'nonsense'), { status: 404 });
    assert.equal((await read(id)).restoreId, null);
  });

  await t.test('an app whose volume is lost comes back from the copies alone, its code included', async () => {
    const { id } = await app('Lost', [UPLOADS, RECORDS]);
    Object.assign(await data(id), { uploads: { '/a': 'A' }, records: { '/b': 'B' } });
    await live(HOUR);
    const { currentReleaseId } = await read(id);
    await w.destroy(id);
    await until(id, (row) => row.healthDetail === 'The hosted service volume is missing.');
    const [newest] = (await list(id)).backups;
    assert.ok(w.world.clock.now.getTime() - new Date(newest.dataAt).getTime() <= HOUR);
    await restore(id, newest.id);
    const row = await calm(id);
    assert.deepEqual(await data(id), { uploads: { '/a': 'A' }, records: { '/b': 'B' } });
    assert.equal(row.currentReleaseId, currentReleaseId);
    assert.equal((await view(id)).backup.restore!.undoBackupId, null, 'there was nothing to save');
  });

  await t.test('a volume lost before its new version was copied comes back with the version that was', async () => {
    const { id } = await app('Lost early', [UPLOADS]);
    (await data(id)).uploads['/a'] = 'A';
    await live(HOUR);
    storage.refuses = '503';
    await w.server().lifecycle.deploy(w.caller, id, { from: { image: 'app:2' }, command: 'app:2' });
    await until(id, (row) => row.state === 'RUNNING' && row.command === 'app:2');
    await w.destroy(id);
    storage.refuses = null;
    await restore(id, (await list(id)).backups[0].id);
    const row = await calm(id);
    assert.equal(row.command, 'app:1');
    assert.equal(row.currentReleaseId, row.targetReleaseId);
    assert.equal(row.previousReleaseId, null);
    assert.deepEqual((await data(id)).uploads, { '/a': 'A' });
  });

  await t.test('a volume that cannot be read is replaced only when the owner gives up the undo', async () => {
    const { id } = await app('Unreadable', [UPLOADS]);
    (await data(id)).uploads['/a'] = 'good';
    await live(HOUR);
    const [newest] = (await list(id)).backups;
    (await data(id)).uploads['/a'] = 'later';
    storage.refuses = '500 volume unreadable';
    const from = w.notices.length;
    await restore(id, newest.id);
    await until(id, (row) => row.state === 'RUNNING' && !row.restoreId);
    assert.deepEqual((await data(id)).uploads, { '/a': 'later' }, 'the app runs on its own data');
    assert.ok(told(id, from).includes('RESTORE_FAILED'));
    assert.equal((await view(id)).backup.restore!.state, 'FAILED');
    await restore(id, newest.id, true);
    await until(id, (row) => row.state === 'RUNNING' && !row.restoreId);
    assert.deepEqual((await data(id)).uploads, { '/a': 'good' });
    storage.refuses = null;
    await calm(id);
  });

  await t.test('a restore asked for during a copy does not wait for it, and one cut off by an apiserver’s end starts again', async () => {
    const { id } = await app('Cut off', [UPLOADS]);
    (await data(id)).uploads['/a'] = 'v1';
    await live(HOUR);
    const [newest] = (await list(id)).backups;
    (await data(id)).uploads['/a'] = 'v2';
    storage.onUpload = async () => { storage.onUpload = null; await restore(id, newest.id); };
    await live(HOUR);
    await calm(id);
    assert.equal((await data(id)).uploads['/a'], 'v1');
    assert.ok((await copies(id)).some(({ state }) => state === 'FAILED'), 'the copy ended');

    (await data(id)).uploads['/a'] = 'v3';
    await restore(id, newest.id);
    storage.onUpload = async () => { storage.onUpload = null; await w.restart(); };
    await pass();
    const cut = await read(id);
    assert.ok(cut.restoreId && cut.backupLeaseId, 'the restore is where the first apiserver left it');
    await pass(3 * MINUTE);
    await calm(id);
    assert.equal((await data(id)).uploads['/a'], 'v1');
    assert.equal((await view(id)).backup.restore!.state, 'DONE');
  });

  await t.test('stopping the app ends its restore, and its data stays', async () => {
    const { id } = await app('Stopped', [UPLOADS]);
    (await data(id)).uploads['/a'] = 'v1';
    await live(HOUR);
    const [newest] = (await list(id)).backups;
    (await data(id)).uploads['/a'] = 'v2';
    storage.onUpload = async () => { storage.onUpload = null; await w.server().lifecycle.stop(w.caller, id); };
    await restore(id, newest.id);
    await until(id, (row) => row.state === 'STOPPED' && !row.backupClaims.length);
    assert.equal((await view(id)).backup.restore!.state, 'FAILED');
    assert.equal((await data(id)).uploads['/a'], 'v2');
    // Its data no longer changes: it is copied once more, and then once a day.
    await live(3 * HOUR);
    const settled = (await copies(id)).length;
    await live(20 * HOUR, HOUR);
    assert.equal((await copies(id)).length, settled);
    await live(6 * HOUR, HOUR);
    assert.equal((await copies(id)).length, settled + 1);
    assert.equal((await view(id)).backup.state, 'OK');
    const from = w.notices.length;
    await w.server().lifecycle.startService(w.caller, id);
    await calm(id);
    await live(2 * HOUR);
    assert.ok((await view(id)).backup.lastGoodAgeSeconds! <= 3600);
    assert.deepEqual(told(id, from), [], 'a start after a long stop raises no alert');
  });

  await t.test('a weekly test restores the newest copy from the storage alone, and its result is stored', async () => {
    const { id } = await app('Tested', [UPLOADS, RECORDS]);
    // The first copy is tested as soon as it is there.
    await until(id, async () => (await view(id)).backup.restoreTest?.state === 'DONE');
    const passed = (await view(id)).backup.restoreTest!;
    assert.ok((await copies(id))[0].checksums);
    const { folders } = await w.db.managedServiceRestore.findUniqueOrThrow({ where: { id: passed.id } });
    assert.deepEqual((folders as { name: string; sha256: string }[]).map(({ name, sha256: sum }) => [name, sum.length]), [['records', 64], ['uploads', 64]]);
    const tests = () => w.db.managedServiceRestore.count({ where: { serviceId: id, kind: 'TEST' } });
    (await data(id)).uploads['/a'] = 'lower case';
    await live(6 * DAY, 6 * HOUR);
    assert.equal(await tests(), 1);
    const from = w.notices.length;
    storage.corrupt = true;
    await live(2 * DAY, 6 * HOUR);
    storage.corrupt = false;
    assert.ok(await tests() >= 2);
    assert.ok(told(id, from).includes('RESTORE_TEST_FAILED'));
    const failed = await w.db.managedServiceRestore.findFirstOrThrow({ where: { serviceId: id, kind: 'TEST', state: 'FAILED' } });
    assert.match(failed.failure!, /The folder uploads did not come back as it was copied/);
    assert.equal((await read(id)).state, 'RUNNING');
    await live(2 * DAY, 6 * HOUR);
    assert.equal((await view(id)).backup.restoreTest!.state, 'DONE');
    assert.deepEqual(held(id), [(await read(id)).pvcName]);
  });
});

test('copies are kept for 7 days, and for 30 after the app is deleted', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await backupWorld(t, 'owner-2@example.invalid');
  const { read, pass, until, app, copies, view, live, objects } = w;
  const list = async (id: string) => (await w.server().control.listBackups(w.caller, id)).backups;
  const now = () => w.world.clock.now.getTime();
  const setsOf = (id: string) => w.db.managedServiceBackupSet.findMany({ where: { serviceId: id }, orderBy: { createdAt: 'asc' } });

  const { id } = await app('Retained', [UPLOADS]);
  await t.test('every copy of the last 7 days can be restored, and none that is older', async () => {
    await live(24 * DAY, 4 * HOUR);
    const kept = await list(id);
    const ages = kept.map(({ dataAt }) => now() - new Date(dataAt).getTime());
    assert.ok(Math.max(...ages) <= 7 * DAY && Math.max(...ages) > 6.8 * DAY, `${Math.max(...ages) / DAY}`);
    // Each needs only objects the bucket still refuses to delete.
    const rows = await copies(id);
    for (const { id: copyId } of kept) {
      const { set } = rows.find((row) => row.id === copyId)!;
      assert.ok(now() - set.createdAt.getTime() < 15 * DAY, 'its set is not older than the lock');
      assert.ok([...objects.keys()].some((key) => key.startsWith(`apps/${set.id}/`)));
    }
  });

  await t.test('older sets are deleted from the storage once its lock ends', async () => {
    const sets = await setsOf(id);
    assert.equal(sets.length, 3, 'of the four that were begun');
    const stored = new Set([...objects.keys()].map((key) => key.split('/')[1]));
    assert.deepEqual([...stored].sort(), sets.map((set) => set.id).sort(), 'the storage has the sets the table has, and no other');
    assert.ok([...objects.values()].every(({ at }) => now() - at.getTime() <= 24 * DAY));
  });

  await t.test('the newest copy stays while copies fail, whatever its age', async () => {
    w.storage.refuses = '503';
    await live(30 * DAY, 12 * HOUR);
    const kept = await list(id);
    assert.equal(kept.length, 1);
    assert.ok(now() - new Date(kept[0].dataAt).getTime() > 29 * DAY);
    assert.equal((await view(id)).backup.state, 'LATE');
    w.storage.refuses = null;
    await live(2 * HOUR);
    assert.equal((await view(id)).backup.state, 'OK');
  });

  await t.test('a deleted app’s copies are kept for 30 days and then deleted', async () => {
    await w.server().lifecycle.delete(w.caller, id);
    await until(id, (row) => row.deletedAt !== null);
    const ids = (await setsOf(id)).map((set) => set.id);
    const mine = () => [...objects.keys()].filter((key) => ids.includes(key.split('/')[1])).length;
    await live(29 * DAY, DAY);
    assert.ok(mine() > 0);
    await live(3 * DAY, HOUR);
    assert.equal(mine(), 0);
    assert.deepEqual(await setsOf(id), []);
    assert.deepEqual(await copies(id), []);
    assert.equal((await read(id)).state, 'DELETED');
  });

  await t.test('the copies of a deleted account cannot be opened any more, and go when the lock ends', async () => {
    const { id: other } = await app('Account', [UPLOADS]);
    await w.server().lifecycle.deleteAccount(w.owner.id);
    await until(other, (row) => row.deletedAt !== null);
    await w.db.$transaction((tx) => deleteAccountServiceRows(tx, w.owner.id));
    assert.equal(await w.db.managedService.count({ where: { id: other } }), 0);
    const [set] = await setsOf(other);
    assert.equal(set.passwordEnc, null);
    assert.deepEqual(await copies(other), [], 'no folder name is left');
    await pass(DAY);
    assert.equal((await setsOf(other)).length, 1, 'the bucket refuses for 15 days');
    await live(16 * DAY, DAY);
    assert.deepEqual(await setsOf(other), []);
    assert.equal(objects.size, 0);
  });
});

test('a new server with a copy of Orbit’s database restores an app, given the same PROVIDER_SECRET_KEY', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await backupWorld(t, 'owner-3@example.invalid');
  const { read, until, calm, app, data, live, view } = w;
  const { id } = await app('Host lost', [UPLOADS, RECORDS]);
  Object.assign(await data(id), { uploads: { '/a': 'v1' }, records: { '/b': 'v1' } });
  await live(HOUR);
  const { backups: [newest] } = await w.server().control.listBackups(w.caller, id);
  const restore = () => w.server().control.restore(w.caller, id, { backupId: newest.id });

  await w.replaceHost(async () => {
    Object.assign(await data(id), { uploads: { '/a': 'v2' }, records: { '/b': 'v2' } });
    await w.db.managedService.update({ where: { id }, data: { name: 'After the archive' } });
  });
  assert.equal((await read(id)).name, 'Host lost', 'the database is the one from the archive');
  // The key of the lost server was deleted, and a new one made.
  w.storage.key = 'key-2';

  await t.test('with another PROVIDER_SECRET_KEY it says so, and does not touch the app', async () => {
    const right = process.env.PROVIDER_SECRET_KEY;
    process.env.PROVIDER_SECRET_KEY = '44'.repeat(32);
    try {
      const before = await read(id);
      const pod = w.cluster.object<Pod>('pods', serviceRunPodName(id))!.metadata.uid;
      const jobs = w.jobs.length;
      await assert.rejects(restore, {
        status: 409,
        message: 'This server cannot decrypt the copies: its PROVIDER_SECRET_KEY is not the one they were made with. Nothing was changed.',
      });
      assert.deepEqual(await read(id), before);
      assert.equal(w.cluster.object<Pod>('pods', serviceRunPodName(id))!.metadata.uid, pod, 'the app runs on');
      assert.deepEqual(await data(id), { uploads: { '/a': 'v2' }, records: { '/b': 'v2' } });
      // Its hourly copy says the same, where the owner sees it.
      await live(HOUR);
      assert.match((await view(id)).backup.lastFailure!.reason, /PROVIDER_SECRET_KEY is not the one/);
      assert.equal(w.jobs.length, jobs, 'no Pod was given a job');
      assert.equal((await read(id)).state, 'RUNNING');
    } finally {
      process.env.PROVIDER_SECRET_KEY = right;
    }
  });

  await t.test('with the same one it restores the app, whose volume is lost too', async () => {
    await w.destroy(id);
    await until(id, (row) => row.healthDetail === 'The hosted service volume is missing.');
    await restore();
    await calm(id);
    assert.deepEqual(await data(id), { uploads: { '/a': 'v1' }, records: { '/b': 'v1' } });
    assert.equal((await view(id)).backup.restore!.state, 'DONE');
  });
});
