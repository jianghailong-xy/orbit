import type { ManagedSandboxState } from '@prisma/client';

/**
 * How long each state of a sandbox's lifecycle may last (docs/sandbox-design.md §6). No state waits forever: one past
 * its deadline goes to FAILED with the state and the deadline in the failure, except SEEDING (the seed fails and the
 * sandbox runs on, §6) and STOPPING (its Pod is deleted with no grace).
 *
 * Every figure is a profile value (`sandbox.deadlines`, every field optional), so the measurements of T1b on .3 set
 * them without a code change. Where the profile names none, §6's default applies:
 *
 *   RESOLVING      60 s
 *   PROVISIONING   300 s
 *   UNPACKING      pullSeconds + the image's compressed size at megabytesPerSecond: 300 s + size / 10 MB/s.
 *                  The pull allowance is also §4.5's ceiling on the pull alone, measured on the unpack Pod. T1b
 *                  measured the copy at 34.8 MB/s on a quiet .3, T1 at about 6 MB/s on the loaded lab host. The size is
 *                  the one known before the pull, from the registry's manifest (`image_size_bytes`); the copy writes the
 *                  unpacked bytes, which are larger.
 *   STARTING       300 s, the egress proof included
 *   SEEDING        stallSeconds without a byte of the seed (120 s), and never past capSeconds from the run's start
 *                  (3600 s): a seed that stalls or overruns fails, and the sandbox runs on (§6, §7.1)
 *   WAKING         600 s, the old attachment's release included
 *   STOPPING       300 s, after which the Pod is deleted with no grace
 *
 * QUEUED has none (S35, §16.4): a queued create or wake waits until room frees or it is cancelled. Its old limit,
 * `queuedSeconds`, is refused in a profile, so an operator who set it does not believe requests end at it.
 */

/** What a profile may say about the deadlines: any field, the rest from SANDBOX_DEADLINE_DEFAULTS. */
export interface SandboxDeadlineProfile {
  resolvingSeconds?: number;
  provisioningSeconds?: number;
  unpacking?: { pullSeconds?: number; megabytesPerSecond?: number };
  startingSeconds?: number;
  seeding?: { stallSeconds?: number; capSeconds?: number };
  wakingSeconds?: number;
  stoppingSeconds?: number;
}

/** Every deadline, filled. */
export interface SandboxDeadlines {
  resolvingSeconds: number;
  provisioningSeconds: number;
  unpacking: { pullSeconds: number; megabytesPerSecond: number };
  startingSeconds: number;
  seeding: { stallSeconds: number; capSeconds: number };
  wakingSeconds: number;
  stoppingSeconds: number;
}

export const SANDBOX_DEADLINE_DEFAULTS: Readonly<SandboxDeadlines> = Object.freeze({
  resolvingSeconds: 60,
  provisioningSeconds: 300,
  unpacking: Object.freeze({ pullSeconds: 300, megabytesPerSecond: 10 }),
  startingSeconds: 300,
  seeding: Object.freeze({ stallSeconds: 120, capSeconds: 3600 }),
  wakingSeconds: 600,
  stoppingSeconds: 300,
});

/** The longest any one deadline may be set to: a day. */
const MAX_SECONDS = 86_400;

/** The profile's deadlines with §6's default wherever it names none. */
export function sandboxDeadlines(sandbox: { deadlines?: SandboxDeadlineProfile } | undefined): SandboxDeadlines {
  const given = sandbox?.deadlines ?? {};
  const d = SANDBOX_DEADLINE_DEFAULTS;
  return {
    resolvingSeconds: given.resolvingSeconds ?? d.resolvingSeconds,
    provisioningSeconds: given.provisioningSeconds ?? d.provisioningSeconds,
    unpacking: {
      pullSeconds: given.unpacking?.pullSeconds ?? d.unpacking.pullSeconds,
      megabytesPerSecond: given.unpacking?.megabytesPerSecond ?? d.unpacking.megabytesPerSecond,
    },
    startingSeconds: given.startingSeconds ?? d.startingSeconds,
    seeding: {
      stallSeconds: given.seeding?.stallSeconds ?? d.seeding.stallSeconds,
      capSeconds: given.seeding?.capSeconds ?? d.seeding.capSeconds,
    },
    wakingSeconds: given.wakingSeconds ?? d.wakingSeconds,
    stoppingSeconds: given.stoppingSeconds ?? d.stoppingSeconds,
  };
}

/** UNPACKING's allowance for an image of this compressed size: the pull, then the size at the profile's rate. */
export function unpackingSeconds(deadlines: SandboxDeadlines, imageBytes: bigint | number | null): number {
  const bytes = Number(imageBytes ?? 0);
  return deadlines.unpacking.pullSeconds + Math.ceil(bytes / (deadlines.unpacking.megabytesPerSecond * 1_000_000));
}

