import { receiveOpenItem } from '../test-support/open-item-delivery';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { mock, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  CreatorType,
  Prisma,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import type { IntegrationCheckResult } from '@orbit/shared';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { ProjectOpenItemEscalationService } from './open-item-escalation.service';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { criterionKeyOf } from './project-acceptance';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { configureProjectIntegration } from './project-integration-line';
import { readProjectListAttention } from './project-list-attention';
import { readProjectFinish } from './project-looks-finished';
import { openItemOwed } from './project-open-item';
import { ProjectOpenItemService } from './project-open-item.service';
import { automaticLandingRefusal } from './project-promotion.service';
import { ProjectsService } from './projects.service';

/**
 * An open item is in front of somebody only while it is still owed (`openItemOwed`), and the
 * escalation tick closes the ones that are not (`ProjectOpenItemEscalationService.reconcile`).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/open-item-owed.pg.spec.ts
 *
 * WHY. An item is closed by the transaction that moves what it is about, one edge per fact, and a
 * door that misses its edge leaves a zombie: on 2026-10-02 an INTEGRATION_CHECK_FAILED about a
 * candidate that had since been superseded stayed open, was escalated to the owner, and kept M-T11
 * refusing every automatic merge of its project. `closePromotionItems` closed that edge. This file
 * is about the next one somebody misses: every reader leaves out an item nobody owes, and the tick
 * closes it.
 *
 * THE ZOMBIES ARE MADE BY HAND, ON PURPOSE. Each is an item row written open beside a fact that
 * should have closed it — a candidate superseded or cancelled, a merge card whose candidate is not
 * READY, a task cancelled or replaced, a failure whose task moved on — which is exactly what a
 * missed edge leaves, and something no door does on purpose. Beside each one is the item that IS
 * still owed, so a reader that counted nothing at all, or a backstop that closed everything, fails
 * on the control:
 *
 *  (1) the backstop closes the zombies — the one already escalated to the owner too — with the
 *      ending the edge would have written and a `backstop:` note, warns once per item, recounts the
 *      owner's badge, writes no turn, session, wake or delivery, and finds nothing the second time;
 *      it leaves a truly BLOCKED candidate's failure, a READY candidate's card, a live task's
 *      conflict, a still-failed task's failure and a landed task's conflict open (the last one
 *      reported); and `scripts/project-liveness-audit.sql`'s count of them goes from six to none;
 *  (2) the sweep neither escalates a zombie nor announces it, and the tick closes it;
 *  (3) the open-items read, the session row's owner items and count, the workspace's needs-you,
 *      the APNs badge and the owner-item push, the Needs-you signals and the project list's
 *      attention all leave the zombies out — and all of them count the owed item beside it;
 *  (4) M-T11 does not hold an automatic landing back on a zombie, and does on the owed item;
 *  (5) a project that looks finished still does with a zombie open, and not with an owed item;
 *  (6) the endings a task's own facts decide: a failure whose task is done, cancelled, replaced or
 *      being attempted again — by a new session, or by the failed session itself having been
 *      resumed after the item opened — and a delivery review whose task left DONE, was replaced or
 *      cancelled, each closed by the backstop with the resolution `resolveByFact` writes for that
 *      same fact — asserted against the edge, on an item of the same shape — and neither closing
 *      the ones that are still owed, including a failure whose own turn is still running;
 *  (7) a landing candidate's failure once newer candidates carry every one of its tasks: the project
 *      list counts from the newest failure, and the backstop closes the old one. A task no newer
 *      candidate carries, a newer candidate that was cancelled or replaced, one for another branch,
 *      and a fix already under way each keep it owed.
 *
 * Not destructive: every case owns freshly generated ids and asserts over its own project. The
 * backstop is database-wide, so what each case reads of it is narrowed to its own project.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const HOUR = 3_600_000;
const sha = (nibble: string) => nibble.repeat(40);

const GREEN_CHECK: IntegrationCheckResult = {
  name: 'MERGE_CHECK',
  command: 'npm test',
  expectedExitCode: 0,
  exitCode: 0,
  timedOut: false,
  durationMs: 1_200,
  outputTail: 'ok\n',
};

let safety: Promise<void> | undefined;
function verifyDisposableDatabase(): Promise<void> {
  if (safety) return safety;
  safety = (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const client = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
    await client.connect();
    try {
      await verifyCoordinatorPgIdentity(client);
    } finally {
      await client.end();
    }
  })();
  return safety;
}

interface Stack {
  db: PrismaClient;
  prisma: PrismaService;
  sessions: SessionsService;
  tasks: TasksService;
  openItems: ProjectOpenItemService;
  projects: ProjectsService;
  acceptance: ProjectAcceptanceService;
  receipts: MergeReceiptService;
}

/** The services the readers live in, over one client. No completion-input router: nothing here is
 *  about which facts a write delivers, only about what reads count. */
async function connect(): Promise<Stack> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const acceptance = new ProjectAcceptanceService(prisma);
  return {
    db,
    prisma,
    sessions,
    tasks: new TasksService(prisma, sessions, realtime),
    openItems: new ProjectOpenItemService(prisma, sessions),
    projects: new ProjectsService(prisma, acceptance, sessions),
    acceptance,
    receipts: new MergeReceiptService(prisma),
  };
}

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
  codebaseId: string;
  integrationRef: string;
  upstreamRef: string;
}

/**
 * One owner, one project integrating on a branch of its own, and the parked conversation it is
 * coordinated from — the binding chosen at the owner's settings door, so the candidates below stand
 * on the codebase a real project has.
 */
async function world(stack: Stack, label: string): Promise<World> {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: {
      id: ownerId, email: `${label}-${ownerId}@open-item-owed.invalid`, name: label, passwordHash: 'x',
    },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `${label}-workspace`,
      enabled: true,
      repoUrl: `https://git.invalid/orbit/${label}.git`,
      workDir: `/srv/${label}`,
    },
  });
  await db.session.create({
    data: {
      id: coordinatorSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: `coordinator: ${label}`,
      prompt: `coordinator: ${label}`,
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      titleManagedByProject: true,
      numTurns: 1,
      startedAt: new Date(),
      runtimeSessionId: `runtime-${coordinatorSessionId}`,
    },
  });
  await db.conversationTurn.create({
    data: {
      sessionId: coordinatorSessionId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
      kind: 'message',
      content: `coordinator: ${label}`,
      status: 'ANSWERED',
    },
  });
  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: `${label} project`,
      goal: 'only what somebody still owes is in front of anybody',
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  await db.$transaction((tx) => configureProjectIntegration(tx, {
    ownerId,
    projectId,
    settings: { line: 'PROJECT_BRANCH' },
  }));
  const codebase = await db.projectCodebase.findFirstOrThrow({
    where: { projectId, slot: 'primary' },
    select: { id: true, integrationRef: true, upstreamRef: true },
  });
  return {
    ownerId, runnerId, workspaceId, projectId, coordinatorSessionId,
    codebaseId: codebase.id, integrationRef: codebase.integrationRef, upstreamRef: codebase.upstreamRef,
  };
}

