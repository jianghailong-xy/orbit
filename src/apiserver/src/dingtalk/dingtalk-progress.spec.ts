import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Subject, defer } from 'rxjs';
import { encryptSecret } from '../providers/provider-crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import type { DingTalkAppService } from './dingtalk-app.service';
import type { DingTalkClient } from './dingtalk-client';
import type { DingTalkOutboxService } from './dingtalk-outbox';
import { DingTalkProgress } from './dingtalk-progress';
import { DINGTALK_TEST_TIME_SCALE_ENV } from './dingtalk-timing';

// Live status reactions and cards in DingTalk direct chats and groups (migration 2552).
// dingtalk-progress.pg.spec.ts tests the full apiserver + PostgreSQL + outbox in-place finalization loop.

process.env.PROVIDER_SECRET_KEY = 'dingtalk-progress-spec';
/** The card is drawn again after 10, 20, 40, 80 and then 150 ms; a silent turn is given up after 6 s. */
process.env[DINGTALK_TEST_TIME_SCALE_ENV] = '100';

const SESSION = randomUUID();
const TURN = randomUUID();
const APP = {
  ownerId: 'owner', clientId: 'ding-a', clientSecretEnc: encryptSecret('secret'), robotCode: null,
  enabled: true, ownerStaffId: 'staff', quotaExceededAt: null as Date | null, liveReplies: true, showOrbit: true,
};
type Answer = { ok: true; messageKey: string | null } | { ok: false; kind: string; [more: string]: unknown };

function setUp(
  over: Partial<typeof APP> = {},
  answers: { create?: Answer | undefined; redraw?: Answer; emotion?: Answer; queuedOutbox?: number; groupEnabled?: boolean } = {},
) {
  const events = new Subject<unknown>();
  const updates = new Subject<unknown>();
  const rows = new Map<string, { postedAt?: Date; messageKey?: string | null }>();
  const inbound = { emotionState: null as string | null, cardState: null as string | null };
  const drawn: string[] = [];
  const targets: unknown[] = [];
  const emotions: string[] = [];
  const streams: number[] = [];
  const at: number[] = [];
  let kicks = 0;
  const turn = { status: 'IN_FLIGHT', outcome: null as string | null };
  let calling = 0;
  const draw = async (messages: unknown[], answer: Answer): Promise<Answer> => {
    assert.equal(++calling, 1, 'one card call at a time');
    const text = JSON.stringify(messages);
    const words = /"id":"words","component":"Markdown","content":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
    const state = /"id":"state","component":"Text","variant":"caption","maxLine":\d+,"text":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
    drawn.push([words, state].filter((part) => part !== undefined).join(' | '));
    at.push(Date.now());
    await sleep(2);
    calling--;
    return answer;
  };
  const prisma = {
    user: { findUnique: async () => ({ preferences: { uiLanguage: 'en' } }) },
    clientVersion: { findFirst: async () => null },
    dingTalkApp: { findUnique: async () => ({ ...APP, ...over }) },
    dingTalkChatRoute: {
      count: async () => (answers.groupEnabled === false ? 0 : 1),
      updateMany: async () => ({ count: 1 }),
    },
    dingTalkInboundEvent: {
      findUnique: async () => ({ cardState: inbound.cardState }),
    },
    dingTalkOutbox: {
      count: async () => answers.queuedOutbox ?? 0,
    },
    session: { findFirst: async () => ({ title: 'Fix the export' }) },
    conversationTurn: { findUnique: async () => turn },
    dingTalkMessage: {
      createMany: async ({ data }: { data: Array<{ id: string; postedAt: Date }> }) => {
        for (const row of data) if (!rows.has(row.id)) rows.set(row.id, { postedAt: row.postedAt });
      },
      updateMany: async ({ where, data }: { where: { id: string }; data: object }) => {
        if (rows.has(where.id)) Object.assign(rows.get(where.id)!, data);
      },
      deleteMany: async ({ where }: { where: { id: string } }) => void rows.delete(where.id),
    },
    $executeRaw: async (...args: unknown[]) => {
      const { text: sql } = renderRawQuery(args);
      if (sql.includes(`SET "emotion_state" = 'SET'`)) {
        if (inbound.emotionState !== null) return 0;
        inbound.emotionState = 'SET';
        return 1;
      }
      if (sql.includes(`SET "emotion_state" = NULL`)) {
        if (inbound.emotionState !== 'SET') return 0;
        inbound.emotionState = null;
        return 1;
      }
      if (sql.includes(`SET "emotion_state" = 'CLEARED'`)) {
        if (inbound.emotionState !== 'SET') return 0;
        inbound.emotionState = 'CLEARED';
        return 1;
      }
      if (sql.includes(`SET "card_state" = 'CREATING'`)) {
        if (inbound.cardState !== null) return 0;
        inbound.cardState = 'CREATING';
        return 1;
      }
      if (sql.includes(`SET "card_state" = 'LIVE'`)) {
        inbound.cardState = 'LIVE';
        return 1;
      }
      if (sql.includes(`SET "card_state" = 'UNSURE'`)) {
        inbound.cardState = 'UNSURE';
        return 1;
      }
      if (sql.includes(`SET "card_state" = NULL`)) {
        inbound.cardState = null;
        return 1;
      }
      if (sql.includes(`SET "card_state" = 'NONE'`)) {
        inbound.cardState = 'NONE';
        return 1;
      }
      if (sql.includes(`SET "card_state" = 'FINISHED'`)) {
        if (inbound.cardState !== 'LIVE' && inbound.cardState !== 'UNSURE') return 0;
        inbound.cardState = 'FINISHED';
        return 1;
      }
      return 1;
    },
  };
  const client = {
    sendCard: (_app: unknown, target: unknown, card: { messages: unknown[]; quiet?: boolean }) => {
      assert.equal(card.quiet, true);
      targets.push(target);
      return draw(card.messages, answers.create ?? { ok: true, messageKey: 'card-1' });
    },
    redrawCard: (_app: unknown, _id: string, _update: string, messages: unknown[]) => draw(messages, answers.redraw ?? { ok: true, messageKey: null }),
    finishCard: (_app: unknown, _id: string, _update: string, messages: unknown[]) => draw(messages, { ok: true, messageKey: null }),
    replyEmotion: async (_app: unknown, chat: string, msgId: string) => {
      emotions.push(`reply:${chat}:${msgId}`);
      return answers.emotion ?? { ok: true };
    },
    recallEmotion: async (_app: unknown, chat: string, msgId: string) => {
      emotions.push(`recall:${chat}:${msgId}`);
      return { ok: true };
    },
  };
  const outbox = { kick: () => { kicks++; } } as unknown as DingTalkOutboxService;
  const progress = new DingTalkProgress(
    prisma as unknown as PrismaService,
    { streamForRun: () => defer(() => { streams.push(events.observers.length); return events; }), sessionUpdatesForRun: () => updates } as unknown as RealtimeService,
    { allowed: async () => true } as unknown as DingTalkAppService,
    client as unknown as DingTalkClient,
    outbox,
  );
  const follow = (turnId = TURN, liveReplies = true, chat: 'DIRECT' | 'GROUP' = 'DIRECT') =>
    progress.follow(
      { id: 'app', liveReplies },
      { id: randomUUID(), msgId: 'msg-1', conversationId: 'chat', staffId: 'staff' },
      SESSION,
      turnId,
      chat,
    );
  const hear = (type: string, payload: object = {}, turnId: string | undefined = TURN) => events.next({ seq: 0, type, payload, turnId, ts: '' });
  const say = (text: string, turnId = TURN) => hear('text_delta', { text }, turnId);
  const until = async (what: string, probe: () => boolean) => {
    for (const deadline = Date.now() + 5_000; !probe(); await sleep(2)) assert.ok(Date.now() < deadline, `timed out waiting for ${what}: ${JSON.stringify(drawn)}`);
  };
  return { events, streams, updates, rows, inbound, drawn, targets, emotions, at, turn, kicks: () => kicks, progress, follow, hear, say, until };
}

