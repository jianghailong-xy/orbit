import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { Prisma, PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { RunStatus, type IntegrationJobCommand, type IntegrationJobResultRequest } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { criteriaFromDefinitions } from '../projects/project-acceptance';
import { ProjectAcceptanceService } from '../projects/project-acceptance.service';
import { IN_FLIGHT_JOB_STATES_SQL } from '../projects/in-flight-job-states';
import { LandingCandidateService } from '../projects/landing-candidate.service';
import { LandingVerifierService } from '../projects/landing-verifier.service';
import { PolicyGateService } from '../projects/policy-gate.service';
import { enqueueForDoneTask, INTEGRATION_JOB_CLAIM } from '../projects/project-integration-job';
import { configureProjectIntegration } from '../projects/project-integration-line';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { ProjectsService } from '../projects/projects.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';

/**
 * A project that stages on a branch of its own under a sealed landing policy, one step from DONE by its facts, for
 * the specs about what staging a finished project may still hold (`settled-project-staging*.pg.spec.ts`). Jobs are
 * queued, claimed and reported through the product's own doors.
 */
export interface StagingStack {
  db: PrismaClient;
  prisma: PrismaService;
  sessions: SessionsService;
  tasks: TasksService;
  acceptance: ProjectAcceptanceService;
  projects: ProjectsService;
  receipts: MergeReceiptService;
  openItems: ProjectOpenItemService;
  candidates: LandingCandidateService;
  jobs: IntegrationJobRelay;
  api: RunnerApiController;
}

export async function connectStaging(url: string): Promise<StagingStack> {
  assertCoordinatorPgUrlIsIsolated(url);
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    await verifyCoordinatorPgIdentity(client);
  } finally {
    await client.end();
  }
  const db = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const acceptance = new ProjectAcceptanceService(prisma, sessions);
  const projects = new ProjectsService(prisma, acceptance, sessions);
  const openItems = new ProjectOpenItemService(prisma, sessions);
  const tasks = new TasksService(prisma, sessions, realtime);
  const jobs = new IntegrationJobRelay(prisma, openItems);
  const push = new Proxy({}, { get: () => async () => undefined }) as never;
  const verifiers = new LandingVerifierService(prisma, sessions);
  const gate = new PolicyGateService(prisma, verifiers, sessions, openItems, realtime, push);
  const candidates = new LandingCandidateService(prisma, gate, verifiers, sessions, openItems, realtime, undefined, push);
  const api = new RunnerApiController(
    prisma, queue, realtime, push, {} as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
    undefined, undefined, tasks, undefined, sessions, openItems, jobs,
  );
  return { db, prisma, sessions, tasks, acceptance, projects, receipts: new MergeReceiptService(prisma), openItems, candidates, jobs, api };
}

export interface StagingWorld {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
  digest: string;
}

let commits = 0;
export const nextSha = (): string => (commits += 1).toString(16).padStart(40, '0');

/** An OPEN project whose one criterion is met, confirmed and on main: the next projection records it DONE. */
export async function stagingWorld(
  stack: StagingStack, label: string, line: 'PROJECT_BRANCH' | 'MAIN' = 'PROJECT_BRANCH',
): Promise<StagingWorld> {
  const { db } = stack;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${label}-${ownerId}@staging.invalid`, name: label, passwordHash: 'x' } });
  await db.runner.create({ data: {
    id: runnerId, ownerId, name: `${label}-runner`, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
    capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
  } });
  await db.workspace.create({ data: {
    id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true,
    repoUrl: `https://git.invalid/orbit/${label}-${projectId.slice(0, 8)}.git`, workDir: `/srv/${label}`,
  } });
  await reconcileMachineFromWorkspace(db, workspaceId);
  await db.session.create({ data: {
    id: coordinatorSessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId,
    title: `coordinator: ${label}`, prompt: label, provider: 'claude', turnState: null,
    dispatchOrigin: SessionDispatchOrigin.USER, numTurns: 1, startedAt: new Date(),
    runtimeSessionId: `runtime-${coordinatorSessionId}`,
  } });
  await seedProject(db, { id: projectId, ownerId, title: `${label} project`, coordinatorWorkspaceId: workspaceId, coordinatorSessionId });
  await db.$transaction((tx) => configureProjectIntegration(tx, { ownerId, projectId, settings: { line } }));
  const [criterion] = criteriaFromDefinitions((await stack.projects.update(ownerId, projectId, {
    acceptanceCriteriaItems: [{ text: 'The change is delivered', verificationMethod: 'HUMAN' }],
  } as never)).acceptanceCriteriaItems);
  assert.ok(criterion);
  const w = { ownerId, runnerId, workspaceId, projectId, coordinatorSessionId, digest: '' };
  const served = await codeTask(stack, w, `${label} served`, criterion.key);
  await writeTaskDone(db, served.taskId, {});
  w.digest = (await stack.acceptance.standardSetConfirmation(ownerId, projectId)).currentVersion.digest;
  await stack.acceptance.confirmStandardSet(ownerId, projectId, { criteriaDigest: w.digest });
  // Landed after the confirmation, and with no router behind the receipt: each spec takes the last step itself.
  await receipt(stack, w, served.sessionId, 'main');
  // Sealed last: under a sealed policy no agent records a receipt on main, which this fixture's stands for.
  await db.projectLandingPolicy.create({ data: {
    projectId, ownerId, policyText: 'Stage every finished task.', authority: 'ASK_OWNER', policyRevision: 1,
    confirmedAt: new Date(), confirmedByUserId: ownerId, hardGuardrails: [],
  } });
  assert.equal(await projectStatus(stack, w), 'OPEN', 'CONTROL: nothing has projected the project yet');
  return w;
}

