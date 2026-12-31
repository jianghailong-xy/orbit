import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RunnersService } from '../runners/runners.service';
import {
  clampManagedConcurrency,
  concurrencyCeilingForMemory,
  managedConcurrencyCeiling,
  managedConcurrencyClampNotice,
  managedRunnerMemoryLimitBytes,
} from './managed-runner-concurrency';

/**
 * A managed runner's concurrency follows its memory (managed-runner-concurrency.ts): floor(limit / 1 GiB),
 * at least 1, clamped where the owner writes the row. A runner somebody runs themselves is never clamped.
 */

const GiB = 2 ** 30;
const RUNNER_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';

/** A runtime whose profile gives every managed runner `memory` as its container limit. */
function runtimeWith(memory: string, backend: 'kubernetes' | 'docker' = 'kubernetes') {
  const profile = backend === 'docker'
    ? { backend: 'docker', runner: { maxConcurrent: 2, resources: { cpu: '2', memory, pids: 4096 } } }
    : { runner: { maxConcurrent: 2, resources: { runner: { requests: { cpu: '1', memory: '2Gi' }, limits: { cpu: '2', memory } }, init: { requests: { cpu: '100m', memory: '64Mi' }, limits: { cpu: '100m', memory: '64Mi' } } } } };
  return { available: true, profile } as never;
}

test('the ceiling is one session per GiB, and never less than 1', () => {
  assert.equal(concurrencyCeilingForMemory(4 * GiB), 4, 'the production profile: 4 GiB runs 4, the default');
  assert.equal(concurrencyCeilingForMemory(8 * GiB), 8);
  assert.equal(concurrencyCeilingForMemory(2 * GiB), 2);
  assert.equal(concurrencyCeilingForMemory(1.5 * GiB), 1);
  assert.equal(concurrencyCeilingForMemory(GiB), 1);
  assert.equal(concurrencyCeilingForMemory(512 * 2 ** 20), 1, 'a runner always runs one');
});

test('the limit is the Kubernetes runner container\'s or the Docker container\'s, as the profile states it', () => {
  assert.equal(managedRunnerMemoryLimitBytes((runtimeWith('4Gi') as { profile: never }).profile), 4 * GiB);
  assert.equal(managedRunnerMemoryLimitBytes((runtimeWith('6Gi', 'docker') as { profile: never }).profile), 6 * GiB);
  assert.deepEqual(managedConcurrencyCeiling(runtimeWith('4Gi'), null), { ceiling: 4, limitBytes: 4 * GiB });
  assert.equal(managedConcurrencyCeiling(null, null), null, 'no runtime, no ceiling');
  assert.equal(managedConcurrencyCeiling({ available: false, problems: ['x'] }, null), null, 'no profile, no ceiling');
  assert.equal(clampManagedConcurrency(8, { ceiling: 4, limitBytes: 4 * GiB }), 4);
  assert.equal(clampManagedConcurrency(2, { ceiling: 4, limitBytes: 4 * GiB }), 2);
  assert.equal(clampManagedConcurrency(8, null), 8);
  assert.equal(
    managedConcurrencyClampNotice(8, { ceiling: 4, limitBytes: 4 * GiB }),
    'This managed runner has 4 GiB of memory, enough for 4 sessions at once, so Max Concurrent was set to 4 instead of 8.',
  );
  assert.equal(
    managedConcurrencyClampNotice(2, { ceiling: 1, limitBytes: 1536 * 2 ** 20 }),
    'This managed runner has 1536 MiB of memory, enough for 1 session at once, so Max Concurrent was set to 1 instead of 2.',
  );
});

