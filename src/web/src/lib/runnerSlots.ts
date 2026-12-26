import { createTranslator, englishMessages, t as englishT } from '@orbit/shared';
import { capacityHeldTitle, isCapacityHeld } from './queuedCapacity';
import {
  sessionIsStarting,
  sessionRunStateOf,
  sessionRunStatusOf,
  sessionSourceRefused,
  type SessionStateSource,
} from './sessionState';

type TranslateFn = ReturnType<typeof createTranslator>['t'];
const enT = createTranslator('en', englishMessages).t;
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : enT);

export interface SlotSession {
  runStatus?: string | null;
  /** Legacy alias retained for payloads from older servers. */
  status?: string | null;
}

export interface RunnerSlotUsage {
  active: number;
  atCapacity: boolean;
}

// maxConcurrent limits turns that are actively executing. A warm or cold
// AWAITING_INPUT session remains resumable, but it does not hold an active slot.
export function activeSlotCount(sessions: readonly SlotSession[]): number {
  return sessions.filter((session) => sessionRunStatusOf(session) === 'RUNNING').length;
}

export function runnerSlotUsage(
  sessions: readonly SlotSession[],
  maxConcurrent?: number | null,
): RunnerSlotUsage {
  const active = activeSlotCount(sessions);
  return {
    active,
    atCapacity:
      typeof maxConcurrent === 'number' && maxConcurrent > 0 && active >= maxConcurrent,
  };
}

/** Capacity-specific copy. Only correct when the server actually named a capacity gate — see
 *  queuedLabel/queuedTitle, which decide when this is the honest thing to say. */
export const PENDING_SLOT_LABEL = englishT('projects.runnerWaitingForSlotShort');
export const PENDING_SLOT_TITLE = englishT('sessions.subagentWaitingForSlot');

/** What a queued session says when no gate is holding it: it is simply not claimed yet. On this
 *  deployment that is the overwhelming majority — and it lasts ~100ms, so it usually never
 *  paints at all. Saying "waiting for a free slot" here sent people to look at capacity for a
 *  wait that had nothing to do with capacity. */
export const QUEUED_LABEL = enT('settings.runnerUpdatingQueued');
// The ordinary runner-pickup queue is normally a transport-sized wait. Giving it the same grace
// period as startup prevents a status card from flashing before the accepted user message lands.
// Explicit gates (offline/capacity/git) bypass this delay; they are actionable explanations.
export const QUEUED_NOTICE_DELAY_MS = 10_000;

/**
 * Copy for a session that holds a slot but whose engine has not spoken for this run yet
 * (sessionIsStarting). Distinct from both neighbours on purpose: unlike Queued nothing is
 * contended and the user cannot shorten it, and unlike Running the agent has not read the
 * prompt yet.
 *
 * It names no cause, because the state it labels is an ABSENCE. One missing `engineStartedAt`
 * covers a cold checkout, a warm process that is simply between turns (every claim clears the
 * column, so a reused runtime lands here too), and an engine compacting a conversation that no
 * longer fits before it can read the message. Naming one of the three is a guess that is wrong
 * in the other two, and the wording this replaced — "bringing its workspace up — checkout,
 * engine, tools" — was that guess: on a warm reuse not one of the three was happening, and on
 * a compaction it sent people to look at a checkout for a wait that had nothing to do with one.
 * What is actually known is who holds the session and what has not happened yet. The duration
 * sentence survives because it is the one thing true of all three, and waitElapsedLabel below
 * carries the rest — a line that cannot move cannot tell three seconds from thirty minutes.
 */
export const STARTING_LABEL = englishT('settings.sandboxesStateStarting');
export const STARTING_TITLE = englishT('projects.runnerStartingTitle');
export const STARTING_DESCRIPTION =
  englishT('projects.runnerStartingDetail');
// Keep the first ten seconds quiet, then explain the wait only once the startup is long enough
// for this large transcript notice to be useful rather than an immediate flash after Send.
export const STARTING_NOTICE_DELAY_MS = 10_000;

/** Which phase the runner reported for a starting session, if it reported one. */
export interface EnginePhase {
  enginePhase?: string | null;
}

