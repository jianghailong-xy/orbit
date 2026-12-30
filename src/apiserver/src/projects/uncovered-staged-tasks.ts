import { TaskStatus } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import type { StagedLandingTask } from './coordinator-wake';
import { IN_FLIGHT_CANDIDATE_STATES, IN_FLIGHT_JOB_STATES } from './in-flight-job-states';
import {
  LANDED_RESULTS,
  LANDING_SERVING_WORK_SELECT,
  LIVE_BINDING_WHERE,
  readLandingBranches,
  readLandingJobsByTask,
  taskHasNothingToLand,
  taskLanding,
} from './project-criterion-landing';

/** Prisma delegates needed to fold a project's uncovered staged tasks. */
export type UncoveredStagedTasksClient = Pick<
  PrismaService,
  'projectCodebase' | 'task' | 'projectIntegrationJob' | 'session'
> & Partial<Pick<PrismaService, 'projectLandingCandidate'>>;

/** Prisma delegates needed to check whether a sealed-policy project has uncovered staged work. */
export type SealedUncoveredStagedTasksClient = UncoveredStagedTasksClient
  & Partial<Pick<PrismaService, 'projectLandingPolicy'>>;

/**
 * Return every settled (`DONE`) task in `projectId` that has staged commits not yet landed on
 * upstream and not covered by any live `ProjectLandingCandidate`.
 *
 * Shared by `LandingWorkReadyProducer` (which wakes the Coordinator to submit a candidate) and
 * `readProjectFinish` (which classifies sealed-policy projects with uncovered staged work as
 * `LANDING_OWED` instead of `LOOKS_FINISHED`). One fold guarantees both doors agree on what counts
 * as staged-and-uncovered work.
 */
export async function uncoveredStagedTasks(
  prisma: UncoveredStagedTasksClient,
  projectId: string,
  codebase: { integrationRef: string; upstreamRef: string },
): Promise<StagedLandingTask[]> {
  const branches = await readLandingBranches(prisma, projectId);
  const doneTasks = await prisma.task.findMany({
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
    prisma.projectIntegrationJob.findMany({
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
    readLandingJobsByTask(prisma, taskIds),
    prisma.projectLandingCandidate
      ? prisma.projectLandingCandidate.findMany({
          where: {
            projectId,
            state: { in: [...IN_FLIGHT_CANDIDATE_STATES] },
          },
          select: {
            sourceTaskIds: true,
            sourceCommits: true,
          },
        })
      : Promise.resolve([]),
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
    const taskLandingJobs = landingJobFacts.get(task.id) ?? [];
    if (taskHasNothingToLand({ ...task, integrationJobs: taskLandingJobs })) continue;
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

    // A NOTHING_TO_LAND answer on a moved project branch writes an ALREADY_MERGED receipt onto the
    // integration line without any MERGED commits of its own (`madeNoCommits` in
    // `criterion-landing-reason.ts`). Do not treat that non-landable gap as staged commits owed a
    // landing candidate.
    const lineReportedNothingToLand = taskLandingJobs.some((job) => job.state === 'NOTHING_TO_LAND')
      && !task.mergeReceipts.some((receipt) => receipt.result === 'MERGED');
    if (!sha && !lineReportedNothingToLand && taskLanding(task.mergeReceipts, branches) === 'ON_INTEGRATION_LINE') {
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
 * For a project with a sealed `ProjectLandingPolicy` (`confirmedAt !== null`) and a primary
 * codebase whose `deliveryMode !== 'AGENT_PUSH'`, return its uncovered staged tasks; otherwise `[]`.
 */
export async function readSealedUncoveredStagedTasks(
  prisma: SealedUncoveredStagedTasksClient,
  projectId: string,
): Promise<StagedLandingTask[]> {
  if (!prisma.projectLandingPolicy) return [];
  const [policy, codebase] = await Promise.all([
    prisma.projectLandingPolicy.findFirst({
      where: { projectId, confirmedAt: { not: null } },
      select: { id: true },
    }),
    prisma.projectCodebase.findFirst({
      where: { projectId, ...LIVE_BINDING_WHERE },
      select: { id: true, integrationRef: true, upstreamRef: true, deliveryMode: true },
    }),
  ]);
  if (!policy || !codebase || codebase.deliveryMode === 'AGENT_PUSH') return [];
  return uncoveredStagedTasks(prisma, projectId, codebase);
}
