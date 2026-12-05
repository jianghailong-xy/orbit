import assert from 'node:assert/strict';

import type { ManagedSandbox, ManagedSandboxState, PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import type { TestContext } from 'node:test';

import type { Pod } from '../managed-runners/kube-client';
import { sandboxUnpackPodName } from '../managed-runners/managed-sandbox-pods';
import type { SandboxCreateRequest } from '../managed-runners/sandbox-lifecycle';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { sandboxWorld, type SandboxWorldOptions } from './sandbox-world';

/**
 * What the no-room queue's pg specs share (docs/sandbox-design.md §16.10): a sandbox world (sandbox-world.ts) whose
 * readiness has passed, a ResourceQuota that refuses by size as Kubernetes' does, and the few steps every case takes.
 * Orbit reads nothing of the quota: a case sets it on the fake cluster, and the manager learns of it only by a 403.
 */

/** The queue's limit in the test profile: 30 minutes (`sandbox.deadlines.queuedSeconds`). */
export const QUEUE_LIMIT_MS = 1_800_000;
export const QUEUE_SECOND = 1000;
export const QUEUE_MINUTE = 60_000;

/** The states a sandbox rests in until something outside it changes: a step of the worker moves none of them on. */
const AT_REST: ManagedSandboxState[] = ['RUNNING', 'QUEUED', 'STOPPED', 'FAILED', 'PURGED'];

/** The spec's database: the PostgreSQL `scripts/run-pg-spec.sh` made for it, closed when the spec ends. */
export async function queueSpecDatabase(t: TestContext, url: string): Promise<PrismaClient> {
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  return db;
}

export type QueueWorld = Awaited<ReturnType<typeof queueWorld>>;

export async function queueWorld(db: PrismaClient, options: SandboxWorldOptions = {}) {
  const w = await sandboxWorld(db, options);
  await w.sweepNow();
  assert.equal(await w.readiness?.refusal(), null, 'readiness has passed: the classes are there and the canary passed');
  const deploymentId = w.lifecycle.deploymentId;

  /** The namespace's ResourceQuota: what Kubernetes has room for. `null` takes it away. */
  const quota = (hard: NonNullable<typeof w.cluster.resourceQuota>['hard'] | null) => {
    w.cluster.resourceQuota = hard ? { name: 'sandbox-budget', hard } : undefined;
  };
  /** A create, of 1 core and the 10 GiB disk that follows it unless `over` says otherwise, for no session. */
  const ask = (accountId: string, over: Partial<SandboxCreateRequest> = {}) =>
    w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17', ...over });
  /** The worker's steps for one sandbox until it rests: its unpack Pod ends as soon as it is there. */
  const settle = async (id: string, steps = 20): Promise<ManagedSandbox> => {
    for (let i = 0; i < steps; i += 1) {
      const row = await w.row(id);
      if (AT_REST.includes(row.state)) return row;
      await w.lifecycle.advance(id);
      const unpack = w.cluster.object<Pod>('pods', sandboxUnpackPodName(id));
      if (unpack && unpack.status?.phase !== 'Succeeded') w.cluster.stopPod(sandboxUnpackPodName(id), 0);
    }
    const last = await w.row(id);
    assert.fail(`sandbox ${id} did not come to rest: ${last.state} ${last.failure ?? ''}`);
  };
  /** A create asked for and stepped until it rests: RUNNING with room, QUEUED without. */
  const made = async (accountId: string, over: Partial<SandboxCreateRequest> = {}) => settle((await ask(accountId, over)).id);
  /** A stop by the agent, stepped until the sandbox is STOPPED. */
  const stopped = async (accountId: string, id: string) => {
    await w.lifecycle.stop(accountId, id, 'AGENT');
    return w.drive(id, 'STOPPED');
  };
  const states = (...ids: string[]) => Promise.all(ids.map(async (id) => (await w.row(id)).state));
  /** A sandbox's history, oldest first: each line's kind, and a QUEUE_ENDED line's outcome and wait. */
  const history = async (id: string) =>
    (await db.managedSandboxEvent.findMany({ where: { sandboxId: id }, orderBy: [{ at: 'asc' }, { id: 'asc' }] }))
      .map((e) => (e.kind === 'QUEUE_ENDED' ? `QUEUE_ENDED ${e.queueOutcome} ${e.waitedMs}` : e.kind));
  /** The deployment's queue row: when the next pass is due, and who is making one. */
  const queueRow = () => db.managedSandboxQueue.findUnique({ where: { deploymentId } });
  /** How many times Kubernetes was asked to make an object since `from` calls. */
  const asked = (kind: 'pods' | 'persistentvolumeclaims', from = 0) =>
    w.cluster.calls.slice(from).filter((call) => call.op === 'create' && call.kind === kind).map((call) => call.name);
  return { ...w, deploymentId, quota, ask, settle, made, stopped, states, history, queueRow, asked };
}
