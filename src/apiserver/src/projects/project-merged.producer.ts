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

  /**
   * `PROJECT_MERGED_INTO_UPSTREAM` for an Agent-First Landing `ProjectLandingCandidate` that
   * settled as `LANDED` (agent-first-landing.md §7.1, rev 47). Re-reads the committed candidate
   * row so a candidate that is not `LANDED` justifies nothing.
   */
  async factForCandidate(candidateId: string): Promise<WakeFact | null> {
    const candidate = await this.prisma.projectLandingCandidate.findUnique({
      where: { id: candidateId },
      select: {
        id: true,
        projectId: true,
        state: true,
        upstreamRef: true,
        landedSha: true,
        sourceTaskIds: true,
        landingId: true,
      },
    });
    if (!candidate || candidate.state !== 'LANDED' || !candidate.landedSha) return null;
    const landJob = await this.prisma.projectIntegrationJob.findFirst({
      where: { landingId: candidate.landingId, kind: 'LAND_CANDIDATE' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { confirmedAutomatically: true },
    });
    return projectMergedIntoUpstreamFact({
      projectId: candidate.projectId,
      promotionId: candidate.id,
      upstreamRef: candidate.upstreamRef,
      mergedSha: candidate.landedSha,
      taskCount: candidate.sourceTaskIds.length,
      automatic: landJob?.confirmedAutomatically === true,
    });
  }

  async afterCandidateLanded(candidateId: string): Promise<CoordinatorDeliveryOutcome | null> {
    const fact = await this.factForCandidate(candidateId);
    return fact ? this.deliveries.deliver(fact, this.authorize) : null;
  }

  readonly authorize: WakeAuthorizer = async (fact, claim): Promise<WakeAuthorization> => {
    const project = await this.prisma.project.findUnique({
      where: { id: fact.projectId },
      select: { id: true },
    });
    if (!project) return { allowed: false, refusalCode: PROJECT_MERGED_WAKE_PROJECT_GONE };
    return this.convergence.authorizeWake(fact, claim);
  };
}
