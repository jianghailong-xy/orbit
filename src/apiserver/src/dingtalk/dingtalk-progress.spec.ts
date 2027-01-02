import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Subject, defer } from 'rxjs';
import { encryptSecret } from '../providers/provider-crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { RealtimeService } from '../realtime/realtime.service';
import type { DingTalkAppService } from './dingtalk-app.service';
import type { DingTalkClient } from './dingtalk-client';
import { DingTalkProgress } from './dingtalk-progress';
import { DINGTALK_TEST_TIME_SCALE_ENV } from './dingtalk-timing';

// A reply shown while it is written (docs/design/dingtalk-images-model-streaming.md §4): what is drawn, when, and how a card
// ends, on the events of a turn. dingtalk-progress.pg.spec.ts holds the messages that lead here, and that the reply arrives as without it.

process.env.PROVIDER_SECRET_KEY = 'dingtalk-progress-spec';
/** The card is drawn again after 10, 20, 40, 80 and then 150 ms; a silent turn is given up after 6 s, any after 36 s. */
process.env[DINGTALK_TEST_TIME_SCALE_ENV] = '100';

const SESSION = randomUUID();
const TURN = randomUUID();
const APP = {
  ownerId: 'owner', clientId: 'ding-a', clientSecretEnc: encryptSecret('secret'), robotCode: null, enabled: true, ownerStaffId: 'staff', quotaExceededAt: null as Date | null, liveReplies: true,
};
type Answer = { ok: true; messageKey: string | null } | { ok: false; kind: string; [more: string]: unknown };

function setUp(over: Partial<typeof APP> = {}, answers: { create?: Answer | undefined; redraw?: Answer } = {}) {
  const events = new Subject<unknown>();
  const updates = new Subject<unknown>();
  const rows = new Map<string, { postedAt?: Date; messageKey?: string | null }>();
  /** What was drawn: the words, or the card's last line. */
  const drawn: string[] = [];
  /** The streams that were opened, each by how many were open then. */
  const streams: number[] = [];
  const at: number[] = [];
  const turn = { status: 'IN_FLIGHT', outcome: null as string | null };
  let calling = 0;
  const draw = async (messages: unknown[], answer: Answer): Promise<Answer> => {
    assert.equal(++calling, 1, 'one call at a time');
    const text = JSON.stringify(messages);
    const words = /"content":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
    const line = /"text":"((?:Finished|Still|Thinking)[^"]*)"/.exec(text)?.[1];
    drawn.push([words, line].filter((part) => part !== undefined).join(' | '));
    at.push(Date.now());
    await sleep(2);
    calling--;
    return answer;
  };
  const prisma = {
    dingTalkApp: { findUnique: async () => ({ ...APP, ...over }) },
    session: { findFirst: async () => ({ title: 'Fix the export' }) },
    conversationTurn: { findUnique: async () => turn },
    dingTalkMessage: {
      create: async ({ data }: { data: { id: string; postedAt: Date } }) => void rows.set(data.id, { postedAt: data.postedAt }),
      updateMany: async ({ where, data }: { where: { id: string }; data: object }) => void Object.assign(rows.get(where.id)!, data),
      deleteMany: async ({ where }: { where: { id: string } }) => void rows.delete(where.id),
    },
  };
  const client = {
    sendCard: (_app: unknown, _staff: string, card: { messages: unknown[]; quiet?: boolean }) => {
      assert.equal(card.quiet, true);
      return draw(card.messages, answers.create ?? { ok: true, messageKey: 'card-1' });
    },
    redrawCard: (_app: unknown, _id: string, _update: string, messages: unknown[]) => draw(messages, answers.redraw ?? { ok: true, messageKey: null }),
    finishCard: (_app: unknown, _id: string, _update: string, messages: unknown[]) => draw(messages, { ok: true, messageKey: null }),
  };
  const progress = new DingTalkProgress(
    prisma as unknown as PrismaService,
    { streamForRun: () => defer(() => { streams.push(events.observers.length); return events; }), sessionUpdatesForRun: () => updates } as unknown as RealtimeService,
    { allowed: async () => true } as unknown as DingTalkAppService,
    client as unknown as DingTalkClient,
  );
  const follow = (turnId = TURN, liveReplies = true) => progress.follow({ id: 'app', liveReplies }, { conversationId: 'chat', staffId: 'staff' }, SESSION, turnId);
  const hear = (type: string, payload: object = {}, turnId: string | undefined = TURN) => events.next({ seq: 0, type, payload, turnId, ts: '' });
  const say = (text: string, turnId = TURN) => hear('text_delta', { text }, turnId);
  const until = async (what: string, probe: () => boolean) => {
    for (const deadline = Date.now() + 5_000; !probe(); await sleep(2)) assert.ok(Date.now() < deadline, `timed out waiting for ${what}: ${JSON.stringify(drawn)}`);
  };
  return { events, streams, updates, rows, drawn, at, turn, progress, follow, hear, say, until };
}
const THINKING = 'Thinking…';
const FINISHED = 'Finished. The reply is sent as a message.';
const STOPPED = 'Finished. Any reply is sent as a message.';
const WORKING = 'Still working. The reply is sent as a message.';