/** A promotion candidate in `state`, on a source of its own unless `over` names one — one live
 *  candidate per source (0286), and the cases below hold several. */
async function candidate(
  stack: Stack,
  w: World,
  state: string,
  over: Record<string, unknown> = {},
): Promise<string> {
  const id = randomUUID();
  await stack.db.projectPromotion.create({
    data: {
      id,
      projectId: w.projectId,
      ownerId: w.ownerId,
      codebaseId: w.codebaseId,
      sourceKind: 'PROJECT_BRANCH',
      sourceRef: `refs/heads/fixture/${id}`,
      sourceSha: sha('1'),
      upstreamRef: w.upstreamRef,
      state,
      ...over,
    } as never,
  });
  return id;
}

/** A task of the project in `status`, written as a row: the cases need where it stands, not how. */
async function task(stack: Stack, w: World, status: TaskStatus, title: string): Promise<string> {
  const id = randomUUID();
  await stack.db.task.create({
    data: {
      id,
      ownerId: w.ownerId,
      projectId: w.projectId,
      title,
      creatorType: CreatorType.USER,
      creatorId: w.ownerId,
      assigneeId: w.workspaceId,
      status,
      completionCriterion: 'EVIDENCE_JUDGMENT',
    },
  });
  return id;
}

/** A run of that task, as the runner left it: a worktree on `branch`. */
async function workSession(stack: Stack, w: World, taskId: string, branch: string): Promise<string> {
  const id = randomUUID();
  await stack.db.session.create({
    data: {
      id,
      ownerId: w.ownerId,
      creatorId: w.ownerId,
      taskId,
      workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId,
      title: `ran ${branch}`,
      prompt: 'do the work',
      provider: 'claude',
      turnState: null, finishedAt: new Date(), 
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
      startedAt: new Date(),
      branch,
      isolationStatus: 'worktree',
      baseSha: sha('b'),
    },
  });
  return id;
}

let keys = 0;
/**
 * One OPEN item, the coordinator's unless `over` says otherwise, with the columns a door writes.
 * `over` says what it is about — `promotionId` or `taskId` — and, for the owner's, why it is theirs.
 */
async function openItem(
  stack: Stack,
  w: World,
  over: Record<string, unknown> & { kind: string },
): Promise<string> {
  keys += 1;
  const now = new Date();
  const row = await stack.db.projectOpenItem.create({
    data: {
      projectId: w.projectId,
      ownerId: w.ownerId,
      state: 'OPEN',
      assignee: 'COORDINATOR',
      assigneeReason: 'DEFAULT',
      dedupeKey: `open-item-owed:${keys}`,
      title: `${over.kind} (fixture ${keys})`,
      payload: {},
      waitingSince: now,
      assignedAt: now,
      escalateAt: new Date(now.getTime() + 2 * HOUR),
      ...over,
    } as never,
    select: { id: true },
  });
  return row.id;
}

interface ItemRow {
  state: string;
  resolution: string | null;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  resolutionNote: string | null;
  assignee: string;
  assigneeReason: string;
  escalatedAt: Date | null;
}

function reread(stack: Stack, id: string): Promise<ItemRow> {
  return stack.db.projectOpenItem.findUniqueOrThrow({
    where: { id },
    select: {
      state: true, resolution: true, resolvedBy: true, resolvedAt: true, resolutionNote: true,
      assignee: true, assigneeReason: true, escalatedAt: true,
    },
  });
}

/** What an agent would have been made to do. All of it, database-wide. */
async function agentWork(db: PrismaClient): Promise<Record<string, number>> {
  const [row] = await db.$queryRaw<Array<Record<string, bigint>>>(Prisma.sql`
    SELECT (SELECT count(*) FROM "conversation_turn") AS "turns",
           (SELECT count(*) FROM "session") AS "sessions",
           (SELECT count(*) FROM "project_coordinator_wake") AS "wakes",
           (SELECT count(*) FROM "project_open_item_delivery") AS "deliveries"`);
  return Object.fromEntries(Object.entries(row!).map(([key, value]) => [key, Number(value)]));
}

/** Every call made on a push that reaches no device. */
function recordingPush(): { push: PushService; told: Array<{ method: string; args: unknown[] }> } {
  const told: Array<{ method: string; args: unknown[] }> = [];
  const push = new Proxy({}, {
    get: (_target, method) => (...args: unknown[]) => {
      told.push({ method: String(method), args });
      return Promise.resolve();
    },
  }) as unknown as PushService;
  return { push, told };
}

/** The backstop's log, kept rather than printed. */
function quietLog(clock: ProjectOpenItemEscalationService): { warned: string[]; errors: string[] } {
  const warned: string[] = [];
  const errors: string[] = [];
  (clock as unknown as { logger: object }).logger = {
    warn: (message: string) => warned.push(message),
    error: (message: string) => errors.push(message),
    log: () => undefined,
  };
  return { warned, errors };
}

