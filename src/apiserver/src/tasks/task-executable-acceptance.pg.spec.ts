/**
 * EXECUTABLE end to end through turnComplete and dequeueTurn. Only a real mismatch fails.
 * Destructive: COORDINATOR_PG_URL must name the disposable database accepted by the safety guard.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { RunEventType, RunStatus as SharedRunStatus, sessionFailureReason } from '@orbit/shared';
import { Client } from 'pg';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { EXECUTABLE_ACCEPTANCE_UNAVAILABLE_SIGNAL_CODE } from './reclaim-stalled-task';
import { queueDueAcceptanceRetries } from './acceptance-retry';
import { SessionsService } from '../sessions/sessions.service';
import { TaskRerunCheckService } from './task-rerun-check.service';
import { TasksService } from './tasks.service';
import '../test-support/dequeue-under-lease';
import { wordOf } from '../test-support/session-word';

import { assertFailedRunFiled, seedFailedTaskRun } from '../test-support/failed-task-run';

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

interface Fixture {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  taskId: string;
  sessionId: string;
  messageTurnId: string;
}

function controller(db: PrismaClient, tasks?: TasksService): RunnerApiController {
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const realtime = {
    publishSessionUpdated: () => undefined,
    publishTaskChanged: () => undefined,
    publishQueuedTurnsChanged: () => undefined,
    markRunnerChanged: () => undefined,
    publish: () => undefined,
    notifyInbox: () => undefined,
    waitForNotice: async () => undefined,
  } as unknown as RealtimeService;
  const prisma = db as unknown as PrismaService;
  return new RunnerApiController(
    prisma,
    queue,
    realtime,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
    undefined,
    undefined,
    tasks,
  );
}

function tasksService(db: PrismaClient): TasksService {
  return new TasksService(
    db as unknown as PrismaService,
    { create: () => { throw new Error('this fixture never dispatches through TasksService'); } } as never,
    {
      publishSessionUpdated: () => undefined,
      publishSessionLifecycleChanged: () => undefined,
      requestCancel: () => undefined,
      notifyInbox: () => undefined,
      publishForUser: () => undefined,
      publishTaskChanged: () => undefined,
    } as never,
  );
}

async function empty(client: Client): Promise<void> {
  await verifyCoordinatorPgIdentity(client);
  await client.query(`
    TRUNCATE "task", "session", "workspace", "runner", "project_runtime", "project", "user"
    RESTART IDENTITY CASCADE
  `);
}

async function fixture(
  db: PrismaClient,
  label: string,
  acceptance: { command: string; expectedExitCode: number } | null,
  projectBound = false,
): Promise<Fixture> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const sessionId = randomUUID();
  const messageTurnId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@t10.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: { id: runnerId, ownerId, name: `${label}-runner`, tokenHash: 'x', status: RunnerStatus.ONLINE },
  });
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true },
  });
  const projectId = projectBound ? randomUUID() : undefined;
  if (projectId) {
    await db.project.create({ data: { id: projectId, ownerId, title: `${label}-project` } });
    await db.projectRuntime.upsert({
      where: { projectId },
      create: { projectId },
      update: {},
    });
  }
  const declared = await tasksService(db).create(ownerId, {
    title: label,
    assigneeId: workspaceId,
    projectId,
    acceptanceCommand: acceptance?.command,
    acceptanceExpectedExitCode: acceptance?.expectedExitCode,
  });
  const taskId = declared.id;
  assert.equal(declared.acceptanceCommand, acceptance?.command ?? null);
  assert.equal(declared.acceptanceExpectedExitCode, acceptance?.expectedExitCode ?? null);
  assert.equal(
    declared.status,
    TaskStatus.OPEN,
    'dispatch does not invent an interim status before the criterion has an input',
  );
  await db.session.create({
    data: {
      id: sessionId,
      ownerId,
      creatorId: ownerId,
      taskId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: label,
      prompt: label,
      provider: 'claude',
      turnState: 'IN_FLIGHT',
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
    },
  });
  await db.conversationTurn.create({
    data: {
      id: messageTurnId,
      sessionId,
      seq: 1,
      clientTurnId: `message:${messageTurnId}`,
      kind: 'message',
      content: 'execute the task',
      status: 'IN_FLIGHT',
      // What `dequeueTurn` writes when it hands this turn to a runner: the claim and the
      // delivery are one UPDATE. `turnComplete`'s idempotency ack is keyed on `delivered_at`
      // IS NOT NULL — a turn put back in the queue is no longer out on a delivery, so a
      // retried completion for it matches nothing. A fixture that claimed the status without
      // the delivery was never in the state the real one is in, and the completion was
      // discarded before any of this file's subject ran.
      deliveredAt: new Date(),
    },
  });
  // The engine's reply, which is what makes this turn ANSWERED rather than requeued: the
  // completion boundary asks the transcript for an assistant/result event under the turn, and a
  // message turn with none is put back in the queue instead (see
  // `turn-complete-unanswered.pg.spec.ts`). A replied-to turn that then completed is the
  // ordinary shape these fixtures simulate.
  await db.runEvent.create({
    data: {
      sessionId, seq: 1000, type: RunEventType.ASSISTANT,
      payload: { text: 'the work is done' }, turnId: messageTurnId,
    },
  });

  return { ownerId, runnerId, workspaceId, taskId, sessionId, messageTurnId };
}

async function finishMessage(api: RunnerApiController, f: Fixture): Promise<void> {
  const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, {
    turnId: f.messageTurnId,
    status: SharedRunStatus.SUCCEEDED,
  });
  assert.deepEqual(result, { ok: true, status: RunStatus.RUNNING });
}

async function dequeueAcceptance(api: RunnerApiController, f: Fixture) {
  const next = await (api as unknown as {
    dequeueTurn: (
      sessionId: string,
      runnerId: string,
      leaseGeneration: string | null,
    ) => Promise<{ turnId: string; kind: string; content?: string; taskAcceptance?: boolean } | null>;
  }).dequeueTurn(f.sessionId, f.runnerId, null);
  assert.ok(next);
  assert.equal(next.kind, 'shell');
  assert.equal(next.taskAcceptance, true);
  return next;
}

suite('the declaration is stored, editable, clearable and still enforced as a pair', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  const tasks = tasksService(db);
  // Filed under a project, because clearing the pair below re-resolves the criterion to
  // EVIDENCE_JUDGMENT and that criterion is declared against a project's stated standard.
  // What this case is about — the pair is stored, editable and clearable together — is
  // unchanged by where the task lives.
  const f = await fixture(
    db, 'declaration', { command: 'test -f package.json', expectedExitCode: 0 }, true,
  );
  const stored = await db.task.findUniqueOrThrow({ where: { id: f.taskId } });
  assert.equal(stored.completionCriterion, 'EXECUTABLE');
  assert.equal(stored.acceptanceCommand, 'test -f package.json');
  assert.equal(stored.acceptanceExpectedExitCode, 0);

  // Half a declaration is still refused: the pair is the fact, and the CHECK that says so is
  // 0177's, which this change did not touch.
  await assert.rejects(
    tasks.create(f.ownerId, { title: 'half declaration', acceptanceCommand: 'true' }),
    /acceptanceCommand and acceptanceExpectedExitCode must be set or cleared together/,
  );
  await assert.rejects(
    sql.query(`UPDATE "task" SET "acceptance_expected_exit_code" = NULL WHERE "id" = $1`,
      [f.taskId]),
    /task_executable_acceptance_pair/,
    'raw SQL cannot leave a task with one half of the pair either',
  );

  // Editable, and clearable together.
  const edited = await tasks.update(f.ownerId, f.taskId, {
    acceptanceCommand: 'npm run build',
    acceptanceExpectedExitCode: 0,
  });
  assert.equal(edited.acceptanceCommand, 'npm run build');
  assert.equal(edited.acceptanceExpectedExitCode, 0);
  // Clearing the pair MOVES the criterion, so since 2026-09-05 it costs a sentence: the door in
  // `task-completion-criterion-change-guard.ts` is judged on the criterion a write LANDS on, and
  // this write lands on EVIDENCE_JUDGMENT without ever naming it. Saying why is the whole price.
  const cleared = await tasks.update(f.ownerId, f.taskId, {
    acceptanceCommand: null,
    acceptanceExpectedExitCode: null,
    completionCriterionOverrideReason:
      'The command is being withdrawn, so EXECUTABLE has nothing left to run and this task '
      + 'settles on its evidence instead.',
  });
  assert.equal(cleared.acceptanceCommand, null);
  assert.equal(cleared.acceptanceExpectedExitCode, null);
  // Clearing the pair re-resolves the criterion, exactly as it did before this change: an
  // undeclared task is EVIDENCE_JUDGMENT. That is `resolveTaskCompletionCriterion`'s pre-existing
  // compatibility rule and was not this removal's to alter — worth pinning, because "the
  // declaration is preserved" must not quietly become "the criterion is frozen".
  assert.equal(cleared.completionCriterion, 'EVIDENCE_JUDGMENT');
  const redeclared = await tasks.update(f.ownerId, f.taskId, {
    completionCriterion: 'EXECUTABLE',
    acceptanceCommand: 'test -f package.json',
    acceptanceExpectedExitCode: 0,
    completionCriterionOverrideReason: 'The command is back, and it is what settles this task.',
  });
  assert.equal(redeclared.completionCriterion, 'EXECUTABLE');
  assert.equal(redeclared.acceptanceCommand, 'test -f package.json');

  // And the machinery that used to consume it is gone from this database entirely.
  const relations = await sql.query<{ relname: string }>(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname IN (
       'task_judgment_request', 'task_executable_judgment_result', 'task_judgment_inbox_item',
       'task_judgment_push_delivery', 'task_judgment_backfill_batch')
  `);
  assert.deepEqual(relations.rows, []);
});

suite('a matching exit code derives DONE and records one round', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  const f = await fixture(db, 'open-true', { command: 'true', expectedExitCode: 0 }, true);
  const api = controller(db);
  await finishMessage(api, f);
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.OPEN);

  // The turn is still queued FROM the declaration: the command an agent sees is the one stored.
  const acceptance = await dequeueAcceptance(api, f);
  assert.equal(acceptance.content, 'true');

  // The same bash contract the runner uses. `true` is genuinely executed and reported back.
  const shell = spawnSync('bash', ['-lc', acceptance.content!], { encoding: 'utf8' });
  assert.equal(shell.error, undefined);
  assert.equal(shell.status, 0);
  const request = {
    turnId: acceptance.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: shell.status!,
    shellOutput: `${shell.stdout}${shell.stderr}`,
  };
  // "不需要实际记录数据" is the account owner's whole instruction, so this is checked against the
  // catalog rather than against a list somebody has to remember to extend: every table in the
  // database is counted before and after, and NONE of them may gain a row. A list of table names
  // would go stale the first time a well-meaning repair added a seventh place to write to.
  //
  // One table is not the judgment's, and is named rather than excused by a filter:
  // `project_task_status_count` is the denormalized per-project count 0282 maintains with a
  // trigger on `task`. This case's task is filed under a project (the declaration has to be, see
  // `fixture`), so the DONE above fires that trigger and the project's DONE counter is born —
  // the platform's own bookkeeping, on the same write. It is pinned to exactly the one row it
  // should be rather than dropped from the census, so a judgment that wrote a second row here —
  // or anything else about the counter moving — still fails this case.
  //
  // The second is `task_acceptance_round` (migration 1672, bef707e934): since 2026-11-26 the first
  // ACK of a reserved acceptance turn records the round — the turn, its exit code — beside the
  // comparison, on purpose, so the task detail can list one round per run. It is pinned to exactly
  // one row for the same reason: a second row, or any other table, still fails this case.
  const census = async (): Promise<Map<string, number>> => {
    const tables = (await sql.query<{ name: string }>(`
      SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows.map((row) => row.name);
    const counted = new Map<string, number>();
    for (const name of tables) {
      const rows = await sql.query<{ n: string }>(`SELECT count(*)::text AS n FROM "${name}"`);
      counted.set(name, Number(rows.rows[0].n));
    }
    return counted;
  };
  const rowsBefore = await census();
  const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, request);
  const rowsAfter = await census();
  const grew = [...rowsAfter].filter(([name, n]) => n > (rowsBefore.get(name) ?? 0))
    .map(([name, n]) => `${name}: ${rowsBefore.get(name)} -> ${n}`);
  // Exactly one table moved, and it is the one named above. Asserted as a pair rather than as
  // "everything grew by nothing": a filter that simply dropped this table from the census would
  // stop seeing a judgment that wrote a SECOND row into it, or into any other table that appeared
  // later, which is the whole failure this case exists to catch.
  const grewTables = grew.map((entry) => entry.split(':')[0]);
  assert.deepEqual(grewTables, ['project_task_status_count', 'task_acceptance_round'],
    'the judgment recorded a row somewhere beyond the counter and its one acceptance round');
  assert.equal((rowsAfter.get('task_acceptance_round') ?? 0) - (rowsBefore.get('task_acceptance_round') ?? 0), 1,
    'one acceptance round, recorded once, for the one turn that ran the command');
  const counterDelta = (rowsAfter.get('project_task_status_count') ?? 0)
    - (rowsBefore.get('project_task_status_count') ?? 0);
  assert.equal(counterDelta, 1,
    'the project\'s counter must move by exactly the one task this derivation settled — one more '
    + 'would be a second write the judgment made, none at all would mean the DONE never reached '
    + 'the task row 0282\'s trigger watches');
  assert.deepEqual([...rowsBefore.keys()], [...rowsAfter.keys()],
    'the judgment created a table');
  // The session parks rather than failing: the comparison agreed, so nothing about this run went
  // wrong. Before this change every reserved acceptance turn ended RunStatus.FAILED.
  assert.deepEqual(result, { ok: true, status: RunStatus.AWAITING_INPUT });

  const after = await db.task.findUniqueOrThrow({ where: { id: f.taskId } });
  assert.equal(after.status, TaskStatus.DONE,
    'exit 0 against expected 0 is the whole criterion, and it derives DONE');
  assert.equal(after.acceptanceCommand, 'true', 'and the declaration is untouched by the attempt');
  assert.equal(after.acceptanceExpectedExitCode, 0);
  assert.equal(after.completionCriterion, 'EXECUTABLE');

  // The needs-human signal is NOT on this path any more. It guards a turn that produced nothing
  // comparable, and this one produced a 0; a comment here would mean the comparison did not run.
  assert.deepEqual(await db.taskComment.findMany({ where: { taskId: f.taskId } }), []);

  // The one place either number survives is `session.error`, and only on the failing side —
  // an UPDATE of a column that already existed, on the run's own row. Here it stays null.
  assert.equal((await db.session.findUniqueOrThrow({ where: { id: f.sessionId } })).error, null);

  // Replay: the compare-and-set is the idempotency boundary, so a retried callback finds the task
  // no longer in a pending status and changes nothing.
  await api.turnComplete({ id: f.runnerId }, f.sessionId, request);
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.DONE);
  assert.equal(await db.taskComment.count({ where: { taskId: f.taskId } }), 0);
});

suite('a matching acceptance exit code files earlier released failed runs', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  const f = await fixture(db, 'file-after-acceptance', { command: 'true', expectedExitCode: 0 }, true);
  const failed = await seedFailedTaskRun(db, f);
  const api = controller(db, tasksService(db));
  await finishMessage(api, f);
  const acceptance = await dequeueAcceptance(api, f);
  await api.turnComplete({ id: f.runnerId }, f.sessionId, {
    turnId: acceptance.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: 0,
  });
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.DONE);
  await assertFailedRunFiled(db, failed);
});

suite('a different exit code from a legacy runner derives FAILED', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  const f = await fixture(db, 'exit-seven', { command: 'exit 7', expectedExitCode: 0 });
  const api = controller(db);
  await finishMessage(api, f);
  const acceptance = await dequeueAcceptance(api, f);
  // What the run had going when the acceptance round disagreed with it: a runner-hosted job, which
  // outlives the engine that launched it and so is still up while its session ends. The drain that
  // ends it reports seconds from now, into a session this completion has just made non-OPEN, where
  // the events endpoint refuses it. Nothing else would retire these ids (CLEARED_RUNNING_WORK).
  await db.session.update({
    where: { id: f.sessionId },
    data: {
      runningBgShells: ['bgj_0000000000e1'],
      runningBgJobs: ['bgj_0000000000e1'],
      runningBgJobActivity: { bgj_0000000000e1: Date.now() - 1_000 },
      runningSubagents: ['call_00000000e1'],
    },
  });
  // Genuinely executed, exactly as the runner would.
  const shell = spawnSync('bash', ['-lc', acceptance.content!], { encoding: 'utf8' });
  assert.equal(shell.status, 7);
  const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, {
    turnId: acceptance.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: shell.status!,
    shellOutput: `${shell.stdout}${shell.stderr}`,
  });
  assert.deepEqual(result, { ok: true, status: RunStatus.FAILED });
  assert.equal(
    (await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status,
    TaskStatus.FAILED,
    'a comparable, mismatching exit code is the conservative FAILED',
  );
  // Not the unavailable signal: the command was compared, it simply disagreed. A comment here
  // would say the opposite of what happened.
  assert.deepEqual(await db.taskComment.findMany({ where: { taskId: f.taskId } }), []);
  // Where the failure IS legible, and the only place either number is written: the run's own
  // error string. That is the "diagnosis moves to the session" the owner accepted.
  const session = await db.session.findUniqueOrThrow({ where: { id: f.sessionId } });
  assert.equal(wordOf(session), RunStatus.FAILED);
  assert.equal(session.error, 'acceptance command exited 7; expected 0');
  // And the run's end takes its running work with it, in the write that ends it. The session is
  // not live any more, so it has no live background process — the same rule the tray derives from
  // (`classifyShellStatus`: no terminal notification on an ended session is not running). Left
  // standing, the row reads "Background process running…" for the rest of its life, over a process
  // that is gone: production sessions failed by a disagreeing acceptance round looked exactly so.
  assert.deepEqual(
    {
      runningBgShells: session.runningBgShells,
      runningBgJobs: session.runningBgJobs,
      runningBgJobActivity: session.runningBgJobActivity,
      runningSubagents: session.runningSubagents,
    },
    { runningBgShells: [], runningBgJobs: [], runningBgJobActivity: {}, runningSubagents: [] },
  );
});

suite('the DONE fence is what the derived status passes through, and it still refuses others',
  async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL });
    await sql.connect();
    const db = prismaClientFor(URL!);
    t.after(async () => {
      await db.$disconnect();
      await sql.end();
    });
    await empty(sql);

    // 0193's trigger is a BEFORE UPDATE on `task` and 0228 left EXECUTABLE with no lane through
    // it, so the restored comparison would have been rolled back one statement after it ran.
    // 0230 checks the declaration. The acceptance round is written after the guarded status change.
    const f = await fixture(db, 'fence', { command: 'true', expectedExitCode: 0 });
    await sql.query(`UPDATE "task" SET "status" = 'DONE' WHERE "id" = $1::uuid`, [f.taskId]);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status,
      TaskStatus.DONE);

    // An EVIDENCE_JUDGMENT task is still refused: this migration added ONE lane and none of the
    // others moved. (i) — EVIDENCE_JUDGMENT was not restored by the side door either.
    const other = await fixture(db, 'fence-evidence', null);
    await assert.rejects(
      sql.query(`UPDATE "task" SET "status" = 'DONE' WHERE "id" = $1::uuid`, [other.taskId]),
      /TASK_DONE_CANONICAL_FACT_REQUIRED/,
      'a task with no canonical fact and no executable declaration is still refused',
    );
  });

suite('an acceptance turn without a comparable shell result emits a needs-human signal', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  // The signal was kept, and this is the case it was kept FOR: `shellExitCode` absent means no
  // comparison happened, so FAILED would assert something about a command that never reported.
  const f = await fixture(db, 'missing-shell-result', { command: 'true', expectedExitCode: 0 });
  const api = controller(db);
  await finishMessage(api, f);
  const acceptance = await dequeueAcceptance(api, f);
  const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, {
    turnId: acceptance.turnId,
    status: SharedRunStatus.FAILED,
    subtype: 'shell',
    result: 'runner did not return shellExitCode/shellOutput',
  });

  assert.deepEqual(result, { ok: true, status: RunStatus.FAILED });
  assert.equal(
    (await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status,
    TaskStatus.OPEN,
    'a transport failure is not a criterion result and cannot guess Task FAILED',
  );
  const comments = await db.taskComment.findMany({ where: { taskId: f.taskId } });
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /Needs a person: EXECUTABLE acceptance could not be decided/);
  assert.match(comments[0].body, /Command: true[\s\S]*Expected exit code: 0/);
  assert.match(comments[0].body, /runner did not return shellExitCode\/shellOutput/);
  assert.match(comments[0].body, new RegExp(EXECUTABLE_ACCEPTANCE_UNAVAILABLE_SIGNAL_CODE));

  await api.turnComplete({ id: f.runnerId }, f.sessionId, {
    turnId: acceptance.turnId,
    status: SharedRunStatus.FAILED,
    subtype: 'shell',
    result: 'runner did not return shellExitCode/shellOutput',
  });
  assert.equal(
    await db.taskComment.count({ where: { taskId: f.taskId } }),
    1,
    'a retried turn-complete cannot duplicate the signal',
  );
});

suite('a SUCCEEDED acceptance turn that omits the exit code also reaches the signal', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  // The rolling-upgrade shape: a runner old enough to complete the turn successfully without
  // sending `shellExitCode`. The comparison has one side and therefore does not happen; the task
  // must not be guessed either way.
  const f = await fixture(db, 'no-exit-code', { command: 'true', expectedExitCode: 0 });
  const api = controller(db);
  await finishMessage(api, f);
  const acceptance = await dequeueAcceptance(api, f);
  const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, {
    turnId: acceptance.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellOutput: '',
  });
  assert.deepEqual(result, { ok: true, status: RunStatus.FAILED });
  assert.equal(
    (await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status,
    TaskStatus.OPEN,
    'no exit code is not a status: the task stays actionable rather than being guessed',
  );
  const comments = await db.taskComment.findMany({ where: { taskId: f.taskId } });
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, new RegExp(EXECUTABLE_ACCEPTANCE_UNAVAILABLE_SIGNAL_CODE));
  // What is stored says what happened: the declaration did not move, the runner reported no code.
  const sentence = 'The runner is too old to report the exit code of the acceptance command, so the check could not be decided. Update the runner.';
  assert.ok(comments[0].body.includes(sentence), comments[0].body);
  const session = await db.session.findUniqueOrThrow({ where: { id: f.sessionId } });
  assert.equal(session.error, sentence);
  assert.equal(session.failureCode, 'RUNNER_TOO_OLD');
  assert.equal(sessionFailureReason(session)?.class, 'SETUP');
  const turn = await db.conversationTurn.findUniqueOrThrow({ where: { id: acceptance.turnId } });
  assert.deepEqual([turn.outcome, turn.error, turn.failureCode], ['FAILED', sentence, 'RUNNER_TOO_OLD']);
  assert.equal(await db.conversationTurn.count({ where: { sessionId: f.sessionId, status: 'PENDING' } }), 0);
});

suite('a declaration edited while its check runs: the old result decides nothing and the current check runs', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);
  const api = controller(db);
  const NEW = { acceptanceCommand: 'npm run check', acceptanceExpectedExitCode: 3 };

  /** A run whose check of `true`, expecting 0, is out on the runner. */
  async function checking(label: string, projectBound = false) {
    const f = await fixture(db, label, { command: 'true', expectedExitCode: 0 }, projectBound);
    await finishMessage(api, f);
    return { f, old: await dequeueAcceptance(api, f) };
  }
  const edit = (f: Fixture, data: Record<string, unknown>) => tasksService(db).update(f.ownerId, f.taskId, data as never);
  const report = (f: Fixture, turnId: string, body: Record<string, unknown>) =>
    api.turnComplete({ id: f.runnerId }, f.sessionId, {
      turnId, status: SharedRunStatus.SUCCEEDED, subtype: 'shell', shellOutput: '', ...body,
    } as never);
  const statusOf = async (f: Fixture) => (await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status;
  const pending = (f: Fixture) => db.conversationTurn.findMany({
    where: { sessionId: f.sessionId, status: 'PENDING' }, orderBy: { seq: 'asc' },
  });
  /** The discarded result left the task, the session and its turn unharmed, and its round on the record. */
  async function assertDiscarded(f: Fixture, turnId: string, word: RunStatus) {
    assert.equal(await statusOf(f), TaskStatus.OPEN, 'the old result does not move the task');
    const session = await db.session.findUniqueOrThrow({ where: { id: f.sessionId } });
    assert.equal(wordOf(session), word);
    assert.deepEqual(
      [session.lastTurnOutcome, session.error, session.failureCode, session.checkUnavailable],
      ['ANSWERED', null, null, false],
    );
    const turn = await db.conversationTurn.findUniqueOrThrow({ where: { id: turnId } });
    assert.deepEqual([turn.status, turn.outcome, turn.error], ['ANSWERED', 'ANSWERED', null]);
    const round = await db.taskAcceptanceRound.findUniqueOrThrow({ where: { turnId } });
    assert.deepEqual([round.retryAt, round.needsAction], [null, false]);
    assert.equal(await db.taskComment.count({ where: { taskId: f.taskId } }), 0, 'nobody is asked to act');
    assert.equal(await db.projectOpenItem.count({ where: { taskId: f.taskId } }), 0);
  }
  /** Exactly one check is queued: `command`, expecting `code`. */
  async function assertOneCheckQueued(f: Fixture, command: string, code: number) {
    const queued = await pending(f);
    assert.deepEqual(queued.map((turn) => [turn.kind, turn.content]), [['shell', command]]);
    assert.match(queued[0].clientTurnId, new RegExp(`:${code}$`), 'it is bound to the current expected code');
    return queued[0];
  }

  for (const oldExit of [0, 1]) {
    for (const newExit of [3, 0]) {
      await t.test(`the old check exits ${oldExit}, then the new one ${newExit}`, async () => {
        const { f, old } = await checking(`edited-${oldExit}-${newExit}`);
        await edit(f, NEW);
        const answer = await report(f, old.turnId, { shellExitCode: oldExit, acceptanceEndReason: 'exited' });
        assert.deepEqual(answer, { ok: true, status: RunStatus.RUNNING });
        await assertDiscarded(f, old.turnId, RunStatus.RUNNING);
        const queued = await assertOneCheckQueued(f, NEW.acceptanceCommand, 3);
        // The runner re-posts a completion whose answer it lost: no second check.
        await report(f, old.turnId, { shellExitCode: oldExit, acceptanceEndReason: 'exited' });
        assert.equal((await assertOneCheckQueued(f, NEW.acceptanceCommand, 3)).id, queued.id);

        const current = await dequeueAcceptance(api, f);
        assert.equal(current.turnId, queued.id);
        assert.equal(current.content, NEW.acceptanceCommand);
        await report(f, current.turnId, { shellExitCode: newExit, acceptanceEndReason: 'exited' });
        assert.equal(await statusOf(f), newExit === 3 ? TaskStatus.DONE : TaskStatus.FAILED, 'the new result decides');
        assert.deepEqual(await pending(f), [], 'and with no further edit nothing more is queued');
        const rounds = await db.taskAcceptanceRound.findMany({ where: { taskId: f.taskId }, orderBy: { finishedAt: 'asc' } });
        assert.deepEqual(rounds.map((r) => [r.exitCode, r.expectedExitCode]), [[oldExit, 0], [newExit, 3]]);
      });
    }
  }

  await t.test('only the expected exit code is edited', async () => {
    const { f, old } = await checking('edited-code');
    await edit(f, { acceptanceCommand: 'true', acceptanceExpectedExitCode: 3 });
    await report(f, old.turnId, { shellExitCode: 0 });
    await assertDiscarded(f, old.turnId, RunStatus.RUNNING);
    await assertOneCheckQueued(f, 'true', 3);
  });

  await t.test('the old check reports no exit code, or reports FAILED: there is still a current check to run', async () => {
    for (const [label, body] of [
      ['no-code', {}],
      ['reported-failed', { status: SharedRunStatus.FAILED, result: 'runner did not return shellExitCode' }],
    ] as const) {
      const { f, old } = await checking(`edited-${label}`);
      await edit(f, NEW);
      await report(f, old.turnId, body);
      await assertDiscarded(f, old.turnId, RunStatus.RUNNING);
      await assertOneCheckQueued(f, NEW.acceptanceCommand, 3);
    }
  });

  await t.test('edited again while the rerun runs: one more check, and only for that edit', async () => {
    const { f, old } = await checking('edited-twice');
    await edit(f, NEW);
    await report(f, old.turnId, { shellExitCode: 0 });
    const second = await dequeueAcceptance(api, f);
    await edit(f, { acceptanceCommand: 'npm run check:all', acceptanceExpectedExitCode: 0 });
    // What the second declaration asked for, which is no longer the question.
    await report(f, second.turnId, { shellExitCode: 3 });
    await assertDiscarded(f, second.turnId, RunStatus.RUNNING);
    await assertOneCheckQueued(f, 'npm run check:all', 0);
    const third = await dequeueAcceptance(api, f);
    await report(f, third.turnId, { shellExitCode: 0 });
    assert.equal(await statusOf(f), TaskStatus.DONE);
    assert.equal(await db.taskAcceptanceRound.count({ where: { taskId: f.taskId } }), 3);
    assert.deepEqual(await pending(f), []);
  });

  await t.test('edited and edited back while the check runs: its result is the current one', async () => {
    const { f, old } = await checking('edited-back');
    await edit(f, NEW);
    await edit(f, { acceptanceCommand: 'true', acceptanceExpectedExitCode: 0 });
    await report(f, old.turnId, { shellExitCode: 0 });
    assert.equal(await statusOf(f), TaskStatus.DONE);
    assert.deepEqual(await pending(f), []);
  });

  await t.test('a message sent while the check ran queues the current check itself when it is answered', async () => {
    const { f, old } = await checking('edited-with-message');
    await edit(f, NEW);
    const messageId = randomUUID();
    await db.conversationTurn.create({
      data: {
        id: messageId, sessionId: f.sessionId, seq: 3, clientTurnId: `message:${messageId}`, kind: 'message',
        content: 'I changed the check', status: 'PENDING',
      },
    });
    await report(f, old.turnId, { shellExitCode: 1 });
    await assertDiscarded(f, old.turnId, RunStatus.RUNNING);
    assert.deepEqual((await pending(f)).map((turn) => turn.id), [messageId], 'no check ahead of the message');
    await db.conversationTurn.update({ where: { id: messageId }, data: { status: 'IN_FLIGHT', deliveredAt: new Date() } });
    await db.runEvent.create({
      data: { sessionId: f.sessionId, seq: 2000, type: RunEventType.ASSISTANT, payload: { text: 'ok' }, turnId: messageId },
    });
    await api.turnComplete({ id: f.runnerId }, f.sessionId, { turnId: messageId, status: SharedRunStatus.SUCCEEDED });
    await assertOneCheckQueued(f, NEW.acceptanceCommand, 3);
  });

  for (const oldExit of [0, 1]) {
    await t.test(`the command removed while the check ran (exit ${oldExit}): the run rests and nothing is queued`, async () => {
      const { f, old } = await checking(`removed-${oldExit}`, true);
      const cleared = await edit(f, {
        acceptanceCommand: null, acceptanceExpectedExitCode: null,
        completionCriterionOverrideReason: 'The command is withdrawn; this task settles on its evidence.',
      });
      assert.equal(cleared.completionCriterion, 'EVIDENCE_JUDGMENT');
      const answer = await report(f, old.turnId, { shellExitCode: oldExit });
      assert.deepEqual(answer, { ok: true, status: RunStatus.AWAITING_INPUT });
      await assertDiscarded(f, old.turnId, RunStatus.AWAITING_INPUT);
      assert.deepEqual(await pending(f), []);
    });

    await t.test(`the criterion changed while the check ran (exit ${oldExit}): the run rests and nothing is queued`, async () => {
      const { f, old } = await checking(`criterion-${oldExit}`);
      const changed = await edit(f, {
        completionCriterion: 'OWNER_CONFIRMED', acceptanceCommand: null, acceptanceExpectedExitCode: null,
        completionCriterionOverrideReason: 'The owner decides this one.',
        ownerConfirmationReason: 'OWNER_TRADE_OFF',
      });
      assert.equal(changed.completionCriterion, 'OWNER_CONFIRMED');
      const answer = await report(f, old.turnId, { shellExitCode: oldExit });
      assert.deepEqual(answer, { ok: true, status: RunStatus.AWAITING_INPUT });
      await assertDiscarded(f, old.turnId, RunStatus.AWAITING_INPUT);
      assert.deepEqual(await pending(f), []);
    });
  }

  await t.test('the task moved to another project while its result waited: refused whole, and decided when re-posted', async () => {
    const { f, old } = await checking('moved-project', true);
    const { projectId } = await db.task.findUniqueOrThrow({ where: { id: f.taskId } });
    const other = await db.project.create({ data: { ownerId: f.ownerId, title: 'other' } });
    await sql.query('BEGIN');
    await sql.query(`SELECT 1 FROM "project" WHERE "id" = $1::uuid FOR UPDATE`, [projectId]);
    const posted = report(f, old.turnId, { shellExitCode: 0 }).then(() => null, (error: unknown) => error);
    // It has read the task's project and waits for that row.
    for (let i = 0; ; i++) {
      const waiting = await db.$queryRaw<unknown[]>`SELECT 1 FROM pg_locks WHERE NOT granted`;
      if (waiting.length) break;
      assert.ok(i < 100, 'the completion never waited for the project row');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // A task with a live run moves only on the owner's confirmation (TASK_CLAIMED_PROJECT_MOVE); the move is what matters.
    await sql.query('SET LOCAL session_replication_role = replica');
    await sql.query(`UPDATE "task" SET "project_id" = $2::uuid WHERE "id" = $1::uuid`, [f.taskId, other.id]);
    await sql.query('COMMIT');
    const refused = await posted as { getStatus?: () => number } | null;
    assert.equal(refused?.getStatus?.(), 503, String(refused));
    assert.equal(await statusOf(f), TaskStatus.OPEN);
    assert.equal(await db.taskAcceptanceRound.count({ where: { taskId: f.taskId } }), 0);
    await report(f, old.turnId, { shellExitCode: 0 });
    assert.equal(await statusOf(f), TaskStatus.DONE);
  });
});