test('a card shows the first words, then what there is each time, and at the end only that the reply comes as a message', async () => {
  const s = setUp();
  s.follow();
  s.say('Look');
  s.say('ing');
  await s.until('the card', () => s.drawn.length === 1);
  s.say(' at it.');
  await s.until('a redraw', () => s.drawn.length === 2);
  assert.deepEqual([...s.rows.values()].map((r) => r.messageKey), ['card-1']);
  await sleep(60);
  assert.equal(s.drawn.length, 2, 'nothing new, nothing drawn');
  s.hear('assistant', { text: 'Looking at it.' });
  await sleep(60);
  assert.equal(s.drawn.length, 2, 'the words stay until there are new ones');
  s.say('Done.');
  await s.until('the next message', () => s.drawn.length === 3);
  s.hear('turn_end', { subtype: 'success' });
  await s.until('the end', () => s.drawn.length === 4);
  assert.deepEqual(s.drawn, ['Looking', 'Looking at it.', 'Done.', FINISHED]);
  assert.ok(!s.events.observed && !s.updates.observed, 'nothing is listened to any more');
});

test('the card is there from the first thought, without it, and the words take its place', async () => {
  for (const [type, payload] of [['thinking_delta', { text: 'hm' }], ['thinking_delta', { text: '' }], ['thinking', { text: '[redacted thinking]', redacted: true }]] as const) {
    const s = setUp();
    s.follow();
    s.hear(type, { ...payload, parentToolUseId: 'tool-1' });
    s.hear(type, payload, randomUUID());
    await sleep(20);
    assert.deepEqual(s.drawn, [], 'not for a sub-agent’s, nor another turn’s');
    s.hear(type, payload);
    await s.until('the card', () => s.drawn.length === 1);
    s.hear('thinking_delta', { text: 'more' });
    s.say('\n');
    await sleep(60);
    assert.equal(s.drawn.length, 1, 'thinking on is not drawn again');
    s.say('Done.');
    await s.until('the words', () => s.drawn.length === 2);
    s.hear('thinking_delta', { text: 'again' });
    await sleep(60);
    s.hear('turn_end', { subtype: 'success' });
    await s.until('the end', () => s.drawn.length === 3);
    assert.deepEqual(s.drawn, [THINKING, '\\nDone.', FINISHED], 'one card, and words stay once there are some');
  }

  const stopped = setUp();
  stopped.follow();
  stopped.hear('thinking_delta', { text: 'hm' });
  await stopped.until('the card', () => stopped.drawn.length === 1);
  stopped.hear('interrupt');
  await stopped.until('the end', () => stopped.drawn.length === 2);
  assert.deepEqual(stopped.drawn, [THINKING, STOPPED], 'no empty words above the line');
});

