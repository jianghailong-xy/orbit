/**
 * The queue of landings that are ready, one per repository and branch (docs/design/parallel-landing-queue.md §1.1,
 * §3.3, §3.6), through the real candidate, Policy Gate and relay services over PostgreSQL:
 *
 *   1. Two automatic PASSes and an owner approval that come at the same moment all queue, none is refused, and they
 *      land one at a time in the order of their tickets.
 *   2. A landing whose target moved gives the line up at once. Its Smart Catch-Up child keeps the ticket, so it goes
 *      ahead of what queued while it was checked again.
 *   3. So does one that waits on a pull request, and its catch-up child, when the target moves under it.
 *   4. A head another transaction holds is neither waited for nor passed; the reaper's pass lands it later. Neither
 *      that pass nor a promotion opens a session.
 *   5. A line that is freed while a promotion holds the head does not leave that head to the reaper.
 *   6. A new submission is refused while the project's candidate is queued. A queued or landing candidate the owner
 *      cancels frees its place.
 *   7. Promotions, verdicts, cancels and claims racing on one line never deadlock, and leave nothing behind.
 *
 * What may land, and on whose authority, is landing-candidate-routing.pg.spec.ts's; how often a candidate may catch up
 * is landing-smart-catchup.pg.spec.ts's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-queue.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { ConflictException, Logger } from '@nestjs/common';
import { type Prisma, type PrismaClient, RunnerStatus, SessionDispatchOrigin, TaskCompletionCriterion, TaskStatus } from '@prisma/client';
import { AgentProvider, INTEGRATION_PULL_REQUEST_CAPABILITY, LANDING_STEP_SANDBOX_CAPABILITY } from '@orbit/shared';
import { Client } from 'pg';

import { dbConflictMetricsSnapshot, resetDbConflictMetrics } from '../common/db-conflict-metrics';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { deliverIntegrationAftermath } from '../runner-api/integration-aftermath';
import { applyIntegrationJobResult, dispatchIntegrationJobs } from '../runner-api/integration-job-relay';
import { SessionsService } from '../sessions/sessions.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { LandingCandidateService } from './landing-candidate.service';
import { LandingVerifierService } from './landing-verifier.service';
import { PolicyGateService } from './policy-gate.service';
import { INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2 } from './project-integration-job';
import { ProjectOpenItemService } from './project-open-item.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const sha = () => randomBytes(20).toString('hex');
const CAPABILITIES = [
  INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2, INTEGRATION_PULL_REQUEST_CAPABILITY, LANDING_STEP_SANDBOX_CAPABILITY,
];

/** A repository's main branch: the projects made on it share one serial line. */
interface Line { repoUrl: string; serialKey: string }
interface Project extends Line { projectId: string; codebaseId: string; taskId: string }
/** A candidate whose checks passed: its Policy Gate has the verdict left to sign. */
interface Judged { project: Project; id: string; base: string; commit: string; tree: string }

