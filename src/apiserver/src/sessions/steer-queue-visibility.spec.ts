import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { coordinatorDeliveryTurnId } from '../projects/coordinator-delivery.service';
import {
  openItemMessage,
  openItemTurnId,
} from '../projects/project-open-item';
import { TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } from '../tasks/executable-acceptance-round';
import { taskRunResumeTurnId } from '../tasks/task-run-identity';

/**
 * What a reopened console can still see of a message sent mid-turn.
 *
 * A turn has no transcript event until the runner leases it, so GET /sessions/:id/turns is the
 * only thing a reload can rebuild the queue from. A steer is normally leased within a poll — but
 * "normally" is not "always" (an offline runner, a wedged engine), and until then it exists
 * nowhere else. Left off this list it would simply vanish on refresh, which is the one outcome
 * mid-turn sending must not produce.
 *
 * Listed is not the same as withdrawable on the same terms: a steer is withdrawn by its own rules
 * (steer-withdraw.ts), never by Cancel's delete of a queued message. `kind` is what keeps the two
 * apart on the clients, so it has to survive the mapping.
 */

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';

// One exception item's delivery, for the tests at the foot of this file (§4.4 X-D2): the turn it
// was queued as, and the reading its card is drawn from.
const ITEM_ID = '44444444-4444-4444-8444-444444444444';
const TASK_ID = '55555555-5555-4555-8555-555555555555';
const PROJECT_ID = '66666666-6666-4666-8666-666666666666';
const TASK_TITLE = '回填历史 user 事件的 controlPlaneNote';
const ITEM_TITLE = `Task failed: ${TASK_TITLE}`;
const ASSIGNED_AT = new Date('2026-09-21T12:00:00.000Z');
const FAILURE = {
  how: 'ACCEPTANCE_EXIT_MISMATCH',
  exitCode: 1,
  expectedExitCode: 0,
  chain: { rootTaskId: TASK_ID, failuresInChain: 2, limit: 3 },
};
/** The item's own columns, as the delivery's card reads them. */
const ITEM_ROW = {
  id: ITEM_ID,
  kind: 'TASK_FAILED',
  title: ITEM_TITLE,
  payload: FAILURE,
  taskId: TASK_ID,
  sessionId: SESSION_ID,
  projectId: PROJECT_ID,
  assignee: 'COORDINATOR',
  promotionId: null,
  fuseEpisodeId: null,
};
/** The key `project-open-item.service` queues a delivery under — how a turn says it is one. */
const ITEM_TURN = openItemTurnId(ITEM_ID, ASSIGNED_AT);
/** The paragraph the agent is handed: the turn's content, and the prose the card folds away. */
const ITEM_MESSAGE = openItemMessage({
  id: ITEM_ID,
  kind: 'TASK_FAILED',
  title: ITEM_TITLE,
  projectId: PROJECT_ID,
  taskId: TASK_ID,
  payload: FAILURE,
});
/** The paragraph above as fields — what a client draws instead of it, and what has to be identical
 *  to the card the runner's echo carries, or the delivery redraws itself as it lands. */
const ITEM_CARD = {
  itemId: ITEM_ID,
  kind: 'TASK_FAILED',
  title: ITEM_TITLE,
  task: { id: TASK_ID, title: TASK_TITLE, sessionId: SESSION_ID },
  files: [],
  targetRef: null,
  check: null,
  errorCode: null,
  failure: {
    how: 'ACCEPTANCE_EXIT_MISMATCH',
    exitCode: 1,
    expectedExitCode: 0,
    attempt: 2,
    limit: 3,
  },
  actions: ['OPEN_COORDINATOR', 'OPEN_TASK_SESSION', 'RETRY', 'CANCEL_TASK'],
  requiredAction: 'The coordinator must get this task past its failure — retry it, file a repair task, or close it.',
  primaryAction: 'RETRY',
  landing: {
    receipts: 0,
    state: 'NOT_KNOWN',
    upstream: 'main',
    integration: `project/${PROJECT_ID}`,
  },
  // The item names no landing: this fixture is a failed task, and a task failure lands nothing.
  landingSessionId: null,
};

