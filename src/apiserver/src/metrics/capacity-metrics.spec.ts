import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ManagedSandboxState, type PrismaClient } from '@prisma/client';

import { NO_LIMIT_AMOUNT, NO_LIMIT_COUNT } from '../managed-runners/managed-runner-capacity';
import type { ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import {
  CAPACITY_GAUGES_TTL_MS,
  type CapacitySources,
  capacitySourcesFrom,
  DRIVE_QUOTA_PERCENTS,
  POOL_RATIO_RESOURCES,
  POOL_RESOURCES,
  renderCapacityMetrics,
  resetCapacityGauges,
  SANDBOX_LIMIT_KINDS,
  SANDBOX_QUEUE_CAUSES,
  SANDBOX_QUEUE_KINDS,
  SANDBOX_QUEUE_OUTCOMES,
  SANDBOX_QUEUE_RESOURCES,
  SANDBOX_QUEUE_WAIT_BUCKETS,
  SANDBOX_RESOURCES,
  SANDBOX_STATES,
} from './capacity-metrics';

/**
 * The capacity gauges: each family served only where its limit exists, in the units its HELP names, from closed label
 * sets whatever the database answers, read at most once per CAPACITY_GAUGES_TTL_MS per process (all but the queue's
 * figures of this moment, which every scrape reads), and saying so when the
 * read failed. What the SQL counts is held against PostgreSQL in capacity-metrics.pg.spec.ts.
 */

const GIB = 2 ** 30;

const POOL_ROW = {
  pools: 1,
  cpu_millis: 16_000, memory_bytes: 64 * GIB, ephemeral_bytes: 100 * GIB, pods: 20, attachments: 20, active_users: 10,
  storage_usable_bytes: 500 * GIB, storage_headroom_bytes: 50 * GIB,
  cpu_millis_reserved: 4_500, memory_bytes_reserved: 16 * GIB, ephemeral_bytes_reserved: 25 * GIB, pods_reserved: 5,
  attachments_reserved: 5, active_users_reserved: 9, durable_bytes_reserved: 400 * GIB,
  cpu_ratio: 0.28125, memory_ratio: 0.25, ephemeral_ratio: 0.25, pods_ratio: 0.25, attachments_ratio: 0.25,
  active_users_ratio: 0.9, storage_ratio: 400 / 450, volumes: 12,
};
const SANDBOX_ROW = {
  states: { RUNNING: 3, STOPPED: 4, PURGED: 9, FAILED: 1, QUEUED: 3 },
  cpu_millis: 2_500, memory_mib: 6_144, ephemeral_mib: 3_072, pods: 3, attachments: 3, disk_gib: 70,
  accounts_kept: 2, recycled_youngest_seconds: 356_400.5,
  queued: { create: { quota: 1, scheduler: 1, behind: 0 }, wake: { quota: 0, scheduler: 0, behind: 1 } }, oldest_wait_seconds: 754.5, queued_cpu_millis: 5_500, queued_memory_mib: 22_528,
};
/** The QUEUE_ENDED lines: nine requests ran, after waits counted at or under each of the twelve bounds. */
const QUEUE_ENDED_ROW = { buckets: [1, 2, 4, 5, 6, 7, 8, 8, 8, 9, 9, 9], wait_sum_ms: 9_545_500, started: 9, timed_out: 2, cancelled: 3, cannot_fit: 1 };
const STORE_ROW = { bytes: 85 * GIB };
const DRIVE_ROW = { at_80: 3, at_100: 1, max_ratio: 1.25 };

const EVERYTHING: CapacitySources = {
  pools: [{ clusterKey: 'cluster-a', namespace: 'orbit-runners' }],
  sandboxes: true,
  storeQuotaBytes: 100 * GIB,
  accountQuotaBytes: 50 * GIB,
};
const NOTHING: CapacitySources = { pools: null, sandboxes: false };

/** The read of the queue's figures of this moment, which no scrape answers from a kept read. */
const QUEUE_NOW = 'queue now';

/** A database that answers each of the six reads by the table it names (or fails), counting them. */
function database(options: { pool?: unknown; fail?: boolean; delayMs?: number; sandboxRow?: unknown; endedRow?: unknown; queueRow?: () => unknown } = {}) {
  const db = {
    reads: [] as string[],
    statements: [] as Array<{ text: string; values: readonly unknown[] }>,
    fail: options.fail ?? false,
    $queryRaw: async (...args: unknown[]) => {
      const { text, values } = renderRawQuery(args);
      db.statements.push({ text, values });
      const table = text.includes(`FROM managed_sandbox WHERE "state" = 'QUEUED'`)
        ? QUEUE_NOW
        : ['managed_runner_capacity', 'managed_sandbox_event', 'managed_sandbox', 'file_blob', 'drive_usage'].find((name) => text.includes(name));
      db.reads.push(table ?? text);
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      if (db.fail) throw new Error('the database is down');
      if (table === 'managed_runner_capacity') return [options.pool ?? POOL_ROW];
      if (table === 'managed_sandbox') return [options.sandboxRow ?? SANDBOX_ROW];
      if (table === QUEUE_NOW) return [options.queueRow?.() ?? options.sandboxRow ?? SANDBOX_ROW];
      if (table === 'managed_sandbox_event') return [options.endedRow ?? QUEUE_ENDED_ROW];
      if (table === 'file_blob') return [STORE_ROW];
      if (table === 'drive_usage') return [DRIVE_ROW];
      throw new Error(`a read this spec does not know: ${text}`);
    },
  };
  return db;
}

const asReader = (db: ReturnType<typeof database>) => db as unknown as Pick<PrismaClient, '$queryRaw'>;
const samplesOf = (body: string) => body.split('\n').filter((line) => line && !line.startsWith('#'));
const familiesOf = (body: string) => body.split('\n').filter((line) => line.startsWith('# TYPE ')).map((line) => line.split(' ')[2]);

const POOL_FAMILIES = [
  'orbit_managed_runner_pools', 'orbit_managed_runner_pool_limit', 'orbit_managed_runner_pool_reserved',
  'orbit_managed_runner_pool_fullest_ratio', 'orbit_managed_runner_storage_usable_bytes',
  'orbit_managed_runner_storage_headroom_bytes', 'orbit_managed_runner_storage_reserved_bytes', 'orbit_managed_runner_storage_volumes',
];
const SANDBOX_FAMILIES = [
  'orbit_sandboxes', 'orbit_sandbox_reserved', 'orbit_sandbox_account_limit', 'orbit_sandbox_accounts_at_limit',
  'orbit_sandbox_recycled_youngest_age_seconds',
  'orbit_sandbox_queue_length', 'orbit_sandbox_queue_oldest_wait_seconds', 'orbit_sandbox_queue_requested',
  'orbit_sandbox_queue_wait_seconds', 'orbit_sandbox_queue_ended_total',
];
const STORE_FAMILIES = ['orbit_drive_store_quota_bytes', 'orbit_drive_store_used_bytes'];
const DRIVE_FAMILIES = ['orbit_drive_accounts_at_quota', 'orbit_drive_account_max_usage_ratio'];

/** The series the code can ever serve: fixed by its closed label sets, whatever the database holds. */
const MAX_SERIES =
  1 // up
  + 1 + POOL_RESOURCES.length * 2 + POOL_RATIO_RESOURCES.length + 4
  + SANDBOX_STATES.length + SANDBOX_RESOURCES.length + SANDBOX_LIMIT_KINDS.length * 2 + 1
  + SANDBOX_QUEUE_KINDS.length * SANDBOX_QUEUE_CAUSES.length + 1 + SANDBOX_QUEUE_RESOURCES.length + (SANDBOX_QUEUE_WAIT_BUCKETS.length + 3) + SANDBOX_QUEUE_OUTCOMES.length
  + 2
  + DRIVE_QUOTA_PERCENTS.length + 1;

test('the managed runner pool: a limit and a reserved gauge for each resource, in cores, bytes and counts', async () => {
  resetCapacityGauges();
  const body = await renderCapacityMetrics(asReader(database()), EVERYTHING);
  assert.match(body, /^orbit_managed_runner_pools 1$/m);
  for (const [resource, limit, reserved, ratio] of [
    ['cpu', 16, 4.5, 0.28125],
    ['memory', 64 * GIB, 16 * GIB, 0.25],
    ['ephemeral_storage', 100 * GIB, 25 * GIB, 0.25],
    ['pods', 20, 5, 0.25],
    ['attachments', 20, 5, 0.25],
    ['active_users', 10, 9, 0.9],
  ] as const) {
    assert.ok(body.includes(`\norbit_managed_runner_pool_limit{resource="${resource}"} ${limit}\n`), `${resource} limit`);
    assert.ok(body.includes(`\norbit_managed_runner_pool_reserved{resource="${resource}"} ${reserved}\n`), `${resource} reserved`);
    assert.ok(body.includes(`\norbit_managed_runner_pool_fullest_ratio{resource="${resource}"} ${ratio}\n`), `${resource} ratio`);
  }
});

test('the runner storage pool: usable, headroom, reserved, volumes, and its ratio against usable less headroom', async () => {
  resetCapacityGauges();
  const body = await renderCapacityMetrics(asReader(database()), EVERYTHING);
  assert.ok(body.includes(`\norbit_managed_runner_storage_usable_bytes ${500 * GIB}\n`));
  assert.ok(body.includes(`\norbit_managed_runner_storage_headroom_bytes ${50 * GIB}\n`));
  assert.ok(body.includes(`\norbit_managed_runner_storage_reserved_bytes ${400 * GIB}\n`));
  assert.match(body, /^orbit_managed_runner_storage_volumes 12$/m);
  assert.ok(body.includes(`\norbit_managed_runner_pool_fullest_ratio{resource="storage"} ${400 / 450}\n`));
});

test('a pool with no storage limit: what is reserved and its volumes, and no limit or ratio to read', async () => {
  resetCapacityGauges();
  const unlimited = { ...POOL_ROW, storage_usable_bytes: NO_LIMIT_AMOUNT, storage_headroom_bytes: 0 };
  const body = await renderCapacityMetrics(asReader(database({ pool: unlimited })), EVERYTHING);
  assert.doesNotMatch(body, /^orbit_managed_runner_storage_(usable|headroom)_bytes /m);
  assert.doesNotMatch(body, /^orbit_managed_runner_pool_fullest_ratio\{resource="storage"\}/m);
  assert.match(body, /^orbit_managed_runner_pool_fullest_ratio\{resource="cpu"\} /m);
  assert.ok(body.includes(`\norbit_managed_runner_storage_reserved_bytes ${400 * GIB}\n`));
});

test('a pool with no compute limit: what is reserved, and no limit or ratio for any compute resource', async () => {
  resetCapacityGauges();
  const unlimited = {
    ...POOL_ROW, cpu_millis: NO_LIMIT_AMOUNT, memory_bytes: NO_LIMIT_AMOUNT, ephemeral_bytes: NO_LIMIT_AMOUNT,
    pods: NO_LIMIT_COUNT, attachments: NO_LIMIT_COUNT, active_users: NO_LIMIT_COUNT,
  };
  const body = await renderCapacityMetrics(asReader(database({ pool: unlimited })), EVERYTHING);
  assert.doesNotMatch(body, /^orbit_managed_runner_pool_limit\{/m);
  assert.deepEqual(body.match(/^orbit_managed_runner_pool_fullest_ratio\{.*?\}/gm), ['orbit_managed_runner_pool_fullest_ratio{resource="storage"}']);
  assert.match(body, /^orbit_managed_runner_pool_reserved\{resource="pods"\} 5$/m);
});

test('sandboxes: every state of the schema, what they hold in base units, and the per-account limits', async () => {
  resetCapacityGauges();
  const body = await renderCapacityMetrics(asReader(database()), EVERYTHING);
  // The label set is the schema's enum and `other`: a state added to the schema is a label without this file changing.
  assert.deepEqual(SANDBOX_STATES, [...Object.values(ManagedSandboxState).map((state) => state.toLowerCase()), 'other']);
  for (const state of SANDBOX_STATES) {
    const count = { running: 3, stopped: 4, purged: 9, failed: 1, queued: 3 }[state] ?? 0;
    assert.ok(body.includes(`\norbit_sandboxes{state="${state}"} ${count}\n`), state);
  }
  assert.match(body, /^orbit_sandbox_reserved\{resource="cpu"\} 2\.5$/m);
  assert.ok(body.includes(`\norbit_sandbox_reserved{resource="memory"} ${6 * GIB}\n`));
  assert.ok(body.includes(`\norbit_sandbox_reserved{resource="ephemeral_storage"} ${3 * GIB}\n`));
  assert.match(body, /^orbit_sandbox_reserved\{resource="pods"\} 3$/m);
  assert.match(body, /^orbit_sandbox_reserved\{resource="attachments"\} 3$/m);
  assert.ok(body.includes(`\norbit_sandbox_reserved{resource="disk"} ${70 * GIB}\n`));
  assert.match(body, /^orbit_sandbox_account_limit\{kind="kept"\} 1000$/m);
  assert.match(body, /^orbit_sandbox_accounts_at_limit\{kind="kept"\} 2$/m);
  assert.doesNotMatch(body, /kind="running"/);
});

test('the youngest sandbox deleted for room: its age in seconds, and no sample with none, so that no alert reads 0', async () => {
  resetCapacityGauges();
  assert.match(await renderCapacityMetrics(asReader(database()), EVERYTHING), /^orbit_sandbox_recycled_youngest_age_seconds 356400\.5$/m);
  resetCapacityGauges();
  const none = await renderCapacityMetrics(asReader(database({ sandboxRow: { ...SANDBOX_ROW, recycled_youngest_seconds: null } })), EVERYTHING);
  assert.deepEqual(samplesOf(none).filter((line) => line.startsWith('orbit_sandbox_recycled')), []);
});

test('the sandbox queue: every series of the design, in seconds, cores and bytes, with the histogram\'s buckets', async () => {
  resetCapacityGauges();
  const db = database();
  const body = await renderCapacityMetrics(asReader(db), EVERYTHING);
  const queue = samplesOf(body).filter((line) => line.startsWith('orbit_sandbox_queue_'));
  // docs/sandbox-design.md §16.7, series for series and in its order.
  assert.deepEqual(queue, [
    'orbit_sandbox_queue_length{kind="create",cause="quota"} 1',
    'orbit_sandbox_queue_length{kind="create",cause="scheduler"} 1',
    'orbit_sandbox_queue_length{kind="create",cause="behind"} 0',
    'orbit_sandbox_queue_length{kind="wake",cause="quota"} 0',
    'orbit_sandbox_queue_length{kind="wake",cause="scheduler"} 0',
    'orbit_sandbox_queue_length{kind="wake",cause="behind"} 1',
    'orbit_sandbox_queue_oldest_wait_seconds 754.5',
    'orbit_sandbox_queue_requested{resource="cpu"} 5.5',
    `orbit_sandbox_queue_requested{resource="memory"} ${22 * GIB}`,
    'orbit_sandbox_queue_wait_seconds_bucket{le="10"} 1',
    'orbit_sandbox_queue_wait_seconds_bucket{le="30"} 2',
    'orbit_sandbox_queue_wait_seconds_bucket{le="60"} 4',
    'orbit_sandbox_queue_wait_seconds_bucket{le="120"} 5',
    'orbit_sandbox_queue_wait_seconds_bucket{le="300"} 6',
    'orbit_sandbox_queue_wait_seconds_bucket{le="600"} 7',
    'orbit_sandbox_queue_wait_seconds_bucket{le="1200"} 8',
    'orbit_sandbox_queue_wait_seconds_bucket{le="1800"} 8',
    'orbit_sandbox_queue_wait_seconds_bucket{le="3600"} 8',
    'orbit_sandbox_queue_wait_seconds_bucket{le="7200"} 9',
    'orbit_sandbox_queue_wait_seconds_bucket{le="14400"} 9',
    'orbit_sandbox_queue_wait_seconds_bucket{le="28800"} 9',
    'orbit_sandbox_queue_wait_seconds_bucket{le="+Inf"} 9',
    'orbit_sandbox_queue_wait_seconds_sum 9545.5',
    'orbit_sandbox_queue_wait_seconds_count 9',
    'orbit_sandbox_queue_ended_total{outcome="started"} 9',
    'orbit_sandbox_queue_ended_total{outcome="timed_out"} 2',
    'orbit_sandbox_queue_ended_total{outcome="cancelled"} 3',
    'orbit_sandbox_queue_ended_total{outcome="cannot_fit"} 1',
  ]);
  // 10 s, 30 s, 1, 2, 5, 10, 20 and 30 min, then 1, 2, 4 and 8 h: with no limit (S35) a wait can pass 30 minutes, and
  // 8 hours is a run's longest TTL.
  assert.deepEqual([...SANDBOX_QUEUE_WAIT_BUCKETS], [10, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 14_400, 28_800]);
  for (const [family, type] of [
    ['orbit_sandbox_queue_length', 'gauge'], ['orbit_sandbox_queue_oldest_wait_seconds', 'gauge'], ['orbit_sandbox_queue_requested', 'gauge'],
    ['orbit_sandbox_queue_wait_seconds', 'histogram'], ['orbit_sandbox_queue_ended_total', 'counter'],
  ]) assert.ok(body.includes(`\n# TYPE ${family} ${type}\n`), family);
  assert.match(body, /^orbit_sandboxes\{state="queued"\} 3$/m, 'the new state is a label of the states gauge');
  // The bounds reach the database in milliseconds, which is what a history line keeps.
  const read = db.statements.find((statement) => statement.text.includes('managed_sandbox_event'))!;
  assert.deepEqual(read.values, SANDBOX_QUEUE_WAIT_BUCKETS.map((le) => le * 1000));

  // With nothing queued and nothing ever queued, every series is there at 0: a panel reads 0, not "no data".
  resetCapacityGauges();
  const empty = database({
    sandboxRow: { ...SANDBOX_ROW, queued: null, oldest_wait_seconds: 0, queued_cpu_millis: 0, queued_memory_mib: 0 },
    endedRow: { buckets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], wait_sum_ms: 0, started: 0, timed_out: 0, cancelled: 0, cannot_fit: 0 },
  });
  const none = samplesOf(await renderCapacityMetrics(asReader(empty), EVERYTHING)).filter((line) => line.startsWith('orbit_sandbox_queue_'));
  assert.equal(none.length, queue.length);
  for (const line of none) assert.ok(line.endsWith(' 0'), line);
});

test('the files and Drive store: the configured quota as the limit, and the bytes the store holds', async () => {
  resetCapacityGauges();
  const body = await renderCapacityMetrics(asReader(database()), EVERYTHING);
  assert.ok(body.includes(`\norbit_drive_store_quota_bytes ${100 * GIB}\n`));
  assert.ok(body.includes(`\norbit_drive_store_used_bytes ${85 * GIB}\n`));
});

test('Drive accounts: counts at 80% and 100% and the highest ratio, and no account in any label', async () => {
  resetCapacityGauges();
  const db = database();
  const body = await renderCapacityMetrics(asReader(db), EVERYTHING);
  assert.match(body, /^orbit_drive_accounts_at_quota\{percent="80"\} 3$/m);
  assert.match(body, /^orbit_drive_accounts_at_quota\{percent="100"\} 1$/m);
  assert.match(body, /^orbit_drive_account_max_usage_ratio 1\.25$/m);
  assert.doesNotMatch(body, /owner|account_id|user=|email/);
});

test('a family is served only where its limit exists; the Drive account gauges always are', async () => {
  resetCapacityGauges();
  const none = database();
  const bare = await renderCapacityMetrics(asReader(none), NOTHING);
  assert.deepEqual(familiesOf(bare), ['orbit_capacity_gauges_up', ...DRIVE_FAMILIES]);
  assert.deepEqual(none.reads, ['drive_usage'], 'nothing is read for a limit this deployment does not have');

  resetCapacityGauges();
  const full = await renderCapacityMetrics(asReader(database()), EVERYTHING);
  assert.deepEqual(familiesOf(full), ['orbit_capacity_gauges_up', ...POOL_FAMILIES, ...SANDBOX_FAMILIES, ...STORE_FAMILIES, ...DRIVE_FAMILIES]);

  // Each switch brings its own families and no other.
  for (const [sources, families] of [
    [{ ...NOTHING, pools: EVERYTHING.pools }, POOL_FAMILIES],
    [{ ...NOTHING, sandboxes: true }, SANDBOX_FAMILIES],
    [{ ...NOTHING, storeQuotaBytes: GIB }, STORE_FAMILIES],
  ] as const) {
    resetCapacityGauges();
    const body = await renderCapacityMetrics(asReader(database()), sources);
    assert.deepEqual(familiesOf(body), ['orbit_capacity_gauges_up', ...families, ...DRIVE_FAMILIES]);
  }
});

test('the label space is capped by the code: rows of any shape add no series and no label value', async () => {
  resetCapacityGauges();
  // 600 states no build knows, as a database ahead of this process (or a damaged one) could answer.
  const strange = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`STATE_${i}"} 1\norbit_injected{x="`, 1]));
  const db = database({ sandboxRow: { ...SANDBOX_ROW, states: { ...strange, RUNNING: 3 } } });
  const samples = samplesOf(await renderCapacityMetrics(asReader(db), EVERYTHING));
  assert.equal(samples.length, MAX_SERIES, 'exactly the series the closed sets allow');
  assert.equal(MAX_SERIES, 81);
  const series = /^orbit_[a-z0-9_]+(?:\{([^}]*)\})? [0-9.e+]+$/;
  const label = /^(resource|state|kind|cause|percent|le|outcome)="([A-Za-z0-9_+]+)"$/;
  const allowed: Record<string, readonly string[]> = {
    resource: [...POOL_RATIO_RESOURCES, ...SANDBOX_RESOURCES],
    state: SANDBOX_STATES,
    kind: [...SANDBOX_LIMIT_KINDS, ...SANDBOX_QUEUE_KINDS],
    cause: SANDBOX_QUEUE_CAUSES,
    percent: DRIVE_QUOTA_PERCENTS,
    le: [...SANDBOX_QUEUE_WAIT_BUCKETS.map(String), '+Inf'],
    outcome: SANDBOX_QUEUE_OUTCOMES,
  };
  for (const line of samples) {
    const match = series.exec(line);
    assert.ok(match, line);
    for (const pair of match[1] ? match[1].split(',') : []) {
      const one = label.exec(pair);
      assert.ok(one && allowed[one[1]].includes(one[2]), line);
    }
  }
  // Nothing is dropped silently: what no state names is counted under `other`.
  assert.ok(samples.includes('orbit_sandboxes{state="other"} 600'));
  assert.ok(samples.includes('orbit_sandboxes{state="running"} 3'));
});

