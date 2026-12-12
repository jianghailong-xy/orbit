/**
 * Find in session for a guest (`GET /guest-sessions/:id/events/search`), held against the production apiserver —
 * `build/main.js`, the whole AppModule behind JwtAuthGuard — over a real PostgreSQL that `scripts/run-pg-spec.sh`
 * migrates from empty:
 *
 *   a guest finds a hit       over the whole history, older than the guest page's first window, in the owner's
 *                             EventSearchResponse shape, and each hit is a seq the guest's own paging can reach;
 *   not a guest: 404          a stranger, the owner (no guest of their own session), a removed guest, a guest who
 *                             left, and a live guest of a session in the Trash all meet the guest door's one 404;
 *   a hidden event is absent  events the guest's pages never return (live-only and non-replayable rows planted with
 *                             the same words) are not hits, and are not counted.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/session-guests/session-guests-search.pg.spec.ts
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { RunStatus } from '@orbit/shared';
import { type PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { NON_REPLAYABLE_EVENT_TYPES } from '../common/system-noise';
import { GUEST_SESSION_NOT_SHARED } from './session-guests.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** The words searched for: planted in shown and hidden events alike. */
const NEEDLE = `periwinkle-${RUN}`;
/** How many filler events push the oldest hit out of the guest page's first window (the tail's default 200). */
const FILLER = 260;

