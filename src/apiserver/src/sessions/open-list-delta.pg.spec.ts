import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { type PrismaClient, type Prisma } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionTagsService } from '../session-tags/session-tags.service';
import { seedCrossingDeadlines, seedFiledEvidence } from '../test-support/passed-deadlines';
import { EVIDENCE_REVIEW_WINDOW_SECONDS, evidenceReviewRetryTurnId, evidenceReviewTurnId } from '../tasks/evidence-review';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

/**
 * `GET /sessions?view=open&since=` against the migrated PostgreSQL and the real list route — each
 * way a row can change between two polls, read through the same query the whole list comes from:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/open-list-delta.pg.spec.ts
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

BigInt.prototype.toJSON = function () { return this.toString(); };

type Row = { id: string; title: string };
type Delta =
  | { full: true; sessions: Row[]; cursor: string }
  | { full: false; upserts: Row[]; removedIds: string[]; order?: string[]; cursor: string };

interface Harness {
  app: INestApplication;
  base: string;
  sql: Client;
  db: PrismaClient;
  sessions: SessionsService;
  bearers: Map<string, string>;
}

/** The queue and the realtime service, which a move to Trash tells and nothing here reads. */
function inert<T>(): T {
  return new Proxy({}, { get: () => () => undefined }) as T;
}

let harness: Promise<Harness> | undefined;

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const db = prismaClientFor(URL!);
    const bearers = new Map<string, string>();
    const sessions = new SessionsService(db as unknown as PrismaService, inert(), inert());

    @Module({
      controllers: [SessionsController],
      providers: [
        { provide: SessionsService, useValue: sessions },
        { provide: PrismaService, useValue: db },
        { provide: RealtimeService, useValue: {} },
        { provide: SessionTagsService, useValue: {} },
        { provide: MergeReceiptService, useValue: {} },
        { provide: AutoRetryService, useValue: {} },
        JwtAuthGuard,
        Reflector,
        {
          provide: JwtService,
          useValue: {
            verifyAsync: async (token: string) => {
              const sub = bearers.get(token);
              if (!sub) throw new Error('not a bearer this run issued');
              return { sub, email: `${sub}@open-delta.invalid` };
            },
          },
        },
      ],
    })
    class OpenDeltaModule {}

    const app = await NestFactory.create(OpenDeltaModule, { logger: false, abortOnError: false });
    app.setGlobalPrefix('api');
    app.useGlobalInterceptors(new PublicIdInterceptor());
    await app.listen(0, '127.0.0.1');
    return { app, base: await app.getUrl(), sql, db, sessions, bearers };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const h = await harness;
  await h.app.close();
  await h.db.$disconnect();
  await h.sql.end();
});

async function owner() {
  const h = await boot();
  const ownerId = randomUUID();
  await h.db.user.create({
    data: { id: ownerId, email: `${ownerId}@open-delta.invalid`, name: 'open delta', passwordHash: 'x' },
  });
  const bearer = `bearer-${ownerId}`;
  h.bearers.set(bearer, ownerId);
  const session = async (title: string, fields: Partial<Prisma.SessionUncheckedCreateInput> = {}) =>
    (await h.db.session.create({
      data: {
        ownerId, creatorId: ownerId, title, prompt: 'p', turnState: null,
        dispatchOrigin: 'USER', ...fields,
      },
    })).id;
  const read = async (path: string) => {
    const response = await fetch(`${h.base}/api${path}`, { headers: { authorization: `Bearer ${bearer}` } });
    const body = await response.json();
    assert.equal(response.status, 200, `${path}: ${response.status} ${JSON.stringify(body)}`);
    return body;
  };
  const since = (cursor: string) => read(`/sessions?view=open&since=${encodeURIComponent(cursor)}`) as Promise<Delta>;
  return { h, ownerId, session, read, since };
}

function delta(answer: Delta) {
  assert.equal(answer.full, false, `expected a delta, got ${JSON.stringify(answer)}`);
  return answer as Extract<Delta, { full: false }>;
}

