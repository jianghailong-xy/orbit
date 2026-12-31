import { Injectable } from '@nestjs/common';
import type { LandingDeclineReasonKind } from '@orbit/shared';

import { PrismaService } from '../prisma/prisma.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import {
  CoordinatorDeliveryService,
  type CoordinatorDeliveryOutcome,
} from './coordinator-delivery.service';
import { landingCandidateDeclinedFact, landingHoldSuggestedFact, type WakeFact } from './coordinator-wake';
import type { WakeAuthorization, WakeAuthorizer } from './coordinator-wake.service';
import { holdSuggestionFor } from './landing-hold';

/** The project disappeared between the committed decline and the wake's authorization. */
export const LANDING_CANDIDATE_WAKE_PROJECT_GONE = 'PROJECT_GONE';

/**
 * Longest decline reason carried in a wake. The owner's words are quoted verbatim up to here; the
 * policy gate's own summary is capped at the same length (`MAX_VERDICT_SUMMARY`).
 */
export const MAX_DECLINE_REASON_CHARS = 4_000;

/** The owner's typed decline reason as the wake carries it: trimmed, null when empty, capped. */
export function declineReasonForWake(reason: unknown): string | null {
  if (typeof reason !== 'string') return null;
  const trimmed = reason.trim();
  if (trimmed === '') return null;
  return trimmed.length > MAX_DECLINE_REASON_CHARS
    ? `${trimmed.slice(0, MAX_DECLINE_REASON_CHARS)}… (cut at ${MAX_DECLINE_REASON_CHARS} characters)`
    : trimmed;
}

/**
 * What the owner's decline means for the work, as the wake carries it. Only the explicit
 * `DO_NOT_LAND` stops the coordinator; everything else — no kind, the web card's "Not now", an
 * unknown value — reads as `NEEDS_CHANGES`. The reason's free text is never read for intent.
 */
export function declineReasonKindForWake(kind: unknown): LandingDeclineReasonKind {
  return kind === 'DO_NOT_LAND' ? 'DO_NOT_LAND' : 'NEEDS_CHANGES';
}

/**
 * `LANDING_CANDIDATE_DECLINED`: tell the project's standing coordinator that the account owner
 * declined one of its landing candidates.
 *
 * Before this, a decline only cleaned the candidate's holding ref. `DECLINED` is terminal, and
 * `LANDING_WORK_READY` cannot re-fire for the work it carried: its key is a digest of the staged
 * `(taskId, sha)` pairs, which a decline does not change, so the coordinator that already heard
 * about that set answers `ALREADY_AWAKE`. Nobody was told, and the project stood still
 * (Wikova native SwiftUI, 2026-12-12).
 *
 * Called after the decline's commit. The fact is re-read from the committed row, so a candidate that
 * is not `DECLINED` justifies nothing, and it is keyed on the candidate, so a second decline press
 * or a redelivery is one wake.
 *
 * Delivered through `CoordinatorDeliveryService.queue`, not `deliver`: a decline often reaches a
 * coordinator that is busy or has unread messages, which `deliver` refuses, and nothing re-derives
 * this fact afterwards. `queue` writes it as the conversation's next turn instead.
 */
@Injectable()
export class LandingCandidateCoordinatorProducer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly convergence: CoordinatorConvergenceService,
    private readonly deliveries: CoordinatorDeliveryService,
  ) {}

  async declinedFactFor(
    candidateId: string,
    declineReason: unknown,
    declineReasonKind?: unknown,
  ): Promise<WakeFact | null> {
    const candidate = await this.prisma.projectLandingCandidate.findUnique({
      where: { id: candidateId },
      select: {
        id: true,
        projectId: true,
        state: true,
        upstreamRef: true,
        gateVerdict: true,
        gateSummary: true,
        sourceTaskIds: true,
      },
    });
    if (!candidate || candidate.state !== 'DECLINED') return null;
    return landingCandidateDeclinedFact({
      projectId: candidate.projectId,
      candidateId: candidate.id,
      upstreamRef: candidate.upstreamRef,
      gateVerdict: candidate.gateVerdict,
      gateSummary: candidate.gateSummary,
      taskCount: candidate.sourceTaskIds.length,
      declineReason: declineReasonForWake(declineReason),
      declineReasonKind: declineReasonKindForWake(declineReasonKind),
    });
  }

  async afterDeclined(
    candidateId: string,
    declineReason: unknown,
    declineReasonKind?: unknown,
  ): Promise<CoordinatorDeliveryOutcome | null> {
    const fact = await this.declinedFactFor(candidateId, declineReason, declineReasonKind);
    return fact ? this.deliveries.queue(fact, this.authorize) : null;
  }

  /**
   * `LANDING_HOLD_SUGGESTED`: a landing's checks started over because its branch moved, for the second time or later. Its
   * coordinator is told once that it may ask for a hold; nothing asks for it (docs/landing-hold-design.md R2).
   */
  async afterStartedOver(candidateId: string): Promise<CoordinatorDeliveryOutcome | null> {
    const suggestion = await holdSuggestionFor(this.prisma, candidateId);
    return suggestion ? this.deliveries.queue(landingHoldSuggestedFact(suggestion), this.authorize) : null;
  }

  readonly authorize: WakeAuthorizer = async (fact, claim): Promise<WakeAuthorization> => {
    const project = await this.prisma.project.findUnique({
      where: { id: fact.projectId },
      select: { id: true },
    });
    if (!project) return { allowed: false, refusalCode: LANDING_CANDIDATE_WAKE_PROJECT_GONE };
    return this.convergence.authorizeWake(fact, claim);
  };
}
