import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { uuidToBase62 } from '@orbit/shared';

import { idOf, idsIn, isHiddenRow, without } from './work-redaction';

const [hiddenTask, hiddenSession, seen] = [randomUUID(), randomUUID(), randomUUID()];
const hidden = new Set([hiddenTask, hiddenSession]);

test('an id is read in either spelling, and nothing else is one', () => {
  assert.equal(idOf(seen), seen);
  assert.equal(idOf(uuidToBase62(seen)), seen);
  for (const other of ['', 'title', 'a sentence', 'refs/heads/main', `${seen}/x`, 'x'.repeat(23), 7, null, undefined]) assert.equal(idOf(other), undefined);
});

test('ids are found at any depth, as values and as keys; a tool input and a transcript are read only in a request', () => {
  const body = { a: [{ b: seen }], [hiddenTask]: 1, input: { path: hiddenSession }, at: new Date() };
  assert.deepEqual(idsIn(body).sort(), [seen, hiddenTask].sort());
  assert.deepEqual(idsIn(body, { whole: true }).sort(), [seen, hiddenTask, hiddenSession].sort());
  assert.deepEqual(idsIn({ projectIds: `${seen}, ${uuidToBase62(hiddenTask)}` }, { lists: true }).sort(), [seen, hiddenTask].sort());
  assert.deepEqual(idsIn({ projectIds: `${seen}, ${hiddenTask}` }), []);
});

test('a row is hidden work by its own id, or as a titled link to nothing but hidden work', () => {
  assert.ok(isHiddenRow({ id: hiddenTask }, hidden));
  assert.ok(isHiddenRow({ sessionId: hiddenSession, title: 'what they are doing' }, hidden));
  assert.ok(!isHiddenRow({ id: seen, sessionId: hiddenSession, title: 'mine' }, hidden));
  assert.ok(!isHiddenRow({ sessionId: hiddenSession, taskId: seen, title: 'mine' }, hidden));
  assert.ok(!isHiddenRow({ sessionId: hiddenSession, kind: 'AGENT' }, hidden), 'a file it wrote stays');
  assert.ok(isHiddenRow({ id: randomUUID(), fromProjectId: hiddenTask, toProjectId: seen, title: 'Move theirs here' }, hidden), 'a move is under both ends');
  assert.ok(isHiddenRow({ id: randomUUID(), fromProjectId: seen, toProjectId: hiddenTask, title: 'Move mine there' }, hidden));
  assert.ok(!isHiddenRow({ id: randomUUID(), fromProjectId: seen, toProjectId: null, title: 'Move mine out' }, hidden));
});

test('hidden work leaves every list, field and title of an answer, and what is seen is left as it was', () => {
  const at = new Date();
  assert.deepEqual(
    without({
      id: seen,
      at,
      parentSessionId: hiddenSession,
      parentSessionTitle: 'theirs',
      holderSessionId: uuidToBase62(hiddenSession),
      holderTitle: 'theirs',
      dependsOnTaskId: seen,
      dependsOnTitle: 'mine',
      taskId: seen,
      taskTitle: 'mine',
      dependsOn: [{ id: hiddenTask, title: 'theirs' }, { id: seen, title: 'mine' }],
      ids: [hiddenTask, seen],
      latest: { sessionId: hiddenSession, title: 'theirs' },
      writer: { kind: 'AGENT', sessionId: hiddenSession, sessionTitle: 'theirs' },
      counts: { [hiddenTask]: 1, [seen]: 2 },
      input: { taskId: hiddenTask, taskTitle: 'said in the conversation' },
      supersededBy: { by: { id: hiddenTask, title: 'theirs' } },
      edges: [{ id: seen, dependsOnTask: { id: hiddenTask, title: 'theirs' } }, { id: seen, dependsOnTask: { id: seen, title: 'mine' } }],
      comments: [{ id: seen, body: 'said', session: { id: hiddenSession, title: 'theirs' } }],
    }, hidden),
    {
      id: seen,
      at,
      parentSessionId: hiddenSession,
      parentSessionTitle: null,
      holderSessionId: uuidToBase62(hiddenSession),
      holderTitle: null,
      dependsOnTaskId: seen,
      dependsOnTitle: 'mine',
      taskId: seen,
      taskTitle: 'mine',
      dependsOn: [{ id: seen, title: 'mine' }],
      ids: [seen],
      latest: null,
      writer: { kind: 'AGENT', sessionId: hiddenSession, sessionTitle: null },
      counts: { [seen]: 2 },
      input: { taskId: hiddenTask, taskTitle: 'said in the conversation' },
      supersededBy: { by: null },
      edges: [{ id: seen, dependsOnTask: { id: seen, title: 'mine' } }],
      comments: [{ id: seen, body: 'said', session: null }],
    },
  );
});
