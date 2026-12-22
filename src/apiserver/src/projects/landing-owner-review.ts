import { Prisma } from '@prisma/client';

import type { OpenItemResolution } from './project-open-item';

/**
 * Coordinator-first handling of a Policy Gate `NEEDS_OWNER` verdict (owner ruling 2026-12-12).
 *
 * A `NEEDS_OWNER` candidate is `AWAITING_OWNER` either way — the state machine, its indexes and the
 * clients are unchanged. What moves is WHO holds it (`owner_review_holder`, migration 2287):
 *
 *   * `COORDINATOR` — the gate recorded `OWNER_JUDGMENT` and the plan did not ask for owner review.
 *     One coordinator exception item is opened (`INTEGRATION_CHECK_FAILED`, failure code
 *     `NEEDS_OWNER`; `openCandidateNeedsOwnerItemInTx` in `landing-fix-handoff.ts`) and no owner
 *     approval card is drawn. The coordinator either resolves the blocker
 *     itself — a corrected candidate, a policy change — or asks the owner one question bound to this
 *     exact candidate (`LandingApprovalBinding`), whose approve option lands it only while the
 *     candidate's tree and the policy revision are still the ones it was asked about.
 *   * `OWNER` (or NULL, every candidate before 2287) — the owner's approval card, as before. Where a
 *     `PROMPT_INJECTION` verdict, a verdict that named no reason, a plan with `requiresOwnerReview`,
 *     or a project with no coordinator puts it from the start; and where a COORDINATOR hold ends up
 *     when the coordinator neither asked nor acted within `exceptionEscalationSeconds`, or closed or
 *     handed over its item (`surfaceOwnerReviewsDue`).
 *
 * Approve and decline stay the owner's alone: nothing here gives a coordinator session either door.
 */

export const OWNER_REVIEW_HOLDERS = ['COORDINATOR', 'OWNER'] as const;
export type OwnerReviewHolder = (typeof OWNER_REVIEW_HOLDERS)[number];

/** The failure code a coordinator's NEEDS_OWNER item carries (`CandidateFailureOpenItemPayload.failureCode`). */
export const NEEDS_OWNER_FAILURE_CODE = 'NEEDS_OWNER';

/** The one OPEN coordinator item per candidate's NEEDS_OWNER verdict. */
export function needsOwnerItemDedupeKey(candidateId: string): string {
  return `IE:candidate:${candidateId}:${NEEDS_OWNER_FAILURE_CODE}`;
}

/** The holder an owner surface reads: NULL is the owner's, as every candidate before 2287 was. */
export function ownerReviewHolderOf(raw: string | null | undefined): OwnerReviewHolder {
  return raw === 'COORDINATOR' ? 'COORDINATOR' : 'OWNER';
}

/**
 * Prisma filter: AWAITING_OWNER candidates waiting on the OWNER's decision (not held by the
 * coordinator and not already approved, by the owner or by a PASS that needs no owner press, and
 * queued behind another landing on the serial line).
 * Spelled with an OR because `{ not: 'COORDINATOR' }` would drop the NULL rows.
 */
export const OWNER_HELD_CANDIDATE_WHERE = {
  OR: [{ ownerReviewHolder: null }, { ownerReviewHolder: { not: 'COORDINATOR' } }],
  ownerApprovalQueuedAt: null,
} satisfies Prisma.ProjectLandingCandidateWhereInput;

/** The same filter for raw SQL over a candidate aliased `plc`. */
export const OWNER_HELD_CANDIDATE_SQL = Prisma.raw(
  `(plc."owner_review_holder" IS DISTINCT FROM 'COORDINATOR' AND plc."owner_approval_queued_at" IS NULL)`,
);

/** What queued a candidate behind its serial line (`approval_queued_by`, 2354), other than the owner's press. */
const QUEUED_BY_PASS = ['AUTOMATIC', 'INHERITED_OWNER_APPROVAL'];

/**
 * Is this candidate a Policy Gate PASS that needed no owner press, waiting for its serial line (J1)? It is
 * stored AWAITING_OWNER, since only one candidate per line may be LANDING, but the owner neither approved it
 * nor is asked to: every reader shows it as LANDING (`shownCandidateState`).
 */
export function isQueuedPass(c: {
  state: string;
  ownerApprovalQueuedAt?: Date | null;
  approvalQueuedBy?: string | null;
}): boolean {
  return c.state === 'AWAITING_OWNER' && !!c.ownerApprovalQueuedAt && QUEUED_BY_PASS.includes(c.approvalQueuedBy ?? '');
}

/** The state a person or an agent is shown: the stored one, except that a queued PASS is LANDING. */
export function shownCandidateState(c: Parameters<typeof isQueuedPass>[0]): string {
  return isQueuedPass(c) ? 'LANDING' : c.state;
}

/** `shownCandidateState` for raw SQL over a candidate aliased `plc`. */
export const SHOWN_CANDIDATE_STATE_SQL = Prisma.raw(
  `(CASE WHEN plc."state" = 'AWAITING_OWNER' AND plc."owner_approval_queued_at" IS NOT NULL
          AND plc."approval_queued_by" IN (${QUEUED_BY_PASS.map((by) => `'${by}'`).join(', ')})
         THEN 'LANDING' ELSE plc."state" END)`,
);