/** The audit's own text, split into its statements with the comments taken out. */
function auditStatements(): string[] {
  const file = path.resolve(__dirname, '../../../../scripts/project-liveness-audit.sql');
  return readFileSync(file, 'utf8')
    .replace(/--[^\n]*/g, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

/** SQL text with its layout taken out, so two spellings of one statement compare equal. */
function layoutFree(sql: string): string {
  return sql.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
}

/** The audit's §4.2 query, run as T3 and T13 run it, narrowed to one project. */
async function audit(stack: Stack, projectId: string) {
  const rows = await stack.db.$queryRawUnsafe<Array<{
    project_id: string; kind: string; open_not_owed: number; with_owner: number;
  }>>(auditStatements()[1]!);
  return rows
    .filter((row) => row.project_id === projectId)
    .map((row) => ({ kind: row.kind, openNotOwed: row.open_not_owed, withOwner: row.with_owner }));
}

// ═══ (1) the backstop ═════════════════════════════════════════════════════════════════════════════

test('(1) the backstop closes every item nobody owes, the escalated one too, once — and nothing owed',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'backstop');
      // The candidates: two nothing waits on any more, one BLOCKED — what a failure about it waits
      // on somebody to fix — and one READY, which its card still asks the owner to merge.
      const superseded = await candidate(stack, w, 'SUPERSEDED');
      const cancelled = await candidate(stack, w, 'CANCELLED');
      const blocked = await candidate(stack, w, 'BLOCKED');
      const ready = await candidate(stack, w, 'READY');
      // The tasks: one cancelled, one replaced by another that is still being worked, one landed,
      // and one that is still where its failure left it.
      const gone = await task(stack, w, TaskStatus.CANCELLED, 'cancelled');
      const failed = await task(stack, w, TaskStatus.FAILED, 'failed');
      const successor = await task(stack, w, TaskStatus.OPEN, 'successor');
      const replaced = await task(stack, w, TaskStatus.FAILED, 'replaced');
      await stack.db.task.update({
        where: { id: replaced },
        data: { supersededByTaskId: successor, terminalReason: 'SUPERSEDED', supersededAt: new Date() },
      });
      const landed = await task(stack, w, TaskStatus.DONE, 'landed');

      const zombie = {
        // The 2026-10-02 item: a failed check about a superseded candidate, already the owner's.
        escalated: await openItem(stack, w, {
          kind: 'INTEGRATION_CHECK_FAILED', promotionId: superseded,
          assignee: 'OWNER', assigneeReason: 'ESCALATED', escalatedAt: new Date(),
        }),
        cancelledCandidate: await openItem(stack, w, {
          kind: 'INTEGRATION_CONFLICT', promotionId: cancelled,
        }),
        card: await openItem(stack, w, {
          kind: 'PROMOTION_APPROVAL', promotionId: blocked, assignee: 'OWNER', escalateAt: null,
        }),
        cancelledTask: await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', taskId: gone }),
        replacedTask: await openItem(stack, w, { kind: 'INTEGRATION_ERROR', taskId: replaced }),
        // A failure whose task is cancelled has moved on too: `resolveByFact` answers it with
        // TASK_CLOSED, and this predicate reads the same fact.
        cancelledFailure: await openItem(stack, w, { kind: 'TASK_FAILED', taskId: gone }),
      };
      const owed = {
        blocked: await openItem(stack, w, { kind: 'INTEGRATION_CHECK_FAILED', promotionId: blocked }),
        card: await openItem(stack, w, {
          kind: 'PROMOTION_APPROVAL', promotionId: ready, assignee: 'OWNER', escalateAt: null,
        }),
        live: await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', taskId: successor }),
        // A failure whose task is still failed is owed by the task, and stays open.
        failure: await openItem(stack, w, { kind: 'TASK_FAILED', taskId: failed }),
        landed: await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', taskId: landed }),
      };
      // The landed task's work reached a branch an hour after its conflict was opened — a branch
      // that says nothing about this project's line, so the conflict stays owed.
      await stack.db.$executeRaw(Prisma.sql`
        UPDATE "project_open_item" SET "created_at" = "created_at" - interval '1 hour'
         WHERE "id" = ${owed.landed}::uuid`);
      const work = await workSession(stack, w, landed, 'orbit/landed');
      await stack.receipts.record(w.ownerId, work, {
        result: 'MERGED',
        sourceSha: sha('4'),
        targetBranch: 'somewhere-else',
        targetShaBefore: sha('5'),
        targetShaAfter: sha('6'),
      }, 'RUNNER');

      // The audit says what the backstop is about to do, and is the same predicate as the readers.
      const [, owedAudit] = auditStatements();
      assert.ok(layoutFree(owedAudit!).includes(layoutFree(openItemOwed('item').sql)),
        'scripts/project-liveness-audit.sql spells openItemOwed as the TypeScript does');
      assert.deepEqual(
        (await audit(stack, w.projectId)).sort((a, b) => a.kind.localeCompare(b.kind)),
        [
          { kind: 'INTEGRATION_CHECK_FAILED', openNotOwed: 1, withOwner: 1 },
          { kind: 'INTEGRATION_CONFLICT', openNotOwed: 2, withOwner: 0 },
          { kind: 'INTEGRATION_ERROR', openNotOwed: 1, withOwner: 0 },
          { kind: 'PROMOTION_APPROVAL', openNotOwed: 1, withOwner: 1 },
          { kind: 'TASK_FAILED', openNotOwed: 1, withOwner: 0 },
        ],
        'before the backstop, the audit counts the six zombies by kind, two of them the owner\'s',
      );

      const { push, told } = recordingPush();
      const clock = new ProjectOpenItemEscalationService(stack.prisma, push);
      const log = quietLog(clock);
      const before = await agentWork(stack.db);
      const closed = (await clock.reconcile()).filter((row) => row.projectId === w.projectId);
      const after = await agentWork(stack.db);

      assert.deepEqual(closed.map((row) => row.itemId).sort(), Object.values(zombie).sort(),
        'the backstop closed the six zombies and reported each');
      const ended = async (id: string) => {
        const row = await reread(stack, id);
        return [row.state, row.resolution, row.resolvedBy, row.resolutionNote];
      };
      const tail = '; no edge closed this item when that happened';
      assert.deepEqual(await ended(zombie.escalated), [
        'SUPERSEDED', 'PROMOTION_MOVED_ON', 'PLATFORM',
        `backstop: promotion ${superseded}@SUPERSEDED is no longer live${tail}`,
      ], 'the escalated item ends as its candidate did, as `closePromotionItems` would have ended it');
      assert.deepEqual(await ended(zombie.cancelledCandidate), [
        'RESOLVED', 'PROMOTION_MOVED_ON', 'PLATFORM',
        `backstop: promotion ${cancelled}@CANCELLED is no longer live${tail}`,
      ]);
      assert.deepEqual(await ended(zombie.card), [
        'RESOLVED', 'PROMOTION_MOVED_ON', 'PLATFORM',
        `backstop: promotion ${blocked}@BLOCKED is not READY, so the card asks nothing${tail}`,
      ], 'a merge card whose candidate is not READY asks the owner nothing');
      assert.deepEqual(await ended(zombie.cancelledTask), [
        'RESOLVED', 'TASK_CLOSED', 'PLATFORM', `backstop: task ${gone}@CANCELLED was cancelled${tail}`,
      ]);
      assert.deepEqual(await ended(zombie.replacedTask), [
        'RESOLVED', 'SUCCESSOR_FILED', 'PLATFORM',
        `backstop: task ${replaced}@FAILED was superseded by task ${successor}${tail}`,
      ], 'a task whose successor took it over ends an integration item as `task_create` declares it');
      assert.deepEqual(await ended(zombie.cancelledFailure), [
        'RESOLVED', 'TASK_CLOSED', 'PLATFORM',
        `backstop: task ${gone}@CANCELLED was cancelled${tail}`,
      ], 'a failure whose task was cancelled ends as `resolveByFact`\'s first statement ends it');
      for (const id of Object.values(zombie)) {
        assert.ok((await reread(stack, id)).resolvedAt, 'a closed item says when');
      }

      for (const [what, id] of Object.entries(owed)) {
        const row = await reread(stack, id);
        assert.deepEqual([row.state, row.resolution], ['OPEN', null],
          `the ${what} item is still owed and stays open`);
      }

      // One warning per item closed: its kind, what it was about and where that stands, how long it
      // was open, and whose it was. And one for the landed conflict it left open.
      const mine = log.warned.filter((line) => line.includes(w.projectId));
      assert.equal(mine.filter((line) => line.startsWith('backstop closed ')).length, 6, mine.join('\n'));
      const escalatedLine = mine.find((line) => line.includes(zombie.escalated));
      assert.ok(escalatedLine, 'the escalated zombie was warned about');
      assert.match(escalatedLine!, /^backstop closed INTEGRATION_CHECK_FAILED /);
      assert.ok(escalatedLine!.includes(`promotion ${superseded}@SUPERSEDED`), escalatedLine);
      assert.match(escalatedLine!, /open \d+m, with OWNER \(ESCALATED\)$/);
      const landedLines = mine.filter((line) => line.includes(owed.landed));
      assert.equal(landedLines.length, 1, 'the landed conflict is reported, not closed');
      assert.match(landedLines[0]!, new RegExp(
        `^backstop left INTEGRATION_CONFLICT ${owed.landed} of project ${w.projectId} open: `
        + `task ${landed}@DONE landed on somewhere-else after it was opened, `
        + 'open 1h\\dm, with COORDINATOR \\(DEFAULT\\)$',
      ));
      assert.deepEqual(log.errors, []);

      assert.deepEqual(told.filter((call) => call.args[0] === w.ownerId),
        [{ method: 'scheduleBadgeSync', args: [w.ownerId] }],
        'the owner whose items closed has their badge recounted, once');
      assert.deepEqual(after, before, 'the backstop writes nothing an agent would run: '
        + `${JSON.stringify(before)} → ${JSON.stringify(after)}`);

      // Again: nothing left to close, the landed item not reported twice, and the closed rows as
      // they were — which is also what a second replica ticking at the same moment finds.
      const resolvedAt = (await reread(stack, zombie.escalated)).resolvedAt;
      const again = (await clock.reconcile()).filter((row) => row.projectId === w.projectId);
      assert.deepEqual(again, [], 'a second pass closes nothing');
      assert.equal(log.warned.filter((line) => line.includes(w.projectId)).length, mine.length,
        'and warns about nothing new');
      assert.deepEqual(told.filter((call) => call.args[0] === w.ownerId).length, 1,
        'nor recounts a badge nothing changed');
      assert.equal((await reread(stack, zombie.escalated)).resolvedAt?.getTime(), resolvedAt?.getTime());
      const otherReplica = new ProjectOpenItemEscalationService(stack.prisma, push);
      quietLog(otherReplica);
      assert.deepEqual(
        (await otherReplica.reconcile()).filter((row) => row.projectId === w.projectId), [],
        'nor does another replica',
      );

      assert.deepEqual(await audit(stack, w.projectId), [],
        'after the backstop, the audit counts no open item nobody owes');
    } finally {
      await stack.db.$disconnect();
    }
  });

