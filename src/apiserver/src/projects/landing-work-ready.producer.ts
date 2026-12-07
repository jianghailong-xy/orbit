import { Injectable } from '@nestjs/common';
import { TaskStatus } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import {
  CoordinatorDeliveryService,
  type CoordinatorDeliveryOutcome,
} from './coordinator-delivery.service';
import {
  landingWorkReadyFact,
  type StagedLandingTask,
  type WakeFact,
} from './coordinator-wake';
import type { WakeAuthorization, WakeAuthorizer } from './coordinator-wake.service';
import { IN_FLIGHT_CANDIDATE_STATES, IN_FLIGHT_JOB_STATES } from './in-flight-job-states';
import {
  LANDED_RESULTS,
  LANDING_SERVING_WORK_SELECT,
  readLandingBranches,
  readLandingJobsByTask,
  taskHasNothingToLand,
  taskLanding,
} from './project-criterion-landing';

/** The project disappeared between the committed read and the wake's authorization. */
export const LANDING_WORK_READY_WAKE_PROJECT_GONE = 'PROJECT_GONE';

/** What one project's `LANDING_WORK_READY` delivery answered. */
export interface LandingWorkReadyDelivery {
  projectId: string;
  outcome: CoordinatorDeliveryOutcome['outcome'];
  refusalCode?: string;
}

/**
 * `LANDING_WORK_READY`: wake the standing Coordinator when staged code tasks have settled with
 * unlanded commits and no live `ProjectLandingCandidate` covers them (agent-first-landing.md §5.1).
 *
 * Without this producer, replacing v1 per-task `LAND_TASK` + `ProjectPromotion` with fast
 * check-free `STAGE_TASK` would silently deadlock projects because `coordinator-wake.ts` emits no
 * wake on individual `task DONE`.
 *
 * Deduplication is carried by `landingWorkReadyVersion(staged)` (sha256 over sorted `(taskId, sha)`
 * pairs): calling `afterCommit` again over the same staged set hits `CoordinatorWakeService`'s
 * partial unique index and returns `ALREADY_AWAKE`, while a newly staged task or commit moves the
 * digest and wakes the Coordinator once.
 *
 * Delivered straight to the standing coordinator conversation through `CoordinatorDeliveryService`,
 * never through `WakeDispositionService.spend`, for the same reason `ProjectMergedProducer` and
 * `ProjectSettledUnmergedProducer` do: this is a PROJECT-level coordination decision rather than a
 * per-criterion coverage question.
 */
