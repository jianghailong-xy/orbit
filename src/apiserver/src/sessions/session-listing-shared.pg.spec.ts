import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

import { Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { addTwins } from '../common/public-id-body';
import { PG_ADAPTER_OPTIONS } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { ownerDecisionsBySession, readOwnerDecisionsBySession, readOwnerDecisionSignals } from '../projects/owner-decision-signal';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionTagsService } from '../session-tags/session-tags.service';
import { fixtureFacts } from '../test-support/session-word';
import { assertOwnerDecisionLongListMatchesShort } from '../test-support/owner-decision-scope';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import type { ListingView } from './session-listing';
import { decodeListingCursor } from './session-listing';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

/**
 * What the reads of `GET /sessions/listing` share (docs/session-list-scale-design.md §3.4), against the migrated
 * PostgreSQL: one build of the workspace view for every read at one state, whichever folder or page it asks for, and
 * never one across owners, workspaces, views, versions, folder sets or a confined token. Each shared answer is
 * compared with the one a read that shares nothing builds of the same rows. And what a read of one folder leaves
 * unread: the tallies, where nothing it shows needs them, and the projects of other workspaces.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/session-listing-shared.pg.spec.ts
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const AT = Date.parse('2026-12-01T00:00:00.000Z');

let opened: Promise<{ db: PrismaClient; sql: Client }> | undefined;
const open = () => opened ??= (async () => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  return { db: new PrismaClient({ adapter: new PrismaPg(URL!, PG_ADAPTER_OPTIONS) }), sql };
})();
after(async () => {
  if (!opened) return;
  const { db, sql } = await opened;
  await db.$disconnect();
  await sql.end();
});

/** The service, counting how often it builds a scope, how often the tallies, and how often it reads the owner decisions. */
async function service() {
  const { db } = await open();
  const count = { builds: 0, tallies: 0, decisions: 0 };
  // `readOwnerDecisionSignals` reads the schedule cards once a run, and nothing else here reads them.
  const counting = new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (key !== 'scheduleChangeRequest') return typeof value === 'function' ? value.bind(target) : value;
      return { findMany: (args: never) => { count.decisions += 1; return db.scheduleChangeRequest.findMany(args); } };
    },
  }) as unknown as PrismaService;
  const sessions = new SessionsService(counting, {} as never,
    new RealtimeService(counting, { scheduleBadgeSync: () => undefined } as never));
  const own = sessions as unknown as Record<'listingScope' | 'listingTallies', (...args: unknown[]) => Promise<unknown>>;
  for (const [name, counter] of [['listingScope', 'builds'], ['listingTallies', 'tallies']] as const) {
    const build = own[name].bind(sessions);
    own[name] = (...args) => { count[counter] += 1; return build(...args); };
  }
  return { sessions, count };
}

interface Ask { workspaceId: string; view?: ListingView; folderId?: string; limit?: number; after?: string; confinedTo?: string[] }

/** The read the route makes: the state its ETag stands for, then the page at that state. */
async function read(sessions: SessionsService, ownerId: string, ask: Ask, shared = true) {
  const opts = {
    workspaceId: ask.workspaceId, view: ask.view ?? 'open' as const, folderId: ask.folderId ?? null, limit: ask.limit ?? 40,
    after: ask.after ? decodeListingCursor(ask.after) : null, confinedTo: ask.confinedTo,
  };
  const state = shared ? await sessions.sessionListingState(ownerId, ask.workspaceId, ask.confinedTo) : undefined;
  const page = await sessions.sessionListing(ownerId, opts, state);
  // As the response interceptor does, in place: a reader that shared an object with another would rewrite its answer.
  return JSON.parse(JSON.stringify(addTwins(page, true))) as {
    folders?: Array<{ folderId: string; rowCount: number; needsYou: number }>;
    entries: Array<{ kind: string; session?: { id: string; title: string; pendingApprovals: number } }>;
    next: string | null;
  };
}

const titles = (page: Awaited<ReturnType<typeof read>>) => page.entries.map((entry) => entry.session?.title ?? entry.kind);

