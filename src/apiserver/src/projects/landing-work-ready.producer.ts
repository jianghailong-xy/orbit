import { Injectable } from '@nestjs/common';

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
import { readSealedUncoveredStagedTasks } from './uncovered-staged-tasks';

/** The project disappeared between the committed read and the wake's authorization. */
export const LANDING_WORK_READY_WAKE_PROJECT_GONE = 'PROJECT_GONE';

/**
 * Terminal non-landed candidate states that open a new `LANDING_WORK_READY` episode when they leave
 * staged tasks uncovered. `DECLINED` is deliberately excluded: `declineCandidate` emits its own
 * dedicated `LANDING_CANDIDATE_DECLINED` wake (carrying `DO_NOT_LAND` / `NEEDS_CHANGES`) and must
 * keep `LANDING_WORK_READY` deduplicated so an owner's `DO_NOT_LAND` is never overridden.
 */
const UNCOVERING_TERMINAL_CANDIDATE_STATES = [
  'CANCELLED',
  'SUPERSEDED',
  'FAILED',
  'CONFLICT',
] as const;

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
 * Deduplication is carried by `landingWorkReadyVersion(staged, episode)` (sha256 over sorted
 * `(taskId, sha)` pairs plus the project's `reopenedAt` timestamp and newest uncovering terminal
 * candidate ID when present): calling `afterCommit` again within the same episode hits
 * `CoordinatorWakeService`'s partial unique index and returns `ALREADY_AWAKE`, while a newly staged
 * task/commit, a project reopen, or a cancelled/superseded candidate with no replacement moves the
 * digest and wakes the Coordinator once for that episode.
 *
 * Delivered straight to the standing coordinator conversation through `CoordinatorDeliveryService.queue`,
 * never through `WakeDispositionService.spend`, so an already-busy or newly-notified coordinator
 * (for example, right after `tellCoordinatorProjectReopened`) queues this turn instead of refusing it.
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
      select: { id: true, status: true, reopenedAt: true },
    });
    if (!project || project.status !== 'OPEN') return null;

    const staged = await readSealedUncoveredStagedTasks(this.prisma, projectId);
    if (staged.length === 0) return null;

    const latestUncoveringCandidateId = await this.latestUncoveringCandidateId(projectId, staged);
    return landingWorkReadyFact(projectId, staged, {
      reopenedAt: project.reopenedAt,
      latestUncoveringCandidateId,
    });
  }

  /**
   * Newest terminal non-landed (and non-declined) candidate that covered any of `staged`, or null
   * when none exists. Matches by `sourceTaskIds` or `sourceCommits` (`taskId` or `sha`), mirroring
   * `uncoveredStagedTasks`.
   */
  private async latestUncoveringCandidateId(
    projectId: string,
    staged: readonly StagedLandingTask[],
  ): Promise<string | null> {
    if (!this.prisma.projectLandingCandidate) return null;
    const stagedTaskIds = new Set(staged.map((task) => task.taskId));
    const stagedShas = new Set(staged.map((task) => task.sha.toLowerCase()));
    const candidates = await this.prisma.projectLandingCandidate.findMany({
      where: {
        projectId,
        state: { in: [...UNCOVERING_TERMINAL_CANDIDATE_STATES] },
      },
      select: {
        id: true,
        sourceTaskIds: true,
        sourceCommits: true,
      },
      orderBy: [{ settledAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    });
    for (const candidate of candidates) {
      if (candidate.sourceTaskIds.some((id) => stagedTaskIds.has(id))) return candidate.id;
      if (Array.isArray(candidate.sourceCommits)) {
        for (const entry of candidate.sourceCommits) {
          if (!entry || typeof entry !== 'object') continue;
          const obj = entry as { taskId?: unknown; sha?: unknown };
          if (typeof obj.taskId === 'string' && stagedTaskIds.has(obj.taskId)) return candidate.id;
          if (typeof obj.sha === 'string' && stagedShas.has(obj.sha.toLowerCase())) {
            return candidate.id;
          }
        }
      }
    }
    return null;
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
   * Safe to invoke after any `STAGE_TASK` settlement, work-session finish, candidate landing,
   * project reopen, or candidate cancellation/supersession.
   */
  async afterCommit(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<LandingWorkReadyDelivery[]> {
    const delivered: LandingWorkReadyDelivery[] = [];
    for (const fact of await this.factsFor(projectIds)) {
      const answer = await this.deliveries.queue(fact, this.authorize);
      delivered.push({
        projectId: fact.projectId,
        outcome: answer.outcome,
        ...(answer.outcome === 'REFUSED' ? { refusalCode: answer.refusalCode } : {}),
      });
    }
    return delivered;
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
