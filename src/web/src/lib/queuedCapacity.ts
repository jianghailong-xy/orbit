import { t as englishT, type createTranslator, type SessionSlotWait } from '@orbit/shared';
import type { QueuedGate } from './runnerSlots';
import { sessionRunStateOf, type SessionStateSource } from './sessionState';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * What a queued message says while a full runner, run or batch holds it (docs/mocks/queued-card-runner-full,
 * approved as recommended): `Queued · runner full` on each turn still waiting for its own turn, the way
 * `Queued · runner updating` is said (board queued-card-runner-updating), and a popover that counts how the
 * slots are taken. A runner counts a session against its maxConcurrent while it runs a turn OR while a
 * background job of its own still runs (src/runner-go/session_pool.go), so a runner can be full with fewer
 * turns than slots: the server reports those slots apart as queuedHeldByJobs.
 *
 * The native clients say the same words by the same catalog keys (OrbitKit QueuedCapacity, Android
 * QueuedCapacity), held to this file by their parity tests.
 */

/** The gate, with the slots background jobs hold and the clock the wait counts from. */
export interface CapacityGate extends QueuedGate {
  /** Of queuedActive, the slots background jobs hold; beside runner_at_capacity only. */
  queuedHeldByJobs?: number | null;
  /** SubAgents waiting ahead in FIFO on the full runner; beside runner_at_capacity only. */
  queuedSubagents?: number | null;
  /** When the session went PENDING: the wait's clock. */
  lastTurnAt?: string | null;
  runNowAvailable?: boolean;
  runNowRefusal?: string | null;
}

export interface RunningOverLimit {
  active: number;
  limit: number;
  runnerName: string | null;
}

export const RUN_NOW = englishT('sessions.transcriptCapacityRunNow');
export const RUN_NOW_FAILED = englishT('sessions.transcriptCapacityRunNowFailed');

const ordinalRules = new Intl.PluralRules('en', { type: 'ordinal' });
const ORDINAL_KEYS = {
  one: 'sessions.transcriptOrdinalSt',
  two: 'sessions.transcriptOrdinalNd',
  few: 'sessions.transcriptOrdinalRd',
  other: 'sessions.transcriptOrdinalTh',
} as const;

/** `17th` in English; the bare number where a language writes the ordinal into its sentence. */
function ordinal(n: number, t: TranslateFn): string {
  const category = ordinalRules.select(n);
  return t(ORDINAL_KEYS[category === 'one' || category === 'two' || category === 'few' ? category : 'other'], { count: String(n) });
}

export function runNowNote(
  gate: CapacityGate,
  machine: string | null | undefined,
  runnerActive?: number,
  runnerLimit?: number,
  t: TranslateFn = englishT,
): string | null {
  if (!isCapacityHeld(gate)) return null;
  if (gate.runNowRefusal) return gate.runNowRefusal;
  if (gate.runNowAvailable !== true) return null;
  const runnerFull = gate.queuedReason === 'runner_at_capacity';
  const active = runnerFull ? gate.queuedActive ?? runnerActive : runnerActive;
  const limit = runnerFull ? gate.queuedLimit ?? runnerLimit : runnerLimit;
  if (active == null || limit == null) return t('sessions.transcriptCapacityStartsNow');
  const says = { ordinal: ordinal(active + 1, t), limit: String(limit) };
  const where = machine?.trim();
  return where ? t('sessions.transcriptCapacityStartsAsOn', { ...says, machine: where }) : t('sessions.transcriptCapacityStartsAs', says);
}

export function runningOverLimitTag({ active, limit }: RunningOverLimit, t: TranslateFn = englishT): string {
  return t('sessions.transcriptCapacityOverLimit', { active: String(active), limit: String(limit) });
}

export function runningOverLimitHint({ runnerName }: RunningOverLimit, t: TranslateFn = englishT): string {
  const runner = runnerName?.trim();
  return runner ? t('sessions.transcriptCapacityStartedOverOn', { runner }) : t('sessions.transcriptCapacityStartedOver');
}

/**
 * The session list's line for any of the three (board session-row-runner-full, owner's pick C): what
 * the row is doing in plain words. The row's own time already counts the wait (lastTurnAt is when it
 * went PENDING), so the line adds no clock; which gate is full is the row's tooltip, where there is one.
 */