test('ready landings of one repository and branch queue, and land one at a time', {
  skip,
  timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const side = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await side.connect();
  await verifyCoordinatorPgIdentity(side);
  const prisma: PrismaClient = prismaClientFor(url);
  const db = prisma as unknown as PrismaService;
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await side.end().catch(() => undefined);
  });

  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const push = new Proxy({}, { get: () => () => Promise.resolve() }) as unknown as PushService;
  const sessions = new SessionsService(db, { notifySessionQueued: () => undefined } as unknown as QueueService, realtime);
  const openItems = new ProjectOpenItemService(db, sessions, push);
  const verifiers = new LandingVerifierService(db, sessions);
  const services = (client: PrismaService) => {
    const gate = new PolicyGateService(client, verifiers, sessions, openItems, realtime, push);
    return { policyGate: gate, candidates: new LandingCandidateService(
      client, gate, verifiers, sessions, openItems, realtime, { cleanupHoldingRef: async () => undefined }, push,
    ) };
  };
  const { policyGate, candidates } = services(db);

  // claimOne swallows its errors as warnings, so what it says is kept.
  const warnings: string[] = [];
  const logger = {
    log() {}, warn: (line: string) => void warnings.push(line), error: (line: string) => void warnings.push(line), debug() {}, verbose() {},
  } as unknown as Logger;

  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `landing-queue-${ownerId}@test.invalid`, name: 'landing-queue', passwordHash: 'x' },
  });
  await prisma.runner.create({
    data: {
      id: runnerId, ownerId, name: 'landing-queue', tokenHash: randomUUID(), status: RunnerStatus.ONLINE, maxConcurrent: 8,
      capabilities: CAPABILITIES, capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(), heartbeatLeaseOwner: randomUUID(),
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: 'landing-queue', enabled: true, workDir: '/srv/queue',
      repoUrl: 'https://github.com/acme/queue.git', source: 'GITHUB', githubRepoId: BigInt(Date.now()), githubInstallationId: 990011n,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);

  function newLine(): Line {
    const repoUrl = `https://github.com/acme/queue-${randomUUID().slice(0, 8)}`;
    return { repoUrl, serialKey: `${repoUrl}#refs/heads/main` };
  }

  async function makeProject(line: Line, authority: 'AUTOMATIC' | 'ASK_OWNER'): Promise<Project> {
    const projectId = randomUUID();
    const coordinatorSessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: coordinatorSessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: 'coordinator',
        prompt: 'coordinate', provider: AgentProvider.CODEX, engine: AgentProvider.CODEX, model: 'gpt-5-codex', numTurns: 1,
        dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(), runtimeSessionId: `rt-${coordinatorSessionId}`,
      },
    });
    await prisma.project.create({
      data: { id: projectId, ownerId, title: 'queue', coordinatorWorkspaceId: workspaceId, coordinatorSessionId },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    const codebase = await prisma.projectCodebase.create({
      data: {
        projectId, ownerId, canonicalRepoUrl: line.repoUrl, rootCommitSha: sha(), upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main', integrationRefSource: 'EXPLICIT', deliveryMode: 'PLATFORM', refAuthority: 'REMOTE',
        integrationStartedAt: new Date(),
      },
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId, ownerId, authority, policyText: 'Run the unit tests.', hardGuardrails: [], policyRevision: 1,
        confirmedAt: new Date(), confirmedByUserId: ownerId,
      },
    });
    const task = await prisma.task.create({
      data: {
        ownerId, projectId, creatorType: 'USER', creatorId: ownerId, title: 'queue', status: TaskStatus.DONE,
        completionCriterion: TaskCompletionCriterion.OWNER_CONFIRMED, deliveredSha: sha(), deliveredBaseSha: sha(),
        deliveredBranch: 'orbit/queue', deliveredAt: new Date(),
      },
    });
    return { ...line, projectId, codebaseId: codebase.id, taskId: task.id };
  }

  /** Prepare a candidate of the project on `base` (a new one, unless `id` names a catch-up's) and pass its one check. */
  async function judged(project: Project, id?: string, base = sha()): Promise<Judged> {
    const { projectId } = project;
    const candidateId = id ?? (await candidates.createCandidate({
      ownerId, projectId, codebaseId: project.codebaseId, sourceTaskIds: [project.taskId],
      sourceCommits: [{ taskId: project.taskId, sha: sha(), ref: `refs/heads/orbit/task/${project.taskId}` }],
    })).candidateId;
    const [commit, tree] = [sha(), sha()];
    const prepared = await candidates.onPrepareCompleted({
      ownerId, candidateId, outcome: 'READY', baseSha: base, candidateCommitSha: commit, candidateTreeSha: tree,
    });
    const plan = await policyGate.submitPlan({
      ownerId, projectId, candidateId, actingSessionId: prepared.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW', rationale: 'One targeted check.', staticDiffFindings: [], wikiSourcesUsed: [], explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [{ kind: 'SHELL', id: 'unit', name: 'Unit tests', command: 'npm test', why: 'Checks the change' }],
        }],
      },
    });
    await candidates.onShellStepCompleted({
      ownerId, integrationJobId: plan.shellJobsQueued[0]!, jobState: 'READY', exitCode: 0, summary: 'ok',
    });
    const row = await rowOf(candidateId);
    assert.equal(row.state, 'JUDGING');
    // The relay ends a job before its result reaches the services called above; left open, it would take a claim slot.
    await prisma.projectIntegrationJob.updateMany({
      where: { landingId: row.landingId, state: { in: ['QUEUED', 'RUNNING'] } }, data: { state: 'READY', finishedAt: new Date() },
    });
    return { project, id: candidateId, base, commit, tree };
  }
  const ready = async (line: Line, authority: 'AUTOMATIC' | 'ASK_OWNER' = 'AUTOMATIC') => judged(await makeProject(line, authority));

  const rowOf = (id: string) => prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } });
  const pass = async (c: Judged) => policyGate.recordVerdict({
    ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: (await rowOf(c.id)).policySessionId!,
    rawVerdict: { verdict: 'PASS', summary: 'Green.' },
  });
  const approve = (c: Judged) => candidates.approveCandidate({
    ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: undefined, candidateTreeSha: c.tree, policyRevision: 1,
  });
  const cancel = (c: Judged) => candidates.cancelCandidateForOwner({
    ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: undefined,
  });
  const idsIn = async (line: Line, state: string) => (await prisma.projectLandingCandidate.findMany({
    where: { serialKey: line.serialKey, state }, orderBy: [{ queuedToLandAt: 'asc' }, { id: 'asc' }], select: { id: true },
  })).map((row) => row.id);
  const landing = (line: Line) => idsIn(line, 'LANDING');
  const queued = (line: Line) => idsIn(line, 'QUEUED_TO_LAND');
  const childOf = (c: Judged) => prisma.projectLandingCandidate.findFirstOrThrow({ where: { catchUpFromId: c.id } });
  const beat = (leaseOwner: string) => dispatchIntegrationJobs(
    db, { runnerId, leaseOwner, draining: false, capabilities: CAPABILITIES }, logger, openItems, async () => true,
  );

  /** What a runner answers about a landing, delivered the way the result door delivers it. */
  async function settle(jobId: string, body: Record<string, unknown>, underPullRequest?: string) {
    const applied = await applyIntegrationJobResult(
      db, { jobId, ownerId, ...(underPullRequest ? {} : { runnerId }), body: body as never }, undefined, undefined,
      underPullRequest
        ? { pullRequestId: underPullRequest, number: 42, url: 'https://github.com/acme/queue/pull/42', mergeMethod: null,
            mergedBy: null, catchUp: { counted: false } }
        : undefined,
    );
    await deliverIntegrationAftermath({ prisma: db, logger, openItems, landingCandidates: candidates }, applied.after, applied.answer.openItemId);
    return applied;
  }
  const landedBody = (row: { baseSha: string | null; candidateCommitSha: string | null; candidateTreeSha: string | null }) => ({
    state: 'LANDED', phase: 'VERIFY', upstreamSha: row.baseSha, targetShaBefore: row.baseSha, testedSha: row.candidateCommitSha,
    testedTreeSha: row.candidateTreeSha, landedSha: row.candidateCommitSha, landedTreeSha: row.candidateTreeSha,
  });
  const movedBody = (newBaseSha: string) => ({
    state: 'ERROR', phase: 'PUSH', upstreamSha: newBaseSha, errorCode: 'TARGET_MOVED', errorDetail: { newBaseSha },
  });
  /** The runner claims the candidate's landing and reports `body`. Returns the job. */
  async function report(c: { id: string }, body: Record<string, unknown>): Promise<string> {
    const { landingId } = await rowOf(c.id);
    const job = await prisma.projectIntegrationJob.findFirstOrThrow({ where: { landingId, kind: 'LAND_CANDIDATE' } });
    const command = (await beat(randomUUID())).find((handed) => handed.jobId === job.id);
    assert.ok(command, `the landing is claimed (${warnings.join('; ')})`);
    await settle(job.id, { claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, ...body });
    return job.id;
  }
  const land = async (c: { id: string }) => report(c, landedBody(await rowOf(c.id)));
  /** Land what a case left on its line: a landing that is claimed and never answered keeps one of the runner's slots. */
  async function landTheRest(line: Line) {
    for (let [id] = await landing(line); id; [id] = await landing(line)) await land({ id });
    assert.deepEqual(await queued(line), []);
  }

  await t.test('1. ready at the same moment, two automatic PASSes and an owner approval queue, and land one by one', async () => {
    for (let round = 0; round < 3; round += 1) {
      const line = newLine();
      const [a, b, c] = [await ready(line), await ready(line), await ready(line, 'ASK_OWNER')];
      assert.equal((await pass(c)).candidateState, 'AWAITING_OWNER');

      // Not one of them is refused: a LANDING_J1_SERIAL_CONFLICT would reject here.
      await Promise.all([pass(a), pass(b), approve(c)]);
      const rows = await Promise.all([a, b, c].map((one) => rowOf(one.id)));
      assert.deepEqual(rows.map((row) => row.state).sort(), ['LANDING', 'QUEUED_TO_LAND', 'QUEUED_TO_LAND'], `round ${round}`);
      assert.deepEqual(rows.map((row) => row.queuedBy), ['AUTOMATIC', 'AUTOMATIC', 'OWNER']);
      assert.ok(rows.every((row) => row.queuedToLandAt && row.policyRetryCount === 0 && row.failureCode === null));

      const inLine = [...await landing(line), ...await queued(line)].map((id) => [a, b, c].find((one) => one.id === id)!);
      for (const [index, current] of inLine.entries()) {
        await land(current);
        assert.equal((await rowOf(current.id)).state, 'LANDED');
        // The one with the earliest ticket goes next, with nothing in between to wake it.
        assert.deepEqual(await landing(line), inLine.slice(index + 1, index + 2).map((one) => one.id));
      }
      assert.deepEqual(await queued(line), []);
    }
  });

  await t.test('2. a landing whose target moved gives the line up, and its catch-up goes back ahead of later arrivals', async () => {
    const line = newLine();
    const [a, b, c] = [await ready(line), await ready(line), await ready(line)];
    for (const one of [a, b, c]) await pass(one);
    await land(a);
    assert.deepEqual([await landing(line), await queued(line)], [[b.id], [c.id]]);
    const ticket = (await rowOf(b.id)).queuedToLandAt;
    assert.ok(ticket);

    // A moved main, so B has to be checked again. C does not wait for that.
    const moved = sha();
    await report(b, movedBody(moved));
    assert.equal((await rowOf(b.id)).state, 'SUPERSEDED');
    const child = await childOf(b);
    assert.deepEqual([child.state, child.baseSha, child.queuedToLandAt], ['PREPARING', moved, ticket]);
    assert.deepEqual(await landing(line), [c.id]);

    // D is ready first, B's child after it: the child still goes ahead, on the ticket B got.
    const d = await ready(line);
    assert.equal((await pass(d)).landJobId, null);
    const again = await judged(b.project, child.id, moved);
    assert.equal((await pass(again)).landJobId, null);
    assert.deepEqual((await rowOf(child.id)).queuedToLandAt, ticket, 'the ticket is written once');
    assert.deepEqual(await queued(line), [child.id, d.id]);

    await land(c);
    assert.deepEqual([await landing(line), await queued(line)], [[child.id], [d.id]]);
    await land(again);
    assert.deepEqual([await landing(line), await queued(line)], [[d.id], []]);
    await land(d);
  });

  await t.test('3. a landing that waits on a pull request gives the line up, and so does its catch-up', async () => {
    const line = newLine();
    const [a, b] = [await ready(line), await ready(line)];
    for (const one of [a, b]) await pass(one);
    const ticket = (await rowOf(a.id)).queuedToLandAt;
    const jobId = await report(a, {
      state: 'PULL_REQUEST', phase: 'PUSH', upstreamSha: a.base, testedSha: a.commit, testedTreeSha: a.tree, landingRefSha: a.commit,
    });
    const waiting = await rowOf(a.id);
    assert.equal(waiting.state, 'PULL_REQUEST');
    assert.deepEqual(await landing(line), [b.id], 'the next one lands while GitHub decides');

    const c = await ready(line);
    await pass(c);
    const moved = sha();
    await settle(jobId, { claimGeneration: '1', leaseOwner: '', ...movedBody(moved) }, waiting.pullRequestId!);
    assert.equal((await rowOf(a.id)).state, 'SUPERSEDED');
    const child = await childOf(a);
    assert.deepEqual(child.queuedToLandAt, ticket);
    await pass(await judged(a.project, child.id, moved));
    assert.deepEqual(await queued(line), [child.id, c.id]);
    await land(b);
    assert.deepEqual(await landing(line), [child.id]);
    await landTheRest(line);
  });

  await t.test('4. a held head is neither waited for nor passed, the reaper lands it, and no promotion opens a session', async () => {
    const line = newLine();
    const [a, b, c] = [await ready(line), await ready(line), await ready(line)];
    for (const one of [a, b, c]) await pass(one);
    await side.query('BEGIN');
    await side.query('SELECT 1 FROM "project_landing_candidate" WHERE "id" = $1 FOR UPDATE', [b.id]);
    // Returning at all, with the row still held, is what shows that nothing waited for it.
    await land(a);
    assert.deepEqual([await landing(line), await queued(line)], [[], [b.id, c.id]], 'C does not overtake B');
    await side.query('ROLLBACK');

    const opened = () => prisma.session.count({ where: { ownerId } });
    const before = await opened();
    assert.ok((await candidates.promoteQueues()).includes(b.id));
    await candidates.reapOrphanedPolicyGateCandidates();
    assert.deepEqual([await landing(line), await queued(line)], [[b.id], [c.id]]);
    assert.equal(await opened(), before);
    await landTheRest(line);
  });

  await t.test('5. a line freed while a promotion holds the head still lands that head at once', async () => {
    const line = newLine();
    const [a, b] = [await ready(line), await ready(line)];
    for (const one of [a, b]) await pass(one);

    // A promotion that has locked B and seen A landing, stopped just before it commits.
    let reached = () => {};
    let commit = () => {};
    const stopped = new Promise<void>((resolve) => { reached = resolve; });
    const released = new Promise<void>((resolve) => { commit = resolve; });
    const slow = new Proxy(prisma, {
      get: (client, key) => key !== '$transaction' ? Reflect.get(client, key) : (
        work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object,
      ) => client.$transaction(async (tx) => {
        const answer = await work(tx);
        reached();
        await released;
        return answer;
      }, options),
    }) as unknown as PrismaService;
    const promoting = services(slow).candidates.promoteQueue(line.serialKey);
    await stopped;

    await land(a);
    assert.deepEqual([await landing(line), await queued(line)], [[], [b.id]], 'what A set off found B held');
    commit();
    assert.equal((await promoting)?.candidateId, b.id);
    await land(b);
  });

  await t.test('6. a new submission does not drop a queued candidate, and a cancelled one frees its place', async () => {
    const line = newLine();
    const [a, b, c] = [await ready(line), await ready(line), await ready(line)];
    for (const one of [a, b, c]) await pass(one);
    await assert.rejects(
      candidates.submitCandidate({ ownerId, projectId: b.project.projectId, caller: { kind: 'OWNER' }, commits: [b.commit] }),
      (error: unknown) => error instanceof ConflictException
        && (error.getResponse() as { code?: string }).code === 'CANDIDATE_LANDING_IN_PROGRESS',
    );
    assert.deepEqual(await queued(line), [b.id, c.id]);

    await cancel(b);
    assert.deepEqual([await landing(line), await queued(line)], [[a.id], [c.id]]);
    await cancel(a);
    assert.deepEqual([await landing(line), await queued(line)], [[c.id], []]);
    await landTheRest(line);
  });

  await t.test('7. promotions, verdicts, cancels and claims racing on one line never deadlock', async () => {
    const line = newLine();
    const all: Judged[] = [];
    for (let n = 0; n < 12; n += 1) all.push(await ready(line));
    resetDbConflictMetrics();
    warnings.length = 0;

    let racing = true;
    const loop = async (work: () => Promise<unknown>) => { while (racing) { await work(); await delay(1); } };
    const runner = async () => {
      for (const command of await beat(randomUUID())) {
        const { landingId } = await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: command.jobId } });
        const row = await prisma.projectLandingCandidate.findFirstOrThrow({ where: { landingId: landingId! } });
        await settle(command.jobId, {
          claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, ...landedBody(row),
        });
      }
    };
    const loops = [loop(runner), loop(runner), loop(() => candidates.promoteQueues()), loop(() => candidates.promoteQueue(line.serialKey))];
    try {
      await Promise.all(all.map(async (one, n) => {
        await delay(n * 3);
        await pass(one);
        // Every third is cancelled wherever it has got to: queued, landing, or landed already.
        if (n % 3 === 0) await cancel(one).catch((error: unknown) => assert.ok(error instanceof ConflictException));
      }));
      const deadline = Date.now() + 60_000;
      // One read of both states: a candidate moving from queued to landing between two reads is in neither.
      const left = () => prisma.projectLandingCandidate.count({
        where: { serialKey: line.serialKey, state: { in: ['QUEUED_TO_LAND', 'LANDING'] } },
      });
      while (await left() > 0) {
        assert.ok(Date.now() < deadline, `nothing is left behind (${warnings.join('; ')})`);
        await delay(20);
      }
    } finally {
      racing = false;
      await Promise.all(loops);
    }

    const ended = await Promise.all(all.map(async (one) => (await rowOf(one.id)).state));
    assert.ok(ended.every((state, n) => state === 'LANDED' || (n % 3 === 0 && state === 'CANCELLED')), ended.join(' '));
    const deadlocked = dbConflictMetricsSnapshot().units.filter((unit) => unit.labels.classifier === 'deadlock');
    assert.deepEqual(deadlocked.map((unit) => unit.labels), []);
    assert.deepEqual(warnings.filter((line) => /deadlock|40P01/i.test(line)), []);
  });
});
