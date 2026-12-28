/**
 * What `GET /sessions/listing` costs the apiserver's main thread (docs/session-list-scale-design.md §3.4): one
 * workspace with about 1,300 Open sessions and one with about 3,000, eight folders and six coordinated projects each,
 * read over HTTP by a worker thread, so nothing of the client is counted, in a process of its own, so nothing of the
 * test runner's async hooks is. Run by hand; CI's roster takes *.pg.spec only:
 *
 *   RUN_PG_SPEC_COMPILE=specs bash scripts/run-pg-spec.sh src/apiserver/src/sessions/session-listing-cpu.pg.e2e.ts
 *
 * Three rounds are measured, each after a write that moves the Open list's version: `list` (the workspace list),
 * `folder` (one folder) and `hint` (the list and its eight folders arriving together). `hint` is the most a change
 * hint makes one web tab ask for, not the usual: a tab sends four of these reads at a time and reads the folders open
 * in place at most every ten seconds (src/web/src/lib/useControlPlane.tsx), so most hints cost it the `list` round.
 * It prints, per round, the median main-thread CPU and wall time, the statements sent, and a digest of every body:
 * the seed is deterministic, so two builds that answer the same print the same digests. `parts` is what the readers a
 * build calls cost when each runs alone. With LISTING_CPU_PROFILE_DIR it also takes a CPU profile of the list and
 * hint rounds, writes it there and prints where its self time went.
 *
 * Then `LISTING_ALONE`: reads that share a build with none, on a workspace with folders and no project, while other
 * workspaces of the account hold 0, 5 and 60 open projects whose work is settled (LISTING_CPU_SETTLED): what a
 * folder's own page asks for, a further page, the same folder in Completed, and the list. LISTING_CPU_SETTLED_HERE
 * puts those projects in the listed workspace instead and measures the list; set LISTING_CPU_SIZES and
 * LISTING_CPU_SETTLED empty to run only that scenario. LISTING_CPU_OUTSIDE_EVIDENCE seeds that many evidence tasks
 * with large JSON payloads in the other workspace, to measure what a long scoped decision read leaves unread.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import inspector from 'node:inspector/promises';
import path from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';

import { Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Prisma, PrismaClient } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { readOwnerDecisionSignals } from '../projects/owner-decision-signal';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionTagsService } from '../session-tags/session-tags.service';
import { fixtureFacts, type SessionFixture } from '../test-support/session-word';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;
const SIZES = (process.env.LISTING_CPU_SIZES ?? '1300,3000').split(',').filter(Boolean).map(Number);
const ROUNDS = Number(process.env.LISTING_CPU_ROUNDS ?? 12);
const SETTLED = (process.env.LISTING_CPU_SETTLED ?? '0,5,60').split(',').filter(Boolean).map(Number);
const SETTLED_HERE = (process.env.LISTING_CPU_SETTLED_HERE ?? '').split(',').filter(Boolean).map(Number);
const OUTSIDE_EVIDENCE = Number(process.env.LISTING_CPU_OUTSIDE_EVIDENCE ?? 0);
const PROFILE_DIR = process.env.LISTING_CPU_PROFILE_DIR;
const PROFILE_ROUNDS = 6;
const FOLDERS = 8;
const PROJECTS = 6;
const MEMBERS = 12;

/** The same id for the same label in every run, so the bodies of two runs compare. */
const idOf = (label: string) => {
  const h = createHash('sha256').update(label).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-7${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const tenths = (ms: number) => Math.round(ms * 10) / 10;

/** The HTTP client, on a thread of its own: every url of a message at once, answered with each body's digest. */
const CLIENT = `
const { parentPort } = require('node:worker_threads');
const http = require('node:http');
const { createHash } = require('node:crypto');
const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });
const get = ({ url, bearer }) => new Promise((resolve, reject) => {
  http.get(url, { agent, headers: { authorization: 'Bearer ' + bearer } }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const body = Buffer.concat(chunks);
      resolve({ status: res.statusCode, bytes: body.length, digest: createHash('sha256').update(body).digest('hex').slice(0, 16),
        next: res.statusCode === 200 ? JSON.parse(body.toString()).next : body.toString().slice(0, 400) });
    });
    res.on('error', reject);
  }).on('error', reject);
});
parentPort.on('message', async (reads) => parentPort.postMessage(await Promise.all(reads.map(get))));
`;
interface Answer { status: number; bytes: number; digest: string; next: string | null }

/** A project of its own function: the census of what writes a project's status reads one function at a time. */
async function seedProject(db: PrismaClient, data: { id: string; ownerId: string; title: string }) {
  await db.project.create({ data });
}

/** An account with a runner and two workspaces, and `session`, which adds a row to `rows` ten minutes after the last. */
async function seedAccount(db: PrismaClient, tag: string, size: number) {
  const ownerId = idOf(`${tag} owner`);
  const at = new Date('2026-12-01T00:00:00.000Z');
  await db.user.create({ data: { id: ownerId, email: `${tag}@listing.invalid`, name: tag, passwordHash: 'x' } });
  const runnerId = idOf(`${tag} runner`);
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: tag, tokenHash: tag, status: 'ONLINE', capabilities: [], capabilitiesReportedAt: at,
      maxConcurrent: 64, lastHeartbeatAt: new Date('2027-12-01T00:00:00.000Z'),
    },
  });
  const workspaceId = idOf(`${tag} workspace`);
  const other = idOf(`${tag} other`);
  for (const [id, name] of [[workspaceId, 'here'], [other, 'other']]) {
    await db.workspace.create({ data: { id, ownerId, runnerId, name: `${tag} ${name}`, enabled: true } });
  }
  const t0 = at.getTime() - size * 600_000;
  const rows: Prisma.SessionCreateManyInput[] = [];
  const session = ({ status = 'AWAITING_INPUT', ...extra }: Partial<Prisma.SessionCreateManyInput> & Pick<SessionFixture, 'status'> = {}) => {
    const i = rows.length;
    const placed = new Date(t0 + i * 600_000);
    const row = fixtureFacts<Prisma.SessionCreateManyInput & Pick<SessionFixture, 'status'>>({
      id: idOf(`${tag} session ${i}`), ownerId, creatorId: ownerId, title: `Listing session ${i}, a title of ordinary length`,
      prompt: 'p', dispatchOrigin: 'USER', workspaceId, status, assignedRunnerId: runnerId,
      createdAt: placed, listedAt: placed, lastTurnAt: placed, updatedAt: placed, startedAt: placed,
      lastAssistantText: 'Recap: '.padEnd(400, 'x'), lastUserText: 'Please '.padEnd(200, 'y'),
      // Every row names the same columns: one a createMany row leaves out is written NULL, not its default.
      folderId: null, pinnedAt: null, taskId: null, runningBgJobs: [], runningBgShells: [], runningBgJobActivity: {},
      ...extra,
    });
    rows.push(row);
    return row.id!;
  };
  const folders = Array.from({ length: FOLDERS }, (_, i) => idOf(`${tag} folder ${i}`));
  await db.sessionFolder.createMany({ data: folders.map((id, i) => ({ id, ownerId, workspaceId, name: `Folder ${i + 1}` })) });
  return { at, ownerId, bearer: `bearer-${ownerId}`, workspaceId, other, folders, rows, session };
}

