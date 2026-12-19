import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { CreatorType, Prisma, PrismaClient, RunnerStatus, TaskStatus } from '@prisma/client';
import { HARNESS_FAILURE_CODES, RunStatus } from '@orbit/shared';

import { countedFilter, notCountedSql, runNotCounted } from '../common/run-not-counted';
import { releaseWasFailureFilter } from '../common/session-release';
import { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { establishProjectContractForPgTest } from '../projects/project-contract-test-helper';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { HARNESS_FAULTS_HELD_SIGNAL_CODE, HARNESS_FAULTS_IN_A_ROW } from './harness-fault-hold';
import { AUTO_RUN_RETRY_BACKOFF_MS } from './task-retry-policy';
import { readRunHistory } from './task-route-decision';
import { TasksService } from './tasks.service';

/**
 * A failure that is Orbit's own is not the task's (owner decision, 2026-12-17; the session failure reasons plan, T7).
 *
 * A failed run recorded with a HARNESS failure code neither raises the next run's model tier nor counts against the
 * task's failure budget, while a failed task check (CHECK_MISMATCH) still does both. What is proven here, over a real
 * PostgreSQL and through the doors that start a run:
 *
 * - the three forms of the one definition agree on one fixture: runNotCounted (TypeScript), countedFilter (the Prisma
 *   filter the failure budget reads) and notCountedSql (the raw SQL the routing report and tier evidence read);
 * - the route of the next run, read off its recorded decision;
 * - the sweep's retry policy: no backoff and no budget spent on such a failure;
 * - its brake: the third such failure in a row holds the task, and its owner is told once.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/tasks/harness-failure-not-counted.pg.spec.ts
 *
 * Destructive: it seeds rows, so it runs only against a disposable server.
 */

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
/** What a task check that disagreed leaves on its run. */
const CHECK_FAILED = 'acceptance command exited 1; expected 0';

interface Alert { ownerId: string; title: string; message: string; url?: string }

interface Services {
  db: PrismaClient;
  prisma: PrismaService;
  tasks: TasksService;
  /** What `TasksService.now` answers. */
  clock: { now: Date };
  /** Every alert the service sent an owner. */
  alerts: Alert[];
}

function connect(): Services {
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const publishes = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const sessions = new SessionsService(
    prisma,
    { notifySessionQueued: () => undefined } as unknown as QueueService,
    publishes,
  );
  const tasks = new TasksService(prisma, sessions, publishes);
  const clock = { now: new Date() };
  const alerts: Alert[] = [];
  const seams = tasks as unknown as {
    now: () => Date;
    push: { notifyOwner(ownerId: string, alert: Omit<Alert, 'ownerId'>): Promise<void> };
  };
  seams.now = () => clock.now;
  seams.push = { notifyOwner: async (ownerId, alert) => void alerts.push({ ownerId, ...alert }) };
  return { db, prisma, tasks, clock, alerts };
}

interface Fixture {
  label: string;
  ownerId: string;
  agentId: string;
  projectId: string;
  /** A finished task for every auto-run task to wait on. */
  prerequisiteId: string;
}

/**
 * An owner with smart model selection on, a runner reporting Opus and Sonnet, its Agent, and a started project with no
 * coordinator, so the ready sweep is what starts and retries its auto-run tasks.
 */
async function fixture(db: PrismaClient, label: string): Promise<Fixture> {
  const target = {
    label, ownerId: randomUUID(), agentId: randomUUID(), projectId: randomUUID(), prerequisiteId: randomUUID(),
  };
  const runnerId = randomUUID();
  const { ownerId, agentId, projectId } = target;
  await db.user.create({
    data: {
      id: ownerId, email: `${label}-${RUN}-${ownerId}@harness-faults.invalid`, name: label, passwordHash: 'x',
      preferences: { modelRouting: true, optimizeFor: 'cost' },
    },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: `${label}-runner`, tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE, capabilities: [], capabilitiesReportedAt: new Date(), maxConcurrent: 10,
      modelCatalog: {
        claude: [
          { value: OPUS, label: 'Opus 5.5', priority: 0, permissionModes: ['default', 'auto'] },
          { value: SONNET, label: 'Sonnet 5.5', priority: 2, permissionModes: ['default', 'auto'] },
        ],
      },
      runtimeDefaultModels: { claude: OPUS },
    },
  });
  await db.workspace.create({
    data: { id: agentId, ownerId, runnerId, name: `${label}-agent`, enabled: true, effort: 'max' },
  });
  await db.project.create({
    data: { id: projectId, ownerId, title: label, maxConcurrentTasks: 10, startedAt: new Date() },
  });
  await establishProjectContractForPgTest(db, ownerId, projectId, label);
  await taskIn(db, target, { id: target.prerequisiteId, status: TaskStatus.DONE });
  return target;
}

