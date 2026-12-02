/**
 * The Drive chat's server side (drive/drive-chat.ts, drive-chat-notes.ts; migrations 1680–1681 and 2047; project "Drive
 * chat: manage files by talking to an agent", board docs/mocks/drive-chat/01-board.html; docs/drive-chat-runs-on-cloud.md),
 * held against the whole application in this process with Orbit Cloud switched on (test-support/drive-chat-cloud-app.ts)
 * over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-chat.pg.spec.ts
 *
 * Every account here that chats has an Orbit Cloud runner, seeded as its managed mapping: every new chat runs there, in
 * the account's Drive-chat workspace, whatever the body names (docs/drive-chat-runs-on-cloud.md Rule 1, S3).
 *
 *   1. create: `POST /api/drive/chats` makes an ordinary session of the Drive-chat workspace with `opened_by`
 *      DRIVE_CHAT, and files its first turn with it — the owner's words alone, under the client's UUID, with the folder
 *      and the selection as ids; the session reads `chatOrigin: DRIVE_CHAT` ("From Drive"); a malformed body and a
 *      session header are refused and make nothing; another account's workspace named in the body is ignored, not
 *      reached; a driveContext sent to a session that is no Drive chat is refused;
 *   2. the delivered note: the first delivery appends `<orbit_drive_chat>` with the Drive-chat guidance (the session's
 *      own uploads directory in it), the folder's path and each selected file's path, kind, size and last writer, read
 *      at delivery, an item in Trash or not the owner's left out and said so; a later message carries its own folder and
 *      selection without the guidance; the guidance comes again when its text changes;
 *   3. where it runs: an account with no Orbit Cloud yet is refused and GET says why; with one, every chat runs in its
 *      one Drive-chat workspace, a body's workspaceId ignored, and GET names it;
 *   4. the delivered note of a chat made before, on another workspace of an Orbit Cloud runner: its guidance says
 *      ~/Drive, and a claim rolled back leaves it to be sent again;
 *   5. list, search and paging: Open first — the ones that need the owner, then the ones working, then the one last
 *      spoken in — then Completed; 50 to a page with `more`; `?status=`, `?q=` and `?offset=`; the round button's counts
 *      over all; Trash and other accounts left out.
 *   6. noFolder: the owner removed the folder chip, so the first turn is filed with no folder and no selection and its
 *      note names none; folderId left out still means the top level.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  DRIVE_CHAT_CWD_V1,
  DRIVE_CHAT_RULES,
  MANAGED_RUNNER_GENERATION_HEADER,
  MANAGED_RUNNER_INSTANCE_CAPABILITY,
  MANAGED_RUNNER_POD_UID_HEADER,
  driveChatGuidance,
  driveChatUploadsDir,
  sessionOriginTag,
  toUuid,
  uuidToBase62,
  type DriveChatGuidanceWhere,
} from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, type Reply } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { controlPlaneNoteOf } from '../runner-api/control-plane-note';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';
import { isOwnerTurn } from '../wiki/wiki.service';
import { appendDriveChatNotes, driveChatGuidanceDigest } from './drive-chat-notes';
import { DriveService } from './drive.service';
// The runner's routes answered over plain HTTP in this process, as a link gateway forwards them (no gateway here).
import '../test-support/daemon-routes-over-http';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const ENGINES = [{ engine: 'claude', installed: true, auth: 'yes', version: '2.3.0' }];
const CAPABILITIES = 'source-pin/v1';
const IDLE = { activeTurns: 0, backgroundJobs: 0, operations: 0, unflushedEvents: 0, idleSeconds: 1 };
const pub = (id: string) => uuidToBase62(id);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

interface Machine {
  runnerId: string;
  token: string;
}

/** An account's Orbit Cloud runner: its runner, as its instance of generation 1 calls. */
interface Cloud extends Machine {
  podUid: string;
}