test('an empty since is the whole list, the same rows the plain read returns', { skip }, async () => {
  const o = await owner();
  await o.session('one');
  await o.session('two');
  const plain = await o.read('/sessions?view=open') as Row[];
  const answer = await o.since('');
  assert.equal(answer.full, true);
  assert.deepEqual(answer.full && answer.sessions, plain);
  assert.ok(answer.cursor);
});

test('an unchanged list is an empty delta', { skip }, async () => {
  const o = await owner();
  await o.session('one');
  const { cursor } = await o.since('');
  assert.deepEqual(await o.since(cursor), { full: false, upserts: [], removedIds: [], cursor });
});

test('a new session arrives as an upsert at the head of the order', { skip }, async () => {
  const o = await owner();
  await o.session('old', { createdAt: new Date(Date.now() - 60_000) });
  const { cursor } = await o.since('');
  const id = uuidToBase62(await o.session('new'));
  const answer = delta(await o.since(cursor));
  assert.deepEqual(answer.upserts.map((r) => [r.id, r.title]), [[id, 'new']]);
  assert.deepEqual(answer.removedIds, []);
  assert.equal(answer.order?.[0], id);
});

test('a changed field arrives as an upsert of that row only', { skip }, async () => {
  const o = await owner();
  const changed = await o.session('before');
  await o.session('untouched');
  const { cursor } = await o.since('');
  await o.h.db.session.update({ where: { id: changed }, data: { title: 'after' } });
  const answer = delta(await o.since(cursor));
  assert.deepEqual(answer.upserts.map((r) => [r.id, r.title]), [[uuidToBase62(changed), 'after']]);
  assert.deepEqual(answer.removedIds, []);
  assert.equal(answer.order, undefined);
});

test('a runner heartbeat alone is not a change to the rows it hosts', { skip }, async () => {
  const o = await owner();
  const runner = await o.h.db.runner.create({
    data: { ownerId: o.ownerId, name: `delta-${randomUUID()}`, tokenHash: randomUUID(), status: 'ONLINE', lastHeartbeatAt: new Date() },
  });
  await o.session('hosted', { assignedRunnerId: runner.id });
  const { cursor } = await o.since('');
  await o.h.db.runner.update({ where: { id: runner.id }, data: { lastHeartbeatAt: new Date(Date.now() + 1_000) } });
  assert.deepEqual(await o.since(cursor), { full: false, upserts: [], removedIds: [], cursor });
});

test('a deleted session arrives as a removed id', { skip }, async () => {
  const o = await owner();
  const gone = await o.session('gone');
  await o.session('kept');
  const { cursor } = await o.since('');
  await o.h.db.session.delete({ where: { id: gone } });
  const answer = delta(await o.since(cursor));
  assert.deepEqual(answer.upserts, []);
  assert.deepEqual(answer.removedIds, [uuidToBase62(gone)]);
});

test('a session that leaves Open — completed or put in the trash — arrives as a removed id', { skip }, async () => {
  const o = await owner();
  const completed = await o.session('completed');
  const trashed = await o.session('trashed');
  await o.session('kept');
  const { cursor } = await o.since('');
  await o.h.db.session.update({ where: { id: completed }, data: { completedAt: new Date() } });
  await o.h.db.session.update({ where: { id: trashed }, data: { deletedAt: new Date() } });
  const answer = delta(await o.since(cursor));
  assert.deepEqual(answer.upserts, []);
  assert.deepEqual(new Set(answer.removedIds), new Set([uuidToBase62(completed), uuidToBase62(trashed)]));
});

test('a deadline that passes while another is taken back reaches its row', { skip }, async () => {
  const o = await owner();
  const [reviewer, asker, dispatcher, run] = [await o.session('reviewer'), await o.session('asker'), await o.session('dispatcher'), await o.session('run')];
  const crossing = await seedCrossingDeadlines(o.h.db, { ownerId: o.ownerId, reviewer, asker, dispatcher, run, closesInMs: 4_000 });
  const pendingOf = (rows: Row[]) => (rows as Array<Row & { pendingApprovals: number }>)
    .find((row) => row.id === uuidToBase62(dispatcher))?.pendingApprovals;
  const first = await o.since('');
  assert.equal(first.full && pendingOf(first.sessions), 0);
  // A delta answered from a whole build reads every row's decisions again, so the cursor is one a delta left.
  await o.h.db.session.update({ where: { id: asker }, data: { title: 'asker, renamed' } });
  const held = delta(await o.since(first.cursor));
  assert.ok(Date.now() < crossing.closesAt, 'the reads before it came too late');
  // One deadline is taken back and one passes, so as many have passed as before.
  await crossing.redeliver();
  await sleep(crossing.closesAt - Date.now() + 200);
  assert.equal(pendingOf(await o.read('/sessions?view=open') as Row[]), 1, 'the evidence is not the owner\'s yet (the case proves nothing)');
  assert.equal(pendingOf(delta(await o.since(held.cursor)).upserts), 1, 'the since= read left the row out');
});

