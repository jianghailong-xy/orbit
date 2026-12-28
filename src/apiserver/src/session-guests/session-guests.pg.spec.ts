/**
 * Session guests, the server core (docs/session-guests-design.md §3–§7, task G1), held against the production
 * apiserver — `build/main.js`, the whole AppModule behind JwtAuthGuard — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   (1) the owner invites an account by email; the guest posts a turn through `POST /guest-sessions/:id/turns`; the
 *       conversation_turn row has external sender ORBIT_GUEST with the guest's name, the session row's
 *       last_user_from_external_* names the guest, one `session.guest.turn` activity row is written, and the guest's
 *       `GET /guest-sessions` lists the session;
 *   (2) a guest turn to an ended session resumes it, and its permission mode, model and provider stay as they were;
 *   (3) with the owner's translation on and DeepSeek failing, the guest's own held message is retried and sent as
 *       written through the guest door; another guest, the owner's own held message and a removed guest get 404, and
 *       the owner's own doors still act. Throughout, the guest reads that held message and its translation state on
 *       `GET /guest-sessions/:id/turns`, and the guest's stream says `guest_turns_changed` each time it changes; the
 *       other guest reads none of it and is told nothing, a session link's stream is told nothing, and the owner's own
 *       held message is in no guest's read and tells no guest's stream anything;
 *   (4) removing a guest, and a guest leaving, withdraw that guest's HELD turns — TRANSLATING and FAILED — and a
 *       translation that answers afterwards delivers nothing;
 *   (5) the guest's `DELETE /guest-sessions/:id/turns/:turnId` withdraws their own held message, TRANSLATING and
 *       FAILED, and another guest's DELETE of it is the guest door's 404;
 *   (6) a session no runner has taken yet: the guest door lists the messages waiting to be delivered (`queued`) —
 *       the owner's opening with its image, then the owner's next message — on the page and on the `events?after=`
 *       read, leaves out a guest's message (theirs alone until delivered), a `!` command and Orbit's own turns, drops a
 *       message once its echo is in the transcript, and the public link to the same session carries no queue.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/session-guests/session-guests.pg.spec.ts
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import { RunEventType, toUuid, type GuestQueuedTurn } from '@orbit/shared';
import { type PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { RunStatus } from '@orbit/shared';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { GUEST_NO_ACCOUNT, GUEST_SESSION_NOT_SHARED, GUEST_TURN_ACTIVITY } from './session-guests.service';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { openStream, type HeldStream } from '../test-support/sse-client';
import { WORD_SELECT, wordOf } from '../test-support/session-word';
import { openingTurnId } from '../sessions/orbit-authored-turn';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

test('session guests: invite by email, a guest turn as ORBIT_GUEST, Shared with me, and resume of an ended session', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  // DeepSeek, stubbed: the apiserver is its own process, so it is pointed here (DEEPSEEK_BASE_URL). The translator is
  // refused (400: one try, nothing counted toward its circuit breaker) until `translation` is set. While
  // `translationGate` stands, a translator request the stub has taken waits on it before answering — a translation
  // in flight the test can hold across an invitation's end and let answer afterwards.
  let translation: string | undefined;
  let translationGate: Promise<void> | null = null;
  let translationsTaken = 0;
  let translationsAnswered = 0;
  const deepSeek = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (translation === undefined || !body.includes('You are a translator.')) {
        res.writeHead(400).end();
        return;
      }
      translationsTaken += 1;
      void (translationGate ?? Promise.resolve()).then(() => {
        translationsAnswered += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: translation } }] }));
      });
    });
  });
  await new Promise<void>((resolve) => deepSeek.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await server?.stop();
    deepSeek.close();
    await db.$disconnect().catch(() => undefined);
  });

  // The owner, with a runner online and a workspace; the guest; and a third account nobody invited.
  const person = async (label: string) => {
    const id = randomUUID();
    const email = `guests-${label}-${RUN}-${id}@session-guests.invalid`;
    await db.user.create({ data: { id, email, name: `${label[0]!.toUpperCase()}${label.slice(1)} ${RUN}`, passwordHash: 'x' } });
    return { id, email, name: `${label[0]!.toUpperCase()}${label.slice(1)} ${RUN}` };
  };
  const owner = await person('owner');
  const guest = await person('alice');
  const stranger = await person('stranger');
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.runner.create({
    data: {
      id: runnerId, ownerId: owner.id, name: 'guests-runner', tokenHash: `guests-${runnerId}`,
      status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date(), capabilities: [], capabilitiesReportedAt: new Date(),
    },
  });
  await db.workspace.create({ data: { id: workspaceId, ownerId: owner.id, runnerId, name: `guests ${RUN}`, enabled: true } });

  /** A session of the owner's that has run a turn: waiting for its next message, or ended. */
  const session = async (title: string, status: RunStatus) => {
    const id = randomUUID();
    await db.session.create({
      data: {
        id, ownerId: owner.id, creatorId: owner.id, workspaceId, assignedRunnerId: runnerId, title, prompt: title,
        provider: 'claude', providerBuiltin: true, model: 'claude-opus-4-1', permissionMode: 'acceptEdits',
        dispatchOrigin: SessionDispatchOrigin.USER, turnState: turnStateOfWord(status), numTurns: 1, engineTurnActive: false,
        runtimeSessionId: randomUUID(), startedAt: new Date(),
        ...(status === RunStatus.CANCELLED ? { finishedAt: new Date(), endReason: 'USER_ENDED' } : {}),
      },
    });
    return id;
  };

  const jwtSecret = `session-guests-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  const loginOf = (p: { id: string; email: string }) => jwt.signAsync({ sub: p.id, email: p.email });
  const [ownerLogin, guestLogin, strangerLogin] = await Promise.all([loginOf(owner), loginOf(guest), loginOf(stranger)]);
  server = await startApiserver(url, jwtSecret, {
    DEEPSEEK_API_KEY: 'test-key', DEEPSEEK_BASE_URL: `http://127.0.0.1:${(deepSeek.address() as AddressInfo).port}`,
  });
  const api = (method: string, path: string, bearer: string, body?: unknown): Promise<Reply> =>
    call(server!, method, `/api${path}`, bearer, body);
  const ok = (reply: Reply, what: string) => {
    assert.ok(reply.status >= 200 && reply.status < 300, `${what} answered ${reply.status}: ${reply.text}`);
    return reply;
  };
  const turnRow = (sessionId: string, clientTurnId: string) => db.conversationTurn.findUniqueOrThrow({
    where: { sessionId_clientTurnId: { sessionId, clientTurnId } },
    select: { id: true, kind: true, content: true, externalSenderSource: true, externalSenderId: true, externalSenderName: true },
  });
  /** The turn row once its translation reaches `state`, as (3)'s `until` reads it. */
  const untilTurnState = async (id: string, state: string) => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const row = await db.conversationTurn.findUniqueOrThrow({
        where: { id }, select: { status: true, translationState: true },
      });
      if (row.translationState === state) return row;
      assert.ok(Date.now() < deadline, `the turn stayed ${row.translationState}, not ${state}`);
      await sleep(50);
    }
  };
  /** The stub once it has taken (or answered) `n` translator requests, or a failure saying it never did. */
  const untilStub = async (read: () => number, n: number, what: string) => {
    const deadline = Date.now() + 30_000;
    while (read() < n) {
      assert.ok(Date.now() < deadline, what);
      await sleep(50);
    }
  };
  /**
   * A withdrawn held turn stays withdrawn as the translator's late answer lands: two seconds of the row staying
   * gone, and nothing queued for the runner (releaseHeldTurn only acts on a HELD row, so there is nothing to release).
   */
  const assertStaysWithdrawn = async (sessionId: string, id: string) => {
    for (let i = 0; i < 40; i++) {
      await sleep(50);
      assert.equal(await db.conversationTurn.count({ where: { id } }), 0, 'the late translation did not resurrect the withdrawn turn');
    }
    assert.equal(
      await db.conversationTurn.count({ where: { sessionId, status: { in: ['PENDING', 'IN_FLIGHT'] } } }), 0,
      'nothing was delivered to the runner',
    );
  };

  await t.test('(1) the owner invites by email; the guest turn is ORBIT_GUEST with the guest name, on the turn and the row; Shared with me lists it', async () => {
    const sessionId = await session('a live conversation', RunStatus.AWAITING_INPUT);

    // An email no account uses is refused, and nothing is written.
    const unknown = await api('POST', `/sessions/${sessionId}/guests`, ownerLogin, { email: `nobody-${RUN}@session-guests.invalid` });
    assert.equal(unknown.status, 404, unknown.text);
    assert.equal(unknown.json.message, GUEST_NO_ACCOUNT);
    // Nor can the owner invite themselves.
    const self = await api('POST', `/sessions/${sessionId}/guests`, ownerLogin, { email: owner.email });
    assert.equal(self.status, 400, self.text);
    assert.equal(await db.sessionGuest.count({ where: { sessionId } }), 0, 'a refused invitation writes nothing');

    // Before the invitation the guest door is the one 404.
    const before = await api('POST', `/guest-sessions/${sessionId}/turns`, guestLogin, { clientTurnId: randomUUID(), content: 'hi' });
    assert.equal(before.status, 404, before.text);
    assert.equal(before.json.message, GUEST_SESSION_NOT_SHARED);

    // The email is matched as the account signs in with it, whatever its case.
    const invited = ok(await api('POST', `/sessions/${sessionId}/guests`, ownerLogin, { email: guest.email.toUpperCase() }), 'inviting');
    assert.deepEqual(invited.json.guests.map((g: { name: string }) => g.name), [guest.name]);
    assert.equal(invited.json.guests[0].opened, false);
    // Inviting again changes nothing.
    ok(await api('POST', `/sessions/${sessionId}/guests`, ownerLogin, { email: guest.email }), 'inviting again');
    assert.equal(await db.sessionGuest.count({ where: { sessionId, removedAt: null } }), 1);

    // Shared with me, and the guest page.
    const shared = ok(await api('GET', '/guest-sessions', guestLogin), 'Shared with me');
    assert.deepEqual(shared.json.sessions.map((s: { id: string }) => toUuid(s.id)), [sessionId]);
    assert.equal(shared.json.sessions[0].title, 'a live conversation');
    assert.equal(shared.json.sessions[0].ownerName, owner.name);
    const page = ok(await api('GET', `/guest-sessions/${sessionId}`, guestLogin), 'the guest page');
    assert.equal(page.json.title, 'a live conversation');
    assert.equal(page.json.ownerName, owner.name);
    assert.ok(Array.isArray(page.json.events));
    assert.equal(page.json.waitingOnOwner, false, 'nothing waits on the owner yet');
    ok(await api('GET', `/guest-sessions/${sessionId}/events?after=0`, guestLogin), 'the guest page following');

    // An image a turn carried reaches the guest through the door, as the owner's own `/attachments/:id` does not;
    // a stranger is refused it, and a file of another session is not this door's to open.
    const image = Buffer.from(`png-${RUN}`);
    const attachment = await db.attachment.create({
      data: { ownerId: owner.id, sessionId, mimeType: 'image/png', sizeBytes: image.length, data: image },
      select: { id: true },
    });
    const elsewhere = await db.attachment.create({
      data: { ownerId: owner.id, sessionId: await session('another conversation', RunStatus.AWAITING_INPUT), mimeType: 'image/png', sizeBytes: image.length, data: image },
      select: { id: true },
    });
    const bytes = ok(await api('GET', `/guest-sessions/${sessionId}/attachments/${attachment.id}`, guestLogin), 'the guest reading an image');
    assert.equal(bytes.text, image.toString());
    assert.match(String(bytes.headers['content-type']), /^image\/png/);
    assert.equal((await api('GET', `/attachments/${attachment.id}`, guestLogin)).status, 404, 'the owner route stays the owner’s');
    const strangerImage = await api('GET', `/guest-sessions/${sessionId}/attachments/${attachment.id}`, strangerLogin);
    assert.equal(strangerImage.status, 404, strangerImage.text);
    assert.equal(strangerImage.json.message, GUEST_SESSION_NOT_SHARED);
    assert.equal((await api('GET', `/guest-sessions/${sessionId}/attachments/${elsewhere.id}`, guestLogin)).status, 404);

    const link = ok(await api('POST', `/sessions/${sessionId}/share`, ownerLogin), 'sharing publicly');
    const publicWaiting = async (expected: boolean) => {
      for (const suffix of ['', '/events?after=0']) {
        const reply = ok(await api('GET', `/shared/${link.json.shareToken}${suffix}`, ''), 'the public waiting state');
        assert.equal(reply.json.waitingOnOwner, expected);
        assert.ok(!reply.text.includes(`secret-${RUN}`), 'the public link never carries what the card asks');
      }
    };
    await publicWaiting(false);

    // A card pending for the owner: the guest page is told the agent waits on them, and nothing of what it asks.
    const card = await db.approval.create({
      data: { sessionId, toolName: 'Bash', input: { command: `secret-${RUN}` }, status: 'PENDING' },
      select: { id: true },
    });
    const waiting = ok(await api('GET', `/guest-sessions/${sessionId}/events?after=0`, guestLogin), 'following while it waits');
    assert.equal(waiting.json.waitingOnOwner, true);
    await publicWaiting(true);
    assert.ok(!waiting.text.includes(`secret-${RUN}`), 'what the card asks stays the owner’s');
    assert.equal(ok(await api('GET', `/guest-sessions/${sessionId}`, guestLogin), 'the guest page while it waits').json.waitingOnOwner, true);
    await db.approval.update({ where: { id: card.id }, data: { status: 'ALLOWED' } });
    await publicWaiting(false);
    assert.equal(ok(await api('GET', `/guest-sessions/${sessionId}/events?after=0`, guestLogin), 'following after the answer').json.waitingOnOwner, false);

    // The owner's list marks the session as having guests (the two-person icon).
    const listRow = async () => {
      const list = ok(await api('GET', `/sessions?workspaceId=${workspaceId}`, ownerLogin), "the owner's list");
      const rows: { id: string; hasGuests: boolean }[] = Array.isArray(list.json) ? list.json : list.json.items;
      return rows.find((r) => toUuid(r.id) === sessionId);
    };
    assert.equal((await listRow())?.hasGuests, true);

    // The stranger sees none of it.
    const strangerList = ok(await api('GET', '/guest-sessions', strangerLogin), "the stranger's Shared with me");
    assert.deepEqual(strangerList.json.sessions, []);
    const strangerPage = await api('GET', `/guest-sessions/${sessionId}`, strangerLogin);
    assert.equal(strangerPage.status, 404, strangerPage.text);
    assert.equal(strangerPage.json.message, GUEST_SESSION_NOT_SHARED);

    // The guest's message.
    const clientTurnId = randomUUID();
    const sent = ok(await api('POST', `/guest-sessions/${sessionId}/turns`, guestLogin, { clientTurnId, content: 'could you also check the tests?' }), 'the guest turn');
    assert.equal(sent.json.revived, false);
    assert.ok(!sent.text.includes(guest.id), "the answer never carries the guest's user id");

    const turn = await turnRow(sessionId, clientTurnId);
    assert.equal(turn.kind, 'message');
    assert.equal(turn.content, 'could you also check the tests?');
    assert.equal(turn.externalSenderSource, 'ORBIT_GUEST');
    assert.equal(turn.externalSenderName, guest.name);
    assert.equal(turn.externalSenderId, guest.id);

    const row = await db.session.findUniqueOrThrow({
      where: { id: sessionId },
      select: { ...WORD_SELECT, lastUserText: true, lastUserFromExternalSource: true, lastUserFromExternalName: true },
    });
    assert.equal(wordOf(row), RunStatus.PENDING, 'the turn is queued as the owner’s would be');
    assert.equal(row.lastUserText, 'could you also check the tests?');
    assert.equal(row.lastUserFromExternalSource, 'ORBIT_GUEST');
    assert.equal(row.lastUserFromExternalName, guest.name);

    const activity = await db.activity.findMany({ where: { type: GUEST_TURN_ACTIVITY, actorId: owner.id } });
    assert.equal(activity.length, 1, 'one activity row per guest turn');
    assert.equal(activity[0]!.credentialKind, 'GUEST');
    assert.deepEqual(activity[0]!.payload, { sessionId, turnId: turn.id, guestUserId: guest.id });

    // A retry of the same key is the same turn, and writes nothing more.
    ok(await api('POST', `/guest-sessions/${sessionId}/turns`, guestLogin, { clientTurnId, content: 'could you also check the tests?' }), 'the retry');
    assert.equal(await db.activity.count({ where: { type: GUEST_TURN_ACTIVITY, actorId: owner.id } }), 1);

    // The owner's People list now counts it, and knows the guest opened the session.
    const people = ok(await api('GET', `/sessions/${sessionId}/guests`, ownerLogin), 'the People list');
    assert.equal(people.json.guests[0].messagesToday, 1);
    assert.equal(people.json.guests[0].opened, true);

    // Removed, the guest's door is the same 404 and Shared with me is empty.
    ok(await api('DELETE', `/sessions/${sessionId}/guests/${guest.id}`, ownerLogin), 'removing');
    const after = await api('GET', `/guest-sessions/${sessionId}`, guestLogin);
    assert.equal(after.status, 404, after.text);
    assert.equal(after.json.message, GUEST_SESSION_NOT_SHARED);
    assert.deepEqual(ok(await api('GET', '/guest-sessions', guestLogin), 'Shared with me after removal').json.sessions, []);
    assert.equal((await listRow())?.hasGuests, false, 'no guest left: no two-person icon');
  });

  await t.test('(2) a guest turn to an ended session resumes it, with its own permission mode, model and provider', async () => {
    const sessionId = await session('an ended conversation', RunStatus.CANCELLED);
    ok(await api('POST', `/sessions/${sessionId}/guests`, ownerLogin, { email: guest.email }), 'inviting');
    const before = await db.session.findUniqueOrThrow({
      where: { id: sessionId }, select: { permissionMode: true, model: true, provider: true, providerBuiltin: true },
    });

    const clientTurnId = randomUUID();
    const sent = ok(await api('POST', `/guest-sessions/${sessionId}/turns`, guestLogin, { clientTurnId, content: 'one more thing' }), 'the guest turn');
    assert.equal(sent.json.revived, true, 'the ended session was revived, not refused');

    const row = await db.session.findUniqueOrThrow({
      where: { id: sessionId },
      select: {
        ...WORD_SELECT, endReason: true, permissionMode: true, model: true, provider: true, providerBuiltin: true,
        lastUserFromExternalSource: true, lastUserFromExternalName: true,
      },
    });
    assert.equal(wordOf(row), RunStatus.PENDING, 'resumed: waiting for its runner to pick the turn up');
    assert.equal(row.endReason, null);
    assert.deepEqual(
      { permissionMode: row.permissionMode, model: row.model, provider: row.provider, providerBuiltin: row.providerBuiltin },
      before,
      'the resume kept the session’s own mode, model and provider',
    );
    assert.equal(row.permissionMode, 'acceptEdits');
    assert.equal(row.model, 'claude-opus-4-1');
    assert.equal(row.lastUserFromExternalSource, 'ORBIT_GUEST');
    assert.equal(row.lastUserFromExternalName, guest.name);

    const turn = await turnRow(sessionId, clientTurnId);
    assert.equal(turn.externalSenderSource, 'ORBIT_GUEST');
    assert.equal(turn.externalSenderName, guest.name);
    assert.equal(await db.activity.count({ where: { type: GUEST_TURN_ACTIVITY, actorId: owner.id, payload: { path: ['sessionId'], equals: sessionId } } }), 1);

    // The same request again, its first answer lost: the turn that revived the session, and nothing more.
    const again = ok(await api('POST', `/guest-sessions/${sessionId}/turns`, guestLogin, { clientTurnId, content: 'one more thing' }), 'the repeat');
    assert.equal(again.json.turnId, sent.json.turnId);
    assert.equal(again.json.revived, false, 'the repeat revived nothing');
    assert.equal(await db.activity.count({ where: { type: GUEST_TURN_ACTIVITY, actorId: owner.id, payload: { path: ['sessionId'], equals: sessionId } } }), 1);
  });

  await t.test('(3) a guest retries and sends as written their own held message; anyone else’s is 404', async () => {
    await db.user.update({ where: { id: owner.id }, data: { preferences: { translationEnabled: true, translationLanguage: 'zh-Hans' } } });
    const other = await person('bob');
    const otherLogin = await loginOf(other);
    const sessionId = await session('a translated conversation', RunStatus.AWAITING_INPUT);
    for (const who of [guest, other]) ok(await api('POST', `/sessions/${sessionId}/guests`, ownerLogin, { email: who.email }), 'inviting');

    const original = '把登录页的 Google 按钮修好';
    const english = 'Fix the Google button on the login page';
    const rowOf = (id: string) => db.conversationTurn.findUniqueOrThrow({
      where: { id }, select: { status: true, content: true, displayPrompt: true, translationState: true, externalSenderId: true },
    });
    const until = async (id: string, state: string) => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const row = await rowOf(id);
        if (row.translationState === state) return row;
        assert.ok(Date.now() < deadline, `the turn stayed ${row.translationState}, not ${state}`);
        await sleep(50);
      }
    };
    /** A message sent while the translator fails: held, and waiting for Retry or Send as written. */
    const held = async (path: string, bearer: string, content = original) => {
      translation = undefined;
      const sent = ok(await api('POST', path, bearer, { clientTurnId: randomUUID(), content }), 'a held message');
      const id = toUuid(sent.json.turnId);
      assert.equal((await until(id, 'FAILED')).status, 'HELD');
      return id;
    };
    const guestHeld = () => held(`/guest-sessions/${sessionId}/turns`, guestLogin);
    const doors = ['retry', 'send-as-written'];
    const door = (turnId: string, action: string, bearer: string) =>
      api('POST', `/guest-sessions/${sessionId}/turns/${turnId}/translation/${action}`, bearer);
    const refused = async (turnId: string, bearer: string, message: string, what: string) => {
      const before = await rowOf(turnId);
      for (const action of doors) {
        const reply = await door(turnId, action, bearer);
        assert.equal(reply.status, 404, `${what}, ${action}: ${reply.status} ${reply.text}`);
        assert.equal(reply.json.message, message, `${what}, ${action}`);
      }
      assert.deepEqual(await rowOf(turnId), before, `${what}: the held message is untouched`);
    };

    // Watching while it happens: the guest, the other guest, and a session link to the same session.
    const shareToken = randomBytes(24).toString('base64url');
    await db.$executeRaw`INSERT INTO share_link (id, owner_id, token, session_id) VALUES (gen_random_uuid(), ${owner.id}::uuid, ${shareToken}, ${sessionId}::uuid)`;
    const base = `http://127.0.0.1:${server!.port}/api`;
    const watchers: Array<[string, HeldStream]> = [];
    for (const [what, path] of [
      ['the guest', `/guest-sessions/${sessionId}/stream?access_token=${guestLogin}`],
      ['the other guest', `/guest-sessions/${sessionId}/stream?access_token=${otherLogin}`],
      ['the session link', `/shared/${shareToken}/stream`],
    ] as const) {
      const held = await openStream(`${base}${path}`);
      t.after(() => held.close());
      assert.equal(held.status, 200, `${what}: ${held.status} ${held.body().slice(0, 200)}`);
      await held.until((f) => f.type === 'head', `${what}: the opening head`);
      watchers.push([what, held]);
    }
    const [[, guestStream], [, otherStream], [, linkStream]] = watchers as [[string, HeldStream], [string, HeldStream], [string, HeldStream]];
    const signals = (held: HeldStream) => held.frames.filter((f) => f.type === 'guest_turns_changed');
    /** The guest's next signal: one more than it had. */
    const signalled = (from: number, what: string) => guestStream.until(
      (f) => f.type === 'guest_turns_changed' && signals(guestStream).indexOf(f) >= from, `the guest: ${what}`,
    );
    /** The guest's own list, as `GET /guest-sessions/:id/turns` answers it, with turn ids as uuids. */
    const ownTurns = async (bearer: string) => {
      const read = ok(await api('GET', `/guest-sessions/${sessionId}/turns`, bearer), 'the own-turns read');
      return (read.json as GuestQueuedTurn[]).map((turn): GuestQueuedTurn => ({ ...turn, turnId: toUuid(turn.turnId) }));
    };

    const retried = await guestHeld();
    await signalled(0, 'told its message is held');
    const failed = (await ownTurns(guestLogin)).find((turn) => turn.turnId === retried);
    assert.ok(failed, "the guest reads its own held message");
    assert.equal(failed.kind, 'message');
    assert.equal(failed.content, original);
    assert.deepEqual(failed.translation, { state: 'FAILED', from: 'zh-Hans', original, failureReason: 'HTTP', httpStatus: 400 });
    assert.deepEqual(await ownTurns(otherLogin), [], "the other guest reads the guest's message");
    await refused(retried, otherLogin, 'turn not found', "another guest's message");
    await refused(retried, strangerLogin, GUEST_SESSION_NOT_SHARED, 'an account nobody invited');
    const strangersRead = await api('GET', `/guest-sessions/${sessionId}/turns`, strangerLogin);
    assert.equal(strangersRead.status, 404, `an account nobody invited reads the turns: ${strangersRead.text}`);
    assert.equal(strangersRead.json.message, GUEST_SESSION_NOT_SHARED);
    translation = english;
    const beforeRetry = signals(guestStream).length;
    const answer = ok(await door(retried, 'retry', guestLogin), "the guest's Retry");
    assert.equal(toUuid(answer.json.turnId), retried);
    await signalled(beforeRetry, 'told its message was translated');
    const delivered = await until(retried, 'DONE');
    const translated = (await ownTurns(guestLogin)).find((turn) => turn.turnId === retried);
    assert.deepEqual(translated?.translation, { state: 'DONE', from: 'zh-Hans', original }, 'the guest reads it translated');
    assert.equal(translated?.content, english);
    assert.notEqual(delivered.status, 'HELD');
    assert.equal(delivered.content, english, 'the engine is handed the translation');
    assert.equal(delivered.displayPrompt, original);
    assert.equal(delivered.externalSenderId, guest.id, 'it stays the guest’s message');

    const asWritten = await guestHeld();
    const released = ok(await door(asWritten, 'send-as-written', guestLogin), "the guest's Send as written");
    assert.equal(released.json.translation.state, 'SENT_AS_WRITTEN');
    const sentAsWritten = await rowOf(asWritten);
    assert.notEqual(sentAsWritten.status, 'HELD');
    assert.equal(sentAsWritten.content, original);
    assert.equal(sentAsWritten.externalSenderId, guest.id);

    // The owner's own held message is not the guest's to act on, nor to read or be told of; the owner's own doors
    // still are theirs.
    // The guest's own Send as written is told after the stream's gathering window (250 ms): let it arrive first.
    await sleep(600);
    const quiet = signals(guestStream).length;
    // In words of their own: the owner's, once sent, are the queue every guest is shown (the head's `queued`).
    const ownersOwn = await held(`/sessions/${sessionId}/turns`, ownerLogin, '把注册页的按钮也修好');
    await refused(ownersOwn, guestLogin, 'turn not found', "the owner's message");
    for (const bearer of [guestLogin, otherLogin]) {
      assert.equal((await ownTurns(bearer)).some((turn) => turn.turnId === ownersOwn), false, "a guest reads the owner's held message");
    }
    await sleep(600);
    assert.equal(signals(guestStream).length, quiet, "the guest is told of the owner's held message");
    const ownerDoor = (turnId: string, action: string) =>
      api('POST', `/sessions/${sessionId}/turns/${turnId}/translation/${action}`, ownerLogin);
    ok(await ownerDoor(ownersOwn, 'send-as-written'), "the owner's Send as written");
    assert.equal((await rowOf(ownersOwn)).translationState, 'SENT_AS_WRITTEN');
    const guestsForOwner = await guestHeld();
    translation = english;
    ok(await ownerDoor(guestsForOwner, 'retry'), "the owner's Retry of the guest's message");
    assert.equal((await until(guestsForOwner, 'DONE')).content, english);

    // Nothing of the guest's ever reached the other guest's stream or the link's.
    await sleep(600);
    for (const [what, held] of [['the other guest', otherStream], ['the session link', linkStream]] as const) {
      assert.deepEqual(signals(held), [], `${what} was told of the guest's messages`);
      assert.equal(held.texts.some((text) => text.includes(original)), false, `${what}'s stream carries the guest's held words`);
    }
    assert.ok(signals(guestStream).length >= 3, `the guest was told of each change: ${signals(guestStream).length}`);
    assert.ok(signals(guestStream).every((f) => JSON.stringify(f) === '{"seq":0,"type":"guest_turns_changed","payload":{}}'),
      'the signal carries nothing');

    // Removed while a message of theirs is held: the held message goes with them (§6 rule 6; (4) covers the
    // withdrawal), and their door on it is the one 404 from then on.
    const left = await guestHeld();
    ok(await api('DELETE', `/sessions/${sessionId}/guests/${guest.id}`, ownerLogin), 'removing');
    assert.equal(await db.conversationTurn.count({ where: { id: left } }), 0, 'the removed guest’s held message goes with them');
    for (const action of doors) {
      const reply = await door(left, action, guestLogin);
      assert.equal(reply.status, 404, `a removed guest, ${action}: ${reply.status} ${reply.text}`);
      assert.equal(reply.json.message, GUEST_SESSION_NOT_SHARED, `a removed guest, ${action}`);
    }
    const removedRead = await api('GET', `/guest-sessions/${sessionId}/turns`, guestLogin);
    assert.equal(removedRead.status, 404, `a removed guest reads its turns: ${removedRead.text}`);
  });

  await t.test('(4) removing a guest, and a guest leaving, withdraw that guest\'s held turns; a late translation delivers nothing', async () => {
    const original = '把登录页的 Google 按钮修好';
    const english = 'Fix the Google button on the login page';
    // Both ends of an invitation, the owner's removal and the guest's own leaving, withdraw the same (§6 rule 6).
    for (const ending of ['removed', 'left'] as const) {
      const endIt = async (sessionId: string, what: string) =>
        ending === 'removed'
          ? ok(await api('DELETE', `/sessions/${sessionId}/guests/${guest.id}`, ownerLogin), what)
          : ok(await api('POST', `/guest-sessions/${sessionId}/leave`, guestLogin), what);

      // TRANSLATING: the invitation ends while the translator's answer is still held at the stub.
      const translatingSession = await session(`a translated conversation, ${ending} while translating`, RunStatus.AWAITING_INPUT);
      ok(await api('POST', `/sessions/${translatingSession}/guests`, ownerLogin, { email: guest.email }), 'inviting');
      translation = english;
      let openGate!: () => void;
      translationGate = new Promise<void>((resolve) => { openGate = resolve; });
      const takenBefore = translationsTaken;
      const sent = ok(
        await api('POST', `/guest-sessions/${translatingSession}/turns`, guestLogin, { clientTurnId: randomUUID(), content: original }),
        'a held message',
      );
      const id = toUuid(sent.json.turnId);
      await untilStub(() => translationsTaken, takenBefore + 1, 'the translator was never asked');
      assert.deepEqual(await untilTurnState(id, 'TRANSLATING'), { status: 'HELD', translationState: 'TRANSLATING' });

      await endIt(translatingSession, ending === 'removed' ? 'removing' : 'leaving');
      assert.equal(await db.conversationTurn.count({ where: { id } }), 0, `the TRANSLATING held turn goes with the invitation (${ending})`);

      // The answer arrives after the withdrawal: it releases nothing, and the runner is handed nothing.
      const answeredBefore = translationsAnswered;
      openGate();
      translationGate = null;
      await untilStub(() => translationsAnswered, answeredBefore + 1, 'the held translation never answered');
      await assertStaysWithdrawn(translatingSession, id);

      // FAILED: the translation already failed when the invitation ends.
      const failedSession = await session(`a translated conversation, ${ending} while failed`, RunStatus.AWAITING_INPUT);
      ok(await api('POST', `/sessions/${failedSession}/guests`, ownerLogin, { email: guest.email }), 'inviting');
      translation = undefined;
      const failedSent = ok(
        await api('POST', `/guest-sessions/${failedSession}/turns`, guestLogin, { clientTurnId: randomUUID(), content: original }),
        'a held message',
      );
      const failedId = toUuid(failedSent.json.turnId);
      assert.deepEqual(await untilTurnState(failedId, 'FAILED'), { status: 'HELD', translationState: 'FAILED' });

      await endIt(failedSession, ending === 'removed' ? 'removing' : 'leaving');
      assert.equal(await db.conversationTurn.count({ where: { id: failedId } }), 0, `the FAILED held turn goes with the invitation (${ending})`);
      assert.equal(
        await db.conversationTurn.count({ where: { sessionId: failedSession, status: { in: ['PENDING', 'IN_FLIGHT'] } } }), 0,
        'nothing was delivered to the runner',
      );
    }
  });

  await t.test('(5) a guest\'s DELETE withdraws their own held message, TRANSLATING and FAILED; another guest\'s is 404', async () => {
    const original = '把登录页的 Google 按钮修好';
    const english = 'Fix the Google button on the login page';
    const other = await person('carol');
    const otherLogin = await loginOf(other);
    const sessionId = await session('a translated conversation, a guest\'s Cancel', RunStatus.AWAITING_INPUT);
    for (const who of [guest, other]) ok(await api('POST', `/sessions/${sessionId}/guests`, ownerLogin, { email: who.email }), 'inviting');
    const cancel = (turnId: string, bearer: string) => api('DELETE', `/guest-sessions/${sessionId}/turns/${turnId}`, bearer);

    // TRANSLATING: the guest's own Cancel withdraws it, and the answer that arrives afterwards delivers nothing.
    translation = english;
    let openGate!: () => void;
    translationGate = new Promise<void>((resolve) => { openGate = resolve; });
    const takenBefore = translationsTaken;
    const sent = ok(await api('POST', `/guest-sessions/${sessionId}/turns`, guestLogin, { clientTurnId: randomUUID(), content: original }), 'a held message');
    const id = toUuid(sent.json.turnId);
    await untilStub(() => translationsTaken, takenBefore + 1, 'the translator was never asked');
    assert.deepEqual(await untilTurnState(id, 'TRANSLATING'), { status: 'HELD', translationState: 'TRANSLATING' });

    // Another guest's Cancel of it is the guest door's 404, and the turn is untouched.
    const denied = await cancel(id, otherLogin);
    assert.equal(denied.status, 404, denied.text);
    assert.equal(denied.json.message, 'turn not found');
    assert.deepEqual(await untilTurnState(id, 'TRANSLATING'), { status: 'HELD', translationState: 'TRANSLATING' }, 'untouched by another guest');

    ok(await cancel(id, guestLogin), 'the guest\'s Cancel of their TRANSLATING held message');
    assert.equal(await db.conversationTurn.count({ where: { id } }), 0, 'the guest\'s own Cancel withdraws it');

    const answeredBefore = translationsAnswered;
    openGate();
    translationGate = null;
    await untilStub(() => translationsAnswered, answeredBefore + 1, 'the held translation never answered');
    await assertStaysWithdrawn(sessionId, id);

    // FAILED: the same door on a message whose translation already failed.
    translation = undefined;
    const failedSent = ok(await api('POST', `/guest-sessions/${sessionId}/turns`, guestLogin, { clientTurnId: randomUUID(), content: original }), 'a held message');
    const failedId = toUuid(failedSent.json.turnId);
    assert.deepEqual(await untilTurnState(failedId, 'FAILED'), { status: 'HELD', translationState: 'FAILED' });
    const deniedFailed = await cancel(failedId, otherLogin);
    assert.equal(deniedFailed.status, 404, deniedFailed.text);
    assert.equal(deniedFailed.json.message, 'turn not found');
    ok(await cancel(failedId, guestLogin), 'the guest\'s Cancel of their FAILED held message');
    assert.equal(await db.conversationTurn.count({ where: { id: failedId } }), 0, 'the guest\'s own Cancel withdraws it');
    assert.equal(
      await db.conversationTurn.count({ where: { sessionId, status: { in: ['PENDING', 'IN_FLIGHT'] } } }), 0,
      'nothing was delivered to the runner',
    );
  });

  await t.test('(6) a session no runner has taken: the guest door lists what waits to be delivered, and the public link does not', async () => {
    // Translation off again ((3) turned it on): a held message is not one waiting to be delivered.
    await db.user.update({ where: { id: owner.id }, data: { preferences: {} } });
    // Queued, never run: its opening exists only as the prompt on the row, with the image the owner sent beside it.
    const sessionId = randomUUID();
    await db.session.create({
      data: {
        id: sessionId, ownerId: owner.id, creatorId: owner.id, workspaceId, assignedRunnerId: runnerId,
        title: 'a queued conversation', prompt: `why is this picture blank ${RUN}`,
        provider: 'claude', providerBuiltin: true, model: 'claude-opus-4-1', permissionMode: 'acceptEdits',
        dispatchOrigin: SessionDispatchOrigin.USER, turnState: turnStateOfWord(RunStatus.PENDING), numTurns: 0,
        engineTurnActive: false,
      },
    });
    const image = await db.attachment.create({
      data: { ownerId: owner.id, sessionId, mimeType: 'image/png', sizeBytes: 3, data: Buffer.from('png') },
      select: { id: true },
    });
    ok(await api('POST', `/sessions/${sessionId}/guests`, ownerLogin, { email: guest.email }), 'inviting');
    const opening = openingTurnId(sessionId);

    const page = ok(await api('GET', `/guest-sessions/${sessionId}`, guestLogin), 'the guest page');
    assert.deepEqual(page.json.events, [], 'nothing is in the transcript yet');
    assert.deepEqual(
      page.json.queued.map((q: Record<string, unknown>) => ({
        turnId: toUuid(q.turnId as string),
        content: q.content,
        attachments: (q.attachments as Array<{ id: string; mimeType: string }>).map((a) => ({ id: toUuid(a.id), mimeType: a.mimeType })),
        externalSender: q.externalSender,
      })),
      [{ turnId: opening, content: `why is this picture blank ${RUN}`, attachments: [{ id: image.id, mimeType: 'image/png' }], externalSender: undefined }],
      "the owner's opening waits, with its image and no outside sender",
    );
    assert.equal(
      ok(await api('GET', `/guest-sessions/${sessionId}/attachments/${image.id}`, guestLogin), 'the queued image').text,
      'png',
      'the guest can open the image of a message still waiting',
    );

    // The owner's next message joins the queue; a guest's message, a `!` command and Orbit's own turn do not.
    const clientTurnId = randomUUID();
    ok(await api('POST', `/guest-sessions/${sessionId}/turns`, guestLogin, { clientTurnId, content: 'and the second one?' }), 'the guest turn');
    await turnRow(sessionId, clientTurnId);
    const [last] = await db.conversationTurn.findMany({ where: { sessionId }, orderBy: { seq: 'desc' }, take: 1, select: { seq: true } });
    await db.conversationTurn.create({
      data: { sessionId, clientTurnId: randomUUID(), seq: last!.seq + 1, kind: 'shell', content: `ls secret-${RUN}`, status: 'PENDING' },
    });
    await db.conversationTurn.create({
      data: { sessionId, clientTurnId: `auto-retry:orbit:${randomUUID()}`, seq: last!.seq + 2, kind: 'message', content: `orbit-note-${RUN}`, status: 'PENDING' },
    });
    const ownersNext = await db.conversationTurn.create({
      data: { sessionId, clientTurnId: randomUUID(), seq: last!.seq + 3, kind: 'message', content: `and the third ${RUN}`, status: 'PENDING' },
    });
    const following = ok(await api('GET', `/guest-sessions/${sessionId}/events?after=0`, guestLogin), 'the guest page following');
    const listed = (json: { queued: Array<Record<string, unknown>> }) =>
      json.queued.map((q) => ({ turnId: toUuid(q.turnId as string), content: q.content, externalSender: q.externalSender }));
    const both = [
      { turnId: opening, content: `why is this picture blank ${RUN}`, externalSender: undefined },
      { turnId: ownersNext.id, content: `and the third ${RUN}`, externalSender: undefined },
    ];
    assert.deepEqual(listed(following.json), both, 'the follow read carries the same queue');
    assert.deepEqual(listed(ok(await api('GET', `/guest-sessions/${sessionId}`, guestLogin), 'the guest page again').json), both);
    assert.ok(!following.text.includes(`secret-${RUN}`) && !following.text.includes(`orbit-note-${RUN}`), 'no command and no Orbit turn');
    assert.ok(!following.text.includes('and the second one?'), "a guest's message waiting is not listed to guests");
    const own = ok(await api('GET', `/guest-sessions/${sessionId}/turns`, guestLogin), "the guest's own list");
    assert.ok(own.text.includes('and the second one?'), 'the guest reads their own at /turns');

    // Once the runner's echo of the opening is in the transcript, the opening leaves the queue.
    await db.runEvent.create({ data: { sessionId, seq: 1, type: RunEventType.USER, turnId: opening, payload: { text: `why is this picture blank ${RUN}` } } });
    const taken = ok(await api('GET', `/guest-sessions/${sessionId}/events?after=0`, guestLogin), 'after the echo');
    assert.deepEqual(taken.json.events.map((e: { seq: number }) => e.seq), [1]);
    assert.deepEqual(listed(taken.json), [both[1]], 'only what is still waiting');

    // A public link shows no queue: not on its page, not on its follow read.
    const link = ok(await api('POST', `/sessions/${sessionId}/share`, ownerLogin), 'sharing publicly');
    for (const suffix of ['', '/events?after=0']) {
      const reply = ok(await api('GET', `/shared/${link.json.shareToken}${suffix}`, ''), 'the public link');
      assert.equal(reply.json.queued, undefined, `the public ${suffix || 'page'} has no queue`);
      assert.ok(!reply.text.includes('and the second one?'), 'nor any queued words');
    }
  });
});
