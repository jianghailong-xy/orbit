/**
 * Hold main (docs/landing-hold-design.md): one landing keeps its target branch to itself while it is checked. The names
 * clients and tools read are listed in docs/design/parallel-landing-queue.md §3.12.6. Times are ISO 8601.
 */

/** `REQUESTED` blocks nobody. `DRAINING` and `FREE` have ended; `CLOSED` was a request that never held. */
export type LandingHoldState = 'REQUESTED' | 'TAKING' | 'HELD' | 'DRAINING' | 'FREE' | 'CLOSED';
export type LandingHoldOutcome = 'LANDED' | 'FAILED' | 'CANCELLED' | 'EXPIRED' | 'RELEASED' | 'PULL_REQUEST';
export type LandingHoldReason = 'CONFLICT' | 'OWNER_NO_ANSWER' | 'SWITCHED_OFF' | 'DECLINED' | 'OUTDATED';

/** The landing a hold is for. PRIVATE work of another member has no title and names nothing: clients write "Another member's work". */
export interface LandingHoldSubject {
  projectId: string | null;
  candidateId: string | null;
  title: string | null;
  private: boolean;
}

/** The request card's figures. The server works them out; no agent sends any of them. */
export interface LandingHoldRequestDto {
  /** Checks of this landing that had to start over because the branch moved. */
  movesDuringChecks: number;
  /** About how long one check takes; null when none was ever measured. */
  checkMinutes: number | null;
  /** How often Orbit moved the branch in the 24 hours before the request. */
  movesLast24Hours: number;
  /** The proposed limit, and the longest one. */
  defaultLimitMinutes: number;
  maxLimitMinutes: number;
  /** When a hold approved now would end at the proposed limit. */
  proposedUntil: string;
  /** The landing that already holds the branch. While it is set the request cannot be approved: say the branch is held. */
  takenBy: LandingHoldSubject | null;
}

/** What this reader may do with a hold now. */
export interface LandingHoldActions {
  approve: boolean;
  decline: boolean;
  extend: boolean;
  release: boolean;
}

export interface LandingHoldDto {
  id: string;
  state: LandingHoldState;
  outcome: LandingHoldOutcome | null;
  reason: LandingHoldReason | null;
  /** `main`, without `refs/heads/`. */
  branch: string;
  heldFor: LandingHoldSubject;
  requestedAt: string;
  approvedAt: string | null;
  heldAt: string | null;
  /** The end time; null before HELD and once it has ended. An extension moves it. */
  heldUntil: string | null;
  endedAt: string | null;
  freedAt: string | null;
  /** Session merges and landings that wait in line for the branch, its own landing not counted; 0 once it is free. */
  waitingCount: number;
  /** Only while REQUESTED. */
  request: LandingHoldRequestDto | null;
  actions: LandingHoldActions;
}

/** Body of `POST /projects/:id/landings/:candidateId/hold` and `POST /landing-holds/:id/approve`. */
export interface TakeLandingHoldBody {
  /** 1 to 180. The proposed limit when absent. */
  limitMinutes?: number;
}

/** Body of `POST /landing-holds/:id/extend`. */
export interface ExtendLandingHoldBody {
  /** 1 to 180; 30 when absent. */
  minutes?: number;
}

/** `GET /landing-holds`: newest first. */
export interface LandingHoldsResponse {
  holds: LandingHoldDto[];
}