/** The states whose deadline is a fixed number of seconds. */
type FixedState = 'RESOLVING' | 'PROVISIONING' | 'STARTING' | 'WAKING' | 'STOPPING';

const FIXED: Record<FixedState, keyof SandboxDeadlines> = {
  RESOLVING: 'resolvingSeconds',
  PROVISIONING: 'provisioningSeconds',
  STARTING: 'startingSeconds',
  WAKING: 'wakingSeconds',
  STOPPING: 'stoppingSeconds',
};

/** When a sandbox entering `state` at `now` is past its deadline. */
export function deadlineOf(
  deadlines: SandboxDeadlines,
  state: FixedState | 'UNPACKING' | 'SEEDING',
  now: Date,
  sizes: { imageBytes?: bigint | number | null } = {},
): Date {
  let seconds: number;
  if (state === 'UNPACKING') seconds = unpackingSeconds(deadlines, sizes.imageBytes ?? null);
  else if (state === 'SEEDING') seconds = Math.min(deadlines.seeding.stallSeconds, deadlines.seeding.capSeconds);
  else seconds = deadlines[FIXED[state]] as number;
  return new Date(now.getTime() + seconds * 1000);
}

/** SEEDING's deadline after a byte of the seed arrived at `now`: another stall allowance, never past the cap. */
export function seedingDeadlineAfterProgress(deadlines: SandboxDeadlines, runStartedAt: Date, now: Date): Date {
  const stall = now.getTime() + deadlines.seeding.stallSeconds * 1000;
  const cap = runStartedAt.getTime() + deadlines.seeding.capSeconds * 1000;
  return new Date(Math.min(stall, cap));
}

/** A duration as a person reads it in a failure: "5 min", "6 min 14 s", "45 s". */
export function spokenDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return `${seconds} s`;
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
}

/** Whether a state has a deadline the lifecycle enforces. QUEUED has none since S35. */
export function hasDeadline(state: ManagedSandboxState): boolean {
  return ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'WAKING', 'STOPPING'].includes(state);
}

/** What a profile that still names the queue's removed limit is told (§16.4). */
export const QUEUED_SECONDS_REMOVED =
  'sandbox.deadlines.queuedSeconds was removed on 2026-12-05 (S35): a queued sandbox waits until room frees or it is stopped.';

/**
 * Check `sandbox.deadlines` as a profile gives it: absent, or an object of the fields above, each a whole number of
 * seconds from 1 to a day, `megabytesPerSecond` any positive number. Every problem is reported; the value is returned
 * as written, for the defaults to be filled where it is read.
 */
export function parseSandboxDeadlines(value: unknown, problems: string[]): SandboxDeadlineProfile | undefined {
  if (value === undefined) return undefined;
  const where = 'sandbox.deadlines';
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  const seconds = (path: string, v: unknown) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_SECONDS) problems.push(`${path} must be a whole number of seconds from 1 to ${MAX_SECONDS}`);
  };
  const shapes: Record<string, 'seconds' | Record<string, 'seconds' | 'rate'>> = {
    resolvingSeconds: 'seconds',
    provisioningSeconds: 'seconds',
    unpacking: { pullSeconds: 'seconds', megabytesPerSecond: 'rate' },
    startingSeconds: 'seconds',
    seeding: { stallSeconds: 'seconds', capSeconds: 'seconds' },
    wakingSeconds: 'seconds',
    stoppingSeconds: 'seconds',
  };
  for (const [key, v] of Object.entries(value)) {
    const shape = shapes[key];
    const path = `${where}.${key}`;
    if (key === 'queuedSeconds') {
      problems.push(QUEUED_SECONDS_REMOVED);
    } else if (!shape) {
      problems.push(`${path} is not a sandbox deadline (${Object.keys(shapes).join(', ')})`);
    } else if (shape === 'seconds') {
      seconds(path, v);
    } else if (!v || typeof v !== 'object' || Array.isArray(v)) {
      problems.push(`${path} must be an object (${Object.keys(shape).join(', ')})`);
    } else {
      for (const [inner, w] of Object.entries(v)) {
        const innerShape = shape[inner];
        if (!innerShape) problems.push(`${path}.${inner} is not one of ${Object.keys(shape).join(', ')}`);
        else if (innerShape === 'seconds') seconds(`${path}.${inner}`, w);
        else if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) problems.push(`${path}.${inner} must be a positive number of megabytes per second`);
      }
    }
  }
  return value as SandboxDeadlineProfile;
}
