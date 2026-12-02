import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import {
  CoordinatorDeliveryService,
  type CoordinatorDeliveryOutcome,
} from './coordinator-delivery.service';
import { projectMergedIntoUpstreamFact, type WakeFact } from './coordinator-wake';
import type { WakeAuthorization, WakeAuthorizer } from './coordinator-wake.service';

export const PROJECT_MERGED_WAKE_PROJECT_GONE = 'PROJECT_GONE';
export const PROJECT_MERGED_WAKE_COORDINATOR_DISABLED = 'COORDINATOR_DISABLED';

/**
 * `PROJECT_MERGED_INTO_UPSTREAM`: tell the project's coordinator each time one of its promotions
 * reaches MERGED.
 *
 * Before this, a merge woke the coordinator only when it was the last missing input of
 * `PROJECT_ACCEPTANCE_LANDED`. A merge that left any criterion unlanded told nobody, and the
 * coordinator sat idle until a person asked (project 356pdN9lE8BrVO0QzL5lK, 2026-12-01). So every
 * merge is told, and what it means for the project is the coordinator's to read.
 *
 * Called after the commit that wrote the promotion's MERGED, through
 * `MergeReceiptService.deliverProjectFactsAfterCommit`, which every door ending a promotion job
 * already calls. Re-reading the row here keeps the fact derived from what committed: a promotion that
 * is not MERGED justifies nothing.
 */
@Injectable()
export class ProjectMergedProducer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly convergence: CoordinatorConvergenceService,
    private readonly deliveries: CoordinatorDeliveryService,
  ) {}

  async factFor(promotionId: string): Promise<WakeFact | null> {
    const promotion = await this.prisma.projectPromotion.findUnique({
      where: { id: promotionId },
      select: {
        id: true, projectId: true, state: true, upstreamRef: true, mergedSha: true,
        includedTaskIds: true, confirmedAutomatically: true,
      },
    });
    if (!promotion || promotion.state !== 'MERGED' || !promotion.mergedSha) return null;
    return projectMergedIntoUpstreamFact({
      projectId: promotion.projectId,
      promotionId: promotion.id,
      upstreamRef: promotion.upstreamRef,
      mergedSha: promotion.mergedSha,
      taskCount: promotion.includedTaskIds.length,
      automatic: promotion.confirmedAutomatically,
    });
  }

  async afterMerge(promotionId: string): Promise<CoordinatorDeliveryOutcome | null> {
    const fact = await this.factFor(promotionId);
    return fact ? this.deliveries.deliver(fact, this.authorize) : null;
  }

  readonly authorize: WakeAuthorizer = async (fact, claim): Promise<WakeAuthorization> => {
    const project = await this.prisma.project.findUnique({
      where: { id: fact.projectId },
      select: { coordinatorEnabled: true },
    });
    if (!project) return { allowed: false, refusalCode: PROJECT_MERGED_WAKE_PROJECT_GONE };
    if (!project.coordinatorEnabled) {
      return { allowed: false, refusalCode: PROJECT_MERGED_WAKE_COORDINATOR_DISABLED };
    }
    return this.convergence.authorizeWake(fact, claim);
  };
}
