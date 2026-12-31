import {
  WATCH_ATTENTION_EXPIRED_ACTIONS,
  WATCH_LEAF_SINCE_VERSION,
  WATCH_LEAVES,
  WATCH_LIMITS,
  createdTasksCountLine,
  t as englishT,
  watchDeadLetterNeedsAttention,
  type CreateWatchRequest,
  type MessageKey,
  type SessionWatchedTask,
  type WatchAction,
  type WatchDeliveryView,
  type WatchLeaf,
  type WatchPredicate,
  type WatchRefusalCode,
  type WatchSessionTargetStatusView,
  type WatchState,
  type WatchTargetKind,
  type WatchTargetView,
  type WatchView,
  type createTranslator,
} from '@orbit/shared';
import { api } from '../api';
import { localizedAgo } from './cardAgo';
import { spanWords } from './timeWords';
import { routeId } from './idCodec';
import { SESSION_MARKS, sessionDisplayState, sessionMarkWord, sessionMarks, sessionRowIconTip, type SessionMarkTone } from './sessionDisplay';

/**
 * What the web draws a Watch from, and the words it draws it with.
 *
 * A Watch is the control plane waiting on a frozen set of sessions or tasks
 * (docs/watch-contract.md). Nothing runs while it waits, so none of this reads — or borrows the
 * words of — the Background processes tray: contract §9.2 keeps the two apart on screen as well as
 * in the data. Everything here is a pure reading of `GET /api/watches` rows, so the session/task
 * relations and the transcript say the same thing about one watch.
 *
 * The words are catalog keys, and a function that says something takes the caller's `t` last, English when omitted.
 */

export type { WatchView };

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** The two states a watch can still be paused, resumed, edited or stopped from. */
export const isLiveWatch = (w: Pick<WatchView, 'state'>): boolean =>
  w.state === 'ACTIVE' || w.state === 'PAUSED';

// The web asks for public ids, and `watchId`/`observerSessionId`/`targetResourceId` are in the
// shared PUBLIC_ID_FIELDS, so rows arrive base62. A UUID still gets normalized rather than silently
// failing to match — a pasted link or an older server spells it that way.
const normId = (id: string): string => (id.includes('-') ? (routeId(id) ?? id) : id);

/**
 * The watches a session is waiting on: it is their observer, and what they trigger resumes it.
 *
 * Both halves are needed. The runner door files every watch an agent makes with that session as its
 * observer, `NOTIFY_USER` included — and a notifying watch waits on the *person*, not on this
 * session, so counting it here says the session is waiting for something no wake will ever arrive
 * for. It also made the strip's constant Then row ("Resume this session") a promise the watch never
 * makes. macOS has always read it this way: `WatchIndex.observing` is "the live RESUME_SESSION
 * watches that will resume this session", and the two ends drawing one strip from two different sets
 * is a drift `WatchStripCopyParityTests` cannot see, because it compares words and not membership.
 */
export function watchesFollowing(watches: readonly WatchView[], sessionId: string): WatchView[] {
  const key = normId(sessionId);
  return watches.filter(
    (w) =>
      w.action === 'RESUME_SESSION' &&
      w.observerSessionId != null &&
      normId(w.observerSessionId) === key,
  );
}

/** Whether two ids name the same row, whichever way each is spelled. */
export const sameResourceId = (a: string, b: string): boolean => normId(a) === normId(b);

/** An id as the app's links spell it — base62 — or as it came when it is no id at all. */
export const linkId = (id: string): string => routeId(id) ?? id;

/** A watch target's own page. */
export const targetHref = (kind: string, id: string): string =>
  kind === 'SESSION' ? `/sessions/${linkId(id)}` : kind === 'LANDING_HOLD' ? '/projects' : `/tasks/${linkId(id)}`;

/** The watches that name this session or task among their targets. */
export function watchesFollowedBy(
  watches: readonly WatchView[],
  kind: WatchTargetKind,
  id: string,
): WatchView[] {
  const key = normId(id);
  return watches.filter((w) =>
    w.targets.some((t) => t.targetKind === kind && normId(t.targetResourceId) === key),
  );
}

/** Each as its catalog key. */
interface LeafCopy {
  /** Verb phrase for one target: "the task FINISHES". */
  one: MessageKey;
  /** Verb phrase for several: "all 3 tasks FINISH". */
  many: MessageKey;
  /** The choice in the editor. */
  option: MessageKey;
  hint: MessageKey;
  /** What a target that meets it did, after a count: "2 of 3 FINISHED". */
  met: MessageKey;
}

/** The contract's leaves in the words a person reads them in. Kept apart on purpose: settled is not
 *  ended is not filed away is not done (contract §2.2), so no two of these may read alike. */