/** RunnersService over one runner row, managed (it has a mapping) or not; records what the update wrote. */
function runnersWorld(options: { managed: boolean; runtime?: unknown; sizeMemoryMiB?: number; builtMemoryMiB?: number | null }) {
  const writes: Array<Record<string, unknown>> = [];
  const mappingReads: unknown[] = [];
  let stored = 2;
  const prisma = {
    $transaction: async (work: (tx: object) => unknown): Promise<unknown> => work(prisma),
    runner: {
      findFirst: async () => ({ id: RUNNER_ID, ownerId: OWNER_ID, maxConcurrent: stored }),
      update: async (args: { data: { maxConcurrent?: number } }) => {
        writes.push(args.data);
        if (args.data.maxConcurrent !== undefined) stored = args.data.maxConcurrent;
        return { id: RUNNER_ID, name: 'Orbit Cloud', displayName: null, maxConcurrent: stored, minFreeDiskMb: null };
      },
    },
    managedRunner: {
      findUnique: async (args: { where: unknown }) => {
        mappingReads.push(args.where);
        if (!options.managed) return null;
        const sized = options.sizeMemoryMiB === undefined ? { sizeCpuMillis: null, sizeMemoryMiB: null } : { sizeCpuMillis: 2000, sizeMemoryMiB: options.sizeMemoryMiB };
        return { id: '33333333-3333-4333-8333-333333333333', ...sized, reservation: builtAt(options.builtMemoryMiB) };
      },
    },
  } as never;
  return { service: new RunnersService(prisma, undefined, options.runtime as never), writes, mappingReads };
}

test('maxConcurrent 8 on a managed runner with a 4 GiB limit stores 4, and the answer tells the owner why', async () => {
  const w = runnersWorld({ managed: true, runtime: runtimeWith('4Gi') });
  const answer = await w.service.updateRunner(OWNER_ID, RUNNER_ID, { maxConcurrent: 8 });
  assert.equal(w.writes.at(-1)?.maxConcurrent, 4, 'the row holds the clamped value');
  assert.equal(answer.maxConcurrent, 4);
  assert.equal(
    (answer as { notice?: string }).notice,
    'This managed runner has 4 GiB of memory, enough for 4 sessions at once, so Max Concurrent was set to 4 instead of 8.',
  );
  assert.deepEqual(w.mappingReads, [{ runnerId: RUNNER_ID }]);
});

test('a managed runner set within its ceiling stores what was set, with nothing to say', async () => {
  const w = runnersWorld({ managed: true, runtime: runtimeWith('4Gi') });
  const answer = await w.service.updateRunner(OWNER_ID, RUNNER_ID, { maxConcurrent: 3 });
  assert.equal(w.writes.at(-1)?.maxConcurrent, 3);
  assert.equal('notice' in answer, false);
});

test('a self-hosted runner is unchanged: maxConcurrent 8 stores 8, whatever the managed profile says', async () => {
  const w = runnersWorld({ managed: false, runtime: runtimeWith('4Gi') });
  const answer = await w.service.updateRunner(OWNER_ID, RUNNER_ID, { maxConcurrent: 8 });
  assert.equal(w.writes.at(-1)?.maxConcurrent, 8);
  assert.equal(answer.maxConcurrent, 8);
  assert.equal('notice' in answer, false);
});

test('with no managed runner runtime (the switch off) nothing is clamped, and no mapping is read', async () => {
  const w = runnersWorld({ managed: true });
  assert.equal((await w.service.updateRunner(OWNER_ID, RUNNER_ID, { maxConcurrent: 8 })).maxConcurrent, 8);
  assert.deepEqual(w.mappingReads, []);
});

test('the runners list hands every client the managed runner\'s ceiling, so its stepper stops there', async () => {
  const rows = [
    { id: 'cloud', capabilities: [], engines: null, managedRunner: { id: 'mapping' } },
    { id: 'own', capabilities: [], engines: null, managedRunner: null },
  ];
  const prisma = { runner: { findMany: async () => rows }, session: { groupBy: async () => [] }, $queryRaw: async () => [] };
  const listed = await new RunnersService(prisma as never, undefined, runtimeWith('4Gi')).listRunners(OWNER_ID);
  assert.deepEqual(listed.map((r) => [r.id, r.maxConcurrentCeiling]), [['cloud', 4], ['own', null]]);
  const noProfile = await new RunnersService(prisma as never).listRunners(OWNER_ID);
  assert.deepEqual(noProfile.map((r) => r.maxConcurrentCeiling), [null, null], 'no profile, no ceiling');
});

/** A mapping's own size: 2 cores and `memoryMiB`. */
const sized = (memoryMiB: number) => ({ sizeCpuMillis: 2000, sizeMemoryMiB: memoryMiB });