/** `shownCandidateState(c) === state` as a Prisma filter. */
export function shownCandidateStateWhere(state: string): Prisma.ProjectLandingCandidateWhereInput {
  const queuedPass = { state: 'AWAITING_OWNER', ownerApprovalQueuedAt: { not: null }, approvalQueuedBy: { in: QUEUED_BY_PASS } };
  if (state === 'LANDING') return { OR: [{ state }, queuedPass] };
  if (state === 'AWAITING_OWNER') {
    // Spelled out because NOT over a nullable column drops its NULL rows.
    return { state, OR: [{ ownerApprovalQueuedAt: null }, { approvalQueuedBy: null }, { approvalQueuedBy: 'OWNER' }] };
  }
  return { state };
}

/**
 * Close a candidate's OPEN NEEDS_OWNER coordinator item, with what ended it. A no-op when there is none.
 * Returns how many it closed (0 or 1).
 */
export async function settleOwnerReviewItemsInTx(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    candidateId: string;
    resolution: Extract<OpenItemResolution, 'APPROVED' | 'DECLINED' | 'PROMOTION_MOVED_ON' | 'HANDLED'>;
    resolvedBy: 'USER' | 'PLATFORM';
    resolvedByUserId?: string | null;
    note: string;
    now: Date;
  },
): Promise<number> {
  const closed = await tx.projectOpenItem.updateMany({
    where: {
      projectId: input.projectId,
      dedupeKey: needsOwnerItemDedupeKey(input.candidateId),
      state: 'OPEN',
    },
    data: {
      state: 'RESOLVED',
      resolution: input.resolution,
      resolvedBy: input.resolvedBy,
      resolvedByUserId: input.resolvedByUserId ?? null,
      resolvedAt: input.now,
      resolutionNote: input.note,
    },
  });
  return closed.count;
}

/** The resolution a candidate's NEEDS_OWNER item closes with once the candidate reached `state`. */
export function ownerReviewResolutionFor(state: string): 'APPROVED' | 'DECLINED' | 'PROMOTION_MOVED_ON' {
  if (state === 'DECLINED') return 'DECLINED';
  if (state === 'LANDING' || state === 'PULL_REQUEST' || state === 'LANDED') return 'APPROVED';
  return 'PROMOTION_MOVED_ON';
}

/**
 * What an owner question filed with `ask_owner` carries when it is about one NEEDS_OWNER candidate:
 * the candidate, and the `{ candidateTreeSha, policyRevision }` compare-and-swap `/approve` takes,
 * captured by the SERVER from the candidate as it stood when the question was asked — never from the
 * coordinator. `approveOption` is the index of the option that approves it. The owner picking that
 * option is the owner's approval of exactly this tree under exactly this policy revision; if either has
 * moved, the answer lands nothing.
 */
export interface LandingApprovalBinding {
  candidateId: string;
  candidateTreeSha: string;
  policyRevision: number;
  approveOption: number;
}

export function landingApprovalBindingOf(payload: unknown): LandingApprovalBinding | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = (payload as { landingApproval?: unknown }).landingApproval;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const b = raw as Record<string, unknown>;
  if (typeof b.candidateId !== 'string' || typeof b.candidateTreeSha !== 'string') return null;
  if (typeof b.policyRevision !== 'number' || typeof b.approveOption !== 'number') return null;
  return {
    candidateId: b.candidateId,
    candidateTreeSha: b.candidateTreeSha,
    policyRevision: b.policyRevision,
    approveOption: b.approveOption,
  };
}

/**
 * The words that open the approve option of a question bound to a candidate, written by the SERVER
 * into the stored question so every client that draws the card shows them with no change of its own.
 * The coordinator writes every label and picks which option approves; without this, a mislabelled
 * approve option would merge code on a press the owner did not read as an approval. The coordinator
 * cannot remove it, and no other option of a bound question may carry it (`LANDING_APPROVE_MARKER_PHRASE`).
 */
export function landingApproveMarker(candidateTreeSha: string, upstreamRef: string): string {
  const branch = upstreamRef.replace(/^refs\/heads\//, '');
  return `Merges tree ${candidateTreeSha.slice(0, 7)} into ${branch} now.`;
}

/** The phrase that makes an option read as the merging one, matched without regard to case. */
export const LANDING_APPROVE_MARKER_PHRASE = 'merges tree';

/** Whether an option's own words claim to be the merging one. */
export function optionCarriesApproveMarker(option: { label: string; description?: string }): boolean {
  return `${option.label}\n${option.description ?? ''}`.toLowerCase().includes(LANDING_APPROVE_MARKER_PHRASE);
}

/**
 * The question with the server's marker opening the approve option's description; whatever the
 * coordinator wrote there follows it. The caller has already refused a question whose other options
 * carry the phrase, so the marker names exactly one option.
 */
export function withLandingApproveMarker<Q extends { options: Array<{ label: string; description?: string }> }>(
  question: Q,
  approveOption: number,
  marker: string,
): Q {
  return {
    ...question,
    options: question.options.map((option, index) => index !== approveOption ? option : {
      ...option,
      description: option.description ? `${marker} ${option.description}` : marker,
    }),
  };
}

/** What the owner's bound answer did to the candidate (`ProjectOpenItemService.answerOpenItem`). */
export type LandingApprovalOutcome =
  | { outcome: 'LANDING'; candidateId: string; landJobId: string }
  /** Approved while another landing held the serial line (J1): it lands when the line frees (§3.6). */
  | { outcome: 'QUEUED'; candidateId: string }
  | { outcome: 'NOT_APPROVED'; candidateId: string }
  | { outcome: 'STALE'; candidateId: string; code: string };

/** The door the owner's bound answer approves through: `LandingCandidateService.approveCandidate`. */
export type LandingApprovalDoor = (input: {
  ownerId: string;
  /** The person who answered. */
  actorId?: string;
  projectId: string;
  binding: LandingApprovalBinding;
}) => Promise<LandingApprovalOutcome>;