suite('a task with no command keeps the pre-T10 turn-complete behaviour', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  const f = await fixture(db, 'no-command', null);
  const api = controller(db);
  const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, {
    turnId: f.messageTurnId,
    status: SharedRunStatus.SUCCEEDED,
  });
  assert.deepEqual(result, { ok: true, status: RunStatus.AWAITING_INPUT });
  assert.equal(
    await db.conversationTurn.count({ where: { sessionId: f.sessionId, kind: 'shell' } }),
    0,
  );
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.OPEN);
});

suite('environment endings leave the task pending and retry only the check', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);
  const api = controller(db);
  const silent = new Proxy({}, { get: (_, key) => key === 'then' ? undefined : () => undefined });
  const sessions = new SessionsService(db as never, silent as never, silent as never);
  const sweep = (now: Date) => queueDueAcceptanceRetries(db as never, sessions, {
    warn: (message: string) => assert.fail(message),
  }, now);

  for (const reason of ['killed_memory', 'killed_signal', 'start_failed', 'budget', 'tool_missing'] as const) {
    await t.test(reason, async () => {
      const project = reason !== 'tool_missing';
      const f = await fixture(db, reason, { command: 'true', expectedExitCode: 0 }, project);
      await finishMessage(api, f);
      const delays = reason === 'budget' || reason === 'tool_missing' ? [] : [30_000, 120_000, 300_000];
      const where = { taskId: f.taskId };
      for (let i = 0; i <= delays.length; i++) {
        const { turnId } = await dequeueAcceptance(api, f);
        const request = {
          turnId, status: RunStatus.SUCCEEDED, acceptanceEndReason: reason, acceptanceDurationMs: 1234,
          shellExitCode: reason === 'tool_missing' ? 127 : reason === 'killed_memory' ? 137 : -1,
        };
        const report = () => api.turnComplete({ id: f.runnerId }, f.sessionId, request);
        assert.equal((await report()).status, RunStatus.AWAITING_INPUT);
        await report();
        assert.equal(await db.taskAcceptanceRound.count({ where }), i + 1);
        const round = await db.taskAcceptanceRound.findUniqueOrThrow({ where: { turnId } });
        assert.equal(round.endReason, reason);
        assert.equal(round.durationMs, 1234);
        assert.equal(round.runnerId, f.runnerId);
        const run = await db.session.findUniqueOrThrow({ where: { id: f.sessionId } });
        assert.equal(wordOf(run), RunStatus.AWAITING_INPUT);
        assert.equal(run.lastTurnOutcome, 'ANSWERED');
        assert.equal(run.checkUnavailable, true);
        assert.equal(run.error, null);
        assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.OPEN);
        if (i === delays.length) {
          assert.equal(round.retryAt, null);
          assert.equal(round.needsAction, true);
          break;
        }
        assert.equal(await db.projectOpenItem.count({ where }), 0);
        assert.equal(await db.taskComment.count({ where }), 0);
        assert.ok(round.retryAt);
        assert.equal(round.retryAt.getTime() - round.finishedAt.getTime(), delays[i]);
        assert.equal(await sweep(new Date(round.retryAt.getTime() - 1)), 0);
        const races = await Promise.all([sweep(round.retryAt), sweep(round.retryAt)]);
        assert.equal(races[0] + races[1], 1);
        assert.equal(await db.conversationTurn.count({ where: { sessionId: f.sessionId, status: 'PENDING' } }), 1);
        // Simulate the runner claiming this parked session before it fetches its next turn.
        assert.equal((await db.session.updateMany({
          where: { id: f.sessionId, turnState: 'QUEUED' }, data: { turnState: 'IN_FLIGHT' },
        })).count, 1);
      }
      const comments = await db.taskComment.findMany({ where });
      assert.equal(comments.length, 1);
      assert.match(comments[0].body, /The check could not run/);
      const items = await db.projectOpenItem.findMany({ where: { ...where, state: 'OPEN' } });
      assert.equal(items.length, project ? 1 : 0);
      if (project) {
        assert.equal(items[0].kind, 'CHECK_UNAVAILABLE');
        assert.equal(items[0].assignee, 'COORDINATOR');
        assert.match(items[0].title, /The check could not run/);
      }
      assert.equal(await db.conversationTurn.count({ where: { sessionId: f.sessionId, kind: 'message' } }), 1);
      await db.runner.update({ where: { id: f.runnerId }, data: { lastHeartbeatAt: new Date() } });
      const rerun = new TaskRerunCheckService(db as never, sessions, silent as never);
      const receipt = await rerun.rerun(f.ownerId, f.taskId);
      assert.equal((await rerun.rerun(f.ownerId, f.taskId)).turnId, receipt.turnId);
      assert.equal(await db.projectOpenItem.count({ where: { ...where, state: 'OPEN' } }), 0);
      assert.equal(await db.taskAcceptanceRound.count({ where: { ...where, needsAction: true } }), 0);
      await db.session.update({ where: { id: f.sessionId }, data: { turnState: 'IN_FLIGHT' } });
      const retry = await dequeueAcceptance(api, f);
      await api.turnComplete({ id: f.runnerId }, f.sessionId, {
        turnId: retry.turnId, status: RunStatus.SUCCEEDED, acceptanceEndReason: 'exited', shellExitCode: 0,
      });
      assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.DONE);
      assert.equal((await db.session.findUniqueOrThrow({ where: { id: f.sessionId } })).checkUnavailable, false);
    });
  }

  for (const [code, reason] of [[1, 'exited'], [137, undefined], [-1, undefined]] as const) {
    await t.test(`exit ${code}, ${reason ?? 'legacy'} fails immediately`, async () => {
      const f = await fixture(db, `exit-${code}`, { command: 'true', expectedExitCode: 0 });
      await finishMessage(api, f);
      const { turnId } = await dequeueAcceptance(api, f);
      const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, {
        turnId, status: RunStatus.SUCCEEDED, acceptanceEndReason: reason, shellExitCode: code,
      });
      assert.equal(result.status, RunStatus.FAILED);
      assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.FAILED);
      const round = await db.taskAcceptanceRound.findUniqueOrThrow({ where: { turnId } });
      assert.equal(round.endReason, reason ?? null);
      assert.equal(round.retryAt, null);
    });
  }

  await t.test('an end reason this server does not know is judged as a legacy report', async () => {
    const f = await fixture(db, 'unknown-reason', { command: 'true', expectedExitCode: 0 });
    await finishMessage(api, f);
    const { turnId } = await dequeueAcceptance(api, f);
    const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, {
      turnId, status: RunStatus.SUCCEEDED, shellExitCode: 1, acceptanceEndReason: 'from_a_newer_runner' as never,
    });
    assert.equal(result.status, RunStatus.FAILED);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.FAILED);
    assert.equal((await db.taskAcceptanceRound.findUniqueOrThrow({ where: { turnId } })).endReason, null);
  });

  await t.test('an environment end of a declaration edited while it ran queues the current check, not a retry', async () => {
    const f = await fixture(db, 'edited-mid-check', { command: 'true', expectedExitCode: 0 }, true);
    await finishMessage(api, f);
    const { turnId } = await dequeueAcceptance(api, f);
    await db.task.update({ where: { id: f.taskId }, data: { acceptanceCommand: 'true && true' } });
    const result = await api.turnComplete({ id: f.runnerId }, f.sessionId, {
      turnId, status: RunStatus.SUCCEEDED, acceptanceEndReason: 'killed_memory', shellExitCode: 137,
    });
    assert.equal(result.status, RunStatus.RUNNING);
    const where = { taskId: f.taskId };
    const round = await db.taskAcceptanceRound.findUniqueOrThrow({ where: { turnId } });
    assert.equal(round.retryAt, null, 'the command a retry would run is no longer the check');
    assert.equal(round.needsAction, false);
    assert.equal(await sweep(new Date(Date.now() + 3_600_000)), 0);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.OPEN);
    const run = await db.session.findUniqueOrThrow({ where: { id: f.sessionId } });
    assert.equal(run.error, null);
    assert.equal(run.checkUnavailable, false);
    assert.equal(await db.projectOpenItem.count({ where }), 0);
    assert.equal(await db.taskComment.count({ where }), 0);
    const current = await dequeueAcceptance(api, f);
    assert.equal(current.content, 'true && true');
    await api.turnComplete({ id: f.runnerId }, f.sessionId, {
      turnId: current.turnId, status: RunStatus.SUCCEEDED, acceptanceEndReason: 'exited', shellExitCode: 0,
    });
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.DONE);
  });
});