test('two apiservers reading the same rows serve the same series, so their max is the value and their sum is not', async () => {
  const scrape = async () => {
    // Each apiserver is a process of its own: its own kept read, of the same database.
    resetCapacityGauges();
    return samplesOf(await renderCapacityMetrics(asReader(database()), EVERYTHING));
  };
  const [first, second] = [await scrape(), await scrape()];
  assert.deepEqual(first, second);
  const value = (samples: string[], series: string) => Number(samples.find((line) => line.startsWith(`${series} `))!.split(' ')[1]);
  const series = 'orbit_managed_runner_pool_reserved{resource="pods"}';
  assert.equal(Math.max(value(first, series), value(second, series)), 5, 'max across apiservers is what is reserved');
  assert.equal(value(first, series) + value(second, series), 10, 'sum would count the one reservation once per apiserver');
});

test('a scrape within the TTL is answered from the last read; the first after it reads again', async () => {
  resetCapacityGauges();
  const db = database();
  let now = 1_000_000;
  const clock = () => now;
  const keptReads = () => db.reads.filter((read) => read !== QUEUE_NOW).length;
  const queueReads = () => db.reads.filter((read) => read === QUEUE_NOW).length;
  await renderCapacityMetrics(asReader(db), EVERYTHING, clock);
  assert.equal(keptReads(), 5, 'one statement for each source, and one more for the queue\'s history lines');
  assert.equal(queueReads(), 1, 'and one for the queue as it is now');
  now += 15_000;
  await renderCapacityMetrics(asReader(db), EVERYTHING, clock);
  now += CAPACITY_GAUGES_TTL_MS - 15_001;
  await renderCapacityMetrics(asReader(db), EVERYTHING, clock);
  assert.equal(keptReads(), 5, 'every scrape inside the TTL is answered from the kept read');
  assert.equal(queueReads(), 3, 'but each reads the queue as it is now');
  now += 1;
  await renderCapacityMetrics(asReader(db), EVERYTHING, clock);
  assert.equal(keptReads(), 10, 'the first scrape past the TTL reads again');
  assert.equal(queueReads(), 4);
  assert.ok(CAPACITY_GAUGES_TTL_MS >= 15_000 && CAPACITY_GAUGES_TTL_MS <= 30_000, 'cached for 15 to 30 s');
});

