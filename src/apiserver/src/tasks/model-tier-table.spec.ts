/**
 * The model tier table's in-memory copy (model-tier-table.ts) without a database: it is read once and kept, a write
 * in this process is seen at the next read, another process's write once the copy is REREAD_MS old, and a failed
 * read keeps the copy it had.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ModelTierTable, REREAD_MS, type ModelTierDb } from './model-tier-table';

type StoredRow = Awaited<ReturnType<ModelTierDb['modelTier']['findMany']>>[number];

const row = (
  position: number, name: string, tiers: Record<string, unknown>, measuredOn: Date | null = null, state: Partial<StoredRow> = {},
): StoredRow => ({
  id: `00000000-0000-7000-8000-${String(position).padStart(12, '0')}`,
  position,
  name,
  ids: [name.toLowerCase().replace(/ /g, '-')],
  ruleKeys: [name.toLowerCase().replace(/ /g, '-')],
  tiers,
  measuredOn,
  addedBy: 'initial',
  addedById: null,
  sourceUrl: null,
  updatedAt: new Date('2026-12-02T00:00:00Z'),
  autoLocked: false,
  baseTiers: null,
  adjustmentEventId: null,
  benchedAt: null,
  evidenceSince: null,
  trialTier: null,
  trialStartedAt: null,
  standing: null,
  ...state,
});

/** A model_tier table in memory, as the client sees it, counting its reads. */
function memoryDb(rows: StoredRow[]) {
  const db = {
    rows,
    reads: 0,
    fail: false,
    modelTier: {
      findMany: async (args: { orderBy: { position: 'asc' } }) => {
        assert.deepEqual(args, { orderBy: { position: 'asc' } });
        db.reads += 1;
        if (db.fail) throw new Error('database down');
        return [...db.rows].sort((a, b) => a.position - b.position);
      },
    },
  };
  return db;
}

function clock(start = 1_000_000) {
  const c = { at: start, now: () => c.at };
  return c;
}

test('rows are read once, ordered by position, as plain rows', async () => {
  const db = memoryDb([
    row(2, 'Claude Opus 5.5', { L: 'high', XL: 'max', XXL: 'max', S: 3 }),
    row(1, 'Claude Sonnet 5.5', { S: 'low', M: 'medium' }, new Date('2026-11-21T00:00:00Z')),
  ]);
  const table = new ModelTierTable(db, clock().now);
  const rows = await table.rows();
  assert.deepEqual(rows.map((r) => [r.position, r.name, r.tiers, r.measuredOn]), [
    [1, 'Claude Sonnet 5.5', { S: 'low', M: 'medium' }, '2026-11-21'],
    // Only the four sizes, each an effort string.
    [2, 'Claude Opus 5.5', { L: 'high', XL: 'max' }, null],
  ]);
  assert.equal(await table.rows(), rows, 'the same snapshot, not a second read');
  assert.equal(db.reads, 1);
});

test('a write in this process is seen at the next read: refresh() reads again at once', async () => {
  const time = clock();
  const db = memoryDb([row(1, 'Claude Sonnet 5.5', { S: 'low', M: 'medium' })]);
  const table = new ModelTierTable(db, time.now);
  assert.deepEqual((await table.rows()).map((r) => r.name), ['Claude Sonnet 5.5']);

  // The admin's write commits, then its caller refreshes; one second later, far inside REREAD_MS.
  db.rows.push(row(2, 'Claude Opus 5.5', { L: 'high', XL: 'max' }));
  time.at += 1_000;
  await table.refresh();
  assert.deepEqual((await table.rows()).map((r) => r.name), ['Claude Sonnet 5.5', 'Claude Opus 5.5']);
  assert.equal(db.reads, 2);
});

test('another process\'s write is seen once the copy is REREAD_MS old, and not before', async () => {
  const time = clock();
  const db = memoryDb([row(1, 'Claude Sonnet 5.5', { S: 'low', M: 'medium' })]);
  const table = new ModelTierTable(db, time.now);
  await table.rows();

  // Written by another apiserver: nothing tells this process.
  db.rows[0] = row(1, 'Claude Sonnet 5.5', { S: 'low', M: 'high' });
  time.at += REREAD_MS - 1;
  assert.deepEqual((await table.rows())[0].tiers, { S: 'low', M: 'medium' }, 'the copy, still under REREAD_MS old');
  assert.equal(db.reads, 1);

  time.at += 1;
  assert.deepEqual((await table.rows())[0].tiers, { S: 'low', M: 'high' }, 'read again at REREAD_MS');
  assert.equal(db.reads, 2);

  time.at += REREAD_MS - 1;
  await table.rows();
  assert.equal(db.reads, 2, 'and kept for another REREAD_MS');
  assert.equal(REREAD_MS, 30_000);
});

