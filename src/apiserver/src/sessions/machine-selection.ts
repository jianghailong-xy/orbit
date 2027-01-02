import { ConflictException, type HttpException } from '@nestjs/common';

import { diskBelowFloor } from '../common/runner-disk-gate';
import { forkRefusalBody } from '../tasks/task-fork';

interface Machine {
  id: string;
  runnerId: string;
  position: number;
  createdAt: Date;
  schedulingMode: 'AUTO' | 'MANUAL';
  runner: { name: string; displayName: string | null };
}

export interface MachinePlacement {
  machineId?: string;
  assignedRunnerId?: string;
  forkRunnerId?: string;
  /** The only machine that has the unlanded commit this verification checks. */
  subjectRunner?: { id: string; name: string };
  taskId?: string;
  /** The silent runner a lost run is being replaced from: never a candidate for its replacement. */
  silentRunnerId?: string;
  /** Only an explicit pick at the owner's create door can use a manual machine. */
  ownerPick: boolean;
}

export function runnerNotAttached() {
  return new ConflictException({ code: 'RUNNER_NOT_ATTACHED', message: 'That machine is not attached to this workspace.' });
}

export function forkRunnerNotAttached() {
  return new ConflictException({ code: 'FORK_RUNNER_NOT_ATTACHED', message: 'The machine holding this fork is no longer attached to the workspace.' });
}

export function subjectRunnerRequired(name: string) {
  return new ConflictException({
    code: 'SUBJECT_RUNNER_REQUIRED',
    message: `The commit this task verifies has not landed, and it is only on ${name}, where the task that made it ran. `
      + `Run this task in a workspace on ${name}, or land that commit first.`,
  });
}

export function machineManualOnly(name: string) {
  return new ConflictException({ code: 'MACHINE_MANUAL_ONLY', message: `${name} is set to manual-only and cannot be scheduled by an agent.` });
}

/** A lost run is not replaced on the runner that went silent: with nowhere else to start, it waits for that runner. */
export function lostRunnerStillSilent() {
  return new ConflictException({
    code: 'LOST_RUNNER_STILL_SILENT',
    message: 'The runner this run was on is still not answering, and no other machine of this workspace can start it now. '
      + 'The same session resumes when the runner is back.',
  });
}

function priority(a: Machine, b: Machine): number {
  return a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id, 'en');
}

/**
 * Constrain the active rows of one owned workspace before reading any machine-specific seed, route or account.
 * `excluded` are those among them that take no work of this person's, each with why.
 */
export function workspaceMachineCandidates<M extends Machine>(
  active: readonly M[], placement: MachinePlacement, excluded: readonly { machine: M; refusal: HttpException }[] = [],
): M[] {
  const { machineId, assignedRunnerId, forkRunnerId, subjectRunner } = placement;
  const onlyRunnerId = forkRunnerId ?? subjectRunner?.id;
  const explicit = machineId || assignedRunnerId;
  const target = explicit && active.find(m => (!machineId || m.id === machineId) && (!assignedRunnerId || m.runnerId === assignedRunnerId));
  if (forkRunnerId && !active.some(m => m.runnerId === forkRunnerId)) {
    throw forkRunnerNotAttached();
  }
  if (subjectRunner && !active.some(m => m.runnerId === subjectRunner.id)) throw subjectRunnerRequired(subjectRunner.name);
  if (explicit && !target) throw runnerNotAttached();
  const barred = excluded.find(row => (target ? row.machine === target : row.machine.runnerId === onlyRunnerId));
  if (barred) throw barred.refusal;
  if (target) {
    if (forkRunnerId && target.runnerId !== forkRunnerId) {
      throw new ConflictException(forkRefusalBody(
        'FORK_SOURCE_NOT_REACHABLE',
        "this task starts from a session's snapshot, which exists only on the machine that session ran on, and this "
          + 'run would be placed on another machine. Assign the task to a workspace on that machine.',
        { taskId: placement.taskId ?? null, forkRunnerId, runnerId: target.runnerId },
      ));
    }
    if (subjectRunner && target.runnerId !== subjectRunner.id) throw subjectRunnerRequired(subjectRunner.name);
    if (target.schedulingMode === 'MANUAL' && !placement.ownerPick) {
      throw machineManualOnly(target.runner.displayName || target.runner.name);
    }
    return [target];
  }
  const automatic = active.filter(m => m.schedulingMode === 'AUTO' && (!onlyRunnerId || m.runnerId === onlyRunnerId)
    && !excluded.some(row => row.machine === m));
  const candidates = automatic.filter(m => m.runnerId !== placement.silentRunnerId);
  if (automatic.length && !candidates.length) throw lostRunnerStillSilent();
  if (!candidates.length) {
    if (excluded.length) throw excluded[0].refusal;
    throw new ConflictException({ code: 'WORKSPACE_NO_MACHINE', message: 'This workspace has no machine available for automatic selection.' });
  }
  return candidates.sort(priority);
}

