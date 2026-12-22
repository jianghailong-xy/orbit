/**
 * The sandbox lifecycle (sandbox-lifecycle.ts; docs/sandbox-design.md §4.2, §4.3, §4.5, §6 and acceptance §12.3, §12.4,
 * §12.6) over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, a fake Kubernetes namespace whose
 * API server sends every Pod through the real sandbox admission (`reviewSandboxPodAdmission`, the rows read from this
 * database), a registry played in memory, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-lifecycle.pg.spec.ts
 *
 *   (1) a create goes through every state to RUNNING: the row before any object; the digest, Env, WorkingDir and size
 *       from the registry; the PVC with its labels; the unpack Pod running only the copier; the run Pod; hasRun when the
 *       supervisor first accepts commands; every Pod sized from the reservation the row holds;
 *   (2) a stop keeps the volume, and a wake from another session waits for the old VolumeAttachment, then runs on the
 *       same volume at the size it asks for, the volume's claim grown to what the larger cpu gives before the Pod
 *       mounts it (S26), and never shrunk by a wake with less;
 *   (3) a Pod killed at its memory limit stops the sandbox as OUT_OF_MEMORY, a Pod gone as LOST, the volume kept;
 *   (4) every deadline, by a forced stall: each state before the first run FAILED at its deadline, with the state and
 *       the deadline in the failure, its reservation given back and no PVC left; WAKING FAILED with its volume kept and
 *       woken again; SEEDING's stall and cap leave it RUNNING with the seed's failure; STOPPING past its deadline
 *       deletes the Pod with no grace;
 *   (5) the failure rules on the spot: an image over the ceiling, a copier out of disk, an image that is not pulled,
 *       a supervisor whose egress is not confined, a stop before the first run;
 *   (6) the purge 30 days on, the clock moved: PURGED, its PVC deleted and no Pod started, and a wake refused after
 *       it; sandbox_delete does the same at once, of a stopped sandbox and of a running one;
 *   (7) after all of it, no capacity row exists for the sandboxes: each holds only its own reservation;
 *   (8) a create that names no image takes the profile's default image with no registry call, and an agent's
 *       reference to a private registry, the default's own included, is refused before any connection;
 *   (9) the namespace's ResourceQuota refusing the volume, the unpack Pod or the run Pod (403, "exceeded quota") queues
 *       the sandbox for room (§16; the queue's own rules are the sandbox-queue-*.pg.spec.ts files'), and at the queue's
 *       limit it ends as it did before the queue, SANDBOX_NO_CAPACITY, never a stall or LOST, with no figure of the
 *       quota: a create FAILED with no PVC left, a wake STOPPED again with its volume kept; once the quota has room,
 *       the same create and wake run; a wake whose volume's growth the quota refuses is queued the same way, with no
 *       Pod and its volume at the size it had, and grows and runs once there is room;
 *  (10) memory follows CPU into the Pods: a create of 4 cores gets Pods requesting 4 CPU and 16 GiB (memory request =
 *       limit) with a CPU limit of cpuLimitFactor x 4, the default create 1 CPU and 4 GiB; a profile's
 *       memoryGiBPerCore changes the memory; a wake with a new cpu runs a Pod of the new size; with the
 *       administrators' largest cleared, a create Orbit no longer refuses is the quota's to refuse: it cannot fit.
 *
 * Each case has an environment of its own (deployment and namespace), and accounts of its own.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { RunStatus, uuidToBase62 } from '@orbit/shared';
import { RunnerStatus, type ManagedSandbox, type ManagedSandboxState, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { decideSessionSource } from '../projects/session-source';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { testAndroidProfile } from '../test-support/android-sandbox-profile.fixture';
import { sandboxUsage } from './sandbox-usage';
import { SandboxSweep } from './sandbox-sweep';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import type { PersistentVolumeClaim, Pod, SandboxKubeClient } from './kube-client';
import type { PodAdmissionRequest } from './managed-runner-admission';
import { reviewSandboxPodAdmission } from './managed-runner-admission.controller';
import { SANDBOX_CPU_LIMIT_FACTOR, SANDBOX_CPU_REQUEST_FACTOR, SANDBOX_EPHEMERAL_MIB, SANDBOX_MEMORY_REQUEST_FACTOR, sandboxSizes } from './managed-sandbox-capacity';
import { scaledCpuMillis, scaledMemoryMiB } from './sandbox-sizes';
import { canonicalCpu, canonicalMiB, SANDBOX_SERVE_COMMAND, SANDBOX_UNPACK_COMMAND, sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { SANDBOX_KEEP_DAYS, SandboxLifecycle, type SandboxEvent } from './sandbox-lifecycle';
import { SANDBOX_CANNOT_FIT_FAILURE, SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS, SANDBOX_QUEUE_PASS_EVERY_MS } from './sandbox-queue';
import { RegistryImageResolver, RegistryUnavailable, SandboxImageRefused, type ResolvedSandboxImage, type SandboxImageResolver } from './sandbox-registry';

const URL = process.env.COORDINATOR_PG_URL;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };
const SECOND = 1000;
const DAY = 86_400_000;

const POSTGRES: ResolvedSandboxImage = {
  digest: `sha256:${'d'.repeat(64)}`,
  env: ['PATH=/usr/lib/postgresql/17/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'PGDATA=/var/lib/postgresql/data'],
  workingDir: null,
  sizeBytes: 158_000_000,
};

/**
 * What the API server writes into a Pod before admission sees it, where the manager left a field out: k3s v1.36.5's
 * defaults as T8 captured them (managed-sandbox-admission.fixture.json), which the webhook expects (DEFAULTED_SPEC in
 * managed-sandbox-pods.ts). The fake API server adds none of them by itself.
 */
