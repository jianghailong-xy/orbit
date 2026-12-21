import { PENDING_SLOT_TITLE } from './runnerSlots';

/**
 * WHY A NEW SESSION WAITS ON A FULL MACHINE, OR WHY IT MOVED
 * =========================================================
 * When a workspace's first machine is full, a new session starts on the next machine that runs the same model;
 * if none can, it waits on the first. Either way the session records, at creation, the machines it did not start
 * on and why (`skippedMachines`), and the full one carries its slot count (`fullSlots`). These are the reasons that
 * held then, not live readings. Sessions never move after they start (prompt cache), so this only describes a new
 * session's first turn.
 */
export interface SkippedMachine {
  machineId: string;
  runnerId: string;
  name: string;
  reason: string;
  /** Set on the machine whose slots were all busy: how many it has. */
  fullSlots?: number;
}

export type MachinePlacementStory =
  | { kind: 'waited'; full: SkippedMachine & { fullSlots: number }; others: SkippedMachine[] }
  | { kind: 'moved'; full: SkippedMachine & { fullSlots: number }; passedOver: SkippedMachine[] };

interface PlacedSession {
  workspaceMachineId?: string | null;
  skippedMachines?: SkippedMachine[] | null;
}

export function machinePlacementStory(session: PlacedSession | null | undefined): MachinePlacementStory | null {
  const skipped = Array.isArray(session?.skippedMachines) ? session.skippedMachines : [];
  const full = skipped.find((row): row is SkippedMachine & { fullSlots: number } => typeof row.fullSlots === 'number');
  if (!session?.workspaceMachineId || !full) return null;
  return full.machineId === session.workspaceMachineId
    ? { kind: 'waited', full, others: skipped.filter((row) => row !== full) }
    : { kind: 'moved', full, passedOver: skipped };
}

export function waitedTitle(full: SkippedMachine) {
  return `${PENDING_SLOT_TITLE} on ${full.name}`;
}

export function waitedDescription(full: SkippedMachine & { fullSlots: number }) {
  return `All ${full.fullSlots} of ${full.name}'s slots were busy, and no other machine in this workspace could start it.`;
}

export const OTHER_MACHINES = 'Other machines';
export const MACHINE_SETTINGS = 'Machine settings';
export const STARTED_ON = 'Started on';

export function movedReason(full: SkippedMachine) {
  return `${full.name}'s slots were all busy`;
}

/** The moved line's hover: every machine passed over, with its reason. */
export function passedOverHint(passedOver: SkippedMachine[]) {
  return passedOver.map((row) => `${row.name}: ${row.reason}`).join('\n');
}