async function seedProject(db: PrismaClient, data: Prisma.ProjectUncheckedCreateInput & { id: string }): Promise<void> {
  await db.project.create({ data });
  await db.projectRuntime.upsert({ where: { projectId: data.id }, create: { projectId: data.id }, update: {} });
}

export async function projectStatus(stack: StagingStack, w: StagingWorld): Promise<string> {
  return (await stack.db.project.findUniqueOrThrow({ where: { id: w.projectId }, select: { status: true } })).status;
}

/** The work of `sessionId`, recorded as merged into `targetBranch`. */
export function receipt(
  stack: StagingStack, w: StagingWorld, sessionId: string, targetBranch: string, sourceSha = nextSha(),
) {
  return stack.receipts.record(w.ownerId, sessionId, {
    result: 'MERGED', sourceSha, targetBranch, targetShaBefore: nextSha(), targetShaAfter: nextSha(),
  }, 'AGENT');
}

/** The same on main, where a sealed policy lets no agent record one: unsealed for the length of the receipt. */
export async function receiptOnMain(stack: StagingStack, w: StagingWorld, sessionId: string, sourceSha?: string) {
  const seal = (confirmedAt: Date | null, confirmedByUserId: string | null) =>
    stack.db.projectLandingPolicy.updateMany({ where: { projectId: w.projectId }, data: { confirmedAt, confirmedByUserId } });
  await seal(null, null);
  await receipt(stack, w, sessionId, 'main', sourceSha);
  await seal(new Date(), w.ownerId);
}

export interface StagedTask { taskId: string; sessionId: string; branch: string }

/** One OPEN code task whose work session has finished on a branch of its own. */
export async function codeTask(stack: StagingStack, w: StagingWorld, title: string, criterionKey?: string): Promise<StagedTask> {
  const task = await stack.tasks.create(w.ownerId, {
    title, projectId: w.projectId, assigneeId: w.workspaceId, ...(criterionKey ? { criterionKey } : {}),
    completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
  } as never);
  const sessionId = randomUUID();
  const branch = `orbit/task-${task.id.slice(0, 8)}`;
  await stack.db.session.create({ data: {
    id: sessionId, ownerId: w.ownerId, creatorId: w.ownerId, taskId: task.id, workspaceId: w.workspaceId,
    assignedRunnerId: w.runnerId, title, prompt: title, provider: 'claude', turnState: null, startsTaskWork: true,
    dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(), finishedAt: new Date(),
    branch, worktreeBranch: branch, worktreeDirty: false, isolationStatus: 'worktree', baseSha: 'b'.repeat(40),
  } });
  return { taskId: task.id, sessionId, branch };
}

function writeTaskDone(tx: Prisma.TransactionClient, taskId: string, delivered: Prisma.TaskUncheckedUpdateInput) {
  return tx.task.update({ where: { id: taskId }, data: { status: 'DONE', ...delivered } });
}

/** The task written DONE with its delivered commit, and its staging queued in the same transaction (J-T1a). */
export async function finishTask(stack: StagingStack, w: StagingWorld, task: StagedTask, deliveredSha = nextSha()) {
  return stack.db.$transaction(async (tx) => {
    await writeTaskDone(tx, task.taskId, {
      deliveredSha, deliveredBaseSha: 'b'.repeat(40), deliveredBranch: task.branch,
      deliveredSessionId: task.sessionId, deliveredAt: new Date(),
    });
    return enqueueForDoneTask(tx, w.ownerId, task.taskId);
  });
}

