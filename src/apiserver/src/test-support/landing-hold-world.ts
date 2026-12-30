import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';

import { Logger } from '@nestjs/common';
import { type LandingHold, type Prisma, type PrismaClient, RunnerStatus, SessionDispatchOrigin, TaskCompletionCriterion } from '@prisma/client';
import { AgentProvider, INTEGRATION_PULL_REQUEST_CAPABILITY, LANDING_STEP_SANDBOX_CAPABILITY } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RUNNER_JOB_STATES } from '../projects/in-flight-job-states';
import type { LandingCandidateCoordinatorProducer } from '../projects/landing-candidate-coordinator.producer';
import { LandingCandidateService } from '../projects/landing-candidate.service';
import { startHold } from '../projects/landing-hold';
import { LandingHoldLineService } from '../projects/landing-hold-line.service';
import { LandingVerifierService } from '../projects/landing-verifier.service';
import { PolicyGateService } from '../projects/policy-gate.service';
import { INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2 } from '../projects/project-integration-job';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { deliverIntegrationAftermath } from '../runner-api/integration-aftermath';
import { applyIntegrationJobResult, dispatchIntegrationJobs } from '../runner-api/integration-job-relay';
import { SessionsService } from '../sessions/sessions.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';

export const sha = () => randomBytes(20).toString('hex');
export const minutes = (count: number) => count * 60_000;
/** `at`, so many minutes later: the controlled clock of the hold specs. */
export const after = (at: Date, count: number) => new Date(at.getTime() + minutes(count));

const CAPABILITIES = [
  INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2, INTEGRATION_PULL_REQUEST_CAPABILITY, LANDING_STEP_SANDBOX_CAPABILITY,
];

/** One account with a runner and a workspace. */
export interface HoldAccount { ownerId: string; runnerId: string; workspaceId: string }
export interface HoldProject { account: HoldAccount; projectId: string; codebaseId: string; taskId: string; repoUrl: string }
export interface HoldCandidate { project: HoldProject; id: string; commit?: string; tree?: string; base?: string }

/** scripts/landing-hold-figures.sql as it is shipped, with psql's three variables filled in, and its three answers. */
export async function landingHoldFigures(sql: Client, given: { repo: string; since: Date; until: Date }) {
  const values: Record<string, string> = { repo: given.repo, since: given.since.toISOString(), until: given.until.toISOString() };
  const shipped = readFileSync(path.resolve(__dirname, '../../../../scripts/landing-hold-figures.sql'), 'utf8');
  const results = await sql.query(shipped.replace(/:'(repo|since|until)'/g, (_, name: string) => sql.escapeLiteral(values[name]!))) as unknown as
    Array<{ command: string; rows: Array<Record<string, any>> }>;
  const [summary, holds, delayed] = results.filter((one) => one.command === 'SELECT').map((one) => one.rows);
  assert.equal(summary!.length, 1, 'the summary is there whatever was found');
  return { summary: summary![0]!, holds: holds!, delayed: delayed! };
}

