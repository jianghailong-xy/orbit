/**
 * Unit L7: the attribution boundary, as the web app reads it.
 *
 * Types only, plus the two things a screen legitimately decides — how to LABEL a value the server
 * already computed, and how to sort a queue. Nothing here re-derives a fact: whether a PASS is
 * current, which code a crossing refuses with and what a reopen would cost are all decided by
 * `project-attribution-surface.ts` on the server, precisely so the web app, the CLI and anything
 * after them cannot answer them differently.
 *
 * §5 of the project's stated criteria is why the labels are here at all: a screen must not leave the
 * meaning of a state to colour or to prose. Every state below has a WORD, and the word comes from
 * a closed map keyed by a value the server sent — so a state nobody wrote a label for renders as
 * the raw code rather than as an empty chip that looks like "fine".
 */

import { t as englishT, type createTranslator, type PlainMessageKey, type OwnerCardTranslation } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

export type AttributionProjectStatus = 'OPEN' | 'DONE' | 'CANCELLED';

export interface AttributionProjectRef {
  projectId: string;
  /** The Base62 twin `PublicIdInterceptor` adds. Optional: an older server sends only the uuid. */
  projectPublicId?: string;
  title: string;
  status: AttributionProjectStatus;
}

export interface AttributionDiscovery {
  project: AttributionProjectRef | null;
  triggerEvent: string | null;
  task: { taskId: string; taskPublicId?: string; title: string } | null;
  session: { sessionId: string; sessionPublicId?: string; title: string | null } | null;
  recorded: boolean;
  absentReason: string | null;
  authority: 'EVIDENCE_ONLY';
}

export type CrossingState = 'PENDING' | 'APPROVED' | 'DENIED' | 'APPLIED';

export interface AttributionCrossing {
  handoffId: string;
  handoffPublicId?: string;
  kind: string;
  state: CrossingState;
  from: AttributionProjectRef | null;
  to: AttributionProjectRef | null;
  subjectTaskId: string | null;
  crossingKey: string;
  requestedAt: string;
  decidedAt: string | null;
  expiresAt: string | null;
  code: string | null;
  requiredAction: string | null;
}

export interface AttributionBlocker {
  blockerId: string;
  kind: string;
  owner: string;
  requiredAction: string;
  nextCheckAt: string;
  code: string | null;
}

export interface TaskAttribution {
  taskId: string;
  owning: AttributionProjectRef | null;
  owningAbsentReason: string | null;
  discovery: AttributionDiscovery;
  crossing: AttributionCrossing | null;
  crossingAbsentReason: string | null;
  blocker: AttributionBlocker | null;
  blockerAbsentReason: string | null;
}

/** One row of `GET /projects/:id/handoffs` — a declared crossing, from either end. */
export interface ProjectCrossingRow {
  id: string;
  publicId?: string;
  fromProjectId: string;
  fromProjectPublicId?: string;
  /** Null on a MOVE_TASK that takes the task out of its project, filed under none. */
  toProjectId: string | null;
  toProjectPublicId?: string | null;
  /** `coordinatorSessionId`: the source's live coordinator conversation, which draws a move out of
   *  every project (`toProjectId` null) as a decision card. Absent from an older server. */
  fromProject?: {
    title: string;
    status: AttributionProjectStatus;
    coordinatorSessionId?: string | null;
  } | null;
  /** `coordinatorSessionId`: the target's live coordinator conversation, which draws this row as a
   *  decision card. Null when it has none or it is in Trash; absent from an older server. */
  toProject?: {
    title: string;
    status: AttributionProjectStatus;
    coordinatorSessionId?: string | null;
  } | null;
  kind: string;
  subjectTaskId: string | null;
  subjectTaskPublicId?: string;
  /** The task a MOVE_TASK moves, or a DEPEND_ON_TASK waits on, as it reads now. Null for a filing
   *  and for a subject since deleted; absent from a server older than the move request. */
  subjectTask?: { id: string; publicId?: string; title: string } | null;
  /** MOVE_TASK: the target project's criterion the request names. `text` is null once that
   *  criterion has been deleted. Null when the request names none. `ordinal` is its 1-based
   *  position in the target project's criteria; null once deleted, absent from an older server. */
  requestedCriterion?: { key: string; text: string | null; ordinal?: number | null } | null;
  /** MOVE_TASK: the source project's criterion the task declares today, which the move takes back.
   *  Null when it declares none of the source project's. `ordinal` as above, in the source's list. */
  withdrawnCriterion?: { key: string; text: string; ordinal?: number | null } | null;
  crossingKey: string;
  state: CrossingState;
  title: string;
  reason: string | null;
  requestedAt: string;
  decidedAt: string | null;
  decidedByUserId?: string | null;
  expiresAt: string | null;
  /** `title` and `reason` in the owner's language (Settings › Translation), while PENDING; absent until
   *  translated, on every crossing translation is off for, and from an older server. */
  translation?: OwnerCardTranslation | null;
}

