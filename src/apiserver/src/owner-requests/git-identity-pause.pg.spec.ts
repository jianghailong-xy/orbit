import { seedPromotionRequest } from '../test-support/promotion-request';
/**
 * AN UNATTENDED GIT WRITE THAT HITS A MISSING IDENTITY PAUSES, ASKS THE OWNER ONCE, AND RESUMES — OVER A REAL POSTGRESQL.
 *
 * Project 356pFGD8nv5q5Y3KvudDP, criterion "An unattended write (session commit or checkpoint, merge, landing) that hits
 * a missing identity stops without failing the session or task. It raises one owner request naming the repository and
 * runner, and answering it sets the repository identity and resumes the write."
 *
 * Through the doors a runner and the owner use, over real rows:
 *   (1) a session's Commit and a Merge of another session on the same repository, each answered GIT_IDENTITY_MISSING by
 *       the runner: neither session is failed, and exactly one PENDING GIT_IDENTITY request names the repository and
 *       runner, holding both writes;
 *   (2) a blank or multi-line answer is refused in plain English, nothing is sent to the runner and nothing is written;
 *   (3) a declined answer leaves the writes paused (a later paused write on the repository asks again);
 *   (4) answering sends the main-checkout set_identity action to that runner with the name and email; once it reports
 *       done the request is DONE and the paused Commit and Merge are queued again, then committed and merged;
 *   (5) a task's landing refused the same way leaves the task DONE with no integration item and its landing open, raises
 *       one request, and answering it queues the next generation, which lands;
 *   (6) a commit whose door refuses the resume (a turn is running when the owner answers) stays paused, WAITING, and the
 *       sweep queues it once the session is idle — committed with no second answer;
 *   (7) a promotion's check, and then its confirmed landing into main, refused the same way: the candidate stays
 *       CHECKING, then CONFIRMED with the owner's confirmation kept, no integration item is opened, and each answer
 *       resumes it through the candidate's own door until it is MERGED.
 * That the commit made afterwards carries the answered identity is the runner's to show:
 * src/runner-go/git_identity_resume_test.go.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/owner-requests/git-identity-pause.pg.spec.ts
 *
 * Not destructive: every id is freshly generated and every assertion is scoped to the rows it made.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';
import { Prisma, PrismaClient, RunnerStatus, SessionDispatchOrigin, TaskStatus } from '@prisma/client';
import {
  GIT_IDENTITY_CAPABILITY,
  GIT_IDENTITY_COPY,
  GIT_IDENTITY_KIND,
  GIT_IDENTITY_MISSING_CODE,
  MAIN_CHECKOUT_GIT_CAPABILITY,
  RunEventType,
  RunStatus,
  RunStatus as SharedRunStatus,
  uuidToBase62,
  type GitIdentityPayload,
  type IntegrationJobCommand,
  type IntegrationJobResultRequest,
  type MainCheckoutActionCommand,
} from '@orbit/shared';
import { Client } from 'pg';

import { addTwins } from '../common/public-id-body';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND } from '../projects/project-integration-job';
import { configureProjectIntegration } from '../projects/project-integration-line';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { ProjectPromotionService } from '../projects/project-promotion.service';
import type { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { MainCheckoutService } from '../workspaces/main-checkout.service';
import { GitIdentityRequestsService } from './git-identity-requests.service';
import { OwnerRequestsService } from './owner-requests.service';
import { OwnerSecretsService } from './owner-secrets.service';
import '../test-support/dequeue-under-lease';
import { WORD_SELECT, wordOf } from '../test-support/session-word';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const CAPABLE = [INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND, GIT_IDENTITY_CAPABILITY, MAIN_CHECKOUT_GIT_CAPABILITY];
const LEASE = randomUUID();
const SOURCE = 'a'.repeat(40);
const TARGET_BEFORE = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const LANDED = '3'.repeat(40);
const LANDED_TREE = '4'.repeat(40);
const LINE_BEFORE = '2'.repeat(40);
const TASK_TIP = '1'.repeat(40);
const MAIN_CHECKED = '5'.repeat(40);
const CHECK_MERGE = '6'.repeat(40);
const CHECKED_TREE = '7'.repeat(40);
const MERGE_COMMIT = '8'.repeat(40);

type Result = Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'>;

interface Stack {
  db: PrismaClient;
  sessions: SessionsService;
  tasks: TasksService;
  jobs: IntegrationJobRelay;
  api: RunnerApiController;
  drain: RealtimeService;
  mainCheckout: MainCheckoutService;
  requests: OwnerRequestsService;
  gitIdentity: GitIdentityRequestsService;
  promotions: ProjectPromotionService;
}

function connect(url: string): Stack {
  const db = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const push = new Proxy({}, { get: () => async () => undefined }) as never;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const openItems = new ProjectOpenItemService(prisma, sessions);
  const tasks = new TasksService(prisma, sessions, realtime, undefined, undefined, undefined, openItems);
  const jobs = new IntegrationJobRelay(prisma, openItems);
  const promotions = new ProjectPromotionService(prisma);
  const api = new RunnerApiController(
    prisma, queue, realtime, push, {} as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
    undefined, undefined, tasks, undefined, undefined, openItems, jobs, undefined, promotions,
  );
  const requests = new OwnerRequestsService(prisma, new OwnerSecretsService(prisma));
  const gitIdentity = new GitIdentityRequestsService(prisma, requests, sessions, realtime);
  gitIdentity.timeoutMs = 30_000;
  return {
    db, sessions, tasks, jobs, api, drain: new RealtimeService(prisma, push), mainCheckout: new MainCheckoutService(prisma),
    requests, gitIdentity, promotions,
  };
}

interface World { label: string; ownerId: string; runnerId: string; workspaceId: string; runnerName: string }

async function world(db: PrismaClient, label: string): Promise<World> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const runnerName = `${label}-runner`;
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@git-identity.invalid`, name: 'The account owner', passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: runnerName, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
      capabilities: CAPABLE, capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true,
      repoUrl: `https://git.invalid/orbit/${label}.git`, workDir: `/srv/${label}`,
    },
  });
  await db.workspaceMachine.create({ data: { workspaceId, ownerId, runnerId, workDir: `/srv/${label}` } });
  return { label, ownerId, runnerId, workspaceId, runnerName };
}

/** A finished run on a worktree branch whose checkout still holds work its branch does not. */
async function finishedSession(db: PrismaClient, w: World, label: string): Promise<string> {
  const id = randomUUID();
  await db.session.create({
    data: {
      id, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runnerId,
      title: label, prompt: 'ship the feature', provider: 'claude', providerBuiltin: true,
      dispatchOrigin: SessionDispatchOrigin.USER, turnState: null, startedAt: new Date(Date.now() - 7_200_000),
      finishedAt: new Date(Date.now() - 3_600_000), numTurns: 1, branch: `orbit/${label}-${id.slice(0, 8)}`,
      isolationStatus: 'worktree', worktreeDirty: true,
    },
  });
  return id;
}

