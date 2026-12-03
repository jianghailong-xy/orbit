import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FREE_MODEL_UNAVAILABLE, RunEventType, RunStatus, type NormalizedRunEvent } from '@orbit/shared';
import { markFreeModelFailures } from './free-model-unavailable';
import { RunnerApiController } from './runner-api.controller';
import { noSessionRequests } from '../test-support/prisma-transaction-double';

/**
 * Orbit Cloud's runner, on 0.1.261-beta.136, a release cut before runner-go marked a free model's failure
 * FREE_MODEL_UNAVAILABLE, sent OpenCode's own words with no code (2026-12-03), and the web drew them raw. The
 * server marks such an event itself, from the session's model.
 */

const SAID = 'Unexpected server error. Check server logs for details.';
const OPENCODE = { engine: 'opencode', provider: 'opencode', model: 'opencode/beam-free' };
const error = (payload: Record<string, unknown>): NormalizedRunEvent => ({ seq: 4, type: RunEventType.ERROR, ts: '2026-12-03T00:00:00.000Z', payload });

test('an old runner\'s free-model failure is marked as a new runner marks it', () => {
  const events = [error({ message: SAID })];
  markFreeModelFailures(events, OPENCODE);
  assert.deepEqual(events[0].payload, { message: SAID, code: FREE_MODEL_UNAVAILABLE, model: 'opencode/beam-free' });
});

test('nothing else is marked: another error, another model, another engine, a code already there', () => {
  const cases: Array<[Record<string, unknown>, { engine: string | null; provider: string; model: string | null }]> = [
    [{ message: 'Failed to authenticate: no key' }, OPENCODE],
    [{ message: SAID }, { ...OPENCODE, model: 'anthropic/claude-sonnet-5-5' }],
    [{ message: SAID }, { ...OPENCODE, model: null }],
    [{ message: SAID }, { engine: 'claude', provider: 'claude', model: 'opencode/beam-free' }],
    [{ message: SAID, code: 'SOMETHING_ELSE' }, OPENCODE],
    [{ message: 42 }, OPENCODE],
  ];
  for (const [payload, session] of cases) {
    const events = [error(payload)];
    markFreeModelFailures(events, session);
    assert.deepEqual(events[0].payload, payload, `marked ${JSON.stringify(payload)} on ${JSON.stringify(session)}`);
  }
  // An assistant reply that quotes the words is not the turn's error.
  const reply: NormalizedRunEvent = { seq: 5, type: RunEventType.ASSISTANT, ts: '2026-12-03T00:00:00.000Z', payload: { text: SAID } };
  markFreeModelFailures([reply], OPENCODE);
  assert.deepEqual(reply.payload, { text: SAID });
  // A session an older replica wrote with no engine is read by its provider.
  const legacy = [error({ message: SAID })];
  markFreeModelFailures(legacy, { ...OPENCODE, engine: null });
  assert.equal(legacy[0].payload.code, FREE_MODEL_UNAVAILABLE);
});

test('the runner\'s event ingress stores and broadcasts the marked event', async () => {
  const stored: Array<Record<string, unknown>> = [];
  const published: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: async () => [{ id: 'session-1', leaseOwnerMatches: true }],
    $executeRaw: async () => 1,
    runEvent: {
      createMany: async (args: { data: Array<{ payload: Record<string, unknown> }> }) => {
        stored.push(...args.data.map((row) => row.payload));
        return { count: args.data.length };
      },
    },
    sessionRequest: noSessionRequests(),
    conversationTurn: { findMany: async () => [] },
    session: {
      findUniqueOrThrow: async () => ({
        status: RunStatus.RUNNING,
        runtimeSessionId: 'runtime-1',
        cancelRequestedAt: null,
        runningBgShells: [],
        runningBgJobs: [],
        runningSubagents: [],
        coordinatorContextEpoch: 0,
        ...OPENCODE,
      }),
      updateMany: async () => ({ count: 1 }),
      update: async () => ({}),
    },
  };
  const prisma = { $transaction: async (work: (client: typeof tx) => unknown) => work(tx) };
  const realtime = {
    publish: (_sessionId: string, event: { payload: Record<string, unknown> }) => {
      published.push(event.payload);
    },
    publishBatch: (_sessionId: string, events: Array<{ payload: Record<string, unknown> }>) => {
      for (const event of events) published.push(event.payload);
    },
  };
  const controller = new RunnerApiController(
    prisma as never,
    {} as never,
    realtime as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  await controller.events({ id: 'runner-1' }, 'session-1', { events: [error({ message: SAID })] });

  assert.deepEqual(stored, [{ message: SAID, code: FREE_MODEL_UNAVAILABLE, model: 'opencode/beam-free' }]);
  assert.deepEqual(published, stored, 'live subscribers must be sent the payload that was stored');
});