test('the Drive chat: made as a session of the Drive-chat workspace on Orbit Cloud, listed Open then Completed, each turn with its folder and selection', {
  skip: !URL_, concurrency: 1, timeout: 900_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const scratch = mkdtempSync(path.join(tmpdir(), 'drive-chat-'));
  let booted: DriveChatApp | undefined;
  t.after(async () => {
    await booted?.close();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(scratch, { recursive: true, force: true });
  });
  // No model titles a chat here: the titles this spec sets are the ones it reads.
  booted = await bootDriveChatApp({ url, scratch, label: 'drive-chat', cloud: 'on', prisma: prisma as unknown as PrismaService });
  const app = booted;
  const api = (method: string, route: string, bearer?: string, body?: unknown, headers?: Record<string, string>): Promise<Reply> =>
    call(app.server, method, route, bearer, body, headers);

  // Signed in with the app's own secret, as a login would issue: no sign-in hook makes a mapping this spec did not write.
  const account = async (name: string) => {
    const id = randomUUID();
    await sql.query(`INSERT INTO "user" (id, email, name, role) VALUES ($1, $2, $3, 'MEMBER')`, [id, `${name}-${RUN}@drive-chat.invalid`, name]);
    return { id, token: await app.bearer(id) };
  };
  const owner = await account('owner');
  const stranger = await account('stranger');
  const newcomer = await account('newcomer');
  const clouded = await account('clouded');

  const register = async (bearer: string, name: string): Promise<Machine> => {
    const minted = await api('POST', '/api/runners/enrollment-tokens', bearer, { label: `drive chat ${RUN}` });
    assert.equal(minted.status, 201, minted.text);
    const registered = await api('POST', '/api/runner/register', undefined, { enrollmentToken: minted.json.token, name, hostname: name });
    assert.equal(registered.status, 201, registered.text);
    return { runnerId: toUuid(registered.json.runnerId), token: registered.json.runnerToken };
  };
  const beat = async (machine: Machine) => {
    const reply = await api('POST', '/api/runner/heartbeat', machine.token, { status: 'ONLINE', engines: ENGINES },
      { 'x-orbit-runner-capabilities': CAPABILITIES });
    assert.equal(reply.status < 300, true, reply.text);
  };
  /** The account's Orbit Cloud runner: its managed mapping READY, and its instance up on an image that works in the drive. */
  const cloudOf = async (who: { id: string }, name: string): Promise<Cloud> => {
    const runnerId = randomUUID();
    const token = `drive-chat-cloud-${randomUUID()}`;
    await prisma.runner.create({ data: { id: runnerId, ownerId: who.id, name, tokenHash: sha256(token) } });
    const podUid = randomUUID();
    await prisma.managedRunner.create({
      data: {
        ownerId: who.id, runnerId, clusterKey: `drive-chat-spec-${RUN}`, namespace: 'orbit', pvcName: `mr-data-${runnerId}`,
        desiredState: 'RUNNING', managementState: 'READY', generation: 1, podUid, initialProvider: 'claude',
      },
    });
    const cloud = { runnerId, token, podUid };
    await cloudBeat(cloud);
    return cloud;
  };
  /** The Cloud runner's heartbeat: online, by the runners list's rule, for the next 90 seconds. */
  const cloudBeat = async (cloud: Cloud) => {
    const reply = await api('POST', '/api/runner/heartbeat', cloud.token,
      { status: 'ONLINE', engines: ENGINES, version: '0.1.0', managedWorkload: IDLE }, cloudHeaders(cloud));
    assert.equal(reply.status < 300, true, reply.text);
  };
  const cloudHeaders = (cloud: Cloud) => ({
    'x-orbit-runner-capabilities': [MANAGED_RUNNER_INSTANCE_CAPABILITY, 'session-terminal-handoff-v1', CAPABILITIES, DRIVE_CHAT_CWD_V1].join(','),
    [MANAGED_RUNNER_GENERATION_HEADER]: '1',
    [MANAGED_RUNNER_POD_UID_HEADER]: cloud.podUid,
  });
  const hpc = await register(owner.token, `hpc-${RUN}`);
  const strangers = await register(stranger.token, `strangers-${RUN}`);
  const laptop = await register(clouded.token, `laptop-${RUN}`);
  for (const machine of [hpc, strangers, laptop]) await beat(machine);
  const ownerCloud = await cloudOf(owner, `owner-cloud-${RUN}`);
  const cloudedCloud = await cloudOf(clouded, `cloud-${RUN}`);

  const workspace = async (ownerId: string, runnerId: string, name: string, workDir = `/srv/${name}`) => {
    const id = randomUUID();
    await sql.query(
      `INSERT INTO "workspace" (id, name, owner_id, runner_id, work_dir, enable_worktree) VALUES ($1, $2, $3, $4, $5, false)`,
      [id, name, ownerId, runnerId, workDir],
    );
    return id;
  };
  const wsA = await workspace(owner.id, hpc.runnerId, 'files-a');
  const wsStranger = await workspace(stranger.id, strangers.runnerId, 'theirs');
  const wsLaptop = await workspace(clouded.id, laptop.runnerId, 'laptop');
  // A workspace the clouded account made on its Orbit Cloud runner before Drive chats had one of their own.
  const wsCloud = await workspace(clouded.id, cloudedCloud.runnerId, 'Orbit Cloud', '/home/orbit');

  // ── the owner's drive ───────────────────────────────────────────────────────────────────────────────────────
  const drive = new DriveService(prisma as never);
  const projects = await drive.createFolder(owner.id, { name: 'Projects' });
  const year = await drive.createFolder(owner.id, { parentId: projects.id, name: '2026' });
  const report = await drive.createFile(owner.id, { parentId: year.id, name: 'report "final".pdf' });
  const notes = await drive.createFile(owner.id, { parentId: projects.id, name: 'notes.txt' });
  const old = await drive.createFile(owner.id, { parentId: year.id, name: 'old.txt' });
  await drive.moveToTrash(owner.id, old.id);
  const theirs = await drive.createFile(stranger.id, { name: 'secret.txt' });
  const WRITER_SESSION = randomUUID();
  await sql.query(
    `UPDATE "drive_entry" SET "size_bytes" = 1234567, "last_writer_kind" = 'AGENT', "last_writer_session_id" = $2::uuid,
            "last_written_at" = '2026-11-20T09:30:00Z' WHERE "id" = $1::uuid`, [report.id, WRITER_SESSION]);
  await sql.query(
    `UPDATE "drive_entry" SET "size_bytes" = 512, "last_writer_kind" = 'OWNER', "last_writer_session_id" = NULL,
            "last_written_at" = '2026-11-21T14:05:00Z' WHERE "id" = $1::uuid`, [notes.id]);

  const chats = '/api/drive/chats';
  const create = (body: Record<string, unknown>, bearer = owner.token, headers?: Record<string, string>) =>
    api('POST', chats, bearer, { clientTurnId: randomUUID(), text: 'Sort these into folders by year.', ...body }, headers);
  const list = (query = '', bearer = owner.token, headers?: Record<string, string>) => api('GET', `${chats}${query}`, bearer, undefined, headers);
  const sessionRow = async (id: string) => (await sql.query(`SELECT * FROM "session" WHERE "id" = $1::uuid`, [id])).rows[0];
  const turnsOf = async (sessionId: string) =>
    (await sql.query(`SELECT * FROM "conversation_turn" WHERE "session_id" = $1::uuid ORDER BY "seq"`, [sessionId])).rows;
  const driveChatsOf = async (ownerId: string) =>
    Number((await sql.query(`SELECT count(*)::int AS n FROM "session" WHERE "owner_id" = $1::uuid AND "opened_by" = 'DRIVE_CHAT'`, [ownerId])).rows[0].n);
  const driveWorkspaceOf = async (ownerId: string): Promise<string | undefined> => (await sql.query(
    `SELECT "id"::text AS id FROM "workspace" WHERE "owner_id" = $1::uuid AND "system_purpose" = 'DRIVE_CHAT' AND "deleted_at" IS NULL`,
    [ownerId])).rows[0]?.id;
  const guidance = (where: DriveChatGuidanceWhere) => ['How to work in this chat:', ...driveChatGuidance(where).map((line) => `- ${line}`)];
  const inDrive = (sessionId: string): DriveChatGuidanceWhere => ({ kind: 'DRIVE', uploadsDir: driveChatUploadsDir(sessionId) });

  const WORDS = 'Rename the report so it says the year, and tidy this folder.';
  const SELECTED = [pub(report.id), pub(notes.id), pub(old.id), pub(theirs.id), pub(report.id)];
  let deliveryChat = '';
  let ownerDriveWs = '';

  await t.test('1. create: a session of the Drive-chat workspace, opened by DRIVE_CHAT, its first turn the owner\'s words with the folder and selection as ids', async () => {
    const clientTurnId = randomUUID();
    const answer = await create({ text: WORDS, clientTurnId, folderId: pub(year.id), entryIds: SELECTED });
    assert.equal(answer.status, 201, answer.text);
    deliveryChat = toUuid(answer.json.sessionId);
    ownerDriveWs = (await driveWorkspaceOf(owner.id))!;
    assert.ok(ownerDriveWs, 'the first chat made the Drive-chat workspace');
    const chat = answer.json.chat;
    assert.deepEqual(
      [toUuid(chat.sessionId), chat.status, chat.open, chat.completed, chat.working, chat.needsYou, toUuid(chat.workspaceId), typeof chat.title, typeof chat.lastActiveAt],
      [deliveryChat, 'PENDING', true, false, true, 0, ownerDriveWs, 'string', 'string'],
      'the answer is the chat as the list serves it',
    );
    assert.deepEqual([toUuid(answer.json.workspace.id), answer.json.workspace.name, answer.json.workspace.runner, answer.json.workspace.online],
      [ownerDriveWs, 'Drive', `owner-cloud-${RUN}`, true], 'and where it runs');

    const row = await sessionRow(deliveryChat);
    assert.deepEqual([row.opened_by, row.workspace_id, row.assigned_runner_id, row.prompt, row.wiki_chat_space_id],
      ['DRIVE_CHAT', ownerDriveWs, ownerCloud.runnerId, WORDS, null], 'an ordinary session of the Drive-chat workspace, opened by DRIVE_CHAT');
    const turns = await turnsOf(deliveryChat);
    assert.equal(turns.length, 1, 'one turn, the one the create filed');
    assert.deepEqual(
      [turns[0].seq, turns[0].kind, turns[0].content, turns[0].client_turn_id, turns[0].send_intent],
      [1, 'message', WORDS, clientTurnId, 'NEXT_TURN'],
      "the owner's words under the client's UUID, with an explicit routing intent",
    );
    assert.deepEqual(turns[0].drive_context, { folderId: year.id, entryIds: [report.id, notes.id, old.id, theirs.id] },
      'the folder and the selection as UUIDs, each item once; nothing read yet');
    assert.equal(isOwnerTurn({ kind: turns[0].kind, sendIntent: turns[0].send_intent, clientTurnId: turns[0].client_turn_id }), true,
      'first-hand: the owner\'s own words');
    const queued = await api('GET', `/api/sessions/${pub(deliveryChat)}/turns`, owner.token);
    assert.deepEqual([queued.status, queued.json], [200, []], 'its opening turn is its prompt, no queued follow-up');

    const detail = await api('GET', `/api/sessions/${pub(deliveryChat)}`, owner.token);
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.chatOrigin, 'DRIVE_CHAT');
    assert.equal(sessionOriginTag(detail.json.chatOrigin), 'From Drive', 'the header tag reads From Drive');
    assert.equal(sessionOriginTag('WIKI_CHAT'), 'From Wiki', 'from the one table that reads From Wiki for a wiki chat');
    assert.equal(detail.json.openedBy, undefined, 'openedBy itself stays internal');

    const before = await driveChatsOf(owner.id);
    const refusals: Array<[string, Reply, number, string?]> = [
      ['no words', await create({ text: '   ' }), 400],
      ['no client UUID', await create({ clientTurnId: 'turn-1' }), 400],
      ['a selection that is not ids', await create({ entryIds: 'all' }), 400, 'DRIVE_CHAT_CONTEXT_INVALID'],
      ['an id that names no row', await create({ entryIds: ['not-an-id!'] }), 400, 'DRIVE_CHAT_CONTEXT_INVALID'],
      ['too many items', await create({ entryIds: Array.from({ length: DRIVE_CHAT_RULES.selectionMax + 1 }, () => pub(randomUUID())) }), 400, 'DRIVE_CHAT_CONTEXT_INVALID'],
      ['a session header', await create({}, owner.token, { 'x-orbit-session-id': pub(deliveryChat) }), 403, 'DRIVE_CHAT_OWNER_CHANNEL_ONLY'],
      ['a blank workspaceId', await create({ workspaceId: '  ' }), 400],
      ['a blank attachmentIds', await create({ attachmentIds: ' ' }), 400],
      ['a blank attachment id', await create({ attachmentIds: [''] }), 400],
    ];
    for (const [what, reply, status, code] of refusals) {
      assert.equal(reply.status, status, `${what}: ${reply.text}`);
      if (code) assert.equal(reply.json.code, code, `${what}: ${reply.text}`);
    }
    const header = await list('', owner.token, { 'x-orbit-session-id': pub(deliveryChat) });
    assert.deepEqual([header.status, header.json.code], [403, 'DRIVE_CHAT_OWNER_CHANNEL_ONLY'], 'the read is the owner\'s too');
    assert.equal(await driveChatsOf(owner.id), before, 'no refusal made a chat');

    // Another account's workspace named in the body is ignored, as every workspaceId is: the chat is the owner's, on
    // their own Orbit Cloud, and the stranger's workspace is not touched.
    const strangersBefore = Number((await sql.query(`SELECT count(*)::int AS n FROM "session" WHERE "workspace_id" = $1::uuid`, [wsStranger])).rows[0].n);
    const elsewhere = await create({ workspaceId: pub(wsStranger) });
    assert.equal(elsewhere.status, 201, elsewhere.text);
    assert.equal((await sessionRow(toUuid(elsewhere.json.sessionId))).workspace_id, ownerDriveWs);
    assert.equal(Number((await sql.query(`SELECT count(*)::int AS n FROM "session" WHERE "workspace_id" = $1::uuid`, [wsStranger])).rows[0].n),
      strangersBefore, 'nothing reached the stranger\'s workspace');
    // Not handed out with the chats below: it is parked, as a chat whose first turn ran is.
    await sql.query(`UPDATE "session" SET "turn_state" = NULL WHERE "id" = $1::uuid`, [toUuid(elsewhere.json.sessionId)]);

    // A later message of a session that is no Drive chat cannot carry a folder and a selection.
    const plain = await api('POST', '/api/sessions', owner.token, { prompt: 'An ordinary session.', workspaceId: pub(wsA) });
    assert.equal(plain.status, 201, plain.text);
    const plainId = toUuid(plain.json.id);
    const turnsBefore = (await turnsOf(plainId)).length;
    const outside = await api('POST', `/api/sessions/${pub(plainId)}/turns`, owner.token,
      { clientTurnId: randomUUID(), intent: 'NEXT_TURN', content: 'and this', driveContext: { folderId: null, entryIds: [] } });
    assert.equal(outside.status, 400, outside.text);
    assert.match(outside.text, /driveContext rides only on a message to a Drive chat/u);
    assert.equal((await turnsOf(plainId)).length, turnsBefore, 'and files no turn');
    assert.equal((await sessionRow(plainId)).opened_by, 'PERSON');
  });

  await t.test('2. delivered note: the first delivery appends <orbit_drive_chat>: the guidance, the folder and each selected file, read at delivery', async () => {
    // Read at delivery, not at the send: the report is renamed between the two.
    await sql.query(`UPDATE "drive_entry" SET "name" = 'report 2026.pdf' WHERE "id" = $1::uuid`, [report.id]);
    const headers = cloudHeaders(ownerCloud);
    const claim = await api('GET', '/api/runner/sessions/claim', ownerCloud.token, undefined, headers);
    assert.equal(claim.status, 200, claim.text);
    assert.equal(toUuid(claim.json?.sessionId ?? '00000000-0000-0000-0000-000000000000'), deliveryChat, claim.text.slice(0, 400));
    assert.deepEqual([claim.json.workDir, claim.json.driveChat], ['/home/orbit/Drive', true], 'it works in the mounted drive');
    assert.equal((await turnsOf(deliveryChat)).length, 1, 'the claim laid no second opening turn down');
    const leaseOwner = randomUUID();
    const taken = await api('POST', `/api/runner/sessions/${pub(deliveryChat)}/takeover-leases`, ownerCloud.token,
      { leaseOwner, expectedLeaseOwner: null }, headers);
    assert.equal(taken.status, 200, taken.text);
    const generation = randomUUID();
    const activated = await api('POST', `/api/runner/sessions/${pub(deliveryChat)}/activate-leases`, ownerCloud.token,
      { leaseOwner, leaseGeneration: generation }, headers);
    assert.equal(activated.status, 200, activated.text);
    const inbox = async () => {
      const answer = await api('GET', `/api/runner/sessions/${pub(deliveryChat)}/inbox?leaseGeneration=${generation}`, ownerCloud.token,
        undefined, headers);
      assert.equal(answer.status, 200, answer.text);
      assert.ok(answer.json?.turnId, `the inbox handed out no turn: ${answer.text}`);
      return { turnId: toUuid(answer.json.turnId), content: String(answer.json.content ?? '') };
    };
    const answered = (turnId: string) =>
      sql.query(`UPDATE "conversation_turn" SET "status" = 'ANSWERED', "answered_at" = now() WHERE "id" = $1::uuid`, [turnId]);
    const send = (body: Record<string, unknown>) =>
      api('POST', `/api/sessions/${pub(deliveryChat)}/turns`, owner.token, { clientTurnId: randomUUID(), intent: 'NEXT_TURN', ...body });

    const handed = await inbox();
    const [turn] = await turnsOf(deliveryChat);
    assert.equal(handed.turnId, turn.id);
    const NOTE = [
      '<orbit_drive_chat folder="/Projects/2026" selected="2">',
      ...guidance(inDrive(deliveryChat)),
      '',
      `The owner has the folder /Projects/2026 open (id ${pub(year.id)}).`,
      'Selected (2):',
      `- /Projects/2026/report 2026.pdf · file · 1.2 MB (1,234,567 bytes) · last written by an agent, in session ${pub(WRITER_SESSION)}, 2026-11-20 09:30 UTC · id ${pub(report.id)}`,
      `- /Projects/notes.txt · file · 512 bytes · last written by the owner, 2026-11-21 14:05 UTC · id ${pub(notes.id)}`,
      'Left out: 2 selected items that are not in the drive any more.',
      '</orbit_drive_chat>',
    ].join('\n');
    assert.equal(handed.content, `${WORDS}\n\n${NOTE}`, 'the words, then the note: Trash and another account\'s file left out');
    assert.ok(handed.content.includes('Your working directory is /home/orbit/Drive') && !handed.content.includes('~/Files'),
      'the chat works in the drive itself');
    assert.ok(handed.content.includes(`Your scratch directory is /home/orbit/.orbit/uploads/${deliveryChat}:`), 'its own scratch directory');
    assert.equal(turn.content, WORDS, "the turn's content is the owner's words alone");
    assert.equal(controlPlaneNoteOf(handed.content, turn.content), `\n\n${NOTE}`, 'the note recorded beside the echo is what delivery appended');
    assert.equal((await sessionRow(deliveryChat)).drive_chat_prompt_digest,
      driveChatGuidanceDigest(driveChatGuidance(inDrive(deliveryChat)).join('\n')), 'the guidance handed out is remembered');
    await answered(turn.id);

    // A later message: its own folder (the top level) and nothing selected; the guidance is not sent again.
    const top = await send({ content: 'What is at the top?', driveContext: { folderId: null, entryIds: [] } });
    assert.equal(top.status, 201, top.text);
    const second = await inbox();
    assert.equal(second.content, [
      'What is at the top?',
      '',
      '<orbit_drive_chat folder="/" selected="0">',
      "The owner has the drive's top level (/) open.",
      'Nothing is selected.',
      '</orbit_drive_chat>',
    ].join('\n'));
    const secondTurn = (await turnsOf(deliveryChat)).at(-1)!;
    assert.deepEqual([secondTurn.content, secondTurn.drive_context], ['What is at the top?', { folderId: null, entryIds: [] }]);
    await answered(second.turnId);

    // One that carries nothing goes as written.
    const bare = await send({ content: 'Thanks.' });
    assert.equal(bare.status, 201, bare.text);
    const third = await inbox();
    assert.equal(third.content, 'Thanks.', 'no folder, no selection, the guidance already sent: nothing appended');
    await answered(third.turnId);

    // A context of the wrong shape files nothing.
    const turnsBefore = (await turnsOf(deliveryChat)).length;
    const bad = await send({ content: 'and these', driveContext: { folderId: pub(year.id), entryIds: [42] } });
    assert.equal(bad.status, 400, bad.text);
    assert.equal(bad.json.code, 'DRIVE_CHAT_CONTEXT_INVALID');
    assert.equal((await turnsOf(deliveryChat)).length, turnsBefore, 'nothing filed');

    // The guidance's text changed since it was sent (a release, or the session's machine): it comes again, once.
    await sql.query(`UPDATE "session" SET "drive_chat_prompt_digest" = 'an older text' WHERE "id" = $1::uuid`, [deliveryChat]);
    const again = await send({ content: 'Now move the report into Archive.', driveContext: { folderId: pub(projects.id), entryIds: [pub(report.id)] } });
    assert.equal(again.status, 201, again.text);
    const fourth = await inbox();
    assert.equal(fourth.content, [
      'Now move the report into Archive.',
      '',
      '<orbit_drive_chat folder="/Projects" selected="1">',
      ...guidance(inDrive(deliveryChat)),
      '',
      `The owner has the folder /Projects open (id ${pub(projects.id)}).`,
      'Selected (1):',
      `- /Projects/2026/report 2026.pdf · file · 1.2 MB (1,234,567 bytes) · last written by an agent, in session ${pub(WRITER_SESSION)}, 2026-11-20 09:30 UTC · id ${pub(report.id)}`,
      '</orbit_drive_chat>',
    ].join('\n'));
    await answered(fourth.turnId);
    const fifth = await send({ content: 'And again.' });
    assert.equal(fifth.status, 201, fifth.text);
    assert.equal((await inbox()).content, 'And again.', 'the same text is not sent twice');
  });

  await t.test('3. where it runs: refused with no Orbit Cloud yet; with one, every chat in the one Drive-chat workspace, whatever the body names', async () => {
    // An account with no Orbit Cloud runner yet: GET says so and names no workspace; a create is refused and makes nothing.
    const none = await list('', newcomer.token);
    assert.equal(none.status, 200, none.text);
    assert.deepEqual([none.json.workspace, none.json.workspaceFrom, none.json.chats, none.json.more, none.json.cloud.state],
      [null, null, [], false, 'NOT_PROVISIONED']);
    const refused = await create({}, newcomer.token);
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'DRIVE_CHAT_CLOUD_NOT_PROVISIONED');
    assert.equal(await driveChatsOf(newcomer.id), 0, 'nothing made');
    assert.equal(await driveWorkspaceOf(newcomer.id), undefined, 'and no workspace');

    // The Orbit Cloud account, with no Drive chat yet: GET names no workspace but the runner a chat starts on.
    await cloudBeat(cloudedCloud);
    const first = await list('', clouded.token);
    assert.deepEqual([first.json.workspace, first.json.workspaceFrom, first.json.cloud.state, first.json.cloud.runner],
      [null, null, 'READY', `cloud-${RUN}`], 'no Drive chat yet: no workspace, and nothing written by reading');
    const onCloud = await create({}, clouded.token);
    assert.equal(onCloud.status, 201, onCloud.text);
    const cloudedDriveWs = (await driveWorkspaceOf(clouded.id))!;
    assert.equal((await sessionRow(toUuid(onCloud.json.sessionId))).workspace_id, cloudedDriveWs, 'a create naming none runs there');
    // A body naming a workspace — what every shipped client sends — lands in the same one.
    for (const named of [wsLaptop, wsCloud]) {
      const made = await create({ workspaceId: pub(named) }, clouded.token);
      assert.equal(made.status, 201, made.text);
      assert.equal((await sessionRow(toUuid(made.json.sessionId))).workspace_id, cloudedDriveWs, 'a named workspace is ignored');
    }
    const after = await list('', clouded.token);
    assert.deepEqual([toUuid(after.json.workspace.id), after.json.workspace.name, after.json.workspaceFrom], [cloudedDriveWs, 'Drive', 'ORBIT_CLOUD']);
    assert.equal(Number((await sql.query(
      `SELECT count(*)::int AS n FROM "workspace" WHERE "owner_id" = $1::uuid AND "system_purpose" IS NOT NULL`, [clouded.id])).rows[0].n), 1);
  });

  await t.test('4. a chat made before on another Orbit Cloud workspace: its guidance says ~/Drive; a delivery rolled back leaves it to be sent again', async () => {
    const chatId = randomUUID();
    await sql.query(
      `INSERT INTO "session"(id, title, prompt, owner_id, creator_id, workspace_id, assigned_runner_id, opened_by, num_turns, updated_at)
       VALUES ($1, 'What is in my drive?', 'What is in my drive?', $2, $2, $3, $4, 'DRIVE_CHAT', 0, clock_timestamp())`,
      [chatId, clouded.id, wsCloud, cloudedCloud.runnerId]);
    const deliver = (fail: boolean) => prisma.$transaction(async (tx) => {
      const out = await appendDriveChatNotes(tx as never, {
        ownerId: clouded.id, sessionId: chatId, runnerId: cloudedCloud.runnerId,
        turn: { seq: 1, kind: 'message', driveContext: { folderId: null, entryIds: [] } },
      }, 'What is in my drive?');
      if (fail) throw new Error('claim rolled back');
      return out;
    });
    await assert.rejects(deliver(true), /claim rolled back/u);
    assert.equal((await sessionRow(chatId)).drive_chat_prompt_digest, null, 'nothing remembered from a claim rolled back');
    const out = await deliver(false);
    assert.ok(out!.includes(`- ${driveChatGuidance({ kind: 'CLOUD' })[5]}`), out!);
    assert.match(out!, /mounted at ~\/Drive/u);
    assert.ok(!out!.includes('~/Files'), 'never the stale ~/Files');
    assert.match(out!, /Make every change to the drive with the drive_\* tools, never with file commands on ~\/Drive/u);
    assert.equal((await sessionRow(chatId)).drive_chat_prompt_digest, driveChatGuidanceDigest(driveChatGuidance({ kind: 'CLOUD' }).join('\n')));
  });

  await t.test('5. list/search/paging: Open (needs you, working, last spoken) then Completed, 50 to a page, ?status=, ?q=, ?offset=', async () => {
    for (let i = 0; i < 52; i += 1) {
      const made = await create({ text: `Chat number ${i}` });
      assert.equal(made.status, 201, made.text);
    }
    const ids: string[] = (await sql.query(
      `SELECT "id"::text AS id FROM "session" WHERE "owner_id" = $1::uuid AND "opened_by" = 'DRIVE_CHAT' ORDER BY "created_at", "id"`, [owner.id],
    )).rows.map((row: { id: string }) => row.id);
    // Case 1's two and these 52: more than a page.
    assert.ok(ids.length >= 54, `the owner's chats: ${ids.length}`);
    // Every chat parked and spoken in a minute apart, oldest first; then the facts the order reads. The facts, not the
    // stored word: since 1671 session.status is written from turn_state by its trigger.
    const base = Date.parse('2026-11-01T00:00:00.000Z');
    for (const [i, id] of ids.entries()) {
      await sql.query(
        `UPDATE "session" SET "turn_state" = NULL, "title" = $2, "last_turn_at" = $3, "completed_at" = NULL WHERE "id" = $1::uuid`,
        [id, `${i % 3 === 0 ? 'Invoices' : 'Photos'} chat ${i}`, new Date(base + i * 60_000).toISOString().replace('T', ' ').replace('Z', '')],
      );
    }
    const [needsYou, working, trashed, ...rest] = ids;
    const completed = rest.slice(0, 3);
    await sql.query(`UPDATE "session" SET "turn_state" = 'IN_FLIGHT' WHERE "id" = ANY($1::uuid[])`, [[needsYou, working]]);
    await prisma.approval.create({ data: { sessionId: needsYou, toolName: 'Bash', input: { command: 'mv a b' }, toolUseId: `tool-${RUN}` } });
    await sql.query(`UPDATE "session" SET "completed_at" = now() WHERE "id" = ANY($1::uuid[])`, [completed]);
    await sql.query(`UPDATE "session" SET "deleted_at" = now() WHERE "id" = $1::uuid`, [trashed]);
    const newestFirst = (list_: string[]) => [...list_].reverse();
    const open = rest.filter((id) => !completed.includes(id));
    const expected = [needsYou, working, ...newestFirst(open), ...newestFirst(completed)];
    const idsOf = (reply: Reply) => reply.json.chats.map((c: { sessionId: string }) => toUuid(c.sessionId));

    const page1 = await list();
    assert.equal(page1.status, 200, page1.text);
    assert.deepEqual(idsOf(page1), expected.slice(0, 50), 'needs you, then working, then the one last spoken in; 50 to a page');
    assert.equal(page1.json.more, true);
    assert.deepEqual(page1.json.fab, { needsYou: 1, working: true }, 'the round button\'s counts');
    const first = page1.json.chats[0];
    assert.deepEqual([first.needsYou, first.working, first.open, first.completed], [1, true, true, false]);
    const page2 = await list('?offset=50');
    assert.deepEqual([idsOf(page2), page2.json.more], [expected.slice(50), false], 'the rest, Completed last');
    assert.ok(!idsOf(page1).concat(idsOf(page2)).includes(trashed), 'a chat in Trash is not listed');

    const onlyCompleted = await list('?status=completed');
    assert.deepEqual([idsOf(onlyCompleted), onlyCompleted.json.more], [newestFirst(completed), false]);
    assert.ok(onlyCompleted.json.chats.every((c: { completed: boolean }) => c.completed));
    const onlyOpen = await list('?status=open&offset=2');
    assert.deepEqual(idsOf(onlyOpen), newestFirst(open).slice(0, 50), 'Open, passing over two');

    const invoices = expected.filter((id) => ids.indexOf(id) % 3 === 0);
    const found = await list(`?q=${encodeURIComponent('  INVOICES ')}`);
    assert.deepEqual([idsOf(found), found.json.more], [invoices, false], 'the chats whose title holds the words, without case, in the same order');
    assert.deepEqual(found.json.fab, page1.json.fab, 'the counts are over every chat whatever the page');
    const nothing = await list('?q=nothing-is-called-this');
    assert.deepEqual([nothing.status, nothing.json.chats, nothing.json.more], [200, [], false]);

    const others = await list('', stranger.token);
    assert.deepEqual([others.status, others.json.chats, others.json.workspace], [200, [], null], 'another account sees none of them');
    for (const bad of ['offset=-1', 'offset=one', 'status=done', `q=${'x'.repeat(DRIVE_CHAT_RULES.queryMax + 1)}`, 'offset=1&offset=2']) {
      const refused = await list(`?${bad}`);
      assert.equal(refused.status, 400, `${bad}: ${refused.text}`);
    }
  });

  await t.test('6. noFolder: the folder chip removed, the first turn carries no folder, and its note names none (not the top level)', async () => {
    // An account of its own, so the cases above keep their counts.
    const crossed = await account('crossed');
    const crossedCloud = await cloudOf(crossed, `crossed-${RUN}`);
    const before = await driveChatsOf(crossed.id);
    const refusals: Array<[string, Reply]> = [
      ['noFolder that is not a boolean', await create({ noFolder: 'yes' }, crossed.token)],
      ['noFolder with a folder', await create({ noFolder: true, folderId: pub(year.id) }, crossed.token)],
      ['noFolder with a selection', await create({ noFolder: true, entryIds: [] }, crossed.token)],
    ];
    for (const [what, reply] of refusals) assert.equal(reply.status, 400, `${what}: ${reply.text}`);
    assert.equal(await driveChatsOf(crossed.id), before, 'no refusal made a chat');

    const WORDS_ = 'What is taking up the most space?';
    const answer = await create({ text: WORDS_, noFolder: true }, crossed.token);
    assert.equal(answer.status, 201, answer.text);
    const chatId = toUuid(answer.json.sessionId);
    const [turn] = await turnsOf(chatId);
    assert.equal(turn.drive_context, null, 'no folder and no selection filed with the first turn');
    const out = await prisma.$transaction((tx) => appendDriveChatNotes(tx as never, {
      ownerId: crossed.id, sessionId: chatId, runnerId: crossedCloud.runnerId,
      turn: { seq: turn.seq, kind: 'message', driveContext: turn.drive_context },
    }, WORDS_));
    assert.equal(out, [
      WORDS_,
      '',
      ['<orbit_drive_chat>', ...guidance(inDrive(chatId)), '</orbit_drive_chat>'].join('\n'),
    ].join('\n'), 'the guidance alone: no folder attribute, no top-level line, no selection line');

    // Left out, the folder still means the top level, as before.
    const plain = await create({ text: 'And at the top?' }, crossed.token);
    assert.equal(plain.status, 201, plain.text);
    assert.deepEqual((await turnsOf(toUuid(plain.json.sessionId)))[0].drive_context, { folderId: null, entryIds: [] });
  });
});