const pendingRequests = (db: PrismaClient, ownerId: string) =>
  db.ownerRequest.findMany({ where: { ownerId, kind: GIT_IDENTITY_KIND, state: 'PENDING' } });

/** A queued Commit as the runner performs it on a repository git has no identity for. */
async function commitRefused(s: Stack, w: World, id: string, root: string) {
  const [command] = await s.drain.drainCommitRequests(w.runnerId, LEASE);
  assert.equal(command?.sessionId, id, 'the heartbeat hands out the queued commit');
  await s.api.commitResult({ id: w.runnerId, ownerId: w.ownerId } as never, id, {
    operationId: command!.operationId, leaseOwner: LEASE, status: 'error', code: GIT_IDENTITY_MISSING_CODE, root,
    message: `GIT_IDENTITY_MISSING: git has no user name or email for ${root}; nothing was committed.`,
    summary: 'Git has no name or email for this repository, so nothing was committed. Add them to continue.',
  });
}

/** A queued Merge as the runner performs it on a repository git has no identity for. */
async function mergeRefused(s: Stack, w: World, id: string, root: string) {
  const [command] = await s.drain.drainMergeRequests(w.runnerId, LEASE);
  assert.equal(command?.sessionId, id, 'the heartbeat hands out the queued merge');
  await s.api.mergeResult({ id: w.runnerId, ownerId: w.ownerId } as never, id, {
    operationId: command!.operationId, leaseOwner: LEASE, status: 'error', code: GIT_IDENTITY_MISSING_CODE, root,
    sourceSha: SOURCE, targetBranch: 'main',
    message: `GIT_IDENTITY_MISSING: git has no user name or email for ${root}; nothing was committed.`,
  });
}

/**
 * The owner's answer, with the runner answering the set_identity it is sent the way it does: handed out at a heartbeat,
 * reported with `status`. Returns the command the runner was handed and the answer's outcome.
 */