async function seed(db: PrismaClient, size: number) {
  const tag = `listing-cpu-${size}`;
  const { at, ownerId, bearer, workspaceId, other, folders, rows, session } = await seedAccount(db, tag, size);
  // Six projects whose coordinators run here (two of them filed in a folder), each with task runs of its own.
  const coordinated: Array<{ id: string; coordinatorSessionId: string }> = [];
  for (let p = 0; p < PROJECTS; p += 1) {
    const projectId = idOf(`${tag} project ${p}`);
    await seedProject(db, { id: projectId, ownerId, title: `Listing project ${p}` });
    coordinated.push({ id: projectId, coordinatorSessionId: session({ folderId: p < 2 ? folders[p] : null, pinnedAt: p === 0 ? at : null }) });
    const tasks = Array.from({ length: MEMBERS }, (_, m) => ({
      id: idOf(`${tag} task ${p} ${m}`), ownerId, creatorType: 'USER' as const, creatorId: ownerId, title: `listing task ${p} ${m}`,
      projectId, completionCriterion: 'OWNER_CONFIRMED' as const, creatorSessionId: null as string | null,
    }));
    await db.task.createMany({ data: tasks });
    tasks.forEach((task, m) => session({ taskId: task.id, ...(m === 0 ? { status: 'RUNNING' as const } : {}) }));
  }
  while (rows.length < size) {
    const i = rows.length;
    session({
      folderId: i % 5 < 2 ? folders[i % FOLDERS] : null,
      pinnedAt: i % 211 === 0 ? at : null,
      ...(i % 151 === 0 ? { status: 'RUNNING' as const } : {}),
      ...(i % 307 === 0 ? { runningBgJobs: ['bgj_listing'], runningBgShells: ['bgj_listing'] } : {}),
    });
  }
  for (let i = 0; i < 200; i += 1) session({ workspaceId: other });
  const outsideDispatcher = OUTSIDE_EVIDENCE > 0 ? session({ workspaceId: other }) : null;
  const outsideRun = OUTSIDE_EVIDENCE > 0 ? session({ workspaceId: other }) : null;
  await db.session.createMany({ data: rows });
  for (const { id, coordinatorSessionId } of coordinated) {
    await db.$executeRaw`UPDATE project SET coordinator_session_id = ${coordinatorSessionId}::uuid WHERE id = ${id}::uuid`;
  }
  // Two questions waiting on the owner in ordinary sessions, one of them filed in a folder.
  const plain = rows.slice(PROJECTS * (MEMBERS + 1), size);
  const asking = [plain.find((r) => r.folderId)!, plain.find((r) => !r.folderId)!];
  await db.ownerRequest.createMany({
    data: asking.map((r, i) => ({
      id: idOf(`${tag} request ${i}`), ownerId, askedBySessionId: r.id!, kind: 'DECISION', title: 'Which one?', why: 'It decides the next step.',
      options: [{ label: 'A' }, { label: 'B' }], createdAt: at,
    })),
  });
  if (outsideDispatcher && outsideRun) {
    const digest = (label: string) => createHash('sha256').update(label).digest('hex');
    await db.task.createMany({
      data: Array.from({ length: OUTSIDE_EVIDENCE }, (_, i) => ({
        id: idOf(`${tag} outside evidence task ${i}`), ownerId, creatorType: 'USER' as const, creatorId: ownerId,
        title: `Outside evidence ${i}`, creatorSessionId: outsideDispatcher, completionCriterion: 'EVIDENCE_JUDGMENT' as const,
        status: 'IN_PROGRESS' as const, acceptanceCriteria: 'The work holds.',
      })),
    });
    await db.taskCompletionEvidence.createMany({
      data: Array.from({ length: OUTSIDE_EVIDENCE }, (_, i) => ({
        id: idOf(`${tag} outside evidence revision ${i}`), taskId: idOf(`${tag} outside evidence task ${i}`), ownerId,
        actorType: 'AGENT' as const, actorId: outsideRun, sourceSessionId: outsideRun,
        criterionRevision: digest(`${tag} criterion`), criterion: { text: 'The work holds.' },
        evidence: { claim: 'Outside evidence '.padEnd(4_000, 'x'), gaps: [], checks: [] },
        translation: { lang: 'zh-Hans', claim: 'Outside evidence translation '.padEnd(4_000, 'x') },
        evidenceDigest: digest(`${tag} evidence ${i}`), revision: 1,
      })),
    });
  }
  return { size, ownerId, bearer, workspaceId, folders, nudge: rows[rows.length - 1].id! };
}