function makeService(
  rows: Array<Record<string, unknown>>,
  announcedTurnIds: string[] = [],
  failedDeliveryTurnIds: string[] = [],
  /** What each successive deleteMany matches, in call order. Default: nothing, anywhere. */
  deleteCounts: number[] = [],
  /** The exception item one of those turns is a delivery of, when one of them is one. */
  openItem: Record<string, unknown> | null = null,
  /** The account that item is filed under. Default: the session's own. */
  itemOwnerId: string = OWNER_ID,
) {
  let deletes = 0;
  const filters: Record<string, unknown>[] = [];
  const orderings: Record<string, unknown>[] = [];
  const eventFilters: Record<string, unknown>[] = [];
  const deleteFilters: Record<string, unknown>[] = [];
  const itemReads: string[] = [];
  const session = {
    id: SESSION_ID,
    ownerId: OWNER_ID,
    status: RunStatus.RUNNING,
    cancelRequestedAt: null,
  };
  const tx = {
    $queryRaw: async () => [{ id: SESSION_ID }],
    session: {
      findUniqueOrThrow: async () => ({ ...session }),
      update: async () => ({ ...session }),
    },
    conversationTurn: {
      // Nothing is queued here that a withdrawal has to settle before it deletes: no Watch wake with
      // a delivery to dead-letter, and no `bg-wake:` turn with a payload kept beside it.
      findMany: async () => [],
      deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
        deleteFilters.push(where);
        return { count: deleteCounts[deletes++] ?? 0 };
      },
      // What the delete matched nothing BECAUSE of: a steer row, or nothing at all.
      findFirst: async () => rows.find((r) => r.kind === 'steer') ?? null,
      count: async () => 1,
    },
  };
  const prisma = {
    session: { findFirst: async () => ({ ...session }) },
    conversationTurn: {
      findMany: async ({
        where,
        orderBy,
      }: {
        where: Record<string, unknown>;
        orderBy: Record<string, unknown>;
      }) => {
        filters.push(where);
        orderings.push(orderBy);
        return rows;
      },
    },
    runEvent: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        eventFilters.push(where);
        return [
          ...announcedTurnIds.map((turnId) => ({ type: 'user', turnId, payload: {} })),
          ...failedDeliveryTurnIds.map((turnId) => ({
            type: 'user_delivery',
            turnId: 'running-target',
            payload: { turnId, delivery: 'failed' },
          })),
        ];
      },
    },
    // What an exception item's delivery reads to become a card (project-open-item.ts
    // `readOpenItemDeliveryCard`): the item's own row, the task it is about with its merge receipts,
    // and the project's landing branches.
    projectOpenItem: {
      findFirst: async ({ where }: { where: { id: string; ownerId: string } }) => {
        itemReads.push(where.id);
        return openItem && openItem.id === where.id && where.ownerId === itemOwnerId ? openItem : null;
      },
    },
    task: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        openItem && openItem.taskId === where.id
          ? { id: where.id, title: TASK_TITLE, mergeReceipts: [] }
          : null,
    },
    projectCodebase: {
      findFirst: async () => ({
        upstreamRef: 'refs/heads/main',
        integrationRef: `refs/heads/project/${PROJECT_ID}`,
      }),
    },
    // The outcomes riding on any of these turns (session-request.ts `readSessionReplyCards`, read for
    // every listed turn as the echo reads them): none here.
    sessionRequest: { findMany: async () => [] },
    // What a turn under a `derivedUuid` key reads to become a fact told to this session
    // (coordinator-delivery-card.ts): the wake whose delivery names it here, and any orphan
    // sweep notice naming it. None does: the coordinator's turn below is listed with its key
    // and no wake or orphan notice behind it.
    projectCoordinatorWake: { findMany: async () => [] },
    projectOrphanNotice: { findMany: async () => [] },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as never;
  const service = new SessionsService(
    prisma,
    { notifySessionQueued: () => undefined } as never,
    { notifyInbox: () => undefined, publishQueuedTurnsChanged: () => undefined } as never,
  );
  return { service, filters, orderings, eventFilters, deleteFilters, itemReads };
}

const CREATED_AT = new Date('2026-08-26T12:34:56.000Z');
const row = (
  id: string,
  kind: string,
  content: string,
  opts: {
    seq?: number;
    status?: string;
    outcome?: string | null;
    error?: string | null;
    clientTurnId?: string;
    targetTurnId?: string;
    sendIntent?: string;
    deliveryStatus?: string;
    deliveryFailureCode?: string;
    deliveryFailureReason?: string;
    attachments?: Array<{ id: string; mimeType: string; fileName?: string | null }>;
  } = {},
) => ({
  id,
  seq: opts.seq ?? 1,
  clientTurnId: opts.clientTurnId ?? `client-${id}`,
  kind,
  targetTurnId: opts.targetTurnId ?? null,
  sendIntent: opts.sendIntent ?? null,
  deliveryStatus: opts.deliveryStatus ?? null,
  deliveryFailureCode: opts.deliveryFailureCode ?? null,
  deliveryFailureReason: opts.deliveryFailureReason ?? null,
  status: opts.status ?? 'PENDING',
  outcome: opts.outcome ?? null,
  error: opts.error ?? null,
  deliveredAt: null,
  content,
  createdAt: CREATED_AT,
  attachments: opts.attachments ?? [],
});

