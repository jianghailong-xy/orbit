import { Prisma } from '@prisma/client';

/**
 * The states in which an integration job is in flight (contract §2.1 J3, §1.6; docs/design/protected-branch-landing.md
 * §4.2): queued, claimed by a runner, or waiting for GitHub on its pull request. A `PULL_REQUEST` job holds no runner,
 * no lease and no J1 slot, and it is still the task's one landing in flight: J3's index, `readInFlightJobs`, a
 * criterion's `IN_FLIGHT` and the landing view all count it.
 *
 * Every reader that asks whether a landing is still moving asks with this list. `in-flight-job-states.spec.ts` fails
 * on a reader that spells the states out again. A leaf module on purpose: the readers include modules that
 * `project-integration-job.ts` itself imports.
 */
export const IN_FLIGHT_JOB_STATES = ['QUEUED', 'RUNNING', 'PULL_REQUEST'] as const;
export type InFlightJobState = (typeof IN_FLIGHT_JOB_STATES)[number];

export function isInFlightJobState(state: string): state is InFlightJobState {
  return (IN_FLIGHT_JOB_STATES as readonly string[]).includes(state);
}

/** The same list for raw SQL: `j."state" IN ${IN_FLIGHT_JOB_STATES_SQL}`. Constants only, so nothing is bound. */
export const IN_FLIGHT_JOB_STATES_SQL = Prisma.raw(`(${IN_FLIGHT_JOB_STATES.map((state) => `'${state}'`).join(', ')})`);

/**
 * The states in which a job is a runner's work: queued for one, or held by one. Not the in-flight list: a job waiting
 * on its pull request is in flight and no runner's — the pull request door has it — so a reader asking "is there
 * anything for this runner to do" asks with this one.
 */
export const RUNNER_JOB_STATES = ['QUEUED', 'RUNNING'] as const;
export const RUNNER_JOB_STATES_SQL = Prisma.raw(`(${RUNNER_JOB_STATES.map((state) => `'${state}'`).join(', ')})`);

/**
 * The non-terminal states in which an Agent-First Landing `ProjectLandingCandidate` is live
 * (docs/design/agent-first-landing.md §7.2, §12 Phase 1), including `AWAITING_OWNER`.
 * Used by single-active-candidate enforcement, `GET /projects/:id/landings?state=active`,
 * and readers that ask whether a project has any unsettled landing candidate.
 */
export const LIVE_CANDIDATE_STATES = [
  'PREPARING',
  'PLANNING',
  'VERIFYING',
  'JUDGING',
  'AWAITING_OWNER',
  'QUEUED_TO_LAND',
  'LANDING',
  'PULL_REQUEST',
] as const;
export type LiveCandidateState = (typeof LIVE_CANDIDATE_STATES)[number];

export function isLiveCandidateState(state: string): state is LiveCandidateState {
  return (LIVE_CANDIDATE_STATES as readonly string[]).includes(state);
}

/** The same list for raw SQL: `plc."state" IN ${LIVE_CANDIDATE_STATES_SQL}`. */
export const LIVE_CANDIDATE_STATES_SQL = Prisma.raw(
  `(${LIVE_CANDIDATE_STATES.map((state) => `'${state}'`).join(', ')})`,
);

/**
 * The non-terminal candidate states in which work is actively moving (excludes `AWAITING_OWNER`).
 * `activeJobCount` / `integratingCount` / synthesized `inFlight` count ONLY these states so
 * `AWAITING_OWNER` never renders a false spinner.
 */
export const MOVING_CANDIDATE_STATES = [
  'PREPARING',
  'PLANNING',
  'VERIFYING',
  'JUDGING',
  'QUEUED_TO_LAND',
  'LANDING',
  'PULL_REQUEST',
] as const;
export type MovingCandidateState = (typeof MOVING_CANDIDATE_STATES)[number];

export function isMovingCandidateState(state: string): state is MovingCandidateState {
  return (MOVING_CANDIDATE_STATES as readonly string[]).includes(state);
}

/** The same list for raw SQL: `plc."state" IN ${MOVING_CANDIDATE_STATES_SQL}`. */
export const MOVING_CANDIDATE_STATES_SQL = Prisma.raw(
  `(${MOVING_CANDIDATE_STATES.map((state) => `'${state}'`).join(', ')})`,
);

/** Backwards-compatible aliases for `LIVE_CANDIDATE_STATES` (includes `AWAITING_OWNER`). */
export const IN_FLIGHT_CANDIDATE_STATES = LIVE_CANDIDATE_STATES;
export type InFlightCandidateState = LiveCandidateState;
export const isInFlightCandidateState = isLiveCandidateState;
export const IN_FLIGHT_CANDIDATE_STATES_SQL = LIVE_CANDIDATE_STATES_SQL;
