import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  OPEN_ITEM_DOOR_TABLE,
  doorsForOpenItem,
  type OpenItemDoorCell,
} from './open-item-doors';
import {
  openItemRequiredAction,
  ownerItemNeed,
  primaryAction,
  readCoordinatorReach,
} from './project-open-item';

/**
 * The sentence and its lead are a projection of the capability table, not a second table.  Keep
 * one representative row for every registered cell so adding a source/failure/assignee cell
 * cannot silently leave the card without words or a door.
 */
function rowFor(cell: OpenItemDoorCell) {
  const promotionSource = cell.sourceJob === 'CHECK_PROMOTION' || cell.sourceJob === 'LAND_PROMOTION';
  const taskKind = cell.todoType === 'TASK_FAILED'
    || cell.todoType.startsWith('INTEGRATION_')
    || cell.todoType === 'DELIVERY_REVIEW';
  return {
    kind: cell.todoType,
    assignee: cell.assignee,
    taskId: taskKind ? 'task-id' : null,
    promotionId: promotionSource || cell.todoType === 'PROMOTION_APPROVAL' ? 'promotion-id' : null,
    fuseEpisodeId: cell.todoType === 'FUSE_PAUSED' ? 'episode-id' : null,
    sourceJob: cell.sourceJob,
    failureClass: cell.failureClass,
    payload: {
      jobKind: cell.sourceJob,
      phase: cell.sourceJob === 'MAIN_SYNC' ? 'MAIN_SYNC' : undefined,
      failureClass: cell.failureClass,
    },
    state: 'OPEN',
  } as const;
}

test('every open-item door cell has a required sentence and a backed primary action', () => {
  assert.ok(OPEN_ITEM_DOOR_TABLE.length > 0);
  for (const cell of OPEN_ITEM_DOOR_TABLE) {
    const row = rowFor(cell);
    const sentence = openItemRequiredAction(row);
    assert.match(sentence, /\S+/, `empty requiredAction for ${cell.todoType}/${cell.sourceJob}/${cell.failureClass}/${cell.assignee}`);
    assert.match(sentence, /[.!?]$/, `requiredAction is not a sentence for ${cell.todoType}/${cell.sourceJob}/${cell.failureClass}/${cell.assignee}`);

    const action = primaryAction(row);
    const actionDoors = cell.doors.filter((door) => door.implemented && door.action !== undefined);
    if (action == null) {
      // START_REQUEST and DONE_REQUEST have dedicated request routes rather than an OpenItemAction
      // enum member; every other cell has a compact action.
      assert.equal(actionDoors.length, 0,
        `a cell with compact doors lost its primary action: ${JSON.stringify(cell)}`);
    } else {
      assert.ok(actionDoors.some((door) => door.action === action && door.holder === cell.assignee),
        `${action} is not a door held by ${cell.assignee}: ${JSON.stringify(cell)}`);
    }
  }
});

test('status and live repair change the required sentence without a second read', () => {
  const base = {
    kind: 'INTEGRATION_ERROR',
    assignee: 'COORDINATOR',
    taskId: 'task-id',
    promotionId: null,
    fuseEpisodeId: null,
    sourceJob: 'LAND_TASK',
    failureClass: 'ERROR',
  } as const;
  assert.match(openItemRequiredAction({ ...base, state: 'RESOLVED' }), /already settled/);
  assert.match(openItemRequiredAction({
    ...base,
    state: 'OPEN',
    handledBy: [{ taskId: 'fix', title: 'repair', state: 'IN_PROGRESS' }],
  }), /repair task is already handling/);
});

test('owner-item need uses the raw item kind, including escalated integration kinds', () => {
  assert.equal(ownerItemNeed('INTEGRATION_CHECK_FAILED'), 'Checks failed');
  assert.equal(ownerItemNeed('INTEGRATION_CONFLICT'), 'Merge conflict');
  assert.equal(ownerItemNeed('TASK_FAILED'), 'Task failed');
  assert.equal(ownerItemNeed('PROMOTION_APPROVAL'), 'Approve merge to main');
  assert.equal(ownerItemNeed('LANDING_LEASE_EXPIRED'), 'Runner stopped reporting');
});

/**
 * §4.6 X-E5's row, byte for byte: the contract spells its sentence, and its lead press is the
 * abandon door — the one door that changes anything while the runner is gone. The kind is not one
 * of the `INTEGRATION_*` family, so none of that family's sentence rules may claim it.
 */
test('X-E5’s lease item says the contract’s sentence and leads with ABANDON', () => {
  const cell = OPEN_ITEM_DOOR_TABLE.find((candidate) =>
    candidate.todoType === 'LANDING_LEASE_EXPIRED');
  assert.ok(cell, 'the door census lost X-E5’s cell');
  const row = rowFor(cell!);
  assert.equal(
    openItemRequiredAction(row),
    'The runner stopped reporting; abandon this landing, or wait for the runner to come back.',
  );
  assert.equal(primaryAction(row), 'ABANDON');
});

test('the primary action never escapes the resolved door list', () => {
  for (const cell of OPEN_ITEM_DOOR_TABLE) {
    const row = rowFor(cell);
    const action = primaryAction(row);
    if (!action) continue;
    assert.ok(doorsForOpenItem(row).some((door) => door.implemented && door.action === action));
  }
});

/**
 * The landing door is appended, not inserted: a row that names the landing session its failure came
 * from still leads with the press it always led with, and says the same next step. Both are
 * byte-for-byte what the card approved (G6's sibling rule for the card's own fields).
 */
test('a landing session on the row changes neither the primary action nor the required sentence', () => {
  const landingSessionId = '0198f0e2-1c4a-7b31-9a5e-0d2f3c4b5a74';
  for (const cell of OPEN_ITEM_DOOR_TABLE) {
    const row = rowFor(cell);
    const withSession = { ...row, payload: { ...row.payload, landingSessionId } };
    const where = `${cell.todoType}/${cell.sourceJob}/${cell.failureClass}/${cell.assignee}`;
    assert.equal(primaryAction(withSession), primaryAction(row),
      `${where}: the lead press moved when the landing session was named`);
    assert.equal(openItemRequiredAction(withSession), openItemRequiredAction(row),
      `${where}: the required sentence moved when the landing session was named`);
  }
});

test('readCoordinatorReach: the conversation and whether it can be sent a message, or nothing to send one to', async () => {
  const read = (reason: string | null, coordinatorSessionId: string | null) =>
    readCoordinatorReach({ receiveBlockedReasonFor: async () => reason }, 'owner', { coordinatorSessionId });
  assert.deepEqual(await read(null, 'coordinator'), { sessionId: 'coordinator', receiving: true });
  assert.deepEqual(await read('RUNNER_OFFLINE', 'coordinator'), { sessionId: 'coordinator', receiving: false });
  assert.equal(await read('SESSION_GONE', 'coordinator'), null);
  assert.equal(await read(null, null), null);
});