export interface MachineReadiness {
  online: boolean;
  wakeable: boolean;
  cloneState: string | null;
  workDirFreeBytes: bigint | null;
  minFreeDiskMb: number | null;
  /** What it would wait with for a login of its requester's (providers/runner-logins.ts), if it has none there. */
  noLogin: string | null;
  accountDeferred: boolean;
  modelMissing: boolean;
}

/** Cloning takes precedence over other queued work only when it is the sole hold. */
export function assessMachineReadiness(facts: MachineReadiness): { pass: 1 | 2 | 3; reason: string } {
  if (!facts.online && !facts.wakeable) return { pass: 3, reason: 'The runner is offline.' };
  if (facts.cloneState === 'FAILED') return { pass: 3, reason: 'The checkout failed to clone.' };
  if (diskBelowFloor(facts.workDirFreeBytes, facts.minFreeDiskMb)) {
    return { pass: 3, reason: `The checkout has less free disk space than the runner's Keep Free setting (${facts.minFreeDiskMb} MiB).` };
  }
  if (facts.noLogin) return { pass: 3, reason: facts.noLogin };
  if (facts.accountDeferred) return { pass: 3, reason: 'Waiting for a provider account or quota to become available.' };
  if (facts.modelMissing) return { pass: 3, reason: 'The requested model is missing from this runner’s catalog.' };
  if (facts.cloneState === 'PENDING' || facts.cloneState === 'CLONING') {
    return { pass: 2, reason: 'Waiting for the checkout to clone' };
  }
  return { pass: 1, reason: 'Ready to start' };
}

export type MachineAssessment<T> =
  | { machine: Machine; pass: 1 | 2 | 3; start: T }
  | { machine: Machine; refusal: HttpException };

export function refusalDetail({ machine, refusal }: { machine: Machine; refusal: HttpException }) {
  const response = refusal.getResponse();
  const body = (typeof response === 'object' ? response : {}) as Record<string, unknown>;
  const action = body.action ?? body.signIn ?? body.requiredAction;
  const reason = body.message ?? refusal.message;
  // Older runner gates put their repair code at the beginning of the message (e.g. DSH_NOT_INSTALLED).
  const legacyCode = typeof reason === 'string' ? /^([A-Z][A-Z_0-9]+):/.exec(reason)?.[1] : undefined;
  return {
    machineId: machine.id, runnerId: machine.runnerId, name: machine.runner.displayName || machine.runner.name,
    code: body.code ?? legacyCode ?? 'MACHINE_UNAVAILABLE', reason,
    ...(action === undefined ? {} : { action }),
  };
}

/** Choose among resolved machines by pass, then by the workspace's stable priority. `excluded` were never candidates. */
export function selectWorkspaceMachine<T>(
  assessed: readonly MachineAssessment<T>[], excluded: readonly { machine: Machine; refusal: HttpException }[] = [],
): T {
  let queued: { pass: 2 | 3; start: T } | undefined;
  const hard = [];
  for (const entry of [...assessed].sort((a, b) => priority(a.machine, b.machine))) {
    if ('refusal' in entry) hard.push(entry);
    else if (entry.pass === 1) return entry.start;
    else if (!queued || entry.pass < queued.pass) queued = { pass: entry.pass, start: entry.start };
  }
  if (queued) return queued.start;
  if (hard.length === 1 && !excluded.length) throw hard[0].refusal;
  if (!hard.length) throw new Error('machine selection requires an assessed candidate');
  const first = hard[0].refusal.getResponse();
  const primary = refusalDetail(hard[0]);
  const machines = hard.concat(excluded).sort((a, b) => priority(a.machine, b.machine)).map(refusalDetail);
  throw new ConflictException({
    ...(typeof first === 'object' ? first : { message: first }),
    statusCode: 409, error: 'NO_MATCHING_MACHINE', code: primary.code,
    ...(primary.action === undefined ? {} : { action: primary.action }),
    machines,
  });
}
