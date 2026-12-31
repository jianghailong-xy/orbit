import type { ManagedRunner, RunnerStatus } from '@prisma/client';
import {
  MANAGED_RUNNER_CONTRACT_VERSION,
  MANAGED_RUNNER_UNAVAILABLE,
  type ManagedRunnerReason,
  type ManagedRunnerResize,
  type ManagedRunnerStatus,
  type ManagedRunnerUpdate,
} from '@orbit/shared';

import {
  managedRunnerAccountDisabledReason,
  managedRunnerNotEligibleReason,
  managedRunnerPlanNotStartedReason,
} from './managed-runner-eligibility';
import { managedRunnerDisabledReason } from './managed-runner-gate';
import { MANAGED_RUNNER_UNSCHEDULABLE, pendingResize, sizeText, type ManagedRunnerSizeAmounts } from './managed-runner-size';
import { managedFirstSessionProvider, type ManagedEngine, type ManagedSupplyRunner } from './managed-runner-supply';
import { runnerLastBeatAt, type RunnerBeats } from '../runners/runner-presence';

/** How fresh a heartbeat must be to count, when no profile says otherwise: the reaper's threshold. */
export const DEFAULT_HEARTBEAT_FRESH_MS = 90_000;

export interface ManagedRunnerStatusInput {
  /** The process's switch. */
  enabled: boolean;
  /** Enabled, and this server has a valid environment to reconcile in. */
  available: boolean;
  /** ManagedRunnerEligibility's answer for an owner without a mapping. Absent: eligible. */
  eligible?: boolean;
  /** Why a member of a team without one cannot have one made (team-machines.ts). Absent or null: they can. */
  noMachineReason?: ManagedRunnerReason | null;
  /** An administrator disabled the owner's account (asked only while the switch is on). Absent: no. */
  ownerDisabled?: boolean;
  /** The owner is a team without a paid period while billing limits are enforced. Absent: no. */
  ownerPlanNotStarted?: boolean;
  /** With it, whether the team had a plan before. */
  ownerPlanEnded?: boolean;
  mapping: ManagedRunner | null;
  /** The runner row: its heartbeat (read with RUNNER_BEATS), and what its last heartbeat reported of its
   *  engines (absent: nothing yet). */
  runner: ({ status: RunnerStatus; version?: string | null } & RunnerBeats & Partial<ManagedSupplyRunner>) | null;
  /** The owner's first own model key this managed runner can run (managedFirstSessionKeyOf), asked only
   *  before the runner has been READY. Absent: none. */
  firstSessionKey?: { slug: string; engine: ManagedEngine } | null;
  /** Whether an unready managed runner may fall back to the OpenCode free-model trial (owner has no real model). */
  firstSessionTrial?: boolean;
  /** Whether a first session starts on Orbit's own models (orbitModelsByDefault), before anything recorded. Absent: no. */
  firstSessionOrbitModels?: boolean;
  now: Date;
  heartbeatFreshMs: number;
  /** Whether the backend the mapping runs on can stop its instance (`stopInstance`: Docker and Kubernetes), so that the
   *  owner's Update Now of a busy runner interrupts its turns rather than waiting for idle. Absent: unknown, and nothing
   *  is said. */
  stopsInstances?: boolean;
  /** The size the mapping's backend builds a runner at when it has none of its own (`standardSize`). Absent: unknown,
   *  and no resize is said. */
  standardSize?: ManagedRunnerSizeAmounts;
  /** What holds a pending resize's drain (managed-runner-sleep.ts `managedRunnerResizeHold`), read only while a resize
   *  waits for it. Absent: nothing counted, and not known to be idle. */
  resizeHold?: ManagedRunnerResizeHold;
}

/** What a resize waits for before its drain may begin, as ManagedRunnerManager.rollWhenIdle reads it. */
export interface ManagedRunnerResizeHold {
  /** Turns running on it: its own report or the records, whichever is more. */
  runningSessions: number;
  /** Turns queued for it in the records. */
  queuedSessions: number;
  /** Background jobs on it: its own report or the records, whichever is more. */
  backgroundJobs: number;
  /** Nothing holds it: a fresh report of idle, not draining, and nothing in the records. */
  idle: boolean;
}

const NO_HOLD: ManagedRunnerResizeHold = { runningSessions: 0, queuedSessions: 0, backgroundJobs: 0, idle: false };