test('scrapes that arrive during a read wait for it rather than reading too', async () => {
  resetCapacityGauges();
  const db = database({ delayMs: 30 });
  const bodies = await Promise.all([1, 2, 3, 4].map(() => renderCapacityMetrics(asReader(db), EVERYTHING)));
  assert.equal(db.reads.filter((read) => read !== QUEUE_NOW).length, 5);
  assert.equal(new Set(bodies).size, 1);
});

test('a queue shorter than the TTL shows: each scrape reads the queue as it is now, whatever read is kept', async () => {
  resetCapacityGauges();
  const empty = { queued: { create: { quota: 0, scheduler: 0, behind: 0 }, wake: { quota: 0, scheduler: 0, behind: 0 } }, oldest_wait_seconds: 0, queued_cpu_millis: 0, queued_memory_mib: 0 };
  let queueRow: unknown = empty;
  const db = database({ queueRow: () => queueRow });
  let now = 1_000_000;
  const clock = () => now;
  const length = (body: string) => samplesOf(body).filter((line) => line.startsWith('orbit_sandbox_queue_length{'))
    .reduce((sum, line) => sum + Number(line.split(' ')[1]), 0);
  assert.equal(length(await renderCapacityMetrics(asReader(db), EVERYTHING, clock)), 0);
  // Five seconds on, one create is queued for room; it runs ten seconds later, well inside the 30 s a read is kept.
  now += 5_000;
  queueRow = { ...empty, queued: { ...empty.queued, create: { quota: 0, scheduler: 1, behind: 0 } }, oldest_wait_seconds: 2, queued_cpu_millis: 500, queued_memory_mib: 2_048 };
  const queued = await renderCapacityMetrics(asReader(db), EVERYTHING, clock);
  assert.match(queued, /^orbit_sandbox_queue_length\{kind="create",cause="scheduler"\} 1$/m);
  assert.match(queued, /^orbit_sandbox_queue_oldest_wait_seconds 2$/m);
  assert.match(queued, /^orbit_sandbox_queue_requested\{resource="cpu"\} 0.5$/m);
  now += 10_000;
  queueRow = empty;
  assert.equal(length(await renderCapacityMetrics(asReader(db), EVERYTHING, clock)), 0);
  assert.equal(db.reads.filter((read) => read !== QUEUE_NOW).length, 5, 'the rest came from the one kept read');
});