/** A task of the fixture's, pinned to claude with a suggested tier of M, started only by hand unless `seed` says otherwise. */
async function taskIn(db: PrismaClient, target: Fixture, seed: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
  const task = await db.task.create({
    data: {
      ownerId: target.ownerId, projectId: target.projectId, assigneeId: target.agentId,
      title: `${target.label} task`, creatorType: CreatorType.USER, creatorId: target.ownerId,
      completionCriterion: 'EVIDENCE_JUDGMENT', provider: 'claude', modelHint: 'M',
      modelHintReason: 'one service plus its spec', autoRunWhenReady: false, ...seed,
    },
  });
  return task.id;
}

/** An OPEN auto-run task whose one prerequisite is DONE: READY, so the sweep starts it. */
async function autoRunTask(db: PrismaClient, target: Fixture) {
  const taskId = await taskIn(db, target, { autoRunWhenReady: true, dispatchHold: false });
  await db.taskDependency.create({ data: { taskId, dependsOnTaskId: target.prerequisiteId } });
  return taskId;
}

/** One press of Run Now: a new run request. */
async function runNow(s: Services, target: Fixture, taskId: string): Promise<string> {
  const result = await s.tasks.execute(target.ownerId, taskId, undefined, randomUUID());
  assert.ok(result.sessionId, `Run Now must answer with a Session, got ${JSON.stringify(result)}`);
  return result.sessionId;
}

/**
 * The run ends FAILED as the runner's /finalize, the reaper or a task check leaves it: released by a failure, with the
 * code its failure was recorded with (null for a row written before codes were).
 */
async function fail(db: PrismaClient, sessionId: string, failureCode: string | null, error = 'the engine stopped') {
  await db.session.update({
    where: { id: sessionId },
    data: { turnState: null, finishedAt: new Date(), lastTurnOutcome: 'FAILED', error, failureCode },
  });
}

const workRuns = (db: PrismaClient, taskId: string) => db.session.findMany({
  where: { taskId, startsTaskWork: true },
  orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  select: { id: true, createdAt: true, finishedAt: true, model: true },
});

/** The run of the task nothing has ended yet. */
async function openRun(db: PrismaClient, taskId: string) {
  const open = (await workRuns(db, taskId)).filter((run) => run.finishedAt === null);
  assert.equal(open.length, 1, `expected one run in flight, found ${open.length}`);
  return open[0];
}

const sweep = (s: Services) =>
  (s.tasks as unknown as { reconcileReadyTasks(): Promise<void> }).reconcileReadyTasks();

async function autoRunSkippedOf(s: Services, target: Fixture, taskId: string) {
  const read = await s.tasks.get(target.ownerId, taskId) as unknown as {
    autoRunSkipped?: { code: string; retryAt?: Date | null; requiredAction: string } | null;
  };
  return read.autoRunSkipped ?? null;
}

const holdComments = (db: PrismaClient, taskId: string) => db.taskComment.findMany({
  where: { taskId, body: { startsWith: `<!-- orbit:${HARNESS_FAULTS_HELD_SIGNAL_CODE} -->` } },
  select: { body: true },
});

/** What a decision chose, and what it read of the runs before it. */
async function routeOf(db: PrismaClient, sessionId: string) {
  const row = await db.taskRouteDecision.findFirstOrThrow({ where: { sessionId } });
  const features = row.features as Record<string, unknown>;
  return {
    level: row.level, model: row.model, escalatedFrom: features.escalatedFrom ?? null,
    priorFailures: features.priorFailures, reasons: row.reasons as string[],
  };
}