function asTheApiServerSendsIt(request: PodAdmissionRequest): PodAdmissionRequest {
  const pod = structuredClone(request.object) as Pod & { spec: Record<string, unknown> };
  const defaults: Record<string, unknown> = {
    schedulerName: 'default-scheduler',
    securityContext: {},
    serviceAccountName: 'default',
    serviceAccount: 'default',
    priority: 0,
    preemptionPolicy: 'PreemptLowerPriority',
    terminationGracePeriodSeconds: 30,
    tolerations: [
      { key: 'node.kubernetes.io/not-ready', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
      { key: 'node.kubernetes.io/unreachable', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
    ],
  };
  for (const [key, value] of Object.entries(defaults)) if (!(key in pod.spec)) pod.spec[key] = value;
  for (const list of ['initContainers', 'containers']) {
    for (const c of (pod.spec[list] as Array<Record<string, unknown>> | undefined) ?? []) {
      c.terminationMessagePath ??= '/dev/termination-log';
      c.terminationMessagePolicy ??= 'File';
    }
  }
  return { ...request, object: pod };
}

/** A registry in memory: each reference answers what the case set, postgres:17 by default. */
class FakeImages implements SandboxImageResolver {
  readonly answers = new Map<string, ResolvedSandboxImage | Error>();
  /** References whose registry takes the request and never finishes its answer. */
  readonly hanging = new Set<string>();
  calls = 0;
  async resolve(imageRef: string): Promise<ResolvedSandboxImage> {
    this.calls += 1;
    if (this.hanging.has(imageRef)) return new Promise(() => undefined);
    const answer = this.answers.get(imageRef) ?? POSTGRES;
    if (answer instanceof Error) throw answer;
    return answer;
  }
}

test('the sandbox lifecycle: transitions, deadlines, failure rules, purge and delete', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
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

  /** An environment of the case's own: its deployment and namespace, its clock, and the supervisor's answer. */
  const environment = async (options: { android?: boolean; realRegistry?: boolean; resolvingSeconds?: number } = {}) => {
    const profile = testManagedRunnerProfile({ clusterKey: `sandbox-lifecycle-${randomUUID()}`, sandbox: true });
    profile.environmentId = `sbx-${randomUUID().slice(0, 8)}`;
    if (options.resolvingSeconds) profile.sandbox!.deadlines = { ...profile.sandbox!.deadlines, resolvingSeconds: options.resolvingSeconds };
    const sandbox = profile.sandbox!;
    if (options.android) sandbox.android = testAndroidProfile();
    const cluster = new FakeKubeCluster(sandbox.context.namespace);
    // The API server's admission: the real sandbox webhook, reading the row the Pod's name points at from this database.
    cluster.admission = async (request) => {
      const decision = await reviewSandboxPodAdmission(db as unknown as PrismaService, profile, { enabled: true }, asTheApiServerSendsIt(request));
      return decision.allowed ? { allowed: true } : { allowed: false, message: `${decision.code}: ${decision.message}` };
    };
    let supervisor = 'confined';
    cluster.onExec = (exec) => {
      if (options.android && exec.command[0] === '/.orbit/orbit-emu-init') {
        if (exec.command[2] === 'reset') { exec.exit(0); return; }
        assert.deepEqual(exec.command.slice(1), ['ctl', 'status']);
        exec.stdout(JSON.stringify({ ready: supervisor === 'confined' }));
        exec.exit(0);
        return;
      }
      assert.deepEqual(exec.command, ['/.orbit/init', 'ctl', 'status'], 'the manager runs only the supervisor\'s status');
      exec.stdout(JSON.stringify({ state: supervisor, probeTargets: sandbox.sandboxProbeTargets, breaches: [], commandsRunning: 0 }));
      exec.exit(0);
    };
    const clock = { now: new Date('2026-12-02T10:00:00.000Z') };
    const images = new FakeImages();
    // What the row said at the moment each Kubernetes object was asked for: the row comes first (§6).
    const rowAtCreate: Array<{ object: string; state: ManagedSandboxState | undefined }> = [];
    const base = cluster.sandboxClient({ username: sandbox.context.username });
    // `sandbox-<id>`, `sandbox-<id>-unpack`, `sandbox-<id>-run`: the row the object belongs to.
    const stateOf = async (objectName: string) =>
      (await db.managedSandbox.findUnique({ where: { id: objectName.slice('sandbox-'.length, 'sandbox-'.length + 36) } }))?.state;
    let lingering = false;
    const kube: SandboxKubeClient = {
      ...base,
      persistentVolumeClaims: {
        ...base.persistentVolumeClaims,
        create: async (claim, options) => {
          rowAtCreate.push({ object: claim.metadata.name, state: await stateOf(claim.metadata.name) });
          return base.persistentVolumeClaims.create(claim, options);
        },
      },
      pods: {
        ...base.pods,
        create: async (pod, options) => {
          rowAtCreate.push({ object: pod.metadata.name, state: await stateOf(pod.metadata.name) });
          return base.pods.create(pod, options);
        },
        // With `lingering`, a delete with a grace leaves the Pod terminating, as a node that never answers would.
        delete: async (name, options) => {
          if (lingering && (options?.gracePeriodSeconds ?? 30) > 0 && cluster.object('pods', name)) {
            cluster.calls.push({ op: 'delete', kind: 'pods', name, gracePeriodSeconds: options?.gracePeriodSeconds });
            cluster.mutate<Pod>('pods', name, (pod) => {
              pod.metadata.deletionTimestamp ??= new Date().toISOString();
            });
            return;
          }
          return base.pods.delete(name, options);
        },
      },
    };
    // The real resolver, for a reference it must refuse before it connects anywhere; otherwise the registry in memory.
    const lifecycle = new SandboxLifecycle(db, kube, profile, options.realRegistry ? new RegistryImageResolver() : images, { now: () => clock.now, log: quiet,
      ...(options.android && { readiness: { refusal: async () => null, androidRefusal: async () => null } }),
    });

    const account = async () => (await db.user.create({ data: { email: `sandbox-life-${randomUUID()}@example.invalid`, name: 'sandbox-life' } })).id;
    /** A live session of the account, on a runner of its own. */
    const session = async (ownerId: string): Promise<string> => {
      const runnerId = randomUUID();
      await db.runner.create({
        data: { id: runnerId, name: 'sandbox lifecycle machine', ownerId, tokenHash: createHash('sha256').update(`r-${runnerId}`).digest('hex'), status: RunnerStatus.ONLINE, maxConcurrent: 4 },
      });
      const workspaceId = randomUUID();
      await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: `ws-${workspaceId.slice(0, 8)}`, enabled: true, workDir: '/tmp/sandbox-lifecycle' } });
      const decision = await decideSessionSource(db as unknown as PrismaService, null);
      return (await db.session.create({
        data: {
          title: 'a session', prompt: 'test in a sandbox', turnState: turnStateOfWord(RunStatus.RUNNING), ownerId, creatorId: ownerId, workspaceId,
          assignedRunnerId: runnerId, provider: 'claude', providerBuiltin: true, ...decision.columns,
        },
        select: { id: true },
      })).id;
    };
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
    /** Steps until the sandbox is in `state`, at most `steps` of them. */
    const drive = async (id: string, state: ManagedSandboxState, steps = 8): Promise<ManagedSandbox> => {
      for (let i = 0; i < steps; i += 1) {
        const now = await row(id);
        if (now.state === state) return now;
        await lifecycle.advance(id);
      }
      const last = await row(id);
      assert.equal(last.state, state, `sandbox ${id} did not reach ${state}: ${last.state} ${last.failure ?? ''}`);
      return last;
    };
    /** A sandbox made and RUNNING: the unpack Pod's copy succeeds when it is asked for. */
    const running = async (accountId: string, over: Partial<Parameters<SandboxLifecycle['create']>[0]> = {}): Promise<ManagedSandbox> => {
      const made = await lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17', ...over });
      await drive(made.id, 'UNPACKING');
      await lifecycle.advance(made.id);
      cluster.stopPod(sandboxUnpackPodName(made.id), 0);
      return drive(made.id, over.seed ? 'SEEDING' : 'RUNNING');
    };
    const later = (ms: number) => {
      clock.now = new Date(clock.now.getTime() + ms);
    };
    const pvcOf = (id: string) => cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', `sandbox-${id}`);
    /** The sum of this environment's rows' own reservations (MiB, GiB), and how many capacity rows the sandboxes have: none. */
    const ledger = async () => {
      const [p] = (await sql.query(`SELECT count(*) AS n FROM managed_runner_capacity WHERE cluster_key = $1 OR namespace = $2`, [profile.clusterKey, sandbox.context.namespace])).rows;
      const [s] = (await sql.query(
        `SELECT coalesce(sum(reserved_cpu), 0) AS cpu, coalesce(sum(reserved_memory_mib), 0) AS memory, coalesce(sum(reserved_ephemeral_mib), 0) AS ephemeral,
                coalesce(sum(reserved_pods), 0) AS pods, coalesce(sum(reserved_attachments), 0) AS attachments, coalesce(sum(reserved_disk_gib), 0) AS disk
           FROM managed_sandbox WHERE deployment_id = $1`, [profile.environmentId])).rows;
      return {
        poolRows: Number(p.n),
        rows: [Number(s.cpu), Number(s.memory), Number(s.ephemeral), Number(s.pods), Number(s.attachments), Number(s.disk)],
      };
    };
    return {
      kube, profile, sandbox, cluster, lifecycle, clock, images, rowAtCreate, account, session, row, drive, running, later, pvcOf, ledger,
      setSupervisor: (state: string) => {
        supervisor = state;
      },
      setLingering: (on: boolean) => {
        lingering = on;
      },
    };
  };

  const resourcesOf = (pod: Pod) => [...((pod.spec.initContainers as Array<{ resources: unknown }> | undefined) ?? []), ...(pod.spec.containers as Array<{ resources: unknown }>)].map((c) => c.resources);

  await t.test('Android queues for quota, meters only ready devices, and discards them on idle or TTL', async (androidTest) => {
    const w = await environment({ android: true });
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    // Keep captured core-hours in the current month and finish the synthetic runs before the HTTP clock.
    w.clock.now = new Date(Date.now() - 20 * 60_000);
    const create = (ttlMinutes: number, runsForSessionId: string | null) => w.lifecycle.create({ kind: 'ANDROID', accountId, ttlMinutes,
      purpose: 'Check the app on Android', createdBySessionId: runsForSessionId, runsForSessionId, createdByRunnerId: null });

    // Read the lifecycle's actual rows through the production authenticated HTTP routes. The child
    // uses the same deployment and DB, but does not start a second worker or talk to Kubernetes.
    const scratch = mkdtempSync(path.join(tmpdir(), 'sandbox-android-wire-'));
    androidTest.after(() => rmSync(scratch, { recursive: true, force: true }));
    const preload = path.join(scratch, 'sandbox.cjs');
    writeFileSync(preload, String.raw`const Module = require('node:module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (request.endsWith('/sandbox-worker') && exported.createSandboxRuntime) {
    exported.createSandboxRuntime = (deps) => {
      const { SandboxLifecycle } = require(process.env.SPEC_BUILD_DIR + '/managed-runners/sandbox-lifecycle.js');
      const { testManagedRunnerProfile } = require(process.env.SPEC_BUILD_DIR + '/test-support/managed-runner-profile.fixture.js');
      const profile = testManagedRunnerProfile({ sandbox: true });
      profile.environmentId = process.env.SPEC_ENVIRONMENT_ID;
      const lifecycle = new SandboxLifecycle(deps.prisma, {}, profile, {});
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`);
    const password = randomUUID();
    const { email } = await db.user.update({ where: { id: accountId }, data: { passwordHash: hashPassword(password) } });
    const api = await startApiserver(url, randomUUID(), {
      NODE_OPTIONS: `--require ${preload}`,
      SPEC_BUILD_DIR: path.resolve(__dirname, '..'),
      SPEC_ENVIRONMENT_ID: w.lifecycle.deploymentId,
    });
    androidTest.after(() => api.stop());
    const login = await call(api, 'POST', '/api/auth/login', undefined, { email, password });
    assert.equal(login.status, 201, login.text);
    const read = async (route: string) => {
      const response = await call(api, 'GET', `/api/sandboxes${route}`, login.json.accessToken);
      assert.equal(response.status, 200, response.text);
      return response.json;
    };
    const list = async () => read(`?runsForSessionId=${uuidToBase62(sessionId)}`);
    const capture = async () => ({ session: await list(), account: await read('/account/page') });
    const device = await create(1, sessionId);
    assert.deepEqual([device.kind, device.androidProfile, device.state, device.pvcName, device.reservedAttachments, device.reservedDiskGiB],
      ['ANDROID', 'api36-phone', 'STARTING', null, 0, 0]);
    w.cluster.resourceQuota = { name: 'sandbox', hard: { pods: 0 } };
    await w.drive(device.id, 'QUEUED');
    const second = await create(120, null);
    assert.deepEqual([second.state, second.queuedFrom], ['QUEUED', 'STARTING']);
    const queued = await capture();
    assert.deepEqual(queued.session.map((row: { kind: string; profile: string; state: string }) => [row.kind, row.profile, row.state]),
      [['ANDROID', 'api36-phone', 'QUEUED']]);
    w.cluster.resourceQuota = undefined;
    w.setSupervisor('booting');
    w.later(30_000);
    await w.lifecycle.queuePass();
    await w.lifecycle.advance(device.id);
    assert.equal((await w.row(device.id)).state, 'STARTING');
    assert.equal(await db.managedSandboxRun.count({ where: { sandboxId: device.id } }), 0);
    w.setSupervisor('confined');
    await w.drive(device.id, 'RUNNING');
    const live = await w.drive(second.id, 'RUNNING');
    const running = await capture();
    const reset = await w.lifecycle.beginReset(accountId, second.id, null, 'a'.repeat(32));
    assert.equal((await w.row(second.id)).state, 'STOPPING');
    const restored = await w.drive(second.id, 'RUNNING');
    assert.equal(restored.stopsAt?.getTime(), live.stopsAt?.getTime());
    assert.equal((await db.managedSandboxExec.findUniqueOrThrow({ where: { id: reset.id } })).exitCode, 0);
    const sweep = new SandboxSweep(db, w.kube, w.lifecycle, null, { now: () => w.clock.now, log: quiet });
    w.later(60_000);
    await sweep.sweep();
    for (const [row, reason] of [[device, 'TTL'], [second, 'IDLE']] as const) {
      if (reason === 'IDLE') { w.later(15 * 60_000); await sweep.sweep(); }
      const ended = await w.drive(row.id, 'PURGED');
      assert.deepEqual([ended.stopReason, ended.purgeAt, ended.reservedPods, ended.reservedCpu], [reason, null, 0, 0]);
      const runs = await db.managedSandboxRun.findMany({ where: { sandboxId: row.id } });
      assert.equal(runs.length, 1);
      assert.equal(runs[0].cpu, 2000);
      assert.equal(sandboxUsage(runs, w.clock.now).sandboxes[0].coreHours, reason === 'TTL' ? 0.033 : 0.533);
      assert.equal(runs[0].endedAt?.getTime(), w.clock.now.getTime());
      await assert.rejects(w.lifecycle.wake({ accountId, sandboxId: row.id, runsForSessionId: null }), /discarded on stop/);
    }
    assert.equal(w.cluster.count('create', 'persistentvolumeclaims'), 0);
    const purged = await capture();
    const usage = await read('/usage');
    const history = await read(`/${uuidToBase62(device.id)}/history`);
    assert.ok(purged.session.every((row: { state: string; purgeAt: string | null }) => row.state === 'PURGED' && row.purgeAt === null));
    assert.deepEqual(history.slice(-2).map((event: { kind: string }) => event.kind), ['STOPPED', 'PURGED']);
    // Regenerate the committed web fixture with SANDBOX_ANDROID_WIRE_OUT=/absolute/path/sandboxAndroidPayloads.json.
    const out = process.env.SANDBOX_ANDROID_WIRE_OUT;
    if (out) writeFileSync(out, `${JSON.stringify({ sessionId: uuidToBase62(sessionId), queued, running, purged, usage, history }, null, 2)}\n`);
  });

  await t.test('KVM contention leaves Linux admission open and an explicit delete wins during Android reset', async () => {
    const w = await environment({ android: true });
    const accountId = await w.account();
    const request = { accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null };
    const device = await w.lifecycle.create({ ...request, kind: 'ANDROID' });
    const since = w.clock.now;
    w.cluster.scheduler = { reason: 'Unschedulable', message: 'Insufficient devices.kubevirt.io/kvm', since: () => since };
    await w.lifecycle.advance(device.id);
    w.later(30_000);
    const queued = await w.drive(device.id, 'QUEUED');
    assert.equal(queued.queueCause, 'SCHEDULER');
    assert.equal(w.cluster.object('pods', device.podName!), undefined);
    const linux = await w.lifecycle.create({ ...request, cpuMillis: 2000 });
    assert.equal(linux.state, 'RESOLVING');
    const third = await w.lifecycle.create({ ...request, kind: 'ANDROID' });
    assert.deepEqual([third.state, third.queueCause], ['QUEUED', 'BEHIND'], 'admitted beside two that hold compute, and queued behind the one that waits for a slot');
    await w.lifecycle.stop(accountId, third.id, 'AGENT');
    w.cluster.scheduler = null;
    w.later(30_000);
    await w.lifecycle.queuePass();
    await w.drive(device.id, 'RUNNING');
    const reset = await w.lifecycle.beginReset(accountId, device.id, null, 'b'.repeat(32));
    await w.lifecycle.delete(accountId, device.id, 'OWNER');
    const gone = await w.drive(device.id, 'PURGED');
    assert.deepEqual([gone.stopReason, gone.purgeReason, gone.reservedPods], ['OWNER', 'OWNER', 0]);
    assert.equal((await db.managedSandboxExec.findUniqueOrThrow({ where: { id: reset.id } })).state, 'KILLED');
  });

  await t.test('(1) a create goes through every state to RUNNING, writing the row before each object', async () => {
    const w = await environment();
    const accountId = await w.account();
    const sessionId = await w.session(accountId);
    const made = await w.lifecycle.create({ accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null, imageRef: 'postgres:17', ttlMinutes: 90 });
    assert.equal(made.state, 'RESOLVING');
    assert.equal(made.pvcName, `sandbox-${made.id}`);
    assert.equal(made.deploymentId, w.profile.environmentId);
    assert.deepEqual([made.reservedCpu, made.reservedMemoryMiB, made.reservedEphemeralMiB, made.reservedPods, made.reservedAttachments, made.reservedDiskGiB],
      [1000, 4096, SANDBOX_EPHEMERAL_MIB, 1, 1, 10], 'the reservation is held from the first moment: the default sandbox is 1 core and the 4 GiB that follow it');
    assert.equal(made.stateDeadlineAt?.toISOString(), new Date(w.clock.now.getTime() + 60 * SECOND).toISOString(), 'RESOLVING: 1 min');
    assert.equal(w.cluster.calls.length, 0, 'nothing exists in Kubernetes when the row is written');

    // RESOLVING → PROVISIONING: the registry's answer is kept on the row before the volume is made.
    await w.lifecycle.advance(made.id);
    const resolved = await w.row(made.id);
    assert.equal(resolved.state, 'PROVISIONING');
    assert.deepEqual([resolved.imageDigest, resolved.imageEnv, resolved.imageWorkingDir, resolved.imageSizeBytes], [POSTGRES.digest, POSTGRES.env, null, 158_000_000n]);
    assert.equal(resolved.stateDeadlineAt?.toISOString(), new Date(w.clock.now.getTime() + 300 * SECOND).toISOString(), 'PROVISIONING: 5 min');
    assert.equal(w.cluster.calls.length, 0, 'resolving reads the registry, never Kubernetes');

    // PROVISIONING → UNPACKING: the PVC sandbox-<id>, labelled with the sandbox and the deployment, of diskGiB.
    await w.lifecycle.advance(made.id);
    const unpacking = await w.row(made.id);
    assert.equal(unpacking.state, 'UNPACKING');
    const claim = w.pvcOf(made.id)!;
    assert.deepEqual(claim.metadata.labels, { 'app.kubernetes.io/name': 'orbit-sandbox', 'orbit.dev/deployment': w.profile.environmentId, 'orbit.dev/sandbox': made.id });
    assert.equal(claim.spec.storageClassName, 'sandbox-data-xfs');
    assert.equal(claim.spec.resources?.requests?.storage, '10Gi');
    // UNPACKING's deadline scales with the image: the pull allowance and its compressed size at 10 MB/s.
    assert.equal(unpacking.stateDeadlineAt?.toISOString(), new Date(w.clock.now.getTime() + (300 + 16) * SECOND).toISOString(), '300 s + 158 MB at 10 MB/s');
    assert.equal(unpacking.podName, sandboxUnpackPodName(made.id), 'the row names the Pod before it exists');

    // UNPACKING: the unpack Pod, admitted by the real webhook, runs only the copier with its pinned command.
    await w.lifecycle.advance(made.id);
    const unpack = w.cluster.object<Pod>('pods', sandboxUnpackPodName(made.id))!;
    const main = (unpack.spec.containers as Array<{ image: string; command: string[]; resources: { limits: Record<string, string> } }>)[0];
    assert.equal(main.image, `postgres@${POSTGRES.digest}`, 'the image by its digest');
    assert.deepEqual(main.command, [...SANDBOX_UNPACK_COMMAND]);
    assert.equal(main.resources.limits['ephemeral-storage'], '1Gi', 'an ephemeral-storage limit');
    // Every Pod is sized from the reservation: CPU and memory requests are scaled by request factors, ephemeral
    // request/limit equals the reservation, memory limit equals reserved, and CPU limit is cpuLimitFactor x reserved.
    const ephemeral = canonicalMiB(made.reservedEphemeralMiB);
    const sized = {
      requests: {
        cpu: canonicalCpu(scaledCpuMillis(made.reservedCpu, SANDBOX_CPU_REQUEST_FACTOR)),
        memory: canonicalMiB(scaledMemoryMiB(made.reservedMemoryMiB, SANDBOX_MEMORY_REQUEST_FACTOR)),
        'ephemeral-storage': ephemeral,
      },
      limits: {
        cpu: canonicalCpu(scaledCpuMillis(made.reservedCpu, SANDBOX_CPU_LIMIT_FACTOR)),
        memory: canonicalMiB(made.reservedMemoryMiB),
        'ephemeral-storage': ephemeral,
      },
    };
    assert.deepEqual(resourcesOf(unpack), [sized, sized], 'the init container and the copier');
    assert.equal((await w.row(made.id)).state, 'UNPACKING', 'still copying');

    // UNPACKING → STARTING: the copy is whole; the unpack Pod goes and the run Pod comes, on the same volume.
    w.cluster.stopPod(sandboxUnpackPodName(made.id), 0);
    await w.lifecycle.advance(made.id);
    const starting = await w.row(made.id);
    assert.equal(starting.state, 'STARTING');
    assert.equal(starting.podName, sandboxRunPodName(made.id));
    assert.equal(w.cluster.object('pods', sandboxUnpackPodName(made.id)), undefined, 'the unpack Pod is deleted');

    // STARTING → RUNNING once the supervisor accepts commands: hasRun, the run's start and its TTL.
    w.setSupervisor('proving');
    await w.lifecycle.advance(made.id);
    const proving = await w.row(made.id);
    assert.equal(proving.state, 'STARTING', 'no command is accepted before the egress proof');
    assert.equal(proving.hasRun, false);
    const run = w.cluster.object<Pod>('pods', sandboxRunPodName(made.id))!;
    assert.deepEqual((run.spec.containers as Array<{ command: string[] }>)[0].command, [...SANDBOX_SERVE_COMMAND]);
    assert.deepEqual(resourcesOf(run), [sized], 'the run Pod asks for the reservation, and no more');
    w.setSupervisor('confined');
    w.later(20 * SECOND);
    await w.lifecycle.advance(made.id);
    const live = await w.row(made.id);
    assert.equal(live.state, 'RUNNING');
    assert.equal(live.hasRun, true, 'set when the supervisor first accepts commands');
    assert.equal(live.runStartedAt?.toISOString(), w.clock.now.toISOString());
    assert.equal(live.stopsAt?.toISOString(), new Date(w.clock.now.getTime() + 90 * 60 * SECOND).toISOString(), 'its TTL, from the run\'s start');
    assert.equal(live.stateDeadlineAt, null);
    assert.equal(live.runsForSessionId, sessionId);

    assert.deepEqual(w.rowAtCreate, [
      { object: `sandbox-${made.id}`, state: 'PROVISIONING' },
      { object: sandboxUnpackPodName(made.id), state: 'UNPACKING' },
      { object: sandboxRunPodName(made.id), state: 'STARTING' },
    ], 'each object was asked for while the row already said so');
    assert.equal((await w.ledger()).poolRows, 0, 'no capacity row for the sandboxes');
  });

  await t.test('(2) a stop keeps the volume; a wake from another session waits for the old attachment and runs on it, larger', async () => {
    const w = await environment();
    const accountId = await w.account();
    const first = await w.session(accountId);
    const second = await w.session(accountId);
    const live = await w.running(accountId, { createdBySessionId: first, runsForSessionId: first });
    const command = await db.managedSandboxExec.create({ data: { sandboxId: live.id, sessionId: first, attachedCount: 1 } });
    const pv = w.pvcOf(live.id)!.spec.volumeName!;
    w.cluster.autoDetach = false; // the old attachment outlives its Pod for a while, as it does (8 to 10 s in the spike)

    const stopping = await w.lifecycle.stop(accountId, live.id, 'AGENT');
    assert.equal(stopping.state, 'STOPPING');
    assert.equal(stopping.stopReason, 'AGENT');
    assert.equal(stopping.stateDeadlineAt?.toISOString(), new Date(w.clock.now.getTime() + 300 * SECOND).toISOString(), 'STOPPING: 5 min');
    const stopped = await w.drive(live.id, 'STOPPED');
    assert.ok(w.cluster.calls.some((c) => c.op === 'delete' && c.name === sandboxRunPodName(live.id) && c.gracePeriodSeconds === 30), 'the supervisor gets its 30 s');
    assert.equal(w.cluster.object('pods', sandboxRunPodName(live.id)), undefined);
    assert.ok(w.pvcOf(live.id), 'the volume is kept');
    assert.deepEqual([stopped.reservedPods, stopped.reservedCpu, stopped.reservedDiskGiB], [0, 0, 10], 'compute given back, the disk kept');
    assert.equal(stopped.purgeAt?.toISOString(), new Date(w.clock.now.getTime() + SANDBOX_KEEP_DAYS * DAY).toISOString(), 'kept 30 days from the stop');
    const ended = await db.managedSandboxExec.findUniqueOrThrow({ where: { id: command.id } });
    assert.deepEqual([ended.state, ended.attachedCount, ended.endedAt?.toISOString()], ['KILLED', 0, w.clock.now.toISOString()], 'its commands end with it');

    // A wake from the other session, with twice the cpu and so twice the memory: compute reserved at the new size before any Pod.
    w.later(DAY);
    const waking = await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: second, cpuMillis: 2000 });
    assert.deepEqual([waking.state, waking.runsForSessionId, waking.cpu, waking.memoryMiB, waking.reservedMemoryMiB, waking.purgeAt], ['WAKING', second, 2000, 8192, 8192, null]);
    // And its disk follows the cpu up (S26): 2 cores at the profile's 10 GiB per core, held from the wake's own transaction.
    assert.deepEqual([waking.diskGiB, waking.reservedDiskGiB], [20, 20]);
    assert.equal(waking.stateDeadlineAt?.toISOString(), new Date(w.clock.now.getTime() + 600 * SECOND).toISOString(), 'WAKING: 10 min');
    await w.lifecycle.advance(live.id);
    await w.lifecycle.advance(live.id);
    assert.equal((await w.row(live.id)).state, 'WAKING', 'it waits while the volume is still attached');
    assert.equal(w.cluster.object('pods', sandboxRunPodName(live.id)), undefined, 'and makes no Pod until it is not');
    assert.equal(w.pvcOf(live.id)!.spec.resources?.requests?.storage, '10Gi', 'nor grows the volume while it is attached');
    w.cluster.detach(pv);
    const woken = await w.drive(live.id, 'RUNNING');
    assert.equal(w.cluster.count('create', 'persistentvolumeclaims'), 1, 'the same volume: no other was made');
    assert.equal(w.pvcOf(live.id)!.spec.resources?.requests?.storage, '20Gi', 'the claim asks for the grown disk');
    assert.equal(w.cluster.count('patch', 'persistentvolumeclaims'), 1, 'grown once');
    const grew = w.cluster.calls.findIndex((c) => c.op === 'patch' && c.kind === 'persistentvolumeclaims');
    const ran = w.cluster.calls.findIndex((c, i) => i > grew && c.op === 'create' && c.name === sandboxRunPodName(live.id));
    assert.ok(grew >= 0 && ran > grew, 'the claim is grown before the run Pod is made');
    const pod = w.cluster.object<Pod>('pods', sandboxRunPodName(live.id))!;
    assert.equal((pod.spec.volumes ?? [])[0].persistentVolumeClaim?.claimName, `sandbox-${live.id}`);
    assert.deepEqual((resourcesOf(pod)[0] as { requests: { memory: string }; limits: { memory: string } }).requests.memory, '4Gi');
    assert.deepEqual((resourcesOf(pod)[0] as { limits: { memory: string } }).limits.memory, '8Gi', 'memory limit equals reservation');
    assert.deepEqual([woken.runsForSessionId, woken.hasRun, woken.runStartedAt?.toISOString()], [second, true, w.clock.now.toISOString()]);
    assert.equal(woken.stopsAt?.toISOString(), new Date(w.clock.now.getTime() + 120 * 60 * SECOND).toISOString(), 'a fresh TTL of 120 min');
    assert.equal(w.cluster.count('create', 'pods'), 3, 'unpack, the first run and this run: no unpack again');
    assert.equal((await w.ledger()).poolRows, 0, 'no capacity row for the sandboxes');

    // A wake with less cpu never shrinks the volume (XFS cannot): the claim is left as it is, and nothing is patched.
    await w.lifecycle.stop(accountId, live.id, 'AGENT');
    await w.drive(live.id, 'STOPPED');
    w.cluster.autoDetach = true;
    w.cluster.detach(pv);
    const smaller = await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: second, cpuMillis: 1000 });
    assert.deepEqual([smaller.cpu, smaller.diskGiB, smaller.reservedDiskGiB], [1000, 20, 20]);
    await w.drive(live.id, 'RUNNING');
    assert.equal(w.pvcOf(live.id)!.spec.resources?.requests?.storage, '20Gi', 'the volume keeps its size');
    assert.equal(w.cluster.count('patch', 'persistentvolumeclaims'), 1, 'no patch for a smaller wake');
  });

  await t.test('(3) killed at its memory limit it stops OUT_OF_MEMORY; with its Pod gone, LOST; the volume kept either way', async () => {
    const w = await environment();
    const accountId = await w.account();
    const oom = await w.running(accountId);
    const command = await db.managedSandboxExec.create({ data: { sandboxId: oom.id } });
    w.cluster.stopPod(sandboxRunPodName(oom.id), 137, 'OOMKilled');
    await w.lifecycle.advance(oom.id);
    assert.deepEqual(await w.row(oom.id).then((r) => [r.state, r.stopReason]), ['STOPPING', 'OUT_OF_MEMORY']);
    const stopped = await w.drive(oom.id, 'STOPPED');
    assert.deepEqual([stopped.stopReason, stopped.reservedPods, stopped.reservedDiskGiB], ['OUT_OF_MEMORY', 0, 10]);
    assert.ok(w.pvcOf(oom.id), 'storage is kept as for any stop');
    assert.equal((await db.managedSandboxExec.findUniqueOrThrow({ where: { id: command.id } })).state, 'OUT_OF_MEMORY', 'its commands end with that reason');
    // It comes back larger, with its volume.
    await w.lifecycle.wake({ accountId, sandboxId: oom.id, runsForSessionId: null, cpuMillis: 2000 });
    const larger = await w.drive(oom.id, 'RUNNING');
    assert.deepEqual([larger.reservedMemoryMiB, larger.reservedCpu, larger.stopReason, larger.reservedDiskGiB], [8192, 2000, null, 20]);

    const lost = await w.running(accountId);
    const lostCommand = await db.managedSandboxExec.create({ data: { sandboxId: lost.id } });
    w.cluster.remove('pods', sandboxRunPodName(lost.id));
    await w.lifecycle.advance(lost.id);
    const gone = await w.drive(lost.id, 'STOPPED');
    assert.deepEqual([gone.stopReason, gone.reservedPods, gone.reservedDiskGiB], ['LOST', 0, 10]);
    assert.equal((await db.managedSandboxExec.findUniqueOrThrow({ where: { id: lostCommand.id } })).state, 'LOST');
    assert.ok(w.pvcOf(lost.id), 'a node restart ends the Pod, never the volume');
    assert.equal((await w.ledger()).poolRows, 0, 'no capacity row for the sandboxes');
  });

  await t.test('(4) every deadline: a forced stall in each state', async (s) => {
    /** A failure before the first run: FAILED, the reservation given back, no PVC and no Pod left. */
    const failedBeforeRun = async (w: Awaited<ReturnType<typeof environment>>, id: string, state: string, allowance: string) => {
      const failed = await w.row(id);
      assert.equal(failed.state, 'FAILED', failed.failure ?? '');
      assert.match(failed.failure ?? '', new RegExp(`^${state} did not finish within its deadline of ${allowance}, at 20\\d\\d-[0-9T:.-]+Z`));
      await w.drive(id, 'FAILED');
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(id);
      const settled = await w.row(id);
      assert.deepEqual([settled.reservedPods, settled.reservedCpu, settled.reservedMemoryMiB, settled.reservedDiskGiB, settled.hasRun], [0, 0, 0, 0, false], 'compute and disk given back');
      assert.equal(w.pvcOf(id), undefined, 'no PVC is left');
      assert.equal(w.cluster.object('pods', sandboxUnpackPodName(id)), undefined);
      assert.equal(w.cluster.object('pods', sandboxRunPodName(id)), undefined);
      assert.deepEqual(await w.lifecycle.due(100).then((ids) => ids.includes(id)), false, 'nothing is left to do for it');
      return settled;
    };

    await s.test('RESOLVING: the registry never answers', async () => {
      const w = await environment();
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'ghcr.io/org/slow:1' });
      w.images.answers.set('ghcr.io/org/slow:1', new RegistryUnavailable('ghcr.io answered 503'));
      await w.lifecycle.advance(made.id);
      w.later(59 * SECOND);
      await w.lifecycle.advance(made.id);
      assert.equal((await w.row(made.id)).state, 'RESOLVING', 'within its minute it asks again');
      w.later(2 * SECOND);
      await w.lifecycle.advance(made.id);
      const failed = await failedBeforeRun(w, made.id, 'RESOLVING', '1 min');
      assert.match(failed.failure!, /it was asking the registry \(ghcr\.io answered 503\)\.$/);
      assert.equal(w.cluster.count('create'), 0, 'nothing was made');
    });

    await s.test('RESOLVING: a registry that takes the request and never answers holds the step no longer than the deadline', async () => {
      const w = await environment({ resolvingSeconds: 1 });
      w.images.hanging.add('slow.example.com/drip:1');
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'slow.example.com/drip:1' });
      const asked = Date.now();
      await w.lifecycle.advance(made.id);
      assert.ok(Date.now() - asked < 5 * SECOND, `the step came back at the deadline, after ${Date.now() - asked} ms`);
      assert.equal((await w.row(made.id)).state, 'RESOLVING');
      w.later(2 * SECOND);
      await w.lifecycle.advance(made.id);
      const failed = await failedBeforeRun(w, made.id, 'RESOLVING', '1 s');
      assert.match(failed.failure!, /it was asking the registry \(no answer before RESOLVING's deadline\)\.$/);
    });

    await s.test('PROVISIONING: the volume is never bound', async () => {
      const w = await environment();
      w.cluster.autoBind = false;
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
      await w.drive(made.id, 'PROVISIONING');
      await w.lifecycle.advance(made.id);
      assert.ok(w.pvcOf(made.id), 'the PVC is there, Pending');
      w.later(301 * SECOND);
      await w.lifecycle.advance(made.id);
      const failed = await failedBeforeRun(w, made.id, 'PROVISIONING', '5 min');
      assert.match(failed.failure!, /waiting for its volume to be bound \(Pending\)/);
    });

    await s.test('UNPACKING: the copy never ends, and the deadline scales with the image', async () => {
      const w = await environment();
      w.images.answers.set('big:1', { ...POSTGRES, sizeBytes: 2_000_000_000 });
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'big:1' });
      await w.drive(made.id, 'UNPACKING');
      await w.lifecycle.advance(made.id);
      // Pulled, and its copier running.
      w.cluster.mutate<Pod>('pods', sandboxUnpackPodName(made.id), (pod) => {
        pod.status = {
          phase: 'Running',
          initContainerStatuses: [{ name: 'orbit-init', state: { terminated: { exitCode: 0, reason: 'Completed', finishedAt: w.clock.now.toISOString() } } }],
          containerStatuses: [{ name: 'unpack', state: { running: { startedAt: w.clock.now.toISOString() } } }],
        };
      });
      // 300 s for the pull and 2 GB at 10 MB/s: 500 s, where postgres:17's 158 MB gets 316 s.
      w.later(499 * SECOND);
      await w.lifecycle.advance(made.id);
      assert.equal((await w.row(made.id)).state, 'UNPACKING');
      w.later(2 * SECOND);
      await w.lifecycle.advance(made.id);
      const failed = await failedBeforeRun(w, made.id, 'UNPACKING', '8 min 20 s for 2000 MB of compressed image');
      assert.match(failed.failure!, /it was copying its image onto the volume\.$/);
    });

    await s.test('STARTING: the supervisor never proves its egress', async () => {
      const w = await environment();
      w.setSupervisor('proving');
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
      await w.drive(made.id, 'UNPACKING');
      await w.lifecycle.advance(made.id);
      w.cluster.stopPod(sandboxUnpackPodName(made.id), 0);
      await w.drive(made.id, 'STARTING');
      await w.lifecycle.advance(made.id);
      w.later(301 * SECOND);
      await w.lifecycle.advance(made.id);
      const failed = await failedBeforeRun(w, made.id, 'STARTING', '5 min');
      assert.match(failed.failure!, /it was waiting for its supervisor to accept commands \(proving\)\.$/);
    });

    await s.test('WAKING: the old attachment never goes; the volume is kept, and woken again later', async () => {
      const w = await environment();
      const accountId = await w.account();
      const live = await w.running(accountId);
      const pv = w.pvcOf(live.id)!.spec.volumeName!;
      w.cluster.autoDetach = false;
      await w.lifecycle.stop(accountId, live.id, 'OWNER');
      await w.drive(live.id, 'STOPPED');
      await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: null });
      await w.lifecycle.advance(live.id);
      w.later(601 * SECOND);
      await w.lifecycle.advance(live.id);
      const failed = await w.row(live.id);
      assert.equal(failed.state, 'FAILED');
      assert.match(failed.failure ?? '', /^WAKING did not finish within its deadline of 10 min, at 20\d\d-[0-9T:.-]+Z: it was waiting for its volume's previous attachment to go/);
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(live.id);
      const kept = await w.row(live.id);
      assert.deepEqual([kept.hasRun, kept.reservedPods, kept.reservedDiskGiB], [true, 0, 10], 'compute given back, the disk kept');
      assert.ok(w.pvcOf(live.id), 'a failure in WAKING keeps the volume');
      assert.equal(kept.purgeAt?.toISOString(), new Date(w.clock.now.getTime() + SANDBOX_KEEP_DAYS * DAY).toISOString(), 'kept as a stopped sandbox is');
      w.cluster.detach(pv);
      await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: null });
      const again = await w.drive(live.id, 'RUNNING');
      assert.equal(again.failure, null);
    });

    await s.test('SEEDING: a seed that stalls, or overruns its cap, leaves the sandbox RUNNING with the failure', async () => {
      const w = await environment();
      const accountId = await w.account();
      const stalled = await w.running(accountId, { seed: true });
      assert.equal(stalled.hasRun, true, 'a seeding sandbox has run');
      assert.equal(stalled.stateDeadlineAt?.toISOString(), new Date(w.clock.now.getTime() + 120 * SECOND).toISOString(), 'two minutes for the first byte');
      w.later(100 * SECOND);
      await w.lifecycle.seedProgress(accountId, stalled.id);
      assert.equal((await w.row(stalled.id)).stateDeadlineAt?.toISOString(), new Date(w.clock.now.getTime() + 120 * SECOND).toISOString(), 'each byte buys two more minutes');
      w.later(121 * SECOND);
      await w.lifecycle.advance(stalled.id);
      const ranOn = await w.row(stalled.id);
      assert.deepEqual([ranOn.state, ranOn.stateDeadlineAt], ['RUNNING', null]);
      assert.equal(ranOn.seedFailure, 'The seed stalled: no byte of it arrived for 2 min. The sandbox is running: mount this session\'s worktree with sandbox_mount, which reads files as they are needed (not from a Mac), or copy what you need in with orbit sandbox cp.');
      assert.deepEqual([ranOn.reservedPods, ranOn.reservedDiskGiB], [1, 10], 'not a sandbox failure: it keeps running');

      const long = await w.running(accountId, { seed: true });
      w.later(3590 * SECOND);
      await w.lifecycle.seedProgress(accountId, long.id);
      assert.equal((await w.row(long.id)).stateDeadlineAt?.toISOString(), new Date(long.runStartedAt!.getTime() + 3600 * SECOND).toISOString(), 'never past the cap');
      w.later(11 * SECOND);
      await w.lifecycle.advance(long.id);
      assert.deepEqual(await w.row(long.id).then((r) => [r.state, r.seedFailure]), ['RUNNING', 'The seed did not finish within 60 min of the sandbox\'s start. The sandbox is running: mount this session\'s worktree with sandbox_mount, which reads files as they are needed (not from a Mac), or copy what you need in with orbit sandbox cp.']);
    });

    await s.test('SEEDING ended by the runner: in, or failed, RUNNING either way', async () => {
      const w = await environment();
      const accountId = await w.account();
      const seeded = await w.running(accountId, { seed: true });
      assert.deepEqual(await w.lifecycle.seedEnded(accountId, seeded.id, null).then((r) => [r.state, r.seedFailure]), ['RUNNING', null]);
      const failedSeed = await w.running(accountId, { seed: true });
      assert.deepEqual(await w.lifecycle.seedEnded(accountId, failedSeed.id, 'tar: unexpected end of file').then((r) => [r.state, r.seedFailure]), ['RUNNING', 'tar: unexpected end of file']);
    });

    await s.test('STOPPING: a Pod that never goes is deleted with no grace at the deadline', async () => {
      const w = await environment();
      const accountId = await w.account();
      const live = await w.running(accountId);
      w.setLingering(true);
      await w.lifecycle.stop(accountId, live.id, 'AGENT');
      await w.lifecycle.advance(live.id);
      await w.lifecycle.advance(live.id);
      assert.equal((await w.row(live.id)).state, 'STOPPING', 'it waits for the Pod');
      assert.ok(w.cluster.object<Pod>('pods', sandboxRunPodName(live.id))?.metadata.deletionTimestamp, 'terminating, and going nowhere');
      w.later(301 * SECOND);
      await w.lifecycle.advance(live.id);
      const deletes = w.cluster.calls.filter((c) => c.op === 'delete' && c.name === sandboxRunPodName(live.id)).map((c) => c.gracePeriodSeconds);
      assert.deepEqual(deletes, [30, 0], 'its grace first, then none at the deadline');
      const stopped = await w.drive(live.id, 'STOPPED');
      assert.deepEqual([stopped.stopReason, stopped.reservedPods, stopped.reservedDiskGiB], ['AGENT', 0, 10]);
    });
  });

  await t.test('(5) the failure rules, on the spot: before the first run no volume is left', async (s) => {
    await s.test('an image over the 4 GiB ceiling fails RESOLVING, and nothing is made', async () => {
      const w = await environment();
      w.images.answers.set('huge:1', new SandboxImageRefused('IMAGE_TOO_LARGE', 'huge:1 has 5.20 GiB of compressed layers, over the sandbox ceiling of 4 GiB.'));
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'huge:1' });
      await w.lifecycle.advance(made.id);
      await w.lifecycle.advance(made.id);
      const failed = await w.row(made.id);
      assert.deepEqual([failed.state, failed.failure], ['FAILED', 'RESOLVING: huge:1 has 5.20 GiB of compressed layers, over the sandbox ceiling of 4 GiB.']);
      assert.deepEqual([failed.reservedPods, failed.reservedDiskGiB], [0, 0]);
      assert.equal(w.cluster.count('create'), 0);
    });

    await s.test('an image that does not fit on the disk fails UNPACKING with the copier\'s reason', async () => {
      const w = await environment();
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
      await w.drive(made.id, 'UNPACKING');
      await w.lifecycle.advance(made.id);
      w.cluster.stopPod(sandboxUnpackPodName(made.id), 3, 'Error');
      w.cluster.mutate<Pod>('pods', sandboxUnpackPodName(made.id), (pod) => {
        pod.status!.containerStatuses![0].state!.terminated!.message = "IMAGE_TOO_LARGE: the image does not fit on the sandbox's disk: write /target/rootfs.unpacking/usr/lib/x: no space left on device\n";
      });
      await w.lifecycle.advance(made.id);
      const failed = await w.row(made.id);
      assert.equal(failed.state, 'FAILED');
      assert.equal(failed.failure, "UNPACKING: the unpack Pod ended (exit 3, Error): IMAGE_TOO_LARGE: the image does not fit on the sandbox's disk: write /target/rootfs.unpacking/usr/lib/x: no space left on device. The sandbox's disk is 10 GiB.");
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(made.id);
      assert.equal(w.pvcOf(made.id), undefined, 'a half-copied image is never kept');
      assert.equal((await w.row(made.id)).reservedDiskGiB, 0);
    });

    await s.test('an image not pulled within the pull allowance fails UNPACKING', async () => {
      const w = await environment();
      w.cluster.podPhase = 'Pending';
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
      await w.drive(made.id, 'UNPACKING');
      await w.lifecycle.advance(made.id);
      const initEnded = new Date(w.clock.now.getTime() - 299 * SECOND).toISOString();
      w.cluster.mutate<Pod>('pods', sandboxUnpackPodName(made.id), (pod) => {
        pod.status = {
          phase: 'Pending',
          initContainerStatuses: [{ name: 'orbit-init', state: { terminated: { exitCode: 0, reason: 'Completed', finishedAt: initEnded } } }],
          containerStatuses: [{ name: 'unpack', state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image "postgres@sha256:dddd"' } } }],
        };
      });
      await w.lifecycle.advance(made.id);
      assert.equal((await w.row(made.id)).state, 'UNPACKING', 'within its five minutes it waits');
      w.later(2 * SECOND);
      await w.lifecycle.advance(made.id);
      const failed = await w.row(made.id);
      assert.equal(failed.failure, 'UNPACKING: its image was not pulled within 5 min (its unpack container did not start: Kubernetes said ImagePullBackOff: Back-off pulling image "postgres@sha256:dddd").');
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(made.id);
      assert.equal(w.pvcOf(made.id), undefined);
    });

    await s.test('a supervisor whose egress is never confined fails STARTING', async () => {
      const w = await environment();
      const made = await w.lifecycle.create({ accountId: await w.account(), createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
      await w.drive(made.id, 'UNPACKING');
      await w.lifecycle.advance(made.id);
      w.cluster.stopPod(sandboxUnpackPodName(made.id), 0);
      w.setSupervisor('proving');
      await w.drive(made.id, 'STARTING');
      await w.lifecycle.advance(made.id);
      w.cluster.stopPod(sandboxRunPodName(made.id), 3, 'Error');
      w.cluster.mutate<Pod>('pods', sandboxRunPodName(made.id), (pod) => {
        pod.status!.containerStatuses![0].state!.terminated!.message = 'NETWORK_UNCONFINED: probe targets still connect 60 s after start: 10.0.0.1:6443\n';
      });
      await w.lifecycle.advance(made.id);
      const failed = await w.row(made.id);
      assert.equal(failed.failure, "STARTING: the sandbox's supervisor ended (exit 3, Error): NETWORK_UNCONFINED: probe targets still connect 60 s after start: 10.0.0.1:6443.");
      assert.equal(failed.hasRun, false);
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(made.id);
      assert.equal(w.pvcOf(made.id), undefined);
      assert.equal(w.cluster.object('pods', sandboxRunPodName(made.id)), undefined);
    });

    await s.test('a stop before the first run cancels for deliberate reasons and fails for fault reasons', async () => {
      const w = await environment();
      const accountId = await w.account();
      // Deliberate stops across pre-run states end CANCELLED with stopReason, STOPPED history, no failure, and release PVC/reservations.
      for (const [targetState, reason] of [
        ['RESOLVING', 'AGENT'],
        ['PROVISIONING', 'OWNER'],
        ['UNPACKING', 'SESSION_ENDED'],
        ['STARTING', 'ADMIN'],
      ] as const) {
        const made = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
        if (targetState === 'STARTING') {
          await w.drive(made.id, 'UNPACKING');
          await w.lifecycle.advance(made.id);
          w.cluster.stopPod(sandboxUnpackPodName(made.id), 0);
          w.setSupervisor('starting');
          await w.drive(made.id, 'STARTING');
          await w.lifecycle.advance(made.id);
          w.setSupervisor('confined');
        } else {
          await w.drive(made.id, targetState);
          if (targetState === 'UNPACKING') await w.lifecycle.advance(made.id);
        }
        const cancelled = await w.lifecycle.stop(accountId, made.id, reason);
        assert.deepEqual(
          [cancelled.state, cancelled.stopReason, cancelled.failure, cancelled.purgeAt, cancelled.reservedPods],
          ['CANCELLED', reason, null, null, 0],
          `${targetState} / ${reason}`,
        );
        assert.ok(cancelled.stoppedAt instanceof Date, `${targetState}: stoppedAt is recorded`);
        const events = await db.managedSandboxEvent.findMany({ where: { sandboxId: made.id }, orderBy: [{ at: 'asc' }, { kind: 'asc' }] });
        assert.deepEqual(events.map((e) => [e.kind, e.stopReason]), [['CREATED', null], ['STOPPED', reason]], `${targetState}: STOPPED event, no FAILED`);
        for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(made.id);
        assert.equal(w.pvcOf(made.id), undefined, `${targetState}: PVC deleted`);
        assert.equal(w.cluster.object('pods', sandboxUnpackPodName(made.id)), undefined);
        assert.equal(w.cluster.object('pods', sandboxRunPodName(made.id)), undefined);
        assert.deepEqual(await w.row(made.id).then((r) => [r.reservedPods, r.reservedDiskGiB]), [0, 0]);
      }

      // Fault stop reasons arriving before the first run still end FAILED.
      for (const reason of ['LOST', 'OUT_OF_MEMORY', 'NETWORK_UNCONFINED'] as const) {
        const fault = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
        await w.drive(fault.id, 'UNPACKING');
        await w.lifecycle.advance(fault.id);
        const failed = await w.lifecycle.stop(accountId, fault.id, reason);
        assert.deepEqual([failed.state, failed.stopReason, failed.failure], ['FAILED', null, `UNPACKING: stopped (${reason}) before it first ran.`]);
        for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(fault.id);
        assert.deepEqual(await w.row(fault.id).then((r) => [r.reservedPods, r.reservedDiskGiB]), [0, 0]);
      }

      // stopForLandingStep auto-stopping a pre-run sandbox leaves it CANCELLED with SESSION_ENDED.
      const stepId = randomUUID();
      const landingSb = await w.lifecycle.create({
        accountId,
        createdBySessionId: null,
        runsForSessionId: null,
        createdByRunnerId: null,
        landingStepId: stepId,
        purpose: 'landing check',
        imageRef: 'postgres:17',
      });
      await w.drive(landingSb.id, 'PROVISIONING');
      assert.deepEqual(await w.lifecycle.stopForLandingStep(accountId, stepId), [landingSb.id]);
      const cancelledLanding = await w.row(landingSb.id);
      assert.deepEqual([cancelledLanding.state, cancelledLanding.stopReason, cancelledLanding.failure], ['CANCELLED', 'SESSION_ENDED', null]);
    });
  });

  await t.test('(6) the purge 30 days on starts no Pod; sandbox_delete does the same at once', async () => {
    const w = await environment();
    const accountId = await w.account();
    const kept = await w.running(accountId);
    await w.lifecycle.stop(accountId, kept.id, 'AGENT');
    const stopped = await w.drive(kept.id, 'STOPPED');
    const podsBefore = w.cluster.count('create', 'pods');
    const execsBefore = w.cluster.count('exec');

    assert.deepEqual(await w.lifecycle.purgeExpired(new Date(stopped.purgeAt!.getTime() - 1)), [], 'not a moment before its date');
    assert.ok(w.pvcOf(kept.id));
    w.later(SANDBOX_KEEP_DAYS * DAY + SECOND);
    assert.deepEqual(await w.lifecycle.purgeExpired(), [kept.id]);
    const purged = await w.row(kept.id);
    assert.deepEqual([purged.state, purged.purgeReason, purged.purgedAt?.toISOString(), purged.reservedDiskGiB], ['PURGED', 'EXPIRED', w.clock.now.toISOString(), 0]);
    assert.equal(w.pvcOf(kept.id), undefined, 'its PVC, and with it its RBD image (reclaimPolicy Delete), is deleted');
    assert.equal(w.cluster.count('create', 'pods'), podsBefore, 'no Pod was started for the purge');
    assert.equal(w.cluster.count('exec'), execsBefore, 'and nothing ran in one');
    await assert.rejects(w.lifecycle.wake({ accountId, sandboxId: kept.id, runsForSessionId: null }), (error: unknown) => {
      const body = (error as { getResponse(): { code: string; message: string } }).getResponse();
      assert.deepEqual(body.code, 'SANDBOX_NOT_WAKEABLE');
      assert.equal(body.message, `This sandbox was deleted on ${w.clock.now.toISOString().slice(0, 10)}.`);
      return true;
    });

    // A wake inside the 30 days keeps it from the purge.
    const woken = await w.running(accountId);
    await w.lifecycle.stop(accountId, woken.id, 'AGENT');
    await w.drive(woken.id, 'STOPPED');
    w.later(29 * DAY);
    await w.lifecycle.wake({ accountId, sandboxId: woken.id, runsForSessionId: null });
    w.later(2 * DAY);
    assert.deepEqual(await w.lifecycle.purgeExpired(), [], 'a woken sandbox is not on the clock');

    // sandbox_delete of a stopped sandbox: at once, and no Pod.
    await w.lifecycle.stop(accountId, woken.id, 'AGENT');
    await w.drive(woken.id, 'STOPPED');
    const podsBeforeDelete = w.cluster.count('create', 'pods');
    const deleted = await w.lifecycle.delete(accountId, woken.id, 'OWNER');
    assert.deepEqual([deleted.state, deleted.purgeReason], ['PURGED', 'OWNER']);
    assert.equal(w.pvcOf(woken.id), undefined, 'deleted in the same call');
    assert.equal((await w.row(woken.id)).reservedDiskGiB, 0);
    assert.equal(w.cluster.count('create', 'pods'), podsBeforeDelete);

    // sandbox_delete of a running sandbox: its Pod with no grace, its commands, its compute and its volume.
    const busy = await w.running(accountId);
    const command = await db.managedSandboxExec.create({ data: { sandboxId: busy.id } });
    const gone = await w.lifecycle.delete(accountId, busy.id, 'AGENT');
    assert.deepEqual([gone.state, gone.purgeReason, gone.stopReason], ['PURGED', 'AGENT', 'AGENT']);
    assert.ok(w.cluster.calls.some((c) => c.op === 'delete' && c.name === sandboxRunPodName(busy.id) && c.gracePeriodSeconds === 0));
    assert.equal(w.cluster.object('pods', sandboxRunPodName(busy.id)), undefined);
    assert.equal(w.pvcOf(busy.id), undefined);
    assert.deepEqual(await w.row(busy.id).then((r) => [r.reservedPods, r.reservedDiskGiB]), [0, 0]);
    assert.equal((await db.managedSandboxExec.findUniqueOrThrow({ where: { id: command.id } })).state, 'KILLED');
    assert.deepEqual(await w.lifecycle.delete(accountId, busy.id, 'AGENT').then((r) => r.state), 'PURGED', 'a second delete changes nothing');

    // A failed wake's kept volume is purged on its date too.
    const failedWake = await w.running(accountId);
    w.cluster.autoDetach = false;
    await w.lifecycle.stop(accountId, failedWake.id, 'AGENT');
    await w.drive(failedWake.id, 'STOPPED');
    await w.lifecycle.wake({ accountId, sandboxId: failedWake.id, runsForSessionId: null });
    w.later(601 * SECOND);
    await w.drive(failedWake.id, 'FAILED');
    w.later(SANDBOX_KEEP_DAYS * DAY + SECOND);
    assert.deepEqual(await w.lifecycle.purgeExpired(), [failedWake.id]);
    assert.equal(w.pvcOf(failedWake.id), undefined);
  });

  await t.test('(7) no capacity row exists for the sandboxes after every path above; each row holds its own', async () => {
    const w = await environment();
    const accountId = await w.account();
    const a = await w.running(accountId);
    const b = await w.running(accountId);
    await w.lifecycle.stop(accountId, a.id, 'AGENT');
    await w.drive(a.id, 'STOPPED');
    const c = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
    w.later(61 * SECOND);
    w.images.answers.set('postgres:17', new RegistryUnavailable('down'));
    await w.lifecycle.advance(c.id);
    await w.lifecycle.advance(c.id);
    await w.lifecycle.delete(accountId, b.id, 'OWNER');
    const { poolRows, rows } = await w.ledger();
    assert.equal(poolRows, 0, 'Orbit keeps no total for the sandboxes: that is the namespace\'s ResourceQuota');
    assert.deepEqual(rows, [0, 0, 0, 0, 0, 10], 'only the stopped sandbox\'s disk is held');
  });

  await t.test('(8) a create that names no image takes the profile\'s default with no registry call; a private reference is refused', async () => {
    const w = await environment();
    const accountId = await w.account();
    const preset = w.sandbox.defaultImage;
    const made = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null });
    assert.equal(made.imageRef, preset.image, 'the default image, by its digest');
    await w.lifecycle.advance(made.id);
    const resolved = await w.row(made.id);
    assert.deepEqual(
      [resolved.state, resolved.imageDigest, resolved.imageEnv, resolved.imageWorkingDir, resolved.imageSizeBytes],
      ['PROVISIONING', `sha256:${'e'.repeat(64)}`, preset.env, preset.workingDir, BigInt(preset.sizeBytes)],
      'what the profile says of it, as a registry would have said it',
    );
    assert.equal(w.images.calls, 0, 'no registry was asked');
    assert.equal(w.cluster.calls.length, 0);
    await w.lifecycle.advance(made.id);
    const unpacking = await w.row(made.id);
    assert.equal(unpacking.stateDeadlineAt?.toISOString(), new Date(w.clock.now.getTime() + (300 + 110) * SECOND).toISOString(), 'its size scales UNPACKING as any image\'s');
    await w.lifecycle.advance(made.id);
    const unpack = w.cluster.object<Pod>('pods', sandboxUnpackPodName(made.id))!;
    assert.equal((unpack.spec.containers as Array<{ image: string }>)[0].image, preset.image, 'pulled by its digest from the deployment\'s registry');
    w.cluster.stopPod(sandboxUnpackPodName(made.id), 0);
    await w.drive(made.id, 'RUNNING');
    assert.equal(w.images.calls, 0);

    // An agent's reference is never resolved in a private registry, the one the default image lives in included: the
    // real resolver refuses it before it connects anywhere.
    const real = await environment({ realRegistry: true });
    const other = await real.account();
    for (const imageRef of ['10.66.0.1:5000/orbit-sandbox:latest', `10.66.0.1:5000/orbit-cloud-runner@sha256:${'1'.repeat(64)}`]) {
      const refused = await real.lifecycle.create({ accountId: other, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef });
      await real.lifecycle.advance(refused.id);
      const failed = await real.row(refused.id);
      assert.deepEqual([failed.state, failed.failure], ['FAILED', 'RESOLVING: 10.66.0.1 is not a public address; private registries are not in v1'], imageRef);
      assert.equal(real.cluster.count('create'), 0, 'and nothing is made for it');
    }
  });
  await t.test('(9) a volume or Pod the namespace\'s ResourceQuota refuses is queued for room with no limit, and ends SANDBOX_NO_CAPACITY only when it cannot fit', async (s) => {
    const QUOTA = 'sandbox-budget';
    // S35: past the 30 minutes that used to end it, and well past them.
    const WAITED = 3 * 3600 * SECOND;
    const NO_CAPACITY = SANDBOX_CANNOT_FIT_FAILURE;
    /** What the lifecycle told the session, per sandbox. */
    const heard = (w: Awaited<ReturnType<typeof environment>>) => {
      const events: Array<[string, SandboxEvent]> = [];
      w.lifecycle.onEvent = (row, event) => events.push([row.id, event]);
      return events;
    };
    /** A sandbox the quota refused: QUEUED from the state it was in, at once and not a failure, its reservation its place. */
    const queuedFrom = async (w: Awaited<ReturnType<typeof environment>>, id: string, from: ManagedSandboxState) => {
      const queued = await w.row(id);
      assert.deepEqual([queued.state, queued.queuedFrom, queued.failure, queued.stopReason], ['QUEUED', from, null, null]);
      assert.equal(queued.queuedAt?.toISOString(), w.clock.now.toISOString());
      assert.equal(queued.stateDeadlineAt, null, 'a queued request has no deadline (S35)');
      assert.equal(queued.queueCause, 'QUOTA');
      assert.equal(queued.reservedPods, 1, 'it keeps its reservation as its place');
      return queued;
    };
    /** Three hours on, a queued request is still QUEUED with no deadline: nothing ends it for its wait (S35). */
    const stillQueued = async (w: Awaited<ReturnType<typeof environment>>, id: string) => {
      w.later(WAITED);
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(id);
      const waiting = await w.row(id);
      assert.deepEqual([waiting.state, waiting.stateDeadlineAt, waiting.failure], ['QUEUED', null, null], 'still waiting after 3 hours');
      assert.equal((await w.lifecycle.due(100)).includes(id), false, 'a queued row has no step of its own');
      return waiting;
    };
    /**
     * A queued create the quota refuses twice, at least 30 s apart, with nothing else in the namespace: it cannot fit,
     * and is FAILED with §5's reason and no figure of the quota, its reservation given back and nothing left. Its entry
     * was the first lone refusal; three hours on, the first pass is the second.
     */
    const endedCreate = async (w: Awaited<ReturnType<typeof environment>>, id: string) => {
      const { queuedAt, queueEmptyRefusedAt } = await stillQueued(w, id);
      assert.ok(queueEmptyRefusedAt && w.clock.now.getTime() - queueEmptyRefusedAt.getTime() >= SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS,
        'its entry was a refusal alone in the namespace, more than 30 s ago');
      await w.lifecycle.queuePass();
      const failed = await w.row(id);
      assert.deepEqual([failed.state, failed.failure], ['FAILED', NO_CAPACITY]);
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(id);
      const settled = await w.row(id);
      assert.deepEqual([settled.state, settled.hasRun, settled.reservedPods, settled.reservedCpu, settled.reservedMemoryMiB, settled.reservedDiskGiB], ['FAILED', false, 0, 0, 0, 0]);
      assert.deepEqual([settled.queuedFrom, settled.queuedAt, settled.queuedMs], [null, null, w.clock.now.getTime() - queuedAt!.getTime()]);
      assert.equal(w.pvcOf(id), undefined, 'no PVC is left (§12.7)');
      assert.equal(w.cluster.object('pods', sandboxUnpackPodName(id)), undefined);
      assert.equal(w.cluster.object('pods', sandboxRunPodName(id)), undefined);
      assert.equal((await w.lifecycle.due(100)).includes(id), false, 'nothing is left to do for it');
      assert.equal(settled.stopReason, null, 'never LOST');
    };
    const create = (w: Awaited<ReturnType<typeof environment>>, accountId: string) =>
      w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });

    await s.test('a create whose volume the quota refuses: QUEUED with no limit, and a stop CANCELS it with no PVC; with room, the same create runs', async () => {
      const w = await environment();
      const events = heard(w);
      const accountId = await w.account();
      w.cluster.resourceQuota = { name: QUOTA, hard: { persistentvolumeclaims: 0 } };
      const made = await create(w, accountId);
      await w.drive(made.id, 'PROVISIONING');
      await w.lifecycle.advance(made.id);
      await queuedFrom(w, made.id, 'PROVISIONING');
      assert.equal(w.cluster.count('create', 'persistentvolumeclaims'), 1, 'asked for once and refused; only a queue pass asks again');
      await stillQueued(w, made.id);
      await w.lifecycle.queuePass();
      w.later(SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS);
      await w.lifecycle.queuePass();
      assert.equal(w.cluster.count('create', 'persistentvolumeclaims'), 3, 'each pass asks again');
      assert.equal((await w.row(made.id)).state, 'QUEUED', 'cannot-fit is about a Pod: a volume refused waits');
      await w.lifecycle.stop(accountId, made.id, 'AGENT');
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(made.id);
      const cancelled = await w.row(made.id);
      assert.deepEqual([cancelled.state, cancelled.stopReason, cancelled.failure, cancelled.reservedPods, cancelled.reservedDiskGiB], ['CANCELLED', 'AGENT', null, 0, 0]);
      assert.equal(w.pvcOf(made.id), undefined, 'no PVC is left (§12.7)');
      assert.equal(w.cluster.count('create', 'pods'), 0, 'no Pod was asked for');
      assert.deepEqual(events, [[made.id, 'QUEUED']], 'the session is told it is queued; the stop is its own');

      w.cluster.resourceQuota = { name: QUOTA, hard: { persistentvolumeclaims: 1 } };
      const again = await w.running(accountId);
      assert.deepEqual([again.state, again.failure], ['RUNNING', null]);
      assert.equal((await w.ledger()).poolRows, 0);
    });

    await s.test('a create whose unpack Pod the quota refuses: QUEUED with its volume, then FAILED, its PVC deleted', async () => {
      const w = await environment();
      const accountId = await w.account();
      w.cluster.resourceQuota = { name: QUOTA, hard: { pods: 0 } };
      const made = await create(w, accountId);
      await w.drive(made.id, 'UNPACKING');
      assert.ok(w.pvcOf(made.id), 'its volume was made');
      await w.lifecycle.advance(made.id);
      await queuedFrom(w, made.id, 'UNPACKING');
      assert.ok(w.pvcOf(made.id), 'and is kept while it is queued');
      await endedCreate(w, made.id);
      assert.equal(w.cluster.count('delete', 'persistentvolumeclaims'), 1, 'and deleted');
    });

    await s.test('a create whose run Pod the quota refuses: QUEUED, then FAILED, its PVC deleted', async () => {
      const w = await environment();
      const accountId = await w.account();
      const made = await create(w, accountId);
      await w.drive(made.id, 'UNPACKING');
      await w.lifecycle.advance(made.id);
      w.cluster.stopPod(sandboxUnpackPodName(made.id), 0);
      await w.drive(made.id, 'STARTING');
      w.cluster.resourceQuota = { name: QUOTA, hard: { pods: 0 } };
      await w.lifecycle.advance(made.id);
      await queuedFrom(w, made.id, 'STARTING');
      await endedCreate(w, made.id);
    });

    await s.test('a wake whose run Pod the quota refuses: QUEUED, then STOPPED with its storage, never FAILED, LOST or a stall; with room it wakes', async () => {
      const w = await environment();
      const events = heard(w);
      const accountId = await w.account();
      const live = await w.running(accountId);
      await w.lifecycle.stop(accountId, live.id, 'IDLE');
      await w.drive(live.id, 'STOPPED');
      w.later(DAY);
      w.cluster.resourceQuota = { name: QUOTA, hard: { pods: 0 } };
      const waking = await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: null, cpuMillis: 2000 });
      assert.equal(waking.state, 'WAKING');
      await w.lifecycle.advance(live.id);
      const queued = await queuedFrom(w, live.id, 'WAKING');
      assert.deepEqual([queued.reservedCpu, queued.reservedMemoryMiB, queued.purgeAt, queued.stopsAt], [2000, 8192, null, null], 'at the size asked for; not purged and no TTL while it waits');
      // Its entry was the first lone refusal; three hours on, the first pass is the second: it cannot fit.
      await stillQueued(w, live.id);
      await w.lifecycle.queuePass();
      const stopped = await w.row(live.id);
      assert.deepEqual([stopped.state, stopped.stopReason, stopped.failure], ['STOPPED', 'NO_CAPACITY', NO_CAPACITY]);
      assert.deepEqual([stopped.hasRun, stopped.reservedPods, stopped.reservedCpu, stopped.reservedMemoryMiB, stopped.reservedDiskGiB], [true, 0, 0, 0, 20], 'compute given back, the disk kept, as the wake grew it');
      assert.deepEqual([stopped.podName, stopped.stateDeadlineAt, stopped.queuedFrom], [null, null, null]);
      assert.equal(stopped.purgeAt?.toISOString(), new Date(w.clock.now.getTime() + SANDBOX_KEEP_DAYS * DAY).toISOString(), 'kept as any stop keeps it');
      assert.ok(w.pvcOf(live.id), 'its volume is kept');
      assert.equal(w.cluster.object('pods', sandboxRunPodName(live.id)), undefined, 'no Pod was made');
      assert.deepEqual(events, [[live.id, 'RUNNING'], [live.id, 'QUEUED'], [live.id, 'NO_CAPACITY']], 'the session is told it is queued, then that it was not woken');

      // Past WAKING's deadline nothing more happens to it: a refusal is not a stall, and never LOST.
      w.later(601 * SECOND);
      for (let i = 0; i < 3; i += 1) await w.lifecycle.advance(live.id);
      const still = await w.row(live.id);
      assert.deepEqual([still.state, still.stopReason, still.reservedDiskGiB], ['STOPPED', 'NO_CAPACITY', 20]);
      assert.equal((await w.lifecycle.due(100)).includes(live.id), false);
      assert.equal(w.cluster.count('create', 'pods'), 4, 'the unpack Pod, the first run Pod, the one refused and the one refused by the pass');

      // Room again: the same sandbox wakes on its volume, as it was.
      w.cluster.resourceQuota = { name: QUOTA, hard: { pods: 1 } };
      await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: null, cpuMillis: 2000 });
      const woken = await w.drive(live.id, 'RUNNING');
      assert.deepEqual([woken.stopReason, woken.failure, woken.reservedMemoryMiB, woken.reservedDiskGiB], [null, null, 8192, 20]);
      assert.equal(w.cluster.count('create', 'persistentvolumeclaims'), 1, 'the same volume');
      assert.equal((await w.ledger()).poolRows, 0);
    });

    await s.test('a wake whose volume\'s growth the quota refuses: QUEUED with no Pod and its volume as it was; with room it grows and runs', async () => {
      const w = await environment();
      const events = heard(w);
      const accountId = await w.account();
      const live = await w.running(accountId);
      await w.lifecycle.stop(accountId, live.id, 'IDLE');
      await w.drive(live.id, 'STOPPED');
      // Room for the Pod of 4 cores, and for the 10 GiB the volume has, but not for the 30 GiB more that 4 cores give.
      w.cluster.resourceQuota = { name: QUOTA, hard: { 'requests.storage': '20Gi' } };
      const waking = await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: null, cpuMillis: 4000 });
      assert.deepEqual([waking.state, waking.diskGiB, waking.reservedDiskGiB], ['WAKING', 40, 40], 'the wake holds the grown disk from its own transaction');
      await w.lifecycle.advance(live.id);
      await queuedFrom(w, live.id, 'WAKING');
      assert.equal(w.pvcOf(live.id)!.spec.resources?.requests?.storage, '10Gi', 'its volume is as it was');
      assert.equal(w.cluster.object('pods', sandboxRunPodName(live.id)), undefined, 'and no Pod is made on it');
      // A queue pass asks again, and is refused again: it waits, as a volume refused waits (no cannot-fit for a volume).
      await stillQueued(w, live.id);
      await w.lifecycle.queuePass();
      w.later(SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS);
      await w.lifecycle.queuePass();
      const waiting = await w.row(live.id);
      assert.deepEqual([waiting.state, waiting.queueCause, waiting.reservedDiskGiB], ['QUEUED', 'QUOTA', 40]);
      assert.equal(w.cluster.count('create', 'pods'), 2, 'the unpack Pod and the first run Pod: none for this wake yet');
      assert.deepEqual(events, [[live.id, 'RUNNING'], [live.id, 'QUEUED']]);

      // Room for it: the next pass grows the claim, makes the Pod, and the wake runs on the same, larger volume.
      w.cluster.resourceQuota = { name: QUOTA, hard: { 'requests.storage': '40Gi' } };
      w.later(SANDBOX_QUEUE_PASS_EVERY_MS); // the next pass is due 30 s after the last one
      assert.equal((await w.lifecycle.queuePass()).outcome, 'passed');
      assert.equal(w.pvcOf(live.id)!.spec.resources?.requests?.storage, '40Gi');
      const woken = await w.drive(live.id, 'RUNNING');
      assert.deepEqual([woken.cpu, woken.diskGiB, woken.reservedDiskGiB, woken.failure], [4000, 40, 40, null]);
      assert.equal(w.cluster.count('create', 'persistentvolumeclaims'), 1, 'the same volume');
    });
  });

  await t.test('(10) memory follows CPU into the Pods: 4 cores get 4 CPU and 16 GiB, the default 1 CPU and 4 GiB', async (s) => {
    type Resources = { requests: Record<string, string>; limits: Record<string, string> };
    /** A sandbox made with `over` and run: the resources of its unpack Pod's containers and of its run Pod. */
    const made = async (w: Awaited<ReturnType<typeof environment>>, over: { cpuMillis?: number } = {}) => {
      const accountId = await w.account();
      const row = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17', ...over });
      await w.drive(row.id, 'UNPACKING');
      await w.lifecycle.advance(row.id);
      const unpack = resourcesOf(w.cluster.object<Pod>('pods', sandboxUnpackPodName(row.id))!) as Resources[];
      w.cluster.stopPod(sandboxUnpackPodName(row.id), 0);
      const live = await w.drive(row.id, 'RUNNING');
      const run = resourcesOf(w.cluster.object<Pod>('pods', sandboxRunPodName(row.id))!) as Resources[];
      return { accountId, live, pods: [...unpack, ...run] };
    };
    const sizedAs = (cpu: string, memoryRequest: string, cpuLimit: string, memoryLimit: string): Resources => ({
      requests: { cpu, memory: memoryRequest, 'ephemeral-storage': '1Gi' },
      limits: { cpu: cpuLimit, memory: memoryLimit, 'ephemeral-storage': '1Gi' },
    });

    await s.test('a create of 4 cores: every Pod requests cpuRequestFactor x 4 CPU and memoryRequestFactor x 16 GiB, memory limit = 16 GiB, CPU limit = cpuLimitFactor x 4', async () => {
      const w = await environment();
      assert.equal(sandboxSizes(w.sandbox).cpuRequestFactor, 0.5);
      assert.equal(sandboxSizes(w.sandbox).cpuLimitFactor, 2);
      assert.equal(sandboxSizes(w.sandbox).memoryRequestFactor, 0.5);
      const four = await made(w, { cpuMillis: 4000 });
      assert.deepEqual([four.live.cpu, four.live.memoryMiB, four.live.reservedCpu, four.live.reservedMemoryMiB], [4000, 16_384, 4000, 16_384]);
      assert.deepEqual(four.pods, [sizedAs('2', '8Gi', '8', '16Gi'), sizedAs('2', '8Gi', '8', '16Gi'), sizedAs('2', '8Gi', '8', '16Gi')], 'the init container, the copier and the run Pod');
      // The default create is 1 core and 4 GiB.
      const one = await made(w);
      assert.deepEqual([one.live.cpu, one.live.memoryMiB], [1000, 4096]);
      assert.deepEqual(one.pods, [sizedAs('500m', '2Gi', '2', '4Gi'), sizedAs('500m', '2Gi', '2', '4Gi'), sizedAs('500m', '2Gi', '2', '4Gi')]);
      // Half cores too.
      assert.deepEqual((await made(w, { cpuMillis: 2500 })).pods[2], sizedAs('1250m', '5Gi', '5', '10Gi'));
    });

    await s.test('the profile\'s memoryGiBPerCore, cpuRequestFactor, cpuLimitFactor and memoryRequestFactor are what the Pods get', async () => {
      const w = await environment();
      w.sandbox.sizes = { ...w.sandbox.sizes, memoryGiBPerCore: 2, cpuRequestFactor: 0.25, cpuLimitFactor: 3, memoryRequestFactor: 0.25 };
      const four = await made(w, { cpuMillis: 4000 });
      assert.deepEqual([four.live.cpu, four.live.memoryMiB], [4000, 8192]);
      assert.deepEqual(four.pods, [sizedAs('1', '2Gi', '12', '8Gi'), sizedAs('1', '2Gi', '12', '8Gi'), sizedAs('1', '2Gi', '12', '8Gi')]);
      assert.deepEqual((await made(w)).pods[2], sizedAs('250m', '512Mi', '3', '2Gi'), 'and the default sandbox follows it');
    });

    await s.test('a wake with a new cpu runs a Pod of the new size, its memory with it', async () => {
      const w = await environment();
      const { accountId, live } = await made(w);
      const runPod = () => (resourcesOf(w.cluster.object<Pod>('pods', sandboxRunPodName(live.id))!) as Resources[])[0];
      for (const [cpuMillis, memoryMiB, sized] of [[4000, 16_384, sizedAs('2', '8Gi', '8', '16Gi')], [500, 2048, sizedAs('250m', '1Gi', '1', '2Gi')]] as const) {
        await w.lifecycle.stop(accountId, live.id, 'AGENT');
        await w.drive(live.id, 'STOPPED');
        const waking = await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: null, cpuMillis });
        assert.deepEqual([waking.cpu, waking.memoryMiB, waking.reservedCpu, waking.reservedMemoryMiB], [cpuMillis, memoryMiB, cpuMillis, memoryMiB], 'reserved at the new size before any Pod');
        await w.drive(live.id, 'RUNNING');
        assert.deepEqual(runPod(), sized);
      }
      // With no new size it runs as it was.
      await w.lifecycle.stop(accountId, live.id, 'AGENT');
      await w.drive(live.id, 'STOPPED');
      await w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: null });
      await w.drive(live.id, 'RUNNING');
      assert.deepEqual(runPod(), sizedAs('250m', '1Gi', '1', '2Gi'));
    });

    await s.test('with the largest cleared, a create Orbit does not refuse is the quota\'s to refuse: it cannot fit, SANDBOX_NO_CAPACITY', async () => {
      const w = await environment();
      const accountId = await w.account();
      const create = () => w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17', cpuMillis: 64_000 });
      await assert.rejects(create(), (error: { getStatus?: () => number; getResponse?: () => { message?: string } }) =>
        error.getStatus?.() === 400 && error.getResponse?.().message === 'The largest sandbox here is 16 cores (set by an administrator).');
      await db.sandboxDeploymentSetting.create({ data: { id: 1, largestCpuMillis: null } });
      try {
        w.cluster.resourceQuota = { name: 'sandbox-budget', hard: { pods: 0 } };
        const large = await create();
        assert.deepEqual([large.state, large.reservedCpu, large.reservedMemoryMiB], ['RESOLVING', 64_000, 262_144], 'admitted by Orbit, at 64 cores and 256 GiB');
        await w.drive(large.id, 'UNPACKING');
        await w.lifecycle.advance(large.id);
        assert.deepEqual([(await w.row(large.id)).state, (await w.row(large.id)).queuedFrom], ['QUEUED', 'UNPACKING'], 'queued, with no other Pod in the namespace');
        // Refused again half a minute on, still alone: it cannot fit, and ends at once rather than at the queue's limit (§16.4).
        w.later(SANDBOX_QUEUE_CANNOT_FIT_AFTER_MS);
        assert.deepEqual((await w.lifecycle.queuePass()).tried, [large.id]);
        const failed = await w.row(large.id);
        assert.deepEqual([failed.state, failed.failure, failed.reservedCpu], ['FAILED', SANDBOX_CANNOT_FIT_FAILURE, 0]);
      } finally {
        await db.sandboxDeploymentSetting.deleteMany({});
      }
    });
  });
});
