/**
 * Hold main (docs/landing-hold-design.md): one landing keeps its target branch to itself while it is checked. The names
 * clients and tools read are listed in docs/design/parallel-landing-queue.md §3.12.6. Times are ISO 8601.
 */

import type { QueuedMergeSkip } from './queued-merge';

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
  /** The landing whose hold the branch has not come free from. While it is set the request cannot be approved. */
  takenBy: LandingHoldSubject | null;
  /** What the request waits for while `takenBy` is set: that hold's end, or the merges that waited for it to go in. */
  waitsFor: 'HOLD' | 'QUEUED_MERGES' | null;
}

/** What this reader may do with a hold now. */
export interface LandingHoldActions {
  approve: boolean;
  decline: boolean;
  extend: boolean;
  release: boolean;
}

/** What Merge now may cost the landing that holds the branch. */
export interface LandingHoldMergeFirstCost {
  /** Always true: the branch moves under a landing that is being checked, and only a move that has nothing to do with it is carried. */
  checksMayStartAgain: true;
  /** About how long one round of its checks takes; null when none was ever measured. */
  checkMinutes: number | null;
  /** Whole minutes until the hold ends. */
  minutesLeft: number;
  /** Whether the time left is enough for one more round; null when no round was ever measured. */
  enoughForARound: boolean | null;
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
  /** What waits in line for the branch: session merges, landings, pull requests and `LAND_PROMOTION` jobs, its own landing not counted; 0 once it is free. */
  waitingCount: number;
  /** Only while REQUESTED. */
  request: LandingHoldRequestDto | null;
  /** Set while this reader may let a waiting item go in first (`POST /landing-holds/:id/merge-first`): what to say before they do. */
  mergeFirst: LandingHoldMergeFirstCost | null;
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

/** Body of `POST /landing-holds/:id/merge-first`: the queued session merge, by its session, or the checked landing, by its candidate. */
export interface MergeFirstBody {
  kind: 'SESSION_MERGE' | 'PROJECT_LANDING';
  id: string;
  /** 1 to 180: also adds this much time to the hold. Its end does not move when absent. */
  extendMinutes?: number;
}

export interface MergeFirstResponse {
  /** `STILL_WAITING`: it could not go now and keeps its place. `REFUSED`: a merge gate refused it, and it left the line. */
  outcome: 'GOING_IN' | 'MERGED' | 'STILL_WAITING' | 'REFUSED';
  /** Why it is still waiting. */
  reason: QueuedMergeSkip | null;
  /** The gate's own sentence. */
  message: string | null;
  /** The hold, which goes on. */
  hold: LandingHoldDto;
}

/** `GET /landing-holds`: newest first. */
export interface LandingHoldsResponse {
  holds: LandingHoldDto[];
}

export type LandingHoldLineKind = 'SESSION_MERGE' | 'PROJECT_LANDING' | 'PULL_REQUEST' | 'LAND_PROMOTION';
/** `READY` waits for its turn, `RUNNING` has it, `SKIPPED` had it and could not go. `CHECKING` is a landing that has not passed yet. */
export type LandingHoldLineState = 'READY' | 'CHECKING' | 'RUNNING' | 'SKIPPED';

export interface LandingHoldLineItem {
  kind: LandingHoldLineKind;
  /** The session, the candidate, the pull request or the job. Null for another member's private work. */
  id: string | null;
  /** The session's title, or that of the landing's one task or its project. */
  title: string | null;
  /** Another member's private work: nothing else says what it is, and clients write "Another member's work". */
  private: boolean;
  /** From 1. What is being checked is numbered after what waits. */
  position: number;
  state: LandingHoldLineState;
  /** The commit it goes in with. */
  sourceSha: string | null;
  /** Null while it is being checked. */
  queuedAt: string | null;
  /** When the check under way began; null for what is not being checked. */
  checkingSince: string | null;
  skippedReason: QueuedMergeSkip | null;
  /** Whether this reader may let it in first now. */
  actions: { mergeFirst: boolean };
}

/** `GET /landing-holds/:id`: the hold and its line. No items before it is approved or once the branch is free. */
export interface LandingHoldLineDto {
  hold: LandingHoldDto;
  items: LandingHoldLineItem[];
}