test('each managed runner\'s ceiling is its own memory\'s: 8 GiB allows 8 and 64 GiB 64, on a 4 GiB profile', () => {
  for (const backend of ['kubernetes', 'docker'] as const) {
    const runtime = runtimeWith('4Gi', backend);
    assert.deepEqual(managedConcurrencyCeiling(runtime, sized(8 * 1024)), { ceiling: 8, limitBytes: 8 * GiB }, backend);
    assert.deepEqual(managedConcurrencyCeiling(runtime, sized(64 * 1024)), { ceiling: 64, limitBytes: 64 * GiB }, backend);
    assert.deepEqual(managedConcurrencyCeiling(runtime, sized(1536)), { ceiling: 1, limitBytes: 1536 * 2 ** 20 }, backend);
    assert.deepEqual(managedConcurrencyCeiling(runtime, { sizeCpuMillis: null, sizeMemoryMiB: null }), { ceiling: 4, limitBytes: 4 * GiB }, `${backend}: no size, the profile's`);
  }
});

test('updateRunner clamps each managed runner to its own memory\'s ceiling, and says so with that memory', async () => {
  const small = runnersWorld({ managed: true, runtime: runtimeWith('4Gi'), sizeMemoryMiB: 8 * 1024 });
  const smallAnswer = await small.service.updateRunner(OWNER_ID, RUNNER_ID, { maxConcurrent: 64 });
  assert.equal(small.writes.at(-1)?.maxConcurrent, 8);
  assert.equal(smallAnswer.maxConcurrent, 8);
  assert.equal(
    (smallAnswer as { notice?: string }).notice,
    'This managed runner has 8 GiB of memory, enough for 8 sessions at once, so Max Concurrent was set to 8 instead of 64.',
  );

  const large = runnersWorld({ managed: true, runtime: runtimeWith('4Gi'), sizeMemoryMiB: 64 * 1024 });
  const largeAnswer = await large.service.updateRunner(OWNER_ID, RUNNER_ID, { maxConcurrent: 64 });
  assert.equal(large.writes.at(-1)?.maxConcurrent, 64, 'above the profile\'s 4, within its own 64');
  assert.equal(largeAnswer.maxConcurrent, 64);
  assert.equal('notice' in largeAnswer, false);
  const overAnswer = await large.service.updateRunner(OWNER_ID, RUNNER_ID, { maxConcurrent: 65 });
  assert.equal(large.writes.at(-1)?.maxConcurrent, 64);
  assert.equal(
    (overAnswer as { notice?: string }).notice,
    'This managed runner has 64 GiB of memory, enough for 64 sessions at once, so Max Concurrent was set to 64 instead of 65.',
  );
});

test('the runners list hands each account its own managed runner\'s ceiling: 8 on 8 GiB, 64 on 64 GiB', async () => {
  const listFor = async (size: { sizeCpuMillis: number | null; sizeMemoryMiB: number | null }) => {
    const rows = [
      { id: 'cloud', capabilities: [], engines: null, managedRunner: { id: 'mapping', ...size } },
      { id: 'own', capabilities: [], engines: null, managedRunner: null },
    ];
    const prisma = { runner: { findMany: async () => rows }, session: { groupBy: async () => [] }, $queryRaw: async () => [] };
    const listed = await new RunnersService(prisma as never, undefined, runtimeWith('4Gi')).listRunners(OWNER_ID);
    return listed.map((r) => [r.id, r.maxConcurrentCeiling]);
  };
  assert.deepEqual(await listFor(sized(8 * 1024)), [['cloud', 8], ['own', null]]);
  assert.deepEqual(await listFor(sized(64 * 1024)), [['cloud', 64], ['own', null]]);
  assert.deepEqual(await listFor({ sizeCpuMillis: null, sizeMemoryMiB: null }), [['cloud', 4], ['own', null]], 'no size: the profile\'s');
});

/**
 * A mapping's stored share while its instance runs at `memoryMiB` (2 cores): its compute share records the size it was
 * taken for (managed-runner-capacity.ts), null for the profile's. Undefined: no compute held, nothing running.
 */
function builtAt(memoryMiB: number | null | undefined) {
  if (memoryMiB === undefined) return null;
  const compute = { cpuMillis: 2000, memoryBytes: 0, ephemeralBytes: 0, pods: 1, attachments: 1, activeUsers: 1, reservedAt: '2026-12-12T00:00:00.000Z', generation: 1 };
  return { version: 1, pool: 'pool', storage: null, compute: memoryMiB === null ? compute : { ...compute, size: { cpuMillis: 2000, memoryMiB } } };
}