type Waiting = Row & { pendingApprovals: number };

/**
 * An evidence card moves to the run's row when the session that filed the task goes to Trash, and back when it is
 * restored (ownerEvidenceCard): neither move writes anything of the run's row. The cursor is one a delta left, whose
 * snapshot knows the run's empty overlay; a delta from a whole build reads every overlay again.
 */
async function filedEvidence() {
  const o = await owner();
  const [filer, run, bystander] = [await o.session('filer'), await o.session('run'), await o.session('bystander')];
  await seedFiledEvidence(o.h.db, { ownerId: o.ownerId, filer, run, deliveredAt: new Date() });
  const first = await o.since('');
  await o.h.db.session.update({ where: { id: bystander }, data: { title: 'bystander, renamed' } });
  const { cursor } = delta(await o.since(first.cursor));
  /** The run's row in a fresh whole list. */
  const fresh = async () => (await o.read('/sessions?view=open') as Waiting[]).find((row) => row.id === uuidToBase62(run))!;
  assert.equal((await fresh()).pendingApprovals, 0, 'the filer does not hold the evidence (the case proves nothing)');
  return { ...o, filer, run, cursor, fresh };
}

test('the filer of an evidence task going to Trash sends the run\'s row with its card, and its restore takes the card back', { skip }, async () => {
  const o = await filedEvidence();
  await o.h.sessions.remove(o.ownerId, o.filer);
  const carded = await o.fresh();
  assert.equal(carded.pendingApprovals, 1, 'the card is not on the run\'s row (the case proves nothing)');
  const trashed = delta(await o.since(o.cursor));
  assert.deepEqual(trashed.removedIds, [uuidToBase62(o.filer)]);
  assert.deepEqual(trashed.upserts, [carded]);

  await o.h.sessions.restore(o.ownerId, o.filer);
  const cleared = await o.fresh();
  assert.equal(cleared.pendingApprovals, 0, 'the card did not leave the run\'s row (the case proves nothing)');
  const restored = delta(await o.since(trashed.cursor));
  assert.deepEqual(new Set(restored.upserts.map((row) => row.id)), new Set([o.filer, o.run].map(uuidToBase62)));
  assert.deepEqual(restored.upserts.find((row) => row.id === uuidToBase62(o.run)), cleared);
});

test('the filer of an evidence task deleted for good leaves the card on the run\'s row', { skip }, async () => {
  const o = await filedEvidence();
  await o.h.sessions.remove(o.ownerId, o.filer);
  const trashed = delta(await o.since(o.cursor));
  await o.h.sessions.purge(o.ownerId, o.filer);
  const carded = await o.fresh();
  assert.equal(carded.pendingApprovals, 1);
  // Whoever read the list in between has the row already; whoever did not is sent it.
  const held = delta(await o.since(trashed.cursor));
  assert.deepEqual([held.upserts, held.removedIds], [[], []]);
  assert.deepEqual(delta(await o.since(o.cursor)).upserts, [carded]);
});

/** The list a client holds after a delta: its rows replaced by the upserts, the removed ones gone, in the order sent. */
function applied(held: Row[], answer: Extract<Delta, { full: false }>): Row[] {
  const rows = new Map([...held, ...answer.upserts].map((row) => [row.id, row]));
  for (const id of answer.removedIds) rows.delete(id);
  return (answer.order ?? held.map((row) => row.id).filter((id) => rows.has(id))).map((id) => rows.get(id)!);
}

