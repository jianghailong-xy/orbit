/**
 * A new runner's claim binding → its Pod's create, timed against a Kubernetes API that answers as production's does
 * (test-support/latency-kube-client.ts, PRODUCTION_LIKE_KUBE_LATENCY): a real manager and worker over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, on the in-memory cluster of
 * `test-support/fake-kube-client.ts` with the single-Pod admission guard installed and the drive on, every request
 * delayed by what it costs on orbit-ws03 (reads 80 ms, writes 400 ms, a Pod create's admission 200/600 ms). The
 * worker runs production's intervals: a 5 s poll, a 500 ms fast re-kick and the 250 ms PVC-Bound probe.
 *
 * On production (2026-12-14, task 35EOA9tqr6CjE9BSQGgJN) a new account's claim was bound and recorded 4.36 s before
 * its Pod create: the bootstrap credential and the drive's mount Secret were made after the bind, each step of the pass
 * read the claim, its PV and the Secrets again, and every request opened a new TLS connection.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-bound-to-pod.pg.spec.ts
 *
 *   (1) the credentials are made while the claim binds; after the bind, the Pod's create is sent within 1 s (the API
 *       share on every attempt; the wall clock on the best of three fresh runners, so a starved host is not a red);
 *   (2) the single-writer gate: two replicas, both kicked at the bind, create one Pod, one of each Secret;
 *   (3) the admission guard is still asked before the create: with it gone, nothing is created.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import type { Pod, Secret } from './kube-client';
import { latencyKubeClient, PRODUCTION_LIKE_KUBE_LATENCY, type TimedKubeCall } from '../test-support/latency-kube-client';
import { managedRunnerWorld, quiet } from '../test-support/managed-runner-world';
import { ManagedRunnerManager } from './managed-runner-manager';
import {
  bootstrapCredentialOf,
  driveMountSecretName,
  managedAdmissionProbeName,
  managedPodName,
  managedPvcName,
  managedSecretName,
} from './managed-runner-resources';
import { ManagedRunnerWorker } from './managed-runner-worker';

const URL = process.env.COORDINATOR_PG_URL;
/** Production's worker intervals (profile `pollIntervalSeconds` 5; the worker's own defaults for the rest). */
const POLL_MS = 5_000;
/** How long the claim stays Pending once made: about what the pool's bind took on production (1.08 s, volume leg). */
const BIND_AFTER_MS = 1_000;
/** The bound under which the Pod's create is to be sent after the bind. */
const WITHIN_MS = 1_000;
/** Fresh runners tried for the wall-clock bound before it counts as missed (see (1)). */
const ATTEMPTS = 3;

async function until(ready: () => Promise<boolean> | boolean, withinMs: number, what: string): Promise<number> {
  const started = Date.now();
  while (Date.now() - started < withinMs) {
    if (await ready()) return Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`${what}: not within ${withinMs} ms`);
}

const describe = (calls: TimedKubeCall[]) => calls.map((c) => `${c.sentAt}-${c.answeredAt ?? '?'} ${c.op} ${c.kind}${c.name ? ` ${c.name}` : ''}`).join(' | ');