test('what is not of the turn’s own words is left out', async () => {
  const s = setUp();
  s.follow();
  s.say('another turn', randomUUID());
  s.hear('text_delta', { text: 'a sub-agent', parentToolUseId: 'tool-1' });
  s.say('\n');
  s.hear('turn_end', { subtype: 'success' }, randomUUID());
  await sleep(30);
  assert.deepEqual(s.drawn, []);
  s.say('Mine');
  await s.until('the card', () => s.drawn.length === 1);
  assert.equal(s.drawn[0], '\\nMine');
});

test('the stream is opened again when the turn is first heard of, so that the runner that got it knows it is watched', async () => {
  const s = setUp();
  s.follow();
  assert.deepEqual(s.streams, [0]);
  s.hear('user', {}, randomUUID());
  assert.deepEqual(s.streams, [0], 'not for another turn');
  s.hear('user', { text: 'Fix it' });
  assert.deepEqual([s.streams, s.events.observers.length], [[0, 1], 1], 'before the first one closed, which it then did');
  s.hear('system', { subtype: 'init' });
  s.say('On');
  s.say(' it.');
  assert.deepEqual(s.streams, [0, 1], 'once');
  await s.until('the card', () => s.drawn.length === 1);
  assert.deepEqual(s.drawn, ['On it.'], 'and nothing is heard twice');

  const live = setUp();
  live.follow();
  live.say('Already');
  live.hear('user', { text: 'Fix it' });
  assert.deepEqual(live.streams, [0], 'the words arrive as it is');
});

test('a turn started over begins again', async () => {
  const s = setUp();
  s.follow();
  s.say('Half a sen');
  await s.until('the card', () => s.drawn.length === 1);
  s.hear('system', { subtype: 'resumed' }, undefined);
  s.say('Once more');
  await s.until('a redraw', () => s.drawn.length === 2);
  assert.equal(s.drawn[1], 'Once more');
});

test('however a turn ends, its card says so once, and keeps the words unless the whole reply follows', async () => {
  const endings: Array<[string, (s: ReturnType<typeof setUp>) => void, string]> = [
    ['an interrupt', (s) => s.hear('interrupt'), `Words | ${STOPPED}`],
    ['a turn that failed', (s) => s.hear('turn_end', { subtype: 'error_during_execution' }), `Words | ${STOPPED}`],
    ['a session finalized', (s) => s.hear('status', { final: true }, undefined), `Words | ${STOPPED}`],
    ['a turn answered, told by the session alone', (s) => { Object.assign(s.turn, { status: 'ANSWERED', outcome: 'ANSWERED' }); s.updates.next({}); }, FINISHED],
    ['a turn failed, told by the session alone', (s) => { Object.assign(s.turn, { status: 'ANSWERED', outcome: 'FAILED' }); s.updates.next({}); }, `Words | ${STOPPED}`],
  ];
  await Promise.all(endings.map(async ([what, end, last]) => {
    const s = setUp();
    s.follow();
    s.say('Words');
    await s.until('the card', () => s.drawn.length === 1);
    s.updates.next({});
    s.hear('status', { status: 'RUNNING' });
    await sleep(20);
    assert.equal(s.drawn.length, 1, `${what}: still open`);
    end(s);
    await sleep(5);
    s.hear('turn_end', { subtype: 'success' });
    await s.until('the end', () => s.drawn.length === 2);
    await sleep(30);
    assert.deepEqual(s.drawn, ['Words', last], what);
  }));
});

test('a card is drawn again more and more slowly, twenty times at most', async () => {
  const s = setUp();
  s.follow();
  const writing = setInterval(() => s.say('x'), 3);
  await s.until('twenty redraws', () => s.drawn.length === 21);
  await sleep(200);
  clearInterval(writing);
  assert.equal(s.drawn.length, 21);
  const waits = s.at.slice(1).map((t, i) => t - s.at[i]);
  [10, 20, 40, 80, 150, 150].forEach((least, i) => assert.ok(waits[i] >= least - 2, `redraw ${i + 1} came after ${waits[i]} ms`));
  s.hear('turn_end', { subtype: 'success' });
  await s.until('the end', () => s.drawn.length === 22);
});