async function answerWithRunner(
  s: Stack, w: World, requestId: string, name: string, email: string, status: 'done' | 'refused' = 'done',
): Promise<{ command: MainCheckoutActionCommand; answered: unknown }> {
  const answering = s.gitIdentity.answer(w.ownerId, requestId, { name, email }, 'web')
    .then((view) => ({ ok: true as const, view }), (error: unknown) => ({ ok: false as const, error }));
  let handed: { id: string; command: MainCheckoutActionCommand } | null = null;
  for (let i = 0; i < 100 && !handed; i++) {
    const out = await s.mainCheckout.dispatch({ runnerId: w.runnerId, capabilities: CAPABLE });
    const action = out.find((r) => r.op === 'action');
    if (action && action.op === 'action') handed = { id: action.id, command: action.command };
    else await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(handed, 'the runner was handed the set_identity action');
  await s.mainCheckout.actionResult(w.runnerId, handed.id, {
    requestId: handed.command.requestId, kind: handed.command.kind, root: handed.command.root, status,
    ...(status === 'refused' ? { code: 'ACTION_FAILED', gitMessage: 'could not lock config file .git/config' } : {}),
    finishedAt: new Date().toISOString(),
  } as never);
  const answered = await answering;
  return { command: handed.command, answered };
}

async function refusedWith(call: () => Promise<unknown>, status: number, message: RegExp) {
  await assert.rejects(call, (error: unknown) => {
    assert.ok(error instanceof HttpException, `refused with ${String(error)}`);
    assert.equal(error.getStatus(), status);
    const body = error.getResponse() as { message?: string };
    assert.match(String(body.message ?? error.message), message);
    return true;
  });
}

interface ProjectWorld extends World { projectId: string }

async function projectWorld(s: Stack, label: string): Promise<ProjectWorld> {
  const w = await world(s.db, label);
  const projectId = randomUUID();
  await s.db.project.create({
    data: {
      id: projectId, ownerId: w.ownerId, title: `${label} project`, goal: 'a landing pauses on a missing identity',
      coordinatorWorkspaceId: w.workspaceId,
    },
  });
  await s.db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  await s.db.$transaction((tx) => configureProjectIntegration(tx, {
    ownerId: w.ownerId, projectId, settings: { line: 'PROJECT_BRANCH' },
  }));
  return { ...w, projectId };
}

/** A code task settled DONE by its acceptance command through the runner's doors; its DONE queues its landing. */
async function doneCodeTask(s: Stack, w: ProjectWorld, label: string): Promise<{ taskId: string; sessionId: string }> {
  const title = `${label} ${randomUUID().slice(0, 8)}`;
  const declared = await s.tasks.create(w.ownerId, {
    title, assigneeId: w.workspaceId, projectId: w.projectId, acceptanceCommand: 'exit 0', acceptanceExpectedExitCode: 0,
  });
  const sessionId = randomUUID();
  const turnId = randomUUID();
  await s.db.session.create({
    data: {
      id: sessionId, ownerId: w.ownerId, creatorId: w.ownerId, taskId: declared.id, workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId, title, prompt: title, provider: 'claude', turnState: 'IN_FLIGHT',
      dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: true, startedAt: new Date(),
      branch: `orbit/${label}-${sessionId.slice(0, 8)}`,
      worktreeBranch: `orbit/${label}-${sessionId.slice(0, 8)}`, worktreeDirty: false, isolationStatus: 'worktree',
      baseSha: '0'.repeat(40),
    },
  });
  await s.db.conversationTurn.create({
    data: {
      id: turnId, sessionId, seq: 1, clientTurnId: `message:${turnId}`, kind: 'message', content: 'execute the task',
      status: 'IN_FLIGHT', deliveredAt: new Date(),
    },
  });
  await s.api.events({ id: w.runnerId }, sessionId, {
    events: [{ seq: 1, type: RunEventType.ASSISTANT, ts: new Date().toISOString(), turnId, payload: { text: 'the work is on the branch' } }],
  });
  await s.api.turnComplete({ id: w.runnerId }, sessionId, { turnId, status: SharedRunStatus.SUCCEEDED });
  const acceptance = await (s.api as unknown as {
    dequeueTurn: (sessionId: string, runnerId: string, leaseGeneration: string | null) =>
      Promise<{ turnId: string; taskAcceptance?: boolean } | null>;
  }).dequeueTurn(sessionId, w.runnerId, null);
  assert.equal(acceptance?.taskAcceptance, true, 'the acceptance command was queued for the task');
  await s.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId: acceptance!.turnId, status: SharedRunStatus.SUCCEEDED, subtype: 'shell', shellExitCode: 0, shellOutput: '',
  });
  const task = await s.db.task.findUniqueOrThrow({ where: { id: declared.id }, select: { status: true } });
  assert.equal(task.status, TaskStatus.DONE, 'the acceptance command agreed');
  const ending = await s.db.session.findUniqueOrThrow({
    where: { id: sessionId }, select: { cancelRequestedAt: true, ...WORD_SELECT, inboxLeaseOwner: true },
  });
  if (ending.cancelRequestedAt && wordOf(ending) === RunStatus.AWAITING_INPUT) {
    await s.api.finalize({ id: w.runnerId }, sessionId, {
      status: SharedRunStatus.SUCCEEDED, subtype: 'success', numTurns: 2, costUsd: 0,
      ...(ending.inboxLeaseOwner ? { leaseOwner: ending.inboxLeaseOwner } : {}),
    } as never);
  }
  return { taskId: declared.id, sessionId };
}

async function onlyClaim(s: Stack, w: World, kind = 'LAND_TASK'): Promise<IntegrationJobCommand> {
  const claimed = await s.jobs.dispatch({ runnerId: w.runnerId, leaseOwner: `lease-${w.label}`, draining: false, capabilities: CAPABLE });
  assert.equal(claimed.length, 1, `expected one ${kind} to be handed out`);
  assert.equal(claimed[0]!.kind, kind);
  return claimed[0]!;
}

/** What a runner answers for an integration job on a repository git has no identity for (integrationIdentityResult). */
const identityRefused = (root: string): Result => ({
  state: 'ERROR', phase: 'FETCH', errorCode: GIT_IDENTITY_MISSING_CODE,
  errorDetail: { root, detail: `GIT_IDENTITY_MISSING: git has no user name or email for ${root}` },
});