test('attaches thinking emotion, posts an immediate status card, updates through tools/approvals/words, and hands off to outbox when queued', async () => {
  const s = setUp({}, { queuedOutbox: 1 });
  s.follow(TURN, true, 'GROUP');
  await s.until('initial card and emotion', () => s.drawn.length === 1 && s.emotions.length === 1);
  assert.deepEqual(s.targets, [{ groupConversationId: 'chat' }]);
  assert.deepEqual(s.emotions, ['reply:chat:msg-1']);
  assert.equal(s.drawn[0], 'Working…');

  s.hear('tool_use', { id: 'tu-1', name: 'Bash', input: { command: 'grep SECRET /etc/shadow' } });
  await s.until('tool count redraw', () => s.drawn.length === 2);
  assert.match(s.drawn[1], /ran 1 shell command/);
  assert.doesNotMatch(s.drawn[1], /SECRET|shadow/, 'never leaks tool input into group card');

  s.hear('approval_request', { id: 'ap-1', toolName: 'Bash' }, undefined);
  await s.until('approval waiting redraw', () => s.drawn.length === 3);
  assert.match(s.drawn[2], /Waiting for the bot owner to confirm permission…/);

  s.hear('approval_resolved', { id: 'ap-1', behavior: 'allow' }, undefined);
  s.say('All good.');
  await s.until('streamed words redraw', () => s.drawn.length === 4);
  assert.match(s.drawn[3], /^All good\. \| Writing… · ran 1 shell command$/);

  s.hear('turn_end', { subtype: 'success' });
  await s.until('watcher unsubscribed', () => !s.events.observed && !s.updates.observed);
  await sleep(40);
  assert.equal(s.drawn.length, 4, 'outbox owns the final finishCard when a reply row is queued');
  assert.ok(s.kicks() >= 2);
});

