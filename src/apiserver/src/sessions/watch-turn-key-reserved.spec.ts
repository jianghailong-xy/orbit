import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { SessionsController } from './sessions.controller';
import { RunnerSessionsController } from '../runner-api/runner-sessions.controller';
import { RunnerProjectsController } from '../runner-api/runner-projects.controller';
import type { SessionInterruptDto, SessionResumeDto, SessionTurnDto } from './dto';

/**
 * `watch:` is the Watch delivery worker's turn-key namespace (docs/watch-contract.md §6), and
 * `clientTurnId` is the caller's own choice at every door onto a session. A client that queues an
 * ordinary message under `watch:<watchId>:<generation>` — or under a numeric alias of one, or under an
 * end's word — takes the key the worker is about to write: the wake can no longer be queued under it,
 * its delivery becomes a `WAKE_KEY_TAKEN` dead letter, and the observer is never woken.
 *
 * So every door refuses the prefix with a 400 that names it. Seven doors let a caller name a turn key:
 * four on the public API and two on the runner API, which is what the MCP tools (`session_send`,
 * `session_interrupt`) and the CLI's `--client-turn-id` travel through, and a seventh on the runner
 * API that addresses a project instead of a session: `POST /runner/projects/:id/coordinator/messages`,
 * which `project_send` and `orbit project send --client-turn-id` travel through to its coordinator.
 * Each is pinned separately because the guard has to be per-door: it cannot move into
 * `SessionsService.createTurn`, which is precisely where the delivery worker writes these keys from.
 * (The public API's failure-card retry used to be an eighth; it names no key at all now — the server
 * derives that one from the failed message, session-request-reply-contract.md §2.1 criterion 19 — so
 * a caller cannot reach into this namespace through it.)
 *
 * Every case sends an ordinary key through the same door afterwards, so no case can pass by refusing
 * everything.
 */

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';
const ORDINARY_KEY = '33333333-3333-4333-8333-333333333333';
/** A real wake key: a watch's REVOKED end, exactly as watch-delivery.service.ts writes one. */
const RESERVED_KEY = 'watch:44444444-4444-4444-8444-444444444444:revoked';
const PROJECT_ID = '55555555-5555-4555-8555-555555555555';

// `[K3]` guards attempts at the runner door; nothing here is an attempt, so both calls are no-ops.
const ATTEMPTS = { assertMayEndSession: async () => undefined, chargeSteer: async () => undefined };
const USER = { userId: OWNER_ID, ownerId: OWNER_ID, actorId: OWNER_ID } as never;
const RUNNER = { ownerId: OWNER_ID } as never;
/** A live calling session with orchestration enabled: the runner door's own precondition. */
const CALLER = 'caller-session';

function doors() {
  const turns: SessionTurnDto[] = [];
  const resumes: SessionResumeDto[] = [];
  const interrupts: Array<SessionInterruptDto | undefined> = [];
  const coordinatorMessages: Array<{ message: string; clientTurnId: string }> = [];
  const sessions = {
    createTurn: async (_ownerId: string, _id: string, dto: SessionTurnDto) => {
      turns.push(dto);
      return { turnId: 'turn-1', seq: 1, kind: 'message', placement: 'queued' };
    },
    resume: async (_ownerId: string, _id: string, dto: SessionResumeDto) => {
      resumes.push(dto);
      return { turnId: 'turn-2', seq: 2 };
    },
    interrupt: async (_ownerId: string, _id: string, dto?: SessionInterruptDto) => {
      interrupts.push(dto);
      return dto?.content ? { ok: true as const, turnId: 'turn-3', seq: 3 } : { ok: true as const };
    },
    assertHostedByRunner: async () => undefined,
    // The rule on who may reach whom is sessions/session-reach.pg.spec.ts's, not this spec's.
    assertMayReach: async () => ({ narrower: false }),
  };
  const projects = {
    sendToCoordinator: async (
      _ownerId: string,
      _projectId: string,
      _actingSessionId: string,
      message: string,
      clientTurnId: string,
    ) => {
      coordinatorMessages.push({ message, clientTurnId });
      return { sessionId: 'coordinator-session', created: false, workspaceId: null, turn: { clientTurnId } };
    },
  };
  // The failure card's Retry, asking the server to re-send another session's message. It names no
  // key: the door derives one from the failed message (criterion 19), so this holds nothing here.
  const autoRetry = {
    resendRetryMessage: async (_ownerId: string, _id: string) => ({ turnId: 'turn-4', seq: 4 }),
  };
  const browser = new SessionsController(sessions as never, {} as never, {} as never, {} as never, {} as never, autoRetry as never);
  const runner = new RunnerSessionsController(
    sessions as never,
    { assert: async () => undefined } as never,
    {} as never,
    ATTEMPTS as never,
  );
  // The project door files the message as the acting session its authorizer answers with.
  const project = new RunnerProjectsController(
    projects as never,
    {} as never,
    {} as never,
    { assert: async () => CALLER } as never,
  );
  return { turns, resumes, interrupts, coordinatorMessages, browser, runner, project };
}