test('one fixture, three forms: a HARNESS code is not counted by runNotCounted, countedFilter or notCountedSql, and '
  + 'every other failure still is',
{ skip, timeout: 300_000 }, async () => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const s = connect();
  try {
    const target = await fixture(s.db, 'three-forms');
    const taskId = await taskIn(s.db, target);
    // One failed run for each HARNESS code, then the failures that are not Orbit's: a task check that disagreed, an
    // engine that is not installed, a failure nobody classified, and a row from before codes were recorded.
    const counted = ['CHECK_MISMATCH', 'ENGINE_NOT_INSTALLED', 'UNCLASSIFIED', null];
    const codeOf = new Map<string, string | null>();
    for (const code of [...HARNESS_FAILURE_CODES, ...counted]) {
      const run = await runNow(s, target, taskId);
      await fail(s.db, run, code, code === 'CHECK_MISMATCH' ? CHECK_FAILED : undefined);
      codeOf.set(run, code);
    }
    assert.ok(HARNESS_FAILURE_CODES.length >= 8, 'the fixture covers every HARNESS code there is');

    const rows = await s.db.session.findMany({
      where: { taskId, startsTaskWork: true },
      select: { id: true, failureKind: true, failureCode: true, error: true, accountHealthEffect: true },
    });
    assert.equal(rows.length, codeOf.size);
    // TypeScript.
    const byTs = new Map(rows.map((row) => [row.id, runNotCounted(row)]));
    // The Prisma filter the failure budget counts with.
    const budget = new Set((await s.db.session.findMany({
      where: { taskId, AND: [releaseWasFailureFilter(), countedFilter()] }, select: { id: true },
    })).map((row) => row.id));
    // Raw SQL.
    const bySql = new Map((await s.db.$queryRaw<Array<{ id: string; notCounted: boolean }>>(Prisma.sql`
      SELECT s.id, ${notCountedSql('s')} AS "notCounted" FROM session s WHERE s.task_id = ${taskId}::uuid`,
    )).map((row) => [row.id, row.notCounted]));
    // And the run history a dispatch hands the router.
    const history = await readRunHistory(s.prisma, target.ownerId, taskId);
    assert.equal(history.length, rows.length);

    for (const [index, [id, code]] of [...codeOf].entries()) {
      const harness = (HARNESS_FAILURE_CODES as readonly (string | null)[]).includes(code);
      assert.equal(byTs.get(id), harness ? 'harness' : null, `runNotCounted, ${code}`);
      assert.equal(budget.has(id), !harness, `countedFilter, ${code}`);
      assert.equal(bySql.get(id), harness, `notCountedSql, ${code}`);
      const inHistory = history.find((run) => run.ordinal === index + 1);
      assert.equal(inHistory?.notCounted ?? null, harness ? 'harness' : null, `readRunHistory, ${code}`);
    }
    assert.equal(budget.size, counted.length, 'the budget counts exactly the failures that are not Orbit\'s own');
  } finally {
    await s.db.$disconnect();
  }
});