test('the filer restored between one read\'s probe and its overlay, then trashed again: the next read sends the card', { skip }, async () => {
  const o = await filedEvidence();
  await o.h.sessions.remove(o.ownerId, o.filer);
  const service = o.h.sessions as unknown as { listOverlay: (...args: unknown[]) => Promise<unknown> };
  const listOverlay = service.listOverlay.bind(o.h.sessions);
  let restored = 0;
  service.listOverlay = async (...args) => {
    if (restored++ === 0) await o.h.sessions.restore(o.ownerId, o.filer);
    return listOverlay(...args);
  };
  let crossed: Extract<Delta, { full: false }>;
  try {
    crossed = delta(await o.since(o.cursor));
  } finally {
    service.listOverlay = listOverlay;
  }
  assert.ok(restored > 0, 'the read read no overlay (the case proves nothing)');
  // It rebuilt the run's row with no card, as the client holds it, so it sends nothing of it.
  assert.deepEqual([crossed.upserts, crossed.removedIds], [[], [uuidToBase62(o.filer)]], 'the read did not see the restore (the case proves nothing)');
  // What the client holds now: the whole list but for the filer, which that read left out.
  const held = (await o.read('/sessions?view=open') as Row[]).filter((row) => row.id !== uuidToBase62(o.filer));
  await o.h.sessions.remove(o.ownerId, o.filer);
  assert.equal((await o.fresh()).pendingApprovals, 1, 'the card is not on the run\'s row (the case proves nothing)');
  assert.deepEqual(applied(held, delta(await o.since(crossed.cursor))), await o.read('/sessions?view=open'));
});

for (const [field, waits] of [
  ['runningOverLimit', async (db: PrismaClient, id: string) => {
    const turn = await db.conversationTurn.create({
      data: { sessionId: id, seq: 1, clientTurnId: randomUUID(), kind: 'message', status: 'IN_FLIGHT', deliveredAt: new Date() },
    });
    await db.session.update({ where: { id }, data: { overCapacityTurnId: turn.id } });
  }],
  ['slotWait', (db: PrismaClient, id: string) => db.session.update({ where: { id }, data: { enginePhase: 'waiting_for_slot' } })],
] as const) {
  test(`${field} counts the runner's other sessions: one of them ending sends the row`, { skip }, async () => {
    const o = await owner();
    const { id: assignedRunnerId } = await o.h.db.runner.create({
      data: {
        ownerId: o.ownerId, name: `delta-${randomUUID()}`, tokenHash: randomUUID(), status: 'ONLINE', maxConcurrent: 1,
        lastHeartbeatAt: new Date(Date.now() + 3_600_000),
      },
    });
    const running = { assignedRunnerId, startedAt: new Date(), turnState: 'IN_FLIGHT' };
    const [row, other] = [await o.session('row', running), await o.session('other', running)];
    await waits(o.h.db, row);
    const { cursor } = await o.since('');
    const held = await o.read('/sessions?view=open') as Row[];
    const shown = (rows: Row[]) => (rows as Array<Row & Record<typeof field, { active: number } | null>>)
      .find((r) => r.id === uuidToBase62(row))?.[field]?.active;
    const before = shown(held);
    await o.h.db.session.update({ where: { id: other }, data: { turnState: null, finishedAt: new Date(), endReason: 'TASK_DONE' } });
    const now = await o.read('/sessions?view=open') as Row[];
    assert.equal(shown(now), before! - 1, 'the count did not fall (the case proves nothing)');
    assert.deepEqual(applied(held, delta(await o.since(cursor))), now);
  });
}