export const CAPACITY_HELD_LINE = englishT('sessions.subagentWaitingForSlot');

/**
 * Held by a full runner, the one gate a workspace row and a folder row show (board docs/mocks/queue-on-folder-and-workspace,
 * owner took every recommendation 2026-12-03): a run or batch limit is the project's to show, not the machine's.
 */
export const heldByFullRunner = (gate?: QueuedGate | null): boolean => gate?.queuedReason === 'runner_at_capacity';

/** The waiting clock's words: `2 sessions waiting for a free slot · orbit-ws01 is full`. */
export function waitingMarkHint(count: number, machine?: string | null, t: TranslateFn = englishT): string {
  const who = machine?.trim();
  const sessions = t('sessions.folderHeldByFullRunner', { count });
  return who ? `${sessions} · ${t('sessions.transcriptCapacityMachineFull', { machine: who })}` : sessions;
}

/** The list header's chip: `2 waiting`. The board's `Full · ` came off so the workspace's name keeps its room in a
 *  narrow column. */
export const waitingChipText = (count: number, t: TranslateFn = englishT): string =>
  t('sessions.transcriptCapacityWaiting', { count: String(count) });

/** What the list header's chip counts in one workspace: every row drawn with the waiting clock. */
export interface WaitingTally {
  /** Queued turns, any reason (the server's `queued`). */
  queued: number;
  /** Of `queued`, the ones a full runner holds (`capacityHeld`). */
  capacityHeld: number;
  /** Parked sessions whose sandboxes are all waiting for room (`sandboxQueued`); never also queued. */
  sandboxQueued: number;
}

export const WAITING_CHIP_TITLE = englishT('sessions.transcriptCapacityWaitingTitle');
/** The chip popover's last line, under a full runner's slot count. */
export const WAITING_CHIP_SLOT_NOTE = englishT('sessions.transcriptCapacitySlotNote');

/** The chip's count: every queued session and every session whose sandbox waits for room. */
export const waitingTotal = (t: WaitingTally): number => t.queued + t.sandboxQueued;

/**
 * The chip popover's lines, one a reason, in the words each row says: `2 waiting for a free slot`, `1 queued`,
 * `1 sandbox waiting for room`. A reason with none is left out.
 */
export function waitingChipLines(tally: WaitingTally, t: TranslateFn = englishT): string[] {
  const slot = Math.min(tally.capacityHeld, tally.queued);
  const lines: string[] = [];
  if (slot > 0) lines.push(t('sessions.transcriptCapacityWaitingSlots', { count: String(slot) }));
  if (tally.queued - slot > 0) lines.push(t('sessions.displayCountQueued', { count: String(tally.queued - slot) }));
  if (tally.sandboxQueued > 0) lines.push(t('sessions.transcriptCapacityWaitingSandboxes', { count: String(tally.sandboxQueued) }));
  return lines;
}

/** The chip's accessible name: `3 sessions waiting: 1 waiting for a free slot, 2 queued`. */
export function waitingChipHint(tally: WaitingTally, t: TranslateFn = englishT): string {
  const lines = waitingChipLines(tally, t).join(t('sessions.transcriptListSeparator'));
  return t('sessions.transcriptCapacitySessionsWaiting', { count: waitingTotal(tally), lines });
}

/** A claimed session as the runner keeps it waiting for its slot (enginePhase `waiting_for_slot`). */
export interface SlotWaitSource extends SessionStateSource {
  enginePhase?: string | null;
  enginePhaseSince?: string | null;
  runClaimedAt?: string | null;
  slotWait?: SessionSlotWait | null;
}

/**
 * The full runner's gate for a claimed session it keeps waiting for a slot: a full runner gives such a claim back, and
 * the session waits queued behind it (runner_at_capacity); the claim it could not give back — a message already handed
 * out under it, another process's lease — is named instead (enginePhase `waiting_for_slot`, with the runner's counts).
 * Either way it is the same wait, so it is said in the same words, by the same tag: `Queued · runner full`, the
 * popover's counts and "This message is sent as soon as one frees up." Null for every other session.
 */
