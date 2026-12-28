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
 *
 * Neither is `components` (§9.9): an App of a web server and the Postgres preset, made by the `orbit service create` of
 * ORBIT_SERVICES_LAB_CLI through the runner's own routes and one card.
 *
 * Nor are `database` (§9.10), the loss of an App's volume and a restore to a chosen minute, which needs the bucket as well,
 * and `power`, which kills the lab's virtual machine with SIGKILL while the database writes and boots it again.
 *
 * Nor is `disk` (§9.11): an App with one listed folder and one its image declares, made, deployed and grown by the tools of
 * `orbit mcp`, which ORBIT_SERVICES_LAB_CLI has. With the bucket's settings it also loses its volume and is restored.
 *
 * Nor is `public` (§9.12), an App without folders as a visitor meets it: the gateway's nginx with the preview listener of
 * this checkout, the real preview controller, and the edge that `services.sh edge` puts in the lab.
 */

import assert from 'node:assert/strict';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual, promisify } from 'node:util';

import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type ModuleRef, NestFactory } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { type ManagedService, Prisma, type PrismaClient, type Runner } from '@prisma/client';

import { createImpersonationJwt, Impersonation } from '../auth/impersonation';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatService } from '../auth/pat.service';
import { PREVIEW_PUBLIC_ACK_COOKIE } from '../preview/preview-auth';
import { PREVIEW_PREFIX_EXCLUSIONS, PreviewController } from '../preview/preview.controller';
import { PreviewRateLimiter } from '../preview/preview-rate-limiter';
import { PreviewService } from '../preview/preview.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { serviceKubeClientFromProfile } from './kube-http-client';
import { serviceRunPodName } from './managed-service-pods';
import { ManagedRunnerAdmissionController } from './managed-runner-admission.controller';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { RegistryImageResolver } from './sandbox-registry';
import type { SandboxRuntime } from './sandbox-worker';
import { SERVICE_CREATE_APPROVAL_TOOL_NAME, serviceCardInput } from './service-approval';
import { ServiceAdminController } from './service-admin.controller';
import { serviceBackupConfig } from './service-backup-bucket';
import { componentsOf } from './service-components';
import { ServiceControl } from './service-control';
import { RunnerServiceController } from './service.controller';
import { ServiceLifecycle, type ServiceNotice } from './service-lifecycle';
import { ServiceSecretStore } from './service-secret-store';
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
  const edgeKey = (name: string) => readFileSync(`${LAB}/edge/${name}`, 'utf8').trim();
  const context = {
    kubeconfig: `${LAB}/kubeconfig.json`, context: 'manager', apiServer: 'https://127.0.0.1:16443',
    namespace: 'orbit-cloud-services', username: MANAGER,
  };
  return {
    ...profile,
    services: { context },
    sandbox: {
      ...profile.sandbox!, baseImage: readFileSync(`${LAB}/base-image`, 'utf8').trim(),
      ...(existsSync(`${LAB}/edge/public`) ? {
        preview: { domain: 'preview.invalid', edgeNamespace: 'orbit-cloud-ingress', hmacKey: edgeKey('hmac.key'), edgePublicKey: edgeKey('public') },
      } : {}),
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

/** The same for a script with quotes of its own, which goes in on standard input. */
const guestScript = async (script: string): Promise<string> => {
  const running = run(process.env.ORBIT_SERVICES_LAB_SSH!, ['guest', 'sh', '-s']);
  running.child.stdin!.end(script);
  return (await running).stdout.trim();
};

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
    const boot = (over: Record<string, string> = {}) => {
      server = spawn(process.execPath, [__filename], {
        env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORBIT_SERVICES_LAB_ROLE: 'apiserver', ...over }, stdio: ['ignore', 'pipe', 'inherit'],
      });
      server.stdout!.on('data', (chunk: Buffer) => said.push(...chunk.toString('utf8').split('\n').filter(Boolean)));
    };
    const crash = async (over?: Record<string, string>) => {
      const gone = new Promise((resolve) => server.once('exit', resolve));
      server.kill('SIGKILL');
      await gone;
      await sleep(3_000);
      boot(over);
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
      [...(await lifecycle.logs(caller, id, { tail: 50 })).data.matchAll(/version (\S+)/g)].at(-1)?.[1];

    /** A session whose agent uses orbit itself, against the runner's own routes. */
    const agentSession = async (control: ServiceControl) => {
      const runner = await db.runner.create({ data: { ownerId: owner.id, name: 'drill', tokenHash: `drill-${Date.now()}`, status: 'ONLINE' } });
      const workspace = await db.workspace.create({ data: { ownerId: owner.id, runnerId: runner.id, name: 'drill', workDir: '/tmp' } });
      const session = await db.session.create({ data: {
        ownerId: owner.id, creatorId: owner.id, workspaceId: workspace.id, assignedRunnerId: runner.id, title: 'drill', prompt: 'drill',
        permissionMode: 'auto', actualPermissionMode: 'auto',
      } });
      const routes = new RunnerServiceController(control, { get: () => null } as unknown as ModuleRef);
      const cards: Record<string, unknown>[] = [];
      // The routes the commands and tools call, as the runner's API answers them. The owner says yes to whatever card there is.
      const api = http.createServer((request, response) => {
        const body: Buffer[] = [];
        request.on('data', (chunk: Buffer) => body.push(chunk));
        request.on('end', () => void (async () => {
          const sent = body.length ? JSON.parse(Buffer.concat(body).toString('utf8')) as { toolName: string; input: Record<string, unknown> } : null;
          const path = request.url!.replace(/^\/api\/runner/, '');
          if (request.method === 'POST' && path === '/services') return routes.create(runner as Runner, session.id, sent as never);
          const change = request.method === 'POST' ? path.match(/^\/services\/([^/]+)\/(deploy|disk)$/) : null;
          if (change?.[2] === 'deploy') return routes.deploy(runner as Runner, session.id, change[1], sent as never);
          if (change) return routes.growDisk(runner as Runner, session.id, change[1], sent as never);
          if (request.method === 'POST' && path.endsWith('/approvals')) {
            const input = await serviceCardInput(db as unknown as PrismaService, lifecycle, { ownerId: owner.id, runnerId: runner.id, sessionId: session.id }, sent!.toolName, sent!.input);
            cards.push(input!);
            return db.approval.create({ data: { sessionId: session.id, toolName: sent!.toolName, input: input as object, status: 'PENDING' }, select: { id: true, status: true } });
          }
          const card = path.match(/\/approvals\/([0-9a-f-]{36})$/)?.[1];
          assert.ok(card, `${request.method} ${path}`);
          return db.approval.update({ where: { id: card }, data: { status: 'ALLOWED', decidedById: owner.id, decidedAt: new Date() }, select: { id: true, status: true, decidedById: true } });
        })().then((answer) => response.setHeader('content-type', 'application/json').end(JSON.stringify(answer)), (error: Error) => {
          response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ message: error.message }));
        }));
      });
      await new Promise<void>((resolve) => { api.listen(0, '127.0.0.1', resolve); });
      const home = mkdtempSync(join(tmpdir(), 'orbit-drill-'));
      const { port } = api.address() as { port: number };
      writeFileSync(join(home, 'config.json'), JSON.stringify({ serverUrl: `http://127.0.0.1:${port}`, runnerId: runner.id, runnerToken: 'drill' }), { mode: 0o600 });
      const env = { PATH: process.env.PATH, HOME: home, ORBIT_HOME: home, ORBIT_SESSION_ID: session.id, ORBIT_SERVICES: 'on' };
      return {
        home, cards, session, close: () => api.close(),
        orbit: async (...args: string[]) => (await run(process.env.ORBIT_SERVICES_LAB_CLI!, args, { env })).stdout,
        /** One call of a tool, as an engine makes it: over the stdio of `orbit mcp`. */
        tool: async (name: string, input: Record<string, unknown>) => {
          const mcp = spawn(process.env.ORBIT_SERVICES_LAB_CLI!, ['mcp'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
          let answers = '';
          const answer = new Promise<{ isError?: boolean; content: { text: string }[] }>((resolve, reject) => {
            mcp.once('close', () => reject(new Error(`orbit mcp ended: ${answers.slice(-500)}`)));
            mcp.stdout.on('data', (chunk: Buffer) => {
              answers += chunk.toString('utf8');
              for (const line of answers.split('\n').slice(0, -1)) {
                const message = JSON.parse(line) as { id?: number; result?: never; error?: { message: string } };
                if (message.id === 2) { if (message.error) reject(new Error(message.error.message)); else resolve(message.result!); }
              }
            });
          });
          for (const message of [
            { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'drill', version: '1' } } },
            { method: 'notifications/initialized' },
            { id: 2, method: 'tools/call', params: { name, arguments: input } },
          ]) mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
          try {
            const { isError, content } = await answer;
            return { refused: isError === true, text: content[0].text };
          } finally { mcp.kill(); }
        },
      };
    };

    /** Each part goes on from the one before it, so a part that fails ends the drill. */
    let failed = false;
    const part = (name: string, steps: () => Promise<void>) => t.test(name, { skip: failed }, async () => {
      failed = true;
      await steps();
      failed = false;
    });

    let id = '';
    const existing = await db.managedService.findFirst({ where: { accountId: owner.id, name: { in: ['shop', 'drill', 'ledger', 'notes', 'site'] }, deletedAt: null } });
    if (existing) id = existing.id;

    if (PARTS.has('deploy')) {
      await part('an app from before this change is made, and deploys with no folders listed', async () => {
        const from = Date.now();
        const row = await lifecycle.create(caller, { ...release('v1'), port: 8080, name: 'drill' });
        id = row.id;
        // What a service made by the old code has: its root filesystem in rootfs/.
        await db.managedServiceRelease.updateMany({ where: { serviceId: id }, data: { rootDir: 'rootfs', components: Prisma.DbNull } });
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
        await backups.restore(caller, id, { backupId: newest.id }, false);
        const { downMs } = await settle(id, from);
        const after = await folderSums(id);
        assert.deepEqual(after, sums[1]);
        assert.equal(await versionRunning(id), 'b3');
        await oneClaim(id);
        say('restore after the loss', { volumesLeft: 0, ageOfCopyMs: ageMs, before: sums[1], after, restoreMs: downMs });
      });

      await part('the oldest copy is restored in place, and that is undone', async () => {
        let from = Date.now();
        await backups.restore(caller, id, { backupId: first.id }, false);
        const back = await settle(id, from);
        const oldest = await folderSums(id);
        assert.deepEqual(oldest, sums[0]);
        const { undoBackupId } = await db.managedServiceRestore.findFirstOrThrow({ where: { serviceId: id, kind: 'RESTORE' }, orderBy: { startedAt: 'desc' } });
        await oneClaim(id);
        from = Date.now();
        await backups.restore(caller, id, { backupId: undoBackupId! }, false);
        const undone = await settle(id, from);
        const after = await folderSums(id);
        assert.deepEqual(after, sums[1]);
        await oneClaim(id);
        say('restore the oldest, and undo', { oldest, after, downMs: back.downMs, undoDownMs: undone.downMs });
      });
    }

    if (PARTS.has('components')) {
      // Answers its health check, and runs what the drill asks of it as its own user: the drill's hands inside web.
      const WEB = String.raw`echo "the address is $DATABASE_URL and the key $API_KEY"
exec perl -MIO::Socket::INET -e '
$SIG{CHLD} = "IGNORE";
my $s = IO::Socket::INET->new(LocalAddr => "0.0.0.0", LocalPort => 8080, Listen => 50, ReuseAddr => 1) or die;
while (1) {
  my $c = $s->accept or next;
  if (fork) { close $c; next }
  my ($path) = <$c> =~ /^GET (\S+)/;
  while (<$c>) { last if /^\r?$/ }
  syswrite $c, "HTTP/1.0 200 OK\r\n\r\n";
  open STDOUT, ">&", $c; open STDERR, ">&", $c;
  if ($path =~ s/^\/sh\?//) { $path =~ s/%(..)/chr hex $1/ge; exec "bash", "-c", $path }
  print "ok"; exit;
}'`;
      // Debian with psql, bash and Perl. As web it is any image: it says nothing of a user, so Orbit gives it one.
      const image = 'postgres:17.12-bookworm';
      const web = (command = WEB) => ({ name: 'web', from: { image }, command });
      const KEY = 'only-web-has-this-key';
      const control = new ServiceControl(db as unknown as PrismaService, lifecycle);
      const at = async (port = 8080) => `${(await kube.pods.get((await read(id)).podName!))!.status!.podIP}:${port}`;
      /** Runs a command in web, as web's own user. It ends with web, or with the connection. */
      const inWeb = async (script: string, seconds = 60) => {
        const query = encodeURIComponent(script).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
        return guest(`curl -sN --max-time ${seconds} "http://${await at()}/sh?${query}" || true`);
      };
      const sql = (statement: string, seconds?: number) => inWeb(`psql "$DATABASE_URL" -qAtX -v ON_ERROR_STOP=1 -c "${statement}"`, seconds);
      const tables = () => sql("select 'rows='||count(*)||' ids='||md5(string_agg(id::text, ',' order by id)) from acks");
      const until = async (what: string, look: () => Promise<boolean>, ms = 5 * 60_000) => {
        const from = Date.now();
        while (!await look().catch(() => false)) {
          assert.ok(Date.now() - from < ms, `never: ${what}`);
          await sleep(250);
        }
        return Date.now() - from;
      };
      const answers = async () => await sql('select 1', 5) === '1';
      const secrets = async (row: ManagedService) => new ServiceSecretStore(db).decryptForSupervisor({ serviceId: row.id, ownerId: row.accountId });

      if (!id) await part('one card, asked for with orbit service create, makes the whole app', async () => {
        const agent = await agentSession(control);
        const components = [
          { name: 'db', preset: 'postgres' },
          { ...web(), port: 8080, healthPath: '/health', environment: { GREETING: 'hello' }, requiredSecrets: ['API_KEY'], folders: [{ name: 'uploads', path: '/srv/uploads' }] },
        ];
        writeFileSync(join(agent.home, 'app.json'), JSON.stringify(components));
        const from = Date.now();
        const stdout = await agent.orbit('service', 'create', '--name', 'shop', '--cpu', '0.5', '--components', join(agent.home, 'app.json'), '--json');
        agent.close();
        id = (JSON.parse(stdout) as { id: string }).id;
        assert.deepEqual(await db.approval.groupBy({ by: ['toolName'], where: { sessionId: agent.session.id }, _count: true }), [{ toolName: SERVICE_CREATE_APPROVAL_TOOL_NAME, _count: 1 }]);
        await control.putSecret({ accountId: owner.id, runnerId: null }, id, 'web', 'API_KEY', KEY);
        const { downMs } = await settle(id, from);
        await until('the database by its name', answers);
        const { writeSalt: _salt, writeDigest: _digest, ...card } = agent.cards[0];
        say('one card', { card, ms: downMs });
      });

      await part('web reaches the database by name, and nothing else of it; no route leads to its port', async () => {
        const facts: Record<string, string> = {};
        const look = async (name: string, script: string, want: RegExp | string) => {
          facts[name] = await inWeb(script);
          if (typeof want === 'string') assert.equal(facts[name], want, name); else assert.match(facts[name], want, name);
        };
        await look('web asks db', 'getent hosts db; psql "$DATABASE_URL" -AtXc "select current_user, usesuper, inet_server_port() from pg_user where usename = current_user"', /^127\.0\.0\.1\s+db\napp\|f\|5432$/);
        await look('web is', 'id; grep -E "CapEff|NoNewPrivs" /proc/self/status', /^uid=20001 gid=20001[^\n]*\nCapEff:\s+0{16}\nNoNewPrivs:\s+1$/);
        await look('web may become root', 'setpriv --reuid=0 id 2>&1', /not permitted/);
        await look('the names web is given', 'tr "\\0" "\\n" < /proc/$PPID/environ | cut -d= -f1 | grep -E "KEY|URL|PASS|GREET" | sort | tr "\\n" " "', /^API_KEY DATABASE_URL GREETING ?$/);
        await look('web has', 'printf %s "$API_KEY $GREETING"', `${KEY} hello`);
        const pid = 'for p in /proc/[0-9]*; do [ "$(cat $p/comm)" = postgres ] && break; done; ';
        await look('web finds Postgres', `${pid}stat -c %u $p`, '999');
        await look('the environment of Postgres', `${pid}cat $p/environ 2>&1`, /Permission denied/);
        await look('the files of Postgres, through its process', `${pid}ls $p/root/ $p/cwd/ 2>&1`, /Permission denied/);
        await look('web kills Postgres', `${pid}kill -9 \${p#/proc/} 2>&1`, /not permitted/);
        await look('the database folder, in web', 'ls -A /var/lib/postgresql/data; ls -d /.orbit 2>&1; find / -xdev -name PG_VERSION 2>/dev/null | wc -l', /No such file or directory\n0$/);
        await look('a superuser of the database', 'psql -h db -U postgres -wc "select 1" 2>&1; psql -h /tmp -U postgres -wc "select 1" 2>&1', /no password supplied[^]*No such file or directory/);
        assert.equal(await answers(), true);

        // From outside the app: the node, which no policy stops, and a Pod of another namespace.
        const listening = async (port: number) => guest(`curl -s -o /dev/null --max-time 4 telnet://${await at(port)} < /dev/null; echo $?`);
        facts['the node to web'] = await guest(`curl -s ${`http://${await at()}/health`}`);
        assert.equal(facts['the node to web'], 'ok');
        facts['the node to the database port (curl: 7 is refused)'] = await listening(5432);
        assert.equal(facts['the node to the database port (curl: 7 is refused)'], '7');
        const ip = (await at()).split(':')[0];
        facts['another Pod to 5432, 8080, 7421 and, to compare, the cluster API'] = await guest(`k3s kubectl run probe-${Date.now()} --image=busybox:1.37 --restart=Never --rm -i --quiet -- `
          + `sh -c "for a in ${ip}:5432 ${ip}:8080 ${ip}:7421 10.43.0.1:443; do nc -z -w 3 \\\${a%:*} \\\${a#*:} && echo open || echo closed; done" < /dev/null`);
        assert.equal(facts['another Pod to 5432, 8080, 7421 and, to compare, the cluster API'], 'closed\nclosed\nclosed\nopen');
        facts['ports the edge may reach'] = await guest(`k3s kubectl -n orbit-cloud-services get networkpolicy expose-${id} -o jsonpath={.spec.ingress[*].ports[*].port}`);
        assert.equal(facts['ports the edge may reach'], '7421');
        const routes = await db.managedSandboxRoute.findMany({ where: { serviceId: id }, select: { port: true, visibility: true } });
        assert.deepEqual(routes, [{ port: 8080, visibility: 'OWNER' }]);

        // No secret is where anyone can read it: the Pod, the logs, the files outside the database's own, the API.
        const row = await read(id);
        const known = Object.values(await secrets(row)).flatMap((values) => Object.values(values));
        assert.equal(known.length, 2, 'the key and the password, which the address has too');
        const logs = await Promise.all(['web', 'db'].map((component) => control.logs({ accountId: owner.id, runnerId: null }, id, { component })));
        assert.match(logs[0].data, /the address is \[redacted\]/i);
        const files = await guest(`grep -raE "${known.map((value) => value.replace(/[^\w-]/g, '.')).join('|')}" ${await mount(id)}/orbit ${await mount(id)}/releases ${await mount(id)}/data/uploads | wc -l`);
        assert.equal(files, '0');
        const seen = JSON.stringify([await kube.pods.get(row.podName!), logs, await control.get({ accountId: owner.id, runnerId: null }, id), said, results]);
        for (const value of known) assert.equal(seen.includes(value), false, 'a secret is readable');
        const supervisor = JSON.parse(await guest(`k3s kubectl -n orbit-cloud-services exec ${row.podName} -- /.orbit/init ctl status`)) as { service: { components: unknown } };
        say('isolation', { ...facts, routes, components: supervisor.service.components });
      });

      await part('a parallel query fits the 64 MB of /dev/shm', async () => {
        await sql('create table big as select i, md5(i::text) t from generate_series(1, 2000000) i; analyze big; create table acks(id bigserial primary key, w int, data text)', 180);
        const answer = await sql("set max_parallel_workers_per_gather = 4; set min_parallel_table_scan_size = 0; set parallel_setup_cost = 0; set parallel_tuple_cost = 0; set work_mem = '64MB'; "
          + 'select count(*) from big a join big b using (t)', 180);
        assert.equal(answer, '2000000');
        const plan = await sql("set max_parallel_workers_per_gather = 4; set parallel_setup_cost = 0; set parallel_tuple_cost = 0; set work_mem = '64MB'; explain select count(*) from big a join big b using (t)");
        assert.match(plan, /Parallel Hash/);
        say('parallel join', { rows: answer, shm: await inWeb('df -h /dev/shm | tail -1') });
      });

      /** Four writers, each printing an id once its commit has returned. What they print is kept here, outside the app. */
      const acknowledged: number[] = [];
      const writing = () => {
        const statements = (w: number) => `for ((i=0;i<1000000;i++)); do echo "insert into acks(w, data) values (${w}, repeat(md5(random()::text), 20)) returning id;"; done | psql "$DATABASE_URL" -qAtX -v ON_ERROR_STOP=1 2>/dev/null`;
        return Promise.all([1, 2, 3, 4].map((w) => inWeb(statements(w), 900))).then((said) => {
          // A last line cut short is not an acknowledgement anyone read.
          for (const lines of said) acknowledged.push(...lines.split('\n').slice(0, -1).filter((line) => /^\d+$/.test(line)).map(Number));
        });
      };
      const missing = async () => {
        const stored = new Set((await inWeb('psql "$DATABASE_URL" -qAtXc "select id from acks"', 120)).split('\n').map(Number));
        return acknowledged.filter((ack) => !stored.has(ack));
      };
      const sound = () => sql("select (select count(*) from acks) = (select count(data) from acks) and (select count(*) from big) = 2000000");

      await part('Postgres killed while four clients write loses nothing it acknowledged, and web never stops', async () => {
        const root = componentsOf(await db.managedServiceRelease.findFirstOrThrow({ where: { serviceId: id, state: 'LIVE' } }), await read(id)).find(({ name }) => name === 'web')!.rootDir;
        const { podUid, podName } = await read(id);
        // The operator's way in, outside every component: the supervisor's own image has no shell, so it borrows the one of web.
        const usr = `/.orbit/vol/${root}/usr`;
        const kill = `k3s kubectl -n orbit-cloud-services exec -i ${podName} -- ${usr}/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 --library-path ${usr}/lib/x86_64-linux-gnu ${usr}/bin/bash -s <<'END'
all=
for p in /proc/[0-9]*; do read -r c < $p/comm; [ "$c" != postgres ] || all="$all \${p#/proc/}"; done 2>/dev/null
set -- $all; [ $# -gt 5 ] && kill -9 "$@" && echo killed
END
`;
        const recovered: number[] = [];
        const started = await inWeb('echo $PPID; cat /proc/$PPID/stat | cut -d" " -f22');
        for (let round = 0; round < Number(process.env.ORBIT_SERVICES_LAB_KILLS ?? 15); round += 1) {
          const writers = writing();
          await sleep(1_500 + Math.random() * 1_500);
          assert.equal(await guestScript(kill), 'killed');
          await writers;
          // With the supervisor's own wait before each start, which doubles up to a minute.
          recovered.push(await until('the database after a kill', answers));
        }
        const lost = await missing();
        assert.deepEqual(lost, []);
        assert.equal(await sound(), 't');
        assert.equal((await read(id)).podUid, podUid, 'the Pod is the same one');
        assert.equal((await inWeb('echo $PPID; cat /proc/$PPID/stat | cut -d" " -f22')).split('\n')[1], started.split('\n')[1], 'web is the same process');
        say('Postgres killed', { times: recovered.length, acknowledged: acknowledged.length, missing: lost.length, backInMs: recovered });
      });

      await part('the whole machine killed while clients write loses nothing either, and the secrets are there again', async () => {
        const recovered: number[] = [];
        const before = acknowledged.length;
        for (let round = 0; round < 3; round += 1) {
          const { podUid, podName } = await read(id);
          const writers = writing();
          await sleep(3_000);
          const from = Date.now();
          assert.equal(await guestScript(`p=$(k3s crictl pods --name ${podName} --state ready -q); [ -n "$p" ] && pkill -9 -f "runsc-sandbox.*$p" && echo killed`), 'killed');
          await until('a new Pod', async () => { const row = await read(id); return row.state === 'RUNNING' && row.podUid !== podUid; }, 10 * 60_000);
          await until('the database after the machine', answers);
          recovered.push(Date.now() - from);
          // Their connections went with the machine, and nothing tells them: what they printed is all here by now.
          await guestScript("pkill -f '^curl -sN --max-time 900'");
          await writers;
        }
        const lost = await missing();
        assert.deepEqual(lost, []);
        assert.equal(await sound(), 't');
        assert.equal(await inWeb('printf %s "$API_KEY $GREETING"'), `${KEY} hello`);
        say('the machine killed', { times: recovered.length, acknowledged: acknowledged.length - before, missing: lost.length, backInMs: recovered });
      });

      await part('the database survives a deploy of web, a deploy of its own, and a deploy that spoils it and fails', async () => {
        const before = await tables();
        const { podName } = await read(id);
        const rootOf = async (name: string) => (await lifecycle.app(await read(id))).components.find((component) => component.name === name)!.rootDir;
        const dbRoot = await rootOf('db');
        let from = Date.now();
        await lifecycle.deploy(caller, id, { components: [{ ...web(`echo version two; ${WEB}`), environment: { GREETING: 'changed' } }] });
        const one = await settle(id, from);
        await until('the database after the deploy', answers);
        assert.equal(await tables(), before);
        assert.equal(await inWeb('printf %s "$GREETING"'), 'changed');
        assert.equal(await rootOf('db'), dbRoot);
        from = Date.now();
        await lifecycle.deploy(caller, id, { components: [{ name: 'db', preset: 'postgres' }] });
        const two = await settle(id, from);
        await until('the database after its own deploy', answers);
        assert.equal(await tables(), before);
        assert.notEqual(await rootOf('db'), dbRoot);

        from = Date.now();
        await lifecycle.deploy(caller, id, { components: [web('until psql "$DATABASE_URL" -c "delete from acks where id % 2 = 0"; do sleep 1; done; echo spoilt the data; sleep 100000')] });
        const bad = await settle(id, from);
        await until('the database after the return', answers);
        assert.equal(await tables(), before);
        assert.equal(await sound(), 't');
        const failed = await db.managedServiceRelease.findFirstOrThrow({ where: { serviceId: id, state: 'FAILED' } });

        from = Date.now();
        await lifecycle.rollback(caller, id);
        await settle(id, from);
        await until('the database after going back by hand', answers);
        assert.equal(await tables(), before);
        await oneClaim(id);
        assert.equal(podName, (await read(id)).podName);
        say('deploys', { data: before, webDownMs: one.downMs, databaseDownMs: two.downMs, returnedMs: bad.downMs, failure: failed.failure });
      });
    }

    if (PARTS.has('database') || PARTS.has('power')) {
      const backups = createServiceBackups(lifecycle, BACKUPS)!;
      // As in `components`: answers its health check, and runs what the drill asks of it.
      const WEB = String.raw`exec perl -MIO::Socket::INET -e '
$SIG{CHLD} = "IGNORE";
my $s = IO::Socket::INET->new(LocalAddr => "0.0.0.0", LocalPort => 8080, Listen => 50, ReuseAddr => 1) or die;
while (1) {
  my $c = $s->accept or next;
  if (fork) { close $c; next }
  my ($path) = <$c> =~ /^GET (\S+)/;
  while (<$c>) { last if /^\r?$/ }
  syswrite $c, "HTTP/1.0 200 OK\r\n\r\n";
  open STDOUT, ">&", $c; open STDERR, ">&", $c;
  if ($path =~ s/^\/sh\?//) { $path =~ s/%(..)/chr hex $1/ge; exec "bash", "-c", $path }
  print "ok"; exit;
}'`;
      const request = async (script: string, seconds: number) => {
        const ip = (await kube.pods.get((await read(id)).podName!))!.status!.podIP;
        const query = encodeURIComponent(script).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
        return `curl -sN --max-time ${seconds} "http://${ip}:8080/sh?${query}"`;
      };
      const inWeb = async (script: string, seconds = 60) => guest(`${await request(script, seconds)} || true`);
      const sql = (statement: string, seconds?: number) => inWeb(`psql "$DATABASE_URL" -qAtX -v ON_ERROR_STOP=1 -c "${statement}"`, seconds);
      const until = async <T>(what: string, look: () => Promise<T | null | undefined | false>, ms = 15 * 60_000): Promise<T> => {
        for (const from = Date.now(); ; await sleep(1_000)) {
          const found = await look().catch(() => false as const);
          if (found) return found;
          assert.ok(Date.now() - from < ms, `never: ${what}`);
        }
      };
      const answers = () => until('the database', async () => await sql('select 1', 5) === '1');
      const log = async () => db.managedServiceDatabaseLog.findFirstOrThrow({ where: { serviceId: id, pvcName: (await read(id)).pvcName } });
      const notices = (kind: string) => said.filter((line) => line.startsWith('NOTICE') && line.includes(`"${kind}"`)).map((line) => JSON.parse(line.slice(7)) as ServiceNotice);
      const iso = (ms: number) => new Date(ms).toISOString();

      /**
       * A client that writes one row after another. What the database acknowledged is kept here, outside the app: the id of
       * each row and its time by the clock of the database, printed once the commit has returned.
       */
      const writer = async (perSecond: number) => {
        const statements = `while :; do echo "insert into ledger(data) values (md5(random()::text)) returning id, (extract(epoch from at) * 1000)::bigint;"; echo "select pg_sleep(${1 / perSecond});"; done`
          + ' | psql "$DATABASE_URL" -qAtX -F , -v ON_ERROR_STOP=1 2>/dev/null';
        const child = spawn(process.env.ORBIT_SERVICES_LAB_SSH!, ['guest', 'sh', '-c', `'${await request(statements, 3_600)}'`], { stdio: ['ignore', 'pipe', 'ignore'] });
        // It also ends by itself, with the Pod or the machine.
        const gone = new Promise((resolve) => child.once('close', resolve));
        const acks: { id: number; at: number }[] = [];
        let rest = '';
        child.stdout.on('data', (chunk: Buffer) => {
          const lines = (rest + chunk.toString('utf8')).split('\n');
          rest = lines.pop()!;
          for (const line of lines) {
            const [, row, at] = /^(\d+),(\d+)$/.exec(line) ?? [];
            if (row) acks.push({ id: Number(row), at: Number(at) });
          }
        });
        await until('the first acknowledged write', async () => acks.length > 0, 60_000);
        return {
          acks,
          stop: async () => {
            await guestScript("pkill -f '^curl -sN --max-time 3600'; true").catch(() => undefined);
            child.kill();
            await gone;
          },
        };
      };
      const stored = async () => new Set((await inWeb('psql "$DATABASE_URL" -qAtXc "select id from ledger"', 120)).split('\n').filter(Boolean).map(Number));

      if (!id) await part('an app with the Postgres preset, whose log is collected as soon as it runs', async () => {
        const from = Date.now();
        id = (await lifecycle.create(caller, { name: 'ledger', components: [
          { name: 'db', preset: 'postgres' },
          { name: 'web', from: { image: 'postgres:17.12-bookworm' }, command: WEB, port: 8080, healthPath: '/health', folders: [{ name: 'uploads', path: '/srv/uploads' }] },
        ] })).id;
        const { downMs } = await settle(id, from);
        await answers();
        await sql('create table ledger(id bigserial primary key, at timestamptz not null default clock_timestamp(), data text)');
        await inWeb('echo first > /srv/uploads/note; sync');
        say('create', { ms: downMs });
      });

      if (PARTS.has('database')) {
        let minute = 0;
        let row = 0;
        await part('a row is deleted by mistake, and the drill keeps the minute before it', async () => {
          // The first copy begins as soon as the app runs, so it may be from before the note: a second one has it.
          const copy = (dataAt: Prisma.DateTimeFilter) => until('a copy that its log goes on from', () =>
            db.managedServiceBackup.findFirst({ where: { serviceId: id, state: 'DONE', databaseLogId: { not: null }, dataAt } }));
          await copy({});
          const noted = new Date();
          await db.managedService.update({ where: { id }, data: { backupDueAt: noted } });
          await copy({ gte: noted });
          const client = await writer(50);
          await sleep(75_000);
          row = client.acks[10].id;
          minute = Number(await sql('select (extract(epoch from clock_timestamp()) * 1000)::bigint'));
          await sleep(5_000);
          await sql(`delete from ledger where id = ${row}`);
          await inWeb('echo later > /srv/uploads/note; sync');
          await sleep(5_000);
          await client.stop();
          assert.equal(await sql(`select count(*) from ledger where id = ${row}`), '0');
          say('a row is deleted', { row, minuteBefore: iso(minute) });
        });

        await part('a storage that refuses is told of before the volume is full, and the log is sent once it answers', async () => {
          await until('a complete log', async () => (await log()).completeUntil!.getTime() > minute);
          const space = async () => {
            const [size, used] = (await guest(`df -B1 --output=size,used ${await mount(id)} | tail -1`)).split(/\s+/).map(Number);
            return { usedPercent: Math.round(used / size * 100), spool: Number(await guest(`ls ${await mount(id)}/data/db-data/archive | grep -c gz || true`)) };
          };
          const before = await space();
          await crash({ ORBIT_SERVICE_BACKUP_S3_SECRET_ACCESS_KEY: 'wrong' });
          const from = Date.now();
          await sql('create table if not exists churn(id int primary key, data text)');
          // Text that gzip can hardly make smaller, written over and over: the log grows, and the table does not.
          let busy = true;
          let refused = '';
          const churn = (async () => {
            while (busy && !refused) {
              refused = await sql("insert into churn select i, (select string_agg(md5(random()::text || i || g), '') from generate_series(1, 200) g) from generate_series(1, 5000) i "
                + 'on conflict (id) do update set data = excluded.data', 60);
            }
          })();
          const [notice] = await until('the notice', async () => { const all = notices('DATABASE_LOG_STOPPED'); return all.length ? all : null; });
          const toldAfterMs = Date.now() - from;
          const at = await space();
          busy = false;
          await churn;
          assert.equal(refused, '');
          const fullest = await space();
          assert.ok(at.usedPercent > before.usedPercent && fullest.usedPercent < 100, JSON.stringify({ before, at, fullest }));
          await answers();
          assert.equal((await read(id)).state, 'RUNNING');
          await crash();
          await until('the end of the alert', async () => notices('DATABASE_LOG_BACK').length === 1);
          await until('an empty spool', async () => (await space()).spool <= 1);
          assert.equal(notices('DATABASE_LOG_STOPPED').length, 1);
          say('a blocked archive', { before, whenTold: at, toldAfterMs, notice, fullest, after: await space() });
        });

        await part('the weekly test restores the copy and replays the log after it, from the storage alone', async () => {
          const test = await until('the restore test', () => db.managedServiceRestore.findFirst({ where: { serviceId: id, kind: 'TEST', state: { not: 'RUNNING' } } }), 25 * 60_000);
          assert.equal(test.state, 'DONE', test.failure ?? '');
          assert.ok((test.database as { segments: number }).segments > 0, JSON.stringify(test.database));
          say('weekly test', { state: test.state, tookMs: test.endedAt!.getTime() - test.startedAt.getTime(), database: test.database, folders: test.folders });
        });

        await part('the volume is lost while a client writes, and comes back from outside the cluster', async () => {
          const client = await writer(50);
          await sleep(200_000);
          const gone = await read(id);
          const lostAt = Date.now();
          await guest(`k3s kubectl -n orbit-cloud-services delete pvc ${gone.pvcName} --wait=false; k3s kubectl -n orbit-cloud-services delete pod ${gone.podName} --grace-period=0 --force --wait=false`);
          await until('the end of the volume', async () => {
            const images = await guest('cephadm shell -- rbd ls orbit-mr-rbd 2>/dev/null; cephadm shell -- rbd trash ls orbit-mr-rbd 2>/dev/null');
            return !(await claims()).includes(`persistentvolumeclaim/${gone.pvcName}`) && !images;
          });
          await client.stop();
          await until('the app without its volume', async () => (await read(id)).healthDetail === 'The hosted service volume is missing.');
          const from = Date.now();
          await backups.restore(caller, id, { at: new Date() }, false);
          const { downMs } = await settle(id, from);
          await answers();
          const kept = await stored();
          const acknowledged = client.acks.at(-1)!;
          const restored = client.acks.filter((ack) => kept.has(ack.id)).at(-1)!;
          // One client, so its rows were committed in order: what is missing is the end alone.
          assert.deepEqual(client.acks.filter((ack) => ack.id <= restored.id && !kept.has(ack.id)), []);
          const lostMs = acknowledged.at - restored.at;
          assert.ok(lostMs <= 5 * 60_000, `${lostMs}`);
          const done = await db.managedServiceRestore.findFirstOrThrow({ where: { serviceId: id, kind: 'RESTORE' }, orderBy: { startedAt: 'desc' } });
          say('restore after the loss', {
            lostAt: iso(lostAt), acknowledgedWrites: client.acks.length, lastAcknowledged: iso(acknowledged.at), lastRestored: iso(restored.at),
            lostSeconds: lostMs / 1000, restoreMs: downMs, database: done.database, notice: notices('RESTORED').at(-1)!.message,
          });
        });

        await part('a restore to the chosen minute brings the deleted row back, and is undone', async () => {
          await oneClaim(id);
          const last = await sql('select max(id) from ledger');
          let from = Date.now();
          await backups.restore(caller, id, { at: new Date(minute) }, false);
          const { downMs } = await settle(id, from);
          await answers();
          assert.equal(await sql(`select count(*) from ledger where id = ${row}`), '1');
          assert.equal(await sql(`select count(*) from ledger where at > to_timestamp(${minute} / 1000.0)`), '0');
          assert.equal(await inWeb('cat /srv/uploads/note'), 'first');
          const { undoBackupId, database } = await db.managedServiceRestore.findFirstOrThrow({ where: { serviceId: id, kind: 'RESTORE' }, orderBy: { startedAt: 'desc' } });
          const newest = await sql('select max(at) from ledger');
          await oneClaim(id);
          from = Date.now();
          await backups.restore(caller, id, { backupId: undoBackupId! }, false);
          const undone = await settle(id, from);
          await answers();
          assert.equal(await sql('select max(id) from ledger'), last);
          assert.equal(await sql(`select count(*) from ledger where id = ${row}`), '0');
          say('restore to a minute', { asked: iso(minute), row, newestRow: newest, database, downMs, undoDownMs: undone.downMs });
        });
      }

      if (PARTS.has('power')) await part('the power of the machine is cut while the database writes', async () => {
        const cuts: Record<string, unknown>[] = [];
        const acks: number[] = [];
        for (let round = 0; round < Number(process.env.ORBIT_SERVICES_LAB_CUTS ?? 5); round += 1) {
          const client = await writer(1_000);
          await sleep(8_000 + Math.random() * 25_000);
          await run('systemctl', ['kill', '--signal=SIGKILL', 'orbit-mr-lab.service']);
          const from = Date.now();
          await until('the end of the machine', () => run('systemctl', ['is-active', 'orbit-mr-lab.service']).then(() => false, () => true), 60_000);
          await client.stop();
          acks.push(...client.acks.map((ack) => ack.id));
          await run(join(process.env.ORBIT_SERVICES_LAB_SSH!, '../start.sh'), [], { maxBuffer: 1 << 24 });
          const bootedMs = Date.now() - from;
          await until('the app', async () => (await read(id)).state === 'RUNNING' && await sql('select 1', 5) === '1');
          const kept = await stored();
          const lost = acks.filter((ack) => !kept.has(ack));
          cuts.push({ acknowledged: client.acks.length, lost: lost.length, bootedMs, backMs: Date.now() - from });
          say('power cut', cuts.at(-1)!);
          assert.deepEqual(lost, []);
        }
        const collected = Date.now();
        await until('a complete log after the cuts', async () => (await log()).completeUntil!.getTime() > collected);
        assert.equal((await log()).failure, null);
        say('power cuts', { cuts: cuts.length, acknowledged: acks.length, lost: 0 });
      });
    }

    if (PARTS.has('disk')) {
      const control = new ServiceControl(db as unknown as PrismaService, lifecycle);
      const me = { accountId: owner.id, runnerId: null };
      const until = async <T>(what: string, look: () => Promise<T | null | undefined | false>): Promise<T> => {
        for (const from = Date.now(); ; await sleep(2_000)) {
          const found = await look();
          if (found) return found;
          assert.ok(Date.now() - from < 10 * 60_000, `never: ${what}`);
        }
      };
      // Redis declares /data as a VOLUME. The command fills it and the listed folder once, and runs the server.
      const start = (version: string, extra = ':') => [
        'mkdir -p /app/uploads',
        'for d in /app/uploads /data; do [ -e $d/seeded ] || { i=0; while [ $i -lt 200 ]; do head -c 20000 /dev/urandom > $d/f$i; i=$((i+1)); done; '
        + 'head -c 30000000 /dev/urandom > $d/big; ln -s f1 $d/link; chmod 640 $d/f2; touch $d/seeded; }; done',
        extra, `echo version ${version}`, 'sync', 'exec redis-server --port 8080 --save "" --protected-mode no',
      ].join('\n');
      const sums = async () => {
        const data = `${await mount(id)}/data`;
        assert.equal(await guest(`ls ${data}`), 'data\nuploads');
        return { listed: await checksum(`${data}/uploads`), fromImage: await checksum(`${data}/data`) };
      };
      const sizes = async () => ({
        claim: (await kube.persistentVolumeClaims.get((await read(id)).pvcName))!.spec.resources!.requests!.storage,
        filesystemGiB: Math.round(Number(await guest(`df -B1 --output=size ${await mount(id)} | tail -1`)) / 2 ** 30 * 10) / 10,
      });
      const agent = await agentSession(control);
      const cardsOf = async () => (await db.approval.findMany({ where: { sessionId: agent.session.id }, orderBy: { createdAt: 'asc' } })).map(({ toolName }) => toolName);
      const done = async (name: string, input: Record<string, unknown>) => {
        const { refused, text } = await agent.tool(name, input);
        assert.equal(refused, false, text);
        return JSON.parse(text) as { id: string; diskGiB: number };
      };
      let before: Awaited<ReturnType<typeof sums>>;

      await part('the agent makes an app that keeps a listed folder and one its image declares, on one card', async () => {
        const from = Date.now();
        const made = await done('service_create', {
          name: 'notes', from: { image: 'redis:7.2-alpine' }, command: start('one'), port: 8080, diskGiB: 5, folders: [UPLOADS],
        });
        id = (await db.managedService.findFirstOrThrow({ where: { accountId: owner.id, name: 'notes', deletedAt: null } })).id;
        assert.equal(made.diskGiB, 5);
        const { downMs } = await settle(id, from);
        before = await sums();
        const { writeSalt: _salt, writeDigest: _digest, ...card } = agent.cards[0];
        assert.deepEqual((card.components as { keptFolders: string[] }[])[0].keptFolders, ['data (/data, declared by the image)', 'uploads (/app/uploads)']);
        assert.deepEqual(await cardsOf(), [SERVICE_CREATE_APPROVAL_TOOL_NAME]);
        say('made', { ms: downMs, card, sums: before, ...await sizes() });
      });

      await part('both folders survive a deploy of another image, and a deploy that spoils them and fails', async () => {
        let from = Date.now();
        await done('service_deploy', { id, from: { image: 'redis:7.4-alpine' }, command: start('two') });
        const good = await settle(id, from);
        assert.equal(await versionRunning(id), 'two');
        assert.deepEqual(await sums(), before);
        from = Date.now();
        await done('service_deploy', { id, from: { image: 'redis:7.2-alpine' }, command: start('bad', 'rm /data/f1 /app/uploads/f1; echo spoilt >> /data/big; sync; exit 1') });
        const bad = await settle(id, from);
        assert.equal(await versionRunning(id), 'two');
        assert.deepEqual(await sums(), before);
        await oneClaim(id);
        const lost = await db.managedServiceRelease.findFirstOrThrow({ where: { serviceId: id, state: 'FAILED' } });
        say('deploys', { sums: before, downMs: good.downMs, returnedMs: bad.downMs, failure: lost.failure });
      });

      await part('the agent grows the disk with one more card, and what cannot be done is refused without one', async () => {
        const refusals: Record<string, string> = {};
        const refuse = async (what: string, diskGiB: number, want: RegExp) => {
          const { refused, text } = await agent.tool('service_grow_disk', { id, diskGiB });
          assert.ok(refused, text);
          assert.match(text, want);
          refusals[what] = text;
        };
        const quota = (storage: string) => guestScript(`k3s kubectl -n orbit-cloud-services patch resourcequota service-budget --type merge -p '{"spec":{"hard":{"requests.storage":"${storage}"}}}'`);
        await refuse('smaller', 4, /can grow and never shrink/);
        await refuse('above the limit', 33, /from 4 to 32/);
        await quota('15Gi');
        try { await refuse('no room', 8, /no room on the cluster to grow this disk from 5 to 8 GiB\. It needs 11 GiB/); } finally { await quota('128Gi'); }
        assert.deepEqual(await cardsOf(), [SERVICE_CREATE_APPROVAL_TOOL_NAME]);
        const [old, { podUid }] = [await sizes(), await read(id)];
        const from = Date.now();
        assert.equal((await done('service_grow_disk', { id, diskGiB: 8 })).diskGiB, 8);
        const { row, downMs } = await settle(id, from);
        assert.deepEqual(await cardsOf(), [SERVICE_CREATE_APPROVAL_TOOL_NAME, 'orbit_service_grow_disk']);
        assert.notEqual(row.podUid, podUid);
        assert.deepEqual(await sums(), before);
        const now = await sizes();
        assert.equal(now.claim, '8Gi');
        assert.ok(now.filesystemGiB > 7.5, `${now.filesystemGiB}`);
        say('grown', { sums: await sums(), downMs, old, now, refusals });
      });

      await part('the free space is in the API, and the owner is told once before the disk is full', async () => {
        const notices = () => said.filter((line) => line.startsWith('NOTICE') && line.includes('DISK_LOW'));
        const calm = await until('a reading', async () => { const { disk } = await control.get(me, id); return disk && disk.totalBytes > 7.5 * 2 ** 30 && disk; });
        assert.equal(calm.low, false);
        // From inside the App: gVisor keeps a file that the node deletes open, and its room with it.
        const inApp = (command: string) => guest(`k3s kubectl -n orbit-cloud-services exec ${serviceRunPodName(id)} -- /.orbit/init ctl run -- ${command}`);
        await inApp('fallocate -l 7G /app/uploads/filler');
        await until('the alert', async () => notices().length > 0);
        const full = await control.get(me, id);
        assert.deepEqual([full.disk!.low, full.disk!.largestFolder], [true, 'uploads']);
        await sleep(30_000);
        assert.equal(notices().length, 1);
        await inApp('rm /app/uploads/filler');
        await until('room again', async () => (await control.get(me, id)).disk!.low === false);
        assert.equal(notices().length, 1);
        assert.deepEqual(await sums(), before);
        say('nearly full', { calm, full: full.disk, folders: full.folders, notice: notices()[0] });
      });

      if (BACKUPS) await part('a copy has both folders, and a lost volume comes back from it at its new size', async () => {
        const backups = createServiceBackups(lifecycle, BACKUPS)!;
        const from = Date.now();
        await done('service_deploy', { id, from: { image: 'redis:7.4-alpine' }, command: start('three') });
        await settle(id, from);
        const copy = await until('a copy', () => db.managedServiceBackup.findFirst({ where: { serviceId: id, state: 'DONE', dataAt: { gte: new Date(from) } } }));
        assert.deepEqual((copy.folders as { name: string }[]).map(({ name }) => name).sort(), ['data', 'uploads']);
        await oneClaim(id);
        const row = await read(id);
        await guest(`k3s kubectl -n orbit-cloud-services delete pvc ${row.pvcName} --wait=false; k3s kubectl -n orbit-cloud-services delete pod ${row.podName} --wait=false`);
        await until('the end of the volume', async () => !(await claims()).length);
        await until('the app without its volume', async () => (await read(id)).healthDetail === 'The hosted service volume is missing.');
        const asked = Date.now();
        await backups.restore(caller, id, { backupId: copy.id }, false);
        const { downMs } = await settle(id, asked);
        assert.deepEqual(await sums(), before);
        assert.equal((await sizes()).claim, '8Gi');
        await oneClaim(id);
        say('restored', { sums: await sums(), folders: copy.folders, restoreMs: downMs, ...await sizes() });
      });
      agent.close();
    }

    if (PARTS.has('public')) {
      const DAY = 24 * 60 * 60_000;
      const bridge = '172.17.0.1'; // Docker's own, where the gateway's container reaches this host
      let ahead = 0;
      const preview = new PreviewService(
        db as unknown as PrismaService, new ConfigService({ PUBLIC_ORIGIN: 'https://orbit.invalid' }),
        { enabled: true, lifecycle: { sandbox: profile.sandbox, previews: { on: true } } } as unknown as SandboxRuntime,
        { enabled: true, problem: null }, undefined, lifecycle,
      );
      preview.now = () => new Date(Date.now() + ahead);
      const secret = 'lab';
      class PreviewApp {}
      Module({
        imports: [JwtModule.register({ secret })], controllers: [PreviewController],
        providers: [JwtAuthGuard, { provide: PreviewService, useValue: preview }, { provide: PatService, useValue: {} },
          { provide: Impersonation, useValue: new Impersonation(createImpersonationJwt(new ConfigService({ JWT_SECRET: secret }))) }],
      })(PreviewApp);
      const web = await NestFactory.create(PreviewApp, { logger: ['error'] });
      web.setGlobalPrefix('api', { exclude: PREVIEW_PREFIX_EXCLUSIONS });
      await web.listen(0, bridge);
      const freePort = async () => {
        const probe = http.createServer().listen(0, bridge);
        await new Promise((ready) => probe.once('listening', ready));
        const { port } = probe.address() as AddressInfo;
        await new Promise((closed) => probe.close(closed));
        return port;
      };
      const edgePort = await freePort();
      const tunnel = spawn(process.env.ORBIT_SERVICES_LAB_SSH!, ['tunnel', `${bridge}:${edgePort}`], { stdio: 'inherit', detached: true });

      // The gateway as it is deployed: both files of this checkout, with the two addresses filled in.
      const repo = resolve(__dirname, '../../../..');
      const conf = mkdtempSync(join(tmpdir(), 'orbit-lab-gateway-'));
      mkdirSync(`${conf}/preview-listener/http`, { recursive: true });
      cpSync(`${repo}/gateway/nginx.conf`, `${conf}/default.conf`);
      const apiserverPort = (web.getHttpServer().address() as AddressInfo).port;
      writeFileSync(`${conf}/preview-listener/http/preview.conf`, readFileSync(`${repo}/gateway/preview-listener/http/preview.conf.example`, 'utf8')
        .replaceAll('__PREVIEW_DOMAIN__', profile.sandbox!.preview!.domain).replaceAll('__PREVIEW_EDGE_UPSTREAM__', `${bridge}:${edgePort}`)
        .replaceAll('set $apiserver apiserver:3000;', `set $apiserver ${bridge}:${apiserverPort};`));
      await run('chmod', ['-R', 'a+rX', conf]);
      const container = `orbit-lab-gateway-${process.pid}`;
      await run('docker', ['run', '-d', '--rm', '--name', container, '-p', '127.0.0.1::80', '-v', `${conf}/default.conf:/etc/nginx/conf.d/default.conf:ro`,
        '-v', `${conf}/preview-listener:/etc/nginx/preview-listener:ro`, 'nginx:alpine']);
      t.after(async () => {
        await run('docker', ['rm', '-f', container]).catch(() => undefined);
        process.kill(-tunnel.pid!, 'SIGTERM');
        await web.close();
      });
      const gateway = Number((await run('docker', ['port', container, '80'])).stdout.trim().split(':').at(-1));

      let host = '';
      type Visit = { status: number; robots: string | undefined; setCookie: string | undefined; body: string };
      /** One request from the internet's side: no Orbit cookie, unless the visitor has pressed Continue. */
      const visit = (path = '/health', headers: Record<string, string> = {}, onData?: (chunk: string) => void) => new Promise<Visit>((done, fail) => {
        http.get({ host: '127.0.0.1', port: gateway, path, agent: false, headers: { host, accept: '*/*', ...headers } }, (response) => {
          let body = '';
          response.on('data', (chunk: Buffer) => { body += chunk; onData?.(chunk.toString()); });
          response.on('end', () => done({
            status: response.statusCode!, robots: response.headers['x-robots-tag'] as string | undefined,
            setCookie: response.headers['set-cookie']?.join('; '), body,
          }));
          response.on('error', fail);
        }).on('error', fail);
      });
      const browser = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
      const pressed = { ...browser, cookie: `${PREVIEW_PUBLIC_ACK_COOKIE}=1` };
      const NOINDEX = 'noindex, nofollow, noarchive';
      // No folder is kept, so nothing is copied and the bucket is never asked.
      const backups = createServiceBackups(lifecycle, BACKUPS ?? { endpoint: 'https://bucket.invalid', bucket: 'b', region: 'auto', accessKeyId: 'a', secretAccessKey: 's' });
      const control = new ServiceControl(db as unknown as PrismaService, lifecycle, backups);
      const door = { accountId: owner.id, runnerId: null };
      const administrator = { userId: owner.id, email: OWNER };
      const admin = new ServiceAdminController(undefined as never, db as unknown as PrismaService, lifecycle);

      await part('an App that is public until turned off answers anyone, also after 8 days, and stops when its owner says so', async () => {
        await db.sandboxDeploymentSetting.upsert({ where: { id: 1 }, create: { id: 1, publicPreviews: true }, update: { publicPreviews: true } });
        const slow = 'printf "#!/bin/sh\\necho Content-Type: text/plain\\necho\\ni=0; while [ \\$i -lt 20 ]; do echo tick \\$i; i=\\$((i+1)); sleep 1; done\\n"';
        const made = await lifecycle.create(caller, {
          name: 'site', port: 8080, from: busybox, healthPath: '/health',
          command: `mkdir -p /www/cgi-bin; echo hello from the lab > /www/health; cp /www/health /www/index.html; ${slow} > /www/cgi-bin/slow; chmod +x /www/cgi-bin/slow; exec httpd -f -p 8080 -h /www`,
        });
        id = made.id;
        await settle(id, Date.now());
        host = (await db.managedSandboxRoute.findUniqueOrThrow({ where: { serviceId: id } })).host;
        const facts: Record<string, unknown> = {};
        const look = async (name: string, want: Partial<Visit>, ...request: Parameters<typeof visit>) => {
          const got = await visit(...request);
          facts[name] = { status: got.status, robots: got.robots ?? 'none' };
          for (const [key, value] of Object.entries(want)) assert.equal(got[key as keyof Visit], value, `${name}: ${JSON.stringify(got)}`);
          return got;
        };
        const hello = { status: 200, body: 'hello from the lab\n' };

        await look('private', { status: 401 });
        await control.setVisibility(door, id, { visibility: 'public', publicMinutes: 7 * 24 * 60 });
        await look('public for 7 days', { ...hello, robots: NOINDEX });
        const timedAck = await visit('/.orbit/public-ack?rt=%2F');
        assert.equal(timedAck.status, 302);
        assert.match(timedAck.setCookie ?? '', /Max-Age=86400(?:;|$)/);
        ahead = 8 * DAY;
        await look('the same after 8 days', { status: 401 });
        ahead = 0;

        await control.setVisibility(door, id, { visibility: 'public', untilTurnedOff: true });
        await look('public until turned off', { ...hello, robots: undefined });
        const permanentAck = await visit('/.orbit/public-ack?rt=%2F');
        assert.equal(permanentAck.status, 302);
        assert.match(permanentAck.setCookie ?? '', /Max-Age=2592000(?:;|$)/);
        ahead = 8 * DAY;
        await look('the same after 8 days, permanent', { ...hello, robots: undefined });
        ahead = 0;
        assert.match((await look('a browser’s first visit', { status: 200, robots: NOINDEX }, '/', browser)).body, /not affiliated with Orbit/);
        await look('after Continue', { ...hello, robots: undefined }, '/', pressed);

        await admin.revokeRoute(administrator, (await admin.publicRoutes()).routes[0].id);
        await look('revoked by an administrator', { status: 401 });
        await assert.rejects(control.setVisibility(door, id, { visibility: 'public', untilTurnedOff: true }), /revoked public access/);
        await look('after the owner tried again', { status: 401 });
        await admin.allowRoute(administrator, (await admin.publicRoutes()).routes[0].id);
        await look('allowed again, not yet published', { status: 401 });
        await control.setVisibility(door, id, { visibility: 'public', untilTurnedOff: true });
        await look('published again', hello);

        // A request that began before the owner turned it off, and the ones after.
        let offAt = 0;
        let lastByteAt = 0;
        let begun!: () => void;
        const streaming = new Promise<void>((started) => { begun = started; });
        const open = visit('/cgi-bin/slow', {}, () => { lastByteAt = Date.now(); begun(); });
        await streaming;
        await control.setVisibility(door, id, { visibility: 'owner' });
        offAt = Date.now();
        await look('the next request after the owner turned it off', { status: 401 });
        facts.refusedAfterMs = Date.now() - offAt;
        const answer = await open;
        facts.openResponseWentOnForMs = Math.max(0, lastByteAt - offAt);
        facts.openResponseLines = answer.body.trim().split('\n').length;
        say('public until turned off', facts);
      });

      await part('permanent public request budgets and what their counter costs', async () => {
        const counter = new PreviewRateLimiter();
        const counterCpuFrom = process.cpuUsage();
        const counterFrom = performance.now();
        for (let i = 0; i < 3_000; i += 1) counter.take('counter.preview.invalid', `visitor-${i % 6}`, true, i * 20);
        const counterCpu = process.cpuUsage(counterCpuFrom);
        const counterMs = performance.now() - counterFrom;
        say('the counter at 3,000 requests in one minute', {
          wallMs: Math.round(counterMs * 100) / 100,
          cpuMs: Math.round((counterCpu.user + counterCpu.system) / 10) / 100,
          cpuMicrosecondsPerRequest: Math.round((counterCpu.user + counterCpu.system) / 3_000 * 100) / 100,
        });

        await control.setVisibility(door, id, { visibility: 'public', untilTurnedOff: true });
        await sleep(61_000); // the apiserver's minute starts empty
        const statuses: number[] = [];
        const from = Date.now();
        const previewCpuFrom = process.cpuUsage();
        for (let i = 0; i < 160; i += 1) {
          statuses.push((await visit()).status);
          await sleep(60);
        }
        const previewCpu = process.cpuUsage(previewCpuFrom);
        const elapsedMs = Date.now() - from;
        const count = (status: number) => statuses.filter((each) => each === status).length;
        assert.equal(count(200), 160, statuses.join(','));
        assert.equal(count(429), 0, statuses.join(','));
        say('one visitor, 160 requests', {
          seconds: Math.round(elapsedMs / 100) / 10,
          ok: count(200), tooMany: count(429), firstRefused: statuses.indexOf(429) + 1,
          // The lab's apiserver and HTTP client share this process, so this is an upper bound for the server alone.
          previewProcessCpuMs: Math.round((previewCpu.user + previewCpu.system) / 1000 * 100) / 100,
        });
        await control.setVisibility(door, id, { visibility: 'owner' });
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
