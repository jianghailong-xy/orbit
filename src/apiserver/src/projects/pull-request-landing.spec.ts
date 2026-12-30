import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { PUSH_AS_ME_UNAVAILABLE_PREFIX, isLandingTargetPushKind, isOrbitPushAsMeUnavailable } from './pull-request-landing';

test('a landing that pushes its target is a task\'s, a promotion\'s or a candidate\'s, and nothing else', () => {
  for (const kind of ['LAND_TASK', 'LAND_PROMOTION', 'LAND_CANDIDATE']) assert.equal(isLandingTargetPushKind(kind), true, kind);
  for (const kind of ['STAGE_TASK', 'CHECK_PROMOTION', 'PREPARE_CANDIDATE', 'LANDING_STEP_SHELL', 'OBSERVE_LANDING', 'MAIN_SYNC']) {
    assert.equal(isLandingTargetPushKind(kind), false, kind);
  }
});

test('Orbit\'s own refusal is told from GitHub\'s by the words the runner writes', () => {
  assert.equal(isOrbitPushAsMeUnavailable(`${PUSH_AS_ME_UNAVAILABLE_PREFIX}not connected`), true);
  assert.equal(isOrbitPushAsMeUnavailable('GH006: Protected branch update failed for refs/heads/main.'), false);
  const go = readFileSync(resolve(__dirname, '../../../runner-go/push_as_me.go'), 'utf8');
  assert.equal(go.match(/pushAsMeUnavailablePrefix\s*=\s*("[^"]*")/)?.[1], JSON.stringify(PUSH_AS_ME_UNAVAILABLE_PREFIX));
});