test('the queued retry of a review turn withdrawn while another turn runs: the card comes back on the filer\'s row', { skip }, async () => {
  const o = await owner();
  const [filer, run, bystander] = [
    await o.session('filer', { startedAt: new Date(), turnState: 'IN_FLIGHT' }), await o.session('run'), await o.session('bystander'),
  ];
  const { evidenceId } = await seedFiledEvidence(o.h.db, {
    ownerId: o.ownerId, filer, run, deliveredAt: new Date(Date.now() - EVIDENCE_REVIEW_WINDOW_SECONDS * 1_000 - 60_000),
  });
  await o.h.db.conversationTurn.create({
    data: { sessionId: filer, seq: 2, clientTurnId: randomUUID(), kind: 'message', status: 'IN_FLIGHT', deliveredAt: new Date() },
  });
  const retry = await o.h.db.conversationTurn.create({
    data: { sessionId: filer, seq: 3, clientTurnId: evidenceReviewRetryTurnId(evidenceReviewTurnId(evidenceId), randomUUID())!, kind: 'message' },
  });
  const first = await o.since('');
  await o.h.db.session.update({ where: { id: bystander }, data: { title: 'bystander, renamed' } });
  const { cursor } = delta(await o.since(first.cursor));
  const held = await o.read('/sessions?view=open') as Waiting[];
  const cardOf = (rows: Waiting[]) => rows.find((row) => row.id === uuidToBase62(filer))?.pendingApprovals;
  assert.equal(cardOf(held), 0, 'the queued retry does not hold the evidence (the case proves nothing)');
  await o.h.sessions.cancelQueuedTurn(o.ownerId, filer, retry.id);
  const now = await o.read('/sessions?view=open') as Waiting[];
  assert.equal(cardOf(now), 1, 'the card did not come back (the case proves nothing)');
  assert.deepEqual(applied(held, delta(await o.since(cursor))), now);
});

test('a cursor the server does not hold asks for the whole list', { skip }, async () => {
  const o = await owner();
  await o.session('one');
  const plain = await o.read('/sessions?view=open') as Row[];
  const answer = await o.since('stale-or-from-before-a-restart');
  assert.equal(answer.full, true);
  assert.deepEqual(answer.full && answer.sessions, plain);
  assert.ok(answer.cursor);
});

test('without since, the Open list is still the plain array older clients read', { skip }, async () => {
  const o = await owner();
  await o.session('one');
  assert.ok(Array.isArray(await o.read('/sessions?view=open')));
});

/**
 * LS6: the project grouping's landing-aware read is a different list, so its cursor is its own —
 * the landing appears to that delta, which the plain list's never sees.
 */
test('a landing-aware delta is its own cursor and carries the landings the plain one never sees', { skip }, async () => {
  const o = await owner();
  const project = await o.h.db.project.create({ data: { ownerId: o.ownerId, title: 'delta landing project' } });
  const codebase = await o.h.db.projectCodebase.create({
    data: {
      ownerId: o.ownerId, projectId: project.id,
      canonicalRepoUrl: `https://github.com/example/delta-landing-${project.id}`,
      upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main', refAuthority: 'REMOTE',
    },
  });
  const taskId = (await o.h.db.task.create({
    data: {
      ownerId: o.ownerId, creatorType: 'USER', creatorId: o.ownerId, title: 'delta landing task',
      projectId: project.id, completionCriterion: 'OWNER_CONFIRMED',
    },
  })).id;
  await o.session('kept');
  const projectId = uuidToBase62(project.id);
  const landingPath = `/sessions?view=open&projectId=${projectId}&includeLanding=1`;
  const landingCursor = await o.read(`${landingPath}&since=`) as Delta;
  assert.equal(landingCursor.full, true);
  const plainCursor = await o.since('');

  const sessionId = await o.session('Land the task', {
    sessionKind: 'LANDING', provider: 'orbit', providerBuiltin: true, startsTaskWork: false,
  });
  await o.h.db.projectLanding.create({
    data: {
      id: randomUUID(), projectId: project.id, ownerId: o.ownerId, codebaseId: codebase.id,
      subject: 'TASK', taskId, episode: 1, sessionId,
    },
  });
  const arrived = delta(await o.read(
    `${landingPath}&since=${encodeURIComponent(landingCursor.cursor)}`) as Delta);
  assert.deepEqual(arrived.upserts.map((row) => [row.id, row.title]), [[uuidToBase62(sessionId), 'Land the task']]);
  assert.deepEqual(arrived.removedIds, []);
  // The plain list did not change: its cursor is still a hit and knows nothing of the landing.
  assert.deepEqual(await o.since(plainCursor.cursor), {
    full: false, upserts: [], removedIds: [], cursor: plainCursor.cursor,
  });
  // And a cursor from the plain list names no list this read holds: it is answered whole.
  assert.equal((await o.read(
    `${landingPath}&since=${encodeURIComponent(plainCursor.cursor)}`) as Delta).full, true);
});
