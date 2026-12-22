import { Prisma } from '@prisma/client';
import { filedBySession } from './owner-request-origin';
import {
  LANDING_POLICY_CHANGE_KIND,
  MAX_LANDING_POLICY_REASON,
  MAX_LANDING_POLICY_TEXT,
  type HardGuardrailSpec,
  type LandingAuthority,
  type LandingPolicyChangePayload,
} from '@orbit/shared';
import { enqueueResolutions } from './owner-request-endings';

/**
 * LANDING_POLICY_CHANGE (docs/design/agent-first-landing.md §9.3, §10.3, migration 2230):
 * pure helpers and pending-request settlement for coordinator landing-policy edit proposals.
 */

export function landingPolicyChangeText(
  filing: { policyText?: unknown; reason?: unknown },
): { policyText: string; reason: string } | { error: string } {
  const policyText = typeof filing.policyText === 'string' ? filing.policyText.trim() : '';
  const reason = typeof filing.reason === 'string' ? filing.reason.trim() : '';
  if (!policyText) return { error: 'policyText is required: provide the proposed landing policy text' };
  if (!reason) return { error: 'reason is required: explain why the landing policy should change' };
  if (policyText.length > MAX_LANDING_POLICY_TEXT) {
    return { error: `policyText is at most ${MAX_LANDING_POLICY_TEXT} characters` };
  }
  if (reason.length > MAX_LANDING_POLICY_REASON) {
    return { error: `reason is at most ${MAX_LANDING_POLICY_REASON} characters` };
  }
  return { policyText, reason };
}

export function newLandingPolicyChangePayload(input: {
  projectId: string;
  projectTitle?: string;
  basePolicyRevision: number;
  previousPolicyText: string;
  proposedPolicyText: string;
  proposedAuthority?: LandingAuthority;
  proposedHardGuardrails?: HardGuardrailSpec[];
  reason: string;
}): LandingPolicyChangePayload {
  return {
    projectId: input.projectId,
    ...(input.projectTitle ? { projectTitle: input.projectTitle } : {}),
    basePolicyRevision: input.basePolicyRevision,
    previousPolicyText: input.previousPolicyText,
    proposedPolicyText: input.proposedPolicyText,
    ...(input.proposedAuthority !== undefined ? { proposedAuthority: input.proposedAuthority } : {}),
    ...(input.proposedHardGuardrails !== undefined ? { proposedHardGuardrails: input.proposedHardGuardrails } : {}),
    reason: input.reason,
  };
}

export interface SettledLandingPolicyChange {
  id: string;
  askedBySessionId: string;
}

/**
 * Withdraws every PENDING LANDING_POLICY_CHANGE of a project in one statement (e.g. when the owner
 * updates the policy directly in Project Settings or deletes the project), queueing resolution turns.
 */
export async function settlePendingLandingPolicyChanges(
  tx: Prisma.TransactionClient,
  ownerId: string,
  projectId: string,
  data: Pick<Prisma.OwnerRequestUpdateManyMutationInput, 'resolvedByUserId' | 'resolvedClient' | 'resolutionNote'>,
  now: Date,
): Promise<SettledLandingPolicyChange[]> {
  const rows = await tx.ownerRequest.updateManyAndReturn({
    where: { ownerId, projectId, kind: LANDING_POLICY_CHANGE_KIND, state: 'PENDING' },
    data: { ...data, state: 'WITHDRAWN', resolvedAt: now },
    select: { id: true, askedBySessionId: true },
  });
  await enqueueResolutions(tx, rows.map((row) => row.id));
  return rows.filter(filedBySession);
}