test('session guests: Find in session through the guest door', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
  });

  const person = async (label: string) => {
    const id = randomUUID();
    const email = `search-${label}-${RUN}-${id}@session-guests.invalid`;
    await db.user.create({ data: { id, email, name: `${label} ${RUN}`, passwordHash: 'x' } });
    return { id, email };
  };
  const owner = await person('owner');
  const guest = await person('guest');
  const stranger = await person('stranger');
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.runner.create({
    data: {
      id: runnerId, ownerId: owner.id, name: 'search-runner', tokenHash: `search-${runnerId}`,
      status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date(), capabilities: [], capabilitiesReportedAt: new Date(),
    },
  });
  await db.workspace.create({ data: { id: workspaceId, ownerId: owner.id, runnerId, name: `search ${RUN}`, enabled: true } });
  const session = async (title: string) => {
    const id = randomUUID();
    await db.session.create({
      data: {
        id, ownerId: owner.id, creatorId: owner.id, workspaceId, assignedRunnerId: runnerId, title, prompt: title,
        provider: 'claude', providerBuiltin: true, model: 'claude-opus-4-1', permissionMode: 'acceptEdits',
        dispatchOrigin: SessionDispatchOrigin.USER, turnState: turnStateOfWord(RunStatus.AWAITING_INPUT), numTurns: 1,
        engineTurnActive: false, runtimeSessionId: randomUUID(), startedAt: new Date(),
      },
    });
    return id;
  };

  const jwtSecret = `session-guests-search-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  const loginOf = (p: { id: string; email: string }) => jwt.signAsync({ sub: p.id, email: p.email });
  const [ownerLogin, guestLogin, strangerLogin] = await Promise.all([loginOf(owner), loginOf(guest), loginOf(stranger)]);
  server = await startApiserver(url, jwtSecret);
  const api = (method: string, path: string, bearer: string): Promise<Reply> => call(server!, method, `/api${path}`, bearer);
  const ok = (reply: Reply, what: string) => {
    assert.ok(reply.status >= 200 && reply.status < 300, `${what} answered ${reply.status}: ${reply.text}`);
    return reply;
  };
  const invite = async (sessionId: string) =>
    ok(await call(server!, 'POST', `/api/sessions/${sessionId}/guests`, ownerLogin, { email: guest.email }), 'inviting');
  const search = (sessionId: string, bearer: string, q = NEEDLE) =>
    api('GET', `/guest-sessions/${sessionId}/events/search?q=${encodeURIComponent(q)}`, bearer);

  // ── the session: an old hit, a long middle, a recent hit, and the same words in every hidden kind of event ──
  const sessionId = await session('find for guests');
  let seq = 0;
  const rows: { sessionId: string; seq: number; type: string; payload: object }[] = [];
  const add = (type: string, payload: object) => {
    seq += 1;
    rows.push({ sessionId, seq, type, payload });
    return seq;
  };
  const oldHit = add('assistant', { text: `The oldest mention of ${NEEDLE} is here.` });
  const toolHit = add('tool_use', { id: `tu-${RUN}`, name: 'Bash', input: { command: `grep ${NEEDLE} notes.txt` } });
  for (let i = 0; i < FILLER; i++) add('assistant', { text: `filler ${i}` });
  const hidden = NON_REPLAYABLE_EVENT_TYPES.map((type) => add(type, { text: `hidden ${NEEDLE}`, content: `hidden ${NEEDLE}`, message: `hidden ${NEEDLE}` }));
  // A progress ping (notNoiseSql's noise) carrying nothing but its own keys: never shown, and has no words to match.
  add('system', { subtype: 'progress', model: NEEDLE });
  const newHit = add('assistant', { text: `And ${NEEDLE} again, recently.` });
  await db.runEvent.createMany({ data: rows as never });
  await invite(sessionId);

  await t.test('a guest finds a hit: the whole history, the owner\'s response shape, each hit reachable through the guest door', async () => {
    const reply = ok(await search(sessionId, guestLogin), 'the guest\'s search');
    const body = reply.json as { q: string; total: number; hits: { seq: number; type: string; toolName: string | null; ts: string; snippet: string }[] };
    assert.equal(body.q, NEEDLE);
    assert.deepEqual(body.hits.map((h) => h.seq), [newHit, toolHit, oldHit], 'newest first, the oldest hit included');
    assert.equal(body.total, 3);
    assert.equal(body.hits[1]!.toolName, 'Bash');
    assert.ok(body.hits.every((h) => h.snippet.includes(NEEDLE)), 'each snippet carries the words');
    assert.deepEqual(Object.keys(body).sort(), Object.keys(ok(await api('GET', `/sessions/${sessionId}/events/search?q=${NEEDLE}`, ownerLogin), 'the owner\'s search').json).sort(), 'the owner\'s shape');

    // The oldest hit is not in the guest page's first window, and the guest door's own paging reaches it.
    const root = ok(await api('GET', `/guest-sessions/${sessionId}`, guestLogin), 'the guest page').json as { events: { seq: number }[]; hasMore: boolean };
    assert.ok(root.hasMore && !root.events.some((e) => e.seq === oldHit), 'the oldest hit is older than the loaded tail');
    const older = ok(await api('GET', `/guest-sessions/${sessionId}/events?before=${root.events[0]!.seq}&limit=500`, guestLogin), 'paging back').json as { events: { seq: number }[] };
    assert.ok(older.events.some((e) => e.seq === oldHit), 'paging back reaches the oldest hit');
    for (const hit of body.hits) ok(await api('GET', `/guest-sessions/${sessionId}/events/${hit.seq}`, guestLogin), `event ${hit.seq} whole`);

    const none = ok(await search(sessionId, guestLogin, `nothing-like-this-${RUN}`), 'a miss').json;
    assert.deepEqual(none, { q: `nothing-like-this-${RUN}`, total: 0, hits: [] });
  });

  await t.test('a hidden event is not returned: none of the events the guest\'s pages leave out is a hit or counted', async () => {
    const body = ok(await search(sessionId, guestLogin, `hidden ${NEEDLE}`), 'searching the hidden words').json as { total: number; hits: { seq: number }[] };
    assert.deepEqual(body.hits, [], `no hidden event (${hidden.join(', ')}) is a hit`);
    assert.equal(body.total, 0);
    for (const s of hidden) {
      const whole = await api('GET', `/guest-sessions/${sessionId}/events/${s}`, guestLogin);
      assert.equal(whole.status, 404, `event ${s} is hidden from the guest door too`);
    }
  });

  await t.test('not a guest: 404, as a session that does not exist', async () => {
    const asAbsent = async (sid: string, bearer: string, who: string) => {
      const reply = await search(sid, bearer);
      const absent = await search(randomUUID(), bearer);
      assert.equal(reply.status, 404, `${who} answered ${reply.status}: ${reply.text}`);
      assert.equal(reply.json.message, GUEST_SESSION_NOT_SHARED, who);
      assert.deepEqual(reply.json, absent.json, `${who}: exactly as a session that does not exist`);
      assert.ok(!reply.text.includes(NEEDLE), `${who}: no hit leaks`);
    };
    await asAbsent(sessionId, strangerLogin, 'a stranger');
    await asAbsent(sessionId, ownerLogin, 'the owner, who is no guest of their own session');

    const removed = await session('removed');
    await db.runEvent.create({ data: { sessionId: removed, seq: 1, type: 'assistant', payload: { text: NEEDLE } } });
    await invite(removed);
    ok(await search(removed, guestLogin), 'while invited');
    ok(await call(server!, 'DELETE', `/api/sessions/${removed}/guests/${guest.id}`, ownerLogin), 'removing');
    await asAbsent(removed, guestLogin, 'a removed guest');

    const left = await session('left');
    await db.runEvent.create({ data: { sessionId: left, seq: 1, type: 'assistant', payload: { text: NEEDLE } } });
    await invite(left);
    ok(await api('POST', `/guest-sessions/${left}/leave`, guestLogin), 'leaving');
    await asAbsent(left, guestLogin, 'a guest who left');

    const trashed = await session('trashed');
    await db.runEvent.create({ data: { sessionId: trashed, seq: 1, type: 'assistant', payload: { text: NEEDLE } } });
    await invite(trashed);
    ok(await api('DELETE', `/sessions/${trashed}`, ownerLogin), 'moving the session to the Trash');
    await asAbsent(trashed, guestLogin, 'a live guest of a session in the Trash');
  });
});
