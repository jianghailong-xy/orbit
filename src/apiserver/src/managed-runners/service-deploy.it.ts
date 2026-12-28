/**
 * Safe deploys of hosted services on a real cluster (docs/cloud-services-design.md §9.7), and their copies outside it (§9.8).
 *
 * Not a unit or pg spec — no roster runs it: it needs the lab (docs/managed-runner-lab.md) with hosted services on it, and
 * a disposable, migrated PostgreSQL. scripts/managed-runner/lab/services.sh sets the first up and runs this file:
 *
 *   scripts/managed-runner/lab/create.sh && scripts/managed-runner/lab/services.sh up
 *   COORDINATOR_PG_URL=… scripts/managed-runner/lab/services.sh drill
 *
 * The apiserver here is a process of its own: the real admission controller behind the lab's webhooks, and the real sweep
 * every five seconds, over the service manager's own credential. The drill kills it with SIGKILL and starts another.
 * What is on a volume is read from the node, outside the app and its Pod.
 *
 * The part `backup` is not one of the default ones: it needs the five ORBIT_SERVICE_BACKUP_S3_* settings of a bucket that a
 * Pod can reach, which is one on a public address.
 */

import assert from 'node:assert/strict';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual, promisify } from 'node:util';

import type { ManagedService, PrismaClient } from '@prisma/client';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { serviceKubeClientFromProfile } from './kube-http-client';
import { ManagedRunnerAdmissionController } from './managed-runner-admission.controller';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { RegistryImageResolver } from './sandbox-registry';
import { serviceBackupConfig } from './service-backup-bucket';
import { ServiceLifecycle, type ServiceNotice } from './service-lifecycle';
import { createServiceBackups, ServiceSweep } from './service-sweep';

const run = promisify(execFile);
const LAB = process.env.ORBIT_SERVICES_LAB;
const URL = process.env.COORDINATOR_PG_URL;
const PARTS = new Set((process.env.ORBIT_SERVICES_LAB_PARTS || 'deploy,return,chain,delete').split(','));
const MANAGER = 'system:serviceaccount:orbit-cloud-services:orbit-service-manager';
const OWNER = 'drill@example.invalid';
const UPLOADS = { name: 'uploads', path: '/app/uploads' };
const DB = { name: 'db', path: '/app/db' };
process.env.PROVIDER_SECRET_KEY ??= '11'.repeat(32);
const BACKUPS = serviceBackupConfig((name) => process.env[name], console.log);

function labProfile(): ManagedRunnerProfile {
  const profile = testManagedRunnerProfile({ sandbox: true, services: true });
  const context = {
    kubeconfig: `${LAB}/kubeconfig.json`, context: 'manager', apiServer: 'https://127.0.0.1:16443',
    namespace: 'orbit-cloud-services', username: MANAGER,
  };
  return {
    ...profile,
    services: { context },
    sandbox: {
      ...profile.sandbox!, baseImage: readFileSync(`${LAB}/base-image`, 'utf8').trim(),
      sandboxBlockedCidrs: [], sandboxProbeTargets: ['10.43.0.1:443', '10.77.0.1:6443'],
    },
  };
}

function lifecycleOf(db: PrismaClient, profile: ManagedRunnerProfile, notify?: (notice: ServiceNotice) => void): ServiceLifecycle {
  const kube = serviceKubeClientFromProfile(profile);
  return new ServiceLifecycle(db, kube, kube, profile.sandbox!, profile.environmentId, new RegistryImageResolver(), {
    enabled: true, backups: BACKUPS !== null, allowlist: new Set([OWNER]), notify: async (_accountId, notice) => notify?.(notice),
  });
}