test('a still-pending steer is listed, so a reload can still see it', async () => {
  const h = makeService([
    row('t1', 'steer', 'actually, call it gadget', { targetTurnId: 'target-running' }),
  ]);

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active');

  assert.equal(listed.length, 1);
  assert.equal(listed[0].turnId, 't1');
  // Tagged, not silently folded in with the messages waiting behind the turn: the client shows
  // it as on its way rather than as waiting, and offers no withdraw for it.
  assert.equal(listed[0].kind, 'steer');
  assert.equal(listed[0].placement, 'steer');
  assert.equal(listed[0].targetTurnId, 'target-running');
  assert.equal(listed[0].content, 'actually, call it gadget');
  assert.equal(listed[0].createdAt, CREATED_AT.toISOString());
});

test('one ordered snapshot asks for every active row needed to classify the queue', async () => {
  const h = makeService([]);

  await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active');

  const where = h.filters[0] as {
    kind: { in: string[] };
    OR: Array<{ status?: { in: string[] }; sendIntent?: string; deliveryStatus?: string }>;
    clientTurnId?: unknown;
  };
  assert.deepEqual([...where.kind.in].sort(), ['message', 'shell', 'steer']);
  // HELD: an owner's message held for translation (Settings › Translation) is listed with its chip.
  assert.deepEqual([...where.OR[0].status!.in].sort(), ['HELD', 'IN_FLIGHT', 'PENDING']);
  assert.deepEqual(where.OR[1], {
    sendIntent: 'CURRENT_WORK',
    deliveryStatus: { in: ['FAILED', 'UNCONFIRMED'] },
  });
  assert.equal(
    where.clientTurnId,
    undefined,
    'the initial prompt must remain visible to head classification',
  );
  assert.deepEqual(h.orderings, [{ seq: 'asc' }]);
  assert.deepEqual(h.eventFilters, [], 'an empty active set needs no announcement probe');
});

test('a head message is accepted while later executables queue and steers stay distinct', async () => {
  const h = makeService([
    row('t1', 'steer', 'actually, call it gadget', { seq: 1 }),
    row('t2', 'message', 'and then deploy', { seq: 2 }),
    row('t3', 'shell', 'git status', { seq: 3 }),
  ]);

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active');

  assert.deepEqual(
    listed.map((t) => t.kind),
    ['steer', 'message', 'shell'],
  );
  assert.deepEqual(
    listed.map((t) => t.placement),
    ['steer', 'accepted', 'queued'],
  );
});

test('the initial prompt, not yet echoed, is listed as the head and makes a follow-up queued', async () => {
  const h = makeService([
    row('initial', 'message', 'opening prompt', {
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(SESSION_ID),
    }),
    row('follow-up', 'message', 'one more thing', { seq: 2 }),
  ]);

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active');

  assert.deepEqual(
    listed.map((turn) => ({ id: turn.turnId, placement: turn.placement })),
    [{ id: 'initial', placement: 'accepted' }, { id: 'follow-up', placement: 'queued' }],
  );
  // The session's first message, drawn until its echo: marked as the opening a client drew itself.
  assert.equal((listed[0] as { opening?: true }).opening, true);
});

test('an announced hidden initial prompt remains the head and makes a follow-up queued', async () => {
  const h = makeService(
    [
      row('initial', 'message', 'opening prompt', {
        seq: 1,
        status: 'IN_FLIGHT',
        clientTurnId: SessionsService.initialTurnClientId(SESSION_ID),
      }),
      row('follow-up', 'message', 'one more thing', { seq: 2 }),
    ],
    ['initial'],
  );

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active');

  assert.deepEqual(
    listed.map((turn) => ({ id: turn.turnId, placement: turn.placement })),
    [{ id: 'follow-up', placement: 'queued' }],
  );
  assert.deepEqual(h.eventFilters, [
    {
      sessionId: SESSION_ID,
      OR: [
        { type: 'user', turnId: { in: ['initial', 'follow-up'] } },
        { type: 'user_delivery', payload: { path: ['delivery'], equals: 'failed' } },
      ],
    },
  ]);
});