/**
 * Copy for the one phase a runtime names: the engine is compacting a conversation that no longer
 * fits, before it can read the message it was sent.
 *
 * This is allowed to name a cause where STARTING_DESCRIPTION is not, and the difference is the
 * whole point — the runner said so. It is also the case the generic wording served worst: a cold
 * start is seconds, and this is minutes, so "starting" set an expectation that then broke.
 */
export const COMPACTING_LABEL = englishT('projects.runnerCompacting');
export const COMPACTING_TITLE = englishT('projects.runnerCompactingTitle');
export const COMPACTING_DESCRIPTION =
  englishT('projects.runnerCompactingDetail');

/**
 * What a starting session is doing, in the user's terms.
 *
 * The runner names the phase, because only it can — the same division of labour as queuedReason
 * above, where the server names the gate. From a session row there is no way to tell a checkout
 * from a warm handover from a compaction; they are one absent timestamp.
 *
 * An unrecognised phase falls back to the generic copy rather than being shown. A runner
 * self-updates on its own schedule and outlives a release, so it can name a phase this client has
 * never heard of, and printing a word it cannot explain is worse than the honest generic line.
 */
const isCompacting = (session?: EnginePhase | null): boolean =>
  session?.enginePhase === 'compacting';

export function startingTitle(session?: EnginePhase | null, t: TranslateFn = englishT): string {
  return isCompacting(session) ? t('projects.runnerCompactingTitle') : t('projects.runnerStartingTitle');
}

/** The short chip form of startingTitle, for the session list. */
export function startingLabel(session?: EnginePhase | null, t: TranslateFn = englishT): string {
  return isCompacting(session) ? t('projects.runnerCompacting') : t('settings.sandboxesStateStarting');
}

export function startingDescription(session?: EnginePhase | null, t: TranslateFn = englishT): string {
  return isCompacting(session) ? t('projects.runnerCompactingDetail') : t('projects.runnerStartingDetail');
}

/** A session as the waiting notices read it. Every clock is optional: an older control plane sends
 *  none of them, and then `lastTurnAt` is the only clock there is. */
export interface WaitingSource extends SessionStateSource {
  lastTurnAt?: string | null;
  runClaimedAt?: string | null;
  enginePhaseSince?: string | null;
}

/** Which wait a session is in, and the moment that wait began. */
export interface WaitingNotice {
  kind: 'starting' | 'compacting';
  since: string | null;
}

/**
 * Whether the waiting notice applies to this session, and what it counts from.
 *
 * Compacting is checked first and does not require the starting state. Claude Code sends a per-turn
 * `init` 0.1–0.4s after each message, and `init` stamps engineStartedAt; every pre-turn automatic
 * compaction found on production came after it, so a phase gated on sessionIsStarting stayed hidden
 * for the whole compaction. `RUNNING && enginePhase === 'compacting'` is enough on its own, because
 * the server clears the phase on any engine output: a named phase already means the engine has said
 * nothing since the phase began.
 *
 * Each wait counts from its own start. A compaction can begin hours into a turn, so it counts from
 * `enginePhaseSince`; the starting state counts from the claim. `lastTurnAt` is only the fallback
 * for a server that sends neither.
 */
export function waitingNoticeFor(session?: WaitingSource | null): WaitingNotice | null {
  if (!session) return null;
  // A refused SOURCE is not a wait: the run never became one and never will (SR34), so a session
  // carrying it gets no notice however its run status reads — the card that says why (see
  // RunNeverStartedCard) is what stands in this slot. Without this, a row that still says RUNNING
  // under a refusal drew "Starting … usually seconds" over a session nobody will start.
  if (sessionSourceRefused(session)) return null;
  // A claim a full runner keeps waiting for its slot is no start: no engine has been asked to start it, and it is
  // said as the queued wait it is (slotWaitGate), by the queued card's tag.
  if (session.enginePhase === 'waiting_for_slot') return null;
  if (sessionRunStateOf(session) === 'RUNNING' && isCompacting(session))
    return {
      kind: 'compacting',
      since: session.enginePhaseSince ?? session.runClaimedAt ?? session.lastTurnAt ?? null,
    };
  if (sessionIsStarting(session))
    return { kind: 'starting', since: session.runClaimedAt ?? session.lastTurnAt ?? null };
  return null;
}

