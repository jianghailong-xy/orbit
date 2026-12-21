import type { SessionSlotWait } from '@orbit/shared';
import type { QueuedGate } from './runnerSlots';
import { sessionRunStateOf, type SessionStateSource } from './sessionState';

/**
 * What a queued message says while a full runner, run or batch holds it (docs/mocks/queued-card-runner-full,
 * approved as recommended): `Queued · runner full` on each turn still waiting for its own turn, the way
 * `Queued · runner updating` is said (board queued-card-runner-updating), and a popover that counts how the
 * slots are taken. A runner counts a session against its maxConcurrent while it runs a turn OR while a
 * background job of its own still runs (src/runner-go/session_pool.go), so a runner can be full with fewer
 * turns than slots: the server reports those slots apart as queuedHeldByJobs.
 *
 * The native clients say the same words (OrbitKit QueuedCapacity, Android QueuedCapacity), held to this
 * file by their parity tests.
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

export const RUN_NOW = 'Run now';
export const RUN_NOW_FAILED = "Couldn't run now";

const ordinalRules = new Intl.PluralRules('en', { type: 'ordinal' });

export function runNowNote(
  gate: CapacityGate,
  machine: string | null | undefined,
  runnerActive?: number,
  runnerLimit?: number,
): string | null {
  if (!isCapacityHeld(gate)) return null;
  if (gate.runNowRefusal) return gate.runNowRefusal;
  if (gate.runNowAvailable !== true) return null;
  const runnerFull = gate.queuedReason === 'runner_at_capacity';
  const active = runnerFull ? gate.queuedActive ?? runnerActive : runnerActive;
  const limit = runnerFull ? gate.queuedLimit ?? runnerLimit : runnerLimit;
  if (active == null || limit == null) return 'Starts this turn now. The limit stays the same.';
  const next = active + 1;
  const category = ordinalRules.select(next);
  const suffix = category === 'one' ? 'st' : category === 'two' ? 'nd' : category === 'few' ? 'rd' : 'th';
  const where = machine?.trim() ? `on ${machine.trim()}` : 'on this runner';
  return `Starts it as the ${next}${suffix} session ${where}. This turn only; the limit stays ${limit}.`;
}

export function runningOverLimitTag({ active, limit }: RunningOverLimit): string {
  return `over limit · ${active}/${limit}`;
}

export function runningOverLimitHint({ runnerName }: RunningOverLimit): string {
  const runner = runnerName?.trim();
  return runner ? `Started over ${runner}'s limit by you` : "Started over the runner's limit by you";
}

export const RUNNER_FULL_TITLE = 'Runner full';
export const RUNNER_FULL_TAG = 'runner full';
export const RUN_FULL_TITLE = 'Run full';
export const RUN_FULL_TAG = 'run full';
export const BATCH_FULL_TITLE = 'Batch full';
export const BATCH_FULL_TAG = 'batch full';
/**
 * The session list's line for any of the three (board session-row-runner-full, owner's pick C): what
 * the row is doing in plain words. The row's own time already counts the wait (lastTurnAt is when it
 * went PENDING), so the line adds no clock; which gate is full is the row's tooltip, where there is one.
 */
export const CAPACITY_HELD_LINE = 'Waiting for a free slot';

/**
 * Held by a full runner, the one gate a workspace row and a folder row show (board docs/mocks/queue-on-folder-and-workspace,
 * owner took every recommendation 2026-12-03): a run or batch limit is the project's to show, not the machine's.
 */
export const heldByFullRunner = (gate?: QueuedGate | null): boolean => gate?.queuedReason === 'runner_at_capacity';

/** The waiting clock's words: `2 sessions waiting for a free slot · orbit-ws01 is full`. */
export function waitingMarkHint(count: number, machine?: string | null): string {
  const who = machine?.trim();
  const sessions = `${count} ${count === 1 ? 'session' : 'sessions'} waiting for a free slot`;
  return who ? `${sessions} · ${who} is full` : sessions;
}

/** The list header's chip: `2 waiting`. The board's `Full · ` came off so the workspace's name keeps its room in a
 *  narrow column. */
export const waitingChipText = (count: number): string => `${count} waiting`;

/** What the list header's chip counts in one workspace: every row drawn with the waiting clock. */
export interface WaitingTally {
  /** Queued turns, any reason (the server's `queued`). */
  queued: number;
  /** Of `queued`, the ones a full runner holds (`capacityHeld`). */
  capacityHeld: number;
  /** Parked sessions whose sandboxes are all waiting for room (`sandboxQueued`); never also queued. */
  sandboxQueued: number;
}

export const WAITING_CHIP_TITLE = 'Waiting';
/** The chip popover's last line, under a full runner's slot count. */
export const WAITING_CHIP_SLOT_NOTE = 'Each starts as soon as a slot frees up.';

/** The chip's count: every queued session and every session whose sandbox waits for room. */
export const waitingTotal = (t: WaitingTally): number => t.queued + t.sandboxQueued;

/**
 * The chip popover's lines, one a reason, in the words each row says: `2 waiting for a free slot`, `1 queued`,
 * `1 sandbox waiting for room`. A reason with none is left out.
 */
export function waitingChipLines(t: WaitingTally): string[] {
  const slot = Math.min(t.capacityHeld, t.queued);
  const lines: string[] = [];
  if (slot > 0) lines.push(`${slot} waiting for a free slot`);
  if (t.queued - slot > 0) lines.push(`${t.queued - slot} queued`);
  if (t.sandboxQueued > 0) lines.push(`${t.sandboxQueued} sandbox waiting for room`);
  return lines;
}