async function seedAccount(prisma: PrismaClient): Promise<HoldAccount> {
  const [ownerId, runnerId, workspaceId] = [randomUUID(), randomUUID(), randomUUID()];
  await prisma.user.create({
    data: { id: ownerId, email: `landing-hold-${ownerId}@test.invalid`, name: 'landing-hold', passwordHash: 'x' },
  });
  await prisma.runner.create({
    data: {
      id: runnerId, ownerId, name: 'landing-hold', tokenHash: randomUUID(), status: RunnerStatus.ONLINE, maxConcurrent: 32,
      capabilities: CAPABILITIES, capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(), heartbeatLeaseOwner: randomUUID(),
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId, ownerId, runnerId, name: 'landing-hold', enabled: true, workDir: '/srv/hold',
      repoUrl: 'https://github.com/acme/hold.git', source: 'GITHUB', githubRepoId: BigInt(Date.now()), githubInstallationId: 990011n,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);
  return { ownerId, runnerId, workspaceId };
}

/**
 * The real candidate, Policy Gate and relay services over PostgreSQL, with holds switched on for the repositories made here.
 * With `line`, what waits for a branch is let in after its hold (landing-hold-line.service.ts); without it nothing is.
 */
export async function landingHoldWorld(t: TestContext, url: string, own: {
  line?: boolean;
  /** What stands in for the parts that tell people and coordinators; without them nobody is told. */
  push?: (db: PrismaService) => PushService;
  landingCoordinator?: (db: PrismaService, sessions: SessionsService) => LandingCandidateCoordinatorProducer;
} = {}) {
  assertCoordinatorPgUrlIsIsolated(url);
  const side = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await side.connect();
  await verifyCoordinatorPgIdentity(side);
  const prisma: PrismaClient = prismaClientFor(url);
  const db = prisma as unknown as PrismaService;
  const switchBefore = process.env.ORBIT_LANDING_HOLD_REPOS;
  t.after(async () => {
    if (switchBefore === undefined) delete process.env.ORBIT_LANDING_HOLD_REPOS;
    else process.env.ORBIT_LANDING_HOLD_REPOS = switchBefore;
    await prisma.$disconnect().catch(() => undefined);
    await side.end().catch(() => undefined);
  });

  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  /** Every notification sent to a person, unless the spec brings its own `push`. */
  const notices: Array<{ personId: string; title: string; message: string }> = [];
  const push = own.push?.(db) ?? new Proxy({}, {
    get: (_, name) => (ownerId: string, said: { title: string; message: string }, personId?: string) => {
      if (name === 'notifyOwner') notices.push({ personId: personId ?? ownerId, title: said.title, message: said.message });
      return Promise.resolve();
    },
  }) as unknown as PushService;
  const sessions = new SessionsService(db, { notifySessionQueued: () => undefined } as unknown as QueueService, realtime);
  const openItems = new ProjectOpenItemService(db, sessions, push);
  const verifiers = new LandingVerifierService(db, sessions);
  const policyGate = new PolicyGateService(db, verifiers, sessions, openItems, realtime, push);
  const line = new LandingHoldLineService(db, sessions, push);
  const newCandidateService = () => new LandingCandidateService(
    db, policyGate, verifiers, sessions, openItems, realtime, { cleanupHoldingRef: async () => undefined }, push,
    undefined, undefined, own.landingCoordinator?.(db, sessions), undefined, own.line ? line : undefined,
  );
  const candidates = newCandidateService();
  const warnings: string[] = [];
  const logger = {
    log() {}, warn: (line: string) => void warnings.push(line), error: (line: string) => void warnings.push(line), debug() {}, verbose() {},
  } as unknown as Logger;

  const newAccount = () => seedAccount(prisma);
  const account = await newAccount();

  const newSession = (of: HoldAccount, data: Partial<Prisma.SessionUncheckedCreateInput> = {}) => prisma.session.create({
    data: {
      ownerId: of.ownerId, creatorId: of.ownerId, workspaceId: of.workspaceId, assignedRunnerId: of.runnerId, title: 'session',
      prompt: 'work', provider: AgentProvider.CODEX, engine: AgentProvider.CODEX, model: 'gpt-5-codex', numTurns: 1,
      dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(), runtimeSessionId: `rt-${randomUUID()}`, ...data,
    },
  });

  /** A repository nothing else in the spec uses, with holds switched on. */
  function newRepo(): string {
    const repoUrl = `https://github.com/acme/hold-${randomUUID().slice(0, 8)}`;
    process.env.ORBIT_LANDING_HOLD_REPOS = [process.env.ORBIT_LANDING_HOLD_REPOS, repoUrl].filter(Boolean).join(',');
    return repoUrl;
  }

  async function newProject(repoUrl = newRepo(), of = account, authority: 'AUTOMATIC' | 'ASK_OWNER' = 'AUTOMATIC'): Promise<HoldProject> {
    const projectId = randomUUID();
    const { ownerId, workspaceId } = of;
    const { id: coordinatorSessionId } = await newSession(of);
    await prisma.project.create({
      data: { id: projectId, ownerId, title: 'hold', coordinatorWorkspaceId: workspaceId, coordinatorSessionId },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    const codebase = await prisma.projectCodebase.create({
      data: {
        projectId, ownerId, canonicalRepoUrl: repoUrl, rootCommitSha: sha(), upstreamRef: 'refs/heads/main',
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
        ownerId, projectId, creatorType: 'USER', creatorId: ownerId, title: 'hold',
        completionCriterion: TaskCompletionCriterion.OWNER_CONFIRMED, deliveredSha: sha(), deliveredBaseSha: sha(),
        deliveredBranch: 'orbit/hold', deliveredAt: new Date(),
      },
    });
    return { account: of, projectId, codebaseId: codebase.id, taskId: task.id, repoUrl };
  }

  const rowOf = (id: string) => prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } });
  const holdOf = (id: string) => prisma.landingHold.findUniqueOrThrow({ where: { id } });

  /** A candidate that has just been submitted. */
  async function submitted(project?: HoldProject): Promise<HoldCandidate> {
    const of = project ?? await newProject();
    const { candidateId } = await candidates.createCandidate({
      ownerId: of.account.ownerId, projectId: of.projectId, codebaseId: of.codebaseId, sourceTaskIds: [of.taskId],
      sourceCommits: [{ taskId: of.taskId, sha: sha(), ref: `refs/heads/orbit/task/${of.taskId}` }],
    });
    return { project: of, id: candidateId };
  }

  /** The same candidate, prepared and planned with `steps` checks that run side by side. Returns their jobs. */
  async function planned(c: HoldCandidate, steps = 1): Promise<{ candidate: HoldCandidate; stepJobIds: string[] }> {
    const { project: { account: { ownerId }, projectId }, id: candidateId } = c;
    const base = (await rowOf(candidateId)).baseSha ?? sha();
    const [commit, tree] = [sha(), sha()];
    const prepared = await candidates.onPrepareCompleted({
      ownerId, candidateId, outcome: 'READY', baseSha: base, candidateCommitSha: commit, candidateTreeSha: tree,
    });
    const plan = await policyGate.submitPlan({
      ownerId, projectId, candidateId, actingSessionId: prepared.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW', rationale: 'Targeted checks.', staticDiffFindings: [], wikiSourcesUsed: [], explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: Array.from({ length: steps }, (_, index) => ({
            kind: 'SHELL', id: `unit-${index}`, name: `Unit tests ${index}`, command: 'npm test', why: 'Checks the change',
          })),
        }],
      },
    });
    return { candidate: { ...c, base, commit, tree }, stepJobIds: plan.shellJobsQueued };
  }
  const stepDone = (c: HoldCandidate, integrationJobId: string, green = true) => candidates.onShellStepCompleted({
    ownerId: c.project.account.ownerId, integrationJobId, ...(green
      ? { jobState: 'READY', exitCode: 0, summary: 'ok' }
      : { jobState: 'CHECK_FAILED', exitCode: 1, summary: 'one test failed' }),
  });

  /** The same candidate with its checks done and only the Policy Gate's verdict left. */
  async function judged(c: HoldCandidate): Promise<HoldCandidate> {
    const { candidate, stepJobIds } = await planned(c);
    await stepDone(candidate, stepJobIds[0]!);
    const row = await rowOf(c.id);
    assert.equal(row.state, 'JUDGING');
    // The relay ends a job before its result reaches the services called above; left open, it would take a claim slot.
    await prisma.projectIntegrationJob.updateMany({
      where: { landingId: row.landingId, state: { in: [...RUNNER_JOB_STATES] } }, data: { state: 'READY', finishedAt: new Date() },
    });
    return candidate;
  }
  const verdict = async (c: HoldCandidate, rawVerdict: Record<string, unknown>) => policyGate.recordVerdict({
    ownerId: c.project.account.ownerId, projectId: c.project.projectId, candidateId: c.id,
    actingSessionId: (await rowOf(c.id)).policySessionId!, rawVerdict: rawVerdict as never,
  });
  const pass = (c: HoldCandidate) => verdict(c, { verdict: 'PASS', summary: 'Green.' });
  const approve = (c: HoldCandidate) => candidates.approveCandidate({
    ownerId: c.project.account.ownerId, projectId: c.project.projectId, candidateId: c.id, actingSessionId: undefined,
    candidateTreeSha: c.tree!, policyRevision: 1,
  });
  const childOf = async (c: HoldCandidate): Promise<HoldCandidate> => {
    const child = await prisma.projectLandingCandidate.findFirstOrThrow({ where: { catchUpFromId: c.id } });
    return { project: c.project, id: child.id };
  };

  /** What a runner answers about a landing, delivered the way the result door delivers it. */
  async function settle(ownerId: string, runnerId: string, jobId: string, body: Record<string, unknown>) {
    const applied = await applyIntegrationJobResult(db, { jobId, ownerId, runnerId, body: body as never });
    await deliverIntegrationAftermath({ prisma: db, logger, openItems, landingCandidates: candidates }, applied.after, applied.answer.openItemId);
  }
  /** The runner claims the candidate's landing and reports `body`. */
  async function report(c: HoldCandidate, body: Record<string, unknown>): Promise<void> {
    const { ownerId, runnerId } = c.project.account;
    const { landingId } = await rowOf(c.id);
    const job = await prisma.projectIntegrationJob.findFirstOrThrow({ where: { landingId, kind: 'LAND_CANDIDATE' } });
    // Nothing plays the runner for the other jobs these specs leave queued, and it takes only so many at once.
    await prisma.projectIntegrationJob.updateMany({
      where: { ownerId, state: 'QUEUED', id: { not: job.id } }, data: { state: 'CANCELLED', finishedAt: new Date() },
    });
    const handed = await dispatchIntegrationJobs(
      db, { runnerId, leaseOwner: randomUUID(), draining: false, capabilities: CAPABILITIES }, logger, openItems, async () => true,
    );
    const command = handed.find((one) => one.jobId === job.id);
    assert.ok(command, `the landing is claimed (${warnings.join('; ')})`);
    await settle(ownerId, runnerId, job.id, { claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, ...body });
  }
  const land = (c: HoldCandidate) => report(c, {
    state: 'LANDED', phase: 'VERIFY', upstreamSha: c.base, targetShaBefore: c.base, testedSha: c.commit, testedTreeSha: c.tree,
    landedSha: c.commit, landedTreeSha: c.tree,
  });
  const targetMoved = (c: HoldCandidate, newBaseSha = sha()) => report(c, {
    state: 'ERROR', phase: 'PUSH', upstreamSha: newBaseSha, errorCode: 'TARGET_MOVED', errorDetail: { newBaseSha },
  });
  const opensPullRequest = (c: HoldCandidate) => report(c, {
    state: 'PULL_REQUEST', phase: 'PUSH', upstreamSha: c.base, testedSha: c.commit, testedTreeSha: c.tree, landingRefSha: c.commit,
  });

  /** Start a hold as the owner, at `now`. */
  const start = (c: HoldCandidate, now: Date, limitMinutes?: number): Promise<LandingHold> => startHold(db, {
    ownerId: c.project.account.ownerId, projectId: c.project.projectId, candidateId: c.id,
    approvedById: c.project.account.ownerId, limitMinutes, now,
  });

  return {
    url, prisma, db, side, account, candidates, policyGate, openItems, warnings, sessions, line, notices,
    newAccount, newSession, newRepo, newProject, newCandidateService, submitted, planned, stepDone, judged, verdict, pass, approve,
    childOf, land, targetMoved, opensPullRequest, start, rowOf, holdOf,
  };
}