/** An account whose first workspace has folders and no project, half of its 600 sessions completed, in every folder too. */
async function seedAlone(db: PrismaClient) {
  const tag = 'listing-alone';
  const { at, ownerId, bearer, workspaceId, other, folders, rows, session } = await seedAccount(db, tag, 700);
  for (let i = 0; i < 600; i += 1) {
    session({
      folderId: i % 5 < 2 ? folders[i % FOLDERS] : null,
      ...(Math.floor(i / FOLDERS) % 2 ? { status: 'SUCCEEDED' as const, finishedAt: at, completedAt: at } : {}),
    });
  }
  const coordinators = Array.from({ length: SETTLED.length ? Math.max(...SETTLED) : 0 }, () => session({ workspaceId: other }));
  const coordinatorsHere = Array.from({ length: SETTLED_HERE.length ? Math.max(...SETTLED_HERE) : 0 }, () => session({}));
  await db.session.createMany({ data: rows });
  let settled = 0;
  /** Open projects of the other workspace whose one task is settled, which their coordinators were told, up to `n`. */
  const settle = async (n: number) => {
    for (; settled < n; settled += 1) {
      const id = idOf(`${tag} project ${settled}`);
      const coordinator = coordinators[settled];
      const clientTurnId = idOf(`${tag} turn ${settled}`);
      await seedProject(db, { id, ownerId, title: `Settled project ${settled}` });
      await db.$executeRaw`UPDATE project SET coordinator_session_id = ${coordinator}::uuid WHERE id = ${id}::uuid`;
      await db.task.createMany({
        data: [{
          id: idOf(`${tag} task ${settled}`), ownerId, creatorType: 'USER', creatorId: ownerId, title: 'settled', projectId: id,
          completionCriterion: 'OWNER_CONFIRMED', status: 'CANCELLED',
        }],
      });
      await db.conversationTurn.createMany({
        data: [{ sessionId: coordinator, seq: 1, clientTurnId, kind: 'message', deliveredAt: at, answeredAt: at }],
      });
      await db.$executeRaw`
        INSERT INTO project_coordinator_wake (id, project_id, event, subject_type, subject_id, subject_version, idempotency_key, status, session_id, delivery)
        VALUES (${idOf(`${tag} wake ${settled}`)}::uuid, ${id}::uuid, 'PROJECT_TASKS_SETTLED', 'PROJECT', ${id}, '1', ${`settled ${id}`}, 'DELIVERED',
          ${coordinator}::uuid, ${JSON.stringify({ clientTurnId })}::jsonb)`;
    }
  };
  let settledHere = 0;
  const settleHere = async (n: number) => {
    for (; settledHere < n; settledHere += 1) {
      const id = idOf(`${tag} here project ${settledHere}`);
      const coordinator = coordinatorsHere[settledHere];
      const clientTurnId = idOf(`${tag} here turn ${settledHere}`);
      await seedProject(db, { id, ownerId, title: `Settled here project ${settledHere}` });
      await db.$executeRaw`UPDATE project SET coordinator_session_id = ${coordinator}::uuid WHERE id = ${id}::uuid`;
      await db.task.createMany({
        data: [{
          id: idOf(`${tag} here task ${settledHere}`), ownerId, creatorType: 'USER', creatorId: ownerId, title: 'settled here', projectId: id,
          completionCriterion: 'OWNER_CONFIRMED', status: 'CANCELLED',
        }],
      });
      await db.conversationTurn.createMany({
        data: [{ sessionId: coordinator, seq: 1, clientTurnId, kind: 'message', deliveredAt: at, answeredAt: at }],
      });
      await db.$executeRaw`
        INSERT INTO project_coordinator_wake (id, project_id, event, subject_type, subject_id, subject_version, idempotency_key, status, session_id, delivery)
        VALUES (${idOf(`${tag} here wake ${settledHere}`)}::uuid, ${id}::uuid, 'PROJECT_TASKS_SETTLED', 'PROJECT', ${id}, '1', ${`settled ${id}`}, 'DELIVERED',
          ${coordinator}::uuid, ${JSON.stringify({ clientTurnId })}::jsonb)`;
    }
  };
  return { bearer, workspaceId, folders, settle, settleHere, nudge: rows[0].id! };
}

