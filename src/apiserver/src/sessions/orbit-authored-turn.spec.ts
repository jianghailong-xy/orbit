import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { coordinatorDeliveryTurnId } from '../projects/coordinator-delivery.service';
import { criteriaDecisionReplyTurnId } from '../projects/criteria-decision-reply';
import { derivedUuid, isDerivedUuid } from '../projects/project-dispatch-identity';
import { openItemTurnId, ownerAnswerTurnId } from '../projects/project-open-item';
import { projectStartedTurnId } from '../projects/project-started';
import { BACKGROUND_WAKE_TURN_PREFIX } from '../runner-api/background-job-wake';
import { ownerSendBackClientTurnId } from '../tasks/task-owner-confirmation';
import { TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } from '../tasks/executable-acceptance-round';
import { acceptanceFailureTurnId, runFailureTurnId } from '../tasks/task-failure-to-creator';
import { taskRunResumeTurnId } from '../tasks/task-run-identity';
import { manualRetryTurnKey } from './auto-retry.service';
import { isOrbitAuthoredTurn, isOrbitAuthoredTurnOf } from './orbit-authored-turn';
import { SessionsService } from './sessions.service';
import { AUTO_RETRY_ORBIT_TURN_KEY_PREFIX, AUTO_RETRY_TURN_KEY_PREFIX, WATCH_TURN_KEY_PREFIX } from './watch-turn-key';

/**
 * Which queued turns a client may hand back to the composer is decided here, by the key a turn was
 * filed under. Each key below is built by the function its writer builds it with, so a writer that
 * moves to another namespace turns this red instead of putting its words in somebody's composer.
 */

const ID = '44444444-4444-4444-8444-444444444444';
const SESSION = '11111111-1111-4111-8111-111111111111';

test('every turn the control plane files on its own account is recognised', () => {
  const written: Array<[string, string]> = [
    ['a watch wake', `${WATCH_TURN_KEY_PREFIX}${ID}:1`],
    ['a background job wake', `${BACKGROUND_WAKE_TURN_PREFIX}bgj_10bca948d369:exit`],
    ['a due wakeup', `${BACKGROUND_WAKE_TURN_PREFIX}wakeup:${ID}`],
    ['an exception item delivery', openItemTurnId(ID, new Date('2026-09-25T03:30:26.000Z'))],
    ["the owner's answer, as the coordinator is told it", ownerAnswerTurnId(ID, SESSION)],
    ['a project start', projectStartedTurnId(ID, { by: 'CONFIRMATION', confirmationId: ID, criteriaCount: 1, at: new Date() })],
    ["a task run's brief", taskRunResumeTurnId('press-1', SESSION)],
    ['an acceptance round', `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${ID}:0`],
    ['a standalone task acceptance failure', acceptanceFailureTurnId(ID)],
    ['a standalone task run failure', runFailureTurnId(SESSION)],
    ["a coordinator's wake delivery", coordinatorDeliveryTurnId('wake-key-1')],
    ["a criteria decision's reply", criteriaDecisionReplyTurnId(ID)],
    // The keys sandbox-sweep.ts and the owner-request delivery write (watch-delivery.service.ts).
    ["a sandbox's lifecycle", `sandbox:${ID}:running:1764947793000`],
    ["an owner request's end", `owner-request:${ID}:resolved`],
  ];
  for (const [what, key] of written) assert.equal(isOrbitAuthoredTurn(key), true, what);
});

test('a key somebody chose is theirs, whoever chose it', () => {
  const sent: Array<[string, string | null | undefined]> = [
    ['the browser', randomUUID()],
    ['the iOS and macOS apps', randomUUID().toUpperCase()],
    ['an agent', 'coord-e-seq208-status'],
    // The owner's own words, typed into the composer that a confirmation armed.
    ['a confirmation sent back', ownerSendBackClientTurnId(ID)],
    // A server turn id, which is UUIDv7: an agent repeating one it read is still an agent.
    ['a turn id repeated as a key', '01a0d6a9-d763-70e1-b4cf-8793e971b511'],
    ['a key that only contains a prefix', `x${WATCH_TURN_KEY_PREFIX}${ID}:1`],
    ['no key', null],
    ['an empty key', ''],
  ];
  for (const [who, key] of sent) assert.equal(isOrbitAuthoredTurn(key), false, who);
});

test('the derived-id shape is the one derivedUuid writes, and only that', () => {
  for (let i = 0; i < 200; i++) assert.equal(isDerivedUuid(derivedUuid(`name-${i}`)), true);
  for (let i = 0; i < 200; i++) assert.equal(isDerivedUuid(randomUUID()), false);
  assert.equal(isDerivedUuid(derivedUuid('name').toUpperCase()), false, 'derivedUuid never writes uppercase');
});

test('a re-send is Orbit’s where the message it re-sends was, and the owner’s otherwise', () => {
  // The sweep's key and the failure card's Retry's, for a message Orbit wrote and for one the owner did.
  assert.equal(isOrbitAuthoredTurn(`${AUTO_RETRY_ORBIT_TURN_KEY_PREFIX}${ID}`), true, 'the sweep, Orbit’s words');
  assert.equal(isOrbitAuthoredTurn(manualRetryTurnKey({ turnId: ID, content: 'x', orbit: true })), true, 'Retry, Orbit’s words');
  assert.equal(isOrbitAuthoredTurn(`${AUTO_RETRY_TURN_KEY_PREFIX}${ID}`), false, 'the sweep, the owner’s words');
  assert.equal(isOrbitAuthoredTurn(manualRetryTurnKey({ turnId: ID, content: 'x' })), false, 'Retry, the owner’s words');
  // Both presses over one failure derive one key, Orbit's or not.
  assert.equal(
    manualRetryTurnKey({ turnId: ID, content: 'x', orbit: true }),
    manualRetryTurnKey({ turnId: ID, content: 'y', orbit: true }),
  );
});

test('a session’s opening is Orbit’s only when the platform wrote its prompt', () => {
  const opening = SessionsService.initialTurnClientId(SESSION);
  assert.equal(isOrbitAuthoredTurnOf({ id: SESSION, promptByOrbit: true }, opening), true, 'the platform’s opening');
  assert.equal(isOrbitAuthoredTurnOf({ id: SESSION, promptByOrbit: false }, opening), false, 'a person’s opening');
  // Only its own opening: another session's key, or a later message of its own, is not made Orbit's.
  assert.equal(isOrbitAuthoredTurnOf({ id: SESSION, promptByOrbit: true }, SessionsService.initialTurnClientId(ID)), false);
  assert.equal(isOrbitAuthoredTurnOf({ id: SESSION, promptByOrbit: true }, randomUUID()), false);
  // The rest of the rule is unchanged by the column.
  assert.equal(isOrbitAuthoredTurnOf({ id: SESSION, promptByOrbit: false }, `${WATCH_TURN_KEY_PREFIX}${ID}:1`), true);
});
