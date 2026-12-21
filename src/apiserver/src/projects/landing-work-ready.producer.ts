import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import {
  CoordinatorDeliveryService,
  type CoordinatorDeliveryOutcome,
} from './coordinator-delivery.service';
import {
  landingWorkReadyFact,
  type WakeFact,
} from './coordinator-wake';
import type { WakeAuthorization, WakeAuthorizer } from './coordinator-wake.service';
import { readSealedUncoveredStagedTasks } from './uncovered-staged-tasks';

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

    const staged = await readSealedUncoveredStagedTasks(this.prisma, projectId);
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