test('a refused redraw is left out, and none is made once the organization is over its quota', async () => {
  const busy = setUp({}, { redraw: { ok: false, kind: 'busy' } });
  const over = setUp({}, { redraw: { ok: false, kind: 'quota', code: 'q', message: '' } });
  for (const s of [busy, over]) {
    s.follow();
    s.say('a');
    await s.until('the card', () => s.drawn.length === 1);
    s.say('b');
    await s.until('a redraw', () => s.drawn.length === 2);
    s.say('c');
    await sleep(60);
    s.hear('turn_end', { subtype: 'success' });
    await s.until('the end', () => s.drawn.at(-1) === FINISHED);
  }
  assert.deepEqual(busy.drawn, ['a', 'ab', 'abc', FINISHED]);
  assert.deepEqual(over.drawn, ['a', 'ab', FINISHED]);
});

test('a card DingTalk did not make leaves no trace; one that may be there is drawn on and counts as posted', async () => {
  const refused = setUp({}, { create: { ok: false, kind: 'refused', code: 'x', message: '' } });
  refused.follow();
  refused.say('a');
  await refused.until('the attempt', () => refused.drawn.length === 1);
  refused.say('b');
  await refused.until('the end of it', () => !refused.events.observed);
  assert.deepEqual([refused.drawn, refused.rows.size], [['a'], 0]);

  const answers: { create: Answer | undefined } = { create: { ok: false, kind: 'busy' } };
  const busy = setUp({}, answers);
  busy.follow();
  busy.say('a');
  await busy.until('the attempt', () => busy.drawn.length === 1);
  answers.create = undefined;
  busy.say('b');
  await busy.until('the card', () => busy.rows.size === 1 && busy.drawn.length === 2);
  busy.hear('turn_end', { subtype: 'success' });
  await busy.until('the end', () => busy.drawn.length === 3);
  assert.deepEqual(busy.drawn, ['a', 'ab', FINISHED], 'tried again with the words there were by then');

  const unanswered = setUp({}, { create: { ok: false, kind: 'unknown', reason: 'no answer' } });
  unanswered.follow();
  unanswered.say('a');
  await unanswered.until('the attempt', () => unanswered.drawn.length === 1);
  unanswered.hear('turn_end', { subtype: 'success' });
  await unanswered.until('the end', () => unanswered.drawn.length === 2);
  assert.ok([...unanswered.rows.values()][0].postedAt);
});

test('no card while it is off, the app is, its owner is another, or the quota is used up', async () => {
  const off = setUp();
  off.follow(TURN, false);
  assert.ok(!off.events.observed);
  for (const over of [{ liveReplies: false }, { enabled: false }, { ownerStaffId: 'another' }, { quotaExceededAt: new Date() }]) {
    const s = setUp(over);
    s.follow();
    s.say('a');
    await s.until('the end of it', () => !s.events.observed);
    assert.deepEqual([s.drawn, s.rows.size], [[], 0], JSON.stringify(over));
  }
});

test('a silent turn is given up, fifty are followed at once, and a process that stops lets go of all', async () => {
  const s = setUp();
  s.follow();
  s.say('Running the tests');
  await s.until('the card', () => s.drawn.length === 1);
  await sleep(4_000);
  s.hear('thinking_delta', { text: 'hm' });
  await sleep(4_000);
  assert.equal(s.drawn.length, 1, 'one that thinks is not silent');
  await s.until('the end', () => s.drawn.length === 2);
  assert.deepEqual(s.drawn, ['Running the tests', `Running the tests | ${WORKING}`]);

  const turns = Array.from({ length: 51 }, () => randomUUID());
  turns.forEach((turnId) => s.follow(turnId));
  s.say('one too many', turns[50]);
  await sleep(30);
  assert.equal(s.drawn.length, 2);
  s.progress.onModuleDestroy();
  assert.ok(!s.events.observed && !s.updates.observed);
});