// ═══ (2) the sweep ════════════════════════════════════════════════════════════════════════════════

test('(2) the sweep neither escalates nor announces an item nobody owes, and the tick closes it',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'sweep');
      const superseded = await candidate(stack, w, 'SUPERSEDED');
      const blocked = await candidate(stack, w, 'BLOCKED');
      // Both opened five hours ago with the default two-hour window. The owed control below
      // was received then, so its delivery window expired three hours ago.
      const opened = new Date(Date.now() - 5 * HOUR);
      const due = {
        waitingSince: opened, assignedAt: opened, escalateAt: new Date(opened.getTime() + 2 * HOUR),
      };
      const zombie = await openItem(stack, w, {
        kind: 'INTEGRATION_CHECK_FAILED', promotionId: superseded, ...due,
      });
      const owed = await openItem(stack, w, {
        kind: 'INTEGRATION_CHECK_FAILED', promotionId: blocked, ...due,
      });
      await stack.openItems.deliverForItems([owed]);
      await receiveOpenItem(stack.db, owed);
      // And a failure whose task is DONE: overdue by the same clock, owed by nobody.
      const done = await task(stack, w, TaskStatus.DONE, 'done');
      const failureZombie = await openItem(stack, w, { kind: 'TASK_FAILED', taskId: done, ...due });

      // The owed control must be eligible for the clock despite having taken its ITEM: a live
      // coordinator keeps what it took (§4.6), so its conversation is down for this sweep, released
      // by a failed turn and holding no turn (session_turn_state_released_chk).
      await stack.db.session.update({
        where: { id: w.coordinatorSessionId },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date() },
      });
      const clock = new ProjectOpenItemEscalationService(stack.prisma);
      const escalated = (await clock.reclaimOwnerHeld()).filter((row) => row.projectId === w.projectId);
      assert.deepEqual(escalated, [], 'neither the zombie nor the owed item is the owner\'s to give back');
      const left = await reread(stack, zombie);
      assert.deepEqual([left.state, left.assignee, left.assigneeReason, left.escalatedAt],
        ['OPEN', 'COORDINATOR', 'DEFAULT', null], 'the zombie was not handed to anybody');
      const leftFailure = await reread(stack, failureZombie);
      assert.deepEqual(
        [leftFailure.state, leftFailure.assignee, leftFailure.assigneeReason, leftFailure.escalatedAt],
        ['OPEN', 'COORDINATOR', 'DEFAULT', null],
        'nor was a failure whose task moved on, however long it has waited',
      );
      const kept = await reread(stack, owed);
      assert.deepEqual([kept.assignee, kept.assigneeReason], ['COORDINATOR', 'DEFAULT']);

      // The tick as production runs it, on the interval the service installs, with a push that
      // records every call: the backstop closes the zombie, the owner's badge is recounted,
      // nobody is told about the zombie, and the owed item stays with the coordinator.
      const { push, told } = recordingPush();
      const ticking = new ProjectOpenItemEscalationService(stack.prisma, push);
      const log = quietLog(ticking);
      let reclaimed = false;
      const reclaim = ticking.reclaimOwnerHeld.bind(ticking);
      ticking.reclaimOwnerHeld = async () => {
        try {
          return await reclaim();
        } finally {
          reclaimed = true;
        }
      };
      const before = await agentWork(stack.db);
      mock.timers.enable({ apis: ['setInterval'] });
      try {
        ticking.onModuleInit();
        mock.timers.tick(60_000);
      } finally {
        ticking.onModuleDestroy();
        mock.timers.reset();
      }
      for (let waited = 0; waited < 15_000 && !reclaimed; waited += 50) await sleep(50);
      await sleep(200);
      const after = await agentWork(stack.db);

      assert.ok(reclaimed, 'the tick ran its reclaim pass');
      assert.deepEqual(log.errors, []);
      const closed = await reread(stack, zombie);
      assert.deepEqual([closed.state, closed.resolution, closed.resolvedBy],
        ['SUPERSEDED', 'PROMOTION_MOVED_ON', 'PLATFORM'], 'the tick closed the zombie');
      assert.match(closed.resolutionNote ?? '', /^backstop: /);
      const closedFailure = await reread(stack, failureZombie);
      assert.deepEqual(
        [closedFailure.state, closedFailure.resolution, closedFailure.resolvedBy],
        ['RESOLVED', 'TASK_DONE', 'PLATFORM'],
        'the tick closed the failure whose task is done, as `resolveByFact` would have',
      );
      assert.match(closedFailure.resolutionNote ?? '', /^backstop: /);
      assert.deepEqual(told.filter((call) => call.args[0] === zombie), [],
        'nobody was told about the zombie');
      assert.deepEqual(told.filter((call) => call.args[0] === w.ownerId),
        [{ method: 'scheduleBadgeSync', args: [w.ownerId] }]);
      assert.deepEqual(after, before, 'the tick writes nothing an agent would run: '
        + `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    } finally {
      await stack.db.$disconnect();
    }
  });

// ═══ (3) the readers ══════════════════════════════════════════════════════════════════════════════

test('(3) every reader leaves out an item nobody owes, and counts the owed one beside it',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'readers');
      const push = new PushService(stack.prisma, {
        get: (key: string) => ({
          APNS_KEY_ID: 'key-id',
          APNS_TEAM_ID: 'team-id',
          APNS_KEY: Buffer.from('test-key').toString('base64'),
          // The app the device below registered for: a push goes only to the registrations of the
          // app this server is configured for (`targets`, docs/android-push-contract.md).
          APNS_BUNDLE_ID: 'app.orbit.test',
        } as Record<string, string>)[key],
      } as never);
      // A device for the owner, and the APNs round trip replaced by a record of what was sent.
      const pushed: string[] = [];
      (push as unknown as { authToken: () => string }).authToken = () => 'auth-token';
      (push as unknown as { deliver: (tokens: unknown, body: string | ((locale: 'en' | 'zh-Hans') => string)) => Promise<number> }).deliver =
        async (_tokens, body) => {
          const raw = typeof body === 'function' ? body('en') : body;
          pushed.push((JSON.parse(raw) as { openItemID?: string }).openItemID ?? 'badge');
          return 1;
        };
      await stack.db.deviceToken.create({
        data: {
          userId: w.ownerId,
          token: `device-${randomUUID()}`,
          environment: 'sandbox',
          bundleId: 'app.orbit.test',
        },
      });

      /** Every reader of open items, as the owner's screens and phone receive them. */
      const reads = async () => {
        const listed = await stack.openItems.list(w.ownerId, w.projectId);
        const rows = await stack.sessions.list(w.ownerId, {}) as unknown as Array<{
          id: string; pendingApprovals: number; ownerItems: Array<{ itemId: string }>;
        }>;
        const row = rows.find((session) => session.id === w.coordinatorSessionId);
        assert.ok(row, 'the coordinator conversation is in the owner’s Open list');
        const tally = (await stack.sessions.workspaceSessionCounts(w.ownerId))
          .find((counts: { workspaceId: string }) => counts.workspaceId === w.workspaceId);
        const signals = (await readOwnerDecisionSignals(stack.db as never, w.ownerId))
          .filter((signal) => signal.projectId === w.projectId && signal.kind === 'OWNER_ITEM');
        const attention = (await readProjectListAttention(stack.prisma, w.ownerId)).get(w.projectId);
        return {
          needsYou: listed.needsYou.map((item) => item.itemId),
          withCoordinator: listed.withCoordinator.map((item) => item.itemId),
          rowOwnerItems: row.ownerItems.map((item) => item.itemId),
          rowCount: row.pendingApprovals,
          workspaceNeedsYou: tally?.needsYou ?? 0,
          badge: (await push.needsYouSessions(w.ownerId)).includes(w.coordinatorSessionId),
          signals: signals.flatMap((signal) => (signal.items ?? []).map((item) => item.itemId)),
          listOwnerItems: (attention?.ownerItems ?? []).map((item) => [item.kind, item.count]),
          listCoordinatorItems: attention?.coordinatorItems?.count ?? 0,
        };
      };

      // The zombies: the 2026-10-02 item, escalated to the owner about a superseded candidate, a
      // conflict the coordinator holds about a task that was cancelled, and a failure whose task is
      // DONE — an item the clock would have carried to the owner had the readers taken OPEN for owed.
      const superseded = await candidate(stack, w, 'SUPERSEDED');
      const gone = await task(stack, w, TaskStatus.CANCELLED, 'cancelled');
      const done = await task(stack, w, TaskStatus.DONE, 'done');
      const zombie = await openItem(stack, w, {
        kind: 'INTEGRATION_CHECK_FAILED', promotionId: superseded,
        assignee: 'OWNER', assigneeReason: 'ESCALATED', escalatedAt: new Date(),
      });
      await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', taskId: gone });
      await openItem(stack, w, { kind: 'TASK_FAILED', taskId: done });

      assert.deepEqual(await reads(), {
        needsYou: [],
        withCoordinator: [],
        rowOwnerItems: [],
        rowCount: 0,
        workspaceNeedsYou: 0,
        badge: false,
        signals: [],
        listOwnerItems: [],
        listCoordinatorItems: 0,
      }, 'an item nobody owes is in front of nobody — not the project page, the session row, the '
        + 'workspace, the badge, Needs you or the project list');
      await push.notifyOwnerItem(zombie);
      assert.deepEqual(pushed, [], 'and nobody’s phone rings about it');

      // The same three, owed: a failed check about a candidate that is truly BLOCKED, a conflict
      // about a task still being worked, and a failure whose task is still failed. Every reader
      // counts exactly these.
      const blocked = await candidate(stack, w, 'BLOCKED');
      const live = await task(stack, w, TaskStatus.OPEN, 'live');
      const failed = await task(stack, w, TaskStatus.FAILED, 'failed');
      const escalated = await openItem(stack, w, {
        kind: 'INTEGRATION_CHECK_FAILED', promotionId: blocked,
        assignee: 'OWNER', assigneeReason: 'ESCALATED', escalatedAt: new Date(),
      });
      const held = await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', taskId: live });
      const failureHeld = await openItem(stack, w, { kind: 'TASK_FAILED', taskId: failed });

      assert.deepEqual(await reads(), {
        needsYou: [escalated],
        withCoordinator: [],
        rowOwnerItems: [escalated],
        rowCount: 1,
        workspaceNeedsYou: 1,
        badge: true,
        signals: [escalated],
        listOwnerItems: [['ESCALATED', 1]],
        listCoordinatorItems: 0,
      }, 'every reader counts the owed items, and only those');
      await push.notifyOwnerItem(escalated);
      assert.deepEqual(pushed, [escalated], 'the owed one rings the phone');
    } finally {
      await stack.db.$disconnect();
    }
  });

// ═══ (4) M-T11 ════════════════════════════════════════════════════════════════════════════════════

test('(4) an item nobody owes does not hold an automatic landing back; an owed one does',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'automatic');
      // The 2026-10-02 shape: a failed check about the candidate the branch had before, escalated
      // and left open, and the candidate after it confirmed by the project's Automatic setting.
      const superseded = await candidate(stack, w, 'SUPERSEDED', { sourceRef: w.integrationRef });
      await openItem(stack, w, {
        kind: 'INTEGRATION_CHECK_FAILED', promotionId: superseded,
        assignee: 'OWNER', assigneeReason: 'ESCALATED', escalatedAt: new Date(),
      });
      const confirmed = await candidate(stack, w, 'CONFIRMED', {
        sourceRef: w.integrationRef,
        confirmedAutomatically: true,
        confirmedAt: new Date(),
        checks: [GREEN_CHECK],
        upstreamShaChecked: sha('f'),
        mergeTreeSha: sha('3'),
      });
      const refusal = () => stack.db.$transaction((tx) => automaticLandingRefusal(tx, confirmed, true));

      assert.equal(await refusal(), null,
        'the landing goes out: the only open integration item is about a candidate that is gone');

      // A task whose landing on the project branch conflicted, done and not landed: its item is owed,
      // and still about work that is in nothing this merge carries (owner decision 2026-10-15).
      const unlanded = await task(stack, w, TaskStatus.DONE, 'unlanded');
      await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', taskId: unlanded });
      assert.equal(await refusal(), null,
        'the landing goes out: a task\'s failed landing on the project branch holds the merge into main back no longer');

      const blocked = await candidate(stack, w, 'BLOCKED');
      await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', promotionId: blocked });
      assert.equal(await refusal(), 'an exception on this project\'s merge into main is still open',
        'an owed item on the merge into main still holds it back');
    } finally {
      await stack.db.$disconnect();
    }
  });

// ═══ (5) a project that looks finished ════════════════════════════════════════════════════════════

test('(5) a project that looks finished still does with an item nobody owes open, not with an owed one',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'finished');
      // One criterion, stated and confirmed at the owner's doors, and the task serving it DONE with
      // its work on the project branch: met, and not on main — the shape that looks finished.
      await stack.projects.update(w.ownerId, w.projectId, {
        acceptanceCriteriaItems: [{
          text: 'only what somebody owes is in front of anybody',
          verificationMethod: 'A person reads it and says whether it holds',
        }],
      } as never);
      const standing = await stack.acceptance.standardSetConfirmation(w.ownerId, w.projectId);
      await stack.acceptance.confirmStandardSet(w.ownerId, w.projectId, {
        criteriaDigest: standing.currentVersion.digest,
      });
      const [definition] = await stack.db.projectAcceptanceCriterionDefinition.findMany({
        where: { projectId: w.projectId }, select: { id: true },
      });
      const served = await stack.tasks.create(w.ownerId, {
        title: 'the backstop',
        projectId: w.projectId,
        criterionKey: criterionKeyOf(definition!.id),
        completionCriterion: 'EXECUTABLE',
        acceptanceCommand: 'true',
        acceptanceExpectedExitCode: 0,
        autoRunWhenReady: false,
      } as never);
      const work = await workSession(stack, w, served.id, 'orbit/the-backstop');
      const settled = await stack.db.$executeRaw`
        UPDATE "task" SET "status" = 'DONE'
         WHERE "id" = ${served.id}::uuid AND "status" IN ('OPEN', 'IN_PROGRESS')`;
      assert.equal(settled, 1, 'the serving task reached DONE');
      await stack.receipts.record(w.ownerId, work, {
        result: 'MERGED',
        sourceSha: sha('4'),
        targetBranch: w.integrationRef.replace(/^refs\/heads\//, ''),
        targetShaBefore: sha('5'),
        targetShaAfter: sha('6'),
      }, 'RUNNER');
      const finish = async () => (await readProjectFinish(stack.prisma, w.projectId)).state;
      assert.equal(await finish(), 'LOOKS_FINISHED', 'the fixture looks finished before any item');

      // A conflict left open about a task that was cancelled, and the failure that task left
      // behind: nobody is handling anything.
      const gone = await task(stack, w, TaskStatus.CANCELLED, 'cancelled');
      await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', taskId: gone });
      await openItem(stack, w, { kind: 'TASK_FAILED', taskId: gone });
      assert.equal(await finish(), 'LOOKS_FINISHED',
        'an item about a task that is gone — its failure included — does not keep the project from '
        + 'looking finished');

      // The same item about the task that is done and not yet landed is somebody's work.
      await openItem(stack, w, { kind: 'INTEGRATION_CONFLICT', taskId: served.id });
      assert.equal(await finish(), 'NOT_FINISHED', 'an owed item does');
    } finally {
      await stack.db.$disconnect();
    }
  });

// ═══ (6) the endings the task's own facts decide ══════════════════════════════════════════════════

test('(6) the backstop writes the ending the task’s own edge would have written, and the fact',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'task-endings');
      // One failure per fact `resolveByFact`'s first statement answers one with, and one that has
      // none of them: its task is still failed and stays owed.
      const landed = await task(stack, w, TaskStatus.DONE, 'done');
      const cancelled = await task(stack, w, TaskStatus.CANCELLED, 'cancelled');
      const successor = await task(stack, w, TaskStatus.OPEN, 'successor');
      const replaced = await task(stack, w, TaskStatus.FAILED, 'replaced');
      await stack.db.task.update({
        where: { id: replaced },
        data: { supersededByTaskId: successor, terminalReason: 'SUPERSEDED', supersededAt: new Date() },
      });
      // A retry is a live attempt at the task, other than the one the item was opened by — and the
      // row can still read FAILED while that attempt is on its way, which is why the note below has
      // to say what is happening rather than what the status column says.
      const retried = await task(stack, w, TaskStatus.FAILED, 'retried');
      await stack.db.session.create({
        data: {
          id: randomUUID(),
          ownerId: w.ownerId,
          creatorId: w.ownerId,
          taskId: retried,
          workspaceId: w.workspaceId,
          assignedRunnerId: w.runnerId,
          title: 'attempting it again',
          prompt: 'do the work',
          provider: 'claude',
          turnState: 'IN_FLIGHT',
          dispatchOrigin: SessionDispatchOrigin.USER,
          startsTaskWork: true,
          startedAt: new Date(),
        },
      });
      // A retry can also be the failed session ITSELF resumed — an auto-retry, a coordinator
      // continuing the conversation, the failure card's Retry. The item names that session, so a
      // live session alone does not answer it; the message written to it afterwards does.
      const resumed = await task(stack, w, TaskStatus.FAILED, 'resumed');
      const resumedFailure = await stack.db.session.create({
        data: {
          id: randomUUID(),
          ownerId: w.ownerId,
          creatorId: w.ownerId,
          taskId: resumed,
          workspaceId: w.workspaceId,
          assignedRunnerId: w.runnerId,
          title: 'the attempt that failed',
          prompt: 'do the work',
          provider: 'claude',
          turnState: null, 
          dispatchOrigin: SessionDispatchOrigin.USER,
          startsTaskWork: true,
          startedAt: new Date(Date.now() - 180_000),
          finishedAt: new Date(Date.now() - 150_000),
          numTurns: 1,
        },
      });
      // The item is older than the resume: its `waitingSince` is the old failure, so the turn below
      // is unambiguously the one written after it.
      const openedAt = new Date(Date.now() - 120_000);
      const resumedItem = await openItem(stack, w, {
        kind: 'TASK_FAILED', taskId: resumed, sessionId: resumedFailure.id, waitingSince: openedAt,
      });
      await stack.db.session.update({
        where: { id: resumedFailure.id },
        data: { turnState: 'QUEUED', finishedAt: null},
      });
      await stack.db.conversationTurn.create({
        data: {
          sessionId: resumedFailure.id,
          seq: 1,
          clientTurnId: 'the-resume-after-failure',
          kind: 'message',
          content: 'keep going',
          status: 'PENDING',
          createdAt: new Date(Date.now() - 60_000),
        },
      });
      // The control beside it: the session that filed the failure is still running, and its turn
      // was written BEFORE the item — the failing attempt itself, which answers nothing.
      const midTurn = await task(stack, w, TaskStatus.FAILED, 'failed mid-turn');
      const midTurnSession = await stack.db.session.create({
        data: {
          id: randomUUID(),
          ownerId: w.ownerId,
          creatorId: w.ownerId,
          taskId: midTurn,
          workspaceId: w.workspaceId,
          assignedRunnerId: w.runnerId,
          title: 'the attempt that is still running',
          prompt: 'do the work',
          provider: 'claude',
          turnState: 'IN_FLIGHT',
          dispatchOrigin: SessionDispatchOrigin.USER,
          startsTaskWork: true,
          startedAt: new Date(Date.now() - 180_000),
        },
      });
      await stack.db.conversationTurn.create({
        data: {
          sessionId: midTurnSession.id,
          seq: 1,
          clientTurnId: 'the-failing-turn',
          kind: 'message',
          content: 'do the work',
          status: 'IN_FLIGHT',
          createdAt: new Date(Date.now() - 120_000),
        },
      });
      const midTurnItem = await openItem(stack, w, {
        kind: 'TASK_FAILED', taskId: midTurn, sessionId: midTurnSession.id,
        waitingSince: new Date(Date.now() - 60_000),
      });
      const stillFailed = await task(stack, w, TaskStatus.FAILED, 'still failed');

      // The delivery reviews: one whose task left the DONE delivery it describes, one whose task was
      // replaced, one cancelled — beside the one that is still the delivery it reviews.
      const reviewing = await task(stack, w, TaskStatus.DONE, 'under review');
      const returned = await task(stack, w, TaskStatus.IN_PROGRESS, 'returned');
      const replacedReview = await task(stack, w, TaskStatus.CANCELLED, 'review replaced');
      await stack.db.task.update({
        where: { id: replacedReview },
        data: { supersededByTaskId: successor, terminalReason: 'SUPERSEDED', supersededAt: new Date() },
      });
      const cancelledReview = await task(stack, w, TaskStatus.CANCELLED, 'review cancelled');

      const zombie = {
        done: await openItem(stack, w, { kind: 'TASK_FAILED', taskId: landed }),
        cancelled: await openItem(stack, w, { kind: 'TASK_FAILED', taskId: cancelled }),
        replaced: await openItem(stack, w, { kind: 'TASK_FAILED', taskId: replaced }),
        retried: await openItem(stack, w, { kind: 'TASK_FAILED', taskId: retried }),
        resumed: resumedItem,
        reviewReturned: await openItem(stack, w, { kind: 'DELIVERY_REVIEW', taskId: returned }),
        reviewReplaced: await openItem(stack, w, { kind: 'DELIVERY_REVIEW', taskId: replacedReview }),
        reviewCancelled: await openItem(stack, w, { kind: 'DELIVERY_REVIEW', taskId: cancelledReview }),
      };
      const owed = {
        failure: await openItem(stack, w, { kind: 'TASK_FAILED', taskId: stillFailed }),
        midTurn: midTurnItem,
        review: await openItem(stack, w, { kind: 'DELIVERY_REVIEW', taskId: reviewing }),
      };

      // The audit reads the same predicate the backstop is about to write by, and holds the SQL to
      // the TypeScript.
      const [, owedAudit] = auditStatements();
      assert.ok(layoutFree(owedAudit!).includes(layoutFree(openItemOwed('item').sql)),
        'scripts/project-liveness-audit.sql spells openItemOwed as the TypeScript does');
      assert.deepEqual(
        (await audit(stack, w.projectId)).sort((a, b) => a.kind.localeCompare(b.kind)),
        [
          { kind: 'DELIVERY_REVIEW', openNotOwed: 3, withOwner: 0 },
          { kind: 'TASK_FAILED', openNotOwed: 5, withOwner: 0 },
        ],
        'before the backstop, the audit counts every one of these by kind',
      );

      const before = await agentWork(stack.db);
      const clock = new ProjectOpenItemEscalationService(stack.prisma);
      const log = quietLog(clock);
      const closed = (await clock.reconcile()).filter((row) => row.projectId === w.projectId);
      const after = await agentWork(stack.db);

      assert.deepEqual(closed.map((row) => row.itemId).sort(), Object.values(zombie).sort(),
        'the backstop closed all seven and reported each');
      const ended = async (id: string) => {
        const row = await reread(stack, id);
        return [row.state, row.resolution, row.resolvedBy, row.resolutionNote];
      };
      const tail = '; no edge closed this item when that happened';
      assert.deepEqual(await ended(zombie.done), [
        'RESOLVED', 'TASK_DONE', 'PLATFORM', `backstop: task ${landed}@DONE left FAILED${tail}`,
      ], 'a failure whose task is done ends as `resolveByFact` ends it: TASK_DONE');
      assert.deepEqual(await ended(zombie.cancelled), [
        'RESOLVED', 'TASK_CLOSED', 'PLATFORM',
        `backstop: task ${cancelled}@CANCELLED was cancelled${tail}`,
      ], 'a failure whose task was cancelled ends TASK_CLOSED');
      assert.deepEqual(await ended(zombie.replaced), [
        'RESOLVED', 'SUCCESSOR_FILED', 'PLATFORM',
        `backstop: task ${replaced}@FAILED was superseded by task ${successor}${tail}`,
      ], 'a failure whose task a successor took over ends SUCCESSOR_FILED');
      assert.deepEqual(await ended(zombie.retried), [
        'RESOLVED', 'RETRIED', 'PLATFORM',
        `backstop: task ${retried}@FAILED is being attempted again${tail}`,
      ], 'a failure whose task is being attempted again ends RETRIED');
      assert.deepEqual(await ended(zombie.resumed), [
        'RESOLVED', 'RETRIED', 'PLATFORM',
        `backstop: task ${resumed}@FAILED is being attempted again${tail}`,
      ], 'a failure whose own session was resumed after it opened is being attempted again');
      assert.deepEqual(await ended(zombie.reviewReturned), [
        'RESOLVED', 'RETRIED', 'PLATFORM',
        `backstop: task ${returned}@IN_PROGRESS left DONE${tail}`,
      ], 'a review whose task was returned to work ends RETRIED');
      const returnedNote = (await reread(stack, zombie.reviewReturned)).resolutionNote ?? '';
      assert.ok(!returnedNote.includes('cancelled'),
        `a review returned to work is not called a cancellation: ${returnedNote}`);
      assert.deepEqual(await ended(zombie.reviewReplaced), [
        'RESOLVED', 'SUCCESSOR_FILED', 'PLATFORM',
        `backstop: task ${replacedReview}@CANCELLED was superseded by task ${successor}${tail}`,
      ], 'a review whose task was replaced ends SUCCESSOR_FILED, before the cancellation it also is');
      assert.deepEqual(await ended(zombie.reviewCancelled), [
        'RESOLVED', 'TASK_CLOSED', 'PLATFORM',
        `backstop: task ${cancelledReview}@CANCELLED was cancelled${tail}`,
      ], 'a review whose task was cancelled ends TASK_CLOSED');

      assert.deepEqual(after, before, 'the backstop writes nothing an agent would run: '
        + `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
      assert.deepEqual(log.errors, []);
      for (const [what, id] of Object.entries(owed)) {
        const row = await reread(stack, id);
        assert.deepEqual([row.state, row.resolution], ['OPEN', null],
          `the ${what} item is still owed and stays open`);
      }
      assert.deepEqual(await audit(stack, w.projectId), [],
        'after the backstop, the audit counts no open item nobody owes');

      // And the same facts through the edge, on an item of the same shape: `resolveByFact` writes the
      // resolution the backstop just wrote, and leaves the two owed controls exactly where they are.
      const cases: Array<[
        string, 'TASK_FAILED' | 'DELIVERY_REVIEW', string, Record<string, unknown>?,
      ]> = [
        ['done', 'TASK_FAILED', landed],
        ['cancelled', 'TASK_FAILED', cancelled],
        ['replaced', 'TASK_FAILED', replaced],
        ['retried', 'TASK_FAILED', retried],
        // The twin must name the same session the resumed item names, and be older than the resume,
        // or the distinct-session arm would answer it and the resumed one would go untested.
        ['resumed', 'TASK_FAILED', resumed, { sessionId: resumedFailure.id, waitingSince: openedAt }],
        ['reviewReturned', 'DELIVERY_REVIEW', returned],
        ['reviewReplaced', 'DELIVERY_REVIEW', replacedReview],
        ['reviewCancelled', 'DELIVERY_REVIEW', cancelledReview],
      ];
      for (const [what, kind, taskId, extra] of cases) {
        const twin = await openItem(stack, w, { kind, taskId, ...extra });
        await stack.openItems.resolveByFact([taskId]);
        const edge = await reread(stack, twin);
        const backstop = await reread(stack, zombie[what as keyof typeof zombie]);
        assert.deepEqual([edge.state, edge.resolution], [backstop.state, backstop.resolution],
          `${what}: the edge writes the ending the backstop wrote`);
        assert.equal(edge.resolutionNote, null, `${what}: and the edge writes no backstop note`);
      }
      await stack.openItems.resolveByFact([stillFailed, reviewing]);
      for (const [what, id] of Object.entries(owed)) {
        const row = await reread(stack, id);
        assert.deepEqual([row.state, row.resolution], ['OPEN', null],
          `the ${what} item is owed by the edge too, and stays open`);
      }
    } finally {
      await stack.db.$disconnect();
    }
  });

