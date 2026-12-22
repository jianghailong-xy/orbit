/**
 * When the sandbox worker starts (sandbox-worker.ts, `SandboxWorkerHost`), through a real Nest application: the
 * readiness canary is a Pod, and the cluster asks the admission webhook this same server serves about it
 * (docs/sandbox-design.md §3, §4.3), so nothing of the worker runs before the server listens.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { PrismaClient } from '@prisma/client';

import { loopTicks, resetBackgroundLoopMetrics } from '../common/background-loop-metrics';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { KubeApiError, type Pod, type SandboxKubeClient } from './kube-client';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import type { SandboxLifecycle } from './sandbox-lifecycle';
import { createSandboxRuntime, SANDBOX_RUNTIME, SandboxWorker, SandboxWorkerHost } from './sandbox-worker';

test('after a start, the first readiness canary waits for the server to listen, and passes', async () => {
  const profile = testManagedRunnerProfile({ sandbox: true });
  const cluster = new FakeKubeCluster(profile.sandbox!.context.namespace);
  const base = cluster.sandboxClient({ username: profile.sandbox!.context.username });
  let server: Server | undefined;
  /** For each canary Pod the manager asked for: whether the server was listening, as the webhook call needs. */
  const canaries: boolean[] = [];
  const kube: SandboxKubeClient = {
    ...base,
    pods: {
      ...base.pods,
      create: async (pod, options) => {
        const listening = server?.listening === true;
        canaries.push(listening);
        if (!listening) throw new KubeApiError(500, 'InternalError', 'failed calling webhook "pods.sandboxes.orbit.dev": context deadline exceeded');
        const made = await base.pods.create(pod, options);
        cluster.mutate<Pod>('pods', pod.metadata.name, (p) => {
          p.status = { phase: 'Succeeded' };
        });
        return made;
      },
    },
  };
  // A deployment with no sandbox: every read of the rows finds none.
  const prisma = { managedSandbox: { findMany: async () => [], findFirst: async () => null } } as unknown as PrismaClient;
  const runtime = createSandboxRuntime({
    gate: { enabled: true },
    runtime: { available: true, profile } as unknown as ManagedRunnerRuntime,
    prisma,
    kubeClient: () => kube,
    log: { log: () => undefined, error: () => undefined },
  })!;

  @Module({ providers: [{ provide: SANDBOX_RUNTIME, useValue: runtime }, SandboxWorkerHost] })
  class Harness {}
  const app = await NestFactory.create(Harness, { logger: false, abortOnError: false });
  try {
    server = app.getHttpServer() as Server;
    // Module init and application bootstrap, then the time a slow rest of a boot takes.
    await app.init();
    await sleep(50);
    assert.deepEqual(canaries, [], 'no canary before the server listens');

    await app.listen(0, '127.0.0.1');
    for (let i = 0; i < 200 && canaries.length === 0; i += 1) await sleep(10);
    await runtime.readiness!.canaryRun();
    assert.deepEqual(canaries, [true], 'one canary, made while the server listens');
    assert.equal(await runtime.readiness!.refusal(), null, 'sandboxes are accepted: the first canary passed');
  } finally {
    await app.close();
  }
});

test('a pass is one timed tick, its items the sandboxes with a step due', async () => {
  resetBackgroundLoopMetrics();
  const ticks = () => {
    const { count, items, failed } = loopTicks('sandbox_worker');
    return { count, items, failed };
  };
  const stepped: string[] = [];
  const lifecycle = {
    purgeExpired: async () => undefined,
    queuePass: async () => undefined,
    due: async () => ['s-1', 's-2'],
    advance: async (id: string) => void stepped.push(id),
  };
  const worker = new SandboxWorker(lifecycle as unknown as SandboxLifecycle, 60_000, { error: () => undefined });
  await worker.drain();
  assert.deepEqual(stepped, ['s-1', 's-2']);
  assert.deepEqual(ticks(), { count: 1, items: 2, failed: 0 });

  lifecycle.purgeExpired = async () => { throw new Error('the database went away'); };
  await worker.drain();
  assert.deepEqual(ticks(), { count: 2, items: 4, failed: 1 }, 'a purge that failed, after which the pass went on');
});