test('the next run keeps its tier and its model after a HARNESS failure, and is one tier up after a failed check',
{ skip, timeout: 300_000 }, async () => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const s = connect();
  try {
    const { db } = s;
    const target = await fixture(db, 'tier');
    const taskId = await taskIn(db, target);
    const run1 = await runNow(s, target, taskId);
    assert.deepEqual({ level: (await routeOf(db, run1)).level, model: (await routeOf(db, run1)).model },
      { level: 'M', model: SONNET });

    // The engine process died under run 1: run 2 is what the task asked for, on the same model.
    await fail(db, run1, 'ENGINE_EXITED', 'kimi server exited during this turn (signal: killed)');
    const run2 = await runNow(s, target, taskId);
    const kept = await routeOf(db, run2);
    assert.deepEqual({ level: kept.level, model: kept.model, escalatedFrom: kept.escalatedFrom, priorFailures: kept.priorFailures },
      { level: 'M', model: SONNET, escalatedFrom: null, priorFailures: 0 });
    assert.ok(kept.reasons.includes("Run 1 failed on a fault of Orbit's own — not counted"), JSON.stringify(kept.reasons));
    assert.ok(!kept.reasons.some((reason) => /again: run 1 failed on it/.test(reason)), 'the model is not set aside either');

    // Run 2's task check disagreed: that one is the task's, and run 3 is one tier up.
    await fail(db, run2, 'CHECK_MISMATCH', CHECK_FAILED);
    const run3 = await runNow(s, target, taskId);
    const raised = await routeOf(db, run3);
    assert.deepEqual({ level: raised.level, model: raised.model, escalatedFrom: raised.escalatedFrom, priorFailures: raised.priorFailures },
      { level: 'L', model: OPUS, escalatedFrom: 'M', priorFailures: 1 });

    // Run 3 was lost with its runner, and run 4 to a start that timed out: neither climbs to XL, nor hides run 2.
    await fail(db, run3, 'RUNNER_LOST', 'runner offline');
    const run4 = await runNow(s, target, taskId);
    await fail(db, run4, 'ENGINE_START_TIMEOUT', 'failed to initialize codex app-server: context deadline exceeded');
    const run5 = await runNow(s, target, taskId);
    const still = await routeOf(db, run5);
    assert.deepEqual({ level: still.level, model: still.model, escalatedFrom: still.escalatedFrom, priorFailures: still.priorFailures },
      { level: 'L', model: OPUS, escalatedFrom: 'M', priorFailures: 1 });
    // The two faults since the failed check are each named; the walk back ends at the failure that counted.
    assert.deepEqual(still.reasons.filter((reason) => /not counted/.test(reason)), [
      "Run 4 failed on a fault of Orbit's own — not counted", "Run 3 failed on a fault of Orbit's own — not counted",
    ]);
  } finally {
    await s.db.$disconnect();
  }
});

test('the failure budget: a HARNESS failure is retried with no backoff and spends nothing, a failed check opens the '
  + 'first backoff window',
{ skip, timeout: 300_000 }, async () => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const s = connect();
  try {
    const { db } = s;
    const target = await fixture(db, 'budget');
    const taskId = await autoRunTask(db, target);
    await sweep(s);
    const run1 = await openRun(db, taskId);

    // Two faults of Orbit's own, each retried by the very next pass of the sweep: no window to wait out.
    await fail(db, run1.id, 'ENGINE_START_TIMEOUT');
    s.clock.now = new Date(run1.createdAt.getTime() + 1_000);
    await sweep(s);
    const run2 = await openRun(db, taskId);
    assert.notEqual(run2.id, run1.id, 'the HARNESS failure was held in a backoff window');
    assert.equal(await autoRunSkippedOf(s, target, taskId), null);
    await fail(db, run2.id, 'ENGINE_EXITED');
    s.clock.now = new Date(run2.createdAt.getTime() + 1_000);
    await sweep(s);
    const run3 = await openRun(db, taskId);
    assert.equal((await workRuns(db, taskId)).length, 3);

    // The third run's check disagrees. That is the first failure the budget counts, so the window it opens is the
    // first one: the two before it spent nothing.
    await fail(db, run3.id, 'CHECK_MISMATCH', CHECK_FAILED);
    const windowEnds = new Date(run3.createdAt.getTime() + AUTO_RUN_RETRY_BACKOFF_MS[0]);
    s.clock.now = new Date(windowEnds.getTime() - 1_000);
    await sweep(s);
    assert.equal((await workRuns(db, taskId)).length, 3, 'a failed check was retried inside its backoff window');
    const waiting = await autoRunSkippedOf(s, target, taskId);
    assert.deepEqual({ code: waiting?.code, retryAt: waiting?.retryAt }, { code: 'RETRY_BACKOFF', retryAt: windowEnds });

    s.clock.now = new Date(windowEnds.getTime() + 1_000);
    await sweep(s);
    assert.equal((await workRuns(db, taskId)).length, 4, 'not retried once the first window had passed');
    // And the retry the check earned is one tier up, where the two faults before it had raised nothing.
    const run4 = await openRun(db, taskId);
    const route = await routeOf(db, run4.id);
    assert.deepEqual({ level: route.level, escalatedFrom: route.escalatedFrom, priorFailures: route.priorFailures },
      { level: 'L', escalatedFrom: 'M', priorFailures: 1 });
  } finally {
    await s.db.$disconnect();
  }
});

