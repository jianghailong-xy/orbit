import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { type ControlEvent, ControlEventType, RunEventType } from '@orbit/shared';
import type { WorkSeen } from '../auth/work-visibility';
import {
  approvalIdOf,
  backgroundPayloadOf,
  controlTypeFor,
  errorPayloadOf,
  eventAsSeen,
  isUserScopedType,
} from './control-events';

test('controlTypeFor maps the forwarded subset', () => {
  assert.equal(controlTypeFor(RunEventType.STATUS), ControlEventType.SESSION_UPDATED);
  assert.equal(controlTypeFor(RunEventType.TURN_END), ControlEventType.SESSION_UPDATED);
  assert.equal(controlTypeFor(RunEventType.ERROR), ControlEventType.SESSION_ERROR);
  assert.equal(controlTypeFor(RunEventType.APPROVAL_REQUEST), ControlEventType.APPROVAL_REQUESTED);
  assert.equal(controlTypeFor(RunEventType.APPROVAL_RESOLVED), ControlEventType.APPROVAL_RESOLVED);
  assert.equal(controlTypeFor(RunEventType.BACKGROUND_TASK), ControlEventType.BACKGROUND_TASK);
});

test('controlTypeFor maps the synthesized lifecycle signals', () => {
  assert.equal(controlTypeFor(RunEventType.SESSION_CREATED), ControlEventType.SESSION_CREATED);
  assert.equal(controlTypeFor(RunEventType.SESSION_ENDED), ControlEventType.SESSION_ENDED);
  assert.equal(controlTypeFor(RunEventType.TASK_CHANGED), ControlEventType.TASK_CHANGED);
  assert.equal(controlTypeFor(RunEventType.AGENT_CHANGED), ControlEventType.AGENT_CHANGED);
  assert.equal(controlTypeFor(RunEventType.SESSION_UPDATED), ControlEventType.SESSION_UPDATED);
  assert.equal(controlTypeFor(RunEventType.TASK_LIST_CHANGED), ControlEventType.TASK_LIST_CHANGED);
  assert.equal(controlTypeFor(RunEventType.TAG_CHANGED), ControlEventType.TAG_CHANGED);
  assert.equal(controlTypeFor(RunEventType.FOLDER_CHANGED), ControlEventType.FOLDER_CHANGED);
  assert.equal(controlTypeFor(RunEventType.PROVIDER_CHANGED), ControlEventType.PROVIDER_CHANGED);
  assert.equal(
    controlTypeFor(RunEventType.PROJECT_CRITERIA_DECISIONS_CHANGED),
    ControlEventType.PROJECT_CRITERIA_DECISIONS_CHANGED,
  );
  assert.equal(controlTypeFor(RunEventType.PROJECT_CHANGED), ControlEventType.PROJECT_CHANGED);
  assert.equal(controlTypeFor(RunEventType.WATCH_CHANGED), ControlEventType.WATCH_CHANGED);
  assert.equal(controlTypeFor(RunEventType.WIKI_CHANGED), ControlEventType.WIKI_CHANGED);
  assert.equal(controlTypeFor(RunEventType.TRANSLATION_STATUS_CHANGED), ControlEventType.TRANSLATION_STATUS_CHANGED);
  assert.equal(controlTypeFor(RunEventType.DRIVE_CHANGED), ControlEventType.DRIVE_CHANGED);
  assert.equal(controlTypeFor(RunEventType.PREFERENCES_CHANGED), ControlEventType.PREFERENCES_CHANGED);
  assert.equal(controlTypeFor(RunEventType.FEEDBACK_UPDATES_CHANGED), ControlEventType.FEEDBACK_UPDATES_CHANGED);
});

test('only the owner-library events are user-scoped', () => {
  for (const t of [
    ControlEventType.TASK_LIST_CHANGED,
    ControlEventType.TAG_CHANGED,
    // A folder belongs to the owner's workspace, not to any one session filed in it.
    ControlEventType.FOLDER_CHANGED,
    ControlEventType.PROVIDER_CHANGED,
    ControlEventType.PROJECT_CRITERIA_DECISIONS_CHANGED,
    // Pausing or resuming a project is the owner's, from no session at all.
    ControlEventType.PROJECT_CHANGED,
    // A watch belongs to its owner, and the workers that announce most of them run on a replica
    // with no client attached: routing it by owner is what gets it onto the NOTIFY bridge at all.
    ControlEventType.WATCH_CHANGED,
    // A wiki space belongs to the account, not to the session that proposed into it — and the
    // owner's own writes in Review arrive from no session at all — so it rides the owner key too.
    ControlEventType.WIKI_CHANGED,
    // The translator's breaker is the server's, the same for every account: it rides the every-user key.
    ControlEventType.TRANSLATION_STATUS_CHANGED,
    // The drive belongs to the account; its writes come from the owner, a runner or the mount, not from a session.
    ControlEventType.DRIVE_CHANGED,
    // Account preference changes (e.g. uiLanguage, theme) belong to the owner and sync across tabs/devices.
    ControlEventType.PREFERENCES_CHANGED,
    // A report's updates are its sender's, whoever wrote them.
    ControlEventType.FEEDBACK_UPDATES_CHANGED,
  ]) {
    assert.equal(isUserScopedType(t), true, `${t} should be user-scoped`);
  }
  for (const t of [
    ControlEventType.SESSION_UPDATED,
    ControlEventType.TASK_CHANGED,
    ControlEventType.AGENT_CHANGED,
    ControlEventType.APPROVAL_REQUESTED,
  ]) {
    assert.equal(isUserScopedType(t), false, `${t} is session-scoped`);
  }
});