async function report(s: Stack, w: World, job: IntegrationJobCommand, result: Result): Promise<void> {
  const row = await s.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: job.jobId } });
  await seedPromotionRequest(s.db, row.projectId);
  const answer = await s.api.integrationJobResult({ id: w.runnerId }, job.jobId, {
    claimGeneration: job.claimGeneration, leaseOwner: job.leaseOwner, ...result,
  });
  assert.equal(answer.accepted, true, `the result route refused ${result.state}`);
}

test('an unattended git write that hits a missing identity pauses, asks the owner once, and resumes, on PostgreSQL', {
  skip, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const s = connect(url);
  t.after(async () => {
    await s.db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  await t.test('a commit and a merge pause on one request; bad answers are refused; the answer resumes both', async () => {
    const w = await world(s.db, 'commit-merge');
    const root = '/srv/commit-merge';

    // (1) A session's Commit, refused for want of an identity.
    const committing = await finishedSession(s.db, w, 'committing');
    await s.sessions.commitWorktree(w.ownerId, committing);
    await commitRefused(s, w, committing, root);
    const afterCommit = await s.db.session.findUniqueOrThrow({ where: { id: committing } });
    assert.equal(afterCommit.commitStatus, 'error', 'the commit is not reported as done');
    assert.match(afterCommit.commitResultMessage ?? '', new RegExp(`^Paused: git on ${w.runnerName} has no name or email for ${root}\\.`));
    assert.equal(afterCommit.error, null, 'the session is not failed');
    assert.notEqual(afterCommit.lastTurnOutcome, 'FAILED', 'the session is not failed');
    let pending = await pendingRequests(s.db, w.ownerId);
    assert.equal(pending.length, 1, 'one request is raised');
    const [request] = pending;
    const payload = request!.payload as unknown as GitIdentityPayload;
    assert.equal(payload.runnerId, w.runnerId);
    assert.equal(payload.root, root);
    assert.equal(request!.askedBySessionId, committing, 'it shows in the session whose write paused');
    assert.match(request!.title, new RegExp(`^Git on ${w.runnerName} needs a name and email for commit-merge$`));
    assert.match(request!.why, new RegExp(`Git on ${w.runnerName} has no name or email for ${root}`));
    assert.match(request!.why, /\.git\/config only/);
    assert.match(request!.why, /Nothing was committed yet\./);

    // A redelivered result is the same write: still one request, one paused write.
    // (1b) A Merge of another session on the same repository and runner joins that request.
    const merging = await finishedSession(s.db, w, 'merging');
    await s.db.session.update({ where: { id: merging }, data: { worktreeDirty: false } });
    await s.sessions.mergeToMain(w.ownerId, merging, 'main', undefined, { requestedBy: 'USER', pinnedSourceSha: SOURCE });
    await mergeRefused(s, w, merging, root);
    const afterMerge = await s.db.session.findUniqueOrThrow({ where: { id: merging } });
    assert.equal(afterMerge.mergeStatus, 'error');
    assert.match(afterMerge.mergeError ?? '', /^Paused: git on .* has no name or email for \/srv\/commit-merge\./);
    assert.equal(afterMerge.error, null, 'the merging session is not failed');
    assert.equal(await s.db.sessionMergeReceipt.count({ where: { sessionId: merging } }), 0,
      'nothing was attempted, so no merge outcome is recorded');
    pending = await pendingRequests(s.db, w.ownerId);
    assert.equal(pending.length, 1, 'a second paused write on the same repository raises no second request');
    assert.deepEqual(
      (pending[0]!.payload as unknown as GitIdentityPayload).paused.map((p) => [p.kind, p.sessionId]),
      [['COMMIT', committing], ['MERGE', merging]],
    );

    // (2) A blank or multi-line answer: refused in plain English, nothing sent, nothing written.
    const actionsBefore = await s.db.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } });
    await refusedWith(() => s.gitIdentity.answer(w.ownerId, request!.id, { name: '  ', email: 'ada@example.invalid' }),
      400, /^The git name is blank\. Enter one\. Nothing was saved\.$/);
    await refusedWith(() => s.gitIdentity.answer(w.ownerId, request!.id, { name: 'Ada', email: 'ada@example.invalid\n[core]' }),
      400, /^The git email must be one line\. Nothing was saved\.$/);
    await refusedWith(() => s.gitIdentity.answer(w.ownerId, request!.id, { name: 'Ada\nLovelace', email: 'ada@example.invalid' }),
      400, /one line/);
    assert.equal(await s.db.mainCheckoutRequest.count({ where: { ownerId: w.ownerId } }), actionsBefore, 'nothing was sent');
    assert.equal((await s.db.ownerRequest.findUniqueOrThrow({ where: { id: request!.id } })).state, 'PENDING');
    // Marked done by hand is not an answer: it would leave the writes paused with nothing saved.
    await refusedWith(() => s.requests.complete(w.ownerId, request!.id, {}), 400, /git-identity/);

    // The runner refusing to save it leaves the request pending and the writes paused.
    const refused = await answerWithRunner(s, w, request!.id, 'Ada Lovelace', 'ada@example.invalid', 'refused');
    assert.equal((refused.answered as { ok: boolean }).ok, false, 'a refused save is not an answer');
    assert.equal((await s.db.ownerRequest.findUniqueOrThrow({ where: { id: request!.id } })).state, 'PENDING');
    assert.equal((await s.db.session.findUniqueOrThrow({ where: { id: committing } })).commitStatus, 'error');

    // (4) The answer: set_identity sent to that runner for that repository, then both writes asked for again.
    const { command, answered } = await answerWithRunner(s, w, request!.id, ' Ada Lovelace ', 'ada@example.invalid');
    assert.equal((answered as { ok: boolean }).ok, true, `answered: ${String((answered as { error?: unknown }).error)}`);
    assert.equal(command.kind, 'set_identity');
    assert.equal(command.root, root);
    assert.equal((command as unknown as { name: string }).name, 'Ada Lovelace');
    assert.equal((command as unknown as { email: string }).email, 'ada@example.invalid');
    const done = await s.db.ownerRequest.findUniqueOrThrow({ where: { id: request!.id } });
    assert.equal(done.state, 'DONE');
    assert.deepEqual(done.answer, { name: 'Ada Lovelace', email: 'ada@example.invalid' });
    assert.deepEqual(
      (done.payload as unknown as GitIdentityPayload).paused.map((p) => [p.kind, p.resumed?.outcome]),
      [['COMMIT', 'QUEUED'], ['MERGE', 'QUEUED']],
    );
    assert.equal((await s.db.session.findUniqueOrThrow({ where: { id: committing } })).commitStatus, 'pending',
      'the paused commit is queued again');
    assert.equal((await s.db.session.findUniqueOrThrow({ where: { id: merging } })).mergeStatus, 'pending',
      'the paused merge is queued again');

    // ...and the runner, with the identity saved, now does them.
    const [commit] = await s.drain.drainCommitRequests(w.runnerId, LEASE);
    assert.equal(commit?.sessionId, committing);
    await s.api.commitResult({ id: w.runnerId, ownerId: w.ownerId } as never, committing, {
      operationId: commit!.operationId, leaseOwner: LEASE, status: 'committed',
    });
    const [merge] = await s.drain.drainMergeRequests(w.runnerId, LEASE);
    assert.equal(merge?.sessionId, merging);
    assert.equal(merge?.targetBranch, 'main', 'the merge is asked for into the branch it was paused on');
    assert.equal(merge?.requiredSourceSha, SOURCE, 'and with the commit it was first queued with');
    await s.api.mergeResult({ id: w.runnerId, ownerId: w.ownerId } as never, merging, {
      operationId: merge!.operationId, leaseOwner: LEASE, status: 'merged', sourceSha: SOURCE, mergedSha: MERGED,
      targetBranch: 'main', targetShaBefore: TARGET_BEFORE,
    });
    assert.equal((await s.db.session.findUniqueOrThrow({ where: { id: committing } })).commitStatus, 'committed');
    assert.equal((await s.db.session.findUniqueOrThrow({ where: { id: merging } })).mergeStatus, 'merged');
    assert.equal((await pendingRequests(s.db, w.ownerId)).length, 0);
  });

  await t.test('a declined request leaves the write paused, and the next paused write asks again', async () => {
    const w = await world(s.db, 'declined');
    const root = '/srv/declined';
    const id = await finishedSession(s.db, w, 'declined');
    await s.sessions.commitWorktree(w.ownerId, id);
    await commitRefused(s, w, id, root);
    const [request] = await pendingRequests(s.db, w.ownerId);
    await s.requests.decline(w.ownerId, request!.id, 'not now');
    const after = await s.db.session.findUniqueOrThrow({ where: { id } });
    assert.equal(after.commitStatus, 'error', 'still paused, not committed');
    assert.equal(after.error, null, 'and not failed');
    assert.equal(after.worktreeDirty, true, 'the work is still in the checkout');
    await s.sessions.commitWorktree(w.ownerId, id);
    await commitRefused(s, w, id, root);
    const again = await pendingRequests(s.db, w.ownerId);
    assert.equal(again.length, 1, 'a new request once the declined one is history');
    assert.notEqual(again[0]!.id, request!.id);
  });

  await t.test('a landing pauses without failing its task, raises one request, and lands once answered', async () => {
    const w = await projectWorld(s, 'landing');
    const root = '/srv/landing';
    const { taskId } = await doneCodeTask(s, w, 'landing');
    const first = await onlyClaim(s, w);
    await report(s, w, first, {
      state: 'ERROR', phase: 'FETCH', errorCode: GIT_IDENTITY_MISSING_CODE,
      errorDetail: { root, detail: `GIT_IDENTITY_MISSING: git has no user name or email for ${root}` },
    });
    const task = await s.db.task.findUniqueOrThrow({ where: { id: taskId }, select: { status: true } });
    assert.equal(task.status, TaskStatus.DONE, 'the task is not failed');
    assert.equal(await s.db.projectOpenItem.count({ where: { taskId, state: 'OPEN' } }), 0,
      'no integration item: nobody has a fix to make');
    const landing = await s.db.projectLanding.findFirstOrThrow({ where: { taskId } });
    assert.equal(landing.settledAt, null, 'the landing is still open');
    const pending = await pendingRequests(s.db, w.ownerId);
    assert.equal(pending.length, 1, 'one request is raised');
    const payload = pending[0]!.payload as unknown as GitIdentityPayload;
    assert.equal(payload.root, root);
    assert.equal(payload.runnerId, w.runnerId);
    assert.deepEqual(pending[0]!.blocksTaskIds, [taskId], 'it names the task it holds up');
    assert.equal(pending[0]!.askedBySessionId, landing.sessionId, 'it shows in the landing\'s session');
    assert.deepEqual(payload.paused.map((p) => [p.kind, p.jobId]), [['LANDING', first.jobId]]);

    const { answered } = await answerWithRunner(s, w, pending[0]!.id, 'Ada Lovelace', 'ada@example.invalid');
    assert.equal((answered as { ok: boolean }).ok, true, `answered: ${String((answered as { error?: unknown }).error)}`);
    const rerun = await s.db.projectIntegrationJob.findFirstOrThrow({
      where: { taskId, kind: 'LAND_TASK' }, orderBy: { generation: 'desc' },
    });
    assert.equal(rerun.state, 'QUEUED', 'the next generation is queued');
    assert.equal(rerun.retryOfJobId, first.jobId, 'as a rerun of the paused one');
    assert.equal(rerun.retryRequestedByUserId, w.ownerId);
    const second = await onlyClaim(s, w);
    assert.equal(second.jobId, rerun.id);
    await report(s, w, second, {
      state: 'LANDED', phase: 'VERIFY', sourceSha: TASK_TIP, targetShaBefore: LINE_BEFORE, testedSha: LANDED,
      testedTreeSha: LANDED_TREE, landedSha: LANDED, landedTreeSha: LANDED_TREE, aheadOfUpstream: 1,
    });
    assert.equal((await s.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: rerun.id } })).state, 'LANDED');
    assert.equal(await s.db.sessionMergeReceipt.count({ where: { taskId, result: { in: ['MERGED', 'ALREADY_MERGED'] } } }), 1,
      'the landing is recorded');
  });
});