test('reads at once share one database read', async () => {
  const db = memoryDb([row(1, 'Claude Sonnet 5.5', { S: 'low' })]);
  const table = new ModelTierTable(db, clock().now);
  const [a, b, c] = await Promise.all([table.rows(), table.rows(), table.rows()]);
  assert.equal(a, b);
  assert.equal(b, c);
  assert.equal(db.reads, 1);
});

test('a read that a refresh overtook does not put its older rows back', async () => {
  const time = clock();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const old = [row(1, 'Claude Sonnet 5.5', { S: 'low' })];
  const fresh = [row(1, 'Claude Sonnet 5.5', { S: 'low' }), row(2, 'Claude Opus 5.5', { L: 'high' })];
  let call = 0;
  const db: ModelTierDb = {
    modelTier: {
      findMany: async () => {
        call += 1;
        if (call === 1) { await gate; return old; }
        return fresh;
      },
    },
  };
  const table = new ModelTierTable(db, time.now);
  const slow = table.rows();
  await table.refresh();
  release();
  await slow;
  assert.deepEqual((await table.rows()).map((r) => r.name), ['Claude Sonnet 5.5', 'Claude Opus 5.5']);
  assert.equal(call, 2);
});

test('a failed read keeps the copy and is tried again on the next read; with no copy it is the caller\'s', async () => {
  const time = clock();
  const db = memoryDb([row(1, 'Claude Sonnet 5.5', { S: 'low' })]);
  const table = new ModelTierTable(db, time.now);

  db.fail = true;
  await assert.rejects(table.rows(), /database down/);

  db.fail = false;
  const rows = await table.rows();
  db.fail = true;
  time.at += REREAD_MS;
  assert.equal(await table.rows(), rows, 'the copy it had');
  assert.equal(db.reads, 3);
  await table.rows();
  assert.equal(db.reads, 4, 'tried again, not taken as fresh');

  db.fail = false;
  db.rows.push(row(2, 'Claude Opus 5.5', { L: 'high' }));
  assert.equal((await table.rows()).length, 2);
});

test('a row carries its adjustment state: the lock, the base tiers, the bench, the open trial and each cell\'s standing', async () => {
  const benchedAt = new Date('2026-12-03T04:00:00Z');
  const startedAt = new Date('2026-12-01T00:00:00Z');
  const db = memoryDb([
    row(1, 'Plain', { S: 'low' }),
    row(2, 'Adjusted', { S: 'low', M: 'medium', L: 'high' }, null, {
      autoLocked: true,
      baseTiers: { S: 'low', M: 'medium', XXL: 'max' },
      adjustmentEventId: '00000000-0000-7000-8000-0000000000e1',
      evidenceSince: startedAt,
      trialTier: 'XL',
      trialStartedAt: startedAt,
      standing: {
        M: { state: 'share', since: '2026-12-02T00:00:00.000Z', queue: 4, part: 'below', passes: 19, samples: 21, effectivePasses: 18.2, effectiveSamples: 20.1, open: 1, bar: { passes: 250, samples: 300 } },
        // Not one of the three states, and not a size: both are dropped.
        L: { state: 'unknown', passes: 3, samples: 4 },
        XXL: { state: 'worse' },
      },
    }),
    row(3, 'Benched', { S: 'low' }, null, {
      // A part that is neither of the two is dropped.
      benchedAt, standing: { S: { state: 'worse', since: '2026-12-03T04:00:00.000Z', part: 'head', passes: 6, samples: 21, unreached: true, bar: { passes: 3 } } },
      // A tier that is not a size opens no trial.
      trialTier: 'XXL', trialStartedAt: startedAt,
    }),
  ]);
  const [plain, adjusted, benched] = await new ModelTierTable(db, clock().now).rows();
  assert.deepEqual(
    [plain.autoLocked, plain.baseTiers, plain.adjustmentEventId, plain.benchedAt, plain.evidenceSince, plain.trial, plain.standing],
    [false, null, null, null, null, null, null]);
  assert.deepEqual(
    [adjusted.autoLocked, adjusted.baseTiers, adjusted.adjustmentEventId, adjusted.evidenceSince, adjusted.trial],
    [true, { S: 'low', M: 'medium' }, '00000000-0000-7000-8000-0000000000e1', startedAt, { tier: 'XL', startedAt }]);
  // The part of the queue the job counted the cell into is kept beside its place.
  assert.deepEqual(adjusted.standing, {
    M: { state: 'share', since: '2026-12-02T00:00:00.000Z', queue: 4, part: 'below', passes: 19, samples: 21, effectivePasses: 18.2, effectiveSamples: 20.1, open: 1, bar: { passes: 250, samples: 300 } },
  });
  assert.deepEqual([benched.benchedAt, benched.trial], [benchedAt, null]);
  assert.deepEqual(benched.standing, {
    S: { state: 'worse', since: '2026-12-03T04:00:00.000Z', queue: null, passes: 6, samples: 21, effectivePasses: 0, effectiveSamples: 0, open: 0, unreached: true },
  });
});