test('a read that failed says up 0 and is not kept: the next scrape reads again', async () => {
  resetCapacityGauges();
  const db = database({ fail: true });
  const failed = await renderCapacityMetrics(asReader(db), EVERYTHING);
  assert.deepEqual(samplesOf(failed), ['orbit_capacity_gauges_up 0'], 'no gauge is served from a read that did not happen');
  db.fail = false;
  const body = await renderCapacityMetrics(asReader(db), EVERYTHING);
  assert.match(body, /^orbit_capacity_gauges_up 1$/m);
  assert.match(body, /^orbit_managed_runner_pools 1$/m);
});

test('without a database there is nothing to serve', async () => {
  resetCapacityGauges();
  assert.equal(await renderCapacityMetrics(undefined, EVERYTHING), '');
});

test('the sources are what the server built: every pool of the runtime, the sandbox gate and the files quotas', () => {
  const manager = (clusterKey: string, namespace: string) => ({ manager: { backend: { location: { clusterKey, namespace } } } });
  const one = { available: true, ...manager('cluster-a', 'orbit-runners') } as unknown as ManagedRunnerRuntime;
  assert.deepEqual(capacitySourcesFrom(one, { enabled: true }, { storeQuotaBytes: 7, accountQuotaBytes: 3 }), {
    pools: [{ clusterKey: 'cluster-a', namespace: 'orbit-runners' }], sandboxes: true, storeQuotaBytes: 7, accountQuotaBytes: 3,
  });
  // Several Docker channel hosts: each host's location is a pool of its own.
  const hosts = { available: true, ...manager('docker', 'host-1'), hosts: [manager('docker', 'host-1'), manager('docker', 'host-2')] } as unknown as ManagedRunnerRuntime;
  assert.deepEqual(capacitySourcesFrom(hosts).pools, [{ clusterKey: 'docker', namespace: 'host-1' }, { clusterKey: 'docker', namespace: 'host-2' }]);
  // Off (null), unavailable, or a module without the providers: no pool, no sandboxes, no quotas.
  for (const runtime of [null, undefined, { available: false, problems: ['no profile'] } as ManagedRunnerRuntime]) {
    assert.deepEqual(capacitySourcesFrom(runtime, null, {}), { pools: null, sandboxes: false, storeQuotaBytes: undefined, accountQuotaBytes: undefined });
  }
});