export function slotWaitGate(session?: SlotWaitSource | null): CapacityGate | null {
  if (!session || session.enginePhase !== 'waiting_for_slot' || sessionRunStateOf(session) !== 'RUNNING') return null;
  const counts = session.slotWait;
  return {
    queuedReason: 'runner_at_capacity',
    queuedActive: counts?.active ?? null,
    queuedLimit: counts?.limit ?? null,
    queuedHeldByJobs: counts?.heldByJobs ?? null,
    queuedSubagents: counts?.queuedSubagents ?? null,
    lastTurnAt: session.enginePhaseSince ?? session.runClaimedAt ?? null,
  };
}

/** Whether a full runner, run or batch holds this queued session. */
export function isCapacityHeld(gate?: QueuedGate | null): boolean {
  const reason = gate?.queuedReason;
  return reason === 'runner_at_capacity' || reason === 'tree_at_capacity' || reason === 'batch_at_capacity';
}

/** The popover's title: `Runner full`, `Run full` or `Batch full`. */
export function capacityHeldTitle(gate: QueuedGate, t: TranslateFn = englishT): string {
  switch (gate.queuedReason) {
    case 'tree_at_capacity':
      return t('sessions.transcriptCapacityRunFull');
    case 'batch_at_capacity':
      return t('sessions.transcriptCapacityBatchFull');
    default:
      return t('sessions.transcriptCapacityRunnerFull');
  }
}

/** The foot-row tag's words: `runner full`, `run full` or `batch full`. */
export function capacityHeldTag(gate: QueuedGate, t: TranslateFn = englishT): string {
  switch (gate.queuedReason) {
    case 'tree_at_capacity':
      return t('sessions.transcriptCapacityRunFullTag');
    case 'batch_at_capacity':
      return t('sessions.transcriptCapacityBatchFullTag');
    default:
      return t('sessions.transcriptCapacityRunnerFullTag');
  }
}

/** `(13/13)`, or nothing where the server sent no numbers. */
function counted(gate: QueuedGate): string {
  return typeof gate.queuedActive === 'number' && typeof gate.queuedLimit === 'number'
    ? ` (${gate.queuedActive}/${gate.queuedLimit})`
    : '';
}

/**
 * The popover's sentence (board ③ and ⑤): `HPC is using all 16 slots: 10 sessions are running a turn and
 * 6 hold a slot with a background job. This message is sent as soon as one frees up.` Without slots held
 * by a job (or from a runner too old to report them): `HPC is running 16 of 16 sessions. This message is
 * sent as soon as one finishes.`
 */
export function capacityHeldMessageText(gate: CapacityGate, machine?: string | null, t: TranslateFn = englishT): string {
  return capacityHeldSentence(gate, machine, (when) => t('sessions.transcriptCapacityMessageSent', { when }), t);
}

/** Why it waits, then `then`: what happens when a slot frees. */
function capacityHeldSentence(gate: CapacityGate, machine: string | null | undefined, then: (when: string) => string, t: TranslateFn): string {
  const { headline, split, when } = capacityHeldWords(gate, machine, t);
  return split
    ? t('sessions.transcriptCapacitySentenceSplit', { headline, split, then: then(when) })
    : t('sessions.transcriptCapacitySentence', { headline, then: then(when) });
}

/** The sentence's three parts, which the popover lays out apart: `HPC is using all 16 slots`, the split, `as soon as …`. */
function capacityHeldWords(
  gate: CapacityGate,
  machine: string | null | undefined,
  t: TranslateFn,
): { headline: string; split: string | null; when: string } {
  if (gate.queuedReason === 'tree_at_capacity' || gate.queuedReason === 'batch_at_capacity') {
    const key = gate.queuedReason === 'tree_at_capacity' ? 'sessions.transcriptCapacityRunSlots' : 'sessions.transcriptCapacityBatchMax';
    return { headline: t(key, { counts: counted(gate) }), split: null, when: t('sessions.transcriptCapacityWhenSessionFinishes') };
  }
  const who = machine?.trim() || t('sessions.transcriptCapacityTheRunner');
  const active = gate.queuedActive;
  const limit = gate.queuedLimit;
  const held = gate.queuedHeldByJobs ?? 0;
  if (typeof active !== 'number' || typeof limit !== 'number') {
    return { headline: t('sessions.transcriptCapacityAllSlots', { who }), split: null, when: t('sessions.transcriptCapacityWhenFrees') };
  }
  const runningOf = t('sessions.transcriptCapacityRunningOf', { who, active: String(active), limit });
  if (held > 0) {
    return {
      // Over the limit after a Run now the slots are no longer all there is to count (docs/mocks/queued-run-now ③).
      headline: active > limit ? runningOf : t('sessions.transcriptCapacityAllSlotsOf', { who, limit: String(limit) }),
      split: t('sessions.transcriptCapacitySplit', { turns: Math.max(0, active - held), held }),
      when: t('sessions.transcriptCapacityWhenFrees'),
    };
  }
  return { headline: runningOf, split: null, when: t('sessions.transcriptCapacityWhenFinishes') };
}