export function managedRunnerUnavailableReason(): ManagedRunnerReason {
  return {
    code: MANAGED_RUNNER_UNAVAILABLE,
    message: "Managed runners are switched on, but this server's managed environment is not configured correctly. An operator has to fix it.",
    retryable: false,
  };
}

/** The stored cause, as clients may see it: code, sentence, retryable — never the operator detail. */
function storedReason(value: unknown): ManagedRunnerReason | null {
  if (!value || typeof value !== 'object') return null;
  const { code, message, retryable } = value as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return { code, message, retryable: retryable === true };
}

/**
 * The notice of a runner waiting for room, or null: refused by the environment's budget (WAITING_CAPACITY), or its
 * instance made and no machine with room for its size (STARTING with MANAGED_RUNNER_UNSCHEDULABLE, the way a sandbox's
 * unschedulable Pod queues it). The owner's status reads both as WAITING_CAPACITY, and the administrator's size answer
 * carries the same sentence (managed-runner-size-admin.controller.ts).
 */
export function managedRunnerRoomWait(mapping: Pick<ManagedRunner, 'managementState' | 'lastError'>): ManagedRunnerReason | null {
  const reason = storedReason(mapping.lastError);
  if (mapping.managementState === 'WAITING_CAPACITY') return reason;
  return mapping.managementState === 'STARTING' && reason?.code === MANAGED_RUNNER_UNSCHEDULABLE ? reason : null;
}

/** The build a managed runner image's runner reports as its version (deploy/managed-runner/image/Dockerfile): `managed-<sha>`
 *  for an image built from a checkout (images before release-built ones, and a single host's own), or the release
 *  version for an image published from a release tag. */
const MANAGED_VERSION = /^managed-([0-9a-f]{7,40})$/;
const RELEASE_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/;

/** The build a runner reports, by its version: a source commit, or a release version. Null when it names neither. */
function reportedBuild(version: string | null | undefined): { sha: string } | { version: string } | null {
  const sha = MANAGED_VERSION.exec(version ?? '')?.[1];
  if (sha) return { sha };
  return version && RELEASE_VERSION.test(version) ? { version } : null;
}

/**
 * The owner's Update Now is in progress: asked for (`updateRequestedAt`) and not yet ended by the next generation
 * being READY (`updateCompletedAt`, written by the manager).
 */
export function ownerUpdatePending(mapping: Pick<ManagedRunner, 'updateRequestedAt' | 'updateCompletedAt'>): boolean {
  const asked = mapping.updateRequestedAt;
  return !!asked && (!mapping.updateCompletedAt || mapping.updateCompletedAt.getTime() < asked.getTime());
}

/**
 * A drain that is the owner's Update Now: an image roll (`imageRollTo`) while their request is in progress, which only
 * ManagedRunnerManager.ownerUpdate begins (the request is taken from READY alone, and ownerUpdate runs before an
 * automatic roll). Demand does not call it off: what comes meanwhile waits for the next generation, which wakes at once.
 * An automatic roll is still called off by demand.
 */
export function ownerUpdateDrain(mapping: Pick<ManagedRunner, 'imageRollTo' | 'updateRequestedAt' | 'updateCompletedAt'>): boolean {
  return mapping.imageRollTo !== null && ownerUpdatePending(mapping);
}

/** The states an owner's Update Now passes through on its way to the next generation's READY. */
const UPDATING_STATES: ReadonlySet<ManagedRunner['managementState']> = new Set(['READY', 'DRAINING', 'SLEEPING', 'REQUESTED', 'WAITING_CAPACITY', 'PROVISIONING', 'STARTING']);

/**
 * `update`: the manager found the READY instance made from an older image than the current one, whose build it
 * recorded (`currentImageSha`, and `currentImageVersion` for an image published from a release tag), and the runner
 * reports the build it runs, another one. The two are compared by version when both have one (a runner of a release
 * image against a current release image), and otherwise by commit, which a runner reporting `managed-<sha>` names (an
 * older image, or a single host's own build). While an image roll drains it, or the owner's Update Now is on its way to
 * the next generation, `updating` — and `waitsForIdle` while a busy runner's Update Now is still READY on a backend that
 * cannot stop it (`stopsInstances` false). Nothing when it is current, not running, or the two cannot be compared.
 */
