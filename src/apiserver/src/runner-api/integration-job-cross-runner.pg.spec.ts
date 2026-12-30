/**
 * Which runner may claim an integration job, and in which checkout (docs/design/parallel-landing-queue.md §3.4,
 * projects/integration-job-runners.ts), over a real PostgreSQL migrated from empty:
 *
 *   1. With the source session's runner offline, another runner of the owner prepares and lands a candidate of a
 *      REMOTE codebase in its own checkout. Both runners are woken for the job, and the other one's results are taken.
 *   2. The source session's runner goes first for SOURCE_RUNNER_FIRST_MS while it would take the job now; draining, or
 *      with both fast-lane slots busy, it does not hold the job at all.
 *   3. Only PREPARE_CANDIDATE and LAND_CANDIDATE of a REMOTE codebase may leave the source session's runner.
 *   4. A checkout that is not ready, a runner that does not know the jobs, and another account's runner get none.
 *   5. A claim keeps the checkout it was made for: handed out again after a silence, it names the same directory under
 *      the same generation, and another ready one of that runner only once that directory is gone. With none left it is
 *      neither handed out nor ended: the source session's runner takes it over, in its own checkout.
 *   6. A linked runner keeps reconciling in full while a job it may claim is queued or one it holds runs, and not for a
 *      job another runner holds.
 *   7. The line says a candidate job waits for a runner only while no runner would claim it.
 *   8. Two runners racing for one job make one claim, and two landings on one serial key run one at a time.
 *   9. A landing goes in the way its project's own workspace lands, not the way the claiming checkout's would.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/integration-job-cross-runner.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PrismaClient, RunnerStatus, SessionDispatchOrigin, type Prisma } from '@prisma/client';
import {
  AgentProvider,
  INTEGRATION_CLAIM_STALE_MS,
  INTEGRATION_PULL_REQUEST_CAPABILITY,
  LANDING_STEP_SANDBOX_CAPABILITY,
  LANDING_STEP_SANDBOX_KINDS_CAPABILITY,
  type IntegrationJobCommand,
} from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { SOURCE_RUNNER_FIRST_MS, runnersToWakeForJob } from '../projects/integration-job-runners';
import { ensureLandingSession } from '../projects/landing-session';
import {
  INTEGRATION_JOB_CLAIM,
  INTEGRATION_OBSERVE_CLAIM,
  INTEGRATION_PROGRESS_V2,
} from '../projects/project-integration-job';
import { canonicalRepoUrl, readInFlightJobs } from '../projects/project-integration-line';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { IntegrationJobRelay, dispatchIntegrationJobs } from './integration-job-relay';
import { readLinkReconcilePending } from './link-heartbeat';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const sha = (ch: string) => ch.repeat(40);

/** What every runner built since the sandboxed steps declares; `OLDER` is one built before them. */
const CAPABILITIES = [
  INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2, INTEGRATION_OBSERVE_CLAIM, INTEGRATION_PULL_REQUEST_CAPABILITY,
  LANDING_STEP_SANDBOX_CAPABILITY,
];
const OLDER = CAPABILITIES.filter((capability) => capability !== LANDING_STEP_SANDBOX_CAPABILITY);

type Kind = 'PREPARE_CANDIDATE' | 'LAND_CANDIDATE' | 'LANDING_STEP_SHELL' | 'STAGE_TASK' | 'LAND_TASK';
/** The states a candidate is in while a job of the kind is queued for it. */
const CANDIDATE_STATE: Partial<Record<Kind, string>> = {
  PREPARE_CANDIDATE: 'PREPARING', LAND_CANDIDATE: 'LANDING', LANDING_STEP_SHELL: 'VERIFYING',
};

async function account(db: PrismaClient): Promise<string> {
  const ownerId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `cross-runner-${ownerId}@test.invalid`, name: 'cross-runner', passwordHash: 'x' },
  });
  return ownerId;
}

