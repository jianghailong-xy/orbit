/**
 * When a run Pod that ended by itself stopped holding its compute (podEndedAt, sandbox-lifecycle.ts): its run is billed
 * to that moment, not to the moment a step saw it (docs/sandbox-design.md §9). A time Kubernetes does not give, or one
 * outside the run, is the moment it was seen. A Pod whose node stopped reporting ended when its node was marked
 * unreachable (nodeLostAt).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Pod } from './kube-client';
import { nodeLostAt, podEndedAt } from './sandbox-lifecycle';

const started = new Date('2026-12-05T08:00:00.000Z');
const seen = new Date('2026-12-05T09:00:00.000Z');
const ended = (phase: 'Failed' | 'Succeeded', ...finishedAt: Array<string | undefined>): Pod =>
  ({
    metadata: { name: 'run' },
    spec: {},
    status: { phase, containerStatuses: finishedAt.map((at, i) => ({ name: `c${i}`, state: { terminated: { exitCode: 137, ...(at ? { finishedAt: at } : {}) } } })) },
  }) as unknown as Pod;

test('a Pod that ended: the last of its containers to end', () => {
  assert.equal(podEndedAt(ended('Failed', '2026-12-05T08:20:00Z'), started, seen).toISOString(), '2026-12-05T08:20:00.000Z');
  assert.equal(podEndedAt(ended('Failed', '2026-12-05T08:20:00Z', '2026-12-05T08:21:30Z'), started, seen).toISOString(), '2026-12-05T08:21:30.000Z');
  assert.equal(podEndedAt(ended('Succeeded', '2026-12-05T08:40:00Z'), started, seen).toISOString(), '2026-12-05T08:40:00.000Z');
});

test('a Pod being deleted under it: when its deletion takes effect, once that has passed', () => {
  const deleting = (at: string) => ({ metadata: { name: 'run', deletionTimestamp: at }, spec: {}, status: { phase: 'Running' } }) as unknown as Pod;
  assert.equal(podEndedAt(deleting('2026-12-05T08:30:00Z'), started, seen).toISOString(), '2026-12-05T08:30:00.000Z');
  assert.equal(podEndedAt(deleting('2026-12-05T09:00:20Z'), started, seen), seen, 'still in its grace: it holds its compute until seen');
});

test('no time, or one outside the run, is the moment it was seen', () => {
  assert.equal(podEndedAt(ended('Failed', undefined), started, seen), seen);
  assert.equal(podEndedAt(ended('Failed', '2026-12-05T08:20:00Z', undefined), started, seen), seen, 'one container with no end');
  assert.equal(podEndedAt(ended('Failed'), started, seen), seen, 'no container statuses');
  assert.equal(podEndedAt(ended('Failed', 'not a time'), started, seen), seen);
  assert.equal(podEndedAt(ended('Failed', '2026-12-05T07:59:59Z'), started, seen), seen, 'before the run: a skewed clock');
  assert.equal(podEndedAt(ended('Failed', '2026-12-05T09:00:01Z'), started, seen), seen, 'after it was seen');
  assert.equal(podEndedAt({ metadata: { name: 'run' }, spec: {}, status: { phase: 'Running' } } as unknown as Pod, started, seen), seen);
});

const conditioned = (ready: string, containersReady: string, at = '2026-12-05T08:10:00Z'): Pod =>
  ({
    metadata: { name: 'run' },
    spec: {},
    status: { phase: 'Running', conditions: [{ type: 'ContainersReady', status: containersReady }, { type: 'Ready', status: ready, lastTransitionTime: at }] },
  }) as unknown as Pod;

test('a node that stopped reporting: Ready False with ContainersReady True, from when it was marked', () => {
  assert.equal(nodeLostAt(conditioned('False', 'True'))?.toISOString(), '2026-12-05T08:10:00.000Z');
  assert.equal(nodeLostAt(conditioned('False', 'False')), null, 'the kubelet took a container down: it sets both');
  assert.equal(nodeLostAt(conditioned('True', 'True')), null);
  assert.equal(nodeLostAt(conditioned('False', 'True', 'not a time')), null);
  assert.equal(nodeLostAt({ metadata: { name: 'run' }, spec: {}, status: { phase: 'Running' } } as unknown as Pod), null, 'no conditions');
  assert.equal(podEndedAt(conditioned('False', 'True'), started, seen).toISOString(), '2026-12-05T08:10:00.000Z');
});

test('of several ends, the earliest', () => {
  const evicted = conditioned('False', 'True');
  evicted.metadata.deletionTimestamp = '2026-12-05T08:15:30Z';
  assert.equal(podEndedAt(evicted, started, seen).toISOString(), '2026-12-05T08:10:00.000Z', 'marked unreachable before its eviction');
});