test(`the third HARNESS failure in a row holds the task and tells its owner once; a run that fails otherwise breaks the row`,
{ skip, timeout: 300_000 }, async () => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const s = connect();
  try {
    const { db } = s;
    const target = await fixture(db, 'hold');
    const taskId = await autoRunTask(db, target);
    assert.equal(HARNESS_FAULTS_IN_A_ROW, 3);

    // Each fault but the last is followed by a new run at the next pass.
    let last = new Date();
    for (let fault = 1; fault <= HARNESS_FAULTS_IN_A_ROW; fault += 1) {
      await sweep(s);
      const run = await openRun(db, taskId);
      assert.equal((await workRuns(db, taskId)).length, fault, `fault ${fault - 1} was not followed by a run`);
      assert.equal((await holdComments(db, taskId)).length, 0, `held after ${fault - 1} faults`);
      await fail(db, run.id, 'RUNTIME_NOT_INITIALIZED', `the engine did not come up (start ${fault})`);
      last = run.createdAt;
      s.clock.now = new Date(last.getTime() + 1_000);
    }

    // The third: nothing starts, the read says why, and the owner is told.
    await sweep(s);
    assert.equal((await workRuns(db, taskId)).length, HARNESS_FAULTS_IN_A_ROW, 'a fourth run was started');
    const held = await autoRunSkippedOf(s, target, taskId);
    assert.deepEqual({ code: held?.code, retryAt: held?.retryAt ?? null }, { code: 'ORBIT_FAULTS_HELD', retryAt: null });
    assert.match(held?.requiredAction ?? '', /start the task by hand/);
    const [comment, ...more] = await holdComments(db, taskId);
    assert.deepEqual(more, []);
    assert.match(comment.body, /Held after 3 Orbit faults in a row \(recorded by Orbit\)/);
    assert.match(comment.body, /the engine did not come up \(start 3\)/, 'the comment carries the last fault\'s own words');
    assert.equal(s.alerts.length, 1);
    assert.deepEqual({ ownerId: s.alerts[0].ownerId, title: s.alerts[0].title },
      { ownerId: target.ownerId, title: 'Task held after 3 Orbit faults' });
    assert.match(s.alerts[0].message, new RegExp(`"${target.label} task" stopped on a fault of Orbit's own 3 times in a row`));

    // Once: the sweep reads the held task again every minute, and a day on.
    await sweep(s);
    s.clock.now = new Date(last.getTime() + 24 * 60 * 60_000);
    await sweep(s);
    assert.equal((await workRuns(db, taskId)).length, HARNESS_FAULTS_IN_A_ROW, 'the hold did not last');
    assert.equal((await holdComments(db, taskId)).length, 1, 'the hold was recorded again');
    assert.equal(s.alerts.length, 1, 'the owner was alerted again');
    assert.equal((await autoRunSkippedOf(s, target, taskId))?.code, 'ORBIT_FAULTS_HELD');

    // What the hold leaves to a person still works. That run's check disagrees, which is a failure of the task: the
    // row of faults is broken, and the task is back under the ordinary backoff.
    const byHand = await runNow(s, target, taskId);
    assert.equal(await autoRunSkippedOf(s, target, taskId), null, 'a run in flight is not a held task');
    await fail(db, byHand, 'CHECK_MISMATCH', CHECK_FAILED);
    const window = (await workRuns(db, taskId)).at(-1)!.createdAt.getTime() + AUTO_RUN_RETRY_BACKOFF_MS[0];
    s.clock.now = new Date(window - 1_000);
    const waiting = await autoRunSkippedOf(s, target, taskId);
    assert.deepEqual({ code: waiting?.code, retryAt: waiting?.retryAt }, { code: 'RETRY_BACKOFF', retryAt: new Date(window) });
    s.clock.now = new Date(window + 1_000);
    await sweep(s);
    assert.equal((await workRuns(db, taskId)).length, HARNESS_FAULTS_IN_A_ROW + 2, 'the sweep did not take the task up again');
    assert.equal((await holdComments(db, taskId)).length, 1);
    assert.equal(s.alerts.length, 1);
  } finally {
    await s.db.$disconnect();
  }
});