/** An online runner of the account (a new one, unless `runnerId` names it) and a workspace on it, checked out at `workDir`. */
async function checkout(
  db: PrismaClient,
  input: { ownerId: string; repoUrl: string; workDir: string; github?: boolean; runnerId?: string },
) {
  const runnerId = input.runnerId ?? randomUUID();
  if (!input.runnerId) {
    await db.runner.create({
      data: {
        id: runnerId, ownerId: input.ownerId, name: `runner of ${input.workDir}`, tokenHash: randomUUID(),
        status: RunnerStatus.ONLINE, maxConcurrent: 4, capabilities: CAPABILITIES, capabilitiesReportedAt: new Date(),
        lastHeartbeatAt: new Date(), heartbeatLeaseOwner: randomUUID(),
      },
    });
  }
  const workspaceId = randomUUID();
  await db.workspace.create({
    data: {
      id: workspaceId, ownerId: input.ownerId, runnerId, name: `workspace of ${input.workDir}`, enabled: true,
      repoUrl: input.repoUrl, workDir: input.workDir,
      ...(input.github
        ? { source: 'GITHUB' as const, githubRepoId: BigInt(Math.floor(Math.random() * 1e9)), githubInstallationId: 990011n }
        : {}),
    },
  });
  await reconcileMachineFromWorkspace(db, workspaceId);
  const machine = await db.workspaceMachine.findFirstOrThrow({ where: { workspaceId, runnerId }, select: { id: true } });
  await db.workspaceMachine.update({ where: { id: machine.id }, data: { cloneState: input.github ? 'READY' : null } });
  return { runnerId, workspaceId, machineId: machine.id };
}

/**
 * A project coordinated from a session on the `source` runner, whose repository the `other` runner of the same account
 * has checked out too, in a workspace of its own that spells the URL its own way.
 */