/** Where a profile's self time went: by the code it ran in, and the functions that took most. */
function profileSummary(profile: inspector.Profiler.Profile) {
  const at = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map(profile.nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id] as const)));
  const areas = new Map<string, number>();
  const functions = new Map<string, number>();
  const inclusive = new Map<string, number>();
  let total = 0;
  const areaOf = (name: string, url: string) =>
    name === '(garbage collector)' ? 'garbage collection'
      : url.includes('/@prisma/') || url.startsWith('wasm:') ? 'Prisma'
        : /node_modules\/pg/.test(url) || url.includes('/postgres-') ? 'pg driver'
          : url.includes('/build/') || url.includes('/src/shared/') ? 'Orbit'
            : url.includes('node_modules') ? 'other packages' : 'Node and V8';
  profile.samples!.forEach((id, i) => {
    const us = profile.timeDeltas![i];
    const { functionName, url, lineNumber } = at.get(id)!.callFrame;
    // Idle, or the profiler's own start and stop.
    if (functionName === '(idle)' || url === 'node:inspector') return;
    total += us;
    const area = areaOf(functionName, url);
    areas.set(area, (areas.get(area) ?? 0) + us);
    const place = (frame: { functionName: string; url: string; lineNumber: number }) =>
      `${frame.functionName || '(anonymous)'} ${frame.url.split('/').slice(-2).join('/')}:${frame.lineNumber + 1}`;
    functions.set(place({ functionName, url, lineNumber }), (functions.get(place({ functionName, url, lineNumber })) ?? 0) + us);
    // Once per sample for each Orbit function on its stack.
    const seen = new Set<string>();
    for (let n: number | undefined = id; n !== undefined; n = parent.get(n)) {
      const frame = at.get(n)!.callFrame;
      if (frame.url.includes('/build/')) seen.add(place(frame));
    }
    for (const name of seen) inclusive.set(name, (inclusive.get(name) ?? 0) + us);
  });
  const top = (map: Map<string, number>, n: number) => Object.fromEntries(
    [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, us]) => [name, `${tenths(us / 1000)} ms, ${Math.round((us / total) * 100)}%`]));
  return { busyMs: tenths(total / 1000), areas: top(areas, 10), self: top(functions, 25), orbitInclusive: top(inclusive, 20) };
}