/**
 * The reveal scope for a session's waiting notice: one per run.
 *
 * Per run rather than per notice, so a wait that turns from starting into compacting keeps the
 * notice it has already earned instead of hiding it for another ten seconds. Anchored on the claim
 * rather than on `lastTurnAt`, which moves with activity and re-hid the notice each time it did. A
 * new claim is a new run, so the next message still gets its own quiet period.
 */
export function waitingNoticeScope(
  sessionId: string | null,
  session?: WaitingSource | null,
): string | null {
  if (!sessionId) return null;
  return `${sessionId}:${session?.runClaimedAt ?? session?.lastTurnAt ?? ''}`;
}

/**
 * How long the current run has been waiting, for the notices whose whole problem is that a
 * static line reads the same at three seconds and at thirty minutes.
 *
 * `since` comes from waitingNoticeFor, which reads `lastTurnAt` only when the server sends no
 * better clock. `lastTurnAt` looked stable during a wait and is not: ingest moves it on every event
 * that carries a turn id, the runner stamps a turn id on everything once a message is fed, and
 * Claude Code re-sends its compaction status every 30 seconds. Counted from it, this label went
 * back to zero every half minute on exactly the waits it exists for.
 *
 * Null rather than '0s' for a missing, unparseable or future timestamp: a payload from a server
 * too old to send the field and a skewed clock both know nothing about this wait, and a zero
 * would claim they did.
 */