async function world(
  db: PrismaClient,
  opts: { refAuthority?: 'REMOTE' | 'RUNNER_LOCAL'; github?: 'source' | 'other' } = {},
) {
  const ownerId = await account(db);
  const repository = `acme/cross-${randomUUID().slice(0, 8)}`;
  const repoUrl = `https://github.com/${repository}.git`;
  const source = await checkout(db, { ownerId, repoUrl, workDir: '/srv/source', github: opts.github === 'source' });
  const other = await checkout(db, {
    ownerId, repoUrl: `https://someone@GitHub.com/${repository}/`, workDir: '/srv/other', github: opts.github === 'other',
  });
  const sessionId = randomUUID();
  await db.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, workspaceId: source.workspaceId, assignedRunnerId: source.runnerId,
      workspaceMachineId: source.machineId, title: 'coordinator', prompt: 'coordinate', provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX, model: 'gpt-5-codex', dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'COORDINATOR', finishedAt: new Date(Date.now() - 60_000),
    },
  });
  const projectId = randomUUID();
  await db.project.create({
    data: {
      id: projectId, ownerId, title: 'cross-runner', coordinatorSessionId: sessionId,
      coordinatorWorkspaceId: source.workspaceId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  const { id: codebaseId } = await db.projectCodebase.create({
    data: {
      projectId, ownerId, slot: 'primary', canonicalRepoUrl: canonicalRepoUrl(repoUrl)!, rootCommitSha: sha('a'),
      upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main', integrationRefSource: 'EXPLICIT',
      deliveryMode: 'PLATFORM', refAuthority: opts.refAuthority ?? 'REMOTE',
      authorityRunnerId: opts.refAuthority === 'RUNNER_LOCAL' ? source.runnerId : null,
    },
    select: { id: true },
  });
  await db.projectLandingPolicy.create({
    data: {
      projectId, ownerId, policyText: 'Land it.', authority: 'AUTOMATIC', policyRevision: 1, confirmedAt: new Date(),
      confirmedByUserId: ownerId, hardGuardrails: [],
    },
  });

  let episode = 0;
  /** A queued job of the kind and, for a candidate's, the candidate it is for. `ageMs` is how long ago it was queued. */
  async function queue(
    kind: Kind,
    o: { ageMs?: number; serialKey?: string; sessionId?: null; runningOn?: string } = {},
  ): Promise<{ id: string; candidateId: string | null }> {
    const id = randomUUID();
    const serialKey = o.serialKey ?? `${repoUrl}#${id}`;
    episode += 1;
    let candidateId: string | null = null;
    let landingId: string | null = null;
    if (CANDIDATE_STATE[kind]) {
      candidateId = randomUUID();
      landingId = randomUUID();
      await db.projectLanding.create({
        data: { id: landingId, ownerId, projectId, codebaseId, subject: 'CANDIDATE', episode, sessionId: randomUUID() },
      });
      await ensureLandingSession(db as unknown as PrismaService, landingId);
      await db.projectLandingCandidate.create({
        data: {
          id: candidateId, projectId, codebaseId, ownerId, landingId, serialKey: `${repoUrl}#candidate:${candidateId}`,
          policyRevision: 1, upstreamRef: 'refs/heads/main', sourceTaskIds: [], sourceCommits: [], baseSha: sha('a'),
          candidateRef: `refs/heads/orbit/candidate/${candidateId}`, candidateCommitSha: sha('c'),
          candidateTreeSha: sha('d'), state: CANDIDATE_STATE[kind]!, gateVerdict: kind === 'LAND_CANDIDATE' ? 'PASS' : null,
        },
      });
      const { id: planId } = await db.projectLandingPlan.create({
        data: {
          candidateId, ownerId, candidateCommitSha: sha('c'), candidateTreeSha: sha('d'), riskLevel: 'LOW', rationale: 'r',
        },
        select: { id: true },
      });
      await db.projectLandingPlanStep.create({
        data: {
          planId, candidateId, ownerId, stageIndex: 0, kind: 'SHELL', name: 'unit', why: 'w',
          spec: { command: 'true', expectedExitCode: 0, timeoutSeconds: 60 },
          status: kind === 'LAND_CANDIDATE' ? 'PASSED' : 'PENDING',
        },
      });
    }
    const taskId = kind !== 'LAND_TASK' ? null : (await db.task.create({
      data: {
        ownerId, projectId, creatorType: 'USER', creatorId: ownerId, title: 'landing', completionCriterion: 'OWNER_CONFIRMED',
      },
      select: { id: true },
    })).id;
    const running: Partial<Prisma.ProjectIntegrationJobUncheckedCreateInput> = o.runningOn
      ? { state: 'RUNNING', runnerId: o.runningOn, claimLeaseOwner: `busy-${id}`, claimGeneration: 1n, claimedAt: new Date(),
          heartbeatAt: new Date(), startedAt: new Date() }
      : { state: 'QUEUED' };
    await db.projectIntegrationJob.create({
      data: {
        id, projectId, codebaseId, ownerId, kind, generation: episode, serialKey, idempotencyKey: `cross-runner:${id}`,
        sessionId: o.sessionId === null ? null : sessionId, landingId, taskId, targetRef: 'refs/heads/main',
        upstreamRef: 'refs/heads/main', sourceRef: `refs/heads/orbit/src-${id}`, ...running,
      } as Prisma.ProjectIntegrationJobUncheckedCreateInput,
    });
    if (kind === 'LANDING_STEP_SHELL') {
      await db.projectLandingPlanStep.updateMany({ where: { candidateId: candidateId! }, data: { integrationJobId: id } });
    }
    await db.$executeRaw`UPDATE "project_integration_job"
      SET "created_at" = now() - (${o.ageMs ?? 0}::int * interval '1 millisecond') WHERE "id" = ${id}::uuid`;
    return { id, candidateId };
  }

  return { ownerId, repoUrl, repository, source, other, sessionId, projectId, codebaseId, queue };
}
type World = Awaited<ReturnType<typeof world>>;

test('any ready runner of the owner may prepare and land a candidate of a REMOTE codebase; nothing else leaves its source runner', {
  skip,
  timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const side = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await side.connect();
  await verifyCoordinatorPgIdentity(side);
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const relay = new IntegrationJobRelay(prisma);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await side.end().catch(() => undefined);
  });

  // claimOne's errors are swallowed as warnings and then read exactly like "nothing to claim", so every beat's are kept.
  const warnings: string[] = [];
  const log = { log() {}, warn: (line: string) => void warnings.push(line), error() {}, debug() {}, verbose() {} } as never;
  const beat = (
    runnerId: string,
    o: { lease?: string; capabilities?: string[]; pullRequestsGranted?: boolean } = {},
  ): Promise<IntegrationJobCommand[]> => dispatchIntegrationJobs(prisma, {
    runnerId, leaseOwner: o.lease ?? `lease-${runnerId}`, draining: false, capabilities: o.capabilities ?? CAPABILITIES,
  }, log, undefined, o.pullRequestsGranted ? async () => true : undefined);
  const row = (id: string) => db.projectIntegrationJob.findUniqueOrThrow({ where: { id } });
  const woken = async (id: string) => (await runnersToWakeForJob(db, id)).sort();
  const offline = (runnerId: string) => db.runner.update({
    where: { id: runnerId }, data: { lastHeartbeatAt: new Date(Date.now() - 10 * 60_000) },
  });
  const online = (runnerId: string) => db.runner.update({ where: { id: runnerId }, data: { lastHeartbeatAt: new Date() } });
  const finish = (id: string) => db.projectIntegrationJob.update({
    where: { id }, data: { state: 'CANCELLED', finishedAt: new Date(), claimLeaseOwner: null },
  });
  /** The job's claim last reported longer ago than the lease lasts. */
  const silence = (id: string) => db.$executeRaw`UPDATE "project_integration_job"
    SET "heartbeat_at" = now() - (${INTEGRATION_CLAIM_STALE_MS + 60_000}::int * interval '1 millisecond'),
        "claimed_at" = now() - (${INTEGRATION_CLAIM_STALE_MS + 60_000}::int * interval '1 millisecond')
    WHERE "id" = ${id}::uuid`;
  const noClaimFailed = () => assert.deepEqual(warnings.splice(0), [], 'no claim ended in an error');

  await t.test('1. with the source runner offline, another runner prepares and lands the candidate in its own checkout', async () => {
    const w = await world(db);
    await offline(w.source.runnerId);
    const prepare = await w.queue('PREPARE_CANDIDATE');
    const land = await w.queue('LAND_CANDIDATE');
    const both = [w.source.runnerId, w.other.runnerId].sort();
    assert.deepEqual(await woken(prepare.id), both);
    assert.deepEqual(await woken(land.id), both);

    // Just queued: nobody waits for a runner that is not there.
    const commands = await beat(w.other.runnerId);
    noClaimFailed();
    assert.deepEqual(commands.map((command) => [command.jobId, command.workDir]), [
      [prepare.id, '/srv/other'], [land.id, '/srv/other'],
    ]);
    for (const { id } of [prepare, land]) {
      const claimed = await row(id);
      assert.deepEqual(
        [claimed.state, claimed.runnerId, claimed.claimedWorkDir, claimed.claimGeneration],
        ['RUNNING', w.other.runnerId, '/srv/other', 1n],
      );
    }

    const [prepared, landing] = commands;
    const ready = await relay.applyResult(prepare.id, w.other.runnerId, {
      claimGeneration: prepared.claimGeneration, leaseOwner: prepared.leaseOwner, state: 'READY', phase: 'VERIFY',
      upstreamSha: sha('a'), testedSha: sha('c'), testedTreeSha: sha('d'),
    }, w.ownerId);
    assert.deepEqual([ready.answer.accepted, ready.answer.state], [true, 'READY']);
    const landed = await relay.applyResult(land.id, w.other.runnerId, {
      claimGeneration: landing.claimGeneration, leaseOwner: landing.leaseOwner, state: 'LANDED', phase: 'VERIFY',
      upstreamSha: sha('a'), targetShaBefore: sha('a'), testedSha: sha('c'), testedTreeSha: sha('d'), landedSha: sha('c'),
      landedTreeSha: sha('d'),
    }, w.ownerId);
    assert.deepEqual([landed.answer.accepted, landed.answer.state], [true, 'LANDED']);
    assert.equal(
      (await db.projectLandingCandidate.findUniqueOrThrow({ where: { id: land.candidateId! } })).state, 'LANDED',
    );
  });

  await t.test('1b. a candidate job whose source session is gone goes to any ready runner', async () => {
    const w = await world(db);
    const prepare = await w.queue('PREPARE_CANDIDATE', { sessionId: null });
    assert.deepEqual(await woken(prepare.id), [w.source.runnerId, w.other.runnerId].sort());
    const [command] = await beat(w.other.runnerId);
    noClaimFailed();
    assert.deepEqual([command?.jobId, command?.workDir], [prepare.id, '/srv/other']);
  });

  await t.test('2. the source runner goes first while it would take the job now', async () => {
    const w = await world(db);
    // Queued "in the future", so a slow machine cannot use up the head start while the test runs.
    const fresh = await w.queue('LAND_CANDIDATE', { ageMs: -3_600_000 });
    assert.deepEqual(await woken(fresh.id), [w.source.runnerId], 'the source runner is free: only it is woken');
    assert.deepEqual(await beat(w.other.runnerId), [], 'and the job is left to it');
    await db.$executeRaw`UPDATE "project_integration_job"
      SET "created_at" = now() - (${SOURCE_RUNNER_FIRST_MS + 1_000}::int * interval '1 millisecond') WHERE "id" = ${fresh.id}::uuid`;
    assert.deepEqual((await beat(w.other.runnerId)).map((command) => command.jobId), [fresh.id], 'until it has not taken it');
    await finish(fresh.id);

    // Draining, it would not take the job at all.
    await db.runner.update({ where: { id: w.source.runnerId }, data: { heartbeatDraining: true } });
    const whileDraining = await w.queue('PREPARE_CANDIDATE');
    assert.ok((await woken(whileDraining.id)).includes(w.other.runnerId));
    assert.deepEqual((await beat(w.other.runnerId)).map((command) => command.jobId), [whileDraining.id]);
    await finish(whileDraining.id);
    await db.runner.update({ where: { id: w.source.runnerId }, data: { heartbeatDraining: false } });

    // Both of its fast-lane slots busy, it would not take it now.
    const busy = [
      await w.queue('PREPARE_CANDIDATE', { runningOn: w.source.runnerId }),
      await w.queue('STAGE_TASK', { runningOn: w.source.runnerId }),
    ];
    const whileBusy = await w.queue('PREPARE_CANDIDATE');
    assert.deepEqual(await beat(w.source.runnerId), [], 'the source runner has no slot for it');
    assert.ok((await woken(whileBusy.id)).includes(w.other.runnerId));
    assert.deepEqual((await beat(w.other.runnerId)).map((command) => command.jobId), [whileBusy.id]);
    for (const { id } of [...busy, whileBusy]) await finish(id);

    // Free again, it takes its own at once, in its own checkout.
    const mine = await w.queue('PREPARE_CANDIDATE');
    const [command] = await beat(w.source.runnerId);
    noClaimFailed();
    assert.deepEqual([command?.jobId, command?.workDir], [mine.id, '/srv/source']);
    assert.equal((await row(mine.id)).claimedWorkDir, '/srv/source');
  });

  await t.test('3. only the two candidate jobs of a REMOTE codebase leave the source runner', async () => {
    const local = await world(db, { refAuthority: 'RUNNER_LOCAL' });
    await offline(local.source.runnerId);
    const w = await world(db);
    await offline(w.source.runnerId);
    const pinned = [
      { w: local, job: await local.queue('PREPARE_CANDIDATE', { ageMs: 60_000 }) },
      { w: local, job: await local.queue('LAND_CANDIDATE', { ageMs: 60_000 }) },
      { w, job: await w.queue('STAGE_TASK', { ageMs: 60_000 }) },
      { w, job: await w.queue('LANDING_STEP_SHELL', { ageMs: 60_000 }) },
      { w, job: await w.queue('LAND_TASK', { ageMs: 60_000 }) },
    ];
    for (const { w: at, job } of pinned) {
      assert.deepEqual(await woken(job.id), [at.source.runnerId]);
      assert.deepEqual(await beat(at.other.runnerId), []);
      assert.equal((await row(job.id)).state, 'QUEUED');
    }
    assert.equal(await readLinkReconcilePending(db, w.other.runnerId), false);
    assert.equal(await readLinkReconcilePending(db, local.other.runnerId), false);

    // Back online, the source runner is handed every one of them, in its own checkout.
    for (const at of [local, w]) await online(at.source.runnerId);
    const handed = [
      ...await beat(local.source.runnerId),
      ...await beat(w.source.runnerId), ...await beat(w.source.runnerId),
    ];
    noClaimFailed();
    assert.deepEqual(handed.map((command) => command.jobId).sort(), pinned.map(({ job }) => job.id).sort());
    assert.ok(handed.every((command) => command.workDir === '/srv/source'));
  });

  await t.test('4. a checkout that is not ready, an older runner and another account get none', async () => {
    const w = await world(db);
    await offline(w.source.runnerId);
    const land = await w.queue('LAND_CANDIDATE', { ageMs: 60_000 });
    const { machineId, workspaceId, runnerId } = w.other;
    const machine = (data: Prisma.WorkspaceMachineUncheckedUpdateInput) =>
      db.workspaceMachine.update({ where: { id: machineId }, data });
    const workspace = (data: Prisma.WorkspaceUncheckedUpdateInput) =>
      db.workspace.update({ where: { id: workspaceId }, data });
    const cases: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
      ['a machine for explicit use only', () => machine({ schedulingMode: 'MANUAL' }), () => machine({ schedulingMode: 'AUTO' })],
      ['a clone that has not finished', () => machine({ cloneState: 'CLONING' }), () => machine({ cloneState: null })],
      ['a directory that is missing', () => machine({ workDirExists: false }), () => machine({ workDirExists: null })],
      ['a directory that is not a git checkout', () => machine({ workDirIsGit: false }), () => machine({ workDirIsGit: null })],
      ['a detached machine', () => machine({ deletedAt: new Date() }), () => machine({ deletedAt: null })],
      ['a deleted workspace', () => workspace({ deletedAt: new Date() }), () => workspace({ deletedAt: null })],
      ['another repository', () => workspace({ repoUrl: `https://github.com/${w.repository}-fork.git` }),
        () => workspace({ repoUrl: w.repoUrl })],
      ['a runner built before the candidate jobs', () => db.runner.update({ where: { id: runnerId }, data: { capabilities: OLDER } }),
        () => db.runner.update({ where: { id: runnerId }, data: { capabilities: CAPABILITIES } })],
    ];
    for (const [label, change, restore] of cases) {
      await change();
      const capabilities = (await db.runner.findUniqueOrThrow({ where: { id: runnerId } })).capabilities;
      assert.deepEqual(await woken(land.id), [w.source.runnerId], label);
      assert.deepEqual(await beat(runnerId, { capabilities }), [], label);
      await restore();
    }

    const stranger = await checkout(db, { ownerId: await account(db), repoUrl: w.repoUrl, workDir: '/srv/stranger' });
    assert.deepEqual(await beat(stranger.runnerId), [], 'another account’s checkout of the same repository');
    assert.equal(await readLinkReconcilePending(db, stranger.runnerId), false);

    // As it was, the other runner is the one woken, and claims it.
    assert.deepEqual(await woken(land.id), [w.source.runnerId, runnerId].sort());
    assert.deepEqual((await beat(runnerId)).map((command) => command.jobId), [land.id]);
    noClaimFailed();
  });

  await t.test('5. a claim keeps the checkout it was made for while it is there, and with none left waits to be taken over', async () => {
    const w = await world(db);
    await offline(w.source.runnerId);
    const land = await w.queue('LAND_CANDIDATE');
    const [first] = await beat(w.other.runnerId);
    assert.equal(first.workDir, '/srv/other');

    // The runner has a second checkout of the repository, in an older workspace: the one a new claim would get.
    const second = await checkout(db, {
      ownerId: w.ownerId, repoUrl: w.repoUrl, workDir: '/srv/second', runnerId: w.other.runnerId,
    });
    await db.workspace.update({ where: { id: second.workspaceId }, data: { createdAt: new Date(0) } });
    // The process holding the claim goes silent, and is handed the landing it was handed, where it was handed it.
    await silence(land.id);
    const again = async () => (await beat(w.other.runnerId))
      .map((command) => [command.jobId, command.workDir, command.claimGeneration]);
    assert.deepEqual(await again(), [[land.id, '/srv/other', first.claimGeneration]]);
    const gone = (machineId: string) => db.workspaceMachine.update({ where: { id: machineId }, data: { workDirExists: false } });
    await gone(w.other.machineId);
    assert.deepEqual(await again(), [[land.id, '/srv/second', first.claimGeneration]], 'its directory is gone: the other one');
    await gone(second.machineId);
    assert.deepEqual(await again(), [], 'nothing left to run it in');
    assert.equal((await row(land.id)).state, 'RUNNING', 'and the landing is not failed for that');

    // The source session's runner comes back and takes the silent claim over, in its own checkout.
    await online(w.source.runnerId);
    const [taken] = await beat(w.source.runnerId);
    noClaimFailed();
    assert.deepEqual([taken?.jobId, taken?.workDir, taken?.claimGeneration], [land.id, '/srv/source', '2']);
    assert.deepEqual([(await row(land.id)).runnerId, (await row(land.id)).claimedWorkDir], [w.source.runnerId, '/srv/source']);
    await assert.rejects(relay.applyResult(land.id, w.other.runnerId, {
      claimGeneration: first.claimGeneration, leaseOwner: first.leaseOwner, state: 'ERROR', phase: 'PUSH',
      errorCode: 'TARGET_MOVED',
    }, w.ownerId), /STALE_CLAIM/, 'the claim taken over is no longer the other runner’s to report');
  });

  await t.test('6. a linked runner keeps reconciling for a job it may claim or holds, not for one another runner holds', async () => {
    const w = await world(db);
    const pending = async () => [
      await readLinkReconcilePending(db, w.source.runnerId), await readLinkReconcilePending(db, w.other.runnerId),
    ];
    assert.deepEqual(await pending(), [false, false]);
    const prepare = await w.queue('PREPARE_CANDIDATE');
    assert.deepEqual(await pending(), [true, true], 'queued: either may claim it');
    await beat(w.source.runnerId);
    assert.deepEqual(await pending(), [true, false], 'running on the source runner');
    await finish(prepare.id);

    const elsewhere = await w.queue('PREPARE_CANDIDATE', { ageMs: 60_000 });
    await beat(w.other.runnerId);
    assert.equal((await row(elsewhere.id)).runnerId, w.other.runnerId);
    assert.deepEqual(await pending(), [true, true], 'running on the other one, which holds it');
    await finish(elsewhere.id);
    assert.deepEqual(await pending(), [false, false]);
    noClaimFailed();
  });

  await t.test('7. the line names a runner to wait for only when no runner would claim the job', async () => {
    const w = await world(db);
    await offline(w.source.runnerId);
    const waitsFor = async (jobId: string) => (await readInFlightJobs(prisma, w.projectId, jobId))[0]?.blockingReason;
    const prepare = await w.queue('PREPARE_CANDIDATE');
    const stage = await w.queue('STAGE_TASK');
    assert.notEqual((await waitsFor(prepare.id))?.code, 'WAITING_RUNNER', 'the other runner takes it');
    assert.equal((await waitsFor(stage.id))?.code, 'WAITING_RUNNER', 'a job pinned to the source runner waits for it');
    await offline(w.other.runnerId);
    const nobody = await waitsFor(prepare.id);
    assert.equal(nobody?.code, 'WAITING_RUNNER');
    assert.match(nobody!.summary, /runner of \/srv\/source.*offline/);
  });

  await t.test('8. racing runners make one claim of a job, and one landing of a serial key', async () => {
    const w = await world(db);
    for (let round = 0; round < 8; round += 1) {
      const prepare = await w.queue('PREPARE_CANDIDATE', { ageMs: 60_000 });
      const [mine, theirs] = await Promise.all([beat(w.source.runnerId), beat(w.other.runnerId)]);
      noClaimFailed();
      assert.deepEqual([...mine, ...theirs].map((command) => command.jobId), [prepare.id], `round ${round}`);
      assert.equal((await row(prepare.id)).claimGeneration, 1n);
      await finish(prepare.id);

      // A task's landing on the source runner and a candidate's on the other, onto the same ref.
      const serialKey = `${w.repoUrl}#refs/heads/main`;
      const jobs = [
        await w.queue('LAND_TASK', { ageMs: 60_000, serialKey }), await w.queue('LAND_CANDIDATE', { ageMs: 60_000, serialKey }),
      ];
      const landings = (await Promise.all([beat(w.source.runnerId), beat(w.other.runnerId)])).flat();
      // A claim that lost to the RUNNING row's unique index says so, and is the only thing that may be said.
      assert.ok(warnings.splice(0).every((line) => /unique/i.test(line)));
      const running = (await Promise.all(jobs.map(({ id }) => row(id)))).filter((job) => job.state === 'RUNNING');
      assert.deepEqual(landings.map((command) => command.jobId), running.map((job) => job.id), `round ${round}`);
      assert.equal(running.length, 1, `round ${round}: one landing at a time`);
      for (const { id } of jobs) await finish(id);
    }
  });

  await t.test('8b. a step for a macOS or Windows sandbox waits for a runner that declares the kinds', async () => {
    const w = await world(db);
    const { id, candidateId } = await w.queue('LANDING_STEP_SHELL', { ageMs: 60_000 });
    await db.projectLandingPlanStep.updateMany({
      where: { candidateId: candidateId! },
      data: { spec: { kind: 'SHELL', name: 'desktop', command: 'go version', sandbox: { kind: 'windows' } } },
    });
    assert.deepEqual(await beat(w.source.runnerId), []);
    assert.equal((await row(id)).state, 'QUEUED');
    const [job] = await beat(w.source.runnerId, { capabilities: [...CAPABILITIES, LANDING_STEP_SANDBOX_KINDS_CAPABILITY] });
    assert.equal(job?.jobId, id);
    await finish(id);
    assert.deepEqual(warnings, []);
  });

  await t.test('9. a landing goes in the way its project’s own workspace lands', async () => {
    const landVia = async (w: World) => {
      await offline(w.source.runnerId);
      const land = await w.queue('LAND_CANDIDATE');
      const [command] = await beat(w.other.runnerId, { pullRequestsGranted: true });
      noClaimFailed();
      assert.deepEqual([command?.jobId, command?.workDir], [land.id, '/srv/other']);
      assert.equal((await row(land.id)).landVia, command.landVia);
      return command.landVia;
    };
    // The project's workspace was cloned from GitHub, the claiming checkout's was not: still through a pull request.
    assert.equal(await landVia(await world(db, { github: 'source' })), 'PULL_REQUEST');
    // The other way round, the claiming workspace's GitHub binding is not the project's to use.
    assert.equal(await landVia(await world(db, { github: 'other' })), 'PUSH');
  });
});
