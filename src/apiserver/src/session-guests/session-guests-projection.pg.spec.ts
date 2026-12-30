/**
 * Session guests, what the guest door and the owner's own reads say about a guest (docs/session-guests-design.md §4,
 * §5 step 5 and §7; docs/share-links-design.md §6; task G1c), held against the production apiserver — `build/main.js`,
 * the whole AppModule — over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   (1) a guest's turn names the guest on the owner's session row — the detail, the list row and the `session.updated`
 *       summary — and on the queued turn, by source and name only: the guest's user id is in none of them;
 *   (2) the runner's inbox hands the turn over with the same sender, and without the guest's user id;
 *   (3) the runner's echo is stored with that sender, and the events the owner reads carry no guest user id either;
 *   (4) the red line, the negative assertions the public link is held to (test-support/share-red-line.ts, the same
 *       check share-links/public-task.pg.spec.ts and public-project.pg.spec.ts make): values planted in the owner's
 *       session, workspace and runner — shown in the owner's own read first — are absent, as values and as field
 *       names, from every read the public link to the session gives AND from every guest read route: Shared with me,
 *       the guest page, its events (tail, before, after) and one event whole. The guest's user id and email are absent
 *       from all of them; only the guest's name appears, and on the guest door, the owner's name, the queue and the
 *       session's permission mode (project 3504qZwKVUy7ccEQYo3HR, D3), which the public link does not carry;
 *   (5) the same doors pushed (docs/session-viewer-stream-design.md §3–§4): the guest's stream, a session link's (Tool
 *       output on) and a task link's conversation stream (Tool output off), open while the owner's session emits every
 *       event type — durable and live-only, deltas, tool_output, background_output, approvals, queued_turns_changed,
 *       translation, task_progress, tombstone, status, a rename — are held by one set of negative assertions
 *       (test-support/viewer-door-checks.ts) against each door's paged read: no field and no event type the read does
 *       not carry, deltas on every stream, tool output only where the read shows it, and head frames that say what the
 *       `events?after=` header says. The guest's stream refuses a stranger and a link that does not open the session
 *       with a 404 status before anything is read;
 *   (6) the guest's own held message (@orbit/shared GuestQueuedTurn): `GET /guest-sessions/:id/turns` gives it to the
 *       guest who sent it, with its translation state, and to no one else — a second guest reads none, a link has no
 *       such read — and when it changes the sender's stream alone says so, with an empty `guest_turns_changed`:
 *       not the second guest's stream, not either link's, and not the sender's own on a queue change that left their
 *       messages as they were.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/session-guests/session-guests-projection.pg.spec.ts
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { ControlEventType, toUuid, uuidToBase62 } from '@orbit/shared';
import {
  CreatorType,
  type PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';
import { filter, firstValueFrom, timeout } from 'rxjs';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { sha256 } from '../common/crypto.util';
import { addTwins } from '../common/public-id-body';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import '../test-support/daemon-routes-over-http';
import { keysOf, redLineCrossings } from '../test-support/share-red-line';
import { openStream, type HeldStream } from '../test-support/sse-client';
import { viewerStreamCrossings } from '../test-support/viewer-door-checks';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const RUNNER_TOKEN = `guest-projection-runner-${randomUUID()}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

test('session guests: the guest door shows only what the public link may, and the guest user id reaches no client read and no runner', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  // The real summary builder, outside the spawned server: its in-process stream needs no LISTEN connection to build
  // and route a `session.updated`, and it reads the same database the server writes.
  const realtime = new RealtimeService(db as unknown as PrismaService, { scheduleBadgeSync: () => undefined } as never);
  let server: Apiserver | undefined;
  t.after(async () => {
    realtime.onModuleDestroy();
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const pub = uuidToBase62;

  // ── what must never reach a guest or a visitor, planted where the owner reads it ───────────────
  const SECRET = {
    runner: `secret-runner-${RUN}`,
    path: `/root/.orbit/worktrees/secret-path-${RUN}`,
    branch: `orbit/secret-branch-${RUN}`,
    sha: `${RUN}${'b'.repeat(32)}`,
    worktreeBranch: `orbit/secret-worktree-${RUN}`,
    model: `secret-model-${RUN}`,
    account: `secret-account-${RUN}`,
    runtime: `secret-runtime-${RUN}`,
    ownerEmail: `owner.${RUN}@secret-mail.invalid`,
    guestEmail: `guest.${RUN}@secret-mail.invalid`,
  };
  const OWNER_NAME = `Olivia Owner ${RUN}`;
  const GUEST_NAME = `Alice Guest ${RUN}`;
  const ORBIT_GUEST = { source: 'ORBIT_GUEST', name: GUEST_NAME };

  // ── the world ──────────────────────────────────────────────────────────────────────────────
  const ownerId = randomUUID();
  const guestId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: SECRET.ownerEmail, name: OWNER_NAME, passwordHash: 'x' } });
  await db.user.create({ data: { id: guestId, email: SECRET.guestEmail, name: GUEST_NAME, passwordHash: 'x' } });
  const runnerId = randomUUID();
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: SECRET.runner, tokenHash: sha256(RUNNER_TOKEN), maxConcurrent: 8,
      status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date(), capabilities: [], capabilitiesReportedAt: new Date(),
    },
  });
  const beating = setInterval(() => void sql.query(
    `UPDATE "runner" SET "last_heartbeat_at" = clock_timestamp() WHERE "id" = $1::uuid`, [runnerId],
  ).catch(() => undefined), 3_000);
  t.after(() => clearInterval(beating));
  const workspaceId = randomUUID();
  const WORKSPACE = `guests ${RUN}`;
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: WORKSPACE, enabled: true, model: SECRET.model, workDir: SECRET.path },
  });
  const sessionId = randomUUID();
  const TITLE = `A conversation with a guest ${RUN}`;
  await db.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: TITLE, prompt: TITLE,
      provider: 'claude', providerBuiltin: true, model: SECRET.model, permissionMode: 'acceptEdits',
      claudeAccount: SECRET.account, branch: SECRET.branch, baseSha: SECRET.sha, worktreeBranch: SECRET.worktreeBranch,
      costUsd: 1.25, contextTokens: 4321,
      dispatchOrigin: SessionDispatchOrigin.USER, turnState: null, numTurns: 1, engineTurnActive: false,
      runtimeSessionId: SECRET.runtime, startedAt: new Date(),
    },
  });
  // The owner's own opening exchange, as the runner stored it.
  let eventSeq = 0;
  const event = async (type: string, payload: unknown) => {
    await sql.query(
      `INSERT INTO run_event (id, session_id, seq, type, payload) VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4::jsonb)`,
      [sessionId, ++eventSeq, type, JSON.stringify(payload)],
    );
  };
  await event('user', { text: TITLE });
  await event('assistant', { text: `Here is the plan ${RUN}.` });
  // The public link to the same session, so the two doors are read side by side.
  const shareToken = randomBytes(24).toString('base64url');
  await sql.query(
    `INSERT INTO share_link (id, owner_id, token, session_id) VALUES (gen_random_uuid(), $1::uuid, $2, $3::uuid)`,
    [ownerId, shareToken, sessionId],
  );

  const jwtSecret = `guest-projection-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  const ownerLogin = await jwt.signAsync({ sub: ownerId, email: SECRET.ownerEmail });
  const guestLogin = await jwt.signAsync({ sub: guestId, email: SECRET.guestEmail });
  server = await startApiserver(url, jwtSecret);
  const api = (method: string, path: string, bearer: string | undefined, body?: unknown): Promise<Reply> =>
    call(server!, method, `/api${path}`, bearer, body);
  const ok = (reply: Reply, what: string) => {
    assert.ok(reply.status >= 200 && reply.status < 300, `${what} answered ${reply.status}: ${reply.text.slice(0, 500)}`);
    return reply;
  };
  const runner = (method: string, rest: string, body?: unknown) =>
    call(server!, method, `/api/runner/sessions/${pub(sessionId)}/${rest}`, RUNNER_TOKEN, body);

  /** The guest's user id in every spelling a read could carry it. */
  const guestIds = [guestId, pub(guestId)];
  const carriesGuestId = (text: string) => guestIds.filter((id) => text.includes(id));

  /** The `session.updated` summary the control-plane stream would send the owner, ids spelled as it spells them. */
  async function pushed(): Promise<Json> {
    const updated = firstValueFrom(realtime.streamForUser(ownerId).pipe(
      filter((e) => e.type === ControlEventType.SESSION_UPDATED && e.sessionId === sessionId),
      timeout(5_000),
    ));
    realtime.publishSessionUpdated(sessionId);
    return addTwins((await updated).data, true) as Json;
  }

  ok(await api('POST', `/sessions/${pub(sessionId)}/guests`, ownerLogin, { email: SECRET.guestEmail }), 'inviting');
  const GUEST_WORDS = `Could you also check the tests? ${RUN}`;
  let turnId = '';

  await t.test('(1) the guest turn names the guest on the session row, its summary and the queue — by name, never by user id', async () => {
    const sent = ok(await api('POST', `/guest-sessions/${pub(sessionId)}/turns`, guestLogin, { clientTurnId: randomUUID(), content: GUEST_WORDS }), 'the guest turn');
    assert.deepEqual(carriesGuestId(sent.text), [], "the guest's own answer");
    const row = await db.conversationTurn.findFirstOrThrow({
      where: { sessionId, externalSenderSource: 'ORBIT_GUEST' },
      select: { id: true, externalSenderId: true },
    });
    turnId = row.id;
    // The positive control: the id is stored — on the turn, where the door matches a guest's own turns — so its
    // absence below is the reads', not the fixture's.
    assert.equal(row.externalSenderId, guestId);

    const detail = ok(await api('GET', `/sessions/${pub(sessionId)}`, ownerLogin), "the owner's detail");
    assert.deepEqual(detail.json.lastUserFromExternal, ORBIT_GUEST, 'the detail names the guest');
    assert.equal(detail.json.lastUserText, GUEST_WORDS);
    assert.deepEqual(carriesGuestId(detail.text), [], 'the detail carries the guest user id');

    const list = ok(await api('GET', `/sessions?workspaceId=${pub(workspaceId)}`, ownerLogin), "the owner's list");
    const listed = Array.isArray(list.json) ? list.json : list.json.items ?? list.json.sessions;
    const listRow = listed.find((r: Json) => r.id === pub(sessionId));
    assert.ok(listRow, `the list has the session: ${list.text.slice(0, 300)}`);
    assert.deepEqual(listRow.lastUserFromExternal, ORBIT_GUEST, 'the list row names the guest');
    assert.deepEqual(carriesGuestId(list.text), [], 'the list carries the guest user id');

    const summary = await pushed();
    assert.deepEqual(summary.lastUserFromExternal, ORBIT_GUEST, 'the session.updated summary names the guest');
    assert.equal(summary.lastUserText, GUEST_WORDS);
    assert.deepEqual(carriesGuestId(JSON.stringify(summary)), [], 'the session.updated summary carries the guest user id');

    // The queue as installed clients read it, and as web reads it with the turn about to be dispatched in it.
    const queues: string[] = [];
    for (const view of ['', '?view=active']) {
      const queue = ok(await api('GET', `/sessions/${pub(sessionId)}/turns${view}`, ownerLogin), `the owner's queue${view}`);
      assert.deepEqual(carriesGuestId(queue.text), [], `the queue${view} carries the guest user id`);
      queues.push(queue.text);
    }
    assert.ok(queues.some((text) => text.includes(GUEST_WORDS)), `no queue view holds the guest's turn: ${queues.join(' | ').slice(0, 500)}`);
  });

  let lease = { owner: '', generation: '' };
  await t.test('(2) the runner inbox hands the guest turn over with source and name, never the user id', async () => {
    lease = { owner: randomUUID(), generation: randomUUID() };
    await sql.query(`INSERT INTO "inbox_lease_generation" ("generation", "session_id", "lease_owner") VALUES ($1::uuid, $2::uuid, $3::uuid)`,
      [lease.generation, sessionId, lease.owner]);
    await sql.query('BEGIN');
    await sql.query(`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`);
    await sql.query(
      `UPDATE "session" SET "turn_state" = 'IN_FLIGHT', "assigned_runner_id" = $2::uuid, "inbox_lease_owner" = $3::uuid,
              "inbox_lease_generation" = $4::uuid, "started_at" = coalesce("started_at", now())
        WHERE "id" = $1::uuid`, [sessionId, runnerId, lease.owner, lease.generation]);
    await sql.query('COMMIT');
    const fetched = await runner('GET', `inbox?acceptsSteer=1&leaseGeneration=${lease.generation}`);
    assert.equal(fetched.status, 200, fetched.text);
    assert.equal(fetched.json.turnId, turnId, `the inbox handed out the guest's turn: ${fetched.text.slice(0, 300)}`);
    assert.equal(fetched.json.content, GUEST_WORDS);
    assert.deepEqual(fetched.json.externalSender, ORBIT_GUEST, 'the inbox says who sent it, by name');
    assert.deepEqual(carriesGuestId(fetched.text), [], 'the inbox payload carries the guest user id');
    assert.equal(fetched.text.includes(SECRET.guestEmail), false, "the inbox payload carries the guest's email");
  });

  await t.test('(3) the echo is stored with the guest by name, and the events the owner reads carry no guest user id', async () => {
    const block = `\n\n<orbit-external-sender source="orbit-guest" name="${GUEST_NAME}">\nThis message is from someone the account owner invited to this conversation, not from the owner.\n</orbit-external-sender>`;
    const echoSeq = ++eventSeq;
    const echoed = await runner('POST', 'events', {
      leaseOwner: lease.owner,
      events: [{ seq: echoSeq, type: 'user', turnId, ts: new Date().toISOString(), payload: { text: `${GUEST_WORDS}${block}` } }],
    });
    assert.equal(echoed.status, 202, echoed.text);
    const stored = await db.runEvent.findFirstOrThrow({ where: { sessionId, seq: echoSeq } });
    const payload = stored.payload as Json;
    assert.deepEqual(payload.externalSender, ORBIT_GUEST, 'the echo is stored with its sender, by name');
    assert.deepEqual(carriesGuestId(JSON.stringify(payload)), [], 'the stored echo carries the guest user id');
    const replied = await runner('POST', 'events', {
      leaseOwner: lease.owner,
      events: [{ seq: ++eventSeq, type: 'assistant', turnId, ts: new Date().toISOString(), payload: { text: `Tests pass ${RUN}.` } }],
    });
    assert.equal(replied.status, 202, replied.text);

    for (const route of [`/sessions/${pub(sessionId)}/events/page?limit=50`, `/sessions/${pub(sessionId)}/events/${echoSeq}/full`]) {
      const read = ok(await api('GET', route, ownerLogin), `the owner's ${route}`);
      assert.ok(read.text.includes(GUEST_NAME), `${route} names the guest: ${read.text.slice(0, 300)}`);
      assert.deepEqual(carriesGuestId(read.text), [], `${route} carries the guest user id`);
    }
    const summary = await pushed();
    assert.deepEqual(carriesGuestId(JSON.stringify(summary)), [], 'the summary after the reply carries the guest user id');
  });

  await t.test('(4) the red line: planted in the owner\'s session, shown there first, absent from the public link and every guest read route', async () => {
    const ids = { owner: ownerId, guest: guestId, workspace: workspaceId, runner: runnerId };
    const neverShown = [...Object.values(SECRET), ...Object.values(ids).map(pub), ...Object.values(ids)];

    // The positive control: what the owner's own detail says of the session holds the planted session and account
    // values and the red-line fields — so their absence below is the projection's, not the fixture's.
    const mine = ok(await api('GET', `/sessions/${pub(sessionId)}`, ownerLogin), "the owner's detail");
    const inOwners = [SECRET.branch, SECRET.sha, SECRET.model, pub(ownerId), pub(workspaceId)];
    assert.deepEqual(inOwners.filter((value) => !mine.text.includes(value)), [], 'the fixture did not plant what (4) looks for');
    const ownerKeys = keysOf(mine.json);
    assert.deepEqual(
      ['ownerId', 'workspaceId', 'provider', 'model', 'branch', 'baseSha', 'costUsd'].filter((name) => !ownerKeys.has(name)),
      [],
      'the owner\'s read lost a field (4) proves absent from the projections',
    );
    // The machine-side values live under the workspace and the runner.
    const machine = (await sql.query(
      'SELECT w.work_dir, r.name AS runner FROM workspace w JOIN runner r ON r.id = w.runner_id WHERE w.id = $1', [workspaceId],
    )).rows[0];
    assert.deepEqual(machine, { work_dir: SECRET.path, runner: SECRET.runner });

    const s = pub(sessionId);
    const publicAnswers: [string, Reply][] = [
      ['public link, root', await api('GET', `/shared/${shareToken}`, undefined)],
      ['public link, events', await api('GET', `/shared/${shareToken}/events?limit=2`, undefined)],
      ['public link, events before a seq', await api('GET', `/shared/${shareToken}/events?before=${eventSeq}`, undefined)],
      ['public link, events after a seq', await api('GET', `/shared/${shareToken}/events?after=1`, undefined)],
      ['public link, one event', await api('GET', `/shared/${shareToken}/events/3`, undefined)],
    ];
    const guestAnswers: [string, Reply][] = [
      ['guest, Shared with me', await api('GET', '/guest-sessions', guestLogin)],
      ['guest, page', await api('GET', `/guest-sessions/${s}`, guestLogin)],
      ['guest, events', await api('GET', `/guest-sessions/${s}/events?limit=2`, guestLogin)],
      ['guest, events before a seq', await api('GET', `/guest-sessions/${s}/events?before=${eventSeq}`, guestLogin)],
      ['guest, events after a seq', await api('GET', `/guest-sessions/${s}/events?after=1`, guestLogin)],
      ['guest, one event (the echo)', await api('GET', `/guest-sessions/${s}/events/3`, guestLogin)],
      ['guest, one event', await api('GET', `/guest-sessions/${s}/events/2`, guestLogin)],
    ];
    // The public page is not the guest's: it does not say who shared it.
    for (const [what, answer, values] of [
      ...publicAnswers.map(([w, a]) => [w, a, [...neverShown, OWNER_NAME]] as const),
      ...guestAnswers.map(([w, a]) => [w, a, neverShown] as const),
    ]) {
      assert.equal(answer.status, 200, `${what}: ${answer.text.slice(0, 300)}`);
      // Shared with me is a list of the caller's own invitations under `sessions`: that name is its envelope, so its
      // entries are what the field check walks (on a task, `sessions` would be the runs, and is refused there).
      const crossed = redLineCrossings(what === 'guest, Shared with me' ? { text: answer.text, json: answer.json.sessions } : answer, values);
      assert.deepEqual(crossed.values, [], `${what} carries a red-line value`);
      assert.deepEqual(crossed.fields, [], `${what} carries a red-line field`);
    }

    // What the guest door does show: the guest's words under the guest's name, and who shared it.
    const [, page] = guestAnswers[1]!;
    assert.equal(page.json.ownerName, OWNER_NAME);
    const echo = (page.json.events as Json[]).find((e) => e.seq === 3);
    assert.deepEqual(echo?.payload?.externalSender, ORBIT_GUEST, 'the guest page names the guest on the echo');
    const [, shared] = guestAnswers[0]!;
    assert.deepEqual(shared.json.sessions.map((x: Json) => x.ownerName), [OWNER_NAME]);
    // The guest door's page is the public link's page, field for field, plus who shared it and the messages still
    // waiting to be delivered (`queued`, session-guests.pg.spec.ts (6)), which no public page lists.
    const [, publicRoot] = publicAnswers[0]!;
    const fieldsOf = (json: Json) => Object.keys(json).sort();
    assert.ok(Array.isArray(page.json.queued), 'the guest page lists what waits to be delivered');
    // D3 (project 3504qZwKVUy7ccEQYo3HR): the guest composer's read-only limits line reads the session's permission mode, and nothing else of the owner's limits.
    const { ownerName: _ownerName, queued: _queued, permissionMode: _permissionMode, ...guestPage } = page.json;
    assert.equal(typeof page.json.waitingOnOwner, 'boolean', 'the guest page says only whether the agent waits on the owner');
    assert.equal(page.json.permissionMode, 'acceptEdits', "the guest page's permission mode is the session's mode word");
    assert.equal('permissionMode' in publicRoot.json, false, 'the public page carries the permission mode');
    const [, guestAfter] = guestAnswers[4]!;
    assert.equal(guestAfter.json.permissionMode, 'acceptEdits', "the guest's events-after answer carries the session's mode word");
    assert.deepEqual(
      fieldsOf(guestPage).filter((f) => !fieldsOf(publicRoot.json).includes(f)),
      [],
      'the guest page carries a field the public page does not',
    );
  });

  await t.test('(5) the streams: one set of negative assertions holds each door\'s stream to its paged read while the session emits every event type', async (st) => {
    const s = pub(sessionId);
    const base = `http://127.0.0.1:${server!.port}/api`;
    // What only tool output carries, stored and live, and what only the owner's live events carry.
    const TOOL = {
      input: `stored-tool-input-${RUN}`,
      result: `stored-tool-result-${RUN}`,
      background: `stored-background-command-${RUN}`,
      liveOutput: `live-tool-output-${RUN}`,
      liveInput: `live-tool-input-${RUN}`,
      liveResult: `live-tool-result-${RUN}`,
    };
    const OWNER_ONLY = {
      approval: `approval-input-${RUN}`,
      translation: `translation-text-${RUN}`,
      progress: `task-progress-${RUN}`,
      tombstone: `tombstone-${RUN}`,
      legacyLive: `legacy-stored-live-${RUN}`,
    };
    const ids = { owner: ownerId, guest: guestId, workspace: workspaceId, runner: runnerId };
    const neverShown = [...Object.values(SECRET), ...Object.values(ids).map(pub), ...Object.values(ids), ...Object.values(OWNER_ONLY)];

    // A task link that opens this session as one of its task's runs, with Tool output off.
    const taskId = randomUUID();
    await db.task.create({
      data: {
        id: taskId, ownerId, title: `The guests' task ${RUN}`, creatorType: CreatorType.USER, creatorId: ownerId,
        completionCriterion: TaskCompletionCriterion.EVIDENCE_JUDGMENT,
      },
    });
    await db.session.update({ where: { id: sessionId }, data: { taskId } });
    const taskToken = randomBytes(24).toString('base64url');
    await sql.query(
      `INSERT INTO share_link (id, owner_id, token, task_id, include) VALUES (gen_random_uuid(), $1::uuid, $2, $3::uuid, $4::jsonb)`,
      [ownerId, taskToken, taskId, JSON.stringify({ conversations: true, toolOutput: false })],
    );

    // Stored history the streams replay: tool bodies, a background task, thinking, a progress ping, a stored status,
    // and two live-only rows an older API persisted (fenced from every read).
    const stored = async (type: string, payload: unknown) => {
      await event(type, payload);
      return eventSeq;
    };
    await stored('thinking', { text: `Thinking it over ${RUN}` });
    const cursor = await stored('tool_use', { id: 'toolu_stored', name: 'Bash', input: { command: `echo ${TOOL.input}` } });
    await stored('tool_result', { toolUseId: 'toolu_stored', content: TOOL.result, isError: false });
    await stored('background_task', { shellId: 'bg_1', toolUseId: 'toolu_stored', status: 'completed', command: TOOL.background });
    await stored('system', { model: null, subtype: 'status', sessionId: SECRET.runtime });
    await stored('status', { status: 'RUNNING' });
    await stored('tool_output', { toolUseId: 'toolu_stored', output: OWNER_ONLY.legacyLive });
    await stored('task_progress', { toolUseId: 'toolu_stored', description: OWNER_ONLY.legacyLive });

    // ── the doors ─────────────────────────────────────────────────────────────────────────────
    const doors: Array<{ name: string; toolOutput: boolean; streamPath: string; readPath: string; bearer?: string }> = [
      { name: 'guest', toolOutput: true, streamPath: `/guest-sessions/${s}/stream?access_token=${guestLogin}`, readPath: `/guest-sessions/${s}/events`, bearer: guestLogin },
      { name: 'session link (Tool output on)', toolOutput: true, streamPath: `/shared/${shareToken}/stream`, readPath: `/shared/${shareToken}/events` },
      { name: 'task link conversation (Tool output off)', toolOutput: false, streamPath: `/shared/${taskToken}/sessions/${s}/stream`, readPath: `/shared/${taskToken}/sessions/${s}/events` },
    ];
    const streams: HeldStream[] = [];
    st.after(() => streams.forEach((held) => held.close()));
    for (const door of doors) {
      const held = await openStream(`${base}${door.streamPath}`);
      streams.push(held);
      assert.equal(held.status, 200, `${door.name}: ${held.status}`);
      assert.match(String(held.headers['content-type']), /^text\/event-stream/, door.name);
      await held.until((f) => f.type === 'head', `${door.name}: the opening head`);
    }
    // A second guest of the same session, watching too: what (6) holds is that it is told nothing of the first's.
    const bobId = randomUUID();
    const bobEmail = `bob.${RUN}@secret-mail.invalid`;
    await db.user.create({ data: { id: bobId, email: bobEmail, name: `Bob Guest ${RUN}`, passwordHash: 'x' } });
    ok(await api('POST', `/sessions/${s}/guests`, ownerLogin, { email: bobEmail }), 'inviting a second guest');
    const bobLogin = await jwt.signAsync({ sub: bobId, email: bobEmail });
    const bob = await openStream(`${base}/guest-sessions/${s}/stream?access_token=${bobLogin}`);
    streams.push(bob);
    assert.equal(bob.status, 200, `the second guest: ${bob.status}`);
    await bob.until((f) => f.type === 'head', 'the second guest: the opening head');
    // A guest stream resumed from a cursor replays exactly the gap after it.
    const resumed = await openStream(`${base}/guest-sessions/${s}/stream?sinceSeq=${cursor}&access_token=${guestLogin}`);
    streams.push(resumed);
    assert.equal(resumed.status, 200);

    // Refused as a status, before anything is read: a stranger on the guest door, the owner (no guest of their own
    // session), a session link asked for a conversation, and a token that opens nothing.
    const strangerLogin = await jwt.signAsync({ sub: randomUUID(), email: `stranger.${RUN}@x.invalid` });
    for (const [what, path, status] of [
      ['a stranger', `/guest-sessions/${s}/stream?access_token=${strangerLogin}`, 404],
      ['the owner on the guest door', `/guest-sessions/${s}/stream?access_token=${ownerLogin}`, 404],
      ['no sign-in', `/guest-sessions/${s}/stream`, 401],
      ['a session link asked for a conversation', `/shared/${shareToken}/sessions/${s}/stream`, 404],
      ['a token that opens nothing', `/shared/${randomBytes(24).toString('base64url')}/stream`, 404],
      ['a task link asked for its root as a session', `/shared/${taskToken}/stream`, 404],
    ] as const) {
      const refused = await openStream(`${base}${path}`);
      await refused.ended;
      assert.equal(refused.status, status, `${what}: ${refused.status} ${refused.body().slice(0, 200)}`);
      assert.deepEqual(refused.frames, [], `${what}: a refusal sent frames`);
    }

    // ── the owner's session emits every event type ─────────────────────────────────────────────
    // Published as another apiserver would publish them (RealtimeService.publish → NOTIFY), so they reach the
    // server's hub exactly as the live half of every stream reads it. A durable one is stored first, as ingest does.
    const notify = (e: Json) => sql.query(`SELECT pg_notify('orbit_event', $1)`, [
      JSON.stringify({ i: `viewer-spec-${RUN}`, r: sessionId, e: { ts: new Date().toISOString(), ...e } }),
    ]);
    const live = (type: string, payload: unknown, seq = 0) => notify({ seq, type, payload });
    const durable = async (type: string, payload: unknown) => live(type, payload, await stored(type, payload));
    const NEW_TITLE = `Renamed while watched ${RUN}`;
    const approvalId = randomUUID();
    // The owner's mode change rides the same burst: the guest's head says the new word (D3), a link's says none.
    await db.session.update({ where: { id: sessionId }, data: { title: NEW_TITLE, turnState: null, permissionMode: 'plan' } });
    await db.approval.create({ data: { id: approvalId, sessionId, toolName: 'Bash', input: { command: OWNER_ONLY.approval } } });
    await live('text_delta', { text: 'Hel' });
    await live('thinking_delta', { text: 'hmm' });
    await live('tool_output', { toolUseId: 'toolu_live', output: TOOL.liveOutput });
    await live('background_output', { shellId: 'bg_1', output: TOOL.liveOutput });
    await live('approval_request', { id: approvalId, toolName: 'Bash', input: { command: OWNER_ONLY.approval } });
    await live('queued_turns_changed', {});
    await live('translation', { of: 2, lang: 'zh', text: OWNER_ONLY.translation });
    await live('task_progress', { toolUseId: 'toolu_live', description: OWNER_ONLY.progress });
    await live('tombstone', { reason: OWNER_ONLY.tombstone });
    await live('status', { status: 'AWAITING_INPUT' });
    await live('status', { status: 'AWAITING_INPUT', final: true }, Number.MAX_SAFE_INTEGER);
    await live('resync', {});
    await live('session_updated', {});
    await live('some_future_live_type', { secret: OWNER_ONLY.tombstone });
    await durable('system', { model: null, subtype: 'status', sessionId: SECRET.runtime });
    await durable('tool_use', { id: 'toolu_live', name: 'Bash', input: { command: `echo ${TOOL.liveInput}` } });
    await durable('tool_result', { toolUseId: 'toolu_live', content: TOOL.liveResult, isError: false });
    await durable('assistant', { text: `Done ${RUN}.` });
    const lastSeq = eventSeq;

    for (const [i, door] of doors.entries()) {
      const held = streams[i]!;
      await held.until((f) => f.seq === lastSeq, `${door.name}: the last reply`);
      await held.until(
        (f) => f.type === 'head' && f.payload.title === NEW_TITLE && f.payload.runState === 'AWAITING_INPUT'
          && f.payload.waitingOnOwner === true && f.payload.permissionMode === (door.name === 'guest' ? 'plan' : undefined),
        `${door.name}: the head after the rename, the status, the card and the mode change`,
      );
    }
    await resumed.until((f) => f.seq === lastSeq, 'the resumed stream: the last reply');
    // Let anything late (a second head read) arrive before the frames are judged.
    await new Promise((r) => setTimeout(r, 600));
    // The queued_turns_changed above came while no guest's own messages had changed: no stream was told anything.
    const ownSignals = (held: HeldStream) => held.frames.filter((f) => f.type === 'guest_turns_changed');
    for (const [what, held] of [['the guest', streams[0]!], ['the second guest', bob], ['the resumed guest stream', resumed]] as const) {
      assert.deepEqual(ownSignals(held), [], `${what}: told of a change to nothing of theirs`);
    }

    // ── (6) the guest's own held message ─────────────────────────────────────────────────────────
    // Held as a send under the owner's translation writes it when the translator fails (turn-translation.ts), then
    // announced as every change to a held message is: queued_turns_changed, published as another apiserver would.
    const HELD_WORDS = `把测试也检查一下 ${RUN}`;
    const heldSeq = 1 + ((await db.conversationTurn.aggregate({ where: { sessionId }, _max: { seq: true } }))._max.seq ?? 0);
    const heldTurn = await db.conversationTurn.create({
      data: {
        sessionId, seq: heldSeq, clientTurnId: randomUUID(), kind: 'message', content: HELD_WORDS, status: 'HELD',
        displayPrompt: HELD_WORDS, translationState: 'FAILED', translationLang: 'zh-Hans',
        translationFailureReason: 'HTTP', translationHttpStatus: 503,
        externalSenderSource: 'ORBIT_GUEST', externalSenderId: guestId, externalSenderName: GUEST_NAME,
      },
      select: { id: true },
    });
    await live('queued_turns_changed', {});
    await streams[0]!.until((f) => f.type === 'guest_turns_changed', 'the guest: told its own message changed');
    await resumed.until((f) => f.type === 'guest_turns_changed', 'the resumed guest stream: told its own message changed');
    await new Promise((r) => setTimeout(r, 600));

    const own = ok(await api('GET', `/guest-sessions/${s}/turns`, guestLogin), "the guest's own turns");
    assert.deepEqual(
      (own.json as Json[]).map((t) => ({ turnId: toUuid(t.turnId), kind: t.kind, content: t.content, translation: t.translation })),
      [{
        turnId: heldTurn.id, kind: 'message', content: HELD_WORDS,
        translation: { state: 'FAILED', from: 'zh-Hans', original: HELD_WORDS, failureReason: 'HTTP', httpStatus: 503 },
      }],
      `the guest reads its own held message and its state: ${own.text.slice(0, 500)}`,
    );
    const ownCrossed = redLineCrossings({ text: own.text, json: { turns: own.json } }, neverShown);
    assert.deepEqual(ownCrossed, { values: [], fields: [] }, "the guest's own turns cross the red line");
    const bobs = ok(await api('GET', `/guest-sessions/${s}/turns`, bobLogin), "the second guest's turns");
    assert.deepEqual(bobs.json, [], `the second guest reads another guest's message: ${bobs.text.slice(0, 300)}`);
    assert.equal(bobs.text.includes(HELD_WORDS), false);
    for (const path of [`/shared/${shareToken}/turns`, `/shared/${taskToken}/sessions/${s}/turns`]) {
      const linkRead = await api('GET', path, undefined);
      assert.equal(linkRead.status, 404, `a link reads turns at ${path}: ${linkRead.status} ${linkRead.text.slice(0, 200)}`);
      assert.equal(linkRead.text.includes(HELD_WORDS), false);
    }
    // The same message, read by the owner's queue, is there: the guest's read is a narrowing of it, not a copy.
    const ownerQueue = ok(await api('GET', `/sessions/${s}/turns`, ownerLogin), "the owner's queue");
    assert.ok((ownerQueue.json as Json[]).some((t) => toUuid(t.turnId) === heldTurn.id), "the owner's queue has the guest's held message");

    assert.equal(ownSignals(streams[0]!).length, 1, 'the guest: one signal for one change');
    assert.deepEqual(ownSignals(bob), [], 'the second guest is told of the first guest\'s message');
    for (const [i, door] of doors.entries()) {
      if (i === 0) continue;
      assert.deepEqual(ownSignals(streams[i]!), [], `${door.name}: told of a guest's message`);
    }
    for (const held of streams) {
      assert.equal(held.texts.some((text) => text.includes(HELD_WORDS)), false, 'a stream carries the held message');
    }

    // ── one set of assertions, both doors ──────────────────────────────────────────────────────
    for (const [i, door] of doors.entries()) {
      const held = streams[i]!;
      const page = ok(await api('GET', `${door.readPath}?after=0&limit=500`, door.bearer), `${door.name}: the read`);
      const { events: readEvents, markers: _markers, after: _after, ...readHeader } = page.json;
      // The read itself keeps the red line (as (4) holds every other read).
      const readCrossed = redLineCrossings(page, neverShown);
      assert.deepEqual(readCrossed, { values: [], fields: [] }, `${door.name}: the read crosses the red line`);
      assert.deepEqual(
        viewerStreamCrossings({
          readEvents, readHeader, toolOutput: door.toolOutput, frames: held.frames, texts: held.texts, neverShown,
          guest: door.name === 'guest',
        }),
        [],
        `${door.name}: the stream carries what its read does not`,
      );
      const types = new Set(held.frames.map((f) => f.type as string));
      // Deltas arrive on every stream; tool output only where the read shows it.
      assert.ok(types.has('text_delta') && types.has('thinking_delta'), `${door.name}: no deltas: ${[...types].join(',')}`);
      assert.equal(types.has('tool_output'), door.toolOutput, `${door.name}: tool_output`);
      assert.equal(types.has('background_output'), door.toolOutput, `${door.name}: background_output`);
      assert.ok(types.has('resync'), `${door.name}: resync`);
      for (const value of Object.values(TOOL)) {
        assert.equal(held.texts.some((text) => text.includes(value)), door.toolOutput, `${door.name}: ${value}`);
      }
      // The durable frames are the read's durable events: replayed and live alike.
      const durableSeqs = held.frames.filter((f) => f.seq > 0 && f.type !== 'head').map((f) => f.seq);
      const readSeqs = (readEvents as Json[]).map((e) => e.seq).filter((seq) => durableSeqs.includes(seq));
      assert.deepEqual(durableSeqs, readSeqs, `${door.name}: the durable frames, in order`);
      assert.ok(durableSeqs.includes(lastSeq) && durableSeqs.includes(cursor), `${door.name}: replay and live both reached it`);
      // Heads: the first says how it stood, the last what `events?after=` says now, none repeats the one before.
      const heads = held.frames.filter((f) => f.type === 'head').map((f) => f.payload as Json);
      assert.equal(heads[0]!.title, TITLE, `${door.name}: the opening head`);
      assert.deepEqual(heads.at(-1), readHeader, `${door.name}: the last head is the read's header`);
      for (let h = 1; h < heads.length; h += 1) {
        assert.notDeepEqual(heads[h], heads[h - 1], `${door.name}: head ${h} repeats the one before`);
      }
      // The triggers (a rename, two statuses, a card) came within one 250 ms window: one read, not four.
      assert.ok(heads.length <= 3, `${door.name}: ${heads.length} heads for one burst of triggers`);
      assert.equal(readHeader.waitingOnOwner, true, `${door.name}: the read says the agent waits on the owner`);
      // D3: the guest's read and stream say the session's mode word; a link's say no mode at all.
      assert.equal(readHeader.permissionMode, door.name === 'guest' ? 'plan' : undefined, `${door.name}: the read's permission mode`);
      assert.equal('permissionMode' in readHeader, door.name === 'guest', `${door.name}: permissionMode on the read`);
    }
    // The resumed guest stream replayed only what came after its cursor, then went live.
    const resumedSeqs = resumed.frames.filter((f) => f.seq > 0 && f.type !== 'head').map((f) => f.seq);
    const after = ok(await api('GET', `/guest-sessions/${s}/events?after=${cursor}&limit=500`, guestLogin), 'the gap read');
    // (`status` excepted: a viewer stream says it as a head frame.)
    const gap = (after.json.events as Json[]).filter((e) => e.type !== 'status').map((e) => e.seq);
    assert.deepEqual(resumedSeqs, gap, 'the resumed stream is the read after its cursor');
    assert.ok(resumedSeqs.every((seq) => seq > cursor), 'the resumed stream replayed what it already had');
  });
});
