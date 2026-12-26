import type { HardGuardrailSpec } from './dto';
import type { LandingAuthority } from './enums';

/**
 * Owner request kind LANDING_POLICY_CHANGE (docs/design/agent-first-landing.md §9.3, §10.3, migration 2230):
 * a project's coordinator proposes an edit to the sealed ProjectLandingPolicy. Never a generic Approval card
 * (which workspace standing grants on {CODEX, KIMI} could auto-allow); only the account owner, signed in
 * interactively without an acting session, may apply or decline it.
 */

export const LANDING_POLICY_CHANGE_KIND = 'LANDING_POLICY_CHANGE';

/** The MCP tool a coordinator calls to propose a policy edit (§10.3). */
export const LANDING_POLICY_PROPOSE_CHANGE_TOOL = 'landing_policy_propose_change';

/** Maximum character length for `policyText` and `reason` on landing policy writes/proposals. */
export const MAX_LANDING_POLICY_TEXT = 16_000;
export const MAX_LANDING_POLICY_REASON = 2_000;

/** Refusal code when any request carrying `X-Orbit-Session-Id` calls a HUMAN_ONLY landing policy door (§9.3). */
export const LANDING_POLICY_OWNER_CHANNEL_ONLY = 'LANDING_POLICY_OWNER_CHANNEL_ONLY';

/** Refusal code when a non-coordinator session attempts to file `landing_policy_propose_change`. */
export const LANDING_POLICY_PROPOSAL_COORDINATOR_ONLY = 'LANDING_POLICY_PROPOSAL_COORDINATOR_ONLY';

/** Refusal code when applying a LANDING_POLICY_CHANGE whose base revision moved since it was proposed. */
export const LANDING_POLICY_CHANGE_STALE = 'LANDING_POLICY_CHANGE_STALE';

/** Body of `POST /runner/projects/:id/landing-policy/propose-change` (`landing_policy_propose_change`). */
export interface LandingPolicyChangeFiling {
  policyText: string;
  reason: string;
  authority?: LandingAuthority;
  hardGuardrails?: HardGuardrailSpec[];
}

/** `owner_request.payload` of a LANDING_POLICY_CHANGE, written by the server when filed. */
export interface LandingPolicyChangePayload {
  projectId: string;
  /** Project title when proposed, for deriving localized display titles without mutating stored title. */
  projectTitle?: string;
  /** The project's policyRevision when the proposal was filed (0 if no sealed row existed yet). */
  basePolicyRevision: number;
  /** Policy text standing when the proposal was filed (empty string if none existed yet). */
  previousPolicyText: string;
  /** Proposed replacement policy text. */
  proposedPolicyText: string;
  /** Proposed authority override, if any. */
  proposedAuthority?: LandingAuthority;
  /** Proposed hardGuardrails override, if any. */
  proposedHardGuardrails?: HardGuardrailSpec[];
  /** Coordinator's plain-English reason for proposing the edit. */
  reason: string;
}

/** What the filing door answers beyond the request itself. */
export interface LandingPolicyChangeFiled {
  alreadyOpen: boolean;
}

/** Notes a LANDING_POLICY_CHANGE ends with when superseded or withdrawn by another event. */
export const LANDING_POLICY_CHANGE_NOTES = {
  /** The owner edited the landing policy directly from Project Settings while the proposal waited. */
  editedDirectly: 'Updated directly in Project Settings',
  /** The project was deleted while the proposal waited. */
  projectDeleted: 'The project was deleted',
} as const;

/** The card's title, written by the server. */
export function landingPolicyChangeTitle(projectTitle: string): string {
  return `Update landing policy for “${projectTitle}”?`;
}
