import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  SETTING_DEFAULTS,
  SETTING_TIERS,
} from '@orbit/shared';

import { mergePreferences } from '../users/preferences-merge';
import { coordinatorLivenessWindowSecondsOf } from './coordinator-health';

test('account-level coordinator liveness window parses valid values and falls back to 2 hours', () => {
  assert.equal(DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS, 7_200);
  assert.equal(SETTING_TIERS.coordinatorLivenessWindowSeconds, 1);
  assert.equal(SETTING_DEFAULTS.coordinatorLivenessWindowSeconds, 7_200);

  assert.equal(coordinatorLivenessWindowSecondsOf(null), 7_200);
  assert.equal(coordinatorLivenessWindowSecondsOf({}), 7_200);
  assert.equal(coordinatorLivenessWindowSecondsOf({ coordinatorLivenessWindowSeconds: 600 }), 600);
  assert.equal(
    coordinatorLivenessWindowSecondsOf({ coordinatorLivenessWindowSeconds: MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS }),
    MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  );
  assert.equal(
    coordinatorLivenessWindowSecondsOf({ coordinatorLivenessWindowSeconds: MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS }),
    MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  );

  for (const invalid of [0, -1, 299, 604_801, 600.5, '600', null, true, {}]) {
    assert.equal(
      coordinatorLivenessWindowSecondsOf({ coordinatorLivenessWindowSeconds: invalid }),
      7_200,
      `invalid value ${JSON.stringify(invalid)} falls back to 2h`,
    );
  }

  const saved = mergePreferences({}, { coordinatorLivenessWindowSeconds: 900 });
  assert.deepEqual(saved.merged, { coordinatorLivenessWindowSeconds: 900 });
  assert.deepEqual(saved.written, ['coordinatorLivenessWindowSeconds']);

  const reset = mergePreferences(saved.merged, { coordinatorLivenessWindowSeconds: null });
  assert.equal('coordinatorLivenessWindowSeconds' in reset.merged, false);
  assert.deepEqual(reset.written, ['coordinatorLivenessWindowSeconds']);
});