/** An account with two workspaces: `here` holds eight sessions, two folders and two coordinated projects. */
async function seed() {
  const { db } = await open();
  const ownerId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@listing-shared.invalid`, name: 'shared', passwordHash: 'x' } });
  const runnerId = randomUUID();
  await db.runner.create({
    data: { id: runnerId, ownerId, name: 'shared', tokenHash: runnerId, status: 'ONLINE', capabilities: [], capabilitiesReportedAt: new Date() },
  });
  const workspace = async (name: string) =>
    (await db.workspace.create({ data: { ownerId, runnerId, name: `${name} ${ownerId}`, enabled: true } })).id;
  const [here, elsewhere] = [await workspace('here'), await workspace('elsewhere')];
  const folder = async (name: string) => (await db.sessionFolder.create({ data: { ownerId, workspaceId: here, name } })).id;
  const [a, b] = [await folder('Folder A'), await folder('Folder B')];
  let n = 0;
  const session = async (title: string, extra: { folderId?: string; workspaceId?: string; taskId?: string; completed?: boolean } = {}) => {
    const { completed, ...rest } = extra;
    n += 1;
    const at = new Date(AT + n * 60_000);
    return (await db.session.create({
      data: {
        ownerId, creatorId: ownerId, title, prompt: 'p', dispatchOrigin: 'USER', workspaceId: here, createdAt: at, listedAt: at,
        ...fixtureFacts(completed ? { status: 'SUCCEEDED', finishedAt: at, completedAt: at } : { status: 'AWAITING_INPUT' }), ...rest,
      } as never,
    })).id;
  };
  const project = async (title: string, coordinatorSessionId: string) => {
    const id = (await db.project.create({ data: { ownerId, title } })).id;
    await db.project.update({ where: { id }, data: { coordinatorSessionId } });
    return id;
  };
  const ids = {
    plain: await session('plain'), other: await session('other'),
    a1: await session('a1', { folderId: a }), a2: await session('a2', { folderId: a }), b1: await session('b1', { folderId: b }),
    coordinator: await session('coordinator', { folderId: b }), starting: await session('starting', { folderId: a }),
    done: await session('done', { completed: true }), away: await session('away', { workspaceId: elsewhere }),
  };
  const projects = { running: await project('running', ids.coordinator), starting: await project('starting', ids.starting) };
  return { db, ownerId, here, elsewhere, a, b, ids, projects, workspace, session, folder, project };
}

/** One owner decision of each kind that needs no run of its own, on the sessions of `s`. */
async function ask(s: Awaited<ReturnType<typeof seed>>) {
  const { db, ownerId, ids, projects } = s;
  const now = new Date();
  await db.ownerRequest.createMany({
    data: [ids.plain, ids.a1, ids.a1].map((askedBySessionId, i) => ({
      ownerId, askedBySessionId, kind: 'DECISION', title: `request ${i}`, why: 'w', options: [{ label: 'A' }, { label: 'B' }],
      createdAt: new Date(now.getTime() + i),
    })),
  });
  const item = (projectId: string, kind: string) => db.projectOpenItem.create({
    data: {
      projectId, ownerId, kind, state: 'OPEN', assignee: 'OWNER', assigneeReason: 'DEFAULT', dedupeKey: `${kind}:${projectId}`,
      title: kind, payload: {}, waitingSince: now, assignedAt: now,
    },
  });
  await item(projects.starting, 'START_REQUEST');
  await item(projects.running, 'PROMOTION_APPROVAL');
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  for (const kind of ['MOVE_TASK', 'FILE_TASK']) {
    const subject = kind === 'MOVE_TASK' ? (await db.task.create({
      data: { ownerId, creatorType: 'USER', creatorId: ownerId, title: 'moved', projectId: projects.starting, completionCriterion: 'OWNER_CONFIRMED' },
    })).id : null;
    await db.projectHandoffApproval.create({
      data: {
        id: randomUUID(), ownerId, fromProjectId: projects.starting, toProjectId: projects.running, kind, subjectTaskId: subject,
        payloadDigest: digest(`payload ${kind}`), crossingKey: digest(`${ownerId} ${kind}`), state: 'PENDING', title: kind,
        requestedBySessionId: ids.other, requestedAt: now,
      },
    });
  }
  await db.scheduleChangeRequest.create({
    data: { ownerId, kind: 'CREATE', askedBy: 'SESSION', askedBySessionId: ids.b1, proposed: {}, envelopeAsked: {} },
  });
  // A task whose run waits for its owner's confirmation.
  const taskId = (await db.task.create({
    data: { ownerId, creatorType: 'USER', creatorId: ownerId, title: 'confirm me', completionCriterion: 'OWNER_CONFIRMED' },
  })).id;
  const run = await s.session('run', { taskId });
  const turn = await db.conversationTurn.create({
    data: { sessionId: run, seq: 1, clientTurnId: randomUUID(), kind: 'message', deliveredAt: now, answeredAt: now },
  });
  await db.taskOwnerConfirmationRequest.create({ data: { taskId, ownerId, sessionId: run, turnId: turn.id } });
  return { run };
}

test('a hint round builds the workspace once, reads the owner decisions once, and answers what unshared reads do', { skip }, async () => {
  const s = await seed();
  await ask(s);
  const asks: Ask[] = [
    {}, { folderId: s.a }, { folderId: s.b }, { limit: 1 }, { folderId: s.a, limit: 1 },
  ].map((each) => ({ workspaceId: s.here, ...each }));
  const { sessions, count } = await service();
  const answers = await Promise.all(asks.map((each) => read(sessions, s.ownerId, each)));
  assert.deepEqual(count, { builds: 1, tallies: 1, decisions: 1 }, 'the list and its folders share one build');

  // The next page of each is cut from the same build, for the seconds it is kept.
  const next = await read(sessions, s.ownerId, { workspaceId: s.here, limit: 1, after: answers[3].next! });
  assert.deepEqual(count, { builds: 1, tallies: 1, decisions: 1 }, 'and so does a further page');
  assert.equal(next.folders, undefined);
  assert.deepEqual([...titles(answers[3]), ...titles(next)], titles(answers[0]).slice(0, 2), 'which follows the first');

  const alone = await service();
  for (const [i, each] of asks.entries()) {
    assert.deepEqual(answers[i], await read(alone.sessions, s.ownerId, each, false), `ask ${i}: the body an unshared read builds`);
  }
  assert.equal(alone.count.builds, asks.length, 'a read given no state shares nothing');
  // And again from the kept build, after every reader rewrote its own answer in place.
  for (const [i, each] of asks.entries()) assert.deepEqual(await read(sessions, s.ownerId, each), answers[i]);
  assert.equal(count.builds, 1);
});

test('a start request is said on its row and counted in no folder', { skip }, async () => {
  const s = await seed();
  await ask(s);
  const { sessions } = await service();
  const list = await read(sessions, s.ownerId, { workspaceId: s.here });
  const needsYou = Object.fromEntries(['A', 'B'].map((name, i) => [name, list.folders![i].needsYou]));
  // A: a1's requests, and not `starting`, whose only wait is its start. B: b1's schedule card and the coordinator.
  assert.deepEqual(needsYou, { A: 1, B: 2 });
  const [row] = await sessions.listRowsByIds(s.ownerId, [s.ids.starting]);
  assert.equal(row.pendingApprovals, 1, 'the row still says it is ready to start');
  assert.equal(row.waitingKind, 'START_REQUEST');
});

test('one read of many sessions\' owner decisions says of each what a read scoped to it says', { skip }, async () => {
  const s = await seed();
  const { run } = await ask(s);
  const all = await readOwnerDecisionSignals(s.db, s.ownerId);
  assert.deepEqual([...new Set(all.map((signal) => signal.kind))].sort(), [
    'CROSSING_REQUEST', 'MOVE_REQUEST', 'OWNER_CONFIRMATION', 'OWNER_ITEM', 'OWNER_REQUEST', 'SCHEDULE_CARD', 'START_REQUEST',
  ]);
  const folded = ownerDecisionsBySession(all);
  const ids = [...Object.values(s.ids), run];
  assert.deepEqual(new Map([...folded].sort()), new Map([...await readOwnerDecisionsBySession(s.db, s.ownerId, { sessionIds: ids })].sort()));
  for (const id of ids) {
    assert.deepEqual(folded.get(id), (await readOwnerDecisionsBySession(s.db, s.ownerId, { sessionIds: [id] })).get(id), id);
  }
  await assertOwnerDecisionLongListMatchesShort(s.db, s.ownerId, ids, [
    'CROSSING_REQUEST', 'MOVE_REQUEST', 'OWNER_CONFIRMATION', 'OWNER_ITEM', 'OWNER_REQUEST', 'SCHEDULE_CARD', 'START_REQUEST',
  ]);
});

test('no build is shared across an owner, workspace, view, version, folder set or confined token', { skip }, async () => {
  const s = await seed();
  const stranger = await seed();
  const { sessions, count } = await service();
  const base = { workspaceId: s.here };
  const builds = async (label: string, ownerId: string, asked: Ask, expected: number) => {
    const before = count.builds;
    const answer = await read(sessions, ownerId, asked);
    assert.equal(count.builds - before, expected, label);
    return answer;
  };
  const mine = await builds('the first read builds', s.ownerId, base, 1);
  assert.deepEqual(titles(mine), ['other', 'plain']);
  await builds('the same read again does not', s.ownerId, base, 0);

  const theirs = await builds('another owner', stranger.ownerId, base, 1);
  assert.deepEqual(theirs, { folders: [], entries: [], next: null }, 'who sees nothing of this workspace');
  assert.deepEqual(titles(await builds('another workspace', s.ownerId, { workspaceId: s.elsewhere }, 1)), ['away']);
  assert.deepEqual(titles(await builds('Completed', s.ownerId, { ...base, view: 'completed' }, 1)), ['done']);
  assert.deepEqual(titles(await builds('All', s.ownerId, { ...base, view: 'all' }, 1)), ['done', 'other', 'plain']);

  // A token confined to workspaces: to this one, to the other alone, and to both, each a build of its own.
  assert.deepEqual(titles(await builds('confined here', s.ownerId, { ...base, confinedTo: [s.here] }, 1)), ['other', 'plain']);
  assert.deepEqual(await builds('confined elsewhere', s.ownerId, { ...base, confinedTo: [s.elsewhere] }, 1),
    { folders: [], entries: [], next: null }, 'a token confined elsewhere is served nothing of the build beside it');
  await builds('confined to both', s.ownerId, { ...base, confinedTo: [s.here, s.elsewhere] }, 1);
  await builds('the owner again', s.ownerId, base, 0);

  // Two workspaces with no folder between them: nothing but the workspace tells their reads apart.
  const [one, two] = [await s.workspace('one'), await s.workspace('two')];
  await s.session('in one', { workspaceId: one });
  await s.session('in two', { workspaceId: two });
  assert.deepEqual(titles(await builds('a workspace without folders', s.ownerId, { workspaceId: one }, 1)), ['in one']);
  assert.deepEqual(titles(await builds('another without folders', s.ownerId, { workspaceId: two }, 1)), ['in two']);

  // Two owners at one state, which only a caller that mixed them up would ask for: nothing but the owner tells them
  // apart. The project is what the second would be shown, its rows being read by owner either way.
  await s.project('in one', await s.session('coordinator of one', { workspaceId: one }));
  const opts = { workspaceId: one, view: 'open' as const, folderId: null, limit: 40, after: null };
  const state = await sessions.sessionListingState(s.ownerId, one);
  assert.deepEqual((await sessions.sessionListing(s.ownerId, opts, state)).entries.map((entry) => entry.kind), ['project', 'session']);
  assert.deepEqual(await sessions.sessionListing(stranger.ownerId, opts, state), { folders: [], entries: [], next: null },
    'another owner at the same state is served nothing of it');

  // Neither of these moves the Open list's version. Read at the current version first, so the next build can be
  // caused only by the folder changing.
  await builds('the workspace just before folder changes', s.ownerId, base, 1);
  const version = await sessions.openListVersion(s.ownerId);
  const empty = await s.folder('Brand new');
  const added = await builds('a new, empty folder', s.ownerId, base, 1);
  assert.deepEqual(added.folders!.map((f) => f.rowCount), [0, 3, 2], 'and it is a row, by name');
  await s.db.sessionFolder.update({ where: { id: empty }, data: { name: 'Zed' } });
  const renamed = await builds('a renamed folder', s.ownerId, base, 1);
  assert.deepEqual(renamed.folders!.map((f) => f.rowCount), [3, 2, 0], 'and its row moves');
  await s.db.sessionFolder.delete({ where: { id: empty } });
  const replacement = await s.folder('Zed');
  assert.notEqual(replacement, empty);
  const recreated = await builds('a deleted folder recreated with the same name', s.ownerId, base, 1);
  assert.deepEqual(recreated.folders!.map((folder) => folder.folderId), [s.a, s.b, replacement].map(uuidToBase62),
    'the new id is a new folder, not the old row under its old name');
  assert.equal(await sessions.openListVersion(s.ownerId), version, 'the version stood through all four');

  // A write moves it: the next read sees the write.
  await s.db.session.update({ where: { id: s.ids.plain }, data: { title: 'plain, renamed' } });
  assert.deepEqual(titles(await builds('a moved version', s.ownerId, base, 1)), ['other', 'plain, renamed']);
});

test('a build is kept five seconds after it finished, and a failed one not at all', { skip }, async (t) => {
  const s = await seed();
  const { sessions, count } = await service();
  const opts = { workspaceId: s.here, view: 'open' as const, folderId: null, limit: 40, after: null };
  const state = await sessions.sessionListingState(s.ownerId, s.here);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await sessions.sessionListing(s.ownerId, opts, state);
  t.mock.timers.tick(4_999);
  await sessions.sessionListing(s.ownerId, opts, state);
  assert.equal(count.builds, 1);
  t.mock.timers.tick(1);
  await sessions.sessionListing(s.ownerId, opts, state);
  assert.equal(count.builds, 2);
  t.mock.timers.reset();

  const failing = await service();
  const own = failing.sessions as unknown as { listingScope: (...args: unknown[]) => Promise<unknown> };
  const build = own.listingScope;
  own.listingScope = async () => { throw new Error('the database is away'); };
  await Promise.all([1, 2].map(() => assert.rejects(failing.sessions.sessionListing(s.ownerId, opts, state), /database is away/)));
  own.listingScope = build;
  assert.equal((await failing.sessions.sessionListing(s.ownerId, opts, state)).entries.length, 2, 'the next read builds');
});

/** An open project of another workspace whose work is all settled, which its coordinator was told: a read of the
 *  account's owner decisions looks into each such project by itself (`projectsToRecordAsDone`). */
async function settledProject(s: Awaited<ReturnType<typeof seed>>, title: string) {
  const coordinator = await s.session(`coordinator of ${title}`, { workspaceId: s.elsewhere });
  const id = await s.project(title, coordinator);
  const clientTurnId = randomUUID();
  await s.db.task.create({
    data: { ownerId: s.ownerId, creatorType: 'USER', creatorId: s.ownerId, title, projectId: id, completionCriterion: 'OWNER_CONFIRMED', status: 'CANCELLED' },
  });
  await s.db.conversationTurn.create({
    data: { sessionId: coordinator, seq: 1, clientTurnId, kind: 'message', deliveredAt: new Date(AT), answeredAt: new Date(AT) },
  });
  await s.db.projectCoordinatorWake.create({
    data: {
      id: randomUUID(), projectId: id, event: 'PROJECT_TASKS_SETTLED', subjectType: 'PROJECT', subjectId: id, subjectVersion: '1',
      idempotencyKey: `settled ${id}`, status: 'DELIVERED', sessionId: coordinator, delivery: { clientTurnId },
    },
  });
}

/** In every evidence envelope `waitingElsewhere` writes: a read that loads one is seen by it. */
const EVIDENCE_MARK = 'evidence of another workspace';

/** What waits on the owner in another workspace: `n` confirmations, and `n` evidence revisions of tasks in no project
 *  and `n` of tasks in one, each a decision the door would take. */
async function waitingElsewhere(s: Awaited<ReturnType<typeof seed>>, n: number) {
  const { db, ownerId, elsewhere } = s;
  const at = new Date(AT);
  const text = 'The work holds.';
  const digest = (label: string) => createHash('sha256').update(label).digest('hex');
  const projectId = await s.project('evidence elsewhere', await s.session('evidence coordinator', { workspaceId: elsewhere }));
  // Paused by its fuse: until it resumes, its evidence is the owner's to decide and not its coordinator's.
  await db.projectFuseEpisode.create({
    data: {
      projectId, ownerId, generation: 1, dimension: 'SELF_STARTED_TURNS', observed: 31, limitValue: 30, windowStart: at,
      spend: { selfStartedTurns: 31, sessionsOpened: 0, successorRetries: 0 }, crossingFact: { kind: 'SELF_STARTED_TURN' },
    },
  });
  const run = async (title: string, data: { completionCriterion: 'OWNER_CONFIRMED' | 'EVIDENCE_JUDGMENT'; projectId?: string }) => {
    const taskId = (await db.task.create({
      data: { ownerId, creatorType: 'USER', creatorId: ownerId, title, status: 'IN_PROGRESS', acceptanceCriteria: text, ...data },
    })).id;
    return { taskId, sessionId: await s.session(`run of ${title}`, { workspaceId: elsewhere, taskId }) };
  };
  for (let i = 0; i < n; i += 1) {
    const confirm = await run(`confirm ${i}`, { completionCriterion: 'OWNER_CONFIRMED' });
    const turn = await db.conversationTurn.create({
      data: { sessionId: confirm.sessionId, seq: 1, clientTurnId: randomUUID(), kind: 'message', deliveredAt: at, answeredAt: at },
    });
    await db.taskOwnerConfirmationRequest.create({ data: { ...confirm, ownerId, turnId: turn.id } });
    for (const place of [{}, { projectId }]) {
      const { taskId, sessionId } = await run(`evidence ${i}`, { completionCriterion: 'EVIDENCE_JUDGMENT', ...place });
      const criterion = { key: uuidToBase62(taskId), text };
      await db.taskCompletionEvidence.create({
        data: {
          taskId, ownerId, actorType: 'AGENT', actorId: sessionId, sourceSessionId: sessionId, criterionRevision: digest(text), criterion,
          evidence: { claim: EVIDENCE_MARK, criterion, gaps: [], checks: [] }, evidenceDigest: digest(taskId), revision: 1,
        },
      });
    }
  }
}

/** The statements `run` sends, and how many of them were answered with evidence `waitingElsewhere` wrote. */
async function traffic(run: () => Promise<unknown>) {
  const query = Client.prototype.query;
  const seen = { sent: 0, evidence: 0 };
  const look = (answer?: { rows?: unknown[] }) => {
    if (JSON.stringify(answer?.rows ?? []).includes(EVIDENCE_MARK)) seen.evidence += 1;
  };
  Client.prototype.query = function counted(this: Client, ...args: unknown[]) {
    seen.sent += 1;
    // The pool passes a callback; a transaction's own client awaits a promise.
    const done = args.at(-1);
    if (typeof done === 'function') args[args.length - 1] = (error: unknown, answer: never) => { look(answer); done(error, answer); };
    const sent = (query as (...a: unknown[]) => unknown).apply(this, args);
    return typeof done === 'function' ? sent : (sent as Promise<never>).then((answer) => { look(answer); return answer; });
  } as typeof Client.prototype.query;
  try {
    await run();
  } finally {
    Client.prototype.query = query;
  }
  return seen;
}
const statements = async (run: () => Promise<unknown>) => (await traffic(run)).sent;

test('a folder\'s page without projects reads no tallies, and no read asks about another workspace\'s projects', { skip }, async () => {
  const s = await seed();
  const home = await s.workspace('home');
  const folderId = (await s.db.sessionFolder.create({ data: { ownerId: s.ownerId, workspaceId: home, name: 'Only' } })).id;
  for (let i = 0; i < 3; i += 1) {
    await s.session(`filed ${i}`, { workspaceId: home, folderId });
    await s.session(`filed and done ${i}`, { workspaceId: home, folderId, completed: true });
    await s.session(`loose ${i}`, { workspaceId: home });
  }
  const cursor = (await read((await service()).sessions, s.ownerId, { workspaceId: home, limit: 1 })).next!;
  const reads: Array<[string, Ask, number]> = [
    ['one folder', { workspaceId: home, folderId }, 0],
    ['a further page', { workspaceId: home, limit: 1, after: cursor }, 0],
    ['the list', { workspaceId: home }, 1],
    ['one folder, Completed', { workspaceId: home, folderId, view: 'completed' }, 0],
  ];
  const measure = async () => {
    const sent: Record<string, number> = {};
    for (const [label, asked, tallies] of reads) {
      const { sessions, count } = await service();
      sent[label] = await statements(() => read(sessions, s.ownerId, asked));
      assert.equal(count.tallies, tallies, `${label}: tallies built`);
      assert.equal(count.decisions, 1, `${label}: decision reads`);
    }
    return sent;
  };
  const before = await measure();
  const account = () => statements(() => readOwnerDecisionSignals(s.db, s.ownerId));
  const accountBefore = await account();
  for (const title of ['settled 1', 'settled 2', 'settled 3']) await settledProject(s, title);
  assert.ok(await account() >= accountBefore + 6, 'a read of the whole account\'s decisions pays for each of them');
  assert.deepEqual(await measure(), before, 'and none of these reads sends a statement more for them');

  // A round of them is one build whichever arrives first, its tallies built for the list alone.
  for (const order of [[0, 1, 2], [2, 1, 0]]) {
    const { sessions, count } = await service();
    await Promise.all(order.map((i) => read(sessions, s.ownerId, reads[i][1])));
    assert.deepEqual(count, { builds: 1, tallies: 1, decisions: 1 });
  }
});

test('a long folder read still does no work for each project, confirmation or evidence of another workspace', { skip }, async () => {
  const s = await seed();
  const home = await s.workspace('long home');
  const folderId = (await s.db.sessionFolder.create({ data: { ownerId: s.ownerId, workspaceId: home, name: 'Long' } })).id;
  for (let i = 0; i < 260; i += 1) await s.session(`long ${i}`, { workspaceId: home, folderId });
  const measure = async () => {
    const { sessions, count } = await service();
    const seen = await traffic(() => read(sessions, s.ownerId, { workspaceId: home, folderId }));
    assert.equal(count.decisions, 1);
    return seen;
  };
  const before = await measure();
  for (const title of ['settled 1', 'settled 2', 'settled 3']) await settledProject(s, title);
  assert.deepEqual(await measure(), before, 'the long scope is applied before per-project work');

  await waitingElsewhere(s, 3);
  const account = await traffic(async () => {
    const waiting = (kind: string, signals: Awaited<ReturnType<typeof readOwnerDecisionSignals>>) =>
      signals.filter((signal) => signal.kind === kind).reduce((sum, signal) => sum + signal.count, 0);
    const signals = await readOwnerDecisionSignals(s.db, s.ownerId);
    assert.deepEqual(['OWNER_CONFIRMATION', 'EVIDENCE_DECISION', 'PROJECT_DECISION'].map((kind) => waiting(kind, signals)), [3, 3, 3],
      'all of it waits on the owner');
  });
  assert.ok(account.evidence >= 2, 'and a read of the whole account loads the evidence, in and out of a project');
  assert.deepEqual(await measure(), before, 'the long scope is applied before per-confirmation and per-evidence work, and loads no evidence');
});

test('over HTTP, the list and a folder read at one version make one build', { skip }, async () => {
  const s = await seed();
  const { sessions, count } = await service();
  @Module({
    controllers: [SessionsController],
    providers: [
      { provide: SessionsService, useValue: sessions },
      { provide: PrismaService, useValue: s.db },
      ...[RealtimeService, SessionTagsService, MergeReceiptService, AutoRetryService].map((provide) => ({ provide, useValue: {} })),
      JwtAuthGuard,
      Reflector,
      { provide: JwtService, useValue: { verifyAsync: async () => ({ sub: s.ownerId, email: 'owner@listing-shared.invalid' }) } },
    ],
  })
  class SharedModule {}
  const app = await NestFactory.create(SharedModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const get = async (query: string) => {
      const res = await fetch(`${await app.getUrl()}/sessions/listing?workspaceId=${uuidToBase62(s.here)}${query}`, {
        headers: { authorization: 'Bearer owner' },
      });
      assert.equal(res.status, 200);
      return (await res.json()) as { entries: unknown[] };
    };
    const answers = await Promise.all([get(''), get(`&folderId=${uuidToBase62(s.a)}`)]);
    assert.deepEqual(answers.map((answer) => answer.entries.length), [2, 3]);
    assert.deepEqual(count, { builds: 1, tallies: 1, decisions: 1 });
  } finally {
    await app.close();
  }
});