export const LEAF_COPY = {
  SESSION_TURN_SETTLED: {
    one: 'projects.watchLeafSessionTurnSettledOne',
    many: 'projects.watchLeafSessionTurnSettledMany',
    option: 'projects.watchLeafSessionTurnSettledOption',
    hint: 'projects.watchLeafSessionTurnSettledHint',
    met: 'projects.watchLeafSessionTurnSettledMet',
  },
  SESSION_RUN_TERMINAL: {
    one: 'projects.watchLeafSessionRunTerminalOne',
    many: 'projects.watchLeafSessionRunTerminalMany',
    option: 'projects.watchLeafSessionRunTerminalOption',
    hint: 'projects.watchLeafSessionRunTerminalHint',
    met: 'projects.watchLeafSessionRunTerminalMet',
  },
  SESSION_LIFECYCLE_TERMINAL: {
    one: 'projects.watchLeafSessionLifecycleTerminalOne',
    many: 'projects.watchLeafSessionLifecycleTerminalMany',
    option: 'projects.watchLeafSessionLifecycleTerminalOption',
    hint: 'projects.watchLeafSessionLifecycleTerminalHint',
    met: 'projects.watchLeafSessionLifecycleTerminalMet',
  },
  SESSION_NEEDS_ATTENTION: {
    one: 'projects.watchLeafSessionNeedsAttentionOne',
    many: 'projects.watchLeafSessionNeedsAttentionMany',
    option: 'projects.watchLeafSessionNeedsAttentionOption',
    hint: 'projects.watchLeafSessionNeedsAttentionHint',
    met: 'projects.watchLeafSessionNeedsAttentionMet',
  },
  TASK_TERMINAL: {
    one: 'projects.watchLeafTaskTerminalOne',
    many: 'projects.watchLeafTaskTerminalMany',
    option: 'projects.watchLeafTaskTerminalOption',
    hint: 'projects.watchLeafTaskTerminalHint',
    met: 'projects.watchLeafTaskTerminalMet',
  },
  TASK_DONE: {
    one: 'projects.watchLeafTaskDoneOne',
    many: 'projects.watchLeafTaskDoneMany',
    option: 'projects.watchLeafTaskDoneOption',
    hint: 'projects.watchLeafTaskDoneHint',
    met: 'projects.watchLeafTaskDoneMet',
  },
  TASK_FAILED: {
    one: 'projects.watchLeafTaskFailedOne',
    many: 'projects.watchLeafTaskFailedMany',
    option: 'projects.watchLeafTaskFailedOption',
    hint: 'projects.watchLeafTaskFailedHint',
    met: 'projects.watchLeafTaskFailedMet',
  },
  // Version 2 leaves: read on watches an agent made, never offered by the editor (leavesFor).
  TASK_PROGRESS_AT_LEAST: {
    one: 'projects.watchLeafTaskProgressAtLeastOne',
    many: 'projects.watchLeafTaskProgressAtLeastMany',
    option: 'projects.watchLeafTaskProgressAtLeastOption',
    hint: 'projects.watchLeafTaskProgressAtLeastHint',
    met: 'projects.watchLeafTaskProgressAtLeastMet',
  },
  TASK_NO_PROGRESS_FOR: {
    one: 'projects.watchLeafTaskNoProgressForOne',
    many: 'projects.watchLeafTaskNoProgressForMany',
    option: 'projects.watchLeafTaskNoProgressForOption',
    hint: 'projects.watchLeafTaskNoProgressForHint',
    met: 'projects.watchLeafTaskNoProgressForMet',
  },
  // Version 3: read on watches an agent made, never offered by the editor either.
  SESSION_JOB_NO_OUTPUT_FOR: {
    one: 'projects.watchLeafSessionJobNoOutputForOne',
    many: 'projects.watchLeafSessionJobNoOutputForMany',
    option: 'projects.watchLeafSessionJobNoOutputForOption',
    hint: 'projects.watchLeafSessionJobNoOutputForHint',
    met: 'projects.watchLeafSessionJobNoOutputForMet',
  },
  // Version 4: what session_await and session_create(wait) wait for by default; not offered by the editor.
  SESSION_QUIESCENT: {
    one: 'projects.watchLeafSessionQuiescentOne',
    many: 'projects.watchLeafSessionQuiescentMany',
    option: 'projects.watchLeafSessionQuiescentOption',
    hint: 'projects.watchLeafSessionQuiescentHint',
    met: 'projects.watchLeafSessionQuiescentMet',
  },
  // Version 5: "main is free", which an agent asks for; not offered by the editor.
  LANDING_HOLD_FREE: {
    one: 'projects.watchLeafLandingHoldFreeOne',
    many: 'projects.watchLeafLandingHoldFreeMany',
    option: 'projects.watchLeafLandingHoldFreeOption',
    hint: 'projects.watchLeafLandingHoldFreeHint',
    met: 'projects.watchLeafLandingHoldFreeMet',
  },
} as const satisfies Record<WatchLeaf, LeafCopy>;

/** What a set of targets counts in: "task", "tasks"; "targets" across kinds. */
const NOUN = {
  SESSION: 'projects.watchNounSession',
  TASK: 'projects.watchNounTask',
  LANDING_HOLD: 'projects.watchNounLandingHold',
  TARGET: 'projects.watchNounTarget',
} as const;

/** "When all 7 tasks finish, or any of 7 tasks fails" — the condition, counted over the targets its
 *  leaves can read. A leaf this build does not know is named rather than dropped. */
export function describeCondition(
  predicate: WatchPredicate,
  targets: readonly { targetKind: string }[],
  t: TranslateFn = englishT,
): string {
  const phrase = (p: WatchPredicate): string => {
    if (!p || typeof p !== 'object') return t('projects.watchConditionUnread');
    if ('leaf' in p) {
      const kind = WATCH_LEAVES[p.leaf];
      const copy = LEAF_COPY[p.leaf];
      if (!kind || !copy) return `${p.kind} ${p.leaf}`;
      const n = targets.filter((target) => target.targetKind === kind).length;
      const total = String(n);
      const [does, many] = [t(copy.one), t(copy.many)];
      if (n <= 1) return t('projects.watchConditionOne', { noun: t(NOUN[kind], { count: 1 }), does });
      const noun = t(NOUN[kind], { count: n });
      if (p.kind === 'AT_LEAST') return t('projects.watchConditionAtLeast', { count: String(p.count), total, noun, does: many });
      // The threshold, not the set: one of them is enough, and the sentence says so.
      if (p.kind === 'ANY') return t('projects.watchConditionAny', { total, noun, does });
      return n === 2
        ? t('projects.watchConditionBoth', { noun, does: many })
        : t('projects.watchConditionAll', { total, noun, does: many });
    }
    return (p.operands ?? []).map(phrase).join(t(p.kind === 'ALL_OF' ? 'projects.watchConditionAnd' : 'projects.watchConditionOr'));
  };
  return t('projects.watchConditionWhen', { condition: phrase(predicate) });
}

/**
 * A Match's `reason` in words. The server records it as `ALL TASK_TERMINAL 5/7`, composed as
 * `ANY_OF(…, …)`; this reads the counts back out — "5 of 7 finished · 1 of 7 failed". A reason in
 * any other shape is returned as it is, never guessed at.
 */
export function describeReason(reason: string, t: TranslateFn = englishT): string {
  const parts = [...reason.matchAll(/\b(?:ALL|ANY) ([A-Z_]+) (\d+)\/(\d+)/g)].map(([, leaf, held, total]) => {
    const copy = LEAF_COPY[leaf as WatchLeaf];
    return copy ? t('projects.watchReasonPart', { held: held!, total: total!, met: t(copy.met) }) : null;
  });
  return parts.length > 0 && parts.every(Boolean) ? parts.join(' · ') : reason;
}

