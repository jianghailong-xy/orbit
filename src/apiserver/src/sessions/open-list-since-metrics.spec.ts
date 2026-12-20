import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenListDeltaStore } from './open-list-delta';
import {
  OPEN_LIST_SINCE_OUTCOMES,
  countOpenListSince,
  renderOpenListSinceMetrics,
  resetOpenListSinceMetrics,
} from './open-list-since-metrics';

const OWNER = 'owner-1';
const SCOPE = '[null,null,null,null]';

test('miss says why a since= read would be the whole list, and nothing when the cursor is held', () => {
  const clock = { now: 0 };
  const store = new OpenListDeltaStore({ ttlMs: 1_000, now: () => clock.now });
  const { cursor } = store.answer(OWNER, SCOPE, [{ id: 'a' }], '');
  assert.equal(store.miss(OWNER, SCOPE, ''), 'full_no_cursor');
  assert.equal(store.miss(OWNER, SCOPE, cursor), undefined);
  assert.equal(store.miss(OWNER, SCOPE, 'not-a-cursor'), 'full');
  assert.equal(store.miss('owner-2', SCOPE, cursor), 'full');
  assert.equal(store.miss(OWNER, '["other"]', cursor), 'full_other_scope');
  clock.now = 1_001;
  assert.equal(store.miss(OWNER, SCOPE, cursor), 'full_expired');
});

test('every outcome renders from the start, and a count moves its own series alone', () => {
  resetOpenListSinceMetrics();
  countOpenListSince('delta');
  countOpenListSince('delta');
  countOpenListSince('full');
  const body = renderOpenListSinceMetrics();
  assert.match(body, /^# TYPE orbit_open_list_since_total counter$/m);
  const series = body.split('\n').filter((line) => line.startsWith('orbit_open_list_since_total{'));
  assert.deepEqual(series, OPEN_LIST_SINCE_OUTCOMES.map((outcome) =>
    `orbit_open_list_since_total{outcome="${outcome}"} ${outcome === 'delta' ? 2 : outcome === 'full' ? 1 : 0}`));
  resetOpenListSinceMetrics();
});