test('controlTypeFor drops transcript/data-plane events', () => {
  for (const t of [
    RunEventType.TEXT_DELTA,
    RunEventType.THINKING_DELTA,
    RunEventType.ASSISTANT,
    RunEventType.TOOL_USE,
    RunEventType.TOOL_OUTPUT,
    RunEventType.TOOL_RESULT,
    RunEventType.SYSTEM,
    RunEventType.USER,
    RunEventType.RESULT,
    RunEventType.BACKGROUND_OUTPUT,
  ]) {
    assert.equal(controlTypeFor(t), null, `${t} should be dropped`);
  }
});

/** A queued turn has no transcript event until the runner leases it, so this nudge is the only
 *  thing that tells the owner's other clients a message was sent (or withdrawn) at all. It maps to
 *  a plain session update: the row's status and preview line are what changed. */
test('controlTypeFor forwards a queued-turn change as a session update', () => {
  assert.equal(
    controlTypeFor(RunEventType.QUEUED_TURNS_CHANGED),
    ControlEventType.SESSION_UPDATED,
  );
});

test('errorPayloadOf extracts message and defaults recoverable to false', () => {
  assert.deepEqual(errorPayloadOf({ message: 'boom' }), { message: 'boom', recoverable: false });
  assert.deepEqual(errorPayloadOf({ error: 'API Error: x', recoverable: true }), {
    message: 'API Error: x',
    recoverable: true,
  });
  assert.equal(errorPayloadOf({}).message, 'run error');
});

test('backgroundPayloadOf names the process from command and includes a numeric exit code', () => {
  assert.deepEqual(backgroundPayloadOf({ command: 'npm test', status: 'completed', exitCode: 0 }), {
    name: 'npm test',
    status: 'completed',
    exitCode: 0,
  });
  // No exit code → key omitted (not undefined).
  const noExit = backgroundPayloadOf({ command: 'sleep 1', status: 'killed' });
  assert.deepEqual(noExit, { name: 'sleep 1', status: 'killed' });
  assert.equal('exitCode' in noExit, false);
});

test('backgroundPayloadOf carries the process id and a runner-hosted job\'s kind', () => {
  assert.deepEqual(
    backgroundPayloadOf({ toolUseId: 'bgj_1', kind: 'service', command: 'npm run dev', status: 'running', idleMs: 5 }),
    { name: 'npm run dev', status: 'running', toolUseId: 'bgj_1', kind: 'service' },
  );
  // An engine's own shell states no kind, and an empty id is no id.
  assert.deepEqual(backgroundPayloadOf({ toolUseId: '', status: 'completed' }), { name: 'background task', status: 'completed' });
});

test('approvalIdOf reads payload.id', () => {
  assert.equal(approvalIdOf({ id: 'ap1', toolName: 'Bash' }), 'ap1');
  assert.equal(approvalIdOf({ approvalId: 'ap2' }), 'ap2');
  assert.equal(approvalIdOf({}), '');
});

test('a member of a team is sent what is about work they see, and nothing of what they do not', () => {
  const [mine, theirs, mySession, theirSession] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const work = new Map<string, WorkSeen>([
    [mine, { kind: 'task', visible: true }], [theirs, { kind: 'task', visible: false }],
    [mySession, { kind: 'session', visible: true }], [theirSession, { kind: 'session', visible: false }],
  ]);
  const sent = (type: ControlEventType, sessionId: string, data: Record<string, unknown>) =>
    eventAsSeen({ type, sessionId, agentId: null, ts: 't', data } as ControlEvent, work);

  assert.equal(sent(ControlEventType.SESSION_UPDATED, theirSession, { id: theirSession, title: 'theirs' }), null);
  assert.equal(sent(ControlEventType.APPROVAL_REQUESTED, theirSession, { toolName: 'Bash' }), null);
  assert.equal(sent(ControlEventType.SESSION_ERROR, randomUUID(), { message: 'x' }), null, 'one whose session is not found');
  assert.equal(sent(ControlEventType.PROJECT_CHANGED, '', { id: theirs }), null);
  const updated = sent(ControlEventType.SESSION_UPDATED, mySession, {
    id: mySession, title: 'mine', taskId: mine, awaitingReplyFrom: [{ sessionId: theirSession, title: 'theirs' }], lastUserFromId: theirSession, lastUserFromTitle: 'theirs',
    createdTasksActive: { running: 2, queued: 0 },
  });
  assert.deepEqual(updated?.data, { id: mySession, title: 'mine', taskId: mine, awaitingReplyFrom: [], lastUserFromId: theirSession, lastUserFromTitle: null });

  // A task's change is told by whichever session made it, and names the tasks its reader sees.
  const changed = (taskIds: string[], more: Record<string, unknown> = {}) =>
    sent(ControlEventType.TASK_CHANGED, theirSession, { taskIds, creatorSessionIds: [theirSession], resync: false, ...more });
  assert.equal(changed([theirs]), null);
  assert.deepEqual(changed([mine, theirs], { taskId: theirs }), {
    type: ControlEventType.TASK_CHANGED, sessionId: '', agentId: null, ts: 't', data: { taskIds: [mine], creatorSessionIds: [], resync: false },
  });
  assert.deepEqual(changed([], { resync: true })?.data, { taskIds: [], creatorSessionIds: [], resync: true });
  assert.equal(sent(ControlEventType.SCHEDULE_CARDS_CHANGED, '', { cardSessionIds: [theirSession], resync: false }), null);
  assert.deepEqual(sent(ControlEventType.TAG_CHANGED, '', { id: 'a tag' })?.data, { id: 'a tag' });
});