export function waitElapsedLabel(since: string | null | undefined, now: number): string | null {
  if (!since) return null;
  const at = Date.parse(since);
  if (!Number.isFinite(at)) return null;
  const seconds = Math.floor((now - at) / 1000);
  if (seconds < 0) return null;
  if (seconds < 60) return `${seconds}s`;
  const pad = (n: number) => String(n).padStart(2, '0');
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${pad(seconds % 60)}s`
    : `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

/** Which gate the server found holding a queued session, with the numbers it judged on. */
export interface QueuedGate {
  queuedReason?: string | null;
  queuedActive?: number | null;
  queuedLimit?: number | null;
  /** Beside queuedReason 'runner_updating' only: what the update is and what it waits for. */
  queuedRunnerUpdate?: QueuedRunnerUpdate | null;
}

/** The server's account of a runner draining for a self-update (docs/runner-update-drain-design.md). */
export interface QueuedRunnerUpdate {
  /** The runner is stopping, not updating: its process finishes its turns before it exits on a stop
   *  signal (docs/mocks/runner-stopping). Absent from a server that predates the field. */
  stopping?: boolean;
  /** The release it installs next; null from a runner that does not report it. */
  targetVersion: string | null;
  /** When the wait began: the drain's start, or this session's own wait where the runner names none. */
  since: string | null;
  /** The reader's own turns the drain waits for, oldest first. */
  turns: Array<{ id: string; title: string | null }>;
}

export const RUNNER_UPDATING_TITLE = enT('settings.runnerUpdatingTitle');

/** A session held by its GitHub workspace's clone (queuedReason WORKSPACE_CLONING / WORKSPACE_CLONE_FAILED). */
export const CLONE_WAIT_TITLE = englishT('projects.runnerCloneWaitTitle');
export const CLONE_FAILED_TITLE = englishT('sessions.pickerMachineCloneFailed');
export const CLONE_FAILED_WAIT = englishT('projects.runnerCloneFailedWait');
/** The waiting card's title while a clone is under way or yet to start (board clone-progress-wait-card ②). */
export function cloneWaitTitle(state: 'PENDING' | 'CLONING', repository: string, t: TranslateFn = englishT): string {
  return t(state === 'CLONING' ? 'projects.runnerCloneCloningRepository' : 'projects.runnerCloneWaitingRepository', { repository });
}
/**
 * The stage beside the waiting card's bar. Before git's first percentage the runner has not started (Queued) or
 * GitHub is still packing the repository; git's receiving is the bar's first nine tenths and resolving deltas the
 * last (runner-go cloneOutput).
 */
export function cloneStage(state: 'PENDING' | 'CLONING', progress: number | null, t: TranslateFn = englishT): string {
  if (state === 'PENDING') return t('settings.runnerUpdatingQueued');
  if (progress === null) return t('projects.runnerClonePreparing');
  return progress < 90 ? t('projects.runnerCloneDownloading') : t('projects.runnerCloneUnpacking');
}
/** The waiting card's sentence under it: where, and when this session starts. */
export const CLONE_WAIT_STARTS = englishT('projects.runnerCloneStarts');
/** A held session's list line once git has reported a percentage (board ④). */
export function cloneRowLabel(progress: number, t: TranslateFn = englishT): string {
  return t('projects.runnerCloneProgress', { progress: String(progress) });
}
/** A new session held by Keep Free (queuedReason disk_below_floor): its workspace's disk is below its runner's floor. */
export const DISK_LOW_TITLE = englishT('projects.runnerDiskLow');
export const DISK_LOW_WAIT = englishT('projects.runnerDiskLowWait');
/** A session held by its Cloud Runner's memory (queuedReason runner_memory_low): the runner claims nothing while
 *  less than one more turn's memory is free (apiserver common/runner-memory-gate.ts). */
export const MEMORY_LOW_TITLE = englishT('projects.runnerMemoryLow');
export const MEMORY_LOW_WAIT = englishT('projects.runnerMemoryLowWait');
/** The press on that hold that starts the session on the full disk regardless (POST /sessions/:id/start-anyway). */
export const DISK_LOW_START_ANYWAY = englishT('projects.runnerStartAnyway');
export const DISK_LOW_START_ANYWAY_FAILED = englishT('projects.runnerStartAnywayFailed');

/** Whether this queued session is held by Keep Free alone, so Start anyway applies to it. */
export function isDiskLowHeld(gate?: QueuedGate | null): boolean {
  return gate?.queuedReason === 'disk_below_floor';
}
/** A new session held while its machine's disk is saturated (queuedReason runner_disk_busy). */
export const DISK_BUSY_TITLE = englishT('projects.runnerDiskBusy');
export const DISK_BUSY_WAIT = englishT('projects.runnerDiskBusyWait');
export function isDiskBusyHeld(gate?: QueuedGate | null): boolean {
  return gate?.queuedReason === 'runner_disk_busy';
}
export function isStartAnywayHeld(gate?: QueuedGate | null): boolean {
  return isDiskLowHeld(gate) || isDiskBusyHeld(gate);
}
/** The foot-row tag under a message the drain holds: `Queued · ` then this, underlined, to open why. */
export const RUNNER_UPDATING_TAG = enT('settings.runnerUpdatingTag');

export const RUNNER_STOPPING_TITLE = enT('settings.runnerStoppingTitle');
/** RUNNER_UPDATING_TAG's words for a runner that is stopping rather than updating. */
export const RUNNER_STOPPING_TAG = enT('settings.runnerStoppingTag');

export function isRunnerUpdating(gate?: QueuedGate | null): boolean {
  return gate?.queuedReason === 'runner_updating';
}

/**
 * Whether the runner holding this session is stopping rather than updating (board runner-stopping ①):
 * it drains because its process got a stop signal, with no release being installed. It then has
 * nothing to postpone or install now, so the places that offer Later and Update Now offer neither.
 */
export function isRunnerStopping(gate?: QueuedGate | null): boolean {
  return isRunnerUpdating(gate) && gate?.queuedRunnerUpdate?.stopping === true;
}

/** `Runner updating`, or `Runner stopping` for a runner that is stopping. */
export function runnerUpdatingTitle(gate?: QueuedGate | null, t?: TranslateFn): string {
  const tr = pickT(t);
  return isRunnerStopping(gate) ? tr('settings.runnerStoppingTitle') : tr('settings.runnerUpdatingTitle');
}

/** The foot-row tag's words: `runner updating`, or `runner stopping`. */
export function runnerUpdatingTag(gate?: QueuedGate | null, t?: TranslateFn): string {
  const tr = pickT(t);
  return isRunnerStopping(gate) ? tr('settings.runnerStoppingTag') : tr('settings.runnerUpdatingTag');
}

/** A run of the explanation: words, or a turn the reader can open. */
export type RunnerUpdatingPart = string | { id: string; title: string };

const turnTitle = (title: string | null, t?: TranslateFn) => title?.trim() || pickT(t)('settings.runnerAccountInUseUntitled');

/** "2 turns finish" — the count is every turn in flight on the runner, the reader's or not. */
function turnsFinish(count: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdatingTurnsFinish', { count });
}

/** The turns, named, joined as a sentence lists them: "A", "A and B", "A, B and C", with
 *  "N more" for the turns that are not the reader's to name. */
function namedTurns(gate: QueuedGate, t?: TranslateFn): RunnerUpdatingPart[] {
  const tr = pickT(t);
  const named = gate.queuedRunnerUpdate?.turns ?? [];
  const count = typeof gate.queuedActive === 'number' ? gate.queuedActive : named.length;
  const items: RunnerUpdatingPart[] = named.map((turn) => ({ id: turn.id, title: turnTitle(turn.title, tr) }));
  if (count > named.length) items.push(tr('settings.runnerUpdatingMoreTurns', { count: String(count - named.length) }));
  const parts: RunnerUpdatingPart[] = [];
  items.forEach((item, i) => {
    if (i > 0) parts.push(i === items.length - 1 ? tr('settings.poolListLastSeparator') : tr('settings.poolListSeparator'));
    parts.push(item);
  });
  return parts;
}

function turnCount(gate: QueuedGate): number {
  return typeof gate.queuedActive === 'number'
    ? gate.queuedActive
    : (gate.queuedRunnerUpdate?.turns.length ?? 0);
}

/**
 * The queued page's explanation (board 2 ②): `studio-mac is updating to 0.1.254. It starts no new
 * work until 2 turns finish: A and B. This session starts right after.` The turns are parts the page
 * draws as links. A runner that names no release is "updating", and one with nothing left in flight
 * is about to restart, so the sentence about turns goes. A runner that is stopping says so, and the
 * session starts once it is back (board runner-stopping ①): `HPC is stopping. It starts no new work
 * until 2 turns finish: A and B. This session starts once HPC is back.`
 */
export function runnerUpdatingDescription(gate: QueuedGate, machine?: string | null, t?: TranslateFn): RunnerUpdatingPart[] {
  const tr = pickT(t);
  const name = machine?.trim();
  const who = name || tr('settings.runnerUpdatingTheRunner');
  const stopping = isRunnerStopping(gate);
  const version = gate.queuedRunnerUpdate?.targetVersion;
  const parts: RunnerUpdatingPart[] = [
    stopping
      ? tr('settings.runnerUpdatingStoppingLead', { who })
      : version
        ? tr('settings.runnerUpdatingToVersionLead', { who, version })
        : tr('settings.runnerUpdatingBareLead', { who }),
  ];
  const count = turnCount(gate);
  if (count > 0) {
    parts.push(
      tr('settings.runnerUpdatingStartsNoNewWork', { turns: turnsFinish(count, tr) }),
      ...namedTurns(gate, tr),
      tr('settings.runnerUpdatingTurnsEnd'),
    );
  }
  parts.push(
    stopping
      ? tr('settings.runnerUpdatingSessionStartsOnceBack', { who: name || tr('settings.runnerUpdatingIt') })
      : tr('settings.runnerUpdatingSessionStartsRightAfter'),
  );
  return parts;
}

/**
 * The popover a queued message's `runner updating` tag opens (board 2 ⑤): `studio-mac starts no new
 * turns until 2 turns finish, then updates to 0.1.254. This message is sent right after.` The wait
 * follows on its own line (runnerUpdatingWaited).
 */
export function runnerUpdatingMessageText(gate: QueuedGate, machine?: string | null, t?: TranslateFn): string {
  const tr = pickT(t);
  const who = machine?.trim() || tr('settings.runnerUpdatingTheRunner');
  const count = turnCount(gate);
  if (isRunnerStopping(gate)) {
    return count > 0
      ? tr('settings.runnerUpdatingMessageStopsAfterTurns', { who, turns: turnsFinish(count, tr) })
      : tr('settings.runnerUpdatingMessageStopsNow', { who });
  }
  const version = gate.queuedRunnerUpdate?.targetVersion;
  if (count > 0) {
    return version
      ? tr('settings.runnerUpdatingMessageUpdatesToAfterTurns', { who, turns: turnsFinish(count, tr), version })
      : tr('settings.runnerUpdatingMessageUpdatesAfterTurns', { who, turns: turnsFinish(count, tr) });
  }
  return version
    ? tr('settings.runnerUpdatingMessageUpdatesToNow', { who, version })
    : tr('settings.runnerUpdatingMessageUpdatesNow', { who });
}

/** `Waiting 38 min`, from the gate's clock; null when the server sent none it can be read from. */
export function runnerUpdatingWaited(gate: QueuedGate, now: number, t?: TranslateFn): string | null {
  const tr = pickT(t);
  const since = gate.queuedRunnerUpdate?.since;
  if (!since) return null;
  const at = Date.parse(since);
  if (!Number.isFinite(at) || at > now) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return tr('settings.runnerUpdatingWaitingLessThanMinute');
  if (minutes < 60) return tr('settings.runnerUpdatingWaitingMinutes', { minutes: String(minutes) });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest
    ? tr('settings.runnerUpdatingWaitingHoursMinutes', { hours: String(hours), minutes: String(rest) })
    : tr('settings.runnerUpdatingWaitingHours', { hours: String(hours) });
}

/** The parts as one plain line, for the places that draw no links (the one-line transcript note). */
export function runnerUpdatingPlain(parts: readonly RunnerUpdatingPart[]): string {
  return parts.map((p) => (typeof p === 'string' ? p : p.title)).join('');
}

/** Whether the transcript's queue notice should be visible at this instant. A missing reason is
 *  also delayed: it is commonly the detail-first frame before the authoritative list row arrives,
 *  and an old payload has not proved there is a real gate worth flashing immediately. */
export function queuedNoticeVisible(
  gate: QueuedGate | null | undefined,
  delayedVisible: boolean,
): boolean {
  return gate?.queuedReason != null || delayedVisible;
}

/**
 * Why this session has not started, in the user's terms.
 *
 * The server names the gate, because only it can: a session can sit queued while the runner it
 * belongs to is half idle — its own run is full, or the batch it was dispatched with is — and
 * from one workspace's page of the list there is no way to tell. Falls back to the runner-capacity
 * reading for payloads from a server that predates the field.
 */
export function pendingSlotDescription(
  active: number,
  maxConcurrent?: number | null,
  gate?: QueuedGate | null,
  /** The runner's name, which the runner_updating sentence opens with. */
  machine?: string | null,
  t: TranslateFn = englishT,
): string {
  const starts = t('projects.runnerSlotStarts');
  const counted =
    typeof gate?.queuedActive === 'number' && typeof gate?.queuedLimit === 'number'
      ? { active: String(gate.queuedActive), limit: String(gate.queuedLimit) }
      : null;
  switch (gate?.queuedReason) {
    case 'tree_at_capacity':
      // Deliberately says "run", not "tree": the user started one piece of work that spawned
      // helpers, and that whole thing is what is full — not the machine.
      return counted ? t('projects.runnerSlotTreeFullCount', counted) : t('projects.runnerSlotTreeFull');
    case 'batch_at_capacity':
      return counted ? t('projects.runnerSlotBatchFullCount', counted) : t('projects.runnerSlotBatchFull');
    case 'runner_at_capacity':
      return counted ? t('projects.runnerSlotRunnerFullCount', counted) : t('projects.runnerSlotRunnerFull');
    case 'runner_offline':
      // Named first by the server because it subsumes the rest: no count explains anything
      // while nothing is polling for work. This is the one queued state with an action
      // attached, and it used to read as "waiting for a free slot" on an idle machine.
      return t('projects.runnerSlotOffline');
    case 'runner_updating':
      // Second only to offline, for the same reason: a draining runner claims nothing, so no count
      // explains the wait. The queued page draws the turns as links (runnerUpdatingDescription).
      return runnerUpdatingPlain(runnerUpdatingDescription(gate!, machine, t));
    case 'worktree_op_pending':
      return t('projects.runnerSlotGitWait');
    // A GitHub workspace's clone (docs/github-workspace-design.md §6): the claim's own gate, named before capacity.
    case 'WORKSPACE_CLONING':
      return t('projects.runnerSlotCloneStarts');
    case 'WORKSPACE_CLONE_FAILED':
      return t('projects.runnerCloneFailedWait');
    // Keep Free (the claim's gate on a session that has never run): lifts when the runner reports space above its floor.
    case 'disk_below_floor':
      return t('projects.runnerDiskLowWait');
    case 'runner_memory_low':
      return t('projects.runnerMemoryLowWait');
    case 'runner_disk_busy':
      return t('projects.runnerDiskBusyWait');
    // The server checked every gate and found none: nothing is contended, it simply has not been
    // picked up yet — normally one long-poll round trip. See queuedTitle for why this may not
    // collapse into the `undefined` case below.
    case null:
      return t('projects.runnerSlotPickup');
  }
  // Only a payload from a server that predates queuedReason reaches here, where the absence says
  // "not reported" rather than "not gated" and the old local capacity reading is all there is.
  return typeof maxConcurrent === 'number' && maxConcurrent > 0 && active >= maxConcurrent
    ? t('projects.runnerSlotRunnerFullCount', { active: String(active), limit: String(maxConcurrent) })
    : starts;
}

/**
 * The headline for a queued session. "Waiting for a free slot" only when a slot is what it is
 * actually waiting for.
 *
 * `null` and `undefined` are different answers and neither may be folded into the other: null is
 * the server saying it checked and found no gate, while undefined is a server too old to have
 * been asked. Only the first can be reported as a plain queue; the second keeps the capacity
 * wording it has always had, because there is nothing better to say about it.
 */
export function queuedTitle(gate?: QueuedGate | null, managedOfflineLabel?: string | null, t: TranslateFn = englishT): string {
  switch (gate?.queuedReason) {
    case 'runner_offline':
      return managedOfflineLabel || t('common.runnerOffline');
    case 'runner_updating':
      return runnerUpdatingTitle(gate, t);
    case 'worktree_op_pending':
      return t('projects.runnerGitWaitTitle');
    case 'WORKSPACE_CLONING':
      return t('projects.runnerCloneWaitTitle');
    case 'WORKSPACE_CLONE_FAILED':
      return t('sessions.pickerMachineCloneFailed');
    case 'disk_below_floor':
      return t('projects.runnerDiskLow');
    case 'runner_memory_low':
      return t('projects.runnerMemoryLow');
    case 'runner_disk_busy':
      return t('projects.runnerDiskBusy');
    case null:
      return t('settings.runnerUpdatingQueued');
    default:
      // A full runner, run or batch names itself (board queued-card-runner-full ②); only a server too
      // old to name the gate keeps the slot wording.
      return isCapacityHeld(gate) ? capacityHeldTitle(gate!, t) : t('sessions.subagentWaitingForSlot');
  }
}

/** The short chip form of queuedTitle, for the session list. */
export function queuedLabel(gate?: QueuedGate | null, managedOfflineLabel?: string | null, t: TranslateFn = englishT): string {
  switch (gate?.queuedReason) {
    case 'runner_offline':
      return managedOfflineLabel || t('common.runnerOffline');
    case 'runner_updating':
      return runnerUpdatingTitle(gate, t);
    case 'WORKSPACE_CLONING':
      return t('projects.runnerCloneWaitTitle');
    case 'WORKSPACE_CLONE_FAILED':
      return t('sessions.pickerMachineCloneFailed');
    case 'disk_below_floor':
      return t('projects.runnerDiskLow');
    case 'runner_memory_low':
      return t('projects.runnerMemoryLow');
    case 'runner_disk_busy':
      return t('projects.runnerDiskBusy');
    case null:
      return t('settings.runnerUpdatingQueued');
    default:
      return isCapacityHeld(gate) ? capacityHeldTitle(gate!, t) : t('projects.runnerWaitingForSlotShort');
  }
}