/** What each door owes a caller that named a reserved key: a 400 saying which prefix it may not use. */
async function refuses(door: string, call: () => Promise<unknown>): Promise<void> {
  const thrown = await call().then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.ok(
    thrown instanceof BadRequestException,
    `${door} did not refuse a watch: clientTurnId (${thrown === undefined ? 'it succeeded' : String(thrown)})`,
  );
  assert.equal(thrown.getStatus(), 400, `${door} refused with the wrong status`);
  const refusal = JSON.stringify(thrown.getResponse());
  assert.match(refusal, /watch:/, `${door}'s refusal does not name the reserved prefix: ${refusal}`);
  assert.match(refusal, /reserved/i, `${door}'s refusal does not say the prefix is reserved: ${refusal}`);
}

test('POST /api/sessions/:id/turns refuses a clientTurnId in the wake namespace', async () => {
  const d = doors();

  await refuses('the public turn route', async () =>
    d.browser.turn(USER, SESSION_ID, {
      clientTurnId: RESERVED_KEY,
      content: 'a note from the owner, not a wake',
    }),
  );
  assert.equal(d.turns.length, 0, 'a refused turn still reached the service');

  // The control: an ordinary key travels through untouched, and so does a key that merely begins with
  // the same letters — the namespace is `watch:`, not every word starting with "watch".
  await d.browser.turn(USER, SESSION_ID, { clientTurnId: ORDINARY_KEY, content: 'an ordinary message' });
  await d.browser.turn(USER, SESSION_ID, { clientTurnId: 'watching:the-build', content: 'not a wake key' });
  assert.deepEqual(
    d.turns.map((dto) => dto.clientTurnId),
    [ORDINARY_KEY, 'watching:the-build'],
  );
});

test('POST /api/sessions/:id/turns/current-work-routing refuses a clientTurnId in the wake namespace', async () => {
  const d = doors();

  await refuses('the routed turn route', async () =>
    d.browser.routedTurn(USER, SESSION_ID, {
      clientTurnId: RESERVED_KEY,
      content: 'join the turn that is running',
      intent: 'CURRENT_WORK',
    }),
  );
  assert.equal(d.turns.length, 0, 'a refused routed turn still reached the service');

  await d.browser.routedTurn(USER, SESSION_ID, {
    clientTurnId: ORDINARY_KEY,
    content: 'join the turn that is running',
    intent: 'CURRENT_WORK',
  });
  assert.equal(d.turns.length, 1);
  assert.equal(d.turns[0].clientTurnId, ORDINARY_KEY);
});

test('POST /api/sessions/:id/resume refuses a clientTurnId in the wake namespace', async () => {
  const d = doors();

  // Reviving is a superset of sending, and the turn it seeds carries the caller's key just the same.
  await refuses('the resume route', async () =>
    d.browser.resume(USER, SESSION_ID, {
      clientTurnId: RESERVED_KEY,
      content: 'wake up and carry on',
    }),
  );
  assert.equal(d.resumes.length, 0, 'a refused resume still reached the service');

  await d.browser.resume(USER, SESSION_ID, { clientTurnId: ORDINARY_KEY, content: 'wake up and carry on' });
  assert.equal(d.resumes.length, 1);
  assert.equal(d.resumes[0].clientTurnId, ORDINARY_KEY);
});