/** What an apiserver does for hosted services: answers the webhooks, and sweeps. */
async function apiserver(): Promise<void> {
  const db = prismaClientFor(URL!);
  const profile = labProfile();
  const gate = { enabled: true, problem: null };
  const admission = new ManagedRunnerAdmissionController(
    db as unknown as PrismaService, { available: true, profile } as unknown as ManagedRunnerRuntime, undefined, undefined, gate,
  );
  admission.log = { log: () => undefined, warn: (line: string) => console.log(`REFUSED ${line}`) };
  https.createServer({ cert: readFileSync(`${LAB}/tls.crt`), key: readFileSync(`${LAB}/tls.key`) }, (request, response) => {
    const body: Buffer[] = [];
    request.on('data', (chunk: Buffer) => body.push(chunk));
    request.on('end', () => {
      admission.review(JSON.parse(Buffer.concat(body).toString('utf8')))
        .then((review) => response.setHeader('content-type', 'application/json').end(JSON.stringify(review)))
        .catch((error) => { console.log(`WEBHOOK ${error}`); response.writeHead(500).end(); });
    });
  }).listen(Number(process.env.ORBIT_SERVICES_LAB_PORT), '127.0.0.1');
  const lifecycle = lifecycleOf(db, profile, (notice) => console.log(`NOTICE ${JSON.stringify(notice)}`));
  const sweep = new ServiceSweep(lifecycle);
  const backups = createServiceBackups(lifecycle, BACKUPS);
  for (;;) {
    await sweep.sweep();
    await backups?.sweep();
    await sleep(5_000);
  }
}

const guest = async (script: string): Promise<string> =>
  (await run(process.env.ORBIT_SERVICES_LAB_SSH!, ['guest', 'sh', '-c', `'${script}'`], { maxBuffer: 1 << 24 })).stdout.trim();

