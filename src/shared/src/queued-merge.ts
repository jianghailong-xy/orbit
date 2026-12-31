/**
 * A session merge that waits for a held branch (docs/landing-hold-design.md R6, R7). The names clients and tools read are
 * listed in docs/design/parallel-landing-queue.md §3.12.6. Times are ISO 8601.
 */

/** The landing a branch is held for. PRIVATE work of another member has no title and names nothing: clients write "Another member's work". */
export interface MergeHeldFor {
  projectId: string | null;
  candidateId: string | null;
  title: string | null;
  private: boolean;
}

/** Why a merge was passed over when its turn came. It keeps its place and is tried again. */
export type QueuedMergeSkip = 'RUNNER_OFFLINE' | 'NOT_CLAIMED' | 'TURN_RUNNING' | 'BUSY';

/** On the session as `queuedMerge`. Null when none waits. */
export interface QueuedMergeDto {
  holdId: string;
  /** `main`, without `refs/heads/`; null while the runner has not said which branch the merge goes into. */
  branch: string | null;
  /** The hold's state: `TAKING` or `HELD`, then `DRAINING` while its line goes in, and `FREE` for one passed over in it. */
  holdState: string;
  heldFor: MergeHeldFor;
  /** The hold's end time; null once it has ended. */
  heldUntil: string | null;
  /** Its place in the line, from 1. */
  position: number;
  /** The commit it goes in with. */
  sourceSha: string | null;
  /** Commits made on the branch since, which are not included. */
  newerCommits: number;
  queuedAt: string;
  requestedBy: 'USER' | 'AGENT';
  /** Set when its turn came and it could not go. */
  skippedAt: string | null;
  skippedReason: QueuedMergeSkip | null;
  /** True for a checked recovery candidate: it has to be checked again if the branch moves before its turn. */
  mayNeedRecheck: boolean;
  actions: { cancel: boolean; includeNewer: boolean };
}

/** On the session as `mergeHold`, before anything is queued: a merge pressed now would wait. */
export interface SessionMergeHoldDto {
  holdId: string;
  branch: string | null;
  heldFor: MergeHeldFor;
  heldUntil: string | null;
}

/** What `POST /sessions/:id/merge` and `session_merge` answer at once for a merge that waits, whatever `waitSeconds` says. */
export interface QueuedBehindHoldAnswer {
  ok: true;
  outcome: 'QUEUED_BEHIND_HOLD';
  sessionId: string;
  holdId: string;
  branch: string | null;
  /** The landing's title; null when it is another member's private work. */
  heldFor: string | null;
  position: number;
  sourceSha: string | null;
  newerCommits: number;
  heldUntil: string | null;
  mayNeedRecheck?: true;
  next: string;
}
