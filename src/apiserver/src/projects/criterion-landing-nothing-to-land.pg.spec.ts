/**
 * Work that has nothing to land stops holding its criterion off LANDED — on the runner's own
 * measurement, or because it ran no branch at all — and nothing else lets it out (project-close redo,
 * D1; §12.15 P-M3).
 *
 * WHAT THIS IS FOR
 * ----------------
 * On 2026-10-01 project 34WzvgkHWbY1VwXmSPUZi met all ten of its criteria and could not be derived
 * done: criterion 10's rollout task committed nothing, so no receipt could ever put its work on main.
 * The line's NOTHING_TO_LAND was let out of the roll-up only where the project branch WAS main
 * (`target_sha_before = upstream_sha`), which a project branch stops being after its first landing.
 * The runner now measures whether the empty tip is an ancestor of main and reports it
 * (`source_on_upstream`, 0346); that measurement is the only fact the answer is let out on.
 *
 * THE CASES
 * ---------
 *  (1) a task that ran no branch — filed through task_create or as a batch item — does not hold
 *      LANDED: it delivered no commit;
 *  (2) a task that ran a branch nothing has measured holds it;
 *  (4) NOTHING_TO_LAND with the tip measured ON main, on a line AHEAD of main: LANDED;
 *  (5) NOTHING_TO_LAND with the tip measured OFF main: still withheld;
 *  (6) NOTHING_TO_LAND with no measurement (an older runner), even on a line AT main: still withheld —
 *      the old inference is no longer read for this answer;
 *  (7) the two the measurement must not release: a task whose empty retry was handed to the line while
 *      its work sat on another branch, and a task whose session died and never finished;
 *  (8) end to end: the owner has confirmed, and the one thing withholding DONE is a task's landing that
 *      Orbit never measured.
 *
 * Every fact is produced the way the product produces it: tasks through `TasksService` (the service
 * both the user API and the runner API call), DONE through 0193/0230's fence, a merge an agent made
 * itself through `MergeReceiptService.record`, the line's answers through its queue — queued by
 * `enqueueForDoneTask`, claimed off the heartbeat and answered by the result the runner posts. What a case chooses is the ANSWER: whether one
 * commit contains another is a repository's fact, measured in `src/runner-go/integrate.go`.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/criterion-landing-nothing-to-land.pg.spec.ts
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  Prisma,
  RunnerStatus,
  type PrismaClient,
} from '@prisma/client';
import type { IntegrationJobResultRequest } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import type { CompletionInputRouter } from './completion-input-router.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { criteriaFromDefinitions } from './project-acceptance';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { readDerivedProjectDone } from './project-done-derived';
import { INTEGRATION_JOB_CLAIM, enqueueForDoneTask } from './project-integration-job';
import { ProjectsService } from './projects.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

/** The verification method every criterion here declares; never the thing under test. */
const METHOD = 'Read it and say whether it holds';

/** A full 40-hex object name, which is the only kind a receipt and a job column accept. */
const sha = (nibble: string) => nibble.repeat(40);

/** The upstream's tip, and a project-branch tip that has moved past it. */
const UPSTREAM_TIP = sha('9');
const LINE_AHEAD_OF_UPSTREAM = sha('c');

/** The line's answer about a branch that never moved off the commit its session started at, given
 *  against a project branch AHEAD of main — the 2026-10-01 shape, which the old inference could
 *  never read. A case adds what the runner measured, or leaves it out. */
const NOTHING_TO_LAND_ON_A_LINE_AHEAD = {
  state: 'NOTHING_TO_LAND',
  phase: 'REBASE',
  sourceSha: sha('5'),
  targetShaBefore: LINE_AHEAD_OF_UPSTREAM,
  upstreamSha: UPSTREAM_TIP,
} as const;

/** One criterion as the outward read states it, narrowed to what this spec reads. */
interface StatedCriterion {
  text: string;
  landing?: string;
}

