import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quotaTiming } from './task-route-decision';

const NOW = new Date('2026-12-02T12:00:00Z');

test("quotaTiming reads Fable's weekly limit by its display name, and drops it once it has reset", () => {
  const fable = (resetsAt: string) => quotaTiming({
    sevenDay: { utilization: 40, resetsAt: '2026-12-05T00:00:00Z' },
    modelLimits: [{ model: 'Fable', utilization: 93, resetsAt, active: true }],
  }, NOW);
  assert.equal(fable('2026-12-04T00:00:00Z').fableUtilization, 93);
  assert.equal(fable('2026-12-01T00:00:00Z').fableUtilization, null, 'past its reset it has given its quota back');
  assert.equal(quotaTiming({ sevenDay: { utilization: 40 } }, NOW).fableUtilization, null, 'no limit reported');
  assert.equal(quotaTiming({
    modelLimits: [{ model: 'Fable', utilization: 99, resetsAt: '2026-12-04T00:00:00Z', active: false }],
  }, NOW).nearLimit, false, "Fable's own limit never moves the account's place");
});