test('POST /api/sessions/:id/retry-message names no key of the caller\'s, so there is none to refuse', async () => {
  const d = doors();

  // The door used to take a clientTurnId and refuse the reserved namespaces through it. It takes
  // none now: the re-send's key is derived from the failed message (criterion 19), so a body carrying
  // one — the shape an older client sends — is ignored rather than refused, and the call goes through.
  const call = d.browser.resendRetryMessage.bind(d.browser) as unknown as (
    user: unknown, id: string, body: { clientTurnId: string },
  ) => Promise<unknown>;
  await call(USER, SESSION_ID, { clientTurnId: RESERVED_KEY });
  await call(USER, SESSION_ID, { clientTurnId: ORDINARY_KEY });
});

test('POST /api/sessions/:id/interrupt refuses a follow-up keyed in the wake namespace', async () => {
  const d = doors();

  await refuses('the interrupt route', async () =>
    d.browser.interrupt(USER, SESSION_ID, {
      clientTurnId: RESERVED_KEY,
      content: 'stop that and do this instead',
    }),
  );
  assert.equal(d.interrupts.length, 0, 'a refused interrupt-and-send still reached the service');

  // The control, and the case the guard must not touch: an ordinary follow-up, and a bodyless
  // interrupt, which names no key at all.
  await d.browser.interrupt(USER, SESSION_ID, {
    clientTurnId: ORDINARY_KEY,
    content: 'stop that and do this instead',
  });
  await d.browser.interrupt(USER, SESSION_ID, undefined);
  assert.deepEqual(
    d.interrupts.map((dto) => dto?.clientTurnId),
    [ORDINARY_KEY, undefined],
  );
});

test('POST /runner/sessions/:id/turns refuses a clientTurnId in the wake namespace, trimmed first', async () => {
  const d = doors();

  await refuses('the runner send door', async () =>
    d.runner.sendMessage(RUNNER, undefined, CALLER, 'tok', SESSION_ID, {
      message: 'a message from an agent, not a wake',
      clientTurnId: RESERVED_KEY,
    }),
  );
  // This door trims before it files, so the padded key is the same key and is refused as one. Judging
  // the untrimmed value would let `session_send` file a wake key with a space on the end.
  await refuses('the runner send door, padded', async () =>
    d.runner.sendMessage(RUNNER, undefined, CALLER, 'tok', SESSION_ID, {
      message: 'a message from an agent, not a wake',
      clientTurnId: `  ${RESERVED_KEY}  `,
    }),
  );
  assert.equal(d.turns.length, 0, 'a refused runner send still reached the service');

  // The controls: the caller's own key survives, and a caller that names none still gets one minted.
  await d.runner.sendMessage(RUNNER, undefined, CALLER, 'tok', SESSION_ID, {
    message: 'again',
    clientTurnId: ORDINARY_KEY,
  });
  await d.runner.sendMessage(RUNNER, undefined, CALLER, 'tok', SESSION_ID, { message: 'fresh' });
  assert.equal(d.turns.length, 2);
  assert.equal(d.turns[0].clientTurnId, ORDINARY_KEY);
  assert.match(d.turns[1].clientTurnId, /^[0-9a-f-]{36}$/);
});

test('POST /runner/sessions/:id/interrupt refuses a follow-up keyed in the wake namespace', async () => {
  const d = doors();

  await refuses('the runner interrupt door', async () =>
    d.runner.interruptSession(RUNNER, undefined, CALLER, 'tok', SESSION_ID, {
      message: 'stop, do this instead',
      clientTurnId: RESERVED_KEY,
    }),
  );
  assert.equal(d.interrupts.length, 0, 'a refused runner interrupt-and-send still reached the service');

  await d.runner.interruptSession(RUNNER, undefined, CALLER, 'tok', SESSION_ID, {
    message: 'stop, do this instead',
    clientTurnId: ORDINARY_KEY,
  });
  await d.runner.interruptSession(RUNNER, undefined, CALLER, 'tok', SESSION_ID, undefined);
  assert.deepEqual(
    d.interrupts.map((dto) => dto?.clientTurnId),
    [ORDINARY_KEY, undefined],
  );
});