/** The chip's accessible name: `3 sessions waiting: 1 waiting for a free slot, 2 queued`. */
export function waitingChipHint(t: WaitingTally): string {
  const total = waitingTotal(t);
  return `${total} ${total === 1 ? 'session' : 'sessions'} waiting: ${waitingChipLines(t).join(', ')}`;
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
export function capacityHeldTitle(gate: QueuedGate): string {
  switch (gate.queuedReason) {
    case 'tree_at_capacity':
      return RUN_FULL_TITLE;
    case 'batch_at_capacity':
      return BATCH_FULL_TITLE;
    default:
      return RUNNER_FULL_TITLE;
  }
}

/** The foot-row tag's words: `runner full`, `run full` or `batch full`. */
export function capacityHeldTag(gate: QueuedGate): string {
  switch (gate.queuedReason) {
    case 'tree_at_capacity':
      return RUN_FULL_TAG;
    case 'batch_at_capacity':
      return BATCH_FULL_TAG;
    default:
      return RUNNER_FULL_TAG;
  }
}

const sessions = (n: number) => (n === 1 ? '1 session' : `${n} sessions`);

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
export function capacityHeldMessageText(gate: CapacityGate, machine?: string | null): string {
  const { headline, split, when } = capacityHeldWords(gate, machine);
  return `${headline}${split ? `: ${split}` : ''}. This message is sent ${when}.`;
}

/** The sentence's three parts, which the popover lays out apart: `HPC is using all 16 slots`, the split, `as soon as …`. */
function capacityHeldWords(gate: CapacityGate, machine?: string | null): { headline: string; split: string | null; when: string } {
  if (gate.queuedReason === 'tree_at_capacity') {
    return { headline: `This run is already using all its slots${counted(gate)}`, split: null, when: 'as soon as one of its sessions finishes' };
  }
  if (gate.queuedReason === 'batch_at_capacity') {
    return { headline: `This batch is running its maximum${counted(gate)}`, split: null, when: 'as soon as one of its sessions finishes' };
  }
  const who = machine?.trim() || 'The runner';
  const active = gate.queuedActive;
  const limit = gate.queuedLimit;
  const held = gate.queuedHeldByJobs ?? 0;
  if (typeof active !== 'number' || typeof limit !== 'number') {
    return { headline: `${who} is using all its slots`, split: null, when: 'as soon as one frees up' };
  }
  if (held > 0) {
    const turns = Math.max(0, active - held);
    const running = turns === 1 ? '1 session is running a turn' : `${turns} sessions are running a turn`;
    return {
      // Over the limit after a Run now the slots are no longer all there is to count (docs/mocks/queued-run-now ③).
      headline: active > limit ? `${who} is running ${active} of ${sessions(limit)}` : `${who} is using all ${limit} slots`,
      split: `${running} and ${held} ${held === 1 ? 'holds' : 'hold'} a slot with a background job`,
      when: 'as soon as one frees up',
    };
  }
  return { headline: `${who} is running ${active} of ${sessions(limit)}`, split: null, when: 'as soon as one finishes' };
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

export function capacityHeldPop(gate: CapacityGate, machine?: string | null): CapacityHeldPop {
  const active = gate.queuedActive;
  const limit = gate.queuedLimit;
  const counted = typeof active === 'number' && typeof limit === 'number';
  const held = counted && gate.queuedReason === 'runner_at_capacity' ? Math.min(gate.queuedHeldByJobs ?? 0, active) : 0;
  const queuedAgents = gate.queuedReason === 'runner_at_capacity' ? Math.max(0, gate.queuedSubagents ?? 0) : 0;
  const meter = counted && limit > 0 ? { turns: active - held, jobs: held, limit } : null;
  const legend: string[] = [];
  if (meter && held > 0) {
    legend.push(`${meter.turns} running a turn`, held === 1 ? '1 background job' : `${held} background jobs`);
  }
  if (queuedAgents > 0) {
    legend.push(queuedAgents === 1 ? '1 agent waiting ahead in FIFO' : `${queuedAgents} agents waiting ahead in FIFO`);
  }
  const { headline, when } = capacityHeldWords(gate, machine);
  return { headline, meter, legend, when: `Sent ${when}.` };
}

/** The list row's tooltip: the popover's title, sentence and wait, one per line. */
export function capacityHeldHint(gate: CapacityGate, machine: string | null | undefined, now: number): string {
  const waited = capacityHeldWaited(gate, now);
  return [capacityHeldTitle(gate), capacityHeldMessageText(gate, machine), waited].filter(Boolean).join('\n');
}

/** `Waiting 15 min`, from when the session went PENDING; null with no clock to read. */
export function capacityHeldWaited(gate: CapacityGate, now: number): string | null {
  const at = gate.lastTurnAt ? Date.parse(gate.lastTurnAt) : NaN;
  if (!Number.isFinite(at) || at > now) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'Waiting less than a minute';
  if (minutes < 60) return `Waiting ${minutes} min`;
  const rest = minutes % 60;
  return `Waiting ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
}

/**
 * The popover's sentence said of a scheduled run waiting for its first turn (board scheduled-run-not-started ③):
 * `HPC is running 20 of 20 sessions. The run starts as soon as one finishes.`
 */
export function capacityHeldRunText(gate: CapacityGate, machine?: string | null): string {
  return capacityHeldMessageText(gate, machine).replace('This message is sent', 'The run starts');
}