/**
 * The id a person can read and paste. Base62 when the server sent it, the raw uuid otherwise.
 *
 * The fallback is not cosmetic: a mixed-version deployment serves the uuid alone, and a card that
 * rendered nothing in that case would drop the very field AC1 requires be visible before submit.
 */
export function publicIdOf(row: { projectId: string; projectPublicId?: string }): string {
  return row.projectPublicId ?? row.projectId;
}

/** What a crossing's state is CALLED, as catalog keys. Closed map; anything unlisted renders as its own code. */
export const CROSSING_STATE_LABEL_KEY = {
  PENDING: 'projects.taskAttrWaitingAnswer',
  APPROVED: 'projects.taskAttrApproved',
  DENIED: 'projects.taskAttrRefused',
  APPLIED: 'projects.taskAttrApplied',
} as const satisfies Record<CrossingState, PlainMessageKey>;

/**
 * What each state means for the reader, in one clause. Beside the label rather than instead of it:
 * the label says what the row IS and this says what follows from it.
 */
export const CROSSING_STATE_MEANING_KEY = {
  PENDING: 'projects.taskAttrPendingMeaning',
  APPROVED: 'projects.taskAttrApprovedMeaning',
  DENIED: 'projects.taskAttrRefusedMeaning',
  APPLIED: 'projects.taskAttrAppliedMeaning',
} as const satisfies Record<CrossingState, PlainMessageKey>;

/** The same for a request to move a task that already exists (ProjectCrossingsCard MOVE_TASK_STATE_MEANING). */
export const MOVE_TASK_STATE_MEANING_KEY = {
  PENDING: 'projects.taskAttrMovePending',
  APPROVED: 'projects.taskAttrMoveApproved',
  DENIED: 'projects.taskAttrMoveRefused',
  APPLIED: 'projects.taskAttrMoveApplied',
} as const satisfies Record<CrossingState, PlainMessageKey>;

/** Why a fact is absent. A screen that printed nothing here would read as "there is none". */
export const ABSENT_REASON_KEY = {
  FILED_UNDER_NO_PROJECT: 'projects.taskAttrNoProject',
  NO_DISCOVERY_RECORDED: 'projects.taskAttrNoDiscovery',
  NO_CROSSING_DECLARED: 'projects.taskAttrNoCrossing',
  NOTHING_BLOCKING_ATTRIBUTION: 'projects.taskAttrNothingBlocking',
} as const satisfies Record<string, PlainMessageKey>;

const inEnglish = <K extends string>(keys: Readonly<Record<K, PlainMessageKey>>): Readonly<Record<K, string>> =>
  Object.fromEntries(Object.entries<PlainMessageKey>(keys).map(([code, key]) => [code, englishT(key)])) as Record<K, string>;

/** The maps above in English. */
export const CROSSING_STATE_LABEL = inEnglish(CROSSING_STATE_LABEL_KEY);
export const CROSSING_STATE_MEANING = inEnglish(CROSSING_STATE_MEANING_KEY);
export const ABSENT_REASON_LABEL: Readonly<Record<string, string>> = inEnglish(ABSENT_REASON_KEY);

/** The words for a code in the interface's language, falling back to the code itself. */
export function wordsFor(keys: Readonly<Record<string, PlainMessageKey>>, code: string, t: TranslateFn): string {
  const key = keys[code];
  return key ? t(key) : code;
}

/** The label for a code, falling back to the code itself — never to silence. */
export function labelFor(map: Readonly<Record<string, string>>, code: string | null): string {
  if (!code) return '';
  return map[code] ?? code;
}

/**
 * The crossings that are still questions, oldest first, then everything else newest first.
 *
 * Two orders in one list because they are read for two reasons: a PENDING row is work waiting on
 * the reader, and the one that has waited longest is the one holding up the most; an answered row
 * is history, and history reads newest first.
 */
export function orderCrossings(rows: readonly ProjectCrossingRow[]): ProjectCrossingRow[] {
  const pending = rows.filter((row) => row.state === 'PENDING');
  const answered = rows.filter((row) => row.state !== 'PENDING');
  pending.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  answered.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  return [...pending, ...answered];
}
