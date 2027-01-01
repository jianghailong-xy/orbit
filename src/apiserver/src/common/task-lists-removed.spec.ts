import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';

import express from 'express';

import { taskListsRemoved } from './task-lists-removed';

test('list routes and task writes that name a list are answered in front of the routes', async (t) => {
  const app = express();
  app.use(express.json());
  app.use(taskListsRemoved);
  app.use((_req, res) => { res.json('reached the route'); });
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
  };

  for (const door of ['', 'runner/']) {
    assert.deepEqual(await send('GET', `${door}task-lists`), { status: 200, body: [] });

    const gone: Array<[string, string, unknown?]> = [
      ['POST', 'task-lists', { title: 'A' }],
      ['GET', 'task-lists/abc?tasks=none'],
      ['PATCH', 'task-lists/abc', { paused: false }],
      ['DELETE', 'task-lists/abc'],
      ['POST', 'task-lists/abc/dag-apply', { ops: [] }],
      ['POST', 'tasks', { title: 'A', listId: 'abc' }],
      ['PATCH', 'tasks/xyz', { listId: 'abc' }],
      ['POST', 'tasks/batch-create', { tasks: [{ title: 'A' }, { title: 'B', listId: 'abc' }] }],
      ['POST', 'tasks/batch-pin', { listId: 'abc', model: 'm' }],
    ];
    for (const [method, path, body] of gone) {
      const reply = await send(method, door + path, body);
      assert.deepEqual([reply.status, reply.body.code], [410, 'TASK_LISTS_REMOVED'], `${method} ${door}${path}`);
      assert.match(reply.body.message, /projectId.*labels/);
    }

    const through: Array<[string, string, unknown?]> = [
      ['GET', 'tasks/page?listId=none'],
      ['GET', 'tasks?listId=abc'],
      ['POST', 'tasks', { title: 'A', projectId: 'abc' }],
      ['PATCH', 'tasks/xyz', { listId: null }],
      ['POST', 'tasks/batch-create', { tasks: [{ title: 'A' }] }],
      ['DELETE', 'tasks/xyz'],
      ['POST', 'projects', { listId: 'abc' }],
    ];
    for (const [method, path, body] of through) {
      assert.deepEqual(await send(method, door + path, body), { status: 200, body: 'reached the route' }, `${method} ${door}${path}`);
    }
  }
});

test('main.ts installs it after the body parser it reads', () => {
  const main = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
  assert.ok(main.indexOf('app.use(taskListsRemoved)') > main.indexOf('outsideThePoolGateway(json('));
});
