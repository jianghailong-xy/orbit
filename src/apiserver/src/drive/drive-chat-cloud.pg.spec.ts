/**
 * Every new Drive chat runs on the owner's Orbit Cloud runner, in one hidden Drive-chat workspace whose workDir is the
 * mounted drive (docs/drive-chat-runs-on-cloud.md S1-S8, the S9 pg spec), held against the whole application in this
 * process (test-support/drive-chat-cloud-app.ts: main.ts's steps, Orbit Cloud switched on over the in-memory Kubernetes
 * fake, its reconcile worker stopped so each mapping holds what this spec writes) over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-chat-cloud.pg.spec.ts
 *
 *   1. S2, S3: the first chat makes the workspace (DRIVE_CHAT, "Drive", the Cloud runner, /home/orbit/Drive, nothing
 *      made on the machine); a second chat, a body naming another workspace (as every shipped client sends one) and a
 *      racing pair all land in that one workspace;
 *   2. Rule 3, S7c, S7e: each state the Cloud runner cannot take a chat in answers its own 409 and makes nothing —
 *      NOT_PROVISIONED, FAILED, deleted (UNAVAILABLE), UPDATING, MODEL_UNAVAILABLE, an engine Drive chats do not run on —
 *      and the list names the state, with `workspace` null so a shipped client shows its picker and reads the refusal;
 *   3. Rule 4: asleep on an older report, waiting for capacity, failed with its retry scheduled: the chat is made,
 *      queued, and its demand recorded;
 *   4. S7e: that asleep runner comes up on an older image: it reads UPDATING and never claims the chat; reporting
 *      drive-chat-cwd/v1 it claims it, `driveChat` in the payload;
 *   5. S8: a Drive chat does not use up the managed runner's first-session check;
 *   6. S4: the list's workspace and `cloud` with its seed, never writing;
 *   7. S6: GET /workspaces, agent_list and the name-taken read do not see the workspace; edit, delete, reorder,
 *      permission rules and agent_update answer it as absent;
 *   8. S5: every door that stores or starts in a workspace refuses it as absent;
 *   9. Rule 5: chats made before on other workspaces still open and take messages;
 *  10. S7: the guidance's three branches, the Drive-chat one with the session's own uploads directory, at a new chat's
 *      first turn and again on an open chat's next turn after the text changed;
 *  11. S7d: neither heartbeat path (the route's full reconcile, a link beat's report) writes a probe of the drive,
 *      while both write the same probe of a workspace of the owner's own; Keep Free never holds a Drive chat, even on
 *      a reading below the runner's floor, and the runner claims it;
 *  12. Rule 3 on servers without a usable Orbit Cloud: switched off (DRIVE_CHAT_CLOUD_OFF, "not available on this
 *      server") and switched on with no environment (DRIVE_CHAT_CLOUD_UNAVAILABLE).
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  DRIVE_CHAT_CLOUD_COPY,
  DRIVE_CHAT_CWD_V1,
  MANAGED_RUNNER_GENERATION_HEADER,
  MANAGED_RUNNER_INSTANCE_CAPABILITY,
  MANAGED_RUNNER_POD_UID_HEADER,
  MANAGED_RUNNER_SLEEP_CAPABILITY,
  MODEL_UNAVAILABLE,
  driveChatGuidance,
  driveChatUploadsDir,
  toUuid,
  uuidToBase62,
} from '@orbit/shared';
import type { ManagedRunnerDesiredState, ManagedRunnerManagementState, Prisma, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, type Reply } from '../auth/pat-test-apiserver';
import { sessionDiskHoldSql } from '../common/runner-disk-gate';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { linkBeatDigests, writeLinkBeatReports } from '../runner-api/link-heartbeat';
import { RunnerOrchestrationAuthorizer } from '../runner-api/runner-orchestration-authorizer';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';
import { appendDriveChatNotes } from './drive-chat-notes';
// The runner's routes answered over plain HTTP in this process, as a link gateway forwards them (no gateway here).
import '../test-support/daemon-routes-over-http';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const pub = (id: string) => uuidToBase62(id);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const SIGNED_IN = [{ engine: 'claude', installed: true, auth: 'yes', version: '2.1.332' }];
const IDLE = { activeTurns: 0, backgroundJobs: 0, operations: 0, unflushedEvents: 0, idleSeconds: 1 };
const BASE_CAPABILITIES = [MANAGED_RUNNER_INSTANCE_CAPABILITY, MANAGED_RUNNER_SLEEP_CAPABILITY, 'session-terminal-handoff-v1', 'source-pin/v1'];
const DRIVE_DIR = '/home/orbit/Drive';

interface Cloud {
  id: string;
  token: string;
  runnerId: string;
  runnerToken: string;
  podUid: string;
}

test('Drive chats run in the owner\'s hidden Drive-chat workspace on Orbit Cloud', {
  skip: !URL_, concurrency: 1, timeout: 1_500_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const scratch = mkdtempSync(path.join(tmpdir(), 'drive-chat-cloud-'));
  let booted: DriveChatApp | undefined;
  t.after(async () => {
    await booted?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(scratch, { recursive: true, force: true });
  });
  booted = await bootDriveChatApp({ url, scratch, label: 'on', cloud: 'on', prisma: db as unknown as PrismaService });
  let app = booted;
  const api = (method: string, route: string, bearer?: string, body?: unknown, headers?: Record<string, string>): Promise<Reply> =>
    call(app.server, method, route, bearer, body, headers);

  // ── accounts, their Orbit Cloud runners and their mappings, as this spec writes them ─────────────────────────────
  const user = async (label: string) => {
    const made = await db.user.create({ data: { email: `${label}-${RUN}@drive-chat-cloud.invalid`, name: label } });
    return { id: made.id, token: await app.bearer(made.id) };
  };
  const cloudAccount = async (
    label: string,
    mapping: {
      managementState: ManagedRunnerManagementState;
      desiredState?: ManagedRunnerDesiredState;
      lastError?: Prisma.InputJsonValue;
      nextAttemptAt?: Date | null;
      initialProvider?: string | null;
    },
    runner: { reported?: string[]; engines?: Prisma.InputJsonValue } = {},
  ): Promise<Cloud> => {
    const owner = await user(label);
    const runnerId = randomUUID();
    const runnerToken = `drive-chat-cloud-${randomUUID()}`;
    await db.runner.create({
      data: {
        id: runnerId, ownerId: owner.id, name: `cloud-${label}-${RUN}`, tokenHash: sha256(runnerToken),
        ...(runner.reported ? { capabilities: runner.reported, capabilitiesReportedAt: new Date(Date.now() - 86_400_000) } : {}),
        ...(runner.engines ? { engines: runner.engines } : {}),
      },
    });
    const podUid = randomUUID();
    await db.managedRunner.create({
      data: {
        ownerId: owner.id, runnerId, clusterKey: `drive-chat-cloud-${RUN}`, namespace: 'orbit', pvcName: `mr-data-${runnerId}`,
        desiredState: mapping.desiredState ?? (mapping.managementState === 'SLEEPING' ? 'SLEEPING' : 'RUNNING'),
        managementState: mapping.managementState, generation: 1, podUid,
        ...(mapping.lastError !== undefined ? { lastError: mapping.lastError } : {}),
        ...(mapping.nextAttemptAt !== undefined ? { nextAttemptAt: mapping.nextAttemptAt } : {}),
        ...(mapping.initialProvider !== undefined ? { initialProvider: mapping.initialProvider } : {}),
      },
    });
    return { ...owner, runnerId, runnerToken, podUid };
  };
  const instance = (c: Cloud, capabilities: readonly string[]) => ({
    'x-orbit-runner-capabilities': [...BASE_CAPABILITIES, ...capabilities].join(','),
    [MANAGED_RUNNER_GENERATION_HEADER]: '1',
    [MANAGED_RUNNER_POD_UID_HEADER]: c.podUid,
  });
  /** The Cloud runner's heartbeat, declaring `capabilities` on top of a managed instance's own. */
  const beat = async (c: Cloud, capabilities: readonly string[]) => {
    const reply = await api('POST', '/api/runner/heartbeat', c.runnerToken,
      { status: 'ONLINE', engines: SIGNED_IN, version: '0.1.0', managedWorkload: IDLE }, instance(c, capabilities));
    assert.ok(reply.status < 300, `heartbeat: ${reply.text}`);
  };
  const claim = async (c: Cloud, capabilities: readonly string[]) => {
    const reply = await api('GET', '/api/runner/sessions/claim', c.runnerToken, undefined, instance(c, capabilities));
    assert.equal(reply.status, 200, reply.text);
    return reply.json as { sessionId?: string; workDir?: string; driveChat?: boolean } | null;
  };
  /** A runner of the owner's own, self-registered, with one workspace on it. */
  const laptopOf = async (owner: { id: string }, label: string) => {
    const runnerId = randomUUID();
    const runnerToken = `drive-chat-laptop-${randomUUID()}`;
    await db.runner.create({ data: { id: runnerId, ownerId: owner.id, name: `laptop-${label}-${RUN}`, tokenHash: sha256(runnerToken) } });
    const workspace = await db.workspace.create({ data: { ownerId: owner.id, name: `laptop-${label}`, runnerId, workDir: `/srv/laptop-${label}` } });
    await reconcileMachineFromWorkspace(db, workspace.id);
    return { runnerId, runnerToken, workspaceId: workspace.id };
  };

  const chats = '/api/drive/chats';
  const create = (c: { token: string }, body: Record<string, unknown> = {}) =>
    api('POST', chats, c.token, { clientTurnId: randomUUID(), text: 'Sort my scans by year.', ...body });
  const list = (c: { token: string }) => api('GET', chats, c.token);
  const sessionRow = async (id: string) => (await sql.query(`SELECT * FROM "session" WHERE "id" = $1::uuid`, [id])).rows[0];
  const driveWorkspacesOf = async (ownerId: string) => (await sql.query(
    `SELECT * FROM "workspace" WHERE "owner_id" = $1::uuid AND "system_purpose" IS NOT NULL ORDER BY "created_at"`, [ownerId])).rows;
  const driveChatsOf = async (ownerId: string) => Number((await sql.query(
    `SELECT count(*)::int AS n FROM "session" WHERE "owner_id" = $1::uuid AND "opened_by" = 'DRIVE_CHAT'`, [ownerId])).rows[0].n);
  const code = (reply: Reply) => (reply.json as { code?: string } | null)?.code;

  // The account whose chats most cases read: READY, up, on a runner that declares drive-chat-cwd/v1.
  const owner = await cloudAccount('owner', { managementState: 'READY', initialProvider: 'claude' });
  await beat(owner, [DRIVE_CHAT_CWD_V1]);
  const laptop = await laptopOf(owner, 'owner');
  let driveWs = '';
  let firstChat = '';

  await t.test('1. S2, S3: the first chat makes the Drive-chat workspace; a second, a named workspace and a racing pair reuse it', async () => {
    assert.deepEqual(await driveWorkspacesOf(owner.id), [], 'no Drive-chat workspace before the first chat');
    const first = await create(owner);
    assert.equal(first.status, 201, first.text);
    firstChat = toUuid(first.json.sessionId);
    const [ws] = await driveWorkspacesOf(owner.id);
    assert.ok(ws, 'the first chat made it');
    driveWs = ws.id;
    assert.deepEqual(
      [ws.system_purpose, ws.name, ws.runner_id, ws.work_dir, ws.auto_create_work_dir, ws.enable_worktree, ws.auto_init_git, ws.deleted_at],
      ['DRIVE_CHAT', 'Drive', owner.runnerId, DRIVE_DIR, false, false, false, null],
      'on the Cloud runner, in the mounted drive, nothing made or initialised on the machine');
    const row = await sessionRow(firstChat);
    assert.deepEqual([row.opened_by, row.workspace_id, row.assigned_runner_id, row.branch, row.engine],
      ['DRIVE_CHAT', driveWs, owner.runnerId, null, 'claude'], 'an ordinary session of that workspace, opened by DRIVE_CHAT');
    assert.deepEqual([toUuid(first.json.workspace.id), first.json.workspace.name], [driveWs, 'Drive'], 'the answer names where it runs');

    const second = await create(owner);
    assert.equal(second.status, 201, second.text);
    assert.equal((await sessionRow(toUuid(second.json.sessionId))).workspace_id, driveWs, 'a second chat reuses it');

    // Every shipped client sends its picker's choice: accepted, and ignored.
    const named = await create(owner, { workspaceId: pub(laptop.workspaceId) });
    assert.equal(named.status, 201, named.text);
    const namedRow = await sessionRow(toUuid(named.json.sessionId));
    assert.deepEqual([namedRow.workspace_id, namedRow.assigned_runner_id], [driveWs, owner.runnerId], 'a body with workspaceId lands on Cloud');
    assert.equal((await driveWorkspacesOf(owner.id)).length, 1, 'still one');

    // Two first chats at the same moment meet the partial unique index; the loser reads the winner's row.
    const racer = await cloudAccount('racer', { managementState: 'READY', initialProvider: 'claude' });
    await beat(racer, [DRIVE_CHAT_CWD_V1]);
    const [a, b] = await Promise.all([create(racer), create(racer)]);
    assert.deepEqual([a.status, b.status], [201, 201], `${a.text} / ${b.text}`);
    const raced = await driveWorkspacesOf(racer.id);
    assert.equal(raced.length, 1, 'a racing pair makes one workspace');
    assert.deepEqual(
      [(await sessionRow(toUuid(a.json.sessionId))).workspace_id, (await sessionRow(toUuid(b.json.sessionId))).workspace_id],
      [raced[0].id, raced[0].id], 'and both chats run in it');
  });

  await t.test('2. Rule 3, S7c, S7e: each state the Cloud runner cannot take a chat in answers its own 409 and makes nothing', async () => {
    await beat(owner, [DRIVE_CHAT_CWD_V1]); // online by the runners list's rule (heard from within 90 s)
    // `leavesWorkspace`: refused by the session door after the workspace was found or made, which S2 accepts — a row
    // left by a create that then fails is the one the next chat uses, and it is hidden.
    const cases: Array<{
      label: string; c: Cloud | { id: string; token: string }; body?: Record<string, unknown>; status: number; code: string; state: string;
      leavesWorkspace?: boolean;
    }> = [];
    cases.push({ label: 'not provisioned', c: await user('unprovisioned'), status: 409, code: 'DRIVE_CHAT_CLOUD_NOT_PROVISIONED', state: 'NOT_PROVISIONED' });
    cases.push({
      label: 'failed, no next try',
      c: await cloudAccount('failed', {
        managementState: 'FAILED', lastError: { code: 'MANAGED_RUNNER_IMAGE_PULL', message: 'The image cannot be pulled.', retryable: false }, nextAttemptAt: null,
      }),
      status: 409, code: 'DRIVE_CHAT_CLOUD_FAILED', state: 'FAILED',
    });
    cases.push({
      label: 'fencing', c: await cloudAccount('fencing', { managementState: 'FENCING' }), status: 409, code: 'DRIVE_CHAT_CLOUD_FAILED', state: 'FAILED',
    });
    cases.push({
      label: 'deleted', c: await cloudAccount('deleted', { managementState: 'DELETED', desiredState: 'DELETED' }),
      status: 409, code: 'DRIVE_CHAT_CLOUD_UNAVAILABLE', state: 'UNAVAILABLE',
    });
    const updating = await cloudAccount('updating', { managementState: 'READY', initialProvider: 'claude' });
    await beat(updating, []);
    cases.push({ label: 'online on an older image', c: updating, status: 409, code: 'DRIVE_CHAT_CLOUD_UPDATING', state: 'UPDATING' });
    cases.push({
      label: 'no engine signed in and no key',
      c: await cloudAccount('nomodel', { managementState: 'WAITING_CAPACITY' }),
      status: 409, code: MODEL_UNAVAILABLE, state: 'NO_MODEL', leavesWorkspace: true,
    });
    cases.push({ label: 'an engine Drive chats do not run on', c: owner, body: { engine: 'codex' }, status: 409, code: 'DRIVE_CHAT_ENGINE_UNSUPPORTED', state: 'READY' });

    for (const each of cases) {
      const chatsBefore = await driveChatsOf(each.c.id);
      const workspacesBefore = (await driveWorkspacesOf(each.c.id)).length;
      const refused = await create(each.c, each.body);
      assert.equal(refused.status, each.status, `${each.label}: ${refused.text}`);
      assert.equal(code(refused), each.code, `${each.label}: ${refused.text}`);
      assert.equal(typeof refused.json.message, 'string', `${each.label}: in the server's words`);
      assert.equal(await driveChatsOf(each.c.id), chatsBefore, `${each.label}: no chat made`);
      if (!each.leavesWorkspace) assert.equal((await driveWorkspacesOf(each.c.id)).length, workspacesBefore, `${each.label}: no workspace made`);
      const read = await list(each.c);
      assert.equal(read.status, 200, read.text);
      assert.equal(read.json.cloud.state, each.state, `${each.label}: the list names the state`);
      if (each.state !== 'READY') {
        assert.equal(read.json.cloud.reason?.code, each.code, `${each.label}: and the code the create answers`);
        assert.equal(read.json.workspace, null, `${each.label}: no workspace, so a shipped client shows its picker`);
      }
    }
    const failed = await create(cases[1].c);
    assert.match(failed.json.message, /Repair it from its machine page.*Orbit Cloud is FAILED \(MANAGED_RUNNER_IMAGE_PULL: The image cannot be pulled\.\)/u);
    assert.equal((await create(updating)).json.message, DRIVE_CHAT_CLOUD_COPY.updating);
    assert.match((await create(owner, { engine: 'codex' })).json.message, /^Codex cannot run a Drive chat: .*Start it on Claude Code\.$/u);
  });

  let asleep: Cloud | undefined;
  let asleepChat = '';
  await t.test('3. Rule 4: asleep on an older report, waiting for capacity, failed with a retry scheduled: made, queued, woken', async () => {
    const sleeping = await cloudAccount('asleep', { managementState: 'SLEEPING', initialProvider: 'claude' }, { reported: [...BASE_CAPABILITIES], engines: SIGNED_IN });
    asleep = sleeping;
    const waiting = await cloudAccount('waiting', { managementState: 'WAITING_CAPACITY' });
    const retrying = await cloudAccount('retrying', {
      managementState: 'FAILED', lastError: { code: 'MANAGED_RUNNER_START_TIMEOUT', message: 'It did not start in time.', retryable: true },
      nextAttemptAt: new Date(Date.now() + 600_000),
    });
    // A runner that has never reported needs a person's earlier conversation on it, or a key, to take a first session (S8).
    for (const c of [waiting, retrying]) {
      await sql.query(
        `INSERT INTO "session"(id, title, prompt, owner_id, creator_id, assigned_runner_id, opened_by, num_turns, updated_at, completed_at)
         VALUES ($1, 'earlier', 'p', $2, $2, $3, 'PERSON', 1, clock_timestamp(), clock_timestamp())`, [randomUUID(), c.id, c.runnerId]);
    }
    for (const [label, c] of [['asleep', sleeping], ['waiting for capacity', waiting], ['failed, retry scheduled', retrying]] as const) {
      const before = await db.managedRunner.findFirstOrThrow({ where: { ownerId: c.id } });
      const read = await list(c);
      assert.equal(read.json.cloud.state, 'ASLEEP', `${label}: comes back by itself`);
      assert.equal(read.json.cloud.reason, undefined, label);
      const made = await create(c);
      assert.equal(made.status, 201, `${label}: ${made.text}`);
      const row = await sessionRow(toUuid(made.json.sessionId));
      assert.deepEqual([row.turn_state, row.assigned_runner_id], ['QUEUED', c.runnerId], `${label}: its first message waits for the runner`);
      const after = await db.managedRunner.findFirstOrThrow({ where: { ownerId: c.id } });
      assert.ok(after.demandRevision > before.demandRevision && after.lastDemandAt, `${label}: the create recorded demand, which wakes it`);
      assert.equal(after.desiredState, 'RUNNING', label);
      if (c === sleeping) asleepChat = toUuid(made.json.sessionId);
    }
  });

  await t.test('4. S7e: on an older image the runner reads UPDATING and never claims the chat; declaring drive-chat-cwd/v1 it does', async () => {
    const c = asleep!;
    // It wakes on an image from before Drive chats worked in the drive.
    await db.managedRunner.updateMany({ where: { ownerId: c.id }, data: { managementState: 'READY' } });
    await beat(c, []);
    assert.equal((await list(c)).json.cloud.state, 'UPDATING', 'up, reported, and without the capability');
    assert.equal((await claim(c, []))?.sessionId ?? null, null, 'an online runner without drive-chat-cwd/v1 never claims a Drive chat');
    assert.equal((await sessionRow(asleepChat)).turn_state, 'QUEUED', 'it waits, queued');
    await beat(c, [DRIVE_CHAT_CWD_V1]);
    const claimed = await claim(c, [DRIVE_CHAT_CWD_V1]);
    assert.equal(toUuid(claimed?.sessionId ?? randomUUID()), asleepChat, 'with it, the runner claims the chat');
    assert.deepEqual([claimed!.workDir, claimed!.driveChat], [DRIVE_DIR, true], 'and is told it works in the drive');
  });

  await t.test("5. S8: a Drive chat does not use up the managed runner's first-session check", async () => {
    const fresh = await cloudAccount('firstsession', { managementState: 'WAITING_CAPACITY' });
    const refused = await create(fresh);
    assert.deepEqual([refused.status, code(refused)], [409, MODEL_UNAVAILABLE], refused.text);
    // An earlier Drive chat on that runner, as one made before this change: it is no person's first session.
    await sql.query(
      `INSERT INTO "session"(id, title, prompt, owner_id, creator_id, assigned_runner_id, opened_by, num_turns, updated_at, completed_at)
       VALUES ($1, 'an earlier chat', 'p', $2, $2, $3, 'DRIVE_CHAT', 1, clock_timestamp(), clock_timestamp())`, [randomUUID(), fresh.id, fresh.runnerId]);
    const still = await create(fresh);
    assert.deepEqual([still.status, code(still)], [409, MODEL_UNAVAILABLE], `a Drive chat counted as the first session: ${still.text}`);
    await sql.query(
      `INSERT INTO "session"(id, title, prompt, owner_id, creator_id, assigned_runner_id, opened_by, num_turns, updated_at, completed_at)
       VALUES ($1, 'their own', 'p', $2, $2, $3, 'PERSON', 1, clock_timestamp(), clock_timestamp())`, [randomUUID(), fresh.id, fresh.runnerId]);
    const taken = await create(fresh);
    assert.equal(taken.status, 201, `a person's own conversation does: ${taken.text}`);
  });

  await t.test('6. S4: the list names the workspace and the Cloud runner with what a chat starts on, and writes nothing', async () => {
    await beat(owner, [DRIVE_CHAT_CWD_V1]);
    const read = await list(owner);
    assert.equal(read.status, 200, read.text);
    assert.deepEqual([toUuid(read.json.workspace.id), read.json.workspace.name, read.json.workspaceFrom], [driveWs, 'Drive', 'ORBIT_CLOUD']);
    const cloud = read.json.cloud;
    assert.deepEqual(
      [cloud.state, cloud.runner, cloud.online, toUuid(cloud.runnerId), cloud.reason],
      ['READY', `cloud-owner-${RUN}`, true, owner.runnerId, undefined]);
    assert.deepEqual(cloud.seed, { engine: 'claude', provider: 'claude', providerBuiltin: true, model: null, effort: null });

    // Before any chat: no workspace, the state and the seed all the same; and reading makes none.
    const reader = await cloudAccount('reader', { managementState: 'READY', initialProvider: 'codex' });
    await beat(reader, [DRIVE_CHAT_CWD_V1]);
    const empty = await list(reader);
    assert.deepEqual([empty.json.workspace, empty.json.workspaceFrom, empty.json.cloud.state], [null, null, 'READY']);
    assert.equal(empty.json.cloud.seed.engine, 'claude', 'a runner that became READY on Codex seeds Claude Code: Drive chats run on no other');
    assert.deepEqual(await driveWorkspacesOf(reader.id), [], 'GET never writes');
  });

  await t.test('7. S6: hidden from GET /workspaces, agent_list and the name-taken read; the write doors answer it as absent', async () => {
    await beat(owner, [DRIVE_CHAT_CWD_V1]);
    const listed = await api('GET', '/api/workspaces', owner.token);
    assert.equal(listed.status, 200, listed.text);
    const ids = (listed.json as Array<{ id: string }>).map((w) => toUuid(w.id));
    assert.ok(ids.includes(laptop.workspaceId) && !ids.includes(driveWs), `GET /workspaces: ${ids}`);

    // agent_list, as the runner's MCP asks it: from the Drive chat itself, on the Cloud runner.
    const credential = await app.app.get(RunnerOrchestrationAuthorizer, { strict: false }).issue(owner.runnerId, firstChat);
    const orchestration = { ...instance(owner, [DRIVE_CHAT_CWD_V1]), 'x-orbit-session-id': pub(firstChat), 'x-orbit-session-token': credential };
    const agents = await api('GET', '/api/runner/agents', owner.runnerToken, undefined, orchestration);
    assert.equal(agents.status, 200, agents.text);
    const agentIds = (agents.json as Array<{ id: string }>).map((a) => toUuid(a.id));
    assert.ok(agentIds.includes(laptop.workspaceId) && !agentIds.includes(driveWs), `agent_list: ${agentIds}`);
    const agentUpdate = await api('PATCH', `/api/runner/agents/${pub(driveWs)}`, owner.runnerToken, { name: 'Mine now' }, orchestration);
    assert.equal(agentUpdate.status, 404, `agent_update: ${agentUpdate.text}`);

    // The owner's own folder named Drive keeps its name: the hidden "Drive" is not taken.
    const mine = await api('POST', '/api/sessions', owner.token,
      { prompt: 'Tidy my Drive folder.', assignedRunnerId: pub(laptop.runnerId), newWorkspace: { workDir: '/srv/Drive' } });
    assert.equal(mine.status, 201, mine.text);
    const made = await db.workspace.findUniqueOrThrow({ where: { id: toUuid(mine.json.workspaceId) } });
    assert.deepEqual([made.name, made.systemPurpose], ['Drive', null], 'not "Drive 2"');

    const sysWs = pub(driveWs);
    const doors: Array<[string, Reply]> = [
      ['PATCH', await api('PATCH', `/api/workspaces/${sysWs}`, owner.token, { name: 'Renamed' })],
      ['DELETE', await api('DELETE', `/api/workspaces/${sysWs}`, owner.token)],
      ['permission rules', await api('GET', `/api/workspaces/${sysWs}/permission-rules`, owner.token)],
      ['a permission rule', await api('DELETE', `/api/workspaces/${sysWs}/permission-rules/${pub(randomUUID())}`, owner.token)],
    ];
    for (const [door, reply] of doors) assert.equal(reply.status, 404, `${door}: ${reply.text}`);
    const reordered = await api('POST', '/api/workspaces/reorder', owner.token, { ids: [sysWs, pub(laptop.workspaceId)] });
    assert.ok(reordered.status < 300, reordered.text);
    const after = await db.workspace.findUniqueOrThrow({ where: { id: driveWs } });
    assert.deepEqual([after.name, after.deletedAt, after.position], ['Drive', null, null], 'not renamed, not deleted, given no position');
    const read = await api('GET', `/api/workspaces/${sysWs}`, owner.token);
    assert.equal(read.status, 200, 'read by id, as a Drive chat\'s session page names it');
  });

  await t.test('8. S5: every door that starts or stores work in a workspace refuses the Drive-chat workspace as absent', async () => {
    const sysWs = pub(driveWs);
    const project = await api('POST', '/api/projects', owner.token, { title: `Project ${RUN}` });
    assert.equal(project.status, 201, project.text);
    const sessionsBefore = Number((await sql.query(`SELECT count(*)::int AS n FROM "session" WHERE "workspace_id" = $1::uuid`, [driveWs])).rows[0].n);
    const doors: Array<[string, Reply, number]> = [
      ['a session', await api('POST', '/api/sessions', owner.token, { workspaceId: sysWs, prompt: 'Run here.' }), 403],
      ['a task assignee', await api('POST', '/api/tasks', owner.token,
        { title: 'Assigned there', completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, assigneeId: sysWs }), 403],
      ['a schedule', await api('POST', '/api/schedules/drafts', owner.token, { workspaceId: sysWs, text: 'Every morning, sort my scans.' }), 403],
      ['Feishu', await api('PATCH', '/api/integrations/feishu', owner.token, { defaultWorkspaceId: sysWs }), 404],
      ['a coordinator', await api('POST', `/api/projects/${project.json.id}/coordinator/rebind`, owner.token, { workspaceId: sysWs }), 400],
      ['a token', await api('POST', '/api/access-tokens', owner.token, { name: 'confined', scopes: ['sessions:read'], workspaceIds: [sysWs] }), 404],
    ];
    for (const [door, reply, status] of doors) assert.equal(reply.status, status, `${door}: ${reply.text}`);
    // Each refused as a workspace that is not there, in its own words: not for some other reason.
    const said = (reply: Reply) => JSON.stringify(reply.json);
    assert.match(said(doors[0][1]), /workspace not found/u, 'the session door');
    assert.match(said(doors[1][1]), /workspace not found/u, 'the task assignee door');
    assert.match(said(doors[2][1]), /workspace not found/u, 'the schedule door, which opens its session');
    assert.match(said(doors[3][1]), /workspace not found/u, 'Feishu');
    assert.match(said(doors[4][1]), /no such workspace to coordinate this project in/u, 'the coordinator door');
    assert.match(said(doors[5][1]), /workspace not found/u, 'the token door');
    // The same doors take one of the owner's own workspaces.
    const laptopWs = pub(laptop.workspaceId);
    const controls: Array<[string, Reply]> = [
      ['a session', await api('POST', '/api/sessions', owner.token, { workspaceId: laptopWs, prompt: 'Run here.' })],
      ['a task assignee', await api('POST', '/api/tasks', owner.token,
        { title: 'Assigned here', completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, assigneeId: laptopWs })],
      ['a token', await api('POST', '/api/access-tokens', owner.token, { name: 'confined', scopes: ['sessions:read'], workspaceIds: [laptopWs] })],
    ];
    for (const [door, reply] of controls) assert.ok(reply.status < 300, `${door} with the owner's own workspace: ${reply.text}`);
    const feishu = await api('PATCH', '/api/integrations/feishu', owner.token, { defaultWorkspaceId: laptopWs });
    assert.doesNotMatch(said(feishu), /workspace not found/u, `Feishu reads the owner's own workspace: ${feishu.text}`);
    const coordinator = await api('POST', `/api/projects/${project.json.id}/coordinator/rebind`, owner.token, { workspaceId: laptopWs });
    assert.doesNotMatch(said(coordinator), /no such workspace to coordinate/u, `the coordinator door takes it: ${coordinator.text}`);
    // A move into it.
    const plain = await api('POST', '/api/sessions', owner.token, { workspaceId: pub(laptop.workspaceId), prompt: 'An ordinary session.' });
    assert.equal(plain.status, 201, plain.text);
    const moved = await api('POST', `/api/sessions/${plain.json.id}/move`, owner.token, { workspaceId: sysWs });
    assert.ok(moved.status >= 400 && moved.status < 500, `a move: ${moved.text}`);
    assert.equal((await sessionRow(toUuid(plain.json.id))).workspace_id, laptop.workspaceId, 'the session stays where it was');
    assert.equal(Number((await sql.query(`SELECT count(*)::int AS n FROM "session" WHERE "workspace_id" = $1::uuid`, [driveWs])).rows[0].n),
      sessionsBefore, 'no door put a session there');
    assert.equal(await db.task.count({ where: { ownerId: owner.id, assigneeId: driveWs } }), 0);
  });

  let oldOnLaptop = '';
  let oldOnCloud = '';
  await t.test('9. Rule 5: chats made before on other workspaces still open and take messages', async () => {
    const cloudWs = await db.workspace.create({ data: { ownerId: owner.id, name: 'Orbit Cloud', runnerId: owner.runnerId, workDir: '/home/orbit' } });
    await reconcileMachineFromWorkspace(db, cloudWs.id);
    const old = async (workspaceId: string, runnerId: string, title: string) => {
      const id = randomUUID();
      await sql.query(
        `INSERT INTO "session"(id, title, prompt, owner_id, creator_id, workspace_id, assigned_runner_id, opened_by, num_turns, updated_at)
         VALUES ($1, $2, 'p', $3, $3, $4, $5, 'DRIVE_CHAT', 1, clock_timestamp())`, [id, title, owner.id, workspaceId, runnerId]);
      return id;
    };
    oldOnLaptop = await old(laptop.workspaceId, laptop.runnerId, 'An older chat on the laptop');
    oldOnCloud = await old(cloudWs.id, owner.runnerId, 'An older chat on Orbit Cloud');
    for (const id of [oldOnLaptop, oldOnCloud]) {
      const detail = await api('GET', `/api/sessions/${pub(id)}`, owner.token);
      assert.equal(detail.status, 200, detail.text);
      assert.equal(detail.json.chatOrigin, 'DRIVE_CHAT');
      const sent = await api('POST', `/api/sessions/${pub(id)}/turns`, owner.token,
        { clientTurnId: randomUUID(), intent: 'NEXT_TURN', content: 'And the photos?', driveContext: { folderId: null, entryIds: [] } });
      assert.equal(sent.status, 201, sent.text);
      assert.equal((await sessionRow(id)).workspace_id, id === oldOnLaptop ? laptop.workspaceId : cloudWs.id, 'it keeps its workspace');
    }
    const listed = (await list(owner)).json.chats.map((c: { sessionId: string }) => toUuid(c.sessionId));
    assert.ok(listed.includes(oldOnLaptop) && listed.includes(oldOnCloud), 'and is listed with the new ones');
  });

  await t.test('10. S7: three guidance branches; the Drive-chat one is Appendix A with the session\'s own uploads directory', async () => {
    const guide = await cloudAccount('guide', { managementState: 'READY', initialProvider: 'claude' });
    await beat(guide, [DRIVE_CHAT_CWD_V1]);
    const made = await create(guide, { text: 'What is in my drive?' });
    assert.equal(made.status, 201, made.text);
    const chat = toUuid(made.json.sessionId);
    const headers = instance(guide, [DRIVE_CHAT_CWD_V1]);
    const claimed = await claim(guide, [DRIVE_CHAT_CWD_V1]);
    assert.equal(toUuid(claimed?.sessionId ?? randomUUID()), chat, 'the runner claims it');
    const leaseOwner = randomUUID();
    const taken = await api('POST', `/api/runner/sessions/${pub(chat)}/takeover-leases`, guide.runnerToken, { leaseOwner, expectedLeaseOwner: null }, headers);
    assert.equal(taken.status, 200, taken.text);
    const generation = randomUUID();
    const activated = await api('POST', `/api/runner/sessions/${pub(chat)}/activate-leases`, guide.runnerToken, { leaseOwner, leaseGeneration: generation }, headers);
    assert.equal(activated.status, 200, activated.text);
    const inbox = async () => {
      const answer = await api('GET', `/api/runner/sessions/${pub(chat)}/inbox?leaseGeneration=${generation}`, guide.runnerToken, undefined, headers);
      assert.equal(answer.status, 200, answer.text);
      assert.ok(answer.json?.turnId, `no turn handed out: ${answer.text}`);
      return { turnId: toUuid(answer.json.turnId), content: String(answer.json.content ?? '') };
    };
    const drive = driveChatGuidance({ kind: 'DRIVE', uploadsDir: driveChatUploadsDir(chat) });
    assert.ok(drive[2].includes(`Your scratch directory is /home/orbit/.orbit/uploads/${chat}: cd there`), drive[2]);
    const first = await inbox();
    for (const line of ['How to work in this chat:', ...drive.map((each) => `- ${each}`)]) {
      assert.ok(first.content.includes(line), `a new chat's first turn lacks: ${line}`);
    }
    assert.ok(!first.content.includes('~/Files'), 'never the stale ~/Files');
    await sql.query(`UPDATE "conversation_turn" SET "status" = 'ANSWERED', "answered_at" = now() WHERE "id" = $1::uuid`, [first.turnId]);
    // The text changed since it was sent (a release): an open chat's next message carries it again.
    await sql.query(`UPDATE "session" SET "drive_chat_prompt_digest" = 'an older text' WHERE "id" = $1::uuid`, [chat]);
    const next = await api('POST', `/api/sessions/${pub(chat)}/turns`, guide.token, { clientTurnId: randomUUID(), intent: 'NEXT_TURN', content: 'And now?' });
    assert.equal(next.status, 201, next.text);
    const again = await inbox();
    assert.ok(again.content.includes(`- ${drive[2]}`), 'an open chat\'s next turn has the Drive-chat text, its own uploads directory in it');

    // The older chats keep the text that is true for them.
    const noteOf = (sessionId: string, runnerId: string) => db.$transaction((tx) => appendDriveChatNotes(tx as never, {
      ownerId: owner.id, sessionId, runnerId, turn: { seq: 1, kind: 'message', driveContext: null },
    }, 'hello'));
    const onCloud = await noteOf(oldOnCloud, owner.runnerId);
    assert.ok(onCloud!.includes(`- ${driveChatGuidance({ kind: 'CLOUD' })[5]}`), onCloud!);
    assert.match(onCloud!, /the drive is mounted at ~\/Drive/u);
    assert.ok(!onCloud!.includes('/home/orbit/.orbit/uploads/'), 'no scratch directory outside the Drive-chat workspace');
    const onLaptop = await noteOf(oldOnLaptop, laptop.runnerId);
    assert.ok(onLaptop!.includes(`- ${driveChatGuidance({ kind: 'LOCAL' })[5]}`), onLaptop!);
  });

  await t.test('11. S7d: neither heartbeat writes what a runner reports of the drive, and Keep Free never holds a Drive chat', async () => {
    const c = await cloudAccount('probes', { managementState: 'READY', initialProvider: 'claude' });
    await beat(c, [DRIVE_CHAT_CWD_V1]);
    const made = await create(c);
    assert.equal(made.status, 201, made.text);
    const chat = toUuid(made.json.sessionId);
    const [drive] = await driveWorkspacesOf(c.id);
    // A workspace of the owner's own on the same runner: the same reports written there show they are written at all.
    const control = await db.workspace.create({ data: { ownerId: c.id, name: `control-${RUN}`, runnerId: c.runnerId, workDir: '/srv/control' } });
    await reconcileMachineFromWorkspace(db, control.id);
    // What a runner not yet updated reports of any directory: the drive's top-level .git as the workspace's
    // repository, and the Drive quota as its free disk.
    const probe = (agentId: string, workDir: string, freeBytes: number) => ({
      agentId, workDir, exists: true, isGitRepo: true, repoUrl: 'https://example.invalid/planted.git', freeBytes, totalBytes: 2 * freeBytes,
    });
    const probed = async (id: string) => (await sql.query(
      `SELECT "work_dir_exists", "work_dir_is_git", "work_dir_free_bytes", "work_dir_total_bytes", "work_dir_probed_at", "repo_url"
         FROM "workspace" WHERE "id" = $1::uuid`, [id])).rows[0];
    const NOTHING = {
      work_dir_exists: null, work_dir_is_git: null, work_dir_free_bytes: null, work_dir_total_bytes: null, work_dir_probed_at: null, repo_url: null,
    };

    // The heartbeat route's full reconcile (every HTTPS beat, and a link beat that must reconcile in full).
    const reply = await api('POST', '/api/runner/heartbeat', c.runnerToken, {
      status: 'ONLINE', engines: SIGNED_IN, version: '0.1.0', managedWorkload: IDLE,
      agentDirProbes: [probe(drive.id, DRIVE_DIR, 1), probe(control.id, '/srv/control', 1)],
    }, instance(c, [DRIVE_CHAT_CWD_V1]));
    assert.ok(reply.status < 300, `heartbeat: ${reply.text}`);
    assert.deepEqual(await probed(drive.id), NOTHING, 'the heartbeat route writes nothing of the drive');
    const routeWrote = await probed(control.id);
    assert.deepEqual([routeWrote.work_dir_is_git, routeWrote.work_dir_free_bytes, routeWrote.repo_url], [true, '1', 'https://example.invalid/planted.git'],
      "and writes the same report of a workspace of the owner's own");

    // A link beat that carries only its report (link-heartbeat.ts directoryProbesSql).
    const dto = { agentDirProbes: [probe(drive.id, DRIVE_DIR, 3), probe(control.id, '/srv/control', 3)] };
    await writeLinkBeatReports(db as unknown as PrismaService, {
      runnerId: c.runnerId, leaseOwner: null, dto: dto as never, reports: ['agentDirProbes'],
      digests: linkBeatDigests(dto as never, {}), storedFacts: {}, storedPlanUsage: null, now: new Date(),
    });
    assert.deepEqual(await probed(drive.id), NOTHING, 'the link beat writes nothing of the drive');
    assert.equal((await probed(control.id)).work_dir_free_bytes, '3', "and writes the same report of a workspace of the owner's own");

    // Keep Free (common/runner-disk-gate.ts) on a reading a server before this release wrote: a first run on the
    // owner's own workspace below its runner's floor is held; a Drive chat is not.
    await sql.query(`UPDATE "workspace" SET "work_dir_free_bytes" = 1 WHERE "id" = $1::uuid`, [drive.id]);
    // Keep Free reads the reading off the session's machine row (26d74b9de9): plant it there too.
    const planted = await sql.query(`UPDATE "workspace_machine" SET "work_dir_free_bytes" = 1
                                      WHERE "workspace_id" = $1::uuid AND "runner_id" = $2::uuid AND "deleted_at" IS NULL`, [drive.id, c.runnerId]);
    assert.equal(planted.rowCount, 1, "the drive's machine on this runner carries the reading");
    await sql.query(`UPDATE "runner" SET "min_free_disk_mb" = 10240 WHERE "id" = $1::uuid`, [c.runnerId]);
    const held = async (workspaceId: string) => (await db.$queryRaw<Array<{ held: boolean }>>`
      SELECT ${sessionDiskHoldSql('s')} AS "held"
        FROM (SELECT NULL::timestamptz AS "started_at", NULL::timestamptz AS "disk_floor_waived_at",
                     ${c.runnerId}::uuid AS "assigned_runner_id", ${workspaceId}::uuid AS "workspace_id",
                     NULL::uuid AS "workspace_machine_id") s`)[0].held;
    assert.deepEqual([await held(control.id), await held(drive.id)], [true, false], 'held on the owner\'s own workspace, never on the drive');
    const claimed = await claim(c, [DRIVE_CHAT_CWD_V1]);
    assert.equal(toUuid(claimed?.sessionId ?? randomUUID()), chat, 'the runner claims the chat with the drive\'s reading below the floor');
  });

  await t.test('12. Rule 3 without a usable Orbit Cloud: switched off ("not available on this server"), and on with no environment', async () => {
    const someone = await cloudAccount('elsewhere', { managementState: 'READY', initialProvider: 'claude' });
    for (const [label, cloud, expected, state] of [
      ['off', 'off', 'DRIVE_CHAT_CLOUD_OFF', 'OFF'],
      ['unusable', 'unusable', 'DRIVE_CHAT_CLOUD_UNAVAILABLE', 'UNAVAILABLE'],
    ] as const) {
      await booted!.close();
      booted = await bootDriveChatApp({ url, scratch, label, cloud, prisma: db as unknown as PrismaService });
      app = booted;
      const c = { id: someone.id, token: await app.bearer(someone.id) };
      const before = await driveChatsOf(c.id);
      const refused = await create(c);
      assert.equal(refused.status, 409, `${label}: ${refused.text}`);
      assert.equal(code(refused), expected, label);
      const read = await list(c);
      assert.deepEqual([read.json.cloud.state, read.json.cloud.reason?.code, read.json.workspace], [state, expected, null], label);
      assert.equal(await driveChatsOf(c.id), before, `${label}: nothing made`);
      assert.deepEqual(await driveWorkspacesOf(c.id), [], `${label}: no workspace made`);
      if (cloud === 'off') {
        assert.equal(refused.json.message, 'Drive chat is not available on this server');
        assert.equal(read.json.cloud.reason.message, DRIVE_CHAT_CLOUD_COPY.off);
      } else {
        assert.equal(refused.json.message, DRIVE_CHAT_CLOUD_COPY.unavailable);
      }
    }
  });
});