test('active returns the accepted IN_FLIGHT head, steer, and queued successor', async () => {
  const h = makeService([
    row('running', 'message', 'working now', { seq: 1, status: 'IN_FLIGHT' }),
    row('steer', 'steer', 'adjust this', { seq: 2, status: 'IN_FLIGHT' }),
    row('next', 'shell', 'git status', { seq: 3 }),
  ]);

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active');

  assert.deepEqual(
    listed.map((turn) => ({ id: turn.turnId, placement: turn.placement })),
    [
      { id: 'running', placement: 'accepted' },
      { id: 'steer', placement: 'steer' },
      { id: 'next', placement: 'queued' },
    ],
  );
});

test('an announced IN_FLIGHT head is omitted without promoting its queued successor', async () => {
  const h = makeService(
    [
      row('running', 'message', '改', { seq: 9, status: 'IN_FLIGHT' }),
      row('steer', 'steer', 'adjust it', { seq: 10, status: 'IN_FLIGHT' }),
      row('next', 'message', 'follow up', { seq: 11 }),
    ],
    ['running', 'steer'],
  );

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active');

  assert.deepEqual(
    listed.map((turn) => ({ id: turn.turnId, placement: turn.placement })),
    [{ id: 'next', placement: 'queued' }],
  );
  assert.deepEqual(h.eventFilters, [
    {
      sessionId: SESSION_ID,
      OR: [
        { type: 'user', turnId: { in: ['running', 'steer', 'next'] } },
        { type: 'user_delivery', payload: { path: ['delivery'], equals: 'failed' } },
      ],
    },
  ]);
});

test('USER(enqueued) returns the durable CURRENT_WORK failure Web merges onto that bubble', async () => {
  const h = makeService(
    [
      row('current-work', 'steer', 'adjust it', {
        status: 'ANSWERED',
        targetTurnId: 'running-target',
        sendIntent: 'CURRENT_WORK',
        deliveryStatus: 'FAILED',
        deliveryFailureCode: 'CURRENT_WORK_TARGET_COMPLETED',
        deliveryFailureReason: 'The target completed before the engine acknowledged this message.',
      }),
    ],
    // The runner may have already emitted optimistic USER(enqueued/written). It is not an ACK.
    ['current-work'],
  );

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active');

  assert.deepEqual(listed, [{
    turnId: 'current-work',
    kind: 'steer',
    placement: 'steer',
    targetTurnId: 'running-target',
    delivery: 'failed',
    deliveryCode: 'CURRENT_WORK_TARGET_COMPLETED',
    deliveryReason: 'The target completed before the engine acknowledged this message.',
    content: 'adjust it',
    createdAt: CREATED_AT.toISOString(),
    attachments: [],
  }]);
});

test('runner-loss ambiguity remains visible as UNCONFIRMED even after USER(written)', async () => {
  const h = makeService(
    [
      row('current-work', 'steer', 'adjust it', {
        status: 'ANSWERED',
        targetTurnId: 'running-target',
        sendIntent: 'CURRENT_WORK',
        deliveryStatus: 'UNCONFIRMED',
        deliveryFailureCode: 'CURRENT_WORK_SESSION_REAPED',
        deliveryFailureReason: 'Delivery could not be confirmed after runner loss.',
      }),
    ],
    ['current-work'],
  );

  assert.deepEqual(await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'), [{
    turnId: 'current-work',
    kind: 'steer',
    placement: 'steer',
    targetTurnId: 'running-target',
    delivery: 'unconfirmed',
    deliveryCode: 'CURRENT_WORK_SESSION_REAPED',
    deliveryReason: 'Delivery could not be confirmed after runner loss.',
    content: 'adjust it',
    createdAt: CREATED_AT.toISOString(),
    attachments: [],
  }]);
});

test('runner USER_DELIVERY(failed) suppresses the duplicate durable failure overlay', async () => {
  const h = makeService(
    [
      row('current-work', 'steer', 'adjust it', {
        status: 'ANSWERED',
        targetTurnId: 'running-target',
        sendIntent: 'CURRENT_WORK',
        deliveryStatus: 'FAILED',
        deliveryFailureCode: 'CURRENT_WORK_RUNTIME_REJECTED',
        deliveryFailureReason: 'The runtime rejected the adjustment.',
      }),
    ],
    ['current-work'],
    ['current-work'],
  );

  assert.deepEqual(
    await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'),
    [],
    'the transcript owns the one terminal Not delivered bubble after reload',
  );
});

test('the default view excludes a PENDING accepted head old clients would mislabel as queued', async () => {
  const h = makeService([row('head', 'message', 'start now', { seq: 1 })]);

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID);

  assert.deepEqual(listed, []);
});

