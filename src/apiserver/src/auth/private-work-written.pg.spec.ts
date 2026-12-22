/**
 * What Orbit writes about one piece of a team's work that names another, and what it picks by a list or a content
 * (docs/team-design.md §7.1). No route's answer shows either: a sentence in a comment, a refusal or a card is read by
 * whoever reads the work it is written at, and a write that selects its rows reaches one nobody named.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/private-work-written.pg.spec.ts
 *
 * In a team of O and M, all of O's work has one word in its titles and is private; M's is shared. Each sentence is
 * written twice, with O's work private and with it shared: it says the word the second time only.
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { type HttpException } from '@nestjs/common';
import { uuidToBase62 } from '@orbit/shared';
import type { DriveEntry, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { DriveChatChanges } from '../drive/drive-chat-changes';
import { DriveSyncFix } from '../drive/drive-sync-fix';
import { DriveService } from '../drive/drive.service';
import { DriveSyncsService } from '../drive/drive-syncs.service';
import { FeishuRouter } from '../feishu/feishu-router';
import { FILE_UPLOAD_RETENTION } from '../files/file-retention';
import { FilesService } from '../files/files.service';
import { takeMount } from '../managed-runners/sandbox-mount-records';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { readInFlightJobs } from '../projects/project-integration-line';
import { readTaskIntegrationViews } from '../projects/project-task-integration';
import { encryptSecret } from '../providers/provider-crypto';
import { FeishuTransport } from '../push/feishu-transport';
import { SessionsService } from '../sessions/sessions.service';
import { readPublicTask } from '../share-links/public-task';
import { recordDispatchRefusal } from '../tasks/task-dispatch-refusal';
import { TasksService } from '../tasks/tasks.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
/** In the title of everything O makes. */
const WORD = 'quagga';
const sha = (letter: string) => letter.repeat(40);