/**
 * How a work session's finalize left it. Omitted fields are a clean finish on its own branch by a runner
 * too old to report a tip or a diff (both NULL): nothing measured the branch, so only the line's answer
 * can say whether it held anything. An EMPTY list beside a missing tip is a measurement since the owner's
 * ruling of 2026-11-20 (`unnamedIdentityMeasuresNothing`), which is not what these cases are about.
 */
interface Finish {
  worktreeBranch?: string;
  changedFiles?: unknown[];
}

test('work with nothing to land stops holding its criterion — with no branch or on a measurement, '
  + 'and on nothing else', { skip, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  // The production wiring over one client. Only the publishes and the queue nudge are inert.
  const db = prisma as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(db, queue, realtime);
  const acceptance = new ProjectAcceptanceService(db, sessions);
  const projects = new ProjectsService(db, acceptance, sessions);
  /**
   * The router both post-commit edges sit behind, answering with nothing: what a write WAKES is
   * another unit's question. It is here for the guard the deliveries share, which is also what
   * re-projects `project.status` after a task write or a receipt — case (9) depends on that edge
   * exactly as production does.
   */
  const completionInputs = {
    routeSettledUnmerged: async () => [],
    routeSettledProjects: async () => [],
    routeReadyCriteria: async () => [],
    routeUnlandedCriteria: async () => [],
    routeReadyDependents: async () => [],
    routeTaskExceptions: async () => [],
  } as unknown as CompletionInputRouter;
  const tasks = new TasksService(
    prisma as never,
    {} as never,
    { publishTaskChanged() {}, publishForUser() {}, publishTaskResync() {} } as never,
    undefined,
    completionInputs,
  );
  const receipts = new MergeReceiptService(db, completionInputs);
  // The heartbeat's half of the line's queue: what a runner claims and reports back on.
  const jobs = new IntegrationJobRelay(db);
  const ownerId = randomUUID();
  await prisma.user.create({
    data: {
      id: ownerId,
      email: `nothing-to-land-${ownerId}@criterion-landing.invalid`,
      name: 'The account owner',
      passwordHash: 'x',
    },
  });
  // The runner that holds the branches, and the workspace its checkout is bound to: a landing is
  // only handed to the runner whose workspace the session ran in, and a task is only startable when
  // its assignee is a workspace on a runner.
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: 'the runner that lands this work',
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  const runner = { id: runnerId, ownerId } as never;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: 'the workspace the line is worked in',
      enabled: true,
      repoUrl: 'ssh://git@example.invalid/the-project',
      workDir: '/srv/criterion-landing-nothing-to-land',
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);

  // ── the fixture's own vocabulary ───────────────────────────────────────────────────────────────

  /** A project on a line of its own that has already started integrating — the ordinary state
   *  after a first landing, in which a DONE queues exactly its own landing. */
  async function projectOnALine(title: string): Promise<string> {
    const id = randomUUID();
    await prisma.project.create({ data: { id, ownerId, title } });
    await prisma.projectCodebase.create({
      data: {
        ownerId,
        projectId: id,
        canonicalRepoUrl: 'ssh://git@example.invalid/the-project',
        upstreamRef: 'refs/heads/main',
        integrationRef: `refs/heads/project/${id}`,
        refAuthority: 'REMOTE',
        integrationRefSource: 'EXPLICIT',
        integrationStartedAt: new Date(Date.now() - 60_000),
      },
    });
    return id;
  }

  async function stateCriteria(projectId: string, texts: string[]) {
    return criteriaFromDefinitions((await projects.update(ownerId, projectId, {
      acceptanceCriteriaItems: texts.map((text) => ({ text, verificationMethod: METHOD })),
    } as never)).acceptanceCriteriaItems);
  }

  /** Settle an EXECUTABLE task the way `runnerApi.turnComplete` does, through 0193/0230's fence. */
  async function settleExecutable(taskId: string) {
    const written = await sql.query(
      `UPDATE "task" SET "status" = 'DONE'
        WHERE "id" = $1::uuid
          AND "status" IN ('OPEN', 'IN_PROGRESS')
          AND "completion_criterion" = 'EXECUTABLE'
          AND "acceptance_command" = 'true'
          AND "acceptance_expected_exit_code" = 0`,
      [taskId],
    );
    assert.equal(written.rowCount, 1, 'the EXECUTABLE task must reach DONE through the DONE fence');
  }

  /** One finished task serving a criterion, filed through task_create's service. */
  async function settledTask(projectId: string, title: string, criterionKey: string) {
    const task = await tasks.create(ownerId, {
      title,
      projectId,
      criterionKey,
      completionCriterion: 'EXECUTABLE',
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
    } as never);
    await settleExecutable(task.id);
    return task.id;
  }

  /**
   * A work session that ran `branch` in a worktree on the runner above, as its finalize left it a
   * minute ago — or `'DIED'`: it failed and its finalize never ran, so it never finished.
   */
  async function workSession(taskId: string, branch: string, finish: Finish | 'DIED' = {}) {
    const id = randomUUID();
    await prisma.session.create({
      data: {
        id,
        ownerId,
        creatorId: ownerId,
        taskId,
        workspaceId,
        assignedRunnerId: runnerId,
        title: `ran ${branch}`,
        prompt: 'do the work',
        branch,
        isolationStatus: 'worktree',
        ...(finish === 'DIED'
          ? { turnState: 'IN_FLIGHT' }
          : {
            turnState: null, 
            finishedAt: new Date(Date.now() - 60_000),
            worktreeBranch: finish.worktreeBranch ?? branch,
            worktreeDirty: false,
            changedFiles: finish.changedFiles === undefined ? Prisma.DbNull : finish.changedFiles as never,
          }),
      },
    });
    return id;
  }

  /** The line's queue for one task: queued by its DONE, and what the next heartbeat is handed. */
  async function queuedFor(taskId: string) {
    const queued = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, taskId));
    assert.ok(queued.enqueued, `the DONE queued no landing for ${taskId}: ${JSON.stringify(queued)}`);
    return queued.jobId;
  }

  async function heartbeat(label: string) {
    return jobs.dispatch({
      runnerId,
      leaseOwner: `lease-${label}`,
      draining: false,
      capabilities: [INTEGRATION_JOB_CLAIM],
    });
  }

  /** The line is handed a queued landing and answers — claimed and answered as the runner does. */
  async function answered(jobId: string, answer: Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'>) {
    const job = (await heartbeat(jobId)).find((command) => command.jobId === jobId);
    assert.ok(job, `the heartbeat was handed no landing for job ${jobId}`);
    const { answer: taken } = await jobs.applyResult(job.jobId, runnerId, {
      claimGeneration: job.claimGeneration,
      leaseOwner: job.leaseOwner,
      ...answer,
    });
    assert.ok(taken.accepted, `the line's answer was refused: ${JSON.stringify(taken)}`);
  }

  /** One receipt, through the door an agent records a merge it made itself with. */
  function mergeRecorded(
    sessionId: string,
    body: { result: string; sourceSha: string; targetBranch: string; targetShaBefore?: string; targetShaAfter?: string },
  ) {
    return receipts.record(ownerId, sessionId, body as never, 'AGENT');
  }

  /** The two pieces of a criterion's work that reached main: the part of each case not in question. */
  async function twoPiecesOnMain(projectId: string, criterionKey: string, label: string) {
    for (const [nibble, n] of [['b', 1], ['d', 2]] as const) {
      const branch = `orbit/${label}-reached-main-${n}`;
      const taskId = await settledTask(projectId, `the part that reached main (${branch})`, criterionKey);
      const sessionId = await workSession(taskId, branch, { changedFiles: [{ path: `${branch}.ts` }] });
      await mergeRecorded(sessionId, {
        result: 'MERGED', sourceSha: sha(nibble), targetBranch: 'main',
        targetShaBefore: sha('0'), targetShaAfter: sha(nibble),
      });
    }
  }

  /** The read under test: the project detail, and one criterion's landing as it states it. */
  async function landingOf(projectId: string, text: string): Promise<string> {
    const read = await projects.get(ownerId, projectId) as unknown as {
      acceptanceCriteriaItems: StatedCriterion[];
    };
    const item = read.acceptanceCriteriaItems.find((row) => row.text === text);
    assert.ok(item, `the project must still state “${text}”`);
    assert.ok(item.landing !== undefined, `the outward read carries no landing for “${text}”`);
    return item.landing;
  }

  /** The line's answers about one task, read with SQL. */
  async function jobsOf(taskId: string) {
    const { rows } = await sql.query<{
      state: string; source_on_upstream: boolean | null; at_upstream: boolean; receipts: number;
    }>(
      `SELECT "state", "source_on_upstream", "target_sha_before" = "upstream_sha" AS "at_upstream",
              cardinality("receipt_ids") AS "receipts"
         FROM "project_integration_job" WHERE "task_id" = $1::uuid ORDER BY "created_at", "id"`,
      [taskId],
    );
    return rows;
  }

  // ════ the landing project: every criterion two pieces on main and one piece in question ════════

  const projectId = await projectOnALine('The project whose last task commits nothing');
  const RAN_NO_BRANCH = '(1) two pieces ran no branch, one filed by task_create and one in a batch';
  const UNMEASURED = '(2) one piece ran a branch nobody has measured';
  const MEASURED_ON_MAIN = '(4) one piece was answered NOTHING_TO_LAND, its tip measured on main';
  const MEASURED_OFF_MAIN = '(5) one piece was answered NOTHING_TO_LAND, its tip measured off main';
  const NOT_MEASURED = '(6) one piece was answered NOTHING_TO_LAND by a runner that measured nothing';
  const WORK_ELSEWHERE = '(7a) one piece’s empty retry went to the line while its work sat elsewhere';
  const SESSION_DIED = '(7b) one piece’s session died and never finished';
  const [
    ranNoBranchAt, unmeasuredAt, measuredOnMainAt, measuredOffMainAt, notMeasuredAt,
    workElsewhereAt, sessionDiedAt,
  ] = await stateCriteria(projectId, [
    RAN_NO_BRANCH, UNMEASURED, MEASURED_ON_MAIN, MEASURED_OFF_MAIN, NOT_MEASURED,
    WORK_ELSEWHERE, SESSION_DIED,
  ]);

  // ═══ (1) no branch at all ═════════════════════════════════════════════════════════════════════
  await t.test('(1) a task that ran no branch — single or batch — does not hold its criterion off LANDED',
    async () => {
      await twoPiecesOnMain(projectId, ranNoBranchAt.key, 'created');
      await settledTask(projectId, 'roll it out', ranNoBranchAt.key);
      const [batched] = await tasks.createMany(ownerId, {
        tasks: [{
          title: 'walk the release through', projectId, criterionKey: ranNoBranchAt.key,
          completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0,
        }],
      } as never) as Array<{ id: string }>;
      await settleExecutable(batched.id);
      assert.equal(await landingOf(projectId, RAN_NO_BRANCH), 'LANDED',
        'the two pieces with commits are on main, and the two that ran no branch take no part in the '
          + 'conjunction: neither will ever have a commit to land');
    });

  // ═══ (2) a branch nothing measured ════════════════════════════════════════════════════════════
  await t.test('(2) a task that ran a branch nothing has measured holds its criterion off LANDED', async () => {
    await twoPiecesOnMain(projectId, unmeasuredAt.key, 'unmeasured');
    const rollout = await settledTask(projectId, 'roll it out, on a branch', unmeasuredAt.key);
    await workSession(rollout, 'orbit/rollout-ran-a-branch');
    assert.equal(await landingOf(projectId, UNMEASURED), 'UNKNOWN', 'nothing says where this task’s work is');
  });

  // ═══ (4) NOTHING_TO_LAND, measured on main ═══════════════════════════════════════════════════
  await t.test('(4) NOTHING_TO_LAND whose tip the runner measured on main does not hold LANDED, on a '
    + 'line ahead of main', async () => {
    await twoPiecesOnMain(projectId, measuredOnMainAt.key, 'on-main');
    const zeroCommit = await settledTask(projectId, 'the rollout task that committed nothing', measuredOnMainAt.key);
    await workSession(zeroCommit, 'orbit/empty-on-main');
    await answered(await queuedFor(zeroCommit), { ...NOTHING_TO_LAND_ON_A_LINE_AHEAD, sourceOnUpstream: true });

    assert.deepEqual(await jobsOf(zeroCommit), [
      { state: 'NOTHING_TO_LAND', source_on_upstream: true, at_upstream: false, receipts: 1 },
    ], 'the measurement is on the row, beside an answer given against a line ahead of main — where '
      + 'the old inference (the line being the upstream) could never have said anything');
    assert.equal(await landingOf(projectId, MEASURED_ON_MAIN), 'LANDED',
      'the empty branch’s tip is on main, measured: there is nothing of this task’s that main lacks');
  });

  // ═══ (5) NOTHING_TO_LAND, measured off main ══════════════════════════════════════════════════
  await t.test('(5) NOTHING_TO_LAND whose tip the runner measured off main still holds LANDED', async () => {
    await twoPiecesOnMain(projectId, measuredOffMainAt.key, 'off-main');
    const forkedFromTheLine = await settledTask(projectId, 'the empty branch forked from the line',
      measuredOffMainAt.key);
    await workSession(forkedFromTheLine, 'orbit/empty-off-main');
    await answered(await queuedFor(forkedFromTheLine),
      { ...NOTHING_TO_LAND_ON_A_LINE_AHEAD, sourceOnUpstream: false });

    assert.deepEqual(await jobsOf(forkedFromTheLine), [
      { state: 'NOTHING_TO_LAND', source_on_upstream: false, at_upstream: false, receipts: 1 },
    ]);
    assert.equal(await landingOf(projectId, MEASURED_OFF_MAIN), 'ON_INTEGRATION_LINE',
      'nothing on the branch is not nothing that main lacks: its tip is a commit of the project line '
        + 'that main does not have yet, so the criterion waits for the line, as it always did');
  });

  // ═══ (6) NOTHING_TO_LAND, not measured ═══════════════════════════════════════════════════════
  await t.test('(6) NOTHING_TO_LAND with no measurement holds LANDED — even from a line AT main', async () => {
    await twoPiecesOnMain(projectId, notMeasuredAt.key, 'not-measured');
    const olderRunner = await settledTask(projectId, 'the empty branch an older runner answered about',
      notMeasuredAt.key);
    await workSession(olderRunner, 'orbit/empty-not-measured');
    // The answer exactly as a runner from before 0346 gives it, against a line that WAS main: the
    // shape the old exemption let out on inference alone.
    await answered(await queuedFor(olderRunner), {
      ...NOTHING_TO_LAND_ON_A_LINE_AHEAD, targetShaBefore: UPSTREAM_TIP,
    });

    assert.deepEqual(await jobsOf(olderRunner), [
      { state: 'NOTHING_TO_LAND', source_on_upstream: null, at_upstream: true, receipts: 1 },
    ]);
    assert.equal(await landingOf(projectId, NOT_MEASURED), 'ON_INTEGRATION_LINE',
      'the state is not the fact, and since 0346 the line being at main is not read in its place '
        + 'either: a NOTHING_TO_LAND is let out on the runner’s measurement and nothing else');
  });

  // ═══ (7) what the measurement must not release ═══════════════════════════════════════════════
  await t.test('(7a) an empty retry handed to the line while the work sat on another branch is not let '
    + 'out, measured on main or not', async () => {
    await twoPiecesOnMain(projectId, workElsewhereAt.key, 'elsewhere');
    const retried = await settledTask(projectId, 'the work whose retry died empty', workElsewhereAt.key);
    // The DONE queues the landing while the only finished session is the empty retry...
    await workSession(retried, 'orbit/retry-died-empty');
    const jobId = await queuedFor(retried);
    // ...and the session that did the work finishes after it, on its own branch, before the line looks.
    await workSession(retried, 'orbit/where-the-work-is', { changedFiles: [{ path: 'src/the-work.ts' }] });
    await answered(jobId, { ...NOTHING_TO_LAND_ON_A_LINE_AHEAD, sourceOnUpstream: true });

    assert.deepEqual(await jobsOf(retried), [
      { state: 'NOTHING_TO_LAND', source_on_upstream: true, at_upstream: false, receipts: 0 },
    ], 'the empty tip IS on main — and the answer wrote no receipt, because the task has work of its '
      + 'own on another branch');
    const told = await prisma.taskComment.findMany({ where: { taskId: retried }, select: { body: true } });
    assert.ok(told.some((comment) => comment.body.includes('orbit/where-the-work-is')),
      'the task is told which branch holds its work');
    assert.equal(await landingOf(projectId, WORK_ELSEWHERE), 'UNKNOWN',
      'the measurement is about the branch the line was handed; the task’s commits are on another one, '
        + 'and letting the criterion land on the empty branch’s answer would be the false green');
  });

  await t.test('(7b) a task whose session died and never finished is not let out', async () => {
    await twoPiecesOnMain(projectId, sessionDiedAt.key, 'died');
    const died = await settledTask(projectId, 'the work whose session died', sessionDiedAt.key);
    await workSession(died, 'orbit/session-died', 'DIED');
    // §12.15 P-M1: a DONE whose work has not finished decides nothing yet — the finish that freezes its
    // identity does — so no landing is queued and there is nothing for the line to be handed.
    const queued = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, died));
    assert.deepEqual(queued, { enqueued: false, reason: 'WORK_MOVING', projectId },
      'a branch whose session never finished is not handed to the line: it may still grow');
    assert.deepEqual(await jobsOf(died), []);
    assert.equal(await landingOf(projectId, SESSION_DIED), 'UNKNOWN',
      'no answer and no measurement: nothing lets this task out, and no session or task '
        + 'status stands in for one');
  });

  // ═══ (8) end to end: an unmeasured landing keeps the project open ═════════════════════════════
  await t.test('(8) a confirmed project waits for the one task whose landing nothing measured', async () => {
    const shipped = await projectOnALine('The project whose rollout committed nothing');
    const [only] = await stateCriteria(shipped, ['it is built, and it is live']);
    const built = await settledTask(shipped, 'build it', only.key);
    await mergeRecorded(await workSession(built, 'orbit/build-it', { changedFiles: [{ path: 'src/it.ts' }] }), {
      result: 'MERGED', sourceSha: sha('f'), targetBranch: 'main', targetShaBefore: sha('0'), targetShaAfter: sha('f'),
    });
    const live = await settledTask(shipped, 'put it live', only.key);
    await workSession(live, 'orbit/put-it-live');

    const standing = await acceptance.standardSetConfirmation(ownerId, shipped);
    await acceptance.confirmStandardSet(ownerId, shipped, { criteriaDigest: standing.currentVersion.digest });
    const before = await readDerivedProjectDone(db, ownerId, shipped);
    assert.deepEqual(before.withheld, ['CRITERION_UNLANDED'],
      'every criterion is met and confirmed: the unmeasured task’s landing is the only thing left');

    const { rows } = await sql.query<{ status: string; done_by: string | null }>(
      `SELECT "status"::text, "done_by" FROM "project" WHERE "id" = $1::uuid`, [shipped],
    );
    assert.deepEqual(rows, [{ status: 'OPEN', done_by: null }]);
  });
});
