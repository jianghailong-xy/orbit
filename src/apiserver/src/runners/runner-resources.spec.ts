import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resourceSampleOf, runnerResourcesAnswerOf, sanitizeRunnerResources } from './runner-resources';

test('a reading keeps finite non-negative figures only, bytes whole and CPU at most 100', () => {
  assert.equal(sanitizeRunnerResources(null), null);
  assert.equal(sanitizeRunnerResources([1]), null);
  assert.deepEqual(
    sanitizeRunnerResources({
      cpuPercent: 140, cpuCores: 8.5, load1: -1, memTotalBytes: 32e9 + 0.5, memAvailableBytes: 'x', diskTotalBytes: 100,
      diskFreeBytes: 200, ioPressureSomeAvg60: 112.5, ioPressureFullAvg60: -4, extra: 1,
    }),
    { cpuPercent: 100, cpuCores: 8, memTotalBytes: 32e9, diskTotalBytes: 100, ioPressureSomeAvg60: 100 },
    'free above total is no figure; PSI percentages clamp to 100 and drop negatives',
  );
  assert.deepEqual(
    sanitizeRunnerResources({ ioPressureSomeAvg60: 27.16, ioPressureFullAvg60: 22.49 }),
    { ioPressureSomeAvg60: 27.16, ioPressureFullAvg60: 22.49 },
  );
  assert.deepEqual(
    sanitizeRunnerResources({ ioPressureSomeAvg60: 'bad', ioPressureFullAvg60: Number.NaN }),
    {},
  );
});

test('sanitizeRunnerResources keeps I/O pressure avg60, clamps above 100 to 100, and drops negative or invalid values', () => {
  assert.deepEqual(
    sanitizeRunnerResources({ ioPressureSomeAvg60: 27.16, ioPressureFullAvg60: 22.49 }),
    { ioPressureSomeAvg60: 27.16, ioPressureFullAvg60: 22.49 },
  );
  assert.deepEqual(
    sanitizeRunnerResources({ ioPressureSomeAvg60: 145, ioPressureFullAvg60: 101.2 }),
    { ioPressureSomeAvg60: 100, ioPressureFullAvg60: 100 },
  );
  assert.deepEqual(
    sanitizeRunnerResources({
      ioPressureSomeAvg60: -0.01,
      ioPressureFullAvg60: Number.POSITIVE_INFINITY,
    }),
    {},
  );
  assert.deepEqual(
    sanitizeRunnerResources({ ioPressureSomeAvg60: '70', ioPressureFullAvg60: null }),
    {},
  );
  assert.deepEqual(sanitizeRunnerResources({ cpuCores: 4 }), { cpuCores: 4 });
});

test('a sample is the share in use of each, a figure missing a null', () => {
  assert.deepEqual(resourceSampleOf({ cpuPercent: 38.04, memTotalBytes: 32, memAvailableBytes: 8, diskTotalBytes: 926, diskFreeBytes: 198 }), [
    38, 75, 78.6,
  ]);
  assert.deepEqual(resourceSampleOf({ memTotalBytes: 32 }), [null, null, null]);
});

test('the stored column reads back as the page’s answer, and anything else as nothing kept', () => {
  assert.deepEqual(runnerResourcesAnswerOf(null), { at: null, latest: null, samples: [] });
  assert.deepEqual(runnerResourcesAnswerOf({ latest: {} }), { at: null, latest: null, samples: [] });
  const at = Date.parse('2026-11-14T10:00:00.000Z');
  assert.deepEqual(
    runnerResourcesAnswerOf({
      at,
      latest: { cpuPercent: 12, ioPressureSomeAvg60: 27.16, ioPressureFullAvg60: 22.49 },
      samples: [[at - 30_000, 10, null, 50], ['bad'], [at, 12, 40, 50]],
    }),
    {
      at: '2026-11-14T10:00:00.000Z',
      latest: { cpuPercent: 12, ioPressureSomeAvg60: 27.16, ioPressureFullAvg60: 22.49 },
      samples: [
        { at: '2026-11-14T09:59:30.000Z', cpu: 10, mem: null, disk: 50 },
        { at: '2026-11-14T10:00:00.000Z', cpu: 12, mem: 40, disk: 50 },
      ],
    },
  );
});