test('a raised size waits for the instance to be rebuilt; a lowered one clamps at once; nothing running reads the stored size', () => {
  for (const backend of ['kubernetes', 'docker'] as const) {
    const runtime = runtimeWith('4Gi', backend);
    const at = (stored: number | null, built: number | null | undefined) =>
      managedConcurrencyCeiling(runtime, { ...(stored === null ? { sizeCpuMillis: null, sizeMemoryMiB: null } : sized(stored)), reservation: builtAt(built) })?.ceiling;
    assert.equal(at(64 * 1024, 8 * 1024), 8, `${backend}: stored 64 GiB, running at 8 GiB`);
    assert.equal(at(64 * 1024, 64 * 1024), 64, `${backend}: recreated at 64 GiB`);
    assert.equal(at(8 * 1024, 64 * 1024), 8, `${backend}: lowered to 8 GiB, still running at 64`);
    assert.equal(at(64 * 1024, null), 4, `${backend}: running at the profile's 4 GiB`);
    assert.equal(at(null, 64 * 1024), 4, `${backend}: size cleared to the profile's, still running at 64`);
    assert.equal(at(64 * 1024, undefined), 64, `${backend}: asleep: the stored size`);
    assert.equal(at(8 * 1024, undefined), 8, `${backend}: asleep: the stored size`);
    assert.equal(at(null, undefined), 4, `${backend}: asleep, no size: the profile's`);
  }
});

test('updateRunner clamps to the size the running instance was built at until it is rebuilt at a raised one', async () => {
  const clampTo = async (sizeMemoryMiB: number, builtMemoryMiB: number | undefined) => {
    const w = runnersWorld({ managed: true, runtime: runtimeWith('4Gi'), sizeMemoryMiB, builtMemoryMiB });
    const answer = await w.service.updateRunner(OWNER_ID, RUNNER_ID, { maxConcurrent: 64 });
    assert.equal(w.writes.at(-1)?.maxConcurrent, answer.maxConcurrent);
    return answer;
  };
  const raised = await clampTo(64 * 1024, 8 * 1024);
  assert.equal(raised.maxConcurrent, 8, 'stored 64 GiB, running at 8 GiB');
  assert.equal(
    (raised as { notice?: string }).notice,
    'This managed runner has 8 GiB of memory, enough for 8 sessions at once, so Max Concurrent was set to 8 instead of 64.',
  );
  assert.equal((await clampTo(64 * 1024, 64 * 1024)).maxConcurrent, 64, 'recreated at 64 GiB');
  assert.equal((await clampTo(8 * 1024, 64 * 1024)).maxConcurrent, 8, 'lowered to 8 GiB, still running at 64');
  assert.equal((await clampTo(64 * 1024, undefined)).maxConcurrent, 64, 'nothing running: the stored 64 GiB');
  assert.equal((await clampTo(8 * 1024, undefined)).maxConcurrent, 8, 'nothing running: the stored 8 GiB');
});

test('the runners list reads the ceiling of the size the running instance was built at, against the stored one', async () => {
  const listFor = async (sizeMemoryMiB: number, builtMemoryMiB: number | undefined) => {
    const rows = [{ id: 'cloud', capabilities: [], engines: null, managedRunner: { id: 'mapping', ...sized(sizeMemoryMiB), reservation: builtAt(builtMemoryMiB) } }];
    const prisma = { runner: { findMany: async () => rows }, session: { groupBy: async () => [] }, $queryRaw: async () => [] };
    return (await new RunnersService(prisma as never, undefined, runtimeWith('4Gi')).listRunners(OWNER_ID))[0].maxConcurrentCeiling;
  };
  assert.equal(await listFor(64 * 1024, 8 * 1024), 8, 'stored 64 GiB, running at 8 GiB');
  assert.equal(await listFor(64 * 1024, 64 * 1024), 64, 'recreated at 64 GiB');
  assert.equal(await listFor(8 * 1024, 64 * 1024), 8, 'lowered to 8 GiB, still running at 64');
  assert.equal(await listFor(64 * 1024, undefined), 64, 'nothing running: the stored 64 GiB');
  assert.equal(await listFor(8 * 1024, undefined), 8, 'nothing running: the stored 8 GiB');
});