export async function stagedTask(stack: StagingStack, w: StagingWorld, title: string): Promise<StagedTask> {
  const task = await codeTask(stack, w, title);
  const queued = await finishTask(stack, w, task);
  assert.equal(queued.enqueued && queued.kind, 'STAGE_TASK', `CONTROL: ${title} was queued to stage`);
  return task;
}

export function claimJobs(stack: StagingStack, w: StagingWorld): Promise<IntegrationJobCommand[]> {
  return stack.jobs.dispatch({
    runnerId: w.runnerId, leaseOwner: `lease-${w.runnerId}`, draining: false, capabilities: [INTEGRATION_JOB_CLAIM],
  });
}

export function reportJob(
  stack: StagingStack, w: StagingWorld, job: IntegrationJobCommand,
  result: Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'>,
) {
  return stack.api.integrationJobResult({ id: w.runnerId }, job.jobId, {
    claimGeneration: job.claimGeneration, leaseOwner: job.leaseOwner, ...result,
  });
}

/** Main could not be merged into the project branch: a fact about the branch, not about the task. */
export const MAIN_SYNC_CONFLICT: Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'> = {
  state: 'CONFLICT', phase: 'MAIN_SYNC', sourceSha: 'a'.repeat(40), targetShaBefore: '3'.repeat(40),
  upstreamSha: '1'.repeat(40), conflicts: ['docs/ledger.txt'],
};

export const STAGED: Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'> = {
  state: 'LANDED', phase: 'PUSH', sourceSha: 'a'.repeat(40), targetShaBefore: '3'.repeat(40), upstreamSha: '1'.repeat(40),
  testedSha: 'd'.repeat(40), testedTreeSha: 'e'.repeat(40), landedSha: 'd'.repeat(40), landedTreeSha: 'e'.repeat(40),
  aheadOfUpstream: 1,
};

/** The next staging claimed and landed, answering the commit it was handed and one of its own, as a runner does. */
export async function stageCommit(stack: StagingStack, w: StagingWorld): Promise<{ jobId: string; sourceSha: string; landedSha: string }> {
  const [job] = await claimJobs(stack, w);
  assert.ok(job?.sourceSha, 'CONTROL: a staging that names its commit was claimed');
  const landedSha = nextSha();
  await reportJob(stack, w, job, { ...STAGED, sourceSha: job.sourceSha, testedSha: landedSha, landedSha });
  return { jobId: job.jobId, sourceSha: job.sourceSha, landedSha };
}

/** `task` submitted for landing again, through the coordinator's own door. */
export async function submitAgain(stack: StagingStack, w: StagingWorld, task: StagedTask): Promise<string> {
  return (await stack.candidates.submitCandidate({
    ownerId: w.ownerId, projectId: w.projectId, taskIds: [task.taskId],
    caller: { kind: 'COORDINATOR', sessionId: w.coordinatorSessionId },
  })).candidateId;
}

/** That candidate judged and landed on main, with the receipts and the project's status its landing writes. */
export async function landCandidate(stack: StagingStack, w: StagingWorld, candidateId: string): Promise<void> {
  const { landingId } = await stack.db.projectLandingCandidate.update({ where: { id: candidateId }, data: { state: 'LANDING' } });
  await stack.db.projectIntegrationJob.updateMany({
    where: { landingId, kind: 'PREPARE_CANDIDATE' }, data: { state: 'READY', finishedAt: new Date() },
  });
  const { receiptIds } = await stack.candidates.transitionCandidateState({
    ownerId: w.ownerId, candidateId, to: 'LANDED', landedSha: nextSha(), landedTreeSha: 'e'.repeat(40), targetShaBefore: nextSha(),
  });
  assert.equal(receiptIds?.length, 1, 'CONTROL: its landing is recorded for the task');
}

/**
 * A candidate of `task`'s staged work that conflicts with main: its item is handed to the task's own finished session,
 * which is revived to fix it (§8.1 W7). Answers the candidate's item.
 */