@Injectable()
export class LandingWorkReadyProducer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly convergence: CoordinatorConvergenceService,
    private readonly deliveries: CoordinatorDeliveryService,
  ) {}

  /** Derive the `LANDING_WORK_READY` fact for one project, or null when nothing awaits landing. */
  async factFor(projectId: string): Promise<WakeFact | null> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, status: true },
    });
    if (!project || project.status === 'CANCELLED') return null;

    const [policy, codebase] = await Promise.all([
      this.prisma.projectLandingPolicy.findFirst({
        where: { projectId, confirmedAt: { not: null } },
        select: { id: true },
      }),
      this.prisma.projectCodebase.findFirst({
        where: { projectId, slot: 'primary' },
        select: { id: true, integrationRef: true, upstreamRef: true, deliveryMode: true },
      }),
    ]);
    if (!policy || !codebase || codebase.deliveryMode === 'AGENT_PUSH') return null;

    const staged = await this.uncoveredStagedTasks(projectId, codebase);
    return landingWorkReadyFact(projectId, staged);
  }

  /** Derive `LANDING_WORK_READY` facts for a set of projects, in project-id order. */
  async factsFor(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<WakeFact[]> {
    const ids = [...new Set(projectIds.filter((id): id is string => !!id))].sort();
    const facts: WakeFact[] = [];
    for (const projectId of ids) {
      const fact = await this.factFor(projectId);
      if (fact) facts.push(fact);
    }
    return facts;
  }

  /**
   * Derive and deliver `LANDING_WORK_READY` wakes after commit.
   * Safe to invoke after any `STAGE_TASK` settlement, work-session finish, or candidate landing.
   */
  async afterCommit(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<LandingWorkReadyDelivery[]> {
    const delivered: LandingWorkReadyDelivery[] = [];
    for (const fact of await this.factsFor(projectIds)) {
      const answer = await this.deliveries.deliver(fact, this.authorize);
      delivered.push({
        projectId: fact.projectId,
        outcome: answer.outcome,
        ...(answer.outcome === 'REFUSED' ? { refusalCode: answer.refusalCode } : {}),
      });
    }
    return delivered;
  }

  private async uncoveredStagedTasks(
    projectId: string,
    codebase: { integrationRef: string; upstreamRef: string },
  ): Promise<StagedLandingTask[]> {
    const branches = await readLandingBranches(this.prisma, projectId);
    const doneTasks = await this.prisma.task.findMany({
      where: { projectId, status: TaskStatus.DONE },
      select: {
        id: true,
        title: true,
        ...LANDING_SERVING_WORK_SELECT,
        mergeReceipts: {
          where: { result: { in: [...LANDED_RESULTS] } },
          select: {
            result: true,
            targetBranch: true,
            sourceSha: true,
            targetShaAfter: true,
            createdAt: true,
            detail: true,
            id: true,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (doneTasks.length === 0) return [];

    const taskIds = doneTasks.map((task) => task.id);
    const [jobs, landingJobFacts, liveCandidates] = await Promise.all([
      this.prisma.projectIntegrationJob.findMany({
        where: {
          taskId: { in: taskIds },
          kind: { in: ['STAGE_TASK', 'LAND_TASK'] },
        },
        select: {
          id: true,
          taskId: true,
          kind: true,
          state: true,
          targetRef: true,
          sourceRef: true,
          sourceSha: true,
          landedSha: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      readLandingJobsByTask(this.prisma, taskIds),
      this.prisma.projectLandingCandidate.findMany({
        where: {
          projectId,
          state: { in: [...IN_FLIGHT_CANDIDATE_STATES] },
        },
        select: {
          sourceTaskIds: true,
          sourceCommits: true,
        },
      }),
    ]);

    const coveredTaskIds = new Set<string>();
    const coveredShas = new Set<string>();
    for (const candidate of liveCandidates) {
      for (const id of candidate.sourceTaskIds) coveredTaskIds.add(id);
      if (Array.isArray(candidate.sourceCommits)) {
        for (const entry of candidate.sourceCommits) {
          if (!entry || typeof entry !== 'object') continue;
          const obj = entry as { taskId?: unknown; sha?: unknown };
          if (typeof obj.taskId === 'string' && obj.taskId) coveredTaskIds.add(obj.taskId);
          if (typeof obj.sha === 'string' && obj.sha) coveredShas.add(obj.sha.toLowerCase());
        }
      }
    }

    const jobsByTask = new Map<string, typeof jobs>();
    for (const job of jobs) {
      if (!job.taskId) continue;
      const list = jobsByTask.get(job.taskId) ?? [];
      list.push(job);
      jobsByTask.set(job.taskId, list);
    }

    const inFlightStates = new Set<string>(IN_FLIGHT_JOB_STATES);
    const staged: StagedLandingTask[] = [];
    for (const task of doneTasks) {
      const taskJobs = jobsByTask.get(task.id) ?? [];
      // Skip tasks whose staging/landing job is still in flight: wait until it settles.
      if (taskJobs.some((job) => inFlightStates.has(job.state))) continue;
      if (taskHasNothingToLand({ ...task, integrationJobs: landingJobFacts.get(task.id) ?? [] })) continue;
      if (taskLanding(task.mergeReceipts, branches) === 'ON_UPSTREAM') continue;
      if (coveredTaskIds.has(task.id)) continue;

      const stageJob = taskJobs.find(
        (job) => job.kind === 'STAGE_TASK' && (job.state === 'LANDED' || job.state === 'ALREADY_LANDED'),
      );
      let sha: string | null = null;
      let targetRef: string | undefined;

      if (stageJob) {
        // Ensure a reopened task's newer deliveredSha isn't shadowed by a stale pre-reopen STAGE_TASK.
        const deliveredSha = task.deliveredSha?.toLowerCase() ?? null;
        const jobMatchesDelivered = !deliveredSha
          || stageJob.sourceSha?.toLowerCase() === deliveredSha
          || stageJob.landedSha?.toLowerCase() === deliveredSha
          || stageJob.sourceSha === null;
        if (jobMatchesDelivered) {
          sha = stageJob.landedSha ?? stageJob.sourceSha ?? task.deliveredSha ?? null;
          targetRef = stageJob.targetRef;
        }
      }

      if (!sha && taskLanding(task.mergeReceipts, branches) === 'ON_INTEGRATION_LINE') {
        const onLine = task.mergeReceipts.find((receipt) => branches.integration.includes(receipt.targetBranch));
        if (onLine) {
          sha = onLine.targetShaAfter ?? onLine.sourceSha;
          targetRef = codebase.integrationRef;
        }
      }

      if (!sha) continue;
      if (coveredShas.has(sha.toLowerCase())) continue;
      if (task.deliveredSha && coveredShas.has(task.deliveredSha.toLowerCase())) continue;

      staged.push({
        taskId: task.id,
        title: task.title,
        sha,
        ...(targetRef ? { targetRef } : {}),
      });
    }
    return staged;
  }

  /**
   * Property-field authorizer so handing `this.authorize` to `CoordinatorDeliveryService.deliver`
   * preserves `this` (cheapest refusal first, `convergence.authorizeWake` last).
   */
  readonly authorize: WakeAuthorizer = async (fact, claim): Promise<WakeAuthorization> => {
    const project = await this.prisma.project.findUnique({
      where: { id: fact.projectId },
      select: { id: true },
    });
    if (!project) return { allowed: false, refusalCode: LANDING_WORK_READY_WAKE_PROJECT_GONE };
    return this.convergence.authorizeWake(fact, claim);
  };
}