/** What the watch does when its condition holds. */
export function describeAction(action: WatchAction | string, t: TranslateFn = englishT): string {
  return t(action === 'NOTIFY_USER' ? 'projects.watchActionNotify' : 'sessions.projectResume');
}

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A span short enough for a card row: "45s", "12m", "3h 20m", "23h", "2d 4h", "12d". In English: `spanWords` words it. */
export function formatSpan(ms: number): string {
  const abs = Math.max(0, ms);
  if (abs < MINUTE) return `${Math.max(1, Math.floor(abs / SECOND))}s`;
  if (abs < HOUR) return `${Math.floor(abs / MINUTE)}m`;
  if (abs < DAY) {
    const h = Math.floor(abs / HOUR);
    const m = Math.floor((abs % HOUR) / MINUTE);
    return h < 6 && m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(abs / DAY);
  const h = Math.floor((abs % DAY) / HOUR);
  return d < 3 && h > 0 ? `${d}d ${h}h` : `${d}d`;
}

/** "just now" / "12m ago". A time a little ahead of this clock (server skew) reads as just now. In
 *  English: `cardAgo` words it. */
export function ago(iso: string | null | undefined, now: number): string {
  if (!iso) return 'never';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return 'unknown';
  const diff = now - at;
  return diff < 10 * SECOND ? 'just now' : `${formatSpan(diff)} ago`;
}

/**
 * The deadline, while it still means something: how long a live watch has left (pausing does not
 * stop that clock, contract §3), or when an expired one ran out. `soon` is under an hour left.
 */
export function expiryLabel(
  w: Pick<WatchView, 'state' | 'expiresAt'>,
  now: number,
  t: TranslateFn = englishT,
): { text: string; soon: boolean } | null {
  const at = Date.parse(w.expiresAt);
  if (!Number.isFinite(at)) return null;
  if (isLiveWatch(w)) {
    const left = at - now;
    return left <= 0
      ? { text: t('projects.watchExpiryNow'), soon: true }
      : { text: t('projects.watchExpiryIn', { span: spanWords(formatSpan(left), t) }), soon: left < HOUR };
  }
  return w.state === 'EXPIRED' ? { text: localizedAgo(ago(w.expiresAt, now), t), soon: false } : null;
}

/**
 * How many targets a watch card names before the rest fold into a "+N more": the closed card's
 * Watching row caps here. The macOS client's `WatchProjection.shownTargets` is this number, held to
 * it by `WatchWakeCopyParityTests`.
 */
export const SHOWN_TARGETS = 3;

/**
 * The console's Watching strip (`SessionWatchStrip`), in the Background processes tray's own shell:
 * one line above the composer, reading the same words on web and native — the native client's
 * `WatchStripCopyParityTests` holds each to its declaration here, and both ends are proved against
 * one set of sentences, `src/shared/src/watch-strip.fixture.json`.
 */
export const STRIP_LABEL = 'sessions.transcriptTasksWatching';
export const STRIP_OPEN_TASK = 'sessions.pickerOpenTask';
export const STRIP_OPEN_SESSION = 'projects.watchStripOpenSession';
export const STRIP_OPEN_COORDINATOR = 'projects.watchStripOpenCoordinator';
/** The opened strip's sentence, by how its deadline reads: none, ahead, or passed (`stripSentence`). */
export const STRIP_RESUMES = {
  open: 'projects.watchStripResumes',
  by: 'projects.watchStripResumesBy',
  now: 'projects.watchStripResumesNow',
} as const;
export const STRIP_PAUSED = {
  open: 'projects.watchStripPaused',
  by: 'projects.watchStripPausedBy',
  now: 'projects.watchStripPausedNow',
} as const;
export const STRIP_UNREAD = 'projects.watchStripUnread';
export const STRIP_NOT_CHECKED = 'projects.watchStripNotChecked';

/**
 * How long a live watch may go unlooked-at before that means evaluation isn't happening: every live
 * watch is scheduled at most a minute ahead and claimed under a minute's lease
 * (`watch-evaluator.service.ts`). The native `WatchFreshness.staleAfter`.
 */
export const WATCH_STALE_AFTER_MS = 3 * MINUTE;

/** What a condition says of one target, each fact once: "finishes", "finishes its turn or asks for an approval". */
function oneTargetVerbs(p: WatchPredicate, t: TranslateFn): string | null {
  if (!p || typeof p !== 'object') return null;
  if ('leaf' in p) return LEAF_COPY[p.leaf] ? t(LEAF_COPY[p.leaf].one) : null;
  const parts = (p.operands ?? []).map((operand) => oneTargetVerbs(operand, t));
  if (parts.length === 0 || parts.some((part) => part === null)) return null;
  let verbs = [...new Set(parts as string[])];
  // "It finishes, or it fails" is one fact about one task: failing is one way of finishing.
  if (p.kind === 'ANY_OF' && verbs.includes(t(LEAF_COPY.TASK_TERMINAL.one))) {
    verbs = verbs.filter((verb) => verb !== t(LEAF_COPY.TASK_FAILED.one));
  }
  return verbs.join(t(p.kind === 'ALL_OF' ? 'projects.watchStripAnd' : 'projects.watchStripOr'));
}

/** What a condition says of several targets: "all of them finish or any of them fails". */
function manyTargetsClause(p: WatchPredicate, t: TranslateFn): string | null {
  if (!p || typeof p !== 'object') return null;
  if ('leaf' in p) {
    const copy = LEAF_COPY[p.leaf];
    if (!copy) return null;
    if (p.kind === 'ANY') return t('projects.watchStripAnyOfThem', { does: t(copy.one) });
    if (p.kind === 'AT_LEAST') return t('projects.watchStripSomeOfThem', { count: String(p.count), does: t(copy.many) });
    return t('projects.watchStripAllOfThem', { does: t(copy.many) });
  }
  const parts = (p.operands ?? []).map((operand) => manyTargetsClause(operand, t));
  if (parts.length === 0 || parts.some((part) => part === null)) return null;
  return parts.join(t(p.kind === 'ALL_OF' ? 'projects.watchStripAnd' : 'projects.watchStripOr'));
}

/**
 * What an opened strip says about one watch, in one sentence: what it waits for, that this session
 * resumes when it holds, and the deadline that resumes it anyway — "Resumes this session when it
 * finishes, or in 13d at the latest." The condition is said of the watch's live targets, "it" for one
 * and "all of them" / "any of them" for several; a condition this build can't read says only that it
 * has one. The folded line leaves the deadline to this: almost every wait ends long before it.
 */
export function stripSentence(
  w: Pick<WatchView, 'predicate' | 'targets' | 'state' | 'expiresAt'>,
  now: number,
  t: TranslateFn = englishT,
): string {
  const live = w.targets.filter((target) => target.state !== 'GONE');
  const does = live.length <= 1 ? oneTargetVerbs(w.predicate, t) : null;
  const condition = (live.length <= 1 ? does && t('projects.watchStripIt', { does }) : manyTargetsClause(w.predicate, t))
    ?? t(STRIP_UNREAD);
  const says = w.state === 'PAUSED' ? STRIP_PAUSED : STRIP_RESUMES;
  const at = Date.parse(w.expiresAt);
  if (!Number.isFinite(at)) return t(says.open, { condition });
  return at > now
    ? t(says.by, { condition, span: spanWords(formatSpan(at - now), t) })
    : t(says.now, { condition });
}

/**
 * The line an opened strip adds under a watch nobody is checking — "Not checked for 12m — the resume
 * may be late." — or null. Only an ACTIVE watch is meant to be looked at; one that has never been
 * counts from when it was made.
 */
export function stripStaleLine(
  w: Pick<WatchView, 'state' | 'lastEvaluatedAt' | 'createdAt'>,
  now: number,
  t: TranslateFn = englishT,
): string | null {
  if (w.state !== 'ACTIVE') return null;
  const looked = Date.parse(w.lastEvaluatedAt ?? w.createdAt);
  if (!Number.isFinite(looked) || now - looked <= WATCH_STALE_AFTER_MS) return null;
  return t(STRIP_NOT_CHECKED, { span: spanWords(formatSpan(now - looked), t) });
}

/**
 * The four numbers the folded line writes about several targets, in Tasks created here's sentence
 * (`createdTasksCountLine`): how many are running, failed and done, each counted from where the
 * target itself stands (`targetStatus`). A task is done when its status is DONE; a session when its
 * turn is over — neither running, queued nor failed. A target nobody could read is only counted.
 */
export function stripCounts(targets: readonly Pick<WatchTargetView, 'targetKind' | 'targetStatus'>[]): {
  running: number;
  failed: number;
  done: number;
  total: number;
} {
  let running = 0;
  let failed = 0;
  let done = 0;
  for (const t of targets) {
    const s = t.targetStatus;
    if (!s) continue;
    if (s.running) running += 1;
    if (s.status === 'FAILED') failed += 1;
    else if (t.targetKind === 'TASK' ? s.status === 'DONE' : !s.running && !s.queued) done += 1;
  }
  return { running, failed, done, total: targets.length };
}

/**
 * A session target's word from an older server, which sends no phase facts, and for a released session,
 * by its run state: the one its own header's glyph says for that state (`SessionStatusGlyph.make(runState:)`
 * natively), held to it by `watch-strip.fixture.json`.
 */
export const SESSION_TARGET_WORDS: Record<string, MessageKey> = {
  QUEUED: 'sessions.displayQueued',
  RUNNING: 'sessions.displayRunning',
  AWAITING_INPUT: 'sessions.lineWaitingForReply',
  INTERRUPTED: 'sessions.displayInterrupted',
  SUCCEEDED: 'sessions.displayFinished',
  FAILED: 'sessions.displayFailed',
  ENDED: 'sessions.displayEnded',
};

/** A session target's word by its run state; a state this build doesn't know, by its name. */
export const sessionTargetWord = (status: string, t: TranslateFn = englishT): string =>
  // Every word in the table takes no argument.
  SESSION_TARGET_WORDS[status] ? t(SESSION_TARGET_WORDS[status] as 'sessions.displayQueued') : status;

/** A session target's pill colour (index.css `.status-pill`): a mark's own colour, and its state's. */
const MARK_PILL_TONE: Record<SessionMarkTone, string> = { amber: 'awaiting', red: 'failed', grey: 'todo' };
const PHASE_PILL_TONE: Record<string, string> = { PENDING: 'queued', RUNNING: 'running', IDLE: 'todo' };

/**
 * A session target's word and pill colour as its own row words it (board docs/mocks/session-display-three-states):
 * its first mark (Needs you, Failed, Retrying, On hold…); a parked session a wake will resume as Will resume, never
 * "Waiting for your reply"; else its state, Queued, Running or Idle. Null from an older server, which sends no facts,
 * and for a released session with no mark, which keep their run state's word (`SESSION_TARGET_WORDS`). Held to
 * `watch-strip.fixture.json`'s `sessionFacts`; the native client's `WatchProjection.stripGlyph`.
 */
export function sessionTargetStanding(
  standing: WatchSessionTargetStatusView,
  t: TranslateFn = englishT,
): { word: string; tone: string } | null {
  const facts = {
    phase: standing.phase,
    released: standing.released,
    lastTurnOutcome: standing.lastTurnOutcome,
    waitingOn: standing.waitingOn,
    holdReason: standing.holdReason,
    endReason: standing.endReason,
  };
  const state = sessionDisplayState(facts, t);
  if (!state) return null;
  const mark = sessionMarks(facts)?.[0];
  if (mark) return { word: sessionMarkWord(mark, t), tone: MARK_PILL_TONE[SESSION_MARKS[mark].tone] };
  if (facts.released === true) return null;
  if (state.phase === 'IDLE' && facts.waitingOn === 'WAKE') return { word: sessionRowIconTip('WILL_RESUME', t), tone: 'todo' };
  return { word: state.word, tone: PHASE_PILL_TONE[state.phase] };
}

/**
 * A landing session target's word, by how its landing settled (`targetLanding.settledAs`), `OPEN`
 * while it has not: its run state is AWAITING_INPUT all that time, and "Waiting for your reply" over
 * a landing checking or merging by itself is a reply nobody owes (board
 * docs/mocks/watch-target-landing-word, option A). Held to `watch-strip.fixture.json`.
 */
export const LANDING_TARGET_WORDS: Record<string, MessageKey> = {
  OPEN: 'projects.landingStateLanding',
  LANDED: 'projects.settleFactLanded',
  ALREADY_LANDED: 'projects.watchLandingAlreadyLanded',
  MERGED: 'projects.watchLandingMerged',
  NOTHING_TO_LAND: 'projects.watchLandingNothing',
  HANDLED: 'projects.watchLandingHandled',
  DECLINED: 'projects.landingReviewDeclined',
  CANCELLED: 'projects.watchLandingCancelled',
  DELETED: 'sessions.pickerDeleted',
};

/** The landing outcomes drawn green; every other one, and an open landing, is neutral. */
export const LANDING_TARGET_SUCCESS: readonly string[] = ['LANDED', 'ALREADY_LANDED', 'MERGED'];

/** A landing target's word: its outcome's, or `Landing` while open; an outcome this build doesn't know, by its name. */
export const landingTargetWord = (settledAs: string | null, t: TranslateFn = englishT): string => {
  const key = LANDING_TARGET_WORDS[settledAs ?? 'OPEN'];
  // Every word in the table takes no argument.
  return key ? t(key as 'projects.landingStateLanding') : settledAs!;
};

/**
 * Where a strip target opens: its own page, except a landing, which has no page of its own any more
 * (retired 2026-12-10) and opens its project's coordinator, where the landing is followed. A landing
 * whose project has no coordinator opens its own address, as before.
 */
export function stripTargetHref(t: WatchTargetView): string {
  const coordinator = t.targetLanding?.coordinatorSessionId;
  return coordinator ? targetHref('SESSION', coordinator) : targetHref(t.targetKind, t.targetResourceId);
}

/**
 * The words the console header says a session parked on watches in. macOS says the same four from
 * `WatchSessionSummary.word`, and its `WatchStripCopyParityTests` compares them against these.
 */
export const WATCHING_WORDS = {
  targets: 'projects.watchHeaderTargets',
  paused: 'projects.watchHeaderPaused',
} as const;

/**
 * The header's status word for a session that live watches will resume, or null when none will.
 *
 * The set is the strip's (`watchesFollowing`, live): the watches whose wake comes back to this
 * session. While one is ACTIVE the session is not waiting for a reply and it has not left a process
 * running — contract §9.2 keeps a watch out of the Background processes words — so it reads as what
 * it is doing, with every target counted once across those watches and a task's run session as that
 * task (`waitedOn`), as the server's own tally counts them (`LinkPreviewSession.watching`). Paused,
 * nothing is being looked at, and the word says that instead of counting targets nobody is reading.
 * macOS: the same word from `WatchSessionSummary.word`, which `SessionHeader.statusWord` puts in the
 * same place.
 */
export function watchingWord(
  watches: readonly WatchView[],
  sessionId: string,
  t: TranslateFn = englishT,
): string | null {
  const observing = watchesFollowing(watches, sessionId).filter(isLiveWatch);
  return observing.length === 0 ? null : wordOf(observing, t);
}

/** `watchingWord` over a set already known to be one session's live watches, and not empty. */
function wordOf(observing: readonly WatchView[], t: TranslateFn): string {
  const active = observing.filter((w) => w.state === 'ACTIVE');
  if (active.length === 0) return t(WATCHING_WORDS.paused, { count: observing.length });
  const targets = new Set(active.flatMap((w) => w.targets.filter((t) => t.state !== 'GONE').map(waitedKey)));
  return t(WATCHING_WORDS.targets, { count: targets.size });
}

/**
 * The same word from counts rather than rows: all a reader who holds one session's preview knows
 * about the live watches that will resume it (`LinkPreviewSession.watching`).
 *
 * The counts are the server's own tally of the same set `watchingWord` walks — ACTIVE watches, the
 * targets still in them counted once, PAUSED ones when nothing is active — so a card drawn away
 * from the strip says what the strip says. macOS reads the same counts into the same sentence
 * (`LinkPreviewSession.watchingLabel`).
 */
export function watchingCountWord(
  watching: { active?: number; paused?: number; targets?: number } | null | undefined,
  t: TranslateFn = englishT,
): string | null {
  if (!watching) return null;
  if ((watching.active ?? 0) > 0) return t(WATCHING_WORDS.targets, { count: watching.targets ?? 0 });
  const paused = watching.paused ?? 0;
  return paused === 0 ? null : t(WATCHING_WORDS.paused, { count: paused });
}

/** A target by the name the watch carries for it, and by its short id when it carries none. */
export const targetName = (t: WatchTargetView): string => t.targetTitle ?? linkId(t.targetResourceId).slice(0, 8);

/**
 * A target as the cards above the composer and the session's watching words count it: a session that
 * runs a task (`targetTask`) is a target on that task — its id, its title, where it stands — so a task
 * and its run session are one target, drawn on the task's row. Any other target is itself, and so is
 * every target from a server older than the field. The Followed by relations say the watch as it was made, and read targets as they are.
 */
export const waitedOn = (t: WatchTargetView): WatchTargetView =>
  t.targetTask
    ? {
        ...t,
        targetKind: 'TASK',
        targetResourceId: t.targetTask.id,
        targetTitle: t.targetTask.title,
        targetStatus: t.targetTask.status,
      }
    : t;

/** One key per target as it is waited on (`waitedOn`), whichever way its id is spelled. */
const waitedKey = (t: WatchTargetView): string => {
  const waited = waitedOn(t);
  return `${waited.targetKind}:${normId(waited.targetResourceId)}`;
};

/**
 * Whether a live watch belongs on the Watching strip: it waits on something that is neither a task
 * nor a task's run session (`waitedOn`). A task the session waits on is drawn in its Tasks card
 * instead, with an eye (`watchedTasks`).
 */
export const waitsBeyondTasks = (w: WatchView): boolean =>
  w.targets.some((t) => t.state !== 'GONE' && waitedOn(t).targetKind !== 'TASK');

/**
 * The tasks the session's live watches wait on, a task's run session as that task (`waitedOn`), as its
 * Tasks card marks them (`sessionTaskCard`).
 */
export function watchedTasks(waitingOn: readonly WatchView[], now: number): SessionWatchedTask[] {
  return waitingOn.flatMap((w) => {
    const stale = stripStaleLine(w, now) !== null;
    return w.targets
      .filter((t) => t.state !== 'GONE')
      .map(waitedOn)
      .filter((t) => t.targetKind === 'TASK')
      .map((t) => ({ id: t.targetResourceId, title: targetName(t), standing: t.targetStatus ?? null, stale }));
  });
}

/**
 * What the opened Tasks card says above its rows: the unchecked line of each watch the Watching strip
 * doesn't draw (`waitsBeyondTasks`), each line once.
 */
export function taskStaleLines(waitingOn: readonly WatchView[], now: number, t: TranslateFn = englishT): string[] {
  return [
    ...new Set(
      waitingOn
        .filter((w) => !waitsBeyondTasks(w))
        .map((w) => stripStaleLine(w, now, t))
        .filter((line): line is string => line !== null),
    ),
  ];
}

/** The noun a set of targets counts in: the one kind every target shares, and "targets" across kinds. */
export const targetNoun = (watches: readonly WatchView[], count: number, t: TranslateFn = englishT): string => {
  const kinds = new Set(watches.flatMap((w) => w.targets.map((t) => t.targetKind)));
  const [kind] = kinds;
  return t(kinds.size !== 1 ? NOUN.TARGET : NOUN[kind!] ?? NOUN.TARGET, { count });
};

/**
 * What one watch's condition asks for, over the targets its leaf can read: every one of them, any
 * one of them, or a count in between. The count is the predicate's own — an ANY watch over four
 * targets is done after one — so the middle of the line says what the wait needs, not what it
 * covers: "all 4 tasks" is four waits, "any 1 of 4 tasks" is one of four.
 */
function thresholdLine({ needed, of }: WatchThreshold, watches: readonly WatchView[], t: TranslateFn): string {
  const noun = targetNoun(watches, of, t);
  const total = String(of);
  if (of === 0) return t('projects.watchThresholdNone', { noun });
  if (needed === of) return t('projects.watchThresholdAll', { total, noun });
  if (needed === 1) return t('projects.watchThresholdAny', { total, noun });
  return t('projects.watchThresholdSome', { needed: String(needed), total, noun });
}

/**
 * The Watching strip's folded line, as data: the live targets of the watches a session waits on, each
 * once however many watches name it, and a task's run session as that task (`waitedOn`); the target
 * it names, when one target is left; and otherwise what the wait needs. `SessionWatchStrip` draws it,
 * and a session list row says it in one string (`watchingSessions`), so the two cannot come apart.
 */
export function stripLine(waitingOn: readonly WatchView[], t: TranslateFn = englishT): {
  live: WatchTargetView[];
  single: WatchTargetView | null;
  targetLine: string;
} {
  // Each live target once, however many watches name it and whether a watch names the task or its
  // run, so two watches over the same task never read "2 targets". `named` keeps each the way its
  // watch names it, which is what the condition's own count reads.
  const named = [
    ...new Map(
      waitingOn.flatMap((w) => w.targets.filter((t) => t.state !== 'GONE')).map((t) => [waitedKey(t), t] as const),
    ).values(),
  ];
  const live = named.map(waitedOn);
  // One target left is named, however many watches wait on it.
  const single = live.length === 1 ? live[0] : null;
  // What the wait is for when it names no one target: one watch states the threshold its own
  // condition sets, several — no one condition between them — count the targets they cover, in the
  // noun of what they wait on.
  const waited = waitingOn.map((w) => ({ ...w, targets: w.targets.map(waitedOn) }));
  const targetLine =
    waitingOn.length === 1
      ? thresholdLine(thresholdOf(waitingOn[0].predicate, named), waited, t)
      : t('projects.watchTargetCount', { count: String(live.length), noun: targetNoun(waited, live.length, t) });
  return { live, single, targetLine };
}

/** What a session list row says about a session that live watches will resume. */
export interface SessionWatching {
  /** The header's word (`watchingWord`), which the row's glyph says as its tooltip. */
  word: string;
  /**
   * The row's second line: the strip's folded line in one string — a lone target by name ("Watching
   * Fix the login redirect"), several by what the wait needs and where they stand ("Watching all 4
   * tasks · 1 running · 3/4 done"). With every watch paused nothing is being watched, so it leads
   * with the header's paused word instead.
   */
  line: string;
}

/**
 * Every session that live watches will resume, by id, with what its list row says about the wait.
 * Built once per fetched list, so each row finds its own with one lookup (`sessionWatching`) rather
 * than a scan. The set per session is the header's and the strip's: `watchesFollowing`, live. macOS
 * builds the same map (`WatchIndex.summariesByObserver`); the lines are proved against
 * `watch-strip.fixture.json`'s `rows`.
 */
export function watchingSessions(
  watches: readonly WatchView[],
  t: TranslateFn = englishT,
): ReadonlyMap<string, SessionWatching> {
  const observing = new Map<string, WatchView[]>();
  for (const w of watches) {
    if (w.action !== 'RESUME_SESSION' || w.observerSessionId == null || !isLiveWatch(w)) continue;
    const key = normId(w.observerSessionId);
    observing.set(key, [...(observing.get(key) ?? []), w]);
  }
  const rows = new Map<string, SessionWatching>();
  for (const [key, set] of observing) {
    const { live, single, targetLine } = stripLine(set, t);
    const what = single ? targetName(single) : `${targetLine} · ${createdTasksCountLine(stripCounts(live), t)}`;
    const word = wordOf(set, t);
    const watching = set.some((w) => w.state === 'ACTIVE');
    rows.set(key, { word, line: watching ? t('projects.watchRowWatching', { what }) : `${word} · ${what}` });
  }
  return rows;
}

/** One session's entry in `watchingSessions`, whichever way its id is spelled: null when none will resume it. */
export const sessionWatching = (
  sessions: ReadonlyMap<string, SessionWatching>,
  sessionId: string,
): SessionWatching | null => sessions.get(normId(sessionId)) ?? null;

export interface WatchProgress {
  met: number;
  waiting: number;
  gone: number;
  total: number;
}

/** The current snapshot: how many targets meet a leaf the condition names, and how many are gone. */
export function progressOf(w: Pick<WatchView, 'targets'>): WatchProgress {
  const p: WatchProgress = { met: 0, waiting: 0, gone: 0, total: w.targets.length };
  for (const t of w.targets) {
    if (t.state === 'SATISFIED') p.met += 1;
    else if (t.state === 'GONE') p.gone += 1;
    else p.waiting += 1;
  }
  return p;
}

/** How many of a watch's targets its condition actually asks for. */
export interface WatchThreshold {
  /** How many of them have to meet the leaf. */
  needed: number;
  /** How many the leaf can read at all: the set the condition quantifies over. */
  of: number;
}

/**
 * The threshold the condition itself sets, over the targets its leaf can read — an ANY watch is done
 * after one target, an AT_LEAST after its count. A composite, or any shape this build cannot read, asks
 * for the whole set: the reading progress had before it looked at the predicate. Nothing here throws,
 * the way `describeCondition` says a sentence rather than failing on a condition it cannot parse.
 */
export function thresholdOf(
  predicate: WatchPredicate,
  targets: readonly { targetKind: string }[],
): WatchThreshold {
  const p: WatchPredicate | null = predicate && typeof predicate === 'object' ? predicate : null;
  const kind = p && 'leaf' in p ? WATCH_LEAVES[p.leaf] : undefined;
  const of = kind ? targets.filter((t) => t.targetKind === kind).length : targets.length;
  if (!p || !kind || of === 0) return { needed: of, of };
  if (p.kind === 'ANY') return { needed: 1, of };
  if (p.kind === 'AT_LEAST') return { needed: Math.min(p.count, of), of };
  return { needed: of, of };
}

/**
 * The snapshot in the words a card shows: how many of the targets the condition needs have met it. The
 * denominator is the threshold, not the target count — one target settles an ANY watch — so it is left
 * off when one is all it takes. The threshold defaults to every target, which is what an unqualified
 * read counted.
 */
export function describeProgress(
  p: WatchProgress,
  threshold: WatchThreshold = { needed: p.total, of: p.total },
  t: TranslateFn = englishT,
): string {
  if (p.total === 0) return t('projects.watchProgressNone');
  const met = String(p.met);
  const parts = [
    threshold.needed > 1
      ? t('projects.watchProgressMetOf', { met, needed: String(threshold.needed) })
      : t('projects.watchProgressMet', { met }),
  ];
  if (p.gone > 0) parts.push(t('projects.watchProgressDeleted', { count: String(p.gone) }));
  return parts.join(' · ');
}

/** Every delivery the watch caused: its Matches', then the one its unmatched end owed. */
export const deliveriesOf = (w: Pick<WatchView, 'matches' | 'expiryDeliveries'>): WatchDeliveryView[] => [
  ...w.matches.flatMap((m) => m.deliveries ?? []),
  ...(w.expiryDeliveries ?? []),
];

export interface WatchProblem {
  tone: 'error' | 'warning';
  title: string;
  detail?: string;
}

// `last_error` leads with a machine code (`OBSERVER_SESSION_ENDED: …`); the prose after it is what a
// person reads.
const errorProse = (lastError: string | null): string | undefined => {
  const text = lastError?.replace(/^[A-Z][A-Z_]+:\s*/, '').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined;
};

/**
 * Why a watch needs somebody to look at it, or null. These are the ends nobody would otherwise
 * hear about: a watch that stopped because it lost access or every target (contract §3 — "stopping
 * quietly is the failure mode being designed out"), a delivery that dead-lettered or keeps failing
 * (§3: dead letters must be visible — all but a wake withdrawn before it ran), a notify watch that expired with nobody told (§3 delivers an end only to a waiting
 * session), and a live watch that is losing its targets.
 */
export function watchProblem(w: WatchView, t: TranslateFn = englishT): WatchProblem | null {
  if (w.state === 'REVOKED') {
    return {
      tone: 'error',
      title: t('projects.watchProblemRevoked'),
      detail: t('projects.watchProblemRevokedDetail'),
    };
  }
  if (w.state === 'UNRESOLVABLE') {
    return {
      tone: 'error',
      title: t('projects.watchProblemUnresolvable'),
      detail: t('projects.watchProblemUnresolvableDetail'),
    };
  }
  const deliveries = deliveriesOf(w);
  const dead = deliveries.find(watchDeadLetterNeedsAttention);
  if (dead) {
    return {
      tone: 'error',
      title: t(
        dead.action === 'NOTIFY_USER'
          ? 'projects.watchProblemNotNotified'
          : 'projects.watchProblemNotWoken',
      ),
      detail: errorProse(dead.lastError),
    };
  }
  const retrying = deliveries.find(
    (d) => (d.state === 'PENDING' || d.state === 'IN_FLIGHT') && d.attempts > 0,
  );
  if (retrying) {
    return {
      tone: 'warning',
      title: t('projects.watchProblemRetrying', {
        failed: String(retrying.attempts),
        total: String(WATCH_LIMITS.maxDeliveryAttempts),
      }),
      detail: errorProse(retrying.lastError),
    };
  }
  // The contract's own `attention.expiredActions`, as shared transcribes it and as macOS reads it
  // (`WatchAttentionRule.expiredActions`): one rule, so the two clients cannot file one watch under
  // two different tabs.
  if (w.state === 'EXPIRED' && WATCH_ATTENTION_EXPIRED_ACTIONS.includes(w.action)) {
    return {
      tone: 'warning',
      title: t('projects.watchProblemExpired'),
      detail: t('projects.watchProblemExpiredDetail'),
    };
  }
  const gone = w.targets.filter((t) => t.state === 'GONE').length;
  if (isLiveWatch(w) && gone > 0) {
    return {
      tone: 'warning',
      title: t(gone === 1 ? 'projects.watchProblemGoneOne' : 'projects.watchProblemGone', {
        gone: String(gone),
        total: String(w.targets.length),
      }),
      detail: t('projects.watchProblemGoneDetail'),
    };
  }
  return null;
}


export type WatchTone = 'live' | 'paused' | 'met' | 'ended' | 'failed';

const STATE_COPY = {
  ACTIVE: { label: 'sessions.transcriptTasksWatching', tone: 'live' },
  PAUSED: { label: 'projects.scheduleGroupsPaused', tone: 'paused' },
  MATCHED: { label: 'projects.watchStateTriggered', tone: 'met' },
  EXPIRED: { label: 'sessions.transcriptExpired', tone: 'ended' },
  CANCELLED: { label: 'sessions.transcriptStopped', tone: 'ended' },
  REVOKED: { label: 'projects.watchStateAccessLost', tone: 'failed' },
  UNRESOLVABLE: { label: 'projects.watchStateUnresolvable', tone: 'failed' },
} as const satisfies Record<WatchState, { label: MessageKey; tone: WatchTone }>;

export const watchStateCopy = (state: string, t: TranslateFn = englishT): { label: string; tone: WatchTone } => {
  const copy = STATE_COPY[state as WatchState];
  return copy ? { label: t(copy.label), tone: copy.tone } : { label: state, tone: 'ended' };
};

// ── The editor ────────────────────────────────────────────────────────────────────────────────

export type Aggregation = 'ALL' | 'ANY';

/** What the editor can say. `orAnyFails` is the one composite it offers: the agent's canonical
 *  "all of these finish, or any one fails" (contract §2.3). */
export interface ConditionChoice {
  leaf: WatchLeaf;
  aggregation: Aggregation;
  orAnyFails?: boolean;
}

/** A leaf the editor can say: one of its own grammar's (EDITOR_PREDICATE_VERSION), which takes no parameters. */
const editorLeaf = (leaf: WatchLeaf): boolean =>
  !!LEAF_COPY[leaf] && WATCH_LEAF_SINCE_VERSION[leaf] <= EDITOR_PREDICATE_VERSION;

/** The leaves a target kind can be watched for, in the order the editor offers them (LEAF_COPY's). */
export const leavesFor = (kind: WatchTargetKind): WatchLeaf[] =>
  (Object.keys(LEAF_COPY) as WatchLeaf[]).filter((leaf) => WATCH_LEAVES[leaf] === kind && editorLeaf(leaf));

export const DEFAULT_LEAF: Record<WatchTargetKind, WatchLeaf> = {
  SESSION: 'SESSION_TURN_SETTLED',
  TASK: 'TASK_TERMINAL',
  LANDING_HOLD: 'LANDING_HOLD_FREE',
};

export function predicateFor(choice: ConditionChoice): WatchPredicate {
  const base: WatchPredicate = { kind: choice.aggregation, over: 'ALL_TARGETS', leaf: choice.leaf };
  if (!choice.orAnyFails) return base;
  return { kind: 'ANY_OF', operands: [base, { kind: 'ANY', over: 'ALL_TARGETS', leaf: 'TASK_FAILED' }] };
}

/** The deadlines offered, each with its catalog key: "6 hours", "3 days". */
export const TTL_CHOICES = [
  { seconds: HOUR / SECOND, count: 1, label: 'projects.watchTtlHours' },
  { seconds: (6 * HOUR) / SECOND, count: 6, label: 'projects.watchTtlHours' },
  { seconds: DAY / SECOND, count: 24, label: 'projects.watchTtlHours' },
  { seconds: (3 * DAY) / SECOND, count: 3, label: 'projects.watchTtlDays' },
  { seconds: (7 * DAY) / SECOND, count: 7, label: 'projects.watchTtlDays' },
  { seconds: (30 * DAY) / SECOND, count: 30, label: 'projects.watchTtlDays' },
] as const;

/**
 * The grammar every condition this editor offers is written in. The server serves version 1 beside the newer
 * grammars and decides a predicate under the version it was sent with, so a request names the one its terms are in.
 */
export const EDITOR_PREDICATE_VERSION = 1;

export function createWatchBody(input: {
  targets: readonly { kind: WatchTargetKind; id: string }[];
  choice: ConditionChoice;
  action: WatchAction;
  observerSessionId?: string | null;
  ttlSeconds: number;
  idempotencyKey: string;
}): CreateWatchRequest {
  return {
    predicateVersion: EDITOR_PREDICATE_VERSION,
    predicate: predicateFor(input.choice),
    targets: input.targets.map((t) => ({ kind: t.kind, id: t.id })),
    action: input.action,
    ...(input.action === 'RESUME_SESSION' && input.observerSessionId
      ? { observerSessionId: input.observerSessionId }
      : {}),
    ttlSeconds: input.ttlSeconds,
    idempotencyKey: input.idempotencyKey,
  };
}

const REFUSAL_COPY = {
  EMPTY_TARGET_SET: 'projects.watchRefusalEmptyTargetSet',
  TARGET_KIND_MISMATCH: 'projects.watchRefusalTargetKindMismatch',
  TOO_MANY_TARGETS: 'projects.watchRefusalTooManyTargets',
  PREDICATE_TOO_DEEP: 'projects.watchRefusalPredicateTooDeep',
  UNKNOWN_PREDICATE_KIND: 'projects.watchRefusalUnknownPredicateKind',
  PREDICATE_VERSION_UNSUPPORTED: 'projects.watchRefusalPredicateVersionUnsupported',
  PREDICATE_PARAMETER_INVALID: 'projects.watchRefusalPredicateParameterInvalid',
  DYNAMIC_SET_UNSUPPORTED: 'projects.watchRefusalDynamicSetUnsupported',
  SELF_WATCH_LOOP: 'projects.watchRefusalSelfWatchLoop',
  WAKE_LOOP: 'projects.watchRefusalWakeLoop',
  TTL_OUT_OF_RANGE: 'projects.watchRefusalTtlOutOfRange',
  WATCH_QUOTA_EXCEEDED: 'projects.watchRefusalWatchQuotaExceeded',
  CONTINUOUS_POLICY_INVALID: 'projects.watchRefusalContinuousPolicyInvalid',
  PERMISSION_DENIED: 'projects.watchRefusalPermissionDenied',
} as const satisfies Record<WatchRefusalCode, MessageKey>;

/** A refused create or edit in words: the contract's refusal code when the body carried one, the
 *  server's own message otherwise (a 409 names the state that refused, which is the useful part). */
export function watchErrorMessage(err: unknown, t: TranslateFn = englishT): string {
  const e = (err ?? {}) as { code?: unknown; message?: unknown };
  if (typeof e.code === 'string' && Object.hasOwn(REFUSAL_COPY, e.code)) {
    const key = REFUSAL_COPY[e.code as WatchRefusalCode];
    return key === REFUSAL_COPY.TOO_MANY_TARGETS ? t(key, { count: String(WATCH_LIMITS.maxTargetsPerWatch) }) : t(key);
  }
  return typeof e.message === 'string' && e.message ? e.message : t('projects.watchRequestFailed');
}

export const createWatch = (body: CreateWatchRequest) =>
  api<WatchView>('/watches', { method: 'POST', body });

// ── The turn a watch queues ───────────────────────────────────────────────────────────────────

export type WatchWakeKind = 'MATCHED' | 'EXPIRED' | 'REVOKED' | 'UNRESOLVABLE';

export interface WatchWake {
  /** As the turn spells it: the server writes the UUID into the message text. */
  watchId: string;
  kind: WatchWakeKind;
  generation: number | null;
  reason: string | null;
  changedTargets: { kind: string; id: string; state: string | null; status: string | null }[];
}

const WAKE_HEAD =
  /^Orbit Watch (\S+) (?:matched at generation (\d+): (.+)|EXPIRED at \S+ without its condition ever holding\.|ended (REVOKED|UNRESOLVABLE): .+)$/;
const WAKE_MARK = 'This turn was queued by the watch, not typed by a person.';

/**
 * The message a watch queued into its observer (watch-delivery.service.ts `watchTurnContent`,
 * `watchExpiryTurnContent`, `watchEndTurnContent`), or null for anything else. All three of its
 * parts have to be there — the head line, the sentence saying a watch queued it, and a JSON payload
 * naming the same watch — so a person who pastes one of them into the composer still gets their
 * own bubble.
 */
export function parseWatchWake(text: string): WatchWake | null {
  if (!text.startsWith('Orbit Watch ') || !text.includes(WAKE_MARK)) return null;
  const newline = text.indexOf('\n');
  const head = WAKE_HEAD.exec(newline < 0 ? text : text.slice(0, newline));
  const fence = /```json\n([\s\S]*?)\n```/.exec(text);
  if (!head || !fence) return null;
  let payload: { watchId?: unknown; changedTargets?: unknown };
  try {
    payload = JSON.parse(fence[1]);
  } catch {
    return null;
  }
  if (!payload || payload.watchId !== head[1]) return null;
  const kind: WatchWakeKind = head[2] ? 'MATCHED' : head[4] ? (head[4] as WatchWakeKind) : 'EXPIRED';
  const changed = Array.isArray(payload.changedTargets) ? payload.changedTargets : [];
  return {
    watchId: head[1],
    kind,
    generation: head[2] ? Number(head[2]) : null,
    reason: head[3] ?? null,
    changedTargets: changed
      .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
      .filter((t) => typeof t.kind === 'string' && typeof t.id === 'string')
      .map((t) => {
        const observed = (t.observed ?? {}) as { status?: unknown };
        return {
          kind: t.kind as string,
          id: t.id as string,
          state: typeof t.state === 'string' ? t.state : null,
          status: typeof observed.status === 'string' ? observed.status : null,
        };
      }),
  };
}