if (process.env.ORBIT_SERVICES_LAB_ROLE === 'apiserver') void apiserver();
else {
  test('safe deploys on the lab cluster', { skip: !LAB || !URL }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const db = prismaClientFor(URL);
    const profile = labProfile();
    const lifecycle = lifecycleOf(db, profile);
    const kube = lifecycle.kube;
    const results: Record<string, unknown>[] = [];
    const say = (step: string, facts: Record<string, unknown>) => {
      results.push({ step, ...facts });
      writeFileSync(`${LAB}/results.json`, JSON.stringify(results, null, 2));
      t.diagnostic(`${step}: ${JSON.stringify(facts)}`);
    };

    const said: string[] = [];
    let server: ChildProcess;
    const boot = () => {
      server = spawn(process.execPath, [__filename], {
        env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORBIT_SERVICES_LAB_ROLE: 'apiserver' }, stdio: ['ignore', 'pipe', 'inherit'],
      });
      server.stdout!.on('data', (chunk: Buffer) => said.push(...chunk.toString('utf8').split('\n').filter(Boolean)));
    };
    const crash = async () => {
      const gone = new Promise((resolve) => server.once('exit', resolve));
      server.kill('SIGKILL');
      await gone;
      await sleep(3_000);
      boot();
    };
    boot();
    t.after(async () => { server.kill('SIGKILL'); await db.$disconnect(); });

    const owner = await db.user.upsert({ where: { email: OWNER }, update: {}, create: { email: OWNER, name: 'Drill' } });
    const caller = { accountId: owner.id };
    const read = (id: string) => db.managedService.findUniqueOrThrow({ where: { id } });

    /** Follows one change to its end, five times a second: how long requests were refused, and what took the time. */
    const settle = async (id: string, from: number, onRow?: (row: ManagedService) => Promise<void>) => {
      let cloneAsked = 0;
      let cloneBound = 0;
      let ready = false;
      for (;;) {
        const row = await read(id);
        const at = Date.now() - from;
        if (row.snapshotPvcName) cloneAsked ||= at;
        if (row.snapshotReadyAt) cloneBound ||= at;
        await onRow?.(row);
        if (row.state === 'RUNNING') ready = true;
        if (ready) return { row, downMs: at, cloneAskedMs: cloneAsked, cloneBoundMs: cloneBound };
        assert.ok(!['FAILED', 'STOPPED', 'CRASH_LOOP'].includes(row.state), `${row.state}: ${row.failure}`);
        assert.ok(at < 15 * 60_000, `still ${row.state}: ${row.failure}`);
        await sleep(200);
      }
    };

    /** The run Pod's volume, as the node has it mounted. */
    const mount = async (id: string): Promise<string> => {
      const row = await read(id);
      const pod = await kube.pods.get(row.podName!);
      const claim = await kube.persistentVolumeClaims.get(row.pvcName);
      return `/var/lib/kubelet/pods/${pod!.metadata.uid}/volumes/kubernetes.io~csi/${claim!.spec.volumeName}/mount`;
    };
    /** Every name, type, mode, owner, size and modification time in a folder, and every file's content, as one checksum. */
    const checksum = async (folder: string) => guest(
      `cd ${folder} && { find . -printf "%P %y %m %U %G %s %T@ %l\\n" | grep -v "^ d" | sort; stat -c "%a %u %g" .; `
      + 'find . -type f -print0 | sort -z | xargs -0 -r sha256sum; } | sha256sum | cut -d" " -f1');
    const folderSums = async (id: string) => {
      const data = `${await mount(id)}/data`;
      return { uploads: await checksum(`${data}/uploads`), db: await checksum(`${data}/db`) };
    };
    const claims = async () => (await guest('k3s kubectl -n orbit-cloud-services get pvc -o name')).split('\n').filter(Boolean);
    /** Waits until the app has one volume and nothing left to delete, as the cluster and the row each say. */
    const oneClaim = async (id: string) => {
      for (const from = Date.now(); ; await sleep(2_000)) {
        const [left, row] = [await claims(), await read(id)];
        if (left.length === 1 && !row.retiredPvcNames.length) {
          assert.deepEqual(left, [`persistentvolumeclaim/${row.pvcName}`]);
          return Date.now() - from;
        }
        assert.ok(Date.now() - from < 180_000, `left: ${left.join(', ')}; to delete: ${row.retiredPvcNames.join(', ')}`);
      }
    };

    /** Fills /app once, then serves. Everything it writes it writes only when the file is not there. */
    const app = (version: string, extra = ':') => [
      'mkdir -p /app/uploads /app/db /www',
      'if [ ! -e /app/uploads/seeded ]; then i=0; while [ $i -lt 400 ]; do head -c 20000 /dev/urandom > /app/uploads/f$i; i=$((i+1)); done; '
      + 'head -c 60000000 /dev/urandom > /app/uploads/big; ln -s f1 /app/uploads/link; touch /app/uploads/seeded; fi',
      'if [ ! -e /app/db/table ]; then head -c 30000000 /dev/urandom > /app/db/table; chown -R 70:70 /app/db; chmod 700 /app/db; fi',
      extra, `echo ${version} > /www/health`, `echo version ${version}`, 'sync', 'exec httpd -f -p 8080 -h /www',
    ].join('\n');
    const busybox = { image: 'busybox:1.37' };
    const release = (version: string, extra?: string) => ({ from: busybox, command: app(version, extra), healthPath: '/health' });
    const versionRunning = async (id: string) =>
      [...(await lifecycle.logs(caller, id, { tail: 5 })).data.matchAll(/version (\S+)/g)].at(-1)?.[1];

    /** Each part goes on from the one before it, so a part that fails ends the drill. */
    let failed = false;
    const part = (name: string, steps: () => Promise<void>) => t.test(name, { skip: failed }, async () => {
      failed = true;
      await steps();
      failed = false;
    });

    let id = '';
    const existing = await db.managedService.findFirst({ where: { accountId: owner.id, name: 'drill', deletedAt: null } });
    if (existing) id = existing.id;

    if (PARTS.has('deploy')) {
      await part('an app from before this change is made, and deploys with no folders listed', async () => {
        const from = Date.now();
        const row = await lifecycle.create(caller, { ...release('v1'), port: 8080, name: 'drill' });
        id = row.id;
        // What a service made by the old code has: its root filesystem in rootfs/.
        await db.managedServiceRelease.updateMany({ where: { serviceId: id }, data: { rootDir: 'rootfs' } });
        const made = await settle(id, from);
        assert.equal(await guest(`ls ${await mount(id)}`), 'data\norbit\nreleases\nrootfs');
        say('create', { ms: made.downMs });

        const deployed = Date.now();
        await lifecycle.deploy(caller, id, release('v2'));
        const { downMs, cloneAskedMs, cloneBoundMs } = await settle(id, deployed);
        assert.equal(await versionRunning(id), 'v2');
        assert.equal(await guest(`ls ${await mount(id)}/data`), '');
        await oneClaim(id);
        say('deploy with no folders', { downMs, cloneAskedMs, cloneBoundMs });
      });

      await part('folders listed for the first time take the running release’s files, and a later deploy keeps them', async () => {
        const root = `${await mount(id)}/${(await db.managedServiceRelease.findFirstOrThrow({ where: { serviceId: id, state: 'LIVE' } })).rootDir}`;
        const before = { uploads: await checksum(`${root}/app/uploads`), db: await checksum(`${root}/app/db`) };
        let from = Date.now();
        await lifecycle.deploy(caller, id, { ...release('v3'), folders: [DB, UPLOADS] });
        const listed = await settle(id, from);
        assert.deepEqual(await folderSums(id), before);
        assert.equal(await versionRunning(id), 'v3');
        from = Date.now();
        await lifecycle.deploy(caller, id, release('v4'));
        const kept = await settle(id, from);
        assert.deepEqual(await folderSums(id), before);
        assert.equal(await versionRunning(id), 'v4');
        await oneClaim(id);
        say('folders listed', { before, downMs: listed.downMs, nextDeployDownMs: kept.downMs, cloneBoundMs: kept.cloneBoundMs - kept.cloneAskedMs });
      });
    }

    if (PARTS.has('return')) {
      await part('a release that changes the data and then fails its health check is returned from, with an apiserver killed twice', async () => {
        const before = await folderSums(id);
        const from = Date.now();
        const spoil = 'rm /app/uploads/f1; echo spoilt > /app/uploads/f2; mkdir /app/uploads/new; echo spoilt >> /app/db/table; chown 0 /app/db/table; '
          + 'sync; echo spoilt the data; sleep 100000';
        await lifecycle.deploy(caller, id, release('v5-bad', spoil));
        const crashedAt: string[] = [];
        let spoilt: unknown;
        const { row, downMs, cloneAskedMs, cloneBoundMs } = await settle(id, from, async (now) => {
          if (now.snapshotPvcName && !crashedAt.length) { crashedAt.push('while the clone was made'); await crash(); }
          if (now.podUid && now.targetReleaseId !== now.currentReleaseId && crashedAt.length === 1) {
            crashedAt.push('while the new release started');
            await crash();
            const until = Date.now() + 180_000;
            // The Pod is still starting: wait until its volume is mounted and the release has written to it.
            do {
              assert.ok(Date.now() < until, 'the new release never changed the data');
              await sleep(3_000);
              spoilt = await folderSums(id).catch(() => before);
            } while (isDeepStrictEqual(spoilt, before));
          }
        });
        assert.equal(crashedAt.length, 2);
        assert.deepEqual(await folderSums(id), before);
        assert.equal(row.health, 'HEALTHY');
        assert.equal(await versionRunning(id), 'v4');
        assert.match(row.pvcName, /-r\d+$/);
        await oneClaim(id);
        await sleep(6_000);
        const notices = said.filter((line) => line.startsWith('NOTICE') && line.includes('RETURNED'));
        assert.equal(notices.length, 1, notices.join('\n'));
        const lost = await db.managedServiceRelease.findFirstOrThrow({ where: { serviceId: id, state: 'FAILED' } });
        say('failed deploy', { before, spoilt, after: await folderSums(id), downMs, cloneAskedMs, cloneBoundMs, crashedAt, failure: lost.failure, notice: notices[0] });
      });

      await part('a folder left out keeps its data, and is mounted again when listed again', async () => {
        const before = await folderSums(id);
        let from = Date.now();
        await lifecycle.deploy(caller, id, { ...release('v6'), folders: [UPLOADS] });
        await settle(id, from);
        assert.deepEqual(await folderSums(id), before);
        from = Date.now();
        await lifecycle.deploy(caller, id, { ...release('v7', 'echo written by v7 > /app/uploads/by-v7'), folders: [DB, UPLOADS] });
        await settle(id, from);
        const now = await folderSums(id);
        assert.equal(now.db, before.db);
        assert.notEqual(now.uploads, before.uploads);
        from = Date.now();
        await lifecycle.rollback(caller, id);
        const { downMs } = await settle(id, from);
        assert.equal(await versionRunning(id), 'v6');
        assert.deepEqual(await folderSums(id), now, 'a return by hand leaves the data alone');
        await oneClaim(id);
        say('return by hand', { data: now, downMs });
      });
    }

    if (PARTS.has('chain')) {
      await part('returns, one after another: the clone chain stays inside what Ceph allows', async () => {
        const before = await folderSums(id);
        const image = async () => {
          const claim = await kube.persistentVolumeClaims.get((await read(id)).pvcName);
          return guest(`k3s kubectl get pv ${claim!.spec.volumeName} -o jsonpath={.spec.csi.volumeAttributes.imageName}`);
        };
        const chain: Record<string, unknown>[] = [];
        for (let n = 1; n <= 10; n += 1) {
          const from = Date.now();
          // Alpine's /var/run is a symbolic link, so the supervisor refuses the folder once the volume is cloned.
          await lifecycle.deploy(caller, id, { from: { image: 'alpine:3.22' }, command: 'true', folders: [DB, UPLOADS, { name: 'bad', path: '/var/run/bad' }] });
          const { downMs, cloneAskedMs, cloneBoundMs } = await settle(id, from);
          let depth = 0;
          for (let name = await image(); name; depth += 1) {
            name = await guest(`cephadm shell -- rbd info orbit-mr-rbd/${name} --format json 2>/dev/null | jq -r ".parent.image // empty"`);
          }
          chain.push({ n, downMs, cloneMs: cloneBoundMs - cloneAskedMs, depth: depth - 1 });
          say('return', chain.at(-1)!);
        }
        assert.deepEqual(await folderSums(id), before);
        const failure = (await db.managedServiceRelease.findFirstOrThrow({ where: { serviceId: id, state: 'FAILED' }, orderBy: { sequence: 'desc' } })).failure;
        await oneClaim(id);
        const from = Date.now();
        await lifecycle.deploy(caller, id, { ...release('v8'), folders: [DB, UPLOADS] });
        const { downMs } = await settle(id, from);
        assert.deepEqual(await folderSums(id), before);
        await oneClaim(id);
        say('after the chain', { failure, goodDeployDownMs: downMs });
      });
    }

    if (PARTS.has('backup')) {
      const backups = createServiceBackups(lifecycle, BACKUPS)!;
      const copies = () => db.managedServiceBackup.findMany({ where: { serviceId: id, state: 'DONE' }, orderBy: { dataAt: 'asc' } });
      const until = async <T>(what: string, look: () => Promise<T | null | undefined | false>): Promise<T> => {
        for (const from = Date.now(); ; await sleep(2_000)) {
          const found = await look();
          if (found) return found;
          assert.ok(Date.now() - from < 10 * 60_000, `never: ${what}`);
        }
      };
      const copyAfter = (at: number) => until('a copy', async () => (await copies()).find(({ dataAt }) => dataAt.getTime() >= at));
      const told = (copy: Awaited<ReturnType<typeof copyAfter>>) => ({
        kind: copy.kind, tookMs: copy.endedAt!.getTime() - copy.startedAt.getTime(), addedBytes: Number(copy.addedBytes), folders: copy.folders,
      });
      const images = () => guest('cephadm shell -- rbd ls orbit-mr-rbd 2>/dev/null; cephadm shell -- rbd trash ls orbit-mr-rbd 2>/dev/null');
      const sums: Record<string, unknown>[] = [];
      let first: Awaited<ReturnType<typeof copyAfter>>;

      await part('an app with two folders is copied at once, and the first weekly test restores the copy', async () => {
        const from = Date.now();
        id = (await lifecycle.create(caller, { ...release('b1'), port: 8080, name: 'backup-drill', folders: [DB, UPLOADS] })).id;
        await settle(id, from);
        sums.push(await folderSums(id));
        first = await copyAfter(from);
        const test = await until('the restore test', () => db.managedServiceRestore.findFirst({ where: { serviceId: id, kind: 'TEST', state: { not: 'RUNNING' } } }));
        assert.equal(test.state, 'DONE', test.failure ?? '');
        assert.equal(test.backupId, first.id);
        await oneClaim(id);
        say('first copy', told(first));
        say('automatic restore test', { state: test.state, tookMs: test.endedAt!.getTime() - test.startedAt.getTime(), folders: test.folders });
      });

      await part('the next copy sends what changed, and has a folder that is no longer mounted', async () => {
        let from = Date.now();
        await lifecycle.deploy(caller, id, { ...release('b2', 'head -c 5000000 /dev/urandom > /app/uploads/by-b2; rm /app/uploads/f1'), folders: [UPLOADS] });
        await settle(id, from);
        // The version that runs from here on changes nothing when it starts, so the checksums are of the copies' own files.
        from = Date.now();
        await lifecycle.deploy(caller, id, release('b3'));
        await settle(id, from);
        sums.push(await folderSums(id));
        assert.notDeepEqual(sums[1], sums[0]);
        const copy = await copyAfter(from);
        assert.deepEqual((copy.folders as { name: string }[]).map(({ name }) => name).sort(), ['db', 'uploads']);
        await oneClaim(id);
        say('next copy', told(copy));
      });

      await part('the volume is lost, and every folder comes back from outside the cluster', async () => {
        const row = await read(id);
        await guest(`k3s kubectl -n orbit-cloud-services delete pvc ${row.pvcName} --wait=false; k3s kubectl -n orbit-cloud-services delete pod ${row.podName} --wait=false`);
        await until('the end of the volume', async () => !(await claims()).length && !(await images()));
        await until('the app without its volume', async () => (await read(id)).healthDetail === 'The hosted service volume is missing.');
        const newest = (await copies()).at(-1)!;
        const ageMs = Date.now() - newest.dataAt.getTime();
        assert.ok(ageMs <= 3_600_000, `${ageMs}`);
        const from = Date.now();
        await backups.restore(caller, id, newest.id, false);
        const { downMs } = await settle(id, from);
        const after = await folderSums(id);
        assert.deepEqual(after, sums[1]);
        assert.equal(await versionRunning(id), 'b3');
        await oneClaim(id);
        say('restore after the loss', { volumesLeft: 0, ageOfCopyMs: ageMs, before: sums[1], after, restoreMs: downMs });
      });

      await part('the oldest copy is restored in place, and that is undone', async () => {
        let from = Date.now();
        await backups.restore(caller, id, first.id, false);
        const back = await settle(id, from);
        const oldest = await folderSums(id);
        assert.deepEqual(oldest, sums[0]);
        const { undoBackupId } = await db.managedServiceRestore.findFirstOrThrow({ where: { serviceId: id, kind: 'RESTORE' }, orderBy: { startedAt: 'desc' } });
        await oneClaim(id);
        from = Date.now();
        await backups.restore(caller, id, undoBackupId!, false);
        const undone = await settle(id, from);
        const after = await folderSums(id);
        assert.deepEqual(after, sums[1]);
        await oneClaim(id);
        say('restore the oldest, and undo', { oldest, after, downMs: back.downMs, undoDownMs: undone.downMs });
      });
    }

    if (PARTS.has('delete')) {
      await part('a deleted app leaves no volume', async () => {
        await lifecycle.delete(caller, id);
        const until = Date.now() + 180_000;
        const images = () => guest('cephadm shell -- rbd ls orbit-mr-rbd 2>/dev/null; cephadm shell -- rbd trash ls orbit-mr-rbd 2>/dev/null');
        while (((await claims()).length || (await images())) && Date.now() < until) await sleep(5_000);
        assert.deepEqual(await claims(), []);
        say('delete', { imagesLeft: await images() });
      });
    }
    assert.deepEqual(said.filter((line) => /^(REFUSED|WEBHOOK)/.test(line)), []);
  });
}