// ═══ (7) a landing candidate that newer ones replaced ══════════════════════════════════════════════

test('(7) a candidate failure stops counting once newer candidates carry all of its tasks',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'replaced-candidate');
      const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
      const landingCandidate = async (
        state: string, sourceTaskIds: string[], hoursAgo: number, upstreamRef = w.upstreamRef,
      ): Promise<string> => {
        const id = randomUUID();
        await stack.db.projectLandingCandidate.create({
          data: {
            id, projectId: w.projectId, ownerId: w.ownerId, codebaseId: w.codebaseId, landingId: randomUUID(),
            serialKey: `${w.codebaseId}#${upstreamRef}`, policyRevision: 1, upstreamRef,
            sourceTaskIds, state, createdAt: at(hoursAgo),
          },
        });
        return id;
      };
      /** A failed candidate and the item its failure opened. */
      const failure = async (
        sourceTaskIds: string[], hoursAgo: number, over: Record<string, unknown> = {},
      ): Promise<{ candidateId: string; itemId: string }> => {
        const candidateId = await landingCandidate('FAILED', sourceTaskIds, hoursAgo);
        const itemId = await openItem(stack, w, {
          kind: 'INTEGRATION_CHECK_FAILED', payload: { candidateId, sourceTaskIds },
          waitingSince: at(hoursAgo), assignedAt: at(hoursAgo), escalateAt: null, ...over,
        });
        return { candidateId, itemId };
      };
      const tasks = (n: number) => Promise.all(
        Array.from({ length: n }, (_, i) => task(stack, w, TaskStatus.DONE, `delivered ${i}`)));

      const [a, b] = await tasks(2);
      const deliver = async ({ itemId }: { itemId: string }) => {
        await stack.openItems.deliverForItems([itemId]);
        await receiveOpenItem(stack.db, itemId);
      };
      const old = await failure([a!, b!], 192);
      await deliver(old);
      const newest = await failure([b!, a!], 2);
      await deliver(newest);
      const attention = async () =>
        (await readProjectListAttention(stack.prisma, w.ownerId)).get(w.projectId)?.coordinatorItems;
      const newestSince = (await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: newest.itemId } })).waitingSince;
      assert.deepEqual(await attention(), {
        count: 1, leadKind: 'INTEGRATION_CHECK_FAILED', oldestWaitingSince: newestSince, nextEscalationAt: null,
      }, 'the row counts the newest failure only, and from when it failed');

      // The batch sent again as two: each half landed or is on its way.
      const [c, d] = await tasks(2);
      const split = await failure([c!, d!], 190);
      await landingCandidate('LANDED', [c!], 100);
      await landingCandidate('DECLINED', [d!], 90);
      // The failure a task's own session was blamed for, whose task is still there.
      const [e] = await tasks(1);
      const attributed = await failure([e!], 180, { taskId: e });
      await landingCandidate('VERIFYING', [e!], 1);

      const [f, g, h, i, j, k] = await tasks(6);
      const kept = {
        partly: (await failure([f!, g!], 170)).itemId,
        cancelled: (await failure([h!], 160)).itemId,
        otherBranch: (await failure([i!], 150)).itemId,
        withAuthor: (await failure([j!], 140, {
          taskId: j, workSessionId: await workSession(stack, w, j!, 'orbit/fixing'), workSessionOfferedAt: at(139),
        })).itemId,
        fixQueued: (await failure([k!], 130, {
          taskId: k, handlingJobId: randomUUID(), handlingSessionId: w.coordinatorSessionId,
          handlingReason: 'fixed, landing again', handlingStartedAt: at(129),
        })).itemId,
        noTasks: (await failure([], 120)).itemId,
        newest: newest.itemId,
      };
      await landingCandidate('LANDED', [f!], 80);
      await landingCandidate('CANCELLED', [h!], 70);
      await landingCandidate('SUPERSEDED', [h!], 69);
      await landingCandidate('LANDED', [i!], 60, 'refs/heads/another');
      await landingCandidate('LANDED', [j!], 50);
      await landingCandidate('LANDED', [k!], 40);

      const [, owedAudit] = auditStatements();
      assert.ok(layoutFree(owedAudit!).includes(layoutFree(openItemOwed('item').sql)),
        'scripts/project-liveness-audit.sql spells openItemOwed as the TypeScript does');

      const clock = new ProjectOpenItemEscalationService(stack.prisma, recordingPush().push);
      quietLog(clock);
      const closed = (await clock.reconcile()).filter((row) => row.projectId === w.projectId);
      const replaced = [old, split, attributed];
      assert.deepEqual(closed.map((row) => row.itemId).sort(), replaced.map((row) => row.itemId).sort());
      for (const { itemId, candidateId } of replaced) {
        const row = await reread(stack, itemId);
        assert.deepEqual([row.state, row.resolution, row.resolvedBy, row.resolutionNote], [
          'SUPERSEDED', 'PROMOTION_MOVED_ON', 'PLATFORM',
          `backstop: candidate ${candidateId}@FAILED was replaced by newer candidates carrying all of its tasks`
          + '; no edge closed this item when that happened',
        ]);
      }
      for (const [what, id] of Object.entries(kept)) {
        assert.equal((await reread(stack, id)).state, 'OPEN', `the ${what} failure is still owed`);
      }
    } finally {
      await stack.db.$disconnect();
    }
  });