test('a paused write whose door refuses the first resume stays paused and runs once it can, with no second answer', {
  skip, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const s = connect(url);
  t.after(async () => {
    await s.db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const w = await world(s.db, 'waiting');
  const root = '/srv/waiting';
  // A live session, parked between turns, whose Commit was refused for want of an identity.
  const id = randomUUID();
  await s.db.session.create({
    data: {
      id, ownerId: w.ownerId, creatorId: w.ownerId, workspaceId: w.workspaceId, assignedRunnerId: w.runnerId,
      title: 'live', prompt: 'ship the feature', provider: 'claude', providerBuiltin: true,
      dispatchOrigin: SessionDispatchOrigin.USER, turnState: null, startedAt: new Date(Date.now() - 600_000),
      inboxLeaseOwner: LEASE, numTurns: 1, branch: `orbit/live-${id.slice(0, 8)}`, isolationStatus: 'worktree',
      worktreeDirty: true,
    },
  });
  await s.sessions.commitWorktree(w.ownerId, id);
  await commitRefused(s, w, id, root);
  const [request] = await pendingRequests(s.db, w.ownerId);
  assert.ok(request, 'the request is raised');

  // The session starts its next turn before the owner answers: Commit cannot be pressed while it runs.
  await s.db.session.update({ where: { id }, data: { turnState: 'IN_FLIGHT' } });
  const { answered } = await answerWithRunner(s, w, request!.id, 'Ada Lovelace', 'ada@example.invalid');
  assert.equal((answered as { ok: boolean }).ok, true, `answered: ${String((answered as { error?: unknown }).error)}`);
  let row = await s.db.ownerRequest.findUniqueOrThrow({ where: { id: request!.id } });
  assert.equal(row.state, 'DONE', 'the identity is saved and the request answered');
  let resumed = (row.payload as unknown as GitIdentityPayload).paused[0]!.resumed;
  assert.equal(resumed?.outcome, 'WAITING', 'the commit is still paused, not dropped');
  assert.match(resumed?.message ?? '', /wait for the current turn to finish/);
  assert.equal((await s.db.session.findUniqueOrThrow({ where: { id } })).commitStatus, 'error', 'nothing was queued yet');

  // The sweep asks again while the turn still runs: still waiting, nothing lost.
  assert.equal(await s.gitIdentity.resumeWaiting(), 1);
  row = await s.db.ownerRequest.findUniqueOrThrow({ where: { id: request!.id } });
  resumed = (row.payload as unknown as GitIdentityPayload).paused[0]!.resumed;
  assert.deepEqual([resumed?.outcome, resumed?.attempts], ['WAITING', 2]);

  // The turn ends and the session is idle again: the next sweep queues the commit, and the runner commits it.
  await s.db.session.update({ where: { id }, data: { turnState: null } });
  assert.equal(await s.gitIdentity.resumeWaiting(), 1);
  row = await s.db.ownerRequest.findUniqueOrThrow({ where: { id: request!.id } });
  resumed = (row.payload as unknown as GitIdentityPayload).paused[0]!.resumed;
  assert.deepEqual([resumed?.outcome, resumed?.attempts], ['QUEUED', 3]);
  assert.equal((await s.db.session.findUniqueOrThrow({ where: { id } })).commitStatus, 'pending');
  const [commit] = await s.drain.drainCommitRequests(w.runnerId, LEASE);
  assert.equal(commit?.sessionId, id, 'the heartbeat hands out the resumed commit');
  await s.api.commitResult({ id: w.runnerId, ownerId: w.ownerId } as never, id, {
    operationId: commit!.operationId, leaseOwner: LEASE, status: 'committed',
  });
  assert.equal((await s.db.session.findUniqueOrThrow({ where: { id } })).commitStatus, 'committed');
  assert.equal(await s.db.ownerRequest.count({ where: { ownerId: w.ownerId, kind: GIT_IDENTITY_KIND } }), 1,
    'the owner was asked once');
  assert.equal(await s.gitIdentity.resumeWaiting(), 0, 'nothing is left waiting');
});

test('a promotion check and a promotion landing pause on a missing identity, and land once answered, on PostgreSQL', {
  skip, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const s = connect(url);
  t.after(async () => {
    await s.db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const w = await projectWorld(s, 'promotion');
  // A clean check on a project branch merges by itself when the runner that ran it declares
  // promotion-automatic-land/v1. This runner is from before it, so the check leaves the merge to the
  // owner, whose confirmation the paused landing must keep.
  await s.db.runner.update({
    where: { id: w.runnerId }, data: { capabilities: CAPABLE.filter((one) => one !== PROMOTION_AUTOMATIC_LAND) },
  });
  const root = '/srv/promotion';
  const { taskId } = await doneCodeTask(s, w, 'promotion');
  await report(s, w, await onlyClaim(s, w), {
    state: 'LANDED', phase: 'VERIFY', sourceSha: TASK_TIP, targetShaBefore: LINE_BEFORE, testedSha: LANDED,
    testedTreeSha: LANDED_TREE, landedSha: LANDED, landedTreeSha: LANDED_TREE, aheadOfUpstream: 1,
  });
  const integrationItems = () => s.db.projectOpenItem.count({
    where: { projectId: w.projectId, state: 'OPEN', kind: { in: ['INTEGRATION_CONFLICT', 'INTEGRATION_CHECK_FAILED', 'INTEGRATION_ERROR'] } },
  });

  // (a) The candidate's check is refused for want of an identity: the candidate stays CHECKING, nothing is filed.
  const check = await onlyClaim(s, w, 'CHECK_PROMOTION');
  await report(s, w, check, identityRefused(root));
  const candidate = await s.db.projectPromotion.findFirstOrThrow({ where: { projectId: w.projectId } });
  assert.equal(candidate.state, 'CHECKING', 'the candidate is not blocked');
  assert.equal(await integrationItems(), 0, 'no integration item: nobody has a fix to make');
  let [request] = await pendingRequests(s.db, w.ownerId);
  assert.ok(request, 'one request is raised');
  assert.equal((request!.payload as unknown as GitIdentityPayload).root, root);
  assert.deepEqual((request!.payload as unknown as GitIdentityPayload).paused.map((p) => [p.kind, p.promotionId, p.jobId]),
    [['PROMOTION', candidate.id, check.jobId]]);
  let answered = (await answerWithRunner(s, w, request!.id, 'Ada Lovelace', 'ada@example.invalid')).answered;
  assert.equal((answered as { ok: boolean }).ok, true, `answered: ${String((answered as { error?: unknown }).error)}`);
  const recheck = await onlyClaim(s, w, 'CHECK_PROMOTION');
  assert.notEqual(recheck.jobId, check.jobId, 'the answer queued the next check');
  assert.equal((await s.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: recheck.jobId } })).retryOfJobId, check.jobId);
  await report(s, w, recheck, {
    state: 'READY', phase: 'CHECK', sourceSha: LANDED, targetShaBefore: MAIN_CHECKED, upstreamSha: MAIN_CHECKED,
    testedSha: CHECK_MERGE, testedTreeSha: CHECKED_TREE, aheadOfUpstream: 1, filesChanged: 3, conflicts: [],
    checks: [{ name: 'MERGE_CHECK', command: 'npm test', expectedExitCode: 0, exitCode: 0, timedOut: false, durationMs: 1_200, outputTail: 'ok\n' }],
  });
  assert.equal((await s.db.projectPromotion.findUniqueOrThrow({ where: { id: candidate.id } })).state, 'READY');

  // (b) The owner confirms, and the landing into main is refused the same way: it keeps the confirmation.
  await s.promotions.confirm({ userId: w.ownerId }, w.projectId, candidate.id, LANDED);
  const land = await onlyClaim(s, w, 'LAND_PROMOTION');
  await report(s, w, land, identityRefused(root));
  const confirmed = await s.db.projectPromotion.findUniqueOrThrow({ where: { id: candidate.id } });
  assert.equal(confirmed.state, 'CONFIRMED', 'the candidate keeps the owner\'s confirmation');
  assert.equal(confirmed.confirmedByUserId, w.ownerId);
  assert.equal(await integrationItems(), 0);
  [request] = await pendingRequests(s.db, w.ownerId);
  assert.ok(request, 'a request is raised again: the earlier one was answered');
  answered = (await answerWithRunner(s, w, request!.id, 'Ada Lovelace', 'ada@example.invalid')).answered;
  assert.equal((answered as { ok: boolean }).ok, true, `answered: ${String((answered as { error?: unknown }).error)}`);
  const reland = await onlyClaim(s, w, 'LAND_PROMOTION');
  assert.notEqual(reland.jobId, land.jobId, 'the answer queued the next landing under the same confirmation');
  await report(s, w, reland, {
    state: 'LANDED', phase: 'VERIFY', sourceSha: LANDED, targetShaBefore: MAIN_CHECKED, upstreamSha: MAIN_CHECKED,
    testedSha: MERGE_COMMIT, testedTreeSha: CHECKED_TREE, landedSha: MERGE_COMMIT, landedTreeSha: CHECKED_TREE,
  });
  assert.equal((await s.db.projectPromotion.findUniqueOrThrow({ where: { id: candidate.id } })).state, 'MERGED',
    'the paused promotion landed');
  assert.equal((await s.db.task.findUniqueOrThrow({ where: { id: taskId } })).status, TaskStatus.DONE);
});

// The native clients' GIT_IDENTITY card is tested against this file (OrbitKit GitIdentityRequestTests, Android
// GitIdentityRequestTest): the request exactly as `GET /owner-requests` and the answer route serve it, the card's words
// as `GIT_IDENTITY_COPY` says them for that request, and the answer's 400 bodies as the service throws them.
test('the owner request a client reads, and its refusals, are the shared git identity fixture', {
  skip, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const s = connect(url);
  t.after(async () => { await s.db.$disconnect().catch(() => undefined); });
  const file = path.resolve(__dirname, '../../../shared/src/owner-request-git-identity.fixture.json');
  const root = '/root/ClickHouse-on-Ceph';
  const w = await world(s.db, 'fixture');
  await s.db.runner.update({ where: { id: w.runnerId }, data: { name: 'wikova' } });

  const committing = await finishedSession(s.db, w, 'committing');
  await s.sessions.commitWorktree(w.ownerId, committing);
  await commitRefused(s, w, committing, root);
  const merging = await finishedSession(s.db, w, 'merging');
  await s.db.session.update({ where: { id: merging }, data: { worktreeDirty: false } });
  await s.sessions.mergeToMain(w.ownerId, merging, 'main', undefined, { requestedBy: 'USER' });
  await mergeRefused(s, w, merging, root);
  const [row] = await pendingRequests(s.db, w.ownerId);

  const wire = (value: unknown) => addTwins(JSON.parse(JSON.stringify(value)), true) as Record<string, unknown>;
  const pending = wire((await s.requests.list(w.ownerId, 'open')).requests[0]);
  const refusals: Record<string, unknown>[] = [];
  for (const [name, email] of [
    ['  ', 'ada@example.invalid'], ['Ada Lovelace', ''], ['Ada\nLovelace', 'ada@example.invalid'],
    ['Ada Lovelace', 'ada@example.invalid\n[core]'],
  ]) {
    await assert.rejects(() => s.gitIdentity.answer(w.ownerId, row!.id, { name, email }), (error: unknown) => {
      assert.ok(error instanceof HttpException);
      refusals.push({ name, email, status: error.getStatus(), body: wire(error.getResponse()) });
      return true;
    });
  }
  const { answered } = await answerWithRunner(s, w, row!.id, 'Ada Lovelace', 'ada@example.invalid');
  assert.equal((answered as { ok: boolean }).ok, true);
  const done = wire((answered as { view: unknown }).view);

  const answer = { name: 'Ada Lovelace', email: 'ada@example.invalid' };
  const served = {
    card: {
      tag: GIT_IDENTITY_COPY.tag,
      primary: GIT_IDENTITY_COPY.primary,
      nameLabel: GIT_IDENTITY_COPY.nameLabel,
      emailLabel: GIT_IDENTITY_COPY.emailLabel,
      where: GIT_IDENTITY_COPY.where('wikova', root),
      paused: [1, 2].map((n) => GIT_IDENTITY_COPY.pausedCount(n)),
      saved: GIT_IDENTITY_COPY.saved(answer.name, answer.email),
    },
    answerPath: `owner-requests/${uuidToBase62(row!.id)}/git-identity`,
    answerBody: answer,
    pending,
    refusals,
    answered: done,
  };

  // Every id and time is the run's own; they are written as fixed ones, in either spelling.
  let text = JSON.stringify(served);
  const ids = [row!.id, w.ownerId, w.runnerId, w.workspaceId, committing, merging];
  ids.forEach((id, i) => {
    const fixed = `0196e300-0000-7000-8000-0000000000${String(i + 1).padStart(2, '0')}`;
    text = text.replaceAll(id, fixed).replaceAll(uuidToBase62(id), uuidToBase62(fixed));
  });
  text = text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z/g, '2026-12-01T09:00:00.000Z');
  const normalized = JSON.parse(text) as unknown;
  if (process.env.WRITE_FIXTURE) writeFileSync(process.env.WRITE_FIXTURE, `${JSON.stringify(normalized, null, 2)}\n`);
  assert.deepEqual(normalized, JSON.parse(readFileSync(file, 'utf8')));
});

// Keep Prisma's namespace import used by the type-only helpers above when a later edit drops them.
void Prisma;
