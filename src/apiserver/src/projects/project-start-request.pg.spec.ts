/**
 * `project_request_start`: a project's coordinator asks its owner to start it, once the plan is
 * ready — and only then does the owner have a "Start this project?" card to answer.
 *
 * WHAT A REQUEST IS
 * -----------------
 * An open item of its own kind, `START_REQUEST`, with the owner on it from birth: the settings the
 * coordinator suggests (line, Automatic, concurrency, merge check), why, and the seal of the criteria
 * and the digest of the plan it was made about. It is filed through `POST
 * /runner/projects/:id/start-requests` (`RunnerProjectsController.requestStart`), which only the
 * conversation the project is coordinated from may call, and only before the project has started.
 *
 * WHAT THIS FILE HOLDS IT TO
 * --------------------------
 *   (1) each of the four refusals — no criteria or no tasks, a criterion no task serves, a task whose
 *       assignee has no runner, a project branch with no repository — is 409
 *       START_REQUEST_NOT_READY and files nothing, and one request can be refused by several at
 *       once, every finding in the one answer;
 *   (2) the two warnings — tasks set to start by hand, listed by id and title, and Automatic on a
 *       project branch with no merge check — do not refuse: the request is filed, and they come back
 *       to the coordinator in the answer. They are not filed WITH it (the owner, 2026-10-07): they
 *       are about how the plan is written, which only the coordinator can change, so the stored
 *       request — what the owner's card is drawn from — carries none. Automatic left out is
 *       suggested on, the way the owner's card opens.
 *       The third, a criterion served only by work that looks codeless and does not declare it
 *       (0346), is held to its cases in `criterion-landing-codeless.pg.spec.ts`; every plan here is
 *       EXECUTABLE work, so the exact warning lists below are also its control — code work is not
 *       warned about;
 *   (3) a session that does not coordinate the project is refused 403 and files nothing — and the
 *       one that does is not refused for the Automatic switch being off;
 *   (4) a project that has started is 409 PROJECT_ALREADY_STARTED;
 *   (5) a newer request supersedes the open one, and the same request again writes nothing;
 *   (6) a task filed before the start supersedes the open request, and so does a criteria edit: the
 *       owner's read no longer draws it;
 *   (7) the start door answers the request: it is resolved APPROVED, and what the start records as
 *       asked for is the coordinator's suggestion, so the owner's change is the difference marked;
 *   (3b) a request that says Automatic off is refused 409 PROJECT_ALWAYS_AUTOMATIC and files
 *       nothing; on, or the field left out, files it with `automatic: true` in its settings;
 *   (8) ask_owner works before the start, with the Automatic switch off, and the answer comes back;
 *   (9) an open start request is an item waiting on the owner, so the coordinator cannot ask to record
 *       the project done over it (`project_request_done`); the start answers it, and it holds
 *       nothing back after;
 *  (10) the merge check's BUDGET travels the whole way: the seconds the coordinator suggests are on
 *       the request, the number the owner starts with lands on `project_codebase`, and the relay
 *       hands the claimed landing's LANDING_CHECK that same number — the one-hour default when the
 *       start names none, the binding's own when the start does not name the field at all, and NULL
 *       when it says so.
 *
 * Every fact is produced the way the product produces it — criteria through `ProjectsService.update`,
 * requests through the runner controller, starts through `ProjectAcceptanceService.startProject` —
 * and every write is read back with SQL rather than through the service that made it.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/project-start-request.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';
import {
  CreatorType,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import {
  type ProjectStartFinding,
  type ProjectStartRecord,
  type ProjectStartRequest,
  type ProjectStartRequestBody,
  type ProjectStartRequestFiled,
  uuidToBase62,
} from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { dispatchIntegrationJobs } from '../runner-api/integration-job-relay';
import { RunnerProjectsController } from '../runner-api/runner-projects.controller';
import { SessionsService } from '../sessions/sessions.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { ProjectAcceptanceService } from './project-acceptance.service';
import {
  DEFAULT_CHECK_TIMEOUT_SECONDS,
  INTEGRATION_JOB_CLAIM,
} from './project-integration-job';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectsService } from './projects.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const METHOD = 'VERIFICATION';
const FIRST = 'the owner starts a project only once its coordinator asks';
const SECOND = 'a plan that is not ready is refused with every reason at once';
const ADDED = 'a request about a plan that moved is not drawn';
const REPO = 'https://example.invalid/orbit/start-request.git';

/** The settings a coordinator suggests, as `project_request_start` sends them. */
const SUGGESTED: ProjectStartRequestBody = {
  line: 'PROJECT_BRANCH',
  automatic: true,
  maxConcurrentTasks: 3,
  mergeCheckCommand: 'npm test',
  why: 'B and C both build on A: one branch checks them together before main',
};

interface Refusal {
  status: number;
  body: { code?: string; message?: string; written?: number; findings?: ProjectStartFinding[] };
}

interface StoredRequest {
  id: string;
  state: string;
  assignee: string;
  assignee_reason: string;
  asked_by_session_id: string | null;
  dedupe_key: string;
  title: string;
  payload: ProjectStartRequest;
  resolution: string | null;
  resolved_by: string | null;
  resolved_by_user_id: string | null;
  resolved_by_session_id: string | null;
  resolution_note: string | null;
  superseded_by_item_id: string | null;
  escalate_at: Date | null;
}