test('closes the card and recalls the emotion itself when a turn ends without an outbox row', async () => {
  const endings: Array<[string, (s: ReturnType<typeof setUp>) => void, RegExp]> = [
    ['an interrupt', (s) => s.hear('interrupt'), /^Words \| Stopped\.$/],
    ['a failed turn without outbox row', (s) => s.hear('turn_end', { subtype: 'error_during_execution' }), /^Words \| Stopped\.$/],
    ['a finalized session', (s) => s.hear('status', { final: true }, undefined), /^Words \| Stopped\.$/],
    ['a turn failed on session update alone', (s) => { Object.assign(s.turn, { status: 'ANSWERED', outcome: 'FAILED' }); s.updates.next({}); }, /^Words \| Stopped\.$/],
  ];
  for (const [what, end, expected] of endings) {
    const s = setUp({}, { queuedOutbox: 0 });
    s.follow();
    await s.until('initial card', () => s.drawn.length === 1);
    s.say('Words');
    await s.until('words drawn', () => s.drawn.length === 2);
    end(s);
    await s.until(`${what}: closed`, () => s.drawn.length === 3 && s.emotions.includes('recall:chat:msg-1'));
    assert.match(s.drawn[2], expected, what);
    assert.equal(s.inbound.cardState, 'FINISHED', what);
    assert.equal(s.inbound.emotionState, 'CLEARED', what);
  }
});

test('the stream is opened again when the turn is first heard of, and other turns or sub-agents are ignored', async () => {
  const s = setUp({}, { queuedOutbox: 1 });
  s.follow();
  await s.until('initial card', () => s.drawn.length === 1);
  assert.deepEqual(s.streams, [0]);
  s.hear('user', {}, randomUUID());
  assert.deepEqual(s.streams, [0], 'not for another turn');
  s.hear('tool_use', { name: 'Bash' }, randomUUID());
  s.hear('text_delta', { text: 'a sub-agent', parentToolUseId: 'tool-1' });
  await sleep(40);
  assert.equal(s.drawn.length, 1, 'nothing of another turn or sub-agent drawn');

  s.hear('user', { text: 'Fix it' });
  assert.deepEqual([s.streams, s.events.observers.length], [[0, 1], 1]);
  s.say('On it.');
  await s.until('words drawn', () => s.drawn.length === 2);
  assert.match(s.drawn[1], /^On it\. \| Writing…$/);
  s.hear('turn_end', { subtype: 'success' });
});

test('a card is drawn again more and more slowly, twenty redraws at most', async () => {
  const s = setUp({}, { queuedOutbox: 1 });
  s.follow();
  await s.until('initial card', () => s.drawn.length === 1);
  const writing = setInterval(() => s.say('x'), 3);
  await s.until('twenty redraws', () => s.drawn.length === 21);
  await sleep(200);
  clearInterval(writing);
  assert.equal(s.drawn.length, 21);
  const waits = s.at.slice(1).map((t, i) => t - s.at[i]);
  [10, 20, 40, 80, 150, 150].forEach((least, i) => assert.ok(waits[i] >= least - 2, `redraw ${i + 1} came after ${waits[i]} ms`));
  s.hear('turn_end', { subtype: 'success' });
});

test('a refused card leaves card_state NONE and recalls the emotion when stopped; a busy create retries', async () => {
  const refused = setUp({}, { create: { ok: false, kind: 'refused', code: 'x', message: '' }, queuedOutbox: 0 });
  refused.follow();
  await refused.until('the refused attempt', () => refused.inbound.cardState === 'NONE');
  assert.equal(refused.rows.size, 0);
  refused.hear('interrupt');
  await refused.until('emotion recalled', () => refused.emotions.includes('recall:chat:msg-1'));

  const answers: { create: Answer | undefined; queuedOutbox: number } = { create: { ok: false, kind: 'busy' }, queuedOutbox: 1 };
  const busy = setUp({}, answers);
  busy.follow();
  await busy.until('first busy attempt', () => busy.drawn.length === 1);
  answers.create = undefined;
  busy.say('Ready');
  await busy.until('retried create succeeded', () => busy.rows.size === 1 && busy.inbound.cardState === 'LIVE');
  busy.hear('turn_end', { subtype: 'success' });
});

test('no card or emotion while off, app disabled, group off, wrong direct sender, or over quota', async () => {
  const off = setUp();
  off.follow(TURN, false);
  assert.ok(!off.events.observed);

  for (const [over, extra, chat] of [
    [{ liveReplies: false }, {}, 'DIRECT'],
    [{ enabled: false }, {}, 'DIRECT'],
    [{ ownerStaffId: 'another' }, {}, 'DIRECT'],
    [{ quotaExceededAt: new Date() }, {}, 'DIRECT'],
    [{}, { groupEnabled: false }, 'GROUP'],
  ] as const) {
    const s = setUp(over, extra);
    s.follow(TURN, true, chat);
    await sleep(30);
    s.hear('interrupt');
    await s.until('unsubscribed', () => !s.events.observed);
    assert.deepEqual([s.drawn, s.rows.size, s.emotions], [[], 0, []], JSON.stringify([over, extra, chat]));
  }
});