function managedRunnerUpdate(mapping: ManagedRunner, version: string | null | undefined, stopsInstances?: boolean): ManagedRunnerUpdate | undefined {
  const phase = ownerUpdatePending(mapping) && UPDATING_STATES.has(mapping.managementState) ? 'updating'
    : mapping.managementState === 'READY' ? 'available'
    : mapping.managementState === 'DRAINING' && mapping.imageRollTo ? 'updating' : null;
  const current = mapping.currentImageSha;
  const currentVersion = mapping.currentImageVersion;
  const reported = reportedBuild(version);
  if (!phase || !mapping.imageOutdatedSince || !current || !reported) return undefined;
  let running: ManagedRunnerUpdate['running'];
  if ('version' in reported) {
    // A runner of a release image names no commit: only a current image of a release can be compared with it, and the
    // same release is no update.
    if (!currentVersion || reported.version === currentVersion) return undefined;
    running = { sha: '', version: reported.version };
  } else {
    // One side may be abbreviated: the same commit is no update, whatever the record says of the image.
    if (current.startsWith(reported.sha) || reported.sha.startsWith(current)) return undefined;
    running = { sha: reported.sha };
  }
  const waitsForIdle = phase === 'updating' && mapping.managementState === 'READY' && mapping.updateInterruptTurns && stopsInstances === false;
  return {
    running,
    current: { sha: current, ...(currentVersion ? { version: currentVersion } : {}) },
    phase,
    ...(waitsForIdle ? { waitsForIdle: true as const } : {}),
  };
}

/**
 * `resize`: the mapping's running instance was built at another size than the one it has now (managed-runner-size.ts
 * `pendingResize`), and the manager recreates it at the new one once it is idle (ManagedRunnerManager.resizeWhenIdle).
 * READY and wanted running, it is `waiting` for what holds its drain (`hold`): the sentence names the running and
 * queued sessions and the background jobs, says it is restarting now once nothing holds it, and otherwise (only work
 * it does not count, such as an operation, or no fresh report) that it restarts once its work is done. DRAINING as a
 * roll, it is `restarting`. Nothing otherwise: an asleep runner, or one on its way up, is built at its size when it
 * starts.
 */
export function managedRunnerResize(
  mapping: Pick<ManagedRunner, 'managementState' | 'desiredState' | 'imageRollTo' | 'reservation' | 'sizeCpuMillis' | 'sizeMemoryMiB'>,
  standard: ManagedRunnerSizeAmounts,
  hold: ManagedRunnerResizeHold = NO_HOLD,
): ManagedRunnerResize | undefined {
  const waiting = mapping.managementState === 'READY' && mapping.desiredState === 'RUNNING';
  const restarting = mapping.managementState === 'DRAINING' && mapping.imageRollTo !== null;
  if (!waiting && !restarting) return undefined;
  const size = pendingResize(standard, mapping);
  if (!size) return undefined;
  const at = `Restarting at ${sizeText(size)}`;
  if (restarting) return { size, phase: 'restarting', runningSessions: 0, queuedSessions: 0, backgroundJobs: 0, message: `${at}.` };
  const { runningSessions, queuedSessions, backgroundJobs } = hold;
  const parts = [
    counted(runningSessions, 'running session'),
    counted(queuedSessions, 'queued session'),
    counted(backgroundJobs, 'background job'),
  ].filter((part): part is string => part !== null);
  const total = runningSessions + queuedSessions + backgroundJobs;
  const message = parts.length > 0 ? `${at} after ${listed(parts)} ${total === 1 ? 'finishes' : 'finish'}.`
    : hold.idle ? `${at} now.`
    : `${at} once its work is done.`;
  return { size, phase: 'waiting', runningSessions, queuedSessions, backgroundJobs, message };
}