test('a coordinator asks its owner to start the project, and the plan is checked first', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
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

  // The production wiring over one client. Only the publish and the queue nudge are inert: what this
  // file counts is rows, and a runner being told to look is not one.
  const db = prisma as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(db, queue, realtime);
  const acceptance = new ProjectAcceptanceService(db, sessions);
  const projects = new ProjectsService(db, acceptance, sessions);
  const openItems = new ProjectOpenItemService(db, sessions);
  // The runner's door, as `project_request_start` reaches it. It spends no orchestration credential,
  // so the authorizer it is built with fails if it is ever asked.
  const door = new RunnerProjectsController(
    projects,
    acceptance,
    {} as never,
    { assert: async () => assert.fail('a start request spends no orchestration credential') } as never,
    openItems,
  );

  const ownerId = randomUUID();
  await prisma.user.create({
    data: {
      id: ownerId,
      email: `start-request-${ownerId}@project-start.invalid`,
      name: 'The account owner',
      passwordHash: 'x',
    },
  });
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: 'start-request-runner',
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  /** The runner credential the door is called with: this machine, of this account. */
  const runner = { id: runnerId, ownerId } as never;

  async function refused(action: () => Promise<unknown>): Promise<Refusal> {
    try {
      await action();
    } catch (error) {
      assert.ok(error instanceof HttpException, `expected an HttpException, got ${String(error)}`);
      return { status: error.getStatus(), body: error.getResponse() as Refusal['body'] };
    }
    return assert.fail('the call was expected to be refused and was not');
  }

  /** A workspace on the runner — or on none, which is what a task no runner can start is assigned to. */
  async function workspace(label: string, options: { runner?: boolean; repoUrl?: string | null } = {}) {
    const id = randomUUID();
    await prisma.workspace.create({
      data: {
        id,
        ownerId,
        runnerId: options.runner === false ? null : runnerId,
        name: `${label}-workspace`,
        enabled: true,
        repoUrl: options.repoUrl === undefined ? REPO : options.repoUrl,
      },
    });
    return id;
  }

  /** A conversation parked where a turn appends: what a coordinator is between its turns. */
  async function conversation(workspaceId: string, label: string): Promise<string> {
    const sessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: sessionId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runnerId,
        title: label,
        prompt: label,
        provider: 'claude',
        turnState: null,
        dispatchOrigin: SessionDispatchOrigin.USER,
        startedAt: new Date(),
        runtimeSessionId: randomUUID(),
      },
    });
    await prisma.conversationTurn.create({
      data: {
        sessionId,
        seq: 1,
        clientTurnId: SessionsService.initialTurnClientId(sessionId),
        kind: 'message',
        content: label,
        status: 'ANSWERED',
      },
    });
    return sessionId;
  }

  /** State the whole collection through the owner's path — the only writer of a definition. */
  async function state(projectId: string, texts: string[]): Promise<string[]> {
    const { rows } = await sql.query<{ id: string; text: string }>(
      `SELECT "id", "text" FROM "project_acceptance_criterion_definition"
        WHERE "project_id" = $1::uuid ORDER BY "ordinal"`,
      [projectId],
    );
    const known = new Map(rows.map((row) => [row.text, row.id]));
    await projects.update(ownerId, projectId, {
      acceptanceCriteriaItems: texts.map((text) => ({
        ...(known.has(text) ? { id: known.get(text) } : {}),
        text,
        verificationMethod: METHOD,
      })),
    } as never);
    const { rows: stated } = await sql.query<{ id: string }>(
      `SELECT "id" FROM "project_acceptance_criterion_definition"
        WHERE "project_id" = $1::uuid ORDER BY "ordinal"`,
      [projectId],
    );
    return stated.map((row) => row.id);
  }

  async function task(projectId: string, title: string, options: {
    assigneeId: string | null;
    criterionDefinitionId?: string | null;
    autoRunWhenReady?: boolean;
    status?: TaskStatus;
  }): Promise<string> {
    const id = randomUUID();
    await prisma.task.create({
      data: {
        id,
        ownerId,
        projectId,
        title,
        creatorType: CreatorType.USER,
        creatorId: ownerId,
        assigneeId: options.assigneeId,
        status: options.status ?? TaskStatus.OPEN,
        completionCriterion: 'EXECUTABLE',
        acceptanceCommand: 'true',
        acceptanceExpectedExitCode: 0,
        autoRunWhenReady: options.autoRunWhenReady ?? true,
        criterionDefinitionId: options.criterionDefinitionId ?? null,
      },
    });
    return id;
  }

  /**
   * A project nobody has started, coordinated from a parked conversation in a workspace on the
   * runner, stating two criteria, with one task serving each — the plan a coordinator would ask to
   * start. Every option takes one piece of that away. Automatic is off, as `project_create` leaves it.
   */
  async function planned(label: string, options: {
    criteria?: boolean;
    tasks?: boolean;
    serveSecond?: boolean;
    repoUrl?: string | null;
    byHand?: boolean;
  } = {}) {
    const coordinationWorkspaceId = await workspace(label, { repoUrl: options.repoUrl });
    const sessionId = await conversation(coordinationWorkspaceId, `协调：${label}`);
    const id = randomUUID();
    await prisma.project.create({
      data: {
        id,
        ownerId,
        title: `${label} 的项目`,
        // Off, as a project created before 2210 is: the column's default is on since then.
        coordinatorEnabled: false,
        coordinatorWorkspaceId: coordinationWorkspaceId,
        coordinatorSessionId: sessionId,
      },
    });
    await prisma.projectRuntime.upsert({ where: { projectId: id }, create: { projectId: id }, update: {} });
    const criteria = options.criteria === false ? [] : await state(id, [FIRST, SECOND]);
    const tasks: Array<{ id: string; title: string }> = [];
    if (options.tasks !== false) {
      const first = `${label} · A`;
      tasks.push({
        id: await task(id, first, {
          assigneeId: coordinationWorkspaceId,
          criterionDefinitionId: criteria[0] ?? null,
        }),
        title: first,
      });
      const second = `${label} · B`;
      tasks.push({
        id: await task(id, second, {
          assigneeId: coordinationWorkspaceId,
          criterionDefinitionId: options.serveSecond === false ? null : criteria[1] ?? null,
          autoRunWhenReady: !options.byHand,
        }),
        title: second,
      });
      await prisma.taskDependency.create({ data: { taskId: tasks[1].id, dependsOnTaskId: tasks[0].id } });
    }
    const [row] = (await sql.query<{ coordinator_enabled: boolean; started_at: Date | null }>(
      `SELECT "coordinator_enabled", "started_at" FROM "project" WHERE "id" = $1::uuid`, [id],
    )).rows;
    assert.equal(row.coordinator_enabled, false, 'the fixture project has Automatic off');
    assert.equal(row.started_at, null, 'the fixture project is not started');
    return { id, sessionId, coordinationWorkspaceId, criteria, tasks };
  }

  /** `project_request_start`, through the runner's door, from the session named. */
  function ask(
    projectId: string,
    sessionId: string | undefined,
    body: ProjectStartRequestBody = SUGGESTED,
  ): Promise<ProjectStartRequestFiled> {
    return door.requestStart(runner, sessionId, projectId, body as never) as Promise<ProjectStartRequestFiled>;
  }

  async function requests(projectId: string): Promise<StoredRequest[]> {
    const { rows } = await sql.query<StoredRequest>(
      `SELECT "id", "state", "assignee", "assignee_reason", "asked_by_session_id", "dedupe_key",
              "title", "payload", "resolution", "resolved_by", "resolved_by_user_id",
              "resolved_by_session_id", "resolution_note", "superseded_by_item_id", "escalate_at"
         FROM "project_open_item"
        WHERE "project_id" = $1::uuid AND "kind" = 'START_REQUEST'
        ORDER BY "created_at", "id"`,
      [projectId],
    );
    return rows;
  }

  async function seal(projectId: string): Promise<string> {
    return (await acceptance.standardSetConfirmation(ownerId, projectId)).currentVersion.digest;
  }

  /** What the project's binding says the merge check's budget is. */
  async function storedBudget(projectId: string): Promise<number | null> {
    const [row] = (await sql.query<{ seconds: number | null }>(
      `SELECT "merge_check_timeout_seconds" AS "seconds" FROM "project_codebase"
        WHERE "project_id" = $1::uuid AND "slot" = 'primary'`,
      [projectId],
    )).rows;
    return row?.seconds ?? null;
  }

  /** One queued landing on the project's own branch, as the queue writes it: the row the relay
   *  claims on a runner's next heartbeat. It is the landing of a task whose work FINISHED in a
   *  checkout — a LAND_TASK names its task, the runner works in the session's workspace, and the
   *  claim holds a landing back while the work it carries can still move (J-T1a). */
  async function queuedLanding(projectId: string, label: string): Promise<string> {
    const [codebase] = (await sql.query<{ id: string }>(
      `SELECT "id" FROM "project_codebase" WHERE "project_id" = $1::uuid AND "slot" = 'primary'`,
      [projectId],
    )).rows;
    assert.ok(codebase, 'a landing is queued only for a project that is bound');
    const workspaceId = randomUUID();
    await prisma.workspace.create({
      data: {
        id: workspaceId, ownerId, runnerId, name: `${label}-checkout`, enabled: true,
        repoUrl: REPO, workDir: `/srv/${label}`,
      },
    });
    const taskId = await task(projectId, `${label} · the work`, {
      assigneeId: workspaceId,
      status: TaskStatus.DONE,
    });
    const sessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: sessionId,
        ownerId,
        creatorId: ownerId,
        taskId,
        workspaceId,
        assignedRunnerId: runnerId,
        startsTaskWork: true,
        title: `${label} · the landing's session`,
        prompt: label,
        provider: 'claude',
        branch: `orbit/${label}`,
        isolationStatus: 'worktree',
        turnState: null, 
        finishedAt: new Date(Date.now() - 60_000),
      },
    });
    const id = randomUUID();
    const target = `refs/heads/project/${projectId}`;
    await prisma.projectIntegrationJob.create({
      data: {
        id, projectId, ownerId, codebaseId: codebase.id, kind: 'LAND_TASK', state: 'QUEUED',
        taskId, sessionId,
        serialKey: `${projectId}:${target}`, targetRef: target, upstreamRef: 'refs/heads/main',
        sourceRef: `refs/heads/orbit/${label}`,
        idempotencyKey: `ij:v1:test:${projectId}:${label}`,
      },
    });
    return id;
  }

  /** The command the relay hands the runner for one job — the real claim, over the real rows. */
  async function claimed(jobId: string) {
    const commands = await dispatchIntegrationJobs(
      db,
      {
        runnerId, leaseOwner: `lease-of-${jobId}`, draining: false,
        capabilities: [INTEGRATION_JOB_CLAIM],
      },
      { warn: () => undefined, log: () => undefined } as never,
    );
    const command = commands.find((each) => each.jobId === jobId);
    assert.ok(command, `the relay handed over ${commands.map((each) => each.jobId).join(', ') || 'nothing'}`);
    return command;
  }

  /** What the claim hands the runner for the project's merge check, by its budget. */
  const claimedBudget = async (jobId: string): Promise<number | undefined> =>
    (await claimed(jobId)).checks.find((check) => check.name === 'LANDING_CHECK')?.timeoutSeconds;

  /** The owner's own write of the merge check, at a terminal (`PATCH /projects/:id/integration`):
   *  how a project comes to have a budget before it is started. */
  async function setBudget(projectId: string, seconds: number): Promise<void> {
    await projects.update(ownerId, projectId, {
      integration: { mergeCheckCommand: 'npm test', mergeCheckTimeoutSeconds: seconds },
    } as never);
  }

  const codes = (findings: readonly ProjectStartFinding[] | undefined) =>
    (findings ?? []).map((finding) => `${finding.severity} ${finding.code}`);

  // ═══ (1) the four refusals, alone and together ═════════════════════════════════════════════════

  await t.test('(1a) no criteria and no tasks: refused, both reasons at once, nothing filed', async () => {
    const project = await planned('empty', { criteria: false, tasks: false });
    const refusal = await refused(() => ask(project.id, project.sessionId));
    assert.equal(refusal.status, 409);
    assert.equal(refusal.body.code, 'START_REQUEST_NOT_READY');
    assert.equal(refusal.body.written, 0, 'the answer says nothing was filed');
    assert.deepEqual(codes(refusal.body.findings), [
      'REFUSE START_NO_CRITERIA',
      'REFUSE START_NO_TASKS',
    ]);
    for (const finding of refusal.body.findings!) {
      assert.ok(finding.message && finding.requiredAction, `${finding.code} says what and what to do`);
    }
    assert.deepEqual(await requests(project.id), [], 'a refused request is not filed');

    // Criteria alone are not enough either: there is still nothing to start.
    await state(project.id, [FIRST]);
    assert.deepEqual(
      codes((await refused(() => ask(project.id, project.sessionId))).body.findings),
      ['REFUSE START_NO_TASKS'],
    );
    assert.deepEqual(await requests(project.id), []);
  });

  await t.test('(1b) a criterion no task serves: refused, naming the criterion', async () => {
    const project = await planned('unserved', { serveSecond: false });
    const refusal = await refused(() => ask(project.id, project.sessionId));
    assert.equal(refusal.status, 409);
    assert.equal(refusal.body.code, 'START_REQUEST_NOT_READY');
    assert.deepEqual(codes(refusal.body.findings), ['REFUSE START_CRITERION_UNSERVED']);
    const [finding] = refusal.body.findings!;
    assert.equal(finding.criterion?.ordinal, 2, 'the second criterion is the one nobody serves');
    assert.equal(finding.criterion?.text, SECOND);
    assert.ok(finding.criterion?.key, 'by the key task_create takes as criterionKey');
    assert.ok(finding.requiredAction.includes(finding.criterion!.key),
      'the next step names the key to serve it with');
    assert.deepEqual(await requests(project.id), []);
  });

  await t.test('(1c) a task whose assignee is bound to no runner: refused, naming the task', async () => {
    const project = await planned('no-runner');
    const nowhere = await workspace('no-runner-elsewhere', { runner: false });
    await prisma.task.update({ where: { id: project.tasks[1].id }, data: { assigneeId: nowhere } });
    const refusal = await refused(() => ask(project.id, project.sessionId));
    assert.equal(refusal.status, 409);
    assert.deepEqual(codes(refusal.body.findings), ['REFUSE START_TASK_HAS_NO_RUNNER']);
    assert.deepEqual(refusal.body.findings![0].tasks, [
      { taskId: project.tasks[1].id, title: project.tasks[1].title },
    ]);
    assert.deepEqual(await requests(project.id), []);
  });

  await t.test('(1d) a project branch with no repository: refused; main with no check is not', async () => {
    const project = await planned('no-repository', { repoUrl: null });
    const refusal = await refused(() => ask(project.id, project.sessionId));
    assert.equal(refusal.status, 409);
    assert.deepEqual(codes(refusal.body.findings), ['REFUSE START_REPOSITORY_UNKNOWN']);
    assert.deepEqual(await requests(project.id), []);

    // The same plan on main, with no merge check, asks nothing of a repository.
    const filed = await ask(project.id, project.sessionId, {
      ...SUGGESTED,
      line: 'MAIN',
      mergeCheckCommand: null,
    });
    assert.equal(filed.state, 'OPEN');
    assert.equal(filed.repository, null);
    assert.equal((await requests(project.id)).length, 1);
  });

  await t.test('(1e) several refusals come back in one answer, warnings beside them', async () => {
    const project = await planned('everything-at-once', { repoUrl: null, serveSecond: false, byHand: true });
    const nowhere = await workspace('everything-at-once-elsewhere', { runner: false });
    await prisma.task.update({ where: { id: project.tasks[0].id }, data: { assigneeId: nowhere } });
    const refusal = await refused(() => ask(project.id, project.sessionId, {
      ...SUGGESTED,
      mergeCheckCommand: undefined,
    }));
    assert.equal(refusal.status, 409);
    assert.equal(refusal.body.code, 'START_REQUEST_NOT_READY');
    assert.deepEqual(codes(refusal.body.findings), [
      'REFUSE START_CRITERION_UNSERVED',
      'REFUSE START_TASK_HAS_NO_RUNNER',
      'REFUSE START_REPOSITORY_UNKNOWN',
      'WARN START_TASKS_START_BY_HAND',
      'WARN START_NO_MERGE_CHECK',
    ], 'every finding, refusals first — a coordinator fixes the plan in one pass');
    assert.match(refusal.body.message ?? '', /3 checks refused it/);
    assert.deepEqual(await requests(project.id), []);
  });

  // ═══ (2) the two warnings: returned to the coordinator, not filed for the owner ═══════════════

  await t.test('(2) tasks started by hand and a missing merge check warn, and the request is filed', async () => {
    const project = await planned('warnings', { byHand: true });
    const filed = await ask(project.id, project.sessionId, { ...SUGGESTED, mergeCheckCommand: '  ' });
    assert.equal(filed.state, 'OPEN');
    assert.equal(filed.alreadyOpen, false);
    assert.deepEqual(codes(filed.warnings), [
      'WARN START_TASKS_START_BY_HAND',
      'WARN START_NO_MERGE_CHECK',
    ]);
    assert.deepEqual(filed.warnings[0].tasks, [
      { taskId: project.tasks[1].id, title: project.tasks[1].title },
    ], 'the tasks set to start by hand are listed by id and title');
    assert.equal(filed.settings.mergeCheckCommand, null, 'a blank merge check is none');

    const [stored] = await requests(project.id);
    assert.equal(stored.id, filed.itemId);
    assert.equal(stored.state, 'OPEN');
    assert.equal(stored.assignee, 'OWNER', 'a start request is the owner’s from birth');
    assert.equal(stored.assignee_reason, 'DEFAULT');
    assert.equal(stored.asked_by_session_id, project.sessionId, 'it records who asked');
    assert.equal(stored.dedupe_key, 'START_REQUEST');
    assert.equal(stored.title, 'Start this project?');
    assert.equal(stored.escalate_at, null, 'already the owner’s: nowhere to escalate to');
    assert.deepEqual(stored.payload.warnings, [],
      'the warnings are the coordinator’s: answered, and not filed for the owner’s card');
    assert.equal(stored.payload.why, SUGGESTED.why);
    assert.equal(stored.payload.criteriaDigest, await seal(project.id),
      'it names the seal the start door will confirm');
    assert.match(stored.payload.planDigest, /^[0-9a-f]{64}$/);
    assert.equal(stored.payload.repository, 'https://example.invalid/orbit/start-request');

    // Both warnings are needed for either to be there: a merge check set, and the tasks on auto-run,
    // leave a request with none.
    const clean = await planned('no-warnings');
    assert.deepEqual((await ask(clean.id, clean.sessionId)).warnings, []);

    // Automatic left out is suggested on, which is how the owner's card opens whatever is sent.
    const unsaid = await planned('automatic-unsaid');
    const { automatic: _left, ...withoutAutomatic } = SUGGESTED;
    const suggestedOn = await ask(unsaid.id, unsaid.sessionId, withoutAutomatic as ProjectStartRequestBody);
    assert.equal(suggestedOn.settings.automatic, true);
    const [unsaidStored] = await requests(unsaid.id);
    assert.equal(unsaidStored.payload.settings.automatic, true);

    // The owner reads it beside the exceptions rather than among them: a client that predates the
    // kind would draw every `needsYou` row it cannot name as an exception escalated to them.
    const view = await openItems.list(ownerId, project.id);
    assert.equal(view.startRequest?.itemId, filed.itemId);
    assert.equal(view.startRequest?.kind, 'START_REQUEST');
    assert.equal(view.startRequest?.title, 'Start this project?');
    // The branch a start with none named would land on is the server's to say, on every read: the
    // title's slug and 8 characters of the id. It is read, never filed, so the stored payload has none.
    const defaultBranch = `refs/heads/project/warnings-${uuidToBase62(project.id).slice(0, 8)}`;
    assert.equal('defaultProjectBranchName' in stored.payload, false, 'the default is not filed');
    assert.deepEqual(view.startRequest?.startRequest, { ...stored.payload, defaultProjectBranchName: defaultBranch });
    assert.equal(view.startRequest?.detailLine,
      `project/warnings-${uuidToBase62(project.id).slice(0, 8)} · Automatic on · 3 tasks at a time · no merge check`);
    assert.deepEqual(view.startRequest?.actions, []);
    assert.deepEqual(view.needsYou, [], 'not among the exceptions');
    assert.deepEqual(view.withCoordinator, []);
    assert.equal(view.doneRequest, null, 'and a request to start is not one to record the project done');
  });

  // ═══ (3) who may ask ═══════════════════════════════════════════════════════════════════════════

  await t.test('K1: a start request preserves both landing suggestions', async () => {
    const project = await planned('landing-request');
    const filed = await ask(project.id, project.sessionId, { ...SUGGESTED,
      landingCheckCommand: 'make landing', landingCheckTimeoutSeconds: 180 });
    assert.equal(filed.settings.landingCheckCommand, 'make landing');
    assert.equal(filed.settings.landingCheckTimeoutSeconds, 180);
    const [stored] = await requests(project.id);
    assert.equal(stored.payload.settings.landingCheckCommand, 'make landing');
    assert.equal(stored.payload.settings.landingCheckTimeoutSeconds, 180);
  });

  await t.test('(3) only the coordinating conversation may ask; the Automatic switch is not asked', async () => {
    const project = await planned('who-may-ask');
    const stranger = await conversation(project.coordinationWorkspaceId, '一个别的会话');
    for (const [label, session] of [
      ['another session', stranger],
      ['no session at all', undefined],
      ['a blank session header', '   '],
    ] as const) {
      const refusal = await refused(() => ask(project.id, session));
      assert.equal(refusal.status, 403, `${label} may not ask`);
      assert.equal(refusal.body.code, 'START_REQUEST_COORDINATOR_ONLY');
    }
    assert.deepEqual(await requests(project.id), [], 'and the refusals filed nothing');

    // The conversation the project points at asks with Automatic off — the switch is one of the
    // settings being asked for, not a condition of asking.
    const filed = await ask(project.id, ` ${project.sessionId} `);
    assert.equal(filed.state, 'OPEN');
  });

  // ═══ (3b) the retired Automatic switch (docs/all-projects-automatic-design.md §3.4) ═════════════

  await t.test('(3b) a request that says Automatic off is 409 PROJECT_ALWAYS_AUTOMATIC and files nothing', async () => {
    const project = await planned('retired-switch');
    const rowOf = async () => (await sql.query<{ row: unknown }>(
      `SELECT to_jsonb(p) AS "row" FROM "project" p WHERE p."id" = $1::uuid`, [project.id],
    )).rows[0].row;
    const before = await rowOf();

    // An old runner always sends the field, `true` unless its agent asked for off.
    const refusal = await refused(() => ask(project.id, project.sessionId, { ...SUGGESTED, automatic: false }));
    assert.equal(refusal.status, 409);
    assert.equal(refusal.body.code, 'PROJECT_ALWAYS_AUTOMATIC');
    assert.equal(refusal.body.message,
      'Every project is Automatic now: its coordinator decides when tasks are done, handles failed '
        + 'checks and merges a project branch into main. Leave `automatic` out and send the request '
        + 'again: nothing was filed.');
    assert.deepEqual(await requests(project.id), [], 'the refused request was filed');
    assert.deepEqual(await rowOf(), before, 'the refused request wrote to the project');
    assert.equal((await openItems.list(ownerId, project.id)).startRequest, null, 'the owner was asked');

    // On, as that runner sends it for every other request, and left out, as a current one does:
    // both file the request, and the settings it carries name Automatic on for the installed
    // clients that will not read them without it.
    const on = await ask(project.id, project.sessionId, { ...SUGGESTED, automatic: true });
    assert.equal(on.state, 'OPEN');
    assert.equal(on.settings.automatic, true);
    const { automatic: _left, ...withoutAutomatic } = SUGGESTED;
    const absent = await ask(project.id, project.sessionId, withoutAutomatic as ProjectStartRequestBody);
    assert.equal(absent.itemId, on.itemId, 'on and left out are the same request: the one already open');
    assert.equal(absent.alreadyOpen, true);
    assert.equal(absent.settings.automatic, true);
    const stored = await requests(project.id);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].payload.settings.automatic, true);
    assert.deepEqual(await rowOf(), before, 'a start request writes nothing to the project, Automatic included');
  });

  // ═══ (4) a started project ═════════════════════════════════════════════════════════════════════

  await t.test('(4) a project that has started is 409 PROJECT_ALREADY_STARTED', async () => {
    const project = await planned('already-started');
    await acceptance.startProject(ownerId, project.id, {
      criteriaDigest: await seal(project.id),
      line: 'PROJECT_BRANCH',
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'npm test',
    });
    const refusal = await refused(() => ask(project.id, project.sessionId));
    assert.equal(refusal.status, 409);
    assert.equal(refusal.body.code, 'PROJECT_ALREADY_STARTED');
    assert.deepEqual(await requests(project.id), []);
  });

  // ═══ (5) one open request: a newer one supersedes, the same one again writes nothing ═══════════

  await t.test('(5) a newer request supersedes the open one; the same request again is the same row', async () => {
    const project = await planned('asked-twice');
    const first = await ask(project.id, project.sessionId);
    const again = await ask(project.id, project.sessionId);
    assert.equal(again.itemId, first.itemId, 'the same request re-sent is the one already open');
    assert.equal(again.alreadyOpen, true);
    assert.equal((await requests(project.id)).length, 1, 'and it wrote nothing');

    const second = await ask(project.id, project.sessionId, { ...SUGGESTED, maxConcurrentTasks: 2 });
    assert.notEqual(second.itemId, first.itemId);
    assert.deepEqual(second.superseded, { itemId: first.itemId }, 'it says which request it replaced');
    const [old, current] = await requests(project.id);
    assert.equal(old.id, first.itemId);
    assert.equal(old.state, 'SUPERSEDED');
    assert.equal(old.superseded_by_item_id, second.itemId, 'the old one names its successor');
    assert.equal(old.resolved_by, 'COORDINATOR');
    assert.equal(old.resolved_by_session_id, project.sessionId);
    assert.equal(current.id, second.itemId);
    assert.equal(current.state, 'OPEN');
    assert.equal(current.payload.settings.maxConcurrentTasks, 2);
    assert.equal((await openItems.list(ownerId, project.id)).startRequest?.itemId, second.itemId,
      'the owner is shown the newer one, and only it');
  });

  // ═══ (6) the plan moving under a request ══════════════════════════════════════════════════════

  await t.test('(6) a task filed before the start supersedes the request; so does a criteria edit', async () => {
    const project = await planned('plan-moved');
    const filed = await ask(project.id, project.sessionId);
    assert.equal((await openItems.list(ownerId, project.id)).startRequest?.itemId, filed.itemId,
      'drawn while the plan is the one it was made about');

    // The coordinator files one more task after asking.
    await task(project.id, 'plan-moved · C', {
      assigneeId: project.coordinationWorkspaceId,
      criterionDefinitionId: project.criteria[0],
    });
    const view = await openItems.list(ownerId, project.id);
    assert.equal(view.startRequest, null, 'the owner is no longer shown a card for a plan that moved');
    const [moved] = await requests(project.id);
    assert.equal(moved.state, 'SUPERSEDED');
    assert.equal(moved.resolved_by, 'PLATFORM');
    assert.equal(moved.superseded_by_item_id, null, 'nothing replaced it: the coordinator asks again');
    assert.match(moved.resolution_note ?? '', /tasks or their dependencies/);

    // Asked again about the plan as it now stands, and then the criteria move.
    const refiled = await ask(project.id, project.sessionId);
    assert.equal(refiled.superseded, null, 'the moved request was already superseded');
    await state(project.id, [FIRST, SECOND, ADDED]);
    assert.equal((await openItems.list(ownerId, project.id)).startRequest, null);
    const edited = (await requests(project.id)).find((row) => row.id === refiled.itemId)!;
    assert.equal(edited.state, 'SUPERSEDED');
    assert.match(edited.resolution_note ?? '', /criteria/);
  });

  // ═══ (7) the start door answers the request ═══════════════════════════════════════════════════

  await t.test('(7) starting the project resolves its request, and marks what the owner changed', async () => {
    const project = await planned('answered');
    const filed = await ask(project.id, project.sessionId);
    // The projects list reads the same open request — the row's "Needs you · Ready to start" — off
    // the items it already aggregates, and says when it was asked.
    const listed = async (projectId: string) =>
      (await projects.list(ownerId)).find((row) => row.id === projectId)?.attention.startRequest;
    const asking = await listed(project.id);
    assert.ok(asking, 'the list carries the open request');
    assert.ok(asking.waitingSince instanceof Date);
    const started = await acceptance.startProject(ownerId, project.id, {
      criteriaDigest: await seal(project.id),
      line: 'PROJECT_BRANCH',
      automatic: true,
      maxConcurrentTasks: 2,
      mergeCheckCommand: 'npm test',
      requestId: filed.itemId,
    });
    assert.deepEqual(started.differsFromRequest, ['maxConcurrentTasks'],
      'measured against what the coordinator suggested: the owner changed the concurrency');

    const [answered] = await requests(project.id);
    assert.equal(answered.state, 'RESOLVED');
    assert.equal(answered.resolution, 'APPROVED');
    assert.equal(answered.resolved_by, 'USER', 'the owner answered it by starting the project');
    assert.equal(answered.resolved_by_user_id, ownerId);
    const [confirmation] = (await sql.query<{ started_with: ProjectStartRecord }>(
      `SELECT "started_with" FROM "project_standard_set_confirmation" WHERE "project_id" = $1::uuid`,
      [project.id],
    )).rows;
    assert.deepEqual(confirmation.started_with.differsFromRequest, ['maxConcurrentTasks'],
      'the start records the difference, for the receipt and the coordinator’s card');
    assert.equal((await openItems.list(ownerId, project.id)).startRequest, null);
    assert.equal(await listed(project.id), null, 'a started project asks nothing on the list');

    // A request left OPEN beside a start — nothing does that today, the start answers it in its own
    // transaction — still asks nobody anything on the list: it counts only while `started_at` is null.
    const leftOpen = await planned('answered-left-open');
    await ask(leftOpen.id, leftOpen.sessionId);
    assert.ok(await listed(leftOpen.id));
    await sql.query(`UPDATE "project" SET "started_at" = now() WHERE "id" = $1::uuid`, [leftOpen.id]);
    assert.equal((await requests(leftOpen.id))[0].state, 'OPEN');
    assert.equal(await listed(leftOpen.id), null, 'a started project asks nothing, whatever is left open');

    // A start that names no request — the owner's own Start… — answers the open one all the same:
    // a started project has nothing left to ask.
    const unnamed = await planned('answered-unnamed');
    await ask(unnamed.id, unnamed.sessionId);
    await acceptance.startProject(ownerId, unnamed.id, {
      criteriaDigest: await seal(unnamed.id),
      line: 'PROJECT_BRANCH',
      automatic: true,
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'npm test',
    });
    const [resolved] = await requests(unnamed.id);
    assert.equal(resolved.state, 'RESOLVED');
    assert.equal(resolved.resolution, 'APPROVED');

    // A request id that is not this project's start request is refused, and nothing starts.
    const stray = await planned('answered-stray');
    const strayRefusal = await refused(async () => acceptance.startProject(ownerId, stray.id, {
      criteriaDigest: await seal(stray.id),
      line: 'MAIN',
      maxConcurrentTasks: 1,
      mergeCheckCommand: null,
      requestId: filed.itemId,
    }));
    assert.equal(strayRefusal.status, 404, 'another project’s request answers nothing here');
    const [strayRow] = (await sql.query<{ started_at: Date | null }>(
      `SELECT "started_at" FROM "project" WHERE "id" = $1::uuid`, [stray.id],
    )).rows;
    assert.equal(strayRow.started_at, null, 'and the refused start wrote nothing');
  });

  // ═══ (8) ask_owner before the start ═══════════════════════════════════════════════════════════

  await t.test('(8) before the start, with Automatic off, the coordinator can ask and hears back', async () => {
    const project = await planned('asks-first');
    const asked = await openItems.askOwner(ownerId, project.id, project.sessionId, {
      question: 'Should B wait for A to land, or start beside it?',
      options: [{ label: 'Wait for A' }, { label: 'Start beside it' }],
      recommendedOption: 0,
      clientQuestionId: 'before-start',
    });
    assert.equal(asked.state, 'OPEN', 'filed, although nothing has started and Automatic is off');
    const stranger = await conversation(project.coordinationWorkspaceId, '不是协调会话');
    const refusal = await refused(() => openItems.askOwner(ownerId, project.id, stranger, {
      question: 'May I?',
    }));
    assert.equal(refusal.status, 403, 'still only the coordinating conversation');
    assert.equal(refusal.body.code, 'ASK_OWNER_COORDINATOR_ONLY');

    const answered = await openItems.answerOpenItem(ownerId, project.id, asked.itemId, { option: 0 });
    assert.equal(answered.resolution, 'ANSWERED');
    assert.equal(answered.delivery?.sessionId, project.sessionId,
      'the answer reaches the coordinator with the switch off');
    const { rows: turns } = await sql.query<{ client_turn_id: string; content: string }>(
      `SELECT "client_turn_id", "content" FROM "conversation_turn"
        WHERE "session_id" = $1::uuid AND "client_turn_id" LIKE 'owner-answer:v1:%'`,
      [project.sessionId],
    );
    assert.deepEqual(turns.map((turn) => turn.client_turn_id),
      [`owner-answer:v1:${asked.itemId}:${project.sessionId}`]);
    assert.ok(turns[0].content.includes('Wait for A'), 'carrying what the owner chose');
  });

  // ═══ (9) a start request and a done request ═══════════════════════════════════════════════════

  await t.test('(9) an open start request holds back a request to record the project done', async () => {
    const project = await planned('start-before-done');
    const filed = await ask(project.id, project.sessionId);
    /** What `project_request_done` is refused for, by code, and the owner items it names. */
    const doneRefusal = async () => {
      const refusal = await refused(() => door.requestDone(runner, project.sessionId, project.id, {
        judgment: 'Everything is done.',
        gaps: [],
      } as never));
      assert.equal(refusal.status, 409);
      assert.equal(refusal.body.code, 'DONE_REQUEST_NOT_READY');
      const findings = (refusal.body as unknown as {
        findings: Array<{ code: string; items: Array<{ itemId: string; kind: string }> }>;
      }).findings;
      return findings.find((finding) => finding.code === 'DONE_OWNER_ITEMS_OPEN')?.items ?? [];
    };
    assert.deepEqual(
      (await doneRefusal()).map((item) => `${item.kind} ${item.itemId}`),
      [`START_REQUEST ${filed.itemId}`],
      'the start the owner has not answered is an item waiting on them',
    );

    await acceptance.startProject(ownerId, project.id, {
      criteriaDigest: await seal(project.id),
      line: 'PROJECT_BRANCH',
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'npm test',
      requestId: filed.itemId,
    });
    assert.deepEqual(await doneRefusal(), [],
      'answered by the start, it holds nothing back — the plan’s unfinished work still does');
  });

  // ═══ (10) the merge check's budget ═══════════════════════════════════════════════════════════

  await t.test('(10a) the budget the card set is written by the start, and handed to the runner', async () => {
    const project = await planned('check-budget');
    // A budget the project already carries, so the start's number is seen to win rather than to agree.
    await setBudget(project.id, 600);

    const filed = await ask(project.id, project.sessionId, { ...SUGGESTED, mergeCheckTimeoutSeconds: 90 });
    assert.equal(filed.settings.mergeCheckTimeoutSeconds, 90,
      'the coordinator’s budget is on the request the owner’s card is drawn from');
    assert.equal((await requests(project.id))[0].payload.settings.mergeCheckTimeoutSeconds, 90,
      'and on the row the card is read off, not only in the answer');
    assert.equal(await storedBudget(project.id), 600, 'the request writes nothing to the binding');

    // The owner presses Start on that card. What the press sends is what the card showed — the
    // suggestion, which they may have changed — so the start names the budget it is pressed with
    // (`startBody` in the web card, and the same field on the door).
    await acceptance.startProject(ownerId, project.id, {
      criteriaDigest: await seal(project.id),
      line: 'PROJECT_BRANCH',
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'npm test',
      mergeCheckTimeoutSeconds: 90,
      requestId: filed.itemId,
    });
    assert.equal(await storedBudget(project.id), 90, 'the binding holds the budget the card set');
    assert.equal((await projects.integration(ownerId, project.id)).mergeCheckTimeoutSeconds, 90,
      'and the project read a reader asks for it shows the same number');

    // The relay hands the landing over with that budget on the project's check — and the task's own
    // acceptance, whose budget the start says nothing about, still on the default hour.
    const landing = await queuedLanding(project.id, 'check-budget');
    assert.deepEqual((await claimed(landing)).checks, [
      {
        name: 'TASK_ACCEPTANCE', command: 'true', expectedExitCode: 0,
        timeoutSeconds: DEFAULT_CHECK_TIMEOUT_SECONDS,
      },
      { name: 'LANDING_CHECK', command: 'npm test', expectedExitCode: 0, timeoutSeconds: 90 },
    ]);
  });

  await t.test('(10b) a start that names no budget leaves the check on the default hour', async () => {
    const project = await planned('check-default');
    const filed = await ask(project.id, project.sessionId);
    assert.equal(filed.settings.mergeCheckTimeoutSeconds, undefined, 'no budget was suggested');

    await acceptance.startProject(ownerId, project.id, {
      criteriaDigest: await seal(project.id),
      line: 'PROJECT_BRANCH',
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'npm test',
      requestId: filed.itemId,
    });
    assert.equal(await storedBudget(project.id), null, 'a start that names no budget writes none');

    const landing = await queuedLanding(project.id, 'check-default');
    assert.equal(await claimedBudget(landing), DEFAULT_CHECK_TIMEOUT_SECONDS,
      'and the claim hands the check the one-hour default');
  });

  await t.test('(10c) unnamed keeps the binding’s budget; null is the naming that clears it', async () => {
    // A client that does not know the field — an older native start card — sends no such thing, and
    // a start that read that as "no budget" would clear one its owner never saw.
    const unnamed = await planned('check-unnamed');
    await setBudget(unnamed.id, 600);
    await acceptance.startProject(ownerId, unnamed.id, {
      criteriaDigest: await seal(unnamed.id),
      line: 'PROJECT_BRANCH',
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'npm test',
    });
    assert.equal(await storedBudget(unnamed.id), 600, 'the budget the binding had stands');

    // Same binding, and this time the start says "no budget of its own": the box was left empty.
    const cleared = await planned('check-cleared');
    await setBudget(cleared.id, 600);
    await acceptance.startProject(ownerId, cleared.id, {
      criteriaDigest: await seal(cleared.id),
      line: 'PROJECT_BRANCH',
      maxConcurrentTasks: 3,
      mergeCheckCommand: 'npm test',
      mergeCheckTimeoutSeconds: null,
    });
    assert.equal(await storedBudget(cleared.id), null, 'null is the naming that clears it');
    const landing = await queuedLanding(cleared.id, 'check-cleared');
    assert.equal(await claimedBudget(landing), DEFAULT_CHECK_TIMEOUT_SECONDS);
  });

  await t.test('(10d) a budget with no repository is refused with the check it belongs to', async () => {
    // A budget is a merge check setting, and this project names no repository to record one on: the
    // plan is refused before the owner's card is filed, rather than starting a project whose check
    // the start would then have to drop.
    const project = await planned('budget-no-repo', { repoUrl: null });
    const refusal = await refused(() => ask(project.id, project.sessionId, {
      ...SUGGESTED, line: 'MAIN', mergeCheckCommand: undefined, mergeCheckTimeoutSeconds: 900,
    }));
    assert.equal(refusal.status, 409);
    assert.deepEqual(codes(refusal.body.findings), ['REFUSE START_REPOSITORY_UNKNOWN']);
    assert.deepEqual(await requests(project.id), [], 'and nothing was filed');
  });
});