/** The slots a full gate counts, as the popover's meter draws them; one segment a slot, plus one a session over the limit. */
export interface SlotMeter {
  turns: number;
  jobs: number;
  limit: number;
}

/**
 * The popover, in the order the owner picked (docs/mocks/runner-full-popover ④): the count as a headline, a
 * slot meter with its legend, then when the message is sent. The list row's tooltip keeps the one-sentence
 * capacityHeldMessageText.
 */
export interface CapacityHeldPop {
  headline: string;
  meter: SlotMeter | null;
  /** `8 running a turn`, `4 background jobs`; empty where no job holds a slot (the meter is then one colour). */
  legend: string[];
  when: string;
}

export function capacityHeldPop(gate: CapacityGate, machine?: string | null, t: TranslateFn = englishT): CapacityHeldPop {
  const active = gate.queuedActive;
  const limit = gate.queuedLimit;
  const counted = typeof active === 'number' && typeof limit === 'number';
  const held = counted && gate.queuedReason === 'runner_at_capacity' ? Math.min(gate.queuedHeldByJobs ?? 0, active) : 0;
  const queuedAgents = gate.queuedReason === 'runner_at_capacity' ? Math.max(0, gate.queuedSubagents ?? 0) : 0;
  const meter = counted && limit > 0 ? { turns: active - held, jobs: held, limit } : null;
  const legend: string[] = [];
  if (meter && held > 0) {
    legend.push(t('sessions.transcriptCapacityRunningTurn', { count: String(meter.turns) }), t('sessions.exchangeKindJob', { count: held }));
  }
  if (queuedAgents > 0) {
    legend.push(t('sessions.transcriptCapacityAgentsAhead', { count: queuedAgents }));
  }
  const { headline, when } = capacityHeldWords(gate, machine, t);
  return { headline, meter, legend, when: t('sessions.transcriptCapacitySent', { when }) };
}

/** The list row's tooltip: the popover's title, sentence and wait, one per line. */
export function capacityHeldHint(gate: CapacityGate, machine: string | null | undefined, now: number, t: TranslateFn = englishT): string {
  const waited = capacityHeldWaited(gate, now, t);
  return [capacityHeldTitle(gate, t), capacityHeldMessageText(gate, machine, t), waited].filter(Boolean).join('\n');
}

/** `Waiting 15 min`, from when the session went PENDING; null with no clock to read. */
export function capacityHeldWaited(gate: CapacityGate, now: number, t: TranslateFn = englishT): string | null {
  const at = gate.lastTurnAt ? Date.parse(gate.lastTurnAt) : NaN;
  if (!Number.isFinite(at) || at > now) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return t('settings.runnerUpdatingWaitingLessThanMinute');
  if (minutes < 60) return t('settings.runnerUpdatingWaitingMinutes', { minutes: String(minutes) });
  const rest = minutes % 60;
  const hours = String(Math.floor(minutes / 60));
  return rest
    ? t('settings.runnerUpdatingWaitingHoursMinutes', { hours, minutes: String(rest) })
    : t('settings.runnerUpdatingWaitingHours', { hours });
}

/**
 * The popover's sentence said of a scheduled run waiting for its first turn (board scheduled-run-not-started ③):
 * `HPC is running 20 of 20 sessions. The run starts as soon as one finishes.`
 */
export function capacityHeldRunText(gate: CapacityGate, machine?: string | null, t: TranslateFn = englishT): string {
  return capacityHeldSentence(gate, machine, (when) => t('sessions.transcriptCapacityRunStarts', { when }), t);
}