/** "1 background job", "2 background jobs"; null for none. */
function counted(n: number, noun: string): string | null {
  return n === 0 ? null : `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** "a", "a and b", "a, b and c". */
function listed(parts: string[]): string {
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * The owner's status, derived from what is stored. Pure: reading it allocates nothing and writes
 * nothing, which is what lets the capability and status reads be side-effect free.
 */
export function managedRunnerStatus(input: ManagedRunnerStatusInput): ManagedRunnerStatus {
  const { enabled, available, mapping, runner, now } = input;
  // A disabled account's managed runner is operated by nobody: no action is offered, and the account
  // is the reason given — before any stored cause, which is about the runner, not its owner.
  const disabled = enabled && input.ownerDisabled === true;
  const unstarted = enabled && input.ownerPlanNotStarted === true;
  const held = disabled || unstarted;
  const operable = enabled && available && !held;
  const actions = { canEnsure: false, canWake: false, canSleep: false, canRetry: false, canDelete: false };
  const switchReason = !enabled ? managedRunnerDisabledReason() : !available ? managedRunnerUnavailableReason() : null;
  const accountReason = disabled
    ? managedRunnerAccountDisabledReason()
    : unstarted
      ? managedRunnerPlanNotStartedReason(input.ownerPlanEnded)
      : null;

  if (!mapping) {
    const refusal = input.eligible === false ? managedRunnerNotEligibleReason() : input.noMachineReason ?? null;
    return {
      contractVersion: MANAGED_RUNNER_CONTRACT_VERSION,
      enabled,
      revision: 0,
      managementState: 'NOT_PROVISIONED',
      desiredState: null,
      runnerId: null,
      workspaceId: null,
      heartbeatStatus: null,
      lastHeartbeatAt: null,
      usable: false,
      reason: accountReason ?? switchReason ?? refusal,
      retryAfter: null,
      nextAttemptAt: null,
      attempt: 0,
      initialProvider: null,
      firstSessionProvider: null,
      actions: { ...actions, canEnsure: operable && !refusal },
    };
  }

  const reason = storedReason(mapping.lastError);
  const beat = runnerLastBeatAt(runner);
  const fresh = !!beat && now.getTime() - beat.getTime() <= input.heartbeatFreshMs;
  const update = held ? undefined : managedRunnerUpdate(mapping, runner?.version, input.stopsInstances);
  const resize = held || !input.standardSize ? undefined : managedRunnerResize(mapping, input.standardSize, input.resizeHold);
  return {
    contractVersion: MANAGED_RUNNER_CONTRACT_VERSION,
    enabled,
    revision: mapping.revision,
    // An instance no machine has room for is waiting for capacity, as one the budget refused is.
    managementState: !held && managedRunnerRoomWait(mapping) ? 'WAITING_CAPACITY' : mapping.managementState,
    desiredState: mapping.desiredState,
    runnerId: mapping.runnerId,
    // Always null since 0930: a managed runner has no default workspace. Kept for clients that still read it.
    workspaceId: null,
    heartbeatStatus: runner?.status ?? null,
    lastHeartbeatAt: beat?.toISOString() ?? null,
    usable: mapping.managementState === 'READY' && fresh && runner?.status !== 'OFFLINE' && !held,
    // With no environment to act in, a stored cause is not what holds it: nothing is retried or started
    // until an operator fixes the environment (managed-runner-demand.ts queues nothing for it either).
    reason: accountReason ?? switchReason ?? reason,
    retryAfter: mapping.nextAttemptAt && mapping.nextAttemptAt > now ? mapping.nextAttemptAt.toISOString() : null,
    // Nothing is tried for a disabled account, nor with the switch off or no environment to try it in.
    nextAttemptAt: operable ? (mapping.nextAttemptAt?.toISOString() ?? null) : null,
    attempt: mapping.attempt,
    initialProvider: mapping.initialProvider,
    firstSessionProvider: managedFirstSessionProvider(
      mapping.initialProvider,
      input.firstSessionKey ?? null,
      runner
        ? { engines: runner.engines ?? null, defaultRemoved: runner.defaultRemoved ?? null, capabilities: runner.capabilities ?? null }
        : null,
      input.firstSessionTrial,
      input.firstSessionOrbitModels,
    ),
    ...(update ? { update } : {}),
    ...(resize ? { resize } : {}),
    actions: {
      ...actions,
      canRetry: operable && mapping.managementState === 'FAILED' && reason?.retryable === true,
      // Asleep, or on its way there: demand from the owner starts it again.
      canWake: operable && (mapping.managementState === 'SLEEPING' || mapping.managementState === 'DRAINING'),
      // READY and wanted running: the request itself is refused while the runner has work.
      canSleep: operable && mapping.managementState === 'READY' && mapping.desiredState === 'RUNNING',
    },
  };
}