test('POST /runner/projects/:id/coordinator/messages refuses a clientTurnId in the wake namespace, trimmed first', async () => {
  const d = doors();

  await refuses('the project coordinator door', async () =>
    d.project.sendToCoordinator(RUNNER, PROJECT_ID, CALLER, 'tok', {
      message: 'a message for the coordinator, not a wake',
      clientTurnId: RESERVED_KEY,
    }),
  );
  // This door trims before it files as well, so the padded key is the same key and is refused as one.
  // Judging the untrimmed value would let `project_send` file a wake key by padding it.
  await refuses('the project coordinator door, padded', async () =>
    d.project.sendToCoordinator(RUNNER, PROJECT_ID, CALLER, 'tok', {
      message: 'a message for the coordinator, not a wake',
      clientTurnId: `  ${RESERVED_KEY}  `,
    }),
  );
  assert.equal(d.coordinatorMessages.length, 0, 'a refused coordinator message still reached the service');

  // The controls: the caller's own key survives, and a caller that names none still gets one minted.
  await d.project.sendToCoordinator(RUNNER, PROJECT_ID, CALLER, 'tok', {
    message: 'again',
    clientTurnId: ORDINARY_KEY,
  });
  await d.project.sendToCoordinator(RUNNER, PROJECT_ID, CALLER, 'tok', { message: 'fresh' });
  assert.equal(d.coordinatorMessages.length, 2);
  assert.equal(d.coordinatorMessages[0].clientTurnId, ORDINARY_KEY);
  assert.match(d.coordinatorMessages[1].clientTurnId, /^[0-9a-f-]{36}$/);
});

test('every door refuses a clientTurnId in the EXECUTABLE acceptance namespace', async () => {
  // D3: a shell turn under this prefix reaches the runner as the task's acceptance command, which the
  // runner runs itself even on DeepSeek Harness where a person's `!` shell is refused. A caller who
  // could name the key could run a shell there and have its exit code judged against the task.
  const KEY = 'system:task-acceptance:v1:66666666-6666-4666-8666-666666666666:0';
  const d = doors();
  const refusesAcceptance = async (door: string, call: () => Promise<unknown>) => {
    const thrown = await call().then(() => undefined, (error: unknown) => error);
    assert.ok(thrown instanceof BadRequestException, `${door} did not refuse the acceptance prefix`);
    const refusal = JSON.stringify(thrown.getResponse());
    assert.match(refusal, /system:task-acceptance:v1:/, `${door}'s refusal does not name the prefix: ${refusal}`);
    assert.match(refusal, /reserved/i, `${door}'s refusal does not say the prefix is reserved: ${refusal}`);
  };
  await refusesAcceptance('the public turn route', async () =>
    d.browser.turn(USER, SESSION_ID, { clientTurnId: KEY, kind: 'shell', content: 'echo forged' } as SessionTurnDto));
  await refusesAcceptance('the resume route', async () =>
    d.browser.resume(USER, SESSION_ID, { clientTurnId: KEY, content: 'echo forged' }));
  await refusesAcceptance('the interrupt route', async () =>
    d.browser.interrupt(USER, SESSION_ID, { clientTurnId: KEY, content: 'echo forged' }));
  await refusesAcceptance('the runner send door, padded', async () =>
    d.runner.sendMessage(RUNNER, undefined, CALLER, 'tok', SESSION_ID, { message: 'echo forged', clientTurnId: ` ${KEY} ` }));
  await refusesAcceptance('the project coordinator door', async () =>
    d.project.sendToCoordinator(RUNNER, PROJECT_ID, CALLER, 'tok', { message: 'echo forged', clientTurnId: KEY }));
  assert.equal(d.turns.length + d.resumes.length + d.interrupts.length + d.coordinatorMessages.length, 0,
    'a refused acceptance key still reached the service');
  await d.browser.turn(USER, SESSION_ID, { clientTurnId: 'system:task-acceptance-notes', content: 'not the namespace' });
  assert.equal(d.turns.length, 1);
});