export async function conflictedCandidate(stack: StagingStack, w: StagingWorld, task: StagedTask): Promise<string> {
  const { deliveredSha } = await stack.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { deliveredSha: true } });
  await stack.db.session.update({ where: { id: task.sessionId }, data: {
    endReason: 'task_done', cancelRequestedAt: new Date(), numTurns: 1, branchSha: deliveredSha,
    runtimeSessionId: `runtime-${task.sessionId}`,
  } });
  await stack.db.conversationTurn.create({ data: {
    sessionId: task.sessionId, seq: 1, clientTurnId: SessionsService.initialTurnClientId(task.sessionId), kind: 'message',
    content: 'work', status: 'ANSWERED',
  } });
  const codebase = await stack.db.projectCodebase.findFirstOrThrow({ where: { projectId: w.projectId } });
  const { candidateId, landingId } = await stack.candidates.createCandidate({
    ownerId: w.ownerId, projectId: w.projectId, codebaseId: codebase.id, sourceTaskIds: [task.taskId],
    sourceCommits: [{ taskId: task.taskId, sha: deliveredSha!, ref: codebase.integrationRef }],
  });
  await stack.db.projectIntegrationJob.updateMany({
    where: { landingId, kind: 'PREPARE_CANDIDATE' }, data: { state: 'CONFLICT', finishedAt: new Date() },
  });
  const failed = await stack.candidates.onPrepareCompleted({
    ownerId: w.ownerId, candidateId, outcome: 'CONFLICT', conflicts: ['docs/ledger.txt'],
  });
  const item = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: failed.openItemId! } });
  assert.equal(item.workSessionId, task.sessionId, 'CONTROL: the author has the item');
  return item.id;
}

/** The revived author commits a fix and its session finishes, through the runner's own door. */
export async function finishFix(
  stack: StagingStack, w: StagingWorld, task: StagedTask, deliveredSha = nextSha(),
): Promise<void> {
  const { db } = stack;
  const turn = await db.conversationTurn.findFirstOrThrow({ where: { sessionId: task.sessionId, status: 'PENDING' } });
  const now = new Date();
  const leaseOwner = randomUUID();
  const generation = randomUUID();
  await db.conversationTurn.update({
    where: { id: turn.id }, data: { status: 'ANSWERED', outcome: 'ANSWERED', deliveredAt: now, answeredAt: now },
  });
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
    await tx.session.update({ where: { id: task.sessionId }, data: {
      turnState: null, inboxLeaseOwner: leaseOwner, inboxLeaseGeneration: generation, cancelRequestedAt: now,
      endReason: 'task_done', lastAssistantText: 'Fixed.',
    } });
    await tx.inboxLeaseGeneration.updateMany({ where: { sessionId: task.sessionId, retiredAt: null }, data: { retiredAt: now } });
    await tx.inboxLeaseGeneration.create({ data: { generation, sessionId: task.sessionId, leaseOwner } });
  });
  await stack.api.finalize({ id: w.runnerId } as never, task.sessionId, {
    status: RunStatus.SUCCEEDED, isolationStatus: 'worktree', branch: task.branch, branchSha: deliveredSha,
    baseSha: 'b'.repeat(40), leaseOwner,
  } as never);
}

export function stageJobs(stack: StagingStack, taskId: string) {
  return stack.db.projectIntegrationJob.findMany({
    where: { taskId, kind: 'STAGE_TASK' }, orderBy: { generation: 'asc' },
    select: { id: true, generation: true, state: true, serialKey: true, finishedAt: true, cancelRequestedAt: true },
  });
}

/** What the timeline of a job says ended it. */
export async function endingOf(stack: StagingStack, jobId: string) {
  return stack.db.projectIntegrationJobEvent.findFirst({
    where: { jobId, kind: { in: ['CANCELLED', 'STOP_REQUESTED', 'TIMED_OUT'] } }, orderBy: { at: 'asc' },
    select: { kind: true, reason: true, data: true, actorType: true },
  });
}

export function syncItems(stack: StagingStack, projectId: string) {
  return stack.db.projectOpenItem.findMany({
    where: { projectId, dedupeKey: { startsWith: 'IMS:' } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, state: true, resolvedBy: true, resolvedAt: true, resolutionNote: true, integrationJobId: true },
  });
}

/** The jobs that hold, or are waiting for, this project's repository-and-branch slot. */
export function heldSlots(stack: StagingStack, w: StagingWorld) {
  return stack.db.$queryRaw<Array<{ id: string; kind: string; state: string }>>(Prisma.sql`
    SELECT "id", "kind", "state" FROM "project_integration_job"
     WHERE "project_id" = ${w.projectId}::uuid AND "state" IN ${IN_FLIGHT_JOB_STATES_SQL}
       AND "kind" <> 'OBSERVE_LANDING' ORDER BY "created_at"`);
}