test('the default excludes IN_FLIGHT and keeps only truly queued PENDING rows and steers', async () => {
  const h = makeService([
    row('running', 'message', 'working now', { seq: 1, status: 'IN_FLIGHT' }),
    row('flight-steer', 'steer', 'already delivering', { seq: 2, status: 'IN_FLIGHT' }),
    row('pending-steer', 'steer', 'adjust next', { seq: 3 }),
    row('queued', 'shell', 'git status', { seq: 4 }),
  ]);

  const listed = await h.service.listQueuedTurns(OWNER_ID, SESSION_ID);

  // Exact legacy wire shape: no placement/createdAt fields an installed client does not know.
  assert.deepEqual(listed, [
    {
      turnId: 'pending-steer',
      kind: 'steer',
      content: 'adjust next',
      attachments: [],
    },
    { turnId: 'queued', kind: 'shell', content: 'git status', attachments: [] },
  ]);
});

test('the controller requires an exact active opt-in and defaults every other value to legacy', async () => {
  const calls: Array<'active' | undefined> = [];
  const controller = new SessionsController(
    {
      listQueuedTurns: async (_ownerId: string, _id: string, view?: 'active') => {
        calls.push(view);
        return [];
      },
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const user = { userId: OWNER_ID, ownerId: OWNER_ID, actorId: OWNER_ID } as never;

  await controller.queuedTurns(user, SESSION_ID, undefined);
  await controller.queuedTurns(user, SESSION_ID, 'active');
  await controller.queuedTurns(user, SESSION_ID, 'future-view');

  assert.deepEqual(calls, [undefined, 'active', undefined]);
});

test('a steer still on that list is withdrawn by its own rule, not by a queued message\'s delete', async () => {
  // Cancel's delete takes only message/shell, so a steer reaches the withdrawal of its own: one
  // still PENDING has been handed to nothing, so it goes as a queued message would — matched as the
  // steer it is, and only while it is still PENDING (steer-withdraw.ts).
  const h = makeService([row('t1', 'steer', 'actually, call it gadget')], [], [], [0, 0, 0, 1]);

  assert.deepEqual(
    await h.service.cancelQueuedTurn(OWNER_ID, SESSION_ID, '33333333-3333-4333-8333-333333333333'),
    { ok: true },
  );

  const cancel = h.deleteFilters[0] as { kind: { in: string[] } };
  assert.deepEqual([...cancel.kind.in].sort(), ['message', 'shell']);
  // Before it, the discard of a turn that bounced while the runner was unreachable — a steer sent with no intent among
  // them — which matches only an ANSWERED row, never a steer still PENDING.
  const bounced = h.deleteFilters[2] as { kind: { in: string[] }; status: string; outcome: string };
  assert.deepEqual({ kind: [...bounced.kind.in].sort(), status: bounced.status, outcome: bounced.outcome },
    { kind: ['message', 'shell', 'steer'], status: 'ANSWERED', outcome: 'FAILED' });
  const withdraw = h.deleteFilters[3] as { kind: string; status: string };
  assert.equal(withdraw.kind, 'steer');
  assert.equal(withdraw.status, 'PENDING');
});

test('a message that settled undelivered can be discarded, unlike a steer in flight', async () => {
  // The exception that keeps "Not delivered" from being a dead end. Nothing read this message —
  // that is what the durable receipt says — so the reason a steer cannot be withdrawn does not
  // apply to it, and without this the only copy of what was typed sits under the conversation
  // for good. The withdraw door is asked first and matches nothing (the row is ANSWERED, not
  // PENDING); the settled-undelivered delete is what carries it.
  const h = makeService(
    [
      row('t1', 'steer', 'actually, call it gadget', {
        status: 'ANSWERED',
        sendIntent: 'CURRENT_WORK',
        deliveryStatus: 'FAILED',
        deliveryFailureCode: 'CURRENT_WORK_TARGET_COMPLETED',
        deliveryFailureReason: 'The target turn completed before CURRENT_WORK could be delivered.',
      }),
    ],
    [],
    [],
    [0, 1],
  );

  assert.deepEqual(
    await h.service.cancelQueuedTurn(OWNER_ID, SESSION_ID, '33333333-3333-4333-8333-333333333333'),
    { ok: true },
  );

  const where = h.deleteFilters[1] as {
    kind: string;
    sendIntent: string;
    deliveryStatus: { in: string[] };
  };
  assert.equal(where.kind, 'steer');
  assert.equal(where.sendIntent, 'CURRENT_WORK');
  // UNCONFIRMED too: "we cannot prove the engine read it" is still not a message the person can
  // reach any other way, and leaving it is the same dead end.
  assert.deepEqual([...where.deliveryStatus.in].sort(), ['FAILED', 'UNCONFIRMED']);
});

/**
 * An exception item's delivery, in the projection the tab paints it from before its `user` event
 * exists (§4.4 X-D1, X-D2).
 *
 * The delivery is queued as an ordinary turn, so GET /sessions/:id/turns?view=active is the only
 * thing a client can draw it from until a runner leases the turn and echoes it. A projection that
 * carried the words and not the card therefore made the delivery render as a message somebody
 * typed, and then redraw itself as a card in the same place a few seconds later — the flicker the
 * owner reported. The card itself is the reading the ingest path takes for that echo, by the same
 * function on the same rows; these assertions are about its FIELDS, because a second derivation of
 * them is exactly what would show up as the delivery changing shape as it lands.
 *
 * Read back as JSON rather than as the TypeScript type, because that is the client's copy: a field
 * the mapper drops on the way out is a field no client can draw, however it is spelled here.
 */
const asWire = (rows: unknown): Array<Record<string, unknown>> =>
  JSON.parse(JSON.stringify(rows)) as Array<Record<string, unknown>>;

test("an exception item's delivery carries its card in the active projection", async () => {
  const h = makeService(
    [row('item-turn', 'message', ITEM_MESSAGE, { clientTurnId: ITEM_TURN })],
    [],
    [],
    [],
    ITEM_ROW,
  );

  const [wire] = asWire(await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'));

  // The turn is still the paragraph the agent is handed — the card is recorded BESIDE it, it does
  // not replace what the coordinator reads.
  assert.equal(wire.content, ITEM_MESSAGE);
  assert.equal(wire.placement, 'accepted');
  assert.deepEqual(wire.openItemDelivery, ITEM_CARD, 'the client has nothing to draw a card from');
  assert.deepEqual(h.itemReads, [ITEM_ID], 'read once, for the turn that is one');
});

test("a turn keyed to another account's item draws none of that item", async () => {
  // Only the server keys a turn `open-item:v1:` — every door refuses the namespace
  // (sessions/watch-turn-key.ts) — and the card is read among the session owner's items only. A
  // card found by the key's id alone drew another account's item — its title, its task, its
  // project's branches — on this queue.
  const h = makeService(
    [row('item-turn', 'message', ITEM_MESSAGE, { clientTurnId: ITEM_TURN })],
    [],
    [],
    [],
    ITEM_ROW,
    '77777777-7777-4777-8777-777777777777',
  );

  const [wire] = asWire(await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'));

  assert.equal(wire.content, ITEM_MESSAGE);
  assert.equal(wire.openItemDelivery, undefined, 'a card was drawn from an item of another account');
});

test("a delivery still waiting behind a running turn carries its card too", async () => {
  const h = makeService(
    [
      row('running', 'message', 'working now', { seq: 1, status: 'IN_FLIGHT' }),
      row('item-turn', 'message', ITEM_MESSAGE, { seq: 2, clientTurnId: ITEM_TURN }),
    ],
    [],
    [],
    [],
    ITEM_ROW,
  );

  const listed = asWire(await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'));

  // The queued tail draws the same turn the transcript will: leaving this row text-only would move
  // the flicker to the moment it reaches the head rather than removing it.
  assert.deepEqual(
    listed.map((turn) => [turn.turnId, turn.placement]),
    [['running', 'accepted'], ['item-turn', 'queued']],
  );
  assert.deepEqual(listed[1].openItemDelivery, ITEM_CARD);
});

test('the default projection carries the card too, for the tail a native client draws', async () => {
  const h = makeService(
    [
      row('running', 'message', 'working now', { seq: 1, status: 'IN_FLIGHT' }),
      row('item-turn', 'message', ITEM_MESSAGE, { seq: 2, clientTurnId: ITEM_TURN }),
    ],
    [],
    [],
    [],
    ITEM_ROW,
  );

  // The installed native client reads THIS projection, so a card that only came with the `active`
  // view would leave its queue tail drawing the paragraph written for the agent — the reading the
  // projection exists to avoid — until a runner took the turn.
  const [wire] = asWire(await h.service.listQueuedTurns(OWNER_ID, SESSION_ID));

  assert.equal(wire.turnId, 'item-turn');
  assert.equal(wire.content, ITEM_MESSAGE, 'the card is recorded BESIDE the words, not instead');
  assert.deepEqual(wire.openItemDelivery, ITEM_CARD);
  assert.deepEqual(Object.keys(wire).sort(), [
    'attachments',
    'authoredByOrbit',
    'content',
    'kind',
    'openItemDelivery',
    'turnId',
  ]);
  assert.deepEqual(h.itemReads, [ITEM_ID], 'read once, for the one turn that is a delivery');
});

test('an ordinary queued turn carries no card and costs no read', async () => {
  const h = makeService(
    [
      row('running', 'message', 'working now', { seq: 1, status: 'IN_FLIGHT' }),
      row('typed', 'message', 'and then deploy', { seq: 2, clientTurnId: 'not-an-item-turn' }),
      // A turn id that merely CONTAINS the marker is not one: the prefix is the whole of what makes
      // a turn a delivery.
      row('embedded', 'message', 'and one more', { seq: 3, clientTurnId: `x${ITEM_TURN}` }),
    ],
    [],
    [],
    [],
    ITEM_ROW,
  );

  const listed = asWire(await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'));

  assert.deepEqual(Object.keys(listed[1]).sort(), [
    'attachments',
    'content',
    'createdAt',
    'kind',
    'placement',
    'turnId',
  ]);
  assert.deepEqual(Object.keys(listed[2]).sort(), Object.keys(listed[1]).sort());
  assert.deepEqual(h.itemReads, [], 'nothing is read for a turn that is not a delivery');
});

// Turns Orbit files on its own account, keyed exactly as their writers key them.
const ACCEPTANCE_TURN = `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${SESSION_ID}:0`;
const TASK_RUN_TURN = taskRunResumeTurnId('press-1', SESSION_ID);
const COORDINATOR_TURN = coordinatorDeliveryTurnId('wake-key-1');

test('a turn Orbit wrote says so in both projections, and a turn anybody typed does not', async () => {
  // Nobody typed the first three, and each is on the queue often enough to be what a Stop drops or a
  // Cancel withdraws — which is exactly when a client hands a turn's words back to the composer.
  const h = makeService([
    row('running', 'message', 'working now', { seq: 1, status: 'IN_FLIGHT' }),
    row('acceptance', 'shell', 'npm test', { seq: 2, clientTurnId: ACCEPTANCE_TURN }),
    row('task-run', 'message', '请开始执行任务「Fix the race」。', { seq: 3, clientTurnId: TASK_RUN_TURN }),
    row('coordinator', 'message', '【项目「Pause」有干完但还没落 main 的成果】', {
      seq: 4,
      clientTurnId: COORDINATOR_TURN,
    }),
    // How messages that somebody did type are keyed: the app's uppercase uuid, the browser's
    // lowercase one, and a key an agent chose for itself.
    row('app', 'message', 'and then deploy', { seq: 5, clientTurnId: randomUUID().toUpperCase() }),
    row('web', 'message', 'and the dark theme', { seq: 6, clientTurnId: randomUUID() }),
    row('agent', 'message', 'status?', { seq: 7, clientTurnId: 'coord-e-seq208-status' }),
  ]);

  const typed = [['app', null], ['web', null], ['agent', null]];
  const active = asWire(await h.service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'));
  assert.deepEqual(active.map((turn) => [turn.turnId, turn.authoredByOrbit ?? null]), [
    ['running', null],
    ['acceptance', true],
    ['task-run', true],
    ['coordinator', true],
    ...typed,
  ]);
  // The native clients read the default projection.
  const queued = asWire(await h.service.listQueuedTurns(OWNER_ID, SESSION_ID));
  assert.deepEqual(queued.map((turn) => [turn.turnId, turn.authoredByOrbit ?? null]), [
    ['acceptance', true],
    ['task-run', true],
    ['coordinator', true],
    ...typed,
  ]);
});

function makeFailedSessionService(opts: {
  session?: Record<string, unknown>;
  latestOutcomeTurn?: Record<string, unknown> | null;
  seededOpeningTurn?: Record<string, unknown> | null;
  unseededAttachments?: Array<{ id: string; mimeType: string; fileName: string | null }>;
  announcedTurnIds?: string[];
}) {
  const session = {
    id: SESSION_ID,
    ownerId: OWNER_ID,
    taskId: null,
    runSource: null,
    wikiChatSpaceId: null,
    openedBy: 'USER',
    promptByOrbit: false,
    turnState: null,
    finishedAt: new Date('2026-12-20T13:50:00.000Z'),
    endReason: null,
    lastTurnOutcome: 'FAILED',
    numTurns: 0,
    importedAt: null,
    prompt: '优化文件格式渲染',
    createdAt: new Date('2026-12-20T13:49:00.000Z'),
    ...opts.session,
  };
  const prisma = {
    session: { findFirst: async () => ({ ...session }) },
    conversationTurn: {
      findMany: async () => [],
      findFirst: async () => opts.latestOutcomeTurn ?? null,
      findUnique: async () => opts.seededOpeningTurn ?? null,
    },
    attachment: {
      findMany: async () => opts.unseededAttachments ?? [],
    },
    runEvent: {
      findMany: async () =>
        (opts.announcedTurnIds ?? []).map((turnId) => ({ type: 'user', turnId, payload: {} })),
    },
    sessionRequest: { findMany: async () => [] },
    projectCoordinatorWake: { findMany: async () => [] },
    projectOrphanNotice: { findMany: async () => [] },
  };
  const queue = { wake: () => undefined };
  const realtime = { notifyInbox: () => undefined, publish: () => undefined };
  return new SessionsService(prisma as never, queue as never, realtime as never);
}

test('failed never-started session lists its un-echoed seeded opening turn in active view', async () => {
  const initialKey = SessionsService.initialTurnClientId(SESSION_ID);
  const service = makeFailedSessionService({
    latestOutcomeTurn: row('opening-1', 'message', '优化文件格式渲染', {
      seq: 1,
      status: 'ANSWERED',
      outcome: 'FAILED',
      error: 'antigravity runtime not initialized',
      clientTurnId: initialKey,
      attachments: [{ id: 'att-1', mimeType: 'image/png', fileName: 'screen.png' }],
    }),
  });

  const active = asWire(await service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'));
  assert.equal(active.length, 1);
  assert.equal(active[0].turnId, 'opening-1');
  assert.equal(active[0].placement, 'accepted');
  assert.equal(active[0].opening, true);
  assert.equal(active[0].content, '优化文件格式渲染');
  assert.deepEqual(active[0].attachments, [{ id: 'att-1', mimeType: 'image/png', name: 'screen.png' }]);

  // Default queue view still excludes opening turns and non-PENDING rows.
  assert.deepEqual(await service.listQueuedTurns(OWNER_ID, SESSION_ID), []);
  // Guest view does not label a failed turn as Queued.
  assert.deepEqual(await service.guestQueuedMessages(SESSION_ID), []);
});

test('failed 0-turn session whose opening was never seeded falls back to session.prompt and turn-less uploads', async () => {
  const service = makeFailedSessionService({
    latestOutcomeTurn: null,
    seededOpeningTurn: null,
    unseededAttachments: [{ id: 'att-2', mimeType: 'image/png', fileName: 'mock.png' }],
  });

  const active = asWire(await service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'));
  assert.equal(active.length, 1);
  assert.equal(active[0].placement, 'accepted');
  assert.equal(active[0].opening, true);
  assert.equal(active[0].content, '优化文件格式渲染');
  assert.deepEqual(active[0].attachments, [{ id: 'att-2', mimeType: 'image/png', name: 'mock.png' }]);
});

test('failed follow-up turn without a user echo is listed as accepted and not marked opening', async () => {
  const service = makeFailedSessionService({
    session: { numTurns: 2 },
    latestOutcomeTurn: row('follow-up-3', 'message', 'Check the markdown export too', {
      seq: 3,
      status: 'ANSWERED',
      outcome: 'FAILED',
      error: 'antigravity runtime not initialized',
    }),
  });

  const active = asWire(await service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'));
  assert.equal(active.length, 1);
  assert.equal(active[0].turnId, 'follow-up-3');
  assert.equal(active[0].placement, 'accepted');
  assert.equal(active[0].opening, undefined);
  assert.equal(active[0].content, 'Check the markdown export too');
});

test('failed turn that already has a durable user event is suppressed and does not resurrect older turns', async () => {
  const service = makeFailedSessionService({
    session: { numTurns: 2 },
    latestOutcomeTurn: row('echoed-failed', 'message', 'rate limited message', {
      seq: 3,
      status: 'ANSWERED',
      outcome: 'FAILED',
    }),
    announcedTurnIds: ['echoed-failed'],
  });

  assert.deepEqual(await service.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'), []);
});

test('failed shell turn or non-failure end lists nothing', async () => {
  const failedShell = makeFailedSessionService({
    session: { numTurns: 2 },
    latestOutcomeTurn: row('shell-3', 'shell', 'npm test', {
      seq: 3,
      status: 'ANSWERED',
      outcome: 'FAILED',
    }),
  });
  assert.deepEqual(await failedShell.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'), []);

  const endedCleanly = makeFailedSessionService({
    session: { endReason: 'user_cancelled', lastTurnOutcome: 'CANCELLED' },
    latestOutcomeTurn: row('opening-1', 'message', 'cancelled before start', {
      seq: 1,
      status: 'ANSWERED',
      outcome: 'CANCELLED',
      clientTurnId: SessionsService.initialTurnClientId(SESSION_ID),
    }),
  });
  assert.deepEqual(await endedCleanly.listQueuedTurns(OWNER_ID, SESSION_ID, 'active'), []);
});
