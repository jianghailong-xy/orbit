import { Injectable, Logger, Optional } from '@nestjs/common';
import { PushAsMeService } from '../github/push-as-me.service';
import { PrismaService } from '../prisma/prisma.service';
import { LandingCandidateService } from '../projects/landing-candidate.service';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { ProjectPromotionService } from '../projects/project-promotion.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { deliverIntegrationAftermath } from './integration-aftermath';
import type { IntegrationJobRelay } from './integration-job-relay';

/**
 * What follows an abandoned job once its end is committed (J-T10), for both doors that abandon one: the owner's and the
 * coordinator's. A runner that died after its push boundary may have died holding the owner's GitHub token, so that is
 * retired first; then the same consequences every other result has, a candidate's among them.
 */
@Injectable()
export class IntegrationAbandonAftermath {
  private readonly logger = new Logger(IntegrationAbandonAftermath.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly openItems: ProjectOpenItemService,
    private readonly pushAsMe: PushAsMeService,
    private readonly promotions: ProjectPromotionService,
    private readonly mergeReceipts: MergeReceiptService,
    private readonly landingCandidates: LandingCandidateService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  async deliver(applied: Awaited<ReturnType<IntegrationJobRelay['abandon']>>): Promise<void> {
    await this.pushAsMe.afterJobResult(applied.abandoned.jobId);
    await deliverIntegrationAftermath({
      prisma: this.prisma,
      logger: this.logger,
      promotions: this.promotions,
      mergeReceipts: this.mergeReceipts,
      openItems: this.openItems,
      push: this.push,
      landingCandidates: this.landingCandidates,
      realtime: this.realtime,
    }, applied.after, applied.abandoned.openItemId);
  }
}