async function measure() {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new RealtimeService(prisma, { scheduleBadgeSync: () => undefined } as never);

  const service = new SessionsService(prisma, {} as never, realtime);

  @Module({
    controllers: [SessionsController],
    providers: [
      { provide: SessionsService, useValue: service },
      { provide: PrismaService, useValue: db },
      ...[RealtimeService, SessionTagsService, MergeReceiptService, AutoRetryService].map((provide) => ({ provide, useValue: {} })),
      JwtAuthGuard,
      Reflector,
      {
        provide: JwtService,
        useValue: { verifyAsync: async (token: string) => ({ sub: token.slice('bearer-'.length), email: 'owner@listing.invalid' }) },
      },
    ],
  })
  class ListingCpuModule {}
  const app = await NestFactory.create(ListingCpuModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  app.useGlobalInterceptors(new PublicIdInterceptor());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const client = new Worker(CLIENT, { eval: true });
  const ask = (reads: Array<{ url: string; bearer: string }>) => new Promise<Answer[]>((resolve, reject) => {
    client.once('message', resolve);
    client.once('error', reject);
    client.postMessage(reads);
  });

  try {
    const accounts = [];
    for (const size of SIZES) accounts.push(await seed(db, size));
    await sql.query('ANALYZE');
    for (const a of accounts) {
      const url = (query: string) => ({
        url: `${base}/api/sessions/listing?workspaceId=${uuidToBase62(a.workspaceId)}&view=open${query}`, bearer: a.bearer,
      });
      const folderReads = a.folders.map((id) => url(`&folderId=${uuidToBase62(id)}`));
      const rounds = { list: [url('')], folder: [folderReads[0]], hint: [url(''), ...folderReads] };
      type Round = keyof typeof rounds;
      let n = 0;
      const run = async (round: Round) => {
        n += 1;
        await sql.query('UPDATE session SET title = $2 WHERE id = $1', [a.nudge, `nudge ${n}`]);
        const wall = performance.now();
        const cpu = process.threadCpuUsage();
        const answers = await ask(rounds[round]);
        const used = process.threadCpuUsage(cpu);
        const ms = performance.now() - wall;
        for (const answer of answers) assert.equal(answer.status, 200, String(answer.next));
        return { cpuMs: (used.user + used.system) / 1000, ms, answers };
      };
      const names = Object.keys(rounds) as Round[];
      // Warm: the JIT, the connections and their plans.
      for (let i = 0; i < 4; i += 1) for (const name of names) await run(name);
      const measured: Record<Round, { cpuMs: number[]; ms: number[] }> = {
        list: { cpuMs: [], ms: [] }, folder: { cpuMs: [], ms: [] }, hint: { cpuMs: [], ms: [] },
      };
      let last: Answer[] = [];
      for (let i = 0; i < ROUNDS; i += 1) {
        for (const name of names) {
          const { cpuMs, ms, answers } = await run(name);
          measured[name].cpuMs.push(cpuMs);
          measured[name].ms.push(ms);
          if (name === 'hint') last = answers;
        }
      }
      // The statements each round sends, counted apart from the timing.
      const statements: Partial<Record<Round, number>> = {};
      const query = Client.prototype.query;
      let sent = 0;
      Client.prototype.query = function counted(this: Client, ...args: unknown[]) {
        sent += 1;
        return (query as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof Client.prototype.query;
      for (const name of names) {
        sent = 0;
        await run(name);
        // Less the write that moved the version.
        statements[name] = sent - 1;
      }
      // The readers a build calls, each alone.
      const ids = (await sql.query('SELECT id FROM session WHERE workspace_id = $1 ORDER BY listed_at DESC', [a.workspaceId])).rows
        .map((row: { id: string }) => row.id);
      const first = await service.sessionListing(a.ownerId, {
        workspaceId: a.workspaceId, view: 'open', folderId: null, limit: 40, after: null,
      });
      const shown = first.entries.flatMap((entry) => entry.kind === 'session' ? [entry.session.id] : entry.coordinator ? [entry.coordinator.id] : []);
      const readers: Record<string, () => Promise<unknown>> = {
        'version for the ETag': () => service.openListVersion(a.ownerId),
        'owner decisions of every session in scope': () => readOwnerDecisionSignals(db, a.ownerId, { sessionIds: ids }),
        'owner decisions of the account': () => readOwnerDecisionSignals(db, a.ownerId),
        // The rows the first page really shows, project coordinators among them.
        'owner decisions of the first page': () => readOwnerDecisionSignals(db, a.ownerId, { sessionIds: shown }),
        'rows of a page, its owner decisions included': () => service.listRowsByIds(a.ownerId, ids.slice(0, 40)),
      };
      const parts: Record<string, { cpuMs: number; statements: number }> = {};
      for (const [name, read] of Object.entries(readers)) {
        const costs: number[] = [];
        for (let i = 0; i < ROUNDS; i += 1) {
          sent = 0;
          const cpu = process.threadCpuUsage();
          await read();
          const used = process.threadCpuUsage(cpu);
          costs.push((used.user + used.system) / 1000);
        }
        parts[name] = { cpuMs: tenths(median(costs)), statements: sent };
      }
      Client.prototype.query = query;
      // Every page the first one leads to, a bigger page and the other views: one digest for all of them.
      const pages: Answer[] = [];
      let after: string | null = null;
      do {
        const [page]: Answer[] = await ask([url(after ? `&after=${after}` : '')]);
        assert.equal(page.status, 200, String(page.next));
        pages.push(page);
        after = page.next;
      } while (after && pages.length < 5);
      pages.push(...await ask([url('&limit=200'), ...['completed', 'all'].map((view) => ({ ...url(''), url: url('').url.replace('view=open', `view=${view}`) }))]));
      const digest = (answers: Answer[]) => createHash('sha256').update(answers.map((answer) => answer.digest).join()).digest('hex').slice(0, 16);
      console.log(`LISTING_CPU ${JSON.stringify({
        openSessions: a.size,
        outsideEvidenceTasks: OUTSIDE_EVIDENCE,
        rounds: ROUNDS,
        ...Object.fromEntries(names.map((name) => [name, {
          cpuMs: tenths(median(measured[name].cpuMs)), minCpuMs: tenths(Math.min(...measured[name].cpuMs)),
          maxCpuMs: tenths(Math.max(...measured[name].cpuMs)), wallMs: Math.round(median(measured[name].ms)), statements: statements[name],
        }])),
        parts,
        bodies: { list: last[0].digest, listBytes: last[0].bytes, folders: digest(last.slice(1)), pagesAndViews: digest(pages) },
      })}`);
      if (PROFILE_DIR) {
        mkdirSync(PROFILE_DIR, { recursive: true });
        const profiler = new inspector.Session();
        profiler.connect();
        await profiler.post('Profiler.enable');
        await profiler.post('Profiler.setSamplingInterval', { interval: 200 });
        for (const name of ['list', 'hint'] as const) {
          await profiler.post('Profiler.start');
          for (let i = 0; i < PROFILE_ROUNDS; i += 1) await run(name);
          const { profile } = await profiler.post('Profiler.stop');
          writeFileSync(path.join(PROFILE_DIR, `listing-${a.size}-${name}.cpuprofile`), JSON.stringify(profile));
          console.log(`LISTING_PROFILE ${a.size} ${name} x${PROFILE_ROUNDS} ${JSON.stringify(profileSummary(profile), null, 1)}`);
        }
        profiler.disconnect();
      }
    }
    const alone = await seedAlone(db);
    const listing = (query: string) => ({
      url: `${base}/api/sessions/listing?workspaceId=${uuidToBase62(alone.workspaceId)}&${query}`, bearer: alone.bearer,
    });
    const folder = `&folderId=${uuidToBase62(alone.folders[0])}`;
    const [{ next }] = await ask([listing('view=open')]);
    const reads = {
      folder: listing(`view=open${folder}`), furtherPage: listing(`view=open&after=${next}`),
      completedFolder: listing(`view=completed${folder}`), list: listing('view=open'),
    };
    for (const settled of SETTLED) {
      await alone.settle(settled);
      await sql.query('ANALYZE');
      const costs = Object.fromEntries(Object.keys(reads).map((name) => [name, { cpuMs: [] as number[], statements: 0, body: '' }]));
      const query = Client.prototype.query;
      let sent = 0;
      Client.prototype.query = function counted(this: Client, ...args: unknown[]) {
        sent += 1;
        return (query as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof Client.prototype.query;
      for (let i = 0; i < ROUNDS + 4; i += 1) {
        for (const [name, read] of Object.entries(reads)) {
          await sql.query('UPDATE session SET title = $2 WHERE id = $1', [alone.nudge, `nudge ${settled} ${i} ${name}`]);
          sent = 0;
          const cpu = process.threadCpuUsage();
          const [answer] = await ask([read]);
          const used = process.threadCpuUsage(cpu);
          assert.equal(answer.status, 200, String(answer.next));
          assert.ok(answer.bytes > 1_000, `${name} lists something`);
          // The first four rounds warm it.
          if (i >= 4) costs[name].cpuMs.push((used.user + used.system) / 1000);
          Object.assign(costs[name], { statements: sent, body: answer.digest });
        }
      }
      Client.prototype.query = query;
      console.log(`LISTING_ALONE ${JSON.stringify({
        settledElsewhere: settled,
        ...Object.fromEntries(Object.entries(costs).map(([name, cost]) => [name, { ...cost, cpuMs: tenths(median(cost.cpuMs)) }])),
      })}`);
    }
    for (const settled of SETTLED_HERE) {
      await alone.settleHere(settled);
      await sql.query('ANALYZE');
      const costs: number[] = [];
      let statements = 0;
      let body = '';
      const query = Client.prototype.query;
      let sent = 0;
      Client.prototype.query = function counted(this: Client, ...args: unknown[]) {
        sent += 1;
        return (query as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof Client.prototype.query;
      for (let i = 0; i < ROUNDS + 4; i += 1) {
        await sql.query('UPDATE session SET title = $2 WHERE id = $1', [alone.nudge, `nudge here ${settled} ${i}`]);
        sent = 0;
        const cpu = process.threadCpuUsage();
        const [answer] = await ask([listing('view=open')]);
        const used = process.threadCpuUsage(cpu);
        assert.equal(answer.status, 200, String(answer.next));
        if (i >= 4) costs.push((used.user + used.system) / 1000);
        statements = sent;
        body = answer.digest;
      }
      Client.prototype.query = query;
      console.log(`LISTING_SETTLED_HERE ${JSON.stringify({ settledHere: settled, cpuMs: tenths(median(costs)), statements, body })}`);
    }
  } finally {
    await client.terminate();
    await app.close();
    await db.$disconnect();
    await sql.end();
  }
}

// The test runs this file again as a plain node process, and that one measures.
if (process.env.LISTING_CPU_CHILD) {
  measure().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
} else {
  test('main-thread CPU of GET /sessions/listing', { skip: !URL, timeout: 1_200_000 }, () => {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const child = spawnSync(process.execPath, [__filename], {
      env: { ...env, LISTING_CPU_CHILD: '1' }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    console.log(child.stdout);
    assert.equal(child.status, 0, child.stderr);
  });
}