test("what Orbit writes at a member's work, and what it picks for them, leaves out another member's private work", { skip: !URL, timeout: 180_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(URL);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const prisma = db as unknown as PrismaService;
  const silent = new Proxy({}, { get: () => () => undefined }) as never;
  const tasks = new TasksService(prisma, new SessionsService(prisma, silent, silent), silent);

  const [o, m] = [randomUUID(), randomUUID()];
  for (const id of [o, m]) await db.user.create({ data: { id, email: `${id}@private-work-written.invalid`, name: id.slice(0, 4), passwordHash: 'x' } });
  const ownerId = randomUUID();
  await db.account.create({ data: {
    id: ownerId, kind: 'TEAM', name: 'Team', slug: `written-${RUN}`, plan: 'TEAM', members: { create: [o, m].map((userId) => ({ userId, role: 'MEMBER' as const })) },
  } });
  const asM = { ownerId, people: [m] };
  const now = new Date();
  const { id: runnerId } = await db.runner.create({ data: {
    id: randomUUID(), ownerId, name: 'x', tokenHash: randomUUID(), status: 'ONLINE', lastHeartbeatAt: now, heartbeatLeaseOwner: randomUUID(),
    capabilities: ['integration-job/v1'], capabilitiesReportedAt: now,
  } });
  const { id: workspaceId } = await db.workspace.create({ data: { id: randomUUID(), ownerId, runnerId, name: 'Workspace', enabled: true, workDir: '/x' } });
  await reconcileMachineFromWorkspace(db, workspaceId);

  /** O's is private, and has the word; M's is the team's. */
  const by = (person: string, what: string) =>
    ({ id: randomUUID(), ownerId, title: person === o ? `${WORD} ${what}` : what, requestedById: person, visibility: person === o ? 'PRIVATE' as const : 'TEAM' as const });
  const session = async (person: string, what: string, data: object = {}) =>
    (await db.session.create({ data: { ...by(person, what), prompt: 'x', creatorId: person, workspaceId, assignedRunnerId: runnerId, ...data } })).id;
  const task = async (person: string, what: string, data: object = {}) =>
    (await db.task.create({ data: { ...by(person, what), creatorType: 'USER', creatorId: person, completionCriterion: 'EVIDENCE_JUDGMENT', ...data } })).id;
  const share = async (visibility: 'TEAM' | 'PRIVATE') => {
    for (const table of ['session', 'task', 'project']) await sql.query(`UPDATE "${table}" SET visibility = $1 WHERE owner_id = $2 AND requested_by_id = $3`, [visibility, ownerId, o]);
  };
  /** Said while O's work is private, and again once it is shared: the word is in the second alone. */
  const saidTwice = async (what: string, say: () => Promise<unknown>) => {
    const hidden = JSON.stringify(await say());
    await share('TEAM');
    const shared = JSON.stringify(await say());
    await share('PRIVATE');
    assert.deepEqual([hidden.includes(WORD), shared.includes(WORD)], [false, true], `${what}: ${hidden}\n${shared}`);
    return hidden;
  };
  const refusalOf = async (doing: Promise<unknown>) => {
    const error = await doing.then(() => assert.fail('it was not refused'), (reason: unknown) => reason as HttpException);
    return typeof error.getResponse === 'function' ? error.getResponse() : error.message;
  };

  const theirSession = await session(o, 'session');
  const theirTask = await task(o, 'task');

  await t.test('a loop closed through a task the caller does not see is refused with that one named by its id', async () => {
    const { id: listId } = await db.taskList.create({ data: { ownerId, title: 'List' } });
    const [first, last] = [await task(m, 'first', { listId }), await task(m, 'last', { listId })];
    await db.taskDependency.createMany({ data: [{ taskId: theirTask, dependsOnTaskId: first }, { taskId: last, dependsOnTaskId: theirTask }] });
    const said = await saidTwice('the refusal', () => refusalOf(tasks.applyDag(asM, listId, [{ op: 'add', taskId: first, dependsOnTaskId: last }])));
    assert.ok(said.includes('would create a cycle') && said.includes(theirTask), said);

    const edges = async () => {
      const { edgesBefore, edgesAfter } = await tasks.previewDag(asM, listId, [{ op: 'add', taskId: last, dependsOnTaskId: first }]);
      return [edgesBefore, edgesAfter];
    };
    assert.deepEqual(await edges(), [0, 1], 'and the preview counts no edge of theirs');
    await share('TEAM');
    assert.deepEqual(await edges(), [2, 3]);
    await share('PRIVATE');
    await db.taskDependency.deleteMany({ where: { task: { ownerId } } });
  });

  await t.test('a pin by list or by label leaves out the tasks its caller does not see', async () => {
    const { id: listId } = await db.taskList.create({ data: { ownerId, title: 'Pinned' } });
    const placed = { listId, labels: ['pinned'] };
    const [mine, theirs] = [await task(m, 'mine', placed), await task(o, 'theirs', placed)];
    const pinned = async () => (await db.task.findMany({ where: { listId, model: { not: null } }, select: { id: true } })).map((row) => row.id).sort();
    for (const selector of [{ listId }, { labels: ['pinned'] }]) {
      assert.deepEqual(await tasks.pinMany(asM, { ...selector, model: 'claude-haiku-4-5' }), { changed: 1 });
      assert.deepEqual(await pinned(), [mine]);
      await db.task.updateMany({ where: { listId }, data: { model: null } });
    }
    await share('TEAM');
    assert.deepEqual(await tasks.pinMany(asM, { listId, model: 'claude-haiku-4-5' }), { changed: 2 });
    assert.deepEqual(await pinned(), [mine, theirs].sort());
    await share('PRIVATE');
  });

  await t.test('a file deleted everywhere stays in work the person who deletes it does not see', async () => {
    const files = new FilesService(prisma);
    const content = randomUUID().replaceAll('-', '').padEnd(64, '0');
    await db.fileBlob.create({ data: { sha256: content, sizeBytes: 1, storage: 'local' } });
    const upload = async (sessionId: string) => (await db.attachment.create({ data: {
      ownerId, sessionId, mimeType: 'text/plain', sizeBytes: 1, sha256: content, retention: FILE_UPLOAD_RETENTION, expiresAt: new Date(Date.now() + 86_400_000),
    } })).id;
    const [mine, theirs] = [await upload(await session(m, 'with a file')), await upload(theirSession)];
    const kept = async () => (await db.attachment.findMany({ where: { id: { in: [mine, theirs] }, expiredAt: null }, select: { id: true } })).map((row) => row.id);
    assert.equal(await files.deleteEverywhere(asM, mine), true);
    assert.deepEqual(await kept(), [theirs]);
    await share('TEAM');
    assert.equal(await files.deleteEverywhere(asM, mine), true);
    assert.deepEqual(await kept(), []);
    await share('PRIVATE');
  });

  await t.test('a public page names the attempt that replaced its task once the whole team sees that one', async () => {
    const replaced = await task(m, 'replaced', { status: 'CANCELLED', supersededByTaskId: theirTask, supersededAt: new Date(), terminalReason: 'SUPERSEDED' });
    const everything = new Proxy({}, { get: () => true }) as never;
    await saidTwice('the page', async () => (await readPublicTask(prisma, replaced, everything, ({ id }) => id === replaced)).supersededBy);
  });

  await t.test('a start refused for a commit another task landed names that task by its id', async () => {
    const waiting = await task(m, 'waiting', { dependsOn: { create: [{ dependsOnTaskId: theirTask }] } });
    await db.sessionMergeReceipt.create({ data: {
      ownerId, sessionId: theirSession, taskId: theirTask, result: 'MERGED', sourceBranch: 'orbit/theirs', sourceSha: sha('c'), targetBranch: 'main',
      targetShaBefore: sha('a'), targetShaAfter: sha('b'), recordedBy: 'AGENT', idempotencyKey: `landed:${theirTask}`,
    } });
    const run = { id: await session(m, 'run'), sourceState: 'PINNED', sourceRef: 'refs/heads/main', sourceBaseSha: sha('a'), sourceRequiredContains: [sha('b')] };
    const said = await saidTwice('the comment', async () => {
      await db.$transaction((tx) => recordDispatchRefusal(tx, waiting, run, { code: 'DEPENDENCY_BASE_NOT_LANDED', reason: `pinned commit does not contain ${sha('b')}` }, new Date()));
      return (await db.taskComment.findFirstOrThrow({ where: { taskId: waiting }, orderBy: { createdAt: 'desc' } })).body;
    });
    assert.ok(said.includes(uuidToBase62(theirTask)), said);
  });

  await t.test("a landing that waits behind another project's names neither its task nor its project", async () => {
    const landing = async (person: string, state: 'RUNNING' | 'QUEUED') => {
      const { id: projectId } = await db.project.create({ data: by(person, 'project') });
      const taskId = await task(person, 'landing', { projectId, status: 'DONE' });
      const { id: codebaseId } = await db.projectCodebase.create({ data: {
        ownerId, projectId, canonicalRepoUrl: `https://written.invalid/${RUN}`, upstreamRef: 'refs/heads/main', integrationRef: `refs/heads/project/${projectId}`,
        refAuthority: 'REMOTE', integrationRefSource: 'EXPLICIT',
      } });
      await db.projectIntegrationJob.create({ data: {
        projectId, ownerId, codebaseId, kind: 'LAND_TASK', taskId, sessionId: await session(person, 'work', { taskId, startsTaskWork: false }), serialKey: `written:${RUN}`,
        targetRef: 'refs/heads/main', upstreamRef: 'refs/heads/main', sourceRef: 'refs/heads/orbit/x', idempotencyKey: `written:${projectId}`, state, runnerId,
        ...(state === 'RUNNING' && { claimedAt: now, startedAt: now, heartbeatAt: now }),
      } });
      return { projectId, taskId };
    };
    await landing(o, 'RUNNING');
    const { projectId, taskId } = await landing(m, 'QUEUED');
    const said = await saidTwice("the project's list of landings", async () => (await readInFlightJobs(prisma, projectId)).map((job) => job.blockingReason));
    assert.ok(said.includes('WAITING_SERIAL_SLOT'), said);
    await saidTwice("the task's own card", async () => (await readTaskIntegrationViews(prisma, ownerId, projectId, [taskId])).get(taskId));
  });

  await t.test('a sandbox that is mounted already is refused to a second session, without the title of the first', async () => {
    const sandboxId = randomUUID();
    // Past the foreign key: managed_sandbox.account_id still names a person.
    await sql.query('SET session_replication_role = replica');
    await sql.query(
      `INSERT INTO "managed_sandbox"("id","account_id","deployment_id","image_ref","pvc_name","cpu","memory_mib","disk_gib","state")
       VALUES ($1,$2,'written','ubuntu:24.04',$3,1000,1024,10,'RUNNING')`, [sandboxId, ownerId, `sandbox-${sandboxId}`]);
    await sql.query('SET session_replication_role = origin');
    const mounting = await session(m, 'mounting');
    const mount = (sessionId: string) =>
      takeMount(db, { accountId: ownerId, sandboxId, sessionId, mountId: randomUUID(), mode: 'READ_WRITE' }, new Date());
    await mount(theirSession);
    const said = await saidTwice('the refusal', () => refusalOf(mount(mounting)));
    assert.ok(said.includes(uuidToBase62(theirSession)), said);
  });

  await t.test('a Drive chat that would replace a file asks without the title of the session that wrote it', async () => {
    const chat = await session(m, 'chat', { openedBy: 'DRIVE_CHAT' });
    const turnId = (await db.conversationTurn.create({ data: { sessionId: chat, seq: 1, clientTurnId: randomUUID(), content: 'x', status: 'IN_FLIGHT', sentById: m } })).id;
    const entry = (data: Partial<DriveEntry>) => db.driveEntry.create({ data: { ownerId, kind: 'FOLDER', name: '', lastWriterKind: 'OWNER', ...data } });
    const { id: parentId } = await db.driveEntry.findFirst({ where: { ownerId, parentId: null } }) ?? await entry({});
    const [from, to] = [await entry({ parentId, name: 'from' }), await entry({ parentId, name: 'to' })];
    const file = async (folder: string) => {
      const [id, currentVersionId] = [randomUUID(), randomUUID()];
      const [made] = await db.$transaction([
        entry({ id, parentId: folder, kind: 'FILE', name: 'lease.txt', currentVersionId, lastWriterKind: 'AGENT', lastWriterSessionId: theirSession }),
        db.driveVersion.create({ data: { id: currentVersionId, ownerId, entryId: id, writerKind: 'AGENT' } }),
      ]);
      return made;
    };
    const source = await file(from.id);
    await file(to.id);
    const changes = new DriveChatChanges(prisma, new DriveService(prisma));
    await saidTwice('the question', async () => (await changes.overwriteRefusal({ ownerId, sessionId: chat, turnId }, source, to, 'lease.txt'))!.getResponse());
  });

  await t.test("a failed sync that a private session ran is handed to a chat of the one who asks, and not to that session", async () => {
    const { id: syncId } = await db.driveSync.create({ data: {
      ownerId, runnerId, sessionId: theirSession, sourceName: 'x', destPath: '/x', status: 'FAILED', error: 'x', endedAt: new Date(),
    } });
    const asked: string[] = [];
    const fix = new DriveSyncFix(
      prisma,
      { createTurn: async (_account: string, sessionId: string) => { asked.push(sessionId); } } as never,
      { create: async (_account: string, _body: unknown, _acting: unknown, _credential: unknown, { requestedById }: { requestedById: string }) => {
        asked.push(requestedById);
        return { sessionId: await session(requestedById, 'fix') };
      } } as never,
      new DriveSyncsService(prisma),
    );
    const again = () => db.driveSync.update({ where: { id: syncId }, data: { fixRequestedAt: null, fixSessionId: null } });
    assert.equal((await fix.fix(ownerId, syncId, {}, null, undefined, m)).via, 'NEW_CHAT');
    await again();
    await share('TEAM');
    assert.equal((await fix.fix(ownerId, syncId, {}, null, undefined, m)).via, 'SESSION');
    assert.deepEqual(asked, [m, theirSession]);
    await share('PRIVATE');
  });

  await t.test("a team's Feishu app alerts nobody and acts on nobody's message: whom it speaks to is not who the work waits on", async () => {
    process.env.PROVIDER_SECRET_KEY = RUN;
    const transport = new FeishuTransport(prisma, { allowed: async () => true } as never, silent);
    const router = new FeishuRouter(prisma, silent, silent, silent, silent, silent);
    const works = async (accountId: string) => {
      const appId = `cli_${randomUUID().slice(0, 8)}`;
      await db.feishuApp.create({ data: { ownerId: accountId, appId, platform: 'FEISHU', appSecretEnc: encryptSecret('x'), enabled: true, ownerOpenId: 'ou_owner' } });
      const message = { chat_type: 'p2p', message_id: 'om_1', message_type: 'text', content: JSON.stringify({ text: 'hello' }) };
      const event = { eventId: randomUUID(), appId, eventType: 'im.message.receive_v1', payload: { event: { sender: { sender_id: { open_id: 'ou_owner' } }, message } } };
      return [await transport.target(accountId) !== null, await router.route(event as never) !== null];
    };
    assert.deepEqual({ team: await works(ownerId), person: await works(o) }, { team: [false, false], person: [true, true] });
  });
});
