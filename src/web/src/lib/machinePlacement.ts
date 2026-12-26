import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];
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

export function waitedTitle(full: SkippedMachine, t: TranslateFn = englishT) {
  return t('projects.runnerWaitingForSlotOn', { machine: full.name });
}

export function waitedDescription(full: SkippedMachine & { fullSlots: number }, t: TranslateFn = englishT) {
  return t('projects.machineAllSlotsBusy', { slots: String(full.fullSlots), machine: full.name });
}

export const OTHER_MACHINES = englishT('projects.machineOthers');
export const MACHINE_SETTINGS = englishT('projects.machineSettings');
export const STARTED_ON = englishT('projects.machineStartedOn');

export function movedReason(full: SkippedMachine, t: TranslateFn = englishT) {
  return t('projects.machineSlotsBusy', { machine: full.name });
}

/** The moved line's hover: every machine passed over, with its reason. */
export function passedOverHint(passedOver: SkippedMachine[]) {
  return passedOver.map((row) => `${row.name}: ${row.reason}`).join('\n');
}