test('a new runner\'s Pod is created within a second of its claim binding, on a production-like API, with every guard in place', {
  skip: !URL, concurrency: 1, timeout: 180_000,
}, async (t) => {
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

  /** A world with the drive, claims left Pending until the test binds them, and `replicas` managers on the slow API. */
  async function slowWorld(label: string, replicas = 1) {
    const w = managedRunnerWorld(db, { files: true });
    w.cluster.autoBind = false;
    const startedAt = Date.now();
    const sides = Array.from({ length: replicas }, (_, i) => {
      const api = latencyKubeClient(w.cluster.client(), PRODUCTION_LIKE_KUBE_LATENCY, startedAt);
      const manager = new ManagedRunnerManager(w.prisma, api.client, w.profile, { holder: `replica-${i}-${label}`, log: quiet, ownLocationOnly: true });
      const worker = new ManagedRunnerWorker(manager, POLL_MS, quiet);
      return { api, manager, worker };
    });
    const ownerId = await w.makeUser(label);
    await w.service.ensure(ownerId, `ensure-${label}`);
    for (const side of sides) side.worker.start();
    t.after(async () => {
      for (const side of sides) await side.worker.stop();
    });
    await until(async () => !!(await w.mappingOf(ownerId)).pvcUid, 15_000, 'the claim made and recorded');
    const calls = () => sides.flatMap((side) => side.api.calls).sort((a, b) => a.sentAt - b.sentAt);
    return { w, sides, ownerId, calls, now: sides[0].api.now };
  }

  /** How long at least one kube request was in flight in [from, to]: the API's share of a stretch, whatever the host. */
  function inFlight(calls: TimedKubeCall[], from: number, to: number): number {
    const spans = calls
      .map((c) => [Math.max(c.sentAt, from), Math.min(c.answeredAt ?? to, to)] as const)
      .filter(([a, b]) => b > a)
      .sort((x, y) => x[0] - y[0]);
    let total = 0;
    let reach = from;
    for (const [a, b] of spans) {
      if (b <= reach) continue;
      total += b - Math.max(a, reach);
      reach = b;
    }
    return total;
  }

  /** The host's CPU and memory pressure (PSI, avg10), printed beside a timing so a starved run can be told apart. */
  async function hostPressure(): Promise<string> {
    const { readFile } = await import('node:fs/promises');
    const read = async (kind: string) => (await readFile(`/proc/pressure/${kind}`, 'utf8').catch(() => 'unavailable')).replace(/\s+/g, ' ').trim();
    return `cpu ${await read('cpu')}; memory ${await read('memory')}`;
  }

  /** One new runner from its claim's bind to its Pod's create, every ordering and invariant asserted; returns the timing. */
  async function boundToPod(label: string): Promise<{ fromBind: number; api: number }> {
    const { w, ownerId, calls, now } = await slowWorld(label);
    const pending = await w.mappingOf(ownerId);
    // The claim is Pending for as long as a provisioner takes; the pass goes on meanwhile.
    await new Promise((resolve) => setTimeout(resolve, BIND_AFTER_MS));
    const boundAt = now();
    w.cluster.bind(managedPvcName(pending.runnerId));
    let recordedAt = 0;
    await until(async () => {
      if (!recordedAt && (await w.mappingOf(ownerId)).pvUid) recordedAt = now();
      return calls().some((c) => c.op === 'create' && c.kind === 'pods');
    }, 10_000, 'the Pod\'s create after the bind');
    await until(() => calls().some((c) => c.op === 'create' && c.kind === 'pods' && c.answeredAt !== undefined), 5_000, 'the Pod\'s create answered');
    // The create is answered before the manager records it: wait for the record, not for a fixed time.
    await until(async () => !!(await w.mappingOf(ownerId)).podUid, 5_000, 'the Pod recorded on the mapping');
    const all = calls();
    const podCreate = all.find((c) => c.op === 'create' && c.kind === 'pods')!;
    const fromBind = podCreate.sentAt - boundAt;
    const fromRecorded = podCreate.sentAt - (recordedAt || podCreate.sentAt);
    const api = inFlight(all, boundAt, podCreate.sentAt);
    t.diagnostic(`[${label}] bind at ${boundAt} ms; PV recorded ${recordedAt - boundAt} ms after it; the Pod's create sent ${fromBind} ms after the bind (${fromRecorded} ms after the PV was recorded), answered ${podCreate.answeredAt! - boundAt} ms after it; kube requests in flight ${api} ms of it, ${fromBind - api} ms off the API; host ${await hostPressure()}`);
    t.diagnostic(`[${label}] requests after the bind: ${describe(all.filter((c) => c.sentAt >= boundAt && c.sentAt <= podCreate.sentAt))}`);

    // The ordering: both Secrets were made before the bind, none after it; the guard's dry run right before the create.
    const secretCreates = all.filter((c) => c.op === 'create' && (c.kind === 'secrets' || c.kind === 'driveSecrets'));
    assert.deepEqual(secretCreates.map((c) => c.kind).sort(), ['driveSecrets', 'secrets'], 'one bootstrap Secret and one mount Secret');
    for (const created of secretCreates) {
      assert.ok(created.answeredAt! <= boundAt, `${created.kind} ${created.name} was made while the claim was Pending (answered ${created.answeredAt} ms, bound ${boundAt} ms)`);
    }
    const probe = all.filter((c) => c.op === 'dryRunCreate' && c.kind === 'pods');
    assert.equal(probe.length, 1, 'one admission probe');
    assert.equal(probe[0].name, managedAdmissionProbeName(pending.runnerId));
    assert.ok(probe[0].answeredAt! <= podCreate.sentAt, 'the guard answered before the Pod was sent');
    assert.equal(podCreate.name, managedPodName(pending.runnerId), 'the fixed name');
    // What the API alone costs between the bind and the create: set by the injected latency, not by the host's load.
    assert.ok(api < WITHIN_MS, `kube requests were in flight ${api} ms between the bind and the Pod's create, not under ${WITHIN_MS} ms`);

    // What was made is what the guards require: the runner's own Secrets, its generation's mount credential, one Pod.
    const mapping = await w.mappingOf(ownerId);
    assert.equal(mapping.managementState, 'STARTING');
    const pod = w.cluster.object<Pod>('pods', managedPodName(mapping.runnerId))!;
    assert.equal(pod.metadata.uid, mapping.podUid);
    const boot = w.cluster.object<Secret>('secrets', managedSecretName(mapping.runnerId))!;
    assert.equal((await db.runner.findUniqueOrThrow({ where: { id: mapping.runnerId } })).tokenHash, sha256(bootstrapCredentialOf(boot)!), 'the runner row holds the bootstrap credential\'s hash');
    const mount = w.cluster.object<Secret>('drivesecrets', driveMountSecretName(mapping.runnerId))!;
    const live = await db.driveMountCredential.findMany({ where: { runnerId: mapping.runnerId, revokedAt: null } });
    assert.equal(live.length, 1, 'one live mount credential');
    assert.equal(live[0].generation, mapping.generation);
    assert.equal(live[0].ownerId, ownerId);
    assert.equal(live[0].tokenHash, sha256(bootstrapCredentialOf(mount)!), 'the delivered Secret carries that credential');
    // Another Pod on the runner's claim, under any other name, is still refused by the guard.
    const copy = structuredClone(pod);
    copy.metadata = { name: `${managedPodName(mapping.runnerId)}-copy`, namespace: pod.metadata.namespace, labels: pod.metadata.labels, annotations: pod.metadata.annotations };
    delete copy.status;
    await assert.rejects(w.cluster.client().pods.create(copy), /NOT_THE_FIXED_NAME/);
    return { fromBind, api };
  }

  await t.test('(1) the credentials are made while the claim binds; after the bind, the Pod\'s create is sent within 1 s', async (st) => {
    // Every attempt asserts the ordering, the invariants and the API's share. The wall-clock bound is asked of the
    // best of up to ATTEMPTS fresh runners: a host stalled by other work (seen at load 30, swap full) adds hundreds of
    // milliseconds off the API that this change neither causes nor can remove.
    const seen: Array<{ fromBind: number; api: number }> = [];
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const timing = await boundToPod(`bound-to-pod-${attempt}`);
      seen.push(timing);
      if (timing.fromBind < WITHIN_MS) break;
    }
    const best = Math.min(...seen.map((s) => s.fromBind));
    st.diagnostic(`bind to Pod create: ${seen.map((s) => `${s.fromBind} ms (${s.api} ms on the API)`).join(', ')}`);
    assert.ok(best < WITHIN_MS, `the Pod's create was sent ${seen.map((s) => `${s.fromBind} ms (${s.api} ms on the API)`).join(', ')} after the bind, never within ${WITHIN_MS} ms`);
  });

  await t.test('(2) the single-writer gate: two replicas, both driving the mapping at the bind, create one Pod and one of each Secret', async () => {
    const { w, ownerId, calls, sides } = await slowWorld('two-replicas', 2);
    const pending = await w.mappingOf(ownerId);
    await new Promise((resolve) => setTimeout(resolve, BIND_AFTER_MS));
    w.cluster.bind(managedPvcName(pending.runnerId));
    for (const side of sides) side.worker.kick();
    await until(() => calls().some((c) => c.op === 'create' && c.kind === 'pods'), 10_000, 'the Pod\'s create');
    // Long enough for a second create to have been sent, were there one.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await until(async () => !!(await w.mappingOf(ownerId)).podUid, 5_000, 'the Pod recorded on the mapping');
    const made = calls().filter((c) => c.op === 'create');
    assert.deepEqual(made.map((c) => `${c.kind} ${c.name}`).sort(), [
      `driveSecrets ${driveMountSecretName(pending.runnerId)}`,
      `persistentvolumeclaims ${managedPvcName(pending.runnerId)}`,
      `pods ${managedPodName(pending.runnerId)}`,
      `secrets ${managedSecretName(pending.runnerId)}`,
    ].sort(), describe(calls()));
    const mapping = await w.mappingOf(ownerId);
    assert.equal(mapping.podUid, w.cluster.object<Pod>('pods', managedPodName(mapping.runnerId))!.metadata.uid);
    assert.equal((await db.driveMountCredential.findMany({ where: { runnerId: mapping.runnerId, revokedAt: null } })).length, 1);
  });

  await t.test('(3) the admission guard is still proved before the create: with it gone, nothing is created', async () => {
    const { w, ownerId, calls } = await slowWorld('no-guard');
    const pending = await w.mappingOf(ownerId);
    w.cluster.admission = undefined;
    w.cluster.bind(managedPvcName(pending.runnerId));
    await until(async () => (await w.mappingOf(ownerId)).managementState === 'FAILED', 10_000, 'the mapping failed on the missing guard');
    const failed = await w.mappingOf(ownerId);
    assert.equal((failed.lastError as { code?: string }).code, 'ADMISSION_GUARD_MISSING');
    assert.equal(calls().filter((c) => c.op === 'create' && c.kind === 'pods').length, 0, 'no Pod was sent');
    assert.equal(w.cluster.object('pods', managedPodName(pending.runnerId)), undefined);
  });
});
